/**
 * DEV-G2-15 / ROW-265/266：黑市载具节点解锁 / 无房屋购买 / 购后召车。
 * CSV 马兹拉/卡洛拉 不存在 → 一级节点 `solano`（tree.ts:59）。
 * 购买 `economy.buy` 无房屋返回「购买私家车需要房屋」（shops.ts:262），需在 motel 莱尼柜台附近（shared.ts lennyCounterAccess）。
 * 解锁 `economy.research`；地点 motel 不拦（research.ts:190）。
 * 节点价格/等级从产品源码 `core/data/tree.ts` 查询，不在 flow 写死 50000/level。
 * 联机远端命令返回异步 toast/状态：研究/购买以产品状态轮询 + toast 采集判定结果，不信 g.act 同步返回值。
 */
import fs from "node:fs";
import path from "node:path";
import { gmAdmin, reenterSceneForClaim } from "./gm.mjs";
import { prepareCityLootStand, listCityLootTargets } from "./loot-interact.mjs";
import { pollUntil } from "./poll.mjs";

const TREE_TS = path.resolve(import.meta.dirname, "../../../redname/game/src/core/data/tree.ts");

/** 从产品源码查询节点定义（id/real/branch/gives/research/level）。读不到返回 ok:false，不猜数值。 */
export function readVehicleTreeNode(id = "solano") {
  try {
    const src = fs.readFileSync(TREE_TS, "utf8");
    const esc = String(id).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const line = src.split(/\r?\n/).find((l) => new RegExp(`\\{\\s*id:\\s*"${esc}"\\s*,`).test(l));
    if (!line) return { ok: false, id, error: "node-not-found", source: TREE_TS };
    const research = Number((line.match(/research:\s*(\d+)/) || [])[1]);
    const level = Number((line.match(/level:\s*(\d+)/) || [])[1]);
    const branch = (line.match(/branch:\s*"([^"]+)"/) || [])[1] ?? null;
    const real = (line.match(/real:\s*"([^"]+)"/) || [])[1] ?? null;
    if (!Number.isFinite(research) || !Number.isFinite(level)) {
      return { ok: false, id, error: "node-fields-missing", line: line.trim().slice(0, 160), source: TREE_TS };
    }
    return { ok: true, id, real, branch, research, level, line: line.trim(), source: TREE_TS };
  } catch (err) {
    return { ok: false, id, error: String(err?.message ?? err).slice(0, 160), source: TREE_TS };
  }
}

const nodeDef = readVehicleTreeNode("solano");
export const L1_VEHICLE_NODE = Object.freeze({
  id: "solano",
  csv: "马兹拉 Vela GT / 丰山 卡洛拉 SE",
  research: nodeDef.ok ? nodeDef.research : null,
  level: nodeDef.ok ? nodeDef.level : null,
  source: nodeDef.source,
  ok: nodeDef.ok,
});

export async function readTreeVehicle(page) {
  return page.evaluate(() => {
    const g = window.__game;
    const p = g?.p;
    const tree = p?.tree ?? [];
    const homes = g?.profile?.sys?.homes ?? null;
    const plot = homes?.plotId ?? g?.world?.playerPlotId ?? p?.plotId ?? null;
    const owned = (p?.vehicles ?? []).map((o) => ({ uid: o.uid, def: o.def, rental: o.rental === true, hp: o.hp, shotDamage: o.shotDamage ?? null, mods: o.mods ?? null }));
    const cash = Number(p?.cash ?? 0);
    const deposit = Number(p?.deposit ?? 0);
    const dirty = Number(p?.dirtyCash ?? p?.dirty ?? cash);
    const live = (g?.loc?.vehicles ?? []).filter((v) => v.uid != null).map((v) => ({ id: v.id ?? null, uid: v.uid ?? null, defId: v.def?.id ?? null, hp: v.hp ?? null, destroyed: v.destroyed === true }));
    return {
      tree, plot, homes, owned, cash, deposit, dirty, live,
      vehicleUid: p?.vehicleUid ?? null,
      homeHouse: homes?.house === true,
      locId: g?.loc?.def?.id ?? null, locKind: g?.loc?.def?.kind ?? null,
      guide: p?.guide?.flags ?? null,
    };
  }).catch(() => ({ tree: [], plot: null, homes: null, owned: [], cash: 0, dirty: 0, live: [], locKind: null, homeHouse: false }));
}

/** 在页面安装 toast 采集钩子（幂等），返回当前日志长度。 */
export async function installToastLog(page) {
  return page.evaluate(() => {
    const g = window.__game;
    window.__rnToastLog ??= [];
    if (!window.__rnToastHook && g?.bus?.on) {
      window.__rnToastHook = true;
      g.bus.on("toast", (ev) => {
        const text = String(ev?.text ?? "").trim();
        if (text) window.__rnToastLog.push(text);
        if (window.__rnToastLog.length > 80) window.__rnToastLog.splice(0, window.__rnToastLog.length - 80);
      });
    }
    return window.__rnToastLog.length;
  }).catch(() => 0);
}

export async function readToastsSince(page, from = 0) {
  return page.evaluate((start) => {
    return (window.__rnToastLog ?? []).slice(Math.max(0, Number(start) || 0));
  }, from).catch(() => []);
}

/** 产品研究命令（异步）：采集 toast 并轮询 tree 收敛；返回 {ok, unlocked, already, error, toasts}。 */
export async function researchNode(page, id) {
  const before = await readTreeVehicle(page);
  const already = (before.tree || []).includes(id);
  const from = await installToastLog(page);
  await page.evaluate((nodeId) => {
    try { window.__game?.act("economy.research", { id: nodeId }); } catch { /* 记录在状态轮询/toast */ }
  }, id);
  const waited = await pollUntil(async () => {
    const st = await readTreeVehicle(page);
    const toasts = await readToastsSince(page, from);
    return { st, toasts };
  }, (x) => (x?.st?.tree ?? []).includes(id) || (x?.toasts ?? []).some((t) => /研究|解锁|不足|已研究|需要|只能/.test(t)), { label: "research-node", timeoutMs: 4_000, pollMs: 250 });
  const st = waited.value?.st ?? (await readTreeVehicle(page));
  const toasts = waited.value?.toasts ?? (await readToastsSince(page, from));
  const unlocked = (st.tree || []).includes(id);
  const failToast = toasts.find((t) => /不足|需要|只能|已研究|前|不存在|未知/.test(t)) ?? null;
  const error = unlocked ? null : (failToast ?? toasts.at(-1) ?? "research-not-unlocked");
  return { ok: unlocked, unlocked, already, error, toasts, id, cashAfter: st.cash, treeAfter: st.tree };
}

/** 产品购车命令（异步）：采集 toast 并轮询名下车辆变化；返回 {ok, bought, error, toasts, before, after}。 */
export async function tryBuyVehicle(page, defId, price) {
  const before = await readTreeVehicle(page);
  const ownedBefore = (before.owned || []).filter((o) => o.def === defId).length;
  const cashBefore = Number(before.cash ?? 0);
  const from = await installToastLog(page);
  await page.evaluate(({ id, price: p }) => {
    try { window.__game?.act("economy.buy", { shop: "blackmarket", entry: { kind: "vehicle", id, price: p }, qty: 1 }); } catch { /* 记录在状态/toast */ }
  }, { id: defId, price });
  const waited = await pollUntil(async () => {
    const st = await readTreeVehicle(page);
    const toasts = await readToastsSince(page, from);
    return { st, toasts };
  }, (x) => {
    const n = (x?.st?.owned ?? []).filter((o) => o.def === defId).length;
    return n > ownedBefore || (x?.toasts ?? []).some((t) => /需要房屋|热钱不足|现金不足|离目标太远|商品不可购买|数量无效|已购买/.test(t)) || Number(x?.st?.cash ?? 0) !== cashBefore;
  }, { label: "buy-vehicle", timeoutMs: 4_000, pollMs: 250 });
  const st = waited.value?.st ?? (await readTreeVehicle(page));
  const toasts = waited.value?.toasts ?? (await readToastsSince(page, from));
  const ownedAfterList = (st.owned || []).filter((o) => o.def === defId);
  const bought = ownedAfterList.length > ownedBefore;
  const newCar = bought ? ownedAfterList[ownedAfterList.length - 1] : null;
  const failToast = toasts.find((t) => /需要房屋|热钱不足|现金不足|离目标太远|商品不可购买|数量无效|需要|不足/.test(t)) ?? null;
  const error = bought ? null : (failToast ?? toasts.at(-1) ?? "buy-not-completed");
  return {
    ok: bought, bought, error, toasts, id: defId, price,
    before: { owned: ownedBefore, cash: cashBefore },
    after: { owned: (st.owned || []).filter((o) => o.def === defId).length, cash: Number(st.cash ?? 0) },
    uid: newCar?.uid ?? null, cashAfter: st.cash, stateAfter: st,
  };
}

/** 在 motel 站到莱尼柜台可达范围（prepareCityLootStand 单次 TP），供研究/黑市购车通过服务端柜台距离校验。 */
export async function ensureNearLenny(page) {
  const target = await page.evaluate(() => {
    const l = window.__game?.loc;
    const pl = l?.player;
    if (!l || !pl) return null;
    const it = l.getInter?.("lenny") ?? [...(l.interById?.values?.() ?? [])].find((x) => x.kind === "lenny");
    if (!it) return null;
    return { id: it.id, x: Number(it.x), z: Number(it.z), y: Number(it.yOffset ?? it.y ?? pl.y ?? 0), radius: Number(it.radius ?? 4.2) };
  }).catch(() => null);
  if (!target) return { ok: false, reason: "no-lenny" };
  const stand = await prepareCityLootStand(page, target, { distance: 1.6, timeoutMs: 5_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!stand.ok) return { ok: false, reason: `lenny-stand:${stand.reason ?? "failed"}`, target };
  const near = await page.evaluate(({ x, z }) => {
    const p = window.__game?.loc?.player;
    return p ? { ok: Math.hypot(p.x - x, p.z - z) <= 3.5, d: +Math.hypot(p.x - x, p.z - z).toFixed(2) } : { ok: false };
  }, { x: target.x, z: target.z }).catch(() => ({ ok: false }));
  return { ok: near.ok === true, target, stand: stand.stand, near };
}

/** GM 发放现金（economy.gm.apply GM_COMMAND_KIND_CASH，待领快递柜）→ 离场重进签收 → 回读现金。 */
export async function gmGrantCashAndClaim(page, count, { locId = null } = {}) {
  const before = await readTreeVehicle(page);
  const admin = await gmAdmin(page, "economy.gm.apply", { command: "GM_COMMAND_KIND_CASH", count }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  if (!admin.ok) return { ok: false, stage: "admin", admin, before: Number(before.cash ?? 0) };
  const fl = await reenterSceneForClaim(page, { locId: locId ?? before.locId ?? undefined, timeoutMs: 60_000 });
  if (!fl.ok) return { ok: false, stage: "claim-reenter", reason: fl.reason, admin, fl };
  await page.waitForTimeout(900);
  const after = await readTreeVehicle(page);
  return { ok: Number(after.cash ?? 0) > Number(before.cash ?? 0), stage: "done", admin, cashBefore: Number(before.cash ?? 0), cashAfter: Number(after.cash ?? 0) };
}

/** 在停车终端（产品路径）召唤名下地面车；返回 live 实体信息。 */
export async function summonOwnedVehicle(page, { defId = null, timeoutMs = 12_000 } = {}) {
  const st0 = await readTreeVehicle(page);
  const owned = (st0.owned || []).filter((o) => !defId || o.def === defId);
  if (!owned.length) return { ok: false, reason: `no-owned-${defId ?? "vehicle"}` };
  const livePre = (st0.live || []).find((v) => owned.some((o) => o.uid === v.uid) && (!defId || v.defId === defId));
  if (livePre) return { ok: true, uid: livePre.uid, live: livePre, reused: true };
  const targets = await listCityLootTargets(page, ["parking"]);
  if (!targets?.length) return { ok: false, reason: "no-parking-terminal" };
  const pos = await page.evaluate(() => { const p = window.__game?.loc?.player; return p ? { x: p.x, z: p.z } : null; }).catch(() => null);
  const ordered = [...targets].sort((a, b) => Math.hypot((a.x ?? 0) - (pos?.x ?? 0), (a.z ?? 0) - (pos?.z ?? 0)) - Math.hypot((b.x ?? 0) - (pos?.x ?? 0), (b.z ?? 0) - (pos?.z ?? 0)));
  const target = ordered[0];
  const stand = await prepareCityLootStand(page, target, { distance: 1.4, timeoutMs: 5_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!stand.ok) return { ok: false, reason: `parking-stand:${stand.reason ?? "failed"}`, target };
  const menu = await page.evaluate((id) => {
    const g = window.__game;
    const it = g?.loc?.getInter?.(id) ?? [...(g?.loc?.interById?.values?.() ?? [])].find((x) => x.id === id);
    const m = it ? g.loc.menuOf(g.loc.player, it) : null;
    return m ? m.options.map((o) => ({ id: o.id, blocked: o.blocked ?? null })) : [];
  }, target.id).catch(() => []);
  const pick = ["summon", "rent"].map((id) => menu.find((o) => o.id === id && !o.blocked)).find(Boolean);
  if (!pick) return { ok: false, reason: `no-summon-option(${JSON.stringify(menu)})`, target, menu };
  const from = await installToastLog(page);
  await page.evaluate(({ id, option }) => {
    try { window.__game.act("ctl.interact", { menu: `inter:${id}`, option }); } catch { /* 记录于状态轮询 */ }
  }, { id: target.id, option: pick.id });
  const waited = await pollUntil(async () => {
    const st = await readTreeVehicle(page);
    return { st, toasts: await readToastsSince(page, from) };
  }, (x) => {
    const ownedNow = (x?.st?.owned ?? []).filter((o) => !defId || o.def === defId);
    return (x?.st?.live ?? []).some((v) => ownedNow.some((o) => o.uid === v.uid)) || (x?.toasts ?? []).some((t) => /没有可召唤|离目标太远|现在无法操作/.test(t));
  }, { label: "summon-owned", timeoutMs, pollMs: 300 });
  const st = waited.value?.st ?? (await readTreeVehicle(page));
  const toasts = waited.value?.toasts ?? (await readToastsSince(page, from));
  const ownedNow = (st.owned || []).filter((o) => !defId || o.def === defId);
  const live = (st.live || []).find((v) => ownedNow.some((o) => o.uid === v.uid)) ?? null;
  if (!live) return { ok: false, reason: `summon-no-live(option=${pick.id} toasts=${toasts.slice(-3).join("|")})`, target, menu, toasts };
  return { ok: true, uid: live.uid, live, via: `terminal-${pick.id}`, target, menu, toasts };
}

export { readVehicleHud } from "./g2-dev-g2-05.mjs";
