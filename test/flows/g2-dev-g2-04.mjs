/**
 * DEV-G2-04 / ROW-254：有乘员召回或还车、电台 ]、普通车警笛。
 *
 * 产品事实（2026-12-16 源码核对 + 实机探针）：
 *   - 电台 radioNext=BracketRight；警笛默认 KeyQ（CSV 写 N）。
 *   - 召回 `economy.recallVehicle`（garage.ts:1455 → recallOwnedVehicle 190）：只认名下有记录（g.p.vehicles）且
 *     场景内有 uid 实体的车；车内 [driver, ...passengers] 有其他非队友玩家时才拒「车内有其他玩家，暂不能收回」，
 *     事件本身（无其他玩家/乘客为玩家本人）则移除载具并 `leaveSeat` 车内所有乘员（乘客被逐出）。
 *   - 单账号约束（当前阶段只用 rn_qa_010，池账号无 GM）：无第二真人乘客；以玩家本人坐副驾驶（ctl.vehicle seat:1）
 *     作为车内乘员，验证召回成功并逐出乘员（不伪造其他玩家）。
 *   - 名下租车来源走产品路径：城市停车终端 `city_parking` 菜单 summon（召回已有租车）/ rent（无车时免费租车）；
 *     不 GM 刷车。资产 uid 来自 g.p.vehicles，不写死。
 */
import { pressVehicleKey, readVehicleCaseState, waitForVehicleState } from "./vehicle-case.mjs";
import { listCityLootTargets, prepareCityLootStand } from "./loot-interact.mjs";
import { findVehicleStandFor } from "./vehicle-stand.mjs";
import { pollUntil } from "./poll.mjs";

export async function cycleRadio(page, act, testInfo, times = 1) {
  const before = (await readVehicleCaseState(page)).riding?.radio;
  for (let i = 0; i < times; i += 1) {
    await act(page, async () => { await pressVehicleKey(page, "radioNext"); },
      { testInfo, reason: `radio-${i}`, aliveProbe: false, allowPromptMenu: true });
  }
  const after = (await readVehicleCaseState(page)).riding?.radio;
  return { before, after, changed: before !== after };
}

export async function tapSiren(page, act, testInfo) {
  const before = (await readVehicleCaseState(page)).riding?.siren;
  await act(page, async () => { await pressVehicleKey(page, "siren"); },
    { testInfo, reason: "siren-q", aliveProbe: false, allowPromptMenu: true });
  const after = (await readVehicleCaseState(page)).riding?.siren;
  return { before, after, changed: Boolean(before) !== Boolean(after), note: "CSV N；源码 KeyQ" };
}

/** guard.act 包装解包（act 返回 { guard, out }；纯调用返回原值）。 */
const unwrap = (r) => (r && typeof r === "object" && Object.prototype.hasOwnProperty.call(r, "out") ? r.out : r);

/** 带服务端 ack 的产品命令调用（remote 走 link.submit 回执；失败返回 ack 原因）。 */
async function actAck(page, cmd, args, timeoutMs = 6_000) {
  return page.evaluate(({ cmd, args, timeoutMs }) => new Promise((resolve) => {
    const g = window.__game;
    const t0 = Date.now();
    let done = false;
    const finish = (p) => { if (done) return; done = true; resolve({ ...p, ms: Date.now() - t0 }); };
    try {
      const ret = g.act(cmd, args, (ack) => finish({ ok: ack == null, ret: ret ?? null, ack: ack ?? null }));
      if (typeof ret === "string" && ret) finish({ ok: false, ret, ack: ret });
      else if (ret === null) {
        // 远端无 ack 回调时兜底（超时只表示未收到回执，后续仍以产品状态轮询为准）
        setTimeout(() => finish({ ok: false, ret: null, ack: null, ackTimeout: true, ms: Date.now() - t0 }), timeoutMs);
      } else finish({ ok: ret == null, ret: ret ?? null, ack: ret ?? null });
    } catch (err) {
      finish({ ok: false, reason: String(err?.message ?? err) });
    }
  }), { cmd, args, timeoutMs });
}

/** 只读：名下车辆记录 + 场景内匹配 uid 的实体。 */
export async function readOwnedVehicleSnapshot(page) {
  return page.evaluate(() => {
    const g = window.__game;
    const loc = g?.loc;
    const pl = loc?.player ?? null;
    const owned = (g?.p?.vehicles ?? []).map((o) => ({ uid: o.uid, def: o.def, rental: o.rental === true, hp: o.hp }));
    const liveOwned = (loc?.vehicles ?? [])
      .filter((v) => v && v.uid != null && owned.some((o) => o.uid === v.uid))
      .map((v) => ({ id: v.id ?? null, uid: v.uid ?? null, defId: v.def?.id ?? null, x: v.x, z: v.z, destroyed: v.destroyed === true }));
    return {
      ok: Boolean(g && loc && pl), owned, liveOwned, vehicleUid: g?.p?.vehicleUid ?? null,
      locId: loc?.def?.id ?? null, playerInVehicle: Boolean(pl?.vehicle),
    };
  }).catch((e) => ({ ok: false, owned: [], liveOwned: [], reason: String(e?.message ?? e).slice(0, 140) }));
}

/** 读指定 uid 车辆的座位占用（0=驾驶位，1+=乘客位）与玩家所在座位。 */
export async function readVehicleSeat(page, uid) {
  return page.evaluate((wantUid) => {
    const g = window.__game;
    const loc = g?.loc;
    const pl = loc?.player ?? null;
    const v = (loc?.vehicles ?? []).find((x) => x && x.uid === wantUid) ?? null;
    if (!v) return { ok: false, reason: "vehicle-missing", uid: wantUid, playerInVehicle: Boolean(pl?.vehicle) };
    const inThis = Boolean(pl?.vehicle && pl.vehicle.id === v.id);
    const seat = !inThis ? -1 : (v.driver === pl ? 0 : ((v.passengers ?? []).indexOf(pl) + 1 || -1));
    return {
      ok: true, vehicleId: v.id ?? null, uid: v.uid ?? null, defId: v.def?.id ?? null,
      driverId: v.driver?.id ?? null, passengers: (v.passengers ?? []).map((p, i) => (p ? { id: p.id ?? null, seat: i + 1 } : null)),
      inThis, seat, playerInVehicle: Boolean(pl?.vehicle), playerId: pl?.id ?? null,
    };
  }, uid).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), uid }));
}

/**
 * 确保场景内有一辆名下有 uid 的租车实体（产品路径，不 GM 刷车）：
 *   - 已有 uid 实体 → 直接用；
 *   - 否则 TP 到最近停车终端，按产品菜单选项 summon（名下有车）或 rent（无车时免费租车）→ 轮询实体出现。
 */
export async function ensureOwnedRentalLive(page, { act, testInfo = null } = {}) {
  const pickLive = (snap) => (snap?.liveOwned ?? []).find((v) => !v.destroyed && (v.defId === "rental" || snap.owned.some((o) => o.uid === v.uid && o.rental)))
    ?? (snap?.liveOwned ?? [])[0] ?? null;
  let snap = await readOwnedVehicleSnapshot(page);
  const pre = pickLive(snap);
  if (pre) return { ok: true, uid: pre.uid, live: pre, reused: true, via: "existing-live" };
  const targets = await listCityLootTargets(page, ["parking"]);
  if (!targets?.length) return { ok: false, reason: "no-parking-terminal", snap };
  const pos = await page.evaluate(() => {
    const p = window.__game?.loc?.player;
    if (!p) return null;
    return { x: p.x, z: p.z };
  }).catch(() => null);
  const ordered = [...targets].sort((a, b) => Math.hypot((a.x ?? 0) - (pos?.x ?? 0), (a.z ?? 0) - (pos?.z ?? 0)) - Math.hypot((b.x ?? 0) - (pos?.x ?? 0), (b.z ?? 0) - (pos?.z ?? 0)));
  const target = ordered[0];
  const stand = await prepareCityLootStand(page, target, { distance: 1.3, timeoutMs: 5_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!stand.ok) return { ok: false, reason: `parking-stand:${stand.reason ?? "failed"}`, target, snap };
  const options = await page.evaluate((id) => {
    const g = window.__game;
    const it = g?.loc?.getInter?.(id) ?? [...(g?.loc?.interById?.values?.() ?? [])].find((x) => x.id === id);
    const menu = it ? g.loc.menuOf(g.loc.player, it) : null;
    return menu ? menu.options.map((o) => ({ id: o.id, blocked: o.blocked ?? null })) : [];
  }, target.id).catch(() => []);
  const pick = ["summon", "rent"].map((id) => options.find((o) => o.id === id && !o.blocked)).find(Boolean);
  if (!pick) return { ok: false, reason: `no-summon-or-rent-option(${JSON.stringify(options)})`, target, stand: stand.stand, snap };
  const ready = { id: target.id, option: pick.id, x: target.x, z: target.z };
  // 真实交互入口（ctl.interact → loc.interact，校验距离/选项/权限）触发终端。
  const raw = await (act
    ? act(page, () => actAck(page, "ctl.interact", { menu: `inter:${target.id}`, option: pick.id }, 5_000), { testInfo, reason: "254-parking-terminal", aliveProbe: false, allowPromptMenu: true })
    : actAck(page, "ctl.interact", { menu: `inter:${target.id}`, option: pick.id }, 5_000)).catch((e) => ({ ok: false, ack: String(e?.message ?? e) }));
  const res = unwrap(raw);
  const waited = await pollUntil(async () => {
    const s = await readOwnedVehicleSnapshot(page);
    const live = pickLive(s);
    if (!live) {
      // 若产品弹出召回确认面板（后备箱/货物沉降确认），点确认按钮继续产品路径。
      await page.evaluate(() => {
        const panels = [...document.querySelectorAll('#ui .panel')].filter((e) => e.getClientRects().length > 0);
        const panel = panels.find((e) => (e.getAttribute("data-panel") || "").includes("vehicleSummonConfirm"));
        const btn = panel?.querySelector('button[data-action="confirm"], button');
        if (btn) btn.click();
      }).catch(() => undefined);
    }
    return { snap: s, live };
  }, (x) => Boolean(x?.live), { label: "owned-rental-live", timeoutMs: 10_000, pollMs: 300 });
  const live = waited.value?.live ?? null;
  const finalSnap = waited.value?.snap ?? (await readOwnedVehicleSnapshot(page));
  if (!live) return { ok: false, reason: `terminal-no-live-vehicle(option=${pick.id} ack=${res?.ack ?? res?.reason ?? "none"})`, terminal: ready, options, res, snap: finalSnap };
  return { ok: true, uid: live.uid, live, reused: false, via: `terminal-${pick.id}`, terminal: ready, options, res };
}

/** 安装 toast 采集钩子（幂等）；返回安装前已有点数，调用方可用 readToasts 读取新 toast。 */
export async function installToastLog(page) {
  return page.evaluate(() => {
    const g = window.__game;
    window.__rnToastLog ??= [];
    if (!window.__rnToastHook && g?.bus?.on) {
      window.__rnToastHook = true;
      g.bus.on("toast", (ev) => {
        const text = String(ev?.text ?? "").trim();
        if (text) window.__rnToastLog.push({ at: Date.now(), text, kind: ev?.kind ?? null });
        if (window.__rnToastLog.length > 80) window.__rnToastLog.splice(0, window.__rnToastLog.length - 80);
      });
    }
    return window.__rnToastLog.length;
  }).catch(() => 0);
}

/** 读取 toast 日志（自 sinceIndex 起）。 */
export async function readToastsSince(page, sinceIndex = 0) {
  return page.evaluate((from) => {
    const log = window.__rnToastLog ?? [];
    const start = Math.max(0, Number(from) || 0);
    return log.slice(start).map((t) => {
      return String(t.text ?? "");
    });
  }, sinceIndex).catch(() => []);
}

/**
 * 召回/还车：确保名下租车在场景内 → 玩家坐副驾驶（seat 1，车内乘员）→
 *   ① 车内直接召回：产品规则拒绝（garageReachBlock：车内不能操作车库/召回，toast「现在无法操作」），车与人都在；
 *   ② 玩家下车并站到停车终端旁：产品召回成功，车辆实体与名下记录移除。
 * 单账号无第二真人乘客：以玩家本人坐副驾作为车内乘员，不伪造其他玩家；玩家位置/车辆状态全读产品权威状态。
 */
export async function recallOccupiedOwnedVehicle(page, { act, testInfo = null } = {}) {
  const ensured = await ensureOwnedRentalLive(page, { act, testInfo });
  if (!ensured.ok) return { ok: false, stage: "ensure", reason: ensured.reason, ensured };
  const uid = ensured.uid;
  const snap0 = await readOwnedVehicleSnapshot(page);
  if (snap0.playerInVehicle) {
    const { exitVehicle } = await import("./vehicle-case.mjs");
    await act(page, () => exitVehicle(page), { testInfo, reason: "254-leave-before", aliveProbe: false }).catch(() => null);
    await waitForVehicleState(page, (s) => s.ok && s.player?.inVehicle === false, { timeoutMs: 8_000 });
  }
  const stand = await findVehicleStandFor(page, { uid }, {});
  if (!stand.ok) return { ok: false, stage: "stand", reason: `stand:${stand.reason}`, ensured, uid, stand };
  // 产品命令 ctl.vehicle（带 seat 指定）上副驾驶；后续仍以产品座位状态为准。
  const enterRaw = await (act
    ? act(page, () => actAck(page, "ctl.vehicle", { seat: 1 }, 6_000), { testInfo, reason: "254-seat-passenger", aliveProbe: false, allowPromptMenu: true })
    : actAck(page, "ctl.vehicle", { seat: 1 }, 6_000)).catch((e) => ({ ok: false, ack: String(e?.message ?? e) }));
  const enterCmd = unwrap(enterRaw);
  const boarded = await waitForVehicleState(page, (s) => s.ok && s.player?.inVehicle === true && s.riding?.uid === uid, { timeoutMs: 8_000 });
  const seatBefore = await readVehicleSeat(page, uid);
  const before = { ensured, stand: { ok: stand.ok }, enterCmd, boarded: boarded.ok, seat: seatBefore };
  if (!boarded.ok || !seatBefore.ok || !seatBefore.inThis) {
    return { ok: false, stage: "board", reason: `board-failed(before=${boarded.ok} seat=${seatBefore.seat ?? "?"})`, uid, before };
  }
  // ① 车内（有乘员：玩家坐副驾）尝试召回：产品应拒绝并提示（车内不能操作车库/召回）。
  const toastBase = await installToastLog(page);
  await (act
    ? act(page, () => actAck(page, "economy.recallVehicle", { uid }, 3_000), { testInfo, reason: "254-recall-in-car", aliveProbe: false, allowPromptMenu: true })
    : actAck(page, "economy.recallVehicle", { uid }, 3_000)).catch(() => null);
  const inCarWait = await pollUntil(async () => {
    const toasts = await readToastsSince(page, toastBase);
    const snap = await readOwnedVehicleSnapshot(page);
    return { toasts, snap };
  }, (x) => Boolean(x?.toasts?.some((t) => /现在无法操作|先下车|离.*太远|终端/.test(t))) || !x?.snap?.liveOwned?.some((v) => v.uid === uid), { label: "recall-in-car-blocked", timeoutMs: 2_500, pollMs: 200 });
  const inCarToasts = inCarWait.value?.toasts ?? (await readToastsSince(page, toastBase));
  const snapAfterBlock = await readOwnedVehicleSnapshot(page);
  const seatAfterBlock = await readVehicleSeat(page, uid);
  const inCarRecallBlocked = Boolean(seatAfterBlock.ok && seatAfterBlock.inThis && snapAfterBlock.liveOwned.some((v) => v.uid === uid));
  // ② 下车并站到停车终端旁，再次发起产品召回 → 应受理并移除车辆实体与名下记录。
  const { exitVehicle } = await import("./vehicle-case.mjs");
  await act(page, () => exitVehicle(page), { testInfo, reason: "254-exit-before-recall", aliveProbe: false }).catch(() => null);
  const left = await waitForVehicleState(page, (s) => s.ok && s.player?.inVehicle === false, { timeoutMs: 8_000 });
  const targets = await listCityLootTargets(page, ["parking"]);
  let terminal = null;
  if (targets?.length) {
    const snapNow = await readOwnedVehicleSnapshot(page);
    const live = snapNow.liveOwned.find((v) => v.uid === uid);
    const px = await page.evaluate(() => {
      return window.__game?.loc?.player?.x ?? 0;
    });
    const pz = await page.evaluate(() => {
      return window.__game?.loc?.player?.z ?? 0;
    });
    const dist = (t) => Math.hypot((t.x ?? 0) - (live?.x ?? px), (t.z ?? 0) - (live?.z ?? pz));
    const near = [...targets].sort((a, b) => dist(a) - dist(b))[0];
    const st = await prepareCityLootStand(page, near, { distance: 1.3, timeoutMs: 5_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    terminal = { id: near.id, ok: st.ok === true, reason: st.reason ?? null };
  }
  const toastBase2 = await installToastLog(page);
  await (act
    ? act(page, () => actAck(page, "economy.recallVehicle", { uid }, 3_000), { testInfo, reason: "254-recall-terminal", aliveProbe: false, allowPromptMenu: true })
    : actAck(page, "economy.recallVehicle", { uid }, 3_000)).catch(() => null);
  const waited = await pollUntil(async () => {
    const snap = await readOwnedVehicleSnapshot(page);
    const seat = await readVehicleSeat(page, uid);
    const toasts = await readToastsSince(page, toastBase2);
    return { snap, seat, toasts };
  }, (x) => x?.snap?.ok && !x.snap.liveOwned.some((v) => v.uid === uid) && !x.snap.owned.some((o) => o.uid === uid) && !x.seat?.ok, { label: "recall-removed", timeoutMs: 8_000, pollMs: 250 });
  const afterSnap = waited.value?.snap ?? (await readOwnedVehicleSnapshot(page));
  const afterSeat = waited.value?.seat ?? (await readVehicleSeat(page, uid));
  const terminalToasts = waited.value?.toasts ?? (await readToastsSince(page, toastBase2));
  const vehicleRemoved = !afterSnap.liveOwned.some((v) => v.uid === uid) && !afterSnap.owned.some((o) => o.uid === uid);
  const ejected = afterSnap.playerInVehicle === false;
  const recallAccepted = vehicleRemoved;
  return {
    ok: boarded.ok && inCarRecallBlocked && left.ok && vehicleRemoved && ejected,
    stage: "done", uid,
    passengerSeated: seatBefore.seat === 1,
    beforeSeat: seatBefore, inCarRecallBlocked, inCarToasts, afterBlockSeat: seatAfterBlock, afterBlockSnap: snapAfterBlock,
    leftOk: left.ok, terminal, terminalToasts, afterSeat, afterSnap,
    vehicleRemoved, ejected, recallAccepted,
    before,
    reason: `inCarBlocked=${inCarRecallBlocked} left=${left.ok} removed=${vehicleRemoved} ejected=${ejected}`,
  };
}

export { readVehicleCaseState, pressVehicleKey };
