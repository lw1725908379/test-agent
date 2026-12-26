/**
 * DEV-G1-08 / ROW-243 专属：致命伤路径记录、倒地面板、满血用药。
 *
 * 产品事实：致命伤先倒地（60s/补刀池 150/显示 1HP），eligible 排除 god/cuffed/swimming/固定 NPC。
 * CSV 不预设 HP=1 必然倒地，只记录实际路径。
 */
import { gmPlayerState } from "./gm-extra.mjs";

export { gmPlayerState };

export function classifyFate(state) {
  if (!state?.ok) return "unknown";
  if (state.downed) return "downed";
  if (state.player?.alive === false) return "dead";
  if (state.player?.cuffed) return "cuffed";
  if ((state.player?.hp ?? 1) > 1 && state.player?.alive) return "alive";
  return "unknown";
}
