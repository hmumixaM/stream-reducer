import type { Context, ErrorHandler } from "hono";
import { routePath } from "hono/route";

function failureReason(error: unknown) {
  let details = "";
  let d1Stack = false;
  for (let depth = 0; depth < 3 && error instanceof Error; depth++) {
    details += " " + error.message;
    d1Stack ||= error.stack?.includes("cloudflare-internal:d1-api") ?? false;
    error = error.cause;
  }
  if (/LIKE or GLOB pattern too complex/i.test(details)) return "d1_pattern_too_long";
  if (!d1Stack && !/\bD1(?:_\w+)?\b|\bSQLITE_/i.test(details)) return "exception";
  if (/overloaded|queued for too long/i.test(details)) return "d1_overloaded";
  if (/network connection lost|replica disconnected/i.test(details)) return "d1_connection_lost";
  if (/timed out|timeout/i.test(details)) return "d1_timeout";
  if (/SQLITE_/i.test(details)) return "d1_sql_error";
  return "d1_error";
}

export function logRequestFailure(
  c: Context, error: unknown, status: number,
  operation: "request" | "source_request" | "source_search" | "source_follow" = "request",
) {
  if (status < 500) return;
  // Only the route template and a bundle location, never the URL, SQL or raw error.
  console.error({
    message: operation + "_failed", method: c.req.method, route: routePath(c), status,
    reason: failureReason(error),
    location: error instanceof Error ? error.stack?.match(/\bindex\.js:\d+:\d+\b/)?.[0] : undefined,
  });
}

export const handleRequestError: ErrorHandler = (error, c) => {
  // Match Hono's default response handling, including HTTPException headers.
  if ("getResponse" in error) {
    const res = error.getResponse();
    logRequestFailure(c, error, res.status);
    return c.newResponse(res.body, res);
  }
  logRequestFailure(c, error, 500);
  return c.text("Internal Server Error", 500);
};
