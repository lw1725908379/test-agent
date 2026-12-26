/**
 * ROW-240 RN-1127-0232~0234｜上下车后可正常开火 / 瞄准与越肩切换 / 换弹过渡中受击打断
 * 一句话目的：下车后 Digit1 开火扣弹 1；RMB 瞄准开/关且 KeyX 翻转越肩；换弹中 gmSelfDamage 后换弹按规则继续（w.reload 不受 interruptOnHit 取消）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 initTestEnv(roam) → ensureCriminal → 开阔点 → infiniteAmmo off → gmEnsureWeapon → 指针锁
 *     A1 0232：GM 刷车 → 上车 → 长按交互键下车 → 仅当主手不在 0 槽才按 Digit1（同槽再按会收枪）→ 开火 mag-1
 *     A2 0233：RMB 瞄准 on → 松 RMB off → KeyX 越肩翻转（CSV 写 N，源码 KeyX）
 *     A3 0234：R 开换弹 → 中途自伤 → 换弹仍进行或完成且 hp 下降
 *     Z 清 bot / 卸枪 / 恢复身份
 *   
 *   口径：下车须长按 0.8s；越肩 KeyX 非 N。
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：环境初始化失败（剧情/场景/travel 无法建立）
 *   - state：无法建立红名劫匪（state：identity 非 criminal）；仍在车内或自伤未扣血（state：identity 已红名但伤害未结算）
 *   - inventory：弹匣不足或未扣弹（inventory：背包弹匣）；备弹不足或半匣构造失败（inventory：背包备弹）
 *   - input：指针锁未取得（input：焦点 / ensurePointerLock 失败）；上下车失败（站位/菜单：刷车、车门站位、上车或长按 F 下车）；瞄准/越肩/换弹按键未生效（input：焦点或菜单）
 *
 * 资源预算：GM setup 产物 finally 清理（清敌/发枪 granted 则回收/restoreBagItems 回弹药基线）；不登记一次性门柜，除非行内 markConsumed。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、232-before.png、232-after.png、233-before.png、233-aimed.png、233-after.png、234-before.png、234-after.png、z-cleanup.png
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
import {
  readCombatState, describeCombatState, ensurePointerLock, fireOnce, pressActionKey, aim,
  gmEnsureWeapon, gmRemoveWeapon, gmSetInfiniteAmmo, gmSpawnBots, gmClearBots, ensureAmmoReserve, restoreBagItems,
} from "../flows/combat.mjs";
import { gmSelfDamage } from "../flows/gm.mjs";
import { magOf, reserveOf, ammoTotal, waitShotAdvanced, waitReloadSettled, readG1Local, ammoIdOf, resolveWeaponDef } from "../flows/g1-dev-g1-03.mjs";
import { drainMagTo } from "../flows/g1-dev-g1-04.mjs";
import { boardThenExit, readAimView, waitAimed, waitShoulderFlip, waitReloadStart } from "../flows/g1-dev-g1-05.mjs";
import { faceTarget } from "../flows/stand.mjs";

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
const WEAPON_ID = "dp9_mk1";
const WEAPON_ID_SLOT = 0;

const steps = [];
const shots = [];
const summary = { rows: {}, gm: [] };
let grantedWeapon = false;

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-240",
      name: "RN-1127-0232~0234｜上下车后可正常开火 / 瞄准与越肩切换 / 换弹过渡中受击打断",
      module: "战斗与警务",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
      summary,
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
    await page.waitForTimeout(300);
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

test.describe("ROW-240｜四把重点枪与射击操作", () => {
  test("RN-1127-0232~0234｜上下车后可正常开火 / 瞄准与越肩切换 / 换弹过渡中受击打断", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    const ammoId = ammoIdOf(WEAPON_ID);
    const magCap = Number(resolveWeaponDef(WEAPON_ID)?.mag);
    if (!Number.isFinite(magCap) || magCap < 2) { const failMsg = "前置未满足： 产品武器字典缺弹匣容量（state：weapon-dict）"; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
    let identityBefore = null;
    let ammoBaseline = null;
    grantedWeapon = false;

    try {
      const init = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-240" });
      if (!init.ok) {
        await shot(page, testInfo, "00-env.png", "进场失败现场").catch(() => undefined);
        { const failMsg = `前置未满足： 环境初始化失败（scene：${init.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      }
      const mask0 = await readMaskState(page);
      identityBefore = mask0?.identity ?? "civilian";
      const crim = await ensureCriminal(page);
      if (!crim.ok) {
        await shot(page, testInfo, "00-env.png", "跳过前现场").catch(() => undefined);
        { const failMsg = `前置未满足： 无法建立红名劫匪（state：identity ${crim.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      }
      const baseState = await readCombatState(page);
      ammoBaseline = baseState.ok ? { ...(baseState.bag ?? {}) } : null;
      await prepareOpenSpot(page, { test, testInfo, reason: "ROW-240", runwayMeters: 4 });
      summary.gm.push({ action: "setInfiniteAmmo(off)", ok: (await gmSetInfiniteAmmo(page, "off"))?.ok !== false });
      const gun = await gmEnsureWeapon(page, { weaponId: WEAPON_ID });
      grantedWeapon = gun.granted === true;
      if (!gun.ok) {
        await shot(page, testInfo, "00-env.png", "跳过前现场").catch(() => undefined);
        { const failMsg = `前置未满足： 发枪失败（inventory：${gun.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      }
      const reservePrep = await ensureAmmoReserve(page, ammoId, magCap * 2);
      summary.gm.push({ action: `ensureAmmoReserve(${ammoId},${magCap * 2})`, ok: reservePrep.ok === true, before: reservePrep.before ?? null, after: reservePrep.after ?? null, phase: reservePrep.phase ?? null, reason: reservePrep.reason ?? null });
      if (reservePrep.ok && reservePrep.phase && reservePrep.phase !== "direct") {
        await ensureCriminal(page);
        const gun2 = await gmEnsureWeapon(page, { weaponId: WEAPON_ID }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        if (gun2?.granted) grantedWeapon = true;
        if (!gun2?.ok) { const failMsg = `前置未满足： GM 补备弹签收后持枪恢复失败（${gun2?.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        await ensureAmmoReserve(page, ammoId, magCap * 2).catch(() => null);
      }
      if (!reservePrep.ok) addStep(testInfo, "备弹归一", "failed", `备弹未归一至 ${magCap * 2}（${reservePrep.reason ?? "unknown"}）`);
      const lock = await ensurePointerLock(page);
      const lockOk = lock?.ok === true || lock === true || Boolean(lock?.pointerLock);
      addStep(testInfo, "S0 前置", lockOk ? "passed" : "failed",
        `枪=${WEAPON_ID} 指针锁=${lockOk} ${describeCombatState(await readCombatState(page))}`);
      await shot(page, testInfo, "00-env.png", "环境与持枪就绪");
      if (!lockOk) { const failMsg = "前置未满足： 指针锁未取得（input：ensurePointerLock 失败）"; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      await runExitFire(page, testInfo);
      await runAimShoulder(page, testInfo);
      await runReloadHit(page, testInfo, ammoId, magCap);

      const executed = Object.values(summary.rows).filter((r) => r.status === "executed");
      if (!executed.length) {
        { const failMsg = `前置未满足： 三行均未执行（${Object.entries(summary.rows).map(([k, v]) => `${k}:${v.reason}`).join("；")}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); }
      }

      if (summary.rows["RN-1127-0232"]?.status === "executed") {
        const r = summary.rows["RN-1127-0232"];
        expect(r.inCarAfter, "下车后不应在车内").toBe(false);
        expect(r.shot, "下车后开火应推进 lastShotT").toBe(true);
        expect(r.magDelta, "下车后开火弹匣应减少 1").toBe(-1);
      }
      if (summary.rows["RN-1127-0233"]?.status === "executed") {
        const r = summary.rows["RN-1127-0233"];
        expect(r.aimedOn, "按住右键后 intent.aimed 应为 true").toBe(true);
        expect(r.aimedOff, "松开右键后 intent.aimed 应为 false").toBe(true);
        expect(r.shoulderFlipped, "KeyX 后越肩符号应翻转").toBe(true);
      }
      if (summary.rows["RN-1127-0234"]?.status === "executed") {
        const r = summary.rows["RN-1127-0234"];
        expect(r.hpDrop, "换弹中受击后 HP 应下降").toBeGreaterThan(0);
        expect(r.reloadContinued, "受击后换弹应按规则继续（仍在 reload 或弹匣已补满）").toBe(true);
        expect(r.hpAfter, "受击后 HP 应仍大于 0").toBeGreaterThan(0);
      }

      const unmetRows = Object.values(summary.rows).filter((r) => r.status !== "executed").map((r) => r.reason);
      expect(unmetRows, "三行业务均应执行（不允许行跳过冒充通过）").toEqual([]);
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      addStep(testInfo, "证据截图完整性", badShots.length ? "failed" : "passed", `共 ${shots.length} 张`);
      expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    } finally {
      await page.mouse.up({ button: "right" }).catch(() => undefined);
      await page.mouse.up().catch(() => undefined);
      await gmClearBots(page).catch(() => undefined);
      if (grantedWeapon) await gmRemoveWeapon(page, WEAPON_ID).catch(() => undefined);
      const ammoRestore = await restoreBagItems(page, ammoBaseline ?? {}).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      testInfo.annotations.push({ type: "ammo-cleanup", description: JSON.stringify(ammoRestore) });
      if (identityBefore) await restoreIdentity(page, identityBefore).catch(() => undefined);
      await shot(page, testInfo, "z-cleanup.png", "收尾").catch(() => undefined);
      saveResult(testInfo);
    }
  });
});

async function pollNearest(page, timeoutMs) {
  const t0 = Date.now();
  let last = await readG1Local(page);
  while (Date.now() - t0 < timeoutMs) {
    if (last?.ok && last.nearest && last.nearest.hp > 0) return { ok: true, last };
    await page.waitForTimeout(200);
    last = await readG1Local(page);
  }
  return { ok: false, reason: last?.reason ?? "no-target", last };
}

async function runExitFire(page, testInfo) {
  const id = "RN-1127-0232";
  const ride = await boardThenExit(page, act, testInfo);
  summary.gm.push({ action: "spawnVehicle+board+exit", ok: ride.ok, reason: ride.reason ?? null });
  if (!ride.ok) return rowFailed(testInfo, id, "input", `上下车失败（站位/菜单：${ride.reason}）`);
  const preDraw = await readCombatState(page);
  // ctl.draw 同槽再次按 1 是「收枪」(controls.ts:320 fallback=-1)：已持主手时不得再按，否则会空手导致后续全部跳过。
  if (!(preDraw.active === WEAPON_ID_SLOT && preDraw.activeWeapon === WEAPON_ID)) {
    await act(page, async () => { await pressActionKey(page, "weapon1"); },
      { testInfo, reason: "240-weapon1", aliveProbe: false, allowPromptMenu: true });
  }
  const lockNow = await page.evaluate(() => Boolean(document.pointerLockElement)).catch(() => false);
  if (!lockNow) await ensurePointerLock(page).catch(() => null);
  const bots = await gmSpawnBots(page, "hostile", 1);
  summary.gm.push({ action: "spawnBots", ok: bots?.ok !== false });
  const target = await pollNearest(page, 8_000);
  if (target.ok && Number.isFinite(target.last.nearest.x)) {
    await faceTarget(page, { x: target.last.nearest.x, z: target.last.nearest.z }, { tolerance: 0.08 }).catch(() => null);
  }
  const before = await readCombatState(page);
  if (before.player?.inVehicle) return rowFailed(testInfo, id, "state", "仍在车内，fireBlock=vehicle");
  if (magOf(before) == null || magOf(before) < 1) return rowFailed(testInfo, id, "inventory", `弹匣不足（${magOf(before)}）`);
  await shot(page, testInfo, "232-before.png", "下车开火前");
  await act(page, async () => { await fireOnce(page, { holdMs: 80, settleMs: 150 }); },
    { testInfo, reason: "240-0232-fire", aliveProbe: false, allowPromptMenu: true });
  const shotWait = await waitShotAdvanced(page, before.player?.lastShotT, { timeoutMs: 3_000 });
  const after = shotWait.last ?? await readCombatState(page);
  await shot(page, testInfo, "232-after.png", "下车开火后");
  const magDelta = magOf(after) != null && magOf(before) != null ? magOf(after) - magOf(before) : null;
  const shotOk = Number(after?.player?.lastShotT) !== Number(before?.player?.lastShotT);
  if (!shotOk) return rowFailed(testInfo, id, "input", `lastShotT 未推进（${describeCombatState(after)}）`);
  if (magDelta !== -1) return rowFailed(testInfo, id, "inventory", `弹匣未 -1（${magOf(before)}→${magOf(after)}）`);
  // 本行只验证下车开火；射击目标用后清掉，避免敌对 bot 在后续瞄准/换弹行击杀角色干扰断言。
  const botsCleared = await gmClearBots(page).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  summary.gm.push({ action: "clearBots(after 0232)", ok: botsCleared?.ok !== false });
  summary.rows[id] = {
    status: "executed",
    inCarAfter: Boolean(after.player?.inVehicle),
    shot: shotOk,
    magDelta,
    magAfter: magOf(after),
  };
  addStep(testInfo, id, "passed", `下车 inCar=${after.player?.inVehicle} 弹匣 ${magOf(before)}→${magOf(after)}`);
}

async function runAimShoulder(page, testInfo) {
  const id = "RN-1127-0233";
  const lockNow = await page.evaluate(() => Boolean(document.pointerLockElement)).catch(() => false);
  if (!lockNow) await ensurePointerLock(page).catch(() => null);
  const pre = await readAimView(page);
  await shot(page, testInfo, "233-before.png", "瞄准前");
  await act(page, async () => { await aim(page, true); },
    { testInfo, reason: "240-aim-down", aliveProbe: false, allowPromptMenu: true });
  const on = await waitAimed(page, true);
  await shot(page, testInfo, "233-aimed.png", "瞄准中");
  await act(page, async () => { await aim(page, false); },
    { testInfo, reason: "240-aim-up", aliveProbe: false, allowPromptMenu: true });
  const off = await waitAimed(page, false);
  const sh0 = (await readAimView(page)).shoulder;
  await act(page, async () => { await pressActionKey(page, "shoulder"); },
    { testInfo, reason: "240-shoulder-x", aliveProbe: false, allowPromptMenu: true });
  const flipped = await waitShoulderFlip(page, sh0);
  await shot(page, testInfo, "233-after.png", "越肩后");
  if (!on.ok) return rowFailed(testInfo, id, "input", `右键未进入瞄准（aimed=${on.last?.aimed}）`);
  if (!off.ok) return rowFailed(testInfo, id, "input", `松开右键未退出瞄准（aimed=${off.last?.aimed}）`);
  if (!flipped.ok) return rowFailed(testInfo, id, "input", `KeyX 越肩未翻转（CSV 写 N；源码 shoulder=KeyX；pre=${sh0} post=${flipped.last?.shoulder}）`);
  summary.rows[id] = {
    status: "executed",
    aimedOn: on.last?.aimed === true,
    aimedOff: off.last?.aimed === false,
    shoulderFlipped: flipped.ok,
    shoulderPre: sh0,
    shoulderPost: flipped.last?.shoulder,
    camMode: flipped.last?.camMode ?? pre.camMode,
    note: "CSV 越肩键 N；源码 KeyX",
  };
  addStep(testInfo, id, "passed", `aimed on/off 越肩 ${sh0}→${flipped.last?.shoulder}`);
}

async function runReloadHit(page, testInfo, ammoId, magCap) {
  const id = "RN-1127-0234";
  const st0 = await readCombatState(page);
  if ((reserveOf(st0, ammoId) ?? 0) < 1) {
    return rowFailed(testInfo, id, "inventory", `备弹不足无法换弹（背包 ${ammoId}=${reserveOf(st0, ammoId)}）`);
  }
  if (magOf(st0) === magCap) {
    const drain = await drainMagTo(page, act, testInfo, Math.max(1, magCap - 4), { ammoId, reason: "240-drain" });
    if (!drain.ok) return rowFailed(testInfo, id, "inventory", `半匣构造失败（${drain.reason}）`);
  }
  const before = await readCombatState(page);
  const magBefore = magOf(before);
  const hpBefore = before.player?.hp;
  await shot(page, testInfo, "234-before.png", "换弹前");
  await act(page, async () => { await pressActionKey(page, "reload"); },
    { testInfo, reason: "240-reload", aliveProbe: false, allowPromptMenu: true });
  const started = await waitReloadStart(page, { timeoutMs: 2_500 });
  if (!started.ok) return rowFailed(testInfo, id, "input", "换弹未开始");
  const dmgAmount = Math.max(1, Math.floor((Number(before.player?.maxHp) || 100) * 0.2));
  const dmg = await gmSelfDamage(page, { amount: dmgAmount });
  summary.gm.push({ action: `selfDamage(${dmgAmount})`, ok: dmg?.ok !== false });
  await page.waitForTimeout(250);
  const afterHit = await readCombatState(page);
  const stillReload = afterHit.action?.kind === "reload" || (afterHit.weapons?.[afterHit.active]?.reload ?? 0) > 0;
  const settled = await waitReloadSettled(page, { timeoutMs: 8_000 });
  const after = settled.last ?? afterHit;
  await shot(page, testInfo, "234-after.png", "换弹受击后");
  const hpAfter = after.player?.hp ?? afterHit.player?.hp;
  const hpDrop = (hpBefore != null && hpAfter != null) ? hpBefore - hpAfter : 0;
  if (!(hpDrop > 0)) return rowFailed(testInfo, id, "state", `自伤未扣血（${hpBefore}→${hpAfter}）`);
  const magAfter = magOf(after);
  const reloadContinued = stillReload || magAfter === magCap || (magAfter != null && magBefore != null && magAfter > magBefore);
  summary.rows[id] = {
    status: "executed",
    hpBefore, hpAfter, hpDrop,
    magBefore, magAfter,
    stillReload,
    reloadContinued,
    totalAfter: ammoTotal(after, ammoId),
  };
  addStep(testInfo, id, "passed",
    `hp ${hpBefore}→${hpAfter} 弹匣 ${magBefore}→${magAfter} stillReload=${stillReload}`);
}
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
