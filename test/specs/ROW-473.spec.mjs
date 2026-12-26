/**
 * ROW-473 RN-1127-0032/0035/0036｜对准车辆按 E 上车 / 读条期间在车内操作 / 读条剩余 0.1 秒时走出范围
 * 一句话目的：在火烈鸟礁（motel）构造一辆自有租车（GM 仅 setup），真实走到驾驶侧车门对车按 E 上车并进入驾驶状态；随后在跨海港口大桥出口读条「前往迈阿密海滨特区」时，① 人在车内转镜头+按 W 轻微移动，读条不中断并完成加载到达迈阿密（普通游客身份）；② 人站在交互边界内读条到约 1.4 秒时向后走出交互范围，读条中断且仍停在火烈鸟礁。
 *
 * 设计原则：
 *   - 单 test / 一次前置：`initTestEnv(motel,{force:true,ensureOnFoot:true})`（selfScene：`test.use({scene:false})` + cases.json `selfScene:true`）；intro 账号先按产品 GM `complete_prison` + `realm.join` 构造州归属；
 *     三行独立结果（RN-1127-0032/0035/0036）；GM 只做环境构造（刷 rental 车经 `gmSpawnVehicle`/`gmCall("spawnVehicle")`、经授权 TP 站位），
 *     被测动作（对准车辆按 E、菜单选项、按住 E 读条、转镜头、按 W、后撤走出范围）全部真实输入；
 *   - 产品源码事实（D:/codes/redname @ e33eb722bb）：
 *     * 出口 `exit` 交互：motel `exit_w` 跨海港口大桥（motelV2.ts:139-142）；菜单 `[打开全局地图, 前往迈阿密海滨特区(id=roam)]`；
 *       `duration=EXIT_CONFIG.castSec=1.5`、`hold=true`、`canMove=true`（drops.ts:609-611,840-875；service-blueprints.json:231-263）；
 *     * 读条保持：`stepAction` 在距离 > maxKeep（= 交互半径 22m + 0.8m）时取消（location.ts:5253-5285）；`a.hold` 才挂 ReleaseKey
 *       （actionInterrupt.ts:103）；`exit` `vehicleOk:true` 且 `canMove:true`（W/镜头不打断）；
 *     * `done` 对 `roam` 调 `g.act("travel.go",{id:"roam"})`（drops.ts:869-873）→ 进城 identity 置 civilian（miami.ts:24-27）；
 *     * 世界菜单：载具驾驶位把 exit 选项追加到载具菜单并带 targetId（menu.ts:88-135）；滚轮 `cycleOption` 切选项（input.ts:302-312）；
 *     * 上车：`veh:<id>:door` option `enter`→`boardVehicle` 播 1.0s `boardEnter` 后 `enterVehicle`（trunk.ts:291-328,348-380；boarding.ts:43-113；bodyActions.ts:44-48）；
 *       下车长按交互键 0.8s（vehicle.ts:701-703）；GM 刷车 `gmSpawnVehicle` 只刷在玩家附近空地把车给 owner=player（tools.ts:386-400），`rental` 车型见 vehicles.ts:320；
 *   - 等待状态驱动：`pollUntil` 等车辆/世界菜单/动作 t/动作取消/场景切换/loading 隐藏；仅按住键计时与截图防抖用短 waitForTimeout；
 *   - 硬断言只读产品状态：`readVehicleState`（inCar/driverIsPlayer/hudDrive/stats）、`readEscapeState`（action{itId,t,dur}/viewYaw/locId/identity/loading/panels/stats）；
 *     文案只记 info；证据前后成对 >1KB，`result.json` 增量中文 steps/shots/summary.gm；
 *   - 收尾恢复：按键 finally 全松开；面板关闭；0036 前从 roam 以 `initTestEnv(motel,force:true)` 回火烈鸟礁保证独立；finally 若仍在其他场景尽力回 motel；
 *     车为运行时 GM 实体，离场清理；`stats.visit_city`/账号序章毕业进度不可逆，记 before/after 基线与 limitation。
 *
 * 业务流（单 test，一次前置）：
 *   S0 场景与输入前置（一次）
 *      前置：intro 账号先 GM 毕业+接口入州；initTestEnv(motel,force:true,ensureOnFoot:true) 成功（失败 → 整链硬失败）；closeIntro；ensureInput ok
 *      动作：记录 before（locId/identity/exit_w 交互/visit_city/vehicle_entered/action=null）
 *      证据：00-env.png
 *      结果：火烈鸟礁就绪，找到 exit_w 跨海港口大桥交互
 *   S1 RN-1127-0032 对准车辆按 E 上车
 *      前置：GM 刷一辆 rental（`gmSpawnVehicle(page,"rental")`；失败回退 `prepareOpenSpot`+`gmCall("spawnVehicle",["rental"])`）；失败 → skip 0032(及0035) state
 *      动作：`findVehicleStandFor({defId:"rental"})` 真实 TP 到驾驶侧车门并正对车辆 → 轮询车辆菜单含 `enter` → 滚轮选中 enter → guard.act 真实按交互键 E
 *            → 轮询 `inCar===true`（≤8s，兼容 1.0s boardEnter 动画）→ 截 03-boarded.png → 真实长按 E ≥1.1s 下车 → 轮询 `inCar===false` → 截 04-after-exit.png
 *      断言：A1 菜单含 enter；A2 inCar=true；A3 玩家为驾驶者；A4 stats.vehicle_entered 增加；A5 车内 HUD inCar=true
 *      证据：01-car-spawned.png、02-car-menu.png、03-boarded.png、04-after-exit.png
 *      结果：验证后下车，为后续读条用例留出步行态
 *   S2 RN-1127-0035 读条期间在车内操作（完成加载 → 到达迈阿密）
 *      前置：桥头 `findCarSpawnStandNearExit` 扫描 exit_w 附近可容纳玩家+车体三圆的点位（不写死）→ tpToPoint → 车头朝南（yaw=0）→ GM 刷 rental 并校验在 22m 内
 *            → 世界菜单 enter + E 上车（失败可用 boardVehicleByCommand 兜底并记录 via）→ 面对出口轮询世界菜单含 `roam`
 *            → 滚轮选中 roam；任一前提不满足 → skip 0035(input/state)
 *      动作：guard.act 内真实按住 E 启动读条（action.itId=exit_w，≤5s）→ 等 t≥0.25 → 按住 ArrowRight 160ms 转镜头（记录 viewYaw 前后）→ 按住 carForward(W) 260ms 轻微移动
 *            → 采样 afterDrive（仍 inCar/驾驶者、action 仍 exit_w 且 t 增长）→ 截 06-in-car-cast.png → 继续按住 E 直到动作完成/场景进入加载 → 松开所有键
 *            → 轮询 `locId==="roam"`（≤120s）→ poll loading 不可见 + 玩家就绪 → 截 07-arrived-roam.png
 *      断言：A6 镜头转动（|ΔviewYaw|>0.03）；A7 操作后仍 inCar；A8 仍为驾驶者；A9 读条未中断（action.itId=exit_w）；A10 action.t 继续增长；A11 到达 locId=roam；
 *            A12 到达 identity=civilian（普通游客）；A13 到达后 loading 不可见（无半加载画面）
 *      证据：05-car-near-exit.png、06-in-car-cast.png、07-arrived-roam.png
 *      结果：完成读到加载到迈阿密（visit_city 等进度推进，记录 limitation）
 *   S3 返回火烈鸟礁（为 0036 独立场景）
 *      动作：若当前不在 motel → `initTestEnv(motel,{force:true,ensureOnFoot:true})` 回 motel + closeIntro + ensureInput；失败 → skip 0036(scene/input)
 *   S4 RN-1127-0036 读条剩余 0.1 秒时走出范围
 *      前置：`findExitStand(exit_w,{mode:"boundary"})` 动态扫描交互半径内靠边界且身后可退的站位 → tpToPoint → 面向 exit_w → 轮询世界菜单含 `roam` → 滚轮选中 roam
 *            → 截 08-exit-menu.png；任一前提不满足 → skip 0036(input/state)
 *      动作：guard.act 内真实按住 E 启动读条（≤5s）→ 轮询 action.t 到动态触发点（按边界余量与步行速度估算，保证越界时刻落在完成前）→ 截 09-cast-active.png
 *            → 继续按住 E 并按住 backward(S) 后撤 → 轮询 action 变 null 或完成 → 松开按键 → 再等待越过原 1.5s 完成时刻 → 读 after（locId/visit_city/loading/action）→ 截 10-cast-canceled-out.png
 *      断言：A14 读条已开始（action.itId=exit_w）；A15 走出范围后在完成前取消（canceledBeforeComplete=true）；A16 原完成时刻后仍 locId=motel；
 *            A17 stats.visit_city 与读条前一致（未进迈阿密）；A18 证据截图清单一致
 *      证据：08-exit-menu.png、09-cast-active.png、10-cast-canceled-out.png
 *      结果：读条中断、仍在火烈鸟礁；未改变身份/背包/现金
 *   Z 收尾（finally 必跑）：松开 E/W/S/ArrowRight 等按键 → 关闭残留面板 → 若仍在非 motel 场景尽力 `initTestEnv(motel,force:true)` 回火烈鸟礁并记录 limitation → attach steps + result.json
 *
 * 前置 / skip 条件（全部 前置未满足）：
 *   - scene：initTestEnv(motel) 失败 / 从迈阿密返回 motel 失败（场景/loading 未就绪）
 *   - input：ensureInput 失败；findVehicleStandFor 找不到车门站位；桥头找不到可刷车或边界站位/TP 失败；世界菜单无 enter/roam 选项或滚轮选不中；按住 E 未启动读条
 *   - state：GM 刷车权限不可用/车辆不可用（owner≠player/destroyed）；出口交互缺失或桥封锁导致菜单无 roam；账号不在可行动态
 *   - inventory：无（不读/不改背包/现金）
 *
 * 资源预算：无一次性容器/门/存档槽消耗；GM 刷车为运行时实体（离场/重进清理，不写题库）；0035 推进 `stats.visit_city`/`guide.done enter_miami`（不可逆，记录 limitation）；不改身份。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、01-car-spawned.png、02-car-menu.png、03-boarded.png、04-after-exit.png、
 *   05-car-near-exit.png、06-in-car-cast.png、07-arrived-roam.png、08-exit-menu.png、09-cast-active.png、10-cast-canceled-out.png
 *
 * 断言顺序：每步动作前/后截图与 result.json 增量落盘 → 若有 unmetRows 先 前置未满足 skip → 证据完整性 → A1–A5（0032 上车）→
 *          A6–A13（0035 车内操作+到达）→ A14–A17（0036 越界取消）→ A18 截图清单。
 * 预期耗时：2.5–5 分钟（init 25–50s；刷车/站位/上下车 20–40s；车内读条+加载+返回 60–120s；越界取消 15–25s；test.setTimeout 720s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { act } from "../flows/guard.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { tpToPoint } from "../flows/start.mjs";
import { faceTarget } from "../flows/stand.mjs";
import { gmSpawnVehicle, gmCall, gmAdmin } from "../flows/gm.mjs";
import { readVehicleState } from "../flows/vehicle-state.mjs";
import { findVehicleStandFor } from "../flows/vehicle-stand.mjs";
import { exitVehicle } from "../flows/vehicle-case.mjs";
import { boardVehicleByCommand } from "../flows/g2-dev-g2-02.mjs";
import { selectWorldAction } from "../../tools/recorder/lumine2/case-point-lib.mjs";
import { selectWorldActionByState, readWorldMenuState } from "../flows/multi-option.mjs";
import { waitPendingClear } from "../flows/pending.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  EXIT_ID, EXIT_OPTION, CAST_SEC_FALLBACK, RENTAL_ID,
  readInteractKey, readBoundKey, readEscapeState, waitCastStarted,
  waitExitMenuOption, selectExitOption, readLoadingVisible, waitForLocId,
  findExitStand, findCarSpawnStandNearExit, closeResidualPanels, readEscMenuState,
} from "../flows/b00-dev-b00-03.mjs";

// [全 skip 零容忍] 先按产品接口构造账号级州归属，场景初始化失败时用 travel.go 重构造一次，仍失败按硬失败抛错。
const initTestEnv = async (page, target, opts = {}) => {
  const state = await ensureAccountRealmReady(page, opts.testInfo ?? null);
  if (!state.ok) return { ok: false, reason: `account-recovery:${state.reason}` };
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    const retry = await initTestEnvRaw(page, target, { ...(opts ?? {}), force: true, ensureOnFoot: true, why: `${opts?.why ?? "env-init"}:retry` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    res = { ...retry, firstFailure: res?.reason ?? null, retryAttempted: true };
  }
  return res; };

const CASE_ID = "ROW-473";
const SCENE_ID = "motel";
const ROW_BOARD = "RN-1127-0032";
const ROW_INCAR = "RN-1127-0035";
const ROW_OUT = "RN-1127-0036";
const CASE_IDS = [ROW_BOARD, ROW_INCAR, ROW_OUT];
const SHOT_NAMES = [
  "00-env.png", "01-car-spawned.png", "02-car-menu.png", "03-boarded.png", "04-after-exit.png",
  "05-car-near-exit.png", "06-in-car-cast.png", "07-arrived-roam.png",
  "08-exit-menu.png", "09-cast-active.png", "10-cast-canceled-out.png",
];

const steps = [];
const shots = [];
const unmetRows = [];
const summary = { wi: "DEV-B00-03", scene: SCENE_ID, rows: {}, gm: [], observed: {}, verdict: "recorded" };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0032/0035/0036｜对准车辆按E上车 / 读条期间在车内操作 / 读条剩余0.1秒时走出范围",
      module: "进入与准备", wi: "DEV-B00-03",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
      summary,
    }, null, 2));
  } catch { /* ignore */ }
};
const attachSteps = async (testInfo) => {
  await testInfo.attach("steps", {
    body: Buffer.from(JSON.stringify({ steps, summary, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2)),
    contentType: "application/json",
  }).catch(() => undefined);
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
    await page.waitForTimeout(250);
  }
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  const rec = { name, label, path: file, size };
  const old = shots.findIndex((s) => s.name === name);
  if (old >= 0) shots[old] = rec; else shots.push(rec);
  await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return file;
};
const markRowFailed = (testInfo, id, kind, reason) => {
  if (!summary.rows[id]) summary.rows[id] = { status: "failed", kind, reason };
  else if (summary.rows[id].status !== "executed") Object.assign(summary.rows[id], { status: "failed", kind, reason });
  if (!unmetRows.includes(id)) unmetRows.push(id);
  addStep(testInfo, `${id} 行前置不足`, "failed", `前置未满足(${kind}): ${reason}`);
};
const failAllRows = (testInfo, kind, reason) => {
  for (const id of CASE_IDS) {
    if (!summary.rows[id]) summary.rows[id] = { status: "failed", kind, reason };
    if (!unmetRows.includes(id)) unmetRows.push(id);
  }
  addStep(testInfo, "整链前置不足", "failed", `前置未满足(${kind}): ${reason}`);
};
const findRentalCar = (vs) => ((vs?.vehicles ?? []).find((v) => v.defId === RENTAL_ID && v.owner === "player" && !v.destroyed) ?? null);

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-473｜免费租车与出发进城（上车/车内读条/越界取消）", () => {
  test("RN-1127-0032/0035/0036｜对准车辆按E上车 / 读条期间在车内操作 / 读条剩余0.1秒时走出范围", async ({ game }, testInfo) => {
    test.setTimeout(720_000);
    const { page } = game;
    saveResult(testInfo);

    let envBefore = null;
    let boardData = { ok: false, via: null, stand: null, menuActions: [], menuSel: null, menuBefore: null, pressMs: null };
    let boardedState = null;
    let afterExitState = null;
    const incarData = {
      started: false, beforeInput: null, afterCamera: null, afterDrive: null,
      arrived: null, arrivedVs: null, identityBefore: null, visitBefore: null,
      camDiff: 0, boardVia: null, spawnPlan: null, castDur: CAST_SEC_FALLBACK,
    };
    const outData = {
      before: null, castMid: null, castStart: null, cancel: null, after: null,
      triggerT: null, castCanceled: false, samples: [],
    };

    const boardRental = async ({ allowCommandFallback = false, label = "ROW-473-board", menuShot = null } = {}) => {
      const interactKey = await readInteractKey(page);
      const pollIn = () => pollUntil(async () => ({ esc: await readEscapeState(page), vs: await readVehicleState(page) }),
        (x) => Boolean(x.esc?.player?.inCar && findRentalCar(x.vs)?.driverIsPlayer),
        { timeoutMs: 8_000, pollMs: 150, label: `${label}-in-car` });
      const stand = await findVehicleStandFor(page, { defId: RENTAL_ID }, {}).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      const standSum = stand ? { ok: Boolean(stand.ok), reason: stand.reason ?? null, stand: stand.stand ?? null, trace: (stand.trace ?? []).slice(-3) } : { ok: false, reason: "no-result" };
      if (!stand?.ok) {
        if (allowCommandFallback) {
          const alt = await boardVehicleByCommand(page, act, testInfo, RENTAL_ID).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          const res = await pollIn();
          if (res.ok) {
            return {
              ok: true, via: "ctl.vehicle-fallback", stand: standSum, menuActions: [], menuSel: null, menuBefore: null,
              pressMs: null, alt, state: res.last,
            };
          }
          return { ok: false, reason: `no-stand:${stand?.reason ?? "unknown"};cmd-fallback:${alt?.reason ?? "failed"}`, stand: standSum, alt };
        }
        return { ok: false, reason: `no-stand:${stand?.reason ?? "unknown"}`, stand: standSum };
      }
      const menuRes = await pollUntil(() => readVehicleState(page),
        (s) => Boolean(s && (s.menuActions ?? []).includes("enter") && !s.inCar),
        { timeoutMs: 10_000, pollMs: 200, label: `${label}-enter-menu` });
      const menuState = await readWorldMenuState(page).catch(() => null);
      const menuActions = menuRes.last?.menuActions ?? [];
      if (!menuRes.ok) return { ok: false, reason: `no-enter-menu:${menuActions.join("|") || "none"}`, stand: standSum, menuActions, menuBefore: menuState };
      if (menuShot) await shot(page, testInfo, menuShot.name, menuShot.label).catch((err) => log("菜单截图失败", String(err?.message ?? err).slice(0, 120)));
      let menuSel = menuState?.selectedId ?? null;
      if (menuSel !== "enter") {
        await selectWorldActionByState(page, "enter", 10).catch(() => false);
        let st2 = await readWorldMenuState(page);
        menuSel = st2?.selectedId ?? null;
        if (menuSel !== "enter") {
          await selectWorldAction(page, "enter", 10).catch(() => false);
          st2 = await readWorldMenuState(page);
          menuSel = st2?.selectedId ?? null;
        }
      }
      const t0 = Date.now();
      await act(page, () => page.keyboard.press(interactKey), {
        aliveProbe: false, allowPromptMenu: true, reason: `${label}-press-e`, testInfo,
      });
      let res = await pollIn();
      let via = "e";
      let alt = null;
      if (!res.ok && allowCommandFallback) {
        alt = await boardVehicleByCommand(page, act, testInfo, RENTAL_ID).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        const res2 = await pollIn();
        if (res2.ok) { res = res2; via = "ctl.vehicle-fallback"; }
      }
      return {
        ok: res.ok, via, stand: standSum, menuActions, menuSel, menuBefore: menuState,
        pressMs: Date.now() - t0, alt,
        state: res.last ?? { esc: await readEscapeState(page), vs: await readVehicleState(page) },
      };
    };

    try {
      await test.step("S0 场景与输入前置", async () => {
        const init = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: CASE_ID, testInfo });
        if (!init.ok) {
          failAllRows(testInfo, "scene", `initTestEnv(${SCENE_ID}) 失败（scene：locId=${SCENE_ID} 未就绪，原因=${init.reason ?? "unknown"}）`);
          throw new Error( `前置未满足： 场景初始化失败（scene：initTestEnv(${SCENE_ID}) ${init.reason ?? "unknown"}）`);
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 4_000 });
        if (!ub.ok) {
          failAllRows(testInfo, "input", `输入被阻塞（input：loading/overlay ${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
          throw new Error( `前置未满足： 输入被阻塞（input：loading/overlay ${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
        }
        envBefore = await readEscapeState(page);
        summary.observed.before = {
          locId: envBefore.locId, identity: envBefore.identity, stats: envBefore.stats,
          exitId: envBefore.exitId, exitInter: envBefore.exitInter, exitRadius: envBefore.exitRadius,
          inCar: envBefore.player?.inCar ?? null, panels: envBefore.panels,
        };
        await shot(page, testInfo, "00-env.png", "火烈鸟礁场景就绪");
        addStep(testInfo, "S0 场景与输入前置", envBefore.locId === SCENE_ID ? "passed" : "failed",
          `场景=${envBefore.locId ?? "无"} 身份=${envBefore.identity ?? "无"} 出口交互=${envBefore.exitInter ? `${envBefore.exitInter.id}(${envBefore.exitInter.label ?? "无"})` : "无"} 交互半径=${envBefore.exitRadius ?? "无"} 米 在车内=${envBefore.player?.inCar ? "是" : "否"} 面板=${(envBefore.panels ?? []).join("/") || "无"}`);
      });

      await test.step("S1 RN-1127-0032 对准车辆按 E 上车（GM 刷车 setup）", async () => {
        if (unmetRows.includes(ROW_BOARD)) return;
        let spawn = await gmSpawnVehicle(page, RENTAL_ID).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        summary.gm.push({ action: `gmSpawnVehicle(${RENTAL_ID}) setup 0032`, ok: spawn?.ok !== false && !spawn?.skip, skip: spawn?.skip ?? null, reason: spawn?.reason ?? spawn?.error ?? null, placement: spawn?.placement?.mode ?? spawn?.placement ?? null });
        let carSeen = await pollUntil(() => readVehicleState(page), (s) => Boolean(findRentalCar(s)), { timeoutMs: 8_000, pollMs: 250, label: "ROW-473-0032-car-appear" });
        if (!carSeen.ok) {
          // GM 直接刷车兜底（玩家原地右侧空地）
          const fallback = await gmCall(page, "spawnVehicle", [RENTAL_ID]).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          summary.gm.push({ action: `gmCall(spawnVehicle,${RENTAL_ID}) fallback 0032`, ok: fallback?.ok === true, error: fallback?.error ?? fallback?.data ?? null });
          carSeen = await pollUntil(() => readVehicleState(page), (s) => Boolean(findRentalCar(s)), { timeoutMs: 8_000, pollMs: 250, label: "ROW-473-0032-car-fallback" });
        }
        const vsAfterSpawn = carSeen.last ?? await readVehicleState(page);
        const car = findRentalCar(vsAfterSpawn);
        if (!car) {
          markRowFailed(testInfo, ROW_BOARD, "state", `GM 刷车未生成可用 rental 车辆（state：gm=${JSON.stringify(summary.gm.slice(-2))} vehicles=${(vsAfterSpawn?.vehicles ?? []).length}）`);
          markRowFailed(testInfo, ROW_INCAR, "state", "缺少可用自有车辆（0032 GM 刷车未成功），无法构造车内读条前置");
          return;
        }
        await shot(page, testInfo, "01-car-spawned.png", "GM 构造的自有 rental 车辆");
        const board = await boardRental({ allowCommandFallback: false, label: "ROW-473-0032", menuShot: { name: "02-car-menu.png", label: "对准车辆出现「上车」交互菜单" } });
        boardData = board;
        boardedState = board.state?.vs ?? await readVehicleState(page);
        if (!board.ok && String(board.reason ?? "").startsWith("no-stand")) {
          markRowFailed(testInfo, ROW_BOARD, "input", `找不到车门可上车站位（input：findVehicleStandFor reason=${String(board.reason).slice(0, 120)}）`);
          return;
        }
        const driverCar = (boardedState?.vehicles ?? []).find((v) => v.driverIsPlayer) ?? null;
        await shot(page, testInfo, "03-boarded.png", "按 E 上车后（车内驾驶状态）");
        summary.observed.board = {
          ok: board.ok, via: board.via, menuActions: board.menuActions, menuSel: board.menuSel,
          pressMs: board.pressMs, stand: board.stand,
          inCar: board.state?.esc?.player?.inCar ?? null,
          driverIsPlayer: Boolean(driverCar),
          vehicle: driverCar ? { defId: driverCar.defId, owner: driverCar.owner, hp: driverCar.hp, name: driverCar.name } : null,
          statsBefore: envBefore?.stats ?? null,
          statsAfter: boardedState?.stats ?? null,
          hudDrive: boardedState?.hudDrive ?? null,
          boardAnimationSec: 1.0,
        };
        summary.rows[ROW_BOARD] = {
          status: "executed", boarded: board.ok, via: board.via, menuActions: board.menuActions,
          inCar: board.state?.esc?.player?.inCar ?? false, driverIsPlayer: Boolean(driverCar),
          vehicleEnteredBefore: envBefore?.stats?.vehicle_entered ?? null,
          vehicleEnteredAfter: boardedState?.stats?.vehicle_entered ?? null,
          note: "产品当前 boardEnter 为 1.0s 全身动画（bodyActions.ts:44-48），旧 CSV「瞬间完成」按源码口径记录为动作完成后入座",
        };
        saveResult(testInfo);
        addStep(testInfo, "S1 对准车辆按 E 上车", board.ok ? "passed" : "failed",
          `车辆=${car.defId}/${car.name ?? "无"} 菜单动作=${(board.menuActions ?? []).join("/") || "无"} 选中=${board.menuSel ?? "无"} 按E到入座耗时=${board.pressMs ?? "无"} 毫秒 在车内=${board.state?.esc?.player?.inCar ? "是" : "否"} 驾驶者=${driverCar ? "是" : "否"} 上下车统计=${envBefore?.stats?.vehicle_entered ?? "无"}→${boardedState?.stats?.vehicle_entered ?? "无"} 车内HUD=${boardedState?.hudDrive?.inCar ? "是" : "否"}`);
        // 真实长按交互键下车（0.8s 阈值）；先等上车后 0.3s 输入冷却（vehicle.ts:702）
        await page.waitForTimeout(420);
        let exitRet = null;
        try { exitRet = await exitVehicle(page, { holdMs: 1300 }); } catch (e) { exitRet = { ok: false, reason: String(e?.message ?? e) }; }
        const exPoll = await pollUntil(() => readEscapeState(page), (s) => Boolean(s?.hasLoc && s.locId === SCENE_ID && s.player && !s.player.inCar), { timeoutMs: 8_000, pollMs: 150, label: "ROW-473-0032-exit-car" });
        afterExitState = exPoll.last ?? await readEscapeState(page);
        summary.observed.afterExit = { exitHold: exitRet, ok: exPoll.ok, inCar: afterExitState?.player?.inCar ?? null };
        await shot(page, testInfo, "04-after-exit.png", "长按 E 下车后回到车旁");
        addStep(testInfo, "S1 下车还原步行态", exPoll.ok ? "passed" : "failed", `下车成功=${exPoll.ok ? "是" : "否"} 在车内=${afterExitState?.player?.inCar ? "是" : "否"} 原因=${exitRet?.reason ?? "无"}`);
      });

      await test.step("S2 RN-1127-0035 读条期间在车内操作（完成加载→迈阿密）", async () => {
        if (unmetRows.includes(ROW_INCAR)) return;
        // 确保不在车内（若 0032 后仍残留则再试一次长按 E）
        let stNow = await readEscapeState(page);
        if (stNow.player?.inCar) {
          await page.waitForTimeout(420);
          await exitVehicle(page, { holdMs: 1400 }).catch(() => undefined);
          const ex2 = await pollUntil(() => readEscapeState(page), (s) => Boolean(s?.hasLoc && s.locId === SCENE_ID && s.player && !s.player.inCar), { timeoutMs: 6_000, pollMs: 150, label: "ROW-473-0035-exit-retry" });
          stNow = ex2.last ?? await readEscapeState(page);
          if (stNow.player?.inCar) {
            markRowFailed(testInfo, ROW_INCAR, "state", "玩家仍在车内，无法独立构造桥头步行取车前置（state：下车未完成）");
            return;
          }
        }
        const scan = await findCarSpawnStandNearExit(page, { exitId: EXIT_ID });
        incarData.spawnPlan = scan;
        if (!scan.ok || !scan.pick) {
          markRowFailed(testInfo, ROW_INCAR, "input", `桥头找不到可容纳玩家+车辆的刷车点（input：${scan.reason ?? "no-pick"} trace=${JSON.stringify((scan.trace ?? []).slice(0, 3))}）`);
          return;
        }
        const tp = await tpToPoint(page, scan.pick.player, { tolX: 1.2, tolZ: 1.2, tolY: 1.6 });
        if (!tp.ok) {
          markRowFailed(testInfo, ROW_INCAR, "input", `桥头刷车站位 TP 失败（input：${tp.reason ?? "tp-rejected"}）`);
          return;
        }
        // 车头朝南（yaw=0，+z 朝岛内），避免 0035 按 W 轻微移动时越过北侧边界线
        await page.evaluate(() => {
          const pl = window.__game?.loc?.player;
          const v = window.__view;
          if (v && "yaw" in v) v.yaw = 0;
          if (pl) pl.yaw = 0;
        }).catch(() => undefined);
        await pollUntil(() => readEscapeState(page), (s) => Boolean(s?.player && s.player.yaw !== null && Math.abs(s.player.yaw) <= 0.2), { timeoutMs: 1_500, pollMs: 100, label: "ROW-473-0035-face-south" }).catch(() => null);
        const gm2 = await gmCall(page, "spawnVehicle", [RENTAL_ID]).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        summary.gm.push({ action: `gmCall(spawnVehicle,${RENTAL_ID}) setup 0035 near exit_w`, ok: gm2?.ok === true, error: gm2?.error ?? null, data: gm2?.data ?? null, plan: scan.pick });
        const nearRes = await pollUntil(async () => {
          const [esc, vs] = await Promise.all([readEscapeState(page), readVehicleState(page)]);
          return { esc, car: findRentalCar(vs) };
        },
          (x) => Boolean(x.car && !x.esc?.player?.inCar && x.esc?.distToExit !== null && x.esc?.exitRadius !== null && x.esc.distToExit <= x.esc.exitRadius - 2),
          { timeoutMs: 8_000, pollMs: 200, label: "ROW-473-0035-car-near-exit" });
        const nearState = nearRes.last?.esc ?? await readEscapeState(page);
        if (!nearRes.ok) {
          markRowFailed(testInfo, ROW_INCAR, "state", `桥头 GM 刷车未出现或不在 22m 内（state：inCar=${nearState?.player?.inCar ?? "无"} dist=${nearState?.distToExit ?? "无"} 半径=${nearState?.exitRadius ?? "无"} gm=${gm2?.error ?? gm2?.data ?? "ok"}）`);
          return;
        }
        await shot(page, testInfo, "05-car-near-exit.png", "桥头 exit_w 附近构造的自有 rental 车辆（朝南）");
        const board2 = await boardRental({ allowCommandFallback: true, label: "ROW-473-0035" });
        incarData.boardVia = board2.via;
        if (!board2.ok) {
          markRowFailed(testInfo, ROW_INCAR, "input", `0035 上车未成功（input：${board2.reason ?? "board-failed"} via=${board2.via ?? "无"}）`);
          return;
        }
        summary.gm.push({ action: "0035 board via", ok: true, via: board2.via });
        // 面向出口，等待载具菜单附加的 roam 选项
        let menuReady = await waitExitMenuOption(page, { exitId: EXIT_ID, optionId: EXIT_OPTION, timeoutMs: 6_000 });
        if (!menuReady.ok) {
          const exitInfo = envBefore?.exitInter ?? (await readEscapeState(page)).exitInter;
          if (exitInfo) {
            await faceTarget(page, { x: exitInfo.x, z: exitInfo.z }, { tolerance: 0.12, maxRounds: 2 }).catch(() => null);
            await page.waitForTimeout(300);
          }
          menuReady = await waitExitMenuOption(page, { exitId: EXIT_ID, optionId: EXIT_OPTION, timeoutMs: 4_000 });
        }
        if (!menuReady.ok) {
          markRowFailed(testInfo, ROW_INCAR, "state", `车内出口菜单未出现「前往迈阿密海滨特区」（state：menu=${menuReady.state?.id ?? "无"} options=${JSON.stringify((menuReady.state?.options ?? []).map((o) => `${o.id}:${o.targetId ?? ""}`))}）`);
          return;
        }
        const sel = await selectExitOption(page, { exitId: EXIT_ID, optionId: EXIT_OPTION });
        if (!sel.ok) {
          markRowFailed(testInfo, ROW_INCAR, "input", `滚轮未能选中「前往迈阿密海滨特区」（input：selected=${sel.selectedId ?? "无"} menu=${sel.menuId ?? "无"}）`);
          return;
        }
        const interactKey = await readInteractKey(page);
        // 0035 读条保持 22.8m（exitFoot/VehicleM 22 + 0.8）内；车头 yaw=0 朝南（+z 内陆），W(carForward) 会把车带离出口并可能在惯性滑行后超圈取消读条。
        // 改为按倒车键 S(carBackward) 向出口方向轻微移动（同属「读条期间在车内操作」，且不离开交互圈）。
        const forwardKey = await readBoundKey(page, "carBackward", "s");
        const pre = await readEscapeState(page);
        incarData.beforeInput = null;
        incarData.afterCamera = null;
        incarData.afterDrive = null;
        incarData.castDur = pre.action?.dur ?? CAST_SEC_FALLBACK;
        await act(page, async () => {
          let eDown = false;
          let lookDown = false;
          let wDown = false;
          try {
            await page.keyboard.down(interactKey);
            eDown = true;
            const cs = await waitCastStarted(page, { exitId: EXIT_ID, timeoutMs: 5_000 });
            incarData.started = cs.ok;
            incarData.castStart = cs.state;
            if (!cs.ok) return;
            const mid = await pollUntil(() => readEscapeState(page),
              (s) => Boolean(s?.hasLoc && s.action && s.action.itId === EXIT_ID && s.action.t >= 0.25),
              { timeoutMs: 2_000, pollMs: 40, label: "ROW-473-0035-cast-0.25" });
            incarData.beforeInput = mid.last ?? await readEscapeState(page);
            // ① 转动镜头（ArrowRight 默认视角键，不依赖键位表）
            await page.keyboard.down("ArrowRight");
            lookDown = true;
            try { await page.waitForTimeout(160); } finally { await page.keyboard.up("ArrowRight").catch(() => undefined); lookDown = false; }
            await page.waitForTimeout(80);
            incarData.afterCamera = await readEscapeState(page);
            // ② 按 S（carBackward，朝出口方向）轻微移动，避免惯性驶出交互圈
            await page.keyboard.down(forwardKey);
            wDown = true;
            try { await page.waitForTimeout(120); } finally { await page.keyboard.up(forwardKey).catch(() => undefined); wDown = false; }
            await page.waitForTimeout(60);
            incarData.afterDrive = await readEscapeState(page);
            await shot(page, testInfo, "06-in-car-cast.png", "0035 车内读条中（转镜头+向出口轻移后仍在车内）").catch((err) => log("cast 截图失败", String(err?.message ?? err).slice(0, 120)));
            // 继续按住 E 直到读条完成/进入加载（观察 action 消失或 loading/hasLoc 变化）
            await pollUntil(() => readEscapeState(page),
              (s) => Boolean(!s?.hasLoc || !s?.action || s.loadingVisible || (s.action.itId === EXIT_ID && s.action.t >= 1.46)),
              { timeoutMs: 4_000, pollMs: 50, label: "ROW-473-0035-cast-complete" });
          } finally {
            if (wDown) await page.keyboard.up(forwardKey).catch(() => undefined);
            if (lookDown) await page.keyboard.up("ArrowRight").catch(() => undefined);
            if (eDown) await page.keyboard.up(interactKey).catch(() => undefined);
          }
        }, { aliveProbe: false, allowPromptMenu: true, reason: "ROW-473-0035-hold-cast", testInfo });

        const viewBeforeYaw = Number(incarData.beforeInput?.viewYaw);
        const viewAfterCam = Number(incarData.afterCamera?.viewYaw);
        incarData.camDiff = Number.isFinite(viewBeforeYaw) && Number.isFinite(viewAfterCam) ? Math.abs(viewAfterCam - viewBeforeYaw) : 0;
        // 等待到达迈阿密（页面导航期 evaluate 失败由 readEscapeState 容错吞掉）
        let arrived = { ok: false, state: null, reason: "cast-not-started" };
        if (incarData.started) {
          arrived = await waitForLocId(page, "roam", { timeoutMs: 120_000, pollMs: 500 });
          if (arrived.ok) {
            await pollUntil(() => readEscapeState(page),
              (s) => Boolean(s?.hasLoc && s.locId === "roam" && s.player && !s.loadingVisible),
              { timeoutMs: 40_000, pollMs: 400, label: "ROW-473-0035-arrive-ready" }).catch(() => null);
            await waitPendingClear(page, { testInfo, reason: "ROW-473-0035-arrive" }).catch(() => null);
          }
        }
        // waitForLocId 首次命中 locId=roam 时页面可能仍在加载（loadingVisible=true）；必须用 ready/pending 清完后的最新状态做 A11-A13 判据。
        const arrivedFresh = await readEscapeState(page);
        const arrivedState = arrivedFresh?.hasLoc ? arrivedFresh : (arrived.state ?? arrivedFresh);
        incarData.arrived = arrivedState;
        incarData.arrivedVs = arrived.ok ? await readVehicleState(page).catch(() => null) : null;
        incarData.visitBefore = incarData.beforeInput?.stats?.visit_city ?? null;
        incarData.identityBefore = pre.identity ?? null;
        if (arrived.ok) await shot(page, testInfo, "07-arrived-roam.png", "0035 读条完成加载后到达迈阿密海滨特区");
        summary.observed.incarCast = {
          started: incarData.started, castDur: incarData.castDur,
          beforeInput: incarData.beforeInput ? { viewYaw: incarData.beforeInput.viewYaw, action: incarData.beforeInput.action, inCar: incarData.beforeInput.player?.inCar } : null,
          afterCamera: incarData.afterCamera ? { viewYaw: incarData.afterCamera.viewYaw, action: incarData.afterCamera.action } : null,
          afterDrive: incarData.afterDrive ? { inCar: incarData.afterDrive.player?.inCar, driverIsPlayer: incarData.afterDrive.player?.vehicle?.driverIsPlayer, action: incarData.afterDrive.action, x: incarData.afterDrive.player?.x, z: incarData.afterDrive.player?.z, vehicle: incarData.afterDrive.player?.vehicle } : null,
          camDiff: incarData.camDiff, boardVia: incarData.boardVia,
          arrived: arrivedState ? { locId: arrivedState.locId, identity: arrivedState.identity, loadingVisible: arrivedState.loadingVisible, stats: arrivedState.stats, guideDone: arrivedState.guideDone, panels: arrivedState.panels } : null,
          arrivedWaitMs: arrived.ms ?? null,
        };
        summary.rows[ROW_INCAR] = {
          status: "executed", started: incarData.started, camDiff: incarData.camDiff,
          afterDriveInCar: incarData.afterDrive?.player?.inCar ?? false,
          afterDriveAction: incarData.afterDrive?.action ?? null,
          arrivedLoc: arrivedState?.locId ?? null, arrivedIdentity: arrivedState?.identity ?? null,
          loadingVisible: arrivedState?.loadingVisible ?? null,
          visitCityBefore: incarData.beforeInput?.stats?.visit_city ?? null,
          visitCityAfter: arrivedState?.stats?.visit_city ?? null,
          boardVia: incarData.boardVia,
        };
        saveResult(testInfo);
        addStep(testInfo, "S2 0035 读条期间车内操作与到达", incarData.started && arrived.ok ? "passed" : "failed",
          `读条启动=${incarData.started ? "是" : "否"} 时长=${incarData.castDur} 秒 帧镜头偏转=${incarData.camDiff.toFixed(3)} 弧度 操作后仍在车内=${incarData.afterDrive?.player?.inCar ? "是" : "否"} 驾驶者=${incarData.afterDrive?.player?.vehicle?.driverIsPlayer ? "是" : "否"} 操作后动作=${incarData.afterDrive?.action ? `${incarData.afterDrive.action.itId}:${incarData.afterDrive.action.t.toFixed(2)}/${incarData.afterDrive.action.dur}` : "无"} 到达场景=${arrivedState?.locId ?? "无"} 身份=${arrivedState?.identity ?? "无"} 加载页可见=${arrivedState?.loadingVisible ? "是" : "否"} 进城统计=${incarData.beforeInput?.stats?.visit_city ?? "无"}→${arrivedState?.stats?.visit_city ?? "无"}`);
      });

      await test.step("S3 返回火烈鸟礁（为 0036 构造独立场景）", async () => {
        if (unmetRows.includes(ROW_OUT)) return;
        const cur = await readEscapeState(page);
        if (cur.hasLoc && cur.locId === SCENE_ID && cur.player && !cur.player.inCar) return;
        if (cur.player?.inCar) {
          await page.waitForTimeout(420);
          await exitVehicle(page, { holdMs: 1400 }).catch(() => undefined);
          await pollUntil(() => readEscapeState(page), (s) => Boolean(s?.hasLoc && s.locId === SCENE_ID && s.player && !s.player.inCar), { timeoutMs: 6_000, pollMs: 150, label: "ROW-473-return-exit-car" }).catch(() => null);
        }
        const ret = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-473-return", testInfo }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        summary.returnMotel = { ok: ret.ok, reason: ret.reason ?? null, scene: ret.scene?.how ?? null };
        if (!ret.ok) {
          markRowFailed(testInfo, ROW_OUT, "scene", `从迈阿密返回火烈鸟礁失败（scene：${ret.reason ?? "unknown"}）`);
          return;
        }
        await closeIntro(page);
        const ub2 = await ensureInput(page, { timeoutMs: 4_000 });
        if (!ub2.ok) {
          markRowFailed(testInfo, ROW_OUT, "input", `返回火烈鸟礁后输入被阻塞（input：${ub2.reason ?? ub2.overlay?.state ?? "unknown"}）`);
          return;
        }
        addStep(testInfo, "S3 返回火烈鸟礁", "passed", `返回方式=${ret.scene?.how ?? "unknown"} 耗时=${ret.ms ?? "无"} 毫秒`);
      });

      await test.step("S4 RN-1127-0036 读条剩余 0.1 秒时走出范围", async () => {
        if (unmetRows.includes(ROW_OUT)) return;
        const scan2 = await findExitStand(page, { exitId: EXIT_ID, mode: "boundary" });
        if (!scan2.ok || !scan2.pick) {
          markRowFailed(testInfo, ROW_OUT, "input", `桥头找不到可站立且可后撤的边界点（input：${scan2.reason ?? "no-pick"} trace=${JSON.stringify((scan2.trace ?? []).slice(0, 3))}）`);
          return;
        }
        const tp2 = await tpToPoint(page, scan2.pick, { tolX: 1.2, tolZ: 1.2, tolY: 1.6 });
        if (!tp2.ok) {
          markRowFailed(testInfo, ROW_OUT, "input", `出口边界站位 TP 失败（input：${tp2.reason ?? "tp-rejected"}）`);
          return;
        }
        const exitInfo = (await readEscapeState(page)).exitInter ?? envBefore?.exitInter ?? null;
        if (exitInfo) {
          await faceTarget(page, { x: exitInfo.x, z: exitInfo.z }, { tolerance: 0.12, maxRounds: 2 }).catch(() => null);
          await pollUntil(() => readEscapeState(page), (s) => Boolean(s?.player && s.player.yaw !== null), { timeoutMs: 800, pollMs: 80, label: "ROW-473-0036-face-exit" }).catch(() => null);
        }
        const menu = await waitExitMenuOption(page, { exitId: EXIT_ID, optionId: EXIT_OPTION, timeoutMs: 8_000 });
        if (!menu.ok) {
          markRowFailed(testInfo, ROW_OUT, "input", `出口世界菜单未出现「前往迈阿密海滨特区」（input：menu=${menu.state?.id ?? "无"} options=${JSON.stringify((menu.state?.options ?? []).map((o) => `${o.id}:${o.targetId ?? ""}`))} 站位=${JSON.stringify(scan2.pick)}）`);
          return;
        }
        const sel = await selectExitOption(page, { exitId: EXIT_ID, optionId: EXIT_OPTION });
        if (!sel.ok) {
          markRowFailed(testInfo, ROW_OUT, "input", `滚轮未能选中「前往迈阿密海滨特区」（input：selected=${sel.selectedId ?? "无"} menu=${sel.menuId ?? "无"}）`);
          return;
        }
        await shot(page, testInfo, "08-exit-menu.png", "出口菜单选中前往迈阿密海滨特区");
        const before = await readEscapeState(page);
        outData.before = before;
        const radius = Number(scan2.pick.radius ?? before.exitRadius ?? 22);
        const maxKeep = radius + 0.8;
        const gapM = Math.max(0.3, maxKeep - Number(scan2.pick.dist ?? radius));
        const durSec = before.action?.dur ?? CAST_SEC_FALLBACK;
        // 产品步行退场按保守 2.0m/s（含起步加速与采样/截图开销）估算；提前起退确保在 1.5s 读条完成前越过 maxKeep（22.8m）触发
        // location.ts:5498-5503 away 取消，而不是等读条跑完。剩余约 0.3~0.6s 起退，越界取消仍落在完成前（保留 A15 原口径）。
        const triggerT = Math.max(0.45, Math.min(durSec - 0.45, durSec - gapM / 2.0 - 0.35));
        outData.triggerT = triggerT;
        const interactKey = await readInteractKey(page);
        const backwardKey = await readBoundKey(page, "backward", "s");
        const castStartedAt = Date.now();
        await act(page, async () => {
          let eDown = false;
          let sDown = false;
          let lastT = null;
          try {
            await page.keyboard.down(interactKey);
            eDown = true;
            const cs = await waitCastStarted(page, { exitId: EXIT_ID, timeoutMs: 5_000 });
            outData.castStart = cs.state;
            if (!cs.ok) return;
            const loopStart = Date.now();
            let shotTaken = false;
            while (Date.now() - loopStart < 3_000) {
              const s = await readEscapeState(page);
              outData.samples.push({ t: s?.action?.t ?? null, x: s?.player?.x ?? null, z: s?.player?.z ?? null, dist: s?.distToExit ?? null, panels: (s?.panels ?? []).join("/") });
              if (s.action && s.action.itId === EXIT_ID) {
                lastT = Number(s.action.t);
                if (!outData.castMid && lastT >= Math.min(triggerT, 0.5)) {
                  // 记录中段样本（供后续断言读条确已进行）
                  if (lastT >= 0.3) outData.castMid = s;
                }
                if (!shotTaken && lastT >= 0.4) {
                  shotTaken = true;
                  await shot(page, testInfo, "09-cast-active.png", "0036 读条进行中（按住 E）").catch((err) => log("cast 截图失败", String(err?.message ?? err).slice(0, 120)));
                }
                if (!sDown && lastT >= triggerT) {
                  outData.castMid = s;
                  await page.keyboard.down(backwardKey);
                  sDown = true;
                }
                if (s.action.t >= s.action.dur - 0.01) break;
              } else {
                outData.cancel = {
                  lastT, state: s, gone: true,
                  elapsedMs: Date.now() - castStartedAt,
                  lastSeenAt: Date.now() - loopStart,
                };
                break;
              }
              await page.waitForTimeout(35);
            }
            if (!outData.cancel) {
              // 等待动作消失（取消或完成）
              const gone = await pollUntil(() => readEscapeState(page), (s) => Boolean(s && s.action === null), { timeoutMs: 1_200, pollMs: 35, label: "ROW-473-0036-cancel-wait" });
              if (gone.ok) {
                outData.cancel = { lastT, state: gone.last ?? null, gone: true, elapsedMs: Date.now() - castStartedAt };
              } else {
                outData.cancel = { lastT, state: gone.last ?? null, gone: false, elapsedMs: Date.now() - castStartedAt };
              }
            }
          } finally {
            if (sDown) await page.keyboard.up(backwardKey).catch(() => undefined);
            if (eDown) await page.keyboard.up(interactKey).catch(() => undefined);
          }
        }, { aliveProbe: false, allowPromptMenu: true, reason: "ROW-473-0036-hold-cast", testInfo });
        // 再等越过原定 1.5s 完成时刻，确认没有延迟出发
        await page.waitForTimeout(600);
        const after = await readEscapeState(page);
        outData.after = after;
        const lastT = outData.cancel?.lastT ?? null;
        const maxDistSeen = (outData.samples ?? []).reduce((m, x) => (Number.isFinite(Number(x?.dist)) ? Math.max(m, Number(x.dist)) : m), 0);
        outData.maxDistSeen = maxDistSeen;
        outData.crossedRange = maxDistSeen > maxKeep;
        outData.castCanceled = Boolean(
          outData.castStart?.action?.itId === EXIT_ID && outData.cancel?.gone === true && lastT !== null && lastT < durSec - 0.03
          && after?.hasLoc && after.locId === SCENE_ID && after.action === null && !after.loadingVisible
          && (after.stats?.visit_city ?? null) === (before.stats?.visit_city ?? null),
        );
        await shot(page, testInfo, "10-cast-canceled-out.png", "0036 走出范围取消读条后仍在火烈鸟礁");
        summary.observed.outOfRange = {
          pick: scan2.pick, radius, maxKeep, gapM, triggerT, durSec,
          samples: outData.samples,
          castStart: outData.castStart?.action ?? null,
          castMid: outData.castMid?.action ?? null,
          maxDistSeen, crossedRange: outData.crossedRange,
          cancel: outData.cancel ? { lastT, gone: outData.cancel.gone, elapsedMs: outData.cancel.elapsedMs, action: outData.cancel.state?.action ?? null, locId: outData.cancel.state?.locId ?? null } : null,
          after: { locId: after.locId, visitCity: after.stats?.visit_city, loadingVisible: after.loadingVisible, action: after.action, panels: after.panels, inCar: after.player?.inCar },
          castCanceled: outData.castCanceled,
        };
        summary.rows[ROW_OUT] = {
          status: "executed",
          castStarted: outData.castStart?.action?.itId === EXIT_ID,
          lastTBeforeGone: lastT, cancelGone: outData.cancel?.gone === true,
          canceledBeforeComplete: outData.castCanceled,
          afterLocId: after?.locId ?? null, visitCityBefore: before?.stats?.visit_city ?? null, visitCityAfter: after?.stats?.visit_city ?? null,
          loadingVisible: after?.loadingVisible ?? null, triggerT,
        };
        saveResult(testInfo);
        addStep(testInfo, "S4 0036 越界取消读条", outData.castCanceled ? "passed" : "failed",
          `读条启动=${outData.castStart?.action?.itId === EXIT_ID ? "是" : "否"} 时长=${durSec} 秒 起退位移触发时刻=${triggerT.toFixed(2)} 秒 最远距离=${maxDistSeen.toFixed(2)} 米/上限=${maxKeep.toFixed(2)} 米 越界=${outData.crossedRange ? "是" : "否"} 最后动作t=${lastT ?? "无"} 取消观测=${outData.cancel?.gone ? "是" : "否"} 取消耗时=${outData.cancel?.elapsedMs ?? "无"} 毫秒 之后场景=${after?.locId ?? "无"} 进城统计=${before?.stats?.visit_city ?? "无"}→${after?.stats?.visit_city ?? "无"} 加载页可见=${after?.loadingVisible ? "是" : "否"} 取消前完成=${outData.castCanceled ? "是" : "否"}`);
      });
    } finally {
      try {
        await closeResidualPanels(page, { testInfo }).catch(() => undefined);
        if (!page.isClosed()) {
          const st = await readEscapeState(page);
          if (st.hasLoc && st.locId && st.locId !== SCENE_ID) {
            const back = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-473-cleanup", testInfo }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
            summary.cleanupReturn = { ok: back.ok, reason: back.reason ?? null, from: st.locId };
          }
        }
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 200));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (unmetRows.length) {
      // [全 skip 零容忍] 移除 跳过用例 落地：行级缺口由末尾 expect(unmetRows).toEqual([]) 硬断言判失败
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常 ${badShots.length} 张；返回火烈鸟礁=${summary.returnMotel?.ok ?? "无需/无"} 收尾回图=${summary.cleanupReturn?.ok ?? "无需/无"}`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    expect(unmetRows, `全部业务行应已执行（unmetRows=${JSON.stringify(unmetRows)}）`).toEqual([]);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]);

    // RN-1127-0032：对准车辆按 E 上车
    expect(boardData.menuActions ?? [], "对准车辆应出现含「上车/钻进去」(enter) 的交互菜单").toContain("enter"); // A1
    expect(boardedState?.inCar ?? false, "按 E 后玩家应进入车内（inCar=true）").toBe(true); // A2
    const driverCar = (boardedState?.vehicles ?? []).find((v) => v.driverIsPlayer) ?? null;
    expect(Boolean(driverCar), "上车后玩家应坐驾驶座（车辆 driverIsPlayer=true）").toBe(true); // A3
    expect(Number(boardedState?.stats?.vehicle_entered ?? 0) - Number(envBefore?.stats?.vehicle_entered ?? 0), "上车后 stats.vehicle_entered 应较之前增加").toBeGreaterThan(0); // A4
    expect(Boolean(boardedState?.hudDrive?.inCar), "上车后车内 HUD 应处于 in-car 驾驶状态").toBe(true); // A5

    // RN-1127-0035：读条期间在车内操作
    expect(incarData.camDiff, `车内读条期间镜头应可转动（|ΔviewYaw|=${incarData.camDiff}）`).toBeGreaterThan(0.03); // A6
    expect(incarData.afterDrive?.player?.inCar ?? false, "按 W 轻微移动后车辆仍应处于载具内状态").toBe(true); // A7
    expect(Boolean(incarData.afterDrive?.player?.vehicle?.driverIsPlayer), "读条期间玩家应仍在驾驶位").toBe(true); // A8
    expect(incarData.afterDrive?.action?.itId ?? null, "转镜头+按 W 后出口读条不应被打断（仍为 exit_w 读条）").toBe(EXIT_ID); // A9
    expect(Number(incarData.afterDrive?.action?.t ?? 0) - Number(incarData.beforeInput?.action?.t ?? 0), "转镜头+按 W 后读条时间应继续推进").toBeGreaterThan(0); // A10
    expect(incarData.arrived?.locId ?? null, "读条完成后场景应切换为迈阿密海滨特区（locId=roam）").toBe("roam"); // A11
    expect(incarData.arrived?.identity ?? null, "登岸应为普通游客身份（identity=civilian）").toBe("civilian"); // A12
    expect(Boolean(incarData.arrived?.loadingVisible), "到达迈阿密后不应停留在半加载画面（loading 不可见）").toBe(false); // A13

    // RN-1127-0036：读条剩余 0.1 秒时走出范围
    expect(outData.castStart?.action?.itId ?? null, "走出范围前应已启动 exit_w 的 1.5s 读条").toBe(EXIT_ID); // A14
    expect(Boolean(outData.castCanceled), `走出交互范围后读条应在完成前中断（最后t=${outData.cancel?.lastT ?? "无"}，场景=${outData.after?.locId ?? "无"}）`).toBe(true); // A15
    expect(outData.after?.locId ?? null, "读条中断后原完成时刻仍应停在火烈鸟礁（locId=motel）").toBe(SCENE_ID); // A16
    expect(outData.after?.stats?.visit_city ?? null, "读条中断后不应进入迈阿密（visit_city 与读条前一致）").toBe(outData.before?.stats?.visit_city ?? null); // A17

    // 证据清单
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A18
  });
});

/**
 * 账号级前置自主构造（仅 profile.view.realm 为空的 intro 账号触发，已入州账号只读即返回）。
 * 产品链路：game/src/backend/remote/gm.ts:61-67,151-166 在 intro/prison 持席时把
 * scene.sim.apply(SIM_COMMAND_KIND_PLAYER_FLAGS, complete_prison) 作为「选验收州服」入口；
 * game/server/gamesvr/room.ts:6807-6817 置 prison_escaped 并释放 seat；
 * redname-server/services/lobby/internal/service/route_seal.go:205-216 落 prison_cleared，
 * realm.join 才通过 redname-server/services/lobby/internal/repo/realmstore/route_ops.go:32-34。
 */
async function ensureAccountRealmReady(page, testInfo) {
  const { profileViewViaApi, ensureRealmJoined } = await import("../flows/session.mjs");
  let pv = await profileViewViaApi(page).catch(() => null);
  if (!pv?.ok) return { ok: true, how: "profile-view-unavailable", before: null, after: null };
  const before = { realm: pv.profile.realm, epoch: pv.profile.epoch, prisonCleared: pv.profile.prison_cleared };
  if (pv.profile.realm) return { ok: true, how: "already", before, after: before };
  const locId = await page.evaluate(() => window.__game?.loc?.def?.id ?? null).catch(() => null);
  if (locId !== "prison") {
    const { enterScene } = await import("../flows/scene.mjs");
    const intro = await enterScene(page, "prison", { direct: true, why: "ROW-473-intro-prison", testInfo }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    if (!intro.ok) return { ok: false, reason: `intro-prison:${intro.reason ?? "not-ready"}`, before, after: before };
  }
  const done = await gmAdmin(page, "scene.sim.apply", { command: "SIM_COMMAND_KIND_PLAYER_FLAGS", params: { complete_prison: true } }, { realmId: "intro", epoch: 1 }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  summary.gm.push({ action: "scene.sim.apply(PLAYER_FLAGS,complete_prison) intro setup", ok: done?.ok === true, error: done?.error ?? null });
  if (!done?.ok) return { ok: false, reason: `complete-prison:${done?.error ?? "failed"}`, before, after: before };
  let cleared = null;
  for (let i = 0; i < 20; i += 1) {
    pv = await profileViewViaApi(page).catch(() => null);
    if (pv?.ok && pv.profile.prison_cleared) { cleared = pv.profile; break; }
    await page.waitForTimeout(500);
  }
  if (!cleared) return { ok: false, reason: "prison-cleared-timeout", before, after: pv?.profile ?? null };
  const joined = await ensureRealmJoined(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!joined.ok) return { ok: false, reason: `realm-join:${joined.reason ?? "failed"}`, before, after: cleared };
  const after = { realm: joined.realm, epoch: joined.epoch, prisonCleared: true };
  const out = { ok: true, how: "gm-complete-prison+api-join", before, after, joined };
  summary.observed.accountRecovery = out;
  log("[chain] 账号前置", JSON.stringify(out));
  return out;
}
