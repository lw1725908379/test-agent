/**
 * DEV-G2-08 / ROW-258：四轮挡弹可开走、缺口穿透、碰撞后再射。
 * 车轮 bodyWear 恒 0；缺口依赖脱落，开关关闭时 0344 skip。
 */
export { snapshotParts, fireN, standInFrontOfVehicle, switchesClosed, readPanelDamageSwitches } from "./g2-dev-g2-06.mjs";
