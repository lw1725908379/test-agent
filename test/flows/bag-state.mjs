import { PANEL_STATE_KEYS, readPanelState } from "./panel-state.mjs";

/**
 * 背包 / 装备槽 / HUD 武器栏状态读取（在 panel-state 基础上追加）。
 * 契约：返回对象必须包含 BAG_STATE_KEYS 的全部字段；spec 用 assertBagStateShape 做形状自检。
 *
 * 数据来源优先级：
 *   1) 产品运行时（g.profile/g.p 的 inv.slots / equip）决定物品 id、数量、是否装备；
 *   2) DOM 只用稳定语义锚点（bag-window-view / data-rn-inv-cell / data-rn-gear-cell / data-gear / aria-label）；
 *   3) class 仅作旧版/移动端兜底，避免 PC class 改名导致全链失效。
 */
export const BAG_STATE_KEYS = [
  ...PANEL_STATE_KEYS,
  "bagWindow", "bagTitle", "bagCells", "gear", "hud", "equipPrimary", "equipBelt", "invSlots",
];

export async function readBagState(page, { targetId = "lenny" } = {}) {
  const base = await readPanelState(page, { targetId });
  const extra = await page.evaluate(() => {
    const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const visible = (e) => Boolean(e && e.getClientRects().length > 0);
    const g = window.__game;
    const equip = g?.profile?.equip ?? g?.p?.equip ?? null;
    const rawSlots = g?.profile?.inv?.slots ?? g?.p?.inv?.slots ?? [];
    const invPanel = [...document.querySelectorAll('#ui .panel[data-panel="inventory"]')].find(visible) ?? null;
    const win = (invPanel && [...invPanel.querySelectorAll('[data-rn-component="bag-window-view"], .iw.iw-bag')].find(visible))
      || [...document.querySelectorAll('[data-rn-component="bag-window-view"], .iw.iw-bag')].find(visible)
      || null;
    const slotRoot = win ?? document;
    const stackOf = (slot) => {
      const s = rawSlots[slot];
      return s && typeof s === "object" ? s : null;
    };
    const parseStack = (raw) => {
      try { return raw ? JSON.parse(raw) : null; } catch { return null; }
    };
    const EQUIP_BY_GEAR = ["primary", "secondary", "armor", "bag", "belt"];
    const gearRuntimeStack = (el) => {
      const gear = Number(el.dataset.gear);
      if (gear >= 0 && gear < EQUIP_BY_GEAR.length) {
        const st = equip?.[EQUIP_BY_GEAR[gear]];
        return st && typeof st === "object" ? st : null;
      }
      return parseStack(el.dataset.dragStack || "") ?? null;
    };
    const bagNodeList = [...slotRoot.querySelectorAll('[data-rn-inv-cell][data-slot], .bag-receive-grid .bm-cell[data-slot]')]
      .filter((c) => c.closest('[data-rn-component="bag-window-view"], .iw.iw-bag') || !win);
    const bagCells = bagNodeList.map((c) => {
      const slot = Number(c.dataset.slot);
      const stack = stackOf(slot);
      const kind = c.dataset.kind || "";
      const hasRuntime = Boolean(stack);
      const emptyFromDom = kind === "empty" || (!kind && (c.classList.contains("is-empty") || c.classList.contains("empty")));
      const empty = !hasRuntime && emptyFromDom;
      const locked = kind === "locked" || c.classList.contains("is-locked") || c.classList.contains("locked");
      return {
        slot,
        label: c.getAttribute("aria-label") || "",
        count: stack ? String(Number(stack.n) || 0) : tx(c.querySelector(".rn-pc-bag-count, .bm-count")),
        empty,
        locked,
        itemId: stack?.id ?? null,
        filled: hasRuntime && !empty,
      };
    });
    const gear = [...slotRoot.querySelectorAll('[data-rn-gear-cell][data-gear], .bm-eq[data-gear]')].map((e) => {
      const gearIdx = Number(e.dataset.gear);
      const runtimeStack = gearRuntimeStack(e);
      const drag = e.dataset.dragStack || (runtimeStack ? JSON.stringify(runtimeStack) : "");
      const parsed = runtimeStack ?? parseStack(drag);
      const cls = String(e.className || "");
      const isPocket = gearIdx >= 5 || e.dataset.pocket !== undefined;
      const locked = e.dataset.locked === "true" || cls.includes("is-locked") || cls.includes("locked");
      // 主装备槽/口袋优先用运行时 stack 判断 filled；口袋无运行时映射时用 data-drag-stack，最后才看 class。
      const filled = Boolean(parsed && (parsed.id || Number(parsed.n) > 0))
        || (isPocket
          ? !e.classList.contains("is-empty") && !e.classList.contains("empty") && Boolean(drag)
          : false);
      return {
        gear: gearIdx,
        cls,
        label: e.getAttribute("aria-label") || "",
        count: parsed ? String(Number(parsed.n) || 1) : tx(e.querySelector(".rn-pc-equipment-count, .bm-count")),
        dragStack: drag,
        locked,
        empty: !filled && !locked,
        filled,
        itemId: parsed?.id ?? null,
      };
    });
    const quick = document.querySelector('[data-rn-component="quickbar"]')
      ?? document.querySelector(".qs.wpn, .rn-pc-quick-wpn");
    return {
      bagWindow: Boolean(win),
      bagTitle: win ? tx(win.querySelector(".rn-pc-bag-title-text, .rn-pc-bag-title, .iw-title")) : "",
      bagCells,
      gear,
      hud: quick
        ? {
          name: tx(quick.querySelector(".wpn-name, .rn-pc-quick-wpn-name")),
          mag: tx(quick.querySelector(".wpn-mag, .rn-pc-quick-wpn-mag")),
          res: tx(quick.querySelector(".wpn-res, .rn-pc-quick-wpn-res")),
          cls: String(quick.className || ""),
        }
        : (() => {
          const pl = g?.loc?.player;
          const active = Number.isInteger(pl?.active) ? pl.active : -1;
          const w = active >= 0 ? pl?.weapons?.[active] : null;
          return w ? { name: w.id ?? "", mag: String(w.ammo ?? ""), res: "", cls: "" } : null;
        })(),
      equipPrimary: equip?.primary ? { id: equip.primary.id ?? null, n: equip.primary.n ?? null } : null,
      equipBelt: equip?.belt ? { id: equip.belt.id ?? null, n: equip.belt.n ?? null } : null,
      // 背包格 slot 索引（保留原始 inv.slots 下标，与语义格 data-rn-inv-cell[data-slot] 对应）
      invSlots: rawSlots.map((s, index) => (s ? { index, id: s.id ?? null, n: Number(s.n) || 0 } : null)).filter(Boolean),
    };
  });
  return { ...base, ...extra };
}

/** 状态形状自检：缺字段立即失败，避免 undefined 跑到业务断言 */
export function assertBagStateShape(state, expect, label = "state") {
  for (const key of BAG_STATE_KEYS) {
    expect(state, `[state-shape] ${label} 缺少字段 ${key}（readBagState 契约）`).toHaveProperty(key);
  }
}
