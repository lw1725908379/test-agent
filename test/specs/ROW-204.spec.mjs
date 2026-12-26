/**
 * ROW-204 RN-1127-0144｜有minidrill时出现钻开选项
 * 一句话目的：红名持 minidrill 对未钻保险箱出现钻开选项（动作验证；GM 提供钻机，用后销毁）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：ensureScene/initTestEnv（失败 → 抛错硬失败，零 skip）→ 身份/observer
 *   A1
 *      前置：见「前置 / 硬失败条件」；不满足记 failed 步骤并抛错
 *      动作：靠近保险箱打开交互，核对钻开选项（minidrill）
 *      断言：硬断言只读产品状态（assert.json expected）；文案/提示只 info
 *      证据：见证据清单（与 assert.json screenshots 一一对应）
 *      结果：行 executed 或前置失败硬失败；finally 恢复身份/GM 归一
 *   Z 收尾：清理 → 截图完整性 → result.json → 硬断言
 *
 * 前置 / 硬失败条件（零 skip；GM 物品/travel.go/运行时 TP 构造优先；前置失败记 failed 步骤并抛错，不落地 skip）：
 *   - scene：当前不在目标场景（locId=roam，迈阿密）
 *   - state：identity 无法建立红名（保险箱交互为红名专属）；无可用 minidrill 保险箱容器（未钻/未开/未搜刮）
 *   - inventory：GM 补齐 minidrill 后仍不足（GM setup 失败）；用后 finally/afterEach 销毁 GM 增量并回读基线
 *   - input：找不到可交互站位（prepareCityLootStand）
 *
 * 资源预算：GM 仅提供本次动作所需 minidrill 1 台，afterEach gm.removeItem 销毁并回读基线；不登记一次性门柜。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、204-menu.png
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
import { findMinidrillSafe, prepareCityLootStand, readLootMenu } from "../flows/t1-safe-cargo.mjs";

const ROW = "ROW-204";
const SCENE_ID = "roam";
const SCENE_NAME = "迈阿密";
const steps = [];
const shots = [];
const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: ROW, name: "RN-1127-0144｜有minidrill时出现钻开选项", module: "搜刮与收益",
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

test.describe("ROW-204｜拾取钻保险箱与货物搬运", () => {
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

  test("RN-1127-0144｜有minidrill时出现钻开选项", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    saveResult(testInfo);

    await test.step("场景 + 红名前置", async () => {
      const init = await initTestEnv(page, SCENE_ID, { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: ROW });
      if (!init.ok) { addStep(testInfo, "场景 + 红名前置", "failed", `initTestEnv 失败（${init.reason}）`); throw new Error(`前置未满足: 环境初始化失败（${init.reason}）`); }
      if (!(await page.evaluate((want) => { const d = window.__game?.loc?.def; return Boolean(d && (!want.id || d.id === want.id) && (!want.name || String(d.name ?? "").includes(want.name))); }, { id: SCENE_ID, name: SCENE_NAME }).catch(() => false))) throw new Error(`前置未满足: 当前不在目标场景（${SCENE_ID}/${SCENE_NAME}）；场景门禁由产品状态回读硬判，零 skip`);
      godGuard = await beginGodGuard(page, { why: "ROW-204" });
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
      addStep(testInfo, "钻机前置", "passed", `GM 提供 minidrill：基线=${drillSetup.before} 补发=${drillSetup.granted} 当前=${await readInvCount(page, "minidrill")}（afterEach 销毁并回读基线）`);
      await shot(page, testInfo, "00-env.png", "场景与红名就绪");
      addStep(testInfo, "场景 + 红名前置", "passed", `场景=${SCENE_ID}（${SCENE_NAME}）身份=criminal 原身份=${identityBefore ?? "未知"}`);
    });

    const drillCount = await readInvCount(page, "minidrill");
    if (!(drillCount > 0)) {
      addStep(testInfo, "钻机前置", "failed", `GM 补齐后仍无 minidrill（count=${drillCount}）`);
      throw new Error("前置未满足: GM 补齐后仍无 minidrill");
    }

    const found = await findMinidrillSafe(page);
    if (!found.ok) {
      addStep(testInfo, "保险箱目标", "failed", "无可用 minidrill 保险箱（未钻/未开/未搜刮）");
      throw new Error("前置未满足: 无可用 minidrill 保险箱");
    }
    const target = found.target;
    const prepared = await prepareCityLootStand(page, target, { distance: 1.2, requireMenu: true, menuPredicate: (m) => (m.options ?? []).some((o) => o.id === "drill") });
    if (!prepared.ok) {
      addStep(testInfo, "保险箱站位", "failed", `站位/菜单未就绪（${prepared.reason}）`);
      throw new Error(`前置未满足: 站位/菜单未就绪（${prepared.reason}）`);
    }
    const menu = prepared.menu ?? await readLootMenu(page, target.id);
    const drill = (menu.options ?? []).find((o) => o.id === "drill") ?? null;
    await shot(page, testInfo, "204-menu.png", "保险箱钻开菜单");
    addStep(testInfo, "保险箱菜单", "passed", `target=${target.id} title=${menu.title} options=${(menu.options ?? []).map((o) => `${o.id}${o.blocked ? `(blocked:${o.blocked})` : ""}`).join("/")}`);
    expect(drill, "菜单应含「架设钻机」选项").not.toBeNull(); // A1
    expect(drill?.blocked ?? null, `「架设钻机」应可用（blocked=${drill?.blocked}）`).toBeNull(); // A2
    expect(drill?.missingTool, "「架设钻机」不应 missingTool").not.toBe(true); // A3

    const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "证据截图", badShots.length ? "failed" : "passed", `共 ${shots.length} 张截图`);
    expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]); // A4
    await testInfo.attach("ROW-204-summary", {
      body: JSON.stringify({ target, drillCount, menu: { title: menu.title, options: menu.options }, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2),
      contentType: "application/json",
    });
    saveResult(testInfo);
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
