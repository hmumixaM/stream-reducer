import { afterEach, describe, expect, it, vi } from "vitest";
import { nonItemUrlError, normalizeUrl, resolveBilibiliPlaybackUrl } from "./url";

describe("normalizeUrl", () => {
  it("canonicalizes YouTube watch URLs for dedup", () => {
    expect(
      normalizeUrl("https://www.youtube.com/watch?v=abc123&utm_source=x&feature=share"),
    ).toBe("https://www.youtube.com/watch?v=abc123");
    expect(normalizeUrl("https://youtu.be/abc123?si=share")).toBe(
      "https://www.youtube.com/watch?v=abc123",
    );
  });

  it("canonicalizes Bilibili BV URLs", () => {
    expect(
      normalizeUrl("https://www.bilibili.com/video/BV1abcdefgh/?vd_source=tracking"),
    ).toBe("https://www.bilibili.com/video/BV1abcdefgh");
  });

  it("keeps a BV-like short code for redirect resolution", () => {
    expect(normalizeUrl("https://share.example/BV1abcdefgh")).toBe("https://share.example/BV1abcdefgh");
  });
});

describe("resolveBilibiliPlaybackUrl", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("resolves relative and cross-domain redirects to a Bilibili playback URL", async () => {
    const shortUrl = "https://share.example/example";
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "/next" } }))
      .mockResolvedValueOnce(Response.redirect("https://another.example/next", 308))
      .mockResolvedValueOnce(Response.redirect("https://m.bilibili.com/video/BV1ZH11z9EWf/?p=1&share_source=COPY", 307));
    vi.stubGlobal("fetch", fetch);

    expect(nonItemUrlError(shortUrl)).toBeNull();
    await expect(resolveBilibiliPlaybackUrl(shortUrl)).resolves.toBe("https://www.bilibili.com/video/BV1ZH11z9EWf");
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
      shortUrl, "https://share.example/next", "https://another.example/next",
    ]);
    expect(fetch.mock.calls[0][1]).toMatchObject({ redirect: "manual" });
  });

  it.each([
    "https://bilibili.com.example.org/video/BV1ZH11z9EWf",
    "https://space.bilibili.com/19954576",
    "https://audio.example/episode.mp3",
  ])("keeps the original URL when %s is the end of the chain", async (destination) => {
    const shortUrl = "https://share.example/example";
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.redirect(destination))
      .mockResolvedValueOnce(new Response(null));
    vi.stubGlobal("fetch", fetch);

    await expect(resolveBilibiliPlaybackUrl(shortUrl)).resolves.toBe(shortUrl);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("avoids an extra request for a direct Bilibili URL", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const url = "https://www.bilibili.com/video/BV1ZH11z9EWf";

    await expect(resolveBilibiliPlaybackUrl(url)).resolves.toBe(url);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps the original URL when the redirect request fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("request timed out")));
    const url = "https://episodes.example/episode";

    await expect(resolveBilibiliPlaybackUrl(url)).resolves.toBe(url);
  });

  it("stops before following a redirect to a private address", async () => {
    const url = "https://share.example/redirect";
    const fetch = vi.fn().mockResolvedValue(Response.redirect("http://127.0.0.1/"));
    vi.stubGlobal("fetch", fetch);

    await expect(resolveBilibiliPlaybackUrl(url)).resolves.toBe(url);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("bounds a redirect loop", async () => {
    const shortUrl = "https://share.example/loop";
    const fetch = vi.fn().mockResolvedValue(Response.redirect(shortUrl));
    vi.stubGlobal("fetch", fetch);

    await expect(resolveBilibiliPlaybackUrl(shortUrl)).resolves.toBe(shortUrl);
    expect(fetch).toHaveBeenCalledTimes(4);
  });
});

describe("nonItemUrlError", () => {
  it("turns down text that is not a link", () => {
    // A pasted headline used to become an item that failed at download time.
    expect(nonItemUrlError("【特朗普收入曝光，一年狂揽$22亿，竟然是靠…】")).toMatch(/isn't a link/);
    expect(nonItemUrlError("www.example.com/episode")).toMatch(/isn't a link/);
  });

  it("turns down non-http schemes", () => {
    expect(nonItemUrlError("javascript:alert(1)")).toMatch(/http\(s\)/);
    expect(nonItemUrlError("file:///etc/passwd")).toMatch(/http\(s\)/);
  });

  it("keeps accepting single episodes", () => {
    expect(nonItemUrlError("https://www.bilibili.com/video/BV1abcdefgh")).toBeNull();
    expect(nonItemUrlError("https://www.youtube.com/watch?v=abc123")).toBeNull();
    expect(nonItemUrlError("https://www.xiaoyuzhoufm.com/episode/abc")).toBeNull();
  });
});
