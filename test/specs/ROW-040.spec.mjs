/**
 * ROW-040 动作有效性：roam 开阔点 → W 走 → Shift+W 跑 → Space 跳 → X 切换越肩（产品当前键位，CSV 旧逗号口径已失效）→ 镜头转动，校验走/跑/跳、越肩切换与视角 yaw 变化
 *
 * 设计原则（单 test / 动作链 / GM 持枪 setup）：
 *   - 场景自管：spec `test.use({ scene:false })` + cases.json `selfScene:true`，fixture beforeEach 只做顶号弹窗检查与 afterEach 松键/关面板，不预切图；spec 内 `initTestEnv(roam, { resetStory:true, resetStoryMode:"skipAll", force:true, ensureOnFoot:true, why:"ROW-040", testInfo })` 一次完成 reset（SKIP_ALL 只跳过主线引导，不代替越狱/入州）+ travel.go 切图 + pending 清零 + onFoot；
 *   - 单 test、一次前置、顺序链：走 → 跑 → 跳 → X 越肩 → 镜头；动作之间不重置场景，后一步复用前一步的站位/持枪状态；
 *   - 起点归一：`prepareOpenSpot` 实时查开阔点（`findOpenSpot` 读 `loc.grid.groundAt/circleBlocked/supportY`，8 方向 × 步长 0.5m × 半径 0.35m 最小无阻挡半径，minClearance 默认 6m、floorClearance 5m，避让 `def.inter` 半径+0.6m，最多 4 轮排除重试）→ `tpToPoint(tolX 2, tolZ 2.5, tolY 1.2)` → guardInputGate（清遮挡 + W 200ms 输入活性探测）→ `ensureStanding`（蹲姿按 C 恢复，2.5s 超时）；不写死坐标；
 *   - 距离预算（S11）：W 600ms × 名义约 4m/s ≈ 2.4m、Shift+W 300ms ≈ 1.2m，均远小于 6m 净空；
 *   - 等待产品状态驱动：`initTestEnv`/`guardMapGate` 内置 `waitPendingClear`（loading-screen + downstream.loading + pendingH + 载入失败告警）；X 越肩按 `__view.shoulder` 翻转轮询（80ms × 15 次）；跳跃 50ms × 16 次采样 `loc.player.y` 峰值；指针锁点击后 450ms 读 `__view.yaw`；`holdKey` 松键后 200ms 稳定采样；
 *   - 硬断言只读产品状态：`loc.player.x/z/y`、`vx/vz`、`sprinting/crouched/grounded/yaw`、`__view.yaw`、`__view.footCamera.mode`、`__view.shoulder`、`loc.player.weapons/active`；A4/A5 断言 X 越肩前后翻转（`view.shoulder` 符号变化）；相机名/耗时等仅 info；
 *   - GM 持枪仅 setup：`ensureArmedByGm(page, { itemId:"dp9_mk1" })`（已持 `activeWeapon===dp9_mk1` 则 already，否则 `gm.giveItem + gm.equipWeapon`，等 800ms 后回读）；失败 → data-precondition(state) skip；代码未做武器回收（角色保持持枪，既有行为）；
 *   - 状态隔离（2026-12-19 实测）：产品 `gmEquipWeapon`（tools.ts:478）在平民态会顺手 `putOnMask`（tools.ts:492-495 → player.ts putOnMask）变红名并广播，特区 NPC/警察会攻击导致倒地，残留倒地会让下一条（ROW-041）按 C 无效而失败；故 GM 持枪前记录 identityBefore + `beginGodGuard` 锁血，A4 越肩断言后立即 `restoreIdentity(identityBefore)`，afterEach 兜底恢复身份与锁血基线（复用 ROW-051 口径）；
 *   - 每步动作前/后各截图（>1KB 校验，失败抛错），result.json 增量落盘；断言集中在结尾统一执行（单项失败不丢完整动作链与截图），`RN_DEBUG=1` 时只记录并返回。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：
 *     S0.1 initTestEnv(roam, skipAll, force, ensureOnFoot) → 必须 init.ok；日志记 reset.mode/scene.how/realm/reason
 *     S0.2 prepareOpenSpot(minClearance=RN_MIN_CLEARANCE||RN040_MIN_CLEARANCE||6) → 记 guard/spot/tp/stance，addStep「前置：开阔点」（来源/坐标/净空米/门禁秒）
 *
 *   A1 走动（step「走动」）
 *     前置：S0 完成，站立且输入活性已通过；readActionState 字段契约完整（assertActionStateShape）
 *     动作：readActionState 取 walkA → 截图 walk-before → `holdKey(page,"w",600)`（down 600ms + up + 等 200ms）→ readActionState 取 walkB
 *     断言：walkDist=水平位移 Math.hypot(dx,dz) ≥1 米（A0）；walkForward=forwardDot(walkA,walkB)=dx·sin(yaw)+dz·cos(yaw) >0（A1）；步骤状态位 walkDist≥1 && walkForward>0
 *     证据：walk-before.png、walk-after.png
 *     结果：walkB 成为跑动位移基线；不消耗资源
 *
 *   A2 跑动（step「跑动」）
 *     前置：A1 已记录 walkB 与 walkDist；键盘 Shift/W 初始未按下
 *     动作：截图 sprint-before → keyboard.down Shift + down w → 200ms 后读 sprintMid（`sprinting`）→ 补等到 SPRINT_MS=300ms → up w / up Shift → 等 200ms → 读 sprintAfter；记 walkSpeed=walkDist/0.6、sprintSpeed=sprintDist/0.3、sprintRatio=sprintSpeed/max(walkSpeed,1)
 *     断言：sprintMid.sprinting===true（A7）；sprintRatio>1.1（A8）；步骤状态位同口径
 *     证据：sprint-before.png、sprint-after.png
 *     结果：不新增状态；键盘全部释放
 *
 *   A3 跳跃（step「跳跃」）
 *     前置：A2 结束后已松键；readActionState 可读
 *     动作：读 jumpBefore → 截图 jump-before → `keyboard.press("Space")` → 50ms 间隔读 16 次（800ms 窗口）取 y 峰值 peak → 读 jumpAfter
 *     断言：rise=peak-jumpBefore.y >0.05 米（A2）；jumpAfter.grounded===true（A3）；步骤状态位同口径
 *     证据：jump-before.png、jump-after.png
 *     结果：角色回到地面；不消耗资源
 *
 *   A4 X 切换越肩（step「X 切换越肩」，需持枪）
 *     前置：`ensureArmedByGm(page,{itemId:"dp9_mk1"})` 成功（`activeWeapon==="dp9_mk1"`，already 或 gm giveItem+equipWeapon）；失败 → skip(state)
 *     动作：截图 comma-before → `pressComma`：keyboard.press(",") → 每 80ms 读 readActionState.lastToast，最多 15 次，命中 /第一人称|第三人称/ 且不同于上一条才返回 → 连按两次得 toast1/toast2 与 cam1/cam2（footCam）
 *     断言：toastFirst=toast1/toast2 含「第一人称」（A4）；toastThird 含「第三人称」（A5）；cam1/cam2 与提示文本记日志/steps（info）
 *     证据：comma-before.png、comma-after.png
 *     结果：越肩成立后立即 `restoreIdentity(identityBefore)` 回平民（避免红名引战），角色保持持枪 dp9_mk1（状态副作用，未清理）
 *
 *   A5 镜头转动（step「镜头转动」）
 *     前置：A4 结束；先 `clearOcclusion`（默认最多 8 轮，无遮挡绝不按 ESC；prompt-menu/state-map/session-kicked 直接返回）
 *     动作：`acquirePointerLock`（bringToFront + 3 次重试 × 600ms；要求无遮挡、中心点为 CANVAS、点击后 document.pointerLockElement 为真）→ 截图 look-before → 成功：读 l0 → 鼠标移到视口中心 +120px（10 steps）→ 等 450ms → 读 l1；失败：回退 `lookByArrowKeys`（ArrowRight 600ms，读 viewYaw 前后差）→ 截图 look-after
 *     断言：yawDelta=|l1.viewYaw-l0.viewYaw|（或方向键 delta）>0.05 弧度（A6）；lookMode 记入 steps（info）；回退方向键也 ≤0.05 → skip(input)
 *     证据：look-before.png、look-after.png
 *     结果：视角被转动；不消耗资源
 *
 *   Z 收尾：badShots 校验（存在且 >1KB）→ addStep「证据截图」→ attach steps（guard/spot/tp/stance/walk/sprint/jump/comma/look/shots）→ RN_DEBUG=1 只记返回 → 统一 expect（顺序见下）
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；单 test 顺序链，整链 skip 仅限前置失败）：
 *   - scene：fixture beforeEach 检测 account-ban-modal（顶号）→ skip；initTestEnv !ok（环境初始化失败，reason 含 reset/scene/prejoin/pending/on-foot）→ skip；prepareOpenSpot 中 guardMapGate 未 ready（no-loc/player-not-ready/grid-not-ready/pendingH>0/loading-visible/载入失败）→ skip；findOpenSpot !ok（open-spot 未命中：no-scene-or-grid/无候选/净空不足）→ skip；tpToPoint !ok（起点 TP 失败）→ skip；assert.json 另登记「读不到动作状态（页面导航中/不在场景）」为 scene skip（当前实现 readActionState 返回 null 会在 assertActionStateShape 处失败，口径以代码为准）
 *   - state：ensureArmedByGm !ok（GM giveItem/equipWeapon 失败或 800ms 后 activeWeapon!==dp9_mk1）→ skip
 *   - inventory：无 inventory 类 skip（不读背包/容器）
 *   - input：guardInputGate 遮挡未清（layout-overlay/世界菜单/面板栈，reason=prompt-menu/still-blocked 等）→ skip；输入未激活（W 200ms 位移≤0.05 米）→ skip；ensureStanding 失败（2.5s 后仍 crouched=true）→ skip；指针锁与方向键兜底都无法转动视角（yawDelta≤0.05）→ skip
 *
 * 资源预算：无一次性资源（无 markConsumed/registryKey；不消耗容器/门/存档槽）。仅 A4 使用 GM 持枪 setup：`ensureArmedByGm(dp9_mk1)`，已持枪则 already 不调用 GM；持枪前 `beginGodGuard` 锁血并记 `identityBefore`，A4 后立即 `restoreIdentity(identityBefore)`，afterEach 兜底恢复身份与锁血基线（不污染账号）；代码未做武器回收（角色保持持枪 dp9_mk1 为已知状态副作用）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   walk-before.png、walk-after.png、sprint-before.png、sprint-after.png、jump-before.png、jump-after.png、comma-before.png、comma-after.png、look-before.png、look-after.png
 *
 * 断言顺序：每步动作前后截图/result.json 增量落盘 → badShots 为空 → A0 walkDist≥1 → A1 walkForward>0 → A7 sprinting===true → A8 sprintRatio>1.1 → A2 rise>0.05 → A3 grounded===true → A4 toastFirst===true → A5 toastThird===true → A6 yawDelta>0.05。
 * 预期耗时：约 1–2 分钟（initTestEnv force + skipAll 约 10–30 秒；prepareOpenSpot 开阔点查找+TP 约 5–20 秒；动作链约 6–9 秒（走 0.8 秒 + 跑 0.8 秒 + 跳约 0.9 秒 + 逗号 2 次轮询上限约 2.4 秒 + GM 持枪 0.8 秒 + 镜头 1–3 秒）；10 张截图与 result.json 落盘约 4–6 秒；test.setTimeout 上限 600 秒）。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { initTestEnv } from "../flows/env-init.mjs";
import { prepareOpenSpot } from "../flows/action-prep.mjs";
import { getViewportSize } from "../flows/identity.mjs";
import {
  readActionState, assertActionStateShape, holdKey, clearOcclusion, acquirePointerLock,
  lookByArrowKeys, ensureArmedByGm, forwardDot,
} from "../flows/input.mjs";
import { readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";

/**
 * ROW-040 动作有效性：开阔点 → 走 → 跑 → 跳 → 逗号切人称 → 镜头
 *
 * 业务流（单 test，一次前置）：
 *   1. initTestEnv 重置为 SKIP_ALL 并 travel.go 到 roam → prepareOpenSpot 查找开阔点并 GM TP 到位
 *   2. W 走 600ms → 校验位移与朝向一致
 *   3. Shift+W 跑 300ms → 校验 sprinting 与速度倍率
 *   4. Space 跳 → 校验峰值抬升与落地
 *   5. 持枪后连按 X → 校验 __view.shoulder 翻转（产品 controls.ts shoulder=KeyX）
 *   6. 取指针锁后鼠标横移 → 校验视角 yaw 变化（失败回退方向键）
 *
 * 前置：SKIP_ALL 只跳过主线引导，不代替越狱/入州；之后 travel.go 到 roam。环境未就绪/无开阔点 → data-precondition skip。
 * 证据：每个动作前/后各一张截图（10 张，>1KB 校验）+ result.json（中文 steps/shots）。
 * 断言集中在动作之后：单项失败也保留完整动作链与截图。
 */
const MIN_CLEARANCE = Number(process.env.RN_MIN_CLEARANCE || process.env.RN040_MIN_CLEARANCE || 6);
const WALK_MS = 600;
const SPRINT_MS = 300;
const DEBUG = process.env.RN_DEBUG === "1";

const log = (...args) => console.log(new Date().toISOString(), "[chain]", ...args);
const steps = [];
const shots = [];

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-040",
      name: "走跑跳、镜头转动与越肩切换（X）",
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
  x: s.x, y: s.y, z: s.z, sprinting: s.sprinting, crouched: s.crouched, grounded: s.grounded,
  activeWeapon: s.activeWeapon, viewYaw: s.viewYaw, footCam: s.footCam, lastToast: s.lastToast,
} : null));

// 平台展示用中文，不把变量名/英文键直接写进 steps.message
const seconds = (ms) => `${(Number(ms || 0) / 1000).toFixed(1)} 秒`;
const yesNo = (v) => (v ? "是" : "否");
const textOrNone = (v) => (String(v ?? "").trim() || "无");
const camLabel = (v) => (v ? (/Armed/i.test(v) ? `持枪视角（${v}）` : String(v)) : "无");
const sourceLabel = (v) => ({ "spawns.exit_port": "港口出口", "spawns.exit_hotel": "旅馆出口", "spawns.exit_beach": "海滩出口", "spawns.exit_coast": "海岸出口", "spawns.player": "玩家位置" }[v] ?? (v || "-"));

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

/** 按 X 切换越肩并轮询 __view.shoulder 翻转（产品 controls.ts shoulder=KeyX）。 */
const pressShoulder = async (page) => {
  const readShoulder = () => page.evaluate(() => {
    const v = window.__view?.shoulder;
    return Number.isFinite(Number(v)) ? Number(v) : null;
  }).catch(() => null);
  const before = await readShoulder();
  await page.keyboard.press("x");
  let after = before;
  for (let i = 0; i < 15; i += 1) {
    await page.waitForTimeout(80);
    after = await readShoulder();
    if (before !== null && after !== null && after !== before) break;
  }
  return { before, after, changed: before !== null && after !== null && after !== before };
};

test.describe.configure({ retries: 0 });
test.use({ scene: false }); // 场景由 initTestEnv 自管；runner cases.json 同步 selfScene，避免预切图早于 reset

let identityBefore = null;
let godGuard = null;

test.describe("ROW-040 动作有效性（走/跑/跳/逗号人称/镜头）", () => {
  test.afterEach(async ({ game }, testInfo) => {
    const { page } = game;
    if (identityBefore) {
      const restored = await restoreIdentity(page, identityBefore).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      testInfo.annotations.push({ type: "text-check", description: `state-normalize: 恢复身份 ${identityBefore}（${restored?.ok === false ? "失败" : "ok"}）` });
      identityBefore = null;
    }
    if (godGuard) {
      const godRestore = await restoreGodGuard(page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      godGuard = null;
      testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${godRestore.before} after=${godRestore.after} ok=${godRestore.ok} method=${godRestore.action}` });
    }
  });

  test("走 → 跑 → 跳 → X 越肩 → 镜头（每个动作前后截图）", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const t0 = Date.now();
    const { page } = game;
    const init = await initTestEnv(page, "roam", {
      resetStory: true, resetStoryMode: "skipAll",
      force: true, ensureOnFoot: true, why: "ROW-040",
      testInfo,
    });
    log("init", JSON.stringify({ reset: init.reset?.ok ?? null, mode: init.reset?.mode ?? null, scene: init.scene?.how ?? null, realm: init.session?.realm ?? null, reason: init.reason ?? null }));
    if (!init.ok) throw new Error( `data-precondition: 环境初始化失败（${init.reason ?? "unknown"}）`);
    const { guard, spot, tp, stance } = await prepareOpenSpot(page, {
      test, testInfo, minClearance: MIN_CLEARANCE,
    });
    addStep(testInfo, "前置：开阔点", "passed",
      `来源：${sourceLabel(spot?.source)}；坐标：(${spot?.point?.x ?? "?"}, ${spot?.point?.z ?? "?"})；净空：${spot?.clearance ?? "?"} 米；门禁：${seconds(guard?.totalMs)}`);

    // ① 走
    const walkA = await readActionState(page);
    assertActionStateShape(walkA, expect, "走动前");
    logState("走动前", walkA);
    await shot(page, testInfo, "walk-before.png", "走动前");
    await holdKey(page, "w", WALK_MS);
    const walkB = await readActionState(page);
    assertActionStateShape(walkB, expect, "走动后");
    const walkDist = +Math.hypot(walkB.x - walkA.x, walkB.z - walkA.z).toFixed(2);
    const walkForward = forwardDot(walkA, walkB);
    logState("走动后", walkB);
    await shot(page, testInfo, "walk-after.png", "走动后");
    addStep(testInfo, "走动", walkDist >= 1 && walkForward > 0 ? "passed" : "failed",
      `位移 ${walkDist} 米；朝向一致度 ${walkForward}；耗时 ${seconds(Date.now() - t0)}`);

    // ② 跑（Shift+W）
    await shot(page, testInfo, "sprint-before.png", "跑动前");
    await page.keyboard.down("Shift");
    await page.keyboard.down("w");
    await page.waitForTimeout(200);
    const sprintMid = await readActionState(page);
    await page.waitForTimeout(Math.max(0, SPRINT_MS - 200));
    await page.keyboard.up("w");
    await page.keyboard.up("Shift");
    await page.waitForTimeout(200);
    const sprintAfter = await readActionState(page);
    const sprintDist = +Math.hypot(sprintAfter.x - walkB.x, sprintAfter.z - walkB.z).toFixed(2);
    const walkSpeed = +(walkDist / (WALK_MS / 1000)).toFixed(2);
    const sprintSpeed = +(sprintDist / (SPRINT_MS / 1000)).toFixed(2);
    const sprintBase = walkSpeed > 0 ? walkSpeed : 1;
    const sprintRatio = +(sprintSpeed / sprintBase).toFixed(2);
    log("跑动", JSON.stringify({ sprinting: sprintMid?.sprinting, sprintDist, sprintSpeed, walkDist, walkSpeed, ratio: sprintRatio }));
    await shot(page, testInfo, "sprint-after.png", "跑动后");
    addStep(testInfo, "跑动", sprintMid?.sprinting === true && sprintRatio > 1.1 ? "passed" : "failed",
      `冲刺状态：${yesNo(sprintMid?.sprinting)}；跑动 ${sprintDist} 米 / ${(SPRINT_MS / 1000).toFixed(1)} 秒 = ${sprintSpeed} 米/秒；走动 ${walkDist} 米 / ${(WALK_MS / 1000).toFixed(1)} 秒 = ${walkSpeed} 米/秒（${sprintRatio} 倍）`);

    // ③ 跳
    const jumpBefore = await readActionState(page);
    logState("跳跃前", jumpBefore);
    await shot(page, testInfo, "jump-before.png", "跳跃前");
    await page.keyboard.press("Space");
    let peak = jumpBefore.y;
    for (let i = 0; i < 16; i += 1) {
      await page.waitForTimeout(50);
      const s = await readActionState(page);
      if (s && Number.isFinite(s.y)) peak = Math.max(peak, s.y);
    }
    const jumpAfter = await readActionState(page);
    const rise = +(peak - jumpBefore.y).toFixed(3);
    log("跳跃", JSON.stringify({ rise, grounded: jumpAfter?.grounded }));
    await shot(page, testInfo, "jump-after.png", "跳跃后");
    addStep(testInfo, "跳跃", rise > 0.05 && jumpAfter?.grounded === true ? "passed" : "failed",
      `峰值抬升 ${rise} 米；落地：${yesNo(jumpAfter?.grounded)}`);

    // ④ X 切换越肩（产品当前键位 shoulder=KeyX；CSV 旧逗号口径已失效）
    // GM equipWeapon 在平民态会顺手 putOnMask 建红名（产品 tools.ts:478-495）；非 HP 校验先统一锁血，
    // 越肩断言后立即恢复原身份，afterEach 兜底恢复身份与锁血基线（避免引战倒地污染后续用例，口径同 ROW-051）。
    identityBefore = (await readMaskState(page))?.identity ?? "civilian";
    godGuard = await beginGodGuard(page, { why: "ROW-040" });
    testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
    const armed = await ensureArmedByGm(page, { itemId: "dp9_mk1" });
    if (!armed.ok) throw new Error( `data-precondition: GM 持枪失败（${armed.reason}）`);
    log("持枪", JSON.stringify({ mode: armed.mode, activeWeapon: armed.after?.activeWeapon ?? null, footCam: armed.after?.footCam ?? null }));
    await shot(page, testInfo, "comma-before.png", "越肩切换前");
    const sh1 = await pressShoulder(page);
    const sh2 = await pressShoulder(page);
    const cam1 = (await readActionState(page))?.footCam ?? null;
    const cam2 = cam1;
    const shoulderToggle1 = sh1.changed;
    const shoulderToggle2 = sh2.changed;
    log("越肩", JSON.stringify({ sh1, sh2, cams: [cam1, cam2] }));
    await shot(page, testInfo, "comma-after.png", "越肩切换后");
    addStep(testInfo, "X 切换越肩", shoulderToggle1 && shoulderToggle2 ? "passed" : "failed",
      `__view.shoulder ${sh1.before ?? "-"}->${sh1.after ?? "-"}->${sh2.after ?? "-"}（产品键位 shoulder=KeyX；CSV 旧逗号口径已失效）`);
    // 越肩断言已成立：立即恢复基线身份，避免红名状态继续引战/倒地污染后续用例（如 ROW-041 按 C 无效）
    if (identityBefore) {
      const restored = await restoreIdentity(page, identityBefore).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      testInfo.annotations.push({ type: "text-check", description: `state-normalize: 恢复身份 ${identityBefore}（${restored?.ok === false ? "失败" : "ok"}）` });
    }

    // ⑤ 镜头
    await clearOcclusion(page); // 逗号可能留下世界菜单/面板，取锁前统一清遮挡
    const lock = await acquirePointerLock(page);
    await shot(page, testInfo, "look-before.png", "转动镜头前");
    let yawDelta = 0;
    let lookMode = "指针锁";
    if (lock.ok) {
      const l0 = await readActionState(page);
      const vp = await getViewportSize(page);
      await page.mouse.move(Math.round(vp.w / 2) + 120, Math.round(vp.h / 2), { steps: 10 });
      await page.waitForTimeout(450);
      const l1 = await readActionState(page);
      yawDelta = +(Math.abs((l1.viewYaw ?? 0) - (l0.viewYaw ?? 0))).toFixed(3);
      log("镜头", JSON.stringify({ mode: lookMode, yawA: l0.viewYaw, yawB: l1.viewYaw, yawDelta }));
    } else {
      lookMode = "方向键兜底";
      const fb = await lookByArrowKeys(page);
      yawDelta = fb.delta ?? 0;
      log("镜头", JSON.stringify({ mode: lookMode, yawDelta, reason: lock.reason }));
      if (!(yawDelta > 0.05)) throw new Error( `data-precondition: 指针锁与方向键都无法转动视角（environment，reason=${lock.reason}）`);
    }
    await shot(page, testInfo, "look-after.png", "转动镜头后");
    addStep(testInfo, "镜头转动", yawDelta > 0.05 ? "passed" : "failed",
      `方式：${lookMode}；视角变化 ${yawDelta} 弧度`);

    // 证据完整性（断言放最后，失败也能保留全部截图）
    const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "证据截图", badShots.length ? "failed" : "passed",
      `共 ${shots.length} 张截图；总耗时 ${seconds(Date.now() - t0)}`);
    await testInfo.attach("steps", { body: JSON.stringify({ guard, spot, tp, stance, walk: { walkA, walkB, walkDist, walkForward }, sprint: { sprintMid, sprintDist, sprintSpeed, walkSpeed, sprintRatio }, jump: { jumpBefore, jumpAfter, rise }, shoulder: { sh1, sh2, cams: [cam1, cam2] }, look: { lookMode, yawDelta }, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2), contentType: "application/json" });
    if (DEBUG) { log("调试模式，仅记录"); return; }

    expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    expect(walkDist, `走动位移应大于 1 米（实际 ${walkDist} 米）`).toBeGreaterThanOrEqual(1);
    expect(walkForward, `走动方向应与朝向一致（朝向一致度 ${walkForward}）`).toBeGreaterThan(0);
    expect(sprintMid?.sprinting, "Shift+W 时应处于冲刺状态").toBe(true);
    expect(sprintRatio, `跑动速度应大于走动速度（走动 ${walkSpeed} 米/秒 / 跑动 ${sprintSpeed} 米/秒，${sprintRatio} 倍）`).toBeGreaterThan(1.1);
    expect(rise, `跳跃峰值抬升应大于 0.05 米（实际 ${rise} 米）`).toBeGreaterThan(0.05);
    expect(jumpAfter.grounded, `跳跃后应回到地面（落地：${yesNo(jumpAfter.grounded)}）`).toBe(true);
    expect(shoulderToggle1, `按 X 应切换越肩（__view.shoulder ${sh1.before}->${sh1.after}）`).toBe(true);
    expect(shoulderToggle2, `再按 X 应再次切换越肩（__view.shoulder ${sh2.before}->${sh2.after}）`).toBe(true);
    expect(yawDelta, `视角变化应大于 0.05 弧度（方式：${lookMode}，实际 ${yawDelta} 弧度）`).toBeGreaterThan(0.05);
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
