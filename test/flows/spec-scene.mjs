/**
 * spec-scene：**用例 → 场景的单一映射**（编排分组与 fixture 场景门禁共用）。
 *
 * 来源：`scripts/run-all-groups.mjs` 的 P/B/C/A 分组（2026-12-11）。
 *   P(prison)：012→013→014→012-014（序章）
 *   B(motel) ：019→020→021→023→024→025→026→047/048→030→031→032
 *   C(roam)  ：040-046 → 050/051
 *   A(roam)  ：035/093/096/099 → 094 → 100/110/114/120/121
 *   C(roam) 追加：196-203（B03 门锁/搜刮新增 spec，SCENE_ID="roam" + ensureScene(roam/迈阿密)；
 *               它们不自 initTestEnv，未登记时 fixture target=null 不进场，整组会在场景门禁连锁 skip）。
 *               这 8 条会 ensureCriminal；不要用 run-all-groups --only=C 与 040–051 同批，以免身份污染。
 *               平台单条 / 分批跑 196–203 即可。ROW-204~207 已 scene:false+initTestEnv，不要进 GROUP。
 *
 * 用途：
 *   - `fixtures.mjs` beforeEach：按 spec 文件名自动校验场景，不在目标地图先走 travel-go；
 *   - `run-all-groups.mjs`：`--ids` 未显式 `--scene` 时推断分组场景。
 */
export const GROUP_SCENES = {
  P: { scene: "prison", ids: ["012", "013", "014", "012-014"] },
  B: { scene: "motel", ids: ["019", "020", "021", "023", "024", "025", "026", "047", "048", "030", "031", "032"] },
  C: { scene: "roam", ids: ["040", "041", "042", "043", "044", "045", "046", "050", "051", "196", "197", "198", "199", "200", "201", "202", "203"] },
  A: { scene: "roam", ids: ["035", "093", "096", "099", "094", "100", "110", "114", "120", "121"] },
};

const BY_ID = new Map();
for (const g of Object.values(GROUP_SCENES)) {
  for (const id of g.ids) BY_ID.set(String(id), g.scene);
}

/** 用例 id（ROW-012 / ROW-012-014）→ 目标场景；未登记返回 null。 */
export function sceneForId(id) {
  return BY_ID.get(String(id).replace(/^ROW-/, "")) ?? null;
}

/** spec 文件（绝对/相对路径均可）→ 目标场景；未登记返回 null（不切场景）。 */
export function sceneForSpec(file) {
  const base = String(file ?? "").split(/[\\/]/).pop() ?? "";
  return sceneForId(base.replace(/\.spec\.mjs$/, "").replace(/^ROW-/, ""));
}

/**
 * 多个 id 的场景推断：
 *   同一场景 → `{ scene }`；跨场景 → `{ scene: "mixed" }`；全未登记 → `{ scene: null }`。
 */
export function sceneForIds(ids) {
  const list = [...ids];
  const scenes = new Set(list.map(sceneForId).filter(Boolean));
  const unknown = list.filter((id) => !sceneForId(id));
  if (scenes.size === 0) return { scene: null, scenes: [], unknown };
  if (scenes.size === 1) return { scene: [...scenes][0], scenes: [...scenes], unknown };
  return { scene: "mixed", scenes: [...scenes], unknown };
}
