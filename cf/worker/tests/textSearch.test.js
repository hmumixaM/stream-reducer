import { expect, it, vi } from "vitest";
import { database } from "./sqlite.mjs";
import { itemsRoutes } from "../src/routes/items";

vi.mock("../src/auth", () => ({
  resolveUser: async () => null,
  requireAuth: async (c, next) => { c.set("user", { id: 1 }); await next(); },
}));

it("searches the full term across the catalogue and saved titles past D1's 50-byte LIKE limit", async () => {
  const { db, DB, item } = database();
  try {
    const prefix = "搜".repeat(16); // 48 bytes before the two % delimiters
    const long = prefix + "MixedCase";
    item(1, "2026-01-01");
    item(2, "2026-01-02");
    item(3, "2026-01-03");
    db.exec("INSERT INTO user(id,email) VALUES(1,'one@example.com'); INSERT INTO user_item(user_id,item_id,added_at) SELECT 1,id,created_at FROM item;");
    db.prepare("UPDATE item SET title=? WHERE id=1").run("Before " + long + " after");
    db.prepare("UPDATE item SET subhead=? WHERE id=2").run(long);
    db.prepare("UPDATE item SET title=? WHERE id=3").run(prefix + "another");
    const ids = async (path, q) => {
      const res = await itemsRoutes.request(path + "?q=" + encodeURIComponent(q), {}, { DB });
      expect(res.status).toBe(200);
      return (await res.json()).map(row => row.id).sort();
    };
    expect(await ids("/", "搜".repeat(15) + "_M%")).toEqual([1, 2]);
    expect(await ids("/", long.toLowerCase())).toEqual([1, 2]);
    expect(await ids("/library", long.toLowerCase())).toEqual([1]);
    expect(await ids("/", prefix + "_ixed%")).toEqual([]);
  } finally {
    db.close();
  }
});
