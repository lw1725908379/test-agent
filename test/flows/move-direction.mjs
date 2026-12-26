import { humanStepName, humanStepMessage } from "./step-text.mjs";
/**
 * move-direction：方向键动作（W/A/S/D）的公共执行层。
 *
 * 只做「前置 → 前/后截图 → 按住方向键 → 读 metrics → 写 result.json」，
 * 不做业务断言；断言留在各 spec（assert.json 的 specLocation 需要指向 spec 行）。
 */
import fs from "node:fs";
import { prepareOpenSpot } from "./action-prep.mjs";
import { readActionState, assertActionStateShape, holdKeyMeasure } from "./input.mjs";

const seconds = (ms) => `${(Number(ms || 0) / 1000).toFixed(1)} 秒`;
const sourceLabel = (v) => ({ "spawns.exit_port": "港口出口", "spawns.exit_hotel": "旅馆出口", "spawns.exit_beach": "海滩出口", "spawns.exit_coast": "海岸出口", "spawns.player": "玩家位置" }[v] ?? (v || "-"));
const logState = (tag, s) => console.log(new Date().toISOString(), "[chain]", tag, JSON.stringify(s ? {
  x: s.x, y: s.y, z: s.z, yaw: s.yaw, viewYaw: s.viewYaw, grounded: s.grounded,
} : null));

export async function performMoveDirection(page, testInfo, {
  test, expect, caseId, name, key, ratioKey, label,
  moveMs = 700, minClearance = 6, ratioMin = 0.75, camTol = 0.1,
}) {
  const t0 = Date.now();
  const steps = [];
  const shots = [];

  const save = () => {
    try {
      fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
        caseId,
        name,
        module: "进入与准备",
        steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
        shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
      }, null, 2));
    } catch { /* ignore */ }
  };

  const addStep = (stepName, status, message) => {
    const name = humanStepName(stepName);
    const safeMessage = humanStepMessage(message);
    steps.push({ name, status, message: safeMessage, durationMs: null });
    console.log(new Date().toISOString(), "[chain]", `步骤 ${steps.length} ${status} ${name} | ${safeMessage}`);
    save();
  };

  const shot = async (shotName, shotLabel) => {
    const file = testInfo.outputPath(shotName);
    let size = 0;
    for (let i = 0; i < 2; i += 1) {
      await page.screenshot({ path: file }).catch(() => undefined);
      try { size = fs.statSync(file).size; } catch { size = 0; }
      if (size > 1_000) break;
      await page.waitForTimeout(200);
    }
    if (size <= 1_000) throw new Error(`证据截图异常：${shotName}（size=${size}B）`);
    shots.push({ name: shotName, label: shotLabel, path: file, size });
    console.log(new Date().toISOString(), "[chain]", "截图", shotName, `${size}B`, file);
    await testInfo.attach(shotLabel, { path: file, contentType: "image/png" }).catch(() => undefined);
    save();
    return file;
  };

  const { guard, spot, tp, stance } = await prepareOpenSpot(page, { test, testInfo, minClearance });
  addStep("前置：开阔点", "passed",
    `来源：${sourceLabel(spot?.source)}；坐标：(${spot?.point?.x ?? "?"}, ${spot?.point?.z ?? "?"})；净空：${spot?.clearance ?? "?"} 米；门禁：${seconds(guard?.totalMs)}`);

  const before = await readActionState(page);
  assertActionStateShape(before, expect, "移动前");
  logState("移动前", before);
  await shot("move-before.png", `按住 ${key.toUpperCase()} 前`);

  const run = await holdKeyMeasure(page, key, moveMs);
  const m = run.metrics ?? {};
  const camDelta = +(Math.abs((run.after?.viewYaw ?? 0) - (before.viewYaw ?? 0))).toFixed(3);
  const camStable = camDelta <= camTol;
  await shot("move-after.png", `按住 ${key.toUpperCase()} 后`);
  addStep(`按住 ${key.toUpperCase()} 向${label}移动`,
    (m.dist ?? 0) > 1 && (m[ratioKey] ?? 0) > ratioMin && camStable ? "passed" : "failed",
    `位移 ${m.dist} 米；${label}向占比 ${m[ratioKey]}；镜头偏移 ${camDelta} 弧度；耗时 ${seconds(Date.now() - t0)}`);

  const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
  addStep("证据截图", badShots.length ? "failed" : "passed", `共 ${shots.length} 张截图；总耗时 ${seconds(Date.now() - t0)}`);
  await testInfo.attach("steps", { body: JSON.stringify({ guard, spot, tp, stance, move: { key, ms: moveMs, metrics: m, camDelta, camStable }, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2), contentType: "application/json" });
  if (badShots.length) throw new Error(`证据截图缺失或过小：${badShots.map((s) => s.name).join("、")}`);
  return { m, camDelta, camStable, shots, guard, spot, tp, stance };
}
