/**
 * Temporary hard-coded prison intake spawn points for Android setup TP.
 *
 * 用途：在产品稳定暴露当前会话出生点前，提供按地图版本写死的起点坐标，供
 * `scripts/tp-to-spawn.mjs` 在已核实的版本上做一次性 setup TP。坐标来自当前
 * 产品工作树地图定义的 `spawns.intake[0]`（`exact:true`），不是旧 run 猜测。
 *
 * TODO(产品稳定后)：改为查询当前会话的出生点——用 QA 只读 `/__qa/spawn?group=intake`
 * 或等价端点从运行中的 `loc.def.spawns.intake` 读取，删除本文件的写死坐标。
 * 当前已部署产品包的 QA status 无 serverGeneration，且 `/__qa/spawn`、`/__qa/landing`
 * 端点未部署（实测 unknown_qa_op），因此本文件仅为临时桥接。
 *
 * 版本判别：用 `/__qa/stand?id=tattooist` 的 target 实时坐标匹配版本；不匹配即停止，
 * 不猜坐标。v2/v3 的 tattooist 与 intake[0] 均来自产品地图定义。
 */

/**
 * 当前产品工作树 prison 出生点定义（只读核对时间 2026-12-19）。
 * 源码：`D:/codes/redname/game/assets/world/prison-v2.map.json` data.spawns.intake[0]
 *   = {x:25, z:23.5, y:8.4, yaw:1.5707963268, exact:true}
 * 源码：`D:/codes/redname/game/assets/world/prison-v3.map.json` data.spawns.intake[0]
 *   = {x:36, z:29.5, y:8.4, yaw:1.5707963268, exact:true}
 * 版本判别锚点（data.inter id=tattooist 实时坐标）：
 *   v2 {x:64, yOffset:8.5, z:17}；v3 {x:84, yOffset:8.4, z:20.5}
 */
export const PRISON_SPAWNS = Object.freeze({
  'prison-v2': Object.freeze({
    variant: 'prison-v2',
    tattooist: Object.freeze({x: 64, y: 8.5, z: 17}),
    spawn: Object.freeze({x: 25, y: 8.4, z: 23.5, yaw: 1.5707963268}),
    source: 'D:/codes/redname/game/assets/world/prison-v2.map.json:data.spawns.intake[0]',
  }),
  'prison-v3': Object.freeze({
    variant: 'prison-v3',
    tattooist: Object.freeze({x: 84, y: 8.4, z: 20.5}),
    spawn: Object.freeze({x: 36, y: 8.4, z: 29.5, yaw: 1.5707963268}),
    source: 'D:/codes/redname/game/assets/world/prison-v3.map.json:data.spawns.intake[0]',
  }),
});

/**
 * 用实时 tattooist target 坐标匹配地图版本（容差 0.3m）。
 * 只接受 x/y/z 都有限且与某一版本锚点三维匹配；否则返回 null（不猜）。
 * @param {{x:number,y:number,z:number}} target /__qa/stand?id=tattooist 的 target
 * @returns {{variant:string,spawn:Object,source:string}|null}
 */
export function resolveSpawnByTattooist(target) {
  if (!target || ![target.x, target.y, target.z].every(Number.isFinite)) return null;
  for (const cfg of Object.values(PRISON_SPAWNS)) {
    const a = cfg.tattooist;
    if (Math.hypot(target.x - a.x, target.y - a.y, target.z - a.z) <= 0.3)
      return {variant: cfg.variant, spawn: cfg.spawn, source: cfg.source};
  }
  return null;
}
