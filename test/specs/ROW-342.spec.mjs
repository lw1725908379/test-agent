/**
 * ROW-342 RN-1127-0166~0168｜撤离后场景切到火烈鸟礁 / 撤离后回到火烈鸟礁具体落点 / 驾车到撤离点可离开
 * 一句话目的：在迈阿密海滨特区（roam）验证①驾车到城市撤离区（exit_west/east）出现撤离交互（载具菜单附加 exit 选项），按 E 读条离开并成功回到火烈鸟礁（0168）；②步行在城市撤离区打开「撤离区」菜单选择「离开」，读条/加载开始并结束，场景切换为火烈鸟礁（0166）；③到达火烈鸟礁落在准备区可真实自由移动（0167）。「撤离回火烈鸟礁」为引导步骤标题（guide.ts:247-251），仅按源码记录 info 不硬判。
 *
 * 设计原则（rn-spec-batch-upgrade / G6 节点化）：
 *   - 单 test 一次前置 / 三行块：S0 initTestEnv(roam,{force:true,ensureOnFoot:true})；S1 驾车撤离（0168，GM 刷 rental+真实上车 setup）→ S2 重新进城（enterScene roam）→ S3 步行撤离（0166+0167 共用一次真实撤离）→ S4 落点自由移动；
 *   - 每行独立 data-precondition skip（scene/state/input），末尾 skippedRows=[] 守卫、rows.*.status=executed；
 *   - 动态不写死坐标/出口：pickCityExit 运行时枚举 kind=exit（优先 exit_west→exit_east）；findExitStand/findCarSpawnStandNearExit 按 defaultInteractRadius/def.borderExits/grid 扫站位；tpToPoint 仅作站位 setup（summary.gm 记录）；
 *   - 菜单/选项读产品 __loop.input.interaction（readWorldMenuState）：步行 title 含「撤离区」option id=use text 含「离开」非 blocked；驾车载具菜单附加 targetId=exitId 的同项（menu.ts:102-107）；真实滚轮 selector 校验 selectedIndex；
 *   - 读条/加载观测：guard.act(allowPromptMenu:true,aliveProbe:false) 内按住交互键；holdCityExitAndObserve 轮询 action{itId,t,dur}/loadingVisible + page framenavigated 计数；到达 motel 需 loading 隐藏 + waitPendingClear；
 *   - 到达落点：readMotelLanding（locKind=motel、safe zone、玩家坐标） + probeFreeMove（4 向真实按 W 450ms，>0.3m 即可自由移动，不写死落点）；
 *   - 不可逆：两次真实离开城市（驾车/步行）会切场景与更新 guide stats；失败即停不重放消耗；收尾仅下车/关面板，不再跨图。
 *   - 证据成对 >1KB：00-env、01-drive-city-exit-menu、02-drive-arrived-motel、03-reenter-roam、04-walk-city-exit-menu、05-walk-cast、06-walk-arrived-motel、07-motel-free-move、08-restored；result.json 增量中文 steps/shots、[chain] ISO。
 *
 * 节点表（G6：每节点 20–60s 可独立重跑；不可逆节点失败即停）：
 *   N0-env：initTestEnv(roam)+closeIntro+ensureInput+closePanels（00-env.png）
 *   N1-drive-menu：pickCityExit→findCarSpawnStandNearExit/findExitStand→TP→gmCall spawnVehicle(rental)→真实菜单 enter+E（失败 boardVehicleByCommand）→faceTarget(exit)→等驾车世界菜单 exit 项（01-drive-city-exit-menu.png）
 *   N2-drive-evac（0168，不可逆）：滚轮选中 use→真实按住 E 读条→loading/nav 观测→到达 motel（02-drive-arrived-motel.png）
 *   N3-reenter：enterScene(roam,{force:true})+waitPendingClear（03-reenter-roam.png）
 *   N4-walk-menu：pickCityExit→findExitStand→TP→faceTarget→等「撤离区」菜单（04-walk-city-exit-menu.png）
 *   N5-walk-evac（0166，不可逆）：选中 use→按住 E 读条（中段 05-walk-cast.png）→loading/nav 观测→到达 motel（06-walk-arrived-motel.png）
 *   N6-landing（0167）：readMotelLanding + probeFreeMove 4 向 W（07-motel-free-move.png）
 *   Z-cleanup：exitVehicleAndClose/closePanels（08-restored.png）
 *
 * 产品源码映射（D:/codes/redname @ e33eb722bb，只读）：
 *   - cityMaps.ts:58-73 MIAMI_EXITS（exit_west/exit_east）；miami-base.ts:608-622 注册 exit inter 与 borderExits；
 *   - drops.ts:852-889 exit 菜单（city title「撤离区」，option use text「离开」/「徒步离开（车内N件物资将掉落原地）」，hold 1.5s；exitRefusal）；
 *   - location.ts:5206-5253 leaveExit → game.leave("exit")；realmScene.ts:1295-1300 `d.scene==="city" && next.destination==="tavern"` → pageHop 到 tavern（火烈鸟礁 locId=motel）；
 *   - guide.ts:247-251 return_motel title「撤离回火烈鸟礁」；:748-777 projectTransferGuide/locEnter（returnReady/return_motel 统计）；
 *   - menu.ts:102-107 驾驶位世界菜单附加 exit 选项 targetId；tools.ts:386-401 gmSpawnVehicle；garage.ts:1444-1520 驾车离城带车/步行收回车辆；
 *   - main.ts:1557,1663-1675 loading-screen 显示/隐藏。
 *
 * 前置 / skip 条件（data-precondition）：
 *   - scene：initTestEnv(roam)/enterScene(roam) 失败/场景未就绪、到达 motel 失败（环境/场景）
 *   - state：pickCityExit 无城市 exit、findExitStand/findCarSpawnStandNearExit 无合法点、GM 刷车未生成 rental、驾车菜单无 exit 选项（state：车辆/exit 站位）
 *   - input：ensureInput 失败、世界菜单未出现/滚轮选不中「离开」、读条未启动、到达后全向移动受阻（input）
 *
 * 证据清单：00-env.png、01-drive-city-exit-menu.png、02-drive-arrived-motel.png、03-reenter-roam.png、04-walk-city-exit-menu.png、05-walk-cast.png、06-walk-arrived-motel.png、07-motel-free-move.png、08-restored.png
 * 预期耗时：约 5–8 分钟（roam init 60–120s；驾车撤离跨图 40–80s；重进城 40–80s；步行撤离+到达+移动 30–60s；test.setTimeout 1200s）。
 * 业务流（单 test，一次前置）：按上「节点表（G6）」执行 N0-env → N1-drive-menu（驾车撤离 0168）→ S2 enterScene(roam) 重进城 → S3 步行撤离+到达+移动 → Z-cleanup。
 * 断言顺序：S0 前置 → S1 驾车撤离/到达 motel → S2 enterScene(roam) 重进城 → S3 步行撤离/到达/可移动 → finally 收尾/截图 → skippedRows 非空 test.skip → 证据完整性 → 已执行行硬断言（A1–A*）→ skippedRows===[]。
 * 资源预算：GM 仅 setup 一辆 rental（gmCall spawnVehicle，运行时实体）；两次真实跨图离开城市为产品一次性状态（失败即停不重放消耗）；无 GM 资金/物品；收尾下车/关面板、不再跨图；不改 lane/账号/共享房。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { enterScene } from "../flows/scene.mjs";
import { waitPendingClear } from "../flows/pending.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { closePanels, readIdentityState } from "../flows/identity.mjs";
import { faceTarget } from "../flows/stand.mjs";
import {
  pickCityExit, readCityExitState, prepareDriveToCityExit, prepareWalkToCityExit,
  waitCityExitMenu, selectCityExitUse, holdCityExitAndObserve, probeFreeMove,
  readMotelLanding, exitVehicleAndClose,
} from "../flows/g6-dev-g6-02.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";

const CASE_ID = "ROW-342";
const ROW_DRIVE = "RN-1127-0168";
const ROW_SCENE = "RN-1127-0166";
const ROW_LAND = "RN-1127-0167";
const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-G6-02", rows: {}, observed: {}, gm: [],
  legacyCsvDiff: {
    exitTitle: "CSV 0166 写撤离后「显示撤离回火烈鸟礁」；当前源码该文案是引导步骤 return_motel 的标题（guide.ts:247-251），仅当引导进行到该步且 returnReady 才在任务/HUD 显示；实际以 locId=motel 场景切换为准，文案存在性只记 info。",
    exitMenu: "城市侧 exit 菜单（drops.ts:852-889）title 固定「撤离区」，唯一选项 id=use text「离开」（车内有自有车遗留物资时为「徒步离开（车内 N 件物资将掉落原地）」）；与 CSV「选择离开」一致。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0166~0168｜撤离后场景切到火烈鸟礁 / 撤离后回到火烈鸟礁具体落点 / 驾车到撤离点可离开",
      module: "搜刮与收益",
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
    await page.waitForTimeout(300);
  }
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  shots.push({ name, label, path: file, size });
  log("shot", name, `${size}B`, file);
  await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return file;
};
const skipRow = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "skipped", kind, reason };
  if (!skippedRows.includes(id)) skippedRows.push(id);
  addStep(testInfo, `${id} 跳过`, "skipped", `data-precondition(${kind}): ${reason}`);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-342｜城市撤离与返回火烈鸟礁（步行/驾车）", () => {
  test("RN-1127-0166~0168｜撤离后场景切到火烈鸟礁 / 撤离后回到火烈鸟礁具体落点 / 驾车到撤离点可离开", async ({ game }, testInfo) => {
    test.setTimeout(1_200_000);
    const { page } = game;
    saveResult(testInfo);
    const obs = {
      init: null, exitPick: null, drive: { pick: null, prep: null, menu: null, sel: null, evac: null },
      reenter: null, walk: { pick: null, prep: null, menu: null, sel: null, evac: null },
      landing: null, freeMove: null, cleanup: null,
    };
    summary.observed = obs;
    try {
      await test.step("S0 迈阿密城内环境与输入前置", async () => {
        const init = await initTestEnv(page, "roam", { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
        obs.init = { ok: init.ok, scene: init.scene?.how ?? null, sceneMs: init.scene?.ms ?? null, reason: init.reason ?? null };
        addStep(testInfo, "S0 环境初始化", init.ok ? "passed" : "failed", `进入迈阿密成功=${init.ok ? "是" : "否"}；方式=${obs.init.scene ?? "无"}；原因=${obs.init.reason ?? "无"}`);
        if (!init.ok) {
          for (const id of [ROW_DRIVE, ROW_SCENE, ROW_LAND]) skipRow(testInfo, id, "scene", `initTestEnv(roam) 失败（${init.reason ?? "unknown"}）`);
          await attachSteps(testInfo);
          throw new Error( `data-precondition: 环境初始化失败（scene：${init.reason ?? "unknown"}）`);
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 4_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        addStep(testInfo, "S0 输入可用", ub.ok ? "passed" : "failed", `输入可用=${ub.ok ? "是" : "否"}；原因=${ub.reason ?? "无"}`);
        if (!ub.ok) {
          for (const id of [ROW_DRIVE, ROW_SCENE, ROW_LAND]) skipRow(testInfo, id, "input", `ensureInput 失败（${ub.reason ?? "unknown"}）`);
          await attachSteps(testInfo);
          throw new Error( `data-precondition: 输入被阻塞（input：${ub.reason ?? "unknown"}）`);
        }
        await closePanels(page).catch(() => undefined);
        await shot(page, testInfo, "00-env.png", "迈阿密城内环境就绪");
      });

      await test.step("S1 RN-1127-0168 驾车到城市撤离点按 E 离开", async () => {
        if (skippedRows.includes(ROW_DRIVE)) return;
        const pick = await pickCityExit(page);
        obs.exitPick = pick.ok ? { ok: true, picked: pick.picked, exits: pick.exits, radius: pick.radius, borderExits: (pick.borderExits ?? []).slice(0, 4) } : { ok: false, reason: pick.reason };
        if (!pick.ok || !pick.picked) {
          skipRow(testInfo, ROW_DRIVE, "state", `未找到城市撤离区 exit 交互（${pick.reason ?? "unknown"}）`);
          return;
        }
        const exitId = pick.picked.id;
        obs.drive.pick = pick.picked;
        const prep = await prepareDriveToCityExit(page, { testInfo, exitId, reason: "ROW-342-0168" }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 140), tried: [] }));
        summary.gm.push({ action: "TP 站位+gmCall(spawnVehicle,rental) setup 0168 (setup)", ok: prep.spawn ? prep.spawn.ok !== false : false, stage: prep.stage ?? null, reason: prep.reason ?? null, exitId, stand: prep.standPick ?? null, board: prep.board?.via ?? null, tried: prep.tried ?? [] });
        obs.drive.prep = { ok: prep.ok, stage: prep.stage ?? null, reason: prep.reason ?? null, stand: prep.standPick ?? null, board: prep.board ?? null, riding: prep.riding ?? null, near: prep.nearState?.nearest ?? null, tried: prep.tried ?? [] };
        if (!prep.ok) {
          const kind = ["scan", "tp", "spawn", "car-appear"].includes(String(prep.stage)) ? "state" : "input";
          skipRow(testInfo, ROW_DRIVE, kind, `驾车到城市撤离点前置未就绪（${prep.stage ?? "?"}:${prep.reason ?? "unknown"}）`);
          return;
        }
        let menu = await waitCityExitMenu(page, { exitId, inCar: true, timeoutMs: 8_000 });
        if (!menu.ok) {
          const st = await readCityExitState(page, { exitId });
          if (st?.exit) {
            await faceTarget(page, { x: st.exit.x, z: st.exit.z }, { tolerance: 0.12, maxRounds: 2 }).catch(() => null);
            await page.waitForTimeout(350).catch(() => undefined);
            menu = await waitCityExitMenu(page, { exitId, inCar: true, timeoutMs: 4_000 });
          }
        }
        obs.drive.menu = { ok: menu.ok, ms: menu.ms ?? null, reason: menu.reason ?? null, analysis: menu.analysis };
        await shot(page, testInfo, "01-drive-city-exit-menu.png", "驾车在城市撤离区出现交互提示（载具菜单附 exit 项）");
        addStep(testInfo, "S1 驾车撤离区菜单", menu.ok ? "passed" : "failed",
          `出口=${exitId}；车内=${obs.drive.prep.riding ? "是" : "否"}；上车方式=${prep.board?.via ?? "无"}；菜单打开=${menu.analysis?.open ? "是" : "否"}；标题=${menu.analysis?.title ?? "无"}；选项=${(menu.analysis?.options ?? []).map((o) => `${o.id}:${o.text}${o.targetId ? `→${o.targetId}` : ""}${o.blocked ? "(禁)" : ""}`).join("、") || "无"}；离开可用=${menu.analysis?.exitReady ? "是" : "否"}；原因=${menu.reason ?? "无"}`);
        if (!menu.ok) {
          skipRow(testInfo, ROW_DRIVE, "input", `驾车城市撤离菜单未出现可用「离开」（${menu.reason ?? "menu-not-ready"}；menu=${menu.analysis?.menuId ?? "无"} options=${JSON.stringify(menu.analysis?.options ?? [])}）`);
          return;
        }
        const sel = await selectCityExitUse(page, { exitId, inCar: true });
        obs.drive.sel = { ok: sel.ok, reason: sel.reason ?? null, selectedIndex: sel.selectedIndex ?? null, option: sel.option ?? null };
        if (!sel.ok) {
          skipRow(testInfo, ROW_DRIVE, "input", `滚轮未能选中撤离「离开」选项（${sel.reason ?? "select-failed"}）`);
          return;
        }
        const evac = await holdCityExitAndObserve(page, { exitId, testInfo, reason: "ROW-342-0168-evac", timeoutMs: 12_000 });
        obs.drive.evac = {
          ok: evac.ok, reason: evac.reason ?? null,
          castStarted: evac.castStarted, castDuration: evac.castDuration, lastT: evac.lastT, castCompleted: evac.castCompleted,
          loadingSeen: evac.loadingSeen, loadingSamples: evac.loadingSamples, navCount: evac.navCount, navUrls: evac.navUrls,
          transitionObserved: evac.transitionObserved, actionSamples: evac.actionSamples, before: evac.before, arrival: evac.arrival, after: evac.after,
        };
        if (!page.isClosed() && evac.after?.locId === "motel") await shot(page, testInfo, "02-drive-arrived-motel.png", "驾车撤离到达火烈鸟礁");
        addStep(testInfo, "S1 驾车撤离读条与到达", evac.ok ? "passed" : "failed",
          `读条启动=${evac.castStarted ? "是" : "否"}；时长=${evac.castDuration ?? "无"}；最后t=${evac.lastT ?? "无"}；加载开始=${evac.transitionObserved ? "是" : "否"}（loading=${evac.loadingSeen ? "是" : "否"} 导航=${evac.navCount ?? 0}次）；到达场景=${evac.after?.locId ?? "无"}；加载隐藏=${evac.after?.loadingVisible === false ? "是" : "否"}；到达耗时毫秒=${evac.arrival?.ms ?? "无"}；原因=${evac.reason ?? "无"}`);
        summary.rows[ROW_DRIVE] = {
          status: "executed",
          exitId, menu: menu.analysis, selection: obs.drive.sel,
          castStarted: evac.castStarted, castDuration: evac.castDuration, transitionObserved: evac.transitionObserved,
          loadingSeen: evac.loadingSeen, navCount: evac.navCount, arrivedLoc: evac.after?.locId ?? null,
          loadingVisibleAfter: evac.after?.loadingVisible ?? null, arrivalMs: evac.arrival?.ms ?? null,
          inCarAfter: evac.after?.player?.inCar ?? null, evacTitleSeen: evac.after?.evacTitleSeen === true,
          cleanup: "驾车撤离后车辆随行至 motel（garage.ts partLocation cityReturn）；收尾长按 E 下车归一",
        };
        saveResult(testInfo);
      });

      await test.step("S2 重新进城（为步行撤离准备 roam）", async () => {
        let cur = await readCityExitState(page);
        if (cur?.locId === "roam" && cur.player && !cur.player.inCar) {
          obs.reenter = { ok: true, how: "already", ms: 0 };
        } else {
          // 若上一段在 motel 车内则先下车，避免 enterScene 场景切换带车残留
          if (cur?.player?.inCar) await exitVehicleAndClose(page, { testInfo, reason: "ROW-342-reenter-unboard" }).catch(() => undefined);
          const t0 = Date.now();
          const re = await enterScene(page, "roam", { force: true, why: "ROW-342-reenter", testInfo }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
          const pend = re.ok ? await waitPendingClear(page, { testInfo, reason: "ROW-342-reenter" }).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 100) })) : null;
          const st = await readCityExitState(page);
          obs.reenter = { ok: Boolean(re.ok && st?.locId === "roam"), how: re.how ?? null, ms: Date.now() - t0, sceneMs: re.ms ?? null, travelMs: re.travel?.ms ?? null, pendingOk: pend?.ok ?? null, locId: st?.locId ?? null, identity: st?.identity ?? null, reason: re.reason ?? null };
        }
        await closeIntro(page).catch(() => undefined);
        const ub = await ensureInput(page, { timeoutMs: 4_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
        obs.reenter.inputOk = ub.ok === true;
        if (obs.reenter.ok && !page.isClosed()) await shot(page, testInfo, "03-reenter-roam.png", "重新进入迈阿密海滨特区（步行）");
        addStep(testInfo, "S2 重新进城", obs.reenter.ok ? "passed" : "failed",
          `进城成功=${obs.reenter.ok ? "是" : "否"}；方式=${obs.reenter.how ?? "无"}；场景=${obs.reenter.locId ?? "无"}；耗时毫秒=${obs.reenter.ms ?? "无"}；输入可用=${ub.ok ? "是" : "否"}；原因=${obs.reenter.reason ?? "无"}`);
        if (!obs.reenter.ok) {
          skipRow(testInfo, ROW_SCENE, "scene", `重新进入 roam 失败（${obs.reenter.reason ?? "unknown"}）`);
          skipRow(testInfo, ROW_LAND, "scene", `重新进入 roam 失败（${obs.reenter.reason ?? "unknown"}）`);
        }
      });

      await test.step("S3 RN-1127-0166/0167 步行到城市撤离点离开并到达落点", async () => {
        if (skippedRows.includes(ROW_SCENE) || skippedRows.includes(ROW_LAND)) return;
        const pick = await pickCityExit(page);
        obs.walk.pick = pick.ok ? { ok: true, picked: pick.picked, exits: pick.exits, radius: pick.radius } : { ok: false, reason: pick.reason };
        if (!pick.ok || !pick.picked) {
          skipRow(testInfo, ROW_SCENE, "state", `未找到城市撤离区 exit 交互（${pick.reason ?? "unknown"}）`);
          skipRow(testInfo, ROW_LAND, "state", `未找到城市撤离区 exit 交互（${pick.reason ?? "unknown"}）`);
          return;
        }
        const exitId = pick.picked.id;
        const prep = await prepareWalkToCityExit(page, { testInfo, exitId, reason: "ROW-342-walk" }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 140) }));
        if (prep.ok) summary.gm.push({ action: "TP 站位(setup walk city exit)", exitId, point: prep.stand, ok: true });
        obs.walk.prep = { ok: prep.ok, stage: prep.stage ?? null, reason: prep.reason ?? null, stand: prep.stand ?? null, radius: prep.radius ?? null, exit: prep.exit ?? null };
        if (!prep.ok) {
          const kind = prep.stage === "stand" || prep.stage === "exit-inter" ? "state" : "input";
          skipRow(testInfo, ROW_SCENE, kind, `步行城市撤离站位未就绪（${prep.stage ?? "?"}:${prep.reason ?? "unknown"}）`);
          skipRow(testInfo, ROW_LAND, kind, `步行城市撤离站位未就绪（${prep.stage ?? "?"}:${prep.reason ?? "unknown"}）`);
          return;
        }
        let menu = await waitCityExitMenu(page, { exitId, inCar: false, timeoutMs: 8_000 });
        if (!menu.ok) {
          const st = await readCityExitState(page, { exitId });
          if (st?.exit) {
            await faceTarget(page, { x: st.exit.x, z: st.exit.z }, { tolerance: 0.12, maxRounds: 2 }).catch(() => null);
            await page.waitForTimeout(300).catch(() => undefined);
            menu = await waitCityExitMenu(page, { exitId, inCar: false, timeoutMs: 4_000 });
          }
        }
        obs.walk.menu = { ok: menu.ok, ms: menu.ms ?? null, reason: menu.reason ?? null, analysis: menu.analysis };
        await shot(page, testInfo, "04-walk-city-exit-menu.png", "步行在城市撤离区打开撤离区菜单");
        addStep(testInfo, "S3 步行撤离区菜单", menu.ok ? "passed" : "failed",
          `出口=${exitId}(${pick.picked.label ?? "无"})；菜单打开=${menu.analysis?.open ? "是" : "否"}；标题=${menu.analysis?.title ?? "无"}；选项=${(menu.analysis?.options ?? []).map((o) => `${o.id}:${o.text}${o.blocked ? "(禁)" : ""}`).join("、") || "无"}；离开可用=${menu.analysis?.exitReady ? "是" : "否"}；原因=${menu.reason ?? "无"}`);
        if (!menu.ok) {
          skipRow(testInfo, ROW_SCENE, "input", `步行城市撤离菜单未出现可用「离开」（${menu.reason ?? "menu-not-ready"}；menu=${menu.analysis?.menuId ?? "无"} title=${menu.analysis?.title ?? "无"} options=${JSON.stringify(menu.analysis?.options ?? [])}）`);
          skipRow(testInfo, ROW_LAND, "input", `步行城市撤离菜单未出现可用「离开」（${menu.reason ?? "menu-not-ready"}）`);
          return;
        }
        const sel = await selectCityExitUse(page, { exitId, inCar: false });
        obs.walk.sel = { ok: sel.ok, reason: sel.reason ?? null, selectedIndex: sel.selectedIndex ?? null, option: sel.option ?? null };
        if (!sel.ok) {
          skipRow(testInfo, ROW_SCENE, "input", `滚轮未能选中撤离「离开」选项（${sel.reason ?? "select-failed"}）`);
          skipRow(testInfo, ROW_LAND, "input", `滚轮未能选中撤离「离开」选项（${sel.reason ?? "select-failed"}）`);
          return;
        }
        let castShotTaken = false;
        const evac = await holdCityExitAndObserve(page, {
          exitId, testInfo, reason: "ROW-342-walk-evac", timeoutMs: 12_000,
          onCastMid: async ({ t, dur }) => {
            if (castShotTaken || page.isClosed()) return;
            castShotTaken = true;
            log("walk-cast-mid", JSON.stringify({ t, dur }));
            await shot(page, testInfo, "05-walk-cast.png", "步行撤离读条进行中（约 0.3 秒后）");
          },
        });
        obs.walk.evac = {
          ok: evac.ok, reason: evac.reason ?? null,
          castStarted: evac.castStarted, castDuration: evac.castDuration, lastT: evac.lastT, castCompleted: evac.castCompleted,
          loadingSeen: evac.loadingSeen, loadingSamples: evac.loadingSamples, navCount: evac.navCount, navUrls: evac.navUrls,
          transitionObserved: evac.transitionObserved, actionSamples: evac.actionSamples, before: evac.before, arrival: evac.arrival, after: evac.after,
        };
        if (!page.isClosed() && evac.after?.locId === "motel") await shot(page, testInfo, "06-walk-arrived-motel.png", "步行撤离到达火烈鸟礁");
        addStep(testInfo, "S3 步行撤离读条与到达", evac.ok ? "passed" : "failed",
          `读条启动=${evac.castStarted ? "是" : "否"}；时长=${evac.castDuration ?? "无"}；最后t=${evac.lastT ?? "无"}；加载开始=${evac.transitionObserved ? "是" : "否"}（loading=${evac.loadingSeen ? "是" : "否"} 导航=${evac.navCount ?? 0}次）；到达场景=${evac.after?.locId ?? "无"}；加载隐藏=${evac.after?.loadingVisible === false ? "是" : "否"}；到达耗时毫秒=${evac.arrival?.ms ?? "无"}；撤离回火烈鸟礁文本可见=${evac.after?.evacTitleSeen ? "是" : "否"}；原因=${evac.reason ?? "无"}`);
        summary.rows[ROW_SCENE] = {
          status: "executed",
          exitId, menu: menu.analysis, selection: obs.walk.sel,
          castStarted: evac.castStarted, castDuration: evac.castDuration,
          transitionObserved: evac.transitionObserved, loadingSeen: evac.loadingSeen, navCount: evac.navCount,
          arrivedLoc: evac.after?.locId ?? null, loadingVisibleAfter: evac.after?.loadingVisible ?? null,
          evacTitleSeen: evac.after?.evacTitleSeen === true,
          evacTitleNote: summary.legacyCsvDiff.exitTitle,
          arrivalMs: evac.arrival?.ms ?? null,
        };
        saveResult(testInfo);

        // 0167 到达落点与自由移动
        const landing = await readMotelLanding(page);
        obs.landing = landing;
        const freeMove = await probeFreeMove(page, { testInfo, reason: "ROW-342-free-move" });
        obs.freeMove = freeMove;
        if (!page.isClosed() && landing?.ok) await shot(page, testInfo, "07-motel-free-move.png", "火烈鸟礁落点可自由移动（真实 W 位移）");
        addStep(testInfo, "S3 到达落点与自由移动", landing?.ok && freeMove.ok ? "passed" : "failed",
          `落点场景=${landing?.locId ?? "无"}/${landing?.locKind ?? "无"}；玩家位置=${landing?.player ? `${landing.player.x},${landing.player.z}` : "无"}；安全区=${landing?.safeZone?.id ?? "无"}；真实位移=${freeMove.moved ?? 0}米；方向=${freeMove.dir ?? "无"}；方向采样=${JSON.stringify((freeMove.tries ?? []).map((t) => `${t.deg}:${t.moved ?? "?"}m`))}`);
        summary.rows[ROW_LAND] = {
          status: "executed",
          landing: landing ? { ok: landing.ok, locId: landing.locId, locKind: landing.locKind, locName: landing.locName, player: landing.player, safeZone: landing.safeZone, evacTitleSeen: landing.evacTitleSeen, guideDone: landing.guideDone } : null,
          freeMove: { ok: freeMove.ok, moved: freeMove.moved, dir: freeMove.dir, tries: freeMove.tries },
        };
        saveResult(testInfo);
      });
    } finally {
      try {
        obs.cleanup = await exitVehicleAndClose(page, { testInfo, reason: "ROW-342-cleanup" }).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 140) }));
        await closePanels(page).catch(() => undefined);
        if (!page.isClosed()) await shot(page, testInfo, "08-restored.png", "收尾状态（下车/关面板）");
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (skippedRows.length) {
      throw new Error( `data-precondition: 存在未执行行（${skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图数量=${shots.length}；异常数量=${badShots.length}`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    // ── 硬断言（只读产品权威状态/DOM 契约）──
    const dMenu = obs.drive?.menu?.analysis ?? null;
    const dEvac = obs.drive?.evac ?? null;
    expect(Boolean(obs.drive?.prep?.riding && obs.drive.prep.riding.driverIsPlayer), "驾车到撤离点时玩家应在车内驾驶位").toBe(true); // A1
    expect(obs.drive?.menu?.ok === true && dMenu?.exitReady === true, "驾车到城市撤离区应出现撤离交互提示（菜单含可用「离开」exit 项）").toBe(true); // A2
    expect(dEvac?.castStarted, "0168 按 E 应启动城市撤离读条（action.itId=exitId 且 t 推进）").toBe(true); // A3
    expect(dEvac?.transitionObserved, "0168 读条完成后应观测到加载开始（loadingSeen 或 framenavigated 导航）").toBe(true); // A4
    expect(dEvac?.after?.locId, "0168 驾车撤离应成功回到火烈鸟礁（locId=motel）").toBe("motel"); // A5
    expect(dEvac?.after?.loadingVisible, "0168 到达 motel 后不应停留加载屏（loading 隐藏）").toBe(false); // A6
    expect(summary.rows?.[ROW_DRIVE]?.status, "RN-1127-0168 行状态应为 executed").toBe("executed"); // A7

    const wMenu = obs.walk?.menu?.analysis ?? null;
    const wEvac = obs.walk?.evac ?? null;
    expect(obs.walk?.menu?.ok === true && wMenu?.open === true && wMenu?.titleOk === true, "0166 步行城市撤离菜单应打开且标题为撤离区").toBe(true); // A8
    expect(wMenu?.exitReady === true && /离开/.test(String(wMenu?.exitOption?.text ?? "")), "0166 撤离区菜单应显示可用「离开」选项（非 blocked）").toBe(true); // A9
    expect(wEvac?.castStarted, "0166 选择离开按 E 应启动读条").toBe(true); // A10
    expect(wEvac?.transitionObserved, "0166 应观测到加载开始（loadingSeen 或导航）").toBe(true); // A11
    expect(wEvac?.after?.locId, "0166 加载结束应切换场景到火烈鸟礁（locId=motel）").toBe("motel"); // A12
    expect(wEvac?.after?.loadingVisible, "0166 到达 motel 后加载应结束（loading 隐藏）").toBe(false); // A13
    expect(summary.rows?.[ROW_SCENE]?.status, "RN-1127-0166 行状态应为 executed").toBe("executed"); // A14
    expect(typeof obs.walk?.evac?.after?.evacTitleSeen, "0166 撤离回火烈鸟礁文本标志仅按源码记录（info，不硬判可见性）").toBe("boolean"); // A15-info

    const land = obs.landing ?? null;
    const fm = obs.freeMove ?? null;
    expect(land?.ok === true && land?.locId === "motel" && land?.locKind === "motel", "0167 到达落点应在火烈鸟礁 motel").toBe(true); // A16
    expect(Boolean(land?.player && Number.isFinite(Number(land.player.x)) && Number.isFinite(Number(land.player.z))), "0167 到达落点玩家坐标应有限").toBe(true); // A17
    expect(Boolean(land?.safeZone) || land?.locKind === "motel", "0167 落点应位于火烈鸟礁准备区/安全区").toBe(true); // A18
    expect(Number(fm?.moved ?? 0), "0167 到达后应可自由移动（真实 W 位移>0.3m）").toBeGreaterThan(0.3); // A19
    expect(summary.rows?.[ROW_LAND]?.status, "RN-1127-0167 行状态应为 executed").toBe("executed"); // A20
    expect(skippedRows, "三行业务均应执行（多行 spec 不允许跳过行冒充通过）").toEqual([]); // A21
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A22
  });
});
