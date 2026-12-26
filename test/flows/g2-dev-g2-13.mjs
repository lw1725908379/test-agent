/**
 * DEV-G2-13 / ROW-263：高速镜头后拉、侧倾 59°/60° 记录。
 * CHASE_CAM（viewTuneConsts.ts:73）：speedMin 0.5、speedMax 18.5、arm 4.4→armMax 5.2。
 * 无设置 roll 的 GM → 侧倾不足 skip。不以恰好 59/60° 判通过。
 */
export { readRollCam } from "./g2-dev-g2-12.mjs";
export const CHASE_NOTE = "CHASE_CAM arm 4.4–5.2，随 speedWeight 后拉";
