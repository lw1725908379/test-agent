/**
 * input：动作有效性用例（ROW-040 系列）的状态读取与动作执行。
 *
 * 判据全部取产品权威状态（只读）：
 * - 移动：loc.player.x/z/y、vx/vy/vz、sprinting、crouched、grounded、swimming、vehicle
 * - 持枪：loc.player.weapons / active
 * - 镜头：__view.yaw、__view.footCamera.mode、document.pointerLockElement
 * - 反馈：.hud-toasts 最后一条、.panels 面板栈
 *
 * 持枪走 GM（用户明确要求，仅用于动作有效性校验，不用于其它 case）：
 * gm.giveItem(itemId, 1) → gm.equipWeapon(itemId)，实测后 activeWeapon 变为 itemId、footCamera 变 ArmedVCam。
 */
import { getViewportSize } from "./identity.mjs";
import { dismissSafe } from "./ui-semantics.mjs";

export const ACTION_STATE_KEYS = [
  "x", "z", "y", "vx", "vy", "vz", "sprinting", "crouched", "grounded", "swimming", "inCar",
  "yaw", "armed", "activeWeapon", "active", "viewYaw", "camY", "footCam", "pointerLock", "panels", "lastToast", "focus",
];

/** 读动作相关状态；导航期返回 null。 */
export async function readActionState(page) {
  try {
    return await page.evaluate(() => {
      const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
      const g = window.__game;
      const pl = g?.loc?.player;
      const toasts = [...document.querySelectorAll(".hud-toasts *")].map((e) => tx(e)).filter(Boolean);
      return {
        x: pl ? Number(pl.x) : null,
        z: pl ? Number(pl.z) : null,
        y: pl ? Number(pl.y) : null,
        vx: pl ? Number(pl.vx ?? 0) : null,
        vy: pl ? Number(pl.vy ?? 0) : null,
        vz: pl ? Number(pl.vz ?? 0) : null,
        sprinting: Boolean(pl?.sprinting),
        crouched: Boolean(pl?.crouched),
        grounded: pl?.grounded ?? null,
        swimming: Boolean(pl?.swimming),
        inCar: Boolean(pl?.vehicle),
        yaw: pl ? Number(pl.yaw ?? 0) : null,
        armed: Boolean((pl?.weapons ?? []).some((w) => w)),
        activeWeapon: pl && pl.active >= 0 ? pl.weapons?.[pl.active]?.id ?? null : null,
        active: pl ? Number(pl.active ?? -1) : null,
        viewYaw: Number.isFinite(window.__view?.yaw) ? Number(window.__view.yaw) : null,
        camY: Number.isFinite(window.__view?.camera?.position?.y) ? Number(window.__view.camera.position.y) : null,
        footCam: window.__view?.footCamera?.mode ?? null,
        pointerLock: Boolean(document.pointerLockElement),
        panels: [...document.querySelectorAll(".panels > *")].map((e) => String(e.className)),
        lastToast: toasts.at(-1) ?? "",
        focus: document.hasFocus(),
      };
    });
  } catch {
    return null;
  }
}

export function assertActionStateShape(state, expect, label = "action") {
  for (const key of ACTION_STATE_KEYS) {
    expect(state, `[state-shape] ${label} 缺少字段 ${key}（readActionState 契约）`).toHaveProperty(key);
  }
}

/** 按住键 ms 毫秒后松开（finally 保证不卡键）。 */
export async function holdKey(page, key, ms) {
  await page.keyboard.down(key);
  try {
    await page.waitForTimeout(ms);
  } finally {
    await page.keyboard.up(key);
  }
  await page.waitForTimeout(200);
}

/**
 * 读遮挡状态：系统/暂停层、面板栈、UI 面板、世界菜单，以及视口中心 topmost 元素。
 * ESC 语义（产品）：先关顶层面板，**无面板时按 ESC 会打开系统面板** → 面板栈为空时绝不能按 ESC。
 */
export async function readOcclusion(page) {
  return page.evaluate(() => {
    const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const overlays = [...document.querySelectorAll(".layout-overlay")].filter(vis).map((e) => String(e.className || "").slice(0, 60));
    const panels = [...document.querySelectorAll(".panels > *")].filter(vis).length;
    const uiPanels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).length;
    const prompt = Boolean(document.querySelector('[data-rn-component="interaction-menu"], .hud-prompt.on'));
    // 只有「带选项的世界菜单」才吞输入；单纯交互提示（如站在 NPC 旁）不算遮挡。
    // 优先读产品运行时菜单（__loop.input.interaction），DOM 语义根仅兜底。
    const runtimeMenu = window.__loop?.input?.interaction ?? window.__loop?.hud?.interaction?.menu ?? null;
    const promptMenu = Boolean(runtimeMenu && Array.isArray(runtimeMenu.options) && runtimeMenu.options.length > 0)
      || Boolean(document.querySelector('[data-rn-component="interaction-menu"] [data-action], .hud-prompt.on .world-menu-option'));
    // F8「记问题」浮层是 <dialog>，会捕获焦点/键盘（WASD 不到游戏）→ 必须当遮挡清掉
    const issueOverlay = [...document.querySelectorAll("dialog.issue-overlay, .issue-overlay")].some(vis);
    // 顶号/封禁阻断：唯一动作是登出，不能按 ESC/点普通关闭；由 clearOcclusion 直接返回 session-kicked
    const sessionEl = [...document.querySelectorAll('[data-rn-component="account-ban-modal"]')].find(vis);
    const sessionModal = Boolean(sessionEl);
    const sessionTitle = sessionEl?.querySelector(".rn-pc-abm-title")?.textContent?.trim() ?? null;
    const sessionBody = sessionEl?.querySelector(".rn-pc-abm-body")?.textContent?.trim() ?? null;
    // 州地图是正常 UI，不是遮挡：ESC/关闭会反复开关地图
    const view = window.__game?.link?.view;
    const bodyText = (document.body?.innerText || "").replace(/\s+/g, " ");
    const rmEl = document.querySelector('[data-rn-component="realm-map-view"]');
    const rmVis = Boolean(rmEl && rmEl.getBoundingClientRect().width > 2 && rmEl.getBoundingClientRect().height > 2);
    const stateMap = !window.__game?.loc?.def?.id
      && (view?.scene === "map" || rmVis || (/碧浪角/.test(bodyText) && /迈阿密海滨特区/.test(bodyText)));
    const top = document.elementFromPoint(Math.round(innerWidth / 2), Math.round(innerHeight / 2));
    return {
      overlays, panels, uiPanels, prompt, promptMenu, issueOverlay,
      sessionModal, sessionTitle, sessionBody, stateMap,
      centerTop: top ? { tag: top.tagName, id: top.id || null, cls: String(top.className || "").slice(0, 60) } : null,
      blocked: overlays.length > 0 || panels > 0 || uiPanels > 0 || promptMenu || issueOverlay || sessionModal || stateMap,
    };
  }).catch(() => ({ overlays: [], panels: 0, uiPanels: 0, prompt: false, centerTop: null, blocked: false, error: true }));
}

/** 用产品面板 API 关掉可见 UI 面板（talk/inventory 等），避免 ESC 反而打开系统菜单。 */
async function closeUiPanels(page) {
  return page.evaluate(() => {
    const p = window.__panels;
    if (!p?.close) return { closed: 0, ids: [] };
    const ids = [...document.querySelectorAll("#ui .panel[data-panel]")]
      .filter((e) => e.offsetParent !== null)
      .map((e) => e.dataset.panel);
    let closed = 0;
    for (const id of ids) {
      try { p.close(id); closed += 1; } catch { /* 单个面板关闭失败不影响其它 */ }
    }
    return { closed, ids };
  }).catch(() => ({ closed: 0, ids: [] }));
}

/** 统一清遮挡：面板/遮罩/世界菜单都处理；**没有遮挡时绝不按 ESC**。 */
export async function clearOcclusion(page, { maxRounds = 8, allowPromptMenu = false, keepPanels = false } = {}) {
  const started = Date.now();
  const log = [];
  for (let i = 0; i < maxRounds; i += 1) {
    const occ = await readOcclusion(page);
    if (!occ.blocked) return { ok: true, rounds: i, log, last: occ, ms: Date.now() - started };
    // keepPanels：交互需要保持产品面板/容器持有（如后备箱 box）时不关闭 UI 面板，只放行无其他遮挡的场景。
    const nonPanelOverlays = (occ.overlays || []).filter((c) => !/\bpanel\b/.test(String(c)) && !/\btone-/.test(String(c)));
    if (keepPanels && (occ.uiPanels > 0 || occ.panels > 0) && nonPanelOverlays.length === 0 && !occ.issueOverlay && !occ.sessionModal && !occ.stateMap
        && (!occ.promptMenu || allowPromptMenu)) {
      return { ok: true, rounds: i, log, last: occ, keptPanels: true, promptMenu: occ.promptMenu === true, ms: Date.now() - started };
    }
    // 顶号/封禁阻断：ESC/点关闭都无效，唯一动作是登出；直接抛给上层 skip/重登，不空转
    if (occ.sessionModal) {
      return { ok: false, rounds: i, log, last: occ, reason: "session-kicked", needsHuman: true, ms: Date.now() - started };
    }
    // 州地图是正常 UI：ESC 会反复开关地图，直接返回让上层 skip/切图
    if (occ.stateMap) {
      return { ok: false, rounds: i, log, last: occ, reason: "state-map", needsHuman: true, ms: Date.now() - started };
    }
    // F8「记问题」浮层：点「返回游戏」关闭（不要点主按钮「打开问题上报页」）
    if (occ.issueOverlay) {
      const back = page.getByRole("button", { name: "返回游戏" }).first();
      if (await back.count().catch(() => 0)) {
        await back.click({ force: true, timeout: 2_000 }).catch(() => undefined);
        log.push({ round: i, action: "click-issue-back" });
      } else {
        await page.keyboard.press("Escape").catch(() => undefined);
        log.push({ round: i, action: "escape-issue" });
      }
      await page.waitForTimeout(250);
      continue;
    }
    // UI 面板（dialogue/inventory…）用产品 API 关，ESC 可能反而打开系统菜单导致 1→2
    if (occ.uiPanels > 0) {
      const c = await closeUiPanels(page);
      if (c.closed) {
        log.push({ round: i, action: "close-ui-panels", ids: c.ids });
        await page.waitForTimeout(300);
        continue;
      }
    }
    // 统一对话框策略：破坏性确认只取消、ESC 菜单点产品关闭、告知框点关闭（不盲按 ESC）
    const common = await dismissSafe(page).catch(() => ({ handled: false }));
    if (common.handled) {
      log.push({ round: i, action: common.action });
      await page.waitForTimeout(300);
      continue;
    }
    // 世界菜单（站在 NPC/交互物旁自动弹出）：ESC 会「关菜单 + 开系统面板」，再 ESC 又弹回菜单 → 死循环。
    // 因此：允许时直接放行（并跳过 W 活性探测）；不允许时快速返回，由调用方 skip。
    const onlyPrompt = occ.promptMenu && occ.overlays.length === 0 && occ.panels === 0 && occ.uiPanels === 0;
    if (onlyPrompt) {
      return {
        ok: allowPromptMenu, rounds: i, log, last: occ,
        promptMenu: true, reason: allowPromptMenu ? null : "prompt-menu", ms: Date.now() - started,
      };
    }
    // 有可见关闭按钮就点按钮（系统面板 tone-system 也适用），没有再按 ESC。
    // ESC 语义（实测）：关掉当前层后「面板栈为空」会**打开系统面板** → 优先点按钮。
    if (occ.panels > 0 || occ.uiPanels > 0 || occ.overlays.length > 0) {
      const close = page.locator(".esc-close:visible").first();
      if (await close.count().catch(() => 0)) {
        await close.click({ force: true, timeout: 2_000 }).catch(() => undefined);
        log.push({ round: i, action: "click-esc-close" });
      } else {
        await page.keyboard.press("Escape").catch(() => undefined);
        log.push({ round: i, action: occ.overlays.length > 0 ? "escape-overlay" : "escape-panel" });
      }
    }
    await page.waitForTimeout(450);
  }
  const last = await readOcclusion(page);
  return { ok: !last.blocked, rounds: maxRounds, log, last, ms: Date.now() - started, reason: last.blocked ? "still-blocked" : null };
}

/**
 * 取指针锁（不写死坐标）。点击前校验：无遮挡 + 中心点 topmost 是 canvas。
 * 返回 { ok, reason: occluded|center-not-canvas|lock-not-granted|null, detail }。
 */
export async function acquirePointerLock(page, { retries = 3, gapMs = 600 } = {}) {
  const started = Date.now();
  let last = null;
  // 指针锁要求文档有焦点：跑测链里窗口可能被 CDP/失焦实验弄到后台，先置前再点
  await page.bringToFront().catch(() => {});
  const already = await page.evaluate(() => Boolean(document.pointerLockElement)).catch(() => false);
  if (already) return { ok: true, reason: null, already: true, ms: Date.now() - started, tries: 0 };
  for (let i = 0; i < Math.max(1, retries); i += 1) {
    const occ = await readOcclusion(page);
    if (occ.blocked) {
      last = { ok: false, reason: "occluded", detail: occ, ms: Date.now() - started };
      await page.waitForTimeout(gapMs);
      continue;
    }
    if (!occ.centerTop || occ.centerTop.tag !== "CANVAS") {
      last = { ok: false, reason: "center-not-canvas", detail: occ, ms: Date.now() - started };
      await page.waitForTimeout(gapMs);
      continue;
    }
    const vp = await getViewportSize(page);
    await page.mouse.click(Math.round(vp.w / 2), Math.round(vp.h / 2));
    await page.waitForTimeout(400);
    const lock = await page.evaluate(() => { return Boolean(document.pointerLockElement); }).catch(() => false);
    if (lock) return { ok: true, reason: null, detail: occ, ms: Date.now() - started, tries: i + 1 };
    last = { ok: false, reason: "lock-not-granted", detail: occ, ms: Date.now() - started };
    await page.waitForTimeout(gapMs);
  }
  // 刚 GM 发枪/切枪时首击可能被装备动画或 toast 吃掉，重试仍失败才算未取得
  return { ...(last ?? { ok: false, reason: "lock-not-granted" }), tries: Math.max(1, retries) };
}

/** 输入活性探测：按 W ms 毫秒看是否有位移（避免把暂停态误判成产品失败）。 */
export async function probeInputAlive(page, { key = "w", ms = 200 } = {}) {
  const started = Date.now();
  const a = await readActionState(page);
  await holdKey(page, key, ms);
  const b = await readActionState(page);
  const moved = a && b ? +Math.hypot(b.x - a.x, b.z - a.z).toFixed(2) : null;
  return { ok: moved !== null && moved > 0.05, moved, ms: Date.now() - started };
}

/** 无指针锁兜底：方向键转视角（产品 render/input.ts 支持，ROW-031 已验证）。 */
export async function lookByArrowKeys(page, { key = "ArrowRight", ms = 600 } = {}) {
  const started = Date.now();
  const a = await readActionState(page);
  await holdKey(page, key, ms);
  const b = await readActionState(page);
  return {
    yaw0: a?.viewYaw ?? null,
    yaw1: b?.viewYaw ?? null,
    delta: a && b && Number.isFinite(a.viewYaw) && Number.isFinite(b.viewYaw) ? +Math.abs(b.viewYaw - a.viewYaw).toFixed(3) : null,
    ms: Date.now() - started,
  };
}

/**
 * GM 持枪（仅动作有效性用例）：已持枪则跳过。
 * 返回 { ok, mode: already|gm, reason, before, after }。
 */
export async function ensureArmedByGm(page, { itemId = "dp9_mk1" } = {}) {
  const before = await readActionState(page);
  if (before?.activeWeapon === itemId) return { ok: true, mode: "already", reason: null, before, after: before };
  const gm = await page.evaluate(async (id) => {
    const g = window.__game?.link?.g;
    const api = g?.backend?.gm;
    if (!api) return { ok: false, reason: "no-gm-api" };
    const out = {};
    // 不用 try/catch（evaluate 内 catch 形参会被静态检查误判为未定义标识符），改用 Promise.catch
    out.give = await api.giveItem(id, 1).then((r) => r, (err) => ({ ok: false, error: String(err?.message ?? err).slice(0, 120) }));
    out.equip = await api.equipWeapon(id).then((r) => r, (err) => ({ ok: false, error: String(err?.message ?? err).slice(0, 120) }));
    return { ok: Boolean(out.give?.ok) && Boolean(out.equip?.ok), reason: out.give?.ok && out.equip?.ok ? null : "gm-give-or-equip-failed", detail: out };
  }, itemId).catch((e) => ({ ok: false, reason: `eval-err: ${String(e?.message ?? e).slice(0, 80)}` }));
  await page.waitForTimeout(800);
  const after = await readActionState(page);
  const ok = gm.ok && after?.activeWeapon === itemId;
  return { ok, mode: "gm", reason: ok ? null : (gm.reason ?? `activeWeapon=${after?.activeWeapon ?? "null"}`), detail: gm.detail ?? null, before, after };
}

/**
 * 姿态归一：确保处于站立（crouched=false）。
 * 用例共享同一角色，前一条用例可能把角色留在蹲姿（实测 041-crouch 后 041-stand 因此误 skip）。
 * 返回 { ok, before, pressed, ms }。
 */
export async function ensureStanding(page, { timeoutMs = 2_500 } = {}) {
  const started = Date.now();
  const before = await readActionState(page);
  if (!before) return { ok: false, before: null, pressed: false, ms: Date.now() - started, reason: "state-unreadable" };
  if (before.crouched === false) return { ok: true, before, pressed: false, ms: Date.now() - started };
  await page.keyboard.press("c");
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await readActionState(page);
    if (last && last.crouched === false) return { ok: true, before, pressed: true, ms: Date.now() - started, after: last };
    await page.waitForTimeout(200);
  }
  return { ok: false, before, pressed: true, ms: Date.now() - started, reason: `still-crouched`, after: last };
}

/** 水平位移与「朝向」的一致性：位移向量与 (sin yaw, cos yaw) 点积 > 0 视为向前。 */
export function forwardDot(a, b) {
  if (!a || !b || !Number.isFinite(a.yaw)) return null;
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  return +(dx * Math.sin(a.yaw) + dz * Math.cos(a.yaw)).toFixed(3);
}

/**
 * 方向性度量：以「按下前的角色朝向」为基准，把位移分解到 前/右/左/后 四个方向。
 * 游戏约定（实测）：前 = (sin yaw, cos yaw)，右 = (-cos yaw, sin yaw)（ROW-044 实测 D 的位移方向；`leftRatio` 取右向投影的负值）。
 * 返回 dist（水平距离）、forward/right（投影量）、forwardRatio/rightRatio/leftRatio/backRatio（占比，-1..1）。
 */
export function dirMetrics(before, after) {
  if (!before || !after) return null;
  const dx = after.x - before.x;
  const dz = after.z - before.z;
  const yaw = Number(before.yaw ?? 0);
  const fx = Math.sin(yaw);
  const fz = Math.cos(yaw);
  const rx = -Math.cos(yaw);
  const rz = Math.sin(yaw);
  const dist = Math.hypot(dx, dz);
  const forward = dx * fx + dz * fz;
  const right = dx * rx + dz * rz;
  const r3 = (v) => +v.toFixed(3);
  const ratio = (v) => (dist > 0.1 ? r3(v / dist) : 0);
  return {
    dx: +dx.toFixed(2), dz: +dz.toFixed(2), dist: +dist.toFixed(2),
    forward: r3(forward), right: r3(right),
    forwardRatio: ratio(forward), rightRatio: ratio(right),
    leftRatio: ratio(-right), backRatio: ratio(-forward),
  };
}

/** 按住 key ms 毫秒后测方向（按键在 finally 内释放）。 */
export async function holdKeyMeasure(page, key, ms) {
  const before = await readActionState(page);
  await holdKey(page, key, ms);
  const after = await readActionState(page);
  return { before, after, metrics: dirMetrics(before, after) };
}
