/**
 * DEV-G1-10 / ROW-245：无人救援等死、死亡背包、车内致命伤。
 *
 * 产品：倒地流血 60s（`downed.ts` DOWN_SEC）；放弃长按 F 1.5s；死亡重生 `ctl.respawn`。
 */
import { pollUntil } from "./poll.mjs";
import { waitForCombatState, readCombatState, giveUpDowned } from "./combat.mjs";
import { gmSelfDamage } from "./gm.mjs";

/**
 * 等死超时（毫秒）：优先用产品当前倒地剩余时长 downLeftSec / action.dur，避免写死 60s；
 * 读不到剩余时长返回 null，由调用方按 data-precondition(state) 跳过。
 */
export function bleedoutTimeoutMs(state, extraMs = 15_000) {
  const left = Number(state?.downLeftSec);
  const dur = Number(state?.action?.dur);
  const sec = Number.isFinite(left) && left > 0 ? left : (Number.isFinite(dur) && dur > 0 ? dur : null);
  return sec == null ? null : Math.ceil(sec * 1000) + extraMs;
}

export function bagCount(state) {
  const bag = state?.bag ?? {};
  return Object.values(bag).reduce((n, v) => n + (Number(v) || 0), 0);
}

/**
 * 构造产品「倒地」状态：必须用**非 kill 的致命伤害**走 `damage()`。
 * 产品 `tools.selfDamage({kill:true})` 直接 `clearDown+kill` 绕过倒地（core/systems/tools.ts:784-792 → 直接 dead），
 * 只有普通伤害打到 hp<=0 时 `downed` 系统监听 `damage` 事件才 `goDown`（core/systems/downed.ts:322-345）。
 * 注意重生无敌期间 `damage()` 返回 0，调用方需先等免疫结束（waitRespawnImmuneExpired）。
 */
export async function forceDowned(page) {
  const before = await readCombatState(page);
  const hp = Number(before?.player?.hp ?? 100);
  const armor = Number(before?.player?.armor ?? 0);
  const amount = Math.max(200, Math.ceil(hp + armor + 100));
  const dmg = await gmSelfDamage(page, { amount });
  const wait = await waitForCombatState(page, (s) => s.ok && (s.downed === true || s.player?.alive === false), {
    timeoutMs: 10_000, label: "downed-or-dead",
  });
  const last = wait.value ?? wait.last ?? await readCombatState(page);
  return {
    ok: wait.ok, dmg, before, last,
    fate: last?.downed ? "downed" : (last?.player?.alive === false ? "dead" : "unknown"),
  };
}

export async function giveUpToDead(page, act, testInfo) {
  await act(page, async () => { await giveUpDowned(page); },
    { testInfo, reason: "give-up-downed", aliveProbe: false, allowPromptMenu: true });
  return waitForCombatState(page, (s) => s.ok && s.player?.alive === false, { timeoutMs: 12_000, label: "dead" });
}

/** 真实点击死亡面板「回旅馆/重生」按钮（`hudDowned.ts:316-319` → `ctl.respawn`）；面板不可点时回退产品命令。 */
export async function clickRespawn(page, { timeoutMs = 6_000 } = {}) {
  const btn = page.locator('[data-rn-component="downed-screen"] [data-action-id="respawn-default"]');
  try {
    await btn.waitFor({ state: "visible", timeout: timeoutMs });
    if (!(await btn.isDisabled().catch(() => false))) {
      await btn.click({ timeout: 3_000 });
      return { ok: true, method: "ui-click" };
    }
  } catch { /* fall through to command fallback */ }
  const res = await page.evaluate(() => {
    const g = window.__game;
    if (!g?.act) return { ok: false, reason: "no-act" };
    const err = g.act("ctl.respawn", {});
    return { ok: !err, error: err ? String(err) : null };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
  return { ...res, method: "act-fallback" };
}

/** 等重生无敌窗口结束（`respawnImmunity` 期间 GM/普通伤害为 0，无法构造倒地/受击测试）。 */
export async function waitRespawnImmuneExpired(page, { timeoutMs = 30_000, pollMs = 300 } = {}) {
  const waited = await pollUntil(() => page.evaluate(() => {
    const loc = window.__game?.loc;
    const pl = loc?.player;
    if (!loc || !pl) return null;
    const time = Number(loc.time ?? loc.authorityTime ?? 0);
    const until = Number(pl.respawnImmuneUntil ?? 0);
    return { time, until, left: Math.max(0, until - time) };
  }).catch(() => null), (s) => Boolean(s) && s.left <= 0.05, { label: "immune-expired", timeoutMs, pollMs });
  return { ok: waited.ok, last: waited.value ?? waited.last ?? null };
}

/**
 * 执勤巡警阵亡重生 UI 流程（单账号真实交互，不伪造）：
 *   copDied 后进入 awaitingDeathLocation，死亡面板显示城市按钮（冷却 15s 内 `city-wait` 禁用）→ 冷却到点变 `city`；
 *   点击城市 → `police.chooseDeathLocation city` 打开「选择装备」面板（death 模式）→
 *   点选 patrol 档 + 确认 → `police.selectPreset patrol` → respawnCop（警局门口重生、20s 免疫）。
 */
export async function respawnPoliceByDeathFlow(page, { preset = "patrol", timeoutMs = 60_000, testInfo = null } = {}) {
  const t0 = Date.now();
  let cityClicked = false;
  let obs = [];
  while (Date.now() - t0 < timeoutMs) {
    const city = page.locator('[data-rn-component="downed-screen"] [data-action-id="city"]');
    if (await city.count().catch(() => 0)) {
      const enabled = await city.first().isEnabled().catch(() => false);
      if (enabled) {
        try {
          await city.first().click({ timeout: 2_500 });
          cityClicked = true;
          break;
        } catch (e) { obs.push(`city-click-fail:${String(e?.message ?? e).slice(0, 60)}`); }
      }
    }
    await page.waitForTimeout(350);
  }
  if (!cityClicked) return { ok: false, reason: "police-city-button-not-ready", obs };
  const col = page.locator(`.rn-pc-pe-col[data-preset="${preset}"]`);
  const appeared = await col.waitFor({ state: "visible", timeout: 15_000 }).then(() => true).catch(() => false);
  if (!appeared) return { ok: false, reason: "police-equip-panel-not-visible", cityClicked, obs };
  const sel = col.locator(".rn-pc-pe-select-btn");
  try { await sel.click({ timeout: 3_000 }); } catch (e) { return { ok: false, reason: `preset-select-click-fail:${String(e?.message ?? e).slice(0, 80)}`, cityClicked, obs }; }
  const goBtn = page.locator(".rn-pc-pe-go-btn");
  const goReady = await goBtn.waitFor({ state: "visible", timeout: 5_000 }).then(() => true).catch(() => false);
  if (!goReady) return { ok: false, reason: "confirm-button-not-visible", cityClicked, obs };
  try { await goBtn.click({ timeout: 3_000 }); } catch (e) { return { ok: false, reason: `confirm-click-fail:${String(e?.message ?? e).slice(0, 80)}`, cityClicked, obs }; }
  const alive = await waitAlive(page, { timeoutMs: 25_000 });
  return { ok: alive.ok, cityClicked, alive, reason: alive.ok ? null : "police-respawn-not-alive", obs };
}

export async function waitAlive(page, { timeoutMs = 25_000 } = {}) {
  return waitForCombatState(page, (s) => s.ok && s.player?.alive === true && s.downed !== true, {
    timeoutMs, label: "respawn-alive",
  });
}

export { readCombatState };
