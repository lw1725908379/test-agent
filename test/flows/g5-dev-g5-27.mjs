/**
 * g5-dev-g5-27：ROW-337（联机抄家：同据点房主在线时发起入侵 / 破门后入室搜取并对账 / 480 秒通行期内尝试修复）专属 flow。
 *
 * 复用：g5-dev-g5-15（readOnlineProbeContext/readSecondAccountCapability）、g3-dev-g3-01（ensureOwnPlotAndHome/enterOwnSettlement/
 * openOwnBuildingPanel/closeBuildingPanel/closeVisiblePanels）、b09-dev-b09-06（closeAllVisiblePanels）、poll。
 *
 * 产品源码（只读 D:/codes/redname 当前工作树；D:/codes/redname-server @ ad3966a）：
 * - 当前原生联机主路径：home 外墙保险丝盒 → render/homeFuseInteraction.ts:104-210 resolveHomeFuseMenu/useHomeFuse →
 *   shared/dictionaries/home-fuse-interact-ui.json（stranger 破坏 12s auto 最高档解码器/owner 修理 3s；通行期置灰 🔒 倒计时/fallback 破门通行期间无法修复）→
 *   realm-ui/homeRepair.ts:45-108 beginHomeAction → scene property 帧 → server/gamesvr/room.ts:3213-3252 runHomeProperty →
 *   server/gamesvr/homeAction.ts:46-95 → custody.property → services/economy/internal/service/estate/security.go（breach/repair/take_*）：
 *   breach 扣 1 解码器、Damage+=power、RaidUntil=now+1h，defense==0→Until=now+480000（480s 通行期）；repair 仅 tenant 且 Damage!=0&&now>=Until→清零。
 *   场景投影 server/gamesvr/estates.ts:88-146,160-270：breach/accessUntilH/accessUntilMs/repairUntilMs/breachDoorsOpen。
 * - 旧/面板路径：ui/panels/buildingBoard.ts:136-165 安保页入侵 → g.act("base.decoder") → sharedRaid.ts:11-50 decodeSharedHome
 *   （raidTarget 要求同据点在线房主 seat；否则「需房主在本据点在线时才能攻击其建筑」）；但原生 externalCycle settlement room.ts:4390-4392
 *   对非 NATIVE_BASE_COMMANDS 的 base.* 直接 toast「请使用地块安保或工作台操作」，故原生主路径为 home fuse property；单号只做自宅 base.decoder 只读拒绝探针。
 * - 回执：raidReceipts.ts:30-43 saveRaid 写双端 player.raidReceipts + target.base.raidLog；realmInteraction/baseBuilding 从 g.p.raidReceipts 展示；
 *   原生 economy ApplySceneSecurity 当前未见回执写入/投影（双号回归实测确认，不假设）。
 *
 * 约束：双号硬前置（房主在线同据点 + 攻方持解码器）→ 三行 state skip；单号仅自有据点/自宅 owner 安保页/自宅 base.decoder 拒绝探针，
 * 不伪造入侵/破门/修复/对账；无 gm 刷敌/给道具/给钱；自宅 base.decoder 在任何模式均于变更前被拒（本地「不能攻击自己的建筑」/
 * 原生聚居地「请使用地块安保或工作台操作」/旧共享主机「需房主在本据点在线时才能攻击其建筑」）。
 */
import { pollUntil } from "./poll.mjs";
import { readOnlineProbeContext, readSecondAccountCapability } from "./g5-dev-g5-15.mjs";
import {
  ensureOwnPlotAndHome, enterOwnSettlement, openOwnBuildingPanel, closeBuildingPanel, closeVisiblePanels,
} from "./g3-dev-g3-01.mjs";
import { closeAllVisiblePanels } from "./b09-dev-b09-06.mjs";

const clip = (v, n = 300) => String(v ?? "").slice(0, n);
const callHook = async (hooks, name, payload) => {
  if (!hooks || typeof hooks[name] !== "function") return;
  await hooks[name](payload).catch(() => undefined);
};

export { readOnlineProbeContext, readSecondAccountCapability, closeVisiblePanels, closeAllVisiblePanels };

/** 读联机自有据点/住宅/安防/回执/银行/解码器只读权威状态（兼容 remote sharedEstates 投影与本地 fields）。 */
export async function readHomeRaidState(page) {
  return page.evaluate(() => {
    const root = window.__game ?? null;
    const g = root?.link?.g ?? root;
    if (!root || !g) return { ok: false, reason: "no-game" };
    const l = g.loc ?? null;
    const p = g.p ?? null;
    if (!l || !p) return { ok: false, reason: "no-scene" };
    const base = g.s?.sys?.base ?? null;
    const plots = base?.plots ?? null;
    let snap = null;
    try { snap = g.backend?.session?.snapshot?.() ?? null; } catch { snap = null; }
    const selfOpenid = g.realm?.openid ?? g.openid ?? snap?.openid ?? null;
    const homeState = p.onlineHomestead ?? null;
    let plotId = homeState?.plotId ?? g.profile?.sys?.homes?.plotId ?? null;
    if (!plotId && plots && selfOpenid) {
      for (const k of Object.keys(plots)) {
        if (plots[k] && plots[k].tenant === selfOpenid) { plotId = k; break; }
      }
    }
    const land = plotId && plots ? (plots[plotId] ?? null) : null;
    const src = (land && Array.isArray(land.buildings) ? land.buildings : (Array.isArray(homeState?.base?.buildings) ? homeState.base.buildings : []));
    const buildings = src.map((b) => ({
      uid: b.uid ?? null, item: b.item ?? null, ledgerSlot: b.ledgerSlot ?? null, slot: b.slot ?? null,
      breach: Number(b.breach ?? 0) || 0,
      accessUntilH: Number.isFinite(Number(b.accessUntilH)) ? Number(b.accessUntilH) : null,
      accessUntilMs: Number.isFinite(Number(b.accessUntilMs)) ? Number(b.accessUntilMs) : null,
      repairUntilMs: Number.isFinite(Number(b.repairUntilMs)) ? Number(b.repairUntilMs) : null,
      breachDoorsOpen: b.breachDoorsOpen === true,
      raidParticipants: Array.isArray(b.raidParticipants) ? b.raidParticipants.slice(0, 6) : null,
      alarm: b.alarm ?? null,
      extraAlarms: Array.isArray(b.extraAlarms) ? b.extraAlarms.filter(Boolean).slice(0, 4) : [],
      fuses: Array.isArray(b.fuses) ? b.fuses.filter(Boolean).slice(0, 12) : [],
      benches: (Array.isArray(b.benches) ? b.benches : []).map((bn) => ({
        item: bn.item ?? null,
        jobs: (Array.isArray(bn.jobs) ? bn.jobs : []).map((j) => ({ kind: j.kind ?? null, input: j.input ?? null, output: j.output ?? null, remaining: Number(j.remaining ?? 0) || 0 })),
        dirty: Number(bn.dirty ?? 0) || 0, clean: Number(bn.clean ?? 0) || 0, active: bn.active === true,
      })),
    }));
    const homeB = buildings.find((b) => b.ledgerSlot === "home" || b.ledgerSlot === "main") ?? buildings[0] ?? null;
    const invCounts = {};
    for (const s of (p.inv?.slots ?? [])) if (s && s.id) invCounts[s.id] = (invCounts[s.id] ?? 0) + (Number(s.n) || 0);
    const decoders = {
      decoder_common: Number(invCounts.decoder_common ?? 0) || 0,
      decoder_epic: Number(invCounts.decoder_epic ?? 0) || 0,
      decoder_legendary: Number(invCounts.decoder_legendary ?? 0) || 0,
    };
    const receipts = Array.isArray(p.raidReceipts) ? p.raidReceipts : null;
    const vis = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 2 && r.height > 2;
    };
    return {
      ok: true,
      remote: Boolean(g.remote), hosted: Boolean(g.hosted), externalCycle: Boolean(g.externalCycle),
      hasServer: Boolean(g.hasServer),
      locId: l.def?.id ?? null, locKind: l.def?.kind ?? null, locName: l.def?.name ?? null,
      identity: p.identity ?? null, selfOpenid: selfOpenid ? String(selfOpenid) : null,
      plotId, tenant: land?.tenant ?? null,
      selfTenant: Boolean(selfOpenid && land?.tenant === selfOpenid),
      plotVersion: land?.version ?? null,
      raidLockUntilH: Number.isFinite(Number(land?.raidLockUntilH)) ? Number(land.raidLockUntilH) : null,
      clockH: Number.isFinite(Number(g.clockH)) ? Number(g.clockH) : null,
      home: homeB, homeCount: buildings.length, buildings,
      decoders, decoderTotal: decoders.decoder_common + decoders.decoder_epic + decoders.decoder_legendary,
      cash: Number(p.cash ?? 0) || 0, deposit: Number(p.deposit ?? 0) || 0,
      raidReceipts: {
        present: receipts !== null, count: receipts ? receipts.length : 0,
        last: receipts && receipts.length ? { result: receipts[receipts.length - 1]?.result ?? null, losses: receipts[receipts.length - 1]?.losses ?? [] } : null,
      },
      raidLogCount: Array.isArray(base?.raidLog) ? base.raidLog.length : 0,
      player: {
        x: Math.round(Number(l.player?.x ?? 0) * 10) / 10,
        z: Math.round(Number(l.player?.z ?? 0) * 10) / 10,
        y: Math.round(Number(l.player?.y ?? 0) * 10) / 10,
      },
      panels: [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset?.panel ?? ""),
    };
  }).catch((e) => ({ ok: false, reason: `eval-error:${String(e?.message ?? e).slice(0, 140)}` }));
}

/** 准备自有据点住宅只读探测环境：ensureOwnPlotAndHome（无地块时 GM rent1 setup）→ enterOwnSettlement → 等 home 投影。 */
export async function prepareOwnHomeProbeEnv(page, { summary = null, testInfo = null, reason = "g5-27", why = "G5" } = {}) {
  const out = { ok: false, stage: "plot", reason: null, settlementId: null, plotId: null, homeUid: null, own: null, enter: null, state: null };
  const own = await ensureOwnPlotAndHome(page, { summary, testInfo, why }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 160), state: null }));
  out.own = { ok: own?.ok === true, reason: own?.reason ?? null, plotId: own?.state?.plotId ?? null, settlementId: own?.state?.settlementId ?? null };
  if (!own?.ok) { out.reason = `own-plot-home:${own?.reason ?? "unavailable"}`; return out; }
  out.settlementId = own.state.settlementId;
  out.plotId = own.state.plotId;
  const enter = await enterOwnSettlement(page, out.settlementId, { testInfo, why: `${why}:enter`, timeoutMs: 120_000 })
    .catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 160) }));
  out.enter = { ok: enter?.ok === true, how: enter?.how ?? null, locId: enter?.locId ?? null, reason: enter?.reason ?? null };
  if (!enter?.ok) { out.stage = "enter"; out.reason = `enter-settlement:${enter?.reason ?? "failed"}`; return out; }
  const targetLoc = `settlement:${out.settlementId}`;
  const wait = await pollUntil(() => readHomeRaidState(page), (s) => Boolean(s?.ok && s.locId === targetLoc && s.locKind === "settlement" && s.home && s.homeCount > 0), {
    timeoutMs: 12_000, pollMs: 200, label: `${reason}:home-ready`, log: false,
  });
  const st = wait.value ?? wait.last ?? (await readHomeRaidState(page));
  out.state = st;
  out.homeUid = st?.home?.uid ?? null;
  if (!wait.ok || !st?.ok || st.locId !== targetLoc || !st.home) {
    out.stage = "state";
    out.reason = `home-not-ready(locId=${st?.locId ?? "null"} home=${st?.home ? st.home.uid : "null"} homeCount=${st?.homeCount ?? 0})`;
    return out;
  }
  out.stage = "done";
  out.ok = true;
  out.reason = null;
  return out;
}

/** 房主安保页只读探测：真实站位 basepanel + ctl.interact 选「安保」→ 读 building 面板（pageAttr/primary/bodyText/raidLog 文本）。 */
export async function probeOwnerSecurityPanel(page, { uid = null, testInfo = null, reason = "g5-27-panel", hooks = null } = {}) {
  const state0 = await readHomeRaidState(page);
  if (!state0?.ok) return { ok: false, stage: "state", reason: state0?.reason ?? "state-unavailable", state: state0 };
  const targetUid = uid ?? state0.home?.uid ?? null;
  if (!targetUid) return { ok: false, stage: "state", reason: "no-home-uid", state: state0 };
  const opened = await openOwnBuildingPanel(page, { option: "use", uid: targetUid, testInfo, reason: `${reason}:open`, timeoutMs: 10_000 })
    .catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 160) }));
  if (!opened?.ok) return { ok: false, stage: opened?.stage ?? "panel", reason: opened?.reason ?? "panel-not-open", opened, state: state0 };
  const panel = opened.panel ?? null;
  const res = {
    ok: Boolean(panel?.open === true && panel?.pageAttr === "security"),
    stage: "done", reason: null, uid: targetUid,
    opened: { ok: true, contentReady: opened.contentReady === true, stand: opened.stand ?? null, menuOk: Boolean(opened.menu) },
    panel: panel ? {
      open: panel.open === true, pageAttr: panel.pageAttr ?? "", title: panel.title ?? "", eyebrow: panel.eyebrow ?? "",
      hint: panel.hint ?? "", primary: panel.primary ?? null, stats: panel.stats ?? [],
      sections: (panel.sections ?? []).map((s) => ({ id: s.id ?? "", title: s.title ?? "", meta: s.meta ?? "", tiles: (s.tiles ?? []).slice(0, 8) })),
      actionGroups: (panel.actionGroups ?? []).map((g) => ({ id: g.id ?? "", title: g.title ?? "", buttons: (g.buttons ?? []).slice(0, 8) })),
      paneTexts: (panel.paneTexts ?? []).slice(0, 6),
      bodyText: panel.bodyText ?? "",
    } : null,
    stateBefore: state0,
  };
  if (!res.ok) { res.stage = "panel"; res.reason = `panel-not-security(open=${panel?.open ?? false} page=${panel?.pageAttr ?? "无"})`; }
  await callHook(hooks, "onOpen", res);
  return res;
}

export { closeBuildingPanel as closeOwnerPanel };

/** 读当前可见 toast/subtitle 文本（只读，用于命令类探针捕获服务端提示）。 */
export async function readToastTexts(page) {
  return page.evaluate(() => {
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const vis = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 2 && r.height > 2;
    };
    const toastRoot = document.querySelector(".hud-toasts") ?? document.querySelector('[data-rn-component="toast-stack"]');
    const list = [...(toastRoot?.children ?? [])].filter(vis).map(tx).filter(Boolean);
    const subRoot = document.querySelector('[data-rn-component="subtitles-bar"]');
    const subs = subRoot ? [...subRoot.querySelectorAll(".rn-pc-subtitles-bar-line")].filter(vis).map(tx).filter(Boolean) : [];
    return [...new Set([...subs, ...list])].slice(-10);
  }).catch(() => []);
}

const KNOWN_REJECT_RE = /需房主在本据点在线时才能攻击其建筑|请使用地块安保或工作台操作|不能攻击自己的建筑|无法安装解码器|请靠近仍可破解的安保面板|建筑已被攻破|当前没有操作权限|联机暂不支持这个操作|现在无法操作|请先到目标地块/;

/**
 * 自宅 base.decoder 只读拒绝探针（替代单号无法构造的第二账号入侵）：g.act("base.decoder",{plot,uid,id}) →
 * 捕获同步返回/ack/新 toast → 回读解码器计数与住宅/银行/回执状态（任何模式都在变更前被拒，不消耗解码器）。
 */
export async function probeBaseDecoderRejected(page, { plot = null, uid = null, item = "decoder_common", command = "base.decoder", args = null, testInfo = null, reason = "g5-27-decoder", waitMs = 1_600 } = {}) {
  const before = await readHomeRaidState(page);
  if (!before?.ok) return { ok: false, stage: "state", reason: before?.reason ?? "state-unavailable", before };
  const targetPlot = plot ?? before.plotId ?? null;
  const targetUid = uid ?? before.home?.uid ?? null;
  if (!targetPlot || !targetUid) return { ok: false, stage: "state", reason: `missing-target(plot=${targetPlot ?? "null"} uid=${targetUid ?? "null"})`, before };
  const toastsBefore = await readToastTexts(page);
  const call = await page.evaluate(({ plot, uid, item, command, args }) => new Promise((resolve) => {
    const root = window.__game ?? null;
    const g = root?.link?.g ?? root;
    if (!g || typeof g.act !== "function") { resolve({ ok: false, ret: "no-game-act", ack: null, err: "no-game-act" }); return; }
    let done = false;
    let ack = null;
    const finish = (x) => { if (done) return; done = true; resolve(x); };
    try {
      const ret = g.act(command, args ?? { plot, uid, id: item }, (r) => { ack = r == null ? null : String(r); });
      setTimeout(() => finish({ ok: true, ret: typeof ret === "string" ? ret : null, ack, err: null }), 320);
    } catch (e) {
      finish({ ok: false, ret: null, ack, err: String(e?.message ?? e).slice(0, 160) });
    }
  }), { plot: targetPlot, uid: targetUid, item, command, args }).catch((e) => ({ ok: false, ret: null, ack: null, err: String(e?.message ?? e).slice(0, 140) }));
  let added = [];
  const started = Date.now();
  while (Date.now() - started < waitMs) {
    const nowToasts = await readToastTexts(page);
    added = nowToasts.filter((t) => !toastsBefore.includes(t));
    if (added.length) break;
    await page.waitForTimeout(120).catch(() => undefined);
  }
  const waitSettle = await pollUntil(() => readHomeRaidState(page), (s) => Boolean(s?.ok), { timeoutMs: 1_500, pollMs: 120, label: `${reason}:state`, log: false });
  const after = waitSettle.value ?? (await readHomeRaidState(page));
  const message = String(call?.ret ?? call?.ack ?? added[0] ?? call?.err ?? "").trim();
  const decUnchanged = JSON.stringify(before.decoders) === JSON.stringify(after?.decoders ?? null);
  const homeBefore = before.home ?? {};
  const homeAfter = after?.home ?? {};
  const homeUnchanged = Boolean(
    homeBefore.uid === homeAfter.uid && homeBefore.item === homeAfter.item
    && Number(homeBefore.breach ?? 0) === Number(homeAfter.breach ?? 0)
    && Number(homeBefore.accessUntilH ?? 0) === Number(homeAfter.accessUntilH ?? 0)
    && homeBefore.breachDoorsOpen === homeAfter.breachDoorsOpen
  );
  const moneyUnchanged = Number(before.cash) === Number(after?.cash ?? NaN) && Number(before.deposit) === Number(after?.deposit ?? NaN);
  const receiptsUnchanged = Number(before.raidReceipts?.count ?? 0) === Number(after?.raidReceipts?.count ?? -1)
    && Number(before.raidLogCount ?? 0) === Number(after?.raidLogCount ?? -1);
  const ok = Boolean(call?.ok !== false && message.length > 0 && KNOWN_REJECT_RE.test(message) && decUnchanged && homeUnchanged && moneyUnchanged && receiptsUnchanged);
  return {
    ok, stage: ok ? "done" : "result",
    reason: ok ? null : clip(`msg=${message || "无"}|decUnchanged=${decUnchanged}|homeUnchanged=${homeUnchanged}|moneyUnchanged=${moneyUnchanged}|receiptsUnchanged=${receiptsUnchanged}`, 320),
    attempted: true, plot: targetPlot, uid: targetUid, item, command,
    call: { ok: call?.ok === true, ret: call?.ret ?? null, ack: call?.ack ?? null, err: call?.err ?? null },
    toastsAdded: added, message, knownReject: KNOWN_REJECT_RE.test(message),
    legacyOwnerOnlineNotice: /需房主在本据点在线时才能攻击其建筑/.test(message),
    nativeSettlementGuardNotice: /请使用地块安保或工作台操作/.test(message),
    decBefore: before.decoders, decAfter: after?.decoders ?? null, decoderUnchanged: decUnchanged,
    homeBefore, homeAfter, homeUnchanged, moneyUnchanged, receiptsUnchanged,
    before: { cash: before.cash, deposit: before.deposit, raidReceipts: before.raidReceipts, raidLogCount: before.raidLogCount },
    after: { cash: after?.cash ?? null, deposit: after?.deposit ?? null, raidReceipts: after?.raidReceipts ?? null, raidLogCount: after?.raidLogCount ?? null },
  };
}

/** 源码事实（写入 summary/limitations 供回归与审计；不参与运行时断言逻辑）。 */
export function homeRaidSourceFacts() {
  return [
    "当前原生联机主路径：房主住宅外墙保险丝盒（HOME_FUSE_MOUNT）→ render/homeFuseInteraction.ts:104-210 + shared/dictionaries/home-fuse-interact-ui.json：stranger 菜单「破坏」12s 自动选最高档解码器（legendary5>epic3>common1；缺解码器 toast「缺少所选解码器」）；owner 菜单「安保系统」/通行期或冷却中「修理」置灰 blockedReason「🔒 {cooldown}」fallback「破门通行期间无法修复」/期满可修「修理」hold 3s（HOME_REPAIR_MS=3000）。",
    "提交与权威：realm-ui/homeRepair.ts:45-108 beginHomeAction → scene property → server/gamesvr/room.ts:3213-3252 runHomeProperty → homeAction.ts:46-95（breach 非 owner & atHomeFuse & accessUntilH<=clockH；repair 仅 owner & breach>0 & repairUntilMs<=now & accessUntilH<=clockH）→ services/economy/internal/service/estate/security.go:336-379：breach 扣 1 解码器、Damage+=power、RaidUntil=now+3600000、defense==0→Until=now+480000（480s 通行期）；repair Damage=0/Until=0/SafeUntil=nil。",
    "场景投影：server/gamesvr/estates.ts:88-146,160-270：breach=security.damage、accessUntilH=deadline(until)、accessUntilMs=until、repairUntilMs=repair_after_ms、breachDoorsOpen=breach>0&&accessUntilH>clockH&&defense==0（强制开门），expireHomeDoors 到期关门（Damage 保留需修复）。",
    "取现搬货对账：security.go:396-445 take_cash=min(box.Cash,20000) 仅扣建筑现金并签发 PendingDelivery（不动房主 p.deposit）；take/take_safe/take_freight 需 defense==0&&now<Until；take_dirty 扣 owner Wash.Principal（上限 20000-DirtyTaken）；房主银行存款 deposit 不在 ApplySceneSecurity 任何 verb 修改。",
    "旧/面板路径：ui/panels/buildingBoard.ts:136-165 安保页「入侵」→ g.act('base.decoder') → sharedRaid.ts:11-50 decodeSharedHome：raidTarget（access.ts:9-25）要求同据点在线房主 seat，否则「需房主在本据点在线时才能攻击其建筑」；begin kind=decode label=安装解码器 dur=12→扣 1 解码器+breach/accessUntilH(480s)+saveRaid。但原生 externalCycle settlement room.ts:4390-4392 对非 NATIVE_BASE_COMMANDS 的 base.*（含 base.decoder/base.repair）toast「请使用地块安保或工作台操作」→ 原生服实际走 home fuse property 路径，旧提示文案仅遗留。",
    "回执：raidReceipts.ts:30-43 saveRaid 写 target.base.raidLog + 双方 player.raidReceipts；raid.ts:286-300 recordOnlineRaidReceipt 单方；ui/panels/baseBuilding.ts:433,607-611 与 realm-ui/realmInteraction.ts:193-201 读 g.p.raidReceipts 展示「突袭记录/暂无突袭记录」；原生 services/economy/internal/service/estate/security.go 未见回执写入、remote 线协议未见 raidReceipts 投影 → 双号回归需实测。",
    "双号风险：当前 redname-server services/gamesvr/client.go callLobby 未见 estate.guest 分发分支（homeAction.ts:11 非房主 breach 前调用 guestGeneration）→ 双号实跑需确认，失败按实测归因不预设。",
  ];
}

export default {
  readHomeRaidState,
  prepareOwnHomeProbeEnv,
  probeOwnerSecurityPanel,
  probeBaseDecoderRejected,
  readToastTexts,
  homeRaidSourceFacts,
  closeOwnerPanel: closeBuildingPanel,
  closeVisiblePanels,
  closeAllVisiblePanels,
};
