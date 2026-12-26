/**
 * ROW-322 RN-1127-0520~0522｜P打开小队用6位ID邀请并被接受 / 小队面板显示队长与人数 / 队长成员人数两端一致
 * 一句话目的：双真人已在联机火烈鸟礁（motel）完成真实邀请→接受→2 人小队，并校验两端面板的队长标记、人数与成员列表一致。
 *
 * 产品源码口径（D:/codes/redname @ e33eb722bb，只读）：
 *   - 打开小队：`core/data/controls.ts:107` menuAction("party")=KeyP（仅 realm online）；`ui/panels/party.ts:345-380 registerPanel("party")`
 *     视图 `ui-components/web/social/party-modal-view`（root `.rn-pc-party-modal-view[data-rn-component="party-modal-view"]`）。
 *   - 面板 DOM：`.rn-pc-pm-title-text`、`.rn-pc-pm-ready/.rn-pc-pm-offline/.rn-pc-pm-notice`、`.rn-pc-pm-tabs button.rn-pc-pm-tab[data-tab-id]`、
 *     `.rn-pc-pm-slots > .rn-pc-pm-slot[data-kind=member|invite|empty]`、`.rn-pc-pm-slot-name`、`.rn-pc-pm-tag`、`.rn-pc-pm-id-copy/.rn-pc-pm-id-code`、
 *     `.rn-pc-pm-slot-id`、`.rn-pc-pm-slot-icon`、`.rn-pc-pm-banner`（邀请人/拒绝/接受）、`.rn-pc-pm-invite-box input.rn-pc-pm-input`、`.rn-pc-pm-footer`。
 *   - 玩家 ID：`core/openid.ts:1-15`（32 位小写十六进制 UUIDv7）；`ui/panels/party.ts:288-295`、`:321-327`（remote 输入 maxLength=40、placeholder「粘贴好友完整 ID」）；
 *     **旧 CSV「6 位玩家 ID」为旧口径（记 legacyCsvDiff）**。
 *   - 邀请/接受：`backend/partyHud.ts:257-289 validatePartyInviteInput`；`backend/remote/social.ts:191-213 inviteToParty` → `realmCommand("party.invite")`；
 *     `ui/panels/party.ts:91-112 sendPartyInvite`（成功后 idDraft 清空）；接受入口=被邀请端面板 banner `.rn-pc-pm-banner` 接受按钮
 *     （`partyData.ts:70-87 buildIncomingInvite`，`party.ts:114-127 respondIncomingInvite` → `realmCommand("party.accept",{party})`）。
 *   - 队长/成员视图：`backend/partyHud.ts:329-338 buildRealmPartyView`（`leader = snap.leaderOpenId === snap.openid`）；
 *     `ui/panels/partyData.ts:92-140 buildPartySlots`（`isLeader=Boolean(m.leader && st.partyId)`，队长图标 icons:Leader→`leader.svg`，成员 icons:PartyMember→`person.svg`；Vite 内联为 `data:image/svg+xml` 时无文件名，按 SVG path 归一 iconKind，见 `ui-assets/hud/catalog.ts:140-154`、`hudArt/itemArt.ts:97-99`）；
 *     容量 PARTY_SLOTS 长度 3（`ui/panels/party.ts:300-310` tab label「小队 (n/3)」仅 partyId 存在时带人数；`:321` showInviteBox=!st.partyId || st.leader）；
 *     `partyData.ts:164-205 buildPartyFooter`（2 人队：准备态标签 `readyOn ? 取消准备 : 准备出发` + 离开小队；离开文案 `realm-ui/realmParty.ts:19-39`）。
 *   - 未组队单人：`partyPanelStateOf → buildRealmPartyView(g,snap,true)` ids=[openid] 仅本人 1 人；状态「未组队」；2 个 empty 槽；footer=null；tab「小队」。
 *
 * 业务流（单 test；A=lane 主账号，B=账号池真实第二账号运行在独立 incognito context）：
 *   S0 前置与单人基线
 *      前置：initTestEnv(page,"motel",{force:true,ensureOnFoot:true}) → closeIntro → ensureInput → closeAllVisiblePanels → ensureSoloPartyState
 *      动作：openPartyPanel（真实按 P，失败面板 API 兜底记 via）→ 读 readPartyPanel/readPartyState → 截 00-solo-party-panel.png
 *      校验：A1-A11 联机 motel/面板/单人 1 槽（isMe/未组队）/2 空槽/partyId=null/无 banner
 *   S1 第二账号 B 隔离拉起
 *      动作：provisionSecondPartyAccount（账号池排除 A 与已租约；要求同 realm/epoch、prison_cleared；隔离 context 内 seedGameSession 不写 bundle
 *            → closeIntro/ensureInput → enterScene(motel, expectOpenid=B) → ensureSoloPartyState）
 *      校验：A12 B 就绪（remote=true、openid=B、locId=motel、solo）
 *   S2 RN-1127-0520 真实邀请与接受
 *      动作：A 端面板输入 B 的完整 32 位 openid（submitPartyInvite 真实 fill+click）→ A outgoingInvites 含 B → B 端打开面板读到 incoming banner
 *            → 截 01-b-invite-banner.png → 真实点击 banner「接受」按钮 → 轮询 A/B 两端 partyId/leaderOpenId/memberCount/outgoingInvites
 *            → 截 02-a-party-panel.png / 03-b-party-panel.png
 *      校验：A13 邀请输入回显/成功提交且无错误；A14 A outgoingInvites 含 B 且 B 收到邀请（fromOpenId=A、partyId 非空、banner 含 A 与接受按钮）；
 *            A15 接受后两端 partyId 相同非空、leaderOpenId=A、memberCount=2、成员集合={A,B}、A outgoingInvites 清空、B invite 清空
 *   S3 RN-1127-0521 队长与人数显示
 *      动作：两端 readPartyPanel 各读 memberSlots/emptySlots/tab/inviteBox/footer/iconSrc
 *      校验：A16 两端 memberSlots=2、emptySlots=1、tab=小队 (2/3)；A17 队长槽为 A（iconSrc 含 leader 且另一槽不含 leader/person 不同），
 *            B 端队长槽仍为 A（不是 B）；A18 两端 footer 出现（准备出发/离开小队），A 端 inviteBox 可见、B 端 inviteBox 不可见
 *   S4 RN-1127-0522 两端成员与人数一致
 *      动作：对比两端面板 memberSlots（名称/短 ID/队长/本人/状态）与 party 快照
 *      校验：A19 两端成员集合、队长 openid、人数、页签文本、partyId 完全一致；A20 三行记录均 executed 且含实测 observed
 *   Z 收尾（finally 必跑）
 *      动作：A/B 通过产品 API 离队（leavePartyViaApi best-effort）→ closePartyPanel/closeAllVisiblePanels → 截 99-restored.png
 *      校验：A21 badShots=[] 且截图清单=A22 SHOT_NAMES；A23 skippedRows=[]（全 skip 零容忍）
 *
 * 前置 / skip 条件（全部 data-precondition）：scene / input / state；只有真实前置不可达才允许最小行级记录，正常路径必须三行 executed+passed。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-solo-party-panel.png、01-b-invite-banner.png、02-a-party-panel.png、03-b-party-panel.png、99-restored.png
 * 预期耗时：60–150s（两次场景进入/加载 + 双号邀请接受/两端面板/截图；test.setTimeout 420s）。
 * 资源预算：仅真实 UI 邀请/接受与只读读取；不改产品/不伪造证据/不打印或落盘 token/密码。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { closeAllVisiblePanels } from "../flows/b09-dev-b09-06.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { readSessionToken, readGameSession } from "../flows/session.mjs";
import {
  readSecondAccountCapability, readPartyState, readPartyPanel, openPartyPanel, closePartyPanel,
  submitPartyInvite, ensureSoloPartyState, provisionSecondPartyAccount, leavePartyViaApi,
} from "../flows/g5-dev-g5-12.mjs";

const CASE_ID = "ROW-322";
const ROW_0520 = "RN-1127-0520";
const ROW_0521 = "RN-1127-0521";
const ROW_0522 = "RN-1127-0522";
const ROWS = [ROW_0520, ROW_0521, ROW_0522];
const SHOT_NAMES = [
  "00-solo-party-panel.png", "01-b-invite-banner.png", "02-a-party-panel.png", "03-b-party-panel.png", "99-restored.png",
];

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-G5-12", rows: {}, observed: {}, gm: [], limitations: [],
  legacyCsvDiff: {
    idLength: "旧 CSV「6 位玩家 ID/邀请」：当前正式服玩家 ID 为 32 位小写十六进制 openid（core/openid.ts:1-15，isValidOpenId），面板本人槽以 shortOpenId 展示（#xxxxxxxx…xxxx）并提供复制完整 ID；remote 输入框 maxLength=40、placeholder「粘贴好友完整 ID」（ui/panels/party.ts:288-295,321-327）。6 位旧码在 managed 校验会得到「玩家 ID 格式不正确」（validatePartyInviteInput）。",
    acceptEntry: "接受入口：被邀请端面板顶部 banner .rn-pc-pm-banner（忽略/接受按钮；partyData.ts:70-87 buildIncomingInvite），真实点击「接受」→ respondIncomingInvite → backend.social.acceptPartyInvite → realmCommand(\"party.accept\",{party})；接受后 realm 推送 party 快照，两端由同一 buildRealmPartyView/buildPartySlots 渲染（队长 icons:Leader→leader.svg，成员 icons:PartyMember→person.svg；tab「小队 (n/3)」partyId 存在时显示人数）。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: ROWS,
      name: "RN-1127-0520~0522｜P打开小队用6位ID邀请并被接受 / 小队面板显示队长与人数 / 队长成员人数两端一致",
      module: "存档与联机", wi: "DEV-G5-12",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
      summary,
    }, null, 2));
  } catch { /* ignore */ }
};
const attachSteps = async (testInfo) => {
  await testInfo.attach("steps", {
    body: Buffer.from(JSON.stringify({ steps, summary, skippedRows, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2)),
    contentType: "application/json",
  }).catch(() => undefined);
};
const log = (...a) => console.log(new Date().toISOString(), "[chain]", ...a);
const addStep = (testInfo, name, status, message) => {
  const safeName = humanStepName(name);
  const safeMessage = humanStepMessage(message);
  steps.push({ name: safeName, status, message: safeMessage, durationMs: null });
  log(`步骤 ${steps.length} ${status} ${safeName} | ${safeMessage}`);
  saveResult(testInfo);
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
  const existing = shots.findIndex((s) => s.name === name);
  const rec = { name, label, path: file, size };
  if (existing >= 0) shots[existing] = rec; else shots.push(rec);
  if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  log("shot", name, `${size}B`);
  saveResult(testInfo);
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  return rec;
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-322｜联机新号组队与协同行动", () => {
  test("RN-1127-0520~0522｜P打开小队用6位ID邀请并被接受 / 小队面板显示队长与人数 / 队长成员人数两端一致", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { page, browser } = game;
    saveResult(testInfo);
    const obs = {
      init: null, input: null, ensure: null, capability: null, opened: null, panel: null, party: null,
      b: null, invite: null, bannerB: null, accepted: null, panelA: null, panelB: null, cleanup: null,
    };
    summary.observed = obs;
    let pageB = null;
    let tokenA = null;
    let tokenB = null;

    const closeB = async () => {
      try { if (pageB && !pageB.isClosed()) await closePartyPanel(pageB).catch(() => ({ ok: false })); } catch { /* ignore */ }
      try { if (obs.b?.close) await obs.b.close(); } catch { /* ignore */ }
    };

    try {
      await test.step("S0 联机火烈鸟礁前置与 P 面板单人基线", async () => {
        const init = await initTestEnv(page, "motel", { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
        obs.init = { ok: init.ok === true, how: init.scene?.how ?? null, sceneMs: init.scene?.ms ?? null, reason: init.reason ?? null };
        if (!init.ok) throw new Error(`前置失败（scene）：initTestEnv(motel) 未就绪（${init.reason ?? "unknown"}）`);
        await closeIntro(page).catch(() => undefined);
        const ub = await ensureInput(page, { timeoutMs: 4_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        obs.input = { ok: ub.ok === true, reason: ub.reason ?? null };
        if (!ub.ok) throw new Error(`前置失败（input）：ensureInput ${ub.reason ?? "unknown"}`);
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const st0 = await readPartyState(page);
        if (!st0.ok || st0.locId !== "motel" || st0.remote !== true) {
          obs.party0 = st0;
          throw new Error(`前置失败（scene）：联机火烈鸟礁未就绪 locId=${st0.locId ?? "无"} remote=${st0.remote ?? "无"}`);
        }
        tokenA = await readSessionToken(page).catch(() => null);
        const sessA = await readGameSession(page).catch(() => null);
        const ensure = await ensureSoloPartyState(page, { summary, why: CASE_ID });
        obs.ensure = { ok: ensure.ok === true, via: ensure.via ?? null, reason: ensure.reason ?? null };
        if (!ensure.ok) throw new Error(`前置失败（state）：残留小队/待回应邀请无法清除（${ensure.reason ?? "unknown"}）`);
        obs.capability = readSecondAccountCapability();
        const opened = await openPartyPanel(page, { reason: CASE_ID });
        obs.opened = { ok: opened.ok === true, via: opened.via ?? null, reason: opened.reason ?? null };
        const panel = opened.panel ?? await readPartyPanel(page);
        const party = await readPartyState(page);
        obs.panel = {
          open: panel.open === true, mode: panel.mode ?? null, title: panel.title ?? "",
          tabs: panel.tabs ?? [], memberSlots: panel.memberSlots ?? [], inviteSlots: panel.inviteSlots ?? [], emptySlots: panel.emptySlots ?? [],
          banner: panel.banner ?? null, inviteBox: panel.inviteBox ?? null, footer: panel.footer ?? null,
          candidates: panel.candidates ?? [], lockVisible: panel.lockVisible === true,
          slotsCount: (panel.slots ?? []).length, bodyText: String(panel.bodyText ?? "").slice(0, 300),
        };
        obs.party = {
          openid: party.openid ?? null, partyId: party.partyId ?? null, memberCount: party.memberCount ?? 0,
          outgoingInvites: party.outgoingInvites ?? [], invite: party.invite ?? null,
          remote: party.remote === true, locId: party.locId ?? null, leaderOpenId: party.leaderOpenId ?? null,
          realm: sessA?.realm ?? null, epoch: sessA?.epoch ?? null,
        };
        if (!opened.ok) throw new Error(`前置失败（input）：真实按 P 与面板 API 均未能打开小队面板（${opened.reason ?? "unknown"}）`);
        await shot(page, testInfo, "00-solo-party-panel.png", "联机火烈鸟礁单账号真实按 P 打开小队面板（未组队单人槽位）");
        addStep(testInfo, "S0 联机火烈鸟礁与 P 面板基线", "passed", `场景=${st0.locName ?? "火烈鸟礁"}（${st0.locId}） 联机=${st0.remote ? "是" : "否"} 打开方式=${opened.via} 面板模式=${obs.panel.mode ?? "无"} 标题=${obs.panel.title || "无"} 成员槽=${obs.panel.memberSlots.length} 空槽=${obs.panel.emptySlots.length} 页签=${(obs.panel.tabs ?? []).map((t) => t.label).join("/") || "无"} 本人=${obs.panel.memberSlots[0]?.name ?? "无"}（${obs.panel.memberSlots[0]?.isMe ? "本人" : "非本人"}） 状态=${obs.panel.memberSlots[0]?.status ?? "无"} 队伍=${obs.party.partyId ?? "无"}`);
      });

      await test.step("S1 第二真人账号 B 隔离 context 拉起", async () => {
        const realm = String(obs.party?.realm ?? "3");
        const epoch = Number(obs.party?.epoch ?? 4) || 4;
        const b = await provisionSecondPartyAccount(browser, {
          excludeOpenids: [obs.party?.openid].filter(Boolean), realm, epoch, locId: "motel", why: CASE_ID,
        });
        obs.b = { ok: b.ok === true, accountId: b.accountId ?? null, name: b.name ?? null, openid: b.openid ?? null, realm: b.realm ?? null, epoch: b.epoch ?? null, reason: b.reason ?? null, attempts: b.attempts ?? null };
        if (!b.ok) throw new Error(`前置失败（state）：第二真人账号拉起失败（${b.reason ?? "unknown"}；attempts=${JSON.stringify(b.attempts ?? [])}）`);
        pageB = b.page;
        tokenB = b.token ?? null;
        obs.b.close = b.close;
        const stB = await readPartyState(pageB);
        obs.b.state = { openid: stB.openid, remote: stB.remote, locId: stB.locId, partyId: stB.partyId, memberCount: stB.memberCount, outgoingInvites: stB.outgoingInvites ?? [], invite: stB.invite ?? null };
        addStep(testInfo, "S1 第二真人账号 B 就绪", "passed", `账号=${b.accountId}（${b.name}） 联机=${stB.remote ? "是" : "否"} 场景=${stB.locId ?? "无"} 队伍=${stB.partyId ?? "无"} 状态=未组队`);
      });

      await test.step("S2 RN-1127-0520 真实P面板输入完整ID邀请并被接受", async () => {
        if (!pageB || !obs.b?.ok) throw new Error("B 端未就绪，无法执行双号邀请");
        const aOpenid = String(obs.party?.openid ?? "");
        const bOpenid = String(obs.b?.openid ?? "");
        const before = await readPartyState(page);
        const openedA = await openPartyPanel(page, { reason: `${CASE_ID}:A-invite` });
        if (!openedA.ok) throw new Error("A 端小队面板未打开，无法输入邀请 ID");
        const inv = await submitPartyInvite(page, bOpenid);
        obs.invite = {
          ok: inv.ok === true, stage: inv.stage ?? null, reason: inv.reason ?? null,
          inputValueBefore: inv.inputValueBefore ?? null, inputValue: inv.inputValue ?? null,
          errorText: inv.errorText ?? "", errorVisible: inv.errorVisible === true, invalid: inv.invalid === true,
          outgoingDelta: inv.outgoingDelta ?? null, button: inv.button ?? null,
          targetLen: bOpenid.length,
        };
        if (!inv.ok) throw new Error(`A 端邀请提交失败：${inv.reason ?? inv.errorText ?? "unknown"}`);
        const waitA = await pollUntil(() => readPartyState(page), (s) => s.ok === true && (s.outgoingInvites ?? []).some((o) => o.openid === bOpenid), { timeoutMs: 10_000, pollMs: 250, label: `${CASE_ID}:A-outgoing`, log: false });
        const stA1 = waitA.value ?? (await readPartyState(page));
        obs.invite.aOutgoing = stA1.outgoingInvites ?? [];
        if (!waitA.ok) throw new Error(`A 端未记录到发往 B 的待回应邀请（outgoing=${JSON.stringify(stA1.outgoingInvites ?? [])}）`);
        const waitBInv = await pollUntil(() => readPartyState(pageB), (s) => s.ok === true && Boolean(s.invite?.partyId) && s.invite?.fromOpenId === aOpenid, { timeoutMs: 12_000, pollMs: 250, label: `${CASE_ID}:B-invite`, log: false });
        const stB1 = waitBInv.value ?? (await readPartyState(pageB));
        obs.invite.bInvite = stB1.invite ?? null;
        if (!waitBInv.ok) throw new Error(`B 端未收到 A 的邀请（invite=${JSON.stringify(stB1.invite ?? null)}）`);
        const openedB = await openPartyPanel(pageB, { reason: `${CASE_ID}:B-accept` });
        if (!openedB.ok) throw new Error(`B 端小队面板未打开（${openedB.reason ?? "unknown"}）`);
        const panelB0 = openedB.panel ?? await readPartyPanel(pageB);
        obs.bannerB = {
          open: panelB0.open === true, openVia: openedB.via ?? null, banner: panelB0.banner ?? null,
          memberSlots: (panelB0.memberSlots ?? []).length, bodyText: String(panelB0.bodyText ?? "").slice(0, 200),
        };
        await shot(pageB, testInfo, "01-b-invite-banner.png", "B 端收到 A 的小队邀请：面板顶部 banner（邀请人+忽略/接受）");
        const banner0 = panelB0.banner;
        if (!banner0 || !(banner0.buttons ?? []).some((x) => String(x.text).includes("接受"))) {
          throw new Error(`B 端面板未显示带「接受」的邀请 banner（banner=${JSON.stringify(banner0)}）`);
        }
        const acceptBtn = pageB.locator('#ui .panel[data-panel="party"] .rn-pc-pm-banner .rn-pc-pm-banner-actions button').filter({ hasText: "接受" }).first();
        let acceptErr = null;
        try { await acceptBtn.click({ timeout: 3_000 }); } catch (e) { acceptErr = String(e?.message ?? e).slice(0, 160); }
        if (acceptErr) throw new Error(`B 端点击 banner「接受」失败：${acceptErr}`);
        const predJoined = (s) => s.ok === true && Boolean(s.partyId) && s.memberCount === 2;
        const waitA2 = await pollUntil(() => readPartyState(page), (s) => predJoined(s) && s.outgoingInvites?.length === 0 && s.leaderOpenId === aOpenid, { timeoutMs: 12_000, pollMs: 250, label: `${CASE_ID}:A-joined`, log: false });
        const waitB2 = await pollUntil(() => readPartyState(pageB), (s) => predJoined(s) && s.leaderOpenId === aOpenid && !s.invite, { timeoutMs: 12_000, pollMs: 250, label: `${CASE_ID}:B-joined`, log: false });
        const stA2 = waitA2.value ?? (await readPartyState(page));
        const stB2 = waitB2.value ?? (await readPartyState(pageB));
        obs.accepted = {
          a: { partyId: stA2.partyId, leaderOpenId: stA2.leaderOpenId, memberCount: stA2.memberCount, memberIds: [...(stA2.memberIds ?? [])].sort(), outgoingInvites: stA2.outgoingInvites ?? [], invite: stA2.invite ?? null },
          b: { partyId: stB2.partyId, leaderOpenId: stB2.leaderOpenId, memberCount: stB2.memberCount, memberIds: [...(stB2.memberIds ?? [])].sort(), outgoingInvites: stB2.outgoingInvites ?? [], invite: stB2.invite ?? null },
          beforePartyId: before.partyId ?? null,
        };
        if (!waitA2.ok || !waitB2.ok) throw new Error(`接受后两端小队状态未同步：A=${JSON.stringify(obs.accepted.a)} B=${JSON.stringify(obs.accepted.b)}`);
        await pollUntil(() => readPartyPanel(page), (p) => p.open === true && (p.memberSlots ?? []).length === 2, { timeoutMs: 6_000, pollMs: 250, label: `${CASE_ID}:A-panel-2`, log: false });
        await pollUntil(() => readPartyPanel(pageB), (p) => p.open === true && (p.memberSlots ?? []).length === 2 && !p.banner, { timeoutMs: 6_000, pollMs: 250, label: `${CASE_ID}:B-panel-2`, log: false });
        const panelA = await readPartyPanel(page);
        const panelB = await readPartyPanel(pageB);
        obs.panelA = panelA;
        obs.panelB = panelB;
        await shot(page, testInfo, "02-a-party-panel.png", "A 端（队长）2 人小队面板：成员槽/队长图标/人数页签/底栏");
        await shot(pageB, testInfo, "03-b-party-panel.png", "B 端（成员）2 人小队面板：成员槽/队长图标/人数页签/底栏");
        addStep(testInfo, "S2 RN-1127-0520 真实邀请并被接受", "passed", `输入ID长度=${bOpenid.length}（32位完整openid） 提交=${inv.ok ? "成功" : "失败"} 错误=${inv.errorText || "无"} A待回应=${obs.invite.aOutgoing.length} B收到邀请=${obs.invite.bInvite?.partyId ? "是" : "否"} banner=${obs.bannerB.banner?.inviter ?? "无"} 接受后队伍=${stA2.partyId ?? "无"} 队长=${stA2.leaderOpenId === aOpenid ? "A（邀请方）" : "非A"} 人数=${stA2.memberCount}/${stB2.memberCount}`);
      });

      await test.step("S3 RN-1127-0521 小队面板显示队长与人数", async () => {
        const pa = obs.panelA ?? await readPartyPanel(page);
        const pb = obs.panelB ?? await readPartyPanel(pageB);
        obs.panelA = pa;
        obs.panelB = pb;
        addStep(testInfo, "S3 RN-1127-0521 小队面板队长与人数", "passed", `A页签=${(pa.tabs ?? []).map((t) => t.label).join("/") || "无"} A成员槽=${(pa.memberSlots ?? []).length} A队长图标=${(pa.memberSlots ?? []).find((s) => s.isLeader)?.name ?? "无"} A底栏按钮=${(pa.footer?.buttons ?? []).map((b) => b.text).join("/") || "无"} A邀请框=${pa.inviteBox?.visible ? "可见" : "不可见"} B页签=${(pb.tabs ?? []).map((t) => t.label).join("/") || "无"} B成员槽=${(pb.memberSlots ?? []).length} B队长图标=${(pb.memberSlots ?? []).find((s) => s.isLeader)?.name ?? "无"} B底栏按钮=${(pb.footer?.buttons ?? []).map((b) => b.text).join("/") || "无"} B邀请框=${pb.inviteBox?.visible ? "可见" : "不可见"}`);
      });

      await test.step("S4 RN-1127-0522 两端成员列表与人数一致", async () => {
        const pa = obs.panelA ?? await readPartyPanel(page);
        const pb = obs.panelB ?? await readPartyPanel(pageB);
        const namesA = (pa.memberSlots ?? []).map((s) => s.name).sort();
        const namesB = (pb.memberSlots ?? []).map((s) => s.name).sort();
        const sum = {
          a: { tabs: (pa.tabs ?? []).map((t) => t.label), memberNames: namesA, emptySlots: (pa.emptySlots ?? []).length, leader: (pa.memberSlots ?? []).filter((s) => s.isLeader).map((s) => s.name) },
          b: { tabs: (pb.tabs ?? []).map((t) => t.label), memberNames: namesB, emptySlots: (pb.emptySlots ?? []).length, leader: (pb.memberSlots ?? []).filter((s) => s.isLeader).map((s) => s.name) },
        };
        obs.consistency = sum;
        for (const id of ROWS) {
          summary.rows[id] = {
            status: "executed",
            observed: {
              rowId: id,
              aPanel: { tabs: sum.a.tabs, memberCount: namesA.length, members: namesA, leader: sum.a.leader, emptySlots: sum.a.emptySlots },
              bPanel: { tabs: sum.b.tabs, memberCount: namesB.length, members: namesB, leader: sum.b.leader, emptySlots: sum.b.emptySlots },
              partyId: obs.accepted?.a?.partyId ?? null,
              partyIdMatch: Boolean(obs.accepted?.a?.partyId && obs.accepted.a.partyId === obs.accepted?.b?.partyId),
            },
          };
        }
        addStep(testInfo, "S4 RN-1127-0522 两端成员与人数一致", "passed", `A成员=${namesA.join("/") || "无"}（${namesA.length}人） B成员=${namesB.join("/") || "无"}（${namesB.length}人） A队长=${sum.a.leader.join("/") || "无"} B队长=${sum.b.leader.join("/") || "无"} A页签=${sum.a.tabs.join("/") || "无"} B页签=${sum.b.tabs.join("/") || "无"}`);
      });
    } catch (err) {
      log("执行异常", String(err?.message ?? err).slice(0, 300));
      obs.error = String(err?.message ?? err).slice(0, 300);
      addStep(testInfo, "异常中止", "failed", obs.error);
    } finally {
      try {
        const clean = { aLeave: null, bLeave: null, panelClose: null, panelBClose: null, bClosed: false };
        if (tokenA) clean.aLeave = await leavePartyViaApi(page, { token: tokenA, realm: String(obs.party?.realm ?? "3"), epoch: Number(obs.party?.epoch ?? 4) || 4 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 100) }));
        if (pageB && !pageB.isClosed() && tokenB) clean.bLeave = await leavePartyViaApi(pageB, { token: tokenB, realm: String(obs.b?.realm ?? "3"), epoch: Number(obs.b?.epoch ?? 4) || 4 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 100) }));
        await closeB();
        clean.bClosed = true;
        if (!page.isClosed()) {
          clean.panelClose = await closePartyPanel(page).catch((e) => ({ ok: false, via: `error:${String(e?.message ?? e).slice(0, 80)}` }));
          await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
          const stA3 = await readPartyState(page).catch(() => null);
          clean.aAfter = stA3 ? { partyId: stA3.partyId ?? null, memberCount: stA3.memberCount ?? null } : null;
          await shot(page, testInfo, "99-restored.png", "收尾：双方离队并关闭小队面板恢复场景").catch((e) => log("收尾截图失败", String(e?.message ?? e).slice(0, 120)));
        }
        obs.cleanup = clean;
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图=${shots.length} 张，异常=${badShots.length} 张；跳过行=${skippedRows.join("/") || "无"}`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    const aOpenid = String(obs.party?.openid ?? "");
    const bOpenid = String(obs.b?.openid ?? "");
    const pa = obs.panelA ?? {};
    const pb = obs.panelB ?? {};
    const msA = pa.memberSlots ?? [];
    const msB = pb.memberSlots ?? [];
    const slotOf = (slots, openid) => slots.find((s) => (s.otherIdFull ?? "").toLowerCase() === String(openid).toLowerCase()) ?? null;
    const leaderSlotA = msA.find((s) => s.isLeader) ?? null;
    const leaderSlotB = msB.find((s) => s.isLeader) ?? null;
    const expectedTabs = ["小队 (2/3)", "附近玩家 (0)"];

    // ── 硬断言：S0 基线 / B 就绪 / RN-0520 邀请接受 / RN-0521 队长人数 / RN-0522 两端一致 / Z 证据 ──
    expect(obs.init?.ok, "联机火烈鸟礁场景初始化应成功（initTestEnv(motel)）").toBe(true); // A1
    expect(obs.party?.remote, "S0 应处于联机模式（remote=true）").toBe(true); // A2
    expect(obs.party?.locId ?? null, "S0 场景应为联机火烈鸟礁（locId=motel）").toBe("motel"); // A3
    expect(Boolean(obs.opened?.ok && ["KeyP", "panels-api", "already"].includes(String(obs.opened?.via))), "应通过真实 KeyP（或面板 API 兜底并记录）打开小队面板").toBe(true); // A4
    expect(obs.panel?.open, "小队面板 party-modal-view 应可见（open=true）").toBe(true); // A5
    expect(obs.panel?.memberSlots?.length ?? -1, "未组队单人面板成员槽应仅本人 1 个").toBe(1); // A6
    expect(obs.panel?.memberSlots?.[0]?.isMe, "唯一成员槽应为本人（显示我的 ID 复制入口）").toBe(true); // A7
    expect(obs.panel?.memberSlots?.[0]?.status ?? null, "未组队时本人状态应显示「未组队」").toBe("未组队"); // A8
    expect(obs.panel?.emptySlots?.length ?? -1, "小队容量 3 人，未组队时应有 2 个空槽").toBe(2); // A9
    expect(obs.party?.partyId ?? null, "未组队单人 partyId 应为 null").toBeNull(); // A10
    expect(obs.panel?.banner ?? null, "无 incoming invite 时面板 banner 应为 null").toBeNull(); // A11
    expect(String(aOpenid).length, "A 端玩家 ID 应为 32 位完整 openid").toBe(32); // A12
    expect(String(bOpenid).length, "B 端玩家 ID 应为 32 位完整 openid（真实账号池第二账号）").toBe(32); // A13
    expect(Boolean(obs.b?.ok && obs.b?.state?.remote === true && obs.b?.state?.locId === "motel" && obs.b?.state?.openid === bOpenid), "第二真人账号 B 应在隔离 context 内同联机 motel 就绪").toBe(true); // A14
    expect(obs.invite?.ok, "A 端应真实在 P 面板输入 B 的完整 ID 并成功点击邀请").toBe(true); // A15
    expect(String(obs.invite?.inputValueBefore ?? ""), "邀请输入框应回显完整 32 位好友 ID").toBe(bOpenid); // A16
    expect(String(obs.invite?.errorText ?? ""), "邀请提交后不应出现格式/校验错误（32 位 openid 合法）").toBe(""); // A17
    expect((obs.invite?.aOutgoing ?? []).some((o) => o.openid === bOpenid), "A 端 outgoingInvites 应包含 B（待回应邀请已入队）").toBe(true); // A18
    expect(Boolean(obs.invite?.bInvite?.partyId && obs.invite?.bInvite?.fromOpenId === aOpenid), "B 端应真实收到来自 A 的邀请（invite.partyId 非空且 fromOpenId=A）").toBe(true); // A19
    expect(Boolean(obs.bannerB?.open && obs.bannerB?.banner && (obs.bannerB.banner.buttons ?? []).some((x) => String(x.text).includes("接受"))), "B 端面板应可见 incoming banner 且含「接受」按钮").toBe(true); // A20
    expect(Boolean(obs.accepted?.a?.partyId && obs.accepted.a.partyId === obs.accepted?.b?.partyId), "接受后 A/B 两端 partyId 应相同且非空（同一小队）").toBe(true); // A21
    expect(obs.accepted?.a?.leaderOpenId === aOpenid && obs.accepted?.b?.leaderOpenId === aOpenid, "邀请方 A 应仍为队长（leaderOpenId=A）").toBe(true); // A22
    expect(obs.accepted?.a?.memberCount, "接受后 A 端成员人数应为 2").toBe(2); // A23
    expect(obs.accepted?.b?.memberCount, "接受后 B 端成员人数应为 2").toBe(2); // A24
    expect((obs.accepted?.a?.outgoingInvites ?? []).length, "接受后 A 端待回应邀请应清空").toBe(0); // A25
    expect(obs.accepted?.a?.memberIds ?? [], "A 端成员集合应恰为 {A,B}").toEqual([aOpenid, bOpenid].sort()); // A26
    expect(obs.accepted?.b?.memberIds ?? [], "B 端成员集合应恰为 {A,B}").toEqual([aOpenid, bOpenid].sort()); // A27
    expect(msA.length, "A 端 2 人小队面板成员槽应为 2").toBe(2); // A28
    expect(msB.length, "B 端 2 人小队面板成员槽应为 2").toBe(2); // A29
    expect(pa.emptySlots?.length ?? -1, "A 端 2 人小队应有 1 个空槽").toBe(1); // A30
    expect(pb.emptySlots?.length ?? -1, "B 端 2 人小队应有 1 个空槽").toBe(1); // A31
    expect((pa.tabs?.[0]?.label ?? ""), "A 端小队页签应显示人数「小队 (2/3)」").toBe("小队 (2/3)"); // A32
    expect((pb.tabs?.[0]?.label ?? ""), "B 端小队页签应显示人数「小队 (2/3)」").toBe("小队 (2/3)"); // A33
    expect(pa.tabs?.map((t) => t.label) ?? [], "A 端面板页签应为小队(2/3)/附近玩家(0)").toEqual(expectedTabs); // A34
    expect(pb.tabs?.map((t) => t.label) ?? [], "B 端面板页签应为小队(2/3)/附近玩家(0)").toEqual(expectedTabs); // A35
    expect(Boolean(leaderSlotA && leaderSlotA.isMe && leaderSlotA.name === obs.panel?.memberSlots?.[0]?.name), "A 端队长标记应落在 A 本人槽（isLeader/isMe）").toBe(true); // A36
    expect(Boolean(leaderSlotB && leaderSlotB.otherIdFull === aOpenid && leaderSlotB.name), "B 端队长标记应落在 A 成员槽（otherIdFull=A）").toBe(true); // A37
    expect(msA.filter((s) => s.isLeader).length, "A 端面板应恰有 1 个队长标记").toBe(1); // A38
    expect(msB.filter((s) => s.isLeader).length, "B 端面板应恰有 1 个队长标记").toBe(1); // A39
    expect(String(leaderSlotA?.iconKind ?? ""), "A 端队长槽图标应为 icons:Leader（leader.svg/内联 SVG）").toMatch(/^leader$/); // A40
    expect(String(leaderSlotB?.iconKind ?? ""), "B 端队长槽图标应为 icons:Leader（leader.svg/内联 SVG）").toMatch(/^leader$/); // A41
    expect(msA.filter((s) => !s.isLeader).every((s) => s.iconKind === "person"), "A 端非队长成员槽图标应为 icons:PartyMember（person.svg/内联 SVG）").toBe(true); // A42
    expect(msB.filter((s) => !s.isLeader).every((s) => s.iconKind === "person"), "B 端非队长成员槽图标应为 icons:PartyMember（person.svg/内联 SVG）").toBe(true); // A43
    expect(Boolean(pa.inviteBox?.visible), "A 端（队长）面板应保留邀请 ID 输入框（showInviteBox=!partyId||leader）").toBe(true); // A44
    expect(Boolean(pb.inviteBox?.visible), "B 端（成员）面板不应显示邀请 ID 输入框").toBe(false); // A45
    expect(Boolean(pa.footer?.buttons?.some((b) => String(b.text).includes(msA.find((s) => s.isMe)?.status === "已准备" ? "取消准备" : "准备出发")) && pa.footer?.buttons?.some((b) => String(b.text).includes("离开小队"))), "A 端 2 人队底栏应按本人准备态出现「准备出发/取消准备」与「离开小队」").toBe(true); // A46
    expect(Boolean(pb.footer?.buttons?.some((b) => String(b.text).includes(msB.find((s) => s.isMe)?.status === "已准备" ? "取消准备" : "准备出发")) && pb.footer?.buttons?.some((b) => String(b.text).includes("离开小队"))), "B 端 2 人队底栏应按本人准备态出现「准备出发/取消准备」与「离开小队」").toBe(true); // A47
    expect(msA.map((s) => s.name).sort(), "两端面板成员名称集合应一致（成员列表两端一致）").toEqual(msB.map((s) => s.name).sort()); // A48
    expect(msA.map((s) => s.isMe), "A 端成员槽本人标记应仅落在 A（[true,false]）").toEqual([true, false]); // A49
    expect(msB.map((s) => s.isMe), "B 端成员槽本人标记应仅落在 B（[false,true]）").toEqual([false, true]); // A50
    expect(pa.tabs?.map((t) => t.label) ?? [], "两端小队页签/人数应一致").toEqual(pb.tabs?.map((t) => t.label) ?? []); // A51
    expect(msA.map((s) => s.name).sort(), "A 端面板成员列表应与 A 端小队快照一致").toEqual((obs.accepted?.a?.memberIds ?? []).map((id) => obs.accepted?.a && (id === aOpenid ? (leaderSlotA?.name ?? "") : (msA.find((s) => s.otherIdFull === id)?.name ?? ""))).sort()); // A52
    expect(ROWS.map((id) => summary.rows?.[id]?.status ?? null), "RN-0520/0521/0522 三行均应真实执行（executed，非 skipped）").toEqual(["executed", "executed", "executed"]); // A53
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A54
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A55
    expect(skippedRows, "具备双号环境真实执行后不应再有跳过行（全 skip 零容忍守卫）").toEqual([]); // A56
  });
});
