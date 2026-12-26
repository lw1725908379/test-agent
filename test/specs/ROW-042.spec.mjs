/**
 * ROW-042 疾跑动作有效性：roam 开阔点 → W 步行采样速度 → 按住 Shift 疾跑（sprinting=true，速度明显快于步行）→ 松开 Shift 回落（sprinting=false，速度回落）
 *
 * 设计原则（单 test / 速度对比）：
 *   - 前置统一：spec `test.use({ scene:"roam" })` + cases.json `selfScene:true`，由 fixtures beforeEach 命中 `SKIP_ALL_CASES`（041~046）统一 `initTestEnv(roam, { resetStory:true, resetStoryMode:"skipAll", force:true, ensureOnFoot:true, why:"ROW-042" })` + `waitMapLoaded`/`waitPendingClear` 门禁（旧内联注释「travel.go 到 roam」指此统一前置）；
 *   - 起点归一：`prepareOpenSpot`（minClearance=RN_MIN_CLEARANCE||RN042_MIN_CLEARANCE||6；floor 5m）实时查开阔点 + TP + 清遮挡 + W 200ms 活性探测 + ensureStanding；
 *   - 距离预算（S11）：WALK_MS=200ms、ACCEL_MS=80ms，总位移控制在 6m 净空内（避免撞墙导致速度虚降）；名义步行约 4m/s → 200ms ≈0.8m；
 *   - 等待产品状态驱动：`pollSprinting(want)` 用 expect.poll 读 `loc.player.sprinting`，超时 1500ms、间隔 50/100/200ms；`sampleSpeed` 2 次 × 60ms 间隔读 `loc.player.vx/vz`，取 Math.hypot 速度的中位数；无固定长 sleep 当就绪判据；
 *   - 硬断言只读产品状态：`loc.player.sprinting`、`loc.player.vx/vz`（合成速度）；阈值 RATIO_MIN=RN042_RATIO_MIN||1.25（疾跑/步行）、RELEASE_RATIO_MIN=RN042_RELEASE_RATIO||1.15（疾跑/回落）；文案仅 info；
 *   - 键盘在 try/finally 中保证松开 Shift 与 W（W 在 finally 才松，因步行→疾跑→回落共用 W 按住）；先截图/result.json 增量落盘，断言集中结尾，`RN_DEBUG=1` 只记录返回。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置：
 *     S0.1 fixture beforeEach：顶号弹窗检查 → initTestEnv(roam, skipAll, force, ensureOnFoot) → waitMapLoaded/waitPendingClear；afterEach 松键 + 关残余面板
 *     S0.2 spec：prepareOpenSpot(minClearance) → addStep「前置：开阔点」（来源/坐标/净空米/门禁秒）
 *
 *   A1 步行（step「步行」）
 *     前置：S0 完成，站立、输入活性通过、readActionState 契约完整
 *     动作：`keyboard.down("w")` → 等 WALK_MS=200ms → sampleSpeed（2 次 × 60ms，读 vx/vz 取中位数）→ assertActionStateShape → 截图 sprint-before
 *     断言：步骤状态位 (walkSpeed??0)>0.5 米/秒；最终 hard：walkSpeed>0.5 米/秒（A0）；速度记日志/steps（info）
 *     证据：sprint-before.png
 *     结果：walkSpeed 作为疾跑倍率基准；W 保持按住进入下一步
 *
 *   A2 疾跑（step「疾跑」）
 *     前置：A1 已得 walkSpeed，W 仍按住
 *     动作：`keyboard.down("Shift")` → pollSprinting(true)（≤1500ms）→ 等 ACCEL_MS=80ms → sampleSpeed → 截图 sprint-after；sprintRatio=sprintSpeed/max(walkSpeed,1)
 *     断言：sprintingDuring===true（A1）；sprintRatio>RATIO_MIN（默认 1.25，A2）；步骤状态位同口径
 *     证据：sprint-after.png
 *     结果：sprintSpeed 作为回落后对比基准
 *
 *   A3 松开回落（step「松开回落」）
 *     前置：A2 已得 sprintSpeed，Shift 与 W 按住
 *     动作：截图 release-before → `keyboard.up("Shift")` → pollSprinting(false)（≤1500ms）→ 等 ACCEL_MS=80ms → sampleSpeed → 截图 release-after；releaseRatio=sprintSpeed/max(releasedSpeed,1)
 *     断言：sprintingAfter===false（A3）；releaseRatio>RELEASE_RATIO_MIN（默认 1.15，A4）；步骤状态位同口径
 *     证据：release-before.png、release-after.png
 *     结果：finally 松开 Shift 与 W，角色回到步态
 *
 *   Z 收尾：重算 finalRatio/finalReleaseRatio → badShots 校验（存在且 >1KB）→ addStep「证据截图」→ attach steps（guard/spot/tp/stance/sprint/shots）→ RN_DEBUG=1 返回 → 统一 expect（badShots、A0、A1、A2、A3、A4）；finally 必跑 key up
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
 *   sprint-before.png、sprint-after.png、release-before.png、release-after.png
 *
 * 断言顺序：每步动作前后截图/result.json 增量落盘 → badShots 为空 → A0 walkSpeed>0.5 → A1 sprintingDuring===true → A2 finalRatio>1.25 → A3 sprintingAfter===false → A4 finalReleaseRatio>1.15（finally 松开 Shift/W）。
 * 预期耗时：约 1–2 分钟（典型 30–60 秒：fixture initTestEnv force+skipAll 约 10–30 秒；prepareOpenSpot 约 5–20 秒；动作采样 <3 秒（200ms 步行 + 2×60ms 采样 + ≤1500ms×2 状态轮询 + 80ms×2 稳定）；4 张截图/落盘约 2–3 秒；test.setTimeout 上限 300 秒）。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { prepareOpenSpot } from "../flows/action-prep.mjs";
import { readActionState, assertActionStateShape } from "../flows/input.mjs";

/**
 * ROW-042 疾跑动作有效性：travel.go 到 roam → 开阔点 → 步行 → Shift 疾跑 → 松开回落
 *
 * 业务流（单 test，一次前置）：
 *   1. travel.go 到 roam（迈阿密海滨特区）→ prepareOpenSpot 找开阔点并 GM TP
 *   2. W 步行 → 采样速度基线
 *   3. 按住 Shift → 轮询 sprinting=true，采样疾跑速度（应明显快于步行）
 *   4. 松开 Shift → 轮询 sprinting=false，采样回落速度（应低于疾跑）
 *
 * 判据：loc.player.vx/vz 速度 + loc.player.sprinting；位移控制在开阔点净空内，避免撞墙导致速度回落。
 * 证据：疾跑前/中、松开前/后各一张截图（4 张，>1KB 校验）+ result.json（中文 steps/shots）。
 * 断言集中在动作之后：单项失败也保留完整动作链与截图。
 */
const DEBUG = process.env.RN_DEBUG === "1";
const MIN_CLEARANCE = Number(process.env.RN_MIN_CLEARANCE || process.env.RN042_MIN_CLEARANCE || 6);
const WALK_MS = 200;        // 步行基线；总位移控制在 6m 净空内
const ACCEL_MS = 80;        // 状态切换后的稳定时间
const RATIO_MIN = Number(process.env.RN042_RATIO_MIN || 1.25);              // 疾跑 / 步行 速度比下限
const RELEASE_RATIO_MIN = Number(process.env.RN042_RELEASE_RATIO || 1.15);  // 疾跑 / 回落后 速度比下限

const log = (...args) => console.log(new Date().toISOString(), "[chain]", ...args);
const steps = [];
const shots = [];

const seconds = (ms) => `${(Number(ms || 0) / 1000).toFixed(1)} 秒`;
const yesNo = (v) => (v ? "是" : "否");
const sourceLabel = (v) => ({ "spawns.exit_port": "港口出口", "spawns.exit_hotel": "旅馆出口", "spawns.exit_beach": "海滩出口", "spawns.exit_coast": "海岸出口", "spawns.player": "玩家位置" }[v] ?? (v || "-"));

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-042",
      name: "按 Shift 疾跑",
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
  sprinting: s.sprinting, crouched: s.crouched, grounded: s.grounded, vx: s.vx, vz: s.vz, footCam: s.footCam,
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

const speedOf = (s) => (s ? +Math.hypot(s.vx ?? 0, s.vz ?? 0).toFixed(2) : null);

/** 连续采样取中位数（减少帧抖动）。 */
async function sampleSpeed(page, n = 2, gapMs = 60) {
  const vals = [];
  for (let i = 0; i < n; i += 1) {
    await page.waitForTimeout(gapMs);
    const v = speedOf(await readActionState(page));
    if (v !== null) vals.push(v);
  }
  vals.sort((a, b) => a - b);
  return vals.length ? vals[Math.floor(vals.length / 2)] : null;
}

/** 轮询疾跑状态到目标值。 */
async function pollSprinting(page, want, label) {
  await expect.poll(async () => (await readActionState(page))?.sprinting, {
    timeout: 1_500,
    intervals: [50, 100, 200],
    message: `${label}：sprinting 未变为 ${want}`,
  }).toBe(want);
  return readActionState(page);
}

test.describe.configure({ retries: 0 });
test.use({ scene: "roam" }); // travel.go 到具体城市；已在 roam 则复用

test.describe("ROW-042 按 Shift 疾跑", () => {
  test("步行 → Shift 疾跑 → 松开回落（动作前后截图）", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const t0 = Date.now();
    const { page } = game;
    const { guard, spot, tp, stance } = await prepareOpenSpot(page, {
      test, testInfo, minClearance: MIN_CLEARANCE,
    });
    addStep(testInfo, "前置：开阔点", "passed",
      `来源：${sourceLabel(spot?.source)}；坐标：(${spot?.point?.x ?? "?"}, ${spot?.point?.z ?? "?"})；净空：${spot?.clearance ?? "?"} 米；门禁：${seconds(guard?.totalMs)}`);

    let walkSpeed = null;
    let sprintSpeed = null;
    let releasedSpeed = null;
    let sprintingDuring = null;
    let sprintingAfter = null;

    try {
      // ① 步行基线
      await page.keyboard.down("w");
      await page.waitForTimeout(WALK_MS);
      walkSpeed = await sampleSpeed(page);
      assertActionStateShape(await readActionState(page), expect, "步行");
      log("步行", JSON.stringify({ walkSpeed }));
      await shot(page, testInfo, "sprint-before.png", "疾跑前（步行）");
      addStep(testInfo, "步行", (walkSpeed ?? 0) > 0.5 ? "passed" : "failed", `速度 ${walkSpeed} 米/秒`);

      // ② Shift 疾跑
      await page.keyboard.down("Shift");
      const sprintState = await pollSprinting(page, true, "疾跑");
      sprintingDuring = sprintState?.sprinting ?? null;
      await page.waitForTimeout(ACCEL_MS);
      sprintSpeed = await sampleSpeed(page);
      logState("疾跑中", await readActionState(page));
      await shot(page, testInfo, "sprint-after.png", "疾跑中");
      const ratioBase = walkSpeed > 0 ? walkSpeed : 1;
      const ratio = +(sprintSpeed / ratioBase).toFixed(2);
      addStep(testInfo, "疾跑", sprintingDuring === true && ratio > RATIO_MIN ? "passed" : "failed",
        `冲刺状态：${yesNo(sprintingDuring)}；速度 ${sprintSpeed} 米/秒；相对步行 ${ratio} 倍`);

      // ③ 松开 Shift 回落
      await shot(page, testInfo, "release-before.png", "松开 Shift 前");
      await page.keyboard.up("Shift");
      const releaseState = await pollSprinting(page, false, "松开 Shift");
      sprintingAfter = releaseState?.sprinting ?? null;
      await page.waitForTimeout(ACCEL_MS);
      releasedSpeed = await sampleSpeed(page);
      logState("松开后", await readActionState(page));
      await shot(page, testInfo, "release-after.png", "松开 Shift 后");
      const releaseBase = releasedSpeed > 0 ? releasedSpeed : 1;
      const releaseRatio = +(sprintSpeed / releaseBase).toFixed(2);
      addStep(testInfo, "松开回落", sprintingAfter === false && releaseRatio > RELEASE_RATIO_MIN ? "passed" : "failed",
        `冲刺状态：${yesNo(sprintingAfter)}；速度 ${releasedSpeed} 米/秒；相对疾跑回落 ${releaseRatio} 倍`);

      const finalRatio = +(sprintSpeed / ratioBase).toFixed(2);
      const finalReleaseRatio = +(sprintSpeed / releaseBase).toFixed(2);
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      addStep(testInfo, "证据截图", badShots.length ? "failed" : "passed",
        `共 ${shots.length} 张截图；总耗时 ${seconds(Date.now() - t0)}`);
      await testInfo.attach("steps", { body: JSON.stringify({ guard, spot, tp, stance, sprint: { walkSpeed, sprintSpeed, releasedSpeed, sprintingDuring, sprintingAfter, ratio: finalRatio, releaseRatio: finalReleaseRatio }, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2), contentType: "application/json" });
      if (DEBUG) { log("调试模式，仅记录"); return; }

      expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
      expect(walkSpeed, `步行速度应可测（实际 ${walkSpeed} 米/秒）`).toBeGreaterThan(0.5);
      expect(sprintingDuring, `按住 Shift+W 时应处于冲刺状态（当前：${yesNo(sprintingDuring)}）`).toBe(true);
      expect(finalRatio, `疾跑速度应明显快于步行（疾跑 ${sprintSpeed} 米/秒 / 步行 ${walkSpeed} 米/秒，${finalRatio} 倍，阈值 ${RATIO_MIN}）`).toBeGreaterThan(RATIO_MIN);
      expect(sprintingAfter, `松开 Shift 后应退出冲刺（当前：${yesNo(sprintingAfter)}）`).toBe(false);
      expect(finalReleaseRatio, `松开后速度应回落（疾跑 ${sprintSpeed} 米/秒 / 回落 ${releasedSpeed} 米/秒，${finalReleaseRatio} 倍，阈值 ${RELEASE_RATIO_MIN}）`).toBeGreaterThan(RELEASE_RATIO_MIN);
    } finally {
      await page.keyboard.up("Shift").catch(() => undefined);
      await page.keyboard.up("w").catch(() => undefined);
    }
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
