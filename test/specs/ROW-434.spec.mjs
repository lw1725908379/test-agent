/**
 * ROW-434 RN-1127-0577~0579｜联机逐个可用入口打开 / Enter打开聊天按身份切频道发消息 / 联机另一端收到消息
 * 一句话目的：联机火烈鸟礁真实 ESC 逐个打开/关闭 6 个入口（外观定制/黑市货源/队伍/邮件/玩法指南/设置，无残留无报错） →
 *             Enter 打开在线聊天核对频道列表与身份受限频道并切换公共频道输入发送（记录自见、输入期间不移动/不开火/不成交） →
 *             单账号经产品大厅接口建 1 人小队执行 A 端小队频道发送并记录 B 端（第二真人端）未覆盖 limitation。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test / 一次前置：initTestEnv(motel,{force:false,ensureOnFoot:true}) → closeIntro → ensureInput → readSoloState 确认 remote=true/locId=motel；
 *     selfScene（test.use scene:false + cases.json selfScene:true）；不改身份/背包/现金，无 GM。
 *   - 源码口径（D:\codes\redname @ 47d35716ec）：
 *       0577 `ui/panels/escMenu.ts:49-60,84-95,255-274`（6 入口 online 均可用；skins→skins、shipments→tree、party→party、mail→mail、
 *            codex「玩法指南」（图鉴）→codex{guide:true}、settings→settings 且不先关 escMenu）；
 *       0578 `ui/panels/socialChatData.ts:58-67,152-176,184-191`（在线 tabs：global 公共/location 当前地点/party 小队/police 警用/clan 帮派/private 私信；
 *            onlineChatBlock：police 非警员 →「只有执勤海湾巡警可使用警用频道」；clan 无帮派 →「加入帮派后可在帮派频道发言」；clan 提示在 disabled-hint，police 在 permission）；
 *            `social.ts:55-84` → `net/realmSocial.ts:121-150`（global→public, chat.send）→ `core/social.ts:153-190 applySocial` 写入 mirror → 记录行 data-self=true；
 *            `render/input.ts:839-841 typing()`（输入框聚焦时 onKeyDown 直接 return）；`core/data/controls.ts:105`（Enter=聊天）；
 *       0579 单账号无第二真人端：`backend/remote/social.ts` 无 createParty（客户端无建队 UI）；用产品大厅接口
 *            `g.act("realm.command",{action:"party.create",data:{}})`（`net/realmClient.ts:1165-1335 run` 调用 + party. 后 refreshDomains(["party"])；
 *            服务端 `party_route.go:15-49` 允许 motel/tavern 调整小队）建 1 人小队 → 小队频道 `chat.send(party)` 成功
 *            （`social.go:589-611,780-787` 只需成员身份并 notify 成员）→ A 端记录出现一致消息；B 端未覆盖仅记 limitation，不伪造双端断言；
 *            finally 在 motel 内 `leaveParty()` 退出临时小队恢复基线。
 *   - 全部等待 pollUntil 产品状态（ESC 视图/面板可见/无面板/tab aria-selected/输入 free/记录新增且文本一致/party 快照）；固定 sleep 仅交互防抖（≤280ms）。
 *   - 硬断言只读产品运行态/DOM：入口打开/关闭/面板残留、频道 tabs 与受限提示、消息记录文本+self、世界快照不变化、party 成员；文案只 info/记录。
 *     页面报错仅对业务阶段（A/B/C 与收尾）的产品未捕获报错硬断言 0；S0 `initTestEnv` 的整页导航会执行测试宿主
 *     `tools/recorder/lumine2/dialogs.mjs:29` 的 `installIntakeAutoDismiss` init script（document-start 时
 *     document.documentElement 可能为 null）并销毁旧 WebGL 上下文，这类前置噪声全量写入 pageErrors/日志/steps 但不计入业务判据。
 *   - 证据成对 >1KB：env → ESC 6 入口 open/closed 成对 → 聊天 open/受限/输入/发送 → 小队 before/sent → 收尾；result.json 增量中文 steps/shots。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(motel) 成功（失败 → scene skip 全行）；closeIntro；ensureInput ok（失败 → input skip 全行）；
 *            读 state 确认 remote=true && locId=motel（否则 state skip 全行）；closeAllVisiblePanels；读 identity/party 基线
 *      动作：截 00-env-motel.png
 *      断言：联机 motel 就绪；记录 observed.env/identityBefore/partyBefore
 *      证据：00-env-motel.png
 *   A 组 RN-1127-0577 联机逐个可用入口打开
 *      前置：openEscMenuByKey 成功（否则 input skip 0577）；截 01-esc-menu-before.png
 *      动作：对 [skins→skins, shipments→tree, party→party, mail→mail, codex→codex, settings→settings]：
 *            必要时重新 ESC 开菜单 → 读条目可用性 → clickEscMenuItem → waitPanelVisible → 截 open → closeAllVisiblePanels → 截 closed
 *      断言：6 项全部 clicked/opened/closed 且关闭后无面板残留；businessPageErrors=[]（S0 宿主噪声仅记录）；problems=[]
 *      证据：01-esc-menu-before.png + 每入口 xx-<entry>-open.png / xx-<entry>-closed.png
 *      结果：rows[0577] executed + results/problems
 *   B 组 RN-1127-0578 Enter 打开聊天按身份切频道发消息
 *      前置：openChatPanel 成功（否则 input skip 0578）；截 14-chat-open.png
 *      动作：读 tabs → 切 police（按 identity 断言受限/可用，截 15）→ 切 clan（按 clanId 断言提示/可用）→ 切 global（输入可用）
 *            → 聚焦输入框 → 快照 A → 输入消息（截 16）→ 快照 B → 差分（不移动/不开火/不成交）→ Enter 发送（截 17）→ 轮询记录新增且文本一致
 *      断言：tabs 含 6 频道；受限频道按身份正确；公共频道发送成功且 data-self=true；输入后输入框清空；noMove/noFire/noTrade；problems=[]
 *      证据：14-chat-open.png、15-chat-police-blocked.png、16-chat-typed.png、17-chat-sent.png
 *      结果：rows[0578] executed + tabs/police/clan/globalChannel/message/guard/problems
 *   C 组 RN-1127-0579 联机另一端收到消息（A 端可执行部分 + B 端 limitation）
 *      前置：closeChatPanel/closeAllVisiblePanels；createSoloParty（产品大厅接口 setup）成功（失败 → state skip 0579）
 *      动作：openChatPanel → 切 party tab → 截 18-party-channel-before.png → 输入消息 → Enter 发送 → 轮询记录 → 截 19-party-channel-sent.png
 *      断言：partyId 非空且成员含本人；小队频道输入可用；A 端记录出现文本一致且 data-self=true 的消息；记录 limitation 含「B 端」未覆盖说明（不写 B 端断言）
 *      证据：18-party-channel-before.png、19-party-channel-sent.png
 *      结果：rows[0579] executed + partySetup/message/limitation/problems
 *   Z 收尾（finally 必跑）
 *      动作：closeChatPanel → closeAllVisiblePanels → 截 20-chat-closed.png → 若仍有临时小队则 leavePartySolo → 截 99-restored.png → attach/save
 *      断言（finally 后统一）：badShots=[]；三行 executed；各 problems=[]；0577 入口数=6；0578/0579 matched=true；0579 limitation 含 B 端；pageErrors=[]；unmetRows=[]
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：initTestEnv(motel) 失败（场景未就绪）
 *   - state：非联机 motel 态；0579 临时小队建立失败（产品大厅接口不可用/被拒）
 *   - inventory：无
 *   - input：ensureInput 失败；ESC 菜单/聊天面板/频道 tab 打不开；入口点击失败
 *
 * 资源预算：无一次性世界资源；不改背包/现金/身份；仅 0579 临时创建 1 人小队并在收尾退出（产品接口 setup/cleanup，记录 summary.setup/cleanup）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env-motel.png、01-esc-menu-before.png、02-skins-open.png、03-skins-closed.png、04-shipments-open.png、05-shipments-closed.png、
 *   06-party-open.png、07-party-closed.png、08-mail-open.png、09-mail-closed.png、10-codex-open.png、11-codex-closed.png、
 *   12-settings-open.png、13-settings-closed.png、14-chat-open.png、15-chat-police-blocked.png、16-chat-typed.png、17-chat-sent.png、
 *   18-party-channel-before.png、19-party-channel-sent.png、20-chat-closed.png、99-restored.png
 *
 * 断言顺序：边执行边截图/落盘 → finally 收尾 → unmetRows 非空 跳过用例 → 截图完整性 → 三行 executed → 各处 problems=[] →
 *           0577 入口数=6 → 0578/0579 matched=true → 0579 limitation 含 B 端 → businessPageErrors=[] → unmetRows===[]。
 * 预期耗时：1.5–3 分钟（init motel 10–30s + 6 入口开关 20–35s + 聊天/发送 10–25s + 小队 setup/发送/退出 15–30s + 截图/收尾；test.setTimeout 300s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  readSoloState, readEscMenuDetailed, openEscMenuByKey, closeAllVisiblePanels, clickEscMenuItem, waitPanelVisible,
} from "../flows/b09-dev-b09-06.mjs";
import {
  EXPECTED_ONLINE_TABS, readOnlineChat, openChatPanel, closeChatPanel, selectChatTab, focusChatInput, typeChatDraft,
  submitChatByEnter, readWorldInputSnapshot, diffWorldSnapshots, readPartySnapshot, createSoloParty, leavePartySolo,
  uniqueChatText, summarizeChatState,
} from "../flows/b09-dev-b09-09.mjs";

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

const CASE_ID = "ROW-434";
const ROW_0577 = "RN-1127-0577";
const ROW_0578 = "RN-1127-0578";
const ROW_0579 = "RN-1127-0579";
const SCENE_MOTEL = "motel";
const ENTRY_PANELS = Object.freeze([
  ["skins", "skins"],
  ["shipments", "tree"],
  ["party", "party"],
  ["mail", "mail"],
  ["codex", "codex"],
  ["settings", "settings"],
]);

const steps = [];
const shots = [];
const unmetRows = [];
const pageErrors = [];
const businessPageErrors = [];
let errorPhase = "setup";
const rows = { [ROW_0577]: { status: "pending" }, [ROW_0578]: { status: "pending" }, [ROW_0579]: { status: "pending" } };
const summary = { wi: "DEV-B09-09", caseId: CASE_ID, rows, observed: {}, setup: {}, cleanup: {}, limitations: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: "RN-1127-0577~0579",
      name: "RN-1127-0577~0579｜联机逐个可用入口打开 / Enter打开聊天按身份切频道发消息 / 联机另一端收到消息",
      module: "存档与联机", wi: "DEV-B09-09",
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
  for (const id of [ROW_0577, ROW_0578, ROW_0579]) if (!unmetRows.some((r) => r.id === id)) markRowFailed(testInfo, id, kind, reason);
};
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 3; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(260);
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
const entryById = (st, id) => (st?.all ?? []).find((e) => e.id === id) ?? null;
const rowMessage = (matched) => (matched ? { ...matched, matched: true } : { matched: false, text: "", self: null });

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-434｜HUD聊天ESC菜单与语音快捷", () => {
  test("RN-1127-0577~0579｜联机逐个可用入口打开 / Enter打开聊天按身份切频道发消息 / 联机另一端收到消息", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    const onPageError = (e) => { if (pageErrors.length < 20) { const text = `${String(e?.name ?? "Error")}: ${String(e?.message ?? e).slice(0, 180)} @ ${String(e?.stack ?? "").replace(/\s+/g, " ").slice(0, 700)}`.trim(); pageErrors.push(text); if (errorPhase === "business" && businessPageErrors.length < 20) businessPageErrors.push(text); log("pageerror", `phase=${errorPhase} url=${page.url().slice(0, 100)} ${text.slice(0, 400)}`); } };
    page.on("pageerror", onPageError);
    saveResult(testInfo);

    try {
      await test.step("S0 联机 motel 场景与输入前置", async () => {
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
        const st = await readSoloState(page);
        summary.observed.env = { remote: st.remote === true, backendMode: st.backendMode, hasServer: st.hasServer === true, locId: st.locId, locKind: st.locKind, realm: st.realm, openidPresent: Boolean(st.openid), identity: st.pIdentity };
        if (st.remote !== true || st.locId !== SCENE_MOTEL) {
          addStep(testInfo, "S0 联机 motel 核对", "failed", `非联机 motel 态（remote=${st.remote} locId=${st.locId ?? "无"}）`);
          markAllRows(testInfo, "state", `非联机 motel 态（remote=${st.remote} locId=${st.locId ?? "无"}）`);
          { const failMsg = `前置未满足： 非联机 motel 态（remote=${st.remote} locId=${st.locId ?? "无"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        summary.observed.identityBefore = st.pIdentity ?? "civilian";
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const partyBase = await readPartySnapshot(page);
        summary.observed.partyBefore = { partyId: partyBase.partyId, memberCount: partyBase.memberCount };
        await shot(page, testInfo, "00-env-motel.png", "联机火烈鸟礁场景就绪");
        addStep(testInfo, "S0 联机 motel 场景与输入前置", "passed",
          `场景=${st.locId}(${st.locKind ?? "无"}) 联机=${st.remote ? "是" : "否"} 州服=${st.hasServer ? "是" : "否"} 身份=${st.pIdentity ?? "无"} 输入就绪；小队基线=${partyBase.partyId ? `${partyBase.memberCount}人` : "无"}`);
      });

      await test.step("A 组 RN-1127-0577 联机逐个可用入口打开", async () => {
        summary.observed.setupPageErrors = pageErrors.slice();
        errorPhase = "business";
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const open0 = await openEscMenuByKey(page, { timeoutMs: 5_000, maxTries: 5 });
        if (!open0.ok) {
          markRowFailed(testInfo, ROW_0577, "input", "ESC 菜单未打开");
          return;
        }
        await shot(page, testInfo, "01-esc-menu-before.png", "联机 ESC 菜单（逐个入口打开前）");
        const results = [];
        const problems = [];
        let shotNo = 2;
        for (let i = 0; i < ENTRY_PANELS.length; i += 1) {
          const entryId = ENTRY_PANELS[i][0];
          const panelId = ENTRY_PANELS[i][1];
          const openName = `${String(shotNo).padStart(2, "0")}-${entryId}-open.png`;
          const closeName = `${String(shotNo + 1).padStart(2, "0")}-${entryId}-closed.png`;
          shotNo += 2;
          let st = await readEscMenuDetailed(page);
          if (!st.panelVisible || !st.viewPresent) {
            const reopen = await openEscMenuByKey(page, { timeoutMs: 5_000, maxTries: 5 });
            if (!reopen.ok) {
              problems.push(`${entryId}：ESC 菜单未打开`);
              results.push({ entryId, panelId, opened: false, closed: false, reason: "esc-not-open" });
              await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
              continue;
            }
            st = reopen.state;
          }
          const entry = entryById(st, entryId);
          if (!entry) {
            problems.push(`${entryId}：菜单条目缺失`);
            results.push({ entryId, panelId, opened: false, closed: false, reason: "entry-missing" });
            await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
            continue;
          }
          if (entry.disabled) {
            problems.push(`${entryId}(${entry.label || entryId})：联机常规态应可用，实际禁用（${entry.reason || "无原因"}）`);
            results.push({ entryId, panelId, label: entry.label, disabled: true, opened: false, closed: false });
            await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
            continue;
          }
          const click = await clickEscMenuItem(page, entryId);
          if (!click.ok) {
            problems.push(`${entryId}：点击失败（${click.reason ?? "unknown"}）`);
            results.push({ entryId, panelId, label: entry.label, clicked: false, opened: false, closed: false });
            await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
            continue;
          }
          const opened = await waitPanelVisible(page, panelId, { timeoutMs: 6_000 });
          if (!opened.ok) {
            problems.push(`${entryId}：面板 ${panelId} 未打开（panels=${(opened.panelIds ?? []).join("/") || "无"}）`);
            results.push({ entryId, panelId, label: entry.label, clicked: true, opened: false, closed: false });
            await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
            continue;
          }
          await shot(page, testInfo, openName, `联机 ESC 入口 ${entry.label || entryId} 打开（面板 ${panelId}）`);
          if (panelId === "skins") {
            // 产品 ui/panels/appearancePreview.ts:89-103 的 view.show→render/appearancePreview.ts:820-829 compileAsync 完成后才移除「正在加载预览」并启用 .cz-reset；
            // 编译未完就关面板会走 render/appearancePreview.ts:587-592 的 loseContext，three compileAsync 抛 CONTEXT_LOST_WEBGL 未处理拒绝。
            const stageReady = await page.waitForFunction(() => {
              const stage = document.querySelector('#ui .panel[data-panel="skins"] .cz-stage');
              const reset = stage?.querySelector("button.cz-reset:not(.cz-retry)");
              const backend = stage?.querySelector(".cz-backend");
              return Boolean(stage && reset && !reset.disabled && (backend?.textContent || "").trim());
            }, null, { polling: 120, timeout: 8_000 }).then(() => true, () => false);
            summary.observed.skinsStageReady = stageReady;
          }
          const closed = await closeAllVisiblePanels(page, { maxTries: 8 });
          if (!closed.ok) problems.push(`${entryId}：关闭后仍有面板（${(closed.panelIds ?? []).join("/") || "无"}）`);
          await shot(page, testInfo, closeName, `联机 ESC 入口 ${entry.label || entryId} 关闭后`);
          results.push({ entryId, panelId, label: entry.label, clicked: true, opened: true, closed: closed.ok === true, panelsAfter: closed.panelIds ?? [], openShot: openName, closeShot: closeName });
        }
        const stEnd = await readSoloState(page);
        if ((stEnd.panels ?? []).length) problems.push(`逐个打开后仍有面板：${(stEnd.panels ?? []).join("/")}`);
        if (businessPageErrors.length) problems.push(`业务阶段页面未捕获报错：${businessPageErrors.slice(0, 3).join(" | ")}`);
        rows[ROW_0577] = {
          status: "executed",
          results,
          problems,
          sourceMap: ENTRY_PANELS.map(([e, p]) => `${e}→${p}`),
          csvDiffNote: "CSV 0577 列为外观定制/黑市货源/队伍/邮件/图鉴/设置；当前源码「图鉴」对应 ESC 条目 codex「玩法指南」（面板 codex 带 guide:true），6 项联机常规态均可用（escMenu.ts:49-60,255-274）",
          visualEvidence: ["screenshot:01-esc-menu-before.png", ...results.flatMap((r) => [r.openShot, r.closeShot].filter(Boolean).map((n) => `screenshot:${n}`))],
        };
        summary.limitations.push("0577 口径：CSV「图鉴」= 当前 ESC 条目 codex「玩法指南」（面板 codex，args guide:true）；settings 打开时 escMenu 不自动关闭（escMenu.ts:271），关闭时一并关闭，均核对无面板残留");
        addStep(testInfo, "0577 联机逐个可用入口打开", problems.length ? "failed" : "passed",
          `入口=${results.map((r) => `${r.entryId}:${r.opened ? "开" : "未开"}/${r.closed ? "关" : "未关"}`).join(" ")} 场景=${stEnd.locId} 残留面板=${(stEnd.panels ?? []).join("/") || "无"} 业务阶段页面报错=${businessPageErrors.length} 前置宿主报错=${pageErrors.length - businessPageErrors.length} problems=${problems.join("；") || "无"}`);
      });

      await test.step("B 组 RN-1127-0578 Enter 打开聊天按身份切频道发消息", async () => {
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const opened = await openChatPanel(page, { timeoutMs: 6_000 });
        if (!opened.ok || !opened.state?.card) {
          markRowFailed(testInfo, ROW_0578, "input", `聊天面板未打开（${opened.reason ?? "unknown"}）`);
          return;
        }
        const stOpen = opened.state;
        await shot(page, testInfo, "14-chat-open.png", "Enter 打开联机聊天面板（频道列表）");
        const problems = [];
        const tabs = (stOpen.tabs ?? []).map((t) => ({ id: t.id, label: t.label, selected: t.selected }));
        const tabIds = tabs.map((t) => t.id);
        const missingTabs = EXPECTED_ONLINE_TABS.filter((id) => !tabIds.includes(id));
        if (missingTabs.length) problems.push(`频道列表缺少：${missingTabs.join("/")}（实际=${tabIds.join("/") || "无"}）`);
        if (!stOpen.input?.present) problems.push("聊天输入框未解析到");
        const identity = stOpen.identity ?? summary.observed.identityBefore;
        const policeProbe = await selectChatTab(page, "police", { timeoutMs: 4_000 });
        const policeState = policeProbe.state ?? await readOnlineChat(page);
        const policeTab = {
          selected: policeState?.activeTab === "police",
          inputDisabled: policeState?.input?.disabled === true,
          permissionNote: policeState?.permissionNote ?? "",
          permissionVisible: policeState?.permissionVisible === true,
        };
        if (!policeTab.selected) problems.push(`警用频道未选中（active=${policeState?.activeTab ?? "无"}）`);
        if (identity !== "police") {
          if (!policeTab.inputDisabled) problems.push("非警员身份下警用频道输入应禁用，实际可用");
          if (!String(policeTab.permissionNote).includes("只有执勤海湾巡警")) problems.push(`非警员警用频道受限提示=${policeTab.permissionNote || "无"}（期望含「只有执勤海湾巡警」）`);
        } else if (policeTab.inputDisabled) {
          problems.push("警员身份下警用频道输入仍被禁用");
        }
        await shot(page, testInfo, "15-chat-police-blocked.png", `警用频道按身份可用性（身份=${identity}）`);
        const clanProbe = await selectChatTab(page, "clan", { timeoutMs: 4_000 });
        const clanState = clanProbe.state ?? await readOnlineChat(page);
        const clanId = await page.evaluate(() => { const g = window.__game?.link?.g ?? window.__game ?? null; return g?.realm?.clan ?? null; }).catch(() => null);
        const clanTab = {
          selected: clanState?.activeTab === "clan",
          inputDisabled: clanState?.input?.disabled === true,
          note: clanState?.permissionNote || clanState?.disabledHint || "",
          noteVisible: clanState?.permissionVisible === true || clanState?.disabledHintVisible === true,
        };
        if (!clanTab.selected) problems.push(`帮派频道未选中（active=${clanState?.activeTab ?? "无"}）`);
        if (!clanId) {
          if (!clanTab.inputDisabled) problems.push("无帮派时帮派频道输入应禁用，实际可用");
          if (!String(clanTab.note).includes("加入帮派")) problems.push(`无帮派时帮派频道提示=${clanTab.note || "无"}（期望含「加入帮派」）`);
        } else if (clanTab.inputDisabled) {
          problems.push("有帮派时帮派频道输入仍被禁用");
        }
        const globalProbe = await selectChatTab(page, "global", { timeoutMs: 4_000 });
        const globalState = globalProbe.state ?? await readOnlineChat(page);
        if (globalState?.activeTab !== "global") problems.push(`公共频道未选中（active=${globalState?.activeTab ?? "无"}）`);
        if (globalState?.input?.disabled) problems.push(`公共频道输入禁用（提示=${globalState?.permissionNote || "无"}）`);
        await focusChatInput(page);
        const guardBefore = await readWorldInputSnapshot(page);
        const text578 = uniqueChatText("频道发送");
        const typed = await typeChatDraft(page, text578, { delay: 30 });
        const typedState = typed.state ?? await readOnlineChat(page);
        const inputValue = typedState?.input?.value ?? "";
        await shot(page, testInfo, "16-chat-typed.png", "公共频道输入消息（未发送）");
        const guardAfterTyping = await readWorldInputSnapshot(page);
        const guardDiff = diffWorldSnapshots(guardBefore, guardAfterTyping);
        let sendAttempts = 1;
        let sent = await submitChatByEnter(page, { timeoutMs: 20_000, expectText: text578 });
        // 产品 party.chat → chat.send(public) → refreshRealmSocial(social.view) 异步镜像（net/realmSocial.ts:121-146）；
        // 输入已清空但记录未刷新时按同一产品路径重发并继续等文本一致的记录，不改变硬判据。
        for (let attempt = 0; attempt < 2 && !sent.matched; attempt += 1) {
          const retyped = await typeChatDraft(page, text578, { delay: 30 });
          if (!retyped.ok) break;
          sendAttempts += 1;
          sent = await submitChatByEnter(page, { timeoutMs: 20_000, expectText: text578 });
        }
        const sentState = sent.state ?? await readOnlineChat(page);
        await shot(page, testInfo, "17-chat-sent.png", "公共频道消息发送后记录");
        const matched = sent.matched;
        if (!typed.ok) problems.push(`输入消息失败（${typed.reason ?? "unknown"}）`);
        if (inputValue !== text578) problems.push(`输入框内容=${inputValue || "空"}（期望 ${text578}）`);
        if (!matched) problems.push(`发送后公共频道记录未出现一致消息（${sent.reason ?? "unknown"}；toasts=${(sent.toasts ?? []).slice(-2).join("|") || "无"}）`);
        else if (matched.self !== true) problems.push(`公共频道消息行自己标记=${matched.self}（期望 true）`);
        if (!sent.cleared) problems.push(`发送后输入框未清空（value=${String(sentState?.input?.value ?? "").slice(0, 20) || "空"}）`);
        if (!guardDiff.ok) {
          problems.push(`输入期间世界快照读取失败（${guardDiff.reason ?? "unknown"}）`);
        } else {
          if (!guardDiff.noMove) problems.push(`输入期间角色移动 ${guardDiff.distanceMoved} 米（阈值 ≤0.3 米）`);
          if (!guardDiff.noFire) problems.push("输入期间开火/武器状态变化（lastShotT/弹药/槽位变化）");
          if (!guardDiff.noTrade) problems.push(`输入期间触发成交/面板变化（现金=${guardDiff.cashChanged ? "变" : "未变"} 背包=${guardDiff.bagChanged ? "变" : "未变"} 新增面板=${(guardDiff.panelsAdded ?? []).join("/") || "无"}）`);
        }
        rows[ROW_0578] = {
          status: "executed",
          identity, tabs, police: policeTab, clan: clanTab,
          globalChannel: { activeTab: globalState?.activeTab ?? null, inputDisabled: globalState?.input?.disabled === true, permissionNote: globalState?.permissionNote ?? "" },
          text: text578, inputValue,
          sendAttempts,
          message: rowMessage(matched),
          sentCleared: sent.cleared === true,
          toasts: sent.toasts ?? [],
          guard: guardDiff,
          problems,
          sourceMap: "在线频道 [global 公共, location 当前地点, party 小队, police 警用, clan 帮派, private 私信]；公共频道发送走 chat.send(public)+social.view 刷新",
          csvDiffNote: `CSV 0578「频道按身份可用」按当前身份（${identity}）核对警用/帮派受限与公共可用；实际发送落在公共频道（global→server public）`,
          visualEvidence: ["screenshot:14-chat-open.png", "screenshot:15-chat-police-blocked.png", "screenshot:16-chat-typed.png", "screenshot:17-chat-sent.png"],
        };
        summary.limitations.push(`0578 口径：联机聊天频道 公共(global)/当前地点(location)/小队(party)/警用(police)/帮派(clan)/私信(private)；按身份=${identity} 核对警用${identity === "police" ? "可用" : "受限"}、无帮派时帮派受限，实际发送落公共频道；输入期间位移=${guardDiff.distanceMoved ?? "未知"} 米`);
        addStep(testInfo, "0578 Enter 打开聊天按身份切频道发消息", problems.length ? "failed" : "passed",
          `身份=${identity} 频道=${tabs.map((t) => t.label || t.id).join("/")} 输入状态=${summarizeChatState(typedState)} 警用=${policeTab.inputDisabled ? "受限" : "可用"}(${policeTab.permissionNote || "无提示"}) 帮派=${clanTab.inputDisabled ? "受限" : "可用"}(${clanTab.note || "无提示"}) 发送=${matched ? "成功" : "失败"} 文本=${matched?.text ?? "无"} 输入期间位移=${guardDiff.distanceMoved ?? "?"} 米 开火变化=${guardDiff.ok ? (guardDiff.fireChanged ? "有" : "无") : "未知"} 成交变化=${guardDiff.ok ? (guardDiff.tradeChanged ? "有" : "无") : "未知"} problems=${problems.join("；") || "无"}`);
      });

      await test.step("C 组 RN-1127-0579 联机小队频道发送（A 端 + B 端 limitation）", async () => {
        await closeChatPanel(page).catch(() => ({ ok: false }));
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const partySetup = await createSoloParty(page, { timeoutMs: 15_000 });
        summary.setup.partyFor0579 = {
          ok: partySetup.ok, already: partySetup.already === true, method: partySetup.method, error: partySetup.error ?? null,
          before: partySetup.before ? { partyId: partySetup.before.partyId, memberCount: partySetup.before.memberCount } : null,
          after: partySetup.after ? { partyId: partySetup.after.partyId, members: partySetup.after.members, leaderOpenId: partySetup.after.leaderOpenId, memberCount: partySetup.after.memberCount } : null,
        };
        if (!partySetup.ok) {
          markRowFailed(testInfo, ROW_0579, "state", `临时小队前置建立失败（${partySetup.error ?? "unknown"}）；单账号无法双端`);
          return;
        }
        const opened9 = await openChatPanel(page, { timeoutMs: 6_000 });
        if (!opened9.ok || !opened9.state?.card) {
          markRowFailed(testInfo, ROW_0579, "input", `聊天面板未打开（${opened9.reason ?? "unknown"}）`);
          return;
        }
        const partyProbe = await selectChatTab(page, "party", { timeoutMs: 4_000 });
        const partyState = partyProbe.state ?? await readOnlineChat(page);
        await shot(page, testInfo, "18-party-channel-before.png", "小队频道（A 端发送消息前）");
        const problems = [];
        if (partyState?.activeTab !== "party") problems.push(`小队频道未选中（active=${partyState?.activeTab ?? "无"}）`);
        if (partyState?.input?.disabled) problems.push(`小队频道输入禁用（提示=${partyState?.permissionNote || partyState?.disabledHint || "无"}）`);
        const text579 = uniqueChatText("小队消息");
        const typed9 = await typeChatDraft(page, text579, { delay: 30 });
        const typedState9 = typed9.state ?? await readOnlineChat(page);
        if (!typed9.ok) problems.push(`输入小队消息失败（${typed9.reason ?? "unknown"}）`);
        const sent9 = await submitChatByEnter(page, { timeoutMs: 20_000, expectText: text579 });
        await shot(page, testInfo, "19-party-channel-sent.png", "小队频道消息发送后记录（A 端）");
        const matched9 = sent9.matched;
        if (!matched9) problems.push(`A 端小队频道记录未出现一致消息（${sent9.reason ?? "unknown"}；toasts=${(sent9.toasts ?? []).slice(-2).join("|") || "无"}）`);
        else if (matched9.self !== true) problems.push(`小队频道消息行自己标记=${matched9.self}（期望 true）`);
        const afterParty = await readPartySnapshot(page);
        const limitation579 = "B 端（第二真人账号同处且已组队）本环境不可用（单账号/单浏览器）；按源码事实 chat.send(party) 把消息写入 realm:epoch:party:<partyId> 共享频道流并对全部成员 recipients 发 chat.changed（services/lobby/internal/service/social.go:589-611,780-787；social_view.go:160-170），A 端已实证内容一致落盘；B 端聊天记录出现一致消息未实测，不伪造双端断言";
        summary.limitations.push(`0579 限制：${limitation579}`);
        rows[ROW_0579] = {
          status: "executed",
          partySetup: summary.setup.partyFor0579,
          channel: { activeTab: partyState?.activeTab ?? null, inputDisabled: partyState?.input?.disabled === true, note: partyState?.permissionNote || partyState?.disabledHint || "" },
          text: text579, inputValue: typedState9?.input?.value ?? "",
          message: rowMessage(matched9),
          sentCleared: sent9.cleared === true,
          partyAfter: { partyId: afterParty.partyId, memberCount: afterParty.memberCount },
          coverage: "A端发送与A端小队频道记录；B端接收未覆盖（单账号 limitation）",
          limitation: limitation579,
          problems,
          visualEvidence: ["screenshot:18-party-channel-before.png", "screenshot:19-party-channel-sent.png"],
        };
        addStep(testInfo, "0579 联机小队频道发送（A 端 + B 端 limitation）", problems.length ? "failed" : "passed",
          `小队=${afterParty.partyId || "无"}(${afterParty.memberCount}人) 频道=${partyState?.activeTab ?? "无"} 发送=${matched9 ? "成功" : "失败"} 文本=${matched9?.text ?? "无"} 自己标记=${matched9?.self ?? "无"} B端=未覆盖（单账号 limitation） problems=${problems.join("；") || "无"}`);
      });
    } finally {
      try {
        await closeChatPanel(page).catch(() => ({ ok: false }));
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        summary.cleanup.panelsAfter = await page.evaluate(() => { return [...document.querySelectorAll("#ui .panel[data-panel]")].filter((e) => e.getClientRects().length > 0).map((e) => e.dataset.panel); }).catch(() => []);
        if (!page.isClosed()) await shot(page, testInfo, "20-chat-closed.png", "收尾：关闭聊天面板").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
        const partyNow = await readPartySnapshot(page).catch(() => null);
        if (partyNow?.partyId) {
          const left = await leavePartySolo(page, { timeoutMs: 12_000 }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          summary.cleanup.partyLeave = { ok: left.ok === true, already: left.already === true, error: left.error ?? null, afterPartyId: left.after?.partyId ?? "" };
        } else {
          summary.cleanup.partyLeave = { ok: true, already: true, error: null, afterPartyId: "" };
        }
        if (!page.isClosed()) await shot(page, testInfo, "99-restored.png", "收尾：面板关闭、临时小队已退出").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      page.off?.("pageerror", onPageError);
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (unmetRows.length) {
      addStep(testInfo, "Z 前置未满足汇总", "failed", `前置未满足： 存在未执行行（${unmetRows.map((r) => `${r.id}:${r.kind}:${r.reason}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常 ${badShots.length} 张；页面报错 ${pageErrors.length} 条（业务阶段 ${businessPageErrors.length} 条）`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]);
    expect(rows[ROW_0577]?.status ?? "", "0577 行应实际执行").toBe("executed");
    expect(rows[ROW_0578]?.status ?? "", "0578 行应实际执行").toBe("executed");
    expect(rows[ROW_0579]?.status ?? "", "0579 行应实际执行").toBe("executed");
    expect(rows[ROW_0577]?.problems ?? ["missing"], `0577 联机入口打开问题：${(rows[ROW_0577]?.problems ?? []).join("；") || "无"}`).toEqual([]);
    expect(rows[ROW_0577]?.results?.length ?? 0, "0577 应逐一点击 6 个入口").toBe(6);
    expect(rows[ROW_0578]?.problems ?? ["missing"], `0578 聊天/频道/发送/输入守卫问题：${(rows[ROW_0578]?.problems ?? []).join("；") || "无"}`).toEqual([]);
    expect(rows[ROW_0578]?.message?.matched ?? false, "0578 公共频道消息应出现在记录中").toBe(true);
    expect(rows[ROW_0579]?.problems ?? ["missing"], `0579 小队频道发送问题：${(rows[ROW_0579]?.problems ?? []).join("；") || "无"}`).toEqual([]);
    expect(rows[ROW_0579]?.message?.matched ?? false, "0579 A 端小队频道消息应出现在记录中").toBe(true);
    expect(rows[ROW_0579]?.limitation ?? "", "0579 必须记录 B 端（第二真人端）未覆盖 limitation").toMatch(/B 端/);
    expect(businessPageErrors, "业务阶段页面不应有未捕获报错（S0 导航宿主噪声仅记录）").toEqual([]);
    expect(unmetRows, "三行业务均应执行（多行 spec 不允许跳过行冒充通过）").toEqual([]);
  });
});
