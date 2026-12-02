import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../env";
import type { SubscriptionRow } from "../db";

const mocks = vi.hoisted(() => ({
  addUrlToLibrary: vi.fn(),
  fetchFeed: vi.fn(),
  resolveFeedUrl: vi.fn(),
  fetchMetadata: vi.fn(),
}));

vi.mock("../lib/ingest", () => ({
  addUrlToLibrary: mocks.addUrlToLibrary,
}));

vi.mock("../lib/feed", () => ({
  fetchFeed: mocks.fetchFeed,
  resolveFeedUrl: mocks.resolveFeedUrl,
}));

vi.mock("./container", () => ({
  fetchMetadata: mocks.fetchMetadata,
}));

import { pollDueSubscriptions, pollSubscription } from "./subscriptions";

interface RecordedQuery {
  sql: string;
  bindings: unknown[];
}

type PollTestRow = SubscriptionRow & {
  channel_feed_url: string | null;
  channel_title: string | null;
  channel_image_url: string | null;
  poll_queued_at: string | null;
};

function subscription(overrides: Partial<PollTestRow> = {}): PollTestRow {
  return {
    id: 7,
    user_id: 11,
    channel_id: null,
    platform: "rss",
    feed_url: "https://legacy.example/feed.xml",
    title: null,
    interval_minutes: 60,
    window_days: 90,
    min_published_at: null,
    enabled: 1,
    last_checked_at: null,
    last_seen_guid: null,
    last_status: null,
    last_error: null,
    last_entry_count: 0,
    last_new_count: 0,
    consecutive_failures: 0,
    folder_id: 3,
    poll_queued_at: null,
    created_at: "2026-01-01T00:00:00.000Z",
    channel_feed_url: null,
    channel_title: null,
    channel_image_url: null,
    ...overrides,
  };
}

function fakeEnv(row: ReturnType<typeof subscription> | null) {
  const queries: RecordedQuery[] = [];
  const sends: unknown[] = [];
  const DB = {
    prepare(sql: string) {
      const query: RecordedQuery = { sql, bindings: [] };
      queries.push(query);
      const statement = {
        bind(...bindings: unknown[]) {
          query.bindings = bindings;
          return statement;
        },
        async first() {
          return sql.includes("SELECT subscription.*") ? row : null;
        },
        async all() {
          return { results: [] };
        },
        async run() {
          return { success: true };
        },
      };
      return statement;
    },
  };
  return {
    env: {
      DB,
      PIPELINE: { send: async (message: unknown) => { sends.push(message); } },
    } as unknown as Env,
    queries,
    sends,
  };
}

const feed = {
  title: "Shared show title",
  entries: [{
    title: "Episode",
    link: "https://example.com/episodes/1",
    guid: "episode-1",
    published: "2026-08-01T00:00:00.000Z",
    audio: "https://cdn.example.com/episodes/1.mp3",
    duration_s: 700,
    thumbnail: "https://cdn.example.com/show.jpg",
  }],
};

describe("subscription channel polling", () => {
  afterEach(() => vi.unstubAllGlobals());

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => new Response(null)));
    mocks.fetchFeed.mockResolvedValue(feed);
    mocks.resolveFeedUrl.mockImplementation(async (url: string) => url);
    mocks.addUrlToLibrary.mockResolvedValue({ item: { id: 19 } });
    mocks.fetchMetadata.mockResolvedValue({ duration_s: null });
  });

  it("uses a migrated channel feed and passes its channel through ingest", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null));
    vi.stubGlobal("fetch", fetch);
    const { env, queries } = fakeEnv(subscription({
      channel_id: 5,
      channel_feed_url: "https://canonical.example/feed.xml",
      channel_title: "Old shared title",
    }));

    await expect(pollSubscription(env, 7)).resolves.toBe(1);

    expect(mocks.fetchFeed).toHaveBeenCalledWith(env, "https://canonical.example/feed.xml");
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([feed.entries[0].link]);
    expect(mocks.addUrlToLibrary).toHaveBeenCalledWith(
      env,
      11,
      "https://cdn.example.com/episodes/1.mp3",
      expect.objectContaining({
        subscriptionId: 7,
        feedUrl: "https://canonical.example/feed.xml",
        channelId: 5,
      }),
    );
    const metadataUpdate = queries.find((query) => query.sql.includes("UPDATE channel"));
    expect(metadataUpdate?.bindings).toEqual([
      "Shared show title",
      "https://cdn.example.com/show.jpg",
      expect.any(String),
      5,
    ]);
  });

  it("falls back to the legacy feed for an unmigrated follow", async () => {
    const { env } = fakeEnv(subscription());

    await expect(pollSubscription(env, 7)).resolves.toBe(1);

    expect(mocks.fetchFeed).toHaveBeenCalledWith(env, "https://legacy.example/feed.xml");
    expect(mocks.addUrlToLibrary).toHaveBeenCalledWith(
      env,
      11,
      "https://cdn.example.com/episodes/1.mp3",
      expect.objectContaining({
        feedUrl: "https://legacy.example/feed.xml",
        channelId: null,
      }),
    );
  });

  it("does not advance the cursor past a failed ingest entry", async () => {
    const { env, queries } = fakeEnv(subscription());
    mocks.fetchFeed.mockResolvedValue({
      title: "Shared show title",
      entries: [
        { ...feed.entries[0], guid: "newest", link: "https://example.com/newest" },
        { ...feed.entries[0], guid: "failed", link: "https://example.com/failed" },
        { ...feed.entries[0], guid: "oldest", link: "https://example.com/oldest" },
      ],
    });
    mocks.addUrlToLibrary
      .mockReset()
      .mockResolvedValueOnce({ item: { id: 17 } })
      .mockRejectedValueOnce(new Error("transient D1 failure"));

    await expect(pollSubscription(env, 7)).resolves.toBe(1);

    expect(mocks.addUrlToLibrary).toHaveBeenCalledTimes(2);
    const successUpdate = queries.find((query) =>
      query.sql.includes("last_seen_guid = COALESCE"),
    );
    expect(successUpdate?.bindings[1]).toBe("oldest");
    expect(
      queries.some((query) => query.sql.includes("consecutive_failures = consecutive_failures + 1")),
    ).toBe(true);
  });

  it("does nothing when the follow is gone", async () => {
    const { env } = fakeEnv(null);

    await expect(pollSubscription(env, 7)).resolves.toBe(0);

    expect(mocks.fetchFeed).not.toHaveBeenCalled();
    expect(mocks.addUrlToLibrary).not.toHaveBeenCalled();
  });

  it("skips clips shorter than the floor and keeps the rest", async () => {
    const { env } = fakeEnv(subscription());
    mocks.fetchFeed.mockResolvedValue({
      title: "Shared show title",
      entries: [
        { ...feed.entries[0], guid: "long", link: "https://example.com/long", duration_s: 301 },
        { ...feed.entries[0], guid: "clip", link: "https://example.com/clip", duration_s: 299 },
      ],
    });

    await expect(pollSubscription(env, 7)).resolves.toBe(1);

    expect(mocks.addUrlToLibrary).toHaveBeenCalledTimes(1);
    expect(mocks.addUrlToLibrary.mock.calls[0][2]).toBe("https://cdn.example.com/episodes/1.mp3");
  });

  it("asks the source for a duration the feed omitted", async () => {
    const { env } = fakeEnv(subscription({ platform: "bilibili" }));
    mocks.fetchFeed.mockResolvedValue({
      title: "UP creator",
      entries: [
        {
          title: null,
          link: "https://www.bilibili.com/video/BV1clip",
          guid: "BV1clip",
          published: null,
          audio: null,
          duration_s: null,
        },
        {
          title: null,
          link: "https://www.bilibili.com/video/BV1full",
          guid: "BV1full",
          published: null,
          audio: null,
          duration_s: null,
        },
      ],
    });
    mocks.fetchMetadata.mockImplementation(async (_env: unknown, url: string) => ({
      duration_s: url.endsWith("BV1clip") ? 47 : 1800,
      published_at: "2026-08-01T00:00:00.000Z",
    }));

    await expect(pollSubscription(env, 7)).resolves.toBe(1);

    expect(mocks.fetchMetadata).toHaveBeenCalledTimes(2);
    expect(mocks.addUrlToLibrary).toHaveBeenCalledTimes(1);
    expect(mocks.addUrlToLibrary.mock.calls[0][2]).toBe("https://www.bilibili.com/video/BV1full");
  });

  it("prefers the resolved video over the audio enclosure and keeps the GUID for polling", async () => {
    const { env } = fakeEnv(subscription());
    const playbackUrl = "https://www.bilibili.com/video/BV1ZH11z9EWf";
    const fetch = vi.fn().mockResolvedValue(Response.redirect(playbackUrl));
    vi.stubGlobal("fetch", fetch);
    mocks.fetchFeed.mockResolvedValue({
      title: "UP creator",
      entries: [{
        title: null,
        link: "https://share.example/v/LP6XffW",
        guid: "old-video-id",
        audio: feed.entries[0].audio,
        published: null,
      }],
    });
    mocks.fetchMetadata.mockResolvedValue({ duration_s: 700, published_at: "2026-08-01T00:00:00.000Z" });

    await expect(pollSubscription(env, 7)).resolves.toBe(1);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(mocks.fetchMetadata).toHaveBeenCalledWith(env, playbackUrl, "bilibili");
    expect(mocks.addUrlToLibrary).toHaveBeenCalledWith(env, 11, playbackUrl, expect.objectContaining({
      platform: "bilibili",
      external_id: null,
      resolvePlaybackUrl: false,
    }));
  });

  it("checks the resolved YouTube video's duration before advancing the feed", async () => {
    const { env } = fakeEnv(subscription());
    const playbackUrl = "https://www.youtube.com/watch?v=5_D-Vp58UtM";
    const link = "https://share.example/episode?v=OldVideo123";
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.redirect(playbackUrl))
      .mockResolvedValueOnce(new Response('{"lengthSeconds":"700"}'));
    vi.stubGlobal("fetch", fetch);
    mocks.fetchFeed.mockResolvedValue({
      entries: [{ ...feed.entries[0], link, guid: "OldVideo123", duration_s: null }],
    });

    await expect(pollSubscription(env, 7)).resolves.toBe(1);

    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([link, playbackUrl]);
    expect(mocks.addUrlToLibrary).toHaveBeenCalledWith(env, 11, playbackUrl, expect.objectContaining({
      platform: "youtube",
      external_id: null,
    }));
  });

  it("windows an undated feed from the newest entry backwards", async () => {
    const { env, queries } = fakeEnv(subscription({
      platform: "bilibili",
      min_published_at: "2026-06-15T00:00:00.000Z",
    }));
    const undated = (guid: string) => ({
      title: null,
      link: `https://www.bilibili.com/video/${guid}`,
      guid,
      published: null,
      audio: null,
      duration_s: null,
    });
    mocks.fetchFeed.mockResolvedValue({
      title: "UP creator",
      entries: [undated("BVnew"), undated("BVold"), undated("BVancient")],
    });
    mocks.fetchMetadata.mockImplementation(async (_env: unknown, url: string) => ({
      duration_s: 1800,
      published_at: url.endsWith("BVnew") ? "2026-08-01T00:00:00.000Z" : "2020-01-01T00:00:00.000Z",
    }));

    await expect(pollSubscription(env, 7)).resolves.toBe(1);

    // The walk stops at the first entry older than the window, so the ancient
    // upload is never even resolved.
    expect(mocks.fetchMetadata).toHaveBeenCalledTimes(2);
    expect(mocks.addUrlToLibrary).toHaveBeenCalledTimes(1);
    expect(mocks.addUrlToLibrary.mock.calls[0][2]).toBe("https://www.bilibili.com/video/BVnew");
    const successUpdate = queries.find((query) => query.sql.includes("last_seen_guid = COALESCE"));
    expect(successUpdate?.bindings[1]).toBe("BVnew");
  });

  it("leaves the cursor alone when an undated entry cannot be resolved", async () => {
    const { env, queries } = fakeEnv(subscription({
      platform: "bilibili",
      min_published_at: "2026-06-15T00:00:00.000Z",
    }));
    mocks.fetchFeed.mockResolvedValue({
      title: "UP creator",
      entries: [{
        title: null,
        link: "https://www.bilibili.com/video/BVmystery",
        guid: "BVmystery",
        published: null,
        audio: null,
        duration_s: null,
      }],
    });
    mocks.fetchMetadata.mockRejectedValue(new Error("container 503"));

    await expect(pollSubscription(env, 7)).resolves.toBe(0);

    expect(mocks.addUrlToLibrary).not.toHaveBeenCalled();
    const successUpdate = queries.find((query) => query.sql.includes("last_seen_guid = COALESCE"));
    expect(successUpdate?.bindings[1]).toBeNull();
  });

  it("keeps a dated entry whose duration cannot be resolved", async () => {
    const { env } = fakeEnv(subscription({ platform: "bilibili" }));
    mocks.fetchFeed.mockResolvedValue({
      title: "UP creator",
      entries: [{
        title: null,
        link: "https://www.bilibili.com/video/BV1unknown",
        guid: "BV1unknown",
        published: "2026-08-01T00:00:00.000Z",
        audio: null,
        duration_s: null,
      }],
    });
    mocks.fetchMetadata.mockRejectedValue(new Error("container 503"));

    await expect(pollSubscription(env, 7)).resolves.toBe(1);

    expect(mocks.addUrlToLibrary).toHaveBeenCalledTimes(1);
  });

  it("polls every follow that has a feed, retaining the migration fallback", async () => {
    const { env, queries } = fakeEnv(subscription());

    await pollDueSubscriptions(env);

    const dueQuery = queries[0].sql;
    expect(dueQuery).toContain("LEFT JOIN channel");
    expect(dueQuery).not.toContain("enabled");
    expect(dueQuery).toContain("COALESCE(channel.feed_url, subscription.feed_url)");
  });

  it("does not enqueue a second poll while one is still waiting", async () => {
    const { env, queries, sends } = fakeEnv(null);
    const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
    (env.DB as unknown as { prepare: (sql: string) => unknown }).prepare = (sql: string) => {
      const query: RecordedQuery = { sql, bindings: [] };
      queries.push(query);
      const statement = {
        bind(...bindings: unknown[]) { query.bindings = bindings; return statement; },
        async all() {
          return {
            results: [
              { id: 1, interval_minutes: 60, last_checked_at: minutesAgo(90), poll_queued_at: null },
              { id: 2, interval_minutes: 60, last_checked_at: minutesAgo(90), poll_queued_at: minutesAgo(20) },
              { id: 3, interval_minutes: 60, last_checked_at: minutesAgo(300), poll_queued_at: minutesAgo(180) },
              { id: 4, interval_minutes: 60, last_checked_at: minutesAgo(10), poll_queued_at: null },
            ],
          };
        },
        async run() { return { success: true }; },
      };
      return statement;
    };

    await pollDueSubscriptions(env);

    expect(sends).toEqual([
      { kind: "poll", subscription_id: 1 },
      { kind: "poll", subscription_id: 3 },
    ]);
    const leases = queries.filter((q) => q.sql.includes("SET poll_queued_at = ?"));
    expect(leases.map((q) => q.bindings[1])).toEqual([1, 3]);
  });

  it("skips a duplicate poll for a follow that was just checked", async () => {
    const { env, queries } = fakeEnv(subscription({
      last_checked_at: new Date(Date.now() - 5 * 60_000).toISOString(),
    }));

    await expect(pollSubscription(env, 7)).resolves.toBe(0);

    expect(mocks.fetchFeed).not.toHaveBeenCalled();
    expect(queries.some((q) => q.sql.includes("SET poll_queued_at = NULL"))).toBe(true);
  });

  it("drops a stale poll request already satisfied by a later poll", async () => {
    const { env, queries } = fakeEnv(subscription({
      last_checked_at: new Date(Date.now() - 45 * 60_000).toISOString(),
    }));

    await expect(pollSubscription(env, 7, false, new Date(Date.now() - 3 * 3600_000))).resolves.toBe(0);

    expect(mocks.fetchFeed).not.toHaveBeenCalled();
    expect(queries.some((q) => q.sql.includes("SET poll_queued_at = NULL"))).toBe(false);
  });

  it("leaves the lease to a newer queued poll request", async () => {
    const { env, queries } = fakeEnv(subscription({
      last_checked_at: new Date(Date.now() - 90 * 60_000).toISOString(),
      poll_queued_at: new Date(Date.now() - 10 * 60_000).toISOString(),
    }));

    await expect(pollSubscription(env, 7, false, new Date(Date.now() - 80 * 60_000))).resolves.toBe(0);

    expect(mocks.fetchFeed).not.toHaveBeenCalled();
    expect(queries.some((q) => q.sql.includes("SET poll_queued_at = NULL"))).toBe(false);
  });

  it("runs the poll request that owns the lease", async () => {
    const leasedAt = Date.now() - 10 * 60_000;
    const { env } = fakeEnv(subscription({
      last_checked_at: new Date(Date.now() - 90 * 60_000).toISOString(),
      poll_queued_at: new Date(leasedAt).toISOString(),
    }));

    await expect(pollSubscription(env, 7, false, new Date(leasedAt + 50))).resolves.toBe(1);

    expect(mocks.fetchFeed).toHaveBeenCalledTimes(1);
  });

  it("polls a just-checked follow when the user forces it", async () => {
    const { env } = fakeEnv(subscription({
      last_checked_at: new Date(Date.now() - 5 * 60_000).toISOString(),
    }));

    await expect(pollSubscription(env, 7, true)).resolves.toBe(1);

    expect(mocks.fetchFeed).toHaveBeenCalledTimes(1);
  });
});
