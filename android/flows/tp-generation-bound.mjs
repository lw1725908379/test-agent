/**
 * Android generation-bound TP sender for the tp-to-point contract.
 *
 * 用途：把当前 Unity hello 的 serverGeneration 与 Admin 只读 gm.locate_player 返回
 * 的席位代次做写前精确比对，一致才调用 scene.sim.apply 携带 expected_generation。
 * 这是 tpToPoint 的 sendBound 适配器：supportsExpectedGeneration=true 只在代次可被
 * 双重绑定时成立。任何代次缺失、不一致、席位不符或服务拒绝都在写前 fail-closed。
 *
 * 副作用：只读 locatePlayer 与写 sceneSimApply 都经传入的 admin 客户端（Admin 认证、
 * RBAC、审计），本模块不持有凭据、不发 GM UI、不读 PC 配置、不触控。generation 与
 * openid 只在请求内传递，不写入返回对象或错误串。sendBound 只返回 ACK 形态，落地
 * 是否成功由 tpToPoint 的 readSettled 前后轨迹判定，ACK 不算成功。
 */

/**
 * 校验 QA 只读快照与 Admin 席位是否可绑定为同一次 TP。
 * 要求：两边都拿到非空 serverGeneration 且精确相等；席位 seated、scene=prison、
 * 席位代次非空且与 QA 代次一致；QA actor 为安全整数。返回绑定对象或抛错。
 * @param {Object} args
 * @param {Object} args.qa projectQaStatus 的只读快照（connection/player/scene）
 * @param {Object} args.seat admin.locatePlayer 的脱敏席位投影
 * @returns {{serverGeneration:string, realmId:string, actor:number, podId:string}}
 */
export function bindGenerationForTp({qa, seat} = {}) {
  const qaGen = typeof qa?.connection?.serverGeneration === 'string' ? qa.connection.serverGeneration.trim() : '';
  const seatGen = typeof seat?.podGeneration === 'string' ? seat.podGeneration.trim() : '';
  if (!qaGen) throw new Error('tp-qa-generation-unverified');
  if (!seatGen) throw new Error('tp-seat-generation-unverified');
  if (qaGen !== seatGen) throw new Error('tp-generation-mismatch');
  if (seat.seated !== true) throw new Error('tp-seat-unseated');
  if (seat.scene !== 'prison' || qa?.scene?.locId !== 'prison' || qa?.connection?.realmScene !== 'prison')
    throw new Error('tp-scene-unverified');
  if (typeof seat.podId !== 'string' || !seat.podId) throw new Error('tp-pod-unverified');
  const actor = qa?.player?.id;
  if (!Number.isSafeInteger(actor)) throw new Error('tp-actor-unverified');
  return {serverGeneration: qaGen, realmId: qa.connection.realmId, actor, podId: seat.podId};
}

/**
 * 构造 tpToPoint 的 sendBound 适配器。createAdminClient 为已认证的 Android Admin
 * 客户端；readQa 为只读函数，返回 projectQaStatus 形态的当前快照；locateSeat 为
 * 只读函数，返回 admin.locatePlayer 形态席位。每次调用都重新读 QA 与席位并比对，
 * 代次一致才发送一次 scene.sim.apply。不做重试。
 * @param {Object} opts
 * @param {Function} opts.readQa 只读当前 Unity QA 快照
 * @param {Function} opts.locateSeat 只读 Admin 席位
 * @param {Object} opts.admin 已认证 Android Admin 客户端
 * @param {string} opts.openid 目标 openid（仅用于请求）
 * @param {string} opts.realmId 州服 id（QA 读取失败时的兜底校验来源）
 * @param {number} [opts.cycleEpoch]
 * @returns {{supportsExpectedGeneration:true, sendBound:Function}}
 */
export function createGenerationBoundSender({readQa, locateSeat, admin, openid, realmId, cycleEpoch = 1} = {}) {
  for (const [name, fn] of Object.entries({readQa, locateSeat}))
    if (typeof fn !== 'function') throw new Error(`tp-sender-${name}-missing`);
  if (!admin || typeof admin.sceneSimApply !== 'function') throw new Error('tp-sender-admin-missing');
  if (typeof openid !== 'string' || !openid || typeof realmId !== 'string' || !realmId)
    throw new Error('tp-sender-target-missing');

  /**
   * 写前重读 QA 与席位、精确比对代次，再发一次带 expected_generation 的 TP。
   * 返回 {ok:true} 仅代表 Admin ACK；落地验证由 tpToPoint 的 readSettled 负责。
   */
  const sendBound = async ({point, serverGeneration} = {}) => {
    if (!point || ![point.x, point.y, point.z].every(Number.isFinite))
      throw new Error('tp-point-invalid');
    if (typeof serverGeneration !== 'string' || !serverGeneration.trim())
      throw new Error('tp-generation-required');
    const qa = await readQa();
    if (qa?.ok !== true) throw new Error('tp-qa-unreadable');
    const seat = await locateSeat();
    if (seat?.ok !== true) throw new Error('tp-seat-unreadable');
    const bound = bindGenerationForTp({qa, seat: seat.data});
    // tpToPoint 传入的 serverGeneration 必须等于本轮重新读取的 QA 代次，
    // 防止 readCurrent 与 sendBound 之间发生连接代次漂移。
    if (bound.serverGeneration !== serverGeneration.trim()) throw new Error('tp-generation-drift');
    if (bound.realmId !== realmId) throw new Error('tp-realm-mismatch');
    const ack = await admin.sceneSimApply({
      openid, realmId: bound.realmId, command: 'SIM_COMMAND_KIND_TELEPORT',
      params: {x: point.x, y: point.y, z: point.z},
      expectedGeneration: bound.serverGeneration, cycleEpoch,
    });
    return {ok: ack?.ok === true, status: ack?.status ?? 0, reason: ack?.reason ?? null};
  };

  return {supportsExpectedGeneration: true, sendBound};
}
