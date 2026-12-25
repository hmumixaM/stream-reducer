import { afterEach, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { handleRequestError } from "../src/lib/requestErrors";
import { sourceRoutes } from "../src/routes/sources";

vi.mock("@cloudflare/containers", () => ({ Container: class {} }));
afterEach(() => vi.restoreAllMocks());

it.each([
  [new Error("D1_ERROR: private SQL", { cause: new Error("LIKE or GLOB pattern too complex: SQLITE_ERROR") }), "d1_pattern_too_long"],
  [Object.assign(new Error("Network connection lost"), { stack: "at send (cloudflare-internal:d1-api:1:1)" }), "d1_connection_lost"],
  [new Error("Network connection lost"), "exception"],
])("classifies request failures as %s → %s without leaking private data", async (error, reason) => {
  const logs = vi.spyOn(console, "error").mockImplementation(() => {});
  const app = new Hono().onError(handleRequestError);
  app.get("/items/:id", () => { throw error; });
  app.all("*", c => c.notFound());
  const res = await app.request("/items/private-id?q=private-token");
  expect(res.status).toBe(500);
  expect(await res.text()).toBe("Internal Server Error");
  expect(logs).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    status: 500, route: "/items/:id", reason,
  }));
  expect(JSON.stringify(logs.mock.calls)).not.toContain("private");
});

it("keeps source catalog failures as sanitized 502s with the actual D1 reason", async () => {
  const logs = vi.spyOn(console, "error").mockImplementation(() => {});
  const app = new Hono().onError(handleRequestError).route("/api/sources", sourceRoutes);
  const DB = { prepare() { throw new Error("D1_ERROR: D1 DB is overloaded"); } };
  const res = await app.request("/api/sources/search", {}, { DB });
  expect(res.status).toBe(502);
  expect(await res.text()).not.toContain("D1_ERROR");
  expect(logs).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    message: "source_request_failed", route: "/api/sources/search", reason: "d1_overloaded",
  }));
});

it("preserves HTTPException responses without logging client errors", async () => {
  const logs = vi.spyOn(console, "error").mockImplementation(() => {});
  const app = new Hono().onError(handleRequestError);
  app.get("/", () => { throw new HTTPException(429, { res: new Response("limit", { headers: { "Retry-After": "30" } }) }); });
  const res = await app.request("/");
  expect(res.status).toBe(429);
  expect(res.headers.get("Retry-After")).toBe("30");
  expect(await res.text()).toBe("limit");
  expect(logs).not.toHaveBeenCalled();
});
