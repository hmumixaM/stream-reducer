import type { Env } from "../env";

const WINDOW = 4000;
const PAGE = 40; // ~870 KB of JSON for 1024-dimensional embeddings.

// The authoritative search index is Vectorize. Only the graph builder needs
// this second copy. Bound it in the same transaction as every insertion,
// independently of cron, graph CPU limits and out-of-order processing.
export async function cacheGraphVectors(
  db: D1Database, rows: { id: number; source: string }[], vectors: number[][],
): Promise<void> {
  const entries = rows.flatMap((row, i) =>
    row.source === "summary" ? [{ id: row.id, embedding: JSON.stringify(vectors[i]) }] : []);
  for (let i = 0; i < entries.length; i += PAGE) {
    await db.batch([
      db.prepare(`INSERT OR REPLACE INTO graph_vector(chunk_id, embedding)
        SELECT json_extract(value, '$.id'), json_extract(value, '$.embedding') FROM json_each(?)`)
        .bind(JSON.stringify(entries.slice(i, i + PAGE))),
      db.prepare(`DELETE FROM graph_vector WHERE chunk_id < (
        SELECT chunk_id FROM graph_vector ORDER BY chunk_id DESC LIMIT 1 OFFSET ?
      )`).bind(WINDOW - 1),
    ]);
  }
}

interface Paragraph {
  id: number;
  item_id: number;
  field: string;
  text: string;
}

export interface ChunkVec extends Paragraph {
  vec: Float64Array;
}

export async function loadGraphVectors(env: Env): Promise<ChunkVec[]> {
  // Freeze the window first. Never pull ~87 MB of JSON in a single D1 read.
  const { results } = await env.GRAPH_DB.prepare(
    "SELECT chunk_id FROM graph_vector ORDER BY chunk_id DESC LIMIT ?",
  ).bind(WINDOW).all<{ chunk_id: number }>();
  const chunks: ChunkVec[] = [];
  for (let i = 0; i < results.length; i += PAGE) {
    const ids = JSON.stringify(results.slice(i, i + PAGE).map(row => row.chunk_id));
    const [vectors, paragraphs] = await Promise.all([
      env.GRAPH_DB.prepare(`SELECT chunk_id, embedding FROM graph_vector
        WHERE chunk_id IN (SELECT value FROM json_each(?)) ORDER BY chunk_id DESC`)
        .bind(ids).all<{ chunk_id: number; embedding: string }>(),
      env.DB.prepare(`SELECT id, item_id, field, substr(text, 1, 600) AS text FROM chunk
        WHERE id IN (SELECT value FROM json_each(?)) AND source='summary'`).bind(ids).all<Paragraph>(),
    ]);
    const byId = new Map(paragraphs.results.map(row => [row.id, row]));
    for (const row of vectors.results) {
      // Reprocessing or deleting an item invalidates its old chunk IDs.
      const paragraph = byId.get(row.chunk_id);
      if (paragraph) chunks.push({ ...paragraph, vec: new Float64Array(JSON.parse(row.embedding)) });
    }
  }
  return chunks;
}

// A 4,000-node graph exceeds D1's single-row limit. Split the serialized
// snapshot at Unicode boundaries and publish all pages atomically.
export async function publishGraph(db: D1Database, fingerprint: string, blob: string): Promise<void> {
  const statements = [db.prepare("DELETE FROM graph_page")];
  for (let start = 0; start < blob.length;) {
    let end = Math.min(start + 128_000, blob.length);
    const last = blob.charCodeAt(end - 1);
    if (end < blob.length && last >= 0xd800 && last <= 0xdbff) end--;
    statements.push(db.prepare("INSERT INTO graph_page(page, fingerprint, payload) VALUES (?, ?, ?)")
      .bind(statements.length, start === 0 ? fingerprint : "", blob.slice(start, end)));
    start = end;
  }
  await db.batch(statements);
}

export async function readGraph(db: D1Database): Promise<string> {
  const { results } = await db.prepare("SELECT payload FROM graph_page ORDER BY page").all<{ payload: string }>();
  return results.map(row => row.payload).join("");
}
