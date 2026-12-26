import { readRoute } from "./travel.mjs";
import { proxyAvailable, proxyTeleport, looksLikeGmPermissionError } from "./gm-proxy.mjs";
import { readSessionBundle, ensureRealmViaApi, gotoRealmResume } from "./session.mjs";
import { loadEnv } from "../env.mjs";
import { randomUUID } from "node:crypto";

/** 已移除旧的假 loading UI 兜底；保留旧报告字段兼容，固定返回 0。 */
let fakeLoadingHidden = 0;
export function getFakeLoadingCount() { return fakeLoadingHidden; }

export const ROUTE_HEARTBEAT_INTERVAL_MS = 10_000;
export const ROUTE_HEARTBEAT_LEASE_MS = ROUTE_HEARTBEAT_INTERVAL_MS * 3;
const RUNTIME_PROBE_TIMEOUT_MS = Number(process.env.RN_RUNTIME_PROBE_TIMEOUT_MS || 8_000);

// 只接受产品已知的路由状态；错误对象或未知状态不能无限续租。
const ROUTE_HEARTBEAT_STATUSES = new Set(["map", "waiting", "seated", "active"]);

async function withinLease(operation, remainingMs, fallback) {
  let timer;
  try {
    return await Promise.race([
      operation(),
      new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), Math.max(1, remainingMs)); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function publicRoute(route) {
  if (!route || typeof route !== "object") return { status: null, reason: "invalid-route-response" };
  return {
    status: typeof route.status === "string" ? route.status : null,
    scene: typeof route.scene === "string" ? route.scene : null,
    next: route.next ? { scene: route.next.scene ?? null, location: route.next.location ?? null } : null,
    reason: route.reason ?? null,
  };
}

// 页面主线程加载卡顿时，用已核对的会话直接请求只读 route.view，避免误判服务端失联。
export async function readRouteOutOfPage(expectedOpenid) {
  const bundle = readSessionBundle();
  if (!bundle?.token || !expectedOpenid || bundle.openid !== expectedOpenid || !bundle.realm || !bundle.epoch)
    return { status: null, reason: "route-fallback-session-mismatch" };
  try {
    const response = await fetch(new URL("/api/realm/route.view", loadEnv().origin), {
      method: "POST", signal: AbortSignal.timeout(5_000),
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${bundle.token}` },
      body: JSON.stringify({ realm_id: String(bundle.realm), cycle_epoch: Number(bundle.epoch), op_id: randomUUID() }),
    });
    const payload = await response.json();
    if (!response.ok || (payload.code != null && Number(payload.code) !== 0)) return { status: null, reason: `route-fallback-http-${response.status}` };
    return publicRoute(payload.data ?? payload);
  } catch (err) {
    return { status: null, reason: `route-fallback-${err?.name ?? "error"}` };
  }
}

export function renewPlaywrightTimeout(testInfo, leaseMs = ROUTE_HEARTBEAT_LEASE_MS) {
  const beforeMs = Number(testInfo?.timeout);
  if (typeof testInfo?.setTimeout !== "function" || !Number.isFinite(beforeMs) || beforeMs <= 0) {
    return { renewed: false, timeoutMs: Number.isFinite(beforeMs) ? beforeMs : null };
  }
  const timeoutMs = beforeMs + leaseMs;
  testInfo.setTimeout(timeoutMs);
  return { renewed: true, previousTimeoutMs: beforeMs, timeoutMs };
}

/** 读取游戏运行态与 Lobby `route.view` API；不以 loading/HUD DOM 判定就绪。 */
export async function readSceneLoadState(page, { includeRoute = true } = {}) {
  const runtime = await page.evaluate(() => {
    const g = window.__game;
    const l = g?.loc;
    const p = l?.player;
    const bodyText = (document.body?.innerText || "").replace(/\s+/g, " ");
    const loadError = !l && !g?.link?.downstream
      ? ((bodyText.match(/Pending scene deltas exceeded limit during level load|连接失败[^\n]{0,80}|场景握手超时[^\n]{0,40}|场景连接失败[^\n]{0,40}/) || [])[0] || "").trim().slice(0, 140)
      : "";
    return {
      loadError,
      locId: l?.def?.id ?? null,
      locName: l?.def?.name ?? null,
      hasGame: Boolean(g),
      hasServer: Boolean(g?.hasServer ?? g?.link?.g?.hasServer),
      downstream: Boolean(g?.link?.downstream),
      clientLoading: typeof g?.link?.downstream?.loading === "boolean" ? g.link.downstream.loading : null,
      realm: g?.link?.view?.realm ?? g?.realm?.realm ?? null,
      epoch: g?.link?.view?.epoch ?? g?.realm?.epoch ?? null,
      scene: g?.link?.view?.scene ?? g?.realm?.scene ?? null,
      pendingH: Number(g?.pendingH ?? 0),
      playerReady: Boolean(p?.alive && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)),
      hasPlayer: Boolean(p),
      alive: p?.alive ?? null,
      gridReady: Boolean(l?.grid && Number(l.grid.cols) > 0 && Number(l.grid.rows) > 0),
      pos: p ? { x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2) } : null,
      swimming: Boolean(p?.swimming),
      vehicle: Boolean(p?.vehicle),
      grounded: p?.grounded ?? null,
    };
  }).catch(() => null);
  if (!runtime) return null;
  return { ...runtime, route: includeRoute ? publicRoute(await readRoute(page)) : null };
}

/** 由 route.view 与游戏运行态推导就绪条件；DOM/CSS 不作判据。 */
export function sceneReadyReasons(sample, locId = null, { requireGrid = false } = {}) {
  if (!sample) return ["no-sample"];
  const reasons = [];
  if (!sample.hasGame) reasons.push("no-game-runtime");
  if (sample.loadError) reasons.push("load-error");
  if (!sample.hasServer) reasons.push("no-server");
  const introPrison = sample.locId === "prison" && sample.downstream && (!sample.realm || sample.realm === "intro");
  if (!introPrison && !sample.route?.status) reasons.push(`route-view-unavailable:${sample.route?.reason ?? "no-status"}`);
  else if (!introPrison && sample.route?.status !== "active") reasons.push(`route=${sample.route?.status ?? "unknown"}`);
  if (sample.route?.status === "active" && !sample.downstream) reasons.push("no-downstream");
  if (sample.clientLoading !== false) reasons.push(sample.clientLoading === true ? "client-loading" : "client-loading-unknown");
  if (!sample.playerReady) reasons.push("player-not-ready");
  if (requireGrid && !sample.gridReady) reasons.push("grid-not-ready");
  if (locId && sample.locId !== locId) reasons.push(`loc-mismatch:${sample.locId}`);
  return reasons;
}

export async function waitSceneReady(page, {
  locId = null,
  stableMs = 1_200,
  pollMs = 1_000,
  heartbeatMs = ROUTE_HEARTBEAT_INTERVAL_MS,
  leaseMs = ROUTE_HEARTBEAT_LEASE_MS,
  requireGrid = false,
  testInfo = null,
  onSample = null,
  onHeartbeat = null,
  routeFallback = null,
} = {}) {
  const started = Date.now();
  let leaseUntil = started + leaseMs;
  let nextRouteAt = started;
  let route = null;
  let routeCheckedAt = null;
  let since = null;
  let last = null;
  let samples = 0;
  let heartbeats = 0;
  let routeCalls = 0;
  const reasonMs = {};
  let lastAt = null;
  let lastReasons = null;
  let lastProgressKey = null;
  let progressChangedAt = started;
  // 卡在 client-loading（服务端场景握手慢/旧席位未释放）：原地 reload 重连，最多 N 次，避免无限续租挂死
  // 实测新 build（2026-12-14）进入 roam/迈阿密 场景完整加载约 78s；阈值必须明显大于正常慢加载，否则会把正常加载误判为卡死反复重启
  const STUCK_MS = Number(process.env.RN_STUCK_LOADING_MS || 150_000);
  const MAX_STUCK_RELOADS = Number(process.env.RN_STUCK_RELOADS || 2);
  let stuckReloads = 0;
  let lastTravelNudgeAt = 0;
  let travelNudges = 0;
  // 兜底：页面掉回主菜单/无 server（resume 失败）时做接口归州+resume 自愈；整体硬上限避免无限续租挂死
  const HARD_MS = Number(process.env.RN_WAIT_SCENE_MAX_MS || 300_000);
  let mainMenuSince = 0;
  let lobbyRecoveries = 0;
  let recoverLoc = null; // 卡加载/自愈前所在场景（locId 为 null 的调用方如 guardMapGate 用它作为重进目标）
  while (true) {
    const runtime = await withinLease(() => readSceneLoadState(page, { includeRoute: false }), Math.min(RUNTIME_PROBE_TIMEOUT_MS, leaseUntil - Date.now()), null);
    samples += 1;
    let now = Date.now();
    let routeChecked = false;
    let routeSource = "page";
    const introRuntime = runtime?.locId === "prison" && runtime.downstream && (!runtime.realm || runtime.realm === "intro");
    // 序章 intro prison 无 route 心跳续租：只要探针能读到运行态就续租（给无头/慢载入留 120s 窗口），
    // 避免加载期被 lease 30s 误判 route-view-heartbeat-expired。
    if (introRuntime) leaseUntil = Math.max(leaseUntil, Date.now() + Math.max(leaseMs, 120_000));
    if (now >= nextRouteAt && !introRuntime) {
      const remaining = leaseUntil - Date.now();
      route = publicRoute(await withinLease(() => readRoute(page), Math.min(RUNTIME_PROBE_TIMEOUT_MS, remaining), { status: null, reason: "route-view-timeout" }));
      if (!ROUTE_HEARTBEAT_STATUSES.has(route?.status) && routeFallback && Date.now() < leaseUntil) {
        route = publicRoute(await withinLease(routeFallback, leaseUntil - Date.now(), { status: null, reason: "route-fallback-timeout" }));
        routeSource = "direct-api";
      }
      now = Date.now();
      routeCalls += 1;
      routeChecked = true;
      routeCheckedAt = now;
      nextRouteAt = now + heartbeatMs;
    }
    const sample = runtime ? { ...runtime, route, routeCheckedAt, routeSource } : null;
    // 兜底：掉回主菜单/无 server（loc=null、hasServer=false、无 realm 连接）→ 接口归州 + goto resume（最多 2 次）
    if (sample && !sample.hasServer && !sample.locId && (sample.route?.status === "map" || !sample.route?.status)) {
      if (!mainMenuSince) mainMenuSince = now;
      if (now - mainMenuSince > 10_000 && lobbyRecoveries < 2) {
        lobbyRecoveries += 1;
        const realmWant = process.env.RN_REALM || loadEnv().RN_REALM || String(sample.realm ?? "") || null;
        console.log(new Date().toISOString(), "[gate] main-menu-recover", JSON.stringify({ n: lobbyRecoveries, realmWant, url: page.url().slice(0, 120) }));
        const rr = await ensureRealmViaApi(page, { realm: realmWant }).catch(() => ({ ok: false }));
        if (rr.intro || rr.code === 32003) {
          const introReason = "novice-realm-empty(intro)";
          return { ready: false, sample, reasons: [introReason], ms: now - started, samples, heartbeats, routeCalls, reasonMs, leaseMs, leaseUntil, fatal: true, fatalReason: introReason };
        }
        if (rr.code === 10003 || /permission|权限/i.test(String(rr.message ?? rr.reason ?? ""))) {
          const permReason = "realm-permission-denied:" + String(rr.code ?? "") + ":" + String(rr.message ?? rr.reason ?? "").slice(0, 120);
          return { ready: false, sample, reasons: [permReason], ms: now - started, samples, heartbeats, routeCalls, reasonMs, leaseMs, leaseUntil, fatal: true, fatalReason: permReason };
        }
        if (rr.ok) await gotoRealmResume(page, { realm: rr.realm, epoch: rr.epoch || 1 }).catch(() => undefined);
        else await page.goto(new URL(page.url()).origin + "/game/", { waitUntil: "domcontentloaded" }).catch(() => undefined);
        mainMenuSince = 0;
        lastProgressKey = null;
        progressChangedAt = Date.now();
        leaseUntil = Date.now() + leaseMs;
        nextRouteAt = Date.now() + 1_500;
        await page.waitForTimeout(1_500);
        continue;
      }
    } else { mainMenuSince = 0; }
    // 兜底：页面停在州地图（route=map、无 server/loc）但目标 loc 已知 → 补发 travel.go（产品 API），避免干挂
    const wantTravelLoc = (locId && locId !== "prison") ? locId : (recoverLoc && recoverLoc !== "prison" ? recoverLoc : null);
    if (sample && wantTravelLoc && sample.locId !== "prison") {
      // 州地图 lobby 就绪（hasServer=true、route=map、不在场景）→ 补发 travel.go；无 server 的 map 属于主菜单/未连上，交给 main-menu-recover
      const atMap = sample.route?.status === "map" && !sample.locId && sample.hasServer === true;
      if (atMap && now - lastTravelNudgeAt > 8_000 && travelNudges < 4) {
        lastTravelNudgeAt = now;
        travelNudges += 1;
        console.log(new Date().toISOString(), "[gate] map-retravel", JSON.stringify({ n: travelNudges, target: wantTravelLoc }));
        await page.evaluate((x) => { try { window.__game.link.g.act("travel.go", { id: x }); return true; } catch { return false; } }, wantTravelLoc).catch(() => false);
        progressChangedAt = Date.now();
        leaseUntil = Date.now() + leaseMs;
      }
    }
    if (routeChecked && ROUTE_HEARTBEAT_STATUSES.has(route?.status) && !route?.reason) leaseUntil = now + leaseMs;
    if (lastAt !== null && lastReasons) {
      for (const r of lastReasons) reasonMs[r] = (reasonMs[r] ?? 0) + (now - lastAt);
    }
    lastAt = now;
    if (sample) {
      const reasons = sceneReadyReasons(sample, locId, { requireGrid });
      lastReasons = reasons;
      const introPrison = sample.locId === "prison" && sample.downstream && (!sample.realm || sample.realm === "intro");
      const apiHeartbeat = Boolean(!introPrison && ROUTE_HEARTBEAT_STATUSES.has(sample.route?.status) && !sample.route?.reason);
      const progressKey = JSON.stringify({
        loc: sample.locId, hasServer: sample.hasServer, downstream: sample.downstream,
        routeStatus: sample.route?.status ?? null, routeScene: sample.route?.scene ?? null,
        playerReady: sample.playerReady, gridReady: sample.gridReady, clientLoading: sample.clientLoading,
      });
      const progressChanged = progressKey !== lastProgressKey;
      if (progressChanged) { lastProgressKey = progressKey; progressChangedAt = now; }
      const stalledMs = now - progressChangedAt;
      if (((sample.clientLoading === true && stalledMs > STUCK_MS) || sample.loadError) && stuckReloads < MAX_STUCK_RELOADS) {
        stuckReloads += 1;
        if (!recoverLoc && sample.locId && sample.locId !== "prison") recoverLoc = sample.locId;
        const retravelLoc = locId || recoverLoc;
        console.log(new Date().toISOString(), "[gate] stuck-loading-recover", JSON.stringify({ n: stuckReloads, stalledMs, loadError: sample.loadError || null, loc: sample.locId, realm: sample.realm, epoch: sample.epoch, target: locId }));
        // 1) 产品 API 离场（释放席位；卡在握手时 reload 往往还是卡，离场→回州地图→重发 travel.go 才能重建连接）
        const left = await page.evaluate(async () => {
          try { return await window.__game?.link?.g?.backend?.session?.leaveToMainMenu(); } catch (e) { return { ok: false, error: String(e?.message ?? e).slice(0, 100) }; }
        }).catch(() => ({ ok: false }));
        // 2) 回州地图（去掉 realm-scene/location；客户端回 lobby，不再 resume 卡住的城市场景）
        const realm = String(sample.realm ?? "").trim();
        const epoch = Number(sample.epoch) > 0 ? Number(sample.epoch) : null;
        const origin = new URL(page.url()).origin;
        const targetUrl = realm
          ? `${origin}/game/?resume=1&realm=${encodeURIComponent(realm)}${epoch ? `&epoch=${epoch}` : ""}`
          : `${origin}/game/`;
        await page.goto(targetUrl, { waitUntil: "domcontentloaded" }).catch(() => undefined);
        // 3) 等州地图 lobby 就绪后补发 travel.go 到目标场景（产品 API；序章 prison 除外）
        let lobbyReady = false;
        if (retravelLoc && retravelLoc !== "prison" && !introPrison) {
          for (let k = 0; k < 50; k += 1) {
            await page.waitForTimeout(500);
            const rt = await withinLease(() => readRoute(page), 3_000, null).catch(() => null);
            if (rt?.status === "map") { lobbyReady = true; break; }
          }
          if (lobbyReady) {
            await page.evaluate((x) => { try { window.__game.link.g.act("travel.go", { id: x }); return true; } catch { return false; } }, retravelLoc).catch(() => false);
          }
        }
        console.log(new Date().toISOString(), "[gate] stuck-loading-recovered", JSON.stringify({ n: stuckReloads, left: Boolean(left?.ok), lobbyReady, retravel: Boolean(lobbyReady && retravelLoc && retravelLoc !== "prison") }));
        progressChangedAt = Date.now();
        leaseUntil = Date.now() + leaseMs;
        nextRouteAt = Date.now() + 2_500;
        lastProgressKey = null;
        await page.waitForTimeout(1_500);
        continue;
      }
      if (onSample) {
        try { onSample({ ...sample, reasons, at: now, elapsedMs: now - started, progressChanged, progressStalledMs: now - progressChangedAt, routeChecked }); }
        catch { /* ignore */ }
      }
      if (routeChecked && apiHeartbeat && reasons.length) {
        heartbeats += 1;
        const lease = renewPlaywrightTimeout(testInfo, leaseMs);
        try {
          onHeartbeat?.({
            ...sample, reasons, at: now, elapsedMs: now - started,
            leaseRenewed: lease.renewed, timeoutMs: lease.timeoutMs,
            leaseMs, leaseRemainingMs: leaseUntil - now, heartbeats,
            progressChanged, progressStalledMs: now - progressChangedAt, routeCalls,
          });
        } catch { /* ignore */ }
      }
      if (!reasons.length) {
        if (since === null) since = Date.now();
        if (Date.now() - since >= stableMs) {
          return { ready: true, sample, stableFor: Date.now() - since, reasons: [], ms: Date.now() - started, samples, heartbeats, routeCalls, reasonMs, last: { ...sample, reasons: [] } };
        }
      } else {
        since = null;
      }
      last = { ...sample, reasons };
    } else {
      lastReasons = ["no-sample"];
      last = { ...(last || {}), route, routeSource, reasons: ["no-sample"] };
      if (routeChecked && ROUTE_HEARTBEAT_STATUSES.has(route?.status) && !route?.reason) {
        heartbeats += 1;
        const lease = renewPlaywrightTimeout(testInfo, leaseMs);
        try { onHeartbeat?.({ ...last, at: now, elapsedMs: now - started, leaseRenewed: lease.renewed, timeoutMs: lease.timeoutMs, leaseMs, leaseRemainingMs: leaseUntil - now, heartbeats, progressChanged: false, progressStalledMs: now - progressChangedAt, routeCalls }); } catch { /* ignore */ }
      }
    }
    if (now - started > HARD_MS) {
      const reasons = [...(last?.reasons ?? ["no-sample"]), "wait-scene-hard-timeout"];
      return { ready: false, pending: true, sample: last, reasons, ms: now - started, samples, heartbeats, routeCalls, reasonMs, leaseMs, leaseUntil };
    }
    if (now >= leaseUntil) {
      const reasons = [...(last?.reasons ?? ["no-sample"]), "route-view-heartbeat-expired"];
      return { ready: false, pending: true, sample: last, reasons, ms: now - started, samples, heartbeats, routeCalls, reasonMs, leaseMs, leaseUntil };
    }
    await page.waitForTimeout(pollMs);
  }
}

async function readPos(page) {
  return page.evaluate(() => {
    const p = window.__game?.loc?.player;
    return p
      ? {
        pos: { x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2) },
        grounded: p.grounded ?? null,
        swimming: Boolean(p.swimming),
        vehicle: Boolean(p.vehicle),
      }
      : null;
  }).catch(() => null);
}

/**
 * TP 前落点预检（通用，复用产品 grid 支撑面/水域/胶囊碰撞判定）：
 * 输入候选坐标（可选参考高度 y），返回 { ok, point:{x,y,z}, reason }。
 * 所有自定义几何推导站位在调用 tpToPoint 前先过此函数，避免反复 TP 试错。
 */
export async function precheckStandPoint(page, point, { bodyRadius = 0.35, step = 0.35 } = {}) {
  return page.evaluate(({ x, z, y, bodyRadius, step }) => {
    const l = window.__game?.loc;
    const gr = l?.grid;
    const pl = l?.player;
    if (!l || !gr || !pl) return { ok: false, reason: "no-scene" };
    const nx = Number(x);
    const nz = Number(z);
    if (!Number.isFinite(nx) || !Number.isFinite(nz)) return { ok: false, reason: "bad-point" };
    const waterY = Number.isFinite(Number(l.def?.waterY)) ? Number(l.def.waterY) : -Infinity;
    const refY = Number.isFinite(Number(y)) ? Number(y) : (Number.isFinite(Number(pl.y)) ? Number(pl.y) : 0.2);
    let gy = null;
    try {
      gy = typeof gr.supportY === "function"
        ? gr.supportY(nx, nz, bodyRadius * 0.8, refY, step)
        : gr.groundAt(nx, nz);
    } catch { gy = null; }
    if (!Number.isFinite(Number(gy))) return { ok: false, reason: "no-support", point: { x: nx, z: nz } };
    gy = Number(gy);
    if (gy <= waterY + 0.05) return { ok: false, reason: "water", point: { x: nx, y: gy, z: nz } };
    try {
      if (typeof l.groundAt === "function" && l.groundAt(nx, nz, gy) === "water") {
        return { ok: false, reason: "water", point: { x: nx, y: gy, z: nz } };
      }
    } catch { /* ignore */ }
    let blocked = false;
    try {
      blocked = Boolean(gr.circleBlocked?.(nx, nz, bodyRadius, gy + 0.05))
        || Boolean(gr.resolveCircle?.({ x: nx, z: nz }, bodyRadius, gy + 0.05, gy + 1.6));
    } catch { blocked = true; }
    if (blocked) return { ok: false, reason: "blocked", point: { x: nx, y: gy, z: nz } };
    return { ok: true, reason: null, point: { x: +nx.toFixed(2), y: +gy.toFixed(2), z: +nz.toFixed(2) } };
  }, { x: point?.x, z: point?.z, y: point?.y ?? null, bodyRadius, step }).catch(() => ({ ok: false, reason: "eval-err" }));
}

/**
 * 同场景 GM TP（直调 g.backend.gm.teleport，与 packages/precise-interact 的 findStand 一致），
 * 不走 GM 面板输入/按钮；setup only，不作为导航能力证据。
 * 调用方必须先计算落点（computeStand / findOpenSpot / seatEntryPoint / 产品 grid 碰撞预检），
 * 本函数只负责单次传送 + 落点强校验。默认拒绝落水/在载具（特殊场景用 allowSwimming/allowVehicle 显式放开）。
 */
export async function tpToPoint(page, target, { tolX = 2, tolZ = 2.5, tolY = 0.8, allowSwimming = false, allowVehicle = false } = {}) {
  const before = await readPos(page);
  const sent = await page.evaluate(async (c) => {
    const g = window.__game?.link?.g ?? window.__game;
    const l = g?.loc;
    if (!l) return { ok: false, reason: "no-scene" };
    try {
      const r = await g.backend.gm.teleport(c.x, c.z, c.y);
      if (r && r.ok === false) return { ok: false, reason: "gm-denied:" + String(r.error ?? "teleport-rejected").slice(0, 140) };
      return { ok: true, reason: null };
    } catch (e) {
      return { ok: false, reason: "teleport-fail:" + String(e?.message ?? e).slice(0, 120) };
    }
  }, { x: target.x, z: target.z, y: target.y }).catch(() => ({ ok: false, reason: "eval-err" }));
  let tpVia = null;
  if (!sent.ok && looksLikeGmPermissionError(sent.reason) && proxyAvailable()) {
    const pr = await proxyTeleport(page, target.x, target.z, target.y).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    if (pr?.ok) { sent.ok = true; sent.reason = null; tpVia = "operator-admin"; }
    else return { ok: false, reason: `gm-denied:${String(pr?.error ?? sent.reason ?? "proxy-failed").slice(0, 140)}`, before, after: null };
  }
  if (!sent.ok) return { ok: false, reason: sent.reason, before, after: null };
  await page.waitForTimeout(800);
  const after = await readPos(page);
  if (!after?.pos) return { ok: false, reason: "no-player-after-tp", before, after };
  const dx = Math.abs(after.pos.x - target.x);
  const dz = Math.abs(after.pos.z - target.z);
  const dy = Math.abs(after.pos.y - target.y);
  const ok = dx <= tolX && dz <= tolZ && dy <= tolY && after.grounded !== false
    && (allowSwimming || !after.swimming) && (allowVehicle || !after.vehicle);
  return {
    ok,
    reason: ok
      ? "arrived"
      : `tp-rejected(dx=${dx.toFixed(1)},dz=${dz.toFixed(1)},dy=${dy.toFixed(1)},grounded=${after.grounded},swim=${after.swimming},veh=${after.vehicle})`,
    via: tpVia,
    before,
    after,
  };
}

/**
 * 起点归一：场景就绪 + loc 匹配后，偏差 >0.5m 用同场景 GM TP 回到起点（默认），已在起点则不动。
 * 失败返回 ok:false + reason（teleport-fail / no-scene / tp-rejected / scene-not-ready），由 spec 判 data-precondition。
 */
export async function ensureStart(page, start, {
  locId = "motel",
  mode = "tp",
  tolX = 2,
  tolZ = 2.5,
  tolY = 0.8,
  testInfo = null,
} = {}) {
  const ready = await waitSceneReady(page, { locId, testInfo });
  if (!ready.ready) {
    return { ok: false, mode: "none", reason: "scene-not-ready: " + (ready.reasons || []).join(","), ready };
  }
  const cur = ready.sample;
  const dist = cur?.pos ? Math.hypot(cur.pos.x - start.x, cur.pos.z - start.z) : 99;
  if (dist <= 0.5) {
    return { ok: true, mode: "already", pos: cur.pos, dist: +dist.toFixed(2), ready };
  }
  if (mode !== "tp") {
    return { ok: false, mode, reason: `start-mode-not-supported:${mode}`, dist: +dist.toFixed(2), ready };
  }
  const tp = await tpToPoint(page, start, { tolX, tolZ, tolY });
  return { ...tp, mode: "tp", dist: +dist.toFixed(2), ready };
}

/** 地图门禁基于 `route.view` + loc/player/grid；pending API 心跳续租，不设置固定总等待时限。 */
export async function waitMapLoaded(page, options = {}) {
  return waitSceneReady(page, {
    stableMs: 800,
    pollMs: 1_000,
    ...options,
    requireGrid: true,
  });
}
