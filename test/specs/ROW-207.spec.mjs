/**
 * ROW-207 RN-1127-0147｜钻开中断不提前给奖励
 * 一句话目的：RN-1127-0147｜钻开中断不提前给奖励
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：ensureScene/initTestEnv（失败 → 抛错硬失败，零 skip）→ 身份/observer
 *   A1
 *      前置：见「前置 / 硬失败条件」；不满足记 failed 步骤并抛错
 *      动作：RN-1127-0147｜钻开中断不提前给奖励
 *      断言：硬断言只读产品状态（assert.json expected）；文案/提示只 info
 *      证据：见证据清单（与 assert.json screenshots 一一对应）
 *      结果：行 executed 或前置失败硬失败；finally 恢复身份/GM 归一
 *   Z 收尾：清理 → 截图完整性 → result.json → 硬断言
 *
 * 前置 / 硬失败条件（零 skip；GM 物品/travel.go/运行时 TP 构造优先；前置失败记 failed 步骤并抛错，不落地 skip）：
 *   - scene：当前不在目标场景（locId=roam，迈阿密）
 *   - state：identity 无法建立红名（保险箱交互为红名专属）；无可用 minidrill 保险箱容器（未钻/未开/未搜刮）
 *   - inventory：GM 补齐 minidrill 后仍不足（GM setup 失败）；用后 afterEach 销毁 GM 增量并回读基线
 *   - input：找不到可交互站位或无法离开交互距离
 *
 * 产品口径（game/src/core/systems/city/studioLootRules.ts:1934-1947,2114-2120,791-803）：
 *   按 E 先进入 2s「架设钻机中...」读条（带 keep 距离校验，离开范围即取消且不消耗工具、不产生 drilling）；
 *   读条完成才消耗 1 台 minidrill 并置 drilling=true/drillEnd，之后为无人值守进度。
 *   本用例在架设读条进行中走出交互距离模拟「钻开进度中断」，返回后应可重新架设。
 *
 * 资源预算：GM 仅提供本次钻开中断所需 minidrill 1 台，afterEach 销毁残留并回读基线；不登记一次性门柜。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、207-interrupt.png、207-redo.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：3–8 分钟（含 GM setup / 签收往返时取上限）。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { act } from "../flows/guard.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
// [零 skip] ensureScene 共享 flow 内部仍会 test.skip 落地；场景改由 spec 内产品状态回读硬判（不改共享 flow）
import { ensureCriminal, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { readInvCount } from "../flows/loot-state.mjs";
import { gmEnsureItemCount, gmCleanupItemToBaseline } from "../flows/gm.mjs";
import { inventorySnapshot, inventoryDelta, waitForAction } from "../flows/loot-interact.mjs";
import { findMinidrillSafe, prepareCityLootStand, readStudioInterState, pressInteractE, tpAwayFromTarget, waitStudioActionEnd } from "../flows/t1-safe-cargo.mjs";

const ROW = "ROW-207";
const SCENE_ID = "roam";
const SCENE_NAME = "迈阿密";
const steps = [];
const shots = [];
const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: ROW, name: "RN-1127-0147｜钻开中断不提前给奖励", module: "搜刮与收益",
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
let drillBaseline = null;

test.describe("ROW-207｜拾取钻保险箱与货物搬运", () => {
  test.afterEach(async ({ game }, testInfo) => {
    if (godGuard) {
      const godRestore = await restoreGodGuard(game.page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      godGuard = null;
      testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${godRestore.before} after=${godRestore.after} ok=${godRestore.ok} method=${godRestore.action}${godRestore.reason ? ` reason=${godRestore.reason}` : ""}` });
    }
    if (drillBaseline !== null) {
      const clean = await gmCleanupItemToBaseline(game.page, "minidrill", drillBaseline).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      testInfo.annotations.push({ type: "text-check", description: `item-cleanup: minidrill baseline=${drillBaseline} after=${clean?.after ?? "?"} ok=${clean?.ok === true} ${JSON.stringify(clean?.actions ?? clean?.reason ?? null)}` });
      drillBaseline = null;
    }
    if (!identityBefore) return;
    await restoreIdentity(game.page, identityBefore).catch(() => ({ ok: false }));
    const after = await readMaskState(game.page).catch(() => null);
    testInfo.annotations.push({ type: "text-check", description: `state-normalize: 恢复身份 ${identityBefore}（${after?.identity === identityBefore ? "ok" : "失败"}，after=${after?.identity ?? "unknown"}）` });
  });

  test("RN-1127-0147｜钻开中断不提前给奖励", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    saveResult(testInfo);

    await test.step("场景 + 红名前置", async () => {
      const init = await initTestEnv(page, SCENE_ID, { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: ROW });
      if (!init.ok) { addStep(testInfo, "场景 + 红名前置", "failed", `initTestEnv 失败（${init.reason}）`); throw new Error(`前置未满足: 环境初始化失败（${init.reason}）`); }
      if (!(await page.evaluate((want) => { const d = window.__game?.loc?.def; return Boolean(d && (!want.id || d.id === want.id) && (!want.name || String(d.name ?? "").includes(want.name))); }, { id: SCENE_ID, name: SCENE_NAME }).catch(() => false))) throw new Error(`前置未满足: 当前不在目标场景（${SCENE_ID}/${SCENE_NAME}）；场景门禁由产品状态回读硬判，零 skip`);
      godGuard = await beginGodGuard(page, { why: "ROW-207" });
      testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
      identityBefore = (await readMaskState(page))?.identity ?? "civilian";
      const crim = await ensureCriminal(page);
      if (!crim.ok) { addStep(testInfo, "场景 + 红名前置", "failed", `identity 无法建立红名（${crim.reason ?? crim.method}）`); throw new Error(`前置未满足: identity 无法建立红名（${crim.reason ?? crim.method}）`); }
      drillBaseline = await readInvCount(page, "minidrill");
      const drillSetup = await gmEnsureItemCount(page, "minidrill", 1).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      if (!drillSetup.ok) { addStep(testInfo, "钻机前置", "failed", `GM 补齐 minidrill 失败（${drillSetup.reason ?? "unknown"}）`); throw new Error(`前置未满足: GM 补齐 minidrill 失败（${drillSetup.reason ?? "unknown"}）`); }
      if (drillSetup.phase && drillSetup.phase !== "already" && drillSetup.phase !== "direct") {
        const crim2 = await ensureCriminal(page);
        if (!crim2.ok) { addStep(testInfo, "场景 + 红名前置", "failed", `GM 签收后红名恢复失败（${crim2.reason ?? crim2.method}）`); throw new Error(`前置未满足: GM 签收后红名恢复失败（${crim2.reason ?? crim2.method}）`); }
      }
      addStep(testInfo, "钻机前置", "passed", `GM 提供 minidrill：基线=${drillSetup.before} 补发=${drillSetup.granted} 当前=${await readInvCount(page, "minidrill")}（afterEach 销毁/回读基线）`);
      await shot(page, testInfo, "00-env.png", "场景与红名就绪");
      addStep(testInfo, "场景 + 红名前置", "passed", `场景=${SCENE_ID}（${SCENE_NAME}）身份=criminal 原身份=${identityBefore ?? "未知"}`);
    });

    const found = await findMinidrillSafe(page);
    if (!found.ok) { addStep(testInfo, "保险箱目标", "failed", "无可用 minidrill 保险箱容器（未钻/未开/未搜刮）"); throw new Error("前置未满足: 无可用 minidrill 保险箱容器（未钻/未开/未搜刮）"); }
    const target = found.target;
    const drillBefore = await readInvCount(page, "minidrill");
    if (!(drillBefore > 0)) { addStep(testInfo, "钻机前置", "failed", `GM 补齐后仍无 minidrill（count=${drillBefore}）`); throw new Error("前置未满足: GM 补齐后仍无 minidrill"); }
    const beforeBag = await inventorySnapshot(page);

    const prepared = await prepareCityLootStand(page, target, { distance: 1.2, requireMenu: true, menuPredicate: (m) => (m.options ?? []).some((o) => o.id === "drill" && o.blocked == null) });
    if (!prepared.ok) { addStep(testInfo, "保险箱站位", "failed", `站位/菜单未就绪（${prepared.reason}）`); throw new Error(`前置未满足: 站位/菜单未就绪（${prepared.reason}）`); }

    await pressInteractE(page, { reason: `${ROW}-drill`, testInfo });
    const setting = await waitForAction(page, (action) => action?.kind === "drill" && Number(action.t) > 0 && Number(action.t) < Number(action.dur ?? 0), { timeoutMs: 3_000, pollMs: 50 });
    addStep(testInfo, "架设读条", setting.ok ? "passed" : "failed", `按 E 后架设钻机读条进行中=${setting.ok} 动作=${JSON.stringify(setting.state?.action ?? null)}`);
    expect(setting.ok, `按 E 后应进入「架设钻机中」读条（action=${JSON.stringify(setting.state?.action ?? null)}）`).toBe(true); // A6

    const far = await tpAwayFromTarget(page, target, { minDist: 6.5 });
    if (!far.ok) { addStep(testInfo, "走出范围中断", "failed", `无法离开交互距离（${far.reason}）`); throw new Error(`前置未满足: 无法离开交互距离（${far.reason}）`); }
    await waitStudioActionEnd(page, { timeoutMs: 4_000 });
    await page.waitForTimeout(500);
    const afterInterrupt = await readStudioInterState(page, target.id);
    const afterBag = await inventorySnapshot(page);
    const delta = inventoryDelta(beforeBag, afterBag);
    await shot(page, testInfo, "207-interrupt.png", "中断后保险箱与背包");
    addStep(testInfo, "走出范围中断", "passed", `unlocked=${afterInterrupt.unlocked} opened=${afterInterrupt.opened} drilling=${afterInterrupt.drilling} 背包新增=${delta?.addedIds?.length ?? 0}`);
    expect(afterInterrupt.unlocked, "中断后保险箱应保持锁定").toBe(false); // A1
    expect(afterInterrupt.opened, "中断后保险箱应保持关闭").toBe(false); // A2
    expect((delta?.addedIds ?? []).length, "中断不应提前给背包奖励").toBe(0); // A3

    // 返回重新架设
    const redo = await prepareCityLootStand(page, target, { distance: 1.2, requireMenu: true, menuPredicate: (m) => (m.options ?? []).some((o) => o.id === "drill" && o.blocked == null) });
    await shot(page, testInfo, "207-redo.png", "返回后重新架设可用");
    addStep(testInfo, "返回重钻", redo.ok ? "passed" : "failed", `返回后菜单可重新架设=${redo.ok} 原因=${redo.reason ?? "无"}`);
    expect(redo.ok, `返回后应可重新架设（${redo.reason ?? "unknown"}）`).toBe(true); // A4

    const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "证据截图", badShots.length ? "failed" : "passed", `共 ${shots.length} 张截图`);
    expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]); // A5
    await testInfo.attach("ROW-207-summary", {
      body: JSON.stringify({ target, drillBefore, afterInterrupt, delta, redoOk: redo.ok, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2),
      contentType: "application/json",
    });
    saveResult(testInfo);
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
