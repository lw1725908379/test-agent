/**
 * 世界菜单「多选项」原子能力：只做 precise-interact 没有的两件事 —— 结构化读菜单、滚轮/E 输入。
 *
 * 产品契约（源码依据）：
 * - 渲染 `ui/hud.ts:2299-2318`：`.world-menu-option` 的 `data-action = o.id`，选中项加 `selected`，
 *   `o.blocked` 加 `disabled`；`hasSwitchableMenuOptions(menu)` 才渲染 `.world-menu-scroll-hint`。
 * - 切换 `core/systems/menu.ts:44 stepMenuOption`：按方向逐格，**跳过 blocked**，环绕；
 *   全部 blocked 时才逐项循环。初始选中 `defaultMenuOption` = 首个未 blocked 项。
 * - 输入 `render/input.ts:181-191`：仅 canvas wheel 且 `!shiftKey` / 面板未开时生效，
 *   步长取 `Math.sign(deltaY)` —— **滚轮 delta 大小无关，一次事件 = 一格**。
 *
 * 因此测试只需要：读 DOM（含 disabled）、读产品菜单模型（loc.menuOf）、发滚轮事件。
 * 站位/朝向全部复用 precise-interact（见 spec 的 resolveStand）。
 */

/** 读取世界菜单 DOM 状态：标题 / 选项 / 选中项 / 滚轮提示 / 结果态。 */
export async function readMenuPrompt(page) {
  return page.evaluate(() => {
    const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const g = window.__game;
    const player = g?.loc?.player ?? null;
    const vis = (e) => Boolean(e && e.getClientRects().length > 0);
    // 语义根 data-rn-component="interaction-menu" 优先；旧 class 仅作兼容兜底（集中在 readMenuPrompt / readWorldMenuState 一处）。
    const outer = [...document.querySelectorAll('[data-rn-component="interaction-menu"]')].filter(vis).at(-1)
      ?? [...document.querySelectorAll(".rn-pc-interaction")].filter(vis).at(-1)
      ?? null;
    const el = outer ?? [...document.querySelectorAll(".hud-prompt.on, .rn-pc-interaction-group")].filter(vis).at(-1) ?? null;
    const semanticOptionEls = el ? [...el.querySelectorAll("[data-action]")] : [];
    const optionEls = semanticOptionEls.length ? semanticOptionEls : (el ? [...el.querySelectorAll(".world-menu-option, .rn-pc-interaction-option")] : []);
    const options = optionEls.map((e) => ({
      text: tx(e),
      action: e.getAttribute("data-action") || e.dataset?.action || "",
      selected: e.getAttribute("aria-selected") === "true" || e.getAttribute("aria-pressed") === "true" || e.classList.contains("selected") || e.classList.contains("is-selected"),
      disabled: e.getAttribute("aria-disabled") === "true" || e.hasAttribute("disabled") || e.classList.contains("disabled") || e.classList.contains("is-disabled"),
    }));
    const hint = el?.querySelector("[data-scroll-hint], .world-menu-scroll-hint, .rn-pc-interaction-scroll-hint") ?? null;
    const toasts = [...document.querySelectorAll('[data-rn-component="toast-stack"] *, [data-testid="toast"], .hud-toasts *')]
      .map(tx)
      .filter(Boolean);
    return {
      open: Boolean(el && options.length > 0),
      title: el ? (el.getAttribute("aria-label") || tx(el.querySelector("[data-title], .world-menu-title, .rn-pc-interaction-title"))) : "",
      options,
      selectedIndex: options.findIndex((o) => o.selected),
      scrollHint: Boolean(hint && vis(hint)),
      scrollHintText: hint ? tx(hint) : "",
      hidden: Boolean(player?.hidden),
      lootOpen: Boolean(document.querySelector('[data-rn-component="container-window-view"]') || document.querySelector(".loot-shell")),
      lastToast: toasts.at(-1) ?? "",
    };
  });
}

/**
 * 读产品菜单模型（`loc.menuOf(player, getInter(id))`），用于 DOM ⇔ 模型一致性断言。
 * 返回 null 表示当前不可交互（距离/遮挡/守卫不满足）。
 */
export async function readMenuModel(page, id, { atTarget = false } = {}) {
  return page.evaluate(({ targetId, atTarget }) => {
    const l = window.__game?.loc;
    const p = l?.player;
    const it = l?.getInter?.(targetId);
    if (!it || typeof l?.menuOf !== "function") return null;
    const at = atTarget ? { ...p, x: it.x, z: it.z, y: Number.isFinite(it.y) ? it.y : p.y } : p;
    let menu = null;
    try {
      menu = l.menuOf(at, it);
    } catch {
      return null;
    }
    if (!menu) return null;
    return {
      id: menu.id ?? null,
      title: menu.title ?? "",
      options: (menu.options ?? []).map((o) => ({
        id: o.id ?? null,
        targetId: o.targetId ?? null,
        text: o.text ?? "",
        blocked: o.blocked ?? null,
        // 缺工具标记（drops.ts:511/517-518/521-529）：blocked 的权威原因，DOM 文案仅在选中该项时才渲染
        missingTool: o.missingTool ?? null,
        hold: Boolean(o.hold),
        seconds: o.seconds ?? 0,
      })),
    };
  }, { targetId: id, atTarget }).catch(() => null);
}

/**
 * 读产品内存态世界菜单（`window.__loop.input.interaction` / `input.option`）。
 * 优先用产品状态判断菜单是否出现、选项与当前选中项，不依赖 DOM 文本/类名。
 */
export async function readWorldMenuState(page) {
  return page.evaluate(() => {
    const g = window.__game;
    const input = window.__loop?.input ?? null;
    const menu = input?.interaction ?? null;
    const raw = Array.isArray(menu?.options) ? menu.options : [];
    const selectedIndex = Number.isInteger(input?.option) ? input.option : -1;
    const options = raw.map((o, i) => ({
      id: o?.id ?? null,
      targetId: o?.targetId ?? null,
      text: o?.text ?? "",
      blocked: o?.blocked ?? null,
      missingTool: o?.missingTool === true,
      disabled: Boolean(o?.blocked),
      selected: i === selectedIndex,
    }));
    return {
      ok: Boolean(input && typeof input === "object"),
      open: Boolean(menu && options.length > 0),
      id: menu?.id ?? null,
      title: menu?.title ?? "",
      options,
      selectedIndex,
      selectedId: options[selectedIndex]?.id ?? null,
      hidden: Boolean(g?.loc?.player?.hidden),
      source: "product-input-state",
    };
  }).catch(() => ({ ok: false, open: false, id: null, title: "", options: [], selectedIndex: -1, selectedId: null, source: "eval-error" }));
}

/** 用真实滚轮把世界菜单切到指定 option id，以产品 `__loop.input` 的选中项为准（不依赖 DOM）。 */
export async function selectWorldActionByState(page, action, tries = 8) {
  const max = Math.max(1, Number(tries) || 8);
  for (let i = 0; i < max; i += 1) {
    const st = await readWorldMenuState(page);
    if (!st.ok) return false;
    if (!st.open) {
      await page.waitForTimeout(150);
      continue;
    }
    if (st.selectedId === action) return true;
    if (!st.options.some((o) => o.id === action)) return false;
    await wheelStep(page, { deltaY: 120, settleMs: 200 });
  }
  return (await readWorldMenuState(page)).selectedId === action;
}

/** 可切换项个数（与 hasSwitchableMenuOptions 同源：有可用项时数可用项，全锁时数全部）。 */
export function availableCount(menu) {
  const n = menu.options.length;
  const avail = menu.options.filter((o) => !o.disabled && !o.blocked).length;
  return avail > 0 ? avail : n;
}

/** 是否应出现滚轮提示（core/systems/menu.ts:56）。 */
export function hasSwitchableMenu(menu) {
  const n = menu.options.length;
  if (n <= 1) return false;
  const avail = menu.options.filter((o) => !o.disabled && !o.blocked).length;
  return avail > 0 ? avail > 1 : n > 1;
}

/** 初始选中：首个未锁定项，全部锁定回退 0（core/systems/menu.ts:22）。 */
export function firstSelectableIndex(menu) {
  const idx = menu.options.findIndex((o) => !o.disabled && !o.blocked);
  return idx >= 0 ? idx : 0;
}

/** 下一格的选中下标：跳过 disabled、环绕（core/systems/menu.ts:44）。 */
export function nextSelectableIndex(options, from, dir) {
  const n = options.length;
  for (let k = 1; k <= n; k += 1) {
    const idx = ((from + dir * k) % n + n) % n;
    if (!options[idx].disabled && !options[idx].blocked) return idx;
  }
  return -1;
}

/** 鼠标滚轮切一格（产品只看 deltaY 符号）。`shift: true` 用于负向验证。 */
export async function wheelStep(page, { deltaY = 120, settleMs = 350, shift = false } = {}) {
  const vp = page.viewportSize() ?? { width: 1280, height: 720 };
  await page.mouse.move(Math.round(vp.width / 2), Math.round(vp.height * 0.6));
  if (shift) await page.keyboard.down("Shift");
  await page.mouse.wheel(0, deltaY);
  if (shift) await page.keyboard.up("Shift");
  await page.waitForTimeout(settleMs);
}

/** 按交互键 E 执行当前选中项。 */
export async function pressInteract(page, { settleMs = 500 } = {}) {
  await page.keyboard.press("e");
  await page.waitForTimeout(settleMs);
}

/** 搜刮面板打开时按 ESC 关掉（ESC 只在面板确实打开时按）。 */
export async function closeLootIfOpen(page, { rounds = 4 } = {}) {
  const isOpen = () => page.evaluate(() => Boolean(document.querySelector(".loot-shell, [data-rn-component='container-window-view']")));
  for (let i = 0; i < rounds; i += 1) {
    if (!(await isOpen())) return true;
    await page.keyboard.press("Escape").catch(() => {});
    await page.waitForTimeout(400);
  }
  return !(await isOpen());
}

/** 非「躲藏」且可选中项的下标。 */
export function pickNonHideIndex(menu) {
  const isHide = (o) => /hide/i.test(o.action) || /躲藏/.test(o.text);
  return menu.options.findIndex((o) => !o.disabled && !isHide(o));
}

/** 用滚轮把选中项转到指定下标（按方向逐格，最多 maxSteps 格）。 */
export async function wheelToIndex(page, index, { maxSteps = 8 } = {}) {
  let state = await readMenuPrompt(page);
  const count = state.options.length;
  if (!count) return { ok: false, reason: "no-options", state };
  if (index < 0 || index >= count) return { ok: false, reason: "bad-index", state };
  if (state.options[index].disabled) return { ok: false, reason: "disabled-target", state };
  const start = state.selectedIndex;
  const forward = index > start;
  let steps = 0;
  while (steps < maxSteps && state.selectedIndex !== index) {
    await wheelStep(page, { deltaY: forward ? 120 : -120 });
    steps += 1;
    state = await readMenuPrompt(page);
    if (!state.open) break;
  }
  return { ok: state.selectedIndex === index, steps, state, start, count };
}
