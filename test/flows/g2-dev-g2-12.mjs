/**
 * DEV-G2-12 / ROW-262：巡逻车名称；侧倾 61° 回正（无翻车 GM → skip/记录）；重撞镜头。
 * 无设置 roll 的 GM（G2-plan）。
 */
export { CSV_VEHICLE_MAP, inspectVehicleDef } from "./g2-dev-g2-10.mjs";

export async function readRollCam(page) {
  return page.evaluate(() => {
    const g = window.__game;
    const v = g?.loc?.player?.vehicle;
    const cam = window.__view?.footCamera;
    return {
      roll: Number(v?.roll ?? 0),
      pitch: Number(v?.pitch ?? 0),
      speed: Number(v?.speed ?? 0),
      camMode: cam?.mode ?? window.__view?.followVehicle ?? null,
      followVehicle: Boolean(window.__view?.followVehicle),
      boom: Number(window.__view?.footCamera?.boomLength ?? window.__view?.boom ?? NaN),
    };
  }).catch(() => ({ roll: 0, pitch: 0, speed: 0, camMode: null, followVehicle: false, boom: null }));
}
