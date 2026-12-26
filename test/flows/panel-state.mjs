/**
 * 面板/菜单/背包/任务的统一状态读取（单一来源，避免各 spec 手写导致字段漂移）。
 * 契约：返回对象必须包含 PANEL_STATE_KEYS 的全部字段；spec 用 assertPanelStateShape 做形状自检。
 *
 * 定位原则（Playwright 官方 + 本项目 UI 稳定标识契约）：
 *   1) 状态判据优先读产品运行时（window.__game / __loop），不用 DOM 代替结算；
 *   2) DOM 只用稳定语义契约：data-rn-component / data-panel / data-offer / data-task-id / role+name；
 *   3) class 选择器仅作历史/移动端兜底，不得成为新增用例的唯一锚点。
 */
export const PANEL_STATE_KEYS = [
  "locId", "pos", "hasLiveInter", "inReach",
  "promptTitle", "promptOptions", "menuActions",
  "panels", "panelIds", "pausePanels", "shopOpen",
  "banners", "cards", "toasts", "panelText", "body",
  "itemRows", "invSource", "inv", "invCounts", "uiCells",
  "quest", "lennyStart", "pistol", "guideDone",
];

export async function readPanelState(page, { targetId = "lenny" } = {}) {
  return page.evaluate((id) => {
    const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const visible = (e) => Boolean(e && e.getClientRects().length > 0);
    const pickVisible = (sel) => [...document.querySelectorAll(sel)].find(visible) ?? null;
    const g = window.__game;
    const l = g?.loc;
    const ch = l?.player;
    const flags = g?.profile?.sys?.guide?.flags ?? {};
    const it = l?.getInter?.(id) ?? l?.interById?.get?.(id) ?? null;
    let inReach = null;
    try {
      if (!it) inReach = "no-live-inter";
      else inReach = l?.interactionBlock ? (l.interactionBlock(ch, it, false, true) ?? null) : null;
    } catch {
      inReach = "eval-error";
    }
    // 世界菜单优先读产品运行时状态（render/input.ts: input.interaction / option）；DOM 仅作兼容回退。
    const input = window.__loop?.input ?? null;
    const hudInteraction = window.__loop?.hud?.interaction ?? null;
    const worldMenu = input?.interaction ?? hudInteraction?.menu ?? null;
    const worldOptions = Array.isArray(worldMenu?.options) ? worldMenu.options : [];
    // 语义根：data-rn-component="interaction-menu"（PC/Mobile 契约），旧 class 仅兜底。
    const promptEl = pickVisible('[data-rn-component="interaction-menu"]')
      ?? pickVisible(".rn-pc-interaction, .hud-prompt.on, .rn-pc-interaction-group");
    const panelEls = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(visible);
    const panels = [...document.querySelectorAll(".panels > *")].map((e) => String(e.className)).slice(0, 8);
    const slots = (g?.profile?.inv?.slots ?? g?.p?.inv?.slots ?? []).filter(Boolean);
    const invSource = slots.length ? "profile" : "ui";
    const countById = (itemId) => slots.filter((s) => s.id === itemId).reduce((n, s) => n + (Number(s.n) || 0), 0);
    const uiCells = [...document.querySelectorAll('[data-rn-inv-cell][data-slot], .bag-receive-grid .bm-cell[data-slot]')]
      .filter(visible)
      .map((c) => ({
        label: c.getAttribute("aria-label") || "",
        count: tx(c.querySelector(".rn-pc-bag-count, .bm-count")),
      }));
    const countByLabel = (prefix) => uiCells
      .filter((c) => c.label.startsWith(prefix))
      .reduce((n, c) => n + (/^\d+$/.test(c.count) ? Number(c.count) : 1), 0);
    // 商品/黑市：语义根 market-trade-view + 卡片 data-offer；class 只做无契约时的兜底。
    const marketRoot = pickVisible('[data-rn-component="market-trade-view"]')
      ?? panelEls.find((e) => e.dataset?.panel === "shop")
      ?? null;
    const marketButtons = marketRoot ? [...marketRoot.querySelectorAll("button")].filter(visible) : [];
    const semanticBanners = marketButtons.filter(
      (b) => !b.hasAttribute("data-offer") && !b.hasAttribute("role") && /第[一二]步|免费领取|免费解锁/.test(tx(b)),
    );
    const bannerEls = semanticBanners.length
      ? semanticBanners
      : [...document.querySelectorAll(".rn-pc-mt-starter, .bm-starter")].filter(visible);
    const cardNodes = [
      ...(marketRoot ? [...marketRoot.querySelectorAll("[data-offer]")] : []),
      ...document.querySelectorAll(".bm-card[data-offer]"),
    ].filter((c, i, arr) => arr.indexOf(c) === i && visible(c));
    // 卡片脚注按用户可见价格/免费/解锁 token 读取（不绑定 rn-pc-mt-foot-main 类名），class 仅兜底。
    const footOf = (c) => {
      const token = [...c.querySelectorAll("span, b, strong")]
        .filter((e) => e.children.length === 0)
        .map(tx)
        .filter((t) => /^(\$|免费|解锁)/.test(t))
        .at(-1);
      return token ?? tx(c.querySelector(".rn-pc-mt-foot-main") ?? c.querySelector(".rn-pc-mt-card-foot, .bm-card-foot"));
    };
    const semanticRows = panelEls.reduce((n, el) => n
      + [...el.querySelectorAll("[data-offer], [data-rn-inv-cell][data-slot], [data-item-id]")].filter(visible).length, 0);
    const legacyRows = panelEls.reduce((n, el) => n
      + [...el.querySelectorAll(".bm-cell[data-slot], .bslot, [data-item]")].filter(visible).length, 0);
    // HUD 任务卡：语义 task-list 根 + data-task-id；标题取 strong（文案用户可见），class 仅兜底。
    const taskRows = [...document.querySelectorAll('[data-rn-component="task-list"] [data-task-id]')].filter(visible);
    const primaryTask = taskRows.find((r) => r.dataset.taskId === "guide_next")
      ?? taskRows.find((r) => String(r.dataset.taskId || "").startsWith("guide_"))
      ?? taskRows[0]
      ?? null;
    const taskTitle = tx(primaryTask?.querySelector("strong"))
      || (primaryTask ? (primaryTask.innerText || "").split(/\r?\n/).map((s) => s.trim()).find(Boolean) || "" : "");
    const toastEls = document.querySelector('[data-rn-component="toast-stack"]')
      ? [...document.querySelector('[data-rn-component="toast-stack"]').children]
      : [...(document.querySelector(".hud-toasts")?.children ?? [])];
    return {
      locId: l?.def?.id ?? null,
      pos: ch ? { x: +ch.x.toFixed(2), y: +ch.y.toFixed(2), z: +ch.z.toFixed(2) } : null,
      hasLiveInter: Boolean(it),
      inReach,
      promptTitle: worldMenu?.title ?? (promptEl ? (promptEl.getAttribute("aria-label") || tx(promptEl.querySelector(".world-menu-title, .rn-pc-interaction-title")) || tx(promptEl)) : ""),
      promptOptions: worldOptions.length
        ? worldOptions.map((o) => String(o?.text ?? ""))
        : (promptEl ? [...promptEl.querySelectorAll("[data-action]")].map(tx) : []),
      menuActions: worldOptions.length
        ? worldOptions.map((o) => String(o?.id ?? ""))
        : (promptEl ? [...promptEl.querySelectorAll("[data-action]")].map((o) => o.dataset?.action ?? o.getAttribute("data-action") ?? "").filter(Boolean) : []),
      panels,
      panelIds: panelEls.map((e) => e.dataset?.panel ?? ""),
      pausePanels: [...document.querySelectorAll(".esc-menu")].filter(visible).length
        + panels.filter((p) => p.includes("tone-system")).length,
      shopOpen: panelEls.some((e) => e.dataset?.panel === "shop")
        || Boolean(marketRoot || document.querySelector(".bm[data-shop], .bm-list")),
      banners: bannerEls.map((b) => ({ text: tx(b), disabled: Boolean(b.disabled || b.getAttribute("aria-disabled") === "true") })),
      cards: cardNodes.map((c) => {
        const cls = String(c.className || "");
        return {
          offer: c.dataset.offer ?? "",
          // PC 黑市用 data-free="true" 表示免费高亮；映射成旧断言口径的 is-free 语义，避免恒真。
          cls: cls + (c.dataset.free === "true" && !cls.includes("is-free") ? " is-free" : ""),
          foot: footOf(c),
        };
      }),
      toasts: toastEls.map(tx).filter(Boolean).slice(-4),
      panelText: panelEls.map((el) => (el.innerText || "").replace(/\s+/g, " ")).join(" ").slice(0, 400),
      body: (document.body.innerText || "").replace(/\s+/g, " ").slice(0, 400),
      itemRows: semanticRows || legacyRows,
      invSource,
      inv: {
        dp9_mk1: invSource === "profile" ? countById("dp9_mk1") : countByLabel("USP Mk1"),
        pistol_ammo_1: invSource === "profile" ? countById("pistol_ammo_1") : countByLabel("手枪弹药"),
      },
      // 全量物品计数（口袋与背包共用同一份 PlayerState.inv，可用于守恒断言）
      invCounts: slots.reduce((acc, s) => {
        acc[s.id] = (acc[s.id] ?? 0) + (Number(s.n) || 0);
        return acc;
      }, {}),
      uiCells: uiCells.slice(0, 12),
      quest: taskTitle
        || tx(document.querySelector(".rn-pc-task-row.is-primary.is-guide .rn-pc-task-title"))
        || tx(document.querySelector(".rn-pc-task-row.is-primary .rn-pc-task-title"))
        || tx(document.querySelector(".hud-quest-row.is-primary.is-guide .hud-quest-text"))
        || tx(document.querySelector(".hud-quest-row.is-primary")),
      lennyStart: Number(flags.lennyStart ?? 0),
      pistol: Number(flags.pistol ?? 0),
      guideDone: g?.profile?.sys?.guide?.done ?? [],
    };
  }, targetId);
}

/** 状态形状自检：缺字段立即失败，避免 undefined 跑到业务断言 */
export function assertPanelStateShape(state, expect, label = "state") {
  for (const key of PANEL_STATE_KEYS) {
    expect(state, `[state-shape] ${label} 缺少字段 ${key}（readPanelState 契约）`).toHaveProperty(key);
  }
}
