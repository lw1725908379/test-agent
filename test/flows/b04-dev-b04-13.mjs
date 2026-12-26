/**
 * b04-dev-b04-13（ROW-228）专属 flow：巡警容器入口隐藏、散件/货物/展柜被限、警站补弹回满。
 * 复用 b04-dev-b04-10（readPermState/findPreparedContainer/observePoliceHiddenMenu/switchPermIdentity）、
 * b04-dev-b04-11（findPreparedFreshTarget/observeBlockedAttempt）、b04-dev-b04-01（readPoliceState/expectedLoadout/
 * preparePoliceRefillSpot）、b04-dev-b04-04（refillAtStationAndReadback）。
 *
 * 产品依据（D:/codes/redname @ e33eb722bb，只读）：
 * - 巡警普通货柜：core/systems/city/index.ts:1102 `kind==="city_container" && faction==="police"` → menu null；
 *   studioLootRules.ts:1736-1737 city_container+police 且蓝图不允许 police → null（入口隐藏，无菜单/无搜刮界面；
 *   ctl.interact → loc.interact 返回「不可用」）。
 * - 巡警散件/货物/展柜：city/index.ts:708-733 lootBlocked/theftBlocked（city_scatter→NOTICE.bagRestricted「个人物品取用受限」；
 *   其余→NOTICE.notForPolice「海湾巡警无法使用」）；studioLootRules.ts:882-891 roleBlockFor 同源；cargoPickupBlock
 *   （city/index.ts:1520-1535，loot-blueprints 默认 criminal_only）→ police notForPolice；city_display 非 Studio theftBlocked(police)
 *   /Studio roleBlockFor(display,police) → notForPolice；blocked 选项按 E 由 location.ts interactAs 返回 blocked 文案（不 startAction）。
 * - 警站补给：core/systems/police/index.ts:2585-2635 police_refill（prompt「补充补给」、POLICE_REFILL.sec=7s、begin
 *   label「补充中...」kind=equip、done refillSupplies→refillAmmo loadout.ts:149-166 按 kitAmmo 补到套装配发上限 +
 *   toast「弹药与补给已补满/已满」）。
 * - 联机拒否反馈：core/world/location.ts:3549-3570 interactAs 返回 blocked 文案；net/host.ts:3949-3960 把命令拒绝
 *   文案以 ev/toast 异步下发，core/commands.ts:80-90 的 send 返回值只是本端预判 → 结果同时回传 rejectText。
 * - GM 边界：仅身份切换/锁血/TP 站位/GM 移除 1 发备弹制造缺口（产品补给净零）；无发枪/给钱/发道具；不写容器/门状态。
 * - 动态大货可达性（2026-12-19 实测）：city_cargo 的 backroom 点位按 `core/systems/city/dynamicCargo.ts:352-390,519-533`
 *   整组概率投放（backroomSpawnChance=0.35）、冷却/建筑重置期整组 hidden+disabled；`syncSecretGroup`（:435-438,469-487）
 *   则按 `secretCountPerBuilding=2` 保底激活密室点位，两者 `city/index.ts:1501-1507` 的巡警菜单同为
 *   `cargoPickupBlock→isFactionAllowedByLoot` 的 `NOTICE.notForPolice`。因此普柜区枚举无可用货物时，
 *   按运行时 live-first 枚举补含 restricted 分区的保底点位并用产品 TP 站位构造前置，不改任何硬断言。
 */
import { readPermState, observePoliceHiddenMenu, switchPermIdentity, findPreparedContainer, waitPermMenu, NOTICE } from "./b04-dev-b04-10.mjs";
import { findPreparedFreshTarget, observeBlockedAttempt, ZONE_EXCLUDE } from "./b04-dev-b04-11.mjs";
import { readPoliceState, expectedLoadout, preparePoliceRefillSpot } from "./b04-dev-b04-01.mjs";
import { refillAtStationAndReadback } from "./b04-dev-b04-04.mjs";

const clip = (v, n = 320) => String(v ?? "").slice(0, n);

/** 只读快照某交互物（用于 blocked 尝试前后对比是否移动/破损/消耗）。 */
export async function snapshotLootTarget(page, targetId) {
  return page.evaluate((id) => {
    const root = window.__game;
    const g = root?.link?.g ?? root;
    const l = g?.loc ?? null;
    if (!l) return { ok: false, reason: "no-scene", exists: false };
    const live = typeof l.getInter === "function" ? l.getInter(id) : null;
    const defList = Array.isArray(l.def?.inter) ? l.def.inter : [];
    const def = defList.find((x) => x && x.id === id) ?? null;
    const it = live ?? def;
    if (!it) return { ok: true, exists: false, live: false, id };
    const d = it.data ?? {};
    const slots = Array.isArray(d.inv?.slots) ? d.inv.slots : [];
    const inv = {};
    for (const s of slots) if (s && s.id) inv[s.id] = (inv[s.id] ?? 0) + (Number(s.n) || 0);
    const yieldSlots = Array.isArray(d.yield?.inv?.slots) ? d.yield.inv.slots : [];
    const yieldInv = {};
    for (const s of yieldSlots) if (s && s.id) yieldInv[s.id] = (yieldInv[s.id] ?? 0) + (Number(s.n) || 0);
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
    return {
      ok: true, exists: true, live: Boolean(live), id: it.id,
      kind: it.kind ?? null, label: it.label ?? null, zone: it.zone ?? null,
      enabled: it.enabled !== false, hidden: it.hidden === true,
      x: num(it.x), z: num(it.z),
      data: {
        opened: d.opened === true, looted: d.looted === true, broken: d.broken === true,
        empty: d.empty === true, left: num(d.left), cargo: d.cargo ?? null,
        reward: d.reward ?? null, blueprintId: d.blueprintId ?? null,
        unlocked: d.unlocked === true, alarm: d.alarm === true,
        decode: d.decode === true, drilling: d.drilling === true,
        phase: d.phase ?? null,
      },
      inv, invCount: Object.values(inv).reduce((a, b) => a + b, 0),
      yieldInv, yieldCount: Object.values(yieldInv).reduce((a, b) => a + b, 0),
      cashN: num(d.cash?.n ?? d.cash) ?? 0,
    };
  }, targetId).catch((e) => ({ ok: false, reason: `eval-error:${clip(e?.message ?? e, 120)}`, exists: false }));
}

function compareSnapshots(before, after) {
  const fields = [
    ["exists", before?.exists === after?.exists],
    ["live", before?.live === after?.live],
    ["enabled", before?.enabled === after?.enabled],
    ["hidden", before?.hidden === after?.hidden],
    ["opened", before?.data?.opened === after?.data?.opened],
    ["looted", before?.data?.looted === after?.data?.looted],
    ["broken", before?.data?.broken === after?.data?.broken],
    ["empty", before?.data?.empty === after?.data?.empty],
    ["left", before?.data?.left === after?.data?.left],
    ["cargo", before?.data?.cargo === after?.data?.cargo],
    ["reward", before?.data?.reward === after?.data?.reward],
    ["inv", JSON.stringify(before?.inv ?? {}) === JSON.stringify(after?.inv ?? {})],
    ["yieldInv", JSON.stringify(before?.yieldInv ?? {}) === JSON.stringify(after?.yieldInv ?? {})],
    ["cashN", before?.cashN === after?.cashN],
  ];
  const diffs = {};
  for (const [k, ok] of fields) if (!ok) diffs[k] = { before: k === "inv" || k === "yieldInv" ? before?.[k] : before?.data?.[k] ?? before?.[k], after: k === "inv" || k === "yieldInv" ? after?.[k] : after?.data?.[k] ?? after?.[k] };
  return { ok: Object.keys(diffs).length === 0, diffs };
}

/**
 * 巡警在已 blocked 的 loot 类目标（city_scatter/city_cargo/city_display/city_computer）上的统一观测：
 * 运行时枚举候选（findPreparedFreshTarget，要求 police 菜单 blocked 匹配）→ 真实按 E + ctl.interact →
 * 快照前后对比（未移动/未破损/未消耗/背包现金不变）。
 */
export async function probeBlockedLootTarget(page, {
  kind, expectedBlocked, testInfo = null, test = null, hooks = null, reason = "b04-13-blocked", maxTry = 8, limit = 16,
} = {}) {
  const callHook = async (name, payload) => {
    if (!hooks || typeof hooks[name] !== "function") return;
    await hooks[name](payload).catch(() => undefined);
  };
  if (!kind) return { ok: false, stage: "state", reason: "missing-kind" };
  let found = await findPreparedFreshTarget(page, {
    kinds: [kind], excludeZoneRe: ZONE_EXCLUDE.room, requireBlocked: expectedBlocked,
    maxTry, limit, distance: 1.2,
  }).catch((e) => ({ ok: false, reason: `eval-error:${clip(e?.message ?? e, 120)}`, tried: [] }));
  if (!found.ok && !found.oracleInvalid && kind === "city_cargo") {
    const fallback = await findPreparedFreshTarget(page, {
      kinds: [kind], requireBlocked: expectedBlocked, maxTry: 16, limit: 96, distance: 1.2,
    }).catch((e) => ({ ok: false, reason: `eval-error:${clip(e?.message ?? e, 120)}`, tried: [] }));
    if (fallback.ok) found = fallback;
    else found = {
      ...fallback,
      reason: `${found.reason ?? "no-target"}; restricted-fallback=${fallback.reason ?? "no-target"}`,
      tried: [...(found.tried ?? []), ...(fallback.tried ?? [])],
      fresh: Math.max(found.fresh ?? 0, fallback.fresh ?? 0),
    };
  }
  if (!found.ok) {
    const tried = found.tried ?? [];
    const standFail = tried.some((t) => /stand|no-stand|tp:|face|reach|menu/i.test(String(t?.reason ?? "")));
    return { ok: false, stage: standFail ? "input" : "state", reason: clip(found.reason ?? "no-target", 360), kind, tried, fresh: found.fresh ?? 0 };
  }
  const target = found.target;
  const view = found.view;
  const beforeSnap = await snapshotLootTarget(page, target.id);
  await callHook("onMenu", { kind, target, view, prep: found.prep, beforeSnap });
  const obs = await observeBlockedAttempt(page, target.id, {
    test, testInfo, reason: `${reason}-${kind}`, before: view, expectBlockedRe: expectedBlocked, settleMs: 720,
  });
  const afterView = await readPermState(page, target.id);
  const afterSnap = await snapshotLootTarget(page, target.id);
  const unchanged = compareSnapshots(beforeSnap, afterSnap);
  const invUnchanged = JSON.stringify(view?.invCounts ?? {}) === JSON.stringify(afterView?.invCounts ?? {});
  const cargoUnchanged = (view?.player?.cargo ?? null) === (afterView?.player?.cargo ?? null);
  const blockedText = String(view?.option?.blocked ?? "");
  const ok = Boolean(
    found.ok && obs.ok && obs.blockedOk && obs.noEffect && !obs.opened
    && unchanged.ok && invUnchanged && cargoUnchanged
  );
  const result = {
    ok, stage: ok ? "done" : "result",
    reason: ok ? null : clip(`blocked=${blockedText}|obs=${obs.ok}/${obs.blockedOk}/${obs.noEffect}/opened=${obs.opened}|snap=${JSON.stringify(unchanged.diffs).slice(0, 200)}|inv=${invUnchanged}|cargo=${cargoUnchanged}`, 420),
    kind,
    target: {
      id: target.id, kind: target.kind ?? kind, label: target.label ?? null, zone: target.zone ?? null,
      blueprintId: view?.target?.data?.blueprintId ?? target.blueprintId ?? null, live: target.live === true,
    },
    prep: { ok: found.prep?.ok === true, via: found.prep?.via ?? "prepareCityLootStand", stand: found.prep?.stand ?? null },
    menu: {
      title: view?.menuModel?.title ?? "", options: view?.menuModel?.options ?? [], option: view?.option ?? null,
      domOpen: view?.interaction?.domOpen === true, worldOpen: view?.interaction?.worldOpen === true,
      domOption: view?.containerMenu?.domOption ?? null,
    },
    blocked: blockedText,
    press: obs.press, cmd: obs.cmd,
    feedbackText: obs.feedbackText ?? null,
    rejectText: [obs.rejectText, ...(obs.press?.toastsAdded ?? [])].filter(Boolean).join(" | ") || null,
    before: { identity: view?.identity ?? null, invCounts: view?.invCounts ?? {}, cargo: view?.player?.cargo ?? null },
    after: { identity: afterView?.identity ?? null, invCounts: afterView?.invCounts ?? {}, cargo: afterView?.player?.cargo ?? null, action: afterView?.action ?? null, boxOpen: afterView?.boxOpen === true },
    beforeSnap, afterSnap, unchanged, invUnchanged, cargoUnchanged,
    tried: found.tried ?? [], fresh: found.fresh ?? 0,
  };
  await callHook("onAfter", { kind, target, result });
  return result;
}

/** RN-0295：巡警对散件/货物/展柜依次被限（期望 blocked 文案分别 bagRestricted/notForPolice/notForPolice）。 */
export async function runPoliceScatterCargoDisplay(page, { testInfo = null, test = null, hooks = null, reason = "b04-13-0295" } = {}) {
  const results = {};
  const order = [
    ["scatter", "city_scatter", /个人物品取用受限/],
    ["cargo", "city_cargo", /海湾巡警无法使用/],
    ["display", "city_display", /海湾巡警无法使用/],
  ];
  for (const [key, kind, expected] of order) {
    const r = await probeBlockedLootTarget(page, {
      kind, expectedBlocked: expected, testInfo, test, reason: `${reason}-${key}`,
      hooks: {
        onMenu: async (x) => { if (hooks?.onMenu) await hooks.onMenu({ ...x, key }); },
        onAfter: async (x) => { if (hooks?.onAfter) await hooks.onAfter({ ...x, key }); },
      },
    });
    results[key] = r;
  }
  const failed = Object.entries(results).find(([, r]) => !r.ok);
  const ok = !failed;
  return {
    ok,
    stage: ok ? "done" : (failed?.[1]?.stage ?? "state"),
    reason: ok ? null : clip(`${failed?.[0]}:${failed?.[1]?.reason ?? "unknown"}`, 420),
    results,
  };
}

/** RN-0294：巡警站在普通容器前 → 菜单入口隐藏（menu null）+ 按 E 无动作/无搜刮界面 + ctl.interact ack「不可用」。 */
export async function runPoliceContainerDenied(page, { testInfo = null, test = null, hooks = null, reason = "b04-13-0294", maxTry = 8 } = {}) {
  const callHook = async (name, payload) => {
    if (!hooks || typeof hooks[name] !== "function") return;
    await hooks[name](payload).catch(() => undefined);
  };
  const found = await findPreparedContainer(page, {
    test, testInfo, reason: `${reason}-prep`, maxTry, requireBlocked: /成为红名劫匪/,
  }).catch((e) => ({ ok: false, reason: `eval-error:${clip(e?.message ?? e, 120)}`, tried: [] }));
  if (!found.ok) {
    const tried = found.tried ?? [];
    const standFail = tried.some((t) => /stand|no-stand|tp:|face|reach|prep|eval-error/i.test(String(t?.reason ?? "")));
    return { ok: false, stage: (found.oracleInvalid || !standFail) ? "state" : "input", reason: clip(found.reason ?? "no-container", 360), tried, fresh: found.fresh ?? 0 };
  }
  const target = found.target;
  const civilianMenu = {
    title: found.view?.menuModel?.title ?? found.menu?.title ?? "",
    options: found.view?.menuModel?.options ?? found.menu?.options ?? [],
    option: found.view?.option ?? found.menu?.option ?? null,
    domOption: found.view?.containerMenu?.domOption ?? found.menu?.domOption ?? null,
  };
  const snapCivilian = await snapshotLootTarget(page, target.id);
  await callHook("onCivilianMenu", { target, civilianMenu, view: found.view, prep: found.prep, snap: snapCivilian });
  const sw = await switchPermIdentity(page, "police", { timeoutMs: 12_000 });
  if (!sw.ok) {
    return { ok: false, stage: "state", reason: `switch-police:${sw.reason ?? "failed"}`, target: { id: target.id, label: target.label ?? null, zone: target.zone ?? null }, civilianMenu, switchPolice: sw, tried: found.tried ?? [] };
  }
  const menuWait = await waitPermMenu(page, target.id, (s) => s?.identity === "police" && s?.menuModel == null, { timeoutMs: 4_000, pollMs: 150, label: `${reason}-menu-hidden` });
  const stPolice = menuWait.state ?? (await readPermState(page, target.id));
  await callHook("onPoliceReady", { target, state: stPolice, switchPolice: sw });
  const obs = await observePoliceHiddenMenu(page, target.id, { testInfo, test, reason: `${reason}-police`, before: stPolice });
  const after = await readPermState(page, target.id);
  const snapAfter = await snapshotLootTarget(page, target.id);
  const unchanged = compareSnapshots(snapCivilian, snapAfter);
  const blockedCivilian = String(civilianMenu.option?.blocked ?? "");
  const ok = Boolean(obs.ok && unchanged.ok);
  const out = {
    ok, stage: ok ? "done" : "result",
    reason: ok ? null : clip(`obs=${obs.ok}|menuNull=${obs.before?.menuModel == null}|opened=${obs.opened}|ack=${obs.cmd?.ackText ?? ""}|snap=${JSON.stringify(unchanged.diffs).slice(0, 220)}`, 420),
    target: { id: target.id, label: target.label ?? null, zone: target.zone ?? null, kind: target.kind ?? "city_container" },
    civilianMenu, blockedCivilian,
    switchPolice: { ok: sw.ok, reason: sw.reason ?? null, already: sw.already === true },
    menuWait: { ok: menuWait.ok, ms: menuWait.ms ?? null },
    police: {
      initialState: {
        identity: stPolice?.identity ?? null, menuModel: stPolice?.menuModel ?? null,
        option: stPolice?.option ?? null, domOpen: stPolice?.interaction?.domOpen === true,
        worldOpen: stPolice?.interaction?.worldOpen === true, boxOpen: stPolice?.boxOpen === true,
      },
      obs,
      after: { identity: after?.identity ?? null, menuModel: after?.menuModel ?? null, action: after?.action ?? null, boxOpen: after?.boxOpen === true, boxKey: after?.boxKey ?? null, toasts: after?.toasts ?? [] },
    },
    snapCivilian, snapAfter, unchanged,
    tried: found.tried ?? [],
  };
  await callHook("onAfter", { target, out });
  return out;
}

/**
 * RN-0296/0299：执勤巡警警站补弹。先站到 police_refill 读 prompt（「补充补给」），再 GM 移除 1 发备弹制造缺口，
 * 经 refillAtStationAndReadback 真实触发「补充补给」（7s 动作+toast），断言备弹恢复到缺口前且=当前套装配发上限。
 */
export async function runPoliceRefillFull(page, { testInfo = null, reason = "b04-13-refill", hooks = null } = {}) {
  const callHook = async (name, payload) => {
    if (!hooks || typeof hooks[name] !== "function") return;
    await hooks[name](payload).catch(() => undefined);
  };
  const before = await readPoliceState(page);
  if (!before.ok) return { ok: false, stage: "state", reason: before.reason ?? "police-state-unavailable", before };
  if (before.identity !== "police" || !before.police?.shift) {
    return { ok: false, stage: "identity", reason: `not-on-duty:${before.identity ?? "无"}`, before };
  }
  const shift = before.police.shift;
  const expected = expectedLoadout(shift.preset ?? "patrol", shift.stage ?? 0);
  const expectedAmmo = Number(expected?.kit?.pistol_ammo_1 ?? 60);
  const expectedMpAmmo = Number(expected?.kit?.mp_ammo_1 ?? 0);
  const pre = await preparePoliceRefillSpot(page).catch((e) => ({ ok: false, reason: `eval-error:${clip(e?.message ?? e, 120)}` }));
  if (!pre.ok) {
    return { ok: false, stage: "stand", reason: `refill-spot:${pre.reason ?? "unknown"}`, before, expected, expectedAmmo, pre };
  }
  const promptText = (pre.menu?.options ?? []).map((o) => String(o?.text ?? "")).filter(Boolean).join(" / ");
  await callHook("onSpotReady", { spot: pre, before, expected, expectedAmmo, promptText });
  const res = await refillAtStationAndReadback(page, {
    testInfo, makeGap: true, reason,
    onBeforeTrigger: async (x) => { await callHook("onGap", { ...x, spot: pre }); },
    onAfter: async (r) => { await callHook("onRefilled", { refill: r, expected, expectedAmmo }); },
  }).catch((e) => ({ ok: false, stage: "error", reason: clip(e?.message ?? e, 160) }));
  const after = res.after ?? (await readPoliceState(page));
  const ammoAfter = Number(res.ammoAfter ?? after?.invCounts?.pistol_ammo_1 ?? NaN);
  const mpAfter = expectedMpAmmo > 0 ? Number(after?.invCounts?.mp_ammo_1 ?? NaN) : null;
  const capOk = Number.isFinite(ammoAfter) && ammoAfter === expectedAmmo;
  const mpCapOk = expectedMpAmmo > 0 ? (mpAfter === expectedMpAmmo) : true;
  const promptOk = /补充补给/.test(promptText);
  const toastOk = Boolean(res.toast) && /弹药与补给/.test(String(res.toast ?? "")) || Boolean(res.toastOk);
  const ok = Boolean(
    res.ok && res.actionGone === true && res.gapOk === true && res.restored === true && res.toastOk === true
    && capOk && mpCapOk && promptOk && toastOk
  );
  const out = {
    ok, stage: ok ? "done" : (res.stage === "stand" ? "input" : "result"),
    reason: ok ? null : clip(res.reason ?? `cap=${ammoAfter}/${expectedAmmo} mp=${mpAfter}/${expectedMpAmmo} promptOk=${promptOk} toast=${res.toast ?? "无"}`, 420),
    spot: { ok: pre.ok, reason: pre.reason ?? null, targetId: pre.target?.id ?? null, menuTitle: pre.menu?.title ?? "", options: pre.menu?.options ?? [] },
    promptText, expected, expectedAmmo, expectedMpAmmo,
    gap: res.gap ? { ok: res.gap.ok === true, before: res.gap.before ?? null, after: res.gap.after ?? null, res: res.gap.res ?? null } : null,
    gapOk: res.gapOk === true, restored: res.restored === true, toastOk: res.toastOk === true,
    ammoBefore: res.ammoBefore ?? null, ammoAfter: res.ammoAfter ?? null, mpAfter,
    capOk, mpCapOk, promptOk,
    actionSeen: res.actionSeen === true, actionGone: res.actionGone === true, actionInfo: res.actionInfo ?? null,
    resStage: res.stage ?? null, resReason: res.reason ?? null,
    toast: res.toast ?? null, freshToasts: res.freshToasts ?? [],
    before: { identity: before.identity, preset: shift.preset ?? null, stage: shift.stage ?? null, invCounts: before.invCounts ?? null },
    after: { identity: after?.identity ?? null, invCounts: after?.invCounts ?? null, shift: after?.police?.shift ? { preset: after.police.shift.preset, stage: after.police.shift.stage } : null },
  };
  await callHook("onAfter", out);
  return out;
}

export default {
  NOTICE,
  snapshotLootTarget,
  probeBlockedLootTarget,
  runPoliceScatterCargoDisplay,
  runPoliceContainerDenied,
  runPoliceRefillFull,
};
