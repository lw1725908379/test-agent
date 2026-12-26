/**
 * b09-dev-b09-01：ROW-426~429（B09 外观面具与联机涂装）同批共用外观能力 flow（DEV-B09-01 独占文件）。
 *
 * 产品源码（D:\codes\redname，只读）：
 *   - 面板/入口：`game/src/ui/panels/skins.ts:285` registerPanel("skins")；`skins.ts:92-104` lookBlocked（联机仅 motel/tavern 放行）；
 *     `skins.ts:135` 联机本地保存提示「联机外观保存在此设备，武器涂装仅自己可见。」；ESC 菜单项 `ui/panels/escMenu.ts:49`。
 *   - 角色视图：`[data-rn-component="customization-view"][data-mode="character"]`；槽位 `button.rn-pc-custom-slot[data-look][aria-pressed][data-selected]`、
 *     选项 `button.rn-pc-custom-opt[aria-pressed][data-selected][data-locked][disabled]`（`customization-view/characterMode.ts:92-107,129-152`）；
 *     应用按钮 `.rn-pc-custom-studio .rn-pc-action`（文案「应用」，`ui/panels/customizationView.ts:216` → `shop.setLook`）。
 *   - 武器视图（mode=weapons）：`button.rn-pc-custom-card[data-weapon]` 武器卡、`button.rn-pc-custom-finish` 涂装项、
 *     `.rn-pc-custom-paint .rn-pc-action` 应用（`customizationView.ts:274-352`，仅 `weaponFactoryPaints(family)=weaponPaints(family).slice(0,1)` 原厂涂装）。
 *   - 选项数据：`game/src/core/data/appearance.ts:76-94` MASKS（mask_10/27/34/38 纯外观有模型；mask_41 静默火烈鸟 gate authorityReward 且无模型）；
 *     `core/data/workshop.ts:34-36` wearableModel。
 *   - 应用落库：`core/systems/shop.ts:463-476` setLook（`sp.look[sex][slot]`、mask 槽 `pl.maskLook`）；`:514-522` setWeaponSkin（`sp.weaponSkins`、`pl.weaponFinishes`）；
 *     `:578,598-614` ONLINE_APPEARANCE_KEY / saveAppearance（remote 写 g.storage=localStorage）；`:618-638,820-832` loadOnlineAppearance（启动恢复）。
 *   - 戴面具：`core/systems/player.ts:660-707` maskBlock/putOnMask/becomeCriminal（T → maskUp 3s → criminal；城内再按 T 提示「已经戴着面具了」）；
 *     `core/world/location.ts:3836` ch.masked=identity==="criminal"；`render/actors.ts:5840-5845` remote 本地玩家按 ch.maskLook/ch.masked 渲染。
 *   - 刷新续档：`net/realmClient.ts:2000-2130`（URL 带 realm-scene 进入 enterRealmScene）；`test/flows/start.mjs:122+ waitSceneReady`。
 *
 * 约束：面板/选项为 DOM 交互（不经 guard.act）；T 按键经 `guard.act(holdKey, {aliveProbe:false})`；切换外观写入只用于 ROW-427 佩戴中切换与 finally 恢复，
 * 走产品命令 `shop.setLook`/`shop.setWeaponSkin`（与面板应用同命令，非 GM）；不修改产品。
 */
import { act } from "./guard.mjs";
import { holdKey } from "./input.mjs";
import { pollUntil } from "./poll.mjs";
import { openEscMenu, clickEscItem } from "./ui-menu.mjs";
import { APPEARANCE_PANEL_SEL, closeSkinsPanel } from "./b11-dev-b11-01.mjs";
import { waitSceneReady } from "./start.mjs";
import { waitPendingClear } from "./pending.mjs";

export const APPEARANCE_STORAGE_KEY = "redname.online.appearance.v1";

/** 产品默认面具（`core/data/appearance.ts:169-180` LOOK_DEFAULTS：男 mask_44_type_1_paint_1；女无默认值）。 */
export const DEFAULT_MASK_BY_SEX = Object.freeze({ male: "mask_44_type_1_paint_1", female: null });

/** 纯外观面具（`core/data/appearance.ts:84-90`）：label 为面板选项文案，id 为 LOOK_OPTIONS[s e x].mask 选项 id。 */
export const MASK_LOOK_OPTIONS = Object.freeze([
  { label: "半面呼吸器", id: "mask_10_type_1_paint_1" },
  { label: "宽檐面罩", id: "mask_27_type_1_paint_1" },
  { label: "软帽面罩", id: "mask_34_type_1_paint_1" },
  { label: "浅色面罩", id: "mask_38_type_1_paint_1" },
  { label: "静默火烈鸟", id: "mask_41_type_1_paint_1", locked: true },
]);

/**
 * 读外观权威状态（产品运行态 + 设备存储）：身份/mask/外观 look/装备/武器涂装/存储原文；导航期返回 {ready:false}。
 * 兼容 window.__game 与 window.__game.link.g 双路径。
 */
export function readAppearanceAuthority(page) {
  return page.evaluate((key) => {
    const root = window.__game;
    const g = root?.link?.g ?? root;
    if (!g) return { ready: false };
    const loc = g.loc ?? null;
    const ch = loc?.player ?? null;
    const p = g.p ?? null;
    const sp = (g.hosted && g.seat?.sys?.shop) ? g.seat.sys.shop : (g.profile?.sys?.shop ?? null);
    const sex = g.profile?.sex ?? ch?.sex ?? null;
    const look = sp?.look?.[sex] ?? null;
    let raw = null;
    try { raw = g.storage?.getItem?.(key) ?? null; } catch (e) { raw = null; }
    let parsed = null;
    try { parsed = raw ? JSON.parse(raw) : null; } catch (e) { parsed = null; }
    const wf = ch?.weaponFinishes ?? null;
    const a = ch?.action ?? null;
    return {
      ready: Boolean(loc && ch && p),
      remote: Boolean(g.remote),
      hasServer: Boolean(g.hasServer),
      externalCycle: Boolean(g.externalCycle),
      locId: loc?.def?.id ?? null,
      locKind: loc?.def?.kind ?? null,
      identity: p?.identity ?? null,
      masked: Boolean(ch?.masked),
      sex,
      hp: Number.isFinite(Number(ch?.hp)) ? Number(ch.hp) : null,
      action: a ? {
        kind: a.kind ?? null,
        label: a.label ?? null,
        t: Number.isFinite(Number(a.t)) ? Number(a.t) : null,
        dur: Number.isFinite(Number(a.dur)) ? Number(a.dur) : null,
      } : null,
      lookMask: look?.mask ?? null,
      look: look ? { ...look } : null,
      equippedMask: sp?.equipped?.mask ?? null,
      locPlayerMaskLook: ch?.maskLook ?? null,
      weaponSkins: sp?.weaponSkins ? { ...sp.weaponSkins } : null,
      locPlayerWeaponFinishes: wf ? { ...wf } : null,
      storageRaw: raw ? String(raw).slice(0, 4000) : null,
      storageMask: parsed?.look?.[sex]?.mask ?? null,
      storageWeaponSkins: parsed?.weaponSkins ?? null,
    };
  }, APPEARANCE_STORAGE_KEY).catch(() => ({ ready: false }));
}

/** 计算当前有效面具 id（look 未显式设置时按性别默认值，见 LOOK_DEFAULTS）。 */
export function effectiveMaskId(authority) {
  if (!authority) return null;
  if (authority.lookMask) return authority.lookMask;
  return DEFAULT_MASK_BY_SEX[authority.sex] ?? null;
}

/** 读外观面板 UI 状态（skins panel / hub tabs / 角色槽位与选项 / 武器卡与涂装项 / stage）；面板不存在返回 null 字段。 */
export function readAppearanceUi(page) {
  return page.evaluate((panelSel) => {
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const vis = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && s.display !== "none" && s.visibility !== "hidden";
    };
    const panels = [...document.querySelectorAll(panelSel)];
    const panel = panels.find(vis) ?? panels[0] ?? null;
    if (!panel) {
      return {
        panelVisible: false, hubPresent: false, viewPresent: false, mode: null, home: null,
        tabs: [], slots: [], options: [], finishes: [], weaponCards: [], reasons: [], notices: "",
        studioTitle: "", previewName: "", selectedOptions: [], selectedSlot: null,
        apply: { present: false, disabled: null, visible: false, label: "" },
        stage: { present: false, statusPresent: false, statusText: "", backendText: "", canvasCount: 0 },
      };
    }
    const hub = panel.querySelector('[data-rn-component="skins-hub-view"]');
    const view = panel.querySelector('[data-rn-component="customization-view"]');
    const tabs = [...panel.querySelectorAll('button[role="tab"][data-tab]')].map((b) => ({
      id: b.dataset.tab || "",
      label: tx(b),
      selected: b.getAttribute("aria-selected") === "true",
      disabled: Boolean(b.disabled),
      visible: vis(b),
    }));
    const slots = [...panel.querySelectorAll("button.rn-pc-custom-slot[data-look]")].map((b) => ({
      id: b.dataset.look || "",
      label: b.getAttribute("aria-label") || tx(b.querySelector(".rn-pc-custom-cap")) || tx(b),
      pressed: b.getAttribute("aria-pressed") === "true",
      selected: b.dataset.selected === "true",
      disabled: Boolean(b.disabled),
      visible: vis(b),
    }));
    const options = [...panel.querySelectorAll("button.rn-pc-custom-opt")].map((b, i) => ({
      index: i,
      label: tx(b.querySelector(".rn-pc-custom-cap")) || tx(b),
      pressed: b.getAttribute("aria-pressed") === "true",
      selected: b.dataset.selected === "true",
      locked: b.dataset.locked === "true",
      disabled: Boolean(b.disabled),
      visible: vis(b),
    }));
    const finishes = [...panel.querySelectorAll("button.rn-pc-custom-finish")].map((b, i) => ({
      index: i,
      name: tx(b.querySelector(".rn-pc-custom-finish-name")),
      text: tx(b),
      pressed: b.getAttribute("aria-pressed") === "true",
      selected: b.dataset.selected === "true",
      visible: vis(b),
    }));
    const weaponCards = [...panel.querySelectorAll("button.rn-pc-custom-card[data-weapon]")].map((b) => ({
      family: b.dataset.weapon || "",
      label: tx(b.querySelector(".rn-pc-custom-cap-top")) || tx(b),
      pressed: b.getAttribute("aria-pressed") === "true",
      selected: b.dataset.selected === "true",
      hasNone: b.dataset.none === "true",
      visible: vis(b),
    }));
    const reasons = [...panel.querySelectorAll(".rn-pc-custom-reason")].filter(vis).map(tx).filter(Boolean);
    const noticesEl = panel.querySelector(".rn-pc-skins-notices");
    const notices = tx(noticesEl);
    const studioTitle = tx(panel.querySelector(".rn-pc-custom-studio-title"));
    const previewName = tx(panel.querySelector(".rn-pc-custom-prev-name"));
    const applyEl = panel.querySelector(".rn-pc-custom-studio .rn-pc-action") ?? panel.querySelector(".rn-pc-custom-paint .rn-pc-action") ?? null;
    const czStage = panel.querySelector(".cz-stage");
    const statusEl = panel.querySelector(".cz-stage-status");
    const backendEl = panel.querySelector(".cz-backend");
    return {
      panelVisible: vis(panel),
      hubPresent: Boolean(hub),
      viewPresent: Boolean(view),
      mode: view?.dataset?.mode ?? null,
      home: panel.querySelector(".rn-pc-custom-char")?.dataset?.home ?? null,
      tabs, slots, options, finishes, weaponCards, reasons, notices, studioTitle, previewName,
      selectedOptions: options.filter((o) => o.pressed || o.selected).map((o) => o.label),
      selectedSlot: slots.find((s) => s.selected)?.id ?? null,
      apply: {
        present: Boolean(applyEl),
        disabled: applyEl ? Boolean(applyEl.disabled) : null,
        visible: vis(applyEl),
        label: tx(applyEl),
      },
      stage: {
        present: Boolean(czStage),
        statusPresent: Boolean(statusEl),
        statusText: statusEl ? tx(statusEl) : "",
        backendText: backendEl ? tx(backendEl) : "",
        canvasCount: panel.querySelectorAll("canvas").length,
      },
    };
  }, APPEARANCE_PANEL_SEL).catch(() => null);
}

/** 打开外观定制面板（ESC 菜单「外观定制」优先，失败用产品面板 API __panels.open("skins") 兜底；任意 tab 均可）。 */
export async function openAppearancePanel(page, { reason = "appearance-open", timeoutMs = 8_000 } = {}) {
  const ready = (s) => Boolean(s?.panelVisible && s?.hubPresent);
  const cur = await readAppearanceUi(page);
  if (ready(cur)) return { ok: true, method: "already-open", state: cur, reason: null };
  let escClick = null;
  try {
    await openEscMenu(page);
    escClick = await clickEscItem(page, "外观定制");
  } catch (e) {
    escClick = { ok: false, reason: String(e?.message ?? e).slice(0, 160) };
  }
  let hit = await pollUntil(() => readAppearanceUi(page), ready, {
    timeoutMs: 4_000, pollMs: 150, label: `${reason}:panel`, log: false,
  });
  let method = "esc-menu";
  if (!hit.ok) {
    await page.evaluate(() => {
      try { window.__panels?.open?.("skins"); return { ok: true }; } catch (e) { return { ok: false, error: String(e?.message ?? e) }; }
    }).catch(() => undefined);
    hit = await pollUntil(() => readAppearanceUi(page), ready, {
      timeoutMs: 4_000, pollMs: 150, label: `${reason}:panel-api`, log: false,
    });
    method = "panel-api";
  }
  const state = hit.value ?? await readAppearanceUi(page);
  return { ok: Boolean(hit.ok), method: hit.ok ? method : null, state, escClick, reason: hit.ok ? null : "skins-panel-not-ready" };
}

/** 切换外观面板页签（character/weapons/vehicles）并等视图 mode 与 tab aria-selected 同步。 */
export async function selectSkinsTab(page, tabId, { reason = "skins-tab", timeoutMs = 6_000 } = {}) {
  const wantMode = tabId === "character" ? "character" : (tabId === "weapons" || tabId === "vehicles" ? tabId : tabId);
  const read = () => readAppearanceUi(page);
  const cur = await read();
  const tabOk = (s) => Boolean(s?.panelVisible && s?.viewPresent && s?.mode === wantMode
    && (s?.tabs ?? []).some((t) => t.id === tabId && t.selected));
  if (tabOk(cur)) return { ok: true, method: "already", state: cur, reason: null };
  const panel = page.locator(APPEARANCE_PANEL_SEL).first();
  const tabLoc = panel.locator(`button[role="tab"][data-tab="${tabId}"]`).first();
  if (!(await tabLoc.count().catch(() => 0))) return { ok: false, method: null, state: cur, reason: `tab-missing:${tabId}` };
  if (await tabLoc.isDisabled().catch(() => true)) return { ok: false, method: null, state: cur, reason: `tab-disabled:${tabId}` };
  let clickError = null;
  await tabLoc.click({ timeout: 3_000 }).catch((e) => { clickError = String(e?.message ?? e).slice(0, 160); });
  const hit = await pollUntil(() => read(), tabOk, {
    timeoutMs, pollMs: 140, label: `${reason}:tab-${tabId}`, log: false,
  });
  const state = hit.value ?? await read();
  return {
    ok: Boolean(hit.ok), method: "tab-click", state, clickError,
    reason: hit.ok ? null : `tab-not-active:${tabId} mode=${state?.mode ?? "无"}`,
  };
}

/** 角色视图选中 mask 槽位并等选项渲染（失败返回 stage/reason）；顺带等待 stage 预览（非致命，仅记录）。 */
export async function ensureMaskSlot(page, { reason = "mask-slot", timeoutMs = 6_000 } = {}) {
  const read = () => readAppearanceUi(page);
  const cur = await read();
  const maskSlot = (cur?.slots ?? []).find((s) => s.id === "mask");
  if (!cur?.panelVisible || cur?.mode !== "character") return { ok: false, stage: "mode", reason: `mode=${cur?.mode ?? "无"}`, state: cur };
  if (!maskSlot || !maskSlot.visible) return { ok: false, stage: "slot", reason: "mask-slot-missing", state: cur };
  if (maskSlot.disabled) return { ok: false, stage: "slot", reason: "mask-slot-disabled", state: cur };
  const optionReady = (s) => Boolean(s?.panelVisible && s?.mode === "character"
    && (s?.slots ?? []).some((x) => x.id === "mask" && x.selected)
    && (s?.options ?? []).some((o) => o.visible));
  if (optionReady(cur)) {
    return { ok: true, method: "already", state: cur, reason: null };
  }
  const panel = page.locator(APPEARANCE_PANEL_SEL).first();
  const slotLoc = panel.locator('button.rn-pc-custom-slot[data-look="mask"]').first();
  let clickError = null;
  await slotLoc.click({ timeout: 3_000 }).catch((e) => { clickError = String(e?.message ?? e).slice(0, 160); });
  const hit = await pollUntil(() => read(), optionReady, {
    timeoutMs, pollMs: 140, label: `${reason}:slot-mask`, log: false,
  });
  const state = hit.value ?? await read();
  // 槽位切换会重建预览 stage：最多等 10s 让其稳定（非致命，仅用于截图与后续点击稳定）
  const stageSettled = await pollUntil(() => read(), (s) => {
    const st = s?.stage ?? {};
    if (!st.present) return true;
    return !st.statusPresent && Boolean(st.backendText) && st.canvasCount > 0;
  }, { timeoutMs: 10_000, pollMs: 180, label: `${reason}:slot-stage`, log: false });
  return {
    ok: Boolean(hit.ok), method: "slot-click", state: hit.value ?? state, clickError,
    stageSettled: Boolean(stageSettled.ok),
    reason: hit.ok ? null : "mask-slot-not-selected",
  };
}

/** 读当前 mask 槽选项快照（按 label/id 归并）。 */
export async function readMaskOptions(page) {
  const s = await readAppearanceUi(page);
  const options = (s?.options ?? []).map((o) => {
    const known = MASK_LOOK_OPTIONS.find((m) => m.label === o.label) ?? null;
    return { ...o, id: known?.id ?? null, expectedLocked: known?.locked === true };
  });
  return {
    ok: Boolean(s?.panelVisible && s?.mode === "character" && options.length > 0),
    mode: s?.mode ?? null,
    selectedSlot: s?.selectedSlot ?? null,
    selectedOptions: s?.selectedOptions ?? [],
    selectedLabel: (options.find((o) => o.pressed || o.selected) ?? {}).label ?? null,
    options,
    reasons: s?.reasons ?? [],
    studioTitle: s?.studioTitle ?? "",
    state: s,
  };
}

/** 在 mask 槽按面板可访问名点击选项，轮询其进入选中态（aria-pressed 或 data-selected）。 */
export async function selectMaskOption(page, { label, reason = "select-mask", timeoutMs = 6_000 } = {}) {
  const read = () => readAppearanceUi(page);
  const before = await read();
  if (!before?.panelVisible) return { ok: false, stage: "panel", reason: "panel-not-visible", state: before };
  const panel = page.locator(APPEARANCE_PANEL_SEL).first();
  const optLoc = panel.getByRole("button", { name: label, exact: true }).first();
  let usedFallback = false;
  let clickError = null;
  if (await optLoc.count().catch(() => 0)) {
    await optLoc.click({ timeout: 3_000 }).catch((e) => { clickError = String(e?.message ?? e).slice(0, 160); });
  } else {
    const fallback = panel.locator("button.rn-pc-custom-opt", { hasText: label }).first();
    if (!(await fallback.count().catch(() => 0))) return { ok: false, stage: "pick", reason: `option-missing:${label}`, state: before };
    usedFallback = true;
    await fallback.click({ timeout: 3_000 }).catch((e) => { clickError = String(e?.message ?? e).slice(0, 160); });
  }
  const hit = await pollUntil(() => read(), (s) => Boolean(s?.panelVisible
    && (s?.options ?? []).some((o) => o.label === label && (o.pressed || o.selected))), {
    timeoutMs, pollMs: 120, label: `${reason}:option-${label}`, log: false,
  });
  const state = hit.value ?? await read();
  const opt = (state?.options ?? []).find((o) => o.label === label) ?? null;
  return {
    ok: Boolean(hit.ok), stage: hit.ok ? "done" : "wait", option: { label },
    usedFallback, clickError, state, selectedLabel: state?.selectedOptions?.[0] ?? null,
    studioTitle: state?.studioTitle ?? "", optionState: opt,
    reason: hit.ok ? null : `option-not-selected:${label}`,
  };
}

/** 点击当前视图的「应用」并按授权状态轮询（mask→lookMask/locPlayerMaskLook/storageMask；weapons 见 selectWeaponFinishAndApply）。 */
export async function applyLookAndWait(page, { expectedId, kind = "mask", reason = "apply-look", timeoutMs = 8_000 } = {}) {
  const readAuth = () => readAppearanceAuthority(page);
  const panel = page.locator(APPEARANCE_PANEL_SEL).first();
  const btn = kind === "weapons"
    ? panel.locator(".rn-pc-custom-paint .rn-pc-action").first()
    : panel.locator(".rn-pc-custom-studio .rn-pc-action").first();
  const count = await btn.count().catch(() => 0);
  if (!count) return { ok: false, stage: "apply", reason: "apply-button-missing", authority: await readAuth() };
  let clickError = null;
  await btn.click({ timeout: 3_000 }).catch((e) => { clickError = String(e?.message ?? e).slice(0, 160); });
  const pred = (a) => {
    if (!a?.ready) return false;
    if (kind === "weapons") return false;
    return a.lookMask === expectedId
      && a.locPlayerMaskLook === expectedId
      && (!a.remote || a.storageMask === expectedId);
  };
  const hit = await pollUntil(() => readAuth(), pred, {
    timeoutMs, pollMs: 140, label: `${reason}:apply-${expectedId}`, log: false,
  });
  const authority = hit.value ?? await readAuth();
  return {
    ok: Boolean(hit.ok), stage: hit.ok ? "done" : "wait", clickError, authority,
    reason: hit.ok ? null : `look-not-applied:${expectedId}（look=${authority?.lookMask ?? "无"} maskLook=${authority?.locPlayerMaskLook ?? "无"} storage=${authority?.storageMask ?? "无"}）`,
  };
}

/**
 * 断/禁用项尝试点击：对目标选项依次尝试 DOM click 与合成 click 事件（产品 listener 仅在 !btn.disabled 时选中），
 * 读取点击前后选项与当前选中项。返回 {ok, option, clicked, after, reasons}。
 */
export async function attemptOptionClick(page, { label, reason = "attempt-option" } = {}) {
  const before = await readMaskOptions(page);
  const target = before.options.find((o) => o.label === label) ?? null;
  if (!target) return { ok: false, stage: "pick", reason: `option-missing:${label}`, before };
  const attempt = await page.evaluate(({ panelSel, label }) => {
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const vis = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    };
    const panels = [...document.querySelectorAll(panelSel)];
    const panel = panels.find(vis) ?? panels[0] ?? null;
    if (!panel) return { ok: false, reason: "panel-missing" };
    const btns = [...panel.querySelectorAll("button.rn-pc-custom-opt")];
    const btn = btns.find((b) => (tx(b.querySelector(".rn-pc-custom-cap")) || tx(b)) === label) ?? null;
    if (!btn) return { ok: false, reason: "option-missing" };
    const info = {
      disabled: Boolean(btn.disabled),
      locked: btn.dataset.locked === "true",
      pressed: btn.getAttribute("aria-pressed") === "true",
      selected: btn.dataset.selected === "true",
    };
    let domClick = "ok";
    try { btn.click(); } catch (e) { domClick = String(e?.message ?? e).slice(0, 120); }
    let synthClick = "ok";
    try {
      const view = btn.ownerDocument?.defaultView ?? window;
      btn.dispatchEvent(new view.MouseEvent("click", { bubbles: true, cancelable: true }));
    } catch (e) { synthClick = String(e?.message ?? e).slice(0, 120); }
    return { ok: true, info, domClick, synthClick };
  }, { panelSel: APPEARANCE_PANEL_SEL, label }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 160) }));
  if (!attempt.ok) return { ok: false, stage: "click", reason: attempt.reason, before };
  await page.waitForTimeout(350);
  const after = await readMaskOptions(page);
  const afterOpt = after.options.find((o) => o.label === label) ?? null;
  return {
    ok: true, stage: "done", label, before, after, attemptInfo: attempt.info || null,
    domClick: attempt.domClick ?? null, synthClick: attempt.synthClick ?? null,
    optionBefore: { pressed: target.pressed, selected: target.selected, disabled: target.disabled, locked: target.locked },
    optionAfter: afterOpt ? { pressed: afterOpt.pressed, selected: afterOpt.selected, disabled: afterOpt.disabled, locked: afterOpt.locked } : null,
    selectedBefore: before.selectedLabel, selectedAfter: after.selectedLabel,
    reasons: after.reasons,
  };
}

/**
 * 用产品命令 `shop.setLook`（非 GM；与面板「应用」同命令）切换外观槽位并轮询落库（mask 额外等 maskLook）。
 * 用于 ROW-427 佩戴中切换（城内外观面板被 lookBlocked 禁止）与各 spec finally 恢复。
 */
export async function switchLookByCommand(page, { slot = "mask", id, expectedId = id, reason = "set-look", timeoutMs = 7_000 } = {}) {
  const res = await page.evaluate(({ slot, id }) => {
    const root = window.__game;
    const g = root?.link?.g ?? root;
    if (!g || typeof g.act !== "function") return { ok: false, reason: "no-game-act" };
    let ret = null;
    try { ret = g.act("shop.setLook", { slot, id }); } catch (e) { return { ok: false, reason: String(e?.message ?? e).slice(0, 160) }; }
    return { ok: ret == null, ret: ret == null ? null : String(ret).slice(0, 160) };
  }, { slot, id }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 160) }));
  if (!res.ok) return { ok: false, stage: "command", reason: `set-look-rejected:${res.reason ?? res.ret ?? "unknown"}`, command: res };
  const hit = await pollUntil(() => readAppearanceAuthority(page), (a) => {
    if (!a?.ready) return false;
    if (slot === "mask") {
      return a.lookMask === expectedId
        && a.locPlayerMaskLook === expectedId
        && (!a.remote || a.storageMask === expectedId);
    }
    return (a.look ?? {})[slot] === expectedId
      && (!a.remote || a.storageRaw === null || Boolean(a.storageRaw));
  }, { timeoutMs, pollMs: 140, label: `${reason}:look-${expectedId}`, log: false });
  const authority = hit.value ?? await readAppearanceAuthority(page);
  return {
    ok: Boolean(hit.ok), stage: hit.ok ? "done" : "wait", command: res, authority,
    reason: hit.ok ? null : `look-not-switched:${expectedId}（look=${authority?.lookMask ?? "无"} maskLook=${authority?.locPlayerMaskLook ?? "无"}）`,
  };
}

/** 用产品命令 `shop.setWeaponSkin` 回写/设置武器涂装并轮询 weaponSkins/weaponFinishes 一致（清理恢复用）。 */
export async function setWeaponSkinByCommand(page, { family, id, reason = "set-weapon-skin", timeoutMs = 7_000 } = {}) {
  const res = await page.evaluate(({ family, id }) => {
    const root = window.__game;
    const g = root?.link?.g ?? root;
    if (!g || typeof g.act !== "function") return { ok: false, reason: "no-game-act" };
    let ret = null;
    try { ret = g.act("shop.setWeaponSkin", { family, id }); } catch (e) { return { ok: false, reason: String(e?.message ?? e).slice(0, 160) }; }
    return { ok: ret == null, ret: ret == null ? null : String(ret).slice(0, 160) };
  }, { family, id }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 160) }));
  if (!res.ok) return { ok: false, stage: "command", reason: `setWeaponSkin-rejected:${res.reason ?? res.ret ?? "unknown"}`, command: res };
  const hit = await pollUntil(() => readAppearanceAuthority(page), (a) => Boolean(a?.ready
    && a.weaponSkins?.[family] === id
    && a.locPlayerWeaponFinishes?.[family] === id
    && (!a.remote || a.storageWeaponSkins?.[family] === id)), {
    timeoutMs, pollMs: 140, label: `${reason}:${family}:${id}`, log: false,
  });
  const authority = hit.value ?? await readAppearanceAuthority(page);
  return { ok: Boolean(hit.ok), stage: hit.ok ? "done" : "wait", command: res, authority, reason: hit.ok ? null : `weapon-skin-not-applied:${id}` };
}

/** 恢复面具 look 到基线（产品命令）；返回恢复结果与现状。 */
export async function restoreMaskLookToBaseline(page, { targetId, reason = "restore-mask" } = {}) {
  const cur = await readAppearanceAuthority(page);
  if (!cur?.ready) return { ok: false, skipped: true, reason: "game-not-ready", after: cur };
  if (cur.lookMask === targetId && cur.locPlayerMaskLook === targetId && (!cur.remote || cur.storageMask === targetId)) {
    return { ok: true, skipped: true, method: "already", targetId, after: cur };
  }
  const r = await switchLookByCommand(page, { slot: "mask", id: targetId, expectedId: targetId, reason });
  return { ok: r.ok, skipped: false, method: "shop.setLook", targetId, after: r.authority ?? await readAppearanceAuthority(page), reason: r.reason };
}

/**
 * 武器页：确保选中一把可涂装武器卡、点击一个涂装项并点击「应用」，轮询 weaponSkins/weaponFinishes/storage 一致。
 * 返回 finishCount/finishLabels 如实记录当前产品可用涂装数量（仅原厂涂装）。
 * 当前产品源码（customization.ts:18-20 weaponFactoryPaints slice 0,1；customizationView.ts:299-301 selected===cur → applyReason「已应用」；
 * paintMode.ts:185-199 + disabled-action-field/index.ts:111-120 把 applyReason 转为按钮禁用态）：当选中项就是当前已生效原厂涂装时，
 * 应用按钮为 disabled 且显示「已应用」，不会写 weaponSkins；此路径按 disabled+「已应用」记录 alreadyApplied，不点击、不空等落库。
 */
export async function selectWeaponFinishAndApply(page, { reason = "weapon-finish", timeoutMs = 8_000 } = {}) {
  const readUi = () => readAppearanceUi(page);
  const readAuth = () => readAppearanceAuthority(page);
  const readApplyReason = () => page.evaluate((panelSel) => {
    const vis = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && s.display !== "none" && s.visibility !== "hidden";
    };
    const panels = [...document.querySelectorAll(panelSel)];
    const panel = panels.find(vis) ?? panels[0] ?? null;
    const note = panel?.querySelector(".rn-pc-custom-paint .rn-pc-disabled-action-reason") ?? null;
    return vis(note) ? String(note.textContent || "").replace(/\s+/g, " ").trim() : "";
  }, APPEARANCE_PANEL_SEL).catch(() => "");
  const out = {
    ok: false, stage: "init", reason: null, family: null, finishLabel: null,
    finishSelected: false, finishCount: 0, finishLabels: [], before: null, after: null, notices: "", clickError: null,
    applyState: null, alreadyApplied: false, appliedVia: null,
  };
  const ui0 = await readUi();
  if (!ui0?.panelVisible || ui0?.mode !== "weapons") return { ...out, stage: "mode", reason: `mode=${ui0?.mode ?? "无"}` };
  const panel = page.locator(APPEARANCE_PANEL_SEL).first();
  let ui = ui0;
  let selectedCard = (ui.weaponCards ?? []).find((c) => c.selected && c.visible) ?? null;
  if (!selectedCard || !(ui.finishes ?? []).some((f) => f.visible)) {
    const card = (ui.weaponCards ?? []).find((c) => c.visible && !c.hasNone) ?? (ui.weaponCards ?? []).find((c) => c.visible) ?? null;
    if (!card) return { ...out, stage: "card", reason: "no-weapon-card" };
    const cardLoc = panel.locator(`button.rn-pc-custom-card[data-weapon="${card.family}"]`).first();
    if (!(await cardLoc.count().catch(() => 0))) return { ...out, stage: "card", reason: `card-missing:${card.family}` };
    await cardLoc.click({ timeout: 3_000 }).catch((e) => { out.clickError = String(e?.message ?? e).slice(0, 160); });
    const cardHit = await pollUntil(() => readUi(), (s) => Boolean(s?.panelVisible && s?.mode === "weapons"
      && (s?.weaponCards ?? []).some((c) => c.family === card.family && c.selected)
      && (s?.finishes ?? []).some((f) => f.visible)), {
      timeoutMs: 4_000, pollMs: 140, label: `${reason}:weapon-card`, log: false,
    });
    ui = cardHit.value ?? await readUi();
    selectedCard = cardHit.ok ? ((ui.weaponCards ?? []).find((c) => c.selected && c.visible) ?? null) : null;
    if (!selectedCard) return { ...out, stage: "card", reason: `card-not-selected:${card.family}`, notices: ui0.notices };
  }
  const finishes = (ui.finishes ?? []).filter((f) => f.visible && f.name);
  if (!finishes.length) return { ...out, stage: "finish", reason: "no-finish-option", family: selectedCard.family, notices: ui.notices };
  const pick = finishes.find((f) => !f.pressed && !f.selected) ?? finishes[0];
  const finishLoc = panel.locator("button.rn-pc-custom-finish").nth(pick.index);
  await finishLoc.click({ timeout: 3_000 }).catch((e) => { out.clickError = String(e?.message ?? e).slice(0, 160); });
  const finishHit = await pollUntil(() => readUi(), (s) => Boolean(s?.panelVisible && s?.mode === "weapons"
    && (s?.finishes ?? []).some((f) => f.visible && f.name === pick.name && (f.pressed || f.selected))), {
    timeoutMs: 4_000, pollMs: 120, label: `${reason}:finish-pick`, log: false,
  });
  const beforeAuth = await readAuth();
  const uiAfterPick = finishHit.value ?? await readUi();
  Object.assign(out, {
    family: selectedCard.family,
    finishLabel: pick.name,
    finishSelected: finishHit.ok === true,
    finishCount: finishes.length,
    finishLabels: finishes.map((f) => f.name),
    before: {
      weaponSkins: beforeAuth?.weaponSkins ?? null,
      weaponFinishes: beforeAuth?.locPlayerWeaponFinishes ?? null,
      storageWeaponSkins: beforeAuth?.storageWeaponSkins ?? null,
      remote: beforeAuth?.remote === true,
      externalCycle: beforeAuth?.externalCycle === true,
    },
    notices: uiAfterPick?.notices ?? ui.notices ?? "",
  });
  if (!finishHit.ok) return { ...out, stage: "finish", reason: `finish-not-selected:${pick.name}` };
  const applyBtn = panel.locator(".rn-pc-custom-paint .rn-pc-action").first();
  if (!(await applyBtn.count().catch(() => 0))) return { ...out, stage: "apply", reason: "apply-button-missing" };
  const applyReason = await readApplyReason();
  const applyState = uiAfterPick?.apply ?? null;
  out.applyState = {
    present: applyState?.present === true,
    disabled: applyState?.disabled === true,
    visible: applyState?.visible === true,
    label: applyState?.label ?? "",
    reason: applyReason,
  };
  out.alreadyApplied = out.applyState.disabled && /已应用|Applied/i.test(applyReason);
  const readAfter = (authority) => {
    const afterId = authority?.weaponSkins?.[selectedCard.family] ?? null;
    const afterFin = authority?.locPlayerWeaponFinishes?.[selectedCard.family] ?? null;
    const afterStorage = authority?.storageWeaponSkins?.[selectedCard.family] ?? null;
    return {
      afterId, afterFin, afterStorage,
      after: {
        weaponSkins: authority?.weaponSkins ?? null,
        weaponFinishes: authority?.locPlayerWeaponFinishes ?? null,
        storageWeaponSkins: authority?.storageWeaponSkins ?? null,
        appliedId: afterId,
        finishMatches: afterFin === afterId,
        storageMatches: !authority?.remote || afterStorage === afterId,
        remote: authority?.remote === true,
        externalCycle: authority?.externalCycle === true,
        notices: uiAfterPick?.notices ?? "",
      },
      finishMatches: afterFin === afterId,
      storageMatches: !authority?.remote || afterStorage === afterId,
    };
  };
  if (out.alreadyApplied) {
    const authority = await readAuth();
    const state = readAfter(authority);
    const ok = Boolean(authority?.ready && state.finishMatches && state.storageMatches);
    out.after = state.after;
    out.appliedVia = "already-applied-default";
    out.ok = ok;
    out.stage = ok ? "done" : "apply";
    out.reason = ok ? null : `weapon-finish-default-not-effective（id=${state.afterId ?? "无"} fin=${state.afterFin ?? "无"} storage=${state.afterStorage ?? "无"}）`;
    return out;
  }
  let applyClickError = null;
  await applyBtn.click({ timeout: 3_000 }).catch((e) => { applyClickError = String(e?.message ?? e).slice(0, 160); });
  const hit = await pollUntil(() => readAuth(), (a) => Boolean(a?.ready
    && a.weaponSkins?.[selectedCard.family]
    && a.locPlayerWeaponFinishes?.[selectedCard.family] === a.weaponSkins?.[selectedCard.family]
    && (!a.remote || a.storageWeaponSkins?.[selectedCard.family] === a.weaponSkins?.[selectedCard.family])), {
    timeoutMs, pollMs: 140, label: `${reason}:apply-weapon-${selectedCard.family}`, log: false,
  });
  const authority = hit.value ?? await readAuth();
  const state = readAfter(authority);
  const ok = Boolean(hit.ok && authority?.ready && state.afterId && state.finishMatches && state.storageMatches);
  out.after = state.after;
  out.appliedVia = "click-apply";
  out.ok = ok;
  out.stage = ok ? "done" : "apply";
  out.reason = ok ? null : `weapon-finish-not-applied（id=${state.afterId ?? "无"} fin=${state.afterFin ?? "无"} storage=${state.afterStorage ?? "无"} click=${applyClickError ?? "ok"}）`;
  return out;
}

/** 按 T 戴面具（act + holdKey，aliveProbe:false）；返回 {ok, reason}。 */
export async function pressMaskKey(page, { reason = "mask-key" } = {}) {
  try {
    await act(page, async () => { await holdKey(page, "t", 300); }, { reason, aliveProbe: false });
    return { ok: true, reason: null };
  } catch (e) {
    return { ok: false, reason: String(e?.message ?? e).slice(0, 160) };
  }
}

/**
 * 整页刷新（等价 F5；CDP 渲染进程不处理浏览器级 F5）并用产品就绪门等场景续档：
 * page.reload → waitSceneReady(locId)（内含 main-menu-recover / map-retravel / 加载卡住自愈）→ waitPendingClear。
 */
export async function reloadAndResumeScene(page, { locId, why = "reload", testInfo = null } = {}) {
  const before = await readAppearanceAuthority(page);
  let reloadError = null;
  try {
    await page.reload({ waitUntil: "domcontentloaded", timeout: 30_000 });
  } catch (e) {
    reloadError = String(e?.message ?? e).slice(0, 160);
  }
  let ready = null;
  try {
    ready = await waitSceneReady(page, { locId, stableMs: 800, testInfo, pollMs: 800 });
  } catch (e) {
    ready = { ready: false, reasons: [`wait-error:${String(e?.message ?? e).slice(0, 120)}`] };
  }
  let pend = { ok: false, last: { reasons: ["scene-not-ready"] } };
  if (ready?.ready === true) {
    pend = await waitPendingClear(page, { testInfo, reason: `${why}:after-reload` })
      .catch((e) => ({ ok: false, last: { reasons: [String(e?.message ?? e).slice(0, 120)] } }));
  }
  const after = await readAppearanceAuthority(page);
  const ok = !reloadError && ready?.ready === true && pend?.ok !== false;
  return {
    ok, reloadError,
    ready: { ready: ready?.ready === true, reasons: ready?.reasons ?? [], ms: ready?.ms ?? null },
    pending: { ok: pend?.ok !== false, reasons: pend?.last?.reasons ?? [] },
    before, after,
    reason: ok ? null : (reloadError ?? `scene-not-ready:${(ready?.reasons ?? []).join(",")}`),
  };
}

/** 关闭外观面板并清 ESC 菜单（复用 b11-dev-b11-01#closeSkinsPanel）。 */
export async function closeAppearancePanel(page, { reason = "appearance-cleanup" } = {}) {
  return closeSkinsPanel(page, { reason });
}

export default {
  APPEARANCE_STORAGE_KEY,
  DEFAULT_MASK_BY_SEX,
  MASK_LOOK_OPTIONS,
  readAppearanceAuthority,
  effectiveMaskId,
  readAppearanceUi,
  openAppearancePanel,
  selectSkinsTab,
  ensureMaskSlot,
  readMaskOptions,
  selectMaskOption,
  applyLookAndWait,
  attemptOptionClick,
  switchLookByCommand,
  setWeaponSkinByCommand,
  restoreMaskLookToBaseline,
  selectWeaponFinishAndApply,
  pressMaskKey,
  reloadAndResumeScene,
  closeAppearancePanel,
};
