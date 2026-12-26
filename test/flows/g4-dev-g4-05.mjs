/**
 * g4-dev-g4-05：ROW-295（RN-1127-0499/0500）地盘战 HUD 可进入 / 冲突页进入 / 战场与右上角战况原子能力。
 * 复用 g4-dev-g4-03 的帮派状态/打开帮派面板/冲突页页签与卡片；复用 g4-dev-g4-04 无。
 *
 * 产品锚点（只读产品源码 D:/codes/redname @ c911bce52c）：
 *   - HUD 可进入提示：ui/panels/gang.ts:390-406（registerHudChip id="war_entry"；联机用
 *     availableContests(g)（realm-ui/realmContest.ts:471-476，来自 backend.clan.battleOffers + 入场窗口过滤）倒计时；
 *     label「公会战可进入」——旧 CSV 写「地盘战可进入」；note「在直播公会的冲突页进入」）；
 *     ui/hudRegistry.ts:112-134（tone=war 归任务栈）+ hudStatus.ts:214-247 +
 *     task-list/index.ts:104-120,291（DOM：`li.rn-pc-task-row[data-task-id="war_entry"].is-war`）。
 *   - 冲突页：ui/panels/gangLive.ts:221-262（buildConflictsData→联机 realmConflicts：contests scheduled 场次、
 *     join=desktopBattleAction enter/signup→`backend.clan.enterBattle(roundId, kind)`→realmCommand "battle.enter"；当前无旧
 *     clanWarEntry 面板；入场确认弹窗改由 realmSummon 面板承载）；
 *     DOM conflictTab.ts（`article.rn-pc-gv-war[data-war-id]`、`.rn-pc-gv-war-title`、`.rn-pc-gv-kv`、末尾按钮=进入）。
 *   - 入场确认弹窗：ui/panels/realmContest.ts:137-160 mountSummon→createWarEntryDialog；realm-ui/realmContest.ts:554-600
 *     mountWarInvites 与 :618,647 registerPanel("realmSummon",{title:"争夺开放入场"})；
 *     ui-components/web/gang-land/war-entry-dialog/index.ts:245-253 root `.rn-pc-war-entry-dialog`（主按钮在
 *     `.rn-pc-notice-actions [data-rn-component="action-button"]`）；
 *     net/realmClient.ts:1171-1190（battle.enter：sides 包含本帮且 roster[openid]===clan，否则「请先报名参战」）；
 *     realmBattleOffers core/realm.ts:291-296（status=scheduled && sides.includes(clan) && roster[openid]===clan && !present &&
 *     prepare<=now<entryEnd）；BATTLE_ENTRY_MS=7*60_000（core/realm.ts:246）。
 *   - 战场：core/locations/warMap.ts:59-138,167-210（war:miami:<buildingId>:<round> → merchantLayout；非迈阿密 sector →
 *     WAR_YARD；loc.kind="encounter"、name=`${业务名}地盘战`；zones war_flag_zone / war_rally_a / war_rally_b；
 *     inter warflag/exit；warLayout）；core/locations/war.ts:186（registerLocation("battle")）。
 *     服务端待领战斗房间：game/server/gamesvr/battle.ts:64-67,150-180（merchant_battle 映射 merchantWarLocation，
 *     battleState HUD：phase PREPARE/LIVE/FINISHED/CANCELLED、remaining 秒）。
 *   - 战场 HUD：ui/battleHud.ts:12-46 + ui-components/web/hud/battle-hud/index.ts:31-52（`.rn-pc-battle-hud`、
 *     `.rn-pc-bh-text`：`${attackers} ${attackersAlive} · 准备阶段 Ns · ${defendersAlive} ${defenders}`、
 *     `.rn-pc-bh-track[role=progressbar]` aria-valuenow/aria-valuemax=1200）；ui/panels/war.ts:235-255
 *     （registerHudChip id="war_progress"：准备阶段「在集结区待命」/交战「全灭对手，或占领旗帜」/结束「公会战结束」，
 *     note=mm:ss；`article[data-task-id="war_progress"]`）。
 *   - Admin 帮战预约（D:/codes/redname-server services/admin/internal/service/gm/clan.go:186-250，
 *     proto admin.proto:904-915,949-955）：`clan.battle.schedule` 需 roster ≥2 个活跃账号 openid 且 sides ≥2 帮派，
 *     `clan.battle.advance` step=close_bids/open_entry/finish_prepare。单账号不得使用他人 openid。
 */
import { pollUntil } from "./poll.mjs";
import {
  readGangState, readGangPanel, openGangPanel, openGangTab, closeGangPanels, readAdminBattleList,
} from "./g4-dev-g4-03.mjs";

export { readGangState, readGangPanel, openGangPanel, closeGangPanels };

/** 读 HUD：war_entry / war_progress 行、战场 HUD、当前场景与战场布局（只读）。 */
export async function readWarHud(page) {
  return page.evaluate(() => {
    const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const visible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) return false;
      if (el.hidden) return false;
      const cs = getComputedStyle(el);
      return cs.display !== "none" && cs.visibility !== "hidden";
    };
    const g = window.__game?.link?.g ?? window.__game;
    const l = g?.loc ?? null;
    const row = (id) => {
      const el = document.querySelector(`li.rn-pc-task-row[data-task-id="${id}"]`);
      if (!el || !visible(el)) return null;
      return {
        id, text: tx(el), title: tx(el.querySelector(".rn-pc-task-title")),
        note: tx(el.querySelector(".rn-pc-task-note")), isWar: el.classList.contains("is-war"),
      };
    };
    const hud = document.querySelector(".rn-pc-battle-hud");
    const hudVisible = visible(hud);
    const hudText = hudVisible ? tx(hud.querySelector(".rn-pc-bh-text")) : "";
    const track = hudVisible ? hud.querySelector(".rn-pc-bh-track") : null;
    const progressVisible = visible(track);
    const progressNow = track ? Number(track.getAttribute("aria-valuenow") ?? NaN) : null;
    const progressMax = track ? Number(track.getAttribute("aria-valuemax") ?? NaN) : null;
    const phase = /(准备阶段|交战阶段|战斗结束|系统取消)/.exec(hudText)?.[1] ?? null;
    const remainingSec = /(\d+)\s*s/.exec(hudText)?.[1] ?? null;
    const def = l?.def ?? null;
    const zones = (def?.zones ?? []).filter((z) => z.kind === "war" || /^war_/.test(z.id)).map((z) => ({
      id: z.id, kind: z.kind, name: z.name ?? "", x0: Number(z.x0), z0: Number(z.z0), x1: Number(z.x1), z1: Number(z.z1),
    }));
    const player = l?.player ? { x: Number(l.player.x), y: Number(l.player.y), z: Number(l.player.z), team: l.player.team ?? null } : null;
    const inside = (z) => Boolean(player && z && player.x >= z.x0 && player.x <= z.x1 && player.z >= z.z0 && player.z <= z.z1);
    const rallyA = zones.find((z) => z.id === "war_rally_a") ?? null;
    const rallyB = zones.find((z) => z.id === "war_rally_b") ?? null;
    const flagZone = zones.find((z) => z.id === "war_flag_zone") ?? null;
    const warFlag = [...(l?.inter ?? [])].find((it) => it?.id === "war_flag" || it?.kind === "warflag") ?? null;
    const chars = (l?.chars ?? []).filter((c) => c && String(c.team ?? "").startsWith("war_")).length;
    const layout = def?.warLayout ?? null;
    return {
      locId: def?.id ?? null,
      locKind: def?.kind ?? null,
      locName: def?.name ?? null,
      inBattleLoc: Boolean(def && (String(def.id ?? "").startsWith("war:") || def.id === "battle" || layout)),
      warLayout: layout ? { hasFlag: Boolean(layout.flag), a: Boolean(layout.a), b: Boolean(layout.b) } : null,
      zones, rallyA, rallyB, flagZone,
      player,
      playerInRallyA: inside(rallyA), playerInRallyB: inside(rallyB), playerInFlag: inside(flagZone),
      warFlag: warFlag ? { id: warFlag.id, kind: warFlag.kind, progressPhase: warFlag.data?.progress?.phase ?? null, progressLeft: warFlag.data?.progress?.left ?? null } : null,
      warCharCount: chars,
      warEntryRow: row("war_entry"),
      warProgressRow: row("war_progress"),
      battleHud: { visible: hudVisible, text: hudText, phase, remainingSec: remainingSec === null ? null : Number(remainingSec), progressVisible, progressNow: Number.isFinite(progressNow) ? progressNow : null, progressMax: Number.isFinite(progressMax) ? progressMax : null },
    };
  }).catch(() => null);
}

/** 汇总可用帮战预约（product offers / scheduled contests / admin list 只读核对）。 */
export async function findUsableBattleOffer(page, state) {
  const s = state ?? await readGangState(page);
  if (!s?.clanId) return { ok: false, reason: "no-clan", state: s };
  const offers = s.offers ?? [];
  if (offers.length) {
    return { ok: true, source: "battleOffers", offer: offers[0], state: s };
  }
  const now = s.serverNow;
  const scheduled = (s.contests ?? []).filter((r) => r.status === "scheduled"
    && Array.isArray(r.sides) && r.sides.includes(s.clanId)
    && r.roster && r.roster[s.openid] === s.clanId);
  if (scheduled.length) {
    const entryEnd = (r) => (r.practice && r.prepareMs ? r.prepare : r.prepare + 7 * 60_000);
    const live = scheduled.find((r) => Number.isFinite(now) && now >= r.prepare && now < (r.practice && r.prepareMs ? r.prepare + r.prepareMs : r.prepare + 7 * 60_000));
    if (live) return { ok: true, source: "contests", offer: { id: live.id, target: live.target, prepare: live.prepare, close: live.close, sides: live.sides, practice: live.practice }, state: s };
    return { ok: false, reason: `scheduled-out-of-window:${scheduled[0].id}`, detail: scheduled.map((r) => ({ id: r.id, prepare: r.prepare, entryEnd: entryEnd(r), now })), state: s };
  }
  const admin = await readAdminBattleList(s.realm, s.epoch).catch(() => ({ ok: false, error: "call-failed" }));
  const data = admin.data ?? null;
  const rounds = Array.isArray(data?.rounds) ? data.rounds : Array.isArray(data?.data?.rounds) ? data.data.rounds : [];
  const mine = rounds.find((r) => {
    const roster = r?.roster ?? r?.roster_map ?? null;
    return roster && typeof roster === "object" && roster[s.openid] && Array.isArray(r?.sides) && r.sides.includes(s.clanId);
  });
  if (mine) {
    return { ok: false, reason: "admin-round-needs-window-check", offer: mine, admin: { ok: admin.ok, status: admin.status, error: admin.error }, state: s };
  }
  return {
    ok: false,
    reason: "no-battle-offer",
    detail: {
      adminListOk: admin.ok, adminStatus: admin.status, adminError: admin.error ?? null,
      adminRoundCount: rounds.length, offers: offers.length, scheduledForMe: scheduled.length,
      note: "单账号无法构造有效帮战预约（Admin clan.battle.schedule 需 ≥2 个活跃账号 openid 且 sides ≥2 帮派；未授权使用其他账号）",
    },
    state: s,
  };
}

/** 打开帮派面板→冲突页，读取冲突卡片（含可进入按钮状态）。 */
export async function openGangConflicts(page) {
  const opened = await openGangPanel(page);
  if (!opened.ok) return { ok: false, reason: `panel:${opened.reason ?? "unknown"}` };
  const tab = await openGangTab(page, "conflicts");
  if (!tab.ok) return { ok: false, reason: `conflicts-tab:${tab.reason ?? "unknown"}`, panel: tab.panel ?? null };
  return { ok: true, panel: tab.panel ?? await readGangPanel(page) };
}

/** 在冲突页点击指定场次的「进入」按钮；若出现入场确认弹窗则点主按钮；返回点击后状态。
 * 当前产品（c911bce52c）：冲突页「进入」直接走 backend.clan.enterBattle（ui/panels/gangLive.ts:246-261），
 * 不再弹旧 clanWarEntry 面板；自动召集/入场确认弹窗由 realmSummon 面板挂载 .rn-pc-war-entry-dialog
 * （ui/panels/realmContest.ts:137-160 createWarEntryDialog；realm-ui/realmContest.ts:618,647 registerPanel("realmSummon")；
 * war-entry-dialog/index.ts:253 root）。同时兼容旧 clanWarEntry 面板和确认弹窗两种路径。 */
export async function clickConflictJoin(page, roundId, { timeoutMs = 5_000 } = {}) {
  const panel = await readGangPanel(page);
  const card = panel?.conflicts?.wars?.find((w) => w.id === roundId) ?? null;
  if (!card) return { ok: false, reason: `war-card-missing:${roundId}`, panel };
  if (card.joinDisabled) return { ok: false, reason: `join-disabled:${card.joinReason || "unknown"}`, card };
  const cardLoc = page.locator(`#ui .panel[data-panel="gang"] article.rn-pc-gv-war[data-war-id="${roundId}"]`).first();
  const btns = cardLoc.locator('[data-rn-component="action-button"], button');
  const count = await btns.count().catch(() => 0);
  if (!count) return { ok: false, reason: "join-button-missing", card };
  const joinBtn = btns.nth(count - 1);
  const disabled = await joinBtn.isDisabled().catch(() => true);
  if (disabled) return { ok: false, reason: "join-button-disabled", card };
  await joinBtn.click({ timeout: 3_000 }).catch(() => undefined);
  // 可能是入场确认弹窗（realmSummon .rn-pc-war-entry-dialog / 旧 clanWarEntry），或联机直接 enterBattle 触发场景切换
  const after = await pollUntil(
    () => page.evaluate(() => {
      const g = window.__game?.link?.g ?? window.__game;
      const vis = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 2 && r.height > 2 && cs.display !== "none" && cs.visibility !== "hidden";
      };
      const dialogRoot = [...document.querySelectorAll(".rn-pc-war-entry-dialog")].find(vis) ?? null;
      const summonPanel = [...document.querySelectorAll('#ui .panel[data-panel="realmSummon"]')].find(vis) ?? null;
      const legacyPanel = [...document.querySelectorAll('#ui .panel[data-panel="clanWarEntry"]')].find(vis) ?? null;
      const def = g?.loc?.def ?? null;
      return {
        warEntryOpen: Boolean(dialogRoot || summonPanel || legacyPanel),
        warEntryPanel: dialogRoot ? "war-entry-dialog" : summonPanel ? "realmSummon" : legacyPanel ? "clanWarEntry" : null,
        locId: def?.id ?? null,
        inBattle: Boolean(def && (String(def.id ?? "").startsWith("war:") || def.id === "battle" || def?.warLayout)),
      };
    }).catch(() => null),
    (v) => Boolean(v && (v.warEntryOpen || v.inBattle)),
    { timeoutMs, pollMs: 200, label: `war:join:${roundId}` },
  );
  return { ok: after.ok, card, after: after.value ?? null, reason: after.ok ? null : "neither-war-dialog-nor-battle" };
}

/** 若入场确认弹窗打开（当前产品在 realmSummon 面板内 .rn-pc-war-entry-dialog，兼容旧 clanWarEntry），点击主按钮。 */
export async function confirmWarEntryDialog(page, { timeoutMs = 4_000 } = {}) {
  const probe = await page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 2 && r.height > 2 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const dialogRoot = [...document.querySelectorAll(".rn-pc-war-entry-dialog")].find(vis) ?? null;
    const panel = [...document.querySelectorAll('#ui .panel[data-panel="realmSummon"], #ui .panel[data-panel="clanWarEntry"]')].find(vis) ?? null;
    const scope = dialogRoot ?? panel;
    if (!scope) return null;
    const primaryBtn = scope.querySelector('.rn-pc-notice-actions [data-rn-component="action-button"], .rn-pc-notice-actions button')
      ?? [...scope.querySelectorAll('[data-rn-component="action-button"], button')].pop() ?? null;
    return {
      panelKey: dialogRoot ? "war-entry-dialog" : (panel?.dataset?.panel ?? null),
      text: tx(scope).slice(0, 300),
      primaryText: tx(primaryBtn),
      primaryDisabled: Boolean(primaryBtn?.disabled),
      reasonText: tx(scope.querySelector(".rn-pc-disabled-action-reason")),
    };
  }).catch(() => null);
  if (!probe) return { ok: false, reason: "war-entry-dialog-not-open" };
  if (probe.primaryDisabled) return { ok: false, reason: `primary-disabled:${probe.reasonText || "unknown"}`, info: probe };
  await page.locator('.rn-pc-war-entry-dialog .rn-pc-notice-actions [data-rn-component="action-button"], .rn-pc-war-entry-dialog .rn-pc-notice-actions button, #ui .panel[data-panel="realmSummon"] .rn-pc-notice-actions [data-rn-component="action-button"], #ui .panel[data-panel="realmSummon"] .rn-pc-notice-actions button, #ui .panel[data-panel="clanWarEntry"] [data-rn-component="action-button"], #ui .panel[data-panel="clanWarEntry"] button').first().click({ timeout: 3_000 }).catch(() => undefined);
  const closed = await pollUntil(
    () => page.evaluate(() => {
      const vis = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 2 && r.height > 2 && cs.display !== "none" && cs.visibility !== "hidden";
      };
      const dialogOpen = [...document.querySelectorAll(".rn-pc-war-entry-dialog")].some(vis);
      const panelOpen = [...document.querySelectorAll('#ui .panel[data-panel="realmSummon"], #ui .panel[data-panel="clanWarEntry"]')].some(vis);
      return Boolean(dialogOpen || panelOpen);
    }).catch(() => false),
    (v) => v === false,
    { timeoutMs, pollMs: 200, label: "war:entry-dialog-close" },
  );
  return { ok: closed.ok, info: probe, reason: closed.ok ? null : "war-entry-dialog-not-closed" };
}

/** 等进入战场场景（loc 带 warLayout 或 id=war:/battle）。 */
export async function waitBattleScene(page, { timeoutMs = 120_000, pollMs = 500 } = {}) {
  const waited = await pollUntil(
    () => readWarHud(page),
    (s) => Boolean(s && s.inBattleLoc),
    { timeoutMs, pollMs, label: "war:battle-scene" },
  );
  return { ok: waited.ok, hud: waited.value ?? await readWarHud(page), reason: waited.ok ? null : "battle-scene-not-entered" };
}

/** 等待战场 HUD 进入指定阶段（prep/live/end）并返回读数。 */
export async function waitBattlePhase(page, phase, { timeoutMs = 30_000, pollMs = 500 } = {}) {
  const lab = { prep: "准备阶段", live: "交战阶段", end: "战斗结束" }[phase] ?? phase;
  const waited = await pollUntil(
    () => readWarHud(page),
    (s) => Boolean(s && (s.battleHud?.phase === lab || (phase === "prep" && s.warProgressRow && /待命/.test(s.warProgressRow.title || "")))),
    { timeoutMs, pollMs, label: `war:phase:${phase}` },
  );
  return { ok: waited.ok, hud: waited.value ?? await readWarHud(page), reason: waited.ok ? null : `phase-not-${phase}` };
}

export { closeGangPanels as closeWarPanels };
