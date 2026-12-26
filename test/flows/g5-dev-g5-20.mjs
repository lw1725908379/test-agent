/**
 * g5-dev-g5-20：ROW-330（A分次领取合计正确 / 满包时领取货款并核对资产 / B不能领取A的货款）专属 flow。
 *
 * 复用 b02-dev-b02-10（readEconomySnapshot/readCashZoneState/pickFenceTargets/readFencePanelState/openFencePanel/
 * clickFencePrimary/itemInfo/isSellableItem）、container.mjs（listContainerCandidates/readCityCooldownState/
 * waitBoxKey/waitPendingZero/dblClickCell/boxUnits）、loot-state.mjs（readLootState）、loot-interact.mjs
 * （prepareCityLootStand/pressInteractE/readLootMenu）、multi-option.mjs（closeLootIfOpen）、resource-budget.mjs
 * （registryKey/isConsumed/markConsumed）、gm.mjs（gmGiveItemWithClaim/gmCleanupItemToBaseline/gmReadInvCount）、
 * guard.mjs（act）、poll.mjs。
 *
 * 产品源码（D:/codes/redname @ e33eb722bb，只读）：
 * - 货款/现金区：`core/systems/city/cashSettlement.ts:29-58`（CASH.step=15_000、reach=3、seconds=0.75、
 *   protectSec=60、copRate.fence=0.15/smuggler=0.10；直读 service-blueprints.json#svc_cash_zone.service.stepAmount/
 *   protectSec）；`city/index.ts:1701-1729 completeFenceDeal`（成交→putCash 写入关联现金区 lot owner/team/protectLeftSec=60/
 *   total/remaining/paid，toast「成交 $X，货款已放至买家旁待领」）；`cashSettlement.ts:212-236 putCash`；
 *   `:147-179 projectCashZoneData`（data.cash=Σremaining、owners、byOwner、protected）；`:250-292 block`（「现金区已空」/
 *   「货款保护中（剩余 N 秒）」/「背包放不下了」（cashRoom<=0，菜单 displayBlocked「背包已满，请先腾出空格或存入载具后备箱」
 *   showWhenBlocked））；`:293-318 begin`；`:320-356 settle`（amount=min(stepCap,remaining,room)，addCash，toast「取回货款 $X」；
 *   同卖家且正对桌自动续批 start()）；`:415-449 start`（city_cash 交互 hold:true、canMove:false、breakOnInput:true，
 *   动作「取款中...」kind=collect 0.75s）；`:185-210 protectionBlock`（owner/同队允许；他人需 protectLeft<=0，否则
 *   「货款保护中（剩余 N 秒）」；remote 用 data.protected）。
 * - 背包/满包：`core/inventory.ts:534-545`（pocketCount=belt.slots）、`:557-572`（mainSlotCount=slots.len-pocketCount、
 *   managedCashRoom=空普通格*25_000 + 非满 cash_1 堆补足到 25_000 的余额）、`:640-662`（旧虚拟现金格口径）；
 *   部署版 v10053 现金实体化，cashSettlement.ts#block 用的是 managedCashRoom（`bushStealth-Bfqvyazj.js#bn/En`，
 *   deployed>local）；`core/data/itemCells.ts:9-20,76-100`（items-weapons.json cells/retired）。
 *
 * 约束：0545「B不能领取A的货款」需第二真人账号（同联机城内非 A 队友）→ 行级 state skip；0543/0544 单账号执行（容器搜刮
 * 可售物品→空现金区 fence 成交生成 lot→真实长按 E 分次领取/cashRoom=0 满包拦截→GM filler 填满/回收，cleanup 按基线回收）；
 * 不写死坐标，GM 仅 setup/cleanup，不打印凭据。
 */
import fs from "node:fs";
import path from "node:path";
import { pollUntil } from "./poll.mjs";
import { act } from "./guard.mjs";
import {
  readEconomySnapshot, readCashZoneState, pickFenceTargets, readFencePanelState, openFencePanel,
  clickFencePrimary, itemInfo, isSellableItem,
} from "./b02-dev-b02-10.mjs";
import { listContainerCandidates, readCityCooldownState, waitBoxKey, waitPendingZero, dblClickCell, boxUnits } from "./container.mjs";
import { readLootState } from "./loot-state.mjs";
import { prepareCityLootStand, pressInteractE, readLootMenu } from "./loot-interact.mjs";
import { closeLootIfOpen } from "./multi-option.mjs";
import { registryKey, isConsumed, markConsumed } from "./resource-budget.mjs";
import { gmGiveItemWithClaim, gmCleanupItemToBaseline, gmReadInvCount } from "./gm.mjs";

const ROOT = path.resolve(import.meta.dirname, "../..");
const PRODUCT = path.resolve(ROOT, "..", "redname");
const CASH_STACK = 25_000;

let CATALOG_CACHE = null;
/** 读取 items-weapons.json（items + retiredArchiveItems）→ { cells: Map(id→[w,h]), beltSlots: Map(id→slots) }。 */
function catalog() {
  if (CATALOG_CACHE) return CATALOG_CACHE;
  const cells = new Map();
  const beltSlots = new Map();
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(PRODUCT, "shared", "dictionaries", "items-weapons.json"), "utf8"));
    const list = [
      ...(Array.isArray(doc) ? doc : (Array.isArray(doc?.items) ? doc.items : Object.values(doc?.items ?? {}))),
      ...(Array.isArray(doc?.retiredArchiveItems) ? doc.retiredArchiveItems : []),
    ];
    for (const it of list) {
      if (!it?.id) continue;
      const c = Array.isArray(it.cells) && it.cells.length === 2 ? [Number(it.cells[0]) || 1, Number(it.cells[1]) || 1] : [1, 1];
      cells.set(String(it.id), c);
      if (it.belt && Number.isFinite(Number(it.belt.slots))) beltSlots.set(String(it.id), Number(it.belt.slots));
    }
  } catch { /* fallback 1x1 */ }
  CATALOG_CACHE = { cells, beltSlots };
  return CATALOG_CACHE;
}

/** 只读：客户端背包原始数据（slots/columns/gridEnd/equip.belt/cash/identity/action）。 */
export async function readBagRaw(page) {
  return page.evaluate(() => {
    const root = window.__game;
    const g = root?.link?.g ?? root;
    const p = g?.p ?? root?.p ?? null;
    const pl = g?.loc?.player ?? root?.loc?.player ?? null;
    if (!p) return { ok: false, slots: [], cash: null };
    const slots = (p.inv?.slots ?? []).map((s) => (s && s.id ? { id: String(s.id), n: Number(s.n) || 0 } : null));
    return {
      ok: true,
      cash: Number.isFinite(Number(p.cash)) ? Number(p.cash) : null,
      columns: Number.isFinite(Number(p.inv?.columns)) ? Number(p.inv.columns) : null,
      gridEnd: Number.isFinite(Number(p.inv?.gridEnd)) ? Number(p.inv.gridEnd) : null,
      slots,
      beltId: p.equip?.belt?.id ?? null,
      bagId: p.equip?.bag?.id ?? null,
      identity: p.identity ?? null,
      masked: Boolean(pl?.masked),
      action: pl?.action ? { kind: pl.action.kind ?? null, label: pl.action.label ?? null } : null,
    };
  }).catch((e) => ({ ok: false, slots: [], cash: null, error: String(e?.message ?? e).slice(0, 120) }));
}

/** 统计背包各 id 数量（Map→Object）。 */
export function countBag(raw) {
  const out = {};
  for (const s of raw?.slots ?? []) if (s?.id) out[s.id] = (out[s.id] ?? 0) + (Number(s.n) || 0);
  return out;
}

/**
 * 复刻产品背包占格/现金容量口径（inventory.ts:557-572 managedCashRoom + itemCells.ts:76-100）：
 * 输出 mainSlotCount / pocketCount / freeItemCells / usedItemCells / cash / cashBagTotal / cashCapacity / cashRoom / pocketItems。
 * 部署版现金实体化为 inv.slots 中的 cash_1 堆；产品 city_cash 的 cashRoom 是空普通格 25_000 + 非满现金堆余额，
 * 不再是本地旧源码「空普通格预留现金格」口径（deployed>local）。
 */
export function computeBagOccupancy(raw) {
  const { cells, beltSlots } = catalog();
  const slots = Array.isArray(raw?.slots) ? raw.slots : [];
  const pocketCount = raw?.beltId && beltSlots.has(raw.beltId) ? beltSlots.get(raw.beltId) : 0;
  const mainSlotCount = Math.max(0, slots.length - pocketCount);
  const cash = Number.isFinite(Number(raw?.cash)) ? Number(raw.cash) : 0;
  const columns = Number.isFinite(Number(raw?.columns)) && Number(raw.columns) > 0 ? Number(raw.columns) : 0;
  const end = Number.isFinite(Number(raw?.gridEnd)) && Number(raw.gridEnd) > 0 ? Number(raw.gridEnd) : slots.length;
  const occupied = new Array(slots.length).fill(-1);
  if (columns > 0) {
    for (let anchor = 0; anchor < Math.min(end, slots.length); anchor += 1) {
      const s = slots[anchor];
      if (!s?.id) continue;
      const [w, h] = cells.get(s.id) ?? [1, 1];
      for (let dy = 0; dy < h; dy += 1) for (let dx = 0; dx < w; dx += 1) {
        const i = anchor + dy * columns + dx;
        if (i < end && i < occupied.length) occupied[i] = anchor;
      }
    }
  }
  const cellCovered = (i) => columns > 0 && occupied[i] !== undefined && occupied[i] !== -1 && occupied[i] !== i;
  let freeItemCells = 0;
  for (let i = 0; i < mainSlotCount; i += 1) {
    const empty = columns > 0 ? occupied[i] === -1 : !slots[i];
    if (empty) freeItemCells += 1;
  }
  const pocketItems = pocketCount > 0 ? slots.slice(mainSlotCount).filter(Boolean).length : 0;
  // managedCashRoom（inventory.ts:562-572；部署 bundle bushStealth-Bfqvyazj.js#bn）：空普通格每格 CASH_STACK，
  // 非满 cash_1 堆按 CASH_STACK - n 补足；满包但有未满现金堆时仍可收现金，这正是 cashSettlement#block 的判据。
  let cashBagTotal = 0;
  let cashStackRoom = 0;
  let cashStackSlots = 0;
  for (let i = 0; i < mainSlotCount; i += 1) {
    const stack = slots[i];
    if (!stack || stack.id !== "cash_1") continue;
    const amount = Number(stack.n) || 0;
    cashBagTotal += amount;
    cashStackSlots += 1;
    if (!stack.heist) cashStackRoom += Math.max(0, CASH_STACK - amount);
  }
  const cashCapacity = freeItemCells * CASH_STACK + cashStackRoom;
  const cashRoom = cashCapacity;
  return {
    ok: Boolean(raw?.ok), mainSlotCount, pocketCount, pocketItems, columns, end,
    freeItemCells, usedItemCells: mainSlotCount - freeItemCells, freeSlotsForFiller: freeItemCells,
    cash, cashBagTotal, cashCapacity, cashRoom, cashReservedSlots: cashStackSlots,
  };
}

/** 最近的可交互现金区（按 id 匹配，联动 pickFenceTargets 的 live/def 实例）。 */
export async function findCashTarget(page, cashZoneId) {
  const targets = await pickFenceTargets(page).catch(() => ({ fences: [], cash: [] }));
  const hit = (targets.cash ?? []).find((c) => c.id === cashZoneId) ?? null;
  if (!hit) return null;
  return { id: hit.id, label: hit.label ?? null, x: Number(hit.x), z: Number(hit.z), radius: Number(hit.radius) || 2.8, cash: Number(hit.cash ?? 0), byOwner: hit.byOwner ?? [] };
}

/** 找空现金区（cash===0）对应销赃人；优先 preferredCashZoneId。 */
export async function findEmptyFence(page, { preferredCashZoneId = null } = {}) {
  const targets = await pickFenceTargets(page).catch(() => ({ fences: [], cash: [] }));
  const zones = new Map((targets.cash ?? []).map((c) => [c.id, c]));
  const list = (targets.fences ?? []).filter((f) => {
    const z = zones.get(f.cashZoneId);
    return z && Number(z.cash ?? 0) === 0;
  });
  if (!list.length) return null;
  if (preferredCashZoneId) {
    const pref = list.find((f) => f.cashZoneId === preferredCashZoneId);
    if (pref) return pref;
  }
  return list[0];
}

/**
 * 搜刮新鲜容器取可售 1×1 物品（真实 E 揭示→逐格双击 transfer；不依赖 GM 物品；登记 consumed）。
 * 返回 { ok, items:[{id,n,name,value,containerId,boxKey}], newSlots:[{slot,id}], baselineCounts, afterCounts, tried, containers }。
 */
export async function lootSellableBatch(page, { testInfo = null, want = 2, maxContainers = 2 } = {}) {
  const raw0 = await readBagRaw(page);
  const baselineCounts = countBag(raw0);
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
  const items = [];
  const tried = [];
  const containers = [];
  for (const cand of fresh.slice(0, maxContainers)) {
    if (items.length >= want) break;
    const prepared = await prepareCityLootStand(page, cand, {
      distance: 1.3, requireMenu: true,
      menuPredicate: (m) => Boolean(m.options?.some((o) => !o.blocked && /搜索|搜刮|打开|search/i.test(`${o.id} ${o.text}`))),
    }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
    if (!prepared.ok) { tried.push({ id: cand.id, reason: `stand:${prepared.reason ?? "fail"}` }); continue; }
    const menu = await readLootMenu(page, cand.id).catch(() => null);
    const opt = menu?.options?.find((o) => !o.blocked) ?? null;
    if (!opt) { tried.push({ id: cand.id, reason: "no-open-option" }); continue; }
    await pressInteractE(page, { reason: `g5-20-open-${cand.id}`, testInfo }).catch(() => null);
    const boxKey = `city:${cand.id}`;
    const wk = await waitBoxKey(page, boxKey, { timeoutMs: 8_000, pollMs: 120 });
    if (!wk.ok) {
      tried.push({ id: cand.id, reason: "no-box" });
      await closeLootIfOpen(page).catch(() => undefined);
      continue;
    }
    const wz = await waitPendingZero(page, boxKey, { timeoutMs: 15_000, pollMs: 130 });
    let st = wz.state ?? (await readLootState(page, { key: boxKey }));
    if (!wz.ok || !st?.box || st.box.key !== boxKey) {
      tried.push({ id: cand.id, reason: "reveal-timeout" });
      await closeLootIfOpen(page).catch(() => undefined);
      continue;
    }
    const takenHere = [];
    for (let k = 0; k < want - items.length; k += 1) {
      st = await readLootState(page, { key: boxKey });
      if (!st?.box || st.box.key !== boxKey) break;
      const slots = st.box.slots ?? [];
      const boxCells = st.ui?.boxCells ?? [];
      const cands = slots
        .map((s, i) => (s && s.id && isSellableItem(s.id) ? { slot: i, id: s.id, n: Number(s.n) || 0, oneCell: boxCells.some((c) => c.slot === i && c.spanW === 1 && c.spanH === 1) } : null))
        .filter(Boolean)
        .filter((c) => !takenHere.some((t) => t.slot === c.slot))
        .sort((a, b) => Number(b.oneCell) - Number(a.oneCell));
      if (!cands.length) break;
      const pick = cands[0];
      const bagBefore = Number(st.bag?.slots?.filter((s) => s?.id === pick.id).reduce((n, s) => n + (Number(s.n) || 0), 0) ?? 0);
      const boxBeforeUnits = boxUnits(st.box);
      try {
        await act(page, async () => { await dblClickCell(page, pick.slot); }, {
          keepPanels: true, aliveProbe: false, allowPromptMenu: true, testInfo, reason: "g5-20-container-take",
        });
      } catch { /* settle poll decides */ }
      let settled = null;
      const tPoll = Date.now();
      while (Date.now() - tPoll < 2_800) {
        const now = await readLootState(page, { key: boxKey });
        if (now?.box?.key === boxKey) {
          const bagNow = Number(now.bag?.slots?.filter((s) => s?.id === pick.id).reduce((n, s) => n + (Number(s.n) || 0), 0) ?? 0);
          const boxNow = boxUnits(now.box);
          if (bagNow > bagBefore || boxNow < boxBeforeUnits) { settled = now; break; }
        }
        await page.waitForTimeout(130);
      }
      if (!settled) { tried.push({ id: cand.id, reason: `take-not-settled(slot=${pick.slot} id=${pick.id})` }); continue; }
      const info = itemInfo(pick.id);
      const entry = { id: pick.id, n: pick.n || 1, name: info.name, value: info.value, containerId: cand.id, boxKey, slot: pick.slot };
      takenHere.push(entry);
      items.push(entry);
    }
    if (takenHere.length) {
      const meta = { container: cand.id, boxKey, items: takenHere.map((t) => t.id), at: new Date().toISOString() };
      if (cand.regKey) markConsumed(cand.regKey, meta);
      const bkey = await registryKey(page, "container", boxKey);
      if (bkey) markConsumed(bkey, meta);
      containers.push({ id: cand.id, boxKey, taken: takenHere });
    } else {
      tried.push({ id: cand.id, reason: "no-sellable-item-taken" });
    }
    await closeLootIfOpen(page).catch(() => undefined);
  }
  const rawAfter = await readBagRaw(page);
  const afterCounts = countBag(rawAfter);
  // 新占用的背包格（供销赃面板精确双击本次战利品，不卖账号既有物品）
  const newSlots = [];
  const itemIds = new Set(items.map((it) => it.id));
  const beforeSlots = raw0?.slots ?? [];
  const afterSlots = rawAfter?.slots ?? [];
  for (let i = 0; i < afterSlots.length; i += 1) {
    const a = afterSlots[i];
    if (!a?.id || !itemIds.has(a.id)) continue;
    const b = beforeSlots[i];
    const beforeN = b?.id === a.id ? Number(b.n) || 0 : 0;
    const afterN = Number(a.n) || 0;
    if (afterN > beforeN) newSlots.push({ slot: i, id: a.id, beforeN, afterN });
  }
  return {
    ok: items.length > 0, items, newSlots, baselineCounts, afterCounts,
    rawBefore: { cash: raw0?.cash ?? null, slots: raw0?.slots ?? [] },
    rawAfter: { cash: rawAfter?.cash ?? null, slots: rawAfter?.slots ?? [] },
    tried, containers, candidates: fresh.length,
  };
}

/**
 * 在空现金区销赃人处仅卖本次战利品：openFencePanel → 仅双击本次战利品对应背包格（不点全选）→ clickFencePrimary →
 * 轮询现金区 cash 增加生成待领货款 lot。返回 { ok, fence, cashZoneId, lotAmount, zoneBefore/After, payout, summaryRows, ... }。
 */
export async function dealLootedAtEmptyFence(page, { loot, testInfo = null, preferredCashZoneId = null, maxFences = 2 } = {}) {
  const items = loot?.items ?? [];
  const newSlots = loot?.newSlots ?? [];
  if (!items.length) return { ok: false, reason: "no-loot-items", tried: [] };
  const targets = await pickFenceTargets(page).catch(() => ({ fences: [], cash: [] }));
  const zones = new Map((targets.cash ?? []).map((c) => [c.id, c]));
  let fences = (targets.fences ?? []).filter((f) => {
    const z = zones.get(f.cashZoneId);
    return z && Number(z.cash ?? 0) === 0;
  });
  if (preferredCashZoneId) fences = [...fences].sort((a, b) => Number(b.cashZoneId === preferredCashZoneId) - Number(a.cashZoneId === preferredCashZoneId));
  const itemIds = new Set(items.map((it) => it.id));
  const tried = [];
  for (const fence of fences.slice(0, maxFences)) {
    const zoneBefore = await readCashZoneState(page, fence.cashZoneId);
    const ecoBefore = await readEconomySnapshot(page);
    const open = await openFencePanel(page, fence, { testInfo, reason: "g5-20-fence-open" });
    if (!open.ok) { tried.push({ fence: fence.id, stage: "open", reason: open.reason }); continue; }
    let panel = await readFencePanelState(page);
    if (!panel?.open) { tried.push({ fence: fence.id, stage: "panel", reason: "panel-not-open" }); continue; }
    const bagCells = panel.bagCells ?? [];
    let slotList = newSlots
      .filter((n) => itemIds.has(n.id))
      .map((n) => n.slot)
      .filter((slot) => bagCells.some((c) => c && c.slot === slot && !c.empty && c.stack?.id && itemIds.has(c.stack.id)));
    if (!slotList.length) {
      // 兜底：按背包内战利品 id 的增量数量从高槽位选格（仍仅限本次战利品 id）
      const deltas = {};
      for (const it of items) deltas[it.id] = (deltas[it.id] ?? 0) + (Number(it.n) || 0);
      for (const id of Object.keys(deltas)) {
        const cells = bagCells.filter((c) => c && !c.empty && c.stack?.id === id).sort((a, b) => Number(b.slot) - Number(a.slot));
        slotList.push(...cells.slice(0, deltas[id]).map((c) => Number(c.slot)));
      }
    }
    slotList = [...new Set(slotList)];
    const staged = [];
    for (const slot of slotList) {
      const cellBefore = (panel.bagCells ?? []).find((c) => c && c.slot === slot) ?? null;
      try {
        await act(page, async () => {
          await page.locator(`.rn-pc-bag-cell[data-slot="${slot}"]`).first().dblclick({ timeout: 3_000 });
        }, { keepPanels: true, aliveProbe: false, allowPromptMenu: true, testInfo, reason: "g5-20-fence-stage" });
      } catch (e) {
        staged.push({ slot, id: cellBefore?.stack?.id ?? null, error: String(e?.message ?? e).slice(0, 100) });
        continue;
      }
      await page.waitForTimeout(300);
      panel = await readFencePanelState(page);
      staged.push({ slot, id: cellBefore?.stack?.id ?? null, stagedCount: panel?.staged?.length ?? 0, primaryDisabled: panel?.primary?.disabled === true });
      if (!panel?.open) break;
    }
    if (!panel?.open || !panel?.primary?.exists || panel.primary.disabled || !((panel?.staged?.length ?? 0) > 0)) {
      tried.push({ fence: fence.id, stage: "stage", reason: "not-staged-or-primary-disabled", staged, stagedSlots: panel?.staged?.map((s) => s.slot) ?? [], primary: panel?.primary ?? null });
      await act(page, async () => { await page.keyboard.press("Escape").catch(() => undefined); }, { testInfo, reason: "g5-20-fence-esc", allowPromptMenu: true, aliveProbe: false, keepPanels: false }).catch(() => undefined);
      await page.waitForTimeout(250);
      continue;
    }
    const payout = panel.payout;
    const summaryRows = panel.summary;
    const stagedCount = panel.staged?.length ?? 0;
    const click = await clickFencePrimary(page, { testInfo });
    if (!click.ok) { tried.push({ fence: fence.id, stage: "deal", reason: click.reason }); continue; }
    const cashBefore = Number(zoneBefore?.data?.cash ?? 0);
    const hit = await pollUntil(
      async () => ({ zone: await readCashZoneState(page, fence.cashZoneId), eco: await readEconomySnapshot(page) }),
      (s) => Number(s?.zone?.data?.cash ?? 0) > cashBefore,
      { timeoutMs: 8_000, pollMs: 160, label: "g5-20-lot-settle", log: false },
    );
    const zoneAfter = hit.value?.zone ?? (await readCashZoneState(page, fence.cashZoneId));
    const ecoAfter = hit.value?.eco ?? (await readEconomySnapshot(page));
    if (!hit.ok || Number(zoneAfter?.data?.cash ?? 0) <= cashBefore) {
      tried.push({ fence: fence.id, stage: "settle", reason: "lot-not-created", zoneBefore, zoneAfter });
      continue;
    }
    return {
      ok: true,
      fence: { id: fence.id, cashZoneId: fence.cashZoneId, label: fence.label ?? null, x: Number(fence.x), z: Number(fence.z) },
      cashZoneId: fence.cashZoneId,
      lotAmount: Number(zoneAfter?.data?.cash ?? 0),
      zoneBefore, zoneAfter, ecoBefore, ecoAfter,
      payout, summaryRows, staged, slotList, stagedCount,
      items: items.map((it) => ({ id: it.id, n: it.n, name: it.name, value: it.value })),
      tried,
    };
  }
  return { ok: false, reason: fences.length ? "deal-failed" : "no-empty-cash-fence", tried, emptyFences: fences.length };
}

/**
 * 为现金区准备站位并读菜单（允许 option blocked：满包时 option 仍存在但 blocked，给出提示文案）。
 * 返回 { ok, menu:{title, options:[{id,text,blocked}], blockedTexts}, stand }。
 */
export async function standCashMenu(page, target, { testInfo = null, reason = "g5-20-cash-stand" } = {}) {
  if (!target || !Number.isFinite(Number(target.x)) || !Number.isFinite(Number(target.z))) return { ok: false, reason: "cash-target-missing" };
  const prepared = await prepareCityLootStand(page, target, {
    distance: 1.5,
    requireMenu: true,
    menuPredicate: (m) => Boolean(m.options?.some((o) => /拿走现金|现金|取回|领取|use/i.test(`${o.id} ${o.text ?? ""}`))),
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  if (!prepared.ok) return { ok: false, reason: prepared.reason ?? "cash-stand-failed", stand: prepared.stand ?? null };
  const menuState = await readLootMenu(page, target.id).catch(() => null);
  const rawOptions = menuState?.options ?? [];
  const options = rawOptions.map((o) => ({
    id: o?.id ?? null,
    text: String(o?.text ?? ""),
    blocked: o?.blocked == null ? null : (typeof o.blocked === "object" ? (o.blocked.text ?? o.blocked.reason ?? JSON.stringify(o.blocked)) : String(o.blocked)),
  }));
  const blockedTexts = options.filter((o) => o.blocked != null).map((o) => String(o.blocked));
  const selectable = options.some((o) => o.blocked == null);
  return {
    ok: true, reason: null,
    menu: { title: menuState?.title ?? menuState?.modelTitle ?? null, options, blockedTexts, selectable, modelReady: menuState?.modelReady === true },
    lastToast: menuState?.lastToast ?? "",
    stand: { x: Number(prepared.stand?.x ?? NaN), z: Number(prepared.stand?.z ?? NaN) },
  };
}

/**
 * 真实长按 E 领取 1 批货款：首次现金增加/现金区减少即松 E（防同卖家正对桌自动续批串多步），等动作结束。
 * 返回 { ok, cashBefore/After, zoneCashBefore/After, deltaCash, deltaZone, actionSeen, releasedAt, samples, guard, error }。
 */
export async function claimCashOnce(page, { cashZoneId, testInfo = null, maxHoldMs = 3_500, reason = "g5-20-claim" } = {}) {
  const eco0 = await readEconomySnapshot(page);
  const zone0 = await readCashZoneState(page, cashZoneId);
  const cash0 = Number(eco0?.cash ?? 0);
  const zoneCash0 = Number(zone0?.data?.cash ?? 0);
  const samples = [];
  let actionSeen = null;
  let releasedAt = null;
  let guard = null;
  let error = null;
  try {
    const res = await act(page, async () => {
      await page.bringToFront().catch(() => undefined);
      await page.keyboard.down("e").catch(() => undefined);
      try {
        const t0 = Date.now();
        while (Date.now() - t0 < maxHoldMs) {
          const eco = await readEconomySnapshot(page);
          const zone = await readCashZoneState(page, cashZoneId);
          if (eco?.action) actionSeen = { kind: eco.action.kind ?? null, label: eco.action.label ?? null, dur: eco.action.dur ?? null, hold: eco.action.hold === true };
          if (samples.length < 12) samples.push({ ms: Date.now() - t0, cash: eco?.cash ?? null, zoneCash: zone?.data?.cash ?? null, action: eco?.action?.kind ?? null });
          if (Number(eco?.cash ?? 0) > cash0 || Number(zone?.data?.cash ?? 0) < zoneCash0) {
            releasedAt = Date.now() - t0;
            break;
          }
          await page.waitForTimeout(80);
        }
      } finally {
        await page.keyboard.up("e").catch(() => undefined);
      }
      const tEnd = Date.now();
      let eco = await readEconomySnapshot(page);
      while (Date.now() - tEnd < 2_200) {
        eco = await readEconomySnapshot(page);
        if (!eco?.action) break;
        await page.waitForTimeout(100);
      }
      await page.waitForTimeout(180);
    }, { testInfo, reason, allowPromptMenu: true, aliveProbe: false, keepPanels: true });
    guard = res?.guard ?? null;
  } catch (err) {
    error = String(err?.message ?? err).slice(0, 160);
  }
  const eco1 = await readEconomySnapshot(page);
  const zone1 = await readCashZoneState(page, cashZoneId);
  const cash1 = Number(eco1?.cash ?? 0);
  const zoneCash1 = Number(zone1?.data?.cash ?? 0);
  const deltaCash = cash1 - cash0;
  const deltaZone = zoneCash1 - zoneCash0;
  return {
    ok: !error && deltaCash > 0 && deltaZone < 0 && deltaCash === -deltaZone,
    error, cashBefore: cash0, cashAfter: cash1, zoneCashBefore: zoneCash0, zoneCashAfter: zoneCash1,
    deltaCash, deltaZone, actionSeen, releasedAt, samples, guard, zoneBefore: zone0, zoneAfter: zone1,
  };
}

/** 循环 claimCashOnce 直至现金区 cash 归零或达 maxSteps；返回逐步记录与合计。 */
export async function claimUntilZero(page, { cashZoneId, maxSteps = 8, testInfo = null, hooks = {} } = {}) {
  const ecoStart = await readEconomySnapshot(page);
  const zoneStart = await readCashZoneState(page, cashZoneId);
  const steps = [];
  const probeSteps = steps;
  for (let i = 1; i <= maxSteps; i += 1) {
    const zoneNow = await readCashZoneState(page, cashZoneId);
    if (Number(zoneNow?.data?.cash ?? 0) <= 0) break;
    const st = await claimCashOnce(page, { cashZoneId, testInfo, reason: `g5-20-claim-${i}` });
    probeSteps.push({ i, ...st });
    if (typeof hooks.onStep === "function") await Promise.resolve(hooks.onStep({ i, step: st, steps })).catch(() => undefined);
    if (!st.ok) break;
  }
  const ecoEnd = await readEconomySnapshot(page);
  const zoneEnd = await readCashZoneState(page, cashZoneId);
  const cashStart = Number(ecoStart?.cash ?? 0);
  const cashEnd = Number(ecoEnd?.cash ?? 0);
  const zoneStartCash = Number(zoneStart?.data?.cash ?? 0);
  const zoneEndCash = Number(zoneEnd?.data?.cash ?? 0);
  const totalClaimed = steps.reduce((n, s) => n + (Number(s.deltaCash) || 0), 0);
  return {
    ok: zoneEndCash === 0 && cashEnd - cashStart > 0 && totalClaimed === cashEnd - cashStart && steps.every((s) => s.ok === true),
    steps, cashStart, cashEnd, cashDelta: cashEnd - cashStart, zoneStartCash, zoneEndCash, totalClaimed,
    reason: zoneEndCash === 0 ? null : "zone-not-empty",
  };
}

/**
 * GM 填满主背包空普通格（filler 用 1×1 非口袋可堆叠物品如 watch；按 freeItemCells 数量 give，
 * 若 goods 落入口袋/未填满则再补；可能 pending_inbox 离场重进 → reentered=true）。
 * 返回 { ok, fillerBefore(清理基线), fillerGiven, occBefore, occAfter, phases, reentered }。
 */
export async function fillBagWithFiller(page, { fillerId = "watch", testInfo = null, maxRounds = 3 } = {}) {
  const raw0 = await readBagRaw(page);
  const occ0 = computeBagOccupancy(raw0);
  const fillerBefore = await gmReadInvCount(page, fillerId);
  if (occ0.freeItemCells <= 0) {
    return { ok: true, alreadyFull: true, fillerBefore, fillerGiven: 0, occBefore: occ0, occAfter: occ0, phases: [], reentered: false };
  }
  let occ = occ0;
  let given = 0;
  const phases = [];
  let reentered = false;
  for (let round = 1; round <= maxRounds; round += 1) {
    const need = occ.freeItemCells;
    if (need <= 0) break;
    const give = await gmGiveItemWithClaim(page, fillerId, need, { timeoutMs: 100_000 });
    phases.push({ round, need, ok: give?.ok === true, phase: give?.phase ?? null, reason: give?.reason ?? null });
    if (give?.phase === "claimed-after-reenter") reentered = true;
    given += need;
    const raw = await readBagRaw(page);
    occ = computeBagOccupancy(raw);
    if (!give?.ok) break;
  }
  return {
    ok: occ.freeItemCells <= 0, alreadyFull: false, fillerBefore, fillerGiven: given,
    occBefore: occ0, occAfter: occ, phases, phase: phases.map((p) => p.phase).join("+"), reentered,
  };
}

/** 按基线回收 GM filler（gmCleanupItemToBaseline）。 */
export async function clearFiller(page, { fillerId = "watch", baseline = 0, timeoutMs = 12_000 } = {}) {
  const clean = await gmCleanupItemToBaseline(page, fillerId, baseline, { timeoutMs }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  const after = await gmReadInvCount(page, fillerId);
  return { ...clean, fillerId, baseline, after };
}

/** ROW-330 三行源码事实（供 limitations/legacyCsvDiff/assert oracleSources）。 */
export function cashSettlementSourceFacts() {
  return {
    constants: "core/systems/city/cashSettlement.ts:31-42,44-58（CASH.step=15_000、reach=3、seconds=0.75、protectSec=60、copRate.fence=0.15/smuggler=0.10；service-blueprints.json#svc_cash_zone.service.stepAmount=15000/protectSec=60）",
    lotCreate: "core/systems/city/index.ts:1701-1729 completeFenceDeal（卖出背包物品→putCash 写入关联现金区 lot owner/team/source/protectLeftSec=60/total/remaining/paid，toast「成交 $X，货款已放至买家旁待领」）；cashSettlement.ts:212-236 putCash；:147-179 projectCashZoneData（data.cash=Σremaining、owners、byOwner、protected）",
    claim: "cashSettlement.ts:250-292 block（「现金区已空」/「货款保护中（剩余 N 秒）」/「背包放不下了」（cashRoom<=0；菜单 displayBlocked「背包已满，请先腾出空格或存入载具后备箱」showWhenBlocked））；:293-318 begin；:320-356 settle（amount=min(stepCap,remaining,room)、addCash、toast「取回货款 $X」、同卖家正对桌自动续批 start()）；:415-449 start（city_cash hold:true、canMove:false、breakOnInput:true，动作「取款中...」kind collect 0.75s）",
    protect: "cashSettlement.ts:129-145,185-210 protectionBlock（canTakeLot：owner/同队允许；他人需 protectLeft<=0 否则「货款保护中（剩余 N 秒）」；remote 用 data.protected）；:497-521 tickLocation 扣减/中断",
    bagCapacity: "core/inventory.ts:557-572 managedCashRoom（空普通格*25_000 + 非满 cash_1 堆补足到 25_000）；部署 v10053 现金实体化，freeItemCells=0 且无未满 cash_1 堆时 cashRoom=0（deployed>local）",
    legacyCsvDiff: "旧 CSV 0543「A 有 300 待领货款分 3 次领取 100/次」为旧数值口径：当前源码 CASH.step=15_000（service-blueprints svc_cash_zone stepAmount=15000），领取步数=ceil(lot/15000)、每步≤15000、合计==货款；按实际货款与步数记录，不伪造 300/100×3",
    dualPrecondition: "0545「B不能领取A的货款」需第二真人账号（同联机城内非 A 队友，走到 A 的现金区交互 → 60s 保护期内提示「货款保护中（剩余 N 秒）」/无法拿走）；单账号 otherPlayers=0 不可构造 → 行级 state skip",
  };
}

export default {
  readBagRaw, countBag, computeBagOccupancy, findCashTarget, findEmptyFence,
  lootSellableBatch, dealLootedAtEmptyFence, standCashMenu, claimCashOnce, claimUntilZero,
  fillBagWithFiller, clearFiller, cashSettlementSourceFacts,
};
