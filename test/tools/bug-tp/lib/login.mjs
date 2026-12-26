/**
 * 大厅接口登录：账号密码换 JWT，不走 UI 表单。
 *
 * 与产品登录表单同一链路（realmClient.ts post("login", {name,password,op_id})）。
 * 不打印 password / token。
 */
import { randomUUID } from "node:crypto";

export function gameOrigin(gameUrl) {
  const raw = String(gameUrl || "").trim() || "https://rn-test.zaohua.top/game";
  try {
    return new URL(raw).origin;
  } catch {
    return "https://rn-test.zaohua.top";
  }
}

/**
 * @param {{ gameUrl?: string, name: string, password: string }} opts
 * @returns {Promise<{
 *   ok: boolean,
 *   openid?: string,
 *   token?: string,
 *   expires?: number,
 *   activated?: boolean,
 *   requireActivation?: boolean,
 *   code?: number,
 *   status?: number,
 *   message?: string,
 *   reason?: string,
 * }>}
 */
export async function loginByPassword({ gameUrl, name, password } = {}) {
  const user = String(name || "").trim();
  const pass = String(password || "");
  if (!user || !pass) return { ok: false, reason: "credentials-missing" };
  const origin = gameOrigin(gameUrl);
  const url = `${origin}/api/realm/login`;
  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Redname-Client-Version": "0.1.0",
        "X-Redname-Client-Proto": "83",
        "X-Redname-Client-Platform": "web",
        "X-Redname-Client-Channel": "web",
        "X-Redname-Ace-Platform": "2",
        "X-Redname-Device-Id": randomUUID(),
      },
      body: JSON.stringify({ name: user, password: pass, op_id: randomUUID() }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    return { ok: false, reason: `login-network:${String(e?.message ?? e).slice(0, 120)}` };
  }
  const j = await res.json().catch(() => null);
  const d = j?.data ?? {};
  if (j?.code !== 0 || !d?.token || !d?.openid) {
    return {
      ok: false,
      status: res.status,
      code: j?.code ?? null,
      message: j?.message ?? null,
      reason: `login-${j?.code ?? res.status}${j?.message ? `:${j.message}` : ""}`,
    };
  }
  return {
    ok: true,
    openid: String(d.openid),
    token: String(d.token),
    expires: Number(d.expires) || null,
    activated: d.activated !== false,
    requireActivation: d.require_activation === true,
    status: res.status,
    code: 0,
  };
}

/** 纯 Node 归州：profile.view → join / switch。不进页面、不 leaveScene，避免卡住登录页点击。 */
export async function ensureRealmForToken({ gameUrl, token, realm = null, epoch = null } = {}) {
  if (!token) return { ok: false, reason: "no-token" };
  const prof = await realmLobbyCall({ gameUrl, token, action: "profile.view", realm: "permanent", epoch: 1 });
  if (prof.code !== 0) {
    return { ok: false, reason: `profile-view-${prof.code ?? prof.status ?? "fail"}`, code: prof.code ?? null, message: prof.message ?? null };
  }
  const have = String(prof.data?.realm ?? "");
  const haveEpoch = Number(prof.data?.epoch) || 0;
  const want = String(realm || "").trim() || have;
  if (!want) return { ok: false, reason: "realm-missing", profile: have };
  if (have === want && (epoch == null || haveEpoch === Number(epoch))) {
    return { ok: true, how: "already", realm: want, epoch: haveEpoch || Number(epoch) || 1 };
  }
  const list = await realmLobbyCall({ gameUrl, token, action: "world.list", realm: "permanent", epoch: 1 });
  const rows = list.data?.realms ?? {};
  const row = rows[String(want)];
  if (!row) {
    if (have) return { ok: true, how: "keep-current", realm: have, epoch: haveEpoch || 1, worlds: Object.keys(rows), wanted: want };
    return { ok: false, reason: "realm-not-found", worlds: Object.keys(rows), code: list.code ?? null, message: list.message ?? null };
  }
  const toEpoch = Number(row.epoch) || Number(epoch) || 1;
  if (!have) {
    const join = await realmLobbyCall({ gameUrl, token, action: "realm.join", realm: String(want), epoch: toEpoch });
    if (join.code === 32003) return { ok: false, reason: "novice-realm-empty", intro: true, code: 32003 };
    if (join.code !== 0) return { ok: false, reason: `join-${join.code ?? join.status ?? "fail"}`, code: join.code ?? null, message: join.message ?? null };
    return { ok: true, how: "joined", realm: String(want), epoch: toEpoch };
  }
  const sw = await realmLobbyCall({
    gameUrl, token, action: "realm.switch", realm: have, epoch: haveEpoch || 1,
    payload: { target: String(want), epoch: toEpoch, confirm: true },
  });
  if (sw.code !== 0) {
    return { ok: true, how: "keep-current", realm: have, epoch: haveEpoch || 1, switchFailed: { code: sw.code, message: sw.message, wanted: want } };
  }
  return { ok: true, how: "switched", realm: String(want), epoch: toEpoch };
}

export function maskOpenid(openid) {
  const s = String(openid || "");
  if (s.length < 12) return s ? `${s.slice(0, 4)}…` : "";
  return `${s.slice(0, 8)}…${s.slice(-6)}`;
}

/** Node 直调大厅（不经过页面 evaluate，避免主菜单卡住导致 world.list 空对象 → realm-not-found）。 */
export async function realmLobbyCall({ gameUrl, token, action, realm = "permanent", epoch = 1, payload = {} } = {}) {
  if (!token) return { ok: false, reason: "no-token" };
  const origin = gameOrigin(gameUrl);
  let res;
  try {
    res = await fetch(`${origin}/api/realm/${action}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        "X-Redname-Client-Version": "0.1.0",
        "X-Redname-Client-Proto": "83",
        "X-Redname-Client-Platform": "web",
        "X-Redname-Client-Channel": "web",
      },
      body: JSON.stringify({ realm_id: realm, cycle_epoch: epoch, op_id: randomUUID(), ...payload }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    return { ok: false, status: 0, reason: `lobby-network:${String(e?.message ?? e).slice(0, 120)}` };
  }
  const j = await res.json().catch(() => null);
  return { ok: res.ok && j?.code === 0, status: res.status, code: j?.code ?? null, message: j?.message ?? null, data: j?.data ?? null };
}
