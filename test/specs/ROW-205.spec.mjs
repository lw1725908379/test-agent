/**
 * ROW-205 RN-1127-0145｜钻开进度完成后可搜刮
 * 一句话目的：红名钻开保险箱进度完成后可搜刮（动作验证；GM 提供钻机，用后销毁）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：ensureScene/initTestEnv（失败 → 抛错硬失败，零 skip）→ 身份/observer
 *   A1
 *      前置：见「前置 / 硬失败条件」；不满足记 failed 步骤并抛错
 *      动作：钻开保险箱至完成，核对待搜刮容器
 *      断言：硬断言只读产品状态（assert.json expected）；文案/提示只 info
 *      证据：见证据清单（与 assert.json screenshots 一一对应）
 *      结果：行 executed 或前置失败硬失败；finally 恢复身份/GM 归一
 *   Z 收尾：清理 → 截图完整性 → result.json → 硬断言
 *
 * 前置 / 硬失败条件（零 skip；GM 物品/travel.go/运行时 TP 构造优先；前置失败记 failed 步骤并抛错，不落地 skip）：
 *   - scene：当前不在目标场景（locId=roam，迈阿密）
 *   - state：identity 无法建立红名（保险箱交互为红名专属）；无可用 minidrill 保险箱容器（未钻/未开/未搜刮）
 *   - inventory：GM 补齐 minidrill 后仍不足（GM setup 失败）；用后 afterEach 销毁 GM 增量并回读基线
 *   - input：找不到可交互站位（prepareCityLootStand）
 *
 * 资源预算：GM 仅提供本次钻开所需 minidrill 1 台（产品架设会消耗 1 台），afterEach 清理残留并回读基线；不登记一次性门柜。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、205-drilling.png、205-open.png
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
import { findMinidrillSafe, prepareCityLootStand, readStudioInterState, waitStudioActionEnd, readLootMenu, pressInteractE } from "../flows/t1-safe-cargo.mjs";
import { waitForAction } from "../flows/loot-interact.mjs";

const ROW = "ROW-205";
const SCENE_ID = "roam";
const SCENE_NAME = "迈阿密";
const steps = [];
const shots = [];
const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: ROW, name: "RN-1127-0145｜钻开进度完成后可搜刮", module: "搜刮与收益",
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

test.describe("ROW-205｜拾取钻保险箱与货物搬运", () => {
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

  test("RN-1127-0145｜钻开进度完成后可搜刮", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    saveResult(testInfo);

    await test.step("场景 + 红名前置", async () => {
      const init = await initTestEnv(page, SCENE_ID, { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: ROW });
      if (!init.ok) { addStep(testInfo, "场景 + 红名前置", "failed", `initTestEnv 失败（${init.reason}）`); throw new Error(`前置未满足: 环境初始化失败（${init.reason}）`); }
      if (!(await page.evaluate((want) => { const d = window.__game?.loc?.def; return Boolean(d && (!want.id || d.id === want.id) && (!want.name || String(d.name ?? "").includes(want.name))); }, { id: SCENE_ID, name: SCENE_NAME }).catch(() => false))) throw new Error(`前置未满足: 当前不在目标场景（${SCENE_ID}/${SCENE_NAME}）；场景门禁由产品状态回读硬判，零 skip`);
      godGuard = await beginGodGuard(page, { why: "ROW-205" });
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
    if (!found.ok) { addStep(testInfo, "保险箱目标", "failed", "无可用 minidrill 保险箱（未钻/未开/未搜刮）"); throw new Error("前置未满足: 无可用 minidrill 保险箱（未钻/未开/未搜刮）"); }
    const target = found.target;
    const drillBefore = await readInvCount(page, "minidrill");
    if (!(drillBefore > 0)) { addStep(testInfo, "钻机前置", "failed", `GM 补齐后仍无 minidrill（count=${drillBefore}）`); throw new Error("前置未满足: GM 补齐后仍无 minidrill"); }

    const prepared = await prepareCityLootStand(page, target, { distance: 1.2, requireMenu: true, menuPredicate: (m) => (m.options ?? []).some((o) => o.id === "drill" && o.blocked == null) });
    if (!prepared.ok) { addStep(testInfo, "保险箱站位", "failed", `站位/菜单未就绪（${prepared.reason}）`); throw new Error(`前置未满足: 站位/菜单未就绪（${prepared.reason}）`); }

    await pressInteractE(page, { reason: `${ROW}-drill`, testInfo });
    const setupAction = await waitForAction(page, (action) => action?.kind === "drill", { timeoutMs: 3_000, pollMs: 50 });
    addStep(testInfo, "架设读条", setupAction.ok ? "passed" : "failed", `按 E 后出现架设钻机读条=${setupAction.ok} 动作=${JSON.stringify(setupAction.state?.action ?? null)}`);
    expect(setupAction.ok, `按 E 后应出现「架设钻机中」读条（action=${JSON.stringify(setupAction.state?.action ?? null)}）`).toBe(true); // A6
    await waitStudioActionEnd(page, { timeoutMs: 15_000 });
    let drillAfterSetup = await readInvCount(page, "minidrill");
    let drilling = await readStudioInterState(page, target.id);
    const convergeAt = Date.now();
    while (Date.now() - convergeAt < 5_000 && !(drilling.drilling === true && drillAfterSetup === drillBefore - 1)) {
      await page.waitForTimeout(150);
      drillAfterSetup = await readInvCount(page, "minidrill");
      drilling = await readStudioInterState(page, target.id);
    }
    await shot(page, testInfo, "205-drilling.png", "架设钻机后 drilling 状态");
    addStep(testInfo, "架设钻机", "passed", `drilling=${drilling.drilling} drillEnd=${drilling.drillEnd} 钻机 ${drillBefore}→${drillAfterSetup}`);
    expect(drilling.drilling, "架设后应进入 drilling").toBe(true); // A1
    expect(drillAfterSetup, `架设应消耗 1 台 minidrill（before=${drillBefore}，after=${drillAfterSetup}）`).toBe(drillBefore - 1); // A2

    const opened = await (async () => {
      const t0 = Date.now();
      while (Date.now() - t0 < 90_000) {
        const st = await readStudioInterState(page, target.id);
        if (st.unlocked && st.opened) return { ok: true, st, ms: Date.now() - t0 };
        await page.waitForTimeout(1_000);
      }
      return { ok: false, st: await readStudioInterState(page, target.id), ms: 90_000 };
    })();
    await shot(page, testInfo, "205-open.png", "钻开完成后保险箱已解锁");
    addStep(testInfo, "钻开完成", opened.ok ? "passed" : "failed", `unlocked=${opened.st.unlocked} opened=${opened.st.opened} 等待=${opened.ms}ms`);
    expect(opened.ok, "drilling 到期后应 unlocked/opened=true").toBe(true); // A3

    const menu = await readLootMenu(page, target.id);
    const searchable = (menu.options ?? []).some((o) => /搜索|打开/.test(String(o.text)) && o.blocked == null);
    addStep(testInfo, "可搜刮", searchable ? "passed" : "failed", `options=${(menu.options ?? []).map((o) => `${o.id}:${o.text}${o.blocked ? `(blocked:${o.blocked})` : ""}`).join("/")}`);
    expect(searchable, "钻开后应出现可用的搜索/打开选项").toBe(true); // A4

    const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "证据截图", badShots.length ? "failed" : "passed", `共 ${shots.length} 张截图`);
    expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]); // A5
    await testInfo.attach("ROW-205-summary", {
      body: JSON.stringify({ target, drillBefore, drillAfterSetup, drilling, opened: opened.st, menu: { title: menu.title, options: menu.options }, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2),
      contentType: "application/json",
    });
    saveResult(testInfo);
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
