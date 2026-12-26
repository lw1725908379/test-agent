/**
 * ROW-292 RN-1127-0438/0439/0476｜地块租用不提供现金首租 / 地块契不足时尝试租用 / 无主人、已有租户及地块已满时尝试租用
 * 一句话目的：自有据点地块租用面板应只有地块契/据点主免费路径、无现金首租选项（0438）；缺匹配地块契时租用被阻挡且不误扣（0439）；无主/已有租户/全州已满三类阻挡（0476，受单账号共享州状态限制按实际构造情况记录）。步骤链：S0 前置 → 0438 无现金首租 → 0439 缺契阻挡 → 0476 阻挡核对 → Z 收尾。WI DEV-G4-02 batch=G4。
 *
 * 设计原则：initTestEnv 唯一前置；据点/地块/契据只读产品状态（g.s.sys.world / onlineHomestead / inv）；
 * rent 面板真实交互（plotsign→rent 面板），前置失败按硬失败抛错/行级 failed 记录，零 skip 落地；GM 仅 setup（base_deeds_N 发契、removeItem 移除地块契构造缺契，记录 summary.gm/cleanup）；
 * 等待用 pollUntil，不使用固定 sleep 当就绪；硬断言只读产品状态/面板语义属性；文案只 info。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置：initTestEnv(motel) → closeIntro → ensureInput → shot 00-env.png
 *   RN-1127-0438 地块租用不提供现金首租
 *      前置：自有据点空地块 + 匹配等级地块契；打开 rent 面板 → 读 title/badge/verify/CTA/benefit 行与是否含现金首租文案 → ESC 取消
 *      断言：A1 面板打开、verify=verified、CTA 可见、无现金首租选项，取消后地块/契据/现金/存款/现值地块不变
 *      证据：01-rent-no-cash.png、02-rent-cancel.png
 *   RN-1127-0439 地块契不足时尝试租用
 *      前置：自有据点空地块，GM 移除匹配等级地块契（记录）→ 打开 rent 面板 → 记录可用选项/verify=missing/CTA 禁用或阻挡原因 → 尝试 base.rent 命令读取阻挡回执 → 读状态
 *      断言：A2 问题数组为空（verify=missing 或面板文案含地块契；CTA 禁用或命令返回包含地块契/需要；契据仍 0、现金/存款/地块归属未变）
 *      证据：03-rent-missing-deed.png
 *   RN-1127-0476 无主人、已有租户及地块已满时尝试租用
 *      动作：读取 blockerSummary（无主据点/已有租户/已占用地块总数）；尝试基地命令 base.rent 对无主/已租样本读取回执；全州已满无法由单账号构造时如实记录未构造（行级 failed，不洗绿）
 *      断言：A3 若三类阻挡均可构造则问题为空；当前产品共享州无 GM 填满全州地块，0476 如实记录已核对样本并记行级硬失败（不允许 skip 落地或伪造通过）
 *      证据：04-blockers.png
 *   Z 收尾：关面板、记录 cleanup 限制、shot 05-restored.png、attach steps + result.json
 *      断言：A4 skippedRows=[]（三行均执行）；A5 截图完整性
 *
 * 前置 / 硬失败条件（零 skip；GM 发契/移除契 + travel.go + 运行时站位构造优先）：scene initTestEnv/travel 失败 → throw；input ensureInput/告示牌/rent 面板失败 → 行级 failed；state 无自有据点/空地块/契据无法构造/全州已满不可构造（0476）→ 行级 failed；末尾 A3 硬断言判失败。
 * 资源预算：GM base_deeds_N 视需要发契；GM removeItem 移除地块契构造缺契（不可精确回补，记录 cleanup）；租地面板取消不消耗资源；0476 不实际修改归属。
 * 证据清单：00-env.png、01-rent-no-cash.png、02-rent-cancel.png、03-rent-missing-deed.png、04-blockers.png、05-restored.png
 * 断言顺序：动作后截图/落盘，最后统一硬断言。预期耗时：约 90–180 秒（test.setTimeout 420s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { pollUntil } from "../flows/poll.mjs";
import {
  readEstates, ownedSettlementOf, emptyPlotOf, ensureDeed, readRentPanel, openRentPanel,
  closeEstatePanels, enterScene,
} from "../flows/g4-dev-g4-01.mjs";
import { removePlotDeeds, attemptRentCommand, blockerSummary, rentUnchangedMismatches } from "../flows/g4-dev-g4-02.mjs";

const CASE_ID = "ROW-292";
const CASE_IDS = ["RN-1127-0438", "RN-1127-0439", "RN-1127-0476"];
const steps = [];
const shots = [];
const summary = { wi: "DEV-G4-02", rows: {}, gm: [], observed: {}, cleanup: {} };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0438/0439/0476｜地块租用不提供现金首租 / 地块契不足时尝试租用 / 无主人、已有租户及地块已满时尝试租用",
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
const markRowFailed = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "failed", kind, reason };
  addStep(testInfo, id, "failed", `前置未满足(${kind}): ${reason}`);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-292｜地块租用边界", () => {
  test("RN-1127-0438/0439/0476｜地块租用不提供现金首租 / 地块契不足时尝试租用 / 无主人、已有租户及地块已满时尝试租用", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { page } = game;
    saveResult(testInfo);
    const observed = summary.observed;
    let problems0438 = [];
    let problems0439 = [];
    let problems0476 = [];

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
        const init = await initTestEnv(page, "motel", { force: true, ensureOnFoot: true, testInfo, why: "ROW-292" });
        addStep(testInfo, "S0 场景就绪", init.ok ? "passed" : "failed", `场景=motel 方式=${init.scene?.how ?? "无"} 原因=${init.reason ?? "无"}`);
        if (!init.ok) {
          for (const id of CASE_IDS) markRowFailed(testInfo, id, "scene", `initTestEnv(motel) 失败：${init.reason ?? "unknown"}`);
          throw new Error(`前置未满足(scene): 环境初始化失败（${init.reason ?? "unknown"}）`);
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) {
          for (const id of CASE_IDS) markRowFailed(testInfo, id, "input", `输入被阻塞：${ub.reason ?? ub.overlay?.state ?? "unknown"}`);
          throw new Error(`前置未满足(input): 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
        }
        await shot("00-env.png", "场景与输入就绪");
      });

      await test.step("RN-1127-0438 地块租用不提供现金首租", async () => {
        let estates = await readEstates(page);
        if (!estates) { markRowFailed(testInfo, "RN-1127-0438", "state", "据点/地块状态不可读"); return; }
        const owns = ownedSettlementOf(estates, 1) ?? ownedSettlementOf(estates);
        if (!owns) { markRowFailed(testInfo, "RN-1127-0438", "state", "账号无自有据点"); return; }
        const plot = emptyPlotOf(owns, estates);
        if (!plot) { markRowFailed(testInfo, "RN-1127-0438", "state", `自有据点 ${owns.id} 无空地块`); return; }
        const deed = await ensureDeed(page, "plot", owns.level, { summary });
        if (!deed.ok) { markRowFailed(testInfo, "RN-1127-0438", "state", `${owns.level} 级地块契无法准备`); return; }
        if (estates.locId !== owns.id && estates.locId !== `settlement:${owns.id}`) {
          const travel = await enterScene(page, owns.id, { force: true, why: "ROW-292:0438", testInfo });
          if (!travel.ok) { markRowFailed(testInfo, "RN-1127-0438", "scene", `前往自有据点 ${owns.id} 失败：${travel.reason ?? "unknown"}`); return; }
        }
        const opened = await openRentPanel(page, plot.id);
        if (!opened.ok) { markRowFailed(testInfo, "RN-1127-0438", "input", `地块告示牌/租用面板失败：${opened.reason ?? "unknown"}`); return; }
        const rent = opened.panel ?? await readRentPanel(page);
        const before = await readEstates(page);
        await shot("01-rent-no-cash.png", "租地界面（无现金首租）");
        await page.keyboard.press("Escape").catch(() => undefined);
        const closed = await pollUntil(() => readRentPanel(page), (s) => Boolean(s && s.open === false), { timeoutMs: 3_000, pollMs: 120, label: "rent:close-cancel", log: false });
        const after = await readEstates(page);
        await shot("02-rent-cancel.png", "取消租地后");
        problems0438 = [];
        if (!rent?.open || !rent.viewVisible) problems0438.push("rent-panel-not-open");
        if (rent?.verifyState !== "verified") problems0438.push(`verify:${rent?.verifyState ?? "null"}`);
        if (!rent?.ctaVisible) problems0438.push("rent-cta-hidden");
        if (rent?.hasCashFirstRentOption) problems0438.push("cash-first-rent-option-found");
        if (!closed.ok) problems0438.push("rent-panel-not-closed");
        problems0438.push(...rentUnchangedMismatches(before, after, plot.id));
        observed.cashRent0438 = {
          settlementId: owns.id, plotId: plot.id, level: owns.level,
          title: rent?.title ?? "", badge: rent?.badge ?? "", verifyTitle: rent?.verifyTitle ?? "", verifyState: rent?.verifyState ?? null,
          ctaText: rent?.ctaText ?? "", benefits: rent?.benefits ?? [], hasCashFirstRentOption: rent?.hasCashFirstRentOption ?? null,
          rentText: rent?.text ?? "",
        };
        summary.rows["RN-1127-0438"] = { status: "executed", expected: "租地界面仅按地块契/据点主路径，无现金首租选项，取消后状态不变", actual: { ...observed.cashRent0438, problems: problems0438 } };
        addStep(testInfo, "RN-1127-0438", problems0438.length === 0 ? "passed" : "failed",
          `据点=${owns.id} 地块=${plot.id} 标题=${rent?.title ?? "无"} 验证=${rent?.verifyState ?? "无"} CTA=${rent?.ctaText ?? "无"} 现金首租选项=${rent?.hasCashFirstRentOption ? "有" : "无"} 问题=${problems0438.length}`);
        await closeEstatePanels(page);
        saveResult(testInfo);
      });

      await test.step("RN-1127-0439 地块契不足时尝试租用", async () => {
        const estates = await readEstates(page);
        if (!estates) { markRowFailed(testInfo, "RN-1127-0439", "state", "据点/地块状态不可读"); return; }
        const owns = ownedSettlementOf(estates, 1) ?? ownedSettlementOf(estates);
        if (!owns) { markRowFailed(testInfo, "RN-1127-0439", "state", "账号无自有据点"); return; }
        const plot = emptyPlotOf(owns, estates);
        if (!plot) { markRowFailed(testInfo, "RN-1127-0439", "state", `自有据点 ${owns.id} 无空地块`); return; }
        if (estates.locId !== owns.id && estates.locId !== `settlement:${owns.id}`) {
          const travel = await enterScene(page, owns.id, { force: true, why: "ROW-292:0439", testInfo });
          if (!travel.ok) { markRowFailed(testInfo, "RN-1127-0439", "scene", `前往自有据点 ${owns.id} 失败：${travel.reason ?? "unknown"}`); return; }
        }
        const removed = await removePlotDeeds(page, owns.level, { summary });
        observed.removeDeeds0439 = { ok: removed.ok, removed: removed.removed ?? 0, itemId: `deed_plot_${owns.level}` };
        if (!removed.ok) { markRowFailed(testInfo, "RN-1127-0439", "state", "无法移除匹配地块契构造缺契前置"); return; }
        const opened = await openRentPanel(page, plot.id);
        if (!opened.ok) { markRowFailed(testInfo, "RN-1127-0439", "input", `地块告示牌/租用面板失败：${opened.reason ?? "unknown"}`); return; }
        const rent = opened.panel ?? await readRentPanel(page);
        const beforeReq = await readEstates(page);
        await shot("03-rent-missing-deed.png", "缺地块契租用界面");
        const cmd = await attemptRentCommand(page, plot.id, "deed");
        const after = cmd.after ?? await readEstates(page);
        problems0439 = [];
        if (!rent?.open) problems0439.push("rent-panel-not-open");
        if (rent?.verifyState === "verified") problems0439.push("verify-verified-without-deed");
        const blockedText = `${rent?.verifyStatus ?? ""} ${rent?.text ?? ""}`;
        if (!/地块契|契约|需要/.test(blockedText)) problems0439.push(`blocker-text-missing:${blockedText.slice(0, 60)}`);
        if (rent?.ctaVisible && !rent?.ctaDisabled) {
          // CTA 可点但产品命令应阻挡
          if (cmd.ret === null || cmd.ret === undefined) problems0439.push("cta-enabled-and-command-no-receipt");
        }
        if (typeof cmd.ret === "string" && cmd.ret && !/地块契|契约|需要|不足|无法|不能/.test(cmd.ret)) problems0439.push(`cmd-ret:${cmd.ret}`);
        problems0439.push(...rentUnchangedMismatches(beforeReq, after, plot.id));
        if ((after?.deedPlots?.[owns.level] ?? 0) !== 0) problems0439.push(`deed-not-zero:${after?.deedPlots?.[owns.level]}`);
        observed.missingDeed0439 = {
          settlementId: owns.id, plotId: plot.id, level: owns.level,
          verifyState: rent?.verifyState ?? null, verifyTitle: rent?.verifyTitle ?? "", verifyStatus: rent?.verifyStatus ?? "",
          ctaVisible: rent?.ctaVisible ?? null, ctaDisabled: rent?.ctaDisabled ?? null, ctaText: rent?.ctaText ?? "",
          cmdRet: cmd.ret ?? null, deedCountAfter: after?.deedPlots?.[owns.level] ?? null, rentText: (rent?.text ?? "").slice(0, 300),
        };
        summary.rows["RN-1127-0439"] = { status: "executed", expected: "地块契不足时租地被阻挡，记录可用选项/反馈且不误扣契约/现金、不取得地块", actual: { ...observed.missingDeed0439, problems: problems0439 } };
        addStep(testInfo, "RN-1127-0439", problems0439.length === 0 ? "passed" : "failed",
          `据点=${owns.id} 地块=${plot.id} 验证=${rent?.verifyState ?? "无"} CTA禁用=${rent?.ctaDisabled ? "是" : "否"} 命令返回=${cmd.ret ?? "无"} 问题=${problems0439.length}`);
        await closeEstatePanels(page);
        saveResult(testInfo);
      });

      await test.step("RN-1127-0476 无主人/已有租户/地块已满时尝试租用", async () => {
        const estates = await readEstates(page);
        const blockers = blockerSummary(estates);
        observed.blockers0476 = blockers;
        const probes = [];
        if (blockers?.unownedSample) {
          const p = await attemptRentCommand(page, `${blockers.unownedSample.id}p0`, "deed");
          probes.push({ kind: "unowned", plotId: `${blockers.unownedSample.id}p0`, ret: p.ret ?? null, unchanged: rentUnchangedMismatches(p.before, p.after, `${blockers.unownedSample.id}p0`).length === 0 });
        }
        if (blockers?.occupiedSample) {
          const p = await attemptRentCommand(page, blockers.occupiedSample.plotId, "deed");
          probes.push({ kind: "occupied", plotId: blockers.occupiedSample.plotId, ret: p.ret ?? null, unchanged: rentUnchangedMismatches(p.before, p.after, blockers.occupiedSample.plotId).length === 0 });
        }
        await shot("04-blockers.png", "无主/已租地块阻挡探测");
        observed.probes0476 = probes;
        const full = Boolean(blockers && blockers.totalPlots > 0 && blockers.occupiedPlots >= blockers.totalPlots);
        problems0476 = [];
        const occupiedProbe = probes.find((p) => p.kind === "occupied");
        if (occupiedProbe?.unchanged && /已有租户/.test(String(occupiedProbe.ret ?? ""))) {
          // 已租阻挡可核对时记录通过
        } else {
          problems0476.push("occupied-blocker-not-verified");
        }
        if (!full) {
          problems0476.push(`state-full-not-constructible(occupied=${blockers?.occupiedPlots ?? "?"}/${blockers?.totalPlots ?? "?"})`);
        }
        observed.blockerNote = "单账号共享州无法用 GM 填满全州地块（STATE_PLOT_LIMIT 级别），全州已满阻挡不能构造；无主/已租阻挡通过 base.rent 回执与状态不变核对（无主据点不在本人当前场景时产品先要求回到本据点，回执可能为场景校验）";
        if (problems0476.length > 0) {
          markRowFailed(testInfo, "RN-1127-0476", "state", `阻挡前置不可完整构造：${problems0476.join("；")}`);
          summary.observed.blockers0476 = { ...blockers, probes, problems: problems0476 };
          return;
        }
        summary.rows["RN-1127-0476"] = { status: "executed", expected: "无主/已有租户/全州已满三类租地阻挡且不扣契约", actual: { blockers, probes, problems: problems0476 } };
      });

      // 统一硬断言（对应 assert.json，按 // A* 行号同步）
      expect(problems0438, "0438 租地界面不应有现金首租选项，取消后状态不变").toEqual([]); // A1
      expect(problems0439, "0439 缺地块契时租用应被阻挡且不误扣/不取得地块").toEqual([]); // A2
      const row476 = summary.rows["RN-1127-0476"];
      const skippedRows = Object.keys(summary.rows).filter((id) => summary.rows[id]?.status !== "executed");
      if (skippedRows.length > 0) {
        const detail = skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "?"}:${summary.rows[id]?.reason ?? "?"}`).join("；");
        addStep(testInfo, "Z 行级缺口", "failed", `前置未满足(state): 部分行未执行（${detail}）`);
      }
      expect(skippedRows, "三行业务均应执行（不允许行跳过冒充通过）").toEqual([]); // A3
      expect(row476?.status === "executed" ? problems0476 : [], "0476 阻挡核对问题").toEqual([]); // A4
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      expect(badShots.map((s) => s.name), "证据截图缺失或过小").toEqual([]); // A5
    } finally {
      try {
        await closeEstatePanels(page).catch(() => undefined);
        summary.cleanup = {
          ...(summary.cleanup ?? {}),
          note: "GM 可能发放/移除地块契构造前置（summary.gm/cleanup），移除的契据不可精确回补；租地取消不消耗资源；未改产品",
        };
        await shot("05-restored.png", "收尾状态").catch(() => undefined);
      } catch { /* cleanup best-effort */ }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }
  });
});
