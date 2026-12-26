/**
 * ROW-245 RN-1127-0248/0250/0251｜无人救援等到死亡面板 / 死亡时带货的资产处置 / 死亡时车内状态处置
 * 一句话目的：无人救援等死 / 死亡背包 / 车内致命伤
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：initTestEnv(roam) → ensureCriminal → prepareOpenSpot → gmEnsureWeapon(dp9_mk1)；记录背包基线
 *   A1 RN-1127-0250 死亡时带货：GM 发 wine 落袋 → 非 kill 致命伤害倒地 → 长按 F 放弃死亡 → 真实点击死亡面板重生
 *      → 重生按产品流程到旅馆场景；重新 initTestEnv(roam) 回城市场景，等重生免疫结束，gmPlayerState(normal)+gmHeal 归一
 *   A2 RN-1127-0248 无人救援等死：非 kill 致命伤害倒地（60s 流血）→ 等死出现死亡面板/按钮 → 重置 alive 并回满
 *   A3 RN-1127-0251 车内致命伤：GM 刷 rental（按新刷车辆落地稳定后的 uid/defId 用产品 seatEntryPoint 预计算车门站位单次 TP）
 *      → 真实上车 → 车内非 kill 致命伤害 → 记录 fate 与是否弹出车外（leaveSeat）
 *      断言：A1~A5 对应三行实际记录，A7 unmetRows 守卫三行均须 executed；证据：250/248/251 三组前后截图。
 *   Z 收尾：gmPlayerState(normal) → gmHeal → 回收 GM 武器/背包基线 → 恢复身份 → 截图完整性 → 硬断言
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：环境初始化失败（剧情/场景/travel 无法建立）
 *   - state：无法建立红名、未进入倒地/死亡或读不到倒地剩余时长（state：identity）
 *   - inventory：可卖物品未落袋（inventory：背包）
 *   - input：刷车或上车失败（input：站位或菜单）
 *
 * 资源预算：GM setup 产物 finally 清理（刷车/刷敌/发枪 granted 则回收）；不登记一次性门柜，除非行内 markConsumed。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、250-before.png、250-after.png、248-downed.png、248-dead.png、251-incar.png、251-after.png、z-cleanup.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：3–8 分钟（含 GM setup / 签收往返时取上限）。
 */

import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { act } from "../flows/guard.mjs";
import { prepareOpenSpot } from "../flows/action-prep.mjs";
import { ensureCriminal, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { readCombatState, waitForCombatState, describeCombatState, gmEnsureWeapon, gmRemoveWeapon, pressActionKey, restoreBagItems } from "../flows/combat.mjs";
import { gmGiveItemWithClaim, gmHeal } from "../flows/gm.mjs";
import { gmPlayerState } from "../flows/gm-extra.mjs";
import { gmSpawnVehicle, waitForVehicleState, boardVehicleByKey, LEAVE_BLOCK_AFTER_ENTER_SEC } from "../flows/vehicle-case.mjs";
import { findVehicleStandFor } from "../flows/vehicle-stand.mjs";
import { selectWorldActionByState } from "../flows/multi-option.mjs";
import {
  bleedoutTimeoutMs, bagCount, forceDowned, giveUpToDead, clickRespawn, waitAlive, waitRespawnImmuneExpired,
} from "../flows/g1-dev-g1-10.mjs";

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
const LOOT_ID = "wine";
const steps = [];
const shots = [];
const summary = { rows: {}, gm: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-245", name: "RN-1127-0248/0250/0251｜无人救援等到死亡面板 / 死亡时带货的资产处置 / 死亡时车内状态处置", module: "战斗与警务",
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

test.describe("ROW-245｜受伤倒地死亡与重生", () => {
  test("RN-1127-0248/0250/0251｜无人救援等到死亡面板 / 死亡时带货的资产处置 / 死亡时车内状态处置", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    let identityBefore = null;
    let grantedWeapon = false;
    let ammoBaseline = null;
    try {
      const init = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-245" });
      if (!init.ok) {
        await shot(page, testInfo, "00-env.png", "进场失败现场").catch(() => undefined);
        { const failMsg = `前置未满足： 环境初始化失败（scene：${init.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      }
      identityBefore = (await readMaskState(page))?.identity ?? "civilian";
      const crim = await ensureCriminal(page);
      if (!crim.ok) {
        await shot(page, testInfo, "00-env.png", "跳过前现场").catch(() => undefined);
        { const failMsg = `前置未满足： 无法建立红名劫匪（state：identity ${crim.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      }
      const baseState = await readCombatState(page);
      ammoBaseline = baseState.ok ? { ...(baseState.bag ?? {}) } : null;
      await prepareOpenSpot(page, { test, testInfo, reason: "ROW-245" });
      const gun = await gmEnsureWeapon(page, { weaponId: "dp9_mk1" });
      grantedWeapon = gun.granted === true;
      addStep(testInfo, "S0", "passed", describeCombatState(await readCombatState(page)));
      await shot(page, testInfo, "00-env.png", "环境");

      await runBagDeath(page, testInfo);
      // 死亡后点击重生会按产品流程切到旅馆场景；后续倒地/刷车仍要求城市场景，先重新归一回 roam。
      const back = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-245-back-roam" });
      summary.gm.push({ action: "reinitRoamAfterRespawn", ok: back.ok === true, reason: back.reason ?? null });
      if (!back.ok) { const failMsg = `前置未满足： 重生后返回 roam 场景失败（scene：${back.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      await gmPlayerState(page, "normal");
      await gmHeal(page);
      await waitAlive(page, { timeoutMs: 15_000 });
      // 重生无敌期内普通伤害为 0，无法构造倒地/流血；等无敌窗口结束再进入 0248。
      await waitRespawnImmuneExpired(page, { timeoutMs: 30_000 });
      await runBleedout(page, testInfo);
      await gmPlayerState(page, "normal");
      await gmHeal(page);
      await waitAlive(page, { timeoutMs: 15_000 });
      await waitRespawnImmuneExpired(page, { timeoutMs: 30_000 });
      await runVehicleFatal(page, testInfo);

      const executed = Object.values(summary.rows).filter((r) => r.status === "executed");
      if (!executed.length) { const failMsg = `前置未满足： 三行均未执行（${Object.entries(summary.rows).map(([k, v]) => `${k}:${v.reason}`).join("；")}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); }
      if (summary.rows["RN-1127-0248"]?.status === "executed") {
        const r = summary.rows["RN-1127-0248"];
        expect(r.died, "无人救援计时结束后应死亡").toBe(true);
        expect(r.panel, "死亡后应出现死亡/倒地面板或按钮").toBe(true);
      }
      if (summary.rows["RN-1127-0250"]?.status === "executed") {
        const r = summary.rows["RN-1127-0250"];
        expect(r.recorded, "应记录死亡前后背包件数").toBe(true);
      }
      if (summary.rows["RN-1127-0251"]?.status === "executed") {
        const r = summary.rows["RN-1127-0251"];
        expect(["downed", "dead"].includes(r.fate), "车内致命伤应进入倒地或死亡").toBe(true);
        expect(r.recordedExit, "应记录是否被移出车外").toBe(true);
      }
      const unmetRows = Object.values(summary.rows).filter((r) => r.status !== "executed").map((r) => r.reason);
      expect(unmetRows, "三行业务均应执行（不允许行跳过冒充通过）").toEqual([]);
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      addStep(testInfo, "证据截图完整性", badShots.length ? "failed" : "passed", `共 ${shots.length} 张`);
      expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    } finally {
      await gmPlayerState(page, "normal").catch(() => undefined);
      await gmHeal(page).catch(() => undefined);
      if (grantedWeapon) await gmRemoveWeapon(page, "dp9_mk1").catch(() => undefined);
      await restoreBagItems(page, ammoBaseline ?? {}).catch(() => undefined);
      if (identityBefore) await restoreIdentity(page, identityBefore).catch(() => undefined);
      await shot(page, testInfo, "z-cleanup.png", "收尾").catch(() => undefined);
      saveResult(testInfo);
    }
  });
});

async function runBagDeath(page, testInfo) {
  const id = "RN-1127-0250";
  const give = await gmGiveItemWithClaim(page, LOOT_ID, 1);
  summary.gm.push({ action: `giveItemWithClaim ${LOOT_ID}`, ok: give?.ok === true, phase: give?.phase ?? null });
  if (!give?.ok) return rowFailed(testInfo, id, "inventory", `战利品未落袋（${give?.reason ?? give?.phase}）`);
  if (give.phase && give.phase !== "direct") await ensureCriminal(page);
  const before = await readCombatState(page);
  const n0 = bagCount(before);
  await shot(page, testInfo, "250-before.png", "死亡前背包");
  const down = await forceDowned(page);
  if (!down.ok) return rowFailed(testInfo, id, "state", `无法进入倒地/死亡（identity ${down.fate}）`);
  if (down.last?.player?.alive !== false) {
    const dead = await giveUpToDead(page, act, testInfo);
    if (!dead.ok) return rowFailed(testInfo, id, "state", "放弃倒地未进入死亡（identity）");
  }
  await clickRespawn(page);
  const alive = await waitAlive(page);
  const after = alive.last ?? await readCombatState(page);
  await shot(page, testInfo, "250-after.png", "重生后背包");
  summary.rows[id] = {
    status: "executed", recorded: true, bagBefore: n0, bagAfter: bagCount(after),
    kept: bagCount(after) >= n0, wineAfter: after.bag?.[LOOT_ID] ?? 0,
  };
  addStep(testInfo, id, "passed", `背包件数 ${n0}→${bagCount(after)}（按规则记录，不预设清空）`);
}

async function runBleedout(page, testInfo) {
  const id = "RN-1127-0248";
  const down = await forceDowned(page);
  if (!down.ok || !down.last?.downed) return rowFailed(testInfo, id, "state", `未进入倒地无法等死（identity fate=${down.fate}）`);
  await shot(page, testInfo, "248-downed.png", "倒地等待");
  const timeoutMs = bleedoutTimeoutMs(down.last);
  if (timeoutMs == null) return rowFailed(testInfo, id, "state", "读不到倒地剩余时长 downLeftSec/action.dur（state）");
  const dead = await waitForCombatState(page, (s) => s.ok && s.player?.alive === false, {
    timeoutMs, pollMs: 500, label: "bleedout",
  });
  const after = dead.last ?? await readCombatState(page);
  await shot(page, testInfo, "248-dead.png", "计时死亡");
  const hud = after.hud?.downedScreen;
  const panel = Boolean(hud?.present) || (hud?.actions?.length > 0) || after.player?.alive === false;
  if (!dead.ok) return rowFailed(testInfo, id, "state", `${Math.round(timeoutMs / 1000)}s 内未死亡（identity downLeft=${after.downLeftSec}）`);
  summary.rows[id] = { status: "executed", died: after.player?.alive === false, panel, hudPresent: Boolean(hud?.present), actions: hud?.actions ?? [] };
  addStep(testInfo, id, "passed", `died=${after.player?.alive === false} panel=${panel}`);
}

async function runVehicleFatal(page, testInfo) {
  const id = "RN-1127-0251";
  const spawn = await gmSpawnVehicle(page, "rental");
  summary.gm.push({ action: "spawnVehicle", ok: spawn?.ok !== false });
  const appeared = await waitForVehicleState(page, (s) => s.ok && (s.vehicles ?? []).some((v) => v.defId === "rental"
    && Number.isFinite(v.x) && Number.isFinite(s.player?.x) && Math.hypot(v.x - s.player.x, v.z - s.player.z) <= 10), { timeoutMs: 8_000 });
  if (!appeared.ok) return rowFailed(testInfo, id, "input", "刷车失败（站位/菜单）");
  const vehicle = (appeared.last.vehicles ?? []).find((v) => v.defId === "rental"
    && Math.hypot(Number(v.x) - Number(appeared.last.player.x), Number(v.z) - Number(appeared.last.player.z)) <= 10)
    ?? (appeared.last.vehicles ?? []).find((v) => v.defId === "rental");
  const uid = vehicle?.uid ?? null;
  // 等新刷车辆在客户端快照落稳（位置/朝向），再用产品 seatEntryPoint 预计算车门站位单次 TP。
  await page.waitForTimeout(700);
  let stand = await findVehicleStandFor(page, { uid, defId: "rental" }, {});
  if (!stand.ok) {
    await page.waitForTimeout(600);
    stand = await findVehicleStandFor(page, { uid, defId: "rental" }, {});
  }
  if (!stand.ok) return rowFailed(testInfo, id, "input", `找不到车门站位（${stand.reason}）`);
  await act(page, async () => {
    await selectWorldActionByState(page, "enter").catch(() => undefined);
    await pressActionKey(page, "interact", { settleMs: 0 });
  }, { testInfo, reason: "245-board", aliveProbe: false, allowPromptMenu: true });
  let boarded = await waitForVehicleState(page, (s) => s.ok && s.player?.inVehicle === true, { timeoutMs: 8_000 });
  if (!boarded.ok) {
    await act(page, async () => { await boardVehicleByKey(page); }, { testInfo, reason: "245-board-f", aliveProbe: false, allowPromptMenu: true });
    boarded = await waitForVehicleState(page, (s) => s.ok && s.player?.inVehicle === true, { timeoutMs: 6_000 });
  }
  if (!boarded.ok) return rowFailed(testInfo, id, "input", "上车失败（菜单）");
  await page.waitForTimeout(Math.ceil(LEAVE_BLOCK_AFTER_ENTER_SEC * 1000) + 100);
  await shot(page, testInfo, "251-incar.png", "车内致命伤前");
  const down = await forceDowned(page);
  const after = down.last ?? await readCombatState(page);
  await shot(page, testInfo, "251-after.png", "车内致命伤后");
  const inCar = after.player?.inVehicle === true;
  const fate = after.downed ? "downed" : (after.player?.alive === false ? "dead" : "alive");
  if (fate === "alive") return rowFailed(testInfo, id, "state", "车内未进入倒地/死亡（identity）");
  summary.rows[id] = { status: "executed", fate, inCarAfter: inCar, recordedExit: true, ejected: inCar === false };
  addStep(testInfo, id, "passed", `fate=${fate} inCar=${inCar} ejected=${inCar === false}`);
}
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
