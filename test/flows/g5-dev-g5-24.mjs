/**
 * g5-dev-g5-24：ROW-334（两端进入迈阿密后场景一致 / 两端位置身份车辆状态一致 / 满员时入房被拒）专属能力 flow（DEV-G5-24 独占）。
 *
 * 产品源码（D:/codes/redname @ e33eb722bb；D:/codes/redname-server @ ad3966a，只读）：
 *   - 双端同场景/同步：`net/realmClient.ts:326-333 sceneDestination`（roam→{scene:"city",location:"roam"}）→ 整页
 *     `?realm-scene=city&location=roam` 连接同一房间；其他玩家角色/位置/身份来自 `net/client.ts`（Online）场景快照/增量与 `social` 快照；
 *     车辆/开火由场景帧同步（`syncLocalActionSnapshot`/车辆快照，net/client.ts:4559+）；小队全员进城 `net/party.ts:749-790 proposeEnterCity`
 *     （PARTY_READY_MS=15000 readyCheck kind=enterCity；party≥2 才触发）。需两名真实玩家同 realm/epoch → 单账号 otherPlayers=0/partySize=1 不可对照。
 *   - 满员/入房拒绝：`net/gen/errors.gen.ts:234-235`：50002 world.full「目标服人数已满」；60001 room.no_capacity「目标场景人数已满，请稍后再试」；
 *     roommgr `services/roommgr/internal/entity/config.go:56,99-119` location_capacity.{default,settlement,outpost,locations}；
 *     `services/roommgr/internal/service/room_reserve_helpers.go:217,245,301,384` ErrRoomNoCapacity；
 *     `services/lobby/internal/service/admission.go:81-94` 世界服容量预约满 world_full；协议不匹配 `net/protocol.ts:55`「前后端不一致时拒绝入房并提示刷新」。
 *     满员构造需多名真实玩家占满容量，产品 GM 目录无填房/占席命令 → YC 记录型走 route.enter 实发一次入场请求并记录结果（不伪造拒绝提示）。
 *
 * 约束：只读采样（不写死坐标、无 GM、不改状态）；双号由调用方经 provisionSecondPartyAccount 拉起 B 端后真实对照，
 *       0566 按 YC 记录型实发 route.enter 并记录入房结果/提示原文，不再用 data-precondition(state) skip。
 */
import { pollUntil } from "./poll.mjs";

/** 读迈阿密本端场景样本（单账号基线/双号对照输入）。只读 window.__game。 */
export function readMiamiSceneSample(page) {
  return page.evaluate(() => {
    const root = window.__game ?? null;
    const g = root?.link?.g ?? root;
    if (!g) return { ok: false, reason: "no-game" };
    const l = g.loc ?? null;
    if (!l) return { ok: false, reason: "no-loc" };
    const ch = l.player ?? null;
    const defs = Array.isArray(l.def?.inter) ? l.def.inter : [];
    const liveMap = l.interById;
    const liveList = !liveMap ? [] : (typeof liveMap.values === "function" ? [...liveMap.values()] : Object.values(liveMap));
    const zones = Array.isArray(l.def?.zones) ? l.def.zones : [];
    const chars = Array.isArray(l.chars) ? l.chars : [];
    const players = chars.filter((c) => c && c.kind === "player");
    const vehicles = Array.isArray(l.vehicles) ? l.vehicles : [];
    const zoneKinds = [];
    for (let zi = 0; zi < zones.length; zi += 1) {
      const zk = String((zones[zi] && zones[zi].kind) || "");
      if (zk && zoneKinds.indexOf(zk) < 0) zoneKinds.push(zk);
    }
    const cap = g.backend?.capabilities ?? null;
    return {
      ok: true,
      remote: Boolean(g.remote), hosted: Boolean(g.hosted), hasServer: Boolean(g.hasServer),
      backendMode: g.backend?.mode ?? null,
      locId: l.def?.id ?? null, locKind: l.def?.kind ?? null, locName: l.def?.name ?? null,
      sceneParam: new URLSearchParams(location.search).get("realm-scene"),
      locationParam: new URLSearchParams(location.search).get("location"),
      playerCount: players.length,
      otherPlayers: ch ? players.filter((p) => p !== ch).length : players.length,
      charsCount: chars.length,
      vehicleCount: vehicles.length,
      interDefCount: defs.length,
      interLiveCount: liveList.length,
      zoneCount: zones.length,
      zoneKinds: zoneKinds.slice(0, 12),
      player: ch ? {
        x: Number.isFinite(Number(ch.x)) ? +Number(ch.x).toFixed(2) : null,
        z: Number.isFinite(Number(ch.z)) ? +Number(ch.z).toFixed(2) : null,
        faction: ch.faction ?? null, masked: ch.masked === true, alive: ch.alive === true,
      } : null,
      identity: g.p?.identity ?? null,
      openidPrefix: g.realm?.openid ? String(g.realm.openid).slice(0, 8) : null,
      capabilities: cap ? { mode: cap.mode ?? null, multiplayer: Boolean(cap.multiplayer), sharedEstates: Boolean(cap.sharedEstates), remoteParty: Boolean(cap.remoteParty) } : null,
      href: String(location.href || ""),
    };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
}

/** 读联机会话/世界服容量快照（只读；字段缺失记 null，不抛）。 */
export async function readRealmEnvSnapshot(page) {
  return page.evaluate(() => {
    const root = window.__game ?? null;
    const g = root?.link?.g ?? root;
    if (!g) return { ok: false, reason: "no-game" };
    const session = g.backend?.session ?? null;
    let snap = null;
    try { snap = session && typeof session.snapshot === "function" ? session.snapshot() : null; } catch { snap = null; }
    let realms = [];
    try {
      const list = session && typeof session.realms === "function" ? session.realms() : [];
      realms = (Array.isArray(list) ? list : []).map((r) => ({
        id: r?.id ?? null, epoch: r?.epoch ?? null, region: r?.region ?? null,
        capacity: Number.isFinite(Number(r?.capacity)) ? Number(r.capacity) : null,
        online: Number.isFinite(Number(r?.online)) ? Number(r.online) : null,
        admissionBlock: r?.admissionBlock ?? null,
      })).slice(0, 12);
    } catch { realms = []; }
    const world = g.s?.sys?.world ?? g.world ?? null;
    const settlements = Array.isArray(world?.settlements) ? world.settlements : [];
    const occupancy = g.realm?.settlementOccupancy ?? null;
    return {
      ok: true,
      realmMode: Boolean(g.realm),
      realmId: g.realm?.realm ?? snap?.realmId ?? null,
      epoch: g.realm?.epoch ?? snap?.epoch ?? null,
      scene: g.realm?.scene ?? snap?.scene ?? null,
      openidPrefix: g.realm?.openid ? String(g.realm.openid).slice(0, 8) : null,
      realmsCount: realms.length,
      realms,
      settlementsCount: settlements.length,
      occupancyKeys: occupancy && typeof occupancy === "object" ? Object.keys(occupancy).slice(0, 16) : [],
      protocol: (() => { try { return Number(g.constructor?.PROTO ?? window.__loop?.protocol ?? 0) || null; } catch { return null; } })(),
    };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
}

/** 轮询场景样本直到 locId 目标就绪（单账号采样；不切图）。 */
export async function waitMiamiSample(page, { locId = "roam", timeoutMs = 15_000 } = {}) {
  const hit = await pollUntil(() => readMiamiSceneSample(page), (s) => s.ok === true && s.locId === locId, { timeoutMs, pollMs: 250, label: "g5-24-miami-sample", log: false });
  return { ok: hit.ok === true, ms: hit.ms ?? null, sample: hit.value ?? (await readMiamiSceneSample(page)) };
}

/** 读迈阿密本端与对端镜像样本（0561/0562 双端对照输入；只读 window.__game）。 */
export function readMiamiMirrorSample(page) {
  return page.evaluate(() => {
    const root = window.__game ?? null;
    const g = root?.link?.g ?? root;
    const l = g?.loc ?? null;
    if (!g || !l) return { ok: false, reason: "no-loc" };
    const num = (v) => Number.isFinite(Number(v)) ? +Number(v).toFixed(2) : null;
    const me = l.player ?? null;
    const chars = Array.isArray(l.chars) ? l.chars : [];
    const players = chars.filter((c) => c && c.kind === "player");
    const of = (c) => c ? {
      id: Number.isFinite(Number(c.id)) ? Number(c.id) : null,
      name: String(c.name ?? ""),
      faction: c.faction ?? null,
      masked: c.masked === true,
      wanted: Number.isFinite(Number(c.wanted)) ? Number(c.wanted) : null,
      x: num(c.x), z: num(c.z),
      fire: c.intent?.fire === true,
      aimed: c.intent?.aimed === true,
      action: c.action?.kind ?? null,
      vehicleId: Number.isFinite(Number(c.vehicle?.id)) ? Number(c.vehicle.id) : null,
    } : null;
    const zones = Array.isArray(l.def?.zones) ? l.def.zones : [];
    const inter = Array.isArray(l.def?.inter) ? l.def.inter : [];
    const liveMap = l.interById;
    const live = !liveMap ? [] : (typeof liveMap.values === "function" ? [...liveMap.values()] : Object.values(liveMap));
    const vehicles = (Array.isArray(l.vehicles) ? l.vehicles : []).map((v) => ({
      id: Number.isFinite(Number(v?.id)) ? Number(v.id) : null,
      x: num(v?.x), z: num(v?.z),
      driverId: Number.isFinite(Number(v?.driver?.id)) ? Number(v.driver.id) : null,
      speed: num(v?.speed),
    }));
    return {
      ok: true,
      remote: Boolean(g.remote), hasServer: Boolean(g.hasServer),
      locId: l.def?.id ?? null, locKind: l.def?.kind ?? null, locName: l.def?.name ?? null,
      sceneParam: new URLSearchParams(location.search).get("realm-scene"),
      locationParam: new URLSearchParams(location.search).get("location"),
      identity: g.p?.identity ?? null,
      openidPrefix: g.realm?.openid ? String(g.realm.openid).slice(0, 8) : null,
      playerCount: players.length, otherPlayers: me ? players.filter((p) => p !== me).length : players.length,
      interDefCount: inter.length, interLiveCount: live.length, zoneCount: zones.length,
      vehicleCount: vehicles.length,
      own: of(me), others: players.filter((p) => p !== me).map(of), vehicles,
    };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
}

/** 源码事实：双端同场景与同步（0561/0562 双号回归依据）。 */
export function miamiDualEndSourceFacts() {
  return Object.freeze({
    sceneRoute: "net/realmClient.ts:326-333 sceneDestination：roam→{scene:'city',location:'roam'}；两端进入同一 realm-scene=city&location=roam 房间共享场景（建筑/环境来自同一房间场景快照）",
    mirrorSync: "net/client.ts（Online）场景快照/增量 + social 快照复制其他玩家角色位置/身份；vehicle/开火由场景帧同步（syncLocalActionSnapshot:4559+、车辆快照）",
    groupEntry: "net/party.ts:749-790 proposeEnterCity：party≥2 才建 readyCheck{kind:'enterCity',totalSec:PARTY_READY_MS/1000=15s}，全员 ready → dispatchEnterCity 两端进入；单账号 partySize=1 不产生",
    doublePrecondition: "RN-1127-0561/0562 需 A、B 两名真实玩家同 realm/epoch 同联机迈阿密海滨特区（第二真人账号 + 独立浏览器上下文）；不同 slot ≠ 服务端角色隔离",
  });
}

/** 源码事实：满员入房拒绝/环境受阻口径（0566）。 */
export function roomFullSourceFacts() {
  return Object.freeze({
    errors: "net/gen/errors.gen.ts:234-235：50002 world.full「目标服人数已满」；60001 room.no_capacity「目标场景人数已满，请稍后再试」",
    capacity: "services/roommgr/internal/entity/config.go:56,99-119 location_capacity.{default,settlement,outpost,locations}；room_reserve_helpers.go:217,245,301,384 ErrRoomNoCapacity；services/lobby/internal/service/admission.go:81-94 世界服容量预约满 world_full",
    protocol: "net/protocol.ts:55：PROTO 前后端不一致拒绝入房并提示刷新",
    recordOnly: "CSV 0566（YC）：记录联机连接/入房结果及提示原文、是否进入目标房间；无可用网关或匹配版本时记环境受阻",
    constructibility: "满员构造需多名真实玩家占满 roommgr/lobby 容量；产品 GM 目录 core/systems/tools.ts:210-330 无填房/占席命令（GM 仅身份/物品/传送等）→ 不伪造满员拒绝，按 YC 记录真实入房结果",
    recordEntry: "net/realmScene.ts:314-324,382-388 reserveScene 通过 post('route.enter',{op_id,realm_id,cycle_epoch,scene,location}) 预约入场，返回 Allocation{status,ticket,reservation}；YC 0566 走同一接口实发一次入场请求并记录 code/status/提示原文/是否进入目标房间",
  });
}

export default {
  readMiamiSceneSample, readMiamiMirrorSample, readRealmEnvSnapshot, waitMiamiSample,
  miamiDualEndSourceFacts, roomFullSourceFacts,
};
