import test from "node:test";
import assert from "node:assert/strict";
import { readNpcManifest } from "./npc-manifest.mjs";

test("只枚举人物服务点，不把包含 npc 或 clerk 的容器当 NPC", async () => {
  const previous = globalThis.window;
  globalThis.window = { __game: { loc: { def: { id: "roam", inter: [
    { id: "tattooist", kind: "tattooist", shape: "npc", label: "纹身师", x: 1, z: 2 },
    { id: "shop", kind: "vendor", shape: "none", label: "店员", x: 1, z: 2 },
    { id: "buyer", kind: "city_fence", shape: "none", label: "销赃人", x: 1, z: 2 },
    { id: "bank", kind: "bank", shape: "terminal", data: { bankTeller: true }, label: "柜员", x: 1, z: 2 },
    { id: "npc_clerk_box", kind: "city_container", shape: "crate", label: "箱子", x: 1, z: 2 },
    { id: "npc_safe", kind: "city_safe", shape: "npc", label: "保险箱", x: 1, z: 2 },
    { id: "atm", kind: "bank", shape: "terminal", data: { bankTeller: false }, label: "ATM", x: 1, z: 2 },
  ] }, grid: { groundAt: () => 0 } } } };
  try {
    const result = await readNpcManifest({ evaluate: async (fn) => fn() });
    assert.equal(result.ok, true);
    assert.deepEqual(result.npcs.map((npc) => npc.id), ["tattooist", "shop", "buyer", "bank"]);
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
});
