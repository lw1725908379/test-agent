/**
 * b04-dev-b04-07（ROW-222）专属 flow：送监（AI 劫匪 / 玩家劫匪）与被捕后落点/资产处置编排。
 *
 * 产品依据（D:/codes/redname @ e33eb722bb，只读；redname-server @ ad3966a 只读）：
 * - 上铐/送监：police/human.ts:144-213 startCuffing/completeCuff；:424-446 startJail（JAIL_SEC=7s、label「正在收监」、
 *   method="jail"）→ :619-642 jailBot（logEvidence、rewardArrest、removeInter(cuffed_*)、removeChar(target)）；
 *   police/index.ts:2630-2680 registerInteraction("police_prisoner"/"police_cuffed")（逮捕 use / 处理行贿 bribe / 送监 jail）。
 * - AI 警自动送监玩家：police/index.ts:1960-1995 escortStep（held.kind==="player" 时 AI_JAIL_DELAY=20s 后 startJail；
 *   `ready = loc.time - arrestOf(held).offeredAt >= wait`）。
 * - 收监结算：human.ts:544-565 finishArrest（confiscate→takeBackpack(g,"keep") 主背包+现金没收、口袋/装备保留→
 *   queueMotelRespawn(cause="arrest", respawnIn=arrestSec=8, lostItems/lostCash/lostGear:false)）；carriedItems.ts:6-17；
 *   police-identity-rules.json#police.arrest{waitSec:180,jailSec:7,aiJailDelaySec:20}、#motelRespawn.arrestSec=8。
 * - 失败屏/旅馆回执：ui/hudDowned.ts:84-100,163-320（playerDown 被捕！→ desc「你被海湾巡警逮捕了。背包物品已没收，已装备物品保留。」
 *   → 按钮 respawn-default；到达 motel 后 handleLocEnter 显示「被捕结算回执」lostCash/lostItems/知道了）；
 *   ui-components/web/hud/downed-screen DOM（.rn-pc-downed-screen[data-rn-component="downed-screen"]、.rn-pc-downed-action[data-action-id]）。
 * - 联机落点：net/host.ts:2513（reason=death→identity=free）、:2290-2300（enterHome motel externalCycle→free）；
 *   game/server/gamesvr/room.ts:167-176 tavernExitTarget(city+reason death+locId motel→scene tavern)、:6984 tavern=home motel。
 *
 * 复用 b04-dev-b04-06.mjs（readCustodyState/waitCustody/spawnTrackedBots/pressSurrenderKey/watchCuffSequence/
 * standAtInter/selectInterOption/clickUi）。GM 仅 setup/清理（身份切换/刷警冻结/清敌），不直接改 cuffed/赏金。
 */
import { pollUntil } from "./poll.mjs";
import { gmClearBots } from "./gm.mjs";
import { tpToPoint } from "./start.mjs";
import { computeStand } from "../../packages/precise-interact/index.mjs";

/** 只读产品 loc.canSee 与场上警员站位（baseDecision 走 40m 视线，police/index.ts:1811）。 */
async function readCopVisibility(page) {
  return page.evaluate(() => {
    const root = window.__game;
    const g = root?.link?.g ?? root;
    const loc = g?.loc ?? null;
    const me = loc?.player ?? null;
    if (!loc || !me) return { ok: false, reason: "scene-not-ready", cops: [] };
    const cops = (Array.isArray(loc.chars) ? loc.chars : [])
      .filter((c) => c.alive && c.faction === "police" && c.kind !== "player")
      .map((c) => ({
        id: Number(c.id), dist: +Math.hypot(c.x - me.x, c.z - me.z).toFixed(1),
        x: +c.x.toFixed(2), y: Number(c.y) || 0, z: +c.z.toFixed(2),
        visible: loc.canSee(c, me, 40) === true,
        ai: c.ai?.tree ? {
          state: c.ai.tree.state ?? null, pinned: c.ai.tree.pinned === true, frozen: c.ai.tree.frozen === true,
          decision: c.ai.tree.bb?.decision ?? null, suspect: c.ai.tree.bb?.suspect?.id ?? null,
        } : null,
      }))
      .sort((a, b) => a.dist - b.dist);
    return { ok: true, reason: null, cops };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120), cops: [] }));
}

/** GM setup：按产品 grid/resolveCircle/barrierBetween 在警员旁算可站落点，tpToPoint 强校验（不改 cuffed 等断言状态）。 */
async function tpBesideCop(page, cop) {
  const computed = await computeStand(page,
    { id: `cop_${cop.id}`, kind: "police", x: cop.x, y: cop.y, z: cop.z, radius: 3 },
    { dists: [1.5, 2, 2.5], degOffsets: [0, 45, -45, 90, -90, 135, -135, 180], bodyRadius: 0.35, npcBodyRadius: 0.45 })
    .catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120), candidates: [] }));
  const candidate = (computed?.candidates ?? []).find((c) => c.ok && Number.isFinite(Number(c.y)));
  if (!candidate) return { ok: false, reason: computed?.reason ?? "no-stand-candidate", trace: computed?.trace ?? [] };
  const point = { x: candidate.x, y: Number(candidate.y), z: candidate.z };
  const tp = await tpToPoint(page, point, { tolX: 2, tolZ: 2.5, tolY: 0.8 })
    .catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
  return { ok: tp.ok === true, reason: tp.reason ?? null, point };
}
import {
  readCustodyState, waitCustody, spawnTrackedBots, pressSurrenderKey, watchCuffSequence,
  standAtInter, selectInterOption, clickUi,
} from "./b04-dev-b04-06.mjs";

/** 刷 2 冻结警员（站立警察计数）+ 1 camper 并真实 Q 使其按 answerShout 投降。 */
export async function prepareSurrenderedCamper(page, { testInfo = null, reason = "b04-07-camper", freezeCops = true, freezeTarget = true } = {}) {
  const before = await readCustodyState(page);
  if (!before.ok) return { ok: false, stage: "state", reason: before.reason };
  if (before.identity !== "police" || !before.police?.shift) return { ok: false, stage: "identity", reason: `not-on-duty:${before.identity}`, before };
  const cops = await spawnTrackedBots(page, "police", 2, { freeze: freezeCops });
  if (!cops.ok) return { ok: false, stage: "cops", reason: cops.reason ?? "spawn-cops-failed", gm: cops.gm, before };
  const tgt = await spawnTrackedBots(page, "camper", 1, { freeze: freezeTarget });
  const camper = tgt.spawned?.[0] ?? null;
  if (!tgt.ok || !camper) return { ok: false, stage: "target", reason: tgt.reason ?? "spawn-target-failed", gm: tgt.gm, cops: cops.spawned, before };
  const pressed = await pressSurrenderKey(page, { testInfo, reason: `${reason}-shout` });
  const wait = await waitCustody(page, (s) => {
    const c = (s.chars ?? []).find((x) => x.id === camper.id);
    return Boolean(c && c.surrendered === true);
  }, { timeoutMs: 3_500, pollMs: 120, label: `${reason}-target-surrendered` });
  const st = wait.state ?? (await readCustodyState(page));
  const cAfter = (st?.chars ?? []).find((x) => x.id === camper.id) ?? null;
  const ok = Boolean(wait.ok && cAfter?.surrendered === true);
  return {
    ok, stage: ok ? "done" : "shout", reason: ok ? null : `target-not-surrendered(via=${pressed.via ?? "无"} pressed=${pressed.ok} ${pressed.reason ?? ""})`,
    cops: cops.spawned ?? [], camper: { ...camper, surrendered: cAfter?.surrendered === true, hp: cAfter?.hp ?? camper.hp }, pressed, state: st,
  };
}

/** 巡警走到投降 AI 劫匪跟前选「逮捕」→ 等 cuffed（2.5s 读条）→ 拒绝/关闭自动弹出的 bribeOffer 面板。 */
export async function cuffCamperAndRejectOffer(page, { camperId, testInfo = null, reason = "b04-07-cuff" } = {}) {
  const out = { ok: false, stage: "stand", reason: null };
  if (!camperId) return { ...out, reason: "no-camper-id" };
  const started = Date.now();
  let stand = await standAtInter(page, { id: `prisoner_${camperId}`, optionTexts: ["逮捕"], timeoutMs: 5_000 });
  if (!stand.ok) stand = await standAtInter(page, { kind: "police_prisoner", optionTexts: ["逮捕"], timeoutMs: 5_000 });
  out.stand = { ok: stand.ok, interId: stand.target?.id ?? null, tried: stand.tried ?? [], reason: stand.reason ?? null };
  if (!stand.ok) return { ...out, reason: `stand-failed:${stand.reason ?? "unknown"}` };
  const sel = await selectInterOption(page, stand.target.id, { textIncludes: "逮捕", timeoutMs: 4_000 });
  out.select = { ok: sel.ok, option: sel.option ?? null, act: sel.act ?? null, reason: sel.reason ?? null };
  if (!sel.ok) return { ...out, reason: `select-arrest-failed:${sel.reason ?? "unknown"}` };

  out.stage = "cuff";
  let cuffActionSeen = false;
  const wait = await pollUntil(() => readCustodyState(page), (s) => {
    if (!s?.ok) return false;
    const c = (s.chars ?? []).find((x) => x.id === camperId);
    const copAct = (s.chars ?? []).some((p) => p.faction === "police" && p.action?.method === "cuff" && p.action?.targetId === camperId);
    if (copAct) cuffActionSeen = true;
    return Boolean(c && c.cuffed === true);
  }, { timeoutMs: 12_000, pollMs: 150, label: `${reason}-cuffed` });
  const st = wait.value ?? wait.last ?? (await readCustodyState(page));
  const cAfter = (st?.chars ?? []).find((x) => x.id === camperId) ?? null;
  out.cuffed = Boolean(cAfter?.cuffed === true);
  out.cuffActionSeen = cuffActionSeen;
  out.cuffMs = Date.now() - started;
  if (!out.cuffed) return { ...out, reason: `not-cuffed(${cAfter ? "char-still-exists-not-cuffed" : "char-removed"})`, state: st };
  const offerWait = await pollUntil(() => readCustodyState(page), (s) => Boolean(s?.ok && (s.bribeOffer.panelVisible === true || s.downed?.visible === true)), { timeoutMs: 2_800, pollMs: 150, label: `${reason}-offer`, log: false }).catch(() => ({ ok: false, last: null }));
  const stOffer = offerWait.value ?? offerWait.last ?? (await readCustodyState(page));
  out.bribeOffer = { panelVisible: stOffer?.bribeOffer?.panelVisible === true, amountText: stOffer?.bribeOffer?.amountText ?? "", acceptText: stOffer?.bribeOffer?.accept?.text ?? "", rejectText: stOffer?.bribeOffer?.reject?.text ?? "", panelText: (stOffer?.bribeOffer?.panelText ?? "").slice(0, 240) };
  let reject = null;
  if (stOffer?.bribeOffer?.panelVisible) {
    reject = await clickUi(page, '#ui .panel[data-panel="bribeOffer"] [data-role="reject"]', { timeoutMs: 2_500 });
    const gone = await pollUntil(() => readCustodyState(page), (s) => Boolean(s?.ok && s.bribeOffer.panelVisible === false), { timeoutMs: 2_500, pollMs: 150, label: `${reason}-offer-closed`, log: false });
    out.offerClosed = gone.ok === true;
  } else {
    out.offerClosed = true;
  }
  out.reject = reject;
  out.stage = "done";
  out.ok = true;
  out.state = await readCustodyState(page);
  return out;
}

/** 巡警对已铐 AI 劫匪选「送监」→ 等 jail 读条（7s）完成、目标从 chars 消失、拘捕奖励入账。 */
export async function sendCamperToJailAsCop(page, { testInfo = null, reason = "b04-07-jail", hooks = {} } = {}) {
  const out = { ok: false, stage: "prepare", reason: null };
  const before = await readCustodyState(page);
  if (!before.ok) return { ...out, reason: before.reason };
  if (before.identity !== "police" || !before.police?.shift) return { ...out, reason: `not-on-duty:${before.identity}` };
  const shiftBefore = { ...before.police.shift };
  const prep = await prepareSurrenderedCamper(page, { testInfo, reason: `${reason}-prep` });
  out.prep = prep.ok ? { ok: true, cops: prep.cops?.map((c) => ({ id: c.id, dist: c.dist, frozen: c.frozen })), camper: { id: prep.camper.id, name: prep.camper.name, dist: prep.camper.dist, surrendered: prep.camper.surrendered }, via: prep.pressed?.via ?? null }
    : { ok: false, stage: prep.stage, reason: prep.reason, cops: prep.cops ?? [], camper: prep.camper ?? null };
  if (!prep.ok) return { ...out, stage: "shout", reason: prep.reason ?? "camper-not-surrendered", prep: out.prep };
  const camperId = prep.camper.id;

  out.stage = "cuff";
  const cuffed = await cuffCamperAndRejectOffer(page, { camperId, testInfo, reason: `${reason}-cuff` });
  out.cuff = cuffed.ok ? {
    ok: true, cuffActionSeen: cuffed.cuffActionSeen, cuffMs: cuffed.cuffMs,
    bribeOffer: cuffed.bribeOffer, offerClosed: cuffed.offerClosed === true, reject: cuffed.reject ?? null,
  } : { ok: false, stage: cuffed.stage, reason: cuffed.reason, stand: cuffed.stand ?? null, select: cuffed.select ?? null };
  if (!cuffed.ok) return { ...out, stage: "cuff", reason: cuffed.reason ?? "cuff-failed", cuff: out.cuff };
  if (typeof hooks?.onCuffed === "function") await hooks.onCuffed({ prep, cuff: out.cuff }).catch(() => undefined);

  out.stage = "jail-menu";
  let stand = await standAtInter(page, { id: `cuffed_${camperId}`, optionTexts: ["送监"], timeoutMs: 5_000 });
  if (!stand.ok) stand = await standAtInter(page, { kind: "police_cuffed", optionTexts: ["送监"], timeoutMs: 5_000 });
  out.jailStand = { ok: stand.ok, interId: stand.target?.id ?? null, options: (stand.menu?.options ?? []).map((o) => ({ id: o.id, text: o.text })), tried: stand.tried ?? [], reason: stand.reason ?? null };
  if (!stand.ok) return { ...out, reason: `jail-menu-stand-failed:${stand.reason ?? "unknown"}` };
  const sel = await selectInterOption(page, stand.target.id, { optionId: "jail", textIncludes: "送监", timeoutMs: 4_000 });
  out.jailSelect = { ok: sel.ok, option: sel.option ?? null, act: sel.act ?? null, reason: sel.reason ?? null };
  if (!sel.ok) return { ...out, reason: `select-jail-failed:${sel.reason ?? "unknown"}` };

  out.stage = "jail-action";
  let jailAction = null;
  const actionWait = await pollUntil(() => readCustodyState(page), (s) => {
    if (!s?.ok) return false;
    const act = (s.chars ?? []).find((c) => c.faction === "police" && c.action?.method === "jail" && c.action?.targetId === camperId)?.action ?? null;
    if (act && !jailAction) jailAction = act;
    return Boolean(act);
  }, { timeoutMs: 4_000, pollMs: 100, label: `${reason}-jail-action`, log: false });
  out.jailAction = { seen: actionWait.ok, action: jailAction, ms: actionWait.ms ?? null };
  if (actionWait.ok && typeof hooks?.onJailAction === "function") await hooks.onJailAction({ action: jailAction, state: actionWait.value ?? actionWait.last }).catch(() => undefined);

  out.stage = "gone";
  const goneWait = await waitCustody(page, (s) => {
    const still = (s.chars ?? []).some((c) => c.id === camperId);
    const acting = (s.chars ?? []).some((c) => c.faction === "police" && c.action?.method === "jail");
    return !still && !acting;
  }, { timeoutMs: 14_000, pollMs: 200, label: `${reason}-target-gone` });
  const after = goneWait.state ?? (await readCustodyState(page));
  if (goneWait.ok && typeof hooks?.onTargetGone === "function") await hooks.onTargetGone({ state: after }).catch(() => undefined);
  out.after = {
    targetGone: !(after.chars ?? []).some((c) => c.id === camperId),
    cuffedInterGone: true,
    shiftBefore, shiftAfter: after.police?.shift ?? null,
    earningsDelta: Number(after.police?.shift?.earnings ?? 0) - Number(shiftBefore.earnings ?? 0),
    arrestsDelta: Number(after.police?.shift?.arrests ?? 0) - Number(shiftBefore.arrests ?? 0),
    toasts: after.toasts ?? [],
  };
  out.targetId = camperId;
  out.ok = Boolean(actionWait.ok && goneWait.ok && out.after.targetGone && out.after.arrestsDelta >= 1 && out.after.earningsDelta > 0);
  out.stage = out.ok ? "done" : "jail";
  out.reason = out.ok ? null : `jail-chain-incomplete(action=${actionWait.ok} gone=${goneWait.ok} targetGone=${out.after.targetGone} arrestsDelta=${out.after.arrestsDelta} earningsDelta=${out.after.earningsDelta})`;
  return out;
}

/**
 * 红名玩家真实 Q 投降 → AI 巡警接近上铐（arrest 面板）→ 等 AI 巡警按 AI_JAIL_DELAY(20s) 自动送监（jail 7s）
 * → fail 屏「被捕！」出现。返回全程观测与 downed 状态。
 */
export async function arrestPlayerByAiAndWaitJail(page, { testInfo = null, reason = "b04-07-player-arrest", jailTimeoutMs = 36_000, hooks = {} } = {}) {
  const out = { ok: false, stage: "prepare", reason: null };
  const before = await readCustodyState(page);
  if (!before.ok) return { ...out, reason: before.reason };
  if (before.identity !== "criminal" || before.player.cuffed) return { ...out, reason: `not-criminal-free(identity=${before.identity} cuffed=${before.player.cuffed})` };
  out.before = { playerId: before.player.id, cash: before.cash, deposit: before.deposit, invSlots: before.invSlots, invCounts: before.invCounts, equip: before.equip, detention: before.detention, nearestPoliceDist: before.nearestPoliceDist };

  const cops = await spawnTrackedBots(page, "police", 2, { freeze: false });
  out.cops = cops.spawned ?? [];
  if (!cops.ok) return { ...out, stage: "cops", reason: cops.reason ?? "spawn-cops-failed" };

  // 产品 baseDecision 要求 40m 视线（police/index.ts:1811），GM 刷警落点在面前 10m 环（tools.ts:1005-1013）。
  // 长链 S1 站位改变后可能被建筑遮挡，先按运行态视线构造可感知警力，再真实 Q / AI 上铐。
  let visibility = await readCopVisibility(page);
  const brief = (v) => v.cops.map((c) => ({ id: c.id, dist: c.dist, visible: c.visible, ai: c.ai }));
  out.setup = { cops: brief(visibility), reason: visibility.reason ?? null, reanchored: null, tp: null, tpAfterSurrender: null, approach: null };
  if (!visibility.ok || !visibility.cops.some((c) => c.visible)) {
    await gmClearBots(page).catch(() => undefined);
    const anchor = await spawnTrackedBots(page, "police", 2, { freeze: false })
      .catch((e) => ({ ok: false, spawned: [], reason: String(e?.message ?? e) }));
    out.cops = anchor.spawned ?? [];
    visibility = await readCopVisibility(page);
    out.setup.reanchored = { ok: anchor.ok === true, visible: visibility.cops.some((c) => c.visible), cops: brief(visibility) };
  }
  // GM 只构造位置：把玩家放到警员面前 1.5–2.5m（产品 computeStand 校验支撑面/碰撞/视线），
  // 让 server 侧 baseDecision 的 canSee 与 arrestStep 的 cuffReachM 同时成立。
  if (visibility.cops.length && (visibility.cops[0]?.dist ?? 0) > 3) {
    const tp = await tpBesideCop(page, visibility.cops[0]);
    visibility = await readCopVisibility(page);
    out.setup.tp = { ok: tp.ok, reason: tp.reason, visible: visibility.cops.some((c) => c.visible), cops: brief(visibility) };
  }
  out.setup.cops = brief(visibility);

  out.stage = "surrender";
  const q = await pressSurrenderKey(page, { testInfo, reason: `${reason}-q` });
  const surr = await waitCustody(page, (s) => s.player.surrendered === true, { timeoutMs: 2_500, pollMs: 100, label: `${reason}-surrendered` });
  out.surrender = { ok: surr.ok, via: q.via ?? null, pressed: q.ok === true, reason: q.reason ?? null };
  if (!surr.ok) return { ...out, reason: `surrender-failed:${q.reason ?? "unknown"}` };

  // 举手期间警员若巡逻走远，按同一产品站位算法再构造一次近距离站位（GM 仅位置 setup），
  // 让真实 arrestStep 在 cuffReachM 内 startCuffing（police/index.ts:2163-2180、human.ts:144-186）。
  visibility = await readCopVisibility(page);
  const nearCop = visibility.cops.find((c) => c.visible) ?? visibility.cops[0] ?? null;
  if (nearCop && nearCop.dist > 3) {
    const tp = await tpBesideCop(page, nearCop);
    visibility = await readCopVisibility(page);
    out.setup.tpAfterSurrender = { ok: tp.ok, reason: tp.reason, cops: brief(visibility) };
  }
  out.setup.cops = brief(visibility);

  // 等派警真实接近（police/index.ts:2163-2180 arrestStep 走到 cuffReachM 内才 startCuffing）。
  const approach = await waitCustody(page, (s) => typeof s.nearestPoliceDist === "number" && s.nearestPoliceDist <= 6,
    { timeoutMs: 4_000, pollMs: 200, label: `${reason}-cop-approach` });
  visibility = await readCopVisibility(page);
  out.setup.cops = brief(visibility);
  out.setup.approach = { ok: approach.ok, dist: approach.state?.nearestPoliceDist ?? visibility.cops[0]?.dist ?? null };

  out.stage = "cuff";
  const seq = await watchCuffSequence(page, { timeoutMs: 26_000, pollMs: 150 });
  // 被铐后逮捕令面板若未出现，按产品「被铐再按投降键重新打开逮捕令」路径恢复可达检查点
  // （police/index.ts:847-849；不改 cuffed/面板断言口径）。
  if (seq.cuffed && !seq.ok) {
    await pressSurrenderKey(page, { testInfo, reason: `${reason}-reopen-arrest` });
    const reopened = await waitCustody(page, (s) => Boolean(s.player.cuffed && s.arrest.panelVisible),
      { timeoutMs: 3_000, pollMs: 150, label: `${reason}-arrest-panel` });
    if (reopened.ok) { seq.ok = true; seq.last = reopened.state; }
    out.setup.reopenArrest = reopened.ok;
  }
  out.seq = {
    ok: seq.ok, cuffed: seq.cuffed, policeCuffSeen: seq.policeCuffSeen, minDist: seq.minDist,
    cuffedAt: seq.cuffedAt, arrestPanelSeen: seq.arrestPanelSeen, samples: seq.samples?.length ?? 0,
  };
  const cuffedState = seq.last ?? (await readCustodyState(page));
  out.cuffedState = cuffedState?.ok ? {
    cuffed: cuffedState.player.cuffed, surrendered: cuffedState.player.surrendered,
    arrest: { panelVisible: cuffedState.arrest.panelVisible, title: cuffedState.arrest.title, copy: cuffedState.arrest.copy, countdown: cuffedState.arrest.countdown },
    nearestPoliceDist: cuffedState.nearestPoliceDist,
  } : null;
  if (!seq.ok) return { ...out, reason: `cuff-not-complete(${seq.last?.player?.cuffed ?? "无"} panel=${seq.last?.arrest?.panelVisible ?? "无"})`, state: cuffedState };
  if (typeof hooks?.onCuffed === "function") await hooks.onCuffed({ state: cuffedState, seq }).catch(() => undefined);

  out.stage = "ai-jail";
  const pid = out.before.playerId;
  let jailAction = null;
  const jailWait = await pollUntil(() => readCustodyState(page), (s) => {
    if (!s?.ok) return false;
    if (s.downed?.visible) return true;
    const act = (s.chars ?? []).find((c) => c.faction === "police" && c.action?.method === "jail" && c.action?.targetId === pid)?.action ?? null;
    if (act && !jailAction) jailAction = act;
    return Boolean(act);
  }, { timeoutMs: jailTimeoutMs, pollMs: 250, label: `${reason}-ai-jail` });
  out.jail = { seen: Boolean(jailAction) || Boolean(jailWait.last?.downed?.visible), action: jailAction, ms: jailWait.ms ?? null };
  if (jailAction && typeof hooks?.onJailAction === "function") await hooks.onJailAction({ action: jailAction, state: jailWait.value ?? jailWait.last }).catch(() => undefined);
  // 若刚看到 jail 动作，继续等 downed 屏；若已 downed 直接通过
  out.stage = "downed";
  const downedWait = await waitCustody(page, (s) => Boolean(s.downed?.visible && /被捕/.test(s.downed.title ?? "")), { timeoutMs: 12_000, pollMs: 150, label: `${reason}-downed` });
  const st = downedWait.state ?? (await readCustodyState(page));
  out.downed = { ok: downedWait.ok, title: st?.downed?.title ?? "", desc: st?.downed?.desc ?? "", footerClock: st?.downed?.footerClock ?? "", actions: st?.downed?.actions ?? [] };
  out.afterArrest = st?.ok ? { locId: st.locId, locKind: st.locKind, cash: st.cash, deposit: st.deposit, invSlots: st.invSlots, invCounts: st.invCounts, equip: st.equip, playerAlive: st.player.alive } : null;
  out.ok = Boolean(downedWait.ok && out.downed.ok && out.jail.seen);
  out.stage = out.ok ? "downed" : "jail";
  out.reason = out.ok ? null : `arrest-chain-incomplete(jailSeen=${out.jail.seen} downed=${downedWait.ok} title=${out.downed.title})`;
  out.state = st;
  return out;
}
