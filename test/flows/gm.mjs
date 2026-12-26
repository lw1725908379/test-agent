/**
 * gm：统一 GM setup 入口（**联机必须走管理端点 `g.backend.gm.*`**）。
 *
 * 背景（2026-12-10 实测事故，见 docs/redname-workflow/经验与迭代.md）：
 *   联机（`g.remote && g.hasServer`）下用**客户端命令** `g.act("tools.*")` 不生效——
 *   服务端白名单不放行，`g.act` 返回 `null` 只代表「已发送」。实测：
 *     `g.act("tools.identity",{to:"civilian"})` → identity 仍 criminal；
 *     `g.backend.gm.switchIdentity("civilian")` → `{ok:true}` 且 identity→civilian。
 *   自伤同理：`g.act("tools.selfDamage",{amount})` → vitDrop=0；`g.backend.gm.selfDamage` 生效。
 *   源码：`backend/remote/gm.ts:124-130`（scene.sim.apply / SIM_COMMAND_KIND_IDENTITY / _SELF_DAMAGE）；
 *         `core/systems/tools.ts:650` 注释「联机下不开放…服务端白名单也不放行」。
 *
 * 因此：**所有 GM setup 统一走 `g.backend.gm.*`**（remote→管理端点；local→本地 backend 内部转 `g.act`），
 * 本地/联机都成立。**不要**在 spec/flow 里再写 `g.act("tools.*")` 做 GM setup。
 *
 * 边界（rn-gm）：GM 只做 setup（身份 / 传送 / 读档 / 发物品 / 自伤），不做被测动作；
 *   禁 GM 物品（刷车 / 发枪 / 发道具 / 给钱）除非该用例职责或用户明确授权；
 *   传送一律走 `start.tpToPoint` / `stand.resolveStand`（落点强校验），不要用 GM teleport 裸传。
 *
 * ── 2026-12-11 接口探测（客户端源码 + rn-test 线上 bundle/实例实测）────────────────
 * backend 实例：`window.__game.backend.gm`（RemoteGmBackend），own 属性 `{g, transport, resuming}`；
 * 返回统一 `BackendResult`：`{ ok:boolean, data:T|null, error:string|null }`。
 * 权限（capabilities 实测）：enabled=true，scope=`world/<realm>`，permissions 含
 *   `scene.sim.apply` / `economy.gm.apply` / `world.clock.read|write` / `clan.*` / `client.issue.report`，
 *   `allowGameSlotWrites=true`、`globalEconomy=true`。
 *
 * | 方法 | 管理端点 / 命令 | 参数 | 说明 |
 * |---|---|---|---|
 * | capabilities(realmId?) | gm.capabilities（只读） | realmId? | 权限/作用域，写操作前先探 |
 * | runCommand(id) | economy.gm.apply / scene.sim.apply / economy.gm.coins / player.gm.years / economy.gm.estate | GM_RUN_COMMANDS 里的 id | GM 面板命令目录，见常量 |
 * | grantSupply(kit, req) | economy.gm.apply（CAMP_KIT / MAX_GEAR） | kit=maxGear\|camp1..3 | 物资回执 |
 * | giveItem(id,n) | economy.gm.apply / GM_COMMAND_KIND_GIVE | 1..99 | 发物品（setup，需授权） |
 * | equipWeapon(id) | GM_COMMAND_KIND_WEAPON | 武器 id | 发并装备 |
 * | spawnVehicle(id) | GM_COMMAND_KIND_VEHICLE | 载具 id | 刷车（默认禁止） |
 * | grantFurniture(id) | GM_COMMAND_KIND_BASE_FURNITURE | 家具 id | 据点家具 |
 * | teleport(x,z,y?) | scene.sim.apply / SIM_COMMAND_KIND_TELEPORT | 游戏坐标 | 用 start.tpToPoint 校验落点 |
 * | selfDamage({amount,kill}) | SIM_COMMAND_KIND_SELF_DAMAGE | amount / kill | 掉血/击杀 |
 * | switchIdentity(to) | SIM_COMMAND_KIND_IDENTITY | civilian\|criminal\|police | 红名 setup |
 * | setSex(sex) | SIM_COMMAND_KIND_SET_SEX | male\|female | 改性别 |
 * | toggleGod() | SIM_COMMAND_KIND_HEAL（god=toggle） | - | 锁血无敌开关 |
 * | spawnBots(role,n) / clearBots() | SIM_COMMAND_KIND_SPAWN_ENEMY | role / clear | 刷/清敌人 |
 * | setMiamiPopulation(group,on) | SIM_COMMAND_KIND_MIAMI_POPULATION | ambient\|bots | 城市人口 |
 * | setAiStrength(level) | SIM_COMMAND_KIND_AI_STRENGTH | 档位字符串 | AI 强度 |
 * | setInfiniteAmmo(mode) | SIM_COMMAND_KIND_PLAYER_FLAGS | off\|bag\|mag | 无限弹药（持久） |
 * | adminCall(action,payload) | 任意管理端点（基础通道） | 见各端点 | 「重置剧情」这类服务端新增动作走这里 |
 *
 * **重置剧情**：客户端 GM 实例/线上 bundle（197 个 chunk）里都没有 resetStory 方法，
 * 重置剧情：服务端 Admin 动作 `gm.guide.reset`（管理后台 `rn-admin-test.zaohua.top/api/admin/...`；
 * 游戏 origin 无此路由）。`gmResetStory` 走 Node 侧 `admin-api`（同客户端账号登录），
 * 参数 `mode`（GUIDE_RESET_MODES：lenny/prison/skipAll/none）与 `clear_research_tree`。
 */
import { adminCall as adminApiCall, adminGuideReset } from "./admin-api.mjs";
import { readGameSession, sessionAudit } from "./session.mjs";
import { loadEnv } from "../env.mjs";
import { leaveScene, waitLobbyReady, mapUrlOf, travelGo } from "./travel.mjs";
import { tpToPoint } from "./start.mjs";
import { faceTarget } from "./stand.mjs";
import { pollUntil } from "./poll.mjs";
import { proxyAvailable, looksLikeGmPermissionError, proxyGmCall, proxyAdminCall } from "./gm-proxy.mjs";

export const GM_METHODS = [
  "capabilities", "resumePending", "grantSupply", "runCommand",
  "giveItem", "equipWeapon", "spawnVehicle", "grantFurniture",
  "teleport", "selfDamage", "switchIdentity", "setSex", "toggleGod",
  "spawnBots", "clearBots", "setMiamiPopulation", "setAiStrength", "setInfiniteAmmo",
  "removeItem", "setWanted",
  "adminCall",
];

/** `g.backend.gm.runCommand` 的命令目录（产品 `core/systems/tools.ts` GM_COMMANDS，2026-12-11 核对）。 */
export const GM_RUN_COMMANDS = Object.freeze([
  { id: "base_max_bag", label: "发放超大运动包", group: "据点" },
  { id: "base_enter_map", label: "直接进入全局地图", group: "据点" },
  { id: "base_prepare_rentals", label: "准备1–3级租地测试据点", group: "据点" },
  { id: "base_clear_estate", label: "清除角色据点、地皮和房屋", group: "据点" },
  { id: "base_unlock_all", label: "一键解锁所有建筑", group: "据点" },
  { id: "base_deeds_1", label: "解锁1级地块契和据点契", group: "据点" },
  { id: "base_deeds_2", label: "解锁2级地块契和据点契", group: "据点" },
  { id: "base_deeds_3", label: "解锁3级地块契和据点契", group: "据点" },
  { id: "cash_10k", label: "现金 +$10,000", group: "钱" },
  { id: "cash", label: "现金 +$100,000", group: "钱" },
  { id: "cash_big", label: "现金 +$5,000,000", group: "钱" },
  { id: "deposit", label: "开户并存款 +$500,000", group: "钱" },
  { id: "bcoin", label: "R-Coin +5,000", group: "钱" },
  { id: "years", label: "红名热度 +100 点", group: "进度" },
  { id: "free_research", label: "研究不消耗现金（开关）", group: "进度" },
  { id: "tree", label: "解锁全部黑市货源", group: "进度" },
  { id: "kit", label: "发一套作案装备", group: "进度" },
  { id: "heist", label: "发大劫案门票", group: "进度" },
  { id: "raidkit", label: "发抄家与基地物资", group: "进度" },
  { id: "rent1", label: "租一块一级区的地", group: "世界" },
  { id: "rent3", label: "租一块星光半岛的地", group: "世界" },
  { id: "raid", label: "立刻触发一次基地突袭", group: "世界" },
  { id: "hostile", label: "在面前刷一个敌人", group: "世界" },
  { id: "god", label: "无敌锁血（开关）", group: "世界" },
  { id: "heal", label: "回满生命", group: "世界" },
  { id: "h1", label: "时钟 +1 小时", group: "时间" },
  { id: "h12", label: "时钟 +12 小时", group: "时间" },
  { id: "d1", label: "时钟 +1 天", group: "时间" },
  { id: "eve", label: "跳到七日收网前 30 分钟", group: "时间" },
]);

/**
 * 服务端 Admin 动作登记（客户端没有对应方法的新接口放这里）。
 * 2026-12-11 确认「重置剧情」= Admin 动作 `gm.guide.reset`（管理后台
 * `rn-admin-test.zaohua.top/api/admin/gm.guide.reset`；游戏 origin 无此路由）。
 */
export const GM_ADMIN_ACTIONS = {
  resetStory: process.env.RN_GM_RESET_STORY_ACTION || "gm.guide.reset",
};

/** `gm.guide.reset` 的 mode 枚举（产品 Admin 前端原样）。 */
export const GUIDE_RESET_MODES = Object.freeze({
  lenny: "ADMIN_GM_GUIDE_MODE_RESET_LENNY",     // 重置到「和莱尼谈谈」（推荐；保留越狱状态与州归属）
  prison: "ADMIN_GM_GUIDE_MODE_RESET_PRISON",   // 彻底重置回新手监狱（Lobby 档案也复位）
  skipAll: "ADMIN_GM_GUIDE_MODE_SKIP_ALL",      // 跳过全部引导
  none: "ADMIN_GM_GUIDE_MODE_UNSPECIFIED",      // 不修改主线目标（仅执行勾选项）
});

/** 探测 GM backend 是否可用 + 联机状态 + 可用方法。 */
export async function gmAvailable(page) {
  return page.evaluate((methods) => {
    const g = window.__game;
    const gm = g?.backend?.gm ?? g?.link?.g?.backend?.gm ?? null;
    return {
      available: Boolean(gm),
      remote: Boolean(g?.remote),
      hasServer: Boolean(g?.hasServer),
      methods: gm ? methods.filter((m) => typeof gm[m] === "function") : [],
    };
  }, GM_METHODS).catch(() => ({ available: false, remote: false, hasServer: false, methods: [] }));
}

/** 详细探测：方法 + 权限 + 作用域 + 是否具备写权限（只读）。 */
export async function gmProbe(page) {
  const base = await gmAvailable(page);
  if (!base.available) return { ...base, caps: null };
  const caps = await gmCapabilities(page);
  const perms = caps.ok ? (caps.data?.permissions ?? []) : [];
  return {
    ...base,
    caps,
    scope: caps.data?.scope ?? null,
    permissions: perms,
    canSceneSim: perms.includes("scene.sim.apply") || caps.data?.enabled === true,
    canEconomy: perms.includes("economy.gm.apply"),
    canClock: perms.includes("world.clock.write"),
    allowGameSlotWrites: caps.data?.allowGameSlotWrites ?? null,
    globalEconomy: caps.data?.globalEconomy ?? null,
  };
}

/** 统一调用 `g.backend.gm.<method>(...args)`，归一为 { ok, data, error }。 */
async function call(page, method, args) {
  const res = await page.evaluate(async ({ m, a }) => {
    const gm = window.__game?.backend?.gm ?? window.__game?.link?.g?.backend?.gm;
    if (!gm || typeof gm[m] !== "function") return { ok: false, data: null, error: `no-gm-${m}` };
    const r = await gm[m](...a);
    return { ok: Boolean(r?.ok), data: r?.data ?? null, error: r?.error ?? null };
  }, { m: method, a: args }).catch((err) => ({ ok: false, data: null, error: String(err?.message ?? err).slice(0, 160) }));
  if (res?.ok) return res;
  if (looksLikeGmPermissionError(res?.error) && proxyAvailable()) {
    const pr = await proxyGmCall(page, method, args).catch((e) => ({ ok: false, data: null, error: String(e?.message ?? e).slice(0, 160) }));
    if (pr?.ok) return pr;
    return { ...res, error: String(res?.error ?? "gm-failed") + " | proxy:" + String(pr?.error ?? "unknown"), via: "operator-admin-failed" };
  }
  return res;
}

/** 通用调用（仅用于本文件尚未封装的新方法；返回同样归一）。 */
export async function gmCall(page, method, args = []) {
  return call(page, method, args);
}

/** GM 权限（只读）。返回 { ok, data:{enabled,permissions,scope,allowGameSlotWrites,globalEconomy}, error }。 */
export async function gmCapabilities(page, realmId) {
  return page.evaluate(async (realm) => {
    const gm = window.__game?.backend?.gm;
    if (!gm || typeof gm.capabilities !== "function") return { ok: false, data: null, error: "no-gm-capabilities" };
    const res = realm === undefined ? await gm.capabilities() : await gm.capabilities(realm);
    return { ok: Boolean(res?.ok), data: res?.data ?? null, error: res?.error ?? null };
  }, realmId).catch((err) => ({ ok: false, data: null, error: String(err?.message ?? err).slice(0, 160) }));
}

/** GM 切换身份（civilian | criminal | police）。联机走 scene.sim.apply / SIM_COMMAND_KIND_IDENTITY。 */
export async function gmIdentity(page, to) {
  return call(page, "switchIdentity", [to]);
}

/**
 * GM 设置城内通缉等级（setup/cleanup only；不得用于制造断言中的通缉上升）。
 * 联机走 scene.sim.apply / SIM_COMMAND_KIND_SET_WANTED（服务端 tools.setWanted→gmSetWanted）：
 *   opts = { level: 0..3 } 或 { mostWanted: boolean }；level:0 只写 run.wanted/ch.wanted=0 并重置衰减，
 *   不改身份(不会切 criminal)/points/位置/背包/警报；调用方须回读 run.wanted 校验。
 */
export async function gmSetWanted(page, opts = {}) {
  return call(page, "setWanted", [opts]);
}

/** GM 自伤（amount 或 kill）。联机走 scene.sim.apply / SIM_COMMAND_KIND_SELF_DAMAGE。 */
export async function gmSelfDamage(page, { amount, kill } = {}) {
  return call(page, "selfDamage", [{ amount, kill }]);
}

/**
 * GM 回满生命（HP+）。联机走 scene.sim.apply / SIM_COMMAND_KIND_HEAL（服务端 room.ts:4492 `ch.hp=ch.maxHp`）。
 * 只回 HP，不恢复护甲；没有「设置任意 HP」的 GM（要更低血量只能用 selfDamage 再扣）。
 */
export async function gmHeal(page) {
  return call(page, "runCommand", ["heal"]);
}

/** GM 发物品（**仅 setup**；是否允许取决于用例职责 / 用户授权）。 */
/** 只读：客户端背包物品总数（服务端副本优先 g.p.inv）。 */
export async function gmReadInvCount(page, itemId) {
  return page.evaluate((wantId) => {
    const slots = window.__game?.p?.inv?.slots ?? [];
    let total = 0;
    for (let i = 0; i < slots.length; i += 1) {
      const stack = slots[i];
      if (stack && stack.id === wantId) total += Number(stack.n) || 0;
    }
    return total;
  }, itemId).catch(() => -1);
}

/**
 * 用例职责是「验证持有某物品时的动作」时，用 GM 补齐到 minCount（缺多少补多少），
 * 返回 before/granted/after；调用方 finally 必须调 gmCleanupItemToBaseline 销毁 GM 增量。
 */
export async function gmEnsureItemCount(page, itemId, minCount = 1, { timeoutMs = 100_000 } = {}) {
  const before = await gmReadInvCount(page, itemId);
  if (before < 0) return { ok: false, reason: "state-unavailable", itemId, before, granted: 0, after: before };
  const target = Math.max(0, Number(minCount) || 0);
  if (before >= target) {
    return { ok: true, reason: null, itemId, before, after: before, granted: 0, phase: "already" };
  }
  const need = target - before;
  const give = await gmGiveItemWithClaim(page, itemId, need, { timeoutMs })
    .catch((e) => ({ ok: false, reason: String(e?.message ?? e), phase: "throw" }));
  const after = await gmReadInvCount(page, itemId);
  if (!give?.ok) {
    return { ok: false, reason: `give:${give?.reason ?? give?.phase ?? "failed"}`, itemId, before, after, granted: need, give, phase: give?.phase ?? null };
  }
  return {
    ok: after >= target,
    reason: after >= target ? null : `count-not-met(${after}<${target})`,
    itemId, before, after, granted: need, give, phase: give.phase ?? null,
  };
}

/**
 * 销毁 GM 补给的道具并回读收敛到用例前基线：
 * - 当前 > 基线：gmRemoveItem 移除多出的数量（含道具被消耗后的情况自动按差值收敛）；
 * - 当前 < 基线（消耗了账号原有道具）：用 GM 补回基线数量，避免污染账号。
 */
export async function gmCleanupItemToBaseline(page, itemId, baseline, { timeoutMs = 12_000 } = {}) {
  const want = Number.isFinite(Number(baseline)) && Number(baseline) >= 0 ? Number(baseline) : 0;
  let current = await gmReadInvCount(page, itemId);
  const actions = [];
  if (current < 0) return { ok: false, reason: "state-unavailable", itemId, before: want, after: current, actions };
  if (current > want) {
    const excess = current - want;
    const rm = await gmRemoveItem(page, { itemId, count: excess }, { retries: 2, retryMs: 700 })
      .catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    actions.push({ action: `gm.removeItem(${itemId},${excess})`, ok: rm?.ok === true, error: rm?.error ?? null });
    const waited = await pollUntil(() => gmReadInvCount(page, itemId), (n) => n >= 0 && n <= want, {
      timeoutMs, pollMs: 200, label: `item-cleanup-${itemId}`,
    });
    current = waited.value ?? waited.last ?? await gmReadInvCount(page, itemId);
    if (!waited.ok) return { ok: false, reason: `cleanup-not-converged(${current}>${want})`, itemId, before: want, after: current, actions };
  } else if (current < want) {
    const diff = want - current;
    const give = await gmGiveItemWithClaim(page, itemId, diff, { timeoutMs }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    actions.push({ action: `gm.giveItemWithClaim(${itemId},${diff})`, ok: give?.ok === true, phase: give?.phase ?? null, reason: give?.reason ?? null });
    const waited = await pollUntil(() => gmReadInvCount(page, itemId), (n) => n >= want, {
      timeoutMs, pollMs: 200, label: `item-restore-${itemId}`,
    });
    current = waited.value ?? waited.last ?? await gmReadInvCount(page, itemId);
    if (!waited.ok) return { ok: false, reason: `restore-not-converged(${current}<${want})`, itemId, before: want, after: current, actions };
  }
  return { ok: current === want, reason: current === want ? null : `count-mismatch(${current}!==${want})`, itemId, before: want, after: current, actions };
}

/** 只读：无敌锁血开关（用于测试隔离时记录并恢复，避免污染账号）；兼容 window.__game 与 link.g 两种承载。 */
export async function gmReadGodState(page) {
  return page.evaluate(() => {
    const root = window.__game;
    const g = root?.link?.g ?? root;
    const p = g?.p ?? root?.p ?? null;
    const ch = g?.loc?.player ?? root?.loc?.player ?? null;
    return Boolean(p?.godMode === true || ch?.godMode === true);
  }).catch(() => null);
}
/**
 * GM 发物品并确保落袋（自动处理「待领快递柜」）。
 * 新版服务端会把 GM 物品投递到 pending_inbox（toast「已投递至待领快递柜，进入场景后自动签收」），
 * 只有重新进入一次场景（房间 admission）才自动签收。流程：
 *   give → 等 ~2s → 没落袋则 leaveScene(scene.quit) → 回州地图 → travel.go 回当前场景 → 等落袋。
 */
/** 离场重进原场景签收待领快递柜，并确保回到步行态（重进常以载具驾驶位生成）。 */
export async function reenterSceneForClaim(page, { locId = null, timeoutMs = 60_000 } = {}) {
  const info = await page.evaluate(() => {
    return {
      locId: window.__game?.loc?.def?.id ?? null,
      realm: String(window.__game?.realm?.realm ?? ""),
      epoch: Number(window.__game?.realm?.epoch ?? 0) || null,
    };
  }).catch(() => ({ locId: null, realm: "", epoch: null }));
  const targetLoc = locId ?? info.locId;
  if (!targetLoc) return { ok: false, reason: "no-loc" };
  const lv = await leaveScene(page, { timeoutMs: 20_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!lv.ok) return { ok: false, reason: `leave:${lv.reason ?? "failed"}` };
  await page.goto(mapUrlOf(page.url(), { realm: info.realm || null, epoch: info.epoch }), { waitUntil: "domcontentloaded" }).catch(() => undefined);
  const lobby = await waitLobbyReady(page, { timeoutMs: 20_000 });
  if (!lobby.ok) return { ok: false, reason: `map:${lobby.reason ?? "not-ready"}` };
  const tg = await travelGo(page, targetLoc, { timeoutMs }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!tg.ok) return { ok: false, reason: `travel:${tg.reason ?? "failed"}` };
  const onFoot = await import("./on-foot.mjs").then((m) => m.ensureOnFoot(page)).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!onFoot.ok) return { ok: false, reason: `on-foot:${onFoot.reason ?? "still-in-vehicle"}`, onFoot };
  const t0 = Date.now();
  let loaded = false;
  while (Date.now() - t0 < 12_000) {
    const st = await page.evaluate(() => {
      return {
        loc: window.__game?.loc?.def?.id ?? null,
        loading: window.__game?.link?.downstream?.loading ?? null,
      };
    }).catch(() => null);
    if (st?.loc === targetLoc && st.loading === false) { loaded = true; break; }
    await page.waitForTimeout(400);
  }
  return { ok: true, locId: targetLoc, loaded, onFoot };
}

/**
 * GM 发物品并确保落袋（服务端经济动作是「待领快递柜 → 进入场景自动签收」，且同时只允许一个 pending：
 * 已有 pending 时后续 give/remove 会返回 20011「当前不能执行这项经济操作」）。
 * 流程：give → 等直落 → 未落则离场重进签收；若 give 被 20011 挡住，先离场重进清 pending 再重试 give。
 */
export async function gmGiveItemWithClaim(page, itemId, count = 1, { timeoutMs = 100_000 } = {}) {
  const read = () => page.evaluate((wantId) => {
    const slots = window.__game?.p?.inv?.slots ?? [];
    let total = 0;
    for (let i = 0; i < slots.length; i += 1) {
      const stack = slots[i];
      if (stack && stack.id === wantId) total += Number(stack.n) || 0;
    }
    return total;
  }, itemId).catch(() => -1);
  const before = await read();
  const wantTotal = before + count;
  let give = await gmGiveItem(page, itemId, count);
  const walletBusy = (r) => !r?.ok && /当前不能执行这项经济操作|wallet\.action_rejected/.test(String(r?.error ?? ""));
  let flushedFirst = false;
  if (walletBusy(give)) {
    const fl = await reenterSceneForClaim(page, { timeoutMs: 60_000 });
    flushedFirst = true;
    if (!fl.ok) return { ok: false, phase: "flush", reason: fl.reason ?? "flush-failed", give, before };
    const mid = await read();
    const remain = wantTotal - mid;
    if (remain <= 0) return { ok: true, phase: "claimed-after-flush", give, before, after: mid };
    give = await gmGiveItem(page, itemId, remain);
    if (!give.ok) return { ok: false, phase: "give-retry", reason: give.error ?? "give-failed", give, before };
  }
  if (!give.ok) return { ok: false, phase: "give", reason: give.error ?? "give-failed", give, before };
  for (let i = 0; i < 4; i += 1) {
    await page.waitForTimeout(500);
    const now = await read();
    if (now >= wantTotal) return { ok: true, phase: flushedFirst ? "direct-after-flush" : "direct", give, before, after: now };
  }
  const fl = await reenterSceneForClaim(page, { timeoutMs: 60_000 });
  if (!fl.ok) return { ok: false, phase: "reenter", reason: fl.reason ?? "reenter-failed", give, before };
  const t0 = Date.now();
  let now = before;
  while (Date.now() - t0 < Math.min(timeoutMs, 45_000)) {
    await page.waitForTimeout(600);
    now = await read();
    if (now >= wantTotal) return { ok: true, phase: "claimed-after-reenter", give, before, after: now, locId: fl.locId, loaded: fl.loaded };
  }
  return { ok: false, phase: "not-landed", reason: "item-not-claimed-after-reenter", give, before, after: now };
}

/**
 * GM 删除/回收背包物品（联机 scene.sim.apply SIM_COMMAND_KIND_REMOVE_ITEM）。
 * opts: { itemId?, count?, all?, clearAll?, includeEquip? }；clearAll 清背包+主副武器，保留腰包/背包装备（容量不变）。
 * 第三参 { retries, retryMs } 仅对经济锁 20011 重试（默认 0 次，不改变普通调用行为）；清理路径可传 2 次兜底。
 */
export async function gmRemoveItem(page, opts = {}, { retries = 0, retryMs = 700 } = {}) {
  const once = async () => {
    const res = await page.evaluate(async (cfg) => {
      const g = window.__game;
      const gm = g?.backend?.gm ?? g?.link?.g?.backend?.gm;
      if (!gm?.removeItem) return { ok: false, error: "no-gm-removeItem" };
      const r = await gm.removeItem(cfg).then((x) => x, (e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 160) }));
      return { ok: Boolean(r?.ok), data: r?.data ?? null, error: r?.error ?? null };
    }, opts).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 120) }));
    if (res?.ok) return res;
    if (looksLikeGmPermissionError(res?.error) && proxyAvailable()) {
      const pr = await proxyGmCall(page, "removeItem", [opts]).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 160) }));
      if (pr?.ok) return pr;
    }
    return res;
  };
  let result = await once();
  for (let i = 0; i < retries && result?.ok !== true && /20011|wallet\.action_rejected|当前不能执行这项经济操作/.test(String(result?.error ?? "")); i += 1) {
    await page.waitForTimeout(retryMs);
    const next = await once();
    result = { ...next, attempts: (result.attempts ?? 1) + 1, previousError: result.error ?? null };
  }
  return result;
}

/**
 * 批量 GM 发物品并确保落袋（pending_inbox 快递柜 → 一次 leave/resume/travel 回场景签收，只往返一次）。
 * 返回 { ok, phase: direct|claimed-after-reenter|claimed-loading-slow|..., gives, before, after, missing }。
 */
export async function gmGiveItemsWithClaim(page, ids, { countEach = 1, timeoutMs = 100_000 } = {}) {
  const list = [...new Set(ids)];
  const readCounts = () => page.evaluate(() => {
    const slots = window.__game?.p?.inv?.slots ?? [];
    const out = {};
    for (const s of slots) if (s && s.id) out[s.id] = (out[s.id] ?? 0) + (Number(s.n) || 0);
    return out;
  }).catch(() => null);
  const before = (await readCounts()) ?? {};
  const gives = [];
  for (const id of list) {
    const r = await gmGiveItem(page, id, countEach);
    gives.push({ id, ok: Boolean(r?.ok), data: r?.data ?? null, error: r?.error ?? null });
  }
  const missingOf = (cur) => list.filter((id) => (cur?.[id] ?? 0) < (before[id] ?? 0) + countEach);
  for (let i = 0; i < 5; i += 1) {
    await page.waitForTimeout(500);
    const cur = await readCounts();
    if (!missingOf(cur).length) return { ok: true, phase: "direct", gives, before, after: cur, missing: [] };
  }
  const info = await page.evaluate(() => {
    return {
      locId: window.__game?.loc?.def?.id ?? null,
      realm: String(window.__game?.realm?.realm ?? ""),
      epoch: Number(window.__game?.realm?.epoch ?? 0) || null,
    };
  }).catch(() => ({ locId: null, realm: "", epoch: null }));
  if (!info.locId) {
    const cur = await readCounts();
    return { ok: false, phase: "not-in-scene", reason: "no-loc-to-reenter", gives, before, after: cur, missing: missingOf(cur) };
  }
  const lv = await leaveScene(page, { timeoutMs: 20_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!lv.ok) return { ok: false, phase: "leave", reason: lv.reason ?? "leave-failed", gives, before };
  await page.goto(mapUrlOf(page.url(), { realm: info.realm || null, epoch: info.epoch }), { waitUntil: "domcontentloaded" }).catch(() => undefined);
  const lobby = await waitLobbyReady(page, { timeoutMs: 20_000 });
  if (!lobby.ok) return { ok: false, phase: "map", reason: lobby.reason ?? "map-not-ready", gives, before };
  const tg = await travelGo(page, info.locId, { timeoutMs: 60_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!tg.ok) return { ok: false, phase: "travel", reason: tg.reason ?? "travel-failed", gives, before };
  // 重新进场景后必须再归一「在车上」：账号 vehicleUid 指向的车会让服务端把角色直接生成在驾驶位
  // （server/gamesvr/room.ts:2212），而车内会阻断后续 GM 经济操作（「当前不能执行这项经济操作」），
  // 导致物品签收与回收都失败。on-foot.mjs 注明「每次进场景后都要跑」。
  // 用动态 import 规避 on-foot.mjs → gm.mjs 的静态循环依赖。
  const onFoot = await import("./on-foot.mjs").then((m) => m.ensureOnFoot(page)).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!onFoot.ok) {
    return { ok: false, phase: "on-foot", reason: onFoot.reason ?? "still-in-vehicle", gives, before, onFoot };
  }
  const t0 = Date.now();
  let cur = null;
  let loaded = false;
  while (Date.now() - t0 < timeoutMs) {
    await page.waitForTimeout(600);
    const st = await page.evaluate(() => {
      return { loading: window.__game?.link?.downstream?.loading ?? null, loc: window.__game?.loc?.def?.id ?? null };
    }).catch(() => null);
    if (st?.loc === info.locId && st?.loading === false) loaded = true;
    cur = await readCounts();
    if (!missingOf(cur).length && loaded) return { ok: true, phase: "claimed-after-reenter", gives, before, after: cur, locId: info.locId, missing: [] };
  }
  if (cur && !missingOf(cur).length) return { ok: true, phase: "claimed-loading-slow", gives, before, after: cur, locId: info.locId, loaded, missing: [] };
  return { ok: false, phase: "not-landed", reason: "items-not-claimed", gives, before, after: cur, missing: missingOf(cur) };
}

export async function gmGiveItem(page, itemId, count = 1) {
  return call(page, "giveItem", [itemId, count]);
}

/** GM 装备武器（**仅动作有效性用例**）。 */
export async function gmEquipWeapon(page, weaponId) {
  return call(page, "equipWeapon", [weaponId]);
}

/** 只读：当前是否持枪 / 当前武器 / 武器槽（用于“没枪就发一把”的分支与清理校验）。 */
export async function gmWeaponState(page) {
  return page.evaluate(() => {
    const p = window.__game?.loc?.player;
    if (!p) return { ok: false, reason: "no-player" };
    const weapons = (p.weapons ?? []).map((w) => (w ? { id: w.id ?? null, ammo: Number(w.ammo ?? 0) } : null));
    const active = Number.isInteger(p.active) ? p.active : -1;
    const activeWeapon = active >= 0 ? weapons[active]?.id ?? null : null;
    return {
      ok: true,
      // 有枪 ≠ 已装备：active=-1 时角色是空手（实测收枪后 weapons 仍在但 active=-1，开火基线取不到锁）
      armed: weapons.some(Boolean),
      equipped: Boolean(activeWeapon),
      active,
      activeWeapon,
      weapons,
    };
  }).catch((err) => ({ ok: false, reason: String(err?.message ?? err).slice(0, 120) }));
}

/**
 * 保障“已装备武器”：没有武器 → GM 发一把；有武器但 active=-1（收枪/未装备）→ 重新 equip。
 * 依据：ROW-051 开火基线需要真的能开火（指针锁 + lastShotT 推进），仅有枪不够。
 * 返回 { ok, granted, before, after, weaponId, equip }；granted=true 表示本次是 GM 发的，调用方负责清理。
 */
export async function gmEnsureWeapon(page, { weaponId = "dp9_mk1", timeoutMs = 15_000, pollMs = 500 } = {}) {
  const before = await gmWeaponState(page);
  if (!before.ok) return { ok: false, granted: false, reason: before.reason ?? "no-player", before, after: before };
  if (before.equipped) return { ok: true, granted: false, before, after: before, weaponId: before.activeWeapon };
  const grant = !before.armed; // 有枪但没装备时只需要 equip，不需要再发一把
  const equip = await gmEquipWeapon(page, weaponId);
  const t0 = Date.now();
  let after = before;
  while (Date.now() - t0 < timeoutMs) {
    await page.waitForTimeout(pollMs);
    after = await gmWeaponState(page);
    if (after.equipped) return { ok: true, granted: grant, before, after, weaponId, equip };
  }
  return { ok: false, granted: grant, reason: "weapon-not-equipped", before, after, weaponId, equip };
}

/**
 * 清理 GM 发的武器（**仅当 gmEnsureWeapon.granted=true 时调用**）。
 * 产品侧没有“删除物品”的 GM/Admin 接口（GM_COMMAND_KIND_* 只有 GIVE/WEAPON，无 REMOVE），
 * 这里按 core `takeItem` 的语义清本地权威镜像（`g.p.inv.slots` + 武器槽 + `bus.emit("inv")`），
 * 并回读校验；若服务端后续同步又恢复，会在日志/annotation 里体现，不静默。
 */
export async function gmRemoveWeapon(page, weaponId) {
  // 新 GM（2026-12-14 产品更新，pulled 59a12e479d）：gm.removeItem({itemId, includeEquip:true}) 远程走 scene.sim.apply
  // SIM_COMMAND_KIND_REMOVE_ITEM，直接删服务端背包/装备（旧结论「产品没有删除物品接口」已过期）；失败/不可用时回退本地 best-effort 清理。
  const api = await page.evaluate(async (id) => {
    const gm = window.__game?.backend?.gm ?? window.__game?.link?.g?.backend?.gm;
    if (!gm?.removeItem) return { ok: false, reason: "no-gm-removeItem" };
    const r = await gm.removeItem({ itemId: id, includeEquip: true }).then((x) => x, (e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 120) }));
    return { ok: Boolean(r?.ok), data: r?.data ?? null, error: r?.error ?? null };
  }, weaponId).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 100) }));
  const res = await page.evaluate((id) => {
    const g = window.__game;
    const inv = g?.p?.inv;
    const out = { ok: false, bagRemoved: 0, socketRemoved: 0, weaponsBefore: null, weaponsAfter: null, reason: null };
    if (!inv || !Array.isArray(inv.slots)) { out.reason = "no-inv"; return out; }
    const p = g?.loc?.player;
    out.weaponsBefore = (p?.weapons ?? []).map((w) => (w ? w.id : null));
    // GM_COMMAND_KIND_WEAPON 发的枪在武器槽（p.weapons），不一定进背包；两处都清
    for (let i = 0; i < inv.slots.length; i += 1) {
      const s = inv.slots[i];
      if (s && s.id === id) { out.bagRemoved += Number(s.n) || 1; inv.slots[i] = null; }
    }
    if (p && Array.isArray(p.weapons)) {
      for (let i = 0; i < p.weapons.length; i += 1) {
        if (p.weapons[i]?.id === id) { p.weapons[i] = null; out.socketRemoved += 1; }
      }
      if (p.active >= 0 && !p.weapons[p.active]) p.active = -1;
    }
    try { g?.bus?.emit?.("inv", {}); } catch { /* ignore */ }
    out.weaponsAfter = (p?.weapons ?? []).map((w) => (w ? w.id : null));
    out.ok = out.bagRemoved > 0 || out.socketRemoved > 0;
    if (!out.ok) out.reason = "not-found";
    return out;
  }, weaponId).catch((err) => ({ ok: false, bagRemoved: 0, socketRemoved: 0, reason: String(err?.message ?? err).slice(0, 120) }));
  const state = await gmWeaponState(page);
  return { ...res, api, armed: state.armed === true, weapons: state.weapons ?? null };
}

/**
 * GM 刷载具（**默认禁止**，仅载具来源用例/明确授权）。
 *
 * 产品 `gmSpawnVehicle` 只会刷在玩家身边（右手边 2.6m 优先），玩家在酒吧露台/人行道时车会
 * 落在奇怪位置。这里先按场景 `loc.def.spawns.vehicle` 车位预计算：
 * - 选未占用、满足产品同口径碰撞检查（车心三圆 r=1.1）的车位；
 * - 反推玩家站位（让产品第一候选“右手边 2.6m”正好命中车位）与朝向；
 * - 单次 `tpToPoint` 到站位 + `faceTarget` 对齐车位 yaw，再调用产品 GM 刷车。
 * 无车位/无可用车位时回退原行为（玩家原地刷车）；返回附带 placement 供日志归因。
 */
export async function gmSpawnVehicle(page, vehicleId) {
  const plan = await page.evaluate(() => {
    const g = window.__game;
    const l = g?.loc;
    const ch = l?.player;
    const gr = l?.grid;
    if (!l || !ch || !gr || ch.vehicle || l.def?.kind === "prison") {
      return { skip: true, reason: !l || !ch ? "no-scene" : (ch?.vehicle ? "player-in-vehicle" : "scene-reject") };
    }
    const slots = Array.isArray(l.def?.spawns?.vehicle) ? l.def.spawns.vehicle : [];
    if (!slots.length) return { skip: true, reason: "no-vehicle-spawns" };
    const vehicles = l.vehicles || [];
    const picked = [];
    for (const s of slots) {
      const sx = Number(s.x);
      const sz = Number(s.z);
      const yaw = Number.isFinite(s.yaw) ? s.yaw : 0;
      if (!Number.isFinite(sx) || !Number.isFinite(sz)) continue;
      let occupied = false;
      for (const v of vehicles) {
        if (Math.hypot(Number(v.x) - sx, Number(v.z) - sz) < 3.2) { occupied = true; break; }
      }
      if (occupied) continue;
      const dx = Math.sin(yaw);
      const dz = Math.cos(yaw);
      const slotY = typeof gr.groundAt === "function"
        ? gr.groundAt(sx, sz)
        : (Number.isFinite(s.y) ? s.y : ch.y);
      if (!Number.isFinite(slotY)) continue;
      const standX = +(sx - Math.cos(yaw) * 2.6).toFixed(2);
      const standZ = +(sz + Math.sin(yaw) * 2.6).toFixed(2);
      const standY = typeof gr.groundAt === "function" ? gr.groundAt(standX, standZ) : slotY;
      if (!Number.isFinite(standY) || Math.abs(standY - slotY) > 0.35) continue;
      const yCheck = l.def?.terrain ? standY : undefined;
      let carBlocked = false;
      for (const off of [-1.3, 0, 1.3]) {
        if (gr.circleBlocked(sx + dx * off, sz + dz * off, 1.1, yCheck)) { carBlocked = true; break; }
      }
      if (carBlocked) continue;
      if (typeof gr.circleBlocked === "function" && gr.circleBlocked(standX, standZ, 0.35, standY)) continue;
      picked.push({
        x: standX,
        y: +standY.toFixed(2),
        z: standZ,
        yaw: +yaw.toFixed(4),
        slot: { x: +sx.toFixed(2), z: +sz.toFixed(2), yaw: +yaw.toFixed(4), y: +slotY.toFixed(2) },
      });
      if (picked.length >= 1) break;
    }
    if (!picked.length) return { skip: true, reason: "no-clear-slot" };
    return { skip: false, candidate: picked[0] };
  }).catch((e) => ({ skip: true, reason: "eval-err", error: String(e?.message ?? e) }));

  if (!plan.skip && plan.candidate) {
    const c = plan.candidate;
    const moved = await tpToPoint(page, { x: c.x, z: c.z, y: c.y }, { tolX: 0.8, tolZ: 0.8, tolY: 0.6 });
    if (moved.ok) {
      await faceTarget(
        page,
        { x: c.x + Math.sin(c.yaw) * 5, z: c.z + Math.cos(c.yaw) * 5 },
        { tolerance: 0.05, maxRounds: 3 },
      ).catch(() => undefined);
      const res = await call(page, "spawnVehicle", [vehicleId]);
      return { ...res, placement: { mode: "vehicle-spawn-slot", candidate: c, moved: moved.ok } };
    }
  }
  return call(page, "spawnVehicle", [vehicleId]);
}

/** GM 发放据点家具。 */
export async function gmGrantFurniture(page, furnitureId) {
  return call(page, "grantFurniture", [furnitureId]);
}

/** GM 发放物资包（maxGear | camp1 | camp2 | camp3）。 */
export async function gmGrantSupply(page, kit, request = {}) {
  return call(page, "grantSupply", [kit, request]);
}

/** GM 传送（**setup**；落点校验优先用 start.tpToPoint）。 */
export async function gmTeleport(page, x, z, y) {
  return call(page, "teleport", y === undefined ? [x, z] : [x, z, y]);
}

/** GM 改性别。 */
export async function gmSetSex(page, sex) {
  return call(page, "setSex", [sex]);
}

/** GM 无敌锁血开关。 */
export async function gmToggleGod(page) {
  return call(page, "toggleGod", []);
}

/** GM 刷敌人 / 清敌人。 */
export async function gmSpawnBots(page, role, count = 1) {
  return call(page, "spawnBots", [role, count]);
}
export async function gmClearBots(page) {
  return call(page, "clearBots", []);
}

/** GM 城市人口（ambient | bots）。 */
export async function gmSetMiamiPopulation(page, group, enabled) {
  return call(page, "setMiamiPopulation", [group, enabled]);
}

/** GM AI 强度档位。 */
export async function gmSetAiStrength(page, level) {
  return call(page, "setAiStrength", [level]);
}

/** GM 无限弹药（off | bag | mag；服务端持久化）。 */
export async function gmSetInfiniteAmmo(page, mode) {
  return call(page, "setInfiniteAmmo", [mode]);
}

/** GM 面板命令（见 `GM_RUN_COMMANDS`）。 */
export async function gmRunCommand(page, id) {
  return call(page, "runCommand", [id]);
}

/**
 * 通用管理端点直通（服务端新增、客户端未封装的动作走这里）。
 * 优先用 backend 的 `adminCall`（自动补 target_openid）；需要只读/自定 write 时退回 transport.adminRpc。
 */
export async function gmAdmin(page, action, payload = {}, { write = true, realmId, epoch, opId } = {}) {
  const res = await page.evaluate(async ({ act, body, wr, rid, ep, oid }) => {
    const gm = window.__game?.backend?.gm;
    const g = window.__game?.link?.g ?? window.__game;
    if (!gm) return { ok: false, data: null, error: "no-gm" };
    try {
      if (wr === true && typeof gm.adminCall === "function") {
        const res = await gm.adminCall(act, body, oid);
        return { ok: Boolean(res?.ok), data: res?.data ?? null, error: res?.error ?? null };
      }
      const t = gm.transport ?? g?.transport;
      if (!t?.adminRpc) return { ok: false, data: null, error: "no-admin-transport" };
      const realm = g?.realm ?? {};
      // 写操作补 target_openid（与 product adminCall 一致）；只读动作不补，protojson 严格解包会拒多余字段。
      const body2 = wr === true ? { ...body, target_openid: realm.openid } : { ...body };
      const res = await t.adminRpc(act, body2, {
        realmId: rid ?? realm.realm, epoch: ep ?? realm.epoch, opId: oid, write: wr,
      });
      return { ok: true, data: res ?? null, error: null };
    } catch (err) {
      return { ok: false, data: null, error: String(err?.message ?? err).slice(0, 200) };
    }
  }, { act: action, body: payload, wr: write, rid: realmId, ep: epoch, oid: opId }).catch((err) => ({ ok: false, data: null, error: String(err?.message ?? err).slice(0, 200) }));
  if (res?.ok) return res;
  if (looksLikeGmPermissionError(res?.error) && proxyAvailable()) {
    const pr = await proxyAdminCall(page, action, payload, { write, realmId, epoch, opId }).catch((e) => ({ ok: false, data: null, error: String(e?.message ?? e).slice(0, 200) }));
    if (pr?.ok) return pr;
    return { ...res, error: String(res?.error ?? "gm-failed") + " | proxy:" + String(pr?.error ?? "unknown"), via: "operator-admin-failed" };
  }
  return res;
}

/**
 * 重置剧情（服务端 Admin action，**初始化测试环境用**）。
 * 客户端没有此方法；action 名由 `RN_GM_RESET_STORY_ACTION` 或参数提供，未配置时不发请求。
 * 返回 { ok, data, error }；成功后建议再 `enterScene(page, locId, { force: true })` 归一场景。
 */
export async function gmResetStory(page, {
  action,
  mode = "lenny",
  clearResearchTree = false,
  openid,
  expectOpenid = null,
  realmId,
  cycleEpoch,
  params = {},
} = {}) {
  const act = action ?? GM_ADMIN_ACTIONS.resetStory;
  const session = page ? await readGameSession(page).catch(() => null) : null;
  const target = openid ?? session?.openid ?? null;
  if (page && !session?.openid) return { ok: false, status: 0, data: null, error: "openid-missing：无法核对当前页面账号，拒绝重置剧情" };
  if (!target) return { ok: false, status: 0, data: null, error: "openid-missing：页面无 __game.realm.openid，请传 openid" };
  if (openid && session?.openid && openid !== session.openid) {
    sessionAudit("reset-refused", { reason: "param-vs-page", param: openid, page: session.openid });
    return { ok: false, status: 0, data: null, error: `openid-mismatch：参数 ${openid} 与页面 ${session.openid} 不一致` };
  }
  const want = expectOpenid || process.env.RN_OPENID?.trim() || loadEnv().RN_OPENID?.trim() || null;
  if (want && target !== want) {
    sessionAudit("reset-refused", { reason: "expect", want, target });
    return { ok: false, status: 0, data: null, error: "openid-mismatch：目标账号与配置不一致" };
  }
  const m = typeof mode === "string" && mode.startsWith("ADMIN_GM_GUIDE_MODE_")
    ? mode
    : (GUIDE_RESET_MODES[mode] ?? GUIDE_RESET_MODES.lenny);
  // 档案范围：realm/epoch 显式传入优先；否则用页面会话（不传则由服务端按档案自动定位）
  const rid = realmId ?? (session?.realm && session.realm !== "intro" ? session.realm : undefined);
  const ep = cycleEpoch ?? (Number(session?.epoch) > 0 ? Number(session.epoch) : null);
  sessionAudit("reset-story", { openid: target, action: act, mode: m, realm: rid ?? null, epoch: ep, clearResearchTree });
  if (act === "gm.guide.reset" && Object.keys(params).length === 0) {
    const r = await adminGuideReset(target, { mode: m, clearResearchTree, realmId: rid, cycleEpoch: ep });
    return { ...r, action: act, mode: m };
  }
  const body = { target_openid: target, ...(m !== GUIDE_RESET_MODES.none ? { mode: m } : {}), ...params };
  if (rid) body.realm_id = rid;
  const r = await adminApiCall(act, body, { op: true, cycleEpoch: ep });
  return { ...r, action: act, mode: body.mode ?? null };
}

/**
 * 重置**本机**进度（等价 GM 面板「重置进度」，仅清 `robrun.online.*` 并刷新；不动服务端存档）。
 * 会丢本机会话令牌，测试环境慎用；默认刷新页面。
 */
export async function gmResetLocalProgress(page, { reload = true } = {}) {
  const r = await page.evaluate(() => {
    let cleared = 0;
    for (const store of [window.localStorage, window.sessionStorage]) {
      for (let i = store.length - 1; i >= 0; i--) {
        const k = store.key(i);
        if (k?.startsWith("robrun.online.")) { store.removeItem(k); cleared++; }
      }
    }
    window.dispatchEvent(new Event("robrun-reset"));
    return { cleared };
  }).catch((err) => ({ cleared: 0, error: String(err?.message ?? err).slice(0, 120) }));
  if (reload) await page.reload({ waitUntil: "domcontentloaded" }).catch(() => undefined);
  return { ...r, reloaded: Boolean(reload) };
}
