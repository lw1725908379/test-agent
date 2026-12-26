/**
 * admin-api：管理后台（rn-admin-test）HTTP 客户端。
 *
 * 用途：调用**只在 Admin 主机上暴露**的服务端动作（如 `gm.guide.reset` 重置剧情）。
 * 游戏页的 `g.backend.gm.adminCall` 只能打到游戏 origin 的 `/api/admin/*`，新动作不一定有路由
 * （实测 `rn-test.zaohua.top/api/admin/gm.guide.reset` → 404，`rn-admin-test.zaohua.top` → 有路由）。
 *
 * 认证：POST `/api/admin/auth.login`（`{username, password}`，与客户端账号一致），
 * 会话来自 `Set-Cookie`（HttpOnly；同源 fetch 自动带）。账号密码默认取 `.env.local` 的
 * `RN_USER` / `RN_PASSWORD`，可用 `RN_ADMIN_USER` / `RN_ADMIN_PASSWORD` 覆盖；**不打印、不落盘**。
 *
 * 返回统一 `{ ok, status, data, error }`；响应体兼容 `{code:0,data}` 与直接对象。
 */
import { loadEnv } from "../env.mjs";

export const ADMIN_BASE = () => process.env.RN_ADMIN_BASE || "https://rn-admin-test.zaohua.top";

let cookie = "";
let bearer = "";
/** Admin 会话到期时间（ms）；0=未知（靠 401 兜底）。 */
let expiresAt = 0;
/** 登录单飞：并发调用共享同一次登录，避免互相顶掉会话。 */
let loginPromise = null;

/** 清掉内存里的会话（换账号/排障用）。 */
export function resetAdminSession() {
  cookie = "";
  bearer = "";
  expiresAt = 0;
  loginPromise = null;
}

/** 只读会话状态（不含 token/cookie 值），供报告与续期判断。 */
export function adminSession() {
  const left = expiresAt > 0 ? expiresAt - Date.now() : null;
  return {
    loggedIn: Boolean(cookie || bearer),
    expiresAt: expiresAt > 0 ? expiresAt : null,
    expiresInSec: left === null ? null : Math.round(left / 1000),
    expired: left !== null && left <= 0,
    cookie: Boolean(cookie),
    bearer: Boolean(bearer),
  };
}

function headers(extra = {}) {
  return {
    "Content-Type": "application/json",
    "X-Redname-Request": "1",
    ...(cookie ? { Cookie: cookie } : {}),
    ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
    ...extra,
  };
}

/**
 * 登录 Admin 后台（幂等 + 单飞；会话到期前 60s 自动重登）。
 * @returns {Promise<{ok:boolean,status:number,cookie:boolean,bearer:boolean,reused?:boolean,expiresAt?:number|null,data?:object|null,error?:string|null}>}
 */
export async function adminLogin({ base = ADMIN_BASE(), username, password, force = false } = {}) {
  const fresh = expiresAt > 0 ? Date.now() < expiresAt - 60_000 : true;
  if (!force && (cookie || bearer) && fresh) {
    return { ok: true, status: 0, cookie: Boolean(cookie), bearer: Boolean(bearer), reused: true, expiresAt: expiresAt || null, data: null, error: null };
  }
  if (loginPromise) return loginPromise;
  loginPromise = doLogin({ base, username, password }).finally(() => { loginPromise = null; });
  return loginPromise;
}

async function doLogin({ base, username, password }) {
  const env = loadEnv();
  const u = username ?? process.env.RN_ADMIN_USER ?? process.env.RN_GM_OPERATOR_USER ?? env.RN_USER;
  const p = password ?? process.env.RN_ADMIN_PASSWORD ?? process.env.RN_GM_OPERATOR_PASSWORD ?? env.RN_PASSWORD;
  if (!u || !p) return { ok: false, status: 0, cookie: false, bearer: false, expiresAt: null, data: null, error: "缺少 Admin 账号密码（RN_ADMIN_USER/RN_ADMIN_PASSWORD 或 RN_USER/RN_PASSWORD）" };
  let res;
  try {
    res = await fetch(`${base}/api/admin/auth.login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Redname-Request": "1" },
      body: JSON.stringify({ username: u, password: p }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    return { ok: false, status: 0, cookie: false, bearer: false, expiresAt: null, data: null, error: `network:${String(err?.message ?? err).slice(0, 120)}` };
  }
  const setCookies = typeof res.headers.getSetCookie === "function"
    ? res.headers.getSetCookie()
    : String(res.headers.get("set-cookie") ?? "").split(/,(?=[^;]+=)/).filter(Boolean);
  const c = setCookies.map((s) => String(s).split(";")[0].trim()).filter(Boolean).join("; ");
  if (c) cookie = c;
  const json = await res.json().catch(() => null);
  const code = typeof json?.code === "number" ? json.code : null;
  const ok = res.ok && (code === null || code === 0) && json?.ok !== false;
  const data = json?.data ?? json;
  if (ok) {
    if (typeof data?.access_token === "string" && data.access_token) bearer = data.access_token;
    const ms = Number(data?.expires_at_ms);
    expiresAt = Number.isFinite(ms) && ms > 0 ? ms : 0;
  } else {
    cookie = "";
    bearer = "";
    expiresAt = 0;
  }
  return {
    ok,
    status: res.status,
    cookie: Boolean(cookie),
    bearer: Boolean(bearer),
    expiresAt: expiresAt || null,
    data: ok ? { display_name: data?.display_name ?? null, hasToken: Boolean(bearer) } : null,
    error: ok ? null : String(json?.message ?? json?.reason ?? `HTTP ${res.status}`),
  };
}

/** 读类动作（不需要 op 操作号）；其余写动作自动补 `op.op_id`。 */
const READ_ACTION = /^auth\.|^rbac\.|\.(list|get|inspect|me)$|^ops\.deployment$/;

function withOp(action, body, op, cycleEpoch) {
  const b = body ?? {};
  if (op === false || b.op) return b;
  const need = op === true || !READ_ACTION.test(action);
  if (!need) return b;
  // 产品 Admin 前端 AY()：op_id = "<action>:<uuid>"，服务端会按 action 前缀校验
  const id = `${action}:${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;
  const ep = Number(cycleEpoch);
  return { ...b, op: { op_id: id, ...(Number.isFinite(ep) && ep > 0 ? { cycle_epoch: ep } : {}) } };
}

/** 到期前 60s 主动续期（未知过期时间时保持现状，靠 401 兜底重登）。 */
async function ensureFresh(base) {
  if (!(cookie || bearer)) return;
  if (expiresAt > 0 && Date.now() >= expiresAt - 60_000) {
    await adminLogin({ base, force: true }).catch(() => null);
  }
}

/**
 * 调 Admin 动作：POST `/api/admin/<action>`。
 * 写动作自动补操作号（服务端要求「写请求必须携带操作号」）；401/未登录会自动重登一次。
 * @param {object} [opts]
 * @param {boolean|null} [opts.op]  true=强制补操作号，false=不补，null=按动作自动判断
 * @returns {Promise<{ok:boolean,status:number,data:any,error:string|null}>}
 */
export async function adminCall(action, body = {}, { base = ADMIN_BASE(), retry = true, op = null, cycleEpoch = null } = {}) {
  if (!cookie && !bearer) {
    const lg = await adminLogin({ base });
    if (!lg.ok) return { ok: false, status: lg.status, data: null, error: `login:${lg.error}` };
  }
  await ensureFresh(base);
  let res;
  try {
    res = await fetch(`${base}/api/admin/${action}`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify(withOp(action, body, op, cycleEpoch)),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    return { ok: false, status: 0, data: null, error: `network:${String(err?.message ?? err).slice(0, 120)}` };
  }
  const json = await res.json().catch(() => null);
  const code = typeof json?.code === "number" ? json.code : null;
  const ok = res.ok && (code === null || code === 0) && json?.ok !== false;
  const unauthorized = res.status === 401 || code === 10002 || /unauthenticated|请先登录|登录已失效/i.test(String(json?.reason ?? json?.message ?? ""));
  if (!ok && retry && unauthorized) {
    resetAdminSession();
    const lg = await adminLogin({ base });
    if (lg.ok) return adminCall(action, body, { base, retry: false, op, cycleEpoch });
  }
  return {
    ok,
    status: res.status,
    data: ok ? (json?.data ?? json) : null,
    error: ok ? null : String(json?.message ?? json?.reason ?? `HTTP ${res.status}`),
  };
}

/** 读当前 Admin 登录信息/权限（只读），同时刷新本地到期时间。 */
export async function adminMe({ base = ADMIN_BASE() } = {}) {
  const r = await adminCall("auth.me", {}, { base });
  const ms = Number(r?.data?.expires_at_ms);
  if (r.ok && Number.isFinite(ms) && ms > 0) expiresAt = ms;
  return r;
}

/* ────────────────────────── GM / 环境初始化（写） ────────────────────────── */

/**
 * 重置剧情（`gm.guide.reset`）。
 * @param {string} openid 目标玩家
 * @param {object} [opts]
 * @param {string} [opts.mode]  ADMIN_GM_GUIDE_MODE_*（默认 RESET_LENNY）
 * @param {boolean} [opts.clearResearchTree] 同时清黑市/研究解锁
 * @param {string} [opts.realmId] 不传=服务端按档案自动定位
 */
export async function adminGuideReset(openid, {
  mode = "ADMIN_GM_GUIDE_MODE_RESET_LENNY",
  clearResearchTree = false,
  realmId,
  cycleEpoch = null,
} = {}) {
  if (!openid) return { ok: false, status: 0, data: null, error: "openid-required" };
  const body = { target_openid: openid, clear_research_tree: Boolean(clearResearchTree) };
  if (mode && mode !== "ADMIN_GM_GUIDE_MODE_UNSPECIFIED") body.mode = mode;
  if (realmId) body.realm_id = realmId;
  return adminCall("gm.guide.reset", body, { op: true, cycleEpoch });
}

/**
 * 重置商业化数据（`gm.commercial.reset`）：商店购买/外观解锁/季票/R-Coin。
 * @param {string} openid
 * @param {{clearPurchases?:boolean, resetCoins?:boolean, clearSeason?:boolean, clearAllUnlocks?:boolean}} opts
 */
export async function adminCommercialReset(openid, {
  clearPurchases = true,
  resetCoins = false,
  clearSeason = false,
  clearAllUnlocks = false,
  cycleEpoch = null,
} = {}) {
  if (!openid) return { ok: false, status: 0, data: null, error: "openid-required" };
  return adminCall("gm.commercial.reset", {
    target_openid: openid,
    clear_purchases: Boolean(clearPurchases),
    reset_coins: Boolean(resetCoins),
    clear_season: Boolean(clearSeason),
    clear_all_unlocks: Boolean(clearAllUnlocks),
  }, { op: true, cycleEpoch });
}

/** 场景模拟命令（`scene.sim.apply`，与游戏内 GM 同一套 SIM_COMMAND_KIND_*）。 */
export async function adminSceneSim(openid, command, params = {}, { realmId, cycleEpoch = null } = {}) {
  if (!openid) return { ok: false, status: 0, data: null, error: "openid-required" };
  if (!realmId) return { ok: false, status: 0, data: null, error: "realm-required" };
  return adminCall("scene.sim.apply", { realm_id: realmId, target_openid: openid, command, params }, { op: true, cycleEpoch });
}

/** 经济/GM 命令（`economy.gm.apply`，如 GM_COMMAND_KIND_GIVE/WEAPON/VEHICLE）。 */
export async function adminEconomyGm(openid, command, { targetId, count, realmId, cycleEpoch = null } = {}) {
  if (!openid) return { ok: false, status: 0, data: null, error: "openid-required" };
  if (!realmId) return { ok: false, status: 0, data: null, error: "realm-required" };
  const body = { realm_id: realmId, target_openid: openid, command };
  if (targetId !== undefined) body.target_id = targetId;
  if (count !== undefined && count > 0) body.count = count;
  return adminCall("economy.gm.apply", body, { op: true, cycleEpoch });
}

/** 红名热度增减（`player.gm.years`）。 */
export async function adminYears(openid, deltaYears) {
  if (!openid) return { ok: false, status: 0, data: null, error: "openid-required" };
  return adminCall("player.gm.years", { target_openid: openid, delta_years: deltaYears }, { op: false });
}

/** R-Coin 增减（`economy.gm.coins`）。 */
export async function adminCoins(openid, amount) {
  if (!openid) return { ok: false, status: 0, data: null, error: "openid-required" };
  return adminCall("economy.gm.coins", { target_openid: openid, amount }, { op: false });
}

/* ────────────────────────── 只读查询 ────────────────────────── */

/** 读服务器时钟（`world.clock.get`）。 */
export async function adminClockGet(realmId) {
  if (!realmId) return { ok: false, status: 0, data: null, error: "realm-required" };
  return adminCall("world.clock.get", { realm_id: realmId }, { op: false });
}

/** 推进服务器时钟（`world.clock.advance`，毫秒）。 */
export async function adminClockAdvance(realmId, advanceMs) {
  if (!realmId) return { ok: false, status: 0, data: null, error: "realm-required" };
  return adminCall("world.clock.advance", { realm_id: realmId, advance_ms: advanceMs }, { op: true });
}

/** 查玩家在线位置（`gm.locate_player`，只读）。 */
export async function adminLocatePlayer(openid, { realmId, cycleEpoch = null } = {}) {
  if (!openid) return { ok: false, status: 0, data: null, error: "openid-required" };
  if (!realmId) return { ok: false, status: 0, data: null, error: "realm-required" };
  return adminCall("gm.locate_player", { realm_id: realmId, cycle_epoch: cycleEpoch ?? 0, target_openid: openid }, { op: false });
}

/** 玩家档案/在线快照（`player.profile.inspect`，只读）。 */
export async function adminPlayerProfile(openid, { orderLimit = 50 } = {}) {
  if (!openid) return { ok: false, status: 0, data: null, error: "openid-required" };
  return adminCall("player.profile.inspect", { openid, order_limit: orderLimit }, { op: false });
}

/** 账号列表（`player.account.list`，只读；查询字段原样透传）。 */
export async function adminAccountList(query = {}) {
  return adminCall("player.account.list", query ?? {}, { op: false });
}

/** 审计日志（`audit.log.list`，只读；查询字段原样透传）。 */
export async function adminAuditLog(query = {}) {
  return adminCall("audit.log.list", query ?? {}, { op: false });
}

/** RBAC 角色/绑定/权限列表（只读；无权限时返回 403 错误）。 */
export async function adminRbacRoles(scope = "") {
  return adminCall("rbac.role.list", { scope }, { op: false });
}
export async function adminRbacBindings(scope = "") {
  return adminCall("rbac.binding.list", { scope }, { op: false });
}
export async function adminRbacPermissions(scope = "") {
  return adminCall("rbac.permission.list", { scope }, { op: false });
}

/**
 * 安全踢出当前房间（`player.scene.evict`）：服务端会把房间存档落盘再让玩家退回大地图。
 * 重置剧情前先 evict，避免旧 room save 在退出时覆盖重置后的档案。
 */
export async function adminPlayerSceneEvict(openid, { realmId, cycleEpoch = null, reason = "reset-story" } = {}) {
  if (!openid) return { ok: false, status: 0, data: null, error: "openid-required" };
  const body = { openid };
  if (realmId) body.realm_id = realmId;
  if (reason) body.reason = String(reason).slice(0, 80);
  return adminCall("player.scene.evict", body, { op: true, cycleEpoch });
}
