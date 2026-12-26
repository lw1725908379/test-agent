/**
 * b02-dev-b02-10（ROW-190）专属 flow：
 *   RN-1127-0196 室内/室外/桥上/桥下四层运行时选点 + 真实 W 行走（位移/高度/层/区域校验）；
 *   RN-1127-0197 沿街逐段真实行走采样（掉地/穿墙疑似/卡住）+ 门洞真实开门与穿门尝试（记录型，异常附地图截图由 spec 做）；
 *   RN-1127-0198 普通容器搜刮（新鲜候选/资源预算/守恒）+ 销赃人面板（全选或双击入待售→完成交易）+ 现金区长按 E 领取热钱。
 *
 * 产品事实（D:/codes/redname @ e33eb722bb，只读）：
 * - 地面/高架层：`core/world/location.ts:762-860` grid.groundAt 底层、grid.surfaceSupportAt(x,z,feetY,step,includeGround)
 *   合成多层桥面/坡道；`:2116-2130` standable(x,z,y) / isOnElevatedDeck(x,z,feetY)（高于底层≥1.8m）；
 *   `core/world/geom.ts:595-623` supportY/circleBlocked。
 * - 真实行走输入：`render/char3c/footInput.ts:7-12` setFootAxes（forward=(sin yaw, cos yaw)）；`render/input.ts:1608-1618`
 *   W=forward；`test/flows/guard.mjs#act` 为唯一输入出口；`test/flows/input.mjs#readActionState` 读 x/z/y/yaw/crouched。
 * - 门：`core/systems/drops.ts:637-725` registerInteraction("door")：无锁门 `unlocked=true` 菜单 `{title:"门",option{id:"open",text:"打开"}}`
 *   duration=0；manualToggle 门 option id=toggle；`core/world/location.ts:1961-1998 openDoor` 触发 `doorOpened`。
 * - 容器：`test/flows/container.mjs` + `loot-state.mjs` + `loot-interact.mjs`；`g.mirrorBox` 揭示完成 pending=0；
 *   双击格子 `dblClickCell` → `player.transfer`；`conserve` 守恒（背包+容器+现金按 id 计数）。
 * - 销赃：`core/systems/city/index.ts:1641-1748` completeFenceDeal + `city_fence` 菜单（title 销赃人/option trade 交易/roleBlock）；
 *   `core/systems/city/cashSettlement.ts:206-227 putCash`（成交后货款进现金区 ledger，不直接加现金）；
 *   `ui/panels/fenceView.ts:163-320` + `ui-components/web/economy/fence-trade-view/index.ts:138-146,276-308,353`
 *   （`.rn-pc-fence-trade-view`、`.rn-pc-fence-select-all`「全选赃物」、`.rn-pc-fence-primary`「完成交易 $X」、`.rn-pc-fence-summary-row`、`.rn-pc-fence-payout`）。
 * - 现金区：`core/systems/city/cashSettlement.ts:29-55` CASH{step:15000,reach:3,seconds:0.75,protectSec:60}；`:239-338 block/begin/settle`；
 *   `:393-418 registerInteraction("city_cash")` menu「现金区」option id=use 文案「拿走现金」hold=true；`:174-180 syncZone/projectCashZoneData`
 *   把 ledger 投影到交互点 data.cash/owners/byOwner；`core/world/actionInterrupt.ts:105` a.hold 加 ReleaseKey（长按 E 不能松手）。
 * - 联机场景 def/grid 异步构造（`core/locations/levelBundle.ts:128-135,344-353`、`core/game.ts:779-798`、`net/client.ts:1184-1199`）：
 *   半加载 def 会让 `def.zones/spawns` 为空、`gr.groundAt` 无有效值，四层选点与街段锚点同时全 0；
 *   按产品状态轮询就绪后再扫点，不用固定 sleep、不改判据。现金区取现读条要求持续面向现金桌
 *   （`cashSettlement.ts:405-413,415-422`），重试前按产品 `loc.faceInteractYaw`（`core/world/location.ts:3182-3187`）复位朝向。
 */
import fs from "node:fs";
import path from "node:path";
import { pollUntil } from "./poll.mjs";
import { act, guardPrecheck } from "./guard.mjs";
import { tpToPoint, precheckStandPoint } from "./start.mjs";
import { ensureStanding } from "./input.mjs";
import { planMoveRunway, describeRunway } from "./motion.mjs";
import { findOpenSpot } from "./open-spot.mjs";
import { pickDoor, readDoor, standAtDoor, readDoorMenu, faceDoor, readZoneAt } from "./door.mjs";
import {
  listContainerCandidates, readCityCooldownState, dblClickCell, waitBoxKey, waitPendingZero, boxUnits, conserve,
} from "./container.mjs";
import { readLootState, countItems } from "./loot-state.mjs";
import { prepareCityLootStand, pressInteractE, waitForActionEnd, readLootMenu } from "./loot-interact.mjs";
import { closeLootIfOpen } from "./multi-option.mjs";
import { readMaskState } from "./mask.mjs";
import { registryKey, isConsumed, markConsumed } from "./resource-budget.mjs";

const ROOT = path.resolve(import.meta.dirname, "../..");
const PRODUCT = path.resolve(ROOT, "..", "redname");

function readItemCatalog() {
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(PRODUCT, "shared", "dictionaries", "items-weapons.json"), "utf8"));
    const list = Array.isArray(doc) ? doc : (Array.isArray(doc?.items) ? doc.items : Object.values(doc?.items ?? {}));
    return new Map(list.filter((x) => x?.id).map((x) => [String(x.id), x]));
  } catch { return new Map(); }
}
const ITEM_CATALOG = readItemCatalog();

export function itemInfo(id) {
  const info = ITEM_CATALOG.get(String(id ?? ""));
  if (!info) return { id: String(id ?? ""), name: String(id ?? ""), cat: null, value: null };
  const value = Number(info.sell ?? info.price ?? 0);
  return {
    id: info.id, name: String(info.name ?? info.id), cat: info.cat ?? null,
    price: Number(info.price ?? 0), sell: info.sell ?? null, value: Number.isFinite(value) ? value : 0,
  };
}

/** 是否可售（销赃人 fenceQuote 按 stackValue>0 可卖；缺目录时回退为可卖避免死选）。 */
export function isSellableItem(id) {
  const info = ITEM_CATALOG.get(String(id ?? ""));
  if (!info) return true;
  const value = Number(info.sell ?? info.price ?? 0);
  return value > 0;
}

/** 读取当前角色所在层/地面/区域信息（只读产品权威字段）。 */
export async function readLayerPlayerState(page) {
  return page.evaluate(() => {
    const g = window.__game;
    const l = g?.loc;
    const pl = l?.player;
    const def = l?.def;
    const gr = l?.grid;
    if (!l || !pl || !gr) return null;
    const groundY = Number(gr.groundAt(pl.x, pl.z));
    let deckY = null;
    try {
      if (typeof gr.surfaceSupportAt === "function") {
        const v = Number(gr.surfaceSupportAt(pl.x, pl.z, 60, 80, false));
        if (Number.isFinite(v)) deckY = v;
      }
    } catch { deckY = null; }
    let onDeck = null;
    try { onDeck = typeof l.isOnElevatedDeck === "function" ? Boolean(l.isOnElevatedDeck(pl.x, pl.z, pl.y)) : null; } catch { onDeck = null; }
    let zoneBuilding = null;
    let zoneRoom = null;
    try { zoneBuilding = l.zoneAt ? (l.zoneAt(pl.x, pl.z, "building")?.id ?? null) : null; } catch { zoneBuilding = null; }
    try { zoneRoom = l.zoneAt ? (l.zoneAt(pl.x, pl.z, "room")?.id ?? null) : null; } catch { zoneRoom = null; }
    return {
      x: Number(pl.x), y: Number(pl.y), z: Number(pl.z),
      groundY: Number.isFinite(groundY) ? groundY : null,
      deckY, onDeck, zoneBuilding, zoneRoom,
      waterY: Number.isFinite(Number(def?.waterY)) ? Number(def.waterY) : null,
      grounded: pl.grounded ?? null,
      alive: pl.alive ?? null,
      swimming: pl.swimming === true,
      crouched: pl.crouched === true,
      inVehicle: Boolean(pl.vehicle),
      yaw: Number.isFinite(Number(pl.yaw)) ? Number(pl.yaw) : null,
      viewYaw: Number.isFinite(Number(window.__view?.yaw)) ? Number(window.__view.yaw) : null,
    };
  }).catch(() => null);
}

/** 只读轮询联机场景的 def/grid 是否完成构造（levelBundle/game.enter 异步加载口径）。 */
async function waitLocationDefReady(page, { timeoutMs = 12_000, pollMs = 250 } = {}) {
  return pollUntil(() => page.evaluate(() => {
    const l = window.__game?.loc;
    const def = l?.def;
    const gr = l?.grid;
    const pl = l?.player;
    const ground = pl && typeof gr?.groundAt === "function" ? Number(gr.groundAt(pl.x, pl.z)) : NaN;
    return {
      w: Number(def?.w ?? 0), h: Number(def?.h ?? 0),
      zones: Array.isArray(def?.zones) ? def.zones.length : 0,
      spawns: def?.spawns ? Object.keys(def.spawns).length : 0,
      inter: Array.isArray(def?.inter) ? def.inter.length : 0,
      ground: Number.isFinite(ground) ? +ground.toFixed(2) : null,
    };
  }).catch(() => null), (s) => Boolean(s && s.w > 0 && s.h > 0 && s.zones > 0 && s.spawns > 0 && s.inter > 0 && s.ground !== null), {
    timeoutMs, pollMs, label: "location-def-ready", log: false,
  });
}

/** 取现重试前按产品 faceInteractYaw 复位角色/镜头/意图朝向（不作 TP、不改产品状态判据）。 */
async function faceCashZone(page, cashZoneId) {
  if (!cashZoneId) return { ok: false, reason: "no-zone" };
  return page.evaluate((id) => {
    const l = window.__game?.loc;
    const ch = l?.player;
    const it = l?.getInter?.(id) ?? null;
    if (!l || !ch || !it || typeof l.faceInteractYaw !== "function") return { ok: false, reason: "no-target" };
    const yaw = l.faceInteractYaw(ch, it);
    if (!Number.isFinite(Number(yaw))) return { ok: false, reason: "no-yaw" };
    if (window.__view && "yaw" in window.__view) window.__view.yaw = Number(yaw);
    ch.yaw = Number(yaw);
    if (ch.intent) ch.intent.yaw = Number(yaw);
    return { ok: true, yaw: +Number(yaw).toFixed(3) };
  }, cashZoneId).catch((err) => ({ ok: false, reason: String(err?.message ?? err).slice(0, 120) }));
}

/** 运行时扫四类可行走落点（室内/室外/桥上/桥下）；不写死坐标。 */
export async function discoverWalkSpots(page) {
  const ready = await waitLocationDefReady(page);
  if (!ready.ok) return { ok: false, reason: `def-not-ready:${ready.reason ?? "timeout"}`, tried: {} };
  return page.evaluate(() => {
    const g = window.__game;
    const l = g?.loc;
    const def = l?.def;
    const gr = l?.grid;
    const pl = l?.player;
    if (!def || !gr || !pl) return { ok: false, reason: "no-scene", tried: {} };
    const W = Number(def.w) || 0;
    const H = Number(def.h) || 0;
    const waterY = Number.isFinite(Number(def.waterY)) ? Number(def.waterY) : -Infinity;
    const blocked = (x, z, y) => {
      try { return Boolean(gr.circleBlocked(x, z, 0.35, y + 0.05, y + 1.7)); } catch { return true; }
    };
    const zoneAt = (x, z, kind) => {
      try { return l.zoneAt ? l.zoneAt(x, z, kind) : null; } catch { return null; }
    };
    const supportY = (x, z, feetY, step, includeGround) => {
      try {
        if (typeof gr.supportY === "function") return Number(gr.supportY(x, z, 0.35, feetY, step, includeGround));
        return Number(gr.groundAt(x, z));
      } catch { return NaN; }
    };
    // 联机客户端 location.ts:652 用 1x1 占位 NavGrid（不分配全图 nav），nav.ts:514 freeAt 对越界格恒 false，
    // 导致 loc.standable（location.ts:2160-2164）在城里几乎处处 false；联机时改用地表支撑+胶囊碰撞（同函数后半段判据）。
    const remoteNav = Boolean(g.remote === true || g.link?.g?.remote === true);
    const standable = (x, z, y) => {
      if (!remoteNav) {
        try { return Boolean(l.standable(x, z, y)); } catch { /* fallthrough */ }
      }
      const sup = supportY(x, z, y + 0.8, 0.8, true);
      if (!Number.isFinite(sup) || Math.abs(sup - y) > 1.0) return false;
      try {
        if (typeof gr.resolveCircle === "function") return !gr.resolveCircle({ x, z }, 0.4, y + 0.3, y + 1.7);
        return !gr.circleBlocked(x, z, 0.4, y + 0.3, y + 1.7);
      } catch { return false; }
    };
    const deckAt = (x, z) => {
      try {
        if (typeof gr.surfaceSupportAt !== "function") return null;
        const v = Number(gr.surfaceSupportAt(x, z, 60, 80, false));
        return Number.isFinite(v) ? v : null;
      } catch { return null; }
    };
    const clearanceAt = (x, z, y, maxDist) => {
      let best = { yaw: 0, clear: 0 };
      for (let i = 0; i < 8; i += 1) {
        const a = (i * Math.PI) / 4;
        const dx = Math.sin(a);
        const dz = Math.cos(a);
        let d = 0;
        for (; d + 0.5 <= maxDist; d += 0.5) {
          const nx = x + dx * (d + 0.5);
          const nz = z + dz * (d + 0.5);
          if (!standable(nx, nz, y) || blocked(nx, nz, y)) break;
        }
        if (d > best.clear) best = { yaw: a, clear: d };
      }
      return best;
    };
    const mkSpot = (x, z, y, extra) => {
      const c = clearanceAt(x, z, y, extra.maxClear || 3.5);
      if (c.clear < (extra.minClear || 1.0)) return null;
      return {
        point: { x: +x.toFixed(2), z: +z.toFixed(2), y: +y.toFixed(2) },
        moveYaw: Number(c.yaw.toFixed(3)), clearance: +c.clear.toFixed(2), ...extra.fields,
      };
    };
    const result = { ok: false, indoor: null, outdoor: null, bridge: null, under: null, tried: {}, grid: { w: W, h: H, waterY } };

    // 1) 室内：优先建筑 zone 内部 + standable/无碰撞/净空≥1.2m
    const zones = Array.isArray(def.zones) ? def.zones : [];
    const buildings = zones.filter((z) => z && z.kind === "building" && z.x1 > z.x0 && z.z1 > z.z0);
    let indoorTried = 0;
    for (const zn of buildings) {
      if (result.indoor) break;
      const x0 = Number(zn.x0) + 1.0;
      const x1 = Number(zn.x1) - 1.0;
      const z0 = Number(zn.z0) + 1.0;
      const z1 = Number(zn.z1) - 1.0;
      if (!(x1 > x0 && z1 > z0)) continue;
      const step = Math.max(1.5, Math.min(3.5, Math.sqrt((x1 - x0) * (z1 - z0)) / 6));
      for (let x = x0; x <= x1 && !result.indoor; x += step) {
        for (let z = z0; z <= z1 && !result.indoor; z += step) {
          indoorTried += 1;
          const cur = zoneAt(x, z, "building");
          if (!cur || cur.id !== zn.id) continue;
          const gy = Number(gr.groundAt(x, z));
          if (!Number.isFinite(gy) || gy <= waterY + 0.2) continue;
          const sy = supportY(x, z, gy + 1.6, 2.0, true);
          const y = Number.isFinite(sy) && Math.abs(sy - gy) <= 3.0 ? sy : gy;
          if (!standable(x, z, y) || blocked(x, z, y)) continue;
          const spot = mkSpot(x, z, y, { minClear: 2.2, maxClear: 4.0, fields: { zoneId: zn.id, zoneName: zn.name ?? null, zoneType: zn.type ?? null, source: `zone:${zn.id}`, yKind: "floor" } });
          if (spot) result.indoor = spot;
        }
      }
    }
    result.tried.indoor = indoorTried;

    // 2) 室外：产品 spawns 入口点/当前点，zoneAt building/room 为空 + 净空≥2m
    const sp = def.spawns ?? {};
    const spKeys = Object.keys(sp).sort((a, b) => {
      const score = (k) => (/^miami_enter_/.test(k) ? 0 : /^exit_/.test(k) ? 1 : /player|criminal/.test(k) ? 2 : 9);
      return score(a) - score(b);
    });
    let outdoorTried = 0;
    const outdoorCands = [];
    for (const k of spKeys) {
      const arr = Array.isArray(sp[k]) ? sp[k] : [];
      for (const p of arr.slice(0, 3)) {
        if (p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.z))) outdoorCands.push({ x: Number(p.x), z: Number(p.z), key: `spawns.${k}` });
      }
    }
    outdoorCands.push({ x: Number(pl.x), z: Number(pl.z), key: "player-pos" });
    for (const c of outdoorCands) {
      if (result.outdoor) break;
      outdoorTried += 1;
      if (zoneAt(c.x, c.z, "building") || zoneAt(c.x, c.z, "room")) continue;
      const gy = Number(gr.groundAt(c.x, c.z));
      if (!Number.isFinite(gy) || gy <= waterY + 0.2) continue;
      if (!standable(c.x, c.z, gy) || blocked(c.x, c.z, gy)) continue;
      const spot = mkSpot(c.x, c.z, gy, { minClear: 2.5, maxClear: 5.0, fields: { source: c.key, yKind: "ground" } });
      if (spot) result.outdoor = spot;
    }
    result.tried.outdoor = outdoorTried;

    // 3) 桥上/桥下：扫描网格找 elevated deck（高于底层≥1.8m，非建筑内，isOnElevatedDeck=true）与同点/近点底层干地
    let scanCells = 0;
    let deckSeen = 0;
    let bestDeck = null;
    let bestUnder = null;
    let bestPair = null;
    const step = 6;
    const maxValidProbe = 60;
    for (let x = 4; x <= W - 4 && (!result.bridge || !result.under); x += step) {
      for (let z = 4; z <= H - 4; z += step) {
        if (result.bridge && result.under) break;
        scanCells += 1;
        const gy = Number(gr.groundAt(x, z));
        if (!Number.isFinite(gy)) continue;
        const deck = deckAt(x, z);
        if (deck === null || !(deck > gy + 1.8)) continue;
        if (zoneAt(x, z, "building")) continue;
        let onDeck = false;
        try { onDeck = typeof l.isOnElevatedDeck === "function" ? Boolean(l.isOnElevatedDeck(x, z, deck)) : false; } catch { onDeck = false; }
        if (!onDeck) continue;
        deckSeen += 1;
        if (deckSeen > maxValidProbe && result.bridge) continue;
        if (!standable(x, z, deck) || blocked(x, z, deck)) continue;
        const deckSpot = mkSpot(x, z, deck, { minClear: 2.2, maxClear: 4.0, fields: { source: "elevated-deck", deckY: +deck.toFixed(2), groundY: +gy.toFixed(2), yKind: "deck" } });
        if (deckSpot && (!bestDeck || deckSpot.clearance > bestDeck.clearance)) bestDeck = deckSpot;
        // 桥下：同点底层干地（非建筑、高于水面、standable、非 elevated deck 层）
        if (gy > waterY + 0.2 && !zoneAt(x, z, "building") && !zoneAt(x, z, "room") && standable(x, z, gy) && !blocked(x, z, gy)) {
          let onDeckGround = false;
          try { onDeckGround = typeof l.isOnElevatedDeck === "function" ? Boolean(l.isOnElevatedDeck(x, z, gy)) : false; } catch { onDeckGround = false; }
          if (!onDeckGround) {
            const underSpot = mkSpot(x, z, gy, { minClear: 2.2, maxClear: 4.0, fields: { source: "under-deck", deckY: +deck.toFixed(2), groundY: +gy.toFixed(2), yKind: "ground" } });
            if (underSpot && (!bestUnder || underSpot.clearance > bestUnder.clearance)) bestUnder = underSpot;
            if (deckSpot && underSpot && (!bestPair || (deckSpot.clearance + underSpot.clearance) > (bestPair.deck.clearance + bestPair.under.clearance))) {
              bestPair = { deck: deckSpot, under: underSpot };
            }
          }
        }
      }
    }
    result.bridge = bestDeck;
    result.under = bestUnder;
    result.tried.elevated = { scanCells, deckSeen, pair: Boolean(bestPair) };
    result.ok = Boolean(result.indoor && result.outdoor && result.bridge && result.under);
    result.reason = result.ok ? null : `missing:${["indoor", "outdoor", "bridge", "under"].filter((k) => !result[k]).join(",")}`;
    return result;
  }).catch((err) => ({ ok: false, reason: `eval-error:${String(err?.message ?? err).slice(0, 120)}`, tried: {} }));
}

/** 真实 W 行走一段并回读前后层/地面/zone 状态（TP 仅作点位构造 setup）。 */
export async function walkLayerSegment(page, spot, { testInfo = null, segment = "walk", wantMs = 800 } = {}) {
  if (!spot?.point) return { ok: false, reason: "no-spot", segment };
  const pre = await precheckStandPoint(page, spot.point).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
  if (!pre.ok) return { ok: false, reason: `precheck:${pre.reason ?? "fail"}`, segment, spot };
  const tp = await tpToPoint(page, pre.point, { tolX: 1.2, tolZ: 1.6, tolY: 1.4 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
  if (!tp.ok) return { ok: false, reason: `tp:${tp.reason ?? "fail"}`, segment, spot, tp };
  await page.evaluate((yaw) => {
    const pl = window.__game?.loc?.player;
    if (window.__view && "yaw" in window.__view) window.__view.yaw = yaw;
    if (pl) pl.yaw = yaw;
  }, Number(spot.moveYaw ?? 0)).catch(() => undefined);
  await page.waitForTimeout(260);
  await ensureStanding(page).catch(() => ({ ok: false }));
  const runway = planMoveRunway({ clearance: Number(spot.clearance), wantMs, margin: 1.2, minUsable: 0.6 });
  if (!runway.feasible) return { ok: false, reason: `clearance:${spot.clearance ?? "?"}`, segment, spot, runway };
  let before = null;
  let after = null;
  let guard = null;
  try {
    const res = await act(page, async () => {
      before = await readLayerPlayerState(page);
      await page.keyboard.down("w").catch(() => undefined);
      try { await page.waitForTimeout(runway.ms); } finally { await page.keyboard.up("w").catch(() => undefined); }
      await page.waitForTimeout(220);
      after = await readLayerPlayerState(page);
    }, { testInfo, reason: `ROW-190-walk-${segment}`, aliveProbe: true, allowPromptMenu: true });
    guard = res.guard ?? null;
  } catch (err) {
    return { ok: false, reason: `guard:${String(err?.message ?? err).slice(0, 160)}`, segment, spot, runway, before, after };
  }
  if (!before || !after) return { ok: false, reason: "state-unreadable", segment, spot, runway, before, after, guard };
  const moved = +Math.hypot(after.x - before.x, after.z - before.z).toFixed(2);
  const groundDeltaAfter = after.groundY !== null ? +(after.y - after.groundY).toFixed(2) : null;
  const groundDeltaBefore = before.groundY !== null ? +(before.y - before.groundY).toFixed(2) : null;
  const layerDeltaAfter = before.y !== null ? +(after.y - before.y).toFixed(2) : null;
  return {
    ok: moved > 0.5, reason: moved > 0.5 ? null : `not-moved(${moved}m)`,
    segment, spot, runway, runwayText: describeRunway(runway),
    before, after, moved, groundDeltaBefore, groundDeltaAfter, layerDeltaAfter,
    endOnDeck: after.onDeck, startOnDeck: before.onDeck,
    guard: guard ? { totalMs: guard.totalMs ?? null, mapMs: guard.mapMs ?? null, alive: guard.alive ?? null } : null,
  };
}

/** 读取街段行走采样（位置/地面/实体包围/区域/游泳状态）。 */
export async function readStreetSample(page) {
  return page.evaluate(() => {
    const g = window.__game;
    const l = g?.loc;
    const pl = l?.player;
    const gr = l?.grid;
    if (!l || !pl || !gr) return null;
    const gy = Number(gr.groundAt(pl.x, pl.z));
    let insideSolid = false;
    try { insideSolid = Boolean(gr.circleBlocked(pl.x, pl.z, 0.12, pl.y + 0.3, pl.y + 1.5)); } catch { insideSolid = false; }
    let zoneBuilding = null;
    try { zoneBuilding = l.zoneAt ? (l.zoneAt(pl.x, pl.z, "building")?.id ?? null) : null; } catch { zoneBuilding = null; }
    return {
      x: Number(pl.x), y: Number(pl.y), z: Number(pl.z),
      groundY: Number.isFinite(gy) ? gy : null,
      insideSolid, zoneBuilding,
      swimming: pl.swimming === true,
      alive: pl.alive ?? null,
      grounded: pl.grounded ?? null,
    };
  }).catch(() => null);
}

/** 沿街逐段真实行走（从产品 spawn 入口点起走，每段 120ms 采样；返回段与异常记录）。 */
export async function recordStreetSegments(page, { testInfo = null, maxAnchors = 3, ms = 1200 } = {}) {
  const ready = await waitLocationDefReady(page);
  if (!ready.ok) return { ok: false, segments: [], anomalies: [], anchors: 0, reason: `def-not-ready:${ready.reason ?? "timeout"}` };
  const anchorsRaw = await page.evaluate(() => {
    const def = window.__game?.loc?.def;
    const sp = def?.spawns ?? {};
    const out = [];
    const keys = Object.keys(sp).sort((a, b) => {
      const score = (k) => (/^miami_enter_/.test(k) ? 0 : /^exit_/.test(k) ? 1 : 9);
      return score(a) - score(b);
    });
    for (const k of keys) {
      const arr = Array.isArray(sp[k]) ? sp[k] : [];
      const p = arr[0];
      if (!p || !Number.isFinite(Number(p.x)) || !Number.isFinite(Number(p.z))) continue;
      const dup = out.some((o) => Math.hypot(o.x - Number(p.x), o.z - Number(p.z)) < 25);
      if (dup) continue;
      out.push({ key: `spawns.${k}`, x: Number(p.x), z: Number(p.z), yaw: Number(p.yaw ?? 0) });
      if (out.length >= 12) break;
    }
    return out;
  }).catch(() => []);
  // 每个锚点计算可走方向（8 向净空，不写死）
  const dirs = await page.evaluate((anchors) => {
    const l = window.__game?.loc;
    const gr = l?.grid;
    if (!l || !gr) return [];
    const g0 = window.__game;
    const remoteNav = Boolean(g0?.remote === true || g0?.link?.g?.remote === true);
    const supportY = (x, z, feetY, step, includeGround) => {
      try {
        if (typeof gr.supportY === "function") return Number(gr.supportY(x, z, 0.35, feetY, step, includeGround));
        return Number(gr.groundAt(x, z));
      } catch { return NaN; }
    };
    // 同 discoverWalkSpots：联机客户端 nav 是 1x1 占位（location.ts:652），不能用 loc.standable。
    const standable = (x, z, y) => {
      if (!remoteNav) {
        try { return Boolean(l.standable(x, z, y)); } catch { /* fallthrough */ }
      }
      const sup = supportY(x, z, y + 0.8, 0.8, true);
      if (!Number.isFinite(sup) || Math.abs(sup - y) > 1.0) return false;
      try {
        if (typeof gr.resolveCircle === "function") return !gr.resolveCircle({ x, z }, 0.4, y + 0.3, y + 1.7);
        return !gr.circleBlocked(x, z, 0.4, y + 0.3, y + 1.7);
      } catch { return false; }
    };
    const blocked = (x, z, y) => { try { return Boolean(gr.circleBlocked(x, z, 0.35, y + 0.05, y + 1.7)); } catch { return true; } };
    const out = [];
    for (const a of anchors) {
      const gy = Number(gr.groundAt(a.x, a.z));
      if (!Number.isFinite(gy)) { out.push({ ...a, ok: false, reason: "no-ground" }); continue; }
      let best = null;
      for (let i = 0; i < 8; i += 1) {
        const ang = (i * Math.PI) / 4;
        const dx = Math.sin(ang); const dz = Math.cos(ang);
        let d = 0;
        for (; d + 0.5 <= 5; d += 0.5) {
          const nx = a.x + dx * (d + 0.5); const nz = a.z + dz * (d + 0.5);
          if (!standable(nx, nz, gy) || blocked(nx, nz, gy)) break;
        }
        if (!best || d > best.clear) best = { yaw: ang, clear: d };
      }
      if (!best || best.clear < 2.0) { out.push({ ...a, ok: false, reason: `no-clearance(${best?.clear ?? 0})`, y: gy }); continue; }
      out.push({ ...a, ok: true, y: gy, moveYaw: +best.yaw.toFixed(3), clear: +best.clear.toFixed(2) });
    }
    return out;
  }, anchorsRaw).catch(() => []);
  const anchors = dirs.filter((d) => d.ok).slice(0, maxAnchors);
  const segments = [];
  const anomalies = [];
  for (let i = 0; i < anchors.length; i += 1) {
    const a = anchors[i];
    const pre = await precheckStandPoint(page, { x: a.x, z: a.z, y: a.y }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 100) }));
    if (!pre.ok) { segments.push({ index: i, anchor: a, ok: false, reason: `precheck:${pre.reason}` }); continue; }
    const tp = await tpToPoint(page, pre.point, { tolX: 1.6, tolZ: 2.0, tolY: 1.4 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 100) }));
    if (!tp.ok) { segments.push({ index: i, anchor: a, ok: false, reason: `tp:${tp.reason}` }); continue; }
    await page.evaluate((yaw) => {
      const pl = window.__game?.loc?.player;
      if (window.__view && "yaw" in window.__view) window.__view.yaw = yaw;
      if (pl) pl.yaw = yaw;
    }, a.moveYaw).catch(() => undefined);
    await page.waitForTimeout(260);
    await ensureStanding(page).catch(() => ({ ok: false }));
    const streetRunway = planMoveRunway({ clearance: Number(a.clear), wantMs: ms, margin: 1.2, minUsable: 1.0 });
    const holdMs = streetRunway.feasible ? streetRunway.ms : Math.min(ms, 400);
    const samples = [];
    try {
      await act(page, async () => {
        const t0 = Date.now();
        await page.keyboard.down("w").catch(() => undefined);
        try {
          while (Date.now() - t0 < holdMs) {
            const s = await readStreetSample(page);
            if (s) samples.push({ tMs: Date.now() - t0, ...s });
            await page.waitForTimeout(120);
          }
        } finally { await page.keyboard.up("w").catch(() => undefined); }
        await page.waitForTimeout(180);
        const last = await readStreetSample(page);
        if (last) samples.push({ tMs: Date.now() - t0, ...last });
      }, { testInfo, reason: `ROW-190-street-${i}`, aliveProbe: false, allowPromptMenu: true });
    } catch (err) {
      segments.push({ index: i, anchor: a, ok: false, reason: `guard:${String(err?.message ?? err).slice(0, 140)}`, samples });
      continue;
    }
    const start = samples[0] ?? null;
    const end = samples.at(-1) ?? null;
    const moved = start && end ? +Math.hypot(end.x - start.x, end.z - start.z).toFixed(2) : 0;
    const fallSamples = samples.filter((s) => s.groundY !== null && (s.swimming || s.y < s.groundY - 0.6 || s.alive === false));
    const clipSamples = samples.filter((s) => s.insideSolid === true);
    const seg = {
      index: i, anchor: a, ok: Boolean(start && end), moved,
      start: start ? { x: +start.x.toFixed(2), y: +start.y.toFixed(2), z: +start.z.toFixed(2), groundY: start.groundY, zoneBuilding: start.zoneBuilding } : null,
      end: end ? { x: +end.x.toFixed(2), y: +end.y.toFixed(2), z: +end.z.toFixed(2), groundY: end.groundY, zoneBuilding: end.zoneBuilding } : null,
      sampleCount: samples.length, stuck: moved < 0.25,
      fallCount: fallSamples.length, clipCount: clipSamples.length,
      samples: samples.slice(0, 16).map((s) => ({ tMs: s.tMs, x: +s.x.toFixed(2), y: +s.y.toFixed(2), z: +s.z.toFixed(2), groundY: s.groundY, swimming: s.swimming, insideSolid: s.insideSolid })),
    };
    segments.push(seg);
    if (fallSamples.length) {
      const s = fallSamples[0];
      anomalies.push({ type: "fall", segment: i, reason: `掉地/落水（y=${s.y.toFixed(2)} ground=${s.groundY ?? "?"} swimming=${s.swimming ? "是" : "否"}）`, x: +s.x.toFixed(2), z: +s.z.toFixed(2), y: +s.y.toFixed(2) });
    }
    if (clipSamples.length) {
      const s = clipSamples[0];
      anomalies.push({ type: "clip", segment: i, reason: `疑似穿墙/卡入实体（实体重叠=true）`, x: +s.x.toFixed(2), z: +s.z.toFixed(2), y: +s.y.toFixed(2) });
    }
  }
  return { ok: segments.length > 0, segments, anomalies, anchors: anchors.length };
}

/** 真实尝试一扇门：站门前→按 E 开门（若需）→正对门→真实 W 穿门→记录通行/不通。 */
export async function tryDoorWalkThrough(page, door, { testInfo = null } = {}) {
  const info = { doorId: door.doorId, interId: door.interId, zone: door.zone ?? null, zoneType: door.zoneType ?? null, zoneName: door.zoneName ?? null, lock: door.lock ?? null, unlocked: door.unlocked ?? null };
  const before = await readDoor(page, door.doorId).catch(() => null);
  if (!before?.exists) return { ok: false, through: false, reason: "door-missing", info };
  const stand = await standAtDoor(page, door.interId).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  if (!stand?.ok) return { ok: false, through: false, reason: `stand:${stand?.reason ?? "fail"}`, info, before };
  const menu = await readDoorMenu(page, door.interId).catch(() => null);
  const options = menu?.model?.options ?? [];
  const opt = options.find((o) => !o.blocked && (o.id === "open" || o.id === "toggle" || o.id === "close")) ?? options.find((o) => !o.blocked) ?? null;
  let pressed = null;
  let openState = before;
  if (!before.open && opt) {
    try {
      await act(page, async () => { await page.keyboard.press("e"); }, {
        allowPromptMenu: true, aliveProbe: false, testInfo, reason: `ROW-190-door-open-${door.doorId}`,
      });
      pressed = true;
    } catch (err) { pressed = false; info.pressError = String(err?.message ?? err).slice(0, 120); }
    const waited = await pollUntil(() => readDoor(page, door.doorId), (d) => Boolean(d && d.open === true), {
      timeoutMs: 2_500, pollMs: 150, label: `door-open-${door.doorId}`, log: false,
    });
    openState = waited.value ?? (await readDoor(page, door.doorId));
  }
  const zoneBefore = await readZoneAt(page, "building").catch(() => null);
  await faceDoor(page, door.doorId, { tolerance: 0.2 }).catch(() => null);
  await page.waitForTimeout(200);
  const posBefore = await readLayerPlayerState(page);
  let posAfter = null;
  try {
    await act(page, async () => {
      await page.keyboard.down("w").catch(() => undefined);
      try { await page.waitForTimeout(900); } finally { await page.keyboard.up("w").catch(() => undefined); }
      await page.waitForTimeout(200);
      posAfter = await readLayerPlayerState(page);
    }, { allowPromptMenu: true, aliveProbe: false, testInfo, reason: `ROW-190-door-walk-${door.doorId}` });
  } catch (err) {
    return { ok: false, through: false, reason: `walk-guard:${String(err?.message ?? err).slice(0, 140)}`, info, before: openState, menu: { title: menu?.model?.title ?? null, options }, opt: opt ? { id: opt.id, text: opt.text, blocked: opt.blocked ?? null } : null, zoneBefore, posBefore };
  }
  const zoneAfter = await readZoneAt(page, "building").catch(() => null);
  const moved = posBefore && posAfter ? +Math.hypot(posAfter.x - posBefore.x, posAfter.z - posBefore.z).toFixed(2) : 0;
  const through = moved > 0.5;
  return {
    ok: true, through, moved, reason: through ? null : "door-pass-blocked",
    info, before, afterOpen: openState,
    pressed: pressed === true,
    menu: { title: menu?.model?.title ?? null, options: options.map((o) => ({ id: o.id, text: o.text, blocked: o.blocked ?? null })) },
    opt: opt ? { id: opt.id, text: opt.text, blocked: opt.blocked ?? null } : null,
    zoneBefore: zoneBefore ? { zoneId: zoneBefore.zoneId, zoneName: zoneBefore.zoneName } : null,
    zoneAfter: zoneAfter ? { zoneId: zoneAfter.zoneId, zoneName: zoneAfter.zoneName } : null,
    posBefore: posBefore ? { x: +posBefore.x.toFixed(2), y: +posBefore.y.toFixed(2), z: +posBefore.z.toFixed(2) } : null,
    posAfter: posAfter ? { x: +posAfter.x.toFixed(2), y: +posAfter.y.toFixed(2), z: +posAfter.z.toFixed(2) } : null,
  };
}

/** 运行时选可尝试的门（优先无锁/已解锁外门，跳过已消费的门）。 */
export async function pickDoorTargets(page, { max = 2 } = {}) {
  const picked = await pickDoor(page, { limit: 60 }).catch(() => ({ ok: false, doors: [] }));
  const doors = (picked.doors ?? []).filter((d) => (d.unlocked === true || !d.lock) && d.zone);
  const out = [];
  for (const d of doors) {
    if (out.length >= max) break;
    const regKey = await registryKey(page, "door", d.doorId);
    if (regKey && isConsumed(regKey)) continue;
    out.push({ ...d, regKey });
  }
  return { ok: out.length > 0, doors: out, total: picked.doors?.length ?? 0, reason: out.length ? null : "no-unlocked-door" };
}

/** 读玩家经济/身份/背包快照（只读）。 */
export async function readEconomySnapshot(page) {
  return page.evaluate(() => {
    const g = window.__game;
    const l = g?.loc;
    const p = g?.p;
    const pl = l?.player;
    if (!g || !l || !p || !pl) return null;
    const tx = (el) => String(el?.innerText || el?.textContent || "").replace(/\s+/g, " ").trim();
    const slots = [];
    const counts = {};
    (p.inv?.slots ?? []).forEach((s, i) => {
      if (!s || !s.id) return;
      const n = Number(s.n) || 0;
      slots.push({ slot: i, id: s.id, n, ammo: Number(s.ammo) || 0 });
      counts[s.id] = (counts[s.id] ?? 0) + n;
    });
    const toasts = [...document.querySelectorAll(".hud-toasts *, .hud-toast, .toast")].map(tx).filter(Boolean).slice(-6);
    return {
      locId: l.def?.id ?? null,
      identity: p.identity ?? null,
      masked: Boolean(pl.masked),
      cash: Number.isFinite(Number(p.cash)) ? Number(p.cash) : null,
      slots, counts,
      action: pl.action ? { kind: pl.action.kind ?? null, t: Number(pl.action.t ?? 0), dur: Number(pl.action.dur ?? 0), label: pl.action.label ?? null, hold: pl.action.hold === true } : null,
      alive: pl.alive ?? null,
      toasts,
    };
  }).catch(() => null);
}

export async function readCashZoneState(page, cashId) {
  return page.evaluate((id) => {
    const l = window.__game?.loc;
    const it = l?.getInter?.(id) ?? (Array.isArray(l?.inter) ? l.inter.find((x) => x.id === id) : null) ?? null;
    if (!it) return null;
    const d = it.data ?? {};
    return {
      id: it.id, kind: it.kind ?? null, label: it.label ?? null,
      x: Number(it.x), z: Number(it.z),
      enabled: it.enabled !== false, hidden: it.hidden === true,
      data: {
        cash: Number(d.cash ?? 0),
        owners: Array.isArray(d.owners) ? d.owners.slice(0, 6) : [],
        byOwner: Array.isArray(d.byOwner) ? d.byOwner.map((o) => ({ amount: Number(o.amount) || 0, owner: o.owner ?? null })) : [],
        protected: Array.isArray(d.protected) ? d.protected.map((o) => ({ owner: o.owner ?? null, until: Number(o.until ?? 0) })) : [],
      },
    };
  }, cashId).catch(() => null);
}

/** 枚举销赃人与其关联现金区。 */
export async function pickFenceTargets(page) {
  return page.evaluate(() => {
    const l = window.__game?.loc;
    const pl = l?.player;
    if (!l) return { fences: [], cash: [] };
    const list = [];
    const seen = new Set();
    const push = (it) => {
      if (!it || !it.id || seen.has(it.id)) return;
      seen.add(it.id);
      list.push(it);
    };
    for (const it of (Array.isArray(l.def?.inter) ? l.def.inter : [])) push(it);
    for (const it of (Array.isArray(l.inter) ? l.inter : [])) push(it);
    if (l.interById && typeof l.interById.values === "function") {
      for (const it of l.interById.values()) push(it);
    }
    const fences = [];
    const cash = [];
    for (const it of list) {
      if (it.hidden === true || it.enabled === false) continue;
      if (it.kind === "city_fence") {
        const cashZoneId = String(it.data?.cashZone ?? "");
        fences.push({
          id: String(it.id), kind: it.kind, label: it.label ?? null,
          x: Number(it.x), z: Number(it.z),
          y: Number.isFinite(Number(it.y)) ? Number(it.y) : (Number.isFinite(Number(it.yOffset)) ? Number(it.yOffset) : null),
          radius: Number(it.radius) || 2.8,
          cashZoneId,
          dist: pl ? +Math.hypot(Number(it.x) - pl.x, Number(it.z) - pl.z).toFixed(1) : null,
        });
      } else if (it.kind === "city_cash") {
        const d = it.data ?? {};
        cash.push({
          id: String(it.id), label: it.label ?? null,
          x: Number(it.x), z: Number(it.z),
          y: Number.isFinite(Number(it.y)) ? Number(it.y) : (Number.isFinite(Number(it.yOffset)) ? Number(it.yOffset) : null),
          radius: Number.isFinite(Number(it.radius)) ? Number(it.radius) : 2.8,
          cash: Number(d.cash ?? 0),
          owners: Array.isArray(d.owners) ? d.owners.slice(0, 6) : [],
          byOwner: Array.isArray(d.byOwner) ? d.byOwner.map((o) => ({ amount: Number(o.amount) || 0, owner: o.owner ?? null })) : [],
        });
      }
    }
    fences.sort((a, b) => (a.dist ?? 999) - (b.dist ?? 999));
    return { fences, cash };
  }).catch(() => ({ fences: [], cash: [] }));
}

/** 读销赃人面板状态（DOM 契约）。 */
export async function readFencePanelState(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0)) return false;
      const cs = getComputedStyle(el);
      return cs.display !== "none" && cs.visibility !== "hidden";
    };
    const tx = (el) => String(el?.innerText || el?.textContent || "").replace(/\s+/g, " ").trim();
    const panel = [...document.querySelectorAll('#ui .panel[data-panel="fence"]')].find(vis) ?? null;
    const root = document.querySelector('[data-rn-component="fence-trade-view"]');
    const primary = root?.querySelector(".rn-pc-fence-primary") ?? null;
    const selectAll = root?.querySelector(".rn-pc-fence-select-all") ?? null;
    const staged = [...(root?.querySelectorAll(".rn-pc-fence-slot") ?? [])].map((b) => ({
      slot: b.dataset?.slot ?? null, selected: b.dataset?.selected ?? null, aria: b.getAttribute("aria-label") ?? "", text: tx(b),
    }));
    const bagCells = [...document.querySelectorAll('[data-rn-inv-slot="bag"] .rn-pc-bag-cell[data-slot], [data-rn-component="bag-window-view"] .rn-pc-bag-cell[data-slot]')]
      .filter(vis)
      .map((el) => {
        let stack = null;
        try { stack = el.dataset?.dragStack ? JSON.parse(el.dataset.dragStack) : null; } catch { stack = null; }
        return { slot: Number(el.dataset?.slot), kind: el.dataset?.kind ?? null, empty: el.dataset?.kind === "empty" || el.classList.contains("is-empty"), stack };
      });
    const summary = [...(root?.querySelectorAll(".rn-pc-fence-summary-row") ?? [])].map((el) => ({ text: tx(el), emphasis: el.dataset?.emphasis ?? null }));
    const payoutEl = root?.querySelector(".rn-pc-fence-payout");
    const hintEl = root?.querySelector(".rn-pc-fence-hint");
    const toast = tx(document.querySelector(".hud-toast, .toast, .hud-toasts > *"));
    return {
      open: Boolean(panel && root && vis(root)),
      panelId: panel?.dataset?.panel ?? null,
      primary: primary ? {
        exists: true, disabled: primary.disabled === true,
        ariaDisabled: primary.getAttribute("aria-disabled") === "true",
        busy: primary.getAttribute("aria-busy") === "true" || primary.classList.contains("is-busy"),
        text: tx(primary),
      } : { exists: false, disabled: true, ariaDisabled: false, busy: false, text: "" },
      selectAll: selectAll ? { exists: true, disabled: selectAll.disabled === true, text: tx(selectAll) } : { exists: false, disabled: true, text: "" },
      staged, bagCells, summary,
      payout: payoutEl && !payoutEl.hidden ? tx(payoutEl) : null,
      hint: hintEl && !hintEl.hidden ? tx(hintEl) : null,
      toast,
    };
  }).catch(() => null);
}

/** 打开销赃人交易面板：站位→真实 E（菜单 trade）→轮询面板可见。 */
export async function openFencePanel(page, fence, { testInfo = null, reason = "ROW-190-fence" } = {}) {
  const prepared = await prepareCityLootStand(page, fence, {
    distance: 1.3, requireMenu: true,
    menuPredicate: (m) => Boolean(m.options?.some((o) => !o.blocked && (String(o.id) === "trade" || /交易/.test(String(o.text ?? ""))))),
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  if (!prepared.ok) return { ok: false, reason: prepared.reason ?? "stand-failed", prepared };
  const pressed = await pressInteractE(page, { reason: `${reason}-open`, testInfo }).catch((e) => ({ guard: { ok: false, error: String(e?.message ?? e).slice(0, 120) } }));
  const hit = await pollUntil(() => readFencePanelState(page), (s) => Boolean(s?.open), {
    timeoutMs: 5_000, pollMs: 150, label: "fence-panel-open", log: false,
  });
  const state = hit.value ?? (await readFencePanelState(page));
  return {
    ok: Boolean(hit.ok && state?.open), ms: hit.ms ?? null, pressed: pressed?.guard?.ok !== false,
    stand: { ok: true }, menu: prepared.menu ? { title: prepared.menu.modelTitle ?? prepared.menu.title ?? null, options: (prepared.menu.options ?? []).map((o) => ({ id: o.id, text: o.text, blocked: o.blocked ?? null })) } : null,
    state, reason: hit.ok ? null : "fence-panel-not-open",
  };
}

/** 在销赃面板把物品加入待售：优先「全选赃物」，不行再双击背包格（按 itemId 找 slot）。 */
export async function stageFenceGoods(page, { testInfo = null, itemId = null, bagSlot = null } = {}) {
  let state = await readFencePanelState(page);
  if (!state?.open) return { ok: false, reason: "panel-closed", state };
  const notes = [];
  if (state.selectAll?.exists && !state.selectAll.disabled) {
    try {
      await act(page, async () => {
        await page.locator(".rn-pc-fence-select-all").first().click({ timeout: 3_000 });
      }, { keepPanels: true, aliveProbe: false, allowPromptMenu: true, testInfo, reason: "ROW-190-fence-select-all" });
      notes.push("select-all-clicked");
    } catch (err) { notes.push(`select-all-failed:${String(err?.message ?? err).slice(0, 80)}`); }
    await page.waitForTimeout(350);
    state = await readFencePanelState(page);
  }
  if (state?.primary?.disabled || !(state?.staged?.length > 0)) {
    let slot = Number.isInteger(bagSlot) ? bagSlot : null;
    if (slot === null && itemId) {
      const hit = (state.bagCells ?? []).find((c) => c?.stack?.id === itemId);
      if (hit) slot = hit.slot;
    }
    if (slot !== null) {
      const sel = `.rn-pc-bag-cell[data-slot="${slot}"]`;
      try {
        await act(page, async () => {
          await page.locator(sel).first().dblclick({ timeout: 3_000 });
        }, { keepPanels: true, aliveProbe: false, allowPromptMenu: true, testInfo, reason: "ROW-190-fence-pick-item" });
        notes.push(`bag-dblclick:${slot}`);
      } catch (err) { notes.push(`bag-dblclick-failed:${String(err?.message ?? err).slice(0, 80)}`); }
      await page.waitForTimeout(350);
      state = await readFencePanelState(page);
    }
  }
  const ready = Boolean(state?.open && state.primary?.exists && !state.primary.disabled && (state.staged?.length > 0));
  return { ok: ready, reason: ready ? null : "not-staged-or-primary-disabled", state, actions: notes };
}

/** 点击「完成交易」并等待面板关闭（结算由 waitFenceSettlement 轮询权威状态）。 */
export async function clickFencePrimary(page, { testInfo = null } = {}) {
  const before = await readFencePanelState(page);
  if (!before?.open || !before.primary?.exists || before.primary.disabled) return { ok: false, reason: "primary-unavailable", before };
  try {
    await act(page, async () => {
      await page.locator(".rn-pc-fence-primary").first().click({ timeout: 3_000 });
    }, { keepPanels: true, aliveProbe: false, allowPromptMenu: true, testInfo, reason: "ROW-190-fence-deal" });
  } catch (err) {
    return { ok: false, reason: `click-failed:${String(err?.message ?? err).slice(0, 100)}`, before };
  }
  const closed = await pollUntil(() => readFencePanelState(page), (s) => Boolean(s && !s.open), {
    timeoutMs: 4_000, pollMs: 150, label: "fence-panel-close", log: false,
  });
  const after = await readFencePanelState(page);
  return { ok: closed.ok, clicked: true, before, after, ms: closed.ms ?? null, reason: closed.ok ? null : "panel-not-closed" };
}

/** 轮询成交后的权威状态：背包物品减少 + 现金区 cash 增加（待领货款）。 */
export async function waitFenceSettlement(page, { cashZoneId, itemId, itemBefore, cashBefore, timeoutMs = 8_000 } = {}) {
  const t0 = Date.now();
  let lastEco = null;
  let lastZone = null;
  while (Date.now() - t0 < timeoutMs) {
    lastEco = await readEconomySnapshot(page);
    lastZone = cashZoneId ? await readCashZoneState(page, cashZoneId) : null;
    const invNow = Number(lastEco?.counts?.[itemId] ?? 0);
    const zoneCash = Number(lastZone?.data?.cash ?? 0);
    if (lastEco && invNow < Number(itemBefore ?? 0) && (!cashZoneId || zoneCash > Number(cashBefore ?? 0))) {
      return { ok: true, ms: Date.now() - t0, eco: lastEco, zone: lastZone };
    }
    await page.waitForTimeout(160);
  }
  return { ok: false, reason: "settlement-timeout", ms: Date.now() - t0, eco: lastEco, zone: lastZone };
}

/** 长按 E 在现金区领取热钱（hold=true，不能提前松手）。 */
/**
 * 在现金区按住 E 领取热钱。按源码 `cashSettlement.ts:415-450`：collect 动作 dur=0.75s、hold=true、breakOnInput=true，
 * 被打断位含 `INTERRUPT.Damage`（actionInterrupt.ts:76-79 `collect: LAND_CHANNEL`）；城内红名可能被巡警/安保擦伤打断读条，
 * 因此按次重试（不放宽判据：仍要求现金增加 + 现金区余额下降）。每次记录 action.t/dur 与采样，便于区分「被打断」与「未起手」。
 */
export async function holdCashClaim(page, { testInfo = null, cashZoneId = null, cashBefore = null, timeoutMs = 8_000, attempts = 4, reason = "ROW-190-cash-claim" } = {}) {
  const totalBudget = Math.max(1_000, Number(timeoutMs) || 8_000);
  const nAttempts = Math.max(1, Math.min(6, Number(attempts) || 4));
  const perAttemptMs = Math.min(2_600, Math.max(700, Math.floor(totalBudget / nAttempts)));
  const zoneBefore = cashZoneId ? await readCashZoneState(page, cashZoneId) : null;
  const samples = [];
  const attemptLog = [];
  let after = null;
  let zoneAfter = zoneBefore;
  let actionSeen = null;
  let guard = null;
  let error = null;
  const startedAll = Date.now();
  for (let attempt = 1; attempt <= nAttempts; attempt += 1) {
    if (attempt > 1 && Date.now() - startedAll >= totalBudget) break;
    if (attempt > 1) await faceCashZone(page, cashZoneId).catch(() => undefined);
    const started = Date.now();
    let lastAction = null;
    error = null;
    try {
      const res = await act(page, async () => {
        await page.bringToFront().catch(() => undefined);
        await page.keyboard.down("e").catch(() => undefined);
        try {
          const t0 = Date.now();
          while (Date.now() - t0 < perAttemptMs) {
            const eco = await readEconomySnapshot(page);
            const zone = cashZoneId ? await readCashZoneState(page, cashZoneId) : null;
            if (eco?.action) {
              const cur = { kind: eco.action.kind, label: eco.action.label, dur: eco.action.dur, hold: eco.action.hold };
              if (!actionSeen) actionSeen = cur;
              lastAction = eco.action;
            }
            if (samples.length < 24) {
              samples.push({
                attempt, ms: Date.now() - t0, cash: eco?.cash ?? null, zoneCash: zone?.data?.cash ?? null,
                action: eco?.action?.kind ?? null, t: eco?.action?.t ?? null, dur: eco?.action?.dur ?? null,
              });
            }
            const cashNow = Number(eco?.cash ?? 0);
            const zoneCashNow = Number(zone?.data?.cash ?? 0);
            const done = cashBefore !== null && cashNow > Number(cashBefore)
              && (!cashZoneId || zoneCashNow < Number(zoneBefore?.data?.cash ?? zoneCashNow) || cashNow >= Number(cashBefore) + zoneCashNow);
            if (done && !eco?.action) break;
            await page.waitForTimeout(120);
          }
        } finally {
          await page.keyboard.up("e").catch(() => undefined);
          await page.waitForTimeout(220);
        }
        after = await readEconomySnapshot(page);
        zoneAfter = cashZoneId ? await readCashZoneState(page, cashZoneId) : zoneAfter;
      }, { testInfo, reason: `${reason}#${attempt}`, allowPromptMenu: true, aliveProbe: false, keepPanels: false });
      guard = res.guard ?? guard;
    } catch (err) {
      error = String(err?.message ?? err).slice(0, 160);
      after = await readEconomySnapshot(page);
      zoneAfter = cashZoneId ? await readCashZoneState(page, cashZoneId) : zoneAfter;
    }
    const cashNow = Number(after?.cash ?? 0);
    const increased = cashBefore !== null && cashNow > Number(cashBefore);
    const zoneDown = !cashZoneId || Number(zoneAfter?.data?.cash ?? 0) < Number(zoneBefore?.data?.cash ?? 0);
    attemptLog.push({
      attempt, ms: Date.now() - started, cash: after?.cash ?? null, zoneCash: zoneAfter?.data?.cash ?? null,
      actionSeen: lastAction ? { kind: lastAction.kind, t: lastAction.t ?? null, dur: lastAction.dur ?? null, label: lastAction.label ?? null } : null,
      increased, zoneDown, error,
    });
    if (increased && zoneDown) break;
  }
  const cashNow = Number(after?.cash ?? 0);
  const increased = cashBefore !== null && cashNow > Number(cashBefore);
  const zoneDown = !cashZoneId || Number(zoneAfter?.data?.cash ?? 0) < Number(zoneBefore?.data?.cash ?? 0);
  const ok = increased && zoneDown;
  return {
    ok,
    reason: ok ? null : (error ?? (increased ? "cash-zone-not-decreased" : "cash-not-increased")),
    cashBefore, cashAfter: after?.cash ?? null,
    zoneBefore, zoneAfter, actionSeen, samples, attempts: attemptLog, guard,
    eco: after,
  };
}

/** 为现金区准备站位并等「拿走现金/现金区」菜单选项可用。 */
export async function prepareCashMenuStand(page, target, { testInfo = null, reason = "ROW-190-cash" } = {}) {
  if (!target || !Number.isFinite(Number(target.x)) || !Number.isFinite(Number(target.z))) {
    return { ok: false, reason: "cash-target-missing" };
  }
  const prepared = await prepareCityLootStand(page, target, {
    distance: 1.5, requireMenu: true,
    menuPredicate: (m) => Boolean(m.options?.some((o) => !o.blocked && /拿走现金|现金|取回|领取|use/i.test(`${o.id} ${o.text ?? ""}`))),
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  if (!prepared.ok) return { ok: false, reason: prepared.reason ?? "cash-stand-failed" };
  const menu = prepared.menu ? {
    title: prepared.menu.modelTitle ?? prepared.menu.title ?? null,
    options: (prepared.menu.options ?? []).map((o) => ({ id: o.id, text: o.text, blocked: o.blocked ?? null })),
  } : null;
  return { ok: true, reason: null, menu, stand: prepared.stand ?? null, reach: prepared.reach ?? null };
}

/** 在新鲜候选容器里搜刮 1 件可售物品（最多 maxProbes 个容器；不写死柜子 id/坐标）。 */
export async function lootOneSellableContainer(page, { testInfo = null, maxProbes = 5 } = {}) {
  const list = await listContainerCandidates(page).catch(() => []);
  const cooldown = await readCityCooldownState(page).catch(() => null);
  const coolKeys = new Set(cooldown?.cooldowns ?? []);
  const cameras = await page.evaluate(() => {
    const l = window.__game?.loc;
    const defs = Array.isArray(l?.def?.inter) ? l.def.inter : [];
    return defs.filter((it) => it && it.kind === "city_camera").map((it) => ({ x: Number(it.x), z: Number(it.z) }));
  }).catch(() => []);
  const nearCam = (c) => {
    let best = 9999;
    for (const cam of cameras) {
      const d = Math.hypot(Number(c.x) - cam.x, Number(c.z) - cam.z);
      if (d < best) best = d;
    }
    return best;
  };
  const fresh = [];
  for (const c of list) {
    if (!c?.id || !Number.isFinite(Number(c.x)) || !Number.isFinite(Number(c.z))) continue;
    const regKey = await registryKey(page, "container", c.id);
    if (regKey && isConsumed(regKey)) continue;
    if (coolKeys.has(c.id) || (c.target && coolKeys.has(c.target))) continue;
    fresh.push({ ...c, regKey, camDist: nearCam(c) });
  }
  fresh.sort((a, b) => b.camDist - a.camDist);
  const tried = [];
  for (const cand of fresh.slice(0, maxProbes)) {
    const prepared = await prepareCityLootStand(page, cand, {
      distance: 1.3, requireMenu: true,
      menuPredicate: (m) => Boolean(m.options?.some((o) => !o.blocked && /搜索|搜刮|打开|search/i.test(`${o.id} ${o.text}`))),
    }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
    if (!prepared.ok) { tried.push({ id: cand.id, reason: `stand:${prepared.reason ?? "fail"}` }); continue; }
    const menu = await readLootMenu(page, cand.id).catch(() => null);
    const opt = menu?.options?.find((o) => !o.blocked) ?? null;
    if (!opt) { tried.push({ id: cand.id, reason: "no-open-option" }); continue; }
    await pressInteractE(page, { reason: `ROW-190-open-${cand.id}`, testInfo }).catch(() => null);
    const boxKey = `city:${cand.id}`;
    const wk = await waitBoxKey(page, boxKey, { timeoutMs: 8_000, pollMs: 120 });
    if (!wk.ok) {
      tried.push({ id: cand.id, reason: "no-box" });
      await closeLootIfOpen(page).catch(() => undefined);
      continue;
    }
    const wz = await waitPendingZero(page, boxKey, { timeoutMs: 15_000, pollMs: 130 });
    const before = wz.state ?? (await readLootState(page, { key: boxKey }));
    if (!wz.ok || !before?.box || before.box.key !== boxKey) {
      tried.push({ id: cand.id, reason: "reveal-timeout" });
      await closeLootIfOpen(page).catch(() => undefined);
      continue;
    }
    const slots = before.box.slots ?? [];
    const cells = before.ui?.boxCells ?? [];
    const candidates = slots
      .map((s, i) => (s && s.id && isSellableItem(s.id) ? { slot: i, id: s.id, n: Number(s.n) || 0, oneCell: cells.some((c) => c.slot === i && c.spanW === 1 && c.spanH === 1) } : null))
      .filter(Boolean)
      .sort((a, b) => Number(b.oneCell) - Number(a.oneCell));
    if (!candidates.length) {
      tried.push({ id: cand.id, reason: `no-sellable-item(units=${boxUnits(before.box)})` });
      await closeLootIfOpen(page).catch(() => undefined);
      continue;
    }
    const pick = candidates[0];
    const bagBefore = Number(before.bag?.slots?.filter((s) => s?.id === pick.id).reduce((n, s) => n + (Number(s.n) || 0), 0) ?? 0);
    const boxBeforeUnits = boxUnits(before.box);
    let click = { ok: false, error: "not-clicked" };
    try {
      await act(page, async () => { click = await dblClickCell(page, pick.slot); }, {
        keepPanels: true, aliveProbe: false, allowPromptMenu: true, testInfo, reason: "ROW-190-container-take",
      });
    } catch (err) {
      click = { ok: false, error: String(err?.message ?? err).slice(0, 120) };
    }
    let settled = null;
    const tPoll = Date.now();
    while (Date.now() - tPoll < 2_800) {
      const st = await readLootState(page, { key: boxKey });
      if (st?.box?.key === boxKey) {
        const bagNow = Number(st.bag?.slots?.filter((s) => s?.id === pick.id).reduce((n, s) => n + (Number(s.n) || 0), 0) ?? 0);
        const boxNow = boxUnits(st.box);
        if (bagNow > bagBefore || boxNow < boxBeforeUnits) { settled = st; break; }
      }
      await page.waitForTimeout(130);
    }
    if (!settled) {
      tried.push({ id: cand.id, reason: `take-not-settled(click=${click?.ok ? "ok" : click?.error ?? "fail"})` });
      continue;
    }
    const after = settled;
    const meta = { id: cand.id, boxKey, itemId: pick.id, slot: pick.slot, at: new Date().toISOString() };
    if (cand.regKey) markConsumed(cand.regKey, meta);
    const bkey = await registryKey(page, "container", boxKey);
    if (bkey) markConsumed(bkey, meta);
    return {
      ok: true,
      container: { id: cand.id, label: cand.label ?? null, zone: cand.zone ?? null, x: +cand.x.toFixed(2), z: +cand.z.toFixed(2), camDist: Number.isFinite(cand.camDist) ? +cand.camDist.toFixed(1) : null },
      boxKey, pick: { ...pick, name: itemInfo(pick.id).name, value: itemInfo(pick.id).value },
      click: click?.ok === true,
      before: { boxUnits: boxBeforeUnits, bagCount: bagBefore, cash: before.bag?.cash ?? null, boxSlots: slots.map((s) => (s ? { id: s.id, n: Number(s.n) || 0 } : null)) },
      after: {
        boxUnits: boxUnits(after.box), boxSlots: (after.box?.slots ?? []).map((s) => (s ? { id: s.id, n: Number(s.n) || 0 } : null)),
        cash: after.bag?.cash ?? null,
        bagCount: Number(after.bag?.slots?.filter((s) => s?.id === pick.id).reduce((n, s) => n + (Number(s.n) || 0), 0) ?? 0),
      },
      conserved: conserve(before, after),
      tried,
    };
  }
  return { ok: false, reason: "no-sellable-container", tried, candidates: fresh.length };
}

export { boxUnits, countItems, conserve };
