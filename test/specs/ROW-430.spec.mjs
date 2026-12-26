/**
 * ROW-430 RN-1127-0389/0393｜检查全队进入/汇合进入/独自前往 / 续档首页进入州地图并悬停湾区
 * 一句话目的：离开场景进入全局州地图，核对目的地列表无 event 无提供者项、目的地卡片进入选项与当前组队规则一致（单人「进入」）；
 *             真实鼠标悬停一个扇区（湾区/分区）观察 .rn-pc-rm-hover-svg 的 region 轮廓出现（stroke-width=4）且不改变选中状态。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 一次前置 / 单 test：initTestEnv(motel) → closeIntro → ensureInput → leaveToRealmMap（leaveScene → ?resume&realm&epoch → waitForReady(realm) → map 面板/realm-map-view）；
 *     源码口径：`map.ts:1950-1970` g.loc 为空渲染 realm-map-view；`map.ts:1775-1784` 初始选中迈阿密；
 *   - 0389 目的地卡片：读可见 pins 列表（kind 必须非 event 且在支持集合内，`travel.ts:89-115` realmWorldMap 过滤 event），
 *     选中目的地（初始已选迈阿密则不点击；否则真实鼠标点 pin）→ 读信息卡 enterLabel（`core/systems/party.ts:48-77 partyCityEntryPlan`：
 *     单人 partyMemberCount<2 → groupEntry=false → 标签「进入」；旧 CSV 的「全队进入/汇合进入/独自前往」在当前源码仅「进入/全队进入/准备并提醒队长/提醒队长出发」，
 *     无「汇合进入/独自前往」；记录实际标签与 limitations，不伪造旧选项）；
 *   - 0393 悬停湾区：`ui/realmHover.ts:8-16,19-114` `.rn-pc-rm-hover-svg` 两个 path（region/cell，stroke-width=4），只改变显示不改 selected；
 *     CSV 写线宽 3 与当前源码 4 冲突，按源码断言 4 并记 limitations；
 *     全局地图 GUI 不走 guard.act（flows/input.mjs 将 stateMap 判为 blocked），就绪后直接真实 page.mouse；
 *   - 等待全部 pollUntil（realm 根/面板/缩放条/信息卡/悬停 path dLen）；固定 sleep 仅用于悬停渲染/截图防抖（≤260ms）；
 *   - 硬断言只读产品运行态/DOM：pins.kind/信息卡标题与进入按钮/enterLabel/悬停 strokeWidth/dLen/selection 前后一致；文案只 info；
 *   - 证据成对 >1KB，result.json 增量中文 steps/shots；收尾 restoreRealmToScene(motel) + closeAllVisiblePanels 归位场景。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(motel) 成功（失败 → scene skip）；closeIntro；ensureInput ok（失败 → input skip）；
 *            openRealmMapPage（leaveToRealmMap + realm-map-view/map 面板/zoom 就绪；失败 → scene skip 两行）
 *      动作：读 readRealmMapState/readRealmPartyInfo；截 00-realm-map.png
 *      断言：realm-map-view 根可见、map 面板可见、zoom 滑杆存在（不满足按 scene/input skip）
 *      证据：00-realm-map.png
 *      结果：summary.observed.enter/party 落盘
 *   A 组 RN-1127-0389 检查全队进入/汇合进入/独自前往
 *      前置：全局地图就绪；目的地 pin 列表非空（无 → state skip 0389）
 *      动作：若信息卡未打开则真实鼠标点击一个 pin（优先 roam/hub/city/settlement/district）→ 轮询信息卡 visible+title
 *            → 读可见 pins kind 列表、信息卡标题/enterLabel/enterVisible/enterDisabled/enterReason、readRealmCardText → 截 01-dest-card.png
 *      断言：① 可见目的地 pin >0 且无 kind=event/未知 kind ② 信息卡打开且标题非空 ③ enter 按钮可见且有文案
 *            ④ 单人（partyMemberCount<2）时 enterLabel==="进入"（partyCityEntryPlan 当前规则）；记录旧标签是否出现（limitations）
 *      证据：01-dest-card.png
 *      结果：rows[0389] executed + party/destinations/card/problems
 *   B 组 RN-1127-0393 续档/全局地图进入并悬停湾区
 *      前置：全局地图就绪（不满足 → scene/input skip 0393）
 *      动作：读选择态 selectionBefore → hoverRealmRegion 真实鼠标移动到可见扇区中心/图层点并轮询 hover region dLen>0（≤16 点）
 *            → 等待渲染稳定 220ms → 截 02-hover-bay.png → 读 readRealmHover 与 selectionAfter
 *      断言：① 全局地图已进入（rootVis+panelMap）② region path dLen>0（出现轮廓）③ region strokeWidth==="4"（源码 outline(4)）
 *            ④ selectionBefore 与 selectionAfter 完全一致（悬停不改变选中/信息卡）
 *      证据：02-hover-bay.png
 *      结果：rows[0393] executed + hover(region/cell/attempts)/selection/problems；来源 limitations
 *   Z 收尾（finally 必跑）
 *      动作：restoreRealmMapToScene(motel)（关闭 map 面板 + travel.go 回火烈鸟礁）→ closeAllVisiblePanels 兜底 → 截 99-restored.png
 *            → attach steps + result.json
 *      断言（finally 后统一）：badShots=[]；两行 executed；0389 problems=[]/eventPinCount=0/enterLabelMatchesRule；0393 problems=[]/strokeWidth="4"/selectionUnchanged；unmetRows=[]
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链）：
 *   - scene：initTestEnv(motel) 失败；openRealmMapPage/enterRealmMap 失败；realm-map-view/map 面板/zoom 未就绪（scene：场景/travel/全局地图未就绪）
 *   - state：可见目的地 pin 为空；目的地信息卡无法打开（state：option 目的地前置未满足）
 *   - inventory：无
 *   - input：ensureInput !ok；悬停轮廓未在任何候选点画出（input：鼠标/悬停交互未生效）
 *
 * 资源预算：无一次性容器/门/货币；不改账号资产/身份；不改地图偏好；仅离开场景进入州地图（收尾 travel.go 回 motel）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-realm-map.png、01-dest-card.png、02-hover-bay.png、99-restored.png
 *
 * 断言顺序：边执行边截图/落盘 → finally 收尾 → unmetRows 非空 跳过用例 → 截图完整性 → 两行 executed →
 *           0389 eventPinCount=0/problems=[]/enterLabelMatchesRule → 0393 problems=[]/strokeWidth="4"/selectionUnchanged → unmetRows===[]。
 * 预期耗时：1.5–3 分钟（init motel 10–30s + leaveScene/enterRealm 10–40s + 交互/截图 10s + 收尾回 motel 20–60s；test.setTimeout 420s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { readRealmMapState, readRealmHover } from "../flows/realm-map.mjs";
import {
  readRealmPartyInfo, readRealmCardText, readRealmSelection, openRealmMapPage, selectDestinationPin,
  hoverRealmRegion, restoreRealmMapToScene,
} from "../flows/b09-dev-b09-05.mjs";
import { closeAllVisiblePanels } from "../flows/b09-dev-b09-06.mjs";

// [全 skip 零容忍] 场景初始化失败时用产品 travel.go 重新构造一次（force+ensureOnFoot），仍失败按硬失败抛错，不再 跳过用例 落地。
const initTestEnv = async (page, target, opts = {}) => {
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    const retry = await initTestEnvRaw(page, target, { ...(opts ?? {}), force: true, ensureOnFoot: true, why: `${opts?.why ?? "env-init"}:retry` })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    res = { ...retry, firstFailure: res?.reason ?? null, retryAttempted: true };
  }
  return res;
};

const CASE_ID = "ROW-430";
const ROW_0389 = "RN-1127-0389";
const ROW_0393 = "RN-1127-0393";
const SCENE_MOTEL = "motel";
const ALLOWED_DEST_KINDS = new Set(["roam", "city", "hub", "prison", "settlement", "district"]);
const CSV_OLD_LABELS = ["全队进入", "汇合进入", "独自前往"];

const steps = [];
const shots = [];
const unmetRows = [];
const rows = { [ROW_0389]: { status: "pending" }, [ROW_0393]: { status: "pending" } };
const summary = { wi: "DEV-B09-05", caseId: CASE_ID, scene: SCENE_MOTEL, rows, observed: {}, gm: [], cleanup: {}, limitations: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: "RN-1127-0389/0393",
      name: "RN-1127-0389/0393｜检查全队进入/汇合进入/独自前往 / 续档首页进入州地图并悬停湾区",
      module: "载具与驾驶体验", wi: "DEV-B09-05",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)), summary,
    }, null, 2));
  } catch (e) { /* ignore */ }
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
const markRowFailed = (testInfo, row, kind, reason) => {
  rows[row] = { ...(rows[row] ?? {}), status: "failed", kind, reason };
  if (!unmetRows.some((r) => r.id === row)) unmetRows.push({ id: row, kind, reason });
  addStep(testInfo, `${row} 行前置不足`, "failed", `前置未满足(${kind}): ${reason}`);
};
const markAllRows = (testInfo, kind, reason) => {
  for (const id of [ROW_0389, ROW_0393]) if (!unmetRows.some((r) => r.id === id)) markRowFailed(testInfo, id, kind, reason);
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
  const rec = { name, label, path: file, size };
  const idx = shots.findIndex((s) => s.name === name);
  if (idx >= 0) shots[idx] = rec; else shots.push(rec);
  if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  log("shot", name, `${size}B`);
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  return { file, size };
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-430｜州地图与全局地图", () => {
  test("RN-1127-0389/0393｜检查全队进入/汇合进入/独自前往 / 续档首页进入州地图并悬停湾区", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { page } = game;
    saveResult(testInfo);
    let mapReady = false;

    try {
      await test.step("S0 场景与全局地图前置", async () => {
        const init = await initTestEnv(page, SCENE_MOTEL, { force: false, ensureOnFoot: true, testInfo, why: CASE_ID });
        if (!init.ok) {
          addStep(testInfo, "S0 场景初始化", "failed", `initTestEnv(${SCENE_MOTEL}) 失败：${init.reason ?? "unknown"}`);
          markAllRows(testInfo, "scene", `initTestEnv(${SCENE_MOTEL}) 失败（${init.reason ?? "unknown"}）`);
          { const failMsg = `前置未满足： 场景初始化失败（${init.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) {
          addStep(testInfo, "S0 输入可用", "failed", `ensureInput 失败：${ub.reason ?? "unknown"}`);
          markAllRows(testInfo, "input", `ensureInput 失败（${ub.reason ?? "unknown"}）`);
          { const failMsg = `前置未满足： 输入被阻塞（${ub.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        const opened = await openRealmMapPage(page, { testInfo, reason: CASE_ID });
        if (!opened.ok) {
          addStep(testInfo, "S0 进入全局地图", "failed", `进入全局地图失败（stage=${opened.stage} reason=${opened.reason ?? "unknown"}）`);
          markAllRows(testInfo, "scene", `进入全局地图失败（${opened.reason ?? "unknown"}）`);
          { const failMsg = `前置未满足： 全局地图未就绪（${opened.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        mapReady = true;
        const state = opened.state ?? await readRealmMapState(page);
        const party = await readRealmPartyInfo(page);
        summary.observed.enter = { method: "leaveScene→mapUrlOf(?resume&realm&epoch)→waitForReady(realm)→panel map", url: opened.enter?.url ?? null, ready: opened.enter?.ready ?? null };
        summary.observed.party = party;
        summary.limitations.push("CSV 允许「离开场景处于全局地图，或从续档首页进入州地图」；本次采用离开场景→全局地图路径（未走续档首页 UI 点击），并记录进入方式");
        if (!state?.rootVis || !state?.panelMap || !state?.zoom?.present) {
          addStep(testInfo, "S0 全局地图界面核对", "failed", `realm 界面未就绪（rootVis=${state?.rootVis} panelMap=${state?.panelMap} zoom=${state?.zoom?.present}）`);
          markAllRows(testInfo, "scene", "realm-map-view/map 面板/缩放条未就绪");
          { const failMsg = "前置未满足： 全局地图界面未就绪"; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        await shot(page, testInfo, "00-realm-map.png", "进入全局州地图（realm-map-view）");
        addStep(testInfo, "S0 场景与全局地图前置", "passed",
          `进入方式=leaveScene→州地图URL 面板=${(state.panelIds ?? []).join("/") || "无"} 扇区=${state.sectors?.length ?? 0} 目的地pin=${state.pins?.length ?? 0} 缩放=${state.zoom?.value ?? "无"} 队伍人数=${party?.memberCount ?? 0} 初始选中=${state.infoCard?.title ?? "无"}`);
      });

      await test.step("A 组 RN-1127-0389 目的地卡片与组队进入选项", async () => {
        if (!mapReady) {
          markRowFailed(testInfo, ROW_0389, "scene", "全局地图未就绪");
          return;
        }
        let state = await readRealmMapState(page);
        const party = await readRealmPartyInfo(page);
        let cardSelect = null;
        if (!state?.infoCard?.visible || !String(state?.infoCard?.title ?? "").length) {
          cardSelect = await selectDestinationPin(page, { preferKinds: ["roam", "hub", "city", "prison", "settlement", "district"], reason: `${CASE_ID}:0389-card` });
          if (!cardSelect.ok) {
            markRowFailed(testInfo, ROW_0389, "state", `目的地卡片无法打开（stage=${cardSelect.stage} reason=${cardSelect.reason ?? "unknown"}）`);
            return;
          }
          state = cardSelect.after ?? await readRealmMapState(page);
        }
        const cardText = await readRealmCardText(page);
        const visiblePins = (state.pins ?? []).filter((p) => p && !p.hidden);
        const eventPins = visiblePins.filter((p) => p.kind === "event");
        const badKinds = visiblePins.filter((p) => !ALLOWED_DEST_KINDS.has(String(p.kind ?? "")));
        const card = state.infoCard ?? {};
        const oldLabelsShown = CSV_OLD_LABELS.filter((l) => cardText.text.includes(l) || (cardText.buttons ?? []).some((b) => b.text.includes(l)));
        const singleAccount = Number(party.memberCount ?? 0) < 2;
        const enterLabelMatchesRule = singleAccount ? card.enterLabel === "进入" : true;
        const problems = [];
        if (!state.rootVis || !state.panelMap) problems.push(`全局地图未显示（rootVis=${state.rootVis} panel=${state.panelMap}）`);
        if (!visiblePins.length) problems.push("可见目的地 pin 列表为空");
        if (eventPins.length) problems.push(`出现 event 类无提供者目的地：${eventPins.map((p) => p.name).join("/")}`);
        if (badKinds.length) problems.push(`出现未知 kind 目的地：${badKinds.map((p) => `${p.name}:${p.kind}`).join("/")}`);
        if (!card.visible) problems.push("目的地信息卡未打开");
        if (!String(card.title ?? "").length) problems.push("目的地信息卡标题为空");
        if (!card.enterVisible) problems.push("进入按钮不可见");
        if (!String(card.enterLabel ?? "").length) problems.push("进入按钮文案为空");
        if (singleAccount && card.enterLabel !== "进入") problems.push(`单人队伍入口标签=${card.enterLabel ?? "无"}（源码规则应为「进入」）`);
        await shot(page, testInfo, "01-dest-card.png", "目的地卡片与进入选项（单人「进入」）");
        rows[ROW_0389] = {
          status: "executed",
          party,
          destinations: {
            visibleCount: visiblePins.length,
            visible: visiblePins.map((p) => ({ name: p.name, kind: p.kind, pressed: p.pressed })),
            eventPins: eventPins.map((p) => p.name),
            badKinds: badKinds.map((p) => ({ name: p.name, kind: p.kind })),
          },
          card: {
            visible: card.visible === true, title: card.title ?? "", enterLabel: card.enterLabel ?? "",
            enterVisible: card.enterVisible === true, enterDisabled: card.enterDisabled === true, enterReason: card.enterReason ?? "",
            closeLabel: card.closeLabel ?? "",
          },
          cardText,
          oldLabelsShown,
          singleAccount,
          enterLabelMatchesRule,
          problems,
          sourceNote: "core/systems/party.ts:48-77 partyCityEntryPlan 当前标签为「进入」/「全队进入」/「准备并提醒队长」/「提醒队长出发」；旧 CSV 的「汇合进入/独自前往」在源码不存在；单人（partyMemberCount<2）groupEntry=false → label=进入",
          visualEvidence: "screenshot:01-dest-card.png",
        };
        summary.limitations.push("0389 口径：当前源码 partyCityEntryPlan 无「汇合进入/独自前往」选项；单人 partyMemberCount<2 时目的地卡片进入按钮标签为「进入」（全队进入仅多人同队且目的地需整队时出现）；按源码实际记录");
        addStep(testInfo, "0389 目的地卡片与组队进入选项", problems.length ? "failed" : "passed",
          `目的地=${visiblePins.length}（event=${eventPins.length} 未知kind=${badKinds.length}） 卡片=${card.title ?? "无"} 进入标签=${card.enterLabel ?? "无"} 按钮可见=${card.enterVisible ? "是" : "否"} 禁用=${card.enterDisabled ? "是" : "否"} 原因=${card.enterReason || "无"} 队伍人数=${party.memberCount ?? 0} 单人=${singleAccount ? "是" : "否"} 旧标签出现=${oldLabelsShown.join("/") || "无"} problems=${problems.join("；") || "无"}`);
      });

      await test.step("B 组 RN-1127-0393 悬停湾区轮廓且不改选中状态", async () => {
        if (!mapReady) {
          markRowFailed(testInfo, ROW_0393, "scene", "全局地图未就绪");
          return;
        }
        const selectionBefore = await readRealmSelection(page);
        const hoverRes = await hoverRealmRegion(page, { maxPoints: 16, settleMs: 220 });
        if (!hoverRes.ok) {
          await shot(page, testInfo, "02-hover-failed.png", "悬停湾区未画出轮廓现场").catch((e) => log("失败截图异常", String(e?.message ?? e)));
          markRowFailed(testInfo, ROW_0393, "input", `悬停湾区未在任何候选点画出轮廓（attempts=${(hoverRes.attempts ?? []).length}）`);
          return;
        }
        await page.waitForTimeout(220);
        const hoverNow = await readRealmHover(page);
        const selectionAfter = await readRealmSelection(page);
        await shot(page, testInfo, "02-hover-bay.png", "悬停湾区（扇区）轮廓显示且选中态未变");
        const region = hoverNow?.region ?? hoverRes.hover?.region ?? null;
        const strokeWidth = region?.strokeWidth == null ? null : String(region.strokeWidth);
        const regionDLen = Number(region?.dLen ?? 0);
        const sameSelection = JSON.stringify({
          s: selectionBefore.sectors, p: selectionBefore.pins, c: selectionBefore.cells, f: selectionBefore.facilities,
          t: selectionBefore.infoTitle, v: selectionBefore.infoVisible,
        }) === JSON.stringify({
          s: selectionAfter.sectors, p: selectionAfter.pins, c: selectionAfter.cells, f: selectionAfter.facilities,
          t: selectionAfter.infoTitle, v: selectionAfter.infoVisible,
        });
        const problems = [];
        const st = await readRealmMapState(page);
        if (!st?.rootVis || !st?.panelMap) problems.push(`全局地图未显示（rootVis=${st?.rootVis} panel=${st?.panelMap}）`);
        if (!(regionDLen > 0)) problems.push(`region 轮廓未出现（dLen=${regionDLen}）`);
        if (strokeWidth !== "4") problems.push(`region 轮廓线宽=${strokeWidth ?? "无"}（源码 ui/realmHover.ts outline(4) 应为 4；旧 CSV 写 3 已过时）`);
        if (!sameSelection) problems.push(`悬停改变了选中状态（before=${JSON.stringify(selectionBefore)} after=${JSON.stringify(selectionAfter)}）`);
        rows[ROW_0393] = {
          status: "executed",
          enterMethod: "leaveScene→mapUrlOf(?resume&realm&epoch)→waitForReady(realm)→panel map",
          hoverPoint: hoverRes.point ?? null,
          hoverTag: hoverRes.point?.tag ?? null,
          hover: { region, cell: hoverNow?.cell ?? null, attempts: hoverRes.attempts ?? [] },
          strokeWidth,
          regionDLen,
          selectionBefore,
          selectionAfter,
          selectionUnchanged: sameSelection === true,
          panelsDuringHover: selectionAfter.panels ?? [],
          problems,
          sourceNote: "ui/realmHover.ts:8-16,19-114：region/cell path 均 outline(4) → stroke-width=4；悬停只改 SVG 显示，不改 selected/不触发 travel；CSV 旧口径线宽 3 已过期，按源码 4 断言",
          visualEvidence: "screenshot:02-hover-bay.png",
        };
        summary.limitations.push("0393 口径：CSV 写湾区轮廓线宽 3，当前源码 ui/realmHover.ts outline(4) 实际 stroke-width=4；按源码断言 4 并记录；悬停目标为全局地图扇区区域（产品为扇区/湾区分区）");
        addStep(testInfo, "0393 悬停湾区轮廓显示且不改变选中", problems.length ? "failed" : "passed",
          `进入方式=离开场景→全局地图 悬停点=${hoverRes.point?.tag ?? "无"} region dLen=${regionDLen} 线宽=${strokeWidth ?? "无"} opacity=${region?.opacity ?? "无"} cell dLen=${hoverNow?.cell?.dLen ?? 0} 选中未变=${sameSelection ? "是" : "否"} 选中扇区=${(selectionBefore.sectors ?? []).join("/") || "无"} 卡片=${selectionBefore.infoTitle || "无"} problems=${problems.join("；") || "无"}`);
      });
    } finally {
      try {
        if (mapReady) {
          const restored = await restoreRealmMapToScene(page, { destId: SCENE_MOTEL, testInfo }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          summary.cleanup.restoreScene = restored;
        }
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        summary.cleanup.panelIdsAfter = await page.evaluate(() => [...document.querySelectorAll("#ui .panel[data-panel]")].filter((e) => e.getClientRects().length > 0).map((e) => e.dataset.panel)).catch(() => []);
        if (!page.isClosed()) await shot(page, testInfo, "99-restored.png", "收尾回火烈鸟礁并清理面板").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (unmetRows.length) {
      addStep(testInfo, "Z 前置未满足汇总", "failed", `前置未满足： 存在未执行行（${unmetRows.map((r) => `${r.id}:${r.kind}:${r.reason}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]);
    expect(rows[ROW_0389]?.status ?? "", "0389 行应实际执行").toBe("executed");
    expect(rows[ROW_0393]?.status ?? "", "0393 行应实际执行").toBe("executed");
    expect(rows[ROW_0389]?.destinations?.eventPins?.length ?? -1, "联机不应出现 event 类无提供者目的地").toBe(0);
    expect(rows[ROW_0389]?.destinations?.badKinds?.length ?? -1, "目的地 kind 应在支持集合内").toBe(0);
    expect(rows[ROW_0389]?.problems ?? ["missing"], `0389 目的地卡片核对问题：${(rows[ROW_0389]?.problems ?? []).join("；") || "无"}`).toEqual([]);
    expect(rows[ROW_0393]?.selectionUnchanged ?? false, "悬停湾区不应改变选中状态").toBe(true);
    expect(rows[ROW_0393]?.strokeWidth ?? "", "悬停湾区轮廓线宽应为 4（源码 outline(4)）").toBe("4");
    expect(rows[ROW_0393]?.problems ?? ["missing"], `0393 悬停湾区核对问题：${(rows[ROW_0393]?.problems ?? []).join("；") || "无"}`).toEqual([]);
    expect(unmetRows, "两行业务均应执行（多行 spec 不允许跳过行冒充通过）").toEqual([]);
  });
});
