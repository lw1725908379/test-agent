/**
 * Shared execution helpers for the RN-1127-0130..0136 security cases (ROW-138..159).
 * Setup-only GM is limited to identity/scene entry; business observation is read-only.
 */
import fs from "node:fs";
import { initTestEnv } from "./env-init.mjs";
import { ensureScene, faceWithPrompt, readInReach } from "./stand.mjs";
import { gmIdentity } from "./gm.mjs";
import { readMaskState, restoreIdentity } from "./mask.mjs";
import { beginGodGuard, restoreGodGuard } from "./god-guard.mjs";
import { pollUntil } from "./poll.mjs";
import { act, guardMapGate } from "./guard.mjs";
import { pressE, waitLiveInter } from "./container.mjs";
import { closeLootIfOpen, readMenuPrompt, readMenuModel, wheelToIndex } from "./multi-option.mjs";
import { readLootState, visibleCount } from "./loot-state.mjs";
import { walk } from "./prologue.mjs";
import { tpToPoint } from "./start.mjs";
import { computeStand } from "../../packages/precise-interact/index.mjs";
import { clearOcclusion } from "./input.mjs";
import { readCameraSnapshot, readZoneGraph, zoneRootOf, phasesOf, cameraGeometry, readOfficerSnapshot, summarizeOfficerTimeline, inTurnedZone } from "./security-observe.mjs";
import {
  computeSecurityPanelStand,
  listFreshContainersForPanel,
  listSecurityPanels,
  planWalkPathToTarget,
  prepareSecurityPanelMenu,
  readSecurityPanel,
  waitForSecurityPanel,
} from "./security-panel.mjs";
import {
  installAlarmObserver,
  readAlarmSnapshot,
  readPageMono,
  readSecurityMenuDetail,
  performContainerSearch,
  readAlarmObserver,
  stopAlarmObserver,
  observeWindow,
  observerGap,
} from "./security-observe.mjs";

// Re-export for specs that import panel/mono readers from this shared helper.
export { readSecurityPanel } from "./security-panel.mjs";
export { readPageMono } from "./security-observe.mjs";

// 兜底：initSecurityCase 在 guard 开启后若内部 test.skip 抛错，result.setup 尚未回填，
// finalizeSecurityCase 仍可通过该模块级引用按基线恢复（单账号串行，finally 清理后置空）。
let activeGodGuard = null;

export function saveResult(testInfo, result) {
  try { fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify(result, null, 2)); } catch { /* reporter keeps attachment */ }
}

export function addStep(testInfo, result, name, status, detail = null) {
  name = humanStepName(name);
  const message = humanStepMessage(detail ?? "");
  result.steps.push({ name, status, message, at: new Date().toISOString(), detail });
  console.log(new Date().toISOString(), "[chain]", result.caseId ?? "security", status, name, detail ? JSON.stringify(detail) : "");
  saveResult(testInfo, result);
}

export async function shotEvidence(page, testInfo, result, name) {
  const file = testInfo.outputPath(name);
  let error = null;
  try { await page.screenshot({ path: file, timeout: 5_000 }); } catch (e) { error = String(e?.message ?? e).slice(0, 180); }
  let bytes = 0;
  try { bytes = fs.statSync(file).size; } catch { /* recorded below */ }
  result.shots.push({ name, path: file, bytes, error });
  if (bytes > 1_000) await testInfo.attach(name, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo, result);
  if (bytes <= 1_000) throw new Error(`[evidence] ${name} 截图不可读（${bytes} bytes，error=${error ?? "none"}）`);
  return { name, path: file, bytes, error };
}

/** Dismiss product hint-card tutorial/guide popups (ordinary notice; never closes account-ban / destructive dialogs). */
export async function dismissHintCards(page, { timeoutMs = 1_500 } = {}) {
  const started = Date.now();
  let clicked = 0;
  while (Date.now() - started < timeoutMs) {
    const state = await page.evaluate(() => {
      const vis = (e) => Boolean(e && e.getClientRects().length > 0 && (typeof e.checkVisibility !== "function" || e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })));
      if ([...document.querySelectorAll('[data-rn-component="account-ban-modal"], .rn-pc-account-ban-modal')].some(vis)) return { found: true, blocked: true, clicked: null };
      const cards = [...document.querySelectorAll('[data-rn-component="hint-card-view"]')].filter(vis);
      if (!cards.length) return { found: false, clicked: null };
      const card = cards[0];
      const buttons = [...card.querySelectorAll("button")].filter(vis);
      const pick = buttons.find((b) => /^知道了!?$/.test((b.innerText || "").replace(/\s+/g, "").trim()))
        || buttons.find((b) => /^(不再显示|确定|确认|关闭|好的)$/.test((b.innerText || "").replace(/\s+/g, "").trim()))
        || null;
      if (!pick || pick.disabled) return { found: true, clicked: null, text: String(card.innerText || "").replace(/\s+/g, " ").slice(0, 80) };
      pick.click();
      return { found: true, clicked: (pick.innerText || "").replace(/\s+/g, "").trim() };
    }).catch(() => ({ found: false, clicked: null }));
    if (state?.clicked) {
      clicked += 1;
      await page.waitForTimeout(250);
      if (clicked >= 4) break;
    } else if (state?.blocked) {
      break;
    } else if (!state?.found) {
      if (clicked > 0) break;
      await page.waitForTimeout(150);
    } else {
      await page.waitForTimeout(200);
    }
  }
  return clicked;
}

export async function initSecurityCase(page, { test, testInfo, rowId }) {
  const init = await initTestEnv(page, "roam", { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: rowId });
  if (!init.ok) test.skip(true, `data-precondition: 环境初始化失败（${init.reason ?? "unknown"}）`);
  await ensureScene(page, { test, testInfo, locId: "roam", nameIncludes: "迈阿密", reason: rowId });
  // 安全类用例均不校验玩家 HP/倒地：红名后可能被店警/巡警提前打倒，统一在切红名前加锁血守卫，
  // 由 finalizeSecurityCase 在 finally 按基线恢复。
  const godGuard = await beginGodGuard(page, { why: rowId });
  activeGodGuard = godGuard;
  const identityBefore = (await readMaskState(page).catch(() => null))?.identity ?? null;
  if (!identityBefore) test.skip(true, "data-precondition: 无法读取当前身份");
  let setup = null;
  if (identityBefore !== "criminal") {
    const crim = () => pollUntil(() => readMaskState(page).catch(() => null),
      (state) => state?.identity === "criminal" && state?.masked === true,
      { timeoutMs: 4_000, pollMs: 150, label: `${rowId}-gm-identity` });
    let switchResult = await gmIdentity(page, "criminal").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    let waited = await crim();
    if (!waited.ok) {
      switchResult = await gmIdentity(page, "criminal").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      waited = await crim();
    }
    const after = waited.value ?? await readMaskState(page).catch(() => null);
    setup = { action: "gmIdentity(criminal)", responseOk: switchResult?.ok === true, identityBefore, identityAfter: after?.identity ?? null, masked: after?.masked === true };
    if (!switchResult?.ok || after?.identity !== "criminal" || after?.masked !== true) {
      test.skip(true, `data-precondition: 红名 setup 不可用（identity=${after?.identity ?? "unknown"} masked=${after?.masked ?? "unknown"}）`);
    }
  } else {
    const after = await readMaskState(page).catch(() => null);
    if (!after?.masked) test.skip(true, "data-precondition: 当前 criminal 身份未戴面具");
    setup = { action: "already-criminal", identityBefore, identityAfter: after?.identity ?? null, masked: true };
  }
  const hintsDismissed = await dismissHintCards(page, { timeoutMs: 1_800 }).catch(() => 0);
  if (hintsDismissed > 0) setup.hintsDismissed = hintsDismissed;
  const snapshot = await readAlarmSnapshot(page).catch(() => null);
  if (!snapshot?.run) test.skip(true, "data-precondition: city run oracle 不可用");
  setup = { ...(setup ?? {}), godGuard };
  return { identityBefore, setup, snapshot, godGuard };
}

export async function restoreSecurityIdentity(page, identityBefore) {
  if (!identityBefore) return { identity: null, restored: false };
  const current = await readMaskState(page).catch(() => null);
  if (current?.identity === identityBefore) return { identity: current.identity, restored: true };
  const restored = await restoreIdentity(page, identityBefore).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  await dismissHintCards(page, { timeoutMs: 900 }).catch(() => 0);
  const after = await readMaskState(page).catch(() => null);
  return {
    action: "restoreIdentity", responseOk: restored?.ok !== false,
    identity: after?.identity ?? null, restored: after?.identity === identityBefore,
  };
}

export async function finalizeSecurityCase(page, testInfo, result, identityBefore, { cleanupShot = `${result.caseId}-cleanup.png` } = {}) {
  await stopAlarmObserver(page).catch(() => false);
  await closeLootIfOpen(page).catch(() => false);
  if (identityBefore) result.cleanup = await restoreSecurityIdentity(page, identityBefore);
  const guard = result.setup?.godGuard ?? activeGodGuard;
  if (guard) {
    const godCleanup = await restoreGodGuard(page, guard).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 160) }));
    result.cleanup = { ...(result.cleanup ?? {}), godGuard: godCleanup };
    activeGodGuard = null;
  }
  if (cleanupShot) {
    await shotEvidence(page, testInfo, result, cleanupShot).catch((e) => { result.cleanupShotError = String(e?.message ?? e); });
  }
  result.finishedAt = new Date().toISOString();
  saveResult(testInfo, result);
  try { await testInfo.attach(`${result.caseId}-summary`, { body: JSON.stringify(result, null, 2), contentType: "application/json" }); } catch { /* ignore */ }
}

/** Install the observer before any setup/input. Returns baseline sample and page clock. */
export async function startObservation(page) {
  const installed = await installAlarmObserver(page);
  if (!installed) return { ok: false, reason: "observer-install-failed", baseline: null };
  const [alarmSnap, officers, cameras] = await Promise.all([
    readAlarmSnapshot(page),
    readOfficerSnapshot(page),
    readCameraSnapshot(page),
  ]);
  const baseline = alarmSnap ? { ...alarmSnap, officers: Array.isArray(officers) ? officers : [], cameras: Array.isArray(cameras) ? cameras : [] } : null;
  const startMono = await readPageMono(page);
  if (!baseline || !Number.isFinite(startMono)) return { ok: false, reason: "observer-baseline-unavailable", baseline, startMono };
  return { ok: true, reason: null, baseline, startMono };
}

export async function finishObservation(page, { ms = 12_000, maxGapMs = 600, pollMs = 100 } = {}) {
  const windowResult = await observeWindow(page, { ms, maxGapMs, pollMs }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  const after = await readAlarmSnapshot(page).catch(() => null);
  const stop = await stopAlarmObserver(page).catch(() => false);
  return { ...windowResult, after, stopped: stop };
}

export function pickEnabledPanel(panels) {
  const enabled = (panels ?? []).filter((panel) => panel?.alarm === false);
  return enabled.sort((a, b) => Number(b.id === "miami_density_B62_panel") - Number(a.id === "miami_density_B62_panel"))[0] ?? null;
}

export async function prepareEnabledPanel(page, { preferId = "miami_density_B62_panel" } = {}) {
  const panels = await listSecurityPanels(page);
  const enabled = panels.filter((panel) => panel?.alarm === false)
    .sort((a, b) => Number(b.id === preferId) - Number(a.id === preferId));
  for (const panel of enabled) {
    const computed = await computeSecurityPanelStand(page, panel, { distance: 1.5 });
    if (!computed.ok) continue;
    const prepared = await prepareSecurityPanelMenu(page, panel, { distance: 1.5, computed });
    if (prepared.ok) return { ok: true, reason: null, panels, panel, prepared };
  }
  return { ok: false, reason: "no-enabled-panel-with-stand-and-menu", panels };
}

/**
 * Open the panel's world-menu in read-only mode for an already-disabled panel.
 * Computes a safe 1.5m stand, setup-TPs there, faces the same object, and reads
 * both DOM and loc.menuOf without sending E.
 */
export async function openSecurityPanelMenuReadOnly(page, panel) {
  const computed = await computeSecurityPanelStand(page, panel, { distance: 1.5 });
  if (!computed.ok) return { ok: false, reason: `no-safe-stand:${computed.reason ?? "unknown"}`, computed };
  const tp = await tpToPoint(page, computed.stand, { tolX: 0.35, tolZ: 0.35, tolY: 0.6 });
  if (!tp.ok) return { ok: false, reason: `tp:${tp.reason}`, computed, tp };
  const target = { id: panel.id, label: panel.label, x: panel.x, y: panel.y, z: panel.z, radius: panel.radius, yaw: panel.yaw };
  const face = await faceWithPrompt(page, target, { timeoutMs: 5_000 });
  if (!face.ok) return { ok: false, reason: `face:${face.reason ?? "no-prompt"}`, computed, tp, face };
  const [detail, dom, model] = await Promise.all([
    readSecurityMenuDetail(page),
    readMenuPrompt(page),
    readMenuModel(page, panel.id),
  ]);
  return { ok: Boolean(detail?.visible), reason: detail?.visible ? null : "menu-not-visible", computed, tp, face, detail, dom, model };
}

/** Real single E to disable the same panel. KeyE down/up is captured inside act() callback. */
export async function disableSecurityPanelWithE(page, panel, { reason = "security-disable-panel", testInfo = null, timeoutMs = 15_000 } = {}) {
  const before = await readSecurityPanel(page, panel.id);
  if (!before || before.alarm !== false) return { ok: false, reason: "panel-not-enabled", before };
  await act(page, async () => {
    await page.evaluate(() => {
      const events = [];
      const on = (event) => {
        if (event.code === "KeyE") events.push({ type: event.type, code: event.code, trusted: event.isTrusted, at: performance.now() });
      };
      document.addEventListener("keydown", on, true);
      document.addEventListener("keyup", on, true);
      window.__rnPanelEEvents = { events, on };
    });
    await pressE(page);
  }, { allowPromptMenu: true, aliveProbe: false, reason, testInfo });
  const events = await page.evaluate(() => {
    const state = window.__rnPanelEEvents;
    if (!state) return [];
    document.removeEventListener("keydown", state.on, true);
    document.removeEventListener("keyup", state.on, true);
    delete window.__rnPanelEEvents;
    return state.events;
  }).catch(() => []);
  const keyPair = events.length === 2 && events[0]?.type === "keydown" && events[1]?.type === "keyup"
    && events.every((event) => event.code === "KeyE" && event.trusted === true);
  const waited = await waitForSecurityPanel(page, panel.id, (current) => current?.id === panel.id && current?.alarm === true, { timeoutMs, pollMs: 200 });
  return { ok: Boolean(keyPair && waited.ok), keyPair, events, waited, before, after: waited.state };
}

export async function readFreshContainers(page, panel) {
  const fresh = await listFreshContainersForPanel(page, panel);
  if (!fresh.ok || !fresh.containers.length) return { ok: false, reason: fresh.reason ?? "no-fresh-container", containers: [] };
  return { ok: true, reason: null, containers: fresh.containers };
}

export function polylineLength(points) {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  return total;
}

export function pointAtDistance(points, distance) {
  const total = polylineLength(points);
  const target = Math.max(0, Math.min(total, Number(distance) || 0));
  let acc = 0;
  for (let i = 1; i < points.length; i += 1) {
    const ax = points[i - 1][0]; const az = points[i - 1][1];
    const bx = points[i][0]; const bz = points[i][1];
    const len = Math.hypot(bx - ax, bz - az);
    if (acc + len >= target || i === points.length - 1) {
      const t = len > 0 ? (target - acc) / len : 0;
      return [Number((ax + (bx - ax) * t).toFixed(2)), Number((az + (bz - az) * t).toFixed(2))];
    }
    acc += len;
  }
  return points[points.length - 1];
}

export function slicePolyline(points, fromDist, toDist, step = 0.5) {
  const total = polylineLength(points);
  const start = Math.max(0, Math.min(total, Number(fromDist) || 0));
  const end = Math.max(start, Math.min(total, Number(toDist) || 0));
  const out = [];
  const push = (p) => { if (!out.length || Math.hypot(p[0] - out.at(-1)[0], p[1] - out.at(-1)[1]) > 0.05) out.push(p); };
  push(pointAtDistance(points, start));
  for (let s = start + step; s < end; s += step) push(pointAtDistance(points, s));
  push(pointAtDistance(points, end));
  return out;
}

/** Real walk-coach traversal of a planned polyline, with manual E door opening. No TP in business segment. */
export async function walkPlannedPath(page, path, { testInfo, result, reasonPrefix = "security-walk" } = {}) {
  if (!path?.ok || !Array.isArray(path.points) || path.points.length < 2) return { ok: false, reason: "path-invalid", segments: [], doors: [] };
  const expectY = path.y;
  const yTol = 0.8;
  const routeLog = testInfo.outputPath(`${reasonPrefix}.log`);
  const walkTotal = polylineLength(path.points);
  const sortedDoors = Array.isArray(path.doors) ? [...path.doors].sort((a, b) => a.s - b.s) : [];
  const walkSegments = [];
  const doorsOpened = [];
  let segIndex = 0;
  let cursorS = 0;
  let walkFail = null;
  const runSegment = async (fromS, toS, stopRadius, label) => {
    const pts = slicePolyline(path.points, fromS, toS, 0.5);
    if (pts.length < 2) return { ok: true, reason: "already-there", points: pts, logFile: null, end: null };
    const waypoints = pts.map(([x, z]) => `${x},${z}`).join(";");
    const logFile = testInfo.outputPath(`${reasonPrefix}.${segIndex + 1}.log`);
    segIndex += 1;
    let res = null;
    try {
      res = walk(waypoints, {
        stopRadius,
        maxMs: Math.max(15_000, Math.min(90_000, Math.round((toS - fromS) * 1500 + 12_000))),
        log: logFile,
        expectY,
        yTol,
      });
    } catch (e) { res = { ok: false, reason: String(e?.message ?? e) }; }
    const ok = res?.ok === true || (res?.ok === undefined && res?.done === true);
    walkSegments.push({ label, fromS: +Number(fromS).toFixed(2), toS: +Number(toS).toFixed(2), ok, reason: res?.reason ?? null, end: res?.end ?? null, logFile });
    return { ...res, ok, logFile, points: pts };
  };
  for (const door of sortedDoors) {
    let preS = Math.max(cursorS + 0.2, Number.isFinite(door.sStop) ? door.sStop : door.s - 0.7);
    if (preS > cursorS + 0.25) {
      const seg = await runSegment(cursorS, preS, 0.35, `to-door:${door.id}`);
      if (!seg.ok) { walkFail = `walk-to-door:${door.id}:${seg.reason ?? "failed"}`; break; }
    } else {
      preS = cursorS;
    }
    const doorState = await page.evaluate((doorId) => {
      const d = window.__game?.loc?.doors?.get?.(doorId);
      return d ? { open: Boolean(d.open), unlocked: Boolean(d.unlocked) } : null;
    }, door.id);
    if (!doorState) { walkFail = `door-missing:${door.id}`; break; }
    if (!doorState.open) {
      const doorTarget = { id: door.targetId, label: "门", x: door.face?.x ?? door.x, y: door.y, z: door.face?.z ?? door.z, radius: 2.3 };
      const doorFace = await faceWithPrompt(page, doorTarget, { timeoutMs: 5_000 });
      if (!doorFace.ok) { walkFail = `door-prompt:${door.id}:${doorFace.reason ?? "no-prompt"}`; break; }
      let doorDom = await readMenuPrompt(page);
      const doorModel = await readMenuModel(page, door.targetId);
      const modelOpen = (doorModel?.options ?? []).map((option, index) => ({ option, index }))
        .find(({ option }) => option.id === "open" || String(option.text ?? "").includes("打开"));
      const domOpen = (doorDom?.options ?? []).map((option, index) => ({ option, index }))
        .find(({ option }) => option.action === "open" || String(option.text ?? "").includes("打开"));
      if (!modelOpen || !domOpen || modelOpen.option.blocked != null || domOpen.option.disabled) {
        walkFail = `door-option-unavailable:${door.id}`; break;
      }
      if (doorDom.selectedIndex !== domOpen.index) {
        const wheeled = await wheelToIndex(page, domOpen.index);
        if (!wheeled.ok) { walkFail = `door-select-failed:${door.id}`; break; }
        doorDom = wheeled.state;
      }
      const doorChosen = doorDom.options?.[domOpen.index];
      if (!doorChosen?.selected || doorChosen.disabled || doorChosen.action !== "open") { walkFail = `door-not-selected:${door.id}`; break; }
      await act(page, async () => { await pressE(page); }, { allowPromptMenu: true, aliveProbe: false, reason: `${reasonPrefix}-open-door-${door.id}`, testInfo });
      const deadline = Date.now() + 5_000;
      let opened = false;
      while (Date.now() < deadline) {
        opened = await page.evaluate((doorId) => {
    return Boolean(window.__game?.loc?.doors?.get?.(doorId)?.open);
  }, door.id).catch(() => false);
        if (opened) break;
        await page.waitForTimeout(150);
      }
      doorsOpened.push({ id: door.id, opened, via: "real-E" });
      if (!opened) { walkFail = `door-not-opened:${door.id}`; break; }
    } else {
      doorsOpened.push({ id: door.id, opened: true, via: "already-open" });
    }
    cursorS = preS;
  }
  if (!walkFail) {
    const tail = await runSegment(cursorS, walkTotal, 0.35, "to-target");
    if (!tail.ok) walkFail = `walk-to-target:${tail.reason ?? "failed"}`;
  }
  let mergedLog = "";
  for (const seg of walkSegments) {
    try {
      if (seg.logFile && fs.existsSync(seg.logFile)) mergedLog += `# segment ${seg.label} (${seg.fromS}m..${seg.toS}m) ok=${seg.ok}\n${fs.readFileSync(seg.logFile, "utf8")}`;
    } catch { /* keep other logs */ }
  }
  try { fs.writeFileSync(routeLog, mergedLog); } catch { /* evidence attachment below */ }
  if (fs.existsSync(routeLog)) await testInfo.attach(`${reasonPrefix}.log`, { path: routeLog, contentType: "text/plain" }).catch(() => undefined);
  return { ok: !walkFail, reason: walkFail ?? "arrived", segments: walkSegments, doors: doorsOpened, end: walkSegments.at(-1)?.end ?? null, logFile: routeLog };
}

/** Plan and walk to a target interactable from the current legal position. */
export async function planAndWalkToTarget(page, target, { testInfo, result, reasonPrefix = "security-walk" } = {}) {
  const path = await planWalkPathToTarget(page, target, { from: null, passthroughUnlockedDoors: true });
  if (!path.ok) return { ok: false, reason: `plan:${path.reason ?? "failed"}`, path };
  const walked = await walkPlannedPath(page, path, { testInfo, result, reasonPrefix });
  return { ok: walked.ok, reason: walked.reason, path, walked };
}

export async function searchFreshContainer(page, container, { reason = "security-search", testInfo = null } = {}) {
  const target = { id: container.id, label: container.label, x: container.x, y: container.y, z: container.z, radius: container.radius };
  const face = await faceWithPrompt(page, target, { timeoutMs: 5_000 });
  if (!face.ok) return { ok: false, reason: `face:${face.reason ?? "no-prompt"}`, containerId: container.id, face };
  const reach = await readInReach(page, container.id);
  if (!reach.valid) return { ok: false, reason: `oracle-invalid:${reach.reason ?? "unknown"}`, containerId: container.id, reach };
  if (!reach.inReach) return { ok: false, reason: `not-in-reach:${reach.reason ?? "outside"}`, containerId: container.id, reach };
  const search = await performContainerSearch(page, container, { reason, testInfo }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!search.ok) return { ...search, ok: false, face, reach };
  return { ...search, ok: true, face, reach };
}


/** Find an enabled panel, same-store fresh containers, and same-store cameras (read-only). */
export async function findSecurityStore(page, { minContainers = 1, requireCamera = true, preferId = null } = {}) {
  const [panels, zones, cameras] = await Promise.all([listSecurityPanels(page), readZoneGraph(page), readCameraSnapshot(page)]);
  const enabled = (panels ?? []).filter((panel) => panel?.alarm === false);
  const ranked = [];
  for (const panel of enabled) {
    const panelRoot = zoneRootOf(zones, panel.alarmId ?? panel.zone);
    const fresh = await listFreshContainersForPanel(page, panel).catch(() => ({ ok: false, containers: [] }));
    const containers = Array.isArray(fresh?.containers) ? fresh.containers : [];
    if (containers.length < minContainers) continue;
    const storeCameras = (cameras ?? []).filter((camera) => camera.working
      && zoneRootOf(zones, camera.alarmId ?? camera.zone) === panelRoot);
    if (requireCamera && !storeCameras.length) continue;
    const rootZone = (zones ?? []).find((zone) => String(zone.id) === String(panelRoot)) ?? null;
    ranked.push({ panel, containers, cameras: storeCameras, zones, rootZone, panelRoot });
  }
  ranked.sort((a, b) => Number(preferId && b.panel.id === preferId) - Number(preferId && a.panel.id === preferId)
    || Number(b.panel.id === "miami_B80_alarm") - Number(a.panel.id === "miami_B80_alarm")
    || Number(b.panel.id === "miami_density_B62_panel") - Number(a.panel.id === "miami_density_B62_panel")
    || b.containers.length - a.containers.length || b.cameras.length - a.cameras.length);
  return ranked[0] ?? null;
}

/** Pick the first same-store fresh container with a reachable walk path from the current position (read-only planning). */
export async function pickReachableContainer(page, containers, { maxTry = 8 } = {}) {
  const attempts = [];
  for (const container of (containers ?? []).slice(0, maxTry)) {
    const target = { id: container.id, label: container.label, x: container.x, y: container.y, z: container.z, radius: container.radius };
    const plan = await planWalkPathToTarget(page, target, { from: null, passthroughUnlockedDoors: true });
    attempts.push({ id: container.id, label: container.label, ok: plan.ok, reason: plan.reason ?? null, distance: plan.distance ?? null });
    if (plan.ok) return { ok: true, container, path: plan, attempts };
  }
  return { ok: false, reason: `no-reachable-container:${attempts.map((a) => `${a.id}:${a.reason}`).join("|")}`, attempts };
}

/** Real walk-coach path from current position to a container stand, then focus the container (business segment: no TP). */
export async function walkToContainer(page, container, { testInfo, result, reasonPrefix = "security-walk", path: preplanned = null } = {}) {
  const target = { id: container.id, label: container.label, x: container.x, y: container.y, z: container.z, radius: container.radius };
  const path = preplanned ?? await planWalkPathToTarget(page, target, { from: null, passthroughUnlockedDoors: true });
  if (!path?.ok) return { ok: false, reason: `plan:${path?.reason ?? "failed"}`, path };
  const walked = await walkPlannedPath(page, path, { testInfo, result, reasonPrefix });
  if (!walked.ok) return { ok: false, reason: walked.reason, path, walked };
  const face = await faceWithPrompt(page, target, { timeoutMs: 5_000 });
  const reach = await readInReach(page, container.id);
  return {
    ok: Boolean(face.ok && reach?.valid && reach.inReach),
    reason: face.ok ? (reach?.inReach ? "arrived" : `not-in-reach:${reach?.reason ?? "outside"}`) : `face:${face.reason ?? "no-prompt"}`,
    path, walked, face, reach,
  };
}

/** One real container search from the current focused stand (no setup TP). */
export async function searchContainerFromStand(page, container, { reason = "security-search", testInfo = null } = {}) {
  return searchFreshContainer(page, container, { reason, testInfo });
}

/**
 * 只读规划容器站位：交互物未在流式 AOI 实例化（l.getInter 为空）时，按产品坐标/碰撞网格/supportY/barrierBetween
 * 在容器周围取样合法站位，供 setup TP 后再由产品 face/readInReach 校验。Miami 联机客户端不能依赖 loc.standable。
 */
export async function planContainerStands(page, container, { distance = 1.2, bodyRadius = 0.4 } = {}) {
  if (!container?.id || !Number.isFinite(Number(container.x)) || !Number.isFinite(Number(container.z))) {
    return { ok: false, reason: "container-anchor-invalid", candidates: [] };
  }
  const target = { id: container.id, label: container.label, x: container.x, y: container.y, z: container.z, radius: container.radius };
  const live = await waitLiveInter(page, container.id, { timeoutMs: 300 }).catch(() => false);
  if (live) {
    const computed = await computeStand(page, target, {
      dists: [distance, 1.1, 1.3, 1.4, 1.5],
      degOffsets: [0, 20, -20, 40, -40, 60, -60, 90, -90, 120, -120, 150, -150, 180],
      bodyRadius,
      npcBodyRadius: 0.45,
    }).catch((e) => ({ ok: false, reason: String(e?.message ?? e), candidates: [] }));
    const candidates = (computed?.candidates ?? []).filter((candidate) => candidate.ok)
      .sort((a, b) => Math.abs(Number(a.d) - 1.2) - Math.abs(Number(b.d) - 1.2) || Number(a.score ?? 0) - Number(b.score ?? 0));
    if (candidates.length) return { ok: true, reason: null, live: true, computed, candidates };
  }
  const offline = await page.evaluate(({ t, baseDist, br }) => {
    const l = window.__game?.loc;
    const grid = l?.grid;
    if (!l || !grid) return { ok: false, reason: "no-scene", candidates: [] };
    const tx = Number(t.x); const tz = Number(t.z);
    let refY = Number(t.y);
    if (!Number.isFinite(refY)) {
      try { refY = Number(grid.groundAt?.(tx, tz)); } catch { refY = 0.15; }
    }
    if (!Number.isFinite(refY)) refY = 0.15;
    const waterY = Number.isFinite(l.def?.waterY) ? Number(l.def.waterY) : -Infinity;
    const dists = [baseDist, baseDist - 0.1, baseDist + 0.1, baseDist + 0.2, baseDist + 0.3, 1.0];
    const candidates = [];
    for (const d of dists) {
      for (let k = 0; k < 24; k += 1) {
        const a = (k * Math.PI) / 12;
        const x = +(tx + Math.sin(a) * d).toFixed(2);
        const z = +(tz + Math.cos(a) * d).toFixed(2);
        let y = null;
        try { y = grid.supportY ? grid.supportY(x, z, br * 0.7, refY, 0.35) : grid.groundAt?.(x, z); } catch { y = null; }
        if (!Number.isFinite(Number(y))) continue;
        y = Number(y);
        if (y <= waterY + 0.05) continue;
        if (Math.abs(y - refY) > 1.2) continue;
        let blocked = false;
        try {
          blocked = Boolean(grid.circleBlocked?.(x, z, br * 0.85, y + 0.05))
            || Boolean(grid.resolveCircle?.({ x, z }, br, y + 0.05, y + 1.6));
        } catch { blocked = true; }
        if (blocked) continue;
        let clear = true;
        try {
          const eyeY = y + 1.35; const chestY = refY + 1.15;
          if (typeof grid.barrierBetween === "function") clear = !grid.barrierBetween(x, eyeY, z, tx, chestY, tz, true);
          else if (typeof grid.clear === "function") clear = Boolean(grid.clear(x, eyeY, z, tx, chestY, tz));
        } catch { clear = true; }
        if (!clear) continue;
        let npcDist = Infinity;
        for (const c of (Array.isArray(l.chars) ? l.chars : [])) {
          if (!c || c.kind === "player") continue;
          const dd = Math.hypot(Number(c.x) - x, Number(c.z) - z);
          if (dd < npcDist) npcDist = dd;
        }
        if (npcDist < 0.45 + br * 0.8) continue;
        const dActual = Math.hypot(x - tx, z - tz);
        candidates.push({
          x, z, y: +y.toFixed(2), d: +dActual.toFixed(2),
          npcDist: Number.isFinite(npcDist) ? +npcDist.toFixed(2) : 999,
          score: +(Math.abs(dActual - baseDist) + Math.max(0, 1.1 - npcDist) * 1.5).toFixed(3),
        });
      }
    }
    candidates.sort((a, b) => a.score - b.score || a.d - b.d);
    return { ok: candidates.length > 0, reason: candidates.length ? null : "no-offline-stand", candidates: candidates.slice(0, 24) };
  }, { t: target, baseDist: distance, br: bodyRadius }).catch((e) => ({ ok: false, reason: String(e?.message ?? e), candidates: [] }));
  return { ok: offline.ok, reason: offline.reason, live: false, computed: offline, candidates: offline.candidates ?? [] };
}

/** Setup-only legal 1.0-1.5m stand near a container; does not perform the business search. */
export async function prepareContainerStand(page, container, { distance = 1.2, standOverride = null } = {}) {
  if (!container?.id || !Number.isFinite(Number(container.x)) || !Number.isFinite(Number(container.z))) {
    return { ok: false, reason: "container-anchor-invalid" };
  }
  const target = { id: container.id, label: container.label, x: container.x, y: container.y, z: container.z, radius: container.radius };
  let computed = null;
  let stands = [];
  if (standOverride) {
    stands = [standOverride];
  } else {
    computed = await planContainerStands(page, container, { distance });
    stands = (computed?.candidates ?? []).slice(0, 4);
  }
  if (!stands.length) return { ok: false, reason: `no-stand:${computed?.reason ?? "none"}`, computed };
  let last = null;
  for (const stand of stands) {
    const tp = await tpToPoint(page, stand, { tolX: 0.35, tolZ: 0.35, tolY: 0.6 });
    if (!tp.ok) { last = { ok: false, reason: `tp:${tp.reason}`, computed, stand, tp }; continue; }
    const liveAfter = await waitLiveInter(page, container.id, { timeoutMs: 5_000 }).catch(() => false);
    if (!liveAfter) { last = { ok: false, reason: "container-not-live-after-tp", computed, stand, tp }; continue; }
    await dismissHintCards(page, { timeoutMs: 800 }).catch(() => 0);
    const face = await faceWithPrompt(page, target, { timeoutMs: 5_000 });
    if (!face.ok) { last = { ok: false, reason: `face:${face.reason ?? "no-prompt"}`, computed, stand, tp, face }; continue; }
    const reach = await readInReach(page, container.id);
    const result = {
      ok: Boolean(reach?.valid && reach.inReach),
      reason: reach?.valid === false ? `oracle-invalid:${reach.reason}` : (reach?.inReach ? null : `not-in-reach:${reach?.reason ?? "outside"}`),
      computed, stand, tp, face, reach, live: liveAfter,
    };
    if (result.ok) return result;
    last = result;
  }
  return last ?? { ok: false, reason: "no-valid-stand", computed };
}

/** Poll the authoritative alarm snapshot until predicate is satisfied or timeout. */
export async function waitForAlarm(page, predicate, { timeoutMs = 15_000, pollMs = 200 } = {}) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    last = await readAlarmSnapshot(page).catch(() => null);
    if (last && predicate(last)) return { ok: true, state: last, ms: Date.now() - started };
    await page.waitForTimeout(pollMs);
  }
  return { ok: false, state: last, ms: Date.now() - started };
}

/** Read grouped alarm phases for a list of alarm/group ids. */
export async function readGroupPhases(page, alarmIds, zones = null) {
  const snapshot = await readAlarmSnapshot(page);
  const phases = phasesOf(snapshot?.sources ?? [], alarmIds, zones);
  return { snapshot, phases };
}

/** Index of a zone/building rectangle test helper for outer-ring checks. */
export function officerInZone(zone, officer, margin = 0) {
  return Boolean(zone && officer && Number.isFinite(Number(officer.x)) && Number.isFinite(Number(officer.z))
    && inTurnedZone(zone, Number(officer.x), Number(officer.z), margin));
}

/* ===== Execution helpers for the 19 atomic security cases ===== */

export async function prepareFreshStand(page, container, { testInfo = null, reason = "security-search" } = {}) {
  const prep = await prepareContainerStand(page, container);
  if (!prep.ok) return prep;
  await guardMapGate(page, { testInfo, reason });
  await clearOcclusion(page).catch(() => false);
  return prep;
}

export async function runSecuritySearch(page, container, { reason = "security-search", testInfo = null } = {}) {
  const prep = await prepareFreshStand(page, container, { testInfo, reason });
  if (!prep.ok) return { ...prep, ok: false, completed: false, reason: prep.reason ?? "stand-failed" };
  const search = await searchFreshContainer(page, container, { reason, testInfo });
  return { ...search, prep };
}

export function summarizeSearch(search) {
  const loot = search?.loot ?? null;
  const box = loot?.box ?? null;
  return {
    ok: Boolean(search?.completed === true),
    reason: search?.reason ?? null,
    containerId: search?.containerId ?? search?.prep?.stand?.id ?? null,
    key: search?.key ?? box?.key ?? null,
    pending: Number(box?.pending ?? 0),
    lootOpen: loot?.ui?.lootOpen === true,
    visible: Number(search?.visible ?? 0),
    faceOk: search?.face?.ok === true,
    reachIn: search?.reach?.inReach === true,
    menuOkay: search?.menu?.okay === true,
  };
}

export async function closeSearchUi(page) {
  return closeLootIfOpen(page).catch(() => false);
}

export async function readContainerFreshState(page, id) {
  return page.evaluate((id) => {
    const l = window.__game?.loc;
    const it = l?.getInter?.(id) ?? (Array.isArray(l?.inter) ? l.inter.find((o) => o?.id === id) : null);
    if (!it) return { live: false };
    return { live: true, opened: it.data?.opened === true, looted: it.data?.looted === true, hidden: it.hidden === true, enabled: it.enabled !== false };
  }, id).catch(() => ({ live: false }));
}

export async function readInventorySnapshot(page) {
  return page.evaluate(() => {
    const g = window.__game;
    return {
      cash: Number(g?.p?.cash ?? 0),
      slots: (g?.p?.inv?.slots ?? []).map((s) => (s ? { id: s.id, n: Number(s.n) || 0 } : null)),
    };
  }).catch(() => null);
}

export function storeRelativeAgents(samples, rootZone) {
  const results = [];
  for (const sample of samples ?? []) {
    for (const officer of sample.officers ?? []) {
      if (!rootZone || !officerInZone(rootZone, officer)) continue;
      results.push({ mono: sample.mono, at: sample.at ?? null, officer });
    }
  }
  return results;
}

export function firstOfficerEntry(samples, rootZone, baselineIds = []) {
  const base = new Set((baselineIds ?? []).map(String));
  for (const sample of samples ?? []) {
    for (const officer of sample.officers ?? []) {
      const id = String(officer?.id ?? officer?.botId ?? "");
      if (!id || !officerInZone(rootZone, officer)) continue;
      const before = (samples ?? []).some((s) => s.mono < sample.mono && (s.officers ?? []).some((o) => String(o.id ?? o.botId ?? "") === id && !officerInZone(rootZone, o)));
      const already = base.has(id);
      if (already || !before) continue;
      return { id, mono: sample.mono, at: sample.at ?? null, officer, previouslyOutside: before, baselineId: already };
    }
  }
  return null;
}

export function officerSignals(samples, officerId, target = null) {
  const rows = [];
  for (const sample of samples ?? []) {
    for (const officer of sample.officers ?? []) {
      if (String(officer?.id ?? officer?.botId ?? "") !== String(officerId)) continue;
      const distanceToTarget = target && Number.isFinite(Number(target.x)) && Number.isFinite(Number(target.z))
        ? +Math.hypot(Number(officer.x) - Number(target.x), Number(officer.z) - Number(target.z)).toFixed(2) : null;
      rows.push({
        mono: sample.mono,
        x: officer.x, z: officer.z, yaw: officer.yaw,
        decision: officer.decision ?? null, treeState: officer.treeState ?? null, aiState: officer.aiState ?? null,
        bbTargetId: officer.bbTargetId ?? null, bbSuspectId: officer.bbSuspectId ?? null, bbPanelId: officer.bbPanelId ?? null,
        suspectId: officer.suspectId ?? null, alertedUntil: officer.alertedUntil ?? null, wantedId: officer.wantedId ?? null,
        shouted: Array.isArray(officer.shouted) ? officer.shouted : [], shoutAt: officer.shoutAt ?? {},
        aimed: officer.aimed === true, action: officer.action ?? null, vehicle: officer.vehicle === true,
        distanceToTarget,
      });
    }
  }
  const targetAttribution = rows.some((row) => {
    const wantedId = target?.id != null ? String(target.id) : null;
    return Boolean(wantedId && (String(row.bbTargetId ?? "") === wantedId || String(row.suspectId ?? "") === wantedId || String(row.bbSuspectId ?? "") === wantedId));
  });
  const decisionChanges = rows.reduce((acc, row, idx) => idx > 0 && row.decision !== rows[idx - 1].decision ? acc + 1 : acc, 0);
  return {
    sampleCount: rows.length,
    first: rows[0] ?? null, last: rows.at(-1) ?? null,
    decisions: [...new Set(rows.map((r) => r.decision).filter(Boolean))],
    states: [...new Set(rows.map((r) => r.treeState).filter(Boolean))],
    actions: [...new Set(rows.map((r) => r.action?.method ?? r.action?.kind).filter(Boolean))],
    shouted: rows.some((r) => (r.shouted ?? []).length > 0),
    shoutAt: rows.find((r) => Object.keys(r.shoutAt ?? {}).length > 0)?.shoutAt ?? {},
    aimed: rows.some((r) => r.aimed),
    targetAttribution,
    decisionChanges,
    minDistance: rows.reduce((m, r) => (r.distanceToTarget != null ? Math.min(m, r.distanceToTarget) : m), Number.POSITIVE_INFINITY),
    rows: rows.slice(0, 80),
  };
}

/**
 * Detect whether an officer audibly/visually reacted to the target (shout/wanted/aim/decision),
 * while recording whether each signal can be attributed to the given target id.
 */
export function awarenessEvidence(officerId, samples, target = null) {
  const signals = officerSignals(samples, officerId, target);
  const rows = signals.rows ?? [];
  const targetId = target?.id != null ? String(target.id) : null;
  const attributedRows = rows.filter((row) => targetId && [row.bbTargetId, row.bbSuspectId, row.suspectId, row.wantedId].some((value) => value != null && String(value) === targetId));
  const shoutedRows = rows.filter((row) => (row.shouted ?? []).length > 0 || Object.keys(row.shoutAt ?? {}).length > 0);
  const aimedRows = rows.filter((row) => row.aimed === true);
  const reactingDecisions = rows.filter((row) => ["warn", "arrest", "investigate", "pursue", "pursueDrive", "engage"].includes(String(row.decision ?? "")));
  const attributed = attributedRows.length > 0 || signals.targetAttribution === true;
  return {
    officerId,
    targetId,
    attributed,
    sampleCount: rows.length,
    decisions: signals.decisions,
    states: signals.states,
    actions: signals.actions,
    shouted: signals.shouted,
    shoutAt: signals.shoutAt,
    aimed: signals.aimed,
    aimedSamples: aimedRows.length,
    shoutSamples: shoutedRows.length,
    reactingDecisionSamples: reactingDecisions.length,
    attributedSamples: attributedRows.length,
    targetAttribution: signals.targetAttribution,
    awarenessObserved: Boolean(attributed || signals.shouted || signals.aimed || reactingDecisions.some((row) => row.decision !== "investigate")),
    rows: rows.slice(0, 80),
  };
}

/**
 * Count distinct in-zone officer activity: samples, path distance, and distinct actions/decisions.
 * A single frame or a pass-through without movement does not meet the activity evidence.
 */
export function officerActivitySummary(entry, samples, rootZone) {
  const entryId = entry?.id ?? entry?.officerId ?? null;
  if (!entryId) return { officerId: null, inZoneSamples: 0, moveDistance: 0, actions: [], decisions: [], states: [], active: false, rows: [] };
  const rows = [];
  for (const sample of samples ?? []) {
    for (const officer of sample.officers ?? []) {
      if (String(officer?.id ?? officer?.botId ?? "") !== String(entryId)) continue;
      if (!officerInZone(rootZone, officer)) continue;
      rows.push({
        mono: sample.mono,
        at: sample.at ?? null,
        x: officer.x, y: officer.y, z: officer.z, yaw: officer.yaw,
        decision: officer.decision ?? null, treeState: officer.treeState ?? null, aiState: officer.aiState ?? null,
        action: officer.action ? { kind: officer.action.kind ?? null, method: officer.action.method ?? null, label: officer.action.label ?? null, targetId: officer.action.targetId ?? null } : null,
      });
    }
  }
  let moveDistance = 0;
  let maxStep = 0;
  for (let i = 1; i < rows.length; i += 1) {
    const step = Math.hypot(Number(rows[i].x) - Number(rows[i - 1].x), Number(rows[i].z) - Number(rows[i - 1].z));
    moveDistance += Number.isFinite(step) ? step : 0;
    maxStep = Math.max(maxStep, Number.isFinite(step) ? step : 0);
  }
  const actions = [...new Set(rows.map((r) => r.action?.method ?? r.action?.kind).filter(Boolean))];
  const decisions = [...new Set(rows.map((r) => r.decision).filter(Boolean))];
  const states = [...new Set(rows.map((r) => r.treeState).filter(Boolean))];
  const hasAction = rows.some((r) => Boolean(r.action));
  const active = rows.length >= 2 && (moveDistance >= 0.6 || hasAction) && (decisions.length > 0 || states.length > 0 || hasAction);
  return {
    officerId: entryId,
    inZoneSamples: rows.length,
    moveDistance: +moveDistance.toFixed(2),
    maxStep: +maxStep.toFixed(2),
    actions,
    decisions,
    states,
    hasAction,
    active,
    rows: rows.slice(0, 120),
  };
}
export function summarizeOfficerArrival(entry, samples, rootZone, baseline) {
  const id = entry?.id ?? null;
  if (!id) return { id: null, entered: false, entry: null, timeline: null, inZoneSamples: 0 };
  const inZone = (samples ?? []).filter((s) => (s.officers ?? []).some((o) => String(o.id ?? o.botId ?? "") === id && officerInZone(rootZone, o)));
  const outsideBefore = (samples ?? []).filter((s) => entry.mono != null && s.mono < entry.mono
    && (s.officers ?? []).some((o) => String(o.id ?? o.botId ?? "") === id && !officerInZone(rootZone, o)));
  return {
    id, entered: true, entry, inZoneSamples: inZone.length, outsideBefore: outsideBefore.length,
    baselineId: baseline?.officers?.some((o) => String(o.id ?? o.botId ?? "") === String(id)) === true,
    timeline: summarizeOfficerTimeline(samples, id)[0] ?? null,
  };
}

export function summarizeCameraFeedback(baselineCamera, samples, cameraId) {
  return analyzeCameraSamples(samples, cameraId, baselineCamera);
}

export async function readAlarmBaseline(page) {
  return readAlarmSnapshot(page);
}

export async function readWantedUi(page) {
  return page.evaluate(() => {
    const visible = (el) => Boolean(el && !el.hidden && el.getClientRects().length > 0 && (typeof el.checkVisibility !== "function" || el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })));
    const el = document.querySelector('[data-rn-component="task-list"] [data-chip="city_wanted"]');
    return el && visible(el) ? { visible: true, text: String(el.innerText ?? el.textContent ?? "").replace(/\s+/g, " ").trim() } : { visible: false, text: "" };
  }).catch(() => ({ visible: false, text: "" }));
}

export async function readPlayerId(page) {
  return page.evaluate(() => {
    const l = window.__game?.loc;
    const p = l?.player ?? null;
    return p?.id ?? null;
  }).catch(() => null);
}


/** Setup-only hidden stand outside the panel reach so the world menu is not shown. */
export async function preparePanelHiddenStand(page, panel, { computed, minDistance = 4.5 } = {}) {
  if (!computed?.stand) return { ok: false, reason: "stand-missing" };
  const found = await page.evaluate(({ anchor, stand, minD }) => {
    const loc = window.__game?.loc;
    const grid = loc?.grid;
    if (!loc || !grid) return { ok: false, reason: "no-scene" };
    // 联机客户端 loc.walkMesh() 为空（Miami 无 navDoors），loc.standable 会回退到 1×1 占位 nav 恒 false，
    // 因此不能用 loc.standable；改用产品支撑面 + 胶囊碰撞 oracle（与 computeStand 一致）。
    const px = Number(anchor.x); const pz = Number(anchor.z);
    const sx = Number(stand.x); const sz = Number(stand.z); const sy = Number(stand.y);
    const dx = sx - px; const dz = sz - pz; const len = Math.hypot(dx, dz) || 1;
    const baseAngle = Math.atan2(dx / len, dz / len);
    const refY = Number.isFinite(Number(anchor.y)) ? Number(anchor.y) : (Number.isFinite(Number(sy)) ? Number(sy) : 0.15);
    const waterY = Number.isFinite(loc.def?.waterY) ? Number(loc.def.waterY) : -Infinity;
    const mesh = typeof loc.walkMesh === "function" ? loc.walkMesh() : null;
    const player = loc.player;
    const livePanel = loc.getInter?.(anchor.id) ?? null;
    let reach = Number(anchor.radius) || 1.6;
    try { if (livePanel && typeof loc.interactRadius === "function" && player) reach = Number(loc.interactRadius(player, livePanel)) || reach; } catch { /* keep manifest radius */ }
    const needDist = Math.max(minD, reach + 1.5);
    const offsets = [];
    for (let k = 0; k <= 12; k += 1) {
      if (k === 0) offsets.push(0);
      else { offsets.push((k * Math.PI) / 12); offsets.push(-(k * Math.PI) / 12); }
    }
    const dists = [needDist, needDist + 0.5, needDist + 1.0, needDist + 1.5, needDist + 2.5, Math.max(4.0, needDist - 0.5)];
    const tried = [];
    for (const dist of dists) {
      for (const off of offsets) {
        const angle = baseAngle + off;
        const x = px + Math.sin(angle) * dist;
        const z = pz + Math.cos(angle) * dist;
        let y = null;
        try { y = grid.supportY ? grid.supportY(x, z, 0.28, refY, 0.35) : grid.groundAt?.(x, z); } catch { y = null; }
        if (!Number.isFinite(Number(y))) { tried.push({ x: +x.toFixed(2), z: +z.toFixed(2), reason: "no-support" }); continue; }
        y = Number(y);
        if (y <= waterY + 0.05) { tried.push({ x: +x.toFixed(2), z: +z.toFixed(2), reason: "water" }); continue; }
        if (Math.abs(y - refY) > 2.2) { tried.push({ x: +x.toFixed(2), z: +z.toFixed(2), reason: "floor-diff" }); continue; }
        let blocked = false;
        try {
          blocked = Boolean(grid.circleBlocked?.(x, z, 0.35, y + 0.05))
            || Boolean(grid.resolveCircle?.({ x, z }, 0.35, y + 0.05, y + 1.6));
        } catch { blocked = true; }
        if (blocked) { tried.push({ x: +x.toFixed(2), z: +z.toFixed(2), reason: "blocked" }); continue; }
        if (mesh && typeof loc.standable === "function") {
          let okMesh = false;
          try { okMesh = loc.standable(x, z, y); } catch { okMesh = false; }
          if (!okMesh) { tried.push({ x: +x.toFixed(2), z: +z.toFixed(2), reason: "not-on-mesh" }); continue; }
        }
        return { ok: true, point: { x: +x.toFixed(2), y: +y.toFixed(2), z: +z.toFixed(2) }, distance: +dist.toFixed(2), reach: +reach.toFixed(2), tried: tried.slice(0, 8) };
      }
    }
    return { ok: false, reason: "no-hidden-stand", tried: tried.slice(0, 12) };
  }, { anchor: panel, stand: computed.stand, minD: minDistance }).catch(() => ({ ok: false, reason: "eval-error" }));
  if (!found.ok) return found;
  const tp = await tpToPoint(page, found.point, { tolX: 0.35, tolZ: 0.35, tolY: 0.6 });
  if (!tp.ok) return { ok: false, reason: `tp:${tp.reason}`, point: found.point, tp };
  return { ok: true, point: found.point, distance: found.distance, reach: found.reach, tp };
}

/** Read persistent (non-world-menu, non-toast) HUD text claiming building security is disabled. */
export async function readPersistentSecurityUi(page) {
  return page.evaluate(() => {
    const visible = (el) => Boolean(el && !el.hidden && el.getClientRects().length > 0 && (typeof el.checkVisibility !== "function" || el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })));
    const tx = (el) => String(el?.innerText ?? el?.textContent ?? "").replace(/\s+/g, " ").trim();
    const matches = [];
    const els = [...document.querySelectorAll("body *")];
    for (const el of els) {
      if (!visible(el)) continue;
      if (el.closest('[data-rn-component="interaction-menu"], .rn-pc-interaction, .hud-prompt, .hud-prompt-slot, .rn-pc-interaction-group, .world-menu, [data-rn-component="toast-stack"], .hud-toasts, [data-rn-component="alert-banner-stack"]')) continue;
      const text = tx(el);
      if (!text || text.length > 240) continue;
      if (/(安防|安保|警报)[^。；，]{0,10}(已关闭|已停用|关闭中|停用)/.test(text)) {
        matches.push({ tag: el.tagName, cls: String(el.className ?? "").slice(0, 80), text });
      }
    }
    const unique = [];
    const seen = new Set();
    for (const m of matches) {
      if (seen.has(m.text)) continue;
      seen.add(m.text);
      unique.push(m);
    }
    return {
      visible: unique.length > 0,
      matches: unique.slice(0, 8),
      alarmBannerVisible: [...document.querySelectorAll("[data-rn-component='alert-banner-stack'] .rn-pc-alert-alarm")]
        .filter((el) => !el.classList.contains("rn-pc-alert-cam-heat") && visible(el)).length,
    };
  }).catch(() => ({ visible: false, matches: [], alarmBannerTexts: [], alarmBannerVisible: 0 }));
}

export async function planCameraVision(page, camera, { indoor = true } = {}) {
  const rangeM = indoor ? 28 : 8;
  const coneCos = indoor ? 0.258819 : 0.642788;
  return findCameraApproach(page, camera, { rangeM, coneCos });
}

/**
 * Find a standable inside-cone point and an outside-cone point in the same room,
 * connected by a collision-free straight walk (conservative 7.5m / 100° cone).
 */
export async function findCameraApproach(page, camera, { rangeM = 7.5, coneCos = 0.642788 } = {}) {
  return page.evaluate(({ cam, rangeM: range, coneCos: cone }) => {
    const l = window.__game?.loc;
    const grid = l?.grid;
    if (!l || !grid) return { ok: false, reason: "no-scene" };
    const camX = Number(cam.x); const camY = Number(cam.y); const camZ = Number(cam.z);
    const yaw = Number(cam.yaw ?? 0); const pitch = Number(cam.pitch ?? 15 * Math.PI / 180);
    const cosP = Math.cos(pitch); const sinP = Math.sin(pitch);
    const groundAt = (x, z) => { try { const gy = Number(grid.groundAt(x, z)); return Number.isFinite(gy) ? gy : null; } catch { return null; } };
    // 联机客户端 Miami walkMesh 为空，loc.standable 回退 1×1 占位 nav 恒 false；有 walkMesh 时才用它，否则用胶囊碰撞 + 支撑面/水体判据。
    const mesh = typeof l.walkMesh === "function" ? l.walkMesh() : null;
    const waterY = Number.isFinite(l.def?.waterY) ? l.def.waterY : -Infinity;
    const standable = (x, z, y) => {
      if (!Number.isFinite(Number(y)) || Number(y) <= waterY + 0.05) return false;
      if (mesh && typeof l.standable === "function") {
        try { if (!l.standable(x, z, Number(y))) return false; } catch { return false; }
      }
      try {
        if (typeof grid.resolveCircle === "function" && grid.resolveCircle({ x, z }, 0.35, Number(y) + 0.05, Number(y) + 1.6)) return false;
      } catch { return false; }
      return true;
    };
    const blocked = (x, z, y) => { try { return typeof grid.circleBlocked === "function" ? grid.circleBlocked(x, z, 0.35, y + 0.05) : false; } catch { return true; } };
    const geometry = (x, y, z) => {
      const dx = x - camX; const dy = (y + 1.2) - camY; const dz = z - camZ;
      const dist = Math.hypot(dx, dy, dz);
      if (!(dist > 0.5) || dist >= range) return { inCone: false, dist, dot: 0 };
      const dot = (dx * Math.sin(yaw) * cosP + dz * Math.cos(yaw) * cosP - dy * sinP) / dist;
      return { inCone: dot > cone, dist, dot };
    };
    const lineClear = (a, b) => {
      const dist = Math.hypot(b.x - a.x, b.z - a.z);
      if (dist < 1.2 || dist > 6.5) return false;
      if (Math.abs(Number(a.y) - Number(b.y)) > 0.45) return false;
      const steps = Math.max(2, Math.ceil(dist / 0.25));
      for (let i = 0; i <= steps; i += 1) {
        const t = i / steps;
        const x = a.x + (b.x - a.x) * t;
        const y = a.y + (b.y - a.y) * t;
        const z = a.z + (b.z - a.z) * t;
        if (blocked(x, z, y)) return false;
      }
      if (typeof grid.clear === "function") {
        if (!grid.clear(a.x, a.y + 1.0, a.z, b.x, b.y + 1.0, b.z)) return false;
      }
      return true;
    };
    const inside = [];
    const outside = [];
    for (let di = -12; di <= 12; di += 1) {
      for (let dj = -12; dj <= 12; dj += 1) {
        const x = camX + di * 0.55;
        const z = camZ + dj * 0.55;
        const horizontal = Math.hypot(x - camX, z - camZ);
        if (horizontal < 1.2 || horizontal > range + 2) continue;
        const gy = groundAt(x, z);
        if (gy === null) continue;
        if (!standable(x, z, gy) || blocked(x, z, gy)) continue;
        const pt = { x: +x.toFixed(2), y: +gy.toFixed(2), z: +z.toFixed(2) };
        const geo = geometry(x, gy, z);
        if (geo.inCone) {
          const clear = typeof grid.clear === "function" ? grid.clear(camX, camY, camZ, x, gy + 1.2, z) : true;
          if (clear) inside.push({ ...pt, dist: geo.dist, dot: geo.dot });
        } else if (geo.dist <= range - 0.3) {
          outside.push({ ...pt, dist: geo.dist, dot: geo.dot });
        }
      }
    }
    if (!inside.length || !outside.length) return { ok: false, reason: `points-missing:${inside.length}/${outside.length}` };
    for (const inn of inside) {
      let best = null;
      for (const out of outside) {
        const d = Math.hypot(inn.x - out.x, inn.z - out.z);
        if (d < 1.5) continue;
        if (!lineClear(out, inn)) continue;
        if (!best || d < best.d) best = { inside: inn, outside: out, d: +d.toFixed(2) };
      }
      if (best) return { ok: true, ...best, profile: "conservative-7.5m-100deg" };
    }
    return { ok: false, reason: "no-collision-free-pair" };
  }, { cam: camera, rangeM, coneCos }).catch(() => ({ ok: false, reason: "eval-error" }));
}

export function analyzeCameraSamples(samples, cameraId, baselineCamera = null) {
  const rows = [];
  for (const sample of samples ?? []) {
    const cam = (sample.cameras ?? []).find((item) => String(item.id) === String(cameraId));
    if (!cam) continue;
    rows.push({
      mono: sample.mono,
      heat: Number(cam.heat ?? 0),
      detected: cam.detected === true,
      alerting: cam.alerting === true,
      yaw: Number(cam.yaw ?? 0),
      pitch: Number(cam.pitch ?? 0),
      cameraHeat: Number(sample.cameraHeat ?? 0),
      camVisible: sample.camVisible === true,
      camLabel: sample.camLabel ?? null,
    });
  }
  const baseYaw = Number(baselineCamera?.yaw ?? rows[0]?.yaw ?? 0);
  const basePitch = Number(baselineCamera?.pitch ?? rows[0]?.pitch ?? 0);
  const maxHeat = rows.reduce((m, r) => Math.max(m, r.heat), 0);
  const maxCameraHeat = rows.reduce((m, r) => Math.max(m, r.cameraHeat), 0);
  const yawDelta = rows.reduce((m, r) => Math.max(m, Math.abs(r.yaw - baseYaw)), 0);
  const pitchDelta = rows.reduce((m, r) => Math.max(m, Math.abs(r.pitch - basePitch)), 0);
  return {
    sampleCount: rows.length, maxHeat, maxCameraHeat,
    maxDetected: rows.some((r) => r.detected), maxAlerting: rows.some((r) => r.alerting),
    yawDelta: +yawDelta.toFixed(4), pitchDelta: +pitchDelta.toFixed(4),
    turned: yawDelta > 0.02,
    disabledDroop: pitchDelta > 0.3 && yawDelta < 0.02,
    feedbackObserved: maxHeat > 0 || maxCameraHeat > 0 || rows.some((r) => r.detected || r.alerting),
    rows: rows.slice(0, 60),
  };
}

export function analyzeGroupSamples(samples, alarmIds, zones = null) {
  const rows = [];
  let firstAlarm = null;
  let firstHud = null;
  const seenSources = [];
  const seenKeys = new Set();
  for (const sample of samples ?? []) {
    const phases = phasesOf(sample.sources ?? [], alarmIds, zones);
    const row = {
      mono: sample.mono,
      pending: phases.pending,
      ringing: phases.ringing,
      total: phases.total,
      hudBars: Number(sample.alarmBars ?? 0),
      camHeatBars: Number(sample.camHeatBars ?? 0),
      alarmPendingSec: Number(sample.alarmPending ?? 0),
      alarmVisible: sample.alarmVisible === true,
      alarmLabel: sample.alarmLabel ?? null,
    };
    rows.push(row);
    if (!firstAlarm && phases.total > 0) firstAlarm = { mono: sample.mono, phase: phases.pending > 0 ? "pending" : "ringing", row };
    if (!firstHud && (row.hudBars > 0 || row.alarmVisible)) firstHud = { mono: sample.mono, row };
    for (const src of phases.sources) {
      const key = `${src.id ?? src.alarmId ?? src.sourceId ?? ""}|${src.phase ?? ""}|${src.kind ?? ""}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      seenSources.push({ firstMono: sample.mono, id: src.id ?? null, phase: src.phase ?? null, kind: src.kind ?? null, sourceId: src.sourceId ?? null, source: src.source ?? null });
    }
  }
  const maxPending = rows.reduce((m, r) => Math.max(m, r.pending), 0);
  const maxRinging = rows.reduce((m, r) => Math.max(m, r.ringing), 0);
  const maxAlarmBars = rows.reduce((m, r) => Math.max(m, r.hudBars), 0);
  const maxCamHeatBars = rows.reduce((m, r) => Math.max(m, r.camHeatBars), 0);
  return {
    sampleCount: rows.length, maxPending, maxRinging, maxAlarmBars, maxCamHeatBars,
    anyTargetAlarm: maxPending > 0 || maxRinging > 0,
    anyHudAlarm: maxAlarmBars > 0,
    firstAlarm, firstHud, seenSources, rows: rows.slice(0, 120),
  };
}

export function analyzeRepairAttempts(samples, panelId) {
  const byOfficer = new Map();
  const attempts = [];
  for (const sample of samples ?? []) {
    for (const officer of sample.officers ?? []) {
      const id = String(officer?.id ?? officer?.botId ?? "");
      if (!id) continue;
      if (!byOfficer.has(id)) byOfficer.set(id, { id, samples: 0, firstMono: sample.mono, lastMono: sample.mono, maxMove: 0, lastX: null, lastZ: null });
      const rec = byOfficer.get(id);
      rec.samples += 1;
      rec.lastMono = sample.mono;
      if (Number.isFinite(Number(officer.x)) && Number.isFinite(Number(officer.z))) {
        if (rec.lastX !== null && rec.lastZ !== null) rec.maxMove = Math.max(rec.maxMove, Math.hypot(Number(officer.x) - rec.lastX, Number(officer.z) - rec.lastZ));
        rec.lastX = Number(officer.x); rec.lastZ = Number(officer.z);
      }
      const action = officer.action ?? null;
      const targetsPanel = String(officer.bbPanelId ?? "") === String(panelId)
        || String(action?.targetId ?? "") === String(panelId)
        || String(action?.itId ?? "") === String(panelId);
      const repairAction = action?.method === "repair" || /修复/.test(String(action?.label ?? ""));
      if (targetsPanel || repairAction) {
        attempts.push({
          officerId: id, mono: sample.mono, bbPanelId: officer.bbPanelId ?? null,
          decision: officer.decision ?? null, treeState: officer.treeState ?? null,
          action: action ? { kind: action.kind ?? null, method: action.method ?? null, label: action.label ?? null, dur: action.dur ?? null, t: action.t ?? null, targetId: action.targetId ?? null } : null,
          targetsPanel, repairAction,
          x: officer.x ?? null, z: officer.z ?? null,
        });
      }
    }
  }
  return {
    attempted: attempts.length > 0,
    targeted: attempts.some((a) => a.targetsPanel),
    repairActionSamples: attempts.filter((a) => a.repairAction).length,
    officerIds: [...new Set(attempts.map((a) => a.officerId))],
    samples: attempts.slice(0, 80),
    officers: [...byOfficer.values()],
  };
}

export async function readBuildingCycle(page, rootId) {
  return page.evaluate((root) => {
    const g = window.__game;
    const city = g?.s?.sys?.city;
    const cycles = city?.buildings ?? null;
    const cycle = cycles && root ? cycles[String(root)] ?? cycles[`building:${root}`] ?? null : null;
    return {
      clockH: Number.isFinite(Number(g?.clockH)) ? Number(g.clockH) : null,
      rootId: root ?? null,
      cycle: cycle ? { leftSec: Number(cycle.leftSec ?? 0), resetAt: cycle.resetAt ?? null, prolongs: cycle.prolongs ?? 0, alarmed: cycle.alarmed ?? null } : null,
      buildingKeys: cycles ? Object.keys(cycles) : [],
    };
  }, rootId).catch(() => null);
}

/** Setup-only: find a fresh container whose legal stand is covered by a same-store camera. */
export async function prepareCoveredContainer(page, store, { maxTries = 4 } = {}) {
  const candidates = [];
  for (const container of (store?.containers ?? []).slice(0, 10)) {
    const target = { id: container.id, label: container.label, x: container.x, y: container.y, z: container.z, radius: container.radius };
    update: {
      const live = await waitLiveInter(page, container.id, { timeoutMs: 1_500 });
      if (!live) break update;
    }
    const computed = await computeStand(page, target, {
      dists: [1.2, 1.1, 1.3, 1.4, 1.5],
      degOffsets: [0, 20, -20, 40, -40, 60, -60, 90, -90, 120, -120, 150, -150, 180],
      bodyRadius: 0.4,
      npcBodyRadius: 0.45,
    }).catch(() => ({ candidates: [] }));
    for (const stand of (computed?.candidates ?? []).filter((c) => c.ok)) {
      let best = null;
      for (const camera of store.cameras ?? []) {
        const geo = cameraGeometry(camera, { x: Number(stand.x), y: Number(stand.y) + 1.2, z: Number(stand.z) }, { indoor: true });
        if (!geo.ok || !geo.inCone) continue;
        const clear = await page.evaluate(({ cam, pt }) => {
          const grid = window.__game?.loc?.grid;
          if (!grid?.clear) return false;
          return Boolean(grid.clear(cam.x, cam.y, cam.z, pt.x, pt.y, pt.z));
        }, { cam: camera, pt: { x: Number(stand.x), y: Number(stand.y) + 1.2, z: Number(stand.z) } }).catch(() => false);
        if (!clear) continue;
        if (!best || geo.dot > best.geo.dot) best = { camera, geo, stand };
      }
      if (best) candidates.push({ container, stand: best.stand, camera: best.camera, geo: best.geo });
    }
  }
  candidates.sort((a, b) => Number(b.geo.dot) - Number(a.geo.dot) || Math.hypot(a.stand.x - a.camera.x, a.stand.z - a.camera.z) - Math.hypot(b.stand.x - b.camera.x, b.stand.z - b.camera.z));
  for (const candidate of candidates.slice(0, maxTries)) {
    const prepared = await prepareContainerStand(page, candidate.container, { standOverride: candidate.stand });
    if (!prepared.ok) continue;
    const deadline = Date.now() + 2_500;
    let camera = null;
    let snapshot = null;
    while (Date.now() < deadline) {
      camera = (await readCameraSnapshot(page)).find((item) => item.id === candidate.camera.id) ?? null;
      snapshot = await readAlarmSnapshot(page);
      if ((camera?.heat ?? 0) > 0 || (snapshot?.run?.cameraHeat ?? 0) > 0) break;
      await page.waitForTimeout(200);
    }
    const seen = Boolean((camera?.heat ?? 0) > 0 || (snapshot?.run?.cameraHeat ?? 0) > 0);
    if (seen) return { ok: true, ...candidate, prepared, cameraAfter: camera, cameraHeatAfter: snapshot?.run?.cameraHeat ?? 0 };
  }
  return { ok: false, reason: "no-camera-covered-container-stand", candidates: candidates.length };
}
export async function readPanelState(page, id) {
  return readSecurityPanel(page, id);
}

export async function readSecuritySummary(page) {
  return readAlarmSnapshot(page);
}

export { readSecurityMenuDetail, readAlarmSnapshot, readAlarmObserver, observeWindow, observerGap, listSecurityCameras, readCameraSnapshot, readOfficerSnapshot, readZoneGraph, inTurnedZone, zoneRootOf, sourcesForGroup, phasesOf, cameraGeometry, summarizeOfficerTimeline } from "./security-observe.mjs";
export { waitLiveInter, readLootState, visibleCount };
/** Read target-group phase counts plus HUD bars and wanted state in one snapshot. */
export async function readGroupCounts(page, alarmIds, zones = null) {
  const [snapshot, wantedUi] = await Promise.all([readAlarmSnapshot(page), readWantedUi(page)]);
  const phases = phasesOf(snapshot?.sources ?? [], alarmIds, zones);
  return {
    snapshot, pending: phases.pending, ringing: phases.ringing, total: phases.total, sources: phases.sources,
    hudBars: Number(snapshot?.hudCounts?.alarmBars ?? 0), camHeatBars: Number(snapshot?.hudCounts?.camHeatBars ?? 0),
    wanted: Number(snapshot?.run?.wanted ?? 0), level: Number(snapshot?.run?.level ?? 0),
    points: Number(snapshot?.run?.points ?? 0), wantedChip: snapshot?.chips?.wanted ?? null, wantedUi,
  };
}

/** Poll merged target-group sources until ringing is observed. */
export async function waitGroupRinging(page, alarmIds, zones = null, { timeoutMs = 18_000, pollMs = 200 } = {}) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    const current = await readGroupCounts(page, alarmIds, zones).catch(() => null);
    if (current) last = current;
    if (Number(last?.ringing ?? 0) > 0) return { ok: true, ms: Date.now() - started, ...last };
    await page.waitForTimeout(pollMs);
  }
  return { ok: false, ms: Date.now() - started, reason: "no-target-ringing", ...(last ?? {}) };
}

/** Read panel, alarm snapshot, building cycle, and live officers together for a bounded repair/state watch. */
export async function readRepairWatch(page, panelId, rootId = null) {
  const [panel, snapshot, cycle, officers] = await Promise.all([
    readSecurityPanel(page, panelId), readAlarmSnapshot(page), readBuildingCycle(page, rootId), readOfficerSnapshot(page),
  ]);
  return { panel, snapshot, cycle, officers: Array.isArray(officers) ? officers : [] };
}

/** First newly-entering officer plus its in-zone activity evidence (same officer ID). */
export function firstActivityOfficer(samples, rootZone, baselineIds = []) {
  const entry = firstOfficerEntry(samples, rootZone, baselineIds);
  if (!entry) return { entry: null, activity: null };
  return { entry, activity: officerActivitySummary(entry, samples, rootZone) };
}

/** Summarize target-group phases inside an explicit page-clock window. */
export function alarmWindowSummary(samples, alarmIds, zones = null, startMono = null, endMono = null, maxGapMs = 1_200) {
  const inWindow = Number.isFinite(startMono) && Number.isFinite(endMono)
    ? (samples ?? []).filter((sample) => Number.isFinite(sample?.mono) && sample.mono >= startMono && sample.mono <= endMono) : (samples ?? []);
  return { ...analyzeGroupSamples(inWindow, alarmIds, zones), window: Number.isFinite(startMono) && Number.isFinite(endMono) ? observerGap(samples, startMono, endMono, maxGapMs) : null };
}

/** First target-group phase observed in a sample series. */
export function firstGroupPhase(samples, alarmIds, zones = null) {
  const analysis = analyzeGroupSamples(samples, alarmIds, zones);
  return { analysis, phase: analysis.firstAlarm?.phase ?? null, firstAlarm: analysis.firstAlarm ?? null };
}

/** Setup-only: first real search to establish a natural target-group alarm and preserve its observer baseline. */
export async function prepareGroupAlarmViaSearch(page, store, { testInfo = null, rowId = "security" } = {}) {
  const started = await startObservation(page);
  if (!started.ok) return { ok: false, reason: started.reason ?? "observer-unavailable", started };
  const covered = await planCoveredContainer(page, store, { indoor: true }).catch(() => null);
  const container = covered?.container ?? store?.containers?.[0] ?? null;
  if (!container) return { ok: false, reason: "no-fresh-container", started };
  let search = null;
  if (covered) {
    const prep = await prepareContainerStand(page, container, { standOverride: covered.stand });
    if (!prep.ok) return { ok: false, reason: `first-stand:${prep.reason ?? "stand-failed"}`, started, containerId: container.id, covered };
    const raw = await searchFreshContainer(page, container, { reason: `${rowId}-first-search`, testInfo });
    search = { ...raw, prep };
  } else {
    search = await runSecuritySearch(page, container, { reason: `${rowId}-first-search`, testInfo });
  }
  const summary = summarizeSearch(search);
  await closeSearchUi(page);
  if (!summary.ok) return { ok: false, reason: `first-search:${summary.reason ?? "incomplete"}`, search: summary, started, containerId: container.id, covered };
  const alarmIds = [store.panel.alarmId, store.panel.zone].filter(Boolean);
  const alarm = await waitForAlarm(page, (snap) => {
    const group = phasesOf(snap?.sources ?? [], alarmIds, store.zones);
    return group.pending + group.ringing > 0;
  }, { timeoutMs: 15_000, pollMs: 200 });
  const phases = phasesOf(alarm.state?.sources ?? [], alarmIds, store.zones);
  return {
    ok: Boolean(alarm.ok), reason: alarm.ok ? null : "no-target-alarm-after-search", primed: true,
    containerId: container.id, containerLabel: container.label ?? null, cameraId: covered?.camera?.id ?? null,
    coverStand: covered?.stand ?? null, coverGeo: covered?.geo ?? null,
    search: summary, waitedMs: alarm.ms, alarmIds, phases, snapshot: alarm.state, baseline: started.baseline, startMono: started.startMono,
  };
}

/** Read-only: pick a fresh same-store container whose legal stand is covered by a working camera (never waits for heat). */
export async function planCoveredContainer(page, store, { indoor = true } = {}) {
  const candidates = [];
  for (const container of (store?.containers ?? []).slice(0, 12)) {
    const planned = await planContainerStands(page, container, { distance: 1.2 }).catch(() => ({ ok: false, candidates: [] }));
    for (const stand of (planned?.candidates ?? []).slice(0, 16)) {
      let best = null;
      for (const camera of store.cameras ?? []) {
        const pt = { x: Number(stand.x), y: Number(stand.y) + 1.2, z: Number(stand.z) };
        const geo = cameraGeometry(camera, pt, { indoor });
        if (!geo.ok || !geo.inCone) continue;
        const clear = await page.evaluate(({ cam, p }) => {
          const grid = window.__game?.loc?.grid;
          if (!grid?.clear) return false;
          return Boolean(grid.clear(cam.x, cam.y, cam.z, p.x, p.y, p.z));
        }, { cam: camera, p: pt }).catch(() => false);
        if (!clear) continue;
        if (!best || geo.dot > best.geo.dot) best = { camera, geo, stand };
      }
      if (best) candidates.push({ container, stand: best.stand, camera: best.camera, geo: best.geo });
    }
  }
  candidates.sort((a, b) => Number(b.geo.dot) - Number(a.geo.dot)
    || Math.hypot(a.stand.x - a.camera.x, a.stand.z - a.camera.z) - Math.hypot(b.stand.x - b.camera.x, b.stand.z - b.camera.z));
  return candidates[0] ?? null;
}
import { humanStepName, humanStepMessage } from "./step-text.mjs";
