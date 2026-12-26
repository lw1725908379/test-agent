/**
 * travel：**联机换图的唯一封装**（产品 `travel.go` 服务端交接）。
 *
 * 为什么不用 `g.go`：`g.go` 只建本地 LocationSim，不建场景连接。remote 模式下
 * `link.downstream=null` 时所有 `ctl.*` 会被 Lobby 拒绝（toast「当前操作需要进入场景」），
 * 角色无法移动；服务端 `route.view` 仍是 `map`。2026-12-11 实测确认。
 *
 * 产品链路（net/realmClient.ts:1357/1026/1049）：
 *   州地图（loc=null）→ `g.act("travel.go",{id})` → `sceneDestination` 映射
 *   → `enter()` 调 Lobby `route.enter` 预留席位 → `navigate()` 整页打开 `?realm-scene=...`
 *   → 新页面 `enterRealmScene` 建立场景连接（`link.downstream != null`、`route.status=active`）。
 *
 * 硬前置：
 *   1. 发 `travel.go` 时 `g.loc` 必须为 null；已有本地场景会跳过预留分支，只落普通 submit。
 *   2. 州地图页 lobby 必须就绪：`link.call` 可用且 `route.view.status === "map"`，
 *      未就绪就发请求会被丢弃/延迟（实测等 120s 无导航）。
 *   3. 已在场景 → 先 `session.leaveToMainMenu()`（`scene.quit`，释放 seat）。
 *      `session.returnToWorldMap()`（`scene.return`）返回 ok 但不释放 seat，会被 followSeat 拉回。
 */

import { closeDismissPanel, inspectDismissPanel } from "../../tools/recorder/lumine2/dismiss-policy.mjs";

/** 与产品 `sceneDestination`（net/realmClient.ts:295）一致。 */
export function destOf(id) {
  const key = String(id);
  if (key === "motel") return { id: key, scene: "tavern", loc: "motel" };
  if (key === "city" || key === "roam") return { id: key, scene: "city", loc: "roam", location: "roam" };
  if (key === "prison") return { id: key, scene: "prison", loc: "prison" };
  if (key.startsWith("outpost_")) return { id: key, scene: "outpost", loc: key };
  if (/^st\d+$/.test(key)) return { id: key, scene: "settlement", loc: key };
  return { id: key, scene: key, loc: key };
}

/** 读切换相关状态（导航期 evaluate 会抛，统一 catch）。 */
export async function readTravelState(page) {
  return page.evaluate(() => {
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
    };
  }).catch(() => null);
}

/** 读服务端 route（lobby 未就绪时返回 null 状态）。 */
export async function readRoute(page) {
  return page.evaluate(async () => {
    const link = window.__game?.link;
    if (typeof link?.call !== "function") return { status: null, reason: "no-link-call" };
    try { return await link.call("route.view"); } catch (e) { return { status: null, reason: String(e?.message ?? e).slice(0, 100) }; }
  }).catch(() => ({ status: null, reason: "eval-error" }));
}

/** 等州地图 lobby 就绪：`link.call` 可用且 `route.status === "map"`。 */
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

/** 由当前 URL 生成州地图 URL（去掉场景参数，保留 resume，写入 realm/epoch）。 */
export function mapUrlOf(url, { realm = null, epoch = null } = {}) {
  const u = new URL(url);
  for (const k of ["realm-scene", "location", "battle", "enterBattle", "main-menu"]) u.searchParams.delete(k);
  u.searchParams.set("resume", "1");
  if (realm) u.searchParams.set("realm", String(realm));
  if (epoch) u.searchParams.set("epoch", String(epoch));
  return u.href;
}

/** 由当前 URL 生成**场景 URL**（用于 intro/无州服 session 时直接进场景）。 */
export function sceneUrlOf(url, dest, { realm = null, epoch = null } = {}) {
  const u = new URL(url);
  for (const k of ["realm-scene", "location", "battle", "enterBattle", "main-menu"]) u.searchParams.delete(k);
  u.searchParams.set("resume", "1");
  u.searchParams.set("realm-scene", dest.scene);
  if (realm) u.searchParams.set("realm", String(realm));
  if (epoch) u.searchParams.set("epoch", String(epoch));
  if (dest.location) u.searchParams.set("location", dest.location);
  return u.href;
}

/**
 * 直接按场景 URL 进入（不经过州地图/travel.go）。
 * 适用：新手/重置后的 intro 场景（`__game.realm.realm=""`，没有州服 lobby）。
 * 返回 `{ ok, how:"direct-url", url, scene, ms }`；`downstream` 建立且 loc 匹配即成功。
 */
export async function bootSceneUrl(page, locId, { realm = null, epoch = null, timeoutMs = 120_000, pollMs = 500 } = {}) {
  const dest = destOf(locId);
  const url = sceneUrlOf(page.url(), dest, { realm, epoch });
  const t0 = Date.now();
  await page.goto(url, { waitUntil: "domcontentloaded" }).catch(() => undefined);
  let st = null;
  while (Date.now() - t0 < timeoutMs) {
    st = await readTravelState(page);
    if (st && st.downstream && st.loc === dest.loc) {
      return { ok: true, how: "direct-url", url, scene: st, ms: Date.now() - t0 };
    }
    await page.waitForTimeout(pollMs).catch(() => undefined);
  }
  return { ok: false, how: "direct-url", url, scene: st, reason: `direct-url-timeout(loc=${st?.loc ?? null})`, ms: Date.now() - t0 };
}

/** 读当前账号的 realm/epoch（主菜单也尽量可读）。 */
export async function readRealmInfo(page, { timeoutMs = 2500, pollMs = 250 } = {}) {
  const readOnce = () => page.evaluate(() => {
    const link = window.__game?.link;
    const g = link?.g ?? window.__game;
    const u = new URL(location.href);
    return {
      realm: link?.view?.realm ?? g?.realm?.realm ?? g?.realm?.id ?? u.searchParams.get("realm") ?? null,
      epoch: link?.view?.epoch ?? g?.realm?.epoch ?? u.searchParams.get("epoch") ?? null,
    };
  }).catch(() => ({ realm: null, epoch: null }));
  const t0 = Date.now();
  let last = await readOnce();
  while ((!last?.realm || !last?.epoch) && Date.now() - t0 < timeoutMs) {
    await page.waitForTimeout(pollMs).catch(() => undefined);
    last = await readOnce();
  }
  return last;
}

/**
 * 退出当前场景 → 主菜单，等 `loc=null` 且 `downstream=false`（seat 释放）。
 * 产品入口：`backend.session.leaveToMainMenu()` → `scene.quit`。
 */
export async function leaveScene(page, { timeoutMs = 30_000, pollMs = 400 } = {}) {
  const t0 = Date.now();
  const st = await readTravelState(page);
  if (!st?.loc && !st?.downstream) return { ok: true, how: "already", ms: 0 };

  // GM 重置主线后的服务通知（服务器正在维护）：点「返回大厅」本身会离开场景
  const overlay = await inspectDismissPanel(page).catch(() => null);
  if (overlay?.state === "registered" && String(overlay.id).startsWith("global:")) {
    const acted = await closeDismissPanel(page, overlay, 0).catch(() => null);
    if (acted?.state === "acted") {
      while (Date.now() - t0 < timeoutMs) {
        const now = await readTravelState(page);
        if (now && now.loc === null && !now.downstream) {
          return { ok: true, how: "service-notice", overlay, acted, ms: Date.now() - t0 };
        }
        await page.waitForTimeout(pollMs).catch(() => undefined);
      }
      // 点了但页面没离开：继续走 scene.quit 兜底
    }
  }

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

/** 读取场景加载期客户端错误页（如 Pending scene deltas exceeded limit / 场景握手超时）；仅无场景连接时生效。 */
async function readTravelLoadFailure(page) {
  return page.evaluate(() => {
    const g = window.__game;
    if (g?.loc && g?.link?.downstream) return "";
    const txt = (document.body?.innerText || "").replace(/\s+/g, " ");
    const hit = txt.match(/Pending scene deltas exceeded limit during level load|连接失败[^\n]{0,80}|场景握手超时[^\n]{0,40}|场景连接失败[^\n]{0,40}/);
    return hit ? hit[0].trim().slice(0, 140) : "";
  }).catch(() => "");
}

/** 返回州地图 URL（去掉 realm-scene/location，保留 realm/epoch/resume）。 */
function lobbyUrlOf(currentUrl) {
  const u = new URL(currentUrl);
  u.searchParams.delete("realm-scene");
  u.searchParams.delete("location");
  u.searchParams.set("resume", "1");
  return u.href;
}

/**
 * 发 `travel.go` 并等整页导航 + 场景连接。**要求当前在州地图（loc=null）且 lobby 就绪**。
 * 场景加载期若客户端报可恢复错误（Pending scene deltas exceeded limit / 握手超时），
 * 自动回州地图并重发 travel.go（最多 2 次），避免把瞬时加载失败误判为环境阻塞。
 * @returns {Promise<{ok:boolean, dest:object, act?:object, navigated?:boolean, navMs?:number,
 *   scene?:object, route?:object, ms:number, url?:string, reason?:string, recoveries?:number, loadFailure?:string|null}>}
 */
export async function travelGo(page, id, { timeoutMs = 120_000, pollMs = 400 } = {}) {
  const dest = destOf(id);
  const t0 = Date.now();
  const st0 = await readTravelState(page);
  if (!st0) return { ok: false, dest, reason: "no-game", ms: 0 };
  if (st0.loc) return { ok: false, dest, reason: `in-scene(${st0.loc})`, ms: 0 };
  const lobby = await waitLobbyReady(page, { timeoutMs: 30_000, pollMs });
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
  } catch { /* 超时由下方 reason 记录 */ }
  const navMs = Date.now() - tNav;

  let scene = null;
  let tScene = Date.now();
  let loadFailure = null;
  let recoveries = 0;
  let actLast = act;
  const wantUrl = (u) => {
    if (u.searchParams.get("realm-scene") !== dest.scene) return false;
    return !dest.location || u.searchParams.get("location") === dest.location;
  };
  if (navigated) {
    while (Date.now() - tScene < timeoutMs) {
      scene = await readTravelState(page);
      if (scene && scene.downstream && scene.loc === dest.loc) break;
      const fail = await readTravelLoadFailure(page);
      if (fail) {
        loadFailure = fail;
        if (recoveries >= 2) break;
        recoveries += 1;
        console.log(new Date().toISOString(), "[travel-go] load-failure-recover", JSON.stringify({ n: recoveries, fail, target: dest.loc }));
        await page.goto(lobbyUrlOf(page.url()), { waitUntil: "domcontentloaded" }).catch(() => undefined);
        const lobby2 = await waitLobbyReady(page, { timeoutMs: 30_000, pollMs });
        if (!lobby2.ok) { navigated = false; break; }
        actLast = await page.evaluate((x) => {
          try { return { ret: window.__game.link.g.act("travel.go", { id: x }) }; } catch (e) { return { error: String(e?.message ?? e).slice(0, 160) }; }
        }, String(id)).catch((e) => ({ error: String(e?.message ?? e).slice(0, 160) }));
        let navigated2 = false;
        try { await page.waitForURL(wantUrl, { timeoutMs: Math.max(20_000, timeoutMs) }); navigated2 = true; } catch { /* 下方统一归因 */ }
        navigated = navigated2;
        if (!navigated2) { loadFailure = "navigate-timeout-after-recover"; break; }
        scene = null;
        tScene = Date.now();
        continue;
      }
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
    : loadFailure ? `load-failure:${loadFailure}`
      : !navigated ? "navigate-timeout"
        : scene?.loc !== dest.loc ? `loc=${scene?.loc ?? null}`
          : !scene?.downstream ? "no-downstream"
            : `route=${route?.status ?? null}`;
  return {
    ok, dest, act: actLast, navigated, navMs, scene, route, reason, recoveries, loadFailure,
    sceneMs: Date.now() - tScene, ms: Date.now() - t0, url: scene?.url ?? page.url(),
  };
}
