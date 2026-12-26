/**
 * interact-fallback：**走位优先 + 实时查点 TP 兜底**。
 *
 * 序章（监狱船）等链路以真实行走为主：先按录制路线/产品 A* 走到交互点并交互；
 * 只有走位没到位（无 prompt / inReach 非空 / 状态未推进）时，才实时读取产品交互点
 * （readInteractable），用 findStandFor 做跨图 TP + 落点校验，再交互一次。
 *
 * 约束：gm.guide.reset(prison) 后的 intro 态（realm=""、epoch=0）服务端拒绝 GM 传送
 * （「尚未加入联机州服」），此时 TP 兜底必然失败，返回 via=walk-failed 供调用方记录。
 */
import { interact } from "./prologue.mjs";
import { faceTarget, readInteractable } from "./stand.mjs";
import { findStandFor } from "./tp.mjs";

/**
 * @param {import("@playwright/test").Page} page
 * @param {string} point 产品交互点 id（tattooist / prison_spit / exit_e …）
 * @param {object} [opts]
 * @param {string} [opts.route]     录制路线名（recording/routes/<loc>.json）
 * @param {string[]} [opts.args]    传给 interact-walk 的额外参数（--shots / --hold-ms …）
 * @param {(result:object)=>Promise<boolean>} [opts.isDone] 走位后的成功判据（默认 prompt/opened/inReach）
 * @param {number[]} [opts.tpDists] TP 兜底的距离候选
 * @param {boolean} [opts.requireMenu] TP 兜底是否要求位置能出菜单（默认 false，用 interactionBlock 判据）
 */
export async function interactWithFallback(page, point, {
  route = "",
  args = [],
  isDone = null,
  tpDists = [1.2, 1.6, 2.2],
  requireMenu = false,
} = {}) {
  const walkArgs = [...args, ...(route ? [`--route=${route}`] : [])];
  const first = await interact(point, walkArgs);
  const judge = async (result) => (isDone
    ? Boolean(await isDone(result))
    : Boolean(result?.prompt || result?.opened || result?.inReach === null));
  if (await judge(first)) return { ...first, via: "walk" };

  // 兜底：实时查交互点 → TP + 落点校验 → 再交互一次
  const target = await readInteractable(page, point);
  if (!target) return { ...first, via: "walk-failed", tp: { ok: false, reason: "no-target" } };
  const tp = await findStandFor(page, target, { dists: tpDists, requireMenu, settleMs: 250 });
  if (!tp.ok) return { ...first, via: "walk-failed", tp };
  // 正对目标（写 view.yaw 并读回校验），再交互一次
  await faceTarget(page, target, { tolerance: 0.08 }).catch(() => null);
  const second = await interact(point, args);
  return { ...second, via: (await judge(second)) ? "tp-fallback" : "tp-failed", tp };
}
