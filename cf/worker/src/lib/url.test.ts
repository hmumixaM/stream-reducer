import { afterEach, describe, expect, it, vi } from "vitest";
import { detectPlatform, nonItemUrlError, normalizeUrl, resolveBilibiliShortUrl } from "./url";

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
    expect(normalizeUrl("https://b23.tv/BV1abcdefgh")).toBe("https://b23.tv/BV1abcdefgh");
  });
});

describe("resolveBilibiliShortUrl", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(["bili2233.cn", "b23.tv"])("resolves %s through its redirects", async (host) => {
    const shortUrl = `https://${host}/example`;
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.redirect("https://b23.tv/next", 302))
      .mockResolvedValueOnce(Response.redirect("https://m.bilibili.com/video/BV1ZH11z9EWf/?p=1&share_source=COPY", 307));
    vi.stubGlobal("fetch", fetch);

    expect(detectPlatform(shortUrl)).toBe("bilibili");
    expect(nonItemUrlError(shortUrl)).toBeNull();
    await expect(resolveBilibiliShortUrl(shortUrl)).resolves.toBe("https://www.bilibili.com/video/BV1ZH11z9EWf");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(String(fetch.mock.calls[0][0])).toBe(shortUrl);
    expect(String(fetch.mock.calls[1][0])).toBe("https://b23.tv/next");
    expect(fetch.mock.calls[0][1]).toMatchObject({ redirect: "manual" });
  });

  it.each([
    "https://bilibili.com.example.org/video/BV1ZH11z9EWf",
    "https://space.bilibili.com/19954576",
    "https://www.bilibili.com/video/BV1ZH11z9EWf/extra",
  ])("rejects redirects to %s without requesting that page", async (destination) => {
    const fetch = vi.fn().mockResolvedValue(Response.redirect(destination));
    vi.stubGlobal("fetch", fetch);

    await expect(resolveBilibiliShortUrl("https://bili2233.cn/example")).rejects.toThrow("didn't lead to a video");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("bounds a redirect loop", async () => {
    const shortUrl = "https://b23.tv/loop";
    const fetch = vi.fn().mockResolvedValue(Response.redirect(shortUrl));
    vi.stubGlobal("fetch", fetch);

    await expect(resolveBilibiliShortUrl(shortUrl)).rejects.toThrow("didn't lead to a video");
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
