/**
 * ROW-346 RN-1127-0315｜切图后不留下乘客或复制车
 * 一句话目的：真实执行迈阿密城内驾车到撤离区→读条→加载→到达火烈鸟礁，核对切图前后车内乘员与车辆实体数量/uid 是否留下乘客或复制车。
 *
 * 单账号乘客口径（源码只读 D:/codes/redname @ e33eb722bb）：
 *   - 乘员入座：core/world/vehicle.ts:748-790 canShareVehicle/pickSeat（同 team 或共乘警车同僚才可入乘客位）；
 *   - GM AI：core/systems/tools.ts:999-1073 GM_BOT_ROLES 仅 criminal/driver/camper/police/civilian/hostile，无“把 bot 放入玩家车乘客位”接口；
 *   - 联机乘客交接：net/host.ts:1408-1419,1560-1600 按真实玩家席位 token 记 pendingExitRides/mapRides；
 *   - 车辆随行交接：core/systems/garage.ts:1444-1521 partLocation 仅乘坐在 g.p.vehicles 有 uid 的自有载具才随行（carry→vehicleUid +
 *     removeVehicle 清旧实体），否则 walkIntoMotel=true；:1318-1442 joinLocation 按 vehicleUid 在 exit_w 生成 1 辆并 enterVehicle(driver)；
 *   - 当前用例池单账号无第二真人玩家、GM 无入座/自有车构建接口 → “车辆带乘客”前提不可构造（与仓库 ROW-253/254 口径一致，不伪造乘员）。
 *   本 spec 仍真实执行 driver-only 驾车撤离→切图→到达 motel 并记录乘员/车辆计数，按 G6 规则行记 data-precondition(state) skip（skip≠passed）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(roam,{force:true,ensureOnFoot:true})（失败 → scene skip）；closeIntro；ensureInput（失败 → input skip）；closePanels
 *      动作：readPassengerCapability + readSceneOccupantsVehicles（基线乘员/车辆/uid/名下记录）；截 00-env.png
 *      断言：场景 roam 就绪、输入可用、单账号乘客构造能力记录（constructible=false 及源码原因）
 *      结果：summary.observed.capability / before
 *   S1 驾车到城市撤离区并出发（不可逆跨图）
 *      前置：pickCityExit（exit_west→exit_east）→ prepareDriveToCityExit（动态站车点→TP→GM spawnVehicle(rental) setup→
 *            真实世界菜单 enter+E 上车/ctl.vehicle 兜底→faceTarget(exit)→等驾车世界菜单 exit 项）→ 真实滚轮 selectCityExitUse
 *      动作：截 01-drive-city-exit-menu.png、02-car-near-exit.png → holdCityExitAndObserve 真实按住 E 读条（中段截 03-cast.png，
 *            观测 action/loadingVisible/framenavigated）→ 到达 motel（locId=motel、loading 隐藏、pending 清）→ 截 04-arrived-motel.png
 *      断言：读条启动（castStarted）；转场观测（transitionObserved）；到达 locId=motel、loadingVisible=false
 *      结果：读条/到达明细写 summary.observed.transition；前置失败按 input/state skip
 *   S2 核对乘员与车辆数量
 *      动作：readSceneOccupantsVehicles(motel)：locId、玩家 inCar/seat/vehicle、loc.vehicles 明细（defId/owner/uid/driver/passengers/destroyed）、
 *            乘客总人数、玩家名下 uid 车辆实体数、重复 uid 检测、g.p.vehicles/vehicleUid/walkIntoMotel；截 05-arrived-counts.png
 *      断言（若未来具备乘客构造能力）：到达后无乘客残留（passengersTotal=0 且各车 passengers 全空）；同 uid 车辆实体≤1（未复制）；
 *            GM 运行时无 uid 车不随行（ownedLiveCount=0 或自有 uid 车 1 辆不复制）
 *      结果：本单账号运行按 state skip：单账号无法构造乘客（vehicle 乘员前提不满足），保留真实观测不冒充通过
 *   Z 收尾（finally 必跑）
 *      动作：exitVehicleAndClose（若在车长按 E 下车）+ closePanels；截 06-restored.png；attach steps + result.json 增量
 *      断言：截图齐全 >1KB（badShots=[]）；skippedRows 含 RN-1127-0315（state，不冒充 executed）
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(roam) 失败/场景未就绪
 *   - input：ensureInput 失败；findExitStand/findCarSpawnStandNearExit 无合法点或 TP 失败；GM 车未出现/上车失败；驾车菜单无 exit 项/滚轮选不中；按住 E 未启动读条
 *   - state：**主因** 单账号无法构造车辆乘客（无第二真人玩家；GM bot 无入座接口；canShareVehicle 同队限制）且 GM 运行时车无 uid 不随行
 *            → 车辆带乘客 + 车辆数量 1 的 CSV 前置在单账号不可构造，行记 data-precondition(state) skip；真实 driver-only 观测写入 result.json
 *   - inventory：无消耗（GM rental 为运行时实体，离场清理）
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、01-drive-city-exit-menu.png、02-car-near-exit.png、03-cast.png、04-arrived-motel.png、05-arrived-counts.png、06-restored.png
 *
 * 断言顺序：S0 前置 skip → S1 驾车/读条/到达（失败按 input/state skip）→ S2 乘员/车辆计数观测 →
 *           finally 收尾/截图 → skippedRows 非空则 data-precondition skip（本 WI 主因 state：单账号乘客不可构造）→
 *           证据完整性/到达观测硬断言（仅当未被 skip 时执行）。
 * 预期耗时：约 3–5 分钟（roam init 60–120s；驾车撤离/到达 60–120s；计数/截图 20s；test.setTimeout 900s）。
 * 资源预算：GM 仅 setup 一辆 rental（gmCall spawnVehicle）+ TP 站位；单账号无「车辆带乘客」构造能力按 state skip 不伪造乘员；无 GM 物品/资金；真实驾车撤离跨图（一次性，失败即停不重放）；收尾 exitVehicleAndClose/关面板；不改 lane/账号/共享房。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { closePanels } from "../flows/identity.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  readPassengerCapability, readSceneOccupantsVehicles, observeDriveExitHandoff, exitVehicleAndClose,
} from "../flows/g6-dev-g6-06.mjs";

const CASE_ID = "ROW-346";
const CASE_ROW = "RN-1127-0315";
const SHOT_NAMES = ["00-env.png", "01-drive-city-exit-menu.png", "02-car-near-exit.png", "03-cast.png", "04-arrived-motel.png", "05-arrived-counts.png", "06-restored.png"];
const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-G6-06", rows: {}, observed: {}, gm: [],
  legacyCsvDiff: {
    passenger: "CSV 前置「车辆带乘客并触发场景切换」在单账号测试池不可构造：无第二真人玩家，GM bot 角色无入座接口，canShareVehicle 要求同 team 或共乘警车同僚（vehicle.ts:748-751、tools.ts:999-1073）。按 G6 口径记录真实 driver-only 切图观测并以 data-precondition(state) skip 如实上报，不伪造乘客/车辆。",
    vehicleCount: "到达后车辆数量 1 依赖自有 uid 车随行（garage.ts:1444-1521 只对 ownsVehicle 且 uid 在 g.p.vehicles 的载具 carry）；GM 运行时车无 uid 不随行（walkIntoMotel=true）。单账号本流程不构造自有带乘客车辆，故不硬判 1；实际计数写入 observed.after。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: CASE_ROW,
      name: "RN-1127-0315｜切图后不留下乘客或复制车",
      module: "载具与驾驶体验", wi: "DEV-G6-06",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
      summary,
    }, null, 2));
  } catch { /* ignore */ }
};
const attachSteps = async (testInfo) => {
  await testInfo.attach("steps", {
    body: Buffer.from(JSON.stringify({ steps, summary, skippedRows, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2)),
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
    await page.waitForTimeout(280);
  }
  const existing = shots.findIndex((s) => s.name === name);
  const rec = { name, label, path: file, size };
  if (existing >= 0) shots[existing] = rec; else shots.push(rec);
  if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  log("shot", name, `${size}B`, file);
  saveResult(testInfo);
  return rec;
};
const skipRow = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "skipped", kind, reason };
  if (!skippedRows.includes(id)) skippedRows.push(id);
  addStep(testInfo, `${id} 跳过`, "skipped", `data-precondition(${kind}): ${reason}`);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-346｜切图后不留下乘客或复制车", () => {
  test("RN-1127-0315｜切图后不留下乘客或复制车", async ({ game }, testInfo) => {
    test.setTimeout(900_000);
    const { page } = game;
    saveResult(testInfo);
    const obs = {
      init: null, capability: null, before: null, transition: null, after: null, cleanup: null,
    };
    summary.observed = obs;
    try {
      await test.step("S0 迈阿密场景与输入前置", async () => {
        const init = await initTestEnv(page, "roam", { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
        obs.init = { ok: init.ok, how: init.scene?.how ?? null, sceneMs: init.scene?.ms ?? null, reason: init.reason ?? null };
        if (!init.ok) {
          skipRow(testInfo, CASE_ROW, "scene", `initTestEnv(roam) 失败（${init.reason ?? "unknown"}）`);
          return;
        }
        await closeIntro(page).catch(() => undefined);
        const ub = await ensureInput(page, { timeoutMs: 4_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        if (!ub.ok) {
          skipRow(testInfo, CASE_ROW, "input", `ensureInput 失败（${ub.reason ?? "unknown"}）`);
          return;
        }
        await closePanels(page).catch(() => undefined);
        const cap = await readPassengerCapability(page).catch((e) => ({ ok: false, constructible: false, reasons: [String(e?.message ?? e).slice(0, 120)] }));
        const before = await readSceneOccupantsVehicles(page).catch(() => ({ ok: false }));
        obs.capability = cap;
        obs.before = before;
        await shot(page, testInfo, "00-env.png", "迈阿密城内场景与乘员/车辆基线");
        addStep(testInfo, "S0 场景与乘员能力前置", "passed",
          `场景=${before?.locId ?? "无"} 身份=${before?.identity ?? "无"} 当前乘员总数=${before?.passengersTotal ?? "无"} 车辆数=${before?.vehicleCount ?? "无"} 名下车辆实体=${before?.ownedLiveCount ?? "无"} 乘客可构造=${cap?.constructible ? "是" : "否"} 原因=${(cap?.reasons ?? [])[0] ?? "无"}`);
      });

      await test.step("S1 驾车到城市撤离区并出发（真实读条/切图）", async () => {
        if (skippedRows.length) return;
        if (!obs.before?.ok || obs.before?.locId !== "roam") {
          skipRow(testInfo, CASE_ROW, "scene", `当前不在迈阿密海滨特区（locId=${obs.before?.locId ?? "无"}）`);
          return;
        }
        let menuShotDone = false;
        let castShotDone = false;
        let carShotDone = false;
        const hooks = {
          onPrepared: async ({ prep, before }) => {
            if (!carShotDone && !page.isClosed()) {
              carShotDone = true;
              await shot(page, testInfo, "02-car-near-exit.png", "撤离区附近自有租车且玩家已在车内驾驶位");
              summary.gm.push({ action: "GM spawnVehicle(rental) setup 撤离区车位", ok: true, spawn: prep?.spawn ?? null, board: prep?.board ?? null });
              obs.beforeDrive = await readSceneOccupantsVehicles(page).catch(() => null);
            }
          },
          onMenuReady: async ({ menu }) => {
            if (!menuShotDone && !page.isClosed()) {
              menuShotDone = true;
              await shot(page, testInfo, "01-drive-city-exit-menu.png", "驾车到城市撤离区出现撤离菜单");
            }
          },
          onCastMid: async () => {
            if (!castShotDone && !page.isClosed()) {
              castShotDone = true;
              await shot(page, testInfo, "03-cast.png", "撤离读条进行中（按住交互键）");
            }
          },
          onArrived: async ({ evac, after }) => {
            if (after?.locId === "motel" && !page.isClosed()) {
              await shot(page, testInfo, "04-arrived-motel.png", "读条完成加载后到达火烈鸟礁");
            }
          },
        };
        const res = await observeDriveExitHandoff(page, { testInfo, reason: CASE_ID, hooks, onCastMid: hooks.onCastMid })
          .catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 140), before: obs.before, after: null }));
        obs.transition = res;
        obs.after = res.after ?? (await readSceneOccupantsVehicles(page).catch(() => null));
        if (res.after?.locId === "motel" && !page.isClosed()) {
          await shot(page, testInfo, "05-arrived-counts.png", "到达火烈鸟礁后核对乘员与车辆数量");
        }
        if (!res.ok) {
          const kind = res.stage === "menu" || res.stage === "select" || /prep/.test(String(res.stage)) ? "input" : "state";
          addStep(testInfo, "S1 驾车撤离到火烈鸟礁", "failed",
            `阶段=${res.stage ?? "无"} 原因=${res.reason ?? "未知"} 出发前场景=${res.before?.locId ?? "无"} 到达场景=${res.after?.locId ?? "无"}`);
          skipRow(testInfo, CASE_ROW, kind, `真实驾车撤离/切图未完成（${res.stage ?? "?"}:${res.reason ?? "unknown"}）`);
          return;
        }
        addStep(testInfo, "S1 驾车撤离到火烈鸟礁", "passed",
          `菜单可用=${res.menu?.ok ? "是" : "否"} 读条启动=${res.evac?.castStarted ? "是" : "否"} 转场观测=${res.evac?.transitionObserved ? "是" : "否"} 到达场景=${res.after?.locId ?? "无"} 加载页隐藏=${res.evac?.after?.loadingVisible === false ? "是" : "否"} 到达时在车内=${res.after?.player?.inCar ? "是" : "否"} 乘员总数=${res.after?.passengersTotal ?? "无"} 车辆数=${res.after?.vehicleCount ?? "无"} 名下车辆实体=${res.after?.ownedLiveCount ?? "无"}`);
      });

      await test.step("S2 核对乘员与车辆数量（单账号乘客前提判定）", async () => {
        if (skippedRows.length) return;
        const after = obs.after ?? (await readSceneOccupantsVehicles(page).catch(() => null));
        obs.after = after;
        const cap = obs.capability ?? {};
        const reasons = [];
        reasons.push("单账号无法构造车辆乘客（无第二真人玩家；GM bot 无入座接口；canShareVehicle 同队限制）");
        reasons.push(`到达后乘员总数=${after?.passengersTotal ?? "无"}，车辆数=${after?.vehicleCount ?? "无"}，玩家名下 uid 车辆实体=${after?.ownedLiveCount ?? "无"}（GM 运行时车无 uid 不随行，walkIntoMotel=${after?.walkIntoMotel === true ? "是" : "否"}）`);
        skipRow(testInfo, CASE_ROW, "state", `${reasons.join("；")}`);
        summary.rows[CASE_ROW] = {
          status: "skipped", kind: "state", reason: reasons.join("；"),
          observed: {
            driverOnly: true,
            beforePassengers: obs.before?.passengersTotal ?? null,
            afterPassengers: after?.passengersTotal ?? null,
            beforeVehicleCount: obs.before?.vehicleCount ?? null,
            afterVehicleCount: after?.vehicleCount ?? null,
            afterOwnedLiveCount: after?.ownedLiveCount ?? null,
            afterVehicleUids: (after?.vehicles ?? []).map((v) => ({ defId: v.defId, owner: v.owner, uid: v.uid })),
            duplicateUids: after?.duplicateUids ?? [],
            passengerConstructible: cap.constructible === true,
            arrivedLoc: after?.locId ?? null,
          },
          note: summary.legacyCsvDiff.passenger,
        };
        addStep(testInfo, "S2 乘员与车辆数量核对", "skipped",
          `到达场景=${after?.locId ?? "无"} 乘员总数=${after?.passengersTotal ?? "无"} 车辆数=${after?.vehicleCount ?? "无"} 名下车辆实体=${after?.ownedLiveCount ?? "无"} 重复车辆编号=${(after?.duplicateUids ?? []).length} 乘客可构造=${cap.constructible ? "是" : "否"}（单账号不可构造，按前置跳过）`);
        saveResult(testInfo);
      });
    } catch (err) {
      log("执行异常", String(err?.message ?? err).slice(0, 200));
      obs.error = String(err?.message ?? err).slice(0, 200);
    } finally {
      try {
        const cleanup = await exitVehicleAndClose(page, { testInfo, reason: "ROW-346-cleanup" }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
        obs.cleanup = cleanup;
        await closePanels(page).catch(() => undefined);
        if (!page.isClosed()) await shot(page, testInfo, "06-restored.png", "收尾：下车与面板清理").catch((e) => log("收尾截图失败", String(e?.message ?? e).slice(0, 120)));
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (skippedRows.length) {
      throw new Error( `data-precondition: ${skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图=${shots.length} 张，异常=${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    // ── 硬断言（仅当具备真实带乘客前置未被 skip 时执行；本单账号运行由上方 state skip 提前终止）──
    expect(obs.capability?.constructible === true, "应能构造真实车辆乘客（单账号当前不可构造，行按 state skip，不伪造）").toBe(true); // A1
    expect(obs.before?.player?.driverIsPlayer === true && Number(obs.before?.passengersTotal ?? 0) >= 1, "出发前应处于驾驶位且车内有真实乘客").toBe(true); // A2
    expect(obs.transition?.evac?.castStarted === true, "驾车撤离应启动读条动作").toBe(true); // A3
    expect(obs.transition?.evac?.transitionObserved === true, "应观测到读条完成/加载/导航中的转场证据").toBe(true); // A4
    expect(obs.after?.locId ?? null, "加载完成后应进入新场景火烈鸟礁（locId=motel）").toBe("motel"); // A5
    expect(obs.after?.passengersTotal ?? -1, "到达新场景后不应留下乘客（乘员总数 0）").toBe(0); // A6
    expect((obs.after?.duplicateUids ?? []).length, "到达新场景后车辆 uid 不应重复（未复制车）").toBe(0); // A7
    expect(Number(obs.after?.ownedLiveCount ?? 0) <= 1, "到达后自有 uid 车辆实体数应 ≤1（未复制）").toBe(true); // A8
    expect(summary.rows?.[CASE_ROW]?.status ?? null, "RN-1127-0315 本单账号应记 skipped(state) 而非 executed").toBe("skipped"); // A9
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A10
  });
});
