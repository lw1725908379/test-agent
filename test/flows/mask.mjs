/**
 * mask：身份 / 面具状态读取与身份建立（ROW-092~102）。
 *
 * 复用（不重造）：
 *   - 输入出口走 `guard.act` / `input.holdKey`；
 *   - 世界菜单读 `multi-option.readMenuModel`（已扩展 missingTool）——本文件不再自写菜单读取；
 *   - 站位 / 场景 / TP 一律由 spec 走 `stand.resolveStand` / `start.tpToPoint`，本文件不碰坐标。
 *
 * 判据来源（产品源码，实读核对）：
 *   - identity：`g.p.identity`；masked：`ch.masked`（location.ts:3202 = identity==="criminal"）
 *   - action：`ch.action {label,kind,dur,t,canMove}`（player.ts:883-889 maskUp；MASK_UP_SEC=3 由 dur 读，不写死）
 *   - cargo：`ch.cargo`（string|null，entities.ts:244）；hp/armor/alive/lastShotT：entities.ts:221/226/231/293
 *   - 受击事件：`g.bus.on("damage"|"hurt")`（tools.ts:459/462、combat.ts:455/479）
 *   - 底部提示：`.hud-hints .hud-hints-chip`（hud.ts:281,506）
 *
 * 约定：导航期（切场景）evaluate 会被销毁 → 统一 catch 成 null，由调用方按「还没到位」继续轮询。
 * 不写死时长：动作时长读产品 `action.dur`；身份建立用状态轮询，不依赖固定冷却等待
 * （`roleChangeUntil` 仅本地 city 生效，联机不设，见 police/index.ts:3126 的 `!g.remote` 条件）。
 */
import { act } from "./guard.mjs";
import { holdKey } from "./input.mjs";
import { gmIdentity } from "./gm.mjs";

export const MASK_STATE_KEYS = [
  "locId", "identity", "masked", "action", "cargo", "hp", "armor", "alive",
  "weapon", "lastShotT", "hint", "hudAction", "promptMenu", "panelIds", "panels", "toasts",
];

/** 读身份 / 面具 / 动作 / 货物 / 生命 / 武器 / 提示 / 面板状态；导航期返回 null。 */
export async function readMaskState(page) {
  try {
    return await page.evaluate(() => {
      const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
      const g = window.__game;
      const l = g?.loc;
      const ch = l?.player;
      if (!g || !l || !ch) return null;
      const a = ch.action ?? null;
      const w = ch.weapons?.[ch.active] ?? null;
      const promptEl = document.querySelector(".hud-prompt.on");
      const runtimeMenu = window.__loop?.input?.interaction ?? window.__loop?.hud?.interaction?.menu ?? null;
      // 动作读条双端：PC `[data-rn-component="action-progress-bar"]`（hidden / is-bar-hidden 控制可见）；
      // Mobile `.hud-action.on`。旧版 `.hud-action.on` 在 PC 上恒 false（曾让 ROW-096 的“动作条消失”空判）。
      const pcActEl = document.querySelector('[data-rn-component="action-progress-bar"]');
      const actEl = pcActEl ?? document.querySelector(".hud-action.on");
      const hints = [...document.querySelectorAll(".hud-hints .hud-hints-chip")].map(tx).filter(Boolean);
      const toastRoot = document.querySelector('[data-rn-component="toast-stack"]') ?? document.querySelector(".hud-toasts");
      const toasts = [...(toastRoot?.children ?? [])].map(tx).filter(Boolean);
      return {
        locId: l?.def?.id ?? null,
        identity: g?.p?.identity ?? null,
        masked: Boolean(ch.masked),
        action: a
          ? {
            kind: a.kind ?? null,
            t: Number.isFinite(Number(a.t)) ? Number(a.t) : null,
            dur: Number.isFinite(Number(a.dur)) ? Number(a.dur) : null,
            label: a.label ?? null,
            canMove: a.canMove ?? null,
          }
          : null,
        cargo: ch.cargo ?? null,
        hp: Number.isFinite(Number(ch.hp)) ? Number(ch.hp) : null,
        armor: Number.isFinite(Number(ch.armor)) ? Number(ch.armor) : null,
        alive: ch.alive ?? null,
        weapon: { active: ch.active ?? -1, id: w?.id ?? null, ammo: w?.ammo ?? null },
        lastShotT: Number.isFinite(Number(ch.lastShotT)) ? Number(ch.lastShotT) : null,
        hint: hints.at(-1) ?? "",
        hudAction: pcActEl
          ? {
            on: !pcActEl.hidden && !pcActEl.classList.contains("is-bar-hidden"),
            text: tx(pcActEl.querySelector(".rn-pc-action-bar-text")),
            time: tx(pcActEl.querySelector(".rn-pc-action-bar-time")),
            hint: tx(pcActEl.querySelector(".rn-pc-action-bar-hint")),
            via: "pc",
          }
          : actEl
            ? { on: true, text: tx(actEl.querySelector(".actText")) || tx(actEl), time: "", hint: "", via: "mobile" }
            : { on: false, text: "", time: "", hint: "", via: null },
        promptMenu: runtimeMenu && Array.isArray(runtimeMenu.options) && runtimeMenu.options.length > 0
          ? { open: true, title: runtimeMenu.title ?? "" }
          : (promptEl ? { open: true, title: promptEl.getAttribute("aria-label") || tx(promptEl.querySelector(".world-menu-title")) } : { open: false, title: "" }),
        panelIds: [...document.querySelectorAll("#ui .panel[data-panel]")]
          .filter((e) => e.offsetParent !== null)
          .map((e) => e.dataset?.panel ?? ""),
        panels: [...document.querySelectorAll(".panels > *")].map((e) => String(e.className)),
        toasts: toasts.slice(-4),
      };
    });
  } catch {
    return null;
  }
}

/** 形状自检：缺字段立即失败，避免 undefined 跑到业务断言。 */
export function assertMaskStateShape(state, expect, label = "mask") {
  for (const key of MASK_STATE_KEYS) {
    expect(state, `[state-shape] ${label} 缺少字段 ${key}（readMaskState 契约）`).toHaveProperty(key);
  }
}

/**
 * 订阅受击事件（damage / hurt），需在触发动作前安装。
 * best-effort：装不上不影响 hp/armor 硬判据（那才是权威状态）。
 */
export async function installDamageObserver(page) {
  try {
    return await page.evaluate(() => {
      const bus = window.__game?.bus;
      if (!bus || typeof bus.on !== "function") return { installed: false, reason: "no-bus" };
      const store = (window.__rnDamage = window.__rnDamage ?? { damage: [], hurt: [] });
      if (store.__subscribed) return { installed: true, reason: "already" };
      const offD = bus.on("damage", (p) => {
        store.damage.push({ at: Date.now(), amount: p?.amount ?? null, armorDmg: p?.armorDmg ?? null, part: p?.part ?? null });
      });
      const offH = bus.on("hurt", (p) => {
        store.hurt.push({ at: Date.now(), amount: p?.amount ?? null, head: p?.head ?? null });
      });
      store.__subscribed = true;
      store.__off = [offD, offH];
      return { installed: true, reason: null };
    });
  } catch {
    return { installed: false, reason: "eval-err" };
  }
}

/** 读受击事件计数与最近明细（未安装返回 null）。 */
export async function readDamageEvents(page) {
  return page.evaluate(() => {
    const s = window.__rnDamage;
    if (!s) return null;
    return {
      damage: s.damage.length,
      hurt: s.hurt.length,
      damageList: s.damage.slice(-8),
      hurtList: s.hurt.slice(-8),
    };
  }).catch(() => null);
}

/** 状态驱动轮询直到 action.kind === "maskUp"（不固定 sleep）。 */
export async function waitMaskUp(page, { timeoutMs = 4_000, intervalMs = 120 } = {}) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await readMaskState(page);
    if (last?.action?.kind === "maskUp") return { ok: true, state: last, ms: Date.now() - t0 };
    await page.waitForTimeout(intervalMs);
  }
  return { ok: false, state: last, ms: Date.now() - t0 };
}

/** 状态驱动轮询直到 action 清空（动作结束）。 */
export async function waitActionGone(page, { timeoutMs = 8_000, intervalMs = 150 } = {}) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await readMaskState(page);
    if (last && last.action === null) return { ok: true, state: last, ms: Date.now() - t0 };
    await page.waitForTimeout(intervalMs);
  }
  return { ok: false, state: last, ms: Date.now() - t0 };
}

/** 轮询直到 identity 达到目标（状态驱动，兼容任何冷却，不读内部 roleChangeUntil）。 */
async function waitIdentity(page, want, { timeoutMs = 12_000, intervalMs = 200 } = {}) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await readMaskState(page);
    if (last?.identity === want) return { ok: true, state: last, ms: Date.now() - t0 };
    await page.waitForTimeout(intervalMs);
  }
  return { ok: false, state: last, ms: Date.now() - t0 };
}

/**
 * 建立「红名劫匪」身份：优先产品真实路径（按 T → maskUp 动作 → done 时切 criminal），
 * 失败兜底 GM `g.backend.gm.switchIdentity`（**setup**，spec 需在 evidence 标注）。
 * 联机注意：客户端命令 `g.act("tools.identity")` 服务端白名单不放行（null=已发送但不生效），
 * 必须走管理端点 `backend.gm.switchIdentity`（scene.sim.apply / SIM_COMMAND_KIND_IDENTITY）。
 * 返回 { ok, method, state }；method ∈ already | real-T | gm | real-T-failed->gm。
 */
export async function ensureCriminal(page, { preferReal = true, timeoutMs = 12_000 } = {}) {
  const before = await readMaskState(page);
  if (before?.identity === "criminal") return { ok: true, method: "already", state: before };

  if (preferReal) {
    const pressed = await act(page, async () => { await holdKey(page, "t", 300); }, { reason: "ensureCriminal-T" })
      .then(() => true)
      .catch(() => false);
    if (pressed) {
      const up = await waitMaskUp(page, { timeoutMs: 4_000 });
      if (up.ok) {
        const done = await waitActionGone(page, { timeoutMs: 10_000 });
        if (done.ok && done.state?.identity === "criminal") {
          return { ok: true, method: "real-T", state: done.state };
        }
      }
    }
  }

  const gmResult = await gmIdentity(page, "criminal");
  const waited = await waitIdentity(page, "criminal", { timeoutMs });
  return {
    ok: waited.ok,
    method: preferReal ? "real-T-failed->gm" : "gm",
    gmResult,
    state: waited.state,
    reason: waited.ok ? null : "identity-not-criminal",
  };
}

/**
 * 恢复「普通游客」身份：城内没有产品摘面具路径（只能离城结算），故走 GM `g.backend.gm.switchIdentity`（**setup**）。
 * 已 civilian 直接返回；否则 GM 切换 + 状态轮询。
 */
export async function ensureCivilian(page, { timeoutMs = 12_000 } = {}) {
  const before = await readMaskState(page);
  if (before?.identity === "civilian") return { ok: true, method: "already", state: before };
  // 联机 GM 身份切换统一走 gm.mjs（管理端点 backend.gm.switchIdentity）；不用 g.act("tools.identity")
  const gmResult = await gmIdentity(page, "civilian");
  const waited = await waitIdentity(page, "civilian", { timeoutMs });
  return {
    ok: waited.ok,
    method: "gm-switchIdentity",
    gmResult,
    state: waited.state,
    reason: waited.ok ? null : "identity-not-civilian",
  };
}

/**
 * 收尾复位：把身份恢复到指定值（默认 civilian），避免污染下一条用例。
 * 已是目标身份直接返回；失败只返回 { ok:false }，由调用方记 annotation（不改用例结论）。
 */
export async function restoreIdentity(page, want = "civilian") {
  const target = want || "civilian";
  const cur = await readMaskState(page);
  if (cur?.identity === target) return { ok: true, method: "already", identity: target };
  let r;
  if (target === "criminal") {
    r = await ensureCriminal(page);
  } else if (target === "civilian") {
    r = await ensureCivilian(page);
  } else {
    // police 等其它身份：GM switchIdentity + 状态轮询，避免把非 criminal 目标误当 civilian 恢复。
    const gmResult = await gmIdentity(page, target);
    const waited = await waitIdentity(page, target, { timeoutMs: 12_000 });
    r = { ok: waited.ok, method: "gm-switchIdentity", gmResult, state: waited.state, reason: waited.ok ? null : `identity-not-${target}` };
  }
  const after = await readMaskState(page);
  return { ok: r.ok && after?.identity === target, method: r.method, identity: after?.identity ?? null };
}
