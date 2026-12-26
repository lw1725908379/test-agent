/**
 * ROW-324 RN-1127-0526~0528｜小队2人时查看成员 / 小队满员时再邀请 / 邀请自己
 * 一句话目的：联机火烈鸟礁（motel）单账号真实 UI（initTestEnv → 真实按 P 打开小队面板）：① 0528 邀请自己——读取本人完整 32 位 openid，
 *            在输入框粘贴本人 ID 并点击「邀请组队」→ 客户端 validatePartyInviteInput 直接返回「不能邀请自己」（语义等价 CSV「无法邀请自己」），
 *            输入框保留原文、aria-invalid=true、不发送 party.invite（outgoingInvites/partyId 不变，成员仍仅本人 1 人）；
 *            ② 0526（2 人小队查看成员与人数）与 0527（满员再邀请提示）均需第二真人账号同联机火烈鸟礁组成 2 人/满员小队，
 *            单账号不可构造 → 行级 data-precondition(state) skip 并写明源码依据（不同 slot ≠ 服务端角色隔离；不伪造 B 端）。
 *
 * 产品源码口径（D:/codes/redname @ e33eb722bb，只读）：
 *   - 0528：`ui/panels/party.ts:246-255,288-295`（remote 输入框 maxLength=40、placeholder「粘贴好友完整 ID」、idDraft 保留输入）；
 *     `backend/partyHud.ts:257-289 validatePartyInviteInput`：normalizeOpenId(myId) 与目标相等 → `{ok:false,error:"不能邀请自己"}`（先于其它校验，
 *     需先通过 32 位小写十六进制格式校验；本人完整 openid 来自 `g.realm.openid` / `backend.social.party().openid`）；客户端直接渲染
 *     `.rn-pc-pm-reason`「不能邀请自己」并 `aria-invalid=true`，**不发送 `party.invite`**；兜底 `backend/remote/social.ts:191-213` 与
 *     服务端 `services/lobby/internal/service/social.go:143-145 ErrLobbySquadSelfInvite`「不能邀请自己加入小队」。
 *     契约原文「显示无法邀请自己」与源码「不能邀请自己」语义一致（记 legacyCsvDiff 文案差异；断言按 /不能邀请自己|无法邀请自己/）。
 *   - 0526/0527 双号硬前置：`PARTY_SLOTS` 容量 3（`core/config.ts`、`party.ts:1-5`）；0526 需 2 人队（`buildRealmPartyView` 成员/队长视图、
 *     tab label「小队 (2/3)」）；0527 满员提示：客户端 `validatePartyInviteInput` `count>=3 → 「小队人数已满（上限 3 人）」`、
 *     `count+outgoing>=3 → 「待回应的邀请已满」`；`party.ts:329-340` `full = members + invites >= 3`，`inviteDisabledReason=「小队已满（3/3）」`；
 *     `remote/social.ts:198-205` 同口径；服务端 ErrLobbySquadFull「小队最多三人」。需第二真人账号在同一 realm/epoch 的联机火烈鸟礁在线接受邀请，
 *     单账号无法构造（旧 CSV「6 位 ID/小队已满」记 legacyCsvDiff）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(page,"motel",{force:true,ensureOnFoot:true})（联机火烈鸟礁；失败 → 三行 scene skip）；closeIntro；ensureInput（失败 → 三行 input skip）；
 *            closeAllVisiblePanels；readPartyState 校验 remote=true/locId=motel（失败 → 三行 scene skip）；ensureSoloPartyState 清残留队伍（失败 → 三行 state skip）；
 *            openPartyPanel（真实 KeyP，失败面板 API 兜底记 via；失败 → 三行 input skip）→ 读 readPartyPanel/readPartyState + readSecondAccountCapability
 *            → 截 00-solo-party-panel.png
 *      断言：A1 初始化成功、A2 remote=true、A3 locId=motel、A4 面板打开（记录 via）、A5 基线 partyId=null、A6 第二账号能力 available=false
 *   S1 RN-1127-0528 邀请自己
 *      前置：面板已打开；本人完整 32 位十六进制 openid 可读（不可读/非 32 位 → state skip）
 *      动作：submitPartyInvite(page, ownOpenid)（真实 fill 本人完整 ID → 点击「邀请组队」）→ 截 01-invite-self-rejected.png
 *            → 复读 readPartyPanel 成员槽
 *      断言：A7 本人 openid 为 32 位小写十六进制、A8 行 0528 executed、A9 输入框保留本人完整 ID、A10 错误文案匹配 /不能邀请自己|无法邀请自己/、
 *            A11 错误可见、A12 input aria-invalid=true、A13 outgoingInvites 增量 0（未发送邀请）、A14 partyId 未变仍 null、
 *            A15 成员槽仍仅本人 1 个且 isMe
 *   S2 RN-1127-0526 / 0527（双号硬前置）
 *      动作：skipRow(state, 含「第二」与源码依据)：0526 需 2 人小队（第二真人账号接受邀请）；0527 需满员（3 人/1 人+2 待回应邀请）
 *            → summary.rows 记录 observed（单人 memberSlots=1、partyId=null、满员提示文案源码依据）
 *      断言：A16 两行 status=skipped 且 kind=state、A17 skippedRows 清单一致、A18 两行原因均含「第二」
 *   Z 收尾（finally 必跑）
 *      动作：closePartyPanel → closeAllVisiblePanels → 截 99-restored.png → attach/result
 *      断言：A19 badShots=[]、A20 截图清单一致 → 0526/0527 双号前置缺口记录 skippedRows（不再 test.skip）→
 *            A21 skippedRows===[] 守卫（仅具备双号环境真实执行后可达）
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(motel) 失败/非联机火烈鸟礁（scene：场景/交互点 locId）
 *   - input：ensureInput 失败；openPartyPanel 失败；输入框 fill 未生效/邀请按钮禁用或未命中（input：焦点/输入框/menu/option）
 *   - state：残留小队/待回应邀请无法清除、本人完整 openid 不可读；0526/0527 需第二真人账号（state：身份/identity/一次性前置/联机）
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-solo-party-panel.png、01-invite-self-rejected.png、99-restored.png
 * 预期耗时：<1.5 分钟（initTestEnv(motel) 15–60s + 面板/输入/截图 10s；test.setTimeout 300s）。
 *
 * 断言顺序：S0–S2 真实 UI 动作/截图/落盘 → finally 收尾 →（若 0528 未能执行则）先 data-precondition skip →
 *           证据完整性 + A1–A20 硬断言 → 因 0526/0527 双号前置缺口记 skippedRows → A21 skippedRows===[] 硬断言判失败（禁止 skip 落地）。
 * 资源预算：initTestEnv(motel) 联机 motel 单账号真实 UI（KeyP 小队面板邀请自己/本人 ID 校验并读回执）；无 GM 物品/资金/刷敌/锁血；双号行按 state skip 不伪造 B 端；收尾关面板；不改 lane/账号/共享房。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { closeAllVisiblePanels } from "../flows/b09-dev-b09-06.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  readSecondAccountCapability, readPartyState, readPartyPanel, openPartyPanel, closePartyPanel, submitPartyInvite, ensureSoloPartyState,
} from "../flows/g5-dev-g5-12.mjs";

const CASE_ID = "ROW-324";
const ROW_0526 = "RN-1127-0526";
const ROW_0527 = "RN-1127-0527";
const ROW_0528 = "RN-1127-0528";
const ROWS = [ROW_0526, ROW_0527, ROW_0528];
const SHOT_NAMES = ["00-solo-party-panel.png", "01-invite-self-rejected.png", "99-restored.png"];
const SKIP_REASONS = {
  [ROW_0526]: "需已组成 2 人小队后按 P 查看成员与人数（需第二真人账号 + 独立浏览器同联机火烈鸟礁接受邀请；当前单账号未组队 partyId=null，成员槽仅本人 1 人）",
  [ROW_0527]: "需小队满员（上限 3 人：3 名成员或 1 成员+2 待回应邀请）时再邀请观察满员提示；满员需第二/第三真人账号同联机火烈鸟礁在线接受邀请（当前源码客户端提示「小队人数已满（上限 3 人）」/「待回应的邀请已满」/面板「小队已满（3/3）」，服务端 ErrLobbySquadFull「小队最多三人」），单账号不可构造",
};

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-G5-14", rows: {}, observed: {}, gm: [], limitations: [],
  legacyCsvDiff: {
    selfText: "旧 CSV 0528 预期「显示无法邀请自己」；当前源码 validatePartyInviteInput 返回「不能邀请自己」（backend/partyHud.ts:272-274），服务端 ErrLobbySquadSelfInvite 文案「不能邀请自己加入小队」（social.go:143-145）。语义一致，硬断言匹配 /不能邀请自己|无法邀请自己/ 并按当前源码原文记录。",
    fullText: "旧 CSV 0527「提示小队已满/输入另一个 6 位 ID」：当前 6 位 ID 为旧口径（现为 32 位 openid）；满员提示实际文案为客户端「小队人数已满（上限 3 人）」/「待回应的邀请已满」、面板禁用原因「小队已满（3/3）」、服务端「小队最多三人」。该行需第二/第三真人账号构造满员，单账号按 data-precondition(state) skip，不伪造提示。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: ROWS,
      name: "RN-1127-0526~0528｜小队2人时查看成员 / 小队满员时再邀请 / 邀请自己",
      module: "存档与联机", wi: "DEV-G5-14",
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
const skipRow = (testInfo, id, kind, reason) => {
  summary.rows[id] = { ...(summary.rows[id] ?? {}), status: "skipped", kind, reason };
  if (!skippedRows.includes(id)) skippedRows.push(id);
  addStep(testInfo, `${id} 跳过`, "skipped", `data-precondition(${kind}): ${reason}`);
};
const skipAll = (testInfo, kind, reason) => { for (const id of ROWS) skipRow(testInfo, id, kind, reason); };

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-324｜联机新号组队与协同行动", () => {
  test("RN-1127-0526~0528｜小队2人时查看成员 / 小队满员时再邀请 / 邀请自己", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    saveResult(testInfo);
    const obs = { init: null, input: null, ensure: null, opened: null, capability: null, panel0: null, party0: null, ownId: null, r0528: null, panelAfter: null, partyAfter: null, cleanup: null };
    summary.observed = obs;

    try {
      await test.step("S0 联机火烈鸟礁前置与 P 打开小队面板", async () => {
        const init = await initTestEnv(page, "motel", { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
        obs.init = { ok: init.ok === true, how: init.scene?.how ?? null, sceneMs: init.scene?.ms ?? null, reason: init.reason ?? null };
        if (!init.ok) {
          skipAll(testInfo, "scene", `initTestEnv(motel) 失败（scene：场景/交互点 ${init.reason ?? "unknown"}）`);
          return;
        }
        await closeIntro(page).catch(() => undefined);
        const ub = await ensureInput(page, { timeoutMs: 4_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        obs.input = { ok: ub.ok === true, reason: ub.reason ?? null };
        if (!ub.ok) {
          skipAll(testInfo, "input", `ensureInput 失败（input：焦点/overlay ${ub.reason ?? "unknown"}）`);
          return;
        }
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const st0 = await readPartyState(page);
        if (!st0.ok || st0.remote !== true || st0.locId !== "motel") {
          obs.party0 = { ok: st0.ok === true, remote: st0.remote === true, locId: st0.locId ?? null };
          skipAll(testInfo, "scene", `联机火烈鸟礁场景未就绪（scene：场景 locId=${st0.locId ?? "无"} remote=${st0.remote ?? "无"}）`);
          return;
        }
        const ensure = await ensureSoloPartyState(page, { summary, why: CASE_ID });
        obs.ensure = { ok: ensure.ok === true, via: ensure.via ?? null, reason: ensure.reason ?? null };
        if (!ensure.ok) {
          skipAll(testInfo, "state", `残留小队/待回应邀请无法清除（state：一次性前置 ${ensure.reason ?? "unknown"}）`);
          return;
        }
        obs.capability = readSecondAccountCapability();
        const opened = await openPartyPanel(page, { reason: CASE_ID });
        obs.opened = { ok: opened.ok === true, via: opened.via ?? null, reason: opened.reason ?? null };
        if (!opened.ok) {
          skipAll(testInfo, "input", `真实按 P 与面板 API 均未能打开小队面板（input：焦点/menu/overlay ${opened.reason ?? "unknown"}）`);
          return;
        }
        const p0 = opened.panel ?? await readPartyPanel(page);
        const s0 = await readPartyState(page);
        obs.panel0 = {
          open: p0.open === true, mode: p0.mode ?? null, title: p0.title ?? "", tabs: p0.tabs ?? [],
          memberSlots: p0.memberSlots ?? [], emptySlots: p0.emptySlots ?? [], inviteSlots: p0.inviteSlots ?? [],
          banner: p0.banner ?? null, inviteBox: p0.inviteBox ?? null, footer: p0.footer ?? null,
        };
        obs.party0 = { openid: s0.openid ?? null, partyId: s0.partyId ?? null, memberIds: s0.memberIds ?? [], outgoingInvites: s0.outgoingInvites ?? [], invite: s0.invite ?? null, remote: s0.remote === true, locId: s0.locId ?? null };
        obs.ownId = s0.openid ?? null;
        await shot(page, testInfo, "00-solo-party-panel.png", "联机火烈鸟礁真实按 P 打开小队管理面板（未组队单人基线）");
        addStep(testInfo, "S0 联机火烈鸟礁与小队面板", "passed", `场景=${s0.locName ?? "火烈鸟礁"}（${s0.locId}） 联机=${s0.remote ? "是" : "否"} 残留队伍处理=${ensure.via ?? "无需"} 打开方式=${opened.via} 面板标题=${p0.title || "无"} 成员槽=${(p0.memberSlots ?? []).length} 空槽=${(p0.emptySlots ?? []).length} 本人完整 ID=${s0.openid ? `${String(s0.openid).slice(0, 8)}…（${String(s0.openid).length}位）` : "无"} 队伍=${s0.partyId ?? "无"}`);
      });

      await test.step("S1 RN-1127-0528 邀请自己", async () => {
        if (skippedRows.length) return;
        const ownId = String(obs.ownId ?? "");
        if (!/^[0-9a-f]{32}$/.test(ownId)) {
          skipRow(testInfo, ROW_0528, "state", `本人完整 32 位 openid 不可读（state：身份/identity openid=${ownId || "无"}）`);
          return;
        }
        const r = await submitPartyInvite(page, ownId);
        const pAfter = await readPartyPanel(page);
        const sAfter = await readPartyState(page);
        obs.r0528 = {
          ok: r?.ok === true, stage: r?.stage ?? null, reason: r?.reason ?? null,
          inputValueBefore: r?.inputValueBefore ?? null, inputValue: r?.inputValue ?? null,
          inputKept: r?.inputValue === ownId,
          errorText: r?.errorText ?? "", errorVisible: r?.errorVisible === true, invalid: r?.invalid === true,
          errorMatchesSelf: /不能邀请自己|无法邀请自己/.test(String(r?.errorText ?? "")),
          button: r?.button ?? null,
          outgoingDelta: Number(r?.outgoingDelta ?? 0), memberDelta: Number(r?.memberDelta ?? 0),
          partyIdBefore: r?.partyBefore?.partyId ?? null, partyIdAfter: r?.partyAfter?.partyId ?? null,
          partyIdChanged: r?.partyIdChanged === true,
          outgoingBefore: (r?.partyBefore?.outgoingInvites ?? []).length, outgoingAfter: (r?.partyAfter?.outgoingInvites ?? []).length,
        };
        obs.panelAfter = {
          open: pAfter.open === true, memberSlots: pAfter.memberSlots ?? [], emptySlots: pAfter.emptySlots ?? [],
          banner: pAfter.banner ?? null, inviteBox: pAfter.inviteBox ?? null, tabs: pAfter.tabs ?? [],
        };
        obs.partyAfter = { openid: sAfter.openid ?? null, partyId: sAfter.partyId ?? null, memberIds: sAfter.memberIds ?? [], memberCount: sAfter.memberCount ?? 0, outgoingInvites: sAfter.outgoingInvites ?? [], invite: sAfter.invite ?? null };
        if (!page.isClosed()) await shot(page, testInfo, "01-invite-self-rejected.png", "在邀请输入框粘贴本人完整 ID 点击邀请：显示不能邀请自己且未发邀请");
        if (!r.ok) {
          skipRow(testInfo, ROW_0528, "input", `邀请输入框/按钮未命中或填充未生效（input：焦点/输入框/menu/option ${r.reason ?? r.stage ?? "unknown"}）`);
          return;
        }
        summary.rows[ROW_0528] = {
          status: "executed",
          ownIdLen: ownId.length,
          inputKept: obs.r0528.inputKept, errorText: obs.r0528.errorText, errorVisible: obs.r0528.errorVisible,
          errorMatchesSelf: obs.r0528.errorMatchesSelf, invalid: obs.r0528.invalid,
          outgoingDelta: obs.r0528.outgoingDelta, partyIdBefore: obs.r0528.partyIdBefore, partyIdAfter: obs.r0528.partyIdAfter,
          memberSlotsAfter: (obs.panelAfter.memberSlots ?? []).length,
          selfIsMe: obs.panelAfter.memberSlots?.[0]?.isMe === true,
          note: summary.legacyCsvDiff.selfText,
        };
        addStep(testInfo, "S1 邀请自己", "passed", `输入保留本人完整 ID=${obs.r0528.inputKept ? "是" : "否"} 错误文案=${obs.r0528.errorText || "无"} 错误可见=${obs.r0528.errorVisible ? "是" : "否"} 标记无效=${obs.r0528.invalid ? "是" : "否"} 邀请增量=${obs.r0528.outgoingDelta} 队伍变化=${obs.r0528.partyIdChanged ? "是" : "否"} 成员槽=${(obs.panelAfter.memberSlots ?? []).length}`);
      });

      await test.step("S2 RN-1127-0526/0527 双号硬前置（行级 state skip）", async () => {
        if (skippedRows.length >= ROWS.length) return;
        for (const id of [ROW_0526, ROW_0527]) {
          skipRow(testInfo, id, "state", SKIP_REASONS[id]);
          summary.rows[id] = {
            ...(summary.rows[id] ?? {}),
            observed: {
              panelOpen: obs.panel0?.open === true,
              memberSlots: obs.panelAfter?.memberSlots?.length ?? obs.panel0?.memberSlots?.length ?? null,
              partyId: obs.party0?.partyId ?? null,
              openVia: obs.opened?.via ?? null,
              capability: obs.capability ?? null,
              sourceHints: id === ROW_0527
                ? { full: "小队人数已满（上限 3 人）", outgoingFull: "待回应的邀请已满", disabledReason: "小队已满（3/3）", server: "小队最多三人" }
                : { capacity: 3, tabLabelFormat: "小队 (n/3)" },
            },
            note: id === ROW_0527 ? summary.legacyCsvDiff.fullText : summary.legacyCsvDiff.selfText,
          };
        }
        summary.limitations.push(`双号硬前置不可构造：${obs.capability?.reason ?? "需要第二真人账号 + 独立浏览器上下文"}`);
        summary.limitations.push(`单账号实测观测（不冒充双号结论）：memberSlots=${obs.panelAfter?.memberSlots?.length ?? obs.panel0?.memberSlots?.length ?? 0}（仅本人）、partyId=${obs.party0?.partyId ?? "null"}；0526 需 2 人队、0527 需满员（上限 3 人）`);
        saveResult(testInfo);
      });
    } catch (err) {
      log("执行异常", String(err?.message ?? err).slice(0, 200));
      obs.error = String(err?.message ?? err).slice(0, 200);
    } finally {
      try {
        if (!page.isClosed()) {
          const close = await closePartyPanel(page).catch((e) => ({ ok: false, via: `error:${String(e?.message ?? e).slice(0, 80)}` }));
          await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
          obs.cleanup = { panelClose: close };
          await shot(page, testInfo, "99-restored.png", "收尾：关闭小队面板并恢复场景").catch((e) => log("收尾截图失败", String(e?.message ?? e).slice(0, 120)));
        }
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    if (skippedRows.length && summary.rows?.[ROW_0528]?.status !== "executed") {
      // 0528 未执行（场景/输入/身份不可读）：整链 data-precondition skip，不执行依赖 0528 实测的断言
      await attachSteps(testInfo);
      saveResult(testInfo);
      // [全 skip 零容忍] 移除 test.skip 落地：行级缺口由末尾 expect(skippedRows).toEqual([]) 硬断言判失败
    }
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图=${shots.length} 张，异常=${badShots.length} 张；跳过行=${skippedRows.join("/") || "无"}`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    // ── 硬断言（0528 邀请自己真实执行数据 + 0526/0527 双号前置 state skip 合同）──
    expect(obs.init?.ok === true, "联机火烈鸟礁场景初始化应成功（initTestEnv(motel)）").toBe(true); // A1
    expect(obs.party0?.remote === true, "S0 应处于联机模式（remote=true）").toBe(true); // A2
    expect(obs.party0?.locId ?? null, "S0 场景应为联机火烈鸟礁（locId=motel）").toBe("motel"); // A3
    expect(Boolean(obs.opened?.ok && ["KeyP", "panels-api", "already"].includes(String(obs.opened?.via))), "应通过真实 KeyP（或面板 API 兜底并记录）打开小队面板").toBe(true); // A4
    expect(obs.party0?.partyId === null, "S0 基线应为未组队（partyId=null）").toBe(true); // A5
    expect(obs.capability?.available, "单账号环境第二账号能力探测应为 available=false（不伪造 B 端）").toBe(false); // A6
    expect(String(obs.ownId ?? ""), "本人完整 openid 应为 32 位小写十六进制（core/openid.ts）").toMatch(/^[0-9a-f]{32}$/); // A7
    expect(summary.rows?.[ROW_0528]?.status ?? null, "RN-1127-0528 邀请自己行应实际执行（executed）").toBe("executed"); // A8
    expect(obs.r0528?.inputKept === true, "0528 点击邀请后输入框应保留本人完整 ID 原文").toBe(true); // A9
    expect(obs.r0528?.errorText ?? "", "0528 错误文案应匹配当前源码「不能邀请自己」（语义等价 CSV「无法邀请自己」）").toMatch(/不能邀请自己|无法邀请自己/); // A10
    expect(obs.r0528?.errorVisible === true, "0528 错误提示 .rn-pc-pm-reason 应可见").toBe(true); // A11
    expect(obs.r0528?.invalid === true, "0528 输入框应标记 aria-invalid=true").toBe(true); // A12
    expect(obs.r0528?.outgoingDelta ?? -1, "0528 邀请自己不应发送邀请（outgoingInvites 增量 0）").toBe(0); // A13
    expect(obs.r0528?.partyIdChanged === false && obs.r0528?.partyIdAfter === null, "0528 邀请自己后 partyId 应保持 null 不变").toBe(true); // A14
    expect(obs.panelAfter?.memberSlots?.length ?? -1, "0528 后成员槽仍应仅本人 1 个").toBe(1); // A15
    expect(obs.panelAfter?.memberSlots?.[0]?.isMe === true, "0528 后唯一成员槽仍应为本人（isMe）").toBe(true); // A16
    expect([ROW_0526, ROW_0527].map((id) => summary.rows?.[id]?.status ?? null), "RN-0526/0527 双号硬前置行应记 skipped（不冒充 executed/passed）").toEqual(["skipped", "skipped"]); // A17
    expect([ROW_0526, ROW_0527].map((id) => summary.rows?.[id]?.kind ?? null), "RN-0526/0527 skip kind 均应为 state").toEqual(["state", "state"]); // A18
    expect(skippedRows, "skippedRows 应仅包含 RN-1127-0526/0527").toEqual([ROW_0526, ROW_0527]); // A19
    expect([ROW_0526, ROW_0527].every((id) => String(summary.rows?.[id]?.reason ?? "").includes("第二")), "0526/0527 skip 原因均应写明需第二真人账号").toBe(true); // A20
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A21
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A22

    if (skippedRows.length) {
      // [全 skip 零容忍] 移除 test.skip 落地：行级缺口由末尾 expect(skippedRows).toEqual([]) 硬断言判失败
    }
    expect(skippedRows, "具备双号环境真实执行后不应再有跳过行（守卫）").toEqual([]); // A23
  });
});
