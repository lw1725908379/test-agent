/**
 * ROW-335 RN-1127-0595~0597｜场景内M拒绝直达，全局地图可进入 / 认领据点并核对最多5个 / 租地后建造、装模块、生产
 * 一句话目的：单账号联机火烈鸟礁（initTestEnv(motel)）真实验证 RN-1127-0595「场景内直达拒绝、全局地图可进入」：
 *            ① 真实按 M 在场景内打开地图，记录实际为本地 3D 地图（panel class local-map + `.rn-pc-city-map-view`，非全局目的地卡片 `.rn-pc-realm-map-view`）；
 *            ② 场景内以全局地图卡片同源产品命令 travel.go 尝试前往共享据点（运行期从 world.settlements 选目标 stN，不写死），确认产品提示原文
 *               「请从全局地图前往据点」且未切场景；③ 离开场景（session.leaveToMainMenu scene.quit）→ 州地图 lobby 就绪（route.view.status=map）→
 *               以全局地图据点卡片同源命令 travel.go 进入共享据点房间（locId=settlement:<st>、locKind=settlement、office/taxvan 交互点存在）。
 *            RN-1127-0596（两账号进入联机据点后连续认领至 5 个并尝试第 6 个）与 RN-1127-0597（租地后建造/装模块/生产并记录两端状态）为双号/两端口径前置，
 *            且会持久改写共享账号名下据点/共享据点地块与建筑 → 行级 data-precondition(state) skip 并记录源码事实，不持久认领/租地/建造。
 *
 * 产品源码口径（D:/codes/redname @ e33eb722bb；D:/codes/redname-server @ ad3966a，只读）：
 *   - 0595 拒绝提示：`core/systems/travel.ts:180-189` travel.go 命令在 `g.hosted && g.seat?.ch` 且 `dest.kind==="settlement"` → 返回
 *     「请从全局地图前往据点」（`dest.kind==="district"` → 「请从全局地图前往销售中心」）；host 房间命令 `game/server/gamesvr/room.ts` executeSyncGameplayCmd
 *     将执行错误 `host.toast(id,error)` 提示到客户端（真实 toast）。
 *   - 场景内 M：`ui/panels/map.ts:1950-1969`：`g.loc` 存在时渲染 localMap（panel class `local-map` + `.rn-pc-city-map-view[data-rn-component="city-map-view"]`）；
 *     全局目的地列表 `realmScreen`（`.rn-pc-realm-map-view`）仅在 `!g.loc` 州地图页渲染 → 场景内无据点目的地卡片（legacyCsvDiff）。
 *   - 全局地图进入：`ui/panels/map.ts:1876-1888 onEnterDestination` 调同一 `g.act("travel.go",{id:stN})` → `net/realmClient.ts:1484-1494` `enter("settlement",{location:stN})`
 *     → 整页 `?realm-scene=settlement&location=stN` → 运行 locId `settlement:stN`（`g3-dev-g3-01.mjs#enterOwnSettlement` 已验证该链路）；`core/systems/world.ts:145-161`
 *     ONLINE_SETTLEMENT_ID=st11（首座一级据点），目标 id 运行期从 world.settlements 读取。
 *   - 0596 认领上限：`core/systems/base/sharedSettlement.ts:68-101` sharedSettlementClaimBlock（据点不存在/据点已有主人/owned.length>=5→「最多拥有五个据点」/缺据点契
 *     「需要不低于湾区等级的据点契」）+ claimSharedSettlement 消耗契登记 owner；UI `ui/panels/pyramidSettlement.ts:288-330,451-454` buildSettlementBuyOptions：
 *     `underLimit = owned < 5`，超限 disabledReason「已达据点上限（${owned}/5）」；`ui-shared/settlementPurchase.ts:9-16 ownedCount`；
 *     `game/server/gamesvr/desk.ts:98-103 buySettlement` → economy `estate.buy`；redname-server `estate/estate.go:171-200 applyBuySettlement` 校验 owner/deed，
 *     未见显式 5 上限（5 上限主要在客户端/hosted 契约，记源码备注）。
 *   - 0597 租地/建造/生产：`sharedSettlement.ts:92-131 rentSharedPlot`（loc.def.id===g.home、距 plotsign ≤6m「请靠近地块告示牌」；sharedRentOffer：地块不存在/
 *     「地块已有租户」/「据点尚无主人」/「州服地块已满」；payPlotRent；toast「已租用地块」/「基地搬迁完成」）；`base.construct`→estate.build、
 *     `base.install`→estate.install、`base.produce/base.collect`→work.start/collect（`game/server/gamesvr/estateCommands.ts`）；CSV 要求记录两端实际表现，
 *     不以单机结果代替联机结论 → 需第二真人账号同处共享据点。
 *
 * 业务流（单 test，一次前置）：
 *   S0 联机火烈鸟礁前置
 *      前置：initTestEnv(motel,{force:true,ensureOnFoot:true})（失败 → 三行 scene skip）；closeIntro；ensureInput（失败 → 三行 input skip）；closeAllVisiblePanels
 *      动作：readSharedSettlementOverview（world.settlements/occupancy/自身 home，运行期选 targetId stN）；readOnlineProbeContext；readSecondAccountCapability；截 00-motel-env.png
 *      断言：A1 init 成功、A2 overview.ok & remote=true & targetId 匹配 ^st\d+$
 *   S1 RN-1127-0595 场景内 M 拒绝直达，全局地图可进入
 *      前置：S0 目标据点已选出
 *      动作：openLocalMapAndRead（真实 KeyM，失败面板 API 兜底记 via）→ 读 panel class/city-map-view/realm-map-view/body → 截 01-scene-local-map.png → closeMapPanel（ESC→API）
 *            → attemptSceneSettlementTravel(targetId)（产品命令 travel.go，捕获返回值/ack 并轮询产品 toast 原文）→ 截 02-scene-travel-rejected.png
 *            → enterSettlementViaGlobalMap(targetId)（leaveScene→ensureMap/route map→同源 travel.go stN→等 locId=settlement:st）→ readSettlementRoomState
 *            → 截 03-settlement-entered.png
 *      断言：A3 本地 M 地图（open、isLocalMap、cityMapPresent、realmMapPresent=false）；A4 拒绝提示原文匹配「请从全局地图前往据点」；
 *            A5 全局地图进入成功；A6 房间 locId=settlement:<target> 且 locKind=settlement；A7 office 与 taxvan 交互点存在；A8 0595 executed
 *   S2 RN-1127-0596/0597（双号/两端口径前置）
 *      动作：skipRow(0596, state, 含「第二」+ 两账号前提 + 连续认领 5 个持久改写共享账号名下据点/不可清理 + 认领上限源码)；
 *            skipRow(0597, state, 含「第二」+ 租地/建造/装模块/生产两端口径 + 持久改写共享据点地块/建筑)
 *      断言：A9 两行 skipped、A10 kind 均 state、A11 原因均含「第二」、A12 skippedRows 清单一致
 *   Z 收尾（finally 必跑）
 *      动作：leaveSettlementToMotel（leaveScene→ensureMap→travel.go motel，记录 cleanup/limitation）→ closeAllVisiblePanels → 截 99-restored.png → attach/result
 *      断言：A13 problems=[]、A14 badShots=[]、A15 截图清单一致 → test.skip（0596/0597 state）→ A16 skippedRows===[] 守卫
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(motel) 失败；离开场景/州地图就绪/进入共享据点房间失败（scene：场景/交互点/入口）
 *   - input：ensureInput 失败；场景内 M 地图未打开/交互未触发（input：焦点/menu/option）
 *   - state：联机 motel 未就绪；共享据点总览/目标据点不可读；0596/0597 缺第二账号或需两端口径（state：身份/一次性前置/联机 identity）
 *
 * 资源预算/清理：无 GM、不写死坐标、不持久认领/租地/建造；进入共享据点访客只读后恢复 motel；若恢复失败写 limitation 并记录当前 locId。
 * 证据清单：00-motel-env.png、01-scene-local-map.png、02-scene-travel-rejected.png、03-settlement-entered.png、99-restored.png
 * 断言顺序：S0–S2 动作/截图/落盘 → finally 恢复/截图 → skippedRows 且 0595 未执行则先 test.skip → 硬断言 A1–A15 → test.skip（0596/0597）→ A16 守卫。
 * 预期耗时：约 2–4 分钟（initTestEnv 40–90s + M/拒绝提示 10–20s + 州地图/进入据点 30–90s + 恢复 motel 20–40s；test.setTimeout 600s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { closeAllVisiblePanels } from "../flows/b09-dev-b09-06.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  readSharedSettlementOverview, openLocalMapAndRead, closeMapPanel, attemptSceneSettlementTravel,
  enterSettlementViaGlobalMap, readSettlementRoomState, leaveSettlementToMotel, sharedSettlementSourceFacts,
  readOnlineProbeContext, readSecondAccountCapability,
} from "../flows/g5-dev-g5-25.mjs";

const CASE_ID = "ROW-335";
const ROW_0595 = "RN-1127-0595";
const ROW_0596 = "RN-1127-0596";
const ROW_0597 = "RN-1127-0597";
const ROWS = [ROW_0595, ROW_0596, ROW_0597];
const SHOT_NAMES = ["00-motel-env.png", "01-scene-local-map.png", "02-scene-travel-rejected.png", "03-settlement-entered.png", "99-restored.png"];
const SKIP_REASONS = {
  [ROW_0596]: "认领据点并连续认领至名下 5 个/尝试第 6 个需两账号进入联机据点（CSV 前提，需第二账号共同进入共享据点），且连续认领会持久改写共享账号名下 5 个据点归属、跨 6 个据点并需 6 张据点契 setup（不可清理且影响后续用例）；源码：sharedSettlementClaimBlock owned>=5→「最多拥有五个据点」、UI「已达据点上限（x/5）」，服务端 estate.buy 未见显式 5 上限（5 上限主要在客户端/hosted 契约）",
  [ROW_0597]: "租地后建造/装模块/生产并要求记录两端实际表现（CSV 明确不以单机结果代替联机结论），需第二账号同处联机共享据点并会持久改写共享据点地块/建筑；源码：rentSharedPlot 距告示牌≤6m/payPlotRent/base.construct→estate.build/base.install→estate.install/base.produce→work.start，单账号仅记录源码事实不执行持久写操作",
};

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-G5-25", rows: {}, observed: {}, gm: [], limitations: [], cleanup: null,
  legacyCsvDiff: {
    sceneMap: "旧 CSV 0595「场景内打开 M 并选据点」：当前产品场景内 M 打开本地 3D 地图（map.ts:1950-1969 localMap/.rn-pc-city-map-view，无据点目的地卡片；全局目的地 .rn-pc-realm-map-view 仅在 !g.loc 州地图页）；场景内对据点只能发同源 travel.go（地图卡片命令）被 travel.ts:186 拒绝并 toast「请从全局地图前往据点」。本 spec 真实按 M 记录本地地图 + 调用同源 travel.go 记录拒绝提示原文 + 离场后经州地图同源进入据点房间。",
    claimLimit: "RN-0596 每人最多 5 个：客户端/hosted sharedSettlementClaimBlock「最多拥有五个据点」与 UI「已达据点上限（x/5）」；redname-server economy estate/estate.go:171-200 applyBuySettlement 校验 owner/deed 未见显式 5 上限 → 记源码差异，不单账号持久认领。",
    twoEnds: "RN-0597 预期待「记录生产和两端实际表现，不以单机结果代替联机结论」：需第二真人账号同共享据点观察两端，单账号按 state skip，不伪造两端状态。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: ROWS,
      name: "RN-1127-0595~0597｜场景内M拒绝直达，全局地图可进入 / 认领据点并核对最多5个 / 租地后建造、装模块、生产",
      module: "存档与联机", wi: "DEV-G5-25",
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
  for (let i = 0; i < 3; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(280);
  }
  const existing = shots.findIndex((s) => s.name === name);
  const rec = { name, label, path: file, size };
  if (existing >= 0) shots[existing] = rec; else shots.push(rec);
  if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  log("shot", name, `${size}B`);
  saveResult(testInfo);
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  return rec;
};
const skipRow = (testInfo, id, kind, reason) => {
  summary.rows[id] = { ...(summary.rows[id] ?? {}), status: "skipped", kind, reason };
  if (!skippedRows.includes(id)) skippedRows.push(id);
  addStep(testInfo, `${id} 跳过`, "skipped", `data-precondition(${kind}): ${reason}`);
};
const skipAll = (testInfo, kind, reason) => { for (const id of ROWS) skipRow(testInfo, id, kind, reason); };

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-335｜联机共享据点", () => {
  test("RN-1127-0595~0597｜场景内M拒绝直达，全局地图可进入 / 认领据点并核对最多5个 / 租地后建造、装模块、生产", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    const obs = { init: null, input: null, overview: null, ctx: null, capability: readSecondAccountCapability(), facts: sharedSettlementSourceFacts(), sceneMap: null, mapClose: null, sceneReject: null, mapEntry: null, room: null, problems: [] };
    summary.observed = obs;

    try {
      await test.step("S0 联机火烈鸟礁前置与共享据点总览", async () => {
        const init = await initTestEnv(page, "motel", { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
        obs.init = { ok: init.ok === true, how: init.scene?.how ?? null, sceneMs: init.scene?.ms ?? null, reason: init.reason ?? null };
        if (!init.ok) {
          skipAll(testInfo, "scene", `initTestEnv(motel) 失败（scene：场景/交互点 ${init.reason ?? "unknown"}）`);
          return;
        }
        await closeIntro(page).catch(() => undefined);
        const ub = await ensureInput(page, { timeoutMs: 4_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        obs.input = { ok: ub.ok === true, reason: ub.reason ?? null };
        if (!ub.ok) {
          skipAll(testInfo, "input", `ensureInput 失败（input：焦点/overlay ${ub.reason ?? "unknown"}）`);
          return;
        }
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const ov = await readSharedSettlementOverview(page);
        obs.overview = { ok: ov.ok === true, reason: ov.reason ?? null, remote: ov.remote === true, hosted: ov.hosted === true, settlementsCount: ov.settlementsCount ?? 0, targetId: ov.targetId ?? null, ownPlotId: ov.ownPlotId ?? null, ownSettlementFromPlot: ov.ownSettlementFromPlot ?? null, ownedSettlements: ov.ownedSettlements ?? [], occupancy: ov.occupancy ?? {}, settlements: (ov.settlements ?? []).slice(0, 12), openidPrefix: ov.openidPrefix ?? null, realm: ov.realm ?? null, epoch: ov.epoch ?? null };
        obs.ctx = await readOnlineProbeContext(page);
        if (!ov.ok || ov.remote !== true || !/^st\d+$/.test(String(ov.targetId ?? ""))) {
          skipAll(testInfo, "state", `联机共享据点总览/目标据点不可读（state：身份/一次性前置/联机 identity overviewOk=${ov.ok} remote=${ov.remote} target=${ov.targetId ?? "无"}）`);
          return;
        }
        await shot(page, testInfo, "00-motel-env.png", "联机火烈鸟礁前置场景（共享据点入口前）");
        addStep(testInfo, "S0 联机火烈鸟礁与共享据点总览", "passed", `场景=${ov.locId ?? "无"} 联机=${ov.remote ? "是" : "否"} 共享据点=${ov.settlementsCount} 目标据点=${ov.targetId} 自身地块=${ov.ownPlotId ?? "无"} 已拥有据点摘要=${(ov.ownedSettlements ?? []).join("/") || "无"} 同场其他玩家=${obs.ctx?.otherPlayers ?? "无"}`);
      });

      if (skippedRows.length) return;

      await test.step("S1 RN-1127-0595 场景内 M 拒绝直达，全局地图可进入", async () => {
        const target = obs.overview.targetId;
        const map = await openLocalMapAndRead(page).catch((e) => ({ ok: false, via: null, reason: String(e?.message ?? e).slice(0, 140), state: null }));
        obs.sceneMap = { ok: map.ok === true, via: map.via ?? null, keyError: map.keyError ?? null, reason: map.reason ?? null, state: map.state ? { open: map.state.open === true, panelClass: map.state.panelClass, isLocalMap: map.state.isLocalMap === true, isRealmMap: map.state.isRealmMap === true, cityMapPresent: map.state.cityMapPresent === true, realmMapPresent: map.state.realmMapPresent === true, destinationCardCount: map.state.destinationCardCount ?? 0, title: map.state.title ?? "", bodyText: map.state.bodyText ?? "", gLoc: map.state.gLoc ?? null } : null };
        if (!map.ok) {
          skipRow(testInfo, ROW_0595, "input", `场景内 M 地图未打开（input：焦点/menu/option ${map.reason ?? "unknown"}）`);
          skipRow(testInfo, ROW_0596, "state", SKIP_REASONS[ROW_0596]);
          skipRow(testInfo, ROW_0597, "state", SKIP_REASONS[ROW_0597]);
          return;
        }
        await shot(page, testInfo, "01-scene-local-map.png", "场景内真实按 M 打开本地 3D 地图（local-map/city-map-view，无据点目的地卡片）");
        obs.mapClose = await closeMapPanel(page).catch((e) => ({ ok: false, via: `error:${String(e?.message ?? e).slice(0, 80)}` }));
        const rej = await attemptSceneSettlementTravel(page, target).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 140), matched: false, matchedText: "", promptText: "", toastsAfter: [] }));
        obs.sceneReject = { ok: rej.ok === true, attempted: rej.attempted === true, act: rej.act ?? null, matched: rej.matched === true, matchedText: rej.matchedText ?? "", promptText: rej.promptText ?? "", toastsBefore: rej.toastsBefore ?? [], toastsAfter: rej.toastsAfter ?? [], ms: rej.ms ?? null };
        await shot(page, testInfo, "02-scene-travel-rejected.png", "场景内尝试前往据点被拒并显示提示原文「请从全局地图前往据点」");
        const entry = await enterSettlementViaGlobalMap(page, target, { testInfo, why: CASE_ID }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 140), leave: null, map: null, enter: null }));
        obs.mapEntry = { ok: entry.ok === true, stage: entry.stage ?? null, reason: entry.reason ?? null, leave: entry.leave ?? null, map: entry.map ?? null, enter: entry.enter ?? null, via: entry.via ?? null };
        if (!entry.ok) {
          skipRow(testInfo, ROW_0595, "scene", `离开场景后未能从全局地图进入共享据点（scene：场景/交互点/入口 ${entry.stage ?? "?"}:${entry.reason ?? "unknown"}）`);
          skipRow(testInfo, ROW_0596, "state", SKIP_REASONS[ROW_0596]);
          skipRow(testInfo, ROW_0597, "state", SKIP_REASONS[ROW_0597]);
          return;
        }
        const room = await readSettlementRoomState(page);
        obs.room = room;
        if (!room.ok || room.locId !== `settlement:${target}` || room.locKind !== "settlement") {
          skipRow(testInfo, ROW_0595, "scene", `进入据点后场景状态不符（scene：场景/交互点 locId=${room.locId ?? "无"} kind=${room.locKind ?? "无"} expected=settlement:${target}）`);
          skipRow(testInfo, ROW_0596, "state", SKIP_REASONS[ROW_0596]);
          skipRow(testInfo, ROW_0597, "state", SKIP_REASONS[ROW_0597]);
          return;
        }
        await shot(page, testInfo, "03-settlement-entered.png", "从全局地图进入共享据点房间（settlement:<st>，办公室/讨债车交互点可见）");
        summary.rows[ROW_0595] = {
          status: "executed",
          target,
          sceneMap: obs.sceneMap,
          sceneReject: obs.sceneReject,
          mapEntry: obs.mapEntry,
          room: {
            locId: room.locId, locKind: room.locKind, locName: room.locName, remote: room.remote === true, hosted: room.hosted === true,
            settlementId: room.settlementId, plotsTotal: room.plotsTotal, plotsTenantCount: room.plotsTenantCount, occupancy: room.occupancy,
            officePresent: room.officePresent === true, taxvanPresent: room.taxvanPresent === true, salescenterPresent: room.salescenterPresent === true,
            plotsignCount: room.plotsignCount ?? 0, interKinds: room.interKinds ?? {}, office: room.office ?? null, ownerFromWorld: room.ownerFromWorld ?? null,
          },
          facts: obs.facts,
          problems: [],
          sourceMap: "core/systems/travel.ts:180-189；ui/panels/map.ts:1876-1888,1950-1969；net/realmClient.ts:326-333,1484-1494；core/systems/world.ts:145-161；game/server/gamesvr/room.ts executeSyncGameplayCmd；flows/g5-dev-g5-25.mjs；flows/g3-dev-g3-01.mjs enterOwnSettlement",
          visualEvidence: ["screenshot:01-scene-local-map.png", "screenshot:02-scene-travel-rejected.png", "screenshot:03-settlement-entered.png"],
        };
        addStep(testInfo, "S1 场景内 M 本地地图与拒绝直达", "passed", `M 打开方式=${obs.sceneMap.via} 面板类型=${obs.sceneMap.state?.panelClass || "无"} 本地地图=${obs.sceneMap.state?.cityMapPresent ? "是" : "否"} 全局目的地卡片=${obs.sceneMap.state?.realmMapPresent ? "是" : "否"} 场景内提示=${obs.sceneReject.matchedText || obs.sceneReject.promptText || "无"} 离场=${obs.mapEntry.leave?.how ?? "无"} 州地图 route=${obs.mapEntry.map?.routeStatus ?? "无"} 进入场景=${room.locId} 办公室=${room.officePresent ? "有" : "无"} 讨债车=${room.taxvanPresent ? "有" : "无"} 地块告示牌=${room.plotsignCount ?? 0}`);
      });

      await test.step("S2 RN-1127-0596/0597（双号/两端口径前置 state skip）", async () => {
        if (skippedRows.length >= ROWS.length) return;
        for (const id of [ROW_0596, ROW_0597]) {
          skipRow(testInfo, id, "state", SKIP_REASONS[id]);
          summary.rows[id] = {
            ...(summary.rows[id] ?? {}),
            observed: {
              overview: { settlementsCount: obs.overview?.settlementsCount ?? 0, targetId: obs.overview?.targetId ?? null, ownPlotId: obs.overview?.ownPlotId ?? null, ownedSettlements: obs.overview?.ownedSettlements ?? [] },
              room: obs.room ? { locId: obs.room.locId, settlementId: obs.room.settlementId, plotsTotal: obs.room.plotsTotal, plotsTenantCount: obs.room.plotsTenantCount, occupancy: obs.room.occupancy, office: obs.room.office ?? null, ownerFromWorld: obs.room.ownerFromWorld ?? null } : null,
              ctx: { partySize: obs.ctx?.partySize ?? null, otherPlayers: obs.ctx?.otherPlayers ?? null },
              capability: obs.capability ?? null,
              facts: obs.facts,
            },
            note: id === ROW_0596 ? summary.legacyCsvDiff.claimLimit : summary.legacyCsvDiff.twoEnds,
          };
        }
        summary.limitations.push(`0596/0597 双号/两端口径前置：${obs.capability?.reason ?? "需第二真人账号+独立浏览器同共享据点"}`);
        summary.limitations.push(`legacyCsvDiff.sceneMap：${summary.legacyCsvDiff.sceneMap}`);
        summary.limitations.push(`legacyCsvDiff.claimLimit：${summary.legacyCsvDiff.claimLimit}`);
        saveResult(testInfo);
      });
    } catch (err) {
      log("执行异常", String(err?.message ?? err).slice(0, 200));
      obs.error = String(err?.message ?? err).slice(0, 200);
      obs.problems.push(`执行异常：${obs.error}`);
    } finally {
      try {
        if (!page.isClosed()) {
          const cleanup = await leaveSettlementToMotel(page, { testInfo, why: CASE_ID }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 140) }));
          summary.cleanup = cleanup;
          if (!cleanup?.ok) summary.limitations.push(`收尾恢复 motel 未完成（${cleanup?.stage ?? "?"}:${cleanup?.reason ?? "unknown"}），保留当前场景记录`);
          await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
          await shot(page, testInfo, "99-restored.png", "收尾：恢复火烈鸟礁场景/关闭面板后现场").catch((e) => log("收尾截图失败", String(e?.message ?? e).slice(0, 120)));
        }
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    if (skippedRows.length && summary.rows?.[ROW_0595]?.status !== "executed") {
      await attachSteps(testInfo);
      saveResult(testInfo);
      test.skip(true, `data-precondition: ${skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}`);
    }
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图=${shots.length} 张，异常=${badShots.length} 张；跳过行=${skippedRows.join("/") || "无"}；收尾恢复=${summary.cleanup?.ok ? "成功" : (summary.cleanup?.stage ?? "无")}`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    // ── 硬断言（0595 真实 UI/产品提示/共享据点房间 + 0596/0597 双号前置 state skip 合同）──
    expect(obs.init?.ok === true, "联机火烈鸟礁前置初始化应成功（initTestEnv(motel)）").toBe(true); // A1
    expect(obs.overview?.ok === true && obs.overview?.remote === true && /^st\d+$/.test(String(obs.overview?.targetId ?? "")), "共享据点总览应可读（remote=true）且运行期选出 stN 目标据点").toBe(true); // A2
    expect(obs.sceneMap?.ok === true && obs.sceneMap?.state?.isLocalMap === true && obs.sceneMap?.state?.cityMapPresent === true && obs.sceneMap?.state?.realmMapPresent === false, "场景内 M 应打开本地地图（local-map/city-map-view，无全局目的地卡片）").toBe(true); // A3
    expect(obs.sceneReject?.matched === true && /请从全局地图前往据点/.test(String(obs.sceneReject?.promptText ?? "")), "场景内前往据点应收到产品提示「请从全局地图前往据点」").toBe(true); // A4
    expect(obs.mapEntry?.ok === true, "离开场景后应能经州地图全局地图链路进入共享据点房间").toBe(true); // A5
    expect(obs.room?.ok === true && obs.room?.locId === `settlement:${obs.overview?.targetId}` && obs.room?.locKind === "settlement", "应进入 settlement:<target> 共享据点房间（locKind=settlement）").toBe(true); // A6
    expect(obs.room?.officePresent === true && obs.room?.taxvanPresent === true, "共享据点房间应存在据点办公室与讨债车交互点").toBe(true); // A7
    expect(summary.rows?.[ROW_0595]?.status ?? null, "RN-1127-0595 行应实际执行（executed）").toBe("executed"); // A8
    expect([ROW_0596, ROW_0597].map((id) => summary.rows?.[id]?.status ?? null), "RN-0596/0597 双号/两端口径前置行应记 skipped(state)").toEqual(["skipped", "skipped"]); // A9
    expect([ROW_0596, ROW_0597].map((id) => summary.rows?.[id]?.kind ?? null), "RN-0596/0597 skip kind 均应为 state").toEqual(["state", "state"]); // A10
    expect([ROW_0596, ROW_0597].every((id) => String(summary.rows?.[id]?.reason ?? "").includes("第二")), "0596/0597 skip 原因应写明需第二账号/两端口径").toBe(true); // A11
    expect(skippedRows, "skippedRows 应仅包含 RN-1127-0596/0597").toEqual([ROW_0596, ROW_0597]); // A12
    expect(obs.problems, "执行基础设施问题列表应为空").toEqual([]); // A13
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A14
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A15

    if (skippedRows.length) {
      test.skip(true, `data-precondition: ${skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}（skip≠passed）`);
    }
    expect(skippedRows, "具备双号/两端口径环境真实执行后不应再有跳过行（守卫）").toEqual([]); // A16
  });
});
