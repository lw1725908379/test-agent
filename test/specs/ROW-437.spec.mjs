/**
 * ROW-437 RN-1127-0586~0588｜较长消息输入与发送的实际表现 / 聊天输入时不触发移动开火成交 / HUD数值随状态变化
 * 一句话目的：联机真实聊天与 HUD 链路：① 长文本（133 码点）输入截断实际值与发送记录一致性；② 运行时站到可交互对象前，
 *             Enter 开聊天输入 WASD/E/数字键全部进入聊天框且角色不移动、不开火、不触发交互/成交；③ 单账号 1 人小队内记录 HUD
 *             血量卡/罗盘/快捷栏/小队卡片基线，疾跑后记录体力与 HUD 实测（源码当前仅游泳耗体力按实记录 limitation），GM 自伤后
 *             血量与血量卡数值同步下降，GM 回血；队友状态变化（需第二真人）未覆盖仅写 limitation。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test / 一次前置（两段场景：motel 建 1 人小队 → roam 城内完成三行）：initTestEnv(motel,{force:false}) → createSoloParty（产品大厅接口 setup）→
 *     initTestEnv(roam,{force:false,ensureOnFoot:true})；selfScene（test.use scene:false + cases.json selfScene:true）；不改背包/现金/商店。
 *   - 源码口径（D:\codes\redname @ 47d35716ec）：
 *       0586 同 0585：`core/util/chatText.ts:3,28-38`（CHAT_TEXT_LIMIT=realmRules.multiplayerDefaults.chatMaxChars=120；limitChatText 按码点）；
 *            `chatInput.ts:29-45,120-185` 输入按码点截断；`social.ts:55-84` → `realmSocial.ts:121-150`（chat.send public）→ `core/social.ts:153-190` 回显；不硬判 120。
 *       0587 `render/input.ts:839-841 typing()`（activeElement 为文本输入时世界 onKeyDown 直接 return）、`:923-930`、`:978-986`（面板打开期世界输入停用）；
 *            `chatInput.ts:120-185` 键入字符进 input；可交互对象前站位：运行时枚举 `loc.inter` → `flows/stand.mjs:57-105 resolveStand`（TP/朝向校验，isFacingOk 用 readInReach）
 *            → `readWorldInputSnapshot`/`diffWorldSnapshots`（位移≤0.3m、lastShotT/武器/弹药/槽位不变、现金/背包不变、仅 chat 面板、无可交互/交易面板）。
 *       0588 HUD：`ui/hud.ts:120-170,459-483`（布局/体力 showSwimBar=swimming||stamina<100 → .hud-swim-stamina on，ring visible=visible&&stamina<100）；
 *            `ui/hudStatus.ts:303-377`（selfVitals.update：health=displayCombatInt(hp)、track aria-valuenow、metaPills squadN=max(0,members-1)）；
 *            `ui-components/web/hud/vitals/index.ts:170-345`（.rn-pc-vitals.is-hud / .rn-pc-vitals-track[aria-valuenow] / .rn-pc-vitals-hp-cur / pill-text）；
 *            `ui-components/web/hud/compass/index.ts:252-285`（.rn-pc-compass[data-rn-component=compass]，HUD canvas）；`quickbar/index.ts:196-320`（.rn-pc-quick-item .is-empty/.is-filled）；
 *            `ui/hudParty.ts:176-240`（队友卡片=成员排除自己）；`core/world/movement.ts:518-544`（当前源码仅游泳消耗体力；陆上疾跑不扣体力，实测记录 limitation）；
 *            HP 变化用 GM `selfDamage({amount:20})`（受击 setup，走真实 damage/hurt；finally `gmHeal` 回血）；1 人小队经产品大厅接口 `party.create`（motel/tavern 允许）。
 *   - 全部等待 pollUntil 产品状态（记录新增且文本一致/输入值/HUD aria-valuenow 与文本变化/stamina 采样）；固定 sleep 仅按键防抖（≤300ms）。
 *   - 硬断言只读产品运行态/DOM；每行 problems 数组 + 末尾 toEqual([])；0588 对 HP 变化与 HUD 同步真断言，stamina 按实测记录并写 limitation；unmetRows 守卫。
 *   - 证据成对 >1KB：env → 0586 before/typed/sent/closed → 可交互站位 → 0587 before/typed/closed → HUD 基线/疾跑后/自伤后 → 99-restored；result.json 增量中文 steps/shots。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(motel) 成功且 remote=true/locId=motel（失败 → scene/state skip 全行）；createSoloParty（产品大厅接口 setup，失败仅影响 0588，记录 summary.setup.party）→
 *            initTestEnv(roam) 成功且 remote=true/locId=roam/locKind=city（失败 → scene skip 全行）；closeIntro；ensureInput ok（失败 → input skip 全行）；
 *            closeAllVisiblePanels；读 party 快照；截 00-env-roam.png
 *      动作：记录 observed.envMotel/envRoam/setup.party/partyAfterTravel
 *   A 组 RN-1127-0586 较长消息输入与发送的实际表现
 *      前置：openChatPanel 成功（否则 input skip 0586）；切 global 成功（否则 input skip 0586）
 *      动作：截 01-chat-long-before.png → 输入 133 码点长文本（长消息<stamp>+A×N）→ observeDraft → 截 02-chat-long-typed.png
 *            → Enter 发送（期望=输入框实际值 trim）→ 轮询记录新增且文本一致 → 截 03-chat-long-sent.png → closeChatPanel → 截 04-chat-closed.png
 *      断言：input 非空且码点≤原始；记录文本===输入框值且 data-self=true；输入框清空；problems=[]；不硬判 120
 *   B 组 RN-1127-0587 聊天输入时不触发移动开火成交
 *      前置：standNearInteractable 成功（resolveStand ok 且 readInReach inReach=true；失败 → state skip 0587）；截 05-interactable-stand.png；
 *            openChatPanel 成功且切 global（输入可用；失败 → input skip 0587）
 *      动作：聚焦输入框；记录开聊前世界菜单快照 → 快照 A → 键入 `wasde123`（WASD/E/数字键）→ 读聊天输入 value → 截 06-chat-guard-before/07-chat-guard-typed
 *            → 快照 B → 差分（位移/开火/成交/面板/世界菜单）→ closeChatPanel → 截 08-chat-guard-closed.png
 *      断言：聊天输入 value==="wasde123"；noMove（位移≤0.3m）；noFire（lastShotT/武器/弹药/槽位不变）；noTrade（现金/背包不变、无新增非聊天面板）；problems=[]
 *   C 组 RN-1127-0588 HUD数值随状态变化
 *      前置：party 快照 partyId 非空且含本人（否则 state skip 0588）；prepareRoamRunSpot（findOpenSpot 实时查 + tpToPoint 校验；失败 → scene skip 0588）
 *      动作：readChatHudState 基线（血量卡/罗盘/快捷栏/小队卡片）→ 截 09-hud-before-sprint.png → 开阔点按住 W+Shift 疾跑（sprintSample，≤520ms，finally 松键）
 *            → 读 stamina 与 HUD 体力显示 → 截 10-hud-stamina-after-sprint.png → GM selfDamage(20) → 轮询产品 hp+armor 与 HUD 血量卡同步下降
 *            → 截 11-hud-after-hp.png
 *      断言：HUD 基线齐全（血量卡 visible+trackNow、罗盘 visible+canvas、快捷栏 slots>0）；疾跑进入 sprinting 且记录体力实际（下降则 HUD 同步，未下降记源码 limitation）；
 *            hpDrop>0、hudUpdated=true、hudMatchesRaw=true；problems=[]
 *   Z 收尾（finally 必跑）
 *      动作：松键 → closeChatPanel/closeAllVisiblePanels → GM gmHeal 回血并回读 → 若仍有临时小队则回 motel 并 leavePartySolo → closeAllVisiblePanels → 截 99-restored.png → attach/save
 *      断言（finally 后统一）：badShots=[]；三行 executed；各 problems=[]；0586 matched=true；0587 noMove/noFire/noTrade=true 且 inputValue=wasde123；
 *           0588 hpDrop>0、hudUpdated=true、sprinting=true；cleanup.partyLeft=true；unmetRows=[]
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：initTestEnv(motel/roam) 失败或 roam 非城内；0588 找不到开阔点（findOpenSpot/tpToPoint 失败）
 *   - state：非联机态；0587 找不到可站立可交互对象；0588 不在小队内（party 快照无本人）
 *   - inventory：无
 *   - input：ensureInput 失败；聊天面板/公共频道 tab 打不开；输入框禁用
 *
 * 资源预算：无一次性世界资源；不改背包/现金/商店；GM 仅 setup/收尾：临时 1 人小队（产品大厅接口创建，收尾退出）、开阔点 TP（findOpenSpot 校验）、
 *          selfDamage 20（受击 setup，finally gmHeal 回血并回读）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env-roam.png、01-chat-long-before.png、02-chat-long-typed.png、03-chat-long-sent.png、04-chat-closed.png、05-interactable-stand.png、
 *   06-chat-guard-before.png、07-chat-guard-typed.png、08-chat-guard-closed.png、09-hud-before-sprint.png、10-hud-stamina-after-sprint.png、
 *   11-hud-after-hp.png、99-restored.png
 *
 * 断言顺序：边执行边截图/落盘 → finally 收尾 → unmetRows 非空 跳过用例 → 截图完整性 → 三行 executed → 各 problems=[] →
 *           0586 matched=true → 0587 noMove/noFire/noTrade/inputValue → 0588 hpDrop>0/hudUpdated/sprinting → cleanup.partyLeft → unmetRows===[]。
 * 预期耗时：2.5–4.5 分钟（init motel 10–30s + 建队 1–3s + travel roam 15–40s + 聊天 10–20s + 站位 5–20s + 聊天守卫输入 5–10s +
 *            开阔点/疾跑/自伤/HUD 15–30s + 清理回 motel/退队 15–40s；test.setTimeout 420s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { gmHeal } from "../flows/gm.mjs";
import { readSoloState, closeAllVisiblePanels } from "../flows/b09-dev-b09-06.mjs";
import {
  openChatPanel, closeChatPanel, selectChatTab, readOnlineChat, focusChatInput, typeChatDraft, submitChatByEnter,
  readWorldInputSnapshot, diffWorldSnapshots, readPartySnapshot, createSoloParty, leavePartySolo, uniqueChatText, summarizeChatState,
} from "../flows/b09-dev-b09-09.mjs";
import { buildLongChatText, observeDraft } from "../flows/b09-dev-b09-11.mjs";
import {
  readChatHudState, standNearInteractable, sprintSample, prepareRoamRunSpot, selfDamageAndObserveHud,
} from "../flows/b09-dev-b09-12.mjs";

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

const CASE_ID = "ROW-437";
const ROW_0586 = "RN-1127-0586";
const ROW_0587 = "RN-1127-0587";
const ROW_0588 = "RN-1127-0588";
const SCENE_MOTEL = "motel";
const SCENE_ROAM = "roam";
const GUARD_KEYS = "wasde123";

const steps = [];
const shots = [];
const unmetRows = [];
const rows = { [ROW_0586]: { status: "pending" }, [ROW_0587]: { status: "pending" }, [ROW_0588]: { status: "pending" } };
const summary = { wi: "DEV-B09-12", caseId: CASE_ID, rows, observed: {}, setup: {}, cleanup: {}, limitations: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: "RN-1127-0586~0588",
      name: "RN-1127-0586~0588｜较长消息输入与发送的实际表现 / 聊天输入时不触发移动开火成交 / HUD数值随状态变化",
      module: "存档与联机", wi: "DEV-B09-12",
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
  for (const id of [ROW_0586, ROW_0587, ROW_0588]) if (!unmetRows.some((r) => r.id === id)) markRowFailed(testInfo, id, kind, reason);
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

test.describe("ROW-437｜HUD聊天ESC菜单与语音快捷", () => {
  test("RN-1127-0586~0588｜较长消息输入与发送的实际表现 / 聊天输入时不触发移动开火成交 / HUD数值随状态变化", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { page } = game;
    saveResult(testInfo);

    try {
      await test.step("S0 联机 motel → 城内场景与输入前置（含 0588 临时 1 人小队 setup）", async () => {
        const init = await initTestEnv(page, SCENE_MOTEL, { force: false, ensureOnFoot: true, testInfo, why: CASE_ID });
        if (!init.ok) {
          addStep(testInfo, "S0 场景初始化", "failed", `initTestEnv(${SCENE_MOTEL}) 失败：${init.reason ?? "unknown"}`);
          markAllRows(testInfo, "scene", `initTestEnv(${SCENE_MOTEL}) 失败（${init.reason ?? "unknown"}）`);
          { const failMsg = `前置未满足： 场景初始化失败（${init.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        await closeIntro(page);
        const st0 = await readSoloState(page);
        summary.observed.envMotel = { remote: st0.remote === true, locId: st0.locId, locKind: st0.locKind, hasServer: st0.hasServer === true, identity: st0.pIdentity };
        if (st0.remote !== true || st0.locId !== SCENE_MOTEL) {
          addStep(testInfo, "S0 联机 motel 核对", "failed", `非联机 motel 态（remote=${st0.remote} locId=${st0.locId ?? "无"}）`);
          markAllRows(testInfo, "state", `非联机 motel 态（remote=${st0.remote} locId=${st0.locId ?? "无"}）`);
          { const failMsg = `前置未满足： 非联机 motel 态（remote=${st0.remote} locId=${st0.locId ?? "无"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const partySetup = await createSoloParty(page, { timeoutMs: 15_000 });
        summary.setup.party = {
          ok: partySetup.ok, already: partySetup.already === true, method: partySetup.method, error: partySetup.error ?? null,
          before: partySetup.before ? { partyId: partySetup.before.partyId, memberCount: partySetup.before.memberCount } : null,
          after: partySetup.after ? { partyId: partySetup.after.partyId, members: partySetup.after.members, leaderOpenId: partySetup.after.leaderOpenId, memberCount: partySetup.after.memberCount } : null,
        };
        const init2 = await initTestEnv(page, SCENE_ROAM, { force: false, ensureOnFoot: true, testInfo, why: `${CASE_ID}:city` });
        if (!init2.ok) {
          addStep(testInfo, "S0 迁移城内", "failed", `initTestEnv(${SCENE_ROAM}) 失败：${init2.reason ?? "unknown"}`);
          markAllRows(testInfo, "scene", `initTestEnv(${SCENE_ROAM}) 失败（${init2.reason ?? "unknown"}）`);
          { const failMsg = `前置未满足： 迁移城内失败（${init2.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) {
          addStep(testInfo, "S0 输入可用", "failed", `ensureInput 失败：${ub.reason ?? "unknown"}`);
          markAllRows(testInfo, "input", `ensureInput 失败（${ub.reason ?? "unknown"}）`);
          { const failMsg = `前置未满足： 输入被阻塞（${ub.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        const st = await readSoloState(page);
        summary.observed.envRoam = { remote: st.remote === true, locId: st.locId, locKind: st.locKind, hasServer: st.hasServer === true, identity: st.pIdentity };
        if (st.remote !== true || st.locId !== SCENE_ROAM || st.locKind !== "city") {
          addStep(testInfo, "S0 联机城内核对", "failed", `非联机城内态（remote=${st.remote} locId=${st.locId ?? "无"} kind=${st.locKind ?? "无"}）`);
          markAllRows(testInfo, "scene", `非联机城内态（remote=${st.remote} locId=${st.locId ?? "无"} kind=${st.locKind ?? "无"}）`);
          { const failMsg = `前置未满足： 非联机城内态（locId=${st.locId ?? "无"} kind=${st.locKind ?? "无"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        const partyAfterTravel = await readPartySnapshot(page);
        summary.observed.partyAfterTravel = { partyId: partyAfterTravel.partyId, memberCount: partyAfterTravel.memberCount, members: partyAfterTravel.members };
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        await shot(page, testInfo, "00-env-roam.png", "联机迈阿密城内场景就绪（0586~0588 前置）");
        addStep(testInfo, "S0 联机 motel → 城内场景与输入前置", "passed",
          `motel=${st0.locId}(${st0.locKind ?? "无"}) → roam=${st.locId}(${st.locKind}) 联机=${st.remote ? "是" : "否"} 身份=${st.pIdentity ?? "无"} 临时小队=${summary.setup.party.ok ? (summary.setup.party.after?.partyId || "无") : `建队失败(${summary.setup.party.error ?? "unknown"})`} 城内小队=${partyAfterTravel.partyId ? `${partyAfterTravel.memberCount}人` : "无"}`);
      });

      await test.step("A 组 RN-1127-0586 较长消息输入与发送的实际表现", async () => {
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const opened = await openChatPanel(page, { timeoutMs: 6_000 });
        if (!opened.ok || !opened.state?.card) {
          markRowFailed(testInfo, ROW_0586, "input", `聊天面板未打开（${opened.reason ?? "unknown"}）`);
          return;
        }
        const sel = await selectChatTab(page, "global", { timeoutMs: 4_000 });
        const selState = sel.state ?? await readOnlineChat(page);
        if (!sel.ok || selState?.activeTab !== "global") {
          markRowFailed(testInfo, ROW_0586, "input", `公共频道未选中（${sel.reason ?? selState?.activeTab ?? "unknown"}）`);
          return;
        }
        const problems = [];
        if (selState?.input?.disabled) problems.push(`公共频道输入禁用（提示=${selState.permissionNote || selState.disabledHint || "无"}）`);
        const cleared = await waitInputEmpty(page);
        await shot(page, testInfo, "01-chat-long-before.png", "较长消息输入前（公共频道，输入框空）");
        const stamp = `${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
        const rawText = buildLongChatText(stamp, { lead: "长消息", fill: "A", totalCodePoints: 133 });
        const typed = await typeChatDraft(page, rawText, { delay: 5, timeoutMs: 6_000 });
        const typedState = typed.state ?? await readOnlineChat(page);
        const draft = observeDraft(rawText, typedState);
        if (!cleared.cleared) problems.push("输入前输入框未清空，可能残留上一条草稿");
        if (!typed.ok) problems.push(`输入长消息失败（${typed.reason ?? "unknown"}）`);
        if (!draft.nonEmpty) problems.push("长消息输入后输入框为空");
        if (draft.inputLen > draft.rawLen) problems.push(`输入框码点=${draft.inputLen} 大于原始=${draft.rawLen}`);
        await shot(page, testInfo, "02-chat-long-typed.png", "较长消息输入后（未发送）");
        const expectText = String(draft.inputValue).trim();
        const sent = await submitChatByEnter(page, { timeoutMs: 20_000, expectText });
        await shot(page, testInfo, "03-chat-long-sent.png", "较长消息发送后记录");
        const matched = sent.matched;
        const sentLen = [...String(matched?.text ?? expectText)].length;
        if (!expectText) problems.push("输入框实际值为空，无法发送");
        if (!matched) problems.push(`较长消息记录未出现与输入值一致的行（${sent.reason ?? "unknown"}；输入码点=${draft.inputLen}；toasts=${(sent.toasts ?? []).slice(-2).join("|") || "无"}）`);
        else {
          if (matched.text !== expectText) problems.push(`记录文本与输入框值不一致（记录码点=${sentLen} 输入码点=${[...expectText].length}）`);
          if (matched.self !== true) problems.push(`较长消息行自己标记=${matched.self}（期望 true）`);
        }
        if (!sent.cleared) problems.push(`发送后输入框未清空（value=${String(sent.state?.input?.value ?? "").slice(0, 20) || "空"}）`);
        rows[ROW_0586] = {
          status: "executed",
          channel: { activeTab: selState?.activeTab ?? null },
          input: draft, expectText, sentLen,
          send: { ok: matched != null, cleared: sent.cleared === true, matched: matched != null, toasts: sent.toasts ?? [] },
          message: rowMessage(matched),
          problems,
          csvDiffNote: "CSV 0586 较长消息：输入 133 码点，按产品码点上限（CHAT_TEXT_LIMIT=realmRules.multiplayerDefaults.chatMaxChars=120，core/util/chatText.ts:3）实际截断；不硬判 120，只记录 rawLen/inputLen/sentLen 与内容一致性",
          visualEvidence: ["screenshot:01-chat-long-before.png", "screenshot:02-chat-long-typed.png", "screenshot:03-chat-long-sent.png"],
        };
        summary.limitations.push(`0586 记录：原始 ${draft.rawLen} 码点 → 输入框实际 ${draft.inputLen} 码点（截断=${draft.truncated ? "是" : "否"}）→ 发送记录 ${sentLen} 码点；源码上限 120 仅记录不硬判`);
        addStep(testInfo, "0586 较长消息输入与发送的实际表现", problems.length ? "failed" : "passed",
          `原始=${draft.rawLen} 码点 输入=${draft.inputLen} 码点（截断=${draft.truncated ? "是" : "否"}） 发送记录=${sentLen} 码点 发送=${matched ? "成功" : "失败"} 自己标记=${matched?.self ?? "无"} 清空=${sent.cleared ? "是" : "否"} problems=${problems.join("；") || "无"}`);
        await closeChatPanel(page).catch(() => ({ ok: false }));
        await shot(page, testInfo, "04-chat-closed.png", "较长消息发送后关闭聊天");
      });

      await test.step("B 组 RN-1127-0587 聊天输入时不触发移动开火成交", async () => {
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const stand = await standNearInteractable(page, { maxCandidates: 3 });
        summary.observed.stand = { ok: stand.ok === true, target: stand.target ?? null, attempts: stand.attempts ?? [], reason: stand.reason ?? null };
        if (!stand.ok) {
          markRowFailed(testInfo, ROW_0587, "state", `无法站到可交互对象前（${stand.reason ?? "unknown"}）`);
          return;
        }
        await shot(page, testInfo, "05-interactable-stand.png", `站在可交互对象前（${stand.target?.label || stand.target?.id || "交互物"}）`);
        const beforeOpen = await readWorldInputSnapshot(page);
        const opened = await openChatPanel(page, { timeoutMs: 6_000 });
        if (!opened.ok || !opened.state?.card) {
          markRowFailed(testInfo, ROW_0587, "input", `聊天面板未打开（${opened.reason ?? "unknown"}）`);
          return;
        }
        if (opened.state.activeTab !== "global") {
          const sel = await selectChatTab(page, "global", { timeoutMs: 4_000 });
          if (!sel.ok) {
            markRowFailed(testInfo, ROW_0587, "input", `公共频道未选中（${sel.reason ?? "unknown"}）`);
            return;
          }
        }
        const cur = await readOnlineChat(page);
        if (cur.input?.disabled) {
          markRowFailed(testInfo, ROW_0587, "input", `聊天输入框禁用（提示=${cur.permissionNote || cur.disabledHint || "无"}）`);
          return;
        }
        await focusChatInput(page);
        const problems = [];
        await shot(page, testInfo, "06-chat-guard-before.png", "站在可交互对象前并打开聊天输入框（输入按键前）");
        const guardBefore = await readWorldInputSnapshot(page);
        await page.keyboard.type(GUARD_KEYS, { delay: 60 });
        const typedState = await readOnlineChat(page);
        const inputValue = typedState?.input?.value ?? "";
        await shot(page, testInfo, "07-chat-guard-typed.png", "聊天输入框输入 wasde123 后（未发送）");
        const guardAfter = await readWorldInputSnapshot(page);
        const diff = diffWorldSnapshots(guardBefore, guardAfter);
        if (inputValue !== GUARD_KEYS) problems.push(`游戏按键未全部进入聊天输入框（value=${inputValue || "空"} 期望=${GUARD_KEYS}）`);
        if (!diff.ok) {
          problems.push(`输入期间世界快照读取失败（${diff.reason ?? "unknown"}）`);
        } else {
          if (!diff.noMove) problems.push(`输入期间角色移动 ${diff.distanceMoved} 米（阈值 ≤0.3 米）`);
          if (!diff.noFire) problems.push("输入期间开火/武器状态变化（lastShotT/弹药/槽位变化）");
          if (!diff.noTrade) problems.push(`输入期间触发成交/面板变化（现金=${diff.cashChanged ? "变" : "未变"} 背包=${diff.bagChanged ? "变" : "未变"} 新增面板=${(diff.panelsAdded ?? []).join("/") || "无"}）`);
        }
        await closeChatPanel(page).catch(() => ({ ok: false }));
        await shot(page, testInfo, "08-chat-guard-closed.png", "聊天守卫输入后关闭聊天");
        rows[ROW_0587] = {
          status: "executed",
          interactable: stand.target ? { id: stand.target.id, label: stand.target.label, kind: stand.target.kind, dist: stand.target.dist } : null,
          stand: { ok: stand.ok === true, attempts: stand.attempts ?? [], face: stand.face ?? null },
          inReach: stand.reach?.inReach === true,
          beforeOpen: { locId: beforeOpen.locId, menu: beforeOpen.menu, panels: beforeOpen.panels },
          keysText: GUARD_KEYS,
          inputValue,
          chatState: summarizeChatState(typedState),
          guard: diff,
          menuBefore: guardBefore.menu,
          menuAfter: guardAfter.menu,
          problems,
          sourceMap: "render/input.ts:839-841 typing()（输入框聚焦时世界按键 return）；resolveStand 站位+readInReach；readWorldInputSnapshot/diffWorldSnapshots 守卫对比",
          visualEvidence: ["screenshot:05-interactable-stand.png", "screenshot:06-chat-guard-before.png", "screenshot:07-chat-guard-typed.png", "screenshot:08-chat-guard-closed.png"],
        };
        addStep(testInfo, "0587 聊天输入时不触发移动开火成交", problems.length ? "failed" : "passed",
          `交互物=${stand.target?.label || stand.target?.id || "无"}(${stand.target?.kind || "无"}) 可达=${stand.reach?.inReach ? "是" : "否"} 输入值=${inputValue || "空"} 位移=${diff.distanceMoved ?? "未知"} 米 开火变化=${diff.ok ? (diff.fireChanged ? "有" : "无") : "未知"} 成交变化=${diff.ok ? (diff.tradeChanged ? "有" : "无") : "未知"} 菜单变化=${diff.ok ? (diff.menuChanged ? "有" : "无") : "未知"} problems=${problems.join("；") || "无"}`);
      });

      await test.step("C 组 RN-1127-0588 HUD数值随状态变化", async () => {
        const pNow = await readPartySnapshot(page);
        summary.observed.partyAt0588 = { partyId: pNow.partyId, memberCount: pNow.memberCount, members: pNow.members };
        if (!pNow.partyId || !pNow.openid || !pNow.members.includes(pNow.openid)) {
          markRowFailed(testInfo, ROW_0588, "state", `不在小队内（partyId=${pNow.partyId || "无"} 建立=${summary.setup.party.ok ? "ok" : (summary.setup.party.error ?? "fail")}）`);
          return;
        }
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const runSpot = await prepareRoamRunSpot(page, { minClearance: 6, floorClearance: 4 });
        summary.observed.runSpot = { ok: runSpot.ok === true, reason: runSpot.reason ?? null, point: runSpot.spot?.point ?? null, clearance: runSpot.spot?.clearance ?? null };
        if (!runSpot.ok) {
          markRowFailed(testInfo, ROW_0588, "scene", `找不到开阔点（${runSpot.reason ?? "unknown"}）`);
          return;
        }
        const problems = [];
        const baseHud = await readChatHudState(page);
        await shot(page, testInfo, "09-hud-before-sprint.png", "HUD 基线（个人血量卡/罗盘/快捷栏/小队 HUD）");
        if (!baseHud.ok) problems.push(`HUD 状态读取失败（${baseHud.error ?? "unknown"}）`);
        else {
          if (!baseHud.hudPresent) problems.push("HUD 根节点不可见");
          if (!baseHud.vitals?.present || !baseHud.vitals?.visible) problems.push("个人血量卡不可见");
          if (!baseHud.vitals?.trackNow) problems.push("个人血量卡未读到生命值进度（aria-valuenow）");
          if (!baseHud.compass?.visible || !baseHud.compass?.canvasVisible) problems.push(`HUD 罗盘未显示画布（visible=${baseHud.compass?.visible} canvas=${baseHud.compass?.canvasVisible}）`);
          if (!baseHud.quickbar?.present || !baseHud.quickbar?.visible) problems.push("HUD 快捷栏不可见");
          else if ((baseHud.quickbar.slots ?? []).length === 0) problems.push("HUD 快捷栏无槽位");
        }
        const sprint = await sprintSample(page, { sprintMs: 520, timeoutMs: 2_000 });
        const hudAfterSprint = await readChatHudState(page);
        await shot(page, testInfo, "10-hud-stamina-after-sprint.png", "疾跑后体力与 HUD 体力显示");
        if (!sprint.ok) problems.push(`疾跑采样失败（${sprint.error ?? "状态读取失败"}）`);
        if (sprint.sprinting !== true) problems.push("按住 W+Shift 未进入疾跑状态（sprinting=false）");
        const staminaBefore = sprint.before?.stamina ?? null;
        const staminaAfter = sprint.after?.stamina ?? null;
        const staminaDrop = sprint.drop ?? 0;
        const staminaRecord = {
          before: staminaBefore, after: staminaAfter, drop: staminaDrop,
          sprinting: sprint.sprinting === true, moved: sprint.moved ?? null,
          hudRingVisible: hudAfterSprint?.stamina?.ringVisible === true,
          hudRingNow: hudAfterSprint?.stamina?.ringNow ?? null,
          hudSwimOn: hudAfterSprint?.stamina?.swimOn === true,
          hudSwimNow: hudAfterSprint?.stamina?.swimNow ?? null,
          hudNow: null,
        };
        if (staminaDrop > 0) {
          const hudNum = staminaRecord.hudSwimOn ? Number(staminaRecord.hudSwimNow) : (staminaRecord.hudRingVisible ? Number(staminaRecord.hudRingNow) : null);
          staminaRecord.hudNow = Number.isFinite(hudNum) ? hudNum : null;
          if (staminaRecord.hudNow === null) problems.push(`体力下降 ${staminaDrop} 但 HUD 体力显示未出现或未读到数值`);
          else if (Math.abs(staminaRecord.hudNow - Math.round(Number(staminaAfter))) > 2) problems.push(`HUD 体力值=${staminaRecord.hudNow} 与角色体力=${Math.round(Number(staminaAfter))} 偏差>2`);
        } else {
          summary.limitations.push(`0588 体力：当前源码 core/world/movement.ts:518-544 仅游泳消耗 STAMINA.waste，陆上疾跑未扣体力（实测 ${staminaBefore} → ${staminaAfter}）；HUD 体力环 .rn-pc-stamina-ring 仅 stamina<100 且 !showSwimBar 可见，陆上体力<100 时显示 .hud-swim-stamina（ui/hud.ts:471-483），按实测记录`);
        }
        const damage = await selfDamageAndObserveHud(page, { amount: 20, timeoutMs: 6_000 });
        await shot(page, testInfo, "11-hud-after-hp.png", "GM 自伤后血量与血量卡显示");
        const hpRecord = {
          before: damage.before?.raw ?? null, after: damage.after?.raw ?? null,
          hpDrop: damage.hpDrop ?? 0, armorDrop: damage.armorDrop ?? 0, totalDrop: damage.totalDrop ?? 0,
          hudUpdated: damage.hudUpdated === true, hudHpUpdated: damage.hudHpUpdated === true, hudArmorUpdated: damage.hudArmorUpdated === true,
          hudMatchesRaw: damage.hudMatchesRaw === true,
          beforeTrack: damage.beforeTrack ?? null, afterTrack: damage.afterTrack ?? null,
          beforeArmorTrack: damage.beforeArmorTrack ?? null, afterArmorTrack: damage.afterArmorTrack ?? null,
          gm: damage.gm ?? null,
        };
        if (!damage.ok) problems.push(`自伤后血量/HUD 未同步下降（${damage.reason ?? "unknown"}；beforeTrack=${hpRecord.beforeTrack} afterTrack=${hpRecord.afterTrack} hp=${hpRecord.before?.hp}→${hpRecord.after?.hp} armor=${hpRecord.before?.armor}→${hpRecord.after?.armor}）`);
        else {
          if (!(hpRecord.totalDrop > 0)) problems.push(`自伤后 hp+armor 未下降（totalDrop=${hpRecord.totalDrop}）`);
          if (!hpRecord.hudUpdated) problems.push("HUD 血量卡数值未随受伤下降");
          if (!hpRecord.hudMatchesRaw) problems.push(`HUD 血量卡数值=${hpRecord.afterTrack} 与角色 hp=${hpRecord.after?.hp} 偏差>1`);
        }
        const partyHud = { hostPresent: baseHud.partyCards?.hostPresent === true, mateCount: baseHud.partyCards?.count ?? 0, cards: baseHud.partyCards?.cards ?? [] };
        if (partyHud.mateCount === 0) {
          summary.limitations.push("0588 小队 HUD：单账号 1 人小队（产品大厅接口 party.create）members=1，无队友（updatePartyCards 队友卡片=成员排除自己，hudParty.ts:176-240；hudStatus squadN=0 → 单人 meta pill）；「队友状态变化」需第二真人端未覆盖，记录实际无队友卡片 + 个人血量卡 meta pill");
        }
        rows[ROW_0588] = {
          status: "executed",
          party: summary.observed.partyAt0588,
          hudBaseline: {
            hudPresent: baseHud.hudPresent === true,
            vitals: baseHud.vitals ?? null,
            compass: baseHud.compass ?? null,
            quickbar: {
              present: baseHud.quickbar?.present === true, visible: baseHud.quickbar?.visible === true,
              ariaLabel: baseHud.quickbar?.ariaLabel ?? "", slots: baseHud.quickbar?.slots ?? [],
              emptyCount: baseHud.quickbar?.emptyCount ?? 0, filledCount: baseHud.quickbar?.filledCount ?? 0,
            },
            partyCards: partyHud,
          },
          runSpot: summary.observed.runSpot,
          stamina: staminaRecord,
          hp: hpRecord,
          problems,
          sourceMap: "HUD vitals/compass/quickbar/partyCards 只读 DOM；疾跑真实键采样 stamina；GM selfDamage(20) 后轮询 hp+armor 与 .rn-pc-vitals-track aria-valuenow 同步下降；finally gmHeal 回血",
          visualEvidence: ["screenshot:09-hud-before-sprint.png", "screenshot:10-hud-stamina-after-sprint.png", "screenshot:11-hud-after-hp.png"],
        };
        addStep(testInfo, "0588 HUD数值随状态变化", problems.length ? "failed" : "passed",
          `血量卡=${baseHud.vitals?.visible ? "可见" : "不可见"}(${baseHud.vitals?.hpCur || "无读数"}${baseHud.vitals?.hpMax || ""}) 罗盘=${baseHud.compass?.visible ? "可见" : "不可见"} 快捷栏=${baseHud.quickbar?.present ? `${(baseHud.quickbar?.slots ?? []).length}槽/空${baseHud.quickbar?.emptyCount ?? 0}` : "无"} 小队卡片=${partyHud.mateCount} 疾跑=${staminaRecord.sprinting ? "是" : "否"} 体力=${staminaBefore}→${staminaAfter} 自伤后血量卡=${hpRecord.beforeTrack}→${hpRecord.afterTrack} hp=${hpRecord.before?.hp}→${hpRecord.after?.hp} armor=${hpRecord.before?.armor}→${hpRecord.after?.armor} problems=${problems.join("；") || "无"}`);
      });
    } finally {
      try {
        await page.keyboard.up("Shift").catch(() => undefined);
        await page.keyboard.up("w").catch(() => undefined);
        await closeChatPanel(page).catch(() => ({ ok: false }));
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const hudNow = await readChatHudState(page).catch(() => null);
        if (hudNow?.ok && Number(hudNow.raw?.hp) < Number(hudNow.raw?.maxHp)) {
          const heal = await gmHeal(page).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          const healHit = await pollUntil(() => readChatHudState(page), (s) => Boolean(s?.ok && Number(s?.raw?.hp) >= Number(s?.raw?.maxHp)), { timeoutMs: 6_000, pollMs: 200, label: "gm-heal", log: false });
          summary.cleanup.heal = { ok: healHit.ok === true, gm: heal, beforeHp: hudNow.raw.hp, afterHp: healHit.value?.raw?.hp ?? healHit.last?.raw?.hp ?? null };
        } else {
          summary.cleanup.heal = { ok: true, already: true, beforeHp: hudNow?.raw?.hp ?? null, afterHp: hudNow?.raw?.hp ?? null };
        }
        let partyNow = await readPartySnapshot(page).catch(() => null);
        if (partyNow?.partyId) {
          const loc = (await readSoloState(page).catch(() => ({ locId: null }))).locId;
          if (loc !== SCENE_MOTEL) {
            const back = await initTestEnv(page, SCENE_MOTEL, { force: false, ensureOnFoot: false, testInfo, why: `${CASE_ID}:cleanup` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
            summary.cleanup.backToMotel = { ok: back.ok === true, reason: back.reason ?? null };
          }
          const left = await leavePartySolo(page, { timeoutMs: 12_000 }).catch((e) => ({ ok: false, already: false, error: String(e?.message ?? e) }));
          summary.cleanup.partyLeave = { ok: left.ok === true, already: left.already === true, error: left.error ?? null, afterPartyId: left.after?.partyId ?? "" };
          partyNow = await readPartySnapshot(page).catch(() => null);
          await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        } else if (!summary.cleanup.partyLeave) {
          summary.cleanup.partyLeave = { ok: true, already: true, error: null, afterPartyId: "" };
        }
        summary.cleanup.partyLeft = !(partyNow?.partyId);
        summary.cleanup.panelsAfter = await page.evaluate(() => { return [...document.querySelectorAll("#ui .panel[data-panel]")].filter((e) => e.getClientRects().length > 0).map((e) => e.dataset.panel); }).catch(() => []);
        if (!page.isClosed()) await shot(page, testInfo, "99-restored.png", "收尾：回血、回火烈鸟礁并退出临时小队、面板关闭").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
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
    expect(rows[ROW_0586]?.status ?? "", "0586 行应实际执行").toBe("executed");
    expect(rows[ROW_0587]?.status ?? "", "0587 行应实际执行").toBe("executed");
    expect(rows[ROW_0588]?.status ?? "", "0588 行应实际执行").toBe("executed");
    expect(rows[ROW_0586]?.problems ?? ["missing"], `0586 较长消息问题：${(rows[ROW_0586]?.problems ?? []).join("；") || "无"}`).toEqual([]);
    expect(rows[ROW_0586]?.message?.matched ?? false, "0586 较长消息应出现在记录中").toBe(true);
    expect(rows[ROW_0587]?.problems ?? ["missing"], `0587 聊天输入守卫问题：${(rows[ROW_0587]?.problems ?? []).join("；") || "无"}`).toEqual([]);
    expect(rows[ROW_0587]?.inputValue ?? "", "0587 游戏按键应进入聊天输入框").toBe("wasde123");
    expect(rows[ROW_0587]?.guard?.noMove ?? false, "0587 输入期间角色不应移动").toBe(true);
    expect(rows[ROW_0587]?.guard?.noFire ?? false, "0587 输入期间不应开火/切武器").toBe(true);
    expect(rows[ROW_0587]?.guard?.noTrade ?? false, "0587 输入期间不应触发交互/成交").toBe(true);
    expect(rows[ROW_0588]?.problems ?? ["missing"], `0588 HUD 数值问题：${(rows[ROW_0588]?.problems ?? []).join("；") || "无"}`).toEqual([]);
    expect(rows[ROW_0588]?.hp?.totalDrop ?? 0, "0588 自伤后 hp+armor 应下降").toBeGreaterThan(0);
    expect(rows[ROW_0588]?.hp?.hudUpdated ?? false, "0588 HUD 血量卡应随伤害下降").toBe(true);
    expect(rows[ROW_0588]?.stamina?.sprinting ?? false, "0588 应真实进入疾跑状态").toBe(true);
    expect(summary.cleanup?.partyLeft ?? false, "收尾应无残留临时小队").toBe(true);
    expect(unmetRows, "三行业务均应执行（多行 spec 不允许跳过行冒充通过）").toEqual([]);
  });
});
