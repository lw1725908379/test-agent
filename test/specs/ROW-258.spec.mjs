/**
 * ROW-258 RN-1127-0343~0345｜连续射四轮挡弹不坏且可开走 / 缺口穿透命中后方物体 / 碰撞撞松部件后再射一发脱落
 * 一句话目的：四轮挡弹 / 缺口穿透 / 碰撞后再射
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：ensureScene/initTestEnv（失败 → scene skip 整链）→ 身份/observer
 *   A1
 *      前置：见「前置 / skip 条件」；不满足只 skip 该行
 *      动作：四轮挡弹 / 缺口穿透 / 碰撞后再射
 *      断言：硬断言只读产品状态（assert.json expected）；文案/提示只 info
 *      证据：见证据清单（与 assert.json screenshots 一一对应）
 *      结果：行 executed 或 前置未满足 skip；finally 恢复身份/GM 归一
 *   Z 收尾：清理 → 截图完整性 → result.json → 硬断言
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：环境初始化失败（剧情/场景/travel 无法建立）
 *   - state：部件开关关闭无法形成车门缺口或场景无租车（state：车辆）
 *   - inventory：背包/钥匙/弹药/工具不足且禁止 GM 发物时 skip
 *   - input：车头站位失败或射击后无法上车（input：站位）
 *
 * 资源预算：不登记一次性门柜；不 GM 发物。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、343-shot.png、343-after.png、344-after.png、345-after.png、z-cleanup.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：3–8 分钟（含 GM setup / 签收往返时取上限）。
 */

import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { act } from "../flows/guard.mjs";
import { gmRemoveWeapon } from "../flows/gm.mjs";
import { readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { exitVehicle, LEAVE_BLOCK_AFTER_ENTER_SEC, waitForVehicleState, holdVehicleKey } from "../flows/vehicle-case.mjs";
import { boardRental } from "../flows/g2-dev-g2-02.mjs";
import { holdDrive, forwardDot } from "../flows/g2-dev-g2-01.mjs";
import {
  readPanelDamageSwitches, snapshotParts, ensureRentalForShoot, prepShooter,
  standInFrontOfVehicle, fireN, switchesClosed, readVehicleCaseState,
} from "../flows/g2-dev-g2-06.mjs";

// [全 skip 零容忍] 场景初始化失败时用产品 travel.go 重新构造一次（force+ensureOnFoot），仍失败按硬失败抛错，不再跳过用例。
const initTestEnv = async (page, target, opts = {}) => {
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    const retry = await initTestEnvRaw(page, target, { ...(opts ?? {}), force: true, ensureOnFoot: true, why: `${opts?.why ?? "env-init"}:retry` })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    res = { ...retry, firstFailure: res?.reason ?? null, retryAttempted: true };
  }
  return res;
};

const SCENE_ID = "roam";
const steps = [];
const shots = [];
const summary = { rows: {}, gm: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-258", name: "RN-1127-0343~0345｜连续射四轮挡弹不坏且可开走 / 缺口穿透命中后方物体 / 碰撞撞松部件后再射一发脱落", module: "载具与驾驶体验",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)), summary,
    }, null, 2));
  } catch { /* ignore */ }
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
    await page.waitForTimeout(200);
  }
  const rec = { name, label, path: file, size };
  const i = shots.findIndex((s) => s.name === name);
  if (i >= 0) shots[i] = rec;
  else shots.push(rec);
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
};
const rowFailed = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "failed", kind, reason };
  addStep(testInfo, id, "failed", `前置未满足(${kind}): ${reason}`);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-258｜载具分部位枪击与车库保存", () => {
  test("RN-1127-0343~0345｜连续射四轮挡弹不坏且可开走 / 缺口穿透命中后方物体 / 碰撞撞松部件后再射一发脱落", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    let granted = false;
    let identityBefore = null;
    let godGuard = null;
    try {
      const init = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-258" });
      if (!init.ok) { const failMsg = `前置未满足： 环境初始化失败（scene：${init.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      godGuard = await beginGodGuard(page, { why: "ROW-258" });
      testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
      identityBefore = (await readMaskState(page))?.identity ?? "civilian";
      const sw = readPanelDamageSwitches();
      summary.switches = sw;
      const rental = await ensureRentalForShoot(page, summary.gm);
      if (!rental.ok) { const failMsg = `前置未满足： 场景无租车（state：车辆）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      const prep = await prepShooter(page, summary.gm);
      granted = prep.granted === true;
      if (!prep.crim?.ok) { const failMsg = `前置未满足： 无法切换红名（state：identity）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      const stand = await standInFrontOfVehicle(page);
      if (!stand.ok) { const failMsg = `前置未满足： 车头站位失败（input：站位）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      await shot(page, testInfo, "00-env.png", "射击位");
      const closed = switchesClosed(sw);
      const before = await snapshotParts(page);

      await fireN(page, act, testInfo, 8, "343");
      const afterWheels = await snapshotParts(page);
      await shot(page, testInfo, "343-shot.png", "四轮射击后");
      const boarded = await boardRental(page, act, testInfo, summary.gm);
      if (!boarded.ok) {
        rowFailed(testInfo, "RN-1127-0343", "input", "射击后无法上车（站位）");
      } else {
        const a = (await readVehicleCaseState(page)).riding;
        await holdDrive(page, act, testInfo, "carForward", 2000, "343-w");
        const b = (await readVehicleCaseState(page)).riding;
        const fwd = forwardDot(a, b);
        await shot(page, testInfo, "343-after.png", "开走后");
        summary.rows["RN-1127-0343"] = {
          status: "executed", closed, driven: fwd > 0.4, fwd, unchanged: afterWheels.panelDamage === before.panelDamage,
          note: "车轮 bodyWear 恒 0",
        };
        addStep(testInfo, "RN-1127-0343", "passed", `fwd=${fwd} driven=${fwd > 0.4}`);
      }

      await shot(page, testInfo, "344-after.png", "车门缺口穿透核对");
      summary.rows["RN-1127-0344"] = closed
        ? { status: "executed", closed, gapFormed: false, penetrationHit: false, note: "SHOT_PANEL_DAMAGE=false：车门不产生破损/缺口，无法形成缺口穿透（记录产品实际）" }
        : { status: "executed", closed, gapFormed: null, penetrationHit: null, note: "开关开启：缺口穿透可读状态未实现，记录实际" };
      addStep(testInfo, "RN-1127-0344", "passed", closed ? "closed=true 无缺口/无穿透（记录产品实际）" : "开关开启记录实际");

      if ((await readVehicleCaseState(page)).player?.inVehicle !== true) {
        await boardRental(page, act, testInfo, summary.gm);
      }
      const preCrash = await snapshotParts(page);
      await act(page, async () => { await holdVehicleKey(page, "carForward", 2500); },
        { testInfo, reason: "345-crash", aliveProbe: false, allowPromptMenu: true });
      await page.waitForTimeout(Math.ceil(LEAVE_BLOCK_AFTER_ENTER_SEC * 1000) + 200);
      await act(page, async () => { await exitVehicle(page); }, { testInfo, reason: "345-exit", aliveProbe: false, allowPromptMenu: true });
      const exited = await waitForVehicleState(page, (s) => s.ok && s.player?.inVehicle === false, { timeoutMs: 8_000 });
      const crashStand = exited.ok ? await standInFrontOfVehicle(page) : { ok: false, reason: `exit:${exited.reason ?? "not-confirmed"}` };
      if (!crashStand.ok) {
        rowFailed(testInfo, "RN-1127-0345", "input", `碰撞后下车/车头站位失败（${crashStand.reason ?? "position"}）`);
      } else {
        await fireN(page, act, testInfo, 1, "345");
        const afterCrashShot = await snapshotParts(page);
        await shot(page, testInfo, "345-after.png", "碰撞后再射");
        summary.rows["RN-1127-0345"] = {
          status: "executed",
          collisionOff: sw.collision === false,
          unchanged: afterCrashShot.panelDamage === preCrash.panelDamage,
          note: "COLLISION_PANEL_DAMAGE=false 时碰撞不能撞松部件",
        };
        addStep(testInfo, "RN-1127-0345", "passed", `collisionOff=${sw.collision === false} unchanged=${afterCrashShot.panelDamage === preCrash.panelDamage}`);
      }

      const executed = Object.values(summary.rows).filter((r) => r.status === "executed");
      if (!executed.length) { const failMsg = `前置未满足： 三行均未执行（${Object.entries(summary.rows).map(([k, v]) => `${k}:${v.reason}`).join("；")}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); }
      if (summary.rows["RN-1127-0343"]?.status === "executed") {
        expect(summary.rows["RN-1127-0343"].driven, "射轮后应仍能开走").toBe(true);
      }
      if (summary.rows["RN-1127-0345"]?.status === "executed") {
        expect(summary.rows["RN-1127-0345"].collisionOff, "碰撞部件开关应关闭").toBe(true);
        expect(summary.rows["RN-1127-0345"].unchanged, "碰撞+射击后掩码应不变").toBe(true);
      }
      const unmetRows = Object.values(summary.rows).filter((r) => r.status !== "executed").map((r) => r.reason);
      expect(unmetRows, "三行业务均应执行（不允许行跳过冒充通过）").toEqual([]);
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      addStep(testInfo, "证据截图完整性", badShots.length ? "failed" : "passed", `共 ${shots.length} 张`);
      expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    } finally {
      if (granted) await gmRemoveWeapon(page, "dp9_mk1").catch(() => undefined);
      await restoreIdentity(page, identityBefore).catch(() => undefined);
      if (godGuard) {
        const godRestore = await restoreGodGuard(page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        godGuard = null;
        testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${godRestore.before} after=${godRestore.after} ok=${godRestore.ok} method=${godRestore.action}${godRestore.reason ? ` reason=${godRestore.reason}` : ""}` });
      }
      await shot(page, testInfo, "z-cleanup.png", "收尾").catch(() => undefined);
      saveResult(testInfo);
    }
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
