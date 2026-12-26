/**
 * b00-dev-b00-13：ROW-483（RN-1127-0147/0148/0150）钻开中断、货物手持与反引号两次放下助手（DEV-B00-13 独占）。
 *
 * 产品事实（D:\codes\redname）：
 *   - 钻开中断：`studioLootRules.ts:2113-2120` 按 E 先进入约 2s 架设读条（带 keep 距离校验，离开交互距离即取消，不进入 done，不消耗 minidrill/不产生 drilling）；
 *     架设完成后才消耗 1 台 minidrill 并置 drilling=true/drillEnd（之后 60s 无人值守进度不可靠离开取消）。
 *   - 货物拿取：`core/systems/city/index.ts:1455-1535` `city_cargo` 菜单「拿走货物」，`grabCityCargo` 置 `ch.cargo=cargoId; ch.active=-1; data.looted=true`；
 *     `dynamicCargo.ts` 动态占位流式 roll 就绪后才写入 `it.data.cargo` 且 hidden=false/enabled=true（需等待，不能按静态缺失判定）。
 *   - 放下：`core/systems/drops.ts:586-602` `putDownCargo`：`!ch.cargo || ch.action` 直接忽略；地上播 `cargoPutdown`（mid 时 `loc.dropCargo` 落地 `kind:"cargo"`）；默认键 `dropCargo=Backquote`（controls.ts:71）。
 */
import { pollUntil } from "./poll.mjs";
import { act } from "./guard.mjs";
import { readMaskState } from "./mask.mjs";
import { readInvCount } from "./loot-state.mjs";
import { inventorySnapshot, inventoryDelta, prepareCityLootStand, pressInteractE, waitForAction } from "./loot-interact.mjs";
import {
  findMinidrillSafe, readStudioInterState, waitStudioActionEnd, findCargoSource,
  countGroundCargo, tpAwayFromTarget,
} from "./t1-safe-cargo.mjs";
import { ensureMinidrillSupply, prepareDrillSafeStand } from "./b00-dev-b00-12.mjs";

/** 等待出现可拿取的动态/静态货物候选（动态占位需服务端 roll 后 live.data.cargo 才非空）。 */
export async function waitUsableCargoCandidates(page, { timeoutMs = 10_000, pollMs = 500 } = {}) {
  const usable = (t) => Boolean((t?.data?.cargo ?? t?.cargoId) && t.enabled !== false && t.hidden !== true && t.looted !== true);
  let found = await findCargoSource(page);
  let list = (found.all ?? []).filter(usable);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && list.length === 0) {
    await page.waitForTimeout(pollMs);
    found = await findCargoSource(page);
    list = (found.all ?? []).filter(usable);
  }
  const pos = await page.evaluate(() => {
    const p = window.__game?.loc?.player;
    return p ? { x: Number(p.x), z: Number(p.z) } : null;
  }).catch(() => null);
  const ordered = [...list].sort((a, b) => {
    const la = a.live !== false ? 0 : 1;
    const lb = b.live !== false ? 0 : 1;
    if (la !== lb) return la - lb;
    const xa = pos ? Math.hypot((Number(a.x) || 0) - pos.x, (Number(a.z) || 0) - pos.z) : 0;
    const xb = pos ? Math.hypot((Number(b.x) || 0) - pos.x, (Number(b.z) || 0) - pos.z) : 0;
    return xa - xb;
  });
  return {
    ok: ordered.length > 0,
    candidates: ordered,
    allCount: found.all?.length ?? 0,
    sample: (found.all ?? []).slice(0, 8).map((t) => ({
      id: t.id, kind: t.kind, live: t.live === true, enabled: t.enabled !== false,
      hidden: t.hidden === true, looted: t.looted === true,
      cargo: t.data?.cargo ?? t.cargoId ?? null, blueprintId: t.data?.blueprintId ?? t.blueprintId ?? null,
    })),
  };
}

/**
 * 真实拿起 1 件城市货物（红名）：等待可用候选 → 逐个 prepareCityLootStand（菜单含可用「拿走货物」）→ 真实 E →
 * 轮询 ch.cargo 与动作结束；返回 cargoId/目标权威状态。已在手持时直接复用（already）。
 */
export async function pickupCargoForCarry(page, { testInfo = null, waitTimeoutMs = 10_000, maxTries = 30 } = {}) {
  const held = await readMaskState(page).catch(() => null);
  if (held?.cargo) {
    return { ok: true, already: true, cargoId: String(held.cargo), expectedCargo: null, source: "held", state: held, tried: [] };
  }
  const wait = await waitUsableCargoCandidates(page, { timeoutMs: waitTimeoutMs });
  if (!wait.ok) {
    return { ok: false, reason: `no-usable-cargo(all=${wait.allCount})`, candidates: 0, sample: wait.sample, tried: [] };
  }
  const tried = [];
  // 2026-12-18 实机：部分室内/船载货位（如 miami_yacht_party 的 miami_yp_*）客户端 computeStand 通过但服务端 TP 碰撞把玩家顶出 8~120m
  // （tp-rejected）；固定按首帧距离只试前 N 个候选会在同一片区连续失败。改为每次失败后按当前玩家位置重排剩余候选并最多尝试 maxTries 个，
  // 直到命中可达货位；仅真实产品交互拿起后落状态（不 GM 造货）。
  const remaining = [...wait.candidates];
  const limit = Math.max(1, Number(maxTries) || 30);
  for (let triedCount = 0; triedCount < limit && remaining.length; triedCount += 1) {
    const curPos = await page.evaluate(() => {
      const p = window.__game?.loc?.player;
      return p ? { x: Number(p.x), z: Number(p.z) } : null;
    }).catch(() => null);
    if (curPos) {
      remaining.sort((a, b) => Math.hypot((Number(a.x) || 0) - curPos.x, (Number(a.z) || 0) - curPos.z)
        - Math.hypot((Number(b.x) || 0) - curPos.x, (Number(b.z) || 0) - curPos.z));
    }
    const t = remaining.shift();
    if (!t) break;
    const expectedCargo = t.data?.cargo ?? t.cargoId ?? null;
    const prep = await prepareCityLootStand(page, t, {
      distance: 1.2, requireMenu: true, timeoutMs: 5_000,
      menuPredicate: (m) => (m?.options ?? []).some((o) => /拿走货物/.test(String(o.text ?? "")) && o.blocked == null),
    }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
    if (!prep.ok) { tried.push({ id: t.id, zone: t.zone ?? null, reason: `stand:${prep.reason ?? "menu-not-ready"}` }); continue; }
    await pressInteractE(page, { testInfo, reason: `b00-13-cargo:${t.id}` }).catch(() => null);
    const hit = await pollUntil(() => readMaskState(page), (s) => Boolean(s?.cargo), {
      timeoutMs: 6_000, pollMs: 150, label: "b00-13-cargo-held", log: false,
    });
    if (!hit.ok) { tried.push({ id: t.id, reason: `no-cargo-after-E(${hit.last?.cargo ?? "null"})` }); continue; }
    await waitStudioActionEnd(page, { timeoutMs: 4_500, pollMs: 120 }).catch(() => null);
    const finalState = await readMaskState(page).catch(() => null) ?? hit.value;
    const targetState = await readStudioInterState(page, t.id).catch(() => null);
    return {
      ok: true, already: false,
      cargoId: String(finalState?.cargo ?? hit.value?.cargo ?? ""),
      expectedCargo: expectedCargo ? String(expectedCargo) : null,
      source: "pickup",
      target: { id: t.id, kind: t.kind ?? null, label: t.label ?? null, zone: t.zone ?? null, live: t.live === true },
      targetState,
      state: finalState,
      tried,
    };
  }
  return { ok: false, reason: `pickup-failed(tried=${tried.length}/candidates=${wait.candidates.length})`, tried, sample: wait.sample };
}

/** 真实按一次反引号（dropCargo 默认键）。 */
export async function tapBackquote(page, { testInfo = null, reason = "b00-13-backquote" } = {}) {
  try {
    await act(page, async () => { await page.keyboard.press("Backquote"); }, {
      allowPromptMenu: true, aliveProbe: false, testInfo, reason,
    });
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: String(error?.message ?? error).slice(0, 140) };
  }
}

/**
 * 按反引号放下手持货物并等货落地：轮询 `ch.cargo===null && action===null && 地面件数===expectedGround`（≤9s）。
 * 返回 { ok, state, ground, reason }。
 */
export async function dropHeldCargoByBackquote(page, { cargoId, expectedGround = null, testInfo = null, reason = "b00-13-drop" } = {}) {
  const tap = await tapBackquote(page, { testInfo, reason });
  if (!tap.ok) return { ok: false, state: await readMaskState(page), ground: await countGroundCargo(page, cargoId), reason: tap.reason };
  const hit = await pollUntil(async () => {
    const st = await readMaskState(page);
    const g = await countGroundCargo(page, cargoId);
    return { st, g };
  }, (x) => Boolean(x?.st && (x.st.cargo ?? null) === null && x.st.action === null
    && (expectedGround === null || Number(x.g) === Number(expectedGround))), {
    timeoutMs: 9_000, pollMs: 150, label: "b00-13-drop-settle", log: false,
  });
  const out = hit.value ?? { st: await readMaskState(page), g: await countGroundCargo(page, cargoId) };
  return { ok: Boolean(hit.ok), state: out.st, ground: out.g, reason: hit.ok ? null : "drop-not-settled" };
}

/**
 * 钻开中断（架设读条中离开交互距离）：prepareDrillSafeStand（drill 可用）→ 记录背包快照 → pressInteractE → waitForAction(drill 进行中) →
 * beforeInterrupt 回调（可截图）→ tpAwayFromTarget(minDist) → 等动作结束 → 500ms 后读保险箱/背包/钻机。
 */
export async function interruptDrillSetup(page, target, { testInfo = null, beforeInterrupt = null, minDist = 6.5 } = {}) {
  const prep = await prepareDrillSafeStand(page, target, { requireAvailable: true });
  if (!prep.ok) return { ok: false, stage: "stand", reason: prep.reason ?? "menu-not-ready", prep };
  const beforeBag = await inventorySnapshot(page);
  const drillBefore = Number(await readInvCount(page, "minidrill"));
  await pressInteractE(page, { testInfo, reason: "b00-13-drill-interrupt" }).catch(() => null);
  const setting = await waitForAction(page, (action) => Boolean(action
    && action.kind === "drill"
    && Number(action.dur ?? 0) > 0
    && Number(action.t ?? 0) < Number(action.dur ?? 0)), { timeoutMs: 4_000, pollMs: 50 });
  if (!setting.ok) {
    return { ok: false, stage: "action", reason: `no-drill-action(${JSON.stringify(setting.state?.action ?? null)})`, setting, prep, beforeBag, drillBefore };
  }
  if (beforeInterrupt) await beforeInterrupt(setting.state ?? null);
  const far = await tpAwayFromTarget(page, target, { minDist }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  await waitStudioActionEnd(page, { timeoutMs: 5_000, pollMs: 120 }).catch(() => null);
  await page.waitForTimeout(500);
  const afterInterrupt = await readStudioInterState(page, target.id);
  const afterBag = await inventorySnapshot(page);
  const delta = inventoryDelta(beforeBag, afterBag);
  const drillAfter = Number(await readInvCount(page, "minidrill"));
  return {
    ok: true,
    prep, settingOk: true, settingState: setting.state ?? null, action: setting.state?.action ?? null,
    far, afterInterrupt, delta, beforeBag, afterBag, drillBefore, drillAfter,
    addedCount: delta?.addedIds?.length ?? -1,
  };
}

/** 中断后返回原保险箱重新准备架设（应再次出现可用 drill 选项）。 */
export async function redoDrillAvailable(page, target) {
  const prep = await prepareDrillSafeStand(page, target, { requireAvailable: true });
  return { ok: prep.ok, reason: prep.reason ?? null, menu: prep.menu ?? null, drill: prep.drill ?? null, prep };
}

export { ensureMinidrillSupply, findMinidrillSafe, readStudioInterState, countGroundCargo, readMaskState };
