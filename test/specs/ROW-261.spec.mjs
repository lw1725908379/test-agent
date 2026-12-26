/**
 * ROW-261 RN-1127-0354~0356｜本天思域三厢名称模型一致 / 雪芙兰Express名称模型一致 / 道琦挑战者名称模型一致
 * 一句话目的：三厢/厢货/肌肉车名称模型
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：ensureScene/initTestEnv（失败 → scene skip 整链）→ 身份/observer
 *   A1
 *      前置：见「前置 / skip 条件」；不满足只 skip 该行
 *      动作：三厢/厢货/肌肉车名称模型
 *      断言：硬断言只读产品状态（assert.json expected）；文案/提示只 info
 *      证据：见证据清单（与 assert.json screenshots 一一对应）
 *      结果：行 executed 或 前置未满足 skip；finally 恢复身份/GM 归一
 *   Z 收尾：清理 → 截图完整性 → result.json → 硬断言（含 unmetRows 全量守卫）
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：环境初始化失败（剧情/场景/travel 无法建立）
 *   - state：身份/任务/车辆/门柜状态不满足
 *   - inventory：背包/钥匙/弹药/工具不足且禁止 GM 发物时 skip
 *   - input：无法生成或坐上目标车型（input：站位）
 *
 * 资源预算：不登记一次性门柜；不 GM 发物。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、solano-after.png、van-after.png、blaze-after.png、z-cleanup.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：3–8 分钟（含 GM setup / 签收往返时取上限）。
 */

import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { act } from "../flows/guard.mjs";
import { boardVehicleDef } from "../flows/g2-dev-g2-02.mjs";
import { CSV_VEHICLE_MAP, inspectVehicleDef } from "../flows/g2-dev-g2-10.mjs";
import { exitVehicle, LEAVE_BLOCK_AFTER_ENTER_SEC, waitForVehicleState } from "../flows/vehicle-case.mjs";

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

const SCENE_ID = "motel";
const ORDER = ["solano", "van", "blaze"];
const CASE_OF = { solano: "RN-1127-0354", van: "RN-1127-0355", blaze: "RN-1127-0356" };
const steps = [];
const shots = [];
const summary = { rows: {}, gm: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-261", name: "RN-1127-0354~0356｜本天思域三厢名称模型一致 / 雪芙兰Express名称模型一致 / 道琦挑战者名称模型一致", module: "载具与驾驶体验",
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

test.describe("ROW-261｜新车型翻车回正与驾驶镜头", () => {
  test("RN-1127-0354~0356｜本天思域三厢名称模型一致 / 雪芙兰Express名称模型一致 / 道琦挑战者名称模型一致", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    try {
      const init = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-261" });
      if (!init.ok) { const failMsg = `前置未满足： 环境初始化失败（scene：${init.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      await shot(page, testInfo, "00-env.png", "环境");

      for (const defId of ORDER) {
        const id = CASE_OF[defId];
        const meta = CSV_VEHICLE_MAP[defId];
        const b = await boardVehicleDef(page, act, testInfo, defId, summary.gm);
        if (!b.ok) {
          rowFailed(testInfo, id, "input", `无法生成或坐上 ${defId}（站位 ${b.reason}）`);
          continue;
        }
        const info = await inspectVehicleDef(page, defId);
        const nameOk = info.name === meta.name;
        const modelOk = info.model === meta.model;
        await shot(page, testInfo, `${defId}-after.png`, meta.name);
        summary.rows[id] = { status: "executed", nameOk, modelOk, info, csv: meta.csv, product: meta.name };
        addStep(testInfo, id, "passed", `显示名「${info.name}」核对${nameOk ? "一致" : "不一致"}；车型核对${modelOk ? "一致" : "不一致"}`);
        await page.waitForTimeout(Math.ceil(LEAVE_BLOCK_AFTER_ENTER_SEC * 1000) + 200);
        await act(page, async () => { await exitVehicle(page); }, { testInfo, reason: `exit-${defId}`, aliveProbe: false, allowPromptMenu: true });
        await waitForVehicleState(page, (s) => s.ok && s.player?.inVehicle === false, { timeoutMs: 8_000 });
      }

      const executed = Object.values(summary.rows).filter((r) => r.status === "executed");
      if (!executed.length) { const failMsg = `前置未满足： 三行均未执行`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); }
      if (summary.rows["RN-1127-0354"]?.status === "executed") {
        expect(summary.rows["RN-1127-0354"].nameOk, "三厢显示名应为星澜 S4").toBe(true);
        expect(summary.rows["RN-1127-0354"].modelOk, "三厢模型应为 car_sedan").toBe(true);
      }
      if (summary.rows["RN-1127-0355"]?.status === "executed") {
        expect(summary.rows["RN-1127-0355"].nameOk, "厢货显示名应为铁锚 H3").toBe(true);
        expect(summary.rows["RN-1127-0355"].modelOk, "厢货模型应为 car_cargo_van").toBe(true);
      }
      if (summary.rows["RN-1127-0356"]?.status === "executed") {
        expect(summary.rows["RN-1127-0356"].nameOk, "肌肉车显示名应为炽焰 C8").toBe(true);
        expect(summary.rows["RN-1127-0356"].modelOk, "肌肉车模型应为 car_luxury").toBe(true);
      }
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      addStep(testInfo, "证据截图完整性", badShots.length ? "failed" : "passed", `证据截图完整，共 ${shots.length} 张（每张大于 1KB）`);
      expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
      const unmetRows = Object.values(summary.rows).filter((r) => r.status !== "executed").map((r) => r.reason ?? r.status);
      expect(unmetRows, "三行业务均应执行（不允许行跳过冒充通过）").toEqual([]);
    } finally {
      await shot(page, testInfo, "z-cleanup.png", "收尾").catch(() => undefined);
      saveResult(testInfo);
    }
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
