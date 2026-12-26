/**
 * DEV-G1-04 / ROW-239 专属：空仓自动换弹、打空换弹守恒、无备弹换弹。
 *
 * 产品事实（`redname@47d35716ec`）：
 *   - `w.ammo<=0` 时 `fireWeapon` 调 `loc.startReload` 并 `return "no_ammo"`，不改 `lastShotT`（`combat.ts:1297-1309`）。
 *   - `startReload`：备弹为 0 返回 `"noAmmo"`；键盘 R 在 `controls.ts:264` toast「没有弹药」。
 *   - 无改弹匣/备弹 GM：空仓态用真实开火扣弹构造。
 */
import { fireOnce } from "./combat.mjs";
import { magOf, reserveOf, waitShotAdvanced, readG1Local } from "./g1-dev-g1-03.mjs";
import { readCombatState } from "./combat.mjs";

export async function drainMagTo(page, act, testInfo, targetMag, { ammoId, reason = "drain" } = {}) {
  const tried = [];
  for (let i = 0; i < 40; i += 1) {
    const st = await readCombatState(page);
    const mag = magOf(st);
    if (mag == null) return { ok: false, reason: "no-mag", last: st, tried };
    if (mag === targetMag) return { ok: true, last: st, shots: i, reserve: reserveOf(st, ammoId) };
    if (mag < targetMag) return { ok: false, reason: `mag-below-target:${mag}<${targetMag}`, last: st, tried };
    const lastShot = st.player?.lastShotT;
    await act(page, async () => { await fireOnce(page, { holdMs: 50, settleMs: 70 }); },
      { testInfo, reason: `${reason}-${i}`, aliveProbe: false, allowPromptMenu: true });
    const w = await waitShotAdvanced(page, lastShot, { timeoutMs: 1_500 });
    tried.push({ i, mag, shot: w.ok });
    if (!w.ok) return { ok: false, reason: "drain-no-shot", last: w.last ?? st, tried };
  }
  return { ok: false, reason: "drain-timeout", last: await readCombatState(page), tried };
}

export async function readReloadToast(page) {
  return page.evaluate(() => {
    // 优先读产品 HUD 字幕状态（hud.feed.subtitles.lines），不依赖 DOM 文本/类名。
    const lines = window.__loop?.hud?.feed?.subtitles?.lines;
    if (Array.isArray(lines)) {
      const texts = lines.map((l) => String(l?.text ?? "")).filter(Boolean);
      return {
        texts,
        hasNoAmmo: texts.some((t) => /没有弹药/.test(t)),
        visible: texts.length > 0,
        source: "product-hud-subtitles",
      };
    }
    return { texts: [], hasNoAmmo: false, visible: false, source: "product-hud-unavailable" };
  }).catch(() => ({ texts: [], hasNoAmmo: false, visible: false, source: "eval-error" }));
}

export { magOf, reserveOf, ammoTotal, waitShotAdvanced, waitReloadSettled, readG1Local } from "./g1-dev-g1-03.mjs";
