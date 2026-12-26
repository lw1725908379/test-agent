/**
 * scene：场景就绪判定与同场景 GM 传送（移植自 test/flows/start.mjs 的成熟做法）。
 */
import { readRoute } from "./travel.mjs";

const publicRoute = (route) => {
  if (!route || typeof route !== "object") return { status: null, reason: "invalid-route-response" };
  return {
    status: typeof route.status === "string" ? route.status : null,
    scene: typeof route.scene === "string" ? route.scene : null,
    next: route.next ? { scene: route.next.scene ?? null, location: route.next.location ?? null } : null,
    reason: route.reason ?? null,
  };
};

export async function readSceneLoadState(page) {
  const runtime = await page.evaluate(() => {
    const ls = document.querySelector(".loading-screen");
    const lsVisible = ls ? !(ls.hidden === true || ls.classList.contains("hidden") || getComputedStyle(ls).display === "none") : false;
    const alerts = [...document.querySelectorAll('[role="alert"], .rn-pc-loading-status')]
      .map((e) => (e.innerText || "").replace(/\s+/g, " ").trim())
      .filter(Boolean);
    const failureText = (alerts.find((t) => /载入失败|load failed|Error:/i.test(t)) || "").slice(0, 200);
    const g = window.__game;
    const l = g?.loc;
    const p = l?.player;
    const d = g?.link?.downstream;
    return {
      locId: l?.def?.id ?? null,
      locName: l?.def?.name ?? null,
      hasGame: Boolean(g),
      hasServer: Boolean(g?.hasServer ?? g?.link?.g?.hasServer),
      downstream: Boolean(d),
      clientLoading: typeof d?.loading === "boolean" ? d.loading : null,
      loadingScreen: lsVisible,
      failureText,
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
  const loading = runtime.pendingH > 0 || runtime.loadingScreen || runtime.clientLoading === true || runtime.failureText;
  if (loading) return { ...runtime, route: { status: null, scene: null, next: null, reason: "skipped-while-pending" } };
  return { ...runtime, route: publicRoute(await readRoute(page)) };
}

export function sceneReadyReasons(sample, locId = null) {
  if (!sample) return ["no-sample"];
  const reasons = [];
  if (sample.failureText) reasons.push(`load-failure:${sample.failureText.slice(0, 80)}`);
  if (sample.loadingScreen) reasons.push("loading-screen");
  if (Number(sample.pendingH) > 0) reasons.push(`pending=${sample.pendingH}`);
  if (!sample.hasGame) reasons.push("no-game-runtime");
  if (!sample.hasServer) reasons.push("no-server");
  const introPrison = sample.locId === "prison" && sample.downstream && (!sample.realm || sample.realm === "intro");
  if (!introPrison && !sample.route?.status) reasons.push(`route-view-unavailable:${sample.route?.reason ?? "no-status"}`);
  else if (!introPrison && sample.route?.status !== "active") reasons.push(`route=${sample.route?.status ?? "unknown"}`);
  if (sample.route?.status === "active" && !sample.downstream) reasons.push("no-downstream");
  if (sample.clientLoading !== false) reasons.push(sample.clientLoading === true ? "client-loading" : "client-loading-unknown");
  if (!sample.playerReady) reasons.push("player-not-ready");
  if (locId && sample.locId !== locId) reasons.push(`loc-mismatch:${sample.locId}`);
  return reasons;
}

export async function waitSceneReady(page, { locId = null, timeoutMs = 180_000, pollMs = 2000, stableMs = 1500, onHeartbeat = null } = {}) {
  const t0 = Date.now();
  let since = null;
  let last = null;
  let beat = 0;
  while (Date.now() - t0 < timeoutMs) {
    const sample = await readSceneLoadState(page);
    const reasons = sceneReadyReasons(sample, locId);
    last = { ...(sample || {}), reasons };
    if (!reasons.length) {
      if (since === null) since = Date.now();
      if (Date.now() - since >= stableMs) return { ready: true, sample, reasons: [], ms: Date.now() - t0 };
    } else {
      since = null;
    }
    const ms = Date.now() - t0;
    if (onHeartbeat && ms >= beat + 5000) {
      beat = ms;
      onHeartbeat({ ms, loc: sample?.locId ?? null, pendingH: sample?.pendingH ?? null, clientLoading: sample?.clientLoading ?? null, reasons });
    }
    await page.waitForTimeout(pollMs).catch(() => undefined);
  }
  return { ready: false, sample: last, reasons: last?.reasons?.length ? last.reasons : ["timeout"], ms: Date.now() - t0 };
}

async function readPos(page) {
  return page.evaluate(() => {
    const p = window.__game?.loc?.player;
    return p
      ? { pos: { x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2) }, grounded: p.grounded ?? null, swimming: Boolean(p.swimming), vehicle: Boolean(p.vehicle) }
      : null;
  }).catch(() => null);
}

/** 同场景 GM TP（直调 g.backend.gm.teleport，setup only）。 */
export async function tpToPoint(page, target, { tolX = 2, tolZ = 2.5, tolY = 0.8 } = {}) {
  const before = await readPos(page);
  const sent = await page.evaluate(async (c) => {
    const g = window.__game?.link?.g ?? window.__game;
    const l = g?.loc;
    if (!l) return { ok: false, reason: "no-scene" };
    try {
      await g.backend.gm.teleport(c.x, c.z, Number.isFinite(c.y) ? c.y : undefined);
      return { ok: true, reason: null };
    } catch {
      return { ok: false, reason: "teleport-fail" };
    }
  }, { x: target.x, z: target.z, y: target.y }).catch(() => ({ ok: false, reason: "eval-err" }));
  if (!sent.ok) return { ok: false, reason: sent.reason, before, after: null };
  await page.waitForTimeout(800);
  let after = await readPos(page);
  for (let i = 0; i < 15 && !after?.pos && i >= 0; i += 1) {
    await page.waitForTimeout(300);
    after = await readPos(page);
    if (after?.pos) break;
  }
  if (!after?.pos) return { ok: false, reason: "no-player-after-tp", before, after };
  const dx = Math.abs(after.pos.x - target.x);
  const dz = Math.abs(after.pos.z - target.z);
  const dy = Number.isFinite(target.y) ? Math.abs(after.pos.y - target.y) : 0;
  const ok = dx <= tolX && dz <= tolZ && dy <= tolY && after.grounded !== false && !after.swimming && !after.vehicle;
  return {
    ok,
    reason: ok ? "arrived" : `tp-rejected(dx=${dx.toFixed(1)},dz=${dz.toFixed(1)},dy=${dy.toFixed(1)},grounded=${after.grounded},swim=${after.swimming},veh=${after.vehicle})`,
    before,
    after,
  };
}
