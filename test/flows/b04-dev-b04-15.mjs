/**
 * b04-dev-b04-15（ROW-230）专属 flow：钥匙门巡警 vs 红名行为 + 本地地图（M）标记读取/分类/开关/残留探针。
 * 复用 b04-dev-b04-10（readPermState/pressEAndObserve/commandInteract/switchPermIdentity）、b04-dev-b04-01（readPoliceState）、
 * door（pickDoor/standAtDoor/readDoor/installDoorObserver/readDoorEvents/resolveKeyIdForLock）、b00-dev-b00-09（readDoorMenuState）、
 * mask（ensureCriminal/readMaskState）、b01-dev-b01-12（openLocalMap/readCityMapState/closePanelSafe/readCityMapKey）、gm。
 *
 * 产品依据（D:/codes/redname @ e33eb722bb，只读）：
 * - 门菜单 drops.ts:626-810：hasKey→{id:"key",text:"开锁",blocked:roleBlock}；ordinary→force/silent+lockpick；
 *   roleBlock=securityFactionBlockNotice(doorBlueprintKeyFor(lock),faction)（security.ts:315-325,352-368）；
 *   security-blueprints.json：sec_door_room_key（RoomKey/VipKey）allowedFactions=["criminal"]；breakable_door 默认 ["criminal"]；
 *   sec_door_police_holding []（menu null）。→ 执勤巡警持钥匙时「开锁」选项存在但 blocked=NOTICE.notForPolice「海湾巡警无法使用」
 *   （begin 在 roleBlock 返回，不扣钥匙/不动作/不 noise/不 openDoor）；红名（criminal）持同钥匙「开锁」unblocked →
 *   begin {label:"操作中",kind:"unlock",method:"key"}（非 breach/force）→ done 扣 1 把 key + openDoor(door,"key",false)。
 * - 地图标记：ui/panels/map.ts:187-210,245-300,560-800,1940-1972；ui-shared/mapIdentity.ts:97-103,144-170,240-290；
 *   core/systems/city/pins.ts:22-86,123-140,286-324；city-map-view/markers.ts:48-85,144-170,299-345（.rn-pc-cm-marker
 *   [data-marker-id] + is-radar-cop/is-radar-crim/is-police-car/is-keylock/is-timed-event 等 class）；
 *   ROLE_PIN_VIEWERS：alarm/backup 仅 police；heist police+criminal；bank/mostWanted 三身份；
 *   keyLocksVisibleForIdentity=identity!=="police"；policeRadarContacts/policeVehicleContacts：police 全见，平民/劫匪仅持警用电台时见 200m 雷达圈。
 * - M 开关：render/input.ts:950-1005（运行时键位 menu.map 对 panels.has(m.panel) toggle；Escape 关闭当前面板）。
 */
import { pollUntil } from "./poll.mjs";
import { readPermState, switchPermIdentity, pressEAndObserve, commandInteract } from "./b04-dev-b04-10.mjs";
import { readPoliceState } from "./b04-dev-b04-01.mjs";
import { pickDoor, readDoor, standAtDoor, installDoorObserver, readDoorEvents, resolveKeyIdForLock } from "./door.mjs";
import { readDoorMenuState } from "./b00-dev-b00-09.mjs";
import { gmEnsureItemCount, gmReadInvCount } from "./gm.mjs";
import { ensureCriminal, readMaskState } from "./mask.mjs";
import { openLocalMap, readCityMapState, closePanelSafe, readCityMapKey } from "./b01-dev-b01-12.mjs";
import { act } from "./guard.mjs";
import { closePanels } from "./identity.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";

const clip = (v, n = 360) => String(v ?? "").slice(0, n);
const callHook = async (hooks, name, payload) => {
  if (!hooks || typeof hooks[name] !== "function") return;
  await hooks[name](payload).catch(() => undefined);
};

async function waitDoorMenu(page, interId, predicate, { timeoutMs = 4_000, pollMs = 150 } = {}) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    last = await readDoorMenuState(page, interId).catch(() => null);
    if (last?.ok && predicate(last)) return { ok: true, ms: Date.now() - started, menu: last };
    await page.waitForTimeout(pollMs).catch(() => undefined);
  }
  return { ok: false, ms: Date.now() - started, menu: last, reason: `menu-timeout:${(last?.options ?? []).map((o) => `${o.id}:${o.blocked ?? "ok"}`).join(",") || "empty"}` };
}

/** 巡警执勤背包内补 1 把钥匙（GM setup；场景 GM 直接入当前背包，若 pending 重进后恢复执勤并重试一次）。 */
async function ensureDutyKey(page, keyId, { testInfo = null } = {}) {
  const out = { ok: false, held: 0, attempts: [] };
  for (let i = 0; i < 2; i += 1) {
    let st = await readPoliceState(page);
    if (!(st.ok && st.identity === "police" && st.police?.shift)) {
      const sw = await switchPermIdentity(page, "police", { timeoutMs: 12_000 });
      out.attempts.push({ step: "switch-police", ok: sw.ok === true, reason: sw.reason ?? null });
      st = await readPoliceState(page);
    }
    const have = Number(st?.invCounts?.[keyId] ?? 0) || 0;
    if (have >= 1) { out.ok = true; out.held = have; break; }
    const g = await gmEnsureItemCount(page, keyId, 1, { timeoutMs: 60_000 }).catch((e) => ({ ok: false, reason: clip(e?.message ?? e, 140) }));
    out.attempts.push({ step: "gm-give", ok: g.ok === true, phase: g.phase ?? null, before: g.before ?? null, after: g.after ?? null, reason: g.reason ?? null });
    await closePanels(page).catch(() => undefined);
    await ensureInput(page, { timeoutMs: 4_000 }).catch(() => undefined);
    let st2 = await readPoliceState(page);
    if (!(st2.ok && st2.identity === "police" && st2.police?.shift)) {
      const sw = await switchPermIdentity(page, "police", { timeoutMs: 12_000 });
      out.attempts.push({ step: "restore-police", ok: sw.ok === true, reason: sw.reason ?? null });
      st2 = await readPoliceState(page);
    }
    const held2 = Number(st2?.invCounts?.[keyId] ?? 0) || 0;
    if (st2?.ok && st2.identity === "police" && st2.police?.shift && held2 >= 1) { out.ok = true; out.held = held2; break; }
  }
  return out;
}

/**
 * RN-0300：运行时选可达 Key 门（RoomKey/VipKey）并准备对应钥匙（civilian ownInv 基线 + 执勤背包当场补 1 把）→
 * 巡警持钥匙读门菜单（完整条目、key「开锁」blocked=海湾巡警无法使用）、按 E/命令被拒、门锁/钥匙未变 →
 * 结束执勤切红名（产品 T 戴面具）读同一门（key 可用）→ 真实按 E → action kind=unlock/method=key（非 breach/force）
 * → 门 unlocked&open、钥匙 -1、无 crash 噪声。
 */
export async function runKeyDoorPoliceVsCriminal(page, {
  testInfo = null, test = null, hooks = null, reason = "b04-15-keydoor", maxTry = 6,
} = {}) {
  const out = { ok: false, stage: "pick", reason: null, givenKeys: [] };
  const st0 = await readPermState(page, null);
  if (!st0?.ok) return { ...out, stage: "state", reason: st0?.reason ?? "state-unavailable" };
  if (st0.identity !== "civilian") return { ...out, stage: "identity", reason: `need-civilian:${st0.identity ?? "无"}`, identity: st0.identity };
  // 时间序列观察者：先于任何站位/TP/切身份/交互安装（doorOpened.method / noise 调用全程留证）
  await installDoorObserver(page).catch(() => null);
  const eventsStart = (await readDoorEvents(page).catch(() => null)) ?? { openedCount: 0, noiseCount: 0, opened: [], noise: [] };
  out.eventsStart = { openedCount: eventsStart.openedCount ?? 0, noiseCount: eventsStart.noiseCount ?? 0 };
  const picked = await pickDoor(page, { lockIsKey: true, mustLocked: true, limit: 160 }).catch((e) => ({ ok: false, reason: clip(e?.message ?? e, 120), doors: [] }));
  if (!picked.ok) return { ...out, stage: "state", reason: `no-key-door:${picked.reason ?? "unknown"}` };
  const candidates = (picked.doors ?? [])
    .filter((d) => /^(?:RoomKey|VipKey)/.test(String(d.lock ?? "")) && resolveKeyIdForLock(d.lock))
    // 优先 RoomKey（method=key）；VipKey 卡门源码 begin method=card，同样支持并记录 expectedMethod
    .sort((a, b) => Number(!/^RoomKey/.test(String(a.lock ?? ""))) - Number(!/^RoomKey/.test(String(b.lock ?? ""))));
  const tried = [];
  let chosen = null;
  for (const d of candidates.slice(0, Math.max(maxTry * 2, 8))) {
    const keyId = resolveKeyIdForLock(d.lock);
    if (!keyId) { tried.push({ id: d.doorId, lock: d.lock, reason: "no-key-id" }); continue; }
    const preStand = await standAtDoor(page, d.interId).catch((e) => ({ ok: false, reason: clip(e?.message ?? e, 120) }));
    if (!preStand.ok) { tried.push({ id: d.doorId, lock: d.lock, reason: `pre-stand:${preStand.reason ?? "fail"}` }); continue; }
    const preMenu = await readDoorMenuState(page, d.interId).catch(() => null);
    if (!(preMenu?.options ?? []).some((o) => o.id === "key")) {
      tried.push({ id: d.doorId, lock: d.lock, reason: `no-key-option(${(preMenu?.options ?? []).map((o) => o.id).join("/")})` });
      continue;
    }
    // 给 civilian ownInv 补 1 把对应钥匙（记录基线；后续结束执勤会随 ownInv 回到 civilian/红名手中）
    const keyBaseline = Number(await gmReadInvCount(page, keyId).catch(() => -1));
    if (!Number.isFinite(keyBaseline) || keyBaseline < 0) { tried.push({ id: d.doorId, lock: d.lock, reason: "key-count-unreadable" }); continue; }
    let keySetup = { ok: true, baseline: keyBaseline, given: 0, phase: "already", reason: null };
    if (keyBaseline < 1) {
      const g = await gmEnsureItemCount(page, keyId, 1, { timeoutMs: 60_000 }).catch((e) => ({ ok: false, reason: clip(e?.message ?? e, 140) }));
      keySetup = { ok: g.ok === true, baseline: keyBaseline, given: g.granted ?? 1, phase: g.phase ?? null, reason: g.reason ?? null };
      if (keySetup.given > 0) out.givenKeys.push({ keyId, baseline: keyBaseline });
      if (!g.ok) { tried.push({ id: d.doorId, lock: d.lock, keyId, reason: `key-give-failed:${g.reason ?? "unknown"}` }); continue; }
      await closePanels(page).catch(() => undefined);
      await ensureInput(page, { timeoutMs: 4_000 }).catch(() => undefined);
      const cur = await readPermState(page, null);
      if (cur?.identity !== "civilian") {
        const sw = await switchPermIdentity(page, "civilian", { timeoutMs: 10_000 });
        if (!sw.ok) { tried.push({ id: d.doorId, lock: d.lock, keyId, reason: `restore-civilian-failed:${sw.reason ?? "unknown"}` }); continue; }
      }
    }
    const standCiv = await standAtDoor(page, d.interId).catch((e) => ({ ok: false, reason: clip(e?.message ?? e, 120) }));
    if (!standCiv.ok) { tried.push({ id: d.doorId, lock: d.lock, keyId, reason: `stand-after-key:${standCiv.reason ?? "fail"}` }); continue; }
    const menuCiv = await readDoorMenuState(page, d.interId).catch(() => null);
    const keyOptCiv = (menuCiv?.options ?? []).find((o) => o.id === "key") ?? null;
    if (!keyOptCiv) { tried.push({ id: d.doorId, lock: d.lock, keyId, reason: "civilian-key-option-missing" }); continue; }
    chosen = { door: d, keyId, keyBaseline, keySetup, standCiv, menuCiv, keyOptCiv };
    break;
  }
  if (!chosen) {
    return { ...out, stage: "state", reason: clip(`no-reachable-key-door(tried=${JSON.stringify(tried).slice(0, 520)})`, 560), tried };
  }
  const expectedMethod = /^VipKey/.test(String(chosen.door.lock ?? "")) ? "card" : "key";
  Object.assign(out, {
    door: { id: chosen.door.doorId, interId: chosen.door.interId, lock: chosen.door.lock, breakable: chosen.door.breakable ?? null, zone: chosen.door.zone ?? null, zoneName: chosen.door.zoneName ?? null },
    keyId: chosen.keyId, keyBaseline: chosen.keyBaseline, keySetup: chosen.keySetup, expectedMethod, tried,
    civilian: {
      stand: { ok: chosen.standCiv.ok === true, mode: chosen.standCiv.mode ?? null },
      menu: { title: chosen.menuCiv?.title ?? "", options: chosen.menuCiv?.options ?? [], keyOption: chosen.keyOptCiv },
      keyOptionBlocked: chosen.keyOptCiv.blocked ?? null,
    },
  });
  await callHook(hooks, "onCivilianMenu", { door: out.door, menu: out.civilian.menu, keyOpt: chosen.keyOptCiv, stand: chosen.standCiv });

  // ── 巡警：持钥匙面对对应门 ──
  const swP = await switchPermIdentity(page, "police", { timeoutMs: 12_000 });
  if (!swP.ok) return { ...out, stage: "identity", reason: `switch-police:${swP.reason ?? "failed"}`, switchPolice: swP };
  let stP = await readPoliceState(page);
  let dutyKeySetup = null;
  const haveDutyKey = Number(stP?.invCounts?.[chosen.keyId] ?? 0) || 0;
  if (haveDutyKey < 1) {
    dutyKeySetup = await ensureDutyKey(page, chosen.keyId, { testInfo });
    if (!dutyKeySetup.ok) {
      return { ...out, stage: "state", reason: clip(`duty-key-not-held(${JSON.stringify(dutyKeySetup.attempts).slice(0, 260)})`, 340), dutyKeySetup, switchPolice: swP };
    }
  }
  const standP = await standAtDoor(page, chosen.door.interId).catch((e) => ({ ok: false, reason: clip(e?.message ?? e, 120) }));
  if (!standP.ok) return { ...out, stage: "input", reason: `police-stand-failed:${standP.reason ?? "unknown"}`, dutyKeySetup, standPolice: standP };
  const policeMenuWait = await waitDoorMenu(page, chosen.door.interId, (m) => (m.options ?? []).some((o) => o.id === "key"), { timeoutMs: 4_000 });
  const menuPolice = policeMenuWait.menu ?? (await readDoorMenuState(page, chosen.door.interId).catch(() => null));
  const keyOptP = (menuPolice?.options ?? []).find((o) => o.id === "key") ?? null;
  const doorBeforePolice = await readDoor(page, chosen.door.doorId);
  stP = await readPoliceState(page);
  const keyBeforePolice = Number(stP?.invCounts?.[chosen.keyId] ?? NaN);
  const viewPolice = await readPermState(page, chosen.door.interId);
  out.police = {
    dutyKeyHeld: Number.isFinite(keyBeforePolice) ? keyBeforePolice : null, dutyKeySetup,
    menu: { title: menuPolice?.title ?? "", options: menuPolice?.options ?? [], selectedId: menuPolice?.selectedId ?? null },
    keyOption: keyOptP,
    doorBefore: doorBeforePolice,
    keyCountBefore: Number.isFinite(keyBeforePolice) ? keyBeforePolice : null,
  };
  await callHook(hooks, "onPoliceMenu", { door: out.door, menu: out.police.menu, keyOpt: keyOptP, doorState: doorBeforePolice, view: viewPolice });
  const pressP = await pressEAndObserve(page, chosen.door.interId, {
    test, testInfo, reason: `${reason}-police-e`, before: viewPolice, waitAction: false, settleMs: 800,
  }).catch((e) => ({ ok: false, pressOk: false, actionSeen: false, action: null, toastsAdded: [], state: null, error: clip(e?.message ?? e, 140) }));
  // 产品 ui/subtitles.ts:48-66 对 1s 内同句 toast 合并显示；订阅产品 bus("toast") 事件直采，避免合并导致漏采。
  // 联机命令拒绝由 host.ts:3949-3960 经 ev/toast warn 异步下发（commands.ts:80-90 同步 ack 仅为本地预判），
  // 因此同时采集 bus("toast") 事件与命令后新增 DOM toast，合并为 rejectText 供断言（保留 ackText 同步语义）。
  const rejectReP = /不可用|海湾巡警无法使用/;
  const resetRaceReP = /建筑已重置|离目标太远/;
  const readToastEventsP = () => page.evaluate(() => {
    const store = window.__rnCmdToastP;
    return (store?.events ?? []).map((e) => ({ at: e?.at ?? 0, text: String(e?.text ?? ""), kind: e?.kind ?? null }));
  }).catch(() => []);
  // 建筑整栋重置会把楼内角色安全移出（buildingReset.ts:474-498；isEffectiveOccupant 在 689-693 排除 police），
  // 此时 ctl.interact(key) 在 location.ts:3557/3561 的站位门禁返回「离目标太远」，到不了
  // drops.ts:669 / location.ts:3567-3569 的角色拒绝文案。仅在该竞态有实测证据时按产品站位能力
  // standAtDoor（TP + readInReach）重新到达同一检查点并重发同一命令；A4/A5/A6 硬判据不变。
  const cmdAttemptsP = [];
  let cmdKeyP = null;
  let cmdTapP = null;
  let cmdAckP = "";
  let feedbackP = [];
  let feedbackTextP = "";
  let rejectTextP = "";
  let toastEventsP = [];
  const resetToastP = (pressP?.toastsAdded ?? []).some((t) => /建筑已重置/.test(String(t)));
  for (let attemptP = 1; attemptP <= 3; attemptP += 1) {
    let reStandP = null;
    if (resetToastP || attemptP > 1) {
      const standRe = await standAtDoor(page, chosen.door.interId).catch((e) => ({ ok: false, reason: clip(e?.message ?? e, 120) }));
      const menuWaitRe = standRe?.ok === true
        ? await waitDoorMenu(page, chosen.door.interId, (m) => (m.options ?? []).some((o) => o.id === "key"), { timeoutMs: 4_000 })
        : null;
      const keyRe = (menuWaitRe?.menu?.options ?? []).find((o) => o.id === "key") ?? null;
      reStandP = {
        ok: Boolean(standRe?.ok === true && menuWaitRe?.ok === true && keyRe),
        stand: { ok: standRe?.ok === true, mode: standRe?.mode ?? null, reason: standRe?.reason ?? null, reach: standRe?.reach ?? null },
        menu: { ok: menuWaitRe?.ok === true, reason: menuWaitRe?.reason ?? null, keyBlocked: keyRe?.blocked ?? null },
      };
      if (!reStandP.ok) {
        cmdAttemptsP.push({ attempt: attemptP, reStand: reStandP, reason: "re-stand-failed" });
        break;
      }
    }
    const beforeCmdP = await readPermState(page, chosen.door.interId).catch(() => null);
    const toastsBeforeCmdP = [...new Set(beforeCmdP?.toasts ?? [])];
    cmdTapP = await page.evaluate(() => {
      const root = window.__game;
      const g = root?.link?.g ?? root;
      const bus = g?.bus;
      if (!bus || typeof bus.on !== "function") return { ok: false, reason: "no-bus" };
      const store = (window.__rnCmdToastP = window.__rnCmdToastP ?? { events: [], off: null });
      if (typeof store.off === "function") { try { store.off(); } catch { /* ignore */ } }
      store.events = [];
      store.off = bus.on("toast", (payload) => {
        const text = String(payload?.text ?? "").trim();
        if (text) store.events.push({ at: Date.now(), text, kind: payload?.kind ?? null });
      });
      return { ok: true };
    }).catch((e) => ({ ok: false, reason: clip(e?.message ?? e, 120) }));
    cmdKeyP = await commandInteract(page, chosen.door.interId, { option: "key" }).catch((e) => ({ ack: null, ret: null, reason: clip(e?.message ?? e, 120) }));
    let viewAfterCmdP = null;
    feedbackP = [];
    toastEventsP = [];
    const cmdStartedP = Date.now();
    while (Date.now() - cmdStartedP < 1_800) {
      viewAfterCmdP = await readPermState(page, chosen.door.interId).catch(() => null);
      toastEventsP = await readToastEventsP();
      feedbackP = [...new Set([
        ...toastEventsP.map((e) => e.text),
        ...(viewAfterCmdP?.toasts ?? []).filter((t) => !toastsBeforeCmdP.includes(t)),
      ])].filter(Boolean);
      if (feedbackP.some((t) => rejectReP.test(String(t)))) break;
      await page.waitForTimeout(140).catch(() => undefined);
    }
    if (!toastEventsP.length) toastEventsP = await readToastEventsP();
    await page.evaluate(() => {
      const store = window.__rnCmdToastP;
      if (typeof store?.off === "function") { try { store.off(); } catch { /* ignore */ } }
      delete window.__rnCmdToastP;
    }).catch(() => undefined);
    feedbackTextP = feedbackP.join(" | ");
    cmdAckP = `${cmdKeyP.ack ?? ""} ${cmdKeyP.ret ?? ""}`.trim();
    rejectTextP = [cmdAckP, feedbackTextP].filter(Boolean).join(" | ");
    cmdAttemptsP.push({
      attempt: attemptP, reStand: reStandP, ack: cmdKeyP.ack ?? null, ret: cmdKeyP.ret ?? null,
      ackText: cmdAckP, feedback: feedbackP, feedbackText: feedbackTextP, rejectText: rejectTextP,
      toastEvents: toastEventsP, tap: cmdTapP?.ok === true, race: resetRaceReP.test(rejectTextP),
    });
    if (rejectReP.test(rejectTextP) || !resetRaceReP.test(rejectTextP)) break;
  }
  const doorAfterPolice = await readDoor(page, chosen.door.doorId);
  const stAfterP = await readPoliceState(page);
  const keyAfterPolice = Number(stAfterP?.invCounts?.[chosen.keyId] ?? NaN);
  const eventsPolice = (await readDoorEvents(page).catch(() => null)) ?? { openedCount: 0, noiseCount: 0, opened: [], noise: [] };
  const policeOpenedDelta = Number(eventsPolice.openedCount ?? 0) - Number(eventsStart.openedCount ?? 0);
  const policeNoiseDelta = Number(eventsPolice.noiseCount ?? 0) - Number(eventsStart.noiseCount ?? 0);
  const policePart = {
    ok: Boolean(
      keyOptP && /海湾巡警无法使用/.test(String(keyOptP.blocked ?? ""))
      && pressP?.actionSeen !== true && !(pressP?.state?.action)
      && doorBeforePolice?.unlocked === false && doorAfterPolice?.unlocked === false
      && doorAfterPolice?.open === false && doorAfterPolice?.stuckOpen !== true
      && Number.isFinite(keyBeforePolice) && Number.isFinite(keyAfterPolice) && keyAfterPolice === keyBeforePolice
    ),
    keyOption: keyOptP,
    keyBlocked: keyOptP?.blocked ?? null,
    menuOptions: menuPolice?.options ?? [],
    press: { ok: pressP?.ok === true, actionSeen: pressP?.actionSeen === true, action: pressP?.action ?? null, toastsAdded: pressP?.toastsAdded ?? [], error: pressP?.error ?? null },
    cmd: { ack: cmdKeyP?.ack ?? null, ret: cmdKeyP?.ret ?? null, ackText: cmdAckP, feedback: feedbackP, feedbackText: feedbackTextP, rejectText: rejectTextP, toastEvents: toastEventsP, tap: cmdTapP?.ok === true, attempts: cmdAttemptsP },
    doorBefore: doorBeforePolice, doorAfter: doorAfterPolice,
    keyBefore: Number.isFinite(keyBeforePolice) ? keyBeforePolice : null,
    keyAfter: Number.isFinite(keyAfterPolice) ? keyAfterPolice : null,
    events: { openedDelta: policeOpenedDelta, noiseDelta: policeNoiseDelta, opened: eventsPolice.opened ?? [], noise: eventsPolice.noise ?? [] },
  };
  await callHook(hooks, "onPoliceAfter", { door: out.door, policePart });

  // ── 切回平民→红名（产品 T 戴面具），同一门验证持钥匙开锁 method=key（非破门）──
  const swCiv = await switchPermIdentity(page, "civilian", { timeoutMs: 12_000 });
  if (!swCiv.ok) return { ...out, stage: "identity", reason: `switch-civilian-failed:${swCiv.reason ?? "unknown"}`, policePart };
  const crim = await ensureCriminal(page, { timeoutMs: 12_000 }).catch((e) => ({ ok: false, reason: clip(e?.message ?? e, 140) }));
  const maskWait = await pollUntil(() => readMaskState(page), (s) => Boolean(s && s.identity === "criminal" && s.masked === true), { timeoutMs: 10_000, pollMs: 200, label: `${reason}-mask`, log: false });
  if (!(crim?.ok && maskWait.ok)) {
    return { ...out, stage: "identity", reason: `criminal-not-ready:${crim?.reason ?? "mask-failed"}`, policePart, mask: maskWait.last ?? null };
  }
  out.criminalIdentity = { ok: true, method: crim.method ?? null, identity: maskWait.last?.identity ?? null, masked: maskWait.last?.masked === true };
  await callHook(hooks, "onCriminalReady", out.criminalIdentity);
  const standC = await standAtDoor(page, chosen.door.interId).catch((e) => ({ ok: false, reason: clip(e?.message ?? e, 120) }));
  if (!standC.ok) return { ...out, stage: "input", reason: `criminal-stand-failed:${standC.reason ?? "unknown"}`, policePart };
  const crimWait = await waitDoorMenu(page, chosen.door.interId, (m) => (m.options ?? []).some((o) => o.id === "key" && !o.blocked), { timeoutMs: 4_500 });
  const menuCrim = crimWait.menu ?? (await readDoorMenuState(page, chosen.door.interId).catch(() => null));
  const keyOptC = (menuCrim?.options ?? []).find((o) => o.id === "key") ?? null;
  const viewCrim = await readPermState(page, chosen.door.interId);
  const keyBeforeUnlock = Number((await readPoliceState(page))?.invCounts?.[chosen.keyId] ?? NaN);
  await callHook(hooks, "onCriminalMenu", { door: out.door, menu: { title: menuCrim?.title ?? "", options: menuCrim?.options ?? [] }, keyOpt: keyOptC, wait: { ok: crimWait.ok, ratio: crimWait.ms ?? null } });
  const pressC = await pressEAndObserve(page, chosen.door.interId, {
    test, testInfo, reason: `${reason}-criminal-e`, before: viewCrim, waitAction: true, actionTimeoutMs: 4_000,
  }).catch((e) => ({ ok: false, pressOk: false, actionSeen: false, action: null, state: null, error: clip(e?.message ?? e, 140) }));
  const actionC = pressC?.action ?? null;
  const openWait = await pollUntil(() => readDoor(page, chosen.door.doorId), (d) => Boolean(d?.unlocked === true && d?.open === true), { timeoutMs: 12_000, pollMs: 150, label: `${reason}-door-open`, log: false }).catch((e) => ({ ok: false, last: null, reason: clip(e?.message ?? e, 120) }));
  const doorFinal = openWait?.last ?? (await readDoor(page, chosen.door.doorId));
  const stAfterC = await readPoliceState(page);
  // 产品 takeItem/invRemove 会把耗尽的物品槽置空，readPoliceState#counts 不再返回该键，语义等同 0。
  // 状态读取失败仍保留 NaN；开锁后无论 0 还是正数都用 keyAfterUnlock === keyBeforeUnlock - 1 硬校验。
  const keyAfterUnlock = stAfterC?.ok === true ? Number(stAfterC?.invCounts?.[chosen.keyId] ?? 0) : NaN;
  const events = await readDoorEvents(page).catch(() => null);
  const criminalOpenedDelta = Number(events?.openedCount ?? 0) - Number(eventsPolice.openedCount ?? 0);
  const criminalNoiseDelta = Number(events?.noiseCount ?? 0) - Number(eventsPolice.noiseCount ?? 0);
  const methodKey = Boolean(actionC && actionC.kind === "unlock" && actionC.method === expectedMethod);
  const notBreach = !(actionC && (actionC.kind === "breach" || actionC.method === "force" || actionC.method === "silent"));
  const keyConsumed = Number.isFinite(keyBeforeUnlock) && Number.isFinite(keyAfterUnlock) && keyAfterUnlock === keyBeforeUnlock - 1;
  const criminalPart = {
    ok: Boolean(keyOptC && !keyOptC.blocked && pressC?.actionSeen && methodKey && notBreach && doorFinal?.unlocked === true && doorFinal?.open === true && keyConsumed),
    menu: { title: menuCrim?.title ?? "", options: menuCrim?.options ?? [], keyOption: keyOptC },
    press: { ok: pressC?.ok === true, actionSeen: pressC?.actionSeen === true, action: actionC, toastsAdded: pressC?.toastsAdded ?? [], error: pressC?.error ?? null },
    doorFinal, keyBeforeUnlock: Number.isFinite(keyBeforeUnlock) ? keyBeforeUnlock : null,
    keyAfterUnlock: Number.isFinite(keyAfterUnlock) ? keyAfterUnlock : null,
    keyConsumed, methodKey, notBreach, expectedMethod,
    events: events ? { openedDelta: criminalOpenedDelta, noiseDelta: criminalNoiseDelta, opened: events.opened ?? [], noise: events.noise ?? [] } : null,
    openWait: { ok: openWait?.ok === true, reason: openWait?.reason ?? null },
  };
  await callHook(hooks, "onCriminalAfter", { door: out.door, criminalPart });
  out.policePart = policePart;
  out.criminalPart = criminalPart;
  out.ok = Boolean(policePart.ok && criminalPart.ok);
  out.stage = out.ok ? "done" : "result";
  out.reason = out.ok ? null : clip(`policePart=${policePart.ok} criminalPart=${criminalPart.ok}`, 240);
  return out;
}

/** 读本地地图标记详细 DOM（id/classes/aria/text/visible + stale 探针计数）。 */
export async function readMapMarkersDetailed(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el || el.hidden === true) return false;
      const r = el.getClientRects();
      return r && r.length > 0;
    };
    const panel = [...document.querySelectorAll('#ui .panel[data-panel="map"]')].find((e) => vis(e)) ?? null;
    const root = document.querySelector('[data-rn-component="city-map-view"]');
    const rootVis = vis(root);
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const markers = root ? [...root.querySelectorAll(".rn-pc-cm-marker")].map((btn) => ({
      id: btn.dataset?.markerId || "",
      classes: [...(btn.classList ?? [])],
      ariaLabel: btn.getAttribute("aria-label") || "",
      text: tx(btn),
      hidden: Boolean(btn.hidden) || !vis(btn),
      decluttered: btn.classList.contains("is-decluttered"),
      lvHidden: btn.classList.contains("is-lv-hidden"),
      onBorder: btn.classList.contains("is-on-border"),
      selected: btn.classList.contains("is-selected"),
      building: btn.dataset?.bldg === "1",
      far: btn.dataset?.far === "1",
      wx: btn.dataset?.wx ?? null, wz: btn.dataset?.wz ?? null,
    })) : [];
    const stale = document.querySelectorAll("[data-rn-stale-probe]");
    return {
      ok: Boolean(root),
      panelMap: Boolean(panel),
      rootVis,
      total: markers.length,
      visibleCount: markers.filter((m) => !m.hidden && !m.decluttered).length,
      playerMarker: markers.some((m) => m.id === "player:me"),
      markers,
      staleCount: stale.length,
      mapPanelForm: panel?.dataset?.form ?? null,
      activePanelIds: [...document.querySelectorAll('#ui .panel[data-panel]')].filter(vis).map((e) => e.dataset?.panel ?? ""),
    };
  }).catch((e) => ({ ok: false, reason: `eval-error:${String(e?.message ?? e).slice(0, 120)}`, panelMap: false, rootVis: false, total: 0, visibleCount: 0, playerMarker: false, markers: [], staleCount: 0 }));
}

/**
 * 纯函数：按身份规则对本地地图标记分类。
 * - policeExclusiveStrict = 真警务专属越权项（act:police-car:* / act:alarm:* / act:heist-intel:* / act:backup；radar 在 hasRadio 为真时属源码允许的电台雷达圈，不计入）；
 * - policeOnlyAll = 上者 + radar（含电台允许）+ heist（heist 源码对 police+criminal 合法，且本地图 localActivityPins 把 heist/bank 过滤到建筑层，通常为空，仅记录）。
 * - 注：源码 ui/panels/map.ts:245 localActivityPins 过滤 p.kind !== "heist" && p.kind !== "bank"，故 act:heist:* / act:miami:bank 不会出现在本地动态标记中。
 */
export function classifyMapMarkers(markers, { hasRadio = false } = {}) {
  const list = Array.isArray(markers) ? markers : [];
  const cls = (m, c) => Array.isArray(m?.classes) && m.classes.includes(c);
  const isPoliceCar = (m) => String(m?.id ?? "").startsWith("act:police-car:") || cls(m, "is-police-car");
  const isRadar = (m) => String(m?.id ?? "").startsWith("act:radar:") || cls(m, "is-radar-cop") || cls(m, "is-radar-crim");
  const isAlarmRole = (m) => String(m?.id ?? "").startsWith("act:alarm:") || m?.id === "act:alarm" || String(m?.id ?? "").startsWith("act:heist-intel:");
  const isBackupRole = (m) => m?.id === "act:backup" || String(m?.id ?? "").startsWith("act:backup:");
  const isHeistPin = (m) => String(m?.id ?? "").startsWith("act:heist:");
  const isMostWanted = (m) => String(m?.id ?? "").startsWith("act:most-wanted:");
  const isKeylock = (m) => String(m?.id ?? "").startsWith("keylock:") || cls(m, "is-keylock");
  const isTimedEvent = (m) => cls(m, "is-timed-event") || String(m?.id ?? "").startsWith("act:event:");
  const isFocus = (m) => cls(m, "is-focus-objective") || String(m?.id ?? "").startsWith("act:focus:");
  const slim = (m) => ({ id: m?.id ?? "", label: m?.text || m?.ariaLabel || "", classes: m?.classes ?? [], hidden: m?.hidden === true, decluttered: m?.decluttered === true });
  const pick = (fn) => list.filter(fn).map(slim);
  const policeExclusiveAll = list.filter((m) => isPoliceCar(m) || isRadar(m) || isAlarmRole(m) || isBackupRole(m)).map(slim);
  const policeExclusiveStrict = list.filter((m) => isPoliceCar(m) || isAlarmRole(m) || isBackupRole(m) || (!hasRadio && isRadar(m))).map(slim);
  const policeOnlyAll = list.filter((m) => isPoliceCar(m) || isRadar(m) || isAlarmRole(m) || isBackupRole(m) || isHeistPin(m)).map(slim);
  return {
    total: list.length,
    visibleCount: list.filter((m) => !m.hidden && !m.decluttered).length,
    playerMarker: list.some((m) => m.id === "player:me"),
    buildingCount: list.filter((m) => m.building === true).length,
    policeExclusiveAll,
    policeExclusiveStrict,
    policeOnlyAll,
    policeCars: pick(isPoliceCar),
    radar: pick(isRadar),
    alarmRoles: pick(isAlarmRole),
    backupRoles: pick(isBackupRole),
    heistPins: pick(isHeistPin),
    mostWanted: pick(isMostWanted),
    keylocks: pick(isKeylock),
    timedEvents: pick(isTimedEvent),
    focus: pick(isFocus),
    ids: list.map((m) => String(m?.id ?? "")),
    hasRadio: Boolean(hasRadio),
  };
}

/** 打开本地地图（真实按运行期 menu.map 键；失败 panel API 兜底记 via）并读详细标记+身份分类。 */
export async function openMapForMarkers(page, { testInfo = null, hooks = null, reason = "b04-15-map" } = {}) {
  const opened = await openLocalMap(page, { testInfo }).catch((e) => ({ ok: false, reason: clip(e?.message ?? e, 140), via: null }));
  if (!opened.ok) {
    return { ok: false, stage: "input", reason: `open-map:${opened.reason ?? "failed"}`, via: opened.via ?? null, keyErr: opened.keyErr ?? null, opened };
  }
  // 只等面板+地图根节点可见（标记数可能为 0 的合法空图由调用方按 total>0 单独判定）
  const wait = await pollUntil(() => readMapMarkersDetailed(page), (d) => Boolean(d?.panelMap && d?.rootVis), {
    timeoutMs: 4_000, pollMs: 160, label: `${reason}-markers`, log: false,
  });
  const detail = wait.value ?? wait.last ?? (await readMapMarkersDetailed(page));
  const perm = await readPermState(page, null);
  const inv = perm?.invCounts ?? {};
  const radioInv = { police_radio: Number(inv.police_radio ?? 0) || 0, car_police_radio: Number(inv.car_police_radio ?? 0) || 0 };
  const hasRadio = radioInv.police_radio > 0 || radioInv.car_police_radio > 0;
  const classification = classifyMapMarkers(detail.markers, { hasRadio });
  const ok = Boolean(detail?.panelMap && detail?.rootVis);
  const out = {
    ok, stage: ok ? "done" : "input",
    markersReady: Boolean(ok && detail?.total > 0),
    reason: ok ? null : `map-not-ready(panelMap=${detail?.panelMap} rootVis=${detail?.rootVis} total=${detail?.total})`,
    via: opened.via ?? null, keyErr: opened.keyErr ?? null, keyInfo: opened.keyInfo ?? null,
    identity: perm?.identity ?? null, hasRadio, radioInv,
    detail, classification,
  };
  await callHook(hooks, "onOpen", out);
  return out;
}

/** 用真实 M 键/Esc 关闭本地地图（失败 panel API 兜底并记录 via）。 */
export async function closeMapByInput(page, { testInfo = null, test = null, reason = "b04-15-close-map" } = {}) {
  const state0 = await readCityMapState(page).catch(() => null);
  if (!state0?.panelMap && !state0?.rootVis) return { ok: true, already: true, via: "already" };
  let via = null;
  let keyErr = null;
  const keyInfo = await readCityMapKey(page).catch(() => null);
  const waitClosed = async (label) => pollUntil(() => readCityMapState(page), (s) => Boolean(s && !s.panelMap && !s.rootVis), {
    timeoutMs: 2_500, pollMs: 150, label, log: false,
  }).catch(() => ({ ok: false }));
  if (keyInfo?.key) {
    try {
      await act(page, async () => { await page.keyboard.press(keyInfo.key); }, {
        test: test ?? undefined, testInfo, reason: `${reason}-mapkey`, aliveProbe: false, allowPromptMenu: true,
      });
      const hit = await waitClosed(`${reason}-key`);
      if (hit.ok) via = `key:${keyInfo.code}`;
    } catch (e) { keyErr = clip(e?.message ?? e, 120); }
  }
  if (!via) {
    try {
      await act(page, async () => { await page.keyboard.press("Escape"); }, {
        test: test ?? undefined, testInfo, reason: `${reason}-esc`, aliveProbe: false, allowPromptMenu: true,
      });
      const hit = await waitClosed(`${reason}-esc`);
      if (hit.ok) via = "Escape";
    } catch (e) { keyErr = keyErr ?? clip(e?.message ?? e, 120); }
  }
  if (!via) {
    const fb = await closePanelSafe(page, "map").catch((e) => ({ ok: false, reason: clip(e?.message ?? e, 120) }));
    if (fb.ok) via = `panel-api:${fb.via ?? "close"}`;
  }
  const state1 = await readCityMapState(page).catch(() => null);
  const ok = Boolean(state1 && !state1.panelMap && !state1.rootVis);
  return { ok, via: via ?? "failed", keyErr, closed: { panelMap: Boolean(state1?.panelMap), rootVis: Boolean(state1?.rootVis) } };
}

/** 在 map 面板/标记层/首个 marker 上打测试残留探针属性（仅 DOM 探针，不改产品状态）。 */
export async function markMapStaleProbe(page) {
  return page.evaluate(() => {
    let marked = 0;
    const targets = [
      ...document.querySelectorAll('#ui .panel[data-panel="map"]'),
      ...document.querySelectorAll('[data-rn-component="city-map-view"]'),
      ...document.querySelectorAll(".rn-pc-cm-markers"),
      ...document.querySelectorAll('.rn-pc-cm-marker[data-marker-id="player:me"]'),
    ];
    for (const el of targets) {
      if (!el) continue;
      if (el.getAttribute("data-rn-stale-probe") !== "1") marked += 1;
      el.setAttribute("data-rn-stale-probe", "1");
    }
    const first = document.querySelector(".rn-pc-cm-marker");
    if (first) {
      if (first.getAttribute("data-rn-stale-probe") !== "1") marked += 1;
      first.setAttribute("data-rn-stale-probe", "1");
    }
    return { ok: marked > 0, marked, count: document.querySelectorAll("[data-rn-stale-probe]").length };
  }).catch((e) => ({ ok: false, marked: 0, count: 0, reason: clip(e?.message ?? e, 120) }));
}

/** 数当前 DOM 中残留的 stale 探针节点数（重新打开地图后应为 0）。 */
export async function countMapStaleProbes(page) {
  return page.evaluate(() => ({
    count: document.querySelectorAll("[data-rn-stale-probe]").length,
    ids: [...document.querySelectorAll("[data-rn-stale-probe]")].map((e) => String(e.getAttribute("data-marker-id") || e.className || e.tagName || "")).slice(0, 8),
  })).catch((e) => ({ count: -1, ids: [], reason: clip(e?.message ?? e, 120) }));
}

export default {
  runKeyDoorPoliceVsCriminal,
  readMapMarkersDetailed,
  classifyMapMarkers,
  openMapForMarkers,
  closeMapByInput,
  markMapStaleProbe,
  countMapStaleProbes,
};
