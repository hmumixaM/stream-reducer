// Platform detection and URL canonicalization for Worker ingest. Bilibili
// share links are expanded before the container receives the playback URL.

import { isBilibiliListUrl } from "./bilibili";

export type Platform =
  | "youtube"
  | "bilibili"
  | "apple_podcast"
  | "xiaoyuzhou"
  | "rss"
  | "unknown";

const TRACKING_PARAMS = new Set([
  "spm_id_from", "vd_source", "from_source", "from_spmid", "from", "spmid",
  "share_source", "share_medium", "share_plat", "share_session_id", "share_tag",
  "share_times", "unique_k", "buvid", "is_story_h5", "p_av_id", "bbid", "ts",
  "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
  "feature", "ab_channel", "pp", "si", "gclid", "fbclid",
]);

const BV_RE = /BV[0-9A-Za-z]{8,}/;
const BILIBILI_SHORT_HOSTS = new Set(["b23.tv", "bili2233.cn"]);
const BILIBILI_VIDEO_HOSTS = new Set(["bilibili.com", "www.bilibili.com", "m.bilibili.com"]);
const BILIBILI_VIDEO_PATH = /^\/video\/(BV[0-9A-Za-z]{8,}|av\d+)\/?$/;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function isHostOrSubdomain(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

export function detectPlatform(url: string): Platform {
  let host = "";
  try {
    host = (new URL(url).hostname || "").toLowerCase();
  } catch {
    return "rss";
  }
  if (
    ["youtube.com", "youtu.be", "youtube-nocookie.com"].some((domain) =>
      isHostOrSubdomain(host, domain),
    )
  )
    return "youtube";
  if (isHostOrSubdomain(host, "bilibili.com") || BILIBILI_SHORT_HOSTS.has(host)) return "bilibili";
  if (
    isHostOrSubdomain(host, "podcasts.apple.com") ||
    isHostOrSubdomain(host, "podcast.apple.com")
  )
    return "apple_podcast";
  if (isHostOrSubdomain(host, "xiaoyuzhoufm.com")) return "xiaoyuzhou";
  return "rss";
}

export function normalizeUrl(rawUrl: string): string {
  const url = (rawUrl || "").trim();
  if (!url) return url;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  const host = (parsed.hostname || "").toLowerCase();
  const platform = detectPlatform(url);

  if (platform === "youtube") {
    let vid = "";
    if (host.endsWith("youtu.be")) {
      vid = parsed.pathname.replace(/^\/+/, "").split("/")[0];
    } else if (parsed.pathname.includes("/shorts/")) {
      vid = parsed.pathname.split("/shorts/")[1].split("/")[0];
    } else if (parsed.pathname.includes("/embed/")) {
      vid = parsed.pathname.split("/embed/")[1].split("/")[0];
    } else {
      vid = parsed.searchParams.get("v") || "";
    }
    if (vid) return `https://www.youtube.com/watch?v=${vid}`;
  }

  if (platform === "bilibili" && !BILIBILI_SHORT_HOSTS.has(host)) {
    const m = BV_RE.exec(parsed.pathname) || BV_RE.exec(url);
    if (m) return `https://www.bilibili.com/video/${m[0]}`;
  }

  const kept: [string, string][] = [];
  for (const [k, v] of parsed.searchParams.entries()) {
    if (!TRACKING_PARAMS.has(k.toLowerCase())) kept.push([k, v]);
  }
  const qs = new URLSearchParams(kept).toString();
  return `${parsed.origin}${parsed.pathname}${qs ? `?${qs}` : ""}`;
}

// Read only the shortener's Location. Fetching the playback page here would
// bypass the Bilibili adapter's session and can encounter HTTP 412.
export async function resolveBilibiliShortUrl(rawUrl: string): Promise<string> {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return rawUrl;
  }
  if (!BILIBILI_SHORT_HOSTS.has(url.hostname)) return rawUrl;

  const signal = AbortSignal.timeout(5000);
  for (let hop = 0; hop < 4; hop++) {
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port) break;
    url.protocol = "https:";
    const response = await fetch(url, { redirect: "manual", signal }).catch((cause) => {
      throw new Error("Couldn't open the Bilibili short link. Try again or paste the full video URL.", { cause });
    });
    await response.body?.cancel().catch(() => undefined);
    const location = response.headers.get("location");
    if (!REDIRECT_STATUSES.has(response.status) || !location) break;

    try {
      url = new URL(location, url);
    } catch {
      break;
    }
    if (BILIBILI_SHORT_HOSTS.has(url.hostname)) continue;
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port) break;
    const video = BILIBILI_VIDEO_HOSTS.has(url.hostname) && BILIBILI_VIDEO_PATH.exec(url.pathname);
    if (video) return `https://www.bilibili.com/video/${video[1]}`;
    break;
  }
  throw new Error("The Bilibili short link didn't lead to a video. Paste the full video URL.");
}

// Guard for manual library adds: a single video/episode is allowed, but a
// channel / user space / playlist / feed page is not (those belong in a
// subscription, which expands them at poll time). Adding a channel as an item
// makes yt-dlp treat it as a giant playlist and hang. Returns a user-facing
// error string for non-item URLs, or null when the URL is an acceptable item.
// Only the video platforms (YouTube, Bilibili) are restricted; podcast/RSS/
// 小宇宙 links are single episodes and pass through.
export function nonItemUrlError(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    // Text that is not a link at all. Accepting it used to create an "rss" item
    // that only failed once the container tried to download it.
    return `This isn't a link: "${excerpt(trimmed)}" — paste a full URL starting with https://.`;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return `Only http(s) links can be added: "${excerpt(trimmed)}".`;
  }
  const host = (parsed.hostname || "").toLowerCase();
  const path = parsed.pathname;
  const platform = detectPlatform(rawUrl);

  if (platform === "bilibili") {
    if (host.endsWith("space.bilibili.com")) {
      // 合集/系列 lists are expandable playlists: the add path expands them into
      // their videos, so allow them here. A bare UP主 space (channel) is not a
      // single item and belongs in a subscription.
      if (isBilibiliListUrl(rawUrl)) return null;
      return "This is a Bilibili channel page, not a video — add it as a subscription, or open a specific 合集/系列 list.";
    }
    if (BV_RE.test(path) || /\/av\d+/i.test(path) || BILIBILI_SHORT_HOSTS.has(host)) return null;
    return "This Bilibili link isn't a single video — paste a /video/BV… URL, or add the channel as a subscription.";
  }

  if (platform === "youtube") {
    if (path.startsWith("/feeds/")) return "This is a YouTube feed, not a video.";
    if (/^\/(channel\/|c\/|user\/|@|playlist)/.test(path) || path === "/") {
      return "This is a YouTube channel/playlist, not a video — add it as a subscription instead.";
    }
    if (host.endsWith("youtu.be")) {
      return path.replace(/^\/+/, "") ? null : "Missing YouTube video id.";
    }
    if (path.includes("/shorts/") || path.includes("/embed/")) return null;
    if (path.includes("/watch")) {
      return parsed.searchParams.get("v") ? null : "Missing YouTube video id.";
    }
    return "This YouTube link isn't a single video.";
  }

  return null;
}

function excerpt(text: string): string {
  return text.length > 40 ? `${text.slice(0, 40)}…` : text;
}

// Split a free-text blob of URLs (whitespace/comma separated) into a clean list.
export function splitUrls(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((u) => u.trim())
    .filter(Boolean);
}
