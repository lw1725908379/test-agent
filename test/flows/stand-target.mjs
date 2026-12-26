/**
 * 站位目标解析：高度不写死，全部来自产品查询（零常量）。
 *
 * 解析链（与产品 location.ts:239 的 baseY 解析同源）：
 *   it.data.floorY（目标自带地面） → grid.surfaceSupportAt / grid.groundAt（产品地面查询）
 *   → it.yOffset（交互基准高度） → player.y（当前高度） → null（由调用方 skip）
 *
 * 业内做法参考：NavMesh 采样/投影 + 地面 raycast（Unity NavMesh.SamplePosition / Unreal ProjectPointToNavigation），
 * 测试只提供目标标识与 (x, z)，落点高度交给产品。
 */
export async function resolveStandTarget(page, { id, x = null, z = null, radius = null, yaw = null } = {}) {
  return page.evaluate((q) => {
    const g = window.__game?.link?.g ?? window.__game;
    const l = g?.loc;
    const p = l?.player;
    const it = l?.getInter?.(q.id) ?? null;
    const px = Number.isFinite(q.x) ? q.x : (Number.isFinite(it?.x) ? it.x : null);
    const pz = Number.isFinite(q.z) ? q.z : (Number.isFinite(it?.z) ? it.z : null);

    const floorY = Number.isFinite(it?.data?.floorY) ? it.data.floorY : null;
    let ground = null;
    if (px !== null && pz !== null) {
      if (l?.grid?.surfaceSupportAt) {
        const v = l.grid.surfaceSupportAt(px, pz, p?.y ?? 0, 2, true);
        if (Number.isFinite(v)) ground = v;
      }
      if (ground === null && l?.grid?.groundAt) {
        const v = l.grid.groundAt(px, pz);
        if (Number.isFinite(v)) ground = v;
      }
    }
    const yOffset = Number.isFinite(it?.yOffset) ? it.yOffset : null;
    const playerY = Number.isFinite(p?.y) ? p.y : null;

    const y = floorY ?? ground ?? yOffset ?? playerY;
    const source = floorY !== null ? "floorY"
      : ground !== null ? "ground"
        : yOffset !== null ? "yOffset"
          : playerY !== null ? "player"
            : "none";

    return {
      id: q.id,
      x: px,
      z: pz,
      y,
      radius: q.radius ?? it?.radius ?? it?.r ?? null,
      yaw: q.yaw ?? (Number.isFinite(it?.yaw) ? it.yaw : null),
      source,
      candidates: { floorY, ground, yOffset, playerY },
    };
  }, { id, x, z, radius, yaw }).catch(() => ({ id, x, z, y: null, radius, yaw, source: "eval-error", candidates: {} }));
}
