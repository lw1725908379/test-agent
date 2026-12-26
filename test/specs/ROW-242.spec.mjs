/**
 * ROW-242 RN-1127-0237~0239｜非致命伤害HP下降与受击反馈 / 受击时画面出现受击反馈 / 使用药品后HP回升数量减1
 * 一句话目的：自伤后 HP 下降且 >0；受击 vignette 可见；药品消耗 1 且 HP 回升，用药中 lastShotT 不推进。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：initTestEnv(roam) → ensureCriminal → ensureMedInPocket（GM 腰包 belt_1 + 止痛片移入口袋；
 *       签收离场重进后复核红名）→ prepareOpenSpot → gmEnsureWeapon(dp9_mk1) → 指针锁；finally cleanupMedProvision + restoreBagItems
 *   A1 RN-1127-0237~0239：GM 非致命自伤 hp-20 → HUD hurt vignette；hp 80 时按 quick1 用口袋止痛片走产品 heal
 *      读条（约 2.05s）→ HP 回升 20、止痛片 1→0；用药期间真实左键开火被 fireBlock=busy 拦截（lastShotT 不推进）。
 *      断言：A1~A7 对应三行产品权威状态，A9 unmetRows 守卫三行均须 executed。
 *      证据：237-before/after、238-hurt、239-before/after。
 *      （腰包/止痛片为 GM 前置物品，用后 cleanupMedProvision 销毁并 restoreBagItems 恢复背包基线。）
 *   Z 收尾：清理 GM 腰包/药品/武器/背包基线 → 恢复身份 → 截图完整性 → 硬断言
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：环境初始化失败（剧情/场景/travel 无法建立）
 *   - state：无法建立红名劫匪或自伤未扣血（state：identity）
 *   - inventory：药品未落袋或未消耗（inventory：背包药品）
 *   - input：指针锁未取得或口袋快捷键未触发用药（input：焦点或菜单）
 *
 * 资源预算：GM setup 产物 finally 清理（刷车/刷敌/发枪 granted 则回收）；不登记一次性门柜，除非行内 markConsumed。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、237-before.png、237-after.png、238-hurt.png、239-before.png、239-after.png、z-cleanup.png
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
  readCombatState, waitForCombatState, describeCombatState, ensurePointerLock, fireOnce, pressActionKey,
  gmEnsureWeapon, gmRemoveWeapon, restoreBagItems,
} from "../flows/combat.mjs";
import { gmSelfDamage, gmHeal } from "../flows/gm.mjs";
import { MED_ID, countItem, waitHpChanged, hurtVisible, ensureMedInPocket, cleanupMedProvision } from "../flows/g1-dev-g1-07.mjs";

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
/** 非致命自伤额：按运行时 maxHp 的 20% 取整（不再写死 22；maxHp 变化时保持非致命且有下降）。 */
const damageAmountFor = (state) => Math.max(1, Math.floor((Number(state?.player?.maxHp) || 100) * 0.2));

const steps = [];
const shots = [];
const summary = { rows: {}, gm: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-242",
      name: "RN-1127-0237~0239｜非致命伤害HP下降与受击反馈 / 受击时画面出现受击反馈 / 使用药品后HP回升数量减1",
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

test.describe("ROW-242｜受伤倒地死亡与重生", () => {
  test("RN-1127-0237~0239｜非致命伤害HP下降与受击反馈 / 受击时画面出现受击反馈 / 使用药品后HP回升数量减1", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    let identityBefore = null;
    let grantedWeapon = false;
    let ammoBaseline = null;
    try {
      const init = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-242" });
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
      // 产品快捷用药（3–6 / F）只吃腰带口袋里的药品；先建立「已装备腰包 + 药品在口袋」前置（GM 腰包/药品用后回收）。
      const medPrep = await ensureMedInPocket(page);
      summary.gm.push({ action: "ensureMedInPocket", ok: medPrep.ok === true, already: medPrep.already === true, reentered: medPrep.reentered === true, reason: medPrep.reason ?? null });
      if (!medPrep.ok) {
        await shot(page, testInfo, "00-env.png", "跳过前现场").catch(() => undefined);
        { const failMsg = `前置未满足： 药品口袋前置未就绪（inventory：${medPrep.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      }
      if (medPrep.reentered) {
        const crim2 = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        if (!crim2.ok) { const failMsg = `前置未满足： 签收离场重进后红名恢复失败（state：${crim2.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      }
      await prepareOpenSpot(page, { test, testInfo, reason: "ROW-242", runwayMeters: 3 });
      const gun = await gmEnsureWeapon(page, { weaponId: WEAPON_ID });
      grantedWeapon = gun.granted === true;
      const lock = await ensurePointerLock(page);
      const lockOk = lock?.ok === true || lock === true || Boolean(lock?.pointerLock);
      addStep(testInfo, "S0 前置", "passed", `${describeCombatState(await readCombatState(page))}；药品口袋=${medPrep.ok ? "就绪" : "未就绪"}`);
      await shot(page, testInfo, "00-env.png", "环境就绪");
      if (!lockOk) { const failMsg = "前置未满足： 指针锁未取得（input：焦点 / ensurePointerLock 失败）"; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      await runHitAndVignette(page, testInfo);
      await runMedHeal(page, testInfo);

      const executed = Object.values(summary.rows).filter((r) => r.status === "executed");
      if (!executed.length) {
        { const failMsg = `前置未满足： 三行均未执行（${Object.entries(summary.rows).map(([k, v]) => `${k}:${v.reason}`).join("；")}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); }
      }
      if (summary.rows["RN-1127-0237"]?.status === "executed") {
        const r = summary.rows["RN-1127-0237"];
        expect(r.hpBefore, "受击前 HP 应为满值或接近满值").toBeGreaterThan(0);
        expect(r.hpDrop, "非致命伤害后 HP 应下降").toBeGreaterThan(0);
        expect(r.hpAfter, "非致命后 HP 应仍大于 0").toBeGreaterThan(0);
      }
      if (summary.rows["RN-1127-0238"]?.status === "executed") {
        const r = summary.rows["RN-1127-0238"];
        expect(r.hurtOn, "受击后应出现 hurt vignette").toBe(true);
      }
      if (summary.rows["RN-1127-0239"]?.status === "executed") {
        const r = summary.rows["RN-1127-0239"];
        expect(r.hpRise, "药品后 HP 应回升").toBeGreaterThan(0);
        expect(r.medDelta, "药品应消耗 1").toBe(-1);
        expect(r.shotDuringHeal, "用药期间开火不应推进 lastShotT").toBe(false);
      }
      const unmetRows = Object.values(summary.rows).filter((r) => r.status !== "executed").map((r) => r.reason);
      expect(unmetRows, "三行业务均应执行（不允许行跳过冒充通过）").toEqual([]);
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      addStep(testInfo, "证据截图完整性", badShots.length ? "failed" : "passed", `共 ${shots.length} 张`);
      expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    } finally {
      await cleanupMedProvision(page).catch(() => undefined);
      await gmHeal(page).catch(() => undefined);
      if (grantedWeapon) await gmRemoveWeapon(page, WEAPON_ID).catch(() => undefined);
      await restoreBagItems(page, ammoBaseline ?? {}).catch(() => undefined);
      if (identityBefore) await restoreIdentity(page, identityBefore).catch(() => undefined);
      await shot(page, testInfo, "z-cleanup.png", "收尾").catch(() => undefined);
      saveResult(testInfo);
    }
  });
});

async function runHitAndVignette(page, testInfo) {
  const idA = "RN-1127-0237";
  const idB = "RN-1127-0238";
  let st = await readCombatState(page);
  if ((st.player?.hp ?? 0) < (st.player?.maxHp ?? 100)) {
    await gmHeal(page);
    await waitForCombatState(page, (s) => s.ok && s.player?.hp >= (s.player?.maxHp ?? 0) - 0.5, { timeoutMs: 8_000 });
    st = await readCombatState(page);
  }
  const hpBefore = st.player?.hp;
  await shot(page, testInfo, "237-before.png", "受击前");
  const amount = damageAmountFor(st);
  const dmg = await gmSelfDamage(page, { amount });
  summary.gm.push({ action: `selfDamage(${amount})`, ok: dmg?.ok !== false });
  const dropped = await waitHpChanged(page, hpBefore, { dir: "down", timeoutMs: 6_000 });
  const after = dropped.last ?? await readCombatState(page);
  await shot(page, testInfo, "237-after.png", "受击后");
  const hpAfter = after.player?.hp;
  const hpDrop = (hpBefore != null && hpAfter != null) ? hpBefore - hpAfter : 0;
  const hurtOn = hurtVisible(after);
  await shot(page, testInfo, "238-hurt.png", "受击反馈");
  if (!(hpDrop > 0) || !(hpAfter > 0)) {
    rowFailed(testInfo, idA, "state", `自伤未扣血或已致死（identity 已红名 hp ${hpBefore}→${hpAfter}）`);
    rowFailed(testInfo, idB, "state", "无受击可观察（identity 伤害未结算）");
    return;
  }
  summary.rows[idA] = { status: "executed", hpBefore, hpAfter, hpDrop, maxHp: st.player?.maxHp };
  addStep(testInfo, idA, "passed", `hp ${hpBefore}→${hpAfter}`);
  if (!hurtOn) {
    rowFailed(testInfo, idB, "state", "hurt vignette 未出现（identity 已扣血但 HUD 未亮）");
    return;
  }
  summary.rows[idB] = { status: "executed", hurtOn };
  addStep(testInfo, idB, "passed", "hurt vignette 可见");
}

async function runMedHeal(page, testInfo) {
  const id = "RN-1127-0239";
  let st = await readCombatState(page);
  if ((st.player?.hp ?? 0) >= (st.player?.maxHp ?? 100)) {
    await gmSelfDamage(page, { amount: damageAmountFor(st) });
    await waitHpChanged(page, st.player?.hp, { dir: "down" });
    st = await readCombatState(page);
  }
  if (!(st.player?.hp > 0) || st.player.hp >= st.player.maxHp) {
    return rowFailed(testInfo, id, "state", `HP 不适合用药（identity hp=${st.player?.hp}/${st.player?.maxHp}）`);
  }
  const medReady = await ensureMedInPocket(page);
  if (!medReady.ok) return rowFailed(testInfo, id, "inventory", `药品口袋前置未就绪（${medReady.reason ?? "unknown"}）`);
  const bagReady = await waitForCombatState(page, (s) => s.ok && countItem(s, MED_ID) >= 1, { timeoutMs: 8_000, label: "med-bag" });
  if (!bagReady.ok) return rowFailed(testInfo, id, "inventory", `药品未落袋（背包 ${MED_ID}）`);
  const medBefore = countItem(bagReady.last, MED_ID);
  const hp0 = bagReady.last.player?.hp;
  const shot0 = bagReady.last.player?.lastShotT;
  await shot(page, testInfo, "239-before.png", "用药前");
  let used = false;
  for (const q of ["quick1", "quick2", "quick3", "quick4"]) {
    await act(page, async () => { await pressActionKey(page, q); },
      { testInfo, reason: `242-med-${q}`, aliveProbe: false, allowPromptMenu: true });
    const mid = await waitForCombatState(page, (s) => s.ok && (s.action?.kind === "heal" || s.player?.hp > hp0 || countItem(s, MED_ID) < medBefore), {
      timeoutMs: 2_000, label: "med-use",
    });
    if (mid.ok) { used = true; break; }
  }
  if (!used) return rowFailed(testInfo, id, "input", "口袋快捷键 3–6 未触发用药（焦点/菜单）");
  await act(page, async () => { await fireOnce(page, { holdMs: 60, settleMs: 80 }); },
    { testInfo, reason: "242-fire-during-heal", aliveProbe: false, allowPromptMenu: true });
  const rose = await waitHpChanged(page, hp0, { dir: "up", timeoutMs: 12_000 });
  const after = rose.last ?? await readCombatState(page);
  await shot(page, testInfo, "239-after.png", "用药后");
  const medAfter = countItem(after, MED_ID);
  const hpRise = (after.player?.hp != null && hp0 != null) ? after.player.hp - hp0 : 0;
  const shotDuringHeal = Number(after.player?.lastShotT) !== Number(shot0);
  if (!(hpRise > 0)) return rowFailed(testInfo, id, "state", `药品未回血（identity hp ${hp0}→${after.player?.hp}）`);
  if (medAfter !== medBefore - 1) return rowFailed(testInfo, id, "inventory", `药品未消耗 1（背包 ${medBefore}→${medAfter}）`);
  summary.rows[id] = { status: "executed", hpRise, medDelta: medAfter - medBefore, shotDuringHeal, hpAfter: after.player?.hp };
  addStep(testInfo, id, "passed", `hp+${hpRise} med ${medBefore}→${medAfter} shotDuring=${shotDuringHeal}`);
}
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
