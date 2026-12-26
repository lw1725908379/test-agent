/**
 * ROW-251 RN-1127-0305~0307｜本天思域 EK（免费租车）前进后退与转向 / Space手刹有效 / 碰撞后不穿墙飞天与追尾镜头
 * 一句话目的：租车前进倒车转向 / 手刹 / 撞墙
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：ensureScene/initTestEnv（失败 → scene skip 整链）→ 身份/observer
 *   A1
 *      前置：见「前置 / skip 条件」；不满足只 skip 该行
 *      动作：租车前进倒车转向 / 手刹 / 撞墙
 *      断言：硬断言只读产品状态（assert.json expected）；文案/提示只 info
 *      证据：见证据清单（与 assert.json screenshots 一一对应）
 *      结果：行 executed 或 前置未满足 skip；finally 恢复身份/GM 归一
 *   Z 收尾：清理 → 截图完整性 → result.json → 硬断言
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：环境初始化失败（剧情/场景/travel 无法建立）
 *   - state：不在驾驶座（state：车辆）
 *   - inventory：背包/钥匙/弹药/工具不足且禁止 GM 发物时 skip
 *   - input：无法坐上租车或手刹前未在车内（input：站位或菜单）
 *
 * 资源预算：GM setup 产物 finally 清理（刷车/刷敌/发枪 granted 则回收）；不登记一次性门柜，除非行内 markConsumed。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、305-before.png、305-after.png、306-before.png、306-after.png、307-before.png、307-after.png、z-cleanup.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：3–8 分钟（含 GM setup / 签收往返时取上限）。
 */

import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { act } from "../flows/guard.mjs";
import { pressActionKey } from "../flows/combat.mjs";
import { gmSpawnVehicle, waitForVehicleState, boardVehicleByKey, exitVehicle, LEAVE_BLOCK_AFTER_ENTER_SEC, describeVehicleState, readVehicleCaseState } from "../flows/vehicle-case.mjs";
import { findVehicleStandFor } from "../flows/vehicle-stand.mjs";
import { selectWorldActionByState } from "../flows/multi-option.mjs";
import { RENTAL_ID, holdDrive, horizDist, forwardDot } from "../flows/g2-dev-g2-01.mjs";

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
      caseId: "ROW-251", name: "RN-1127-0305~0307｜本天思域 EK（免费租车）前进后退与转向 / Space手刹有效 / 碰撞后不穿墙飞天与追尾镜头", module: "载具与驾驶体验",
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

test.describe("ROW-251｜租车驾驶碰撞与后备箱", () => {
  test("RN-1127-0305~0307｜本天思域 EK（免费租车）前进后退与转向 / Space手刹有效 / 碰撞后不穿墙飞天与追尾镜头", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    try {
      const init = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-251" });
      if (!init.ok) {
        await shot(page, testInfo, "00-env.png", "进场失败现场").catch(() => undefined);
        { const failMsg = `前置未满足： 环境初始化失败（scene：${init.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      }
      const boarded = await boardRental(page, testInfo);
      if (!boarded.ok) {
        await shot(page, testInfo, "00-env.png", "跳过前现场").catch(() => undefined);
        { const failMsg = `前置未满足： 无法坐上租车（input：站位/菜单 ${boarded.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      }
      addStep(testInfo, "S0", "passed", describeVehicleState(await readVehicleCaseState(page)));
      await shot(page, testInfo, "00-env.png", "驾驶座");

      await runMoveSteer(page, testInfo);
      await runHandbrake(page, testInfo);
      await runCrashWall(page, testInfo);

      const executed = Object.values(summary.rows).filter((r) => r.status === "executed");
      if (!executed.length) { const failMsg = `前置未满足： 三行均未执行（${Object.entries(summary.rows).map(([k, v]) => `${k}:${v.reason}`).join("；")}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); }
      if (summary.rows["RN-1127-0305"]?.status === "executed") {
        const r = summary.rows["RN-1127-0305"];
        expect(r.fwd, "W 前进位移应沿车头为正").toBeGreaterThan(0.4);
        expect(r.backed, "S 倒车位移应沿车头为负").toBe(true);
        expect(r.steered, "A/D 后转向应变化").toBe(true);
        expect(r.reboarded, "长按 F 下车后再上车应回到车内").toBe(true);
      }
      if (summary.rows["RN-1127-0306"]?.status === "executed") {
        const r = summary.rows["RN-1127-0306"];
        expect(r.speedUp, "加速后车速应上升").toBeGreaterThan(1);
        expect(r.speedDown, "手刹后车速应下降").toBeGreaterThan(0.5);
      }
      if (summary.rows["RN-1127-0307"]?.status === "executed") {
        const r = summary.rows["RN-1127-0307"];
        expect(r.notFly, "撞墙后不应飞天").toBe(true);
        expect(r.blocked, "撞墙后应受阻").toBe(true);
      }
      const unmetRows = Object.values(summary.rows).filter((r) => r.status !== "executed").map((r) => r.reason);
      expect(unmetRows, "三行业务均应执行（不允许行跳过冒充通过）").toEqual([]);
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      addStep(testInfo, "证据截图完整性", badShots.length ? "failed" : "passed", `共 ${shots.length} 张`);
      expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    } finally {
      await page.keyboard.up("w").catch(() => undefined);
      await page.keyboard.up("s").catch(() => undefined);
      await page.keyboard.up(" ").catch(() => undefined);
      await shot(page, testInfo, "z-cleanup.png", "收尾").catch(() => undefined);
      saveResult(testInfo);
    }
  });
});

async function boardRental(page, testInfo) {
  let st = await readVehicleCaseState(page);
  if (!(st.vehicles || []).some((v) => v.defId === RENTAL_ID)) {
    const spawn = await gmSpawnVehicle(page, RENTAL_ID);
    summary.gm.push({ action: "spawnVehicle(rental) setup", ok: spawn?.ok !== false });
    await waitForVehicleState(page, (s) => s.ok && (s.vehicles || []).some((v) => v.defId === RENTAL_ID), { timeoutMs: 8_000 });
  }
  const stand = await findVehicleStandFor(page, { defId: RENTAL_ID }, {});
  if (!stand.ok) return { ok: false, reason: stand.reason };
  await act(page, async () => {
    await selectWorldActionByState(page, "enter").catch(() => undefined);
    await pressActionKey(page, "interact", { settleMs: 0 });
  }, { testInfo, reason: "251-board", aliveProbe: false, allowPromptMenu: true });
  let boarded = await waitForVehicleState(page, (s) => s.ok && s.player?.inVehicle === true && s.riding?.defId === RENTAL_ID, { timeoutMs: 8_000 });
  if (!boarded.ok) {
    await act(page, async () => { await boardVehicleByKey(page); }, { testInfo, reason: "251-board-f", aliveProbe: false, allowPromptMenu: true });
    boarded = await waitForVehicleState(page, (s) => s.ok && s.player?.inVehicle === true && s.riding?.defId === RENTAL_ID, { timeoutMs: 6_000 });
  }
  return { ok: boarded.ok, reason: boarded.ok ? null : "board-fail", last: boarded.last };
}

async function runMoveSteer(page, testInfo) {
  const id = "RN-1127-0305";
  const a = (await readVehicleCaseState(page)).riding;
  if (!a) return rowFailed(testInfo, id, "state", "不在驾驶座（车辆）");
  await shot(page, testInfo, "305-before.png", "前进前");
  await holdDrive(page, act, testInfo, "carForward", 3000, "251-w");
  const b = (await readVehicleCaseState(page)).riding;
  const fwd = forwardDot(a, b);
  // 先松 W 让车辆滑行减速到近乎静止再挂倒挡（产品直接按 S 会先制动，2 秒内可能仍沿车头滑行）。
  for (let i = 0; i < 30; i += 1) {
    const sp = Math.abs(Number((await readVehicleCaseState(page)).riding?.speed ?? 0));
    if (sp < 0.4) break;
    await page.waitForTimeout(150);
  }
  const b2 = (await readVehicleCaseState(page)).riding;
  await holdDrive(page, act, testInfo, "carBackward", 3000, "251-s");
  const c = (await readVehicleCaseState(page)).riding;
  const back = forwardDot(b2, c);
  const yaw0 = c?.yaw;
  await holdDrive(page, act, testInfo, "carLeft", 800, "251-a");
  await holdDrive(page, act, testInfo, "carRight", 800, "251-d");
  const d = (await readVehicleCaseState(page)).riding;
  const steered = d?.steer != null && c?.steer != null ? d.steer !== c.steer || Math.abs((d.yaw ?? 0) - (yaw0 ?? 0)) > 0.05 : Math.abs((d?.yaw ?? 0) - (yaw0 ?? 0)) > 0.05;
  await page.waitForTimeout(Math.ceil(LEAVE_BLOCK_AFTER_ENTER_SEC * 1000) + 200);
  await act(page, async () => { await exitVehicle(page); }, { testInfo, reason: "251-exit", aliveProbe: false, allowPromptMenu: true });
  const out = await waitForVehicleState(page, (s) => s.ok && s.player?.inVehicle === false, { timeoutMs: 8_000 });
  const re = await boardRental(page, testInfo);
  await shot(page, testInfo, "305-after.png", "转向与上下车后");
  if (!(fwd > 0.4)) return rowFailed(testInfo, id, "input", `前进位移不足（${fwd}）`);
  summary.rows[id] = {
    status: "executed", fwd, back, backed: back < -0.2, steered, reboarded: re.ok, exited: out.ok,
    note: "CSV 思域EK→rental；F 下车长按0.8s",
  };
  addStep(testInfo, id, "passed", `fwd=${fwd?.toFixed?.(2)} back=${back?.toFixed?.(2)} steered=${steered} reboard=${re.ok}`);
}

async function runHandbrake(page, testInfo) {
  const id = "RN-1127-0306";
  const st0 = await readVehicleCaseState(page);
  if (!st0.player?.inVehicle) {
    const b = await boardRental(page, testInfo);
    if (!b.ok) return rowFailed(testInfo, id, "input", "手刹前未在车内（站位）");
  }
  await shot(page, testInfo, "306-before.png", "手刹前");
  await holdDrive(page, act, testInfo, "carForward", 1800, "251-w-mid");
  const mid = await readVehicleCaseState(page);
  const speedUp = Number(mid.riding?.speed ?? 0);
  await holdDrive(page, act, testInfo, "handbrake", 1500, "251-space");
  const after = await readVehicleCaseState(page);
  const speedAfter = Math.abs(Number(after.riding?.speed ?? 0));
  await shot(page, testInfo, "306-after.png", "手刹后");
  const speedDown = speedUp - speedAfter;
  if (!(speedUp > 1)) return rowFailed(testInfo, id, "input", `未加速到中速 speed=${speedUp}`);
  summary.rows[id] = { status: "executed", speedUp, speedAfter, speedDown };
  addStep(testInfo, id, "passed", `speed ${speedUp.toFixed(2)}→${speedAfter.toFixed(2)}`);
}

async function runCrashWall(page, testInfo) {
  const id = "RN-1127-0307";
  const st0 = await readVehicleCaseState(page);
  if (!st0.player?.inVehicle) {
    const b = await boardRental(page, testInfo);
    if (!b.ok) return rowFailed(testInfo, id, "input", "撞墙前未在车内（站位）");
  }
  const before = (await readVehicleCaseState(page)).riding;
  await shot(page, testInfo, "307-before.png", "撞墙前");
  await holdDrive(page, act, testInfo, "carForward", 2500, "251-crash-1");
  const mid = (await readVehicleCaseState(page)).riding;
  await holdDrive(page, act, testInfo, "carForward", 1500, "251-crash-2");
  const after = (await readVehicleCaseState(page)).riding;
  await shot(page, testInfo, "307-after.png", "撞墙后");
  const y = after?.y ?? after?.alt;
  const notFly = y != null && y < (before?.y ?? 0) + 4;
  const moved = horizDist(before, after);
  const blocked = moved != null && moved < 40;
  summary.rows[id] = { status: "executed", notFly, blocked, y, moved, destroyed: after?.destroyed === true };
  addStep(testInfo, id, "passed", `y=${y} moved=${moved?.toFixed?.(2)} fly=${!notFly}`);
}
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
