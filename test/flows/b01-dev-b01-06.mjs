/**
 * b01-dev-b01-06：ROW-172 设置改键只读能力 flow（DEV-B01-06 独占）。
 *
 * 契约（产品源码 D:\codes\redname）：
 * - 设置面板 `#ui .panel[data-panel="settings"]`（registerPanel settings，ui/panels/settings.ts:62）；
 *   控制设置页签 `[role="tab"][data-tab="controls"]`（tab-bar/index.ts:50-79）；默认页签 controls（settingsView.ts:426）。
 * - 键位表 `[data-rn-component="keybind-table"]`：行按钮 `button.rn-pc-keybind-key[data-action-id]`
 *   （`data-capturing`/`data-unbound`/键帽文本，keybind-table/index.ts:139-168）；全部恢复默认 `.rn-pc-keybind-reset-all`。
 * - 捕获：window keydown capture；Escape → stopCapture（取消，不绑定、无 toast）；其它键 → onRebind → editKeyBinding
 *   （controlBindings.ts:7-33：冲突→confirmDialog；reserved→toast「该按键为系统保留键，不可修改」）。
 * - 存储：localStorage['robrun.keymap.v1']（keymap.ts:8,215-222，仅存与默认不同的覆盖；""=用户清空）。
 * - HUD 短字幕：window.__loop.hud.feed.subtitles.lines（ui/subtitles.ts:30-90；DOM `[data-rn-component="subtitles-bar"] .rn-pc-subtitles-bar-line`）。
 * - 蹲姿：loc.player.crouched（服务端同步副本；按 C/V 触发行走控制 crouch 切换）。
 *
 * 注意：面板打开后的 UI 操作不经 guard.act（clearOcclusion 会关闭设置面板）；U 键打开设置与回游戏后的 C/V 按键经 guard.act/guardPrecheck。
 */
import { pollUntil } from "./poll.mjs";
import { act, guardPrecheck } from "./guard.mjs";

export const KEYMAP_STORE_KEY = "robrun.keymap.v1";
export const KEYBIND_CONFIRM_SEL = '#ui .panel[data-panel="confirmDialog"] [data-role="confirm"]';

/** 键位 code → Playwright key（仅用于收尾恢复基线覆盖；不支持的键记入 skipped）。 */
export function keyOfCode(code) {
  const c = String(code ?? "");
  if (/^Key[A-Z]$/.test(c)) return c.slice(3).toLowerCase();
  if (/^Digit[0-9]$/.test(c)) return c.slice(5);
  if (c === "Space") return "Space";
  if (c === "ShiftLeft") return "Shift";
  if (c === "ControlLeft") return "Control";
  if (c === "AltLeft") return "Alt";
  if (c === "Backquote") return "`";
  if (c === "Minus") return "-";
  if (c === "Equal") return "=";
  if (c === "BracketLeft") return "[";
  if (c === "BracketRight") return "]";
  if (c === "Backslash") return "\\";
  if (c === "Semicolon") return ";";
  if (c === "Quote") return "'";
  if (c === "Comma") return ",";
  if (c === "Period") return ".";
  if (c === "Slash") return "/";
  if (c === "Enter") return "Enter";
  if (c === "Tab") return "Tab";
  return null;
}

export function readKeymapState(page) {
  return page.evaluate((cfg) => {
    const key = cfg.key;
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const visible = (el) => {
      if (!el) return false;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return false;
      const r = el.getBoundingClientRect();
      return r.width > 0.5 && r.height > 0.5;
    };
    const g = window.__game?.link?.g ?? window.__game;
    const loc = g?.loc ?? null;
    const settingsPanel = [...document.querySelectorAll('#ui .panel[data-panel="settings"]')].find(visible) ?? null;
    const keyBtns = settingsPanel ? [...settingsPanel.querySelectorAll("button.rn-pc-keybind-key[data-action-id]")] : [];
    const rows = keyBtns.map((btn) => ({
      id: btn.dataset.actionId || "",
      keyCap: tx(btn),
      capturing: btn.dataset.capturing === "true",
      unbound: btn.dataset.unbound === "true",
      disabled: Boolean(btn.disabled),
    }));
    const hintEl = settingsPanel ? settingsPanel.querySelector(".rn-pc-keybind-hint") : null;
    const resetBtn = settingsPanel ? settingsPanel.querySelector(".rn-pc-keybind-reset-all") : null;
    let raw = null;
    try { raw = localStorage.getItem(key); } catch { raw = null; }
    let overrides = {};
    try {
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) overrides = parsed;
    } catch { overrides = {}; }
    const panelIds = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(visible).map((e) => e.dataset.panel);
    const confirmEl = document.querySelector('#ui .panel[data-panel="confirmDialog"]');
    const confirmVisible = visible(confirmEl);
    let confirmText = "";
    let confirmTitle = "";
    let confirmLines = [];
    let confirmButtons = [];
    if (confirmVisible) {
      const dialog = confirmEl.querySelector(".rn-pc-duty-confirm-dialog") ?? confirmEl;
      confirmText = tx(confirmEl).slice(0, 400);
      confirmTitle = tx(dialog.querySelector(".rn-pc-dc-title"));
      confirmLines = [...dialog.querySelectorAll(".rn-pc-dc-line")].map(tx).filter(Boolean).slice(0, 6);
      confirmButtons = [...dialog.querySelectorAll("button")].map((b) => ({
        role: b.dataset.role || null,
        actionId: b.dataset.actionId || null,
        text: tx(b),
        disabled: Boolean(b.disabled),
      })).slice(0, 8);
    }
    const lines = window.__loop?.hud?.feed?.subtitles?.lines;
    const subTexts = Array.isArray(lines) ? lines.map((l) => String(l?.text ?? "")).filter(Boolean) : [];
    const domTexts = [...document.querySelectorAll('[data-rn-component="subtitles-bar"] .rn-pc-subtitles-bar-line')].map(tx).filter(Boolean);
    const player = loc?.player ?? null;
    return {
      locId: loc?.def?.id ?? null,
      identity: g?.p?.identity ?? null,
      settingsVisible: Boolean(settingsPanel),
      rows,
      resetPresent: Boolean(resetBtn),
      resetDisabled: resetBtn ? Boolean(resetBtn.disabled) : null,
      hintText: tx(hintEl),
      captureAny: rows.some((r) => r.capturing),
      panelIds,
      confirm: { visible: confirmVisible, title: confirmTitle, lines: confirmLines, buttons: confirmButtons, text: confirmText },
      overridesRaw: raw,
      overrides,
      player: {
        crouched: Boolean(player?.crouched),
        actionKind: player?.action?.kind ?? null,
        alive: player?.alive ?? null,
        x: player ? +Number(player.x).toFixed(2) : null,
        z: player ? +Number(player.z).toFixed(2) : null,
      },
      subtitles: [...new Set([...subTexts, ...domTexts])],
      subtitlesSource: Array.isArray(lines) ? "product-hud-subtitles" : "dom",
    };
  }, { key: KEYMAP_STORE_KEY }).catch(() => null);
}

/** 读当前按住的键盘 key 集合（证明按键事件到达游戏输入层；不可读返回 ok:false）。 */
export async function readInputKeys(page) {
  return page.evaluate(() => {
    const inp = window.__loop?.input;
    const keys = inp?.keys;
    const list = [];
    try {
      if (keys && typeof keys.forEach === "function") keys.forEach((k) => { list.push(String(k)); });
      else if (Array.isArray(keys)) for (const k of keys) list.push(String(k));
    } catch { /* ignore */ }
    return { ok: Array.isArray(list), keys: list };
  }).catch(() => ({ ok: false, keys: [] }));
}

/** 按 U 打开设置并进入控制设置页签（等待键位行渲染）。 */
export async function openSettingsControls(page, { test, testInfo, reason = "settings-open" } = {}) {
  let st = await readKeymapState(page);
  if (!st?.settingsVisible) {
    await act(page, () => page.keyboard.press("u"), {
      test, testInfo, reason, aliveProbe: false, allowPromptMenu: true,
    });
    const res = await pollUntil(() => readKeymapState(page), (s) => Boolean(s && s.settingsVisible), { timeoutMs: 7_000, pollMs: 150, label: "settings-open" });
    st = res.last;
  }
  if (!st?.settingsVisible) return { ok: false, reason: "settings-panel-missing", state: st };
  const tab = page.locator('#ui .panel[data-panel="settings"] [role="tab"][data-tab="controls"]').first();
  if (await tab.count().catch(() => 0)) await tab.click({ timeout: 3_000 }).catch(() => undefined);
  const res = await pollUntil(() => readKeymapState(page), (s) => Boolean(s && s.settingsVisible && s.rows.length > 0), { timeoutMs: 5_000, pollMs: 150, label: "keybind-rows" });
  return { ok: res.ok, state: res.last };
}

/** 点击某个动作的键帽按钮进入改键捕获态。 */
export async function startKeyCapture(page, actionId) {
  const sel = `#ui .panel[data-panel="settings"] button.rn-pc-keybind-key[data-action-id="${actionId}"]`;
  const btn = page.locator(sel).first();
  if (!(await btn.count().catch(() => 0))) return { ok: false, reason: `row-missing:${actionId}`, state: await readKeymapState(page) };
  await btn.click({ timeout: 3_000 }).catch(() => undefined);
  const res = await pollUntil(
    () => readKeymapState(page),
    (s) => Boolean(s && s.rows.some((r) => r.id === actionId && r.capturing)),
    { timeoutMs: 3_000, pollMs: 100, label: `capture-${actionId}` },
  );
  return { ok: res.ok, state: res.last, reason: res.ok ? null : "capture-not-started" };
}

/** 在捕获态按一个键并等待捕获结束（Escape/F6/普通键统一入口）。 */
export async function capturePress(page, actionId, key, { timeoutMs = 3_500 } = {}) {
  await page.keyboard.press(key).catch(() => undefined);
  const res = await pollUntil(
    () => readKeymapState(page),
    (s) => {
      if (!s) return false;
      const row = s.rows.find((r) => r.id === actionId);
      return Boolean(row && !row.capturing) && !s.captureAny;
    },
    { timeoutMs, pollMs: 100, label: `capture-end-${actionId}` },
  );
  return { ok: res.ok, state: res.last, ms: res.ms };
}

/** 点击冲突确认框的“重置”（仅普通确认框，非 danger 二次确认）。 */
export async function confirmConflictReset(page) {
  const btn = page.locator(KEYBIND_CONFIRM_SEL).first();
  if (!(await btn.count().catch(() => 0))) return { ok: false, reason: "confirm-button-missing" };
  await btn.click({ timeout: 3_000 }).catch(() => undefined);
  const res = await pollUntil(
    () => readKeymapState(page),
    (s) => Boolean(s && !s.confirm.visible && !s.panelIds.includes("confirmDialog")),
    { timeoutMs: 4_000, pollMs: 120, label: "conflict-confirm-close" },
  );
  return { ok: res.ok, state: res.last };
}

/** 点击“全部恢复默认键位”，等待 localStorage 覆盖清空。 */
export async function clickResetAllKeybinds(page, { timeoutMs = 4_000 } = {}) {
  const btn = page.locator('#ui .panel[data-panel="settings"] .rn-pc-keybind-reset-all').first();
  if (!(await btn.count().catch(() => 0))) return { ok: false, reason: "reset-all-missing", state: await readKeymapState(page) };
  await btn.click({ timeout: 3_000 }).catch(() => undefined);
  const res = await pollUntil(
    () => readKeymapState(page),
    (s) => Boolean(s && Object.keys(s.overrides || {}).length === 0),
    { timeoutMs, pollMs: 120, label: "keybind-reset-all" },
  );
  return { ok: res.ok, state: res.last };
}

/** 读 HUD 短字幕（产品状态优先，DOM 兜底）。 */
export async function readSubtitles(page) {
  const st = await readKeymapState(page);
  return { texts: st?.subtitles ?? [], source: st?.subtitlesSource ?? "unavailable" };
}

/** 轮询 HUD 字幕出现匹配文本（如保留键提示）。 */
export async function waitSubtitle(page, patternSource, { timeoutMs = 2_500, pollMs = 100 } = {}) {
  const re = new RegExp(patternSource);
  const res = await pollUntil(
    () => readSubtitles(page),
    (s) => Boolean(s && s.texts.some((t) => re.test(t))),
    { timeoutMs, pollMs, label: "hud-subtitle" },
  );
  const texts = res.last?.texts ?? [];
  const matched = texts.find((t) => re.test(t)) ?? null;
  return { ok: res.ok, texts, matched, source: res.last?.source ?? "unavailable", ms: res.ms };
}

/** 确保游戏输入门禁通过（清遮挡/松键/非移动键不做 W 活性探测）。 */
export async function guardGameKey(page, { test, testInfo, reason } = {}) {
  return guardPrecheck(page, { test, testInfo, reason, aliveProbe: false, allowPromptMenu: true });
}

/**
 * 在游戏内按住某键并观察蹲姿：expectCrouched=true 轮询直到 crouched=true；
 * expectCrouched=false 在 settleMs 窗口内持续采样，要求从未出现 crouched=true（并记录按住期间输入层 keys 证明事件到达）。
 */
export async function observeCrouchKey(page, key, {
  expectCrouched, test, testInfo, reason, timeoutMs = 2_500, settleMs = 900,
} = {}) {
  await guardGameKey(page, { test, testInfo, reason });
  const before = await readKeymapState(page);
  const samples = [];
  let held = { ok: false, keys: [] };
  let pressed = false;
  let observed = Boolean(before?.player?.crouched);
  try {
    await page.keyboard.down(key).catch(() => undefined);
    pressed = true;
    await page.waitForTimeout(100);
    held = await readInputKeys(page);
    const t0 = Date.now();
    const windowMs = expectCrouched ? timeoutMs : settleMs;
    while (Date.now() - t0 < windowMs) {
      const st = await readKeymapState(page);
      observed = Boolean(st?.player?.crouched);
      samples.push({ t: Date.now() - t0, crouched: observed, actionKind: st?.player?.actionKind ?? null });
      if (expectCrouched && observed === true) break;
      if (!expectCrouched && observed === true) break;
      await page.waitForTimeout(110);
    }
  } finally {
    if (pressed) await page.keyboard.up(key).catch(() => undefined);
  }
  const after = await readKeymapState(page);
  const ok = expectCrouched
    ? samples.some((x) => x.crouched === true)
    : !samples.some((x) => x.crouched === true) && !Boolean(after?.player?.crouched);
  return { ok, key, expectCrouched, held, before: before?.player ?? null, after: after?.player ?? null, samples, observed, state: after };
}

/** 关闭设置面板（真实 Escape；失败用产品 API 兜底；若误开 escMenu 再收一次）。 */
export async function closeSettings(page) {
  let st = await readKeymapState(page);
  if (!st?.settingsVisible) return { ok: true, already: true, state: st, via: "already-closed", escMenu: Boolean(st?.panelIds?.includes("escMenu")) };
  await page.keyboard.press("Escape").catch(() => undefined);
  let res = await pollUntil(() => readKeymapState(page), (s) => Boolean(s && !s.settingsVisible), { timeoutMs: 3_500, pollMs: 150, label: "settings-close" });
  let via = "escape";
  if (!res.ok) {
    await page.evaluate(() => {
      try { window.__panels?.close?.("settings"); } catch { /* ignore */ }
    }).catch(() => undefined);
    via = "panels-close";
    res = await pollUntil(() => readKeymapState(page), (s) => Boolean(s && !s.settingsVisible), { timeoutMs: 2_500, pollMs: 150, label: "settings-close-fallback" });
  }
  st = res.last ?? (await readKeymapState(page));
  if (st?.panelIds?.includes("escMenu")) {
    await page.keyboard.press("Escape").catch(() => undefined);
    await pollUntil(() => readKeymapState(page), (s) => Boolean(s && !s.panelIds.includes("escMenu")), { timeoutMs: 1_800, pollMs: 120, log: false });
    st = await readKeymapState(page);
  }
  return { ok: res.ok, via, state: st, escMenu: Boolean(st?.panelIds?.includes("escMenu")) };
}

/** 通过设置 UI 恢复键位基线（先全部恢复默认，再按基线覆盖逐项重绑/清空；不可映射键记 skipped）。 */
export async function applyKeymapBaseline(page, baselineRaw) {
  let baseline = {};
  try {
    const parsed = baselineRaw ? JSON.parse(baselineRaw) : null;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) baseline = parsed;
  } catch { baseline = {}; }
  const reset = await clickResetAllKeybinds(page);
  const applied = [];
  const skipped = [];
  for (const [actionId, code] of Object.entries(baseline)) {
    const cur = await readKeymapState(page);
    const row = cur?.rows?.find((r) => r.id === actionId);
    if (!row || row.disabled) { skipped.push({ actionId, code, reason: "row-missing-or-disabled" }); continue; }
    if (code === "") {
      const clearBtn = page.locator(`#ui .panel[data-panel="settings"] button.rn-pc-keybind-clear[data-clear-id="${actionId}"]`).first();
      if (!(await clearBtn.count().catch(() => 0))) { skipped.push({ actionId, code, reason: "clear-missing" }); continue; }
      await clearBtn.click({ timeout: 3_000 }).catch(() => undefined);
      const r = await pollUntil(() => readKeymapState(page), (s) => Boolean(s && (s.overrides || {})[actionId] === ""), { timeoutMs: 2_500, pollMs: 100, log: false });
      if (r.ok) applied.push({ actionId, code, how: "clear" }); else skipped.push({ actionId, code, reason: "clear-not-applied" });
      continue;
    }
    const key = keyOfCode(code);
    if (!key) { skipped.push({ actionId, code, reason: "unsupported-code" }); continue; }
    const started = await startKeyCapture(page, actionId);
    if (!started.ok) { skipped.push({ actionId, code, reason: "capture-start-failed" }); continue; }
    const pressed = await capturePress(page, actionId, key);
    let st = pressed.state ?? (await readKeymapState(page));
    if (st?.confirm?.visible) {
      await confirmConflictReset(page);
      st = await readKeymapState(page);
    }
    if ((st?.overrides || {})[actionId] === code) applied.push({ actionId, code, how: "rebind" });
    else skipped.push({ actionId, code, reason: "mismatch", actual: (st?.overrides || {})[actionId] ?? null });
  }
  const after = await readKeymapState(page);
  return { ok: reset.ok, applied, skipped, state: after, overridesAfter: after?.overrides ?? {}, rawAfter: after?.overridesRaw ?? null };
}
