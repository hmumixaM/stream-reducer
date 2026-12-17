import type { RssContainer, RssMessage } from "./lib/rss";
import type { PipelineContainer } from "./pipeline/container";
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

export interface Env {
  // Static assets (built SPA)
  ASSETS: Fetcher;

  // Storage / data
  DB: D1Database;
  GRAPH_DB: D1Database;
  VECTORIZE: VectorizeIndex;
  MEDIA: R2Bucket;
  CONTENT: R2Bucket;
  AI: Ai;
  OAUTH_KV: KVNamespace;
  // Persisted Bilibili auth: the current cookie + its refresh_token, rolled by
  // the cron-driven refresh (see lib/biliRefresh.ts).
  BILI_AUTH: KVNamespace;

  // OAuth API, injected by the @cloudflare/workers-oauth-provider wrapper into
  // the default/api handlers (used by the /oauth consent routes).
  OAUTH_PROVIDER: OAuthHelpers;

  // Queue + container
  PIPELINE: Queue<PipelineMessage>;
  // Item processing only. Kept off PIPELINE so a backlog of polls and side
  // jobs cannot delay the self-draining process chain.
  ITEM_JOBS: Queue<PipelineMessage>;
  BULLETIN_JOBS: Queue<PipelineMessage>;
  PIPELINE_CONTAINER: DurableObjectNamespace<PipelineContainer>;

  RSS_CONTAINER: DurableObjectNamespace<RssContainer>;
  RSS_JOBS: Queue<RssMessage>;
  RSS_ENABLED?: string;
  RSS_CONTAINER_GEN?: string;
  RSSHUB_BASE_URL?: string;
  FOLO_TOKEN?: string;
  FOLO_OWNER_EMAIL?: string;
  // 32-byte AES-GCM key encoded as 64 hex characters; per-connection cookies
  // are encrypted in D1 and never returned by reader/discovery endpoints.
  SUBSTACK_CREDENTIAL_KEY?: string;

  // Email (magic link)
  EMAIL: SendEmail;

  // Vars
  APP_ORIGIN: string;
  EMAIL_FROM: string;
  LLM_BASE_URL: string;
  LLM_MODEL: string;
  // Backup summarize model (same proxy). When non-empty, a summarize LLM call
  // that times out/errors on LLM_MODEL is retried once against this model.
  LLM_MODEL_FALLBACK?: string;
  // Image model for on-demand infographics (RightCode Draw API).
  LLM_MODEL_INFOGRAPHIC: string;
  STT_MODEL: string;
  AUDIO_OFFLOAD_URL?: string;
  AUDIO_OFFLOAD_TOKEN?: string;
  EMBEDDING_DIM: string;
  SUBSCRIPTION_WINDOW_DAYS: string;
  SUBSCRIPTION_MIN_DURATION_S?: string;
  GRAPH_KNN_K: string;
  GRAPH_SIM_THRESHOLD: string;
  // Number of WARP SOCKS5 proxies the pipeline container brings up for yt-dlp
  // egress rotation (defaults to "2" in the container if unset).
  WARP_INSTANCES?: string;
  // Optional single proxy (http(s)://… / socks5://…) for yt-dlp egress; only
  // used when PROXY_URLS (WARP rotation) is not set.
  YT_DLP_PROXY?: string;
  // Tailscale exit-node address used as a residential YouTube fallback.
  TS_EXIT_NODE?: string;
  // Container instance-key generation. Bump (in wrangler.jsonc vars) to force
  // every job onto a brand-new container instance running the freshly built
  // image (otherwise long-lived instances keep a stale image after a deploy).
  CONTAINER_GEN?: string;
  // Worker-side idle watchdog (ms): abort a streaming pipeline run if the
  // container emits no progress for this long (a genuine stall). Default 240000.
  PIPELINE_IDLE_MS?: string;

  // Secrets
  GEMINI_API_KEY: string;
  LLM_ACCESS_CLIENT_ID?: string;
  LLM_ACCESS_CLIENT_SECRET?: string;
  OPENROUTER_API_KEY: string;
  // RightCode Draw API key for gpt-image-2-vip infographic generation.
  RIGHTCODE_API_KEY: string;
  // Bilibili web cookies (Netscape values joined as "name=value; …"), used to
  // clear risk-control on the space/season/series feed APIs. Optional. This is
  // only the initial seed/fallback — the live cookie is kept in the BILI_AUTH KV
  // and auto-refreshed.
  BILIBILI_COOKIE?: string;
  // Bilibili persistent refresh token (browser localStorage `ac_time_value`),
  // required to seed the cookie auto-refresh. Optional.
  BILIBILI_REFRESH_TOKEN?: string;
  // Logged-in YouTube web cookies as a "name=value; …" header, injected into the
  // pipeline container so yt-dlp can authenticate (clears the bot wall / gated
  // content). Optional. Set via `wrangler secret put YOUTUBE_COOKIE`.
  YOUTUBE_COOKIE?: string;
  // Reusable ephemeral Tailscale auth key for userspace container nodes.
  TS_AUTHKEY?: string;

  // Comma-separated emails auto-granted admin on sign-in.
  ADMIN_EMAILS?: string;
  // Optional shared secret for headless maintenance: a request carrying a
  // matching `x-admin-token` header passes the admin guard without a session
  // (used for one-off repair/backfill scripts). Unset = disabled.
  ADMIN_TOKEN?: string;
}

// A unit of pipeline work. `kind` selects the action the queue consumer runs.
export type PipelineMessage =
  | { kind: "process"; item_id: number }
  | { kind: "resummarize"; item_id: number }
  | { kind: "structured_backfill"; item_id: number }
  | { kind: "headline_backfill"; item_id: number }
  | { kind: "infographic"; item_id: number }
  | { kind: "translate"; item_id: number; lang: string }
  | { kind: "bulletin_translate"; item_id: number; lang: string }
  | { kind: "bulletin_drain" }
  | { kind: "reading_summary"; item_id: number; lang?: string }
  | { kind: "poll"; subscription_id: number; additional_subscription_ids?: number[]; force?: boolean }
  | { kind: "content_tier" }
  | { kind: "graph_build"; force?: boolean }
  // Destroy container instances by full key (e.g. "job-4730-g35").
  | { kind: "release_containers"; keys: string[] };
