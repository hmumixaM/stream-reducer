// Platform detection, share redirects and URL canonicalization for Worker ingest.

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
const BILIBILI_VIDEO_PATH = /^\/video\/(BV[0-9A-Za-z]{8,}|av\d+)\/?$/;
const YOUTUBE_VIDEO_PATH = /^\/(?:shorts|embed|live)\/([\w-]+)\/?$/;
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
  if (isHostOrSubdomain(host, "bilibili.com")) return "bilibili";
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
      vid = YOUTUBE_VIDEO_PATH.exec(parsed.pathname)?.[1] || parsed.searchParams.get("v") || "";
    }
    if (vid) return `https://www.youtube.com/watch?v=${vid}`;
  }

  if (platform === "bilibili") {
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

function redirectedPlaybackUrl(url: URL): string | null {
  const path = url.pathname;
  switch (detectPlatform(url.href)) {
    case "youtube": {
      const shortHost = isHostOrSubdomain(url.hostname, "youtu.be");
      const videoPath = shortHost ? /^\/([\w-]+)\/?$/ : YOUTUBE_VIDEO_PATH;
      const id = !shortHost && /^\/watch\/?$/.test(path)
        ? url.searchParams.get("v")
        : videoPath.exec(path)?.[1];
      return id && /^[\w-]{11}$/.test(id) ? normalizeUrl(url.href) : null;
    }
    case "bilibili": {
      const video = BILIBILI_VIDEO_PATH.exec(path);
      return video ? `https://www.bilibili.com/video/${video[1]}` : null;
    }
    case "apple_podcast":
      return /^\/(?:[^/]+\/)?podcast\/(?:[^/]+\/)?id\d+\/?$/.test(path) &&
        /^\d+$/.test(url.searchParams.get("i") ?? "") ? normalizeUrl(url.href) : null;
    case "xiaoyuzhou":
      return /^\/episode\/[0-9a-f]{24}\/?$/.test(path) ? normalizeUrl(url.href) : null;
    default:
      return null;
  }
}

function canProbeRedirect(url: URL): boolean {
  const host = url.hostname.replace(/\.$/, "");
  return (url.protocol === "https:" || url.protocol === "http:") &&
    !url.username && !url.password && !url.port &&
    host.includes(".") && !host.includes(":") && !/^[\d.]+$|\.(?:localhost|local|internal)$/.test(host);
}

// Try redirects for URLs without a recognized platform. Stop when a Location
// identifies a single video or episode, leaving its page to the source adapter.
export async function resolveMediaPlaybackUrl(rawUrl: string): Promise<string> {
  try {
    let url = new URL(rawUrl.trim());
    if (detectPlatform(url.href) !== "rss") return rawUrl;
    const signal = AbortSignal.timeout(5000);
    // Use the Worker's public global fetch for each untrusted hop.
    for (let hop = 0; hop < 4 && canProbeRedirect(url); hop++) {
      const response = await fetch(url, { redirect: "manual", signal });
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => undefined);
      if (!REDIRECT_STATUSES.has(response.status) || !location) break;

      url = new URL(location, url);
      if (!canProbeRedirect(url)) break;
      const playbackUrl = redirectedPlaybackUrl(url);
      if (playbackUrl) return playbackUrl;
    }
  } catch {
    // The original URL still belongs to the regular ingest path.
  }
  return rawUrl;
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
    if (BV_RE.test(path) || /\/av\d+/i.test(path)) return null;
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
    if (path.includes("/shorts/") || path.includes("/embed/") || YOUTUBE_VIDEO_PATH.test(path)) return null;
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
