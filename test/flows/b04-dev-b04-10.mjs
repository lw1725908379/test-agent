/**
 * b04-dev-b04-10（ROW-225~227）共享 flow：三身份对象权限（容器 / 寄存柜 / 保险箱 / 劫案电脑 / 货物 / 安防面板）只读观测 + 真实交互。
 *
 * 产品依据（D:/codes/redname @ e33eb722bb，只读；redname-server @ ad3966a 只读）：
 * - 权限判定：core/systems/city/index.ts:708-732 theftBlocked（police→NOTICE.notForPolice「海湾巡警无法使用」；非 criminal→
 *   NOTICE.becomeCriminal「你必须先戴面具成为红名劫匪」）/ lootBlocked（civilian→becomeCriminal；police→city_scatter
 *   bagRestricted 其余 notForPolice；criminal 通过 + busy/散件已取/空）；studioLootRules.ts:882-891 roleBlockFor；
 *   :1736 city_container+police 且 bp 不允许 police → studioStandardMenu 返回 null（普通货柜对巡警交互入口隐藏）。
 *   core/world/location.ts:3506-3509 menusFor 对 blocked 且未声明 showWhenBlocked 的 city_container 抑制世界菜单/DOM prompt
 *   （菜单模型 loc.menuOf 仍返回 blocked）；core/net/host.ts:3958 将 ctl.interact 拒绝文案以 toast（ev toast warn）下发，
 *   command ack 仅本地预测（core/commands.ts:80-90）。
 * - 世界交互分发：core/world/location.ts:3544-3599 interact/interactAs（menu=interactionMenu；null → 「不可用」；option.blocked
 *   → 返回 blocked 文案；begin 字符串 → 返回错误；dur>0 → startAction；dur=0 → done 立即）。
 * - 命令通道：core/systems/controls.ts:184-197 ctl.interact({menu:"inter:<id>",option})；core/game.ts:473-483 g.act(name,args,ack)
 *   （单机同步返回 CommandResult + 回调 ack；联机 link.submit 异步 ack）。
 * - 容器打开态：core/systems/boxes.ts:120-200 openBox/openPanel("loot")/boxView（key / inv.slots / pending / hidden）；
 *   g.mirrorBox（联机容器副本，客户端读 g.mirrorBox.inv.slots）；DOM [data-rn-component="container-window-view"]。
 * - 提示文案：core/data/notices.ts:8（becomeCriminal）、:50（notForPolice）、:52（bagRestricted）、:57（unavailable）等。
 * - 世界菜单归属：core/systems/menu.ts:88-110,168-172 worldMenu 取 loc.menusFor 首选并补附近遗落物选项，id=`inter:<id>`；
 *   render/input.ts:1094-1153 真实 E 按该世界菜单（含选中 option）发 ctl.interact，而非目标专属 loc.menuOf；
 *   studioLootRules.ts:1814-1820 grid_search 首次开启 option「搜索」（isReopen=opened||unlocked||looted 时变「打开」，
 *   :1886 重开 dur=0 无读条）。故容器前置须校验世界菜单归属与首次开启态，避免附近交互点吞掉 E。
 *
 * 本模块只做只读观测 + 真实输入（E / 面板点击）+ 产品命令回执读取；GM 仅在 spec 负责身份切换/清敌，TP 仅走
 * prepareCityLootStand/standAtTarget（computeStand+tpToPoint 强校验，不写死坐标）。
 */
import { computeStand } from "../../packages/precise-interact/index.mjs";
import { tpToPoint } from "./start.mjs";
import { faceWithPrompt, readInReach } from "./stand.mjs";
import { readMenuModel, readMenuPrompt, readWorldMenuState, closeLootIfOpen } from "./multi-option.mjs";
import { act } from "./guard.mjs";
import { readLootMenu, waitForActionEnd, listCityLootTargets, prepareCityLootStand } from "./loot-interact.mjs";
import { pressE, readCityCooldownState } from "./container.mjs";
import {
  listSimpleShopContainers, readContainerMenuState, readContainerGameState, containerIsOpen,
  waitContainerOpened, closeContainerPanel, loadLootBlueprints, SHOP_ZONE_TYPES,
} from "./b00-dev-b00-06.mjs";
import { restoreIdentity } from "./mask.mjs";
import { registryKey, isConsumed, markConsumed } from "./resource-budget.mjs";
import { gmClearBots } from "./gm.mjs";
import { setIdentityAndWait } from "./b04-dev-b04-06.mjs";

export const NOTICE = Object.freeze({
  becomeCriminal: "你必须先戴面具成为红名劫匪",
  notForPolice: "海湾巡警无法使用",
  bagRestricted: "个人物品取用受限",
  unavailable: "不可用",
  empty: "空的",
  lockpickRequired: "需要开锁器",
  drillRequired: "需要钻机",
  usbRequired: "USB 破解器",
  alarmDisabled: "警报已关闭",
});

/**
 * 一次 evaluate 读对象权限相关权威状态（只读）：
 * 身份/面具/被铐/现金存款/背包计数/装备/动作/手持货物；目标 inter（kind/label/zone/data 摘要）；
 * 产品菜单模型 loc.menuOf（null=入口隐藏或不可交互）；mirrorBox（容器内容，读 inv.slots）；容器窗口可见/面板。
 */
export async function readPermState(page, targetId = null) {
  const id = targetId ?? null;
  const [base, prompt, world, menuState] = await Promise.all([
    page.evaluate((targetId) => {
      const root = window.__game;
      const g = root?.link?.g ?? root;
      const l = g?.loc ?? null;
      const p = g?.p ?? null;
      const ch = l?.player ?? null;
      if (!root || !g || !l || !ch) return { ok: false, reason: "game-not-ready" };
      const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
      const txt = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
      const vis = (el) => {
        if (!el) return false;
        const cs = getComputedStyle(el);
        if (cs.display === "none" || cs.visibility === "hidden") return false;
        const r = el.getBoundingClientRect();
        return r.width > 2 && r.height > 2;
      };
      const live = targetId ? (l.getInter?.(targetId) ?? (Array.isArray(l.inter) ? l.inter.find((o) => o.id === targetId) : null)) : null;
      const defIt = targetId && Array.isArray(l.def?.inter) ? l.def.inter.find((o) => o.id === targetId) : null;
      const src = live ?? defIt ?? null;
      const counts = {};
      for (const s of p.inv?.slots ?? []) if (s && s.id) counts[s.id] = (counts[s.id] ?? 0) + num(s.n);
      let menu = null;
      let menuErr = null;
      let menuAt = null;
      if (live && typeof l.menuOf === "function") {
        const mapMenu = (m) => (m
          ? {
            id: m.id ?? null, title: m.title ?? "",
            options: (m.options ?? []).map((o) => ({
              id: o.id ?? null, text: String(o.text ?? ""),
              blocked: o.blocked == null ? null : String(o.blocked),
              missingTool: o.missingTool === true, seconds: num(o.seconds),
            })),
          }
          : null);
        try { menu = mapMenu(l.menuOf(l.player, live)); } catch (e) { menuErr = String(e?.message ?? e).slice(0, 120); }
        try { menuAt = mapMenu(l.menuOf({ ...l.player, x: live.x, z: live.z, y: Number.isFinite(Number(live.y)) ? live.y : l.player.y }, live)); } catch (e) { menuAt = { error: String(e?.message ?? e).slice(0, 80) }; }
      }
      const box = g.mirrorBox ?? null;
      const slots = (box?.inv?.slots ?? []).map((s) => (s && s.id ? { id: s.id, n: num(s.n) || 1 } : null));
      const items = slots.filter(Boolean);
      const d = (live ?? defIt)?.data ?? {};
      const rootEl = document.querySelector('[data-rn-component="container-window-view"]');
      const toastRoot = document.querySelector(".hud-toasts");
      const toastList = [...(toastRoot?.children ?? [])].map(txt).filter(Boolean);
      const subRoot = document.querySelector('[data-rn-component="subtitles-bar"]');
      const subList = subRoot ? [...subRoot.querySelectorAll(".rn-pc-subtitles-bar-line")].filter(vis).map(txt).filter(Boolean) : [];
      const chAct = ch.action ?? null;
      return {
        ok: true,
        locId: l.def?.id ?? null, locKind: l.def?.kind ?? null, time: num(l.authorityTime ?? l.time),
        identity: p.identity ?? null, masked: ch.masked === true,
        cuffed: ch.cuffed === true, surrendered: ch.surrendered === true, alive: ch.alive !== false,
        cash: num(p.cash), deposit: num(p.deposit), bankOpen: p.bankOpen === true,
        invCounts: counts,
        equip: { primary: p.equip?.primary?.id ?? null, secondary: p.equip?.secondary?.id ?? null, armor: p.equip?.armor?.id ?? null, bag: p.equip?.bag?.id ?? null, belt: p.equip?.belt?.id ?? null },
        player: { x: Math.round(num(ch.x) * 10) / 10, z: Math.round(num(ch.z) * 10) / 10, yaw: Number(ch.yaw ?? 0), cargo: ch.cargo ?? null },
        action: chAct ? { kind: chAct.kind ?? null, label: chAct.label ?? null, method: chAct.method ?? null, targetId: chAct.targetId ?? null, t: num(chAct.t), dur: num(chAct.dur) } : null,
        target: src
          ? {
            id: live?.id ?? defIt?.id ?? targetId,
            kind: live?.kind ?? defIt?.kind ?? null,
            label: live?.label ?? defIt?.label ?? null,
            live: Boolean(live), enabled: (live ?? defIt)?.enabled !== false, hidden: (live ?? defIt)?.hidden === true,
            x: Math.round(num(src.x) * 10) / 10, z: Math.round(num(src.z) * 10) / 10,
            zone: src.zone ?? null,
            data: {
              opened: d.opened === true, looted: d.looted === true, unlocked: d.unlocked === true,
              alarm: d.alarm === true, alarmUntil: num(d.alarmUntil), cargo: d.cargo ?? null,
              drilling: d.drilling === true, decode: d.decode === true,
              target: d.target ?? null, blueprintId: d.blueprintId ?? null,
              key: d.key ?? null, keyId: d.keyId ?? null, table: d.table ?? null,
              left: Number.isFinite(Number(d.left)) ? Number(d.left) : null,
              pile: d.pile ?? null, heist: d.heist ?? null, phase: d.phase ?? null,
            },
          }
          : null,
        menu, menuAt, menuErr,
        box: {
          key: box?.key ?? null,
          pending: Number.isFinite(Number(box?.pending)) ? Number(box.pending) : null,
          cash: num(box?.cash),
          slotsCount: slots.length, itemCount: items.length, items: items.slice(0, 10),
          put: box?.put === true,
        },
        containerRootVisible: vis(rootEl),
        panels: [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset?.panel ?? ""),
        toasts: [...new Set([...subList, ...toastList])].slice(-10),
      };
    }, id).catch((e) => ({ ok: false, reason: `eval-error:${String(e?.message ?? e).slice(0, 120)}` })),
    readMenuPrompt(page).catch(() => null),
    readWorldMenuState(page).catch(() => null),
    id ? readContainerMenuState(page, id).catch(() => null) : Promise.resolve(null),
  ]);
  if (!base.ok) return { ok: false, reason: base.reason, prompt, world, containerMenu: menuState };
  const menu = base.menu ?? null;
  const option = menu?.options?.[0] ?? null;
  const boxKey = base.box?.key ?? null;
  return {
    ...base,
    menuModel: menu,
    menuAtTarget: base.menuAt ?? null,
    option,
    interaction: {
      domOpen: prompt?.open === true, domTitle: prompt?.title ?? "", domOptions: prompt?.options ?? [],
      worldOpen: world?.open === true, worldId: world?.id ?? null, worldOptions: world?.options ?? [],
      productInputSource: world?.source ?? null,
    },
    containerMenu: menuState
      ? {
        ok: menuState.ok === true,
        option: menuState.option ?? null, options: menuState.options ?? [],
        domOpen: menuState.domOpen === true, domOption: menuState.domOption ?? null,
        visible: menuState.visible === true,
      }
      : null,
    boxKey,
    boxOpen: containerIsOpen({ boxKey, containerRootVisible: base.containerRootVisible }, id ?? ""),
    hint: { menuErr: base.menuErr ?? null },
  };
}

/** 枚举指定 kind 的交互目标（复用 listCityLootTargets 的 live/def 去重），补 zone 类型/蓝图类别摘要。 */
export async function listPermTargets(page, kinds = null, { shopOnly = false } = {}) {
  if (shopOnly) return listSimpleShopContainers(page);
  const targets = await listCityLootTargets(page, kinds);
  const zones = await page.evaluate(() => {
    const l = window.__game?.loc;
    const out = {};
    for (const z of l?.def?.zones ?? []) {
      if (!z?.id) continue;
      out[z.id] = { id: z.id, name: z.name ?? null, type: z.type ?? null, kind: z.kind ?? null, parent: z.parent ?? null };
    }
    return out;
  }).catch(() => ({}));
  const bp = loadLootBlueprints();
  const mapped = (targets ?? []).map((t) => {
    const blueprintId = t.blueprintId ?? t.data?.blueprintId ?? null;
    const zone = t.zone ? zones[t.zone] ?? null : null;
    const zoneRoot = zone?.parent ? zones[zone.parent] ?? null : null;
    return {
      ...t, blueprintId,
      zoneType: zone?.type ?? null, zoneKind: zone?.kind ?? null, zoneName: zone?.name ?? null,
      zoneRootType: zoneRoot?.type ?? zoneRoot?.kind ?? zone?.type ?? null,
      building: zoneRoot?.id ?? zone?.parent ?? null,
      blueprintCategory: blueprintId ? bp.get(blueprintId)?.category ?? null : null,
      blueprintAllowed: blueprintId ? bp.get(blueprintId)?.allowedFactions ?? bp.get(blueprintId)?.factions ?? null : null,
    };
  });
  return shopOnly ? mapped.filter((t) => t.blueprintCategory === "open_search" && SHOP_ZONE_TYPES.includes(t.zoneType)) : mapped;
}

/** 读 city.cooldowns/建筑冷却（容器是否仍在揭示冷却，见 container.mjs 事实）。 */
export async function readPermCooldowns(page) {
  const cool = await readCityCooldownState(page);
  return { cooldowns: new Set(cool?.cooldowns ?? []), buildings: new Set(cool?.buildings ?? []), raw: cool };
}

/**
 * 筛出本轮可用的 fresh 商店容器（open_search + 商店 zone）：排除 opened/looted、city.cooldowns 冷却中（id 或 data.target）、
 * resource-consumed 台账已登记。返回 { candidates, fresh:[{...c,regKey,targetKey}], tried, cooldownCount }。
 */
export async function findFreshShopContainers(page, { limit = 8 } = {}) {
  const containers = await listSimpleShopContainers(page);
  const cool = await readPermCooldowns(page);
  const out = { candidates: containers.length, fresh: [], tried: [], cooldownCount: cool.cooldowns.size };
  for (const c of containers) {
    if (out.fresh.length >= limit) break;
    const targetKey = c.data?.target ? String(c.data.target) : c.id;
    const regKey = await registryKey(page, "container", c.id);
    // studioLootRules.ts:1816 isReopen = d.opened || d.unlocked || d.looted；三者都会把「搜索」切为「打开」。
    if (c.opened === true || c.unlocked === true || c.looted === true) { out.tried.push({ id: c.id, reason: "opened-or-looted" }); continue; }
    if (cool.cooldowns.has(c.id) || cool.cooldowns.has(targetKey)) { out.tried.push({ id: c.id, reason: "cooldown" }); continue; }
    if (regKey && isConsumed(regKey)) { out.tried.push({ id: c.id, reason: "consumed-registry" }); continue; }
    out.fresh.push({ ...c, regKey, targetKey });
  }
  return out;
}

/** 当前产品世界菜单是否确实指向目标容器且选中项是容器自身 option（E 分发口径，core/systems/menu.ts:88-110、render/input.ts:1094-1153）。 */
export function worldMenuTargetsContainer(view, targetId) {
  const w = view?.interaction ?? {};
  if (w.worldId !== `inter:${targetId}`) return false;
  const opts = w.worldOptions ?? [];
  const selected = opts.find((o) => o.selected) ?? opts.find((o) => !o.blocked && !o.disabled) ?? null;
  return Boolean(selected && selected.id === view?.option?.id && (!selected.targetId || selected.targetId === targetId));
}

/** blocked 容器的世界菜单/DOM prompt 应被抑制（location.ts:3506-3509）；其它交互点的菜单在场上时 E 不会打向目标。 */
export function worldMenuIdleFor(view) {
  const w = view?.interaction ?? {};
  return w.worldOpen !== true && w.domOpen !== true;
}

/**
 * 找到并站好一个 fresh 商店容器：排除冷却/已消耗/opened/unlocked，prepareCityLootStand 强校验站位，
 * 读菜单模型+DOM，requireBlocked 过滤 blocked 文案（如 civilian 的「你必须先戴面具成为红名劫匪」）。
 * requireFreshOption 校验首次开启「搜索」（studioLootRules.ts:1814-1820）；
 * requireWorldMenu="none" 要求场上无其它世界菜单（blocked 容器 menu 被抑制）、"target" 要求世界菜单归属目标（E 分发口径）。
 */
export async function findPreparedContainer(page, { test = null, testInfo = null, reason = "b04-10-prep", maxTry = 8, requireBlocked = null, excludeIds = [], distance = 1.2, requireFreshOption = false, requireWorldMenu = null } = {}) {
  const fresh = await findFreshShopContainers(page, { limit: Math.max(maxTry * 2 + excludeIds.length, 16) });
  const tried = [...fresh.tried];
  const excluded = new Set(excludeIds ?? []);
  let triedCount = 0;
  for (const c of fresh.fresh) {
    if (triedCount >= maxTry) break;
    if (excluded.has(c.id)) continue;
    triedCount += 1;
    const prep = await prepareCityLootStand(page, c, { distance, requireMenu: true }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    if (!prep.ok) {
      if (String(prep.reason ?? "").startsWith("oracle-invalid")) {
        return { ok: false, oracleInvalid: true, reason: prep.reason, tried, fresh: fresh.fresh.length };
      }
      tried.push({ id: c.id, reason: prep.reason ?? "stand-failed" });
      continue;
    }
    const m = await readContainerMenuState(page, c.id);
    if (!m.ok || !m.option) { tried.push({ id: c.id, reason: "menu-model-missing" }); continue; }
    const blocked = String(m.option.blocked ?? "");
    if (requireBlocked && !requireBlocked.test(blocked)) {
      tried.push({ id: c.id, reason: `blocked-mismatch(${blocked || "null"})` });
      continue;
    }
    const full = await readPermState(page, c.id);
    if (requireFreshOption && full.option?.text !== "搜索") {
      tried.push({ id: c.id, reason: `not-first-open(${full.option?.text ?? "null"})` });
      continue;
    }
    if (requireWorldMenu === "none" && !worldMenuIdleFor(full)) {
      tried.push({ id: c.id, reason: `competing-world-menu(${full.interaction?.worldId ?? "none"})` });
      continue;
    }
    if (requireWorldMenu === "target" && !worldMenuTargetsContainer(full, c.id)) {
      tried.push({ id: c.id, reason: `world-menu-not-target(${full.interaction?.worldId ?? "none"})` });
      continue;
    }
    return {
      ok: true, target: c, menu: m, view: full, worldMenu: full.interaction ?? null,
      prep: { ok: true, stand: prep.stand ?? null, tpOk: prep.tp?.ok === true, faceMethod: prep.face?.method ?? null, reach: prep.reach ?? null },
      tried, fresh: fresh.fresh.length,
    };
  }
  return { ok: false, reason: `no-prepared-container(tried=${JSON.stringify(tried).slice(0, 420)})`, tried, fresh: fresh.fresh.length };
}

/** 无菜单（隐藏入口）场景的产物化站位：computeStand → tpToPoint → faceWithPrompt(isFacingOk=朝向+reach)；不依赖菜单存在。 */export async function standAtTarget(page, target, { distance = 1.2, timeoutMs = 5_000 } = {}) {
  const standOpts = {
    dists: [distance, 1.0, 1.1, 1.3, 1.4, 1.5, 1.6],
    degOffsets: [0, 20, -20, 40, -40, 60, -60, 90, -90, 120, -120, 150, -150, 180],
    bodyRadius: 0.4, npcBodyRadius: 0.45,
  };
  const computed = await computeStand(page, target, standOpts).catch((e) => ({ ok: false, reason: String(e?.message ?? e), candidates: [] }));
  const pick = (computed?.candidates ?? []).find((c) => c.ok && Number(c.d) >= 1.0 && Number(c.d) <= 1.6)
    ?? (computed?.candidates ?? []).find((c) => c.ok)
    ?? null;
  if (!pick) return { ok: false, reason: `no-stand:${target.id}:${computed?.reason ?? "none"}`, computed };
  const stand = Number.isFinite(Number(pick.y)) ? pick : { ...pick, y: Number.isFinite(Number(target.y)) ? Number(target.y) : 0.2 };
  const tp = await tpToPoint(page, stand, { tolX: 0.35, tolZ: 0.35, tolY: 0.6 });
  if (!tp.ok) return { ok: false, reason: `tp:${target.id}:${tp.reason}`, computed, stand, tp };
  const facingOk = async () => {
    const f = await page.evaluate(({ id, x, z }) => {
      const l = window.__game?.loc;
      const p = l?.player;
      if (!p) return { ok: false };
      const it = l?.getInter?.(id) ?? null;
      const tx = Number.isFinite(Number(it?.x)) ? Number(it.x) : Number(x);
      const tz = Number.isFinite(Number(it?.z)) ? Number(it.z) : Number(z);
      const vy = window.__view?.yaw;
      const yaw = Number.isFinite(vy) ? vy : (Number.isFinite(p.yaw) ? p.yaw : 0);
      const want = Math.atan2(tx - p.x, tz - p.z);
      const err = Math.abs(Math.atan2(Math.sin(want - yaw), Math.cos(want - yaw)));
      return { ok: err <= 0.3, err: +err.toFixed(3) };
    }, { id: target.id, x: target.x, z: target.z }).catch(() => ({ ok: false }));
    return f.ok === true;
  };
  const face = await faceWithPrompt(page, target, { timeoutMs, isFacingOk: facingOk });
  const reach = await readInReach(page, target.id);
  return {
    ok: Boolean(face.ok && reach.valid && reach.inReach),
    reason: face.ok ? (reach.inReach ? null : `not-in-reach:${reach.reason ?? "outside"}`) : `face:${face.reason ?? "no-prompt"}`,
    computed, stand, tp, face, reach,
  };
}

/** 站位到目标（有菜单时走 prepareCityLootStand；菜单隐藏时兜底 standAtTarget）；返回统一 { ok, reason, via, ... }。 */
export async function preparePermStand(page, target, { distance = 1.2, requireMenu = true, menuPredicate = null, timeoutMs = 6_000, allowHiddenMenu = false } = {}) {
  const prep = await prepareCityLootStand(page, target, { distance, requireMenu, menuPredicate, timeoutMs }).catch((e) => ({ ok: false, reason: `eval-error:${String(e?.message ?? e)}` }));
  if (prep.ok) return { ...prep, via: "prepareCityLootStand" };
  const reason = String(prep.reason ?? "");
  if (allowHiddenMenu && (reason.startsWith("face:") || reason.startsWith("menu-not-ready") || reason.includes("menu"))) {
    const alt = await standAtTarget(page, target, { distance, timeoutMs }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    return { ...alt, via: "standAtTarget", primary: { ok: false, reason } };
  }
  return { ...prep, via: "prepareCityLootStand" };
}

/**
 * 真实按 E 并观测：按前状态(toasts/身份/option) → 门禁(E 真实键) → 轮询动作是否进入（action kind/label）或新 toast；
 * 返回前后状态与动作证据。waitAction=true 时等到 action 出现（最多 actionTimeoutMs），否则只等 settleMs/新 toast。
 */
export async function pressEAndObserve(page, targetId, { testInfo = null, reason = "b04-10-press-e", before = null, waitAction = false, actionTimeoutMs = 2_600, settleMs = 650, test = null } = {}) {
  const st0 = before ?? (await readPermState(page, targetId));
  const toastsBefore = st0?.ok ? [...st0.toasts] : [];
  const pressRes = await act(page, () => pressE(page), { test, testInfo, reason, allowPromptMenu: true, aliveProbe: false })
    .catch((e) => ({ error: String(e?.message ?? e).slice(0, 140) }));
  const pressOk = pressRes?.error == null && (!pressRes?.guard || pressRes.guard?.reason === reason);
  const started = Date.now();
  let last = null;
  let actionSeen = false;
  let action = null;
  let toastsAdded = [];
  const limit = waitAction ? actionTimeoutMs : settleMs;
  while (Date.now() - started < limit) {
    last = await readPermState(page, targetId);
    if (last?.ok) {
      if (last.action && !actionSeen) {
        actionSeen = true;
        action = last.action;
        if (waitAction) break;
      }
      toastsAdded = (last.toasts ?? []).filter((t) => !toastsBefore.includes(t));
      if (!waitAction && toastsAdded.length) break;
    }
    await page.waitForTimeout(110);
  }
  const state = last ?? (await readPermState(page, targetId));
  toastsAdded = state?.ok ? (state.toasts ?? []).filter((t) => !toastsBefore.includes(t)) : [];
  return {
    ok: pressOk,
    pressOk,
    guardReason: pressRes?.guard?.occlusion?.reason ?? pressRes?.error ?? null,
    before: {
      identity: st0?.identity ?? null, option: st0?.option ?? null,
      boxOpen: st0?.boxOpen === true, boxKey: st0?.boxKey ?? null,
    },
    state,
    actionSeen, action,
    boxOpened: state?.boxOpen === true, boxKey: state?.boxKey ?? null,
    toastsAdded,
    ms: Date.now() - started,
  };
}

/** 直接发产品命令 ctl.interact（读同步返回/ack 错误串；无菜单/被拒路径观测用）。 */
export async function commandInteract(page, targetId, { option = "use", menu = null, timeoutMs = 4_000 } = {}) {
  const menuId = menu ?? `inter:${targetId}`;
  return page.evaluate(({ m, o, t }) => new Promise((resolve) => {
    const root = window.__game;
    const g = root?.link?.g ?? root;
    if (!g || typeof g.act !== "function") return resolve({ ack: null, ret: null, reason: "no-game-act" });
    const t0 = Date.now();
    let done = false;
    const fin = (p) => {
      if (done) return;
      done = true;
      resolve({ ...p, ms: Date.now() - t0 });
    };
    try {
      const ret = g.act("ctl.interact", { menu: m, option: o }, (ack) => fin({ ack: ack == null ? null : String(ack), ret: typeof ret === "string" ? ret : null }));
      if (typeof ret === "string" && ret) fin({ ack: ret, ret });
      else setTimeout(() => fin({ ack: "ack-timeout", ret: ret == null ? null : String(ret) }), t);
    } catch (e) {
      fin({ ack: null, ret: null, reason: String(e?.message ?? e).slice(0, 140) });
    }
  }), { m: menuId, o: option, t: timeoutMs }).catch((e) => ({ ack: null, ret: null, reason: String(e?.message ?? e).slice(0, 140) }));
}

/** 轮询任意谓词（基于 readPermState）直到成立。 */
export async function waitPermEffect(page, targetId, predicate, { timeoutMs = 10_000, pollMs = 150, label = "b04-10-effect" } = {}) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    last = await readPermState(page, targetId);
    if (last?.ok && predicate(last)) return { ok: true, state: last, ms: Date.now() - started };
    await page.waitForTimeout(pollMs);
  }
  return { ok: false, state: last, ms: Date.now() - started, reason: `timeout:${label}` };
}

/** 等菜单模型满足谓词（身份切换后原地重读；不动站位）。 */
export async function waitPermMenu(page, targetId, predicate, { timeoutMs = 5_000, pollMs = 150, label = "b04-10-menu" } = {}) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    last = await readPermState(page, targetId);
    if (last?.ok && predicate(last)) return { ok: true, state: last, ms: Date.now() - started };
    await page.waitForTimeout(pollMs);
  }
  return { ok: false, state: last, ms: Date.now() - started, reason: `timeout:${label}` };
}

/** 等容器窗口/box 打开（b00-06 waitContainerOpened：box key=city:<id> 或 container-window-view 可见）。 */
export async function waitPermContainerOpened(page, targetId, { timeoutMs = 14_000, pollMs = 150 } = {}) {
  const res = await waitContainerOpened(page, targetId, { timeoutMs, pollMs });
  return { ok: res.ok === true, ms: res.ms ?? null, container: res.state ?? null };
}

/** 关闭容器窗口/搜刮面板（多轮 ESC）。 */
export async function closePermPanels(page) {
  let container = null;
  try { container = await closeContainerPanel(page); } catch { container = { ok: false }; }
  const lootClosed = await closeLootIfOpen(page).catch(() => false);
  return { ok: container?.ok !== false, container, lootClosed };
}

/** GM 切身份并等落地（police 额外等 shift.preset 执勤）；返回统一结构。 */
export async function switchPermIdentity(page, to, { timeoutMs = 12_000 } = {}) {
  const r = await setIdentityAndWait(page, to, { timeoutMs }).catch((e) => ({ ok: false, reason: String(e?.message ?? e), state: null }));
  return { ok: r.ok === true, already: r.already === true, reason: r.reason ?? null, gm: r.gm ?? null, state: r.state ?? null };
}

/**
 * 巡警对普通货柜：读「入口隐藏」证据（menuOf null / DOM 无 prompt / 容器菜单不可读）+ 真实 E + 产品命令 ctl.interact。
 * 用于 ROW-225/227 的 police 端（源码：普通 city_container 对巡警 studioStandardMenu 返回 null → interactAs 返回「不可用」，
 * 联机路径经 host.ts:3958 toast 下发，故同时观测 ack 与新增 toast/字幕反馈，不以同步 ack 为唯一来源）。
 */
export async function observePoliceHiddenMenu(page, targetId, { testInfo = null, reason = "b04-10-police", test = null, before = null } = {}) {
  const st0 = before ?? (await readPermState(page, targetId));
  const press = await pressEAndObserve(page, targetId, { testInfo, reason: `${reason}-e`, before: st0, waitAction: false, settleMs: 700, test });
  const toastsBefore = [...new Set([...(st0?.toasts ?? []), ...(press.toastsAdded ?? [])])];
  const cmd = await commandInteract(page, targetId, { option: "use" });
  const rejectRe = /不可用|海湾巡警无法使用/;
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
  const feedbackText = feedback.join(" | ");
  const containerState = await readContainerGameState(page, targetId).catch(() => null);
  const ackText = `${cmd.ack ?? ""} ${cmd.ret ?? ""}`.trim();
  const rejectText = [ackText, feedbackText].filter(Boolean).join(" | ");
  return {
    before: {
      identity: st0.identity, menuModel: st0.menuModel, menuAtTarget: st0.menuAtTarget,
      option: st0.option, domOpen: st0.interaction?.domOpen === true, worldOpen: st0.interaction?.worldOpen === true,
      containerMenuOk: st0.containerMenu?.ok === true, boxOpen: st0.boxOpen === true,
    },
    press: {
      ok: press.ok, pressOk: press.pressOk, guardReason: press.guardReason,
      actionSeen: press.actionSeen, action: press.action, boxOpened: press.boxOpened, boxKey: press.boxKey, toastsAdded: press.toastsAdded, ms: press.ms,
    },
    cmd: { ack: cmd.ack ?? null, ret: cmd.ret ?? null, reason: cmd.reason ?? null, ackText, ms: cmd.ms ?? null },
    feedback,
    feedbackText,
    rejectText,
    after: {
      identity: after?.identity ?? null, menuModel: after?.menuModel ?? null, option: after?.option ?? null,
      boxOpen: after?.boxOpen === true, boxKey: after?.boxKey ?? null, action: after?.action ?? null,
      toasts: after?.toasts ?? [],
    },
    containerState,
    opened: Boolean(press.boxOpened || (after?.boxOpen === true) || containerIsOpen(containerState ?? {}, targetId)),
    ok: Boolean(st0.identity === "police" && st0.menuModel == null && press.actionSeen !== true && !press.boxOpened
      && after?.boxOpen !== true && rejectRe.test(rejectText)),
  };
}

/**
 * 红名搜索并打开容器（真实按 E → 搜索动作 → 等容器窗口/box 打开 → 读 mirrorBox items → 登记容器消耗）。
 * 返回 { ok, stage, reason, menu, press, action, actionSeen, open, state, box, boxKey, items }。
 */
export async function searchAndOpenContainer(page, target, { testInfo = null, reason = "b04-10-search", hooks = {}, test = null, actionTimeoutMs = 3_500, openTimeoutMs = 14_000, revealTimeoutMs = 6_000, before = null } = {}) {
  const out = { ok: false, stage: "menu", reason: null };
  const st0 = before ?? (await readPermState(page, target.id));
  if (!st0.ok) return { ...out, reason: st0.reason ?? "state" };
  out.state0 = st0;
  const opt = st0.option ?? null;
  out.menu = { option: opt, domOption: st0.containerMenu?.domOption ?? null, title: st0.menuModel?.title ?? "", domOpen: st0.interaction?.domOpen === true };
  if (!opt) return { ...out, stage: "menu", reason: `menu-option-missing(menu=${JSON.stringify(st0.menuModel)} domOpen=${st0.interaction?.domOpen})`, state: st0 };
  if (opt.blocked) return { ...out, stage: "menu", reason: `option-blocked(${opt.blocked})`, state: st0 };
  if (typeof hooks.onMenu === "function") await hooks.onMenu({ state: st0 }).catch(() => undefined);

  out.stage = "press-e";
  const press = await pressEAndObserve(page, target.id, { testInfo, reason: `${reason}-e`, before: st0, waitAction: true, actionTimeoutMs, test });
  out.press = {
    ok: press.pressOk, guardReason: press.guardReason, ms: press.ms,
    toastsAdded: press.toastsAdded, boxOpened: press.boxOpened, boxKey: press.boxKey,
    before: press.before,
  };
  out.actionSeen = press.actionSeen;
  out.action = press.action;
  if (typeof hooks.onAction === "function") await hooks.onAction({ state: press.state, action: press.action }).catch(() => undefined);

  out.stage = "open";
  const open = await waitPermContainerOpened(page, target.id, { timeoutMs: openTimeoutMs });
  out.open = { ok: open.ok, ms: open.ms, container: open.container };
  if (open.ok) {
    // 等 mirrorBox 内容揭示（items>0 或 pending===0）；仅 info，不硬等空箱
    const revealStart = Date.now();
    let st = await readPermState(page, target.id);
    while (Date.now() - revealStart < revealTimeoutMs) {
      if (st?.ok && (st.box?.itemCount > 0 || st.box?.pending === 0)) break;
      await page.waitForTimeout(160);
      st = await readPermState(page, target.id);
    }
    out.state = st;
    out.box = st?.box ?? null;
    out.boxKey = st?.boxKey ?? null;
    out.ok = Boolean(st?.ok && st.boxOpen === true && st.identity === "criminal" && (out.actionSeen || press.boxOpened || open.ok));
  } else {
    out.state = await readPermState(page, target.id);
    out.box = out.state?.box ?? null;
    out.boxKey = out.state?.boxKey ?? null;
  }
  if (typeof hooks.onOpen === "function") await hooks.onOpen({ state: out.state, container: open.container }).catch(() => undefined);
  out.stage = out.ok ? "done" : "open";
  out.reason = out.ok ? null : `search-open-incomplete(actionSeen=${out.actionSeen} action=${JSON.stringify(out.action)} open=${open.ok} boxOpen=${out.state?.boxOpen} boxKey=${out.boxKey} identity=${out.state?.identity} press=${JSON.stringify(out.press)})`;

  if (out.ok) {
    const meta = { id: target.id, boxKey: out.boxKey, row: reason, run: process.env.RN_RUN_ID ?? null };
    const regKey = target.regKey ?? (await registryKey(page, "container", target.id));
    if (regKey) markConsumed(regKey, meta);
    if (out.boxKey) {
      const bk = await registryKey(page, "container", out.boxKey);
      markConsumed(bk, meta);
    }
  }
  return out;
}

/** 收尾：关容器/搜刮面板 → 清刷敌（可选）→ 恢复身份基线 → 回读身份/位置/资产。 */
export async function cleanupPerm(page, { identityBaseline = "civilian", testInfo = null, reason = "b04-10-cleanup", clearBots = true, test = null } = {}) {
  const out = { panels: null, bots: null, restore: null, identity: null };
  try { out.panels = await closePermPanels(page); } catch { out.panels = { ok: false }; }
  if (clearBots) {
    const locNow = await page.evaluate(() => { try { const g = window.__game?.link?.g ?? window.__game; return g?.loc?.def?.id ?? g?.loc?.id ?? null; } catch { return null; } }).catch(() => null);
    if (!locNow) out.bots = { ok: null, skipped: "no-scene" };
    else out.bots = await gmClearBots(page).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  }
  try {
    out.restore = await restoreIdentity(page, identityBaseline, { test, testInfo, reason }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  } catch (e) {
    out.restore = { ok: false, error: String(e?.message ?? e).slice(0, 120) };
  }
  const st = await readPermState(page, null).catch(() => null);
  out.identity = st?.ok
    ? { identity: st.identity, locId: st.locId, locKind: st.locKind, cuffed: st.cuffed, alive: st.alive, cash: st.cash, deposit: st.deposit }
    : { error: st?.reason ?? "state-unavailable" };
  return out;
}

/** 再导出常用底层，便于 ROW-225/226/227 单点 import。 */
export {
  readLootMenu, listSimpleShopContainers, readContainerMenuState, readContainerGameState, containerIsOpen,
  readMenuModel, readMenuPrompt, readWorldMenuState, waitForActionEnd,
};
