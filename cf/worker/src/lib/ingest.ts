import type { Env } from "../env";
import { first, upsertItem, type ItemRow } from "../db";
import { linkChannelItem } from "./channels";
import { attachItemChannelBestEffort, linkItemFeed } from "./itemChannel";
import { detectPlatform, normalizeUrl, resolveMediaPlaybackUrl } from "./url";
import { priorityScore } from "./priority";
import { parseBilibiliUrl, fetchBilibiliEntries } from "./bilibili";

// Expand a playlist/collection URL into its member video URLs so a whole list
// can be added directly (each episode becomes its own library item). Currently
// supports Bilibili 合集/系列 lists; returns null when the URL is not an
// expandable list, so callers treat it as a single item.
export async function expandPlaylistUrls(env: Env, rawUrl: string): Promise<string[] | null> {
  const bili = parseBilibiliUrl(rawUrl);
  if (bili && bili.kind !== "space") {
    const entries = await fetchBilibiliEntries(env, bili);
    return entries.map((entry) => entry.link).filter((link): link is string => link !== null);
  }
  return null;
}

interface ItemMetadata {
  title?: string | null;
  author?: string | null;
  description?: string | null;
  duration_s?: number | null;
  published_at?: string | null;
  thumbnail?: string | null;
  external_id?: string | null;
  view_count?: number | null;
  like_count?: number | null;
  dislike_count?: number | null;
  // Channel id (YouTube). Used to derive the channel feed for the subscriber
  // -demand signal; not persisted on the item row itself.
  channel_id?: string | null;
}

const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

// Download a remote cover image and store it in R2, returning the app-relative
// `/media/...` path to serve it from (same pattern as audio + infographics).
// Why: Bilibili's hdslb.com CDN hotlink-protects images (403 on a third-party
// Referer) and hands back http:// URLs (mixed-content blocked on the https app),
// so the browser can't load them directly. Fetching server-side with a Bilibili
// Referer and re-serving from our own origin sidesteps both. Returns null (caller
// keeps the original URL) when the image is missing/unfetchable — a flaky cover
// must never fail an otherwise-successful pipeline run.
export async function cacheThumbnail(
  env: Env,
  itemId: number,
  url: string | null | undefined,
): Promise<string | null> {
  if (!url || !/^https?:\/\//.test(url)) return null;
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return null;
  }
  const headers: Record<string, string> = { "user-agent": BROWSER_UA };
  // hdslb.com (Bilibili) rejects hotlinking unless the Referer is bilibili.
  if (host.endsWith("hdslb.com")) headers["referer"] = "https://www.bilibili.com/";
  try {
    const res = await fetch(url, { headers });
    if (!res.ok) return null;
    const contentType = res.headers.get("content-type") || "image/jpeg";
    const ext = contentType.includes("png")
      ? "png"
      : contentType.includes("webp")
        ? "webp"
        : contentType.includes("gif")
          ? "gif"
          : "jpg";
    const key = `thumbnail/${itemId}.${ext}`;
    await env.MEDIA.put(key, await res.arrayBuffer(), { httpMetadata: { contentType } });
    return `/media/${key}`;
  } catch (err) {
    console.warn("thumbnail cache failed", { itemId, url, err: String(err) });
    return null;
  }
}

export async function persistItemMetadata(
  env: Env,
  itemId: number,
  m: ItemMetadata,
): Promise<void> {
  await env.DB.prepare(
    `UPDATE item SET
       title = COALESCE(?, title), author = COALESCE(?, author),
       description = COALESCE(?, description), duration_s = COALESCE(?, duration_s),
       published_at = COALESCE(?, published_at), thumbnail = COALESCE(?, thumbnail),
       external_id = COALESCE(?, external_id), view_count = COALESCE(?, view_count),
       like_count = COALESCE(?, like_count), dislike_count = COALESCE(?, dislike_count)
     WHERE id = ?`,
  )
    .bind(
      m.title ?? null,
      m.author ?? null,
      m.description ?? null,
      m.duration_s ?? null,
      m.published_at ?? null,
      m.thumbnail ?? null,
      m.external_id ?? null,
      m.view_count ?? null,
      m.like_count ?? null,
      m.dislike_count ?? null,
      itemId,
    )
    .run();
}

// Recompute an item's demand counters + priority score from current state:
//   request_count    = # of users who have it in their library
//   subscriber_demand = # of subscriptions (across all users) to each feed that
//                       produced this item for someone
export async function recomputePriority(env: Env, itemId: number): Promise<void> {
  const reqRow = await first<{ n: number }>(
    env.DB.prepare("SELECT COUNT(*) AS n FROM user_item WHERE item_id = ?").bind(itemId),
  );
  const request_count = reqRow?.n ?? 0;
  const interestRow = await first<{ n: number }>(
    env.DB.prepare("SELECT COUNT(*) AS n FROM item_interest WHERE item_id = ?").bind(itemId),
  );
  const interest_count = interestRow?.n ?? 0;

  // Count each follower once across both relationship models. channel_item is
  // authoritative after migration; item_feed preserves the same demand while
  // follows and historical items are being migrated in bounded batches.
  const subRow = await first<{ n: number }>(
    env.DB.prepare(
      `SELECT COUNT(DISTINCT user_id) AS n FROM subscription
        WHERE channel_id IN (
                SELECT channel_id FROM channel_item WHERE item_id = ?
              )
           OR feed_url IN (
                SELECT feed_url FROM item_feed WHERE item_id = ?
              )`,
    ).bind(itemId, itemId),
  );
  const subscriber_demand = subRow?.n ?? 0;

  const item = await first<ItemRow>(
    env.DB.prepare("SELECT view_count FROM item WHERE id = ?").bind(itemId),
  );
  const score = priorityScore({
    view_count: item?.view_count ?? 0,
    subscriber_demand,
    request_count,
    interest_count,
  });

  await env.DB.prepare(
    "UPDATE item SET request_count = ?, interest_count = ?, subscriber_demand = ?, priority_score = ? WHERE id = ?",
  )
    .bind(request_count, interest_count, subscriber_demand, score, itemId)
    .run();
}

interface AddResult {
  item: ItemRow;
  created: boolean;
  newlySaved: boolean;
}

export interface AddOptions {
  title?: string | null;
  external_id?: string | null;
  platform?: string;
  // Feed polling already selects its processing URL, including any redirects.
  resolvePlaybackUrl?: boolean;
  folderId?: number | null;
  subscriptionId?: number | null;
  // Feed/channel URL this item was ingested from (e.g. a subscription poll).
  feedUrl?: string | null;
  // Shared channel associated with a subscription poll.
  channelId?: number | null;
  // Feed-provided metadata (e.g. podcast RSS): authoritative for items whose
  // audio URL can't be scraped for rich metadata. Applied last so it wins.
  meta?: ItemMetadata;
}

// Core dedup primitive: ensure the global item exists, attach it to the user's
// library (waiting if still processing, done if already complete), bump demand,
// and enqueue processing only when the item isn't already done/in-flight.
export async function addUrlToLibrary(
  env: Env,
  userId: number,
  rawUrl: string,
  opts: AddOptions = {},
): Promise<AddResult | null> {
  const resolvedUrl = opts.resolvePlaybackUrl === false ? rawUrl : await resolveMediaPlaybackUrl(rawUrl);
  let url = normalizeUrl(resolvedUrl);
  if (!url) return null;
  let platform = resolvedUrl === rawUrl && opts.platform ? opts.platform : detectPlatform(url);
  let metadata: ItemMetadata | null = null;
  // Only prefetch metadata for MANUAL adds. Subscription adds already carry the
  // feed's metadata (title/description/thumbnail/duration via opts.meta), so the
  // extra fetchMetadata CONTAINER call is redundant — and under a poll burst it
  // spawns many meta-* container instances that compete with pipeline jobs for
  // the pool, tripping "Maximum number of running container instances exceeded".
  // The full pipeline run fetches complete metadata anyway.
  if (!opts.meta) {
    try {
      const { fetchMetadata } = await import("../pipeline/container");
      metadata = await fetchMetadata(env, url, platform);
    } catch (err) {
      console.warn("metadata prefetch failed", { url, err: String(err) });
    }
  }

  // The container can still recognize a Bilibili video if the Worker's
  // redirect request failed. Its generic RSS adapter never supplies a BV ID.
  const extractedId = metadata?.external_id;
  if (platform === "rss" && extractedId && /^BV[0-9A-Za-z]{8,}$/.test(extractedId)) {
    url = `https://www.bilibili.com/video/${extractedId}`;
    platform = "bilibili";
  }

  const { item, created } = await upsertItem(env, {
    source_url: url,
    platform,
    title: opts.title ?? opts.meta?.title ?? metadata?.title,
    external_id: opts.external_id ?? opts.meta?.external_id ?? metadata?.external_id,
  });

  // A subscription poll already knows the channel; a manual add derives it from
  // the platform + metadata + source URL (and, when that fails, the pipeline
  // retries attribution once processing completes).
  if (opts.channelId != null) {
    await linkChannelItem(env, opts.channelId, item.id);
  } else {
    await attachItemChannelBestEffort(env, { id: item.id, platform, source_url: url }, metadata);
  }
  await linkItemFeed(env, item.id, opts.feedUrl);

  // Known membership/paid-gated content: keep the terminal global record (so
  // dedup recognizes it and it's never reprocessed) but never (re)add it to a
  // library — member-only videos shouldn't appear there.
  if (item.status === "excluded") return null;

  // Mirror the cover into R2 (and rewrite to the /media path) at ingest, so the
  // SPA can show it immediately — raw remote covers either can't load (Bilibili
  // hdslb hotlink 403, http mixed-content) or aren't under our control.
  if (metadata) {
    const cached = await cacheThumbnail(env, item.id, metadata.thumbnail);
    await persistItemMetadata(env, item.id, cached ? { ...metadata, thumbnail: cached } : metadata);
  }
  // Feed metadata overrides the (often empty) scraped metadata for podcasts; its
  // cover (per-episode or the show fallback) is mirrored the same way.
  if (opts.meta) {
    const cached = await cacheThumbnail(env, item.id, opts.meta.thumbnail);
    await persistItemMetadata(env, item.id, cached ? { ...opts.meta, thumbnail: cached } : opts.meta);
  }

  const personalStatus = item.status === "done" ? "done" : "waiting";
  const existingUi = await first<{ id: number }>(
    env.DB.prepare("SELECT id FROM user_item WHERE user_id = ? AND item_id = ?").bind(
      userId,
      item.id,
    ),
  );
  const newlySaved = existingUi === null;
  await env.DB.prepare(
    `INSERT INTO user_item (user_id, item_id, folder_id, subscription_id, personal_status)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id, item_id) DO UPDATE SET
       folder_id = COALESCE(excluded.folder_id, user_item.folder_id),
       subscription_id = COALESCE(excluded.subscription_id, user_item.subscription_id)`,
  )
    .bind(userId, item.id, opts.folderId ?? null, opts.subscriptionId ?? null, personalStatus)
    .run();

  await recomputePriority(env, item.id);

  // Enqueue only when the content still needs processing and isn't mid-flight.
  const fresh = await first<ItemRow>(
    env.DB.prepare("SELECT * FROM item WHERE id = ?").bind(item.id),
  );
  if (fresh && (fresh.status === "queued" || fresh.status === "error")) {
    await env.ITEM_JOBS.send({ kind: "process", item_id: item.id });
  }
  return { item: fresh ?? item, created, newlySaved };
}
