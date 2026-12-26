/**
 * ROW-271 RN-1127-0394~0396｜从土地规划桌打开土地规划 / 聚落内自己地块有归属标识 / 他人或无主地块的土地规划权限
 * 一句话目的：进入联机自有聚落（GM rent1 setup 生成自有地块+拖车住宅），验证自有住宅规划桌 owner 菜单 plan 打开建筑规划面板（拖车为「房屋规划面板」）、自有地块告示牌 prompt「土地规划」打开 build 土地规划面板（槽位/统计/主人五页动作）；核对自有地块归属标识与建筑场景呈现；站到他人/无主地块按 B 确认不会打开建造/土地规划面板。WI DEV-G3-01 batch=G3。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次前置：initTestEnv(motel) → ensureOwnPlotAndHome（无自有地块时 GM rent1 免地契租地 setup + reenter 同步，记录 summary.gm；失败 fallback base_prepare_rentals）→ enterOwnSettlement（产品 travel.go，按真实 locId=settlement:<st> 轮询就绪）；
 *   - 全部真实站位/交互：运行时查 loc.inter（planning 结构件 / plotsign / basepanel）+ prepareCityLootStand/standAtPlanningTable；交互走产品 actInteraction（ctl.interact），按 B 走 guard.act 真实 KeyB；不写死坐标；
 *   - 断言只读产品权威状态/DOM 契约：g.profile.sys.homes.plotId / runtime plotId、loc.def.kind、loc.def.zones、loc.grid.solids tag=base:<uid>、loc.inter basepanel/plotsign、面板 data-building-page / plot-scheme-view 槽位/统计/inspector 动作、按 B 后 panels/viewVisible/myPlotId；
 *   - 旧 CSV 口径差异（拖车规划桌标签、告示牌入口、归属标识锚点）只记 summary.legacyCsvDiff info，不放宽断言；
 *   - 每行操作前后成对截图（>1KB），result.json 增量中文 steps/shots，日志 [chain] ISO 行首；无 GM 写物品/现金。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：initTestEnv(motel,{force:true,ensureOnFoot:true}) → closeIntro → ensureInput → ensureOwnPlotAndHome → enterOwnSettlement(stN)
 *      断言：A1-A3 进入自有聚落 locId=settlement:<st>、locKind=settlement、plotId 与自有地块一致
 *      证据：00-own-home.png
 *   RN-1127-0394 从土地规划桌打开土地规划
 *      前置：自有住宅存在 planning 结构件（part:<uid>:planning）与自有地块 plotsign
 *      动作：standAtPlanningTable（拖车走 canSeeTrailerPlan 北墙内侧偏移）→ 截 01-planning-table-panel.png（plan 打开 building 规划面板）→ 关闭
 *            → standAtPlotSign（自有告示牌 prompt）→ 真实交互打开 build 面板 → 点选 plot:main 读 inspector owner 动作 → 截 02-land-planning-panel.png → 关闭
 *      断言：A4-A6 plan 菜单项/open/data-building-page=modules；A7-A11 告示牌 prompt=土地规划、build 面板/view/四槽位/已建+建筑件+施工条件统计；A12 owner 五页动作
 *      证据：01-planning-table-panel.png、02-land-planning-panel.png
 *      结果：记录面板标题/统计/动作实际值；旧标签差异记 legacyCsvDiff
 *   RN-1127-0395 聚落内自己地块有归属标识
 *      前置：自有地块 plotsign prompt、自有建筑投影/交互点
 *      动作：读 runtime 建筑投影与场景挂载（zone/panel_<uid>/base:<uid> solid/structurepart/basefixture）→ standAtOwnBuilding 截 03-own-plot-building.png、04-own-building-prompt.png
 *      断言：A13 plotsign prompt=土地规划；A14-A17 建筑 zone/panel/solid/structurepart 或 basefixture 呈现
 *      证据：03-own-plot-building.png、04-own-building-prompt.png
 *      结果：记录 uid/zone/panel/solids/supportCount
 *   RN-1127-0396 他人或无主地块的土地规划权限
 *      前置：自有聚落内找到非本人地块（优先无主空地，其次其他租户）及其 plotsign
 *      动作：站到该地块告示牌 → 截 05-foreign-plot-before.png → guard.act 真实按 KeyB → 800ms 观察窗 → 截 06-foreign-plot-after-b.png
 *      断言：A18 位于非本人地块；A19 该 plotsign prompt 非「土地规划」；A20-A23 按 B 后无 build 面板/plot-scheme-view/panels 无 build、myPlotId 未变
 *      证据：05-foreign-plot-before.png、06-foreign-plot-after-b.png
 *      结果：记录实际提示原文（可为空）与 panels/toasts/alerts
 *   Z 收尾：closeVisiblePanels → 截 99-restored.png → attach(steps)+result.json → skippedRows 硬断言 → 统一硬断言
 *
 * 前置 / 硬失败条件（零 skip；GM rent1 自有地块 + travel.go 进聚落 + 运行时站位/TP 构造优先；行级缺口记 failed 步骤，末尾 A25 expect(skippedRows).toEqual([]) 硬断言判失败）：
 *   - scene：initTestEnv(motel) 失败；enterOwnSettlement 失败；非本人地块无法安全站立（scene：场景/交互点/站位）
 *   - input：ensureInput 失败；规划桌/告示牌/建筑站位与菜单未就绪；真实交互未命中（input：菜单/站位/option）
 *   - state：GM rent1 未同步自有地块/住宅或无自有建筑；自有聚落内找不到非本人地块/plotsign（state：租地/建筑/身份）
 *   - inventory：不消耗（无 GM 物品/现金）
 *
 * 资源预算：持久化自有地块+住宅（GM rent1 仅首次创建，后续复用，不回滚）；不消耗道具/现金；不改产品、不发起平台跑测。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-own-home.png、01-planning-table-panel.png、02-land-planning-panel.png、03-own-plot-building.png、
 *   04-own-building-prompt.png、05-foreign-plot-before.png、06-foreign-plot-after-b.png、99-restored.png
 *
 * 断言顺序：所有行动作/截图/落盘 → 行级缺口记录 failed 步骤 → 统一硬断言（A1-A25，按 // A* 行号同步 assert.json）→ A25 判 skippedRows 为空。
 * 预期耗时：约 2–3 分钟（initTestEnv/租地 30-60s + 进据点 travel 15-35s + 三行交互/截图 30-50s；test.setTimeout 480s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { readInteraction, actInteraction } from "../flows/ui-bridge.mjs";
import {
  ensureOwnPlotAndHome, enterOwnSettlement, readBaseRuntime, standAtPlanningTable, standAtPlotSign,
  standAtOwnBuilding, readBuildingPanel, readPlotSchemePanel, closeBuildingPanel, closeBuildPanel,
  closeVisiblePanels, selectPlotTile, pressWorldKey, readUiSnapshot, findForeignPlot, tpInsidePlot,
} from "../flows/g3-dev-g3-01.mjs";

const CASE_ID = "ROW-271";
const CASE_IDS = ["RN-1127-0394", "RN-1127-0395", "RN-1127-0396"];
const EXPECTED_SHOTS = [
  "00-own-home.png", "01-planning-table-panel.png", "02-land-planning-panel.png",
  "03-own-plot-building.png", "04-own-building-prompt.png",
  "05-foreign-plot-before.png", "06-foreign-plot-after-b.png", "99-restored.png",
];

const steps = [];
const shots = [];
const summary = {
  wi: "DEV-G3-01", rows: {}, gm: [], cleanup: null, observed: {},
  legacyCsvDiff: {
    planningTable: "拖车规划结构件标签为「房屋规划面板」/选项「房屋规划」，done 打开 building 面板 planningOnly（tab=modules）；非拖车住宅为「土地规划桌」/「打开土地规划」。旧 CSV「土地规划桌/打开土地规划」按当前源码（structureParts.ts:32-33,63,105）。",
    plotsignEntry: "自有地块告示牌 prompt「土地规划」→ openPanel(build)；他人/无主 prompt「租用或搬迁地块」→ openPanel(rent)（base/index.ts:397-408）。",
    ownershipMarker: "旧 CSV「地面标识贴图」当前源码无独立 DOM/状态锚点；以 plotsign 归属 prompt + 地块 zone + 场景建筑区/交互点/碰撞 tag 呈现为判据。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0394~0396｜从土地规划桌打开土地规划 / 聚落内自己地块有归属标识 / 他人或无主地块的土地规划权限",
      module: "基地经营与黑市劫案",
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
const markRowFailed = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "failed", kind, reason };
  addStep(testInfo, id, "failed", `前置未满足(${kind}): ${reason}`);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-271｜土地规划入口、归属标识与非主人权限", () => {
  test("RN-1127-0394~0396｜从土地规划桌打开土地规划 / 聚落内自己地块有归属标识 / 他人或无主地块的土地规划权限", async ({ game }, testInfo) => {
    test.setTimeout(480_000);
    const { page } = game;
    saveResult(testInfo);

    const shot = async (name, label) => {
      const file = testInfo.outputPath(name);
      let size = 0;
      for (let i = 0; i < 2; i += 1) {
        await page.screenshot({ path: file }).catch(() => undefined);
        try { size = fs.statSync(file).size; } catch { size = 0; }
        if (size > 1_000) break;
        await page.waitForTimeout(300);
      }
      if (size <= 1_000) throw new Error(`证据截图异常：${name}（${size} 字节）`);
      shots.push({ name, label, path: file, size });
      log("shot", name, `${size}B`, label);
      await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
      saveResult(testInfo);
      return file;
    };

    try {
      // ── S0 前置 ──
      const init = await initTestEnv(page, "motel", { force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
      addStep(testInfo, "S0 场景前置", init.ok ? "passed" : "failed", `initTestEnv(motel) 就绪=${init.ok ? "是" : "否"} 方式=${init.scene?.how ?? "无"} 原因=${init.reason ?? "无"}`);
      if (!init.ok) {
        for (const id of CASE_IDS) markRowFailed(testInfo, id, "scene", `initTestEnv(motel) 失败：${init.reason ?? "unknown"}`);
        throw new Error( `前置未满足(scene): 环境初始化失败（${init.reason ?? "unknown"}）`);
      }
      await closeIntro(page);
      const ub = await ensureInput(page, { timeoutMs: 5_000 });
      if (!ub.ok) {
        for (const id of CASE_IDS) markRowFailed(testInfo, id, "input", `输入被阻塞：${ub.reason ?? ub.overlay?.state ?? "unknown"}`);
        throw new Error( `前置未满足(input): 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
      }
      const own = await ensureOwnPlotAndHome(page, { summary, testInfo, why: CASE_ID });
      if (!own.ok) {
        for (const id of CASE_IDS) markRowFailed(testInfo, id, "state", `自有地块/住宅无法准备：${own.reason ?? "unknown"}`);
        throw new Error( `前置未满足(state): 自有地块/住宅无法准备（${own.reason ?? "unknown"}）`);
      }
      const settlementId = own.state.settlementId;
      const ownPlotId = own.state.plotId;
      const enter = await enterOwnSettlement(page, settlementId, { testInfo, why: `${CASE_ID}:enter`, timeoutMs: 120_000 });
      addStep(testInfo, "S0 进入自有聚落", enter.ok ? "passed" : "failed", `目标据点=${settlementId} 方式=${enter.how ?? "无"} 场景=${enter.locId ?? "无"} 原因=${enter.reason ?? "无"}`);
      if (!enter.ok) {
        for (const id of CASE_IDS) markRowFailed(testInfo, id, "scene", `进入自有聚落 ${settlementId} 失败：${enter.reason ?? "unknown"}`);
        throw new Error( `前置未满足(scene): 进入自有聚落失败（${enter.reason ?? "unknown"}）`);
      }
      const rt = await readBaseRuntime(page);
      if (!rt?.ok) {
        for (const id of CASE_IDS) markRowFailed(testInfo, id, "scene", `据点运行态不可读：${rt?.reason ?? "unknown"}`);
        throw new Error( "前置未满足(scene): 据点运行态不可读");
      }
      summary.observed.ownPlotId = ownPlotId;
      summary.observed.settlementId = settlementId;
      summary.observed.entry = {
        locId: rt.locId ?? null,
        locKind: rt.locKind ?? null,
        locName: rt.locName ?? null,
        plotId: rt.plotId ?? null,
        ownPlotId,
        expectedLocId: `settlement:${settlementId}`,
        playerPlotId: rt.playerPlotId ?? null,
        buildingCount: (rt.buildings ?? []).length,
      };
      await shot("00-own-home.png", "进入自有聚落（自有住宅/地块场景）");
      addStep(testInfo, "S0 自有聚落就绪", "passed", `场景=${rt.locId ?? "无"} 类型=${rt.locKind ?? "无"} 自有地块=${rt.plotId ?? "无"} 建筑数=${(rt.buildings ?? []).length}`);

      // ── RN-1127-0394 从土地规划桌打开土地规划 ──
      await test.step("RN-1127-0394 从土地规划桌打开土地规划", async () => {
        const planB = (rt.buildings ?? []).find((b) => b.planning) ?? null;
        if (!planB) {
          markRowFailed(testInfo, "RN-1127-0394", "state", "自有住宅缺少规划桌/房屋规划面板交互点（planning 结构件）");
          return;
        }
        const stand = await standAtPlanningTable(page, { uid: planB.uid, item: planB.item, testInfo, reason: "ROW-271:0394:planning" });
        if (!stand.ok) {
          markRowFailed(testInfo, "RN-1127-0394", "input", `规划桌交互站位/菜单未就绪：${stand.reason ?? "unknown"}`);
          return;
        }
        const menu = stand.menu ?? await readInteraction(page, stand.target.id);
        const optionIds = (menu?.options ?? []).map((o) => o.id);
        const optionTexts = (menu?.options ?? []).map((o) => o.text);
        const planOpt = (menu?.options ?? []).find((o) => o.id === "plan" && !o.blocked) ?? null;
        let planAct = null;
        let planPanel = null;
        if (planOpt) {
          planAct = await actInteraction(page, stand.target.id, "plan");
          const opened = await pollUntil(() => readBuildingPanel(page), (p) => Boolean(p && p.open && p.viewVisible), {
            timeoutMs: 8_000, pollMs: 150, label: "ROW-271:plan-panel", log: false,
          });
          planPanel = opened.value ?? (await readBuildingPanel(page));
        }
        await shot("01-planning-table-panel.png", "自有住宅规划桌交互打开建筑规划面板（房屋规划面板）");
        await closeBuildingPanel(page, { timeoutMs: 2_500 });

        const ownSign = await standAtPlotSign(page, ownPlotId, { testInfo, reason: "ROW-271:0394:own-sign" });
        let signAct = null;
        let buildPanel = null;
        let ownerActions = [];
        if (ownSign.ok) {
          signAct = await actInteraction(page, ownSign.sign.id, ownSign.optionId);
          const openedB = await pollUntil(() => readPlotSchemePanel(page), (p) => Boolean(p && p.open && p.viewVisible), {
            timeoutMs: 8_000, pollMs: 150, label: "ROW-271:build-panel", log: false,
          });
          buildPanel = openedB.value ?? (await readPlotSchemePanel(page));
          if (buildPanel?.open) {
            const sel = await selectPlotTile(page, "main", { timeoutMs: 4_000 });
            const panelMain = sel.panel ?? buildPanel;
            ownerActions = (panelMain.inspectorActions ?? []).map((a) => a.actionId).filter(Boolean);
            if (ownerActions.length) summary.observed.ownerActionTexts = (panelMain.inspectorActions ?? []).map((a) => a.label);
          }
        }
        await shot("02-land-planning-panel.png", buildPanel?.open ? "自有地块告示牌「土地规划」打开土地规划面板（槽位/统计/主人操作）" : "自有地块告示牌交互后土地规划面板未打开现场");
        await closeBuildPanel(page, { timeoutMs: 2_500 });

        summary.observed.p0394 = {
          attempted: true,
          buildingUid: planB.uid, buildingItem: planB.item,
          planningPartId: planB.planning?.id ?? null,
          planMenuOptions: optionIds,
          planMenuTexts: optionTexts,
          planActOk: planAct ? planAct.ok !== false : false,
          planPanelOpen: Boolean(planPanel?.open),
          planPanelViewVisible: Boolean(planPanel?.viewVisible),
          planPanelPage: planPanel?.pageAttr ?? null,
          planPanelTitle: planPanel?.title ?? "",
          ownSignOk: ownSign.ok,
          ownSignReason: ownSign.reason ?? null,
          ownSignPrompt: ownSign.promptText ?? "",
          signActOk: signAct ? signAct.ok !== false : false,
          buildPanelOpen: Boolean(buildPanel?.open),
          buildViewVisible: Boolean(buildPanel?.viewVisible),
          buildTitle: buildPanel?.title ?? "",
          buildTileKeys: (buildPanel?.tiles ?? []).map((t) => t.tile),
          buildStatIds: (buildPanel?.stats ?? []).map((s) => s.id),
          buildStatTexts: (buildPanel?.stats ?? []).map((s) => `${s.label}:${s.value}`),
          ownerActions,
          ownerActionTexts: summary.observed.ownerActionTexts ?? [],
        };
        const p = summary.observed.p0394;
        const rowOk = p.planPanelOpen && p.planPanelPage === "modules" && ownSign.ok && p.buildPanelOpen && p.buildViewVisible && p.ownerActions.length >= 5;
        summary.rows["RN-1127-0394"] = { status: "executed", expected: "自有规划桌 plan 打开规划面板 + 自有告示牌土地规划打开 build 面板含 owner 操作项", actual: { planPanelPage: p.planPanelPage, ownSignPrompt: p.ownSignPrompt, buildPanelOpen: p.buildPanelOpen, ownerActions: p.ownerActions } };
        addStep(testInfo, "RN-1127-0394 土地规划入口", rowOk ? "passed" : "failed",
          `规划桌菜单=${optionIds.join("/") || "无"} 规划面板页=${p.planPanelPage ?? "无"} 告示牌提示=${p.ownSignPrompt || "无"} 土地规划面板=${p.buildPanelOpen ? "已打开" : "未打开"} 主人动作=${p.ownerActions.join("/") || "无"}`);
      });

      // ── RN-1127-0395 聚落内自己地块有归属标识 ──
      await test.step("RN-1127-0395 聚落内自己地块有归属标识", async () => {
        const rt2 = await readBaseRuntime(page);
        const b2 = (rt2?.buildings ?? []).find((b) => b.uid === summary.observed.p0394?.buildingUid)
          ?? (rt2?.buildings ?? []).find((b) => b.planning)
          ?? (rt2?.buildings ?? [])[0] ?? null;
        const p0394 = summary.observed.p0394;
        let signPrompt = p0394?.ownSignPrompt ?? "";
        if (!p0394?.ownSignOk) {
          const s2 = await standAtPlotSign(page, ownPlotId, { testInfo, reason: "ROW-271:0395:own-sign" });
          if (s2.ok) signPrompt = s2.promptText ?? "";
        }
        const standB = await standAtOwnBuilding(page, { uid: b2?.uid ?? p0394?.buildingUid, testInfo, reason: "ROW-271:0395:building" });
        let buildingMenu = null;
        if (standB.ok) {
          buildingMenu = await readInteraction(page, standB.target.id).catch(() => null);
          await shot("03-own-plot-building.png", "自有聚落内自己地块上的建筑在场景中呈现");
          await shot("04-own-building-prompt.png", "站到自有建筑前显示建筑交互菜单");
        }
        const supportCount = (b2?.planning ? 1 : 0) + (b2?.doors?.length ?? 0) + (b2?.fixtures?.length ?? 0);
        summary.observed.p0395 = {
          signPrompt,
          building: {
            projected: Boolean(b2),
            uid: b2?.uid ?? null,
            item: b2?.item ?? null,
            hasZone: Boolean(b2?.zone),
            hasPanel: Boolean(b2?.panel),
            hasSolid: (b2?.solids ?? 0) > 0,
            solids: b2?.solids ?? 0,
            supportCount,
            panelId: b2?.panel?.id ?? null,
            planningId: b2?.planning?.id ?? null,
            standOk: standB.ok,
            standReason: standB.reason ?? null,
            menuOptionIds: (buildingMenu?.options ?? []).map((o) => o.id),
          },
        };
        const b = summary.observed.p0395.building;
        const rowOk = String(signPrompt || "").includes("土地规划") && b.projected && b.hasZone && b.hasPanel && b.hasSolid && supportCount > 0;
        summary.rows["RN-1127-0395"] = { status: "executed", expected: "自己地块显示归属标识且建筑在场景呈现", actual: { signPrompt, building: b } };
        addStep(testInfo, "RN-1127-0395 归属标识与建筑呈现", rowOk ? "passed" : "failed",
          `告示牌提示=${signPrompt || "无"} 建筑=${b.uid ?? "无"} 区域=${b.hasZone ? "有" : "无"} 面板交互=${b.hasPanel ? "有" : "无"} 碰撞=${b.solids} 结构件=${supportCount}`);
      });

      // ── RN-1127-0396 他人或无主地块的土地规划权限 ──
      await test.step("RN-1127-0396 他人或无主地块的土地规划权限", async () => {
        const foreign = await findForeignPlot(page, ownPlotId, { settlementId });
        if (!foreign) { markRowFailed(testInfo, "RN-1127-0396", "state", "自有聚落内未找到非本人地块"); return; }
        if (!foreign.sign) { markRowFailed(testInfo, "RN-1127-0396", "state", `非本人地块 ${foreign.id} 缺少地块告示牌交互点`); return; }
        let fStand = await standAtPlotSign(page, foreign.id, { testInfo, reason: "ROW-271:0396:foreign-sign", distance: 1.4 });
        if (!fStand.ok) { markRowFailed(testInfo, "RN-1127-0396", "input", `非本人地块告示牌站位/菜单未就绪：${fStand.reason ?? "unknown"}`); return; }
        let rtF = await readBaseRuntime(page);
        if (!rtF?.playerPlotId || rtF.playerPlotId === ownPlotId) {
          const tp = await tpInsidePlot(page, foreign.id, { testInfo, reason: "ROW-271:0396:tp" }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          const again = tp.ok ? await standAtPlotSign(page, foreign.id, { testInfo, reason: "ROW-271:0396:foreign-sign2", distance: 1.4 }) : { ok: false };
          if (again.ok) fStand = again;
          rtF = await readBaseRuntime(page);
        }
        if (!rtF?.playerPlotId || rtF.playerPlotId === ownPlotId) {
          markRowFailed(testInfo, "RN-1127-0396", "scene", `无法站到非本人地块（当前地块=${rtF?.playerPlotId ?? "无"}，目标=${foreign.id}）`);
          return;
        }
        await shot("05-foreign-plot-before.png", "站到他人/无主地块按 B 之前（地块告示牌提示）");
        const promptText = fStand.promptText ?? "";
        await pressWorldKey(page, "KeyB", { testInfo, reason: "ROW-271:0396:key-b" });
        await page.waitForTimeout(800);
        const afterRt = await readBaseRuntime(page);
        const ui = await readUiSnapshot(page);
        const bs = await readPlotSchemePanel(page);
        const bd = await readBuildingPanel(page);
        await shot("06-foreign-plot-after-b.png", "站到他人/无主地块按 B 之后（未打开土地规划面板）");
        summary.observed.p0396 = {
          plotId: foreign.id,
          kind: foreign.kind,
          tenant: foreign.tenant ?? null,
          claim: foreign.claim ?? null,
          playerPlotId: rtF.playerPlotId ?? null,
          inForeignPlot: rtF.playerPlotId === foreign.id,
          promptText,
          after: {
            panels: ui.panels ?? [],
            panelsHasBuild: (ui.panels ?? []).includes("build"),
            buildPanelOpen: Boolean(bs?.open),
            buildViewVisible: Boolean(bs?.viewVisible),
            buildingPanelOpen: Boolean(bd?.open),
            toasts: ui.toasts ?? [],
            alerts: ui.alerts ?? [],
            myPlotIdAfter: afterRt?.plotId ?? null,
            playerPlotIdAfter: afterRt?.playerPlotId ?? null,
          },
        };
        const o = summary.observed.p0396;
        const rowOk = o.inForeignPlot && !String(promptText).includes("土地规划") && !o.after.panelsHasBuild && !o.after.buildPanelOpen && !o.after.buildViewVisible && o.after.myPlotIdAfter === ownPlotId;
        summary.rows["RN-1127-0396"] = { status: "executed", expected: "他人/无主地块不可打开土地规划/建造，记录实际提示", actual: o };
        addStep(testInfo, "RN-1127-0396 非本人地块按 B", rowOk ? "passed" : "failed",
          `站位地块=${o.playerPlotId ?? "无"}（${foreign.kind}） 告示牌提示=${promptText || "无"} 按B后可见面板=${(o.after.panels ?? []).join("/") || "无"} 土地规划面板=${o.after.buildPanelOpen ? "已打开" : "未打开"} 我的地块=${o.after.myPlotIdAfter ?? "无"}`);
      });
    } finally {
      try {
        const left = await closeVisiblePanels(page).catch(() => []);
        summary.cleanup = { panelsAfterClose: left, note: "GM rent1 仅用于免地契租地 setup；自有地块/住宅为持久资产不回滚；未改产品" };
        await shot("99-restored.png", "收尾关闭全部面板后的据点场景").catch((err) => log("收尾截图失败", String(err?.message ?? err)));
      } catch { /* cleanup best-effort */ }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    const skippedRows = CASE_IDS.filter((id) => summary.rows[id]?.status !== "executed");
    addStep(testInfo, "Z 汇总", skippedRows.length ? "failed" : "passed", `已执行行=${CASE_IDS.filter((id) => summary.rows[id]?.status === "executed").join("/") || "无"} 未执行行=${skippedRows.join("/") || "无"}`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    // [全 skip 零容忍] 移除跳过用例落地：行级缺口已记 failed，由末尾 expect(skippedRows).toEqual([]) 硬断言判失败

    const obs = summary.observed;
    const shotByName = new Map(shots.map((s) => [s.name, s]));
    const badShots = EXPECTED_SHOTS.filter((name) => {
      const s = shotByName.get(name);
      return !s || !s.path || !fs.existsSync(s.path) || s.size <= 1_000;
    });
    const p0394 = obs.p0394 ?? {};
    const p0395 = obs.p0395 ?? { building: {} };
    const p0396 = obs.p0396 ?? { after: {} };
    const ownPlot = obs.ownPlotId ?? null;

    expect(obs.entry?.locId === obs.entry?.expectedLocId, `进入自有聚落 locId 应为 settlement:${obs.settlementId}（实际=${obs.entry?.locId ?? "无"}）`).toBe(true); // A1
    expect(obs.entry?.locKind ?? null, `自有聚落场景类型应为 settlement（实际=${obs.entry?.locKind ?? "无"}）`).toBe("settlement"); // A2
    expect((obs.entry?.plotId ?? null) === ownPlot, `自有地块 plotId 应与租赁结果一致（实际=${obs.entry?.plotId ?? "无"}，期望=${ownPlot ?? "无"}）`).toBe(true); // A3
    expect(p0394.planMenuOptions ?? [], "自有住宅规划桌 owner 菜单应包含 plan 选项").toContain("plan"); // A4
    expect(p0394.planPanelOpen ?? false, "触发规划桌 plan 后应打开 building 规划面板").toBe(true); // A5
    expect(p0394.planPanelPage ?? null, "拖车规划面板 data-building-page 应为 modules（房屋规划面板）").toBe("modules"); // A6
    expect(String(p0394.ownSignPrompt ?? ""), "自有地块告示牌 prompt 应包含「土地规划」").toContain("土地规划"); // A7
    expect(p0394.buildPanelOpen ?? false, "自有地块告示牌真实交互后应打开 build 土地规划面板").toBe(true); // A8
    expect(p0394.buildViewVisible ?? false, "土地规划面板 plot-scheme-view 应可见").toBe(true); // A9
    expect((p0394.buildTileKeys ?? []).slice().sort(), "土地规划面板槽位应覆盖 main/wall/left/right").toEqual(["plot:left", "plot:main", "plot:right", "plot:wall"]); // A10
    expect((p0394.buildStatIds ?? []).slice().sort(), "土地规划面板统计应含 已建(built)/建筑件(parts)/施工条件(cond)").toEqual(["built", "cond", "parts"]); // A11
    expect((p0394.ownerActions ?? []).slice().sort(), "选中已建建筑后土地规划面板应含 owner 五页动作 open-security/open-modules/open-storage/open-cash/open-cargo").toEqual(["open-cargo", "open-cash", "open-modules", "open-security", "open-storage"]); // A12
    expect(String(p0395.signPrompt ?? ""), "0395 自有地块告示牌 prompt 应包含「土地规划」作为归属标识").toContain("土地规划"); // A13
    expect(p0395.building?.hasZone ?? false, "自有建筑应在场景中挂载 zone（id=uid）").toBe(true); // A14
    expect(p0395.building?.hasPanel ?? false, "自有建筑应存在 basepanel 交互点 panel_<uid>").toBe(true); // A15
    expect(p0395.building?.hasSolid ?? false, "自有建筑应生成 base:<uid> 碰撞体").toBe(true); // A16
    expect(p0395.building?.supportCount ?? 0, "自有建筑应至少呈现 1 个 structurepart/basefixture（规划件/门/家具）").toBeGreaterThan(0); // A17
    expect(p0396.inForeignPlot ?? false, "0396 应真实站在非本人地块上（playerPlotId=非本人 plot）").toBe(true); // A18
    expect(String(p0396.promptText ?? ""), "他人/无主地块告示牌 prompt 不应出现「土地规划」").not.toContain("土地规划"); // A19
    expect(p0396.after?.buildPanelOpen ?? false, "非本人地块按 B 不应打开 build 土地规划面板").toBe(false); // A20
    expect(p0396.after?.buildViewVisible ?? false, "非本人地块按 B 不应出现 plot-scheme-view").toBe(false); // A21
    expect(p0396.after?.panelsHasBuild ?? true, "非本人地块按 B 后可见面板列表不应含 build").toBe(false); // A22
    expect((p0396.after?.myPlotIdAfter ?? null) === ownPlot, `非本人地块按 B 后自有地块 plotId 不应改变（实际=${p0396.after?.myPlotIdAfter ?? "无"}，期望=${ownPlot ?? "无"}）`).toBe(true); // A23
    expect(badShots.map((s) => s), "证据截图缺失或过小（>1KB）").toEqual([]); // A24
    expect(skippedRows, "三行业务均应真实执行（不允许行跳过冒充通过）").toEqual([]); // A25
  });
});
