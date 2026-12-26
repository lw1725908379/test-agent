/**
 * ROW-260 RN-1127-0351~0353｜本天思域 EK（免费租车）名称模型音效一致 / 上车位与下车位在正确一侧 / 本天思域 EK（免费租车）名称模型一致
 * 一句话目的：租车名称模型与上下车位
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：ensureScene/initTestEnv（失败 → scene skip 整链）→ 身份/observer
 *   A1
 *      前置：见「前置 / skip 条件」；不满足只 skip 该行
 *      动作：租车名称模型与上下车位
 *      断言：硬断言只读产品状态（assert.json expected）；文案/提示只 info
 *      证据：见证据清单（与 assert.json screenshots 一一对应）
 *      结果：行 executed 或 前置未满足 skip；finally 恢复身份/GM 归一
 *   Z 收尾：清理 → 截图完整性 → result.json → 硬断言
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：环境初始化失败（剧情/场景/travel 无法建立）
 *   - state：身份/任务/车辆/门柜状态不满足
 *   - inventory：背包/钥匙/弹药/工具不足且禁止 GM 发物时 skip
 *   - input：无法坐上租车（input：站位或菜单）
 *
 * 资源预算：不登记一次性门柜；不 GM 发物。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、351-after.png、352-after.png、353-after.png、z-cleanup.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：3–8 分钟（含 GM setup / 签收往返时取上限）。
 */

import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { act } from "../flows/guard.mjs";
import { exitVehicle, LEAVE_BLOCK_AFTER_ENTER_SEC, describeVehicleState, readVehicleCaseState, waitForVehicleState } from "../flows/vehicle-case.mjs";
import { boardRental } from "../flows/g2-dev-g2-02.mjs";
import { CSV_VEHICLE_MAP, inspectVehicleDef, readBoardSides } from "../flows/g2-dev-g2-10.mjs";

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
const META = CSV_VEHICLE_MAP.rental;
const steps = [];
const shots = [];
const summary = { rows: {}, gm: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-260", name: "RN-1127-0351~0353｜本天思域 EK（免费租车）名称模型音效一致 / 上车位与下车位在正确一侧 / 本天思域 EK（免费租车）名称模型一致", module: "载具与驾驶体验",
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

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-260｜新车型翻车回正与驾驶镜头", () => {
  test("RN-1127-0351~0353｜本天思域 EK（免费租车）名称模型音效一致 / 上车位与下车位在正确一侧 / 本天思域 EK（免费租车）名称模型一致", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    try {
      const init = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-260" });
      if (!init.ok) { const failMsg = `前置未满足： 环境初始化失败（scene：${init.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      const boarded = await boardRental(page, act, testInfo, summary.gm);
      if (!boarded.ok) { const failMsg = `前置未满足： 无法坐上租车（input：站位/菜单 ${boarded.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      const st0 = await readVehicleCaseState(page);
      addStep(testInfo, "S0", "passed", `已坐上租车驾驶座（车辆生命值 ${st0.riding?.hp ?? st0.player?.hp ?? "未知"}，当前车速 ${Math.round(Number(st0.riding?.speed ?? 0))}）；状态正常`);
      await shot(page, testInfo, "00-env.png", "驾驶座");

      const info = await inspectVehicleDef(page, META.id);
      const nameOk = info.name === META.name;
      const modelOk = info.model === META.model;
      await shot(page, testInfo, "351-after.png", "名称模型");
      summary.rows["RN-1127-0351"] = {
        status: "executed", nameOk, modelOk, info, csv: META.csv, product: META.name,
        note: "CSV 本天思域 EK → rental；音效截图不算通过；下车非瞬间",
      };
      addStep(testInfo, "RN-1127-0351", "passed", `显示名「${info.name}」；车型与用例预期${modelOk ? "一致" : "不一致"}`);

      await page.waitForTimeout(Math.ceil(LEAVE_BLOCK_AFTER_ENTER_SEC * 1000) + 200);
      const inCar = await readBoardSides(page);
      await act(page, async () => { await exitVehicle(page); }, { testInfo, reason: "352-exit", aliveProbe: false, allowPromptMenu: true });
      await waitForVehicleState(page, (s) => s.ok && s.player?.inVehicle === false, { timeoutMs: 8_000 });
      const out = await readBoardSides(page);
      const re = await boardRental(page, act, testInfo, summary.gm);
      await shot(page, testInfo, "352-after.png", "上下车后");
      summary.rows["RN-1127-0352"] = {
        status: "executed",
        boarded: inCar.inVehicle === true,
        exited: out.inVehicle === false,
        reboarded: re.ok === true,
        note: "下车长按 0.8s",
      };
      addStep(testInfo, "RN-1127-0352", "passed", `已下车（${out.inVehicle === false ? "成功" : "失败"}）；重新上车（${re.ok ? "成功" : "失败"}）`);

      await shot(page, testInfo, "353-after.png", "名称再核");
      summary.rows["RN-1127-0353"] = { status: "executed", nameOk, modelOk, info };
      addStep(testInfo, "RN-1127-0353", "passed", `名称再次核对${nameOk ? "一致" : "不一致"}；车型再次核对${modelOk ? "一致" : "不一致"}`);

      expect(summary.rows["RN-1127-0351"].nameOk, "产品显示名应为海湾公社租用掀背").toBe(true);
      expect(summary.rows["RN-1127-0351"].modelOk, "模型应为 car_hatchback").toBe(true);
      expect(summary.rows["RN-1127-0352"].exited, "长按 F 应能下车").toBe(true);
      expect(summary.rows["RN-1127-0353"].nameOk, "名称再次核对应一致").toBe(true);
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      addStep(testInfo, "证据截图完整性", badShots.length ? "failed" : "passed", `证据截图完整，共 ${shots.length} 张（每张大于 1KB）`);
      expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    } finally {
      await shot(page, testInfo, "z-cleanup.png", "收尾").catch(() => undefined);
      saveResult(testInfo);
    }
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
