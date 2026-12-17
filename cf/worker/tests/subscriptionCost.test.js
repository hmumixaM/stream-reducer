import { afterEach, expect, it, vi } from "vitest";
import { database } from "./sqlite.mjs";
import { fetchFeed } from "../src/lib/feed";
import { pollDueSubscriptions, pollSubscription } from "../src/pipeline/subscriptions";
import { handleMessage } from "../src/pipeline/consumer";
import { fetchFeedEntries } from "../src/pipeline/container";
import { addUrlToLibrary } from "../src/lib/ingest";

vi.mock("../src/pipeline/container", () => ({ fetchFeedEntries: vi.fn() }));
vi.mock("../src/lib/ingest", () => ({ addUrlToLibrary: vi.fn() }));

const url = "https://www.youtube.com/feeds/videos.xml?channel_id=UC1234567890123456789012";
function video(id) {
  return { external_id: id, title: id, published: "2026-12-15T00:00:00Z", duration_s: 600 };
}
let db;
afterEach(() => {
  db?.close();
  db = undefined;
  vi.resetAllMocks();
});

it("only trusts a short video page when the subscriber's cursor is present", async () => {
  fetchFeedEntries.mockResolvedValueOnce([video("new")])
    .mockResolvedValueOnce([video("new"), video("middle"), video("old")])
    .mockResolvedValueOnce([video("BV1")]).mockResolvedValueOnce([]);
  const full = await fetchFeed({}, url, "yt:video:old");
  expect(full.entries.map(e => e.guid)).toEqual(["yt:video:new", "yt:video:middle", "yt:video:old"]);
  await fetchFeed({}, "https://space.bilibili.com/123", "BV1");
  await fetchFeed({}, url);
  expect(fetchFeedEntries.mock.calls.map(c => c[2])).toEqual([15, 300, 15, 300]);
});

it("shares one extraction across due follows while respecting individual windows, leases and manual refresh", async () => {
  const state = database();
  db = state.db;
  const send = vi.fn();
  const env = { DB: state.DB, PIPELINE: { send } };
  db.exec(`INSERT INTO channel(id,platform,channel_key,key_kind,feed_url)
    VALUES(1,'youtube','123','provider_id','${url}');
    INSERT INTO user(id,email) VALUES(1,'a@example.com'),(2,'b@example.com'),(3,'c@example.com');
    INSERT INTO subscription(id,user_id,channel_id,feed_url,platform,last_seen_guid,min_published_at)
    VALUES (1,1,1,'${url}','youtube','yt:video:prev',NULL),
           (2,2,1,'${url}','youtube','yt:video:prev','2026-12-16'),
           (3,3,1,'${url}','youtube','yt:video:prev',NULL);`);
  await pollDueSubscriptions(env);
  expect(send).toHaveBeenCalledTimes(1);
  const msg = send.mock.calls[0][0];
  const now = new Date();
  db.prepare("UPDATE subscription SET poll_queued_at=? WHERE id=3").run(new Date(+now+120000).toISOString());
  fetchFeedEntries.mockResolvedValue([video("latest"), video("prev")]);
  addUrlToLibrary.mockResolvedValue({item:{id:42}});
  await handleMessage(env, msg, 1, now);
  await handleMessage(env, msg, 2, now);
  expect(fetchFeedEntries.mock.calls.map(c => c[2])).toEqual([15]);
  expect(addUrlToLibrary.mock.calls.map(c => [c[1], c[3].subscriptionId])).toEqual([[1,1]]);
  expect(db.prepare("SELECT last_seen_guid, poll_queued_at IS NULL AS cleared FROM subscription ORDER BY id").all())
    .toEqual([{last_seen_guid:"yt:video:latest",cleared:1}, {last_seen_guid:"yt:video:latest",cleared:1},
      {last_seen_guid:"yt:video:prev",cleared:0}]);
  await pollSubscription(env, 1, true);
  expect(fetchFeedEntries.mock.calls.map(c => c[2])).toEqual([15, 300]);
});
