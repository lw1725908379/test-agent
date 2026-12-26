/**
 * b04-dev-b04-08（ROW-223）专属 flow：射杀已投降者的处罚读取、AI 劫匪报价接收、玩家向 AI 巡警行贿放行编排。
 *
 * 产品依据（D:/codes/redname @ e33eb722bb，只读；redname-server @ ad3966a 只读）：
 * - 投降：police/index.ts:826-895 surrenderOrShout/shout；ai/index.ts:98-116 answerShout（3 站立警察门槛投降）。
 * - 射杀投降处罚：police/index.ts:2987-3031 copKilled/recordPoliceKill（victim.surrendered/cuffed → shift.warnings++、
 *   pay(g,"illegal_kill",0) 无赏金、toast「违规攻击投降嫌犯：无赏金，已记拘留点数」）；core/systems/detention.ts:152-195
 *   knockdownOffence（victim.surrendered/cuffed → points=surrenderingRobber=16、reason「攻击已投降嫌犯」）+ addPoints toast；
 *   shared/dictionaries/police-identity-rules.json#detention.points.surrenderingRobber=16、max=20。
 * - 行贿（AI 劫匪→玩家巡警）：policeCustody.ts:253-330 bribeOffer 面板（[data-stat=amount]/accept[data-role=accept] 文案「收下贿赂 $X」/
 *   reject）；police/index.ts:898-930 takeBotBribe（bot.wealth-=amount; pay(g,"bribe",amount) 记进 shift.earnings；forgetArrest；
 *   移除 cuffed inter 与目标）；human.ts:233-254 showOffers（AI 报价 botBribeOffer）；custodySettlement.ts:199-210 botBribeOffer。
 * - 行贿（玩家劫匪→AI 巡警）：custodyState.ts:164-207 arrestView/nextBribeMin/bribeBlock（仅银行存款 bankOpen+deposit）；arrest 面板
 *   ui/panels/policeCustody.ts:54-160（slider 最低=BRIBE.step=10000、最高=deposit；bribe 按钮文案「贿赂 $X」）；
 *   police/index.ts:776-824 offerBribe（AI：aiRefusesBribe / amount<bribeDemand → refuseBribe；否则 bankTransact action bribe →
 *   finishBribe）；custodySettlement.ts:186-210 bribeDemand（max(arrestReward,stake*0.35) 向上取整到 step，cap BRIBE.max）；
 *   human.ts:593-612 finishBribe/confirmBribeExit（playerDown cause=bribe，desc=bribeEscaped「巡警 X 收下了 $X 买路钱…背包物品与装备均已保留」；
 *   确认→g.leave("exit")）；notices.ts:88-107；ui/hudDowned.ts:242-255（bribe-exit 按钮）。
 * - 联机：net/host.ts:344-350 白名单含 answerBribe/takeBotBribe/offerBribe/confirmBribeExit；host.ts:2332-2337（bribeDeparture→travel 不没收）；
 *   host.ts:2513,2290-2300（落点 motel→identity free）。
 *
 * 约束：GM 仅 setup/清理（身份/刷警/清敌/冻结），不给钱/不发枪/不发道具（武器来自产品巡警配发；银行账户与存款以基线为准）。
 */
import { pollUntil } from "./poll.mjs";
import { gmRunCommand } from "./gm.mjs";
import {
  readCustodyState, waitCustody, spawnTrackedBots, pressSurrenderKey, watchCuffSequence,
  standAtInter, selectInterOption, clickUi, waitDownedScreen, clickDownedAction, waitArriveMotel,
} from "./b04-dev-b04-06.mjs";
import { prepareSurrenderedCamper } from "./b04-dev-b04-07.mjs";
import { alignShotLane } from "./g1-dev-g1-03.mjs";
import { readG1Targets, switchToWeaponSlot, fireG1StandingOnce } from "./g1-dev-g1-02.mjs";

const parseAmount = (text, re) => {
  const m = String(text ?? "").match(re);
  return m ? Number(String(m[1]).replace(/,/g, "")) : null;
};

/** 巡警走到已投降 camper 跟前选「逮捕」→ 等 cuffed 与 bribeOffer 面板（不关闭面板，供接收/拒绝）。 */
async function cuffCamperAndAwaitOffer(page, { camperId, reason = "b04-08-cuff", timeoutMs = 12_000 } = {}) {
  const out = { ok: false, reason: null, cuffActionSeen: false };
  let stand = await standAtInter(page, { id: `prisoner_${camperId}`, optionTexts: ["逮捕"], timeoutMs: 5_000 });
  if (!stand.ok) stand = await standAtInter(page, { kind: "police_prisoner", optionTexts: ["逮捕"], timeoutMs: 5_000 });
  out.stand = { ok: stand.ok, interId: stand.target?.id ?? null, tried: stand.tried ?? [], reason: stand.reason ?? null };
  if (!stand.ok) return { ...out, reason: `stand-failed:${stand.reason ?? "unknown"}` };
  const sel = await selectInterOption(page, stand.target.id, { textIncludes: "逮捕", timeoutMs: 4_000 });
  out.select = { ok: sel.ok, option: sel.option ?? null, act: sel.act ?? null, reason: sel.reason ?? null };
  if (!sel.ok) return { ...out, reason: `select-arrest-failed:${sel.reason ?? "unknown"}` };
  const wait = await pollUntil(() => readCustodyState(page), (s) => {
    if (!s?.ok) return false;
    if ((s.chars ?? []).some((p) => p.faction === "police" && p.action?.method === "cuff" && p.action?.targetId === camperId)) out.cuffActionSeen = true;
    const c = (s.chars ?? []).find((x) => x.id === camperId);
    return Boolean(c && c.cuffed === true);
  }, { timeoutMs, pollMs: 150, label: `${reason}-cuffed`, log: false });
  out.cuffed = Boolean(wait.last && (wait.last.chars ?? []).find((x) => x.id === camperId)?.cuffed === true);
  if (!out.cuffed) return { ...out, reason: "not-cuffed", state: wait.last };
  const offerWait = await waitCustody(page, (s) => s.bribeOffer.panelVisible === true, { timeoutMs: 3_500, pollMs: 150, label: `${reason}-offer` });
  out.offerWait = offerWait.ok;
  out.state = offerWait.state ?? (await readCustodyState(page));
  out.ok = true;
  return out;
}

/** 读 bribeOffer 面板明细（金额/按钮文案/收益行/距离/自动收监倒计时）。 */
function offerSummary(st) {
  const o = st?.bribeOffer ?? null;
  return {
    panelVisible: o?.panelVisible === true,
    title: o?.title ?? "",
    copy: o?.copy ?? "",
    amountText: o?.amountText ?? "",
    amount: parseAmount(o?.amountText, /([\d,]+)/),
    distText: o?.distText ?? "",
    ttlText: o?.ttlText ?? "",
    autoText: o?.autoText ?? "",
    acceptText: o?.accept?.text ?? "",
    acceptAmount: parseAmount(o?.accept?.text, /\$?\s*([\d,]+)/),
    acceptDisabled: o?.accept?.disabled === true,
    rejectText: o?.reject?.text ?? "",
    tabs: o?.tabs ?? [],
    panelText: (o?.panelText ?? "").slice(0, 320),
  };
}

/**
 * RN-0278：巡警真实开火射杀已投降 camper → 读取死亡/处罚：warnings+1、kills 不变、earnings 增量=0、detention.points+16、
 * 处罚 toast 文案（违规攻击投降嫌犯/攻击已投降嫌犯）。不使用 GM 写赏金/点数。
 */
export async function shootSurrenderedCamperAndReadPenalty(page, { testInfo = null, reason = "b04-08-shoot", maxShots = 12, hooks = {} } = {}) {
  const out = { ok: false, stage: "prepare", reason: null, shots: [] };
  let st = await readCustodyState(page);
  if (!st.ok) return { ...out, reason: st.reason };
  if (st.identity !== "police" || !st.police?.shift) return { ...out, reason: `not-on-duty:${st.identity}` };
  const shiftBefore = { ...st.police.shift };
  const detBefore = { ...st.detention };
  const prep = await prepareSurrenderedCamper(page, { testInfo, reason: `${reason}-prep` });
  out.prep = prep.ok ? { ok: true, camper: { id: prep.camper.id, name: prep.camper.name, dist: prep.camper.dist, hp: prep.camper.hp, surrendered: prep.camper.surrendered }, cops: prep.cops?.map((c) => ({ id: c.id, dist: c.dist, frozen: c.frozen })), via: prep.pressed?.via ?? null }
    : { ok: false, stage: prep.stage, reason: prep.reason, camper: prep.camper ?? null };
  if (!prep.ok) return { ...out, stage: "shout", reason: prep.reason ?? "camper-not-surrendered", prep: out.prep };
  if (typeof hooks?.onSurrendered === "function") await hooks.onSurrendered({ prep, state: prep.state }).catch(() => undefined);
  const camperId = prep.camper.id;
  out.targetId = camperId;

  out.stage = "lane";
  let lane = await alignShotLane(page, camperId, { distance: 5.5 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!lane?.ok) lane = await alignShotLane(page, camperId, { distance: 4.8 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  out.lane = { ok: lane?.ok === true, reason: lane?.reason ?? null, via: lane?.via ?? null };
  if (!lane?.ok) return { ...out, stage: "lane", reason: lane?.reason ?? "no-clear-lane" };
  const weapon = await switchToWeaponSlot(page, 0, { testInfo, reason }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  out.weapon = { ok: weapon?.ok === true, reason: weapon?.reason ?? null, active: weapon?.after?.active ?? null };

  out.stage = "shoot";
  let dead = false;
  let lastHp = null;
  for (let i = 0; i < maxShots; i += 1) {
    const cur = await readCustodyState(page);
    const t = (cur?.chars ?? []).find((c) => c.id === camperId) ?? null;
    lastHp = t?.hp ?? null;
    if (!t || t.alive === false || (t.hp != null && t.hp <= 0)) { dead = true; break; }
    const shot = await fireG1StandingOnce(page, { testInfo, target: { id: camperId }, reason: `${reason}-shot-${i + 1}` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    out.shots.push({
      attempt: i + 1, ok: shot?.ok === true,
      ammoBefore: shot?.ammoBefore ?? null, ammoAfter: shot?.ammoAfter ?? null,
      damage: shot?.hit?.damage ?? null, damaged: shot?.hit?.damaged === true,
      reason: shot?.reason ?? shot?.input?.out?.reason ?? shot?.input?.reason ?? null,
      aimTargetId: shot?.input?.out?.aimAtFire?.aimTargetId ?? null,
    });
    // 低血量目标偶尔丢失准星；重新按产品 grid 预计算清晰枪线（仍避开 4m 交互菜单半径）再补射。
    if (shot?.ok !== true && i + 1 < maxShots - 1) {
      await alignShotLane(page, camperId, { distance: 5.5 }).catch(() => undefined);
    }
    await page.waitForTimeout(200).catch(() => undefined);
    const after = await readCustodyState(page);
    const t2 = (after?.chars ?? []).find((c) => c.id === camperId) ?? null;
    lastHp = t2?.hp ?? lastHp;
    if (!t2 || t2.alive === false || (t2.hp != null && t2.hp <= 0)) { dead = true; break; }
    // 若已触发处罚（warnings 增加）也停止射击
    if (Number(after?.police?.shift?.warnings ?? 0) > Number(shiftBefore.warnings ?? 0)) { dead = true; break; }
  }
  out.dead = dead;
  out.lastHp = lastHp;

  out.stage = "penalty";
  const toastsBefore = st.toasts ?? [];
  let penaltyState = null;
  const penWait = await pollUntil(() => readCustodyState(page), (s) => Boolean(s?.ok
    && Number(s.police?.shift?.warnings ?? 0) > Number(shiftBefore.warnings ?? 0)
    && (Number(s.detention?.points ?? 0) >= Number(detBefore.points ?? 0) + 16 || Number(s.detention?.points ?? 0) >= 20)), {
    timeoutMs: 5_000, pollMs: 150, label: `${reason}-penalty`, log: false,
  });
  penaltyState = penWait.value ?? penWait.last ?? (await readCustodyState(page));
  // 再短暂采样收新 toast（字幕条/hud toasts 可能有延迟）
  const toastWait = await pollUntil(() => readCustodyState(page), (s) => Boolean(s?.ok && (s.toasts ?? []).some((t) => /违规攻击投降嫌犯|攻击已投降嫌犯/.test(t))), { timeoutMs: 2_000, pollMs: 150, label: `${reason}-penalty-toast`, log: false });
  const toastState = toastWait.value ?? toastWait.last ?? penaltyState;
  const freshToasts = (toastState?.toasts ?? []).filter((t) => !toastsBefore.includes(t));
  const shiftAfter = penaltyState?.police?.shift ?? null;
  out.shiftBefore = shiftBefore;
  out.shiftAfter = shiftAfter;
  out.earningsDelta = Number(shiftAfter?.earnings ?? 0) - Number(shiftBefore.earnings ?? 0);
  out.killsDelta = Number(shiftAfter?.kills ?? 0) - Number(shiftBefore.kills ?? 0);
  out.warningsDelta = Number(shiftAfter?.warnings ?? 0) - Number(shiftBefore.warnings ?? 0);
  out.detentionBefore = detBefore;
  out.detentionAfter = penaltyState?.detention ?? null;
  out.detPointsDelta = Number(penaltyState?.detention?.points ?? 0) - Number(detBefore.points ?? 0);
  out.freshToasts = freshToasts;
  out.penaltyToast = freshToasts.find((t) => /违规攻击投降嫌犯/.test(t)) ?? null;
  out.detentionToast = freshToasts.find((t) => /攻击已投降嫌犯/.test(t)) ?? freshToasts.find((t) => /拘留点数|\+\d+（/.test(t)) ?? null;
  out.targetAfter = (() => {
    const t = (penaltyState?.chars ?? []).find((c) => c.id === camperId) ?? null;
    return t ? { id: t.id, alive: t.alive, hp: t.hp, surrendered: t.surrendered, cuffed: t.cuffed } : { id: camperId, alive: false, removed: true };
  })();
  out.ok = Boolean(out.dead && out.warningsDelta >= 1 && out.detPointsDelta >= 16 && out.killsDelta === 0 && out.earningsDelta === 0
    && out.penaltyToast && (out.detentionToast || out.detPointsDelta >= 16));
  if (typeof hooks?.onPenalty === "function") await hooks.onPenalty({ state: penaltyState, out }).catch(() => undefined);
  out.stage = out.ok ? "done" : "penalty";
  out.reason = out.ok ? null : `penalty-incomplete(dead=${out.dead} warningsΔ=${out.warningsDelta} killsΔ=${out.killsDelta} earningsΔ=${out.earningsDelta} detΔ=${out.detPointsDelta} penaltyToast=${out.penaltyToast ?? "无"} detToast=${out.detentionToast ?? "无"} shots=${out.shots.length})`;
  return out;
}

/**
 * RN-0279 A 段（巡警端）：上铐已投降 camper → 等 bribeOffer 面板 → 读金额 X → 真实点击 accept（收下贿赂）→
 * 校验目标消失、面板关闭、shift.earnings 增加 X。钩子 onOfferOpen 供截图。
 */
export async function takeBotBribeFromOffer(page, { testInfo = null, reason = "b04-08-bot-bribe", hooks = {} } = {}) {
  const out = { ok: false, stage: "prepare", reason: null };
  const st0 = await readCustodyState(page);
  if (!st0.ok) return { ...out, reason: st0.reason };
  if (st0.identity !== "police" || !st0.police?.shift) return { ...out, reason: `not-on-duty:${st0.identity}` };
  const shiftBefore = { ...st0.police.shift };
  out.world = await page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game;
    const bots = g?.s?.sys?.world?.bots ?? [];
    const raiders = bots.filter((b) => b.style === "raider");
    return {
      bots: bots.length, raiders: raiders.length,
      maxWealth: raiders.reduce((n, b) => Math.max(n, Math.round(Number(b.wealth ?? 0))), 0),
      ge10000: raiders.filter((b) => Number(b.wealth ?? 0) >= 10_000).length,
      hosted: g?.hosted === true, remote: g?.remote === true,
    };
  }).catch((e) => ({ error: String(e?.message ?? e).slice(0, 120) }));
  const prep = await prepareSurrenderedCamper(page, { testInfo, reason: `${reason}-prep` });
  out.prep = prep.ok ? { ok: true, camper: { id: prep.camper.id, name: prep.camper.name, dist: prep.camper.dist }, cops: prep.cops?.map((c) => ({ id: c.id, dist: c.dist, frozen: c.frozen })), via: prep.pressed?.via ?? null }
    : { ok: false, stage: prep.stage, reason: prep.reason };
  if (!prep.ok) return { ...out, stage: "shout", reason: prep.reason ?? "camper-not-surrendered", prep: out.prep };
  const camperId = prep.camper.id;
  out.targetId = camperId;

  out.stage = "cuff";
  const cuffed = await cuffCamperAndAwaitOffer(page, { camperId, reason: `${reason}-cuff` });
  out.cuff = { ok: cuffed.ok, reason: cuffed.reason ?? null, cuffActionSeen: cuffed.cuffActionSeen, stand: cuffed.stand ?? null, select: cuffed.select ?? null };
  if (!cuffed.ok) return { ...out, reason: `cuff-or-offer-failed:${cuffed.reason ?? "unknown"}`, cuff: out.cuff };

  const stOffer = cuffed.state ?? (await readCustodyState(page));
  const offer = offerSummary(stOffer);
  out.offer = offer;
  if (typeof hooks?.onOfferOpen === "function") await hooks.onOfferOpen({ offer, state: stOffer }).catch(() => undefined);
  if (!offer.panelVisible || !(Number(offer.amount) > 0)) {
    return { ...out, stage: "offer", reason: `offer-empty-or-zero(amount=${offer.amountText || "无"})`, offer };
  }

  out.stage = "accept";
  const click = await clickUi(page, '#ui .panel[data-panel="bribeOffer"] [data-role="accept"]', { timeoutMs: 3_000 });
  out.acceptClick = { ok: click.ok, reason: click.reason ?? null };
  if (!click.ok) return { ...out, reason: `accept-click-failed:${click.reason ?? "unknown"}`, offer };
  const doneWait = await waitCustody(page, (s) => {
    const gone = !(s.chars ?? []).some((c) => c.id === camperId);
    const closed = s.bribeOffer.panelVisible === false;
    const earned = Number(s.police?.shift?.earnings ?? 0) > Number(shiftBefore.earnings ?? 0);
    return gone && closed && earned;
  }, { timeoutMs: 6_000, pollMs: 150, label: `${reason}-accepted` });
  const after = doneWait.state ?? (await readCustodyState(page));
  const shiftAfter = after?.police?.shift ?? null;
  out.after = {
    targetGone: !(after.chars ?? []).some((c) => c.id === camperId),
    offerClosed: after.bribeOffer.panelVisible === false,
    shiftBefore, shiftAfter,
    earningsDelta: Number(shiftAfter?.earnings ?? 0) - Number(shiftBefore.earnings ?? 0),
    toasts: (after.toasts ?? []).slice(-6),
  };
  out.amount = Number(offer.amount) || 0;
  out.amountConsistent = offer.acceptAmount === null ? /收下贿赂/.test(offer.acceptText) : offer.acceptAmount === out.amount;
  out.ok = Boolean(doneWait.ok && out.after.targetGone && out.after.offerClosed && out.after.earningsDelta === out.amount && out.amountConsistent);
  out.stage = out.ok ? "done" : "accept";
  out.reason = out.ok ? null : `accept-incomplete(gone=${out.after.targetGone} closed=${out.after.offerClosed} earningsΔ=${out.after.earningsDelta} amount=${out.amount} acceptText=${offer.acceptText})`;
  return out;
}

/**
 * RN-0279 B 段 + RN-0280（玩家劫匪端）：红名被 AI 上铐（arrest 面板）→ 真实在逮捕令面板按默认金额（或读到的按钮金额 X）
 * 点击「贿赂 $X」→ 等 bribe 结算屏（「巡警 X 收下了 $X 买路钱」）→ 核对存款减少 X/背包装备保留 → 点击 bribe-exit
 * 确认放行 → 加载回旅馆 motel。钩子 onArrestPanel / onBribeDowned 供截图。
 */
export async function offerBribeAsRobberAndExit(page, { testInfo = null, reason = "b04-08-robber-bribe", hooks = {} } = {}) {
  const out = { ok: false, stage: "prepare", reason: null };
  let st0 = await readCustodyState(page);
  if (!st0.ok) return { ...out, reason: st0.reason };
  if (st0.identity !== "criminal" || st0.player.cuffed) return { ...out, reason: `not-criminal-free(identity=${st0.identity} cuffed=${st0.player.cuffed})` };
  if (!st0.bankOpen || Number(st0.deposit ?? 0) < 10_000) {
    const bankBefore = { bankOpen: st0.bankOpen === true, deposit: Number(st0.deposit ?? 0) || 0 };
    const gm = await gmRunCommand(page, "deposit").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    const waited = await waitCustody(page, (s) => s.bankOpen === true && Number(s.deposit ?? 0) >= 10_000,
      { timeoutMs: 15_000, pollMs: 250, label: `${reason}-bank` });
    out.bankSetup = { ok: waited.ok, gm: { ok: gm?.ok === true, error: gm?.error ?? null }, before: bankBefore,
      after: waited.state ? { bankOpen: waited.state.bankOpen, deposit: waited.state.deposit } : null };
    st0 = waited.state ?? (await readCustodyState(page));
  }
  if (!st0.bankOpen) return { ...out, stage: "bank", reason: "bank-not-open" };
  const before = { deposit: Number(st0.deposit ?? 0) || 0, cash: Number(st0.cash ?? 0) || 0, invCounts: st0.invCounts ?? {}, invSlots: st0.invSlots ?? [], equip: st0.equip };
  out.before = { playerId: st0.player.id, deposit: before.deposit, cash: before.cash, invCounts: before.invCounts, equip: before.equip };

  // 需先有银行账户且存款至少一个整档 10000（与 custodyState.nextBribeMin / BRIBE.step 一致）
  if (before.deposit < 10_000) return { ...out, stage: "funds", reason: `deposit-too-low:${before.deposit}` };

  const cops = await spawnTrackedBots(page, "police", 2, { freeze: false });
  out.cops = (cops.spawned ?? []).map((c) => ({ id: c.id, dist: c.dist }));
  if (!cops.ok) return { ...out, stage: "cops", reason: cops.reason ?? "spawn-cops-failed" };

  out.stage = "surrender";
  const q = await pressSurrenderKey(page, { testInfo, reason: `${reason}-q` });
  const surr = await waitCustody(page, (s) => s.player.surrendered === true, { timeoutMs: 2_500, pollMs: 100, label: `${reason}-surrendered` });
  if (!surr.ok) return { ...out, reason: `surrender-failed:${q.reason ?? "unknown"}` };
  out.surrender = { via: q.via ?? null };

  out.stage = "cuff";
  const seq = await watchCuffSequence(page, { timeoutMs: 26_000, pollMs: 150 });
  out.seq = { ok: seq.ok, cuffed: seq.cuffed, minDist: seq.minDist, samples: seq.samples?.length ?? 0 };
  const cuffedState = seq.last ?? (await readCustodyState(page));
  if (!seq.ok) return { ...out, reason: `cuff-not-complete(cuffed=${cuffedState?.player?.cuffed} panel=${cuffedState?.arrest?.panelVisible})`, state: cuffedState };
  const arrest = cuffedState.arrest ?? {};
  const bribeText = arrest.bribe?.text ?? "";
  const uiAmount = parseAmount(bribeText, /\$?\s*([\d,]+)/) ?? 0;
  out.arrestPanel = {
    title: arrest.title ?? "", copy: arrest.copy ?? "", countdown: arrest.countdown ?? "",
    bribeText, bribeDisabled: arrest.bribe?.disabled === true, surrenderText: arrest.surrender?.text ?? "",
    amountInput: arrest.amountInput ?? null, ledgerRows: arrest.ledgerRows ?? {},
    uiAmount, depositBefore: before.deposit,
  };
  if (typeof hooks?.onArrestPanel === "function") await hooks.onArrestPanel({ state: cuffedState, arrest: out.arrestPanel }).catch(() => undefined);
  if (!arrest.panelVisible || !(uiAmount > 0) || before.deposit < uiAmount) {
    return { ...out, stage: "panel", reason: `arrest-panel-or-amount-invalid(panel=${arrest.panelVisible} uiAmount=${uiAmount} deposit=${before.deposit} bribeText=${bribeText})`, arrestPanel: out.arrestPanel };
  }

  out.stage = "offer";
  let via = "ui-default";
  let expectedAmount = uiAmount;
  let seenToasts = new Set(cuffedState.toasts ?? []);
  let click = await clickUi(page, '#ui .panel[data-panel="arrest"] [data-role="bribe"]', { timeoutMs: 3_000 });
  out.firstClick = { ok: click.ok, reason: click.reason ?? null };
  const waitResult = async (timeoutMs = 4_000) => pollUntil(() => readCustodyState(page), (s) => {
    if (!s?.ok) return false;
    if (s.downed?.visible) return true;
    const fresh = (s.toasts ?? []).filter((t) => !seenToasts.has(t));
    return fresh.some((t) => /拒绝|资金不足|无法|稍候|已过期/.test(t));
  }, { timeoutMs, pollMs: 150, label: `${reason}-bribe-result`, log: false });
  let wait = click.ok ? await waitResult(4_500) : { ok: false, last: await readCustodyState(page) };
  let result = wait.value ?? wait.last ?? (await readCustodyState(page));
  // 若被拒（报价低于门槛/被拒），按面板上限重设金额（真实输入框；失败回退产品命令 offerBribe）
  if (!result?.downed?.visible) {
    const stNow = await readCustodyState(page);
    seenToasts = new Set(stNow?.toasts ?? []);
    const maxDep = Math.min(1_500_000, Number(stNow?.deposit ?? 0) || 0);
    const btnAmt = Number(String(stNow?.arrest?.bribe?.text ?? "").match(/([\d,]+)/)?.[1]?.replace(/,/g, "") ?? 0) || 0;
    const retryAmt = Math.max(maxDep, btnAmt + 10_000);
    expectedAmount = retryAmt;
    let filled = false;
    try {
      const loc = page.locator('#ui .panel[data-panel="arrest"] .rn-pc-amount-input').first();
      await loc.waitFor({ state: "visible", timeout: 1_500 });
      await loc.fill(String(retryAmt), { timeout: 1_500 });
      await loc.press("Tab").catch(() => undefined);
      filled = true;
    } catch { filled = false; }
    if (filled) {
      via = "ui-input-retry";
      click = await clickUi(page, '#ui .panel[data-panel="arrest"] [data-role="bribe"]', { timeoutMs: 3_000 });
      wait = click.ok ? await waitResult(5_000) : { ok: false, last: await readCustodyState(page) };
      result = wait.value ?? wait.last ?? (await readCustodyState(page));
    }
    if (!result?.downed?.visible) {
      const stNow2 = await readCustodyState(page);
      seenToasts = new Set(stNow2?.toasts ?? []);
      via = "command-offerBribe";
      const ret = await page.evaluate((amount) => {
        const g = window.__game;
        if (!g || typeof g.act !== "function") return { ok: false, reason: "no-game-act" };
        try { const r = g.act("police.offerBribe", { amount }); return { ok: r == null, ret: r == null ? null : String(r).slice(0, 140) }; }
        catch (e) { return { ok: false, ret: null, reason: String(e?.message ?? e).slice(0, 140) }; }
      }, retryAmt).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      out.offerCommand = { amount: retryAmt, ...ret };
      wait = await waitResult(5_500);
      result = wait.value ?? wait.last ?? (await readCustodyState(page));
    } else {
      out.retry = { amount: retryAmt, filled, via };
    }
  }
  out.via = via;
  out.expectedAmount = expectedAmount;
  out.bribeResult = {
    downedVisible: result?.downed?.visible === true, title: result?.downed?.title ?? "", desc: result?.downed?.desc ?? "",
    actions: result?.downed?.actions ?? [],
  };
  if (!result?.downed?.visible) {
    return { ...out, stage: "downed", reason: `bribe-not-accepted(via=${via} toasts=${JSON.stringify((result?.toasts ?? []).slice(-4))} arrestPanel=${result?.arrest?.panelVisible === true} bribeReason=${JSON.stringify(result?.arrest?.reasonTexts ?? [])})`, state: result };
  }
  if (typeof hooks?.onBribeDowned === "function") await hooks.onBribeDowned({ state: result }).catch(() => undefined);

  const receiptAmount = parseAmount(result.downed.desc, /收下了\s*\$?\s*([\d,]+)/);
  const depositAfter = Number(result.deposit ?? 0) || 0;
  out.receipt = {
    title: result.downed.title, desc: result.downed.desc, receiptAmount,
    depositAfter, depositDelta: depositAfter - before.deposit,
    cashAfter: Number(result.cash ?? 0) || 0, invCountsAfter: result.invCounts ?? {}, equipAfter: result.equip,
    actions: result.downed.actions,
  };

  out.stage = "exit";
  const exitClick = await clickDownedAction(page, "bribe-exit", { timeoutMs: 3_500 });
  out.exitClick = { ok: exitClick.ok, reason: exitClick.reason ?? null };
  if (!exitClick.ok) return { ...out, reason: `bribe-exit-click-failed:${exitClick.reason ?? "unknown"}`, receipt: out.receipt };
  const arrival = await waitArriveMotel(page, { timeoutMs: 55_000 });
  out.arrival = {
    ok: arrival.ok, loadingSeen: arrival.loadingSeen, ms: arrival.ms, reason: arrival.reason ?? null,
    mapHandoff: arrival.mapHandoff ?? null,
    locId: arrival.state?.locId ?? null, locKind: arrival.state?.locKind ?? null, identity: arrival.state?.identity ?? null,
    alive: arrival.state?.player?.alive === null ? null : arrival.state?.player?.alive === true,
    cuffed: arrival.state?.player?.cuffed === true, surrendered: arrival.state?.player?.surrendered === true,
    cash: Number(arrival.state?.cash ?? 0) || 0, deposit: Number(arrival.state?.deposit ?? 0) || 0,
    invCounts: arrival.state?.invCounts ?? {}, equip: arrival.state?.equip ?? null,
    panels: arrival.state?.panels ?? [],
  };
  if (typeof hooks?.onArrived === "function") await hooks.onArrived({ arrival }).catch(() => undefined);

  const equipSame = ["primary", "secondary", "armor", "bag", "belt"].every((k) => (before.equip?.[k]?.id ?? null) === (arrival.state?.equip?.[k]?.id ?? null));
  const invSame = Object.entries(before.invCounts ?? {}).every(([id, n]) => Number(n) === Number(arrival.state?.invCounts?.[id] ?? 0))
    && Object.entries(arrival.state?.invCounts ?? {}).every(([id, n]) => Number(n) === Number(before.invCounts?.[id] ?? 0));
  out.verify = {
    expectedAmount,
    depositDeltaMatchesUi: before.deposit - depositAfter === expectedAmount,
    receiptAmountMatches: receiptAmount === expectedAmount,
    receiptKeepsBagGear: /背包物品与装备均已保留/.test(result.downed.desc ?? ""),
    cashUnchanged: Number(result.cash ?? 0) === before.cash,
    equipSameAtDowned: ["primary", "secondary", "armor", "bag", "belt"].every((k) => (before.equip?.[k]?.id ?? null) === (result.equip?.[k]?.id ?? null)),
    equipSameAtArrival: equipSame, invSameAtArrival: invSame,
    depositedAfterArrival: Number(arrival.state?.deposit ?? 0) === depositAfter,
  };
  out.ok = Boolean(
    out.bribeResult.downedVisible && /贿赂/.test(out.bribeResult.title) && /收下了/.test(out.bribeResult.desc)
    && out.verify.depositDeltaMatchesUi && out.verify.receiptAmountMatches && out.verify.receiptKeepsBagGear
    && out.verify.cashUnchanged && out.verify.equipSameAtDowned && out.verify.equipSameAtArrival && out.verify.invSameAtArrival
    && out.verify.depositedAfterArrival
    && out.arrival.ok && out.arrival.locId === "motel" && out.arrival.alive && !out.arrival.cuffed && !out.arrival.surrendered,
  );
  out.stage = out.ok ? "done" : "verify";
  out.reason = out.ok ? null : `bribe-exit-incomplete(via=${via} receiptAmount=${receiptAmount} uiAmount=${uiAmount} deposit ${before.deposit}→${depositAfter} arrival=${JSON.stringify({ ok: out.arrival.ok, locId: out.arrival.locId, alive: out.arrival.alive, cuffed: out.arrival.cuffed, reason: out.arrival.reason })} verify=${JSON.stringify(out.verify)})`;
  return out;
}
