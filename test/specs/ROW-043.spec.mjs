/**
 * ROW-043 按住 W 的方向性：roam 开阔点 → 记录按下前位置/朝向 → 按住 W 700ms → 校验位移 >1m、位移主要沿朝向前方（forwardRatio>0.75）、镜头 yaw 偏移 ≤0.1 弧度
 *
 * 设计原则（单 test / 方向性投影）：
 *   - 前置统一：spec `test.use({ scene:"roam" })` + cases.json `selfScene:true`，fixtures beforeEach 命中 `SKIP_ALL_CASES`（041~046）统一 `initTestEnv(roam, { resetStory:true, resetStoryMode:"skipAll", force:true, ensureOnFoot:true, why:"ROW-043" })` + `waitMapLoaded`/`waitPendingClear` 门禁（旧内联注释「travel.go 到 roam」指此统一前置）；
 *   - 起点归一：`prepareOpenSpot`（minClearance=RN_MIN_CLEARANCE||RN0043_MIN_CLEARANCE||6；floor 5m）实时查开阔点 + TP + 清遮挡 + W 200ms 活性探测 + ensureStanding，不写死坐标；
 *   - 距离预算（S11）：MOVE_MS=RN0043_MOVE_MS||700ms（名义步速约 4m/s → ≈2.8m，<6m 净空）；旧 case 写 2s 会跑约 8m 超出净空，按 S11 收紧到 700ms（方向性判据与时长无关）；
 *   - 方向判据（`flows/input.mjs#dirMetrics`）：以按下前 `loc.player.yaw` 建立前=(sin yaw, cos yaw)、右=(-cos yaw, sin yaw)；dist=Math.hypot(dx,dz)；forwardRatio=forward/dist（dist>0.1 才计算，否则 0）；镜头用 `__view.yaw`（viewYaw）前后差 ≤ CAM_TOL=RN_MOVE_CAM_TOL||0.1；
 *   - 等待产品状态驱动：`holdKeyMeasure(page,"w",700)` 内部 `holdKey` down → 等 MOVE_MS → finally up → 等 200ms 稳定后读状态；无固定长 sleep 当就绪判据；
 *   - 硬断言只读产品状态：`loc.player.x/z`、`loc.player.yaw`、`__view.yaw`；动作状态契约 `assertActionStateShape` 全字段；steps 日志中文带单位；先截图/result.json 增量落盘，断言集中结尾，`RN_DEBUG=1` 只记录返回。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置：
 *     S0.1 fixture beforeEach：顶号弹窗检查 → initTestEnv(roam, skipAll, force, ensureOnFoot) → waitMapLoaded/waitPendingClear；afterEach 松键 + 关残余面板
 *     S0.2 spec：prepareOpenSpot(minClearance) → addStep「前置：开阔点」（来源/坐标/净空米/门禁秒）
 *
 *   A1 按住 W 移动（step「按住 W 移动」）
 *     前置：S0 完成，站立、输入活性通过、无遮挡；readActionState 字段契约完整
 *     动作：读 before（x/y/z/yaw/viewYaw/grounded）→ assertActionStateShape → 截图 move-before → `holdKeyMeasure(page,"w",700)`（按住 700ms + 松开后 200ms 采样）返回 run.after 与 metrics{dx,dz,dist,forward,right,forwardRatio,rightRatio,leftRatio,backRatio} → camDelta=|run.after.viewYaw-before.viewYaw|，camStable=camDelta≤0.1 → 截图 move-after
 *     断言：dist>1 米（A0）；forwardRatio>0.75（A1，阈值 RN_MOVE_RATIO 可覆盖）；camStable===true（A2，CAM_TOL 默认 0.1 弧度）；步骤状态位 dist>1 && forwardRatio>0.75 && camStable
 *     证据：move-before.png、move-after.png
 *     结果：角色沿朝向前方移动约 2.8 米（开阔点内）；不消耗资源
 *
 *   Z 收尾：badShots 校验（存在且 >1KB）→ addStep「证据截图」→ attach steps（guard/spot/tp/stance/move/shots）→ RN_DEBUG=1 返回 → 统一 expect（badShots、A0、A1、A2）
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；单 test 顺序链，整链 skip 仅限前置失败）：
 *   - scene：fixture account-ban-modal（顶号）→ skip；initTestEnv !ok（环境初始化失败）→ skip；waitMapLoaded 未 ready（no-loc/player-not-ready/grid-not-ready/pendingH>0/loading-visible）→ skip；prepareOpenSpot guardMapGate 未 ready/载入失败 → skip；findOpenSpot !ok（open-spot 未命中）→ skip；tpToPoint !ok（起点 TP 失败）→ skip
 *   - state：无 state 类 skip（不校验剧情档位/身份/背包）
 *   - inventory：无 inventory 类 skip（不读背包/容器）
 *   - input：guardInputGate 遮挡未清（layout-overlay/世界菜单/面板栈）→ skip；输入未激活（W 200ms 无位移）→ skip；ensureStanding 失败（2.5s 仍为蹲姿 → 姿态归一失败）→ skip
 *
 * 资源预算：无一次性资源（无 markConsumed/registryKey；不读背包/容器/存档槽；纯只读动作校验，afterEach 松键清键）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   move-before.png、move-after.png
 *
 * 断言顺序：动作前后截图/result.json 增量落盘 → badShots 为空 → A0 dist>1 → A1 forwardRatio>0.75 → A2 camStable===true。
 * 预期耗时：约 1–2 分钟（典型 30–60 秒：fixture initTestEnv force+skipAll 约 10–30 秒；prepareOpenSpot 约 5–20 秒；按住 700ms + 松键 200ms；2 张截图/落盘约 1–2 秒；test.setTimeout 上限 300 秒）。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { prepareOpenSpot } from "../flows/action-prep.mjs";
import { readActionState, assertActionStateShape, holdKeyMeasure } from "../flows/input.mjs";

/**
 * ROW-043 按住 W 的方向性：travel.go 到 roam → 开阔点 → 按住 W → 校验位移/朝向/镜头
 *
 * 业务流（单 test，一次前置）：
 *   1. travel.go 到 roam（迈阿密海滨特区）→ prepareOpenSpot 找开阔点并 GM TP
 *   2. 记录按下前状态（位置/朝向）→ 按住 W 700ms → 松开
 *   3. 校验：位移 >1m、位移主要沿朝向前方（forwardRatio）、镜头 yaw 不变
 *
 * 判据：位移在「按下前朝向」上的投影占比（前/右/左/后）+ 镜头 yaw。
 * 时长：case 写 2s；2s × 步行 ~4m/s ≈ 8m 会超出开阔点 6m 净空（跑到边界会污染方向判据），
 *      默认 700ms（≈2.8m，方向性与时长无关）；可用 RN0043_MOVE_MS 覆盖。
 * 证据：移动前/后各一张截图（2 张，>1KB 校验）+ result.json（中文 steps/shots）。
 */
const DEBUG = process.env.RN_DEBUG === "1";
const MIN_CLEARANCE = Number(process.env.RN_MIN_CLEARANCE || process.env.RN0043_MIN_CLEARANCE || 6);
const MOVE_MS = Number(process.env.RN0043_MOVE_MS || 700);
const RATIO_MIN = Number(process.env.RN_MOVE_RATIO || 0.75);
const CAM_TOL = Number(process.env.RN_MOVE_CAM_TOL || 0.1);

const log = (...args) => console.log(new Date().toISOString(), "[chain]", ...args);
const steps = [];
const shots = [];

const seconds = (ms) => `${(Number(ms || 0) / 1000).toFixed(1)} 秒`;
const yesNo = (v) => (v ? "是" : "否");
const sourceLabel = (v) => ({ "spawns.exit_port": "港口出口", "spawns.exit_hotel": "旅馆出口", "spawns.exit_beach": "海滩出口", "spawns.exit_coast": "海岸出口", "spawns.player": "玩家位置" }[v] ?? (v || "-"));

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-043",
      name: "按 W 向前移动",
      module: "进入与准备",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
    }, null, 2));
  } catch { /* ignore */ }
};

const addStep = (testInfo, name, status, message, durationMs = null) => {
  name = humanStepName(name);
  message = humanStepMessage(message);
  steps.push({ name, status, message, durationMs });
  log(`步骤 ${steps.length} ${status} ${name} | ${message}`);
  saveResult(testInfo);
};

const logState = (tag, s) => log(tag, JSON.stringify(s ? {
  x: s.x, y: s.y, z: s.z, yaw: s.yaw, viewYaw: s.viewYaw, grounded: s.grounded,
} : null));

const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 2; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(200);
  }
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  shots.push({ name, label, path: file, size });
  log("截图", name, size + "B", file);
  await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return file;
};

test.describe.configure({ retries: 0 });
test.use({ scene: "roam" }); // travel.go 到具体城市；已在 roam 则复用

test.describe("ROW-043 按住 W 的方向性", () => {
  test("按住 W 沿朝向前方移动，镜头朝向不变（动作前后截图）", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const t0 = Date.now();
    const { page } = game;
    const { guard, spot, tp, stance } = await prepareOpenSpot(page, {
      test, testInfo, minClearance: MIN_CLEARANCE,
    });
    addStep(testInfo, "前置：开阔点", "passed",
      `来源：${sourceLabel(spot?.source)}；坐标：(${spot?.point?.x ?? "?"}, ${spot?.point?.z ?? "?"})；净空：${spot?.clearance ?? "?"} 米；门禁：${seconds(guard?.totalMs)}`);

    const before = await readActionState(page);
    assertActionStateShape(before, expect, "移动前");
    logState("移动前", before);
    await shot(page, testInfo, "move-before.png", "按住 W 前");

    const run = await holdKeyMeasure(page, "w", MOVE_MS);
    const m = run.metrics ?? {};
    const camDelta = +(Math.abs((run.after?.viewYaw ?? 0) - (before.viewYaw ?? 0))).toFixed(3);
    const camStable = camDelta <= CAM_TOL;
    log("移动", JSON.stringify({ dist: m.dist, dx: m.dx, dz: m.dz, forwardRatio: m.forwardRatio, camDelta, ms: MOVE_MS }));
    await shot(page, testInfo, "move-after.png", "按住 W 后");
    addStep(testInfo, "按住 W 移动", (m.dist ?? 0) > 1 && (m.forwardRatio ?? 0) > RATIO_MIN && camStable ? "passed" : "failed",
      `位移 ${m.dist} 米；前方占比 ${m.forwardRatio}；镜头偏移 ${camDelta} 弧度；耗时 ${seconds(Date.now() - t0)}`);

    const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "证据截图", badShots.length ? "failed" : "passed",
      `共 ${shots.length} 张截图；总耗时 ${seconds(Date.now() - t0)}`);
    await testInfo.attach("steps", { body: JSON.stringify({ guard, spot, tp, stance, move: { key: "w", ms: MOVE_MS, metrics: m, camDelta, camStable }, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2), contentType: "application/json" });
    if (DEBUG) { log("调试模式，仅记录"); return; }

    expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    expect(m.dist, `位移应大于 1 米（实际 ${m.dist} 米，前方占比 ${m.forwardRatio}）`).toBeGreaterThan(1);
    expect(m.forwardRatio, `位移应主要沿朝向前方（前方占比 ${m.forwardRatio}，阈值 ${RATIO_MIN}）`).toBeGreaterThan(RATIO_MIN);
    expect(camStable, `镜头朝向不应变化（偏移 ${camDelta} 弧度，阈值 ${CAM_TOL}）`).toBe(true);
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
