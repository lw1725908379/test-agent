/**
 * b04-dev-b04-12（ROW-227）专属 flow：货物（city_cargo）、安防面板（city_alarm）、寄存柜游客点击（city_container/bp_cupboard）
 * 三身份权限对照与收尾（复原面板/放下货物）。复用 b04-dev-b04-10/11 共享 primitives。
 *
 * 产品依据（D:/codes/redname @ e33eb722bb，只读；redname-server @ ad3966a 只读）：
 * - 货物 city_cargo（core/systems/city/index.ts:1450-1535）：cargoPickupBlock：bp 存在时 isFactionAllowedByLoot
 *   （cargo_carry allowedFactions ["criminal"]）→ civilian NOTICE.becomeCriminal、police NOTICE.notForPolice、其他 unavailable；
 *   再判 ch.cargo→NOTICE.holdingCargo、empty（动态未 roll/cargo 空或已 looted）→NOTICE.empty；菜单 option「拿走货物」；
 *   begin { dur: bp.actionSec 0.5、midAt ≈ dur*0.45、label「搬起中...」、kind=lootActionAnimToKind(carry)="cargoPickup" } →
 *   mid grabCityCargo（ch.cargo=cargoId、ch.active=-1、data.looted=true / 动态 settleDynamicCargoGrab 隐藏同组、
 *   cityCrime cargo +2）→ done。放下：core/systems/drops.ts:586-602 putDownCargo（dropCargo=Backquote；
 *   b00-dev-b00-13 dropHeldCargoByBackquote）。
 * - 安防面板 city_alarm（core/systems/city/security.ts:193-265）：sec_alarm_panel allowedFactions ["criminal","police"]；
 *   police：allowed 时仅 `data.alarm && on-duty(playerShift)` 返回 [{id:"repair",text:"修复安保电箱"}]，否则 menu null
 *   （入口隐藏；interactAs menu=null → 「不可用」；begin 兜底 notForPolice）；civilian：blocked=securityFactionBlockNotice
 *   → NOTICE.becomeCriminal，option「停用」；criminal：alarm=false → option「停用」unblocked → begin
 *   { dur: panelHackSec=5s、label「破坏中...」、kind "breach"、method "hack" } → done data.alarm=true、disablePanelAlarm、
 *   cityCrime(hack,12)、noise；alarm=true → blocked=NOTICE.alarmDisabled「警报已关闭」。修复（收尾）：执勤巡警在同面板
 *   option repair → begin { dur: panelRepairSec=5s、label「修复中...」、kind "unlock"、method "repair" } → done
 *   data.alarm=false、pay("panel_repair", reward) 进 shift.earnings。
 * - 寄存柜游客点击（RN-0293）：同 b04-dev-b04-11（city_container + bp_cupboard；civilian blocked becomeCriminal）。
 *
 * 约束：GM 仅身份切换/清敌；无物品/金钱 GM；TP 仅 computeSecurityPanelStand+tpToPoint 或 prepareCityLootStand；
 * 等待全部产品状态驱动（菜单/动作/cargo/alarm）。
 */
import { act } from "./guard.mjs";
import { pressE } from "./container.mjs";
import { tpToPoint } from "./start.mjs";
import { faceWithPrompt } from "./stand.mjs";
import { prepareCityLootStand } from "./loot-interact.mjs";
import { readContainerGameState, containerIsOpen } from "./b00-dev-b00-06.mjs";
import { listSecurityPanels, computeSecurityPanelStand } from "./security-panel.mjs";
import { waitUsableCargoCandidates, dropHeldCargoByBackquote } from "./b00-dev-b00-13.mjs";
import { countGroundCargo, waitStudioActionEnd } from "./t1-safe-cargo.mjs";
import { readCustodyState } from "./b04-dev-b04-06.mjs";
import {
  readPermState, listPermTargets, pressEAndObserve, commandInteract, waitPermMenu,
  closePermPanels, switchPermIdentity, observePoliceHiddenMenu, cleanupPerm, NOTICE, readPermCooldowns,
} from "./b04-dev-b04-10.mjs";
import { observeBlockedAttempt, BLOCKED_NOW_RE, BLOCKED_POLICE_RE } from "./b04-dev-b04-11.mjs";
import { registryKey, isConsumed, markConsumed } from "./resource-budget.mjs";

export const CARGO_EXCLUDE_RE = /RoomKey|VipKey|vault|armory|police|bank|金库|军械/i;
export const ALARM_DISABLED_RE = /警报已关闭/;

/**
 * 找并站好一个可用货物点位（真实「拿走货物」候选：data.cargo 非空、未 looted、非锁闭房间/禁区、非冷却/已消耗）：
 * waitUsableCargoCandidates（动态占位需服务端 roll）→ 按分区过滤 → prepareCityLootStand 强校验 → 读菜单（civilian blocked）。
 */
export async function findPreparedCargo(page, { excludeIds = [], maxTry = 10, distance = 1.2, waitTimeoutMs = 10_000 } = {}) {
  const wait = await waitUsableCargoCandidates(page, { timeoutMs: waitTimeoutMs });
  const meta = await listPermTargets(page, ["city_cargo"]);
  const metaById = new Map((meta ?? []).map((t) => [t.id, t]));
  const cool = await readPermCooldowns(page);
  const excluded = new Set(excludeIds ?? []);
  const tried = [];
  let triedCount = 0;
  for (const cand of wait.candidates ?? []) {
    if (triedCount >= maxTry) break;
    if (!cand?.id || excluded.has(cand.id)) continue;
    const m = metaById.get(cand.id) ?? {};
    const zoneText = `${cand.zone ?? m.zone ?? ""} ${m.zoneName ?? ""}`;
    if (m.zoneKind === "room" || CARGO_EXCLUDE_RE.test(zoneText)) { tried.push({ id: cand.id, reason: "excluded-zone" }); continue; }
    if (cool.cooldowns.has(cand.id)) { tried.push({ id: cand.id, reason: "cooldown" }); continue; }
    const rk = await registryKey(page, "container", cand.id);
    if (rk && isConsumed(rk)) { tried.push({ id: cand.id, reason: "consumed-registry" }); continue; }
    triedCount += 1;
    const target = {
      ...m, id: cand.id,
      kind: "city_cargo", label: cand.label ?? m.label ?? null,
      x: Number(cand.x ?? m.x), z: Number(cand.z ?? m.z),
      y: Number.isFinite(Number(cand.y ?? m.y)) ? Number(cand.y ?? m.y) : 0.2,
      zone: cand.zone ?? m.zone ?? null, zoneName: m.zoneName ?? null, zoneKind: m.zoneKind ?? null,
      blueprintId: cand.blueprintId ?? m.blueprintId ?? null,
      data: cand.data ?? m.data ?? null, regKey: rk,
    };
    const prep = await prepareCityLootStand(page, target, { distance, requireMenu: true }).catch((e) => ({ ok: false, reason: `eval-error:${String(e?.message ?? e)}` }));
    if (!prep.ok) {
      if (String(prep.reason ?? "").startsWith("oracle-invalid")) return { ok: false, oracleInvalid: true, reason: prep.reason, tried, usableCount: (wait.candidates ?? []).length };
      tried.push({ id: cand.id, reason: prep.reason ?? "stand-failed" });
      continue;
    }
    const view = await readPermState(page, cand.id);
    if (!view?.ok) { tried.push({ id: cand.id, reason: view?.reason ?? "state-unavailable" }); continue; }
    if (!view.option) { tried.push({ id: cand.id, reason: `menu-missing(menu=${JSON.stringify(view.menuModel ?? null)})` }); continue; }
    if (view.target?.data?.looted === true) { tried.push({ id: cand.id, reason: "looted" }); continue; }
    return {
      ok: true, target, view, tried,
      usableCount: (wait.candidates ?? []).length, allCount: wait.allCount ?? null, sample: wait.sample ?? [],
      prep: { ok: true, stand: prep.stand ?? null, tpOk: prep.tp?.ok === true, faceMethod: prep.face?.method ?? null, reach: prep.reach ?? null },
    };
  }
  return { ok: false, reason: `no-prepared-cargo(usable=${(wait.candidates ?? []).length} tried=${JSON.stringify(tried).slice(0, 420)})`, tried, usableCount: (wait.candidates ?? []).length, sample: wait.sample ?? [] };
}

/**
 * RN-0291 货物三身份（同一 city_cargo）：
 * civilian blocked NOW（按 E 无搬运动作/未持有货物）→ police blocked notForPolice（按 E 无动作）→
 * criminal 菜单「拿走货物」unblocked → 真实按 E → 轮询动作（cargoPickup/搬起中...）与 ch.cargo 置位、目标 looted/隐藏。
 */
export async function runCargoThreeIdentity(page, target, { test = null, testInfo = null, reason = "b04-12-cargo", hooks = {} } = {}) {
  const out = { kind: "city_cargo", targetId: target.id, civilian: null, police: null, criminal: null, gm: [] };
  out.cargoBefore = await page.evaluate(() => {
    return window.__game?.loc?.player?.cargo ?? null;
  }).catch(() => null);
  // ① 普通游客
  const vCiv = await readPermState(page, target.id);
  if (typeof hooks.onCivilianMenu === "function") await hooks.onCivilianMenu({ state: vCiv }).catch(() => undefined);
  out.civilian = await observeBlockedAttempt(page, target.id, { test, testInfo, reason: `${reason}-civ`, before: vCiv, expectBlockedRe: BLOCKED_NOW_RE });
  out.civilian.cargoAfter = (await readPermState(page, target.id))?.player?.cargo ?? null;
  if (typeof hooks.onCivilian === "function") await hooks.onCivilian(out.civilian).catch(() => undefined);

  // ② 巡警
  const swPol = await switchPermIdentity(page, "police", { timeoutMs: 12_000 });
  out.gm.push({ action: "switchIdentity(police)", ok: swPol.ok, reason: swPol.reason ?? null });
  if (!swPol.ok) {
    out.police = { ok: false, skipped: `gm-police:${swPol.reason ?? "unknown"}` };
    return out;
  }
  const vPol = await readPermState(page, target.id);
  if (typeof hooks.onPoliceMenu === "function") await hooks.onPoliceMenu({ state: vPol }).catch(() => undefined);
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
      ok: false, stage: "menu-blocked", option: mw.state?.option ?? null,
      reason: `menu-not-ready(option=${JSON.stringify(mw.state?.option ?? null)})`, state: mw.state ?? null,
    };
    if (typeof hooks.onCriminalMenuBlocked === "function") await hooks.onCriminalMenuBlocked(out.criminal).catch(() => undefined);
    return out;
  }
  out.criminalMenu = {
    option: mw.state.option, menuTitle: mw.state.menuModel?.title ?? "",
    cargoId: mw.state.target?.data?.cargo ?? null, identity: mw.state.identity,
  };
  if (typeof hooks.onCriminalMenu === "function") await hooks.onCriminalMenu({ state: mw.state }).catch(() => undefined);

  const pressRes = await act(page, () => pressE(page), {
    test, testInfo, reason: `${reason}-crim-e`, allowPromptMenu: true, aliveProbe: false,
  }).catch((e) => ({ error: String(e?.message ?? e).slice(0, 140) }));
  const pressOk = pressRes?.error == null;
  const started = Date.now();
  let last = null; let actionSeen = false; let action = null; let held = false; let actionDoneAt = null;
  while (Date.now() - started < 5_000) {
    last = await readPermState(page, target.id);
    if (last?.ok) {
      if (last.action && !actionSeen) { actionSeen = true; action = last.action; }
      if (last.player?.cargo) held = true;
      if (held && last.action == null) { actionDoneAt = Date.now() - started; break; }
    }
    await page.waitForTimeout(95);
  }
  const end = await waitStudioActionEnd(page, { timeoutMs: 4_500, pollMs: 120 }).catch(() => ({ ok: false, state: null }));
  const after = await readPermState(page, target.id);
  const cargoId = after?.player?.cargo ?? last?.player?.cargo ?? null;
  out.criminalPress = { ok: pressOk, error: pressRes?.error ?? null, actionSeen, action, ms: actionDoneAt };
  out.criminal = {
    ok: Boolean(pressOk && held && Boolean(cargoId)),
    actionSeen, action, actionEnded: end.ok === true,
    cargoId, held,
    targetAfter: {
      exists: Boolean(after?.target), live: after?.target?.live === true,
      looted: after?.target?.data?.looted === true, hidden: after?.target?.hidden === true,
      enabled: after?.target?.enabled !== false, cargo: after?.target?.data?.cargo ?? null,
    },
    identity: after?.identity ?? null,
    reason: pressOk && held && cargoId ? null : `cargo-not-held(pressOk=${pressOk} held=${held} cargo=${cargoId} action=${JSON.stringify(action)})`,
  };
  if (typeof hooks.onTaken === "function") await hooks.onTaken(out.criminal).catch(() => undefined);
  return out;
}

/** 反引号放下手持货物并核对地面件数（收尾；返回 groundBefore/After）。 */
export async function dropCargoAfterRun(page, { cargoId = null, testInfo = null, reason = "b04-12-drop" } = {}) {
  const groundBefore = cargoId ? await countGroundCargo(page, cargoId).catch(() => null) : null;
  const drop = await dropHeldCargoByBackquote(page, { cargoId, expectedGround: null, testInfo, reason });
  const groundAfter = cargoId ? await countGroundCargo(page, cargoId).catch(() => null) : null;
  return {
    ok: drop.ok === true, reason: drop.reason ?? null, ground: drop.ground ?? null,
    groundBefore, groundAfter,
    cargoAfter: drop.state?.cargo ?? null, actionAfter: drop.state?.action ?? null,
  };
}

/**
 * 找并站好一个 alarm=false 的安防面板（city_alarm）：computeSecurityPanelStand → tpToPoint → faceWithPrompt(menu 存在)；
 * 要求 civilian 下菜单 option「停用」blocked 含 becomeCriminal。
 */
export async function findPreparedAlarmPanel(page, { excludeIds = [], maxTry = 5 } = {}) {
  const panels = await listSecurityPanels(page);
  const excluded = new Set(excludeIds ?? []);
  const tried = [];
  let triedCount = 0;
  for (const p of panels ?? []) {
    if (!p?.id || excluded.has(p.id)) continue;
    if (p.alarm === true) { tried.push({ id: p.id, reason: "alarm-already-true" }); continue; }
    if (triedCount >= maxTry) break;
    triedCount += 1;
    const computed = await computeSecurityPanelStand(page, p, { distance: 1.5 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    if (!computed.ok) { tried.push({ id: p.id, reason: `no-stand:${computed.reason ?? "none"}` }); continue; }
    const tp = await tpToPoint(page, computed.stand, { tolX: 0.35, tolZ: 0.35, tolY: 0.6 });
    if (!tp.ok) { tried.push({ id: p.id, reason: `tp:${tp.reason}` }); continue; }
    const target = { id: p.id, label: p.label, x: p.x, y: p.y, z: p.z, radius: p.radius, yaw: p.yaw };
    const facingOk = async () => {
      const st = await readPermState(page, p.id);
      // 真实 E 走 render/input.ts:1101 的 worldMenu(g,loc,view.yaw)（menuOf 不校验朝向/优先级），
      // 故站位就绪必须以产品世界菜单 __loop.input.interaction 指向该面板为准。
      return Boolean(st?.ok && st.option && st.menuModel && st.interaction?.worldId === `inter:${p.id}`);
    };
    const face = await faceWithPrompt(page, target, { timeoutMs: 5_000, isFacingOk: facingOk });
    if (!face.ok) { tried.push({ id: p.id, reason: `face:${face.reason ?? "no-prompt"}` }); continue; }
    const view = await readPermState(page, p.id);
    if (view.interaction?.worldId !== `inter:${p.id}`) { tried.push({ id: p.id, reason: `world-menu-not-target(${view.interaction?.worldId ?? "none"})` }); continue; }
    if (!view?.option) { tried.push({ id: p.id, reason: `menu-option-missing(menu=${JSON.stringify(view?.menuModel ?? null)})` }); continue; }
    if (!BLOCKED_NOW_RE.test(String(view.option.blocked ?? ""))) { tried.push({ id: p.id, reason: `blocked-mismatch(${view.option.blocked ?? "null"})` }); continue; }
    return { ok: true, panel: p, target, view, face: { ok: true, method: face.method ?? null }, tried, panels: panels.length };
  }
  return { ok: false, reason: `no-prepared-panel(tried=${JSON.stringify(tried).slice(0, 420)})`, tried, panels: (panels ?? []).length };
}

/**
 * RN-0292 安防面板三身份（同一 city_alarm，初始 alarm=false）：
 * civilian blocked NOW → police 入口隐藏（alarm=false 且非修复条件 → menu null；真实 E 无动作；ctl.interact「不可用」）→
 * criminal 菜单「停用」unblocked → 真实按 E → 动作（kind breach / method hack / label 破坏中...，dur≈5s）→
 * 等完成 data.alarm=true（记录动作与状态）。
 */
export async function runAlarmPanelThreeIdentity(page, panel, { test = null, testInfo = null, reason = "b04-12-panel", hooks = {}, alarmTimeoutMs = 10_000 } = {}) {
  const out = { kind: "city_alarm", panelId: panel.id, civilian: null, police: null, criminal: null, gm: [] };
  // ① 普通游客
  const vCiv = await readPermState(page, panel.id);
  if (typeof hooks.onCivilianMenu === "function") await hooks.onCivilianMenu({ state: vCiv }).catch(() => undefined);
  out.civilian = await observeBlockedAttempt(page, panel.id, { test, testInfo, reason: `${reason}-civ`, before: vCiv, expectBlockedRe: BLOCKED_NOW_RE });
  out.civilian.alarmAfter = (await readPermState(page, panel.id))?.target?.data?.alarm === true;
  if (typeof hooks.onCivilian === "function") await hooks.onCivilian(out.civilian).catch(() => undefined);

  // ② 巡警（alarm=false → menu null 入口隐藏）
  const swPol = await switchPermIdentity(page, "police", { timeoutMs: 12_000 });
  out.gm.push({ action: "switchIdentity(police)", ok: swPol.ok, reason: swPol.reason ?? null });
  if (!swPol.ok) {
    out.police = { ok: false, skipped: `gm-police:${swPol.reason ?? "unknown"}` };
    return out;
  }
  const vPol = await readPermState(page, panel.id);
  if (vPol?.menuModel == null) {
    const polObs = await observePoliceHiddenMenu(page, panel.id, { test, testInfo, reason: `${reason}-pol`, before: vPol });
    out.police = {
      ok: polObs.ok === true, hiddenEntry: true,
      before: { identity: vPol.identity, menuModel: null, option: null, domOpen: vPol.interaction?.domOpen === true, alarm: vPol.target?.data?.alarm === true },
      press: polObs.press, cmd: polObs.cmd, rejectText: polObs.rejectText, feedback: polObs.feedback,
      after: polObs.after, opened: polObs.opened === true,
    };
  } else {
    // 罕见：巡警菜单存在（如 alarm 已 true 且执勤会显示修复）——记录实际，不伪称隐藏
    const obs = await observeBlockedAttempt(page, panel.id, { test, testInfo, reason: `${reason}-pol`, before: vPol, expectBlockedRe: BLOCKED_POLICE_RE });
    out.police = {
      ok: false, hiddenEntry: false, unexpectedMenu: vPol.menuModel,
      before: { identity: vPol.identity, menuModel: vPol.menuModel, option: vPol.option ?? null, alarm: vPol.target?.data?.alarm === true },
      press: obs.press, cmd: obs.cmd, after: obs.after, opened: obs.opened === true,
      reason: `police-menu-unexpected(${JSON.stringify(vPol.menuModel?.options ?? null)})`,
    };
  }
  if (typeof hooks.onPolice === "function") await hooks.onPolice(out.police).catch(() => undefined);

  // ③ 红名：停用安防
  const swCri = await switchPermIdentity(page, "criminal", { timeoutMs: 12_000 });
  out.gm.push({ action: "switchIdentity(criminal)", ok: swCri.ok, reason: swCri.reason ?? null });
  if (!swCri.ok) {
    out.criminal = { ok: false, skipped: `gm-criminal:${swCri.reason ?? "unknown"}` };
    return out;
  }
  const mw = await waitPermMenu(page, panel.id, (s) => Boolean(s.option && !s.option.blocked
    && s.interaction?.worldId === `inter:${panel.id}`), { timeoutMs: 5_000 });
  if (!mw.ok) {
    const opt = mw.state?.option ?? null;
    out.criminal = {
      ok: false, stage: opt && ALARM_DISABLED_RE.test(String(opt.blocked ?? "")) ? "alarm-disabled" : "menu-blocked",
      option: opt, reason: `menu-not-ready(option=${JSON.stringify(opt)} worldId=${mw.state?.interaction?.worldId ?? "none"})`, state: mw.state ?? null,
    };
    return out;
  }
  out.criminalMenu = {
    option: mw.state.option, title: mw.state.menuModel?.title ?? "",
    alarmBefore: mw.state.target?.data?.alarm === true, identity: mw.state.identity,
    worldId: mw.state.interaction?.worldId ?? null,
  };
  if (typeof hooks.onCriminalMenu === "function") await hooks.onCriminalMenu({ state: mw.state }).catch(() => undefined);

  const pressRes = await act(page, () => pressE(page), {
    test, testInfo, reason: `${reason}-crim-e`, allowPromptMenu: true, aliveProbe: false,
  }).catch((e) => ({ error: String(e?.message ?? e).slice(0, 140) }));
  const pressOk = pressRes?.error == null;
  const started = Date.now();
  let last = null; let actionSeen = false; let action = null; let alarmTrue = false;
  while (Date.now() - started < alarmTimeoutMs) {
    last = await readPermState(page, panel.id);
    if (last?.ok) {
      if (last.action && !actionSeen) { actionSeen = true; action = last.action; }
      if (last.target?.data?.alarm === true && last.action == null) { alarmTrue = true; break; }
    }
    await page.waitForTimeout(120);
  }
  // 再等动作彻底结束（alarm 置位在 done 后 action 立即清）
  const end = await waitStudioActionEnd(page, { timeoutMs: 3_000, pollMs: 120 }).catch(() => ({ ok: false, state: null }));
  const after = await readPermState(page, panel.id);
  if (after?.action && !actionSeen) { actionSeen = true; action = after.action; }
  if (after?.target?.data?.alarm === true) alarmTrue = true;
  out.criminalPress = { ok: pressOk, error: pressRes?.error ?? null, actionSeen, action, ms: Date.now() - started };
  out.criminal = {
    ok: Boolean(pressOk && alarmTrue && actionSeen),
    actionSeen, action, actionEnded: end.ok === true,
    alarmBefore: false, alarmAfter: after?.target?.data?.alarm === true, alarmTrue,
    optionAfter: after?.option ?? null, menuAfter: after?.menuModel ?? null,
    identity: after?.identity ?? null,
    reason: pressOk && alarmTrue && actionSeen ? null : `alarm-not-disabled(pressOk=${pressOk} actionSeen=${actionSeen} alarmAfter=${after?.target?.data?.alarm} action=${JSON.stringify(action)})`,
  };
  if (typeof hooks.onDisabled === "function") await hooks.onDisabled(out.criminal).catch(() => undefined);
  return out;
}

/**
 * 收尾恢复：执勤巡警（GM 切 police，setIdentityAndWait 等 shift.preset 执勤）在同面板读菜单「修复安保电箱」(id repair)
 * → 真实按 E（失败回退产品命令 ctl.interact option=repair）→ 等动作结束且 data.alarm=false（≤10s）。
 * 返回 { ok, via, action, alarmBefore, alarmAfter, earningsDelta, ... }；失败不伪造，由 spec 记 limitation。
 */
export async function repairAlarmPanelAsCop(page, panelId, { test = null, testInfo = null, reason = "b04-12-repair", hooks = {}, timeoutMs = 10_000 } = {}) {
  const out = { ok: false, stage: "switch", reason: null, panelId };
  const sw = await switchPermIdentity(page, "police", { timeoutMs: 12_000 });
  out.gm = { ok: sw.ok, reason: sw.reason ?? null };
  if (!sw.ok) return { ...out, reason: `gm-police:${sw.reason ?? "unknown"}` };
  const v = await readPermState(page, panelId);
  out.menu = { option: v?.option ?? null, menuModel: v?.menuModel ?? null, identity: v?.identity ?? null, alarm: v?.target?.data?.alarm === true };
  out.alarmBefore = v?.target?.data?.alarm === true;
  if (!v?.option || String(v.option.id ?? "") !== "repair") {
    return { ...out, stage: "menu", reason: `repair-option-missing(option=${JSON.stringify(v?.option ?? null)} menu=${JSON.stringify(v?.menuModel ?? null)} alarm=${out.alarmBefore})` };
  }
  const shiftBefore = (await readCustodyState(page))?.police?.shift ?? null;
  const press = await pressEAndObserve(page, panelId, { test, testInfo, reason: `${reason}-e`, before: v, waitAction: true, actionTimeoutMs: 2_800 });
  out.press = { ok: press.pressOk, guardReason: press.guardReason, actionSeen: press.actionSeen, action: press.action, ms: press.ms };
  let via = press.actionSeen ? "key" : null;
  if (!press.actionSeen) {
    const cmd = await commandInteract(page, panelId, { option: "repair" });
    out.cmd = { ack: cmd.ack ?? null, ret: cmd.ret ?? null, ackText: `${cmd.ack ?? ""} ${cmd.ret ?? ""}`.trim() };
    via = "command";
  }
  out.via = via;
  const started = Date.now();
  let last = null; let actionSeen = press.actionSeen; let action = press.action ?? null;
  while (Date.now() - started < timeoutMs) {
    last = await readPermState(page, panelId);
    if (last?.action && !actionSeen) { actionSeen = true; action = last.action; }
    if (last?.target?.data?.alarm === false && last?.action == null) break;
    await page.waitForTimeout(130);
  }
  const stAfter = await readPermState(page, panelId);
  const shiftAfter = (await readCustodyState(page))?.police?.shift ?? null;
  out.action = action; out.actionSeen = actionSeen;
  out.after = { alarm: stAfter?.target?.data?.alarm === true, identity: stAfter?.identity ?? null, option: stAfter?.option ?? null, action: stAfter?.action ?? null };
  out.earningsBefore = shiftBefore?.earnings ?? null;
  out.earningsAfter = shiftAfter?.earnings ?? null;
  out.earningsDelta = (Number(shiftAfter?.earnings ?? 0) || 0) - (Number(shiftBefore?.earnings ?? 0) || 0);
  out.ok = Boolean(out.alarmBefore === true && stAfter?.target?.data?.alarm === false && (actionSeen || via === "command"));
  out.stage = out.ok ? "done" : "repair";
  out.reason = out.ok ? null : `repair-not-complete(alarmBefore=${out.alarmBefore} alarmAfter=${stAfter?.target?.data?.alarm} actionSeen=${actionSeen} cmd=${JSON.stringify(out.cmd ?? null)})`;
  if (typeof hooks.onRepaired === "function") await hooks.onRepaired(out).catch(() => undefined);
  return out;
}

/** RN-0293 寄存柜游客点击：civilian 菜单 blocked NOW → 真实按 E → 容器未打开、无动作、身份仍 civilian。 */
export async function runLockerCivilianClick(page, target, { test = null, testInfo = null, reason = "b04-12-locker", hooks = {} } = {}) {
  const v = await readPermState(page, target.id);
  if (typeof hooks.onMenu === "function") await hooks.onMenu({ state: v }).catch(() => undefined);
  const press = await pressEAndObserve(page, target.id, { test, testInfo, reason: `${reason}-e`, before: v, waitAction: false, settleMs: 750 });
  const cs = await readContainerGameState(page, target.id).catch(() => null);
  const opened = Boolean(press.boxOpened || containerIsOpen(cs ?? {}, target.id));
  const out = {
    kind: "city_container/bp_cupboard", targetId: target.id,
    menu: {
      option: v.option ?? null, blocked: v.option?.blocked ?? null, text: v.option?.text ?? null,
      domDisabled: v.containerMenu?.domOption?.disabled === true,
      domOpen: v.interaction?.domOpen === true, title: v.menuModel?.title ?? "",
    },
    press: { ok: press.ok, actionSeen: press.actionSeen, action: press.action, toastsAdded: press.toastsAdded, ms: press.ms },
    opened, boxOpen: press.state?.boxOpen === true, boxKey: press.boxKey ?? null,
    identityAfter: press.state?.identity ?? null, containerState: cs,
  };
  out.ok = Boolean(BLOCKED_NOW_RE.test(String(v.option?.blocked ?? "")) && !opened && press.actionSeen !== true && press.state?.identity === "civilian");
  if (typeof hooks.onAfter === "function") await hooks.onAfter(out).catch(() => undefined);
  return out;
}

/** 收尾：关面板 → 若手持货物则反引号放下 → 恢复身份基线 → 清刷敌。返回汇总（不抛异常）。 */
export async function cleanupCargoAndPanels(page, { cargoId = null, identityBaseline = "civilian", testInfo = null, reason = "b04-12-cleanup", test = null } = {}) {
  const out = { drop: null, panels: null, cleanup: null };
  try {
    const st = await readPermState(page, null);
    const held = st?.player?.cargo ?? null;
    if (held) out.drop = await dropCargoAfterRun(page, { cargoId: held, testInfo, reason: `${reason}-held` });
  } catch { out.drop = { ok: false, reason: "drop-throw" }; }
  try { out.panels = await closePermPanels(page); } catch { out.panels = { ok: false }; }
  try { out.cleanup = await cleanupPerm(page, { identityBaseline, testInfo, reason, test }); } catch (e) { out.cleanup = { error: String(e?.message ?? e).slice(0, 120) }; }
  return out;
}

export { readPermState, switchPermIdentity, readCustodyState, NOTICE, markConsumed, registryKey };
