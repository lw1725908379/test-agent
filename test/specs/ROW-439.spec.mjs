/**
 * ROW-439 RN-1127-0592~0594｜语音依赖GVoice未测单列 / 设置中选择540P并观察HUD / 顶栏合并后的布局与操作表现
 * 一句话目的：联机 motel（lane 页）真实按 F6 并按住 CapsLock 记录语音 HUD 与发言响应（GVoice 未配置记语音未测单列，不写语音通过）；
 *            隔离单机档（?backend=local&slot=b09_439）进入火烈鸟礁，按运行期键位打开设置→切「画面」→记录分辨率选项→真实点击 540P→
 *            回读选中态/实际分辨率/HUD 并恢复原值；单机与联机各读一档顶栏（.graphics-bar）与 HUD（minimap/compass/.hud-tr/.hud-tc/utility）
 *            布局几何与重叠，并记录原有操作入口与快捷键（只记录不预判通过）。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test / 双环境一次前置：联机 lane 页 `initTestEnv(motel,{force:false})`；单机隔离 incognito `openSoloGame(slot=b09_439)` + `soloTravelTo(motel)`（产品 travel.go，独立 slot，结束关闭）。
 *   - 源码口径（D:\codes\redname @ 47d35716ec，只读）：
 *       语音 `ui/voiceHud.ts:31,233-320`（visible=assign.enabled||voiceBanReason；OPTION_LABEL 关闭频道/队伍/队伍与附近）；`render/voice/index.ts:71-103`（CapsLock=voiceTalk→c.ptt(true/false)）；
 *       `render/voice/client.ts:1027+` snapshot（state/talking/micGranted/micMode/assign）；`main.ts:783 window.__voice`；`services/lobby/internal/service/social.go:793-833`（未配 GVoice 返回 internal.dependency_unavailable）。
 *       设置 `ui-shared/prefs.ts:29-37`（RESOLUTION_CAPS device/540p/720p/1080p/1.5k/2k/4k，540p→"540P"，pc-mobile 视口无 540p）；`ui/panels/settings.ts:49-72`（菜单默认 KeyU）；
 *       `ui/panels/settingsView.ts:60-77,265-290`（gfx:resCap segmented label「分辨率上限」，onSelect pf.setGraphics；默认 tab controls）；`ui-components/web/forms/segmented-control/index.ts:75-131`（button[data-option-id][aria-pressed]）；
 *       `ui-shared/prefs.ts:449`（画质/分辨率不落盘仅会话）。
 *       顶栏/HUD `ui/graphicsBar.ts:53-130`（.graphics-bar .build-tag：画质预设/分辨率上限 select、实际分辨率 b、backend、版本）；`main.ts:453-495`（mountGraphicsBar/graphicsBar.update(drawingBuffer)/gm-dock host）；
 *       `platform/pcHost.css:6-20,35-62,108`（--game-dock-h:28px；#ui inset；.graphics-bar fixed 高度 var）；`ui/hud.ts:145-196` + `ui/ui.css:196-246`（.hud-telemetry-slot/.hud-tl/.hud-tc 罗盘/.hud-tr minimap+clock/.hud-rm utility）；
 *       `ui-components/web/hud/minimap/index.ts:100-120`（[data-rn-component="minimap"]）；`ui-components/web/hud/utility/index.ts:65-120`（button.rn-pc-utility-item[data-utility-id]）；
 *       `render/input.ts:930-1000`（菜单热键）+ `ui-shared/keymap.ts`（运行期键位 localStorage robrun.keymap.v1）。
 *   - 改设置成对：记录原分辨率上限 → 切 graphics tab → 点 540P → 回读 aria-pressed/实际分辨率/HUD → finally 点回原值并回读；画质不落盘也恢复。
 *   - 全部等待 pollUntil 产品状态（HUD 展开、面板/tab/选项 aria、分辨率文本）；固定 sleep 仅按键防抖（≤450ms）与截图重试。
 *   - 硬断言只读产品运行态/DOM；文案只记录；每行 problems 数组 + 末尾 toEqual([])；unmetRows 守卫；证据成对 >1KB。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：联机 lane 页 initTestEnv(motel,{force:false,ensureOnFoot:true}) 且 remote=true/locId=motel；closeIntro；closeAllVisiblePanels；ensureInput ok（失败 → 0592 与 0594 scene/input skip）
 *            单机 openSoloGame(slot=b09_439) + soloTravelTo(motel) 且 remote=false/locId=motel；closeAllVisiblePanels；bringToFront（失败 → 0593 与 0594 scene skip）
 *      动作：截 00-env-online.png / 00-env-solo.png；只读记录运行态
 *   A 组 RN-1127-0592 语音依赖GVoice未测单列（联机 motel）
 *      前置：联机可用；closeAllVisiblePanels；读 keymap（voiceHud=F6、voiceTalk=CapsLock）
 *      动作：读语音 HUD 基线 → 截 01-voice-before.png → 真实按 F6 → poll 展开/超时 1.5s → 读 → 截 02-voice-f6.png
 *            → 按住 CapsLock（keyboard.down）→ 450ms → 读 snapshot/HUD hint/toasts → 截 03-voice-capslock.png → finally 松键 → 300ms → 读回 → 截 04-voice-reviewed.png
 *      断言：记录完整（HUD/首次 F6/CapsLock 期间与之后 snapshot、HUD hint、toasts）；voiceTested=false 且 limitations 含「GVoice 未配置 → 语音未测单列，不写语音通过」；HUD 可见时记录「语音/发言/收听」与三模式；problems=[]
 *      证据：01-voice-before.png、02-voice-f6.png、03-voice-capslock.png、04-voice-reviewed.png
 *   B 组 RN-1127-0593 设置中选择540P并观察HUD（单机 motel）
 *      前置：单机可用；closeAllVisiblePanels；读 keymap（menu.settings）与顶栏基线（原分辨率上限/实际分辨率）
 *      动作：截 05-settings-before.png → 按运行期设置键打开设置 → poll 面板可见 → 读取选项 → 真实点击「画面」tab → poll 选中 → 读分辨率选项 → 截 06-settings-graphics.png
 *            → 真实点击 `button.rn-pc-seg-option[data-option-id="540p"]` → poll aria-pressed=true → 读顶栏实际分辨率/画布尺寸/HUD 可见性 → 截 07-settings-540p.png
 *            → 恢复原分辨率上限（点击原选项并回读）→ 关闭设置面板并校验
 *      断言：分辨率选项记录（含 540P 等文案；无 540P 时 state skip）；540p 选中 aria-pressed=true；实际分辨率读数非空并记录；HUD 根可见；原值已恢复且面板关闭；limitations 记「不据此声称移动端支持/画质不落盘」；problems=[]
 *      证据：05-settings-before.png、06-settings-graphics.png、07-settings-540p.png
 *   C 组 RN-1127-0594 顶栏合并后的布局与操作表现（单机 + 联机各一档）
 *      前置：单机与联机均可用（任一不可用 → scene skip）；closeAllVisiblePanels（两页）
 *      动作：单机 bringToFront → 读 HUD/顶栏布局（graphics-bar 高度/位置/子项、--game-dock-h、#ui 顶、hud-tr/hud-tc/hud-tl/minimap/compass/utility 矩形与重叠）→ 截 08-topbar-solo.png
 *            → 联机 bringToFront → 同样读取 → 截 09-topbar-online.png
 *      断言：两档 `.graphics-bar` 存在可见且高度>0、HUD 根可见、minimap/compass 元素存在、utility 入口数>0；记录 bar 高度/#ui 起点/重叠（bar↔hudTr/hudTc/minimap/compass、minimap↔compass、hudTr↔hudTc）与快捷键（keymap+utility 键帽）；不预判通过；problems=[]
 *      证据：08-topbar-solo.png、09-topbar-online.png
 *   Z 收尾（finally 必跑）
 *      动作：若设置面板仍开且记录了原选项则恢复并关闭 → closeAllVisiblePanels（单机/联机）→ 截 99-restored.png（联机页）→ closeIsolated(单机 context) → attach/save
 *      断言：badShots=[]；三行 executed；各行 problems=[]；0592 recorded=true；0593 selected/actualResolution 有效；0594 solo/online 两档记录完整；unmetRows=[]
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限链前置失败）：
 *   - scene：initTestEnv(motel) 失败或非联机 motel；openSoloGame/soloTravelTo(motel) 失败或非单机 motel；0594 任一环境不可用
 *   - state：联机/单机态核对失败；分辨率选项不含 540P（pc-mobile 视口无 540p）
 *   - inventory：无
 *   - input：ensureInput 失败；设置面板打不开、tab 或分段选项点击失败
 *
 * 资源预算：无一次性世界资源；不改背包/现金/身份/任务；设置仅会话内存仍成对恢复；单机 slot=b09_439 隔离并关闭 context。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env-online.png、00-env-solo.png、01-voice-before.png、02-voice-f6.png、03-voice-capslock.png、04-voice-reviewed.png、
 *   05-settings-before.png、06-settings-graphics.png、07-settings-540p.png、08-topbar-solo.png、09-topbar-online.png、99-restored.png
 *
 * 断言顺序：边执行边截图/落盘 → finally 收尾 → unmetRows 非空 跳过用例 → 已执行行硬断言 → 截图完整性 → unmetRows===[]。
 * 预期耗时：2.5–4.5 分钟（联机 motel 10–30s + 单机 context/出发 15–40s + travel motel 5–15s + 设置/选 540P 8–15s + 两档布局 10–20s；test.setTimeout 420s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { closeIsolated } from "../flows/b02-dev-b02-01.mjs";
import {
  openSoloGame, readSoloState, soloTravelTo, closeAllVisiblePanels, readVisiblePanelIds, readToasts,
} from "../flows/b09-dev-b09-06.mjs";
import {
  readRuntimeKeymap, pressCode, readVoiceHudState, readSettingsPanelState, openSettingsByKey, clickSettingsTab,
  selectResolutionCap, readGraphicsBarState, readHudLayoutState,
} from "../flows/b09-dev-b09-14.mjs";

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

const CASE_ID = "ROW-439";
const ROW_0592 = "RN-1127-0592";
const ROW_0593 = "RN-1127-0593";
const ROW_0594 = "RN-1127-0594";
const SOLO_SLOT = "b09_439";
const EXPECT_RES_OPTIONS = ["device", "540p", "720p", "1080p", "1.5k", "2k", "4k"];

const steps = [];
const shots = [];
const unmetRows = [];
const rows = { [ROW_0592]: { status: "pending" }, [ROW_0593]: { status: "pending" }, [ROW_0594]: { status: "pending" } };
const summary = { wi: "DEV-B09-14", caseId: CASE_ID, rows, observed: {}, setup: {}, cleanup: {}, limitations: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: "RN-1127-0592~0594",
      name: "RN-1127-0592~0594｜语音依赖GVoice未测单列 / 设置中选择540P并观察HUD / 顶栏合并后的布局与操作表现",
      module: "存档与联机", wi: "DEV-B09-14",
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
const markRowFailed = (testInfo, row, kind, reason) => {
  rows[row] = { ...(rows[row] ?? {}), status: "failed", kind, reason };
  if (!unmetRows.some((r) => r.id === row)) unmetRows.push({ id: row, kind, reason });
  addStep(testInfo, `${row} 行前置不足`, "failed", `前置未满足(${kind}): ${reason}`);
};
const markAllRows = (testInfo, kind, reason) => {
  for (const id of [ROW_0592, ROW_0593, ROW_0594]) if (!unmetRows.some((r) => r.id === id)) markRowFailed(testInfo, id, kind, reason);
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
  return rec;
};
const resSelectFromBar = (bar) => {
  const sel = (bar?.buildTag?.selects ?? []).find((s) => /分辨率/.test(s.ariaLabel) || /^.+(?:p|k|device)$/i.test(String(s.value ?? "")));
  return sel ? { ariaLabel: sel.ariaLabel, value: sel.value, disabled: sel.disabled === true, options: sel.options } : null;
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-439｜HUD聊天ESC菜单与语音快捷", () => {
  test("RN-1127-0592~0594｜语音依赖GVoice未测单列 / 设置中选择540P并观察HUD / 顶栏合并后的布局与操作表现", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { page } = game;
    saveResult(testInfo);
    let solo = null;
    let soloPage = null;
    let soloContext = null;
    let onlineReady = false;
    let soloReady = false;
    let keymapOnline = null;
    let keymapSolo = null;
    let settingsRestore = null;

    try {
      await test.step("S0a 联机 motel 前置", async () => {
        const init = await initTestEnv(page, "motel", { force: false, ensureOnFoot: true, testInfo, why: CASE_ID });
        if (!init.ok) {
          addStep(testInfo, "S0a 联机 motel 前置", "failed", `initTestEnv(motel) 失败：${init.reason ?? "unknown"}`);
          summary.setup.online = { ok: false, stage: "init", reason: init.reason ?? "unknown" };
          return;
        }
        await closeIntro(page).catch(() => undefined);
        const st = await readSoloState(page);
        summary.setup.online = { ok: st.remote === true && st.locId === "motel", remote: st.remote === true, locId: st.locId, locKind: st.locKind, identity: st.pIdentity };
        if (st.remote !== true || st.locId !== "motel") {
          addStep(testInfo, "S0a 联机 motel 前置", "failed", `非联机 motel 态（remote=${st.remote} locId=${st.locId ?? "无"}）`);
          return;
        }
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) {
          addStep(testInfo, "S0a 联机 motel 前置", "failed", `ensureInput 失败：${ub.reason ?? "unknown"}`);
          summary.setup.online = { ...summary.setup.online, ok: false, reason: `ensureInput:${ub.reason ?? "unknown"}` };
          return;
        }
        onlineReady = true;
        keymapOnline = await readRuntimeKeymap(page);
        await shot(page, testInfo, "00-env-online.png", `联机火烈鸟礁就绪（${st.pIdentity ?? "身份未知"}）`);
        addStep(testInfo, "S0a 联机 motel 前置", "passed", `场景=${st.locId} 联机=${st.remote ? "是" : "否"} 身份=${st.pIdentity ?? "无"} 键位 voiceHud=${keymapOnline.codes.voiceHud} voiceTalk=${keymapOnline.codes.voiceTalk} menu.settings=${keymapOnline.codes["menu.settings"]}`);
      });

      await test.step("S0b 隔离单机档进入火烈鸟礁", async () => {
        solo = await openSoloGame(game.browser, { slot: SOLO_SLOT, reason: CASE_ID });
        soloPage = solo.page;
        soloContext = solo.context;
        if (!solo.ok || !soloPage) {
          addStep(testInfo, "S0b 隔离单机档", "failed", `隔离单机档未就绪（stage=${solo.stage} reason=${solo.reason ?? "unknown"}）`);
          summary.setup.solo = { ok: false, stage: solo.stage, reason: solo.reason ?? "unknown" };
          return;
        }
        await closeAllVisiblePanels(soloPage).catch(() => ({ ok: false }));
        const tr = await soloTravelTo(soloPage, "motel", { reason: `${CASE_ID}:motel` });
        if (!tr.ok) {
          addStep(testInfo, "S0b 隔离单机档", "failed", `单机 travel.go motel 失败（${tr.reason ?? "unknown"}）`);
          summary.setup.solo = { ok: false, stage: "travel", reason: tr.reason ?? "unknown" };
          return;
        }
        await closeAllVisiblePanels(soloPage).catch(() => ({ ok: false }));
        await soloPage.bringToFront().catch(() => undefined);
        const st = await readSoloState(soloPage);
        summary.setup.solo = { ok: st.remote === false && st.locId === "motel", remote: st.remote === true, locId: st.locId, locKind: st.locKind, identity: st.pIdentity, url: solo.url };
        if (st.remote !== false || st.locId !== "motel") {
          addStep(testInfo, "S0b 隔离单机档", "failed", `非单机 motel 态（remote=${st.remote} locId=${st.locId ?? "无"}）`);
          return;
        }
        soloReady = true;
        keymapSolo = await readRuntimeKeymap(soloPage);
        await shot(soloPage, testInfo, "00-env-solo.png", "隔离单机档火烈鸟礁就绪");
        addStep(testInfo, "S0b 隔离单机档进入火烈鸟礁", "passed", `URL=${solo.url} 单机=${st.remote ? "否" : "是"} 场景=${st.locId} 身份=${st.pIdentity ?? "无"} 键位 menu.settings=${keymapSolo.codes["menu.settings"]}`);
      });

      await test.step("A 组 RN-1127-0592 语音依赖GVoice未测单列", async () => {
        if (!onlineReady) {
          markRowFailed(testInfo, ROW_0592, "scene", `联机 motel 前置未就绪（${summary.setup.online?.reason ?? summary.setup.online?.stage ?? "unknown"}）`);
          return;
        }
        const clean = await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        if (!clean.ok) {
          markRowFailed(testInfo, ROW_0592, "input", `起始面板未清空（残留=${(clean.panelIds ?? []).join("/") || "无"}）`);
          return;
        }
        const km = keymapOnline ?? await readRuntimeKeymap(page);
        const before = await readVoiceHudState(page);
        await shot(page, testInfo, "01-voice-before.png", "按 F6 前的语音 HUD 基线");
        const f6 = await pressCode(page, km.codes.voiceHud || "F6");
        const hit = await pollUntil(() => readVoiceHudState(page), (s) => Boolean(s?.rootVisible && s?.toggle?.expanded === "true"), { timeoutMs: 1_500, pollMs: 140, label: "voice-0592-f6", log: false });
        const afterF6 = hit.value ?? await readVoiceHudState(page);
        await shot(page, testInfo, "02-voice-f6.png", "按 F6 后的语音 HUD 表现");
        const talkCode = km.codes.voiceTalk || "CapsLock";
        let downOk = false;
        let upOk = false;
        let during = null;
        let toasts = [];
        try {
          await page.keyboard.down(talkCode);
          downOk = true;
          await page.waitForTimeout(450);
          during = await readVoiceHudState(page);
          toasts = await readToasts(page);
          await shot(page, testInfo, "03-voice-capslock.png", "按住 CapsLock 尝试发言期间");
        } finally {
          await page.keyboard.up(talkCode).catch(() => undefined);
          upOk = true;
        }
        await page.waitForTimeout(320);
        const after = await readVoiceHudState(page);
        await shot(page, testInfo, "04-voice-reviewed.png", "松开 CapsLock 后的语音 HUD 与对话提示");

        const problems = [];
        const limits = [];
        if (before.componentPresent !== true && before.hasVoiceClient !== true) problems.push("语音 HUD 组件与 window.__voice 均不可读，无法记录语音表现");
        if (!f6.ok) problems.push(`F6 按键失败（${f6.reason ?? "unknown"}）`);
        if (!downOk) problems.push(`CapsLock 按下失败（code=${talkCode}）`);
        const snapDuring = during?.voice ?? null;
        if (snapDuring && snapDuring.state === "ready" && snapDuring.talking === true) {
          limits.push(`实测 CapsLock 按住期间语音客户端状态 ready 且 talking=true（micGranted=${snapDuring.micGranted === true ? "是" : "否"}）；GVoice 音频通路仍按 CSV 记未测，不写语音通过`);
        } else {
          limits.push("测试环境未配置 GVoice：语音未测单列。HUD 实测=" + (before.rootVisible ? `可见（title=${afterF6.title || "无"}）` : "隐藏（assign.enabled=false 或不可用；ui/voiceHud.ts:233-320）") + `；按住 ${talkCode} 后 snapshot.state=${snapDuring?.state ?? "无"} talking=${snapDuring?.talking === true ? "是" : "否"} micGranted=${snapDuring?.micGranted === true ? "是" : "否"} → 不写语音通过`);
        }
        limits.push("GVoice 音频通路另记未测单列（CSV 0592 明确要求）：本行仅记录 HUD 与 CapsLock 按住/松开的实际响应，不做语音通话通过判定");
        if (before.rootVisible === true) {
          const optionTexts = [...new Set((afterF6.options ?? []).map((o) => o.text).filter(Boolean))];
          const scopeLabels = [...new Set((afterF6.scopes ?? []).map((x) => x.label).filter(Boolean))];
          if (!/语音/.test(String(afterF6.title ?? ""))) problems.push(`HUD 可见但标题未含「语音」（实际=${afterF6.title || "空"}）`);
          if (!scopeLabels.some((x) => /发言/.test(x)) || !scopeLabels.some((x) => /收听/.test(x))) problems.push(`HUD 未同时显示「发言/收听」（scopes=${scopeLabels.join("/") || "无"}）`);
          for (const want of ["关闭频道", "队伍", "队伍与附近"]) {
            if (!optionTexts.includes(want)) problems.push(`语音模式选项缺少「${want}」（实际=${optionTexts.join("/") || "无"}）`);
          }
        }
        for (const x of limits) summary.limitations.push(`0592 ${x}`);
        rows[ROW_0592] = {
          status: "executed",
          recorded: true,
          voiceTested: false,
          keymap: { voiceHud: km.codes.voiceHud, voiceTalk: talkCode, source: km.source },
          before: { rootVisible: before.rootVisible, componentPresent: before.componentPresent, hasVoiceClient: before.hasVoiceClient, voice: before.voice, title: before.title, scopes: before.scopes, options: before.options, hintText: before.hintText },
          f6: { pressed: f6.ok, code: f6.code, expanded: afterF6.toggle.expanded, rootVisible: afterF6.rootVisible, panelVisible: afterF6.panel.visible, title: afterF6.title, scopes: afterF6.scopes, options: afterF6.options, voice: afterF6.voice, panelIds: afterF6.panelIds },
          capsLock: {
            code: talkCode, downOk, upOk,
            during: during ? { rootVisible: during.rootVisible, talking: during.voice?.talking === true, micGranted: during.voice?.micGranted === true, state: during.voice?.state ?? null, micError: during.voice?.micError ?? null, hintText: during.hintText, feedbackVisible: during.feedbackVisible, transmitVisible: during.transmitVisible, voice: during.voice } : null,
            after: { rootVisible: after.rootVisible, talking: after.voice?.talking === true, micGranted: after.voice?.micGranted === true, state: after.voice?.state ?? null, hintText: after.hintText },
            toasts: toasts.slice(-6),
          },
          limitations: limits,
          problems,
          sourceMap: "ui/voiceHud.ts:31,233-320；render/voice/index.ts:71-103（CapsLock=voiceTalk→ptt）；render/voice/client.ts:1027+ snapshot；main.ts:783 window.__voice；services/lobby/internal/service/social.go:793-833",
          visualEvidence: ["screenshot:01-voice-before.png", "screenshot:02-voice-f6.png", "screenshot:03-voice-capslock.png", "screenshot:04-voice-reviewed.png"],
        };
        addStep(testInfo, "0592 语音依赖GVoice未测单列", problems.length ? "failed" : "passed",
          `语音 HUD=${before.rootVisible ? "可见" : "隐藏"} F6 展开=${afterF6.toggle.expanded ?? "无"} 按住 ${talkCode}=${downOk ? "已发送" : "失败"} 期间状态=${snapDuring?.state ?? "无"} 说话=${snapDuring?.talking === true ? "是" : "否"} 提示=${during?.hintText || "无"} 语音结论=未测单列(不写通过) problems=${problems.join("；") || "无"}`);
      });

      await test.step("B 组 RN-1127-0593 设置中选择540P并观察HUD", async () => {
        if (!soloReady) {
          markRowFailed(testInfo, ROW_0593, "scene", `单机 motel 前置未就绪（${summary.setup.solo?.reason ?? summary.setup.solo?.stage ?? "unknown"}）`);
          return;
        }
        const km = keymapSolo ?? await readRuntimeKeymap(soloPage);
        const problems = [];
        const limits = [];
        await closeAllVisiblePanels(soloPage).catch(() => ({ ok: false }));
        await soloPage.bringToFront().catch(() => undefined);
        const barBefore = await readGraphicsBarState(soloPage);
        const selBefore = resSelectFromBar(barBefore);
        const originalCap = selBefore?.value ?? null;
        settingsRestore = { originalCap, restored: false };
        await shot(soloPage, testInfo, "05-settings-before.png", "打开设置前的顶栏与 HUD 基线");
        const open = await openSettingsByKey(soloPage, km, { timeoutMs: 4_000 });
        if (!open.ok) {
          markRowFailed(testInfo, ROW_0593, "input", `设置面板未打开（key=${open.code} reason=${open.reason ?? "unknown"}）`);
          return;
        }
        let st = await readSettingsPanelState(soloPage);
        if (st.activeTab !== "graphics") {
          const tab = await clickSettingsTab(soloPage, "graphics", { timeoutMs: 3_500 });
          if (!tab.ok) {
            const close = await closeAllVisiblePanels(soloPage).catch(() => ({ ok: false }));
            markRowFailed(testInfo, ROW_0593, "input", `设置「画面」页签未选中（${tab.reason ?? "unknown"}；面板关闭=${close.ok ? "成功" : "失败"}）`);
            return;
          }
          st = tab.state ?? await readSettingsPanelState(soloPage);
        }
        await shot(soloPage, testInfo, "06-settings-graphics.png", "设置-画面页（分辨率选项）");
        const resOpts = st.resCap?.options ?? [];
        const optionIds = resOpts.map((o) => o.id);
        const optionTexts = resOpts.map((o) => o.text);
        const selectedBefore = st.resCap?.selected ?? null;
        if (!resOpts.some((o) => o.id === "540p")) {
          const close = await closeAllVisiblePanels(soloPage).catch(() => ({ ok: false }));
          markRowFailed(testInfo, ROW_0593, "state", `分辨率上限选项不含 540P（视口 pc-mobile 时无 540p；实际选项=${optionIds.join("/") || "无"}；面板关闭=${close.ok ? "成功" : "失败"}）`);
          return;
        }
        for (const want of EXPECT_RES_OPTIONS) {
          if (!optionIds.includes(want)) limits.push(`分辨率选项缺少期望项 ${want}（实际=${optionIds.join("/")}；按视口/源码记录）`);
        }
        if (!resOpts.some((o) => o.id === "540p" && /540P/.test(String(o.text ?? "")))) problems.push(`540P 选项文案不符（实际=${(resOpts.find((o) => o.id === "540p") ?? {}).text ?? "无"}）`);
        const pick = await selectResolutionCap(soloPage, "540p", { timeoutMs: 4_000 });
        const stAfter = pick.state ?? await readSettingsPanelState(soloPage);
        if (!pick.ok) problems.push(`选择 540P 未生效（${pick.reason ?? "unknown"}；selected=${stAfter.resCap?.selected ?? "无"}）`);
        const resHit = await pollUntil(() => readGraphicsBarState(soloPage), (s) => Boolean(s?.barVisible && String(s.actualResolution ?? "").length > 0), { timeoutMs: 4_000, pollMs: 160, label: "res-actual", log: false });
        const barAfter = resHit.value ?? await readGraphicsBarState(soloPage);
        const selAfter = resSelectFromBar(barAfter);
        const hudLayout = await readHudLayoutState(soloPage);
        const afterHudVisible = hudLayout?.els?.hud?.visible === true;
        await shot(soloPage, testInfo, "07-settings-540p.png", "选择 540P 后的设置与 HUD");
        if (!barAfter.barVisible) problems.push("顶栏 .graphics-bar 在选择 540P 后不可见");
        if (!String(barAfter.actualResolution ?? "").length) problems.push("选择 540P 后未读到实际分辨率读数（.graphics-bar .build-tag 实际分辨率）");
        if (!afterHudVisible) problems.push("选择 540P 后 HUD 根节点不可见");
        if (selAfter && selAfter.value !== "540p") problems.push(`选择后顶栏分辨率上限 select=${selAfter.value}（期望 540p）`);
        // 恢复原分辨率上限（成对）
        let restore = { attempted: false, ok: null, selected: null, actualResolution: null };
        const restoreTarget = originalCap && originalCap !== "540p" ? originalCap : (optionIds.includes("2k") ? "2k" : optionIds.find((id) => id !== "540p") ?? null);
        if (restoreTarget) {
          const back = await selectResolutionCap(soloPage, restoreTarget, { timeoutMs: 4_000 });
          restore = { attempted: true, target: restoreTarget, ok: back.ok === true, selected: back.state?.resCap?.selected ?? null, actualResolution: (await readGraphicsBarState(soloPage)).actualResolution ?? null };
          settingsRestore.restored = back.ok === true && back.state?.resCap?.selected === restoreTarget;
          if (!restore.ok) problems.push(`恢复原分辨率上限 ${restoreTarget} 失败（${back.reason ?? "unknown"}）`);
        } else {
          restore = { attempted: false, reason: "no-original-cap" };
        }
        const closed = await closeAllVisiblePanels(soloPage, { maxTries: 8 });
        const afterClose = await readVisiblePanelIds(soloPage);
        if (!closed.ok || afterClose.length) problems.push(`关闭设置面板失败（残留=${(afterClose ?? []).join("/") || "无"}）`);
        limits.push("CSV 0593 说明：不据此声称移动端支持；当前 1440×810 桌面视口（非 pc-mobile-ui）下分辨率上限含 540P，本行仅记录桌面设置实测");
        limits.push("画质/分辨率仅在会话内存生效不落盘（ui-shared/prefs.ts:449 clearLegacyGraphicsStore）；已记录原值并在本行内点回原选项恢复");
        for (const x of limits) summary.limitations.push(`0593 ${x}`);
        rows[ROW_0593] = {
          status: "executed",
          settingsOpened: true,
          keymap: { settings: open.code, source: km.source },
          options: { ids: optionIds, texts: optionTexts, selectedBefore, labelsOk: optionTexts.some((t) => /540P/.test(t)) },
          selected: stAfter.resCap?.selected ?? null,
          selectOk: pick.ok === true,
          resolution: {
            before: { selected: originalCap, actual: barBefore.actualResolution ?? null, canvas: barBefore.canvas ?? null },
            after: { selected: selAfter?.value ?? null, actual: barAfter.actualResolution ?? null, canvas: barAfter.canvas ?? null, canvasRect: barAfter.canvas?.rect ?? null },
            hudVisibleAfter: afterHudVisible,
          },
          restore,
          closed: closed.ok === true && afterClose.length === 0,
          limitations: limits,
          problems,
          sourceMap: "ui/panels/settingsView.ts:60-77,265-290；ui-components/web/forms/segmented-control/index.ts:75-131；ui-shared/prefs.ts:29-37,449；ui/graphicsBar.ts:53-130；main.ts:463-468",
          visualEvidence: ["screenshot:05-settings-before.png", "screenshot:06-settings-graphics.png", "screenshot:07-settings-540p.png"],
        };
        addStep(testInfo, "0593 设置中选择540P并观察HUD", problems.length ? "failed" : "passed",
          `设置键=${open.code} 选项=${optionIds.join("/") || "无"} 选 540P=${pick.ok ? "成功" : "失败"} 选中=${stAfter.resCap?.selected ?? "无"} 实际分辨率=${barBefore.actualResolution ?? "无"}→${barAfter.actualResolution ?? "无"} 画布=${barAfter.canvas?.width ?? "无"}×${barAfter.canvas?.height ?? "无"} HUD=${afterHudVisible ? "可见" : "不可见"} 恢复=${restore.ok === true ? `成功(${restore.selected})` : (restore.attempted ? "失败" : "未执行")} problems=${problems.join("；") || "无"}`);
      });

      await test.step("C 组 RN-1127-0594 顶栏合并后的布局与操作表现", async () => {
        if (!soloReady || !onlineReady) {
          markRowFailed(testInfo, ROW_0594, "scene", `需要单机与联机两档均就绪（单机=${soloReady ? "就绪" : "未就绪"} 联机=${onlineReady ? "就绪" : "未就绪"}）`);
          return;
        }
        const problems = [];
        const limits = [];
        const kmS = keymapSolo ?? await readRuntimeKeymap(soloPage);
        const kmO = keymapOnline ?? await readRuntimeKeymap(page);
        const readMode = async (pg, label) => {
          await closeAllVisiblePanels(pg).catch(() => ({ ok: false }));
          await pg.bringToFront().catch(() => undefined);
          await pg.waitForTimeout(220);
          const bar = await readGraphicsBarState(pg);
          const hud = await readHudLayoutState(pg);
          return { label, bar, hud };
        };
        const soloView = await readMode(soloPage, "单机");
        await shot(soloPage, testInfo, "08-topbar-solo.png", "单机顶栏与 HUD 布局（合并后）");
        const onlineView = await readMode(page, "联机");
        await shot(page, testInfo, "09-topbar-online.png", "联机顶栏与 HUD 布局（合并后）");

        const summarizeMode = (name, view) => {
          const bar = view.bar ?? {};
          const hud = view.hud ?? {};
          const els = hud.els ?? {};
          const ov = hud.overlaps ?? {};
          if (!bar.barVisible || !bar.barRect || !(Number(bar.barRect.h) > 0)) problems.push(`${name}：顶栏 .graphics-bar 未可见或高度为 0（visible=${bar.barVisible} rect=${JSON.stringify(bar.barRect)}）`);
          if (bar.barHiddenAttr === true) problems.push(`${name}：顶栏 .graphics-bar 处于 hidden 属性`);
          if (!els.hud?.visible) problems.push(`${name}：HUD 根节点不可见`);
          if (!els.minimap?.present) problems.push(`${name}：小地图 [data-rn-component=minimap] 不存在`);
          if (!els.compass?.present) problems.push(`${name}：罗盘 [data-rn-component=compass] 不存在`);
          if (!(hud.utilityCount > 0)) problems.push(`${name}：HUD 工具入口（utility）数量为 0`);
          if (!bar.buildTag?.itemCount) problems.push(`${name}：顶栏 .build-tag 子项为空`);
          return {
            mode: name,
            bar: { visible: bar.barVisible, rect: bar.barRect ?? null, style: bar.barStyle ?? null, dockHeightVar: bar.dockHeightVar ?? null, uiRect: bar.uiRect ?? null, actualResolution: bar.actualResolution ?? null, backend: bar.backend ?? null, versionText: bar.versionText ?? "", selects: bar.buildTag?.selects ?? [], items: (bar.buildTag?.items ?? []).map((it) => ({ text: it.text, ariaLabel: it.ariaLabel ?? null, selectValue: it.selectValue ?? null, bolds: it.bolds ?? [] })) },
            gmDock: bar.gmDock ?? null,
            hud: {
              hud: els.hud ?? null, hudTr: els.hudTr ?? null, hudTc: els.hudTc ?? null, hudTl: els.hudTl ?? null, telemetrySlot: els.telemetrySlot ?? null,
              hudRm: els.hudRm ?? null, hudBr: els.hudBr ?? null, hudComms: els.hudComms ?? null,
              minimap: els.minimap ?? null, compass: els.compass ?? null, clock: els.clock ?? null, utility: els.utility ?? null,
              utilityItems: hud.utilityItems ?? [], utilityCount: hud.utilityCount ?? 0,
              overlaps: ov, gapBarHudTr: hud.gapBarHudTr ?? null,
              minimapLabel: hud.minimapLabel ?? "", compassLabel: hud.compassLabel ?? "",
            },
            keymap: name === "单机" ? kmS.codes : kmO.codes,
          };
        };
        const soloSum = summarizeMode("单机", soloView);
        const onlineSum = summarizeMode("联机", onlineView);
        for (const [name, sum] of [["单机", soloSum], ["联机", onlineSum]]) {
          const ov = sum.hud?.overlaps ?? {};
          const bits = [
            `顶栏高度=${sum.bar?.rect?.h ?? "无"}px(--game-dock-h=${sum.bar?.dockHeightVar ?? "无"})`,
            `#ui 顶=${sum.bar?.uiRect?.top ?? "无"}`,
            `小地图=${sum.hud?.minimap?.visible ? "可见" : "不可见"}(HUD 顶栏与它重叠=${ov.barVsMinimap?.overlap ? `是 ${ov.barVsMinimap.w}×${ov.barVsMinimap.h}` : "否"})`,
            `罗盘=${sum.hud?.compass?.visible ? "可见" : "不可见"}(HUD 顶栏与它重叠=${ov.barVsCompass?.overlap ? `是 ${ov.barVsCompass.w}×${ov.barVsCompass.h}` : "否"})`,
            `小地图与罗盘重叠=${ov.minimapVsCompass?.overlap ? "是" : "否"}`,
            `.hud-tr 与 .hud-tc 重叠=${ov.hudTrVsHudTc?.overlap ? "是" : "否"}`,
            `.hud-tr 与顶栏间距=${sum.hud?.gapBarHudTr ?? "无"}px`,
            `工具入口=${sum.hud?.utilityCount ?? 0}(${(sum.hud?.utilityItems ?? []).map((it) => `${it.id}:${it.key || it.label || it.title || "无键帽"}`).join("/") || "无"})`,
          ];
          limits.push(`${name}顶栏合并实测：${bits.join("；")}（记录型，不预判通过）`);
        }
        for (const x of limits) summary.limitations.push(`0594 ${x}`);
        rows[ROW_0594] = {
          status: "executed",
          recorded: true,
          solo: soloSum,
          online: onlineSum,
          observations: {
            barHeightVar: soloSum.bar.dockHeightVar,
            soloBarRect: soloSum.bar.rect,
            onlineBarRect: onlineSum.bar.rect,
            soloOverlaps: soloSum.hud.overlaps,
            onlineOverlaps: onlineSum.hud.overlaps,
            shortcuts: { onlineSelects: onlineSum.bar.selects, utilityItems: onlineSum.hud.utilityItems, keymap: { online: kmO.codes, solo: kmS.codes } },
          },
          limitations: limits,
          problems,
          sourceMap: "ui/graphicsBar.ts:53-130；main.ts:453-495；platform/pcHost.css:6-20,35-62,108；ui/hud.ts:145-196；ui/ui.css:196-246；ui-components/web/hud/minimap/index.ts:100-120；utility/index.ts:65-120",
          visualEvidence: ["screenshot:08-topbar-solo.png", "screenshot:09-topbar-online.png"],
        };
        addStep(testInfo, "0594 顶栏合并后的布局与操作表现", problems.length ? "failed" : "passed",
          `单机顶栏=${soloSum.bar.rect?.w ?? "无"}×${soloSum.bar.rect?.h ?? "无"} 高度变量=${soloSum.bar.dockHeightVar ?? "无"} 小地图/罗盘重叠=${soloSum.hud.overlaps?.minimapVsCompass?.overlap ? "是" : "否"} 工具入口=${soloSum.hud.utilityCount} 联机顶栏=${onlineSum.bar.rect?.w ?? "无"}×${onlineSum.bar.rect?.h ?? "无"} 小地图/罗盘重叠=${onlineSum.hud.overlaps?.minimapVsCompass?.overlap ? "是" : "否"} 工具入口=${onlineSum.hud.utilityCount} problems=${problems.join("；") || "无"}`);
      });
    } finally {
      try {
        if (soloPage && !soloPage.isClosed() && settingsRestore?.originalCap) {
          const stillOpen = (await readVisiblePanelIds(soloPage)).includes("settings");
          if (stillOpen) {
            const back = await selectResolutionCap(soloPage, settingsRestore.originalCap, { timeoutMs: 2_500 }).catch(() => ({ ok: false }));
            settingsRestore.restored = back.ok === true || settingsRestore.restored === true;
          }
          await closeAllVisiblePanels(soloPage).catch(() => ({ ok: false }));
          summary.cleanup.settingsRestore = { originalCap: settingsRestore.originalCap, restored: settingsRestore.restored === true };
        }
        if (soloPage && !soloPage.isClosed()) await closeAllVisiblePanels(soloPage).catch(() => ({ ok: false }));
        if (!page.isClosed()) {
          await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
          await shot(page, testInfo, "99-restored.png", "收尾：设置恢复并关闭面板（联机页）").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
        }
        await closeIsolated(soloContext).catch(() => undefined);
        summary.cleanup = { ...(summary.cleanup ?? {}), contextClosed: true, slot: SOLO_SLOT };
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (rows[ROW_0592]?.status === "executed") {
      expect(rows[ROW_0592].problems, `0592 语音未测单列问题：${(rows[ROW_0592].problems ?? []).join("；") || "无"}`).toEqual([]);
      expect(rows[ROW_0592].recorded, "0592 应记录语音 HUD 与 CapsLock 实际响应").toBe(true);
      expect(rows[ROW_0592].voiceTested, "0592 GVoice 未配置不得写语音通过（voiceTested 应为 false）").toBe(false);
    }
    if (rows[ROW_0593]?.status === "executed") {
      expect(rows[ROW_0593].problems, `0593 设置 540P 问题：${(rows[ROW_0593].problems ?? []).join("；") || "无"}`).toEqual([]);
      expect(rows[ROW_0593].selected ?? "", "0593 选择后分辨率上限应为 540p").toBe("540p");
      expect(String(rows[ROW_0593].resolution?.after?.actual ?? "").length > 0, "0593 选择 540P 后应读到实际分辨率").toBe(true);
      expect(rows[ROW_0593].resolution?.hudVisibleAfter ?? false, "0593 选择 540P 后 HUD 应仍可见").toBe(true);
    }
    if (rows[ROW_0594]?.status === "executed") {
      expect(rows[ROW_0594].problems, `0594 顶栏/布局问题：${(rows[ROW_0594].problems ?? []).join("；") || "无"}`).toEqual([]);
      expect(rows[ROW_0594].recorded, "0594 应记录单机与联机两档顶栏/HUD 布局").toBe(true);
      expect(Number(rows[ROW_0594].solo?.bar?.rect?.h ?? 0) > 0, "0594 单机顶栏高度应 >0").toBe(true);
      expect(Number(rows[ROW_0594].online?.bar?.rect?.h ?? 0) > 0, "0594 联机顶栏高度应 >0").toBe(true);
    }

    if (unmetRows.length) {
      addStep(testInfo, "Z 前置未满足汇总", "failed", `前置未满足： 存在未执行行（${unmetRows.map((r) => `${r.id}:${r.kind}:${r.reason}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]);
    expect(rows[ROW_0592]?.status ?? "", "0592 应实际执行").toBe("executed");
    expect(rows[ROW_0593]?.status ?? "", "0593 应实际执行").toBe("executed");
    expect(rows[ROW_0594]?.status ?? "", "0594 应实际执行").toBe("executed");
    expect(unmetRows, "三行业务均应执行（多行 spec 不允许跳过行冒充通过）").toEqual([]);
  });
});
