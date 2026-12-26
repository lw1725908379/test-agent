/**
 * 前置校验（分层，禁止用物品数量严格相等做前置）。
 *
 * 分层：
 * - scene     ：locId（场景）
 * - state     ：guideFlags.* / guide.done / stats.* / equip.*（权威资格/进度）
 * - inventory ：仅宽松存在性（>= min），**禁止严格相等**
 * - oracle    ：hasLiveInter / inReach 判据有效性
 *
 * input 类（ensureInput / hasInter）需要 page，由 spec 自行处理。
 */
export const PRECONDITION_KINDS = ["scene", "state", "inventory", "oracle"];

function readCount(state, key) {
  const m = /^inv(?:Counts)?\.(.+)$/.exec(key);
  if (m) return state.invCounts?.[m[1]] ?? state.inv?.[m[1]] ?? 0;
  return 0;
}

/**
 * @param {object} state  readPanelState / readBagState 的返回值
 * @param {object} rules
 * @param {string} [rules.locId]                期望场景 id
 * @param {Record<string, number>} [rules.flags] 权威 flag（严格相等，如 { pistol: 1, lennyStart: 1 }）
 * @param {string[]} [rules.done]                guide.done 必须包含的 step
 * @param {boolean} [rules.requireLiveInter]     交互实例必须存在
 * @param {Record<string, number>} [rules.minCounts] 物品宽松存在性（>= min）
 * @returns {{ ok: boolean, failures: string[], note: string[] }}
 */
export function checkPreconditions(state, rules = {}) {
  const failures = [];
  const note = [];

  if (rules.inventoryStrict) {
    throw new Error("[preconditions] 禁止用物品数量严格相等作为前置（inventoryStrict）；请改用 flags / done / minCounts");
  }

  // scene
  if (rules.locId && state.locId !== rules.locId) {
    failures.push(`locId=${state.locId}（应为 ${rules.locId}）`);
  }

  // state：权威资格/进度（严格相等）
  for (const [flag, expected] of Object.entries(rules.flags || {})) {
    const actual = state[flag];
    if (actual !== expected) {
      failures.push(`guideFlags.${flag}=${actual}（应为 ${expected}）`);
    }
  }
  for (const step of rules.done || []) {
    if (!(state.guideDone || []).includes(step)) {
      failures.push(`guide.done 未含 ${step}`);
    }
  }

  // oracle：判据有效性
  if (rules.requireLiveInter && !state.hasLiveInter) {
    failures.push("hasLiveInter=false（交互实例不存在）");
  }

  // inventory：仅宽松存在性
  for (const [key, min] of Object.entries(rules.minCounts || {})) {
    const actual = readCount(state, key);
    if (actual < min) {
      failures.push(`${key}=${actual}（应 >= ${min}）`);
    } else {
      note.push(`${key}=${actual}`);
    }
  }

  return { ok: failures.length === 0, failures, note };
}
