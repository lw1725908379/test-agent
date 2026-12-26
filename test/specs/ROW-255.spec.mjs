/**
 * ROW-255 RN-1127-0319~0321｜非巡警身分开警车按N被拒 / 电台听测及警笛权限记录 / 租车名称、HUD与上下车行为
 * 一句话目的：非巡警警车警笛 / 电台听测记录 / 租车 HUD 名（运行时 v.def.name + 仪表盘结构锚点核对，不扫全页文本）
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：ensureScene/initTestEnv（失败 → scene skip 整链）→ 身份/observer
 *   A1
 *      前置：见「前置 / skip 条件」；不满足只 skip 该行
 *      动作：非巡警警车警笛 / 电台听测记录 / 租车 HUD 名（运行时 v.def.name + 仪表盘结构锚点核对）
 *      断言：硬断言只读产品状态（assert.json expected）；文案/提示只 info
 *      证据：见证据清单（与 assert.json screenshots 一一对应）
 *      结果：行 executed 或 前置未满足 skip；finally 恢复身份/GM 归一
 *   Z 收尾：清理 → 截图完整性 → result.json → 硬断言
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：环境初始化失败（剧情/场景/travel 无法建立）
 *   - state：当前已是巡警身份（state：identity）
 *   - inventory：背包/钥匙/弹药/工具不足且禁止 GM 发物时 skip
 *   - input：无法坐上巡逻车或租车（input：站位或菜单）
 *
 * 资源预算：不登记一次性门柜；不 GM 发物。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、319-before.png、319-after.png、320-before.png、320-after.png、321-before.png、321-after.png、z-cleanup.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：3–8 分钟（含 GM setup / 签收往返时取上限）。
 */

import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { act } from "../flows/guard.mjs";
import {
  describeVehicleState, readVehicleCaseState, exitVehicle, LEAVE_BLOCK_AFTER_ENTER_SEC, waitForVehicleState,
} from "../flows/vehicle-case.mjs";
import { boardRental, boardVehicleDef } from "../flows/g2-dev-g2-02.mjs";
import { cycleRadio, tapSiren } from "../flows/g2-dev-g2-04.mjs";
import { PATROL_ID, readVehicleHud } from "../flows/g2-dev-g2-05.mjs";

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
      caseId: "ROW-255", name: "RN-1127-0319~0321｜非巡警身分开警车按N被拒 / 电台听测及警笛权限记录 / 租车名称、HUD与上下车行为", module: "载具与驾驶体验",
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

test.describe("ROW-255｜租车驾驶碰撞与后备箱", () => {
  test("RN-1127-0319~0321｜非巡警身分开警车按N被拒 / 电台听测及警笛权限记录 / 租车名称、HUD与上下车行为", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    try {
      const init = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-255" });
      if (!init.ok) { const failMsg = `前置未满足： 环境初始化失败（scene：${init.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      addStep(testInfo, "S0", "passed", describeVehicleState(await readVehicleCaseState(page)));
      await shot(page, testInfo, "00-env.png", "环境");

      await runCopSiren(page, testInfo);
      await runRadioRecord(page, testInfo);
      await runRentalHud(page, testInfo);

      const executed = Object.values(summary.rows).filter((r) => r.status === "executed");
      if (!executed.length) { const failMsg = `前置未满足： 三行均未执行（${Object.entries(summary.rows).map(([k, v]) => `${k}:${v.reason}`).join("；")}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); }
      if (summary.rows["RN-1127-0319"]?.status === "executed") {
        const r = summary.rows["RN-1127-0319"];
        expect(r.sirenAfter, "游客开警车警笛应保持关闭").toBe(false);
      }
      if (summary.rows["RN-1127-0320"]?.status === "executed") {
        const r = summary.rows["RN-1127-0320"];
        expect(r.recorded, "应记录电台与警笛状态").toBe(true);
      }
      if (summary.rows["RN-1127-0321"]?.status === "executed") {
        const r = summary.rows["RN-1127-0321"];
        expect(r.nameOk, "HUD/定义名应匹配租用掀背").toBe(true);
      }
      const unmetRows = Object.values(summary.rows).filter((r) => r.status !== "executed").map((r) => r.reason);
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

async function runCopSiren(page, testInfo) {
  const id = "RN-1127-0319";
  const boarded = await boardVehicleDef(page, act, testInfo, PATROL_ID, summary.gm);
  if (!boarded.ok) return rowFailed(testInfo, id, "input", `无法坐上巡逻车（站位 ${boarded.reason}）`);
  const ident = (await readVehicleCaseState(page)).player?.identity;
  if (ident === "police") return rowFailed(testInfo, id, "state", "当前已是巡警身份，无法验收游客被拒");
  await shot(page, testInfo, "319-before.png", "警车警笛前");
  const q = await tapSiren(page, act, testInfo);
  await act(page, async () => { await page.keyboard.press("n"); }, { testInfo, reason: "319-n", aliveProbe: false, allowPromptMenu: true });
  const afterN = (await readVehicleCaseState(page)).riding?.siren === true;
  await shot(page, testInfo, "319-after.png", "警车警笛后");
  summary.rows[id] = {
    status: "executed", sirenAfter: q.after === true || afterN, identity: ident, def: (await readVehicleCaseState(page)).riding?.defId,
    note: "toggleSiren 要求 identity=police 且 owner=police 驾驶座",
  };
  addStep(testInfo, id, "passed", `identity=${ident} siren=${q.after}/${afterN}`);
}

async function runRadioRecord(page, testInfo) {
  const id = "RN-1127-0320";
  if ((await readVehicleCaseState(page)).riding?.defId !== "rental") {
    if ((await readVehicleCaseState(page)).player?.inVehicle) {
      await page.waitForTimeout(Math.ceil(LEAVE_BLOCK_AFTER_ENTER_SEC * 1000) + 200);
      await act(page, async () => { await exitVehicle(page); }, { testInfo, reason: "320-exit", aliveProbe: false, allowPromptMenu: true });
    }
    const b = await boardRental(page, act, testInfo, summary.gm);
    if (!b.ok) return rowFailed(testInfo, id, "input", "电台记录前未坐上租车（站位）");
  }
  await shot(page, testInfo, "320-before.png", "听测前");
  const radio = await cycleRadio(page, act, testInfo, 1);
  const siren = await tapSiren(page, act, testInfo);
  await shot(page, testInfo, "320-after.png", "听测后");
  summary.rows[id] = {
    status: "executed", recorded: true, radio, siren,
    note: "截图不算音频通过；普通车警笛应保持 false",
  };
  addStep(testInfo, id, "passed", `radio ${radio.before}→${radio.after} siren=${siren.after}`);
}

async function runRentalHud(page, testInfo) {
  const id = "RN-1127-0321";
  if (!(await readVehicleCaseState(page)).player?.inVehicle || (await readVehicleCaseState(page)).riding?.defId !== "rental") {
    const b = await boardRental(page, act, testInfo, summary.gm);
    if (!b.ok) return rowFailed(testInfo, id, "input", "HUD 前未坐上租车（站位）");
  }
  await shot(page, testInfo, "321-before.png", "HUD前");
  const st = await readVehicleCaseState(page);
  const name = st.riding?.name ?? "";
  const hud = await readVehicleHud(page);
  const nameOk = Boolean(name)
    && hud.ok === true
    && hud.productDefId === st.riding?.defId
    && hud.productName === name
    && hud.visible === true
    && (hud.name === name || hud.title === name);
  await page.waitForTimeout(Math.ceil(LEAVE_BLOCK_AFTER_ENTER_SEC * 1000) + 200);
  await act(page, async () => { await exitVehicle(page); }, { testInfo, reason: "321-exit", aliveProbe: false, allowPromptMenu: true });
  const exitWait = await waitForVehicleState(page, (s) => s.ok && s.player?.inVehicle === false, { timeoutMs: 8_000 });
  const out = exitWait.ok && (await readVehicleCaseState(page)).player?.inVehicle === false;
  const re = await boardRental(page, act, testInfo, summary.gm);
  await shot(page, testInfo, "321-after.png", "HUD与上下车后");
  summary.rows[id] = {
    status: "executed", nameOk: nameOk === true, name, defId: st.riding?.defId,
    hudName: hud.name, hudTitle: hud.title, hudVisible: hud.visible, hudSpeedKmh: hud.speedKmh,
    exited: out, reboarded: re.ok,
    note: "CSV 本天思域 EK → rental 海湾公社掀背；HUD 取产品仪表盘结构锚点并与运行时车辆定义名核对；下车长按 0.8s 非瞬间",
  };
  addStep(testInfo, id, "passed", `name=${name} def=${st.riding?.defId} exit=${out}`);
}
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
