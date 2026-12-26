import test from "node:test";
import assert from "node:assert/strict";
import { usableOptions, menuSignature, menuIssue, observeWheel, classifyResults, readCurrentWorldMenu, evidenceName } from "./row-048-menu.mjs";
import { nextSelectableIndex } from "./multi-option.mjs";

const state = (options, selectedIndex = 0, id = "inter:box") => ({ available: true, menu: { id, options }, selectedIndex });
const options = [{ id: "hide" }, { id: "locked", blocked: "locked" }, { id: "check" }];

test("候选只接受至少两个未锁定选项", () => {
  assert.equal(usableOptions(null), 0);
  assert.equal(usableOptions({ options: [{ id: "a", blocked: "locked" }, { id: "b", blocked: "locked" }] }), 0);
  assert.equal(usableOptions({ options: [{ id: "a" }, { id: "b", blocked: "locked" }] }), 1);
  assert.equal(usableOptions({ options }), 2);
  assert.equal(nextSelectableIndex(options, 0, 1), 2);
});

test("实时菜单检测目标切换、消失、锁定与选项变化", () => {
  const initial = state(options);
  const signature = menuSignature(initial.menu);
  assert.equal(menuIssue(initial, "box", signature), null);
  assert.equal(menuIssue({ available: true, menu: null }, "box", signature), "menu-lost");
  assert.equal(menuIssue(state(options, 0, "inter:other"), "box", signature), "target-changed:inter:other");
  assert.equal(menuIssue(state([{ id: "a" }, { id: "b", blocked: "locked" }]), "box"), "usable-options:1");
  assert.equal(menuIssue(state([...options, { id: "extra" }]), "box", signature), "menu-changed");
  assert.equal(menuIssue(state(options, 1), "box", signature), "selection-blocked");
});

test("滚轮轮询区分正常切换、菜单变化和稳定菜单未切换", async () => {
  const initial = state(options);
  const signature = menuSignature(initial.menu);
  assert.equal((await observeWheel(async () => state(options, 2), "box", signature, 2)).ok, true);
  const changed = await observeWheel(async () => state([...options, { id: "extra" }], 2), "box", signature, 2);
  assert.equal(changed.issue, "menu-changed");
  const lost = await observeWheel(async () => ({ available: true, menu: null }), "box", signature, 2);
  assert.equal(lost.issue, "menu-lost");
  await assert.rejects(() => observeWheel(async () => ({ available: false }), "box", signature, 2), /运行态不可读取/);
  const stuck = await observeWheel(async () => initial, "box", signature, 2, { timeoutMs: 0 });
  assert.equal(stuck.ok, false);
  assert.equal(stuck.issue, null);
  assert.equal(stuck.state.selectedIndex, 0);
});

test("产品读取使用当前世界菜单和选中项，缺失运行态明确不可用", async () => {
  const previous = globalThis.window;
  try {
    globalThis.window = { __loop: { input: { interaction: { id: "inter:box", options }, option: 2 } } };
    const page = { evaluate: async (fn) => fn() };
    assert.equal((await readCurrentWorldMenu(page)).selectedIndex, 2);
    delete globalThis.window.__loop;
    assert.equal((await readCurrentWorldMenu(page)).available, false);
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
});

test("有效目标失败即失败，无有效目标则跳过", () => {
  assert.equal(classifyResults([{ status: "verified" }, { status: "failed" }]).status, "failed");
  assert.equal(classifyResults([{ status: "verified" }, { status: "skip:menu-changed" }]).status, "passed");
  assert.equal(classifyResults([{ status: "skip:stand" }, { status: "skip:menu-changed" }]).status, "skipped");
});

test("交互点 ID 中的 Windows 非法字符不会破坏证据路径", () => {
  const name = evidenceName("door:miami/B33", "failed");
  assert.doesNotMatch(name, /[\\/:*?"<>|]/);
  assert.notEqual(name, evidenceName("door/miami:B33", "failed"));
});
