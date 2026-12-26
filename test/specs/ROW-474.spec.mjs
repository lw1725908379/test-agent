/**
 * ROW-474 RN-1127-0037~0038｜读条 1.4 秒时取消 / 读条 1.5 秒完成时状态
 * 一句话目的：在火烈鸟礁（motel）跨海港口大桥出口（exit_w）步行选中「前往迈阿密海滨特区」并按住 E 开始 1.5 秒读条：① 约 1.4 秒时真实按 Esc，验证读条中断、未进入迈阿密仍停在火烈鸟礁；② 另起一次读条等它 1.5 秒走完，验证读条完成并切换到迈阿密海滨特区（普通游客身份、无半加载画面），收尾把场景归一回火烈鸟礁。
 *
 * 设计原则：
 *   - 单 test / 一次前置：`initTestEnv(motel,{force:true,ensureOnFoot:true})`（selfScene：`test.use({scene:false})` + cases.json `selfScene:true`）；
 *     两行独立结果（RN-1127-0037/0038）；不依赖上一条用例，无 car 依赖；GM 仅授权 TP 站位与收尾场景归一，被测动作全部真实输入；
 *   - 产品源码事实（D:/codes/redname @ e33eb722bb）：
 *     * 出口 `exit_w` 跨海港口大桥（motelV2.ts:139-142）；菜单 `[打开全局地图, 前往迈阿密海滨特区(id=roam)]`；
 *       `EXIT_CONFIG.castSec=1.5`（drops.ts:609-611）、`hold=true`、`canMove=true`（drops.ts:840-875；service-blueprints.json:231-263）；
 *     * Esc 取消链路：无面板按 Escape 打开 escMenu（input.ts:942-949）→ `panels.onToggle(open)` 调 `input.release()`（input.ts:321-325）→
 *       `release()` 记录 `heldInteraction` 并 `g.act("ctl.release",{})`（input.ts:565-600）→ `ctl.release` 对 hold 动作命中 `INTERRUPT.ReleaseKey` 取消
 *       （controls.ts:205-207；actionInterrupt.ts:103；location.ts:5253-5285 完成/取消）；
 *     * 完成：`done` 对 `roam` 调 `g.act("travel.go",{id:"roam"})`（drops.ts:869-873）→ 城市 `enterCity(g,"civilian",MIAMI_ID)` 置普通游客
 *       （miami.ts:24-27；travel.ts:145-190）；场景切换 loading 屏显示/隐藏（main.ts:1556-1557,1663-1675）；
 *   - 等待状态驱动：`pollUntil` 等世界菜单/读条 action.t/动作取消/Esc 面板关闭/`locId=roam`/loading 隐藏；仅按住键计时与截图防抖用短 waitForTimeout；
 *   - 硬断言只读产品状态：`action{itId,t,dur}` 时序、`#ui .panel[data-panel=escMenu]`、`locId`、`identity`、`stats.visit_city`、loading 可见性；文案只记 info；
 *   - 证据成对 >1KB，`result.json` 增量中文 steps/shots/summary；收尾 finally 松开按键/关面板/尽力回火烈鸟礁（进度 `visit_city` 不可逆记 limitation）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 场景、站位与出口菜单（一次）
 *      前置：initTestEnv(motel,force:true,ensureOnFoot:true) 成功（scene 失败 → 整链 skip）；closeIntro；ensureInput ok（input 失败 → 整链 skip）
 *      动作：`findExitStand(exit_w)` 用产品 grid 动态扫描出口附近可站立点（不写死坐标）→ `tpToPoint` 回读 → 面向出口 → 轮询世界菜单含 `roam`
 *            → 滚轮选中 `roam`；失败 → 整链 skip(input/state)
 *      断言：无（行断言集中末尾；前置不足走 skip）
 *      证据：00-env.png、01-exit-menu.png
 *      结果：记录 before（locId/identity/visit_city/exit 半径与边界 inset/站位）
 *   S1 RN-1127-0037 读条约 1.4 秒时按 Esc 取消
 *      前置：出口菜单含 `roam` 且已滚轮选中（否则 skip 该行 input）
 *      动作：guard.act 内真实按住交互键 E 启动读条（≤5s）→ 轮询 action.t 到约 0.85 截 02-cast-before-esc.png → 等到约 1.32–1.44 秒（记录 beforeEscT）
 *            → 按住 E 的同时真实按 Escape（Esc 打开 escMenu 并触发 release→ctl.release→取消 hold 动作）→ 轮询 action 变 null 且 escMenu 可见
 *            → 松开 E → 截 03-esc-canceled.png（escMenu 已开）→ 真实 Esc 关闭 escMenu（失败面板 API 兜底并记 via）→ 轮询越过原 1.5s 完成时刻 + 450ms
 *            → 截 04-after-cancel-still-motel.png → 读 after（locId/visit_city/loading/action/panels）
 *      断言：A1 读条启动（action.itId=exit_w）；A2 按 Esc 时 t≈1.4s（|t-1.4|<0.2）；A3 按 Esc 时 t < dur-0.02；
 *            A4 走出/取消判定 canceledBeforeComplete=true（动作在完成前变 null 且仍 motel/未加载/visit_city 未变）；A5 Esc 系统面板已打开；A6 面板已关闭；
 *            A7 原完成时刻后仍 locId=motel；A8 visit_city 与读条前一致；A9 无 loading 中
 *      证据：02-cast-before-esc.png、03-esc-canceled.png、04-after-cancel-still-motel.png
 *      结果：读条中断、仍在火烈鸟礁；Esc 面板关闭
 *   S2 RN-1127-0038 读条 1.5 秒完成时状态
 *      前置：若 S1 产品异常导致场景不在 motel，先用 `initTestEnv(motel,force:true,ensureOnFoot:true)` 归一（失败 → skip 本行 scene）；
 *            ensureInput；出口菜单含 `roam` 且选中（失败 → skip 本行 input/state）
 *      动作：guard.act 内真实按住交互键 E 启动读条 → 轮询 action.t，到约 0.8 秒截 05-cast-completing.png → 继续按住 E 直到 action 走完消失
 *            （记录最后 t / completed；松开 E）→ 轮询 `locId==="roam"`（≤120s，导航期容错）→ 轮询 loading 不可见且玩家就绪（≤40s）+ waitPendingClear
 *            → 截 06-arrived-roam.png → 读 arrived（locId/identity/visit_city/loadingVisible/panels）
 *      断言：A10 读条启动（action.itId=exit_w）；A11 读条完成（观察到 t 推进至 ≥dur-0.15 或场景切换）；A12 到达 locId=roam；
 *            A13 到达 identity=civilian（普通游客身份登岸）；A14 到达后 loading 不可见（无半加载画面）；A15 证据截图清单一致
 *      证据：05-cast-completing.png、06-arrived-roam.png
 *      结果：读条完成进入迈阿密（visit_city/guide.done 推进，收尾回 motel 归一场景）
 *   Z 收尾（finally 必跑）：松开 E 等按键 → 关闭残留面板 → 若仍在迈阿密尽力 `initTestEnv(motel,force:true)` 回火烈鸟礁并记录 limitation
 *            → attach steps + result.json；若 unmetRows 非空统一 前置未满足 skip
 *
 * 前置 / skip 条件（全部 前置未满足）：
 *   - scene：initTestEnv(motel) 失败 / S2 前回火烈鸟礁失败（locId/loading 未就绪）
 *   - input：ensureInput 失败；findExitStand 找不到可站立点/TP 失败；世界菜单不含 roam 或滚轮选不中；按住 E 未启动读条
 *   - state：exit_w 交互缺失或读条时长配置为 0；出口菜单被封锁（bridgeRefused 等）
 *   - inventory：无（不读/不改背包/现金）
 *
 * 资源预算：无一次性容器/门/存档槽消耗；0038 推进 `stats.visit_city`/`guide.done enter_miami`（不可逆，收尾只归一场景，记 limitation）；不改身份。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、01-exit-menu.png、02-cast-before-esc.png、03-esc-canceled.png、04-after-cancel-still-motel.png、05-cast-completing.png、06-arrived-roam.png
 *
 * 断言顺序：每步动作前/后截图与 result.json 增量落盘 → 若有 unmetRows 先 前置未满足 skip → 证据完整性 →
 *          A1–A9（0037 Esc 取消）→ A10–A14（0038 完成到达）→ A15 截图清单。
 * 预期耗时：2–4 分钟（init 25–50s；站位/菜单 10–20s；0037 读条+Esc+关闭面板+越窗 8–12s；0038 读条+加载 20–90s；收尾回 motel 20–40s；test.setTimeout 720s）。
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
import { waitPendingClear } from "../flows/pending.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  EXIT_ID, EXIT_OPTION, CAST_SEC_FALLBACK,
  readInteractKey, readExitState, waitCastStarted, readEscMenuState, closeEscMenu,
  closeResidualPanels, waitExitMenuOption, selectExitOption, findExitStand,
  waitForLocId,
} from "../flows/b00-dev-b00-04.mjs";

// [全 skip 零容忍] 场景初始化失败时用产品 travel.go 重新构造一次（force+ensureOnFoot），仍失败按硬失败抛错，不再 跳过用例 落地。
const initTestEnv = async (page, target, opts = {}) => {
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    const retry = await initTestEnvRaw(page, target, { ...(opts ?? {}), force: true, ensureOnFoot: true, why: `${opts?.why ?? "env-init"}:retry` })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    res = { ...retry, firstFailure: res?.reason ?? null, retryAttempted: true };
  }
  return res;
};

const CASE_ID = "ROW-474";
const SCENE_ID = "motel";
const ROW_CANCEL = "RN-1127-0037";
const ROW_DONE = "RN-1127-0038";
const CASE_IDS = [ROW_CANCEL, ROW_DONE];
const SHOT_NAMES = [
  "00-env.png", "01-exit-menu.png", "02-cast-before-esc.png", "03-esc-canceled.png",
  "04-after-cancel-still-motel.png", "05-cast-completing.png", "06-arrived-roam.png",
];

const steps = [];
const shots = [];
const unmetRows = [];
const summary = { wi: "DEV-B00-04", scene: SCENE_ID, rows: {}, gm: [], observed: {}, verdict: "recorded" };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0037~0038｜读条1点4秒时取消 / 读条1点5秒完成时状态",
      module: "进入与准备", wi: "DEV-B00-04",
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

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-474｜免费租车与出发进城（读条 Esc 取消/完成到达）", () => {
  test("RN-1127-0037~0038｜读条1点4秒时取消 / 读条1点5秒完成时状态", async ({ game }, testInfo) => {
    test.setTimeout(720_000);
    const { page } = game;
    saveResult(testInfo);

    let envBefore = null;
    let exitInfo = null;
    let standPick = null;
    const escData = {
      castStart: null, beforeEsc: null, beforeEscT: null, escPanel: null, escClosed: null,
      cancel: null, after: null, canceledBeforeComplete: false, castMidT: null,
    };
    const arrData = {
      castStart: null, lastT: null, completedObserved: false, arrived: null,
      visitBefore: null, identityBefore: null, durSec: CAST_SEC_FALLBACK,
    };

    const faceExit = async () => {
      const ex = exitInfo ?? (await readExitState(page)).exitInter ?? envBefore?.exitInter ?? null;
      if (!ex) return false;
      await faceTarget(page, { x: ex.x, z: ex.z }, { tolerance: 0.12, maxRounds: 2 }).catch(() => null);
      await pollUntil(() => readExitState(page), (s) => Boolean(s?.player && s.player.yaw !== null), { timeoutMs: 900, pollMs: 80, label: "ROW-474-face-exit" }).catch(() => null);
      return true;
    };

    try {
      await test.step("S0 场景、站位与出口菜单前置", async () => {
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
        envBefore = await readExitState(page);
        exitInfo = envBefore.exitInter;
        summary.observed.before = {
          locId: envBefore.locId, identity: envBefore.identity, stats: envBefore.stats,
          exitInter: exitInfo, exitRadius: envBefore.exitRadius, borderExits: envBefore.borderExits,
        };
        await shot(page, testInfo, "00-env.png", "火烈鸟礁场景就绪");
        if (!exitInfo) {
          failAllRows(testInfo, "state", "motel 场景缺少 exit（跨海港口大桥）交互点（state：loc.def.inter 无 exit）");
          throw new Error( "前置未满足： 出口交互点缺失（state）");
        }
        const scan = await findExitStand(page, { exitId: EXIT_ID });
        if (!scan.ok || !scan.pick) {
          failAllRows(testInfo, "input", `找不到出口附近可站立点（input：${scan.reason ?? "no-pick"} trace=${JSON.stringify((scan.trace ?? []).slice(0, 3))}）`);
          throw new Error( `前置未满足： 找不到出口可站立点（input：${scan.reason ?? "no-pick"}）`);
        }
        standPick = scan.pick;
        const tp = await tpToPoint(page, standPick, { tolX: 1.2, tolZ: 1.2, tolY: 1.6 });
        if (!tp.ok) {
          failAllRows(testInfo, "input", `出口站位 TP 失败（input：${tp.reason ?? "tp-rejected"}）`);
          throw new Error( `前置未满足： 出口站位 TP 失败（input：${tp.reason ?? "tp-rejected"}）`);
        }
        await faceExit();
        const menu = await waitExitMenuOption(page, { exitId: EXIT_ID, optionId: EXIT_OPTION, timeoutMs: 10_000 });
        if (!menu.ok) {
          failAllRows(testInfo, "input", `出口世界菜单未出现「前往迈阿密海滨特区」（input：menu=${menu.state?.id ?? "无"} options=${JSON.stringify((menu.state?.options ?? []).map((o) => `${o.id}:${o.targetId ?? ""}`))} 站位=${JSON.stringify(standPick)}）`);
          throw new Error( `前置未满足： 出口世界菜单未就绪（input：${menu.reason ?? "menu-timeout"}）`);
        }
        const sel = await selectExitOption(page, { exitId: EXIT_ID, optionId: EXIT_OPTION });
        if (!sel.ok) {
          failAllRows(testInfo, "input", `滚轮未能选中「前往迈阿密海滨特区」（input：selected=${sel.selectedId ?? "无"} menu=${sel.menuId ?? "无"}）`);
          throw new Error( `前置未满足： 出口菜单选项无法选中（input：selected=${sel.selectedId ?? "none"}）`);
        }
        await shot(page, testInfo, "01-exit-menu.png", "出口菜单已选中前往迈阿密海滨特区");
        summary.observed.menu = { menuId: sel.menuId, selectedId: sel.selectedId, option: sel.option };
        summary.observed.stand = standPick;
        addStep(testInfo, "S0 场景与出口菜单前置", "passed",
          `场景=${envBefore.locId} 出口=${exitInfo.id}(${exitInfo.label ?? "无"}) 交互半径=${scan.pick.radius ?? "无"} 米 站位距离=${standPick.dist} 米(边界余量=${standPick.borderDist}) 菜单=${sel.menuId ?? "无"} 选中=${sel.selectedId ?? "无"}`);
      });

      await test.step("S1 RN-1127-0037 读条约 1.4 秒时按 Esc 取消", async () => {
        if (unmetRows.length) return;
        const before = await readExitState(page);
        escData.before = before;
        const durSec = before.action?.dur ?? CAST_SEC_FALLBACK;
        const interactKey = await readInteractKey(page);
        let castStartWall = null;
        await act(page, async () => {
          let eDown = false;
          let escPressed = false;
          try {
            await page.keyboard.down(interactKey);
            eDown = true;
            const cs = await waitCastStarted(page, { exitId: EXIT_ID, timeoutMs: 5_000 });
            escData.castStart = cs.state;
            if (!cs.ok) return;
            castStartWall = Date.now();
            let shotTaken = false;
            const loopStart = Date.now();
            while (Date.now() - loopStart < 2_600) {
              const s = await readExitState(page);
              if (!s.action || s.action.itId !== EXIT_ID) {
                escData.cancel = { state: s, gone: true, lastT: escData.beforeEscT ?? escData.castMidT, elapsedMs: Date.now() - (castStartWall ?? castStartedAt) };
                break;
              }
              const t = Number(s.action.t);
              if (!shotTaken && t >= 0.85) {
                shotTaken = true;
                escData.castMidT = t;
                await shot(page, testInfo, "02-cast-before-esc.png", "0037 读条约 0.9 秒仍在进行").catch((err) => log("读条截图失败", String(err?.message ?? err).slice(0, 120)));
              }
              if (t >= 1.32 && t < durSec - 0.06) {
                escData.beforeEsc = s;
                escData.beforeEscT = t;
                await page.keyboard.press("Escape").catch(() => undefined);
                escPressed = true;
                break;
              }
              if (t >= durSec - 0.02) break;
              await page.waitForTimeout(35);
            }
            if (escPressed) {
              const gone = await pollUntil(async () => ({ state: await readExitState(page), esc: await readEscMenuState(page) }),
                (x) => Boolean(x.state && x.state.action === null),
                { timeoutMs: 1_800, pollMs: 40, label: "ROW-474-0037-esc-cancel" });
              const escNow = await readEscMenuState(page);
              escData.escPanel = escNow;
              escData.cancel = {
                state: gone.last?.state ?? await readExitState(page),
                gone: gone.ok,
                lastT: escData.beforeEscT,
                elapsedMs: Date.now() - (castStartWall ?? castStartedAt),
                escAtCancel: escNow,
              };
            }
          } finally {
            if (eDown) await page.keyboard.up(interactKey).catch(() => undefined);
          }
        }, { aliveProbe: false, allowPromptMenu: true, reason: "ROW-474-0037-hold-cast", testInfo });

        if (!escData.escPanel) escData.escPanel = await readEscMenuState(page);
        await shot(page, testInfo, "03-esc-canceled.png", "0037 按 Esc 后：读条取消且系统面板打开");
        escData.escClosed = await closeEscMenu(page);
        // 等待越过原定 1.5 秒完成时刻（从读条实际启动时刻计；轮询读取产品状态）
        const startWall = castStartWall ?? castStartedAt;
        await pollUntil(() => readExitState(page), () => (Date.now() - startWall) >= durSec * 1000 + 450, { timeoutMs: 2_200, pollMs: 150, label: "ROW-474-0037-post-complete-window" }).catch(() => null);
        await shot(page, testInfo, "04-after-cancel-still-motel.png", "0037 越窗后仍在火烈鸟礁");
        const after = await readExitState(page);
        escData.after = after;
        escData.canceledBeforeComplete = Boolean(
          escData.castStart?.action?.itId === EXIT_ID
          && escData.beforeEscT !== null && escData.beforeEscT < durSec - 0.03
          && escData.cancel?.gone === true
          && escData.escPanel?.open === true
          && after?.hasLoc && after.locId === SCENE_ID && after.action === null && !after.loadingVisible
          && (after.stats?.visit_city ?? null) === (before.stats?.visit_city ?? null),
        );
        summary.observed.escCancel = {
          durSec, castStart: escData.castStart?.action ?? null,
          beforeEscT: escData.beforeEscT, cancel: escData.cancel ? { gone: escData.cancel.gone, lastT: escData.cancel.lastT, elapsedMs: escData.cancel.elapsedMs, action: escData.cancel.state?.action ?? null, locId: escData.cancel.state?.locId ?? null } : null,
          escPanel: escData.escPanel, escClosed: escData.escClosed,
          after: { locId: after.locId, visitCity: after.stats?.visit_city, loadingVisible: after.loadingVisible, action: after.action, panels: after.panels },
          canceledBeforeComplete: escData.canceledBeforeComplete,
        };
        summary.rows[ROW_CANCEL] = {
          status: "executed",
          castStarted: escData.castStart?.action?.itId === EXIT_ID,
          escAtT: escData.beforeEscT, canceledBeforeComplete: escData.canceledBeforeComplete,
          escPanelOpen: escData.escPanel?.open === true, escClosed: escData.escClosed?.ok === true,
          afterLocId: after?.locId ?? null, visitCityBefore: before?.stats?.visit_city ?? null, visitCityAfter: after?.stats?.visit_city ?? null,
          loadingVisible: after?.loadingVisible ?? null,
        };
        saveResult(testInfo);
        addStep(testInfo, "S1 0037 Esc 取消读条", escData.canceledBeforeComplete ? "passed" : "failed",
          `读条启动=${escData.castStart?.action?.itId === EXIT_ID ? "是" : "否"} 时长=${durSec} 秒 按Esc时t=${escData.beforeEscT ?? "无"} 取消观测=${escData.cancel?.gone ? "是" : "否"} Esc面板打开=${escData.escPanel?.open ? "是" : "否"} 面板关闭方式=${escData.escClosed?.via ?? "无"} 原完成时刻后场景=${after?.locId ?? "无"} 进城统计=${before?.stats?.visit_city ?? "无"}→${after?.stats?.visit_city ?? "无"} 加载页可见=${after?.loadingVisible ? "是" : "否"}`);
      });

      await test.step("S2 RN-1127-0038 读条 1.5 秒完成时状态", async () => {
        if (unmetRows.includes(ROW_DONE)) return;
        // 若上一行异常导致已离场/在加载，先归一回到 motel
        let st = await readExitState(page);
        if (!(st.hasLoc && st.locId === SCENE_ID && st.player)) {
          const back = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-474-reset-mot", testInfo }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          summary.resetMotel = { ok: back.ok, reason: back.reason ?? null, scene: back.scene?.how ?? null };
          if (!back.ok) {
            markRowFailed(testInfo, ROW_DONE, "scene", `0038 前回到火烈鸟礁失败（scene：${back.reason ?? "unknown"}）`);
            return;
          }
          await closeIntro(page);
          const ub2 = await ensureInput(page, { timeoutMs: 4_000 });
          if (!ub2.ok) {
            markRowFailed(testInfo, ROW_DONE, "input", `回到火烈鸟礁后输入被阻塞（input：${ub2.reason ?? ub2.overlay?.state ?? "unknown"}）`);
            return;
          }
          exitInfo = (await readExitState(page)).exitInter ?? exitInfo;
          // 若上一行停在别处，重新站位到出口
          const scan2 = await findExitStand(page, { exitId: EXIT_ID });
          if (!scan2.ok || !scan2.pick) {
            markRowFailed(testInfo, ROW_DONE, "input", `0038 出口可站立点缺失（input：${scan2.reason ?? "no-pick"}）`);
            return;
          }
          const tp2 = await tpToPoint(page, scan2.pick, { tolX: 1.2, tolZ: 1.2, tolY: 1.6 });
          if (!tp2.ok) {
            markRowFailed(testInfo, ROW_DONE, "input", `0038 出口站位 TP 失败（input：${tp2.reason ?? "tp-rejected"}）`);
            return;
          }
          standPick = scan2.pick;
          await faceExit();
        }
        let menu = await waitExitMenuOption(page, { exitId: EXIT_ID, optionId: EXIT_OPTION, timeoutMs: 8_000 });
        if (!menu.ok) {
          // 可能仍在面向/交互同步，重试一次面朝
          await faceExit();
          menu = await waitExitMenuOption(page, { exitId: EXIT_ID, optionId: EXIT_OPTION, timeoutMs: 4_000 });
        }
        if (!menu.ok) {
          markRowFailed(testInfo, ROW_DONE, "input", `0038 出口世界菜单未出现「前往迈阿密海滨特区」（input：menu=${menu.state?.id ?? "无"} options=${JSON.stringify((menu.state?.options ?? []).map((o) => `${o.id}:${o.targetId ?? ""}`))}）`);
          return;
        }
        const sel = await selectExitOption(page, { exitId: EXIT_ID, optionId: EXIT_OPTION });
        if (!sel.ok) {
          markRowFailed(testInfo, ROW_DONE, "input", `0038 滚轮未能选中「前往迈阿密海滨特区」（input：selected=${sel.selectedId ?? "无"} menu=${sel.menuId ?? "无"}）`);
          return;
        }
        const before2 = await readExitState(page);
        arrData.visitBefore = before2.stats?.visit_city ?? null;
        arrData.identityBefore = before2.identity ?? null;
        arrData.durSec = before2.action?.dur ?? CAST_SEC_FALLBACK;
        const interactKey = await readInteractKey(page);
        const castStartedAt = Date.now();
        await act(page, async () => {
          let eDown = false;
          try {
            await page.keyboard.down(interactKey);
            eDown = true;
            const cs = await waitCastStarted(page, { exitId: EXIT_ID, timeoutMs: 5_000 });
            arrData.castStart = cs.state;
            if (!cs.ok) return;
            let shotTaken = false;
            let lastT = null;
            const loopStart = Date.now();
            while (Date.now() - loopStart < 3_200) {
              const s = await readExitState(page);
              if (s.action && s.action.itId === EXIT_ID) {
                lastT = Number(s.action.t);
                if (!shotTaken && lastT >= 0.78) {
                  shotTaken = true;
                  await shot(page, testInfo, "05-cast-completing.png", "0038 读条进行中（接近完成）").catch((err) => log("读条截图失败", String(err?.message ?? err).slice(0, 120)));
                }
                if (lastT >= s.action.dur - 0.01) { /* 等动作完成帧 */ }
              } else if (lastT !== null || s.action === null) {
                arrData.lastT = lastT;
                arrData.completedObserved = true;
                break;
              }
              await page.waitForTimeout(40);
            }
            arrData.lastT = lastT;
          } finally {
            if (eDown) await page.keyboard.up(interactKey).catch(() => undefined);
          }
        }, { aliveProbe: false, allowPromptMenu: true, reason: "ROW-474-0038-hold-cast", testInfo });

        const arrivedWait = await waitForLocId(page, "roam", { timeoutMs: 120_000, pollMs: 500 });
        if (arrivedWait.ok) {
          await pollUntil(() => readExitState(page),
            (s) => Boolean(s?.hasLoc && s.locId === "roam" && s.player && !s.loadingVisible),
            { timeoutMs: 40_000, pollMs: 400, label: "ROW-474-0038-arrive-ready" }).catch(() => null);
          await waitPendingClear(page, { testInfo, reason: "ROW-474-0038-arrive" }).catch(() => null);
        }
        const arrived = arrivedWait.state ?? await readExitState(page);
        arrData.arrived = arrived;
        const completed = Boolean(
          arrData.castStart?.action?.itId === EXIT_ID
          && (arrived?.locId === "roam" || (arrData.lastT !== null && arrData.lastT >= arrData.durSec - 0.15)),
        );
        arrData.completedObserved = completed;
        if (arrivedWait.ok) await shot(page, testInfo, "06-arrived-roam.png", "0038 读条完成加载后到达迈阿密海滨特区");
        summary.observed.complete = {
          durSec: arrData.durSec, castStart: arrData.castStart?.action ?? null,
          lastT: arrData.lastT, completedObserved: completed, arrivedMs: arrivedWait.ms ?? null,
          arrived: arrived ? { locId: arrived.locId, identity: arrived.identity, loadingVisible: arrived.loadingVisible, stats: arrived.stats, guideDone: arrived.guideDone, panels: arrived.panels } : null,
          visitBefore: arrData.visitBefore, identityBefore: arrData.identityBefore,
        };
        summary.rows[ROW_DONE] = {
          status: "executed", castStarted: arrData.castStart?.action?.itId === EXIT_ID,
          lastT: arrData.lastT, completedObserved: completed,
          arrivedLoc: arrived?.locId ?? null, arrivedIdentity: arrived?.identity ?? null,
          loadingVisible: arrived?.loadingVisible ?? null,
          visitCityBefore: arrData.visitBefore, visitCityAfter: arrived?.stats?.visit_city ?? null,
        };
        saveResult(testInfo);
        addStep(testInfo, "S2 0038 读条完成到达", completed && arrivedWait.ok ? "passed" : "failed",
          `读条启动=${arrData.castStart?.action?.itId === EXIT_ID ? "是" : "否"} 时长=${arrData.durSec} 秒 最后读条t=${arrData.lastT ?? "无"} 完成判定=${completed ? "是" : "否"} 到达场景=${arrived?.locId ?? "无"} 身份=${arrived?.identity ?? "无"} 加载页可见=${arrived?.loadingVisible ? "是" : "否"} 到达耗时=${arrivedWait.ms ?? "无"} 毫秒 进城统计=${arrData.visitBefore ?? "无"}→${arrived?.stats?.visit_city ?? "无"}`);
      });
    } finally {
      try {
        await closeResidualPanels(page).catch(() => undefined);
        if (!page.isClosed()) {
          const cur = await readExitState(page);
          if (cur.hasLoc && cur.locId && cur.locId !== SCENE_ID) {
            const back = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-474-cleanup", testInfo }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
            summary.cleanupReturn = { ok: back.ok, reason: back.reason ?? null, from: cur.locId };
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
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常 ${badShots.length} 张；收尾回火烈鸟礁=${summary.cleanupReturn?.ok ?? "无需/无"}`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    expect(unmetRows, `全部业务行应已执行（unmetRows=${JSON.stringify(unmetRows)}）`).toEqual([]);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]);

    // RN-1127-0037：读条 1.4 秒时按 Esc 取消
    expect(escData.castStart?.action?.itId ?? null, "按 Esc 前应已启动 exit_w 的 1.5s 读条").toBe(EXIT_ID); // A1
    expect(Math.abs(Number(escData.beforeEscT ?? 0) - 1.4), `按 Esc 时读条应约在 1.4 秒（实际=${escData.beforeEscT ?? "无"}）`).toBeLessThan(0.2); // A2
    expect(Number(escData.beforeEscT ?? 99) < Number(escData.castStart?.action?.dur ?? CAST_SEC_FALLBACK) - 0.02, `按 Esc 时读条应尚未完成（t=${escData.beforeEscT ?? "无"}）`).toBe(true); // A3
    expect(Boolean(escData.canceledBeforeComplete), `按 Esc 后读条应在完成前中断（最后t=${escData.beforeEscT ?? "无"}，场景=${escData.after?.locId ?? "无"}）`).toBe(true); // A4
    expect(Boolean(escData.escPanel?.open), "按 Esc 应打开系统/Esc 菜单面板（产品 Escape 语义）").toBe(true); // A5
    expect(Boolean(escData.escClosed?.ok), "Esc 取消后系统面板应可关闭（Esc 或面板 API 兜底）").toBe(true); // A6
    expect(escData.after?.locId ?? null, "读条中断后原完成时刻仍应停在火烈鸟礁（locId=motel）").toBe(SCENE_ID); // A7
    expect(escData.after?.stats?.visit_city ?? null, "读条中断后不应进入迈阿密（visit_city 与读条前一致）").toBe(escData.before?.stats?.visit_city ?? null); // A8
    expect(Boolean(escData.after?.loadingVisible), "读条中断后不应进入加载（loading 不可见）").toBe(false); // A9

    // RN-1127-0038：读条 1.5 秒完成时状态
    expect(arrData.castStart?.action?.itId ?? null, "0038 应已启动 exit_w 的 1.5s 读条").toBe(EXIT_ID); // A10
    expect(Boolean(arrData.completedObserved), `读条应完成（最后t=${arrData.lastT ?? "无"}，到达=${arrData.arrived?.locId ?? "无"}）`).toBe(true); // A11
    expect(arrData.arrived?.locId ?? null, "读条完成后场景应切换为迈阿密海滨特区（locId=roam）").toBe("roam"); // A12
    expect(arrData.arrived?.identity ?? null, "到达迈阿密应为普通游客身份（identity=civilian）").toBe("civilian"); // A13
    expect(Boolean(arrData.arrived?.loadingVisible), "到达后不应停留半加载画面（loading 不可见）").toBe(false); // A14

    // 证据清单
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A15
  });
});
