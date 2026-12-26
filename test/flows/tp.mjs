import { checkBlock, computeStand, findStand, readPlayer, readPrompt } from "../../packages/precise-interact/index.mjs";
import { resolveStandTarget } from "./stand-target.mjs";
import { tpToPoint } from "./start.mjs";

/**
 * 公用 TP / 站位组件（零常量）。
 *
 * 成熟算法优先（复用 packages/precise-interact#computeStand）：
 * - computeStand 在产品状态里预计算候选（真实交互半径、supportY 支撑面、非水域、
 *   resolveCircle 胶囊碰撞、interactionBlock、barrierBetween 视线、NPC 身体避让）并排序；
 * - 本模块只取最优合法候选做 **单次** tpToPoint（不再循环 TP 试错）；
 * - 补产品高度解析链（floorY → surfaceSupportAt/groundAt → yOffset → player.y）与 menuOf/prompt 校验。
 */
const DEFAULT_DIRS = [0, 15, -15, 30, -30, 45, -45, 180];

async function readLanding(page, id) {
  const [player, extra] = await Promise.all([
    readPlayer(page),
    page.evaluate((targetId) => {
      const g = window.__game?.link?.g ?? window.__game;
      const l = g?.loc;
      const p = l?.player;
      const it = l?.getInter?.(targetId) ?? null;
      let block = null;
      let menu = false;
      try {
        block = l?.interactionBlock ? (l.interactionBlock(p, it, false, false) ?? null) : null;
      } catch {
        block = "block-err";
      }
      try {
        menu = l?.menuOf ? l.menuOf(p, it) !== null : false;
      } catch {
        menu = false;
      }
      return {
        block,
        menu,
        inCar: !!p?.vehicle,
        swimming: !!p?.swimming,
        grounded: p?.grounded ?? null,
      };
    }, id).catch(() => ({ block: "eval-err", menu: false, inCar: false, swimming: false, grounded: null })),
  ]);
  return {
    pos: player ? { x: player.x, y: player.y, z: player.z } : null,
    yaw: player?.yaw ?? null,
    ...extra,
  };
}

/**
 * 站位预计算 + 单次 TP：先 computeStand（含碰撞/可达/视线），再 tpToPoint 到最优候选，最后用产品判据校验。
 * @param {object} target { id, x?, z?, radius?, yaw? }（缺省从产品交互点读取）
 * @param {object} opts
 * @param {number[]} [opts.dists]        距离候选（默认 [R-0.35, R+0.2]）
 * @param {number[]} [opts.degOffsets]   方向偏移（默认 8 方向）
 * @param {number} [opts.maxDy]          高度差上限（默认 1.6）
 * @param {boolean} [opts.requireMenu]   用 menuOf 判定（默认 true，与 UI 一致）
 * @param {boolean} [opts.requirePrompt] 额外要求菜单 DOM 出现（readPrompt）
 * @param {boolean} [opts.access]        用 checkBlock（interactionBlock access=true）判定
 * @param {boolean} [opts.usePackage]    回退到 packages 的 findStand（已是先计算再单次 TP）
 */
export async function findStandFor(page, target, opts = {}) {
  const resolved = await resolveStandTarget(page, target);
  if (resolved.x === null || resolved.z === null) {
    return { ok: false, stand: null, reason: "no-target", target: resolved, trace: [], via: "computeStand" };
  }
  const R = resolved.radius ?? 1.6;
  const dists = opts.dists ?? [Math.max(0.9, R - 0.35), Math.max(0.9, R + 0.2)];
  const maxDy = opts.maxDy ?? 1.6;
  const requireMenu = opts.requireMenu !== false;
  const requirePrompt = opts.requirePrompt === true;

  if (opts.usePackage === true) {
    const pkg = await findStand(page, resolved, { maxDy, dists, degOffsets: opts.degOffsets, strict: opts.strict === true });
    return { ...pkg, target: resolved, via: "package" };
  }

  const computed = await computeStand(page, { ...resolved, radius: R }, {
    dists,
    degOffsets: opts.degOffsets ?? DEFAULT_DIRS,
    bodyRadius: 0.35,
    npcBodyRadius: 0.45,
    yStep: 0.35,
  }).catch((e) => ({ ok: false, reason: `eval-err:${String(e?.message ?? e).slice(0, 80)}`, candidates: [], trace: [] }));
  const candidates = (computed?.candidates ?? []).filter((c) => c.ok && Number.isFinite(Number(c.y)));
  if (!candidates.length) {
    return {
      ok: false,
      stand: null,
      reason: computed?.reason ?? "no-candidate",
      target: resolved,
      trace: computed?.trace ?? [],
      computed,
      via: "computeStand",
    };
  }
  const picked = candidates[0];
  const stand = { x: picked.x, z: picked.z, y: picked.y };
  const tp = await tpToPoint(page, stand, { tolX: 2, tolZ: 2.5, tolY: Math.max(1.2, Number(maxDy) || 1.6) });
  if (!tp.ok) {
    return {
      ok: false,
      stand: null,
      reason: `tp:${tp.reason}`,
      target: resolved,
      trace: computed?.trace ?? [],
      computed,
      via: "computeStand",
    };
  }
  const land = await readLanding(page, resolved.id);
  const dy = land?.pos && Number.isFinite(resolved.y) ? +Math.abs(land.pos.y - resolved.y).toFixed(2) : 0;
  const promptOk = requirePrompt ? (await readPrompt(page)).length > 0 : true;
  const strictBlock = opts.access === true ? await checkBlock(page, resolved) : null;
  const judge = opts.access === true
    ? strictBlock === null
    : (requireMenu ? land.menu === true : land.block === null);
  const ok = Boolean(land) && judge && dy < maxDy && !land.inCar && !land.swimming && promptOk;
  const trace = [{
    d: +Number(picked.d ?? 0).toFixed(2),
    stand: [stand.x, stand.y, stand.z],
    ok,
    reason: opts.access === true ? strictBlock : (land?.block ?? null),
    menu: land?.menu ?? false,
    dy,
    pos: land?.pos ?? null,
    precomputed: computed?.trace ?? [],
  }];
  if (!ok) {
    const reason = opts.access === true
      ? (strictBlock ?? "strict-block")
      : (land?.block ?? (requireMenu && !land?.menu ? "no-menu" : (promptOk ? "candidate-rejected" : "no-prompt")));
    return { ok: false, stand: null, reason, target: resolved, trace, computed, tp, via: "computeStand" };
  }
  return { ok: true, stand, target: resolved, trace, computed, tp, via: "computeStand" };
}
