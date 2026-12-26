/**
 * ROW-438 RN-1127-0589~0591｜F6打开语音快捷HUD / 单机[打开帮派窗口且O打开邮件 / 表情轮盘与V键分别在单机联机生效
 * 一句话目的：联机 motel（lane 页）真实按 F6 记录语音快捷 HUD 是否打开及「语音/发言/收听」与三模式、再按 F6 的关闭表现；
 *            隔离单机档（?backend=local&slot=b09_438）进入火烈鸟礁，真实按 [ 记录实际（未绑定）后按运行期键位（默认 L）打开帮派窗口、
 *            读 gang-view（main 才断言四页签与冲突切换，gate/syncing 记 limitation）、按运行期键位（默认 O）打开邮件并记录；
 *            单机与联机分别按「.」记录实际、按运行期轮盘键（默认 G）打开表情轮盘并关闭；按 V 记录实际触发 ctl.melee（近战，无小队指令）；
 *            联机按鼠标中键触发 `party.ping`（战术标记）。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test / 双环境一次前置：联机 lane 页 initTestEnv(motel,{force:false})（仅只读面板/键位，不改资产/身份/任务）；
 *     单机隔离 incognito `openSoloGame(slot=b09_438)` + `soloTravelTo(motel)`（产品 travel.go，独立 slot，结束关闭 context）。
 *   - 源码口径（D:\codes\redname @ 47d35716ec，只读；旧 CSV 差异写 limitations，不放宽断言）：
 *       键位 `core/data/controls.ts:61,85,86,109,110,118,132`：melee=KeyV、emoteWheel=KeyG、pingMark=MouseMiddle(online)、
 *       menu.gang=KeyL（非 CSV 的 `[`）、menu.mail=KeyO、voiceTalk=CapsLock、VOICE_HUD_KEY=F6 保留；运行期以 localStorage `robrun.keymap.v1` 覆盖 + 默认（ui-shared/keymap.ts:11,170-220）。
 *       语音 `ui/voiceHud.ts:31,233-320`（visible=assign.enabled||voiceBanReason；F6 仅在 visible 且无面板时展开；OPTION_LABEL=关闭频道/队伍/队伍与附近）；
 *       `ui-components/web/hud/voice-hud/index.ts:119-275`（[data-rn-component=voice-hud] / toggle[aria-expanded] / option[data-mode]）；
 *       `render/voice/client.ts:1027+`（snapshot），`main.ts:783 window.__voice`；GVoice 未配置（lobby IssueVoiceTicket 返回 internal.dependency_unavailable）→ VOICE_OFF、HUD 隐藏 → 记录 limitation，不写语音通过。
 *       帮派 `ui/panels/gang.ts:248-268,285,379-388`（mode=syncing|gate|main，四页签仅 main）；单机新档 newGangState() 无玩家帮派（core/systems/gangs/businesses.ts:17-19）→ gate 模式。
 *       邮件 `ui/panels/mail.ts:350-374`；视图 `ui-components/web/social/mail-view/index.ts:100-198`。
 *       表情轮盘 `ui/panels/wheels.ts:581,778`；视图 `ui-components/web/navigation/radial-wheel/index.ts:204-274`。
 *       近战/标记 `render/input.ts:1174-1175,1235-1271`（V→ctl.melee；MouseMiddle→party.ping）；`core/world/combat.ts:784-842,897-905`（单机 punchChanged；平民/安全区 fireBlock 拦截）；
 *       `game/server/squadSocial.ts:44-70` + `gamesvr/room.ts:5280-5295`（服务端记录 ping 下发 partyMarkers）。
 *   - 只读探针：`installActProbe` 透传包装 g.act 记录调用名/参数（收尾还原）；`installPunchProbe` 订阅单机总线 punchChanged；不改产品状态。
 *   - 全部等待 pollUntil 产品状态（面板可见/aria 属性/轮盘/探针调用/关闭）；固定 sleep 仅按键防抖（≤600ms）与截图重试。
 *   - 硬断言只读产品运行态/DOM/探针；文案只记录；每行 problems 数组 + 末尾 toEqual([])；unmetRows 守卫；证据成对 >1KB。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：联机 lane 页 initTestEnv(motel,{force:false,ensureOnFoot:true}) 成功且 remote=true、locId=motel；closeIntro；closeAllVisiblePanels；ensureInput ok（失败 → 联机不可用：0589 与 0591 scene/input skip）
 *            单机 openSoloGame(slot=b09_438) 成功 + soloTravelTo(motel) 成功且 remote=false、locId=motel；closeAllVisiblePanels；bringToFront（失败 → 单机不可用：0590 与 0591 scene skip）
 *      动作：只读记录运行态；截 00-env-online.png / 00-env-solo.png
 *      断言：两环境态核对（不满足则对应行 skip，不整链伪造）
 *      证据：00-env-online.png、00-env-solo.png
 *   A 组 RN-1127-0589 F6打开语音快捷HUD（联机 motel）
 *      前置：联机可用；closeAllVisiblePanels 清空面板（否则 input skip）；读运行期 keymap（voiceHud=F6 固定）
 *      动作：读语音 HUD 基线 → 截 01-voice-before.png → 真实按 F6 → poll 展开/超时 1.5s → 读状态 → 截 02-voice-f6.png
 *            → 再按 F6 → poll 收起/超时 1.5s → 读状态 → 截 03-voice-f6-again.png
 *      断言：HUD 可见时：首次 F6 aria-expanded=true、title 含「语音」、scopes 含「发言/收听」、options 三模式文案；
 *            二次 F6 aria-expanded=false；HUD 隐藏时：记录 snapshot（assignEnabled 等）且 F6 无展开（无意外面板）、写 GVoice 未测 limitation；problems=[]
 *      证据：01-voice-before.png、02-voice-f6.png、03-voice-f6-again.png
 *   B 组 RN-1127-0590 单机[打开帮派窗口且O打开邮件（单机 motel）
 *      前置：单机可用；closeAllVisiblePanels；读运行期 keymap（menu.gang/menu.mail）
 *      动作：真实按 BracketLeft（CSV「[」）→ 600ms → 读可见面板（记录实际）→ 真实按运行期帮派键（默认 KeyL）→ poll 帮派面板可见 ≤4s → 读 gang-view → 截 04-gang-open.png
 *            → main 时真实点击「冲突」页签 → poll aria-selected=true → 读 → 截 05-gang-detail.png；非 main 时截 05-gang-detail.png（gate/syncing）
 *            → closeAllVisiblePanels → 校验无面板 → 截 06-gang-closed.png → 真实按运行期邮件键（默认 KeyO）→ poll 邮件面板可见 ≤4s → 读 mail-view → 截 07-mail-open.png
 *            → closeAllVisiblePanels → 校验关闭
 *      断言：帮派面板与 gang-view 可见（运行期键位打开）；main 时四页签恰为 帮派/冲突/生意控制/成员 且冲突选中；gate/syncing 时记录模式与 limitation；
 *            邮件面板与 mail-view 可见并记录列表/空态；两次关闭后无残留面板；problems=[]
 *      证据：04-gang-open.png、05-gang-detail.png、06-gang-closed.png、07-mail-open.png
 *   C 组 RN-1127-0591 表情轮盘与V键分别在单机联机生效（单机 + 联机）
 *      前置：单机与联机均可用（任一不可用 → scene skip）；closeAllVisiblePanels；读运行期 keymap（emoteWheel/melee/pingMark）
 *      动作（单机）：真实按 Period（CSV「.」）→ 600ms → 读轮盘（记录实际）→ 真实按运行期轮盘键（默认 KeyG）→ poll emoteWheel 面板+轮盘可见 ≤3.5s → 读轮盘 → 截 08-emote-solo.png
 *            → Escape 关闭并轮询 → 安装 act/punch 探针 → 真实按 V → poll 探针 ≤2.5s → 截 09-v-solo.png → 卸载探针
 *      动作（联机）：真实按 Period → 600ms → 读轮盘（记录实际）→ 真实按运行期轮盘键 → poll 轮盘可见 → 读 → 截 10-emote-online.png → Escape 关闭
 *            → 安装 act 探针 → 真实按 V → poll 探针 ctl.melee ≤2s → 读探针
 *            → 探测 `view.tacticalPingPoint`（必要时只读 setup 调 pitch 向下 -0.5/-0.9/-1.2）→ 读场景名牌标签 → 真实按中键 → poll party.ping 探针 ≤2.5s
 *            → 再读标签 → 截 11-ping-online.png → 卸载探针
 *      断言：单机/联机运行期轮盘键打开 emoteWheel 轮盘（radial-wheel 可见、扇区>0）；按「.」实际结果记录；单机 V 捕获 ctl.melee（及 punchChanged 事件或 fireBlock 记录）；
 *            联机 V 捕获 ctl.melee；联机中键捕获 party.ping（含 x/y/z/kind/label）；limitations 写明 [. / V / 战术标记 键位口径；problems=[]
 *      证据：08-emote-solo.png、09-v-solo.png、10-emote-online.png、11-ping-online.png
 *   Z 收尾（finally 必跑）
 *      动作：卸载探针（若残留）→ closeAllVisiblePanels（单机/联机）→ 截 99-restored.png（联机页）→ closeIsolated(单机 context) → attach/save
 *      断言：badShots=[]；三行 executed；各行 problems=[]；0589 recorded=true；0590 gangOpened/mailOpened=true；0591 emoteSolo/emoteOnline/vSolo/vOnline/ping 捕获=true；unmetRows=[]
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限链前置失败）：
 *   - scene：initTestEnv(motel) 失败或非联机 motel；openSoloGame/soloTravelTo(motel) 失败或非单机 motel；0591 任一环境不可用
 *   - state：联机/单机态核对失败（remote/locId 不符）
 *   - inventory：无
 *   - input：ensureInput 失败；运行期键位未绑定或面板/轮盘未打开（记 problems 暴露，不伪造）
 *
 * 资源预算：无一次性世界资源；不改背包/现金/银行/身份/任务；单机 slot=b09_438 隔离并关闭 context；探针只读透传并收尾还原。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env-online.png、00-env-solo.png、01-voice-before.png、02-voice-f6.png、03-voice-f6-again.png、04-gang-open.png、05-gang-detail.png、
 *   06-gang-closed.png、07-mail-open.png、08-emote-solo.png、09-v-solo.png、10-emote-online.png、11-ping-online.png、99-restored.png
 *
 * 断言顺序：边执行边截图/落盘 → finally 收尾 → unmetRows 非空 跳过用例 → 已执行行硬断言（recorded/problems/捕获标记）→ 截图完整性 → unmetRows===[]。
 * 预期耗时：2–4 分钟（联机 motel 10–30s + 单机 context/出发 15–40s + travel motel 5–15s + 交互/截图 20–35s；test.setTimeout 420s）。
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
  readRuntimeKeymap, pressCode, readVoiceHudState, readGangPanelState, clickGangTab, readMailPanelState,
  readEmoteWheelState, installActProbe, readActProbe, uninstallActProbe, installPunchProbe, readPunchProbe,
  uninstallPunchProbe, probeTacticalPingAim, setViewPitch, readSceneLabels,
} from "../flows/b09-dev-b09-13.mjs";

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

const CASE_ID = "ROW-438";
const ROW_0589 = "RN-1127-0589";
const ROW_0590 = "RN-1127-0590";
const ROW_0591 = "RN-1127-0591";
const SOLO_SLOT = "b09_438";
const GANG_TABS = ["帮派", "冲突", "生意控制", "成员"];

const steps = [];
const shots = [];
const unmetRows = [];
const rows = { [ROW_0589]: { status: "pending" }, [ROW_0590]: { status: "pending" }, [ROW_0591]: { status: "pending" } };
const summary = { wi: "DEV-B09-13", caseId: CASE_ID, rows, observed: {}, setup: {}, cleanup: {}, limitations: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: "RN-1127-0589~0591",
      name: "RN-1127-0589~0591｜F6打开语音快捷HUD / 单机[打开帮派窗口且O打开邮件 / 表情轮盘与V键分别在单机联机生效",
      module: "存档与联机", wi: "DEV-B09-13",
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
  for (const id of [ROW_0589, ROW_0590, ROW_0591]) if (!unmetRows.some((r) => r.id === id)) markRowFailed(testInfo, id, kind, reason);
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

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-438｜HUD聊天ESC菜单与语音快捷", () => {
  test("RN-1127-0589~0591｜F6打开语音快捷HUD / 单机[打开帮派窗口且O打开邮件 / 表情轮盘与V键分别在单机联机生效", async ({ game }, testInfo) => {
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
    let probeInstalledOnline = false;
    let probeInstalledSolo = false;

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
        addStep(testInfo, "S0a 联机 motel 前置", "passed", `场景=${st.locId} 联机=${st.remote ? "是" : "否"} 身份=${st.pIdentity ?? "无"} 键位 voiceHud=${keymapOnline.codes.voiceHud} emoteWheel=${keymapOnline.codes.emoteWheel} melee=${keymapOnline.codes.melee} pingMark=${keymapOnline.codes.pingMark}`);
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
        addStep(testInfo, "S0b 隔离单机档进入火烈鸟礁", "passed", `URL=${solo.url} 单机=${st.remote ? "否" : "是"} 场景=${st.locId} 身份=${st.pIdentity ?? "无"} 键位 menu.gang=${keymapSolo.codes["menu.gang"]} menu.mail=${keymapSolo.codes["menu.mail"]} emoteWheel=${keymapSolo.codes.emoteWheel} melee=${keymapSolo.codes.melee}`);
      });

      await test.step("A 组 RN-1127-0589 F6打开语音快捷HUD", async () => {
        if (!onlineReady) {
          markRowFailed(testInfo, ROW_0589, "scene", `联机 motel 前置未就绪（${summary.setup.online?.reason ?? summary.setup.online?.stage ?? "unknown"}）`);
          return;
        }
        const clean = await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        if (!clean.ok) {
          markRowFailed(testInfo, ROW_0589, "input", `起始面板未清空（残留=${(clean.panelIds ?? []).join("/") || "无"}）`);
          return;
        }
        const km = keymapOnline ?? await readRuntimeKeymap(page);
        const before = await readVoiceHudState(page);
        await shot(page, testInfo, "01-voice-before.png", "按 F6 前的语音快捷 HUD 基线");
        const press1 = await pressCode(page, km.codes.voiceHud || "F6");
        const hit1 = await pollUntil(() => readVoiceHudState(page), (s) => Boolean(s?.rootVisible && s?.toggle?.expanded === "true"), { timeoutMs: 1_500, pollMs: 140, label: "voice-f6-open", log: false });
        const s1 = hit1.value ?? await readVoiceHudState(page);
        await shot(page, testInfo, "02-voice-f6.png", "第一次按 F6 后的语音快捷 HUD");
        const press2 = await pressCode(page, km.codes.voiceHud || "F6");
        const hit2 = await pollUntil(() => readVoiceHudState(page), (s) => Boolean(s?.rootVisible && s?.toggle?.expanded === "false"), { timeoutMs: 1_500, pollMs: 140, label: "voice-f6-close", log: false });
        const s2 = hit2.value ?? await readVoiceHudState(page);
        await shot(page, testInfo, "03-voice-f6-again.png", "再次按 F6 后的语音快捷 HUD");

        const problems = [];
        const limits = [];
        const optionTexts = [...new Set((s1.options ?? []).map((o) => o.text).filter(Boolean))];
        const scopeLabels = [...new Set((s1.scopes ?? []).map((x) => x.label).filter(Boolean))];
        const mode = before.rootVisible === true ? "visible-toggled" : "hidden-unavailable";
        if (before.componentPresent !== true && before.hasVoiceClient !== true) {
          problems.push("语音 HUD 组件与 window.__voice 均不可读");
        }
        if (mode === "visible-toggled") {
          if (s1.toggle.expanded !== "true") problems.push(`HUD 可见但首次按 F6 未展开（aria-expanded=${s1.toggle.expanded ?? "无"}）`);
          if (!/语音/.test(String(s1.title ?? ""))) problems.push(`语音 HUD 标题未含「语音」（实际=${s1.title || "空"}）`);
          if (!scopeLabels.some((x) => /发言/.test(x)) || !scopeLabels.some((x) => /收听/.test(x))) problems.push(`语音 HUD 未同时显示「发言/收听」（scopes=${scopeLabels.join("/") || "无"}）`);
          for (const want of ["关闭频道", "队伍", "队伍与附近"]) {
            if (!optionTexts.some((t) => t === want)) problems.push(`语音模式选项缺少「${want}」（实际=${optionTexts.join("/") || "无"}）`);
          }
          if (s2.toggle.expanded === "true") problems.push("再次按 F6 后语音 HUD 仍处于展开态（未收起）");
        } else {
          const v = before.voice ?? s1.voice ?? s2.voice ?? null;
          if (v && v.assignEnabled === true) problems.push("语音已分配（assign.enabled=true）但语音 HUD 根节点隐藏");
          if (s1.rootVisible === true || s2.rootVisible === true) problems.push("按 F6 后语音 HUD 意外变为可见（基线为隐藏）");
          const unexpectedPanels = [...new Set([...(s1.panelIds ?? []), ...(s2.panelIds ?? [])])].filter((id) => id !== "chat");
          if (unexpectedPanels.length) problems.push(`按 F6 意外打开了面板：${unexpectedPanels.join("/")}`);
          limits.push("语音依赖 GVoice：当前环境语音 HUD 隐藏（assign.enabled=false 或不可用；ui/voiceHud.ts:233-320；lobby voice.ticket 未配凭据返回 internal.dependency_unavailable）→ F6 无展开响应；GVoice 音频通路未测，不写语音通过");
        }
        limits.push("GVoice 音频通路另记未测：本行只记录语音快捷 HUD 的显示/展开表现，不断言真实语音通话/采集通路");
        for (const x of limits) summary.limitations.push(`0589 ${x}`);
        rows[ROW_0589] = {
          status: "executed",
          recorded: true,
          voiceTested: false,
          mode,
          keymap: { voiceHud: km.codes.voiceHud, source: km.source },
          before: { componentPresent: before.componentPresent, rootVisible: before.rootVisible, hasVoiceClient: before.hasVoiceClient, voice: before.voice, title: before.title, scopes: before.scopes, options: before.options, hintText: before.hintText },
          afterF6: { pressed: press1.ok, code: press1.code, expanded: s1.toggle.expanded, rootVisible: s1.rootVisible, panelVisible: s1.panel.visible, title: s1.title, scopes: s1.scopes, options: s1.options, controls: s1.controls, hintText: s1.hintText, voice: s1.voice, panelIds: s1.panelIds },
          afterF6Again: { pressed: press2.ok, code: press2.code, expanded: s2.toggle.expanded, rootVisible: s2.rootVisible, panelVisible: s2.panel.visible, panelIds: s2.panelIds },
          optionTexts, scopeLabels,
          limitations: limits,
          problems,
          sourceMap: "ui/voiceHud.ts:31,233-320；ui-components/web/hud/voice-hud/index.ts:119-275；render/voice/client.ts:1027+；main.ts:783 window.__voice；core/data/controls.ts:132 VOICE_HUD_KEY=F6",
          visualEvidence: ["screenshot:01-voice-before.png", "screenshot:02-voice-f6.png", "screenshot:03-voice-f6-again.png"],
        };
        addStep(testInfo, "0589 F6打开语音快捷HUD", problems.length ? "failed" : "passed",
          `语音 HUD 基线=${before.rootVisible ? "可见" : "隐藏"} 模式=${mode === "visible-toggled" ? "展开并收起" : "隐藏不可用"} 首次 F6 展开=${s1.toggle.expanded ?? "无"} 二次 F6 展开=${s2.toggle.expanded ?? "无"} 标题=${s1.title || "无"} 范围=${scopeLabels.join("/") || "无"} 选项=${optionTexts.join("/") || "无"} 语音通路=未测 problems=${problems.join("；") || "无"}`);
      });

      await test.step("B 组 RN-1127-0590 单机[打开帮派窗口且O打开邮件", async () => {
        if (!soloReady) {
          markRowFailed(testInfo, ROW_0590, "scene", `单机 motel 前置未就绪（${summary.setup.solo?.reason ?? summary.setup.solo?.stage ?? "unknown"}）`);
          return;
        }
        const km = keymapSolo ?? await readRuntimeKeymap(soloPage);
        const problems = [];
        const limits = [];
        await closeAllVisiblePanels(soloPage).catch(() => ({ ok: false }));
        await soloPage.bringToFront().catch(() => undefined);

        // 1) CSV 写的「[」实际表现
        const csvPress = await pressCode(soloPage, "BracketLeft", { settleMs: 600 });
        const afterCsvPanels = await readVisiblePanelIds(soloPage);
        const csvOpenedGang = afterCsvPanels.includes("gang");
        if (csvOpenedGang) await closeAllVisiblePanels(soloPage).catch(() => ({ ok: false }));
        limits.push(`CSV 写「[」打开帮派：当前源码 menu.gang 默认 ${KEY_NOTE_GANG(km)}（core/data/controls.ts:109），按 [ 实测${csvOpenedGang ? "打开" : "未打开任何面板"}`);

        // 2) 运行期帮派键打开帮派窗口
        const gangCode = km.codes["menu.gang"];
        const gangPress = await pressCode(soloPage, gangCode);
        let gang = { panelVisible: false, viewPresent: false, mode: "unknown", tabs: [], visibleTabs: [], panelIds: [] };
        if (gangPress.ok) {
          const hit = await pollUntil(() => readGangPanelState(soloPage), (s) => Boolean(s?.panelVisible), { timeoutMs: 4_000, pollMs: 150, label: "gang-open", log: false });
          gang = hit.value ?? await readGangPanelState(soloPage);
        }
        await shot(soloPage, testInfo, "04-gang-open.png", "单机帮派窗口（运行期键位打开）");
        let conflictSwitch = null;
        if (!gangPress.ok) problems.push(`运行期帮派键 ${gangCode} 按键失败（${gangPress.reason ?? "unknown"}）`);
        if (gang.panelVisible !== true || gang.viewPresent !== true) {
          problems.push(`按运行期帮派键 ${gangCode} 未打开帮派窗口（panel=${gang.panelVisible} view=${gang.viewPresent} panels=${(gang.panelIds ?? []).join("/") || "无"}）`);
          await shot(soloPage, testInfo, "05-gang-detail.png", "帮派窗口未打开现场");
        } else if (gang.mode === "main") {
          const labels = (gang.visibleTabs ?? []).map((t) => t.label);
          for (const want of GANG_TABS) {
            if (!labels.includes(want)) problems.push(`帮派窗口缺少页签「${want}」（实际=${labels.join("/") || "无"}）`);
          }
          conflictSwitch = await clickGangTab(soloPage, "conflicts");
          if (!conflictSwitch.ok) problems.push(`切换「冲突」页签失败（${conflictSwitch.reason ?? "unknown"}）`);
          await shot(soloPage, testInfo, "05-gang-detail.png", "帮派窗口「冲突」页签切换后");
        } else if (gang.mode === "gate") {
          await shot(soloPage, testInfo, "05-gang-detail.png", "单机帮派窗口未入帮选项牌（gate 模式）");
          if (!String(gang.gate?.text ?? "").length) problems.push("帮派窗口 gate 模式无可见文案");
          limits.push(`帮派四页签：单机新档未入帮（playerGang 未定义）→ gang-view 为 gate 模式（未入帮选项牌），四页签仅在已入帮 main 模式渲染（ui/panels/gang.ts:248-268；ui-components/web/gang-land/gang-view/index.ts:127-140）；按源码记录实际模式，不伪造四页签`);
        } else if (gang.mode === "syncing") {
          await shot(soloPage, testInfo, "05-gang-detail.png", "单机帮派窗口同步中（syncing 模式）");
          limits.push(`帮派四页签：单机帮派窗口处于 syncing 模式（仅显示「${gang.syncing?.text || "正在同步帮派信息"}」；ui/panels/gang.ts:248-268），四页签未渲染；按源码记录实际模式`);
        } else {
          await shot(soloPage, testInfo, "05-gang-detail.png", "帮派窗口模式无法识别现场");
          problems.push(`帮派窗口已打开但视图模式无法识别（syncing/gate/main 均不可见；body=${String(gang.bodyText ?? "").slice(0, 60) || "空"}）`);
        }
        const gangClose = await closeAllVisiblePanels(soloPage, { maxTries: 8 });
        const afterGangClosePanels = await readVisiblePanelIds(soloPage);
        if (!gangClose.ok || afterGangClosePanels.length) problems.push(`关闭帮派窗口失败（残留=${(afterGangClosePanels ?? []).join("/") || "无"}）`);
        await shot(soloPage, testInfo, "06-gang-closed.png", "关闭帮派窗口后");

        // 3) 运行期邮件键打开邮件
        const mailCode = km.codes["menu.mail"];
        const mailPress = await pressCode(soloPage, mailCode);
        let mail = { panelVisible: false, viewPresent: false, rows: [], rowCount: 0, panelIds: [] };
        if (mailPress.ok) {
          const mhit = await pollUntil(() => readMailPanelState(soloPage), (s) => Boolean(s?.panelVisible), { timeoutMs: 4_000, pollMs: 150, label: "mail-open", log: false });
          mail = mhit.value ?? await readMailPanelState(soloPage);
        }
        await shot(soloPage, testInfo, "07-mail-open.png", "单机邮件窗口（运行期键位打开）");
        if (!mailPress.ok) problems.push(`运行期邮件键 ${mailCode} 按键失败（${mailPress.reason ?? "unknown"}）`);
        if (mail.panelVisible !== true || mail.viewPresent !== true) {
          problems.push(`按运行期邮件键 ${mailCode} 未打开邮件窗口（panel=${mail.panelVisible} view=${mail.viewPresent} panels=${(mail.panelIds ?? []).join("/") || "无"}）`);
        }
        const mailClose = await closeAllVisiblePanels(soloPage, { maxTries: 8 });
        const afterMailClose = await readVisiblePanelIds(soloPage);
        if (!mailClose.ok || afterMailClose.length) problems.push(`关闭邮件窗口失败（残留=${(afterMailClose ?? []).join("/") || "无"}）`);

        for (const x of limits) summary.limitations.push(`0590 ${x}`);
        rows[ROW_0590] = {
          status: "executed",
          gangOpened: Boolean(gang.panelVisible && gang.viewPresent),
          mailOpened: Boolean(mail.panelVisible && mail.viewPresent),
          keymap: { gang: gangCode, mail: mailCode, source: km.source },
          csvKey: { code: "BracketLeft", pressOk: csvPress.ok, openedGang: csvOpenedGang, panelsAfter: afterCsvPanels },
          gang: { pressOk: gangPress.ok, mode: gang.mode, panelVisible: gang.panelVisible, viewPresent: gang.viewPresent, tabs: gang.visibleTabs ?? [], conflictSwitch: conflictSwitch ? { ok: conflictSwitch.ok, selected: (conflictSwitch.state?.tabs ?? []).find((t) => t.id === "conflicts")?.selected === true } : null, gateText: (gang.gate?.text ?? "").slice(0, 120), syncingText: gang.syncing?.text ?? "", closeOk: gangClose.ok, panelsAfterClose: afterGangClosePanels },
          mail: { pressOk: mailPress.ok, panelVisible: mail.panelVisible, viewPresent: mail.viewPresent, listHeading: mail.listHeading ?? "", listCount: mail.listCount ?? "", rowCount: mail.rowCount ?? 0, rows: mail.rows ?? [], emptyVisible: mail.emptyVisible === true, emptyText: mail.emptyText ?? "", walletText: mail.walletText ?? "", closeOk: mailClose.ok, panelsAfterClose: afterMailClose },
          limitations: limits,
          problems,
          sourceMap: "ui/panels/gang.ts:248-390；ui-components/web/gang-land/gang-view/index.ts:88-199；ui/panels/mail.ts:350-374；ui-components/web/social/mail-view/index.ts:100-198；core/data/controls.ts:109-110；ui-shared/keymap.ts:11,170-220",
          visualEvidence: ["screenshot:04-gang-open.png", "screenshot:05-gang-detail.png", "screenshot:06-gang-closed.png", "screenshot:07-mail-open.png"],
        };
        addStep(testInfo, "0590 单机帮派窗口与邮件", problems.length ? "failed" : "passed",
          `帮派键=${gangCode} 帮派窗口=${gang.panelVisible && gang.viewPresent ? "已打开" : "未打开"} 模式=${gang.mode} 页签=${(gang.visibleTabs ?? []).map((t) => t.label).join("/") || "无"} 冲突切换=${conflictSwitch ? (conflictSwitch.ok ? "成功" : "失败") : "未执行"} 邮件键=${mailCode} 邮件窗口=${mail.panelVisible && mail.viewPresent ? "已打开" : "未打开"} 邮件条数=${mail.rowCount ?? 0} 空态=${mail.emptyVisible ? (mail.emptyText || "可见") : "否"} CSV 键 [ 结果=${csvOpenedGang ? "打开" : "未打开"} problems=${problems.join("；") || "无"}`);
      });

      await test.step("C 组 RN-1127-0591 表情轮盘与V键分别在单机联机生效", async () => {
        if (!soloReady || !onlineReady) {
          markRowFailed(testInfo, ROW_0591, "scene", `需要单机与联机两档均就绪（单机=${soloReady ? "就绪" : "未就绪"} 联机=${onlineReady ? "就绪" : "未就绪"}）`);
          return;
        }
        const kmS = keymapSolo ?? await readRuntimeKeymap(soloPage);
        const kmO = keymapOnline ?? await readRuntimeKeymap(page);
        const problems = [];
        const limits = [];
        const emoteCode = kmS.codes.emoteWheel || "KeyG";
        const meleeCode = kmS.codes.melee || "KeyV";
        const pingCode = kmO.codes.pingMark || "MouseMiddle";

        // ── 单机：CSV「.」→ 运行期轮盘键 ──
        await closeAllVisiblePanels(soloPage).catch(() => ({ ok: false }));
        await soloPage.bringToFront().catch(() => undefined);
        const csvDotSolo = await pressCode(soloPage, "Period", { settleMs: 600 });
        const dotSoloState = await readEmoteWheelState(soloPage);
        const csvDotSoloOpened = dotSoloState.panelVisible === true;
        if (csvDotSoloOpened) await closeAllVisiblePanels(soloPage).catch(() => ({ ok: false }));
        const emotePressS = await pressCode(soloPage, emoteCode);
        let emoteSolo = { panelVisible: false, wheelPresent: false, sectorCount: 0, labels: [], digits: [], tabs: [], panelIds: [] };
        if (emotePressS.ok) {
          const ehit = await pollUntil(() => readEmoteWheelState(soloPage), (s) => Boolean(s?.panelVisible && s?.wheelPresent), { timeoutMs: 3_500, pollMs: 140, label: "emote-solo-open", log: false });
          emoteSolo = ehit.value ?? await readEmoteWheelState(soloPage);
        }
        await shot(soloPage, testInfo, "08-emote-solo.png", "单机表情轮盘（运行期键位打开）");
        if (!emotePressS.ok) problems.push(`单机运行期轮盘键 ${emoteCode} 按键失败（${emotePressS.reason ?? "unknown"}）`);
        if (emoteSolo.panelVisible !== true || emoteSolo.wheelPresent !== true) problems.push(`单机按 ${emoteCode} 未打开表情轮盘（panel=${emoteSolo.panelVisible} wheel=${emoteSolo.wheelPresent} panels=${(emoteSolo.panelIds ?? []).join("/") || "无"}）`);
        else if (!(emoteSolo.sectorCount > 0)) problems.push(`单机表情轮盘无扇区（sectorCount=${emoteSolo.sectorCount}）`);
        await soloPage.keyboard.press("Escape").catch(() => undefined);
        const closeHitS = await pollUntil(() => readEmoteWheelState(soloPage), (s) => Boolean(s?.panelVisible !== true), { timeoutMs: 2_500, pollMs: 140, label: "emote-solo-close", log: false });
        if (!closeHitS.ok) problems.push("单机表情轮盘按 Esc 未关闭");

        // ── 单机 V ──
        await closeAllVisiblePanels(soloPage).catch(() => ({ ok: false }));
        const actProbeS = await installActProbe(soloPage);
        probeInstalledSolo = actProbeS.ok === true;
        const punchProbeS = await installPunchProbe(soloPage);
        const vPressS = await pressCode(soloPage, meleeCode);
        let vActCalls = [];
        let vPunchEvents = [];
        if (vPressS.ok) {
          const ahit = await pollUntil(() => readActProbe(soloPage, "ctl.melee"), (r) => (r?.calls ?? []).length > 0, { timeoutMs: 2_200, pollMs: 120, label: "v-solo-act", log: false });
          vActCalls = (ahit.value ?? await readActProbe(soloPage, "ctl.melee")).calls ?? [];
          const phit = await pollUntil(() => readPunchProbe(soloPage), (r) => (r?.events ?? []).length > 0, { timeoutMs: 2_200, pollMs: 120, label: "v-solo-punch", log: false });
          vPunchEvents = (phit.value ?? await readPunchProbe(soloPage)).events ?? [];
        }
        const stateS = await readSoloState(soloPage);
        await shot(soloPage, testInfo, "09-v-solo.png", "单机按 V 后（近战命令探针/描拳事件）");
        if (probeInstalledSolo) await uninstallActProbe(soloPage).catch(() => ({ ok: false }));
        await uninstallPunchProbe(soloPage).catch(() => ({ ok: false }));
        probeInstalledSolo = false;
        if (!vPressS.ok) problems.push(`单机按 ${meleeCode} 按键失败（${vPressS.reason ?? "unknown"}）`);
        else if (vActCalls.length === 0) problems.push(`单机按 ${meleeCode} 未触发 ctl.melee 命令（源码 render/input.ts:1174）`);
        const vSolo = {
          code: meleeCode, actCaptured: vActCalls.length > 0, actCalls: vActCalls.slice(-2),
          punchEvents: vPunchEvents.slice(-4), punchProbeInstalled: punchProbeS.ok === true,
          identity: stateS.pIdentity ?? null,
          note: vPunchEvents.length > 0 ? "V 触发近战并收到单机 punchChanged 事件（并非小队指令）" : `V 触发 ctl.melee 命令；未收到 punchChanged（身份=${stateS.pIdentity ?? "无"}；fireBlock 平民/安全区等会拦截实际出拳，core/world/combat.ts:836,1315-1330）`,
        };
        limits.push("CSV 写单机「.」打开表情轮盘 / V 触发小队指令：当前源码 emoteWheel 默认 KeyG（core/data/controls.ts:85；wheels.ts:17 旧注释 Period 已过期），V=melee 近战（controls.ts:61），不存在「V 触发小队指令」；按运行期键位实测并记录 [.] 实际结果");

        // ── 联机：CSV「.」→ 运行期轮盘键 ──
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        await page.bringToFront().catch(() => undefined);
        const csvDotOnline = await pressCode(page, "Period", { settleMs: 600 });
        const dotOnlineState = await readEmoteWheelState(page);
        const csvDotOnlineOpened = dotOnlineState.panelVisible === true;
        if (csvDotOnlineOpened) await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const emotePressO = await pressCode(page, emoteCode);
        let emoteOnline = { panelVisible: false, wheelPresent: false, sectorCount: 0, labels: [], digits: [], tabs: [], panelIds: [] };
        if (emotePressO.ok) {
          const oehit = await pollUntil(() => readEmoteWheelState(page), (s) => Boolean(s?.panelVisible && s?.wheelPresent), { timeoutMs: 3_500, pollMs: 140, label: "emote-online-open", log: false });
          emoteOnline = oehit.value ?? await readEmoteWheelState(page);
        }
        await shot(page, testInfo, "10-emote-online.png", "联机表情轮盘（运行期键位打开）");
        if (!emotePressO.ok) problems.push(`联机运行期轮盘键 ${emoteCode} 按键失败（${emotePressO.reason ?? "unknown"}）`);
        if (emoteOnline.panelVisible !== true || emoteOnline.wheelPresent !== true) problems.push(`联机按 ${emoteCode} 未打开表情轮盘（panel=${emoteOnline.panelVisible} wheel=${emoteOnline.wheelPresent} panels=${(emoteOnline.panelIds ?? []).join("/") || "无"}）`);
        else if (!(emoteOnline.sectorCount > 0)) problems.push(`联机表情轮盘无扇区（sectorCount=${emoteOnline.sectorCount}）`);
        await page.keyboard.press("Escape").catch(() => undefined);
        const closeHitO = await pollUntil(() => readEmoteWheelState(page), (s) => Boolean(s?.panelVisible !== true), { timeoutMs: 2_500, pollMs: 140, label: "emote-online-close", log: false });
        if (!closeHitO.ok) problems.push("联机表情轮盘按 Esc 未关闭");

        // ── 联机 V（近战）与中键（战术标记） ──
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const actProbeO = await installActProbe(page);
        probeInstalledOnline = actProbeO.ok === true;
        const vPressO = await pressCode(page, meleeCode);
        let vOnlineCalls = [];
        if (vPressO.ok) {
          const aohit = await pollUntil(() => readActProbe(page, "ctl.melee"), (r) => (r?.calls ?? []).length > 0, { timeoutMs: 2_200, pollMs: 120, label: "v-online-act", log: false });
          vOnlineCalls = (aohit.value ?? await readActProbe(page, "ctl.melee")).calls ?? [];
        }
        if (!vPressO.ok) problems.push(`联机按 ${meleeCode} 按键失败（${vPressO.reason ?? "unknown"}）`);
        else if (vOnlineCalls.length === 0) problems.push(`联机按 ${meleeCode} 未触发 ctl.melee 命令（源码 render/input.ts:1174）`);
        const vOnline = { code: meleeCode, actCaptured: vOnlineCalls.length > 0, actCalls: vOnlineCalls.slice(-2), note: "V 在联机同样只触发 ctl.melee 近战命令（非战术标记）" };

        let aim = await probeTacticalPingAim(page);
        const aimTries = [{ pitch: aim.pitch, hit: aim.hit }];
        if (aim.ok && !aim.hit) {
          for (const p of [-0.5, -0.9, -1.2]) {
            const set = await setViewPitch(page, p);
            aim = await probeTacticalPingAim(page);
            aimTries.push({ pitch: set.pitch ?? p, hit: aim.hit });
            if (aim.ok && aim.hit) break;
          }
        }
        const labelsBefore = await readSceneLabels(page);
        const pingPress = await pressCode(page, pingCode);
        let pingCalls = [];
        if (pingPress.ok) {
          const phit = await pollUntil(() => readActProbe(page, "party.ping"), (r) => (r?.calls ?? []).length > 0, { timeoutMs: 2_500, pollMs: 120, label: "ping-online-act", log: false });
          pingCalls = (phit.value ?? await readActProbe(page, "party.ping")).calls ?? [];
        }
        await page.waitForTimeout(650);
        const labelsAfter = await readSceneLabels(page);
        const beforeSet = new Set(labelsBefore.texts ?? []);
        const newLabels = (labelsAfter.texts ?? []).filter((t) => !beforeSet.has(t));
        await shot(page, testInfo, "11-ping-online.png", "联机鼠标中键战术标记后");
        if (probeInstalledOnline) await uninstallActProbe(page).catch(() => ({ ok: false }));
        probeInstalledOnline = false;

        if (!pingPress.ok) problems.push(`联机中键按键失败（${pingPress.reason ?? "unknown"}）`);
        else if (!aim.ok) problems.push(`联机战术标记瞄准探测失败（${aim.reason ?? "unknown"}）`);
        else if (!aim.hit) problems.push(`联机战术标记瞄准点无命中（view.tacticalPingPoint=null；pitch 尝试=${aimTries.map((x) => x.pitch).join("/")}）`);
        else if (pingCalls.length === 0) problems.push(`联机中键瞄准命中（${JSON.stringify(aim.hit)}）但未捕获 party.ping 命令（源码 render/input.ts:1245-1271）`);
        const ping = {
          code: pingCode, aimOk: aim.ok === true, aimHit: aim.hit ?? null, aimTries,
          captured: pingCalls.length > 0, calls: pingCalls.slice(-2),
          labelsBefore: labelsBefore.texts ?? [], labelsAfter: labelsAfter.texts ?? [], newLabels,
        };
        if (ping.captured) {
          const a = pingCalls[pingCalls.length - 1]?.args ?? {};
          if (!Number.isFinite(Number(a.x)) || !Number.isFinite(Number(a.z))) problems.push(`party.ping 参数缺少有效坐标（${JSON.stringify(a)}）`);
        }
        limits.push("CSV 写联机「.」打开表情轮盘 / V 触发战术标记：当前源码 emoteWheel 默认 KeyG、V=melee 近战、战术标记=鼠标中键 pingMark（core/data/controls.ts:86；render/input.ts:1235-1271）→ 已按运行期键位与中键实测 party.ping");
        limits.push(`CSV「.」实际结果：单机${csvDotSoloOpened ? "打开了轮盘" : "未打开轮盘"}、联机${csvDotOnlineOpened ? "打开了轮盘" : "未打开轮盘"}（模拟真实按键 Period）`);

        for (const x of limits) summary.limitations.push(`0591 ${x}`);
        rows[ROW_0591] = {
          status: "executed",
          keymap: { emoteWheel: emoteCode, melee: meleeCode, pingMark: pingCode, source: kmS.source },
          csvDot: { solo: { pressOk: csvDotSolo.ok, opened: csvDotSoloOpened }, online: { pressOk: csvDotOnline.ok, opened: csvDotOnlineOpened } },
          emoteSolo: { opened: emoteSolo.panelVisible === true && emoteSolo.wheelPresent === true && emoteSolo.sectorCount > 0, panelVisible: emoteSolo.panelVisible, wheelPresent: emoteSolo.wheelPresent, wheelKind: emoteSolo.wheelKind ?? null, sectorCount: emoteSolo.sectorCount, labels: emoteSolo.labels ?? [], digits: emoteSolo.digits ?? [], tabs: emoteSolo.tabs ?? [], closedByEsc: closeHitS.ok === true },
          emoteOnline: { opened: emoteOnline.panelVisible === true && emoteOnline.wheelPresent === true && emoteOnline.sectorCount > 0, panelVisible: emoteOnline.panelVisible, wheelPresent: emoteOnline.wheelPresent, wheelKind: emoteOnline.wheelKind ?? null, sectorCount: emoteOnline.sectorCount, labels: emoteOnline.labels ?? [], digits: emoteOnline.digits ?? [], tabs: emoteOnline.tabs ?? [], closedByEsc: closeHitO.ok === true },
          vSolo, vOnline, ping,
          limitations: limits,
          problems,
          sourceMap: "ui/panels/wheels.ts:581,778；ui-components/web/navigation/radial-wheel/index.ts:204-274；render/input.ts:1174-1175,1235-1271；core/world/combat.ts:784-842；game/server/squadSocial.ts:44-70",
          visualEvidence: ["screenshot:08-emote-solo.png", "screenshot:09-v-solo.png", "screenshot:10-emote-online.png", "screenshot:11-ping-online.png"],
        };
        addStep(testInfo, "0591 表情轮盘与V键分别在单机联机生效", problems.length ? "failed" : "passed",
          `单机轮盘键=${emoteCode} 打开=${emoteSolo.panelVisible && emoteSolo.wheelPresent ? "是" : "否"}(扇区 ${emoteSolo.sectorCount}) 联机轮盘打开=${emoteOnline.panelVisible && emoteOnline.wheelPresent ? "是" : "否"}(扇区 ${emoteOnline.sectorCount}) 单机 V=${vActCalls.length > 0 ? "触发近战命令" : "未捕获"}(出拳事件 ${vPunchEvents.length} 条) 联机 V=${vOnlineCalls.length > 0 ? "触发近战命令" : "未捕获"} 联机中键 ping=${pingCalls.length > 0 ? "已发送" : "未捕获"} 瞄准命中=${aim.hit ? "是" : "否"} 新增标签=${newLabels.join("/") || "无"} CSV「.」=单机${csvDotSoloOpened ? "打开" : "未打开"}/联机${csvDotOnlineOpened ? "打开" : "未打开"} problems=${problems.join("；") || "无"}`);
      });
    } finally {
      try {
        if (probeInstalledSolo && soloPage && !soloPage.isClosed()) await uninstallActProbe(soloPage).catch(() => ({ ok: false }));
        if (probeInstalledOnline && !page.isClosed()) await uninstallActProbe(page).catch(() => ({ ok: false }));
        if (soloPage && !soloPage.isClosed()) {
          await uninstallPunchProbe(soloPage).catch(() => ({ ok: false }));
          await closeAllVisiblePanels(soloPage).catch(() => ({ ok: false }));
        }
        if (!page.isClosed()) {
          await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
          await shot(page, testInfo, "99-restored.png", "收尾：面板关闭（联机页）").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
        }
        await closeIsolated(soloContext).catch(() => undefined);
        summary.cleanup = { contextClosed: true, slot: SOLO_SLOT, onlinePanels: await page.evaluate(() => { return [...document.querySelectorAll("#ui .panel[data-panel]")].filter((e) => e.getClientRects().length > 0).map((e) => e.dataset.panel); }).catch(() => []) };
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (rows[ROW_0589]?.status === "executed") {
      expect(rows[ROW_0589].problems, `0589 语音快捷 HUD 问题：${(rows[ROW_0589].problems ?? []).join("；") || "无"}`).toEqual([]);
      expect(rows[ROW_0589].recorded, "0589 应记录语音 HUD 实际表现（含 GVoice 未测说明）").toBe(true);
    }
    if (rows[ROW_0590]?.status === "executed") {
      expect(rows[ROW_0590].problems, `0590 单机帮派/邮件问题：${(rows[ROW_0590].problems ?? []).join("；") || "无"}`).toEqual([]);
      expect(rows[ROW_0590].gangOpened, "0590 运行期键位应能打开帮派窗口").toBe(true);
      expect(rows[ROW_0590].mailOpened, "0590 运行期键位应能打开邮件窗口").toBe(true);
    }
    if (rows[ROW_0591]?.status === "executed") {
      expect(rows[ROW_0591].problems, `0591 轮盘/V 键问题：${(rows[ROW_0591].problems ?? []).join("；") || "无"}`).toEqual([]);
      expect(rows[ROW_0591].emoteSolo?.opened ?? false, "0591 单机运行期轮盘键应打开表情轮盘").toBe(true);
      expect(rows[ROW_0591].emoteOnline?.opened ?? false, "0591 联机运行期轮盘键应打开表情轮盘").toBe(true);
      expect(rows[ROW_0591].vSolo?.actCaptured ?? false, "0591 单机按 V 应触发 ctl.melee 近战命令").toBe(true);
      expect(rows[ROW_0591].vOnline?.actCaptured ?? false, "0591 联机按 V 应触发 ctl.melee 近战命令").toBe(true);
      expect(rows[ROW_0591].ping?.captured ?? false, "0591 联机鼠标中键应发送 party.ping 战术标记").toBe(true);
    }

    if (unmetRows.length) {
      addStep(testInfo, "Z 前置未满足汇总", "failed", `前置未满足： 存在未执行行（${unmetRows.map((r) => `${r.id}:${r.kind}:${r.reason}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]);
    expect(rows[ROW_0589]?.status ?? "", "0589 应实际执行").toBe("executed");
    expect(rows[ROW_0590]?.status ?? "", "0590 应实际执行").toBe("executed");
    expect(rows[ROW_0591]?.status ?? "", "0591 应实际执行").toBe("executed");
    expect(unmetRows, "三行业务均应执行（多行 spec 不允许跳过行冒充通过）").toEqual([]);
  });
});

function KEY_NOTE_GANG(km) {
  return km?.codes?.["menu.gang"] ?? "KeyL";
}
