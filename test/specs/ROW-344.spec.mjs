/**
 * ROW-344 RN-1127-0172｜再出发进城已结算货款为0
 * 一句话目的：在迈阿密海滨特区（roam）真实走完「构造一笔待领货款→现金区领取完所有货款（全部现金区 data.cash 合计归零）→撤离回火烈鸟礁→再次出发进城→核对待领货款仍为0且现金未重复增加」。
 *
 * 设计原则（rn-spec-batch-upgrade / G6 节点化）：
 *   - 单 test 一次前置 / 节点表：N0 initTestEnv(roam) → N1 beginGodGuard+ensureCriminal（真实 T 优先）→ N2 构造并领取一笔货款（产品链：容器搜刮→销赃成交→现金区长按 E 领取+ensureAllPendingClaimed）→ N3 步行城市撤离（exit_west/east 菜单「撤离区/离开」→按住 E 读条→loading/nav→到达 motel）→ N4 enterScene(roam) 再次出发进城 → N5 读取全部 city_cash 投影与 g.p.cash 核对；每节点失败按 data-precondition skip（行级），末尾 skippedRows=[] 守卫、rows.*.status=executed；
 *   - 现金区不读被客户端剥离的 ledger（host.ts:4522 剥离 cashSettlement），只读所有 `kind==="city_cash"` 交互点 data.cash 投影合计（cashSettlement.ts:174-180 projectCashZoneData）；
 *   - 一次性/不可逆：容器 markConsumed 预算、销赃成交/现金领取/跨图撤离/再进城均产品状态不可回滚；失败即停不重放消耗；GM 仅锁血/身份恢复（summary.gm），不调用 GM 资金；
 *   - 红名/长链非 HP 校验：beginGodGuard 建红名前，finally 先 restoreIdentity 再 restoreGodGuard；
 *   - 证据成对 >1KB：00-env、01-masked、02-loot、03-fence-before、04-fence-after、05-cash-before、06-cash-after、07-cash-zones-zero、08-city-exit-menu、09-cast、10-arrived-motel、11-reenter-roam、12-cash-zones-reenter、13-restored；result.json 增量中文 steps/shots、[chain] ISO。
 *
 * 节点表（G6：每节点可独立重跑；不可逆节点失败即停）：
 *   N0-env：initTestEnv(roam)+closeIntro+dismissHintCards+ensureInput+closePanels（00-env.png）
 *   N1-mask：identityBefore→beginGodGuard→ensureCriminal→轮询 criminal/masked（01-masked.png）
 *   N2-create-lot：lootOneSellableContainer→openFencePanel→stageFenceGoods→clickFencePrimary→waitFenceSettlement（02-loot/03-fence-before/04-fence-after.png）
 *   N3-claim-all：prepareCashMenuStand→holdCashClaim→ensureAllPendingClaimed→readAllCashZones（05-cash-before/06-cash-after/07-cash-zones-zero.png）
 *   N4-exit-city（不可逆）：pickCityExit→prepareWalkToCityExit→waitCityExitMenu→selectCityExitUse→holdCityExitAndObserve（08-city-exit-menu/09-cast/10-arrived-motel.png）
 *   N5-reenter：enterScene(roam,{force:true})+waitPendingClear→readCashTotalsAfterReenter（11-reenter-roam/12-cash-zones-reenter.png）
 *   Z-cleanup：restoreIdentity(identityBefore)→restoreGodGuard→closePanels（13-restored.png）
 *
 * 产品源码映射（D:/codes/redname @ e33eb722bb，只读）：
 *   - 销赃/现金区：city/index.ts:1641-1748（completeFenceDeal/city_fence）；cashSettlement.ts:29-55 CASH、:174-180 projectCashZoneData（data.cash=active lots remaining 合计）、:206-227 putCash、:239-338 block/begin/settle（领取后 remaining 减少、addCash 只发一次）、:393-418 city_cash 交互；
 *   - 客户端投影：net/host.ts:4522 剥离 cashSettlement；game.ts:304-305 saleCashLot/cashPayout 标 shared asset cash_lot；
 *   - 撤离/再进城：cityMaps.ts:58-73 exit_west/exit_east；miami-base.ts:608-622；drops.ts:852-889 exit 菜单/读条/leaveExit；location.ts:5206-5253；realmScene.ts:1295-1300 city→tavern pageHop（locId=motel）；miami.ts:24-35 enterCity(g,"civilian",MIAMI_ID)；miami city/index.ts:4369-4385 partLocation/leaveLocation（清 cityRun/wanted，不改变 ledger/已结算现金）。
 *
 * 前置 / skip 条件（data-precondition）：
 *   - scene：initTestEnv(roam)/enterScene(roam) 失败、到达 motel 失败（scene）
 *   - state：无法建立红名/戴面具；无可用销赃人+现金区；领取完仍存在非本人/受保护残留（不伪造归零）；无城市 exit 合法点（state）
 *   - inventory：容器候选耗尽或无新鲜可售物品（inventory：一次性容器资源耗尽）
 *   - input：ensureInput 失败；容器 E/面板点击/长按 E 领款/撤离读条未启动/滚轮选不中（input）
 *
 * 证据清单：00-env.png、01-masked.png、02-loot.png、03-fence-before.png、04-fence-after.png、05-cash-before.png、06-cash-after.png、07-cash-zones-zero.png、08-city-exit-menu.png、09-cast.png、10-arrived-motel.png、11-reenter-roam.png、12-cash-zones-reenter.png、13-restored.png
 * 预期耗时：约 6–10 分钟（roam init 60–120s；开柜+销赃+领款 60–120s；撤离+到达 motel 40–80s；再进城 40–80s；test.setTimeout 1200s）。
 * 业务流（单 test，一次前置）：S0 env(roam) → S1 红名+产品链构造并领取一笔货款（ensureAllPendingClaimed）→ S2 城市 exit 撤离→motel → S3 enterScene(roam) 再进城 → S4 核对 city_cash 待领货款为 0 且现金未重复增加 → Z 收尾。
 * 断言顺序：S0 前置 → S1 领取全部货款 → S2 撤离→motel → S3 再进城 → S4 待领/现金核对硬断言（A1–A*）→ finally restoreIdentity/restoreGodGuard/关面板 → skippedRows 非空 test.skip → 证据完整性 → skippedRows===[]。
 * 资源预算：红名/长链非 HP 用例（beginGodGuard/restoreGodGuard + restoreIdentity）；一次性容器 markConsumed、销赃成交/现金领取/跨图撤离/再进城均产品状态不可回滚（失败即停不重放消耗）；GM 仅锁血/身份恢复，不调用 GM 资金；不改 lane/账号/共享房。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { enterScene } from "../flows/scene.mjs";
import { waitPendingClear } from "../flows/pending.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { dismissHintCards } from "../flows/security-case.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { closePanels } from "../flows/identity.mjs";
import { closeLootIfOpen } from "../flows/multi-option.mjs";
import { readMaskState, ensureCriminal, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { faceTarget } from "../flows/stand.mjs";
import {
  pickCityExit, readCityExitState, prepareWalkToCityExit, waitCityExitMenu, selectCityExitUse,
  holdCityExitAndObserve, exitVehicleAndClose, readAllCashZones, readEconomySnapshot,
  stageAndClaimOneLot, readCashTotalsAfterReenter,
} from "../flows/g6-dev-g6-04.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";

const CASE_ID = "ROW-344";
const CASE_ROW = "RN-1127-0172";
const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-G6-04", rows: {}, observed: {}, gm: [],
  legacyCsvDiff: {
    pending: "待领货款以所有 city_cash 交互点 data.cash 投影合计判断（cashSettlement.ts:174-180）；客户端同步剥离 cashSettlement ledger（host.ts:4522），不读客户端内部账本。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      caseRow: CASE_ROW,
      name: "RN-1127-0172｜再出发进城已结算货款为0",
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

test.describe("ROW-344｜再出发进城已结算货款为 0", () => {
  test("RN-1127-0172｜再出发进城已结算货款为0", async ({ game }, testInfo) => {
    test.setTimeout(1_200_000);
    const { page } = game;
    saveResult(testInfo);
    const obs = {
      init: null, identityBefore: null, godGuard: null, mask: null, stage: null,
      zonesBeforeExit: null, zonesAfterClaim: null, cashBeforeExit: null,
      exitPick: null, prep: null, menu: null, sel: null, evac: null, cashAtMotel: null,
      reenter: null, afterReenter: null, zonesAfterReenter: null,
      identityRestore: null, godGuardRestore: null, cleanup: null,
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
          skipRow(testInfo, CASE_ROW, "scene", `initTestEnv(roam) 失败（${init.reason ?? "unknown"}）`);
          await attachSteps(testInfo);
          throw new Error( `data-precondition: 环境初始化失败（scene：${init.reason ?? "unknown"}）`);
        }
        await closeIntro(page);
        await dismissHintCards(page, { timeoutMs: 1_800 }).catch(() => 0);
        const ub = await ensureInput(page, { timeoutMs: 4_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        addStep(testInfo, "S0 输入可用", ub.ok ? "passed" : "failed", `输入可用=${ub.ok ? "是" : "否"}；原因=${ub.reason ?? "无"}`);
        if (!ub.ok) {
          skipRow(testInfo, CASE_ROW, "input", `ensureInput 失败（${ub.reason ?? "unknown"}）`);
          await attachSteps(testInfo);
          throw new Error( `data-precondition: 输入被阻塞（input：${ub.reason ?? "unknown"}）`);
        }
        await closePanels(page).catch(() => undefined);
        await shot(page, testInfo, "00-env.png", "迈阿密城内环境就绪");
      });

      await test.step("S1 戴面具成为红名（守卫 setup）", async () => {
        if (skippedRows.length) return;
        const beforeMask = await readMaskState(page).catch(() => null);
        identityBefore = beforeMask?.identity ?? "civilian";
        obs.identityBefore = identityBefore;
        godGuard = await beginGodGuard(page, { why: CASE_ID }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
        obs.godGuard = godGuard;
        summary.gm.push({ action: "beginGodGuard", ok: godGuard?.ok !== false, before: godGuard?.before ?? null, after: godGuard?.after ?? null });
        const crim = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        if (crim.method && /gm/i.test(String(crim.method))) summary.gm.push({ action: "ensureCriminal(GM fallback)", method: crim.method });
        const maskWait = await pollUntil(() => readMaskState(page), (s) => Boolean(s && s.identity === "criminal" && s.masked === true), { timeoutMs: 10_000, pollMs: 250, label: "ROW-344-mask", log: false });
        const maskState = maskWait.value ?? (await readMaskState(page));
        obs.mask = { ok: Boolean(crim.ok && maskState?.identity === "criminal" && maskState?.masked === true), method: crim.method ?? null, identity: maskState?.identity ?? null, masked: maskState?.masked === true, reason: crim.reason ?? null };
        await shot(page, testInfo, "01-masked.png", "戴面具成为红名后");
        addStep(testInfo, "S1 戴面具成为红名", obs.mask.ok ? "passed" : "failed", `身份=${obs.mask.identity ?? "无"}；已戴面具=${obs.mask.masked ? "是" : "否"}；方式=${obs.mask.method ?? "无"}；原因=${obs.mask.reason ?? "无"}`);
        if (!obs.mask.ok) skipRow(testInfo, CASE_ROW, "state", `红名身份无法建立（identity=${obs.mask.identity ?? "无"} masked=${obs.mask.masked}）`);
      });

      await test.step("S2 RN-1127-0172 销赃成交并在现金区领取完所有货款", async () => {
        if (skippedRows.length) return;
        let fenceShot = false;
        let cashShotBefore = false;
        const hooks = {
          onLooted: async () => { if (!page.isClosed()) await shot(page, testInfo, "02-loot.png", "搜刮普通容器拿到可售物品后"); },
          onFenceBefore: async () => { if (!page.isClosed()) await shot(page, testInfo, "03-fence-before.png", "销赃面板打开（成交前）"); },
          onFenceAfter: async () => { fenceShot = true; if (!page.isClosed()) await shot(page, testInfo, "04-fence-after.png", "销赃成交后（待领货款出现）"); },
          onCashBefore: async () => { cashShotBefore = true; if (!page.isClosed()) await shot(page, testInfo, "05-cash-before.png", "现金区领取热钱前"); },
          onCashAfter: async () => { if (!page.isClosed()) await shot(page, testInfo, "06-cash-after.png", "现金区领取热钱后"); },
        };
        const stage = await stageAndClaimOneLot(page, { testInfo, why: "ROW-344", hooks }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 140) }));
        obs.stage = {
          ok: stage.ok === true, stage: stage.stage ?? null, reason: stage.reason ?? null,
          loot: stage.loot ?? null, fence: stage.fence ?? null, deal: stage.deal ?? null,
          claim: stage.claim ?? null, claimAll: stage.claimAll ?? null,
        };
        if (!page.isClosed()) await shot(page, testInfo, "07-cash-zones-zero.png", "领取完所有货款后（全部现金区待领归零现场）");
        obs.zonesAfterClaim = await readAllCashZones(page).catch(() => null);
        addStep(testInfo, "S2 销赃成交与全部领取", stage.ok ? "passed" : "failed",
          `物品=${stage.loot?.pick?.id ?? "无"}；待领前=${stage.deal?.zoneBefore?.cash ?? "无"}；待领后=${stage.deal?.zoneAfter?.cash ?? "无"}；领取前现金=${stage.claim?.cashBefore ?? "无"}；领取后现金=${stage.claim?.cashAfter ?? "无"}；全部现金区合计=${stage.claimAll?.after?.totalCash ?? "无"}；当前现金区合计=${obs.zonesAfterClaim?.totalCash ?? "无"}；阶段=${stage.stage ?? "无"}；原因=${stage.reason ?? "无"}`);
        if (!stage.ok) {
          const kind = stage.stage === "container" ? "inventory" : (/cash-menu-stand|fence-click|cash-claim/.test(String(stage.stage)) && stage.stage !== "cash-claim-all" ? "input" : "state");
          skipRow(testInfo, CASE_ROW, kind, `货款构造/领取链失败（${stage.stage ?? "?"}:${stage.reason ?? "unknown"}）`);
          return;
        }
        if (Number(obs.zonesAfterClaim?.totalCash ?? -1) !== 0) {
          skipRow(testInfo, CASE_ROW, "state", `领取后仍存在其他/受保护待领货款（合计=${obs.zonesAfterClaim?.totalCash ?? "?"} zones=${JSON.stringify((obs.zonesAfterClaim?.zones ?? []).filter((z) => z.cash > 0).map((z) => ({ id: z.id, cash: z.cash, owners: z.owners })))}）`);
          return;
        }
        const ecoBeforeExit = await readEconomySnapshot(page);
        obs.cashBeforeExit = Number(ecoBeforeExit?.cash ?? 0);
        obs.zonesBeforeExit = obs.zonesAfterClaim ? { totalCash: obs.zonesAfterClaim.totalCash, totalOwners: obs.zonesAfterClaim.totalOwners, zones: (obs.zonesAfterClaim.zones ?? []).filter((z) => z.cash > 0) } : null;
        summary.rows[CASE_ROW] = {
          status: "executed",
          stage: { deal: obs.stage.deal, claim: obs.stage.claim, claimAll: obs.stage.claimAll },
          zonesAfterClaim: { totalCash: obs.zonesAfterClaim?.totalCash ?? null },
          cashBeforeExit: obs.cashBeforeExit,
          note: summary.legacyCsvDiff.pending,
        };
        saveResult(testInfo);
      });

      await test.step("S3 撤离回火烈鸟礁（领取完货款后）", async () => {
        if (skippedRows.length) return;
        const pick = await pickCityExit(page);
        obs.exitPick = pick.ok ? { ok: true, picked: pick.picked, exits: pick.exits, radius: pick.radius } : { ok: false, reason: pick.reason };
        if (!pick.ok || !pick.picked) {
          skipRow(testInfo, CASE_ROW, "state", `未找到城市撤离区 exit 交互（${pick.reason ?? "unknown"}）`);
          return;
        }
        const exitId = pick.picked.id;
        const prep = await prepareWalkToCityExit(page, { testInfo, exitId, reason: "ROW-344-exit" }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 140) }));
        if (prep.ok) summary.gm.push({ action: "TP 站位(setup walk city exit)", exitId, point: prep.stand, ok: true });
        obs.prep = { ok: prep.ok, stage: prep.stage ?? null, reason: prep.reason ?? null, stand: prep.stand ?? null, exit: prep.exit ?? null };
        if (!prep.ok) {
          const kind = prep.stage === "stand" || prep.stage === "exit-inter" ? "state" : "input";
          skipRow(testInfo, CASE_ROW, kind, `步行城市撤离站位未就绪（${prep.stage ?? "?"}:${prep.reason ?? "unknown"}）`);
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
        if (!page.isClosed()) await shot(page, testInfo, "08-city-exit-menu.png", "领取完货款后到城市撤离区打开撤离区菜单");
        if (!menu.ok) {
          skipRow(testInfo, CASE_ROW, "input", `城市撤离菜单未出现可用「离开」（${menu.reason ?? "menu-not-ready"}）`);
          return;
        }
        const sel = await selectCityExitUse(page, { exitId, inCar: false });
        obs.sel = { ok: sel.ok, reason: sel.reason ?? null, selectedIndex: sel.selectedIndex ?? null, option: sel.option ?? null };
        if (!sel.ok) {
          skipRow(testInfo, CASE_ROW, "input", `滚轮未能选中撤离「离开」（${sel.reason ?? "select-failed"}）`);
          return;
        }
        let castShot = false;
        const evac = await holdCityExitAndObserve(page, {
          exitId, testInfo, reason: "ROW-344-evac", timeoutMs: 12_000,
          onCastMid: async () => { if (!castShot && !page.isClosed()) { castShot = true; await shot(page, testInfo, "09-cast.png", "城市撤离读条进行中"); } },
        });
        obs.evac = {
          ok: evac.ok, reason: evac.reason ?? null,
          castStarted: evac.castStarted, castDuration: evac.castDuration, lastT: evac.lastT, castCompleted: evac.castCompleted,
          loadingSeen: evac.loadingSeen, loadingSamples: evac.loadingSamples, navCount: evac.navCount, navUrls: evac.navUrls,
          transitionObserved: evac.transitionObserved, arrival: evac.arrival, after: evac.after,
        };
        if (!page.isClosed() && evac.after?.locId === "motel") await shot(page, testInfo, "10-arrived-motel.png", "撤离后到达火烈鸟礁");
        const ecoMotel = await readEconomySnapshot(page).catch(() => null);
        obs.cashAtMotel = Number.isFinite(Number(ecoMotel?.cash)) ? Number(ecoMotel.cash) : null;
        addStep(testInfo, "S3 领取完货款后撤离回火烈鸟礁", evac.ok ? "passed" : "failed",
          `菜单可用=${menu.analysis?.exitReady ? "是" : "否"}；读条启动=${evac.castStarted ? "是" : "否"}；加载开始=${evac.transitionObserved ? "是" : "否"}；到达场景=${evac.after?.locId ?? "无"}；加载隐藏=${evac.after?.loadingVisible === false ? "是" : "否"}；撤离前现金=${obs.cashBeforeExit ?? "无"}；到达后现金=${obs.cashAtMotel ?? "无"}；原因=${evac.reason ?? "无"}`);
        if (summary.rows[CASE_ROW]) {
          summary.rows[CASE_ROW].evac = { exitId, castStarted: evac.castStarted, transitionObserved: evac.transitionObserved, arrivedLoc: evac.after?.locId ?? null, cashBeforeExit: obs.cashBeforeExit, cashAtMotel: obs.cashAtMotel };
          saveResult(testInfo);
        }
        if (!evac.ok) {
          skipRow(testInfo, CASE_ROW, "state", `撤离未成功到达火烈鸟礁（${evac.reason ?? "arrive-failed"}）`);
          return;
        }
      });

      await test.step("S4 再次出发进城并核对待领货款", async () => {
        if (skippedRows.length) return;
        const t0 = Date.now();
        const re = await enterScene(page, "roam", { force: true, why: "ROW-344-reenter", testInfo }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        const pend = re.ok ? await waitPendingClear(page, { testInfo, reason: "ROW-344-reenter" }).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 100) })) : null;
        const st = await readCityExitState(page);
        obs.reenter = { ok: Boolean(re.ok && st?.locId === "roam"), how: re.how ?? null, ms: Date.now() - t0, sceneMs: re.ms ?? null, travelMs: re.travel?.ms ?? null, pendingOk: pend?.ok ?? null, locId: st?.locId ?? null, identity: st?.identity ?? null, loadingVisible: st?.loadingVisible ?? null, reason: re.reason ?? null };
        await closeIntro(page).catch(() => undefined);
        if (obs.reenter.ok && !page.isClosed()) await shot(page, testInfo, "11-reenter-roam.png", "再次出发进入迈阿密海滨特区");
        const after = await readCashTotalsAfterReenter(page).catch(() => ({ ok: false }));
        obs.afterReenter = { ok: after.ok === true, totalPendingCash: after.totalPendingCash ?? null, totalOwners: after.totalOwners ?? null, zonesWithCash: after.zonesWithCash ?? [], cash: after.cash ?? null, locId: after.locId ?? null, identity: after.identity ?? null };
        obs.zonesAfterReenter = after.zones ?? null;
        if (obs.reenter.ok && !page.isClosed()) await shot(page, testInfo, "12-cash-zones-reenter.png", "再次进城后待领货款核对现场");
        addStep(testInfo, "S4 再次进城核对待领货款", obs.reenter.ok ? "passed" : "failed",
          `进城成功=${obs.reenter.ok ? "是" : "否"}；方式=${obs.reenter.how ?? "无"}；场景=${obs.reenter.locId ?? "无"}；待领货款合计=${obs.afterReenter.totalPendingCash ?? "无"}；有余额的现金区=${JSON.stringify(obs.afterReenter.zonesWithCash ?? [])}；进城后现金=${obs.afterReenter.cash ?? "无"}；撤离前现金=${obs.cashBeforeExit ?? "无"}；原因=${obs.reenter.reason ?? "无"}`);
        if (!obs.reenter.ok) {
          skipRow(testInfo, CASE_ROW, "scene", `再次出发进城失败（${obs.reenter.reason ?? "unknown"}）`);
          return;
        }
        if (summary.rows[CASE_ROW]) {
          summary.rows[CASE_ROW] = {
            ...summary.rows[CASE_ROW],
            status: "executed",
            reenter: obs.reenter,
            afterReenter: obs.afterReenter,
            cashAfterReenter: obs.afterReenter.cash,
            note: summary.legacyCsvDiff.pending,
          };
          saveResult(testInfo);
        }
      });
    } finally {
      try {
        await closeLootIfOpen(page).catch(() => false);
        await exitVehicleAndClose(page, { testInfo, reason: "ROW-344-cleanup" }).catch(() => undefined);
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
        if (!page.isClosed()) await shot(page, testInfo, "13-restored.png", "收尾恢复身份/锁血基线后");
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
    expect(obs.mask?.identity, "前置应已戴面具成为红名（identity=criminal）").toBe("criminal"); // A1
    expect(obs.mask?.masked, "前置应已戴面具（masked=true）").toBe(true); // A2
    expect(Number(obs.stage?.deal?.zoneAfter?.cash ?? 0), "销赃成交后关联现金区待领货款应增加（>成交前）").toBeGreaterThan(Number(obs.stage?.deal?.zoneBefore?.cash ?? 0)); // A3
    expect(Number(obs.stage?.claim?.cashAfter ?? 0), "现金区长按领取后随身现金应增加（>领取前）").toBeGreaterThan(Number(obs.stage?.claim?.cashBefore ?? 0)); // A4
    expect(Number(obs.stage?.claimAll?.after?.totalCash ?? -1), "领取完所有货款后全部 city_cash 待领合计应为 0").toBe(0); // A5
    expect(Number(obs.zonesAfterClaim?.totalCash ?? -1), "领取后所有现金区 data.cash 投影合计应为 0").toBe(0); // A6
    expect(obs.evac?.after?.locId, "撤离后应回到火烈鸟礁（locId=motel）").toBe("motel"); // A7
    expect(Math.abs(Number(obs.cashAtMotel ?? 0) - Number(obs.cashBeforeExit ?? 1)), "撤离回到火烈鸟礁后现金应与撤离前一致（差 0）").toBeLessThanOrEqual(0); // A8
    expect(obs.reenter?.locId, "再次出发进城应成功（locId=roam）").toBe("roam"); // A9
    expect(Number(obs.afterReenter?.totalPendingCash ?? -1), "再次进城后全部 city_cash 待领货款合计应仍为 0").toBe(0); // A10
    expect(Math.abs(Number(obs.afterReenter?.cash ?? 0) - Number(obs.cashBeforeExit ?? 1)), "再次进城后随身现金应与撤离前一致（未重复增加，差 0）").toBeLessThanOrEqual(0); // A11
    expect(summary.rows?.[CASE_ROW]?.status, "RN-1127-0172 行状态应为 executed").toBe("executed"); // A12
    expect(skippedRows, "RN-1127-0172 行应已执行（不得跳过冒充通过）").toEqual([]); // A13
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A14
  });
});
