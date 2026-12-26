/**
 * Read-only observation helpers for the RN-1127-0130—0136 security batch.
 * All state is read from the product runtime (city run payload, live interactors,
 * loc.chars) or the visible DOM; these helpers never mutate game state.
 */
import { readMenuModel, readMenuPrompt, wheelToIndex } from "./multi-option.mjs";
import { faceWithPrompt, readInReach } from "./stand.mjs";
import { act } from "./guard.mjs";
import { pressE, waitLiveInter } from "./container.mjs";
import { readLootState, visibleCount } from "./loot-state.mjs";

export const OBSERVE_WINDOW_MS = 12_000;
export const OBSERVE_MAX_GAP_MS = 600;

const readAlarmSnapshotInPage = () => {
  const g = window.__game;
  const loc = g?.loc;
  const run = g?.s?.sys?.city?.run ?? g?.seat?.sys?.cityRun ?? null;
  const p = loc?.player;
  const isVisible = (el) => Boolean(el && !el.hidden && el.getClientRects().length > 0);
  const tx = (e) => String(e?.textContent ?? "").replace(/\s+/g, " ").trim();
  const alarmEl = [...document.querySelectorAll('[data-rn-component="alert-banner-stack"] .rn-pc-alert-alarm')]
    .find((el) => !el.classList.contains("rn-pc-alert-cam-heat") && isVisible(el)) ?? null;
  const chip = (id) => {
    const el = document.querySelector(`[data-rn-component="task-list"] .rn-pc-task-status-chip[data-chip="${id}"]`);
    if (!el || !isVisible(el)) return null;
    return {
      label: tx(el.querySelector(".rn-pc-task-status-label")),
      value: tx(el.querySelector(".rn-pc-task-status-val")),
      note: tx(el.querySelector(".rn-pc-task-status-sub")),
    };
  };
  const alarmLabelEl = alarmEl?.querySelector(".rn-pc-alert-alarm-label");
  const alarmTimeEl = alarmEl?.querySelector(".rn-pc-alert-alarm-time");
  const alarmFillEl = alarmEl?.querySelector(".rn-pc-alert-alarm-fill");
  const alarmEls = [...document.querySelectorAll('[data-rn-component="alert-banner-stack"] .rn-pc-alert-alarm')]
    .filter((el) => !el.classList.contains("rn-pc-alert-cam-heat") && isVisible(el));
  const camHeatEls = [...document.querySelectorAll('[data-rn-component="alert-banner-stack"] .rn-pc-alert-alarm.rn-pc-alert-cam-heat')]
    .filter((el) => isVisible(el));
  return {
    at: Date.now(),
    mono: performance.now(),
    connected: g?.hasServer === true,
    locId: loc?.def?.id ?? null,
    identity: g?.p?.identity ?? null,
    masked: Boolean(p?.masked),
    pos: p ? { x: +Number(p.x).toFixed(2), y: +Number(p.y).toFixed(2), z: +Number(p.z).toFixed(2) } : null,
    run: run ? {
      wanted: Number(run.wanted ?? 0),
      level: Number(run.level ?? 0),
      points: Number(run.points ?? 0),
      alarmPending: Number(run.alarmPending ?? 0),
      alarmPendingBypassPanel: run.alarmPendingBypassPanel === true,
      cameraHeat: Number(run.cameraHeat ?? 0),
      timerLeft: Number(run.timerLeft ?? 0),
      identity: run.identity ?? null,
    } : null,
    sources: Array.isArray(run?.alarmSources) ? run.alarmSources.map((entry) => ({
      id: entry.alarmId ?? null,
      until: Number.isFinite(Number(entry.until)) ? Number(entry.until) : null,
      phase: entry.phase ?? null,
      kind: entry.source?.kind ?? null,
      sourceId: entry.source?.id ?? null,
      bypass: entry.bypassPanel === true,
      source: entry.source ? {
        kind: entry.source.kind ?? null,
        id: entry.source.id ?? null,
        label: entry.source.label ?? null,
        zone: entry.source.zone ?? null,
      } : null,
    })) : [],
    alarm: alarmEl ? {
      visible: true,
      label: tx(alarmLabelEl),
      timeText: tx(alarmTimeEl),
      fillWidth: alarmFillEl?.style?.width ?? null,
    } : { visible: false, label: null, timeText: null, fillWidth: null },
    hudCounts: { alarmBars: alarmEls.length, camHeatBars: camHeatEls.length },
    chips: { wanted: chip("city_wanted"), notoriety: chip("city_notoriety") },
    bag: {
      cash: Number(g?.p?.cash ?? 0),
      slots: (g?.p?.inv?.slots ?? []).map((s) => (s ? { id: s.id, n: Number(s.n) || 0 } : null)),
    },
  };
};

/** Read the authoritative run payload plus HUD alarm/wanted/notoriety state. */
export async function readAlarmSnapshot(page) {
  return page.evaluate(readAlarmSnapshotInPage).catch(() => null);
}

/**
 * Install a 100ms page-side sampler before any scene/TP/input actions.
 * Records time-aligned alarm sources, HUD, wanted, camera heat/state and police state
 * with a single page performance.now() time base (never mixed with Node timers).
 */
export async function installAlarmObserver(page) {
  return page.evaluate(() => {
    const store = window.__rnAlarmObs = { samples: [], timer: null };
    const tx = (e) => String(e?.textContent ?? "").replace(/\s+/g, " ").trim();
    const visible = (el) => Boolean(el && el.getClientRects().length > 0 && (typeof el.checkVisibility !== "function" || el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })));
    const read = () => {
      const g = window.__game;
      const l = g?.loc;
      const run = g?.s?.sys?.city?.run ?? g?.seat?.sys?.cityRun ?? null;
      const al = [...document.querySelectorAll('[data-rn-component="alert-banner-stack"] .rn-pc-alert-alarm')]
        .find((el) => !el.classList.contains("rn-pc-alert-cam-heat") && visible(el)) ?? null;
      const camEl = [...document.querySelectorAll('[data-rn-component="alert-banner-stack"] .rn-pc-alert-alarm.rn-pc-alert-cam-heat')]
        .find((el) => visible(el)) ?? null;
      const player = l?.player ?? null;
      const sources = Array.isArray(run?.alarmSources) ? run.alarmSources.map((entry) => ({
        id: entry.alarmId ?? null,
        alarmId: entry.alarmId ?? null,
        until: Number.isFinite(Number(entry.until)) ? Number(entry.until) : null,
        phase: entry.phase ?? null,
        kind: entry.source?.kind ?? null,
        sourceId: entry.source?.id ?? null,
        sourceLabel: entry.source?.label ?? null,
        zone: entry.source?.zone ?? null,
        source: entry.source ? {
          kind: entry.source.kind ?? null,
          id: entry.source.id ?? null,
          label: entry.source.label ?? null,
          zone: entry.source.zone ?? null,
        } : null,
        bypass: entry.bypassPanel === true,
      })) : [];
      const cameras = [];
      const panels = [];
      const defs = Array.isArray(l?.def?.inter) ? l.def.inter : [];
      const livePanels = [];
      for (const def of defs) {
        if (!def || (def.kind !== "city_alarm" && def.kind !== "city_camera")) continue;
        const live = l?.getInter?.(def.id) ?? (Array.isArray(l?.inter) ? l.inter.find((it) => it?.id === def.id) : null);
        const data = live?.data ?? def.data ?? {};
        if (def.kind === "city_alarm") {
          const alarmId = data.alarmId ?? live?.zone ?? def.zone ?? null;
          const panel = {
            id: String(def.id),
            alarmId,
            alarm: typeof data.alarm === "boolean" ? data.alarm : null,
            repair: Number.isFinite(Number(data.repair)) ? Number(data.repair) : 0,
            zone: live?.zone ?? def.zone ?? null,
          };
          panels.push(panel);
          livePanels.push(panel);
        }
      }
      for (const def of defs) {
        if (!def || def.kind !== "city_camera") continue;
        const live = l?.getInter?.(def.id) ?? (Array.isArray(l?.inter) ? l.inter.find((it) => it?.id === def.id) : null);
        if (!live && !def.data) continue;
        const data = live?.data ?? def.data ?? {};
        const alarmId = data.alarmId ?? live?.zone ?? def.zone ?? null;
        const panelAlarm = livePanels.some((panel) => panel.alarmId === alarmId) ? livePanels.find((panel) => panel.alarmId === alarmId)?.alarm : null;
        const destroyed = data.destroyed === true;
        const hacked = !destroyed && panelAlarm === true;
        const yaw = Number(data.yaw ?? def.yaw);
        const pitch = Number(data.pitch ?? def.pitch);
        cameras.push({
          id: String(def.id),
          x: Number(def.x),
          y: Number.isFinite(Number(data.y)) ? Number(data.y) : (Number.isFinite(Number(def.yOffset)) ? Number(def.yOffset) : 3.5),
          z: Number(def.z),
          yaw: Number.isFinite(yaw) ? yaw : 0,
          pitch: Number.isFinite(pitch) ? pitch : 15 * Math.PI / 180,
          zone: live?.zone ?? def.zone ?? null,
          alarmId,
          panelAlarm,
          destroyed,
          hacked,
          status: destroyed ? "broken" : hacked ? "hacked" : "working",
          working: !destroyed && !hacked,
          heat: Number(data.heat ?? 0),
          detected: data.detected === true,
          alerting: data.alerting === true,
        });
      }
      const officers = [];
      const chars = Array.isArray(l?.chars) ? l.chars : (Array.isArray(l?.npcs) ? l.npcs : []);
      for (const ch of chars) {
        if (!ch) continue;
        if (ch.faction !== "police" && ch.kind !== "police" && !/police|cop|patrol/i.test(String(ch.role ?? ch.botId ?? ""))) continue;
        const ai = ch.ai ?? null;
        const tree = ai?.tree ?? null;
        const bb = tree?.bb ?? null;
        const action = ch.action ?? null;
        const shoutedSet = ai?.shouted;
        const shoutAtMap = ai?.shoutAt;
        const shouted = shoutedSet instanceof Set ? [...shoutedSet] : (Array.isArray(shoutedSet) ? shoutedSet.slice() : []);
        const shoutAt = shoutAtMap instanceof Map ? Object.fromEntries([...shoutAtMap.entries()].map((pair) => [String(pair[0]), pair[1]])) : {};
        officers.push({
          id: ch.id ?? ch.botId ?? null,
          botId: ch.botId ?? null,
          alive: ch.alive !== false,
          cuffed: ch.cuffed === true,
          vehicle: Boolean(ch.vehicle),
          x: Number.isFinite(Number(ch.x)) ? +Number(ch.x).toFixed(2) : null,
          y: Number.isFinite(Number(ch.y)) ? +Number(ch.y).toFixed(2) : null,
          z: Number.isFinite(Number(ch.z)) ? +Number(ch.z).toFixed(2) : null,
          yaw: Number.isFinite(Number(ch.yaw)) ? +Number(ch.yaw).toFixed(3) : null,
          aiState: ch.aiState ?? ch.state ?? null,
          treeState: tree?.state ?? null,
          decision: bb?.decision ?? null,
          bbTargetId: bb?.target?.id ?? null,
          bbSuspectId: bb?.suspect?.id ?? null,
          bbPanelId: bb?.panel?.id ?? null,
          bbHiderId: bb?.hider?.id ?? null,
          suspectId: ai?.suspect?.id ?? null,
          alertedUntil: Number.isFinite(Number(ai?.alertedUntil)) ? Number(ai.alertedUntil) : null,
          wantedId: ai?.wanted?.id ?? null,
          shouted,
          shoutAt,
          aimed: ch.intent?.aimed === true,
          action: action ? {
            kind: action.kind ?? null,
            method: action.method ?? null,
            label: action.label ?? null,
            dur: Number.isFinite(Number(action.dur)) ? Number(action.dur) : null,
            t: Number.isFinite(Number(action.t)) ? Number(action.t) : null,
            targetId: action.targetId ?? null,
            itId: action.it?.id ?? null,
          } : null,
        });
      }
      store.samples.push({
        at: Date.now(),
        mono: performance.now(),
        connected: g?.hasServer === true,
        locId: l?.def?.id ?? null,
        identity: g?.p?.identity ?? null,
        pos: player ? { x: +Number(player.x).toFixed(2), y: +Number(player.y).toFixed(2), z: +Number(player.z).toFixed(2) } : null,
        sources,
        wanted: run ? Number(run.wanted ?? 0) : null,
        points: run ? Number(run.points ?? 0) : null,
        level: run ? Number(run.level ?? 0) : null,
        alarmPending: run ? Number(run.alarmPending ?? 0) : 0,
        bypass: run?.alarmPendingBypassPanel === true,
        cameraHeat: run ? Number(run.cameraHeat ?? 0) : 0,
        alarmVisible: Boolean(al),
        alarmLabel: al ? tx(al.querySelector(".rn-pc-alert-alarm-label")) : null,
        alarmTime: al ? tx(al.querySelector(".rn-pc-alert-alarm-time")) : null,
        alarmWidth: al?.querySelector(".rn-pc-alert-alarm-fill")?.style?.width ?? null,
        alarmBars: [...document.querySelectorAll('[data-rn-component="alert-banner-stack"] .rn-pc-alert-alarm')]
          .filter((el) => !el.classList.contains("rn-pc-alert-cam-heat") && visible(el)).length,
        camHeatBars: [...document.querySelectorAll('[data-rn-component="alert-banner-stack"] .rn-pc-alert-alarm.rn-pc-alert-cam-heat')]
          .filter((el) => visible(el)).length,
        camVisible: Boolean(camEl),
        camLabel: camEl ? tx(camEl.querySelector(".rn-pc-alert-alarm-label")) : null,
        cameras,
        panels,
        officers,
      });
      if (store.samples.length > 1_200) store.samples.splice(0, store.samples.length - 1_200);
    };
    read();
    store.timer = setInterval(read, 100);
    return true;
  }).catch(() => false);
}

/** Read (and optionally stop) page-side alarm/security samples. */
export async function readAlarmObserver(page, { stop = false } = {}) {
  return page.evaluate((stopIt) => {
    const s = window.__rnAlarmObs;
    if (!s) return [];
    if (stopIt && s.timer) { clearInterval(s.timer); s.timer = null; }
    return s.samples.slice();
  }, stop).catch(() => []);
}

/** Read the current page performance.now() so observer window bounds share the page clock. */
export async function readPageMono(page) {
  return page.evaluate(() => performance.now()).catch(() => null);
}

/** Stop observer timer and remove its window store. */
export async function stopAlarmObserver(page) {
  return page.evaluate(() => {
    const s = window.__rnAlarmObs;
    if (s?.timer) clearInterval(s.timer);
    delete window.__rnAlarmObs;
    return true;
  }).catch(() => false);
}

export function observerGap(samples, startMono, endMono, maxGapMs = OBSERVE_MAX_GAP_MS) {
  const inWindow = (samples ?? []).filter((sample) => Number.isFinite(sample?.mono) && sample.mono >= startMono && sample.mono <= endMono);
  let previous = startMono;
  let maxGap = 0;
  for (const sample of inWindow) {
    maxGap = Math.max(maxGap, sample.mono - previous);
    previous = sample.mono;
  }
  maxGap = Math.max(maxGap, endMono - previous);
  return { complete: inWindow.length > 0 && maxGap <= maxGapMs, count: inWindow.length, maxGapMs: Math.round(maxGap), samples: inWindow };
}

/** Run a complete page-clocked observation window; returns raw samples plus gap analysis. */
export async function observeWindow(page, { ms = OBSERVE_WINDOW_MS, maxGapMs = OBSERVE_MAX_GAP_MS, pollMs = 100 } = {}) {
  const startMono = await readPageMono(page);
  if (!Number.isFinite(startMono)) return { ok: false, reason: "page-clock-unavailable", startMono: null, endMono: null, samples: [], count: 0, complete: false, maxGapMs: null };
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) await page.waitForTimeout(Math.min(pollMs, Math.max(20, deadline - Date.now())));
  const endMono = await readPageMono(page);
  const samples = await readAlarmObserver(page);
  const gap = observerGap(samples, startMono, endMono ?? startMono, maxGapMs);
  return { ok: true, reason: null, startMono, endMono, samples: gap.samples, allSamples: samples, count: gap.count, complete: gap.complete, maxGapMs: gap.maxGapMs, windowMs: endMono !== null ? Math.round(endMono - startMono) : null };
}

export function pendingOf(run) {
  return Number(run?.alarmPending ?? 0) > 0;
}

/** Resolve a zone id to its building root (parent chain; compatible with buildingId/prefix fallbacks). */
export function zoneRootOf(zoneGraph, id) {
  const key = String(id ?? "");
  if (!key) return null;
  const list = Array.isArray(zoneGraph) ? zoneGraph : [];
  const byId = new Map(list.map((zone) => [String(zone?.id ?? ""), zone]));
  let current = byId.get(key) ?? null;
  if (!current) return key;
  const seen = new Set();
  while (current && !seen.has(String(current.id))) {
    seen.add(String(current.id));
    if (!current.parent) break;
    const parent = byId.get(String(current.parent));
    if (!parent) break;
    current = parent;
  }
  return String(current?.id ?? key) || null;
}

export function readZoneGraph(page) {
  return page.evaluate(() => {
    const zones = window.__game?.loc?.def?.zones;
    return Array.isArray(zones) ? zones.map((zone) => ({
      id: zone.id ?? null,
      kind: zone.kind ?? null,
      parent: zone.parent ?? null,
      buildingId: zone.buildingId ?? null,
      name: zone.name ?? null,
      x0: Number(zone.x0),
      z0: Number(zone.z0),
      x1: Number(zone.x1),
      z1: Number(zone.z1),
      yaw: Number.isFinite(Number(zone.yaw)) ? Number(zone.yaw) : 0,
    })) : [];
  }).catch(() => []);
}

export function inTurnedZone(zone, x, z, margin = 0) {
  if (!zone || !Number.isFinite(x) || !Number.isFinite(z)) return false;
  const yaw = Number(zone.yaw ?? 0);
  const cx = (Number(zone.x0) + Number(zone.x1)) / 2;
  const cz = (Number(zone.z0) + Number(zone.z1)) / 2;
  const hx = (Number(zone.x1) - Number(zone.x0)) / 2 + margin;
  const hz = (Number(zone.z1) - Number(zone.z0)) / 2 + margin;
  const dx = x - cx;
  const dz = z - cz;
  if (!yaw) return Math.abs(dx) <= hx && Math.abs(dz) <= hz;
  const sin = Math.sin(yaw);
  const cos = Math.cos(yaw);
  return Math.abs(dx * cos - dz * sin) <= hx && Math.abs(dx * sin + dz * cos) <= hz;
}

/**
 * Group matching by explicit alarm/group ids, source ids and (when a zone graph is
 * supplied) building roots. Without a zone graph, preserve exact ID matching.
 */
export function sourcesForGroup(sources, alarmIds = null, zoneGraph = null) {
  const raw = alarmIds == null ? [] : (Array.isArray(alarmIds) || alarmIds instanceof Set ? [...alarmIds] : [alarmIds]);
  const ids = raw.length ? new Set(raw.map((v) => String(v)).filter(Boolean)) : null;
  if (!ids) return (sources ?? []).slice();
  const graph = Array.isArray(zoneGraph) ? zoneGraph : null;
  const rootIds = graph ? new Set([...ids].map((id) => zoneRootOf(graph, id)).filter(Boolean)) : null;
  return (sources ?? []).filter((entry) => {
    const candidates = [entry.id, entry.alarmId, entry.sourceId, entry.zone, entry.source?.zone].filter((v) => v != null).map(String);
    if (candidates.some((v) => ids.has(v))) return true;
    if (!graph || !rootIds) return false;
    return candidates.some((v) => rootIds.has(zoneRootOf(graph, v)));
  });
}

export function phasesOf(sources, alarmIds = null, zoneGraph = null) {
  const scoped = sourcesForGroup(sources, alarmIds, zoneGraph);
  return {
    pending: scoped.filter((entry) => entry.phase === "pending").length,
    ringing: scoped.filter((entry) => entry.phase === "ringing").length,
    total: scoped.length,
    sources: scoped,
  };
}

/** Compute the same pinhole-cone geometry used by cameraSees (without mutating product state). */
export function cameraGeometry(camera, point, { indoor = false } = {}) {
  if (!camera || !point) return { ok: false, reason: "camera-or-point-missing" };
  const rangeM = indoor ? 28 : 8;
  const coneCos = indoor ? 0.258819 : 0.642788;
  const dx = Number(point.x) - Number(camera.x);
  const dy = Number(point.y) - Number(camera.y);
  const dz = Number(point.z) - Number(camera.z);
  const dist = Math.hypot(dx, dy, dz);
  const yaw = Number(camera.yaw ?? 0);
  const pitch = Number(camera.pitch ?? (15 * Math.PI / 180));
  const cosP = Math.cos(pitch);
  const sinP = Math.sin(pitch);
  const dot = dist > 0 ? (dx * Math.sin(yaw) * cosP + dz * Math.cos(yaw) * cosP - dy * sinP) / dist : 0;
  return {
    ok: Number.isFinite(dist) && dist > 0,
    rangeM, coneCos, indoor,
    dist: +dist.toFixed(3),
    dot: +dot.toFixed(4),
    inRange: dist > 0 && dist < rangeM,
    inCone: dist > 0 && dist < rangeM && dot > coneCos,
    yaw, pitch,
  };
}

/** Summarize an observer sample timeline per officer id (motion, decisions, targets, actions, shouts). */
export function summarizeOfficerTimeline(samples, officerId = null) {
  const byId = new Map();
  for (const sample of samples ?? []) {
    for (const officer of sample?.officers ?? []) {
      const id = String(officer?.id ?? officer?.botId ?? "");
      if (!id || (officerId != null && id !== String(officerId))) continue;
      if (!byId.has(id)) byId.set(id, { id, samples: [], firstMono: sample.mono, lastMono: sample.mono });
      byId.get(id).samples.push({
        mono: sample.mono,
        at: sample.at,
        x: officer.x, y: officer.y, z: officer.z, yaw: officer.yaw,
        decision: officer.decision,
        treeState: officer.treeState,
        aiState: officer.aiState,
        bbTargetId: officer.bbTargetId,
        bbSuspectId: officer.bbSuspectId,
        bbPanelId: officer.bbPanelId,
        suspectId: officer.suspectId,
        alertedUntil: officer.alertedUntil,
        wantedId: officer.wantedId,
        shouted: officer.shouted ?? [],
        shoutAt: officer.shoutAt ?? {},
        action: officer.action ?? null,
        vehicle: officer.vehicle === true,
      });
      byId.get(id).lastMono = sample.mono;
    }
  }
  return [...byId.values()].map((entry) => {
    let moved = 0;
    for (let i = 1; i < entry.samples.length; i += 1) {
      const a = entry.samples[i - 1];
      const b = entry.samples[i];
      moved += Math.hypot(Number(b.x) - Number(a.x), Number(b.z) - Number(a.z));
    }
    return { ...entry, moveDistance: +moved.toFixed(2), sampleCount: entry.samples.length };
  });
}

/** Read the world-menu DOM with extra text/blocked evidence for ROW-148/149/151. */
export async function readSecurityMenuDetail(page) {
  const fallback = {
    open: false, visible: false, title: "", text: "", options: [], selectedIndex: -1,
    scrollHint: "", scrollHintVisible: false, blockedTip: "", blockedTipVisible: false,
    showsEnabledExplicit: false, showsDisabledExplicit: false, showsEnabled: false, showsDisabled: false,
    menuBlockedAlarmDisabled: false, hasDisableAction: false, hasEnableAction: false, hasRepairAction: false,
    disabledCount: 0, disabledOptions: [], hidden: false,
  };
  return page.evaluate(() => {
    const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const vis = (e) => Boolean(e && e.getClientRects().length > 0 && (typeof e.checkVisibility !== "function" || e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })));
    const outer = [...document.querySelectorAll(".rn-pc-interaction")].filter(vis).at(-1)
      ?? [...document.querySelectorAll(".hud-prompt.on, .rn-pc-interaction-group")].filter(vis).at(-1)
      ?? null;
    const optionEls = outer ? [...outer.querySelectorAll(".world-menu-option, .rn-pc-interaction-option")] : [];
    const options = optionEls.map((e) => {
      const reasonEl = e.querySelector(".rn-pc-interaction-reason, .rn-pc-option-reason");
      return {
        text: tx(e.querySelector(".rn-pc-interaction-label") ?? e),
        fullText: tx(e),
        reason: reasonEl ? tx(reasonEl) : "",
        action: e.getAttribute("data-action") || e.dataset?.action || "",
        selected: e.classList.contains("selected") || e.classList.contains("is-selected") || e.getAttribute("aria-pressed") === "true",
        disabled: e.classList.contains("disabled") || e.classList.contains("is-disabled") || e.getAttribute("aria-disabled") === "true" || e.hasAttribute("disabled"),
      };
    });
    const text = tx(outer);
    const hint = outer?.querySelector(".world-menu-scroll-hint, .rn-pc-interaction-scroll-hint") ?? null;
    const blockedEl = outer?.querySelector(".rn-pc-interaction-blocked, .world-menu-blocked") ?? null;
    const blockedTip = blockedEl ? tx(blockedEl) : "";
    const selectedOption = options.find((option) => option.selected) ?? null;
    const disabledOptions = options.filter((option) => option.disabled);
    return {
      open: Boolean(outer && options.length > 0),
      visible: Boolean(outer),
      title: outer ? tx(outer.querySelector(".world-menu-title, .rn-pc-interaction-title")) : "",
      text,
      options,
      selectedIndex: options.findIndex((option) => option.selected),
      selectedText: selectedOption?.fullText ?? "",
      selectedReason: selectedOption?.reason ?? "",
      scrollHint: hint ? tx(hint) : "",
      scrollHintVisible: Boolean(hint && vis(hint)),
      blockedTip,
      blockedTipVisible: Boolean(blockedEl && vis(blockedEl)),
      // Explicit state labeling in visible world-menu UI. Internal alarm=false is never a substitute.
      showsEnabledExplicit: /(\u5b89\u9632|\u8b66\u62a5|\u5b89\u4fdd)[^\u3002\uff1b\uff0c]{0,8}(\u5f53\u524d|\u72b6\u6001)?[\uff1a: ]{0,2}(\u5df2)?(\u542f\u7528|\u5f00\u542f\u4e2d|\u5df2\u5f00\u542f|\u8fd0\u884c\u4e2d)/.test(text),
      showsDisabledExplicit: /(\u5b89\u9632|\u8b66\u62a5|\u5b89\u4fdd)[^\u3002\uff1b\uff0c]{0,8}(\u5f53\u524d|\u72b6\u6001)?[\uff1a: ]{0,2}(\u5df2\u5173\u95ed|\u5df2\u505c\u7528|\u5173\u95ed\u4e2d|\u5173\u95ed)/.test(text),
      showsEnabled: /(\u5b89\u9632|\u8b66\u62a5|\u5b89\u4fdd)[^\u3002\uff1b\uff0c]{0,8}(\u5f53\u524d)?(\u542f\u7528|\u5f00\u542f\u4e2d|\u5df2\u5f00\u542f)/.test(text),
      showsDisabled: /(\u5b89\u9632|\u8b66\u62a5|\u5b89\u4fdd)[^\u3002\uff1b\uff0c]{0,8}(\u5df2\u5173\u95ed|\u5df2\u505c\u7528|\u5173\u95ed\u4e2d)/.test(text) || /\u8b66\u62a5\u5df2\u5173\u95ed/.test(text),
      menuBlockedAlarmDisabled: /\u8b66\u62a5\u5df2\u5173\u95ed/.test(blockedTip) || /\u8b66\u62a5\u5df2\u5173\u95ed/.test(text),
      hasDisableAction: options.some((option) => /\u505c\u7528/.test(option.text)),
      hasEnableAction: options.some((option) => /\u542f\u7528|\u5f00\u542f/.test(option.text)),
      hasRepairAction: options.some((option) => /\u4fee\u590d/.test(option.text)),
      disabledCount: disabledOptions.length,
      disabledOptions,
      hidden: Boolean(window.__game?.loc?.player?.hidden),
    };
  }).catch(() => fallback);
}

/** List city cameras with derived working/hacked/broken state (hacked is derived from same-group panel). */
export async function listSecurityCameras(page) {
  return readCameraSnapshot(page);
}

/**
 * Read all city_camera states. Product Camera data has no "hacked" field:
 * hacked = same alarm group has city_alarm.data.alarm === true; broken = data.destroyed.
 */
export async function readCameraSnapshot(page) {
  return page.evaluate(() => {
    const l = window.__game?.loc;
    const defs = Array.isArray(l?.def?.inter) ? l.def.inter : [];
    const panelAlarmByGroup = new Map();
    for (const def of defs) {
      if (def?.kind !== "city_alarm" || !def.id) continue;
      const live = l?.getInter?.(def.id) ?? (Array.isArray(l?.inter) ? l.inter.find((it) => it?.id === def.id) : null);
      const data = live?.data ?? def.data ?? {};
      const group = String(data.alarmId ?? live?.zone ?? def.zone ?? "");
      if (group) panelAlarmByGroup.set(group, data.alarm === true);
    }
    const out = [];
    for (const def of defs) {
      if (def?.kind !== "city_camera" || !def.id) continue;
      const live = l?.getInter?.(def.id) ?? (Array.isArray(l?.inter) ? l.inter.find((it) => it?.id === def.id) : null);
      if (!live && !def.data) continue;
      const data = live?.data ?? def.data ?? {};
      const alarmId = data.alarmId ?? live?.zone ?? def.zone ?? null;
      const panelAlarm = alarmId != null && panelAlarmByGroup.has(String(alarmId)) ? panelAlarmByGroup.get(String(alarmId)) : null;
      const destroyed = data.destroyed === true;
      const hacked = !destroyed && panelAlarm === true;
      const status = destroyed ? "broken" : hacked ? "hacked" : "working";
      const yaw = Number(data.yaw ?? def.yaw);
      const pitch = Number(data.pitch ?? def.pitch);
      const y = Number(data.y ?? def.yOffset);
      out.push({
        id: String(def.id),
        label: def.label ?? live?.label ?? null,
        x: Number(def.x),
        y: Number.isFinite(y) ? y : 3.5,
        z: Number(def.z),
        yaw: Number.isFinite(yaw) ? yaw : 0,
        pitch: Number.isFinite(pitch) ? pitch : 15 * Math.PI / 180,
        zone: live?.zone ?? def.zone ?? null,
        alarmId,
        panelAlarm,
        destroyed,
        hacked,
        status,
        working: status === "working",
        heat: Number(data.heat ?? 0),
        detected: data.detected === true,
        alerting: data.alerting === true,
      });
    }
    return out;
  }).catch(() => []);
}

/** Read live police/npc actors in the current location, including AI tree/blackboard/target state. */
export async function readOfficerSnapshot(page, target = null) {
  return page.evaluate((anchor) => {
    const l = window.__game?.loc;
    const chars = Array.isArray(l?.chars) ? l.chars : (Array.isArray(l?.npcs) ? l.npcs : []);
    const out = [];
    for (const ch of chars) {
      if (!ch) continue;
      if (ch.faction !== "police" && ch.kind !== "police" && !/police|cop|patrol/i.test(String(ch.role ?? ch.botId ?? ""))) continue;
      const ai = ch.ai ?? null;
      const tree = ai?.tree ?? null;
      const bb = tree?.bb ?? null;
      const action = ch.action ?? null;
      const shoutedSet = ai?.shouted;
      const shoutAtMap = ai?.shoutAt;
      const shouted = shoutedSet instanceof Set ? [...shoutedSet] : (Array.isArray(shoutedSet) ? shoutedSet.slice() : []);
      const shoutAt = shoutAtMap instanceof Map ? Object.fromEntries([...shoutAtMap.entries()].map((pair) => [String(pair[0]), pair[1]])) : {};
      out.push({
        id: ch.id ?? ch.botId ?? null,
        botId: ch.botId ?? null,
        name: ch.name ?? null,
        faction: ch.faction ?? null,
        kind: ch.kind ?? null,
        alive: ch.alive !== false,
        cuffed: ch.cuffed === true,
        vehicle: Boolean(ch.vehicle),
        x: Number.isFinite(Number(ch.x)) ? +Number(ch.x).toFixed(2) : null,
        y: Number.isFinite(Number(ch.y)) ? +Number(ch.y).toFixed(2) : null,
        z: Number.isFinite(Number(ch.z)) ? +Number(ch.z).toFixed(2) : null,
        yaw: Number.isFinite(Number(ch.yaw)) ? +Number(ch.yaw).toFixed(3) : null,
        aiState: ch.aiState ?? ch.state ?? null,
        treeState: tree?.state ?? null,
        decision: bb?.decision ?? null,
        bbTargetId: bb?.target?.id ?? null,
        bbSuspectId: bb?.suspect?.id ?? null,
        bbPanelId: bb?.panel?.id ?? null,
        bbHiderId: bb?.hider?.id ?? null,
        suspectId: ai?.suspect?.id ?? null,
        alertedUntil: Number.isFinite(Number(ai?.alertedUntil)) ? Number(ai.alertedUntil) : null,
        wantedId: ai?.wanted?.id ?? null,
        shouted,
        shoutAt,
        aimed: ch.intent?.aimed === true,
        action: action ? {
          kind: action.kind ?? null,
          method: action.method ?? null,
          label: action.label ?? null,
          dur: Number.isFinite(Number(action.dur)) ? Number(action.dur) : null,
          t: Number.isFinite(Number(action.t)) ? Number(action.t) : null,
          targetId: action.targetId ?? null,
          itId: action.it?.id ?? null,
        } : null,
        distance: anchor && Number.isFinite(Number(anchor.x)) && Number.isFinite(Number(anchor.z))
          ? +Math.hypot(Number(ch.x) - Number(anchor.x), Number(ch.z) - Number(anchor.z)).toFixed(2) : null,
      });
    }
    return out;
  }, target).catch(() => []);
}

/** Read a container search option and verify DOM/model agreement. */
export async function readContainerSearchMenu(page, container) {
  const [model, dom] = await Promise.all([
    readMenuModel(page, container.id),
    readMenuPrompt(page),
  ]);
  const modelSearches = (model?.options ?? []).map((option, index) => ({ option, index }))
    .filter(({ option }) => /搜索/.test(String(option.text ?? "")) && option.blocked == null);
  const domSearches = (dom?.options ?? []).map((option, index) => ({ option, index }))
    .filter(({ option }) => /搜索/.test(String(option.text ?? "")));
  const searchIndex = modelSearches.length === 1 ? modelSearches[0].index : -1;
  const match = Boolean(dom?.open && searchIndex >= 0 && domSearches.length === 1
    && domSearches[0].index === searchIndex && modelSearches[0]?.option?.id === domSearches[0]?.option?.action);
  return { okay: match, model, dom, modelSearches, domSearches, searchIndex };
}

/** Select the search option with real wheel input, then verify selection and enabled state. */
export async function selectContainerSearchOption(page, container) {
  let state = await readContainerSearchMenu(page, container);
  if (!state.okay) return { ...state, okay: false, reason: "search-menu-unavailable-or-ambiguous" };
  if (state.dom.selectedIndex !== state.searchIndex) {
    const wheeled = await wheelToIndex(page, state.searchIndex);
    if (!wheeled.ok) return { ...state, okay: false, reason: `wheel:${wheeled.reason ?? "failed"}`, dom: wheeled.state };
    state = { ...state, dom: wheeled.state };
  }
  const selected = state.dom.options?.[state.searchIndex];
  const ready = Boolean(selected?.selected && !selected.disabled
    && selected.action === state.modelSearches[0]?.option?.id);
  return { ...state, okay: ready, selected, reason: ready ? null : "search-option-not-selected-or-enabled" };
}

/**
 * Complete one real container search (single E, no item pickup). Requires the
 * caller to have already positioned/focused the target; returns full evidence.
 */
export async function performContainerSearch(page, container, {
  reason = "security-search",
  testInfo = null,
  awaitMs = 8_000,
} = {}) {
  const target = { id: container.id, label: container.label, x: container.x, y: container.y, z: container.z, radius: container.radius };
  const live = await waitLiveInter(page, container.id, { timeoutMs: 3_000 }).catch(() => false);
  if (!live) return { ok: false, reason: "target-not-live", containerId: container.id };
  const face = await faceWithPrompt(page, target, { timeoutMs: 5_000 });
  if (!face.ok) return { ok: false, reason: `face:${face.reason ?? "no-prompt"}`, face, containerId: container.id };
  const reach = await readInReach(page, container.id);
  if (!reach.valid) return { ok: false, reason: `oracle-invalid:${reach.reason ?? "unknown"}`, reach, containerId: container.id };
  if (!reach.inReach) return { ok: false, reason: `not-in-reach:${reach.reason ?? "outside"}`, reach, containerId: container.id };
  const menu = await selectContainerSearchOption(page, container);
  if (!menu.okay) return { ok: false, reason: menu.reason ?? "menu-not-ready", menu, face, reach, containerId: container.id };
  await act(page, async () => { await pressE(page); }, { allowPromptMenu: true, aliveProbe: false, reason, testInfo });
  const key = `city:${container.id}`;
  const deadline = Date.now() + awaitMs;
  let loot = null;
  while (Date.now() < deadline) {
    loot = await readLootState(page, { key });
    if (loot?.box?.key === key && (Number(loot.box.pending ?? 0) > 0 || loot?.ui?.lootOpen === true)) break;
    await page.waitForTimeout(150);
  }
  const completed = Boolean(loot?.box?.key === key && (Number(loot.box.pending ?? 0) > 0 || loot?.ui?.lootOpen === true));
  return {
    ok: completed,
    completed,
    reason: completed ? null : "mirror-box-not-revealed",
    containerId: container.id,
    key,
    face,
    reach,
    menu,
    loot,
    visible: loot?.box ? visibleCount(loot.box) : null,
  };
}

/** Read a short, comparable summary of the security state for assertions/logs. */
export async function readSecurityContext(page) {
  const [snapshot, run] = await Promise.all([
    readAlarmSnapshot(page),
    page.evaluate(() => {
      const g = window.__game;
      const l = g?.loc;
      return {
        panels: (Array.isArray(l?.def?.inter) ? l.def.inter : []).filter((d) => d?.kind === "city_alarm").map((d) => {
          const live = l?.getInter?.(d.id) ?? null;
          return { id: d.id, zone: d.zone ?? null, alarmId: d.data?.alarmId ?? d.zone ?? null, alarm: live?.data?.alarm ?? d.data?.alarm ?? null, repair: Number(live?.data?.repair ?? 0) };
        }),
        officers: (Array.isArray(l?.chars) ? l.chars : []).filter((ch) => ch && (ch.faction === "police" || ch.kind === "police")).map((ch) => ({
          id: ch.id ?? ch.botId ?? null, botId: ch.botId ?? null, x: Number(ch.x), z: Number(ch.z), aiState: ch.aiState ?? ch.state ?? null,
          actionKind: ch.action?.kind ?? null, actionTarget: ch.action?.targetId ?? null, vehicle: Boolean(ch.vehicle),
        })),
      };
    }).catch(() => ({ panels: [], officers: [] })),
  ]);
  return { snapshot, panels: run.panels, officers: run.officers };
}
