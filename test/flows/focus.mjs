/**
 * 窗口焦点 / 失焦原子能力（ROW-051）。
 *
 * 产品契约（源码依据）：
 * - `render/input.ts:154`：`window blur` → `release()`；
 * - `release()`（`input.ts:340-375`）：`keys.clear()`、`fireHeld/firePressed=false`、intent（mx/mz/fire/sprint…）归零、
 *   touch 状态与 `holdLoot` 清空 —— 即「失焦后不持续移动、不持续开火」；
 * - `input.ts:158` 指针锁丢失：仅 `lookDrag=false`（手雷按下时才 `release()`）；
 * - `input.ts:478`：Esc 只 blur 当前 DOM 元素，**不会**触发 `release()`，不能用来替代失焦。
 *
 * 通道限制（实测）：Playwright 的 CDP 连接默认开启焦点仿真，`document.hasFocus()` 恒为 true；
 *   关掉仿真后 hasFocus 可变 false，但派发输入会被恢复，且**不会派发 window blur 事件**。
 *   因此提供两条路径：① 真实失焦尝试（记录是否成功）；② 合成 blur（验证 `release()` 契约）。
 */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 安装失焦/聚焦计数探针（只加观察者，不改产品行为）。 */
export async function installFocusProbe(page) {
  await page.evaluate(() => {
    const s = { blur: 0, focus: 0 };
    window.__rnFocus = s;
    window.addEventListener("blur", () => { s.blur += 1; });
    window.addEventListener("focus", () => { s.focus += 1; });
  });
}

/**
 * 读产品输入状态（release() 契约的权威字段）：按键集合 / 持续开火 / 移动意图。
 * 来源 `window.__loop.input`（main.ts 与 `__game` 同批暴露；产品未暴露时返回 ok:false，不判产品失败）。
 */
export async function readInputState(page) {
  return page.evaluate(() => {
    const input = globalThis.__loop?.input ?? null;
    if (!input) return { ok: false, reason: "no-input-instance" };
    if (!input.intent) return { ok: false, reason: "no-intent" };
    if (!(input.keys instanceof Set)) return { ok: false, reason: "no-keys" };
    const it = input.intent;
    const keys = [...input.keys].map(String).sort();
    return {
      ok: true,
      keys,
      keyCount: keys ? keys.length : null,
      fireHeld: Boolean(input.fireHeld),
      firePressed: Boolean(input.firePressed),
      sprintOn: Boolean(input.sprintOn),
      intent: {
        mx: Number(it.mx ?? 0),
        mz: Number(it.mz ?? 0),
        fire: Boolean(it.fire),
        sprint: Boolean(it.sprint),
        aimed: Boolean(it.aimed),
      },
      touchFire: Boolean(input.touchFire),
    };
  }).catch((error) => ({ ok: false, reason: `eval-error: ${String(error?.message ?? error).slice(0, 120)}` }));
}

/** 读焦点相关状态：hasFocus / 可见性 / blur 计数 / 速度 / 最近开火时间 / 持枪。 */
export async function readFocusState(page) {
  return page.evaluate(() => {
    const p = window.__game?.loc?.player;
    const s = window.__rnFocus ?? { blur: 0, focus: 0 };
    return {
      hasFocus: document.hasFocus(),
      visibility: document.visibilityState,
      blurCount: s.blur,
      focusCount: s.focus,
      speed: p ? Math.hypot(p.vx ?? 0, p.vz ?? 0) : null,
      lastShotT: p?.lastShotT ?? null,
      armed: Boolean((p?.weapons ?? []).some(Boolean)),
      activeWeapon: p?.active >= 0 ? p?.weapons?.[p.active]?.id ?? null : null,
      hidden: Boolean(p?.hidden),
    };
  });
}

/**
 * 尝试制造真实失焦：关闭焦点仿真 + 新标签页置前。
 * 返回 { cdp, other, hasFocus, blurFired }；blurFired=false 表示产品没收到 window blur。
 */
export async function induceFocusLoss(page, { timeoutMs = 1_500 } = {}) {
  // 先确保游戏页在最前：只有前台页面才会在切走后收到真实 window blur（实测后台页永远 hasFocus=true）
  await page.bringToFront().catch(() => {});
  await page.waitForTimeout(200);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false }).catch(() => {});
  const other = await page.context().newPage();
  await other.goto("about:blank").catch(() => {});
  await other.bringToFront().catch(() => {});
  const t0 = Date.now();
  let state = await readFocusState(page);
  while (state.hasFocus && Date.now() - t0 < timeoutMs) {
    await sleep(120);
    state = await readFocusState(page);
  }
  return { cdp, other, hasFocus: state.hasFocus, blurFired: state.blurCount > 0, state };
}

/** 恢复：游戏页置前 + 打开焦点仿真 + 关闭临时标签页。 */
export async function restoreFocus(page, handle) {
  await page.bringToFront().catch(() => {});
  if (handle?.cdp) await handle.cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
  if (handle?.other) await handle.other.close().catch(() => {});
  if (handle?.cdp) await handle.cdp.detach().catch(() => {});
}

/** 合成 window blur（仅用于验证 release() 契约，不等于 OS 级失焦）。 */
export async function dispatchSyntheticBlur(page) {
  await page.evaluate(() => {
    window.dispatchEvent(new Event("blur"));
  });
}

/**
 * 正向对照：按住某键探测位移，带重试。
 * 恢复焦点后输入可能需要数秒才恢复（期间还有 blur/focus 抖动），单次探测会误判。
 * 返回 { moved, tries }；moved 为最后一次探测的位移。
 */
export async function probeMove(page, { key = "w", ms = 600, tries = 6, gapMs = 500, readPos } = {}) {
  let moved = 0;
  for (let i = 0; i < tries; i += 1) {
    const a = await readPos();
    await page.keyboard.down(key);
    await sleep(ms);
    await page.keyboard.up(key);
    const b = await readPos();
    moved = a && b ? Math.hypot(b.x - a.x, b.z - a.z) : 0;
    if (moved > 0.3) return { moved, tries: i + 1 };
    await sleep(gapMs);
  }
  return { moved, tries };
}
