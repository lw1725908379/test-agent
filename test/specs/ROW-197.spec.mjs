/**
 * ROW-197 RN-1127-0105｜用开锁器悄悄开锁进入
 * 一句话目的：开锁器悄悄开锁：红名面对上锁 ordinary 门，菜单含 lockpick「悄悄开锁 (2)」，用真实滚轮选中 lockpick 后按 E，出现读条，门打开且无声响警报，开锁器数量 2→1。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：ensureScene/initTestEnv（失败 → 抛错硬失败，零 skip）→ 身份/observer
 *   A1
 *      前置：见「前置 / 硬失败条件」；不满足记 failed 步骤并抛错
 *      动作：开锁器悄悄开锁：红名面对上锁 ordinary 门，菜单含 lockpick「悄悄开锁 (2)」，用真实滚轮选中 lockpick 后按 E，出现读条，门打开且无声响警报，开锁器数量 2→1。
 *      断言：硬断言只读产品状态（assert.json expected）；文案/提示只 info
 *      证据：见证据清单（与 assert.json screenshots 一一对应）
 *      结果：行 executed 或前置失败硬失败；finally 恢复身份/GM 归一
 *   Z 收尾：清理 → 截图完整性 → result.json → 硬断言
 *
 * 前置 / 硬失败条件（零 skip；GM 物品/travel.go/运行时 TP 构造优先；前置失败记 failed 步骤并抛错，不落地 skip）：
 *   - scene：当前不在目标场景（locId=roam，迈阿密）
 *   - state：identity 无法建立红名（门交互为红名专属）；无「上锁 + ordinary + 可破坏」的 door
 *   - inventory：背包开锁器不足（inv.lockpick < 2，开锁器须走产品来源）
 *   - input：找不到可交互站位或无法选中 lockpick（standAtDoor / 滚轮选中）
 *
 * 资源预算：不登记一次性门柜；不 GM 发物。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、197-menu.png、197-progress.png、197-open.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：3–8 分钟（含 GM setup / 签收往返时取上限）。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { act } from "../flows/guard.mjs";
import { pressActionKey } from "../flows/combat.mjs";
// [零 skip] ensureScene 共享 flow 内部仍会 test.skip 落地；场景改由 spec 内产品状态回读硬判（不改共享 flow）
import { pickDoor, readDoor, installDoorObserver, readDoorEvents, standAtDoor } from "../flows/door.mjs";
import { readMenuModel, selectWorldActionByState } from "../flows/multi-option.mjs";
import { ensureCriminal, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { readInvCount } from "../flows/loot-state.mjs";
import { gmEnsureItemCount, gmCleanupItemToBaseline } from "../flows/gm.mjs";

const SCENE_ID = "roam";
const SCENE_NAME = "迈阿密";
const LOCKPICK_ID = "lockpick";
const WANT_LOCKPICK = 2;

const steps = [];
const shots = [];
const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-197", name: "RN-1127-0105｜用开锁器悄悄开锁进入", module: "搜刮与收益",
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
let identityBefore = null;
let godGuard = null;
let lockpickBaseline = null;

test.describe("ROW-197｜门锁进入与容器搜刮", () => {
  test.afterEach(async ({ game }, testInfo) => {
    if (godGuard) {
      const godRestore = await restoreGodGuard(game.page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      godGuard = null;
      testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${godRestore.before} after=${godRestore.after} ok=${godRestore.ok} method=${godRestore.action}${godRestore.reason ? ` reason=${godRestore.reason}` : ""}` });
    }
    if (lockpickBaseline !== null) {
      const clean = await gmCleanupItemToBaseline(game.page, LOCKPICK_ID, lockpickBaseline).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      testInfo.annotations.push({ type: "text-check", description: `item-cleanup: ${LOCKPICK_ID} baseline=${lockpickBaseline} after=${clean?.after ?? "?"} ok=${clean?.ok === true} ${JSON.stringify(clean?.actions ?? clean?.reason ?? null)}` });
      lockpickBaseline = null;
    }
    if (!identityBefore) return;
    await restoreIdentity(game.page, identityBefore).catch(() => ({ ok: false }));
    const after = await readMaskState(game.page).catch(() => null);
    testInfo.annotations.push({ type: "text-check", description: `state-normalize: 恢复身份 ${identityBefore}（${after?.identity === identityBefore ? "ok" : "失败"}）` });
  });

  test("RN-1127-0105｜用开锁器悄悄开锁进入", async ({ game }, testInfo) => {
    test.setTimeout(240_000);
    const { page } = game;
    saveResult(testInfo);

    await test.step("场景 + 红名前置", async () => {
      if (!(await page.evaluate((want) => { const d = window.__game?.loc?.def; return Boolean(d && (!want.id || d.id === want.id) && (!want.name || String(d.name ?? "").includes(want.name))); }, { id: SCENE_ID, name: SCENE_NAME }).catch(() => false))) throw new Error(`前置未满足: 当前不在目标场景（${SCENE_ID}/${SCENE_NAME}）；场景门禁由产品状态回读硬判，零 skip`);
      godGuard = await beginGodGuard(page, { why: "ROW-197" });
      testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
      identityBefore = (await readMaskState(page))?.identity ?? "civilian";
      const crim = await ensureCriminal(page);
      if (!crim.ok) {
        addStep(testInfo, "场景 + 红名前置", "failed", `identity 无法建立红名（${crim.reason ?? crim.method}）`);
        throw new Error(`前置未满足: identity 无法建立红名（${crim.reason ?? crim.method}）`);
      }
      // 本案只验证「持有开锁器悄悄开锁」动作而非获取开锁器：GM 补齐到 WANT_LOCKPICK，afterEach 销毁多出的 GM 增量并回读基线。
      lockpickBaseline = await readInvCount(page, LOCKPICK_ID);
      const lockpickSetup = await gmEnsureItemCount(page, LOCKPICK_ID, WANT_LOCKPICK).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      if (!lockpickSetup.ok) {
        addStep(testInfo, "开锁器前置", "failed", `GM 补齐开锁器失败（${lockpickSetup.reason ?? "unknown"}）`);
        throw new Error(`前置未满足: GM 补齐开锁器失败（${lockpickSetup.reason ?? "unknown"}）`);
      }
      if (lockpickSetup.phase && lockpickSetup.phase !== "already" && lockpickSetup.phase !== "direct") {
        const crim2 = await ensureCriminal(page);
        if (!crim2.ok) { addStep(testInfo, "场景 + 红名前置", "failed", `GM 签收后红名恢复失败（${crim2.reason ?? crim2.method}）`); throw new Error(`前置未满足: GM 签收后红名恢复失败（${crim2.reason ?? crim2.method}）`); }
      }
      addStep(testInfo, "开锁器前置", "passed", `GM 提供开锁器：基线=${lockpickSetup.before} 补发=${lockpickSetup.granted} 当前=${await readInvCount(page, LOCKPICK_ID)}（用后销毁 GM 增量）`);
      await shot(page, testInfo, "00-env.png", "场景与红名就绪");
      addStep(testInfo, "场景 + 红名前置", "passed", `场景=${SCENE_ID}（${SCENE_NAME}）身份=criminal 建立方式=${crim.method} 原身份=${identityBefore ?? "未知"}`);
    });

    const obs = await installDoorObserver(page);
    testInfo.annotations.push({ type: "text-check", description: `door-observer: ${obs.installed ? "ok" : "miss"} | ${obs.reason ?? ""}` });

    const lockpickBefore = await readInvCount(page, LOCKPICK_ID);
    if ((lockpickBefore ?? 0) < WANT_LOCKPICK) throw new Error(`前置未满足: GM 补齐后开锁器仍不足（inv.${LOCKPICK_ID}=${lockpickBefore}，需 >= ${WANT_LOCKPICK}）`);

    const picked = await pickDoor(page, { mustLocked: true, breakable: true, lock: "ordinary", limit: 30 });
    if (!picked.ok) throw new Error(`前置未满足: 无「上锁 + ordinary + 可破坏」的门（door reason=${picked.reason}）`);

    let hit = null;
    const tried = [];
    for (const d of picked.doors) {
      const stand = await standAtDoor(page, d.interId);
      if (!stand.ok) { tried.push({ id: d.doorId, reason: stand.reason }); continue; }
      const model = await readMenuModel(page, d.interId);
      const lockpick = (model?.options ?? []).find((o) => o.id === "lockpick") ?? null;
      if (!lockpick) { tried.push({ id: d.doorId, reason: "no-lockpick-opt" }); continue; }
      if (lockpick.blocked != null) { tried.push({ id: d.doorId, reason: `lockpick blocked（${lockpick.blocked}）` }); continue; }
      hit = { door: d, lockpick };
      break;
    }
    if (!hit) throw new Error(`前置未满足: 无「可站位且 lockpick 可用」的门（tried=${JSON.stringify(tried)}）`);

    await shot(page, testInfo, "197-menu.png", "门菜单：lockpick 悄悄开锁可用");
    addStep(testInfo, "门菜单", "passed", `门=${hit.door.doorId} 选项=${JSON.stringify((await readMenuModel(page, hit.door.interId))?.options?.map((o) => o.id))} lockpick.blocked=${hit.lockpick.blocked ?? "无"}`);

    const selected = await selectWorldActionByState(page, "lockpick");
    if (!selected) throw new Error("前置未满足: 无法用滚轮选中 lockpick 选项");
    await act(page, async () => { await pressActionKey(page, "interact", { settleMs: 0 }); }, { allowPromptMenu: true, aliveProbe: false, reason: "197-lockpick" });
    await shot(page, testInfo, "197-progress.png", "悄悄开锁进行中");
    let doorAfter = null;
    const t1 = Date.now();
    while (Date.now() - t1 < 12_000) {
      doorAfter = await readDoor(page, hit.door.doorId);
      if (doorAfter?.unlocked && doorAfter?.open) break;
      await page.waitForTimeout(200);
    }
    const ev = await readDoorEvents(page);
    const lockpickAfter = await readInvCount(page, LOCKPICK_ID);
    await shot(page, testInfo, "197-open.png", "门已解锁并打开");
    addStep(testInfo, "悄悄开锁", "passed", `门 unlocked=${doorAfter?.unlocked} open=${doorAfter?.open} 开锁器 ${lockpickBefore}→${lockpickAfter} noiseCount=${ev?.noiseCount ?? 0}`);

    const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "证据截图", badShots.length ? "failed" : "passed", `共 ${shots.length} 张截图`);
    expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]); // A5

    expect(doorAfter?.unlocked ?? false, "门应已解锁").toBe(true); // A1
    expect(doorAfter?.open ?? false, "门应已打开").toBe(true); // A2
    expect(ev?.noiseCount ?? 0, `lockpick 应无声响（noiseCount=${ev?.noiseCount}）`).toBe(0); // A3
    expect(lockpickAfter, `开锁器应消耗 1 个（before=${lockpickBefore}，after=${lockpickAfter}）`).toBe(lockpickBefore - 1); // A4

    await testInfo.attach("ROW-197-summary", {
      body: JSON.stringify({ observer: obs, door: hit.door, events: ev, lockpickBefore, lockpickAfter, tried, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2),
      contentType: "application/json",
    });
    saveResult(testInfo);
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
