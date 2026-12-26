/**
 * ROW-238 RN-1127-0226~0228｜移动开火命中并扣弹 / 蹲伏开火命中并扣弹 / 半匣时换弹
 * 一句话目的：红名持枪对允许交战目标，边走开火、蹲姿开火均推进 lastShotT、弹匣 -1 且目标 hp 下降；半匣（按产品字典 mag 推导 half/备弹目标）按 R 换弹后弹匣满容、备弹扣差额、合计守恒。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test / 一次前置：initTestEnv(roam) + ensureCriminal + 开阔点；GM 仅发枪/备弹/刷敌/清敌/关无限弹药（setup/恢复）
 *   - 每行独立 前置未满足：某行前置不满足记 skipped 但 Z 统一断言会硬拦截（skipped 不得冒充 passed）；整链 skip 仅限 S0 失败
 *   - 输入全部经 act()；开火/换弹/蹲姿 aliveProbe:false；开火前 ensurePointerLock；蹲姿按 crouchHold 默认键 ControlLeft（按住语义，松开即起身）
 *   - 等待 pollUntil / waitForCombatState；固定 sleep 仅按键防抖 ≤600ms
 *   - 硬断言读产品权威：lastShotT、weapons[].ammo、bag[ammoId]、crouched、目标 hp、位移米；HUD 文案只 info
 *   - 无「设置弹匣/备弹」GM：半匣态用真实开火扣到 7 发构造；构造失败 skip 不伪造
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置：initTestEnv(roam, force, onFoot) → ensureCriminal → prepareOpenSpot → gmSetInfiniteAmmo(off)
 *           → 记录弹药基线 → gmEnsureWeapon(dp9_mk1) → ensureAmmoReserve 归一到 wantReserve → god/heal → spawnBots(hostile,1) → alignShotLane 单次 TP → 指针锁
 *   A1 RN-1127-0226 移动开火：选最近可交战 faction（criminal/hostile/free，排除 npc）→ 按住 W 期间用 aimG1AtTarget 按相机射线实时对准目标（等 __view.aimTarget 命中）→ fireOnce → 位移>0.1 米、lastShotT 变、弹匣-1、目标有效生命(hp+护甲)下降/命中反馈
 *   A2 RN-1127-0227 蹲伏开火：按住 C 等到 crouched → aimG1AtTarget 实时对准 → fireOnce → lastShotT 变、弹匣-1、目标有效生命下降、蹲姿仍成立
 *   A3 RN-1127-0228 半匣换弹：开火扣到 halfMag 且备弹=wantReserve → 按 R → 等 reload 结束 → mag=magCap、reserve 扣差额、合计守恒
 *   Z 收尾：gmClearBots → gmRemoveWeapon（若本轮发放）→ 松键 → restoreIdentity → 截图完整性
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链）：
 *   - scene：initTestEnv 失败 / 不在 roam
 *   - state：无法红名；safe 区禁开火；无存活交战目标；蹲姿未成立
 *   - inventory：发枪/备弹未归一；无限弹药导致不扣弹；半匣构造失败
 *   - input：开阔点/指针锁失败；按键未推进 lastShotT
 *
 * 资源预算：GM 敌人/无敌/弹药均为临时资源，finally gmClearBots、恢复无敌、发枪 granted 则 gmRemoveWeapon、restoreBagItems 回弹药基线。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、226-before.png、226-after.png、227-before.png、227-after.png、
 *   228-before.png、228-after.png、z-cleanup.png
 *
 * 断言顺序：每行动作前后先截图/落盘，最后对已执行行统一硬断言。
 * 预期耗时：3–6 分钟（含发枪/刷敌/半匣构造开火）。
 *
 * 口径差异：CSV 写「命中反馈」按产品 damage() 权威：hp+护甲有效生命下降/hitFx/lastHitT（hostile 有护甲时单发扣甲不扣 hp）；HUD 闪光/枪声只 info。
 *   目标为带 AI 的活靶会走位：开火前必须 aimG1AtTarget 实时对准并等待相机射线 aimTarget 命中目标（预写 yaw/pitch 不渲染帧会命中旧瞄准点脱靶）。
 *   蹲姿按住键走运行时 keymap 的 crouchHold（controls.ts 默认 ControlLeft；crouch=KeyC 是切换）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { act } from "../flows/guard.mjs";
import { prepareOpenSpot } from "../flows/action-prep.mjs";
import { gmHeal } from "../flows/gm.mjs";
import { ensureCriminal, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import {
  readCombatState,
  waitForCombatState,
  describeCombatState,
  ensurePointerLock,
  fireOnce,
  pressActionKey,
  resolveActionKey,
  gmEnsureWeapon,
  gmRemoveWeapon,
  gmSpawnBots,
  gmClearBots,
  gmSetInfiniteAmmo,
  ensureAmmoReserve,
  restoreBagItems,
} from "../flows/combat.mjs";
import { planMoveRunway } from "../flows/motion.mjs";
import {
  activeGun,
  magOf,
  reserveOf,
  ammoTotal,
  readG1Local,
  waitCrouched,
  waitMag,
  waitShotAdvanced,
  waitReloadSettled,
  describeShot,
  resolveWeaponDef,
  ammoIdOf,
  readG1TargetCombat,
  waitG1TargetDamaged,
  alignShotLane,
  aimG1AtTarget,
} from "../flows/g1-dev-g1-03.mjs";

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

const steps = [];
const shots = [];
const summary = { rows: {}, gm: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-238",
      name: "RN-1127-0226~0228｜移动开火命中并扣弹 / 蹲伏开火命中并扣弹 / 半匣时换弹",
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
  log("shot", name, `${size}B`, file);
  await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return file;
};

const rowFailed = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "failed", kind, reason };
  addStep(testInfo, id, "failed", `前置未满足(${kind}): ${reason}`);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-238｜四把重点枪与射击操作", () => {
  test("RN-1127-0226~0228｜移动开火命中并扣弹 / 蹲伏开火命中并扣弹 / 半匣时换弹", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);

    const weaponDef = resolveWeaponDef(WEAPON_ID);
    const ammoId = ammoIdOf(WEAPON_ID);
    const magCap = Number(weaponDef?.mag);
    if (!Number.isFinite(magCap) || magCap < 2) { const failMsg = "前置未满足： 产品武器字典缺弹匣容量（state：weapon-dict）"; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
    const halfMag = Math.floor(magCap / 2);
    const wantReserve = magCap + halfMag;
    const wantTotal = magCap * 2;
    let identityBefore = null;
    let ammoBaseline = null;
    let grantedWeapon = false;
    let lockOk = false;
    let godGuard = null;

    try {
      const init = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-238" });
      if (!init.ok) {
        await shot(page, testInfo, "00-env.png", "进场失败现场").catch(() => undefined);
        { const failMsg = `前置未满足： 环境初始化失败（scene：${init.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      }

      // 红名/刷敌非玩家 HP 校验：统一锁血守卫先于建红名开启，finally 按基线恢复。
      godGuard = await beginGodGuard(page, { why: "ROW-238" });
      summary.gm.push({ action: "god-guard(begin)", ok: godGuard.ok === true, before: godGuard.before, after: godGuard.after, method: godGuard.action, reason: godGuard.reason });
      const mask0 = await readMaskState(page);
      identityBefore = mask0?.identity ?? "civilian";
      const crim = await ensureCriminal(page);
      if (!crim.ok) {
        await shot(page, testInfo, "00-env.png", "跳过前现场").catch(() => undefined);
        { const failMsg = `前置未满足： 无法建立红名劫匪（state：${crim.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      }

      const baseState = await readCombatState(page);
      ammoBaseline = baseState.ok ? { ...(baseState.bag ?? {}) } : null;
      const prep = await prepareOpenSpot(page, { test, testInfo, reason: "ROW-238", runwayMeters: 4 });
      const inf = await gmSetInfiniteAmmo(page, "off");
      summary.gm.push({ action: "setInfiniteAmmo(off)", ok: inf?.ok !== false });

      const gun = await gmEnsureWeapon(page, { weaponId: WEAPON_ID });
      grantedWeapon = gun.granted === true;
      summary.gm.push({ action: "ensureWeapon", ok: gun.ok, granted: gun.granted, weaponId: gun.weaponId ?? WEAPON_ID });
      if (!gun.ok) {
        await shot(page, testInfo, "00-env.png", "跳过前现场").catch(() => undefined);
        { const failMsg = `前置未满足： 发枪/装备失败（inventory：${gun.reason ?? "weapon-not-equipped"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      }

      const reservePrep = await ensureAmmoReserve(page, ammoId, wantReserve);
      summary.gm.push({
        action: `ensureAmmoReserve(${ammoId},${wantReserve})`,
        ok: reservePrep.ok === true, before: reservePrep.before ?? null, after: reservePrep.after ?? null,
        phase: reservePrep.phase ?? null, reason: reservePrep.reason ?? null,
      });
      if (reservePrep.ok && reservePrep.phase && reservePrep.phase !== "direct") {
        await ensureCriminal(page);
        const gun2 = await gmEnsureWeapon(page, { weaponId: WEAPON_ID }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        if (gun2?.granted) grantedWeapon = true;
        if (!gun2?.ok) { const failMsg = `前置未满足： GM 补备弹签收后持枪恢复失败（${gun2?.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        await ensureAmmoReserve(page, ammoId, wantReserve).catch(() => null);
      }
      if (!reservePrep.ok) {
        addStep(testInfo, "备弹归一", "failed", `备弹未达 ${wantReserve}（${reservePrep.reason ?? "unknown"} 实际=${reservePrep.after ?? "?"}）`);
      }
      // 若当前弹匣不满，用产品换弹键补满后再把备弹精确归一到目标，避免依赖账号残留弹匣。
      const preMagState = await readCombatState(page);
      if (reservePrep.ok && (magOf(preMagState) ?? 0) < magCap) {
        await act(page, async () => pressActionKey(page, "reload", { settleMs: 200 }),
          { testInfo, reason: "238-pre-reload", aliveProbe: false, allowPromptMenu: true });
        await waitReloadSettled(page, { timeoutMs: 8_000 });
        const exact = await ensureAmmoReserve(page, ammoId, wantReserve);
        summary.gm.push({ action: `ensureAmmoReserve(${ammoId},${wantReserve}) post-reload`, ok: exact.ok === true, before: exact.before ?? null, after: exact.after ?? null, phase: exact.phase ?? null, reason: exact.reason ?? null });
        if (exact.ok && exact.phase && exact.phase !== "direct") {
          await ensureCriminal(page);
          const gun3 = await gmEnsureWeapon(page, { weaponId: WEAPON_ID }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          if (gun3?.granted) grantedWeapon = true;
          if (!gun3?.ok) { const failMsg = `前置未满足： GM 补备弹签收后持枪恢复失败（${gun3?.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
          await ensureAmmoReserve(page, ammoId, wantReserve).catch(() => null);
        }
      }

      // 敌对 bot 会持续射击干扰非受击断言：锁血已由统一守卫覆盖，直接回满 HP 后刷敌。
      const heal = await gmHeal(page).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      summary.gm.push({ action: "gmHeal", ok: heal?.ok !== false });
      const bots = await gmSpawnBots(page, "hostile", 1);
      summary.gm.push({ action: "spawnBots(hostile,1)", ok: bots?.ok !== false, data: bots?.data ?? null, error: bots?.error ?? null });
      const targetReady = await pollNearest(page, 8_000);
      if (!targetReady.ok) addStep(testInfo, "刷敌", "failed", `未出现存活交战目标（${targetReady.reason}）`);
      const lane = targetReady.ok && targetReady.last?.nearest?.id != null
        ? await alignShotLane(page, targetReady.last.nearest.id, { distance: 3.4 })
          .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }))
        : { ok: false, reason: "no-target" };
      summary.lane = lane;
      addStep(testInfo, "枪线站位", lane.ok ? "passed" : "failed", `目标旁枪线站位=${lane.ok ? "就绪" : `未就绪（${lane.reason}）`}`);

      const lock = await ensurePointerLock(page);
      lockOk = lock?.ok === true || lock === true || Boolean(lock?.pointerLock);
      addStep(testInfo, "S0 前置", lockOk ? "passed" : "failed",
        `loc=${SCENE_ID} 身份=${(await readMaskState(page))?.identity} 枪=${WEAPON_ID} 指针锁=${lockOk ? "是" : "否"} ${describeCombatState(await readCombatState(page))}`);
      await shot(page, testInfo, "00-env.png", "环境与持枪就绪");
      if (!lockOk) { const failMsg = "前置未满足： 指针锁未取得（input：开火前 ensurePointerLock 失败）"; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      // ── A1 0226 移动开火 ──
      await runMoveFire(page, testInfo, prep, ammoId);
      // ── A2 0227 蹲伏开火 ──
      await runCrouchFire(page, testInfo, ammoId);
      // ── A3 0228 半匣换弹 ──
      await runHalfReload(page, testInfo, ammoId, magCap, halfMag, wantReserve, wantTotal);

      const executed = Object.values(summary.rows).filter((r) => r.status === "executed");
      if (!executed.length) {
        { const failMsg = `前置未满足： 三行均未执行（${Object.entries(summary.rows).map(([k, v]) => `${k}:${v.reason}`).join("；")}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); }
      }

      if (summary.rows["RN-1127-0226"]?.status === "executed") {
        const r = summary.rows["RN-1127-0226"].shot;
        expect(r.distM, "移动开火期间位移应大于 0.1 米").toBeGreaterThan(0.1);
        expect(r.shot, "移动开火应推进 lastShotT").toBe(true);
        expect(r.magDelta, "移动开火后弹匣应减少 1").toBe(-1);
        const hitDrop226 = r.targetDamage ?? (r.targetHpBefore - r.targetHpAfter);
        expect(hitDrop226, "移动开火后目标应出现命中反馈（有效生命/护甲下降）").toBeGreaterThan(0);
      }
      if (summary.rows["RN-1127-0227"]?.status === "executed") {
        const r = summary.rows["RN-1127-0227"].shot;
        expect(r.crouchedAfter, "蹲伏开火时 crouched 应为 true").toBe(true);
        expect(r.shot, "蹲伏开火应推进 lastShotT").toBe(true);
        expect(r.magDelta, "蹲伏开火后弹匣应减少 1").toBe(-1);
        const hitDrop227 = r.targetDamage ?? (r.targetHpBefore - r.targetHpAfter);
        expect(hitDrop227, "蹲伏开火后目标应出现命中反馈（有效生命/护甲下降）").toBeGreaterThan(0);
      }
      if (summary.rows["RN-1127-0228"]?.status === "executed") {
        const r = summary.rows["RN-1127-0228"];
        expect(r.magAfter, "换弹后弹匣应补满至容量").toBe(magCap);
        expect(r.reserveAfter, "换弹后备弹应减少对应差额").toBe(r.reserveBefore - (magCap - r.magBefore));
        expect(r.totalAfter, `换弹后弹匣+备弹合计应仍为 ${wantTotal}`).toBe(wantTotal);
        expect(r.totalAfter, "换弹守恒：合计应不变").toBe(r.totalBefore);
      }

      const unmetRows = Object.values(summary.rows).filter((r) => r.status !== "executed").map((r) => r.reason);
      expect(unmetRows, "三行业务均应执行（不允许行跳过冒充通过）").toEqual([]);
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      addStep(testInfo, "证据截图完整性", badShots.length ? "failed" : "passed", `共 ${shots.length} 张`);
      expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    } finally {
      await page.keyboard.up("w").catch(() => undefined);
      const crouchKey = await resolveActionKey(page, "crouch").catch(() => "c");
      if (crouchKey) await page.keyboard.up(crouchKey).catch(() => undefined);
      await page.mouse.up().catch(() => undefined);
      const cleared = await gmClearBots(page).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      summary.gm.push({ action: "clearBots", ok: cleared?.ok !== false });
      if (grantedWeapon) {
        const rm = await gmRemoveWeapon(page, WEAPON_ID).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        testInfo.annotations.push({ type: "weapon-cleanup", description: JSON.stringify({ ok: rm?.ok, reason: rm?.reason ?? rm?.error ?? null }) });
      }
      const ammoRestore = await restoreBagItems(page, ammoBaseline ?? {}).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      testInfo.annotations.push({ type: "ammo-cleanup", description: JSON.stringify(ammoRestore) });
      if (identityBefore) {
        const rest = await restoreIdentity(page, identityBefore).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        testInfo.annotations.push({ type: "state-normalize", description: `恢复身份 ${identityBefore}（${rest?.ok === false ? "失败" : "ok"}）` });
      }
      if (godGuard) {
        const godRestore = await restoreGodGuard(page, godGuard);
        godGuard = null;
        summary.gm.push({ action: "god-guard(restore)", ok: godRestore.ok === true, before: godRestore.before, after: godRestore.after, method: godRestore.action, reason: godRestore.reason });
      }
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

async function runMoveFire(page, testInfo, prep, ammoId) {
  const id = "RN-1127-0226";
  const clearance = Number(prep?.spot?.clearance ?? prep?.clearance ?? 0);
  const runway = planMoveRunway({ clearance, wantMs: 400, speed: 4.0, margin: 0.8, minUsable: 0.8 });
  if (runway && runway.feasible === false) return rowFailed(testInfo, id, "input", `开阔点净空不足（净空 ${clearance} 米）`);
  const before = await readCombatState(page);
  const local0 = await readG1Local(page);
  const targetId226 = local0?.ok ? local0.nearest?.id ?? null : null;
  if (targetId226 === null) return rowFailed(testInfo, id, "state", "无存活交战目标");
  if (local0.zoneSafe) return rowFailed(testInfo, id, "state", "当前在 safe 区，fireBlock=safe 不会扣弹");
  if (magOf(before) == null || magOf(before) < 1) return rowFailed(testInfo, id, "inventory", `弹匣不足（${magOf(before)}）`);
  await shot(page, testInfo, "226-before.png", "移动开火前");
  const tBefore226 = await readG1TargetCombat(page, targetId226);
  let aimInfo = null;
  await act(page, async () => {
    // 目标会走位：先站定按相机射线实时对准，再按住 W 边走边复核瞄准并立即开火（不预写过期 yaw/pitch）。
    aimInfo = await aimG1AtTarget(page, targetId226, { maxIter: 16, framesPerIter: 1 });
    if (!aimInfo.ok) return;
    await page.keyboard.down("w");
    try {
      await page.waitForTimeout(60);
      aimInfo = await aimG1AtTarget(page, targetId226, { maxIter: 8, framesPerIter: 1 });
      if (!aimInfo.ok) return;
      await fireOnce(page, { holdMs: 70, settleMs: 0 });
    } finally {
      await page.keyboard.up("w");
    }
  }, { testInfo, reason: "238-0226-move-fire", aliveProbe: false, allowPromptMenu: true });
  if (!aimInfo?.ok) {
    return rowFailed(testInfo, id, "state", `开火前实时瞄准未命中目标（${aimInfo?.reason ?? "unknown"}，${aimInfo?.rounds?.length ?? 0} 轮）`);
  }
  const shotWait = await waitShotAdvanced(page, before.player?.lastShotT, { timeoutMs: 3_000 });
  const hit226 = await waitG1TargetDamaged(page, targetId226, tBefore226, { timeoutMs: 2_500 });
  const after = shotWait.last ?? await readCombatState(page);
  const local1 = await readG1Local(page);
  const rec = describeShot(before, after, local0, local1);
  rec.aimIter = aimInfo.iter;
  rec.targetDamage = hit226.damage ?? 0;
  rec.targetHitFeedback = hit226.ok === true;
  rec.targetArmorBefore = hit226.before?.armor ?? null;
  rec.targetArmorAfter = hit226.after?.armor ?? null;
  rec.targetHpBefore = hit226.before?.hp ?? rec.targetHpBefore;
  rec.targetHpAfter = hit226.after?.hp ?? rec.targetHpAfter;
  rec.targetLastHitBefore = hit226.before?.lastHitT ?? null;
  rec.targetLastHitAfter = hit226.after?.lastHitT ?? null;
  await shot(page, testInfo, "226-after.png", "移动开火后");
  if (!rec.shot) return rowFailed(testInfo, id, "input", `lastShotT 未推进（fireBlock/指针锁；${describeCombatState(after)}）`);
  if (rec.magDelta !== -1) return rowFailed(testInfo, id, "inventory", `弹匣未 -1（${rec.magBefore}→${rec.magAfter}，可能无限弹药）`);
  if (!(rec.distM > 0.1)) return rowFailed(testInfo, id, "input", `移动开火期间位移 ${rec.distM ?? "无"} 米，未边走边开火`);
  if (!(rec.targetDamage > 0)) return rowFailed(testInfo, id, "state", `目标未出现命中反馈（id=${rec.targetId} hp ${rec.targetHpBefore}→${rec.targetHpAfter} armor ${rec.targetArmorBefore}→${rec.targetArmorAfter}）`);
  summary.rows[id] = { status: "executed", shot: rec, ammoId };
  addStep(testInfo, id, "passed",
    `位移 ${Number(rec.distM).toFixed(2)} 米；弹匣 ${rec.magBefore}→${rec.magAfter}；瞄准 ${rec.aimIter} 轮；目标 hp ${rec.targetHpBefore}→${rec.targetHpAfter} 护甲 ${rec.targetArmorBefore}→${rec.targetArmorAfter}（有效伤害 ${rec.targetDamage}）`);
}

async function runCrouchFire(page, testInfo, ammoId) {
  const id = "RN-1127-0227";
  const before = await readCombatState(page);
  const local0 = await readG1Local(page);
  const targetId227 = local0?.ok ? local0.nearest?.id ?? null : null;
  if (targetId227 === null) return rowFailed(testInfo, id, "state", "无存活交战目标");
  if (magOf(before) == null || magOf(before) < 1) return rowFailed(testInfo, id, "inventory", `弹匣不足（${magOf(before)}）`);
  const crouchKey = (await resolveActionKey(page, "crouchHold")) ?? (await resolveActionKey(page, "crouch"));
  if (!crouchKey) return rowFailed(testInfo, id, "input", "无蹲姿键");
  await shot(page, testInfo, "227-before.png", "蹲伏开火前");
  let crouched = false;
  let aimInfo = null;
  const tBefore227 = await readG1TargetCombat(page, targetId227);
  await act(page, async () => {
    await page.keyboard.down(crouchKey);
    try {
      const c = await waitCrouched(page, true, { timeoutMs: 2_000 });
      crouched = c.ok === true;
      if (crouched) {
        aimInfo = await aimG1AtTarget(page, targetId227, { maxIter: 16, framesPerIter: 1 });
        if (aimInfo.ok) await fireOnce(page, { holdMs: 75, settleMs: 60 });
      }
    } finally {
      await page.keyboard.up(crouchKey);
    }
  }, { testInfo, reason: "238-0227-crouch-fire", aliveProbe: false, allowPromptMenu: true });
  if (!crouched) return rowFailed(testInfo, id, "state", "按住蹲姿键后 crouched 仍为否（源码为按住而非切换）");
  if (!aimInfo?.ok) {
    return rowFailed(testInfo, id, "state", `蹲姿开火前实时瞄准未命中目标（${aimInfo?.reason ?? "unknown"}，${aimInfo?.rounds?.length ?? 0} 轮）`);
  }
  const shotWait = await waitShotAdvanced(page, before.player?.lastShotT, { timeoutMs: 3_000 });
  const hit227 = await waitG1TargetDamaged(page, targetId227, tBefore227, { timeoutMs: 2_500 });
  const after = shotWait.last ?? await readCombatState(page);
  const local1 = await readG1Local(page);
  const rec = describeShot(before, after, local0, { ...local1, crouched: crouched || local1.crouched });
  rec.crouchedAfter = crouched || local1.crouched === true;
  rec.aimIter = aimInfo.iter;
  rec.targetDamage = hit227.damage ?? 0;
  rec.targetHitFeedback = hit227.ok === true;
  rec.targetArmorBefore = hit227.before?.armor ?? null;
  rec.targetArmorAfter = hit227.after?.armor ?? null;
  rec.targetHpBefore = hit227.before?.hp ?? rec.targetHpBefore;
  rec.targetHpAfter = hit227.after?.hp ?? rec.targetHpAfter;
  await shot(page, testInfo, "227-after.png", "蹲伏开火后");
  if (!rec.shot) return rowFailed(testInfo, id, "input", `蹲姿开火 lastShotT 未推进（${describeCombatState(after)}）`);
  if (rec.magDelta !== -1) return rowFailed(testInfo, id, "inventory", `弹匣未 -1（${rec.magBefore}→${rec.magAfter}）`);
  if (!(rec.targetDamage > 0)) return rowFailed(testInfo, id, "state", `目标未出现命中反馈（hp ${rec.targetHpBefore}→${rec.targetHpAfter} armor ${rec.targetArmorBefore}→${rec.targetArmorAfter}）`);
  summary.rows[id] = { status: "executed", shot: rec, ammoId };
  addStep(testInfo, id, "passed",
    `蹲姿=是；弹匣 ${rec.magBefore}→${rec.magAfter}；瞄准 ${rec.aimIter} 轮；目标 hp ${rec.targetHpBefore}→${rec.targetHpAfter} 护甲 ${rec.targetArmorBefore}→${rec.targetArmorAfter}（有效伤害 ${rec.targetDamage}）`);
}

async function runHalfReload(page, testInfo, ammoId, magCap, halfMag, wantReserve, wantTotal) {
  const id = "RN-1127-0228";
  let st = await readCombatState(page);
  let mag = magOf(st);
  if (mag == null) return rowFailed(testInfo, id, "inventory", "读不到弹匣");
  while (mag > halfMag) {
    const last = st.player?.lastShotT;
    await act(page, async () => { await fireOnce(page, { holdMs: 60, settleMs: 80 }); },
      { testInfo, reason: "238-0228-drain", aliveProbe: false, allowPromptMenu: true });
    const w = await waitShotAdvanced(page, last, { timeoutMs: 2_000 });
    st = w.last ?? await readCombatState(page);
    const next = magOf(st);
    if (next == null || next >= mag) break;
    mag = next;
  }
  st = await readCombatState(page);
  mag = magOf(st);
  const res = reserveOf(st, ammoId);
  const total = ammoTotal(st, ammoId);
  if (mag !== halfMag || res !== wantReserve || total !== wantTotal) {
    return rowFailed(testInfo, id, "inventory",
      `半匣构造未达弹匣 ${halfMag}/备弹 ${wantReserve}/合计 ${wantTotal}（实际弹匣=${mag} 备弹=${res} 合计=${total}；无改弹匣 GM）`);
  }
  await shot(page, testInfo, "228-before.png", "半匣换弹前");
  const pressed = await act(page, async () => pressActionKey(page, "reload", { settleMs: 200 }),
    { testInfo, reason: "238-0228-reload", aliveProbe: false, allowPromptMenu: true });
  if (pressed?.out?.ok === false) return rowFailed(testInfo, id, "input", `换弹键失败（${pressed.out.reason}）`);
  const settled = await waitReloadSettled(page, { timeoutMs: 8_000 });
  const after = settled.last ?? await readCombatState(page);
  const magAfter = magOf(after);
  const resAfter = reserveOf(after, ammoId);
  const totalAfter = ammoTotal(after, ammoId);
  await shot(page, testInfo, "228-after.png", "半匣换弹后");
  if (!settled.settled && magAfter === mag) {
    return rowFailed(testInfo, id, "state", `换弹未完成（action=${after.action?.kind ?? "无"} 弹匣 ${mag}→${magAfter}）`);
  }
  summary.rows[id] = {
    status: "executed",
    magBefore: mag, magAfter, reserveBefore: res, reserveAfter: resAfter,
    totalBefore: total, totalAfter, magCap, sawStart: settled.sawStart,
  };
  addStep(testInfo, id, "passed",
    `弹匣 ${mag}→${magAfter}；备弹 ${res}→${resAfter}；合计 ${total}→${totalAfter}（容量 ${magCap}）`);
}
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
