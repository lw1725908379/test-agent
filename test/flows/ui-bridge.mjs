/**
 * ui-bridge：UI 适配层（产品状态/动作优先，可访问性角色+文本兜底，class 只做最后兼容）。
 *
 * 背景：产品换 class/id 不应让用例失效。稳定契约是：
 *   - 交互菜单：`loc.menuOf()` + `ctl.interact`（无 DOM）
 *   - 对话：`openPanel` 的 TalkData + `role="dialog"` / `role="option"` + 答案文本
 *   - 按键：界面 `kbd` 提示或 `robrun.keymap.v1` 覆盖，不写死 "e"
 */
import { readDialogue } from "./dialogue.mjs";

/** 读交互菜单（产品数据）。 */
export async function readInteraction(page, targetId) {
  return page.evaluate((id) => {
    const g = window.__game;
    const l = g?.loc;
    const p = l?.player;
    const it = l?.getInter?.(id) ?? null;
    const menu = it && l?.menuOf ? l.menuOf(p, it) : null;
    return menu ? { title: menu.title, options: (menu.options ?? []).map((o) => ({ id: o.id, text: o.text, blocked: o.blocked ?? null })) } : null;
  }, targetId).catch(() => null);
}

/** 执行交互（产品动作，不需要按 E）。 */
/** 执行产品交互菜单（带服务端 ack，便于日志定位 blocked/错误原因）。 */
export async function actMenu(page, menu, option, { timeoutMs = 5_000 } = {}) {
  return page.evaluate(({ menu, option, timeoutMs }) => new Promise((resolve) => {
    const g = window.__game;
    const t0 = Date.now();
    let done = false;
    const finish = (payload) => {
      if (done) return;
      done = true;
      resolve({ ...payload, ms: Date.now() - t0 });
    };
    try {
      const ret = g.act("ctl.interact", { menu, option }, (ack) => finish({ ok: ack == null, ret, ack: ack ?? null }));
      setTimeout(() => finish({ ok: false, ret, ack: "ack-timeout" }), timeoutMs);
    } catch (err) {
      finish({ ok: false, reason: String(err?.message ?? err) });
    }
  }), { menu, option, timeoutMs }).catch((err) => ({ ok: false, reason: String(err?.message ?? err) }));
}

export async function actInteraction(page, targetId, option) {
  return actMenu(page, `inter:${targetId}`, option);
}

/** 对话容器：产品 data-panel 为主，role/aria 兜底；不用 class。 */
async function dialogRoot(page) {
  const loc = page.locator('#ui .panel[data-panel="dialogue"], [role="dialog"][aria-label="dialogue"]');
  const count = await loc.count().catch(() => 0);
  for (let i = count - 1; i >= 0; i -= 1) {
    const el = loc.nth(i);
    if (await el.isVisible().catch(() => false)) return el;
  }
  return loc.last();
}

/** 读当前对话：产品数据（TalkData/节点）+ 可访问性文本/选项。 */
export async function readDialogueUi(page) {
  const product = await readDialogue(page);
  const a11y = await page.evaluate(() => {
    const roots = [...document.querySelectorAll('[role="dialog"][aria-label="dialogue"], #ui .panel[data-panel="dialogue"]')];
    const root = roots.find((el) => el.getClientRects().length) ?? roots[0];
    if (!root) return { open: false, name: "", line: "", answers: [] };
    const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    return {
      open: true,
      name: tx(root.querySelector('[class*="name"], [class*="speaker"]')).replace(/[：:]\s*$/, ""),
      line: tx(root.querySelector('[class*="phrase"], [class*="line"]')),
      answers: [...root.querySelectorAll('[role="option"]')].map((el) => ({ text: tx(el), selected: el.getAttribute("aria-selected") === "true" })),
    };
  }).catch(() => ({ open: false, name: "", line: "", answers: [] }));
  return { product, a11y };
}

/** 读界面上的按键提示（kbd），或 localStorage 键位覆盖；返回 Playwright 可用的 key。 */
export async function readActionKey(page, action = "interact") {
  const hints = await page.evaluate(() => {
    const root = document.querySelector('[role="dialog"][aria-label="dialogue"], #ui .panel[data-panel="dialogue"]') || document;
    return [...root.querySelectorAll("kbd")].map((el) => ({
      text: (el.innerText || el.textContent || "").trim(),
      label: (el.parentElement?.innerText || "").replace(/\s+/g, " ").trim(),
    })).filter((h) => h.text || h.label);
  }).catch(() => []);
  const norm = (t) => String(t || "").toUpperCase().replace(/\s+/g, "");
  const map = (t) => {
    if (t === "E") return "e";
    if (t === "SPACE" || t === "空格" || t === "␣") return " ";
    if (t === "ESC" || t === "ESCAPE") return "Escape";
    if (t === "⏎" || t === "ENTER" || t === "RETURN") return "Enter";
    return null;
  };
  const hit = hints.find((h) => {
    const text = norm(h.text);
    const label = norm(h.label);
    if (action === "continue") return text === "SPACE" || text === "⏎" || text === "ENTER" || label.includes("继续");
    if (action === "escape") return text === "ESC" || text === "ESCAPE" || label.includes("离开");
    return text === "E" || label.includes("交谈") || label.includes("交互");
  });
  if (hit) {
    const key = map(norm(hit.text));
    if (key) return key;
  }
  const km = await page.evaluate(() => {
    try { return JSON.parse(window.localStorage?.getItem("robrun.keymap.v1") || "{}"); } catch { return {}; }
  }).catch(() => ({}));
  const code = km?.[action] ?? (action === "interact" ? km?.interact : null);
  if (typeof code === "string") {
    const m = code.match(/^Key([A-Z])$/);
    if (m) return m[1].toLowerCase();
    if (code === "Space") return " ";
  }
  return null;
}

/** 按语义动作按键（interact/continue/escape），不写死 e。 */
export async function pressAction(page, action = "interact") {
  const key = await readActionKey(page, action);
  if (!key) return { ok: false, reason: `no-key-hint:${action}` };
  await page.keyboard.press(key);
  return { ok: true, key };
}

/**
 * 推进对话：优先点产品答案文本（role=option/button），无答案时按 hint 继续。
 * @param {{answerText?: string}} [opts]
 */
export async function advanceDialogue(page, { answerText = null, answerTimeoutMs = 8_000 } = {}) {
  let ui = await readDialogueUi(page);
  if (!ui.a11y.open) return { ok: false, reason: "dialog-closed" };
  // 实时轮询：答案一出现就继续；answerTimeoutMs 只是安全上限，不是固定等待
  const deadline = Date.now() + answerTimeoutMs;
  while (Date.now() < deadline && ui.a11y.open && !ui.a11y.answers.length) {
    await page.waitForTimeout(100);
    ui = await readDialogueUi(page);
  }
  const state = await readDialogue(page);
  const rawPick = answerText
    ?? (state.dom?.answers?.find((a) => a.selected)?.text
      ?? state.dom?.answers?.[0]?.text
      ?? ui.a11y.answers.find((a) => a.selected)?.text
      ?? ui.a11y.answers[0]?.text
      ?? null);
  // 可访问性文本会带键帽前缀（"E 答案"）；产品/DOM 文本不带，统一去掉
  const pick = rawPick ? String(rawPick).replace(/^\s*[A-Z0-9⏎]+\s+/, "").trim() : null;
  const needle = pick ? pick.slice(0, Math.min(16, pick.length)) : null;
  const dialog = await dialogRoot(page);
  if (pick) {
    const option = dialog.getByRole("option").filter({ hasText: needle }).first();
    if ((await option.count().catch(() => 0)) > 0 && (await option.isVisible().catch(() => false))) {
      const before = ui.a11y.line;
      await option.click({ timeout: 5_000 }).catch(() => null);
      await page.waitForTimeout(500);
      const after = await readDialogueUi(page);
      if (after.a11y.line !== before || !after.a11y.open) return { ok: true, via: "a11y-click", text: pick };
      // 有些 UI 点击只是选中，需要交互键确认
      const pressed = await pressAction(page, "interact");
      return pressed.ok ? { ok: true, via: "a11y-click+key", text: pick, key: pressed.key } : { ok: false, reason: "click-no-advance" };
    }
    const button = dialog.getByRole("button").filter({ hasText: needle }).first();
    if ((await button.count().catch(() => 0)) > 0 && (await button.isVisible().catch(() => false))) {
      await button.click({ timeout: 5_000 }).catch(() => null);
      await page.waitForTimeout(500);
      return { ok: true, via: "a11y-button", text: pick };
    }
  }
  const pressed = await pressAction(page, "continue");
  return pressed.ok ? { ok: true, via: "key-hint", key: pressed.key } : { ok: false, reason: "no-answer-no-key" };
}

/** 关闭最上层面板：优先 ESC 提示，其次语义“关闭/返回/离开”按钮。 */
export async function closeTopPanel(page) {
  const key = await readActionKey(page, "escape");
  if (key) {
    await page.keyboard.press(key);
    return { ok: true, via: "key", key };
  }
  const btn = page.getByRole("button", { name: /关闭|返回|离开/ }).first();
  if ((await btn.count().catch(() => 0)) > 0 && (await btn.isVisible().catch(() => false))) {
    await btn.click({ timeout: 5_000 }).catch(() => null);
    return { ok: true, via: "button" };
  }
  return { ok: false, reason: "no-close" };
}
