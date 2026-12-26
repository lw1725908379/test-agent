/**
 * resource-budget：无新 GM 接口时，一次性资源（门 / 容器）的预算统计与消费登记。
 *
 * 产品事实（2026-12-13 源码实读）：
 *   - 门锁不在场景快照（`SharedScene` 无 doors），Location 构造时 `unlocked: !d.lock`（location.ts:830,929）
 *     → 房间存活期内解锁持久，Location 重建才复位；ROW-114 每跑一次消耗一扇 RoomKey 门。
 *   - 容器揭示进度存服务端世界存档 `sys.city.reveals[key]`（city/lootSession.ts），打开即推进、重开不重扫
 *     → 客户端读不到（广播被剥成 `{}`），也没有 GM 重置；ROW-121 每开一个容器就消耗一个。
 *   - 因此在不加 GM 的前提下，只能用「预算 + 消费登记」避免同一资源被反复挑中。
 *
 * 登记文件：recording/reports/resource-consumed.json（recording/ 已被 .gitignore 忽略）。
 * 命名空间含 realm:epoch:locId：prison reset / 新一轮（epoch 变）后旧登记自动失效。
 */
import fs from "node:fs";
import path from "node:path";
import { auditFile } from "../instance-paths.mjs";

// 一次性资源台账必须按实例隔离：共用会让不同账号互相「借用」预算，判读串味。
const FILE = auditFile("resource-consumed.json");

function readAll() {
  try {
    const j = JSON.parse(fs.readFileSync(FILE, "utf8"));
    return j && typeof j === "object" ? j : {};
  } catch {
    return {};
  }
}

function writeAll(all) {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(all, null, 2));
  } catch { /* 登记失败不改变用例结论 */ }
}

/** 读当前 realm/epoch/loc，生成登记键（realm:epoch:locId:kind:id）。 */
export async function registryKey(page, kind, id) {
  const scope = await page.evaluate(() => {
    const g = window.__game;
    return {
      realm: g?.realm?.realm ?? null,
      epoch: g?.realm?.epoch ?? null,
      loc: g?.loc?.def?.id ?? null,
    };
  }).catch(() => null);
  if (!scope) return null;
  return `${scope.realm ?? "?"}:${scope.epoch ?? "?"}:${scope.loc ?? "?"}:${kind}:${id}`;
}

export function isConsumed(key) {
  if (!key) return false;
  return Boolean(readAll()[key]);
}

export function markConsumed(key, meta = {}) {
  if (!key) return;
  const all = readAll();
  all[key] = { at: new Date().toISOString(), ...meta };
  writeAll(all);
}

export function listConsumed(prefix = "") {
  const all = readAll();
  return Object.entries(all)
    .filter(([k]) => k.startsWith(prefix))
    .map(([k, v]) => ({ key: k, ...v }));
}

/**
 * 只读预算：当前场景还锁着的 RoomKey / ordinary 门、容器总数。
 * 注意：容器「是否已揭示」客户端读不到（服务端存档），只能靠消费登记；这里只给总量。
 */
export async function readResourceBudget(page) {
  return page.evaluate(() => {
    const loc = window.__game?.loc;
    if (!loc) return null;
    const doors = [...(loc.doors?.values?.() ?? [])];
    const lockedRoomKey = doors.filter((d) => String(d.lock ?? "").startsWith("RoomKey") && d.unlocked === false).length;
    const lockedOrdinary = doors.filter((d) => String(d.lock ?? "") === "ordinary" && d.unlocked === false).length;
    const containers = (loc.inter ?? []).filter((i) => i.kind === "city_container" && !i.hidden && i.enabled !== false);
    return {
      locId: loc.def?.id ?? null,
      doors: doors.length,
      lockedRoomKey,
      lockedOrdinary,
      containers: containers.length,
    };
  }).catch(() => null);
}
