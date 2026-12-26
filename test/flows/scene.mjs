/**
 * scene：**环境层**的场景切换唯一入口（多脚本/多 spec 共用）。
 *
 * 硬规则（2026-12-11 校验通过）：**换图统一走产品 `travel.go` 服务端交接**，
 *   不再用 `g.go`（只建本地场景、不建场景连接，remote 下输入会被 Lobby 拒绝导致无法移动）。
 *   例外：intro/新手态（`__game.realm.realm=""`，无州服 lobby）直接按场景 URL 进 prison。
 *
 * 实现要点：
 *   1. **单一路径**：`leaveScene`（scene.quit，释放 seat）→ `ensureMap`（州地图 + lobby 就绪）
 *      → `travelGo`（`route.enter` 预留 + 整页导航到 `realm-scene=...`）→ `waitSceneReady`。
 *      失败即快速失败（exit 2 / data-precondition），由编排重试或报环境问题。
 *   2. **强制重建**：`force` 时即使已在目标场景也走一次完整退出+重进（服务端重新分配席位）。
 *   3. **就绪以产品状态为准**：`route.view` + server/downstream + player + 稳定窗口 + locId。
 *   4. 每次切换写审计 `recording/reports/scene-switch.jsonl`（who/how/ms/reasons）。
 *
 * 已知边界：
 *   - 发 `travel.go` 时 `g.loc` 必须为 null；`ensureMap` 负责把页面带回州地图并等
 *     `link.call` 可用且 `route.view.status === "map"`（否则请求会被丢弃/延迟）。
 *   - 主菜单/半启动状态：`ensureMap` 先走 `bootstrapGame`（出发 → 选州服），失败再直接打开州地图 URL。
 *   - `session.returnToWorldMap()`（scene.return）不释放 seat，不能用；必须 `leaveToMainMenu()`（scene.quit）。
 *   - 换图是整页导航，客户端状态会重建；不再需要清 `player.vehicle` 残留（保留为兜底）。
 *
 * 接口（三层，业务统一走这里）：
 *   - 用例（推荐）：`test.use({ scene: "roam" })`（fixtures 的 scene 组件，beforeEach 换图）；
 *     或显式 `enterSceneOrSkip(page, "motel", { test, testInfo })`（失败按 data-precondition skip）。
 *   - 共享脚本：`enterScene(page, locId, { force, why })` → { ok, how, ms, ready, travel }。
 *   - CLI：`node scripts/travel-go.mjs <locId> [--force]`（`enter-loc.mjs` 同义）。
 */
import fs from "node:fs";
import path from "node:path";
import { waitSceneReady, readRouteOutOfPage } from "./start.mjs";
import { loadEnv } from "../env.mjs";
import { auditFile } from "../instance-paths.mjs";
import { ensureRealmViaApi, gotoRealmResume, ensureIntroProfileReadyViaApi, profileViewViaApi } from "./session.mjs";
import {
  leaveScene, readRealmInfo, mapUrlOf, travelGo, waitLobbyReady, bootSceneUrl, readTravelState, readRoute,
} from "./travel.mjs";

/** 州服：进程环境 > .env.local（主菜单/州服列表时 bootstrap 用）。 */
const ENV_REALM = (() => {
  try { return loadEnv().RN_REALM || null; } catch { return null; }
})();

/** 已知场景登记（locId → 名称；pin 仅作展示名，切图不再走州地图 pin）。 */
export const SCENES = {
  roam: { locId: "roam", name: "迈阿密海滨特区", pin: "迈阿密海滨特区" },
  motel: { locId: "motel", name: "火烈鸟礁", pin: "火烈鸟礁" },
  prison: { locId: "prison", name: "红名号", pin: "红名号" },
};

const AUDIT = auditFile("scene-switch.jsonl");

/** 场景切换审计（失败不影响跑测）。 */
export function sceneAudit(ev, extra = {}) {
  try {
    fs.mkdirSync(path.dirname(AUDIT), { recursive: true });
    fs.appendFileSync(AUDIT, JSON.stringify({ at: new Date().toISOString(), ev, runId: process.env.RN_RUN_ID || null, ...extra }) + "\n");
  } catch { /* ignore */ }
}

/** 读当前场景 id；主菜单/未进场景 = null。 */
export async function readLocId(page) {
  return page.evaluate(() => window.__game?.loc?.def?.id ?? null).catch(() => null);
}

/** 读当前场景（id / 名称 / kind），用于注解与断言前的场景核对。 */
export async function readScene(page) {
  return page.evaluate(() => {
    const d = window.__game?.loc?.def;
    return { locId: d?.id ?? null, name: d?.name ?? null, kind: d?.kind ?? null };
  }).catch(() => ({ locId: null, name: null, kind: null }));
}

/** 是否已有服务端场景连接（remote 下 `downstream` 为空时输入不可用）。 */
export async function readDownstream(page) {
  return page.evaluate(() => window.__game?.link?.downstream != null).catch(() => false);
}

/**
 * 切图后清掉**客户端残留的载具引用**（换图已整页重建，这里只作兜底）。
 * 残留会让 `tpToPoint` 以 `veh=true` 拒绝、E 下车无响应、GM teleport 回执 ok 但客户端不跟。
 */
async function clearStaleVehicle(page) {
  return page.evaluate(() => {
    const pl = window.__game?.loc?.player;
    if (!pl?.vehicle) return false;
    pl.vehicle = null;
    pl.vehicleSince = 0;
    return true;
  }).catch(() => false);
}

/**
 * 关掉「七日戒严收网通告」：它是强制决策面板（返回红名号/选择新州服），会挡住主菜单的「出发」，
 * 导致 bootstrapGame 看不到 startBtn/serverList 而 120s 超时。只点产品按钮，不按 ESC（ESC 被锁）。
 */
async function dismissWipeReport(page) {
  return page.evaluate(() => {
    const vis = (e) => {
      const r = e.getBoundingClientRect();
      const s = getComputedStyle(e);
      return r.width > 2 && r.height > 2 && s.display !== "none" && s.visibility !== "hidden";
    };
    const root = document.querySelector(".rn-pc-wipe-report-dialog");
    if (!root) return { ok: false, reason: "no-wipe" };
    const buttons = [...root.querySelectorAll(".rn-pc-action, button")].filter(vis);
    const btn = buttons.find((b) => /返回红名号|选择新州服/.test(b.innerText || "")) || buttons[0];
    if (!btn) return { ok: false, reason: "no-button" };
    const text = (btn.innerText || "").replace(/\s+/g, " ").trim().slice(0, 20);
    btn.click();
    return { ok: true, text };
  }).catch((err) => ({ ok: false, reason: String(err?.message ?? err).slice(0, 80) }));
}

/**
 * 主菜单 → 建立联机 server（点「出发/开始游戏」→ 选州服）。
 * 只负责把游戏从标题页拉起来，不选场景、不点州地图 pin。
 */
/**
 * 纯接口进州服（替代原 UI：主菜单「出发」→ 选州服 → 加入）。
 *   1) 已有 server/在场景 → already；
 *   2) 接口 world.list → realm.join（token 取 sessionStorage / bundle）：
 *      - code 0：按 ?resume=1&realm=<r>&epoch=<e> 直达州地图；
 *      - code 32003（新手/红名号序章 intro）：按 intro URL 直达 prison；
 *   3) 轮询到 hasServer/loc 才算成功；不点任何 UI 按钮（公告/按钮文案/布局变化都不影响）。
 */
export async function bootstrapGame(page, { timeoutMs = 120_000, realm = process.env.RN_REALM || ENV_REALM } = {}) {
  const t0 = Date.now();
  const read = () => page.evaluate(() => {
    const g = window.__game;
    const safe = (f) => { try { return f(); } catch { return null; } };
    return {
      hasServer: safe(() => Boolean(g?.hasServer ?? g?.link?.g?.hasServer)),
      loc: safe(() => g?.loc?.def?.id ?? null),
      realm: safe(() => String(g?.realm?.realm ?? "")),
      servers: safe(() => (g?.realm?.servers ?? []).map((x) => String(x.realm))) ?? [],
      url: location.href.slice(0, 160),
    };
  }).catch(() => null);
  const waitReady = async (ms) => {
    const until = Date.now() + ms;
    let s = null;
    while (Date.now() < until) {
      s = await read();
      if (s && (s.hasServer || s.loc)) return s;
      await page.waitForTimeout(400);
    }
    return s;
  };
  const s0 = await read();
  if (s0?.hasServer) return { ok: true, how: "already", ms: Date.now() - t0, state: s0 };

  // 纯接口归一到目标州服（profile.view → join / switch；序章 intro 返回 intro:true）
  const r = await ensureRealmViaApi(page, { realm: realm || null });
  const origin = new URL(page.url()).origin;
  if (r.ok) {
    await gotoRealmResume(page, { realm: r.realm, epoch: r.epoch || 1 });
    const s = await waitReady(Math.min(timeoutMs, 60_000));
    if (s && (s.hasServer || s.loc)) {
      return { ok: true, how: r.how === "switched" ? "api-switch" : "api-realm", ms: Date.now() - t0, state: s, api: r };
    }
    return { ok: false, reason: "api-realm-timeout", ms: Date.now() - t0, state: s, api: r };
  }
  if (r.intro || r.code === 32003) {
    // 新手/红名号序章（realm=intro）：无州服归属，直接进 intro prison 场景
    await page.goto(`${origin}/game/?resume=1&realm-scene=prison&realm=intro&epoch=1`, { waitUntil: "domcontentloaded" }).catch(() => undefined);
    const s = await waitReady(Math.min(timeoutMs, 60_000));
    if (s && (s.hasServer || s.loc)) return { ok: true, how: "api-intro", ms: Date.now() - t0, state: s, api: r };
    return { ok: false, reason: "api-intro-timeout", ms: Date.now() - t0, state: s, api: r };
  }
  return {
    ok: false, reason: `realm-${r.reason ?? "fail"}${r.message ? ":" + r.message : ""}`,
    ms: Date.now() - t0, state: await read(), api: r,
  };
}

/**
 * 确保在州地图且 lobby 就绪（`travel.go` 的前置）。
 *   1) 已在州地图且 `route=map` → 直接用；
 *   2) 直接打开州地图 URL（去掉 `realm-scene`），再等 lobby 就绪（最快且无 UI 点击）；
 *   3) 仍不就绪 → `bootstrapGame`（出发 → 选州服）兜底，再等一次。
 */
export async function ensureMap(page, {
  realm = process.env.RN_REALM || ENV_REALM,
  epoch = null,
  timeoutMs = 90_000,
} = {}) {
  const t0 = Date.now();
  const loc = await readLocId(page);
  if (loc) return { ok: false, reason: `in-scene(${loc})`, ms: Date.now() - t0 };
  let ready = await waitLobbyReady(page, { timeoutMs: 1_200 });
  if (ready.ok) return { ok: true, how: "ready", status: "map", ms: Date.now() - t0 };

  const info = await readRealmInfo(page);
  const mapUrl = mapUrlOf(page.url(), { realm: realm ?? info.realm, epoch: epoch ?? info.epoch });
  await page.goto(mapUrl, { waitUntil: "domcontentloaded" }).catch(() => undefined);
  ready = await waitLobbyReady(page, { timeoutMs: Math.max(15_000, Math.floor(timeoutMs * 0.6)) });
  if (ready.ok) return { ok: true, how: "goto-map", mapUrl, status: "map", ms: Date.now() - t0 };

  // 半加载旧 seat 自动接回原场景：resume URL 被接回旧场景时，释放 seat 后重试一次进州地图。
  let diag = null;
  try {
    const locNow = await readLocId(page);
    const downNow = await readDownstream(page);
    const routeNow = await readRoute(page).catch(() => null);
    diag = { loc: locNow ?? null, downstream: Boolean(downNow), status: routeNow?.status ?? null };
    if (locNow || ["active", "waiting", "seated"].includes(String(routeNow?.status ?? ""))) {
      if (locNow || downNow) await leaveScene(page, { timeoutMs: 15_000 }).catch(() => null);
      await page.goto(mapUrl, { waitUntil: "domcontentloaded" }).catch(() => undefined);
      ready = await waitLobbyReady(page, { timeoutMs: Math.max(10_000, Math.floor(timeoutMs * 0.35)) });
      if (ready.ok) return { ok: true, how: "goto-map-recover", mapUrl, status: "map", ms: Date.now() - t0, recovered: true, diag };
      try { const rt2 = await readRoute(page).catch(() => null); diag = { ...diag, status: rt2?.status ?? diag.status, locAfter: await readLocId(page) }; } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  const diagText = diag ? "map-timeout(route=" + String(diag.status ?? "null") + ",loc=" + String(diag.loc ?? "null") + ",downstream=" + String(diag.downstream === true) + ",url=" + mapUrl + ")" : null;

  const bootstrap = await bootstrapGame(page, { realm });
  ready = await waitLobbyReady(page, { timeoutMs: Math.max(10_000, timeoutMs - (Date.now() - t0)) });
  return {
    ok: ready.ok, how: "bootstrap", bootstrap, mapUrl, status: ready.status, diag,
    reason: ready.ok ? null : (diagText ?? ready.reason ?? `status=${ready.status ?? "null"}`), ms: Date.now() - t0,
  };
}

/**
 * 切到目标场景并等就绪（环境层唯一入口，`travel.go` 服务端交接）。
 *
 * @param {import("@playwright/test").Page} page
 * @param {string|{locId:string}} target 场景 id 或 { locId }
 * @param {object} [opts]
 * @param {boolean} [opts.force]            已在目标也退出重进一次（服务端重新分配席位）
 * @param {number} [opts.travelTimeoutMs]   导航 + 场景连接超时（默认 120s）
 * @param {number} [opts.stableMs]          就绪稳定窗口（默认 1200ms）
 * @param {object} [opts.testInfo]          Playwright testInfo；服务端 pending 心跳续租用例时限
 * @param {string} [opts.realm]             州服（默认 RN_REALM / .env.local）
 * @param {string|number} [opts.epoch]      州服周期（默认从页面读）
 * @param {string} [opts.why]               调用方标记（进审计，如 group-B / manual）
 * @returns {Promise<{ok:boolean, how:"already"|"travel"|"direct-url"|null, locId:string, before:string|null,
 *   leave:object|null, map:object|null, travel:object|null, boot:object|null, ready:object|null,
 *   ms:number, reason?:string, vehicleCleared:boolean}>}
 */
export async function enterScene(page, target, {
  force = false,
  direct = false,
  travelTimeoutMs = 120_000,
  stableMs = 1_200,
  testInfo = null,
  expectOpenid = null,
  realm = process.env.RN_REALM || ENV_REALM,
  epoch = null,
  why = null,
} = {}) {
  const def = target && typeof target === "object" ? target : (SCENES[target] ?? { locId: target });
  const locId = def.locId ?? String(target);
  const t0 = Date.now();
  const before = await readLocId(page);
  const downstreamBefore = await readDownstream(page);
  let realmNow = await page.evaluate(() => { return String(window.__game?.realm?.realm ?? ""); }).catch(() => "");
  const out = {
    ok: false, how: null, locId, before, downstreamBefore, realm: realmNow || null,
    leave: null, map: null, travel: null, boot: null, ready: null, ms: 0, reason: null, vehicleCleared: false,
  };
  const waitReady = () => waitSceneReady(page, {
    locId, stableMs, testInfo, routeFallback: expectOpenid ? () => readRouteOutOfPage(expectOpenid) : null,
    onHeartbeat: (s) => console.log("[gate] route-heartbeat", JSON.stringify({
      why, ms: s.elapsedMs, pending: s.reasons, route: s.route, routeSource: s.routeSource,
      loc: s.locId, realm: s.realm, epoch: s.epoch, server: s.hasServer,
      downstream: s.downstream, loading: s.clientLoading, player: s.playerReady, grid: s.gridReady,
      timeoutRenewed: s.leaseRenewed, testTimeoutMs: s.timeoutMs,
      progressStalledMs: s.progressStalledMs, heartbeatCount: s.heartbeats,
    })),
  });

  const finish = () => {
    out.ms = Date.now() - t0;
    if (!out.ok && !out.reason) {
      out.reason = out.ready && out.ready.ready === false
        ? `scene-not-ready:${(out.ready.reasons ?? []).join(",")}`
        : "scene-not-ready";
    }
    sceneAudit("enter", {
      target: locId, before, downstreamBefore, force, why, ...out,
      ready: out.ready ? {
        ready: out.ready.ready, reasons: out.ready.reasons ?? [], ms: out.ready.ms,
        samples: out.ready.samples ?? null, reasonMs: out.ready.reasonMs ?? null,
      } : null,
    });
    return out;
  };

  // 已在目标且有场景连接：只做就绪门（不碰场景）
  if (before === locId && downstreamBefore && !force) {
    out.how = "already";
    out.ready = await waitReady();
    out.ok = out.ready.ready;
    return finish();
  }

  // intro/新手态（realm=""）：没有州服 lobby，travel.go 不可用；prison 直接按场景 URL 进。
  // direct=true 强制走这条：GM prison reset 后客户端 realm 可能仍是旧值（实测 5），
  // 若按 travel.go 走会卡在 resume/收网通告（bootstrap 120s 超时，报“没有这个操作的权限”）。
  // 必须放在「主菜单出发 bootstrapGame」之前：reset prison 后页面在主菜单，bootstrap 的 ensureRealmViaApi
  // 只会 32003 intro 空等 60s 超时，根本走不到建角/profile.alias 修复。
  if (locId === "prison" && (direct || !realmNow || realmNow === "intro")) {
    // 接口优先：先查 profile.view（/ 必要时 profile.alias 建角 / 写收网回执），再走 direct-url；
    // DOM 建角表单与通告点击仅作旧路径兜底，不再作为主流程。
    out.profile = await ensureIntroProfileReadyViaApi(page).catch((err) => ({ ok: false, reason: String(err?.message ?? err).slice(0, 120) }));
    const lv = await leaveScene(page, { timeoutMs: 30_000 });
    out.leave = lv;
    if (!lv.ok) { out.reason = `leave:${lv.reason}`; return finish(); }
    const boot = await bootSceneUrl(page, locId, {
      // 序章/重置后没有州归属：产品 realmClient.ts:1982-1985 会把 prison 写成 realm=intro&epoch=1；
      // 传旧 realm=5 会进入建角页(loc=null)。direct prison 必须显式使用 intro/1。
      realm: "intro",
      epoch: 1,
      timeoutMs: travelTimeoutMs,
    });
    out.how = "direct-url";
    out.boot = boot;
    if (!boot.ok) { out.reason = boot.reason; return finish(); }
    out.vehicleCleared = await clearStaleVehicle(page);
    out.ready = await waitReady();
    out.ok = out.ready.ready;
    return finish();
  }

  // 主菜单态（不在场景、无 realm、有「出发」按钮）：先起服进州再继续。
  // 旧逻辑直接命中 novice-realm-empty，导致 headless 新起浏览器（停在主菜单）整批 skip。
  if (locId !== "prison" && !before && (!realmNow || realmNow === "intro")) {
    // bootstrapGame 走纯接口 ensureRealmViaApi→gotoRealmResume；不再要求 DOM 已渲染 startBtn。
    out.boot = await bootstrapGame(page, { realm: realm || ENV_REALM || undefined, timeoutMs: 120_000 });
    if (!out.boot.ok) {
      const rsn = String(out.boot.reason ?? "failed");
      out.reason = /intro|32003/i.test(rsn) ? "account-intro-prison:novice-realm-empty(" + rsn + ")" : "bootstrap:" + rsn;
      return finish();
    }
    realmNow = await page.evaluate(() => String(window.__game?.realm?.realm ?? "")).catch(() => "");
    out.realm = realmNow || null;
    if (out.boot.how === "api-intro" || String(out.boot.state?.locId ?? "") === "prison" || !realmNow || realmNow === "intro") {
      out.reason = "account-intro-prison:novice-realm-empty（账号处于序章 intro，目标非 prison）";
      return finish();
    }
  }

  // 新手/红名号序章（loc=prison，realm=""）：没有州服 lobby，travel.go 到城市会被拒；
  // 实测 90s 后报 map:没有这个操作的权限，batch 再重试只会反复回到序章。
  // 必须先完成越狱/入州，不能靠切图重试。
  if (locId !== "prison" && (!realmNow || realmNow === "intro")) {
    const hasServer = await page.evaluate(() => Boolean(window.__game?.hasServer ?? window.__game?.link?.g?.hasServer)).catch(() => false);
    if (!hasServer) {
      out.reason = "novice-realm-empty";
      return finish();
    }
  }

  // 账号处于 intro（profile.realm 为空）时，非 prison 目标不能靠 travel.go/TP 恢复：
  // Lobby.Access→KnownMember 会拒绝 10003，提前归因为 novice-realm-empty 避免 3 分钟 map 超时。
  if (locId !== "prison") {
    const pv = await profileViewViaApi(page).catch(() => null);
    const profRealm = pv?.profile?.realm ?? pv?.realm;
    if (pv?.ok && profRealm !== undefined && !String(profRealm ?? "").trim()) {
      out.reason = "novice-realm-empty（账号处于序章 intro，需完成序章/换已入州账号）";
      return finish();
    }
  }

  // 半加载/断线重连页提前归因：页面文本含载入/断线重连且 30s 内 clientLoading/loc 未恢复，避免后续 map 超时误判。
  if (!before) {
    const readStuck = () => page.evaluate(() => {
      const g = window.__game;
      const txt = String(document.body?.innerText || "").replace(/\s+/g, " ");
      return {
        textHit: /网络连接已断开|尝试重连/.test(txt),
        loading: Boolean(g?.clientLoading ?? g?.link?.g?.clientLoading ?? false),
        loc: g?.loc?.def?.id ?? g?.loc?.id ?? null,
      };
    }).catch(() => ({ textHit: false, loading: false, loc: null }));
    let st0 = await readStuck();
    if (st0.textHit) {
      let cleared = false;
      for (let i = 0; i < 15; i += 1) {
        await page.waitForTimeout(2_000);
        st0 = await readStuck();
        if (st0.loc || (!st0.loading && !st0.textHit)) { cleared = true; break; }
      }
      if (!cleared) { out.reason = "scene-stuck-loading(client-loading,reconnect)"; return finish(); }
    }
  }

  // 1) 退出当前场景（scene.quit，释放服务端 seat）
  const lv = await leaveScene(page, { timeoutMs: 30_000 });
  out.leave = lv;
  if (!lv.ok) { out.reason = `leave:${lv.reason}`; return finish(); }

  // 2) 州地图 + lobby 就绪
  const mp = await ensureMap(page, { realm, epoch });
  out.map = mp;
  if (!mp.ok) { out.reason = `map:${mp.reason ?? mp.status ?? "not-ready"}`; return finish(); }

  // 3) travel.go → 整页导航 → 场景连接
  const tv = await travelGo(page, locId, { timeoutMs: travelTimeoutMs });
  out.travel = tv;
  out.how = "travel";
  if (!tv.ok) { out.reason = tv.reason; return finish(); }

  out.vehicleCleared = await clearStaleVehicle(page);
  out.ready = await waitReady();
  out.ok = out.ready.ready;
  return finish();
}

/**
 * 业务层封装：**保证在目标场景**，失败按数据前置 skip（无 test 上下文则抛错）。
 *
 *   await enterSceneOrSkip(page, "roam", { test, testInfo, reason: "ROW-110" });
 *
 * 已在目标场景且有场景连接时只做一次就绪确认（不换图）；否则走 `enterScene`（travel.go）。
 */
export async function enterSceneOrSkip(page, target, { test = null, testInfo = null, reason = "scene", force = false } = {}) {
  const def = target && typeof target === "object" ? target : (SCENES[target] ?? { locId: target });
  const locId = def.locId ?? String(target);
  const cur = await readScene(page);
  const down = await readDownstream(page);
  if (cur.locId === locId && down && !force) {
    testInfo?.annotations?.push({ type: "text-check", description: `scene: already | ${locId} ${cur.name ?? ""}` });
    return { ok: true, how: "already", locId, name: cur.name, ms: 0 };
  }
  const r = await enterScene(page, target, { force, why: reason, testInfo });
  if (!r.ok) {
    const msg = `data-precondition: 场景无法建立（${reason}：${locId}，${r.reason ?? (r.ready?.reasons ?? []).join(",")}）`;
    if (typeof test?.skip === "function") test.skip(true, msg);
    throw new Error(`[env] ${msg}`);
  }
  testInfo?.annotations?.push({ type: "text-check", description: `scene: ${r.how} | ${locId} in ${r.ms}ms` });
  return { ok: true, how: r.how, locId, name: SCENES[locId]?.name ?? null, ms: r.ms, result: r };
}
