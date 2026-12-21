// Start the UI with npm --prefix frontend run dev. All data and mutations are local fixtures.
import assert from "node:assert/strict";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ headless: true, channel: "chrome" });
const base = process.env.FRONTEND_URL || "http://127.0.0.1:5173";
const page = await browser.newPage();
page.setDefaultTimeout(8000);
const errors = [], writes = [], agents = [];
page.on("pageerror", error => errors.push(error.message));
const user = { id: 9, email: "reader@example.com", preferred_language: "auto" };
const episode = {
  id: 1, platform: "youtube", source_url: "https://www.youtube.com/watch?v=sample", author: "Orbit",
  title: "Listening to the stars", headline: "Space telescopes reveal how stars form", duration_s: 2500,
  status: "done", created_at: "2026-12-10", saved: false,
};
const bulletin = {
  ...episode, source_title: episode.title, bulletin_intro_ready: true, localization_status: "done",
  bulletin_points: [{ text: "The sky looks different in infrared.", timestamp: 0 }, { text: "Dust can hide a star.", timestamp: 92 }],
  reading_summary: { status: "done", content: { lead: "How new stars form.", sections: [] } },
  key_point_details: [], markdown: "Notes", entities: [], quotes: [],
};
const article = { ...bulletin, title: "The night sky", platform: "article", content_type: "article", source_url: "https://example.com/sky" };
let signedIn = false, failSave = true;
await page.route("**/api/**", route => {
  const req = route.request();
  const { pathname: path, searchParams: params } = new URL(req.url());
  const send = json => route.fulfill({ json });
  if (req.method() !== "GET") writes.push(path);
  if (path === "/api/auth/me") return send({ user: signedIn ? user : null });
  if (path === "/api/items") return send(params.get("q") === "nothing" ? [] : [episode, { ...episode, id: 2, title: "More astronomy" }]);
  if (path === "/api/bulletin/6791") return send({ ...bulletin, id: 6791, source_url: "https://www.youtube.com/watch?v=NNnIGh9g6fA" });
  if (path === "/api/bulletin/1") return send(bulletin);
  if (path === "/api/items/1" || path === "/api/items/6791") return send(episode);
  if (path === "/api/bulletin/feed") return send({ items: params.get("source") ? [article] : [bulletin, article] });
  if (path === "/api/items/library") {
    if (failSave) {
      failSave = false;
      return route.fulfill({ status: 503, json: { error: "Try again" } });
    }
    return send([episode]);
  }
  if (path === "/api/rss/articles/1") {
    assert.equal(req.method(), "PATCH");
    assert.deepEqual(req.postDataJSON(), { saved: true });
    return send({ ok: true });
  }
  if (path === "/api/research/agents") {
    if (req.method() === "GET") return send(agents);
    const created = { ...req.postDataJSON(), id: 7, enabled: true };
    agents.push(created);
    return send(created);
  }
  if (path === "/api/research/ask") return send({
    question: req.postDataJSON().question, answer: "Recent observations [6]",
    sources: Array.from({ length: 6 }, (_, i) => ({ item_id: i + 1, title: "Study " + i, source_url: "https://example.com/" + i })),
  });
  return send([]);
});
const button = name => page.getByRole("button", { name, exact: true });
const link = name => page.getByRole("link", { name, exact: true });
const params = () => new URL(page.url()).searchParams;
async function layout(width) {
  await page.setViewportSize({ width, height: 850 });
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, page.url() + " at " + width);
}

try {
  await page.goto(base);
  await link("Play original at 0:00").waitFor();
  await layout(320);
  await button("Open navigation").click();
  await page.getByRole("dialog").waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await page.getByRole("dialog").count(), 0);
  await button("Next key point").click();
  assert.equal(new URL(await link("Play original at 1:32").getAttribute("href")).searchParams.get("t"), "92");
  await link("Read summary").click();
  await link("Back to list").click();
  await page.getByRole("searchbox").fill("star dust");
  await button("Search").click();
  assert.equal(params().get("q"), "star dust");
  await page.getByRole("combobox", { name: "Platform" }).selectOption("youtube");
  await page.getByLabel("Sort by").selectOption("views");
  await button("Headlines").click();
  await page.getByRole("article").first().getByRole("link").click();
  await page.locator(".reader-more summary").click();
  assert((await page.locator(".reader-more-content").boundingBox()).x >= 0);
  await page.keyboard.press("Escape");
  await link("Back to list").click();
  await page.getByRole("article").first().waitFor();
  assert.deepEqual(Object.fromEntries(params()), { q: "star dust", platform: "youtube", sort: "views" });
  assert.equal(await button("Headlines").getAttribute("aria-pressed"), "true");
  await page.getByRole("searchbox").fill("nothing");
  await button("Clear filters").click();
  assert.equal(params().toString(), "");
  assert.deepEqual(writes, []);

  signedIn = true;
  await page.goto(base + "/bulletin?source=5");
  await button("Clear article source filter").waitFor();
  await page.getByRole("combobox", { name: "Platform" }).selectOption("youtube");
  assert(!params().has("source"));
  await link("Play original at 0:00").waitFor();
  await page.getByRole("combobox", { name: "Platform" }).selectOption("");
  await button("Save to library").click();
  await page.getByRole("alert").waitFor();
  // A refresh started before the save can still return the old bookmark state.
  const delayed = Promise.withResolvers();
  await page.route("**/api/bulletin/feed*", route => delayed.resolve(route), { times: 1 });
  await button("Refresh bulletins").click();
  const refresh = await delayed.promise;
  await button("Save to library").click();
  await page.locator("article").first().getByRole("button", { name: "Saved" }).waitFor();
  await refresh.fulfill({ json: { items: [bulletin, article] } });
  await refresh.request().response().then(response => response.finished());
  // Article and video IDs can be identical. Saving one must not mark the other.
  await button("Save article").click();
  await page.locator("article").last().getByRole("button", { name: "Saved" }).waitFor();
  assert.equal(await page.getByRole("article").getByRole("button", { name: "Saved" }).count(), 2);
  await layout(320);
  await page.getByRole("searchbox").fill("Space & AI");
  await link("Track “Space & AI”").click();
  assert.equal(await page.getByLabel("Agent name").inputValue(), "Space & AI");
  assert.deepEqual(writes, ["/api/items/library", "/api/items/library", "/api/rss/articles/1"]);
  await layout(390);
  await button("Create agent").click();
  await page.getByText(/Now tracking/).waitFor();
  assert(!params().has("topic"));
  assert.equal(agents[0].name, "Space & AI");
  await button("Brief feed").click();
  await page.getByLabel("Research question").fill("What did they see?");
  await button("Ask").click();
  await page.getByRole("list", { name: "Answer sources" }).waitFor();
  assert.equal(await page.getByRole("list", { name: "Answer sources" }).getByRole("link").count(), 6);
  assert.equal(await link("[6]").getAttribute("href"), "https://example.com/5");
  assert.deepEqual(errors, []);
  console.log("Discovery and reading passed: preview, guest menu, return filters, save retry, topic prefill and citations.");
} finally {
  await browser.close();
}
