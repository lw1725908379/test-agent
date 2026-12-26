/**
 * b02-dev-b02-09（ROW-189）专属 flow：
 *   RN-1127-0191 冷启动/同会话重进 迈阿密海滨特区 计时（新页签关闭旧页，token 仅内存注入 sessionStorage，不打印不落盘）；
 *   RN-1127-0194 M 局部地图片区（8 个 .rn-pc-cm-district + data-wx/wz）与自身位置标记（player:me + worldToMap 投影）；
 *   RN-1127-0195 HUD 身份胶囊（.rn-pc-vitals-pill-text）/ Tab 背包身份 / 普通游客开火被拒（active=-1 + lastShotT 不变）。
 *
 * 产品事实（D:/codes/redname @ e33eb722bb，只读）：
 * - 冷启动恢复 URL：`net/realmClient.ts` 支持 `?resume=1&realm=<r>&epoch=<e>`（`test/flows/session.mjs:404-407 gotoRealmResume` 同形）；
 *   进入场景统一走 `initTestEnv` → `enterScene(travel.go)` + `waitPendingClear` + `ensureOnFoot`。
 * - 8 个片区：`core/locations/miami-city.ts:822`（def.mapDistricts = gameplay.mapDistricts）；
 *   `miami-gameplay.gen.json` mapDistricts 8 项；`ui/panels/map.ts:427-430` 投影；`city-map-view/ground.ts:153,180`
 *   渲染 `.rn-pc-cm-district`（text + data-wx/data-wz）。
 * - 自身位置标记：`ui/panels/map.ts:690-691` 推入 `player:me`（shape player）；`city-map-view/markers.ts:344,361-368`
 *   标 `is-me`、写 `dataset.wx/wz` 与 `left/top %`；投影公式 `ui/localMap.ts:94-96 worldToMap`：u=(w-x)/w, v=(h-z)/h。
 * - HUD 身份：`ui/hudStatus.ts:43-62` `IDENTITY_BUFF.civilian={label:"特区市民"}` → `.rn-pc-vitals-pill-text`
 *   （`ui-components/web/hud/vitals/index.ts:132-156`）；旧文案「普通游客」双容忍（`flows/identity.mjs:41-42`）。
 * - Tab 背包：`core/data/controls.ts:102 menu.inventory:Tab`；`ui/panels/inventory.ts:682-688` registerPanel("inventory")。
 * - 开火被拒：`core/world/combat.ts:1311-1319` fireBlock 对 civilian 返回 "civilian"（不扣弹不改 lastShotT）；
 *   `ui/hudEquipment.ts:151,172` 平民武器槽锁定。
 * - UI 方案：桌面默认 mobile（`ui-shared/pcUiScheme.ts:6,68-93`、`ui-shared/uiScheme.ts`），`main.ts:219-246`
 *   按方案加载 `ui-mobile/pcPresentation` 或 `ui/pcPresentation`；本用例读的 PC DOM（`.rn-pc-cm-district`、
 *   `.rn-pc-cm-marker[data-marker-id]`、`.rn-pc-vitals-pill-text`）只在 `?pcUi=pc` / `robrun.pc-ui-scheme=pc`
 *   下渲染，mobile 方案改用 `.rn-cmv-*` 与隐藏的 `.buff-chip.role`。故前置显式构造 PC 方案并收尾恢复基线。
 * - 迈阿密局部地图当前走珊瑚海岸 GPU 视口：`ui/panels/map.ts:1160` `useCoral = mapKey === "miami"`，
 *   `ui/panels/map.ts:948` `externalViewport: opts.useCoral`，`city-map-view/markers.ts:158-164,360-369`
 *   在外部视口下**不写** `style.left/top`（旧 left/top 百分比判据已过期），改由
 *   `ui-shared/coralMapOverlay.ts:386-451,553-573` 按 `data-wx/wz` 投影到 `style.transform` 且镜头跟随玩家；
 *   故投影误差按「标记中心相对地图平面中心」核算，阈值仍为 0.01。
 */
import { loadEnv } from "../env.mjs";
import { pollUntil } from "./poll.mjs";
import { initTestEnv } from "./env-init.mjs";
import { enterScene } from "./scene.mjs";
import { act } from "./guard.mjs";
import { openLocalMap, closePanelSafe } from "./b01-dev-b01-12.mjs";
import { readGameSession, readSessionToken, readSessionBundle, decodeSessionToken } from "./session.mjs";
import { readIdentityState } from "./identity.mjs";
import { readMaskState } from "./mask.mjs";

const ORIGIN_FALLBACK = "https://rn-test.zaohua.top";
const STORAGE_KEY = "redname.realm.session";
const PC_UI_PREFERENCE_KEY = "robrun.pc-ui-scheme";
let pcUiBaseline;

export const EXPECTED_DISTRICTS = Object.freeze([
  "布里克尔金融区",
  "珊瑚阁花园区",
  "海湾酒店街",
  "海岬沙滩与运动公园",
  "椰林码头区",
  "海湾堤道",
  "小哈瓦那",
  "迈阿密海滨特区港",
]);

function gameOrigin() {
  try { return loadEnv().origin; } catch { return ORIGIN_FALLBACK; }
}

/** 冷启动 resume URL（不打印 token）。 */
export function resumeUrlOf(realm, epoch) {
  const origin = gameOrigin();
  return `${origin}/game/?resume=1&realm=${encodeURIComponent(String(realm ?? ""))}&epoch=${encodeURIComponent(String(epoch ?? 1))}&pcUi=pc`;
}

/** 前置构造 PC UI 方案：记基线 → localStorage 偏好 + `?pcUi=pc` 重载 → 等 `__game`（pcUiScheme.ts:68-93）。 */
export async function enablePcUiScheme(page) {
  const setup = await page.evaluate((key) => {
    const before = localStorage.getItem(key);
    localStorage.setItem(key, "pc");
    const url = new URL(location.href);
    url.searchParams.delete("mobile");
    url.searchParams.delete("touch");
    url.searchParams.set("pcUi", "pc");
    return { before, url: url.href };
  }, PC_UI_PREFERENCE_KEY).catch(() => ({ before: null, url: `${gameOrigin()}/game/?pcUi=pc` }));
  if (pcUiBaseline === undefined) pcUiBaseline = setup.before;
  let gotoError = null;
  try {
    await page.goto(setup.url, { waitUntil: "domcontentloaded", timeout: 60_000 });
  } catch (err) {
    gotoError = String(err?.message ?? err).slice(0, 120);
  }
  const boot = await pollUntil(
    () => page.evaluate(() => {
      return { hasGame: Boolean(window.__game), pcUi: new URLSearchParams(location.search).get("pcUi") };
    }).catch(() => null),
    (s) => Boolean(s && s.hasGame),
    { timeoutMs: 60_000, pollMs: 300, label: "pc-ui-has-game", log: false },
  );
  return {
    ok: boot.ok, url: setup.url, baseline: setup.before,
    reason: boot.ok ? null : `pc-ui-boot-timeout${gotoError ? `:${gotoError}` : ""}`,
  };
}

/** 收尾恢复 UI 方案偏好基线（偏好只影响后续页面启动，当前页 scheme 已缓存）。 */
export async function restorePcUiScheme(page) {
  if (pcUiBaseline === undefined) return { ok: true, already: true };
  const before = pcUiBaseline;
  pcUiBaseline = undefined;
  return page.evaluate((cfg) => {
    if (cfg.value === null) localStorage.removeItem(cfg.key);
    else localStorage.setItem(cfg.key, cfg.value);
    return true;
  }, { key: PC_UI_PREFERENCE_KEY, value: before }).catch(() => false);
}

/** 读当前页会话与 token（只返回是否存在/字段，不把 token 写入日志或 summary）。 */
export async function readColdSessionInfo(page) {
  const sess = await readGameSession(page).catch(() => null);
  let token = await readSessionToken(page).catch(() => null);
  let source = token ? "sessionStorage" : null;
  let bundle = null;
  if (!token) {
    bundle = readSessionBundle();
    if (bundle?.token) { token = bundle.token; source = "bundle"; }
  }
  const decoded = token ? decodeSessionToken(token) : null;
  return {
    hasToken: Boolean(token),
    token: token ?? null,
    tokenSource: source,
    openid: sess?.openid ?? decoded?.openid ?? null,
    realm: sess?.realm ?? null,
    epoch: sess?.epoch ?? null,
    expires: decoded?.expires ?? null,
    accountMatches: sess?.accountMatches === true,
  };
}

async function readLocSnapshot(page) {
  return page.evaluate(() => {
    const g = window.__game;
    const l = g?.loc;
    return {
      locId: l?.def?.id ?? null,
      locName: l?.def?.name ?? null,
      identity: g?.p?.identity ?? null,
      downstream: g?.link?.downstream != null,
      url: String(location.href || "").split(/[?#]/, 1)[0],
    };
  }).catch(() => ({ locId: null, locName: null, identity: null, downstream: false, url: "" }));
}

async function waitLoc(page, want, timeoutMs = 5_000) {
  const hit = await pollUntil(() => readLocSnapshot(page), (s) => Boolean(s && s.locId === want), {
    timeoutMs, pollMs: 250, label: `loc-${want}`, log: false,
  });
  return hit.value ?? (await readLocSnapshot(page));
}

/**
 * 冷启动进入迈阿密：新建页签（注入内存 session）→ 关闭旧游戏页（避免同 profile 双 tab 顶号）→
 * 计时 goto resume URL → initTestEnv(roam, force:true, ensureOnFoot:true)。
 * 返回 activePage（供后续步骤使用；旧页已关闭）。
 */
export async function coldStartEnterMiami(page, { session, testInfo = null, why = "ROW-189" } = {}) {
  if (!session?.hasToken || !session?.token) return { ok: false, stage: "session", reason: "token-missing", activePage: page };
  const decoded = decodeSessionToken(session.token);
  if (!decoded?.openid) return { ok: false, stage: "session", reason: "token-invalid", activePage: page };
  const realm = session.realm;
  const epoch = session.epoch;
  if (!realm || !epoch) return { ok: false, stage: "session", reason: "realm-or-epoch-missing", activePage: page };
  const ctx = page.context();
  let cold = null;
  try {
    cold = await ctx.newPage();
  } catch (err) {
    return { ok: false, stage: "new-page", reason: `new-page-failed:${String(err?.message ?? err).slice(0, 120)}`, activePage: page };
  }
  const expires = Number.isFinite(Number(decoded.expires)) && Number(decoded.expires) > 0
    ? Number(decoded.expires)
    : Math.floor(Date.now() / 1000) + 3600;
  await cold.addInitScript((cfg) => {
    try {
      window.sessionStorage.setItem(cfg.key, JSON.stringify({ openid: cfg.openid, token: cfg.token, expires: cfg.expires }));
    } catch { /* storage may be unavailable on opaque origin */ }
  }, { key: STORAGE_KEY, openid: decoded.openid, token: session.token, expires }).catch(() => undefined);
  // 先开新页再关旧页：避免关闭最后一个 tab 连 Chrome 窗口一起关掉；关闭旧页释放原 WS 会话，避免同账号互顶。
  let oldClosed = false;
  if (page && !page.isClosed()) {
    await page.close().catch(() => undefined);
    oldClosed = page.isClosed();
  }
  await cold.waitForTimeout(350).catch(() => undefined);
  const url = resumeUrlOf(realm, epoch);
  const t0 = Date.now();
  let gotoError = null;
  try {
    await cold.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
  } catch (err) {
    gotoError = String(err?.message ?? err).slice(0, 160);
  }
  const openMs = Date.now() - t0;
  const boot = await pollUntil(
    () => cold.evaluate(() => ({
      hasGame: Boolean(window.__game),
      hasView: Boolean(window.__view),
      url: String(location.href || "").split(/[?#]/, 1)[0],
    })).catch(() => null),
    (s) => Boolean(s && s.hasGame),
    { timeoutMs: 60_000, pollMs: 300, label: "cold-has-game", log: false },
  );
  if (!boot.ok) {
    return {
      ok: false, stage: "boot", reason: `cold-boot-timeout${gotoError ? `:${gotoError}` : ""}`,
      activePage: cold, oldClosed, openMs, coldMs: Date.now() - t0, url,
    };
  }
  const tInit0 = Date.now();
  const init = await initTestEnv(cold, "roam", { force: true, ensureOnFoot: true, testInfo, why: `${why}-cold` })
    .catch((err) => ({ ok: false, reason: String(err?.message ?? err).slice(0, 160), scene: null }));
  const initMs = Date.now() - tInit0;
  const coldMs = Date.now() - t0;
  const loc = init.ok ? await waitLoc(cold, "roam", 5_000) : await readLocSnapshot(cold);
  const ok = Boolean(init.ok && loc.locId === "roam");
  return {
    ok, stage: ok ? "ready" : "entry",
    activePage: cold, oldClosed, openMs, initMs, coldMs, url,
    sceneHow: init.scene?.how ?? null,
    sceneMs: init.scene?.ms ?? null,
    navMs: init.scene?.travel?.navMs ?? null,
    travelMs: init.scene?.travel?.ms ?? null,
    locId: loc.locId, locName: loc.locName,
    reason: ok ? null : (init.reason ?? `cold-loc=${loc.locId ?? "null"}`),
  };
}

/** 同会话内：回火烈鸟礁（motel）→ 再次进入迈阿密（roam），分别记录耗时与场景结果。 */
export async function measureSameSessionReentry(page, { testInfo = null, why = "ROW-189" } = {}) {
  const tHotel = Date.now();
  const hotel = await enterScene(page, "motel", { force: true, why: `${why}-to-motel`, testInfo })
    .catch((err) => ({ ok: false, reason: String(err?.message ?? err).slice(0, 160) }));
  const hotelMs = Date.now() - tHotel;
  const hotelLoc = await waitLoc(page, "motel", 5_000);
  const tRe = Date.now();
  const reenter = await enterScene(page, "roam", { force: true, why: `${why}-reenter`, testInfo })
    .catch((err) => ({ ok: false, reason: String(err?.message ?? err).slice(0, 160) }));
  const reentryMs = Date.now() - tRe;
  const reenterLoc = await waitLoc(page, "roam", 5_000);
  const ok = Boolean(hotel.ok && reenter.ok && hotelLoc.locId === "motel" && reenterLoc.locId === "roam");
  return {
    ok,
    hotelMs, reentryMs,
    hotel: {
      ok: Boolean(hotel.ok), how: hotel.how ?? null, ms: hotel.ms ?? hotelMs,
      travelMs: hotel.travel?.ms ?? null, navMs: hotel.travel?.navMs ?? null,
      locId: hotelLoc.locId, locName: hotelLoc.locName, reason: hotel.reason ?? null,
    },
    reentry: {
      ok: Boolean(reenter.ok), how: reenter.how ?? null, ms: reenter.ms ?? reentryMs,
      travelMs: reenter.travel?.ms ?? null, navMs: reenter.travel?.navMs ?? null,
      locId: reenterLoc.locId, locName: reenterLoc.locName, reason: reenter.reason ?? null,
    },
    reason: ok ? null : (hotel.reason ?? reenter.reason ?? `loc:${hotelLoc.locId ?? "?"}->${reenterLoc.locId ?? "?"}`),
  };
}

/** 读 M 局部地图的片区标签与玩家位置标记（DOM 契约 + 运行时坐标）。 */
export async function readCityMapDistrictSnapshot(page) {
  const raw = await page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0)) return false;
      const cs = getComputedStyle(el);
      return cs.display !== "none" && cs.visibility !== "hidden";
    };
    const txt = (el) => String(el?.innerText || el?.textContent || "").replace(/\s+/g, " ").trim();
    const rectOf = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1),
        cx: +(r.x + r.width / 2).toFixed(1), cy: +(r.y + r.height / 2).toFixed(1),
      };
    };
    const g = window.__game;
    const l = g?.loc;
    const def = l?.def;
    const pl = l?.player;
    const root = document.querySelector('[data-rn-component="city-map-view"]');
    const panel = [...document.querySelectorAll('#ui .panel[data-panel="map"]')].find((e) => e.dataset?.panel === "map" && vis(e)) ?? null;
    const plane = root?.querySelector(".rn-pc-cm-plane") ?? null;
    const districts = [...(root?.querySelectorAll(".rn-pc-cm-districts .rn-pc-cm-district") ?? [])].map((el) => {
      const wx = Number(el.dataset?.wx);
      const wz = Number(el.dataset?.wz);
      const left = Number.parseFloat(String(el.style.left || ""));
      const top = Number.parseFloat(String(el.style.top || ""));
      const cs = getComputedStyle(el);
      return {
        name: txt(el),
        wx: Number.isFinite(wx) ? wx : null,
        wz: Number.isFinite(wz) ? wz : null,
        leftStyle: String(el.style.left || ""),
        topStyle: String(el.style.top || ""),
        leftPct: Number.isFinite(left) ? left : null,
        topPct: Number.isFinite(top) ? top : null,
        visible: vis(el),
        opacity: Number(cs.opacity),
        rect: rectOf(el),
      };
    });
    const marker = root?.querySelector('.rn-pc-cm-marker[data-marker-id="player:me"]') ?? null;
    let playerMarker = null;
    if (marker) {
      const left = Number.parseFloat(String(marker.style.left || ""));
      const top = Number.parseFloat(String(marker.style.top || ""));
      const wx = Number(marker.dataset?.wx);
      const wz = Number(marker.dataset?.wz);
      playerMarker = {
        exists: true,
        visible: vis(marker),
        isMe: marker.classList.contains("is-me"),
        markerId: marker.dataset?.markerId ?? null,
        wx: Number.isFinite(wx) ? wx : null,
        wz: Number.isFinite(wz) ? wz : null,
        leftStyle: String(marker.style.left || ""),
        topStyle: String(marker.style.top || ""),
        leftPct: Number.isFinite(left) ? left : null,
        topPct: Number.isFinite(top) ? top : null,
        coralProj: marker.dataset?.coralProj ?? null,
        transformStyle: String(marker.style.transform || ""),
        rect: rectOf(marker),
      };
    }
    return {
      locId: def?.id ?? null,
      locName: def?.name ?? null,
      w: Number.isFinite(Number(def?.w)) ? Number(def.w) : null,
      h: Number.isFinite(Number(def?.h)) ? Number(def.h) : null,
      player: pl ? { x: Number(pl.x), z: Number(pl.z), y: Number(pl.y) } : null,
      panelOpen: Boolean(panel),
      rootVisible: vis(root),
      planeRect: rectOf(plane),
      districts,
      playerMarker,
      mapDistrictsDef: Array.isArray(def?.mapDistricts)
        ? def.mapDistricts.map((d) => ({ name: String(d?.name ?? ""), x: Number(d?.x), z: Number(d?.z) }))
        : [],
    };
  }).catch(() => null);
  if (!raw) return { ok: false, reason: "eval-error", raw: null };
  const expected = (raw.player && raw.w && raw.h)
    ? { u: (raw.w - raw.player.x) / raw.w, v: (raw.h - raw.player.z) / raw.h }
    : null;
  const marker = raw.playerMarker;
  let projectionError = null;
  let projectionMode = null;
  if (marker && expected && Number.isFinite(marker.leftPct) && Number.isFinite(marker.topPct)) {
    const du = Math.abs(marker.leftPct / 100 - expected.u);
    const dv = Math.abs(marker.topPct / 100 - expected.v);
    projectionError = +Math.max(du, dv).toFixed(4);
    projectionMode = "left-top";
  } else if (marker?.rect && marker.coralProj === "1" && raw.planeRect?.w > 0 && raw.planeRect?.h > 0) {
    const u = (marker.rect.cx - raw.planeRect.x) / raw.planeRect.w;
    const v = (marker.rect.cy - raw.planeRect.y) / raw.planeRect.h;
    projectionError = +Math.max(Math.abs(u - 0.5), Math.abs(v - 0.5)).toFixed(4);
    projectionMode = "coral-viewport";
  }
  const districts = raw.districts ?? [];
  let nearestWorld = null;
  let nearestScreen = null;
  if (raw.player) {
    for (let i = 0; i < districts.length; i += 1) {
      const d = districts[i];
      if (Number.isFinite(d.wx) && Number.isFinite(d.wz)) {
        const dist = Math.hypot(d.wx - raw.player.x, d.wz - raw.player.z);
        if (!nearestWorld || dist < nearestWorld.dist) nearestWorld = { name: d.name, dist: +dist.toFixed(1), wx: d.wx, wz: d.wz };
      }
    }
  }
  if (marker?.rect) {
    for (let i = 0; i < districts.length; i += 1) {
      const d = districts[i];
      if (!d.rect) continue;
      const dist = Math.hypot(d.rect.cx - marker.rect.cx, d.rect.cy - marker.rect.cy);
      if (!nearestScreen || dist < nearestScreen.dist) nearestScreen = { name: d.name, dist: +dist.toFixed(1) };
    }
  }
  const names = districts.map((d) => d.name).filter(Boolean);
  return {
    ok: Boolean(raw.panelOpen && raw.rootVisible),
    reason: raw.panelOpen && raw.rootVisible ? null : "map-panel-not-visible",
    ...raw,
    districtNames: names,
    expectedMarkerPct: expected ? { u: +(expected.u * 100).toFixed(3), v: +(expected.v * 100).toFixed(3) } : null,
    projectionError,
    projectionMode,
    nearestDistrictWorld: nearestWorld,
    nearestDistrictScreen: nearestScreen,
  };
}

/** 真实按 M 打开局部地图（复用 B01-12 openLocalMap：真实按键，失败面板 API 兜底并标 via）。 */
export async function openMapForRow(page, { testInfo = null } = {}) {
  const opened = await openLocalMap(page, { testInfo });
  if (!opened.ok) return { ok: false, via: opened.via ?? null, reason: opened.reason ?? "map-not-open" };
  await pollUntil(() => readCityMapDistrictSnapshot(page), (s) => Boolean(s && s.ok), {
    timeoutMs: 4_000, pollMs: 150, label: "map-districts", log: false,
  });
 return { ok: true, via: opened.via ?? null, state: opened.state ?? null };
}

export async function closeMapForRow(page) {
  return closePanelSafe(page, "map").catch((err) => ({ ok: false, error: String(err?.message ?? err).slice(0, 120) }));
}

/** 读身份/HUD 胶囊/Tab 面板/武器快照。 */
export async function readIdentityHudSnapshot(page) {
  const raw = await page.evaluate(() => {
    const tx = (el) => String(el?.innerText || el?.textContent || "").replace(/\s+/g, " ").trim();
    const vis = (el) => Boolean(el && el.getClientRects().length > 0 && !el.hidden);
    const g = window.__game;
    const l = g?.loc;
    const pl = l?.player;
    const p = g?.p;
    const vitals = document.querySelector('[data-rn-component="vitals"]');
    const pills = vitals ? [...vitals.querySelectorAll(".rn-pc-vitals-pill-text")].filter(vis).map(tx).filter(Boolean) : [];
    const rolePill = pills.find((t) => /普通游客|特区市民|红名劫匪|红名选手|海湾巡警|警察/.test(t)) ?? null;
    const body = document.body?.innerText || "";
    const panels = [...document.querySelectorAll("#ui .panel[data-panel]")]
      .filter((e) => e.offsetParent !== null || e.getClientRects().length > 0)
      .map((e) => e.dataset?.panel ?? "");
    const invEl = [...document.querySelectorAll('#ui .panel[data-panel="inventory"]')].find(vis) ?? null;
    const toasts = [...document.querySelectorAll(".hud-toasts *, .hud-toast, .toast")].map(tx).filter(Boolean).slice(-6);
    const w = pl && Number.isInteger(pl.active) && pl.active >= 0 ? (pl.weapons?.[pl.active] ?? null) : null;
    return {
      locId: l?.def?.id ?? null,
      locName: l?.def?.name ?? null,
      identity: p?.identity ?? null,
      masked: Boolean(pl?.masked),
      alive: pl?.alive ?? null,
      hudPills: pills,
      hudRolePill: rolePill,
      hudTourist: /普通游客|特区市民/.test(body),
      bodyHead: body.replace(/\s+/g, " ").slice(0, 200),
      panels,
      invPanel: Boolean(invEl),
      invText: invEl ? tx(invEl).slice(0, 800) : "",
      weapon: {
        active: pl && Number.isInteger(pl.active) ? pl.active : -1,
        id: w?.id ?? null,
        ammo: Number.isFinite(Number(w?.ammo)) ? Number(w.ammo) : null,
      },
      lastShotT: Number.isFinite(Number(pl?.lastShotT)) ? Number(pl.lastShotT) : null,
      inCar: Boolean(pl?.vehicle),
      pointerLock: Boolean(document.pointerLockElement),
      toasts,
    };
  }).catch(() => null);
  if (!raw) return { ok: false, reason: "eval-error", raw: null };
  const idState = await readIdentityState(page).catch(() => null);
  const maskState = await readMaskState(page).catch(() => null);
  return {
    ok: true,
    ...raw,
    identityState: idState ? {
      locId: idState.locId, locName: idState.locName, identity: idState.identity,
      hudTourist: idState.hudTourist, panelIds: idState.panelIds, weapon: idState.weapon,
      lastShotT: idState.lastShotT, inCar: idState.inCar,
    } : null,
    maskState: maskState ? { locId: maskState.locId, identity: maskState.identity, masked: maskState.masked } : null,
  };
}

/** 真实按 Tab 打开背包/面板并轮询到面板可见。 */
export async function openTabInventory(page, { testInfo = null, reason = "ROW-189-tab" } = {}) {
  await page.bringToFront().catch(() => undefined);
  await act(page, async () => { await page.keyboard.press("Tab"); }, {
    aliveProbe: false, allowPromptMenu: true, testInfo, reason,
  });
  const hit = await pollUntil(() => readIdentityHudSnapshot(page), (s) => Boolean(s && s.panels.length > 0), {
    timeoutMs: 6_000, pollMs: 200, label: "tab-panel-open", log: false,
  });
  const state = hit.value ?? (await readIdentityHudSnapshot(page));
  return { ok: Boolean(hit.ok && state?.panels?.length), ms: hit.ms ?? null, state };
}

export async function closeTabInventory(page, { testInfo = null, reason = "ROW-189-tab-close" } = {}) {
  const cur = await readIdentityHudSnapshot(page);
  if (!cur || !cur.panels?.length) return { ok: true, already: true };
  await act(page, async () => { await page.keyboard.press("Tab"); }, {
    aliveProbe: false, allowPromptMenu: true, testInfo, reason,
  });
  const hit = await pollUntil(() => readIdentityHudSnapshot(page), (s) => Boolean(s && s.panels.length === 0), {
    timeoutMs: 3_000, pollMs: 150, label: "tab-panel-close", log: false,
  });
  return { ok: Boolean(hit.ok), ms: hit.ms ?? null };
}

/** 普通游客尝试按 1 + 左键开火（真实输入）；返回前后权威状态，不做判定。 */
export async function attemptFireAsCivilian(page, { testInfo = null, reason = "ROW-189-fire" } = {}) {
  await page.bringToFront().catch(() => undefined);
  let before = null;
  let after = null;
  let pointerLock = null;
  const res = await act(page, async () => {
    before = await readIdentityHudSnapshot(page);
    await page.keyboard.press("1");
    await page.waitForTimeout(350);
    const vp = await page.evaluate(() => ({ w: Number(innerWidth), h: Number(innerHeight) }));
    const cx = Math.round(vp.w / 2);
    const cy = Math.round(vp.h / 2);
    await page.mouse.move(cx, cy).catch(() => undefined);
    await page.mouse.down().catch(() => undefined);
    await page.waitForTimeout(140);
    await page.mouse.up().catch(() => undefined);
    await page.waitForTimeout(450);
    pointerLock = await page.evaluate(() => Boolean(document.pointerLockElement)).catch(() => false);
    after = await readIdentityHudSnapshot(page);
  }, { aliveProbe: false, allowPromptMenu: true, testInfo, reason });
  return { ok: Boolean(before && after), before, after, pointerLock, guard: res.guard ?? null };
}
