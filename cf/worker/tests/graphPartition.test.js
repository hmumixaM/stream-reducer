import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import { database } from "./sqlite.mjs";
import { buildGraph } from "../src/pipeline/graph_build";
import { cacheGraphVectors, loadGraphVectors, publishGraph, readGraph } from "../src/pipeline/graphStorage";
import { graphRoutes } from "../src/routes/graph";

vi.mock("../src/auth", () => ({ requireAuth: async (c, next) => {
  c.set("user", { id: 1 });
  await next();
} }));

const handles = [];
afterEach(() => handles.splice(0).forEach(db => db.close()));
function setup() {
  const primary = database();
  const graph = database({ migrations: "graph-migrations" });
  handles.push(primary.db, graph.db);
  return { ...primary, graph: graph.db, env: { DB: primary.DB, GRAPH_DB: graph.DB } };
}

it("caps the graph partition on write, including out-of-order retries, without a nightly build", async () => {
  const { env, graph, item, db } = setup();
  item(1, "2026-01-01");
  db.exec(`WITH RECURSIVE ids(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM ids WHERE i<4001)
    INSERT INTO chunk(id,item_id,source) SELECT i,1,'summary' FROM ids`);
  const rows = Array.from({ length: 4001 }, (_, i) => ({ id: i + 1, source: "summary" }));
  await cacheGraphVectors(env, rows, rows.map(() => [1, 0]));
  await cacheGraphVectors(env, [rows[0], rows[1], { id: 5000, source: "transcript" }],
    [[1, 0], [0, 1], [1, 0]]);
  expect(graph.prepare("SELECT count(*) n,min(chunk_id) lo,max(chunk_id) hi FROM graph_vector").get())
    .toEqual({ n: 4000, lo: 2, hi: 4001 });
  expect(graph.prepare("SELECT embedding FROM graph_vector WHERE chunk_id=2").get().embedding).toBe("[0,1]");

  db.exec(`DELETE FROM chunk WHERE id>3901;
    WITH RECURSIVE ids(i) AS (SELECT 4002 UNION ALL SELECT i+1 FROM ids WHERE i<4101)
    INSERT INTO chunk(id,item_id,source) SELECT i,1,'summary' FROM ids`);
  const replacements = rows.slice(-100).map(row => ({ ...row, id: row.id + 100 }));
  await cacheGraphVectors(env, replacements, replacements.map(() => [1, 0]));
  const live = await loadGraphVectors(env);
  expect(live).toHaveLength(4000);
  expect(live.at(-1).id).toBe(2);
});

it("joins live summary IDs across partitions and filters the graph to the reader's library", async () => {
  const { env, db, item } = setup();
  item(1, "2026-01-01");
  item(2, "2026-01-02");
  db.exec(`INSERT INTO user(id,email) VALUES(1,'one@example.com');
    INSERT INTO user_item(user_id,item_id) VALUES(1,1);
    INSERT INTO chunk(id,item_id,source,text) VALUES(1,1,'summary','A'),(2,2,'summary','B'),(3,2,'summary','C');`);
  await cacheGraphVectors(env, [1, 2, 3].map(id => ({ id, source: "summary" })),
    [[1, 0], [1, 0], [0, 1]]);
  db.exec("DELETE FROM chunk WHERE id=3");
  expect((await loadGraphVectors(env)).map(row => row.id)).toEqual([2, 1]);
  await buildGraph(env, false);
  expect(db.prepare("SELECT count(embedding) n FROM chunk").get().n).toBe(0);
  expect(db.prepare("SELECT related_item_id FROM item_recommendation WHERE item_id=1").get().related_item_id).toBe(2);
  const app = new Hono().route("/api/graph", graphRoutes);
  const result = await (await app.request("/api/graph", {}, env)).json();
  expect(result.nodes).toMatchObject([{ id: 1, text: "A" }]);
  expect(result.edges).toEqual([]);
  expect(JSON.parse(await readGraph(env.GRAPH_DB)).edges).toHaveLength(1);
});

it("round trips oversized snapshots across Unicode page boundaries and replaces all old pages", async () => {
  const { env } = setup();
  const payload = JSON.stringify("a".repeat(127998) + "🌙" + "读".repeat(720000));
  await publishGraph(env.GRAPH_DB, "first", payload);
  expect(await readGraph(env.GRAPH_DB)).toBe(payload);
  await publishGraph(env.GRAPH_DB, "second", "{}");
  expect(await readGraph(env.GRAPH_DB)).toBe("{}");
});
