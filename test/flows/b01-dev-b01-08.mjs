/**
 * b01-dev-b01-08：ROW-174（RN-1127-0335 / RN-1127-0336）键位表与聊天焦点原子能力。
 *
 * 产品锚点（只读产品源码 D:/codes/redname）：
 *   - 键位覆盖：`localStorage["robrun.keymap.v1"]`（ui-shared/keymap.ts:8,206-260,278-310）。
 *   - 键位表：`[data-panel="settings"] [data-rn-component="keybind-table"]`；键帽按钮
 *     `button.rn-pc-keybind-key[data-action-id][data-capturing][data-unbound]`；
 *     单项重置 `[data-reset-id]`；全部恢复默认 `.rn-pc-keybind-reset-all`
 *     （ui-components/web/forms/keybind-table/index.ts:113-175,248-275）。
 *   - 冲突确认：`[data-rn-component="duty-confirm-dialog"] [data-role="confirm|cancel"]`
 *     （ui-shared/controlBindings.ts:7-34；ui/panels/confirmDialog.ts:94）。
 *   - 保留键提示：`g.toast("该按键为系统保留键，不可修改","warn")`，DOM 在
 *     `[data-rn-component="subtitles-bar"] .rn-pc-subtitles-bar-line`（ui/subtitles.ts）。
 *   - 聊天：复用 flows/chat.mjs（面板 `[data-panel="chat"]`、aria-label="聊天输入"）。
 */
import { act } from "./guard.mjs";
import { pollUntil } from "./poll.mjs";

export const KEYMAP_STORE_KEY = "robrun.keymap.v1";
export const CHAT_TYPED_TEXT = "ecvtmu";

/** 默认键位快照（源码 core/data/controls.ts:57-116；keymap.ts keyCap 映射）。 */
export const KEYBIND_DEFAULTS = Object.freeze({
  crouch: Object.freeze({ code: "KeyC", cap: "C" }),
  melee: Object.freeze({ code: "KeyV", cap: "V" }),
  interact: Object.freeze({ code: "KeyE", cap: "E" }),
  reload: Object.freeze({ code: "KeyR", cap: "R" }),
  maskUp: Object.freeze({ code: "KeyT", cap: "T" }),
  "menu.mail": Object.freeze({ code: "KeyO", cap: "O" }),
  "menu.gang": Object.freeze({ code: "KeyL", cap: "L" }),
  "menu.map": Object.freeze({ code: "KeyM", cap: "M" }),
  "menu.settings": Object.freeze({ code: "KeyU", cap: "U" }),
  "menu.chat": Object.freeze({ code: "Enter", cap: "⏎" }),
});

/** RESERVED_CODES（controls.ts:128-134）中本次要实测的保留键；Esc 在产品里为「取消捕获」。 */
export const RESERVED_KEY_ATTEMPTS = Object.freeze([
  Object.freeze({ key: "ArrowUp", code: "ArrowUp", expectToast: true }),
  Object.freeze({ key: "ArrowDown", code: "ArrowDown", expectToast: true }),
  Object.freeze({ key: "ArrowLeft", code: "ArrowLeft", expectToast: true }),
  Object.freeze({ key: "ArrowRight", code: "ArrowRight", expectToast: true }),
  Object.freeze({ key: "F6", code: "F6", expectToast: true }),
  Object.freeze({ key: "F8", code: "F8", expectToast: true }),
  Object.freeze({ key: "F9", code: "F9", expectToast: true }),
  Object.freeze({ key: "F10", code: "F10", expectToast: true }),
  Object.freeze({ key: "Backslash", code: "Backslash", expectToast: true }),
  Object.freeze({ key: "Escape", code: "Escape", expectToast: false, cancelsCapture: true }),
]);

export const CONFLICT_PAIR = Object.freeze({ actionId: "crouch", key: "KeyV", conflictActionId: "melee" });

/** 0366 映射核对用动作：动作 id → 期望键帽（无覆盖时）。 */
export const MAPPING_ACTIONS = Object.freeze(["crouch", "menu.mail", "menu.gang", "menu.map", "menu.settings", "menu.chat"]);

const SETTINGS_PANEL = '#ui .panel[data-panel="settings"]';

export async function panelVisible(page, panelId) {
  return page.evaluate((id) => {
    const el = document.querySelector('#ui .panel[data-panel="' + id + '"]');
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 2 && r.height > 2;
  }, panelId).catch(() => false);
}

/** 读取默认 toast/subtitles 文本（warn 2.6s 后消失，调用方需及时轮询）。 */
export async function readToastTexts(page) {
  return page.evaluate(() => {
    const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const out = [];
    const root = document.querySelector('[data-rn-component="subtitles-bar"]');
    if (root) {
      for (const el of root.querySelectorAll(".rn-pc-subtitles-bar-line")) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          const t = tx(el);
          if (t) out.push(t);
        }
      }
    }
    const legacy = document.querySelector(".hud-toasts");
    if (legacy) {
      for (const el of legacy.children) {
        const t = tx(el);
        if (t) out.push(t);
      }
    }
    return out;
  }).catch(() => []);
}

/** 快照设置面板键位表 + localStorage 覆盖 + 冲突弹窗 + toast。 */
export async function readKeybindTable(page) {
  return page.evaluate((storeKey) => {
    const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const visible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) return false;
      const cs = getComputedStyle(el);
      return cs.display !== "none" && cs.visibility !== "hidden";
    };
    let overridesRaw = null;
    let overrides = {};
    try {
      overridesRaw = localStorage.getItem(storeKey);
      overrides = JSON.parse(overridesRaw || "{}") || {};
    } catch {
      overrides = {};
    }
    const panel = document.querySelector('#ui .panel[data-panel="settings"]');
    const table = panel ? panel.querySelector('[data-rn-component="keybind-table"]') : null;
    const rows = {};
    const allIds = [];
    if (table) {
      for (const btn of table.querySelectorAll("button[data-action-id]")) {
        const id = btn.dataset.actionId || "";
        if (!id) continue;
        allIds.push(id);
        const reset = table.querySelector('button[data-reset-id="' + id.replace(/"/g, '\\"') + '"]');
        rows[id] = {
          text: tx(btn),
          capturing: btn.dataset.capturing === "true",
          unbound: btn.dataset.unbound === "true",
          disabled: Boolean(btn.disabled),
          visible: visible(btn),
          resetVisible: visible(reset),
        };
      }
    }
    const dialogEl = document.querySelector('[data-rn-component="duty-confirm-dialog"]');
    let dialog = null;
    if (visible(dialogEl)) {
      // 产品 confirmDialog（controlBindings.ts:94 调用）只渲染 [data-role="confirm"] 按钮，
      // 取消是 hotkeys 里的 ESC 提示条（confirmDialog.ts:95-99；duty-confirm-dialog/index.ts:314-324），
      // 没有 [data-role="cancel"] 按钮；hasCancel 同时认 hotkeys 文本，取消动作由调用方按 ESC 触发。
      const hotkeysEl = dialogEl.querySelector(".rn-pc-dc-hotkeys");
      const hotkeysText = visible(hotkeysEl) ? tx(hotkeysEl) : "";
      dialog = {
        text: tx(dialogEl).slice(0, 300),
        hasConfirm: Boolean(dialogEl.querySelector('[data-role="confirm"]')),
        hasCancel: Boolean(dialogEl.querySelector('[data-role="cancel"]')) || /ESC|取消|cancel/i.test(hotkeysText),
        hasCancelButton: Boolean(dialogEl.querySelector('[data-role="cancel"]')),
        hotkeysText,
      };
    }
    const toasts = [];
    const subRoot = document.querySelector('[data-rn-component="subtitles-bar"]');
    if (subRoot) {
      for (const el of subRoot.querySelectorAll(".rn-pc-subtitles-bar-line")) {
        if (visible(el)) {
          const t = tx(el);
          if (t) toasts.push(t);
        }
      }
    }
    const commaOverrides = Object.keys(overrides).filter((k) => overrides[k] === "Comma");
    return {
      settingsOpen: visible(panel),
      tableVisible: visible(table),
      rowCount: allIds.length,
      allIds,
      rows,
      overrides,
      overridesRaw,
      aimModeRowExists: allIds.includes("aimMode"),
      aimModeOverride: Object.prototype.hasOwnProperty.call(overrides, "aimMode") ? overrides.aimMode : null,
      commaOverrides,
      dialog,
      toasts,
    };
  }, KEYMAP_STORE_KEY).catch(() => null);
}

/** 按 U 打开设置并等待键位表（默认控制设置页）。 */
export async function openSettingsKeybind(page, { testInfo, reason = "ROW-174" } = {}) {
  if (await panelVisible(page, "settings")) {
    const snap = await readKeybindTable(page);
    if (snap?.tableVisible && snap.rowCount > 0) return { ok: true, via: "already", snapshot: snap };
  }
  await act(page, async () => { await page.keyboard.press("u"); }, {
    testInfo, reason: `${reason}:open-settings`, aliveProbe: false, allowPromptMenu: true,
  });
  const opened = await pollUntil(
    () => readKeybindTable(page),
    (s) => Boolean(s && s.settingsOpen && s.tableVisible && s.rowCount > 0),
    { timeoutMs: 7_000, pollMs: 200, label: `${reason}:settings-keybind` },
  );
  if (opened.ok) return { ok: true, via: "key:u", snapshot: opened.value };
  await page.evaluate(() => {
    try { window.__panels?.open?.("settings"); } catch { /* ignore */ }
  }).catch(() => undefined);
  const fallback = await pollUntil(
    () => readKeybindTable(page),
    (s) => Boolean(s && s.settingsOpen && s.tableVisible && s.rowCount > 0),
    { timeoutMs: 4_000, pollMs: 200, label: `${reason}:settings-keybind-fallback` },
  );
  if (fallback.ok) return { ok: true, via: "panels-api", snapshot: fallback.value };
  return { ok: false, via: "failed", snapshot: fallback.last ?? opened.last ?? null };
}

/** 关闭面板：优先 Escape，最多 3 次；失败用产品面板 API 兜底；顺带收回误开的 esc-menu。 */
export async function closePanelById(page, panelId, { timeoutMs = 2_500 } = {}) {
  for (let i = 0; i < 3; i += 1) {
    if (!(await panelVisible(page, panelId))) return true;
    await page.keyboard.press("Escape").catch(() => undefined);
    const gone = await pollUntil(() => panelVisible(page, panelId), (v) => v === false, {
      timeoutMs: 900, pollMs: 150, label: `close:${panelId}:${i}`, log: false,
    });
    if (gone.ok) return true;
  }
  await page.evaluate((id) => {
    try { window.__panels?.close?.(id); } catch { /* ignore */ }
  }, panelId).catch(() => undefined);
  const closed = await pollUntil(() => panelVisible(page, panelId), (v) => v === false, {
    timeoutMs, pollMs: 150, label: `close:${panelId}:api`, log: false,
  });
  return closed.ok;
}

/** 局内系统菜单（产品 panel id=escMenu，DOM 为 #ui .panel[data-panel="escMenu"] / .rn-pc-esc-menu-view；.esc-menu 仅旧版兜底）。 */
export async function readEscMenuOpen(page) {
  return page.evaluate(() => {
    const visible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 2 || r.height <= 2) return false;
      const cs = getComputedStyle(el);
      return cs.display !== "none" && cs.visibility !== "hidden";
    };
    const panel = document.querySelector('#ui .panel[data-panel="escMenu"]');
    const view = document.querySelector('.rn-pc-esc-menu-view');
    const legacy = document.querySelector(".esc-menu");
    return visible(panel) || visible(view) || visible(legacy);
  }).catch(() => false);
}

/** 关闭误开的本局系统菜单（escMenu 面板），返回收尾后是否仍可见（false=已关闭）。 */
export async function closeEscMenu(page) {
  for (let i = 0; i < 3; i += 1) {
    if (!(await readEscMenuOpen(page))) return false;
    await page.keyboard.press("Escape").catch(() => undefined);
    const gone = await pollUntil(() => readEscMenuOpen(page), (open) => open === false, {
      timeoutMs: 1_200, pollMs: 150, label: `close:escMenu:${i}`, log: false,
    });
    if (gone.ok) return false;
  }
  await page.evaluate(() => {
    try { window.__panels?.close?.("escMenu"); } catch { /* ignore */ }
  }).catch(() => undefined);
  await pollUntil(() => readEscMenuOpen(page), (open) => open === false, {
    timeoutMs: 1_500, pollMs: 150, label: "close:escMenu:api", log: false,
  });
  return readEscMenuOpen(page);
}

/**
 * 尝试把某个动作改键为 keyName：点击键帽（进入 capturing）→ 按键 → 等捕获结束/冲突弹窗。
 * 返回 { captured, after, dialog, addedToasts, cancelled }。
 */
export async function attemptRebindKey(page, actionId, keyName, { toastWaitMs = 1_400 } = {}) {
  const before = await readKeybindTable(page);
  const beforeToasts = before?.toasts ?? [];
  const btn = page.locator(`${SETTINGS_PANEL} button[data-action-id="${actionId}"]`).first();
  await btn.click({ timeout: 4_000 });
  const capturing = await pollUntil(
    () => page.evaluate((id) => {
      const panel = document.querySelector('#ui .panel[data-panel="settings"]');
      const el = panel ? panel.querySelector('button[data-action-id="' + id + '"]') : null;
      return Boolean(el && el.dataset.capturing === "true");
    }, actionId),
    Boolean,
    { timeoutMs: 3_000, pollMs: 100, label: `rebind:${actionId}:capturing`, log: false },
  );
  let addedToasts = [];
  if (capturing.ok) {
    await page.keyboard.press(keyName).catch(() => undefined);
    let settled;
    let toastPoll;
    if (keyName === "Escape") {
      // Esc 在捕获态是「取消捕获」（keybind-table/index.ts:259-262），不会触发 onRebind/toast，省去 toast 等待。
      settled = await pollUntil(
        () => readKeybindTable(page),
        (s) => Boolean(s && s.rows && s.rows[actionId] && s.rows[actionId].capturing === false),
        { timeoutMs: 3_000, pollMs: 120, label: `rebind:${actionId}:settle`, log: false },
      );
      toastPoll = { ok: false, value: await readToastTexts(page) };
    } else {
      settled = await pollUntil(
        () => readKeybindTable(page),
        (s) => Boolean(s && s.rows && s.rows[actionId] && s.rows[actionId].capturing === false),
        { timeoutMs: 3_000, pollMs: 120, label: `rebind:${actionId}:settle`, log: false },
      );
      toastPoll = await pollUntil(
        () => readToastTexts(page),
        (list) => Array.isArray(list) && list.some((t) => !beforeToasts.includes(t)),
        { timeoutMs: toastWaitMs, pollMs: 100, label: `rebind:${actionId}:toast`, log: false },
      );
    }
    if (toastPoll.ok) addedToasts = toastPoll.value.filter((t) => !beforeToasts.includes(t));
    const toastsNow = Array.isArray(toastPoll.value) ? toastPoll.value : await readToastTexts(page);
    const after = settled.value ?? await readKeybindTable(page);
    return {
      captured: capturing.ok,
      cancelled: keyName === "Escape",
      after,
      dialog: after?.dialog ?? null,
      addedToasts,
      toastsNow,
    };
  }
  return { captured: false, cancelled: false, after: await readKeybindTable(page), dialog: null, addedToasts: [], toastsNow: [] };
}

/**
 * 关闭冲突确认弹窗（role: confirm | cancel），等弹窗消失。
 * - confirm：点击产品 [data-role="confirm"] 按钮（confirmDialog.ts:94）。
 * - cancel：产品只渲染取消热键（ESC，confirmDialog.ts:95-99），无 [data-role="cancel"] 按钮；
 *   先尝试真实取消按钮（兼容旧版/移动端），不存在则按 ESC（panels.close 关闭顶层 overlay 面板）。
 */
export async function clickConfirmDialogAction(page, role) {
  const sel = `[data-rn-component="duty-confirm-dialog"] [data-role="${role}"]`;
  const loc = page.locator(sel).first();
  let via = "button";
  if (await loc.count().catch(() => 0)) {
    await loc.click({ timeout: 3_500 }).catch(() => undefined);
  } else if (role === "cancel") {
    via = "hotkey:Escape";
    await page.keyboard.press("Escape").catch(() => undefined);
  } else {
    return { ok: false, reason: "button-not-found", role, via: null };
  }
  const gone = await pollUntil(
    () => page.evaluate(() => {
      const el = document.querySelector('[data-rn-component="duty-confirm-dialog"]');
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 2 || r.height <= 2) return false;
      const cs = getComputedStyle(el);
      return cs.display !== "none" && cs.visibility !== "hidden";
    }),
    (v) => v === false,
    { timeoutMs: 3_500, pollMs: 150, label: `dialog:${role}`, log: false },
  );
  return { ok: gone.ok, role, via };
}

/** 点击「全部恢复默认键位」。 */
export async function clickResetAll(page) {
  const loc = page.locator(`${SETTINGS_PANEL} [data-rn-component="keybind-table"] button.rn-pc-keybind-reset-all`).first();
  if (!(await loc.count().catch(() => 0))) return { ok: false, reason: "reset-all-not-found" };
  await loc.click({ timeout: 4_000 }).catch(() => undefined);
  const settled = await pollUntil(
    () => readKeybindTable(page),
    (s) => Boolean(s && s.overrides && Object.keys(s.overrides).length === 0),
    { timeoutMs: 4_000, pollMs: 150, label: "keybind:reset-all", log: false },
  );
  return { ok: settled.ok, snapshot: settled.value ?? await readKeybindTable(page) };
}

/** 计算设置页键位表与运行时覆盖应得的键帽差异（按 KEYBIND_DEFAULTS 推导）。 */
export function expectedCapOf(actionId, overrides) {
  const def = KEYBIND_DEFAULTS[actionId];
  const code = overrides && Object.prototype.hasOwnProperty.call(overrides, actionId)
    ? overrides[actionId]
    : (def ? def.code : null);
  if (code === null || code === undefined) return null;
  if (!code) return "未绑定";
  if (code === "KeyC") return "C";
  if (code === "KeyV") return "V";
  if (code === "KeyE") return "E";
  if (code === "KeyR") return "R";
  if (code === "KeyT") return "T";
  if (code === "KeyO") return "O";
  if (code === "KeyL") return "L";
  if (code === "KeyM") return "M";
  if (code === "KeyU") return "U";
  if (code === "Enter") return "⏎";
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  return code;
}

const CODE_TO_KEY = Object.freeze({
  KeyC: "KeyC", KeyV: "KeyV", KeyE: "KeyE", KeyR: "KeyR", KeyT: "KeyT", KeyO: "KeyO", KeyL: "KeyL",
  KeyM: "KeyM", KeyU: "KeyU", KeyF: "KeyF", KeyB: "KeyB", KeyG: "KeyG", KeyH: "KeyH", KeyI: "KeyI",
  KeyJ: "KeyJ", KeyK: "KeyK", KeyN: "KeyN", KeyP: "KeyP", KeyQ: "KeyQ", KeyW: "KeyW", KeyX: "KeyX",
  KeyZ: "KeyZ", KeyA: "KeyA", KeyD: "KeyD", KeyS: "KeyS",
  Enter: "Enter", Tab: "Tab", Space: "Space", Backquote: "Backquote", Backslash: "Backslash",
  BracketLeft: "BracketLeft", BracketRight: "BracketRight", Comma: "Comma", Period: "Period",
  Slash: "Slash", Semicolon: "Semicolon", Quote: "Quote", Minus: "Minus", Equal: "Equal",
  ShiftLeft: "ShiftLeft", ControlLeft: "ControlLeft", AltLeft: "AltLeft",
  F1: "F1", F2: "F2", F3: "F3", F4: "F4", F5: "F5", F6: "F6", F7: "F7", F8: "F8", F9: "F9", F10: "F10", F11: "F11", F12: "F12",
  ArrowUp: "ArrowUp", ArrowDown: "ArrowDown", ArrowLeft: "ArrowLeft", ArrowRight: "ArrowRight",
});

function sameOverrides(a, b) {
  const ka = Object.keys(a || {}).sort();
  const kb = Object.keys(b || {}).sort();
  if (ka.length !== kb.length) return false;
  for (let i = 0; i < ka.length; i += 1) {
    if (ka[i] !== kb[i]) return false;
    if (a[ka[i]] !== b[kb[i]]) return false;
  }
  return true;
}

/**
 * 把键位覆盖恢复为进入时基线：空基线 → 全部恢复默认；非空基线 → 重置后按基线逐项用产品键帽捕获重绑。
 * 返回 { ok, method, current, baseline, limitations }。
 */
export async function restoreKeymapBaseline(page, originalOverridesRaw, { testInfo, reason = "ROW-174" } = {}) {
  let baseline = {};
  try { baseline = JSON.parse(originalOverridesRaw || "{}") || {}; } catch { baseline = {}; }
  const read = async () => {
    const snap = await readKeybindTable(page);
    return snap?.overrides ?? null;
  };
  let cur = await read();
  if (cur && sameOverrides(cur, baseline)) return { ok: true, method: "already", current: cur, baseline, limitations: [] };
  const opened = await openSettingsKeybind(page, { testInfo, reason: `${reason}:restore` });
  if (!opened.ok) return { ok: false, method: "settings-not-open", current: cur, baseline, limitations: ["settings-open-failed"] };
  const reset = await clickResetAll(page);
  const limitations = [];
  if (!reset.ok) limitations.push("reset-all-failed");
  for (const id of Object.keys(baseline)) {
    const code = baseline[id];
    if (code === "") continue;
    const key = CODE_TO_KEY[code] || (/^Digit\d$/.test(code) ? code : (/^Key[A-Z]$/.test(code) ? code : null));
    if (!key) { limitations.push(`unsupported-code:${id}=${code}`); continue; }
    const r = await attemptRebindKey(page, id, key);
    if (r.dialog?.hasConfirm) {
      await clickConfirmDialogAction(page, "confirm");
    }
  }
  cur = await read();
  const ok = Boolean(cur) && sameOverrides(cur, baseline);
  return { ok, method: ok ? "reset+rebind" : "partial", current: cur, baseline, limitations };
}

/** 读取聊天焦点用例需要的游戏状态（不改状态）。 */
export async function readFocusGameState(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game;
    const l = g?.loc;
    const ch = l?.player;
    if (!g || !l || !ch) return null;
    const panelIds = [];
    for (const el of document.querySelectorAll("#ui .panel[data-panel]")) {
      const r = el.getBoundingClientRect();
      if (r.width <= 2 || r.height <= 2) continue;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      panelIds.push(el.dataset.panel || "");
    }
    const active = document.activeElement;
    return {
      identity: g.p?.identity ?? null,
      masked: Boolean(ch.masked),
      crouched: Boolean(ch.crouched),
      actionKind: ch.action?.kind ?? null,
      x: Number(ch.x),
      z: Number(ch.z),
      yaw: Number(ch.yaw),
      lastShotT: Number(ch.lastShotT ?? 0),
      panelIds,
      activeTag: active ? active.tagName : null,
      activeAria: active ? (active.getAttribute ? active.getAttribute("aria-label") : null) : null,
    };
  }).catch(() => null);
}
