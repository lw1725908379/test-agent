/**
 * ROW-171 RN-1127-0325~0327｜地图标点按类型过滤 → 地图缩放到最小 → 地图缩放到最大
 * 一句话目的：在地图面板上用真实 UI（图例/筛选按钮、滚轮、缩放滑杆）验证「按类型过滤仅显示所选类型且数量减少、切回默认恢复完整」，并滚轮到达最小/最大缩放端，记录覆盖范围、可读性、细节与建筑标注（可读性/细节只记 info，不作门槛）。
 *
 * 设计原则：
 *   - 单 test / 一次前置：`initTestEnv(motel)` 统一会话与场景（selfScene：`test.use({scene:false})` + cases.json `selfScene:true`）；
 *     地图面板打开后的交互不经 `guard.act`（`clearOcclusion` 会关闭可见面板），只有开图的 M 键走 `guard.act(aliveProbe:false, allowPromptMenu:true)`。
 *   - 行级独立：0325/0326/0327 各自保留前置判断与 rowFailed(kind)；某行前置不满足记 failed 并保留归因，末尾 `unmetRows` 硬断言统一拦截（零 skip，绝不伪记 executed）。
 *   - 等待全部产品状态驱动：开图轮询面板/视图/标点/滑杆（≤15s）、筛选轮询 `is-hide-*`/`aria-pressed`/可见计数（≤4s）、滚轮轮询 `norm` 变化（≤1.5s×2 重试）、收尾关图（≤4s）；无固定 sleep 当就绪判据。
 *   - 硬断言只读产品结构状态：面板可见、`aria-pressed`、`.rn-pc-cm-plane.is-hide-*`、可见标点分组计数、缩放滑杆 norm、缩放按钮 disabled、px 覆盖尺寸；可读性/建筑细节只记 info/summary。
 *   - 先截图/落盘（shot 校验 >1KB，失败即抛错），最后统一断言；本机地图偏好（localStorage + 图例开关 + 缩放比例）记录原值并在收尾恢复回读。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(motel) ok（scene 失败 → 抛错）；closeIntro + ensureInput ok（occluded → 抛错 input）；记录 mapPrefs 原值
 *      动作：读 localStorage['robrun.mapObjectives.v1'] 原值；按真实 M 键打开地图（guard.act aliveProbe:false allowPromptMenu:true）→ 轮询面板/视图/标点/缩放滑杆就绪
 *      断言：地图面板可见（A1）
 *      证据：00-env.png、01-map-open.png
 *      结果：记录 filterBefore 可见标点分组基线；记录原缩放 originalNorm 并用产品缩放滑杆归一到 0.5（仅 info，收尾恢复原值）
 *   ── A 组：过滤（RN-1127-0325）──
 *   A1 RN-1127-0325 地图标点按类型过滤
 *      前置：基线可见标点 ≥2 个过滤分组；存在目标分组（visible===raw 且其它分组 visible>0）→ 否则 rowFailed(state)
 *      动作：展开图例/筛选（点击 .rn-pc-cm-expand）→ 截 02-filter-before.png → 逐个关闭其它 5 个过滤分组（真实点击 .rn-pc-cm-filter）
 *            → 轮询 plane hide class/aria-pressed/可见计数：目标分组可见>0、其它分组可见=0、隐藏分组加 is-hide
 *            → 截 03-filter-single.png → 逐个切回默认（全部 pressed=true）→ 轮询 filtersOff=0 且 visibleTotal 恢复基线 → 截 04-filter-restored.png
 *      断言：目标分组可见>0；其它分组可见合计=0；baseline.visibleTotal - single.visibleTotal > 0；恢复后 filtersOff=0 且 visibleTotal===baseline.visibleTotal
 *      证据：02-filter-before.png、03-filter-single.png、04-filter-restored.png
 *      结果：过滤全部恢复默认，不消耗资源
 *   ── B 组：缩放到最小（RN-1127-0326）──
 *   B1 RN-1127-0326 地图缩放到最小
 *      前置：地图已开；当前 norm>0（已归一 0.5）；否则 rowFailed(state)
 *      动作：记录 beforeMinState（norm/plane px）→ 鼠标移到 .rn-pc-cm-frame 中心滚轮向下（deltaY=120/次，每次 3 档，轮询 norm 变小）直到 norm===0
 *            → 读 minState（norm/pct/zoomOutDisabled/plane px/可见标点/标签文本）→ 截 05-zoom-min.png
 *      断言：norm===0；zoomOutDisabled===true；beforeMin.planeWidth - min.planeWidth > 0（覆盖缩小）；可读性/范围只记 summary
 *      证据：05-zoom-min.png
 *      结果：地图停在最小缩放（后续 B2 复用该状态）
 *   ── C 组：缩放到最大（RN-1127-0327）──
 *   C1 RN-1127-0327 地图缩放到最大
 *      前置：B1 后 norm===0；否则从当前值滚轮向上
 *      动作：滚轮向上（deltaY=-120/次）直到 norm===1 → 读 maxState（norm/pct/zoomInDisabled/plane px/可见标点/建筑标点/标签）→ 截 06-zoom-max.png
 *      断言：norm===1；zoomInDisabled===true；max.planeWidth - min.planeWidth > 0；细节/建筑标注只记 summary
 *      证据：06-zoom-max.png
 *      结果：地图停在最大缩放
 *   Z 收尾（finally 必跑）
 *      动作：图例展开状态恢复原值 → 缩放滑杆恢复 originalNorm → Escape 关闭地图（失败用 __panels.close 兜底并记 via）
 *            → 恢复 localStorage['robrun.mapObjectives.v1'] 原值并回读 → 截 99-map-closed.png
 *      断言：截图完整性；全部 executed 行按断言清单硬断言；unmetRows 必须为空（否则硬断言失败，不 skip）
 *      证据：99-map-closed.png
 *      结果：地图面板关闭、本机看图偏好恢复
 *
 * 前置 / 失败归因条件（全部 前置未满足；失败按硬断言/抛错，不 skip）：
 *   - scene：initTestEnv(motel) 失败 / 不在 motel 场景（locId/场景未就绪）
 *   - input：ensureInput 失败（loading/overlay 遮挡）；M 键未打开地图面板或面板/视图/标点/滑杆未就绪（menu/overlay/loading）；图例侧栏无法展开；筛选按钮点击未生效；滚轮未改变 norm
 *   - state：地图当前无可选过滤目标（key/option 前置不满足：可见标点分组不足或目标分组被叠放隐藏）；当前缩放不在可滚轮变化的区间
 *   - inventory：无（不读背包/物品）
 *
 * 资源预算：无一次性资源（不消耗容器/门/存档槽/标点 PinStore 内存态；地图过滤/缩放仅本次面板会话与本机偏好，收尾归位）。

 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、01-map-open.png、02-filter-before.png、03-filter-single.png、04-filter-restored.png、05-zoom-min.png、06-zoom-max.png、99-map-closed.png
 *
 * 断言顺序：先截图与 result.json 增量落盘（finally 收尾）→ 若有 unmetRows 则记失败步骤并由末尾硬断言拦截 → 证据截图完整性（缺失/过小 = []）→ A1 面板可见 → A2 过滤单类型（目标可见>0、其它=0、总数减少）→ A3 过滤恢复（filtersOff=0、总数回基线）→ A4 缩放最小（norm=0、缩小禁用、覆盖变小）→ A5 缩放最大（norm=1、放大禁用、覆盖变大）。
 * 预期耗时：60–90 秒（init 10–25 秒 + 地图打开/筛选/滚轮 15–20 秒 + 8 张截图与落盘 5–8 秒；test.setTimeout 240 秒）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { pollUntil } from "../flows/poll.mjs";
import {
  MAP_FILTER_IDS, MAP_PREFS_KEY,
  readMapState, readMapPrefsRaw, restoreMapPrefsRaw, openMapByKey, ensureMapRail,
  setFilterHidden, wheelZoomToEnd, setZoomNorm, closeMapByKey, pickFilterSummary,
} from "../flows/b01-dev-b01-05.mjs";

const CASE_ID = "ROW-171";
const ROW_FILTER = "RN-1127-0325";
const ROW_MIN = "RN-1127-0326";
const ROW_MAX = "RN-1127-0327";
const SCENE_ID = "motel";
const PREFERRED_TARGETS = ["exit", "trade", "facility"];

const steps = [];
const shots = [];
const unmetRows = [];
const summary = {
  wi: "DEV-B01-05", scene: SCENE_ID, rows: {}, gm: [], map: {}, prefKey: MAP_PREFS_KEY,
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, name: "RN-1127-0325~0327｜地图标点按类型过滤 / 地图缩放到最小 / 地图缩放到最大", module: "载具与驾驶体验",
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
  shots.push({ name, label, path: file, size });
  await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return file;
};
const rowFailed = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "failed", kind, reason };
  unmetRows.push({ id, kind, reason });
  addStep(testInfo, id, "failed", `前置未满足(${kind}): ${reason}`);
};
const executeRow = (testInfo, id, message, data) => {
  summary.rows[id] = { status: "executed", ...data };
  addStep(testInfo, id, "passed", message);
};

const pickTargetFilter = (snap) => {
  const ids = [...PREFERRED_TARGETS, ...MAP_FILTER_IDS.filter((id) => !PREFERRED_TARGETS.includes(id))];
  for (const id of ids) {
    const vis = Number(snap.byFilter?.[id] ?? 0);
    const total = Number(snap.totalByFilter?.[id] ?? 0);
    const others = Object.entries(snap.byFilter ?? {}).filter(([k]) => k !== id).reduce((n, [, v]) => n + Number(v || 0), 0);
    if (vis >= 1 && total === vis && others >= 1) return id;
  }
  return null;
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-171｜地图设置改键与收尾", () => {
  test("RN-1127-0325~0327｜地图标点按类型过滤 / 地图缩放到最小 / 地图缩放到最大", async ({ game }, testInfo) => {
    test.setTimeout(240_000);
    const { page } = game;
    saveResult(testInfo);

    let mapBase = null;
    let filterBefore = null;
    let targetId = null;
    let singleState = null;
    let restoredState = null;
    let beforeMinState = null;
    let minState = null;
    let maxState = null;
    let prefRaw = { raw: null, parsed: null };
    let originalNorm = null;
    let originalRailOpen = false;
    let closeInfo = null;
    let restoredPrefRaw = null;

    try {
      await test.step("S0 场景、输入与地图前置", async () => {
        const init = await initTestEnv(page, SCENE_ID, { force: false, ensureOnFoot: true, testInfo, why: CASE_ID });
        if (!init.ok) {
          addStep(testInfo, "S0 场景与输入前置", "failed", `场景初始化失败（locId/${SCENE_ID}）：${init.reason ?? "unknown"}`);
          throw new Error(`data-precondition: 场景初始化失败（scene：initTestEnv(${SCENE_ID}) ${init.reason ?? "unknown"}）`);
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 4_000 });
        if (!ub.ok) {
          addStep(testInfo, "S0 场景与输入前置", "failed", `输入被阻塞（loading/overlay）：${ub.reason ?? ub.overlay?.state ?? "unknown"}`);
          throw new Error(`data-precondition: 输入被阻塞（input：overlay/loading ${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
        }
        prefRaw = await readMapPrefsRaw(page);
        originalRailOpen = prefRaw?.parsed?.open === true;
        summary.map.prefsBefore = prefRaw;
        summary.map.originalRailOpen = originalRailOpen;
        await shot(page, testInfo, "00-env.png", "场景与输入就绪");

        const opened = await openMapByKey(page, { testInfo, reason: "ROW-171-open-map" });
        if (!opened.ok || !opened.state) {
          addStep(testInfo, "S0 打开地图", "failed", `M 键开图或地图视图未就绪（menu/overlay/loading）：${opened.reason ?? "timeout"}`);
          throw new Error(`data-precondition: M 键打开地图面板失败或视图/标点/缩放控件未就绪（input：menu/overlay/loading，reason=${opened.reason ?? "map-open-timeout"}）`);
        }
        mapBase = opened.state;
        originalNorm = mapBase.zoom.norm;
        summary.map.originalNorm = originalNorm;
        summary.map.open = {
          locId: mapBase.locId, titleKind: mapBase.titleKind, titleName: mapBase.titleName, form: mapBase.form,
          markers: mapBase.markerCount, grouped: mapBase.groupedTotal, visible: mapBase.visibleTotal,
          byFilter: mapBase.byFilter, totalByFilter: mapBase.totalByFilter,
          zoom: mapBase.zoom, railOpen: mapBase.railOpen, via: opened.already ? "already-open" : "key-m",
        };
        await shot(page, testInfo, "01-map-open.png", "地图打开");

        // 会话内过滤显隐不跨会话持久（页面内 hiddenFilters 模块 Set）：若上次残留有关闭分组，先开图例并全部切回默认再取基线
        let filterNormalizedFrom = null;
        const curFilters = await readMapState(page);
        if (curFilters && curFilters.filtersOffCount > 0) {
          filterNormalizedFrom = [...curFilters.planeHide];
          await ensureMapRail(page, true);
          for (const id of MAP_FILTER_IDS) await setFilterHidden(page, id, false);
          mapBase = (await readMapState(page)) ?? mapBase;
        }
        summary.map.filterNormalizedFrom = filterNormalizedFrom;

        // 归一缩放 0.5，保证滚轮最小/最大都有变化空间（不替代滚轮动作；收尾恢复 originalNorm）
        if (mapBase.zoom.norm === null || Math.abs(mapBase.zoom.norm - 0.5) > 0.002) {
          const set = await setZoomNorm(page, 0.5);
          mapBase = set.state ?? (await readMapState(page)) ?? mapBase;
        }
        filterBefore = pickFilterSummary(mapBase);
        summary.map.zoomNormalizedTo = mapBase?.zoom?.norm ?? null;
        summary.map.baseline = filterBefore;
        addStep(testInfo, "S0 地图前置", "passed",
          `场景=${SCENE_ID} 面板=是 标点总数=${mapBase.groupedTotal} 可见=${mapBase.visibleTotal} 缩放=${mapBase?.zoom?.norm ?? "无"} 图例=${originalRailOpen ? "开" : "关"} 目标可见分组=${JSON.stringify(filterBefore?.visibleGroups ?? [])}`);
      });

      await test.step("A 组：地图标点按类型过滤（RN-1127-0325）", async () => {
        const snap = filterBefore ?? pickFilterSummary(await readMapState(page));
        targetId = pickTargetFilter(snap);
        if (!targetId) {
          rowFailed(testInfo, ROW_FILTER, "state", `地图当前无满足条件的过滤目标（key/option 前置不满足：可见分组=${JSON.stringify(snap?.visibleGroups ?? [])} byFilter=${JSON.stringify(snap?.byFilter ?? {})}）`);
          return;
        }
        const rail = await ensureMapRail(page, true);
        if (!rail.ok) {
          rowFailed(testInfo, ROW_FILTER, "input", `图例/筛选侧栏无法展开（input：menu/overlay 面板未响应，railOpen=${rail.state?.railOpen ?? "无"}）`);
          return;
        }
        await shot(page, testInfo, "02-filter-before.png", "过滤前-全部标点");
        let failed = null;
        for (const id of MAP_FILTER_IDS) {
          if (id === targetId) continue;
          const r = await setFilterHidden(page, id, true);
          if (!r.ok) { failed = `关闭筛选 ${id} 未生效（input：menu/面板未更新）`; break; }
        }
        if (!failed) {
          const singleRes = await pollUntil(() => readMapState(page), (s) => {
            if (!s) return false;
            const others = MAP_FILTER_IDS.filter((id) => id !== targetId).reduce((n, id) => n + Number(s.byFilter?.[id] ?? 0), 0);
            const targetHidden = s.planeHide.includes(targetId);
            const othersHidden = MAP_FILTER_IDS.filter((id) => id !== targetId).every((id) => s.planeHide.includes(id));
            return Number(s.byFilter?.[targetId] ?? 0) > 0 && others === 0 && !targetHidden && othersHidden;
          
          }, { timeoutMs: 4_000, pollMs: 150, label: "map-filter-single" });
          if (!singleRes.ok) failed = `过滤为单一类型后计数/显隐未收敛（input：menu/面板未更新，byFilter=${JSON.stringify(singleRes.last?.byFilter ?? {})} planeHide=${JSON.stringify(singleRes.last?.planeHide ?? [])}）`;
          else singleState = singleRes.last;
        }
        await shot(page, testInfo, "03-filter-single.png", "仅显示所选类型标点");
        // 无论是否失败都尝试全部切回默认
        for (const id of MAP_FILTER_IDS) {
          if (id === targetId) continue;
          await setFilterHidden(page, id, false);
        }
        const restoredRes = await pollUntil(() => readMapState(page), (s) => Boolean(s) && s.filtersOffCount === 0 && s.planeHide.length === 0 && s.visibleTotal === filterBefore.visibleTotal, { timeoutMs: 4_000, pollMs: 150, label: "map-filter-restore" });
        restoredState = restoredRes.ok ? restoredRes.last : await readMapState(page);
        await shot(page, testInfo, "04-filter-restored.png", "过滤切回默认");
        if (failed) {
          rowFailed(testInfo, ROW_FILTER, "input", failed);
          return;
        }
        if (!restoredRes.ok) {
          rowFailed(testInfo, ROW_FILTER, "input", `过滤切回默认未恢复基线（input：menu/overlay 面板未更新，filtersOff=${restoredState?.filtersOffCount} visible=${restoredState?.visibleTotal} 基线=${filterBefore.visibleTotal}）`);
          return;
        }
        executeRow(testInfo, ROW_FILTER,
          `过滤目标=${targetId}；单一类型可见=${singleState.byFilter[targetId]}（其它分组合计=0，基线总可见=${filterBefore.visibleTotal}→单一=${singleState.visibleTotal}）；恢复默认 filtersOff=${restoredState.filtersOffCount} total=${restoredState.visibleTotal}`,
          { target: targetId, baseline: filterBefore, single: pickFilterSummary(singleState), restored: pickFilterSummary(restoredState) });
        summary.map.filter = { target: targetId, baseline: filterBefore, single: singleState ? pickFilterSummary(singleState) : null, restored: restoredState ? pickFilterSummary(restoredState) : null };
      });

      await test.step("B 组：地图缩放到最小（RN-1127-0326）", async () => {
        beforeMinState = await readMapState(page);
        if (!beforeMinState?.panelVisible) {
          rowFailed(testInfo, ROW_MIN, "input", "地图面板未打开（input：loading/overlay 或面板被关闭）");
          return;
        }
        if (beforeMinState.zoom.norm === null || beforeMinState.zoom.norm <= 0.001) {
          const set = await setZoomNorm(page, 0.5);
          beforeMinState = set.state ?? (await readMapState(page));
        }
        const res = await wheelZoomToEnd(page, "out");
        minState = res.state ?? (await readMapState(page));
        await shot(page, testInfo, "05-zoom-min.png", "地图缩放到最小");
        if (!res.ok) {
          rowFailed(testInfo, ROW_MIN, "input", `滚轮缩小未到达最小级别（input：menu/loading 焦点或面板未接收滚轮，norm=${res.last?.zoom?.norm ?? "无"} steps=${res.steps} reason=${res.reason ?? "unknown"}）`);
          return;
        }
        const st = minState;
        executeRow(testInfo, ROW_MIN,
          `缩放=${st.zoom.norm}（倍率=${st.zoom.pct || "无"}）；缩小按钮禁用=${st.zoom.zoomOutDisabled ? "是" : "否"}；平面宽=${st.zoom.planeWidth}px（前 ${beforeMinState.zoom.planeWidth}px）；可见标点=${st.visibleTotal}/${st.groupedTotal}；可读文本=${st.labels.length} 条`,
          {
            norm: st.zoom.norm, pct: st.zoom.pct, zoomOutDisabled: st.zoom.zoomOutDisabled,
            planeWidth: st.zoom.planeWidth, planeHeight: st.zoom.planeHeight, frameRect: st.zoom.frameRect,
            beforePlaneWidth: beforeMinState.zoom.planeWidth, visible: st.visibleTotal, grouped: st.groupedTotal,
            byFilter: st.byFilter, labels: st.labels, steps: res.steps,
          });
        summary.map.zoomMin = {
          norm: st.zoom.norm, pct: st.zoom.pct, zoomOutDisabled: st.zoom.zoomOutDisabled,
          planeWidth: st.zoom.planeWidth, planeHeight: st.zoom.planeHeight, frameRect: st.zoom.frameRect,
          beforePlaneWidth: beforeMinState.zoom.planeWidth, beforeNorm: beforeMinState.zoom.norm,
          visible: st.visibleTotal, byFilter: st.byFilter, labels: st.labels, steps: res.steps,
        };
      });

      await test.step("C 组：地图缩放到最大（RN-1127-0327）", async () => {
        const current = await readMapState(page);
        if (!current?.panelVisible || current.zoom.norm === null) {
          rowFailed(testInfo, ROW_MAX, "input", "地图面板/缩放控件不可用（input：menu/overlay 面板未就绪）");
          return;
        }
        const res = await wheelZoomToEnd(page, "in");
        maxState = res.state ?? (await readMapState(page));
        await shot(page, testInfo, "06-zoom-max.png", "地图缩放到最大");
        if (!res.ok) {
          rowFailed(testInfo, ROW_MAX, "input", `滚轮放大未到达最大级别（input：menu/loading 焦点或面板未接收滚轮，norm=${res.last?.zoom?.norm ?? "无"} steps=${res.steps} reason=${res.reason ?? "unknown"}）`);
          return;
        }
        const st = maxState;
        const buildingMarkers = (st.markers || []).filter((m) => m.building && m.visible).map((m) => m.label).filter(Boolean).slice(0, 12);
        executeRow(testInfo, ROW_MAX,
          `缩放=${st.zoom.norm}（倍率=${st.zoom.pct || "无"}）；放大按钮禁用=${st.zoom.zoomInDisabled ? "是" : "否"}；平面宽=${st.zoom.planeWidth}px（最小态 ${minState?.zoom?.planeWidth ?? "无"}px）；可见标点=${st.visibleTotal}；可见建筑/标签=${buildingMarkers.length + (st.labels?.length ?? 0)} 条`,
          {
            norm: st.zoom.norm, pct: st.zoom.pct, zoomInDisabled: st.zoom.zoomInDisabled,
            planeWidth: st.zoom.planeWidth, planeHeight: st.zoom.planeHeight, frameRect: st.zoom.frameRect,
            minPlaneWidth: minState?.zoom?.planeWidth ?? null, visible: st.visibleTotal, grouped: st.groupedTotal,
            byFilter: st.byFilter, markers: (st.markers || []).filter((m) => m.visible).map((m) => ({ id: m.id, filter: m.filter, label: m.label, building: m.building })).slice(0, 40),
            buildingMarkers, labels: st.labels, steps: res.steps,
          });
        summary.map.zoomMax = {
          norm: st.zoom.norm, pct: st.zoom.pct, zoomInDisabled: st.zoom.zoomInDisabled,
          planeWidth: st.zoom.planeWidth, planeHeight: st.zoom.planeHeight, frameRect: st.zoom.frameRect,
          minPlaneWidth: minState?.zoom?.planeWidth ?? null, minNorm: minState?.zoom?.norm ?? null,
          visible: st.visibleTotal, byFilter: st.byFilter, buildingMarkers, labels: st.labels, steps: res.steps,
        };
      });
    } finally {
      try {
        // 恢复图例展开状态
        const cur = await readMapState(page);
        if (cur?.panelVisible) {
          await ensureMapRail(page, originalRailOpen).catch(() => undefined);
          if (originalNorm !== null) await setZoomNorm(page, originalNorm).catch(() => undefined);
        }
        closeInfo = await closeMapByKey(page);
        summary.map.close = closeInfo;
        await restoreMapPrefsRaw(page, prefRaw?.raw ?? null);
        restoredPrefRaw = await readMapPrefsRaw(page);
        summary.map.prefsAfter = restoredPrefRaw;
        if (!page.isClosed()) await shot(page, testInfo, "99-map-closed.png", "收尾关闭地图并恢复偏好").catch((err) => log("收尾截图失败", String(err?.message ?? err)));
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (unmetRows.length) {
      addStep(testInfo, "未执行行汇总", "failed", `前置未满足：存在未执行行（${unmetRows.map((r) => `${r.id}:${r.kind}:${r.reason}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]); // 证据完整性

    // 硬断言：只读产品结构状态（面板/筛选/缩放），文案与可读性只记 summary
    expect(mapBase.panelVisible, "M 键应打开地图面板（#ui .panel[data-panel=map]）").toBe(true); // A1
    expect(singleState.byFilter[targetId], `过滤为单一类型后目标分组 ${targetId} 应仍有可见标点`).toBeGreaterThan(0); // A2
    expect(MAP_FILTER_IDS.filter((id) => id !== targetId).reduce((n, id) => n + Number(singleState.byFilter[id] ?? 0), 0), "过滤为单一类型后其它分组不应有可见标点").toBe(0); // A3
    expect(filterBefore.visibleTotal - singleState.visibleTotal, "过滤为单一类型后可见标点总数应减少").toBeGreaterThan(0); // A4
    expect(restoredState.filtersOffCount, "切回默认显示后筛选按钮应全部为开启（is-off 数=0）").toBe(0); // A5
    expect(restoredState.visibleTotal, `切回默认后可见标点应恢复基线（基线=${filterBefore.visibleTotal}，实际=${restoredState.visibleTotal}）`).toBe(filterBefore.visibleTotal); // A6
    expect(minState.zoom.norm, `滚轮缩小后缩放应为最小级别 0（实际=${minState.zoom.norm}）`).toBe(0); // A7
    expect(minState.zoom.zoomOutDisabled, "缩放到最小时缩小按钮应为禁用").toBe(true); // A8
    expect(beforeMinState.zoom.planeWidth - minState.zoom.planeWidth, `缩放到最小时平面覆盖应缩小（前=${beforeMinState.zoom.planeWidth}px，后=${minState.zoom.planeWidth}px）`).toBeGreaterThan(0); // A9
    expect(maxState.zoom.norm, `滚轮放大后缩放应为最大级别 1（实际=${maxState.zoom.norm}）`).toBe(1); // A10
    expect(maxState.zoom.zoomInDisabled, "缩放到最大时放大按钮应为禁用").toBe(true); // A11
    expect(maxState.zoom.planeWidth - minState.zoom.planeWidth, `缩放到最大时平面覆盖应大于最小态（最小=${minState.zoom.planeWidth}px，最大=${maxState.zoom.planeWidth}px）`).toBeGreaterThan(0); // A12
    expect(unmetRows, "三行业务均应执行（多行 spec 不允许跳过行冒充通过）").toEqual([]); // 多行守卫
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
