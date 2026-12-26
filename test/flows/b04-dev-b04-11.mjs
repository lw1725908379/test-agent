/**
 * b04-dev-b04-11（ROW-226）专属 flow：保险箱（city_safe / bp_safe_lockpick）、寄存柜（city_container / bp_cupboard）、
 * 劫案电脑（city_computer / sec_usb_terminal）三身份权限对照编排（复用 b04-dev-b04-10 共享 primitives）。
 *
 * 产品依据（D:/codes/redname @ e33eb722bb，只读；redname-server @ ad3966a 只读）：
 * - 权限：core/systems/city/index.ts:708-732 theftBlocked/lootBlocked；studioLootRules.ts:882-891 roleBlockFor
 *   （civilian→NOTICE.becomeCriminal「你必须先戴面具成为红名劫匪」；police→NOTICE.notForPolice「海湾巡警无法使用」）；
 *   :1736 city_container+police 且蓝图不允许 police → menu null（入口隐藏）。
 * - 保险箱 bp_safe_lockpick（category unlock_search：allowedFactions ["criminal"]、unlockMode lockpick、castSec 2、
 *   animKey pick→kind unlock、requiredItem lockpick、lootPoints 4、grid_search）：studioStandardMenu :1832-1842 缺工具
 *   blocked=missingToolMessage("lockpick")「需要开锁器」missingTool=true；criminal+有 lockpick → option「开锁」unblocked →
 *   studioStandardBegin :2021-2034 返回 { dur: bp.actionSec, label: "操作中", method: "lockpick", kind unlock }；
 *   studioStandardDone :2249-2264 consumeUnlockTool(lockpick)（loc.useLockpick 消耗 1 把）→ unlocked/opened →
 *   settleStudioYield grid_search → openLoot(c,"safe",4) → box key `city:<id>`（city/index.ts:1026）。
 * - 寄存柜载体：产品无 city_locker；city_deposit（bp_bank_deposit）全在锁闭 bank_vault_room（需开外库，单账号不可达）
 *   → 以 city_container + bp_cupboard（label 储物柜，building 区可达，open_search）承载「寄存柜」口径（loot-blueprints）；
 *   权限走 studioStandardMenu（civilian blocked becomeCriminal；criminal「搜索」→ search 1.5s → openLoot loot → box
 *   `city:<id>`；police 因 city_container+allowedFactions 不含 police → menu null，入口隐藏，ctl.interact「不可用」）。
 * - 电脑 city_computer（city/index.ts:1342-1400）：computerRoleBlock=securityFactionBlockNotice("sec_usb_terminal",faction)
 *   （criminal 才通过；civilian→becomeCriminal；police→notForPolice）；usbChargeState（无 usb→blocked=itemRequired("USB 破解器")
 *   missingTool=true；已满→「USB 破解器已充满」）；个人×单台 600s 冷却→blocked「冷却中（剩余…）」；criminal+usb →
 *   真实 E → begin { dur: hackSec≈3s, label: "充能中...", kind: "hack" } → done fillAccumulator("usb", n)+
 *   setUsbCooldown(600s)+cityCrime(hack)。
 *
 * 约束：GM 仅身份切换（setup）与工具基线补齐/回收（lockpick/usb 仅当基线不足，沿用 ROW-197/199/204 先例）；无金钱/发枪；
 * TP 仅 prepareCityLootStand（computeStand+tpToPoint 强校验）；等待全部产品状态驱动。
 */
import {
  readPermState, listPermTargets, findPreparedContainer, pressEAndObserve, commandInteract,
  waitPermMenu, waitPermContainerOpened, closePermPanels, switchPermIdentity,
  observePoliceHiddenMenu, searchAndOpenContainer, cleanupPerm, NOTICE, readPermCooldowns,
} from "./b04-dev-b04-10.mjs";
import { prepareCityLootStand, readUsbState, readRunState, waitForActionEnd } from "./loot-interact.mjs";
import { registryKey, isConsumed, markConsumed } from "./resource-budget.mjs";
import { readContainerGameState } from "./b00-dev-b00-06.mjs";

export const BLOCKED_NOW_RE = /你必须先戴面具成为红名劫匪|成为红名劫匪/;
export const BLOCKED_POLICE_RE = /海湾巡警无法使用/;
export const BLOCKED_LOCKPICK_RE = /需要开锁器/;
export const BLOCKED_USB_RE = /USB 破解器/;
export const COOLDOWN_RE = /冷却中/;

/** 排除名单/分区规则（不写死 id，仅按产品分区语义排除锁闭房间与禁区）。 */
export const ZONE_EXCLUDE = {
  room: /RoomKey|VipKey|金库|vault|库房|军械/i,
  police: /(^|\s)police(\s|$)|grandhotel|gallery|bank|金库|vault/i,
};

/**
 * 枚举并按规则筛选候选（fresh：enabled/非 hidden/未 opened/looted/unlocked/不在 city.cooldowns/不在 consumed 台账/不在排除区）。
 * 返回 { candidates, fresh, tried, cooldownCount }。
 */
export async function listFreshTargets(page, {
  kinds, blueprintId = null, blueprintIds = null, excludeZoneRe = null, excludeZones = [], excludeIds = [], limit = 12,
  usbCooldownFilter = false,
} = {}) {
  const all = await listPermTargets(page, kinds);
  const cool = await readPermCooldowns(page);
  const usbCd = usbCooldownFilter ? new Set(Object.keys((await readUsbState(page).catch(() => null))?.cooldowns ?? {})) : null;
  const excludeSet = new Set(excludeIds ?? []);
  const zSet = new Set(excludeZones ?? []);
  const bpSet = blueprintIds ? new Set(blueprintIds) : (blueprintId ? new Set([blueprintId]) : null);
  const out = { candidates: all.length, fresh: [], tried: [], cooldownCount: cool.cooldowns.size };
  for (const t of all) {
    if (out.fresh.length >= limit) break;
    const tid = t.id;
    const targetKey = t.data?.target ? String(t.data.target) : tid;
    if (excludeSet.has(tid)) { out.tried.push({ id: tid, reason: "exclude-id" }); continue; }
    if (t.enabled === false || t.hidden === true) { out.tried.push({ id: tid, reason: "disabled-or-hidden" }); continue; }
    if (t.opened === true || t.looted === true || t.unlocked === true || t.broken === true) { out.tried.push({ id: tid, reason: "opened-or-looted" }); continue; }
    if (bpSet && !bpSet.has(t.blueprintId)) { continue; }
    const zoneText = `${t.zone ?? ""} ${t.zoneName ?? ""} ${t.roomName ?? ""}`;
    if (excludeZoneRe && excludeZoneRe.test(zoneText)) { out.tried.push({ id: tid, reason: "excluded-zone" }); continue; }
    if (zSet.has(t.zone)) { out.tried.push({ id: tid, reason: "excluded-zone" }); continue; }
    if (cool.cooldowns.has(tid) || cool.cooldowns.has(targetKey)) { out.tried.push({ id: tid, reason: "cooldown" }); continue; }
    if (usbCd && usbCd.has(tid)) { out.tried.push({ id: tid, reason: "usb-cooldown" }); continue; }
    const regKey = await registryKey(page, "container", tid);
    if (regKey && isConsumed(regKey)) { out.tried.push({ id: tid, reason: "consumed-registry" }); continue; }
    out.fresh.push({ ...t, regKey, targetKey, regKeyAny: regKey });
  }
  // 建筑级分区（非 room）优先，其次保持原顺序
  out.fresh.sort((a, b) => Number(a.zoneKind === "room") - Number(b.zoneKind === "room"));
  return out;
}

/**
 * 从 fresh 候选里逐个站位（prepareCityLootStand 强校验）并读菜单，按 blocked 文案/选项文本筛选命中者。
 * 返回 { ok, target, view, prep, tried, fresh }。
 */
export async function findPreparedFreshTarget(page, {
  kinds, blueprintId = null, blueprintIds = null, excludeZoneRe = null, excludeZones = [], excludeIds = [],
  requireBlocked = null, menuOptionText = null, maxTry = 6, distance = 1.2, limit = 14, usbCooldownFilter = false,
} = {}) {
  const fresh = await listFreshTargets(page, { kinds, blueprintId, blueprintIds, excludeZoneRe, excludeZones, excludeIds, limit, usbCooldownFilter });
  const tried = [...fresh.tried];
  let triedCount = 0;
  for (const t of fresh.fresh) {
    if (triedCount >= maxTry) break;
    triedCount += 1;
    const prep = await prepareCityLootStand(page, t, { distance, requireMenu: true }).catch((e) => ({ ok: false, reason: `eval-error:${String(e?.message ?? e)}` }));
    if (!prep.ok) {
      if (String(prep.reason ?? "").startsWith("oracle-invalid")) {
        return { ok: false, oracleInvalid: true, reason: prep.reason, tried, fresh: fresh.fresh.length };
      }
      tried.push({ id: t.id, reason: prep.reason ?? "stand-failed" });
      continue;
    }
    const view = await readPermState(page, t.id);
    const opt = view?.option ?? null;
    if (!opt) { tried.push({ id: t.id, reason: `menu-option-missing(menu=${JSON.stringify(view?.menuModel ?? null)})` }); continue; }
    if (menuOptionText && !menuOptionText.test(String(opt.text ?? ""))) { tried.push({ id: t.id, reason: `option-text-mismatch(${opt.text})` }); continue; }
    if (requireBlocked && !requireBlocked.test(String(opt.blocked ?? ""))) { tried.push({ id: t.id, reason: `blocked-mismatch(${opt.blocked ?? "null"})` }); continue; }
    return {
      ok: true, target: t, view, tried, fresh: fresh.fresh.length,
      prep: { ok: true, stand: prep.stand ?? null, tpOk: prep.tp?.ok === true, faceMethod: prep.face?.method ?? null, reach: prep.reach ?? null },
    };
  }
  return { ok: false, reason: `no-prepared-target(tried=${JSON.stringify(tried).slice(0, 520)})`, tried, fresh: fresh.fresh.length };
}

/**
 * 被 blocked/无权限时的标准观测：读菜单 blocked/DOM → 真实按 E → ctl.interact(use) 回执 → 回读；
 * 判定 blockedOk（blocked 匹配 expectBlockedRe）+ 无动作/未打开。
 * 联机路径 host.ts:3949-3961 把命令拒绝文案经 ev/toast 异步下发（commands.ts:80-90 同步返回值仅为本地预判），
 * 因此同时采集 commandInteract 后新增 toast，返回 feedbackText/rejectText 供断言使用（cmd.ackText 保持同步语义）。
 */
export async function observeBlockedAttempt(page, targetId, { test = null, testInfo = null, reason = "b04-11-blocked", before = null, expectBlockedRe = null, settleMs = 720 } = {}) {
  const st0 = before ?? (await readPermState(page, targetId));
  const press = await pressEAndObserve(page, targetId, { test, testInfo, reason: `${reason}-e`, before: st0, waitAction: false, settleMs });
  const toastsBefore = [...new Set([...(st0?.toasts ?? []), ...(press.toastsAdded ?? [])])];
  const cmd = await commandInteract(page, targetId, { option: "use" });
  const rejectRe = expectBlockedRe ?? /不可用|海湾巡警无法使用|你必须先戴面具成为红名劫匪|成为红名劫匪|需要开锁器|USB 破解器|冷却中|已充满/;
  let after = null;
  let feedback = [];
  const started = Date.now();
  while (Date.now() - started < 2_600) {
    after = await readPermState(page, targetId);
    feedback = (after?.toasts ?? []).filter((t) => !toastsBefore.includes(t));
    if (feedback.some((t) => rejectRe.test(String(t)))) break;
    await page.waitForTimeout(160).catch(() => undefined);
  }
  if (!after) after = await readPermState(page, targetId);
  const ackText = `${cmd.ack ?? ""} ${cmd.ret ?? ""}`.trim();
  const feedbackText = feedback.join(" | ");
  const rejectText = [ackText, feedbackText].filter(Boolean).join(" | ");
  const blocked = st0?.option?.blocked ?? null;
  const blockedOk = expectBlockedRe ? expectBlockedRe.test(String(blocked ?? "")) : Boolean(blocked);
  const opened = Boolean(press.boxOpened || after?.boxOpen === true);
  const noEffect = press.actionSeen !== true && !opened && !after?.action;
  return {
    before: {
      identity: st0?.identity ?? null, option: st0?.option ?? null, blocked,
      domDisabled: st0?.containerMenu?.domOption?.disabled === true, domOpen: st0?.interaction?.domOpen === true,
      menuModel: st0?.menuModel ?? null, boxOpen: st0?.boxOpen === true,
    },
    press: { ok: press.ok, actionSeen: press.actionSeen, action: press.action, boxOpened: press.boxOpened, toastsAdded: press.toastsAdded, ms: press.ms },
    cmd: { ack: cmd.ack ?? null, ret: cmd.ret ?? null, reason: cmd.reason ?? null, ackText, ms: cmd.ms ?? null },
    feedback, feedbackText, rejectText,
    after: { identity: after?.identity ?? null, option: after?.option ?? null, action: after?.action ?? null, boxOpen: after?.boxOpen === true, menuModel: after?.menuModel ?? null, toasts: after?.toasts ?? [] },
    blocked, blockedOk, ackText, noEffect, opened,
    ok: Boolean(blockedOk && noEffect && !opened),
  };
}

/** 等容器打开并等 mirrorBox 揭示稳定（items>0 或 pending===0；空箱按实际返回）。 */
export async function waitOpenAndReveal(page, targetId, { openTimeoutMs = 12_000, revealTimeoutMs = 5_000 } = {}) {
  const open = await waitPermContainerOpened(page, targetId, { timeoutMs: openTimeoutMs });
  let st = await readPermState(page, targetId);
  if (open.ok) {
    const t0 = Date.now();
    while (Date.now() - t0 < revealTimeoutMs) {
      if (st?.ok && (st.box?.itemCount > 0 || st.box?.pending === 0)) break;
      await page.waitForTimeout(160);
      st = await readPermState(page, targetId);
    }
  }
  const box = st?.box ?? {};
  const revealed = Boolean(Number(box.itemCount) > 0 || (box.pending === 0 && Number(box.slotsCount) > 0));
  return {
    open: { ok: open.ok, ms: open.ms, container: open.container ?? null },
    state: st, box, boxKey: st?.boxKey ?? null, boxOpen: st?.boxOpen === true, revealed,
    ok: Boolean(open.ok && st?.ok && st.boxOpen === true && revealed),
  };
}

/**
 * RN-0288 保险箱三身份（同一 city_safe 对象）：
 * civilian blocked NOW → police blocked notForPolice → criminal 菜单「开锁」unblocked → 真实 E → 动作(kind unlock/method lockpick)
 * → 等容器打开揭示（openLoot safe，box key city:<id>）。缺 lockpick 时返回 stage="menu-blocked" 供调用方补发/换候选。
 */
export async function runSafeThreeIdentity(page, target, { test = null, testInfo = null, reason = "b04-11-safe", hooks = {} } = {}) {
  const out = { kind: "city_safe", targetId: target.id, civilian: null, police: null, criminal: null, gm: [] };
  // ① 普通游客
  const vCiv = await readPermState(page, target.id);
  out.civilian = await observeBlockedAttempt(page, target.id, { test, testInfo, reason: `${reason}-civ`, before: vCiv, expectBlockedRe: BLOCKED_NOW_RE });
  if (typeof hooks.onCivilian === "function") await hooks.onCivilian(out.civilian).catch(() => undefined);

  // ② 巡警
  const swPol = await switchPermIdentity(page, "police", { timeoutMs: 12_000 });
  out.gm.push({ action: "switchIdentity(police)", ok: swPol.ok, reason: swPol.reason ?? null });
  if (!swPol.ok) {
    out.police = { ok: false, skipped: `gm-police:${swPol.reason ?? "unknown"}` };
    return out;
  }
  const vPol = await readPermState(page, target.id);
  out.police = await observeBlockedAttempt(page, target.id, { test, testInfo, reason: `${reason}-pol`, before: vPol, expectBlockedRe: BLOCKED_POLICE_RE });
  if (typeof hooks.onPolice === "function") await hooks.onPolice(out.police).catch(() => undefined);

  // ③ 红名
  const swCri = await switchPermIdentity(page, "criminal", { timeoutMs: 12_000 });
  out.gm.push({ action: "switchIdentity(criminal)", ok: swCri.ok, reason: swCri.reason ?? null });
  if (!swCri.ok) {
    out.criminal = { ok: false, skipped: `gm-criminal:${swCri.reason ?? "unknown"}` };
    return out;
  }
  const mw = await waitPermMenu(page, target.id, (s) => Boolean(s.option && !s.option.blocked), { timeoutMs: 5_000 });
  if (!mw.ok) {
    out.criminal = {
      ok: false, stage: "menu-blocked",
      reason: `menu-not-ready(option=${JSON.stringify(mw.state?.option ?? null)} menu=${JSON.stringify(mw.state?.menuModel ?? null)})`,
      option: mw.state?.option ?? null, state: mw.state ?? null,
      missingLockpick: BLOCKED_LOCKPICK_RE.test(String(mw.state?.option?.blocked ?? "")),
    };
    if (typeof hooks.onCriminalMenuBlocked === "function") await hooks.onCriminalMenuBlocked(out.criminal).catch(() => undefined);
    return out;
  }
  out.criminalMenu = { option: mw.state.option, menu: mw.state.menuModel, identity: mw.state.identity, invCounts: mw.state.invCounts ?? {} };
  if (typeof hooks.onCriminalMenu === "function") await hooks.onCriminalMenu({ state: mw.state }).catch(() => undefined);

  const press = await pressEAndObserve(page, target.id, { test, testInfo, reason: `${reason}-crim-e`, before: mw.state, waitAction: true, actionTimeoutMs: 3_000 });
  out.criminalPress = { ok: press.pressOk, guardReason: press.guardReason, actionSeen: press.actionSeen, action: press.action, boxOpened: press.boxOpened, ms: press.ms, toastsAdded: press.toastsAdded };
  if (typeof hooks.onAction === "function") await hooks.onAction({ press }).catch(() => undefined);
  if (!press.actionSeen) {
    out.criminal = { ok: false, stage: "action", reason: `no-action(${JSON.stringify(press.action)})`, press: out.criminalPress };
    return out;
  }
  const opened = await waitOpenAndReveal(page, target.id, { openTimeoutMs: 12_000 });
  if (typeof hooks.onOpened === "function") await hooks.onOpened({ press, opened }).catch(() => undefined);
  out.criminal = {
    ok: Boolean(press.actionSeen && opened.open.ok && opened.state?.boxOpen === true),
    actionSeen: true, action: press.action, open: opened.open,
    revealed: opened.revealed, box: opened.box, boxKey: opened.boxKey, boxOpen: opened.boxOpen,
    state: opened.state, identity: opened.state?.identity ?? null,
    stage: opened.open.ok && opened.state?.boxOpen === true ? "done" : "open",
    reason: opened.open.ok && opened.state?.boxOpen === true ? null : `box-not-opened(open=${opened.open.ok} boxOpen=${opened.state?.boxOpen} boxKey=${opened.boxKey})`,
  };
  if (out.criminal.ok) {
    const meta = { id: target.id, boxKey: opened.boxKey, row: `${reason}:safe`, run: process.env.RN_RUN_ID ?? null };
    const rk = target.regKeyAny ?? target.regKey ?? (await registryKey(page, "container", target.id));
    if (rk) markConsumed(rk, meta);
    if (opened.boxKey) markConsumed(await registryKey(page, "container", opened.boxKey), meta);
  }
  return out;
}

/**
 * RN-0289 寄存柜（bp_cupboard 储物柜载体）三身份：
 * civilian blocked NOW → police 入口隐藏（menu null / 真实 E 无动作 / ctl.interact「不可用」）→ criminal 菜单「搜索」可用 →
 * 真实 E → 搜索动作 → 容器打开揭示（box city:<id>）→ close 并登记消耗。
 */
export async function runLockerThreeIdentity(page, target, { test = null, testInfo = null, reason = "b04-11-locker", hooks = {} } = {}) {
  const out = { kind: "city_container/bp_cupboard", targetId: target.id, civilian: null, police: null, criminal: null, gm: [] };
  // ① 普通游客
  const vCiv = await readPermState(page, target.id);
  out.civilian = await observeBlockedAttempt(page, target.id, { test, testInfo, reason: `${reason}-civ`, before: vCiv, expectBlockedRe: BLOCKED_NOW_RE });
  if (typeof hooks.onCivilian === "function") await hooks.onCivilian(out.civilian).catch(() => undefined);

  // ② 巡警（普通货柜入口隐藏）
  const swPol = await switchPermIdentity(page, "police", { timeoutMs: 12_000 });
  out.gm.push({ action: "switchIdentity(police)", ok: swPol.ok, reason: swPol.reason ?? null });
  if (!swPol.ok) {
    out.police = { ok: false, skipped: `gm-police:${swPol.reason ?? "unknown"}` };
    return out;
  }
  const vPol = await readPermState(page, target.id);
  if (vPol?.menuModel == null) {
    const polObs = await observePoliceHiddenMenu(page, target.id, { test, testInfo, reason: `${reason}-pol`, before: vPol });
    out.police = { ok: polObs.ok, hiddenEntry: true, ...polObs };
  } else {
    const obs = await observeBlockedAttempt(page, target.id, { test, testInfo, reason: `${reason}-pol`, before: vPol, expectBlockedRe: BLOCKED_POLICE_RE });
    out.police = { ok: obs.ok, hiddenEntry: false, ...obs };
  }
  if (typeof hooks.onPolice === "function") await hooks.onPolice(out.police).catch(() => undefined);

  // ③ 红名
  const swCri = await switchPermIdentity(page, "criminal", { timeoutMs: 12_000 });
  out.gm.push({ action: "switchIdentity(criminal)", ok: swCri.ok, reason: swCri.reason ?? null });
  if (!swCri.ok) {
    out.criminal = { ok: false, skipped: `gm-criminal:${swCri.reason ?? "unknown"}` };
    return out;
  }
  const mw = await waitPermMenu(page, target.id, (s) => Boolean(s.option && !s.option.blocked), { timeoutMs: 5_000 });
  if (!mw.ok) {
    out.criminal = { ok: false, stage: "menu-blocked", reason: `menu-not-ready(option=${JSON.stringify(mw.state?.option ?? null)})`, option: mw.state?.option ?? null, state: mw.state ?? null };
    return out;
  }
  out.criminalMenu = { option: mw.state.option, menu: mw.state.menuModel, identity: mw.state.identity };
  if (typeof hooks.onCriminalMenu === "function") await hooks.onCriminalMenu({ state: mw.state }).catch(() => undefined);
  const search = await searchAndOpenContainer(page, target, {
    test, testInfo, reason: `${reason}-crim-search`, before: mw.state,
    hooks: { onOpen: typeof hooks.onOpened === "function" ? hooks.onOpened : undefined },
  });
  out.criminal = {
    ok: search.ok === true, stage: search.stage, reason: search.reason ?? null,
    actionSeen: search.actionSeen === true, action: search.action ?? null, press: search.press ?? null,
    open: search.open ?? null, box: search.box ?? null, boxKey: search.boxKey ?? null,
    boxOpen: search.state?.boxOpen === true, identity: search.state?.identity ?? null, state: search.state ?? null,
  };
  return out;
}

/**
 * RN-0290 电脑三身份（同一 city_computer）：
 * civilian blocked NOW → police blocked notForPolice → criminal 菜单「破解」可用（缺 usb/已充满/冷却中分别返回 stage）→
 * 真实 E → 动作 kind=hack、label 充能中...（dur≈hackSec）→ 等动作结束记录 usb fill/冷却副作用。
 */
export async function runComputerThreeIdentity(page, target, { test = null, testInfo = null, reason = "b04-11-pc", hooks = {}, hackTimeoutMs = 8_000 } = {}) {
  const out = { kind: "city_computer", targetId: target.id, civilian: null, police: null, criminal: null, gm: [] };
  const usbBefore = await readUsbState(page).catch(() => null);
  out.usbBefore = { count: usbBefore?.count ?? null, fillTotal: usbBefore?.fillTotal ?? null, fillable: usbBefore?.fillable?.length ?? null };
  // ① 普通游客
  const vCiv = await readPermState(page, target.id);
  out.civilian = await observeBlockedAttempt(page, target.id, { test, testInfo, reason: `${reason}-civ`, before: vCiv, expectBlockedRe: BLOCKED_NOW_RE });
  if (typeof hooks.onCivilian === "function") await hooks.onCivilian(out.civilian).catch(() => undefined);
  // ② 巡警
  const swPol = await switchPermIdentity(page, "police", { timeoutMs: 12_000 });
  out.gm.push({ action: "switchIdentity(police)", ok: swPol.ok, reason: swPol.reason ?? null });
  if (!swPol.ok) {
    out.police = { ok: false, skipped: `gm-police:${swPol.reason ?? "unknown"}` };
    return out;
  }
  const vPol = await readPermState(page, target.id);
  out.police = await observeBlockedAttempt(page, target.id, { test, testInfo, reason: `${reason}-pol`, before: vPol, expectBlockedRe: BLOCKED_POLICE_RE });
  if (typeof hooks.onPolice === "function") await hooks.onPolice(out.police).catch(() => undefined);
  // ③ 红名
  const swCri = await switchPermIdentity(page, "criminal", { timeoutMs: 12_000 });
  out.gm.push({ action: "switchIdentity(criminal)", ok: swCri.ok, reason: swCri.reason ?? null });
  if (!swCri.ok) {
    out.criminal = { ok: false, skipped: `gm-criminal:${swCri.reason ?? "unknown"}` };
    return out;
  }
  const mw = await waitPermMenu(page, target.id, (s) => Boolean(s.option), { timeoutMs: 5_000 });
  if (!mw.ok) {
    out.criminal = { ok: false, stage: "menu-missing", reason: `menu-missing(${mw.reason ?? "timeout"})`, state: mw.state ?? null };
    return out;
  }
  const opt = mw.state.option ?? null;
  const blockedText = String(opt?.blocked ?? "");
  out.criminalMenu = { option: opt, menu: mw.state.menuModel, identity: mw.state.identity, invCounts: mw.state.invCounts ?? {} };
  if (opt?.blocked) {
    let stage = "menu-blocked";
    if (COOLDOWN_RE.test(blockedText)) stage = "cooldown";
    else if (/已充满/.test(blockedText)) stage = "usb-full";
    else if (BLOCKED_USB_RE.test(blockedText)) stage = "missing-usb";
    out.criminal = { ok: false, stage, reason: `option-blocked(${blockedText})`, option: opt, state: mw.state };
    if (typeof hooks.onCriminalMenuBlocked === "function") await hooks.onCriminalMenuBlocked(out.criminal).catch(() => undefined);
    return out;
  }
  if (typeof hooks.onCriminalMenu === "function") await hooks.onCriminalMenu({ state: mw.state }).catch(() => undefined);
  const press = await pressEAndObserve(page, target.id, { test, testInfo, reason: `${reason}-crim-e`, before: mw.state, waitAction: true, actionTimeoutMs: 3_200 });
  out.criminalPress = { ok: press.pressOk, guardReason: press.guardReason, actionSeen: press.actionSeen, action: press.action, ms: press.ms, toastsAdded: press.toastsAdded };
  if (typeof hooks.onAction === "function") await hooks.onAction({ press }).catch(() => undefined);
  if (!press.actionSeen) {
    out.criminal = { ok: false, stage: "action", reason: `no-action(${JSON.stringify(press.action)})`, press: out.criminalPress };
    return out;
  }
  const hackAction = press.action;
  const endWait = await waitForActionEnd(page, { timeoutMs: hackTimeoutMs, pollMs: 120 }).catch(() => ({ ok: false, state: null }));
  await page.waitForTimeout(260).catch(() => undefined);
  const stAfter = await readPermState(page, target.id);
  const usbAfter = await readUsbState(page).catch(() => null);
  const runAfter = await readRunState(page).catch(() => null);
  out.usbAfter = {
    count: usbAfter?.count ?? null, fillTotal: usbAfter?.fillTotal ?? null,
    cooldownKeys: Object.keys(usbAfter?.cooldowns ?? {}), usbCdForTarget: Boolean(usbAfter?.cooldowns?.[target.id]),
  };
  out.criminal = {
    ok: Boolean(press.actionSeen && hackAction?.kind === "hack"),
    actionSeen: true, action: hackAction, actionEnded: endWait.ok === true,
    stage: "action",
    state: stAfter, identity: stAfter?.identity ?? null, optionAfter: stAfter?.option ?? null,
    runAfter: runAfter ? { points: runAfter.points, wanted: runAfter.wanted, cooldownKeys: Object.keys(runAfter.usbCooldowns ?? {}) } : null,
  };
  return out;
}

export { cleanupPerm, closePermPanels, findPreparedContainer, readContainerGameState, NOTICE };
