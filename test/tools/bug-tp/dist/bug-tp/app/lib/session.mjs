/**
 * session：游戏账号会话（移植自 test/flows/session.mjs，去掉仓库内 bundle/审计依赖）。
 *
 * 产品事实（源码核对）：
 * - 会话结构 `{openid, token, expires}` 存 sessionStorage `redname.realm.session`（关页失效）；
 * - `expires <= now` 即清掉（game/src/net/realmSession.ts）；
 * - 大厅 API：`POST /api/realm/<action>`，Bearer token + `{realm_id, cycle_epoch, op_id}`。
 */
import { leaveScene } from "./travel.mjs";
import { realmLobbyCall, gameOrigin } from "./login.mjs";

const STORAGE_KEY = "redname.realm.session";

export function decodeSessionToken(token) {
  try {
    const part = String(token || "").split(".")[1];
    if (!part) return null;
    const payload = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    const openid = typeof payload?.sub === "string" ? payload.sub : null;
    const expires = Number.isFinite(Number(payload?.exp)) ? Number(payload.exp) : null;
    return { openid, expires, slot: payload?.slot ?? null, issuer: payload?.iss ?? null };
  } catch {
    return null;
  }
}

/** 读当前游戏账号会话（只读，不打印 token）。 */
export async function readGameSession(page) {
  const raw = await page.evaluate((key) => {
    const g = window.__game;
    const r = g?.realm ?? {};
    const view = g?.link?.view ?? g?.view ?? {};
    let stored = null;
    try {
      const s = JSON.parse(window.sessionStorage?.getItem(key) ?? "null");
      if (s && typeof s === "object") stored = { openid: s.openid ?? null, expires: s.expires ?? null, hasToken: Boolean(s.token) };
    } catch { /* 存储损坏按无会话处理 */ }
    const epochRaw = Number.isFinite(Number(r.epoch)) ? Number(r.epoch) : Number(view.epoch);
    return {
      realmOpenid: r.openid ?? view.openid ?? null,
      gameOpenid: g?.openid ?? view.openid ?? null,
      realm: r.realm ?? view.realm ?? null,
      epoch: Number.isFinite(epochRaw) ? epochRaw : null,
      scene: r.scene ?? g?.loc?.def?.id ?? null,
      stored,
    };
  }, STORAGE_KEY).catch(() => null);
  const r = raw ?? {};
  const stored = r.stored ?? null;
  const openid = r.realmOpenid ?? r.gameOpenid ?? stored?.openid ?? null;
  const expires = Number(stored?.expires);
  return {
    openid,
    realm: r.realm ?? null,
    epoch: r.epoch ?? null,
    scene: r.scene ?? null,
    expiresAt: Number.isFinite(expires) && expires > 0 ? expires : null,
    hasToken: Boolean(stored?.hasToken),
    accountMatches: Boolean(r.realmOpenid && r.gameOpenid && r.realmOpenid === r.gameOpenid),
    expired: Number.isFinite(expires) && expires > 0 ? expires <= Date.now() / 1000 : null,
  };
}

/** 把 token 注入 sessionStorage 并重载，恢复登录态（浏览器重启/新页时用）。 */
export async function seedGameSession(page, token) {
  if (!token) return { ok: false, reason: "no-token" };
  const decoded = decodeSessionToken(token);
  if (!decoded?.openid) return { ok: false, reason: "token-invalid" };
  if (decoded.expires && decoded.expires * 1000 <= Date.now()) return { ok: false, reason: "token-expired" };
  const expires = decoded.expires || Math.floor(Date.now() / 1000) + 3600;
  const stored = await page.evaluate(({ openid, token: gameToken, expires: exp }) => {
    try {
      window.sessionStorage?.setItem("redname.realm.session", JSON.stringify({ openid, token: gameToken, expires: exp }));
      return true;
    } catch {
      return false;
    }
  }, { openid: decoded.openid, token, expires }).catch(() => false);
  if (!stored) return { ok: false, reason: "storage-denied" };
  await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
  let last = null;
  for (let i = 0; i < 8; i += 1) {
    await page.waitForTimeout(i === 0 ? 400 : 800).catch(() => {});
    const s = await page.evaluate((key) => {
      try {
        const g = window.__game;
        const r = g?.realm ?? {};
        const view = g?.link?.view ?? g?.view ?? {};
        let stored = null;
        try { stored = JSON.parse(window.sessionStorage?.getItem(key) ?? "null"); } catch { stored = null; }
        return {
          openid: r.openid ?? g?.openid ?? view.openid ?? stored?.openid ?? null,
          realm: r.realm ?? view.realm ?? null,
          hasToken: Boolean(stored?.token),
          href: location.href,
        };
      } catch (e) { return { error: String(e?.message ?? e).slice(0, 120) }; }
    }, STORAGE_KEY).catch((e) => ({ error: String(e?.message ?? e).slice(0, 120) }));
    last = s ?? last;
    if (s?.openid === decoded.openid) return { ok: true, openid: s.openid, realm: s.realm ?? null, via: "openid" };
    // 主菜单（「出发 / 进入州地图」）往往不暴露 realm.openid；有注入 token 即可去归州 + resume
    if (s?.hasToken) return { ok: true, openid: decoded.openid, via: "storage-token", href: s.href };
  }
  return { ok: false, reason: `token-inject-failed(page=${last?.openid ?? "null"} err=${last?.error ?? "-"} href=${last?.href ?? "-"})`, openid: decoded.openid };
}

/** 纯接口调用大厅 API（/api/realm/<action>）。 */
function pageOrigin(page) {
  try { return new URL(page.url()).origin; } catch { return gameOrigin(); }
}

export async function realmApiCall(page, { token, action, realm = "permanent", epoch = 1, payload = {} } = {}) {
  return realmLobbyCall({ gameUrl: pageOrigin(page), token, action, realm, epoch, payload });
}

export async function readSessionToken(page) {
  return page.evaluate((key) => {
    try { return JSON.parse(window.sessionStorage?.getItem(key) ?? "null")?.token || null; } catch { return null; }
  }, STORAGE_KEY).catch(() => null);
}

export async function profileRealmViaApi(page, { token = null } = {}) {
  const tok = token || await readSessionToken(page);
  if (!tok) return { ok: false, reason: "no-token" };
  const pv = await realmApiCall(page, { token: tok, action: "profile.view", realm: "permanent", epoch: 1 });
  if (pv.code !== 0) return { ok: false, reason: `profile-view-${pv.code ?? pv.status ?? "fail"}`, code: pv.code ?? null, message: pv.message ?? null };
  return { ok: true, realm: String(pv.data?.realm ?? ""), epoch: Number(pv.data?.epoch) || 0 };
}

/** 纯接口进州服：world.list 取当前 epoch → realm.join。 */
export async function joinRealmViaApi(page, { token, realm } = {}) {
  if (!realm) return { ok: false, reason: "realm-missing" };
  const list = await realmApiCall(page, { token, action: "world.list", realm: "permanent", epoch: 1 });
  const rows = list?.data?.realms ?? {};
  const row = rows[String(realm)];
  if (!row) return { ok: false, reason: "realm-not-found", worlds: Object.keys(rows) };
  const epoch = Number(row.epoch) || 1;
  const join = await realmApiCall(page, { token, action: "realm.join", realm: String(realm), epoch });
  return { ok: join?.code === 0, realm: String(realm), epoch, code: join?.code ?? null, message: join?.message ?? null, status: join?.status ?? null };
}

/** 把账号归一到目标州服（纯接口）。 */
export async function ensureRealmViaApi(page, { realm, epoch = null, token = null } = {}) {
  if (!realm) return { ok: false, reason: "realm-missing" };
  const tok = token || await readSessionToken(page);
  if (!tok) return { ok: false, reason: "no-token" };
  const prof = await profileRealmViaApi(page, { token: tok });
  if (!prof.ok) return prof;
  const target = String(realm);
  if (prof.realm === target && (epoch == null || prof.epoch === Number(epoch))) {
    return { ok: true, how: "already", realm: target, epoch: prof.epoch || Number(epoch) || 1 };
  }
  if (!prof.realm) {
    const joined = await joinRealmViaApi(page, { token: tok, realm: target });
    if (joined.ok) return { ok: true, how: "joined", realm: joined.realm, epoch: joined.epoch };
    if (joined.code === 32003) return { ok: false, reason: "novice-realm-empty", intro: true, code: 32003 };
    return { ok: false, reason: joined.reason || `join-${joined.code ?? "fail"}`, code: joined.code ?? null, message: joined.message ?? null, worlds: joined.worlds };
  }
  const inScene = await page.evaluate(() => Boolean(window.__game?.loc?.def?.id)).catch(() => false);
  if (inScene) {
    const lv = await leaveScene(page, { timeoutMs: 30_000 }).catch((err) => ({ ok: false, reason: String(err?.message ?? err) }));
    if (!lv.ok) return { ok: false, reason: `leave:${lv.reason ?? "fail"}` };
    await page.waitForTimeout(1500);
  }
  const list = await realmApiCall(page, { token: tok, action: "world.list", realm: "permanent", epoch: 1 });
  const row = list?.data?.realms?.[target];
  if (!row) return { ok: false, reason: "realm-not-found", worlds: Object.keys(list?.data?.realms ?? {}), profile: prof.realm, code: list?.code ?? null, message: list?.message ?? null };
  const toEpoch = Number(row.epoch) || 1;
  const sw = await realmApiCall(page, { token: tok, action: "realm.switch", realm: prof.realm, epoch: prof.epoch || 1, payload: { target, epoch: toEpoch, confirm: true } });
  if (sw.code !== 0) {
    return {
      ok: true,
      how: "keep-current",
      realm: prof.realm,
      epoch: prof.epoch || 1,
      switchFailed: { code: sw.code ?? null, message: sw.message ?? null, wanted: target },
    };
  }
  return { ok: true, how: "switched", realm: target, epoch: toEpoch };
}

export async function gotoRealmResume(page, { realm, epoch }) {
  const u = new URL(page.url());
  await page.goto(`${u.origin}/game/?resume=1&realm=${realm}&epoch=${epoch}`, { waitUntil: "domcontentloaded" }).catch(() => undefined);
}

/** 确保账号已加入目标州服（纯接口）。 */
export async function ensureRealmJoined(page, { realm, epoch = null, token = null } = {}) {
  if (!realm) return { ok: false, reason: "realm-missing" };
  const cur = await readGameSession(page).catch(() => null);
  if (cur?.realm && String(cur.realm) === String(realm) && (epoch == null || Number(cur.epoch) === Number(epoch))) {
    return { ok: true, how: "already", realm: cur.realm, epoch: cur.epoch };
  }
  const r = await ensureRealmViaApi(page, { realm, epoch, token });
  if (!r.ok) return r;
  await gotoRealmResume(page, { realm: r.realm, epoch: r.epoch || 1 });
  for (let i = 0; i < 30; i += 1) {
    await page.waitForTimeout(1000).catch(() => {});
    const sess = await readGameSession(page).catch(() => null);
    if (sess?.realm && String(sess.realm) === String(r.realm)) {
      return { ok: true, how: r.how || "api", realm: sess.realm, epoch: sess.epoch, scene: sess.scene };
    }
    if (sess?.openid && !sess.hasToken) return { ok: false, reason: "realm-resume-login-lost" };
  }
  return { ok: false, reason: "realm-resume-timeout", realm: r.realm, epoch: r.epoch };
}
