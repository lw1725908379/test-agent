/**
 * 聊天面板原子能力（打开 / 读取 / 输入 / 关闭）。
 *
 * 产品契约（源码依据）：
 * - Enter 打开聊天：`ui/hud.ts`（`panels.open("chat")`），PC/Mobile 都注册同一个面板键 `chat`。
 * - 面板锚点 `[data-panel="chat"]` 来自产品 `registerPanel("chat", ...)`，PC 在
 *   `ui/panels/social.ts`、Mobile 在 `ui-mobile/panels/social.ts`，两端一致。
 * - 输入框类名**双端不同**：PC 是 `input.rn-pc-sc-input`
 *   （`ui-components/web/social/social-chat-view/chatInput.ts`），Mobile 是 `input.chat-input`
 *   （`ui-mobile/hud.ts`）。类名会随 UI 重构漂移，所以这里不写死单端类名，而是按
 *   「语义 → 已知类名 → 结构」三层实时解析，并把命中的依据（via）带进状态与日志。
 * - 消息正文类名同样双端不同：PC `.rn-pc-sc-txt`（`ui-components/web/social/social-chat-view/chatRows.ts`），
 *   Mobile `.chat-txt`。
 * - 打字态屏蔽：`render/input.ts` `typing()` 判定 `document.activeElement` 为 INPUT/TEXTAREA/SELECT
 *   时 `onKeyDown` 直接 return，所以输入框聚焦时 WASD 不会进入游戏输入。
 * - 面板打开时世界输入整体停用：`render/input.ts`。
 * - 发送只在 Enter：`ui/panels/social.ts` `bindChatSend`，打字后不按 Enter 不会发出消息。
 * - ESC 语义：面板栈为空时按 ESC 会打开局内菜单（`esc-menu`），因此关闭聊天后必须确认没有误开。
 */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 面板锚点：产品 registerPanel("chat") 的稳定契约，两端一致。 */
export const CHAT_PANEL_SEL = '[data-panel="chat"]';

/**
 * 输入框解析顺序（同一个 selector list，按文档顺序取第一个可见项）：
 *   1. aria-label 命中「聊天输入」——产品两端都用 tr("聊天输入") 作为可访问名；
 *   2-3. 已知类名（PC / Mobile），保留为确定性兜底；
 *   4-5. 结构兜底：面板内 textarea / input[type=text]，类名改掉也能命中。
 * 命中依据会写进 state.via / state.inputDesc，类名漂移时日志一眼可见。
 */
export const CHAT_INPUT_SEL = [
  `${CHAT_PANEL_SEL} input[aria-label="聊天输入"]`,
  `${CHAT_PANEL_SEL} input.rn-pc-sc-input`,
  `${CHAT_PANEL_SEL} input.chat-input`,
  `${CHAT_PANEL_SEL} textarea`,
  `${CHAT_PANEL_SEL} input[type="text"]`,
].join(", ");

/** 消息正文类名（PC + Mobile），缺失时退化为类名以 -txt 结尾/含 chat-txt 的节点。 */
const CHAT_TEXT_SEL = ".rn-pc-sc-txt, .chat-txt, [class*='chat-txt'], [class$='-txt']";

/** 读取聊天面板与输入框状态（面板内查找，避免误匹配私信等其它输入框）。 */
export async function readChatState(page) {
  return page.evaluate((cfg) => {
    const panelSel = cfg.panelSel;
    const inputSel = cfg.inputSel;
    const textSel = cfg.textSel;
    const visible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 2 || r.height <= 2) return false;
      const cs = getComputedStyle(el);
      return cs.visibility !== "hidden" && cs.display !== "none";
    };
    const panel = document.querySelector(panelSel);
    const all = panel ? [...panel.querySelectorAll(inputSel)] : [];
    const input = all.find(visible) || all[0] || null;
    const active = document.activeElement;
    const pickVia = (inp) => {
      if (!inp) return null;
      if (inp.getAttribute?.("aria-label") === "聊天输入") return "aria-label";
      const cls = String(inp.className || "");
      if (cls.includes("rn-pc-sc-input")) return "class:pc";
      if (cls.includes("chat-input")) return "class:mobile";
      if (inp.tagName === "TEXTAREA") return "struct:textarea";
      if (inp.tagName === "INPUT") return `struct:input[type=${inp.getAttribute("type") || "text"}]`;
      return "struct:other";
    };
    return {
      open: Boolean(panel),
      exists: Boolean(input),
      via: pickVia(input),
      inputDesc: input
        ? {
            tag: input.tagName,
            cls: String(input.className || "").slice(0, 60),
            type: input.getAttribute("type"),
            aria: input.getAttribute("aria-label"),
            placeholder: input.getAttribute("placeholder"),
            disabled: Boolean(input.disabled),
          }
        : null,
      // 诊断用：面板内所有候选输入框（类名漂移时靠它定位真身）
      candidates: all.slice(0, 6).map((el) => ({
        tag: el.tagName,
        cls: String(el.className || "").slice(0, 60),
        type: el.getAttribute("type"),
        aria: el.getAttribute("aria-label"),
        placeholder: el.getAttribute("placeholder"),
        visible: visible(el),
      })),
      disabled: input ? Boolean(input.disabled) : null,
      value: input ? String(input.value ?? "") : null,
      focused: Boolean(input && active === input),
      activeTag: active?.tagName ?? null,
      activeClass: active?.className ? String(active.className).slice(0, 60) : null,
      escMenu: Boolean(document.querySelector(".esc-menu")),
      sentText: panel
        ? [...panel.querySelectorAll(textSel)].map((e) => (e.textContent || "").trim()).filter(Boolean)
        : [],
    };
  }, { panelSel: CHAT_PANEL_SEL, inputSel: CHAT_INPUT_SEL, textSel: CHAT_TEXT_SEL });
}

/** 按 Enter 打开聊天并等待面板出现；firstOpen 标明是否为该页面首次打开（focusChat 只在首次调用）。 */
export async function openChat(page, { timeoutMs = 5_000 } = {}) {
  const existedBefore = await page.evaluate((sel) => {
    return Boolean(document.querySelector(sel));
  }, CHAT_PANEL_SEL);
  await page.keyboard.press("Enter");
  const t0 = Date.now();
  let state = await readChatState(page);
  while (!state.open && Date.now() - t0 < timeoutMs) {
    await sleep(150);
    state = await readChatState(page);
  }
  // 面板已开但解析不到输入框：把候选节点打出来，便于判断是类名漂移还是产品缺渲染
  if (state.open && !state.exists) {
    console.log(new Date().toISOString(), "[chat] panel-open-without-input", JSON.stringify(state.candidates));
  }
  return { ...state, firstOpen: !existedBefore };
}

/** 等待输入框获得焦点（focusChat 在面板首次渲染后调用，允许一个渲染帧的延迟）。 */
export async function waitChatFocused(page, { timeoutMs = 2_000 } = {}) {
  const t0 = Date.now();
  let state = await readChatState(page);
  while (!state.focused && state.open && Date.now() - t0 < timeoutMs) {
    await sleep(80);
    state = await readChatState(page);
  }
  return state;
}

/** 在聊天输入框里打字（若未聚焦则先点一下输入框；不会按 Enter 发送）。 */
export async function typeChat(page, text, { delay = 60 } = {}) {
  let state = await readChatState(page);
  if (state.exists && !state.focused) {
    const locator = page.locator(CHAT_INPUT_SEL).first();
    const clicked = await locator.click({ timeout: 2_000 }).then(() => true).catch(() => false);
    if (!clicked) {
      // 类名再漂移时兜底：直接对解析到的节点 focus（不改产品状态，只抢焦点）
      await page.evaluate((cfg) => {
        const panel = document.querySelector(cfg.panelSel);
        const el = panel ? [...panel.querySelectorAll(cfg.inputSel)][0] : null;
        if (el && typeof el.focus === "function") el.focus();
      }, { panelSel: CHAT_PANEL_SEL, inputSel: CHAT_INPUT_SEL }).catch(() => undefined);
    }
    state = await readChatState(page);
  }
  await page.keyboard.type(text, { delay });
  return readChatState(page);
}

/**
 * 关闭聊天面板：
 * - Escape 可能先 blur 输入再关面板，因此最多按两次；
 * - 关闭后若误开 `.esc-menu`（ESC 语义陷阱），再按一次 ESC 收回，避免污染后续用例。
 */
export async function closeChat(page, { timeoutMs = 3_000 } = {}) {
  for (let i = 0; i < 2; i += 1) {
    let state = await readChatState(page);
    if (!state.open) break;
    await page.keyboard.press("Escape").catch(() => {});
    const t0 = Date.now();
    state = await readChatState(page);
    while (state.open && Date.now() - t0 < timeoutMs) {
      await sleep(120);
      state = await readChatState(page);
    }
    if (!state.open) break;
  }
  for (let i = 0; i < 2; i += 1) {
    const state = await readChatState(page);
    if (!state.escMenu) return state;
    await page.keyboard.press("Escape").catch(() => {});
    await sleep(250);
  }
  return readChatState(page);
}
