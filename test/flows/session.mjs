/**
 * session：游戏账号身份（OpenID）与会话生命周期（测试环境唯一入口）。
 *
 * 产品事实（源码核对）：
 * - 会话结构 `{openid, token, expires}` 存 **sessionStorage** `redname.realm.session`（关页失效），
 *   读取时 `expires <= now` 即清掉（`game/src/net/realmSession.ts`）。
 * - 登录后 `/me` 返回 `openid`，产品强校验 `me.openid === session.openid`，不一致要求重登
 *   （`game/src/net/realmAuth.ts`）。
 * - `window.__game.realm.openid` 与 `__game.openid` 是**账号身份**；`charId` 才是角色实例。
 *   服务端玩家/座位以 `seat.openid` 为键，档案按 `openid + realm + epoch` 定位。
 *
 * 测试侧原则：
 * 1. OpenID 只从运行时读（页面/会话存储），**不写死**；`RN_OPENID` 只作期望值断言，
 *    防止「跑错号还去做重置档案」这类破坏性操作。
 * 2. 读取带账号切换检测：openid 变化即视为切号，清掉本模块缓存并记审计。
 * 3. 不读取、不打印 token；只记录 token 是否存在与过期时间。
 * 4. 账号过期/不一致由调用方决定 skip/fail（`requireOpenid` 抛 `[env]` 错误）。
 */
import fs from "node:fs";
import path from "node:path";
import { leaveScene } from "./travel.mjs";
import { loadEnv } from "../env.mjs";
import { PATHS, auditFile } from "../instance-paths.mjs";

const STORAGE_KEY = "redname.realm.session";
// token 载体与审计必须按实例隔离：并发时共用会互相覆盖 bundle（跑错号/顶号）。
// `RN_SESSION_BUNDLE` 可显式指定 bundle 路径（本地跑测必须用它，避免覆盖线上会话）。
const BUNDLE_FILE = process.env.RN_SESSION_BUNDLE?.trim() || PATHS.sessionBundle;
const AUDIT = auditFile("session.jsonl");

/** 上一次读到的账号（用于切号检测）；进程内缓存，不跨进程。 */
let last = null;

/** 会话审计（openid 是账号标识，不是凭据；不记录 token）。 */
export function sessionAudit(ev, extra = {}) {
  try {
    fs.mkdirSync(path.dirname(AUDIT), { recursive: true });
    fs.appendFileSync(AUDIT, JSON.stringify({ at: new Date().toISOString(), ev, ...extra }) + "\n");
  } catch { /* 审计失败不影响跑测 */ }
}

/** 期望账号（可选）：只做断言，不作为数据源。 */
export function expectedOpenid() {
  const v = String(process.env.RN_OPENID || "").trim();
  return v || null;
}

/** 纯归一（便于离线单测）：raw 来自页面 evaluate。 */
export function normalizeSession(raw) {
  const r = raw ?? {};
  const stored = r.stored ?? null;
  const openid = r.realmOpenid || r.gameOpenid || stored?.openid || null;
  const expires = Number(stored?.expires);
  return {
    openid,
    realm: r.realm ?? null,
    epoch: r.epoch ?? null,
    scene: r.scene ?? null,
    expiresAt: Number.isFinite(expires) && expires > 0 ? expires : null,
    expiresInSec: Number.isFinite(expires) && expires > 0 ? Math.round(expires - Date.now() / 1000) : null,
    hasToken: Boolean(stored?.hasToken),
    accountMatches: Boolean(r.realmOpenid && r.gameOpenid && r.realmOpenid === r.gameOpenid),
    expired: Number.isFinite(expires) && expires > 0 ? expires <= Date.now() / 1000 : null,
  };
}

/**
 * 读当前游戏账号会话（只读）。
 * @returns {Promise<{openid:string|null, realm:string|null, epoch:number|null,
 *   scene:string|null, expiresAt:number|null, expiresInSec:number|null,
 *   hasToken:boolean, accountMatches:boolean, expired:boolean|null}>}
 */
export async function readGameSession(page) {
  const raw = await page.evaluate((key) => {
    const g = window.__game;
    const r = g?.realm ?? {};
    // 全新浏览器可能停在主菜单：此时 realm 为空，但 lobby 的 view 已有账号身份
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
  const s = normalizeSession(raw);
  if (s.openid && last && last.openid !== s.openid) {
    sessionAudit("switch", { from: last.openid, to: s.openid, realm: s.realm, epoch: s.epoch });
  }
  if (s.openid) last = { openid: s.openid, realm: s.realm, epoch: s.epoch, at: new Date().toISOString() };
  return s;
}

/** 清掉进程内缓存（换号/重登/排障时调用）。 */
export function invalidateSession() {
  last = null;
}

/**
 * 取 OpenID；`expect` 或 `RN_OPENID` 存在时必须一致。
 * 读不到 / 不一致 → 抛 `[env]` 错误（环境前置问题，不是业务断言）。
 */
export async function requireOpenid(page, { expect = null, allowExpired = false } = {}) {
  const s = await readGameSession(page);
  if (!s.openid) throw new Error("[env] openid-missing：页面读不到 __game.realm.openid / __game.openid，也未登录");
  if (s.expired === true && !allowExpired) throw new Error(`[env] session-expired：会话已过期（openid=${s.openid}）`);
  const want = expect || expectedOpenid();
  if (want && want !== s.openid) {
    sessionAudit("mismatch", { want, got: s.openid, realm: s.realm, epoch: s.epoch });
    throw new Error(`[env] openid-mismatch：期望 ${want}，实际 ${s.openid}（拒绝继续，防止操作错账号）`);
  }
  return s;
}

/** 断言当前账号等于期望（不传期望时用 RN_OPENID）；返回会话。 */
export async function assertOpenid(page, expect = null) {
  return requireOpenid(page, { expect });
}

/** 解析游戏 session JWT（只取 sub/exp，不做签名校验；不打印 token）。 */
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

/** 持久化最近一次已加入州服的会话（含 token；文件在 test/.session/，已 gitignore）。 */
export function saveSessionBundle(bundle) {
  try {
    if (!bundle?.openid || !bundle?.token) return false;
    fs.mkdirSync(path.dirname(BUNDLE_FILE), { recursive: true });
    fs.writeFileSync(BUNDLE_FILE, JSON.stringify({ ...bundle, savedAt: new Date().toISOString() }), { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

/** 读 session bundle；token 过期或缺失返回 null（不打印 token）。 */
export function readSessionBundle() {
  try {
    const b = JSON.parse(fs.readFileSync(BUNDLE_FILE, "utf8"));
    if (!b?.openid || !b?.token) return null;
    const exp = Number(b.expires);
    if (Number.isFinite(exp) && exp > 0 && exp * 1000 <= Date.now()) return null;
    return b;
  } catch {
    return null;
  }
}

/**
 * 读 bundle 状态（不打印 token）：`{state:"ok",bundle}` / `{state:"expired",expires}` / `{state:"missing"}`。
 * 用于 token-only 前置：过期时直接提示替换配置，不触发任何登录。
 */
export function readSessionBundleState() {
  try {
    const b = JSON.parse(fs.readFileSync(BUNDLE_FILE, "utf8"));
    if (!b?.openid || !b?.token) return { state: "missing" };
    const exp = Number(b.expires);
    if (Number.isFinite(exp) && exp > 0 && exp * 1000 <= Date.now()) return { state: "expired", expires: exp, openid: b.openid };
    return { state: "ok", bundle: b };
  } catch {
    return { state: "missing" };
  }
}

/** 读页面 sessionStorage 里的游戏 token（用于持久化；不打印）。 */
export async function readSessionToken(page) {
  return page.evaluate((key) => {
    try {
      const s = JSON.parse(window.sessionStorage?.getItem(key) ?? "null");
      return s?.token || null;
    } catch {
      return null;
    }
  }, STORAGE_KEY).catch(() => null);
}

/**
 * 把 session 注入 sessionStorage 并重载，恢复登录态（浏览器重启 / 新 tab 时用）。
 * token 来源：参数 > RN_SESSION_TOKEN；过期/无效返回 ok:false，由调用方回退登录。
 */
export async function seedGameSession(page, { token = process.env.RN_SESSION_TOKEN || null } = {}) {
  if (!token) return { ok: false, reason: "no-token" };
  const decoded = decodeSessionToken(token);
  if (!decoded?.openid) return { ok: false, reason: "token-invalid" };
  if (decoded.expires && decoded.expires * 1000 <= Date.now()) return { ok: false, reason: "token-expired" };
  const expires = decoded.expires || Math.floor(Date.now() / 1000) + 3600;
  // 产品大厅通知连接凭 HttpOnly rn_session Cookie 鉴权（game/src/net/lobbyNotify.ts:1），
  // 浏览器重启/换 Context 后可能只剩 sessionStorage 而丢 Cookie（持久 Cookie 被清），
  // 导致 HTTP /me 正常但 lobby WS 401、页面常驻「网络连接已断开，正在尝试重连…」。
  // 这里按 token 同步同源 Cookie（与产品登录 Set-Cookie 同属性，不打印值）。
  try {
    const origin = new URL(page.url()).origin;
    const ctx = page.context();
    const existing = (await ctx.cookies(origin)).find((c) => c.name === "rn_session");
    if (!existing || existing.value !== token) {
      await ctx.addCookies([{ name: "rn_session", value: token, url: origin, httpOnly: true, secure: true, sameSite: "Lax", expires }]);
    }
  } catch { /* cookie 同步失败不阻断 seed，后续 reload/检查会暴露问题 */ }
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
  for (let i = 0; i < 20; i += 1) {
    await page.waitForTimeout(1000);
    const s = await readGameSession(page).catch(() => null);
    last = s ?? last;
    // 必须等到 realm.openid 变成 token 的 sub；旧 profile/cookie 可能让页面短暂停留在另一个账号
    if (s?.openid === decoded.openid) return { ok: true, openid: s.openid, realm: s.realm, epoch: s.epoch };
  }
  return { ok: false, reason: `openid-mismatch:page=${last?.openid ?? "null"}`, openid: decoded.openid };
}

/**
 * 大厅级进州服（产品 API，不走 UI）：
 *   `__game.link.joinFirst(row)` 内部做 `realm.join` + `navigate(view, "tavern")`，
 *   与点击「选择州服」一致；会整页导航，所以只轮询会话，不依赖地图就绪。
 */
async function pageToken(page) {
  const t = await page.evaluate(() => {
    try { return JSON.parse(sessionStorage.getItem("redname.realm.session") || "null")?.token ?? null; } catch { return null; }
  }).catch(() => null);
  return t || readSessionBundleState()?.bundle?.token || null;
}

/** 读账号当前州服归属：真源是 profile.view 的 realm/epoch（/me 不返回这两个字段，实测恒 null）。 */
export async function profileRealmViaApi(page, { token = null } = {}) {
  const tok = token || await pageToken(page);
  if (!tok) return { ok: false, reason: "no-token" };
  const pv = await realmApiCall(page, { token: tok, action: "profile.view", realm: "permanent", epoch: 1 });
  if (pv.code !== 0) return { ok: false, reason: `profile-view-${pv.code ?? pv.status ?? "fail"}`, code: pv.code ?? null, message: pv.message ?? null };
  return { ok: true, realm: String(pv.data?.realm ?? ""), epoch: Number(pv.data?.epoch) || 0 };
}

/**
 * 接口查询账号完整档案（profile.view，真源；不依赖主菜单/建角 DOM）。
 * 用于接口优先判断：角色名是否已建立、州归属、序章是否已清、收网 verdict 是否待确认。
 */
export async function profileViewViaApi(page, { token = null } = {}) {
  const tok = token || await pageToken(page);
  if (!tok) return { ok: false, reason: "no-token" };
  const pv = await realmApiCall(page, { token: tok, action: "profile.view", realm: "permanent", epoch: 1 });
  if (pv.code !== 0 || !pv.data) {
    return { ok: false, reason: `profile-view-${pv.code ?? pv.status ?? "fail"}`, code: pv.code ?? null, message: pv.message ?? null };
  }
  const p = pv.data;
  return {
    ok: true,
    profile: {
      openid: p.openid ?? null,
      name: String(p.name ?? ""),
      realm: String(p.realm ?? ""),
      epoch: Number(p.epoch) || 0,
      prison_cleared: p.prison_cleared === true,
      alias_locked: p.alias_locked === true,
      sentence: p.sentence ?? null,
      verdict: p.verdict ?? null,
    },
  };
}

/** 由账号名生成合法默认代号（3..24 位拉丁字母/数字/空格，非纯数字）。 */
export function defaultCallsignFromUser(user = process.env.RN_USER || "") {
  const cleaned = String(process.env.RN_CALLSIGN || user || "QA010").replace(/[^A-Za-z0-9 ]/g, "").trim();
  const candidate = cleaned.replace(/\s+/g, " ").slice(0, 20);
  if (candidate.length >= 3 && !/^[0-9]+$/.test(candidate)) return candidate;
  return "QA010";
}

/**
 * 建角接口优先：profile.view 查不到角色名时调用 profile.alias（与产品 runRealmAliasCreation 同一接口），
 * 再回读 profile.view 确认；DOM 建角表单仅作 API 不可用时的兜底，不在选择器层猜。
 */
export async function ensureProfileAliasViaApi(page, { alias = null, token = null, pollMs = 400, timeoutMs = 8_000 } = {}) {
  const tok = token || await pageToken(page);
  if (!tok) return { ok: false, reason: "no-token" };
  let pv = await profileViewViaApi(page, { token: tok });
  if (!pv.ok) return pv;
  if (pv.profile.name) return { ok: true, how: "already", name: pv.profile.name, profile: pv.profile };
  const want = String(alias || defaultCallsignFromUser()).trim();
  if (want.length < 3 || /^[0-9]+$/.test(want)) return { ok: false, reason: "callsign-invalid", profile: pv.profile };
  // 产品 profile.alias 的 HTTP body 只有 {op_id, alias}（realmClient.ts:1520 post 同形）；
  // 不要带 realm_id/cycle_epoch，否则网关按请求参数不合法(10001)拒绝。
  // ACE 内容安全偶尔返回 10009（暂时不可用），按短暂退避重试后再判定失败。
  let aliasRes = null;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    aliasRes = await page.evaluate(async ({ token: tok, alias: next }) => {
      const res = await fetch("/api/realm/profile.alias", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${tok}`,
          "X-Redname-Client-Version": "0.1.0",
          "X-Redname-Client-Proto": "83",
          "X-Redname-Client-Platform": "web",
          "X-Redname-Client-Channel": "web",
        },
        body: JSON.stringify({ op_id: crypto.randomUUID(), alias: next }),
      });
      const j = await res.json().catch(() => null);
      return { ok: res.ok, status: res.status, code: j?.code ?? null, message: j?.message ?? null, data: j?.data ?? null };
    }, { token: tok, alias: want }).catch((err) => ({ ok: false, status: 0, reason: String(err?.message ?? err) }));
    if (aliasRes.code === 0) break;
    const retryable = aliasRes.code === 10009 || !aliasRes.ok || aliasRes.status === 0 || aliasRes.status >= 500;
    if (!retryable || attempt >= 4) break;
    await page.waitForTimeout(1_500 * attempt);
  }
  if (aliasRes.code !== 0) {
    return { ok: false, reason: `profile-alias-${aliasRes.code ?? aliasRes.status ?? "fail"}`, code: aliasRes.code ?? null, message: aliasRes.message ?? null, profile: pv.profile };
  }
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    pv = await profileViewViaApi(page, { token: tok });
    if (pv.ok && pv.profile.name) return { ok: true, how: "api-alias", name: pv.profile.name, profile: pv.profile };
    await page.waitForTimeout(pollMs);
  }
  return { ok: false, reason: "alias-not-visible", profile: pv.profile ?? null };
}

/** 收网回执：把 profile.view 的 sentence/verdict 写入本地回执（等价产品 ui.verdict 的客户端记账），避免通告弹窗拦截开场。 */
export async function primeVerdictReceiptViaApi(page, profile) {
  if (!profile?.openid || !profile?.sentence) return { ok: true, skipped: "no-sentence" };
  const receipt = JSON.stringify([profile.sentence.realm, profile.sentence.epoch, profile.verdict]);
  const ok = await page.evaluate(({ openid, receipt: value }) => {
    try {
      sessionStorage.setItem("redname.verdict." + openid, value);
      localStorage.setItem("redname.verdict." + openid, value);
      return true;
    } catch { return false; }
  }, { openid: profile.openid, receipt }).catch(() => false);
  return { ok, receiptSet: ok };
}

/**
 * 序章入口准备（接口优先）：查 profile.view → 必要时 profile.alias 建角 → 写收网回执；
 * 之后 direct-url 用 realm=intro&epoch=1 进 prison 就不再停在建角页/收网通告。
 */
export async function ensureIntroProfileReadyViaApi(page, { alias = null, token = null } = {}) {
  const tok = token || await pageToken(page);
  if (!tok) return { ok: false, reason: "no-token" };
  let pv = await profileViewViaApi(page, { token: tok });
  if (!pv.ok) return pv;
  let aliasRes = null;
  if (!pv.profile.name) {
    aliasRes = await ensureProfileAliasViaApi(page, { alias, token: tok });
    if (!aliasRes.ok) return { ...aliasRes, via: "api-alias-failed" };
    pv = await profileViewViaApi(page, { token: tok }).catch(() => pv);
  }
  const receipt = await primeVerdictReceiptViaApi(page, pv.profile);
  return { ok: true, via: "api", alias: aliasRes, profile: pv.profile, receipt };
}

/**
 * 把账号归一到目标州服（纯接口）：
 *   profile.realm == target → already
 *   profile.realm == ""     → realm.join（32003 = 序章 intro → {ok:false, intro:true, reason:"novice-realm-empty"}）
 *   profile.realm != target → 场景内先 leaveScene(scene.quit，产品 API) → realm.switch（world.list 取目标 epoch）
 */
export async function ensureRealmViaApi(page, { realm, epoch = null, token = null } = {}) {
  if (!realm) return { ok: false, reason: "realm-missing" };
  const tok = token || await pageToken(page);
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
    return { ok: false, reason: joined.reason || `join-${joined.code ?? "fail"}`, code: joined.code ?? null, message: joined.message ?? null };
  }
  const inScene = await page.evaluate(() => Boolean(window.__game?.loc?.def?.id)).catch(() => false);
  if (inScene) {
    const lv = await leaveScene(page, { timeoutMs: 30_000 }).catch((err) => ({ ok: false, reason: String(err?.message ?? err) }));
    if (!lv.ok) return { ok: false, reason: `leave:${lv.reason ?? "fail"}` };
    await page.waitForTimeout(1500);
  }
  const list = await realmApiCall(page, { token: tok, action: "world.list", realm: "permanent", epoch: 1 });
  const row = list?.data?.realms?.[target];
  if (!row) return { ok: false, reason: "realm-not-found" };
  const toEpoch = Number(row.epoch) || 1;
  const sw = await realmApiCall(page, { token: tok, action: "realm.switch", realm: prof.realm, epoch: prof.epoch || 1, payload: { target, epoch: toEpoch, confirm: true } });
  if (sw.code !== 0) return { ok: false, reason: `switch-${sw.code ?? sw.status ?? "fail"}`, code: sw.code ?? null, message: sw.message ?? null };
  return { ok: true, how: "switched", realm: target, epoch: toEpoch };
}

/** 按 resume URL 进入某州服（纯 URL 导航；客户端 WS 自己连）。 */
export async function gotoRealmResume(page, { realm, epoch }) {
  const u = new URL(page.url());
  await page.goto(`${u.origin}/game/?resume=1&realm=${realm}&epoch=${epoch}`, { waitUntil: "domcontentloaded" }).catch(() => undefined);
}

/**
 * 确保账号已加入目标州服（纯接口；不再依赖大厅 UI link.view / joinFirst）。
 */
export async function ensureRealmJoined(page, { realm = process.env.RN_REALM || loadEnv().RN_REALM || null, epoch = null } = {}) {
  if (!realm) return { ok: false, reason: "realm-missing" };
  const cur = await readGameSession(page).catch(() => null);
  if (cur?.realm && String(cur.realm) === String(realm) && (epoch == null || Number(cur.epoch) === Number(epoch))) {
    return { ok: true, how: "already", realm: cur.realm, epoch: cur.epoch };
  }
  const r = await ensureRealmViaApi(page, { realm, epoch });
  if (!r.ok) return r;
  await gotoRealmResume(page, { realm: r.realm, epoch: r.epoch || 1 });
  for (let i = 0; i < 30; i += 1) {
    await page.waitForTimeout(1000);
    const sess = await readGameSession(page).catch(() => null);
    if (sess?.realm && String(sess.realm) === String(r.realm)) {
      return { ok: true, how: r.how || "api", realm: sess.realm, epoch: sess.epoch, scene: sess.scene };
    }
  }
  return { ok: false, reason: "realm-resume-timeout", realm: r.realm, epoch: r.epoch };
}

/**
 * 纯接口调用大厅 API（/api/realm/<action>）：Bearer + realm_id/cycle_epoch/op_id。
 * 不依赖大厅 UI / link.view；token 有效但「账号不在州服」时可直接 realm.join。
 */
export async function realmApiCall(page, { token, action, realm = "permanent", epoch = 1, payload = {} } = {}) {
  if (!token) return { ok: false, reason: "no-token" };
  return page.evaluate(async ({ token: tok, action: act, realm: r, epoch: e, payload: p }) => {
    const res = await fetch(`/api/realm/${act}`, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tok}`,
        "X-Redname-Client-Version": "0.1.0",
        "X-Redname-Client-Proto": "83",
        "X-Redname-Client-Platform": "web",
        "X-Redname-Client-Channel": "web",
      },
      body: JSON.stringify({ realm_id: r, cycle_epoch: e, op_id: crypto.randomUUID(), ...p }),
    });
    const j = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, code: j?.code ?? null, message: j?.message ?? null, data: j?.data ?? null };
  }, { token, action, realm, epoch, payload }).catch((err) => ({ ok: false, status: 0, reason: String(err?.message ?? err) }));
}

/** 纯接口进州服：world.list 取当前 epoch → realm.join；返回 {ok, realm, epoch, code, message}。 */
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

/**
 * 接口登录：直接 POST /api/realm/login 换 token（与产品 UI 登录完全同一条链路）。
 *
 * 源码依据：
 * - `game/src/net/gen/contract.gen.ts` `login` → `alias: "/api/realm/login"`（public / write）
 * - `game/src/net/realmClient.ts:1595` 登录表单 `realmSignIn` 就是 `post("login", credentials)`
 * - `game/src/ui-components/web/launch/realm-sign-in-form/index.ts:216` 账号模式只组装 `{name,password,op_id}`
 * - 响应 `redname.lobby.LoginResponse`：`{openid, expires, token, activated, require_activation, cdn_sign}`
 *
 * 因此 UI 登录只是同一接口的弹窗壳；自动化默认走本函数，UI 仅作兜底。
 * 返回 { ok, openid, expires, token, status, error }。
 */
export async function acquireSessionToken(page, { user, password, realm = null, epoch = null } = {}) {
  if (!user || !password) return { ok: false, reason: "credentials-missing" };
  const clientVersion = await page.evaluate(() => {
    const m = (document.body?.innerText || "").match(/\bv(\d{2,})\b/);
    return m ? `0.1.${m[1]}` : "0.1.0";
  }).catch(() => "0.1.0");
  const r = await page.evaluate(async ({ name, pass, version }) => {
    const device = localStorage.getItem("redname.tlog.device_id") || crypto.randomUUID();
    const res = await fetch("/api/realm/login", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        "X-Redname-Client-Version": version,
        "X-Redname-Client-Proto": "83",
        "X-Redname-Client-Platform": "web",
        "X-Redname-Client-Channel": "web",
        "X-Redname-Ace-Platform": "2",
        "X-Redname-Device-Id": device,
      },
      body: JSON.stringify({ name, password: pass, op_id: crypto.randomUUID() }),
    });
    const text = await res.text();
    let j = null;
    try { j = JSON.parse(text); } catch { /* ignore */ }
    const d = j?.data ?? j;
    return {
      status: res.status,
      ok: res.ok,
      error: j?.message ?? j?.reason ?? null,
      openid: d?.openid ?? null,
      token: d?.token ?? null,
      expires: d?.expires ?? null,
    };
  }, { name: user, pass: password, version: clientVersion }).catch((err) => ({ ok: false, status: 0, error: String(err?.message ?? err) }));
  if (!r.ok || !r.openid || !r.token) {
    return { ok: false, status: r.status, error: r.error || `login-http-${r.status}` };
  }
  const saved = saveSessionBundle({
    openid: r.openid,
    token: r.token,
    expires: Number(r.expires) || null,
    realm: realm ?? null,
    epoch: epoch ?? null,
    scene: null,
  });
  return { ok: true, openid: r.openid, expires: r.expires, token: r.token, status: r.status, bundle: saved };
}
