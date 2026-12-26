/**
 * g5-dev-g5-10：ROW-320（刷新后教程进度保留 / 倒地状态刷新后的规则 / 成交未取货款时刷新后的实际恢复表现）
 * 专属能力 flow（DEV-G5-10 独占）。
 *
 * 产品源码（D:\codes\redname @ c911bce52c，只读）：
 *   - 教程：`core/systems/guide.ts:82-92 guideProfile`（单机 `g.profile.sys.guide {done,flags}`）；`:153-162 setGuideFlag→syncTutorial`
 *     （立即把完成步骤写入 done）；`:202-259 CHAIN`：首步 prison_talk「和烙印经纪人谈谈」done=kol>=1||escaped；次步 prison_spit「挑衅转播镜头」done=kol>=2；
 *     `:367-386 syncTutorial`；`:669-704 currentObjective`；`ui/panels/codex.ts:492-520` 任务卡 → `ui/hudRegistry.ts:105-200 mapHudChipsToTaskList`。
 *   - 烙印经纪人对话：`core/systems/talks.ts:18-126`（首次对话 stage kol 0→1 outcome `kol_quest`）；`core/systems/shop.ts:777-805`
 *     registerInteraction("tattooist")（菜单「交谈」→ openPanel dialogue kolschikTalk）；`core/locations/prison.ts:145-146,175-176` 交互点 radius 2.8；
 *     `core/systems/controls.ts:184-198 ctl.interact`（需在交互半径内）；`flows/dialogue.mjs#openDialogue` 用 ctl.interact(menu inter:tattooist option speak)。
 *   - 倒地：`core/systems/downed.ts`（city/演练场 eligible）；`backend/local/gm.ts:49-51 selfDamage` → `tools.selfDamage`（`core/systems/tools.ts:864`）；
 *     `flows/g5-dev-g5-03.mjs#readDownedSnapshot/triggerDownedForRefresh`；刷新落点 `core/game.ts:802,842` + `ui/panels/servers.ts:1152-1172 registerBootStep`
 *     （where=roam → showHome → panels.open("map") → 需产品 travel.go roam 回城，`core/locations/miami.ts:24-35` + `core/systems/city/index.ts:466-481`）。
 *   - 成交未取货款：`shared/dictionaries/service-blueprints.json svc_fence_buyer.interact.allowedFactions=["criminal"]`
 *     （`core/systems/city/index.ts:1687-1695 fenceRoleBlock` 仅红名可成交）；`flows/mask.mjs:185-213`（真实按 T 触发 maskUp → identity criminal；失败回退 GM switchIdentity）；
 *     `core/systems/city/index.ts:1698-1740 sellSlots/city_fence` → `core/systems/city/cashSettlement.ts:206-227 putCash`；
 *     `cashSettlement.ts:174-180 projectCashZoneData` 投影 `city_cash` inter.data.cash/owners/byOwner；`flows/b02-dev-b02-10.mjs`（搜刮/销赃/现金区状态）；
 *     `flows/g6-dev-g6-03.mjs#readAllCashZones`。
 *
 * 约束：单隔离单机 slot b09_320；GM 仅自伤触发倒地/红名回退/收尾；不锁血（本 spec 校验倒地/HP 真实链路）；
 *       不写死坐标（findStandFor 运行时读取交互点 + 单次 tpToPoint）；所有等待 pollUntil 产品状态。
 */
import { pollUntil } from "./poll.mjs";
import { readSoloState, soloTravelTo, closeAllVisiblePanels, soloBackendGm } from "./b09-dev-b09-06.mjs";
import { actGame } from "./b08-dev-b08-02.mjs";
import { readDownedSnapshot, triggerDownedForRefresh } from "./g5-dev-g5-03.mjs";
import { findStandFor } from "./tp.mjs";
import { openDialogue, readDialogue } from "./dialogue.mjs";
import { readAllCashZones } from "./g6-dev-g6-03.mjs";
import { listContainerCandidates } from "./container.mjs";
import { prepareCityLootStand } from "./loot-interact.mjs";
import {
  pickFenceTargets, readFencePanelState, waitFenceSettlement, readCashZoneState,
  readEconomySnapshot, prepareCashMenuStand, isSellableItem,
} from "./b02-dev-b02-10.mjs";

/** 教程主链（core/systems/guide.ts:202-259 CHAIN 顺序与标题，只读映射）。 */
export const TUTORIAL_CHAIN = [
  { id: "prison_talk", title: "和烙印经纪人谈谈" },
  { id: "prison_spit", title: "挑衅转播镜头" },
  { id: "prison_escape", title: "前往快艇码头" },
  { id: "lenny_talk", title: "和莱尼谈谈" },
  { id: "unlock_pistol", title: "解锁并领取起步手枪" },
  { id: "rent_and_board", title: "免费租车并上车" },
  { id: "enter_miami", title: "驾车前往迈阿密" },
  { id: "become_criminal", title: "找地方躲好，戴上面具红名开播" },
  { id: "new_life", title: "第一票热钱" },
  { id: "return_motel", title: "撤离回火烈鸟礁" },
  { id: "open_and_resupply", title: "银行开户并补充物资" },
];

/** 隔离单机页 GM runCommand 包装（仅 setup/cleanup）。 */
export async function soloGmRun(page, id) {
  const res = await soloBackendGm(page, "runCommand", [id]);
  return { ok: res?.ok === true, data: res?.data ?? null, error: res?.error ?? null, id };
}

/** 教程标题表（传给页面 evaluate 做目标文本命中）。 */
const TUTORIAL_CHAIN_TITLES = TUTORIAL_CHAIN.map((s) => ({ id: s.id, title: s.title }));

/** 读教程进度状态（profile.sys.guide done/flags 权威 + HUD 任务卡文本 + 当前首未完成步骤派生）。 */
export function readTutorialState(page) {
  return page.evaluate((titles) => {
    const vis = (el) => {
      if (!el) return false;
      if (el.hidden === true) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const g = window.__game?.link?.g ?? window.__game ?? null;
    if (!g) return { ok: false, reason: "game-not-ready" };
    const loc = g.loc ?? null;
    const p = g.p ?? null;
    const gp = g.profile?.sys?.guide ?? null;
    const done = Array.isArray(gp?.done) ? [...gp.done] : [];
    const flags = gp?.flags ? JSON.parse(JSON.stringify(gp.flags)) : {};
    const panels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel);
    const taskEls = [...document.querySelectorAll('[data-rn-component="task-list"], .rn-pc-task-list, .rn-pc-task-row, [data-task-id]')].filter(vis);
    const hudTexts = [];
    for (const el of taskEls) {
      const t = tx(el);
      if (t && t.length <= 140 && !hudTexts.includes(t)) hudTexts.push(t);
    }
    const body = tx(document.body);
    const objectiveHit = titles.find((x) => body.includes(x.title)) ?? null;
    const loadEl = document.querySelector('[data-rn-component="loading-screen"]');
    const loadingVisible = Boolean(loadEl && loadEl.hidden !== true && vis(loadEl));
    return {
      ok: true,
      remote: Boolean(g.remote),
      hasServer: Boolean(g.hasServer),
      locId: loc?.def?.id ?? null,
      locName: loc?.def?.name ?? null,
      identity: p?.identity ?? null,
      panels,
      loadingVisible,
      done,
      flags,
      loopVersion: gp?.loopVersion ?? null,
      hudTexts: hudTexts.slice(0, 10),
      objectiveHit,
      href: String(location.href || ""),
    };
  }, TUTORIAL_CHAIN_TITLES).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), done: [], flags: {}, hudTexts: [], panels: [] }));
}

/** 把 readTutorialState 原始结果归一：首未完成步骤 + 标题 + 已采样目标命中。 */
export function normalizeTutorial(state) {
  if (!state?.ok) return { ok: false, reason: state?.reason ?? "tutorial-unavailable" };
  const done = Array.isArray(state.done) ? state.done : [];
  const next = TUTORIAL_CHAIN.find((s) => !done.includes(s.id)) ?? null;
  return {
    ok: true,
    done,
    flags: state.flags ?? {},
    loopVersion: state.loopVersion ?? null,
    currentStepId: next?.id ?? null,
    currentTitle: next?.title ?? null,
    hudTexts: state.hudTexts ?? [],
    objectiveHit: state.objectiveHit ?? null,
    locId: state.locId ?? null,
    identity: state.identity ?? null,
    panels: state.panels ?? [],
    loadingVisible: state.loadingVisible === true,
  };
}

/** 完成首个教程目标：站位到烙印经纪人（运行时交互点 + findStandFor）→ ctl.interact 交谈 → 点对话答案 → 轮询 kol>=1 且 done 含 prison_talk。 */
export async function completeTattooistTalk(page, { timeoutMs = 6_000 } = {}) {
  const out = { ok: false, stage: "stand", reason: null, stand: null, open: null, dialogue: null, click: null, before: null, after: null };
  out.before = normalizeTutorial(await readTutorialState(page));
  const stand = await findStandFor(page, { id: "tattooist" }, { dists: [1.2, 1.6, 2.2], requireMenu: true, settleMs: 250 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  out.stand = { ok: stand.ok === true, reason: stand.reason ?? null, stand: stand.stand ?? null, via: stand.via ?? null, target: stand.target ? { id: stand.target.id, x: stand.target.x, z: stand.target.z, radius: stand.target.radius, y: stand.target.y } : null };
  if (!stand.ok) { out.stage = "input"; out.reason = `tattooist-stand-failed:${stand.reason ?? "unknown"}`; return out; }
  const opened = await openDialogue(page, "tattooist", "speak").catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  out.open = { ok: opened.ok === true, ret: opened.ret ?? null, reason: opened.reason ?? null, options: opened.options ?? [] };
  if (!opened.ok) { out.stage = "input"; out.reason = `open-dialogue-failed:${opened.reason ?? opened.ret ?? "unknown"}`; return out; }
  const openHit = await pollUntil(() => readDialogue(page), (s) => Boolean(s?.dom?.open), { timeoutMs, pollMs: 160, label: "ROW-320-tattooist-dialogue", log: false });
  out.dialogue = { open: openHit.ok === true, speaker: openHit.value?.dom?.speaker ?? "", line: openHit.value?.dom?.line ?? "", answers: openHit.value?.dom?.answers ?? [] };
  if (!openHit.ok) { out.stage = "state"; out.reason = "dialogue-panel-not-open"; return out; }
  let clickErr = null;
  try {
    const ans = page.locator('#ui .panel[data-panel="dialogue"] button.rn-pc-dlg-answer').first();
    if (await ans.count().catch(() => 0) > 0) await ans.click({ timeout: 3_500 });
    else await page.keyboard.press("e");
  } catch (e) {
    clickErr = String(e?.message ?? e).slice(0, 140);
    await page.keyboard.press("e").catch(() => undefined);
  }
  out.click = { ok: !clickErr, reason: clickErr };
  const hit = await pollUntil(() => readTutorialState(page), (s) => Boolean(s?.ok && Array.isArray(s.done) && s.done.includes("prison_talk") && Number(s.flags?.kol ?? 0) >= 1), { timeoutMs: Math.max(timeoutMs, 6_000), pollMs: 180, label: "ROW-320-tutorial-prison-talk", log: false });
  out.after = normalizeTutorial(hit.value ?? await readTutorialState(page));
  if (!hit.ok) { out.stage = "state"; out.reason = `tutorial-not-advanced(done=${(out.after.done ?? []).join(",") || "无"} kol=${out.after.flags?.kol ?? 0})`; return out; }
  await closeAllVisiblePanels(page, { maxTries: 4 }).catch(() => ({ ok: false }));
  out.ok = true; out.stage = "done"; out.reason = null;
  return out;
}

/** 读身份/面具状态（只读）。 */
export function readSoloMaskState(page) {
  return page.evaluate(() => {
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const g = window.__game?.link?.g ?? window.__game ?? null;
    if (!g) return { ok: false, identity: null, masked: null, actionKind: null, panels: [], toasts: [] };
    const loc = g.loc ?? null;
    const ch = loc?.player ?? null;
    const p = g.p ?? null;
    const action = ch?.action ? { kind: ch.action.kind ?? null, label: ch.action.label ?? null, t: Number.isFinite(Number(ch.action.t)) ? Number(ch.action.t) : null, dur: Number.isFinite(Number(ch.action.dur)) ? Number(ch.action.dur) : null } : null;
    const vis = (el) => {
      if (!el) return false;
      if (el.hidden === true) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const panels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel);
    const toasts = [...document.querySelectorAll(".hud-toasts > *, .hud-toast, .toast")].filter(vis).map((e) => tx(e)).filter(Boolean).slice(-6);
    return {
      ok: true,
      locId: loc?.def?.id ?? null,
      identity: p?.identity ?? null,
      masked: ch?.masked === true || ch?.faction === "criminal",
      faction: ch?.faction ?? null,
      action, actionKind: action?.kind ?? null,
      alive: ch?.alive === true, hp: Number.isFinite(Number(ch?.hp)) ? Number(ch.hp) : null,
      panels, toasts,
    };
  }).catch((e) => ({ ok: false, identity: null, masked: null, actionKind: null, panels: [], toasts: [], reason: String(e?.message ?? e).slice(0, 140) }));
}

/** 构造红名身份：优先真实按 T（maskUp 动作 → identity criminal），失败回退本地 GM switchIdentity（setup，记录 method）。 */
export async function soloSwitchToCriminal(page, { timeoutMs = 12_000 } = {}) {
  const out = { ok: false, method: null, before: null, after: null, maskUpSeen: false, gm: null, reason: null };
  const before = await readSoloMaskState(page);
  out.before = { identity: before?.identity ?? null, masked: before?.masked ?? null, locId: before?.locId ?? null };
  if (before?.identity === "criminal") { out.ok = true; out.method = "already"; out.after = before; return out; }
  try {
    await page.keyboard.down("t");
    await page.waitForTimeout(320);
    await page.keyboard.up("t");
  } catch { /* ignore */ }
  const maskHit = await pollUntil(() => readSoloMaskState(page), (s) => Boolean(s?.ok && (s.actionKind === "maskUp" || s.identity === "criminal")), { timeoutMs: 4_200, pollMs: 140, label: "ROW-320-maskup", log: false });
  out.maskUpSeen = maskHit.ok === true;
  if (maskHit.ok) {
    const doneHit = await pollUntil(() => readSoloMaskState(page), (s) => Boolean(s?.ok && s.identity === "criminal" && s.actionKind === null), { timeoutMs, pollMs: 180, label: "ROW-320-criminal", log: false });
    if (doneHit.ok) { out.ok = true; out.method = "real-T"; out.after = doneHit.value; return out; }
  }
  const gmRes = await soloBackendGm(page, "switchIdentity", ["criminal"]);
  out.gm = { ok: gmRes?.ok === true, data: gmRes?.data ?? null, error: gmRes?.error ?? null };
  const hit = await pollUntil(() => readSoloMaskState(page), (s) => Boolean(s?.ok && s.identity === "criminal"), { timeoutMs: 7_000, pollMs: 200, label: "ROW-320-criminal-gm", log: false });
  out.after = hit.value ?? await readSoloMaskState(page);
  out.ok = hit.ok === true && out.after?.identity === "criminal";
  out.method = out.ok ? "gm-switchIdentity" : "failed";
  out.reason = out.ok ? null : `criminal-not-entered(identity=${out.after?.identity ?? "无"} gm=${out.gm?.error ?? "无"})`;
  return out;
}

/** 单机页内产品命令执行（不走 guard.act：guard 的 waitSceneReady 依赖联机 route.view，在单机页永远 pending）。 */
async function soloAct(page, cmd, args) {
  return page.evaluate(({ cmd, args }) => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    if (!g || typeof g.act !== "function") return { ok: false, ret: null, error: "no-game-act" };
    try {
      const ret = g.act(cmd, args);
      return { ok: ret === null || ret === undefined, ret: ret === null || ret === undefined ? null : String(ret).slice(0, 160), error: null };
    } catch (e) {
      return { ok: false, ret: null, error: String(e?.message ?? e).slice(0, 140) };
    }
  }, { cmd, args }).catch((e) => ({ ok: false, ret: null, error: String(e?.message ?? e).slice(0, 140) }));
}

/** 读单机当前可交互菜单选项（loc.menuOf）。 */
function readInterMenuOptions(page, targetId) {
  return page.evaluate((tid) => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const l = g?.loc ?? null;
    const p = l?.player ?? null;
    const it = l?.getInter?.(tid) ?? null;
    if (!l || !p || !it || typeof l.menuOf !== "function") return { ok: false, options: [], title: null };
    let m = null;
    try { m = l.menuOf(p, it); } catch { m = null; }
    if (!m) return { ok: false, options: [], title: null };
    return { ok: true, title: m.title ?? null, options: (m.options ?? []).map((o) => ({ id: o?.id ?? null, text: o?.text ?? "", blocked: o?.blocked ?? null })) };
  }, targetId).catch(() => ({ ok: false, options: [], title: null }));
}

/** 单机页读当前打开的容器盒（Solo 无 mirrorBox；读 loc.player.box 与容器面板可见性）。 */
function readSoloBoxKey(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const l = g?.loc ?? null;
    const p = l?.player ?? null;
    const panel = [...document.querySelectorAll('#ui .panel[data-panel="loot"]')].some((el) => {
      if (!el || el.hidden === true) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    });
    return { ok: Boolean(g && l && p), box: p?.box ?? null, panelOpen: panel, mapping: p?.faction ?? null };
  }).catch((e) => ({ ok: false, box: null, panelOpen: false, error: String(e?.message ?? e).slice(0, 120) }));
}

/** 单机搜刮一个新鲜城市容器并拿走可售物品（prepareCityLootStand 站位 + 产品 ctl.interact 开柜 + 产品 player.takeAll；不用 guard.act）。 */
async function soloLootOneSellable(page, { maxProbes = 4 } = {}) {
  const out = { ok: false, reason: null, tried: [], container: null, boxKey: null, pick: null, gained: null };
  const list = await listContainerCandidates(page).catch(() => []);
  out.candidates = Array.isArray(list) ? list.length : 0;
  for (const cand of (list ?? []).slice(0, maxProbes)) {
    if (!cand?.id || !Number.isFinite(Number(cand.x)) || !Number.isFinite(Number(cand.z))) continue;
    const prepared = await prepareCityLootStand(page, { id: cand.id, x: cand.x, z: cand.z, y: cand.y ?? 0.2, radius: cand.radius ?? 1.6, label: cand.label ?? "" }, {
      distance: 1.3, requireMenu: true, menuPredicate: (m) => Boolean((m?.options ?? []).some((o) => !o.blocked)),
    }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
    if (!prepared?.ok) { out.tried.push({ id: cand.id, reason: `stand:${prepared?.reason ?? "fail"}` }); continue; }
    const menu = await readInterMenuOptions(page, cand.id);
    const opt = (menu.options ?? []).find((o) => !o.blocked && /搜索|搜刮|打开|search|open/i.test(`${o.id} ${o.text}`))
      ?? (menu.options ?? []).find((o) => !o.blocked) ?? null;
    if (!opt) { out.tried.push({ id: cand.id, reason: "no-open-option" }); continue; }
    const openRes = await soloAct(page, "ctl.interact", { menu: `inter:${cand.id}`, option: opt.id });
    const boxKey = `city:${cand.id}`;
    if (!openRes.ok) { out.tried.push({ id: cand.id, reason: `open-rejected:${openRes.ret ?? openRes.error ?? "unknown"}` }); continue; }
    const boxHit = await pollUntil(() => readSoloBoxKey(page), (s) => Boolean(s?.ok && s.box === boxKey), { timeoutMs: 5_000, pollMs: 150, label: "ROW-320-solo-box", log: false });
    if (!boxHit.ok) { out.tried.push({ id: cand.id, reason: `no-box(box=${boxHit.value?.box ?? "无"})` }); await closeAllVisiblePanels(page, { maxTries: 3 }).catch(() => ({ ok: false })); continue; }
    const ecoBefore = await readEconomySnapshot(page).catch(() => null);
    const beforeCounts = ecoBefore?.counts ?? {};
    let gained = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 12_000) {
      await soloAct(page, "player.takeAll", { key: boxKey, itemsOnly: true });
      await page.waitForTimeout(360);
      const eco = await readEconomySnapshot(page).catch(() => null);
      const counts = eco?.counts ?? {};
      const diff = [];
      for (const id of Object.keys(counts)) {
        const d = (Number(counts[id]) || 0) - (Number(beforeCounts[id]) || 0);
        if (d > 0) diff.push({ id, n: d });
      }
      if (diff.length) { gained = diff; break; }
    }
    await soloAct(page, "player.closeBox", { key: boxKey });
    await closeAllVisiblePanels(page, { maxTries: 4 }).catch(() => ({ ok: false }));
    if (!gained) { out.tried.push({ id: cand.id, reason: "no-gained-items" }); continue; }
    const pick = gained.find((g2) => isSellableItem(g2.id)) ?? null;
    if (!pick) { out.tried.push({ id: cand.id, reason: `only-unsellable:${gained.map((g2) => g2.id).join(",")}` }); continue; }
    out.ok = true;
    out.container = { id: cand.id, label: cand.label ?? null, x: Number(cand.x).toFixed(2), z: Number(cand.z).toFixed(2), zone: cand.zone ?? null };
    out.boxKey = boxKey;
    out.pick = { id: pick.id, n: pick.n, sellable: true, openedVia: `ctl.interact:${opt.id}`, takenVia: "player.takeAll" };
    out.gained = gained;
    return out;
  }
  out.reason = "no-sellable-container";
  return out;
}

/** 构造「已完成一次销赃成交但尚未领取货款」前置（产品链：搜刮容器→销赃成交→不领取），返回各阶段明细与待领货款汇总。 */
export async function stageFencePendingCash(page, { testInfo = null, why = "ROW-320" } = {}) {
  const out = { ok: false, stage: null, reason: null, loot: null, fence: null, deal: null, pending: null, closed: null };
  const loot = await soloLootOneSellable(page, { maxProbes: 4 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), tried: [] }));
  out.loot = loot?.ok ? {
    ok: true, container: loot.container, boxKey: loot.boxKey, pick: loot.pick, gained: loot.gained, tried: loot.tried ?? [],
  } : { ok: false, reason: loot?.reason ?? "loot-failed", tried: loot?.tried ?? [], candidates: loot?.candidates ?? null };
  if (!loot?.ok) { out.stage = "container"; out.reason = out.loot.reason; return out; }
  const targets = await pickFenceTargets(page).catch(() => ({ fences: [], cash: [] }));
  const fence = (targets.fences ?? []).find((f) => f.cashZoneId && (targets.cash ?? []).some((c) => c.id === f.cashZoneId)) ?? null;
  if (!fence) { out.stage = "fence-target"; out.reason = `no-fence-with-cash(fences=${targets.fences?.length ?? 0},cash=${targets.cash?.length ?? 0})`; return out; }
  const cashId = fence.cashZoneId;
  const preparedFence = await prepareCityLootStand(page, { id: fence.id, x: fence.x, z: fence.z, y: fence.y ?? 0.2, radius: fence.radius ?? 2.8, label: fence.label ?? "" }, {
    distance: 1.3, requireMenu: true,
    menuPredicate: (m) => Boolean((m?.options ?? []).some((o) => !o.blocked && (String(o.id) === "trade" || /交易/.test(String(o.text ?? ""))))),
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  out.fence = { ok: false, fence, cashId, stand: { ok: preparedFence?.ok === true, reason: preparedFence?.reason ?? null }, menu: null, reason: null };
  if (!preparedFence?.ok) { out.stage = "fence-panel"; out.reason = `fence-stand-failed:${preparedFence?.reason ?? "unknown"}`; return out; }
  const fMenu = await readInterMenuOptions(page, fence.id);
  const tOpt = (fMenu.options ?? []).find((o) => !o.blocked && (String(o.id) === "trade" || /交易/.test(String(o.text ?? ""))));
  out.fence.menu = { ok: fMenu.ok === true, title: fMenu.title ?? null, options: fMenu.options ?? [] };
  if (!tOpt) { out.stage = "fence-panel"; out.reason = "fence-trade-option-missing"; return out; }
  const fOpen = await soloAct(page, "ctl.interact", { menu: `inter:${fence.id}`, option: tOpt.id });
  if (!fOpen.ok) { out.fence.reason = `open-rejected:${fOpen.ret ?? fOpen.error ?? "unknown"}`; out.stage = "fence-panel"; out.reason = out.fence.reason; return out; }
  const openHit = await pollUntil(() => readFencePanelState(page), (s) => Boolean(s?.open), { timeoutMs: 5_000, pollMs: 160, label: "ROW-320-fence-open", log: false });
  if (!openHit.ok) { out.stage = "fence-panel"; out.reason = "fence-panel-not-open"; await closeAllVisiblePanels(page, { maxTries: 3 }).catch(() => ({ ok: false })); return out; }
  out.fence.ok = true;
  let st = openHit.value ?? await readFencePanelState(page);
  const stageNotes = [];
  if (st?.selectAll?.exists && !st.selectAll.disabled) {
    await page.locator(".rn-pc-fence-select-all").first().click({ timeout: 3_000 }).catch(() => undefined);
    await page.waitForTimeout(350);
    st = await readFencePanelState(page);
    stageNotes.push("select-all-clicked");
  }
  if (st?.primary?.disabled || !((st?.staged ?? []).length > 0)) {
    const cell = (st?.bagCells ?? []).find((c) => c?.stack?.id === loot.pick.id) ?? null;
    if (cell) {
      await page.locator(`.rn-pc-bag-cell[data-slot="${cell.slot}"]`).first().dblclick({ timeout: 3_000 }).catch(() => undefined);
      await page.waitForTimeout(350);
      st = await readFencePanelState(page);
      stageNotes.push(`bag-dblclick:${cell.slot}`);
    }
  }
  const stagedOk = Boolean(st?.open && st?.primary?.exists && !st.primary.disabled && (st?.staged ?? []).length > 0);
  if (!stagedOk) { out.stage = "fence-stage"; out.reason = `not-staged-or-primary-disabled(notes=${stageNotes.join(",") || "无"})`; out.stageState = { open: st?.open, primary: st?.primary, staged: st?.staged } ; await closeAllVisiblePanels(page, { maxTries: 3 }).catch(() => ({ ok: false })); return out; }
  const zoneBefore = await readCashZoneState(page, cashId).catch(() => null);
  const ecoBeforeDeal = await readEconomySnapshot(page).catch(() => null);
  const itemBefore = Number(ecoBeforeDeal?.counts?.[loot.pick.id] ?? 0);
  let clickErr = null;
  await page.locator(".rn-pc-fence-primary").first().click({ timeout: 3_000 }).catch((e) => { clickErr = String(e?.message ?? e).slice(0, 140); });
  if (clickErr) { out.stage = "fence-click"; out.reason = `click-failed:${clickErr}`; await closeAllVisiblePanels(page, { maxTries: 3 }).catch(() => ({ ok: false })); return out; }
  const closed = await pollUntil(() => readFencePanelState(page), (s) => Boolean(s && !s.open), { timeoutMs: 4_000, pollMs: 150, label: "ROW-320-fence-close", log: false });
  const settled = await waitFenceSettlement(page, { cashZoneId: cashId, itemId: loot.pick.id, itemBefore, cashBefore: Number(zoneBefore?.data?.cash ?? 0) }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  const zoneAfterDeal = settled?.zone ?? await readCashZoneState(page, cashId).catch(() => null);
  out.deal = {
    ok: Boolean(settled?.ok && Number(zoneAfterDeal?.data?.cash ?? 0) > Number(zoneBefore?.data?.cash ?? 0)),
    settled: settled?.ok === true, reason: settled?.reason ?? null, panelClosed: closed?.ok === true, stageNotes,
    itemId: loot.pick.id, itemBefore, itemAfter: Number(settled?.eco?.counts?.[loot.pick.id] ?? 0),
    zoneBefore: zoneBefore ? { id: cashId, cash: zoneBefore.data?.cash ?? null, owners: zoneBefore.data?.owners ?? [], byOwner: zoneBefore.data?.byOwner ?? [] } : null,
    zoneAfter: zoneAfterDeal ? { id: cashId, cash: zoneAfterDeal.data?.cash ?? null, owners: zoneAfterDeal.data?.owners ?? [], byOwner: zoneAfterDeal.data?.byOwner ?? [] } : null,
  };
  if (!out.deal.ok) { out.stage = "fence-settlement"; out.reason = settled?.reason ?? "settlement-failed"; await closeAllVisiblePanels(page, { maxTries: 3 }).catch(() => ({ ok: false })); return out; }
  // 不领取：只读现金区投影确认待领货款 > 0
  const zones = await readAllCashZones(page);
  const zonesWithCash = (zones?.zones ?? []).filter((z) => Number(z.cash) > 0).map((z) => ({ id: z.id, cash: z.cash, owners: z.owners, byOwner: z.byOwner, x: z.x, z: z.z, y: z.y, radius: z.radius }));
  out.pending = { ok: zones?.ok === true, totalCash: Number(zones?.totalCash ?? 0), totalLots: Number(zones?.totalLots ?? 0), zonesWithCash };
  out.closed = await closeAllVisiblePanels(page, { maxTries: 4 }).catch(() => ({ ok: false }));
  const pendingOk = out.pending.ok && out.pending.totalCash > 0;
  out.ok = pendingOk;
  out.stage = pendingOk ? "done" : "pending";
  out.reason = pendingOk ? null : `pending-cash-missing(total=${out.pending.totalCash})`;
  return out;
}

/** 读待领货款汇总（可选：站位到首个有货款现金区读菜单原文，不领取）。 */
export async function readPendingCashSummary(page, { standForCash = false, testInfo = null, reason = "ROW-320-cash" } = {}) {
  const zones = await readAllCashZones(page);
  const eco = await readEconomySnapshot(page).catch(() => null);
  const zonesWithCash = (zones?.zones ?? []).filter((z) => Number(z.cash) > 0).map((z) => ({ id: z.id, label: z.label, cash: z.cash, owners: z.owners, byOwner: z.byOwner, x: z.x, z: z.z, y: z.y, radius: z.radius }));
  const out = {
    ok: zones?.ok === true,
    totalCash: Number(zones?.totalCash ?? 0),
    totalLots: Number(zones?.totalLots ?? 0),
    totalOwners: Number(zones?.totalOwners ?? 0),
    zonesWithCash,
    cash: Number.isFinite(Number(eco?.cash)) ? Number(eco.cash) : null,
    deposit: Number.isFinite(Number(eco?.deposit)) ? Number(eco.deposit) : null,
    identity: eco?.identity ?? null,
    locId: eco?.locId ?? zones?.locId ?? null,
    toasts: eco?.toasts ?? [],
    menu: null,
  };
  if (standForCash && zonesWithCash.length > 0) {
    const target = zonesWithCash[0];
    const prep = await prepareCashMenuStand(page, target, { testInfo, reason }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
    out.menu = { ok: prep?.ok === true, reason: prep?.reason ?? null, menu: prep?.menu ?? null, stand: prep?.stand ?? null, zoneId: target.id, zoneCash: target.cash };
  }
  return out;
}

/** 收尾归一：若仍倒地/死亡，按产品命令 ctl.respawn 尝试起身（隔离档后续关闭；仅作恢复，不改断言）。 */
export async function recoverDownedSolo(page, { timeoutMs = 9_000 } = {}) {
  const out = { ok: false, method: "none", before: null, after: null, reason: null };
  const before = await readDownedSnapshot(page).catch(() => null);
  out.before = before ? { locId: before.locId, stateKind: before.stateKind, hp: before.player?.hp ?? null, downed: before.downed === true, alive: before.player?.alive ?? null, panels: before.panels ?? [] } : null;
  if (!before || !before.locId) { out.ok = true; out.method = "no-scene"; out.after = out.before; return out; }
  if (before.stateKind === "alive" && before.downed !== true) { out.ok = true; out.method = "already-alive"; out.after = out.before; return out; }
  const ret = await page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    if (!g || typeof g.act !== "function") return { ok: false, reason: "no-act" };
    let err = null;
    try { err = g.act("ctl.respawn", {}); } catch (e) { err = String(e?.message ?? e).slice(0, 120); }
    return { ok: err === null || err === undefined, ret: err === null || err === undefined ? null : String(err).slice(0, 120) };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  out.method = "ctl.respawn";
  const hit = await pollUntil(() => readDownedSnapshot(page), (s) => Boolean(s?.ok && s.locId && (s.stateKind === "alive" || s.player?.alive === true) && s.downed !== true), { timeoutMs, pollMs: 240, label: "ROW-320-recover", log: false });
  const after = hit.value ?? await readDownedSnapshot(page).catch(() => null);
  out.after = after ? { locId: after.locId, stateKind: after.stateKind, hp: after.player?.hp ?? null, downed: after.downed === true, alive: after.player?.alive ?? null, panels: after.panels ?? [] } : null;
  out.ok = hit.ok === true;
  out.reason = out.ok ? null : `recover-not-alive(state=${after?.stateKind ?? "无"} respawn=${ret?.ret ?? ret?.reason ?? "无"})`;
  return out;
}

/** 单机进场景并等就绪（产品 travel.go；返回落屏与状态）。 */
export async function travelAndRead(page, locId, { timeoutMs = 150_000, reason = "ROW-320-travel" } = {}) {
  const tr = await soloTravelTo(page, locId, { reason, timeoutMs }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  const st = await readSoloState(page);
  return { ok: tr?.ok === true, locId: st?.locId ?? null, locKind: st?.locKind ?? null, loadingVisible: st?.loadingVisible === true, panels: st?.panels ?? [], reason: tr?.reason ?? null };
}

export default {
  TUTORIAL_CHAIN,
  soloGmRun,
  readTutorialState,
  normalizeTutorial,
  completeTattooistTalk,
  readSoloMaskState,
  soloSwitchToCriminal,
  stageFencePendingCash,
  readPendingCashSummary,
  recoverDownedSolo,
  travelAndRead,
};
