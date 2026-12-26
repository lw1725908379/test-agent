/**
 * b08-dev-b08-03：ROW-413（RN-1127-0473/0474）脏钱不足与地点限制校验能力。
 *
 * 产品锚点（只读产品源码 D:/codes/redname）：
 *   - 可解锁状态/热钱不足：core/systems/economy/research.ts:135-153 canResearch：
 *     已研究/未开放/前置/等级/热度 → 具体 reason；否则 cost>0 且 dirtyCashTotal < cost → NOTICE.noCash「热钱不足」；
 *     researchPlaceBlock（:182-198）：无场景放行、motel 放行、自有 settlement 放行，其余返回
 *     「只能在海岸据点和火烈鸟礁解锁」；researchUnlockReason = canResearch ?? researchPlaceBlock；
 *     research() 先做 unlockReason 检查，失败不扣款、不写 g.p.tree。
 *   - 面板状态：ui/panels/econ.ts:230-330,342-390（unlockReason 决定 showcase.disabledReason；
 *     节点 subKind=price-short 当脏钱不足；status=available 但 ready=false）；
 *     supply-tree-view/graph.ts:140-200（is-st-available / is-price-short）；
 *     supply-tree-view/showcase.ts:225-290（unlockBtn.disabled/aria-disabled、.rn-pc-supply-cta-reason 文本）。
 *   - 解锁请求：ui-shared/supplyUnlock.ts:75-125 requestSupplyUnlock 先判 supplyUnlockBlock，
 *     非空直接返回 reason（不弹确认框、不扣款）；联机 g.act 同步返回 null，拒绝文案由服务端 toast 异步下发（net/client.ts:1298-1300）。
 *   - 场景：net/realmClient.ts:317 city/roam→scene city location roam；test/flows/scene.mjs#enterScene 走 travel.go。
 */
import { pollUntil } from "./poll.mjs";
import { enterScene } from "./scene.mjs";
import { researchNode } from "./g2-dev-g2-15.mjs";
import {
  readTreeState, selectTreeBranch, selectTreeNode, readGameEconomy, TREE_BRANCHES,
  SUPPLY_CANDIDATES, unlockNodeViaUi,
} from "./b08-dev-b08-01.mjs";

/** 遍历分支查找满足谓词的节点（返回 branch/node/state）。 */
export async function findTreeNode(page, predicate, { branches = TREE_BRANCHES } = {}) {
  for (const b of branches) {
    const sel = await selectTreeBranch(page, b.id);
    if (!sel.ok || !sel.state) continue;
    const hit = sel.state.nodes.find((n) => predicate(n, sel.state));
    if (hit) return { ok: true, branch: b.id, node: hit, state: sel.state };
  }
  return { ok: false, reason: "no-matching-node" };
}

/** 点击树节点并等选中/展示舱同步（无 expectName 时按选中态）。 */
export async function clickTreeNode(page, nodeId) {
  const btn = page.locator(`#ui .panel[data-panel="tree"] button.rn-pc-supply-node[data-node="${nodeId}"]`).first();
  if (!(await btn.count().catch(() => 0))) return { ok: false, reason: "node-not-found" };
  await btn.click({ timeout: 3_000 }).catch(() => undefined);
  const waited = await pollUntil(
    () => readTreeState(page),
    (s) => Boolean(s && s.open && s.selectedNodeId === nodeId && s.showcase && s.showcase.visible && s.showcase.name),
    { timeoutMs: 3_500, pollMs: 120, label: `tree:click:${nodeId}`, log: false },
  );
  return { ok: waited.ok, state: waited.value ?? await readTreeState(page) };
}

/** 尝试点击解锁按钮（若禁用仅记录，不强行绕过）；返回按钮状态与是否出现确认弹窗。 */
export async function tryClickUnlockButton(page, { settleMs = 600 } = {}) {
  const btn = page.locator('#ui .panel[data-panel="tree"] .rn-pc-supply-unlock-cta').first();
  if (!(await btn.count().catch(() => 0)) || !(await btn.isVisible().catch(() => false))) {
    return { ok: false, reason: "unlock-cta-missing", disabled: null, clicked: false, dialogSeen: false };
  }
  const disabled = await btn.isDisabled().catch(() => null);
  let clicked = false;
  if (disabled !== true) {
    clicked = await btn.click({ timeout: 2_500 }).then(() => true, () => false);
  } else {
    // 原生 disabled 点击不会触发事件；用 force click 验证也无副作用
    await btn.click({ force: true, timeout: 1_500 }).then(() => { clicked = true; }, () => undefined);
  }
  const dialog = page.locator('#ui .panel[data-panel="confirmDialog"] [data-rn-component="duty-confirm-dialog"]').first();
  const dialogSeen = await pollUntil(() => dialog.isVisible().catch(() => false), (v) => v === true, {
    timeoutMs: settleMs, pollMs: 100, label: "unlock:dialog-check", log: false,
  });
  return { ok: true, disabled, clicked, dialogSeen: dialogSeen.ok };
}

/** 调用产品命令 economy.research 取拒绝回执（仅用于验证产品系统反馈；不替代 UI 查看）。 */
export async function attemptResearchCommand(page, nodeId) {
  const res = await researchNode(page, nodeId);
  return { ret: res.error ?? null, ok: res.ok, toasts: res.toasts ?? [] };
}

/** 关闭当前所有面板后切到城市（roam）做地点限制校验。 */
export async function enterCityForPlaceCheck(page, { testInfo = null, reason = "ROW-413" } = {}) {
  await page.keyboard.press("Escape").catch(() => undefined);
  await pollUntil(
    () => page.evaluate(() => !document.querySelector('#ui .panel[data-panel="tree"]')
      && !document.querySelector('#ui .panel[data-panel="escMenu"]')
      && !document.querySelector('#ui .panel[data-panel="confirmDialog"]')).catch(() => false),
    (v) => v === true,
    { timeoutMs: 2_000, pollMs: 120, label: `${reason}:close-before-city`, log: false },
  );
  const city = await enterScene(page, "roam", { force: true, why: `${reason}:city`, testInfo, travelTimeoutMs: 120_000 });
  return { ok: city.ok, how: city.how ?? null, reason: city.reason ?? null, locId: city.locId ?? "roam" };
}

/** 核验资金/节点未被修改的差异列表。 */
export function unchangedMismatches(before, after, nodeId) {
  const out = [];
  if (!before || !after) return ["economy-missing"];
  for (const key of ["cash", "stash", "baseCash", "deskDirty", "portable", "total"]) {
    if (before.sources[key] !== after.sources[key]) out.push(`${key}:${before.sources[key]}->${after.sources[key]}`);
  }
  if (before.deposit !== after.deposit) out.push(`deposit:${before.deposit}->${after.deposit}`);
  const hadBefore = (before.tree ?? []).includes(nodeId);
  const hadAfter = (after.tree ?? []).includes(nodeId);
  if (hadBefore !== hadAfter) out.push(`tree:${hadBefore}->${hadAfter}`);
  if (hadAfter) out.push("node-unlocked");
  return out;
}

/**
 * 构造「可检查但脏钱不足」状态：先找 is-st-available.is-price-short 节点；
 * 若账号脏钱过多不存在该状态，则用产品 UI 解锁部分高费用候选节点作为 setup 消耗脏钱，
 * 再重新查找（不添加现金、不启用 free_research；解锁副作用记录在 setupUnlocks）。
 */
export async function ensureInsufficientNode(page, { maxSetupUnlocks = 10 } = {}) {
  const setupUnlocks = [];
  for (let i = 0; i <= maxSetupUnlocks; i += 1) {
    const found = await findTreeNode(page, (n) => n.status === "available" && n.priceShort && n.statusCount === 1);
    if (found.ok) return { ok: true, found, setupUnlocks };
    if (i === maxSetupUnlocks) break;
    const econ = await readGameEconomy(page);
    if (!econ) return { ok: false, reason: "economy-unreadable", setupUnlocks };
    const affordable = [...SUPPLY_CANDIDATES]
      .filter((c) => !econ.tree.includes(c.id) && c.cost > 0 && c.cost <= econ.sources.total)
      .sort((a, b) => b.cost - a.cost);
    const pick = affordable[0] ?? null;
    if (!pick) {
      return { ok: false, reason: `no-insufficient-node(total=${econ.sources.total},tree=${econ.tree.length})`, setupUnlocks };
    }
    const sb = await selectTreeBranch(page, pick.branch);
    const sn = sb.ok ? await selectTreeNode(page, pick.id, { expectName: pick.name }) : { ok: false };
    if (!sn.ok) return { ok: false, reason: `setup-node-unselectable:${pick.id}`, setupUnlocks };
    const unlocked = await unlockNodeViaUi(page, pick.id, { timeoutMs: 7_000 });
    if (!unlocked.unlocked) {
      return { ok: false, reason: `setup-unlock-failed:${pick.id}:${unlocked.reason ?? (unlocked.confirm ? "not-unlocked" : "confirm-missing")}`, setupUnlocks };
    }
    setupUnlocks.push({ nodeId: pick.id, cost: pick.cost });
  }
  return { ok: false, reason: "insufficient-node-not-found", setupUnlocks };
}

/** 读产品状态中的脏钱来源与树（透传 01）。 */
export { readGameEconomy };

/** 读树状态（透传 01）。 */
export { readTreeState };
