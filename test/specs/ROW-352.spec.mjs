/**
 * ROW-352 RN-1127-0427~0429｜完成作业后重返并领取 / 两名玩家同时尝试同一劫案 / 巡警介入劫案后记录状态
 * 一句话目的：在迈阿密海滨特区（roam）真实走完：①美术馆 BIG EGG 作业完成 phase=ready 未领取 → 离开交互距离再返回案点 →
 * 确认仍未领取并真实按 E「拿取」后 imperial_gold_crown 入包（0427）；②双人同点竞争前置需联机两名真实玩家，单账号不可构造 →
 * 记录能力事实并按 data-precondition(state) skip（0428，源码 lifecycle.ts:25-27 仅 kind=player 可开案，GM bot 是 NPC，不伪造 B 端）；
 * ③BULETTI 展车干扰器 attempt 进行中观察自然巡警介入（grandHeist dispatchRegularHeistPatrol/activeHeistJob；
 * 银行钻机受 heists.ts:214-221 六人门禁阻断，单账号不可用），记录阶段/工具/巡警动作/规则（0429，不预设所有案件均重置）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(roam,{force:true,ensureOnFoot:true})（失败→scene skip）；closeIntro；ensureInput；closePanels；
 *            beginGodGuard → ensureCriminal（失败→state skip）；基线 glasscutter/jammer/imperial_gold_crown + readVaultState（egg/buletti）
 *      动作：截 00-env.png、00b-masked.png
 *   S0.5 工具 setup（GM 仅补到下限）
 *      动作：ensureItemCountExact("glasscutter",max(1,baseline))、("jammer",max(1,baseline))；egg/buletti 冷却/已领用而
 *            fresh idle 未满足时用 GM set_clock 推动重开（仅 setup）；pending_inbox 重进则重做 intro/input/criminal 并重读态
 *      结果：summary.gm；失败按 inventory skip 对应行
 *   S1 RN-1127-0427 完成作业后重返并领取
 *      前置：egg fresh idle；glasscutter≥1
 *      动作：attemptHeistPlace(heist_egg,want attempt)（截 01-egg-attempt.png；glasscutter 消耗 1）→waitHeistPhase ready（≤60s，5s 采样；
 *            截 02-egg-ready.png）→observeLeaveSiteAndReturn(minDist6.5，仍在 gallery 大劫案区域内→返回案点；截 03-egg-left-return.png）→
 *            claimHeistReward(imperial_gold_crown)（真实按 E 2s；截 04-egg-claimed.png）
 *      断言：attempt→ready（未领取前皇冠数=基线）；离开返回后 phase=ready 且 take 选项非 blocked；领取后 phase=done、皇冠 +1、glasscutter 消耗 1
 *      结果：行 0427 executed（提前 idle/离开返回失败按 state/input skip）
 *   S2 RN-1127-0428 两名玩家同时尝试同一劫案（单账号前置）
 *      动作：readTwoPlayerCapability 读取场景内真人玩家列表与 otherPlayers；截 05-two-player-single-account.png；
 *            skipRow(0428, state) 并写 observed（不消耗第二个案点、不伪造 B 端回执）
 *      结果：行 0428 skipped(state)；其余行继续执行
 *   S3 RN-1127-0429 巡警介入劫案后记录状态
 *      前置：buletti fresh idle；jammer≥1
 *      动作：attemptHeistPlace 站 heist_buletti（截 06-buletti-menu.png、07-buletti-attempt.png；jammer 1→0、phase=attempt/left45）→
 *            observePoliceIntervention(≤150s，轮询 buletti phase/left/jammer/案点附近巡警数量/距离/动作/toasts；首次观察到巡警截 08-police-arrived.png）→
 *            截 09-after-intervention.png
 *      断言：phase 从 attempt 起始；若观测到巡警则记录实际 rule（interrupted-confiscated / completed-* / reset-* / no-phase-change）、
 *            phaseAfter/leftAfter、工具状态（放置后不再返还）；未观测到巡警或阶段不符合预期按硬断言失败，不 skip
 *      结果：行 0429 executed
 *   Z 收尾（finally 必跑）
 *      动作：closeLootIfOpen/closePanels；restoreIdentity→restoreGodGuard；gmCleanupItemToBaseline(glasscutter,jammer)；截 10-restored.png；attach/result.json
 *      断言：身份/锁血/工具基线恢复；badShots=[]；0427/0429 executed；skippedRows=[RN-1127-0428]
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(roam) 失败/场景未就绪（场景）
 *   - state：红名无法建立；egg/buletti 非 fresh idle 且 GM set_clock 仍不可复位；0427 作业被巡警/清缴打断未 ready 或离开返回失败；0428 单账号无第二真实玩家（源码 kind=player 限制，最小行级 state skip）
 *   - inventory：GM 补齐 glasscutter/jammer 失败或未落袋（背包 工具 库存）
 *   - input：ensureInput 失败；egg/buletti 站位/菜单未就绪；按 E 未启动读条/放置；领取/离开返回失败
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、00b-masked.png、01-egg-attempt.png、02-egg-ready.png、03-egg-left-return.png、04-egg-claimed.png、
 *   05-two-player-single-account.png、06-buletti-menu.png、07-buletti-attempt.png、08-police-arrived.png、
 *   09-after-intervention.png、10-restored.png
 *
 * 断言顺序：S0/S0.5 前置 skip → S1 0427 作业/返回/领取（失败按 state/input skip）→ S2 0428 单账号 state skip → S3 0429 银行巡警介入（无巡警/失败按 state/input skip）→
 *           finally 收尾/截图 → 若 0427/0429 有额外 skip 则整链 skip → 证据完整性 → A1–A24 → 最后因 RN-1127-0428 联机前置 test.skip（skip≠passed）。
 * 预期耗时：约 5–10 分钟（roam init 60–120s；GM 10–40s；0427 25s+离开返回 10s+take2s；0429 架设 5s+巡警等待 ≤110s；收尾 20s；test.setTimeout 1200s）。
 * 资源预算：红名非 HP 用例（beginGodGuard/restoreGodGuard + restoreIdentity）；GM 仅补工具到下限（glasscutter/jammer，收尾 gmCleanupItemToBaseline 回基线）与时钟重开（set_clock）；egg/buletti 劫案作业与奖励、巡检/竞争为产品一次性状态（不可回滚）；无 GM 资金；不改 lane/账号/共享房。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { closePanels } from "../flows/identity.mjs";
import { closeLootIfOpen } from "../flows/multi-option.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { readMaskState, ensureCriminal, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { gmCleanupItemToBaseline } from "../flows/gm.mjs";
import { readInvCount } from "../flows/loot-state.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  BANK_SITE, EGG_SITE, readVaultState, isHeistFreshIdle, ensureItemCountExact,
  attemptHeistPlace, waitHeistPhase, claimHeistReward,
  readTwoPlayerCapability, observeLeaveSiteAndReturn, observePoliceIntervention,
} from "../flows/g6-dev-g6-12.mjs";
import { BULETTI_SITE } from "../flows/g6-dev-g6-07.mjs";
import { gmSetClock } from "../flows/gm-extra.mjs";

const CASE_ID = "ROW-352";
const ROW_0427 = "RN-1127-0427";
const ROW_0428 = "RN-1127-0428";
const ROW_0429 = "RN-1127-0429";
const ROWS = [ROW_0427, ROW_0428, ROW_0429];
const SHOT_NAMES = [
  "00-env.png", "00b-masked.png", "01-egg-attempt.png", "02-egg-ready.png", "03-egg-left-return.png", "04-egg-claimed.png",
  "05-two-player-single-account.png", "06-buletti-menu.png", "07-buletti-attempt.png", "08-police-arrived.png",
  "09-after-intervention.png", "10-restored.png",
];
const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-G6-12", rows: {}, observed: {}, gm: [],
  legacyCsvDiff: {
    returnClaim: "CSV 0427 不预设跨场景保留规则：本 spec 在 phase=ready 未领取时离开交互距离（tpAwayFromTarget minDist6.5）但仍留在 gallery 大劫案区域内返回案点——源码 grandHeist/lifecycle.ts:310-348 仍计在场劫匪，ready 保持可领取；若离开整栋区域 ≥5s 未领取核心物则会 endWithoutClear 清缴重置（记录于风险，不预设）。",
    twoPlayer: "CSV 0428 前置为联机两名真实玩家同一劫案点；grandHeist/lifecycle.ts:25-27 仅 isEffectiveCriminal(ch)&&ch.kind==='player' 可开案，GM bot 在 tools.ts:999-1066 是 NPC、roster.ts:91-114 只计 kind==='player' 的真人席位，单账号无法构造第二真实玩家 B → 按 data-precondition(state) 最小行级记录，不伪造 B 端反馈。",
    police: "CSV 0429 不预设所有案件均重置：源码 police/index.ts:1134-1157 activeHeistJob 对 attempt 选 confiscate（heists.ts:391-420：4s 读条→phase=idle/left=0，已消耗工具不返还/不写玩家冷却），对 open/ready 选 reset；grandHeist/dispatch.ts:94-130 在 alarm 期派 regular patrol 并 assignCase，police heistResponse/heistStep 走近案点 loc.interact。银行 v1 钻机受 heists.ts:214-221 六人门禁阻断（单账号不可用），改用 BULETTI 展车 45s attempt（heists.ts:505-530 完成→ready，未领取仍可自然触发巡警）观察自然巡警介入（不 GM 刷警察）；observePoliceIntervention 记录 attempt→ready 后继续观察直至 ready→idle 复位，按实际记录 completed-unready-then-reset/interrupted-confiscated/completed-unready。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: ROWS,
      name: "RN-1127-0427~0429｜完成作业后重返并领取 / 两名玩家同时尝试同一劫案 / 巡警介入劫案后记录状态",
      module: "基地经营与黑市劫案", wi: "DEV-G6-12",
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
  for (let i = 0; i < 2; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(280);
  }
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  const existing = shots.findIndex((s) => s.name === name);
  const rec = { name, label, path: file, size };
  if (existing >= 0) shots[existing] = rec; else shots.push(rec);
  log("shot", name, `${size}B`, file);
  await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return rec;
};
const skipRow = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "skipped", kind, reason };
  if (!skippedRows.includes(id)) skippedRows.push(id);
  addStep(testInfo, `${id} 跳过`, "skipped", `data-precondition(${kind}): ${reason}`);
};
const skipAll = (testInfo, kind, reason) => { for (const id of ROWS) skipRow(testInfo, id, kind, reason); };

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-352｜完成作业后重返领取 / 双人竞争 / 巡警介入", () => {
  test("RN-1127-0427~0429｜完成作业后重返并领取 / 两名玩家同时尝试同一劫案 / 巡警介入劫案后记录状态", async ({ game }, testInfo) => {
    test.setTimeout(1_200_000);
    const { page } = game;
    saveResult(testInfo);
    const obs = {
      init: null, identityBefore: null, godGuard: null, mask: null, baseline: null, vault0: null,
      setupInv: null, gm: [],
      attempt0427: null, wait0427: null, leave0427: null, claim0427: null,
      twoPlayer: null,
      attempt0429: null, police0429: null,
      identityRestore: null, godGuardRestore: null, cleanup: null,
    };
    summary.observed = obs;
    let godGuard = null;
    let identityBefore = null;
    let baselines = { glasscutter: 0, jammer: 0, imperial_gold_crown: 0 };
    let gmTouched = false;

    const gmExact = async (item, want) => {
      const r = await ensureItemCountExact(page, item, want).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), actions: [] }));
      summary.gm.push({ action: `ensureItemCountExact(${item},${want})`, ok: r.ok === true, before: r.before ?? null, after: r.after ?? null, reason: r.reason ?? null });
      for (const a of (r.actions ?? [])) { summary.gm.push(a); if (/ensure|remove|give/i.test(String(a.action ?? ""))) gmTouched = true; }
      obs.gm.push({ item, want, ok: r.ok === true, before: r.before ?? null, after: r.after ?? null, reason: r.reason ?? null, actions: r.actions ?? [] });
      return r;
    };

    try {
      await test.step("S0 迈阿密场景、输入、锁血与红名前置", async () => {
        const init = await initTestEnv(page, "roam", { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
        obs.init = { ok: init.ok, how: init.scene?.how ?? null, sceneMs: init.scene?.ms ?? null, reason: init.reason ?? null };
        if (!init.ok) {
          skipAll(testInfo, "scene", `initTestEnv(roam) 失败（${init.reason ?? "unknown"}）`);
          return;
        }
        await closeIntro(page).catch(() => undefined);
        const ub = await ensureInput(page, { timeoutMs: 4_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        if (!ub.ok) {
          skipAll(testInfo, "input", `ensureInput 失败（${ub.reason ?? "unknown"}）`);
          return;
        }
        await closePanels(page).catch(() => undefined);
        const beforeMask = await readMaskState(page).catch(() => null);
        identityBefore = beforeMask?.identity ?? "civilian";
        obs.identityBefore = identityBefore;
        godGuard = await beginGodGuard(page, { why: CASE_ID }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
        obs.godGuard = godGuard;
        summary.gm.push({ action: "beginGodGuard", ok: godGuard?.ok !== false, before: godGuard?.before ?? null, after: godGuard?.after ?? null });
        const crim = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        const maskWait = await pollUntil(() => readMaskState(page), (s) => Boolean(s && s.identity === "criminal" && s.masked === true), { timeoutMs: 10_000, pollMs: 250, label: "ROW-352-mask", log: false });
        const maskState = maskWait.value ?? (await readMaskState(page));
        obs.mask = { ok: Boolean(crim.ok && maskState?.identity === "criminal" && maskState?.masked === true), method: crim.method ?? null, identity: maskState?.identity ?? null, masked: maskState?.masked === true, reason: crim.reason ?? null };
        if (!obs.mask.ok) {
          skipAll(testInfo, "state", `红名身份无法建立（identity=${obs.mask.identity ?? "无"} masked=${obs.mask.masked}）`);
          return;
        }
        baselines = {
          glasscutter: Number(await readInvCount(page, "glasscutter")) || 0,
          jammer: Number(await readInvCount(page, "jammer")) || 0,
          imperial_gold_crown: Number(await readInvCount(page, "imperial_gold_crown")) || 0,
        };
        obs.baseline = baselines;
        const v0 = await readVaultState(page);
        obs.vault0 = { ok: v0?.ok, egg: v0?.sites?.egg ?? null, buletti: v0?.sites?.buletti ?? null, cooldown: v0?.cooldown ?? null, inv: v0?.inv ?? null };
        await shot(page, testInfo, "00-env.png", "迈阿密城内彩蛋/展车劫案前置场景");
        await shot(page, testInfo, "00b-masked.png", "红名劫匪与锁血守卫就绪");
        addStep(testInfo, "S0 场景/红名前置", "passed",
          `场景=${obs.init.how ?? "无"} 身份=${obs.mask.identity ?? "无"} 面具=${obs.mask.masked ? "是" : "否"} 方法=${obs.mask.method ?? "无"} 基线=玻璃刀${baselines.glasscutter}/干扰器${baselines.jammer}/皇冠${baselines.imperial_gold_crown} 彩蛋阶段=${v0?.sites?.egg?.phase ?? "无"} 展车阶段=${v0?.sites?.buletti?.phase ?? "无"}`);
      });

      await test.step("S0.5 工具 setup（玻璃刀/干扰器）与劫案重开", async () => {
        if (skippedRows.length >= ROWS.length) return;
        const g1 = await gmExact("glasscutter", Math.max(1, baselines.glasscutter));
        if (!g1.ok) skipRow(testInfo, ROW_0427, "inventory", `GM 补齐 glasscutter 失败或未收敛（inventory：背包 工具 库存 ${g1.reason ?? "unknown"}）`);
        const g2 = await gmExact("jammer", Math.max(1, baselines.jammer));
        if (!g2.ok) skipRow(testInfo, ROW_0429, "inventory", `GM 补齐 jammer 失败或未收敛（inventory：背包 工具 库存 ${g2.reason ?? "unknown"}）`);
        if (gmTouched) {
          await closeIntro(page).catch(() => undefined);
          await ensureInput(page, { timeoutMs: 4_000 }).catch(() => undefined);
          await closePanels(page).catch(() => undefined);
          const crim2 = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
          if (!crim2.ok) { skipAll(testInfo, "state", `GM 签收重进后红名无法保持（${crim2.reason ?? "unknown"}）`); return; }
        }
        let vNow = await readVaultState(page);
        const freshState = (sv) => isHeistFreshIdle(sv, "egg").ok && isHeistFreshIdle(sv, "buletti").ok;
        let clockRes = null;
        if (vNow?.ok && !freshState(vNow)) {
          const clockH = Number(vNow?.clockH ?? 0);
          const cd = vNow?.cooldown?.heists ?? {};
          const untilH = Math.max(Number(cd.egg ?? 0), Number(cd.buletti ?? 0));
          const hours = untilH > clockH ? Math.min(24, Math.max(1, Math.ceil(untilH - clockH + 1))) : 12;
          clockRes = await gmSetClock(page, hours).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 140) }));
          summary.gm.push({ action: `gmSetClock(${hours})`, ok: clockRes?.ok === true, error: clockRes?.error ?? null });
          const waited = await pollUntil(() => readVaultState(page), (sv) => sv?.ok && freshState(sv), { timeoutMs: 12_000, pollMs: 400, label: "ROW-352-rearm", log: false }).catch(() => ({ value: null }));
          vNow = waited?.value ?? (await readVaultState(page));
          obs.clockSetup = { ok: freshState(vNow), clockH, untilH, hours, result: clockRes };
        }
        obs.setupInv = { ok: Boolean(vNow?.ok), locId: vNow?.locId ?? null, inv: vNow?.inv ?? null, eggFresh: isHeistFreshIdle(vNow, "egg"), bulettiFresh: isHeistFreshIdle(vNow, "buletti") };
        if (!vNow?.ok || vNow?.locId !== "roam") { skipAll(testInfo, "scene", `物品 setup 后场景异常（locId=${vNow?.locId ?? "无"}）`); return; }
        addStep(testInfo, "S0.5 工具 setup", "passed",
          `玻璃刀=${obs.setupInv.inv?.glasscutter ?? "无"}（基线${baselines.glasscutter}） 干扰器=${obs.setupInv.inv?.jammer ?? "无"}（基线${baselines.jammer}） 彩蛋可重开=${obs.setupInv.eggFresh?.ok ? "是" : "否"} 展车可重开=${obs.setupInv.bulettiFresh?.ok ? "是" : "否"} 重进签收=${gmTouched ? "是" : "否"} 时钟重开=${clockRes ? (obs.clockSetup?.ok ? "是" : "否") : "无需"}`);
      });

      await test.step("S1 RN-1127-0427 作业完成未领取→离开返回→领取", async () => {
        if (skippedRows.includes(ROW_0427)) return;
        const vNow = await readVaultState(page);
        const freshE = isHeistFreshIdle(vNow, "egg");
        if (!freshE.ok) { skipRow(testInfo, ROW_0427, "state", `美术馆彩蛋案点非可重开初始态（${(freshE.reasons ?? []).join(",")}）`); return; }
        if (Number(vNow?.inv?.glasscutter ?? 0) < 1) { skipRow(testInfo, ROW_0427, "inventory", "缺少 glasscutter（inventory：背包 工具 库存）"); return; }
        let attShot = false;
        const attempt = await attemptHeistPlace(page, {
          siteId: EGG_SITE, wantPhase: "attempt", testInfo, reason: "ROW-352-0427-attempt",
          hooks: { onPlaced: async () => { if (!attShot && !page.isClosed()) { attShot = true; await shot(page, testInfo, "01-egg-attempt.png", "美术馆 BIG EGG 展台进入切割作业阶段（attempt）").catch(() => undefined); } } },
        }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140) }));
        obs.attempt0427 = {
          ok: attempt.ok, stage: attempt.stage ?? null, reason: attempt.reason ?? null, pressError: attempt.pressError ?? null,
          before: attempt.before ?? null, after: attempt.after ?? null, invBefore: attempt.invBefore ?? null, invAfter: attempt.invAfter ?? null,
          actionSeen: attempt.actionSeen ?? null, ms: attempt.ms ?? null,
        };
        if (!attempt.ok) {
          const kind = attempt.stage === "input" ? "input" : "state";
          addStep(testInfo, "S1 开启彩蛋作业", "failed", `阶段=${attempt.stage ?? "无"} 原因=${attempt.reason ?? "未知"}`);
          skipRow(testInfo, ROW_0427, kind, `彩蛋展台未进入 attempt（${attempt.stage ?? "?"}:${attempt.reason ?? "unknown"}）`);
          return;
        }
        const wait = await waitHeistPhase(page, EGG_SITE, "ready", { timeoutMs: 60_000, pollMs: 250 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), state: null, trajectory: [], ms: 0 }));
        obs.wait0427 = {
          ok: wait.ok, reason: wait.reason ?? null, ms: wait.ms ?? null, trajectory: wait.trajectory ?? [],
          phase: wait.state?.sites?.egg?.phase ?? null, left: wait.state?.sites?.egg?.left ?? null,
          inv: wait.state?.inv ?? null, toasts: wait.state?.toasts ?? [],
        };
        if (!wait.ok) {
          const kind = /timeout|phase/.test(String(wait.reason ?? "")) ? "state" : "input";
          addStep(testInfo, "S1 等待彩蛋作业完成", "failed", `原因=${wait.reason ?? "未知"} 阶段=${obs.wait0427.phase ?? "无"} 轨迹采样=${obs.wait0427.trajectory.length}`);
          skipRow(testInfo, ROW_0427, kind, `彩蛋作业未达到 ready（${wait.reason ?? "unknown"}）`);
          return;
        }
        if (!page.isClosed()) await shot(page, testInfo, "02-egg-ready.png", "彩蛋切割完成（phase=ready 未领取，奖励尚未入包）").catch(() => undefined);
        const readyReward = Number(wait.state?.inv?.imperial_gold_crown ?? 0);
        const leaveRet = await observeLeaveSiteAndReturn(page, { siteId: EGG_SITE, minDist: 6.5, testInfo, reason: "ROW-352-0427-leave" }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140) }));
        obs.leave0427 = leaveRet;
        if (leaveRet.ok && !page.isClosed()) await shot(page, testInfo, "03-egg-left-return.png", "离开交互距离后重新返回案点（ready 未领取状态保持）").catch(() => undefined);
        if (!leaveRet.ok) {
          const kind = leaveRet.stage === "input" ? "input" : "state";
          addStep(testInfo, "S1 作业完成后离开返回案点", "failed", `阶段=${leaveRet.stage ?? "无"} 原因=${leaveRet.reason ?? "未知"}`);
          skipRow(testInfo, ROW_0427, kind, `完成作业后离开返回案点失败（${leaveRet.stage ?? "?"}:${leaveRet.reason ?? "unknown"}）`);
          return;
        }
        let claim = null;
        if (leaveRet.after?.phase === "ready" && leaveRet.takeOption && !leaveRet.takeOption.blocked) {
          claim = await claimHeistReward(page, { siteId: EGG_SITE, rewardItem: "imperial_gold_crown", testInfo, reason: "ROW-352-0427-claim" })
            .catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140), itemBefore: readyReward, itemAfter: readyReward }));
          if (!claim.ok && claim.stage === "input" && !claim.prep) {
            skipRow(testInfo, ROW_0427, "input", `返回案点后领取站位/菜单未就绪（${claim.reason ?? "unknown"}）`);
            return;
          }
        } else {
          claim = { ok: false, stage: "phase", reason: `返回后无法领取(phase=${leaveRet.after?.phase ?? "无"} take=${leaveRet.takeOption ? (leaveRet.takeOption.blocked ? "blocked" : "ready") : "missing"})`, itemBefore: readyReward, itemAfter: readyReward, after: { phase: leaveRet.after?.phase ?? null } };
        }
        obs.claim0427 = {
          ok: claim.ok, stage: claim.stage ?? null, reason: claim.reason ?? null, prep: claim.prep ?? null,
          actionSeen: claim.actionSeen ?? null, before: claim.before ?? null, after: claim.after ?? null,
          itemBefore: claim.itemBefore ?? null, itemAfter: claim.itemAfter ?? null, ms: claim.ms ?? null,
        };
        if (claim.ok && !page.isClosed()) await shot(page, testInfo, "04-egg-claimed.png", "返回案点真实按 E「拿取」后黄金皇冠入包（phase=done）").catch(() => undefined);
        summary.rows[ROW_0427] = {
          status: "executed",
          attempt: { phase: obs.attempt0427?.after?.site?.phase ?? null, left: obs.attempt0427?.after?.site?.left ?? null, invBefore: obs.attempt0427?.invBefore ?? null, invAfter: obs.attempt0427?.invAfter ?? null },
          ready: { ok: wait.ok, ms: wait.ms ?? null, phase: obs.wait0427.phase, rewardBeforeClaim: readyReward, trajectory: wait.trajectory ?? [] },
          leaveReturn: { ok: leaveRet.ok, before: leaveRet.before, mid: leaveRet.mid, after: leaveRet.after, takeOption: leaveRet.takeOption ?? null, menu: leaveRet.menu ?? null },
          claim: { ok: claim.ok, phase: obs.claim0427?.after?.phase ?? null, itemBefore: obs.claim0427?.itemBefore ?? null, itemAfter: obs.claim0427?.itemAfter ?? null, actionSeen: obs.claim0427?.actionSeen ?? null, reason: claim.reason ?? null, ms: obs.claim0427?.ms ?? null },
          note: summary.legacyCsvDiff.returnClaim,
        };
        addStep(testInfo, "S1 完成作业后重返并领取", wait.ok && claim.ok ? "passed" : "failed",
          `作业阶段=${obs.attempt0427?.after?.site?.phase ?? "无"}/${obs.attempt0427?.after?.site?.left ?? "无"}秒 玻璃刀=${obs.attempt0427?.invBefore ?? "无"}→${obs.attempt0427?.invAfter ?? "无"} 完成阶段=${obs.wait0427.phase ?? "无"} 离开前区域=${(leaveRet.before?.zones ?? []).join("/") || "无"} 离开后区域=${(leaveRet.mid?.zones ?? []).join("/") || "无"} 返回后阶段=${leaveRet.after?.phase ?? "无"} 拿取项=${leaveRet.takeOption ? (leaveRet.takeOption.blocked ? `阻塞:${leaveRet.takeOption.blocked}` : "可用") : "无"} 领取前皇冠=${obs.claim0427?.itemBefore ?? readyReward} 领取后阶段=${obs.claim0427?.after?.phase ?? "无"} 皇冠=${obs.claim0427?.itemAfter ?? "无"} 原因=${claim.reason ?? "无"}`);
        saveResult(testInfo);
      });

      await test.step("S2 RN-1127-0428 两名玩家同时尝试同一劫案（单账号前置）", async () => {
        const cap = await readTwoPlayerCapability(page).catch((e) => ({ ok: false, constructible: false, otherPlayers: 0, players: [], reasons: [String(e?.message ?? e).slice(0, 120)] }));
        obs.twoPlayer = cap;
        if (!page.isClosed()) await shot(page, testInfo, "05-two-player-single-account.png", "单账号场景内玩家列表（无第二真人玩家 B）").catch(() => undefined);
        const reason = `联机两名真实玩家前置不可构造（identity：单账号场景内真人玩家数=${Number(cap?.players?.length ?? 1)}，otherPlayers=${cap?.otherPlayers ?? 0}；GM bot 无真实玩家席位/门票/交互回执，不伪造 B 端）`;
        skipRow(testInfo, ROW_0428, "state", reason);
        summary.rows[ROW_0428] = {
          status: "skipped", kind: "state", reason,
          observed: { constructible: cap?.constructible === true, otherPlayers: cap?.otherPlayers ?? 0, players: cap?.players ?? [], reasons: cap?.reasons ?? [] },
          note: summary.legacyCsvDiff.twoPlayer,
        };
        saveResult(testInfo);
      });

      await test.step("S3 RN-1127-0429 巡警介入劫案后记录状态", async () => {
        if (skippedRows.includes(ROW_0429)) return;
        const vNow = await readVaultState(page);
        const freshB = isHeistFreshIdle(vNow, "buletti");
        if (!freshB.ok) { skipRow(testInfo, ROW_0429, "state", `展车案点非可重开初始态（${(freshB.reasons ?? []).join(",")}）`); return; }
        if (Number(vNow?.inv?.jammer ?? 0) < 1) { skipRow(testInfo, ROW_0429, "inventory", "缺少 jammer（inventory：背包 工具 库存）"); return; }
        let menuShot = false;
        let attShot = false;
        const drill = await attemptHeistPlace(page, {
          siteId: BULETTI_SITE, wantPhase: "attempt", testInfo, reason: "ROW-352-0429-buletti",
          hooks: {
            onReady: async () => { if (!menuShot && !page.isClosed()) { menuShot = true; await shot(page, testInfo, "06-buletti-menu.png", "BULETTI 展车案点菜单（破解控制台可用）").catch(() => undefined); } },
            onPlaced: async () => { if (!attShot && !page.isClosed()) { attShot = true; await shot(page, testInfo, "07-buletti-attempt.png", "BULETTI 展车进入干扰器作业阶段（attempt，等待巡警介入）").catch(() => undefined); } },
          },
        }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140) }));
        obs.attempt0429 = {
          ok: drill.ok, stage: drill.stage ?? null, reason: drill.reason ?? null, pressError: drill.pressError ?? null,
          before: drill.before ?? null, after: drill.after ?? null, invBefore: drill.invBefore ?? null, invAfter: drill.invAfter ?? null,
          actionSeen: drill.actionSeen ?? null, ms: drill.ms ?? null,
        };
        if (!drill.ok) {
          const kind = drill.stage === "input" ? "input" : "state";
          addStep(testInfo, "S3 展车架设干扰器（0429 前置）", "failed", `阶段=${drill.stage ?? "无"} 原因=${drill.reason ?? "未知"}`);
          skipRow(testInfo, ROW_0429, kind, `展车干扰器未进入 attempt（${drill.stage ?? "?"}:${drill.reason ?? "unknown"}）`);
          return;
        }
        let policeShot = false;
        const police = await observePoliceIntervention(page, {
          siteId: BULETTI_SITE, timeoutMs: 150_000, pollMs: 500, reason: "ROW-352-0429",
          hooks: { onPoliceSeen: async () => { if (!policeShot && !page.isClosed()) { policeShot = true; await shot(page, testInfo, "08-police-arrived.png", "巡警已到达展车案点附近（记录介入现场）").catch(() => undefined); } } },
        }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), phaseBefore: "attempt", phaseAfter: "attempt", policeSeen: false, trajectory: [], rule: "error" }));
        obs.police0429 = {
          ok: police.ok, reason: police.reason ?? null, siteId: police.siteId ?? BULETTI_SITE, siteKey: police.siteKey ?? "buletti",
          phaseBefore: police.phaseBefore ?? null, leftBefore: police.leftBefore ?? null,
          phaseAfter: police.phaseAfter ?? null, leftAfter: police.leftAfter ?? null,
          invBefore: police.invBefore ?? null, invAfter: police.invAfter ?? null,
          toolBefore: police.toolBefore ?? null, toolAfter: police.toolAfter ?? null,
          policeSeen: police.policeSeen === true, maxNear: police.maxNear ?? 0, minNearest: police.minNearest ?? null,
          actionSeen: police.actionSeen ?? null, lastPolice: police.lastPolice ?? null,
          rule: police.rule ?? null, stopReason: police.stopReason ?? null, sawReady: police.sawReady === true,
          phaseTrace: police.phaseTrace ?? [], ms: police.ms ?? null, trajectory: police.trajectory ?? [], toasts: police.toasts ?? [],
        };
        if (!page.isClosed()) await shot(page, testInfo, "09-after-intervention.png", "巡警介入观察结束后：记录展车阶段/剩余/工具/规则").catch(() => undefined);
        summary.rows[ROW_0429] = {
          status: "executed",
          drill: { phase: obs.attempt0429?.after?.site?.phase ?? null, left: obs.attempt0429?.after?.site?.left ?? null, invBefore: obs.attempt0429?.invBefore ?? null, invAfter: obs.attempt0429?.invAfter ?? null },
          police: {
            policeSeen: obs.police0429.policeSeen, maxNear: obs.police0429.maxNear, minNearest: obs.police0429.minNearest,
            actionSeen: obs.police0429.actionSeen, rule: obs.police0429.rule, stopReason: obs.police0429.stopReason,
            sawReady: obs.police0429.sawReady, phaseTrace: obs.police0429.phaseTrace,
            phaseBefore: obs.police0429.phaseBefore, leftBefore: obs.police0429.leftBefore,
            phaseAfter: obs.police0429.phaseAfter, leftAfter: obs.police0429.leftAfter,
            toolBefore: obs.police0429.toolBefore, toolAfter: obs.police0429.toolAfter,
            ms: obs.police0429.ms, trajectory: obs.police0429.trajectory, toasts: obs.police0429.toasts,
          },
          note: summary.legacyCsvDiff.police,
        };
        addStep(testInfo, "S3 巡警介入劫案观察", "passed",
          `展车阶段=${obs.police0429.phaseBefore ?? "无"}/${obs.police0429.leftBefore ?? "无"}秒→${obs.police0429.phaseAfter ?? "无"}/${obs.police0429.leftAfter ?? "无"}秒 规则=${obs.police0429.rule} 巡警出现=${obs.police0429.policeSeen ? "是" : "否"} 最近距离=${obs.police0429.minNearest ?? "无"} 近点数量峰值=${obs.police0429.maxNear} 动作=${obs.police0429.actionSeen ? JSON.stringify(obs.police0429.actionSeen) : "无"} 干扰器=${obs.police0429.toolBefore ?? "无"}→${obs.police0429.toolAfter ?? "无"} 观察耗时=${obs.police0429.ms ?? "无"}毫秒 提示=${(obs.police0429.toasts ?? []).join(" / ") || "无"}`);
        saveResult(testInfo);
      });
    } catch (err) {
      log("执行异常", String(err?.message ?? err).slice(0, 200));
      obs.error = String(err?.message ?? err).slice(0, 200);
    } finally {
      try {
        await closeLootIfOpen(page).catch(() => false);
        await closePanels(page).catch(() => undefined);
        if (godGuard) {
          const curMask = await readMaskState(page).catch(() => null);
          const curIdentity = curMask?.identity ?? null;
          if (identityBefore && curIdentity && curIdentity !== identityBefore) {
            const restored = await restoreIdentity(page, identityBefore).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 140) }));
            obs.identityRestore = { ok: restored?.ok !== false, from: curIdentity, to: identityBefore, method: restored?.method ?? null };
            addStep(testInfo, "Z 收尾恢复身份", restored?.ok !== false ? "passed" : "failed", `恢复前身份=${curIdentity} 目标身份=${identityBefore} 方式=${restored?.method ?? "无"}`);
          } else {
            obs.identityRestore = { ok: true, from: curIdentity, to: identityBefore, method: "already" };
          }
          const gr = await restoreGodGuard(page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 140) }));
          godGuard = null;
          obs.godGuardRestore = { ok: gr?.ok !== false, before: gr?.before ?? null, after: gr?.after ?? null, method: gr?.method ?? gr?.action ?? null };
          addStep(testInfo, "Z 收尾恢复锁血守卫", gr?.ok !== false ? "passed" : "failed", `恢复后锁血=${gr?.after ?? "未知"} 方式=${gr?.method ?? gr?.action ?? "无"}`);
        }
        const cleanups = [];
        for (const [item, base] of [["glasscutter", baselines.glasscutter], ["jammer", baselines.jammer]]) {
          const c = await gmCleanupItemToBaseline(page, item, base).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
          cleanups.push({ item, baseline: base, ok: c.ok === true, after: c.after ?? null, reason: c.reason ?? null, actions: c.actions ?? [] });
          summary.gm.push({ action: `gmCleanupItemToBaseline(${item},${base})`, ok: c.ok === true, after: c.after ?? null, reason: c.reason ?? null });
        }
        obs.cleanup = { items: cleanups };
        if (!page.isClosed()) await shot(page, testInfo, "10-restored.png", "收尾：恢复身份/锁血/工具基线后").catch((e) => log("收尾截图失败", String(e?.message ?? e).slice(0, 120)));
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    const otherSkipped = skippedRows.filter((id) => id !== ROW_0428);
    if (otherSkipped.length) {
      throw new Error( `data-precondition: ${otherSkipped.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图=${shots.length} 张，异常=${badShots.length} 张；GM 动作=${summary.gm.length} 条；跳过行=${skippedRows.join("/") || "无"}`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    // ── 硬断言（0427/0429 真实执行数据 + 0428 单账号数据前置记录）──
    expect(obs.mask?.identity ?? null, "前置应戴面具成为红名（identity=criminal）").toBe("criminal"); // A1
    expect(obs.mask?.masked === true, "前置应已戴面具（masked=true）").toBe(true); // A2
    expect(obs.attempt0427?.after?.site?.phase ?? null, "0427 彩蛋展台放置后应进入切割作业阶段（phase=attempt）").toBe("attempt"); // A3
    expect(Number(obs.attempt0427?.invBefore ?? -1) - Number(obs.attempt0427?.invAfter ?? -1), "0427 放置应消耗 1 把 glasscutter").toBe(1); // A4
    expect(obs.wait0427?.ok === true && obs.wait0427?.phase === "ready", "0427 彩蛋作业应真实完成进入 ready（未领取）").toBe(true); // A5
    expect(Number(obs.wait0427?.inv?.imperial_gold_crown ?? -1), "0427 ready 未领取时 imperial_gold_crown 数量应仍为基线（奖励未提前入账）").toBe(Number(baselines.imperial_gold_crown)); // A6
    expect(obs.leave0427?.ok === true && obs.leave0427?.returned === true, "0427 离开交互距离后应能重新返回案点（dist≤半径+0.8）").toBe(true); // A7
    expect(obs.leave0427?.after?.phase ?? null, "0427 离开返回案点后彩蛋阶段应仍为 ready（区域内保留未领取进度）").toBe("ready"); // A8
    expect(Boolean(obs.leave0427?.takeOption && !obs.leave0427?.takeOption?.blocked), "0427 返回案点后应出现可用「拿取」(take) 选项").toBe(true); // A9
    expect(obs.claim0427?.ok === true && obs.claim0427?.after?.phase === "done", "0427 真实拿取后彩蛋阶段应为 done").toBe(true); // A10
    expect(Number(obs.claim0427?.itemBefore ?? -1), "0427 领取前 imperial_gold_crown 数量应仍为基线").toBe(Number(baselines.imperial_gold_crown)); // A11
    expect(Number(obs.claim0427?.itemAfter ?? -1) - Number(obs.claim0427?.itemBefore ?? -1), "0427 真实拿取后 imperial_gold_crown 应 +1").toBe(1); // A12
    expect(Boolean(obs.twoPlayer?.ok && obs.twoPlayer?.otherPlayers === 0 && obs.twoPlayer?.constructible === false), "0428 单账号场景应记录 otherPlayers=0 且 passenger/双人前置不可构造").toBe(true); // A13
    expect(summary.rows?.[ROW_0428]?.status ?? null, "0428 单账号应记 skipped 而非 executed").toBe("skipped"); // A14
    expect(obs.attempt0429?.after?.site?.phase ?? null, "0429 展车控制台架设后应进入干扰器作业阶段（phase=attempt）").toBe("attempt"); // A15
    expect(Number(obs.attempt0429?.invBefore ?? -1) - Number(obs.attempt0429?.invAfter ?? -1), "0429 架设应消耗 1 个干扰器").toBe(1); // A16
    expect(obs.police0429?.policeSeen === true, "0429 应观测到巡警到达案点附近（自然 dispatch 介入）").toBe(true); // A17
    expect(obs.police0429?.phaseBefore ?? null, "0429 观察起点展车阶段应为 attempt").toBe("attempt"); // A18
    expect(Boolean(obs.police0429?.rule), "0429 应记录实际介入规则分类（不预设所有案件均重置）").toBe(true); // A19
    expect(["idle", "attempt", "ready", "open", "done"], "0429 观察结束阶段应为合法取值").toContain(obs.police0429?.phaseAfter ?? null); // A20
    expect(obs.police0429?.toolAfter ?? null, "0429 巡警介入后玩家干扰器库存应保持放置后状态（不返还）").toBe(obs.attempt0429?.invAfter ?? null); // A21
    expect(summary.rows?.[ROW_0427]?.status ?? null, "RN-1127-0427 行状态应为 executed").toBe("executed"); // A22
    expect(summary.rows?.[ROW_0429]?.status ?? null, "RN-1127-0429 行状态应为 executed").toBe("executed"); // A23
    expect(skippedRows, "skippedRows 应仅包含 RN-1127-0428（单账号联机前置）").toEqual([ROW_0428]); // A24
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A25
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A26
  });
});
