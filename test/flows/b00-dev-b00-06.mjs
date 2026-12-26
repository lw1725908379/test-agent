/**
 * b00-dev-b00-06：ROW-476 游客→红名容器权限 / 备用键戴面具能力 flow（DEV-B00-06 独占）。
 *
 * 复用现有链：loot-interact（listCityLootTargets/prepareCityLootStand/readLootMenu）、mask（readMaskState/waitMaskUp/waitActionGone）、
 * multi-option（readMenuModel/readMenuPrompt/closeLootIfOpen）、loot-state（readLootState）、b01-dev-b01-06（键位表 UI/捕获/冲突确认/基线恢复）。
 *
 * 产品契约（D:\codes\redname，只读）：
 * - 平民对 open_search 商店容器：`roleBlockFor` 返回 NOTICE.becomeCriminal（city/studioLootRules.ts:882-891，notices.ts:8）；
 *   菜单 option.blocked = 该提示（studioStandardMenu:1663+）；begin 同判拒绝。
 * - 红名后同一容器 option.blocked 为空；按 E 走搜索动作并打开容器窗口（[data-rn-component="container-window-view"]，box key `city:<id>`）。
 * - 面具键位：controls.ts:79-80 `maskUp=KeyT`、`mask=备用键` 默认 ""；`city.ts:118-126` 注册 `maskUp`/`mask` 同样调
 *   `player.becomeCriminal`；`shoulder=KeyX`（controls.ts:70）。因此旧 CSV「按 X 备用键」需通过产品设置 UI 把备用键 `mask`
 *   绑定为 X（与 shoulder 冲突时确认重置）后再验证「备用键同样生效」，收尾恢复键位基线。
 */
import fs from "node:fs";
import path from "node:path";
import { pollUntil } from "./poll.mjs";
import { listCityLootTargets, readLootMenu } from "./loot-interact.mjs";
import { closeLootIfOpen } from "./multi-option.mjs";
import {
  readKeymapState, openSettingsControls, startKeyCapture, capturePress,
  confirmConflictReset, closeSettings, applyKeymapBaseline, KEYMAP_STORE_KEY,
} from "./b01-dev-b01-06.mjs";

export const SHOP_ZONE_TYPES = Object.freeze([
  "convenience", "electronics", "jewelry", "pharmacy", "gearshop",
  "cafe", "coffee", "burger", "bar", "club", "gas",
]);

const PRODUCT_LOOT_BP = path.resolve(import.meta.dirname, "../../..", "redname", "shared", "dictionaries", "loot-blueprints.json");
let bpCache = null;

/** 读产品 loot-blueprints 字典（只读）：id → blueprint（筛 category=open_search 的简单可搜索容器）。 */
export function loadLootBlueprints() {
  if (bpCache) return bpCache;
  try {
    const raw = JSON.parse(fs.readFileSync(PRODUCT_LOOT_BP, "utf8"));
    const list = Array.isArray(raw?.items) ? raw.items : Object.values(raw?.items ?? {});
    bpCache = new Map(list.filter((x) => x?.id).map((x) => [x.id, x]));
  } catch {
    bpCache = new Map();
  }
  return bpCache;
}

/**
 * 运行时枚举「商店类 zone 内、blueprint category=open_search」的 city_container 候选（不写死 id/坐标）。
 * 返回字段：id/label/zone/zoneType/zoneName/blueprintId/x/y/z/radius/live/enabled/hidden。
 */
export async function listSimpleShopContainers(page) {
  const targets = await listCityLootTargets(page, ["city_container"]);
  const zones = await page.evaluate(() => {
    const l = window.__game?.loc;
    const out = {};
    for (const z of l?.def?.zones ?? []) {
      if (!z?.id) continue;
      out[z.id] = { id: z.id, name: z.name ?? null, type: z.type ?? null, kind: z.kind ?? null, parent: z.parent ?? null };
    }
    return out;
  }).catch(() => ({}));
  const bp = loadLootBlueprints();
  return (targets ?? [])
    .filter((t) => t && t.enabled !== false && t.hidden !== true)
    .map((t) => {
      const blueprintId = t.blueprintId ?? t.data?.blueprintId ?? null;
      const zone = t.zone ? zones[t.zone] ?? null : null;
      return {
        ...t, blueprintId,
        zoneType: zone?.type ?? null,
        zoneName: zone?.name ?? null,
        blueprintCategory: blueprintId ? bp.get(blueprintId)?.category ?? null : null,
      };
    })
    .filter((t) => t.blueprintCategory === "open_search" && SHOP_ZONE_TYPES.includes(t.zoneType))
    .sort((a, b) => (Number(Boolean(b.live)) - Number(Boolean(a.live)))
      || (Math.hypot((a.x ?? 0) - 0, (a.z ?? 0) - 0) - Math.hypot((b.x ?? 0), (b.z ?? 0))));
}

/** 读容器菜单产品模型 + DOM（option id/text/blocked/missingTool + DOM disabled）；DOM 渲染滞后模型时轮询等待，无 data-action 时按 option 文本兜底匹配。 */
export async function readContainerMenuState(page, containerId) {
  let menu = await readLootMenu(page, containerId);
  let modelOpt = menu.model?.options?.[0] ?? null;
  let domOpts = menu.dom?.options ?? [];
  const deadline = Date.now() + 1_500;
  while (modelOpt && !domOpts.length && Date.now() < deadline) {
    await page.waitForTimeout(100);
    menu = await readLootMenu(page, containerId);
    modelOpt = menu.model?.options?.[0] ?? null;
    domOpts = menu.dom?.options ?? [];
  }
  if (modelOpt && !domOpts.length) {
    const probe = await page.evaluate(() => {
      return {
        semanticMenu: document.querySelectorAll('[data-rn-component=interaction-menu]').length,
        pcInteraction: document.querySelectorAll('.rn-pc-interaction').length,
        hudPromptOn: document.querySelectorAll('.hud-prompt.on').length,
        worldOption: document.querySelectorAll('.world-menu-option').length,
        pcOption: document.querySelectorAll('.rn-pc-interaction-option').length,
        dataAction: document.querySelectorAll('[data-action]').length,
        blockedTipVisible: document.body.innerText.includes('必须先戴面具成为红名劫匪'),
      };
    });
    console.log('[ROW476-DOM-PROBE]', JSON.stringify(probe));
  }
  // Mobile PC 方案把被阻断选项渲染为 scene-interact 行（.rn-si-item / data-state=locked / aria-disabled=true，
  // ui-mobile/hud.ts:427 sceneStateFor 对 blocked 返回 locked，item.ts:217-228 落到 DOM）；旧菜单选择器读不到时按新结构读。
  if (modelOpt && !domOpts.length) {
    const sceneOpts = await page.evaluate(() => {
      const items = [...document.querySelectorAll('[data-hud="scene-interact"] .rn-si-item, .rn-si-stack .rn-si-item')];
      return items.map((el) => ({
        text: (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim(),
        action: el.getAttribute('data-option-id') || el.getAttribute('data-action') || '',
        disabled: el.getAttribute('data-state') === 'locked'
          || el.getAttribute('aria-disabled') === 'true'
          || el.classList.contains('is-locked'),
      }));
    }).catch(() => []);
    console.log('[ROW476-SCENE-INTERACT]', JSON.stringify(sceneOpts));
    if (sceneOpts.length) domOpts = sceneOpts;
  }
  const domOpt = modelOpt?.id
    ? domOpts.find((o) => o.action && o.action === modelOpt.id)
      ?? domOpts.find((o) => String(o.text ?? '').includes(String(modelOpt.text ?? ''))) ?? null
    : domOpts[0] ?? null;
  return {
    ok: Boolean(menu.model && modelOpt),
    title: menu.title ?? "",
    modelTitle: menu.model?.title ?? "",
    option: modelOpt
      ? {
        id: modelOpt.id ?? null,
        text: String(modelOpt.text ?? ""),
        blocked: modelOpt.blocked == null ? null : String(modelOpt.blocked),
        missingTool: modelOpt.missingTool === true,
      }
      : null,
    options: (menu.model?.options ?? []).map((o) => ({ id: o.id ?? null, text: String(o.text ?? ""), blocked: o.blocked ?? null, missingTool: o.missingTool === true })),
    domOpen: menu.dom?.open === true,
    domOption: domOpt
      ? { text: String(domOpt.text ?? ""), action: domOpt.action ?? null, disabled: domOpt.disabled === true, selected: domOpt.selected === true }
      : null,
    domOptions: domOpts,
    visible: menu.visible === true,
    menu,
  };
}

/** 读容器运行时状态 + 容器窗口/box 是否打开（只读）。 */
export async function readContainerGameState(page, containerId) {
  return page.evaluate((id) => {
    const g = window.__game?.link?.g ?? window.__game;
    const l = g?.loc;
    const it = l?.getInter?.(id) ?? (Array.isArray(l?.inter) ? l.inter.find((o) => o.id === id) : null) ?? null;
    const root = document.querySelector('[data-rn-component="container-window-view"]');
    const vis = (el) => {
      if (!el) return false;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return false;
      const r = el.getBoundingClientRect();
      return r.width > 2 && r.height > 2;
    };
    const box = g?.mirrorBox ?? null;
    return {
      found: Boolean(it),
      itemOpened: it?.data?.opened === true,
      itemLooted: it?.data?.looted === true,
      itemUnlocked: it?.data?.unlocked === true,
      boxKey: box?.key ?? null,
      boxPending: Number.isFinite(Number(box?.pending)) ? Number(box.pending) : null,
      containerRootVisible: vis(root),
      lootOpen: Boolean(root && vis(root)),
      panelIds: [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel),
    };
  }, containerId).catch(() => null);
}

/** 容器是否已打开（box key 命中 / 容器窗口可见；不单靠 data.opened 防历史残留误判）。 */
export function containerIsOpen(state, containerId) {
  if (!state) return false;
  if (state.boxKey && (state.boxKey === `city:${containerId}` || state.boxKey.endsWith(`:${containerId}`))) return true;
  return state.containerRootVisible === true || state.lootOpen === true;
}

/** 轮询到容器打开（状态驱动）；超时返回 last 供 skip 归因。 */
export async function waitContainerOpened(page, containerId, { timeoutMs = 10_000, pollMs = 150 } = {}) {
  const res = await pollUntil(
    () => readContainerGameState(page, containerId),
    (s) => containerIsOpen(s, containerId),
    { timeoutMs, pollMs, label: `container-open-${containerId}` },
  );
  return { ok: res.ok, state: res.last ?? (await readContainerGameState(page, containerId)), ms: res.ms };
}

/** 关闭容器面板并返回是否已关。 */
export async function closeContainerPanel(page) {
  const closed = await closeLootIfOpen(page).catch(() => false);
  return { ok: closed !== false, state: await readContainerGameState(page, null) };
}

/** 读运行时面具相关键位（maskUp / mask 备用键 / shoulder）与原始覆盖。 */
export async function readMaskKeyBindings(page) {
  const st = await readKeymapState(page);
  const row = (id) => (st?.rows ?? []).find((r) => r.id === id) ?? null;
  return {
    raw: st?.overridesRaw ?? null,
    overrides: { ...(st?.overrides ?? {}) },
    settingsVisible: st?.settingsVisible === true,
    maskUp: { cap: row("maskUp")?.keyCap ?? null, unbound: row("maskUp")?.unbound === true, code: (st?.overrides ?? {}).maskUp ?? (row("maskUp")?.keyCap === "T" ? "KeyT" : null) },
    mask: { cap: row("mask")?.keyCap ?? null, unbound: row("mask")?.unbound === true, code: (st?.overrides ?? {}).mask ?? "" },
    shoulder: { cap: row("shoulder")?.keyCap ?? null, unbound: row("shoulder")?.unbound === true, code: (st?.overrides ?? {}).shoulder ?? (row("shoulder")?.keyCap === "X" ? "KeyX" : null) },
  };
}

/**
 * 通过产品设置 UI 把备用面具键 `mask` 绑定为 X：
 * - 打开设置-控制页；点击 mask 行进入捕获；按 x；
 * - 若 x 已分配给 shoulder（默认 KeyX）会弹冲突 confirmDialog → 点「重置」；否则直接生效；
 * - 轮询 overrides.mask==="KeyX" 且 mask 行键帽 X，再关闭设置。
 */
export async function bindBackupMaskToX(page, { test, testInfo, reason = "ROW-476-bind-mask-x" } = {}) {
  const before = await readMaskKeyBindings(page);
  if (before.mask.code === "KeyX" && before.mask.cap === "X") {
    return { ok: true, already: true, before, after: before, conflict: false };
  }
  const opened = await openSettingsControls(page, { test, testInfo, reason });
  if (!opened.ok) return { ok: false, stage: "open-settings", reason: opened.reason ?? "settings-open-failed", before, state: opened.state };
  const started = await startKeyCapture(page, "mask");
  if (!started.ok) return { ok: false, stage: "capture-start", reason: started.reason ?? "capture-not-started", before, state: started.state };
  const pressed = await capturePress(page, "mask", "x");
  const afterPress = await pollUntil(
    () => readKeymapState(page),
    (s) => Boolean(s && (s.confirm.visible || (s.overrides || {}).mask === "KeyX")),
    { timeoutMs: 1_500, pollMs: 100, log: false, label: "mask-x-conflict-or-bound" },
  );
  let st = afterPress.last ?? pressed.state ?? (await readKeymapState(page));
  const conflict = Boolean(st?.confirm?.visible);
  let confirmInfo = null;
  if (conflict) {
    confirmInfo = { title: st.confirm.title ?? "", lines: st.confirm.lines ?? [], buttons: st.confirm.buttons ?? [] };
    const confirmed = await confirmConflictReset(page);
    if (!confirmed.ok) return { ok: false, stage: "confirm-reset", reason: "confirm-dialog-not-closed", before, state: confirmed.state, conflict: confirmInfo };
    st = confirmed.state ?? (await readKeymapState(page));
  }
  const bound = await pollUntil(
    () => readKeymapState(page),
    (s) => Boolean(s && (s.overrides || {}).mask === "KeyX" && (s.rows ?? []).some((r) => r.id === "mask" && !r.capturing)),
    { timeoutMs: 3_000, pollMs: 100, label: "mask-bound-KeyX" },
  );
  const closed = await closeSettings(page);
  const after = await readMaskKeyBindings(page);
  return {
    ok: bound.ok && bound.last?.confirm?.visible !== true,
    already: false, conflict, confirmInfo, bound: bound.ok, closed: closed.ok,
    before, after, state: bound.last ?? (await readKeymapState(page)),
    reason: bound.ok ? null : "override-not-KeyX",
  };
}

/** 恢复键位基线（含设置已关时重开；基线为 null 且覆盖为空时移除遗留 `{}`）。 */
export async function restoreKeymapBaseline(page, baselineRaw, { test, testInfo, reason = "ROW-476-key-restore" } = {}) {
  const cur = await readKeymapState(page);
  if (!cur) return { ok: false, reason: "keymap-state-unavailable" };
  if (cur.overridesRaw === baselineRaw) {
    return { ok: true, skipped: "already-baseline", rawBefore: cur.overridesRaw, rawAfter: cur.overridesRaw };
  }
  const emptyDefault = baselineRaw === null
    && Object.keys(cur.overrides ?? {}).length === 0
    && cur.overridesRaw !== null;
  if (emptyDefault) {
    await page.evaluate((key) => {
      try { localStorage.removeItem(key); } catch { /* ignore */ }
    }, KEYMAP_STORE_KEY).catch(() => undefined);
    const after = await readKeymapState(page);
    return { ok: after?.overridesRaw === null, via: "remove-empty-overrides", rawBefore: cur.overridesRaw, rawAfter: after?.overridesRaw ?? null };
  }
  let st = cur;
  if (!cur.settingsVisible) {
    const reopened = await openSettingsControls(page, { test, testInfo, reason }).catch(() => ({ ok: false }));
    if (!reopened.ok) return { ok: false, reason: "settings-reopen-failed", rawBefore: cur.overridesRaw };
    st = reopened.state ?? (await readKeymapState(page));
  }
  const applied = await applyKeymapBaseline(page, baselineRaw).catch((err) => ({ ok: false, error: String(err?.message ?? err).slice(0, 120) }));
  await closeSettings(page).catch(() => undefined);
  let rawAfter = applied?.rawAfter ?? (await readKeymapState(page))?.overridesRaw ?? null;
  let fallback = null;
  if (rawAfter !== baselineRaw) {
    await page.evaluate((cfg) => {
      try {
        if (cfg.raw === null) localStorage.removeItem(cfg.key);
        else localStorage.setItem(cfg.key, cfg.raw);
      } catch { /* ignore */ }
    }, { key: KEYMAP_STORE_KEY, raw: baselineRaw }).catch(() => undefined);
    rawAfter = (await readKeymapState(page))?.overridesRaw ?? null;
    fallback = "localStorage-only(restart-page-for-runtime-keymap)";
  }
  return {
    ok: rawAfter === baselineRaw, applied: applied?.applied ?? [], skipped: applied?.skipped ?? [],
    rawBefore: cur.overridesRaw, rawAfter, fallback, error: applied?.error ?? null,
  };
}
