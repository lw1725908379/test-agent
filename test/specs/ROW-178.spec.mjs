/**
 * ROW-178 RN-1127-0375~0377｜地图缩放到最大级别点击建筑 → 缩放极端值与建筑重叠处点击 → 建筑信息卡完整核对
 * 一句话目的：在 Miami（roam，在线唯一可达场景图）局部地图上，验证最大缩放点击建筑可打开信息卡；验证最小/最大极端缩放（含建筑重叠处）点击记录实际卡片且「RedName 临时投放」不混入原版资料；按 mapBuildings.ts 逐项核对若干建筑信息卡（名称/规模/「可以找到：」奖励数），并验证 Esc 关闭信息卡不穿透到角色操作。
 *
 * 设计原则：
 *   - 一次前置 / 单 test 串行三行：只读 UI，无 GM/TP/身份/背包改动；`initTestEnv(roam)` 归一场景，三行共享同一场景与地图面板；每行保留独立前置检查与结果（status=executed|skipped），不把 skip 记 passed；
 *   - 产品状态驱动等待：`pollUntil` 等信息卡/选中态/缩放值（4~6s 超时）；固定等待仅用于按键/点击后 350ms 防抖，不当就绪判据；
 *   - 定位走产品语义锚点：`#ui .panel[data-panel="map"]`、`[data-rn-component="city-map-view"]`、`.rn-pc-cm-marker[data-marker-id="zone:<id>"][data-bldg="1"]`、`.rn-pc-cm-info-card`、`input.rn-pc-cm-pubgm-zoom-range`（选择器集中在独占 flow `b01-dev-b01-12.mjs`）；运行时读 `menu.map` 键，不写死 M；
 *   - 极端缩放不作为准确性门槛：最大/最小缩放命中重叠建筑时记录实际选中与卡片，accuracyNote 只写 info；硬断言只读产品状态/DOM 契约（卡片 open、缩放 norm、资料对照 mismatches=[]、关闭后位移/开火快照）；
 *   - 资料对照口径：源码 `core/data/mapBuildings.ts` + `ui-shared/mapInfoData.ts` + `shared/dictionaries/items-weapons.json` 过滤后的预期表（flow `MAP_BUILDINGS_EXPECTED`）；police 身份按源码清空奖励另记；「RedName 临时投放」trial 文本只记录不当原版资料；文案只 info；
 *   - 每步前后成对截图（>1KB，固定槽位名 `0377-check-1..4.png`），`result.json` 增量写中文 steps/shots，日志 `[chain]` ISO 行首；
 *   - Looty Bay（`locId=city`）在线不可达（scenePools.ts:5 / travel.ts:180-182 / realmClient.ts:315-318 / lootybay.ts:992 仅离线），按 2026-12-18 总控裁决在线只核对 Miami（roam）场景图并在 summary/notes 记录该事实，不伪称覆盖、不用 GM 强切离线。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(roam,force:false,ensureOnFoot:true) 成功；closeIntro；ensureInput ok；关闭残留面板；记录 mapPrefs localStorage 原值
 *      动作：无产品写操作
 *      断言：scene locId=roam；失败 → data-precondition(scene/input) 整链 skip
 *      证据：00-env.png
 *      结果：环境归一，只读基线就绪；无 GM/TP
 *   ── A1 RN-1127-0375 地图缩放到最大级别点击建筑 ──
 *      前置：menu.map 键（运行时 keymap）打开局部地图，面板 data-panel=map 与 city-map-view 可见；存在 frame 内 topmost 建筑标记作缩放锚点
 *      动作：以建筑标记中心为锚点滚轮放大到最大（norm=1/range=1000，poll 6s）→ 截 0375-zoom-max.png → 重新扫描干净可见建筑标记（优先原锚点）真实点击 → pollUntil 信息卡 open → 截 0375-info-card.png
 *      断言：① 缩放最大（map.zoom eq 1）② 点击后信息卡打开（map.infoCard.open=true）且标题非空；极端缩放命中偏差只记 accuracyNote info，不作准确性门槛
 *      证据：0375-zoom-max.png、0375-info-card.png
 *      结果：summary.rows[RN-1127-0375] 记录缩放值、点击位置/标记、选中/标题/规模/奖励/trial
 *   ── A2 RN-1127-0376 缩放极端值与建筑重叠处点击 ──
 *      前置：局部地图打开；可滚轮缩放到最小
 *      动作：缩放到最小（norm=0，poll 6s）→ 扫描可见建筑标记两两 rect 交集并用 elementFromPoint 探测命中 marker，点击重叠点（无重叠则退化为点击干净可见建筑标记并记录原因）→ pollUntil 信息卡 open → 截 0376-min-click.png → 以当前标记为锚点放大到最大（norm=1）→ 截 0376-zoom-max.png → 再次点击可见建筑 → pollUntil 信息卡 open → 截 0376-max-click.png
 *      断言：① 最小缩放 norm=0 且点击后信息卡打开 ② 最大缩放 norm=1 且点击后信息卡打开 ③ 记录缩放级别/点击位置/实际卡片内容；「RedName 临时投放」trial 只独立记录，不参与原版资料核对
 *      证据：0376-min-click.png、0376-zoom-max.png、0376-max-click.png
 *      结果：summary.rows[RN-1127-0376] 记录最小/最大缩放、重叠命中信息、两次卡片与 trial 文本
 *   ── A3 RN-1127-0377 建筑信息卡完整核对（Miami 场景图） ──
 *      前置：局部地图打开；运行时 building zones 与 mapBuildings 预期表可读；存在可见可点建筑标记
 *      动作：滚轮调到约 norm=0.42（实际落在 0.4 档，覆盖各等级建筑；无候选时回退 0.1 档）→ 按「未覆盖规模优先 + 高优 root」逐个点击建筑（最多 4 栋，失败重试其它候选并记录 tried）→ pollUntil 卡片 open → 读取 title/size/desc/stats/notice/acts/rewards/trial 并对照 MAP_BUILDINGS_EXPECTED（奖励数、标题、规模）→ 每栋截固定槽位 0377-check-1..4.png → 最后按 Esc 关闭信息卡（poll 5s）→ 防抖 350ms → 读关闭前后角色位置/lastShotT → 截 0377-after-close.png
 *      断言：① 核对建筑数 ≥2 且逐项资料差异为空（map.mismatches=[]）② 关闭后信息卡关闭（map.infoCard.open=false）且角色未移动（≤0.3 米）/未开火（lastShotT 差分=0）③ Looty Bay 离线不可达写 summary.lootyUnavailable（info，不伪称覆盖）
 *      证据：0377-check-1.png、0377-check-2.png、0377-check-3.png、0377-check-4.png（实际按已核对槽位生成）、0377-after-close.png
 *      结果：summary.rows[RN-1127-0377] 记录 checked/sizes/tried/close；地图保持只读
 *   Z 收尾（finally 必跑）
 *      清理：closePanelSafe("map")；restoreMapPrefsRaw（恢复 robrun.mapObjectives.v1）；annotation state-normalize；截 99-restored.png（失败不掩盖主断言）
 *      证据：截图完整性断言各 shot 存在且 >1KB；attach(steps) + result.json（中文 steps/shots + summary）
 *      硬断言：见上；末尾 `expect(skippedRows).toEqual([])` 与 `expect(summary.mismatches).toEqual([])`
 *
 * 前置 / skip 条件（全部 data-precondition；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：initTestEnv(roam) 失败；局部地图面板/city-map-view 打不开
 *   - state：找不到 frame 内 topmost 干净建筑标记；极端缩放无法到 0/1；最小/最大缩放下无可见可点建筑；核对建筑不足 2 栋（记 mismatch）
 *   - input：ensureInput !ok；真实点击/滚轮/Esc 被遮挡失败
 *   - inventory：不适用（只读 UI，无 GM/背包变更）
 *
 * 资源预算：无一次性容器/门/掉落资源；仅读取并恢复 localStorage `robrun.mapObjectives.v1`（mapPrefs: halfScreen/zoomNorm/objectivesOpen），不登记 markConsumed。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、0375-zoom-max.png、0375-info-card.png、0376-min-click.png、0376-zoom-max.png、0376-max-click.png、
 *   0377-check-1.png、0377-check-2.png、0377-check-3.png、0377-check-4.png、0377-after-close.png、99-restored.png
 *
 * 断言顺序：每步动作前后先截图/增量写盘，最后统一硬断言（硬断言只读产品状态；文案/旧口径只 info）。
 * 预期耗时：约 2–4 分钟（三行一次前置；多建筑核对 + 极端缩放轮询；test.setTimeout 600s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  readCityMapState, pickCleanBuildingCandidate, openLocalMap, closePanelSafe, clickMarkerById,
  zoomLocalByWheel, zoomLocalToTargetNorm, readPlayerSnapshot, playerMoveDistance,
  readMapPrefsRaw, restoreMapPrefsRaw, readBuildingZones, pickBuildingCandidates,
  diffCardAgainstExpected, probeMapPoint, clickMapPoint, closeInfoCardByEsc, closeInfoCardIfOpen,
  findOverlapPoints, readPlayerIdentity, MAP_BUILDINGS_EXPECTED,
} from "../flows/b01-dev-b01-12.mjs";

const CASE_ID = "ROW-178";
const WI = "DEV-B01-12";
const CASE_IDS = ["RN-1127-0375", "RN-1127-0376", "RN-1127-0377"];
const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: WI, rows: {}, observed: {}, mismatches: [], buildings: { checked: 0, list: [], sizes: [], tried: [] },
  lootyUnavailable: "Looty Bay(locId=city) 在线不可达：scenePools.ts:5 主城统一路由 miami，lootybay 已下线；travel.ts:180-182/realmClient.ts:315-318 city→roam；lootybay.ts:992 仅离线注册；在线仅核对 Miami(roam) 场景图建筑信息卡",
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS, name: "RN-1127-0375~0377｜地图缩放到最大级别点击建筑 / 缩放极端值与建筑重叠处点击 / 卢蒂湾/迈阿密海滨特区建筑信息卡完整核对",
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

/** 信息卡字段摘要（DOM 语义值；trial 独立字段不混入原版 rewards）。 */
const cardSummary = (state) => {
  const c = state?.card ?? null;
  return {
    cardOpen: Boolean(state?.cardOpen),
    title: c?.title ?? "",
    size: c?.size ?? "",
    desc: c?.desc ?? "",
    descLen: String(c?.desc ?? "").length,
    stats: c?.stats ?? "",
    notice: c?.notice ?? "",
    acts: Array.isArray(c?.acts) ? c.acts : [],
    rewardsHeader: c?.rewardsHeader ?? "",
    rewards: Array.isArray(c?.rewards) ? c.rewards : [],
    trialHeader: c?.trialHeader ?? "",
    trialText: c?.trialText ?? "",
    closeLabel: c?.closeLabel ?? "",
  };
};

/** 当前状态里 frame 内 topmost 的干净建筑标记列表（按距中心排序；极端缩放不要求 marker 与点击一一对应）。 */
const listCleanBuildings = (state, { excludeIds = [] } = {}) => {
  const fr = state?.frameRect;
  if (!fr) return [];
  const margin = 6;
  const list = (state.markers || []).filter((m) => m.building && !excludeIds.includes(m.id)
    && !m.hidden && !m.lvHidden && !m.decluttered && m.topmost && m.rect
    && m.rect.cx >= fr.x + margin && m.rect.cx <= fr.right - margin
    && m.rect.cy >= fr.y + margin && m.rect.cy <= fr.bottom - margin);
  list.sort((a, b) => Math.hypot(a.rect.cx - (fr.x + fr.w / 2), a.rect.cy - (fr.y + fr.h / 2))
    - Math.hypot(b.rect.cx - (fr.x + fr.w / 2), b.rect.cy - (fr.y + fr.h / 2)));
  return list;
};

/** 当前帧中心作为缩放锚点（不依赖具体建筑，用于 0377 调缩放）。 */
const passAnchor = (state) => {
  const fr = state?.frameRect;
  if (!fr) return null;
  return { cx: fr.x + fr.w / 2, cy: fr.y + fr.h / 2 };
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-178｜地图建筑信息卡（最大缩放/重叠极端缩放/资料完整核对）", () => {
  test("RN-1127-0375~0377｜地图缩放到最大级别点击建筑 / 缩放极端值与建筑重叠处点击 / 卢蒂湾/迈阿密海滨特区建筑信息卡完整核对", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    let prefsRaw = null;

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

    const ensureLocalMap = async () => {
      const opened = await openLocalMap(page, { testInfo });
      if (!opened.ok) return { ok: false, reason: `open:${opened.reason ?? "failed"}`, opened };
      return opened;
    };

    const recordMismatch = (tag, msg) => {
      const item = `${tag}: ${msg}`;
      summary.mismatches.push(item);
      log("mismatch", item);
    };

    /** 在给定状态里从干净可见建筑中点击一栋直到信息卡打开（最多 maxTry 个候选）。 */
    const clickBuildingWithRetry = async (state, { preferId = null, excludeIds = [], maxTry = 4 } = {}) => {
      let list = listCleanBuildings(state, { excludeIds });
      if (preferId) {
        const pref = list.find((m) => m.id === preferId);
        if (pref) list = [pref, ...list.filter((m) => m.id !== preferId)];
      }
      const tried = [];
      for (const cand of list.slice(0, maxTry)) {
        const click = await clickMarkerById(page, cand.id, { testInfo });
        tried.push({ id: cand.id, clicked: click.clicked, ok: click.ok, reason: click.reason ?? null });
        if (click.clicked && click.ok && click.state?.cardOpen) {
          return { ok: true, cand, click, state: click.state, tried };
        }
      }
      return { ok: false, tried, state };
    };

    try {
      await test.step("S0 场景与输入前提", async () => {
        const init = await initTestEnv(page, "roam", { force: false, ensureOnFoot: true, why: "ROW-178", testInfo });
        addStep(testInfo, "S0 场景就绪", init.ok ? "passed" : "failed", `scene=${init.scene?.how ?? "-"} loc=roam reason=${init.reason ?? "-"}`);
        if (!init.ok) {
          for (const id of CASE_IDS) markSkipped(testInfo, id, "scene", `initTestEnv(roam) 失败（${init.reason ?? "unknown"}）`);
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
        prefsRaw = await readMapPrefsRaw(page);
        summary.observed.prefsBefore = prefsRaw;
        await shot("00-env.png", "环境就绪（Miami 场景）");
      });

      // ══ A1 RN-1127-0375 地图缩放到最大级别点击建筑 ══
      await test.step("A1 RN-1127-0375 地图缩放到最大级别点击建筑", async () => {
        const CASE_ROW = "RN-1127-0375";
        const opened = await ensureLocalMap();
        if (!opened.ok) {
          markSkipped(testInfo, CASE_ROW, "scene", `局部地图无法打开（${opened.reason}）`);
          return;
        }
        addStep(testInfo, "0375 打开局部地图", "passed", `via=${opened.via ?? "-"} loc=${opened.state?.locId ?? "-"} markers=${opened.state?.markersVisible ?? 0} form=${opened.state?.panelForm ?? "-"}`);
        const st0 = opened.state;
        const anchorCand = pickCleanBuildingCandidate(st0);
        if (!anchorCand) {
          markSkipped(testInfo, CASE_ROW, "state", `地图上找不到 frame 内 topmost 的建筑标记（markersVisible=${st0?.markersVisible ?? 0}）`);
          return;
        }
        const zmax = await zoomLocalByWheel(page, { direction: "max", anchor: anchorCand.rect, testInfo });
        if (!zmax.ok) {
          markSkipped(testInfo, CASE_ROW, "state", `缩放到最大级别失败（${zmax.reason ?? "timeout"}）`);
          return;
        }
        const stMax = zmax.state;
        const zoomInfo = {
          norm: stMax?.zoom?.norm ?? null,
          pct: stMax?.zoom?.pct ?? null,
          rangeVal: stMax?.zoom?.rangeVal ?? null,
          zoomInDisabled: Boolean(stMax?.zoomInDisabled),
          markersVisible: stMax?.markersVisible ?? 0,
          buildingsVisible: (stMax?.markers ?? []).filter((m) => m.building && !m.hidden && !m.lvHidden && !m.decluttered).length,
        };
        summary.observed["0375_zoomMax"] = zoomInfo;
        addStep(testInfo, "0375 缩放到最大级别", zoomInfo.norm === 1 ? "passed" : "failed",
          `缩放值=${zoomInfo.norm ?? "未知"} 倍数=${zoomInfo.pct ?? "未知"} 滑杆=${zoomInfo.rangeVal ?? "未知"} 放大按钮禁用=${zoomInfo.zoomInDisabled ? "是" : "否"} 可见建筑=${zoomInfo.buildingsVisible}`);
        await shot("0375-zoom-max.png", "0375 最大缩放级别");
        if (zoomInfo.norm !== 1) recordMismatch(CASE_ROW, `最大缩放未到 1（norm=${zoomInfo.norm}）`);

        const clicked = await clickBuildingWithRetry(stMax, { preferId: anchorCand.id });
        if (!clicked.ok) {
          const triedText = clicked.tried.map((t) => `${t.id}:${t.reason ?? "-"}`).join("、") || "无干净候选";
          markSkipped(testInfo, CASE_ROW, "input", `最大缩放点击建筑后信息卡未打开（${triedText}）`);
          return;
        }
        const card = cardSummary(clicked.state);
        const clickInfo = {
          markerId: clicked.cand.id,
          ariaLabel: clicked.cand.ariaLabel,
          rect: clicked.cand.rect,
          clickAt: { x: Math.round(clicked.cand.rect?.cx ?? 0), y: Math.round(clicked.cand.rect?.cy ?? 0) },
          selectedId: clicked.state?.selectedMarkerId ?? null,
          selectedMatches: clicked.state?.selectedMarkerId === clicked.cand.id,
          accuracyNote: clicked.state?.selectedMarkerId === clicked.cand.id ? null : "极端缩放点击命中区域与点击标记不一致（按实际选中记录，不作准确性门槛）",
          card,
          tried: clicked.tried,
        };
        summary.observed["0375_click"] = clickInfo;
        addStep(testInfo, "0375 最大缩放点击建筑并核对信息卡", card.cardOpen ? "passed" : "failed",
          `点击=${clicked.cand.id} 位置=${clickInfo.clickAt.x},${clickInfo.clickAt.y} 选中=${clickInfo.selectedId ?? "无"} 命中一致=${clickInfo.selectedMatches ? "是" : "否"} 标题=${card.title || "无"} 规模=${card.size || "无"} 奖励=${(card.rewards || []).join("/") || "无"}`);
        await shot("0375-info-card.png", "0375 最大缩放点击建筑后的信息卡");
        if (!card.cardOpen) recordMismatch(CASE_ROW, "最大缩放点击建筑后信息卡未打开");
        if (card.cardOpen && !card.title) recordMismatch(CASE_ROW, "最大缩放信息卡标题为空");
        if (clickInfo.accuracyNote) log("info", "0375 accuracy", clickInfo.accuracyNote);
        summary.rows[CASE_ROW] = { status: "executed", zoom: zoomInfo, click: clickInfo };
        saveResult(testInfo);
      });

      // ══ A2 RN-1127-0376 缩放极端值与建筑重叠处点击 ══
      await test.step("A2 RN-1127-0376 缩放极端值与建筑重叠处点击", async () => {
        const CASE_ROW = "RN-1127-0376";
        let st = await readCityMapState(page);
        if (!st?.panelMap || !st?.rootVis) {
          const re = await ensureLocalMap();
          if (!re.ok) {
            markSkipped(testInfo, CASE_ROW, "scene", `局部地图无法打开（${re.reason}）`);
            return;
          }
          st = re.state;
        }
        const anchor = pickCleanBuildingCandidate(st);
        const zmin = await zoomLocalByWheel(page, { direction: "min", anchor: anchor?.rect ?? null, testInfo });
        if (!zmin.ok) {
          markSkipped(testInfo, CASE_ROW, "state", `缩放到最小失败（${zmin.reason ?? "timeout"}）`);
          return;
        }
        const stMin = zmin.state;
        const zoomMinInfo = {
          norm: stMin?.zoom?.norm ?? null,
          pct: stMin?.zoom?.pct ?? null,
          rangeVal: stMin?.zoom?.rangeVal ?? null,
          zoomOutDisabled: Boolean(stMin?.zoomOutDisabled),
          markersVisible: stMin?.markersVisible ?? 0,
          buildingsVisible: (stMin?.markers ?? []).filter((m) => m.building && !m.hidden && !m.lvHidden && !m.decluttered).length,
        };
        summary.observed["0376_zoomMin"] = zoomMinInfo;
        addStep(testInfo, "0376 缩放到最小级别", zoomMinInfo.norm === 0 ? "passed" : "failed",
          `缩放值=${zoomMinInfo.norm ?? "未知"} 滑杆=${zoomMinInfo.rangeVal ?? "未知"} 缩小按钮禁用=${zoomMinInfo.zoomOutDisabled ? "是" : "否"} 可见建筑=${zoomMinInfo.buildingsVisible}`);
        if (zoomMinInfo.norm !== 0) recordMismatch(CASE_ROW, `最小缩放未到 0（norm=${zoomMinInfo.norm}）`);

        // 1) 扫描可见建筑重叠处并探测命中 marker
        const overlaps = findOverlapPoints(stMin);
        let overlapChosen = null;
        const overlapProbes = [];
        for (const pt of overlaps.slice(0, 10)) {
          const probe = await probeMapPoint(page, pt.x, pt.y);
          overlapProbes.push({ ...pt, probe });
          if (!overlapChosen && probe?.ok && probe.markerId) overlapChosen = { ...pt, probe };
        }
        const overlapInfo = {
          pairCount: overlaps.length,
          probes: overlapProbes.slice(0, 6),
          chosen: overlapChosen ? { x: overlapChosen.x, y: overlapChosen.y, ids: overlapChosen.ids, hitId: overlapChosen.probe.markerId, inCard: Boolean(overlapChosen.probe.inCard) } : null,
          fallbackReason: overlapChosen ? null : (overlaps.length ? "重叠点 elementFromPoint 未命中 marker" : "可见建筑标记无 rect 交集"),
        };

        // 2) 点击重叠点（无重叠/未命中则退化为点击干净可见建筑）
        let clickState = null;
        let via = null;
        let clickedId = null;
        if (overlapChosen) {
          const c = await clickMapPoint(page, overlapChosen.x, overlapChosen.y, { testInfo });
          if (c.ok) {
            const hit = await pollUntil(() => readCityMapState(page), (s) => Boolean(s?.cardOpen && s?.selectedMarkerId), {
              timeoutMs: 4_000, pollMs: 180, label: "ROW-178-0376-min-card", log: false,
            });
            if (hit.ok) {
              clickState = hit.value ?? (await readCityMapState(page));
              via = "overlap-click";
              clickedId = overlapChosen.probe.markerId;
            }
          }
        }
        if (!clickState) {
          const fresh = await readCityMapState(page);
          const fb = await clickBuildingWithRetry(fresh, { maxTry: 4 });
          if (!fb.ok) {
            const triedText = fb.tried.map((t) => `${t.id}:${t.reason ?? "-"}`).join("、") || "无干净候选";
            markSkipped(testInfo, CASE_ROW, "input", `最小缩放点击建筑后信息卡未打开（${triedText}）`);
            return;
          }
          clickState = fb.state;
          via = "marker-fallback";
          clickedId = fb.cand.id;
          overlapInfo.fallbackCand = { id: fb.cand.id, ariaLabel: fb.cand.ariaLabel };
        }
        const minCard = cardSummary(clickState);
        const minClickInfo = {
          zoom: zoomMinInfo,
          overlap: overlapInfo,
          via,
          clickedId,
          selectedId: clickState?.selectedMarkerId ?? null,
          card: minCard,
          trial: { header: minCard.trialHeader || "", text: minCard.trialText || "", note: "「RedName 临时投放」仅记录内容，不作原版资料核对" },
        };
        summary.observed["0376_minClick"] = minClickInfo;
        addStep(testInfo, "0376 最小缩放在重叠处/建筑点击并记录信息卡", minCard.cardOpen ? "passed" : "failed",
          `缩放=0 方式=${via === "overlap-click" ? "重叠点点击" : "干净建筑退化点击"} 重叠对=${overlapInfo.pairCount} 命中=${clickedId ?? "无"} 选中=${minClickInfo.selectedId ?? "无"} 标题=${minCard.title || "无"} 规模=${minCard.size || "无"} trial=${minCard.trialText || "无"}`);
        await shot("0376-min-click.png", "0376 最小缩放点击建筑后的信息卡");
        if (!minCard.cardOpen) recordMismatch(CASE_ROW, "最小缩放点击后信息卡未打开");
        if (minCard.cardOpen && !minCard.title) recordMismatch(CASE_ROW, "最小缩放信息卡标题为空");
        if (minCard.trialText) log("info", "0376 trial", minCard.trialText);

        // 3) 缩放到最大再点击
        const stBeforeMax = await readCityMapState(page);
        const selMarker = (stBeforeMax?.markers ?? []).find((m) => m.id === stBeforeMax.selectedMarkerId)
          ?? (stBeforeMax?.markers ?? []).find((m) => m.building && !m.hidden && !m.lvHidden && !m.decluttered && m.rect);
        const zmax = await zoomLocalByWheel(page, { direction: "max", anchor: selMarker?.rect ?? null, testInfo });
        if (!zmax.ok) {
          markSkipped(testInfo, CASE_ROW, "state", `最大缩放失败（${zmax.reason ?? "timeout"}）`);
          return;
        }
        const stMax = zmax.state;
        const zoomMaxInfo = {
          norm: stMax?.zoom?.norm ?? null,
          pct: stMax?.zoom?.pct ?? null,
          rangeVal: stMax?.zoom?.rangeVal ?? null,
          zoomInDisabled: Boolean(stMax?.zoomInDisabled),
          markersVisible: stMax?.markersVisible ?? 0,
          buildingsVisible: (stMax?.markers ?? []).filter((m) => m.building && !m.hidden && !m.lvHidden && !m.decluttered).length,
        };
        summary.observed["0376_zoomMax"] = zoomMaxInfo;
        addStep(testInfo, "0376 极端缩放到最大级别", zoomMaxInfo.norm === 1 ? "passed" : "failed",
          `缩放值=${zoomMaxInfo.norm ?? "未知"} 滑杆=${zoomMaxInfo.rangeVal ?? "未知"} 放大按钮禁用=${zoomMaxInfo.zoomInDisabled ? "是" : "否"} 可见建筑=${zoomMaxInfo.buildingsVisible}`);
        await shot("0376-zoom-max.png", "0376 极端缩放（最大级别）");
        if (zoomMaxInfo.norm !== 1) recordMismatch(CASE_ROW, `最大缩放未到 1（norm=${zoomMaxInfo.norm}）`);

        const fbMax = await clickBuildingWithRetry(stMax, { preferId: selMarker?.id ?? null, excludeIds: [] });
        if (!fbMax.ok) {
          const triedText = fbMax.tried.map((t) => `${t.id}:${t.reason ?? "-"}`).join("、") || "无干净候选";
          markSkipped(testInfo, CASE_ROW, "input", `最大缩放点击建筑后信息卡未打开（${triedText}）`);
          return;
        }
        const maxCard = cardSummary(fbMax.state);
        const maxClickInfo = {
          zoom: zoomMaxInfo,
          markerId: fbMax.cand.id,
          ariaLabel: fbMax.cand.ariaLabel,
          clickAt: { x: Math.round(fbMax.cand.rect?.cx ?? 0), y: Math.round(fbMax.cand.rect?.cy ?? 0) },
          selectedId: fbMax.state?.selectedMarkerId ?? null,
          card: maxCard,
          trial: { header: maxCard.trialHeader || "", text: maxCard.trialText || "", note: "「RedName 临时投放」仅记录内容，不作原版资料核对" },
        };
        summary.observed["0376_maxClick"] = maxClickInfo;
        addStep(testInfo, "0376 最大缩放点击建筑并记录信息卡", maxCard.cardOpen ? "passed" : "failed",
          `缩放=1 点击=${fbMax.cand.id} 位置=${maxClickInfo.clickAt.x},${maxClickInfo.clickAt.y} 选中=${maxClickInfo.selectedId ?? "无"} 标题=${maxCard.title || "无"} 规模=${maxCard.size || "无"} trial=${maxCard.trialText || "无"}`);
        await shot("0376-max-click.png", "0376 最大缩放点击建筑后的信息卡");
        if (!maxCard.cardOpen) recordMismatch(CASE_ROW, "最大缩放点击后信息卡未打开");
        if (maxCard.cardOpen && !maxCard.title) recordMismatch(CASE_ROW, "最大缩放信息卡标题为空");
        if (maxCard.trialText) log("info", "0376 trial-max", maxCard.trialText);
        summary.rows[CASE_ROW] = { status: "executed", minClick: minClickInfo, maxClick: maxClickInfo };
        saveResult(testInfo);
      });

      // ══ A3 RN-1127-0377 建筑信息卡完整核对（Miami 场景图） ══
      await test.step("A3 RN-1127-0377 建筑信息卡完整核对（Miami 场景图）", async () => {
        const CASE_ROW = "RN-1127-0377";
        let st = await readCityMapState(page);
        if (!st?.panelMap || !st?.rootVis) {
          const re = await ensureLocalMap();
          if (!re.ok) {
            markSkipped(testInfo, CASE_ROW, "scene", `局部地图无法打开（${re.reason}）`);
            return;
          }
          st = re.state;
        }
        const anchor = passAnchor(st);
        const ztar = await zoomLocalToTargetNorm(page, { targetNorm: 0.42, anchor, testInfo });
        let stateNow = ztar.state ?? (await readCityMapState(page));
        addStep(testInfo, "0377 调整局部地图缩放以覆盖多栋建筑", ztar.ok ? "passed" : "failed",
          `目标缩放=0.42 实际=${stateNow?.zoom?.norm ?? "未知"} 轮次=${ztar.wheels ?? 0} 滑杆=${stateNow?.zoom?.rangeVal ?? "未知"}`);
        const zones = await readBuildingZones(page);
        const identity = await readPlayerIdentity(page);
        summary.observed["0377_env"] = { zones: zones.length, identity, zoomNorm: stateNow?.zoom?.norm ?? null };
        addStep(testInfo, "0377 读取建筑区与身份基线", zones.length > 0 ? "passed" : "failed",
          `运行时建筑区=${zones.length} 个 身份=${identity ?? "未知"} 入口索引=${Object.keys(MAP_BUILDINGS_EXPECTED).length} 条`);

        const checked = [];
        const tried = [];
        const checkedSizes = new Set();
        const checkedRoots = new Set();
        const attemptedIds = [];
        const MAX_CHECKS = 4;
        let attempts = 0;

        while (checked.length < MAX_CHECKS && attempts < 8) {
          attempts += 1;
          stateNow = await readCityMapState(page);
          let cands = pickBuildingCandidates(stateNow, zones, { excludeIds: attemptedIds });
          if (!cands.length && stateNow?.cardOpen) {
            await closeInfoCardIfOpen(page, { testInfo });
            await page.waitForTimeout(200);
            stateNow = await readCityMapState(page);
            cands = pickBuildingCandidates(stateNow, zones, { excludeIds: attemptedIds });
          }
          if (!cands.length) {
            const n = stateNow?.zoom?.norm ?? null;
            if (n !== null && n > 0.28) {
              const z2 = await zoomLocalToTargetNorm(page, { targetNorm: 0.1, testInfo });
              stateNow = z2.state ?? (await readCityMapState(page));
              cands = pickBuildingCandidates(stateNow, zones, { excludeIds: attemptedIds });
            }
          }
          if (!cands.length) {
            tried.push({ stage: "scan", reason: "no-clean-candidate", attemptedIds: [...attemptedIds] });
            break;
          }
          cands.sort((a, b) => {
            const am = checkedSizes.has(a.expected.size) ? 1 : 0;
            const bm = checkedSizes.has(b.expected.size) ? 1 : 0;
            if (am !== bm) return am - bm;
            return (a.pref - b.pref) || (a.onBorder === b.onBorder ? 0 : a.onBorder ? 1 : -1) || (a.dist - b.dist);
          });
          const cand = cands[0];
          attemptedIds.push(cand.markerId);
          const click = await clickMarkerById(page, cand.markerId, { testInfo });
          if (!click.clicked || !click.state?.cardOpen) {
            tried.push({ markerId: cand.markerId, root: cand.root, reason: click.reason ?? "card-not-open" });
            continue;
          }
          const card = cardSummary(click.state);
          const diffs = diffCardAgainstExpected(card, cand.expected, { zone: cand.zone, identity });
          const entry = {
            root: cand.root,
            markerId: cand.markerId,
            ariaLabel: cand.ariaLabel,
            zone: { id: cand.zone.id, name: cand.zone.name, infoRoot: cand.zone.infoRoot },
            expected: { title: cand.expected.title, size: cand.expected.size, rewards: cand.expected.rewards },
            card,
            trial: { header: card.trialHeader || "", text: card.trialText || "", note: "「RedName 临时投放」仅记录内容，不作原版资料核对" },
            diff: diffs,
            identity,
          };
          const slot = checked.length + 1;
          checked.push(entry);
          checkedSizes.add(cand.expected.size);
          checkedRoots.add(cand.root);
          for (const d of diffs) recordMismatch(CASE_ROW, `${cand.root}：${d}`);
          addStep(testInfo, `0377 核对建筑信息卡 ${slot}（${cand.root}）`, diffs.length === 0 ? "passed" : "failed",
            `建筑=${card.title || "无"} 规模=${card.size || "无"}（预期 ${cand.expected.size}） 奖励=${(card.rewards || []).join("/") || "无"}（预期 ${cand.expected.rewards.length} 项） 提示=${card.notice || "无"} trial=${card.trialText || "无"} 差异=${diffs.length}`);
          await shot(`0377-check-${slot}.png`, `0377 建筑信息卡核对：${cand.root}`);
        }
        summary.buildings = {
          checked: checked.length,
          sizes: [...checkedSizes],
          roots: [...checkedRoots],
          list: checked.map((c) => ({
            root: c.root, markerId: c.markerId, title: c.card.title, size: c.card.size,
            rewards: c.card.rewards, rewardsHeader: c.card.rewardsHeader, notice: c.card.notice,
            trialText: c.card.trialText, expected: c.expected, diff: c.diff,
          })),
          tried,
          identity,
        };
        if (checked.length < 2) recordMismatch(CASE_ROW, `Miami 场景图仅核对 ${checked.length} 栋建筑（要求 ≥2 栋）`);
        addStep(testInfo, "0377 建筑信息卡资料汇总", checked.length >= 2 ? "passed" : "failed",
          `核对=${checked.length} 栋 规模覆盖=${[...checkedSizes].join("/") || "无"} 尝试失败=${tried.length} 差异=${summary.mismatches.length} LootyBay=离线不可达（源码事实）`);

        // 关闭信息卡：Esc 关闭不穿透
        let stClose = await readCityMapState(page);
        if (!stClose?.cardOpen && checked.length) {
          const re = await clickMarkerById(page, checked[checked.length - 1].markerId, { testInfo });
          stClose = re.state ?? (await readCityMapState(page));
        }
        const beforeClose = await readPlayerSnapshot(page);
        const escRes = await closeInfoCardByEsc(page, { testInfo });
        await page.waitForTimeout(350);
        const afterClose = await readPlayerSnapshot(page);
        const move = playerMoveDistance(beforeClose, afterClose);
        const shotDelta = Math.max(Math.abs(Number(afterClose?.lastShotT ?? 0) - Number(beforeClose?.lastShotT ?? 0)), 0);
        const closeInfo = {
          escOk: escRes.ok,
          cardOpenAfter: Boolean(escRes.state?.cardOpen),
          selectedAfter: escRes.state?.selectedMarkerId ?? null,
          move,
          beforeShotT: beforeClose?.lastShotT ?? null,
          afterShotT: afterClose?.lastShotT ?? null,
          shotDelta,
        };
        summary.observed["0377_close"] = closeInfo;
        addStep(testInfo, "0377 Esc 关闭信息卡并检查不穿透", closeInfo.escOk && !closeInfo.cardOpenAfter ? "passed" : "failed",
          `信息卡=${closeInfo.cardOpenAfter ? "仍开" : "关闭"} 选中=${closeInfo.selectedAfter ?? "无"} 位移=${closeInfo.move ?? "未知"}米 开火差值=${closeInfo.shotDelta}`);
        await shot("0377-after-close.png", "0377 关闭信息卡后（不穿透）");
        if (closeInfo.cardOpenAfter) recordMismatch(CASE_ROW, "Esc 后信息卡未关闭");
        if (closeInfo.move !== null && closeInfo.move > 0.3) recordMismatch(CASE_ROW, `关闭信息卡后角色位移 ${closeInfo.move}米 > 0.3米`);
        if (closeInfo.shotDelta !== 0) recordMismatch(CASE_ROW, `关闭信息卡后 lastShotT 差值=${closeInfo.shotDelta}（期望 0）`);

        summary.rows[CASE_ROW] = { status: "executed", buildings: summary.buildings, close: closeInfo };
        saveResult(testInfo);
      });

      // ══ 统一硬断言（只读产品状态/快照；文案与旧口径只 info） ══
      const row375 = summary.rows["RN-1127-0375"] ?? {};
      const card375 = summary.observed["0375_click"]?.card ?? {};
      const min376 = summary.rows["RN-1127-0376"]?.minClick ?? {};
      const max376 = summary.rows["RN-1127-0376"]?.maxClick ?? {};
      const close377 = summary.observed["0377_close"] ?? {};

      addStep(testInfo, "Z 汇总核对", "passed",
        `0375缩放=${row375.zoom?.norm ?? "未知"} 0375卡片=${card375.cardOpen ? "开" : "闭"} 0376最小缩放=${min376.zoom?.norm ?? "未知"} 最小卡片=${min376.card?.cardOpen ? "开" : "闭"} 0376最大缩放=${max376.zoom?.norm ?? "未知"} 最大卡片=${max376.card?.cardOpen ? "开" : "闭"} 0377核对=${summary.buildings?.checked ?? 0}栋 规模=${(summary.buildings?.sizes ?? []).join("/") || "无"} 关闭位移=${close377.move ?? "未知"}米 mismatches=${summary.mismatches.length}`);

      expect(row375.zoom?.norm, "0375 缩放应到最大级别 norm=1").toBe(1); // A1 map.zoom eq 1
      expect(card375.cardOpen, "0375 点击建筑后信息卡应打开").toBe(true); // A2 map.infoCard.open eq true
      expect(min376.zoom?.norm, "0376 极端缩放应先到最小级别 norm=0").toBe(0); // A3 map.zoom eq 0
      expect(min376.card?.cardOpen, "0376 最小缩放点击建筑后信息卡应打开").toBe(true); // A4 map.infoCard.open eq true
      expect(max376.zoom?.norm, "0376 极端缩放应到最大级别 norm=1").toBe(1); // A5 map.zoom eq 1
      expect(max376.card?.cardOpen, "0376 最大缩放点击建筑后信息卡应打开").toBe(true); // A6 map.infoCard.open eq true
      expect(summary.buildings?.checked ?? 0, "0377 应核对至少 2 栋建筑信息卡").toBeGreaterThanOrEqual(2); // A7 map.buildings.checked gte 2
      expect(close377.cardOpenAfter, "0377 Esc 关闭后信息卡应关闭").toBe(false); // A8 map.infoCard.open eq false
      expect(Math.abs(Number(close377.move ?? 0)), "0377 关闭信息卡后角色位移应 ≤0.3 米").toBeLessThanOrEqual(0.3); // A9 action.move.dist near 0
      expect(Number(close377.shotDelta ?? 0), "0377 关闭信息卡后不得触发开火（lastShotT 差分=0）").toBe(0); // A10 weapon.lastShotT eq 0
      expect(summary.mismatches, "逐项核对差异应为空").toEqual([]); // A11 steps eq []
      expect(skippedRows, "三行均应执行，不得以 skip 充数").toEqual([]);
    } finally {
      try {
        await closePanelSafe(page, "map").catch(() => ({ ok: false }));
        if (prefsRaw !== undefined) {
          const restored = await restoreMapPrefsRaw(page, prefsRaw).catch(() => false);
          await testInfo.annotations?.push?.({ type: "state-normalize", description: `恢复 mapPrefs localStorage：${restored ? "ok" : "failed"}；未改身份/背包/HP` });
        }
        await shot("99-restored.png", "收尾：关闭面板并恢复地图偏好").catch((error) => log("restore shot failed", String(error?.message ?? error)));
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
