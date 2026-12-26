/**
 * ROW-239 RN-1127-0229~0231｜弹匣剩1发时开火后需换弹 / 打空弹匣换弹不造弹 / 备弹为0时换弹
 * 一句话目的：弹匣剩 1 发再开一枪后弹匣为 0、第二次扣扳机不推进 lastShotT 并自动 startReload；空仓+备弹 2*magCap（产品字典查询归一）按 R 补满且合计守恒；弹匣与备弹均为 0 时按 R 弹匣仍为 0（无备弹提示只 info）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 initTestEnv(roam) → ensureCriminal → 开阔点 → infiniteAmmo off → gmEnsureWeapon(dp9_mk1) → 指针锁
 *     A1 0229：给足备弹 3*magCap → drain 到弹匣=1 → 开火 lastShotT 变且弹匣=0 → 再开火 lastShotT 不变且 reload 启动
 *              → 等自动换弹落盘（弹匣=magCap、备弹=2*magCap，产品提交点扣备弹）
 *     A2 0230：drain 到弹匣=1 → 最后一发开火后同一次 act 内按 Z 收枪打断自动换弹（保住 弹匣=0、备弹=2*magCap）
 *              → 按 1 掏枪 → 按 R → mag=magCap、合计不变
 *     A3 0231：扣光弹匣+备弹 → 按 R → mag 仍为 0；toast「没有弹药」只 info
 *     Z gmRemoveWeapon / 恢复身份 / 截图完整性
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：环境初始化失败（剧情/场景/travel 无法建立）
 *   - state：无法建立红名劫匪（state：identity 非 criminal）
 *   - inventory：空仓/备弹构造失败（inventory：背包弹匣或备弹未达前置）
 *   - input：指针锁未取得（input：焦点）
 *
 * 资源预算：GM 发枪 granted 则回收、restoreBagItems 回弹药基线；不登记一次性门柜，除非行内 markConsumed。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、229-before.png、229-after.png、230-before.png、230-after.png、231-before.png、231-after.png、z-cleanup.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：3–8 分钟（含 GM setup / 签收往返时取上限）。
 */

import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { act } from "../flows/guard.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { prepareOpenSpot } from "../flows/action-prep.mjs";
import { ensureCriminal, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import {
  readCombatState, describeCombatState, ensurePointerLock, fireOnce, pressActionKey,
  gmEnsureWeapon, gmRemoveWeapon, gmSetInfiniteAmmo, ensureAmmoReserve, restoreBagItems,
} from "../flows/combat.mjs";
import {
  magOf, reserveOf, ammoTotal, waitShotAdvanced, waitReloadSettled,
  drainMagTo, readReloadToast,
} from "../flows/g1-dev-g1-04.mjs";
import { ammoIdOf, resolveWeaponDef } from "../flows/g1-dev-g1-03.mjs";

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
let grantedWeapon = false;

async function reensureAfterClaim(page) {
  const crim = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  const gun = await gmEnsureWeapon(page, { weaponId: WEAPON_ID }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (gun?.granted) grantedWeapon = true;
  const lock = await ensurePointerLock(page).catch(() => ({ ok: false }));
  return { ok: crim?.ok !== false && gun?.ok === true, crim, gun, lock };
}

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-239",
      name: "RN-1127-0229~0231｜弹匣剩1发时开火后需换弹 / 打空弹匣换弹不造弹 / 备弹为0时换弹",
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

test.describe("ROW-239｜四把重点枪与射击操作", () => {
  test("RN-1127-0229~0231｜弹匣剩1发时开火后需换弹 / 打空弹匣换弹不造弹 / 备弹为0时换弹", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    const ammoId = ammoIdOf(WEAPON_ID);
    const magCap = Number(resolveWeaponDef(WEAPON_ID)?.mag);
    if (!Number.isFinite(magCap) || magCap < 1) { const failMsg = "前置未满足： 产品武器字典缺弹匣容量（state：weapon-dict）"; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
    let identityBefore = null;
    let godGuard = null;
    let ammoBaseline = null;
    grantedWeapon = false;

    try {
      const init = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-239" });
      if (!init.ok) {
        await shot(page, testInfo, "00-env.png", "进场失败现场").catch(() => undefined);
        { const failMsg = `前置未满足： 环境初始化失败（scene：${init.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      }
      godGuard = await beginGodGuard(page, { why: "ROW-239" });
      testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
      const mask0 = await readMaskState(page);
      identityBefore = mask0?.identity ?? "civilian";
      const crim = await ensureCriminal(page);
      if (!crim.ok) {
        await shot(page, testInfo, "00-env.png", "跳过前现场").catch(() => undefined);
        { const failMsg = `前置未满足： 无法建立红名劫匪（state：identity ${crim.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      }
      const baseState = await readCombatState(page);
      ammoBaseline = baseState.ok ? { ...(baseState.bag ?? {}) } : null;
      await prepareOpenSpot(page, { test, testInfo, reason: "ROW-239", runwayMeters: 3 });
      summary.gm.push({ action: "setInfiniteAmmo(off)", ok: (await gmSetInfiniteAmmo(page, "off"))?.ok !== false });
      const gun = await gmEnsureWeapon(page, { weaponId: WEAPON_ID });
      grantedWeapon = gun.granted === true;
      if (!gun.ok) {
        await shot(page, testInfo, "00-env.png", "跳过前现场").catch(() => undefined);
        { const failMsg = `前置未满足： 发枪失败（inventory：${gun.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      }
      const preReserve = await ensureAmmoReserve(page, ammoId, magCap * 3);
      summary.gm.push({ action: `ensureAmmoReserve(pre,${magCap * 3})`, ok: preReserve.ok === true, before: preReserve.before ?? null, after: preReserve.after ?? null, phase: preReserve.phase ?? null, reason: preReserve.reason ?? null });
      if (preReserve.ok && preReserve.phase && preReserve.phase !== "direct") {
        const re = await reensureAfterClaim(page);
        if (!re.ok) { const failMsg = "前置未满足： GM 补备弹签收后红名/持枪恢复失败"; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      }
      const lock = await ensurePointerLock(page);
      const lockOk = lock?.ok === true || lock === true || Boolean(lock?.pointerLock);
      await shot(page, testInfo, "00-env.png", "环境与持枪就绪");
      addStep(testInfo, "S0 前置", lockOk ? "passed" : "failed", describeCombatState(await readCombatState(page)));
      if (!lockOk) { const failMsg = "前置未满足： 指针锁未取得（input：焦点）"; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      await run0229(page, testInfo, ammoId, magCap);
      await run0230(page, testInfo, ammoId, magCap);
      await run0231(page, testInfo, ammoId);

      const executed = Object.values(summary.rows).filter((r) => r.status === "executed");
      if (!executed.length) {
        { const failMsg = `前置未满足： 三行均未执行（${Object.entries(summary.rows).map(([k, v]) => `${k}:${v.reason}`).join("；")}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); }
      }

      if (summary.rows["RN-1127-0229"]?.status === "executed") {
        const r = summary.rows["RN-1127-0229"];
        expect(r.magAfterFirst, "第一枪后弹匣应为 0").toBe(0);
        expect(r.firstShot, "第一枪应推进 lastShotT").toBe(true);
        expect(r.secondShot, "空仓第二枪不应推进 lastShotT").toBe(false);
        expect(r.reloadStarted, "空仓第二枪应自动触发换弹").toBe(true);
      }
      if (summary.rows["RN-1127-0230"]?.status === "executed") {
        const r = summary.rows["RN-1127-0230"];
        expect(r.magAfter, "打空换弹后弹匣应补满至容量").toBe(magCap);
        expect(r.totalAfter, "打空换弹后合计应不变").toBe(r.totalBefore);
      }
      if (summary.rows["RN-1127-0231"]?.status === "executed") {
        const r = summary.rows["RN-1127-0231"];
        expect(r.magAfter, "无备弹换弹后弹匣应仍为 0").toBe(0);
        expect(r.reserveAfter, "无备弹换弹后备弹应仍为 0").toBe(0);
      }

      const unmetRows = Object.values(summary.rows).filter((r) => r.status !== "executed").map((r) => r.reason);
      expect(unmetRows, "三行业务均应执行（不允许行跳过冒充通过）").toEqual([]);
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      addStep(testInfo, "证据截图完整性", badShots.length ? "failed" : "passed", `共 ${shots.length} 张`);
      expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    } finally {
      await page.mouse.up().catch(() => undefined);
      if (grantedWeapon) {
        const rm = await gmRemoveWeapon(page, WEAPON_ID).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        testInfo.annotations.push({ type: "weapon-cleanup", description: JSON.stringify({ ok: rm?.ok }) });
      }
      const ammoRestore = await restoreBagItems(page, ammoBaseline ?? {}).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      testInfo.annotations.push({ type: "ammo-cleanup", description: JSON.stringify(ammoRestore) });
      if (identityBefore) {
        const rest = await restoreIdentity(page, identityBefore).catch(() => ({ ok: false }));
        testInfo.annotations.push({ type: "state-normalize", description: `恢复身份 ${identityBefore}（${rest?.ok === false ? "失败" : "ok"}）` });
      }
      await shot(page, testInfo, "z-cleanup.png", "收尾").catch(() => undefined);
      if (godGuard) {
        const godRestore = await restoreGodGuard(page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        godGuard = null;
        testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${godRestore.before} after=${godRestore.after} ok=${godRestore.ok} method=${godRestore.action}${godRestore.reason ? ` reason=${godRestore.reason}` : ""}` });
      }
      saveResult(testInfo);
    }
  });
});

async function run0229(page, testInfo, ammoId, magCap) {
  const id = "RN-1127-0229";
  // 预置 3*magCap 备弹：0229 空仓自动换弹扣掉 magCap（14 发），为 0230 留下「备弹=2*magCap」，
  // 且全程无需在持枪态 GM 补发（GM 补发走 pending_inbox 会离场重进，装备槽被清空、弹匣回到满仓）。
  const reserveTarget = magCap * 3;
  const prep = await ensureAmmoReserve(page, ammoId, reserveTarget);
  summary.gm.push({
    action: `ensureAmmoReserve(${ammoId},${reserveTarget})`, ok: prep.ok === true,
    before: prep.before ?? null, after: prep.after ?? null, phase: prep.phase ?? null, reason: prep.reason ?? null,
  });
  if (prep.ok && prep.phase && prep.phase !== "direct") {
    const re = await reensureAfterClaim(page);
    if (!re.ok) return rowFailed(testInfo, id, "inventory", `GM 补备弹签收后红名/持枪恢复失败（${re.gun?.reason ?? re.crim?.reason ?? "unknown"}）`);
  }
  if (!prep.ok) return rowFailed(testInfo, id, "inventory", `备弹未归一（${prep.reason ?? "unknown"}）`);
  const drain = await drainMagTo(page, act, testInfo, 1, { ammoId, reason: "239-0229-drain" });
  if (!drain.ok) return rowFailed(testInfo, id, "inventory", `无法把弹匣扣到 1（背包：${drain.reason}）`);
  await shot(page, testInfo, "229-before.png", "弹匣剩 1 发");
  const before = drain.last;
  const t0 = before.player?.lastShotT;
  let after1 = null;
  let after2 = null;
  let w1Ok = false;
  // 第一枪打空弹匣会自动进入换弹（1.4s）：两次扣扳机放在同一 act 内紧邻执行，避免 guard 耗时跨过换弹完成而误判第二枪。
  await act(page, async () => {
    await fireOnce(page, { holdMs: 60, settleMs: 40 });
    const w1 = await waitShotAdvanced(page, t0, { timeoutMs: 800, pollMs: 30 });
    w1Ok = w1.ok === true;
    after1 = w1.value ?? w1.last ?? await readCombatState(page);
    await fireOnce(page, { holdMs: 60, settleMs: 40 });
    await page.waitForTimeout(100);
    after2 = await readCombatState(page);
  }, { testInfo, reason: "239-0229-shot-pair", aliveProbe: false, allowPromptMenu: true });
  const mag1 = magOf(after1);
  const t1 = after1.player?.lastShotT;
  const gun = after2.weapons?.[after2.active] ?? null;
  const reloadStarted = (gun?.reload ?? 0) > 0 || after2.action?.kind === "reload";
  const secondShot = Number(after2.player?.lastShotT) !== Number(t1);
  await shot(page, testInfo, "229-after.png", "空仓第二枪后");
  const settle = await waitReloadSettled(page, { timeoutMs: 6_000 });
  // 自动换弹落弹提交点会扣备弹；等客户端快照同步到「弹匣满 = magCap、备弹 = 预置 - magCap」，避免 0230 读到旧备弹。
  const post = await pollUntil(
    () => readCombatState(page),
    (s) => s?.ok && magOf(s) === magCap && reserveOf(s, ammoId) === reserveTarget - magCap,
    { label: "239-0229-post-reload", timeoutMs: 5_000, pollMs: 150 },
  );
  summary.autoReload = { settle, post: { ok: post.ok, mag: magOf(post.value ?? post.last ?? {}), reserve: reserveOf(post.value ?? post.last ?? {}, ammoId) } };
  if (mag1 !== 0 || !w1Ok) return rowFailed(testInfo, id, "inventory", `第一枪后弹匣=${mag1} shot=${w1Ok}`);
  if (secondShot) return rowFailed(testInfo, id, "state", "空仓第二枪仍推进了 lastShotT（identity/开火未按 no_ammo）");
  if (!reloadStarted) return rowFailed(testInfo, id, "state", `空仓第二枪未自动换弹（reload=${gun?.reload} action=${after2.action?.kind}）`);
  summary.rows[id] = { status: "executed", magAfterFirst: mag1, firstShot: w1Ok, secondShot, reloadStarted };
  addStep(testInfo, id, "passed", `第一枪弹匣→0；第二枪 lastShotT 不变；自动换弹=${reloadStarted ? "是" : "否"}`);
}

async function run0230(page, testInfo, ammoId, magCap) {
  const id = "RN-1127-0230";
  const reserveTarget = magCap * 2;
  // 0229 自动换弹已从预置 3*magCap 备弹扣掉 magCap；等快照落到「弹匣=magCap、备弹=2*magCap」再继续。
  const post = await pollUntil(
    () => readCombatState(page),
    (s) => s?.ok && magOf(s) === magCap && reserveOf(s, ammoId) === reserveTarget,
    { label: "239-0230-post-0229", timeoutMs: 6_000, pollMs: 150 },
  );
  let st0 = post.value ?? post.last ?? await readCombatState(page);
  if ((reserveOf(st0, ammoId) ?? 0) > reserveTarget) {
    const trim = await ensureAmmoReserve(page, ammoId, reserveTarget);
    summary.gm.push({ action: `ensureAmmoReserve(${ammoId},${reserveTarget}) trim`, ok: trim.ok === true, before: trim.before ?? null, after: trim.after ?? null, phase: trim.phase ?? null });
    st0 = await readCombatState(page);
  }
  if (magOf(st0) !== magCap || reserveOf(st0, ammoId) !== reserveTarget) {
    return rowFailed(testInfo, id, "inventory", `0229 后续态未达 弹匣=${magCap} 备弹=${reserveTarget}（实际弹匣=${magOf(st0)} 备弹=${reserveOf(st0, ammoId)}）`);
  }
  // 先打到弹匣=1（此阶段不触发换弹）；最后一发开火会立刻 startReload（1.4s，96% 提交点扣备弹），
  // 必须在同一次 act 内按 Z 收枪打断换弹，否则守卫/往返耗时跨过提交点后备弹被扣成 magCap（旧的失败根因）。
  const drain1 = await drainMagTo(page, act, testInfo, 1, { ammoId, reason: "239-0230-drain" });
  if (!drain1.ok && magOf(drain1.last) !== 1) {
    return rowFailed(testInfo, id, "inventory", `无法把弹匣扣到 1（背包：${drain1.reason}）`);
  }
  const preFinal = await readCombatState(page);
  if (magOf(preFinal) !== 1 || reserveOf(preFinal, ammoId) !== reserveTarget) {
    return rowFailed(testInfo, id, "inventory", `末发前态异常（弹匣=${magOf(preFinal)} 备弹=${reserveOf(preFinal, ammoId)}）`);
  }
  const t0 = preFinal.player?.lastShotT;
  let finalShot = { lockOk: false, holsterKey: null, holsterOk: false, shotAdvanced: false };
  await act(page, async () => {
    const lock = await ensurePointerLock(page);
    finalShot.lockOk = lock?.ok === true;
    if (!lock?.ok) return;
    await fireOnce(page, { holdMs: 50, settleMs: 40 });
    const deadline = Date.now() + 500;
    while (Date.now() < deadline) {
      const cur = await readCombatState(page);
      if (cur?.ok && Number(cur.player?.lastShotT) !== Number(t0)) { finalShot.shotAdvanced = true; break; }
      await page.waitForTimeout(20);
    }
    const holster = await pressActionKey(page, "toggleWeapon", { settleMs: 60 });
    finalShot.holsterKey = holster?.key ?? null;
    finalShot.holsterOk = holster?.ok === true;
  }, { testInfo, reason: "239-0230-empty-holster", aliveProbe: false, allowPromptMenu: true });
  const holstered = await pollUntil(
    () => readCombatState(page),
    (s) => s?.ok && s.active === -1 && Number(s.weapons?.[0]?.ammo) === 0 && Number(s.bag?.[ammoId] ?? 0) === reserveTarget,
    { label: "239-0230-holstered-empty", timeoutMs: 4_000, pollMs: 120 },
  );
  const hState = holstered.value ?? holstered.last ?? await readCombatState(page);
  summary.row0230Holster = {
    ok: holstered.ok, active: hState.active ?? null, mag: Number(hState.weapons?.[0]?.ammo ?? NaN),
    reserve: reserveOf(hState, ammoId), reload: hState.weapons?.[0]?.reload ?? null, finalShot,
  };
  if (!holstered.ok) {
    return rowFailed(testInfo, id, "state", `打空弹匣后收枪打断自动换弹未成功（active=${hState.active} 弹匣=${hState.weapons?.[0]?.ammo} 备弹=${reserveOf(hState, ammoId)} reload=${hState.weapons?.[0]?.reload} 收枪=${finalShot.holsterKey ?? "无"} 开火=${finalShot.shotAdvanced} 指针锁=${finalShot.lockOk}）`);
  }
  // 真实按 1 重新掏枪（不改弹匣/备弹），再按 R 走产品换弹提交。
  await act(page, async () => pressActionKey(page, "weapon1", { settleMs: 80 }),
    { testInfo, reason: "239-0230-redraw", aliveProbe: false, allowPromptMenu: true });
  const redrawn = await pollUntil(
    () => readCombatState(page),
    (s) => s?.ok && s.active === 0 && Number(s.weapons?.[0]?.ammo) === 0 && Number(s.bag?.[ammoId] ?? 0) === reserveTarget,
    { label: "239-0230-redrawn", timeoutMs: 5_000, pollMs: 120 },
  );
  const st = redrawn.value ?? redrawn.last ?? await readCombatState(page);
  const mag = magOf(st);
  const res = reserveOf(st, ammoId);
  const total = ammoTotal(st, ammoId);
  if (!redrawn.ok || mag !== 0 || res !== reserveTarget) {
    return rowFailed(testInfo, id, "inventory", `空仓+备弹 ${reserveTarget} 未构造（active=${st.active} 弹匣=${mag} 备弹=${res}）`);
  }
  await shot(page, testInfo, "230-before.png", `弹匣 0 备弹 ${reserveTarget}`);
  await act(page, async () => pressActionKey(page, "reload", { settleMs: 200 }),
    { testInfo, reason: "239-0230-reload", aliveProbe: false, allowPromptMenu: true });
  const settled = await waitReloadSettled(page, { timeoutMs: 8_000 });
  const after = settled.last ?? await readCombatState(page);
  const magAfter = magOf(after);
  const totalAfter = ammoTotal(after, ammoId);
  await shot(page, testInfo, "230-after.png", "打空换弹后");
  if (magAfter !== magCap) return rowFailed(testInfo, id, "state", `换弹后弹匣=${magAfter} 期望 ${magCap}`);
  summary.rows[id] = { status: "executed", magBefore: 0, magAfter, reserveBefore: res, totalBefore: total, totalAfter };
  addStep(testInfo, id, "passed", `弹匣 0→${magAfter}；合计 ${total}→${totalAfter}`);
}

async function run0231(page, testInfo, ammoId) {
  const id = "RN-1127-0231";
  for (let n = 0; n < 6; n += 1) {
    const st = await readCombatState(page);
    const mag = magOf(st);
    const res = reserveOf(st, ammoId);
    if (mag === 0 && res === 0) break;
    if ((mag ?? 0) > 0) {
      const d = await drainMagTo(page, act, testInfo, 0, { ammoId, reason: `239-0231-empty-${n}` });
      if (!d.ok && magOf(d.last) !== 0) break;
    }
    const st2 = await readCombatState(page);
    const reloading = st2.action?.kind === "reload" || (st2.weapons?.[st2.active]?.reload ?? 0) > 0;
    if (reloading) await waitReloadSettled(page, { timeoutMs: 5_000 });
    else if ((reserveOf(st2, ammoId) ?? 0) > 0) await page.waitForTimeout(150);
    else break;
  }
  const before = await readCombatState(page);
  const mag = magOf(before);
  const res = reserveOf(before, ammoId);
  if (mag !== 0 || res !== 0) return rowFailed(testInfo, id, "inventory", `无法把弹匣与备弹都扣到 0（弹匣=${mag} 备弹=${res}）`);
  await shot(page, testInfo, "231-before.png", "弹匣与备弹均为 0");
  await act(page, async () => pressActionKey(page, "reload", { settleMs: 250 }),
    { testInfo, reason: "239-0231-reload", aliveProbe: false, allowPromptMenu: true });
  await page.waitForTimeout(400);
  const after = await readCombatState(page);
  const toast = await readReloadToast(page);
  await shot(page, testInfo, "231-after.png", "无备弹按 R 后");
  summary.rows[id] = {
    status: "executed",
    magAfter: magOf(after),
    reserveAfter: reserveOf(after, ammoId),
    toast: toast.hasNoAmmo,
    toastTexts: toast.texts,
  };
  addStep(testInfo, id, "passed",
    `弹匣 ${magOf(after)} 备弹 ${reserveOf(after, ammoId)}；无备弹提示=${toast.hasNoAmmo ? "是" : "否（文案只 info）"}`);
}
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
