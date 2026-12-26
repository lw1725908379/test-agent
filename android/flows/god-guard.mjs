/**
 * Android 锁血守卫：非 HP 校验进城后开启 HEAL god，finally 恢复基线。
 *
 * 对齐 PC `test/flows/god-guard.mjs`：显式 `heal.god` 布尔写入，禁止 toggle 误翻；
 * 读不到不当作 false。Android QA `/__qa/status` 当前不投影 `player.godMode`
 * （qaReadonlyDiag getStatus player 无该字段），权威回执是 Admin
 * `SIM_COMMAND_KIND_HEAL {god:boolean}` 的 message「无敌锁血已开启/已关闭」
 * （room.ts heal 分支）。若 QA 日后投影 godMode，轮询回读优先于 ACK。
 *
 * 所有 I/O 注入；不抛异常，返回可写入 result 的结构。
 */
const sleepDefault = ms => new Promise(resolve => setTimeout(resolve, ms));
const clip = (v, n = 160) => String(v ?? '').slice(0, n);

const GOD_ON_RE = /无敌锁血已开启/;
const GOD_OFF_RE = /无敌锁血已关闭/;

/** Read god from projected QA status; unknown stays null, never coerced to false. */
export function readGodFromStatus(status) {
  if (!status || status.ok !== true) return {ok: false, reason: 'status-unavailable', god: null};
  const player = status.player;
  if (!player) return {ok: false, reason: 'player-not-ready', god: null};
  if (typeof player.godMode === 'boolean') return {ok: true, god: player.godMode, source: 'qa-player'};
  return {ok: true, god: null, source: 'unprojected'};
}

/** ACK oracle for HEAL god; product message is the current Android confirmation. */
export function evaluateHealGodAck(ack, desired) {
  const message = clip(ack?.message ?? ack?.data?.message ?? '');
  const want = desired === true ? GOD_ON_RE : GOD_OFF_RE;
  const ok = ack?.ok === true && want.test(message);
  return {ok, message, reason: ok ? null : (ack?.ok === true ? 'heal-god-message-mismatch' : clip(ack?.reason ?? 'heal-god-ack-failed'))};
}

/**
 * Write explicit heal.god and confirm via QA godMode when projected, else ACK message.
 * @returns {Promise<{ok:boolean, before:boolean|null, after:boolean|null, method:string, reason:string|null}>}
 */
export async function setGodGuardState({
  adminSim, readStatus, desired, sleep = sleepDefault, timeoutMs = 3000, pollMs = 150,
} = {}) {
  if (typeof adminSim !== 'function' || typeof readStatus !== 'function' || typeof desired !== 'boolean')
    return {ok: false, before: null, after: null, method: 'none', reason: 'god-guard-arguments-invalid'};
  let before = null;
  try {
    const st = readGodFromStatus(await readStatus());
    if (st.ok) before = st.god;
    else return {ok: false, before: null, after: null, method: 'none', reason: st.reason};
  } catch (error) {
    return {ok: false, before: null, after: null, method: 'none', reason: clip(error?.message ?? error)};
  }
  if (before === desired) {
    return {ok: true, before, after: before, method: 'already', reason: null, changed: false};
  }
  let ack = null;
  try { ack = await adminSim('HEAL', {god: desired}); }
  catch (error) { ack = {ok: false, reason: clip(error?.message ?? error)}; }
  const evalAck = evaluateHealGodAck(ack, desired);
  const deadline = Date.now() + Math.max(200, timeoutMs);
  let last = readGodFromStatus({ok: false});
  do {
    try { last = readGodFromStatus(await readStatus()); } catch { last = {ok: false, god: null, reason: 'status-unavailable'}; }
    if (last.ok && last.god === desired)
      return {ok: true, before, after: desired, method: 'heal.god', reason: null, changed: true, ack: evalAck};
    if (last.ok && last.god === null && evalAck.ok)
      return {ok: true, before, after: desired, method: 'heal.god-ack', reason: null, changed: true, ack: evalAck};
    if (last.ok && last.god === null && !evalAck.ok)
      return {ok: false, before, after: null, method: 'heal.god', changed: false, ack: evalAck, reason: evalAck.reason};
    await sleep(pollMs);
  } while (Date.now() < deadline);
  return {
    ok: false, before, after: last.god ?? null, method: 'heal.god', changed: false, ack: evalAck,
    reason: last.god === null && !evalAck.ok ? evalAck.reason : 'god-set-not-confirmed',
  };
}

/** Begin lock: turn god on unless baseline is already true. */
export async function beginGodGuard({
  adminSim, readStatus, sleep = sleepDefault, why = 'god-guard', timeoutMs = 3000, pollMs = 150,
} = {}) {
  let beforeRead = null;
  try { beforeRead = readGodFromStatus(await readStatus()); }
  catch (error) { beforeRead = {ok: false, god: null, reason: clip(error?.message ?? error)}; }
  if (!beforeRead.ok)
    return {ok: false, why, before: null, after: null, toggled: false, action: 'not-ready', reason: beforeRead.reason};
  const before = beforeRead.god === true;
  if (before) {
    return {ok: true, why, before: true, after: true, toggled: false, action: 'already-on', reason: null};
  }
  const set = await setGodGuardState({adminSim, readStatus, desired: true, sleep, timeoutMs, pollMs});
  return {
    ok: set.ok, why, before: set.before === true ? true : (set.before === false ? false : null),
    after: set.after, toggled: set.ok === true && set.changed === true,
    action: set.method, reason: set.reason ?? null, set,
  };
}

/** Restore to the recorded before baseline; unknown before restores to off. */
export async function restoreGodGuard({
  adminSim, readStatus, guard, sleep = sleepDefault, timeoutMs = 3000, pollMs = 150,
} = {}) {
  if (!guard) return {ok: true, skipped: true, action: 'no-guard', reason: null};
  if (guard.ok !== true && guard.before === null)
    return {ok: true, skipped: true, action: 'no-guard', reason: guard.reason ?? null};
  const target = guard.before === true;
  const set = await setGodGuardState({adminSim, readStatus, desired: target, sleep, timeoutMs, pollMs});
  return {
    ok: set.ok, why: guard.why ?? null, before: guard.before, target, after: set.after,
    action: set.method, reason: set.reason ?? null, set,
  };
}
