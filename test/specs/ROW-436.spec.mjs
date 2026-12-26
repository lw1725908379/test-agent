/**
 * ROW-436 RN-1127-0583~0585｜公共频道发送消息 / 单字符消息的实际发送表现 / 较长消息输入与发送的实际表现
 * 一句话目的：联机迈阿密城内（roam/city）真实聊天链路：公共频道发送并回显（data-self=true） → 单字符 Z 输入与发送实际表现 →
 *             133 码点长文本输入（码点上限截断实际值记录）与发送结果，不硬判未定义长度阈值。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test / 一次前置：initTestEnv(roam,{force:false,ensureOnFoot:true}) → closeIntro → ensureInput → readSoloState 确认 remote=true/locId=roam/locKind=city；
 *     selfScene（test.use scene:false + cases.json selfScene:true）；不改身份/背包/现金，无 GM。
 *   - 源码口径（D:\codes\redname @ 47d35716ec）：
 *       0583 `ui/panels/socialChatData.ts:184-191` online tabs 含 `global 公共`；`social.ts:55-84` → `net/realmSocial.ts:121-150`（global→public, chat.send）
 *            → `core/social.ts:153-190 applySocial` 写入 onlineChat mirror → 记录行 data-self=true、`.rn-pc-sc-txt` 文本一致；
 *       0584 单字符 Z：`ui-components/web/social/social-chat-view/chatInput.ts:120-185`（onInput→enforceCodePointLimit→value=Z；Enter keydown→prepareSubmit→onSendMessage）；
 *       0585 长文本：`core/util/chatText.ts:3,28-38`（CHAT_TEXT_LIMIT=realmRules.multiplayerDefaults.chatMaxChars，realm-economy-rules.json=120；limitChatText 按码点截断）；
 *            `socialChatData.ts:211 maxLength: CHAT_TEXT_LIMIT` → `chatInput.ts:29-45,120-185` 输入时按码点截断；`core/social.ts:97-101 prepareOnlineChatText` 发送前再限；
 *            服务端 `social.go:726 cleanChat` ≤ chatMaxLen。CSV 明确「不判定未定义的长度阈值」→ 只记录 rawLen/inputLen/sentLen 与内容一致性（记录与输入框 value 相同），不硬判 120。
 *   - 等待全部 pollUntil 产品状态（面板/tab 选中/输入值/记录新增且文本一致/输入清空）；固定 sleep 仅交互防抖（≤280ms）。
 *   - 硬断言只读产品运行态/DOM：频道切中、输入值、记录文本+self、输入框清空；toast 仅作失败归因；每行 problems 数组 + 末尾 toEqual([])。
 *   - 证据成对 >1KB：每行 before/typed/sent + 收尾；result.json 增量中文 steps/shots。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(roam) 成功（失败 → scene skip 全行）；closeIntro；ensureInput ok（失败 → input skip 全行）；
 *            读 state 确认 remote=true && locId=roam && locKind=city（否则 state/scene skip 全行）；closeAllVisiblePanels；截 00-env-roam.png
 *   A 组 RN-1127-0583 公共频道发送消息
 *      前置：openChatPanel 成功（否则 input skip 0583/0584/0585）；切 global tab（公共）成功（否则 input skip 三行）
 *      动作：截 01-chat-global-before.png（空输入）→ 输入 `公共频道测试<stamp>` → 截 02-chat-global-typed.png
 *            → Enter 发送 → 轮询记录新增且文本一致 → 截 03-chat-global-sent.png
 *      断言：tabs 含 global；activeTab=global；input.disabled=false；记录文本===发送文本且 data-self=true；输入框清空；problems=[]
 *   B 组 RN-1127-0584 单字符消息的实际发送表现
 *      前置：聊天打开且 global 选中；轮询输入框为空（否则聚焦清空并记录）
 *      动作：截 04-chat-single-before.png → 输入单字符 Z → observeDraft 记录实际输入（value/码点）→ 截 05-chat-single-typed.png
 *            → Enter 发送 → 轮询记录新增文本 Z → 截 06-chat-single-sent.png
 *      断言：输入 value==="Z"；发送成功记录行文本==="Z" 且 self=true；输入框清空；problems=[]
 *   C 组 RN-1127-0585 较长消息输入与发送的实际表现
 *      前置：聊天打开且 global 选中；轮询输入框为空
 *      动作：截 07-chat-long-before.png → 输入 133 码点长文本（长消息<stamp> + A×N）→ observeDraft 记录 rawLen/inputLen/truncated → 截 08-chat-long-typed.png
 *            → Enter 发送（期望文本=输入框实际值 trim）→ 轮询记录新增且文本一致 → 截 09-chat-long-sent.png
 *      断言：输入 value 非空且码点数≤原始码点数；发送成功且记录文本===输入框值、data-self=true；输入框清空；problems=[]；不硬判 120
 *   Z 收尾（finally 必跑）
 *      动作：closeChatPanel → closeAllVisiblePanels → 截 10-chat-closed.png → 截 99-restored.png → attach/save
 *      断言（finally 后统一）：badShots=[]；三行 executed；各 problems=[]；0583/0585 matched=true；0584 input=Z 且 text=Z；unmetRows=[]
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：initTestEnv(roam) 失败或非城内（locId/kind 不符，场景未就绪）
 *   - state：非联机态（联机前置未满足）
 *   - inventory：无
 *   - input：ensureInput 失败；聊天面板/global 频道 tab 打不开；输入框禁用
 *
 * 资源预算：无一次性世界资源；不改背包/现金/身份/小队；仅向公共频道发送 3 条测试消息（时间戳唯一文本，避免与历史记录混淆）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env-roam.png、01-chat-global-before.png、02-chat-global-typed.png、03-chat-global-sent.png、04-chat-single-before.png、
 *   05-chat-single-typed.png、06-chat-single-sent.png、07-chat-long-before.png、08-chat-long-typed.png、09-chat-long-sent.png、
 *   10-chat-closed.png、99-restored.png
 *
 * 断言顺序：边执行边截图/落盘 → finally 收尾 → unmetRows 非空 跳过用例 → 截图完整性 → 三行 executed → 各 problems=[] →
 *           0583/0585 matched=true → 0584 input=Z/text=Z → unmetRows===[]。
 * 预期耗时：1–2 分钟（init roam 15–40s + 三行输入发送 15–35s + 截图/收尾；test.setTimeout 240s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { readSoloState, closeAllVisiblePanels } from "../flows/b09-dev-b09-06.mjs";
import {
  openChatPanel, closeChatPanel, selectChatTab, readOnlineChat, focusChatInput, typeChatDraft, submitChatByEnter,
  uniqueChatText, summarizeChatState,
} from "../flows/b09-dev-b09-09.mjs";
import { buildLongChatText, buildSingleCharText, observeDraft } from "../flows/b09-dev-b09-11.mjs";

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

const CASE_ID = "ROW-436";
const ROW_0583 = "RN-1127-0583";
const ROW_0584 = "RN-1127-0584";
const ROW_0585 = "RN-1127-0585";
const SCENE_ROAM = "roam";

const steps = [];
const shots = [];
const unmetRows = [];
const rows = { [ROW_0583]: { status: "pending" }, [ROW_0584]: { status: "pending" }, [ROW_0585]: { status: "pending" } };
const summary = { wi: "DEV-B09-11", caseId: CASE_ID, rows, observed: {}, cleanup: {}, limitations: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: "RN-1127-0583~0585",
      name: "RN-1127-0583~0585｜公共频道发送消息 / 单字符消息的实际发送表现 / 较长消息输入与发送的实际表现",
      module: "存档与联机", wi: "DEV-B09-11",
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
  for (const id of [ROW_0583, ROW_0584, ROW_0585]) if (!unmetRows.some((r) => r.id === id)) markRowFailed(testInfo, id, kind, reason);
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
const rowMessage = (matched) => (matched ? { ...matched, matched: true } : { matched: false, text: "", self: null });
const waitInputEmpty = async (page, timeoutMs = 4_000) => {
  const t0 = Date.now();
  let st = await readOnlineChat(page);
  while (st.open && (st.input?.value ?? "") !== "" && Date.now() - t0 < timeoutMs) {
    await page.waitForTimeout(120);
    st = await readOnlineChat(page);
  }
  if (st.open && (st.input?.value ?? "") !== "") {
    await focusChatInput(page);
    await page.keyboard.press("Control+A").catch(() => undefined);
    await page.keyboard.press("Backspace").catch(() => undefined);
    await page.waitForTimeout(160);
    st = await readOnlineChat(page);
  }
  return { cleared: (st.input?.value ?? "") === "", state: st };
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-436｜HUD聊天ESC菜单与语音快捷", () => {
  test("RN-1127-0583~0585｜公共频道发送消息 / 单字符消息的实际发送表现 / 较长消息输入与发送的实际表现", async ({ game }, testInfo) => {
    test.setTimeout(240_000);
    const { page } = game;
    saveResult(testInfo);

    try {
      await test.step("S0 联机城内场景与输入前置", async () => {
        const init = await initTestEnv(page, SCENE_ROAM, { force: false, ensureOnFoot: true, testInfo, why: CASE_ID });
        if (!init.ok) {
          addStep(testInfo, "S0 场景初始化", "failed", `initTestEnv(${SCENE_ROAM}) 失败：${init.reason ?? "unknown"}`);
          markAllRows(testInfo, "scene", `initTestEnv(${SCENE_ROAM}) 失败（${init.reason ?? "unknown"}）`);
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
        summary.observed.env = { remote: st.remote === true, locId: st.locId, locKind: st.locKind, hasServer: st.hasServer === true, realm: st.realm, openidPresent: Boolean(st.openid), identity: st.pIdentity };
        if (st.remote !== true || st.locId !== SCENE_ROAM || st.locKind !== "city") {
          addStep(testInfo, "S0 联机城内核对", "failed", `非联机城内态（remote=${st.remote} locId=${st.locId ?? "无"} kind=${st.locKind ?? "无"}）`);
          markAllRows(testInfo, "scene", `非联机城内态（remote=${st.remote} locId=${st.locId ?? "无"} kind=${st.locKind ?? "无"}）`);
          { const failMsg = `前置未满足： 非联机城内态（locId=${st.locId ?? "无"} kind=${st.locKind ?? "无"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        await shot(page, testInfo, "00-env-roam.png", "联机迈阿密城内场景就绪");
        addStep(testInfo, "S0 联机城内场景与输入前置", "passed",
          `场景=${st.locId}(${st.locKind}) 联机=${st.remote ? "是" : "否"} 州服=${st.hasServer ? "是" : "否"} 身份=${st.pIdentity ?? "无"}`);
      });

      await test.step("A 组 RN-1127-0583 公共频道发送消息", async () => {
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const opened = await openChatPanel(page, { timeoutMs: 6_000 });
        if (!opened.ok || !opened.state?.card) {
          markRowFailed(testInfo, ROW_0583, "input", `聊天面板未打开（${opened.reason ?? "unknown"}）`);
          markRowFailed(testInfo, ROW_0584, "input", `聊天面板未打开（${opened.reason ?? "unknown"}）`);
          markRowFailed(testInfo, ROW_0585, "input", `聊天面板未打开（${opened.reason ?? "unknown"}）`);
          return;
        }
        const problems = [];
        const tabs = (opened.state.tabs ?? []).map((t) => ({ id: t.id, label: t.label }));
        if (!tabs.some((t) => t.id === "global")) problems.push(`频道列表缺少公共（实际=${tabs.map((t) => t.id).join("/") || "无"}）`);
        const sel = await selectChatTab(page, "global", { timeoutMs: 4_000 });
        const selState = sel.state ?? await readOnlineChat(page);
        if (!sel.ok || selState?.activeTab !== "global") {
          markRowFailed(testInfo, ROW_0583, "input", `公共频道未选中（${sel.reason ?? selState?.activeTab ?? "unknown"}）`);
          markRowFailed(testInfo, ROW_0584, "input", `公共频道未选中（${sel.reason ?? selState?.activeTab ?? "unknown"}）`);
          markRowFailed(testInfo, ROW_0585, "input", `公共频道未选中（${sel.reason ?? selState?.activeTab ?? "unknown"}）`);
          return;
        }
        if (selState?.input?.disabled) problems.push(`公共频道输入禁用（提示=${selState.permissionNote || selState.disabledHint || "无"}）`);
        await shot(page, testInfo, "01-chat-global-before.png", "公共频道（输入消息前）");
        const text = uniqueChatText("公共频道测试");
        const typed = await typeChatDraft(page, text, { delay: 30 });
        const typedState = typed.state ?? await readOnlineChat(page);
        const inputValue = typedState?.input?.value ?? "";
        await shot(page, testInfo, "02-chat-global-typed.png", "公共频道输入消息（未发送）");
        const sent = await submitChatByEnter(page, { timeoutMs: 20_000, expectText: text });
        await shot(page, testInfo, "03-chat-global-sent.png", "公共频道发送后记录");
        const matched = sent.matched;
        if (!typed.ok) problems.push(`输入消息失败（${typed.reason ?? "unknown"}）`);
        if (inputValue !== text) problems.push(`输入框内容=${inputValue || "空"}（期望 ${text}）`);
        if (!matched) problems.push(`公共频道记录未出现一致消息（${sent.reason ?? "unknown"}；toasts=${(sent.toasts ?? []).slice(-2).join("|") || "无"}）`);
        else if (matched.self !== true) problems.push(`公共频道消息行自己标记=${matched.self}（期望 true）`);
        if (!sent.cleared) problems.push(`发送后输入框未清空（value=${String(sent.state?.input?.value ?? "").slice(0, 20) || "空"}）`);
        rows[ROW_0583] = {
          status: "executed",
          tabs,
          channel: { activeTab: selState?.activeTab ?? null, inputDisabled: selState?.input?.disabled === true, permissionNote: selState?.permissionNote ?? "" },
          text, inputValue,
          message: rowMessage(matched),
          sentCleared: sent.cleared === true,
          toasts: sent.toasts ?? [],
          problems,
          sourceMap: "公共 tab(global) → realmSocialCommand chat.send(channel=public) → social.view → applySocial 写入 mirror → 记录 data-self=true",
          visualEvidence: ["screenshot:01-chat-global-before.png", "screenshot:02-chat-global-typed.png", "screenshot:03-chat-global-sent.png"],
        };
        addStep(testInfo, "0583 公共频道发送消息", problems.length ? "failed" : "passed",
          `频道=${selState?.activeTab ?? "无"} 输入=${inputValue.slice(0, 24) || "空"} 发送=${matched ? "成功" : "失败"} 文本=${matched?.text ?? "无"} 自己标记=${matched?.self ?? "无"} problems=${problems.join("；") || "无"}`);
      });

      await test.step("B 组 RN-1127-0584 单字符消息的实际发送表现", async () => {
        const cur = await readOnlineChat(page);
        if (!cur.open || !cur.card) {
          const reopened = await openChatPanel(page, { timeoutMs: 6_000 });
          if (!reopened.ok || !reopened.state?.card) {
            markRowFailed(testInfo, ROW_0584, "input", `聊天面板未打开（${reopened.reason ?? "unknown"}）`);
            return;
          }
          await selectChatTab(page, "global", { timeoutMs: 4_000 });
        } else if (cur.activeTab !== "global") {
          const sel = await selectChatTab(page, "global", { timeoutMs: 4_000 });
          if (!sel.ok) {
            markRowFailed(testInfo, ROW_0584, "input", `公共频道未选中（${sel.reason ?? "unknown"}）`);
            return;
          }
        }
        const cleared = await waitInputEmpty(page);
        const problems = [];
        await shot(page, testInfo, "04-chat-single-before.png", "单字符消息输入前（输入框空）");
        const text = buildSingleCharText();
        const typed = await typeChatDraft(page, text, { delay: 40 });
        const typedState = typed.state ?? await readOnlineChat(page);
        const draft = observeDraft(text, typedState);
        if (!cleared.cleared) problems.push("输入前输入框未清空，可能残留上一条草稿");
        if (!typed.ok) problems.push(`输入单字符失败（${typed.reason ?? "unknown"}）`);
        if (draft.inputValue !== text) problems.push(`输入框内容=${draft.inputValue || "空"}（期望 ${text}）`);
        await shot(page, testInfo, "05-chat-single-typed.png", "单字符消息输入后（未发送）");
        const sent = await submitChatByEnter(page, { timeoutMs: 20_000, expectText: text });
        await shot(page, testInfo, "06-chat-single-sent.png", "单字符消息发送后记录");
        const matched = sent.matched;
        if (!matched) problems.push(`单字符消息记录未出现（${sent.reason ?? "unknown"}；toasts=${(sent.toasts ?? []).slice(-2).join("|") || "无"}）`);
        else if (matched.self !== true) problems.push(`单字符消息行自己标记=${matched.self}（期望 true）`);
        if (matched && matched.text !== text) problems.push(`记录消息内容=${matched.text || "空"}（期望 ${text}）`);
        if (!sent.cleared) problems.push(`发送后输入框未清空（value=${String(sent.state?.input?.value ?? "").slice(0, 20) || "空"}）`);
        rows[ROW_0584] = {
          status: "executed",
          channel: { activeTab: typedState?.activeTab ?? null },
          input: draft,
          send: { ok: matched != null, cleared: sent.cleared === true, matched: matched != null, toasts: sent.toasts ?? [] },
          message: rowMessage(matched),
          problems,
          csvDiffNote: "CSV 0584 单字符：记录输入框实际表现（value=Z、码点 1）与发送后记录内容 Z；不判定未定义的长度阈值",
          visualEvidence: ["screenshot:04-chat-single-before.png", "screenshot:05-chat-single-typed.png", "screenshot:06-chat-single-sent.png"],
        };
        addStep(testInfo, "0584 单字符消息的实际发送表现", problems.length ? "failed" : "passed",
          `输入值=${draft.inputValue || "空"} 输入码点=${draft.inputLen} 发送=${matched ? "成功" : "失败"} 记录文本=${matched?.text ?? "无"} 自己标记=${matched?.self ?? "无"} 清空=${sent.cleared ? "是" : "否"} problems=${problems.join("；") || "无"}`);
      });

      await test.step("C 组 RN-1127-0585 较长消息输入与发送的实际表现", async () => {
        const cur = await readOnlineChat(page);
        if (!cur.open || !cur.card) {
          const reopened = await openChatPanel(page, { timeoutMs: 6_000 });
          if (!reopened.ok || !reopened.state?.card) {
            markRowFailed(testInfo, ROW_0585, "input", `聊天面板未打开（${reopened.reason ?? "unknown"}）`);
            return;
          }
          await selectChatTab(page, "global", { timeoutMs: 4_000 });
        } else if (cur.activeTab !== "global") {
          const sel = await selectChatTab(page, "global", { timeoutMs: 4_000 });
          if (!sel.ok) {
            markRowFailed(testInfo, ROW_0585, "input", `公共频道未选中（${sel.reason ?? "unknown"}）`);
            return;
          }
        }
        const cleared = await waitInputEmpty(page);
        const problems = [];
        await shot(page, testInfo, "07-chat-long-before.png", "较长消息输入前（输入框空）");
        const stamp = `${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
        const rawText = buildLongChatText(stamp, { lead: "长消息", fill: "A", totalCodePoints: 133 });
        const typed = await typeChatDraft(page, rawText, { delay: 5, timeoutMs: 6_000 });
        const typedState = typed.state ?? await readOnlineChat(page);
        const draft = observeDraft(rawText, typedState);
        if (!cleared.cleared) problems.push("输入前输入框未清空，可能残留上一条草稿");
        if (!typed.ok) problems.push(`输入长消息失败（${typed.reason ?? "unknown"}）`);
        if (!draft.nonEmpty) problems.push("长消息输入后输入框为空");
        if (draft.inputLen > draft.rawLen) problems.push(`输入框码点=${draft.inputLen} 大于原始=${draft.rawLen}`);
        await shot(page, testInfo, "08-chat-long-typed.png", "较长消息输入后（未发送）");
        const expectText = String(draft.inputValue).trim();
        const sent = await submitChatByEnter(page, { timeoutMs: 20_000, expectText });
        await shot(page, testInfo, "09-chat-long-sent.png", "较长消息发送后记录");
        const matched = sent.matched;
        const sentLen = [...String(matched?.text ?? expectText)].length;
        if (!expectText) problems.push("输入框实际值为空，无法发送");
        if (!matched) problems.push(`较长消息记录未出现与输入值一致的行（${sent.reason ?? "unknown"}；输入码点=${draft.inputLen}；toasts=${(sent.toasts ?? []).slice(-2).join("|") || "无"}）`);
        else {
          if (matched.text !== expectText) problems.push(`记录文本与输入框值不一致（记录码点=${sentLen} 输入码点=${[...expectText].length}）`);
          if (matched.self !== true) problems.push(`较长消息行自己标记=${matched.self}（期望 true）`);
        }
        if (!sent.cleared) problems.push(`发送后输入框未清空（value=${String(sent.state?.input?.value ?? "").slice(0, 20) || "空"}）`);
        rows[ROW_0585] = {
          status: "executed",
          channel: { activeTab: typedState?.activeTab ?? null },
          input: draft,
          expectText,
          sentLen,
          send: { ok: matched != null, cleared: sent.cleared === true, matched: matched != null, toasts: sent.toasts ?? [] },
          message: rowMessage(matched),
          problems,
          csvDiffNote: "CSV 0585 较长消息：输入 133 码点，按产品码点上限（CHAT_TEXT_LIMIT/realm chatMaxChars=120，core/util/chatText.ts:3）实际截断；不硬判 120，只记录 rawLen/inputLen/sentLen 与内容一致性",
          visualEvidence: ["screenshot:07-chat-long-before.png", "screenshot:08-chat-long-typed.png", "screenshot:09-chat-long-sent.png"],
        };
        summary.limitations.push(`0585 记录：原始 ${draft.rawLen} 码点 → 输入框实际 ${draft.inputLen} 码点（截断=${draft.truncated ? "是" : "否"}）→ 发送记录 ${sentLen} 码点；源码上限 CHAT_TEXT_LIMIT=realmRules.multiplayerDefaults.chatMaxChars（120），CSV 不判定未定义长度阈值`);
        addStep(testInfo, "0585 较长消息输入与发送的实际表现", problems.length ? "failed" : "passed",
          `原始=${draft.rawLen} 码点 输入=${draft.inputLen} 码点（截断=${draft.truncated ? "是" : "否"}） 发送记录=${sentLen} 码点 发送=${matched ? "成功" : "失败"} 自己标记=${matched?.self ?? "无"} 清空=${sent.cleared ? "是" : "否"} problems=${problems.join("；") || "无"}`);
      });
    } finally {
      try {
        await closeChatPanel(page).catch(() => ({ ok: false }));
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        if (!page.isClosed()) await shot(page, testInfo, "10-chat-closed.png", "收尾：关闭聊天面板").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
        summary.cleanup.panelsAfter = await page.evaluate(() => { return [...document.querySelectorAll("#ui .panel[data-panel]")].filter((e) => e.getClientRects().length > 0).map((e) => e.dataset.panel); }).catch(() => []);
        if (!page.isClosed()) await shot(page, testInfo, "99-restored.png", "收尾：面板关闭").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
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
    expect(rows[ROW_0583]?.status ?? "", "0583 行应实际执行").toBe("executed");
    expect(rows[ROW_0584]?.status ?? "", "0584 行应实际执行").toBe("executed");
    expect(rows[ROW_0585]?.status ?? "", "0585 行应实际执行").toBe("executed");
    expect(rows[ROW_0583]?.problems ?? ["missing"], `0583 公共频道问题：${(rows[ROW_0583]?.problems ?? []).join("；") || "无"}`).toEqual([]);
    expect(rows[ROW_0583]?.message?.matched ?? false, "0583 公共频道消息应出现在记录中").toBe(true);
    expect(rows[ROW_0584]?.input?.inputValue ?? "", "0584 单字符输入框实际值应为 Z").toBe("Z");
    expect(rows[ROW_0584]?.message?.text ?? "", "0584 单字符消息记录内容应为 Z").toBe("Z");
    expect(rows[ROW_0584]?.problems ?? ["missing"], `0584 单字符问题：${(rows[ROW_0584]?.problems ?? []).join("；") || "无"}`).toEqual([]);
    expect(rows[ROW_0585]?.problems ?? ["missing"], `0585 长消息问题：${(rows[ROW_0585]?.problems ?? []).join("；") || "无"}`).toEqual([]);
    expect(rows[ROW_0585]?.message?.matched ?? false, "0585 长消息应出现在记录中").toBe(true);
    expect(unmetRows, "三行业务均应执行（多行 spec 不允许跳过行冒充通过）").toEqual([]);
  });
});
