/**
 * gm-proxy：临时 GM 代调能力。
 * 当当前页面账号缺少 gm.operator（如隔离实例 rn_qa_212 只有 qa.reporter）时，
 * 用有权限的 Operator 账号登录 Admin API，以 target_openid=当前页面账号 + realm_id/cycle_epoch 代调 GM。
 * 仅由环境变量 RN_ADMIN_USER/RN_ADMIN_PASSWORD（或 RN_GM_OPERATOR_USER/PASSWORD）显式开启；
 * 不打印凭据，不绕过产品业务逻辑（仍走 Admin API 鉴权/审计/业务校验）。
 */
import { adminCall as adminApiCall } from "./admin-api.mjs";

export function proxyAvailable() {
  const u = process.env.RN_ADMIN_USER || process.env.RN_GM_OPERATOR_USER || "";
  const p = process.env.RN_ADMIN_PASSWORD || process.env.RN_GM_OPERATOR_PASSWORD || "";
  return Boolean(u && p);
}

export async function readGmProxyContext(page) {
  return page.evaluate(() => {
    const root = window.__game;
    const g = root?.link?.g ?? root;
    const r = g?.realm ?? root?.realm ?? {};
    const v = root?.link?.view ?? root?.view ?? {};
    const epoch = Number.isFinite(Number(r.epoch)) ? Number(r.epoch) : (Number.isFinite(Number(v.epoch)) ? Number(v.epoch) : 0);
    return {
      openid: r.openid ?? root?.openid ?? v.openid ?? null,
      realm: r.realm ?? v.realm ?? null,
      epoch,
      locId: g?.loc?.def?.id ?? g?.loc?.id ?? null,
      inScene: Boolean(g?.loc),
    };
  }).catch(() => null);
}

const PERM_RE = /权限|permission|10003|写入已关闭|没有这个操作/i;
export function looksLikeGmPermissionError(err) {
  return PERM_RE.test(String(err ?? ""));
}

const ECO_CMDS = {
  cash_10k: { command: "GM_COMMAND_KIND_CASH", count: 10000 },
  cash: { command: "GM_COMMAND_KIND_CASH" },
  cash_big: { command: "GM_COMMAND_KIND_DEPOSIT", count: 5000000 },
  deposit: { command: "GM_COMMAND_KIND_DEPOSIT" },
  kit: { command: "GM_COMMAND_KIND_KIT" },
  heist: { command: "GM_COMMAND_KIND_HEIST" },
  raidkit: { command: "GM_COMMAND_KIND_RAIDKIT" },
  tree: { command: "GM_COMMAND_KIND_TREE" },
  base_deeds_1: { command: "GM_COMMAND_KIND_BASE_DEEDS", count: 1 },
  base_deeds_2: { command: "GM_COMMAND_KIND_BASE_DEEDS", count: 2 },
  base_deeds_3: { command: "GM_COMMAND_KIND_BASE_DEEDS", count: 3 },
};
const CLOCK_HOURS = { h1: 1, h12: 12, d1: 24 };

/** 将游戏侧 gm.<method>(...args) 映射为 Admin API 调用；无法映射返回 null。 */
export function mapGmMethodToAdmin(method, args = []) {
  const sim = (command, params = {}) => ({ action: "scene.sim.apply", body: { command, params }, write: true });
  const eco = (command, extra = {}) => ({ action: "economy.gm.apply", body: { command, ...extra }, write: true });
  switch (method) {
    case "giveItem": return eco("GM_COMMAND_KIND_GIVE", { target_id: args[0], count: args[1] ?? 1 });
    case "equipWeapon": return eco("GM_COMMAND_KIND_WEAPON", { target_id: args[0] });
    case "spawnVehicle": return eco("GM_COMMAND_KIND_VEHICLE", { target_id: args[0] });
    case "grantFurniture": return eco("GM_COMMAND_KIND_BASE_FURNITURE", { target_id: args[0] });
    case "grantSupply": {
      const kit = args[0]; const req = args[1] ?? {};
      const maxGear = kit === "maxGear";
      const suffix = req.retry ? ":retry" : req.only ? `:only:${req.only}` : req.recipes ? ":recipes" : "";
      const count = maxGear ? Number(req.equip === true) : req.retry ? 1 : (req.count ?? 1);
      return eco(maxGear ? "GM_COMMAND_KIND_MAX_GEAR" : "GM_COMMAND_KIND_CAMP_KIT", {
        count,
        ...(maxGear ? {} : { target_id: kit + suffix }),
      });
    }
    case "runCommand": {
      const id = String(args[0] ?? "");
      if (id === "maxGear" || id === "camp1" || id === "camp2" || id === "camp3") return mapGmMethodToAdmin("grantSupply", [id]);
      if (id === "base_max_bag") return eco("GM_COMMAND_KIND_GIVE", { target_id: "bag_legendary", count: 1 });
      if (id === "base_clear_estate") return { action: "economy.gm.estate", body: { action: "GM_ESTATE_ACTION_KIND_CLEAR_PLAYER" }, write: true };
      if (id === "base_prepare_rentals") return { action: "economy.gm.estate", body: { action: "GM_ESTATE_ACTION_KIND_PREPARE_RENTALS" }, write: true };
      if (id === "rent1") return { action: "economy.gm.estate", body: { action: "GM_ESTATE_ACTION_KIND_RENT_PLOT", tier: 1 }, write: true };
      if (id === "rent3") return { action: "economy.gm.estate", body: { action: "GM_ESTATE_ACTION_KIND_RENT_PLOT", tier: 3 }, write: true };
      if (id === "raid") return { action: "economy.gm.estate", body: { action: "GM_ESTATE_ACTION_KIND_TRIGGER_RAID" }, write: true };
      if (id === "base_unlock_all") return sim("SIM_COMMAND_KIND_PLAYER_FLAGS", { free_building: true });
      if (id === "free_research") return sim("SIM_COMMAND_KIND_PLAYER_FLAGS", { free_research: true });
      if (id === "heal") return sim("SIM_COMMAND_KIND_HEAL", {});
      if (id === "god") return mapGmMethodToAdmin("toggleGod", []);
      if (id === "hostile") return mapGmMethodToAdmin("spawnBots", ["hostile", 1]);
      if (CLOCK_HOURS[id] !== undefined) return sim("SIM_COMMAND_KIND_SET_CLOCK", { hours: CLOCK_HOURS[id] });
      if (ECO_CMDS[id]) return eco(ECO_CMDS[id].command, ECO_CMDS[id].count !== undefined ? { count: ECO_CMDS[id].count } : {});
      if (id === "bcoin") return { action: "economy.gm.coins", body: { amount: 5000 }, write: true };
      if (id === "years") return { action: "player.gm.years", body: { delta_years: 100 }, write: true };
      return null;
    }
    case "teleport": {
      const [x, z, y] = args;
      return sim("SIM_COMMAND_KIND_TELEPORT", y === undefined ? { x, z } : { x, y, z });
    }
    case "selfDamage": return sim("SIM_COMMAND_KIND_SELF_DAMAGE", args[0] ?? {});
    case "switchIdentity": return sim("SIM_COMMAND_KIND_IDENTITY", { to: args[0] });
    case "setSex": return sim("SIM_COMMAND_KIND_SET_SEX", { sex: args[0] });
    case "toggleGod": return sim("SIM_COMMAND_KIND_HEAL", { god: "toggle" });
    case "heal": return sim("SIM_COMMAND_KIND_HEAL", {});
    case "spawnBots": return sim("SIM_COMMAND_KIND_SPAWN_ENEMY", { role: args[0], count: args[1] ?? 1 });
    case "clearBots": return sim("SIM_COMMAND_KIND_SPAWN_ENEMY", { clear: true });
    case "setMiamiPopulation": return sim("SIM_COMMAND_KIND_MIAMI_POPULATION", { group: args[0], enabled: args[1] });
    case "setAiStrength": return sim("SIM_COMMAND_KIND_AI_STRENGTH", { level: args[0] });
    case "setInfiniteAmmo": return sim("SIM_COMMAND_KIND_PLAYER_FLAGS", { infinite_ammo: args[0] });
    case "setWanted": {
      const o = args[0] ?? {}; const p = {};
      if (o.mostWanted !== undefined) p.most_wanted = o.mostWanted;
      if (o.level !== undefined) p.level = o.level;
      return sim("SIM_COMMAND_KIND_SET_WANTED", p);
    }
    case "removeItem": {
      const o = args[0] ?? {}; const p = {};
      if (o.clearAll !== undefined) p.clear_all = o.clearAll;
      if (o.includeEquip !== undefined) p.include_equip = o.includeEquip;
      if (o.itemId !== undefined) p.item_id = o.itemId;
      if (o.count !== undefined) p.count = o.count;
      if (o.all !== undefined) p.all = o.all;
      return sim("SIM_COMMAND_KIND_REMOVE_ITEM", p);
    }
    default: return null;
  }
}

/** 用 Operator 账号代调任意 Admin 端点，自动补 target_openid/realm_id（写操作）。 */
export async function proxyAdminCall(page, action, payload = {}, { write = true, realmId, epoch, opId } = {}) {
  if (!proxyAvailable()) return { ok: false, data: null, error: "proxy-unavailable（未配置 RN_ADMIN_USER/PASSWORD 或 RN_GM_OPERATOR_USER/PASSWORD）" };
  const ctx = await readGmProxyContext(page);
  const body = { ...(payload || {}) };
  const needsTarget = write && body.target_openid === undefined && ctx?.openid;
  if (needsTarget) body.target_openid = ctx.openid;
  const needRealm = ["scene.sim.apply", "economy.gm.apply", "economy.gm.estate"].includes(action);
  if (needRealm && body.realm_id === undefined) {
    const rid = realmId ?? ctx?.realm ?? "";
    if (rid !== "" && rid !== null && rid !== undefined) body.realm_id = String(rid);
  }
  const ep = epoch ?? ctx?.epoch ?? null;
  const r = await adminApiCall(action, body, { op: write, cycleEpoch: ep });
  return { ok: Boolean(r?.ok), data: r?.data ?? null, error: r?.ok ? null : (r?.error ?? `admin-http-${r?.status ?? 0}`), via: "operator-admin", status: r?.status ?? null };
}

export async function proxyGmCall(page, method, args = []) {
  const mapped = mapGmMethodToAdmin(method, args);
  if (!mapped) return { ok: false, data: null, error: `proxy-unmapped:${method}` };
  return proxyAdminCall(page, mapped.action, mapped.body, { write: mapped.write });
}

export async function proxyTeleport(page, x, z, y) {
  return proxyGmCall(page, "teleport", y === undefined ? [x, z] : [x, z, y]);
}
