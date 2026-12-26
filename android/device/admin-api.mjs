/**
 * Android-only Admin HTTP client (the single write boundary for scene.sim.apply).
 *
 * 用途：为 Android 同场景 TP 提供经过 Admin 认证/审计的写通道。当前 Unity hello
 * 读到的 serverGeneration 作为 `expected_generation` 随 scene.sim.apply 发出，由
 * Admin 与 RoomMgr 席位代次精确比较。所有返回结构均脱敏，不含凭据、完整 openid
 * 或原始响应体；错误只带 HTTP 状态与归一化原因，不回显请求参数。
 *
 * 凭据边界（fail-closed）：只从 androidAdminCredentialsFromEnv() 读取
 * RN_ANDROID_ADMIN_* 变量；绝不读取 PC 的 .env.local / RN_USER / RN_PASSWORD，
 * 也不 import 或复制 test/flows/admin-api.mjs 的 bearer/session。缺少任一 Android
 * 专用凭据即抛错，不做任何网络请求。凭据不写入返回对象、错误串或日志。
 *
 * 副作用：login 建立内存会话（cookie/bearer，仅存活于闭包）；locatePlayer 为只读
 * POST；sceneSimApply 为写 POST，会补 op 操作号。会话资源由本客户端持有，不落盘、
 * 不跨实例共享；close() 清空内存会话。fetchImpl/idFactory 可注入以便离线测试。
 */
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import path from 'node:path';

/** 默认 Admin 主机，非秘密；可被 RN_ANDROID_ADMIN_BASE 覆盖。 */
const DEFAULT_BASE = 'https://rn-admin-test.zaohua.top';

/**
 * 从 Android 专用账号配置读取 Admin 凭据（Admin 与客户端账号使用同一 username/password）。
 * 只读 .secrets/android-login.json，绝不读 PC 的 .env.local / test/.session。返回
 * {base, username, password} 或 null；凭据不打印、不写入任何返回结构。
 * @param {string} rootRepo 仓库根目录绝对路径（含 .secrets/）
 * @param {Object} [env] 可注入环境对象，仅用于覆盖 base。
 */
export async function androidAdminCredentialsFromSecrets(rootRepo, env = process.env) {
  if (typeof rootRepo !== 'string' || !rootRepo) return null;
  let login;
  try {
    login = JSON.parse(await readFile(path.join(rootRepo, '.secrets', 'android-login.json'), 'utf8'));
  } catch { return null; }
  const username = typeof login.user === 'string' ? login.user.trim() : '';
  const password = typeof login.password === 'string' ? login.password : '';
  if (!username || !password) return null;
  const base = typeof env.RN_ANDROID_ADMIN_BASE === 'string' && env.RN_ANDROID_ADMIN_BASE.trim()
    ? env.RN_ANDROID_ADMIN_BASE.trim() : DEFAULT_BASE;
  return {base, username, password};
}

/**
 * 只读取 Android 专用 Admin 凭据，返回 {base, username, password}；缺任一必填项
 * 返回 null。绝不读取 PC 的 RN_USER/RN_PASSWORD 或 .env.local。
 * @param {Object} [env] 可注入的环境对象，默认 process.env。
 * @returns {{base:string,username:string,password:string}|null}
 */
export function androidAdminCredentialsFromEnv(env = process.env) {
  const username = typeof env.RN_ANDROID_ADMIN_USER === 'string' ? env.RN_ANDROID_ADMIN_USER.trim() : '';
  const password = typeof env.RN_ANDROID_ADMIN_PASSWORD === 'string' ? env.RN_ANDROID_ADMIN_PASSWORD : '';
  if (!username || !password) return null;
  const base = typeof env.RN_ANDROID_ADMIN_BASE === 'string' && env.RN_ANDROID_ADMIN_BASE.trim()
    ? env.RN_ANDROID_ADMIN_BASE.trim() : DEFAULT_BASE;
  return {base, username, password};
}

/**
 * 创建独立 Android Admin 客户端。凭据必须显式传入（通常由 androidAdminCredentialsFromEnv
 * 取得），fetchImpl 默认全局 fetch，idFactory 默认 randomUUID。工厂本身不发请求。
 * @param {Object} opts
 * @param {string} opts.base Admin 主机 base URL
 * @param {string} opts.username Admin 操作者账号（Android 专用）
 * @param {string} opts.password Admin 操作者口令（Android 专用）
 * @param {Function} [opts.fetchImpl] 注入的 fetch，签名同全局 fetch
 * @param {Function} [opts.idFactory] 注入的操作号后缀生成函数
 * @returns {{login:Function,me:Function,locatePlayer:Function,sceneSimApply:Function,sessionState:Function,close:Function}}
 */
export function createAndroidAdminClient({base, username, password, fetchImpl, idFactory} = {}) {
  if (typeof base !== 'string' || !/^https:\/\/[^\s]+$/.test(base)) throw new Error('android-admin-base-invalid');
  if (typeof username !== 'string' || !username.trim() || typeof password !== 'string' || !password)
    throw new Error('android-admin-credentials-required');
  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : (...args) => fetch(...args);
  const makeId = typeof idFactory === 'function' ? idFactory : () => randomUUID();
  let cookie = '';
  let bearer = '';
  let expiresAt = 0;
  let loginPromise = null;

  /** 只返回会话布尔状态，不含 token/cookie 值。 */
  const sessionState = () => ({
    loggedIn: Boolean(cookie || bearer),
    cookie: Boolean(cookie),
    bearer: Boolean(bearer),
    expiresAt: expiresAt > 0 ? expiresAt : null,
  });

  /** 清空内存会话；不触碰任何外部资源。 */
  const close = () => { cookie = ''; bearer = ''; expiresAt = 0; loginPromise = null; };

  /** 构造公共请求头；凭据仅进入 header，不进入任何返回或错误串。 */
  const headers = (extra = {}) => ({
    'Content-Type': 'application/json',
    'X-Redname-Request': '1',
    ...(cookie ? {Cookie: cookie} : {}),
    ...(bearer ? {Authorization: `Bearer ${bearer}`} : {}),
    ...extra,
  });

  /**
   * Pull the Node sim ACK text. Admin `GMCommandResponse.data` is a protobuf
   * Value, so HTTP JSON is `{ok,data:{op_id,data:{message}}}` — the product
   * sentence (`room.ts` heal/teleport) lives on the inner `data.data.message`.
   */
  const extractAdminMessage = (json) => {
    const cands = [
      json?.data?.data?.message,
      json?.data?.message,
      json?.data?.error?.message,
      json?.error?.message,
      json?.message,
    ];
    return cands.find(v => typeof v === 'string' && v.trim())?.trim().slice(0, 160) ?? null;
  };

  /** 归一化响应：仅提取 code/ok/data 与脱敏原因，不回显请求体或凭据。 */
  const normalize = async (res) => {
    const json = await res.json().catch(() => null);
    const code = typeof json?.code === 'number' ? json.code : null;
    const ok = res.ok && (code === null || code === 0) && json?.ok !== false;
    const reason = ok ? null : String(json?.reason ?? json?.message ?? `HTTP ${res.status}`).slice(0, 160);
    const message = extractAdminMessage(json);
    return {ok, status: res.status, code, data: ok ? (json?.data ?? json) : null, reason, message};
  };

  /**
   * 登录 Admin（单飞）。凭据来自工厂入参，只写入内存会话。返回不含 token 值。
   * @param {{force?:boolean}} [opts]
   */
  const login = ({force = false} = {}) => {
    const fresh = expiresAt > 0 ? Date.now() < expiresAt - 60_000 : true;
    if (!force && (cookie || bearer) && fresh) return Promise.resolve({ok: true, reused: true, ...sessionState(), reason: null});
    if (loginPromise) return loginPromise;
    loginPromise = (async () => {
      let res;
      try {
        res = await doFetch(`${base}/api/admin/auth.login`, {
          method: 'POST',
          headers: {'Content-Type': 'application/json', 'X-Redname-Request': '1'},
          body: JSON.stringify({username, password}),
          signal: AbortSignal.timeout(15_000),
        });
      } catch (err) {
        return {ok: false, status: 0, ...sessionState(), reason: `network:${String(err?.message ?? err).slice(0, 80)}`};
      }
      const setCookies = typeof res.headers?.getSetCookie === 'function'
        ? res.headers.getSetCookie()
        : String(res.headers?.get('set-cookie') ?? '').split(/,(?=[^;]+=)/).filter(Boolean);
      const c = setCookies.map(s => String(s).split(';')[0].trim()).filter(Boolean).join('; ');
      const result = await normalize(res);
      if (result.ok) {
        cookie = c;
        if (typeof result.data?.access_token === 'string' && result.data.access_token) bearer = result.data.access_token;
        const ms = Number(result.data?.expires_at_ms);
        expiresAt = Number.isFinite(ms) && ms > 0 ? ms : 0;
      } else {
        close();
      }
      return {ok: result.ok, status: result.status, ...sessionState(), reason: result.reason};
    })().finally(() => { loginPromise = null; });
    return loginPromise;
  };

  /** 未登录时先登录；401 或 code=10002 时重登一次再重放（单次）。 */
  const call = async (action, body, {op = false, cycleEpoch = null, retry = true, signal} = {}) => {
    if (!cookie && !bearer) {
      const lg = await login();
      if (!lg.ok) return {ok: false, status: lg.status, data: null, reason: `login:${lg.reason}`};
    }
    let payload = body ?? {};
    if (op === true) {
      payload = {...payload, op: {op_id: `${action}:${makeId()}`,
        ...(Number.isFinite(cycleEpoch) && Number(cycleEpoch) > 0 ? {cycle_epoch: Number(cycleEpoch)} : {})}};
    }
    let res;
    try {
      const timeout = AbortSignal.timeout(20_000);
      res = await doFetch(`${base}/api/admin/${action}`, {
        method: 'POST', headers: headers(), body: JSON.stringify(payload),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (err) {
      return {ok: false, status: 0, data: null, reason: `network:${String(err?.message ?? err).slice(0, 80)}`};
    }
    const result = await normalize(res);
    const unauthorized = res.status === 401 || result.code === 10002 || /unauthenticated|请先登录|登录已失效/i.test(result.reason ?? '');
    if (!result.ok && retry && unauthorized) {
      close();
      const lg = await login({force: true});
      if (lg.ok) return call(action, body, {op, cycleEpoch, retry: false, signal});
    }
    return result;
  };

  /**
   * 只读：auth.me 权限核验，返回目标作用域、脱敏角色绑定与生效权限名数组；
   * 不含 subject/openid/凭据。scope 留空使用服务端默认作用域（见 admin.proto MeRequest）。
   */
  const me = async ({scope} = {}) => {
    const body = typeof scope === 'string' && scope.trim() ? {scope: scope.trim()} : {};
    const r = await call('auth.me', body, {op: false});
    const permissions = Array.isArray(r.data?.effective_permissions)
      ? r.data.effective_permissions.filter(p => typeof p === 'string') : [];
    const bindings = Array.isArray(r.data?.bindings)
      ? r.data.bindings.slice(0, 32).map(b => ({
        roleId: typeof b?.role_id === 'string' ? b.role_id : null,
        scope: typeof b?.scope === 'string' ? b.scope : '',
      })) : [];
    const ms = Number(r.data?.expires_at_ms);
    if (r.ok && Number.isFinite(ms) && ms > 0) expiresAt = ms;
    return {ok: r.ok, status: r.status, permissions, bindings,
      scope: typeof r.data?.scope === 'string' ? r.data.scope : null, reason: r.reason};
  };

  /**
   * 只读：gm.locate_player 查询目标持席。返回脱敏席位投影，不含 openid 原文。
   * @param {string} openid 目标玩家 openid（仅用于请求，不回显）
   * @param {{realmId:string,cycleEpoch?:number}} opts
   */
  const locatePlayer = async (openid, {realmId, cycleEpoch = 1} = {}) => {
    if (typeof openid !== 'string' || !openid || typeof realmId !== 'string' || !realmId)
      return {ok: false, status: 0, data: null, reason: 'arguments-invalid'};
    const r = await call('gm.locate_player',
      {realm_id: realmId, cycle_epoch: cycleEpoch, target_openid: openid}, {op: false});
    const pod = r.data?.pod ?? null;
    const responseOpenid = typeof r.data?.openid === 'string' && r.data.openid ? r.data.openid : null;
    const seat = {
      seated: r.data?.seated === true,
      accountMatches: responseOpenid === null ? null : responseOpenid === openid,
      podId: typeof pod?.pod_id === 'string' && pod.pod_id ? pod.pod_id : null,
      podGeneration: typeof pod?.generation === 'string' && pod.generation ? pod.generation : null,
      scene: typeof pod?.scene === 'string' && pod.scene ? pod.scene : null,
      status: typeof pod?.status === 'string' && pod.status ? pod.status : null,
    };
    return {ok: r.ok, status: r.status, data: seat, reason: r.reason};
  };

  /**
   * 写：scene.sim.apply，强制携带调用方 expected_generation。缺少或非法代次本地拒绝，
   * 不发送任何请求；代次由 Admin 与 RoomMgr 席位精确比较，不一致写前拒绝。
   * @param {Object} args
   * @param {string} args.openid 目标玩家 openid（仅请求，不回显）
   * @param {string} args.realmId 州服 id
   * @param {string} args.command SIM_COMMAND_KIND_* 枚举名
   * @param {Object} args.params 命令参数（如 {x,y,z}）
   * @param {string} args.expectedGeneration 当前 Unity hello 读到的场景代次
   * @param {number} [args.cycleEpoch]
   */
  const sceneSimApply = async ({openid, realmId, command, params, expectedGeneration, cycleEpoch = 1} = {}) => {
    const generation = typeof expectedGeneration === 'string' ? expectedGeneration.trim() : '';
    if (!generation) return {ok: false, status: 0, data: null, reason: 'expected-generation-required'};
    if (typeof openid !== 'string' || !openid || typeof realmId !== 'string' || !realmId ||
        typeof command !== 'string' || !command || !params || typeof params !== 'object')
      return {ok: false, status: 0, data: null, reason: 'arguments-invalid'};
    const r = await call('scene.sim.apply', {
      realm_id: realmId,
      target_openid: openid,
      command,
      params,
      expected_generation: generation,
    }, {op: true, cycleEpoch});
    return {ok: r.ok, status: r.status,
      data: r.ok ? {delivered: r.data?.delivered ?? null, message: r.message ?? r.data?.data?.message ?? r.data?.message ?? null} : null,
      reason: r.reason, message: r.message ?? r.data?.data?.message ?? r.data?.message ?? null};
  };

  /**
   * 写：scene.sim.apply 不带 expected_generation（兼容当前已部署 Admin）。
   * 这是**非原子代次绑定**路径：代次仅由调用方在写前/写后分别 locatePlayer 对比，
   * 服务端不会在写入时原子校验代次。仅在 generation-bound 路径不可用且用户明确
   * 接受非原子绑定时使用。返回脱敏 ACK，不含落地证明。
   * @param {Object} args
   * @param {string} args.openid 目标玩家 openid（仅请求，不回显）
   * @param {string} args.realmId 州服 id
   * @param {string} args.command SIM_COMMAND_KIND_* 枚举名
   * @param {Object} args.params 命令参数（如 {x,y,z}）
   * @param {number} [args.cycleEpoch]
   */
  const sceneSimApplyPlain = async ({openid, realmId, command, params, cycleEpoch = 1} = {}) => {
    if (typeof openid !== 'string' || !openid || typeof realmId !== 'string' || !realmId ||
        typeof command !== 'string' || !command || !params || typeof params !== 'object')
      return {ok: false, status: 0, data: null, reason: 'arguments-invalid'};
    const r = await call('scene.sim.apply', {
      realm_id: realmId,
      target_openid: openid,
      command,
      params,
    }, {op: true, cycleEpoch});
    return {ok: r.ok, status: r.status,
      data: r.ok ? {delivered: r.data?.delivered ?? null, message: r.message ?? r.data?.data?.message ?? r.data?.message ?? null} : null,
      reason: r.reason, message: r.message ?? r.data?.data?.message ?? r.data?.message ?? null};
  };


  /**
   * 写：player.scene.evict，按源码 EvictPlayerFromScene 合同安全离场并释席。
   * 服务端先走持席 GameSvr 落盘/断连/SealRoute，未入席则清 Lobby 残留路由；
   * 返回脱敏处置结果（evicted/mode/podId/generation/realmId/cycleEpoch/scene），
   * 不回显 openid。调用方仍须以 gm.locate_player 的同账号 seated=false 作释席证据。
   * @param {Object} args
   * @param {string} args.openid 目标玩家 openid（仅请求，不回显）
   * @param {string} args.realmId 州服 id
   * @param {number} [args.cycleEpoch]
   * @param {string} [args.reason]
   * @param {AbortSignal} [args.signal]
   */
  const evictPlayer = async ({openid, realmId, cycleEpoch = 1, reason = 'android-prelude-leave', signal} = {}) => {
    if (typeof openid !== 'string' || !openid || typeof realmId !== 'string' || !realmId)
      return {ok: false, status: 0, data: null, reason: 'arguments-invalid'};
    const r = await call('player.scene.evict', {
      openid, realm_id: realmId, reason: String(reason).slice(0, 80),
    }, {op: true, cycleEpoch, signal});
    const d = r.data ?? {};
    return {ok: r.ok, status: r.status, reason: r.reason, data: r.ok ? {
      evicted: d.evicted === true,
      mode: typeof d.mode === 'string' ? d.mode : null,
      podId: typeof d.pod_id === 'string' && d.pod_id ? d.pod_id : null,
      generation: typeof d.generation === 'string' && d.generation ? d.generation : null,
      realmId: typeof d.realm_id === 'string' ? d.realm_id : null,
      cycleEpoch: Number.isFinite(d.cycle_epoch) ? d.cycle_epoch : null,
      scene: typeof d.scene === 'string' ? d.scene : null,
    } : null};
  };

  /**
   * 写：gm.guide.reset，显式携带操作号与 intro/1 范围；返回脱敏 ACK，
   * 不把 ACK 当作剧情起点已验证（调用方仍须回读 profile 与 seat）。
   * @param {string} openid 目标玩家 openid（仅请求，不回显）
   * @param {{mode?:string,realmId?:string,cycleEpoch?:number,clearResearchTree?:boolean,signal?:AbortSignal}} opts
   */
  const guideReset = async (openid, {mode = 'ADMIN_GM_GUIDE_MODE_RESET_PRISON', realmId = 'intro', cycleEpoch = 1, clearResearchTree = false, signal} = {}) => {
    if (typeof openid !== 'string' || !openid || typeof realmId !== 'string' || !realmId ||
        typeof mode !== 'string' || !/^ADMIN_GM_GUIDE_MODE_[A-Z_]{2,40}$/.test(mode))
      return {ok: false, status: 0, data: null, reason: 'arguments-invalid'};
    const r = await call('gm.guide.reset', {
      target_openid: openid, clear_research_tree: Boolean(clearResearchTree),
      mode, realm_id: String(realmId),
    }, {op: true, cycleEpoch, signal});
    const d = r.data ?? {};
    return {ok: r.ok, status: r.status, code: r.code ?? null, reason: r.reason, data: r.ok ? {
      prisonReset: d.prison_reset === true,
      evictedFromScene: d.evicted_from_scene === true,
      accountUpdated: d.account_updated === true,
      realmId: typeof d.realm_id === 'string' ? d.realm_id : null,
      cycleEpoch: Number.isFinite(d.cycle_epoch) ? d.cycle_epoch : null,
    } : null};
  };

  /**
   * 写：economy.gm.apply（仅 GM setup，如 GM_COMMAND_KIND_WEAPON 发并装备武器）。
   * 返回脱敏 ACK；调用方必须自行记录基线并在收尾用 scene.sim.apply
   * SIM_COMMAND_KIND_REMOVE_ITEM 移除 GM 生成的物品（include_equip 需为 true）。
   * @param {Object} args
   * @param {string} args.openid 目标玩家 openid（仅用于请求，不回显）
   * @param {string} args.realmId 州服 id
   * @param {string} args.command GM_COMMAND_KIND_* 枚举名
   * @param {string} [args.targetId] target_id（武器/物品 id）
   * @param {number} [args.count] count（仅 GIVE 等需要正数的命令）
   * @param {number} [args.cycleEpoch=1]
   */
  const economyGmApply = async ({openid, realmId, command, targetId = null, count = null, cycleEpoch = 1} = {}) => {
    if (typeof openid !== 'string' || !openid || typeof realmId !== 'string' || !realmId ||
        typeof command !== 'string' || !/^GM_COMMAND_KIND_[A-Z_]{2,60}$/.test(command))
      return {ok: false, status: 0, data: null, reason: 'arguments-invalid'};
    const body = {realm_id: realmId, target_openid: openid, command};
    if (typeof targetId === 'string' && targetId.trim()) body.target_id = targetId.trim();
    if (Number.isFinite(Number(count)) && Number(count) > 0) body.count = Number(count);
    const r = await call('economy.gm.apply', body, {op: true, cycleEpoch});
    return {ok: r.ok, status: r.status, data: r.ok ? {
      message: typeof r.data?.message === 'string' ? r.data.message.slice(0, 160) : null,
      delivered: typeof r.data?.delivered === 'string' ? r.data.delivered.slice(0, 80) : null,
    } : null, reason: r.reason};
  };

  return {login, me, locatePlayer, guideReset, evictPlayer, sceneSimApply, sceneSimApplyPlain, economyGmApply, sessionState, close};
}
