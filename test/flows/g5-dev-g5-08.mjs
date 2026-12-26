/**
 * g5-dev-g5-08：ROW-318（刷新后停在主菜单并从续档首页出发 / 续档后位置与朝向实际表现记录 / 首次无存档打开时的续档表现）
 * 专属能力 flow（DEV-G5-08 独占）；本波 G5-09/G5-10 复用其主菜单续档读取、全量快照与刷新续档原语。
 *
 * 产品源码（D:\codes\redname @ c911bce52c，只读）：
 *   - 单机启动/主菜单：`main.ts:965-966 bindSoloSaveSession + g.boot()`（`core/game.ts:492-520` 读 `core/soloSave.ts` slot 存档
 *     `robrun.slot.<slot>.robrun.save`={profile,server} + offline advance）；`main.ts:1138-1149` 启动选择：
 *     单机裸入口 g.loc=null → `presentation.waitForStartMenu(isOnlineEntry)` → `ui/panels/servers.ts:104-109 waitForMenuStart`
 *     打开 mainMenu 面板等待点「出发」→ 关闭 → `main.ts:1462 startSoloFromMenu`（`servers.ts:111-116`：g.hasServer||profile.report →
 *     `ui/boot.ts:18-27 showHome`；否则 startFresh 建角进入红名号）。
 *   - 刷新后落点：`ui/panels/servers.ts:1152-1172 registerBootStep`：p.where==="prison" → travel.go prison；range → rangebench；
 *     其余 g.hasServer → panels.open("map")；`core/game.ts:802 enter→p.where=locId`、`:842 leave→p.where="map"`。
 *   - 主菜单 DOM：`ui-components/web/launch/main-menu-view/index.ts:100-353`（`.rn-pc-main-menu-view[data-rn-component="main-menu-view"]`、
 *     `button.rn-pc-main-menu-big[data-nav]`、disabled-action-field 原因）；`rightColumn.ts:241-252`（`.rn-pc-main-menu-run-label`、
 *     `.rn-pc-main-menu-run-btn[data-role="run"]`）；`ui/panels/servers.ts:390-420 buildMainMenuPatch`：profileReady=!accountMenu&&(sp.created||g.hasServer)，
 *     未建角 authority 带 unavailableReason「创建角色后开放」并 disabled；navItems=authority/skins/mall/codex/settings/quit；无「续档」入口。
 *   - 单机交易：`core/systems/economy/index.ts:108 economy.buy` → `core/systems/economy/shops.ts:281-329 buyFromShop`：单机非 hosted 时
 *     `hostedShopProximityBlock`(blackmarket → lennyCounterBlock !hosted=null)、`shopClerkBlock`(非城区 null)、`cityShopRefusal`(非城市商店 undefined)；
 *     `shopCatalog("blackmarket")` 恒含全部 ammo（`shops.ts:106-144`），价格=def.price（ammo 类不折扣）；`shared/dictionaries/items-weapons.json`
 *     pistol_ammo_1 price=2 / stack=60；备选交易 `core/systems/gangs/management.ts:245-256 foundGang`（扣 5500 存款）。
 *   - 存档：`core/soloSave.ts:4-89`；`main.ts:1054-1058 visibilitychange hidden/pagehide → g.save()`。
 *
 * 约束：只在隔离 incognito solo slot 内操作；不写死坐标；所有等待 pollUntil 产品状态/DOM。
 */
import { pollUntil } from "./poll.mjs";
import { readSoloState, closeAllVisiblePanels, soloBackendGm } from "./b09-dev-b09-06.mjs";
import { actGame } from "./b08-dev-b08-02.mjs";

export const AMMO_ITEM = { id: "pistol_ammo_1", price: 2, label: "手枪弹药" };

/** 隔离单机页 GM runCommand 包装（仅 setup）。 */
export async function soloGmRun(page, id) {
  const res = await soloBackendGm(page, "runCommand", [id]);
  return { ok: res?.ok === true, data: res?.data ?? null, error: res?.error ?? null, id };
}

/** 读主菜单续档首页状态（DOM 主菜单/出发按钮/导航项/续档入口扫描 + g 权威 + 存档键摘要）。 */
export function readMainMenuResume(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      if (el.hidden === true) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const panel = [...document.querySelectorAll('#ui .panel[data-panel="mainMenu"]')].find(vis) ?? null;
    const view = [...document.querySelectorAll('[data-rn-component="main-menu-view"]')].find(vis) ?? null;
    const runBtn = panel ? [...panel.querySelectorAll('.rn-pc-main-menu-run-btn, [data-role="run"]')].find(vis) ?? null : null;
    const runLabel = panel ? panel.querySelector(".rn-pc-main-menu-run-label") : null;
    const navBtns = panel ? [...panel.querySelectorAll("button.rn-pc-main-menu-big[data-nav]")] : [];
    const navItems = navBtns.map((b) => {
      const host = b.parentElement;
      const full = tx(host);
      const label = tx(b);
      const extra = full.startsWith(label) ? full.slice(label.length).trim() : full.replace(label, "").trim();
      return {
        id: b.dataset?.nav ?? null,
        label,
        disabled: b.disabled === true || b.getAttribute("aria-disabled") === "true",
        visible: vis(b),
        extraReason: extra.slice(0, 80),
      };
    });
    const resumeRe = /续档|读取存档|恢复存档|继续上次|存档恢复|读取进度|载入存档|旧存档/;
    const resumeEntries = panel ? [...panel.querySelectorAll("*")].filter((el) => {
      if (!vis(el)) return false;
      if (el.children.length > 0) return false;
      const t = tx(el);
      return t.length > 0 && t.length <= 60 && resumeRe.test(t);
    }).map((el) => tx(el).slice(0, 60)).slice(0, 8) : [];
    const fatalEl = [...document.querySelectorAll(".fatal, .rn-pc-fatal, .rn-pc-loading-status[role=alert]")].find(vis) ?? null;
    const loadEl = document.querySelector('[data-rn-component="loading-screen"]');
    const loadingVisible = Boolean(loadEl && loadEl.hidden !== true && vis(loadEl));
    const panels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel);
    const slotKeys = [];
    let saved = null;
    let storageError = null;
    try {
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k && k.startsWith("robrun.slot.")) slotKeys.push(k);
      }
      const saveKey = slotKeys.find((k) => k.endsWith(".robrun.save")) ?? null;
      if (saveKey) {
        const raw = localStorage.getItem(saveKey);
        if (raw) {
          const parsed = JSON.parse(raw);
          saved = {
            hasProfile: Boolean(parsed?.profile),
            name: parsed?.profile?.name ?? null,
            region: parsed?.profile?.region ?? null,
            serverId: parsed?.profile?.serverId ?? null,
            serverName: parsed?.server?.name ?? null,
            serverLocId: parsed?.server?.id ?? null,
          };
        }
      }
    } catch (e) {
      storageError = String(e && e.message ? e.message : e).slice(0, 120);
    }
    let p = null;
    try { p = g?.p ?? null; } catch { p = null; }
    const profile = g?.profile ?? null;
    const sp = profile?.sys?.servers ?? null;
    return {
      hasGame: Boolean(g),
      remote: Boolean(g?.remote),
      hasServer: Boolean(g?.hasServer),
      locId: g?.loc?.def?.id ?? null,
      where: p?.where ?? null,
      panels,
      loadingVisible,
      panelOpen: Boolean(panel),
      viewVisible: Boolean(view),
      runBtn: runBtn ? {
        present: true, visible: vis(runBtn), text: tx(runBtn).slice(0, 40),
        disabled: runBtn.disabled === true || runBtn.getAttribute("aria-disabled") === "true",
        ariaBusy: runBtn.getAttribute("aria-busy") || "",
      } : { present: false, visible: false, text: "", disabled: null, ariaBusy: "" },
      runDestinationText: tx(runLabel).slice(0, 80),
      navItems,
      navSummary: navItems.reduce((acc, it) => { acc[it.id ?? "?"] = it.disabled ? "disabled" : "enabled"; return acc; }, {}),
      authorityNav: navItems.find((it) => it.id === "authority") ?? null,
      resumeEntries,
      hasResumeEntry: resumeEntries.length > 0,
      profile: profile ? {
        name: profile.name ?? null, region: profile.region ?? null, serverId: profile.serverId ?? null,
        universeH: Number.isFinite(Number(profile.universeH)) ? Math.round(Number(profile.universeH) * 100) / 100 : null,
        years: Number.isFinite(Number(profile.years)) ? Number(profile.years) : null,
      } : null,
      serversCreated: sp ? sp.created === true : null,
      hasReport: Boolean(sp?.report),
      slotKeys,
      hasSlotSave: slotKeys.some((k) => k.endsWith(".robrun.save")),
      saved,
      storageError,
      fatalText: fatalEl ? tx(fatalEl).slice(0, 140) : "",
      bodyText: tx(panel).slice(0, 260),
      href: String(location.href || ""),
    };
  }).catch((e) => ({
    hasGame: false, panelOpen: false, viewVisible: false, remote: false, hasServer: false, locId: null, where: null, panels: [],
    runBtn: { present: false, visible: false, text: "", disabled: null, ariaBusy: "" }, runDestinationText: "", navItems: [], navSummary: {},
    authorityNav: null, resumeEntries: [], hasResumeEntry: false, profile: null, serversCreated: null, hasReport: false,
    slotKeys: [], hasSlotSave: false, saved: null, storageError: String(e?.message ?? e).slice(0, 120), fatalText: "", bodyText: "", href: "",
  }));
}

/** 读全量单机快照：钱包/背包/装备/枪弹/车辆/教程/待完成批次/位置/存档键（只读产品字段）。 */
export function readSoloFullSnapshot(page) {
  return page.evaluate(() => {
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
    let p = null;
    try { p = g.p ?? null; } catch { p = null; }
    const loc = g.loc ?? null;
    const pl = loc?.player ?? null;
    if (!p) return { ok: false, reason: "player-state-missing" };
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
    const bagCounts = {};
    const bagStacks = [];
    let filled = 0;
    for (const s of (p.inv?.slots ?? [])) {
      if (!s || !s.id) continue;
      const n = Number(s.n) || 0;
      filled += 1;
      bagCounts[s.id] = (bagCounts[s.id] ?? 0) + n;
      bagStacks.push({ id: s.id, n });
    }
    const ammoIds = Object.keys(bagCounts).filter((id) => /ammo/.test(id));
    const ammo = {};
    for (const id of ammoIds) ammo[id] = bagCounts[id];
    const equip = {};
    for (const slotName of ["primary", "secondary", "armor", "bag", "belt", "mask"]) {
      const s = p.equip?.[slotName] ?? null;
      equip[slotName] = s && s.id ? { id: s.id, n: Number(s.n) || 0 } : null;
    }
    const equipAmmoCount = ["primary", "secondary"].reduce((acc, key) => {
      const s = p.equip?.[key] ?? null;
      return acc + (s && s.id && /ammo/.test(s.id) ? (Number(s.n) || 0) : 0);
    }, 0);
    const vehicles = (Array.isArray(p.vehicles) ? p.vehicles : []).map((v) => ({
      uid: v?.uid ?? null, def: v?.def ?? v?.defId ?? null, rental: v?.rental === true,
    }));
    const guide = g.profile?.sys?.guide ?? null;
    const guideSummary = guide ? {
      done: Array.isArray(guide.done) ? [...guide.done] : [],
      flags: JSON.parse(JSON.stringify(guide.flags ?? {})),
      loopVersion: guide.loopVersion ?? null,
      careerKeys: Object.keys(guide.career ?? {}).length,
    } : null;
    const basesRaw = [];
    if (g.s?.sys?.base) basesRaw.push(g.s.sys.base);
    if (p.onlineHomestead?.base) basesRaw.push(p.onlineHomestead.base);
    const benches = [];
    const seenB = new Set();
    for (const base of basesRaw) {
      const list = [];
      if (Array.isArray(base?.buildings)) list.push(...base.buildings);
      if (base?.plots && typeof base.plots === "object") {
        for (const key of Object.keys(base.plots)) {
          const entry = base.plots[key];
          if (Array.isArray(entry?.buildings)) list.push(...entry.buildings);
        }
      }
      for (const b of list) {
        if (!b || !b.uid || seenB.has(b.uid)) continue;
        seenB.add(b.uid);
        for (const bk of (b.benches ?? [])) {
          if (!bk || !bk.uid) continue;
          benches.push({
            buildingUid: b.uid, uid: bk.uid, item: bk.item ?? null,
            dirty: num(bk.dirty) ?? 0, clean: num(bk.clean) ?? 0, active: bk.active === true,
          });
        }
      }
    }
    const lenny = p.lenny ? {
      cash: num(p.lenny.cash) ?? 0,
      launder: p.lenny.launder ? {
        id: p.lenny.launder.id ?? null, total: num(p.lenny.launder.total), credited: num(p.lenny.launder.credited),
        remaining: num(p.lenny.launder.remaining), progress: num(p.lenny.launder.progress),
        damaged: p.lenny.launder.damaged === true,
      } : null,
    } : { cash: 0, launder: null };
    const parkedLoot = Array.isArray(p.parkedVehicleLoot) ? p.parkedVehicleLoot.length : 0;
    const pendingBatches = {
      lennyLaunder: lenny.launder,
      benches,
      parkedLootCount: parkedLoot,
      lennyStashCash: lenny.cash,
    };
    const slotKeys = [];
    try {
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k && k.startsWith("robrun.slot.")) slotKeys.push(k);
      }
    } catch { /* ignore */ }
    const panels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel);
    const loadEl = document.querySelector('[data-rn-component="loading-screen"]');
    const loadingVisible = Boolean(loadEl && loadEl.hidden !== true && vis(loadEl));
    const taskEls = [...document.querySelectorAll('[data-rn-component="task-list"] *, .rn-pc-task-list *')].filter(vis).map((e) => tx(e)).filter((t) => t.length > 0 && t.length <= 80);
    const taskTexts = [];
    for (const t of taskEls) if (!taskTexts.includes(t)) taskTexts.push(t);
    const view = window.__view ?? null;
    return {
      ok: true,
      remote: Boolean(g.remote),
      hasServer: Boolean(g.hasServer),
      locId: loc?.def?.id ?? null,
      locName: loc?.def?.name ?? null,
      locKind: loc?.def?.kind ?? null,
      where: p.where ?? null,
      panels,
      loadingVisible,
      playerReady: Boolean(pl && Number.isFinite(Number(pl.x)) && Number.isFinite(Number(pl.z))),
      position: pl ? {
        x: num(pl.x), y: num(pl.y), z: num(pl.z), yaw: num(pl.yaw),
        viewYaw: num(view?.yaw ?? g.view?.yaw ?? g.camYaw),
        inVehicle: Boolean(pl.vehicle),
      } : null,
      identity: p.identity ?? null,
      wallet: { cash: num(p.cash) ?? 0, deposit: num(p.deposit) ?? 0, bankOpen: p.bankOpen === true },
      inv: { filled, slotCount: (p.inv?.slots ?? []).length, bagCounts, stacks: bagStacks.slice(0, 40) },
      ammo: { bagAmmo: ammo, equipAmmoCount, totalAmmo: Object.values(ammo).reduce((a, b) => a + b, 0) + equipAmmoCount },
      equip,
      vehicles: { count: vehicles.length, list: vehicles, vehicleUid: p.vehicleUid ?? null },
      guide: guideSummary,
      pendingBatches,
      taskTexts: taskTexts.slice(0, 12),
      server: { id: g.s?.id ?? null, name: g.s?.name ?? null, region: g.s?.region ?? null, clockH: num(g.clockH) },
      profile: g.profile ? { name: g.profile.name ?? null, region: g.profile.region ?? null, serverId: g.profile.serverId ?? null, years: num(g.profile.years) } : null,
      slotKeys,
      hasSlotSave: slotKeys.some((k) => k.endsWith(".robrun.save")),
      href: String(location.href || ""),
    };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
}

/** 读场景/位置/朝向（刷新前记录与刷新后对比用）。 */
export async function readPositionYaw(page) {
  const snap = await readSoloFullSnapshot(page);
  if (!snap?.ok) return { ok: false, reason: snap?.reason ?? "snapshot-unavailable" };
  return {
    ok: true,
    locId: snap.locId, locName: snap.locName, where: snap.where,
    position: snap.position, serverId: snap.server?.id ?? null, panels: snap.panels ?? [], loadingVisible: snap.loadingVisible === true,
  };
}

/** 单机内通过产品命令 travel.go 切换场景并等就绪（兼容据点目的 id "st0" 与场景 locId "settlement:st0" 差异）。 */
export function locIdMatches(actual, target) {
  if (!actual || !target) return false;
  if (actual === target) return true;
  if (actual === `settlement:${target}`) return true;
  if (`settlement:${actual}` === target) return true;
  return false;
}

/** 单机场景稳态：travel.go 落点可能早于加载遮罩出现/隐藏，连采两次 300ms 稳态再判就绪。 */
async function readSteadySoloScene(page, targetLocOrDest) {
  const first = await readSoloState(page);
  if (!first || !locIdMatches(first.locId, targetLocOrDest) || first.playerReady !== true || first.loadingVisible === true) return null;
  await page.waitForTimeout(300);
  const second = await readSoloState(page);
  return second && locIdMatches(second.locId, targetLocOrDest) && second.playerReady === true && second.loadingVisible !== true ? second : null;
}

export async function travelSoloTo(page, targetLocOrDest, { timeoutMs = 150_000, reason = "solo-travel" } = {}) {
  const raw = String(targetLocOrDest ?? "");
  const destId = raw.startsWith("settlement:") ? raw.slice("settlement:".length) : raw;
  // 刷新主菜单点「出发」后先落 map 面板，产品 preloadWorld() 可能尚未完成；先走产品预载入口再发 travel.go，避免时序竞态误报「地图未预载」。
  const preload = await page.evaluate(async (id) => {
    try {
      if (typeof window.__ensureLocationBundle === "function") {
        await window.__ensureLocationBundle(id);
        return { ok: true, via: "ensureLocationBundle" };
      }
      return { ok: true, via: "none" };
    } catch (e) {
      return { ok: false, reason: String(e?.message ?? e).slice(0, 160) };
    }
  }, destId).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 160) }));
  if (!preload.ok) return { ok: false, stage: "preload", reason: `ensureLocationBundle-failed:${preload.reason ?? "unknown"}`, preload, state: await readSoloState(page) };
  const res = await page.evaluate((id) => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    if (!g || typeof g.act !== "function") return { ok: false, reason: "no-game-act" };
    let ret = null;
    try { ret = g.act("travel.go", { id }); } catch (e) { return { ok: false, reason: String(e?.message ?? e).slice(0, 160) }; }
    return { ok: ret == null, ret: ret == null ? null : String(ret).slice(0, 160) };
  }, destId).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 160) }));
  if (!res.ok) return { ok: false, stage: "command", reason: `travel.go-rejected:${res.reason ?? res.ret ?? "unknown"}`, preload, command: res, state: await readSoloState(page) };
  const hit = await pollUntil(() => readSteadySoloScene(page, targetLocOrDest), (s) => Boolean(s), {
    timeoutMs, pollMs: 200, label: `${reason}:${raw || "?"}`, log: false,
  });
  const state = hit.value ?? await readSoloState(page);
  return { ok: Boolean(hit.ok), stage: hit.ok ? "done" : "wait", preload, command: res, state, reason: hit.ok ? null : `scene-not-ready:${raw}(loc=${state?.locId ?? "无"} loading=${state?.loadingVisible ?? "无"})` };
}

/** 整页刷新（等价 F5）并等待单机主菜单（续档首页）可见；返回主菜单快照。 */
export async function reloadSoloWaitMainMenu(page, { timeoutMs = 60_000 } = {}) {
  const out = { ok: false, stage: "reload", reason: null, reloadError: null, menu: null, ms: null };
  const t0 = Date.now();
  try {
    await page.reload({ waitUntil: "domcontentloaded", timeout: 30_000 });
  } catch (e) {
    out.reloadError = String(e?.message ?? e).slice(0, 160);
    out.reason = `reload-failed:${out.reloadError}`;
    return out;
  }
  const hit = await pollUntil(() => readMainMenuResume(page), (s) => Boolean(s?.panelOpen && s?.viewVisible), { timeoutMs, pollMs: 300, label: "solo-reload-main-menu", log: false });
  const menu = hit.value ?? await readMainMenuResume(page);
  out.menu = menu;
  out.ms = Date.now() - t0;
  out.ok = hit.ok === true;
  out.stage = hit.ok ? "done" : "menu";
  out.reason = hit.ok ? null : `main-menu-not-ready(panel=${menu?.panelOpen ?? false} view=${menu?.viewVisible ?? false} panels=${(menu?.panels ?? []).join("/") || "无"} fatal=${menu?.fatalText || "无"})`;
  return out;
}

/** 真实点击主菜单「出发」并续档回到目标场景（落屏可能为先 map 面板，再走产品 travel.go 回场景）。 */
export async function clickRunResumeSolo(page, { targetLocId = null, timeoutMs = 55_000, reason = "ROW-318-resume" } = {}) {
  const out = { ok: false, stage: "click", reason: null, runClick: null, afterRun: null, travel: null, state: null, resumedViaMap: false };
  let err = null;
  try {
    const btn = page.locator('#ui .panel[data-panel="mainMenu"] .rn-pc-main-menu-run-btn, #ui .panel[data-panel="mainMenu"] [data-role="run"]').first();
    await btn.waitFor({ state: "visible", timeout: 6_000 });
    await btn.click({ timeout: 5_000 });
  } catch (e) {
    err = String(e?.message ?? e).slice(0, 160);
  }
  out.runClick = { ok: !err, reason: err };
  if (err) { out.reason = `main-menu-run-click-failed:${err}`; return out; }
  const afterHit = await pollUntil(() => readSoloState(page), (s) => Boolean(s?.hasGame && (s?.locId || (s?.panels ?? []).length > 0)), { timeoutMs: Math.min(35_000, timeoutMs), pollMs: 260, label: "solo-after-run-screen", log: false });
  const afterState = afterHit.value ?? await readSoloState(page);
  out.afterRun = { ok: afterHit.ok === true, locId: afterState?.locId ?? null, panelIds: afterState?.panels ?? [], loadingVisible: afterState?.loadingVisible === true, where: null };
  if (!afterHit.ok) { out.stage = "after-run"; out.reason = `after-run-no-screen(panels=${(afterState?.panels ?? []).join("/") || "无"} loc=${afterState?.locId ?? "无"})`; return out; }
  out.resumedViaMap = Boolean(!afterState?.locId && (afterState?.panels ?? []).includes("map"));
  let travel = { ok: true, already: true, reason: null };
  let cur = await readSoloState(page);
  if (targetLocId && !locIdMatches(cur?.locId, targetLocId)) {
    travel = await travelSoloTo(page, targetLocId, { reason: `${reason}:travel`, timeoutMs: 150_000 });
  }
  out.travel = { ok: travel?.ok === true, already: travel?.already === true, reason: travel?.reason ?? null };
  if (targetLocId && !out.travel.ok) { out.stage = "travel"; out.reason = `travel-target-failed:${out.travel.reason ?? "unknown"}`; out.state = await readSoloState(page); return out; }
  if (targetLocId) {
    const ready = await pollUntil(() => readSteadySoloScene(page, targetLocId), (s) => Boolean(s), { timeoutMs: 150_000, pollMs: 220, label: "solo-resume-scene-ready", log: false });
    cur = ready.value ?? await readSoloState(page);
    if (!ready.ok) { out.stage = "scene"; out.reason = `resume-scene-not-ready(loc=${cur?.locId ?? "无"} loading=${cur?.loadingVisible ?? "无"})`; out.state = cur; return out; }
  }
  out.state = await readSoloFullSnapshot(page);
  out.ok = Boolean(targetLocId ? out.state?.ok && locIdMatches(out.state.locId, targetLocId) : out.state?.ok);
  out.stage = out.ok ? "done" : "scene";
  out.reason = out.ok ? null : `resume-not-in-target(loc=${out.state?.locId ?? "无"} target=${targetLocId ?? "无"})`;
  return out;
}

/** 产品命令交易（0509「一轮交易」/0514「购买」）：economy.buy 黑市手枪弹药（价格=items-weapons.json pistol_ammo_1.price=2）；失败备选 foundGang。 */
export async function buyAmmoTransaction(page, { qty = 1, testInfo = null, why = "tx" } = {}) {
  const out = { ok: false, via: null, phases: [], error: null };
  const rec = (phase, ok, detail = null) => { out.phases.push({ name: phase, ok: Boolean(ok), detail }); };
  const before = await readSoloFullSnapshot(page);
  if (!before?.ok) { out.error = "snapshot-before-unavailable"; return out; }
  const cash0 = before.wallet.cash;
  const ammo0 = before.ammo.totalAmmo;
  const buy = await actGame(page, "economy.buy", { shop: "blackmarket", entry: { kind: "item", id: AMMO_ITEM.id, price: AMMO_ITEM.price }, qty });
  rec(`economy.buy ${AMMO_ITEM.label} x${qty}（黑市，价格 ${AMMO_ITEM.price}）`, buy.ok, { ret: buy.ret, error: buy.error, cashBefore: cash0, ammoBefore: ammo0 });
  if (buy.ok) {
    const hit = await pollUntil(() => readSoloFullSnapshot(page), (s) => Boolean(s?.ok && s.wallet.cash <= cash0 - AMMO_ITEM.price * qty && s.ammo.totalAmmo >= ammo0 + qty), { timeoutMs: 4_500, pollMs: 160, label: `${why}-buy-ammo`, log: false });
    const after = hit.value ?? await readSoloFullSnapshot(page);
    out.ok = hit.ok === true;
    out.via = "economy.buy(blackmarket ammo)";
    out.after = after ? { cash: after.wallet.cash, deposit: after.wallet.deposit, ammo: after.ammo.totalAmmo } : null;
    rec("购买生效（现金减少 + 枪弹增加）", hit.ok === true, { ret: buy.ret, cashAfter: out.after?.cash ?? null, ammoAfter: out.after?.ammo ?? null });
    if (out.ok) return out;
    out.error = `buy-not-applied(ret=${buy.ret ?? "无"})`;
  } else {
    out.error = `economy-buy-rejected:${buy.ret ?? buy.error ?? "unknown"}`;
  }
  // 备选交易：产品命令 gangs.foundGang（扣存款 5500，需 bankOpen）
  const dep = await soloGmRun(page, "deposit");
  rec("GM deposit（备选交易门槛，仅 setup）", dep.ok, { ok: dep.ok, error: dep.error });
  const mid = await readSoloFullSnapshot(page);
  const dep0 = mid?.wallet?.deposit ?? 0;
  const found = await actGame(page, "gangs.foundGang", { name: "测试帮派", tag: "TST" });
  rec("备选交易 gangs.foundGang", found.ok, { ret: found.ret, error: found.error });
  if (found.ok) {
    const hit2 = await pollUntil(() => readSoloFullSnapshot(page), (s) => Boolean(s?.ok && s.wallet.deposit <= dep0 - 5500), { timeoutMs: 4_500, pollMs: 160, label: `${why}-found-fallback`, log: false });
    if (hit2.ok) {
      out.ok = true;
      out.via = "gangs.foundGang(fallback)";
      out.after = hit2.value ? { cash: hit2.value.wallet.cash, deposit: hit2.value.wallet.deposit, ammo: hit2.value.ammo.totalAmmo } : null;
      out.error = null;
      rec("备选交易生效（存款减少 5500）", true, { depositBefore: dep0, depositAfter: out.after?.deposit ?? null });
      return out;
    }
  }
  out.via = "none";
  out.error = out.error || `fallback-found-rejected:${found.ret ?? found.error ?? "unknown"}`;
  return out;
}

/** 对比刷新前后快照（逐项 before/after/delta/same；生成 noDoubleBookkeeping 判定）。 */
export function diffSoloSnapshots(before, after) {
  if (!before?.ok || !after?.ok) return { ok: false, reason: "missing-snapshot" };
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  const keysUnion = new Set([...Object.keys(before.inv?.bagCounts ?? {}), ...Object.keys(after.inv?.bagCounts ?? {})]);
  const bagDiff = [];
  for (const id of keysUnion) {
    const b = Number(before.inv?.bagCounts?.[id] ?? 0);
    const a = Number(after.inv?.bagCounts?.[id] ?? 0);
    if (b !== a) bagDiff.push({ id, before: b, after: a, delta: a - b });
  }
  const vehUidsBefore = JSON.stringify((before.vehicles?.list ?? []).map((v) => v.uid).sort());
  const vehUidsAfter = JSON.stringify((after.vehicles?.list ?? []).map((v) => v.uid).sort());
  const guideSame = JSON.stringify(before.guide?.done ?? []) === JSON.stringify(after.guide?.done ?? [])
    && JSON.stringify(before.guide?.flags ?? {}) === JSON.stringify(after.guide?.flags ?? {});
  const benchBefore = JSON.stringify(before.pendingBatches?.benches ?? []);
  const benchAfter = JSON.stringify(after.pendingBatches?.benches ?? []);
  const lennyBefore = JSON.stringify(before.pendingBatches?.lennyLaunder ?? null);
  const lennyAfter = JSON.stringify(after.pendingBatches?.lennyLaunder ?? null);
  const fields = {
    cash: { before: n(before.wallet?.cash), after: n(after.wallet?.cash) },
    deposit: { before: n(before.wallet?.deposit), after: n(after.wallet?.deposit) },
    bankOpen: { before: before.wallet?.bankOpen === true, after: after.wallet?.bankOpen === true },
    bagTotal: { before: (before.inv?.stacks ?? []).reduce((a, s) => a + (Number(s.n) || 0), 0), after: (after.inv?.stacks ?? []).reduce((a, s) => a + (Number(s.n) || 0), 0) },
    ammoTotal: { before: n(before.ammo?.totalAmmo), after: n(after.ammo?.totalAmmo) },
    vehiclesCount: { before: n(before.vehicles?.count), after: n(after.vehicles?.count) },
    vehicleUids: { before: vehUidsBefore, after: vehUidsAfter },
    guide: { before: { done: before.guide?.done ?? [], flags: before.guide?.flags ?? {} }, after: { done: after.guide?.done ?? [], flags: after.guide?.flags ?? {} } },
    benches: { before: before.pendingBatches?.benches ?? [], after: after.pendingBatches?.benches ?? [] },
    lennyLaunder: { before: before.pendingBatches?.lennyLaunder ?? null, after: after.pendingBatches?.lennyLaunder ?? null },
  };
  const diff = {};
  for (const key of ["cash", "deposit", "bagTotal", "ammoTotal", "vehiclesCount"]) {
    const v = fields[key];
    diff[key] = { before: v.before, after: v.after, delta: v.before !== null && v.after !== null ? v.after - v.before : null, same: v.before === v.after };
  }
  for (const key of ["bankOpen", "vehicleUids", "guide", "benches", "lennyLaunder"]) {
    const v = fields[key];
    diff[key] = { before: v.before, after: v.after, same: JSON.stringify(v.before) === JSON.stringify(v.after) };
  }
  const bagSame = bagDiff.length === 0;
  const same = {
    cash: diff.cash.same, deposit: diff.deposit.same, bankOpen: diff.bankOpen.same,
    bag: bagSame, ammo: diff.ammoTotal.same, vehicles: diff.vehiclesCount.same && diff.vehicleUids.same,
    guide: diff.guide.same, bench: benchBefore === benchAfter, lennyLaunder: lennyBefore === lennyAfter,
    sameServer: (before.server?.id ?? null) === (after.server?.id ?? null),
    sameProfile: (before.profile?.name ?? null) === (after.profile?.name ?? null),
  };
  const noDoubleBookkeeping = same.cash && same.deposit && same.bag && same.ammo && same.vehicles && same.guide && same.bench && same.lennyLaunder;
  return {
    ok: true,
    bagDiff,
    fields,
    diff,
    same,
    noDoubleBookkeeping,
    delta: {
      cash: diff.cash.delta, deposit: diff.deposit.delta, bagTotal: diff.bagTotal.delta,
      ammoTotal: diff.ammoTotal.delta, vehiclesCount: diff.vehiclesCount.delta,
    },
    loc: { before: before.locId ?? null, after: after.locId ?? null, same: (before.locId ?? null) === (after.locId ?? null) },
  };
}

/** 关闭所有面板（吞错；失败不影响调用方判断）。 */
export async function closePanelsQuiet(page) {
  return closeAllVisiblePanels(page).catch(() => ({ ok: false }));
}

export default {
  AMMO_ITEM,
  soloGmRun,
  readMainMenuResume,
  readSoloFullSnapshot,
  readPositionYaw,
  reloadSoloWaitMainMenu,
  locIdMatches,
  travelSoloTo,
  clickRunResumeSolo,
  buyAmmoTransaction,
  diffSoloSnapshots,
  closePanelsQuiet,
};
