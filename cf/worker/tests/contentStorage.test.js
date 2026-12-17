import { afterEach, expect, it, vi } from "vitest";
import { database } from "./sqlite.mjs";
import { chunkReader, loadTranscript, saveTranscript, tierContent } from "../src/lib/contentStorage";
import { mediaContent } from "../src/lib/seoContent";

const handles = [];
afterEach(() => {
  handles.splice(0).forEach(db => db.close());
  vi.restoreAllMocks();
});

function setup() {
  const { db, DB, item } = database();
  const graph = database({ migrations: "graph-migrations" });
  handles.push(db, graph.db);
  graph.db.exec(`WITH RECURSIVE ids(i) AS (SELECT 10 UNION ALL SELECT i+1 FROM ids WHERE i<4009)
    INSERT INTO graph_vector SELECT i,'[1]' FROM ids`);
  item(1, "2026-02-01");
  db.exec(`INSERT INTO transcript(item_id,source,text,segments) VALUES(1,'native','你好','[{"start":12,"text":"你好"}]');
    INSERT INTO chunk(id,item_id,source,text) VALUES(1,1,'transcript','first'),(2,1,'summary','second'),(10,1,'summary','active');`);
  const objects = new Map();
  let size = 6_800_000_000;
  const env = {
    GRAPH_DB: graph.DB,
    DB: { ...DB, prepare(sql) {
      const stmt = DB.prepare(sql);
      if (sql.includes("SELECT after_item")) {
        const all = stmt.all;
        stmt.all = async () => ({ ...await all(), meta: { size_after: size } });
      }
      return stmt;
    } },
    CONTENT: {
      get: vi.fn(async key => objects.has(key) ? { text: async () => objects.get(key) } : null),
      put: vi.fn(async (key, data) => objects.set(key, data)),
    },
  };
  return { db, env, objects, setSize: value => { size = value; } };
}

it("automatically moves verified bodies above the watermark and keeps active graph text inline", async () => {
  const { db, env, setSize } = setup();
  const before = await loadTranscript(env, 1);
  setSize(6_499_999_999);
  await tierContent(env);
  expect(env.CONTENT.put).not.toHaveBeenCalled();
  setSize(6_500_000_000);
  await tierContent(env);
  expect(db.prepare("SELECT text,segments FROM transcript").get()).toEqual({ text: "", segments: "[]" });
  expect(await loadTranscript(env, 1)).toEqual(before);
  const page = await mediaContent(env, { id: 1, markdown: "Notes", structured: "{}", title: "Title" });
  expect(page.markdown).toContain("[0:12] 你好");
  const rows = db.prepare("SELECT id chunk_id,item_id,text,body_key FROM chunk ORDER BY id").all();
  expect(rows.map(row => row.text)).toEqual(["", "", "active"]);
  const hydrate = chunkReader(env);
  env.CONTENT.get.mockClear();
  for (const [i, expected] of ["first", "second", "active"].entries()) {
    const hit = await hydrate(rows[i]);
    expect(hit.text).toBe(expected);
    expect(hit).not.toHaveProperty("body_key");
  }
  expect(env.CONTENT.get).toHaveBeenCalledTimes(1);
});

it("keeps inline data on a failed readback and never overwrites a concurrent checkpoint", async () => {
  const { db, env, objects } = setup();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  env.CONTENT.put.mockImplementationOnce(async key => objects.set(key, "bad"));
  await tierContent(env);
  expect(log).toHaveBeenCalled();
  expect((await loadTranscript(env, 1)).text).toBe("你好");
  objects.clear();
  await tierContent(env); // wrap cursor
  env.CONTENT.put.mockImplementationOnce(async (key, data) => {
    objects.set(key, data);
    db.exec("UPDATE transcript SET text='newer'");
  });
  await tierContent(env);
  expect((await loadTranscript(env, 1)).text).toBe("newer");
});

it("uses immutable R2 checkpoints for new transcripts and refuses a corrupt object", async () => {
  const { db, env, objects } = setup();
  const t = { language: "en", source: "native", text: "Reading", segments: [{ start: 5, text: "Reading" }] };
  await saveTranscript(env, 1, t);
  await saveTranscript(env, 1, t);
  expect(env.CONTENT.put).toHaveBeenCalledTimes(1);
  expect(await loadTranscript(env, 1)).toMatchObject({ ...t, segments: JSON.stringify(t.segments) });
  const key = db.prepare("SELECT body_key FROM transcript").get().body_key;
  objects.set(key, "{}");
  await expect(loadTranscript(env, 1)).rejects.toThrow("invalid transcript");
});

it("removes a late upload when a global delete already purged the prefix", async () => {
  const { env, db, objects } = setup();
  env.CONTENT.delete = async key => objects.delete(key);
  env.CONTENT.put.mockImplementationOnce(async (key, value) => {
    db.exec("DELETE FROM item WHERE id=1");
    objects.set(key, value);
  });
  await expect(saveTranscript(env, 1, { language: "en", source: "native", text: "test", segments: [] }))
    .rejects.toThrow("removed during content upload");
  expect(objects.size).toBe(0);
});

vi.mock("../src/pipeline/container", () => ({}));
it("makes an unreadable translation checkpoint retryable", async () => {
  const { env, db } = setup();
  const { handleMessage } = await import("../src/pipeline/consumer");
  db.exec(`UPDATE transcript SET body_key='missing';
    INSERT INTO item_translation(item_id,lang,status) VALUES(1,'en','queued')`);
  await expect(handleMessage(env, { kind: "translate", item_id: 1, lang: "en" })).rejects.toThrow("invalid transcript");
  expect(db.prepare("SELECT status FROM item_translation").get().status).toBe("error");
});
