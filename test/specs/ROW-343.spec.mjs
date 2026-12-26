/**
 * ROW-343 RN-1127-0169~0171｜步行到撤离点可离开 / 撤离后资产逐项对账 / 撤离后现金不自动变存款
 * 一句话目的：在迈阿密海滨特区（roam）构造「已领取货款且手中有物品」（产品链：容器搜刮→销赃人成交→现金区长按领取→另一容器留一件）后，步行到城市撤离区（exit_west/east）真实按 E 选择「离开」→读条/加载→全局地图选「火烈鸟礁」进入 motel；验证①撤离区菜单/读条/加载/成功回到火烈鸟礁（0169）；②离开前后现金、存款、背包逐 id 件数、车辆数量/uid、手持货物逐项对账一致（0170）；③撤离后现金不自动转存款（现金/存款前后不变；旧 CSV 固定 800/500 记 legacyCsvDiff，因当前 GM 无精确设值/清零余额能力）。
 *
 * 设计原则（rn-spec-batch-upgrade / G6 节点化）：
 *   - 单 test 一次前置 / 三行共用一次真实撤离：S0 initTestEnv(roam,{force:true,ensureOnFoot:true})；S1 产品链构造货款+手中物品（记录 assetsBefore）；S2 动态选城市 exit→站位→菜单→选中「离开」→按住 E 读条→观察 loading/nav→全局地图点火烈鸟礁→到达 motel→读 assetsAfter 逐项 diff；每行独立 data-precondition skip，末尾 skippedRows=[] 守卫、rows.*.status=executed；
 *   - 红名/长链非 HP 校验：beginGodGuard 建红名前，finally 先 restoreIdentity 再 restoreGodGuard（不校验 HP/倒地/死亡）；
 *   - 资产对账只读产品权威字段（按 id 件数，不用槽位）：g.p.cash / g.p.deposit / g.p.inv.slots 汇总 / g.p.vehicles+vehicleUid / loc.player.cargo+cargoTrace；到达 motel 等 loading 隐藏+pending 清后再读；
 *   - 不写死坐标/出口：pickCityExit 运行时枚举 exit_west/east；findExitStand 动态站位；tpToPoint 仅 setup（summary.gm 记录）；真实滚轮选中「离开」；
 *   - 一次性/不可逆：容器消耗登记（B02-10 flow markConsumed）；销赃成交/领取/跨图离开为产品一次性状态（不可回滚），失败即停不重放消耗；
 *   - 证据成对 >1KB：00-env、01-assets-before、02-city-exit-menu、03-cast、04-arrived-motel、05-assets-after、06-restored；result.json 增量中文 steps/shots、[chain] ISO。
 *
 * 节点表（G6：每节点可独立重跑；N3 跨图不可逆）：
 *   N0-env：initTestEnv(roam)+closeIntro+ensureInput+closePanels（00-env.png）
 *   N1-assets-setup（0170 前置）：beginGodGuard→ensureCriminal（真实 T 优先）→容器搜刮→销赃成交→现金区长按 E 领取并 ensureAllPendingClaimed→keepItem 第二容器留一件→readAssetSnapshot（01-assets-before.png）
 *   N2-walk-exit-menu：pickCityExit→findExitStand→TP→faceTarget→等「撤离区」菜单 use/离开 非 blocked→记录 assetsBefore（02-city-exit-menu.png）
 *   N3-walk-evac（0169/0170/0171，不可逆）：真实滚轮选中 use→按住 E 读条（03-cast.png）→loading/nav 观测→全局地图点「火烈鸟礁」进入 motel→readAssetSnapshot+diff（04-arrived-motel.png、05-assets-after.png）
 *   Z-cleanup：restoreIdentity(identityBefore)→restoreGodGuard→closePanels（06-restored.png）
 *
 * 产品源码映射（D:/codes/redname @ e33eb722bb，只读）：
 *   - 城市撤离：cityMaps.ts:58-73 MIAMI_EXITS；miami-base.ts:608-622；drops.ts:852-889 exit 菜单 title「撤离区」option use「离开」/「徒步离开（车内N件物资将掉落原地）」hold 1.5s；location.ts:5206-5253 leaveExit；room.ts:3033-3113 release(destination="")；realmScene.ts:1295-1310 仅 city→tavern 直跳，否则 lobbyURL()；map.ts:1412-1426,1859-1886 火烈鸟礁 pin→进入发 travel.go{id:"motel"}；cards.ts:297-301,354-359 .rn-pc-rm-enter；guide.ts:524-536 提示在全局地图选火烈鸟礁；
 *   - 资产与离城结算：core/state.ts PlayerState cash/deposit/inv/vehicles/vehicleUid；city/index.ts:4369-4385 partLocation/leaveLocation（清 wanted/cityRun/存 fixtures，不转换 cash/deposit）；garage.ts:1444-1520 partLocation（随行/收回车辆、清后备箱/货物）；guide.ts:748-777；
 *   - 现金区 ledger：cashSettlement.ts:174-180 projectCashZoneData、206-227 putCash、239-338 block/begin/settle、393-418 city_cash；GM 经济增量能力 backend/remote/gm.ts:22-25、server/gamesvr/room.ts:6089-6147（无精确设值/清零）。
 *
 * 前置 / skip 条件（data-precondition）：
 *   - scene：initTestEnv(roam) 失败/场景未就绪（scene）
 *   - state：无可用城市 exit/站位、0170 资产构造失败（无销赃人+现金区/红名无法建立）仅 skip 0170（state）；容器候选耗尽/无可售物/keepItem 无新鲜容器 skip 0170（inventory）
 *   - input：ensureInput 失败、菜单未出现/滚轮选不中「离开」、读条未启动（input）
 *
 * 证据清单：00-env.png、01-assets-before.png、02-city-exit-menu.png、03-cast.png、04-arrived-motel.png、05-assets-after.png、06-restored.png
 * 预期耗时：约 5–8 分钟（roam init 60–120s；开柜+销赃+领款 60–120s；撤离菜单+读条+跨图 30–60s；test.setTimeout 1200s）。
 * 业务流（单 test，一次前置）：S0 env(roam) → S1 产品链构造「已领取货款且手中有物品」（容器搜刮→销赃成交→现金区长按领取→keepItem 第二容器留一件，一次性容器 markConsumed）→ S2 城市 exit 撤离（真实 E 选「离开」→读条/加载→全局地图选火烈鸟礁→到达 motel）→ S3 资产/现金核对记录 → Z 收尾。
 * 断言顺序：S0 前置 → S1 构造与基线 → S2 撤离菜单/读条/地图返程/到达 → 已执行行硬断言（A1–A*）→ finally restoreIdentity/restoreGodGuard/关面板 → skippedRows 非空 test.skip → 证据完整性 → skippedRows===[]。
 * 资源预算：红名/长链非 HP 用例（beginGodGuard/restoreGodGuard + restoreIdentity）；消耗两个一次性城市容器/销赃成交/领取/跨图（不可回滚，失败即停不重放消耗）；无 GM 资金/物品；不改 lane/账号/共享房。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { closePanels } from "../flows/identity.mjs";
import { closeLootIfOpen } from "../flows/multi-option.mjs";
import { readMaskState, ensureCriminal, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { faceTarget } from "../flows/stand.mjs";
import {
  pickCityExit, readCityExitState, prepareWalkToCityExit, waitCityExitMenu, selectCityExitUse,
  holdCityExitAndObserve, exitVehicleAndClose, readAssetSnapshot, diffAssetSnapshots,
  stageClaimedGoodsSetup, ensureAllPendingClaimed, readAllCashZones,
} from "../flows/g6-dev-g6-03.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";

const CASE_ID = "ROW-343";
const ROW_EXIT = "RN-1127-0169";
const ROW_ASSETS = "RN-1127-0170";
const ROW_NO_CONVERT = "RN-1127-0171";
const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-G6-03", rows: {}, observed: {}, gm: [],
  legacyCsvDiff: {
    fixedWallet: "0171 旧 CSV 前置「离开前现金为 800、存款为 500」为旧数据快照；当前 GM 只有 economy.gm.apply 增量 cash/deposit（无精确设值/清零余额能力）。按当前源码/实测口径：记录运行时实际 cash/deposit 基线，断言撤离往返后两者均完全不变（未发生自动转换），不伪造 800/500。",
    assetRule: "garage.ts partLocation 步行离城会收回城市自有车辆并清后备箱/货物（车内物资原地掉落）；资产对账以玩家账号字段（cash/deposit/inv slots/vehicles 列表/vehicleUid/loc.player.cargo）离开前后对比为准，按 id 件数。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0169~0171｜步行到撤离点可离开 / 撤离后资产逐项对账 / 撤离后现金不自动变存款",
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

test.describe("ROW-343｜城市撤离与资产对账（步行离开/现金不自动变存款）", () => {
  test("RN-1127-0169~0171｜步行到撤离点可离开 / 撤离后资产逐项对账 / 撤离后现金不自动变存款", async ({ game }, testInfo) => {
    test.setTimeout(1_200_000);
    const { page } = game;
    saveResult(testInfo);
    const obs = {
      init: null, identityBefore: null, godGuard: null, mask: null,
      assetsSetup: null, assetsBefore: null, assetsAfter: null, diff: null,
      exitPick: null, prep: null, menu: null, sel: null, evac: null,
      cashZonesAfter: null, identityRestore: null, godGuardRestore: null, cleanup: null,
    };
    summary.observed = obs;
    let godGuard = null;
    let identityBefore = null;
    try {
      await test.step("S0 迈阿密城内环境与输入前置", async () => {
        const init = await initTestEnv(page, "roam", { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
        obs.init = { ok: init.ok, scene: init.scene?.how ?? null, sceneMs: init.scene?.ms ?? null, reason: init.reason ?? null };
        addStep(testInfo, "S0 环境初始化", init.ok ? "passed" : "failed", `进入迈阿密成功=${init.ok ? "是" : "否"}；方式=${obs.init.scene ?? "无"}；原因=${obs.init.reason ?? "无"}`);
        if (!init.ok) {
          for (const id of [ROW_EXIT, ROW_ASSETS, ROW_NO_CONVERT]) skipRow(testInfo, id, "scene", `initTestEnv(roam) 失败（${init.reason ?? "unknown"}）`);
          await attachSteps(testInfo);
          throw new Error( `data-precondition: 环境初始化失败（scene：${init.reason ?? "unknown"}）`);
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 4_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        addStep(testInfo, "S0 输入可用", ub.ok ? "passed" : "failed", `输入可用=${ub.ok ? "是" : "否"}；原因=${ub.reason ?? "无"}`);
        if (!ub.ok) {
          for (const id of [ROW_EXIT, ROW_ASSETS, ROW_NO_CONVERT]) skipRow(testInfo, id, "input", `ensureInput 失败（${ub.reason ?? "unknown"}）`);
          await attachSteps(testInfo);
          throw new Error( `data-precondition: 输入被阻塞（input：${ub.reason ?? "unknown"}）`);
        }
        await closePanels(page).catch(() => undefined);
        await shot(page, testInfo, "00-env.png", "迈阿密城内环境就绪");
      });

      await test.step("S1 RN-1127-0170 前置：构造已领取货款且手中有物品（产品链）", async () => {
        if (skippedRows.includes(ROW_EXIT) || skippedRows.includes(ROW_NO_CONVERT)) return;
        const beforeMask = await readMaskState(page).catch(() => null);
        identityBefore = beforeMask?.identity ?? "civilian";
        obs.identityBefore = identityBefore;
        godGuard = await beginGodGuard(page, { why: CASE_ID }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
        obs.godGuard = godGuard;
        summary.gm.push({ action: "beginGodGuard", ok: godGuard?.ok !== false, before: godGuard?.before ?? null, after: godGuard?.after ?? null });
        const crim = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        if (crim.method && /gm/i.test(String(crim.method))) summary.gm.push({ action: "ensureCriminal(GM fallback)", method: crim.method });
        const maskWait = await pollUntil(() => readMaskState(page), (s) => Boolean(s && s.identity === "criminal" && s.masked === true), { timeoutMs: 10_000, pollMs: 250, label: "ROW-343-mask", log: false });
        const maskState = maskWait.value ?? (await readMaskState(page));
        obs.mask = { ok: Boolean(crim.ok && maskState?.identity === "criminal" && maskState?.masked === true), method: crim.method ?? null, identity: maskState?.identity ?? null, masked: maskState?.masked === true, reason: crim.reason ?? null };
        if (!obs.mask.ok) {
          skipRow(testInfo, ROW_ASSETS, "state", `红名身份无法建立（identity=${obs.mask.identity ?? "无"} masked=${obs.mask.masked}）`);
          return;
        }
        const stage = await stageClaimedGoodsSetup(page, { testInfo, why: "ROW-343", keepItem: true }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 140) }));
        obs.assetsSetup = {
          ok: stage.ok === true, stage: stage.stage ?? null, reason: stage.reason ?? null,
          loot: stage.loot ?? null, fence: stage.fence ?? null, deal: stage.deal ?? null,
          claim: stage.claim ?? null, claimAll: stage.claimAll ?? null, keptItem: stage.keptItem ?? null,
        };
        await closeLootIfOpen(page).catch(() => false);
        await shot(page, testInfo, "01-assets-before.png", "构造货款与手中物品后（离开前现场）");
        addStep(testInfo, "S1 资产前置构造（容器→销赃→领款）", stage.ok ? "passed" : "failed",
          `构造成功=${stage.ok ? "是" : "否"}；阶段=${stage.stage ?? "无"}；物品=${stage.loot?.pick?.id ?? "无"}；成交待领=${stage.deal?.zoneAfter?.cash ?? "无"}；领取前现金=${stage.claim?.cashBefore ?? "无"}；领取后现金=${stage.claim?.cashAfter ?? "无"}；保留物品=${stage.keptItem?.pick?.id ?? "无"}；全部现金区归零=${stage.claimAll?.ok ? "是" : "否"}；原因=${stage.reason ?? "无"}`);
        if (!stage.ok) {
          const kind = stage.stage === "container" || stage.stage === "keep-item" ? "inventory" : (/cash-menu-stand|fence-click/.test(String(stage.stage)) ? "input" : "state");
          skipRow(testInfo, ROW_ASSETS, kind, `资产前置构造失败（${stage.stage ?? "?"}:${stage.reason ?? "unknown"}）`);
        }
      });

      await test.step("S2 RN-1127-0169/0170/0171 步行到撤离区、离开前快照与真实撤离", async () => {
        if (skippedRows.includes(ROW_EXIT) || skippedRows.includes(ROW_NO_CONVERT)) return;
        const pick = await pickCityExit(page);
        obs.exitPick = pick.ok ? { ok: true, picked: pick.picked, exits: pick.exits, radius: pick.radius } : { ok: false, reason: pick.reason };
        if (!pick.ok || !pick.picked) {
          skipRow(testInfo, ROW_EXIT, "state", `未找到城市撤离区 exit 交互（${pick.reason ?? "unknown"}）`);
          skipRow(testInfo, ROW_NO_CONVERT, "state", `未找到城市撤离区 exit 交互（${pick.reason ?? "unknown"}）`);
          if (!skippedRows.includes(ROW_ASSETS)) skipRow(testInfo, ROW_ASSETS, "state", `未找到城市撤离区 exit 交互（${pick.reason ?? "unknown"}）`);
          return;
        }
        const exitId = pick.picked.id;
        const prep = await prepareWalkToCityExit(page, { testInfo, exitId, reason: "ROW-343-walk" }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 140) }));
        if (prep.ok) summary.gm.push({ action: "TP 站位(setup walk city exit)", exitId, point: prep.stand, ok: true });
        obs.prep = { ok: prep.ok, stage: prep.stage ?? null, reason: prep.reason ?? null, stand: prep.stand ?? null, radius: prep.radius ?? null, exit: prep.exit ?? null };
        if (!prep.ok) {
          const kind = prep.stage === "stand" || prep.stage === "exit-inter" ? "state" : "input";
          skipRow(testInfo, ROW_EXIT, kind, `步行城市撤离站位未就绪（${prep.stage ?? "?"}:${prep.reason ?? "unknown"}）`);
          skipRow(testInfo, ROW_NO_CONVERT, kind, `步行城市撤离站位未就绪（${prep.stage ?? "?"}:${prep.reason ?? "unknown"}）`);
          if (!skippedRows.includes(ROW_ASSETS)) skipRow(testInfo, ROW_ASSETS, kind, `步行城市撤离站位未就绪（${prep.stage ?? "?"}:${prep.reason ?? "unknown"}）`);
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
        obs.menu = { ok: menu.ok, ms: menu.ms ?? null, reason: menu.reason ?? null, analysis: menu.analysis };
        // 离开前资产快照（0170/0171 对账基线）
        const beforeSnap = await readAssetSnapshot(page).catch(() => null);
        obs.assetsBefore = beforeSnap;
        const zonesBefore = await readAllCashZones(page).catch(() => null);
        obs.cashZonesBefore = zonesBefore ? { totalCash: zonesBefore.totalCash, zones: (zonesBefore.zones ?? []).filter((z) => z.cash > 0).map((z) => ({ id: z.id, cash: z.cash })) } : null;
        await shot(page, testInfo, "02-city-exit-menu.png", "步行在城市撤离区打开撤离区菜单（离开前资产已记录）");
        addStep(testInfo, "S2 城市撤离区菜单与离开前资产", menu.ok ? "passed" : "failed",
          `出口=${exitId}(${pick.picked.label ?? "无"})；菜单打开=${menu.analysis?.open ? "是" : "否"}；标题=${menu.analysis?.title ?? "无"}；选项=${(menu.analysis?.options ?? []).map((o) => `${o.id}:${o.text}${o.blocked ? "(禁)" : ""}`).join("、") || "无"}；离开可用=${menu.analysis?.exitReady ? "是" : "否"}；离开前现金=${beforeSnap?.cash ?? "无"}；存款=${beforeSnap?.deposit ?? "无"}；背包件数=${beforeSnap?.bagTotal ?? "无"}；车辆数=${beforeSnap?.vehiclesCount ?? "无"}；手持=${beforeSnap?.cargo ?? "无"}；原因=${menu.reason ?? "无"}`);
        if (!menu.ok) {
          const reason = `步行城市撤离菜单未出现可用「离开」（${menu.reason ?? "menu-not-ready"}；menu=${menu.analysis?.menuId ?? "无"} title=${menu.analysis?.title ?? "无"} options=${JSON.stringify(menu.analysis?.options ?? [])}）`;
          skipRow(testInfo, ROW_EXIT, "input", reason);
          skipRow(testInfo, ROW_NO_CONVERT, "input", reason);
          if (!skippedRows.includes(ROW_ASSETS)) skipRow(testInfo, ROW_ASSETS, "input", reason);
          return;
        }
        const sel = await selectCityExitUse(page, { exitId, inCar: false });
        obs.sel = { ok: sel.ok, reason: sel.reason ?? null, selectedIndex: sel.selectedIndex ?? null, option: sel.option ?? null };
        if (!sel.ok) {
          const reason = `滚轮未能选中撤离「离开」选项（${sel.reason ?? "select-failed"}）`;
          skipRow(testInfo, ROW_EXIT, "input", reason);
          skipRow(testInfo, ROW_NO_CONVERT, "input", reason);
          if (!skippedRows.includes(ROW_ASSETS)) skipRow(testInfo, ROW_ASSETS, "input", reason);
          return;
        }
        let castShotTaken = false;
        const evac = await holdCityExitAndObserve(page, {
          exitId, testInfo, reason: "ROW-343-walk-evac", timeoutMs: 12_000,
          onCastMid: async ({ t, dur }) => {
            if (castShotTaken || page.isClosed()) return;
            castShotTaken = true;
            log("row-343-cast-mid", JSON.stringify({ t, dur }));
            await shot(page, testInfo, "03-cast.png", "城市撤离读条进行中");
          },
        });
        obs.evac = {
          ok: evac.ok, reason: evac.reason ?? null,
          castStarted: evac.castStarted, castDuration: evac.castDuration, lastT: evac.lastT, castCompleted: evac.castCompleted,
          loadingSeen: evac.loadingSeen, loadingSamples: evac.loadingSamples, navCount: evac.navCount, navUrls: evac.navUrls, mapLeg: evac.arrival?.mapHandoff ?? null,
          transitionObserved: evac.transitionObserved, actionSamples: evac.actionSamples, before: evac.before, arrival: evac.arrival, after: evac.after,
        };
        if (!page.isClosed() && evac.after?.locId === "motel") await shot(page, testInfo, "04-arrived-motel.png", "步行撤离到达火烈鸟礁");
        // 到达后资产快照与逐项对比
        const afterSnap = await readAssetSnapshot(page).catch(() => null);
        obs.assetsAfter = afterSnap;
        const diff = diffAssetSnapshots(beforeSnap, afterSnap);
        obs.diff = diff;
        obs.cashZonesAfter = await readAllCashZones(page).catch(() => null);
        if (!page.isClosed()) await shot(page, testInfo, "05-assets-after.png", "撤离回到火烈鸟礁后资产对账现场");
        addStep(testInfo, "S2 撤离读条与到达 motel", evac.ok ? "passed" : "failed",
          `读条启动=${evac.castStarted ? "是" : "否"}；时长=${evac.castDuration ?? "无"}；最后t=${evac.lastT ?? "无"}；加载开始=${evac.transitionObserved ? "是" : "否"}（loading=${evac.loadingSeen ? "是" : "否"} 导航=${evac.navCount ?? 0}次）；全局地图返程=${evac.arrival?.mapHandoff?.ok ? "是" : "否"}；到达场景=${evac.after?.locId ?? "无"}；加载隐藏=${evac.after?.loadingVisible === false ? "是" : "否"}；到达耗时毫秒=${evac.arrival?.ms ?? "无"}；原因=${evac.reason ?? "无"}`);
        addStep(testInfo, "S2 撤离前后资产逐项对账", diff?.ok ? "passed" : "failed",
          `现金=${diff?.cashBefore ?? "无"}→${diff?.cashAfter ?? "无"}（差${diff?.cashDelta ?? "无"}）；存款=${diff?.depositBefore ?? "无"}→${diff?.depositAfter ?? "无"}（差${diff?.depositDelta ?? "无"}）；背包逐id差异=${JSON.stringify(diff?.bagDiff ?? null)}；车辆数=${diff?.vehiclesCountBefore ?? "无"}→${diff?.vehiclesCountAfter ?? "无"}；车辆uid一致=${diff?.vehicleUidsEqual ? "是" : "否"}；手持前=${diff?.cargoBefore ?? "无"}后=${diff?.cargoAfter ?? "无"}；未自动转存款=${diff?.walletUnchanged ? "是" : "否"}`);
        summary.rows[ROW_EXIT] = {
          status: "executed",
          exitId, menu: menu.analysis, selection: obs.sel,
          castStarted: evac.castStarted, castDuration: evac.castDuration,
          transitionObserved: evac.transitionObserved, loadingSeen: evac.loadingSeen, navCount: evac.navCount,
          arrivedLoc: evac.after?.locId ?? null, loadingVisibleAfter: evac.after?.loadingVisible ?? null,
          arrivalMs: evac.arrival?.ms ?? null, mapHandoff: evac.arrival?.mapHandoff ?? null,
        };
        if (!skippedRows.includes(ROW_ASSETS)) {
          summary.rows[ROW_ASSETS] = {
            status: "executed",
            setup: obs.assetsSetup,
            before: beforeSnap ? { cash: beforeSnap.cash, deposit: beforeSnap.deposit, bagTotal: beforeSnap.bagTotal, bagCounts: beforeSnap.bagCounts, vehiclesCount: beforeSnap.vehiclesCount, vehicleUids: beforeSnap.vehicleUids, cargo: beforeSnap.cargo } : null,
            after: afterSnap ? { cash: afterSnap.cash, deposit: afterSnap.deposit, bagTotal: afterSnap.bagTotal, bagCounts: afterSnap.bagCounts, vehiclesCount: afterSnap.vehiclesCount, vehicleUids: afterSnap.vehicleUids, cargo: afterSnap.cargo } : null,
            diff, arrivedLoc: evac.after?.locId ?? null,
            note: summary.legacyCsvDiff.assetRule,
          };
        }
        summary.rows[ROW_NO_CONVERT] = {
          status: "executed",
          arrivedLoc: evac.after?.locId ?? null,
          cashBefore: beforeSnap?.cash ?? null, cashAfter: afterSnap?.cash ?? null,
          depositBefore: beforeSnap?.deposit ?? null, depositAfter: afterSnap?.deposit ?? null,
          cashDelta: diff?.cashDelta ?? null, depositDelta: diff?.depositDelta ?? null,
          walletUnchanged: diff?.walletUnchanged ?? null,
          legacyCsvDiff: summary.legacyCsvDiff.fixedWallet,
        };
        saveResult(testInfo);
      });
    } finally {
      try {
        await closeLootIfOpen(page).catch(() => false);
        await exitVehicleAndClose(page, { testInfo, reason: "ROW-343-cleanup" }).catch(() => undefined);
        if (godGuard) {
          const curMask = await readMaskState(page).catch(() => null);
          const curIdentity = curMask?.identity ?? null;
          if (identityBefore && curIdentity && curIdentity !== identityBefore) {
            const restored = await restoreIdentity(page, identityBefore).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 140) }));
            obs.identityRestore = { ok: restored?.ok !== false, from: curIdentity, to: identityBefore, method: restored?.method ?? null };
            addStep(testInfo, "Z 收尾恢复身份", restored?.ok !== false ? "passed" : "failed", `恢复前身份=${curIdentity}；目标身份=${identityBefore}；方式=${restored?.method ?? "无"}`);
          } else {
            obs.identityRestore = { ok: true, from: curIdentity, to: identityBefore, method: "already" };
          }
          const gr = await restoreGodGuard(page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 140) }));
          godGuard = null;
          obs.godGuardRestore = { ok: gr?.ok !== false, before: gr?.before ?? null, after: gr?.after ?? null, method: gr?.method ?? gr?.action ?? null };
          addStep(testInfo, "Z 收尾恢复锁血守卫", gr?.ok !== false ? "passed" : "failed", `恢复后锁血=${gr?.after ?? "未知"}；方式=${gr?.method ?? gr?.action ?? "无"}`);
        }
        await closePanels(page).catch(() => undefined);
        if (!page.isClosed()) await shot(page, testInfo, "06-restored.png", "收尾恢复身份/锁血基线后");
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
    const wMenu = obs.menu?.analysis ?? null;
    const evac = obs.evac ?? null;
    expect(obs.menu?.ok === true && wMenu?.open === true && wMenu?.titleOk === true, "0169 城市撤离区菜单应打开且标题为撤离区").toBe(true); // A1
    expect(wMenu?.exitReady === true && /离开/.test(String(wMenu?.exitOption?.text ?? "")), "0169 城市撤离菜单应显示可用「离开」选项").toBe(true); // A2
    expect(evac?.castStarted, "0169 按 E 应启动城市撤离读条").toBe(true); // A3
    expect(evac?.transitionObserved, "0169 应观测到加载开始（loadingSeen 或导航）").toBe(true); // A4
    expect(evac?.after?.locId, "0169 读条完成加载结束应成功回到火烈鸟礁（locId=motel）").toBe("motel"); // A5
    expect(evac?.after?.loadingVisible, "0169 到达 motel 后加载应结束（loading 隐藏）").toBe(false); // A6
    expect(summary.rows?.[ROW_EXIT]?.status, "RN-1127-0169 行状态应为 executed").toBe("executed"); // A7

    const ab = obs.assetsBefore ?? null;
    const abOk = Boolean(ab?.ok && Number.isFinite(Number(ab.cash)) && Number.isFinite(Number(ab.deposit)) && ab.bagCounts && Number.isFinite(Number(ab.vehiclesCount)));
    expect(abOk, "0170 离开前资产快照应记录到现金/存款具体数额、背包与车辆数量").toBe(true); // A8
    expect(Boolean(Number(ab?.bagTotal ?? 0) > 0 || ab?.cargo), "0170 前置离开前应手中有物品（背包件数>0 或手持货物非空）").toBe(true); // A9
    expect(obs.evac?.after?.locId, "0170 资产对账前置：撤离成功回到火烈鸟礁（locId=motel）").toBe("motel"); // A10
    expect(Number(obs.diff?.cashDelta ?? 999), "0170 现金应与离开前一致（cashDelta=0）").toBe(0); // A11
    expect(Number(obs.diff?.depositDelta ?? 999), "0170 存款应与离开前一致（depositDelta=0）").toBe(0); // A12
    expect(obs.diff?.bagDiff ?? ["未记录"], "0170 背包逐 id 件数应与离开前一致").toEqual([]); // A13
    expect(Number(obs.diff?.vehiclesCountDelta ?? 999), "0170 车辆数量应与离开前一致（vehiclesCountDelta=0）").toBe(0); // A14
    expect(obs.diff?.vehicleUidsEqual, "0170 车辆 uid 集合应与离开前一致").toBe(true); // A15
    expect(summary.rows?.[ROW_ASSETS]?.status, "RN-1127-0170 行状态应为 executed").toBe("executed"); // A16

    expect(obs.diff?.walletUnchanged, "0171 撤离后现金不自动变存款：现金与存款均应保持不变").toBe(true); // A17
    expect(obs.diff?.cashConverted, "0171 不应发生现金与存款之间的自动转换（cashConverted=false）").toBe(false); // A18
    expect(summary.rows?.[ROW_NO_CONVERT]?.status, "RN-1127-0171 行状态应为 executed").toBe("executed"); // A19
    expect(skippedRows, "三行业务均应执行（多行 spec 不允许跳过行冒充通过）").toEqual([]); // A20
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A21
  });
});
