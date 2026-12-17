import type { Env } from "../env";
import { sha256 } from "./crypto";

interface Body { text: string; segments: string }
interface Transcript extends Body {
  id: number;
  item_id: number;
  source: string;
  language: string | null;
  created_at: string;
  body_key: string | null;
}

// Publish immutable, per-item objects before changing any D1 references.
// A retry of a partial transcript can reuse the same object as the final write.
async function store(env: Env, item: number, kind: string, value: unknown): Promise<string> {
  const data = JSON.stringify(value);
  const key = `v1/${item}/${kind}/${await sha256(data)}`;
  let saved = await env.CONTENT.get(key);
  if (!saved) {
    await env.CONTENT.put(key, data, { onlyIf: { etagDoesNotMatch: "*" } });
    // A global deletion may have listed an empty prefix during the upload.
    // Only remove objects if the parent is gone, never on a lost update alone.
    if (!await env.DB.prepare("SELECT id FROM item WHERE id=?").bind(item).first()) {
      await env.CONTENT.delete(key);
      throw new Error(`Item ${item} removed during content upload`);
    }
    saved = await env.CONTENT.get(key);
  }
  if (!saved || await saved.text() !== data) throw new Error(`Content verification failed for item ${item}`);
  return key;
}

async function read<T>(env: Env, item: number, kind: string, key: string): Promise<T> {
  const object = await env.CONTENT.get(key);
  const data = await object?.text();
  if (!data || key !== `v1/${item}/${kind}/${await sha256(data)}`) {
    throw new Error(`Missing or invalid ${kind} for item ${item}`);
  }
  return JSON.parse(data) as T;
}

export async function loadTranscript(env: Env, id: number) {
  const row = await env.DB.prepare("SELECT * FROM transcript WHERE item_id=?").bind(id).first<Transcript>();
  if (!row) return null;
  const { body_key, ...metadata } = row;
  return body_key ? { ...metadata, ...await read<Body>(env, id, "transcript", body_key) } : metadata;
}

export async function saveTranscript(env: Env, id: number, transcript: {
  text: string; segments: unknown[]; source: string; language: string | null;
}): Promise<void> {
  const key = await store(env, id, "transcript", {
    text: transcript.text, segments: JSON.stringify(transcript.segments),
  });
  await env.DB.prepare(`INSERT INTO transcript(item_id, language, source, body_key) VALUES (?, ?, ?, ?)
    ON CONFLICT(item_id) DO UPDATE SET language=excluded.language, source=excluded.source,
      body_key=excluded.body_key, text='', segments='[]'`)
    .bind(id, transcript.language, transcript.source, key).run();
}

type ChunkBodies = Record<number, string>;

// One reader per search. Hits from one item share an R2 request.
export function chunkReader(env: Env) {
  const cache = new Map<string, ChunkBodies>();
  return async <T extends { item_id: number; chunk_id: number; text: string; body_key: string | null }>(row: T) => {
    const { body_key, ...hit } = row;
    if (!body_key) return hit;
    let bodies = cache.get(body_key);
    if (!bodies) {
      bodies = await read<ChunkBodies>(env, row.item_id, "chunks", body_key);
      cache.set(body_key, bodies);
    }
    const text = bodies[row.chunk_id];
    if (typeof text !== "string") throw new Error(`Missing search passage ${row.chunk_id}`);
    return { ...hit, text };
  };
}

async function coolItem(env: Env, id: number, graphFloor: number): Promise<void> {
  const t = await env.DB.prepare("SELECT id,text,segments FROM transcript WHERE item_id=? AND body_key IS NULL")
    .bind(id).first<Body & { id: number }>();
  if (t && (t.text || t.segments !== "[]")) {
    const key = await store(env, id, "transcript", { text: t.text, segments: t.segments });
    // Do not displace a checkpoint saved while the object was uploading.
    await env.DB.prepare(`UPDATE transcript SET body_key=?,text='',segments='[]'
      WHERE id=? AND body_key IS NULL AND text=? AND segments=?`)
      .bind(key, t.id, t.text, t.segments).run();
  }
  if (!graphFloor) return;
  const { results } = await env.DB.prepare(`SELECT id,text FROM chunk
    WHERE item_id=? AND body_key IS NULL AND id<? ORDER BY id LIMIT 500`)
    .bind(id, graphFloor).all<{ id: number; text: string }>();
  if (!results.length) return;
  const bodies = Object.fromEntries(results.map(row => [row.id, row.text]));
  const key = await store(env, id, "chunks", bodies);
  // Chunk IDs are immutable. Regeneration inserts fresh AUTOINCREMENT IDs.
  await env.DB.prepare(`UPDATE chunk SET body_key=?, text='' WHERE item_id=? AND body_key IS NULL
    AND id IN (SELECT value FROM json_each(?))
    AND EXISTS (SELECT 1 FROM item WHERE id=? AND status='done')`)
    .bind(key, id, JSON.stringify(results.map(row => row.id)), id).run();
}

// Use primary-key pages, never a full content scan. Increase throughput as
// space gets tight. Concurrent ticks can repeat work but cannot rewind a cursor.
export async function tierContent(env: Env): Promise<void> {
  const { meta, results: [state] } = await env.DB.prepare("SELECT after_item FROM content_tier WHERE id=1")
    .all<{ after_item: number }>();
  const bytes = meta.size_after;
  if (!(bytes >= 6_500_000_000)) return;
  const limit = bytes >= 8_500_000_000 ? 64 : 24;
  const { results } = await env.DB.prepare(`SELECT id,status FROM item WHERE id>? ORDER BY id LIMIT ?`)
    .bind(state.after_item, limit).all<{ id: number; status: string }>();
  // Only retire chunks strictly below the current graph window.
  const floor = await env.GRAPH_DB.prepare(
    "SELECT chunk_id FROM graph_vector ORDER BY chunk_id DESC LIMIT 1 OFFSET 3999",
  ).first<{ chunk_id: number }>();
  for (const row of results) {
    if (row.status !== "done") continue;
    try {
      await coolItem(env, row.id, floor?.chunk_id ?? 0);
    } catch (error) {
      // One bad record must not stall every later page. Revisit it next pass.
      console.error("content tier failed", row.id, String(error));
    }
  }
  await env.DB.prepare(`UPDATE content_tier SET after_item=?, size_bytes=?, updated_at=datetime('now')
    WHERE id=1 AND after_item=?`).bind(results.at(-1)?.id ?? 0, bytes, state.after_item).run();
}
