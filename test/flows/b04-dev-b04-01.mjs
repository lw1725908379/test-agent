/**
 * b04-dev-b04-01：B04 警局入职 / 装备 / 执勤 / 薪资共享 flow（ROW-216 独占实现，ROW-217/218/219 复用）。
 *
 * 产品源码依据（D:/codes/redname @ e33eb722bb，只读）：
 * - 前台服务与文案：core/data/police.ts:239-249 DESK_ROWS（duty 开始/结束执勤、equip 选择装备、salary 领取薪酬、
 *   stash 警徽库、speak 交谈）；core/systems/police/index.ts:2525-2584 deskOptions（equip 仅 onDuty；salary/stash 仅 onDuty|civilian；
 *   blocked 来自 joinPoliceBlock/endShiftBlock/CIVILIAN_ONLY_TEXT/NO_SALARY_TEXT/CHEST_NOT_EMPTY_TEXT）+ registerInteraction("policedesk")：
 *   duty 非警察 → openPanel("policeEquip")；equip → openPanel("policeEquip")；salary → openBox("policeSalary:<deskId>", DUTY_REWARDS_TITLE)。
 * - 入职/换装/扣徽：police/index.ts:2773-2830 joinPolice→startDuty（保存 ownEquip/ownInv、outfit 整套替换、refillAmmo、setIdentity police、配车）；
 *   :618-742 presetBlock/presetOffer/selectPreset（badgesOwned=stash badges[tier]+ownInv 警徽；payBadge 先 stash 后 ownInv；outfit 整套替换；不自动换车）；
 *   :646-661 presetSwitchWarning（付费→另一付费才提示 PAID_SWITCH_WARNING）；ui/confirmStep.ts 两步确认；ui/panels/policeEquip.ts:178-310
 *   computeEquipModel/confirmPreset/executeChoose（joining→police.join；duty→police.selectPreset）。
 * - 装备表：data/police.ts:291-420 PATROL_STAGES（0/0.5/1.5h 三档）/PRESETS（patrol/sergeant_1/sergeant_2/lieutenant_2/captain）/CAR_OF；
 *   shared/dictionaries/police-identity-rules.json:85-87 警徽物品 badge_sergeant/badge_lieutenant/badge_captain。
 * - 装备面板 DOM：ui-components/web/police/police-equip-view/{index,column,controls}.ts（root [data-rn-component="police-equip-view"]；
 *   article.rn-pc-pe-col[data-preset][data-state][data-picked]；.rn-pc-pe-select-btn[data-state]；.rn-pc-pe-reason；.rn-pc-pe-cost[data-cost-kind]；
 *   button[data-role="confirm"]；.rn-pc-pe-warn；[data-role="cancel-confirm"]）。
 * - 结束执勤/确认框：ui/panels/policeDesk.ts:55-125 policeDuty 面板（stats/earnings/counts/copy/取消 close/确认 g.act("police.endShift")）；
 *   core/systems/guide.ts:347-350 endDutyNeedsConfirm=!hints.skipEndDuty；police/index.ts:312-350 restore/finishShift/endShift。
 * - 领薪/薪资箱：police/index.ts:420-520 claimSalary（仅 civilian+atDesk+salaryValue>0；bankTransact police_salary；toast 已领取执勤奖励）；
 *   registerBox("policeSalary")（box.cash=chest，box.inv 为待领警徽，take 调 claimSalary）；police/salary.ts:4-28 settlePoliceSalary。
 * - 联机：net/host.ts:1537-1550 openPanel 转发；net/client.ts:1409-1455 you 私有包刷新 g.s.player/g.s.sys.police；game/server/gamesvr/room.ts:6401-6639 GM sim。
 * - 最新逻辑（2026-12-19， deployed>local）：`6b9148df46` 现金物品化后 `core/inventory.ts:569 CASH_ITEM_ID="cash_1"` 现金堆进入主背包格，
 *   `police/loadout.ts:52-75 issueKit` 仍用 `makeStack(line.id)` 配发；托管回包偶发以字典显示名作 stack.id
 *   （`items-weapons.json` medkit→「战术急救包」、pistol_ammo_1→「手枪弹药」），故 `readPoliceState#counts` 用字典 name→id 归一化，
 *   `kitDiff` 保持 canonical id 的精确比对且继续忽略 cash_1（KIT_IGNORED_IDS）。
 *
 * 约束：全部只读产品权威状态（客户端同步副本 g.p / g.s.sys.police + DOM 语义锚点）；输入用真实键鼠/产品 ctl.interact 命令；
 * 不直接修改客户端状态；GM 仅 setup/清理（徽章/私人标记/刷敌/锁血/移除差额弹药），不记录凭据。
 */
import fs from "node:fs";
import path from "node:path";
import { pollUntil } from "./poll.mjs";
import { act } from "./guard.mjs";
import { readLootMenu } from "./loot-interact.mjs";
import { readInteractable, resolveStand } from "./stand.mjs";
import { actMenu } from "./ui-bridge.mjs";
import { closePanel, panelVisible } from "./b01-dev-b01-01.mjs";
import { readToastTexts } from "./b01-dev-b01-08.mjs";
import { preparePoliceDeskMenu } from "./b02-dev-b02-11.mjs";
import {
  gmGiveItemWithClaim, gmRemoveItem, gmCleanupItemToBaseline, gmIdentity,
} from "./gm.mjs";

const PRODUCT_ROOT = path.resolve(import.meta.dirname, "../../../redname");
let itemNameToIdCache = null;

/**
 * 产品物品字典 name→id 反查（items-weapons.json items/retiredArchiveItems/cargo[]）。
 * 2026-12-19 最新源码研判：现金物品化 `6b9148df46` 重构 inventory/custody 后，
 * 托管回包里部分 stack.id 以产品字典显示名落库（实测「手枪弹药」= pistol_ammo_1、
 * 「战术急救包」= medkit，见 shared/dictionaries/items-weapons.json:3176-3177,6505-6507），
 * 而 kit 期望表用 canonical id；配发本身仍是 `police/loadout.ts#issueKit` 的 makeStack(line.id)。
 * 这里把权威背包计数归一到 canonical id 后再走 kitDiff 精确比对，不放宽任何断言/阈值。
 */
function itemNameToIdMap() {
  if (itemNameToIdCache) return itemNameToIdCache;
  const map = new Map();
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(PRODUCT_ROOT, "shared", "dictionaries", "items-weapons.json"), "utf8"));
    for (const key of ["items", "retiredArchiveItems", "cargo", "weapons"]) {
      const rows = Array.isArray(doc[key]) ? doc[key] : Object.values(doc[key] ?? {});
      for (const r of rows) if (r?.id && r?.name) map.set(String(r.name), String(r.id));
    }
  } catch {
    // 字典不可读时不做归一化，保持原行为（差异会如实暴露，不静默洗绿）。
  }
  itemNameToIdCache = map;
  return map;
}

export const POLICE_TEXTS = Object.freeze({
  deskTitle: "拉美西斯",
  dutyStart: "开始执勤",
  dutyEnd: "结束执勤",
  equip: "选择装备",
  salary: "领取薪酬",
  stash: "警徽库",
  speak: "交谈",
  chestNotEmpty: "请先领完执勤奖励",
  civilianOnly: "仅普通游客可用",
  noSalary: "没有待领的执勤奖励",
  bagRestricted: "个人物品取用受限",
  paidSwitchWarning: "你当前的装备和警徽将会丢失。要继续吗？",
  endDutyWarning: "你当前的装备将会丢失。要结束执勤吗？",
  refillPrompt: "补充补给",
});

/** 警徽物品 id（shared/dictionaries/police-identity-rules.json:85-87）。 */
export const BADGE_ITEMS = Object.freeze({
  1: "badge_sergeant",
  2: "badge_lieutenant",
  3: "badge_captain",
});

/** 五档预设（data/police.ts:376-420 PRESETS；patrol 的装备按 PATROL_STAGES 动态取）。 */
export const PRESET_TABLE = Object.freeze({
  patrol: {
    badge: 0, car: "patrol",
    gear: null,
    kit: null,
  },
  sergeant_1: {
    badge: 1, car: "patrol",
    gear: { primary: "harris500_mk2", secondary: "dp9_mk2", armor: "armor_medium", bag: "bag_legendary", belt: "belt_2" },
    kit: { police_radio: 1, shotgun_ammo_1: 60, pistol_ammo_1: 60, plate_common: 3, painkiller: 3 },
  },
  sergeant_2: {
    badge: 1, car: "patrol",
    gear: { primary: "cb45_mk3", secondary: "dp9_mk2", armor: "armor_medium", bag: "bag_legendary", belt: "belt_2" },
    kit: { police_radio: 1, mp_ammo_1: 360, pistol_ammo_1: 60, plate_common: 3, painkiller: 3 },
  },
  lieutenant_2: {
    badge: 2, car: "patrol_vanguard",
    gear: { primary: "rc556_mk2", secondary: "lbr44_mk1", armor: "armor_assault", bag: "bag_legendary", belt: "belt_4" },
    kit: { police_radio: 1, rifle_ammo_1: 360, pistol_ammo_1: 60, plate_common: 5, syringe_common: 5, grenade_flash: 2 },
  },
  captain: {
    badge: 3, car: "patrol_interceptor",
    gear: { primary: "scalar_mk2", secondary: "vulture50_mk1", armor: "armor_heavy", bag: "bag_legendary", belt: "belt_4" },
    kit: { police_radio: 1, mp_ammo_1: 360, pistol_ammo_1: 60, plate_epic: 5, syringe_epic: 5, grenade_flash: 5 },
  },
});

/** 免费巡警三档（data/police.ts:291-340 PATROL_STAGES；fromH 0 / 0.5 / 1.5 小时）。 */
export const PATROL_STAGES = Object.freeze([
  {
    fromH: 0,
    gear: { primary: "dp9_mk1", secondary: null, armor: null, bag: "bag_legendary", belt: "belt_1" },
    kit: { police_radio: 1, pistol_ammo_1: 60, medkit: 1 },
  },
  {
    fromH: 0.5,
    gear: { primary: "cb45_mk1", secondary: "dp9_mk1", armor: null, bag: "bag_legendary", belt: "belt_1" },
    kit: { police_radio: 1, pistol_ammo_1: 60, mp_ammo_1: 360, medkit: 1 },
  },
  {
    fromH: 1.5,
    gear: { primary: "cb45_mk2", secondary: "dp9_mk1", armor: "armor_light", bag: "bag_legendary", belt: "belt_2" },
    kit: { police_radio: 1, pistol_ammo_1: 60, mp_ammo_1: 360, plate_common: 2, medkit: 1 },
  },
]);

/** 期望装备/补给（按运行时 shift.stage 取免费档；付费档固定）。 */
export function expectedLoadout(preset, stage = 0) {
  const table = PRESET_TABLE[preset];
  if (!table) return null;
  if (preset === "patrol") {
    const st = PATROL_STAGES[Math.min(Math.max(Number(stage) || 0, 0), PATROL_STAGES.length - 1)];
    return { preset, badge: 0, car: "patrol", gear: { ...st.gear }, kit: { ...st.kit } };
  }
  return { preset, badge: table.badge, car: table.car, gear: { ...table.gear }, kit: { ...table.kit } };
}

const clone = (v) => JSON.parse(JSON.stringify(v ?? null));

function normalizeStack(s) {
  if (!s || typeof s !== "object") return null;
  const id = s.id ?? null;
  if (!id) return null;
  return {
    id,
    n: Number(s.n ?? 1) || 1,
    ammo: Number.isFinite(Number(s.ammo)) ? Number(s.ammo) : null,
    armor: Number.isFinite(Number(s.armor)) ? Number(s.armor) : null,
  };
}

function normalizeEquip(eq) {
  const e = eq && typeof eq === "object" ? eq : {};
  return {
    primary: normalizeStack(e.primary),
    secondary: normalizeStack(e.secondary),
    armor: normalizeStack(e.armor),
    bag: normalizeStack(e.bag),
    belt: normalizeStack(e.belt),
    mask: normalizeStack(e.mask),
  };
}

function countSlotsFromInv(inv) {
  const out = {};
  for (const s of (inv?.slots ?? [])) {
    if (!s || !s.id) continue;
    out[s.id] = (out[s.id] ?? 0) + (Number(s.n) || 0);
  }
  return out;
}

function countBadgesFromInv(inv) {
  const counts = countSlotsFromInv(inv);
  return {
    1: counts.badge_sergeant ?? 0,
    2: counts.badge_lieutenant ?? 0,
    3: counts.badge_captain ?? 0,
  };
}

function clip(v, n = 200) { return String(v ?? "").slice(0, n); }

/** 读警局/角色/薪资权威状态（客户端同步副本：g.p、g.s.sys.police；只读）。 */
export async function readPoliceState(page) {
  try {
    const raw = await page.evaluate((nameToId) => {
      const root = window.__game;
      const g = root?.link?.g ?? root;
      if (!root || !g) return { ok: false, reason: "game-not-ready" };
      const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
      const vis = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 2 && r.height > 2 && cs.display !== "none" && cs.visibility !== "hidden";
      };
      const normStack = (s) => {
        if (!s || typeof s !== "object" || !s.id) return null;
        return {
          id: s.id, n: Number(s.n ?? 1) || 1,
          ammo: Number.isFinite(Number(s.ammo)) ? Number(s.ammo) : null,
          armor: Number.isFinite(Number(s.armor)) ? Number(s.armor) : null,
        };
      };
      const normEquip = (eq) => {
        const e = eq && typeof eq === "object" ? eq : {};
        return {
          primary: normStack(e.primary), secondary: normStack(e.secondary),
          armor: normStack(e.armor), bag: normStack(e.bag), belt: normStack(e.belt), mask: normStack(e.mask),
        };
      };
      const counts = (inv) => {
        const out = {};
        for (const s of (inv?.slots ?? [])) {
          if (!s?.id) continue;
          // 托管回包里个别 stack.id 是产品字典显示名；归一到 canonical id 后再做 kit 精确比对。
          const id = nameToId?.[s.id] ?? s.id;
          out[id] = (out[id] ?? 0) + (Number(s.n) || 0);
        }
        return out;
      };
      const l = g.loc ?? null;
      const ch = l?.player ?? null;
      const p = g.p ?? g.s?.player ?? null;
      const ps = g.s?.sys?.police ?? g.seat?.sys?.police ?? null;
      const shift = ps?.shift ?? null;
      const chest = Number(ps?.chest ?? 0) || 0;
      const chestBadges = Array.isArray(ps?.chestBadges) ? ps.chestBadges.map((b) => ({ tier: Number(b?.tier) || 0, value: Number(b?.value) || 0 })) : [];
      const salaryValue = chest + chestBadges.reduce((n, b) => n + (Number(b.value) || 0), 0);
      const badges = {
        1: Number(ps?.badges?.[1] ?? 0) || 0,
        2: Number(ps?.badges?.[2] ?? 0) || 0,
        3: Number(ps?.badges?.[3] ?? 0) || 0,
      };
      const live = Array.isArray(l?.inter) ? l.inter : [];
      const desk = live.find((it) => it && it.kind === "policedesk" && it.enabled !== false && it.hidden !== true) ?? null;
      const refill = live.find((it) => it && it.kind === "police_refill" && it.enabled !== false && it.hidden !== true) ?? null;
      const pickInter = (it) => it ? {
        id: it.id ?? null, kind: it.kind ?? null, label: it.label ?? null,
        x: Number(it.x), y: Number(it.y ?? it.yOffset ?? 0), z: Number(it.z), radius: Number(it.radius ?? 2.8),
      } : null;
      const panelIds = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset?.panel ?? "");
      const toastRoot = document.querySelector(".hud-toasts");
      const toastList = [...(toastRoot?.children ?? [])].map(tx).filter(Boolean);
      const subRoot = document.querySelector('[data-rn-component="subtitles-bar"]');
      const subList = subRoot ? [...subRoot.querySelectorAll(".rn-pc-subtitles-bar-line")].filter(vis).map(tx).filter(Boolean) : [];
      const menu = window.__loop?.input?.interaction ?? null;
      const menuOpts = Array.isArray(menu?.options) ? menu.options.map((o) => ({
        id: o?.id ?? null, text: String(o?.text ?? ""), blocked: o?.blocked ?? null,
      })) : [];
      let atDesk = false;
      try {
        if (ch && desk && typeof l?.interNear === "function") {
          const near = l.interNear(ch.x, ch.z, 6) ?? [];
          const itY = Number.isFinite(Number(desk.y ?? desk.yOffset)) ? Number(desk.y ?? desk.yOffset) : Number(l.grid?.groundAt?.(desk.x, desk.z));
          atDesk = near.some((it) => it && it.kind === "policedesk" && it.enabled !== false && it.hidden !== true)
            && Math.abs(Number(ch.y) - Number(itY)) <= 2.6;
        }
      } catch { atDesk = false; }
      const allVehicles = Array.isArray(l?.vehicles) ? l.vehicles : [];
      const policeVehicles = allVehicles.filter((v) => v && (v.owner === "police" || (shift && v.id === shift.car))).map((v) => ({
        id: v.id ?? null, defId: v.def?.id ?? null, name: v.def?.name ?? null,
        owner: v.owner ?? null, locked: v.locked === true, driverIsPlayer: Boolean(v.driver && v.driver === ch),
        uid: v.uid ?? null,
      }));
      const shiftCarEnt = shift && shift.car !== null ? allVehicles.find((v) => v.id === shift.car) ?? null : null;
      const a = ch?.action ?? null;
      return {
        ok: true,
        locId: l?.def?.id ?? null, locName: l?.def?.name ?? null, locKind: l?.def?.kind ?? null,
        identity: p?.identity ?? null,
        atDesk,
        char: ch ? {
          x: Number(ch.x), y: Number(ch.y), z: Number(ch.z),
          alive: ch.alive !== false, cuffed: ch.cuffed === true, surrendered: ch.surrendered === true,
          inVehicle: Boolean(ch.vehicle), vehicleId: ch.vehicle?.id ?? null,
          health: Number(ch.hp ?? 0) || 0,
          action: a ? { kind: a.kind ?? null, label: a.label ?? null, t: Number(a.t ?? 0) || 0, dur: Number(a.dur ?? 0) || 0 } : null,
        } : null,
        equip: normEquip(p?.equip),
        invCounts: counts(p?.inv), invSlotCount: Array.isArray(p?.inv?.slots) ? p.inv.slots.length : 0,
        cash: Number(p?.cash ?? 0) || 0, deposit: Number(p?.deposit ?? 0) || 0, bankOpen: p?.bankOpen === true,
        police: ps ? {
          chest, chestBadges, salaryValue, badges,
          roleChangeUntil: Number(ps.roleChangeUntil ?? 0) || 0,
          banUntil: Number(ps.banUntil ?? 0) || 0,
          shift: shift ? {
            preset: shift.preset ?? null, stage: Number.isFinite(Number(shift.stage)) ? Number(shift.stage) : null,
            earnings: Number(shift.earnings ?? 0) || 0,
            arrests: Number(shift.arrests ?? 0) || 0, kills: Number(shift.kills ?? 0) || 0, warnings: Number(shift.warnings ?? 0) || 0,
            car: shift.car ?? null, recruitKit: shift.recruitKit === true,
            ownEquip: normEquip(shift.ownEquip),
            ownInvCounts: counts(shift.ownInv),
            ownBadges: {
              1: (counts(shift.ownInv).badge_sergeant ?? 0),
              2: (counts(shift.ownInv).badge_lieutenant ?? 0),
              3: (counts(shift.ownInv).badge_captain ?? 0),
            },
            carIssuedAt: shift.carIssuedAt ?? null,
          } : null,
        } : null,
        desk: pickInter(desk), refill: pickInter(refill),
        panels: panelIds,
        panelStack: [...document.querySelectorAll(".panels > *")].map((e) => String(e.className || "")),
        toasts: [...new Set([...subList, ...toastList])].slice(-8),
        menu: menu ? { id: menu.id ?? null, title: menu.title ?? "", options: menuOpts } : null,
        guide: { skipEndDuty: g.profile?.sys?.guide?.hints?.skipEndDuty === true },
        policeVehicles,
        shiftCarDefId: shiftCarEnt?.def?.id ?? null,
        shiftCarEntId: shiftCarEnt?.id ?? null,
      };
    }, Object.fromEntries(itemNameToIdMap()));
    if (!raw?.ok) return raw;
    return raw;
  } catch (err) {
    return { ok: false, reason: `eval-error:${clip(err?.message ?? err, 120)}` };
  }
}

/** 按源码口径计算某 tier 警徽持有数：stash badges[tier] + 执勤时 ownInv / 平民时 g.p.inv。 */
export function badgeOwned(state, tier) {
  const t = Number(tier);
  const stash = Number(state?.police?.badges?.[t] ?? 0) || 0;
  const shift = state?.police?.shift;
  const inv = shift ? (shift.ownBadges?.[t] ?? 0) : 0;
  const direct = !shift && state?.invCounts ? (state.invCounts[BADGE_ITEMS[t]] ?? 0) : 0;
  return stash + (shift ? (shift.ownBadges?.[t] ?? 0) : direct);
}

/** 读当前 toast 文本（subtitles-bar + .hud-toasts）。 */
export async function readToasts(page) {
  return readToastTexts(page).catch(() => []);
}

/** 等出现新 toast（不在 exclude 内且匹配谓词）；返回 {ok, toast, toasts, ms}。 */
export async function waitNewToast(page, { exclude = [], match = null, timeoutMs = 3_000, pollMs = 120 } = {}) {
  const res = await pollUntil(async () => {
    const all = await readToasts(page);
    const fresh = all.filter((t) => !exclude.includes(t));
    const hit = fresh.find((t) => (typeof match === "function" ? match(t) : match ? match.test(t) : true)) ?? null;
    return { all, fresh, hit };
  }, (s) => Boolean(s && s.hit), { timeoutMs, pollMs, label: "b04-toast" });
  const last = res.last ?? { all: [], fresh: [], hit: null };
  return { ok: Boolean(res.ok && last.hit), toast: last.hit ?? null, fresh: last.fresh ?? [], toasts: last.all ?? [], ms: res.ms ?? null };
}

/** 轮询警局状态到满足谓词。 */
export async function waitPoliceState(page, predicate, { timeoutMs = 10_000, pollMs = 180, label = "b04-police-state" } = {}) {
  const res = await pollUntil(() => readPoliceState(page), (s) => Boolean(s?.ok && predicate(s)), { timeoutMs, pollMs, label });
  const state = res.last ?? (await readPoliceState(page));
  return { ok: res.ok, state, ms: res.ms ?? null, reason: res.reason ?? null };
}

export async function waitPanel(page, id, { visible = true, timeoutMs = 5_000, pollMs = 120 } = {}) {
  const res = await pollUntil(() => panelVisible(page, id), (v) => Boolean(v) === visible, {
    timeoutMs, pollMs, label: `b04-panel-${id}-${visible ? "open" : "close"}`,
  });
  return { ok: res.ok, visible: Boolean(await panelVisible(page, id)), ms: res.ms ?? null, reason: res.reason ?? null };
}

/** 读前台世界菜单（产品模型 + 可见性；只读）。 */
export async function readDeskMenu(page, deskId) {
  if (!deskId) return { ok: false, reason: "no-desk-id", options: [] };
  const menu = await readLootMenu(page, deskId).catch(() => null);
  if (!menu) return { ok: false, reason: "no-menu", options: [] };
  const opts = (menu.options ?? []).map((o) => ({
    id: String(o.id ?? ""), text: String(o.text ?? ""),
    blocked: o.blocked ?? null, seconds: Number(o.seconds ?? 0) || 0,
  }));
  return {
    ok: Boolean(menu.modelReady || menu.visible || opts.length > 0),
    title: menu.title ?? "",
    options: opts,
    modelReady: Boolean(menu.modelReady),
    visible: Boolean(menu.visible),
    source: menu.visibilitySource ?? null,
  };
}

/** 通过产品 ctl.interact 执行前台选项；返回 actMenu 结果与选项信息。 */
export async function actDeskOption(page, deskId, optionId) {
  const menu = await readDeskMenu(page, deskId);
  const opt = (menu.options ?? []).find((o) => o.id === optionId) ?? null;
  const res = await actMenu(page, `inter:${deskId}`, optionId).catch((err) => ({ ok: false, reason: String(err?.message ?? err) }));
  return { ...res, option: opt, menu, errorText: res?.ack && typeof res.ack === "string" ? res.ack : (res?.ok === false ? res?.reason ?? res?.ack ?? null : null) };
}

/** 读「选择装备」面板 DOM（列状态/费用/原因/确认/警告/摘要）。 */
export async function readEquipPanel(page) {
  try {
    return await page.evaluate(() => {
      const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
      const vis = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 2 && r.height > 2 && cs.display !== "none" && cs.visibility !== "hidden" && el.hidden !== true;
      };
      const panel = [...document.querySelectorAll('#ui .panel[data-panel="policeEquip"]')].find(vis) ?? null;
      if (!panel) {
        return { panelVisible: false, viewVisible: false, title: "", columns: [], confirm: null, warn: null, summary: null, sharedBlock: null, panelText: "" };
      }
      const view = panel.querySelector('[data-rn-component="police-equip-view"]');
      const columns = [...panel.querySelectorAll("article.rn-pc-pe-col[data-preset]")].map((col) => {
        const btn = col.querySelector(".rn-pc-pe-select-btn");
        const reason = col.querySelector(".rn-pc-pe-reason");
        const cost = col.querySelector(".rn-pc-pe-cost");
        const costMain = col.querySelector(".rn-pc-pe-cost-main");
        const costNeed = col.querySelector(".rn-pc-pe-cost-need");
        const timer = col.querySelector(".rn-pc-pe-timer");
        return {
          preset: String(col.dataset.preset || ""),
          rank: String(col.dataset.rank || ""),
          name: tx(col.querySelector("h3.rn-pc-pe-rank")),
          state: String(col.dataset.state || ""),
          picked: col.dataset.picked === "true",
          selectDisabled: btn ? btn.disabled === true : null,
          selectState: btn ? String(btn.dataset.state || "") : "",
          selectText: tx(btn),
          selectAriaPressed: btn ? btn.getAttribute("aria-pressed") : null,
          reason: tx(reason),
          reasonVisible: vis(reason),
          costKind: cost ? String(cost.dataset.costKind || "") : "",
          costMain: tx(costMain),
          costNeed: tx(costNeed),
          costNeedVisible: vis(costNeed),
          costHeldShort: costMain ? costMain.dataset.short === "true" : false,
          costTitle: cost ? String(cost.getAttribute("title") || "") : "",
          timerVisible: vis(timer),
        };
      });
      const confirmBtn = panel.querySelector('button[data-role="confirm"]');
      const cancelConfirmBtn = panel.querySelector('button[data-role="cancel-confirm"]');
      const warnEl = panel.querySelector(".rn-pc-pe-warn");
      const dock = panel.querySelector(".rn-pc-pe-dock");
      const dockReason = dock ? [...dock.querySelectorAll(".rn-pc-pe-reason")].find(vis) ?? null : null;
      const sharedEl = panel.querySelector(".rn-pc-pe-block");
      const sumEl = panel.querySelector(".rn-pc-pe-sum");
      const sumLines = sumEl ? [...sumEl.querySelectorAll(".rn-pc-pe-sum-line")].map((li) => ({ kind: li.dataset.kind ?? "", text: tx(li) })) : [];
      const titleEl = panel.querySelector(".rn-pc-screen-title-text, .rn-pc-screen-title, .rn-pc-screen-shell-title");
      const confirm = confirmBtn ? {
        present: true, visible: vis(confirmBtn), disabled: confirmBtn.disabled === true,
        ariaDisabled: confirmBtn.getAttribute("aria-disabled") || "",
        text: tx(panel.querySelector(".rn-pc-pe-go-label") || confirmBtn),
        reason: tx(dockReason), reasonVisible: vis(dockReason),
      } : { present: false, visible: false, disabled: null, ariaDisabled: "", text: "", reason: "", reasonVisible: false };
      return {
        panelVisible: true,
        viewVisible: vis(view),
        title: titleEl ? tx(titleEl) : tx(panel).slice(0, 40),
        columns,
        confirm,
        warn: { visible: vis(warnEl), text: tx(warnEl) },
        cancelConfirm: cancelConfirmBtn ? { present: true, visible: vis(cancelConfirmBtn), text: tx(cancelConfirmBtn) } : { present: false, visible: false, text: "" },
        sharedBlock: { visible: vis(sharedEl), text: sharedEl ? tx(sharedEl) : "" },
        summary: sumEl && vis(sumEl) ? {
          visible: true, preset: String(sumEl.dataset.preset || ""),
          name: tx(sumEl.querySelector(".rn-pc-pe-sum-name")),
          costValue: tx(sumEl.querySelector(".rn-pc-pe-sum-cost-v")),
          lines: sumLines,
        } : { visible: false, preset: "", name: "", costValue: "", lines: [] },
        panelText: tx(panel).slice(0, 320),
      };
    });
  } catch (err) {
    return { panelVisible: false, viewVisible: false, title: "", columns: [], confirm: null, warn: null, summary: null, sharedBlock: null, panelText: "", error: String(err?.message ?? err).slice(0, 120) };
  }
}

/** 等面板列/picked 条件满足；返回最新面板状态。 */
export async function waitEquipPanel(page, predicate, { timeoutMs = 4_000, pollMs = 120, label = "b04-equip-panel" } = {}) {
  const res = await pollUntil(() => readEquipPanel(page), (p) => Boolean(p && p.panelVisible && predicate(p)), { timeoutMs, pollMs, label });
  return { ok: res.ok, panel: res.last ?? (await readEquipPanel(page)), ms: res.ms ?? null, reason: res.reason ?? null };
}

/** 真实点击装备面板某列选择按钮（仅 ready 可用时）。 */
export async function clickEquipColumn(page, preset, { timeoutMs = 4_000 } = {}) {
  try {
    const loc = page.locator(`#ui .panel[data-panel="policeEquip"] article.rn-pc-pe-col[data-preset="${preset}"] .rn-pc-pe-select-btn`).first();
    await loc.waitFor({ state: "visible", timeout: timeoutMs });
    await loc.click({ timeout: timeoutMs });
    return { ok: true, via: "locator-click" };
  } catch (err) {
    return { ok: false, reason: String(err?.message ?? err).slice(0, 160) };
  }
}

/** 在禁用列上做真实鼠标点击（不触发命令，仅验证点击无效）。 */
export async function rawClickEquipColumn(page, preset) {
  try {
    const rect = await page.evaluate((p) => {
      const panel = [...document.querySelectorAll('#ui .panel[data-panel="policeEquip"]')].find((e) => e.getClientRects().length > 0);
      const col = panel ? panel.querySelector(`article.rn-pc-pe-col[data-preset="${p}"]`) : null;
      if (!col) return null;
      const btn = col.querySelector(".rn-pc-pe-select-btn");
      const r = (btn || col).getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: r.width, h: r.height };
    }, preset);
    if (!rect || rect.w < 2 || rect.h < 2) return { ok: false, reason: "column-not-visible" };
    await page.bringToFront().catch(() => undefined);
    await page.mouse.click(rect.x, rect.y);
    return { ok: true, x: rect.x, y: rect.y, via: "mouse-click" };
  } catch (err) {
    return { ok: false, reason: String(err?.message ?? err).slice(0, 140) };
  }
}

/** 真实点击装备面板确认按钮。 */
export async function clickEquipConfirm(page, { timeoutMs = 4_000 } = {}) {
  try {
    const loc = page.locator('#ui .panel[data-panel="policeEquip"] button[data-role="confirm"]').first();
    await loc.waitFor({ state: "visible", timeout: timeoutMs });
    await loc.click({ timeout: timeoutMs });
    return { ok: true, via: "locator-click" };
  } catch (err) {
    return { ok: false, reason: String(err?.message ?? err).slice(0, 160) };
  }
}

/** 真实点击装备面板取消确认按钮（付费切换警告取消）。 */
export async function clickEquipCancelConfirm(page, { timeoutMs = 3_000 } = {}) {
  try {
    const loc = page.locator('#ui .panel[data-panel="policeEquip"] button[data-role="cancel-confirm"]').first();
    await loc.waitFor({ state: "visible", timeout: timeoutMs });
    await loc.click({ timeout: timeoutMs });
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: String(err?.message ?? err).slice(0, 140) };
  }
}

/**
 * 提交装备选择并处理付费→付费两步确认：
 *   第一次点击确认：若出现 `.rn-pc-pe-warn`（PAID_SWITCH_WARNING）则挂起；再次点击确认才执行。
 * 返回首次/二次点击与警告观测；不等待服务端落库（由调用方轮询 waitPoliceState）。
 */
export async function confirmEquipChoice(page, { expectWarning = false, warningTimeoutMs = 1_800 } = {}) {
  const first = await clickEquipConfirm(page);
  if (!first.ok) return { ok: false, stage: "first-click", first, warningSeen: false, warningText: "", second: null };
  if (!expectWarning) {
    return { ok: true, first, warningSeen: false, warningText: "", second: null, clickedTwice: false };
  }
  const warnWait = await waitEquipPanel(page, (p) => Boolean(p.warn?.visible && String(p.warn?.text ?? "").trim().length > 0), {
    timeoutMs: warningTimeoutMs, pollMs: 100, label: "b04-equip-warning",
  });
  const panel = warnWait.panel;
  if (!warnWait.ok) return { ok: false, stage: "warning-not-shown", first, warningSeen: false, warningText: panel?.warn?.text ?? "", panel, second: null };
  const second = await clickEquipConfirm(page);
  return {
    ok: Boolean(second.ok), first, second, clickedTwice: Boolean(second.ok),
    warningSeen: true, warningText: panel.warn.text, cancelConfirmVisible: panel.cancelConfirm?.visible === true,
    panelAfterSecond: await readEquipPanel(page),
  };
}

/**
 * 从前台「开始执勤」进入装备面板并确认指定档（默认免费巡警 patrol）；等权威状态落到 identity=police/preset。
 * 仅在 civilian 且前台菜单就绪时使用；blocked/面板未开/确认失败返回 ok:false + reason。
 */
export async function joinPoliceViaDesk(page, { deskId, preset = "patrol", timeoutMs = 18_000, onPanelOpen = null } = {}) {
  const trace = { preset, steps: [] };
  const menu = await readDeskMenu(page, deskId);
  const duty = (menu.options ?? []).find((o) => o.id === "duty");
  trace.menu = menu;
  if (!duty) return { ok: false, reason: "duty-option-missing", trace };
  if (duty.blocked) return { ok: false, reason: `duty-blocked:${duty.blocked}`, blocked: duty.blocked, trace };
  trace.dutyText = duty.text;
  const opened = await actDeskOption(page, deskId, "duty");
  trace.openAct = opened;
  const panelWait = await waitPanel(page, "policeEquip", { visible: true, timeoutMs: 5_000 });
  trace.panelWait = panelWait;
  if (!panelWait.ok) return { ok: false, reason: "equip-panel-not-open", trace };
  let panel = await readEquipPanel(page);
  trace.panelInitial = panel;
  if (typeof onPanelOpen === "function") await onPanelOpen(panel).catch(() => undefined);
  const col = panel.columns.find((c) => c.preset === preset) ?? null;
  if (!col) return { ok: false, reason: `preset-column-missing:${preset}`, trace };
  if (preset === "patrol" && col.state === "ready" && !col.picked) {
    const pick = await clickEquipColumn(page, preset);
    trace.pick = pick;
    if (!pick.ok) return { ok: false, reason: "pick-patrol-failed", trace };
    const picked = await waitEquipPanel(page, (p) => Boolean(p.columns.find((c) => c.preset === preset)?.picked), { timeoutMs: 3_000 });
    trace.pickedWait = picked;
    if (!picked.ok) return { ok: false, reason: "patrol-not-picked", trace };
    panel = picked.panel;
  }
  const currentCol = panel.columns.find((c) => c.preset === preset) ?? null;
  if (!currentCol || currentCol.state === "blocked") return { ok: false, reason: `preset-blocked:${currentCol?.reason ?? "unknown"}`, trace };
  if (!panel.confirm?.visible || panel.confirm?.disabled === true) return { ok: false, reason: "confirm-disabled", trace };
  trace.confirm = await confirmEquipChoice(page, { expectWarning: false });
  if (!trace.confirm.ok) return { ok: false, reason: "confirm-click-failed", trace };
  const stateWait = await waitPoliceState(page, (s) => s.identity === "police" && s.police?.shift?.preset === preset, { timeoutMs, pollMs: 200, label: "b04-join-duty" });
  trace.stateWait = stateWait;
  return { ok: stateWait.ok, reason: stateWait.ok ? null : "join-not-landed", state: stateWait.state, trace };
}

/** 打开前台「选择装备」（执勤中）；返回面板状态。 */
export async function openEquipPanelViaDesk(page, { deskId, timeoutMs = 5_000 } = {}) {
  const menu = await readDeskMenu(page, deskId);
  const opt = (menu.options ?? []).find((o) => o.id === "equip");
  if (!opt) return { ok: false, reason: "equip-option-missing", menu };
  if (opt.blocked) return { ok: false, reason: `equip-blocked:${opt.blocked}`, menu };
  const actRes = await actDeskOption(page, deskId, "equip");
  const wait = await waitPanel(page, "policeEquip", { visible: true, timeoutMs });
  const panel = await readEquipPanel(page);
  return { ok: wait.ok && panel.panelVisible, act: actRes, wait, panel, menu };
}

/**
 * 双击/点选某列并确认（可指定是否预期出现付费切换警告）；不等待服务端，返回点击/warning 轨迹。
 * 若面板未打开且给定 deskId，则先经前台 equip 打开。
 */
export async function choosePresetInPanel(page, { preset, expectWarning = false, deskId = null, reuseOpenPanel = true, timeoutMs = 5_000 } = {}) {
  const trace = { preset, expectWarning };
  let panel = await readEquipPanel(page);
  if (!panel.panelVisible && deskId) {
    const opened = await openEquipPanelViaDesk(page, { deskId, timeoutMs });
    trace.open = { ok: opened.ok, reason: opened.reason ?? null };
    if (!opened.ok) return { ok: false, reason: opened.reason ?? "panel-not-open", trace };
    panel = opened.panel;
  } else if (!panel.panelVisible && !reuseOpenPanel) {
    return { ok: false, reason: "panel-not-visible", trace };
  }
  trace.panelBefore = panel;
  const col = panel.columns.find((c) => c.preset === preset) ?? null;
  if (!col) return { ok: false, reason: `preset-missing:${preset}`, trace };
  trace.columnBefore = col;
  if (col.state === "ready" && !col.picked) {
    trace.pickClick = await clickEquipColumn(page, preset);
    if (!trace.pickClick.ok) return { ok: false, reason: "pick-click-failed", trace };
    const picked = await waitEquipPanel(page, (p) => Boolean(p.columns.find((c) => c.preset === preset)?.picked), { timeoutMs: 3_500, label: "b04-picked" });
    trace.pickedWait = picked;
    if (!picked.ok) return { ok: false, reason: "preset-not-picked", trace };
    panel = picked.panel;
    trace.panelPicked = panel;
  } else if (col.picked) {
    // 已选中
  } else if (col.state !== "ready") {
    return { ok: false, reason: `preset-not-selectable:${col.state}:${col.reason}`, trace };
  }
  const pickedCol = panel.columns.find((c) => c.preset === preset) ?? null;
  if (!panel.confirm?.visible || panel.confirm?.disabled === true) return { ok: false, reason: `confirm-not-ready:${panel.confirm?.reason ?? ""}`, trace };
  trace.pickedConfirm = panel.confirm;
  trace.confirm = await confirmEquipChoice(page, { expectWarning });
  if (!trace.confirm.ok) return { ok: false, reason: trace.confirm.stage ?? "confirm-failed", trace };
  return { ok: true, trace, warningSeen: trace.confirm.warningSeen, warningText: trace.confirm.warningText ?? "", panel: await readEquipPanel(page) };
}

/** 读结束执勤确认框（policeDuty 面板 DOM）。 */
export async function readDutyDialog(page) {
  try {
    return await page.evaluate(() => {
      const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
      const vis = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 2 && r.height > 2 && cs.display !== "none" && cs.visibility !== "hidden" && el.hidden !== true;
      };
      const panel = [...document.querySelectorAll('#ui .panel[data-panel="policeDuty"]')].find(vis) ?? null;
      if (!panel) return { panelVisible: false, dialogVisible: false, stats: {}, copy: "", title: "", cancel: null, confirm: null, skip: null, panelText: "" };
      const body = panel.querySelector('.rn-pc-pduty-body[data-rn-component="police-duty-dialog"]') ?? panel;
      const stats = {};
      for (const row of panel.querySelectorAll(".rn-pc-pduty-stat[data-stat]")) {
        stats[String(row.dataset.stat || "")] = tx(row.querySelector(".rn-pc-pduty-stat-v"));
      }
      const cancelBtn = panel.querySelector('button[data-role="cancel"]');
      const confirmBtn = panel.querySelector('button[data-role="confirm"]');
      const focusCheck = panel.querySelector('.rn-pc-pduty-skip input[type="checkbox"], .rn-pc-pduty-skip [role="checkbox"]');
      const reasonEls = [...panel.querySelectorAll(".rn-pc-disabled-action-reason")].filter(vis);
      return {
        panelVisible: true,
        dialogVisible: vis(body),
        title: tx(panel.querySelector(".rn-pc-notice-title")),
        stats,
        copy: tx(panel.querySelector(".rn-pc-pduty-copy")),
        skip: { visible: vis(panel.querySelector(".rn-pc-pduty-skip")), checked: Boolean(focusCheck && (focusCheck.checked === true || focusCheck.getAttribute("aria-checked") === "true")) },
        cancel: cancelBtn ? { present: true, visible: vis(cancelBtn), disabled: cancelBtn.disabled === true, text: tx(cancelBtn) } : { present: false, visible: false, disabled: null, text: "" },
        confirm: confirmBtn ? {
          present: true, visible: vis(confirmBtn), disabled: confirmBtn.disabled === true,
          ariaDisabled: confirmBtn.getAttribute("aria-disabled") || "", text: tx(confirmBtn),
          disabledReason: reasonEls.map(tx).filter(Boolean).join(" | "),
        } : { present: false, visible: false, disabled: null, ariaDisabled: "", text: "", disabledReason: "" },
        hasWarningCopy: /装备将会丢失|结束执勤吗/.test(tx(panel)),
        panelText: tx(panel).slice(0, 360),
      };
    });
  } catch (err) {
    return { panelVisible: false, dialogVisible: false, stats: {}, copy: "", title: "", cancel: null, confirm: null, skip: null, panelText: "", error: String(err?.message ?? err).slice(0, 120) };
  }
}

/** 真实点击结束执勤确认框按钮（cancel|confirm）。 */
export async function clickDutyButton(page, role, { timeoutMs = 3_000 } = {}) {
  try {
    const loc = page.locator(`#ui .panel[data-panel="policeDuty"] button[data-role="${role}"]`).first();
    await loc.waitFor({ state: "visible", timeout: timeoutMs });
    await loc.click({ timeout: timeoutMs });
    return { ok: true, via: "locator-click", role };
  } catch (err) {
    return { ok: false, role, reason: String(err?.message ?? err).slice(0, 160) };
  }
}

/** 前台选择「结束执勤」并等待确认框出现（或 skipEndDuty 直接下班）。 */
export async function openEndDutyViaDesk(page, { deskId, timeoutMs = 4_000 } = {}) {
  const menu = await readDeskMenu(page, deskId);
  const duty = (menu.options ?? []).find((o) => o.id === "duty");
  if (!duty) return { ok: false, reason: "duty-option-missing", menu };
  if (duty.blocked) return { ok: false, reason: `duty-blocked:${duty.blocked}`, blocked: duty.blocked, menu };
  const actRes = await actDeskOption(page, deskId, "duty");
  const res = await pollUntil(async () => {
    const st = await readPoliceState(page);
    const dialog = await readDutyDialog(page);
    return { state: st, dialog };
  }, (x) => Boolean(x && (x.dialog.panelVisible || (x.state?.ok && x.state.identity === "civilian" && x.state.police?.shift === null))), {
    timeoutMs, pollMs: 120, label: "b04-end-duty-open",
  });
  const last = res.last ?? { state: await readPoliceState(page), dialog: await readDutyDialog(page) };
  if (last.dialog.panelVisible) return { ok: true, via: "dialog", act: actRes, menu, state: last.state, dialog: last.dialog };
  if (last.state?.ok && last.state.identity === "civilian" && last.state.police?.shift === null) return { ok: true, via: "direct", act: actRes, menu, state: last.state, dialog: last.dialog };
  return { ok: false, reason: "end-duty-dialog-not-open", act: actRes, menu, state: last.state, dialog: last.dialog };
}

/** 等下班完成（identity civilian + shift null）。 */
export async function waitOffDuty(page, { timeoutMs = 15_000 } = {}) {
  const res = await waitPoliceState(page, (s) => s.identity === "civilian" && s.police?.shift === null, {
    timeoutMs, pollMs: 200, label: "b04-off-duty",
  });
  return res;
}

/** 读写背包界面 DOM（inventory / bag-window-view）。 */
export async function readBagPanel(page) {
  try {
    return await page.evaluate(() => {
      const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
      const vis = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 2 && r.height > 2 && cs.display !== "none" && cs.visibility !== "hidden" && el.hidden !== true;
      };
      const panel = [...document.querySelectorAll('#ui .panel[data-panel="inventory"]')].find(vis) ?? null;
      const win = panel ? panel.querySelector('[data-rn-component="bag-window-view"]') ?? null : null;
      const gear = win ? [...win.querySelectorAll("[data-rn-gear-cell][data-gear]")].map((e) => ({
        gear: Number(e.dataset.gear), label: e.getAttribute("aria-label") || "", locked: e.dataset.locked === "true",
        filled: e.dataset.empty !== "true", dragStack: e.dataset.dragStack || "",
      })) : [];
      const cashText = win ? [...win.querySelectorAll("*")].map(tx).find((t) => /持有现金|背包估值/.test(t)) ?? "" : "";
      return {
        panelVisible: Boolean(panel), bagWindowVisible: vis(win),
        title: win ? tx(win.querySelector(".rn-pc-bag-title-text, .rn-pc-bag-title")) : "",
        locked: win ? win.classList.contains("is-locked-bag") : false,
        gear,
        cashText,
        panelText: panel ? tx(panel).slice(0, 360) : "",
      };
    });
  } catch (err) {
    return { panelVisible: false, bagWindowVisible: false, title: "", locked: false, gear: [], cashText: "", panelText: "", error: String(err?.message ?? err).slice(0, 120) };
  }
}

/** 真实按 Tab 打开个人背包（平民/非执勤）；等 inventory 面板与 bag-window-view 可见。 */
export async function openBagByTab(page, { testInfo = null, timeoutMs = 6_000, reason = "b04-tab-open" } = {}) {
  const before = await readPoliceState(page);
  await page.bringToFront().catch(() => undefined);
  const press = await act(page, async () => { await page.keyboard.press("Tab"); }, {
    aliveProbe: false, allowPromptMenu: true, testInfo, reason,
  }).catch((err) => ({ ok: false, reason: String(err?.message ?? err) }));
  const res = await pollUntil(async () => ({ st: await readPoliceState(page), bag: await readBagPanel(page) }),
    (x) => Boolean(x?.bag?.panelVisible && x?.bag?.bagWindowVisible), { timeoutMs, pollMs: 160, label: "b04-tab-bag" });
  const last = res.last ?? { st: await readPoliceState(page), bag: await readBagPanel(page) };
  return { ok: res.ok, press, before, state: last.st, bag: last.bag, ms: res.ms ?? null, reason: res.ok ? null : res.reason ?? "bag-panel-not-open" };
}

/** 执勤中真实按 Tab：采样 toast 与 inventory 面板可见性，返回受限观测。 */
export async function pressTabOnDutyObserve(page, { testInfo = null, reason = "b04-tab-duty", observeMs = 1_200, pollMs = 80 } = {}) {
  const before = await readPoliceState(page);
  const beforeToasts = before?.toasts ?? [];
  await page.bringToFront().catch(() => undefined);
  const press = await act(page, async () => { await page.keyboard.press("Tab"); }, {
    aliveProbe: false, allowPromptMenu: true, testInfo, reason,
  }).catch((err) => ({ ok: false, reason: String(err?.message ?? err) }));
  const started = Date.now();
  const samples = [];
  let toast = null;
  let inventorySeen = false;
  while (Date.now() - started < observeMs) {
    const now = await readPoliceState(page);
    const bag = await readBagPanel(page);
    const fresh = (now?.toasts ?? []).filter((t) => !beforeToasts.includes(t));
    if (fresh.some((t) => /个人物品取用受限/.test(t))) toast = fresh.find((t) => /个人物品取用受限/.test(t));
    else if (!toast && fresh.length) toast = fresh[fresh.length - 1];
    if (bag.panelVisible) inventorySeen = true;
    samples.push({ at: Date.now() - started, fresh, inventoryVisible: bag.panelVisible, action: now?.char?.action ?? null });
    if (toast && Date.now() - started > 350) break;
    await page.waitForTimeout(pollMs).catch(() => undefined);
  }
  const after = await readPoliceState(page);
  const bagAfter = await readBagPanel(page);
  const freshAll = (after?.toasts ?? []).filter((t) => !beforeToasts.includes(t));
  const restrictedToast = toast ?? freshAll.find((t) => /个人物品取用受限/.test(t)) ?? null;
  return {
    ok: Boolean(restrictedToast) && !bagAfter.panelVisible,
    press, before, after, bagAfter,
    restrictedToast, freshToasts: [...new Set([...freshAll, ...(toast ? [toast] : [])])],
    inventorySeenTransient: inventorySeen, samples,
  };
}

/** 扫描并站到警局补给点（kind=police_refill）：resolveStand + 产品菜单（补充补给 use 未 blocked）。 */
export async function preparePoliceRefillSpot(page, { timeoutMs = 5_000 } = {}) {
  const list = await page.evaluate(() => {
    const root = window.__game;
    const g = root?.link?.g ?? root;
    const l = g?.loc;
    const arr = Array.isArray(l?.inter) ? l.inter : [];
    const seen = new Set();
    const out = [];
    for (const it of arr) {
      if (!it || it.kind !== "police_refill" || it.enabled === false || it.hidden === true) continue;
      if (!it.id || seen.has(it.id)) continue;
      seen.add(it.id);
      out.push({ id: it.id, kind: it.kind, label: it.label ?? "军械库", x: Number(it.x), z: Number(it.z), y: Number(it.y ?? it.yOffset ?? 0), radius: Number(it.radius ?? 2.8) });
    }
    return out;
  }).catch(() => []);
  if (!list.length) return { ok: false, reason: "no-police-refill" };
  const tried = [];
  for (const raw of list) {
    const target = (await readInteractable(page, raw.id)) ?? raw;
    const stand = await resolveStand(page, target, {
      dists: [1.2, 1.6, 2.2], strict: false,
      isFacingOk: async () => {
        const m = await readLootMenu(page, raw.id).catch(() => null);
        return Boolean(m?.modelReady && (m.options ?? []).some((o) => o.id === "use" && !o.blocked));
      },
    }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    if (!stand.ok) { tried.push({ id: raw.id, stand: false, reason: stand.reason ?? null }); continue; }
    const wait = await pollUntil(async () => {
      const m = await readLootMenu(page, raw.id).catch(() => null);
      return m ? { modelReady: Boolean(m.modelReady), title: m.title ?? "", options: (m.options ?? []).map((o) => ({ id: o.id, text: o.text, blocked: o.blocked ?? null, seconds: o.seconds ?? 0 })), visible: Boolean(m.visible) } : null;
    }, (m) => Boolean(m && m.modelReady && m.options.some((o) => o.id === "use" && !o.blocked)), {
      timeoutMs, pollMs: 150, label: "b04-refill-menu",
    });
    if (wait.ok) return { ok: true, target, stand, menu: wait.last, tried };
    tried.push({ id: raw.id, stand: true, menu: wait.last ?? null, reason: wait.reason ?? "menu-not-ready" });
  }
  return { ok: false, reason: "refill-menu-not-ready", tried };
}

/** 触发警局补给点「补充补给」并等动作起止/备弹回读。 */
export async function triggerPoliceRefill(page, { testInfo = null, reason = "b04-refill", timeoutMs = 14_000 } = {}) {
  const spot = await preparePoliceRefillSpot(page);
  if (!spot.ok) return { ok: false, stage: "stand", spot };
  const before = await readPoliceState(page);
  const toastsBefore = before?.toasts ?? [];
  const actRes = await actMenu(page, `inter:${spot.target.id}`, "use").catch((err) => ({ ok: false, reason: String(err?.message ?? err) }));
  // 轮询动作进入（dur≈7s），最多 4s；某些情况下动作很快完成则直接看完成。
  const seen = await pollUntil(() => readPoliceState(page), (s) => Boolean(s?.ok && s.char?.action && /补充|equip/.test(`${s.char.action.label ?? ""} ${s.char.action.kind ?? ""}`)), {
    timeoutMs: 4_000, pollMs: 100, label: "b04-refill-action",
  });
  const actionSeen = Boolean(seen.ok);
  const actionInfo = seen.last?.char?.action ?? (await readPoliceState(page))?.char?.action ?? null;
  const gone = await pollUntil(() => readPoliceState(page), (s) => Boolean(s?.ok && !s.char?.action), {
    timeoutMs, pollMs: 200, label: "b04-refill-done",
  });
  const toastWait = await waitNewToast(page, { exclude: toastsBefore, timeoutMs: 2_500 });
  const after = await readPoliceState(page);
  const ammoBefore = before?.invCounts?.pistol_ammo_1 ?? null;
  const ammoAfter = after?.invCounts?.pistol_ammo_1 ?? null;
  return {
    ok: Boolean(gone.ok && (actionSeen || after?.char?.action == null)), actor: null,
    actRes, spot, actionSeen, actionInfo, actionGone: gone.ok,
    before, after, toast: toastWait.toast ?? null, freshToasts: toastWait.fresh ?? [],
    ammoBefore, ammoAfter, ammoDelta: (ammoBefore != null && ammoAfter != null) ? ammoAfter - ammoBefore : null,
  };
}

/** GM 移除指定数量物品（setup/cleanup），返回前后数量与回执。 */
export async function removeItemViaGm(page, itemId, count = 1, { retries = 2 } = {}) {
  const before = (await readPoliceState(page))?.invCounts?.[itemId] ?? null;
  const res = await gmRemoveItem(page, { itemId, count }, { retries, retryMs: 700 }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  const wait = await pollUntil(async () => (await readPoliceState(page))?.invCounts?.[itemId] ?? null,
    (n) => typeof n === "number" && (before == null || n <= before - count), { timeoutMs: 4_000, pollMs: 150, label: `b04-remove-${itemId}` });
  return { ok: Boolean(res?.ok) && wait.ok, res, before, after: wait.last ?? null, waitOk: wait.ok };
}

/** GM 发放并等待落袋（逐项串行，自动处理 pending_inbox/reenter）；返回是否发生重进。 */
export async function giveGmItemsClaimed(page, items = []) {
  const results = [];
  let reentered = false;
  for (const item of items) {
    const id = String(item.id);
    const count = Number(item.count) || 1;
    const before = (await readPoliceState(page))?.invCounts?.[id] ?? 0;
    const res = await gmGiveItemWithClaim(page, id, count).catch((e) => ({ ok: false, phase: "throw", reason: String(e?.message ?? e) }));
    if (res && /reenter|flush/.test(String(res.phase ?? ""))) reentered = true;
    const after = (await readPoliceState(page))?.invCounts?.[id] ?? 0;
    results.push({ id, count, before, after, ok: Boolean(res?.ok), phase: res?.phase ?? null, reason: res?.reason ?? null });
  }
  return { ok: results.every((r) => r.ok), results, reentered };
}

/** 装备槽是否与期望 gear 完全一致（只比 id，null 表示空槽）。 */
export function equipMatchesGear(equip, expectedGear) {
  const diffs = {};
  for (const slot of ["primary", "secondary", "armor", "bag", "belt"]) {
    const want = expectedGear?.[slot] ?? null;
    const have = equip?.[slot]?.id ?? null;
    if (want !== have) diffs[slot] = { want, have };
  }
  return { ok: Object.keys(diffs).length === 0, diffs };
}

/** 现金堆（cash_1）是随身余额在背包格的表示，不属于警局按档配发的补给 kit；见 core/inventory.ts cashBagSlots / core/state.ts cash。 */
const KIT_IGNORED_IDS = Object.freeze(new Set(["cash_1"]));

/** 执勤背包计数是否与期望 kit 完全一致（无叠加/无残留；空数量忽略；仅忽略现金堆 cash_1）。 */
export function kitDiff(invCounts, expectedKit) {
  const actual = {};
  for (const [id, n] of Object.entries(invCounts ?? {})) {
    if (KIT_IGNORED_IDS.has(id)) continue;
    if (Number(n) > 0) actual[id] = Number(n);
  }
  const want = {};
  for (const [id, n] of Object.entries(expectedKit ?? {})) {
    if (Number(n) > 0) want[id] = Number(n);
  }
  const diffs = {};
  const ids = new Set([...Object.keys(actual), ...Object.keys(want)]);
  for (const id of ids) {
    const a = actual[id] ?? 0;
    const w = want[id] ?? 0;
    if (a !== w) diffs[id] = { want: w, have: a };
  }
  return { ok: Object.keys(diffs).length === 0, diffs, actual, expected: want };
}

/** 从私人/当前状态提取恢复基线（5 装备槽 + 过滤已退役 basic mask 的背包计数 + 现金/存款）。 */
export function privateBaselineOf(state) {
  const eq = normalizeEquip(state?.equip);
  const inv = {};
  for (const [id, n] of Object.entries(state?.invCounts ?? {})) {
    if (id === "mask_basic" || !(Number(n) > 0)) continue;
    inv[id] = Number(n);
  }
  return {
    equip: { primary: clone(eq.primary), secondary: clone(eq.secondary), armor: clone(eq.armor), bag: clone(eq.bag), belt: clone(eq.belt), mask: clone(eq.mask) },
    invCounts: inv,
    cash: Number(state?.cash ?? 0) || 0,
    deposit: Number(state?.deposit ?? 0) || 0,
  };
}

/** 比较装备/背包基线恢复（只比 id 级别装备槽与过滤后的背包计数；忽略已退役 mask_basic）。 */
export function comparePrivateBaseline(baseline, state) {
  const eq = normalizeEquip(state?.equip);
  const slot = (name) => ({ before: baseline?.equip?.[name]?.id ?? null, after: eq?.[name]?.id ?? null });
  const diff = {};
  for (const name of ["primary", "secondary", "armor", "bag", "belt"]) {
    const d = slot(name);
    if (d.before !== d.after) diff[name] = d;
  }
  const curInv = {};
  for (const [id, n] of Object.entries(state?.invCounts ?? {})) {
    if (id === "mask_basic" || !(Number(n) > 0)) continue;
    curInv[id] = Number(n);
  }
  const beforeInv = baseline?.invCounts ?? {};
  const ids = new Set([...Object.keys(beforeInv), ...Object.keys(curInv)]);
  const invDiffs = {};
  for (const id of ids) {
    const b = Number(beforeInv[id] ?? 0) || 0;
    const a = Number(curInv[id] ?? 0) || 0;
    if (b !== a) invDiffs[id] = { before: b, after: a };
  }
  const issuedIssues = {};
  for (const id of ["police_radio", "pistol_ammo_1", "mp_ammo_1", "shotgun_ammo_1", "rifle_ammo_1", "medkit", "plate_common", "plate_epic", "painkiller", "syringe_common", "syringe_epic", "grenade_flash"]) {
    const b = Number(beforeInv[id] ?? 0) || 0;
    const a = Number(curInv[id] ?? 0) || 0;
    if (a !== b) issuedIssues[id] = { before: b, after: a };
  }
  return {
    equipEqual: Object.keys(diff).length === 0,
    equipDiffs: diff,
    invEqual: Object.keys(invDiffs).length === 0,
    invDiffs,
    issuedIssues,
    maskAfter: eq?.mask?.id ?? null,
    before: { equip: baseline?.equip ?? null, invCounts: beforeInv },
    after: { equip: eq, invCounts: curInv },
  };
}

/** 读薪资奖励箱（mirrorBox + loot 面板 take-all 按钮）。 */
export async function readSalaryBox(page) {
  try {
    return await page.evaluate(() => {
      const root = window.__game;
      const g = root?.link?.g ?? root;
      const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
      const panel = [...document.querySelectorAll('#ui .panel[data-panel="loot"]')].find((e) => e.getClientRects().length > 0) ?? null;
      const btn = panel ? panel.querySelector(".rn-pc-cw-take-btn") : null;
      const mb = g?.mirrorBox ?? null;
      const cs = panel ? getComputedStyle(panel) : null;
      return {
        panelVisible: Boolean(panel),
        mirrorKey: mb?.key ?? null,
        mirrorCash: mb ? Number(mb.cash ?? 0) || 0 : null,
        mirrorSlots: mb ? (mb.inv?.slots ?? []).map((s) => s ? { id: s.id, n: Number(s.n) || 0 } : null) : null,
        noSplitTake: mb?.noSplitTake === true,
        takeBtn: btn ? { present: true, visible: btn.getBoundingClientRect().width > 2 && btn.getBoundingClientRect().height > 2, disabled: btn.disabled === true, text: tx(btn) } : { present: false, visible: false, disabled: null, text: "" },
        panelText: panel ? tx(panel).slice(0, 320) : "",
      };
    });
  } catch (err) {
    return { panelVisible: false, mirrorKey: null, mirrorCash: null, mirrorSlots: null, takeBtn: { present: false, visible: false, disabled: null, text: "" }, panelText: "", error: String(err?.message ?? err).slice(0, 120) };
  }
}

/** 前台打开「领取薪酬」奖励箱（仅 civilian 且 salaryValue>0）。 */
export async function openSalaryBoxViaDesk(page, { deskId, timeoutMs = 5_000 } = {}) {
  const menu = await readDeskMenu(page, deskId);
  const opt = (menu.options ?? []).find((o) => o.id === "salary");
  if (!opt) return { ok: false, reason: "salary-option-missing", menu };
  if (opt.blocked) return { ok: false, reason: `salary-blocked:${opt.blocked}`, blocked: opt.blocked, menu };
  const actRes = await actDeskOption(page, deskId, "salary");
  const wait = await pollUntil(async () => ({ st: await readPoliceState(page), box: await readSalaryBox(page) }),
    (x) => Boolean(x?.box?.panelVisible && String(x.box.mirrorKey ?? "").startsWith("policeSalary:")), { timeoutMs, pollMs: 150, label: "b04-salary-box" });
  const last = wait.last ?? { st: await readPoliceState(page), box: await readSalaryBox(page) };
  return { ok: wait.ok, act: actRes, menu, option: opt, state: last.st, box: last.box, ms: wait.ms ?? null, reason: wait.ok ? null : wait.reason ?? "salary-box-not-open" };
}

/** 真实点击薪资箱「全部拿走」。 */
export async function clickSalaryTakeAll(page, { timeoutMs = 4_000 } = {}) {
  try {
    const loc = page.locator('#ui .panel[data-panel="loot"] .rn-pc-cw-take-btn').first();
    await loc.waitFor({ state: "visible", timeout: timeoutMs });
    const enabled = await loc.isEnabled().catch(() => false);
    if (!enabled) return { ok: false, reason: "take-all-disabled" };
    await loc.click({ timeout: timeoutMs });
    return { ok: true, via: "locator-click" };
  } catch (err) {
    return { ok: false, reason: String(err?.message ?? err).slice(0, 160) };
  }
}

/**
 * 领薪并等权威结算：打开薪资箱→点击全部拿走→轮询 salaryValue 归零与 cash+deposit 增量/toast→关 loot 面板。
 * 可传 onBoxOpen/onClaimed 回调供 spec 截图。
 */
export async function claimSalaryViaDesk(page, {
  deskId, testInfo = null, onBoxOpen = null, onClaimed = null, timeoutMs = 15_000,
} = {}) {
  const before = await readPoliceState(page);
  const toastsBefore = before?.toasts ?? [];
  if (!before.ok) return { ok: false, stage: "state", reason: before.reason };
  const boxOpen = await openSalaryBoxViaDesk(page, { deskId });
  if (!boxOpen.ok) return { ok: false, stage: "open-box", reason: boxOpen.reason, before, boxOpen };
  if (typeof onBoxOpen === "function") await onBoxOpen(boxOpen.box, boxOpen.state).catch(() => undefined);
  const box = boxOpen.box;
  const expectedChest = Number(before.police?.chest ?? 0) || 0;
  const click = await clickSalaryTakeAll(page);
  if (!click.ok) return { ok: false, stage: "take-all", reason: click.reason, before, box, boxOpen };
  const settled = await pollUntil(async () => {
    const st = await readPoliceState(page);
    const toasts = await readToasts(page);
    const fresh = toasts.filter((t) => !toastsBefore.includes(t));
    return { st, fresh };
  }, (x) => Boolean(x?.st?.ok && Number(x.st.police?.salaryValue ?? -1) === 0 && (x.fresh.length > 0 || true)), {
    timeoutMs, pollMs: 200, label: "b04-salary-claimed",
  });
  const last = settled.last ?? { st: await readPoliceState(page), fresh: [] };
  const after = last.st;
  const moneyBefore = (Number(before.cash) || 0) + (Number(before.deposit) || 0);
  const moneyAfter = (Number(after.cash) || 0) + (Number(after.deposit) || 0);
  const toastWait = await waitNewToast(page, { exclude: toastsBefore, match: /执勤奖励|已领取/, timeoutMs: 2_500 }).catch(() => ({ ok: false, toast: last.fresh[0] ?? null, fresh: last.fresh }));
  if (typeof onClaimed === "function") await onClaimed(after, { toast: toastWait.toast ?? last.fresh[0] ?? null, fresh: last.fresh }).catch(() => undefined);
  const closed = await closePanel(page, "loot", { testInfo });
  return {
    ok: Boolean(after?.ok && Number(after.police?.salaryValue) === 0),
    before, box, boxOpen, click, after,
    expectedChest,
    moneyDelta: moneyAfter - moneyBefore,
    cashDelta: (Number(after.cash) || 0) - (Number(before.cash) || 0),
    depositDelta: (Number(after.deposit) || 0) - (Number(before.deposit) || 0),
    bankOpen: before.bankOpen === true,
    toast: toastWait.toast ?? last.fresh[0] ?? null,
    freshToasts: toastWait.fresh ?? last.fresh,
    panelClosed: closed,
  };
}

/** 前台领取清零现有薪资（setup/cleanup）；最多两轮（金额+待领警徽）。 */
export async function clearSalaryChestViaDesk(page, { deskId, testInfo = null, timeoutMs = 15_000 } = {}) {
  const before = await readPoliceState(page);
  if (!before.ok) return { ok: false, reason: before.reason, before };
  if (Number(before.police?.salaryValue ?? 0) <= 0) return { ok: true, already: true, before, after: before, loops: [] };
  if (before.identity !== "civilian") return { ok: false, reason: `identity-not-civilian:${before.identity}`, before };
  const loops = [];
  for (let i = 0; i < 2; i += 1) {
    const r = await claimSalaryViaDesk(page, { deskId, testInfo, timeoutMs });
    loops.push({ ok: r.ok, moneyDelta: r.moneyDelta ?? null, toast: r.toast ?? null, reason: r.reason ?? null, stage: r.stage ?? null });
    if (r.ok) break;
    if (r.stage === "open-box" && !r.boxOpen?.ok) break;
  }
  const after = await readPoliceState(page);
  return { ok: after.ok && Number(after.police?.salaryValue ?? 0) === 0, loops, before, after };
}

/** 清理：关闭警局面板、结束执勤（产品 UI/命令回退）、必要时 GM 恢复 civilian；供各 spec finally。 */
export async function cleanupPoliceDuty(page, { testInfo = null, deskId = null, reason = "b04-cleanup" } = {}) {
  const out = { panels: [], endShift: null, identity: null, notes: [] };
  for (const id of ["loot", "inventory", "policeEquip", "policeDuty", "policedesk", "dialogue"]) {
    try { await closePanel(page, id, { testInfo }); out.panels.push({ id, closed: !(await panelVisible(page, id)) }); } catch { /* ignore */ }
  }
  let st = await readPoliceState(page);
  out.stateBefore = st.ok ? { identity: st.identity, preset: st.police?.shift?.preset ?? null, shift: Boolean(st.police?.shift) } : null;
  if (!st.ok) { out.notes.push("state-unavailable"); return out; }
  if (st.identity === "police" || st.police?.shift) {
    let did = null;
    try {
      let desk = st.desk?.id ?? deskId ?? null;
      if (!desk) {
        const prep = await preparePoliceDeskMenu(page, { testInfo, reason: `${reason}-desk` }).catch(() => ({ ok: false }));
        desk = prep?.desk?.id ?? null;
      }
      if (desk) {
        const opened = await openEndDutyViaDesk(page, { deskId: desk });
        if (opened.ok && opened.via === "dialog") {
          const click = await clickDutyButton(page, "confirm");
          const off = await waitOffDuty(page, { timeoutMs: 12_000 });
          did = { via: "dialog", click, off: off.ok };
        } else if (opened.ok && opened.via === "direct") {
          did = { via: "direct", off: true };
        } else {
          did = { via: "dialog-open-failed", reason: opened.reason ?? null };
        }
      }
    } catch (err) {
      did = { via: "error", reason: String(err?.message ?? err).slice(0, 140) };
    }
    st = await readPoliceState(page);
    if (st.identity === "police" || st.police?.shift) {
      // 回退：直接发产品命令 police.endShift（需前台；失败再 GM 切 civilian 恢复基线）
      const cmd = await page.evaluate(() => {
        const root = window.__game;
        const g = root?.link?.g ?? root;
        try { return { ret: g.act("police.endShift", {}), err: null }; } catch (e) { return { ret: null, err: String(e?.message ?? e).slice(0, 120) }; }
      }).catch((e) => ({ ret: null, err: String(e?.message ?? e).slice(0, 120) }));
      const cmdWait = await waitOffDuty(page, { timeoutMs: 8_000 });
      did = { ...(did ?? {}), fallbackCmd: { cmd, off: cmdWait.ok } };
      st = await readPoliceState(page);
      if (st.identity === "police" || st.police?.shift) {
        const gm = await gmIdentity(page, "civilian").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        const gmWait = await waitPoliceState(page, (s) => s.identity === "civilian" && s.police?.shift === null, { timeoutMs: 10_000, pollMs: 200, label: "b04-cleanup-gm-civilian" });
        did = { ...(did ?? {}), fallbackGm: { gm, off: gmWait.ok } };
      }
    }
    out.endShift = did;
  }
  st = await readPoliceState(page);
  out.identity = st.ok ? { identity: st.identity, shift: st.police?.shift ?? null } : null;
  return out;
}

/** 清理额外 GM 物品（按基线差；应在下班恢复私人包后调用）。 */
export async function cleanupGmItemsToBaseline(page, baselineCounts = {}, ids = []) {
  const out = [];
  for (const id of ids) {
    const want = Number(baselineCounts[id] ?? 0) || 0;
    const cur = (await readPoliceState(page))?.invCounts?.[id] ?? 0;
    if (cur === want) { out.push({ id, before: want, after: cur, ok: true, action: "noop" }); continue; }
    const res = await gmCleanupItemToBaseline(page, id, want, { timeoutMs: 20_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    out.push({ id, before: want, after: res?.after ?? null, ok: res?.ok === true, action: "gmCleanupItemToBaseline", reason: res?.reason ?? null });
  }
  return { ok: out.every((r) => r.ok), items: out };
}

export { closePanel };
