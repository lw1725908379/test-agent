/**
 * prompt：交互提示的**稳定读取层**（产品数据优先，DOM 选择器兜底）。
 *
 * 产品事实：HUD/PC 交互提示由 `loc.menuOf(player, interactable)` 生成
 *   （`InteractMenu { title, options: [{ text, blocked, ... }] }`，core/world/interact.ts:15-39）。
 * 只读 DOM 类名（`.rn-pc-interaction-*` / `.hud-prompt.on`）会随 UI 改版失效；
 * 因此这里先读产品菜单数据，再退回多套 DOM 选择器，最后才返回空。
 */
export async function readPromptData(page, targetId = null) {
  return page.evaluate((id) => {
    const g = window.__game;
    const l = g?.loc;
    const p = l?.player;
    const it = id ? (l?.getInter?.(id) ?? null) : null;
    let menu = null;
    try { menu = it && l?.menuOf ? l.menuOf(p, it) : null; } catch { menu = null; }

    const visible = (el) => Boolean(el && el.getClientRects().length && el.offsetParent !== null);
    const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const group = [...document.querySelectorAll(".rn-pc-interaction-group, .hud-prompt.on")]
      .filter(visible)
      .at(-1) ?? null;
    const domTitle = group ? (tx(group.querySelector(".rn-pc-interaction-title, .world-menu-title")) || tx(group)) : "";
    const domOptions = group ? [...group.querySelectorAll(".rn-pc-interaction-option, .world-menu-option")].map(tx) : [];
    const productOptions = (menu?.options ?? []).map((o) => String(o.text ?? "")).filter(Boolean);

    return {
      title: menu ? String(menu.title ?? "") : domTitle,
      options: menu ? productOptions : domOptions,
      blocked: menu ? (menu.options ?? []).filter((o) => o.blocked).map((o) => String(o.text ?? "")) : [],
      source: menu ? "product-menu" : (domTitle ? "dom" : "none"),
    };
  }, targetId).catch(() => null);
}
