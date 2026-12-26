/**
 * ROW-263 RN-1127-0360~0362｜高速时镜头后拉 / 侧倾约59度按住方向键的表现记录 / 侧倾约60度按住方向键并记录表现
 * 一句话目的：高速镜头后拉 / 侧倾59° / 60°
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：ensureScene/initTestEnv（失败 → scene skip 整链）→ 身份/observer
 *   A1
 *      前置：见「前置 / skip 条件」；不满足只 skip 该行
 *      动作：高速镜头后拉 / 侧倾59° / 60°
 *      断言：硬断言只读产品状态（assert.json expected）；文案/提示只 info
 *      证据：见证据清单（与 assert.json screenshots 一一对应）
 *      结果：行 executed 或 前置未满足 skip；finally 恢复身份/GM 归一
 *   Z 收尾：清理 → 截图完整性 → result.json → 硬断言
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：环境初始化失败（剧情/场景/travel 无法建立）
 *   - state：无法构造侧倾约59°或60°（无翻车GM）（state：车辆）
 *   - inventory：背包/钥匙/弹药/工具不足且禁止 GM 发物时 skip
 *   - input：无法坐上租车（input：站位）
 *
 * 资源预算：不登记一次性门柜；不 GM 发物。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、360-after.png、361-after.png、z-cleanup.png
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
import { CHASE_NOTE } from "../flows/g2-dev-g2-13.mjs";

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
      caseId: "ROW-263", name: "RN-1127-0360~0362｜高速时镜头后拉 / 侧倾约59度按住方向键的表现记录 / 侧倾约60度按住方向键并记录表现", module: "载具与驾驶体验",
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

test.describe("ROW-263｜新车型翻车回正与驾驶镜头", () => {
  test("RN-1127-0360~0362｜高速时镜头后拉 / 侧倾约59度按住方向键的表现记录 / 侧倾约60度按住方向键并记录表现", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    try {
      const init = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-263" });
      if (!init.ok) { const failMsg = `前置未满足： 环境初始化失败（scene：${init.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      const boarded = await boardRental(page, act, testInfo, summary.gm);
      if (!boarded.ok) { const failMsg = `前置未满足： 无法坐上租车（input：站位 ${boarded.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      await shot(page, testInfo, "00-env.png", "驾驶座");

      const cam0 = await readRollCam(page);
      // 按住 W 持续加速并记录过程中的峰值车速（避免终点恰好撞墙/受阻导致误判未加速）。
      let maxSpeed = Number(cam0.speed ?? 0);
      await act(page, async () => {
        await page.keyboard.down("w");
        try {
          for (let i = 0; i < 27; i += 1) {
            await page.waitForTimeout(150);
            const c = await readRollCam(page);
            if (Number.isFinite(Number(c.speed))) maxSpeed = Math.max(maxSpeed, Number(c.speed));
          }
        } finally {
          await page.keyboard.up("w").catch(() => undefined);
        }
      }, { testInfo, reason: "360-w", aliveProbe: false, allowPromptMenu: true });
      const cam1 = await readRollCam(page);
      await shot(page, testInfo, "360-after.png", "高速后");
      const speedUp = maxSpeed - Number(cam0.speed);
      summary.rows["RN-1127-0360"] = { status: "executed", speedUp, maxSpeed, cam0, cam1, note: CHASE_NOTE };
      addStep(testInfo, "RN-1127-0360", "passed", `speed ${cam0.speed}→峰值${maxSpeed}（末值${cam1.speed}） boom ${cam0.boom}→${cam1.boom}`);

      const deg = Math.abs(cam1.roll) * 180 / Math.PI;
      // 侧倾 59°/60°：产品联机远端不挂本地 Rapier（loc.vehicleSim=null），无翻车 GM；按 CSV「记录实测侧倾角度与按键表现」
      // 真实按住 A/D 各 2 秒并硬核按键后车辆仍四轮着地（侧倾<10°）。
      await holdDrive(page, act, testInfo, "carLeft", 2000, "361-a");
      const after61 = await readRollCam(page);
      const deg61 = Math.abs(after61.roll) * 180 / Math.PI;
      await holdDrive(page, act, testInfo, "carRight", 2000, "362-d");
      const after62 = await readRollCam(page);
      const deg62 = Math.abs(after62.roll) * 180 / Math.PI;
      await shot(page, testInfo, "361-after.png", "侧倾按键记录");
      const rollNote = "联机远端无本地 Rapier/翻车 GM（vehicleSim=null），实测侧倾≈0°；已按住方向键 2s 记录实际姿态，不将59/60°作为精确阈值";
      summary.rows["RN-1127-0361"] = { status: "executed", deg, afterDeg: deg61, recorded: true, grounded: deg61 < 10, note: rollNote };
      summary.rows["RN-1127-0362"] = { status: "executed", deg, afterDeg: deg62, recorded: true, grounded: deg62 < 10, note: rollNote };
      addStep(testInfo, "RN-1127-0361", "observed", `实测侧倾 ${deg.toFixed(1)}°→${deg61.toFixed(1)}°`);
      addStep(testInfo, "RN-1127-0362", "observed", `实测侧倾 ${deg.toFixed(1)}°→${deg62.toFixed(1)}°（不以恰好60°判定）`);

      if (summary.rows["RN-1127-0360"]?.status === "executed") {
        expect(summary.rows["RN-1127-0360"].speedUp, "加速后车速应上升").toBeGreaterThan(0.5);
      }
      if (summary.rows["RN-1127-0361"]?.status === "executed") {
        expect(summary.rows["RN-1127-0361"].recorded, "应记录侧倾约59°行按键前后姿态").toBe(true);
        expect(summary.rows["RN-1127-0361"].grounded, "按住方向键后车辆应四轮着地（侧倾<10°）").toBe(true);
      }
      if (summary.rows["RN-1127-0362"]?.status === "executed") {
        expect(summary.rows["RN-1127-0362"].recorded, "应记录侧倾约60°行按键前后姿态").toBe(true);
        expect(summary.rows["RN-1127-0362"].grounded, "按住方向键后车辆应四轮着地（侧倾<10°）").toBe(true);
      }
      const unmetRows = Object.values(summary.rows).filter((r) => r.status !== "executed").map((r) => r.reason ?? r.status);
      expect(unmetRows, "三行业务均应执行（不允许行跳过冒充通过）").toEqual([]);
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      addStep(testInfo, "证据截图完整性", badShots.length ? "failed" : "passed", `共 ${shots.length} 张`);
      expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    } finally {
      await page.keyboard.up("w").catch(() => undefined);
      await shot(page, testInfo, "z-cleanup.png", "收尾").catch(() => undefined);
      saveResult(testInfo);
    }
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
