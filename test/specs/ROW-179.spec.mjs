/**
 * ROW-179 RN-1127-0388/0390/0391｜单机无主据点提示、极端缩放快速悬停 → 目的地卡片入口及设施收益说明 → slider 方向键/Home/End 及滚轮缩放
 * 一句话目的：在全局地图（州地图）上定位并打开无主据点信息卡（源码口径：ownerTags 显示「无主」+「购买据点」按钮；旧文案按源码记录 info），验证极端缩放与快速鼠标移动悬停只改显示不改选中/卡片；核对底部快捷卡入口/不可用原因与设施卡片收益说明（命中源码 FACILITY_BENEFITS）；验证缩放 slider 方向键/Home/End 与滚轮缩放生效且镜头稳定。
 *
 * 设计原则：
 *   - 一次前置 / 单 test 串行三行：只读 UI，无 GM/TP/身份/背包改动；`initTestEnv(motel)` 建会话 → `leaveScene` → `mapUrlOf` 直达全局地图 → `waitForReady(realm)`（复用 flow 11 `leaveToRealmMap`）；finally 关闭面板并 `travel.go` 回 motel；
 *   - 产品状态驱动等待：`pollUntil` 等面板/信息卡/设施卡/缩放 aria/镜头 transform 稳定（4~9s 超时）；固定等待仅用于点击/按键后 120~350ms 防抖；
 *   - 定位走产品语义锚点：`[data-rn-component="realm-map-view"]`、`.rn-pc-rm-sector/.rn-pc-rm-cell/.rn-pc-rm-facility/.rn-pc-rm-card`、`.rn-pc-rm-info`、`.rn-pc-rm-site-card`、`.rn-pc-rm-zoom-track[role="slider"]`、`.rn-pc-rm-hover-svg`（集中在 `test/flows/realm-map.mjs`）；
 *   - 输入绕过 guard.act：`flows/input.mjs:105-110,150-152` 把 loc=null 的州地图判为 stateMap blocked；被测对象即全局地图 UI，确认 `waitForReady(realm)` + root 可见后直接发真实 page.mouse/keyboard 输入；
 *   - 2026-12-18 总控裁决（源码为准）：旧文案「无主据点，需凭据点契前往办公室认领」「前往认领」当前 PC 源码无 TS 渲染（仅 i18n 历史词条）；实际为 `ui/panels/map.ts:1510-1532` ownerTags「无主」+「购买据点」按钮，底部快捷卡 settlement=「家」/district=「销售中心」无数据时 disabled+reason（`map.ts:1558-1566`、`cards.ts:56-67`：「请先在定居点租用地块」「请先在一个扇区定居」）。硬断言按源码实际值，旧文案差异写 info/summary/notes；
 *   - 「单机」前置：在线 lane 单账号联机州服（g.remote），无独立离线世界/切单机接口；按当前在线全局地图（单账号）执行并写 summary.environmentNote；不点击「购买据点」/进入按钮等写档操作；
 *   - 硬断言只读产品 DOM/状态（ownerTags 含「无主」、悬停前后选中不变、快捷卡含「销售中心」、设施收益匹配源码、缩放 aria 0/10/0/100 + 滚轮 >0 + 镜头稳定采样 ≥2、mismatches=[]）；文案只 info；
 *   - 每步前后成对截图（>1KB），`result.json` 增量写中文 steps/shots，日志 `[chain]` ISO 行首。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(motel,force:false,ensureOnFoot:true) 成功；closeIntro；ensureInput ok；关闭残留面板
 *      动作：leaveScene(scene.quit) → mapUrlOf goto → waitForReady(realm) → 等 map 面板 + realm-map-view + 缩放条就绪
 *      断言：realm 根可见、panel=map、zoom track present；失败 → data-precondition(scene/input) 整链 skip
 *      证据：00-realm-map.png
 *      结果：全局地图就绪（单账号在线环境）；记录初始缩放/分区/格/快捷卡/设施数量
 *   ── A1 RN-1127-0388 单机无主据点提示、极端缩放快速悬停 ──
 *      前置：全局地图打开；存在可见可点无主据点格（`.rn-pc-rm-cell.is-unowned`）；不满足 → data-precondition(state) 行 skip
 *      动作：Home 总览（aria 0 + 镜头稳定）→ 真实点击可见分区按钮进入 detail → 等可见据点格 + 镜头稳定 → 选 topmost `is-unowned` cell 点击 → pollUntil `.rn-pc-rm-info` 可见（6s）→ 截 0388-unowned-card.png → 记录卡片 title/ownerTags/购买据点入口/desc 与旧文案差异
 *            → 极端缩放（Home 0 → End 1）并快速移动鼠标多点悬停（flow sweepRealmHover，记录 hover svg 长度/opacity/stroke-width）→ 回到所选 cell 悬停 → 截 0388-after-hover.png
 *      断言：① 无主信息卡可见且 ownerTags 含「无主」② 悬停/极端缩放后选中与卡片标题不变（infoTitle after === before；卡片仍可见）③ 记录购买据点入口与 hover 采样（旧文案差异 info）
 *      证据：0388-unowned-card.png、0388-after-hover.png
 *      结果：summary.rows[RN-1127-0388] 记录 cell/卡片/悬停采样/选中不变
 *   ── A2 RN-1127-0390 目的地卡片入口及设施收益说明 ──
 *      前置：全局地图打开；底部快捷卡与可见设施按钮存在
 *      动作：读取快捷卡列表（label/reason/unavailable/active）→ 截 0390-cards.png → 点击「家」快捷卡（不可用仅 toast 不写档）记录 toast 与实际原因；查看「销售中心」快捷卡（不可用记 disabled+reason，可用才点击读卡）；再次记录无主据点卡片 ownerTags/购买据点入口
 *            → 真实点击 topmost 设施按钮（被遮挡时 dispatch 兜底并记录 via）→ pollUntil `.rn-pc-rm-site-card` 可见（5s）→ 读 siteTitle/siteDesc/siteBenefit → 截 0390-facility.png
 *      断言：① 快捷卡非空且 label 含「销售中心」② 设施卡可见且收益文本匹配源码 FACILITY_BENEFITS 集合 ③ 无主据点卡片入口信息记录完整；不推定未标明收益
 *      证据：0390-cards.png、0390-facility.png
 *      结果：summary.rows[RN-1127-0390] 记录快捷卡/设施卡/无主卡入口
 *   ── A3 RN-1127-0391 slider 方向键/Home/End 及滚轮缩放 ──
 *      前置：全局地图打开且缩放条 `.rn-pc-rm-zoom-track[role="slider"]` 可见
 *      动作：DOM 聚焦缩放条 → 按 Home（等 aria=0）→ 按 ArrowRight（等 aria=10）→ 按 ArrowLeft（等 aria=0）→ 按 End（等 aria=100）→ 截 0391-end.png → 按 Home 回 0 → 鼠标移到缩放条滚轮向上 → 等 aria>0 → 采样 marker transform 连续稳定（≥2 次间隔 250ms 相同）→ 截 0391-wheel.png
 *      断言：① Home/End 与方向键生效（aria 0/10/0/100）② 滚轮改变缩放值（>0）③ 镜头稳定采样 ≥2；记录实际数值变化
 *      证据：0391-end.png、0391-wheel.png
 *      结果：summary.rows[RN-1127-0391] 记录按键/滚轮/镜头稳定采样
 *   Z 收尾（finally 必跑）
 *      清理：关闭 map 面板；若在州地图则 travel.go 回 motel（best-effort，记录结果）；annotation state-normalize；截 99-restored.png
 *      证据：截图完整性断言各 shot 存在且 >1KB；attach(steps) + result.json（中文 steps/shots + summary）
 *      硬断言：见上；末尾 `expect(skippedRows).toEqual([])` 与 `expect(summary.mismatches).toEqual([])`
 *
 * 前置 / skip 条件（全部 data-precondition；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：initTestEnv(motel)/leaveScene/goto 全局地图/waitForReady(realm) 失败；map 面板 / realm-map-view 不可见
 *   - state：无可见可点无主据点格（扫描分区后仍无）；设施按钮不可点/设施卡不出现；缩放条不可用
 *   - input：ensureInput !ok；真实点击/按键被遮挡失败
 *   - inventory：不适用（只读 UI，无 GM/背包变更）
 *
 * 资源预算：无一次性资源；不改存档（不点击购买据点/进入/认领等写操作）；快捷卡不可用点击仅 toast；无 markConsumed。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-realm-map.png、0388-unowned-card.png、0388-after-hover.png、0390-cards.png、0390-facility.png、0391-end.png、0391-wheel.png、99-restored.png
 *
 * 断言顺序：每步动作前后先截图/增量写盘，最后统一硬断言（硬断言只读产品状态；文案/旧口径只 info）。
 * 预期耗时：约 2–4 分钟（leave→州地图 5–20s；分区扫描/悬停/设施/滑条交互 ~40s；回 motel 10–60s；test.setTimeout 600s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { readToasts } from "../flows/ready.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { closePanelSafe } from "../flows/b01-dev-b01-11.mjs";
import {
  enterRealmMap, readRealmMapState, readRealmHover, readRealmZoom, focusRealmZoomTrack,
  waitRealmZoom, wheelRealmZoom, waitCameraStable, restoreRealmToScene, clickRealmPoint,
  pickCleanMarker, FACILITY_BENEFITS_SOURCE,
} from "../flows/realm-map.mjs";
import {
  dismissRealmCards, findUnownedCellBySectors, gotoRealmOverview, sweepRealmHover,
  summarizeShortcuts, clickRealmShortcutByLabel, clickCleanFacility,
} from "../flows/b01-dev-b01-13.mjs";

const CASE_ID = "ROW-179";
const WI = "DEV-B01-13";
const CASE_IDS = ["RN-1127-0388", "RN-1127-0390", "RN-1127-0391"];
const BENEFIT_RE = /额外收成概率 \+50%|芯片车间生产速度 \+20%|武器购买折扣 15%|装备购买折扣 10%|基地建筑防御 \+3|提高珠宝箱贴标换封条收益|据点外围设有检查站/;
const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: WI, rows: {}, observed: {}, mismatches: [],
  environmentNote: "「单机」口径：在线 lane 为单账号联机州服（g.remote），无独立离线世界或切单机接口；按当前在线全局地图（单账号）执行。",
  legacyWordingNote: "旧文案「无主据点，需凭据点契前往办公室认领」「前往认领」当前 PC 源码无 TS 渲染（仅 i18n 历史词条）；源码实际为 ownerTags「无主」+「购买据点」按钮，底部快捷卡无数据时 disabled+reason。按 2026-12-18 总控裁决以源码为准，旧文案差异记 info。",
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0388/0390/0391｜单机无主据点提示、极端缩放快速悬停 / 目的地卡片入口及设施收益说明 / slider方向键/Home/End及滚轮缩放",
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

test.describe("ROW-179｜州地图与全局地图（无主据点/目的地卡片与设施/缩放滑条）", () => {
  test("RN-1127-0388/0390/0391｜单机无主据点提示、极端缩放快速悬停 / 目的地卡片入口及设施收益说明 / slider方向键/Home/End及滚轮缩放", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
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

    /** 打开/确保无主据点信息卡：找不到可选择无主格时返回 {ok:false}。 */
    const openUnownedCard = async () => {
      const find = await findUnownedCellBySectors(page, { maxSectors: 10 });
      if (!find.ok) return { ok: false, reason: find.reason, find };
      await clickRealmPoint(page, find.cell.rect.cx, find.cell.rect.cy);
      const hit = await pollUntil(() => readRealmMapState(page), (s) => Boolean(s?.infoCard?.visible && s?.infoCard?.title), {
        timeoutMs: 6_000, pollMs: 180, label: "realm-unowned-card", log: false,
      });
      const state = hit.value ?? (await readRealmMapState(page));
      return { ok: Boolean(hit.ok), find, state, reason: hit.ok ? null : "unowned-card-not-visible" };
    };

    try {
      await test.step("S0 场景与全局地图前提", async () => {
        const init = await initTestEnv(page, "motel", { force: false, ensureOnFoot: true, why: "ROW-179", testInfo });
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
          counts: st?.counts ?? null,
          layers: st?.layers ?? null,
          environment: summary.environmentNote,
        };
        addStep(testInfo, "S0 进入全局地图", st?.rootVis && st?.zoom?.present ? "passed" : "failed",
          `URL=${enter.enter?.url ?? "-"} 面板=${st?.panelMap ? "map" : "无"} 州根=${st?.rootVis ? "可见" : "不可见"} 缩放条=${st?.zoom?.present ? `${st.zoom.label || "缩放"} 当前${st.zoom.value ?? "?"}` : "不可见"} 分区=${st?.counts?.visibleSectors ?? 0}/${st?.counts?.sectors ?? 0} 据点格=${st?.counts?.cells ?? 0} 快捷卡=${st?.shortcuts?.length ?? 0} 设施=${st?.counts?.visibleFacilities ?? 0}/${st?.counts?.facilities ?? 0}`);
        await shot("00-realm-map.png", "全局地图就绪");
      });

      // ══ A1 RN-1127-0388 单机无主据点提示、极端缩放快速悬停 ══
      await test.step("A1 RN-1127-0388 单机无主据点提示、极端缩放快速悬停", async () => {
        const CASE_ROW = "RN-1127-0388";
        await dismissRealmCards(page).catch(() => undefined);
        const opened = await openUnownedCard();
        if (!opened.ok) {
          const triedText = (opened.find?.tried ?? []).map((t) => `${t.name}:${t.result ?? "-"}`).join("、") || "无";
          markSkipped(testInfo, CASE_ROW, "state", `未找到可选无主据点（${opened.reason ?? "unknown"}；尝试=${triedText.slice(0, 300)}）`);
          return;
        }
        const c0 = opened.state?.infoCard ?? {};
        const ownerTexts = (c0.ownerTags ?? []).map((t) => t.text).filter(Boolean);
        const cardInfo = {
          cellAriaLabel: opened.find.cell.ariaLabel,
          title: c0.title || "",
          ownerTagTexts: ownerTexts,
          buyVisible: Boolean(c0.buyVisible),
          buyLabel: c0.buyLabel || "",
          enterVisible: Boolean(c0.enterVisible),
          enterLabel: c0.enterLabel || "",
          enterDisabled: Boolean(c0.enterDisabled),
          enterReason: c0.enterReason || "",
          desc: c0.desc || "",
          level: c0.level || "",
          capacity: c0.capacity || "",
          zoomValue: opened.state?.zoom?.value ?? null,
          legacyDiff: "旧文案「无主据点，需凭据点契前往办公室认领」「前往认领」源码无 TS 渲染；实际以 ownerTags/购买据点/快捷卡 reason 为准",
        };
        summary.observed["0388_card"] = cardInfo;
        addStep(testInfo, "0388 打开无主据点信息卡（源码口径）", ownerTexts.includes("无主") ? "passed" : "failed",
          `据点格=${cardInfo.cellAriaLabel || "无"} 标题=${cardInfo.title || "无"} 标签=${ownerTexts.join("|") || "无"} 购买入口=${cardInfo.buyVisible ? cardInfo.buyLabel || "有" : "无"} 进入按钮=${cardInfo.enterVisible ? `${cardInfo.enterLabel}${cardInfo.enterDisabled ? "(禁用)" : ""}` : "无"} 描述长度=${cardInfo.desc.length}`);
        if (!ownerTexts.includes("无主")) recordMismatch(CASE_ROW, `无主据点信息卡 ownerTags 未包含「无主」（实际=${ownerTexts.join("|") || "空"}）`);
        if (!cardInfo.buyVisible || !cardInfo.buyLabel.includes("购买据点")) recordMismatch(CASE_ROW, `无主据点缺少购买据点入口（buyVisible=${cardInfo.buyVisible}, buyLabel=${cardInfo.buyLabel}）`);
        await shot("0388-unowned-card.png", "0388 无主据点信息卡");

        // 选中快照（悬停前）→ 极端缩放 + 快速移动悬停 → 回到所选 cell
        const selBefore = opened.state?.selection ?? null;
        const sweep = await sweepRealmHover(page, { maxPoints: 8, dwellMs: 70, zoomMode: "both" });
        const stAfterSweep = await readRealmMapState(page);
        const pressed = (stAfterSweep?.cells ?? []).find((c) => c.pressed && !c.hidden && c.topmost && c.rect)
          ?? pickCleanMarker(stAfterSweep, "cells", { requireTopmost: true });
        let finalHover = null;
        let finalHoverPoint = null;
        if (pressed?.rect) {
          finalHoverPoint = { x: Math.round(pressed.rect.cx), y: Math.round(pressed.rect.cy) };
          await page.mouse.move(finalHoverPoint.x - 2, finalHoverPoint.y - 2);
          await page.mouse.move(finalHoverPoint.x, finalHoverPoint.y);
          await page.waitForTimeout(160);
          finalHover = await readRealmHover(page);
        }
        const stAfter = await readRealmMapState(page);
        const selAfter = stAfter?.selection ?? null;
        const hoverSummary = {
          sweep: {
            moved: sweep.moved,
            maxRegionLen: sweep.maxRegionLen,
            maxCellLen: sweep.maxCellLen,
            opacities: sweep.opacities,
            strokeWidths: sweep.strokeWidths,
            rounds: sweep.rounds.map((r) => ({ zoomMode: r.zoomMode, points: r.points ?? 0, zoomValue: r.zoomValue ?? null })),
          },
          finalHoverPoint,
          finalHover: finalHover ? {
            regionLen: finalHover.region?.dLen ?? 0, cellLen: finalHover.cell?.dLen ?? 0,
            regionOpacity: finalHover.region?.opacity ?? null, regionStrokeWidth: finalHover.region?.strokeWidth ?? null,
            cellStrokeWidth: finalHover.cell?.strokeWidth ?? null,
          } : null,
          selectionBefore: selBefore,
          selectionAfter: selAfter,
          infoVisibleAfter: Boolean(selAfter?.infoVisible),
          titleBefore: selBefore?.infoTitle ?? "",
          titleAfter: selAfter?.infoTitle ?? "",
        };
        summary.observed["0388_hover"] = hoverSummary;
        addStep(testInfo, "0388 极端缩放与快速悬停（选中不变）", hoverSummary.titleAfter === hoverSummary.titleBefore && hoverSummary.infoVisibleAfter && JSON.stringify(selAfter?.pressedCellLabels ?? []) === JSON.stringify(selBefore?.pressedCellLabels ?? []) ? "passed" : "failed",
          `悬停采样=${sweep.moved} 最大湾区轮廓长度=${sweep.maxRegionLen} 最大地块描边长度=${sweep.maxCellLen} 透明度=${sweep.opacities.join("/") || "无"} 线宽=${sweep.strokeWidths.join("/") || "无"} 卡片标题前=${hoverSummary.titleBefore || "无"} 后=${hoverSummary.titleAfter || "无"} 卡片仍可见=${hoverSummary.infoVisibleAfter ? "是" : "否"} 选中格前=${(selBefore?.pressedCellLabels ?? []).join("|") || "无"} 后=${(selAfter?.pressedCellLabels ?? []).join("|") || "无"}`);
        await shot("0388-after-hover.png", "0388 极端缩放快速悬停后");
        if (!hoverSummary.infoVisibleAfter) recordMismatch(CASE_ROW, "极端缩放/快速悬停后无主据点信息卡不再可见（悬停应只改显示）");
        if (hoverSummary.titleAfter !== hoverSummary.titleBefore) recordMismatch(CASE_ROW, `悬停后信息卡标题改变（${hoverSummary.titleBefore} → ${hoverSummary.titleAfter}）`);
        if (JSON.stringify(selAfter?.pressedCellLabels ?? []) !== JSON.stringify(selBefore?.pressedCellLabels ?? [])) recordMismatch(CASE_ROW, "悬停/极端缩放后选中据点格发生变化");
        summary.rows[CASE_ROW] = { status: "executed", card: cardInfo, hover: hoverSummary };
        saveResult(testInfo);
      });

      // ══ A2 RN-1127-0390 目的地卡片入口及设施收益说明 ══
      await test.step("A2 RN-1127-0390 目的地卡片入口及设施收益说明", async () => {
        const CASE_ROW = "RN-1127-0390";
        let st = await readRealmMapState(page);
        if (!st?.rootVis) {
          markSkipped(testInfo, CASE_ROW, "scene", "全局地图根不可见（无法读取快捷卡/设施）");
          return;
        }
        const shortcuts = summarizeShortcuts(st);
        summary.observed["0390_shortcuts"] = shortcuts;
        const settlementSc = shortcuts.list.find((s) => s.label === "家") ?? null;
        const salesSc = shortcuts.list.find((s) => s.label === "销售中心") ?? null;

        // 1) 点击「家」（settlement 快捷卡）：不可用项仅 toast，不写档
        const toastsBefore = await readToasts(page);
        const homeClick = await clickRealmShortcutByLabel(page, "家");
        const toastsAfter = await readToasts(page);
        const newToasts = toastsAfter.filter((t) => !toastsBefore.some((b) => b.text === t.text && b.cls === t.cls));
        // 2) 查看「销售中心」：不可用记录 disabled+reason；可用才点击并读卡（点击仅选择不写档）
        let salesClick = { ok: false, reason: "not-attempted" };
        if (salesSc && !salesSc.unavailable) salesClick = await clickRealmShortcutByLabel(page, "销售中心");
        const stAfterShortcuts = await readRealmMapState(page);
        const shortcutSummary = {
          labels: shortcuts.labels,
          count: shortcuts.count,
          list: shortcuts.list,
          home: settlementSc ? {
            label: settlementSc.label, unavailable: settlementSc.unavailable, reason: settlementSc.reason,
            clicked: Boolean(homeClick.ok), clickReason: homeClick.reason ?? null,
            newToasts: newToasts.map((t) => t.text),
          } : null,
          sales: salesSc ? {
            label: salesSc.label, unavailable: salesSc.unavailable, disabled: salesSc.disabled,
            reason: salesSc.reason, titleAttr: salesSc.titleAttr,
            clicked: Boolean(salesClick.ok), clickReason: salesClick.reason ?? null,
            reachable: !salesSc.unavailable && Boolean(salesClick.ok),
          } : null,
          selectionAfterShortcuts: stAfterShortcuts?.selection ?? null,
        };
        summary.observed["0390_shortcutClicks"] = shortcutSummary;
        addStep(testInfo, "0390 读取并查看快捷卡入口", shortcuts.labels.includes("销售中心") ? "passed" : "failed",
          `快捷卡=${shortcuts.count} 个 标签=${shortcuts.labels.join("|") || "无"} 家=${settlementSc ? `${settlementSc.unavailable ? "不可用" : "可用"}${settlementSc.reason ? `(${settlementSc.reason})` : ""}` : "无"} 点击家=${homeClick.ok ? `成功 toast=${newToasts.map((t) => t.text).join("/") || "无"}` : `失败(${homeClick.reason})`} 销售中心=${salesSc ? `${salesSc.unavailable ? "不可用" : "可用"}${salesSc.reason ? `(${salesSc.reason})` : ""}` : "无"}`);
        await shot("0390-cards.png", "0390 底部快捷卡与目的地入口");

        // 3) 再次确认无主据点卡片（快捷卡点击若改变选中则重新打开）
        let stCard = await readRealmMapState(page);
        let unownedCard = {
          title: stCard?.infoCard?.title ?? "",
          ownerTagTexts: (stCard?.infoCard?.ownerTags ?? []).map((t) => t.text).filter(Boolean),
          buyVisible: Boolean(stCard?.infoCard?.buyVisible),
          buyLabel: stCard?.infoCard?.buyLabel ?? "",
          enterVisible: Boolean(stCard?.infoCard?.enterVisible),
          enterLabel: stCard?.infoCard?.enterLabel ?? "",
          enterDisabled: Boolean(stCard?.infoCard?.enterDisabled),
          enterReason: stCard?.infoCard?.enterReason ?? "",
        };
        if (!unownedCard.ownerTagTexts.includes("无主")) {
          const reopened = await openUnownedCard();
          if (reopened.ok) {
            const ic = reopened.state?.infoCard ?? {};
            unownedCard = {
              title: ic.title ?? "",
              ownerTagTexts: (ic.ownerTags ?? []).map((t) => t.text).filter(Boolean),
              buyVisible: Boolean(ic.buyVisible),
              buyLabel: ic.buyLabel ?? "",
              enterVisible: Boolean(ic.enterVisible),
              enterLabel: ic.enterLabel ?? "",
              enterDisabled: Boolean(ic.enterDisabled),
              enterReason: ic.enterReason ?? "",
            };
          }
        }
        summary.observed["0390_unownedCard"] = unownedCard;
        addStep(testInfo, "0390 核对无主据点卡片入口", unownedCard.ownerTagTexts.includes("无主") ? "passed" : "failed",
          `标题=${unownedCard.title || "无"} 标签=${unownedCard.ownerTagTexts.join("|") || "无"} 购买入口=${unownedCard.buyVisible ? unownedCard.buyLabel : "无"} 进入入口=${unownedCard.enterVisible ? `${unownedCard.enterLabel}${unownedCard.enterDisabled ? "(禁用)" : ""}` : "无"}`);
        if (!unownedCard.ownerTagTexts.includes("无主")) recordMismatch(CASE_ROW, `无主据点卡片 ownerTags 未含「无主」（实际=${unownedCard.ownerTagTexts.join("|") || "空"}）`);

        // 4) 点击设施按钮 → 设施卡片收益说明
        const fac = await clickCleanFacility(page);
        if (!fac.ok) {
          markSkipped(testInfo, CASE_ROW, "state", `设施按钮/设施卡不可用（${fac.reason ?? "unknown"}）`);
          return;
        }
        const site = fac.state?.siteCard ?? {};
        const benefitMatch = BENEFIT_RE.test(String(site.benefit || ""));
        const facilityInfo = {
          facilityId: fac.facility?.id ?? "",
          ariaLabel: fac.facility?.ariaLabel ?? "",
          via: fac.via,
          title: site.title || "",
          desc: site.desc || "",
          benefit: site.benefit || "",
          benefitMatch,
          sourceBenefits: Object.values(FACILITY_BENEFITS_SOURCE),
        };
        summary.observed["0390_facility"] = facilityInfo;
        addStep(testInfo, "0390 查看设施卡片收益说明", benefitMatch ? "passed" : "failed",
          `设施=${facilityInfo.facilityId || "无"}/${facilityInfo.ariaLabel || "无"} 方式=${fac.via === "mouse" ? "真实点击" : "dispatch 兜底"} 标题=${facilityInfo.title || "无"} 收益=${facilityInfo.benefit || "无"} 匹配源码=${benefitMatch ? "是" : "否"}`);
        await shot("0390-facility.png", "0390 设施卡片与收益说明");
        if (!benefitMatch) recordMismatch(CASE_ROW, `设施收益未匹配源码 FACILITY_BENEFITS（实际=${facilityInfo.benefit || "空"}）`);

        summary.rows[CASE_ROW] = { status: "executed", shortcuts: shortcutSummary, unownedCard, facility: facilityInfo };
        saveResult(testInfo);
      });

      // ══ A3 RN-1127-0391 slider 方向键/Home/End 及滚轮缩放 ══
      await test.step("A3 RN-1127-0391 slider 方向键/Home/End 及滚轮缩放", async () => {
        const CASE_ROW = "RN-1127-0391";
        const st = await readRealmMapState(page);
        if (!st?.rootVis || !st?.zoom?.present || !st?.zoom?.trackRect) {
          markSkipped(testInfo, CASE_ROW, "state", `缩放条不可见（present=${st?.zoom?.present}, root=${st?.rootVis}）`);
          return;
        }
        const focus = await focusRealmZoomTrack(page);
        const seq = [];
        const pressKeyWait = async (key, expected) => {
          if (seq.length) {
            const f = await focusRealmZoomTrack(page);
            if (!f.ok) return { ok: false, reason: `focus-lost:${f.reason ?? f.activeTag ?? "unknown"}`, value: null };
          }
          const before = await readRealmZoom(page);
          await page.keyboard.press(key);
          const hit = await waitRealmZoom(page, (v) => v === expected, { timeoutMs: 6_000, label: `realm-slider-${key}` });
          const item = { key, expected, before: before?.value ?? null, after: hit.value, ok: hit.ok };
          seq.push(item);
          return item;
        };
        if (!focus.ok) {
          markSkipped(testInfo, CASE_ROW, "input", `缩放条聚焦失败（${focus.reason ?? focus.activeTag ?? "unknown"}）`);
          return;
        }
        const kHome0 = await pressKeyWait("Home", 0);
        const kRight = await pressKeyWait("ArrowRight", 10);
        const kLeft = await pressKeyWait("ArrowLeft", 0);
        const kEnd = await pressKeyWait("End", 100);
        await shot("0391-end.png", "0391 缩放条 End 到最大（aria=100）");
        const kHomeBack = await pressKeyWait("Home", 0);
        addStep(testInfo, "0391 方向键/Home/End 调整缩放滑条",
          kHome0.ok && kRight.ok && kLeft.ok && kEnd.ok && kHomeBack.ok ? "passed" : "failed",
          `Home=${kHome0.after ?? "?"} ArrowRight=${kRight.after ?? "?"} ArrowLeft=${kLeft.after ?? "?"} End=${kEnd.after ?? "?"} Home回=${kHomeBack.after ?? "?"}（期望 0/10/0/100/0）`);

        // 滚轮缩放：鼠标移到缩放条，wheel 向上 → aria > 0；再等镜头 transform 稳定
        const wheel = await wheelRealmZoom(page, { direction: "in", wheels: 1, target: "zoom" });
        const wheelHit = await waitRealmZoom(page, (v) => Number.isFinite(v) && v > 0, { timeoutMs: 4_000, label: "realm-slider-wheel" });
        const stable = await waitCameraStable(page, { stableSamples: 2, intervalMs: 250, timeoutMs: 9_000, minMarkers: 1 });
        const stAfterWheel = await readRealmMapState(page);
        await shot("0391-wheel.png", "0391 滚轮缩放后");
        const scrollInfo = {
          wheelMove: wheel.ok ? wheel.point : null,
          wheels: wheel.ok ? wheel.wheels : 0,
          before: 0,
          after: wheelHit.value,
          afterOk: wheelHit.ok,
          cameraStableOk: stable.ok,
          cameraStableSamples: stable.samples,
          cameraStableCount: stable.stableCount,
          cameraMarkerCount: stable.markerCount,
          zoomValueFinal: stAfterWheel?.zoom?.value ?? null,
          zoomInDisabled: Boolean(stAfterWheel?.zoom?.inDisabled),
          zoomOutDisabled: Boolean(stAfterWheel?.zoom?.outDisabled),
          keySequence: seq,
        };
        summary.observed["0391_scroll"] = scrollInfo;
        addStep(testInfo, "0391 滚轮缩放并观察镜头稳定", wheelHit.ok && stable.ok ? "passed" : "failed",
          `滚轮次数=${scrollInfo.wheels} 缩放值前=${scrollInfo.before} 后=${scrollInfo.after ?? "未知"} 镜头稳定=${stable.ok ? "是" : "否"} 采样=${stable.samples} 连续稳定次数=${stable.stableCount} 可见标记=${stable.markerCount}`);
        if (!wheelHit.ok || !(Number(wheelHit.value) > 0)) recordMismatch(CASE_ROW, `滚轮未改变缩放值（after=${wheelHit.value}）`);
        if (!stable.ok) recordMismatch(CASE_ROW, "滚轮缩放后镜头未稳定（transform 采样未连续一致）");
        summary.rows[CASE_ROW] = { status: "executed", keys: seq, scroll: scrollInfo };
        saveResult(testInfo);
      });

      // ══ 统一硬断言（只读产品状态/快照；文案与旧口径只 info） ══
      const card0388 = summary.observed["0388_card"] ?? {};
      const hover0388 = summary.observed["0388_hover"] ?? {};
      const shortcuts0390 = summary.observed["0390_shortcuts"] ?? {};
      const facility0390 = summary.observed["0390_facility"] ?? {};
      const scroll0391 = summary.observed["0391_scroll"] ?? {};
      const keys0391 = summary.rows["RN-1127-0391"]?.keys ?? [];
      const keyOf = (k) => keys0391.find((x) => x.key === k)?.after ?? null;

      addStep(testInfo, "Z 汇总核对", "passed",
        `0388标签=${(card0388.ownerTagTexts ?? []).join("|") || "无"} 悬停后选中不变=${hover0388.titleAfter === hover0388.titleBefore && hover0388.infoVisibleAfter ? "是" : "否"} 0390快捷卡=${(shortcuts0390.labels ?? []).length} 设施收益匹配=${facility0390.benefitMatch ? "是" : "否"} 0391Home=${keyOf("Home") ?? "?"} 右=${keyOf("ArrowRight") ?? "?"} End=${keyOf("End") ?? "?"} 滚轮=${scroll0391.after ?? "?"} 稳定采样=${scroll0391.cameraStableSamples ?? 0} mismatches=${summary.mismatches.length}`);

      expect(card0388.ownerTagTexts ?? [], "0388 无主据点信息卡 ownerTags 应含「无主」").toContain("无主"); // A1 map.realm.cardOwnerTags includes 无主
      expect(hover0388.infoVisibleAfter, "0388 极端缩放/快速悬停后信息卡应保持可见").toBe(true); // A2 map.realm.cardVisible eq true
      expect(hover0388.titleAfter, "0388 极端缩放/快速悬停不应改变选中卡片标题").toBe(hover0388.titleBefore); // A3 map.realm.cardTitle unchanged
      expect(shortcuts0390.labels ?? [], "0390 快捷卡应含「销售中心」入口").toContain("销售中心"); // A4 map.realm.shortcutLabels includes 销售中心
      expect(facility0390.benefit ?? "", "0390 设施收益说明应匹配源码 FACILITY_BENEFITS").toMatch(BENEFIT_RE); // A5 map.realm.facilityBenefit match
      expect(keyOf("Home"), "0391 Home 应把缩放设为 0").toBe(0); // A6 map.realm.zoomHome eq 0
      expect(keyOf("ArrowRight"), "0391 方向键右应把缩放加 10").toBe(10); // A7 map.realm.zoomRight eq 10
      expect(keyOf("ArrowLeft"), "0391 方向键左应把缩放减回 0").toBe(0); // A8 map.realm.zoomLeft eq 0
      expect(keyOf("End"), "0391 End 应把缩放设为 100").toBe(100); // A9 map.realm.zoomEnd eq 100
      expect(Number(scroll0391.after ?? 0), "0391 滚轮应使缩放值大于 0").toBeGreaterThan(0); // A10 map.realm.zoomWheel gt 0
      expect(scroll0391.cameraStableSamples ?? 0, "0391 滚轮后镜头稳定采样应 ≥2").toBeGreaterThanOrEqual(2); // A11 steps gte 2
      expect(summary.mismatches, "逐项核对差异应为空").toEqual([]); // A12 steps eq []
      expect(skippedRows, "三行均应执行，不得以 skip 充数").toEqual([]);
    } finally {
      try {
        if (!restoredDone) {
          restoredDone = true;
          const restored = await restoreRealmToScene(page, { destId: "motel", testInfo }).catch((err) => ({ ok: false, reason: String(err?.message ?? err) }));
          await testInfo.annotations?.push?.({ type: "state-normalize", description: `全局地图收尾：travel.go 回 motel=${restored?.ok ? "ok" : `failed(${restored?.reason ?? "unknown"})`}；未点击购买据点/进入按钮，未改身份/背包/HP` });
          summary.observed["restore"] = { ok: Boolean(restored?.ok), locId: restored?.locId ?? null, reason: restored?.reason ?? null, via: restored?.via ?? null };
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
