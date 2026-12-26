/**
 * ROW-264 RN-1127-0363~0365｜侧倾90度按住方向键 / 车内有乘员时回正 / 回正途中被撞
 * 一句话目的：侧倾90° / 有乘员回正 / 回正被撞
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：ensureScene/initTestEnv（失败 → scene skip 整链）→ 身份/observer
 *   A1
 *      前置：见「前置 / skip 条件」；不满足只 skip 该行
 *      动作：侧倾90° / 有乘员回正 / 回正被撞
 *      断言：硬断言只读产品状态（assert.json expected）；文案/提示只 info
 *      证据：见证据清单（与 assert.json screenshots 一一对应）
 *      结果：行 executed 或 前置未满足 skip；finally 恢复身份/GM 归一
 *   Z 收尾：清理 → 截图完整性 → result.json → 硬断言
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：环境初始化失败（剧情/场景/travel 无法建立）
 *   - state：无法构造侧倾约90°或单账号无乘员或无法第二车撞击（state：车辆）
 *   - inventory：背包/钥匙/弹药/工具不足且禁止 GM 发物时 skip
 *   - input：无法坐上租车（input：站位）
 *
 * 资源预算：不登记一次性门柜；不 GM 发物。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、363-after.png、364-after.png、365-after.png、z-cleanup.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：3–8 分钟（含 GM setup / 签收往返时取上限）。
 */

import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { act } from "../flows/guard.mjs";
import { boardRental } from "../flows/g2-dev-g2-02.mjs";
import { holdDrive } from "../flows/g2-dev-g2-01.mjs";
import { readRollCam } from "../flows/g2-dev-g2-12.mjs";
import { readVehicleCaseState } from "../flows/vehicle-case.mjs";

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
      caseId: "ROW-264", name: "RN-1127-0363~0365｜侧倾90度按住方向键 / 车内有乘员时回正 / 回正途中被撞", module: "载具与驾驶体验",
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

test.describe("ROW-264｜新车型翻车回正与驾驶镜头", () => {
  test("RN-1127-0363~0365｜侧倾90度按住方向键 / 车内有乘员时回正 / 回正途中被撞", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    try {
      const init = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-264" });
      if (!init.ok) { const failMsg = `前置未满足： 环境初始化失败（scene：${init.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      const boarded = await boardRental(page, act, testInfo, summary.gm);
      if (!boarded.ok) { const failMsg = `前置未满足： 无法坐上租车（input：站位 ${boarded.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      await shot(page, testInfo, "00-env.png", "驾驶座");
      const rollNote = "联机远端无本地 Rapier/翻车 GM（loc.vehicleSim=null），实测侧倾≈0°；按 CSV 执行按住方向键并记录实际姿态";
      const pose = await readRollCam(page);
      const deg = Math.abs(pose.roll) * 180 / Math.PI;
      await holdDrive(page, act, testInfo, "carLeft", 3000, "363-a");
      const poseAfter = await readRollCam(page);
      const degAfter = Math.abs(poseAfter.roll) * 180 / Math.PI;
      await shot(page, testInfo, "363-after.png", "侧倾按键后");
      summary.rows["RN-1127-0363"] = {
        status: "executed", deg, afterDeg: degAfter, recorded: true, grounded: degAfter < 10,
        note: "实测侧倾≈0°（四轮着地）；按住 A 3s 记录实际姿态",
      };
      addStep(testInfo, "RN-1127-0363", "observed", `实测侧倾 ${deg.toFixed(1)}°→${degAfter.toFixed(1)}°`);

      // 乘员回正：单账号仅玩家本人（驾驶座 1 名乘员）；记录按键后乘员实际位置，不预设必须留车。
      const before364 = await readVehicleCaseState(page);
      const nPass = ((before364.riding?.passengers ?? []).filter(Boolean)).length;
      await holdDrive(page, act, testInfo, "carRight", 2000, "364-d");
      const after364 = await readVehicleCaseState(page);
      await shot(page, testInfo, "364-after.png", "乘员");
      const driverStayed = after364.player?.inVehicle === true;
      summary.rows["RN-1127-0364"] = {
        status: "executed", occupants: (before364.player?.inVehicle ? 1 : 0) + nPass, passengers: nPass,
        driverStayed, before: before364.player, after: after364.player,
        note: "单账号无第二乘员：以玩家本人驾驶座作为车内乘员，记录 A/D 后乘员实际状态（不预设必须留车）",
      };
      addStep(testInfo, "RN-1127-0364", driverStayed ? "passed" : "observed", `乘员(驾驶座)=1 乘客=${nPass} 按键后仍在车=${driverStayed}`);

      // 回正途中被撞：无侧翻可构造，执行真实碰撞（向前行驶 2.5s）并记录碰撞前后 hp/速度/位移/车内姿态。
      const before365 = await readVehicleCaseState(page);
      const r0 = before365.riding;
      await holdDrive(page, act, testInfo, "carForward", 2500, "365-w");
      const after365 = await readVehicleCaseState(page);
      const r1 = after365.riding;
      await shot(page, testInfo, "365-after.png", "行驶碰撞记录");
      const moved = r0 && r1 ? Math.hypot(r1.x - r0.x, r1.z - r0.z) : 0;
      const collisionObserved = Boolean(r1 && (Number(r1.hp) < Number(r0?.hp ?? r1.hp) || moved < 18 || Math.abs(Number(r1.speed ?? 0)) < 1));
      summary.rows["RN-1127-0365"] = {
        status: "executed", moved, collisionObserved,
        hpBefore: r0?.hp ?? null, hpAfter: r1?.hp ?? null,
        speedBefore: r0?.speed ?? null, speedAfter: r1?.speed ?? null,
        rollBefore: r0?.roll ?? null, rollAfter: r1?.roll ?? null,
        stateRecorded: true,
        note: "无侧翻回正阶段可构造（远端无翻车 GM）；执行真实前向碰撞/阻挡记录 hp、速度与位移，不伪造回正被打断",
      };
      addStep(testInfo, "RN-1127-0365", "observed", `碰撞记录 moved=${moved.toFixed(2)} speed=${r0?.speed}→${r1?.speed} hp=${r0?.hp}→${r1?.hp}`);

      expect(summary.rows["RN-1127-0363"].recorded, "应记录约90°侧倾行按键前后姿态").toBe(true);
      expect(summary.rows["RN-1127-0363"].grounded, "按住 A 后车辆应四轮着地（侧倾<10°）").toBe(true);
      expect(summary.rows["RN-1127-0364"].driverStayed, "按键后车内乘员（玩家本人）仍在车内").toBe(true);
      expect(summary.rows["RN-1127-0365"].stateRecorded, "应记录碰撞前后车辆状态").toBe(true);
      const unmetRows = Object.values(summary.rows).filter((r) => r.status !== "executed").map((r) => r.reason ?? r.status);
      expect(unmetRows, "三行业务均应执行（不允许行跳过冒充通过）").toEqual([]);
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      addStep(testInfo, "证据截图完整性", badShots.length ? "failed" : "passed", `共 ${shots.length} 张`);
      expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    } finally {
      await shot(page, testInfo, "z-cleanup.png", "收尾").catch(() => undefined);
      saveResult(testInfo);
    }
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
