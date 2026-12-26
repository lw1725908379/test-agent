/**
 * ROW-325 RN-1127-0529~0531｜无效ID与已入队重复邀请 / 队长发起协同行动另一端收到 / 队友拒绝后不强制转房
 * 一句话目的：联机小队邀请与协同行动三行业务（dev-items accounts=double），用产品既有接口构造第二真人账号后真实执行三行：
 *   ① RN-1127-0529（双号行 + 单号探测）：前提「小队面板已打开且已有 1 名成员」→ 步骤「输入不存在但格式合法的 6 位 ID 并邀请 /
 *      对已在队的成员再次邀请 / 观察提示」→ 预期「提示玩家不存在或离线 / 提示该玩家已在队中 / 成员列表未重复新增」。当前产品
 *      openid=32 位小写 hex（core/openid.ts:1-15），6 位数字被客户端 `validatePartyInviteInput` 直接判「玩家 ID 格式不正确」
 *      （不发请求，legacyCsvDiff）；「格式合法但不存在」以 32 位 hex 发 party.invite → 服务端 ErrLobbySocialTarget「找不到该玩家」/
 *      ErrLobbySquadTargetOffline「目标玩家当前不在线」；「对已在队成员再次邀请 → 对方已在你的小队中」由 `provisionSecondPartyAccount`
 *      拉起第二真人账号 B 并组队后，在 A 端小队面板真实输入 B 的完整 openid 再次邀请（backend/partyHud.ts:282-284 /
 *      net/realmClient.ts:1474），硬断言客户端/服务端拒绝且 outgoingInvites/成员/partyId 不变。
 *   ② RN-1127-0530（双号行）：小队已组成且队长在撤离区 → 队长选择前往（全队进入）→ 队友端弹出协同行动确认框（readyCheck
 *      kind=enterCity，totalSec=PARTY_READY_MS/1000=15s）：A 发产品命令 `travel.go{id:"roam"}`（与火烈鸟礁出口菜单 done 同链路，
 *      core/systems/drops.ts:882-885）→ net/host.ts:1437-1472 interceptCityTravel → zone.ts:277 proposeEnterCity →
 *      gateway.ts:1103-1108 → net/party.ts:749-790 建 readyCheck 并 toast 发起端；B 端 HUD 镜像确认框
 *      （net/party.ts:1133-1151 → ui/hudParty.ts:98-125 → ui-components/web/hud/party-invite-banner/index.ts:54-79）。
 *   ③ RN-1127-0531（双号行）：B 真实点击确认框「拒绝」→ ui/hudParty.ts:123 / backend/partyHud.ts:369-395 →
 *      `g.act("party.respond",{promptId,accept:false})` → net/party.ts:653-656 清 readyCheck + toastParty
 *      「<name> 拒绝了小队行动提议」，不 executeReadyCheck/dispatchEnterCity（不强制转房，两端仍在火烈鸟礁）。
 *
 * 产品源码依据（D:/codes/redname @ e33eb722bb，只读；redname-server @ ad3966a，只读）：
 * - 邀请校验/客户端：`core/openid.ts:1-15`；`backend/partyHud.ts:257-289 validatePartyInviteInput`（空/不完整/格式不正确/
 *   不能邀请自己/对方已在你的小队中/小队人数已满（上限 3 人）/待回应的邀请已满）；`ui/panels/party.ts:247-256 onSubmitInviteId`
 *   （校验失败 idError→sync；输入保留/aria-invalid/.rn-pc-pm-reason，不发请求）；`:91-112 sendPartyInvite`（remote →
 *   backend.social.inviteToParty → realm-ui/realmParty.ts:78-91 runRealmPartyAction 失败 g.toast(res.error,"warn")）。
 * - 服务端：`services/lobby/internal/service/social.go:135-230 PartyInvite`（自邀/不存在 ErrLobbySocialTarget/离线
 *   ErrLobbySquadTargetOffline/已在队 ErrLobbySquadAlreadyMember.Explain("对方已在你的小队中")/隐私屏蔽）；errorspb/failures_gen.go:93-103
 *   （40107 不能邀请自己加入小队 / 40108 目标玩家当前不在线 / 40204 找不到该玩家 / 40201 无法向这名玩家发送私信）。
 * - 协同行动：`net/party.ts:30 PARTY_READY_MS=15000`；`:749-790 proposeEnterCity`（party<2→solo；readyCheck 存在→小队当前已有
 *   正在确认的行动；partyCityEntryBlocked（core/systems/party.ts:35-38 全员同 room map/motel）→PARTY_CITY_WAIT；建
 *   readyCheck{kind:"enterCity",totalSec:15,expiresAtMs:now+15s}；发起 toast「已发起全队进入迈阿密海滨特区，等待队友确认」；
 *   全员 ready→dispatchEnterCity）；`:1129-1155` 快照镜像 prompt/leftSec；`:626-664 respondPrompt`（同意→ready→executeReadyCheck；
 *   拒绝→p.readyCheck=null + toastParty(`${me.name} 拒绝了小队行动提议`,"warn")，不 dispatch/不转房）。
 * - 服务端跨区：`game/server/zone.ts:277` / `game/server/gateway.ts:1103-1108` proposeEnterCity；`net/party.ts:478-508
 *   pushZoneSeatSync` 按队伍成员同步 seat.sys.party.size（两端可在不同 zone）；`game/server/gamesvr/room.ts:3690` party.respond 转发。
 * - 前置构造（测试能力，产品源码仅接口契约）：`test/flows/g5-dev-g5-12.mjs#provisionSecondPartyAccount`（账号池隔离 context +
 *   seedGameSession + enterScene(motel) + ensureSoloPartyState）、`#leavePartyViaApi`；`game/src/net/gen/contract.gen.ts:596-605
 *   party.invite{target_openid}`、`:563-573 party.accept{party}`（redname-server/proto/redname/lobby/realm.proto:505-517）；
 *   B 接受必须走 `backend/remote/social.ts:173-177 acceptPartyInvite` → `remote/transport.ts:174-190 realmCommand` →
 *   `net/realmClient.ts:1324-1325` 写后 `refreshDomains(["party"])` 更新 B 端 `g.realm.party` 镜像；裸 HTTP party.accept 不更新该镜像。
 *   `test/flows/session.mjs#realmApiCall` 同源 Bearer 调用，token 只在内存/页面 sessionStorage，不打印不落盘。
 *
 * 设计原则：
 * - 单 test / 一次前置：initTestEnv(motel,{force:false,ensureOnFoot:true})（联机火烈鸟礁安全区；小队编成面板仅在非 city 解锁：
 *   partyHud.ts:227 locked=isCityMap；cases.json scene=roam 为元数据，selfScene=true 自管场景）→ closeIntro → ensureInput →
 *   ensureSoloPartyState（残留队伍先产品离队）→ openPartyPanel（真实 P/ API 兜底记 via）→ waitPartyPanelStable。
 * - 双号真实构造（零 skip）：账号池 B 在隔离 context 同 realm/epoch、同 motel 拉起 → A 用产品 party.invite / B 用产品 acceptPartyInvite
 *   组 2 人队（前置构造，不改被测动作）→ 三行均为真实 UI/产品命令动作 + 两端权威状态硬断言；收尾双方产品离队并关闭 B context。
 * - 单账号真实 UI 探测（6 位数字 + 随机合法 32 位不存在 openid 邀请）保留为 0529 补充证据；不写死坐标、无 GM、无 test.skip。
 * - 断言：A1–A3 三行 executed 且实测字段成立；A4 第二账号环境构造；A5–A6 单号探测；A7–A8 证据；A9 全执行守卫 skippedRows=[]。
 *
 * 业务流：
 *   S0 联机 motel 与小队面板前置 → 00-party-panel-solo.png
 *   S1 6 位数字 / 合法不存在 32 位 openid 真实邀请探测 → 01-invalid-6digit.png、02-nonexistent-id.png
 *   S2 账号池 B（同 realm/epoch、同 motel）+ 产品 party.invite/acceptPartyInvite 组 2 人队 → 03-a-party-two-members.png
 *   S3 0529 对已在队成员再次邀请（真实输入点击，读错误文案与两端队伍状态）
 *   S4 0530 A 发 travel.go{id:"roam"} → B HUD 协同行动确认框 + A 发起 toast → 04-b-coop-prompt.png
 *   S5 0531 B 真实点「拒绝」→ 确认框消失/拒绝 toast/两端仍 motel 且队伍不变 → 05-b-declined.png
 *   Z finally：双方 leavePartyViaApi → 关 B context/面板 → 99-restored.png → attach/result
 *
 * 前置失败（全部硬失败，不 skip）：initTestEnv(motel) 失败/非联机 motel；ensureInput 或面板未就绪；
 *   账号池无可用第二真人账号；party.invite/acceptPartyInvite 或两端 2 人队未同步；协同行动确认框/拒绝回执未出现。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-party-panel-solo.png、01-invalid-6digit.png、02-nonexistent-id.png、03-a-party-two-members.png、
 *   04-b-coop-prompt.png、05-b-declined.png、99-restored.png
 *
 * 断言顺序：S0–S5 → finally 收尾/截图 → A1–A6（逐行 executed 与实测字段）→ 证据完整性 A7/A8 → 全执行守卫 A9。
 * 预期耗时：<6 分钟（motel init 10–30s；B 拉起 30–90s；组队/三行 20–40s；截图 7s；test.setTimeout 420s）。
 * 资源预算：联机 motel 单主账号 + 账号池真实第二账号（隔离 incognito context）；组队前置仅用产品 party.invite/acceptPartyInvite，
 *   被测动作走真实 UI/产品命令；无 GM 物品/资金/刷敌/锁血；收尾双方离队并关闭 B context；不改 lane/账号/共享房。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { closeAllVisiblePanels, readSoloState, readToasts } from "../flows/b09-dev-b09-06.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { readSessionToken, readGameSession, realmApiCall } from "../flows/session.mjs";
import {
  readPartyState, readPartyPanel, openPartyPanel, closePartyPanel, ensureSoloPartyState,
  provisionSecondPartyAccount, leavePartyViaApi,
} from "../flows/g5-dev-g5-12.mjs";
import {
  readOnlineProbeContext, waitPartyPanelStable, submitPartyInviteWithFeedback, newRandomOpenId,
  partyInviteSourceFacts, partyCoopSourceFacts,
} from "../flows/g5-dev-g5-15.mjs";

const CASE_ID = "ROW-325";
const ROW_0529 = "RN-1127-0529";
const ROW_0530 = "RN-1127-0530";
const ROW_0531 = "RN-1127-0531";
const CASE_IDS = [ROW_0529, ROW_0530, ROW_0531];
const SCENE_ID = "motel";
const SHOT_NAMES = [
  "00-party-panel-solo.png", "01-invalid-6digit.png", "02-nonexistent-id.png", "03-a-party-two-members.png",
  "04-b-coop-prompt.png", "05-b-declined.png", "99-restored.png",
];

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-G5-15", caseId: CASE_ID, scene: SCENE_ID, rows: {}, setup: {}, probe: null, observed: {}, cleanup: null,
  gm: [], limitations: [], legacyCsvDiff: [
    "RN-1127-0529 旧 CSV「输入不存在但格式合法的 6 位 ID → 提示玩家不存在或离线」：当前产品 openid=32 位小写十六进制（core/openid.ts:1-15），6 位数字被客户端 validatePartyInviteInput 直接判「玩家 ID 格式不正确」（不发请求）；「格式合法但不存在」以 32 位 hex 发 party.invite 由服务端返回「找不到该玩家」/「目标玩家当前不在线」（failures_gen.go:99,103）。按源码实际文案记录（observed.probe），不伪造旧「6 位 ID/玩家不存在或离线」文案。",
    "RN-1127-0529 步骤 2「对已在队的成员再次邀请 → 提示该玩家已在队中」：源码文案为「对方已在你的小队中」（validatePartyInviteInput / ErrLobbySquadAlreadyMember.Explain），语义一致；需第二真人账号入队（双号）。",
  ],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0529~0531｜无效ID与已入队重复邀请 / 队长发起协同行动另一端收到 / 队友拒绝后不强制转房",
      module: "存档与联机", wi: "DEV-G5-15",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
      summary,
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
const markExecuted = (testInfo, id, name, status, message, observed) => {
  summary.rows[id] = { status: "executed", observed };
  addStep(testInfo, name, status, message);
};
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 2; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(220);
  }
  const rec = { name, label, path: file, size };
  const idx = shots.findIndex((s) => s.name === name);
  if (idx >= 0) shots[idx] = rec; else shots.push(rec);
  if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return rec;
};

/** 读 B 端 HUD 协同行动确认框（ui-components/web/hud/party-invite-banner/index.ts:54-79 的真实 DOM）。 */
const readCoopPrompt = (page) => page.evaluate(() => {
  const vis = (el) => {
    if (!el || el.hidden === true) return false;
    const r = el.getBoundingClientRect();
    return r.width > 2 && r.height > 2;
  };
  const tx = (el) => String(el?.innerText || el?.textContent || "").replace(/\s+/g, " ").trim();
  const root = document.querySelector('[data-rn-component="party-invite-banner"]');
  const empty = { visible: false, title: "", text: "", sec: "", acceptLabel: "", declineLabel: "" };
  if (!root || !vis(root)) return empty;
  return {
    visible: true,
    title: tx(root.querySelector(".rn-pc-party-invite-title")),
    text: tx(root.querySelector(".rn-pc-party-invite-text")),
    sec: tx(root.querySelector(".rn-pc-party-invite-sec")),
    acceptLabel: tx(root.querySelector(".rn-pc-party-invite-btn.is-accept")),
    declineLabel: tx(root.querySelector(".rn-pc-party-invite-btn.is-decline")),
  };
}).catch(() => ({ visible: false, title: "", text: "", sec: "", acceptLabel: "", declineLabel: "" }));

/** 真实点击确认框「拒绝」（ui/hudParty.ts:123 → backend/partyHud.ts:393 → party.respond accept:false）。 */
const clickCoopDecline = async (page) => {
  try {
    await page.locator('[data-rn-component="party-invite-banner"] .rn-pc-party-invite-btn.is-decline').first().click({ timeout: 3_000 });
    return { ok: true, reason: null };
  } catch (e) {
    return { ok: false, reason: String(e?.message ?? e).slice(0, 140) };
  }
};

/** 队长发起全队进城：与火烈鸟礁出口菜单 done(option=roam) 完全同一条产品命令（core/systems/drops.ts:882-885）。 */
const actTravelGo = (page, dest) => page.evaluate((id) => {
  const g = window.__game?.link?.g ?? window.__game ?? null;
  if (!g || typeof g.act !== "function") return { ok: false, reason: "no-game" };
  try {
    const err = g.act("travel.go", { id });
    return { ok: !err, err: err ? String(err) : null, locId: g.loc?.def?.id ?? null };
  } catch (e) {
    return { ok: false, reason: String(e?.message ?? e).slice(0, 140) };
  }
}, dest).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));

const collectToasts = async (page, into, before = []) => {
  for (const t of await readToasts(page)) {
    if (!into.includes(t) && !before.includes(t)) into.push(t);
  }
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-325｜联机小队邀请与协同行动确认/拒绝", () => {
  test("RN-1127-0529~0531｜无效ID与已入队重复邀请 / 队长发起协同行动另一端收到 / 队友拒绝后不强制转房", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { page, browser } = game;
    saveResult(testInfo);
    let panelReady = false;
    let baseline = null;
    let probe = null;
    let probeOk = false;
    let pageB = null;
    let second = null;
    let tokenA = null;
    let tokenB = null;
    let aOpenid = null;
    let bOpenid = null;
    let cleanupRealm = "3";
    let cleanupEpoch = 4;

    try {
      await test.step("S0 联机火烈鸟礁与小队面板前置", async () => {
        const init = await initTestEnv(page, SCENE_ID, { force: false, ensureOnFoot: true, testInfo, why: CASE_ID });
        if (!init.ok) throw new Error(`前置失败（scene）：initTestEnv(${SCENE_ID}) 未就绪（${init.reason ?? "unknown"}）`);
        await closeIntro(page).catch(() => undefined);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) throw new Error(`前置失败（input）：ensureInput ${ub.reason ?? "unknown"}`);
        const ctx = await readOnlineProbeContext(page);
        summary.setup.env = {
          ok: ctx.ok === true, remote: ctx.remote === true, hosted: ctx.hosted === true, locId: ctx.locId ?? null, locKind: ctx.locKind ?? null,
          identity: ctx.identity ?? null, partySize: ctx.partySize ?? null, otherPlayers: ctx.otherPlayers ?? null,
        };
        if (!ctx.ok || ctx.remote !== true || ctx.locId !== SCENE_ID) throw new Error(`前置失败（scene）：非联机 ${SCENE_ID} 态（locId=${ctx.locId ?? "无"} remote=${ctx.remote}）`);
        const solo = await ensureSoloPartyState(page, { summary, why: CASE_ID });
        summary.setup.solo = { ok: solo.ok === true, via: solo.via ?? null, reason: solo.reason ?? null, partyId: solo.state?.partyId ?? null };
        const open = await openPartyPanel(page, { reason: `${CASE_ID}-party` });
        const stable = await waitPartyPanelStable(page);
        const panel = stable.panel ?? (await readPartyPanel(page));
        const state = await readPartyState(page);
        baseline = { panel, state, open, stable };
        tokenA = await readSessionToken(page).catch(() => null);
        aOpenid = state?.openid ?? null;
        summary.setup.baseline = {
          open: open.ok === true, via: open.via ?? null, reason: open.reason ?? null,
          panelOpen: panel?.open === true, mode: panel?.mode ?? "", title: panel?.title ?? "",
          input: panel?.inviteBox?.input ?? null, button: panel?.inviteBox?.button ?? null,
          partyId: state?.partyId ?? null, memberSlots: (panel?.memberSlots ?? []).length, outgoingCount: (state?.outgoingInvites ?? []).length,
        };
        if (!stable.ok) throw new Error(`前置失败（input）：小队面板/输入框未就绪（open=${open.ok} via=${open.via ?? "-"} reason=${open.reason ?? stable.reason ?? "unknown"}）`);
        panelReady = true;
        await shot(page, testInfo, "00-party-panel-solo.png", "联机火烈鸟礁小队面板（未组队单人，邀请输入框可用）");
        addStep(testInfo, "S0 场景与面板就绪", "passed",
          `场景=${ctx.locId}(${ctx.locName ?? ""}) 联机=${ctx.remote} 身份=${ctx.identity ?? "无"} partyId=${state?.partyId ?? "null"} 成员槽=${(panel?.memberSlots ?? []).length} 打开方式=${open.via} 输入框=${panel?.inviteBox?.input?.placeholder ?? "无"}`);
      });

      await test.step("S1 RN-1127-0529 单账号无效 ID 邀请探测（6 位数字 / 合法不存在 32 位 openid）", async () => {
        if (!panelReady) {
          summary.probe = { skipped: true, reason: "panel-not-ready" };
          return;
        }
        const six = await submitPartyInviteWithFeedback(page, "123456");
        await shot(page, testInfo, "01-invalid-6digit.png", "邀请 6 位数字 ID：客户端格式校验拒绝（玩家 ID 格式不正确）");
        const nonexistentId = newRandomOpenId();
        const nonex = await submitPartyInviteWithFeedback(page, nonexistentId);
        await shot(page, testInfo, "02-nonexistent-id.png", "邀请格式合法但不存在 openid：记录服务端结果与状态不变");
        probeOk = true;
        probe = {
          sixDigit: {
            input: "123456", ok: six.ok, clientRejected: six.clientRejected,
            inputValue: six.inputValue, errorText: six.errorText, errorVisible: six.errorVisible, invalid: six.invalid,
            outgoingDelta: six.outgoingDelta, memberDelta: six.memberDelta, partyIdChanged: six.partyIdChanged,
            partyAfter: six.partyAfter, freshToasts: six.freshToasts,
            rejectedByFormat: /格式不正确/.test(String(six.errorText ?? "")),
          },
          nonexistent: {
            openid: nonexistentId, ok: nonex.ok, clientRejected: nonex.clientRejected,
            inputValue: nonex.inputValue, errorText: nonex.errorText, errorVisible: nonex.errorVisible, invalid: nonex.invalid,
            outgoingDelta: nonex.outgoingDelta, memberDelta: nonex.memberDelta, partyIdChanged: nonex.partyIdChanged,
            partyAfter: nonex.partyAfter, freshToasts: nonex.freshToasts,
            toastRecorded: (nonex.freshToasts ?? []).length > 0,
            serverErrorLike: (nonex.freshToasts ?? []).some((t) => /找不到该玩家|不在线|无法|失败|错误|隐私/.test(t)),
          },
        };
        summary.probe = probe;
        addStep(testInfo, "S1 无效 ID 与不存在 ID 探测（单账号）", "passed",
          `6 位数字「123456」：输入值=${six.inputValue} 错误=「${six.errorText || "无"}」 客户端拒绝=${six.clientRejected} 发邀请增量=${six.outgoingDelta} 成员增量=${six.memberDelta} partyId变=${six.partyIdChanged}；32 位不存在 openid=${nonexistentId.slice(0, 8)}…：点击=${nonex.ok} 客户端拒绝=${nonex.clientRejected} toast=${JSON.stringify(nonex.freshToasts)} 邀请增量=${nonex.outgoingDelta} 成员增量=${nonex.memberDelta} partyId变=${nonex.partyIdChanged}`);
      });

      await test.step("S2 第二真人账号 B 与 2 人小队构造（产品接口前置）", async () => {
        summary.observed = { sourceFacts: { invite: partyInviteSourceFacts(), coop: partyCoopSourceFacts() } };
        if (!panelReady) throw new Error("前置失败（input）：小队面板未就绪，无法构造双号环境");
        const sessA = await readGameSession(page).catch(() => null);
        cleanupRealm = String(sessA?.realm ?? "3");
        cleanupEpoch = Number(sessA?.epoch ?? 4) || 4;
        const excludeIds = [];
        const probeRounds = [];
        let b = null;
        for (let round = 0; round < 4; round += 1) {
          b = await provisionSecondPartyAccount(browser, {
            excludeOpenids: [aOpenid].filter(Boolean), excludeIds, realm: cleanupRealm, epoch: cleanupEpoch,
            locId: SCENE_ID, why: `${CASE_ID}:B${round}`,
          });
          probeRounds.push({ round, ok: b.ok === true, reason: b.reason ?? null, attempts: b.attempts ?? [] });
          if (b.ok) break;
          for (const att of b.attempts ?? []) if (att?.id && !excludeIds.includes(att.id)) excludeIds.push(att.id);
        }
        second = b;
        summary.setup.bProbeRounds = probeRounds;
        if (!b.ok) throw new Error(`前置失败（state）：第二真人账号拉起失败（${b.reason ?? "unknown"}；rounds=${probeRounds.length}；attempts=${JSON.stringify(b.attempts ?? [])}）`);
        pageB = b.page;
        tokenB = b.token ?? null;
        bOpenid = String(b.openid ?? "");
        if (!tokenA || !tokenB || !aOpenid || !bOpenid) throw new Error("前置失败（state）：A/B 会话或 openid 缺失");
        const stB0 = await readPartyState(pageB);
        summary.setup.b = {
          accountId: b.accountId ?? null, name: b.name ?? null, openid: bOpenid, realm: cleanupRealm, epoch: cleanupEpoch,
          remote: stB0.remote === true, locId: stB0.locId ?? null, partyId: stB0.partyId ?? null, attempts: b.attempts ?? [],
        };
        const invited = await realmApiCall(page, {
          token: tokenA, action: "party.invite", realm: cleanupRealm, epoch: cleanupEpoch, payload: { target_openid: bOpenid },
        });
        if (!(invited?.ok === true && (invited.code === 0 || invited.code === null))) {
          throw new Error(`前置失败（state）：A 端 party.invite 未成功（code=${invited?.code ?? "无"} message=${invited?.message ?? "无"}）`);
        }
        const waitInv = await pollUntil(() => readPartyState(pageB),
          (s) => s.ok === true && Boolean(s.invite?.partyId) && s.invite?.fromOpenId === aOpenid,
          { timeoutMs: 15_000, pollMs: 250, label: `${CASE_ID}:B-invite`, log: false });
        const partyId = waitInv.value?.invite?.partyId ?? (await readPartyState(pageB)).invite?.partyId ?? null;
        if (!partyId) throw new Error(`前置失败（state）：B 端未收到 A 的小队邀请（invite=${JSON.stringify(waitInv.last?.invite ?? null)}）`);
        const accepted = await pageB.evaluate(async (id) => {
          const g = window.__game?.link?.g ?? window.__game ?? null;
          const social = g?.backend?.social ?? null;
          if (typeof social?.acceptPartyInvite !== "function") return { ok: false, reason: "no-accept-party-invite" };
          try {
            const res = await social.acceptPartyInvite(id);
            return { ok: res?.ok === true, reason: res?.ok === true ? null : String(res?.error ?? "accept-failed") };
          } catch (e) {
            return { ok: false, reason: String(e?.message ?? e).slice(0, 140) };
          }
        }, partyId).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        if (!accepted.ok) throw new Error(`前置失败（state）：B 端产品 acceptPartyInvite 未成功（${accepted.reason ?? "unknown"}）`);
        const pred = (s) => s.ok === true && Boolean(s.partyId) && s.memberCount === 2 && s.leaderOpenId === aOpenid;
        const waitA = await pollUntil(() => readPartyState(page), pred, { timeoutMs: 15_000, pollMs: 250, label: `${CASE_ID}:A-joined`, log: false });
        const waitB = await pollUntil(() => readPartyState(pageB), (s) => pred(s) && !s.invite,
          { timeoutMs: 15_000, pollMs: 250, label: `${CASE_ID}:B-joined`, log: false });
        const stA = waitA.value ?? (await readPartyState(page));
        const stB = waitB.value ?? (await readPartyState(pageB));
        summary.setup.party = {
          partyId: stA.partyId ?? null, leaderOpenId: stA.leaderOpenId ?? null, inviteVia: "party.invite + backend.social.acceptPartyInvite (setup)",
          a: { memberCount: stA.memberCount ?? 0, memberIds: stA.memberIds ?? [], locId: stA.locId ?? null },
          b: { memberCount: stB.memberCount ?? 0, memberIds: stB.memberIds ?? [], locId: stB.locId ?? null },
          bothJoined: waitA.ok === true && waitB.ok === true,
        };
        if (!waitA.ok || !waitB.ok) throw new Error(`前置失败（state）：两端 2 人小队未同步（A=${JSON.stringify(summary.setup.party.a)} B=${JSON.stringify(summary.setup.party.b)}）`);
        await openPartyPanel(page, { reason: `${CASE_ID}:A-2` });
        await pollUntil(() => readPartyPanel(page), (p) => p.open === true && (p.memberSlots ?? []).length === 2,
          { timeoutMs: 6_000, pollMs: 250, label: `${CASE_ID}:A-panel-2`, log: false });
        await shot(page, testInfo, "03-a-party-two-members.png", "A 端（队长）2 人小队面板：账号池 B 已真实入队");
        addStep(testInfo, "S2 第二真人账号 B 与 2 人小队构造", "passed",
          `B账号=${b.accountId}（${b.name}） 联机=${stB0.remote === true ? "是" : "否"} 场景=${stB0.locId ?? "无"} realm/epoch=${cleanupRealm}/${cleanupEpoch} 组队=${stA.partyId ?? "无"} 队长=A 人数=${stA.memberCount}/${stB.memberCount} 前置接口=party.invite+backend.social.acceptPartyInvite`);
      });

      await test.step("S3 RN-1127-0529 对已在队成员再次邀请", async () => {
        const open = await openPartyPanel(page, { reason: `${CASE_ID}:0529` });
        if (!open.ok) throw new Error(`前置失败（input）：A 端小队面板未打开（${open.reason ?? "unknown"}）`);
        const dup = await submitPartyInviteWithFeedback(page, bOpenid);
        const state = await readPartyState(page);
        const stateB = await readPartyState(pageB);
        const panel = await readPartyPanel(page);
        const alreadyMemberText = /对方已在你的小队中/.test(String(dup.errorText ?? ""))
          || (dup.freshToasts ?? []).some((t) => /对方已在你的小队中/.test(String(t)));
        const observed = {
          target: bOpenid, targetLen: String(bOpenid).length, ok: dup.ok === true, clientRejected: dup.clientRejected === true,
          errorText: dup.errorText ?? "", errorVisible: dup.errorVisible === true, alreadyMemberText,
          inputValue: dup.inputValue ?? null, freshToasts: dup.freshToasts ?? [],
          outgoingDelta: dup.outgoingDelta, memberDelta: dup.memberDelta, partyIdChanged: dup.partyIdChanged,
          partyAfter: dup.partyAfter ?? null, memberCount: state?.memberCount ?? 0, memberIds: state?.memberIds ?? [],
          partyId: state?.partyId ?? null, bMemberCount: stateB?.memberCount ?? 0,
          panelMemberSlots: (panel?.memberSlots ?? []).length,
          source: "backend/partyHud.ts:282-284 / net/realmClient.ts:1474 / social.go:135-230",
        };
        markExecuted(testInfo, ROW_0529, "S3 0529 对已在队成员再次邀请", "passed",
          `目标=B完整openid(${observed.targetLen}位) 客户端拒绝=${observed.clientRejected} 错误=「${observed.errorText || "无"}」 toast=${JSON.stringify(observed.freshToasts)} 邀请增量=${observed.outgoingDelta} 成员增量=${observed.memberDelta} partyId变=${observed.partyIdChanged} 人数=${observed.memberCount}/${observed.bMemberCount}`, observed);
      });

      await test.step("S4 RN-1127-0530 队长发起协同行动另一端收到", async () => {
        const synced = await pollUntil(() => readOnlineProbeContext(page),
          (c) => c.ok === true && (Number(c.realmMemberCount ?? 0) >= 2 || Number(c.seatPartySize ?? 0) >= 2),
          { timeoutMs: 10_000, pollMs: 250, label: `${CASE_ID}:seat-party-sync`, log: false });
        if (!synced.ok) throw new Error(`前置失败（state）：队长端队伍规模未同步到 2（realmMemberCount=${synced.last?.realmMemberCount ?? 0} seatPartySize=${synced.last?.seatPartySize ?? 0}）`);
        const toastsBefore = await readToasts(page);
        const travel = await actTravelGo(page, "roam");
        if (!travel.ok) throw new Error(`队长发起协同行动失败（${travel.err ?? travel.reason ?? "unknown"}）`);
        const toastsSeen = [];
        let prompt = await readCoopPrompt(pageB);
        const started = Date.now();
        while (Date.now() - started < 15_000) {
          await collectToasts(page, toastsSeen, toastsBefore);
          prompt = await readCoopPrompt(pageB);
          if (prompt.visible === true && /全队前往迈阿密海滨特区/.test(prompt.title)) break;
          await pageB.waitForTimeout(200).catch(() => undefined);
        }
        await collectToasts(page, toastsSeen, toastsBefore);
        const stateA = await readPartyState(page);
        const stateB = await readPartyState(pageB);
        const launchToastSeen = toastsSeen.some((t) => /已发起全队进入迈阿密海滨特区/.test(String(t)));
        const observed = {
          travel, prompt, promptWaitMs: Date.now() - started, toastsSeen, launchToastSeen,
          aState: { locId: stateA?.locId ?? null, partyId: stateA?.partyId ?? null, memberCount: stateA?.memberCount ?? 0 },
          bState: { locId: stateB?.locId ?? null, partyId: stateB?.partyId ?? null, memberCount: stateB?.memberCount ?? 0 },
          facts: partyCoopSourceFacts(),
        };
        await shot(pageB, testInfo, "04-b-coop-prompt.png", "B 端收到协同行动确认框：全队前往迈阿密海滨特区（接受/拒绝）");
        markExecuted(testInfo, ROW_0530, "S4 0530 队长发起协同行动另一端收到", "passed",
          `A命令=travel.go{id:roam} A场景=${observed.aState.locId} A发起toast=${launchToastSeen ? "已记录" : "未记录"} B确认框=${prompt.visible ? "可见" : "不可见"} 标题=「${prompt.title || "无"}」 文案=「${prompt.text || "无"}」 倒计时=${prompt.sec || "无"} 按钮=${prompt.acceptLabel}/${prompt.declineLabel} 等待=${observed.promptWaitMs}ms`, observed);
      });

      await test.step("S5 RN-1127-0531 队友拒绝后不强制转房", async () => {
        const beforeA = await readPartyState(page);
        const beforeB = await readPartyState(pageB);
        const click = await clickCoopDecline(pageB);
        if (!click.ok) throw new Error(`B 端点击确认框「拒绝」失败（${click.reason ?? "unknown"}）`);
        const waitGone = await pollUntil(() => readCoopPrompt(pageB), (p) => p.visible === false,
          { timeoutMs: 8_000, pollMs: 200, label: `${CASE_ID}:prompt-gone`, log: false });
        const toastsA = [];
        const toastsB = [];
        const started = Date.now();
        while (Date.now() - started < 6_000) {
          await collectToasts(page, toastsA);
          await collectToasts(pageB, toastsB);
          if ([...toastsA, ...toastsB].some((t) => /拒绝了小队行动提议/.test(String(t)))) break;
          await pageB.waitForTimeout(200).catch(() => undefined);
        }
        await collectToasts(page, toastsA);
        await collectToasts(pageB, toastsB);
        const afterA = await readPartyState(page);
        const afterB = await readPartyState(pageB);
        const promptAfter = await readCoopPrompt(pageB);
        const declineToast = [...toastsA, ...toastsB].filter((t) => /拒绝了小队行动提议/.test(String(t)));
        const observed = {
          click, waitGoneOk: waitGone.ok === true, waitGoneMs: waitGone.ms, promptAfter,
          declineToast, toastsA, toastsB,
          before: { aPartyId: beforeA?.partyId ?? null, bPartyId: beforeB?.partyId ?? null, aLocId: beforeA?.locId ?? null, bLocId: beforeB?.locId ?? null },
          after: {
            aLocId: afterA?.locId ?? null, bLocId: afterB?.locId ?? null,
            aPartyId: afterA?.partyId ?? null, bPartyId: afterB?.partyId ?? null,
            aMemberCount: afterA?.memberCount ?? 0, bMemberCount: afterB?.memberCount ?? 0,
          },
          source: "net/party.ts:653-656 respondPrompt(!accept) → readyCheck=null + toastParty，不 dispatchEnterCity",
        };
        await shot(pageB, testInfo, "05-b-declined.png", "B 端点「拒绝」后确认框消失，两端仍在火烈鸟礁且小队未解散");
        markExecuted(testInfo, ROW_0531, "S5 0531 队友拒绝后不强制转房", "passed",
          `拒绝点击=${click.ok} 确认框消失=${observed.waitGoneOk}(${observed.waitGoneMs}ms) 拒绝toast=${JSON.stringify(declineToast)} A场景=${observed.after.aLocId} B场景=${observed.after.bLocId} 队伍=${observed.after.aPartyId ?? "无"}/${observed.after.bPartyId ?? "无"} 人数=${observed.after.aMemberCount}/${observed.after.bMemberCount}`, observed);
      });
    } finally {
      const clean = { aLeave: null, bLeave: null, bClosed: false, panelClose: null };
      try {
        if (tokenA) clean.aLeave = await leavePartyViaApi(page, { token: tokenA, realm: cleanupRealm, epoch: cleanupEpoch })
          .catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 100) }));
        if (pageB && !pageB.isClosed() && tokenB) clean.bLeave = await leavePartyViaApi(pageB, { token: tokenB, realm: cleanupRealm, epoch: cleanupEpoch })
          .catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 100) }));
        if (pageB && !pageB.isClosed()) await closePartyPanel(pageB).catch(() => ({ ok: false }));
        if (second?.close) await second.close().catch(() => undefined);
        clean.bClosed = true;
        clean.panelClose = await closePartyPanel(page).catch(() => ({ ok: false }));
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        if (!page.isClosed()) await shot(page, testInfo, "99-restored.png", "收尾：双方产品离队并关闭 B 端与小队面板后的联机现场")
          .catch((e) => log("收尾截图失败", String(e?.message ?? e)));
        const st = await readSoloState(page).catch(() => null);
        summary.cleanup = { ...clean, locId: st?.locId ?? null, remote: st?.remote === true, panels: st?.panels ?? [] };
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
        summary.cleanup = { ...clean, error: String(err?.message ?? err).slice(0, 160) };
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // ===== 逐行 executed 与实测字段硬断言 =====
    const row0529 = summary.rows[ROW_0529]?.observed ?? null;
    const row0530 = summary.rows[ROW_0530]?.observed ?? null;
    const row0531 = summary.rows[ROW_0531]?.observed ?? null;
    expect(Boolean(summary.rows[ROW_0529]?.status === "executed" && row0529?.alreadyMemberText === true
      && row0529?.outgoingDelta === 0 && row0529?.memberDelta === 0 && row0529?.partyIdChanged === false
      && row0529?.memberCount === 2 && row0529?.bMemberCount === 2
      && (row0529?.memberIds ?? []).includes(bOpenid) && row0529?.partyId != null),
      `0529：对已在队成员 B 再次邀请应被判「对方已在你的小队中」且两端小队/邀请状态不变（row0529=${JSON.stringify(row0529)}）`).toBe(true); // A1
    expect(Boolean(summary.rows[ROW_0530]?.status === "executed" && row0530?.prompt?.visible === true
      && /全队前往迈阿密海滨特区/.test(String(row0530?.prompt?.title ?? ""))
      && /随队出发/.test(String(row0530?.prompt?.text ?? ""))
      && String(row0530?.prompt?.declineLabel ?? "").includes("拒绝")
      && row0530?.launchToastSeen === true && row0530?.travel?.ok === true
      && row0530?.aState?.locId === SCENE_ID && row0530?.bState?.locId === SCENE_ID),
      `0530：队长 travel.go 后 B 端应收到协同行动确认框、A 端应有发起 toast，且两端仍在火烈鸟礁（row0530=${JSON.stringify(row0530)}）`).toBe(true); // A2
    expect(Boolean(summary.rows[ROW_0531]?.status === "executed" && row0531?.click?.ok === true
      && row0531?.waitGoneOk === true && row0531?.promptAfter?.visible === false
      && (row0531?.declineToast ?? []).length > 0
      && row0531?.after?.aLocId === SCENE_ID && row0531?.after?.bLocId === SCENE_ID
      && row0531?.after?.aPartyId != null && row0531?.after?.aPartyId === row0531?.before?.aPartyId
      && row0531?.after?.aPartyId === row0531?.after?.bPartyId
      && row0531?.after?.aMemberCount === 2 && row0531?.after?.bMemberCount === 2),
      `0531：队友拒绝后确认框应消失、两端收到拒绝 toast，且不强制转房/不解散小队（row0531=${JSON.stringify(row0531)}）`).toBe(true); // A3
    expect(Boolean(second?.ok === true && aOpenid && bOpenid && aOpenid !== bOpenid
      && String(second?.realm ?? "") === cleanupRealm && Number(second?.epoch ?? 0) === cleanupEpoch
      && summary.setup?.b?.remote === true && summary.setup?.b?.locId === SCENE_ID
      && summary.setup?.party?.bothJoined === true && summary.setup?.party?.leaderOpenId === aOpenid),
      `第二真人账号应与 A 不同 openid、同 realm/epoch、同联机火烈鸟礁并组成 A 为队长的 2 人队（b=${JSON.stringify(summary.setup?.b ?? null)} party=${JSON.stringify(summary.setup?.party ?? null)}）`).toBe(true); // A4
    expect(probeOk, "单账号无效 ID 探测必须真实执行（面板就绪）").toBe(true); // probeOk
    {
      // A5 0529 单号探测①：6 位数字被客户端格式校验拒绝（玩家 ID 格式不正确）+ 输入保留 + 未发邀请/成员不变
      expect(Boolean(probe.sixDigit?.clientRejected === true && probe.sixDigit?.rejectedByFormat === true
        && probe.sixDigit?.inputValue === "123456" && probe.sixDigit?.outgoingDelta === 0 && probe.sixDigit?.memberDelta === 0
        && probe.sixDigit?.partyIdChanged === false),
        `6 位数字邀请应被客户端判「玩家 ID 格式不正确」且输入保留、不发请求（probe.sixDigit=${JSON.stringify(probe.sixDigit ?? null)}）`).toBe(true); // A5
      // A6 0529 单号探测②：随机合法 32 位不存在 openid 点击成功、无论服务端返回何文案均不得产生邀请/成员/组队变化（toast 实际记录）
      expect(Boolean(probe.nonexistent?.ok === true && probe.nonexistent?.outgoingDelta === 0 && probe.nonexistent?.memberDelta === 0
        && probe.nonexistent?.partyIdChanged === false && probe.nonexistent?.partyAfter?.outgoingCount === 0 && probe.nonexistent?.partyAfter?.partyId == null
        && (probe.nonexistent?.toastRecorded === true || probe.nonexistent?.errorVisible === true || probe.nonexistent?.clientRejected === true)),
        `合法 32 位不存在 openid 邀请应被拒绝（toast/错误记录）且状态不变（openid=${probe.nonexistent?.openid} nonexistent=${JSON.stringify(probe.nonexistent ?? null)}）`).toBe(true); // A6
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常或过小 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]); // A7
    expect(shots.map((s) => s.name).sort(), "证据截图清单应与约定一致").toEqual([...SHOT_NAMES].sort()); // A8
    expect(skippedRows, `全部业务行应已执行（零 skip）（skippedRows=${JSON.stringify(skippedRows)}）`).toEqual([]); // A9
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
