/**
 * ROW-152｜RN-1127-0135 / A13｜摄像头实际观察反馈。
 * S0: 枚举同店可用摄像头，规划保守视锥外/内合法站位；从视锥外安装 observer，保存角度、heat 基线。
 * S1: 真实步行（walk-coach）进入目标视锥到达内站位，不搜索；等待有界反馈并按 analyzeCameraSamples 记录朝向/热度/告警。
 * 硬判据：动作有效（进入视锥）、窗口完整、摄像头采样可读；反馈如实记录，disabledDroop 不算转向。
 * 口径边界：反馈锚点仍为 pending-confirmation。
 * Z: finally 停采样、恢复身份、清理截图。
 */
import { test, expect } from "../fixtures.mjs";
import {
  addStep, analyzeCameraSamples, cameraGeometry, finishObservation, finalizeSecurityCase, findSecurityStore, initSecurityCase,
  planCameraVision, readAlarmSnapshot, saveResult, shotEvidence, startObservation,
} from "../flows/security-case.mjs";
import { walk } from "../flows/prologue.mjs";
import { tpToPoint } from "../flows/start.mjs";

const ROW_ID = "ROW-152";

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-152 摄像头实际观察反馈", () => {
  test("真实走进摄像头视锥并记录实际反馈", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { page } = game;
    const result = { caseId: ROW_ID, steps: [], shots: [], setup: null, cleanup: null, uiEquivalence: "pending-confirmation" };
    saveResult(testInfo, result);
    let identityBefore = null;
    try {
      const init = await initSecurityCase(page, { test, testInfo, rowId: ROW_ID });
      identityBefore = init.identityBefore;
      result.setup = init.setup;
      const store = await findSecurityStore(page, { minContainers: 0, requireCamera: true });
      if (!store) throw new Error( "data-precondition: 无启用电箱+同店可用摄像头的商店候选");
      let selected = null;
      for (const camera of store.cameras) {
        const vision = await planCameraVision(page, camera, { indoor: true });
        if (vision.ok) { selected = { camera, vision }; break; }
      }
      if (!selected) throw new Error( "data-precondition: 摄像头找不到碰撞安全的视锥内外站位对");
      const camera = selected.camera;
      const vision = selected.vision;
      result.store = { panelId: store.panel.id, root: store.panelRoot, cameraId: camera.id, cameraLabel: camera.label ?? null, containerId: null };
      result.vision = { outside: vision.outside, inside: vision.inside, distance: vision.d };
      // coord-guard: allow 视锥外站位仅为真实步行起点，不是交互物，无需朝向校验
      const outsidePrep = await tpToPoint(page, vision.outside, { tolX: 0.35, tolZ: 0.35, tolY: 0.6 });
      if (!outsidePrep.ok) throw new Error( `data-precondition: 视锥外站位不可达（${outsidePrep.reason}）`);
      const started = await startObservation(page);
      if (!started.ok) throw new Error( `data-precondition: observer 不可用（${started.reason}）`);
      const baselineCamera = (started.baseline.cameras ?? []).find((c) => String(c.id) === String(camera.id)) ?? null;
      if (!baselineCamera) throw new Error( "data-precondition: 基线中无法读取目标摄像头");
      result.baseline = { camera: { id: baselineCamera.id, yaw: baselineCamera.yaw, pitch: baselineCamera.pitch, heat: baselineCamera.heat ?? 0, status: baselineCamera.status ?? null }, cameraHeat: started.baseline.run?.cameraHeat ?? 0 };
      await shotEvidence(page, testInfo, result, "ROW-152-camera-outside.png");
      addStep(testInfo, result, "S0 视锥外 observer 与角度/热度基线", "ready", result.baseline);

      // 摄像头顶部 y 高于地面，不能当交互物做 faceWithPrompt/readInReach；真实 walk-coach 到视锥内合法落点后回读位置/地面与视锥几何。
      // prologue.walk 是同步函数，参数为 "x,z;x,z" 字符串（不是数组/Promise）。
      let walked = null;
      try {
        walked = walk(`${vision.outside.x},${vision.outside.z};${vision.inside.x},${vision.inside.z}`, {
          stopRadius: 0.45,
          maxMs: 60_000,
          expectY: vision.inside.y,
          yTol: 0.8,
          log: testInfo.outputPath(`${ROW_ID}-enter-cone.log`),
        });
      } catch (e) { walked = { ok: false, reason: String(e?.message ?? e) }; }
      const arrivalPos = await page.evaluate(() => {
        const p = window.__game?.loc?.player;
        return p ? { x: +Number(p.x).toFixed(2), y: +Number(p.y).toFixed(2), z: +Number(p.z).toFixed(2) } : null;
      }).catch(() => null);
      const arrivalGeo = arrivalPos ? cameraGeometry(camera, { x: arrivalPos.x, y: arrivalPos.y + 1.2, z: arrivalPos.z }, { indoor: true }) : null;
      const arrivalOk = walked?.ok === true && Boolean(arrivalGeo?.ok && arrivalGeo.inCone);
      result.arrival = { ok: arrivalOk, walkOk: walked?.ok === true, reason: walked?.reason ?? null, pos: arrivalPos, geo: arrivalGeo };
      if (!arrivalOk) throw new Error( `data-precondition: 真实步行进入视锥失败（${walked?.reason ?? (arrivalGeo?.inCone ? "unknown" : "not-in-cone")}）`);

      const observed = await finishObservation(page, { ms: 12_000, maxGapMs: 1_200, pollMs: 100 });
      const samples = observed.samples ?? [];
      const feedback = analyzeCameraSamples(samples, camera.id, baselineCamera);
      result.observation = { ok: observed.ok, complete: observed.complete, count: observed.count, maxGapMs: observed.maxGapMs, windowMs: observed.windowMs };
      result.feedback = { ...feedback, rows: feedback.rows?.slice(0, 20) ?? [] };
      await shotEvidence(page, testInfo, result, "ROW-152-camera-observation.png");
      addStep(testInfo, result, "S1 进入视锥后的摄像头反馈", observed.complete ? "observed" : "incomplete", { sampleCount: feedback.sampleCount, maxHeat: feedback.maxHeat, maxCameraHeat: feedback.maxCameraHeat, turned: feedback.turned, disabledDroop: feedback.disabledDroop, maxDetected: feedback.maxDetected, maxAlerting: feedback.maxAlerting });

      expect(arrivalOk, `应真实步行到目标视锥内合法站位（${result.arrival?.reason ?? ""}）`).toBe(true); // A1
      expect(observed.complete, "摄像头反馈观察窗口应完整无断档").toBe(true); // A2
      expect(feedback.sampleCount, "观察窗口内目标摄像头应有可读采样").toBeGreaterThanOrEqual(1); // A3
      expect(feedback.feedbackObserved || feedback.turned, `应记录到实际摄像头反馈（heat=${feedback.maxHeat}, cameraHeat=${feedback.maxCameraHeat}, detected=${feedback.maxDetected}, alerting=${feedback.maxAlerting}, turned=${feedback.turned}, disabledDroop=${feedback.disabledDroop}）`).toBe(true); // A4
    } finally {
      await finalizeSecurityCase(page, testInfo, result, identityBefore);
    }
  });
});
