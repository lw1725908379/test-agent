/**
 * 队列/排查共用只读探针（共享单模块，不再为每个 WI 建再导出壳 flow；占位桩不依赖探针）。
 * 字段对照产品仓 `D:\\codes\\redname`：
 *   - window.__game：`main.ts:969`
 *   - loc.def.id / loc.def.kind：`LocationSim.def`（`location.ts:635`）+ `LocationDef.id`（`defs.ts:424`）
 *     LocationSim **没有** `id`，不能用 loc.id
 *   - g.p：`Game.p` → PlayerState（`game.ts:323`）；identity/tree[]/vehicles[]/vehicleUid（`state.ts:115-157`）
 *     identity ∈ free|civilian|criminal|police（`state.ts:89`）
 *   - loc.player.vehicle：`LocationSim.player`（`location.ts:3615`）→ Character.vehicle（`entities.ts:270`）
 *   - 联机 g.link = RealmLink（`realmClient.ts:1729,2141`），downstream=场景 Client（2140）
 *     Client.loading 为 TS private，运行时仍是实例字段；读法与 `start.mjs` 一致
 *   - 登录后 `g.realm = v`（RealmView，`realmClient.ts:1721`）；探针 fallback `g.realm.scene/realm/epoch`
 *   - Game.pendingH 是 `private pendingH`（`game.ts:267`），不是 `#pendingH`，evaluate 可读
 *   - loc.player.alive：`Character.alive`（`entities.ts:250`）
 *   - link.view：RealmView（`realm.ts:191`）有 scene/realm/epoch，**没有** status（status 来自 route.view API）
 *   - locId vs travel 场景：`sceneDestination` motel→tavern、roam/city→city+location=roam、prison→prison
 *     编排/SCENE_ID 用 locId（motel|roam|prison），不要写成 tavern/city
 *   - 迈阿密 locId 常量 MIAMI_ID="roam"（`cityMaps.ts:5`）；火烈鸟礁 locId="motel"（`motel.ts:15`）
 * 单次 evaluate 在导航期会丢上下文；waitQueueProbe 用 pollUntil 重试且不抛。
 */
import { pollUntil } from "./poll.mjs";

export async function readQueueProbe(page) {
  return page.evaluate(() => {
    const g = window.__game;
    const loc = g?.loc;
    const pl = loc?.player;
    const link = g?.link;
    const down = link?.downstream;
    const view = link?.view;
    const tree = g?.p?.tree;
    const vehicles = g?.p?.vehicles;
    return {
      ok: Boolean(loc?.def?.id),
      locId: loc?.def?.id ?? null,
      locKind: loc?.def?.kind ?? null,
      identity: g?.p?.identity ?? null,
      treeN: Array.isArray(tree) ? tree.length : 0,
      vehiclesN: Array.isArray(vehicles) ? vehicles.length : 0,
      vehicleUid: g?.p?.vehicleUid ?? null,
      inVehicle: Boolean(pl?.vehicle),
      playerAlive: Boolean(pl?.alive),
      downstream: Boolean(down),
      loading: typeof down?.loading === "boolean" ? down.loading : null,
      pendingH: Number(g?.pendingH ?? 0),
      realm: view?.realm ?? g?.realm?.realm ?? null,
      epoch: view?.epoch ?? g?.realm?.epoch ?? null,
      scene: view?.scene ?? g?.realm?.scene ?? null,
    };
  });
}

export async function waitQueueProbe(page, { timeoutMs = 8_000, pollMs = 150 } = {}) {
  const r = await pollUntil(
    () => readQueueProbe(page),
    (v) => Boolean(v?.ok && v.locId),
    { timeoutMs, pollMs, label: "queue-probe" },
  );
  if (r.ok) return r.value;
  return {
    ok: false,
    reason: r.reason,
    last: r.last ?? null,
    lastError: r.lastError ?? null,
    samples: r.samples,
    ms: r.ms,
  };
}
