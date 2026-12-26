/**
 * ROW-252 RN-1127-0308~0310｜边界驶出后的车辆状态 / 后备箱存入普通物品 / 后备箱界面页签可切换
 * 一句话目的：边界驶出 / 后备箱存物 / 页签
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：ensureScene/initTestEnv（失败 → scene skip 整链）→ 身份/observer
 *   A1
 *      前置：见「前置 / skip 条件」；不满足只 skip 该行
 *      动作：边界驶出 / 后备箱存物 / 页签（车尾站位按产品 trunkPoint、页签按 data-tab/aria-selected 状态查询）
 *      断言：硬断言只读产品状态（assert.json expected）；文案/提示只 info
 *      证据：见证据清单（与 assert.json screenshots 一一对应）
 *      结果：行 executed 或 前置未满足 skip；finally 恢复身份/GM 归一
 *   Z 收尾：清理 → 截图完整性 → result.json → 硬断言
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：环境初始化失败（剧情/场景/travel 无法建立）
 *   - state：不在驾驶座或读不到地图范围（state：车辆）
 *   - inventory：背包无普通物品可存入
 *   - input：无法坐上租车或车尾站位失败、后备箱菜单未打开（input：站位或菜单）
 *
 * 资源预算：不登记一次性门柜；不 GM 发物。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、308-before.png、308-after.png、309-before.png、309-after.png、310-before.png、310-after.png、z-cleanup.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：3–8 分钟（含 GM setup / 签收往返时取上限）。
 */

import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { act } from "../flows/guard.mjs";
import { exitVehicle, LEAVE_BLOCK_AFTER_ENTER_SEC, describeVehicleState, readVehicleCaseState, waitForVehicleState } from "../flows/vehicle-case.mjs";
import { readCombatState, restoreBagItems } from "../flows/combat.mjs";
import { gmGiveItemWithClaim, gmRemoveItem } from "../flows/gm.mjs";
import {
  boardRental, boardRentalByCommand, approachMapBorder, findTrunkStand, openTrunkPanel, clickTrunkTab,
  readBagTrunk, putBagItemToTrunk, readTrunkHud,
} from "../flows/g2-dev-g2-02.mjs";

// [全 skip 零容忍] 场景初始化失败时用产品 travel.go 重新构造一次（force+ensureOnFoot），仍失败按硬失败抛错，不再跳过用例。
const initTestEnv = async (page, target, opts = {}) => {
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    const retry = await initTestEnvRaw(page, target, { ...(opts ?? {}), force: true, ensureOnFoot: true, why: `${opts?.why ?? "env-init"}:retry` })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    res = { ...retry, firstFailure: res?.reason ?? null, retryAttempted: true };
  }
  return res;
};

const SCENE_ID = "roam";
const steps = [];
const shots = [];
const summary = { rows: {}, gm: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-252", name: "RN-1127-0308~0310｜边界驶出后的车辆状态 / 后备箱存入普通物品 / 后备箱界面页签可切换", module: "载具与驾驶体验",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)), summary,
    }, null, 2));
  } catch { /* ignore */ }
};
const log = (...a) => console.log(new Date().toISOString(), "[chain]", ...a);
const addStep = (testInfo, name, status, message) => {
  name = humanStepName(name);
  message = humanStepMessage(message);
  steps.push({ name, status, message, durationMs: null });
  log(`步骤 ${steps.length} ${status} ${name} | ${message}`);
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
};
const rowFailed = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "failed", kind, reason };
  addStep(testInfo, id, "failed", `前置未满足(${kind}): ${reason}`);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-252｜租车驾驶碰撞与后备箱", () => {
  test("RN-1127-0308~0310｜边界驶出后的车辆状态 / 后备箱存入普通物品 / 后备箱界面页签可切换", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    let ammoBaseline = null;
    let gaveWine = false;
    try {
      const init = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-252" });
      if (!init.ok) {
        await shot(page, testInfo, "00-env.png", "进场失败现场").catch(() => undefined);
        { const failMsg = `前置未满足： 环境初始化失败（scene：${init.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      }
      // 后备箱存入行需要背包里有普通物品：账号基线背包为空时用 GM 补 1 瓶葡萄酒作前置（用后/失败时 restoreBagItems 回收）。
      const stBase = await readCombatState(page);
      ammoBaseline = stBase.ok ? { ...(stBase.bag ?? {}) } : null;
      if (!((stBase.bag?.wine ?? 0) >= 1)) {
        const need = 1 - Number(stBase.bag?.wine ?? 0);
        let give = await gmGiveItemWithClaim(page, "wine", need, { timeoutMs: 100_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        if (!give?.ok) {
          await page.waitForTimeout(2_000).catch(() => undefined);
          const retry = await gmGiveItemWithClaim(page, "wine", need, { timeoutMs: 100_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          summary.gm.push({ action: `giveItemWithClaim(wine,${need}) 重试`, ok: retry?.ok === true, phase: retry?.phase ?? null, reason: retry?.reason ?? null });
          give = retry;
        }
        summary.gm.push({ action: `giveItemWithClaim(wine,${need}) 前置`, ok: give?.ok === true, phase: give?.phase ?? null, reason: give?.reason ?? null });
        if (!give?.ok) { const failMsg = `前置未满足： GM 补普通物品 wine 失败（inventory：${give?.reason ?? give?.phase ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        gaveWine = true;
      }
      const boarded = await boardRental(page, act, testInfo, summary.gm);
      if (!boarded.ok) {
        await shot(page, testInfo, "00-env.png", "跳过前现场").catch(() => undefined);
        { const failMsg = `前置未满足： 无法坐上租车（input：站位/菜单 ${boarded.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      }
      addStep(testInfo, "S0", "passed", describeVehicleState(await readVehicleCaseState(page)));
      await shot(page, testInfo, "00-env.png", "驾驶座");

      // 先完成车旁/后备箱两行（0309/0310），最后再驶向地图边界（0308）：边界靠近城市出口且车尾可能临水，避免影响后备箱站位。
      await runDeposit(page, testInfo);
      await runTabs(page, testInfo);
      await runBorder(page, testInfo);

      const executed = Object.values(summary.rows).filter((r) => r.status === "executed");
      if (!executed.length) { const failMsg = `前置未满足： 三行均未执行（${Object.entries(summary.rows).map(([k, v]) => `${k}:${v.reason}`).join("；")}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); }
      if (summary.rows["RN-1127-0308"]?.status === "executed") {
        const r = summary.rows["RN-1127-0308"];
        expect(r.inMap, "驶向边界后坐标应仍在地图内").toBe(true);
        expect(r.nearEdge, "应接近地图边界").toBe(true);
      }
      if (summary.rows["RN-1127-0309"]?.status === "executed") {
        const r = summary.rows["RN-1127-0309"];
        expect(r.panelOpen, "后备箱界面应打开").toBe(true);
        expect(r.moved, "背包一件应移入后备箱").toBe(true);
      }
      if (summary.rows["RN-1127-0310"]?.status === "executed") {
        const r = summary.rows["RN-1127-0310"];
        expect(r.switched, "后备箱/货物页签应可切换").toBe(true);
      }
      const unmetRows = Object.values(summary.rows).filter((r) => r.status !== "executed").map((r) => r.reason);
      expect(unmetRows, "三行业务均应执行（不允许行跳过冒充通过）").toEqual([]);
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      addStep(testInfo, "证据截图完整性", badShots.length ? "failed" : "passed", `共 ${shots.length} 张`);
      expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    } finally {
      await page.keyboard.up("w").catch(() => undefined);
      await restoreBagItems(page, ammoBaseline ?? {}).catch(() => undefined);
      if (gaveWine) {
        const rm = await gmRemoveItem(page, { itemId: "wine", all: true }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        summary.gm.push({ action: "removeItem(wine,all) 回收", ok: rm?.ok === true, error: rm?.error ?? null });
      }
      await shot(page, testInfo, "z-cleanup.png", "收尾").catch(() => undefined);
      saveResult(testInfo);
    }
  });
});

async function runBorder(page, testInfo) {
  const id = "RN-1127-0308";
  if (!(await readVehicleCaseState(page)).player?.inVehicle) {
    const b = await boardRental(page, act, testInfo, summary.gm);
    if (!b.ok) return rowFailed(testInfo, id, "input", "边界前未在车内（站位）");
  }
  await shot(page, testInfo, "308-before.png", "边界前");
  const r = await approachMapBorder(page, act, testInfo);
  await shot(page, testInfo, "308-after.png", "边界后");
  if (!r.ok) return rowFailed(testInfo, id, "state", `读不到地图范围（车辆）`);
  if (!r.nearEdge) return rowFailed(testInfo, id, "input", `未到达边界 x=${r.x} z=${r.z}`);
  summary.rows[id] = { status: "executed", inMap: r.inMap === true, nearEdge: r.nearEdge === true, x: r.x, z: r.z, destroyed: r.destroyed };
  addStep(testInfo, id, "passed", `inMap=${r.inMap} near=${r.nearEdge} x=${r.x} z=${r.z}`);
}

async function ensureOnFoot(page, testInfo) {
  if ((await readVehicleCaseState(page)).player?.inVehicle) {
    await page.waitForTimeout(Math.ceil(LEAVE_BLOCK_AFTER_ENTER_SEC * 1000) + 200);
    await act(page, async () => { await exitVehicle(page); }, { testInfo, reason: "252-exit", aliveProbe: false, allowPromptMenu: true });
    await waitForVehicleState(page, (s) => s.ok && s.player?.inVehicle === false, { timeoutMs: 8_000 });
  }
}

async function runDeposit(page, testInfo) {
  const id = "RN-1127-0309";
  await ensureOnFoot(page, testInfo);
  const bag0 = await readBagTrunk(page);
  if (!bag0.firstBag) return rowFailed(testInfo, id, "inventory", "背包无普通物品可存入");
  // 优先转存本轮 GM 前置的 wine（不动账号基线弹药，避免 finally 再 GM 补弹与 pending 经济锁）。
  const pick = bag0.bag.find((it) => it.id === "wine") ?? bag0.firstBag;
  const stand = await findTrunkStand(page);
  if (!stand.ok) return rowFailed(testInfo, id, "input", `车尾站位失败（${stand.reason}）`);
  await shot(page, testInfo, "309-before.png", "存物前");
  const panel = await openTrunkPanel(page, act, testInfo);
  if (!panel.ok) return rowFailed(testInfo, id, "input", "后备箱界面未打开（菜单）");
  const tab = await clickTrunkTab(page, "trunk");
  if (!tab.ok) return rowFailed(testInfo, id, "input", `后备箱页签未就绪（${tab.reason ?? "unknown"}）`);
  const put = await putBagItemToTrunk(page, pick.slot);
  // 联机下 player.transfer 由权威端异步执行并回传 mirrorBox：轮询背包/后备箱件数收敛后再判定。
  let after = await readBagTrunk(page);
  for (let i = 0; i < 16; i += 1) {
    if (after.trunkCount > bag0.trunkCount && after.bagCount < bag0.bagCount) break;
    await page.waitForTimeout(150);
    after = await readBagTrunk(page);
  }
  await shot(page, testInfo, "309-after.png", "存物后");
  const moved = after.trunkCount > bag0.trunkCount && after.bagCount < bag0.bagCount;
  if (!put.ok && !moved) return rowFailed(testInfo, id, "state", `存入失败 ${put.error ?? ""}（车辆）`);
  summary.rows[id] = {
    status: "executed", panelOpen: panel.ok === true, moved: moved === true,
    bagBefore: bag0.bagCount, bagAfter: after.bagCount, trunkBefore: bag0.trunkCount, trunkAfter: after.trunkCount,
    item: pick.id, error: put.error,
  };
  addStep(testInfo, id, "passed", `bag ${bag0.bagCount}→${after.bagCount} trunk ${bag0.trunkCount}→${after.trunkCount}`);
}

async function runTabs(page, testInfo) {
  const id = "RN-1127-0310";
  await ensureOnFoot(page, testInfo);
  const stand = await findTrunkStand(page);
  if (!stand.ok) return rowFailed(testInfo, id, "input", `车尾站位失败（${stand.reason}）`);
  await shot(page, testInfo, "310-before.png", "页签前");
  let panel = await openTrunkPanel(page, act, testInfo);
  if (!panel.ok) return rowFailed(testInfo, id, "input", "后备箱界面未打开（菜单）");
  const a = await clickTrunkTab(page, "trunk");
  const hudA = await readTrunkHud(page);
  const b = await clickTrunkTab(page, "cargo");
  const hudB = await readTrunkHud(page);
  await shot(page, testInfo, "310-after.png", "页签后");
  const switched = a.ok === true && b.ok === true && hudA.activeTab === "trunk" && hudB.activeTab === "cargo";
  if (!switched) return rowFailed(testInfo, id, "input", "未找到后备箱/货物页签（菜单）");
  summary.rows[id] = { status: "executed", switched: true, tabsA: hudA.tabs, tabsB: hudB.tabs, activeA: hudA.activeTab, activeB: hudB.activeTab };
  addStep(testInfo, id, "passed", `tabs ${JSON.stringify(hudB.tabs).slice(0, 80)}`);
}
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
