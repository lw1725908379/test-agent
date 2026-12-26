/**
 * ROW-341 RN-1127-0051~0052｜步行在跨海港口大桥打开撤离区菜单 / 驾车在跨海港口大桥打开撤离区菜单
 * 一句话目的：在火烈鸟礁（motel）验证步行与驾车两种状态下，靠近跨海港口大桥出口 exit_w 时世界菜单均出现「打开全局地图」「前往迈阿密海滨特区」两项且均可操作（驾车时由载具菜单附加 targetId=exit_w 的出口选项）；本用例只验证菜单与可操作性，不按 E 执行离开（避免不可逆跨图）。
 *
 * 设计原则（rn-spec-batch-upgrade / G6 节点化）：
 *   - 单 test 一次前置 / 两行独立块：S0 initTestEnv(motel,{force:true,ensureOnFoot:true})；CASE-0051 步行菜单 → CASE-0052 驾车菜单（GM 构造 rental + TP 站位 setup，记录 summary.gm）；
 *   - 零 skip（2026-12-18 用户口径）：每行前置由 GM/travel.go/运行时 TP 构造，构造失败记 failed 行与中文步骤并由末尾 unmetRows=[] 硬断言兜底、rows.*.status=executed；
 *   - 动态不写死坐标：复用 b00-dev-b00-03 findExitStand/findCarSpawnStandNearExit（按 loc.defaultInteractRadius/def.borderExits/grid 扫点）→ tpToPoint（setup）→ faceTarget；
 *   - 驾车：GM spawnVehicle（rental，仅 setup）→ 真实世界菜单 enter+E 上车（失败 boardVehicleByCommand 兜底并记 via；2026-12-16 坑）→ 面向出口 → 读驾车世界菜单（产品 menu.ts:102-107 驾驶位附加 exit 选项带 targetId）；
 *   - 菜单判断只读产品 __loop.input.interaction 模型（readWorldMenuState）：menu.open、title、options{id,text,blocked,targetId,selected}；不按 E 执行、不触发 action/loading/跨图；
 *   - 证据成对 >1KB：00-env、01-walk-exit-menu、02-drive-car-near-exit、03-drive-exit-menu、04-restored；result.json 增量中文 steps/shots、[chain] ISO。
 *
 * 节点表（G6：每节点可独立重跑）：
 *   N0-env：initTestEnv(motel)+closeIntro+ensureInput+closePanels → locId=motel 输入可用（00-env.png）
 *   N1-walk-menu（0051）：findExitStand(exit_w)→TP→faceTarget→等菜单 use「打开全局地图」+roam「前往迈阿密海滨特区」非 blocked（01-walk-exit-menu.png）
 *   N2-drive-menu（0052）：findCarSpawnStandNearExit→TP→gmCall spawnVehicle(rental)→真实菜单/ctl.vehicle 上车→faceTarget(exit)→等驾车菜单两项带 targetId=exit_w 非 blocked（02-drive-car-near-exit.png、03-drive-exit-menu.png）
 *   Z-cleanup：exitVehicle(长按 E 下车)/closeResidualPanels（04-restored.png）
 *
 * 产品源码映射（D:/codes/redname @ e33eb722bb，只读）：
 *   - motelV2.ts:139-142 exit_w「跨海港口大桥」；motel.ts:15-17 buildMotelV2；
 *   - core/systems/drops.ts:852-889 registerInteraction("exit")：isMotel title=it.data.name||it.label，options use「打开全局地图」+ roam「前往迈阿密海滨特区」；vehicleOk:true；dur=1.5s hold（:619-621）；
 *   - core/systems/menu.ts:102-107 驾驶位世界菜单附加 exit 选项 targetId=it.id；:248-262 chooseWorldOption 按 targetId 执行；
 *   - core/systems/tools.ts:386-401 gmSpawnVehicle（玩家周围右手→左手→前→后 2.6/5m 三圆空地，owner player）；levelBlueprints.ts:520-521 exitFootM/exitVehicleM。
 *
 * 前置 / 前置不足条件（零 skip，仅记录归因 kind，不落地 test.skip）：
 *   - scene：initTestEnv(motel) 首次失败后按 force+ensureOnFoot 重建一次，仍失败抛错（scene）
 *   - state：exit_w 交互/边界数据缺失、findExitStand/findCarSpawnStandNearExit 无合法站位、GM 刷车未生成 rental（state：车辆/exit_w 站位）
 *   - input：ensureInput 失败、上车菜单/ctl.vehicle 兜底失败、世界菜单未出现两项/滚轮不可用（input）
 *   以上任一不满足都写 failed 行/步骤 + 截图现场，末尾由 unmetRows=[] 与 rows.*.status=executed 硬断言判失败；不为测试通过放宽阈值。
 *
 * 证据清单：00-env.png、01-walk-exit-menu.png、02-drive-car-near-exit.png、03-drive-exit-menu.png、04-restored.png
 * 预期耗时：约 2–4 分钟（motel init 40–90s；步行菜单 10–20s；刷车+上车+菜单 20–40s；test.setTimeout 600s）。
 * 业务流（单 test，一次前置）：按上「节点表（G6）」执行 N0-env → N1-walk-menu（步行 exit_w 菜单 0051）→ N2-drive-menu（驾车 exit_w 菜单 0052，GM rental setup）→ Z-cleanup；两行各自独立失败记录，末尾 unmetRows===[] 硬断言。
 * 断言顺序：S0 前置（失败抛错）→ N1 步行菜单（站位/菜单/选项非 blocked）→ N2 驾车菜单（GM rental/真实上车/菜单两项带 targetId=exit_w）→ finally 收尾/截图 → 前置不足汇总（failed 步骤，不跳过）→ 证据完整性 → 已执行行硬断言（A1–A*）→ unmetRows===[]。
 * 资源预算：GM 仅 setup 一辆 rental（gmCall spawnVehicle，运行时实体，离场/重进清理）与 TP 站位；无 GM 物品/资金；收尾 exitVehicle/closeResidualPanels；不改 lane/账号/共享房。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { closePanels } from "../flows/identity.mjs";
import {
  EXIT_ID, readRidingState, readEscapeState, prepareWalkAtMotelExit, prepareDriveAtMotelExit,
  waitMotelExitMenu, exitVehicleCleanup,
} from "../flows/g6-dev-g6-01.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";

// [零 skip] 场景初始化失败时用产品 travel.go 重建一次（force+ensureOnFoot），仍失败按硬失败抛错，不再跳过用例。
const initTestEnv = async (page, target, opts = {}) => {
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    const retry = await initTestEnvRaw(page, target, { ...(opts ?? {}), force: true, ensureOnFoot: true, why: `${opts?.why ?? "env-init"}:retry` })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    res = { ...retry, firstFailure: res?.reason ?? null, retryAttempted: true };
  }
  return res;
};

const CASE_ID = "ROW-341";
const ROW_WALK = "RN-1127-0051";
const ROW_DRIVE = "RN-1127-0052";
const steps = [];
const shots = [];
const unmetRows = [];
const summary = {
  wi: "DEV-G6-01", rows: {}, observed: {}, gm: [],
  legacyCsvDiff: {
    menu: "产品 motel exit_w 菜单（drops.ts:852-889）title=跨海港口大桥，options use「打开全局地图」+ roam「前往迈阿密海滨特区」；与 CSV 预期一致，不按 E 执行离开（防跨图不可逆）。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0051~0052｜步行在跨海港口大桥打开撤离区菜单 / 驾车在跨海港口大桥打开撤离区菜单",
      module: "进入与准备",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
      summary,
    }, null, 2));
  } catch { /* ignore */ }
};
const attachSteps = async (testInfo) => {
  await testInfo.attach("steps", {
    body: Buffer.from(JSON.stringify({ steps, summary, unmetRows, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2)),
    contentType: "application/json",
  }).catch(() => undefined);
};
const log = (...a) => console.log(new Date().toISOString(), "[chain]", ...a);
const addStep = (testInfo, name, status, message) => {
  const safeName = humanStepName(name);
  const safeMessage = humanStepMessage(message);
  steps.push({ name: safeName, status, message: safeMessage, durationMs: null });
  log(`步骤 ${steps.length} ${status} ${safeName} | ${safeMessage}`);
  saveResult(testInfo);
};
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 2; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(300);
  }
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  shots.push({ name, label, path: file, size });
  log("shot", name, `${size}B`, file);
  await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return file;
};
const rowFailed = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "failed", kind, reason };
  if (!unmetRows.includes(id)) unmetRows.push(id);
  addStep(testInfo, `${id} 前置不足`, "failed", `前置未满足(${kind}): ${reason}`);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-341｜火烈鸟礁撤离区出发选项", () => {
  test("RN-1127-0051~0052｜步行在跨海港口大桥打开撤离区菜单 / 驾车在跨海港口大桥打开撤离区菜单", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    const obs = { init: null, env: null, walk: null, drive: null, cleanup: null };
    summary.observed = obs;
    try {
      await test.step("S0 火烈鸟礁环境与输入前置", async () => {
        const init = await initTestEnv(page, "motel", { force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
        obs.init = { ok: init.ok, scene: init.scene?.how ?? null, sceneMs: init.scene?.ms ?? null, reason: init.reason ?? null };
        addStep(testInfo, "S0 环境初始化", init.ok ? "passed" : "failed", `进入火烈鸟礁成功=${init.ok ? "是" : "否"}；方式=${obs.init.scene ?? "无"}；原因=${obs.init.reason ?? "无"}`);
        if (!init.ok) {
          rowFailed(testInfo, ROW_WALK, "scene", `initTestEnv(motel) 失败（${init.reason ?? "unknown"}）`);
          rowFailed(testInfo, ROW_DRIVE, "scene", `initTestEnv(motel) 失败（${init.reason ?? "unknown"}）`);
          await attachSteps(testInfo);
          const failMsg = `前置未满足： 环境初始化失败（scene：${init.reason ?? "unknown"}；已按 force+ensureOnFoot 重建一次）`;
          addStep(testInfo, "S0 前置构造失败（零 skip）", "failed", failMsg);
          throw new Error(failMsg);
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 4_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        addStep(testInfo, "S0 输入可用", ub.ok ? "passed" : "failed", `输入可用=${ub.ok ? "是" : "否"}；原因=${ub.reason ?? "无"}`);
        if (!ub.ok) {
          rowFailed(testInfo, ROW_WALK, "input", `ensureInput 失败（${ub.reason ?? "unknown"}）`);
          rowFailed(testInfo, ROW_DRIVE, "input", `ensureInput 失败（${ub.reason ?? "unknown"}）`);
          await attachSteps(testInfo);
          const failMsg = `前置未满足： 输入被阻塞（input：${ub.reason ?? "unknown"}）`;
          addStep(testInfo, "S0 前置构造失败（零 skip）", "failed", failMsg);
          throw new Error(failMsg);
        }
        await closePanels(page).catch(() => undefined);
        const env = await readRidingState(page, { exitId: EXIT_ID });
        const esc = await readEscapeState(page, { exitId: EXIT_ID });
        obs.env = { locId: env.locId, locKind: env.locKind, locName: env.locName, inCar: env.inCar, exit: env.exit, exitInter: esc.exitInter, exitRadius: esc.exitRadius, player: env.player };
        await shot(page, testInfo, "00-env.png", "火烈鸟礁场景就绪（步行）");
      });

      await test.step("S1 RN-1127-0051 步行在跨海港口大桥打开撤离区菜单", async () => {
        const prep = await prepareWalkAtMotelExit(page, { testInfo, reason: "ROW-341-0051" }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 140) }));
        if (prep.ok) summary.gm.push({ action: "TP 站位(setup walk exit_w)", point: prep.stand, ok: true });
        if (!prep.ok) {
          obs.walk = { ok: false, stage: prep.stage ?? null, reason: prep.reason ?? "prepare-failed", prep };
          rowFailed(testInfo, ROW_WALK, prep.stage === "stand" ? "state" : "input", `步行出口站位未就绪（${prep.reason ?? "unknown"}）`);
        } else {
          const menu = await waitMotelExitMenu(page, { exitId: EXIT_ID, inCar: false, timeoutMs: 8_000 });
          obs.walk = {
            ok: Boolean(menu.ok),
            stage: "menu",
            stand: prep.stand, radius: prep.radius ?? null, exit: prep.exit ?? null,
            menu: menu.analysis, menuMs: menu.ms ?? null, reason: menu.reason ?? null,
          };
          await shot(page, testInfo, "01-walk-exit-menu.png", "步行在跨海港口大桥打开撤离区菜单");
          const after = await readRidingState(page, { exitId: EXIT_ID });
          const escAfter = await readEscapeState(page, { exitId: EXIT_ID });
          obs.walk.notTriggered = { locId: after.locId, inCar: after.inCar, action: escAfter.action, loadingVisible: escAfter.loadingVisible };
          addStep(testInfo, "S1 步行撤离区菜单", menu.ok ? "passed" : "failed",
            `站位成功=${prep.ok ? "是" : "否"}；菜单打开=${menu.analysis?.open ? "是" : "否"}；标题=${menu.analysis?.title ?? "无"}；选项=${(menu.analysis?.options ?? []).map((o) => `${o.id}:${o.text}${o.blocked ? "(禁)" : ""}`).join("、") || "无"}；打开全局地图可用=${menu.analysis?.useReady ? "是" : "否"}；前往迈阿密可用=${menu.analysis?.roamReady ? "是" : "否"}；原因=${menu.reason ?? "无"}`);
          if (!menu.ok) {
            rowFailed(testInfo, ROW_WALK, "input", `步行出口菜单未出现两项可用（${menu.reason ?? "menu-not-ready"}；menu=${menu.analysis?.menuId ?? "无"} title=${menu.analysis?.title ?? "无"} options=${JSON.stringify(menu.analysis?.options ?? [])}）`);
          } else {
            summary.rows[ROW_WALK] = {
              status: "executed",
              stand: prep.stand, exitId: EXIT_ID, title: menu.analysis.title,
              options: menu.analysis.options, useReady: menu.analysis.useReady, roamReady: menu.analysis.roamReady,
              notTriggered: obs.walk.notTriggered,
              note: summary.legacyCsvDiff.menu,
            };
            saveResult(testInfo);
          }
        }
      });

      await test.step("S2 RN-1127-0052 驾车在跨海港口大桥打开撤离区菜单", async () => {
        // [零 skip] 行守卫不再静默 return：前序前置不足直接按硬失败抛错，保留 failed 行/步骤与截图。
        if (unmetRows.includes(ROW_DRIVE)) {
          const failMsg = `前置未满足： 驾车行前置不足（${unmetRows.join("、")}），不允许跳过行继续`;
          addStep(testInfo, "S2 行守卫（零 skip）", "failed", failMsg);
          throw new Error(failMsg);
        }
        const prep = await prepareDriveAtMotelExit(page, { testInfo, reason: "ROW-341-0052" }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 140), tried: [] }));
        summary.gm.push({ action: "TP 站位+gmCall(spawnVehicle,rental) setup 0052 (setup)", ok: prep.spawn ? prep.spawn.ok !== false : false, stage: prep.stage ?? null, reason: prep.reason ?? null, stand: prep.scan?.pick ?? null, board: prep.board?.via ?? null, tried: prep.tried ?? [] });
        if (!prep.ok) {
          obs.drive = { ok: false, stage: prep.stage ?? null, reason: prep.reason ?? "prepare-failed", prep: { scan: prep.scan ?? null, board: prep.board ?? null, tried: prep.tried ?? [], car: prep.car ?? null, nearState: prep.nearState ?? null, spawn: prep.spawn ?? null } };
          rowFailed(testInfo, ROW_DRIVE, prep.stage === "scan" || prep.stage === "car-appear" || prep.stage === "spawn" ? "state" : "input", `驾车出口前置未就绪（${prep.reason ?? "unknown"}）`);
        } else {
          await shot(page, testInfo, "02-drive-car-near-exit.png", "驾车到达跨海港口大桥撤离点附近（车内）");
          let menu = await waitMotelExitMenu(page, { exitId: EXIT_ID, inCar: true, timeoutMs: 8_000 });
          if (!menu.ok) {
            // 重试一次面向出口（菜单可能需重算朝向/目标）
            const esc = await readEscapeState(page, { exitId: EXIT_ID });
            if (esc.exitInter) {
              await page.evaluate(() => {}).catch(() => undefined);
              await import("../flows/stand.mjs").then(({ faceTarget }) => faceTarget(page, { x: esc.exitInter.x, z: esc.exitInter.z }, { tolerance: 0.12, maxRounds: 2 })).catch(() => null);
              await page.waitForTimeout(350).catch(() => undefined);
              menu = await waitMotelExitMenu(page, { exitId: EXIT_ID, inCar: true, timeoutMs: 4_000 });
            }
          }
          obs.drive = {
            ok: Boolean(menu.ok),
            stage: "menu",
            stand: prep.standPick ?? null, exit: prep.exit ?? null,
            car: prep.car ?? null, board: prep.board ?? null, riding: prep.riding ?? null,
            menu: menu.analysis, menuMs: menu.ms ?? null, reason: menu.reason ?? null, tried: prep.tried ?? [],
          };
          await shot(page, testInfo, "03-drive-exit-menu.png", "驾车在跨海港口大桥打开撤离区菜单");
          const after = await readRidingState(page, { exitId: EXIT_ID });
          const escAfter = await readEscapeState(page, { exitId: EXIT_ID });
          obs.drive.notTriggered = { locId: after.locId, inCar: after.inCar, driverIsPlayer: after.driverIsPlayer, action: escAfter.action, loadingVisible: escAfter.loadingVisible };
          addStep(testInfo, "S2 驾车撤离区菜单", menu.ok ? "passed" : "failed",
            `车内=${after.inCar ? "是" : "否"}；驾驶者=${after.driverIsPlayer ? "是" : "否"}；上车方式=${prep.board?.via ?? "无"}；菜单打开=${menu.analysis?.open ? "是" : "否"}；标题=${menu.analysis?.title ?? "无"}；选项=${(menu.analysis?.options ?? []).map((o) => `${o.id}:${o.text}${o.targetId ? `→${o.targetId}` : ""}${o.blocked ? "(禁)" : ""}`).join("、") || "无"}；打开全局地图可用=${menu.analysis?.useReady ? "是" : "否"}；前往迈阿密可用=${menu.analysis?.roamReady ? "是" : "否"}；原因=${menu.reason ?? "无"}`);
          if (!menu.ok) {
            rowFailed(testInfo, ROW_DRIVE, "input", `驾车出口菜单未出现两项可用（${menu.reason ?? "menu-not-ready"}；menu=${menu.analysis?.menuId ?? "无"} title=${menu.analysis?.title ?? "无"} options=${JSON.stringify(menu.analysis?.options ?? [])}）`);
          } else {
            summary.rows[ROW_DRIVE] = {
              status: "executed",
              stand: prep.standPick ?? null, exitId: EXIT_ID,
              inCar: after.inCar, driverIsPlayer: after.driverIsPlayer, boardVia: prep.board?.via ?? null,
              car: prep.car ?? null,
              title: menu.analysis.title, options: menu.analysis.options,
              useReady: menu.analysis.useReady, roamReady: menu.analysis.roamReady,
              notTriggered: obs.drive.notTriggered,
            };
            saveResult(testInfo);
          }
        }
      });
    } finally {
      try {
        obs.cleanup = await exitVehicleCleanup(page, { testInfo, reason: "ROW-341-cleanup" }).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 140) }));
        await closePanels(page).catch(() => undefined);
        if (!page.isClosed()) await shot(page, testInfo, "04-restored.png", "收尾（下车并关闭残留面板）");
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // [零 skip] 末尾汇总只记 failed 步骤，不抛错/不跳过：由后续 unmetRows=[] 与 rows.*.status=executed 硬断言判失败。
    if (unmetRows.length) {
      addStep(testInfo, "Z 前置未满足汇总", "failed", `前置未满足： 存在未执行行（${unmetRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图数量=${shots.length}；异常数量=${badShots.length}`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    // ── 硬断言（只读产品权威状态/DOM 契约）──
    const wm = obs.walk?.menu ?? null;
    expect(obs.walk?.ok === true && wm?.open === true, "步行应打开 exit_w 世界菜单").toBe(true); // A1
    expect(String(wm?.title ?? ""), "步行菜单标题应为跨海港口大桥（产品 motel exit_w title）").toContain("跨海港口大桥"); // A2
    expect(wm?.useReady, "步行菜单应显示且可操作「打开全局地图」（id=use 非 blocked）").toBe(true); // A3
    expect((wm?.options ?? []).map((o) => o.text), "步行菜单选项应包含「打开全局地图」").toContain("打开全局地图"); // A4
    expect(wm?.roamReady, "步行菜单应显示且可操作「前往迈阿密海滨特区」（id=roam 非 blocked）").toBe(true); // A5
    expect((wm?.options ?? []).map((o) => o.text), "步行菜单选项应包含「前往迈阿密海滨特区」").toContain("前往迈阿密海滨特区"); // A6
    expect(obs.walk?.notTriggered?.locId, "验证步行菜单不应触发离开（仍停留 motel）").toBe("motel"); // A7
    expect(Boolean(obs.walk?.notTriggered?.action ?? null), "验证步行菜单不应进入离开读条（action 应为空）").toBe(false); // A8
    expect(summary.rows?.[ROW_WALK]?.status, "RN-1127-0051 行状态应为 executed").toBe("executed"); // A9

    const dm = obs.drive?.menu ?? null;
    expect(obs.drive?.notTriggered?.inCar === true && obs.drive?.notTriggered?.driverIsPlayer === true, "驾车场景应处于车内且玩家为驾驶者").toBe(true); // A10
    expect(obs.drive?.ok === true && dm?.open === true, "驾车应打开载具世界菜单（附加 exit_w 出口选项）").toBe(true); // A11
    expect(dm?.useReady, "驾车菜单应显示且可操作「打开全局地图」（目标 exit_w 非 blocked）").toBe(true); // A12
    expect((dm?.options ?? []).some((o) => /打开全局地图/.test(o.text) && o.targetId === EXIT_ID), "驾车菜单应有 targetId=exit_w 的「打开全局地图」选项").toBe(true); // A13
    expect(dm?.roamReady, "驾车菜单应显示且可操作「前往迈阿密海滨特区」（目标 exit_w 非 blocked）").toBe(true); // A14
    expect((dm?.options ?? []).some((o) => /前往迈阿密海滨特区/.test(o.text) && o.targetId === EXIT_ID), "驾车菜单应有 targetId=exit_w 的「前往迈阿密海滨特区」选项").toBe(true); // A15
    expect(obs.drive?.notTriggered?.locId, "验证驾车菜单不应触发离开（仍停留 motel）").toBe("motel"); // A16
    expect(summary.rows?.[ROW_DRIVE]?.status, "RN-1127-0052 行状态应为 executed").toBe("executed"); // A17
    expect(unmetRows, "两行业务均应执行（多行 spec 不允许跳过行冒充通过）").toEqual([]); // A18
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A19
  });
});
