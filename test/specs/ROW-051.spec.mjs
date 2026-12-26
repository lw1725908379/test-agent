/**
 * ROW-051 失去窗口焦点后不持续移动或开火：环境归一+开阔点 → 移动基线 → 开火基线（GM 补枪+指针锁）→ 失焦 3s（位移/输入清零/lastShotT）→ 恢复对照 → finally 清理
 * 一句话目的：验证 window blur → release() 产品契约：失焦期间 3 秒位移 <0.3 米、按键 0 个/fireHeld=false/intent.mz=0、已建立开火基线时 lastShotT 不变，恢复焦点后重新按 W 能移动。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test / 一次前置：initTestEnv(roam, force, 不 resetStory) 归一场景；只读用例，不改剧情/背包（skipAll 会写 guide.flags.skipped，不用于本输入类用例）
 *   - selfScene：test.use({ scene:false })，由 spec 自己 initTestEnv；开阔点由产品数据实时解析（prepareOpenSpot，不写死坐标），预留行程 runwayMeters=3 → 需求净空 ≥ max(6, 3+1.5)=6 米
 *   - 移动距离预算：planMoveRunway({ clearance, wantMs:700, speed:4.0 米/秒, margin:0.8, minUsable:0.8 }) 按净空收紧按压时长（预期位移 = min(速度×时长, 可用净空)）；net 不足 → data-precondition skip 不判 fail；
 *     基线用 probeMoveDirections 依次转 0/90/180/270° 探测（避开朝向/落点偏差/装饰物碰撞），四向均堵 → skip 不判 fail
 *   - 开火基线：有枪且 activeWeapon 非空才取指针锁（acquirePointerLock 内部 bringToFront + 重试）；无枪或收枪（active=-1）→ gmEnsureWeapon（GM setup 发枪/装备），跑完 finally gmRemoveWeapon 清理并标 weapon-cleanup（产品无 GM 删除接口，本地镜像清理，annotation 说明限制）
 *   - 失焦通道：先 induceFocusLoss（bringToFront + 关闭焦点仿真 CDP + 新标签置前，1500ms 轮询 hasFocus）；未触发 window blur 时 restoreFocus 后 dispatchSyntheticBlur 验证 release() 契约；合成 blur 通道在完成契约断言后按 environment-focus data-precondition skip，不伪装通过
 *   - 全部等待/判定以产品状态驱动：__loop.input（keys/fireHeld/firePressed/intent）、__game.loc.player（x/z/yaw/vx/vz/lastShotT/weapons/active/hidden）、__game.link.downstream 等；仅用 300ms/500ms settle 等动画；失焦观测窗口明确 3000ms（AWAY_MS）
 *   - 整段 try/finally：断言失败也松开 W/左键、恢复焦点、清理 GM 武器；-0 归一化用 Math.abs(intent.mz)
 *   - 硬断言只读产品权威状态；先截图/落盘（shot >1KB，addStep 增量写 result.json），最后统一断言
 *   - 改逻辑先改注释，注释与代码/assert.json 同步
 *
 * 业务流（单 test，一次前置）：
 *
 * S0 场景与输入前置（test.step「场景与输入前置」）
 *   前置：页面门禁可用；账号已在州服
 *   动作：saveResult 先落空结果 → initTestEnv(roam, resetStory:false, force:true, ensureOnFoot:true) → ensureScene(locId roam)
 *        → closeIntro 清提示卡 → prepareOpenSpot({ runwayMeters:3 })（guardMapGate → findOpenSpot 实时选开阔点 + tpToPoint(tolX 2, tolZ 2.5, tolY 1.2，最多 4 次换点) → guardInputGate 清遮挡+输入活性 → ensureStanding）
 *        → installFocusProbe（window.__rnFocus 记录 blur/focus 计数）
 *   断言：init.ok、ensureScene 通过、prepareOpenSpot 内部各门禁（失败 skip）
 *   证据：00-env.png（场景与开阔点就绪）
 *   结果：prep.spot 含 point/clearance/source；玩家站在开阔点且输入门禁通过
 *
 * S1 移动基线与距离预算
 *   前置：prep.spot.clearance 可读
 *   动作：runway=planMoveRunway({ clearance, wantMs:700 }) → annotation 记 describeRunway → p0=readPlayer
 *        → baseline=probeMoveDirections({ readPos, ms:runway.ms, need:BASELINE_TOL=0.5, dirs:[0,90,180,270], settleMs:250 })：每方向转 yaw → 按 W runway.ms → 读前后坐标算位移
 *        → held=readInputState → shot 051-baseline.png → addStep「移动预算/移动基线」
 *   断言：runway.feasible（usable>=0.8 米，否则 skip）；baseline.ok（四向命中首个位移 >0.5 米方向，否则 skip）；A1：movedBefore > 0.5（硬断言，行/米口径见 steps）
 *   证据：051-baseline.png（按住 W 基线）
 *   结果：证明输入活性与移动链路正常（后续失焦「不移动」才有对照意义）；玩家位置移动约 runway 时长对应的距离
 *
 * S2 开火基线（GM setup）
 *   前置：base0=readFocusState（armed / activeWeapon / lastShotT）
 *   动作：若 !base0.armed || !activeWeapon → gmEnsureWeapon(page)（无枪发放 weaponId 记 grantedWeapon，有枪未装备则 equipWeapon）→ 重读 base0 → addStep「发枪（GM setup）」
 *        → waitForTimeout(500) 等装备动画/toast 落定 → base0.armed 时 acquirePointerLock → mouse.move 视口中心 → mouse.down（fireHeld=true）→ wait 300ms
 *        → base1=readFocusState → fireBaseline = base1.lastShotT !== base0.lastShotT → addStep「开火基线」+ annotation text-check（armed/weapon/lock/baselineShot/lastShotT）
 *   断言：无硬断言（GM 发枪/指针锁失败时开火项降级为记录，不空断言）
 *   证据：无独立截图（状态写入 annotation 与 ROW-051-summary）
 *   结果：fireBaseline=true 时后续做 lastShotT 不变断言；否则 annotation 说明未建立基线
 *
 * S3 失焦与 3 秒观测（try/finally 包裹）
 *   前置：fireHeld/lock 已就绪；页面可置前
 *   动作：induceFocusLoss(page)（异常 → skip input environment-focus）→ mode = blurFired ? "os-blur" : "synthetic-blur"
 *        → 未触发 blur 时 restoreFocus + dispatchSyntheticBlur(window blur 事件) → inputAfter=readInputState(__loop.input keys/fireHeld/firePressed/intent)
 *        → shotBefore=readFocusState.lastShotT → a0=readPlayer → waitForTimeout(3000)（AWAY_MS 观测窗口）→ a1=readPlayer → s1=readFocusState
 *        → movedAway=|a1-a0|（非有限值 → skip scene no-player）→ shotAfter=s1.lastShotT → shot 051-away.png
 *        → addStep「制造失焦」「失焦期间位移」「输入状态清零」
 *   断言（assert.json A2-A6）：
 *        ① A2：MOVE_TOL(0.3) - movedAway > 0（失焦 3 秒位移 <0.3 米）
 *        ② A3：inputAfter.keyCount===0（失焦后无残留按键）
 *        ③ A4：inputAfter.fireHeld===false（失焦后不保持开火）
 *        ④ A5：Math.abs(inputAfter.intent.mz)===0（移动意图清零；归一化产生 -0，按绝对值断言）
 *        ⑤ A6：fireBaseline 时 shotAfter===shotBefore（lastShotT 不变）；未建立基线只 annotation 记降级
 *        只 info：inputAfter.ok=false（oracle-invalid）时输入清零项降级为步骤 skipped + 记录 reason
 *   证据：051-away.png（失焦期间）
 *   结果：loss 对象记录 hasFocus/blurFired/restored；失焦期间输入与开火状态已采集
 *
 * S4 恢复对照与收尾
 *   前置：页面仍可操作；skipped/failed 也在 finally 中恢复输入与焦点
 *   动作：if fireHeld mouse.up → keyboard.up("w") → 未恢复则 restoreFocus(loss) → tpToPoint(prep.spot.point, tolX 2, tolZ 2.5, tolY 1.2)
 *        → recovered=probeMove(page, { ms:runway.ms, readPos })（最多 6 次、间隔 500ms，命中位移 >0.3 米即成功）→ shot 051-recovered.png → addStep「恢复对照」
 *        → badShots 检查 → addStep「证据截图」→ attach ROW-051-summary（mode/loss/base0/base1/fireBaseline/movedBefore/movedAway/shotBefore/shotAfter/inputAfter/recover/awayState/shots）
 *        → saveResult → expect badShots 空 → 若 !loss.blurFired 则 抛错(data-precondition environment-focus：本通道无法制造 OS 级真实失焦，已用合成 blur 验证 release() 契约)
 *   断言：A7：recovered.moved > RECOVER_TOL(0.3)（硬断言，恢复焦点后重新按 W 能移动）
 *   证据：051-recovered.png（恢复焦点后）+ result.json + ROW-051-summary 附件
 *   结果：输入链路恢复正常；finally 保证 W/左键释放、焦点恢复、GM 武器清理
 *
 * Z 清理（finally 必跑，失败/跳过也执行）
 *   - keyboard.up("w")、fireHeld 时 mouse.up()、loss 未恢复时 restoreFocus
 *   - grantedWeapon 非空：gmRemoveWeapon(page, grantedWeapon) → [chain] weapon-cleanup 日志（id/ok/bagRemoved/socketRemoved/armed/reason）
 *     + annotation text-check「weapon-cleanup: ok/miss | id=... 背包=... 武器槽=... armed=是/否 reason=...（产品无 GM 删除接口，清理为本地镜像）」
 *   - 不改剧情/背包（除 GM 发枪的本地镜像回滚）；恢复失败不掩盖主断言但必须留痕
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；整链 skip 仅限整链前置失败）：
 *   - scene：initTestEnv(roam) 失败（${init.reason}）；ensureScene locId 不匹配；readPlayer 为 null（no-scene/no-player）；失焦期间或恢复对照前读不到玩家位置；恢复对照前 tpToPoint 回开阔点失败（tpToPoint reason=...）
 *   - input：prepareOpenSpot 无法找到开阔地点（open-spot 未命中/起点 TP 失败/姿态归一失败）；planMoveRunway feasible=false（可用净空 <0.8 米）；probeMoveDirections 四向均未走动（all-directions-blocked）；induceFocusLoss 抛错（无法制造失焦 environment-focus）；本通道无法制造 OS 级真实失焦（hasFocus 恒 true、window blur 未触发，合成 blur 验证后 skip）
 *   - state：无剧情档位/身份依赖；未持枪且 GM 发枪失败时开火项降级为记录（不断言，不算 skip）
 *   - inventory：无（武器由 gmEnsureWeapon 作为 GM setup 补齐，不要求背包已有枪）
 *
 * 资源预算：无一次性资源（不消耗容器/门/掉落/存档槽）；GM 发枪为 setup 资源，finally 调 gmRemoveWeapon 清理并记录 weapon-cleanup（产品无 GM 删除接口，仅本地镜像清理并回读），不宣称服务端已删除。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、051-baseline.png、051-away.png、051-recovered.png
 *
 * 断言顺序：每步动作前后先截图/落盘/写 annotation 与 steps，再统一断言：A1（基线）→ A2-A5（失焦位移与输入清零）→ A6（开火基线成立时）→ 截图完整性 → A7（恢复对照）→ 合成 blur 通道按 environment-focus skip；硬断言只读产品状态（__loop.input、player 坐标/lastShotT），mode/文案只 info。
 * 预期耗时：约 1–2 分钟（test.setTimeout 300_000 上限 5 分钟）：前置 + 选开阔点约 20–45 秒；移动基线（最多四向× 约 1s）5–10 秒；开火基线（GM 补枪 0.5s settle + 指针锁 + 300ms）约 3–8 秒；失焦观测 3 秒 + 恢复对照（最多 6 次×约 1.1 秒）约 5–15 秒；截图与收尾约 5 秒。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureScene } from "../flows/stand.mjs";
import { prepareOpenSpot } from "../flows/action-prep.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { tpToPoint } from "../flows/start.mjs";
import { acquirePointerLock } from "../flows/input.mjs";
import { readPlayer } from "../../packages/precise-interact/index.mjs";
import { planMoveRunway, describeRunway, probeMoveDirections } from "../flows/motion.mjs";
import { gmEnsureWeapon, gmRemoveWeapon } from "../flows/gm.mjs";
import { readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import {
  installFocusProbe,
  readFocusState,
  readInputState,
  induceFocusLoss,
  restoreFocus,
  dispatchSyntheticBlur,
  probeMove,
} from "../flows/focus.mjs";

/**
 * ROW-051 失去窗口焦点后不持续移动或开火：环境归一 → 输入基线 → 失焦 → release() 契约 → 恢复对照
 *
 * 业务流（单 test，一次前置）：
 *   1. 前置：initTestEnv(roam, 只归一场景、不重置剧情) → closeIntro 清提示卡 → prepareOpenSpot 实时找开阔点并 TP
 *   2. 基线：按开阔点净空收紧按压时长后按住 W（净空不足则 skip，不撞墙误判）；持枪时取指针锁后按住左键，记录 lastShotT 推进（没枪则 GM 发一把 dp9_mk1，验证后清理）
 *   3. 失焦：先尝试真实失焦；未触发 window blur 时回到前台再派发合成 blur（只验证 release() 契约）
 *   4. 判定：失焦 3s 位移 <0.3m；产品输入状态 keys/fireHeld/intent 全部清零；开火基线成立时 lastShotT 不变
 *   5. 恢复：恢复焦点 → TP 回开阔点 → 轮询按 W 能走（输入链路未坏）
 *
 * 产品契约：render/input.ts 的 window blur → release()（清 keys / fireHeld / firePressed / intent 归零）；
 *   Esc 只 blur DOM 元素，不触发 release()，不能替代失焦。
 * 前置：selfScene（test.use scene:false + cases.json）；只读用例，不改剧情/背包；开阔点由产品数据实时解析，不写死坐标。
 * 证据：00-env / 051-baseline / 051-away / 051-recovered + result.json（中文 steps/shots）。
 * 断言：先落盘截图与步骤，再断言；合成 blur 通道在完成契约断言后按 environment-focus skip，不伪装通过。
 */
const SCENE_ID = "roam";
const MOVE_TOL = 0.3; // 用例口径：失焦期间位移 < 0.3 米
const BASELINE_TOL = 0.5; // 基线：按住 W 700ms 位移 > 0.5 米
const RECOVER_TOL = 0.3; // 恢复对照：重新按 W 位移 > 0.3 米
const AWAY_MS = 3_000;

const steps = [];
const shots = [];

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-051",
      name: "失去窗口焦点后不持续移动或开火",
      module: "进入与准备",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
    }, null, 2));
  } catch { /* ignore */ }
};

const addStep = (testInfo, name, status, message) => {
  name = humanStepName(name);
  message = humanStepMessage(message);
  steps.push({ name, status, message, durationMs: null });
  console.log(new Date().toISOString(), "[chain]", `步骤 ${steps.length} ${status} ${name} | ${message}`);
  saveResult(testInfo);
};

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
  await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return file;
};

test.describe.configure({ retries: 0 });
test.use({ scene: false }); // 由 spec 的 initTestEnv 统一初始化，fixture 不预切

let identityBefore = null;
let godGuard = null;

test.describe("ROW-051 失焦后不持续移动或开火", () => {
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

  test("失焦 → release()：3s 位移 <0.3m、输入状态清零，恢复后输入正常", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    saveResult(testInfo); // 早期 skip 也留 result.json（平台据此显示步骤/截图）

    let prep = null;
    await test.step("场景与输入前置", async () => {
      const init = await initTestEnv(page, SCENE_ID, {
        // 只读用例：不重置剧情。skipAll 会写 guide.flags.skipped，属于账号副作用，且对输入校验无收益。
        resetStory: false,
        force: true,
        ensureOnFoot: true,
        testInfo,
        why: "ROW-051",
      });
      if (!init.ok) {
        addStep(testInfo, "场景与输入前置", "skipped", `initTestEnv(${SCENE_ID}) 失败：${init.reason}`);
        throw new Error( `data-precondition: 环境初始化失败（${init.reason}）`);
      }
      await ensureScene(page, { test, testInfo, locId: SCENE_ID, reason: "ROW-051" });
      await closeIntro(page);
      prep = await prepareOpenSpot(page, { test, testInfo, reason: "ROW-051", runwayMeters: 3 });
      await shot(page, testInfo, "00-env.png", "场景与开阔点就绪");
      addStep(testInfo, "场景与输入前置", "passed",
        `场景=${SCENE_ID} 开阔点=(${prep.spot.point.x}, ${prep.spot.point.z}) 净空=${prep.spot.clearance} 米 输入=ok`);
    });

    await installFocusProbe(page);

    // ① 移动基线：按住 W 必须真的在走（否则后面的「不移动」没有意义）
    //    先按开阔点净空收紧按压时长：净空不足时撞墙会把「输入正常」误判成 fail。
    const runway = planMoveRunway({ clearance: prep.spot.clearance, wantMs: 700 });
    testInfo.annotations.push({ type: "text-check", description: `runway: ${describeRunway(runway)}` });
    if (!runway.feasible) {
      addStep(testInfo, "移动预算", "skipped", `开阔点净空不足以安全行走（${describeRunway(runway)}）`);
      throw new Error( `data-precondition: 开阔点净空不足（可用 ${runway.usable} 米 < 0.8 米；${describeRunway(runway)}）`);
    }
    const p0 = await readPlayer(page);
    if (!p0) throw new Error( "data-precondition: 读不到玩家位置（no-scene）");
    // 净空是全向最小半径，但角色朝向/TP 落点偏差/装饰物碰撞仍可能让某个方向走不动 →
    // 依次转向 0/90/180/270° 探测，命中第一个能走的方向；四向都堵则按环境 skip，不判 fail。
    const baseline = await probeMoveDirections(page, {
      readPos: () => readPlayer(page),
      ms: runway.ms,
      need: BASELINE_TOL,
    });
    const movedBefore = baseline.moved ?? 0;
    const held = await readInputState(page);
    await shot(page, testInfo, "051-baseline.png", "按住 W 基线");
    addStep(testInfo, "移动基线", baseline.ok ? "passed" : "skipped",
      baseline.ok
        ? `按住 W ${runway.ms} 毫秒位移 ${movedBefore.toFixed(2)} 米（方向 ${baseline.deg}°，${describeRunway(runway)}）；尝试=${JSON.stringify(baseline.tries)}`
        : `四向均未走动（${JSON.stringify(baseline.tries)}），按环境受阻跳过（${describeRunway(runway)}）`);
    if (!baseline.ok) {
      throw new Error( `data-precondition: 开阔点四向受阻（位移 ${JSON.stringify(baseline.tries)}；${describeRunway(runway)}）`);
    }
    expect(movedBefore, `按住 W 应能移动（基线位移 ${movedBefore.toFixed(2)} 米，方向 ${baseline.deg}°，${describeRunway(runway)}）`).toBeGreaterThan(BASELINE_TOL);

    // ② 开火基线：持枪 + 已取得指针锁时按住左键，确认 lastShotT 会推进
    //    （input.ts：未锁鼠时首次点击只请求指针锁、不开火，所以必须先 acquirePointerLock）
    //    没持枪时用 GM 发一把（setup），跑完在 finally 里清理——否则“失焦不持续开火”永远验证不到。
    let grantedWeapon = null;
    let base0 = await readFocusState(page);
    // gmEnsureWeapon/gmEquipWeapon 在平民态会顺手 putOnMask 建红名；非 HP 校验先统一锁血，
    // afterEach 恢复原身份与锁血基线，避免流程中被清场事件/敌人打倒或把账号留在红名。
    identityBefore = (await readMaskState(page))?.identity ?? "civilian";
    godGuard = await beginGodGuard(page, { why: "ROW-051" });
    testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
    // 有枪 ≠ 已装备：active=-1（收枪）时也要重新 equip，否则取不到指针锁、开不了火。
    if (!base0.armed || !base0.activeWeapon) {
      const g = await gmEnsureWeapon(page);
      if (g.granted && g.ok) grantedWeapon = g.weaponId;
      addStep(testInfo, "发枪（GM setup）", g.ok ? "passed" : "skipped",
        g.ok
          ? (g.granted
            ? `无武器 → GM 装备 ${g.weaponId}（setup），跑测后清理`
            : `有武器但未装备（active=${g.before?.active ?? "-"}）→ GM equipWeapon(${g.weaponId})`)
          : `武器不可用且 GM 发枪失败（${g.reason ?? "unknown"}），开火项降级为记录`);
      base0 = await readFocusState(page);
    }
    // GM 刚发枪/装备时，首击可能被装备动画或 toast 吃掉：settle 后再取指针锁（helper 内部还会重试）
    await page.waitForTimeout(500);
    let fireHeld = false;
    let fireBaseline = false;
    let lock = null;
    if (base0.armed) {
      lock = await acquirePointerLock(page);
      if (lock.ok) {
        const vp = page.viewportSize() ?? { width: 1280, height: 720 };
        await page.mouse.move(Math.round(vp.width / 2), Math.round(vp.height / 2));
        await page.mouse.down();
        fireHeld = true;
        await page.waitForTimeout(300);
      }
    }
    const base1 = await readFocusState(page);
    fireBaseline = base1.lastShotT !== base0.lastShotT;
    addStep(testInfo, "开火基线", fireBaseline ? "passed" : "skipped",
      base0.armed
        ? `武器=${base0.activeWeapon}${grantedWeapon ? "（GM 发放）" : ""} 指针锁=${lock?.ok ? "已取得" : `未取得（${lock?.reason ?? "unknown"}${lock?.tries ? `，${lock.tries} 次` : ""}）`} 开火=${fireBaseline ? "是" : "否"}`
        : "未持枪且 GM 发枪失败，开火项仅记录（不空断言）");
    testInfo.annotations.push({
      type: "text-check",
      description: `fire: armed=${base0.armed} weapon=${base0.activeWeapon} granted=${grantedWeapon ?? "no"} lock=${lock?.ok ?? false} baselineShot=${fireBaseline} lastShotT=${base0.lastShotT}→${base1.lastShotT}`,
    });

    // ③ 失焦：真实失焦优先；造不出 window blur 时回前台再派发合成 blur，
    //    这样「没释放就会真的继续走」在可见页面里可观测，而不是被后台节流掩盖。
    //    整段包 try/finally：断言失败也必须放开 W/左键并恢复焦点，否则会污染后续用例。
    let loss = null;
    let focusError = null;
    try {
      try {
        loss = await induceFocusLoss(page);
      } catch (error) {
        focusError = String(error?.message ?? error).slice(0, 120);
      }
      if (focusError) {
        throw new Error( `data-precondition: 无法制造失焦（environment-focus：${focusError}）`);
      }
      const mode = loss.blurFired ? "os-blur" : "synthetic-blur";
      if (!loss.blurFired) {
        await restoreFocus(page, loss);
        loss.restored = true;
        await dispatchSyntheticBlur(page);
      }
      const inputAfter = await readInputState(page);
      const shotBefore = (await readFocusState(page)).lastShotT;
      const a0 = await readPlayer(page);
      await page.waitForTimeout(AWAY_MS);
      const a1 = await readPlayer(page);
      const s1 = await readFocusState(page);
      const movedAway = a0 && a1 ? Math.hypot(a1.x - a0.x, a1.z - a0.z) : Number.NaN;
      const shotAfter = s1.lastShotT;
      await shot(page, testInfo, "051-away.png", "失焦期间");
      addStep(testInfo, "制造失焦", mode === "os-blur" ? "passed" : "skipped",
        `方式=${mode === "os-blur" ? "真实 window blur" : "合成 blur（本通道无法制造 OS 级失焦）"}；`
        + `文档焦点=${loss.hasFocus ? "是" : "否"}；页面可见性=${s1.visibility === "visible" ? "可见" : s1.visibility}`);

      if (!Number.isFinite(movedAway)) throw new Error( "data-precondition: 失焦期间读不到玩家位置（no-player）");
      addStep(testInfo, "失焦期间位移", MOVE_TOL - movedAway > 0 ? "passed" : "failed",
        `3 秒位移 ${movedAway.toFixed(3)} 米（上限 ${MOVE_TOL} 米）；开火时间戳 ${shotBefore}→${shotAfter}`);
      expect(MOVE_TOL - movedAway, `失焦期间位移应 <${MOVE_TOL} 米（实际 ${movedAway.toFixed(3)} 米，方式=${mode}）`).toBeGreaterThan(0);

      // release() 契约：按键 / 持续开火 / 移动意图全部清零（产品权威状态，不靠位移推断）
      if (inputAfter.ok) {
        addStep(testInfo, "输入状态清零", inputAfter.keyCount === 0 && !inputAfter.fireHeld && inputAfter.intent.mz === 0 ? "passed" : "failed",
          `按键 ${inputAfter.keyCount} 个（${(inputAfter.keys ?? []).join("/") || "无"}）；持续开火=${inputAfter.fireHeld ? "是" : "否"}；前向意图=${inputAfter.intent.mz}`);
        expect(inputAfter.keyCount, `失焦后不应残留按键（keys=${(inputAfter.keys ?? []).join("/") || "无"}）`).toBe(0);
        expect(inputAfter.fireHeld, "失焦后不应保持开火状态（fireHeld）").toBe(false);
        // 归一化向量会产出 -0（Object.is(-0, 0) === false），按绝对值断言
        expect(Math.abs(inputAfter.intent.mz), "失焦后移动意图应清零（intent.mz）").toBe(0);
      } else {
        addStep(testInfo, "输入状态清零", "skipped", `产品未暴露输入状态判据（oracle-invalid：${inputAfter.reason ?? "unknown"}），本项降级为记录`);
      }

      if (fireBaseline) {
        expect(shotAfter, `失焦期间不应持续开火（lastShotT ${shotBefore} → ${shotAfter}）`).toBe(shotBefore);
      } else {
        testInfo.annotations.push({ type: "text-check", description: "fire: 未建立开火基线（未持枪或指针锁未获取），本项降级为记录，不做空断言" });
      }

      // ④ 恢复 + 正向对照：重新按 W 必须能走
      //    先 TP 回开阔点：基线已经走开，避免把「顶到障碍」误判成「输入没恢复」；再用轮询探测（恢复可能需要数秒）
      if (fireHeld) await page.mouse.up().catch(() => {});
      await page.keyboard.up("w");
      if (!loss.restored) await restoreFocus(page, loss);
      loss.restored = true;
      const back = await tpToPoint(page, prep.spot.point, { tolX: 2, tolZ: 2.5, tolY: 1.2 });
      if (!back.ok) throw new Error( `data-precondition: 恢复对照前回开阔点失败（tpToPoint reason=${back.reason}）`);
      const recovered = await probeMove(page, { ms: runway.ms, readPos: () => readPlayer(page) });
      await shot(page, testInfo, "051-recovered.png", "恢复焦点后");
      addStep(testInfo, "恢复对照", recovered.moved > RECOVER_TOL ? "passed" : "failed",
        `重新按 W 位移 ${recovered.moved.toFixed(2)} 米（第 ${recovered.tries} 次探测，每次 ${runway.ms} 毫秒，${describeRunway(runway)}）`);
      expect(recovered.moved, `恢复焦点后重新按 W 应能移动（实际 ${recovered.moved.toFixed(2)} 米，tries=${recovered.tries}）`).toBeGreaterThan(RECOVER_TOL);

      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      addStep(testInfo, "证据截图", badShots.length ? "failed" : "passed", `共 ${shots.length} 张截图`);
      await testInfo.attach("ROW-051-summary", {
        body: JSON.stringify({
          mode,
          loss: { hasFocus: loss.hasFocus, blurFired: loss.blurFired, restored: Boolean(loss.restored) },
          base0,
          base1,
          fireBaseline,
          movedBefore,
          movedAway,
          shotBefore,
          shotAfter,
          inputAfter,
          recover: recovered.moved,
          recoverTries: recovered.tries,
          awayState: s1,
          shots: shots.map((s) => ({ name: s.name, size: s.size })),
        }, null, 2),
        contentType: "application/json",
      });
      saveResult(testInfo);
      expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);

      // ⑤ 口径：本通道造不出 OS 级真实失焦 → environment skip（不伪装通过）
      if (!loss.blurFired) {
        throw new Error( `data-precondition: 本通道无法制造 OS 级真实失焦（hasFocus=${loss.hasFocus}，window blur 未触发；已用合成 blur 验证 release() 契约）`);
      }
    } finally {
      // 失败/跳过也把输入与焦点恢复原状，避免污染后续用例
      await page.keyboard.up("w").catch(() => {});
      if (fireHeld) await page.mouse.up().catch(() => {});
      if (loss && !loss.restored) await restoreFocus(page, loss).catch(() => {});
      // GM 只做 setup：发出去的武器在结束前清理（产品无 GM 删除接口，按 takeItem 语义清本地镜像并回读）
      if (grantedWeapon) {
        const rm = await gmRemoveWeapon(page, grantedWeapon).catch((err) => ({ ok: false, reason: String(err?.message ?? err).slice(0, 80) }));
        console.log(new Date().toISOString(), "[chain] weapon-cleanup", JSON.stringify({ id: grantedWeapon, ok: rm.ok, bagRemoved: rm.bagRemoved ?? 0, socketRemoved: rm.socketRemoved ?? 0, armed: rm.armed === true, reason: rm.reason ?? null }));
        testInfo.annotations.push({
          type: "text-check",
          description: `weapon-cleanup: ${rm.ok ? "ok" : "miss"} | id=${grantedWeapon} 背包=${rm.bagRemoved ?? 0} 武器槽=${rm.socketRemoved ?? 0} armed=${rm.armed === true ? "是" : "否"} reason=${rm.reason ?? "-"}（产品无 GM 删除接口，清理为本地镜像）`,
        });
      }
    }
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
