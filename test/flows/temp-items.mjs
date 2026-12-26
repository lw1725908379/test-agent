/**
 * temp-items：GM / 产品路径发放的「临时物品」必须在用例结束时销毁，避免污染后续用例。
 *
 * 产品事实（源码实读）：
 *   - GM 后端只有 `giveItem`，**没有 removeItem**（core/backend/ports.ts:145-160）→「GM 发、GM 收」不可行。
 *   - 产品自己的销毁命令是 `player.dropItem`（core/systems/player.ts:994 → dropChecked → dropInvItem），
 *     带 `expected` 栈校验防误删；背包菜单「丢弃」走的也是它（ui/panels/inventory.ts:348）。
 *   - 联机背包是**服务端异步同步**：命令返回后 `g.p.inv` 不会立刻变 → 必须轮询确认。
 *
 * 成熟做法：Arrange-Act-Assert + **保证执行的 teardown**（xUnit IDisposable / JUnit @AfterEach /
 * pytest yield fixture / Testcontainers per-test 资源销毁）。本仓库把 teardown 挂在 fixture 的 afterEach，
 * 用例只登记「我新增了什么」，由 fixture 统一回收。
 */
import fs from "node:fs";
import path from "node:path";
import { gmGiveItem } from "./gm.mjs";
import { auditFile } from "../instance-paths.mjs";

const CLEANUP_LOG = auditFile("cleanup.jsonl");
/** 审计（供 fixtures 记录钩子执行）。 */
export function audit(ev, extra = {}) {
  try {
    fs.mkdirSync(path.dirname(CLEANUP_LOG), { recursive: true });
    fs.appendFileSync(CLEANUP_LOG, JSON.stringify({ at: new Date().toISOString(), ev, ...extra }) + "\n");
  } catch { /* 审计失败不影响跑测 */ }
}
import { findOpenSpot } from "./open-spot.mjs";
import { tpToPoint } from "./start.mjs";

/**
 * 挪到隔离点：离「所有会被后续用例用到的锚点」足够远，开阔可站。
 *
 * 为什么：产品的「丢弃」会在**脚下生成一个可搜索的遗落物**（dropInvItem →
 * g.finance.request({kind:"drop_item"}) / spawnDrop，drops.ts:105），
 * 它是运行时交互物 `kind:"drop", shape:"pickup"`（drops.ts:137），交互半径取默认
 * `CFG.interactRange = 2.2`（core/config.ts:25），落点还会吸附到最近可行走点（最多偏 3m）。
 * 一旦落在后续用例的落点/门前/交互物旁 → 自动弹世界菜单、吞按键、污染「最近交互物」判据。
 *
 * 锚点（**实时读运行时**，不是静态 def.inter）：
 *   1) 当前角色位置
 *   2) `def.spawns.*` 所有进入点（各用例 TP 的落点）
 *   3) `loc.inter` 全部运行时交互物（排除 kind==="drop" 自身）
 *   4) `loc.doors` 每扇门的中心 + 两侧站位环（门用例站 `center ± n*(halfThick+1.0)`）
 *
 * 门槛：minDist(spot → 任一锚点) ≥ 30m，依次降级 15m / 10m；都不满足则**不销毁**（返回 reason）。
 * 注意 findOpenSpot 的 near-inter 只看 `def.inter`，看不到遗落物，所以这里单独做锚点距离门禁。
 */
export async function moveToIsolatedSpot(page, { candidates = 5, minClearance = 6, safe = 12 } = {}) {
  const anchors = await page.evaluate(() => {
    const g = window.__game;
    const l = g?.loc;
    const pl = l?.player;
    const out = [];
    const push = (kind, x, z) => {
      const nx = Number(x);
      const nz = Number(z);
      if (Number.isFinite(nx) && Number.isFinite(nz)) out.push({ kind, x: nx, z: nz });
    };
    if (pl) push("player", pl.x, pl.z);
    for (const [key, arr] of Object.entries(l?.def?.spawns ?? {})) {
      for (const s of arr ?? []) push(`spawn:${key}`, s?.x, s?.z);
    }
    for (const it of l?.inter ?? []) {
      if (!it || it.kind === "drop") continue;
      push(`inter:${it.kind}`, it.x, it.z);
    }
    // 门只取中心（两侧站位环太密，会淹没候选）
    for (const d of l?.doors?.values?.() ?? []) {
      const s = d?.solid;
      if (!s) continue;
      push("door", (s.x0 + s.x1) / 2, (s.z0 + s.z1) / 2);
    }
    return out;
  }).catch(() => []);
  if (!anchors.length) return { ok: false, reason: "no-anchors" };
  const cur = anchors.find((a) => a.kind === "player") ?? null;

  // 先拿若干候选（互相间隔 15m），再按「到锚点的最小距离」评分取最优
  const picks = [];
  const exclude = cur ? [{ x: cur.x, z: cur.z, r: 25 }] : [];
  for (let i = 0; i < candidates; i += 1) {
    const spot = await findOpenSpot(page, { minClearance, exclude, maxCandidates: 80 });
    if (!spot.ok) break;
    picks.push(spot.point);
    exclude.push({ x: spot.point.x, z: spot.point.z, r: 15 });
  }
  if (!picks.length) return { ok: false, reason: "no-open-spot", anchors: anchors.length };

  // 优先排除「正好是某进入点」的候选（别人 TP 过去会立刻踩到遗落物）；排空了再用原候选
  const spawnPts = anchors.filter((a) => String(a.kind).startsWith("spawn:"));
  const awayFromSpawn = picks.filter((p) => spawnPts.every((a) => Math.hypot(a.x - p.x, a.z - p.z) > 8));
  const usable = awayFromSpawn.length ? awayFromSpawn : picks;

  const scored = usable.map((p) => {
    let best = Number.POSITIVE_INFINITY;
    let who = null;
    for (const a of anchors) {
      const d = Math.hypot(a.x - p.x, a.z - p.z);
      if (d < best) { best = d; who = a.kind; }
    }
    return { point: p, dist: +best.toFixed(1), nearest: who };
  }).sort((a, b) => b.dist - a.dist);
  const best = scored[0];

  const tp = await tpToPoint(page, best.point, { tolX: 2.5, tolZ: 3, tolY: 1.6 });
  if (!tp.ok) return { ok: false, reason: `tp:${tp.reason ?? "fail"}`, anchors: anchors.length, scored: scored.slice(0, 3) };
  return {
    ok: true,
    point: best.point,
    from: cur,
    minAnchor: { dist: best.dist, who: best.nearest },
    needsSceneReset: best.dist < safe, // 离锚点不够远 → 建议下一组前切场景清场
    anchors: anchors.length,
    candidates: scored.length,
    top: scored.slice(0, 3),
  };
}

/**
 * 销毁后复核：找最新遗落物，量它到锚点的最小距离。
 * 供调用方判断「是否需要切场景清场」（遗落物随 Location 重建消失）。
 */
export async function verifyDropIsolation(page, { safe = 10 } = {}) {
  return page.evaluate((minSafe) => {
    const g = window.__game;
    const l = g?.loc;
    if (!l) return { ok: false, reason: "no-scene" };
    const drops = (l.inter ?? []).filter((it) => it && it.kind === "drop");
    if (!drops.length) return { ok: true, drops: 0 };
    const last = drops[drops.length - 1];
    const anchors = [];
    // 不把玩家自己算锚点：遗落物就掉在玩家脚下，player 距离恒 0，会把所有清理误判为「未隔离」
    for (const arr of Object.values(l.def?.spawns ?? {})) {
      for (const s of arr ?? []) anchors.push({ kind: "spawn", x: Number(s?.x), z: Number(s?.z) });
    }
    for (const it of l.inter ?? []) {
      if (!it || it.kind === "drop") continue;
      anchors.push({ kind: it.kind, x: Number(it.x), z: Number(it.z) });
    }
    for (const d of l.doors?.values?.() ?? []) {
      const s = d?.solid;
      if (s) anchors.push({ kind: "door", x: (s.x0 + s.x1) / 2, z: (s.z0 + s.z1) / 2 });
    }
    let best = Infinity;
    let who = null;
    for (const a of anchors) {
      if (!Number.isFinite(a.x) || !Number.isFinite(a.z)) continue;
      const d = Math.hypot(a.x - last.x, a.z - last.z);
      if (d < best) { best = d; who = a.kind; }
    }
    return { ok: best >= minSafe, drops: drops.length, dist: +best.toFixed(1), nearest: who, needsSceneReset: best < minSafe };
  }, safe).catch((e) => ({ ok: false, reason: `eval-error: ${String(e?.message ?? e).slice(0, 60)}` }));
}

/** 读当前背包计数（联机优先服务端副本 g.p.inv；g.profile.inv 是本地 profile，联机可能不含 GM 发放，实测踩过）。 */
export async function readInvCounts(page) {
  return page.evaluate(() => {
    const g = window.__game;
    const slots = g?.p?.inv?.slots ?? g?.profile?.inv?.slots ?? [];
    const counts = {};
    for (const s of slots) {
      if (!s?.id) continue;
      counts[s.id] = (counts[s.id] ?? 0) + (Number(s.n) || 0);
    }
    return counts;
  }).catch(() => ({}));
}

/** 轮询到该物品计数满足条件（>= 或 <=）；返回最后一次计数。 */
export async function waitInvCount(page, itemId, cmp, target, { timeoutMs = 6_000, pollMs = 250 } = {}) {
  const started = Date.now();
  let last = (await readInvCounts(page))[itemId] ?? 0;
  while (Date.now() - started < timeoutMs) {
    if (cmp === ">=" ? last >= target : last <= target) return { ok: true, count: last, ms: Date.now() - started };
    await page.waitForTimeout(pollMs);
    last = (await readInvCounts(page))[itemId] ?? 0;
  }
  return { ok: false, count: last, ms: Date.now() - started };
}

/**
 * 通过产品命令销毁指定物品（可指定数量），Node 侧轮询到计数真正下降。
 * 返回 { ok, removed, left, errors }。
 */
export async function discardItemByCommand(page, itemId, { count = Number.POSITIVE_INFINITY, timeoutMs = 8_000 } = {}) {
  const start = (await readInvCounts(page))[itemId] ?? 0;
  const want = Number.isFinite(count) ? Math.min(count, start) : start;
  const target = Math.max(0, start - want);
  if (want <= 0) return { ok: true, removed: 0, left: start, errors: [] };

  const errors = [];
  const started = Date.now();
  let last = start;
  while (Date.now() - started < timeoutMs && last > target) {
    const r = await page.evaluate((id) => {
      const g = window.__game?.link?.g ?? window.__game;
      if (!g?.act) return { ok: false, reason: "no-act" };
      const slots = g.p?.inv?.slots ?? [];
      const index = slots.findIndex((s) => s?.id === id);
      if (index < 0) return { ok: false, reason: "not-in-inv" };
      const err = g.act("player.dropItem", { index, expected: { ...slots[index] } });
      return { ok: !err, err: err ? String(err) : null };
    }, itemId).catch((e) => ({ ok: false, reason: `eval-error: ${String(e?.message ?? e).slice(0, 60)}` }));
    if (!r.ok) { errors.push(r.err ?? r.reason ?? "drop-failed"); break; }
    await page.waitForTimeout(350);
    last = (await readInvCounts(page))[itemId] ?? 0;
  }
  return { ok: last <= target, removed: start - last, left: last, errors: errors.slice(0, 3) };
}

/** 登记 teardown（由 fixtures.mjs 的 afterEach 统一执行）。 */
/** 待执行的 teardown 队列（workers=1、串行跑测，模块级队列安全且不依赖 testInfo 身份）。 */
// 队列挂 globalThis：spec 与 fixtures 可能解析到不同大小写路径 → 模块双实例，模块级变量不共享
const CLEANUP_KEY = "__rnCleanupQueue";
function cleanupQueue() {
  if (!Array.isArray(globalThis[CLEANUP_KEY])) globalThis[CLEANUP_KEY] = [];
  return globalThis[CLEANUP_KEY];
}

export function registerCleanup(fn) {
  if (typeof fn === "function") { cleanupQueue().push(fn); audit("register", { pending: cleanupQueue().length }); }
}

/** 执行并清空登记的 teardown（fixture 调用）。 */
export async function runCleanups() {
  const list = cleanupQueue().splice(0).reverse();
  audit("run", { pending: list.length });
  const out = [];
  for (const fn of list) {
    try {
      out.push(await fn());
    } catch (e) {
      out.push({ ok: false, error: String(e?.message ?? e).slice(0, 100) });
    }
  }
  return out;
}

/**
 * 登记「整包快照」清理：teardown 时把**本次新增的所有物品**（任意 id）按增量丢弃。
 * 适合一次用例里可能发多种物品的场景（如 ROW-114 逐门试钥匙）。
 */
export async function registerInventorySnapshotCleanup(page) {
  const before = await readInvCounts(page);
  registerCleanup(async () => {
    const after = await readInvCounts(page);
    const addedIds = Object.keys(after).filter((id) => (after[id] ?? 0) > (before[id] ?? 0));
    if (!addedIds.length) return { ok: true, skipped: "nothing-added" };
    // 销毁会产生「遗落物」交互物：先挪到隔离点，避免污染下一条的最近交互/菜单判据
    const moved = await moveToIsolatedSpot(page);
    const results = [];
    for (const id of addedIds) {
      const delta = (after[id] ?? 0) - (before[id] ?? 0);
      const r = await discardItemByCommand(page, id, { count: delta });
      results.push({ id, delta, ...r });
    }
    const drop = await verifyDropIsolation(page, { safe: 10 });
    return {
      ok: results.every((r) => r.ok !== false),
      isolated: moved,
      drop,
      needsSceneReset: moved.ok !== true || drop.needsSceneReset === true,
      results: results.map((r) => `${r.id}+${r.delta}:${r.ok ? "ok" : "miss"}`),
    };
  });
  return before;
}

export async function registerInventoryCleanup(page, itemId) {
  const before = (await readInvCounts(page))[itemId] ?? 0;
  registerCleanup(async () => {
    const now = (await readInvCounts(page))[itemId] ?? 0;
    const added = Math.max(0, now - before);
    if (added <= 0) return { ok: true, itemId, added: 0, skipped: "nothing-added" };
    const moved = await moveToIsolatedSpot(page);
    const r = await discardItemByCommand(page, itemId, { count: added });
    const drop = await verifyDropIsolation(page, { safe: 10 });
    return { ...r, itemId, added, before, isolated: moved, drop, needsSceneReset: moved.ok !== true || drop.needsSceneReset === true };
  });
  return before;
}
