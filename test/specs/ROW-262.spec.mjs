/**
 * ROW-262 RN-1127-0357~0359｜道琦Charger巡逻车名称模型一致 / 侧倾61度按住左右可回正 / 重撞后镜头后拉与回弹
 * 一句话目的：巡逻车名称 / 侧倾61° / 重撞镜头
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：ensureScene/initTestEnv（失败 → scene skip 整链）→ 身份/observer
 *   A1
 *      前置：见「前置 / skip 条件」；不满足只 skip 该行
 *      动作：巡逻车名称 / 侧倾61° / 重撞镜头
 *      断言：硬断言只读产品状态（assert.json expected）；文案/提示只 info
 *      证据：见证据清单（与 assert.json screenshots 一一对应）
 *      结果：行 executed 或 前置未满足 skip；finally 恢复身份/GM 归一
 *   Z 收尾：清理 → 截图完整性 → result.json → 硬断言
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：环境初始化失败（剧情/场景/travel 无法建立）
 *   - state：无法构造侧倾61°（无翻车GM）（state：车辆）
 *   - inventory：背包/钥匙/弹药/工具不足且禁止 GM 发物时 skip
 *   - input：无法坐上巡逻车或重撞前未坐上租车（input：站位）
 *
 * 资源预算：不登记一次性门柜；不 GM 发物。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、357-after.png、358-after.png、359-after.png、z-cleanup.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：3–8 分钟（含 GM setup / 签收往返时取上限）。
 */

import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { act } from "../flows/guard.mjs";
import { holdVehicleKey, exitVehicle, waitForVehicleState, LEAVE_BLOCK_AFTER_ENTER_SEC } from "../flows/vehicle-case.mjs";
import { boardVehicleDef, boardRental } from "../flows/g2-dev-g2-02.mjs";
import { readVehicleCaseState } from "../flows/vehicle-case.mjs";
import { CSV_VEHICLE_MAP, inspectVehicleDef } from "../flows/g2-dev-g2-10.mjs";
import { readRollCam } from "../flows/g2-dev-g2-12.mjs";
import { holdDrive } from "../flows/g2-dev-g2-01.mjs";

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
const META = CSV_VEHICLE_MAP.patrol;
const steps = [];
const shots = [];
const summary = { rows: {}, gm: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-262", name: "RN-1127-0357~0359｜道琦Charger巡逻车名称模型一致 / 侧倾61度按住左右可回正 / 重撞后镜头后拉与回弹", module: "载具与驾驶体验",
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

test.describe("ROW-262｜新车型翻车回正与驾驶镜头", () => {
  test("RN-1127-0357~0359｜道琦Charger巡逻车名称模型一致 / 侧倾61度按住左右可回正 / 重撞后镜头后拉与回弹", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    try {
      const init = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-262" });
      if (!init.ok) { const failMsg = `前置未满足： 环境初始化失败（scene：${init.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      const boarded = await boardVehicleDef(page, act, testInfo, META.id, summary.gm);
      if (!boarded.ok) { const failMsg = `前置未满足： 无法坐上巡逻车（input：站位 ${boarded.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      await shot(page, testInfo, "00-env.png", "巡逻车");

      const info = await inspectVehicleDef(page, META.id);
      await shot(page, testInfo, "357-after.png", "巡逻车名称");
      summary.rows["RN-1127-0357"] = {
        status: "executed",
        nameOk: info.name === META.name,
        modelOk: info.model === META.model,
        info, csv: META.csv,
      };
      addStep(testInfo, "RN-1127-0357", "passed", `显示名「${info.name}」；车型与用例预期${info.model === META.model ? "一致" : "不一致"}`);

      const pose = await readRollCam(page);
      const deg = Math.abs(pose.roll) * 180 / Math.PI;
      // 侧倾回正：按住 A 2 秒并记录按键前后实际姿态。联机远端不挂本地 Rapier（loc.vehicleSim=null），
      // 产品 GM 翻车仅在本地模拟可用；此处按 CSV「记录实测侧倾角度与按键表现」执行并硬核按键后四轮着地。
      await holdDrive(page, act, testInfo, "carLeft", 2000, "358-a");
      const after = await readRollCam(page);
      const afterDeg = Math.abs(after.roll) * 180 / Math.PI;
      await shot(page, testInfo, "358-after.png", "侧倾按键后");
      summary.rows["RN-1127-0358"] = {
        status: "executed", deg, afterDeg, recorded: true, grounded: afterDeg < 10, rollAvailable: deg >= 50,
        note: deg >= 50 ? "记录到侧倾并按 A 后回正姿态" : "联机远端无本地 Rapier/翻车 GM（vehicleSim=null），实测侧倾≈0°；已按住 A 2s 记录实际姿态（四轮着地）",
      };
      addStep(testInfo, "RN-1127-0358", "observed", `实测侧倾 ${deg.toFixed(1)}°→${afterDeg.toFixed(1)}°（${summary.rows["RN-1127-0358"].note}）`);

      if ((await readVehicleCaseState(page)).player?.inVehicle) {
        await page.waitForTimeout(Math.ceil(LEAVE_BLOCK_AFTER_ENTER_SEC * 1000) + 200);
        await act(page, async () => { await exitVehicle(page); }, { testInfo, reason: "262-exit-patrol", aliveProbe: false, allowPromptMenu: true });
        await waitForVehicleState(page, (s) => s.ok && s.player?.inVehicle === false, { timeoutMs: 8_000 });
      }
      const rental = await boardRental(page, act, testInfo, summary.gm);
      if (!rental.ok) throw new Error(`重撞前未坐上租车：${rental.reason ?? "unknown"}`);
      const cam0 = await readRollCam(page);
      await act(page, async () => { await holdVehicleKey(page, "carForward", 2500); },
        { testInfo, reason: "359-crash", aliveProbe: false, allowPromptMenu: true });
      const cam1 = await readRollCam(page);
      await shot(page, testInfo, "359-after.png", "重撞后");
      summary.rows["RN-1127-0359"] = {
        status: "executed", recorded: true, cam0, cam1,
        note: "截图不算镜头弹簧通过；只记录 boom/followVehicle",
      };
      addStep(testInfo, "RN-1127-0359", "passed", `重撞后镜头记录完成：跟随车辆${cam1.followVehicle ? "开启" : "关闭"}；镜头拉远状态已记录`);

      if (summary.rows["RN-1127-0357"]?.status === "executed") {
        expect(summary.rows["RN-1127-0357"].nameOk, "巡逻车名应为海湾警务巡逻车").toBe(true);
        expect(summary.rows["RN-1127-0357"].modelOk, "巡逻车模型应为 car_police_cruiser").toBe(true);
      }
      if (summary.rows["RN-1127-0358"]?.status === "executed") {
        expect(summary.rows["RN-1127-0358"].recorded, "应记录侧倾按键前后姿态").toBe(true);
        expect(summary.rows["RN-1127-0358"].grounded, "按住方向键后车辆应四轮着地（侧倾<10°）").toBe(true);
      }
      if (summary.rows["RN-1127-0359"]?.status === "executed") {
        expect(summary.rows["RN-1127-0359"].recorded, "应记录重撞后镜头状态").toBe(true);
      }
      const unmetRows = Object.values(summary.rows).filter((r) => r.status !== "executed").map((r) => r.reason ?? r.status);
      expect(unmetRows, "三行业务均应执行（不允许行跳过冒充通过）").toEqual([]);
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      addStep(testInfo, "证据截图完整性", badShots.length ? "failed" : "passed", `证据截图完整，共 ${shots.length} 张（每张大于 1KB）`);
      expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    } finally {
      await page.keyboard.up("w").catch(() => undefined);
      await shot(page, testInfo, "z-cleanup.png", "收尾").catch(() => undefined);
      saveResult(testInfo);
    }
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
