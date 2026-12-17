import type { Env } from "../env";
import { first } from "../db";
import { isoNow } from "../lib/crypto";
import { loadGraphVectors, publishGraph, type ChunkVec } from "./graphStorage";

interface GraphEdge {
  source: number;
  target: number;
  weight: number;
}

interface GraphParagraph {
  id: number;
  item_id: number;
  field: string;
  text: string;
  community: number;
  degree: number;
}

interface GraphTopology {
  edges: GraphEdge[];
  degree: number[];
  adjacency: number[][];
}

// Build the GLOBAL knowledge graph: nodes are summary paragraphs, edges link
// paragraphs by cosine similarity (exact kNN), communities by label
// propagation, plus per-item related-article recommendations. The result is
// published to GRAPH_DB (read by /api/graph and filtered per user).
export async function buildGraph(env: Env, force: boolean): Promise<void> {
  const cap = Math.min(Number(env.GRAPH_KNN_K || "6"), 12);
  const simThreshold = Number(env.GRAPH_SIM_THRESHOLD || "0.6");
  const chunks = await loadGraphVectors(env);
  const fingerprint = chunks.map(chunk => chunk.id).join(",");
  if (!force && await cacheIsFresh(env, fingerprint)) return;

  const topology = buildGraphTopology(chunks, cap, simThreshold);
  const community = labelPropagation(topology.adjacency);
  const paragraphs = serializeGraphParagraphs(chunks, community, topology.degree);
  const buildId = Date.now();

  await persistItemRecommendations(env, chunks, topology.edges);
  await persistGraphCache(env, buildId, fingerprint, paragraphs, topology.edges);
}

async function cacheIsFresh(env: Env, fingerprint: string): Promise<boolean> {
  const cache = await first<{ fingerprint: string }>(
    env.GRAPH_DB.prepare("SELECT fingerprint FROM graph_page WHERE page = 1"),
  );

  return cache?.fingerprint === fingerprint;
}

function buildGraphTopology(nodes: ChunkVec[], cap: number, simThreshold: number): GraphTopology {
  const edges = buildExactKnnEdges(nodes, cap, simThreshold);
  const indexById = new Map(nodes.map((node, index) => [node.id, index]));
  const adjacency = nodes.map((): number[] => []);
  for (const edge of edges) {
    const source = indexById.get(edge.source)!;
    const target = indexById.get(edge.target)!;
    adjacency[source].push(target);
    adjacency[target].push(source);
  }
  return { edges, degree: adjacency.map(neighbors => neighbors.length), adjacency };
}

function buildExactKnnEdges(nodes: ChunkVec[], cap: number, simThreshold: number): GraphEdge[] {
  return nodes.flatMap((sourceNode, sourceIndex) =>
    nodes
      .map((targetNode, targetIndex) => ({
        targetIndex,
        score: sourceIndex === targetIndex ? -Infinity : dot(sourceNode.vec, targetNode.vec),
      }))
      .filter(({ score }) => score >= simThreshold)
      .sort((left, right) => right.score - left.score)
      .slice(0, cap)
      .filter(({ targetIndex }) => sourceIndex < targetIndex)
      .map(({ targetIndex, score }) => ({
        source: sourceNode.id,
        target: nodes[targetIndex].id,
        weight: score,
      })),
  );
}

function serializeGraphParagraphs(
  nodes: ChunkVec[],
  community: number[],
  degree: number[],
): GraphParagraph[] {
  return nodes.map((node, index) => ({
    id: node.id,
    item_id: node.item_id,
    field: node.field,
    text: node.text,
    community: community[index],
    degree: degree[index],
  }));
}

async function persistItemRecommendations(env: Env, nodes: ChunkVec[], edges: GraphEdge[]): Promise<void> {
  const idToItem = new Map(nodes.map((nd) => [nd.id, nd.item_id]));
  const recScore = new Map<string, number>();

  for (const edge of edges) {
    const a = idToItem.get(edge.source);
    const b = idToItem.get(edge.target);
    if (a === undefined || b === undefined) continue;
    if (a === b) continue;
    bump(recScore, `${a}:${b}`, edge.weight);
    bump(recScore, `${b}:${a}`, edge.weight);
  }

  // Only the related-items query joins derived data to the main database.
  // Replace it atomically, without one subrequest per pair.
  const pairs = Array.from(recScore, ([key, score]) => [...key.split(":").map(Number), score]);
  const statements = [env.DB.prepare("DELETE FROM item_recommendation")];
  for (let i = 0; i < pairs.length; i += 1000) {
    statements.push(env.DB.prepare(`INSERT INTO item_recommendation(item_id, related_item_id, score)
      SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]')
      FROM json_each(?)`).bind(JSON.stringify(pairs.slice(i, i + 1000))));
  }
  await env.DB.batch(statements);
}

async function persistGraphCache(
  env: Env,
  buildId: number,
  fingerprint: string,
  paragraphs: GraphParagraph[],
  edges: GraphEdge[],
): Promise<void> {
  const titles = await env.DB.prepare("SELECT id, title, platform FROM item WHERE id IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify([...new Set(paragraphs.map(p => p.item_id))])).all<{ id: number; title: string | null; platform: string }>();
  const titleMap = new Map((titles.results ?? []).map((t) => [t.id, t]));
  const blob = JSON.stringify({
    build_id: buildId,
    built_at: isoNow(),
    nodes: paragraphs.map((paragraph) => ({
      ...paragraph,
      title: titleMap.get(paragraph.item_id)?.title ?? null,
      platform: titleMap.get(paragraph.item_id)?.platform ?? "unknown",
    })),
    edges,
  });
  await publishGraph(env.GRAPH_DB, fingerprint, blob);
}

function dot(a: Float64Array, b: Float64Array): number {
  let s = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) s += a[i] * b[i];
  return s;
}

function bump<K>(map: Map<K, number>, key: K, val: number): void {
  map.set(key, (map.get(key) ?? 0) + val);
}

// Lightweight community detection (label propagation) as a Louvain stand-in.
function labelPropagation(adj: number[][]): number[] {
  const n = adj.length;
  let labels = Array.from({ length: n }, (_, i) => i);
  for (let iter = 0; iter < 8; iter++) {
    const nextLabels = labels.map((currentLabel, i) => {
      if (!adj[i].length) return currentLabel;
      const counts = new Map<number, number>();
      for (const j of adj[i]) bump(counts, labels[j], 1);
      let best = currentLabel;
      let bestCount = -1;
      for (const [label, count] of counts) {
        if (count > bestCount) {
          bestCount = count;
          best = label;
        }
      }
      return best;
    });
    const changed = nextLabels.some((label, index) => label !== labels[index]);
    labels = nextLabels;
    if (!changed) break;
  }
  // Re-index labels to a dense 0..k range.
  const remap = new Map<number, number>();
  return labels.map((l) => {
    if (!remap.has(l)) remap.set(l, remap.size);
    return remap.get(l)!;
  });
}
