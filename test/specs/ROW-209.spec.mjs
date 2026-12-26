/**
 * ROW-209 RN-1127-0149｜手持货物时再拿一件被拒；步骤链 S0 前置 → 各行动作 → Z 收尾
 * 一句话目的：RN-1127-0149｜手持货物时再拿一件被拒
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：ensureScene/initTestEnv（失败 → 抛错硬失败，零 skip）→ 身份/observer
 *   A1
 *      前置：见「前置 / 硬失败条件」；不满足记 failed 步骤并抛错
 *      动作：RN-1127-0149｜手持货物时再拿一件被拒
 *      断言：硬断言只读产品状态（assert.json expected）；文案/提示只 info
 *      证据：见证据清单（与 assert.json screenshots 一一对应）
 *      结果：行 executed 或前置失败硬失败；finally 恢复身份/GM 归一
 *   Z 收尾：清理 → 截图完整性 → result.json → 硬断言
 *
 * 前置 / 硬失败条件（零 skip；GM 物品/travel.go/运行时 TP 构造优先；前置失败记 failed 步骤并抛错，不落地 skip）：
 *   - scene：当前不在目标场景（locId=roam，迈阿密）
 *   - state：identity 无法建立红名（货物拿取为红名专属）；可用 city_cargo 货位容器不足 2 个
 *   - inventory：背包/钥匙/弹药/工具不足且 GM 发物构造失败（硬失败）
 *   - input：找不到可交互站位（prepareCityLootStand；动态货位占位未 roll 出货物时逐个改试其他货位）
 *
 * 资源预算：不登记一次性门柜；不 GM 发物。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、209-blocked.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：3–8 分钟（含 GM setup / 签收往返时取上限）。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { initTestEnv } from "../flows/env-init.mjs";
// [零 skip] ensureScene 共享 flow 内部仍会 test.skip 落地；场景改由 spec 内产品状态回读硬判（不改共享 flow）
import { ensureCriminal, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { findCargoSource, prepareCityLootStand, pressInteractE, readCarryState, readLootMenu, readStudioInterState } from "../flows/t1-safe-cargo.mjs";

const ROW = "ROW-209";
const SCENE_ID = "roam";
const SCENE_NAME = "迈阿密";
const steps = [];
const shots = [];
const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: ROW, name: "手持货物时再拿一件被拒", module: "搜刮与收益",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
    }, null, 2));
  } catch { /* ignore */ }
};
const addStep = (testInfo, name, status, message) => {
  name = humanStepName(name);
  message = humanStepMessage(message);
  steps.push({ name, status, message, durationMs: null });
  console.log(new Date().toISOString(), "[chain]", `步骤 ${steps.length} ${status} ${name} | ${message}`);
  saveResult(testInfo);
};
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 2; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(200);
  }
  const rec = { name, label, path: file, size };
  const i = shots.findIndex((s) => s.name === name);
  if (i >= 0) shots[i] = rec;
  else shots.push(rec);
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return file;
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });
let identityBefore = null;
let godGuard = null;

test.describe("ROW-209 手持货物时再拿一件被拒", () => {
  test.afterEach(async ({ game }, testInfo) => {
    if (godGuard) {
      const godRestore = await restoreGodGuard(game.page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      godGuard = null;
      testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${godRestore.before} after=${godRestore.after} ok=${godRestore.ok} method=${godRestore.action}${godRestore.reason ? ` reason=${godRestore.reason}` : ""}` });
    }
    if (!identityBefore) return;
    await restoreIdentity(game.page, identityBefore).catch(() => ({ ok: false }));
    const after = await readMaskState(game.page).catch(() => null);
    testInfo.annotations.push({ type: "text-check", description: `state-normalize: 恢复身份 ${identityBefore}（${after?.identity === identityBefore ? "ok" : "失败"}，after=${after?.identity ?? "unknown"}）` });
  });

  test("手持货物：第二件货位菜单被拒，ch.cargo 不变", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    saveResult(testInfo);

    await test.step("场景 + 红名前置", async () => {
      const init = await initTestEnv(page, SCENE_ID, { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: ROW });
      if (!init.ok) { addStep(testInfo, "场景 + 红名前置", "failed", `initTestEnv 失败（${init.reason}）`); throw new Error(`前置未满足: 环境初始化失败（${init.reason}）`); }
      if (!(await page.evaluate((want) => { const d = window.__game?.loc?.def; return Boolean(d && (!want.id || d.id === want.id) && (!want.name || String(d.name ?? "").includes(want.name))); }, { id: SCENE_ID, name: SCENE_NAME }).catch(() => false))) throw new Error(`前置未满足: 当前不在目标场景（${SCENE_ID}/${SCENE_NAME}）；场景门禁由产品状态回读硬判，零 skip`);
      godGuard = await beginGodGuard(page, { why: "ROW-209" });
      testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
      identityBefore = (await readMaskState(page))?.identity ?? "civilian";
      const crim = await ensureCriminal(page);
      if (!crim.ok) { addStep(testInfo, "场景 + 红名前置", "failed", `identity 无法建立红名（${crim.reason ?? crim.method}）`); throw new Error(`前置未满足: identity 无法建立红名（${crim.reason ?? crim.method}）`); }
      await shot(page, testInfo, "00-env.png", "场景与红名就绪");
      addStep(testInfo, "场景 + 红名前置", "passed", `场景=${SCENE_ID}（${SCENE_NAME}）身份=criminal 原身份=${identityBefore ?? "未知"}`);
    });

    const found = await findCargoSource(page);
    if (!found.ok || found.all.length < 2) { addStep(testInfo, "货物目标", "failed", `可用货位不足 2 个（${found.all.length}）`); throw new Error("前置未满足: 可用 city_cargo 货位不足 2 个"); }
    // 动态货位占位未 roll 出货物时不会实例化；逐个改试其他货位，不放宽任何断言。
    const firstCandidates = (found.all ?? []).slice(0, 8);
    let first = null;
    let lastPrep1Reason = null;
    for (const candidate of firstCandidates) {
      const prep = await prepareCityLootStand(page, candidate, { distance: 1.2, requireMenu: true, menuPredicate: (m) => (m.options ?? []).some((o) => /拿走货物/.test(o.text) && o.blocked == null) });
      if (prep.ok) { first = candidate; break; }
      lastPrep1Reason = `${candidate.id}:${prep.reason}`;
    }
    if (!first) { addStep(testInfo, "第一件站位", "failed", `候选货位均未就绪（${lastPrep1Reason ?? "无"}）`); throw new Error(`前置未满足: 第一件站位/菜单未就绪（候选货位均未 live：${lastPrep1Reason ?? "无"}）`); }
    const expectedCargo = first.data?.cargo ?? first.cargoId ?? null;

    await pressInteractE(page, { reason: `${ROW}-take-first`, testInfo });
    let carry = await readCarryState(page);
    let firstState = await readStudioInterState(page, first.id);
    const t0 = Date.now();
    const picked = () => Boolean(carry?.cargo) && (!expectedCargo || String(carry.cargo) === String(expectedCargo)) && (firstState?.hidden || firstState?.looted);
    while (Date.now() - t0 < 6_000 && !picked()) {
      await page.waitForTimeout(120);
      carry = await readCarryState(page);
      firstState = await readStudioInterState(page, first.id);
    }
    if (!picked()) { addStep(testInfo, "第一件拿取", "failed", `第一件未拿到（目标=${first.id}，期望=${expectedCargo ?? "动态"}，ch.cargo=${carry?.cargo}，hidden=${firstState?.hidden}，looted=${firstState?.looted}）`); throw new Error("前置未满足: 第一件货物未拿到"); }
    const firstCargo = carry.cargo;

    let second = null;
    let prep2 = null;
    let lastPrep2Reason = null;
    for (const candidate of (found.all ?? []).filter((t) => t.id !== first.id).slice(0, 8)) {
      const prep = await prepareCityLootStand(page, candidate, { distance: 1.2, requireMenu: true, menuPredicate: (m) => (m.options ?? []).some((o) => /拿走货物/.test(o.text)) });
      if (prep.ok) { second = candidate; prep2 = prep; break; }
      lastPrep2Reason = `${candidate.id}:${prep.reason}`;
    }
    if (!second) { addStep(testInfo, "第二件站位", "failed", `候选货位均未就绪（${lastPrep2Reason ?? "无"}）`); throw new Error(`前置未满足: 第二件站位/菜单未就绪（候选货位均未 live：${lastPrep2Reason ?? "无"}）`); }
    const menu = prep2.menu ?? await readLootMenu(page, second.id);
    const takeOpt = (menu.options ?? []).find((o) => /拿走货物/.test(o.text)) ?? null;
    await shot(page, testInfo, "209-blocked.png", "第二件货位菜单被拒");
    addStep(testInfo, "第二件菜单", "passed", `take.blocked=${takeOpt?.blocked ?? "无"}`);
    expect(takeOpt, "第二件货位应显示「拿走货物」").not.toBeNull(); // A1
    expect(String(takeOpt?.blocked ?? ""), "第二件应因手持货物被拒（手中已有货物）").toContain("手中已有货物"); // A2

    await pressInteractE(page, { reason: `${ROW}-try-second`, testInfo });
    await page.waitForTimeout(500);
    const after = await readCarryState(page);
    addStep(testInfo, "按 E 被拒", "passed", `ch.cargo=${after?.cargo}`);
    expect(String(after?.cargo ?? ""), "按 E 后仍持有第一件货物").toBe(String(firstCargo)); // A3

    const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "证据截图", badShots.length ? "failed" : "passed", `共 ${shots.length} 张截图`);
    expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]); // A4
    await testInfo.attach("ROW-209-summary", {
      body: JSON.stringify({ first, second, firstCargo, menu: { title: menu.title, options: menu.options }, carry: after, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2),
      contentType: "application/json",
    });
    saveResult(testInfo);
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
