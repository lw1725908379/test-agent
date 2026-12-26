/**
 * travel：联机换图（对齐 test/flows/travel.mjs + scene.ensureMap，去掉仓库其它依赖）。
 *
 * 成熟链路（enterScene）：
 *   leaveToMainMenu（scene.quit，释放 seat）
 *   → ensureMap：goto ?resume=1&realm=&epoch=（去掉 main-menu / realm-scene）
 *   → waitLobbyReady：link.call("route.view").status === "map"（不可用 2s 竞态掐掉 RPC）
 *   → g.act("travel.go",{id}) → 整页 ?realm-scene=... → downstream + loc + route=active
 *
 * 硬前置：发 travel.go 时 g.loc 必须为 null；returnToWorldMap 不释放 seat，禁止当 leave。
 */

export function destOf(id) {
  const key = String(id);
  if (key === "motel") return { id: key, scene: "tavern", loc: "motel" };
  if (key === "city" || key === "roam") return { id: key, scene: "city", loc: "roam", location: "roam" };
  if (key === "prison") return { id: key, scene: "prison", loc: "prison" };
  if (key.startsWith("outpost_")) {
    const d = key.slice("outpost_".length);
    return { id: key, scene: "outpost", loc: `district:${d}`, location: d };
  }
  if (/^st\d+$/.test(key)) return { id: key, scene: "settlement", loc: `settlement:${key}`, location: key };
  return { id: key, scene: key, loc: key };
}

/** 州地图 URL：去掉场景/主菜单参数，写入 resume + realm/epoch。 */
export function mapUrlOf(url, { realm = null, epoch = null, origin = null } = {}) {
  const fallbackOrigin = String(origin || "https://rn-test.zaohua.top").replace(/\/$/, "");
  let u;
  try { u = new URL(url); } catch { u = new URL(`${fallbackOrigin}/game/`); }
  if (!u.protocol.startsWith("http") || u.origin === "null") u = new URL(`${fallbackOrigin}/game/`);
  if (!/\/game/i.test(u.pathname)) u.pathname = "/game/";
  for (const k of ["realm-scene", "location", "battle", "enterBattle", "main-menu"]) u.searchParams.delete(k);
  u.searchParams.set("resume", "1");
  if (realm != null && String(realm) !== "") u.searchParams.set("realm", String(realm));
  if (epoch != null && String(epoch) !== "") u.searchParams.set("epoch", String(epoch));
  return u.href;
}

async function evalSafe(page, fn, arg, ms = 8000) {
  const run = arg === undefined ? page.evaluate(fn) : page.evaluate(fn, arg);
  return Promise.race([
    run,
    new Promise((_, reject) => setTimeout(() => reject(new Error("eval-timeout")), ms)),
  ]);
}

export async function readTravelState(page) {
  try {
    return await evalSafe(page, () => {
      const link = window.__game?.link;
      const g = link?.g ?? window.__game;
      const u = new URL(location.href);
      return {
        url: location.href,
        sceneParam: u.searchParams.get("realm-scene"),
        loc: g?.loc?.def?.id ?? null,
        downstream: link?.downstream != null,
        realm: link?.view?.realm ?? g?.realm?.realm ?? u.searchParams.get("realm") ?? null,
        epoch: link?.view?.epoch ?? g?.realm?.epoch ?? u.searchParams.get("epoch") ?? null,
        viewScene: link?.view?.scene ?? null,
        mainMenu: u.searchParams.get("main-menu") === "1",
      };
    }, undefined, 4000);
  } catch {
    return null;
  }
}

export async function readRealmInfo(page) {
  const st = await readTravelState(page);
  return { realm: st?.realm ?? null, epoch: st?.epoch ?? null };
}

/** route.view 是大厅 RPC，禁止 2s 竞态；超时记 reason 后由轮询重试。 */
export async function readRoute(page) {
  try {
    return await evalSafe(page, async () => {
      const link = window.__game?.link;
      if (typeof link?.call !== "function") return { status: null, reason: "no-link-call" };
      try { return await link.call("route.view"); } catch (e) { return { status: null, reason: String(e?.message ?? e).slice(0, 100) }; }
    }, undefined, 8000);
  } catch (e) {
    return { status: null, reason: String(e?.message ?? e).slice(0, 80) };
  }
}

export async function waitLobbyReady(page, { timeoutMs = 30_000, pollMs = 400 } = {}) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await readRoute(page);
    if (last?.status === "map") return { ok: true, status: "map", ms: Date.now() - t0 };
    await page.waitForTimeout(pollMs).catch(() => undefined);
  }
  return { ok: false, status: last?.status ?? null, reason: last?.reason ?? "map-timeout", ms: Date.now() - t0 };
}

/**
 * 确保在州地图且 lobby 就绪（travel.go 前置）。对齐 test/flows/scene.mjs#ensureMap：
 * 已是 map → 直接用；否则立刻 goto 州地图 URL，再等 route=map。
 */
export async function ensureMap(page, {
  realm = null,
  epoch = null,
  origin = null,
  timeoutMs = 60_000,
} = {}) {
  const t0 = Date.now();
  const st0 = await readTravelState(page);
  if (st0?.loc) return { ok: false, reason: `in-scene(${st0.loc})`, ms: Date.now() - t0, state: st0 };
  let ready = await waitLobbyReady(page, { timeoutMs: 1_200 });
  if (ready.ok) return { ok: true, how: "ready", status: "map", ms: Date.now() - t0 };

  const info = await readRealmInfo(page);
  const href = st0?.url || page.url?.() || "";
  const mapUrl = mapUrlOf(href, {
    realm: realm ?? info.realm,
    epoch: epoch ?? info.epoch,
    origin,
  });
  await page.goto(mapUrl).catch(() => undefined);
  ready = await waitLobbyReady(page, { timeoutMs: Math.max(20_000, Math.floor(timeoutMs * 0.8)) });
  return {
    ok: ready.ok,
    how: "goto-map",
    mapUrl,
    status: ready.status,
    reason: ready.ok ? null : (ready.reason ?? `status=${ready.status ?? "null"}`),
    ms: Date.now() - t0,
  };
}

/** @deprecated 用 ensureMap；保留别名避免旧调用方断裂。 */
export async function ensureMapLobby(page, opts = {}) {
  return ensureMap(page, opts);
}

export async function leaveScene(page, { timeoutMs = 30_000, pollMs = 400 } = {}) {
  const t0 = Date.now();
  const st = await readTravelState(page);
  if (!st?.loc && !st?.downstream) return { ok: true, how: "already", ms: 0, state: st };
  const ret = await page.evaluate(async () => {
    try { return await window.__game.link.g.backend.session.leaveToMainMenu(); } catch (e) { return { ok: false, error: String(e?.message ?? e).slice(0, 160) }; }
  }).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 160) }));
  if (!ret?.ok) return { ok: false, ret, reason: `quit:${ret?.error ?? "failed"}`, ms: Date.now() - t0 };
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await readTravelState(page);
    if (last && last.loc === null && !last.downstream) return { ok: true, how: "quit", ret, state: last, ms: Date.now() - t0 };
    await page.waitForTimeout(pollMs).catch(() => undefined);
  }
  return { ok: false, ret, state: last, reason: "quit-timeout", ms: Date.now() - t0 };
}

/** 发 travel.go。要求已在州地图（loc=null）；内部再 ensureMap 一次兜底。 */
export async function travelGo(page, id, {
  timeoutMs = 120_000,
  pollMs = 400,
  realm = null,
  epoch = null,
  origin = null,
} = {}) {
  const dest = destOf(id);
  const t0 = Date.now();
  const st0 = await readTravelState(page);
  if (st0?.loc) return { ok: false, dest, reason: `in-scene(${st0.loc})`, ms: 0 };
  const lobby = await ensureMap(page, { realm, epoch, origin, timeoutMs: 45_000, pollMs });
  if (!lobby.ok) return { ok: false, dest, lobby, reason: `map-not-ready:${lobby.reason ?? lobby.status}`, ms: Date.now() - t0 };

  const act = await page.evaluate((x) => {
    try { return { ret: window.__game.link.g.act("travel.go", { id: x }) }; } catch (e) { return { error: String(e?.message ?? e).slice(0, 160) }; }
  }, String(id)).catch((e) => ({ error: String(e?.message ?? e).slice(0, 160) }));

  let navigated = false;
  const tNav = Date.now();
  try {
    await page.waitForURL((u) => {
      if (u.searchParams.get("realm-scene") !== dest.scene) return false;
      return !dest.location || u.searchParams.get("location") === dest.location;
    }, { timeout: timeoutMs });
    navigated = true;
  } catch { /* 超时由 reason 记录 */ }
  const navMs = Date.now() - tNav;

  let scene = null;
  const tScene = Date.now();
  if (navigated) {
    while (Date.now() - tScene < timeoutMs) {
      scene = await readTravelState(page);
      if (scene && scene.downstream && scene.loc === dest.loc) break;
      await page.waitForTimeout(pollMs).catch(() => undefined);
    }
  }
  let route = await readRoute(page);
  const tRoute = Date.now();
  while (navigated && scene?.downstream && route?.status !== "active" && Date.now() - tRoute < 10_000) {
    await page.waitForTimeout(pollMs).catch(() => undefined);
    route = await readRoute(page);
  }
  const ok = Boolean(navigated && scene?.downstream && scene?.loc === dest.loc && route?.status === "active");
  const reason = ok ? null
    : !navigated ? "navigate-timeout"
      : scene?.loc !== dest.loc ? `loc=${scene?.loc ?? null}`
        : !scene?.downstream ? "no-downstream"
          : `route=${route?.status ?? null}`;
  return {
    ok, dest, act, navigated, navMs, scene, route, reason, lobby,
    sceneMs: Date.now() - tScene, ms: Date.now() - t0, url: scene?.url ?? page.url(),
  };
}
