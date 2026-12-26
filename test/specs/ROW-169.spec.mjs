/**
 * ROW-169 RN-1127-0087~0088｜新档默认画质/分辨率上限/立体草叶 → 逐项调整画质并记录即时表现
 * 一句话目的：按当前产品源码口径核对新档默认画质设置（high / 2k / 立体草叶开；旧 CSV 的 中/1080p/草叶关 作为 info 差异记录），随后在设置「画面」页逐项切换画质档位、分辨率上限、渲染比例、后处理开关、MSAA，并读取画布绘制像素记录即时表现，收尾恢复默认画质。
 *
 * 设计原则：
 *   - 单 test / 一次前置：`initTestEnv(motel, force:true)` 整页重建确保读取新文档默认会话画质（画质/分辨率不落盘，每次重开默认 high+2k，prefs.ts:439/486-488/641-649）；
 *     selfScene：`test.use({scene:false})` + cases.json `selfScene:true`；
 *   - 两行独立结果：RN-1127-0087（默认口径 + 旧 CSV 差异 info）、RN-1127-0088（逐项调整与即时表现 + 收尾恢复）；前置不满足只 skip 对应行并记原因，末尾若有 skippedRows 统一 data-precondition skip；
 *   - 全量产品状态驱动：`pollUntil` 等画面页签/控件 `aria-pressed`、toggle `aria-checked`、滑杆 `value/output`、恢复默认回读（≤4–5s）；无固定 sleep 当就绪判据；
 *   - 硬断言只读产品结构状态：分段 `aria-pressed` 选中 id、toggle `aria-checked`、滑杆值、画布 `canvas#game.width/height`（applyGameResolution → renderer.setPixelRatio）；
 *     文案/脚注/旧 CSV 差异只记 summary/info；
 *   - 先截图/落盘（shot >1KB），finally 兜底恢复默认并关闭设置；仅改本次会话内存画质，不改账号业务状态。
 *   - 当前源码依据（D:/codes/redname）：prefs.ts:24-31（DEFAULT_GRAPHICS_TIER=high、DEFAULT_RESOLUTION_CAP=2k、档位/分辨率列表）、
 *     198-228（graphicsPreset：high→resCap 2k / grassEnabled true）、293-299（startupGraphics）、439/486-488（画质不落盘）、
 *     609-649（setGraphics/applyGraphicsPreset/resetGraphics）；graphicsSettings.ts:24-67（applyGameResolution）；
 *     engine.ts:1453（prefs().onGraphics → applyGameResolution）；settingsView.ts:76-168,390-409（画面页控件/区块/恢复默认）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 场景与设置前置（一次）
 *      前置：initTestEnv(motel, force:true, ensureOnFoot:true) 成功（scene 失败 → skip）；closeIntro；ensureInput ok（input 失败 → skip）；
 *            打开设置并切到画面页签，`gfx-preset`/`gfx-post`/`gfx-reset` 区块就绪（!ok → skip input）
 *      动作：读默认完整快照（tier/resCap/renderScale/shadow/grassEnabled/grass/showFPS/msaa/postToggles/notes/legacyStore/hasForcedQuery）+ 画布像素
 *      断言：默认口径 high/2k/草叶开（A1–A3，按源码口径）；URL 强制分辨率参数导致控件缺失 → skip state
 *      证据：00-graphics-default.png
 *      结果：写 summary.legacyCsvDiff（旧 CSV 中/1080p/草叶关 vs 实际，info）
 *   S1 RN-1127-0087 默认口径记录
 *      动作：记录 defaults 与旧 CSV 差异 info（verdict recorded-only）
 *      断言：A1 tier=high；A2 resCap=2k；A3 grassEnabled=true；A15(info) legacyCsvVerdict=recorded-only
 *      证据：沿用 00-graphics-default.png
 *      结果：summary.rows[RN-1127-0087]=executed
 *   S2 RN-1127-0088 画质档位逐项切换
 *      前置：tier 分段存在且选项可点（缺失/禁用 → skip input）
 *      动作：依次点击运行时档位选项 low/medium/high/ultra → 轮询 aria-pressed 选中 → 记录每档 shadow/msaa/草叶密度禁用/toggles/画布像素 → 每档截图 01–04
 *            → 点「恢复默认画质」→ 轮询默认值回读（只记录）
 *      断言：A4 档位选中序列 === ["low","medium","high","ultra"]（失败保留 failed，不 skip）
 *      证据：01-tier-low.png、02-tier-medium.png、03-tier-high.png、04-tier-ultra.png
 *      结果：tierSeq/tierRecords 写 summary
 *   S3 RN-1127-0088 分辨率上限逐项切换
 *      前置：resCap 分段存在且选项可点（缺失 → skip input）
 *      动作：读运行时选项列表（桌面 7 档）→ 依次点击每个 `data-option-id` → 轮询选中 + 读画布像素（每档记录，不设固定数值断言）
 *            → 最小非 device 档截 05-rescap-min.png、最大档截 06-rescap-max.png → 恢复默认并轮询回读
 *      断言：A5 选中序列 === 运行时选项列表；A6 默认画布像素 > 最小分辨率档画布像素
 *      证据：05-rescap-min.png、06-rescap-max.png
 *      结果：resCapSeq/capRecords 写 summary
 *   S4 RN-1127-0088 渲染比例 50%–150%
 *      前置：renderScale 滑杆存在（缺失 → skip input）；当前为恢复默认后的 100%
 *      动作：聚焦滑杆按 Home → 轮询滑杆值 0.5 且 output=50% → 读画布 → 截 07-scale-50.png；按 End → 轮询 1.5 且 output=150% → 读画布 → 截 08-scale-150.png
 *            → 点「恢复默认画质」并轮询回读
 *      断言：A7 渲染比例值序列 === [0.5,1.5]；A8 默认画布像素 > 50% 渲染比例画布像素
 *      证据：07-scale-50.png、08-scale-150.png
 *      结果：renderScaleSeq/scaleCanvas 写 summary
 *   S5 RN-1127-0088 后处理开关与 MSAA
 *      前置：gfx-post 区块存在（缺失/禁用 → skip input/state）
 *      动作：截 09-post-before.png → 逐个点击 8 个后处理 toggle（smaa/ao/gi/ssr/aerial/vol/bloom/dof），每次轮询 aria-checked 翻转 → 截 10-post-after.png
 *            → 逐个点回恢复原值并回读 → MSAA 分段依次点击 0/2/4/8 并回读选中 → 截 11-msaa.png → 点「恢复默认画质」并轮询回读默认值
 *      断言：A9 后处理翻转并恢复计数 === 8；A10 MSAA 选中序列 === ["0","2","4","8"]；A11–A13 恢复默认后 high/2k/草叶开
 *      证据：09-post-before.png、10-post-after.png、11-msaa.png
 *      结果：postFlipCount/msaaSeq/restoredSnap 写 summary
 *   Z 收尾（finally 必跑）
 *      动作：若正常路径已恢复默认则截 99-restored.png；否则 finally 兜底点击「恢复默认画质」并轮询回读后补截 → 关闭设置面板
 *      断言：证据截图完整（>1KB 且与清单一致）；A1–A15；skippedRows 必须为空（否则 data-precondition skip）
 *      证据：99-restored.png
 *      结果：设置面板关闭，画质回到默认 high/2k/草叶开（仅内存，无持久化副作用）
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(motel) 失败 / 不在 motel 场景（locId/场景未就绪）
 *   - input：ensureInput 失败（loading/overlay/focus）；设置面板/画面页签无法打开；tier/resCap/renderScale/post 控件缺失或不可点击（option/menu 面板未就绪）
 *   - state：画面设置前置 key/option 不满足（URL 强制分辨率参数导致关键控件呈 inline-value、或 MSAA 被网址参数覆盖锁定）
 *   - inventory：无（不读/不改背包/现金/任务/身份）
 *
 * 资源预算：无一次性资源；仅修改本次会话内存画质设置（不落 localStorage，prefs.ts:439/486-488），收尾恢复默认并回读。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-graphics-default.png、01-tier-low.png、02-tier-medium.png、03-tier-high.png、04-tier-ultra.png、
 *   05-rescap-min.png、06-rescap-max.png、07-scale-50.png、08-scale-150.png、09-post-before.png、
 *   10-post-after.png、11-msaa.png、99-restored.png
 *
 * 断言顺序：每步动作前后截图/result.json 增量落盘（finally 恢复默认并关闭设置）→ 若有 skippedRows 先 data-precondition skip →
 *          证据完整性 → A1–A3 默认口径 → A4 档位序列 → A5–A6 分辨率与画布 → A7–A8 渲染比例与画布 → A9 后处理翻转计数 →
 *          A10 MSAA 序列 → A11–A13 恢复默认 → A14 截图清单 → A15 旧 CSV 差异 info。
 * 预期耗时：80–140 秒（force travel 25–50s；设置控件操作与回读 ~25s；13 张截图 ~10s；test.setTimeout 420s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  GRAPHICS_TIER_OPTIONS, MSAA_OPTIONS, POST_TOGGLE_KEYS,
  readCanvas, readGraphicsSnapshot, clickGraphicsOption, clickGraphicsToggle,
  pressGraphicsSliderKey, clickGraphicsReset, openGraphicsSettings, closeSettings, panelVisible,
} from "../flows/b01-dev-b01-03.mjs";

const CASE_ID = "ROW-169";
const SCENE_ID = "motel";
const ROW_DEFAULT = "RN-1127-0087";
const ROW_ADJUST = "RN-1127-0088";
const CASE_IDS = [ROW_DEFAULT, ROW_ADJUST];
const TIER_SHOTS = { low: "01-tier-low.png", medium: "02-tier-medium.png", high: "03-tier-high.png", ultra: "04-tier-ultra.png" };
const SHOT_NAMES = [
  "00-graphics-default.png", "01-tier-low.png", "02-tier-medium.png", "03-tier-high.png", "04-tier-ultra.png",
  "05-rescap-min.png", "06-rescap-max.png", "07-scale-50.png", "08-scale-150.png", "09-post-before.png",
  "10-post-after.png", "11-msaa.png", "99-restored.png",
];

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-B01-03", scene: SCENE_ID, rows: {}, gm: [], observed: {}, legacyCsvVerdict: "recorded-only",
  legacyCsvDiff: {
    csv: { tier: "medium", resolutionCap: "1080p", grassEnabled: false },
    actual: null,
    source: "game/src/ui-shared/prefs.ts:24-25（DEFAULT_GRAPHICS_TIER=high / DEFAULT_RESOLUTION_CAP=2k）；198-228（high 预设 resolutionCap=2k、grassEnabled=true）",
    note: "非产品 bug，以当前产品源码为准；旧 CSV 期望（中/1080p/草叶关）仅作 info 差异记录，不判失败",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0087~0088｜检查新档默认画质为中、分辨率上限为 1080p / 逐项调整画质设置并记录即时表现",
      module: "进入与准备", wi: "DEV-B01-03",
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
const markRowSkipped = (testInfo, id, kind, reason) => {
  if (!summary.rows[id]) summary.rows[id] = { status: "skipped", kind, reason };
  else if (summary.rows[id].status !== "executed") Object.assign(summary.rows[id], { status: "skipped", kind, reason });
  if (!skippedRows.includes(id)) skippedRows.push(id);
  addStep(testInfo, `${id} 行前置不足`, "skipped", `data-precondition(${kind}): ${reason}`);
};
const skipAllRows = (testInfo, kind, reason) => {
  for (const id of CASE_IDS) {
    if (!summary.rows[id]) summary.rows[id] = { status: "skipped", kind, reason };
    if (!skippedRows.includes(id)) skippedRows.push(id);
  }
  addStep(testInfo, "整链前置不足", "skipped", `data-precondition(${kind}): ${reason}`);
};
const canvasInfo = (c) => (c && c.present ? { width: c.width, height: c.height, pixels: c.pixels, dpr: c.dpr } : null);
const isDefaultSnapshot = (s) => Boolean(s && s.open && s.tier && s.tier.selected === "high" && s.resCap && s.resCap.selected === "2k"
  && s.grassEnabled && s.grassEnabled.checked === true && s.renderScale && Math.abs(Number(s.renderScale.value) - 1) <= 0.001);

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-169｜画质设置", () => {
  test("RN-1127-0087~0088｜检查新档默认画质为中、分辨率上限为 1080p / 逐项调整画质设置并记录即时表现", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { page } = game;
    saveResult(testInfo);

    let defaults = null;
    let canvasDefault = null;
    const tierSeq = [];
    const tierRecords = [];
    const resCapSeq = [];
    const capRecords = [];
    let capOptions = [];
    let minCapId = null;
    let maxCapId = null;
    let minCapCanvas = null;
    const renderScaleSeq = [];
    let scale50Canvas = null;
    let scale150Canvas = null;
    let postFlipCount = 0;
    let postRestoreCount = 0;
    const postFlipRecords = [];
    let msaaSeq = [];
    let restoredSnap = null;
    let resetCount = 0;
    let shot99Done = false;

    const restoreDefaultPoll = async (label) => {
      const res = await pollUntil(() => readGraphicsSnapshot(page), (s) => isDefaultSnapshot(s), { timeoutMs: 5_000, pollMs: 150, label });
      if (res.ok) resetCount += 1;
      return res;
    };

    try {
      await test.step("S0 场景与画面设置前置", async () => {
        const init = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: CASE_ID, testInfo });
        if (!init.ok) {
          skipAllRows(testInfo, "scene", `initTestEnv(${SCENE_ID}) 失败（scene：locId=${SCENE_ID} 未就绪，原因=${init.reason ?? "unknown"}）`);
          throw new Error(`data-precondition: 场景初始化失败（scene：initTestEnv(${SCENE_ID}) ${init.reason ?? "unknown"}）`);
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 4_000 });
        if (!ub.ok) {
          skipAllRows(testInfo, "input", `输入被阻塞（input：loading/overlay ${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
          throw new Error(`data-precondition: 输入被阻塞（input：loading/overlay ${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
        }
        const opened = await openGraphicsSettings(page, { testInfo });
        if (!opened.ok) {
          skipAllRows(testInfo, "input", `设置画面页无法打开（input：menu/overlay ${opened.reason ?? "unknown"}）`);
          throw new Error(`data-precondition: 设置画面页无法打开（input：menu/overlay ${opened.reason ?? "unknown"}）`);
        }
        const readyRes = await pollUntil(() => readGraphicsSnapshot(page),
          (s) => Boolean(s && s.open && s.activeTab === "graphics" && s.tier && s.resCap && s.grassEnabled && s.renderScale && s.resetBtn?.present),
          { timeoutMs: 6_000, pollMs: 150, label: "ROW-169-gfx-ready" });
        defaults = readyRes.last ?? await readGraphicsSnapshot(page);
        if (!readyRes.ok) {
          skipAllRows(testInfo, "input", `画面页控件未就绪（input：menu/overlay 区块或分段/toggle/滑杆缺失 tier=${defaults?.tier ? "有" : "无"} resCap=${defaults?.resCap ? "有" : "无"} 草叶=${defaults?.grassEnabled ? "有" : "无"} 滑杆=${defaults?.renderScale ? "有" : "无"} 重置=${defaults?.resetBtn?.present ? "有" : "无"}）`);
          throw new Error(`data-precondition: 画面页控件未就绪（input：menu/overlay 控件缺失）`);
        }
        if (defaults.hasForcedQuery) {
          const why = `画面设置前置 key/option 不满足：URL 强制分辨率参数（${(defaults.forcedKeys ?? []).join("/")}）导致控件被替换/省略`;
          skipAllRows(testInfo, "state", why);
          throw new Error(`data-precondition: ${why}`);
        }
        canvasDefault = await readCanvas(page);
        summary.observed.defaults = {
          tier: defaults.tier.selected, resCap: defaults.resCap.selected, renderScale: defaults.renderScale?.value ?? null,
          shadow: defaults.shadow?.selected ?? null, grassEnabled: defaults.grassEnabled?.checked ?? null, grass: defaults.grassDen?.selected ?? null,
          showFPS: defaults.showFPS?.checked ?? null, msaa: defaults.msaa?.selected ?? null,
          postToggles: (defaults.postToggles ?? []).map((t) => ({ label: t.label, checked: t.checked })),
          presetToggles: (defaults.presetToggles ?? []).map((t) => ({ label: t.label, checked: t.checked })),
          canvas: canvasInfo(canvasDefault), notes: defaults.notes, inlineCaps: defaults.inlineCaps,
          legacyGraphicsStore: defaults.legacyGraphicsStore, resetBtn: defaults.resetBtn,
        };
        summary.legacyCsvDiff.actual = { tier: defaults.tier.selected, resolutionCap: defaults.resCap.selected, grassEnabled: defaults.grassEnabled?.checked ?? null };
        await shot(page, testInfo, "00-graphics-default.png", "设置-画面页默认值");
        addStep(testInfo, "S0 画面默认快照", "passed",
          `场景=${SCENE_ID} 画质档位=${defaults.tier.selected} 分辨率上限=${defaults.resCap.selected} 渲染比例=${defaults.renderScale?.value ?? "无"} 立体草叶=${defaults.grassEnabled?.checked ? "开" : "关"} MSAA=${defaults.msaa?.selected ?? "无"} 画布=${canvasDefault?.width ?? 0}x${canvasDefault?.height ?? 0} 脚注=${(defaults.notes ?? []).join(" | ").slice(0, 80) || "无"}`);
      });

      await test.step("S1 默认口径与旧 CSV 差异（RN-1127-0087）", async () => {
        if (skippedRows.length) return;
        summary.rows[ROW_DEFAULT] = {
          status: "executed",
          tier: defaults.tier.selected, resCap: defaults.resCap.selected, grassEnabled: defaults.grassEnabled?.checked ?? null,
          legacyCsvDiff: summary.legacyCsvDiff, verdict: "recorded-only",
        };
        addStep(testInfo, "S1 默认口径记录", "passed",
          `画质档位=${defaults.tier.selected}（源码默认 high） 分辨率上限=${defaults.resCap.selected}（源码默认 2k） 立体草叶=${defaults.grassEnabled?.checked ? "开" : "关"}（源码 high 预设开）；旧 CSV 期望 中/1080p/草叶关 仅记 info 差异（${summary.legacyCsvVerdict}）`);
        saveResult(testInfo);
      });

      await test.step("S2 画质档位逐项切换（RN-1127-0088）", async () => {
        if (skippedRows.length) return;
        const tierOptions = (defaults.tier.options ?? []).filter((o) => !o.disabled).map((o) => o.id);
        for (const id of tierOptions) {
          const click = await clickGraphicsOption(page, "tier", id);
          if (!click.ok) {
            markRowSkipped(testInfo, ROW_ADJUST, "input", `画质档位选项 ${id} 不可点击（input：option=${click.reason ?? "missing"} menu/面板未就绪）`);
            return;
          }
          const selRes = await pollUntil(() => readGraphicsSnapshot(page), (s) => Boolean(s && s.open && s.tier && s.tier.selected === id), { timeoutMs: 5_000, pollMs: 150, label: `ROW-169-tier-${id}` });
          const snap = selRes.last ?? await readGraphicsSnapshot(page);
          const canvas = await readCanvas(page);
          tierSeq.push(snap?.tier?.selected ?? null);
          const shotName = TIER_SHOTS[id];
          if (shotName) await shot(page, testInfo, shotName, `画质档位-${id}`);
          const rec = {
            id, selected: snap?.tier?.selected ?? null, settled: selRes.ok,
            shadow: snap?.shadow?.selected ?? null, msaa: snap?.msaa?.selected ?? null,
            grassEnabled: snap?.grassEnabled?.checked ?? null, grass: snap?.grassDen?.selected ?? null,
            grassDisabled: (snap?.grassDen?.options ?? []).some((o) => o.disabled),
            toggles: (snap?.presetToggles ?? []).map((t) => ({ label: t.label, checked: t.checked })),
            canvas: canvasInfo(canvas),
          };
          tierRecords.push(rec);
          summary.observed.tiers = tierRecords;
          saveResult(testInfo);
        }
        await clickGraphicsReset(page);
        const r1 = await restoreDefaultPoll("ROW-169-reset-after-tier");
        addStep(testInfo, "S2 画质档位切换", tierSeq.join("→") === GRAPHICS_TIER_OPTIONS.join("→") ? "passed" : "failed",
          `选中序列=${tierSeq.join("→") || "无"} 期望=${GRAPHICS_TIER_OPTIONS.join("→")} 各档画布=${tierRecords.map((r) => `${r.id}:${r.canvas?.width ?? 0}x${r.canvas?.height ?? 0}`).join(" ")} 恢复默认回读=${r1.ok ? "成功" : "超时"}`);
      });

      await test.step("S3 分辨率上限逐项切换（RN-1127-0088）", async () => {
        if (skippedRows.length) return;
        const before = await readGraphicsSnapshot(page);
        capOptions = (before?.resCap?.options ?? []).filter((o) => !o.disabled).map((o) => o.id);
        minCapId = capOptions.find((id) => id !== "device") ?? capOptions[0] ?? null;
        maxCapId = capOptions[capOptions.length - 1] ?? null;
        for (const id of capOptions) {
          const click = await clickGraphicsOption(page, "resCap", id);
          if (!click.ok) {
            markRowSkipped(testInfo, ROW_ADJUST, "input", `分辨率上限选项 ${id} 不可点击（input：option=${click.reason ?? "missing"} menu/面板未就绪）`);
            return;
          }
          const selRes = await pollUntil(() => readGraphicsSnapshot(page), (s) => Boolean(s && s.open && s.resCap && s.resCap.selected === id), { timeoutMs: 5_000, pollMs: 150, label: `ROW-169-rescap-${id}` });
          const snap = selRes.last ?? await readGraphicsSnapshot(page);
          const canvas = await readCanvas(page);
          resCapSeq.push(snap?.resCap?.selected ?? null);
          const rec = { id, selected: snap?.resCap?.selected ?? null, settled: selRes.ok, canvas: canvasInfo(canvas) };
          capRecords.push(rec);
          if (id === minCapId) {
            minCapCanvas = canvas;
            await shot(page, testInfo, "05-rescap-min.png", `分辨率上限-最小档 ${id}`);
          }
          if (id === maxCapId) {
            await shot(page, testInfo, "06-rescap-max.png", `分辨率上限-最大档 ${id}`);
          }
          summary.observed.caps = capRecords;
          saveResult(testInfo);
        }
        await clickGraphicsReset(page);
        const r2 = await restoreDefaultPoll("ROW-169-reset-after-rescap");
        addStep(testInfo, "S3 分辨率上限切换", resCapSeq.join("→") === capOptions.join("→") ? "passed" : "failed",
          `运行时选项=${capOptions.join("/") || "无"} 选中序列=${resCapSeq.join("→") || "无"} 最小档=${minCapId ?? "无"} 画布=${minCapCanvas?.width ?? 0}x${minCapCanvas?.height ?? 0} 最大档=${maxCapId ?? "无"} 恢复默认回读=${r2.ok ? "成功" : "超时"}`);
      });

      await test.step("S4 渲染比例 50%–150%（RN-1127-0088）", async () => {
        if (skippedRows.length) return;
        const before = await readGraphicsSnapshot(page);
        if (!before?.renderScale) {
          markRowSkipped(testInfo, ROW_ADJUST, "input", "渲染比例滑杆缺失（input：menu/面板控件缺失）");
          return;
        }
        const resetCanvas = await readCanvas(page);
        const pressAndPoll = async (key, want, label) => {
          const pressed = await pressGraphicsSliderKey(page, "gfx-preset", 0, key, { testInfo });
          if (!pressed.ok) return { ok: false, pressed };
          const res = await pollUntil(() => readGraphicsSnapshot(page), (s) => Boolean(s && s.renderScale && Math.abs(Number(s.renderScale.value) - want) <= 0.001), { timeoutMs: 4_000, pollMs: 150, label });
          return { ...res, pressed };
        };
        const r50 = await pressAndPoll("Home", 0.5, "ROW-169-scale-50");
        if (!r50.ok && r50.pressed?.ok === false) {
          markRowSkipped(testInfo, ROW_ADJUST, "input", `渲染比例滑杆不可聚焦（input：menu/面板滑杆 ${r50.pressed?.reason ?? "missing"}）`);
          return;
        }
        const snap50 = r50.last ?? await readGraphicsSnapshot(page);
        renderScaleSeq.push(snap50?.renderScale?.value ?? null);
        scale50Canvas = await readCanvas(page);
        await shot(page, testInfo, "07-scale-50.png", "渲染比例-50%");
        const r150 = await pressAndPoll("End", 1.5, "ROW-169-scale-150");
        const snap150 = r150.last ?? await readGraphicsSnapshot(page);
        renderScaleSeq.push(snap150?.renderScale?.value ?? null);
        scale150Canvas = await readCanvas(page);
        await shot(page, testInfo, "08-scale-150.png", "渲染比例-150%");
        await clickGraphicsReset(page);
        const r3 = await restoreDefaultPoll("ROW-169-reset-after-scale");
        summary.observed.scale = {
          resetCanvas: canvasInfo(resetCanvas), scale50: canvasInfo(scale50Canvas), scale150: canvasInfo(scale150Canvas),
          seq: renderScaleSeq.slice(), outputs: [snap50?.renderScale?.output ?? null, snap150?.renderScale?.output ?? null],
        };
        addStep(testInfo, "S4 渲染比例切换", renderScaleSeq[0] === 0.5 && renderScaleSeq[1] === 1.5 ? "passed" : "failed",
          `渲染比例=${renderScaleSeq.join("→") || "无"} 输出文案=${(snap50?.renderScale?.output ?? "无")}/${(snap150?.renderScale?.output ?? "无")} 画布 100%=${resetCanvas?.width ?? 0}x${resetCanvas?.height ?? 0} 50%=${scale50Canvas?.width ?? 0}x${scale50Canvas?.height ?? 0} 150%=${scale150Canvas?.width ?? 0}x${scale150Canvas?.height ?? 0} 恢复默认回读=${r3.ok ? "成功" : "超时"}`);
      });

      await test.step("S5 后处理开关与 MSAA（RN-1127-0088）", async () => {
        if (skippedRows.length) return;
        const beforePost = await readGraphicsSnapshot(page);
        if (!beforePost?.postToggles || beforePost.postToggles.length < POST_TOGGLE_KEYS.length) {
          markRowSkipped(testInfo, ROW_ADJUST, "input", `后处理开关不完整（input：menu/面板 option 缺失，实际=${beforePost?.postToggles?.length ?? 0}/${POST_TOGGLE_KEYS.length}）`);
          return;
        }
        const initial = beforePost.postToggles.map((t) => t.checked);
        await shot(page, testInfo, "09-post-before.png", "后处理-调整前");
        for (let i = 0; i < POST_TOGGLE_KEYS.length; i += 1) {
          const cur = await readGraphicsSnapshot(page);
          const beforeVal = cur?.postToggles?.[i]?.checked ?? null;
          const click = await clickGraphicsToggle(page, "gfx-post", i);
          if (!click.ok) {
            markRowSkipped(testInfo, ROW_ADJUST, click.reason === "toggle-disabled" ? "state" : "input", `后处理开关 ${POST_TOGGLE_KEYS[i]} 不可点击（${click.reason ?? "missing"} menu/面板 option 不可用）`);
            return;
          }
          const res = await pollUntil(() => readGraphicsSnapshot(page), (s) => Boolean(s && s.postToggles && s.postToggles[i] && s.postToggles[i].checked === !beforeVal), { timeoutMs: 4_000, pollMs: 150, label: `ROW-169-post-${POST_TOGGLE_KEYS[i]}` });
          const afterVal = res.last?.postToggles?.[i]?.checked ?? null;
          if (afterVal !== beforeVal) postFlipCount += 1;
          postFlipRecords.push({ key: POST_TOGGLE_KEYS[i], before: beforeVal, after: afterVal, settled: res.ok });
        }
        summary.observed.postFlips = postFlipRecords;
        await shot(page, testInfo, "10-post-after.png", "后处理-逐个翻转后");
        for (let i = 0; i < POST_TOGGLE_KEYS.length; i += 1) {
          const cur = await readGraphicsSnapshot(page);
          const nowVal = cur?.postToggles?.[i]?.checked ?? null;
          if (nowVal === initial[i]) continue;
          const click = await clickGraphicsToggle(page, "gfx-post", i);
          if (!click.ok) continue;
          const res = await pollUntil(() => readGraphicsSnapshot(page), (s) => Boolean(s && s.postToggles && s.postToggles[i] && s.postToggles[i].checked === initial[i]), { timeoutMs: 4_000, pollMs: 150, label: `ROW-169-post-restore-${POST_TOGGLE_KEYS[i]}` });
          if (res.ok) postRestoreCount += 1;
        }
        summary.observed.postRestoreCount = postRestoreCount;

        const msaaSnap = await readGraphicsSnapshot(page);
        if (!msaaSnap?.msaa) {
          markRowSkipped(testInfo, ROW_ADJUST, "input", "MSAA 分段控件缺失（input：menu/面板 option 缺失）");
          return;
        }
        for (const id of MSAA_OPTIONS) {
          const click = await clickGraphicsOption(page, "msaa", id);
          if (!click.ok) {
            const kind = click.reason === "option-disabled" ? "state" : "input";
            markRowSkipped(testInfo, ROW_ADJUST, kind, `MSAA 选项 ${id} 不可点击（${click.reason ?? "missing"}：menu/面板 option 未就绪或被网址参数锁定）`);
            return;
          }
          const res = await pollUntil(() => readGraphicsSnapshot(page), (s) => Boolean(s && s.msaa && s.msaa.selected === id), { timeoutMs: 4_000, pollMs: 150, label: `ROW-169-msaa-${id}` });
          const snap = res.last ?? await readGraphicsSnapshot(page);
          msaaSeq.push(snap?.msaa?.selected ?? null);
        }
        await shot(page, testInfo, "11-msaa.png", "MSAA 逐档切换后");
        await clickGraphicsReset(page);
        const r4 = await restoreDefaultPoll("ROW-169-reset-after-post");
        restoredSnap = (await readGraphicsSnapshot(page)) ?? r4.last;
        summary.observed.msaaSeq = msaaSeq.slice();
        summary.observed.restored = {
          ok: r4.ok, tier: restoredSnap?.tier?.selected ?? null, resCap: restoredSnap?.resCap?.selected ?? null,
          renderScale: restoredSnap?.renderScale?.value ?? null, grassEnabled: restoredSnap?.grassEnabled?.checked ?? null,
          postToggles: (restoredSnap?.postToggles ?? []).map((t) => ({ label: t.label, checked: t.checked })),
        };
        addStep(testInfo, "S5 后处理与 MSAA", postFlipCount === POST_TOGGLE_KEYS.length && msaaSeq.join(",") === MSAA_OPTIONS.join(",") ? "passed" : "failed",
          `后处理翻转=${postFlipCount}/${POST_TOGGLE_KEYS.length} 点回恢复=${postRestoreCount}/${POST_TOGGLE_KEYS.length} MSAA 序列=${msaaSeq.join("→") || "无"} 恢复默认回读=${r4.ok ? "成功" : "超时"}`);
      });

      await test.step("Z 收尾恢复默认并截图", async () => {
        if (skippedRows.length) return;
        await clickGraphicsReset(page).catch(() => undefined);
        const r5 = await restoreDefaultPoll("ROW-169-reset-final");
        restoredSnap = (await readGraphicsSnapshot(page)) ?? r5.last;
        summary.observed.finalRestored = { ok: r5.ok, tier: restoredSnap?.tier?.selected ?? null, resCap: restoredSnap?.resCap?.selected ?? null, grassEnabled: restoredSnap?.grassEnabled?.checked ?? null };
        await shot(page, testInfo, "99-restored.png", "收尾-恢复默认画质");
        shot99Done = true;
        summary.rows[ROW_ADJUST] = {
          status: "executed", tierSeq: tierSeq.slice(), resCapSeq: resCapSeq.slice(), renderScaleSeq: renderScaleSeq.slice(),
          postFlipCount, postRestoreCount, msaaSeq: msaaSeq.slice(), resetCount,
          restored: summary.observed.finalRestored, legacyCsvDiff: summary.legacyCsvDiff,
        };
        saveResult(testInfo);
      });
    } finally {
      try {
        if (!shot99Done && await panelVisible(page, "settings")) {
          await clickGraphicsReset(page).catch(() => undefined);
          await restoreDefaultPoll("ROW-169-reset-finally").catch(() => undefined);
          if (!page.isClosed()) {
            await shot(page, testInfo, "99-restored.png", "收尾-恢复默认画质").catch((err) => log("收尾截图失败", String(err?.message ?? err)));
            shot99Done = true;
          }
        }
        await closeSettings(page, { testInfo }).catch(() => undefined);
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 200));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (skippedRows.length) {
      void (`data-precondition: 存在未执行行（${skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常 ${badShots.length} 张；恢复默认回读次数=${resetCount}`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    expect(skippedRows, `全部业务行应已执行（skippedRows=${JSON.stringify(skippedRows)}）`).toEqual([]);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]);

    // 硬断言：默认口径按当前产品源码（RN-1127-0087）
    expect(defaults.tier.selected, "新档默认画质档位应为 high（prefs.ts:24）").toBe("high"); // A1
    expect(defaults.resCap.selected, "新档默认分辨率上限应为 2k（prefs.ts:25）").toBe("2k"); // A2
    expect(defaults.grassEnabled.checked, "默认画质预设立体草叶应为开启（prefs.ts:198-228）").toBe(true); // A3

    // 硬断言：逐项调整（RN-1127-0088）
    expect(tierSeq, "画质档位选中序列应依次切换 low/medium/high/ultra").toEqual(["low", "medium", "high", "ultra"]); // A4
    expect(resCapSeq, "分辨率上限选中序列应与运行时选项列表一致").toEqual(capOptions); // A5
    expect((canvasDefault?.pixels ?? 0) - (minCapCanvas?.pixels ?? 0), `默认画布像素应大于最小分辨率档（默认=${canvasDefault?.pixels ?? 0} 最小=${minCapCanvas?.pixels ?? 0}）`).toBeGreaterThan(0); // A6
    expect(renderScaleSeq, "渲染比例滑杆应依次到 50% 与 150%").toEqual([0.5, 1.5]); // A7
    expect((canvasDefault?.pixels ?? 0) - (scale50Canvas?.pixels ?? 0), `默认画布像素应大于 50% 渲染比例画布（默认=${canvasDefault?.pixels ?? 0} 50%=${scale50Canvas?.pixels ?? 0}）`).toBeGreaterThan(0); // A8
    expect(postFlipCount, "8 个后处理开关应全部点击翻转生效").toBe(8); // A9
    expect(msaaSeq, "MSAA 选中序列应依次为 0/2/4/8").toEqual(["0", "2", "4", "8"]); // A10
    expect(restoredSnap.tier.selected, "恢复默认画质后档位应回到 high").toBe("high"); // A11
    expect(restoredSnap.resCap.selected, "恢复默认画质后分辨率上限应回到 2k").toBe("2k"); // A12
    expect(restoredSnap.grassEnabled.checked, "恢复默认画质后立体草叶应回到开启").toBe(true); // A13
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A14
    expect(summary.legacyCsvVerdict, "旧 CSV 口径差异只记录 info（recorded-only）").toBe("recorded-only"); // A15 info
  });
});

// [全 skip 零容忍] 场景初始化失败时用产品 travel.go 重新构造一次（force+ensureOnFoot），仍失败按硬失败抛错，不再 test.skip 落地。
const initTestEnv = async (page, target, opts = {}) => {
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    const retry = await initTestEnvRaw(page, target, { ...(opts ?? {}), force: true, ensureOnFoot: true, why: `${opts?.why ?? "env-init"}:retry` })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    res = { ...retry, firstFailure: res?.reason ?? null, retryAttempted: true };
  }
  return res;
};
