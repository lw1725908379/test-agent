/**
 * DEV-G2-09 / ROW-259：车壳挡弹、未毁召回枪损、联机缺件。
 * 召回 `economy.recallVehicle`（garage.ts:190）；未毁 `hp=max(20,v.hp)`、shotDamage 保留（485-487）。
 * 部件开关关闭时枪损多为 0。0349 单账号 skip。
 */
import { snapshotParts, fireN, standInFrontOfVehicle } from "./g2-dev-g2-06.mjs";

export { snapshotParts, fireN, standInFrontOfVehicle };

export async function nearbyCharHp(page) {
  return page.evaluate(() => {
    const loc = window.__game?.loc;
    const p = loc?.player;
    if (!loc || !p) return [];
    return (loc.chars ?? [])
      .filter((c) => c && c !== p)
      .map((c) => ({ id: c.id ?? null, hp: Number(c.hp), d: Math.hypot((c.x ?? 0) - p.x, (c.z ?? 0) - p.z) }))
      .filter((x) => x.d < 14);
  }).catch(() => []);
}

export async function readGarage(page) {
  return page.evaluate(() => {
    const g = window.__game;
    const live = g?.loc?.vehicles ?? [];
    return {
      owned: (g?.p?.vehicles ?? []).map((o) => ({ uid: o.uid, def: o.def, hp: o.hp, shotDamage: o.shotDamage, rental: o.rental === true })),
      vehicleUid: g?.p?.vehicleUid ?? null,
      liveUids: live.map((v) => v.uid),
    };
  }).catch(() => ({ owned: [], vehicleUid: null, liveUids: [] }));
}

export async function recallByUid(page, uid) {
  return page.evaluate((id) => {
    const g = window.__game;
    if (!id) return { ok: false, reason: "no-uid" };
    const owned = (g?.p?.vehicles ?? []).some((o) => o.uid === id);
    if (!owned) return { ok: false, reason: "not-owned", uid: id };
    const err = g.act("economy.recallVehicle", { uid: id });
    return { ok: !err, error: err ? String(err) : null, uid: id };
  }, uid);
}
