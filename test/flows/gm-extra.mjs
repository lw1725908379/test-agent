/**
 * gm-extra：GM 能力的**完整封装层**（补齐 `flows/gm.mjs` 未覆盖的服务端命令），供后续 batch 直接调用。
 *
 * 产品事实（源码实读，`D:\codes\redname` @ 47d35716ec，2026-12-16）：
 *   - 管理端点只有 5 个：`economy.gm.apply` / `economy.gm.coins` / `economy.gm.estate` / `player.gm.years` / `scene.sim.apply`
 *     （`src/backend/remote/gm.ts:36`）；客户端 `GmBackend` 只封装了其中一部分（`src/core/backend/ports.ts:175-197`）。
 *   - `scene.sim.apply` 支持的 sim 命令（`game/server/gamesvr/room.ts:6509-6527` + `mapSimCommand` 6583-6621）：
 *     teleport / heal / spawn_enemy / set_clock / self_damage / player_state / identity / set_sex / noclip /
 *     miami_population / ai_strength / ai_tune / ai_control / player_flags / trigger_raid / clear_spray /
 *     set_wanted / remove_item。
 *   - 关键参数与校验：
 *     - `set_clock`：`hours ∈ (0, 24]`（room.ts:5764-5771）——**只有小时级，没有秒级测试时钟**。
 *     - `noclip`：`on:boolean`，可选 `lease_seconds ∈ [1,3600]`（5633-5652）。
 *     - `spawn_enemy`：`{clear:true}` 清场；否则 `role`（默认 hostile）+ `count`（1..20，单批上限 4、场内上限 8）（5744-5763）。
 *     - `ai_tune`：`{reset:true}` / `{apply:{...}}` / `{id,value}`（5787-5805）。
 *     - `ai_control`：`{action:'state'|'freeze'|'event', id, state?, pin?, on?, name?:'damaged'|'shot'}`（5945-5983）。
 *     - `player_flags`：`free_building` / `free_research` / `infinite_ammo`（off|bag|mag），一次性写入（5818-5868）。
 *     - `trigger_raid`：需 `plot`（默认取 seat 的 homes.plotId），`offline_result` 由 Economy 结算、本端拒绝（5925-5943）。
 *     - `clear_spray`：仅 settlement 场景；需 `spray_id` / `author_openid` / `all:true` 之一（6025-6074）。
 *     - `player_state`：`normal|downed|dead`（5605-5613 → `tools.playerState`，`core/systems/tools.ts:1013-1053`）。
 *   - `economy.gm.apply` 命令（`mapEconomyGmCommand` room.ts:6549-6580 + 校验 6452-6506）：
 *     cash / cash_big / deposit / give(`target_id`+`count`) / weapon(`target_id`) / vehicle(`target_id`) /
 *     base_deeds(`count`=1..3) / base_furniture(`target_id`，不接受 count) / camp_kit(`target_id`=camp1..3[:recipes|:retry|:only:<id>])；
 *     **kit / heist / raidkit / max_gear 是固定清单命令，服务端直接拒绝**，须由调用方按 GM 目录展开为 items（6500-6503）。
 *   - `economy.gm.estate` 动作（remote gm.ts:241-244）：`GM_ESTATE_ACTION_KIND_CLEAR_PLAYER` / `PREPARE_RENTALS` /
 *     `RENT_PLOT`(tier) / `TRIGGER_RAID`。
 *   - `economy.gm.coins`：`{amount}`（remote gm.ts:234）；`player.gm.years`：`{delta_years}`（remote gm.ts:238）。
 *   - 未知 `runCommand` id 返回「该调试命令请前往 Admin 管理台『玩法 GM』执行」（remote gm.ts:254）。
 *
 * 约束：
 *   - 全部封装都走 `flows/gm.mjs#gmAdmin`（联机经 `g.backend.gm.adminCall` → Admin 鉴权 + 审计）。
 *   - **GM 只做 setup/恢复**：不得用 GM 制造被测断言值；`toggleGod`/`free_building`/`infinite_ammo` 等会污染判定，用后必须归一并回读。
 *   - 所有写操作返回 `{ ok, data, error }`；`ok:true` 只代表管理端点受理，**必须回读产品状态**确认生效。
 */
import { gmAdmin, gmAvailable, gmCapabilities } from "./gm.mjs";

/** `scene.sim.apply` 支持的命令与参数（room.ts:6509-6527）。 */
export const GM_SIM_COMMANDS = Object.freeze({
  teleport: { params: "{ x, z, y? }", note: "落点必须走 tpToPoint 校验" },
  heal: { params: "{ god?: 'toggle'|boolean }", note: "无 god 参数 = 回满 HP；god 开关会污染判定" },
  spawn_enemy: { params: "{ role?, count? } | { clear:true }", note: "单批上限 4、场内上限 8" },
  set_clock: { params: "{ hours }", note: "hours ∈ (0,24]；无秒级测试时钟" },
  self_damage: { params: "{ amount } | { kill:true }", note: "amount ∈ (0,9999]" },
  player_state: { params: "{ state: normal|downed|dead }", note: "仅 setup/恢复" },
  identity: { params: "{ to: civilian|criminal|police }", note: "切 civilian 会清 wanted" },
  set_sex: { params: "{ sex: male|female }", note: "" },
  noclip: { params: "{ on:boolean, lease_seconds? }", note: "lease ∈ [1,3600]" },
  miami_population: { params: "{ group: ambient|bots, enabled:boolean }", note: "" },
  ai_strength: { params: "{ level }", note: "" },
  ai_tune: { params: "{ reset:true } | { apply:{...} } | { id, value }", note: "" },
  ai_control: { params: "{ action: state|freeze|event, id, state?, pin?, on?, name?: damaged|shot }", note: "id 为角色 id" },
  player_flags: { params: "{ free_building?, free_research?, infinite_ammo? }", note: "一次性写入；会污染判定" },
  trigger_raid: { params: "{ plot? }", note: "offline_result 由 Economy 结算，本端拒绝" },
  clear_spray: { params: "{ spray_id? | author_openid? | all:true }", note: "仅 settlement 场景" },
  set_wanted: { params: "{ level } | { most_wanted:boolean }", note: "level ∈ [0, WANTED_POINTS.max]" },
  remove_item: { params: "{ item_id?, count?, all?, clear_all?, include_equip? }", note: "clear_all 不清现金" },
});

/** `economy.gm.apply` 可用命令与参数（room.ts:6452-6506, 6549-6580）。 */
export const GM_ECONOMY_COMMANDS = Object.freeze({
  cash: { params: "{ count? }", note: "现金" },
  cash_big: { params: "{ count? }", note: "存款/大额" },
  deposit: { params: "{ count? }", note: "开户并存款" },
  give: { params: "{ target_id, count }", note: "发物品；可能进 pending_inbox" },
  weapon: { params: "{ target_id }", note: "发并装备武器" },
  vehicle: { params: "{ target_id }", note: "刷车（默认禁止）" },
  base_deeds: { params: "{ count: 1|2|3 }", note: "地契 + 据点契" },
  base_furniture: { params: "{ target_id }", note: "不接受 count" },
  camp_kit: { params: "{ target_id: camp1..3[:recipes|:retry|:only:<id>], count? }", note: "" },
  kit: { params: "—", note: "固定清单命令，服务端拒绝，须展开为 items" },
  heist: { params: "—", note: "同上" },
  raidkit: { params: "—", note: "同上" },
  max_gear: { params: "—", note: "同上（用 grantSupply('maxGear')）" },
});

/** `economy.gm.estate` 动作（remote gm.ts:241-244）。 */
export const GM_ESTATE_ACTIONS = Object.freeze({
  CLEAR_PLAYER: "GM_ESTATE_ACTION_KIND_CLEAR_PLAYER",
  PREPARE_RENTALS: "GM_ESTATE_ACTION_KIND_PREPARE_RENTALS",
  RENT_PLOT: "GM_ESTATE_ACTION_KIND_RENT_PLOT",
  TRIGGER_RAID: "GM_ESTATE_ACTION_KIND_TRIGGER_RAID",
});

/** 通用 sim 命令：`gmSim(page, "set_clock", { hours: 1 })`。 */
export async function gmSim(page, command, params = {}) {
  return gmAdmin(page, "scene.sim.apply", { command: `SIM_COMMAND_KIND_${String(command).toUpperCase()}`, params });
}

/** 通用经济命令：`gmEconomy(page, "give", { target_id: "medkit", count: 1 })`。 */
export async function gmEconomy(page, command, extra = {}) {
  return gmAdmin(page, "economy.gm.apply", { command: `GM_COMMAND_KIND_${String(command).toUpperCase()}`, ...extra });
}

/** 通用地产动作：`gmEstate(page, GM_ESTATE_ACTIONS.RENT_PLOT, { tier: 1 })`。 */
export async function gmEstate(page, action, extra = {}) {
  return gmAdmin(page, "economy.gm.estate", { action, ...extra });
}

/** R-Coin：`gmCoins(page, 5000)`。 */
export async function gmCoins(page, amount) {
  return gmAdmin(page, "economy.gm.coins", { amount });
}

/** 红名热度：`gmYears(page, 100)`。 */
export async function gmYears(page, deltaYears) {
  return gmAdmin(page, "player.gm.years", { delta_years: deltaYears });
}

/** 强制角色状态（setup/恢复）：normal | downed | dead。 */
export async function gmPlayerState(page, state) {
  if (!["normal", "downed", "dead"].includes(state)) return { ok: false, data: null, error: `bad-state:${state}` };
  return gmSim(page, "player_state", { state });
}

/** 场景时钟 +hours（(0,24]）。 */
export async function gmSetClock(page, hours) {
  const h = Number(hours);
  if (!Number.isFinite(h) || h <= 0 || h > 24) return { ok: false, data: null, error: "hours must be in (0,24]" };
  return gmSim(page, "set_clock", { hours: h });
}

/** 穿墙移动开关（可选租约秒数）。 */
export async function gmNoclip(page, on, { leaseSeconds } = {}) {
  const params = { on: Boolean(on) };
  if (leaseSeconds !== undefined) params.lease_seconds = Number(leaseSeconds);
  return gmSim(page, "noclip", params);
}

/** AI 参数：单点 / 批量 / 复位。 */
export async function gmAiTune(page, opts = {}) {
  if (opts.reset === true) return gmSim(page, "ai_tune", { reset: true });
  if (opts.apply && typeof opts.apply === "object") return gmSim(page, "ai_tune", { apply: opts.apply });
  if (!opts.id || !Number.isFinite(Number(opts.value))) return { ok: false, data: null, error: "ai_tune requires reset/apply or id+value" };
  return gmSim(page, "ai_tune", { id: String(opts.id), value: Number(opts.value) });
}

/** AI 控制：state / freeze / event。 */
export async function gmAiControl(page, { action, id, state, pin, on, name } = {}) {
  if (!["state", "freeze", "event"].includes(action)) return { ok: false, data: null, error: "ai_control action must be state|freeze|event" };
  if (!Number.isInteger(Number(id)) || Number(id) <= 0) return { ok: false, data: null, error: "ai_control requires positive integer id" };
  const params = { action, id: Number(id) };
  if (action === "state") { if (state !== undefined) params.state = String(state); if (pin !== undefined) params.pin = Boolean(pin); }
  if (action === "freeze") { if (typeof on !== "boolean") return { ok: false, data: null, error: "freeze requires boolean on" }; params.on = on; }
  if (action === "event") { if (!["damaged", "shot"].includes(name)) return { ok: false, data: null, error: "event name must be damaged|shot" }; params.name = name; }
  return gmSim(page, "ai_control", params);
}

/** 玩家调试开关（一次性写入）：free_building / free_research / infinite_ammo。 */
export async function gmPlayerFlags(page, flags = {}) {
  const params = {};
  if (flags.freeBuilding !== undefined) params.free_building = Boolean(flags.freeBuilding);
  if (flags.freeResearch !== undefined) params.free_research = Boolean(flags.freeResearch);
  if (flags.infiniteAmmo !== undefined) params.infinite_ammo = String(flags.infiniteAmmo);
  if (!Object.keys(params).length) return { ok: false, data: null, error: "no flags provided" };
  return gmSim(page, "player_flags", params);
}

/** 触发基地突袭（live）。plot 缺省取当前 seat 的家园地块。 */
export async function gmTriggerRaid(page, { plot } = {}) {
  return gmSim(page, "trigger_raid", plot ? { plot: String(plot) } : {});
}

/** 清除聚落涂鸦（仅 settlement 场景）。 */
export async function gmClearSpray(page, { sprayId, authorOpenid, all } = {}) {
  const params = {};
  if (sprayId) params.spray_id = String(sprayId);
  if (authorOpenid) params.author_openid = String(authorOpenid);
  if (all === true) params.all = true;
  if (!Object.keys(params).length) return { ok: false, data: null, error: "clear_spray requires spray_id / author_openid / all" };
  return gmSim(page, "clear_spray", params);
}

/**
 * 只读：当前玩家调试开关与服务端写入的权威值（用于 setup/恢复后的回读校验）。
 * 返回 `{ ok, freeBuilding, freeResearch, infiniteAmmo, noclipUntil, locTime }`。
 */
export async function readPlayerDebugFlags(page) {
  return page.evaluate(() => {
    const g = window.__game ?? null;
    const p = g?.p ?? null;
    const pl = g?.loc?.player ?? null;
    return {
      ok: Boolean(p),
      freeBuilding: p?.freeBuilding === true,
      freeResearch: p?.freeResearch === true,
      infiniteAmmo: p?.infiniteAmmo ?? null,
      noclipUntil: pl?.noclipUntil === undefined ? null : Number(pl.noclipUntil),
      locTime: g?.loc ? Number(g.loc.time ?? 0) : null,
    };
  }).catch((err) => ({ ok: false, error: String(err?.message ?? err).slice(0, 160) }));
}

/**
 * 只读能力矩阵：客户端 GM 方法 + 权限 + 本文件支持的 sim/economy/estate 命令清单。
 * 用于 setup 前判断「这个能力在当前环境是否可用」，避免盲发请求。
 */
export async function gmCapabilityMatrix(page) {
  const base = await gmAvailable(page).catch(() => ({ available: false, remote: false, hasServer: false, methods: [] }));
  const caps = base.available ? await gmCapabilities(page).catch(() => ({ ok: false, data: null })) : { ok: false, data: null };
  return {
    ok: Boolean(base.available),
    remote: base.remote,
    hasServer: base.hasServer,
    clientMethods: base.methods ?? [],
    permissions: caps?.ok ? (caps.data?.permissions ?? []) : [],
    scope: caps?.ok ? (caps.data?.scope ?? null) : null,
    simCommands: Object.keys(GM_SIM_COMMANDS),
    economyCommands: Object.keys(GM_ECONOMY_COMMANDS),
    estateActions: Object.values(GM_ESTATE_ACTIONS),
    notes: [
      "kit / heist / raidkit / max_gear 需展开为 items，服务端直接拒绝固定清单命令",
      "set_clock 只有小时级；setCityTimer 联机不可用",
      "未知 runCommand id 需走 Admin 管理台",
    ],
  };
}
