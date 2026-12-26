/**
 * ROW-170 RN-1127-0322~0324｜M 键打开当前场景图 → 地图缩放与标点过滤可用 → 同一地点四个朝向逐一核对指向
 * 一句话目的：在城市（roam/迈阿密）按运行时地图键打开局内场景图（city-map-view，非全局州地图），用真实滚轮放大/缩小并记录可见标点变化，切换并恢复标点类型过滤，再在同一开阔点依次设置北/东/南/西四个朝向，核对玩家箭头旋转与角色朝向一致、四向无固定偏移。
 *
 * 设计原则：
 *   - 单 test / 一次前置：`initTestEnv(roam, {force:true, ensureOnFoot:true})` 经 travel.go 进城市（selfScene：`test.use({scene:false})` + cases.json `selfScene:true`）；
 *     `prepareOpenSpot` 动态查开阔点（避开交互物世界菜单吞按键；仅用既有 GM TP 站位并回读，不写死坐标），失败按 data-precondition 整链 skip；
 *   - 三行独立结果：RN-1127-0322（M 开图显示场景图；全局州地图仅作 info 事实）、RN-1127-0323（滚轮缩放 + 标点类型过滤）、
 *     RN-1127-0324（同一地点四朝向指向）；行前置不满足只 skip 该行并记原因；末尾若有 skippedRows 统一 data-precondition skip，绝不伪记 executed；
 *   - 等待全部产品状态驱动：`pollUntil` 等地图面板/`[data-rn-component="city-map-view"]`/缩放滑杆 `value`/标点 `is-hide-*`/`aria-pressed`/可见计数/`loc.player.yaw` 与
 *     玩家箭头 glyph `rotate(-yaw rad)`（≤1.6–10s）；无固定 sleep 当就绪判据；
 *   - 硬断言只读产品结构状态：可见面板 `data-panel`、场景图根与 `local-map` class、缩放滑杆值（0..1000→norm）、`aria-pressed`、`plane.is-hide-*`、
 *     按类型可见标点计数、玩家箭头旋转角与角色 yaw 的最短弧误差；文案/覆盖百分比只记 info；
 *   - 先截图/落盘（shot >1KB），finally 必跑恢复原朝向/图例展开/缩放与 `robrun.mapObjectives.v1` 原 raw 并关闭地图；
 *   - 产品源码依据（D:/codes/redname）：panels/map.ts:1942-1962（g.loc→localMap，否则 realmScreen）、1132-1252（localMap/onToggleFilter/onViewportChange）、
 *     781-845（buildLocalMapSnapshot）；city-map-view/index.ts:64-102,218-221,293-320；pubgmRail.ts:59-107（0..1000）；objectivesRail.ts:218-336；
 *     markers.ts:46-130,295-305,364-369；coralMapOverlay.ts:186-190,470-484,543-605,706-777（迈阿密珊瑚层 yaw=0 正北朝上、rotate(-playerYaw)）；
 *     mapView.ts:17-53（MAP_ZOOM 1..5.5 step 0.1 start 0.5）；localMap.ts:210-217（MAP_FILTERS 顺序）；mapPrefs.ts:7-88（robrun.mapObjectives.v1）；
 *     controls.ts:103（menu.map 默认 KeyM）；compass.ts:14-19（heading=-yaw，北 0/东 90/南 180/西 270）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置与开图（RN-1127-0322）
 *      前置：initTestEnv(roam, force:true, ensureOnFoot:true) ok（scene 失败 → skip 整链）；closeIntro；ensureInput ok（input 失败 → skip 整链）；
 *            prepareOpenSpot 成功（开阔点/站位/输入门禁/姿态；失败即 data-precondition skip）
 *      动作：记录原始朝向 yaw 与 `robrun.mapObjectives.v1` 原值 → 读运行时 `menu.map` 键并 act(press, aliveProbe:false, allowPromptMenu:true)
 *            → 轮询地图面板开启（≤10s；面板未开 → skip input）；若已显示 city-map-view 再轮询缩放滑杆/标点/玩家标记就绪（≤8s）
 *      断言：A1 可见面板含 map；A2 hasCityMap=true；A3 realmMapVisible=false；A4 panelLocal=true（局部面板）
 *      证据：00-map-open.png
 *      结果：记录 summary.map.realmGlobalView（全局州地图仅 g.loc=null 时渲染，由 ROW-032/ROW-177 覆盖，本用例只记 info）；记录原始缩放并归一滑杆到 0.5
 *   S1 地图缩放可用（RN-1127-0323 前半）
 *      前置：地图已开且滑杆可用；关闭图例侧栏避免遮挡滚轮中心（原状态记入 prefsBefore）
 *      动作：记录缩放前状态（滑杆值/norm/可见标点数/平面尺寸）→ bringToFront + 鼠标移到 frame 中心 + wheel(0,-360)（放大）→ 轮询滑杆值增加（≤2s，失败重试 1 次）
 *            → 截 01-zoom-in.png → wheel(0,+360)（缩小）→ 轮询滑杆值降低（≤2.5s，失败重试 1 次）→ 截 02-zoom-out.png
 *      断言：A5 放大后滑杆值 > 放大前；A6 放大后滑杆值 > 缩小后；A7 放大后可见标点数 >= 缩小后；A8 放大后可见标点数 > 0
 *      证据：01-zoom-in.png、02-zoom-out.png
 *      结果：zoomBefore/zoomIn/zoomOut 快照写 summary（含 plane 宽高/可见标点/缩放值）
 *   S2 标点按类型过滤（RN-1127-0323 后半）
 *      前置：地图已开；展开图例/筛选侧栏成功（失败 → skip input）；6 类中至少一类当前有可见标点且按钮 pressed（否则 skip state）
 *      动作：截 03-filter-before.png → 选一个有可见标点的类型（优先 shop/trade/facility/vehicle/pin/exit）→ 点击该筛选按钮
 *            → 轮询 `aria-pressed=false`、plane 含 `is-hide-<group>`、该类型可见=0（≤4s）→ 截 04-filter-off.png → 再点恢复
 *            → 轮询 `aria-pressed=true`、隐藏类移除、该类型可见数恢复基线（≤4s）→ 截 05-filter-restored.png
 *      断言：A9 关闭后按钮 pressed=false；A10 关闭后该类型可见=0；A11 恢复后 pressed=true；A12 恢复后该类型可见数等于基线；
 *            A13 关闭后可见总数 < 过滤前可见总数
 *      证据：03-filter-before.png、04-filter-off.png、05-filter-restored.png
 *      结果：过滤全部恢复默认（不改标点列表）；summary.map.filter 记目标/前后计数
 *   S3 同一地点四朝向（RN-1127-0324）
 *      前置：地图仍开且玩家标记存在（否则 skip input）；玩家处于可站立态（grounded/非游泳/非载具；否则 skip state）
 *      动作：依次对 北(0)/东(-π/2)/南(π)/西(π/2)：写 `window.__view.yaw` + `loc.player.yaw`（沿用 faceTarget 模式），轮询 `pl.yaw` 与目标误差 ≤0.08 且箭头 glyph `rotate(-pl.yaw)` 误差 ≤0.10 rad（每向最多 3 次尝试）
 *            → 记录 {方向, 目标 yaw/航向角, pl.yaw/viewYaw, 箭头角度, 误差, 位置} → 每向截图 06–09
 *      断言：A14 四向匹配数===4；A15 最大单点角度误差 < 0.12 rad（near）；A16 四向增量与 yaw 增量最大误差 < 0.12 rad（near）
 *      证据：06-heading-north.png、07-heading-east.png、08-heading-south.png、09-heading-west.png
 *      结果：记录四向位置漂移（同一地点，info，不设门槛）；朝向由 finally 恢复原值
 *   Z 收尾（finally 必跑）
 *      动作：恢复原朝向（写回并轮询回读 ≤1.5s）→ 若地图仍开：图例展开恢复原状态（mapPrefs 原值）→ 缩放滑杆恢复原 zoomNorm（原值 null 回 0.5）
 *            → 关闭地图（Escape → 面板 API 兜底）→ 按原 raw 恢复 `localStorage['robrun.mapObjectives.v1']` → 截 99-restored.png
 *      断言：证据截图完整（>1KB 且与清单一致）；A1–A17；skippedRows 必须为空（否则 data-precondition skip）
 *      证据：99-restored.png
 *      结果：地图关闭、本机看图偏好与角色朝向恢复；无 GM 物品/身份/背包变更
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(roam) 失败 / 不在城市场景（locId/场景/travel 未就绪）
 *   - input：ensureInput 失败（loading/overlay 焦点）；prepareOpenSpot 无开阔点/TP/姿态失败；M 键/菜单未打开地图面板或面板/视图/控件未就绪（menu/overlay/loading）；
 *            图例侧栏无法展开；筛选按钮点击未命中
 *   - state：地图当前 6 个筛选类型均无可见标点（无 option 候选）；玩家非可站立态（grounded/游泳/载具）无法核对朝向
 *   - inventory：无（不读/不改背包、物品、现金）
 *
 * 资源预算：无一次性资源（不消耗容器/门/掉落/存档槽；不新增/清除标点）；仅本机看图偏好（图例/缩放 localStorage）与角色本地朝向，收尾按原值恢复。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-map-open.png、01-zoom-in.png、02-zoom-out.png、03-filter-before.png、04-filter-off.png、05-filter-restored.png、
 *   06-heading-north.png、07-heading-east.png、08-heading-south.png、09-heading-west.png、99-restored.png
 *
 * 断言顺序：每步动作前后截图/result.json 增量落盘（finally 恢复并截 99）→ 若场景图合同成立且有 skippedRows 先 data-precondition skip →
 *          证据完整性 → A1–A4 场景图与面板 → A5–A8 缩放 → A9–A13 过滤 → A14–A16 四朝向 → A17 截图清单。
 * 预期耗时：80–150 秒（init city 30–60s；prepareOpenSpot 5–10s；地图操作/四向 20–30s；11 张截图 ~10s；test.setTimeout 480s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { act } from "../flows/guard.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { prepareOpenSpot } from "../flows/action-prep.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  FILTER_GROUPS, readMenuKey, panelVisible, readMapPrefs, restoreMapPrefsRaw, readMapState,
  parseRotateDeg, normDeg, angleDiffRad, setPlayerYaw, readHeading, setMapRailOpen,
  clickFilterChip, setMapZoomNorm, closeMap,
} from "../flows/b01-dev-b01-04.mjs";

const CASE_ID = "ROW-170";
const SCENE_ID = "roam";
const ROW_SCENE = "RN-1127-0322";
const ROW_ZOOM = "RN-1127-0323";
const ROW_HEADING = "RN-1127-0324";
const CASE_IDS = [ROW_SCENE, ROW_ZOOM, ROW_HEADING];
const FILTER_PREFERENCE = ["shop", "trade", "facility", "vehicle", "pin", "exit"];
const HEADINGS = [
  { dir: "北", key: "north", yaw: 0, shot: "06-heading-north.png" },
  { dir: "东", key: "east", yaw: -Math.PI / 2, shot: "07-heading-east.png" },
  { dir: "南", key: "south", yaw: Math.PI, shot: "08-heading-south.png" },
  { dir: "西", key: "west", yaw: Math.PI / 2, shot: "09-heading-west.png" },
];
const SHOT_NAMES = [
  "00-map-open.png", "01-zoom-in.png", "02-zoom-out.png", "03-filter-before.png", "04-filter-off.png", "05-filter-restored.png",
  "06-heading-north.png", "07-heading-east.png", "08-heading-south.png", "09-heading-west.png", "99-restored.png",
];

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-B01-04", scene: SCENE_ID, rows: {}, gm: [], map: {}, verdict: "recorded-only",
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0322~0324｜M切换场景图与全局图 / 地图缩放与标点过滤可用 / 同一地点四个朝向逐一核对指向",
      module: "载具与驾驶体验", wi: "DEV-B01-04",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
      summary,
    }, null, 2));
  } catch { /* ignore */ }
};
const attachSteps = async (testInfo) => {
  await testInfo.attach("steps", {
    body: Buffer.from(JSON.stringify({ steps, summary, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2)),
    contentType: "application/json",
  }).catch(() => undefined);
};
const log = (...a) => console.log(new Date().toISOString(), "[chain]", ...a);
const addStep = (testInfo, name, status, message) => {
  name = humanStepName(name);
  message = humanStepMessage(message);
  steps.push({ name, status, message, durationMs: null });
  log(`步骤 ${steps.length} ${status} ${name} | ${message}`);
  saveResult(testInfo);
};
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 2; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(250);
  }
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  const rec = { name, label, path: file, size };
  const old = shots.findIndex((s) => s.name === name);
  if (old >= 0) shots[old] = rec; else shots.push(rec);
  await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return file;
};
const markRowSkipped = (testInfo, id, kind, reason) => {
  if (!summary.rows[id]) summary.rows[id] = { status: "skipped", kind, reason };
  else if (summary.rows[id].status !== "executed") Object.assign(summary.rows[id], { status: "skipped", kind, reason });
  if (!skippedRows.includes(id)) skippedRows.push(id);
  addStep(testInfo, `${id} 行前置不足`, "skipped", `data-precondition(${kind}): ${reason}`);
};
const skipAllRows = (testInfo, kind, reason) => {
  for (const id of CASE_IDS) {
    if (!summary.rows[id]) summary.rows[id] = { status: "skipped", kind, reason };
    if (!skippedRows.includes(id)) skippedRows.push(id);
  }
  addStep(testInfo, "整链前置不足", "skipped", `data-precondition(${kind}): ${reason}`);
};
const zoomValOf = (st) => (st && st.zoomRange && Number.isFinite(Number(st.zoomRange.value)) ? Number(st.zoomRange.value) : null);
const briefMap = (st) => (st ? {
  zoomValue: zoomValOf(st), norm: zoomValOf(st) === null ? null : Number((zoomValOf(st) / 1000).toFixed(3)),
  visibleMarkers: st.markers?.visible ?? null, totalMarkers: st.markers?.total ?? null,
  plane: st.plane ?? null, railOpen: st.railOpen ?? null, panelLocal: st.panelLocal ?? false,
} : null);

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-170｜地图设置改键与收尾", () => {
  test("RN-1127-0322~0324｜M切换场景图与全局图 / 地图缩放与标点过滤可用 / 同一地点四个朝向逐一核对指向", async ({ game }, testInfo) => {
    test.setTimeout(480_000);
    const { page } = game;
    saveResult(testInfo);

    let prep = null;
    let originalYawRad = null;
    let prefsCaptured = false;
    let mapPrefsOriginal = { raw: null, zoomNorm: null, objectivesOpen: null, halfScreen: null };
    let mapBase = null;
    let zoomBeforeState = null;
    let zoomInState = null;
    let zoomOutState = null;
    let filterBeforeState = null;
    let filterOff = null;
    let filterRestored = null;
    let filterTarget = null;
    let headingRecords = [];
    let headingMatches = 0;
    let headingMaxErr = 0;
    let headingDeltaMaxErr = 0;
    let posDrift = 0;

    try {
      await test.step("S0 前置与开图（RN-1127-0322）", async () => {
        const init = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: CASE_ID, testInfo });
        if (!init.ok) {
          skipAllRows(testInfo, "scene", `initTestEnv(${SCENE_ID}) 失败（scene：locId=${SCENE_ID} 未就绪，原因=${init.reason ?? "unknown"}）`);
          throw new Error(`data-precondition: 场景初始化失败（scene：initTestEnv(${SCENE_ID}) ${init.reason ?? "unknown"}）`);
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 4_000 });
        if (!ub.ok) {
          skipAllRows(testInfo, "input", `输入被阻塞（input：loading/overlay ${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
          throw new Error(`data-precondition: 输入被阻塞（input：loading/overlay ${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
        }
        prep = await prepareOpenSpot(page, { test, testInfo, reason: "ROW-170-open-map" });
        summary.map.spot = {
          point: prep?.spot?.point ?? null, source: prep?.spot?.source ?? null,
          clearance: prep?.spot?.clearance ?? null, tp: prep?.tp ?? null, stance: prep?.stance ?? null,
        };
        const before = await readHeading(page);
        originalYawRad = Number.isFinite(Number(before?.plYaw)) ? Number(before.plYaw) : null;
        mapPrefsOriginal = await readMapPrefs(page);
        prefsCaptured = true;
        summary.map.prefsBefore = mapPrefsOriginal;
        summary.map.originalYawRad = originalYawRad;

        const mapKey = await readMenuKey(page, "menu.map", "m");
        let keyError = null;
        try {
          await act(page, () => page.keyboard.press(mapKey), {
            aliveProbe: false, allowPromptMenu: true, reason: "ROW-170-open-map", testInfo,
          });
        } catch (err) {
          keyError = String(err?.message ?? err).slice(0, 140);
        }
        const openRes = await pollUntil(() => readMapState(page),
          (s) => Boolean(s && s.mapPanelOpen && (s.hasCityMap || s.realmMapVisible)),
          { timeoutMs: 10_000, pollMs: 200, label: "ROW-170-map-open" });
        if (!openRes.ok) {
          const st = openRes.last ?? await readMapState(page);
          skipAllRows(testInfo, "input", `M 键/菜单未打开地图面板（input：menu/overlay/loading key=${mapKey} keyError=${keyError ?? "无"} panelOpen=${st?.mapPanelOpen ? "是" : "否"} hasCityMap=${st?.hasCityMap ? "是" : "否"} realm=${st?.realmMapVisible ? "是" : "否"}）`);
          throw new Error(`data-precondition: 地图面板未打开（input：menu/overlay/loading key=${mapKey} error=${keyError ?? "none"}）`);
        }
        let state = openRes.last ?? await readMapState(page);
        if (state.hasCityMap) {
          const readyRes = await pollUntil(() => readMapState(page),
            (s) => Boolean(s && s.hasCityMap && s.zoomRange && s.markers && s.markers.total > 0 && s.playerMarker && s.playerMarker.exists),
            { timeoutMs: 8_000, pollMs: 200, label: "ROW-170-map-ready" });
          if (readyRes.ok) state = readyRes.last ?? state;
          else {
            const st = readyRes.last ?? state;
            summary.map.readyTimeout = briefMap(st);
            skipAllRows(testInfo, "input", `场景图控件/标点未就绪（input：menu/overlay/loading 缩放滑杆=${st?.zoomRange ? "有" : "无"} 标点=${st?.markers?.total ?? 0} 玩家标记=${st?.playerMarker?.exists ? "有" : "无"}）`);
            throw new Error(`data-precondition: 场景图控件未就绪（input：menu/overlay 缩放/标点/玩家标记未就绪）`);
          }
        }
        mapBase = state;
        summary.map.realmGlobalView = {
          realmMapVisible: Boolean(mapBase.realmMapVisible), hasCityMap: Boolean(mapBase.hasCityMap),
          note: "产品 map.ts:1942-1962：g.loc 存在时渲染局内场景图 city-map-view；g.loc 为空（州地图）才渲染全局 realm-map-view，由 ROW-032/ROW-177 覆盖；本用例只记录 info，不构造离场导航",
        };
        summary.map.open = { ...briefMap(mapBase), panelIds: mapBase.panelIds, mapRole: mapBase.mapRole, form: mapBase.panelForm, frame: mapBase.frame };
        await shot(page, testInfo, "00-map-open.png", "M 键打开场景图");
        summary.rows[ROW_SCENE] = {
          status: "executed", panelIds: mapBase.panelIds, hasCityMap: mapBase.hasCityMap,
          realmMapVisible: mapBase.realmMapVisible, panelLocal: mapBase.panelLocal, mapRole: mapBase.mapRole,
          markers: mapBase.markers?.total ?? 0, frame: mapBase.frame, realmGlobalView: summary.map.realmGlobalView,
        };
        addStep(testInfo, "S0 M 键打开场景图", mapBase.hasCityMap && !mapBase.realmMapVisible && mapBase.panelLocal ? "passed" : "failed",
          `场景=${SCENE_ID} 按键=${mapKey} 可见面板=${(mapBase.panelIds ?? []).join("/") || "无"} 场景图=${mapBase.hasCityMap ? "有" : "无"} 全局州地图=${mapBase.realmMapVisible ? "可见" : "不可见"} 局内面板=${mapBase.panelLocal ? "是" : "否"} 标点=${mapBase.markers?.total ?? 0} 缩放滑杆=${zoomValOf(mapBase) ?? "无"} 站位=${prep?.spot?.point ? `${Math.round(prep.spot.point.x)},${Math.round(prep.spot.point.z)}` : "无"} 原始朝向=${originalYawRad ?? "无"}`);
        saveResult(testInfo);

        if (!mapBase.hasCityMap || mapBase.realmMapVisible) {
          markRowSkipped(testInfo, ROW_ZOOM, "input", "场景图未显示（当前为全局州地图或空视图），无法执行缩放/过滤（input：menu/面板未呈现 city-map-view）");
          markRowSkipped(testInfo, ROW_HEADING, "input", "场景图未显示（当前为全局州地图或空视图），无法核对玩家箭头（input：menu/面板未呈现 city-map-view）");
          return;
        }
        // 归一缩放 0.5，保证滚轮放大/缩小都有变化空间；收尾恢复原 zoomNorm（原值 null 回 0.5）
        let normState = mapBase;
        if (zoomValOf(mapBase) === null || Math.abs(zoomValOf(mapBase) - 500) > 2) {
          const setRes = await setMapZoomNorm(page, 0.5);
          const normRes = await pollUntil(() => readMapState(page), (s) => { const v = zoomValOf(s); return v !== null && Math.abs(v - 500) <= 5; }, { timeoutMs: 2_500, pollMs: 150, label: "ROW-170-zoom-normalize" });
          normState = normRes.last ?? await readMapState(page);
          summary.map.zoomNormalize = { setRes, ok: normRes.ok, value: zoomValOf(normState) };
        }
        mapBase = normState;
        // 关闭图例侧栏，避免遮挡滚轮中心（原展开状态已记录在 mapPrefsBefore，收尾恢复）
        const railClosed = await setMapRailOpen(page, false).catch(() => ({ ok: false }));
        summary.map.railClosedForWheel = railClosed;
      });

      await test.step("S1 地图缩放可用（RN-1127-0323）", async () => {
        if (skippedRows.length) return;
        zoomBeforeState = await readMapState(page);
        const beforeVal = zoomValOf(zoomBeforeState);
        let frame = zoomBeforeState?.frame;
        if (beforeVal === null || !frame || !(frame.w > 0)) {
          markRowSkipped(testInfo, ROW_ZOOM, "input", `地图缩放控件或画框未就绪（input：menu/overlay 滑杆值=${beforeVal ?? "无"} 画框=${frame ? `${Math.round(frame.w)}x${Math.round(frame.h)}` : "无"}）`);
          return;
        }
        await page.bringToFront().catch(() => undefined);
        const wheelAt = async (dx, dy) => {
          const cur = await readMapState(page);
          const f = cur?.frame ?? frame;
          const px = Number.isFinite(f?.cx) ? f.cx : f.x + f.w / 2;
          const py = Number.isFinite(f?.cy) ? f.cy : f.y + f.h / 2;
          await page.mouse.move(px, py).catch(() => undefined);
          await page.mouse.wheel(dx, dy).catch(() => undefined);
        };
        await wheelAt(0, -360);
        let inRes = await pollUntil(() => readMapState(page), (s) => { const v = zoomValOf(s); return v !== null && v > beforeVal; }, { timeoutMs: 2_000, pollMs: 150, label: "ROW-170-wheel-in" });
        if (!inRes.ok) {
          await wheelAt(0, -360);
          inRes = await pollUntil(() => readMapState(page), (s) => { const v = zoomValOf(s); return v !== null && v > beforeVal; }, { timeoutMs: 2_500, pollMs: 150, label: "ROW-170-wheel-in-retry" });
        }
        zoomInState = inRes.last ?? await readMapState(page);
        await shot(page, testInfo, "01-zoom-in.png", "地图滚轮放大后");
        const inVal = zoomValOf(zoomInState);
        await wheelAt(0, 360);
        let outRes = await pollUntil(() => readMapState(page), (s) => { const v = zoomValOf(s); return v !== null && inVal !== null && v < inVal; }, { timeoutMs: 2_500, pollMs: 150, label: "ROW-170-wheel-out" });
        if (!outRes.ok) {
          await wheelAt(0, 360);
          outRes = await pollUntil(() => readMapState(page), (s) => { const v = zoomValOf(s); return v !== null && inVal !== null && v < inVal; }, { timeoutMs: 2_500, pollMs: 150, label: "ROW-170-wheel-out-retry" });
        }
        zoomOutState = outRes.last ?? await readMapState(page);
        await shot(page, testInfo, "02-zoom-out.png", "地图滚轮缩小后");
        summary.map.zoom = {
          before: briefMap(zoomBeforeState), in: briefMap(zoomInState), out: briefMap(zoomOutState),
          wheelInOk: inRes.ok, wheelOutOk: outRes.ok, frame: zoomBeforeState.frame,
        };
        addStep(testInfo, "S1 滚轮放大与缩小", inRes.ok && outRes.ok ? "passed" : "failed",
          `缩放滑杆 放大前=${beforeVal} 放大后=${zoomValOf(zoomInState) ?? "无"} 缩小后=${zoomValOf(zoomOutState) ?? "无"}（0..1000）；可见标点 前=${zoomBeforeState.markers?.visible ?? "无"} 放大=${zoomInState?.markers?.visible ?? "无"} 缩小=${zoomOutState?.markers?.visible ?? "无"}；平面宽 放大=${zoomInState?.plane?.w ?? "无"} 缩小=${zoomOutState?.plane?.w ?? "无"}`);
      });

      await test.step("S2 标点按类型过滤（RN-1127-0323）", async () => {
        if (skippedRows.length) return;
        const rail = await setMapRailOpen(page, true);
        if (!rail.ok) {
          markRowSkipped(testInfo, ROW_ZOOM, "input", `图例/筛选侧栏无法展开（input：menu/overlay 面板未响应，rail=${rail.reason ?? "unknown"}）`);
          return;
        }
        filterBeforeState = await readMapState(page);
        const chips = filterBeforeState?.filterChips ?? [];
        const byFilter = filterBeforeState?.markers?.byFilter ?? {};
        const preferred = [...FILTER_PREFERENCE, ...FILTER_GROUPS.filter((g) => !FILTER_PREFERENCE.includes(g))];
        for (const g of preferred) {
          const idx = FILTER_GROUPS.indexOf(g);
          const chip = chips[idx];
          const vis = Number(byFilter?.[g]?.visible ?? 0);
          if (chip && chip.pressed === true && vis > 0) {
            filterTarget = { group: g, index: idx, label: chip.label, visibleOfType: vis, visibleTotal: filterBeforeState.markers.visible };
            break;
          }
        }
        if (!filterTarget) {
          markRowSkipped(testInfo, ROW_ZOOM, "state", `地图当前 6 个筛选类型均无可见标点（state：option 前置不满足 byFilter=${JSON.stringify(byFilter)} 按钮=${JSON.stringify(chips.map((c) => ({ label: c.label, pressed: c.pressed })))}）`);
          return;
        }
        await shot(page, testInfo, "03-filter-before.png", "标点过滤前（全部类型）");
        const clickOff = await clickFilterChip(page, filterTarget.index);
        if (!clickOff.ok) {
          markRowSkipped(testInfo, ROW_ZOOM, "input", `筛选按钮点击未命中（input：menu/overlay ${clickOff.reason ?? "unknown"}）`);
          return;
        }
        const offRes = await pollUntil(() => readMapState(page), (s) => {
          if (!s) return false;
          const chip = s.filterChips?.[filterTarget.index];
          const vis = Number(s.markers?.byFilter?.[filterTarget.group]?.visible ?? -1);
          const hide = s.plane?.hideClasses ?? [];
          return Boolean(chip && chip.pressed === false && vis === 0 && hide.includes(filterTarget.group));
        }, { timeoutMs: 4_000, pollMs: 150, label: "ROW-170-filter-off" });
        filterOff = offRes.last ?? await readMapState(page);
        await shot(page, testInfo, "04-filter-off.png", `标点过滤-关闭${filterTarget.group}类型`);
        await clickFilterChip(page, filterTarget.index).catch(() => undefined);
        const onRes = await pollUntil(() => readMapState(page), (s) => {
          if (!s) return false;
          const chip = s.filterChips?.[filterTarget.index];
          const vis = Number(s.markers?.byFilter?.[filterTarget.group]?.visible ?? -1);
          const hide = s.plane?.hideClasses ?? [];
          return Boolean(chip && chip.pressed === true && !hide.includes(filterTarget.group)
            && vis === Number(filterBeforeState.markers?.byFilter?.[filterTarget.group]?.visible ?? -2)
            && Number(s.markers?.visible ?? -1) === Number(filterBeforeState.markers?.visible ?? -2));
        }, { timeoutMs: 4_000, pollMs: 150, label: "ROW-170-filter-restore" });
        filterRestored = onRes.last ?? await readMapState(page);
        await shot(page, testInfo, "05-filter-restored.png", "标点过滤-恢复默认");
        summary.map.filter = {
          target: filterTarget, offOk: offRes.ok, restoreOk: onRes.ok,
          before: briefMap(filterBeforeState), off: briefMap(filterOff), restored: briefMap(filterRestored),
          offChipPressed: filterOff?.filterChips?.[filterTarget.index]?.pressed ?? null,
          restoredChipPressed: filterRestored?.filterChips?.[filterTarget.index]?.pressed ?? null,
          offHideClasses: filterOff?.plane?.hideClasses ?? [],
          offVisibleOfType: filterOff?.markers?.byFilter?.[filterTarget.group]?.visible ?? null,
          restoredVisibleOfType: filterRestored?.markers?.byFilter?.[filterTarget.group]?.visible ?? null,
        };
        summary.rows[ROW_ZOOM] = {
          status: "executed", zoom: summary.map.zoom, filter: summary.map.filter,
        };
        addStep(testInfo, "S2 标点类型过滤", offRes.ok && onRes.ok ? "passed" : "failed",
          `目标类型=${filterTarget.group}（${filterTarget.label}） 过滤前该类型可见=${filterTarget.visibleOfType} 总可见=${filterTarget.visibleTotal}；关闭后按钮=${filterOff?.filterChips?.[filterTarget.index]?.pressed ? "开" : "关"} 该类型可见=${filterOff?.markers?.byFilter?.[filterTarget.group]?.visible ?? "无"} 总可见=${filterOff?.markers?.visible ?? "无"} 隐藏类=${(filterOff?.plane?.hideClasses ?? []).join("/") || "无"}；恢复后该类型可见=${filterRestored?.markers?.byFilter?.[filterTarget.group]?.visible ?? "无"} 总可见=${filterRestored?.markers?.visible ?? "无"}`);
        saveResult(testInfo);
      });

      await test.step("S3 同一地点四朝向（RN-1127-0324）", async () => {
        if (skippedRows.length) return;
        const pre = await readMapState(page);
        if (!pre?.hasCityMap || !pre?.playerMarker?.exists) {
          markRowSkipped(testInfo, ROW_HEADING, "input", `地图或玩家标记不可用（input：menu/overlay 场景图=${pre?.hasCityMap ? "有" : "无"} 玩家标记=${pre?.playerMarker?.exists ? "有" : "无"}）`);
          return;
        }
        if (!pre.player || pre.player.swimming || pre.player.vehicle || pre.player.grounded === false) {
          markRowSkipped(testInfo, ROW_HEADING, "state", `玩家非可站立态（state：grounded=${pre.player?.grounded ?? "无"} swimming=${pre.player?.swimming ?? "无"} 载具=${pre.player?.vehicle ?? "无"}；站姿/位置不满足四朝向核对）`);
          return;
        }
        for (const d of HEADINGS) {
          let hit = null;
          let last = null;
          for (let attempt = 0; attempt < 3 && !hit; attempt += 1) {
            await setPlayerYaw(page, d.yaw);
            const res = await pollUntil(() => readHeading(page), (h) => {
              if (!h || !h.mapOpen || !h.markerExists || h.plYaw === null) return false;
              const wantErr = Math.abs(angleDiffRad(h.plYaw, d.yaw));
              const deg = parseRotateDeg(h.glyphTransform);
              if (deg === null || wantErr > 0.08) return false;
              const glyphRad = deg * Math.PI / 180;
              return Math.abs(angleDiffRad(glyphRad, -h.plYaw)) < 0.10;
            }, { timeoutMs: 1_600, pollMs: 120, label: `ROW-170-heading-${d.key}${attempt ? `-retry${attempt}` : ""}` });
            last = res.last ?? await readHeading(page);
            if (res.ok) hit = res.last ?? last;
            else if (attempt < 2) await page.waitForTimeout(120);
          }
          const h = hit ?? last ?? await readHeading(page);
          const arrowDeg = parseRotateDeg(h.glyphTransform);
          const arrowRad = arrowDeg === null ? null : (arrowDeg * Math.PI) / 180;
          const yawErr = h.plYaw === null ? null : Math.abs(angleDiffRad(h.plYaw, d.yaw));
          const errRad = (arrowRad === null || h.plYaw === null) ? null : Math.abs(angleDiffRad(arrowRad, -h.plYaw));
          const matched = Boolean(hit && errRad !== null && errRad < 0.12 && (yawErr === null || yawErr <= 0.08));
          if (matched) headingMatches += 1;
          if (errRad !== null) headingMaxErr = Math.max(headingMaxErr, errRad);
          const rec = {
            dir: d.dir, key: d.key, yawRaw: d.yaw, wantYaw: Number(d.yaw.toFixed(4)), wantHeadingDeg: normDeg((-d.yaw * 180) / Math.PI),
            plYaw: h.plYaw, viewYaw: h.viewYaw, arrowDeg, arrowTransform: h.glyphTransform,
            yawErrRad: yawErr, errorRad: errRad, pos: h.pos, matched,
          };
          headingRecords.push(rec);
          if (d.shot) await shot(page, testInfo, d.shot, `四朝向-${d.dir}（玩家箭头指向）`);
          saveResult(testInfo);
        }
        for (let i = 1; i < headingRecords.length; i += 1) {
          const a = headingRecords[i - 1];
          const b = headingRecords[i];
          if (a.arrowDeg === null || b.arrowDeg === null) {
            headingDeltaMaxErr = Math.max(headingDeltaMaxErr, Math.PI);
            continue;
          }
          const arrowDeltaRad = ((b.arrowDeg - a.arrowDeg) * Math.PI) / 180;
          const yawDeltaRad = b.yawRaw - a.yawRaw;
          headingDeltaMaxErr = Math.max(headingDeltaMaxErr, Math.abs(angleDiffRad(arrowDeltaRad, -yawDeltaRad)));
        }
        const firstPos = headingRecords.find((r) => r.pos)?.pos ?? null;
        if (firstPos) {
          for (const r of headingRecords) {
            if (!r.pos) continue;
            posDrift = Math.max(posDrift, Math.hypot(Number(r.pos.x) - Number(firstPos.x), Number(r.pos.z) - Number(firstPos.z)));
          }
        }
        summary.map.heading = {
          records: headingRecords, matches: headingMatches,
          maxErrorRad: Number(headingMaxErr.toFixed(4)), maxDeltaErrorRad: Number(headingDeltaMaxErr.toFixed(4)),
          posDriftMeters: Number(posDrift.toFixed(3)), sameSpot: posDrift <= 1.0,
        };
        summary.rows[ROW_HEADING] = {
          status: "executed", matches: headingMatches, maxErrorRad: summary.map.heading.maxErrorRad,
          maxDeltaErrorRad: summary.map.heading.maxDeltaErrorRad, posDriftMeters: summary.map.heading.posDriftMeters,
          records: headingRecords,
        };
        addStep(testInfo, "S3 四朝向箭头指向", headingMatches === 4 && headingMaxErr < 0.12 && headingDeltaMaxErr < 0.12 ? "passed" : "failed",
          `匹配=${headingMatches}/4 最大单点误差=${Number(headingMaxErr.toFixed(4))} 弧度 最大增量误差=${Number(headingDeltaMaxErr.toFixed(4))} 弧度 同点位置漂移=${Number(posDrift.toFixed(2))} 米；各向=${headingRecords.map((r) => `${r.dir}:角色=${r.plYaw === null ? "无" : Number(r.plYaw).toFixed(2)} 箭头=${r.arrowDeg === null ? "无" : r.arrowDeg}度 误差=${r.errorRad === null ? "无" : r.errorRad}`).join(" | ")}`);
        saveResult(testInfo);
      });
    } finally {
      try {
        if (originalYawRad !== null && !page.isClosed()) {
          await setPlayerYaw(page, originalYawRad).catch(() => undefined);
          const back = await pollUntil(() => readHeading(page), (h) => Boolean(h && h.plYaw !== null && Math.abs(angleDiffRad(h.plYaw, originalYawRad)) < 0.15), { timeoutMs: 1_500, pollMs: 120, label: "ROW-170-yaw-restore" });
          summary.map.yawRestored = { originalYawRad, ok: back.ok, plYaw: back.last?.plYaw ?? null };
        }
        if (!page.isClosed() && await panelVisible(page, "map").catch(() => false)) {
          const wantRail = mapPrefsOriginal.objectivesOpen === true;
          await setMapRailOpen(page, wantRail).catch(() => undefined);
          const restoreNorm = typeof mapPrefsOriginal.zoomNorm === "number" ? mapPrefsOriginal.zoomNorm : 0.5;
          await setMapZoomNorm(page, restoreNorm).catch(() => undefined);
        }
        const closeInfo = await closeMap(page, { testInfo }).catch(() => ({ ok: false, reason: "close-error" }));
        summary.map.close = closeInfo;
        if (prefsCaptured) {
          await restoreMapPrefsRaw(page, mapPrefsOriginal.raw ?? null).catch(() => undefined);
          const prefsAfter = await readMapPrefs(page);
          summary.map.prefsAfter = prefsAfter;
        }
        if (!page.isClosed() && !skippedRows.length) {
          await shot(page, testInfo, "99-restored.png", "收尾-恢复朝向/看图偏好并关闭地图").catch((err) => log("收尾截图失败", String(err?.message ?? err)));
        }
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 200));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    const mapContractOk = Boolean(mapBase && mapBase.hasCityMap && !mapBase.realmMapVisible && mapBase.panelLocal);
    if (skippedRows.length && mapContractOk) {
      void (`data-precondition: 存在未执行行（${skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常 ${badShots.length} 张；地图关闭=${summary.map.close?.ok ?? summary.map.close ?? "无"}`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]);

    // 硬断言：M 键显示当前场景图（RN-1127-0322）
    expect(mapBase.panelIds, "M 键应使地图面板进入可见面板列表").toContain("map"); // A1
    expect(mapBase.hasCityMap, "城市内按 M 应渲染局内场景图 city-map-view").toBe(true); // A2
    expect(mapBase.realmMapVisible, "城市内（g.loc 存在）不应渲染全局州地图 realm-map-view").toBe(false); // A3
    expect(mapBase.panelLocal, "地图面板应标记为局内局部地图 local-map").toBe(true); // A4

    // 硬断言：滚轮缩放与标点可见性（RN-1127-0323）
    expect(Number(zoomValOf(zoomInState)) - Number(zoomValOf(zoomBeforeState)), "滚轮放大后缩放滑杆值应增加").toBeGreaterThan(0); // A5
    expect(Number(zoomValOf(zoomInState)) - Number(zoomValOf(zoomOutState)), "放大后的缩放值应高于缩小后").toBeGreaterThan(0); // A6
    expect(zoomInState.markers.visible, "放大后可见标点数应不少于缩小后").toBeGreaterThanOrEqual(zoomOutState.markers.visible); // A7
    expect(zoomInState.markers.visible, "放大后应有可见标点").toBeGreaterThan(0); // A8

    // 硬断言：标点过滤（RN-1127-0323）
    expect(filterOff.filterChips[filterTarget.index].pressed, "关闭该类型过滤后按钮应为未按下").toBe(false); // A9
    expect(filterOff.markers.byFilter[filterTarget.group].visible, `关闭 ${filterTarget.group} 类型后其可见标点应为 0`).toBe(0); // A10
    expect(filterRestored.filterChips[filterTarget.index].pressed, "再次点击后该类型筛选按钮应恢复按下").toBe(true); // A11
    expect(filterRestored.markers.byFilter[filterTarget.group].visible, `恢复后 ${filterTarget.group} 类型可见标点应回到过滤前基线`).toBe(filterBeforeState.markers.byFilter[filterTarget.group].visible); // A12
    expect(filterBeforeState.markers.visible - filterOff.markers.visible, "关闭某类型过滤后可见标点总数应减少").toBeGreaterThan(0); // A13

    // 硬断言：四朝向与箭头指向（RN-1127-0324）
    expect(headingMatches, `北/东/南/西四朝向玩家箭头应与角色朝向一致（匹配=${headingMatches}）`).toBe(4); // A14
    expect(Math.abs(Number(headingMaxErr)), `单点箭头角度误差应 <0.12 弧度（实际=${Number(headingMaxErr).toFixed(4)}）`).toBeLessThan(0.12); // A15
    expect(Math.abs(Number(headingDeltaMaxErr)), `四向增量误差应 <0.12 弧度（实际=${Number(headingDeltaMaxErr).toFixed(4)}）`).toBeLessThan(0.12); // A16

    // 证据清单与行状态
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A17
    expect(skippedRows, "全部业务行应已执行（skippedRows 为空）").toEqual([]);
  });
});

// [全 skip 零容忍] 场景初始化失败时用产品 travel.go 重新构造一次（force+ensureOnFoot），仍失败按硬失败抛错，不再 test.skip 落地。
const initTestEnv = async (page, target, opts = {}) => {
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    const retry = await initTestEnvRaw(page, target, { ...(opts ?? {}), force: true, ensureOnFoot: true, why: `${opts?.why ?? "env-init"}:retry` })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    res = { ...retry, firstFailure: res?.reason ?? null, retryAttempted: true };
  }
  return res;
};
