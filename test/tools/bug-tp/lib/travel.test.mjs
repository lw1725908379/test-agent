import { test } from "node:test";
import assert from "node:assert/strict";
import { destOf, mapUrlOf } from "./travel.mjs";

test("mapUrlOf 去掉 main-menu 并写入 resume/realm/epoch", () => {
  const href = mapUrlOf("https://rn-test.zaohua.top/game/?main-menu=1&realm=5&epoch=4", { realm: 5, epoch: 4 });
  const u = new URL(href);
  assert.equal(u.searchParams.get("resume"), "1");
  assert.equal(u.searchParams.get("main-menu"), null);
  assert.equal(u.searchParams.get("realm-scene"), null);
  assert.equal(u.searchParams.get("realm"), "5");
  assert.equal(u.searchParams.get("epoch"), "4");
});

test("mapUrlOf 去掉 realm-scene，about:blank 回退 origin", () => {
  const fromScene = mapUrlOf("https://rn-test.zaohua.top/game/?resume=1&realm-scene=city&location=roam&realm=5&epoch=4", { realm: "5", epoch: 4 });
  assert.equal(new URL(fromScene).searchParams.get("realm-scene"), null);
  const blank = mapUrlOf("about:blank", { realm: 5, epoch: 4, origin: "https://rn-test.zaohua.top" });
  const u = new URL(blank);
  assert.equal(u.origin, "https://rn-test.zaohua.top");
  assert.equal(u.pathname, "/game/");
  assert.equal(u.searchParams.get("resume"), "1");
});

test("destOf 与 travel.go / waitForURL 一致", () => {
  assert.deepEqual(destOf("motel"), { id: "motel", scene: "tavern", loc: "motel" });
  assert.deepEqual(destOf("roam"), { id: "roam", scene: "city", loc: "roam", location: "roam" });
});
