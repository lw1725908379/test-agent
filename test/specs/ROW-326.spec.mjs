/**
 * ROW-326 RN-1127-0532~0534｜协同行动超时未响应 / 独自前往不拉队友 / 城市中调整编成提示锁定
 * 一句话目的：联机小队协同行动三行业务（dev-items accounts=double），三行均真实执行：
 *   ① RN-1127-0532（双号行）：`provisionSecondPartyAccount` 在隔离 context 拉起同 realm/epoch、同联机火烈鸟礁的 B 端，
 *      用产品 `party.invite`/`backend.social.acceptPartyInvite` 组成 2 人队 → A 发 `travel.go{id:roam}` 发起全队进入 →
 *      B 端保持不操作等待 15s（PARTY_READY_MS）：当前源码 `net/party.ts:1088-1091` tick 清 readyCheck 并 toastParty
 *      「小队集结确认超时，行动已取消」，不 executeReadyCheck/dispatchEnterCity；正式州服另有 `net/realmClient.ts:2143-2151`
 *      waitForGroupSeat 等待队长席位路径（部署态可能不显示 B 端确认框，observed 记录实测、不伪造，标注 deployed>local）。
 *      硬判据：等待≥15s、两端仍 motel、2 人队同一 partyId、确认框最终消失、不转房。
 *   ② RN-1127-0533（双号行 + legacyCsvDiff）：队长选择「独自前往卢蒂湾」→ 源码无「独自前往」按钮（drops.ts:867-886 出口仅
 *      「打开全局地图」「前往迈阿密海滨特区」；i18n 残留未引用）；用产品命令 `travel.go{id:roam,solo:true}` 走
 *      `core/systems/travel.ts:170-189` 的 solo 参数：`net/host.ts:1441-1445` party.size>=2 → toast
 *      PARTY_SOLO_CITY_BLOCKED「单独进城前请先退出小队」拦截（不读条/不转房），州地图侧 `net/realmClient.ts:1488-1491`
 *      同口径；party=1 时 solo 等同普通进入。硬判据：拦截文案、B 端无确认框、两端仍在 motel、2 人队不变。
 *   ③ RN-1127-0534（单账号可执行）：联机 roam（城市）内真实按 P 打开小队面板：`backend/partyHud.ts:227 locked = isCityMap(curRoom)
 *      || prison || battle`（city/roam 即锁定，与人数无关）；`ui/panels/party.ts:302,315-318,326,329` canInvite=!locked&&!full&&
 *      (!partyId||leader)、lockPillLabel「行动中已锁定」、lockDescText「返回火烈鸟礁或大地图后可邀请或离队」、lockTip「主城行动或
 *      红名号羁留期间锁定小队编成；返回火烈鸟礁后可邀请或调整成员。」、idInputDisabled/inviteDisabled=locked||busy；
 *      DOM `.rn-pc-pm-lock-bar/.rn-pc-pm-lock-pill(title=lockTip)/.rn-pc-pm-lock-desc`（party-modal-view/index.ts:197-200,284-286）；
 *      断言面板打开、锁定条可见、pill 文案/title 与 desc 含锁定/主城行动/返回火烈鸟礁提示、邀请输入框与按钮禁用（调整编成被拦截）；
 *      单账号 limitation：城内仅本人（无第二队员，踢人/转让不可覆盖），锁定键为房间故对单人/多人生效一致。
 *
 * 产品源码依据（D:/codes/redname @ c911bce52c，只读；部署态 v10053 以实测为准）：
 * - 协同行动：`net/party.ts:30 PARTY_READY_MS=15000`、`:749-790 proposeEnterCity`（readyCheck kind enterCity/totalSec 15/
 *   expiresAtMs now+15s/发起 toast「已发起全队进入迈阿密海滨特区，等待队友确认」）、`:626-664 respondPrompt`、
 *   `:1088-1091` 超时清 readyCheck + toastParty「小队集结确认超时，行动已取消」、`:1129-1155` 镜像 prompt；
 *   `ui/hudParty.ts:98-125` 确认框 DOM；`net/host.ts:1437-1472 interceptCityTravel`；`net/realmClient.ts:2143-2151`；
 *   `core/systems/party.ts:35-77 partyCityEntryBlocked/partyCityEntryPlan`。
 * - 独自前往：`core/systems/drops.ts:867-886`；`core/systems/travel.ts:145-151,170-189 travel.go solo?:boolean`；
 *   `core/systems/party.ts:31 PARTY_SOLO_CITY_BLOCKED`；`net/host.ts:1441-1445`；`net/realmClient.ts:1484-1495`。
 * - 城市锁定：`backend/partyHud.ts:227,48-59`；`core/data/cityMaps.ts:7`；`ui/panels/party.ts:302,315-318,326,329-330`；
 *   `ui/panels/partyData.ts:164-205 buildPartyFooter`（locked hint「主城或战场行动期间锁定编成，返回火烈鸟礁后可离队」、leaveDisabled）；
 *   `ui-components/web/social/party-modal-view/index.ts:197-200,284-286`。
 * - 前置构造（测试能力）：`test/flows/g5-dev-g5-12.mjs:339-452 provisionSecondPartyAccount`（账号池登录 + profile.view 校验
 *   realm/epoch/prison_cleared + 隔离 context 注 session + enterScene）与 `:454-461 leavePartyViaApi`；
 *   `test/flows/session.mjs#realmApiCall` 的 `party.invite`；`test/flows/env-init.mjs#initTestEnv` / `scene.mjs#enterScene` 走产品 travel.go。
 *
 * 设计原则：
 * - 单 test / 一次前置：initTestEnv(roam,{force:false,ensureOnFoot:true})（联机城市；cases.json scene=roam）→ closeIntro →
 *   ensureInput → readOnlineProbeContext（remote/locId）→ probeCityPartyLock（真实 P 开面板；API 兜底记 via；hooks.onOpen 截图）。
 * - 全 skip 零容忍：0532/0533 的双号前置由账号池 + 产品接口自主构造，前置不足硬失败，不再 `readSecondAccountCapability` 行级 state skip。
 * - 证据截图 >1KB、result.json 增量中文 steps/shots；不写死坐标、无 GM；不改背包/身份/任务；finally 双方产品离队并关闭 B context。
 *
 * 业务流：
 *   S0 联机 roam 前置：initTestEnv(roam)→closeIntro→ensureInput→readOnlineProbeContext→截 00-env-roam.png
 *   S1 RN-1127-0534（执行）：probeCityPartyLock（hooks.onOpen 截 01-city-party-locked.png）→ analyzeCityPartyLock（锁条/文案/邀请禁用）
 *      → rows[0534] executed ok=problems 空
 *   S2 双号前置：initTestEnv(motel)→provisionSecondPartyAccount→party.invite/acceptPartyInvite→两端 2 人队同步→截 02-a-two-party.png
 *   S3 RN-1127-0532（执行）：A travel.go{id:roam}→B 等待 15s 不操作→截 03-b-coop-wait.png/04-b-timeout.png→两端状态硬断言
 *   S4 RN-1127-0533（执行）：A travel.go{id:roam,solo:true}→拦截 toast→截 05-a-solo-blocked.png→两端状态硬断言
 *   Z finally：leavePartyViaApi(A/B)→close B context→closeAllVisiblePanels→截 99-restored.png→readSoloState→attach/result
 *
 * 前置失败（硬失败，不 skip）：initTestEnv(roam/motel) 失败；非联机目标场景；ensureInput/面板未就绪；账号池无可用第二真人账号；
 *   party.invite/acceptPartyInvite 或两端 2 人队未同步；产品 travel.go 命令被拒。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env-roam.png、01-city-party-locked.png、02-a-two-party.png、03-b-coop-wait.png、04-b-timeout.png、
 *   05-a-solo-blocked.png、99-restored.png
 *
 * 断言顺序：0534 已执行硬断言（A1–A2）→ 0532/0533 逐行 executed 与实测字段（A3–A4）→ 第二真人账号前置（A5）→
 *   证据完整性（A6）→ 截图清单（A7）→ 全执行守卫 skippedRows=[]（A8）。
 * 预期耗时：<6 分钟（init roam/motel 20–60s；B 拉起 30–90s；15s 超时 + 双号读数 30s；截图 7s；test.setTimeout 420s）。
 * 资源预算：联机 roam/motel 单主账号 + 账号池真实第二账号（隔离 incognito context）；组队前置仅用产品 party.invite/acceptPartyInvite，
 *   被测动作走产品 travel.go；无 GM 物品/资金/刷敌/锁血；收尾双方离队并关闭 B context；不改 lane/账号/共享房。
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
import { readPartyState, ensureSoloPartyState, provisionSecondPartyAccount, leavePartyViaApi } from "../flows/g5-dev-g5-12.mjs";
import {
  readOnlineProbeContext, probeCityPartyLock, analyzeCityPartyLock,
  partyCityLockSourceFacts, partyCoopSourceFacts, partyTravelSourceFacts,
} from "../flows/g5-dev-g5-16.mjs";

const CASE_ID = "ROW-326";
const ROW_0532 = "RN-1127-0532";
const ROW_0533 = "RN-1127-0533";
const ROW_0534 = "RN-1127-0534";
const CASE_IDS = [ROW_0532, ROW_0533, ROW_0534];
const SCENE_ID = "roam";
const SCENE_COOP_ID = "motel";
const SHOT_NAMES = [
  "00-env-roam.png", "01-city-party-locked.png", "02-a-two-party.png", "03-b-coop-wait.png",
  "04-b-timeout.png", "05-a-solo-blocked.png", "99-restored.png",
];

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-G5-16", caseId: CASE_ID, scene: SCENE_ID, rows: {}, setup: {}, observed: {}, cleanup: null,
  gm: [], limitations: [], legacyCsvDiff: [
    "RN-1127-0533 旧 CSV「队长选择「独自前往卢蒂湾」→ 读条开始/队友端未出现确认框/队长单独进入」：当前源码无「独自前往」按钮（core/systems/drops.ts:867-886 火烈鸟礁出口仅 打开全局地图/前往迈阿密海滨特区；i18n 残留字符串未引用；core/systems/party.ts:48-77 partyCityEntryPlan 标签仅 进入/全队进入/准备并提醒队长/提醒队长出发）；travel.go 的 solo 参数在 party.size>=2 时被 net/host.ts:1441-1445 toast PARTY_SOLO_CITY_BLOCKED「单独进城前请先退出小队」拦截（不读条不拉队友）；party=1 时 solo 等同普通进入。按源码记录并记 legacyCsvDiff；双号前置由账号池自主构造后真实执行。",
    "RN-1127-0532 旧 CSV「记录队长提示及是否发生转房，不预设 UI 细节」：当前源码超时清理（net/party.ts:1088-1091）清 readyCheck 并 toastParty「小队集结确认超时，行动已取消」，不 executeReadyCheck/dispatchEnterCity/不转房；正式州服还可走 net/realmClient.ts:2143-2151 waitForGroupSeat 路径，部署态确认框是否出现以实测为准，双号回归以两端状态为硬判据。",
  ],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0532~0534｜协同行动超时未响应 / 独自前往不拉队友 / 城市中调整编成提示锁定",
      module: "存档与联机", wi: "DEV-G5-16",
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

/** 读 B 端协同行动确认框（ui/hudParty.ts:98-125 → party-invite-banner DOM）。 */
const readCoopPrompt = (page) => page.evaluate(() => {
  const vis = (el) => {
    if (!el || el.hidden === true) return false;
    const r = el.getBoundingClientRect();
    return r.width > 2 && r.height > 2;
  };
  const tx = (el) => String(el?.innerText || el?.textContent || "").replace(/\s+/g, " ").trim();
  const root = document.querySelector('[data-rn-component="party-invite-banner"]');
  if (!root || !vis(root)) return { visible: false, title: "", text: "", sec: "", acceptLabel: "", declineLabel: "" };
  return {
    visible: true,
    title: tx(root.querySelector(".rn-pc-party-invite-title")),
    text: tx(root.querySelector(".rn-pc-party-invite-text")),
    sec: tx(root.querySelector(".rn-pc-party-invite-sec")),
    acceptLabel: tx(root.querySelector(".rn-pc-party-invite-btn.is-accept")),
    declineLabel: tx(root.querySelector(".rn-pc-party-invite-btn.is-decline")),
  };
}).catch(() => ({ visible: false, title: "", text: "", sec: "", acceptLabel: "", declineLabel: "" }));

/** 队长发起进城：与火烈鸟礁出口菜单 done(option=roam) 同一产品命令（core/systems/drops.ts:882-885）；solo 走 travel.ts:170-189。 */
const actTravelGo = (page, dest, { solo = false } = {}) => page.evaluate(({ id, solo: isSolo }) => {
  const g = window.__game?.link?.g ?? window.__game ?? null;
  if (!g || typeof g.act !== "function") return { ok: false, reason: "no-game" };
  try {
    const err = g.act("travel.go", isSolo ? { id, solo: true } : { id });
    return { ok: !err, err: err ? String(err) : null, locId: g.loc?.def?.id ?? null, solo: isSolo };
  } catch (e) {
    return { ok: false, reason: String(e?.message ?? e).slice(0, 140) };
  }
}, { id: dest, solo }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));

const collectToasts = async (page, into, before = []) => {
  for (const t of await readToasts(page)) {
    if (!into.includes(t) && !before.includes(t)) into.push(t);
  }
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-326｜协同行动超时/独自前往/城市编成锁定", () => {
  test("RN-1127-0532~0534｜协同行动超时未响应 / 独自前往不拉队友 / 城市中调整编成提示锁定", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { page, browser } = game;
    saveResult(testInfo);
    let lockRes = null;
    let pageB = null;
    let second = null;
    let tokenA = null;
    let tokenB = null;
    let aOpenid = null;
    let bOpenid = null;
    let cleanupRealm = "3";
    let cleanupEpoch = 4;

    try {
      await test.step("S0 联机 roam（城市）前置", async () => {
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
        await shot(page, testInfo, "00-env-roam.png", "联机迈阿密城内现场（进入城市编成锁定探测）");
        addStep(testInfo, "S0 场景就绪", "passed",
          `场景=${ctx.locId}(${ctx.locName ?? ""}) 联机=${ctx.remote} 身份=${ctx.identity ?? "无"} partySize=${ctx.partySize ?? "?"} 同场其他玩家=${ctx.otherPlayers ?? "?"}`);
      });

      await test.step("S1 RN-1127-0534 城市中调整编成提示锁定（真实 P 开小队面板）", async () => {
        const probe = await probeCityPartyLock(page, {
          reason: `${CASE_ID}-city-lock`,
          hooks: { onOpen: async () => { await shot(page, testInfo, "01-city-party-locked.png", "城内小队面板：锁定条（行动中已锁定/主城行动期间锁定编成）与邀请禁用"); } },
        });
        lockRes = analyzeCityPartyLock(probe);
        summary.observed.lockProbe = {
          open: probe.open, clickClose: probe.close,
          problems: lockRes.problems, ok: lockRes.ok, inviteDisabled: lockRes.inviteDisabled,
          lock: lockRes.lock, panel: lockRes.panel, state: lockRes.state, ctx: lockRes.ctx,
          sourceFacts: partyCityLockSourceFacts(),
        };
        if (probe.open?.ok !== true || probe.panel?.open !== true) throw new Error(`前置失败（input）：城内小队面板未打开（open=${probe.open?.ok} via=${probe.open?.via ?? "-"} reason=${probe.open?.reason ?? "unknown"}）`);
        const ok534 = lockRes.problems.length === 0;
        summary.rows[ROW_0534] = {
          status: "executed", ok: ok534, problems: lockRes.problems,
          lock: lockRes.lock, panel: lockRes.panel, state: lockRes.state,
          limitation: "单账号城内仅本人（无第二队员，踢人/转让队长等多人调整不可覆盖）；locked 键为房间（partyHud.ts:227 isCityMap）而非人数，锁定/提示/邀请禁用对单人与多人一致",
        };
        addStep(testInfo, `${ROW_0534} 城市中调整编成提示锁定`, ok534 ? "passed" : "failed",
          `面板打开=${probe.open?.ok}（via=${probe.open?.via}）；锁定条可见=${lockRes.lock?.visible}；pill=「${lockRes.lock?.pillText ?? "无"}」(title=「${lockRes.lock?.pillTitle ?? "无"}」)；desc=「${lockRes.lock?.descText ?? "无"}」；邀请输入禁用=${lockRes.lock?.input?.disabled} 邀请按钮禁用=${lockRes.lock?.button?.disabled}；problems=${lockRes.problems.join("；") || "无"}`);
      });

      await test.step("S2 第二真人账号 B 与 2 人小队构造（产品接口前置）", async () => {
        summary.observed.sourceFacts = { coop: partyCoopSourceFacts(), travel: partyTravelSourceFacts(), cityLock: partyCityLockSourceFacts() };
        const motel = await initTestEnv(page, SCENE_COOP_ID, { force: true, ensureOnFoot: true, testInfo, why: `${CASE_ID}:motel` });
        if (!motel.ok) throw new Error(`前置失败（scene）：initTestEnv(${SCENE_COOP_ID}) 未就绪（${motel.reason ?? "unknown"}）`);
        await closeIntro(page).catch(() => undefined);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) throw new Error(`前置失败（input）：ensureInput(motel) ${ub.reason ?? "unknown"}`);
        const ctxA = await readOnlineProbeContext(page);
        if (!ctxA.ok || ctxA.remote !== true || ctxA.locId !== SCENE_COOP_ID) throw new Error(`前置失败（scene）：非联机 ${SCENE_COOP_ID} 态（locId=${ctxA.locId ?? "无"} remote=${ctxA.remote}）`);
        const solo = await ensureSoloPartyState(page, { summary, why: `${CASE_ID}:A` });
        if (!solo.ok) throw new Error(`前置失败（state）：A 端未恢复单人队（${solo.reason ?? "unknown"}）`);
        const sessA = await readGameSession(page).catch(() => null);
        cleanupRealm = String(sessA?.realm ?? "3");
        cleanupEpoch = Number(sessA?.epoch ?? 4) || 4;
        tokenA = await readSessionToken(page).catch(() => null);
        const stA0 = await readPartyState(page);
        aOpenid = stA0?.openid ?? null;
        if (!tokenA || !aOpenid) throw new Error("前置失败（state）：A 会话 token/openid 缺失");
        const excludeIds = [];
        const probeRounds = [];
        let b = null;
        for (let round = 0; round < 4; round += 1) {
          b = await provisionSecondPartyAccount(browser, {
            excludeOpenids: [aOpenid], excludeIds, realm: cleanupRealm, epoch: cleanupEpoch,
            locId: SCENE_COOP_ID, why: `${CASE_ID}:B${round}`,
          });
          probeRounds.push({ round, ok: b.ok === true, reason: b.reason ?? null, attempts: b.attempts ?? [] });
          if (b.ok) break;
          for (const att of b.attempts ?? []) if (att?.id && !excludeIds.includes(att.id)) excludeIds.push(att.id);
        }
        second = b;
        summary.setup.bProbeRounds = probeRounds;
        if (!b.ok) throw new Error(`前置失败（state）：第二真人账号拉起失败（${b.reason ?? "unknown"}；rounds=${probeRounds.length}）`);
        pageB = b.page;
        tokenB = b.token ?? null;
        bOpenid = String(b.openid ?? "");
        if (!tokenB || !bOpenid || aOpenid === bOpenid) throw new Error("前置失败（state）：B 会话 token/openid 缺失或与 A 相同");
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
          } catch (e) { return { ok: false, reason: String(e?.message ?? e).slice(0, 140) }; }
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
        const synced = await pollUntil(() => readOnlineProbeContext(page),
          (c) => c.ok === true && (Number(c.realmMemberCount ?? 0) >= 2 || Number(c.seatPartySize ?? 0) >= 2),
          { timeoutMs: 10_000, pollMs: 250, label: `${CASE_ID}:seat-party-sync`, log: false });
        if (!synced.ok) throw new Error(`前置失败（state）：队长端队伍规模未同步到 2（realmMemberCount=${synced.last?.realmMemberCount ?? 0} seatPartySize=${synced.last?.seatPartySize ?? 0}）`);
        await shot(page, testInfo, "02-a-two-party.png", "A 端（队长）2 人小队：账号池 B 已真实入队同联机火烈鸟礁");
        addStep(testInfo, "S2 双号前置就绪", "passed",
          `B账号=${b.accountId}（${b.name}） 联机=${stB0.remote === true ? "是" : "否"} 场景=${stB0.locId ?? "无"} realm/epoch=${cleanupRealm}/${cleanupEpoch} 组队=${stA.partyId ?? "无"} 队长=A 人数=${stA.memberCount}/${stB.memberCount} 前置接口=party.invite+backend.social.acceptPartyInvite`);
      });

      await test.step("S3 RN-1127-0532 协同行动超时未响应（B 端 15s 不操作）", async () => {
        const beforeA = await readPartyState(page);
        const beforeB = await readPartyState(pageB);
        const toastsA = [];
        const toastsB = [];
        const toastsBeforeA = await readToasts(page);
        const toastsBeforeB = await readToasts(pageB);
        const travel = await actTravelGo(page, SCENE_ID);
        if (!travel.ok) throw new Error(`队长发起协同行动失败（${travel.err ?? travel.reason ?? "unknown"}）`);
        const started = Date.now();
        let promptAt = await readCoopPrompt(pageB);
        while (Date.now() - started < 5_000) {
          await collectToasts(page, toastsA, toastsBeforeA);
          await collectToasts(pageB, toastsB, toastsBeforeB);
          promptAt = await readCoopPrompt(pageB);
          if (promptAt.visible === true && /全队前往迈阿密海滨特区/.test(promptAt.title)) break;
          await pageB.waitForTimeout(200).catch(() => undefined);
        }
        await shot(pageB, testInfo, "03-b-coop-wait.png", "B 端等待协同行动确认（保持不操作）：发起后现场与确认框状态");
        while (Date.now() - started < 16_500) {
          await collectToasts(page, toastsA, toastsBeforeA);
          await collectToasts(pageB, toastsB, toastsBeforeB);
          await pageB.waitForTimeout(250).catch(() => undefined);
        }
        await collectToasts(page, toastsA, toastsBeforeA);
        await collectToasts(pageB, toastsB, toastsBeforeB);
        const waitMs = Date.now() - started;
        const promptAfter = await readCoopPrompt(pageB);
        const afterA = await readPartyState(page);
        const afterB = await readPartyState(pageB);
        const timeoutToasts = [...toastsA, ...toastsB].filter((t) => /超时|行动已取消/.test(String(t)));
        const observed = {
          travel, waitMs, promptAt, promptAfter, toastsA, toastsB, timeoutToasts,
          before: { aPartyId: beforeA?.partyId ?? null, bPartyId: beforeB?.partyId ?? null, aLocId: beforeA?.locId ?? null, bLocId: beforeB?.locId ?? null },
          after: {
            aLocId: afterA?.locId ?? null, bLocId: afterB?.locId ?? null,
            aPartyId: afterA?.partyId ?? null, bPartyId: afterB?.partyId ?? null,
            aMemberCount: afterA?.memberCount ?? 0, bMemberCount: afterB?.memberCount ?? 0,
          },
          source: "net/party.ts:30,749-790,1088-1091（PARTY_READY_MS=15s，超时清 readyCheck 不 dispatchEnterCity）；net/realmClient.ts:2143-2151",
        };
        await shot(pageB, testInfo, "04-b-timeout.png", "B 端 15s 超时后现场：确认框消失，两端仍在火烈鸟礁且 2 人队不变");
        markExecuted(testInfo, ROW_0532, "S3 0532 协同行动超时未响应", "passed",
          `A命令=travel.go{id:${SCENE_ID}} 等待=${waitMs}ms B确认框=${promptAt.visible ? `可见（${promptAt.title}）` : "部署态未出现"} 超时后确认框=${promptAfter.visible ? "仍可见" : "已消失"} 超时toast=${JSON.stringify(timeoutToasts)} A场景=${observed.after.aLocId} B场景=${observed.after.bLocId} 队伍=${observed.after.aPartyId ?? "无"}/${observed.after.bPartyId ?? "无"} 人数=${observed.after.aMemberCount}/${observed.after.bMemberCount}`, observed);
      });

      await test.step("S4 RN-1127-0533 独自前往不拉队友（solo 进城被拦截）", async () => {
        const beforeA = await readPartyState(page);
        const beforeB = await readPartyState(pageB);
        const toastsBefore = await readToasts(page);
        const toastsA = [];
        const travel = await actTravelGo(page, SCENE_ID, { solo: true });
        if (!travel.ok) throw new Error(`队长发起 solo 进城失败（${travel.err ?? travel.reason ?? "unknown"}）`);
        const started = Date.now();
        while (Date.now() - started < 5_000) {
          await collectToasts(page, toastsA, toastsBefore);
          if (toastsA.some((t) => /单独进城前请先退出小队/.test(String(t)))) break;
          await page.waitForTimeout(200).catch(() => undefined);
        }
        await collectToasts(page, toastsA, toastsBefore);
        const afterA = await readPartyState(page);
        const afterB = await readPartyState(pageB);
        const promptB = await readCoopPrompt(pageB);
        const blockedToasts = toastsA.filter((t) => /单独进城前请先退出小队/.test(String(t)));
        const observed = {
          travel, toastsA, blockedToasts, promptB,
          before: { aPartyId: beforeA?.partyId ?? null, bPartyId: beforeB?.partyId ?? null, aLocId: beforeA?.locId ?? null, bLocId: beforeB?.locId ?? null },
          after: {
            aLocId: afterA?.locId ?? null, bLocId: afterB?.locId ?? null,
            aPartyId: afterA?.partyId ?? null, bPartyId: afterB?.partyId ?? null,
            aMemberCount: afterA?.memberCount ?? 0, bMemberCount: afterB?.memberCount ?? 0,
          },
          source: "core/systems/travel.ts:170-189；net/host.ts:1441-1445 PARTY_SOLO_CITY_BLOCKED；net/realmClient.ts:1488-1491",
        };
        await shot(page, testInfo, "05-a-solo-blocked.png", "A 端 solo 进城被产品拦截：单独进城前请先退出小队（不读条不转房）");
        markExecuted(testInfo, ROW_0533, "S4 0533 独自前往不拉队友", "passed",
          `A命令=travel.go{id:${SCENE_ID},solo:true} 拦截toast=${JSON.stringify(blockedToasts)} B确认框=${promptB.visible ? "可见" : "不可见"} A场景=${observed.after.aLocId} B场景=${observed.after.bLocId} 队伍=${observed.after.aPartyId ?? "无"}/${observed.after.bPartyId ?? "无"} 人数=${observed.after.aMemberCount}/${observed.after.bMemberCount}`, observed);
      });
    } finally {
      const clean = { aLeave: null, bLeave: null, bClosed: false };
      try {
        if (tokenA) clean.aLeave = await leavePartyViaApi(page, { token: tokenA, realm: cleanupRealm, epoch: cleanupEpoch })
          .catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 100) }));
        if (pageB && !pageB.isClosed() && tokenB) clean.bLeave = await leavePartyViaApi(pageB, { token: tokenB, realm: cleanupRealm, epoch: cleanupEpoch })
          .catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 100) }));
        if (second?.close) await second.close().catch(() => undefined);
        clean.bClosed = true;
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        if (!page.isClosed()) await shot(page, testInfo, "99-restored.png", "收尾：双方产品离队并关闭 B 端与面板后的联机现场").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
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
    const obs = lockRes ?? {};
    // A1 0534：城内锁定条可见 + 文案（行动中已锁定 / lockTip 主城行动…锁定小队编成 / desc 返回火烈鸟礁）+ 邀请输入/按钮禁用
    expect(obs.problems ?? [], `0534 城市编成锁定探测问题：${(obs.problems ?? []).join("；") || "无"}（lock=${JSON.stringify(obs.lock ?? null)} panel=${JSON.stringify(obs.panel ?? null)} state=${JSON.stringify(obs.state ?? null)}）`).toEqual([]); // A1
    // A2 0534：锁定条/提示/禁用关键字段硬断言
    expect(Boolean(obs.lock?.visible === true && /锁定/.test(String(obs.lock?.pillText ?? ""))
      && /主城行动/.test(String(obs.lock?.pillTitle ?? "")) && /锁定/.test(String(obs.lock?.pillTitle ?? "")) && /编成/.test(String(obs.lock?.pillTitle ?? ""))
      && /返回火烈鸟礁/.test(String(obs.lock?.descText ?? ""))
      && (obs.lock?.input?.disabled === true || obs.lock?.button?.disabled === true)),
      `0534 城内小队面板应显示锁定条（行动中已锁定/主城行动期间锁定小队编成）并禁用邀请（lock=${JSON.stringify(obs.lock ?? null)}）`).toBe(true); // A2
    const row0532 = summary.rows[ROW_0532]?.observed ?? null;
    const row0533 = summary.rows[ROW_0533]?.observed ?? null;
    // A3 0532：B 端 15s 不操作后确认框消失、两端仍在火烈鸟礁且 2 人队不变（不转房）
    expect(Boolean(summary.rows[ROW_0532]?.status === "executed" && row0532?.travel?.ok === true
      && Number(row0532?.waitMs ?? 0) >= 15_000 && row0532?.promptAfter?.visible === false
      && (!row0532?.promptAt?.visible || /全队前往迈阿密海滨特区/.test(String(row0532.promptAt.title ?? "")))
      && row0532?.after?.aLocId === SCENE_COOP_ID && row0532?.after?.bLocId === SCENE_COOP_ID
      && row0532?.after?.aPartyId != null && row0532.after.aPartyId === row0532.after.bPartyId
      && row0532.after.aPartyId === row0532.before?.aPartyId
      && row0532.after.aMemberCount === 2 && row0532.after.bMemberCount === 2),
      `0532：队长发起全队进入后 B 端不操作 15s 超时，确认框应消失、两端仍在火烈鸟礁且 2 人队不变（row0532=${JSON.stringify(row0532)}）`).toBe(true); // A3
    // A4 0533：solo 进城被产品文案拦截、B 端无确认框、两端仍在火烈鸟礁且 2 人队不变
    expect(Boolean(summary.rows[ROW_0533]?.status === "executed" && row0533?.travel?.ok === true
      && (row0533?.blockedToasts ?? []).length > 0 && row0533?.promptB?.visible === false
      && row0533?.after?.aLocId === SCENE_COOP_ID && row0533?.after?.bLocId === SCENE_COOP_ID
      && row0533?.after?.aPartyId != null && row0533.after.aPartyId === row0533.after.bPartyId
      && row0533.after.aPartyId === row0533.before?.aPartyId
      && row0533.after.aMemberCount === 2 && row0533.after.bMemberCount === 2),
      `0533：2 人队中 solo 进城应被「单独进城前请先退出小队」拦截，B 端无确认框且不转房/不解散（row0533=${JSON.stringify(row0533)}）`).toBe(true); // A4
    // A5：第二真人账号与 A 不同 openid、同 realm/epoch、同联机火烈鸟礁并组成 A 为队长的 2 人队
    expect(Boolean(second?.ok === true && aOpenid && bOpenid && aOpenid !== bOpenid
      && String(second?.realm ?? "") === cleanupRealm && Number(second?.epoch ?? 0) === cleanupEpoch
      && summary.setup?.b?.remote === true && summary.setup?.b?.locId === SCENE_COOP_ID
      && summary.setup?.party?.bothJoined === true && summary.setup?.party?.leaderOpenId === aOpenid
      && summary.rows[ROW_0534]?.status === "executed"),
      `第二真人账号应与 A 不同 openid、同 realm/epoch、同联机火烈鸟礁并组成 A 为队长的 2 人队；0534 真实执行（b=${JSON.stringify(summary.setup?.b ?? null)} party=${JSON.stringify(summary.setup?.party ?? null)}）`).toBe(true); // A5

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常或过小 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]); // A6
    expect(shots.map((s) => s.name).sort(), "证据截图清单应与约定一致").toEqual([...SHOT_NAMES].sort()); // A7
    expect(skippedRows, `全部业务行应已执行（零 skip）（skippedRows=${JSON.stringify(skippedRows)}）`).toEqual([]); // A8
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
