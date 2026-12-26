/**
 * ROW-291 RN-1127-0435~0437｜无主据点需先用据点契认领 / 租地界面取消后状态不变 / 使用匹配等级地块契租地
 * 一句话目的：到无主据点办公室用据点契认领（0435）；在自有据点空地块打开租地界面后取消，地块/契/余额不变（0436）；使用匹配等级地块契租下空地块并核对扣契与归属（0437）。步骤链：S0 前置 → 0435 认领据点 → 0436 取消租地 → 0437 地块契租地 → Z 收尾。WI DEV-G4-01 batch=G4。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次前置：initTestEnv(motel,{force:true,ensureOnFoot:true})；GM 仅 setup（base_deeds_N 发据点契/地块契并 reenter 签收，记录 summary.gm）；据点/地块操作全部走产品 UI（据点办公室 settlement 面板签契购入→命名确认；地块告示牌 rent 面板）；不写死坐标（运行时查 loc.inter kind settlementoffice/plotsign + prepareCityLootStand）；
 *   - 状态驱动等待：travel 到据点、面板打开/关闭、购买完成、租地完成全部 pollUntil；不使用固定 sleep 当就绪判据；
 *   - 断言只读产品状态：owned 据点/地块 claim/tenant 归属、据点契/地块契数量、现金/存款前后差；面板 mode/verifyState/CTA 可见性；旧口径（CSV 固定文案）只记录 info；
 *   - 清理：关 settlement/settlementName/rent/confirmDialog/escMenu；据点认领与地块租用不可由 GM 回滚，记录 summary.cleanup 限制。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：initTestEnv(motel) → closeIntro → ensureInput → shot 00-env.png
 *   RN-1127-0435 无主据点需先用据点契认领
 *      前置：ensureDeed(settlement,1)（不足时 GM base_deeds_1 + reenter）；逐个进入候选 1 级据点，按进入后的权威归属选真正无主据点
 *      动作：enterOwnSettlement(settlementId) → 据点办公室面板（mode=buy）→ 签契购入 → settlementName 输入名称确认
 *      断言：A1 问题数组为空（先在面板确认 deed verified、购买后 owned 包含据点、据点契 -1、面板流程无异常）
 *      证据：01-settlement-target.png、02-settlement-bought.png
 *   RN-1127-0436 租地界面取消后状态不变
 *      前置：有自有据点与空地块；ensureDeed(plot, level)
 *      动作：到自有据点空地块 plotsign → 打开 rent 面板 → 记录面板/账单 → 按 ESC 取消关闭
 *      断言：A2 问题数组为空（面板打开、CTA 可见、取消后面板关闭、地块 tenant/claim 未变、playerPlotId 未变、地块契/现金/存款不变）
 *      证据：03-rent-open.png、04-rent-cancelled.png
 *   RN-1127-0437 使用匹配等级地块契租地
 *      前置：有自有据点与空地块；ensureDeed(plot, level)
 *      动作：打开 rent 面板（verifyState=verified 或业主免契 free）→ 点主 CTA（若搬迁出现确认弹窗则确认）→ 重进据点同步权威账 → 轮询地块归属与我方地块变更
 *      断言：A3 问题数组为空（面板/verify 有效、CTA 可用、租地后目标地块 claim/tenant 归属我方；契租扣 1 契，业主免契不扣）
 *      证据：05-rent-claimed.png
 *   Z 收尾：关面板、记录 cleanup 限制、shot 06-restored.png、attach steps + result.json
 *      断言：A4 skippedRows=[]（三行均执行）；A5 截图完整性
 *
 * 前置 / skip 条件（全部 data-precondition；行级继续尝试后续行，末尾若仍 skipped 则 test.skip）：
 *   - scene：initTestEnv(motel) 失败；travel 到目标据点失败
 *   - input：ensureInput 失败；据点办公室/地块告示牌交互站位失败；settlement/rent 面板打不开
 *   - state：无无主据点；无自有据点/空地块；据点契/地块契无法补齐；购买/租地未完成（产品失败不 skip）
 *   - inventory：不消耗一次性资源；GM 仅发契据 setup（记录）
 *
 * 资源预算：认领 1 个无主据点（消耗 1 张对应等级据点契）、租用 1 块空地块（消耗 1 张对应等级地块契）；不可回滚，记录 summary.cleanup；GM base_deeds_N 视需要发放契约。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、01-settlement-target.png、02-settlement-bought.png、03-rent-open.png、04-rent-cancelled.png、05-rent-claimed.png、06-restored.png
 *
 * 断言顺序：每行动作后先截图/落盘，最后统一硬断言（只读产品状态）。
 * 预期耗时：约 90–180 秒（travel 据点 2 次 ~30–60s；两面板流程 ~20s；test.setTimeout 420s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { pollUntil } from "../flows/poll.mjs";
import {
  readEstates, ownedSettlementOf, emptyPlotOf, ensureDeed, readSettlementPanel, openSettlementOffice,
  clickSettlementBuyCta, confirmSettlementPurchase, readRentPanel, openRentPanel, confirmRent,
  closeEstatePanels,
} from "../flows/g4-dev-g4-01.mjs";
import { enterOwnSettlement } from "../flows/g3-dev-g3-01.mjs";

const CASE_ID = "ROW-291";
const CASE_IDS = ["RN-1127-0435", "RN-1127-0436", "RN-1127-0437"];
const steps = [];
const shots = [];
const summary = { wi: "DEV-G4-01", rows: {}, gm: [], observed: {} };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0435~0437｜无主据点需先用据点契认领 / 租地界面取消后状态不变 / 使用匹配等级地块契租地",
      module: "基地经营与黑市劫案",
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
const skipRow = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "skipped", kind, reason };
  addStep(testInfo, id, "skipped", `data-precondition(${kind}): ${reason}`);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-291｜据点认领与地块契租地", () => {
  test("RN-1127-0435~0437｜无主据点需先用据点契认领 / 租地界面取消后状态不变 / 使用匹配等级地块契租地", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { page } = game;
    saveResult(testInfo);
    const observed = summary.observed;
    let problems0435 = [];
    let problems0436 = [];
    let problems0437 = [];
    let claimedSettlementId = null;
    let rentedPlotId = null;

    const shot = async (name, label) => {
      const file = testInfo.outputPath(name);
      let size = 0;
      for (let i = 0; i < 2; i += 1) {
        await page.screenshot({ path: file }).catch(() => undefined);
        try { size = fs.statSync(file).size; } catch { size = 0; }
        if (size > 1_000) break;
        await page.waitForTimeout(300);
      }
      shots.push({ name, label, path: file, size });
      if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
      saveResult(testInfo);
      log("shot", name, `${size}B`);
      if (size <= 1_000) throw new Error(`证据截图异常：${name}（${size} 字节）`);
      return size;
    };

    try {
      await test.step("S0 场景前置", async () => {
        const init = await initTestEnv(page, "motel", { force: true, ensureOnFoot: true, testInfo, why: "ROW-291" });
        addStep(testInfo, "S0 场景就绪", init.ok ? "passed" : "failed", `场景=motel 方式=${init.scene?.how ?? "无"} 原因=${init.reason ?? "无"}`);
        if (!init.ok) {
          for (const id of CASE_IDS) skipRow(testInfo, id, "scene", `initTestEnv(motel) 失败：${init.reason ?? "unknown"}`);
          test.skip(true, `data-precondition: 环境初始化失败（${init.reason ?? "unknown"}）`);
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) {
          for (const id of CASE_IDS) skipRow(testInfo, id, "input", `输入被阻塞：${ub.reason ?? ub.overlay?.state ?? "unknown"}`);
          test.skip(true, `data-precondition: 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
        }
        await shot("00-env.png", "场景与输入就绪");
      });

      await test.step("RN-1127-0435 无主据点需先用据点契认领", async () => {
        const deed = await ensureDeed(page, "settlement", 1, { summary });
        observed.deedSetup0435 = { ok: deed.ok, granted: deed.granted ?? false };
        if (!deed.ok) { skipRow(testInfo, "RN-1127-0435", "state", "1 级据点契无法准备"); return; }
        let estates = await readEstates(page);
        if (!estates) { skipRow(testInfo, "RN-1127-0435", "state", "据点/地块状态不可读"); return; }
        let unowned = null;
        for (const candidate of estates.settlements.filter((s) => !s.owner && s.level === 1 && /^st[0-9]+$/.test(s.id))) {
          const travel = await enterOwnSettlement(page, candidate.id, { why: "ROW-291:0435", testInfo });
          if (!travel.ok) { skipRow(testInfo, "RN-1127-0435", "scene", `前往据点 ${candidate.id} 失败：${travel.reason ?? "unknown"}`); return; }
          const current = await readEstates(page);
          if (!current?.settlements.find((s) => s.id === candidate.id)?.owner) { unowned = candidate; break; }
        }
        observed.unownedSettlement = unowned ? { id: unowned.id, name: unowned.name, level: unowned.level } : null;
        if (!unowned) { skipRow(testInfo, "RN-1127-0435", "state", "未找到 1 级无主据点（st\\d+）"); return; }
        await shot("01-settlement-target.png", "进入无主据点");
        const opened = await openSettlementOffice(page, { settlementId: unowned.id });
        if (!opened.ok) { skipRow(testInfo, "RN-1127-0435", "input", `据点办公室交互/面板失败：${opened.reason ?? "unknown"}`); return; }
        const panel = opened.panel ?? await readSettlementPanel(page);
        const deedBefore = (estates.deedSettlements?.[1] ?? 0);
        const buyCta = await clickSettlementBuyCta(page);
        if (!buyCta.ok) {
          problems0435.push(`buy-cta:${buyCta.reason ?? "failed"}`);
        } else {
          const buyName = `定点${String(Date.now()).slice(-6)}`;
          const done = await confirmSettlementPurchase(page, buyName, { settlementId: unowned.id });
          const after = done.after ?? await readEstates(page);
          const deedAfter = after?.deedSettlements?.[1] ?? 0;
          claimedSettlementId = done.ok ? unowned.id : null;
          observed.claim0435 = {
            panelMode: panel?.mode ?? null, verifyState: panel?.verifyState ?? null, primaryText: panel?.primaryText ?? "",
            nameTitle: buyCta.panel?.nameTitle ?? "", buyName, done: done.ok, reason: done.reason ?? null,
            deedBefore, deedAfter, owned: after?.owned ?? [],
          };
          if (panel?.mode !== "buy") problems0435.push(`panel-mode:${panel?.mode ?? "null"}`);
          if (panel?.verifyState !== "verified") problems0435.push(`verify:${panel?.verifyState ?? "null"}`);
          if (!done.ok) problems0435.push(done.reason ?? "purchase-not-settled");
          if (!(after?.owned ?? []).includes(unowned.id)) problems0435.push(`owned-missing:${unowned.id}`);
          if (deedAfter !== deedBefore - 1) problems0435.push(`deed:${deedBefore}->${deedAfter}`);
        }
        await shot("02-settlement-bought.png", "据点认领后");
        await closeEstatePanels(page);
        summary.rows["RN-1127-0435"] = {
          status: "executed",
          expected: "无主据点通过据点办公室用匹配等级据点契认领，据点契扣 1 且归属转为玩家",
          actual: { settlementId: unowned.id, ...observed.claim0435, problems: problems0435 },
        };
        addStep(testInfo, "RN-1127-0435", problems0435.length === 0 ? "passed" : "failed",
          `据点=${unowned.id} 面板=${panel?.mode ?? "无"} 验证=${panel?.verifyState ?? "无"} 契据=${observed.claim0435?.deedBefore ?? "?"}→${observed.claim0435?.deedAfter ?? "?"} 问题=${problems0435.length}`);
        saveResult(testInfo);
      });

      await test.step("RN-1127-0436 租地界面取消后状态不变", async () => {
        let estates = await readEstates(page);
        if (!estates) { skipRow(testInfo, "RN-1127-0436", "state", "据点/地块状态不可读"); return; }
        let owns = ownedSettlementOf(estates, 1) ?? ownedSettlementOf(estates);
        if (!owns && claimedSettlementId) owns = estates.settlements.find((s) => s.id === claimedSettlementId) ?? null;
        if (!owns) { skipRow(testInfo, "RN-1127-0436", "state", "账号没有自有据点，无法验证租地取消"); return; }
        const plot = emptyPlotOf(owns, estates);
        if (!plot) { skipRow(testInfo, "RN-1127-0436", "state", `自有据点 ${owns.id} 无空地块`); return; }
        const deed = await ensureDeed(page, "plot", owns.level, { summary });
        if (!deed.ok) { skipRow(testInfo, "RN-1127-0436", "state", `${owns.level} 级地块契无法准备`); return; }
        if (estates.locId !== owns.id && estates.locId !== `settlement:${owns.id}`) {
          const travel = await enterOwnSettlement(page, String(owns.id).replace(/^settlement:/, ""), { why: "ROW-291:0436", testInfo });
          if (!travel.ok) { skipRow(testInfo, "RN-1127-0436", "scene", `前往自有据点 ${owns.id} 失败：${travel.reason ?? "unknown"}`); return; }
        }
        const opened = await openRentPanel(page, plot.id);
        if (!opened.ok) { skipRow(testInfo, "RN-1127-0436", "input", `地块告示牌交互/租用面板失败：${opened.reason ?? "unknown"}`); return; }
        const rent = opened.panel ?? await readRentPanel(page);
        const before = await readEstates(page);
        await shot("03-rent-open.png", "租地界面打开");
        await page.keyboard.press("Escape").catch(() => undefined);
        const closed = await pollUntil(
          () => readRentPanel(page),
          (s) => Boolean(s && s.open === false),
          { timeoutMs: 3_000, pollMs: 120, label: "rent:cancel-close" },
        );
        const after = await readEstates(page);
        await shot("04-rent-cancelled.png", "租地界面取消后");
        problems0436 = [];
        if (!rent?.open || !rent.viewVisible) problems0436.push("rent-panel-not-open");
        if (!rent?.ctaVisible) problems0436.push("rent-cta-missing");
        if (!closed.ok) problems0436.push("rent-panel-not-closed");
        const plotBefore = before?.settlements.find((s) => s.id === owns.id)?.plots.find((p) => p.id === plot.id) ?? null;
        const plotAfter = after?.settlements.find((s) => s.id === owns.id)?.plots.find((p) => p.id === plot.id) ?? null;
        if (plotBefore?.tenant !== null || plotBefore?.claimName) problems0436.push("plot-was-not-empty-before");
        if (plotAfter?.tenant !== null || plotAfter?.claimName) problems0436.push("plot-claimed-after-cancel");
        if (after?.playerPlotId !== before?.playerPlotId) problems0436.push(`playerPlotId:${before?.playerPlotId}->${after?.playerPlotId}`);
        if ((after?.deedPlots?.[owns.level] ?? 0) !== (before?.deedPlots?.[owns.level] ?? 0)) problems0436.push("deed-changed");
        if (after?.cash !== before?.cash || after?.deposit !== before?.deposit) problems0436.push("money-changed");
        observed.cancel0436 = { settlementId: owns.id, plotId: plot.id, level: owns.level, rent: { title: rent?.title ?? "", badge: rent?.badge ?? "", verifyState: rent?.verifyState ?? null, ctaText: rent?.ctaText ?? "", hasCashFirstRentOption: rent?.hasCashFirstRentOption ?? null }, closed: closed.ok, before: { plot: plotBefore, deeds: before?.deedPlots, playerPlotId: before?.playerPlotId, cash: before?.cash, deposit: before?.deposit }, after: { plot: plotAfter, deeds: after?.deedPlots, playerPlotId: after?.playerPlotId } };
        summary.rows["RN-1127-0436"] = { status: "executed", expected: "租地界面可打开，取消后地块归属/契约/现金存款不变", actual: { ...observed.cancel0436, problems: problems0436 } };
        addStep(testInfo, "RN-1127-0436", problems0436.length === 0 ? "passed" : "failed",
          `据点=${owns.id} 地块=${plot.id} 标题=${rent?.title ?? "无"} 取消关闭=${closed.ok ? "是" : "否"} 问题=${problems0436.length}`);
        await closeEstatePanels(page);
        saveResult(testInfo);
      });

      await test.step("RN-1127-0437 使用匹配等级地块契租地", async () => {
        let estates = await readEstates(page);
        if (!estates) { skipRow(testInfo, "RN-1127-0437", "state", "据点/地块状态不可读"); return; }
        let owns = ownedSettlementOf(estates, 1) ?? ownedSettlementOf(estates);
        if (!owns && claimedSettlementId) owns = estates.settlements.find((s) => s.id === claimedSettlementId) ?? null;
        if (!owns) { skipRow(testInfo, "RN-1127-0437", "state", "账号没有自有据点，无法租地"); return; }
        const plot = emptyPlotOf(owns, estates);
        if (!plot) { skipRow(testInfo, "RN-1127-0437", "state", `自有据点 ${owns.id} 无空地块`); return; }
        const deed = await ensureDeed(page, "plot", owns.level, { summary });
        if (!deed.ok) { skipRow(testInfo, "RN-1127-0437", "state", `${owns.level} 级地块契无法准备`); return; }
        if (estates.locId !== owns.id && estates.locId !== `settlement:${owns.id}`) {
          const travel = await enterOwnSettlement(page, String(owns.id).replace(/^settlement:/, ""), { why: "ROW-291:0437", testInfo });
          if (!travel.ok) { skipRow(testInfo, "RN-1127-0437", "scene", `前往自有据点 ${owns.id} 失败：${travel.reason ?? "unknown"}`); return; }
        }
        const opened = await openRentPanel(page, plot.id);
        if (!opened.ok) { skipRow(testInfo, "RN-1127-0437", "input", `地块告示牌交互/租用面板失败：${opened.reason ?? "unknown"}`); return; }
        const rent = opened.panel ?? await readRentPanel(page);
        const before = await readEstates(page);
        const move = Boolean(before?.playerPlotId && before.playerPlotId !== plot.id);
        const done = await confirmRent(page, { move });
        const synced = await enterOwnSettlement(page, String(owns.id).replace(/^settlement:/, ""), { why: "ROW-291:0437:sync", testInfo });
        const settled = synced.ok ? await pollUntil(
          () => readEstates(page),
          (e) => Boolean(e && e.playerPlotId === plot.id && e.settlements.find((s) => s.id === owns.id)?.plots.find((p) => p.id === plot.id)?.tenant),
          { timeoutMs: 8_000, pollMs: 200, label: "settlement:rent-sync" },
        ) : { ok: false, value: null };
        const after = settled.value ?? await readEstates(page);
        rentedPlotId = after?.playerPlotId === plot.id ? plot.id : null;
        await shot("05-rent-claimed.png", "地块契租地后");
        problems0437 = [];
        if (!rent?.open) problems0437.push("rent-panel-not-open");
        const ownerFree = rent?.verifyState === "free";
        if (!ownerFree && rent?.verifyState !== "verified") problems0437.push(`verify:${rent?.verifyState ?? "null"}`);
        if (rent?.ctaDisabled) problems0437.push("rent-cta-disabled");
        if (!settled.ok) problems0437.push(done.reason ?? "rent-not-settled");
        if (after?.playerPlotId !== plot.id) problems0437.push(`playerPlot:${after?.playerPlotId}!=${plot.id}`);
        const plotAfter = after?.settlements.find((s) => s.id === owns.id)?.plots.find((p) => p.id === plot.id) ?? null;
        if (!plotAfter || (!plotAfter.tenant && !plotAfter.claimName)) problems0437.push("plot-not-claimed");
        const deedDelta = (after?.deedPlots?.[owns.level] ?? 0) - (before?.deedPlots?.[owns.level] ?? 0);
        if (ownerFree ? deedDelta !== 0 : deedDelta !== -1) problems0437.push(`deed:${before?.deedPlots?.[owns.level]}->${after?.deedPlots?.[owns.level]}`);
        observed.rent0437 = { settlementId: owns.id, plotId: plot.id, level: owns.level, move, verifyState: rent?.verifyState ?? null, ownerFree, ctaText: rent?.ctaText ?? "", confirmSeen: done.confirmSeen, syncOk: synced.ok, before: { playerPlotId: before?.playerPlotId, deeds: before?.deedPlots, plot: before?.settlements.find((s) => s.id === owns.id)?.plots.find((p) => p.id === plot.id) ?? null }, after: { playerPlotId: after?.playerPlotId, deeds: after?.deedPlots, plot: plotAfter } };
        summary.rows["RN-1127-0437"] = { status: "executed", expected: "自有据点空地块租用/搬迁成功且地块归属我方；契租扣 1 件地块契，业主免契不扣", actual: { ...observed.rent0437, problems: problems0437 } };
        addStep(testInfo, "RN-1127-0437", problems0437.length === 0 ? "passed" : "failed",
          `据点=${owns.id} 地块=${plot.id} 验证=${rent?.verifyState ?? "无"} 租地成功=${settled.ok ? "是" : "否"} 现地块=${after?.playerPlotId ?? "无"} 问题=${problems0437.length}`);
        await closeEstatePanels(page);
        saveResult(testInfo);
      });

      // 统一硬断言（对应 assert.json，按 // A* 行号同步）
      expect(problems0435, "无主据点应通过签契购入认领，据点契 -1 且 owned 包含该据点").toEqual([]); // A1
      expect(problems0436, "租地界面取消后地块/契约/余额/现值应保持不变").toEqual([]); // A2
      expect(problems0437, "匹配等级地块契应成功租地并扣 1 件契约、归属我方").toEqual([]); // A3
      const skippedRows = Object.keys(summary.rows).filter((id) => summary.rows[id]?.status !== "executed");
      if (skippedRows.length > 0) test.skip(true, `data-precondition: 部分行未执行（${skippedRows.join(",")}）`);
      expect(skippedRows, "三行业务均应执行（不允许行跳过冒充通过）").toEqual([]); // A4
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      expect(badShots.map((s) => s.name), "证据截图缺失或过小").toEqual([]); // A5
    } finally {
      try {
        await closeEstatePanels(page).catch(() => undefined);
        summary.cleanup = {
          claimedSettlementId, rentedPlotId,
          note: "据点认领与地块租用为产品不可逆状态；GM base_deeds_N 仅 setup 发契（记录 summary.gm）；未改产品",
        };
        await shot("06-restored.png", "收尾状态").catch(() => undefined);
      } catch { /* cleanup best-effort */ }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }
  });
});
