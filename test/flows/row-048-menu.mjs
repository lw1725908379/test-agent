// ROW-048：只选择至少两个可用选项的菜单。
export function usableOptions(menu) {
  return (menu?.options ?? []).filter((o) => !o.blocked && !o.disabled).length;
}

export function menuSignature(menu) {
  return JSON.stringify((menu?.options ?? []).map((o) => [o.id, o.targetId ?? null, Boolean(o.blocked || o.disabled)]));
}

export function evidenceName(id, suffix) {
  const raw = String(id ?? "unknown");
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i += 1) hash = Math.imul(hash ^ raw.charCodeAt(i), 16777619) >>> 0;
  const safe = raw.replace(/[^a-zA-Z0-9_.-]+/g, "_").slice(0, 60) || "target";
  return `048-${safe}-${hash.toString(16).padStart(8, "0")}-${suffix}.png`;
}

export function classifyResults(results) {
  const verified = results.filter((r) => r.status === "verified");
  const skipped = results.filter((r) => r.status.startsWith("skip:"));
  const failed = results.filter((r) => r.status === "failed");
  return { verified, skipped, failed, status: failed.length ? "failed" : verified.length ? "passed" : "skipped" };
}

/**
 * 防止这产品又改 id做的兜底....产品稳定后以id校验断言
 * live 菜单是否属于候选目标。全部用运行时产品关系判定，不依赖 id 命名：
 * - menu.id 兼容旧格式 `inter:<id>`；
 * - owner：产品当前菜单的拥有者（interactable id）；
 * - pairedInter：拥有者/目标声明的配对交互（容器与其躲藏槽、车门与车身等）；
 * - optionTargets：菜单选项自带的 targetId（合并配对菜单时会带）。
 * 产品改 id 后只要仍暴露这几条关系，判定就不受影响；owner 也可以由 `menusFor(player)[0].it` 实时解析。
 */
export function menuTargetsId(state, targetId) {
  if (!targetId) return true;
  if (state?.menu?.id === `inter:${targetId}`) return true;
  const rel = state?.rel ?? {};
  if (rel.owner === targetId) return true;
  if (rel.paired === targetId) return true;
  if (rel.targetPaired && rel.targetPaired === rel.owner) return true;
  if ((rel.optionTargets ?? []).includes(targetId)) return true;
  return false;
}

export function menuIssue(state, targetId, signature = null) {
  if (!state?.available) return "product-menu-unavailable";
  if (!state.menu) return "menu-lost";
  if (!menuTargetsId(state, targetId)) return `target-changed:${state.menu.id ?? "none"}`;
  if (usableOptions(state.menu) < 2) return `usable-options:${usableOptions(state.menu)}`;
  if (signature !== null && menuSignature(state.menu) !== signature) return "menu-changed";
  if (!Number.isInteger(state.selectedIndex) || state.selectedIndex < 0 || state.selectedIndex >= state.menu.options.length) return "selection-unavailable";
  const selected = state.menu.options[state.selectedIndex];
  if (selected.blocked || selected.disabled) return "selection-blocked";
  return null;
}

export async function readCurrentWorldMenu(page, targetId = null) {
  return page.evaluate((tid) => {
    const input = window.__loop?.input;
    if (!input || !("interaction" in input) || !("option" in input)) return { available: false, menu: null, selectedIndex: null };
    const g = window.__game;
    const l = g?.loc;
    const pl = l?.player;
    const menu = input.interaction;
    const rel = { owner: null, paired: null, targetPaired: null, optionTargets: [] };
    if (menu) {
      rel.optionTargets = (menu.options ?? []).map((o) => o?.targetId ?? null).filter(Boolean);
      let ownerId = typeof menu.id === "string" && menu.id.startsWith("inter:") ? menu.id.slice(6) : null;
      // id 前缀/格式变了也能实时问产品：当前朝向下的首选交互点就是 live 菜单拥有者
      if (!ownerId && typeof l?.menusFor === "function" && pl) {
        try { ownerId = l.menusFor(pl, window.__view?.yaw ?? pl.yaw)?.[0]?.it?.id ?? null; } catch { ownerId = null; }
      }
      if (ownerId) {
        rel.owner = ownerId;
        rel.paired = l?.getInter?.(ownerId)?.pairedInter ?? null;
      }
      if (tid) rel.targetPaired = l?.getInter?.(tid)?.pairedInter ?? null;
    }
    return {
      available: true,
      selectedIndex: input.option,
      menu: menu ? { id: menu.id ?? null, title: menu.title ?? "", options: (menu.options ?? []).map((o) => ({
        id: o.id ?? null, targetId: o.targetId ?? null, text: o.text ?? "", blocked: o.blocked ?? null,
      })) } : null,
      rel,
    };
  }, targetId);
}

/**
 * 实时判“目标当前有菜单，且 live 菜单属于它”。
 * 优先读 live 菜单（input.interaction）；调试全局不可用时退到产品纯函数 loc.menuOf（只判可达 + 有菜单）。
 * 归属用 owner / pairedInter / 选项 targetId，同样不依赖 id 命名。
 */
export async function readMenuPresence(page, targetId) {
  return page.evaluate((tid) => {
    const l = window.__game?.loc;
    const pl = l?.player;
    if (!l || !pl) return { ok: false, reason: "no-scene" };
    const it = l.getInter?.(tid) ?? null;
    if (!it) return { ok: false, reason: "no-target" };
    let ownMenu = null;
    try { ownMenu = typeof l.menuOf === "function" ? l.menuOf(pl, it) : null; } catch { ownMenu = null; }
    if (!ownMenu || !(ownMenu.options ?? []).length) return { ok: false, reason: "no-menu" };
    const input = window.__loop?.input;
    const live = input?.interaction ?? null;
    if (!live) return { ok: true, via: "menuOf", title: ownMenu.title ?? "" };
    let ownerId = typeof live.id === "string" && live.id.startsWith("inter:") ? live.id.slice(6) : null;
    const owner = ownerId ? l.getInter?.(ownerId) ?? null : null;
    const optionTargets = (live.options ?? []).map((o) => o?.targetId ?? null).filter(Boolean);
    const hit = ownerId === tid
      || owner?.pairedInter === tid
      || (ownerId && it.pairedInter === ownerId)
      || optionTargets.includes(tid);
    return { ok: hit, via: "live", owner: ownerId, title: live.title ?? "", options: (live.options ?? []).length };
  }, targetId).catch((error) => ({ ok: false, reason: `eval-error:${String(error?.message ?? error).slice(0, 80)}` }));
}

// 每次采样都重新读取产品当前菜单；菜单变化属于前置失效，稳定菜单未切换才是断言失败。
export async function observeWheel(readState, targetId, signature, expected, { timeoutMs = 3_000, pollMs = 100, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  const started = Date.now();
  let state;
  do {
    state = await readState();
    const issue = menuIssue(state, targetId, signature);
    if (issue === "product-menu-unavailable") throw new Error("产品菜单运行态不可读取");
    if (issue) return { ok: false, issue, state };
    if (state.selectedIndex === expected) return { ok: true, state };
    if (Date.now() - started >= timeoutMs) break;
    await wait(pollMs);
  } while (true);
  return { ok: false, issue: null, state };
}
