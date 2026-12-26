/**
 * ROW-435 RN-1127-0580~0582｜小队频道发送消息 / 警用频道发送消息 / 附近频道发送消息
 * 一句话目的：联机真实聊天链路覆盖三个频道：motel 用产品大厅接口建 1 人小队后小队频道发送（记录出现一致消息）→
 *             城内 GM setup 切海湾巡警后警用频道发送（经场景 host party.chat 广播并出现记录）→ 城内切「当前地点」（server nearby）频道发送。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test / 一次前置（两段场景：motel → roam）：initTestEnv(motel) 先完成 0580（组队仅 motel/tavern 允许），退出临时小队后再 initTestEnv(roam) 完成 0581/0582；
 *     selfScene（test.use scene:false + cases.json selfScene:true）；不改背包/现金；身份仅 0581 GM setup 并在行后/finally 恢复。
 *   - 源码口径（D:\codes\redname @ 47d35716ec）：
 *       频道 tabs `ui/panels/socialChatData.ts:184-191`：global 公共 / location 当前地点 / party 小队 / police 警用 / clan 帮派 / private 私信；
 *       CSV「附近频道」= 当前 UI 标签「当前地点」（location → `net/realmSocial.ts:127` 映射服务端 nearby）；「公共」= global→public。
 *       0580 前置「联机档已组队」：客户端无建队 UI（`backend/remote/social.ts` 无 createParty，仅 `net/gen/contract.gen.ts:574-584` 契约）；
 *         用产品大厅接口 `g.act("realm.command",{action:"party.create",data:{}})`（`net/realmClient.ts:1165-1335 run` 调用 + party. 后 `refreshDomains(["party"])`）；
 *         服务端 `party_route.go:15-49 validatePartyRoutes` 仅允许 map/tavern/settlement 调整小队 → motel（tavern）可建；
 *         小队频道发送 `social.go:589-611` 只校验成员身份（1 人队可发），`social.go:780-787` notify 成员 → `social_view.go:160-170` 小队频道流 → A 端记录 data-self=true。
 *         0580 完成后在 motel 调 `g.backend.social.leaveParty()`（`backend/remote/social.ts:225-233`）退出临时小队恢复基线。
 *       0581 前置「身份具有警用频道权限」：`socialChatData.ts:64` `onlineChatBlock` 要求 `g.p.identity === "police"`；城内入职 `police/index.ts:280-292 joinPoliceBlock`；
 *         `flows/g1-dev-g1-11.mjs#ensurePolice`（GM `g.backend.gm.switchIdentity("police")`，setup；记录 identityBefore 并恢复）。
 *         发送链路：`social.ts:55-84` → `g.act("party.chat",{channel:"police",text})` → `net/realmClient.ts:1348-1353` 需 downstream 转发 `party.chat` →
 *         `net/host.ts:2961 localParty.handleCommand` → `net/party.ts:988-1015 sendChat`（校验 me.telemetry.identity==="police"，fromId=me.publicId）
 *         → onSend `chat` → `net/client.ts:1292` → `core/systems/party.ts:377-383 pushOnlineChatMirror` → 警察频道记录出现一致文本；
 *         因 host fromId=publicId ≠ lobby openid，警察频道行 data-self 可能为 false（实际值记录 limitations，只硬断言记录文本+sender 出现）。
 *       0582 前置「联机档已在城内」：`initTestEnv(roam)`（locId=roam/locKind=city）；nearby 需路由 active+pod（`social.go:613-623`、`social_view.go:138-145`）→ chat.send(nearby) → social.view → 记录 data-self=true。
 *       0581 切警员后产品模态教学卡会先消费 Enter：`core/systems/hints.ts:104-121`（city_roles/become_cop）、
 *         `ui-shared/panelHints.ts:160-190`（状态提示 required:true 打开 hintCard）、`ui/panels/hintCard.ts:71-78`（Enter 确认）、
 *         `ui/panels.ts:449-451` + `render/input.ts:962-993`（模态卡期间全局聊天热键不生效）；openChatFor435 先点产品「知道了」再真实 Enter 打开聊天。
 *       身份基线：`net/host.ts:2275`（回 motel 设 free）、`net/host.ts:2287-2292`（进城把 free/非 native 设为 civilian）；
 *         GM 仅 civilian/criminal/police（`core/systems/tools.ts:579-600`、`server/gamesvr/room.ts:6271-6278`），故 0581 与收尾以城内基线身份作恢复目标。
 *   - 全部等待 pollUntil 产品状态（ES 面板/scene/tab 选中/输入框可用/记录新增且文本一致/身份回读/party 快照）；固定 sleep 仅交互防抖（≤280ms）。
 *   - 硬断言只读产品运行态/DOM：切中频道、输入可用/受限、消息记录文本与 self、cooldown 无；文案只 info/记录。
 *   - 证据成对 >1KB：env motel → 小队 before/typed/sent → env roam → 警用 before/typed/sent → 附近 before/typed/sent → chat-closed → 99-restored；result.json 增量中文 steps/shots。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(motel,{force:false,ensureOnFoot:true}) 成功（失败 → scene skip 全行）；closeIntro；ensureInput ok（失败 → input skip 全行）；
 *            读 state 确认 remote=true && locId=motel；记录 identityBefore/party 基线；截 00-env-motel.png
 *      断言：联机 motel 就绪
 *   A 组 RN-1127-0580 小队频道发送消息
 *      前置：createSoloParty（产品大厅接口 setup；失败 → 0580 state skip）
 *      动作：openChatPanel → 读 tabs 含 party → 切 party tab（截 01-chat-party-before.png）→ 输入消息（截 02-typed）→ Enter 发送（截 03-sent）
 *            → closeChatPanel → leavePartySolo 退出临时小队
 *      断言：tabs 含 party；activeTab=party；输入可用；记录新增行文本===发送文本且 data-self=true；输入框清空；退出小队成功；problems=[]
 *   B 组 RN-1127-0581 警用频道发送消息
 *      前置：closeAllVisiblePanels；initTestEnv(roam,{force:false,ensureOnFoot:true}) 成功且 remote=true/locId=roam/locKind=city（失败 → 0581/0582 scene skip）；
 *            closeIntro；ensureInput；closeAllVisiblePanels；截 04-env-roam.png；ensurePolice 成功且 identity=police（失败 → 0581 state skip）
 *      动作：openChatPanel → 读 tabs 含 police → 切 police tab（permission 空、input 可用；截 05-police-before）→ 输入（截 06-typed）→ Enter 发送（截 07-sent）
 *            → closeChatPanel → restoreIdentityTo(identityBefore)
 *      断言：tabs 含 police；activeTab=police；input.disabled=false 且无受限提示；记录新增行文本一致（记录 self 实际值）；输入框清空；problems=[]
 *   C 组 RN-1127-0582 附近频道发送消息
 *      前置：0581 后身份恢复；聊天关闭
 *      动作：openChatPanel → 读 tabs 含 location（UI 标签「当前地点」）→ 切 location tab（截 08-nearby-before）→ 输入（截 09-typed）→ Enter 发送（截 10-sent）
 *            → closeChatPanel → 截 11-chat-closed.png
 *      断言：tabs 含 location；activeTab=location；输入可用；记录新增行文本一致且 data-self=true；输入框清空；problems=[]
 *   Z 收尾（finally 必跑）
 *      动作：closeChatPanel/closeAllVisiblePanels → 身份不在基线则 restoreIdentityTo → 残留小队（若在城内先回 motel）leavePartySolo → 回读 identity/party/panels → 截 99-restored.png → attach/save
 *      断言（finally 后统一）：badShots=[]；三行 executed；各 problems=[]；0580/0581/0582 matched=true；identityRestored=true；partyLeft=true；unmetRows=[]
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：initTestEnv(motel/roam) 失败，或 roam 非城内（场景未就绪）
 *   - state：非联机 motel/roam 态；0580 临时小队建立失败；0581 ensurePolice 失败/非警员身份
 *   - inventory：无
 *   - input：ensureInput 失败；聊天面板/频道 tab 打不开；输入框禁用或点击失效
 *
 * 资源预算：无一次性世界资源；不改背包/现金；0580 临时 1 人小队在 motel 创建并在发送后退出；0581 仅 GM setup 切巡警并在行后/finally 恢复基线身份。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env-motel.png、01-chat-party-before.png、02-chat-party-typed.png、03-chat-party-sent.png、04-env-roam.png、
 *   05-chat-police-before.png、06-chat-police-typed.png、07-chat-police-sent.png、08-chat-nearby-before.png、
 *   09-chat-nearby-typed.png、10-chat-nearby-sent.png、11-chat-closed.png、99-restored.png
 *
 * 断言顺序：边执行边截图/落盘 → finally 收尾 → unmetRows 非空 跳过用例 → 截图完整性 → 三行 executed → 各 problems=[] →
 *           0580/0581/0582 matched=true → identityRestored=true → partyLeft=true → unmetRows===[]。
 * 预期耗时：2–3.5 分钟（init motel 10–30s + 小队建退/发送 15–30s + travel roam 15–40s + ensurePolice 5–10s + 警用/附近发送 15–30s + 恢复/收尾；test.setTimeout 360s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { readSoloState, closeAllVisiblePanels } from "../flows/b09-dev-b09-06.mjs";
import {
  openChatPanel, closeChatPanel, readOnlineChat, typeChatDraft, submitChatByEnter, createSoloParty, leavePartySolo,
  readPartySnapshot, uniqueChatText, summarizeChatState,
} from "../flows/b09-dev-b09-09.mjs";
import { readIdentity, probeChannelTab, restoreIdentityTo } from "../flows/b09-dev-b09-10.mjs";
import { ensurePolice } from "../flows/g1-dev-g1-11.mjs";
import { pollUntil } from "../flows/poll.mjs";

// 切警员/入城后 checkState 会弹模态教学卡（city_roles/become_cop），Enter 先确认卡片而不打开聊天。
// 按产品 UI 点「知道了」再重试真实 Enter，不改频道/消息硬断言。
const HINT_ACK_SEL = '#ui .panel[data-panel="hintCard"] [data-rn-component="hint-card-view"] button[data-role="acknowledge"]';
const ackHintCardFor435 = async (page) => {
  const btn = page.locator(HINT_ACK_SEL).first();
  if (!(await btn.isVisible().catch(() => false))) return false;
  await btn.click({ timeout: 2_000 }).catch(() => undefined);
  await btn.waitFor({ state: "hidden", timeout: 2_000 }).catch(() => undefined);
  const gone = !(await btn.isVisible().catch(() => false));
  log("聊天前置确认模态提示卡", `已确认=${gone ? "是" : "否"}`);
  return gone;
};
const openChatFor435 = async (page, { timeoutMs = 6_000 } = {}) => {
  const perAttempt = Math.max(1_800, Math.round(timeoutMs / 2));
  let opened = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await ackHintCardFor435(page);
    opened = await openChatPanel(page, { timeoutMs: perAttempt });
    const st = opened.state ?? await readOnlineChat(page);
    log("聊天面板打开", `尝试=${attempt} 打开=${opened.ok} 面板=${(st?.panelIds ?? []).join("/") || "无"} 原因=${opened.reason ?? "无"}`);
    if (opened.ok || (st.open === true && st.card === true)) return { ...opened, ok: true, state: st, attempts: attempt };
    if (attempt < 3) {
      await ackHintCardFor435(page);
      await page.waitForTimeout(260);
    }
  }
  return { ...opened, attempts: 3 };
};

// GM 切警员后服务端还会异步补发身份/装备（部署 toast「身份/装备补发中」），期间产品会关闭场景面板；
// 只轮询聊天面板连续可见，避免把这段异步重发期当成稳定检查点。
const waitChatStableFor435 = async (page, { timeoutMs = 3_000 } = {}) => {
  let steady = 0;
  const hit = await pollUntil(() => readOnlineChat(page), (s) => {
    steady = s?.open === true && s?.card === true ? steady + 1 : 0;
    return steady >= 6;
  }, { timeoutMs, pollMs: 220, label: "chat-stable", log: false });
  return Boolean(hit.ok);
};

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

const CASE_ID = "ROW-435";
const ROW_0580 = "RN-1127-0580";
const ROW_0581 = "RN-1127-0581";
const ROW_0582 = "RN-1127-0582";
const SCENE_MOTEL = "motel";
const SCENE_ROAM = "roam";

const steps = [];
const shots = [];
const unmetRows = [];
const rows = { [ROW_0580]: { status: "pending" }, [ROW_0581]: { status: "pending" }, [ROW_0582]: { status: "pending" } };
const summary = { wi: "DEV-B09-10", caseId: CASE_ID, rows, observed: {}, setup: {}, cleanup: {}, limitations: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: "RN-1127-0580~0582",
      name: "RN-1127-0580~0582｜小队频道发送消息 / 警用频道发送消息 / 附近频道发送消息",
      module: "存档与联机", wi: "DEV-B09-10",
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
  for (const id of [ROW_0580, ROW_0581, ROW_0582]) if (!unmetRows.some((r) => r.id === id)) markRowFailed(testInfo, id, kind, reason);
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

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-435｜HUD聊天ESC菜单与语音快捷", () => {
  test("RN-1127-0580~0582｜小队频道发送消息 / 警用频道发送消息 / 附近频道发送消息", async ({ game }, testInfo) => {
    test.setTimeout(360_000);
    const { page } = game;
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
        summary.observed.envMotel = { remote: st.remote === true, locId: st.locId, locKind: st.locKind, hasServer: st.hasServer === true, realm: st.realm, openidPresent: Boolean(st.openid) };
        if (st.remote !== true || st.locId !== SCENE_MOTEL) {
          addStep(testInfo, "S0 联机 motel 核对", "failed", `非联机 motel 态（remote=${st.remote} locId=${st.locId ?? "无"}）`);
          markAllRows(testInfo, "state", `非联机 motel 态（remote=${st.remote} locId=${st.locId ?? "无"}）`);
          { const failMsg = `前置未满足： 非联机 motel 态（remote=${st.remote} locId=${st.locId ?? "无"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        const id0 = await readIdentity(page);
        summary.observed.identityBefore = id0.identity ?? st.pIdentity ?? "civilian";
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const partyBase = await readPartySnapshot(page);
        summary.observed.partyBefore = { partyId: partyBase.partyId, memberCount: partyBase.memberCount };
        await shot(page, testInfo, "00-env-motel.png", "联机火烈鸟礁场景就绪");
        addStep(testInfo, "S0 联机 motel 场景与输入前置", "passed",
          `场景=${st.locId}(${st.locKind ?? "无"}) 联机=${st.remote ? "是" : "否"} 州服=${st.hasServer ? "是" : "否"} 身份基线=${summary.observed.identityBefore} 小队基线=${partyBase.partyId ? `${partyBase.memberCount}人` : "无"}`);
      });

      await test.step("A 组 RN-1127-0580 小队频道发送消息", async () => {
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const partySetup = await createSoloParty(page, { timeoutMs: 15_000 });
        summary.setup.partyFor0580 = {
          ok: partySetup.ok, already: partySetup.already === true, method: partySetup.method, error: partySetup.error ?? null,
          before: partySetup.before ? { partyId: partySetup.before.partyId, memberCount: partySetup.before.memberCount } : null,
          after: partySetup.after ? { partyId: partySetup.after.partyId, members: partySetup.after.members, leaderOpenId: partySetup.after.leaderOpenId, memberCount: partySetup.after.memberCount } : null,
        };
        if (!partySetup.ok) {
          markRowFailed(testInfo, ROW_0580, "state", `联机档已组队前置建立失败（${partySetup.error ?? "unknown"}）`);
          return;
        }
        const opened = await openChatFor435(page, { timeoutMs: 6_000 });
        if (!opened.ok || !opened.state?.card) {
          markRowFailed(testInfo, ROW_0580, "input", `聊天面板未打开（${opened.reason ?? "unknown"}）`);
          return;
        }
        const problems = [];
        const tabs = (opened.state.tabs ?? []).map((t) => ({ id: t.id, label: t.label }));
        if (!tabs.some((t) => t.id === "party")) problems.push(`频道列表缺少小队（实际=${tabs.map((t) => t.id).join("/") || "无"}）`);
        const probe = await probeChannelTab(page, "party", { timeoutMs: 4_000 });
        if (!probe.ok || probe.activeTab !== "party") problems.push(`小队频道未选中（active=${probe.activeTab ?? "无"}）`);
        if (probe.inputDisabled) problems.push(`小队频道输入禁用（提示=${probe.permissionNote || probe.disabledHint || "无"}）`);
        await shot(page, testInfo, "01-chat-party-before.png", "小队频道（输入消息前）");
        const text = uniqueChatText("小队频道测试");
        const typed = await typeChatDraft(page, text, { delay: 30 });
        const typedState = typed.state ?? await readOnlineChat(page);
        const inputValue = typedState?.input?.value ?? "";
        await shot(page, testInfo, "02-chat-party-typed.png", "小队频道输入消息（未发送）");
        const sent = await submitChatByEnter(page, { timeoutMs: 20_000, expectText: text });
        await shot(page, testInfo, "03-chat-party-sent.png", "小队频道发送后记录");
        const matched = sent.matched;
        if (!typed.ok) problems.push(`输入消息失败（${typed.reason ?? "unknown"}）`);
        if (inputValue !== text) problems.push(`输入框内容=${inputValue || "空"}（期望 ${text}）`);
        if (!matched) problems.push(`小队频道记录未出现一致消息（${sent.reason ?? "unknown"}；toasts=${(sent.toasts ?? []).slice(-2).join("|") || "无"}）`);
        else if (matched.self !== true) problems.push(`小队频道消息行自己标记=${matched.self}（期望 true）`);
        if (!sent.cleared) problems.push(`发送后输入框未清空（value=${String(sent.state?.input?.value ?? "").slice(0, 20) || "空"}）`);
        await closeChatPanel(page).catch(() => ({ ok: false }));
        const left = await leavePartySolo(page, { timeoutMs: 12_000 }).catch((e) => ({ ok: false, already: false, error: String(e?.message ?? e) }));
        summary.cleanup.leaveAfter0580 = { ok: left.ok === true, already: left.already === true, error: left.error ?? null, afterPartyId: left.after?.partyId ?? "" };
        if (!left.ok) problems.push(`退出临时小队失败（${left.error ?? "unknown"}）`);
        const partyAfter = await readPartySnapshot(page);
        rows[ROW_0580] = {
          status: "executed",
          partySetup: summary.setup.partyFor0580,
          tabs,
          channel: { activeTab: probe.activeTab, inputDisabled: probe.inputDisabled, note: probe.permissionNote || probe.disabledHint || "" },
          text, inputValue,
          message: rowMessage(matched),
          sentCleared: sent.cleared === true,
          toasts: sent.toasts ?? [],
          partyAfter: { partyId: partyAfter.partyId, memberCount: partyAfter.memberCount },
          problems,
          sourceMap: "联机 motel 经产品大厅接口 realm.command party.create 建 1 人小队 → 小队频道 chat.send(party) → social.view 回显（social.go:589-611,780-787）",
          visualEvidence: ["screenshot:01-chat-party-before.png", "screenshot:02-chat-party-typed.png", "screenshot:03-chat-party-sent.png"],
        };
        addStep(testInfo, "0580 小队频道发送消息", problems.length ? "failed" : "passed",
          `小队=${partySetup.after?.partyId || "无"}(${partySetup.after?.memberCount ?? 0}人) 频道=${probe.activeTab ?? "无"} 输入=${inputValue.slice(0, 20) || "空"} 发送=${matched ? "成功" : "失败"} 文本=${matched?.text ?? "无"} 自己标记=${matched?.self ?? "无"} 退出小队=${left.ok ? "成功" : "失败"} problems=${problems.join("；") || "无"}`);
      });

      let cityReady = false;
      let identityCity = null;
      await test.step("B 组前置 RN-1127-0581/0582 迁移到联机城内（roam）", async () => {
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const init2 = await initTestEnv(page, SCENE_ROAM, { force: false, ensureOnFoot: true, testInfo, why: `${CASE_ID}:city` });
        if (!init2.ok) {
          addStep(testInfo, "B 组迁移城内", "failed", `initTestEnv(${SCENE_ROAM}) 失败：${init2.reason ?? "unknown"}`);
          markRowFailed(testInfo, ROW_0581, "scene", `initTestEnv(${SCENE_ROAM}) 失败（${init2.reason ?? "unknown"}）`);
          markRowFailed(testInfo, ROW_0582, "scene", `initTestEnv(${SCENE_ROAM}) 失败（${init2.reason ?? "unknown"}）`);
          return;
        }
        await closeIntro(page);
        const ub2 = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub2.ok) {
          addStep(testInfo, "B 组输入可用", "failed", `ensureInput 失败：${ub2.reason ?? "unknown"}`);
          markRowFailed(testInfo, ROW_0581, "input", `ensureInput 失败（${ub2.reason ?? "unknown"}）`);
          markRowFailed(testInfo, ROW_0582, "input", `ensureInput 失败（${ub2.reason ?? "unknown"}）`);
          return;
        }
        const stCity = await readSoloState(page);
        summary.observed.envRoam = { remote: stCity.remote === true, locId: stCity.locId, locKind: stCity.locKind, hasServer: stCity.hasServer === true, identity: stCity.pIdentity };
        identityCity = stCity.pIdentity === "free" ? "civilian" : (stCity.pIdentity || "civilian");
        summary.observed.identityCity = identityCity;
        if (stCity.remote !== true || stCity.locId !== SCENE_ROAM || stCity.locKind !== "city") {
          addStep(testInfo, "B 组城内联机核对", "failed", `非联机城内态（remote=${stCity.remote} locId=${stCity.locId ?? "无"} kind=${stCity.locKind ?? "无"}）`);
          markRowFailed(testInfo, ROW_0581, "scene", `非联机城内态（locId=${stCity.locId ?? "无"} kind=${stCity.locKind ?? "无"}）`);
          markRowFailed(testInfo, ROW_0582, "scene", `非联机城内态（locId=${stCity.locId ?? "无"} kind=${stCity.locKind ?? "无"}）`);
          return;
        }
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        await shot(page, testInfo, "04-env-roam.png", "联机迈阿密城内（警用/附近频道前置）");
        cityReady = true;
        addStep(testInfo, "B 组迁移城内", "passed", `场景=${stCity.locId}(${stCity.locKind}) 联机=${stCity.remote ? "是" : "否"} 身份=${stCity.pIdentity ?? "无"}`);
      });

      await test.step("C 组 RN-1127-0581 警用频道发送消息", async () => {
        if (!cityReady) {
          if (!unmetRows.some((r) => r.id === ROW_0581)) markRowFailed(testInfo, ROW_0581, "scene", "未进入联机城内");
          return;
        }
        const identityBefore = identityCity || "civilian";
        const pol = await ensurePolice(page, { timeoutMs: 15_000 }).catch((e) => ({ ok: false, method: "ensurePolice-error", gm: { ok: false, error: String(e?.message ?? e).slice(0, 160) }, last: null }));
        const idAfterGm = await readIdentity(page);
        summary.setup.police = { ok: pol.ok === true, method: pol.method ?? "gm", identityBefore, identityAfter: idAfterGm.identity ?? null, gm: pol.gm ?? null, last: pol.last ?? null };
        if (!pol.ok || idAfterGm.identity !== "police") {
          markRowFailed(testInfo, ROW_0581, "state", `警员身份前置失败（identity=${idAfterGm.identity ?? "无"} ensurePolice=${pol.ok ? "ok" : "fail"} gm=${pol.gm?.error ?? "无"}）`);
        } else {
          const opened = await openChatFor435(page, { timeoutMs: 6_000 });
          if (!opened.ok || !opened.state?.card) {
            markRowFailed(testInfo, ROW_0581, "input", `聊天面板未打开（${opened.reason ?? "unknown"}）`);
          } else {
            const problems = [];
            const tabs = (opened.state.tabs ?? []).map((t) => ({ id: t.id, label: t.label }));
            await waitChatStableFor435(page);
            if (!tabs.some((t) => t.id === "police")) problems.push(`频道列表缺少警用（实际=${tabs.map((t) => t.id).join("/") || "无"}）`);
            const probe = await probeChannelTab(page, "police", { timeoutMs: 4_000 });
            if (!probe.ok || probe.activeTab !== "police") problems.push(`警用频道未选中（active=${probe.activeTab ?? "无"}）`);
            if (probe.inputDisabled) problems.push(`警员身份下警用频道输入禁用（提示=${probe.permissionNote || probe.disabledHint || "无"}）`);
            if (probe.permissionNote) problems.push(`警员身份下警用频道仍显示受限提示（${probe.permissionNote}）`);
            await shot(page, testInfo, "05-chat-police-before.png", "警用频道（警员身份，输入消息前）");
            const text = uniqueChatText("警用频道测试");
            const typed = await typeChatDraft(page, text, { delay: 30 });
            const typedState = typed.state ?? await readOnlineChat(page);
            const inputValue = typedState?.input?.value ?? "";
            await shot(page, testInfo, "06-chat-police-typed.png", "警用频道输入消息（未发送）");
            let sent = await submitChatByEnter(page, { timeoutMs: 20_000, expectText: text });
            if (!sent.matched && sent.state?.open !== true) {
              const reopened = await openChatFor435(page, { timeoutMs: 6_000 });
              if (reopened.ok) {
                const reProbe = await probeChannelTab(page, "police", { timeoutMs: 4_000 });
                const st = await readOnlineChat(page);
                const matched = [...(st.messages ?? [])].reverse().find((m) => m.text === text) ?? null;
                log("警用频道记录补读", `面板=${(st.panelIds ?? []).join("/") || "无"} 频道=${reProbe.activeTab ?? "无"} 文本一致=${matched ? "是" : "否"}`);
                sent = { ...sent, matched, state: st, reason: matched ? null : sent.reason, reopened: true };
              }
            }
            await shot(page, testInfo, "07-chat-police-sent.png", "警用频道发送后记录");
            const matched = sent.matched;
            if (!typed.ok) problems.push(`输入消息失败（${typed.reason ?? "unknown"}）`);
            if (inputValue !== text) problems.push(`输入框内容=${inputValue || "空"}（期望 ${text}）`);
            if (!matched) problems.push(`警用频道记录未出现一致消息（${sent.reason ?? "unknown"}；toasts=${(sent.toasts ?? []).slice(-2).join("|") || "无"}）`);
            if (matched && matched.self !== true) {
              summary.limitations.push("0581 警用频道消息行自己标记不是 true：party.chat(police) 经场景 host PartyCoordinator.sendChat 广播，fromId=host publicId（net/party.ts:992-1005）≠ lobby openid；按记录文本一致性断言并记录实际 self 标记");
            }
            if (!sent.cleared) problems.push(`发送后输入框未清空（value=${String(sent.state?.input?.value ?? "").slice(0, 20) || "空"}）`);
            rows[ROW_0581] = {
              status: "executed",
              identityBefore, identityWhile: "police",
              setup: summary.setup.police,
              tabs,
              channel: { activeTab: probe.activeTab, inputDisabled: probe.inputDisabled, permissionNote: probe.permissionNote, disabledHint: probe.disabledHint },
              text, inputValue,
              message: rowMessage(matched),
              sentCleared: sent.cleared === true,
              toasts: sent.toasts ?? [],
              problems,
              sourceMap: "party.chat(police)→RealmLink.send(downstream)→Online.send→host localParty.handleCommand→net/party.ts:988-1015 sendChat→onSend chat→pushOnlineChatMirror",
              visualEvidence: ["screenshot:05-chat-police-before.png", "screenshot:06-chat-police-typed.png", "screenshot:07-chat-police-sent.png"],
            };
            addStep(testInfo, "0581 警用频道发送消息", problems.length ? "failed" : "passed",
              `身份=${idAfterGm.identity} 频道=${probe.activeTab ?? "无"} 输入=${inputValue.slice(0, 20) || "空"} 发送=${matched ? "成功" : "失败"} 文本=${matched?.text ?? "无"} 自己标记=${matched?.self ?? "无"} 提示=${probe.permissionNote || "无"} problems=${problems.join("；") || "无"}`);
            await closeChatPanel(page).catch(() => ({ ok: false }));
          }
        }
        const restore = await restoreIdentityTo(page, identityBefore, { timeoutMs: 8_000 }).catch((e) => ({ ok: false, before: null, after: null, method: "restore-error", error: String(e?.message ?? e) }));
        summary.cleanup.identityRestore = { ok: restore.ok === true, before: restore.before ?? null, after: restore.after ?? null, method: restore.method ?? "restore", target: identityBefore, error: restore.error ?? null };
        if (!restore.ok) summary.limitations.push(`0581 身份恢复失败（当前=${restore.after ?? "未知"}，目标=${identityBefore}；${restore.error ?? "unknown"}）`);
      });

      await test.step("D 组 RN-1127-0582 附近频道发送消息", async () => {
        if (!cityReady) {
          if (!unmetRows.some((r) => r.id === ROW_0582)) markRowFailed(testInfo, ROW_0582, "scene", "未进入联机城内");
          return;
        }
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const opened = await openChatFor435(page, { timeoutMs: 6_000 });
        if (!opened.ok || !opened.state?.card) {
          markRowFailed(testInfo, ROW_0582, "input", `聊天面板未打开（${opened.reason ?? "unknown"}）`);
          return;
        }
        const problems = [];
        const tabs = (opened.state.tabs ?? []).map((t) => ({ id: t.id, label: t.label }));
        if (!tabs.some((t) => t.id === "location")) problems.push(`频道列表缺少当前地点/附近（实际=${tabs.map((t) => t.id).join("/") || "无"}）`);
        const locationLabel = tabs.find((t) => t.id === "location")?.label ?? "";
        const probe = await probeChannelTab(page, "location", { timeoutMs: 4_000 });
        if (!probe.ok || probe.activeTab !== "location") problems.push(`当前地点频道未选中（active=${probe.activeTab ?? "无"}）`);
        if (probe.inputDisabled) problems.push(`当前地点频道输入禁用（提示=${probe.permissionNote || probe.disabledHint || "无"}）`);
        await shot(page, testInfo, "08-chat-nearby-before.png", "当前地点/附近频道（输入消息前）");
        const text = uniqueChatText("附近频道测试");
        const typed = await typeChatDraft(page, text, { delay: 30 });
        const typedState = typed.state ?? await readOnlineChat(page);
        const inputValue = typedState?.input?.value ?? "";
        await shot(page, testInfo, "09-chat-nearby-typed.png", "当前地点/附近频道输入消息（未发送）");
        const sent = await submitChatByEnter(page, { timeoutMs: 20_000, expectText: text });
        await shot(page, testInfo, "10-chat-nearby-sent.png", "当前地点/附近频道发送后记录");
        const matched = sent.matched;
        if (!typed.ok) problems.push(`输入消息失败（${typed.reason ?? "unknown"}）`);
        if (inputValue !== text) problems.push(`输入框内容=${inputValue || "空"}（期望 ${text}）`);
        if (!matched) problems.push(`当前地点频道记录未出现一致消息（${sent.reason ?? "unknown"}；toasts=${(sent.toasts ?? []).slice(-2).join("|") || "无"}）`);
        else if (matched.self !== true) problems.push(`当前地点频道消息行自己标记=${matched.self}（期望 true）`);
        if (!sent.cleared) problems.push(`发送后输入框未清空（value=${String(sent.state?.input?.value ?? "").slice(0, 20) || "空"}）`);
        rows[ROW_0582] = {
          status: "executed",
          locId: SCENE_ROAM, locKind: "city",
          tabs,
          channel: { activeTab: probe.activeTab, tabLabel: locationLabel, inputDisabled: probe.inputDisabled, permissionNote: probe.permissionNote, disabledHint: probe.disabledHint },
          text, inputValue,
          message: rowMessage(matched),
          sentCleared: sent.cleared === true,
          toasts: sent.toasts ?? [],
          problems,
          sourceMap: "当前地点 tab(location) → realmSocialCommand chat.send(channel=nearby) → social.view 含 nearby 流（route active+pod）→ 记录 data-self=true",
          csvDiffNote: "CSV「附近频道」= 当前 UI 标签「当前地点」（tab id location → server nearby；realmSocial.ts:127）；按实际标签与频道记录断言",
          visualEvidence: ["screenshot:08-chat-nearby-before.png", "screenshot:09-chat-nearby-typed.png", "screenshot:10-chat-nearby-sent.png"],
        };
        addStep(testInfo, "0582 附近频道发送消息", problems.length ? "failed" : "passed",
          `频道=${probe.activeTab ?? "无"}(${locationLabel || "无标签"}) 输入=${inputValue.slice(0, 20) || "空"} 发送=${matched ? "成功" : "失败"} 文本=${matched?.text ?? "无"} 自己标记=${matched?.self ?? "无"} problems=${problems.join("；") || "无"}`);
        await closeChatPanel(page).catch(() => ({ ok: false }));
        await shot(page, testInfo, "11-chat-closed.png", "收尾：关闭聊天面板");
      });
    } finally {
      try {
        await closeChatPanel(page).catch(() => ({ ok: false }));
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const baseline = summary.observed.identityCity || "civilian";
        const idNow = await readIdentity(page).catch(() => ({ identity: null, locId: null }));
        if (idNow.identity && idNow.identity !== baseline) {
          const r2 = await restoreIdentityTo(page, baseline, { timeoutMs: 8_000 }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          summary.cleanup.identityRestore = { ok: r2.ok === true, before: idNow.identity, after: r2.after ?? null, method: r2.method ?? "finally", target: baseline, error: r2.error ?? null };
        } else if (!summary.cleanup.identityRestore) {
          summary.cleanup.identityRestore = { ok: idNow.identity === baseline, before: idNow.identity, after: idNow.identity, method: "already", target: baseline, error: null };
        }
        let partyNow = await readPartySnapshot(page).catch(() => null);
        if (partyNow?.partyId) {
          const loc = (await readIdentity(page).catch(() => ({ locId: null }))).locId;
          if (loc === SCENE_ROAM || loc === "city") {
            const back = await initTestEnv(page, SCENE_MOTEL, { force: false, ensureOnFoot: false, testInfo, why: `${CASE_ID}:cleanup` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
            summary.cleanup.backToMotel = { ok: back.ok === true, reason: back.reason ?? null };
          }
          const left = await leavePartySolo(page, { timeoutMs: 12_000 }).catch((e) => ({ ok: false, already: false, error: String(e?.message ?? e) }));
          summary.cleanup.partyLeave = { ok: left.ok === true, already: left.already === true, error: left.error ?? null, afterPartyId: left.after?.partyId ?? "" };
        } else if (!summary.cleanup.partyLeave) {
          summary.cleanup.partyLeave = { ok: true, already: true, error: null, afterPartyId: "" };
        }
        partyNow = await readPartySnapshot(page).catch(() => null);
        const idEnd = await readIdentity(page).catch(() => ({ identity: null }));
        summary.cleanup.partyLeft = !(partyNow?.partyId);
        summary.cleanup.identityRestored = idEnd.identity === baseline;
        summary.cleanup.panelsAfter = await page.evaluate(() => { return [...document.querySelectorAll("#ui .panel[data-panel]")].filter((e) => e.getClientRects().length > 0).map((e) => e.dataset.panel); }).catch(() => []);
        if (!page.isClosed()) await shot(page, testInfo, "99-restored.png", "收尾：面板关闭、身份恢复、临时小队已退出").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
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
    expect(rows[ROW_0580]?.status ?? "", "0580 行应实际执行").toBe("executed");
    expect(rows[ROW_0581]?.status ?? "", "0581 行应实际执行").toBe("executed");
    expect(rows[ROW_0582]?.status ?? "", "0582 行应实际执行").toBe("executed");
    expect(rows[ROW_0580]?.problems ?? ["missing"], `0580 小队频道问题：${(rows[ROW_0580]?.problems ?? []).join("；") || "无"}`).toEqual([]);
    expect(rows[ROW_0580]?.message?.matched ?? false, "0580 小队频道消息应出现在记录中").toBe(true);
    expect(rows[ROW_0581]?.problems ?? ["missing"], `0581 警用频道问题：${(rows[ROW_0581]?.problems ?? []).join("；") || "无"}`).toEqual([]);
    expect(rows[ROW_0581]?.message?.matched ?? false, "0581 警用频道消息应出现在记录中").toBe(true);
    expect(rows[ROW_0582]?.problems ?? ["missing"], `0582 附近频道问题：${(rows[ROW_0582]?.problems ?? []).join("；") || "无"}`).toEqual([]);
    expect(rows[ROW_0582]?.message?.matched ?? false, "0582 当前地点/附近频道消息应出现在记录中").toBe(true);
    expect(summary.cleanup?.identityRestored ?? false, "收尾应恢复身份到基线").toBe(true);
    expect(summary.cleanup?.partyLeft ?? false, "收尾应无残留临时小队").toBe(true);
    expect(unmetRows, "三行业务均应执行（多行 spec 不允许跳过行冒充通过）").toEqual([]);
  });
});
