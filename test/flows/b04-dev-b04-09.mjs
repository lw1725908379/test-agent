/**
 * b04-dev-b04-09（ROW-224）专属 flow：红名行贿边界编排（全部存款 all-in / 余额不足 / AI 警接受与放行回旅馆）。
 *
 * 产品依据（D:/codes/redname @ e33eb722bb，只读；redname-server @ ad3966a 只读）：
 * - 行贿规则：core/systems/police/custodyState.ts:164-207（arrestView/nextBribeMin/bribeBlock：仅 bankOpen+deposit；
 *   金额须 BRIBE.step=10000 整数倍，或 allIn=BRIBE.remainder && amount===deposit 押上全部存款；!bankOpen||deposit<amount
 *   → NOTICE.bribeFunds「资金不足」；被拒后需加价且 3s 内不能再出价）。
 * - AI 巡警回应：core/systems/police/index.ts:776-824 offerBribe（amount<bribeDemand→refuseBribe toast「巡警拒绝了你的贿赂」；
 *   else bankTransact action="bribe" 扣存款→finishBribe）；custodySettlement.ts:186-210 bribeDemand；human.ts:593-612 finishBribe/
 *   confirmBribeExit；core/data/notices.ts:88-107（DOWN_SCREEN.bribeTitle「贿赂」、bribeEscaped「巡警 X 收下了 $X 买路钱…」）；
 *   ui/hudDowned.ts:242-255（bribe-exit）；net/host.ts:344-350 白名单；host.ts:2332-2337/2513/2290-2300（放行→motel identity free）。
 * - 面板 DOM：ui/panels/policeCustody.ts:54-160（arrest 面板按钮/滑块/金额输入 .rn-pc-amount-input/ledger rows/reason）。
 *
 * 复用 b04-dev-b04-06.mjs（readCustodyState/waitCustody/spawnTrackedBots/pressSurrenderKey/watchCuffSequence/clickUi/
 * clickDownedAction/waitArriveMotel）、env-init.mjs（reenterRoam）。GM 仅身份/刷警/清敌在 spec 负责，本模块不发物品/金钱。
 */
import { pollUntil } from "./poll.mjs";
import {
  readCustodyState, waitCustody, spawnTrackedBots, pressSurrenderKey, watchCuffSequence,
  clickUi, clickDownedAction, waitArriveMotel,
} from "./b04-dev-b04-06.mjs";
import { initTestEnv } from "./env-init.mjs";
import { closeIntro } from "./prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";

export const BRIBE_STEP = 10_000;
export const BRIBE_MAX = 1_500_000;
export const BRIBE_FUNDS_TEXT = "资金不足";
export const BRIBE_REFUSED_TEXT = "拒绝";

export const parseMoney = (text, re = /([\d,]+)/) => {
  const m = String(text ?? "").match(re);
  return m ? Number(String(m[1]).replace(/,/g, "")) : null;
};

export function readArrestBribeView(state) {
  const a = state?.arrest ?? {};
  const bribeText = a.bribe?.text ?? "";
  return {
    panelVisible: a.panelVisible === true,
    title: a.title ?? "",
    copy: a.copy ?? "",
    countdown: a.countdown ?? "",
    bribePresent: a.bribe?.present === true,
    bribeText,
    bribeAmount: parseMoney(bribeText, /\$?\s*([\d,]+)/),
    bribeDisabled: a.bribe?.disabled === true,
    surrenderText: a.surrender?.text ?? "",
    amountInput: a.amountInput ?? null,
    ledgerRows: a.ledgerRows ?? {},
    reasonTexts: a.reasonTexts ?? [],
    deposit: Number(state?.deposit ?? 0) || 0,
    cash: Number(state?.cash ?? 0) || 0,
    bankOpen: state?.bankOpen === true,
    panelText: (a.panelText ?? "").slice(0, 320),
  };
}

/** 红名玩家被 AI 巡警拦停上铐（arrest 面板），供后续行贿/余额不足观测。 */
export async function prepareRobberBribeRound(page, { testInfo = null, reason = "b04-09-bribe" } = {}) {
  const st0 = await readCustodyState(page);
  if (!st0.ok) return { ok: false, stage: "state", reason: st0.reason };
  if (st0.identity !== "criminal" || st0.player.cuffed) return { ok: false, stage: "identity", reason: `not-criminal-free(identity=${st0.identity} cuffed=${st0.player.cuffed})` };
  const cops = await spawnTrackedBots(page, "police", 2, { freeze: false });
  if (!cops.ok) return { ok: false, stage: "cops", reason: cops.reason ?? "spawn-cops-failed" };
  const q = await pressSurrenderKey(page, { testInfo, reason: `${reason}-q` });
  const surr = await waitCustody(page, (s) => s.player.surrendered === true, { timeoutMs: 2_500, pollMs: 100, label: `${reason}-surrendered` });
  if (!surr.ok) return { ok: false, stage: "surrender", reason: `surrender-failed:${q.reason ?? "unknown"}` };
  const seq = await watchCuffSequence(page, { timeoutMs: 26_000, pollMs: 150 });
  const state = seq.last ?? (await readCustodyState(page));
  if (!(seq.ok && state?.player?.cuffed && state?.arrest?.panelVisible)) {
    return { ok: false, stage: "cuff", reason: `cuff-not-complete(cuffed=${state?.player?.cuffed} panel=${state?.arrest?.panelVisible})`, state, seq: { cuffed: seq.cuffed, minDist: seq.minDist, samples: seq.samples?.length ?? 0 } };
  }
  return {
    ok: true, stage: "cuffed",
    cops: (cops.spawned ?? []).map((c) => ({ id: c.id, dist: c.dist })),
    via: q.via ?? null,
    seq: { cuffed: seq.cuffed, policeCuffSeen: seq.policeCuffSeen, minDist: seq.minDist, samples: seq.samples?.length ?? 0 },
    state,
  };
}

/** 在 arrest 面板真实输入金额（.rn-pc-amount-input fill + Tab），读回按钮金额是否同步。 */
export async function setArrestAmount(page, amount) {
  try {
    const loc = page.locator('#ui .panel[data-panel="arrest"] .rn-pc-amount-input').first();
    await loc.waitFor({ state: "visible", timeout: 1_600 });
    await loc.fill(String(amount), { timeout: 1_600 });
    await loc.press("Tab").catch(() => undefined);
  } catch (err) {
    return { ok: false, reason: `amount-input:${String(err?.message ?? err).slice(0, 120)}` };
  }
  await page.waitForTimeout(260).catch(() => undefined);
  const st = await readCustodyState(page);
  const view = readArrestBribeView(st);
  const inputDigits = String(st?.arrest?.amountInput?.value ?? "").replace(/[^\d]/g, "");
  const ok = Number(view.bribeAmount) === Number(amount) || Number(inputDigits) === Number(amount);
  return { ok, view, state: st, buttonText: view.bribeText, inputValue: st?.arrest?.amountInput?.value ?? null, reason: ok ? null : `button-amount-mismatch(${view.bribeText})` };
}

/** 真实点击 arrest 面板「贿赂 $X」按钮。 */
export async function clickBribeButton(page, { timeoutMs = 3_000 } = {}) {
  return clickUi(page, '#ui .panel[data-panel="arrest"] [data-role="bribe"]', { timeoutMs });
}

/** 走产品命令直接出价（与面板 onBribe 同一 g.act("police.offerBribe")），带 ack 回调捕获拒绝串。 */
export async function commandOfferBribe(page, amount) {
  return page.evaluate((amt) => new Promise((resolve) => {
    const g = window.__game;
    const t0 = Date.now();
    let done = false;
    const fin = (p) => { if (done) return; done = true; resolve({ ...p, ms: Date.now() - t0 }); };
    try {
      const ret = g.act("police.offerBribe", { amount: amt }, (ack) => fin({ ack: ack == null ? null : String(ack), ret: typeof ret === "string" ? ret : null }));
      // 单机 LocalLink：同步返回错误串且 ack 已同步回调；联机 submit：ret=null，等 ack
      if (typeof ret === "string" && ret) fin({ ack: ret, ret });
      else setTimeout(() => fin({ ack: "ack-timeout", ret: ret == null ? null : String(ret) }), 4_000);
    } catch (e) {
      fin({ ack: null, ret: null, reason: String(e?.message ?? e).slice(0, 140) });
    }
  }), amount).catch((e) => ({ ack: null, ret: null, reason: String(e?.message ?? e).slice(0, 140) }));
}

/** 等本次出价结果：downed 屏（成交）或 fresh toast（拒绝/资金不足/冷却等）。 */
export async function waitBribeOutcome(page, { toastsBefore = [], timeoutMs = 4_800, pollMs = 150 } = {}) {
  const seen = new Set(toastsBefore ?? []);
  const wait = await pollUntil(() => readCustodyState(page), (s) => {
    if (!s?.ok) return false;
    if (s.downed?.visible) return true;
    const fresh = (s.toasts ?? []).filter((t) => !seen.has(t));
    return fresh.some((t) => /拒绝|被拒|资金不足|无法|稍候|过期|等待|已出价|冷却|金额须|加不上价/.test(t));
  }, { timeoutMs, pollMs, label: "b04-09-bribe-outcome", log: false });
  const state = wait.value ?? wait.last ?? (await readCustodyState(page));
  const freshToasts = (state?.toasts ?? []).filter((t) => !seen.has(t));
  return {
    accepted: state?.downed?.visible === true,
    state, freshToasts, downed: state?.downed ?? null, ms: wait.ms ?? null,
  };
}

/** 成交后读回执→点击 bribe-exit→等加载回旅馆；可选 onDowned/onArrived 截图钩子。 */
export async function completeBribeExit(page, { testInfo = null, reason = "b04-09-exit", hooks = {} } = {}) {
  const st = await readCustodyState(page);
  if (!st?.downed?.visible) return { ok: false, reason: "no-bribe-downed", state: st };
  const desc = String(st.downed.desc ?? "");
  const receipt = {
    title: st.downed.title ?? "",
    desc,
    actions: st.downed.actions ?? [],
    receiptAmount: parseMoney(desc, /收下了\s*\$?\s*([\d,]+)/),
    officer: (desc.match(/巡警\s*([^\s]+)\s*收下了/)?.[1] ?? null),
  };
  if (typeof hooks.onDowned === "function") await hooks.onDowned({ state: st, receipt }).catch(() => undefined);
  const click = await clickDownedAction(page, "bribe-exit", { timeoutMs: 3_500 });
  if (!click.ok) return { ok: false, reason: `bribe-exit-click:${click.reason ?? "unknown"}`, receipt, click, state: st };
  const arrival = await waitArriveMotel(page, { timeoutMs: 55_000 });
  if (typeof hooks.onArrived === "function") await hooks.onArrived({ arrival }).catch(() => undefined);
  return {
    ok: arrival.ok, receipt, click, state: st,
    arrival: {
      ok: arrival.ok, loadingSeen: arrival.loadingSeen === true, ms: arrival.ms ?? null, reason: arrival.reason ?? null,
      locId: arrival.state?.locId ?? null, locKind: arrival.state?.locKind ?? null, identity: arrival.state?.identity ?? null,
      alive: arrival.state?.player?.alive === true, cuffed: arrival.state?.player?.cuffed === true, surrendered: arrival.state?.player?.surrendered === true,
      cash: Number(arrival.state?.cash ?? 0) || 0, deposit: Number(arrival.state?.deposit ?? 0) || 0,
      invCounts: arrival.state?.invCounts ?? {}, equip: arrival.state?.equip ?? null,
    },
  };
}

/**
 * 一次红名行贿尝试编排：
 * mode: "ui-default"（真实点默认金额；可 retryOnReject 逐档加价≤3 次，每次 +10000 不超过 deposit）
 *       | "all-in"（金额=min(deposit,1.5M)，真实填输入框；UI 未同步则回退产品命令）
 *       | "ui-set"（指定 amount，真实填输入框后点击；failure→command）
 *       | "command"（直接产品命令 offerBribe，用于余额不足 ack 观测/拒绝）
 * preCommand: 可选 {amount} 在正式出价前先发一次产品命令（0282 余额不足：>deposit 期望 ack 资金不足，不改状态）。
 */
export async function executeRobberBribe(page, {
  testInfo = null, reason = "b04-09", mode = "ui-default", amount = null, preCommand = null,
  retryOnReject = 0, hooks = {},
} = {}) {
  const out = { ok: false, stage: "prepare", reason: null, mode, attempts: [] };
  const round = await prepareRobberBribeRound(page, { testInfo, reason });
  out.round = { ok: round.ok, stage: round.stage, reason: round.reason ?? null, cops: round.cops ?? [], via: round.via ?? null, seq: round.seq ?? null };
  if (!round.ok) return { ...out, stage: round.stage, reason: round.reason ?? "round-failed" };

  let state = round.state;
  let view = readArrestBribeView(state);
  out.view = view;
  out.before = { deposit: Number(state.deposit ?? 0) || 0, cash: Number(state.cash ?? 0) || 0, equip: state.equip, invCounts: state.invCounts ?? {} };
  if (typeof hooks.onArrestOpen === "function") await hooks.onArrestOpen({ view, state }).catch(() => undefined);

  if (preCommand && Number.isFinite(Number(preCommand.amount))) {
    const toastsBefore = state.toasts ?? [];
    const cmd = await commandOfferBribe(page, Number(preCommand.amount));
    await page.waitForTimeout(550).catch(() => undefined);
    const st2 = await readCustodyState(page);
    const fresh = (st2?.toasts ?? []).filter((t) => !(toastsBefore ?? []).includes(t));
    out.preCommand = {
      amount: Number(preCommand.amount), cmd, fresh,
      state: {
        cuffed: st2?.player?.cuffed === true, surrendered: st2?.player?.surrendered === true,
        deposit: Number(st2?.deposit ?? 0) || 0, cash: Number(st2?.cash ?? 0) || 0,
        downed: st2?.downed?.visible === true, arrestPanel: st2?.arrest?.panelVisible === true,
        bribeText: st2?.arrest?.bribe?.text ?? "", bribeDisabled: st2?.arrest?.bribe?.disabled === true,
        reasonTexts: st2?.arrest?.reasonTexts ?? [],
      },
    };
    state = st2;
    view = readArrestBribeView(state);
  }

  let plannedAmount = null;
  if (mode === "all-in") plannedAmount = Math.min(BRIBE_MAX, Number(out.before.deposit) || 0);
  else if (mode === "ui-set" || mode === "command") plannedAmount = Number(amount);
  else plannedAmount = Number(view.bribeAmount) || 0;
  if (!(plannedAmount > 0)) return { ...out, stage: "amount", reason: `amount-not-positive(mode=${mode} deposit=${out.before.deposit} bribeText=${view.bribeText})` };

  const maxAttempts = Math.max(1, 1 + Math.max(0, Number(retryOnReject) || 0));
  let curAmount = plannedAmount;
  let accepted = null;
  for (let i = 0; i < maxAttempts; i += 1) {
    const att = { attempt: i + 1, amount: curAmount, via: null, click: null, cmd: null, setAmount: null, outcome: null };
    view = readArrestBribeView(await readCustodyState(page));
    let useUi = false;
    if (mode === "command") {
      useUi = false;
    } else if (Number(view.bribeAmount) === Number(curAmount) && i === 0) {
      useUi = true;
    } else if (Number(view.bribeAmount) === Number(curAmount)) {
      useUi = true;
    } else {
      const setRes = await setArrestAmount(page, curAmount);
      att.setAmount = { ok: setRes.ok, buttonText: setRes.buttonText ?? null, inputValue: setRes.inputValue ?? null, reason: setRes.reason ?? null };
      useUi = setRes.ok === true;
      if (setRes.ok) view = setRes.view ?? view;
    }
    att.via = useUi ? "ui-click" : "command";
    if (typeof hooks.onAmountReady === "function") await hooks.onAmountReady({ attempt: i + 1, amount: curAmount, via: att.via, view, setAmount: att.setAmount }).catch(() => undefined);
    const toastBaseline = (await readCustodyState(page)).toasts ?? [];
    if (useUi) {
      const click = await clickBribeButton(page);
      att.click = { ok: click.ok, reason: click.reason ?? null };
      if (!click.ok) {
        att.outcome = { accepted: false, freshToasts: [], ms: 0, clickFailed: true };
        out.attempts.push(att);
        break;
      }
    } else {
      att.cmd = await commandOfferBribe(page, curAmount);
    }
    const outcome = await waitBribeOutcome(page, { toastsBefore: toastBaseline, timeoutMs: mode === "command" ? 1_500 : 5_500 });
    att.outcome = { accepted: outcome.accepted, freshToasts: outcome.freshToasts, ms: outcome.ms ?? null };
    out.attempts.push(att);
    if (outcome.accepted) {
      accepted = { state: outcome.state, amount: curAmount, via: att.via, attempt: att };
      break;
    }
    // 未成交：若是被拒且还有重试额度 → 逐档加价（+step，不超过 min(deposit,1.5M)；并等 retrySec 后重试）
    const refused = (outcome.freshToasts ?? []).some((t) => /拒绝|被拒/.test(t));
    const nextAmount = Math.min(Number(out.before.deposit) || 0, BRIBE_MAX, curAmount + BRIBE_STEP);
    if (!refused || i + 1 >= maxAttempts || !(nextAmount > curAmount)) {
      break;
    }
    await page.waitForTimeout(3_400).catch(() => undefined);
    curAmount = nextAmount;
  }

  const lastOutcome = out.attempts[out.attempts.length - 1]?.outcome ?? null;
  if (!accepted) {
    // 给拒绝后的 openArrest 面板重渲染留一个节拍，再读面板禁用原因
    await page.waitForTimeout(320).catch(() => undefined);
    const stEnd = await readCustodyState(page);
    out.afterReject = {
      amounts: out.attempts.map((a) => ({ amount: a.amount, via: a.via, fresh: a.outcome?.freshToasts ?? [], cmdAck: a.cmd?.ack ?? null, cmdRet: a.cmd?.ret ?? null, setAmount: a.setAmount ?? null })),
      freshToasts: lastOutcome?.freshToasts ?? [],
      state: {
        cuffed: stEnd?.player?.cuffed === true, surrendered: stEnd?.player?.surrendered === true,
        deposit: Number(stEnd?.deposit ?? 0) || 0, cash: Number(stEnd?.cash ?? 0) || 0,
        downed: stEnd?.downed?.visible === true, arrestPanel: stEnd?.arrest?.panelVisible === true,
        bribeText: stEnd?.arrest?.bribe?.text ?? "", bribeDisabled: stEnd?.arrest?.bribe?.disabled === true,
        reasonTexts: stEnd?.arrest?.reasonTexts ?? [],
      },
    };
    out.stage = "rejected";
    out.reason = `bribe-not-accepted(mode=${mode} attempts=${JSON.stringify(out.afterReject.amounts).slice(0, 220)} state=${JSON.stringify(out.afterReject.state).slice(0, 220)})`;
    return out;
  }

  out.accepted = { amount: accepted.amount, via: accepted.via, attempt: accepted.attempt?.attempt ?? 1 };
  if (typeof hooks.onAccepted === "function") await hooks.onAccepted({ state: accepted.state }).catch(() => undefined);
  const exitRes = await completeBribeExit(page, { testInfo, reason: `${reason}-exit`, hooks: { onDowned: hooks.onDowned, onArrived: hooks.onArrived } });
  out.exit = exitRes;
  const receiptAmount = exitRes.receipt?.receiptAmount ?? null;
  const depositAfter = Number(exitRes.arrival?.deposit ?? 0) || 0;
  out.verify = {
    amountUsed: accepted.amount,
    receiptAmount,
    receiptMatches: receiptAmount === accepted.amount,
    depositBefore: out.before.deposit,
    depositAfter,
    depositDelta: (Number(out.before.deposit) || 0) - depositAfter,
    depositDeltaMatches: ((Number(out.before.deposit) || 0) - depositAfter) === accepted.amount,
    cashUnchanged: Number(exitRes.state?.cash ?? 0) === Number(out.before.cash ?? 0) && Number(exitRes.arrival?.cash ?? 0) === Number(out.before.cash ?? 0),
    receiptTextOk: /贿赂/.test(exitRes.receipt?.title ?? "") && /收下了/.test(exitRes.receipt?.desc ?? "") && /背包物品与装备均已保留/.test(exitRes.receipt?.desc ?? ""),
    arrivalOk: Boolean(exitRes.ok && exitRes.arrival?.locId === "motel" && exitRes.arrival?.alive && !exitRes.arrival?.cuffed && !exitRes.arrival?.surrendered),
  };
  out.ok = Boolean(exitRes.ok && out.verify.receiptMatches && out.verify.receiptTextOk && out.verify.depositDeltaMatches && out.verify.cashUnchanged && out.verify.arrivalOk);
  out.stage = out.ok ? "done" : "verify";
  out.reason = out.ok ? null : `bribe-verify-failed(${JSON.stringify(out.verify).slice(0, 260)})`;
  return out;
}

/** 从旅馆（motel）经产品 travel 归一回迈阿密 roam 并归一输入；返回状态。 */
export async function reenterRoam(page, { testInfo = null, why = "b04-09-reenter" } = {}) {
  const init = await initTestEnv(page, "roam", { force: false, ensureOnFoot: true, testInfo, why }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (init.ok) {
    await closeIntro(page).catch(() => undefined);
    await ensureInput(page, { timeoutMs: 6_500 }).catch(() => ({ ok: false }));
  }
  const state = await readCustodyState(page);
  return { ok: Boolean(init.ok && state?.ok && state.locKind === "city"), init: { ok: init.ok === true, reason: init.reason ?? null, ms: init.scene?.ms ?? null }, state };
}
