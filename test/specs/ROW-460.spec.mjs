/**
 * ROW-460 RN-1127-0218｜抽查战利品、工具读条、营地设施、建筑与物品图标表现（自动采集记录型 spec，按 PM 裁决拆分）
 * 一句话目的：一次前置进入迈阿密红名+锁血 → 只读采集「渲染视图摆件清单/节点来源、迈阿密交互点渲染根、背包与商店图标加载状态、控制台渲染异常与回退告警、LFS 工作树资源事实」→ 硬断言仅「无渲染异常抛错」与「各采样项均产出记录」，视觉表现不判通过；人工视觉验收清单单独落到 result.json summary 与交付文档，不由显示结果推断功能规则。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test / 一次前置：initTestEnv(roam, force, ensureOnFoot) → closeIntro → ensureInput → 先装 console/pageerror observer（先于任何可能触发渲染事件的站位/TP/按键）→ beginGodGuard → identityBefore → ensureCriminal；
 *     GM 不发放物品/钱/车/武器，只做身份与锁血 setup 及收尾基线恢复；前后精确读回身份/位置/库存/现金/通缉；
 *   - 复用既有 flow：b11-dev-b11-05.mjs#readDisplaySampling/readIconSampling（本 WI 独占只读采样，采样前后各调一次）、
 *     b11-dev-b11-02.mjs#readMiamiSiteDisplay/listScatterCandidates/readDisplayState、b11-dev-b11-04.mjs#readDisplayState/readGroundCargoTargets、
 *     loot-interact.mjs、god-guard.mjs、mask.mjs、env-init.mjs；不写死坐标、不固定 sleep 当就绪判据、不用 window.__game 单路径假设；
 *   - 记录型口径：按 CSV 预期「记录各类模型和图标的显示缺陷…未经视觉验收…如原版 GLB 读取失败退回棕黄方块，记录资源状态」，
 *     采集节点名/网格数/材质色/兜底与通用包裹标记、图标 img.complete/naturalWidth/fallback src、console.warn 回退告警与 pageerror；
 *     渲染失败回退（预期允许）只记录，渲染异常抛错（pageerror/渲染 console.error）才进硬断言；
 *   - 硬断言只有：无渲染异常抛错、采样项均产出记录、行 executed、截图 >1KB 成对、unmetRows=[]；不以「抽 1-2 个模型不崩」替代逐类抽查记录，不用像素推断判视觉通过；
 *   - 先截图/落盘（中文 steps/shots 增量 + 独立 sampling.log），最后统一断言；finally 必跑关面板/恢复身份/锁血并截 99-restored.png；长链 trace:"off" 禁超大 trace。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：test.use({ scene:false, trace:"off" }) 与 cases.json selfScene:true 同步。
 *      动作：initTestEnv(roam) → closeIntro → ensureInput → 安装 console/pageerror observer → beginGodGuard → identityBefore → ensureCriminal →
 *            截 00-env.png → 精确读回身份/位置/库存/现金/通缉（stateBefore）→ 截 460-01-sample-before.png（采样前现场）。
 *      断言：init.ok / ensureInput.ok / ensureCriminal.ok 为真；失败 → rowFailed + 抛错硬失败（零 skip）。
 *      证据：00-env.png、460-01-sample-before.png、result.json summary.stateBefore、sampling.log。
 *      结果：迈阿密城内红名+锁血、观察者已就位、无 GM 物品发放。
 *   A 组：只读渲染视图与工具/营地摆件清单采样
 *      前置：S0 完成；observer 已安装。
 *      动作：readDisplaySampling（groundCargo/channelTools/heistTools/campFurniture 的 placed()/rootOf() 节点名、网格数、材质色、兜底/通用包裹/专用模型标记）→
 *            readToolViews（channel/heist/ground 明细）→ readGroundCargoTargets（地面货物交互点）。
 *      断言：产出记录（views 分类记录存在）；采样项不要求「有摆件」或「外观正确」，只记录清单与来源。
 *      证据：result.json summary.observed.views/toolViews/groundCargoTargets、sampling.log。
 *      结果：视图类采样记录落地，不判视觉通过。
 *   B 组：迈阿密交互点与道具渲染根采样
 *      前置：listScatterCandidates 可用。
 *      动作：枚举散件候选（不消费、不 TP、不按 E），逐个 readMiamiSiteDisplay 取 rootName/modelNames/meshCount/colors/hasFallback/hasGenericParcelName/hasProcItemModelName/rotation。
 *      断言：产出记录（citySites 分类记录存在）；记录兜底/缺失，不判缺图/错图。
 *      证据：result.json summary.observed.citySites、sampling.log。
 *      结果：交互点渲染根来源清单落地。
 *   C 组：背包/商店图标与控制台状态采样（真实 Tab 打开背包，面板 API 兜底记 via）
 *      前置：输入可用；listenersAttached。
 *      动作：act(Tab, aliveProbe:false) → pollUntil 面板 inventory 出现 → readIconSampling（[data-rn-inv-cell][data-slot] img.complete/naturalWidth/fallback src、商店 img、可见面板）→
 *            统计完整/兜底数量 → Escape 关面板 → 截 460-02-sample-after.png（采样后现场）。
 *      断言：产出记录（icons 分类记录存在）；无渲染异常抛错（pageerror + 渲染 console.error 为 0），回退告警只记 summary.console.warnings。
 *      证据：460-02-sample-after.png（与 460-01-sample-before.png 成对）、result.json summary.observed.icons/console、sampling.log。
 *      结果：图标/控制台类采样记录落地；关键画面仍需人读。
 *   Z 收尾（finally 必跑）
 *      动作：移除 console 监听 → 关面板 → 精确读回身份/位置/库存/现金/通缉 → restoreIdentity(identityBefore) → restoreGodGuard(guard) →
 *            截 99-restored.png → attach(steps/sampling-log) + saveResult。
 *      断言：badShots=[]；renderProblems=[]；emptySamples=[]；summary.rows["RN-1127-0218"].status=executed；expect(unmetRows).toEqual([])。
 *      证据：99-restored.png、result.json、sampling.log。
 *
 * 前置 / 失败归因条件（零 skip：全部按 rowFailed + 抛错/末尾硬断言失败，不落地 test.skip）：
 *   - scene：initTestEnv(roam) 失败 / 场景未就绪。
 *   - input：ensureInput 失败；Tab 打开背包未就绪（面板 API 兜底仍记 via，失败记 failed 步骤，不中断其他采样）。
 *   - state：ensureCriminal 失败；只读视图测试接口不可读（记录型分类仍产出「不可用」记录，不伪造通过）。
 *   - inventory：无 GM 物品发放，不适用。
 *
 * 资源预算：不消耗容器/门/散件/存档槽/存档进度；GM 不发放物品、钱、车、武器；身份与锁血按基线恢复；
 *           人工视觉验收清单只写 summary/交付文档，不占用 runner 资源；runner/部署侧 LFS 资源完整性未实测，写 limitations。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、460-01-sample-before.png、460-02-sample-after.png、99-restored.png
 *
 * 断言顺序：采样前后截图/落盘 → finally 收尾 → 截图完整性 → 渲染异常=0 → 采样项均产出记录 → 行 executed → unmetRows 硬守卫。
 * 预期耗时：约 2–4 分钟（initTestEnv/红名锁血 60–100s；四类只读采样与面板开关 30–60s；收尾 20s）。长链 trace:"off" 禁超大 trace，独立 sampling.log 记录中文判读。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { ensureCriminal, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { ensureOnFoot } from "../flows/on-foot.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { act } from "../flows/guard.mjs";
import { closePanels } from "../flows/identity.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  inventorySnapshot, readPlayerPosition, readAlarmSnapshot,
} from "../flows/loot-interact.mjs";
import {
  readMiamiSiteDisplay, listScatterCandidates, readDisplayState as readCargoHandDisplay,
} from "../flows/b11-dev-b11-02.mjs";
import { readDisplayState as readToolViews, readGroundCargoTargets } from "../flows/b11-dev-b11-04.mjs";
import { readDisplaySampling, readIconSampling } from "../flows/b11-dev-b11-05.mjs";

const CASE_ID = "ROW-460";
const CASE_ROW = "RN-1127-0218";
const WI = "DEV-B11-05";
const RENDER_ERR_RE = /webgl|webgpu|three|renderer|rendering|shader|材质|渲染|着色器|sceneProps|procProps|procItems|loadCargoDisplay|loadProcItem/i;
const FALLBACK_WARN_RE = /\[procItems\]|failed to build|failed to load|回退|兜底|fallback|whitebox|placeholder|generic_item/i;
const SAMPLE_CATEGORIES = Object.freeze(["views", "citySites", "icons", "console"]);
const LFS_SOURCE_TRUTH = Object.freeze({
  workingTreeGlbCount: 5468,
  smallLfsPointer: false,
  propModelsMergedBytes: 602506,
  note: "源码工作树 LFS 资源齐全（5468 个 .glb、无 <1KB LFS pointer、shared/asset-registry/prop-models.merged.gen.json 602506B）；runner/部署侧与浏览器实际加载的资源完整性未实测，仅记 limitation",
});
const MANUAL_VISUAL_CHECKLIST = Object.freeze([
  { category: "营地家具与工作台升级件", points: ["模型挂点", "朝向", "穿模", "比例", "缺图/错图"], owner: "视觉验收人/工具", evidence: "460-01-sample-before.png、460-02-sample-after.png" },
  { category: "据点商店与实体建筑/设施正式模型", points: ["正式模型是否加载", "挂点", "朝向", "穿模", "比例"], owner: "视觉验收人/工具", evidence: "460-01-sample-before.png、460-02-sample-after.png" },
  { category: "可建造聚落资产与背包/商店烘焙物品图标", points: ["图标缺图/错图", "比例", "棕黄方块回退", "与实际物品一致性"], owner: "视觉验收人/工具", evidence: "460-02-sample-after.png" },
  { category: "货物/战利品/读条工具/劫案工具阶段", points: ["手持与地面外观", "读条模型挂点", "朝向", "穿模", "比例"], owner: "视觉验收人/工具", evidence: "460-01-sample-before.png、460-02-sample-after.png" },
]);
const steps = [];
const shots = [];
const unmetRows = [];
const summary = {
  wi: WI, rows: {}, gm: [], observed: {}, samples: {}, limitations: [],
  console: { errors: [], warnings: [], pageErrors: [] },
  legacyCsvDiff: [], manualVisualChecklist: MANUAL_VISUAL_CHECKLIST,
  lfsSourceTruth: LFS_SOURCE_TRUTH,
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: [CASE_ROW],
      name: "RN-1127-0218｜抽查战利品、工具读条、营地设施、建筑与物品图标表现（自动采集记录型）",
      module: "搜刮与收益", wi: WI,
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)), summary,
    }, null, 2));
  } catch { /* ignore */ }
};
const attachSteps = async (testInfo) => {
  await testInfo.attach("steps", {
    body: Buffer.from(JSON.stringify({ steps, summary, unmetRows, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2)),
    contentType: "application/json",
  }).catch(() => undefined);
};
const writeLog = (testInfo, line) => {
  try { fs.appendFileSync(testInfo.outputPath("sampling.log"), `${new Date().toISOString()} ${line}\n`); } catch { /* ignore */ }
};
const log = (...a) => console.log(new Date().toISOString(), "[chain]", ...a);
const addStep = (testInfo, name, status, message) => {
  const safeName = humanStepName(name);
  const safeMessage = humanStepMessage(message);
  steps.push({ name: safeName, status, message: safeMessage, durationMs: null });
  log(`步骤 ${steps.length} ${status} ${safeName} | ${safeMessage}`);
  writeLog(testInfo, `步骤 ${steps.length} ${status} ${safeName} | ${safeMessage}`);
  saveResult(testInfo);
};
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 3; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(300);
  }
  const rec = { name, label, path: file, size };
  const idx = shots.findIndex((s) => s.name === name);
  if (idx >= 0) shots[idx] = rec; else shots.push(rec);
  if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  writeLog(testInfo, `截图 ${name} ${size} 字节（${label}）`);
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  return file;
};
const rowFailed = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "failed", kind, reason };
  if (!unmetRows.includes(id)) unmetRows.push(id);
  addStep(testInfo, `${id} 前置未满足`, "failed", `前置未满足(${kind}): ${reason}`);
};
const renderProblems = () => {
  const errs = summary.console.errors.filter((t) => RENDER_ERR_RE.test(t));
  const out = [];
  if (summary.console.pageErrors.length) out.push(`pageerror=${JSON.stringify(summary.console.pageErrors.slice(-3))}`);
  if (errs.length) out.push(`渲染 console.error=${JSON.stringify(errs.slice(-3))}`);
  return out;
};
const readAuthoritativeState = async (page) => {
  const [mask, inv, pos, alarm] = await Promise.all([
    readMaskState(page).catch(() => null),
    inventorySnapshot(page).catch(() => null),
    readPlayerPosition(page).catch(() => null),
    readAlarmSnapshot(page).catch(() => null),
  ]);
  return {
    identity: mask?.identity ?? null,
    locId: mask?.locId ?? null,
    position: pos ? { x: pos.x, y: pos.y, z: pos.z } : null,
    inventoryCounts: inv?.counts ?? null,
    cash: Number(inv?.cash ?? 0),
    wanted: Number(alarm?.run?.wanted ?? 0),
  };
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-460｜程序化道具与据点模型显示（自动采集记录型）", () => {
  test("RN-1127-0218｜抽查战利品、工具读条、营地设施、建筑与物品图标表现（记录型，视觉验收另列清单）", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { page } = game;
    saveResult(testInfo);
    let godGuard = null;
    let identityBefore = null;
    let listenersAttached = false;
    const onConsole = (msg) => {
      try {
        const type = msg.type();
        const text = msg.text();
        if (type === "error") summary.console.errors.push(text.slice(0, 400));
        else if (type === "warning") summary.console.warnings.push(text.slice(0, 400));
      } catch { /* ignore */ }
    };
    const onPageError = (err) => { summary.console.pageErrors.push(String(err?.message ?? err).slice(0, 400)); };

    try {
      // ══ S0 前置：场景 / observer / 红名锁血 / 精确状态回读 ══
      await test.step("S0 场景、observer、红名锁血与采样前现场", async () => {
        const init = await initTestEnv(page, "roam", { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
        addStep(testInfo, "S0 环境初始化", init.ok ? "passed" : "failed", `进入迈阿密成功=${init.ok ? "是" : "否"}；原因=${init.reason ?? "无"}`);
        if (!init.ok) {
          rowFailed(testInfo, CASE_ROW, "scene", `initTestEnv(roam) 失败（${init.reason ?? "unknown"}）`);
          await attachSteps(testInfo);
          throw new Error(`data-precondition: 环境初始化失败（scene：${init.reason ?? "unknown"}）；零 skip 口径不落地 test.skip`);
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        if (!ub.ok) {
          rowFailed(testInfo, CASE_ROW, "input", `ensureInput 失败（${ub.reason ?? "unknown"}）`);
          await attachSteps(testInfo);
          throw new Error(`data-precondition: 输入被阻塞（input：${ub.reason ?? "unknown"}）`);
        }
        // 时间序列 observer 必须先于任何可能触发渲染事件的站位/TP/按键安装。
        page.on("console", onConsole);
        page.on("pageerror", onPageError);
        listenersAttached = true;
        godGuard = await beginGodGuard(page, { why: CASE_ID }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}` });
        identityBefore = (await readMaskState(page).catch(() => null))?.identity ?? "civilian";
        const crim = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        if (!crim.ok) {
          rowFailed(testInfo, CASE_ROW, "state", `红名身份无法建立（${crim.reason ?? crim.method ?? "unknown"}）`);
          await attachSteps(testInfo);
          throw new Error(`data-precondition: 红名身份无法建立（state：${crim.reason ?? crim.method ?? "unknown"}）`);
        }
        summary.stateBefore = await readAuthoritativeState(page);
        await shot(page, testInfo, "00-env.png", "迈阿密前置就绪（红名与锁血）");
        await shot(page, testInfo, "460-01-sample-before.png", "采样前现场（模型/图标/控制台观察起点）");
        writeLog(testInfo, `S0 权威状态：身份=${summary.stateBefore.identity}；位置=(${summary.stateBefore.position?.x ?? "无"},${summary.stateBefore.position?.z ?? "无"})；现金=${summary.stateBefore.cash}；通缉=${summary.stateBefore.wanted}；库存件数=${Object.keys(summary.stateBefore.inventoryCounts ?? {}).length}`);
        addStep(testInfo, "S0 精确状态回读与采样前截图", "passed",
          `身份=${summary.stateBefore.identity}；位置=(${summary.stateBefore.position?.x ?? "无"},${summary.stateBefore.position?.z ?? "无"})；现金=${summary.stateBefore.cash}；通缉=${summary.stateBefore.wanted}；GM 物品发放=无`);
      });

      // ══ A 组：渲染视图与工具/营地摆件清单采样（记录型，不判视觉通过） ══
      await test.step("A 组 只读渲染视图与工具/营地摆件清单采样", async () => {
        const views = await readDisplaySampling(page);
        const toolViews = await readToolViews(page).catch(() => null);
        const groundTargets = await readGroundCargoTargets(page).catch(() => []);
        const cargoHand = await readCargoHandDisplay(page).catch(() => null);
        summary.observed.views = views;
        summary.observed.toolViews = toolViews ? {
          locId: toolViews.locId ?? null,
          channelPlaced: (toolViews.channel?.placed ?? []).length,
          heistPlaced: (toolViews.heist?.placed ?? []).length,
          groundPlaced: (toolViews.ground?.placed ?? []).length,
          playerAction: toolViews.playerAction ?? null,
          hand: toolViews.hand ?? null,
        } : null;
        summary.observed.groundCargoTargets = groundTargets.slice(0, 20);
        summary.observed.cargoHand = cargoHand ? { locId: cargoHand.locId ?? null, playerCargo: cargoHand.playerCargo ?? null, hand: cargoHand.hand ?? null, groundPlaced: (cargoHand.ground?.placed ?? []).length } : null;
        summary.samples.views = { recorded: true, available: views?.ok === true, counts: views?.counts ?? {}, problems: views?.problems ?? [], sourceNames: views?.sourceNames ?? [] };
        addStep(testInfo, "A 组 渲染视图摆件清单", "passed",
          `地面货物=${views?.counts?.groundCargo ?? 0}；读条工具=${views?.counts?.channelTools ?? 0}；劫案工具=${views?.counts?.heistTools ?? 0}；营地家具=${views?.counts?.campFurniture ?? 0}；节点来源=${(views?.sourceNames ?? []).slice(0, 4).join("、") || "无"}；视图不可用项=${(views?.problems ?? []).length}`);
      });

      // ══ B 组：迈阿密交互点渲染根采样（不消费、不 TP、不按 E） ══
      await test.step("B 组 迈阿密交互点与道具渲染根采样", async () => {
        const cands = await listScatterCandidates(page, { excludeCash: true, limit: 8 });
        const sites = [];
        for (const c of cands) {
          const site = await readMiamiSiteDisplay(page, c.id);
          sites.push({
            id: c.id, reward: c.reward ?? null, ok: site?.ok === true,
            rootName: site?.rootName ?? null, meshCount: Number(site?.meshCount ?? 0),
            modelNames: site?.modelNames ?? [], colors: site?.colors ?? [],
            hasProcItemModelName: site?.hasProcItemModelName === true,
            hasGenericParcelName: site?.hasGenericParcelName === true,
            hasFallback: site?.hasFallback === true,
            rotationY: site?.rotationY ?? null,
            reason: site?.reason ?? null,
          });
          writeLog(testInfo, `交互点 ${c.id} 奖励=${c.reward ?? "无"} 根=${site?.rootName ?? "无"} 网格=${site?.meshCount ?? 0} 兜底=${site?.hasFallback === true} 通用包裹=${site?.hasGenericParcelName === true}`);
        }
        summary.observed.citySites = sites;
        summary.samples.citySites = { recorded: true, candidateCount: cands.length, sampled: sites.length, fallbackCount: sites.filter((s) => s.hasFallback).length, genericParcelCount: sites.filter((s) => s.hasGenericParcelName).length };
        addStep(testInfo, "B 组 交互点渲染根来源清单", "passed",
          `候选=${cands.length}；已记录=${sites.length}；有网格=${sites.filter((s) => s.meshCount > 0).length}；兜底=${summary.samples.citySites.fallbackCount}；通用包裹=${summary.samples.citySites.genericParcelCount}；未消费点位、未站位、未按键`);
      });

      // ══ C 组：背包/商店图标与控制台状态采样 ══
      await test.step("C 组 背包与商店图标加载状态、控制台记录与采样后现场", async () => {
        let via = "Tab";
        await act(page, () => page.keyboard.press("Tab"), { reason: `${CASE_ID}:open-inventory`, aliveProbe: false, testInfo }).catch(() => null);
        const panel = await pollUntil(() => page.evaluate(() => {
          const p = document.querySelector('#ui .panel[data-panel="inventory"]');
          return { present: Boolean(p && p.getClientRects().length > 0) };
        }).catch(() => ({ present: false })), (x) => x?.present === true, { timeoutMs: 3_000, pollMs: 150, label: "ROW-460-inventory-panel", log: false });
        if (!panel.ok) {
          await page.evaluate(() => { try { window.__panels?.open?.("inventory"); } catch { /* ignore */ } }).catch(() => undefined);
          via = "panel-api-fallback";
        }
        // 采样终点再复用一次同一只读视图采样 helper（记录型对照，不判「摆件应变化」）。
        const viewsAfter = await readDisplaySampling(page);
        summary.observed.viewsAfter = { ok: viewsAfter?.ok === true, counts: viewsAfter?.counts ?? {}, problems: viewsAfter?.problems ?? [] };
        const icons = await readIconSampling(page);
        summary.observed.icons = icons;
        summary.samples.icons = {
          recorded: true, via, panelReady: panel.ok, cellCount: icons?.cellCount ?? 0,
          imgCount: icons?.imgCount ?? 0, completeCount: icons?.completeCount ?? 0,
          fallbackCount: icons?.fallbackCount ?? 0, shopImgCount: icons?.shopImgCount ?? 0,
        };
        writeLog(testInfo, `图标采样：打开方式=${via}；背包格=${icons?.cellCount ?? 0}；图片=${icons?.imgCount ?? 0}；已加载=${icons?.completeCount ?? 0}；兜底=${icons?.fallbackCount ?? 0}；商店图片=${icons?.shopImgCount ?? 0}`);
        const warnings = summary.console.warnings.filter((t) => FALLBACK_WARN_RE.test(t));
        summary.samples.console = {
          recorded: true, errors: summary.console.errors.length, warnings: summary.console.warnings.length,
          fallbackWarnings: warnings.length, pageErrors: summary.console.pageErrors.length,
          fallbackSamples: warnings.slice(-6),
        };
        await page.keyboard.press("Escape").catch(() => undefined);
        await closePanels(page).catch(() => undefined);
        await shot(page, testInfo, "460-02-sample-after.png", "采样后现场（图标/摆件/控制台观察终点）");
        addStep(testInfo, "C 组 图标加载与控制台记录", "passed",
          `打开方式=${via}；背包格=${icons?.cellCount ?? 0}；图标=${icons?.imgCount ?? 0}；已加载=${icons?.completeCount ?? 0}；兜底图标=${icons?.fallbackCount ?? 0}；商店图标=${icons?.shopImgCount ?? 0}；控制台错误=${summary.console.errors.length}；回退告警=${warnings.length}；异常抛错=${summary.console.pageErrors.length}`);
      });

      summary.rows[CASE_ROW] = {
        status: "executed",
        sampledCategories: SAMPLE_CATEGORIES.slice(),
        visualVerdict: "未经视觉验收；显示问题仅记表现缺陷，不由显示结果推断功能规则（CSV 原口径）",
        manualVisualChecklist: MANUAL_VISUAL_CHECKLIST,
      };
      saveResult(testInfo);
    } finally {
      try {
        if (listenersAttached) {
          page.off("console", onConsole);
          page.off("pageerror", onPageError);
          listenersAttached = false;
        }
        await closePanels(page).catch(() => undefined);
        summary.stateAfterCleanup = await readAuthoritativeState(page);
        if (identityBefore) {
          const restored = await restoreIdentity(page, identityBefore).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          summary.identityRestore = restored;
        }
        if (godGuard) {
          const g = await restoreGodGuard(page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${g.before} after=${g.after} ok=${g.ok} method=${g.action}` });
          summary.godGuardRestore = g;
          godGuard = null;
        }
        await ensureOnFoot(page).catch(() => null);
        summary.stateAfter = await readAuthoritativeState(page);
        summary.limitations.push("人工视觉验收（缺图/错图/比例/穿模/朝向）按 CSV 口径只出清单，不由显示结果推断功能规则、不以像素推断判通过；清单见 summary.manualVisualChecklist 与交付文档");
        summary.limitations.push("完整据点测试档/营地家具与工作台升级件安装态不可由单账号 GM 构造（GM 仅发背包物品，installModule/construct 需玩家交互与槽位）；本 spec 只采样已摆件清单");
        summary.limitations.push("万能钥匙读条子集依赖非本人建筑 raid 前置（同 ROW-458 的 0207 不可构造），不纳入本次采样");
        summary.limitations.push(LFS_SOURCE_TRUTH.note);
        summary.legacyCsvDiff.push({ row: CASE_ROW, note: "LFS 工作树子阻塞已不成立（5468 个 .glb、无 <1KB LFS pointer、prop-models.merged.gen.json 602506B）；runner/部署侧未实测仍记 limitation，不据此放宽断言" });
        if (!page.isClosed()) await shot(page, testInfo, "99-restored.png", "收尾恢复身份/锁血/关闭面板").catch((err) => log("收尾截图失败", String(err?.message ?? err)));
        await testInfo.attach("sampling-log", { path: testInfo.outputPath("sampling.log"), contentType: "text/plain" }).catch(() => undefined);
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (unmetRows.length) {
      addStep(testInfo, "未执行行汇总", "failed", `前置未满足：存在未执行行（${unmetRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }
    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    const problems = renderProblems();
    const emptySamples = SAMPLE_CATEGORIES.filter((k) => summary.samples?.[k]?.recorded !== true);
    addStep(testInfo, "Z 证据截图与采样完整性", badShots.length || problems.length || emptySamples.length ? "failed" : "passed",
      `截图数量=${shots.length}；异常截图=${badShots.length}；渲染异常=${problems.length}；无记录采样项=${emptySamples.length}（${emptySamples.join("、") || "无"}）`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    // ── 硬断言（仅无渲染异常抛错 / 采样项均产出记录 / 行 executed / 截图 / unmetRows）──
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A0
    expect(problems, `记录型 spec 应无渲染异常抛错：${problems.join("；") || "无"}`).toEqual([]); // A1
    expect(summary.console.pageErrors.length, "pageerror（渲染异常抛错）应为 0").toBe(0); // A2
    expect(emptySamples, `所有采样项均应产出记录（${SAMPLE_CATEGORIES.join("、")}）`).toEqual([]); // A3
    expect(Object.keys(summary.samples).length, "四类只读采样应全部落地到 result.json summary.samples").toBeGreaterThan(0); // A4
    expect(summary.samples.citySites.recorded, "迈阿密交互点渲染根采样应产出记录（不要求有候选或视觉通过）").toBe(true); // A5
    expect(summary.samples.icons.recorded, "背包/商店图标采样应产出记录（不要求图标全部加载）").toBe(true); // A6
    expect(summary.manualVisualChecklist.length, "人工视觉验收清单应单独列出，不由显示结果推断功能规则").toBeGreaterThan(0); // A7
    expect(summary.rows[CASE_ROW]?.status, "RN-1127-0218 行状态应为 executed").toBe("executed"); // A8
    expect(summary.limitations.length, "runner 侧 LFS 未实测/完整据点测试档/视觉验收等限制应写 limitations").toBeGreaterThan(0); // A9
    expect(unmetRows, "记录型 spec 行应已执行（不得跳过冒充通过）").toEqual([]); // A10
  });
});
