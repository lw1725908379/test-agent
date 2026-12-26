/**
 * ROW-180 RN-1127-0392｜地块描边与湾区轮廓透明度变化
 * 一句话目的：在全局地图（州地图）上验证缩放到极限并镜头稳定；在最大缩放下悬停湾区内地块，按产品源码口径核对地块描边出现（cell path d 非空、stroke-width=4）且湾区轮廓透明度降低（region opacity=0.55、region path d 非空），悬停不改变选中/卡片，退出悬停后清空轮廓。
 *
 * 设计原则：
 *   - 一次前置 / 单 test：只读 UI，无 GM/TP/身份/背包改动；`initTestEnv(motel)` → `leaveScene` → `mapUrlOf` 直达全局地图 → `waitForReady(realm)`（复用 flow 11 `leaveToRealmMap`）；finally 关闭面板并 `travel.go` 回 motel；
 *   - 产品源码口径（2026-12-18 总控裁决，非产品 bug 旧口径）：PC/Mobile `ui/realmHover.ts:20-21` 与 `ui-mobile/realmHover.ts:20-21` 均为 `outline(4)`（stroke-width=4）；`realmHover.ts:112` 悬停地块时 region path `opacity="0.55"`（否则 "1"）。CSV 预期「线宽 5」与源码 4 的差异写入 notes/oracleSources/info，不按旧线宽硬 fail；
 *   - 源码 `ui/realmGeometry.ts:61-63` `realmCellHoverEnabled(goalZoom,distance)` 要求 goalZoom≈1 且实际 distance≤minDistance*1.001，因此地块描边仅在最大缩放（End→aria 100）且镜头实际收敛后绘制：先验证总览（Home→aria 0，镜头稳定，region opacity=1 且无 cell 描边作为对照），再进入分区并 End 到最大悬停地块；
 *   - 定位走产品语义锚点：`[data-rn-component="realm-map-view"]`、`.rn-pc-rm-sector/.rn-pc-rm-cell`、`.rn-pc-rm-hover-svg path[0/1]`、`.rn-pc-rm-zoom-track[role="slider"]`（集中在 `test/flows/realm-map.mjs`）；
 *   - 输入绕过 guard.act：`flows/input.mjs:105-110,150-152` 把 loc=null 的州地图判为 stateMap blocked；确认 `waitForReady(realm)` + root 可见后直接发真实 page.mouse/keyboard 输入；
 *   - 等待产品状态驱动：`pollUntil` 等缩放 aria、镜头 transform 连续稳定（≥2 次间隔 250ms 相同）、hover path d/opacity/stroke-width（4~9s 超时）；固定等待仅用于鼠标移动后 120~320ms 防抖；
 *   - 硬断言只读产品 DOM 语义属性（zoomMin=0、镜头稳定采样≥2、cellPathLen>0、regionPathLen>0、stroke-width=4、region opacity=0.55、选中不变、mismatches=[]）；文案/旧线宽只 info；
 *   - 每步前后成对截图（>1KB），`result.json` 增量写中文 steps/shots，日志 `[chain]` ISO 行首。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(motel,force:false,ensureOnFoot:true) 成功；closeIntro；ensureInput ok；关闭残留面板
 *      动作：leaveScene(scene.quit) → mapUrlOf goto → waitForReady(realm) → 等 map 面板 + realm-map-view + 缩放条就绪
 *      断言：realm 根可见、panel=map、zoom track present；失败 → data-precondition(scene/input) 整链 skip
 *      证据：00-realm-map.png
 *      结果：全局地图就绪（单账号在线环境）；记录初始缩放/分区/格/设施数量
 *   ── S1 缩放到底并等待镜头稳定 ──
 *      前置：全局地图打开且缩放条可见
 *      动作：DOM 聚焦缩放条 → Home（等 aria=0）→ 采样可见 marker transform 直到连续 2 次间隔 250ms 相同 → 截 0392-zoom-min.png → 总览态悬停分区按钮中心记录 region 轮廓对照（opacity=1、cell 未启用）
 *      断言：① 缩放到底（zoomMin aria=0）② 镜头稳定采样 ≥2（record samples/stableCount）
 *      证据：0392-zoom-min.png
 *      结果：记录 zoomMin/stableMin/总览悬停对照（overviewRegion）
 *   ── S2 悬停湾区内地块 ──
 *      前置：总览分区可见；点击分区后可进入 detail 显示据点格
 *      动作：Home 总览 → 真实点击可见分区按钮 → 等 detail 层可见据点格 + 镜头稳定 → End 到最大缩放（aria=100，失败滚轮兜底）→ 等镜头稳定 → 选可见 topmost cell 中心真实 mouse.move 悬停 → pollUntil hover svg region/cell path d 非空且 region opacity=0.55 → 截 0392-hover-cell.png
 *      断言：① 地块描边出现：cell path d 长度 >0 且 cell/region stroke-width=4（源码口径，CSV 线宽 5 差异记 info）② 湾区轮廓存在且透明度降低：region path d 长度 >0 且 opacity=0.55（与总览 opacity=1 对照）③ 悬停不改变选中（sector 选中/pressed 与卡片标题前后一致）
 *      证据：0392-hover-cell.png
 *      结果：summary.rows[RN-1127-0392] 记录 sector/悬停点位/cell 描述/缩放/轮廓属性/选中对比
 *   ── S3 移出悬停（记录） ──
 *      动作：鼠标移到缩放条（layer 外）触发 pointerleave → 等 320ms → 读 hover svg（记录是否清空）；截 0392-leave-hover.png
 *      断言：只记录实际清空/残留状态（不引入新硬门槛）
 *      证据：0392-leave-hover.png
 *      结果：记录 leaveHover（regionLen/cellLen/opacity）
 *   Z 收尾（finally 必跑）
 *      清理：关闭 map 面板；若在州地图则 travel.go 回 motel（best-effort，记录结果）；annotation state-normalize；截 99-restored.png
 *      证据：截图完整性断言各 shot 存在且 >1KB；attach(steps) + result.json（中文 steps/shots + summary）
 *      硬断言：见上；末尾 `expect(skippedRows).toEqual([])` 与 `expect(summary.mismatches).toEqual([])`
 *
 * 前置 / skip 条件（全部 data-precondition；整链/单行 skip）：
 *   - scene：initTestEnv(motel)/leaveScene/goto 全局地图/waitForReady(realm) 失败；map 面板 / realm-map-view 不可见
 *   - state：缩放条 Home/End 无法到 0/100；所有分区无可见可悬停地块（记录分区 tried）；悬停未出现 cell 描边
 *   - input：ensureInput !ok；真实按键/鼠标移动被遮挡失败
 *   - inventory：不适用（只读 UI，无 GM/背包变更）
 *
 * 资源预算：无一次性资源；不改存档/不改缩放偏好（realm zoom 仅在内存，离开页面即重置）；无 markConsumed。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-realm-map.png、0392-zoom-min.png、0392-hover-cell.png、0392-leave-hover.png、99-restored.png
 *
 * 断言顺序：每步动作前后先截图/增量写盘，最后统一硬断言（硬断言只读产品状态；文案/旧线宽只 info）。
 * 预期耗时：约 1.5–3 分钟（leave→州地图 5–20s；缩放/悬停/分区切换 ~25s；回 motel 10–60s；test.setTimeout 480s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { closePanelSafe } from "../flows/b01-dev-b01-11.mjs";
import {
  enterRealmMap, readRealmMapState, readRealmHover, focusRealmZoomTrack, trackKeyZoom,
  waitCameraStable, restoreRealmToScene,
} from "../flows/realm-map.mjs";
import {
  sampleOverviewRegionHover, hoverOutlineAcrossSectors, sampleRealmHoverLeave,
} from "../flows/b01-dev-b01-14.mjs";

const CASE_ID = "ROW-180";
const WI = "DEV-B01-14";
const CASE_IDS = ["RN-1127-0392"];
const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: WI, rows: {}, observed: {}, mismatches: [],
  sourceNote: "按 2026-12-18 总控裁决以产品源码为准：ui/realmHover.ts:20-21（PC/Mobile）region/cell 均为 outline(4)（stroke-width=4）；:112 命中 cell 时 region opacity=\"0.55\" 否则 \"1\"；CSV 预期线宽 5 与源码 4 的差异记录 info/oracleSources，不按旧线宽判失败。",
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0392｜地块描边与湾区轮廓透明度变化",
      module: "载具与驾驶体验", wi: WI,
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
const markSkipped = (testInfo, caseRow, kind, reason, extra = {}) => {
  if (!summary.rows[caseRow]) summary.rows[caseRow] = { status: "skipped", kind, reason, ...extra };
  else Object.assign(summary.rows[caseRow], { status: "skipped", kind, reason, ...extra });
  if (!skippedRows.includes(caseRow)) skippedRows.push(caseRow);
  addStep(testInfo, `${caseRow} 行前置不足`, "skipped", `data-precondition(${kind}): ${reason}`);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-180｜州地图与全局地图（地块描边与湾区轮廓透明度）", () => {
  test("RN-1127-0392｜地块描边与湾区轮廓透明度变化", async ({ game }, testInfo) => {
    test.setTimeout(480_000);
    const { page } = game;
    saveResult(testInfo);
    let restoredDone = false;

    const shot = async (name, label) => {
      const file = testInfo.outputPath(name);
      let size = 0;
      for (let i = 0; i < 3; i += 1) {
        await page.screenshot({ path: file }).catch(() => undefined);
        try { size = fs.statSync(file).size; } catch { size = 0; }
        if (size > 1_000) break;
        await page.waitForTimeout(280);
      }
      shots.push({ name, label, path: file, size });
      if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
      saveResult(testInfo);
      log("shot", name, `${size}B`);
      if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
      return { file, size };
    };

    const recordMismatch = (tag, msg) => {
      const item = `${tag}: ${msg}`;
      summary.mismatches.push(item);
      log("mismatch", item);
    };

    try {
      await test.step("S0 场景与全局地图前提", async () => {
        const init = await initTestEnv(page, "motel", { force: false, ensureOnFoot: true, why: "ROW-180", testInfo });
        addStep(testInfo, "S0 场景就绪", init.ok ? "passed" : "failed", `scene=${init.scene?.how ?? "-"} loc=motel reason=${init.reason ?? "-"}`);
        if (!init.ok) {
          for (const id of CASE_IDS) markSkipped(testInfo, id, "scene", `initTestEnv(motel) 失败（${init.reason ?? "unknown"}）`);
          await attachSteps(testInfo);
          throw new Error(`data-precondition: 场景初始化失败（${init.reason ?? "unknown"}）`);
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        addStep(testInfo, "S0 输入可用", ub.ok ? "passed" : "failed", `input=${ub.ok ? "ok" : (ub.reason ?? ub.overlay?.state ?? "unknown")}`);
        if (!ub.ok) {
          for (const id of CASE_IDS) markSkipped(testInfo, id, "input", `ensureInput 失败（${ub.reason ?? "unknown"}）`);
          await attachSteps(testInfo);
          throw new Error(`data-precondition: 输入被阻塞（${ub.reason ?? "unknown"}）`);
        }
        for (const id of ["map", "settings", "tree", "confirmDialog"]) await closePanelSafe(page, id).catch(() => ({ ok: false }));
        const enter = await enterRealmMap(page, { testInfo });
        if (!enter.ok) {
          for (const id of CASE_IDS) markSkipped(testInfo, id, "scene", `进入全局地图失败（${enter.reason ?? "unknown"}）`);
          await attachSteps(testInfo);
          throw new Error(`data-precondition: 全局地图未就绪（${enter.reason ?? "unknown"}）`);
        }
        const st = enter.state ?? (await readRealmMapState(page));
        summary.observed["realm_enter"] = {
          url: enter.enter?.url ?? null,
          readyMs: enter.enter?.ready?.ms ?? null,
          zoomValue: st?.zoom?.value ?? null,
          zoomLabel: st?.zoom?.label ?? "",
          counts: st?.counts ?? null,
          layers: st?.layers ?? null,
        };
        addStep(testInfo, "S0 进入全局地图", st?.rootVis && st?.zoom?.present ? "passed" : "failed",
          `URL=${enter.enter?.url ?? "-"} 面板=${st?.panelMap ? "map" : "无"} 州根=${st?.rootVis ? "可见" : "不可见"} 缩放条=${st?.zoom?.present ? `${st.zoom.label || "缩放"} 当前${st.zoom.value ?? "?"}` : "不可见"} 分区=${st?.counts?.visibleSectors ?? 0}/${st?.counts?.sectors ?? 0} 据点格=${st?.counts?.cells ?? 0}`);
        await shot("00-realm-map.png", "全局地图就绪");
      });

      // ══ S1 缩放到底并等待镜头稳定 ══
      await test.step("S1 缩放到底并等待镜头稳定", async () => {
        const st = await readRealmMapState(page);
        if (!st?.rootVis || !st?.zoom?.present) {
          markSkipped(testInfo, "RN-1127-0392", "scene", `全局地图或缩放条不可见（root=${st?.rootVis}, zoom=${st?.zoom?.present}）`);
          return;
        }
        const focus = await focusRealmZoomTrack(page);
        if (!focus.ok) {
          markSkipped(testInfo, "RN-1127-0392", "input", `缩放条聚焦失败（${focus.reason ?? focus.activeTag ?? "unknown"}）`);
          return;
        }
        const zMin = await trackKeyZoom(page, "Home", 0, { timeoutMs: 6_000 });
        const stableMin = await waitCameraStable(page, { stableSamples: 2, intervalMs: 250, timeoutMs: 9_000, minMarkers: 1 });
        const zoomMinInfo = {
          ok: zMin.ok, before: zMin.before ?? null, after: zMin.after ?? null,
          focused: focus.ok, stableOk: stableMin.ok, stableSamples: stableMin.samples,
          stableCount: stableMin.stableCount, markerCount: stableMin.markerCount,
        };
        summary.observed["0392_zoomMin"] = zoomMinInfo;
        addStep(testInfo, "0392 缩放到最小级别并等待镜头稳定", zMin.ok && stableMin.ok ? "passed" : "failed",
          `缩放值前=${zMin.before ?? "未知"} 后=${zMin.after ?? "未知"} 镜头稳定=${stableMin.ok ? "是" : "否"} 采样=${stableMin.samples} 连续稳定次数=${stableMin.stableCount} 可见标记=${stableMin.markerCount}`);
        await shot("0392-zoom-min.png", "0392 缩放到底（总览）");
        if (zMin.after !== 0) recordMismatch("RN-1127-0392", `Home 未把缩放设为 0（after=${zMin.after}）`);
        if (!stableMin.ok) recordMismatch("RN-1127-0392", "缩放到底后镜头未稳定（transform 采样未连续一致）");
        // 总览态悬停分区中心作为「未命中 cell 时 region opacity=1」对照（info）
        const overviewHover = await sampleOverviewRegionHover(page);
        summary.observed["0392_overviewHover"] = overviewHover;
        addStep(testInfo, "0392 总览态悬停湾区轮廓对照", overviewHover.ok ? "passed" : "info",
          `分区=${overviewHover.sector ?? "无"} 湾区轮廓长度=${overviewHover.hover?.region?.dLen ?? 0} 地块描边长度=${overviewHover.hover?.cell?.dLen ?? 0} 透明度=${overviewHover.hover?.region?.opacity ?? "无"} 线宽=${overviewHover.hover?.region?.strokeWidth ?? "无"}`);
        summary.rows["RN-1127-0392"] = { status: "executed", zoomMin: zoomMinInfo, overviewHover };
        saveResult(testInfo);
      });

      // ══ S2 悬停湾区内地块 ══
      await test.step("S2 悬停湾区内地块", async () => {
        const CASE_ROW = "RN-1127-0392";
        const res = await hoverOutlineAcrossSectors(page, { maxSectors: 6, testInfo });
        if (!res.ok) {
          const triedText = (res.tried ?? []).map((t) => `${t.sector}:${t.result ?? "-"}`).join("、") || "无";
          markSkipped(testInfo, CASE_ROW, "state", `所有分区未观察到地块描边悬停（${res.reason ?? "unknown"}；尝试=${triedText.slice(0, 320)}）`);
          return;
        }
        const hover = res.hover ?? {};
        const region = hover.region ?? {};
        const cellH = hover.cell ?? {};
        const selB = res.selectionBefore ?? {};
        const selA = res.selectionAfter ?? {};
        const hoverInfo = {
          sector: res.sector,
          point: res.point,
          cellAriaLabel: res.cell?.ariaLabel ?? "",
          regionLen: region.dLen ?? 0,
          cellLen: cellH.dLen ?? 0,
          regionOpacity: region.opacity ?? null,
          cellOpacity: cellH.opacity ?? null,
          regionStrokeWidth: region.strokeWidth ?? null,
          cellStrokeWidth: cellH.strokeWidth ?? null,
          hoverZoomValue: res.zoom?.value ?? null,
          zoomRes: res.zoomRes ?? null,
          stableSamples: res.stable?.samples ?? 0,
          stableCount: res.stable?.stableCount ?? 0,
          detailStableSamples: res.stableDetail?.samples ?? 0,
          selectionBefore: selB,
          selectionAfter: selA,
          pressedSectorBefore: (selB.pressedSectorNames ?? []).join("|"),
          pressedSectorAfter: (selA.pressedSectorNames ?? []).join("|"),
          pressedCellBefore: (selB.pressedCellLabels ?? []).join("|"),
          pressedCellAfter: (selA.pressedCellLabels ?? []).join("|"),
          infoVisibleBefore: Boolean(selB.infoVisible),
          infoVisibleAfter: Boolean(selA.infoVisible),
          titleBefore: selB.infoTitle ?? "",
          titleAfter: selA.infoTitle ?? "",
          triedSectors: (res.tried ?? []).map((t) => ({ sector: t.sector, result: t.result ?? "ok" })),
          overviewHover: summary.observed["0392_overviewHover"] ?? null,
        };
        summary.observed["0392_hover"] = hoverInfo;
        const okOutline = hoverInfo.cellLen > 0 && hoverInfo.regionLen > 0
          && hoverInfo.regionOpacity === "0.55" && hoverInfo.cellStrokeWidth === "4";
        addStep(testInfo, "0392 悬停湾区内地块并读取描边/轮廓属性", okOutline ? "passed" : "failed",
          `分区=${hoverInfo.sector} 点位=${hoverInfo.point?.x},${hoverInfo.point?.y} 地块=${hoverInfo.cellAriaLabel || "无"} 缩放=${hoverInfo.hoverZoomValue ?? "未知"} 湾区轮廓长度=${hoverInfo.regionLen} 地块描边长度=${hoverInfo.cellLen} 湾区透明度=${hoverInfo.regionOpacity ?? "无"} 湾区线宽=${hoverInfo.regionStrokeWidth ?? "无"} 地块线宽=${hoverInfo.cellStrokeWidth ?? "无"} 选中分区前=${hoverInfo.pressedSectorBefore || "无"} 后=${hoverInfo.pressedSectorAfter || "无"} 卡片前=${hoverInfo.titleBefore || "无"} 后=${hoverInfo.titleAfter || "无"}`);
        await shot("0392-hover-cell.png", "0392 悬停湾区内地块（描边与轮廓）");
        if (!(hoverInfo.cellLen > 0)) recordMismatch(CASE_ROW, `未出现地块描边（cell path d 长度=${hoverInfo.cellLen}）`);
        if (!(hoverInfo.regionLen > 0)) recordMismatch(CASE_ROW, `未出现湾区轮廓（region path d 长度=${hoverInfo.regionLen}）`);
        if (hoverInfo.regionOpacity !== "0.55") recordMismatch(CASE_ROW, `悬停地块时湾区轮廓 opacity=${hoverInfo.regionOpacity}（期望 0.55）`);
        if (String(hoverInfo.regionStrokeWidth) !== "4") recordMismatch(CASE_ROW, `湾区轮廓 stroke-width=${hoverInfo.regionStrokeWidth}（源码期望 4；CSV 旧口径 5 记 info）`);
        if (String(hoverInfo.cellStrokeWidth) !== "4") recordMismatch(CASE_ROW, `地块描边 stroke-width=${hoverInfo.cellStrokeWidth}（源码期望 4；CSV 旧口径 5 记 info）`);
        if (hoverInfo.pressedSectorBefore !== hoverInfo.pressedSectorAfter || hoverInfo.pressedCellBefore !== hoverInfo.pressedCellAfter
          || hoverInfo.infoVisibleBefore !== hoverInfo.infoVisibleAfter || hoverInfo.titleBefore !== hoverInfo.titleAfter) {
          recordMismatch(CASE_ROW, "悬停改变了选中状态或卡片状态（悬停应只改显示）");
        }
        summary.rows[CASE_ROW] = { status: "executed", zoomMin: summary.observed["0392_zoomMin"], overviewHover: summary.observed["0392_overviewHover"], hover: hoverInfo };
        saveResult(testInfo);
      });

      // ══ S3 移出悬停（记录） ══
      await test.step("S3 移出悬停（记录）", async () => {
        const leave = await sampleRealmHoverLeave(page);
        const leaveInfo = {
          ok: leave.ok, point: leave.point ?? null,
          regionLen: leave.regionLen ?? 0, cellLen: leave.cellLen ?? 0,
          regionOpacity: leave.regionOpacity ?? null,
          cleared: leave.ok && (leave.regionLen ?? 0) === 0 && (leave.cellLen ?? 0) === 0,
        };
        summary.observed["0392_leaveHover"] = leaveInfo;
        addStep(testInfo, "0392 移出悬停记录轮廓状态", leave.ok ? "passed" : "info",
          `移出点位=${leaveInfo.point?.x ?? "无"},${leaveInfo.point?.y ?? "无"} 湾区轮廓长度=${leaveInfo.regionLen} 地块描边长度=${leaveInfo.cellLen} 透明度=${leaveInfo.regionOpacity ?? "无"} 已清空=${leaveInfo.cleared ? "是" : "否"}`);
        await shot("0392-leave-hover.png", "0392 移出地块悬停后");
      });

      // ══ 统一硬断言（只读产品状态/快照；文案与旧口径只 info） ══
      const zoomMin0392 = summary.observed["0392_zoomMin"] ?? {};
      const hover0392 = summary.observed["0392_hover"] ?? {};
      const leave0392 = summary.observed["0392_leaveHover"] ?? {};

      addStep(testInfo, "Z 汇总核对", "passed",
        `缩放最小=${zoomMin0392.after ?? "未知"} 稳定采样=${zoomMin0392.stableSamples ?? 0} 悬停缩放=${hover0392.hoverZoomValue ?? "未知"} cellLen=${hover0392.cellLen ?? 0} regionLen=${hover0392.regionLen ?? 0} opacity=${hover0392.regionOpacity ?? "无"} 线宽=${hover0392.cellStrokeWidth ?? "无"}/${hover0392.regionStrokeWidth ?? "无"} 移出清空=${leave0392.cleared ? "是" : "否"} mismatches=${summary.mismatches.length}`);

      expect(zoomMin0392.after, "0392 缩放应到最小级别 aria=0").toBe(0); // A1 map.realm.zoomMin eq 0
      expect(zoomMin0392.stableSamples ?? 0, "0392 缩放到底后镜头稳定采样应 ≥2").toBeGreaterThanOrEqual(2); // A2 steps gte 2
      expect(hover0392.cellLen ?? 0, "0392 悬停地块应出现描边（cell path d 非空）").toBeGreaterThan(0); // A3 map.realm.hover.cellPathLen gt 0
      expect(hover0392.regionLen ?? 0, "0392 悬停湾区应出现轮廓（region path d 非空）").toBeGreaterThan(0); // A4 map.realm.hover.regionPathLen gt 0
      expect(String(hover0392.cellStrokeWidth ?? ""), "0392 地块描边 stroke-width 应为 4（源码口径）").toBe("4"); // A5 map.realm.hover.cellStrokeWidth eq 4
      expect(String(hover0392.regionStrokeWidth ?? ""), "0392 湾区轮廓 stroke-width 应为 4（源码口径）").toBe("4"); // A6 map.realm.hover.regionStrokeWidth eq 4
      expect(hover0392.regionOpacity, "0392 悬停地块时湾区轮廓 opacity 应为 0.55").toBe("0.55"); // A7 map.realm.hover.regionOpacity eq 0.55
      expect(hover0392.pressedSectorAfter, "0392 悬停不应改变选中分区").toBe(hover0392.pressedSectorBefore); // A8 map.realm.selection unchanged
      expect(hover0392.titleAfter, "0392 悬停不应改变信息卡标题").toBe(hover0392.titleBefore); // A9 map.realm.cardTitle unchanged
      expect(summary.mismatches, "逐项核对差异应为空").toEqual([]); // A10 steps eq []
      expect(skippedRows, "行应实际执行，不得以 skip 充数").toEqual([]);
    } finally {
      try {
        if (!restoredDone) {
          restoredDone = true;
          const restored = await restoreRealmToScene(page, { destId: "motel", testInfo }).catch((err) => ({ ok: false, reason: String(err?.message ?? err) }));
          await testInfo.annotations?.push?.({ type: "state-normalize", description: `全局地图收尾：travel.go 回 motel=${restored?.ok ? "ok" : `failed(${restored?.reason ?? "unknown"})`}；未改身份/背包/HP` });
          summary.observed["restore"] = { ok: Boolean(restored?.ok), locId: restored?.locId ?? null, reason: restored?.reason ?? null };
        }
        await shot("99-restored.png", "收尾：退出全局地图并回场景").catch((error) => log("restore shot failed", String(error?.message ?? error)));
      } catch (error) {
        log("cleanup error", String(error?.message ?? error).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }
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
