/**
 * ROW-044 按住 D 的方向性：roam 开阔点 → 记录按下前位置/朝向 → 按住 D 700ms → 校验位移 >1m、位移主要沿自身右侧（rightRatio>0.75）、镜头 yaw 偏移 ≤0.1 弧度
 *
 * 设计原则（单 test / 公共执行层 `flows/move-direction.mjs#performMoveDirection`）：
 *   - 前置统一：spec `test.use({ scene:"roam" })` + cases.json `selfScene:true`，fixtures beforeEach 命中 `SKIP_ALL_CASES`（041~046）统一 `initTestEnv(roam, { resetStory:true, resetStoryMode:"skipAll", force:true, ensureOnFoot:true, why:"ROW-044" })` + `waitMapLoaded`/`waitPendingClear` 门禁（旧内联注释「travel.go 到 roam」指此统一前置）；
 *   - `performMoveDirection` 统一承担：prepareOpenSpot（minClearance=RN_MIN_CLEARANCE||RN0044_MIN_CLEARANCE||6；floor 5m；实时查开阔点 + TP + 清遮挡 + W 200ms 活性探测 + ensureStanding）→ 读 before + assertActionStateShape → 截图 move-before → holdKeyMeasure(key, moveMs) → 计算 camDelta/camStable → 截图 move-after → addStep「按住 D 向右侧移动」→ 证据完整性校验（badShots 非空直接 throw）→ attach steps；业务 expect 留在 spec 以保证 assert.json specLocation 指向 spec 行；
 *   - 距离预算（S11）：moveMs=RN0044_MOVE_MS||700ms（名义步速约 4m/s → ≈2.8m，<6m 净空）；
 *   - 方向判据（`dirMetrics`）：按按下前 `loc.player.yaw` 建立前=(sin yaw, cos yaw)、右=(-cos yaw, sin yaw)；dist=Math.hypot(dx,dz)；rightRatio=right/dist（dist>0.1 才计算，否则 0）；镜头用 `__view.yaw` 差 ≤ CAM_TOL=RN_MOVE_CAM_TOL||0.1；
 *   - 硬断言只读产品状态：`loc.player.x/z`、`loc.player.yaw`、`__view.yaw`；RATIO_MIN=RN_MOVE_RATIO||0.75；无固定长 sleep 当就绪判据；先截图/result.json 增量落盘，断言在 spec 内统一执行，`RN_DEBUG=1` 时 flow 完成后直接返回不判断言。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置：
 *     S0.1 fixture beforeEach：顶号弹窗检查 → initTestEnv(roam, skipAll, force, ensureOnFoot) → waitMapLoaded/waitPendingClear；afterEach 松键 + 关残余面板
 *     S0.2 `performMoveDirection`（spec 传入 test/expect/caseId=ROW-044/name=按住 D 向右侧移动/key=d/ratioKey=rightRatio/label=右/moveMs=700/minClearance/ratioMin=0.75/camTol=0.1）：prepareOpenSpot → addStep「前置：开阔点」（来源/坐标/净空米/门禁秒）
 *
 *   A1 按住 D 向右侧移动（step「按住 D 向右侧移动」）
 *     前置：S0 完成，站立、输入活性通过、无遮挡；readActionState 字段契约完整
 *     动作：读 before（x/y/z/yaw/viewYaw/grounded）→ assertActionStateShape → 截图 move-before → `holdKeyMeasure(page,"d",700)`（按住 700ms + 松开后 200ms 采样）→ metrics{dx,dz,dist,forward,right,forwardRatio,rightRatio,leftRatio,backRatio} → camDelta=|after.viewYaw-before.viewYaw|，camStable=camDelta≤camTol → 截图 move-after
 *     断言：dist>1 米（A0）；rightRatio>0.75（A1，阈值 RN_MOVE_RATIO）；camStable===true（A2，阈值 RN_MOVE_CAM_TOL||0.1 弧度）；flow 内另校验 before 字段契约与 badShots 非空 throw；步骤状态位 dist>1 && rightRatio>ratioMin && camStable
 *     证据：move-before.png、move-after.png
 *     结果：角色向自身右侧移动约 2.8 米（开阔点内）；不消耗资源
 *
 *   Z 收尾：flow 已写 result.json/steps 并 attach steps（guard/spot/tp/stance/move/shots）→ RN_DEBUG=1 返回 → spec 统一 expect（A0、A1、A2）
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
 * 断言顺序：动作前后截图/result.json 增量落盘 → flow 证据完整性（badShots 非空 throw）→ spec 统一断言 A0 dist>1 → A1 rightRatio>0.75 → A2 camStable===true。
 * 预期耗时：约 1–2 分钟（典型 30–60 秒：fixture initTestEnv force+skipAll 约 10–30 秒；prepareOpenSpot 约 5–20 秒；按住 700ms + 松键 200ms；2 张截图/落盘约 1–2 秒；未显式 test.setTimeout，沿用 playwright.config.mjs 默认 300 秒上限）。
 */

import { test, expect } from "../fixtures.mjs";
import { performMoveDirection } from "../flows/move-direction.mjs";

/**
 * ROW-044 按住 D 的方向性：travel.go 到 roam → 开阔点 → 按住 D → 校验位移/右向占比/镜头
 *
 * 业务流（单 test，一次前置）：
 *   1. travel.go 到 roam（迈阿密海滨特区）→ prepareOpenSpot 找开阔点并 GM TP
 *   2. 记录按下前状态 → 按住 D 700ms → 松开
 *   3. 校验：位移 >1m、位移主要沿自身右侧（rightRatio）、镜头 yaw 不变
 *
 * 判据：位移在「按下前朝向」上的投影占比（前/右/左/后）+ 镜头 yaw。
 * 时长：700ms ≈2.8m，控制在开阔点 6m 净空内；可用 RN0044_MOVE_MS 覆盖。
 * 证据：移动前/后各一张截图（2 张，>1KB 校验）+ result.json（中文 steps/shots）。
 */
const DEBUG = process.env.RN_DEBUG === "1";
const MIN_CLEARANCE = Number(process.env.RN_MIN_CLEARANCE || process.env.RN0044_MIN_CLEARANCE || 6);
const MOVE_MS = Number(process.env.RN0044_MOVE_MS || 700);
const RATIO_MIN = Number(process.env.RN_MOVE_RATIO || 0.75);
const CAM_TOL = Number(process.env.RN_MOVE_CAM_TOL || 0.1);

test.describe.configure({ retries: 0 });
test.use({ scene: "roam" }); // travel.go 到具体城市；已在 roam 则复用

test.describe("ROW-044 按住 D 的方向性", () => {
  test("按住 D 向自身右侧移动，镜头朝向不变（动作前后截图）", async ({ game }, testInfo) => {
    const { page } = game;
    const r = await performMoveDirection(page, testInfo, {
      test, expect,
      caseId: "ROW-044", name: "按住 D 向右侧移动",
      key: "d", ratioKey: "rightRatio", label: "右",
      moveMs: MOVE_MS, minClearance: MIN_CLEARANCE, ratioMin: RATIO_MIN, camTol: CAM_TOL,
    });
    if (DEBUG) return;
    expect(r.m.dist, `位移应大于 1 米（实际 ${r.m.dist} 米，右向占比 ${r.m.rightRatio}）`).toBeGreaterThan(1);
    expect(r.m.rightRatio, `位移应主要沿自身右侧（右向占比 ${r.m.rightRatio}，阈值 ${RATIO_MIN}）`).toBeGreaterThan(RATIO_MIN);
    expect(r.camStable, `镜头朝向不应变化（偏移 ${r.camDelta} 弧度，阈值 ${CAM_TOL}）`).toBe(true);
  });
});
