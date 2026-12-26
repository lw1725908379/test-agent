/**
 * b04-dev-b04-03（ROW-218）专属 flow：合法收入生成（真实击杀）、下班背包恢复校验、普通游客/执勤中领薪编排。
 *
 * 产品依据（D:/codes/redname @ e33eb722bb，只读）：
 * - 合法收入：core/systems/police/index.ts:2988-3026（copKilled → recordPoliceKill → pay(g,"kill", killReward) -> shift.earnings）；
 *   data/police.ts POLICE_REWARD.kill=1500+gear*5%；police/shift.ts:120-145 pay 记入 shift.earnings；结束执勤 restore 经 settlePoliceSalary 折进 chest。
 * - 刷敌：core/systems/tools.ts:999-1075 tools.botSpawn（camper 在 city 为 criminal 阵营，setupCriminal 创建 CriminalBrain+AgentTree，不配车）；
 *   gm-extra.mjs#gmAiControl freeze（tools.aiFreeze 置 tree.frozen）；g1-dev-g1-03#alignShotLane（避开安全区/清晰枪线 TP）；
 *   g1-dev-g1-02#readG1Targets/switchToWeaponSlot/fireG1StandingOnce（真实指针锁+站定开火）。
 * - 下班恢复：police/index.ts:312-350 restore（g.p.equip=ownEquip、mask=null、g.p.inv=ownInv、retireBasicMasks、setIdentity civilian）；
 * - 背包受限/领薪：core/systems/playerBagAccess.ts:36-56；ui/panels/inventory.ts:682-693；police/index.ts:420-520 claimSalary/registerBox("policeSalary")
 *   （bankTransact police_salary，bankOpen 入存款否则现金，toast 已领取执勤奖励）；deskOptions salary blocked：onDuty→CIVILIAN_ONLY_TEXT，civilian 且无待领→NO_SALARY_TEXT。
 */
import { pollUntil } from "./poll.mjs";
import { guardMapGate, act } from "./guard.mjs";
import { findOpenSpot } from "./open-spot.mjs";
import { tpToPoint } from "./start.mjs";
import { gmSpawnBots, gmClearBots } from "./gm.mjs";
import { gmAiControl } from "./gm-extra.mjs";
import { withGodGuard } from "./god-guard.mjs";
import { alignShotLane } from "./g1-dev-g1-03.mjs";
import { readG1Targets, switchToWeaponSlot, fireG1StandingOnce } from "./g1-dev-g1-02.mjs";
import { preparePoliceDeskMenu } from "./b02-dev-b02-11.mjs";
import {
  readPoliceState, waitPoliceState, readDeskMenu, actDeskOption, joinPoliceViaDesk,
  openEndDutyViaDesk, clickDutyButton, waitOffDuty, readSalaryBox, openSalaryBoxViaDesk,
  clickSalaryTakeAll, claimSalaryViaDesk, openBagByTab, closePanel, readBagPanel,
  privateBaselineOf, comparePrivateBaseline,
} from "./b04-dev-b04-01.mjs";

/** 开阔点归一（不写死坐标，GM TP setup；失败返回 ok:false 不抛）。 */
export async function prepareOpenCitySpot(page, { reason = "b04-income" } = {}) {
  try {
    await guardMapGate(page, { reason });
  } catch (err) {
    return { ok: false, reason: `map-gate:${String(err?.message ?? err).slice(0, 120)}` };
  }
  const excluded = [];
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const found = await findOpenSpot(page, { minClearance: 6, floorClearance: 5, exclude: excluded }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    if (!found?.ok) return { ok: false, reason: `no-open-spot:${found?.reason ?? "unknown"}`, tried: found?.tried ?? null };
    const tp = await tpToPoint(page, found.point, { tolX: 2, tolZ: 2.5, tolY: 1.2 });
    if (tp.ok) return { ok: true, point: found.point, tp, via: found.source ?? null };
    excluded.push({ x: found.point.x, z: found.point.z, r: 8 });
  }
  return { ok: false, reason: "open-spot-tp-failed", excluded };
}

/**
 * 在执勤状态下真实击杀 1 个 GM 刷出的 camper（criminal 阵营）获取本班合法收入（kill reward）。
 * 内置 withGodGuard（非 HP 校验，防刷敌误杀；finally 按基线恢复）；清理 gmClearBots。
 * 不使用 GM 直接写 shift.earnings；仅验收真实开火/命中/服务端结算。
 */
export async function earnShiftIncomeByKill(page, { testInfo = null, reason = "b04-income", maxShots = 8, wantEarnings = true } = {}) {
  const trace = { shots: [], errors: [] };
  const before = await readPoliceState(page);
  if (!before.ok) return { ok: false, stage: "state", reason: before.reason, trace };
  if (before.identity !== "police" || !before.police?.shift) return { ok: false, stage: "identity", reason: `not-on-duty:${before.identity}`, before, trace };
  const spot = await prepareOpenCitySpot(page, { reason });
  trace.spot = spot;
  if (!spot.ok) return { ok: false, stage: "open-spot", reason: spot.reason, before, trace };

  const inner = async (guard) => {
    trace.godGuard = guard ? { ok: guard.ok, before: guard.before, after: guard.after, action: guard.action, reason: guard.reason } : null;
    const pre = await readG1Targets(page).catch(() => null);
    const preIds = new Set((pre?.targets ?? []).map((t) => t.id));
    const spawn = await gmSpawnBots(page, "camper", 1).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    trace.spawn = spawn;
    if (!spawn?.ok) return { ok: false, stage: "spawn", reason: spawn?.error ?? "spawn-failed" };
    const waited = await pollUntil(() => readG1Targets(page), (s) => Boolean(s?.ok && (s.targets ?? []).some((t) => !preIds.has(t.id) && t.alive !== false)), {
      timeoutMs: 8_000, pollMs: 250, label: "b04-spawn-target",
    });
    const all = waited.last ?? (await readG1Targets(page));
    const fresh = (all?.targets ?? []).find((t) => !preIds.has(t.id)) ?? null;
    trace.target = fresh;
    if (!fresh?.id) {
      await gmClearBots(page).catch(() => undefined);
      return { ok: false, stage: "target", reason: "spawned-target-not-found" };
    }
    const frozen = await gmAiControl(page, { action: "freeze", id: fresh.id, on: true }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    trace.freeze = frozen;
    let lane = await alignShotLane(page, fresh.id, { distance: 3.4 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    if (!lane?.ok) lane = await alignShotLane(page, fresh.id, { distance: 2.6 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    trace.lane = lane;
    if (!lane?.ok) {
      await gmClearBots(page).catch(() => undefined);
      return { ok: false, stage: "lane", reason: lane?.reason ?? "no-clear-lane" };
    }
    const weapon = await switchToWeaponSlot(page, 0, { testInfo, reason }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    trace.weapon = { ok: weapon?.ok === true, action: weapon?.action ?? null, reason: weapon?.reason ?? null, active: weapon?.after?.active ?? null };
    if (!weapon?.ok) trace.errors.push("weapon-slot-not-ready");
    let earned = 0;
    let kills = 0;
    let dead = false;
    for (let i = 0; i < maxShots; i += 1) {
      const targets = await readG1Targets(page).catch(() => null);
      const cur = (targets?.targets ?? []).find((t) => t.id === fresh.id) ?? null;
      if (!cur || cur.hp != null && cur.hp <= 0) { dead = true; break; }
      const shot = await fireG1StandingOnce(page, { testInfo, target: { id: fresh.id }, reason: `${reason}-shot-${i + 1}` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      trace.shots.push({
        attempt: i + 1, ok: shot?.ok === true,
        ammoBefore: shot?.ammoBefore ?? null, ammoAfter: shot?.ammoAfter ?? null,
        shotTBefore: shot?.shotTBefore ?? null, shotTAfter: shot?.shotTAfter ?? null,
        damage: shot?.hit?.damage ?? null, damaged: shot?.hit?.damaged === true,
        reason: shot?.reason ?? shot?.input?.reason ?? null,
      });
      await page.waitForTimeout(220).catch(() => undefined);
      const st = await readPoliceState(page);
      earned = Number(st?.police?.shift?.earnings ?? 0) || 0;
      kills = Number(st?.police?.shift?.kills ?? 0) || 0;
      if (wantEarnings && earned > 0) break;
      const t2 = (await readG1Targets(page).catch(() => null))?.targets?.find((t) => t.id === fresh.id) ?? null;
      if (!t2 || t2.hp != null && t2.hp <= 0) { dead = true; break; }
    }
    // 等 earnings/kills 落库
    const earnWait = await pollUntil(async () => await readPoliceState(page), (s) => Boolean(s?.ok && (Number(s.police?.shift?.earnings ?? 0) > 0 || Number(s.police?.shift?.kills ?? 0) > 0)), {
      timeoutMs: wantEarnings ? 5_000 : 1_500, pollMs: 200, label: "b04-earnings-landed",
    });
    const afterKill = earnWait.last ?? (await readPoliceState(page));
    const cleared = await gmClearBots(page).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    trace.clearBots = cleared;
    const earnings = Number(afterKill?.police?.shift?.earnings ?? 0) || 0;
    const killCount = Number(afterKill?.police?.shift?.kills ?? 0) || 0;
    return {
      ok: wantEarnings ? earnings > 0 : Boolean(dead || killCount > 0 || earnings > 0),
      earnings, kills: killCount, dead, targetId: fresh.id, after: afterKill,
    };
  };
  const res = await withGodGuard(page, inner, { why: `${reason}/b04-03` });
  trace.guardRestore = res?.guardRestore ?? null;
  if (!res || typeof res !== "object") return { ok: false, stage: "exception", reason: "withGodGuard-returned-null", trace };
  return { ...res, trace, before };
}

/**
 * 确保存在非空薪资箱（供 0270/0268 setup）：已有 → already；
 * 否则 前台加入 patrol → 开阔点击杀 camper 得合法收入 → 回前台结束执勤 → 校验 chest>0。
 * 失败时清理执勤并返回 ok:false（调用方按 state skip，不伪造）。
 */
export async function createSalaryChestWithShift(page, { deskId, testInfo = null, reason = "b04-03", maxShots = 20, earnAttempts = 2 } = {}) {
  const trace = {};
  let st = await readPoliceState(page);
  if (!st.ok) return { ok: false, stage: "state", reason: st.reason, trace };
  if (Number(st.police?.salaryValue ?? 0) > 0) return { ok: true, already: true, salaryValue: st.police.salaryValue, chest: st.police.chest, trace };
  if (st.identity !== "civilian") return { ok: false, stage: "identity", reason: `not-civilian:${st.identity}`, trace };
  const join = await joinPoliceViaDesk(page, { deskId, preset: "patrol" });
  trace.join = { ok: join.ok, reason: join.reason ?? null };
  if (!join.ok) return { ok: false, stage: "join", reason: join.reason ?? "join-failed", trace };
  // 主城 camper 按当期巡警档配甲（ai/index.ts:230-241），dp9_mk1 单发 14 伤害（items-weapons.json），
  // 8 发常不足以击杀；按产品状态多打几发/换一个靶重来，仍只用真实开火与服务端结算。
  const earnAttemptsTrace = [];
  let earn = null;
  for (let attempt = 0; attempt < Math.max(1, earnAttempts); attempt += 1) {
    earn = await earnShiftIncomeByKill(page, {
      testInfo, maxShots, reason: `${reason}-earn${attempt ? `-retry${attempt}` : ""}`,
    });
    earnAttemptsTrace.push({ ok: earn.ok === true, stage: earn.stage ?? null, reason: earn.reason ?? null, earnings: earn.earnings ?? null, kills: earn.kills ?? null, dead: earn.dead === true, shots: earn.trace?.shots?.length ?? 0 });
    if (earn.ok) break;
  }
  trace.earn = { ok: earn.ok, reason: earn.reason ?? null, earnings: earn.earnings ?? null, kills: earn.kills ?? null, dead: earn.dead === true, shots: earn.trace?.shots?.length ?? 0 };
  trace.earnAttempts = earnAttemptsTrace;
  if (!earn.ok) {
    const cleanup = await cleanupShiftFallback(page, { testInfo, deskId, reason: `${reason}-earn-cleanup` });
    return { ok: false, stage: "earn", reason: earn.reason ?? "income-not-earned", earn, cleanup, trace };
  }
  const deskPrep = await preparePoliceDeskMenu(page, { testInfo, reason: `${reason}-desk` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  trace.deskPrep = { ok: deskPrep.ok === true, reason: deskPrep.reason ?? null };
  if (!deskPrep.ok) {
    const cleanup = await cleanupShiftFallback(page, { testInfo, deskId, reason: `${reason}-desk-cleanup` });
    return { ok: false, stage: "desk", reason: deskPrep.reason ?? "desk-not-ready", cleanup, trace };
  }
  const endOpen = await openEndDutyViaDesk(page, { deskId });
  trace.endOpen = { ok: endOpen.ok, via: endOpen.via ?? null, reason: endOpen.reason ?? null };
  if (!endOpen.ok) {
    const cleanup = await cleanupShiftFallback(page, { testInfo, deskId, reason: `${reason}-end-cleanup` });
    return { ok: false, stage: "end-open", reason: endOpen.reason ?? "end-dialog-not-open", endOpen, cleanup, trace };
  }
  if (endOpen.via === "dialog") {
    trace.endConfirmClick = await clickDutyButton(page, "confirm");
  }
  const off = await waitOffDuty(page, { timeoutMs: 15_000 });
  trace.off = off.ok;
  st = off.state ?? (await readPoliceState(page));
  const salaryValue = Number(st?.police?.salaryValue ?? 0) || 0;
  trace.earnings = earn.earnings;
  trace.chest = st?.police?.chest ?? null;
  trace.salaryValue = salaryValue;
  if (!off.ok || !(salaryValue > 0)) {
    return { ok: false, stage: "settle", reason: "chest-empty-after-shift", trace };
  }
  return { ok: true, already: false, chest: st.police.chest, salaryValue, earnings: earn.earnings, trace };
}

/** 结束执勤兜底（供 createSalaryChest 异常路径；复用 01 cleanupPoliceDuty）。 */
async function cleanupShiftFallback(page, opts = {}) {
  const { cleanupPoliceDuty } = await import("./b04-dev-b04-01.mjs");
  return cleanupPoliceDuty(page, opts);
}

/** 下班后背包恢复校验：真实 Tab 打开背包 → 面板/窗口可见 → 装备/背包与私人基线一致、配发品已收回。 */
export async function verifyOffDutyBagRestored(page, { baseline, testInfo = null, keepOpen = false } = {}) {
  const opened = await openBagByTab(page, { testInfo, reason: "b04-offduty-bag" });
  const state = await readPoliceState(page);
  const bag = opened.bag ?? await readBagPanel(page);
  const cmp = comparePrivateBaseline(baseline, state);
  const ok = Boolean(
    opened.ok && bag.panelVisible && bag.bagWindowVisible
    && state.ok && state.identity === "civilian" && state.police?.shift === null
    && cmp.equipEqual && cmp.invEqual && cmp.maskAfter === null,
  );
  let closed = null;
  if (!keepOpen && opened.ok) closed = await closePanel(page, "inventory", { testInfo });
  return {
    ok, opened, state, bag, cmp, closed,
    reason: !opened.ok ? `bag-open-failed:${opened.reason ?? "unknown"}`
      : !state.ok ? state.reason
        : state.identity !== "civilian" || state.police?.shift !== null ? "not-off-duty"
          : !cmp.equipEqual ? `equip-diff:${JSON.stringify(cmp.equipDiffs)}`
            : !cmp.invEqual ? `inv-diff:${JSON.stringify(cmp.invDiffs)}`
              : cmp.maskAfter !== null ? `mask-not-null:${cmp.maskAfter}` : null,
  };
}

/** 执勤中在前台尝试领薪（blocked）：校验 salary 选项 blocked、命令被拒、奖励箱未打开、现金/存款/薪资未变。 */
export async function attemptSalaryWhileOnDuty(page, { deskId, testInfo = null } = {}) {
  const before = await readPoliceState(page);
  if (!before.ok) return { ok: false, stage: "state", reason: before.reason, before };
  if (before.identity !== "police" || !before.police?.shift) return { ok: false, stage: "identity", reason: `not-on-duty:${before.identity}`, before };
  const menu = await readDeskMenu(page, deskId);
  const opt = (menu.options ?? []).find((o) => o.id === "salary") ?? null;
  const toastsBefore = before.toasts ?? [];
  await page.bringToFront().catch(() => undefined);
  const actRes = await actDeskOption(page, deskId, "salary");
  await page.waitForTimeout(650).catch(() => undefined);
  const box = await readSalaryBox(page);
  const after = await readPoliceState(page);
  const freshToasts = (after?.toasts ?? []).filter((t) => !toastsBefore.includes(t));
  const moneyUnchanged = (Number(before.cash) || 0) === (Number(after?.cash) || 0)
    && (Number(before.deposit) || 0) === (Number(after?.deposit) || 0);
  const salaryUnchanged = Number(before.police?.salaryValue ?? 0) === Number(after?.police?.salaryValue ?? 0);
  const rejected = Boolean(actRes.ok === false || String(actRes.ack ?? "").length > 0 || String(actRes.errorText ?? "").length > 0);
  const ok = Boolean(
    opt && String(opt.blocked ?? "").trim().length > 0
    && rejected && !box.panelVisible && !String(box.mirrorKey ?? "").startsWith("policeSalary:")
    && after?.identity === "police" && moneyUnchanged && salaryUnchanged,
  );
  return {
    ok, option: opt, menu, act: actRes, box, before, after, freshToasts,
    blockedText: opt?.blocked ?? null, moneyUnchanged, salaryUnchanged,
    reason: !opt ? "salary-option-missing"
      : !String(opt.blocked ?? "").trim() ? "salary-option-not-blocked"
        : !rejected ? "command-not-rejected"
          : box.panelVisible ? "salary-box-opened-on-duty"
            : !moneyUnchanged || !salaryUnchanged ? "money-or-salary-changed" : null,
  };
}

/** 普通游客领薪：校验选项可用、奖励箱打开/全部拿走、奖励箱归零、钱总额增量=本班待领金额、出现领取提示。 */
export async function claimSalaryAsCivilian(page, { deskId, testInfo = null, onBoxOpen = null, onClaimed = null } = {}) {
  const before = await readPoliceState(page);
  if (!before.ok) return { ok: false, stage: "state", reason: before.reason, before };
  if (before.identity !== "civilian") return { ok: false, stage: "identity", reason: `not-civilian:${before.identity}`, before };
  if (Number(before.police?.salaryValue ?? 0) <= 0) return { ok: false, stage: "empty", reason: "no-salary", before };
  const menu = await readDeskMenu(page, deskId);
  const opt = (menu.options ?? []).find((o) => o.id === "salary") ?? null;
  if (!opt) return { ok: false, stage: "menu", reason: "salary-option-missing", before, menu };
  if (opt.blocked) return { ok: false, stage: "menu", reason: `salary-blocked:${opt.blocked}`, before, menu, option: opt };
  const r = await claimSalaryViaDesk(page, { deskId, testInfo, onBoxOpen, onClaimed });
  const expectedChest = Number(before.police?.chest ?? 0) || 0;
  const moneyOk = Number(r.moneyDelta) === expectedChest;
  const toastOk = Boolean(r.toast) || (Array.isArray(r.freshToasts) && r.freshToasts.length > 0);
  const ok = Boolean(r.ok && Number(r.after?.police?.salaryValue ?? -1) === 0 && moneyOk && toastOk);
  return {
    ...r, ok, expectedChest, moneyOk, toastOk, menu, option: opt,
    reason: !r.ok ? (r.reason ?? r.stage ?? "claim-failed")
      : !moneyOk ? `money-delta-mismatch(${r.moneyDelta}!==${expectedChest})`
        : !toastOk ? "toast-missing" : null,
  };
}

/** 读取玩家钱总额（cash+deposit）与薪资值快照，供断言/摘要。 */
export async function readMoneySnapshot(page) {
  const st = await readPoliceState(page);
  if (!st.ok) return { ok: false, reason: st.reason };
  return {
    ok: true, identity: st.identity, cash: st.cash, deposit: st.deposit, bankOpen: st.bankOpen,
    total: (Number(st.cash) || 0) + (Number(st.deposit) || 0),
    salaryValue: Number(st.police?.salaryValue ?? 0) || 0, chest: Number(st.police?.chest ?? 0) || 0,
    toasts: st.toasts,
  };
}

export { privateBaselineOf, comparePrivateBaseline, readBagPanel };
