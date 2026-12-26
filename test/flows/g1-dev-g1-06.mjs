/**
 * DEV-G1-06 / ROW-241 专属：空仓连点不造弹、聊天焦点不射击、半匣换弹+逗号+越肩、游客拒开火。
 *
 * 产品事实（`redname@47d35716ec`）：
 *   - ammo<=0 时 fireWeapon → startReload + no_ammo，不写 lastShotT。
 *   - 聊天/面板打开时世界输入停用（`render/input.ts` typing/panel）。
 *   - 逗号切第一/第三人称：产品提交 193ce218bd（2026-12-07）已主动移除该按键（aim-mode.test 明确 lock），
 *     当前仅记录实际行为（不改变相机模式），用例不再把它当输入 blocker；越肩 KeyX 非 N。
 *   - fireBlock.civilian：游客不能开枪。
 */
import { pollUntil } from "./poll.mjs";
import { readCombatState } from "./combat.mjs";

export async function waitLastShotUnchanged(page, lastShotT, holdMs = 400) {
  const t0 = Date.now();
  let last = await readCombatState(page);
  while (Date.now() - t0 < holdMs) {
    await new Promise((r) => setTimeout(r, 80));
    last = await readCombatState(page);
    if (Number(last?.player?.lastShotT) !== Number(lastShotT)) {
      return { ok: false, changed: true, last };
    }
  }
  return { ok: true, changed: false, last };
}

export async function waitCamModeChange(page, prev, { timeoutMs = 2_000 } = {}) {
  return pollUntil(
    () => page.evaluate(() => ({
      ok: true,
      mode: window.__view?.footCamera?.mode ?? window.__view?.camera?.mode ?? null,
    })).catch(() => ({ ok: false, mode: null })),
    (s) => s?.ok && prev != null && s.mode != null && s.mode !== prev,
    { label: "cam-mode", timeoutMs, pollMs: 80 },
  );
}

export async function readCamMode(page) {
  return page.evaluate(() => window.__view?.footCamera?.mode ?? window.__view?.camera?.mode ?? null)
    .catch(() => null);
}
