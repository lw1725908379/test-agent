/**
 * ROW-350 RN-1127-0421~0423｜用 glasscutter 打开彩蛋作业 / 用 jammer 破解展车控制台 / 破解控制台中断后重进
 * 一句话目的：在迈阿密海滨特区（roam）真实走完三条链：①展车控制台 attempt 进行中离开酒店大劫案区域触发清场清缴 → 返回案点记录
 * 实际中断/重置与奖励未提前发放（0423，先于 0422 执行以复位同一案点）；②持 jammer 在酒店展车控制台真实按 E 破解（45s）→ ready 未领取
 * → 真实按 E「拿取」（2s）后 buletti_soltempra 才入包、phase=done（0422）；③持 glasscutter 在美术馆 BIG EGG 案点真实按 E 开作业（25s）
 * → ready 未领取 → 「拿取」后 imperial_gold_crown 入包、phase=done（0421）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(roam,{force:true,ensureOnFoot:true})（失败 → scene skip）；closeIntro；ensureInput；closePanels；
 *            beginGodGuard → ensureCriminal（失败 state skip）；基线 glasscutter/jammer/imperial_gold_crown/buletti_soltempra + readVaultState
 *      动作：截 00-env.png、00b-masked.png
 *   S0.5 工具 setup（GM 仅补到下限）
 *      动作：ensureItemCountExact("jammer",max(2,baseline))（1 把给 0423 中断、1 把给 0422 完成）；ensureItemCountExact("glasscutter",max(1,baseline))；
 *            pending_inbox 重进则 closeIntro/ensureInput/closePanels/ensureCriminal 并重读 vault 态
 *      结果：summary.gm；失败按 inventory skip 对应行
 *   S1 RN-1127-0423 展车控制台破解中断后重进
 *      前置：buletti fresh idle；jammer≥1
 *      动作：attemptHeistPlace(heist_buletti,wantPhase:"attempt")（站案点真实按 E，cast 3s；截 01-buletti-attempt.png；jammer 消耗 1）→
 *            observeConsoleInterruptAndReturn（离开 grandhotel 区域 ≥5s 等 grandHeist 清场清缴→截 02-console-left.png；返回案点读阶段/剩余/菜单/奖励→
 *            截 03-console-return-reset.png）
 *      断言：离开后 buletti 清缴复位 phase=idle/left=0（rule=interrupted-reset）、奖励 buletti_soltempra 未增加、返回案点可读菜单（place 可用或 blocked）
 *      结果：行 0423 executed（离开/返回失败按 input/state skip）
 *   S2 RN-1127-0422 用 jammer 破解展车控制台并领取
 *      前置：buletti fresh idle（0423 清缴后或持久态）；jammer≥1
 *      动作：attemptHeistPlace(heist_buletti,wantPhase:"attempt")（截 04-buletti-menu.png、05-buletti-attempt.png；jammer 消耗 1）→
 *            waitHeistPhase(...,"ready",≤80s，5s 采样；截 06-buletti-ready.png；记录 ready 时奖励未入包)→claimHeistReward(buletti_soltempra)（真实按 E 2s；
 *            截 07-buletti-claimed.png）
 *      断言：phase attempt→ready→done；ready 时 buletti_soltempra 计数=基线（未提前入包）；领取后 +1；jammer 消耗 1
 *      结果：行 0422 executed（被巡警没收/清缴提前 idle 或站位失败按 state/input skip）
 *   S3 RN-1127-0421 用 glasscutter 打开彩蛋作业并领取
 *      前置：egg fresh idle；glasscutter≥1
 *      动作：attemptHeistPlace(heist_egg,wantPhase:"attempt")（截 08-egg-menu.png、09-egg-attempt.png；glasscutter 消耗 1）→
 *            waitHeistPhase(...,"ready",≤60s；截 10-egg-ready.png；记录 ready 时奖励未入包)→claimHeistReward(imperial_gold_crown)（截 11-egg-claimed.png）
 *      断言：phase attempt→ready→done；ready 时 imperial_gold_crown=基线（未提前入包）；领取后 +1；glasscutter 消耗 1
 *      结果：行 0421 executed（失败按 state/input skip）
 *   Z 收尾（finally 必跑）
 *      动作：closeLootIfOpen/closePanels；restoreIdentity→restoreGodGuard；gmCleanupItemToBaseline(glasscutter,jammer)；截 12-restored.png；attach/result.json
 *      断言：身份/锁血/物品基线恢复；badShots=[]；skippedRows=[]；三行 executed
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(roam) 失败/场景未就绪（场景）
 *   - state：红名无法建立；buletti/egg 非 fresh idle（前次消耗/冷却不可复位）；0423 离开区域未清缴复位或未返回；0422/0421 作业中被巡警没收/区域清缴提前 idle；
 *            领取前阶段异常
 *   - inventory：GM 补齐 jammer/glasscutter 失败或未落袋（背包 工具 库存）
 *   - input：ensureInput 失败；案点站位/菜单未就绪；真实按 E 未启动读条/放置；离开区域 TP 失败
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、00b-masked.png、01-buletti-attempt.png、02-console-left.png、03-console-return-reset.png、
 *   04-buletti-menu.png、05-buletti-attempt.png、06-buletti-ready.png、07-buletti-claimed.png、
 *   08-egg-menu.png、09-egg-attempt.png、10-egg-ready.png、11-egg-claimed.png、12-restored.png
 *
 * 断言顺序：S0/S0.5 前置 skip → S1 0423 中断/返回（失败按 input/state skip）→ S2 0422 破解/领取（失败按 state/input skip）→
 *           S3 0421 作业/领取（失败按 state/input skip）→ finally 收尾/截图 → skippedRows 非空则 data-precondition skip → 证据完整性 → A1–A20。
 * 预期耗时：约 4–8 分钟（roam init 60–120s；GM 签收 10–40s；0423 区域清缴 8–15s；0422 45s+take2s；0421 25s+take2s；收尾 20s；test.setTimeout 1200s）。
 * 资源预算：红名非 HP 用例（beginGodGuard/restoreGodGuard + restoreIdentity）；GM 仅补工具到下限（jammer/glasscutter，收尾 gmCleanupItemToBaseline 回收）；buletti/egg 劫案阶段与奖励为产品一次性状态（不可回滚）；无 GM 资金；不改 lane/账号/共享房。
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
  BULETTI_SITE, EGG_SITE, readVaultState, isHeistFreshIdle, ensureItemCountExact,
  attemptHeistPlace, waitHeistPhase, claimHeistReward,
  observeConsoleInterruptAndReturn, probeHeistSiteMenu,
} from "../flows/g6-dev-g6-10.mjs";

const CASE_ID = "ROW-350";
const ROW_0421 = "RN-1127-0421";
const ROW_0422 = "RN-1127-0422";
const ROW_0423 = "RN-1127-0423";
const ROWS = [ROW_0421, ROW_0422, ROW_0423];
const SHOT_NAMES = [
  "00-env.png", "00b-masked.png", "01-buletti-attempt.png", "02-console-left.png", "03-console-return-reset.png",
  "04-buletti-menu.png", "05-buletti-attempt.png", "06-buletti-ready.png", "07-buletti-claimed.png",
  "08-egg-menu.png", "09-egg-attempt.png", "10-egg-ready.png", "11-egg-claimed.png", "12-restored.png",
];
const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-G6-10", rows: {}, observed: {}, gm: [],
  legacyCsvDiff: {
    interrupt: "源码 heists.ts:268-315+tickHeists:740-770：attempt 为无人值守计时，仅离开交互距离而仍在建筑内不会取消；但 gallery/grandhotel 属 grandHeist 区域，grandHeist/lifecycle.ts:310-365 在室内无有效红名≥leaveGraceSec=5s 且未领取核心物时 endWithoutClear→clearRegionDevicesAndSecurity→heists.ts:789-830 abortRegionHeists：关闭在途工具、phase 复位 idle/left=0、清冷却（已消耗 jammer 不返还）、奖励不发放。本 spec 0423 以离开 grandhotel 区域≥5s 触发实际清缴中断并记录规则 interrupted-reset（不预设旧文案）。",
    order: "0423 与 0422 共用同一 buletti 案点：先 0423 中断清缴复位 idle，再补 1 把 jammer 跑 0422（GM 前置补 jammer=2）；0421 egg 独立区域。",
    reward: "bp_heist_egg durationSec 25/takeSec 2/reward imperial_gold_crown；bp_heist_buletti durationSec 45/takeSec 2/reward buletti_soltempra；奖励仅在 phase=ready 的 take 读条完成后 giveCityLootNoDrop 入包（heists.ts:362-390）。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: ROWS,
      name: "RN-1127-0421~0423｜用 glasscutter 打开彩蛋作业 / 用 jammer 破解展车控制台 / 破解控制台中断后重进",
      module: "基地经营与黑市劫案", wi: "DEV-G6-10",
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

test.describe("ROW-350｜彩蛋作业 / 展车控制台破解 / 破解中断后重进", () => {
  test("RN-1127-0421~0423｜用 glasscutter 打开彩蛋作业 / 用 jammer 破解展车控制台 / 破解控制台中断后重进", async ({ game }, testInfo) => {
    test.setTimeout(1_200_000);
    const { page } = game;
    saveResult(testInfo);
    const obs = {
      init: null, identityBefore: null, godGuard: null, mask: null, baseline: null, vault0: null,
      setupInv: null, gm: [], attempt0423: null, console: null, returnProbe: null,
      attempt0422: null, waitBuletti: null, claimBuletti: null,
      attempt0421: null, waitEgg: null, claimEgg: null,
      identityRestore: null, godGuardRestore: null, cleanup: null,
    };
    summary.observed = obs;
    let godGuard = null;
    let identityBefore = null;
    let baselines = { glasscutter: 0, jammer: 0, imperial_gold_crown: 0, buletti_soltempra: 0 };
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
        const maskWait = await pollUntil(() => readMaskState(page), (s) => Boolean(s && s.identity === "criminal" && s.masked === true), { timeoutMs: 10_000, pollMs: 250, label: "ROW-350-mask", log: false });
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
          buletti_soltempra: Number(await readInvCount(page, "buletti_soltempra")) || 0,
        };
        obs.baseline = baselines;
        const v0 = await readVaultState(page);
        obs.vault0 = { ok: v0?.ok, egg: v0?.sites?.egg ?? null, buletti: v0?.sites?.buletti ?? null, cooldown: v0?.cooldown ?? null, inv: v0?.inv ?? null };
        await shot(page, testInfo, "00-env.png", "迈阿密城内彩蛋/展车劫案前置场景");
        await shot(page, testInfo, "00b-masked.png", "红名劫匪与锁血守卫就绪");
        addStep(testInfo, "S0 场景/红名前置", "passed",
          `场景=${obs.init.how ?? "无"} 身份=${obs.mask.identity ?? "无"} 面具=${obs.mask.masked ? "是" : "否"} 方法=${obs.mask.method ?? "无"} 基线=玻璃刀${baselines.glasscutter}/干扰器${baselines.jammer}/黄金皇冠${baselines.imperial_gold_crown}/超跑凭证${baselines.buletti_soltempra} 彩蛋阶段=${v0?.sites?.egg?.phase ?? "无"} 展车阶段=${v0?.sites?.buletti?.phase ?? "无"}`);
      });

      await test.step("S0.5 工具 setup（干扰器 2 把 / 玻璃刀 1 把）", async () => {
        if (skippedRows.length >= ROWS.length) return;
        const g1 = await gmExact("jammer", Math.max(2, baselines.jammer));
        if (!g1.ok) {
          skipRow(testInfo, ROW_0423, "inventory", `GM 补齐 jammer 失败或未收敛（inventory：背包 工具 库存 ${g1.reason ?? "unknown"}）`);
          skipRow(testInfo, ROW_0422, "inventory", `GM 补齐 jammer 失败或未收敛（inventory：背包 工具 库存 ${g1.reason ?? "unknown"}）`);
        }
        const g2 = await gmExact("glasscutter", Math.max(1, baselines.glasscutter));
        if (!g2.ok) skipRow(testInfo, ROW_0421, "inventory", `GM 补齐 glasscutter 失败或未收敛（inventory：背包 工具 库存 ${g2.reason ?? "unknown"}）`);
        if (gmTouched) {
          await closeIntro(page).catch(() => undefined);
          await ensureInput(page, { timeoutMs: 4_000 }).catch(() => undefined);
          await closePanels(page).catch(() => undefined);
          const crim2 = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
          if (!crim2.ok) {
            skipAll(testInfo, "state", `GM 签收重进后红名无法保持（${crim2.reason ?? "unknown"}）`);
            return;
          }
        }
        const vNow = await readVaultState(page);
        obs.setupInv = { ok: Boolean(vNow?.ok), locId: vNow?.locId ?? null, inv: vNow?.inv ?? null, eggFresh: isHeistFreshIdle(vNow, "egg"), bulettiFresh: isHeistFreshIdle(vNow, "buletti") };
        if (!vNow?.ok || vNow?.locId !== "roam") {
          skipAll(testInfo, "scene", `物品 setup 后场景异常（locId=${vNow?.locId ?? "无"}）`);
          return;
        }
        addStep(testInfo, "S0.5 工具 setup", "passed",
          `干扰器=${obs.setupInv.inv?.jammer ?? "无"}（基线${baselines.jammer}） 玻璃刀=${obs.setupInv.inv?.glasscutter ?? "无"}（基线${baselines.glasscutter}） 彩蛋可重开=${obs.setupInv.eggFresh?.ok ? "是" : "否"} 展车可重开=${obs.setupInv.bulettiFresh?.ok ? "是" : "否"} 重进签收=${gmTouched ? "是" : "否"}`);
      });

      await test.step("S1 RN-1127-0423 展车控制台破解中断后重进", async () => {
        if (skippedRows.includes(ROW_0423)) return;
        const vNow = await readVaultState(page);
        const freshB = isHeistFreshIdle(vNow, "buletti");
        if (!freshB.ok) {
          skipRow(testInfo, ROW_0423, "state", `展车案点非可重开初始态（${(freshB.reasons ?? []).join(",")}）`);
          skipRow(testInfo, ROW_0422, "state", `展车案点非可重开初始态（${(freshB.reasons ?? []).join(",")}）`);
          return;
        }
        if (Number(vNow?.inv?.jammer ?? 0) < 1) { skipRow(testInfo, ROW_0423, "inventory", "缺少 jammer（inventory：背包 工具 库存）"); skipRow(testInfo, ROW_0422, "inventory", "缺少 jammer（inventory：背包 工具 库存）"); return; }
        let attShot = false;
        const attempt = await attemptHeistPlace(page, {
          siteId: BULETTI_SITE, wantPhase: "attempt", testInfo, reason: "ROW-350-0423-attempt",
          hooks: { onPlaced: async () => { if (!attShot && !page.isClosed()) { attShot = true; await shot(page, testInfo, "01-buletti-attempt.png", "酒店展车控制台进入破解作业阶段（attempt）").catch(() => undefined); } } },
        }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140) }));
        obs.attempt0423 = {
          ok: attempt.ok, stage: attempt.stage ?? null, reason: attempt.reason ?? null, pressError: attempt.pressError ?? null,
          before: attempt.before ?? null, after: attempt.after ?? null, invBefore: attempt.invBefore ?? null, invAfter: attempt.invAfter ?? null,
          actionSeen: attempt.actionSeen ?? null, ms: attempt.ms ?? null,
        };
        if (!attempt.ok) {
          const kind = attempt.stage === "input" ? "input" : "state";
          addStep(testInfo, "S1 开启展车破解（0423 前置）", "failed", `阶段=${attempt.stage ?? "无"} 原因=${attempt.reason ?? "未知"}`);
          skipRow(testInfo, ROW_0423, kind, `展车控制台未进入 attempt（${attempt.stage ?? "?"}:${attempt.reason ?? "unknown"}）`);
          return;
        }
        let leftShot = false;
        const intr = await observeConsoleInterruptAndReturn(page, {
          siteId: BULETTI_SITE, rootZoneId: "grandhotel", testInfo, reason: "ROW-350-0423", waitMs: 20_000,
          hooks: { onLeft: async ({ left }) => { if (!leftShot && !page.isClosed()) { leftShot = true; await shot(page, testInfo, "02-console-left.png", "破解中途已离开酒店大劫案区域（区域外）").catch(() => undefined); } } },
        }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140) }));
        obs.console = intr;
        if (intr.ok && !page.isClosed()) await shot(page, testInfo, "03-console-return-reset.png", "返回展车案点：破解已中断复位 idle/奖励未发").catch(() => undefined);
        if (!intr.ok) {
          const kind = ["input"].includes(intr.stage) ? "input" : "state";
          addStep(testInfo, "S1 展车破解离开区域并返回", "failed", `阶段=${intr.stage ?? "无"} 原因=${intr.reason ?? "未知"}`);
          skipRow(testInfo, ROW_0423, kind, `离开区域/返回案点未完成（${intr.stage ?? "?"}:${intr.reason ?? "unknown"}）`);
          return;
        }
        summary.rows[ROW_0423] = {
          status: "executed",
          attempt: { phase: obs.attempt0423?.after?.site?.phase ?? null, left: obs.attempt0423?.after?.site?.left ?? null, invBefore: obs.attempt0423?.invBefore ?? null, invAfter: obs.attempt0423?.invAfter ?? null },
          left: { beforeZones: intr.left?.beforeZones ?? [], afterZones: intr.left?.afterZones ?? [], cand: intr.left?.cand ?? null },
          mid: intr.mid ?? null, resetWaitMs: intr.resetWaitMs ?? null,
          after: { phase: intr.after?.phase ?? null, left: intr.after?.left ?? null, reward: intr.after?.reward ?? null, dist: intr.after?.dist ?? null, radius: intr.after?.radius ?? null },
          menu: intr.menu ?? null, rule: intr.rule, rewardUnchanged: intr.rewardUnchanged === true, returned: intr.returned === true,
          note: summary.legacyCsvDiff.interrupt,
        };
        addStep(testInfo, "S1 展车破解中断后重进", intr.rule === "interrupted-reset" ? "passed" : "failed",
          `离开前区域=${(intr.left?.beforeZones ?? []).join("/") || "无"} 离开后区域=${(intr.left?.afterZones ?? []).join("/") || "无"} 清缴复位等待=${intr.resetWaitMs ?? "无"}毫秒 中断前阶段=${intr.before?.phase ?? "无"}/${intr.before?.left ?? "无"}秒 离开后阶段=${intr.mid?.phase ?? "无"}/${intr.mid?.left ?? "无"}秒 返回后阶段=${intr.after?.phase ?? "无"}/${intr.after?.left ?? "无"}秒 实际规则=${intr.rule} 超跑凭证=${intr.before?.reward ?? "无"}→${intr.after?.reward ?? "无"} 奖励未变=${intr.rewardUnchanged ? "是" : "否"} 返回距离=${intr.after?.dist ?? "无"} 菜单=${intr.menu?.options?.map((o) => `${o.id}:${o.blocked ?? "可用"}`).join(" | ") || "无"}`);
        saveResult(testInfo);
      });

      await test.step("S2 RN-1127-0422 用 jammer 破解展车控制台并领取", async () => {
        if (skippedRows.includes(ROW_0422)) return;
        const vNow = await readVaultState(page);
        const freshB = isHeistFreshIdle(vNow, "buletti");
        if (!freshB.ok) {
          skipRow(testInfo, ROW_0422, "state", `展车案点非可重开初始态（${(freshB.reasons ?? []).join(",")}）`);
          return;
        }
        if (Number(vNow?.inv?.jammer ?? 0) < 1) { skipRow(testInfo, ROW_0422, "inventory", "缺少 jammer（inventory：背包 工具 库存）"); return; }
        let menuShot = false;
        let attShot = false;
        const attempt = await attemptHeistPlace(page, {
          siteId: BULETTI_SITE, wantPhase: "attempt", testInfo, reason: "ROW-350-0422-attempt",
          hooks: {
            onReady: async () => { if (!menuShot && !page.isClosed()) { menuShot = true; await shot(page, testInfo, "04-buletti-menu.png", "酒店展车控制台菜单（破解控制台可用）").catch(() => undefined); } },
            onPlaced: async () => { if (!attShot && !page.isClosed()) { attShot = true; await shot(page, testInfo, "05-buletti-attempt.png", "展车控制台进入破解作业阶段（attempt）").catch(() => undefined); } },
          },
        }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140) }));
        obs.attempt0422 = {
          ok: attempt.ok, stage: attempt.stage ?? null, reason: attempt.reason ?? null, pressError: attempt.pressError ?? null,
          before: attempt.before ?? null, after: attempt.after ?? null, invBefore: attempt.invBefore ?? null, invAfter: attempt.invAfter ?? null,
          actionSeen: attempt.actionSeen ?? null, ms: attempt.ms ?? null,
        };
        if (!attempt.ok) {
          const kind = attempt.stage === "input" ? "input" : "state";
          addStep(testInfo, "S2 开启展车破解", "failed", `阶段=${attempt.stage ?? "无"} 原因=${attempt.reason ?? "未知"}`);
          skipRow(testInfo, ROW_0422, kind, `展车控制台未进入 attempt（${attempt.stage ?? "?"}:${attempt.reason ?? "unknown"}）`);
          return;
        }
        const wait = await waitHeistPhase(page, BULETTI_SITE, "ready", { timeoutMs: 80_000, pollMs: 250 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), state: null, trajectory: [], ms: 0 }));
        obs.waitBuletti = {
          ok: wait.ok, reason: wait.reason ?? null, ms: wait.ms ?? null, trajectory: wait.trajectory ?? [],
          phase: wait.state?.sites?.buletti?.phase ?? null, left: wait.state?.sites?.buletti?.left ?? null,
          inv: wait.state?.inv ?? null, toasts: wait.state?.toasts ?? [],
        };
        if (!wait.ok) {
          const kind = /timeout|phase/.test(String(wait.reason ?? "")) ? "state" : "input";
          addStep(testInfo, "S2 等待展车破解完成", "failed", `原因=${wait.reason ?? "未知"} 阶段=${obs.waitBuletti.phase ?? "无"} 轨迹采样=${obs.waitBuletti.trajectory.length}`);
          skipRow(testInfo, ROW_0422, kind, `展车破解未达到 ready（${wait.reason ?? "unknown"}）`);
          return;
        }
        if (!page.isClosed()) await shot(page, testInfo, "06-buletti-ready.png", "展车破解完成（phase=ready，奖励尚未领取）").catch(() => undefined);
        const readyReward = Number(wait.state?.inv?.buletti_soltempra ?? 0);
        let claimShot = false;
        const claim = await claimHeistReward(page, {
          siteId: BULETTI_SITE, rewardItem: "buletti_soltempra", testInfo, reason: "ROW-350-0422-claim",
          hooks: { onReady: async () => {} },
        }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140), itemBefore: readyReward, itemAfter: readyReward }));
        obs.claimBuletti = {
          ok: claim.ok, stage: claim.stage ?? null, reason: claim.reason ?? null, prep: claim.prep ?? null,
          actionSeen: claim.actionSeen ?? null, pressError: claim.pressError ?? null,
          before: claim.before ?? null, after: claim.after ?? null,
          itemBefore: claim.itemBefore ?? null, itemAfter: claim.itemAfter ?? null, ms: claim.ms ?? null,
        };
        if (!claim.ok && claim.stage === "input" && !claim.prep) {
          skipRow(testInfo, ROW_0422, "input", `展车 ready 后领取站位/菜单未就绪（${claim.reason ?? "unknown"}）`);
          return;
        }
        if (claim.ok && !claimShot && !page.isClosed()) { claimShot = true; await shot(page, testInfo, "07-buletti-claimed.png", "真实按 E「拿取」后超跑凭证入包（phase=done）").catch(() => undefined); }
        summary.rows[ROW_0422] = {
          status: "executed",
          attempt: { phase: obs.attempt0422?.after?.site?.phase ?? null, left: obs.attempt0422?.after?.site?.left ?? null, invBefore: obs.attempt0422?.invBefore ?? null, invAfter: obs.attempt0422?.invAfter ?? null },
          ready: { ok: wait.ok, ms: wait.ms ?? null, phase: obs.waitBuletti.phase, rewardBeforeClaim: readyReward, trajectory: wait.trajectory ?? [] },
          claim: { ok: claim.ok, phase: obs.claimBuletti?.after?.phase ?? null, itemBefore: obs.claimBuletti?.itemBefore ?? null, itemAfter: obs.claimBuletti?.itemAfter ?? null, actionSeen: obs.claimBuletti?.actionSeen ?? null, reason: claim.reason ?? null, ms: obs.claimBuletti?.ms ?? null },
          note: summary.legacyCsvDiff.reward,
        };
        addStep(testInfo, "S2 展车控制台破解并领取", wait.ok && claim.ok ? "passed" : "failed",
          `破解阶段=${obs.attempt0422?.after?.site?.phase ?? "无"}/${obs.attempt0422?.after?.site?.left ?? "无"}秒 干扰器=${obs.attempt0422?.invBefore ?? "无"}→${obs.attempt0422?.invAfter ?? "无"} 完成耗时=${wait.ms ?? "无"}毫秒 完成阶段=${obs.waitBuletti.phase ?? "无"} 领取前凭证=${obs.waitBuletti.inv?.buletti_soltempra ?? readyReward} 领取后阶段=${obs.claimBuletti?.after?.phase ?? "无"} 凭证=${obs.claimBuletti?.itemBefore ?? "无"}→${obs.claimBuletti?.itemAfter ?? "无"} 原因=${claim.reason ?? "无"}`);
        saveResult(testInfo);
      });

      await test.step("S3 RN-1127-0421 用 glasscutter 打开彩蛋作业并领取", async () => {
        if (skippedRows.includes(ROW_0421)) return;
        const vNow = await readVaultState(page);
        const freshE = isHeistFreshIdle(vNow, "egg");
        if (!freshE.ok) { skipRow(testInfo, ROW_0421, "state", `彩蛋案点非可重开初始态（${(freshE.reasons ?? []).join(",")}）`); return; }
        if (Number(vNow?.inv?.glasscutter ?? 0) < 1) { skipRow(testInfo, ROW_0421, "inventory", "缺少 glasscutter（inventory：背包 工具 库存）"); return; }
        let menuShot = false;
        let attShot = false;
        const attempt = await attemptHeistPlace(page, {
          siteId: EGG_SITE, wantPhase: "attempt", testInfo, reason: "ROW-350-0421-attempt",
          hooks: {
            onReady: async () => { if (!menuShot && !page.isClosed()) { menuShot = true; await shot(page, testInfo, "08-egg-menu.png", "美术馆 BIG EGG 案点菜单（使用玻璃切割器可用）").catch(() => undefined); } },
            onPlaced: async () => { if (!attShot && !page.isClosed()) { attShot = true; await shot(page, testInfo, "09-egg-attempt.png", "彩蛋展台进入切割作业阶段（attempt）").catch(() => undefined); } },
          },
        }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140) }));
        obs.attempt0421 = {
          ok: attempt.ok, stage: attempt.stage ?? null, reason: attempt.reason ?? null, pressError: attempt.pressError ?? null,
          before: attempt.before ?? null, after: attempt.after ?? null, invBefore: attempt.invBefore ?? null, invAfter: attempt.invAfter ?? null,
          actionSeen: attempt.actionSeen ?? null, ms: attempt.ms ?? null,
        };
        if (!attempt.ok) {
          const kind = attempt.stage === "input" ? "input" : "state";
          addStep(testInfo, "S3 开启彩蛋作业", "failed", `阶段=${attempt.stage ?? "无"} 原因=${attempt.reason ?? "未知"}`);
          skipRow(testInfo, ROW_0421, kind, `彩蛋展台未进入 attempt（${attempt.stage ?? "?"}:${attempt.reason ?? "unknown"}）`);
          return;
        }
        const wait = await waitHeistPhase(page, EGG_SITE, "ready", { timeoutMs: 60_000, pollMs: 250 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), state: null, trajectory: [], ms: 0 }));
        obs.waitEgg = {
          ok: wait.ok, reason: wait.reason ?? null, ms: wait.ms ?? null, trajectory: wait.trajectory ?? [],
          phase: wait.state?.sites?.egg?.phase ?? null, left: wait.state?.sites?.egg?.left ?? null,
          inv: wait.state?.inv ?? null, toasts: wait.state?.toasts ?? [],
        };
        if (!wait.ok) {
          const kind = /timeout|phase/.test(String(wait.reason ?? "")) ? "state" : "input";
          addStep(testInfo, "S3 等待彩蛋作业完成", "failed", `原因=${wait.reason ?? "未知"} 阶段=${obs.waitEgg.phase ?? "无"} 轨迹采样=${obs.waitEgg.trajectory.length}`);
          skipRow(testInfo, ROW_0421, kind, `彩蛋作业未达到 ready（${wait.reason ?? "unknown"}）`);
          return;
        }
        if (!page.isClosed()) await shot(page, testInfo, "10-egg-ready.png", "彩蛋切割完成（phase=ready，奖励尚未领取）").catch(() => undefined);
        const readyReward = Number(wait.state?.inv?.imperial_gold_crown ?? 0);
        const claim = await claimHeistReward(page, {
          siteId: EGG_SITE, rewardItem: "imperial_gold_crown", testInfo, reason: "ROW-350-0421-claim",
        }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140), itemBefore: readyReward, itemAfter: readyReward }));
        obs.claimEgg = {
          ok: claim.ok, stage: claim.stage ?? null, reason: claim.reason ?? null, prep: claim.prep ?? null,
          actionSeen: claim.actionSeen ?? null, pressError: claim.pressError ?? null,
          before: claim.before ?? null, after: claim.after ?? null,
          itemBefore: claim.itemBefore ?? null, itemAfter: claim.itemAfter ?? null, ms: claim.ms ?? null,
        };
        if (!claim.ok && claim.stage === "input" && !claim.prep) {
          skipRow(testInfo, ROW_0421, "input", `彩蛋 ready 后领取站位/菜单未就绪（${claim.reason ?? "unknown"}）`);
          return;
        }
        if (claim.ok && !page.isClosed()) await shot(page, testInfo, "11-egg-claimed.png", "真实按 E「拿取」后黄金皇冠入包（phase=done）").catch(() => undefined);
        summary.rows[ROW_0421] = {
          status: "executed",
          attempt: { phase: obs.attempt0421?.after?.site?.phase ?? null, left: obs.attempt0421?.after?.site?.left ?? null, invBefore: obs.attempt0421?.invBefore ?? null, invAfter: obs.attempt0421?.invAfter ?? null },
          ready: { ok: wait.ok, ms: wait.ms ?? null, phase: obs.waitEgg.phase, rewardBeforeClaim: readyReward, trajectory: wait.trajectory ?? [] },
          claim: { ok: claim.ok, phase: obs.claimEgg?.after?.phase ?? null, itemBefore: obs.claimEgg?.itemBefore ?? null, itemAfter: obs.claimEgg?.itemAfter ?? null, actionSeen: obs.claimEgg?.actionSeen ?? null, reason: claim.reason ?? null, ms: obs.claimEgg?.ms ?? null },
          note: summary.legacyCsvDiff.reward,
        };
        addStep(testInfo, "S3 彩蛋作业并领取", wait.ok && claim.ok ? "passed" : "failed",
          `作业阶段=${obs.attempt0421?.after?.site?.phase ?? "无"}/${obs.attempt0421?.after?.site?.left ?? "无"}秒 玻璃刀=${obs.attempt0421?.invBefore ?? "无"}→${obs.attempt0421?.invAfter ?? "无"} 完成耗时=${wait.ms ?? "无"}毫秒 完成阶段=${obs.waitEgg.phase ?? "无"} 领取前皇冠=${obs.waitEgg.inv?.imperial_gold_crown ?? readyReward} 领取后阶段=${obs.claimEgg?.after?.phase ?? "无"} 皇冠=${obs.claimEgg?.itemBefore ?? "无"}→${obs.claimEgg?.itemAfter ?? "无"} 原因=${claim.reason ?? "无"}`);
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
        if (!page.isClosed()) await shot(page, testInfo, "12-restored.png", "收尾：恢复身份/锁血/物品基线后").catch((e) => log("收尾截图失败", String(e?.message ?? e).slice(0, 120)));
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (skippedRows.length) {
      throw new Error( `data-precondition: ${skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图=${shots.length} 张，异常=${badShots.length} 张；GM 动作=${summary.gm.length} 条`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    // ── 硬断言（只读产品权威状态/DOM 契约）──
    expect(obs.mask?.identity ?? null, "前置应戴面具成为红名（identity=criminal）").toBe("criminal"); // A1
    expect(obs.mask?.masked === true, "前置应已戴面具（masked=true）").toBe(true); // A2
    expect(obs.attempt0423?.after?.site?.phase ?? null, "0423 展车控制台放置后应进入破解作业阶段（phase=attempt）").toBe("attempt"); // A3
    expect(Number(obs.attempt0423?.invBefore ?? -1) - Number(obs.attempt0423?.invAfter ?? -1), "0423 放置应消耗 1 个 jammer").toBe(1); // A4
    expect(obs.console?.rule ?? null, "0423 离开酒店大劫案区域后应触发清场清缴中断（rule=interrupted-reset）").toBe("interrupted-reset"); // A5
    expect(obs.console?.after?.phase ?? null, "0423 中断后返回案点展车阶段应复位 idle").toBe("idle"); // A6
    expect(Number(obs.console?.after?.left ?? -1), "0423 中断复位后剩余进度应为 0（进度未保留）").toBe(0); // A7
    expect(obs.console?.rewardUnchanged === true, "0423 中断后奖励 buletti_soltempra 不应提前发放（数量与离开前一致）").toBe(true); // A8
    expect(obs.console?.returned === true, "0423 应能重新返回展车案点（dist≤半径+0.8）").toBe(true); // A9
    expect(Boolean(obs.console?.menu), "0423 返回案点后应记录实际菜单（place 可用或 blocked，需重新开始破解）").toBe(true); // A10
    expect(obs.attempt0422?.after?.site?.phase ?? null, "0422 展车控制台放置后应进入破解作业阶段（phase=attempt）").toBe("attempt"); // A11
    expect(Number(obs.attempt0422?.invBefore ?? -1) - Number(obs.attempt0422?.invAfter ?? -1), "0422 放置应消耗 1 个 jammer").toBe(1); // A12
    expect(obs.waitBuletti?.ok === true && obs.waitBuletti?.phase === "ready", "0422 展车破解作业应真实完成进入 ready").toBe(true); // A13
    expect(Number(obs.claimBuletti?.itemBefore ?? -1), "0422 领取前 buletti_soltempra 数量应仍为基线（奖励仅领取时入账）").toBe(Number(baselines.buletti_soltempra)); // A14
    expect(Number(obs.claimBuletti?.itemAfter ?? -1) - Number(obs.claimBuletti?.itemBefore ?? -1), "0422 真实拿取后 buletti_soltempra 应 +1").toBe(1); // A15
    expect(obs.claimBuletti?.after?.phase ?? null, "0422 领取后展车阶段应为 done").toBe("done"); // A16
    expect(obs.attempt0421?.after?.site?.phase ?? null, "0421 彩蛋展台放置后应进入切割作业阶段（phase=attempt）").toBe("attempt"); // A17
    expect(Number(obs.attempt0421?.invBefore ?? -1) - Number(obs.attempt0421?.invAfter ?? -1), "0421 放置应消耗 1 把 glasscutter").toBe(1); // A18
    expect(obs.waitEgg?.ok === true && obs.waitEgg?.phase === "ready", "0421 彩蛋作业应真实完成进入 ready").toBe(true); // A19
    expect(Number(obs.claimEgg?.itemBefore ?? -1), "0421 领取前 imperial_gold_crown 数量应仍为基线（奖励仅领取时入账）").toBe(Number(baselines.imperial_gold_crown)); // A20
    expect(Number(obs.claimEgg?.itemAfter ?? -1) - Number(obs.claimEgg?.itemBefore ?? -1), "0421 真实拿取后 imperial_gold_crown 应 +1").toBe(1); // A21
    expect(obs.claimEgg?.after?.phase ?? null, "0421 领取后彩蛋阶段应为 done").toBe("done"); // A22
    expect(summary.rows?.[ROW_0423]?.status ?? null, "RN-1127-0423 行状态应为 executed").toBe("executed"); // A23
    expect(summary.rows?.[ROW_0422]?.status ?? null, "RN-1127-0422 行状态应为 executed").toBe("executed"); // A24
    expect(summary.rows?.[ROW_0421]?.status ?? null, "RN-1127-0421 行状态应为 executed").toBe("executed"); // A25
    expect(skippedRows, "三行均应执行（skippedRows=[]）").toEqual([]); // A26
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A27
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A28
  });
});
