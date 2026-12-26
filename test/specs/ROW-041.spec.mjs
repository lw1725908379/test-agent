/**
 * ROW-041 蹲下/起身动作有效性：roam 开阔点 → 按 C 蹲下（crouched=true + 镜头下降）→ 再按 C 起身（crouched=false + 镜头回升）
 *
 * 设计原则（单 test / 按键状态切换）：
 *   - 前置统一：spec `test.use({ scene:"roam" })`；cases.json 标 `selfScene:true`，但 spec 主体不自行 initTestEnv——由 fixtures.mjs beforeEach 命中 `SKIP_ALL_CASES`（041~046）统一执行 `initTestEnv(roam, { resetStory:true, resetStoryMode:"skipAll", force:true, ensureOnFoot:true, why:"ROW-041" })` + `waitMapLoaded`/`waitPendingClear` 门禁（旧内联注释「travel.go 到 roam」即指此统一前置；SKIP_ALL 只跳过主线引导，不代替越狱/入州）；
 *   - 起点归一：`prepareOpenSpot`（minClearance=RN_MIN_CLEARANCE||RN041_MIN_CLEARANCE||RN040_MIN_CLEARANCE||6；floor 5m）实时查开阔点并 TP，清遮挡 + W 200ms 输入活性探测 + 姿态归一 ensureStanding（避免上一条残留蹲姿）；
 *   - 等待产品状态驱动：`pollCrouched` 用 expect.poll 读 `loc.player.crouched`，超时 3000ms、间隔 150/300/600ms；镜头高度 `pollCamDelta` 读 `__view.camera.position.y`（产品 CROUCH_TRANSITION_SEC=0.4 逐帧插值），超时 3000ms，阈值 CAM_TOL=RN041_CAM_TOL||0.1 米；
 *   - 硬断言只读产品状态：`crouched`（`loc.player.crouched`）与 `camY`（`__view.camera.position.y`）；状态字段契约 `assertActionStateShape` 覆盖 ACTION_STATE_KEYS；提示/文案/镜头名等仅 info；
 *   - 按 C 直接 `page.keyboard.press("c")`（前置已清遮挡并确认输入活性，避免菜单吞键）；先截图/result.json 增量落盘，断言集中结尾，`RN_DEBUG=1` 只记录返回。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置：
 *     S0.1 fixture beforeEach：顶号弹窗检查 → `initTestEnv(roam, skipAll, force, ensureOnFoot)` → `waitMapLoaded`/`waitPendingClear` 门禁；afterEach 松键 + 关残余面板
 *     S0.2 spec：`prepareOpenSpot(minClearance)` → 记 guard/spot/tp/stance，addStep「前置：开阔点」（来源/坐标/净空米/门禁秒）
 *
 *   A1 蹲下（step「蹲下」）
 *     前置：S0 完成，角色站立、输入活性通过；readActionState 字段契约完整
 *     动作：读 crouchBefore（crouched/camY）→ 截图 crouch-before → `keyboard.press("c")` → `pollCrouched(true)` 轮询 crouched===true（≤3s）→ 读 crouchAfter → 若 camDrop=crouchBefore.camY-crouchAfter.camY ≤ CAM_TOL 再 `pollCamDelta(base=crouchBefore, dir=+1)`（≤3s）
 *     断言：crouchAfter.crouched===true（A0）；camDrop>CAM_TOL（默认 0.1 米，A1）；步骤状态位同口径
 *     证据：crouch-before.png、crouch-after.png
 *     结果：角色处于蹲姿，作为起身步骤基线；不消耗资源
 *
 *   A2 起身（step「起身」）
 *     前置：A1 后 crouched=true
 *     动作：读 standBefore → 截图 stand-before → `keyboard.press("c")` → `pollCrouched(false)`（≤3s）→ 读 standAfter → 若 camRise=standAfter.camY-standBefore.camY ≤ CAM_TOL 再 `pollCamDelta(base=standBefore, dir=-1)`（≤3s）
 *     断言：standAfter.crouched===false（A2）；camRise>CAM_TOL（默认 0.1 米，A3）；步骤状态位同口径
 *     证据：stand-before.png、stand-after.png
 *     结果：角色恢复站立（用例结束姿态与起点一致）
 *
 *   Z 收尾：badShots 校验（存在且 >1KB）→ addStep「证据截图」→ attach steps（guard/spot/tp/stance/crouch/stand/shots）→ RN_DEBUG=1 返回 → 统一 expect（badShots、A0、A1、A2、A3）
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；单 test 顺序链，整链 skip 仅限前置失败）：
 *   - scene：fixture beforeEach account-ban-modal（顶号）→ skip；initTestEnv !ok（环境初始化失败）→ skip；waitMapLoaded 未 ready（no-loc/player-not-ready/grid-not-ready/pendingH>0/loading-visible）→ skip；prepareOpenSpot guardMapGate 未 ready/载入失败 → skip；findOpenSpot !ok（open-spot 未命中）→ skip；tpToPoint !ok（起点 TP 失败）→ skip
 *   - state：无 state 类 skip（不校验剧情档位/身份/背包）
 *   - inventory：无 inventory 类 skip（不读背包/容器）
 *   - input：guardInputGate 遮挡未清（layout-overlay/世界菜单/面板栈）→ skip；输入未激活（W 200ms 无位移）→ skip；ensureStanding 失败（2.5s 仍为蹲姿 → 姿态归一失败）→ skip
 *
 * 资源预算：无一次性资源（无 markConsumed/registryKey；不读背包/容器/存档槽；只读动作校验，唯一副作用是角色姿态/位置，afterEach releaseAllKeys 松键）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   crouch-before.png、crouch-after.png、stand-before.png、stand-after.png
 *
 * 断言顺序：每步动作前后截图/result.json 增量落盘 → badShots 为空 → A0 crouched===true → A1 camDrop>CAM_TOL → A2 crouched===false → A3 camRise>CAM_TOL。
 * 预期耗时：约 1–2 分钟（典型 30–60 秒：fixture initTestEnv force+skipAll 约 10–30 秒；prepareOpenSpot 约 5–20 秒；蹲/起各含轮询上限 3 秒 + 镜头过渡 0.4 秒；4 张截图/落盘约 2–3 秒；test.setTimeout 上限 300 秒）。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { prepareOpenSpot } from "../flows/action-prep.mjs";
import { readActionState, assertActionStateShape } from "../flows/input.mjs";

/**
 * ROW-041 蹲下/起身动作有效性：travel.go 到 roam → 开阔点 → C 蹲下 → C 起身
 *
 * 业务流（单 test，一次前置）：
 *   1. travel.go 到 roam（迈阿密海滨特区）→ prepareOpenSpot 找开阔点并 GM TP
 *   2. 按 C → 轮询 crouched=true，镜头高度下降
 *   3. 再按 C → 轮询 crouched=false，镜头高度回升
 *
 * 判据：loc.player.crouched + __view.camera.position.y（实测蹲下 1.872→1.419，起身回升 ~0.43m）。
 * 证据：蹲下/起身前后各一张截图（4 张，>1KB 校验）+ result.json（中文 steps/shots）。
 * 断言集中在动作之后：单项失败也保留完整动作链与截图。
 */
const DEBUG = process.env.RN_DEBUG === "1";
const CAM_TOL = Number(process.env.RN041_CAM_TOL || 0.1);
const MIN_CLEARANCE = Number(process.env.RN_MIN_CLEARANCE || process.env.RN041_MIN_CLEARANCE || process.env.RN040_MIN_CLEARANCE || 6);

const log = (...args) => console.log(new Date().toISOString(), "[chain]", ...args);
const steps = [];
const shots = [];

const seconds = (ms) => `${(Number(ms || 0) / 1000).toFixed(1)} 秒`;
const yesNo = (v) => (v ? "是" : "否");
const sourceLabel = (v) => ({ "spawns.exit_port": "港口出口", "spawns.exit_hotel": "旅馆出口", "spawns.exit_beach": "海滩出口", "spawns.exit_coast": "海岸出口", "spawns.player": "玩家位置" }[v] ?? (v || "-"));

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-041",
      name: "按 C 切换蹲下与起身",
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
  crouched: s.crouched, grounded: s.grounded, camY: s.camY, footCam: s.footCam,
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

/** 相机高度逐帧插值（CROUCH_TRANSITION_SEC=0.4），轮询到预期变化。 */
async function pollCamDelta(page, base, dir) {
  let last = 0;
  let lastCam = base.camY;
  await expect.poll(async () => {
    const s = await readActionState(page);
    lastCam = s?.camY ?? base.camY;
    last = dir > 0 ? +(base.camY - lastCam).toFixed(3) : +(lastCam - base.camY).toFixed(3);
    return last;
  }, { timeout: 3_000, intervals: [150, 300, 600] }).toBeGreaterThan(CAM_TOL);
  return last;
}

/** 轮询姿态到目标值（true=蹲下 / false=站立）。 */
async function pollCrouched(page, want, label) {
  await expect.poll(async () => (await readActionState(page))?.crouched, {
    timeout: 3_000,
    intervals: [150, 300, 600],
    message: `${label}：姿态未变为 ${want ? "蹲下" : "站立"}`,
  }).toBe(want);
  return readActionState(page);
}

test.describe.configure({ retries: 0 });
test.use({ scene: "roam" }); // travel.go 到具体城市；已在 roam 则复用

test.describe("ROW-041 按 C 切换蹲下与起身", () => {
  test("C 蹲下 → C 起身（动作前后截图）", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const t0 = Date.now();
    const { page } = game;
    const { guard, spot, tp, stance } = await prepareOpenSpot(page, {
      test, testInfo, minClearance: MIN_CLEARANCE,
    });
    addStep(testInfo, "前置：开阔点", "passed",
      `来源：${sourceLabel(spot?.source)}；坐标：(${spot?.point?.x ?? "?"}, ${spot?.point?.z ?? "?"})；净空：${spot?.clearance ?? "?"} 米；门禁：${seconds(guard?.totalMs)}`);

    // ① 蹲下
    const crouchBefore = await readActionState(page);
    assertActionStateShape(crouchBefore, expect, "蹲下前");
    logState("蹲下前", crouchBefore);
    await shot(page, testInfo, "crouch-before.png", "蹲下前");
    await page.keyboard.press("c");
    const crouchAfter = await pollCrouched(page, true, "蹲下");
    assertActionStateShape(crouchAfter, expect, "蹲下后");
    let camDrop = +(crouchBefore.camY - crouchAfter.camY).toFixed(3);
    if (!(camDrop > CAM_TOL)) camDrop = await pollCamDelta(page, crouchBefore, +1);
    logState("蹲下后", crouchAfter);
    await shot(page, testInfo, "crouch-after.png", "蹲下后");
    addStep(testInfo, "蹲下", crouchAfter.crouched === true && camDrop > CAM_TOL ? "passed" : "failed",
      `姿态：${crouchAfter.crouched ? "蹲下" : "站立"}；镜头下降 ${camDrop} 米；耗时 ${seconds(Date.now() - t0)}`);

    // ② 起身
    const standBefore = await readActionState(page);
    await shot(page, testInfo, "stand-before.png", "起身前");
    await page.keyboard.press("c");
    const standAfter = await pollCrouched(page, false, "起身");
    assertActionStateShape(standAfter, expect, "起身后");
    let camRise = +(standAfter.camY - standBefore.camY).toFixed(3);
    if (!(camRise > CAM_TOL)) camRise = await pollCamDelta(page, standBefore, -1);
    logState("起身后", standAfter);
    await shot(page, testInfo, "stand-after.png", "起身后");
    addStep(testInfo, "起身", standAfter.crouched === false && camRise > CAM_TOL ? "passed" : "failed",
      `姿态：${standAfter.crouched ? "蹲下" : "站立"}；镜头回升 ${camRise} 米；耗时 ${seconds(Date.now() - t0)}`);

    // 证据完整性（断言放最后）
    const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "证据截图", badShots.length ? "failed" : "passed",
      `共 ${shots.length} 张截图；总耗时 ${seconds(Date.now() - t0)}`);
    await testInfo.attach("steps", { body: JSON.stringify({ guard, spot, tp, stance, crouch: { before: crouchBefore, after: crouchAfter, camDrop }, stand: { before: standBefore, after: standAfter, camRise }, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2), contentType: "application/json" });
    if (DEBUG) { log("调试模式，仅记录"); return; }

    expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    expect(crouchAfter.crouched, `按 C 后应为蹲姿（当前：${yesNo(crouchAfter.crouched)}）`).toBe(true);
    expect(camDrop, `蹲下后镜头应下降大于 ${CAM_TOL} 米（实际 ${camDrop} 米）`).toBeGreaterThan(CAM_TOL);
    expect(standAfter.crouched, `再按 C 后应恢复站立（当前：${yesNo(standAfter.crouched)}）`).toBe(false);
    expect(camRise, `起身后镜头应回升大于 ${CAM_TOL} 米（实际 ${camRise} 米）`).toBeGreaterThan(CAM_TOL);
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
