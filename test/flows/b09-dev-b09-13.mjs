/**
 * b09-dev-b09-13：ROW-438（F6 语音快捷 HUD / 单机帮派窗口与邮件 / 表情轮盘与 V 键单机联机）专属能力 flow（DEV-B09-13 独占）。
 *
 * 产品源码（D:\codes\redname @ 47d35716ec，只读）：
 *   - 键位：`core/data/controls.ts:61,85,86,109,110,113,118,132`（melee=KeyV、emoteWheel=KeyG、pingMark=MouseMiddle(realm online)、
 *     menu.gang=KeyL、menu.mail=KeyO、menu.settings=KeyU、voiceTalk=CapsLock、VOICE_HUD_KEY=F6 保留）；
 *     `ui-shared/keymap.ts:11,170-220`（localStorage `robrun.keymap.v1` 覆盖 JSON `{actionId:code}`，保留键忽略）。
 *   - 语音 HUD：`ui/voiceHud.ts:31,233-320`（`[data-rn-component="voice-hud"]`；`visible = assign.enabled || voiceBanReason`；
 *     F6 仅在 visible 且无面板打开时切换 expanded；选项 `voice-hud.ts:31 OPTION_LABEL={off:"关闭频道",team:"队伍",all:"队伍与附近"}`）；
 *     `ui-components/web/hud/voice-hud/index.ts:119-275`（`.rn-pc-voice-hud-toggle[aria-expanded]`、`.rn-pc-voice-hud-panel`、
 *     `.rn-pc-voice-hud-option[data-mode]`、`.rn-pc-voice-hud-scope-label/val`、`.rn-pc-voice-hud-hint-text`）；
 *     `render/voice/client.ts:1027+ snapshot()`；`main.ts:783 window.__voice`。
 *   - 帮派：`ui/panels/gang.ts:248-268,285,379-388`（mode = syncing | gate | main；四页签仅 main）；
 *     `ui-components/web/gang-land/gang-view/index.ts:88-199`（`.rn-pc-gang-view[data-rn-component="gang-view"]`、
 *     `.rn-pc-gv-note` 同步文案、`.rn-pc-gv-gate` 未入帮选项牌、`.rn-pc-gv-main` 主区 + `.rn-pc-gv-tabs-wrap .rn-pc-tab[data-tab-id]`）。
 *   - 邮件：`ui/panels/mail.ts:350-374`；`ui-components/web/social/mail-view/index.ts:100-198`
 *     （`.rn-pc-mail-view[data-rn-component="mail-view"]`、`.rn-pc-mail-list`、`.rn-pc-mail-empty`、`.rn-pc-mail-list-count`）。
 *   - 表情轮盘：`ui/panels/wheels.ts:581,778`（registerPanel("emoteWheel").registerKey emoteWheel）；
 *     `ui-components/web/navigation/radial-wheel/index.ts:204-274`（`.rn-pc-radial-wheel[data-rn-component="radial-wheel"][data-wheel-kind]`、
 *     `path.rn-pc-radial-wheel-sector[data-index]`、`.rn-pc-radial-wheel-label`、`.rn-pc-radial-wheel-digit`、`.rn-pc-radial-wheel-tabs`）。
 *   - 近战/标记：`render/input.ts:1174-1175,1235-1271`（melee→act("ctl.melee")；pingMark→placeTacticalPing→act("party.ping",{x,y,z,kind,label})）；
 *     `core/world/combat.ts:784-842,897-905`（punchChanged 事件仅 `!g.remote` 发出）；`game/server/squadSocial.ts:44-70` + `gamesvr/room.ts:5280-5295`。
 *
 * 约束：只读探针（installActProbe 包装 g.act 记录调用后原样转发，uninstallActProbe 删除自有属性恢复原型）；
 *       不写死坐标；不改变产品状态；等待全部 pollUntil。
 */
import { pollUntil } from "./poll.mjs";

/** 产品默认键位（core/data/controls.ts + VOICE_HUD_KEY 固定键）。 */
export const KEY_DEFAULTS = {
  melee: "KeyV",
  emoteWheel: "KeyG",
  sprayWheel: "",
  pingMark: "MouseMiddle",
  "menu.gang": "KeyL",
  "menu.mail": "KeyO",
  "menu.settings": "KeyU",
  "menu.chat": "Enter",
  "menu.map": "KeyM",
  "menu.party": "KeyP",
  "menu.codex": "KeyK",
  "menu.tree": "KeyH",
  "menu.skins": "KeyI",
  voiceTalk: "CapsLock",
  voiceHud: "F6",
};
const KEY_CAPS = { KeyG: "G", KeyV: "V", KeyL: "L", KeyO: "O", KeyU: "U", KeyM: "M", KeyP: "P", KeyK: "K", KeyH: "H", KeyI: "I", Enter: "回车", Escape: "Esc", CapsLock: "CapsLock", F6: "F6", Period: ".", BracketLeft: "[" };

/** 读运行期键位（localStorage `robrun.keymap.v1` 覆盖 + 产品默认，返回各动作实际 code 与键帽）。 */
export async function readRuntimeKeymap(page) {
  const res = await page.evaluate((defaults) => {
    const out = { overrides: {}, raw: null, storeKey: "robrun.keymap.v1", source: "defaults" };
    try {
      const raw = localStorage.getItem("robrun.keymap.v1");
      out.raw = raw;
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") out.overrides = parsed;
      }
    } catch (e) {
      out.error = String(e && e.message ? e.message : e).slice(0, 120);
    }
    const codes = {};
    for (const [id, def] of Object.entries(defaults)) {
      const ov = out.overrides[id];
      const norm = typeof ov === "string" ? ov.replace("ShiftRight", "ShiftLeft") : null;
      codes[id] = norm !== null ? norm : def;
    }
    out.codes = codes;
    out.source = Object.keys(out.overrides).length ? "localStorage+defaults" : "defaults";
    return out;
  }, KEY_DEFAULTS).catch((e) => ({ codes: { ...KEY_DEFAULTS }, overrides: {}, source: "fallback", error: String(e?.message ?? e).slice(0, 120) }));
  res.caps = {};
  for (const [id, code] of Object.entries(res.codes ?? {})) res.caps[id] = KEY_CAPS[code] ?? (code || "未绑定");
  res.voiceHudFixed = "F6";
  return res;
}

/** 真实按一个 KeyboardEvent.code（MouseMiddle 走画布中心鼠标中键点击）。 */
export async function pressCode(page, code, { settleMs = 0 } = {}) {
  const c = String(code ?? "");
  if (!c) return { ok: false, code: c, via: "none", reason: "key-unbound" };
  if (c === "MouseMiddle") {
    try {
      const box = await page.evaluate(() => {
        const el = document.querySelector("canvas");
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) };
      });
      if (!box || box.w < 2 || box.h < 2) return { ok: false, code: c, via: "mouse", reason: "no-canvas" };
      await page.mouse.click(box.x, box.y, { button: "middle" });
      if (settleMs > 0) await page.waitForTimeout(settleMs);
      return { ok: true, code: c, via: "mouse-middle", at: { x: box.x, y: box.y } };
    } catch (e) {
      return { ok: false, code: c, via: "mouse", reason: String(e?.message ?? e).slice(0, 140) };
    }
  }
  try {
    await page.keyboard.press(c);
    if (settleMs > 0) await page.waitForTimeout(settleMs);
    return { ok: true, code: c, via: "keyboard" };
  } catch (e) {
    return { ok: false, code: c, via: "keyboard", reason: String(e?.message ?? e).slice(0, 140) };
  }
}

/** 读语音 HUD 状态（DOM 控件/文案 + window.__voice.snapshot 只读摘要）。 */
export function readVoiceHudState(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      if (el.hidden === true) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const root = document.querySelector('[data-rn-component="voice-hud"]');
    const toggle = root?.querySelector(".rn-pc-voice-hud-toggle") ?? null;
    const panel = root?.querySelector(".rn-pc-voice-hud-panel") ?? null;
    const scopes = root ? [...root.querySelectorAll(".rn-pc-voice-hud-scope")].map((s) => ({
      label: tx(s.querySelector(".rn-pc-voice-hud-scope-label")),
      value: tx(s.querySelector(".rn-pc-voice-hud-scope-val")),
      mode: s.dataset.mode ?? null,
    })) : [];
    const controls = root ? [...root.querySelectorAll(".rn-pc-voice-hud-control")].map((c) => ({
      control: c.dataset.voiceControl ?? null,
      caption: tx(c.querySelector(".rn-pc-voice-hud-caption")),
      options: [...c.querySelectorAll(".rn-pc-voice-hud-option")].map((b) => ({
        mode: b.dataset.mode ?? null,
        text: tx(b),
        pressed: b.getAttribute("aria-pressed"),
        visible: vis(b),
      })),
    })) : [];
    const options = root ? [...root.querySelectorAll(".rn-pc-voice-hud-option")].map((b) => ({
      mode: b.dataset.mode ?? null,
      text: tx(b),
      pressed: b.getAttribute("aria-pressed"),
      visible: vis(b),
    })) : [];
    const hintText = tx(root?.querySelector(".rn-pc-voice-hud-hint-text"));
    const feedbackVisible = vis(root?.querySelector(".rn-pc-voice-hud-feedback"));
    const transmitVisible = vis(root?.querySelector(".rn-pc-voice-hud-activity.is-transmit"));
    let voice = null;
    const v = typeof window !== "undefined" ? window.__voice : null;
    if (v && typeof v.snapshot === "function") {
      try {
        const s = v.snapshot();
        voice = {
          state: s.state ?? null,
          reason: s.reason ?? null,
          assignEnabled: s.assign?.enabled === true,
          assignRooms: Array.isArray(s.assign?.rooms) ? s.assign.rooms.map((r) => ({ kind: r.kind ?? null, name: r.name ?? null })) : [],
          micMode: s.micMode ?? null,
          speakerMode: s.speakerMode ?? null,
          talking: s.talking === true,
          micGranted: s.micGranted === true,
          micError: s.micError ?? null,
          civilMuted: s.civilMuted === true,
          civilMuteReason: s.civilMuteReason ?? null,
          voiceBanReason: s.voiceBanReason ?? "",
          rooms: Array.isArray(s.rooms) ? s.rooms.map((r) => ({ kind: r.kind, name: r.name, phase: r.phase, error: r.error ?? null })) : [],
        };
      } catch (e) {
        voice = { error: String(e && e.message ? e.message : e).slice(0, 120) };
      }
    }
    return {
      componentPresent: Boolean(root),
      hasVoiceClient: Boolean(v),
      rootHidden: root ? root.hidden === true : null,
      rootVisible: vis(root),
      toggle: {
        present: Boolean(toggle),
        visible: vis(toggle),
        expanded: toggle ? toggle.getAttribute("aria-expanded") : null,
        keyshortcuts: toggle ? toggle.getAttribute("aria-keyshortcuts") : null,
        title: toggle ? toggle.getAttribute("title") : null,
        text: tx(toggle),
      },
      panel: { present: Boolean(panel), hidden: panel ? panel.hidden === true : null, visible: vis(panel) },
      title: tx(root?.querySelector(".rn-pc-voice-hud-title")),
      scopes,
      controls,
      options,
      hintText,
      feedbackVisible,
      transmitVisible,
      voice,
    };
  }).catch((e) => ({ componentPresent: false, hasVoiceClient: false, error: String(e?.message ?? e).slice(0, 140), toggle: { present: false, expanded: null }, panel: { present: false, visible: false }, options: [], controls: [], scopes: [], hintText: "" }));
}

/** 读帮派窗口状态（panel + gang-view：syncing/gate/main、页签、标题、文案）。 */
export function readGangPanelState(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      if (el.hidden === true) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const panel = [...document.querySelectorAll('#ui .panel[data-panel="gang"]')].find(vis) ?? null;
    const view = panel ? panel.querySelector('.rn-pc-gang-view[data-rn-component="gang-view"]') : null;
    const syncingEl = panel ? panel.querySelector(".rn-pc-gv-note") : null;
    const gateEl = panel ? panel.querySelector(".rn-pc-gv-gate") : null;
    const mainEl = panel ? panel.querySelector(".rn-pc-gv-main") : null;
    const tabsWrap = panel ? panel.querySelector(".rn-pc-gv-tabs-wrap") : null;
    const tabBtns = tabsWrap ? [...tabsWrap.querySelectorAll("button.rn-pc-tab")] : [];
    const tabs = tabBtns.map((b) => ({
      id: b.dataset.tabId || b.dataset.tab || "",
      label: tx(b.querySelector(".rn-pc-titem-label") || b),
      selected: b.getAttribute("aria-selected") === "true",
      visible: vis(b),
    }));
    const gateChoices = gateEl ? [...gateEl.querySelectorAll(".rn-pc-gv-choice")].map((c) => ({
      text: tx(c).slice(0, 80),
      visible: vis(c),
      isCreate: c.classList.contains("is-create"),
    })) : [];
    const mode = vis(mainEl) ? "main" : (vis(gateEl) ? "gate" : (vis(syncingEl) ? "syncing" : "unknown"));
    return {
      panelVisible: Boolean(panel && vis(panel)),
      viewPresent: Boolean(view && vis(view)),
      panelIds: [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel),
      title: tx(panel?.querySelector(".rn-pc-screen-title, .panel-head h2, .rn-pc-gang-view .rn-pc-screen-title")),
      mode,
      syncing: { present: Boolean(syncingEl), visible: vis(syncingEl), text: tx(syncingEl) },
      gate: { present: Boolean(gateEl), visible: vis(gateEl), choices: gateChoices, text: tx(gateEl).slice(0, 240) },
      main: { present: Boolean(mainEl), visible: vis(mainEl), heading: tx(panel?.querySelector(".rn-pc-gv-title")), tabsVisible: vis(tabsWrap) },
      tabs,
      visibleTabs: tabs.filter((t) => t.visible),
      bodyText: tx(panel?.querySelector(".rn-pc-gv-body")).slice(0, 240),
    };
  }).catch((e) => ({ panelVisible: false, viewPresent: false, mode: "error", error: String(e?.message ?? e).slice(0, 140), tabs: [], visibleTabs: [], panelIds: [] }));
}

/** 真实点击帮派页签并轮询 aria-selected。 */
export async function clickGangTab(page, tabId, { timeoutMs = 3_500 } = {}) {
  const sel = `#ui .panel[data-panel="gang"] .rn-pc-gv-tabs-wrap button.rn-pc-tab[data-tab-id="${tabId}"]`;
  const loc = page.locator(sel).first();
  if (!(await loc.count().catch(() => 0))) return { ok: false, tabId, reason: `tab-missing:${tabId}` };
  let err = null;
  await loc.click({ timeout: timeoutMs }).catch((e) => { err = String(e?.message ?? e).slice(0, 140); });
  if (err) return { ok: false, tabId, reason: `click-error:${err}` };
  const hit = await pollUntil(() => readGangPanelState(page), (s) => Boolean((s?.tabs ?? []).some((t) => t.id === tabId && t.selected === true)), { timeoutMs, pollMs: 140, label: `gang-tab-${tabId}`, log: false });
  return { ok: Boolean(hit.ok), tabId, state: hit.value ?? await readGangPanelState(page), reason: hit.ok ? null : `tab-not-selected:${tabId}` };
}

/** 读邮件窗口状态（panel + mail-view：列表条数/空态/钱包/标题）。 */
export function readMailPanelState(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      if (el.hidden === true) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const panel = [...document.querySelectorAll('#ui .panel[data-panel="mail"]')].find(vis) ?? null;
    const view = panel ? panel.querySelector('.rn-pc-mail-view[data-rn-component="mail-view"]') : null;
    const listEl = panel ? panel.querySelector(".rn-pc-mail-list") : null;
    const rows = listEl ? [...listEl.querySelectorAll("button, [role='option'], .rn-pc-mail-row")].filter((el) => vis(el) && tx(el).length > 0).map((el) => tx(el).slice(0, 90)) : [];
    const emptyEl = panel ? panel.querySelector(".rn-pc-mail-empty") : null;
    const countEl = panel ? panel.querySelector(".rn-pc-mail-list-count") : null;
    const titleEl = panel ? panel.querySelector(".rn-pc-mail-list-title") : null;
    return {
      panelVisible: Boolean(panel && vis(panel)),
      viewPresent: Boolean(view && vis(view)),
      panelIds: [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel),
      listHeading: tx(titleEl),
      listCount: tx(countEl),
      rowCount: rows.length,
      rows: rows.slice(0, 8),
      emptyVisible: vis(emptyEl),
      emptyText: tx(emptyEl),
      walletText: tx(panel?.querySelector(".rn-pc-mail-wallet")).slice(0, 120),
      bodyText: tx(view).slice(0, 240),
    };
  }).catch((e) => ({ panelVisible: false, viewPresent: false, error: String(e?.message ?? e).slice(0, 140), rows: [], rowCount: 0, panelIds: [] }));
}

/** 读表情轮盘状态（panel emoteWheel + radial-wheel：kind/扇区/标签/数字/页签/中心文案）。 */
export function readEmoteWheelState(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      if (el.hidden === true) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const panel = [...document.querySelectorAll('#ui .panel[data-panel="emoteWheel"]')].find(vis) ?? null;
    const wheel = panel ? panel.querySelector('.rn-pc-radial-wheel[data-rn-component="radial-wheel"]') : null;
    const sectors = wheel ? [...wheel.querySelectorAll("path.rn-pc-radial-wheel-sector[data-index]")] : [];
    const labels = wheel ? [...wheel.querySelectorAll(".rn-pc-radial-wheel-label")].filter(vis).map((e) => tx(e)) : [];
    const digits = wheel ? [...wheel.querySelectorAll(".rn-pc-radial-wheel-digit")].filter(vis).map((e) => tx(e)) : [];
    const tabs = wheel ? [...wheel.querySelectorAll(".rn-pc-radial-wheel-tab")].map((b) => ({ text: tx(b), selected: b.getAttribute("aria-selected") === "true", visible: vis(b) })) : [];
    return {
      panelVisible: Boolean(panel && vis(panel)),
      wheelPresent: Boolean(wheel && vis(wheel)),
      wheelKind: wheel?.dataset.wheelKind ?? null,
      sectorCount: sectors.length,
      visibleSectorCount: sectors.filter(vis).length,
      labels,
      digits,
      tabs,
      centreWho: tx(wheel?.querySelector(".rn-pc-radial-wheel-who")),
      closeKey: tx(wheel?.querySelector(".rn-pc-radial-wheel-key")),
      panelIds: [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel),
    };
  }).catch((e) => ({ panelVisible: false, wheelPresent: false, sectorCount: 0, labels: [], digits: [], tabs: [], error: String(e?.message ?? e).slice(0, 140), panelIds: [] }));
}

/** 安装只读命令探针：透传包装 window.__game.act（记录调用名/参数/时间，仍调用原实现）。 */
export function installActProbe(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    if (!g || typeof g.act !== "function") return { ok: false, reason: "no-game-act" };
    if (window.__rnActProbe && window.__rnActProbe.installed) {
      window.__rnActProbe.calls = [];
      return { ok: true, via: "reset" };
    }
    const orig = g.act.bind(g);
    const hadOwn = Object.prototype.hasOwnProperty.call(g, "act");
    const store = { installed: true, calls: [], hadOwn, proto: Object.getPrototypeOf(g) };
    const safe = (v) => {
      try { return JSON.parse(JSON.stringify(v ?? null)); } catch { return null; }
    };
    const probeAct = (actionName, actionArgs, ...rest) => {
      try { store.calls.push({ name: String(actionName ?? ""), args: safe(actionArgs), at: Date.now() }); } catch { /* ignore */ }
      return orig(actionName, actionArgs, ...rest);
    };
    g.act = probeAct;
    window.__rnActProbe = store;
    return { ok: true, via: "wrap", hadOwn };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
}

/** 读命令探针调用列表（可按 name 过滤）。 */
export function readActProbe(page, name = null) {
  return page.evaluate((wanted) => {
    const p = window.__rnActProbe;
    if (!p) return { installed: false, calls: [] };
    const calls = (p.calls ?? []).filter((c) => !wanted || c.name === wanted);
    return { installed: p.installed === true, calls: calls.slice(-20) };
  }, name).catch(() => ({ installed: false, calls: [] }));
}

/** 卸载命令探针（移除自有属性恢复原型）。 */
export function uninstallActProbe(page) {
  return page.evaluate(() => {
    const p = window.__rnActProbe;
    const g = window.__game?.link?.g ?? window.__game ?? null;
    if (p && g && Object.prototype.hasOwnProperty.call(g, "act") && !p.hadOwn) {
      try { delete g.act; } catch { /* ignore */ }
    }
    window.__rnActProbe = null;
    return { ok: true };
  }).catch(() => ({ ok: false }));
}

/** 安装近战/挥拳只读探针：订阅总线 punchChanged 事件（单机本地事件；联机不发出，按源码仅作辅助证据）。 */
export function installPunchProbe(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const bus = g?.bus;
    if (!bus || typeof bus.on !== "function") return { ok: false, reason: "no-bus" };
    if (window.__rnPunchProbe?.installed) {
      window.__rnPunchProbe.events = [];
      return { ok: true, via: "reset" };
    }
    const store = { installed: true, events: [], off: null };
    try {
      const off = bus.on("punchChanged", (e) => {
        try {
          store.events.push({
            actorId: e?.actorId ?? null, sequence: e?.sequence ?? null,
            phase: e?.phase ?? null, simTime: e?.simTime ?? null,
            targetId: e?.targetId ?? null, at: Date.now(),
          });
        } catch { /* ignore */ }
      });
      store.off = typeof off === "function" ? off : null;
    } catch (e) {
      return { ok: false, reason: String(e && e.message ? e.message : e).slice(0, 140) };
    }
    window.__rnPunchProbe = store;
    return { ok: true, via: "bus" };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
}

export function readPunchProbe(page) {
  return page.evaluate(() => {
    const p = window.__rnPunchProbe;
    if (!p) return { installed: false, events: [] };
    return { installed: p.installed === true, events: (p.events ?? []).slice(-10) };
  }).catch(() => ({ installed: false, events: [] }));
}

export function uninstallPunchProbe(page) {
  return page.evaluate(() => {
    const p = window.__rnPunchProbe;
    try { if (p && typeof p.off === "function") p.off(); } catch { /* ignore */ }
    window.__rnPunchProbe = null;
    return { ok: true };
  }).catch(() => ({ ok: false }));
}

/** 只读探测战术标记瞄准点（调用产品 view.tacticalPingPoint，不发送命令）。 */
export function probeTacticalPingAim(page) {
  return page.evaluate(() => {
    const v = window.__view;
    if (!v || typeof v.tacticalPingPoint !== "function") return { ok: false, reason: "no-view-tacticalPingPoint", pitch: null };
    try {
      const hit = v.tacticalPingPoint();
      const pitch = Number.isFinite(Number(v.pitch)) ? Number(v.pitch) : null;
      if (!hit) return { ok: true, hit: null, pitch };
      return { ok: true, hit: { x: Math.round(hit.x * 10) / 10, y: Math.round(hit.y * 10) / 10, z: Math.round(hit.z * 10) / 10 }, pitch };
    } catch (e) {
      return { ok: false, reason: String(e && e.message ? e.message : e).slice(0, 140), pitch: null };
    }
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), pitch: null }));
}

/** 设置/调整视角俯仰（setup，仅用于让战术标记射线命中地面；读回 pitch）。 */
export async function setViewPitch(page, pitch) {
  const res = await page.evaluate((p) => {
    const v = window.__view;
    if (!v) return { ok: false, reason: "no-view" };
    try {
      v.pitch = p;
      return { ok: true, pitch: Number.isFinite(Number(v.pitch)) ? Number(v.pitch) : null };
    } catch (e) {
      return { ok: false, reason: String(e && e.message ? e.message : e).slice(0, 140) };
    }
  }, pitch).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  if (res.ok) await page.waitForTimeout(180);
  return res;
}

/** 读场景名牌标签文本（view.labels 只读调用/缓存 labelsBuf；用于辅助确认战术标记标签出现）。 */
export function readSceneLabels(page) {
  return page.evaluate(() => {
    const v = window.__view;
    if (!v) return { ok: false, reason: "no-view", texts: [] };
    const getText = (arr) => (Array.isArray(arr) ? arr.map((l) => String(l?.text ?? "")).filter((t) => t.length > 0) : []);
    let texts = [];
    try {
      if (Array.isArray(v.labelsBuf) && v.labelsBuf.length) texts = getText(v.labelsBuf);
      if (!texts.length && typeof v.labels === "function") {
        const c = document.querySelector("canvas");
        const w = Number(c?.width) || 1440;
        const h = Number(c?.height) || 810;
        texts = getText(v.labels(w, h, false));
      }
    } catch (e) {
      return { ok: false, reason: String(e && e.message ? e.message : e).slice(0, 140), texts: [] };
    }
    return { ok: true, texts: texts.slice(0, 30) };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), texts: [] }));
}

export default {
  KEY_DEFAULTS,
  readRuntimeKeymap,
  pressCode,
  readVoiceHudState,
  readGangPanelState,
  clickGangTab,
  readMailPanelState,
  readEmoteWheelState,
  installActProbe,
  readActProbe,
  uninstallActProbe,
  installPunchProbe,
  readPunchProbe,
  uninstallPunchProbe,
  probeTacticalPingAim,
  setViewPitch,
  readSceneLabels,
};
