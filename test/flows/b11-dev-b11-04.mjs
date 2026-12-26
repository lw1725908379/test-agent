/**
 * b11-dev-b11-04：ROW-459（RN-1127-0208/0209/0210）程序化道具显示独占能力 flow（DEV-B11-04）。
 *
 * 产品源码（D:\codes\redname，只读）：
 *   - 读条工具：`game/src/render/channelTools.ts` ChannelToolView（`placed()`/`activeSafeDrills()`/`rootOf(charId)` 测试接口；
 *     action.kind==="drill" 且 a.it 解析为 minidrill 时把模型挂到交互点，root.name=`channelTool:${item}`；drilling 保险箱挂 `safeDrill:${id}`）。
 *     迷你钻保险箱：`shared/dictionaries/loot-blueprints.json` `bp_safe_minidrill`（requiredItem=minidrill，lock.mode=minidrill）；
 *     `core/systems/city/studioLootRules.ts:1689-1729,2113-2120` 菜单「架设钻机/钻开」与约 2s 架设读条（kind drill），完成后消耗 1 台并 drilling=true。
 *   - 劫案工具：`game/src/render/heistTools.ts` HeistToolView（`placed()`/`rootOf(siteId)` 测试接口；仅 `city_heist` 且 data.phase==="attempt"
 *     且 heist 的 item 在 procProps PLACED={drill,jammer,glasscutter} 时画模型，root.name=`heistTool:${model.name}`；空闲/完成仍是终端方块）。
 *     劫案规则：`core/systems/city/heists.ts:240-315,628-706`；`core/data/heists.ts` HEISTS：egg→glasscutter(attemptSec 25)、
 *     buletti→jammer(45)、bank→drill(120)；放置读条 option id="place" → done place() 消耗 1 件并置 phase="attempt"。
 *   - 搬运货物：`game/src/render/actors.ts:4614-4636` setCrate 把 loadCargoDisplay(id) 克隆挂到 `v.person.cargoMount`（CargoParent），
 *     `v.crate` 指向模型；`game/src/render/groundCargo.ts` GroundCargoView（`placed()`/`rootOf(id)` 测试接口，模型底面中心对交互点、yaw=it.yaw??0）。
 *   - 放下：`core/systems/drops.ts:586-602` putDownCargo → `core/world/location.ts:3987-4020` dropCargo/placeCargo（不写 yaw）；
 *     `core/data/controls.ts:71` dropCargo=Backquote。
 *
 * 只读：仅读取产品渲染视图的可测节点与克隆签名（节点名/网格数/材质色），不改模型或写状态。
 */
import { pollUntil } from "./poll.mjs";
import { readMaskState } from "./mask.mjs";
import { pressInteractE, prepareCityLootStand, listCityLootTargets } from "./loot-interact.mjs";
import { prepareDrillSafeStand, drillOptionOf } from "./b00-dev-b00-12.mjs";
import { tpAwayFromTarget, waitStudioActionEnd, readStudioInterState } from "./t1-safe-cargo.mjs";

export const HEIST_TOOL_BY_ID = Object.freeze({ egg: "glasscutter", buletti: "jammer", bank: "drill", gold: "idcard_bank", armory: "idcard_armory" });
export const HEIST_PLACED_ITEMS = Object.freeze(["glasscutter", "jammer", "drill"]);

/** 读渲染视图（groundCargo/heistTools/channelTools）与玩家手持货物/道具的只读快照。 */
export function readDisplayState(page) {
  return page.evaluate(() => {
    const view = window.__view ?? null;
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const loc = g?.loc ?? null;
    const ch = loc?.player ?? null;
    const sigOf = (root) => {
      if (!root) return null;
      const names = [];
      let meshCount = 0;
      const colors = [];
      try {
        root.traverse((o) => {
          if (names.length < 64) names.push(String(o.name || ""));
          if (o.isMesh) {
            meshCount += 1;
            const mats = Array.isArray(o.material) ? o.material : [o.material];
            for (const m of mats) {
              const hex = m?.color?.getHexString?.();
              if (hex) colors.push(hex);
            }
          }
        });
      } catch { /* ignore */ }
      const uniqColors = [...new Set(colors)].sort();
      const cleanNames = names.filter(Boolean);
      return {
        name: String(root.name || ""),
        meshCount,
        colors: uniqColors,
        names: cleanNames.slice(0, 24),
        hasFallback: /fallback|whitebox|placeholder/i.test(String(root.name || "")) || cleanNames.some((n) => /fallback|whitebox/i.test(n)),
        signature: `${root.name || ""}|${meshCount}|${uniqColors.join(",")}|${cleanNames.join(",")}`,
      };
    };
    const infoOfRoot = (root) => {
      if (!root) return null;
      const out = sigOf(root);
      out.position = { x: Number(root.position?.x), y: Number(root.position?.y), z: Number(root.position?.z) };
      out.rotationY = Number(root.rotation?.y ?? 0);
      out.visible = root.visible !== false;
      return out;
    };
    const channelView = view?.channelTools ?? null;
    const channelPlaced = [];
    const channelRoots = {};
    if (channelView?.placed) {
      for (const [id, item] of channelView.placed()) {
        const root = typeof channelView.rootOf === "function" ? channelView.rootOf(id) : null;
        channelPlaced.push({ charId: id, item, root: infoOfRoot(root) });
        if (root) channelRoots[String(id)] = infoOfRoot(root);
      }
    }
    const safeDrills = channelView?.activeSafeDrills ? [...channelView.activeSafeDrills()] : [];
    const safeRoots = {};
    try {
      const rawSafe = channelView?.safeDrills;
      if (rawSafe && typeof rawSafe.get === "function") {
        for (const id of safeDrills) safeRoots[String(id)] = infoOfRoot(rawSafe.get(id) ?? null);
      }
    } catch { /* ignore */ }
    const heistView = view?.heistTools ?? null;
    const heistPlaced = [];
    if (heistView?.placed) {
      for (const [id, item] of heistView.placed()) {
        const root = typeof heistView.rootOf === "function" ? heistView.rootOf(id) : null;
        heistPlaced.push({ id, item, covers: typeof heistView.covers === "function" ? heistView.covers(id) : null, root: infoOfRoot(root) });
      }
    }
    const groundView = view?.groundCargo ?? null;
    const groundPlaced = [];
    if (groundView?.placed) {
      const map = groundView.placed() || {};
      for (const [id, rec] of Object.entries(map)) {
        const root = typeof groundView.rootOf === "function" ? groundView.rootOf(id) : null;
        const model = root?.children?.[0] ?? null;
        groundPlaced.push({
          id, cargo: rec?.cargo ?? null, source: rec?.source ?? null,
          root: infoOfRoot(root), model: infoOfRoot(model),
          yaw: Number(root?.rotation?.y ?? 0),
        });
      }
    }
    let hand = null;
    try {
      const actors = view?.actors ?? null;
      const vis = actors?.chars && typeof actors.chars.get === "function" ? actors.chars.get(ch) : null;
      if (vis) {
        const crate = vis.crate ?? null;
        const mount = vis.person?.cargoMount ?? null;
        hand = {
          cargoId: vis.cargoId ?? null,
          crate: infoOfRoot(crate),
          crateSource: crate?.userData?.cargoDisplaySource ?? null,
          crateParentName: crate?.parent?.name ?? null,
          crateParentIsCargoMount: Boolean(crate && mount && crate.parent === mount),
          cargoMountName: mount?.name ?? null,
          throwId: vis.throwId ?? null,
          throwProp: infoOfRoot(vis.throwProp ?? null),
          personRoot: vis.person?.root ? { name: vis.person.root.name || "", visible: vis.person.root.visible !== false } : null,
        };
      }
    } catch (e) {
      hand = { error: String(e?.message ?? e) };
    }
    return {
      locId: loc?.def?.id ?? null,
      locKind: loc?.def?.kind ?? null,
      playerId: ch?.id ?? null,
      playerCargo: ch?.cargo ?? null,
      playerAction: ch?.action ? { kind: ch.action.kind ?? null, label: ch.action.label ?? null, t: Number(ch.action.t ?? 0), dur: Number(ch.action.dur ?? 0), item: ch.action.item ?? null, itId: ch.action.it?.id ?? null } : null,
      channel: { placed: channelPlaced, roots: channelRoots, safeDrills, safeRoots },
      heist: { placed: heistPlaced },
      ground: { placed: groundPlaced },
      hand,
    };
  }).catch(() => null);
}

/** 读城市货物（kind cargo）落地交互点（含 yaw/高度/货物 id）。 */
export function readGroundCargoTargets(page, cargoId = null) {
  return page.evaluate((want) => {
    const l = window.__game?.loc;
    const map = l?.interById;
    const list = !map ? [] : (typeof map.values === "function" ? [...map.values()] : Object.values(map));
    return list.filter((it) => it?.kind === "cargo" && it?.enabled !== false && it?.hidden !== true
      && (!want || it?.data?.cargo === want)).map((it) => ({
      id: it.id, x: Number(it.x), z: Number(it.z), yOffset: it.yOffset ?? null, yaw: Number.isFinite(Number(it.yaw)) ? Number(it.yaw) : null,
      cargoId: it.data?.cargo ?? null, enabled: it.enabled !== false, hidden: it.hidden === true,
    }));
  }, cargoId).catch(() => []);
}

/** 枚举可用劫案点（city_heist idle 且工具在程序化 PLACED 集合内）。 */
export async function listHeistCandidates(page) {
  const list = await listCityLootTargets(page, ["city_heist"]);
  return (list ?? []).filter((t) => t.enabled !== false && !t.hidden && t.data?.phase === "idle"
    && HEIST_PLACED_ITEMS.includes(HEIST_TOOL_BY_ID[t.data?.heist ?? ""])).map((t) => ({
    id: t.id, label: t.label, zone: t.zone, x: t.x, z: t.z, y: t.y, yaw: t.yaw,
    heist: t.data?.heist ?? null, phase: t.data?.phase ?? null, left: t.data?.left ?? null,
    item: HEIST_TOOL_BY_ID[t.data?.heist ?? ""] ?? null, live: t.live === true,
  }));
}

/** 读单个 city_heist 交互点阶段（phase/left）与菜单摘要。 */
export async function readHeistSiteState(page, id) {
  const mask = await readMaskState(page).catch(() => null);
  const inter = await page.evaluate((targetId) => {
    const l = window.__game?.loc;
    const it = l?.getInter?.(targetId) ?? null;
    const d = it?.data ?? {};
    return {
      ok: Boolean(it), id: it?.id ?? targetId, kind: it?.kind ?? null, label: it?.label ?? null,
      phase: d.phase ?? null, heist: d.heist ?? null, left: Number.isFinite(Number(d.left)) ? Number(d.left) : null,
      x: Number(it?.x), z: Number(it?.z), yOffset: it?.yOffset ?? null,
    };
  }, id).catch(() => ({ ok: false }));
  return { inter, action: mask?.action ?? null, identity: mask?.identity ?? null, cargo: mask?.cargo ?? null, hudAction: mask?.hudAction ?? null };
}

/**
 * 0208：站到可钻保险箱前按 E，轮询捕捉「读条进度（action.kind=drill + HUD 进度条 on）+ channelTools 迷你钻机模型挂载」，
 * 随后离开交互距离中断架设（不消耗钻机），返回快照。observer 先安装（此处为读快照循环，先于 E）。
 */
export async function drillSafeAndObserveChannelModel(page, target, { testInfo = null, reason = "ROW-459-0208", captureMs = 4_000, onReady = null, onHit = null } = {}) {
  const prep = await prepareDrillSafeStand(page, target, { requireAvailable: true, distance: 1.2, timeoutMs: 6_000 });
  if (!prep.ok) return { ok: false, stage: "stand", reason: prep.reason ?? "menu-not-ready", prep };
  const playerId = await page.evaluate(() => { return window.__game?.loc?.player?.id ?? null; }).catch(() => null);
  if (onReady) await onReady(prep, await readDisplayState(page));
  await pressInteractE(page, { reason, testInfo });
  let snap = null;
  let hit = null;
  const t0 = Date.now();
  while (Date.now() - t0 < captureMs) {
    const mask = await readMaskState(page);
    const disp = await readDisplayState(page);
    const act = mask?.action ?? null;
    const entry = disp?.channel?.placed?.find((e) => e.charId === playerId) ?? null;
    const safeRoot = disp?.channel?.safeRoots?.[String(target.id)] ?? null;
    snap = { mask, disp, entry, safeRoot };
    if (act && act.kind === "drill" && Number(act.dur ?? 0) > 0 && (entry?.item === "minidrill" || safeRoot)) {
      hit = { mask, disp, entry, safeRoot, atMs: Date.now() - t0 };
      if (onHit) await onHit(hit);
      break;
    }
    // 动作结束后若进入 drilling，模型转到 safeDrill（仍可核对位置）；短暂继续轮询
    if (!act && (disp?.channel?.safeDrills ?? []).includes(target.id)) {
      hit = { mask, disp, entry: null, safeRoot, late: true, atMs: Date.now() - t0 };
      if (onHit) await onHit(hit);
      break;
    }
    await page.waitForTimeout(60);
  }
  // 收尾：离开交互距离中断（若仍在架设读条则取消，不消耗钻机）
  const far = await tpAwayFromTarget(page, target, { minDist: 6.5 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  const end = await waitStudioActionEnd(page, { timeoutMs: 6_000, pollMs: 120 }).catch(() => ({ ok: false }));
  const after = await readStudioInterState(page, target.id);
  return {
    ok: Boolean(hit), stage: hit ? "hit" : "miss", reason: hit ? null : `no-drill-model(action=${JSON.stringify(snap?.mask?.action ?? null)} placed=${JSON.stringify(snap?.disp?.channel?.placed ?? [])} safeDrills=${JSON.stringify(snap?.disp?.channel?.safeDrills ?? [])})`,
    targetId: target.id, targetKind: target.kind, playerId,
    prep: { menu: prep.menu ? { title: prep.menu.modelTitle ?? "", options: prep.menu.options ?? [] } : null, drill: drillOptionOf(prep.menu) },
    hit, snap, far, end, after,
  };
}

/**
 * 0209：站到空闲劫案点前，先记录无工具模型（terminal block），按 E 架设工具，轮询 data.phase==="attempt"
 * 且 HeistToolView 摆出程序化模型；返回 before/after 与节点快照。工具为 GM setup 补齐（由 spec 处理基线清理）。
 */
export async function placeHeistToolAndObserveModel(page, site, item, { testInfo = null, reason = "ROW-459-0209", timeoutMs = 14_000, onReady = null, onAttempt = null } = {}) {
  const prep = await prepareCityLootStand(page, site, {
    distance: 1.2, requireMenu: true, timeoutMs: 6_000,
    menuPredicate: (m) => (m?.options ?? []).some((o) => o.id === "place" && o.blocked == null),
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!prep.ok) return { ok: false, stage: "stand", reason: prep.reason ?? "menu-not-ready", prep };
  const beforeState = await readHeistSiteState(page, site.id);
  const beforeDisp = await readDisplayState(page);
  if (onReady) await onReady(beforeState, beforeDisp, prep);
  await pressInteractE(page, { reason, testInfo });
  const hit = await pollUntil(async () => ({
    site: await readHeistSiteState(page, site.id),
    disp: await readDisplayState(page),
    mask: await readMaskState(page),
  }), (x) => Boolean(x?.site?.inter?.phase === "attempt"
    && (x?.disp?.heist?.placed ?? []).some((e) => e.id === site.id && e.item === item && e.root)), {
    timeoutMs, pollMs: 150, label: `${reason}:attempt-model`, log: false,
  });
  const after = hit.value ?? { site: await readHeistSiteState(page, site.id), disp: await readDisplayState(page), mask: await readMaskState(page) };
  const placedEntry = (after?.disp?.heist?.placed ?? []).find((e) => e.id === site.id) ?? null;
  const beforeEntry = (beforeDisp?.heist?.placed ?? []).find((e) => e.id === site.id) ?? null;
  if (hit.ok && onAttempt) await onAttempt(after, placedEntry);
  return {
    ok: Boolean(hit.ok), stage: hit.ok ? "hit" : "miss",
    reason: hit.ok ? null : `phase=${after?.site?.inter?.phase ?? "null"} placed=${JSON.stringify(after?.disp?.heist?.placed ?? [])}`,
    site: { id: site.id, label: site.label, heist: site.heist, item, x: site.x, z: site.z, yaw: site.yaw ?? null },
    before: { site: beforeState, placedEntry: beforeEntry, covers: beforeEntry?.covers ?? null, dispHeist: beforeDisp?.heist ?? null },
    after: { site: after?.site ?? null, placedEntry, dispHeist: after?.disp?.heist ?? null, mask: after?.mask ? { action: after.mask.action ?? null, cargo: after.mask.cargo ?? null } : null },
    prep: prep.menu ? { menuTitle: prep.menu.modelTitle ?? "", options: prep.menu.options ?? [] } : null,
  };
}

export default {
  HEIST_TOOL_BY_ID, HEIST_PLACED_ITEMS,
  readDisplayState, readGroundCargoTargets, listHeistCandidates, readHeistSiteState,
  drillSafeAndObserveChannelModel, placeHeistToolAndObserveModel,
};
