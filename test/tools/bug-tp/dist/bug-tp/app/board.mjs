/**
 * Level Board 拉取后的**纯转换**模块：链接 → 筛选 → { 地区(travel.go 目的地 id), 坐标 }。
 *
 * 口径来源（源码核对）：
 * - 筛选：`redname-site/site/level-board/board.js`（前端筛选，接口 `GET /api/level-board/tasks` 全量返回）。
 *   `verifier` 口径 = `t.verifier || t.createdBy`（服务端 readTasks 已做同样回退）。
 * - 现场链接/坐标文本：`redname/game/src/ui/issueCapture.ts`
 *   `scene = <origin><path>?loc=<locId>&px=&py=&pz=&yaw=`，
 *   `position = "<地点名>(<locId>) · X .. · Y .. · Z .. · 档位.. · vXXXX"`。
 * - travel.go 目的地：`redname/game/src/core/systems/travel.ts`
 *   `roam`(MIAMI_ID) / `motel` / `prison` / 聚落 `st<数字>`（locId=`settlement:st<数字>`）/
 *   销售中心 `outpost_<districtId>`（locId=`district:<districtId>`）。
 */

/** 看板链接 → API 地址 + 筛选条件（与 board.js 的 URL 参数同名）。 */
export function parseBoardLink(raw) {
  const u = new URL(String(raw).trim());
  const m = u.pathname.match(/^(.*?)\/(level-board|bug-report)\/?$/);
  const prefix = m ? m[1] : "";
  const q = u.searchParams;
  return {
    url: u.href,
    origin: u.origin,
    prefix,
    api: `${u.origin}${prefix}/api/level-board/tasks`,
    filters: {
      stage: q.get("stage"),
      module: q.get("module"),
      severity: q.get("severity"),
      category: q.get("category"),
      area: q.get("area"),
      owner: q.get("owner"),
      reporter: q.get("reporter") || q.get("createdBy"),
      verifier: (q.get("verifier") || "").trim() || null,
      iteration: q.get("iteration"),
      q: q.get("q"),
    },
  };
}

const taskVerifier = (t) => String(t?.verifier || t?.createdBy || "").trim();
const effectiveSeverity = (t) => (t?.category !== "Bug" ? "" : (t?.severity || "medium"));
const eqOrEmpty = (filter, value) => (filter === "*" || !filter ? true : filter === "?" ? !value : String(value ?? "") === filter);

/** 与 board.js `matching` 同口径的筛选（未实现的次要字段不参与）。 */
export function filterTasks(tasks, f = {}) {
  const words = String(f.q || "").toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  return (tasks || []).filter((t) => {
    if (f.stage && f.stage !== "*" && t.status !== f.stage) return false;
    if (f.verifier && f.verifier !== "*" && (f.verifier === "?" ? taskVerifier(t) : taskVerifier(t) !== f.verifier)) return false;
    if (!eqOrEmpty(f.owner, t.owner)) return false;
    if (!eqOrEmpty(f.reporter, t.createdBy)) return false;
    if (!eqOrEmpty(f.module, t.module)) return false;
    if (!eqOrEmpty(f.area, t.area)) return false;
    if (f.category && f.category !== "*" && t.category !== f.category) return false;
    if (f.severity && f.severity !== "*" && effectiveSeverity(t) !== f.severity) return false;
    if (f.iteration != null && f.iteration !== "" && f.iteration !== "*") {
      const it = Number(t.iterationId || 0);
      if (f.iteration === "0" ? it !== 0 : it !== Number(f.iteration)) return false;
    }
    if (words.length) {
      const text = [t.title, `#${t.code}`, t.iterationName, t.module, t.platform, t.area, t.building,
        t.owner, t.createdBy, taskVerifier(t), t.summary, t.result, t.tapdUrl].join(" ").toLocaleLowerCase();
      if (!words.every((w) => text.includes(w))) return false;
    }
    return true;
  });
}

/** 场景 locId → travel.go 目的地 id；不支持返回 null。 */
export function locToTravelId(loc) {
  const key = String(loc || "").trim();
  if (!key) return null;
  if (key === "roam" || key === "city") return "roam";
  if (key === "motel" || key === "motel_v1" || key === "motel_v2" || key === "tavern") return "motel";
  if (key === "prison" || key.startsWith("prison_")) return "prison";
  if (key.startsWith("settlement:")) return /^st\d+$/.test(key.slice("settlement:".length)) ? key.slice("settlement:".length) : null;
  if (key.startsWith("district:")) return `outpost_${key.slice("district:".length)}`;
  if (key.startsWith("outpost_")) return key;
  if (/^st\d+$/.test(key)) return key;
  return null;
}

/** 测试人员可读的地图名。 */
export function locDisplayName(loc, fallback = "出发页/未进场景") {
  const id = normalizeLocId(loc);
  if (!id) return fallback;
  if (id === "roam") return "迈阿密海滨特区";
  if (id === "motel") return "火烈鸟礁（旅馆）";
  if (id === "prison") return "红名号";
  if (id.startsWith("settlement:")) return `聚落 ${id.slice("settlement:".length)}`;
  if (id.startsWith("district:")) return `销售中心 ${id.slice("district:".length)}`;
  return id;
}

/** 归一 locId，用于「当前场景是否就是目标场景」比较（聚落/销售中心前缀不同写法等价）。 */
export function normalizeLocId(loc) {
  const key = String(loc || "").trim();
  if (!key) return null;
  if (key === "city" || key === "roam") return "roam";
  if (key.startsWith("motel") || key === "tavern") return "motel";
  if (key === "prison" || key.startsWith("prison_")) return "prison";
  if (key.startsWith("settlement:")) return `settlement:${key.slice("settlement:".length)}`;
  if (key.startsWith("outpost_")) return `district:${key.slice("outpost_".length)}`;
  return key;
}

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** 从现场链接读 loc/px/py/pz/yaw。 */
export function parseSceneLink(scene) {
  if (!scene) return null;
  let u;
  try { u = new URL(String(scene)); } catch { return null; }
  const q = u.searchParams;
  const loc = q.get("loc");
  if (!loc) return null;
  const x = num(q.get("px")), y = num(q.get("py")), z = num(q.get("pz"));
  if (x === null || z === null) return null;
  return { locId: loc, x, y, z, yaw: num(q.get("yaw")) };
}

/** 从坐标文本读 locId 与 X/Y/Z。 */
export function parsePositionText(position) {
  const text = String(position || "");
  if (!text) return null;
  const loc = text.match(/\(([^)]+)\)/)?.[1]?.trim() || null;
  const xyz = text.match(/X\s*(-?\d+(?:\.\d+)?)\s*·\s*Y\s*(-?\d+(?:\.\d+)?)\s*·\s*Z\s*(-?\d+(?:\.\d+)?)/);
  if (!loc || !xyz) return null;
  return { locId: loc, x: num(xyz[1]), y: num(xyz[2]), z: num(xyz[3]), yaw: null };
}

/** 单条缺陷 → 传送行。 */
export function taskToRow(task) {
  const fromScene = parseSceneLink(task?.scene);
  const fromPos = parsePositionText(task?.position);
  const geo = fromScene || fromPos;
  const way = fromScene ? "scene" : fromPos ? "position" : "none";
  const locId = geo?.locId ?? null;
  const region = locToTravelId(locId);
  const supported = Boolean(geo && region);
  return {
    code: String(task?.code ?? ""),
    title: String(task?.title ?? "").split("\n")[0].slice(0, 120),
    status: task?.status ?? null,
    verifier: taskVerifier(task) || null,
    severity: task?.category === "Bug" ? (task?.severity || "medium") : null,
    module: task?.module || null,
    place: task?.displayPlace || task?.place || null,
    position: task?.position || null,
    scene: task?.scene || null,
    locId,
    region,
    way,
    x: geo?.x ?? null,
    y: geo?.y ?? null,
    z: geo?.z ?? null,
    yaw: geo?.yaw ?? null,
    supported,
    reason: supported ? null : (geo ? `不支持自动传送的地点：${locId}` : "无坐标，需人工处理"),
  };
}

/** 全量任务 → 过滤 → 行 + 统计。 */
export function tasksToRows(tasks, filters) {
  const matched = filterTasks(tasks, filters);
  const rows = matched.map(taskToRow);
  const supported = rows.filter((r) => r.supported);
  return {
    rows,
    stats: {
      total: (tasks || []).length,
      matched: matched.length,
      supported: supported.length,
      unsupported: rows.length - supported.length,
      byRegion: supported.reduce((acc, r) => { acc[r.region] = (acc[r.region] || 0) + 1; return acc; }, {}),
    },
  };
}
