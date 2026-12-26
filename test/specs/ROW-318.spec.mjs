/**
 * ROW-318 RN-1127-0509~0511｜刷新后停在主菜单并从续档首页出发 / 续档后位置与朝向实际表现记录 / 首次无存档打开时的续档表现
 * 一句话目的：隔离单机 slot（?backend=local&slot=b09_318）在火烈鸟礁经 GM setup（deposit/cash）+ 产品命令交易（economy.buy 黑市手枪弹药，失败备选 foundGang）完成「一轮交易」→
 *            记录现金/存款/背包/枪弹/车辆/教程/待完成批次 → g.save → 整页刷新 → 观察主菜单续档首页（出发/导航项/存档键）→ 真实点「出发」→ 续档返回火烈鸟礁逐项对账
 *            （不重复记账/关键进度未被旧余额误完成）；记录续档前后场景/位置/朝向（记录型，不判未确认落点规则）；另开全新隔离 context 首次无存档打开，验证停在主菜单、
 *            不出现续档项仅可新建角色。
 *
 * 设计原则（rn-spec-batch-upgrade §5.1）：
 *   - 隔离：incognito 新 context + 独立 slot（主档 b09_318；首次无存档 b09_318_first 空 localStorage）；GM 仅隔离 slot setup（deposit/cash，备选交易 foundGang）；
 *     结束关闭 context，不触碰 lane/共享房/联机会话。不写死坐标（仅产品 travel.go 切场景）。
 *   - 源码口径（D:\codes\redname @ c911bce52c 只读）：
 *       单机启动：`main.ts:965-966 bindSoloSaveSession+g.boot()`（`core/game.ts:492-520` 读 `core/soloSave.ts` slot 存档 `robrun.slot.<slot>.robrun.save`={profile,server}+offline advance）；
 *       `main.ts:1138-1149` 单机裸入口 g.loc=null → `waitForStartMenu(isOnlineEntry)` → `ui/panels/servers.ts:104-109 waitForMenuStart` 打开 mainMenu 等「出发」→ 关面板 →
 *       `main.ts:1462 startSoloFromMenu`（`servers.ts:111-116`：g.hasServer||profile.report → `ui/boot.ts:18-27 showHome`；否则 startFresh 建角）；
 *       `ui/panels/servers.ts:1152-1172 registerBootStep`：p.where==="prison" 直接 travel.go prison；range → rangebench；其余 → panels.open("map")；
 *       `core/game.ts:802 enter→p.where=locId`、`:842 leave→p.where="map"`（故 motel 档刷新后先到主菜单，点出发进全局地图，再走产品 travel.go 回火烈鸟礁对账）；
 *       主菜单 DOM `ui-components/web/launch/main-menu-view/index.ts:100-353` + `rightColumn.ts:241-252`（.rn-pc-main-menu-run-btn/.rn-pc-main-menu-run-label/
 *       button.rn-pc-main-menu-big[data-nav] disabled+原因）；`ui/panels/servers.ts:390-420 buildMainMenuPatch`（profileReady=!accountMenu&&(sp.created||g.hasServer)；
 *       未建角 authority 带 unavailableReason「创建角色后开放」并 disabled；无续档入口）。
 *       交易：`core/systems/economy/index.ts:108 economy.buy` → `shops.ts:281-329 buyFromShop`（单机非 hosted：blackmarket 的 lennyCounterBlock=null；非城区 shopClerkBlock=null；
 *       非城市商店 cityShopRefusal=undefined；shopCatalog("blackmarket") 恒含全部 ammo `shops.ts:106-144`，价格=def.price；items-weapons.json pistol_ammo_1 price=2）。
 *       存档：`core/soloSave.ts:4-89`；`main.ts:1054-1058 visibilitychange hidden/pagehide → g.save()`。
 *   - 等待全部 pollUntil（openSoloGame/主菜单/出发落屏/travel 就绪/交易生效/快照）；不写死 sleep 代替回读。
 *   - 硬断言只读产品状态/DOM：0509 主菜单先出现+出发可用+建角档导航解禁+前后逐项一致（noDoubleBookkeeping）；0510 记录完整不判落点规则；0511 主菜单可见+无存档/无续档项+
 *     authority 禁止「创建角色后开放」+点出发可新建角色进入游戏；problems=[]；unmetRows=[]；证据 >1KB。
 *   - 资源预算：隔离 incognito context（b09_318、b09_318_first）；GM 仅隔离 slot setup（deposit/cash）；不变更 lane/共享房；结束关闭两个 context。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：openSoloGame(browser,{slot:"b09_318"}) 成功（隔离 incognito + 单机入口 + 主菜单出发 → 红名号；失败 → 0509/0510 scene skip）
 *      动作：closeAllVisiblePanels；读 readSoloFullSnapshot；截 00-env-solo.png
 *   A1 组 RN-1127-0509 刷新后停在主菜单并从续档首页出发
 *      前置：S0 就绪；产品 travel.go 到火烈鸟礁（motel）→ GM deposit/cash（setup）→ buyAmmoTransaction（economy.buy 黑市手枪弹药 1 发，失败备选 foundGang）
 *      动作：before 全量快照 → 截 01-motelm-before-refresh.png → flushSoloSave → reloadSoloWaitMainMenu → 截 02-mainmenu-after-reload.png →
 *            clickRunResumeSolo({targetLocId:"motel"})（主菜单真实点出发→按源码落 map→产品 travel.go 回 motel）→ after 全量快照 → diffSoloSnapshots → 截 03-after-resume-motelm.png
 *      断言：交易生效；刷新后先停在主菜单（panelOpen+viewVisible+出发可见/文本「出发」）；建角档导航解禁（authority derived disabled=false）；
 *            续档回 motel 成功；逐项对账 cash/deposit/bag/ammo/vehicles/guide/pendingBatches 一致（noDoubleBookkeeping=true）；problems=[]
 *      证据：01-motelm-before-refresh.png、02-mainmenu-after-reload.png、03-after-resume-motelm.png
 *   A2 组 RN-1127-0510 续档后位置与朝向实际表现记录
 *      前置：已能进入火烈鸟礁（若 A1 因交易失败 skip，本轮仍回到 motel 记录位置/朝向）
 *      动作：readPositionYaw before → 截 04-position-before.png → flushSoloSave → reloadSoloWaitMainMenu → 截 05-mainmenu-position.png →
 *            clickRunResumeSolo({targetLocId:"motel"}) → readPositionYaw after → 截 06-after-resume-position.png → 计算位置/朝向差值
 *      断言：before/after 场景/位置/朝向字段齐全；reload+主菜单+出发+回 motel 成功；记录落屏路径与差值（不判未确认落点规则通过/失败）；problems=[]
 *      证据：04-position-before.png、05-mainmenu-position.png、06-after-resume-position.png
 *   A3 组 RN-1127-0511 首次无存档打开时的续档表现
 *      前置：全新隔离 context 打开 ?backend=local&slot=b09_318_first（空 localStorage）
 *      动作：openIsolatedGame → waitMainMenu → readMainMenuResume → 截 07-first-launch-menu.png → 真实点击主菜单「出发」（新建角色）→ 轮询进入红名号 →
 *            readSoloFullSnapshot → 截 08-first-launch-after-run.png
 *      断言：停在主菜单（panelOpen+viewVisible+出发可用文本「出发」）；存档键为空/无存档；无续档类入口文本；authority 导航项 disabled 且原因含「创建角色后开放」；
 *            点「出发」可新建角色并进入游戏（locId=prison）；problems=[]
 *      证据：07-first-launch-menu.png、08-first-launch-after-run.png
 *   Z 收尾（finally 必跑）
 *      动作：主档 closeAllVisiblePanels → 截 99-restored.png → closeIsolated(两个 context) → attach/save
 *      断言：badShots=[]；三行 executed；各行 problems=[]；0509/0510/0511 关键字段；unmetRows===[]。
 *
 * 前置 / skip 条件（全部 前置未满足）：
 *   - scene：openSoloGame 失败；travel.go motel 失败；reload 后主菜单未出现；点出发后未出现落屏或续档回场景失败；首次打开/新建角色进入场景失败
 *   - state：GM deposit/cash 未生效；交易（economy.buy 与备选 foundGang）均未生效
 *   - inventory：无
 *   - input：主菜单「出发」按钮点击失败
 *
 * 资源预算：隔离 incognito context + slot b09_318 / b09_318_first；GM 仅隔离 slot setup（deposit/cash）；不改 lane/共享房；结束关闭 context。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env-solo.png、01-motelm-before-refresh.png、02-mainmenu-after-reload.png、03-after-resume-motelm.png、04-position-before.png、05-mainmenu-position.png、
 *   06-after-resume-position.png、07-first-launch-menu.png、08-first-launch-after-run.png、99-restored.png
 *
 * 断言顺序：边执行边截图/落盘 → finally 收尾 → unmetRows 非空 跳过用例 → 已执行行硬断言 → 截图完整性 → unmetRows===[]。
 * 预期耗时：2–4 分钟（openSolo 15–40s + motel/交易 10–20s + 两次刷新续档 20–60s + 首次无存档流程 20–60s；test.setTimeout 480s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { openIsolatedGame as openIsolatedGameRaw, closeIsolated, waitMainMenu } from "../flows/b02-dev-b02-01.mjs";
import { openSoloGame as openSoloGameRaw, soloTravelTo as soloTravelToRaw, soloGameUrl, closeAllVisiblePanels, readSoloState } from "../flows/b09-dev-b09-06.mjs";
import { flushSoloSave } from "../flows/g5-dev-g5-06.mjs";
import {
  readMainMenuResume, readSoloFullSnapshot, readPositionYaw, reloadSoloWaitMainMenu, clickRunResumeSolo,
  buyAmmoTransaction, diffSoloSnapshots, soloGmRun,
} from "../flows/g5-dev-g5-08.mjs";

// [全 skip 零容忍] 环境构造失败时自动重试一次（隔离 context/产品入口重建），仍失败由调用点按硬失败抛出，不再 跳过用例 落地。
const retryOnceSetup = async (fn, label) => {
  let r = await fn().catch((e) => ({ ok: false, reason: `${label}: ${String(e?.message ?? e)}` }));
  if (!r?.ok) {
    if (r?.context && typeof r.context.close === "function") await r.context.close().catch(() => undefined);
    r = await fn().catch((e) => ({ ok: false, reason: `${label}-retry: ${String(e?.message ?? e)}` }));
  }
  return r;
};

const openIsolatedGame = (browser, opts = {}) => retryOnceSetup(() => openIsolatedGameRaw(browser, opts), "openIsolatedGame");

const soloTravelTo = (page, dest, opts = {}) => retryOnceSetup(() => soloTravelToRaw(page, dest, opts), "soloTravelTo");

const openSoloGame = (browser, opts = {}) => retryOnceSetup(() => openSoloGameRaw(browser, opts), "openSoloGame");

const CASE_ID = "ROW-318";
const ROW_0509 = "RN-1127-0509";
const ROW_0510 = "RN-1127-0510";
const ROW_0511 = "RN-1127-0511";
const SOLO_SLOT = "b09_318";
const FIRST_SLOT = "b09_318_first";

const steps = [];
const shots = [];
const unmetRows = [];
const rows = { [ROW_0509]: { status: "pending" }, [ROW_0510]: { status: "pending" }, [ROW_0511]: { status: "pending" } };
const summary = { wi: "DEV-G5-08", caseId: CASE_ID, rows, observed: {}, setup: {}, cleanup: {}, limitations: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRows: [ROW_0509, ROW_0510, ROW_0511],
      name: "RN-1127-0509~0511｜刷新后停在主菜单并从续档首页出发 / 续档后位置与朝向实际表现记录 / 首次无存档打开时的续档表现",
      module: "存档与联机", wi: "DEV-G5-08",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)), summary,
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
const markRowFailed = (testInfo, row, kind, reason) => {
  rows[row] = { ...(rows[row] ?? {}), status: "failed", kind, reason };
  if (!unmetRows.some((r) => r.id === row)) unmetRows.push({ id: row, kind, reason });
  addStep(testInfo, `${row} 行前置不足`, "failed", `前置未满足(${kind}): ${reason}`);
};
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 3; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(280);
  }
  const rec = { name, label, path: file, size };
  const idx = shots.findIndex((s) => s.name === name);
  if (idx >= 0) shots[idx] = rec; else shots.push(rec);
  if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  log("shot", name, `${size}B`);
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  return rec;
};

const menuBrief = (menu) => ({
  panelOpen: menu?.panelOpen === true,
  viewVisible: menu?.viewVisible === true,
  runBtn: menu?.runBtn ?? null,
  runDestinationText: menu?.runDestinationText ?? "",
  navSummary: menu?.navSummary ?? {},
  authorityNav: menu?.authorityNav ?? null,
  resumeEntries: menu?.resumeEntries ?? [],
  hasResumeEntry: menu?.hasResumeEntry === true,
  hasServer: menu?.hasServer === true,
  serversCreated: menu?.serversCreated,
  profile: menu?.profile ?? null,
  where: menu?.where ?? null,
  slotKeys: menu?.slotKeys ?? [],
  hasSlotSave: menu?.hasSlotSave === true,
  saved: menu?.saved ?? null,
  fatalText: menu?.fatalText ?? "",
  loadingVisible: menu?.loadingVisible === true,
});

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-318｜单机存档刷新与安全重进", () => {
  test("RN-1127-0509~0511｜刷新续档对账 / 位置朝向记录 / 首次无存档", async ({ game }, testInfo) => {
    test.setTimeout(480_000);
    const { browser } = game;
    saveResult(testInfo);
    let solo = null;
    let page = null;
    let context = null;
    let firstCtx = null;
    let firstPage = null;

    try {
      await test.step("S0 隔离单机档（slot b09_318）", async () => {
        solo = await openSoloGame(browser, { slot: SOLO_SLOT, reason: CASE_ID });
        page = solo.page;
        context = solo.context;
        if (!solo.ok || !page) {
          addStep(testInfo, "S0 隔离单机档", "failed", `隔离单机档未就绪（stage=${solo.stage} reason=${solo.reason ?? "unknown"}）`);
          summary.setup.solo = { ok: false, stage: solo.stage, reason: solo.reason ?? "unknown" };
          return;
        }
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        await page.bringToFront().catch(() => undefined);
        const snap = await readSoloFullSnapshot(page);
        summary.setup.solo = { ok: snap.ok === true, remote: snap.remote === true, hasServer: snap.hasServer === true, locId: snap.locId, url: solo.url };
        await shot(page, testInfo, "00-env-solo.png", "隔离单机档（slot b09_318）初始现场");
        addStep(testInfo, "S0 隔离单机档", snap.ok ? "passed" : "failed", `URL=${solo.url} 单机=${snap.remote ? "否" : "是"} 有州服=${snap.hasServer ? "是" : "否"} 场景=${snap.locId ?? "无"}`);
      });

      await test.step("A1 组 RN-1127-0509 刷新后停在主菜单并从续档首页出发", async () => {
        if (!solo?.ok || !page) {
          markRowFailed(testInfo, ROW_0509, "scene", `隔离单机档未就绪（${solo?.stage ?? "?"}:${solo?.reason ?? "unknown"}）`);
          return;
        }
        const travelMotel = await soloTravelTo(page, "motel", { reason: "ROW-318:motel" });
        summary.setup.travelMotel = { ok: travelMotel.ok === true, reason: travelMotel.reason ?? null, locId: travelMotel.state?.locId ?? null };
        if (!travelMotel.ok) { markRowFailed(testInfo, ROW_0509, "scene", `产品 travel.go 火烈鸟礁失败（${travelMotel.reason ?? "unknown"}）`); return; }
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const dep = await soloGmRun(page, "deposit");
        const cash = await soloGmRun(page, "cash");
        summary.setup.gm = { deposit: dep, cash };
        if (!dep.ok || !cash.ok) { markRowFailed(testInfo, ROW_0509, "state", `GM setup（deposit/cash）未生效（deposit=${dep.ok} cash=${cash.ok}）`); return; }
        const tx = await buyAmmoTransaction(page, { qty: 1, testInfo, why: "ROW-318-0509" });
        summary.setup.tx = { ok: tx.ok, via: tx.via, error: tx.error ?? null, phases: tx.phases };
        if (!tx.ok) { markRowFailed(testInfo, ROW_0509, "state", `一轮交易前置未构造成功（${tx.error ?? "unknown"}）`); return; }
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const before = await readSoloFullSnapshot(page);
        await shot(page, testInfo, "01-motelm-before-refresh.png", "刷新前火烈鸟礁（已完成一轮交易）记录资产/教程/待完成批次");
        const save = await flushSoloSave(page);
        const reload = await reloadSoloWaitMainMenu(page);
        summary.observed.reload0509 = { ok: reload.ok, stage: reload.stage, reason: reload.reason ?? null, ms: reload.ms ?? null, reloadError: reload.reloadError ?? null };
        if (!reload.ok) { markRowFailed(testInfo, ROW_0509, "scene", `刷新后未出现主菜单续档首页（${reload.stage}:${reload.reason ?? "unknown"}）`); return; }
        const menuAfterReload = reload.menu;
        await shot(page, testInfo, "02-mainmenu-after-reload.png", "刷新后主菜单续档首页（出发按钮/导航项/存档信息）");
        const resume = await clickRunResumeSolo(page, { targetLocId: "motel", reason: "ROW-318-0509" });
        summary.observed.resume0509 = { ok: resume.ok, stage: resume.stage, reason: resume.reason ?? null, runClick: resume.runClick, afterRun: resume.afterRun, travel: resume.travel, resumedViaMap: resume.resumedViaMap };
        if (!resume.ok) {
          const kind = resume.stage === "click" ? "input" : "scene";
          markRowFailed(testInfo, ROW_0509, kind, `点「出发」续档回火烈鸟礁失败（${resume.stage}:${resume.reason ?? "unknown"}）`);
          return;
        }
        const after = await readSoloFullSnapshot(page);
        await shot(page, testInfo, "03-after-resume-motelm.png", "点出发续档回火烈鸟礁后逐项对账现场");
        const diff = diffSoloSnapshots(before, after);
        const problems = [];
        const limits = [];
        const menuBriefAfter = menuBrief(menuAfterReload);
        const menuPanelVisible = menuAfterReload?.panelOpen === true && menuAfterReload?.viewVisible === true;
        const runBtnVisible = menuAfterReload?.runBtn?.visible === true && String(menuAfterReload?.runBtn?.text ?? "").includes("出发");
        const authorityEnabled = menuAfterReload?.authorityNav?.disabled === false;
        if (!menuPanelVisible) problems.push("刷新后未停在主菜单（mainMenu 面板/视图不可见）");
        if (!runBtnVisible) problems.push(`主菜单未显示可用「出发」按钮（${menuAfterReload?.runBtn?.text ?? "无"} visible=${menuAfterReload?.runBtn?.visible ?? false}）`);
        if (!authorityEnabled) problems.push(`已建角档导航项应解禁（authority disabled=${menuAfterReload?.authorityNav?.disabled ?? "无"} reason=${menuAfterReload?.authorityNav?.extraReason ?? "无"}）`);
        if (!diff.ok) problems.push(`刷新前后快照不可比对（${diff.reason ?? "unknown"}）`);
        if (diff.ok && !diff.noDoubleBookkeeping) {
          const same = diff.same ?? {};
          const bad = Object.entries(same).filter(([, v]) => v !== true).map(([k]) => k);
          problems.push(`刷新前后逐项对账不一致（${bad.join("、")}；可能重复记账或进度未保留）`);
        }
        if (!save?.ok) limits.push(`g.save() 落盘回读异常（${save?.reason ?? "unknown"} state=${save?.state ?? "无"}）；pagehide 仍会触发保存`);
        limits.push(`源码落屏路径：刷新后启动选择 g.loc=null → waitForStartMenu 先打开 mainMenu（出发）；点出发后 startSoloFromMenu → showHome → registerBootStep（ui/panels/servers.ts:1152-1172）p.where=motel 非 prison/range → panels.open("map")；本行记录 resumedViaMap=${resume.resumedViaMap ? "是" : "否"}，再由产品 travel.go 回火烈鸟礁对账`);
        limits.push(`「一轮交易」在隔离档以产品命令 economy.buy（黑市手枪弹药 price=2）构造${tx.via === "gangs.foundGang(fallback)" ? "（失败回退 gangs.foundGang 扣存款 5500）" : ""}；非完整销赃链路`);
        limits.push("教程进度/车辆/待完成批次按实际字段记录（隔离新档无车辆/无进行中批次时如实为空/0）");
        for (const x of limits) summary.limitations.push(`0509 ${x}`);
        rows[ROW_0509] = {
          status: "executed",
          recorded: true,
          menuAfterReload: menuBriefAfter,
          menuFirstAfterReload: menuPanelVisible,
          homeHasRunButton: runBtnVisible,
          authorityEnabled,
          resumeOk: resume.ok === true,
          resumedViaMap: resume.resumedViaMap === true,
          txVia: tx.via,
          save: { ok: save?.ok === true, state: save?.state ?? null, reason: save?.reason ?? null },
          before: before?.ok ? { wallet: before.wallet, inv: before.inv, ammo: before.ammo, equip: before.equip, vehicles: before.vehicles, guide: before.guide, pendingBatches: before.pendingBatches, locId: before.locId, where: before.where, serverId: before.server?.id ?? null } : null,
          after: after?.ok ? { wallet: after.wallet, inv: after.inv, ammo: after.ammo, equip: after.equip, vehicles: after.vehicles, guide: after.guide, pendingBatches: after.pendingBatches, locId: after.locId, where: after.where, serverId: after.server?.id ?? null } : null,
          diff,
          noDoubleBookkeeping: diff.ok === true && diff.noDoubleBookkeeping === true,
          limitations: limits,
          problems,
          sourceMap: "core/soloSave.ts:4-89；core/game.ts:492-520,802,842；main.ts:965-966,1138-1149,1462,1054-1058；ui/boot.ts:18-27；ui/panels/servers.ts:104-116,390-420,574-605,1152-1172；ui-components/web/launch/main-menu-view/index.ts:100-353（rightColumn.ts:241-252）；core/systems/economy/index.ts:108；core/systems/economy/shops.ts:106-150,281-329；shared/dictionaries/items-weapons.json pistol_ammo_1(price=2)；flows/g5-dev-g5-08.mjs",
          visualEvidence: ["screenshot:01-motelm-before-refresh.png", "screenshot:02-mainmenu-after-reload.png", "screenshot:03-after-resume-motelm.png"],
        };
        addStep(testInfo, "0509 刷新后停在主菜单并从续档首页出发", problems.length ? "failed" : "passed",
          `交易方式=${tx.via ?? "无"} 现金=${diff.fields?.cash?.before ?? "无"}→${diff.fields?.cash?.after ?? "无"} 存款=${diff.fields?.deposit?.before ?? "无"}→${diff.fields?.deposit?.after ?? "无"} 枪弹=${diff.fields?.ammoTotal?.before ?? "无"}→${diff.fields?.ammoTotal?.after ?? "无"} 刷新后主菜单=${menuPanelVisible ? "是" : "否"} 出发按钮=${runBtnVisible ? "是" : "否"} 导航解禁=${authorityEnabled ? "是" : "否"} 续档落屏经地图=${resume.resumedViaMap ? "是" : "否"} 逐项一致=${diff.ok === true && diff.noDoubleBookkeeping === true ? "是" : "否"} problems=${problems.join("；") || "无"}`);
      });

      await test.step("A2 组 RN-1127-0510 续档后位置与朝向实际表现记录", async () => {
        if (!solo?.ok || !page) {
          markRowFailed(testInfo, ROW_0510, "scene", `隔离单机档未就绪（${solo?.stage ?? "?"}:${solo?.reason ?? "unknown"}）`);
          return;
        }
        const cur0 = await readSoloState(page);
        if (cur0?.locId !== "motel") {
          const tr = await soloTravelTo(page, "motel", { reason: "ROW-318:0510-motelm" });
          if (!tr.ok) { markRowFailed(testInfo, ROW_0510, "scene", `产品 travel.go 火烈鸟礁失败（${tr.reason ?? "unknown"}）`); return; }
          await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        }
        const beforePos = await readPositionYaw(page);
        if (!beforePos.ok) { markRowFailed(testInfo, ROW_0510, "state", `刷新前位置/朝向读取失败（${beforePos.reason ?? "unknown"}）`); return; }
        await shot(page, testInfo, "04-position-before.png", "刷新前火烈鸟礁位置与朝向记录现场");
        const save = await flushSoloSave(page);
        const reload = await reloadSoloWaitMainMenu(page);
        summary.observed.reload0510 = { ok: reload.ok, stage: reload.stage, reason: reload.reason ?? null, ms: reload.ms ?? null, reloadError: reload.reloadError ?? null };
        if (!reload.ok) { markRowFailed(testInfo, ROW_0510, "scene", `刷新后未出现主菜单（${reload.stage}:${reload.reason ?? "unknown"}）`); return; }
        const menuPos = reload.menu;
        await shot(page, testInfo, "05-mainmenu-position.png", "刷新后主菜单（位置/朝向记录前）");
        const resume = await clickRunResumeSolo(page, { targetLocId: "motel", reason: "ROW-318-0510" });
        summary.observed.resume0510 = { ok: resume.ok, stage: resume.stage, reason: resume.reason ?? null, runClick: resume.runClick, afterRun: resume.afterRun, travel: resume.travel, resumedViaMap: resume.resumedViaMap };
        if (!resume.ok) {
          const kind = resume.stage === "click" ? "input" : "scene";
          markRowFailed(testInfo, ROW_0510, kind, `点「出发」续档回火烈鸟礁失败（${resume.stage}:${resume.reason ?? "unknown"}）`);
          return;
        }
        const afterPos = await readPositionYaw(page);
        await shot(page, testInfo, "06-after-resume-position.png", "续档回火烈鸟礁后的实际位置与朝向现场");
        const numDelta = (a, b) => (Number.isFinite(Number(a)) && Number.isFinite(Number(b)) ? Math.round((Number(b) - Number(a)) * 100) / 100 : null);
        const delta = {
          x: numDelta(beforePos.position?.x, afterPos.position?.x),
          y: numDelta(beforePos.position?.y, afterPos.position?.y),
          z: numDelta(beforePos.position?.z, afterPos.position?.z),
          yaw: numDelta(beforePos.position?.yaw, afterPos.position?.yaw),
          viewYaw: numDelta(beforePos.position?.viewYaw, afterPos.position?.viewYaw),
        };
        const problems = [];
        const limits = [];
        if (!beforePos.ok) problems.push("刷新前位置/朝向未记录");
        if (!afterPos.ok) problems.push("续档后位置/朝向未记录");
        if (beforePos.locId !== "motel") problems.push(`刷新前不在火烈鸟礁（loc=${beforePos.locId ?? "无"}）`);
        if (afterPos.locId !== "motel") problems.push(`续档后未回到火烈鸟礁（loc=${afterPos.locId ?? "无"}）`);
        limits.push(`落屏路径：刷新后先主菜单（panel=${menuPos?.panelOpen ?? false}/${menuPos?.viewVisible ?? false}）→ 点出发 → ${resume.resumedViaMap ? "全局地图（map 面板）" : "直接场景"} → 产品 travel.go 回 motel`);
        limits.push(`位置/朝向实际记录（记录型，不判未确认落点规则通过/失败）：刷新前 loc=${beforePos.locId} x=${beforePos.position?.x} y=${beforePos.position?.y} z=${beforePos.position?.z} yaw=${beforePos.position?.yaw} viewYaw=${beforePos.position?.viewYaw}；续档后 loc=${afterPos.locId} x=${afterPos.position?.x} y=${afterPos.position?.y} z=${afterPos.position?.z} yaw=${afterPos.position?.yaw} viewYaw=${afterPos.position?.viewYaw}；差值 dx=${delta.x} dy=${delta.y} dz=${delta.z} dyaw=${delta.yaw} dviewYaw=${delta.viewYaw}`);
        for (const x of limits) summary.limitations.push(`0510 ${x}`);
        rows[ROW_0510] = {
          status: "executed",
          recorded: beforePos.ok && afterPos.ok,
          positionRecorded: beforePos.ok && afterPos.ok,
          menuAfterReload: menuBrief(menuPos),
          resumedViaMap: resume.resumedViaMap === true,
          save: { ok: save?.ok === true, state: save?.state ?? null, reason: save?.reason ?? null },
          before: beforePos,
          after: afterPos,
          delta,
          same: {
            locSame: (beforePos.locId ?? null) === (afterPos.locId ?? null),
            posSame: delta.x === 0 && delta.y === 0 && delta.z === 0,
            yawSame: delta.yaw === 0,
          },
          limitations: limits,
          problems,
          sourceMap: "core/soloSave.ts:4-89；core/game.ts:492-520,802,842；main.ts:1138-1149,1462；ui/boot.ts:18-27；ui/panels/servers.ts:104-116,1152-1172；flows/g5-dev-g5-08.mjs readPositionYaw/clickRunResumeSolo",
          visualEvidence: ["screenshot:04-position-before.png", "screenshot:05-mainmenu-position.png", "screenshot:06-after-resume-position.png"],
        };
        addStep(testInfo, "0510 续档后位置与朝向实际表现记录", problems.length ? "failed" : "passed",
          `刷新前 loc=${beforePos.locId ?? "无"} x=${beforePos.position?.x ?? "无"} z=${beforePos.position?.z ?? "无"} yaw=${beforePos.position?.yaw ?? "无"} viewYaw=${beforePos.position?.viewYaw ?? "无"} → 续档后 loc=${afterPos.locId ?? "无"} x=${afterPos.position?.x ?? "无"} z=${afterPos.position?.z ?? "无"} yaw=${afterPos.position?.yaw ?? "无"} viewYaw=${afterPos.position?.viewYaw ?? "无"} 差值 dx=${delta.x} dz=${delta.z} dyaw=${delta.yaw} 落屏经地图=${resume.resumedViaMap ? "是" : "否"} problems=${problems.join("；") || "无"}`);
      });

      await test.step("A3 组 RN-1127-0511 首次无存档打开时的续档表现", async () => {
        const url = soloGameUrl(FIRST_SLOT);
        const opened = await openIsolatedGame(browser, { url, timeoutMs: 45_000 });
        if (!opened.ok || !opened.page) { markRowFailed(testInfo, ROW_0511, "scene", `首次无存档隔离页打开失败（${opened.reason ?? "unknown"}）`); return; }
        firstPage = opened.page; firstCtx = opened.context;
        await firstPage.bringToFront().catch(() => undefined);
        const menu = await waitMainMenu(firstPage, { timeoutMs: 60_000 });
        if (!menu.ok) { markRowFailed(testInfo, ROW_0511, "scene", `首次打开后主菜单未出现（${menu.reason ?? "unknown"}）`); return; }
        const menuFirst = await readMainMenuResume(firstPage);
        await shot(firstPage, testInfo, "07-first-launch-menu.png", "首次无存档打开：主菜单与无续档入口现场");
        const freshResume = await clickRunResumeSolo(firstPage, { targetLocId: "prison", reason: "ROW-318-0511" });
        const freshSnap = await readSoloFullSnapshot(firstPage);
        await shot(firstPage, testInfo, "08-first-launch-after-run.png", "首次无存档点「出发」新建角色进入游戏现场");
        const problems = [];
        const limits = [];
        const menuVisible = menuFirst.panelOpen === true && menuFirst.viewVisible === true;
        const runBtnVisible = menuFirst.runBtn?.visible === true && String(menuFirst.runBtn?.text ?? "").includes("出发");
        const savedEmpty = menuFirst.hasSlotSave !== true && (menuFirst.slotKeys ?? []).length === 0;
        const noResumeEntry = (menuFirst.resumeEntries ?? []).length === 0;
        const authorityDisabled = menuFirst.authorityNav?.disabled === true;
        const authorityReason = String(menuFirst.authorityNav?.extraReason ?? "");
        const freshStartOk = freshResume.ok === true && freshSnap?.ok === true && freshSnap.locId === "prison" && freshSnap.hasServer === true;
        if (!menuVisible) problems.push("首次无存档打开未停在主菜单（mainMenu 面板/视图不可见）");
        if (!runBtnVisible) problems.push("主菜单未显示「出发」按钮");
        if (!savedEmpty) problems.push(`全新 context 不应有存档键（slotKeys=${(menuFirst.slotKeys ?? []).join("/") || "无"} hasSlotSave=${menuFirst.hasSlotSave}）`);
        if (!noResumeEntry) problems.push(`主菜单不应出现续档类入口（${(menuFirst.resumeEntries ?? []).join("/")}）`);
        if (!authorityDisabled) problems.push(`未建角档「红名热度」导航项应置灰禁用（disabled=${menuFirst.authorityNav?.disabled ?? "无"}）`);
        if (!authorityReason.includes("创建角色后开放")) problems.push(`未建角档导航项禁止原因应含「创建角色后开放」（实际=${authorityReason || "空"}）`);
        if (!freshStartOk) problems.push(`首次点「出发」新建角色未进入游戏（ok=${freshResume.ok} stage=${freshResume.stage ?? "无"} reason=${freshResume.reason ?? "无"} loc=${freshSnap?.locId ?? "无"} hasServer=${freshSnap?.hasServer ?? "无"}）`);
        limits.push("首次无存档：全新隔离 context 空 localStorage + ?backend=local&slot=b09_318_first；主菜单由 main.ts:1138-1149 waitForStartMenu 打开；未建角 profileReady=false → authority 导航项 disabled 原因「创建角色后开放」（ui/panels/servers.ts:390-420 buildMainMenuPatch）");
        limits.push(`续档入口：主菜单无「续档/读取存档/恢复存档」类文本（扫描结果 ${(menuFirst.resumeEntries ?? []).length} 条）；CSV 备注 BUG task-26120131 按实测记录，本行断言停在主菜单+无续档项+仅可新建角色`);
        limits.push(`点「出发」新建角色：startSoloFromMenu → startFresh（ui-shared/joinFreshServer 本地 realm createProfile+joinListed→prison）；实测 loc=${freshSnap?.locId ?? "无"} 角色名=${freshSnap?.profile?.name ?? "无"}`);
        for (const x of limits) summary.limitations.push(`0511 ${x}`);
        rows[ROW_0511] = {
          status: "executed",
          recorded: true,
          menuVisible,
          runBtnVisible,
          savedEmpty,
          noResumeEntry,
          authorityDisabled,
          authorityReason,
          freshStartOk,
          menu: menuBrief(menuFirst),
          freshStart: { ok: freshResume.ok === true, stage: freshResume.stage ?? null, reason: freshResume.reason ?? null, afterRun: freshResume.afterRun ?? null, travel: freshResume.travel ?? null, resumedViaMap: freshResume.resumedViaMap === true },
          freshSnapshot: freshSnap?.ok ? { locId: freshSnap.locId, hasServer: freshSnap.hasServer, profile: freshSnap.profile, server: freshSnap.server, slotKeys: freshSnap.slotKeys, hasSlotSave: freshSnap.hasSlotSave, identity: freshSnap.identity } : null,
          limitations: limits,
          problems,
          sourceMap: "main.ts:1138-1149,1462；ui/panels/servers.ts:104-116,390-420,574-605,1152-1172；ui-components/web/launch/main-menu-view/index.ts:100-353（rightColumn.ts:241-252）；ui-shared/joinFreshServer.ts（startFresh）；core/soloSave.ts:4-89；flows/g5-dev-g5-08.mjs readMainMenuResume/clickRunResumeSolo",
          visualEvidence: ["screenshot:07-first-launch-menu.png", "screenshot:08-first-launch-after-run.png"],
        };
        addStep(testInfo, "0511 首次无存档打开时的续档表现", problems.length ? "failed" : "passed",
          `主菜单可见=${menuVisible ? "是" : "否"} 出发按钮=${runBtnVisible ? "是" : "否"} 存档键为空=${savedEmpty ? "是" : "否"} 无续档入口=${noResumeEntry ? "是" : "否"} 红名热度禁用=${authorityDisabled ? "是" : "否"} 禁止原因=「${authorityReason || "无"}」 点出发新建角色进入游戏=${freshStartOk ? "是" : "否"}（场景=${freshSnap?.locId ?? "无"}） problems=${problems.join("；") || "无"}`);
      });
    } finally {
      try {
        if (page && !page.isClosed()) {
          await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
          await shot(page, testInfo, "99-restored.png", "收尾：关闭面板（隔离单机档）").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
          const cur = await readSoloFullSnapshot(page).catch(() => null);
          summary.cleanup = { contextClosed: true, slot: SOLO_SLOT, locId: cur?.locId ?? null };
        } else {
          summary.cleanup = { contextClosed: true, slot: SOLO_SLOT };
        }
        await closeIsolated(firstCtx).catch(() => undefined);
        await closeIsolated(context).catch(() => undefined);
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (rows[ROW_0509]?.status === "executed") {
      expect(rows[ROW_0509].problems, `0509 刷新续档问题：${(rows[ROW_0509].problems ?? []).join("；") || "无"}`).toEqual([]);
      expect(rows[ROW_0509].menuFirstAfterReload, "0509 刷新后应先停在主菜单").toBe(true);
      expect(rows[ROW_0509].homeHasRunButton, "0509 主菜单应显示可用「出发」按钮").toBe(true);
      expect(rows[ROW_0509].authorityEnabled, "0509 已建角档导航项应解禁").toBe(true);
      expect(rows[ROW_0509].recorded, "0509 应记录刷新前后各项数据").toBe(true);
      expect(rows[ROW_0509].noDoubleBookkeeping, "0509 刷新前后逐项对账应一致（无重复记账/进度未丢）").toBe(true);
    }
    if (rows[ROW_0510]?.status === "executed") {
      expect(rows[ROW_0510].problems, `0510 位置朝向记录问题：${(rows[ROW_0510].problems ?? []).join("；") || "无"}`).toEqual([]);
      expect(rows[ROW_0510].positionRecorded, "0510 应记录刷新前与续档后位置/朝向").toBe(true);
    }
    if (rows[ROW_0511]?.status === "executed") {
      expect(rows[ROW_0511].problems, `0511 首次无存档问题：${(rows[ROW_0511].problems ?? []).join("；") || "无"}`).toEqual([]);
      expect(rows[ROW_0511].menuVisible, "0511 首次无存档打开应停在主菜单").toBe(true);
      expect(rows[ROW_0511].savedEmpty, "0511 全新环境不应存在存档").toBe(true);
      expect(rows[ROW_0511].noResumeEntry, "0511 首次打开不应出现续档项").toBe(true);
      expect(rows[ROW_0511].authorityDisabled, "0511 未建角档导航项应禁用（仅可新建角色）").toBe(true);
      expect(rows[ROW_0511].freshStartOk, "0511 点出发应可新建角色进入游戏").toBe(true);
    }
    if (unmetRows.length) {
      addStep(testInfo, "Z 前置未满足汇总", "failed", `前置未满足： 存在未执行行（${unmetRows.map((r) => `${r.id}:${r.kind}:${r.reason}`).join("；")}）`);
    }
    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]);
    expect(rows[ROW_0509]?.status ?? "", "0509 应实际执行").toBe("executed");
    expect(rows[ROW_0510]?.status ?? "", "0510 应实际执行").toBe("executed");
    expect(rows[ROW_0511]?.status ?? "", "0511 应实际执行").toBe("executed");
    expect(unmetRows, "全部业务行应已执行（多行 spec 不允许跳过行冒充通过）").toEqual([]);
  });
});
