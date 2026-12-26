/**
 * b09-dev-b09-06：ROW-431/432/433（单机/联机 ESC 菜单、单机入口逐个打开、监狱/被铐置灰、联机 UID 复制）共用能力 flow（DEV-B09-06 独占）。
 *
 * 产品源码（D:\codes\redname，只读）：
 *   - ESC 菜单宿主：`game/src/ui/panels/escMenu.ts:49-60` ESC_ENTRIES（authority/skins/mall/shipments/land/party/clan/mail/codex/settings/exit，
 *     `online`/`offline`/`greyWhenArrested` 标志）；`:73-77` isArrestedOrPrisoner（prison 场景 / surrendered / cuffed / arrestOf / detention.releaseIn>0）；
 *     `:84-95` escEntryReason（`accountAccess(g).accountMenu ? online : offline`；离线队伍 → "仅联机可用"；被捕受限 → "被捕受限"；联机 clan 受 hasServer/行动中/拘留限制）；
 *     `:105-115` openid/copyId（navigator.clipboard.writeText + toast "ID 已复制"）；`:150-160` uidDisplay `ID: ${shortOpenId(id)}`、`uidFull=id`。
 *   - ESC 菜单视图 DOM：`game/src/ui-components/web/navigation/esc-menu-view/index.ts:122,184-193,334-335`
 *     （`.rn-pc-esc-menu-view[data-rn-component="esc-menu-view"]`、`button.rn-pc-em-item[data-esc]`、`.rn-pc-em-label`/`.rn-pc-em-reason`、
 *      `.rn-pc-em-list` / `.rn-pc-em-extra` / `.rn-pc-em-actions`、`.rn-pc-em-uid[title=完整id]` / `.rn-pc-em-uid-text` / `.rn-pc-em-uid-copy`）；
 *     `:116-123` disabled=Boolean(disabledReason)、aria-disabled 同步。
 *   - 面板注册 id：authority/skins/mall/tree/pyramid/party/gang/mail/codex/settings（`escMenu.ts:261-268` handleEntryAction 与各 registerPanel）。
 *   - 单机入口：`game/src/backend/sceneAccess.ts:10-20` accountMenu = g.remote；`main.ts:300-305` `?backend=local`/`solo` 走本地后端；
 *     当前桌面默认 UI 为 mobile（`ui-shared/pcUiScheme.ts:6,81-83`：空存储默认 mobile），隔离上下文需带 `pcUi=pc` 才渲染 PC 主菜单/ESC 菜单 DOM；
 *     `ui/panels/servers.ts:111-116,125-136` 出发/joinFreshServer → joinListed 首次到达红名号（prison）；`render/input.ts:953-959`
 *     ESC 在单机先开 mainMenu 再由 `servers.ts` 转 escMenu（g.loc && !fullMenu）。
 *   - 被铐状态构造：`core/systems/player.ts:840-854`（需城内）；`core/systems/police/index.ts:826-874` surrenderOrShout（罪犯投降，Q 键同命令）；
 *     `core/systems/police/index.ts:1815-1824,2168-2182` AI 警察对 surrended 嫌疑 arrestStep 走到 1.15m 启动 startCuffing（2.5s）→ completeCuff → ch.cuffed=true。
 *   - 本地 GM：`backend/local/gm.ts`（runCommand→tools.gm `god_on/god_off`；switchIdentity；spawnBots/clearBots）。
 *
 * 约束：单机页面在隔离 incognito context（browser.newContext，slot 隔离）进行，不影响 lane 联机页；被测菜单/面板用真实键盘/点击；
 *       仅被铐前置用本地 GM 构造环境（身份/刷警/锁血基线），不替代被测 Esc 菜单读取；所有等待 pollUntil 产品状态。
 */
import { pollUntil } from "./poll.mjs";
import { openIsolatedGame, closeIsolated, gameEntryUrl, waitMainMenu, clickMainMenuRun, waitLoc } from "./b02-dev-b02-01.mjs";

export const ESC_PANEL_SEL = '#ui .panel[data-panel="escMenu"]';

/** 构造单机入口 URL（`?backend=local&slot=<slot>&pcUi=pc`，隔离本地存档键 `robrun.slot.<slot>.*`；pcUi=pc 见 pcUiScheme.ts:6,81-83）。 */
export function soloGameUrl(slot = "b09solo") {
  const u = new URL(gameEntryUrl());
  u.search = "";
  u.searchParams.set("backend", "local");
  u.searchParams.set("slot", String(slot || "b09solo"));
  u.searchParams.set("pcUi", "pc");
  return u.href;
}

/** 读单机/联机通用运行态（身份/位置/倒地/被铐/投降/锁血/面板/加载/警员数）。 */
export function readSoloState(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const g = window.__game;
    if (!g) return { hasGame: false, locId: null, locKind: null, loadingVisible: false, playerReady: false, panels: [] };
    const loc = g.loc ?? null;
    const ch = loc?.player ?? null;
    const p = g.p ?? null;
    const loadEl = document.querySelector('[data-rn-component="loading-screen"]');
    const loadingVisible = Boolean(loadEl && loadEl.hidden !== true && vis(loadEl));
    const panels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel);
    const policeChars = loc?.chars ? loc.chars.filter((c) => c && c.faction === "police") : [];
    const me = ch ? { x: Number(ch.x), z: Number(ch.z) } : null;
    let nearestPoliceDist = null;
    if (me && policeChars.length) {
      nearestPoliceDist = Math.round(Math.sqrt(Math.min(...policeChars.map((c) => (Number(c.x) - me.x) ** 2 + (Number(c.z) - me.z) ** 2))) * 10) / 10;
    }
    return {
      hasGame: true,
      remote: Boolean(g.remote),
      backendMode: g.backend?.mode ?? null,
      hasServer: Boolean(g.hasServer),
      realm: g.realm?.realm ?? null,
      openid: g.realm?.openid ?? g.openid ?? null,
      locId: loc?.def?.id ?? null,
      locKind: loc?.def?.kind ?? null,
      locName: loc?.def?.name ?? null,
      loadingVisible,
      panels,
      playerReady: Boolean(ch && Number.isFinite(Number(ch.x)) && Number.isFinite(Number(ch.z))),
      player: ch ? {
        x: Number.isFinite(Number(ch.x)) ? Math.round(Number(ch.x) * 10) / 10 : null,
        z: Number.isFinite(Number(ch.z)) ? Math.round(Number(ch.z) * 10) / 10 : null,
        alive: ch.alive === true,
        cuffed: ch.cuffed === true,
        surrendered: ch.surrendered === true,
        downed: Boolean(ch.action && (ch.action.kind === "downed" || ch.action.kind === "bleed")),
        hp: Number.isFinite(Number(ch.hp)) ? Number(ch.hp) : null,
        faction: ch.faction ?? null,
      } : null,
      pIdentity: p?.identity ?? null,
      pGodMode: p?.godMode === true,
      detentionReleaseIn: Number(p?.detention?.releaseIn ?? 0) || 0,
      policeCount: policeChars.length,
      nearestPoliceDist,
      partyMembers: g.realm?.party?.party?.id ? Object.keys(g.realm.party.party.members ?? {}).length : 0,
    };
  }).catch(() => ({ hasGame: false, locId: null, locKind: null, loadingVisible: false, playerReady: false, panels: [] }));
}

/** 打开隔离单机页面（fresh solo slot）→ 主菜单「出发」→ 首次到达红名号（prison）。 */
export async function openSoloGame(browser, { slot = "b09solo", reason = "solo" } = {}) {
  const url = soloGameUrl(slot);
  const opened = await openIsolatedGame(browser, { url, timeoutMs: 45_000 });
  if (!opened.ok) return { ok: false, stage: "open", reason: opened.reason ?? "open-failed", url, context: null, page: null };
  const page = opened.page;
  const context = opened.context;
  const menu = await waitMainMenu(page, { timeoutMs: 60_000 });
  if (!menu.ok) {
    const state = await readSoloState(page);
    return { ok: false, stage: "menu", reason: menu.reason ?? "main-menu-not-ready", url, context, page, menu: menu.state ?? null, state };
  }
  const click = await clickMainMenuRun(page);
  if (!click.ok) {
    const state = await readSoloState(page);
    return { ok: false, stage: "click", reason: click.reason ?? "run-click-failed", url, context, page, menu: menu.state ?? null, click, state };
  }
  const arrive = await waitLoc(page, "prison", { timeoutMs: 60_000 });
  const state = await readSoloState(page);
  return {
    ok: arrive.ok === true && state.locId === "prison",
    stage: arrive.ok ? "done" : "arrive",
    reason: arrive.ok ? (state.locId === "prison" ? null : `unexpected-loc:${state.locId ?? "无"}`) : (arrive.reason ?? "arrive-prison-failed"),
    url, context, page, menu: menu.state ?? null, click, arrival: arrive.state ?? null, state,
  };
}

/** 单机内通过产品命令 travel.go 切换场景并等就绪（locId/playerReady/loading 隐藏）。 */
export async function soloTravelTo(page, locId, { timeoutMs = 45_000, reason = "solo-travel" } = {}) {
  const res = await page.evaluate((id) => {
    const g = window.__game;
    if (!g || typeof g.act !== "function") return { ok: false, reason: "no-game-act" };
    let ret = null;
    try { ret = g.act("travel.go", { id }); } catch (e) { return { ok: false, reason: String(e?.message ?? e).slice(0, 160) }; }
    return { ok: ret == null, ret: ret == null ? null : String(ret).slice(0, 160) };
  }, locId).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 160) }));
  if (!res.ok) return { ok: false, stage: "command", reason: `travel.go-rejected:${res.reason ?? res.ret ?? "unknown"}`, command: res, state: await readSoloState(page) };
  const hit = await pollUntil(() => readSoloState(page), (s) => Boolean(s?.locId === locId && s?.playerReady && !s?.loadingVisible), {
    timeoutMs, pollMs: 200, label: `${reason}:${locId}`, log: false,
  });
  const state = hit.value ?? await readSoloState(page);
  return { ok: Boolean(hit.ok), stage: hit.ok ? "done" : "wait", command: res, state, reason: hit.ok ? null : `scene-not-ready:${locId}(loc=${state?.locId ?? "无"} loading=${state?.loadingVisible ?? "无"})` };
}

/** 调用本地后端 GM（仅单机隔离页 setup/cleanup）：switchIdentity/spawnBots/clearBots/runCommand 等。 */
export async function soloBackendGm(page, method, args = []) {
  return page.evaluate(async ({ m, a }) => {
    const g = window.__game;
    const gm = g?.backend?.gm;
    if (!gm || typeof gm[m] !== "function") return { ok: false, data: null, error: `no-gm-${m}` };
    try {
      const res = await gm[m](...a);
      return { ok: res?.ok !== false, data: res?.data ?? null, error: res?.error ?? null };
    } catch (e) {
      return { ok: false, data: null, error: String(e?.message ?? e).slice(0, 160) };
    }
  }, { m: method, a: args }).catch((e) => ({ ok: false, data: null, error: String(e?.message ?? e).slice(0, 160) }));
}

/** 单机显式设置锁血（god_on/god_off 布尔写入 + 回读 p.godMode；不用翻转语义）。 */
export async function setSoloGodState(page, want, { timeoutMs = 3_000 } = {}) {
  const st = await readSoloState(page);
  if (!st?.hasGame || !st?.playerReady) return { ok: false, before: null, after: null, method: "none", reason: "player-not-ready" };
  const before = st.pGodMode === true;
  const desired = Boolean(want);
  if (before === desired) return { ok: true, before, after: before, method: "already", changed: false, reason: null };
  const res = await soloBackendGm(page, "runCommand", [desired ? "god_on" : "god_off"]);
  const hit = await pollUntil(() => readSoloState(page), (s) => Boolean(s?.hasGame && (s.pGodMode === true) === desired), {
    timeoutMs, pollMs: 120, label: `solo-god-${desired ? "on" : "off"}`, log: false,
  });
  return {
    ok: Boolean(hit.ok), before, after: hit.value?.pGodMode === true, method: "tools.gm god_on/god_off",
    changed: hit.ok === true, endpointOk: res.ok === true, endpointError: res.error ?? null,
    reason: hit.ok ? null : (res.error ?? "god-state-not-confirmed"),
  };
}

/** 单机锁血基线守卫（读基线 → 显式开启 → 返回 guard 供 finally 恢复）。 */
export async function beginSoloGodGuard(page, { why = "solo" } = {}) {
  const st = await readSoloState(page);
  if (!st?.hasGame || !st?.playerReady) return { ok: false, why, before: null, after: null, reason: "player-not-ready" };
  const before = st.pGodMode === true;
  if (before) return { ok: true, why, before: true, after: true, action: "already-on", reason: null, changed: false };
  const set = await setSoloGodState(page, true);
  return { ok: set.ok === true, why, before: false, after: set.after, action: set.method, changed: set.changed, reason: set.reason ?? null };
}

/** 按基线恢复单机锁血（before=true 保持/恢复开，before=false 关闭）。 */
export async function restoreSoloGodGuard(page, guard) {
  if (!guard || guard.before === null || guard.before === undefined) return { ok: true, skipped: true, before: guard?.before ?? null, after: null, reason: guard?.reason ?? null };
  const set = await setSoloGodState(page, guard.before === true);
  return { ok: set.ok === true, before: guard.before, after: set.after, target: guard.before === true, method: set.method, reason: set.reason ?? null };
}

/**
 * 单机市内构造「被铐」前置（本地 GM setup + 产品流程）：GM 切 criminal → GM 刷警 2 名 → 产品命令投降 → 等 AI 警察走上铐（≤timeoutMs）。
 * 不直接改 c.chuffed；构造失败返回 stage/reason 由用例按 data-precondition(state) skip。
 */
export async function soloPrepareCuffed(page, { timeoutMs = 40_000 } = {}) {
  const out = { ok: false, stage: "init", reason: null, identityBefore: null, identityAfter: null, surrendered: false, cuffed: false, policeSpawned: 0, attempts: [], gm: [] };
  const st0 = await readSoloState(page);
  if (!st0?.hasGame || !st0?.locId) return { ...out, stage: "scene", reason: "no-scene" };
  out.locId = st0.locId; out.locKind = st0.locKind; out.identityBefore = st0.pIdentity ?? null;
  if (!st0.playerReady) return { ...out, stage: "ready", reason: "player-not-ready" };
  if (st0.locKind !== "city") return { ...out, stage: "scene", reason: `not-city:${st0.locKind ?? "无"}` };
  if (st0.player?.cuffed) { return { ...out, ok: true, stage: "done", cuffed: true, surrendered: true, identityAfter: st0.pIdentity ?? null, state: st0, reason: null }; }
  const gmId = await soloBackendGm(page, "switchIdentity", ["criminal"]);
  out.gm.push({ action: "switchIdentity(criminal)", ok: gmId.ok, error: gmId.error ?? null });
  const idHit = await pollUntil(() => readSoloState(page), (s) => s?.pIdentity === "criminal", { timeoutMs: 4_000, pollMs: 120, label: "solo-criminal", log: false });
  out.identityAfter = idHit.value?.pIdentity ?? null;
  if (!idHit.ok) return { ...out, stage: "identity", reason: `identity-not-criminal:${gmId.error ?? "timeout"}` };
  const spawn = async (count) => {
    const r = await soloBackendGm(page, "spawnBots", ["police", count]);
    out.gm.push({ action: `spawnBots(police,${count})`, ok: r.ok, error: r.error ?? null });
    const hit = await pollUntil(() => readSoloState(page), (s) => Number(s?.policeCount ?? 0) > 0, { timeoutMs: 4_000, pollMs: 150, label: "solo-police-spawn", log: false });
    return hit.value?.policeCount ?? 0;
  };
  out.policeSpawned = await spawn(2);
  if (out.policeSpawned <= 0) return { ...out, stage: "police", reason: `police-spawn-failed:${out.gm.at(-1)?.error ?? "none"}` };
  const sur = await page.evaluate(() => {
    const g = window.__game;
    if (!g || typeof g.act !== "function") return { ok: false, reason: "no-game-act" };
    let ret = null;
    try { ret = g.act("police.surrenderOrShout", { voiceSex: g.profile?.sex }); } catch (e) { return { ok: false, reason: String(e?.message ?? e).slice(0, 160) }; }
    return { ok: ret == null, ret: ret == null ? null : String(ret).slice(0, 160) };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 160) }));
  const surHit = await pollUntil(() => readSoloState(page), (s) => Boolean(s?.player?.surrendered), { timeoutMs: 4_000, pollMs: 120, label: "solo-surrendered", log: false });
  out.surrendered = surHit.ok === true;
  if (!out.surrendered) return { ...out, stage: "surrender", reason: `surrender-failed:${sur.reason ?? "timeout"}` };
  const firstWait = Math.min(timeoutMs, 24_000);
  let cuffedHit = await pollUntil(() => readSoloState(page), (s) => Boolean(s?.player?.cuffed), { timeoutMs: firstWait, pollMs: 250, label: "solo-cuffed", log: false });
  if (!cuffedHit.ok) {
    out.attempts.push({ phase: "first", nearest: cuffedHit.last?.nearestPoliceDist ?? null, police: cuffedHit.last?.policeCount ?? 0, pos: cuffedHit.last?.player ?? null });
    // 再刷 2 名警察（若上限允许）并再等剩余窗口
    const extra = await spawn(2);
    if (extra > 0) {
      const remaining = Math.max(4_000, timeoutMs - firstWait);
      cuffedHit = await pollUntil(() => readSoloState(page), (s) => Boolean(s?.player?.cuffed), { timeoutMs: remaining, pollMs: 250, label: "solo-cuffed-retry", log: false });
    }
  }
  out.cuffed = cuffedHit.ok === true;
  out.state = cuffedHit.value ?? await readSoloState(page);
  if (!out.cuffed) {
    out.attempts.push({ phase: "final", nearest: cuffedHit.last?.nearestPoliceDist ?? null, police: cuffedHit.last?.policeCount ?? 0, surrendered: cuffedHit.last?.player?.surrendered ?? false });
    out.stage = "cuff";
    out.reason = `cuffed-timeout:police=${out.policeSpawned} nearest=${out.state?.nearestPoliceDist ?? "无"} surrendered=${out.state?.player?.surrendered ?? false}`;
    return out;
  }
  out.ok = true; out.stage = "done"; out.reason = null;
  return out;
}

/** 读 ESC 菜单完整状态（面板、主列表/额外/底栏条目、UID 区域、可见面板）。 */
export function readEscMenuDetailed(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const panels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel);
    const panel = [...document.querySelectorAll('#ui .panel[data-panel="escMenu"]')].find(vis) ?? null;
    const root = panel?.querySelector(".rn-pc-esc-menu-view") ?? [...document.querySelectorAll(".rn-pc-esc-menu-view")].find(vis) ?? null;
    const rowsIn = (sel) => {
      const host = root?.querySelector(sel) ?? null;
      if (!host) return [];
      return [...host.querySelectorAll("button.rn-pc-em-item[data-esc]")].map((b) => ({
        id: b.dataset.esc || "",
        label: tx(b.querySelector(".rn-pc-em-label")),
        disabled: Boolean(b.disabled) || b.getAttribute("aria-disabled") === "true",
        nativeDisabled: Boolean(b.disabled),
        ariaDisabled: b.getAttribute("aria-disabled"),
        reason: tx(b.querySelector(".rn-pc-em-reason")),
        badge: tx(b.querySelector(".rn-pc-em-badge")),
        visible: vis(b),
      }));
    };
    const main = rowsIn(".rn-pc-em-list");
    const extra = rowsIn(".rn-pc-em-extra");
    const footer = rowsIn(".rn-pc-em-actions");
    const uidRow = root?.querySelector(".rn-pc-em-uid") ?? null;
    const uidTextEl = root?.querySelector(".rn-pc-em-uid-text") ?? null;
    const copyBtn = root?.querySelector(".rn-pc-em-uid-copy") ?? null;
    return {
      panelVisible: Boolean(panel && vis(panel)),
      viewPresent: Boolean(root && vis(root)),
      title: tx(root?.querySelector(".rn-pc-em-title")),
      playerName: tx(root?.querySelector(".rn-pc-em-name")),
      main, extra, footer,
      all: [...main, ...extra, ...footer],
      uid: {
        rowPresent: Boolean(uidRow),
        rowVisible: Boolean(uidRow && !uidRow.hidden && vis(uidRow)),
        display: tx(uidTextEl),
        full: uidRow?.getAttribute("title") ?? null,
        copyVisible: Boolean(copyBtn && vis(copyBtn)),
        copyLabel: copyBtn?.getAttribute("aria-label") || copyBtn?.getAttribute("title") || "",
        copyDisabled: copyBtn ? Boolean(copyBtn.disabled) : null,
      },
      panelIds: panels,
    };
  }).catch(() => ({
    panelVisible: false, viewPresent: false, title: "", playerName: "", main: [], extra: [], footer: [], all: [],
    uid: { rowPresent: false, rowVisible: false, display: "", full: null, copyVisible: false, copyLabel: "", copyDisabled: null }, panelIds: [],
  }));
}

/** 读可见 #ui 面板 id 列表。 */
export function readVisiblePanelIds(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    return [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel);
  }).catch(() => []);
}

/** 等产品输入门禁就绪：loading 遮罩（isLoadingOverlayVisible 同源判据，input.ts:335-338,925）可见时按键会被吞掉。 */
export async function waitEscInputReady(page, { timeoutMs = 12_000 } = {}) {
  const hit = await pollUntil(() => page.evaluate(() => {
    const inp = window.__loop?.input;
    const loadingOverlay = typeof inp?.isLoadingOverlayVisible === "function" ? inp.isLoadingOverlayVisible() === true : false;
    const loadingEl = Boolean(document.querySelector('.loading-screen:not([hidden]), [data-rn-component="loading-screen"]:not([hidden])'));
    return { ready: !loadingOverlay && !loadingEl, loadingOverlay, loadingEl };
  }).catch(() => ({ ready: false, loadingOverlay: null, loadingEl: null })), (s) => s?.ready === true, {
    timeoutMs, pollMs: 160, label: "esc-input-ready", log: false,
  });
  return { ok: Boolean(hit.ok), state: hit.value ?? hit.last ?? null, reason: hit.ok ? null : "input-gate-not-ready" };
}

/** 真实 Escape 打开 ESC 菜单（若被其它面板遮挡会逐次关闭并重试；单机 mainMenu→escMenu 转交也覆盖）。 */
export async function openEscMenuByKey(page, { timeoutMs = 4_000, maxTries = 6 } = {}) {
  const ready = await waitEscInputReady(page, { timeoutMs: Math.max(8_000, timeoutMs * 2) });
  const t0 = Date.now();
  let tries = 0;
  while (tries < maxTries && Date.now() - t0 < timeoutMs) {
    const st = await readEscMenuDetailed(page);
    if (st.panelVisible && st.viewPresent) return { ok: true, method: tries === 0 ? "already" : "esc-key", tries, state: st };
    await page.keyboard.press("Escape").catch(() => undefined);
    tries += 1;
    await page.waitForTimeout(360);
  }
  const state = await readEscMenuDetailed(page);
  return { ok: Boolean(state.panelVisible && state.viewPresent), method: "esc-key", tries, inputReady: ready, state, panels: state.panelIds ?? [], reason: state.panelVisible ? null : (ready.ok ? "esc-menu-not-open" : `esc-menu-not-open(${ready.reason})`) };
}

/** 关闭所有可见面板（真实 Escape 优先，面板不退时用 __panels.close(id) 兜底；止于面板清空，避免多按 Esc 重新开菜单）。 */
export async function closeAllVisiblePanels(page, { maxTries = 8 } = {}) {
  for (let i = 0; i < maxTries; i += 1) {
    const ids = await readVisiblePanelIds(page);
    if (!ids.length) return { ok: true, tries: i, panelIds: [] };
    await page.keyboard.press("Escape").catch(() => undefined);
    await page.waitForTimeout(260);
    const after = await readVisiblePanelIds(page);
    if (after.length && ids.length === after.length && after.every((x, j) => x === ids[j])) {
      await page.evaluate((list) => {
        for (const id of list) {
          try { window.__panels?.close?.(id); } catch (e) { /* ignore */ }
        }
      }, ids).catch(() => undefined);
      await page.waitForTimeout(240);
    }
  }
  const left = await readVisiblePanelIds(page);
  return { ok: left.length === 0, tries: maxTries, panelIds: left };
}

/** 点击 ESC 菜单条目（真实 locator click）；禁用项不点击并返回 disabled=true。 */
export async function clickEscMenuItem(page, id, { timeoutMs = 3_000 } = {}) {
  const panel = page.locator(ESC_PANEL_SEL).first();
  const btn = panel.locator(`button.rn-pc-em-item[data-esc="${id}"]`).first();
  if (!(await btn.count().catch(() => 0))) return { ok: false, disabled: null, reason: `item-missing:${id}` };
  if (await btn.isDisabled().catch(() => false)) return { ok: false, disabled: true, reason: `item-disabled:${id}` };
  let clickError = null;
  await btn.click({ timeout: timeoutMs }).catch((e) => { clickError = String(e?.message ?? e).slice(0, 160); });
  return { ok: !clickError, disabled: false, reason: clickError ? `click-error:${clickError}` : null };
}

/** 等指定 #ui 面板可见。 */
export async function waitPanelVisible(page, panelId, { timeoutMs = 6_000 } = {}) {
  const hit = await pollUntil(() => readVisiblePanelIds(page), (ids) => Array.isArray(ids) && ids.includes(panelId), {
    timeoutMs, pollMs: 140, label: `panel-${panelId}`, log: false,
  });
  return { ok: Boolean(hit.ok), panelId, panelIds: hit.value ?? await readVisiblePanelIds(page), reason: hit.ok ? null : `panel-not-visible:${panelId}` };
}

/** 读 HUD toast 文本列表（.hud-toasts / toast-stack 后代）。 */
export function readToasts(page) {
  return page.evaluate(() => {
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const nodes = [...document.querySelectorAll('[data-rn-component="toast-stack"] *, .hud-toasts *, .hud-toasts')];
    const out = [];
    for (const n of nodes) {
      const t = tx(n);
      if (t && !out.includes(t) && t.length <= 120) out.push(t);
    }
    return out.slice(-20);
  }).catch(() => []);
}

/** 授予剪贴板权限（同源）；Playwright API 失败时回退 CDP Browser.grantPermissions；失败返回错误不抛。 */
export async function grantClipboardPermissions(page) {
  let origin = null;
  try { origin = new URL(page.url()).origin; } catch { origin = null; }
  if (!origin) return { ok: false, origin: null, error: "no-origin" };
  try {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
    return { ok: true, origin, via: "context.grantPermissions", error: null };
  } catch (e1) {
    try {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Browser.grantPermissions", { origin, permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });
      await cdp.detach().catch(() => undefined);
      return { ok: true, origin, via: "cdp.Browser.grantPermissions", error: null };
    } catch (e2) {
      return { ok: false, origin, error: `${String(e1?.message ?? e1).slice(0, 120)} | ${String(e2?.message ?? e2).slice(0, 120)}` };
    }
  }
}

/** 安装只读剪贴板探针（包裹 navigator.clipboard.writeText 记录调用参数，仍调用原实现）。 */
export function installClipboardProbe(page) {
  return page.evaluate(() => {
    const store = window.__rnClipboardProbe = window.__rnClipboardProbe ?? { installed: false, calls: [] };
    if (store.installed) return { installed: true, via: "already" };
    const clip = navigator.clipboard;
    if (!clip || typeof clip.writeText !== "function") return { installed: false, reason: "no-clipboard" };
    try {
      const orig = clip.writeText.bind(clip);
      clip.writeText = (text) => {
        store.calls.push({ text: String(text ?? ""), at: Date.now() });
        return orig(text);
      };
      store.installed = true;
      return { installed: true, via: "wrap" };
    } catch (e) {
      return { installed: false, reason: String(e?.message ?? e).slice(0, 120) };
    }
  }).catch((e) => ({ installed: false, reason: String(e?.message ?? e).slice(0, 120) }));
}

export function readClipboardProbe(page) {
  return page.evaluate(() => {
    const s = window.__rnClipboardProbe;
    if (!s) return { installed: false, count: 0, lastText: null, calls: [] };
    const calls = Array.isArray(s.calls) ? s.calls.slice(-6) : [];
    return { installed: s.installed === true, count: Array.isArray(s.calls) ? s.calls.length : 0, lastText: calls.length ? calls[calls.length - 1].text : null, calls };
  }).catch(() => ({ installed: false, count: 0, lastText: null, calls: [] }));
}

export function readClipboard(page) {
  return page.evaluate(async () => {
    try {
      const text = await navigator.clipboard.readText();
      return { ok: true, text: String(text ?? ""), error: null };
    } catch (e) {
      return { ok: false, text: null, error: String(e?.message ?? e).slice(0, 160) };
    }
  }).catch((e) => ({ ok: false, text: null, error: String(e?.message ?? e).slice(0, 160) }));
}

/** 点击 UID 复制按钮并等待 toast「ID 已复制」+ 读回剪贴板/探针。 */
export async function clickCopyUidAndObserve(page, { uid, timeoutMs = 5_000 } = {}) {
  const panel = page.locator(ESC_PANEL_SEL).first();
  const btn = panel.locator(".rn-pc-em-uid-copy").first();
  if (!(await btn.count().catch(() => 0))) return { ok: false, clicked: false, reason: "copy-button-missing", toastSeen: false, toastText: "", clipboard: null, probe: null };
  let clickError = null;
  await btn.click({ timeout: 3_000 }).catch((e) => { clickError = String(e?.message ?? e).slice(0, 160); });
  if (clickError) return { ok: false, clicked: false, reason: `click-error:${clickError}`, toastSeen: false, toastText: "", clipboard: null, probe: null };
  const t0 = Date.now();
  let toasts = [];
  let toastText = "";
  while (Date.now() - t0 < timeoutMs) {
    toasts = await readToasts(page);
    toastText = toasts.find((t) => t.includes("ID 已复制")) ?? "";
    if (toastText) break;
    await page.waitForTimeout(120);
  }
  await page.waitForTimeout(180);
  const clipboard = await readClipboard(page);
  const probe = await readClipboardProbe(page);
  const clipOk = clipboard.ok === true && clipboard.text === uid;
  const probeOk = probe.lastText === uid;
  return {
    ok: Boolean(toastText) && (clipboard.ok ? clipOk : probeOk),
    clicked: true, toastSeen: Boolean(toastText), toastText, toasts,
    clipboard, probe, clipOk, probeOk,
    verifiedBy: clipboard.ok ? "clipboard.readText" : (probeOk ? "clipboard-probe" : "none"),
    reason: toastText ? (clipboard.ok ? (clipOk ? null : `clipboard-mismatch:${String(clipboard.text ?? "").slice(0, 40)}`) : (probeOk ? null : "clipboard-unverified")) : "toast-missing",
  };
}

/** 与产品 `shortOpenId`（core/openid.ts:17-19）一致的短码。 */
export function shortOpenId(id) {
  const s = String(id ?? "");
  return s.length > 16 ? `${s.slice(0, 8)}…${s.slice(-4)}` : s;
}

export default {
  ESC_PANEL_SEL,
  soloGameUrl,
  readSoloState,
  openSoloGame,
  soloTravelTo,
  soloBackendGm,
  setSoloGodState,
  beginSoloGodGuard,
  restoreSoloGodGuard,
  soloPrepareCuffed,
  readEscMenuDetailed,
  readVisiblePanelIds,
  waitEscInputReady,
  openEscMenuByKey,
  closeAllVisiblePanels,
  clickEscMenuItem,
  waitPanelVisible,
  readToasts,
  grantClipboardPermissions,
  installClipboardProbe,
  readClipboardProbe,
  readClipboard,
  clickCopyUidAndObserve,
  shortOpenId,
};
