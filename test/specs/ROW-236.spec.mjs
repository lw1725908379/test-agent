/**
 * ROW-236 RN-1127-0220~0222｜USP Mk1显示名与弹匣备弹正确 / 四把枪依次切换均可装备 / MAC-10 Mk1显示名与弹药正确
 * 一句话目的：一次前置内建立「红名劫匪已取得四把重点枪并备有弹药」的 CSV 前提，真实按键核对产品权威武器状态
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test / 一次前置：四把枪共用装备槽，切枪顺序敏感，拆开会重复 GM 发枪
 *   - 每行独立 前置未满足：某行不满足只 skip 该行，不中断后续行
 *   - 等待产品状态（weapons/active/ammo）；硬断言只读权威字段；HUD 名称文案只 info
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：
 *     initTestEnv(roam, force, ensureOnFoot) → ensureScene(roam) → 记录 identityBefore / 战斗状态 / registryKey 预算读活；
 *     GM setup（授权理由：0220 前提「红名劫匪已取得 USP Mk1 并备有弹药」、0221「已取得四把重点枪」、
 *     0222「已取得 MAC-10 Mk1」；仅建立前置，不制造断言值）：gm.equipWeapon(dp9_mk1) 写主手并走产品 putOnMask 建红名 →
 *     gm.giveItemsWithClaim(mc10_mk1, kl545_mk1, harris500_mk1, 各 1) → 身份 criminal fallback → 轮询收敛。
 *     toggleWeapon 收枪（active=-1），使后续按 1 / 按 2 是真实掏枪而非再次收枪（controls.ts:301-325）。
 *     证据：ROW-236-00-env.png；结果：四把枪在袋/主手、红名持枪、账号状态变化已记录待 Z 归一。
 *   
 *   A1 RN-1127-0220「USP Mk1 显示名与弹匣备弹正确」
 *     前置：S0 收敛、active=-1、weapon1 键可解析；不满足 → 前置未满足(input/state) 跳过该行并记首因。
 *     动作：act(pressActionKey(weapon1), aliveProbe:false) → waitForCombatState 等 active===0（8 秒）→ readG1WeaponView。
 *     断言：① 主手 = dp9_mk1（weapon.active）② 弹匣 = 产品字典 mag（weapon.ammo）③ HUD 弹匣文本 = 产品字典 mag 字符串（hud.mag）
 *           ④ HUD 备弹文本 = 背包手枪弹药件数（hud.res，可见性硬判据）；名称文案「USP Mk1」只作 info。
 *     证据：ROW-236-220-before.png、ROW-236-220-after.png。
 *     结果：主手切到 USP Mk1，弹匣=产品字典 mag 发、HUD 备弹与取得时一致。
 *   
 *   A2 RN-1127-0221「四把枪依次切换均可装备」
 *     前置：S0 收敛、weapons[0]=dp9_mk1、其余三把在背包；不满足 → 前置未满足(state/inventory) 跳过该行。
 *     动作：依次对每把枪执行：当前把装入主/副槽（dp9_mk1 已在主手；mc10/kl545/harris 用 player.moveEquipment 换入 secondary）
 *           → 真实按 1 / 按 2 → waitForCombatState 等 active 落槽 → readG1WeaponView。
 *     断言：① 四把枪各自主手 = 目标武器（weapon.active）② 弹匣 = 对应字典 mag（weapon.ammo）③ HUD 弹匣文本一致（hud.mag）。
 *     证据：ROW-236-221-dp9.png、ROW-236-221-mc10.png、ROW-236-221-kl545.png、ROW-236-221-harris.png。
 *     结果：四把枪均能真实切出并显示对应弹匣数。
 *   
 *   A3 RN-1127-0222「MAC-10 Mk1 显示名与弹药正确」
 *     前置：A2 后 mc10_mk1 已回到背包（换装备路径不丢枪）；不满足 → 前置未满足(state/inventory) 跳过该行。
 *     动作：player.moveEquipment(mc10_mk1 → secondary) → 按 2 → waitForCombatState 等 active===1 → readG1WeaponView。
 *     断言：① 主手 = mc10_mk1（weapon.active）② 弹匣 = 产品字典 mag（weapon.ammo）③ HUD 弹匣文本 = 产品字典 mag 字符串（hud.mag）；
 *           名称文案「MAC-10 Mk1」只作 info。
 *     证据：ROW-236-222-mc10.png。
 *     结果：主手切到 MAC-10 Mk1，弹匣=产品字典 mag 发。
 *   
 *   收尾 Z：
 *     finally cleanupG1WeaponCase：gmRemoveItem(四把枪, includeEquip) → closeLootIfOpen → restoreIdentity(identityBefore) → 回读；
 *     不回收账号原有备弹，限制写入 cleanup.limitations；截图 ROW-236-cleanup.png；result.json 落盘并挂 summary 附件。
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：initTestEnv(roam) 失败或 ensureScene 当前 locId 不为 roam（场景/坏页/loading 未清）
 *   - state：GM 装备或红名 identity 前置未收敛（weapons[0] 未落到 dp9_mk1、identity 非 criminal/masked）
 *   - inventory：其余三把枪 GM 发放未落袋或换装备找不到背包物品格（背包空格不足）
 *   - input：运行时 keymap 缺 weapon1/weapon2/toggleWeapon、overlay/焦点门禁、收枪未落 active=-1
 *
 * 资源预算：GM 四把枪 finally gmRemoveItem(includeEquip)；不回收账号原有备弹。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   ROW-236-00-env.png、ROW-236-220-before.png、ROW-236-220-after.png、ROW-236-221-dp9.png、ROW-236-221-mc10.png、ROW-236-221-kl545.png、ROW-236-221-harris.png、ROW-236-222-mc10.png、ROW-236-cleanup.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：3–8 分钟（含 GM setup / 签收往返时取上限）。
 */


import { test, expect } from "../fixtures.mjs";
import { resolveWeaponDef, waitForCombatState } from "../flows/combat.mjs";
import { readMaskState } from "../flows/mask.mjs";
import { gmGiveItemWithClaim, gmRemoveItem, gmEquipWeapon, gmIdentity } from "../flows/gm.mjs";
import {
  G1_01_WEAPONS, addG1Step, saveG1Result, shotG1Evidence,
  initG1WeaponCase as initG1WeaponCaseRaw, setupG1WeaponPrecondition, holsterG1Weapon, switchToWeaponSlot,
  equipWeaponToSlot, readG1WeaponView, cleanupG1WeaponCase,
} from "../flows/g1-dev-g1-01.mjs";

// [全 skip 零容忍] 环境初始化失败时重试一次（隔离 context/产品入口重建），仍失败由调用点按硬失败抛出。
const retryOnceSetup = async (fn, label) => {
  let r = await fn().catch((e) => ({ ok: false, reason: `${label}: ${String(e?.message ?? e)}` }));
  if (!r?.ok) {
    if (r?.context && typeof r.context.close === "function") await r.context.close().catch(() => undefined);
    r = await fn().catch((e) => ({ ok: false, reason: `${label}-retry: ${String(e?.message ?? e)}` }));
  }
  return r;
};
const initG1WeaponCase = (page, opts = {}) => retryOnceSetup(() => initG1WeaponCaseRaw(page, opts), "initG1WeaponCase");

const ROW_ID = "ROW-236";

/** 逐把 GM 提供武器（缺多少补 1 把；pending_inbox 签收后复核红名并恢复主手 dp9），用后由 destroyWeapon 立即销毁。 */
async function provisionWeapon(page, result, weaponId) {
  const give = await gmGiveItemWithClaim(page, weaponId, 1, { timeoutMs: 100_000 })
    .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  result.gmProvision = result.gmProvision ?? [];
  result.gmProvision.push({ weaponId, action: `gm.giveItemWithClaim(${weaponId},1)`, ok: give?.ok === true, phase: give?.phase ?? null, reason: give?.reason ?? null });
  if (!give?.ok) return { ok: false, reason: `give:${give?.reason ?? give?.phase ?? "failed"}`, give };
  const mask = await readMaskState(page).catch(() => null);
  if (mask?.identity !== "criminal" || mask?.masked !== true) {
    const sw = await gmIdentity(page, "criminal").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    result.gmProvision.push({ weaponId, action: "gm.identity(criminal)（签收后恢复红名）", ok: sw?.ok === true });
    const st = await waitForCombatState(page, (s) => s.ok && s.player.identity === "criminal", {
      timeoutMs: 8_000, pollMs: 200, label: "weapon-give-criminal",
    });
    if (!st.ok) return { ok: false, reason: "identity-lost-after-claim" };
  }
  const eq = await gmEquipWeapon(page, G1_01_WEAPONS[0]).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  result.gmProvision.push({ weaponId, action: "gm.equipWeapon(dp9_mk1)（恢复主手）", ok: eq?.ok === true });
  const pr = await waitForCombatState(page, (s) => s.ok && s.weapons?.[0]?.id === G1_01_WEAPONS[0], {
    timeoutMs: 12_000, pollMs: 200, label: "primary-restore",
  });
  if (!pr.ok) return { ok: false, reason: "primary-restore-failed" };
  return { ok: true, give };
}

async function destroyWeapon(page, result, weaponId) {
  const rm = await gmRemoveItem(page, { itemId: weaponId, count: 1, includeEquip: true })
    .catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  result.gmCleanup = result.gmCleanup ?? [];
  result.gmCleanup.push({ action: `gm.removeItem(${weaponId},1,includeEquip)`, ok: rm?.ok === true, error: rm?.error ?? null });
  return rm;
}
const SHOTS = [
  "ROW-236-00-env.png",
  "ROW-236-220-before.png", "ROW-236-220-after.png",
  "ROW-236-221-dp9.png", "ROW-236-221-mc10.png", "ROW-236-221-kl545.png", "ROW-236-221-harris.png",
  "ROW-236-222-mc10.png",
  "ROW-236-cleanup.png",
];

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-236｜四把重点枪与射击操作", () => {
  test("RN-1127-0220~0222｜USP Mk1显示名与弹匣备弹正确 / 四把枪依次切换均可装备 / MAC-10 Mk1显示名与弹药正确", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    const result = {
      caseId: ROW_ID,
      name: "RN-1127-0220~0222｜USP Mk1显示名与弹匣备弹正确 / 四把枪依次切换均可装备 / MAC-10 Mk1显示名与弹药正确",
      module: "战斗与警务",
      caseIds: ["RN-1127-0220", "RN-1127-0221", "RN-1127-0222"],
      steps: [], shots: [], rows: {}, setup: null, budget: null, cleanup: null, notes: [],
    };
    saveG1Result(testInfo, result);
    let identityBefore = null;
    const rowFailed = (row, reason) => {
      result.rows[row] = { status: "failed", reason };
      addG1Step(testInfo, result, `${row} 未执行`, "failed(前置未满足)", { reason });
    };
    const failNow = async (reason) => {
      await shotG1Evidence(page, testInfo, result, SHOTS[0], { label: "跳过前现场", required: false });
      addG1Step(testInfo, result, "整链跳过", "failed", reason);
      { const failMsg = reason; addG1Step(testInfo, result, "前置构造失败（零 skip）", "failed", { reason: failMsg }); throw new Error(failMsg); }
    };
    try {
      const init = await initG1WeaponCase(page, { test, testInfo });
      result.budget = init.budget ?? null;
      await shotG1Evidence(page, testInfo, result, SHOTS[0], { label: "进场现场", required: false });
      if (!init.ok) await failNow(`前置未满足： 整链前置失败（${init.reason}）`);
      identityBefore = init.identityBefore;
      result.baseline = { identityBefore, maskedBefore: init.maskedBefore, state: init.state };

      const setup = await setupG1WeaponPrecondition(page, { identityBefore });
      result.setup = {
        ok: setup.ok, reason: setup.reason ?? null, gmSetup: setup.gmSetup ?? [],
        givePhase: setup.give?.phase ?? null, defs: setup.defs ?? null,
      };
      if (!setup.ok) await failNow(`前置未满足： 武器/身份前置未收敛（${setup.reason ?? "unknown"}；GM 记录=${JSON.stringify(setup.gmSetup ?? [])}）`);
      await shotG1Evidence(page, testInfo, result, SHOTS[0], { label: "前置与四把重点枪" });
      addG1Step(testInfo, result, "S0 前置与四把重点枪发放", "ready", {
        红名身份: setup.state.player.identity, 主手: setup.state.weapons[0]?.id ?? null,
        主手弹匣: setup.state.weapons[0]?.ammo ?? null, 资源预算: init.budget,
      });

      const holstered = await holsterG1Weapon(page, { testInfo });
      addG1Step(testInfo, result, "S0 收枪以便真实按 1 / 按 2", holstered.ok ? "holstered" : "holster-failed", {
        收枪结果: holstered.ok, 返回键: holstered.key?.key ?? null, 原因: holstered.reason,
      });
      if (!holstered.ok) await failNow("前置未满足： 输入门禁无法收枪（keymap/overlay/焦点），按 1 会变成再次收枪");

      // A1 RN-1127-0220：按 1 切到 USP Mk1。
      await shotG1Evidence(page, testInfo, result, SHOTS[1]);
      const sw0 = await switchToWeaponSlot(page, 0, { testInfo });
      const usp = await readG1WeaponView(page);
      await shotG1Evidence(page, testInfo, result, SHOTS[2]);
      addG1Step(testInfo, result, "A1 按 1 切换 USP Mk1 并核对显示名与弹匣备弹", sw0.ok && usp.ok ? "observed" : "input-gate", {
        目标槽: 0, 按键: sw0.key?.key ?? null, 主手: usp.id ?? null,
        产品字典名: usp.def?.name ?? null, 弹匣发数: usp.weapon?.ammo ?? null,
        快捷栏可见: usp.hud?.present ?? false, 快捷栏名称: usp.hud?.selectedName ?? null,
        快捷栏弹匣: usp.hud?.selectedMag ?? null, 快捷栏备弹: usp.hud?.selectedReserve ?? null,
        背包备弹: usp.bagReserve ?? null, 状态摘要: usp.summary ?? null,
      });
      if (sw0.ok && usp.ok) {
        result.rows["RN-1127-0220"] = {
          status: "executed", activeWeapon: usp.id, ammo: usp.weapon?.ammo ?? null,
          dictName: usp.def?.name ?? null, hudPresent: usp.hud?.present === true,
          hudName: usp.hud?.selectedName ?? null,
          hudMag: usp.hud?.selectedMag ?? null, hudReserve: usp.hud?.selectedReserve ?? null,
          bagReserve: usp.bagReserve ?? null,
        };
      } else rowFailed("RN-1127-0220", `input/state 切枪或状态读取未就绪（via=${sw0.key?.key ?? "unknown"} reason=${sw0.reason ?? usp.reason ?? "unknown"}）`);
      testInfo.annotations.push({ type: "text-check", description: `A1 HUD 名称（info）: 字典=${usp.def?.name ?? "无"} 实际=${usp.hud?.selectedName ?? "无"}` });

      // A2 RN-1127-0221：四把枪依次切换（默认背包无法同存 3 把大枪，改为逐把 GM 提供 → 装入副手 → 按 2 切换 → 立即销毁 GM 武器）。
      const seq = [];
      if (usp.ok && usp.id === G1_01_WEAPONS[0]) {
        await shotG1Evidence(page, testInfo, result, SHOTS[3]);
        const first = await readG1WeaponView(page);
        seq.push({ id: first.id, ammo: first.weapon?.ammo ?? null, hudPresent: first.hud?.present === true, hudMag: first.hud?.selectedMag ?? null, defName: first.def?.name ?? null, hudName: first.hud?.selectedName ?? null });
        for (let i = 1; i < G1_01_WEAPONS.length; i += 1) {
          const id = G1_01_WEAPONS[i];
          const provision = await provisionWeapon(page, result, id);
          let moved = { ok: false, reason: provision.reason ?? null };
          let sw = { ok: false, reason: provision.reason ?? null, key: null };
          let view = await readG1WeaponView(page);
          if (provision.ok) {
            moved = await equipWeaponToSlot(page, id, "secondary", { testInfo });
            if (moved.ok) {
              sw = await switchToWeaponSlot(page, 1, { testInfo });
              view = await readG1WeaponView(page);
            }
          }
          await shotG1Evidence(page, testInfo, result, SHOTS[3 + i]);
          seq.push({ id: view.id, ammo: view.weapon?.ammo ?? null, hudPresent: view.hud?.present === true, hudMag: view.hud?.selectedMag ?? null, defName: view.def?.name ?? null, hudName: view.hud?.selectedName ?? null, moveOk: moved.ok, switchOk: sw.ok, reason: sw.reason ?? moved.reason ?? null });
          addG1Step(testInfo, result, `A2 切换第 ${i + 1} 把 ${id}`, provision.ok && view.ok ? "observed" : "input-gate", {
            发放: provision.ok, 换装备: moved.ok, 按键: sw.key?.key ?? null, 主手: view.id ?? null,
            弹匣发数: view.weapon?.ammo ?? null, 快捷栏弹匣: view.hud?.selectedMag ?? null,
            原因: provision.reason ?? sw.reason ?? moved.reason ?? null,
          });
          const rm = await destroyWeapon(page, result, id);
          testInfo.annotations.push({ type: "text-check", description: `item-cleanup: GM 武器 ${id} 用后销毁 ok=${rm?.ok === true} error=${rm?.error ?? "无"}` });
        }
        const allOk = seq.length === G1_01_WEAPONS.length && seq.every((s, i) => s.id === G1_01_WEAPONS[i] && s.ammo !== null);
        if (allOk) {
          result.rows["RN-1127-0221"] = { status: "executed", weapons: seq };
        } else rowFailed("RN-1127-0221", `state/inventory 四把枪切换未全收敛（seq=${JSON.stringify(seq.map((s) => s.id ?? null))}）`);
      } else {
        rowFailed("RN-1127-0221", `state/inventory 四把枪前置未满足（主手=${usp.id ?? "无"}）`);
      }

      // A3 RN-1127-0222：MAC-10 Mk1 显示名与弹药正确（逐把 GM 提供，用后销毁）。
      const macGive = seq.some((s) => s.id === "mc10_mk1") ? await provisionWeapon(page, result, "mc10_mk1") : { ok: false, reason: "mc10-not-observed" };
      const mcMoved = macGive.ok ? await equipWeaponToSlot(page, "mc10_mk1", "secondary", { testInfo }) : { ok: false, reason: macGive.reason ?? "mc10-not-in-bag", moved: null };
      const swMc = mcMoved.ok ? await switchToWeaponSlot(page, 1, { testInfo }) : { ok: false, reason: mcMoved.reason ?? "equip-failed", key: null };
      const mac = await readG1WeaponView(page);
      await shotG1Evidence(page, testInfo, result, SHOTS[7]);
      addG1Step(testInfo, result, "A3 切换 MAC-10 Mk1 并核对显示名与弹药", swMc.ok && mac.ok ? "observed" : "input-gate", {
        发放: macGive.ok, 换装备: mcMoved.ok, 按键: swMc.key?.key ?? null, 主手: mac.id ?? null,
        产品字典名: mac.def?.name ?? null, 弹匣发数: mac.weapon?.ammo ?? null,
        快捷栏弹匣: mac.hud?.selectedMag ?? null, 快捷栏名称: mac.hud?.selectedName ?? null,
        原因: swMc.reason ?? mcMoved.reason ?? macGive.reason ?? null,
      });
      if (swMc.ok && mac.ok && mac.id === "mc10_mk1") {
        result.rows["RN-1127-0222"] = {
          status: "executed", activeWeapon: mac.id, ammo: mac.weapon?.ammo ?? null,
          dictName: mac.def?.name ?? null, hudPresent: mac.hud?.present === true,
          hudName: mac.hud?.selectedName ?? null, hudMag: mac.hud?.selectedMag ?? null,
        };
      } else rowFailed("RN-1127-0222", `state/inventory MAC-10 切换未就绪（reason=${swMc.reason ?? mcMoved.reason ?? macGive.reason ?? "unknown"}）`);
      if (macGive.ok) {
        const rm = await destroyWeapon(page, result, "mc10_mk1");
        testInfo.annotations.push({ type: "text-check", description: `item-cleanup: GM 武器 mc10_mk1 用后销毁 ok=${rm?.ok === true} error=${rm?.error ?? "无"}` });
      }
      testInfo.annotations.push({ type: "text-check", description: `A3 HUD 名称（info）: 字典=${mac.def?.name ?? "无"} 实际=${mac.hud?.selectedName ?? "无"}` });
    } finally {
      result.cleanup = await cleanupG1WeaponCase(page, { identityBefore });
      addG1Step(testInfo, result, "Z 清理 GM 武器并恢复身份", result.cleanup?.state?.ok ? "normalized" : "cleanup-observed", result.cleanup);
      await shotG1Evidence(page, testInfo, result, SHOTS[8]).catch((e) => { result.cleanupShotError = String(e?.message ?? e); });
      result.finishedAt = new Date().toISOString();
      saveG1Result(testInfo, result);
      try { await testInfo.attach(`${ROW_ID}-summary`, { body: JSON.stringify(result, null, 2), contentType: "application/json" }); } catch { /* ignore */ }
    }

    // Z 截图完整性：skip 路径至少进场现场；执行路径全清单 >1KB。
    const executedAny = Object.values(result.rows).some((r) => r.status === "executed");
    const needShots = executedAny ? SHOTS : [SHOTS[0]];
    const bad = needShots.filter((name) => !result.shots.some((s) => s.name === name && (s.bytes ?? s.size) > 1_000));
    expect(bad, `证据截图完整性（缺失或小于 1KB：${bad.join("、") || "无"}）`).toEqual([]);

    // 统一硬断言（只读产品权威状态；HUD 快捷栏可见性硬判，名称文案只 info）。
    const row220 = result.rows["RN-1127-0220"];
    const row221 = result.rows["RN-1127-0221"];
    const row222 = result.rows["RN-1127-0222"];
    if (row220?.status === "executed") {
      expect(row220.activeWeapon, "按 1 后主手应为 USP Mk1（dp9_mk1）").toBe("dp9_mk1");
      expect(row220.ammo, "USP Mk1 弹匣应为产品字典 mag").toBe(resolveWeaponDef("dp9_mk1")?.mag);
      expect(row220.hudPresent, "切到 USP Mk1 后快捷栏应可见").toBe(true);
      expect(row220.hudMag, "HUD 快捷栏应显示 USP Mk1 的产品字典弹匣数").toBe(String(resolveWeaponDef("dp9_mk1")?.mag));
      expect(row220.hudReserve, "HUD 备弹应等于背包手枪弹药件数（before=bagReserve）").toBe(String(row220.bagReserve));
    }
    if (row221?.status === "executed" && Array.isArray(row221.weapons)) {
      const guns = row221.weapons;
      const mags = G1_01_WEAPONS.map((id) => resolveWeaponDef(id)?.mag);
      G1_01_WEAPONS.forEach((id, i) => {
        expect(guns[i]?.id, `第 ${i + 1} 把枪应为 ${id}`).toBe(id);
        expect(guns[i]?.ammo, `${id} 弹匣应为产品字典 mag`).toBe(mags[i]);
        expect(guns[i]?.hudPresent, `${id} 切换后快捷栏应可见`).toBe(true);
        expect(guns[i]?.hudMag, `${id} HUD 快捷栏弹匣应为产品字典 mag`).toBe(String(mags[i]));
      });
    }
    if (row222?.status === "executed") {
      expect(row222.activeWeapon, "按 2 后主手应为 MAC-10 Mk1（mc10_mk1）").toBe("mc10_mk1");
      expect(row222.ammo, "MAC-10 Mk1 弹匣应为产品字典 mag").toBe(resolveWeaponDef("mc10_mk1")?.mag);
      expect(row222.hudPresent, "切到 MAC-10 Mk1 后快捷栏应可见").toBe(true);
      expect(row222.hudMag, "HUD 快捷栏应显示 MAC-10 Mk1 的产品字典弹匣数").toBe(String(resolveWeaponDef("mc10_mk1")?.mag));
    }
    if (Object.values(result.rows).length === 3 && Object.values(result.rows).every((r) => r.status === "failed")) {
      { const failMsg = "前置未满足： 三行前置全部不满足，整链未执行（skipped 不算 passed）"; addG1Step(testInfo, result, "前置构造失败（零 skip）", "failed", { reason: failMsg }); }
    }
    const unmetRows = Object.values(result.rows).filter((r) => r.status !== "executed").map((r) => r.reason);
    expect(unmetRows, "全部子用例行均应执行（不允许行跳过冒充通过）").toEqual([]);
    addG1Step(testInfo, result, "Z 统一断言完成", "asserted", {
      已执行行: Object.entries(result.rows).filter(([, r]) => r.status === "executed").map(([k]) => k),
      跳过行: Object.entries(result.rows).filter(([, r]) => r.status === "failed").map(([k, r]) => `${k}:${r.reason}`),
    });
  });
});
