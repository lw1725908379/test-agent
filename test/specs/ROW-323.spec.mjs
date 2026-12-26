/**
 * ROW-323 RN-1127-0523~0525｜5位ID输入被拒 / 7位ID输入被拒 / 小队仅自己1人时段
 * 一句话目的：联机火烈鸟礁（motel）单账号真实 UI（initTestEnv → 真实按 P 打开小队面板）逐行验证：① 输入 5 位数字「12345」点邀请 →
 *            输入框保留原文、被客户端 32 位 openid 格式校验拒绝（当前源码文案「玩家 ID 格式不正确」），不发送 party.invite（outgoingInvites/partyId 不变）；
 *            ② 输入 7 位数字「1234567」点邀请 → 同上；③ 清空输入后未组队单人面板仅显示自己 1 人（本人槽/状态「未组队」/2 个空槽/无其他成员/
 *            无 incoming banner/tab 无人数后缀）。旧 CSV 期望「未找到该玩家」（旧 6 位 ID 服务端查找失败文案）与当前源码校验路径不同 → 记 legacyCsvDiff，
 *            硬断言按当前源码真实文案与「未发送邀请」的权威状态，不伪造「未找到该玩家」。
 *
 * 产品源码口径（D:/codes/redname @ e33eb722bb，只读）：
 *   - 输入/校验：`ui/panels/party.ts:246-255,288-295`（remote idMaxLength=40、placeholder「粘贴好友完整 ID」、idDraft 保留原始输入、
 *     onIdDraftChange 清 idError）；`backend/partyHud.ts:257-289 validatePartyInviteInput`：空→「请输入玩家 ID」；含 …/...→「玩家 ID 不完整」；
 *     normalizeOpenId 后 !isValidOpenId（`core/openid.ts:1-15` 32 位小写十六进制）→「玩家 ID 格式不正确」；等于自己→「不能邀请自己」；
 *     已在队→「对方已在你的小队中」；count>=3→「小队人数已满（上限 3 人）」；count+outgoing>=3→「待回应的邀请已满」。
 *     客户端校验失败时 `idError=tr(check.error); sync()` → `.rn-pc-pm-reason` 显示错误、`input aria-invalid=true`、按钮未禁用（非空输入可点），
 *     **不调用 inviteToParty / 不发 `party.invite`**。
 *   - 旧口径差异：CSV 期望「未找到该玩家」=旧 6 位 ID 服务端 ErrLobbySocialTarget「找不到该玩家」（social.go:135-230）；当前 5/7 位数字在客户端
 *     格式校验即被拒（「玩家 ID 格式不正确」），不会到达服务端 → 记 legacyCsvDiff info，不伪造旧文案。
 *   - 未组队单人面板：`backend/partyHud.ts:329-338 partyPanelStateOf → buildRealmPartyView(g,snap,true)`（snap.partyId 空 → ids=[openid] 仅本人 1 人；
 *     `ui/panels/partyData.ts buildPartySlots`：member 槽 1 个（isMe、状态「未组队」、name、shortId+复制）+ PARTY_SLOTS 长度 3 的其余 2 个 empty 槽
 *     （cta「邀请队友」）；`tab label` 仅 partyId 存在时带人数 → 未组队为「小队」；footer=null；`showInviteBox: !st.partyId || st.leader` → 可见；无 banner）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(page,"motel",{force:true,ensureOnFoot:true})（联机火烈鸟礁；失败 → 三行 scene skip）；closeIntro；ensureInput（失败 → 三行 input skip）；
 *            closeAllVisiblePanels；readPartyState 校验 remote=true/locId=motel（失败 → 三行 scene skip）；ensureSoloPartyState 清除残留队伍/邀请（失败 → 三行 state skip）；
 *            openPartyPanel（真实 KeyP，失败面板 API 兜底记 via；失败 → 三行 input skip）；截 00-solo-party-panel.png
 *      断言：A1 初始化成功、A2 remote=true、A3 locId=motel、A4 面板打开（记录 via）、A5 面板 view open=true
 *   S1 RN-1127-0523 5 位 ID 输入被拒
 *      动作：submitPartyInvite(page,"12345")（真实点击输入框 fill 原文→点击「邀请组队」按钮→读输入值/错误文案/aria-invalid/邀请与队伍变化）
 *            → 截 01-5digit-rejected.png
 *      断言：A6 输入框保留「12345」、A7 错误文案匹配当前源码「玩家 ID 格式不正确」、A8 input aria-invalid=true、
 *            A9 outgoingInvites 增量 0（未发送邀请）、A10 partyId 未变且仍为 null；记录 errorVisible/button/legacyCsvDiff
 *   S2 RN-1127-0524 7 位 ID 输入被拒
 *      动作：submitPartyInvite(page,"1234567") → 截 02-7digit-rejected.png
 *      断言：A11 输入框保留「1234567」、A12 错误文案匹配「玩家 ID 格式不正确」、A13 aria-invalid=true、
 *            A14 outgoingInvites 增量 0、A15 partyId 未变且仍为 null
 *   S3 RN-1127-0525 小队仅自己 1 人时段
 *      动作：setPartyInput(page,"")（真实清空输入，清除残留错误/草稿）→ readPartyPanel/readPartyState → 截 03-solo-only-self.png
 *      断言：A16 memberSlots 仅 1 个、A17 该槽 isMe=true、A18 状态「未组队」、A19 emptySlots=2、A20 partyId=null、
 *            A21 outgoingInvites=[]、A22 无 incoming banner、A23 首 tab 文案为「小队」（无人数后缀）、记录 member 名称/短 ID
 *   Z 收尾（finally 必跑）
 *      动作：closePartyPanel → closeAllVisiblePanels → 截 99-restored.png → attach/result
 *      断言：A24 三行均 executed、A25 skippedRows=[]、A26 badShots=[]、A27 截图清单一致
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(motel) 失败/非联机火烈鸟礁（scene：场景/交互点 locId）
 *   - input：ensureInput 失败；openPartyPanel 失败；输入框 fill 未生效或邀请按钮禁用/未命中（input：焦点/输入框/menu/option）
 *   - state：残留小队/待回应邀请无法清除、本人 ID 不可读（state：一次性前置/identity）
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-solo-party-panel.png、01-5digit-rejected.png、02-7digit-rejected.png、03-solo-only-self.png、99-restored.png
 * 预期耗时：<1.5 分钟（initTestEnv(motel) 15–60s + 面板/三次输入/截图 10s；test.setTimeout 300s）。
 *
 * 断言顺序：S0–S3 真实 UI 动作/截图/落盘 → finally 收尾 → skippedRows 非空则 data-precondition skip →
 *           证据完整性 + A1–A27 硬断言（按 // A* 行号同步 assert.json）→ skippedRows===[] 末尾守卫。
 * 资源预算：initTestEnv(motel) 联机 motel 单账号真实 UI（KeyP 小队面板输入 5 位数字/非法串点邀请并读回执）；无 GM 物品/资金/刷敌/锁血；双号行按 state skip 不伪造 B 端；收尾关面板；不改 lane/账号/共享房。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { closeAllVisiblePanels } from "../flows/b09-dev-b09-06.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  readPartyState, readPartyPanel, openPartyPanel, closePartyPanel, setPartyInput, submitPartyInvite, ensureSoloPartyState,
} from "../flows/g5-dev-g5-12.mjs";

const CASE_ID = "ROW-323";
const ROW_0523 = "RN-1127-0523";
const ROW_0524 = "RN-1127-0524";
const ROW_0525 = "RN-1127-0525";
const ROWS = [ROW_0523, ROW_0524, ROW_0525];
const SHOT_NAMES = ["00-solo-party-panel.png", "01-5digit-rejected.png", "02-7digit-rejected.png", "03-solo-only-self.png", "99-restored.png"];

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-G5-13", rows: {}, observed: {}, gm: [], limitations: [],
  legacyCsvDiff: {
    notFound: "旧 CSV 0523/0524 预期「未找到该玩家」对应旧 6 位玩家 ID 且服务端查找不到（服务端 ErrLobbySocialTarget 文案为「找不到该玩家」，errorspb/failures_gen.go:103 / errors.gen.ts:224）。当前正式服 openid 为 32 位小写十六进制（core/openid.ts:1-15），5/7 位数字在客户端 validatePartyInviteInput 即被格式校验拒绝并显示「玩家 ID 格式不正确」（backend/partyHud.ts:257-289），不会发送 party.invite 到服务端。本 spec 硬断言按当前源码真实文案与未发出邀请的权威状态，不伪造「未找到该玩家」。",
    qtySymbol: "CSV 0523「输入 5 位数字 12345」与 0524「7 位数字 1234567」直接作为 remote 玩家 ID 输入（当前面板 placeholder「粘贴好友完整 ID」、maxLength=40，输入框保留原始输入 idDraft）。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: ROWS,
      name: "RN-1127-0523~0525｜5位ID输入被拒 / 7位ID输入被拒 / 小队仅自己1人时段",
      module: "存档与联机", wi: "DEV-G5-13",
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
const compactSubmit = (r) => ({
  ok: r?.ok === true, stage: r?.stage ?? null, reason: r?.reason ?? null,
  inputValueBefore: r?.inputValueBefore ?? null, inputValue: r?.inputValue ?? null,
  errorText: r?.errorText ?? "", errorVisible: r?.errorVisible === true, invalid: r?.invalid === true,
  button: r?.button ?? null, outgoingDelta: Number(r?.outgoingDelta ?? 0), memberDelta: Number(r?.memberDelta ?? 0),
  partyIdBefore: r?.partyBefore?.partyId ?? null, partyIdAfter: r?.partyAfter?.partyId ?? null,
  partyIdChanged: r?.partyIdChanged === true,
  outgoingBefore: (r?.partyBefore?.outgoingInvites ?? []).length, outgoingAfter: (r?.partyAfter?.outgoingInvites ?? []).length,
  errorPhoto: r?.errorText ?? "",
  matchesFormat: /玩家 ID 格式不正确/.test(String(r?.errorText ?? "")),
  legacyNotFoundText: /未找到该玩家|找不到该玩家/.test(String(r?.errorText ?? "")),
});

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-323｜联机新号组队与协同行动", () => {
  test("RN-1127-0523~0525｜5位ID输入被拒 / 7位ID输入被拒 / 小队仅自己1人时段", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    saveResult(testInfo);
    const obs = { init: null, input: null, ensure: null, opened: null, panel0: null, party0: null, r0523: null, r0524: null, panelAfterClear: null, partyAfterClear: null, cleanup: null };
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
        await shot(page, testInfo, "00-solo-party-panel.png", "联机火烈鸟礁真实按 P 打开小队管理面板（未组队单人）");
        addStep(testInfo, "S0 联机火烈鸟礁与小队面板", "passed", `场景=${s0.locName ?? "火烈鸟礁"}（${s0.locId}） 联机=${s0.remote ? "是" : "否"} 残留队伍处理=${ensure.via ?? "无需"} 打开方式=${opened.via} 面板标题=${p0.title || "无"} 成员槽=${(p0.memberSlots ?? []).length} 空槽=${(p0.emptySlots ?? []).length} 本人账号=${s0.openid ? `${String(s0.openid).slice(0, 8)}…` : "无"} 队伍=${s0.partyId ?? "无"}`);
      });

      await test.step("S1 RN-1127-0523 5 位 ID 输入被拒", async () => {
        if (skippedRows.length) return;
        const r = await submitPartyInvite(page, "12345");
        obs.r0523 = compactSubmit(r);
        if (!page.isClosed()) await shot(page, testInfo, "01-5digit-rejected.png", "输入 5 位数字 12345 点击邀请：输入框保留原文与错误提示").catch(() => undefined);
        if (!r.ok) {
          skipRow(testInfo, ROW_0523, "input", `邀请输入框/按钮未命中或填充未生效（input：焦点/输入框/menu/option ${r.reason ?? r.stage ?? "unknown"}）`);
          return;
        }
        summary.rows[ROW_0523] = {
          status: "executed",
          inputValue: obs.r0523.inputValue, errorText: obs.r0523.errorText, errorVisible: obs.r0523.errorVisible,
          invalid: obs.r0523.invalid, outgoingDelta: obs.r0523.outgoingDelta, partyIdBefore: obs.r0523.partyIdBefore, partyIdAfter: obs.r0523.partyIdAfter,
          matchesFormat: obs.r0523.matchesFormat, legacyNotFoundText: obs.r0523.legacyNotFoundText,
          button: obs.r0523.button, note: summary.legacyCsvDiff.notFound,
        };
        addStep(testInfo, "S1 5 位 ID 输入被拒", "passed", `输入保留=${obs.r0523.inputValue} 错误文案=${obs.r0523.errorText || "无"} 错误可见=${obs.r0523.errorVisible ? "是" : "否"} 标记无效=${obs.r0523.invalid ? "是" : "否"} 邀请增量=${obs.r0523.outgoingDelta} 队伍变化=${obs.r0523.partyIdChanged ? "是" : "否"}（当前源码 32 位 openid 格式校验先拒；旧 CSV 未找到该玩家为旧 6 位口径）`);
      });

      await test.step("S2 RN-1127-0524 7 位 ID 输入被拒", async () => {
        if (skippedRows.length) return;
        const r = await submitPartyInvite(page, "1234567");
        obs.r0524 = compactSubmit(r);
        if (!page.isClosed()) await shot(page, testInfo, "02-7digit-rejected.png", "输入 7 位数字 1234567 点击邀请：输入框保留原文与错误提示").catch(() => undefined);
        if (!r.ok) {
          skipRow(testInfo, ROW_0524, "input", `邀请输入框/按钮未命中或填充未生效（input：焦点/输入框/menu/option ${r.reason ?? r.stage ?? "unknown"}）`);
          return;
        }
        summary.rows[ROW_0524] = {
          status: "executed",
          inputValue: obs.r0524.inputValue, errorText: obs.r0524.errorText, errorVisible: obs.r0524.errorVisible,
          invalid: obs.r0524.invalid, outgoingDelta: obs.r0524.outgoingDelta, partyIdBefore: obs.r0524.partyIdBefore, partyIdAfter: obs.r0524.partyIdAfter,
          matchesFormat: obs.r0524.matchesFormat, legacyNotFoundText: obs.r0524.legacyNotFoundText,
          button: obs.r0524.button, note: summary.legacyCsvDiff.notFound,
        };
        addStep(testInfo, "S2 7 位 ID 输入被拒", "passed", `输入保留=${obs.r0524.inputValue} 错误文案=${obs.r0524.errorText || "无"} 错误可见=${obs.r0524.errorVisible ? "是" : "否"} 标记无效=${obs.r0524.invalid ? "是" : "否"} 邀请增量=${obs.r0524.outgoingDelta} 队伍变化=${obs.r0524.partyIdChanged ? "是" : "否"}`);
      });

      await test.step("S3 RN-1127-0525 小队仅自己 1 人时段", async () => {
        if (skippedRows.length) return;
        const cleared = await setPartyInput(page, "");
        const p = await readPartyPanel(page);
        const s = await readPartyState(page);
        obs.panelAfterClear = {
          open: p.open === true, mode: p.mode ?? null, tabs: p.tabs ?? [],
          memberSlots: p.memberSlots ?? [], emptySlots: p.emptySlots ?? [], inviteSlots: p.inviteSlots ?? [],
          banner: p.banner ?? null, footer: p.footer ?? null,
          inputValue: p.inviteBox?.input?.value ?? null, inputInvalid: p.inviteBox?.input?.invalid === true, reason: p.inviteBox?.reason ?? "",
        };
        obs.partyAfterClear = { openid: s.openid ?? null, partyId: s.partyId ?? null, memberIds: s.memberIds ?? [], memberCount: s.memberCount ?? 0, outgoingInvites: s.outgoingInvites ?? [], invite: s.invite ?? null };
        if (!page.isClosed()) await shot(page, testInfo, "03-solo-only-self.png", "清空输入后未组队单人面板：仅自己 1 人、2 个空槽");
        if (!cleared.ok) {
          skipRow(testInfo, ROW_0525, "input", `清空邀请输入框失败（input：输入框/menu/option ${cleared.reason ?? "unknown"}）`);
          return;
        }
        summary.rows[ROW_0525] = {
          status: "executed",
          memberSlots: (obs.panelAfterClear.memberSlots ?? []).map((m) => ({ name: m.name, kind: m.kind, isMe: m.isMe, status: m.status, selfTag: m.selfTag, copyIdShort: m.copyIdShort, iconSrc: m.iconSrc ?? null })),
          emptySlots: (obs.panelAfterClear.emptySlots ?? []).length,
          partyId: obs.partyAfterClear.partyId,
          outgoingCount: (obs.partyAfterClear.outgoingInvites ?? []).length,
          banner: obs.panelAfterClear.banner,
          tabs: obs.panelAfterClear.tabs,
        };
        addStep(testInfo, "S3 小队仅自己 1 人时段", "passed", `成员槽=${(obs.panelAfterClear.memberSlots ?? []).length}（本人=${obs.panelAfterClear.memberSlots?.[0]?.isMe ? "是" : "否"} 名称=${obs.panelAfterClear.memberSlots?.[0]?.name ?? "无"} 状态=${obs.panelAfterClear.memberSlots?.[0]?.status ?? "无"}） 空槽=${(obs.panelAfterClear.emptySlots ?? []).length} 页签=${(obs.panelAfterClear.tabs ?? []).map((t) => t.label).join("/") || "无"} 队伍=${obs.partyAfterClear.partyId ?? "无"} 待回应邀请=${(obs.partyAfterClear.outgoingInvites ?? []).length} 邀请提示=${obs.panelAfterClear.reason || "无"}`);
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
    if (skippedRows.length) {
      // [全 skip 零容忍] 移除 test.skip 落地：行级缺口由末尾 expect(skippedRows).toEqual([]) 硬断言判失败
    }
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图=${shots.length} 张，异常=${badShots.length} 张；跳过行=${skippedRows.join("/") || "无"}`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    // ── 硬断言（当前源码口径：5/7 位非 32 位 hex 被客户端格式校验拒绝；不伪造旧 CSV「未找到该玩家」）──
    expect(obs.init?.ok === true, "联机火烈鸟礁场景初始化应成功（initTestEnv(motel)）").toBe(true); // A1
    expect(obs.party0?.remote === true, "S0 应处于联机模式（remote=true）").toBe(true); // A2
    expect(obs.party0?.locId ?? null, "S0 场景应为联机火烈鸟礁（locId=motel）").toBe("motel"); // A3
    expect(Boolean(obs.opened?.ok && ["KeyP", "panels-api", "already"].includes(String(obs.opened?.via))), "应通过真实 KeyP（或面板 API 兜底并记录）打开小队面板").toBe(true); // A4
    expect(obs.panel0?.open === true, "小队面板 party-modal-view 应可见（open=true）").toBe(true); // A5
    expect(obs.r0523?.inputValue ?? null, "RN-1127-0523 输入 5 位 ID 后输入框应保留原文 12345").toBe("12345"); // A6
    expect(obs.r0523?.errorText ?? "", "RN-1127-0523 错误提示应匹配当前源码「玩家 ID 格式不正确」").toMatch(/玩家 ID 格式不正确/); // A7
    expect(obs.r0523?.invalid === true, "RN-1127-0523 输入框应标记 aria-invalid=true").toBe(true); // A8
    expect(obs.r0523?.outgoingDelta ?? -1, "RN-1127-0523 被拒后不应发出邀请（outgoingInvites 增量 0）").toBe(0); // A9
    expect(obs.r0523?.partyIdAfter === null && obs.r0523?.partyIdChanged === false, "RN-1127-0523 被拒后 partyId 应保持 null 不变").toBe(true); // A10
    expect(obs.r0524?.inputValue ?? null, "RN-1127-0524 输入 7 位 ID 后输入框应保留原文 1234567").toBe("1234567"); // A11
    expect(obs.r0524?.errorText ?? "", "RN-1127-0524 错误提示应匹配当前源码「玩家 ID 格式不正确」").toMatch(/玩家 ID 格式不正确/); // A12
    expect(obs.r0524?.invalid === true, "RN-1127-0524 输入框应标记 aria-invalid=true").toBe(true); // A13
    expect(obs.r0524?.outgoingDelta ?? -1, "RN-1127-0524 被拒后不应发出邀请（outgoingInvites 增量 0）").toBe(0); // A14
    expect(obs.r0524?.partyIdAfter === null && obs.r0524?.partyIdChanged === false, "RN-1127-0524 被拒后 partyId 应保持 null 不变").toBe(true); // A15
    expect(obs.panelAfterClear?.memberSlots?.length ?? -1, "RN-1127-0525 未组队成员列表应仅自己 1 人").toBe(1); // A16
    expect(obs.panelAfterClear?.memberSlots?.[0]?.isMe === true, "RN-1127-0525 唯一成员槽应为本人（isMe）").toBe(true); // A17
    expect(obs.panelAfterClear?.memberSlots?.[0]?.status ?? null, "RN-1127-0525 未组队本人状态应显示「未组队」").toBe("未组队"); // A18
    expect(obs.panelAfterClear?.emptySlots?.length ?? -1, "RN-1127-0525 应有 2 个空槽（PARTY_SLOTS 长度 3）").toBe(2); // A19
    expect(obs.partyAfterClear?.partyId === null, "RN-1127-0525 未组队 partyId 应为 null").toBe(true); // A20
    expect(obs.partyAfterClear?.outgoingInvites?.length ?? -1, "RN-1127-0525 未组队待回应邀请应为 0").toBe(0); // A21
    expect(obs.panelAfterClear?.banner === null, "RN-1127-0525 无 incoming invite 时 banner 应为 null").toBe(true); // A22
    expect(obs.panelAfterClear?.tabs?.[0]?.label ?? "", "RN-1127-0525 未组队首 tab 文案应为「小队」（无人数后缀）").toMatch(/^小队$/); // A23
    expect(ROWS.map((id) => summary.rows?.[id]?.status ?? null), "RN-1127-0523/0524/0525 三行均应实际执行（executed）").toEqual(["executed", "executed", "executed"]); // A24
    expect(skippedRows, "全部业务行应已执行（多行 spec 不允许跳过行冒充通过）").toEqual([]); // A25
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A26
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A27
  });
});
