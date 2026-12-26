/**
 * ROW-353 RN-1127-0430~0432｜已领奖后重返案点检查 / 抽测迈阿密海滨特区五个劫案交互点 / 棕榈湾银行金库流程可执行
 * 一句话目的：在迈阿密海滨特区（roam）真实完成三行：①任一奖励劫案（egg 优先 / buletti 备选）作业完成→真实领取→
 * 离开交互距离再返回案点→读已领取状态与菜单（wait blocked「已被攻破」、无可用 take）→真实再按 E 尝试再次领取并核对奖励数量不重复增加（0430）；
 * ②从真实玩家入口进入 roam、持有五站点工具/卡（GM 仅 setup）逐项读取 heist_bank/heist_gold/heist_armory/heist_egg/heist_buletti
 * 五个交互点权威菜单与阶段表现（gold 外库锁闭不 TP 穿门），并在 armory/gold/egg/buletti 中执行一个可达阶段（bank 120s 警报作业只记录），
 * 迈阿密结果独立记录并标注待验收（0431）；③棕榈湾银行演示仅 ?robberyDemo=1（mode=demo/home=robbery 专用房）非在线真实入口、
 * 主城统一路由 miami → 记录演示源码事实并按 data-precondition(state) skip（0432，不伪称覆盖、不切离线/强进演示）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(roam,{force:true,ensureOnFoot:true})（失败→scene skip）；closeIntro；ensureInput；closePanels；
 *            beginGodGuard → ensureCriminal（失败→state skip）；基线五工具+两奖励物 + readVaultState + readOnlineEnvMode
 *      动作：截 00-env.png、00b-masked.png
 *   S0.5 五工具 setup（GM 仅补到下限）
 *      动作：小背包先按产品 GM maxGear(equip) 扩容（room.ts:6996-7010 满包预览拒绝/2369-2419 转待领邮件）；
 *            ensureItemCountExact(drill/idcard_bank/idcard_armory/glasscutter/jammer, max(1,baseline))；GM 触达后重做 intro/input/panels/criminal 并重读态
 *      结果：summary.gm；失败按 inventory skip 对应行
 *   S1 RN-1127-0430 已领奖后重返案点检查
 *      前置：egg 或 buletti fresh idle；对应工具≥1
 *      动作：chooseRewardHeistSite → attemptHeistPlace(want attempt)（截 01-reward-menu.png、02-reward-attempt.png；工具 -1）→
 *            waitHeistPhase ready（≤60s/85s；截 03-reward-ready.png）→ claimHeistReward(rewardItem)（截 04-reward-claimed.png）→
 *            recheckClaimedHeistSite(minDist6.5：离开 1.2s 截 05-claimed-left.png → 返回案点读菜单 截 06-claimed-returned.png →
 *            再次真实按 E 轮询 1.3s 截 07-claimed-reinteract.png)
 *      断言：attempt phase=attempt 且工具消耗 1；ready 时奖励=基线未入包；claim 后 done 且奖励 +1；返回后 returned、phase=done、
 *            wait blocked=已被攻破、无可用 take；再次按 E 后 phase 仍 done、奖励 delta=0、未启动 take/collect 动作
 *      结果：行 0430 executed（前置/输入不足按 state/inventory/input skip）
 *   S2 RN-1127-0431 迈阿密五劫案交互点抽测
 *      前置：五工具均≥1（S1 会消耗 1 件对应工具，采样前按同一 GM setup 再补到 max(1,baseline)）；roam
 *      动作：probeFiveHeistSites（五点 state+atTarget 菜单+站定真实菜单；gold 外库锁时仅 atTarget；逐点截 08-bank-menu.png…
 *            12-buletti-menu.png）→ summarizeFiveSiteSampling → pickStageCandidate(armory/gold/egg/buletti) →
 *            命中则 attemptHeistPlace(targetPhase)（截 13-stage-before.png、14-stage-after.png；armory/gold→open，egg/buletti→attempt；
 *            未命中记录 no-place-ready-site 并截当前现场 13/14）
 *      断言：foundCount=5、menuOkCount=5、toolsReady=true；命中点阶段=目标阶段；未命中记录 executed=false 与原因；迈阿密记录
 *            pendingAcceptance/acceptanceLabel=待验收/separateFromLootyBay=true
 *      结果：行 0431 executed（五点/菜单读取不全或阶段放置失败按 state/input/inventory skip）
 *   S3 RN-1127-0432 棕榈湾银行金库流程
 *      动作：readOnlineEnvMode/readVaultState 记录在线实际场景 + 棕榈湾 demo-only 入口/冻结规则源码事实 → skipRow(0432,state)
 *      结果：行 0432 skipped(state)（不伪造架设/完成、不切离线、不 URL 强进演示）
 *   Z 收尾（finally 必跑）
 *      动作：closeLootIfOpen/closePanels；restoreIdentity→restoreGodGuard；gmCleanupItemToBaseline 五工具回基线；保留真实奖励物并记录；
 *            截 15-restored.png；attach/result.json
 *      断言：身份/锁血/五工具基线恢复；badShots=[]；0430/0431 executed；skippedRows=[RN-1127-0432]
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(roam) 失败/场景未就绪
 *   - state：红名无法建立；0430 egg/buletti 非 fresh idle 或作业未 ready/领取失败/离开返回失败；0431 五交互点或菜单读取不全/阶段放置失败；
 *            0432 棕榈湾银行演示（?robberyDemo=1）非在线真实入口、门禁不可达（固定 state skip）
 *   - inventory：GM 补齐五工具失败或未落袋；奖励点/采样缺工具
 *   - input：ensureInput 失败；站点站位/菜单未就绪；按 E 未启动读条/放置/领取/离开返回
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应，固定 17 张）：
 *   00-env.png、00b-masked.png、01-reward-menu.png、02-reward-attempt.png、03-reward-ready.png、04-reward-claimed.png、
 *   05-claimed-left.png、06-claimed-returned.png、07-claimed-reinteract.png、08-bank-menu.png、09-gold-menu.png、
 *   10-armory-menu.png、11-egg-menu.png、12-buletti-menu.png、13-stage-before.png、14-stage-after.png、15-restored.png
 *
 * 断言顺序：S0/S0.5 前置 skip → S1 0430 领取后重返检查 → S2 0431 五站点抽测（采样前补齐工具）→
 *           S3 0432 棕榈湾 state skip → finally 收尾/截图 → 若 0430/0431 有动态 skip 则整链 test.skip →
 *           证据完整性 → A1–A28 → 记录 0432 行级 state skip 源码事实（不伪称覆盖、不再无条件抛错）。
 * 预期耗时：约 6–12 分钟（roam init 60–120s；GM 五工具补发/签收 10–150s；0430 egg 25s 或 buletti 45s + 离开返回/再按 E 约 8s；
 *           0431 五点采样 60–120s + 可达阶段 3–16s；收尾 30–60s；test.setTimeout 1200s）。
 * 资源预算：红名非 HP 用例（beginGodGuard/restoreGodGuard + restoreIdentity）；GM 仅补五工具到下限（drill/idcard_bank/idcard_armory/glasscutter/jammer，收尾 gmCleanupItemToBaseline 回基线）；劫案阶段/奖励为产品一次性状态；保留真实奖励物并记录；无 GM 资金；不改 lane/账号/共享房。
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
import { gmCleanupItemToBaseline, gmGrantSupply } from "../flows/gm.mjs";
import { readInvCount } from "../flows/loot-state.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  FIVE_HEIST_TOOLS, readOnlineEnvMode, chooseRewardHeistSite, recheckClaimedHeistSite,
  probeFiveHeistSites, summarizeFiveSiteSampling, pickStageCandidate,
  readVaultState, ensureItemCountExact, attemptHeistPlace, waitHeistPhase, claimHeistReward,
} from "../flows/g6-dev-g6-13.mjs";

const CASE_ID = "ROW-353";
const ROW_0430 = "RN-1127-0430";
const ROW_0431 = "RN-1127-0431";
const ROW_0432 = "RN-1127-0432";
const ROWS = [ROW_0430, ROW_0431, ROW_0432];
const SHOT_NAMES = [
  "00-env.png", "00b-masked.png", "01-reward-menu.png", "02-reward-attempt.png", "03-reward-ready.png",
  "04-reward-claimed.png", "05-claimed-left.png", "06-claimed-returned.png", "07-claimed-reinteract.png",
  "08-bank-menu.png", "09-gold-menu.png", "10-armory-menu.png", "11-egg-menu.png", "12-buletti-menu.png",
  "13-stage-before.png", "14-stage-after.png", "15-restored.png",
];
const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-G6-13", rows: {}, observed: {}, gm: [],
  legacyCsvDiff: {
    claimedRecheck: "CSV 0430 不预设跨场景保留规则：本 spec 在真实领取后离开交互距离（tpAwayFromTarget minDist6.5）1.2s 内返回（< grandHeist/lifecycle.ts leaveGraceSec 5s），验证同会话内已领取状态保留、菜单 wait blocked「已被攻破」、再次按 E 不重复发放；若离开整栋区域≥5s 后状态变化按实测记录。",
    fiveSites: "CSV 0431 要求按五个文档点位逐项记录交互与阶段表现并与卢蒂湾结果分开、迈阿密结果标注待验收：本 spec 在线真实入口进入 roam（initTestEnv），GM 仅将五工具补到≥1（setup），逐点读取权威菜单（atTarget）与站定菜单，记录 phase/门/冷却/place blocked/missingTool，并在 armory/gold/egg/buletti 中执行一个可达放置阶段（bank 120s 长时作业+全城警报/巡警，仅记录菜单/阶段表现不启动；若四点都不可放置记录 no-place-ready-site）；卢蒂湾结果不在本行伪造。",
    palmBay: "CSV 0432 要求棕榈湾银行金库流程可执行（架设选项/作业开始/完成后金库可开）：当前源码棕榈湾=冻结银行演示，仅 ?robberyDemo=1（main.ts:299-305 mode=demo；net/host.ts home=\"robbery\" 专用 bank-demo 托管房），主城统一路由 miami（scenePools.ts:5 历史 palm-bay 已下线/更名），在线真实玩家入口不可达；冻结规则 robberyDemoRules.ts（bank drill cast5 attempt120 door bank_vault_door；gold idcard_bank cast30 needs bank_vault_door；rearmH=10；reset bankSec240/normal180/prolong120/maxProlongs2）。按 2026-12-18 总控口径不切离线/不 URL 强进演示、不伪称覆盖 → 行 data-precondition(state) skipped。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: ROWS,
      name: "RN-1127-0430~0432｜已领奖后重返案点检查 / 抽测迈阿密海滨特区五个劫案交互点 / 棕榈湾银行金库流程可执行",
      module: "基地经营与黑市劫案", wi: "DEV-G6-13",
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

test.describe("ROW-353｜已领奖重返检查 / 迈阿密五劫案点抽测 / 棕榈湾银行演示", () => {
  test("RN-1127-0430~0432｜已领奖后重返案点检查 / 抽测迈阿密海滨特区五个劫案交互点 / 棕榈湾银行金库流程可执行", async ({ game }, testInfo) => {
    test.setTimeout(1_200_000);
    const { page } = game;
    saveResult(testInfo);
    const obs = {
      init: null, envMode: null, identityBefore: null, godGuard: null, mask: null, baseline: null, vault0: null,
      toolsSetup: null, setupInv: null, bagCapacity: null, toolsRefill: null, gm: [],
      rewardChoice: null, attempt0430: null, wait0430: null, claim0430: null, recheck0430: null,
      probe0431: null, stage0431: null,
      palmBay0432: null,
      identityRestore: null, godGuardRestore: null, cleanup: null,
    };
    summary.observed = obs;
    let godGuard = null;
    let identityBefore = null;
    let baselines = {};
    let gmTouched = false;
    const earlySkipReasons = [];

    const gmExact = async (item, want) => {
      const r = await ensureItemCountExact(page, item, want).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), actions: [] }));
      summary.gm.push({ action: `ensureItemCountExact(${item},${want})`, ok: r.ok === true, before: r.before ?? null, after: r.after ?? null, reason: r.reason ?? null });
      for (const a of (r.actions ?? [])) { summary.gm.push(a); if (/ensure|remove|give/i.test(String(a.action ?? ""))) gmTouched = true; }
      obs.gm.push({ item, want, ok: r.ok === true, before: r.before ?? null, after: r.after ?? null, reason: r.reason ?? null, actions: r.actions ?? [] });
      return r;
    };

    /** S1 领取/放置会消耗 1 件工具；0431 采样前用同一 GM setup 把五工具补回下限（不改检查口径）。 */
    const refillFiveTools = async () => {
      const st = await readVaultState(page);
      const items = {};
      let touched = false;
      for (const tool of FIVE_HEIST_TOOLS) {
        const want = Math.max(1, Number(baselines[tool] ?? 0));
        const have = Number(st?.inv?.[tool] ?? 0);
        if (have >= want) {
          items[tool] = { want, before: have, after: have, ok: true, reason: "already" };
          continue;
        }
        const r = await gmExact(tool, want);
        items[tool] = { want, before: have, after: r.after ?? null, ok: r.ok === true, reason: r.reason ?? null };
        touched = true;
      }
      if (touched) {
        await closeIntro(page).catch(() => undefined);
        await ensureInput(page, { timeoutMs: 4_000 }).catch(() => undefined);
        await closePanels(page).catch(() => undefined);
        await ensureCriminal(page).catch(() => ({ ok: false }));
        await pollUntil(() => readMaskState(page), (s) => Boolean(s && s.identity === "criminal" && s.masked === true), { timeoutMs: 10_000, pollMs: 250, label: "ROW-353-mask-refill", log: false });
      }
      const stAfter = await readVaultState(page);
      const after = {};
      let ready = true;
      for (const tool of FIVE_HEIST_TOOLS) {
        after[tool] = Number(stAfter?.inv?.[tool] ?? 0);
        if (after[tool] < 1) ready = false;
      }
      obs.toolsRefill = { locId: stAfter?.locId ?? null, before: st?.inv ?? null, items, after, ready };
      addStep(testInfo, "S1.5 采样前五工具补齐", ready ? "passed" : "failed",
        `补齐前=${JSON.stringify(Object.fromEntries(FIVE_HEIST_TOOLS.map((t) => [t, Number(st?.inv?.[t] ?? 0)])))} 补齐后=${JSON.stringify(after)} GM重做前置=${touched ? "是" : "否"}`);
      return ready;
    };

    try {
      await test.step("S0 迈阿密场景、输入、锁血与红名前置", async () => {
        const init = await initTestEnv(page, "roam", { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
        obs.init = { ok: init.ok, how: init.scene?.how ?? null, sceneMs: init.scene?.ms ?? null, reason: init.reason ?? null };
        if (!init.ok) {
          skipAll(testInfo, "scene", `initTestEnv(roam) 失败（${init.reason ?? "unknown"}）`);
          earlySkipReasons.push(`scene:initTestEnv(${init.reason ?? "unknown"})`);
          return;
        }
        await closeIntro(page).catch(() => undefined);
        const ub = await ensureInput(page, { timeoutMs: 4_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        if (!ub.ok) {
          skipAll(testInfo, "input", `ensureInput 失败（${ub.reason ?? "unknown"}）`);
          earlySkipReasons.push(`input:ensureInput(${ub.reason ?? "unknown"})`);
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
        const maskWait = await pollUntil(() => readMaskState(page), (s) => Boolean(s && s.identity === "criminal" && s.masked === true), { timeoutMs: 10_000, pollMs: 250, label: "ROW-353-mask", log: false });
        const maskState = maskWait.value ?? (await readMaskState(page));
        obs.mask = { ok: Boolean(crim.ok && maskState?.identity === "criminal" && maskState?.masked === true), method: crim.method ?? null, identity: maskState?.identity ?? null, masked: maskState?.masked === true, reason: crim.reason ?? null };
        if (!obs.mask.ok) {
          skipAll(testInfo, "state", `红名身份无法建立（identity=${obs.mask.identity ?? "无"} masked=${obs.mask.masked}）`);
          earlySkipReasons.push("state:identity-not-criminal");
          return;
        }
        obs.envMode = await readOnlineEnvMode(page);
        const v0 = await readVaultState(page);
        obs.vault0 = { ok: v0?.ok, locId: v0?.locId ?? null, sites: v0?.sites ?? null, doors: v0?.doors ?? null, cooldown: v0?.cooldown ?? null, inv: v0?.inv ?? null };
        const inv0 = v0?.inv ?? {};
        const baseKeys = [...FIVE_HEIST_TOOLS, "imperial_gold_crown", "buletti_soltempra"];
        for (const k of baseKeys) baselines[k] = Number.isFinite(Number(inv0[k])) ? Number(inv0[k]) : 0;
        const invReadable = baseKeys.every((k) => inv0[k] !== null && inv0[k] !== undefined);
        obs.baseline = baselines;
        if (!v0?.ok || v0?.locId !== "roam") {
          skipAll(testInfo, "scene", `场景异常（locId=${v0?.locId ?? "无"}）`);
          earlySkipReasons.push("scene:loc-not-roam");
          return;
        }
        if (!invReadable) {
          skipAll(testInfo, "inventory", "背包 工具 库存 不可读（readVaultState.inv 缺失）");
          earlySkipReasons.push("inventory:inv-unreadable");
          return;
        }
        await shot(page, testInfo, "00-env.png", "迈阿密海滨特区劫案前置场景（在线真实入口 roam）");
        await shot(page, testInfo, "00b-masked.png", "红名劫匪与锁血守卫就绪");
        addStep(testInfo, "S0 场景/红名前置", "passed",
          `场景=${obs.init.how ?? "无"} 模式=${obs.envMode?.mode ?? "无"} 身份=${obs.mask.identity ?? "无"} 面具=${obs.mask.masked ? "是" : "否"} 方法=${obs.mask.method ?? "无"} 基线=钻机${baselines.drill}/银行卡${baselines.idcard_bank}/军械卡${baselines.idcard_armory}/玻璃刀${baselines.glasscutter}/干扰器${baselines.jammer}/皇冠${baselines.imperial_gold_crown}/超跑凭证${baselines.buletti_soltempra} 银行阶段=${v0?.sites?.bank?.phase ?? "无"} 黄金阶段=${v0?.sites?.gold?.phase ?? "无"} 军械阶段=${v0?.sites?.armory?.phase ?? "无"} 彩蛋阶段=${v0?.sites?.egg?.phase ?? "无"} 展车阶段=${v0?.sites?.buletti?.phase ?? "无"}`);
      });

      await test.step("S0.5 五工具 setup（GM 仅补到下限）", async () => {
        if (!obs.mask?.ok || obs.vault0?.locId !== "roam") return;
        const bagOf = () => page.evaluate(() => {
          const g = window.__game?.link?.g ?? window.__game;
          return { bag: g?.p?.equip?.bag?.id ?? null, cells: g?.p?.inv?.slots?.length ?? 0 };
        }).catch(() => ({ bag: null, cells: 0 }));
        const capBefore = await bagOf();
        let capAfter = capBefore;
        const capActions = [];
        for (let attempt = 0; attempt < 3 && capAfter.bag !== "bag_legendary"; attempt += 1) {
          const r = await gmGrantSupply(page, "maxGear", { equip: true }).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 140) }));
          capActions.push({ action: "gmGrantSupply(maxGear,equip)", ok: r?.ok === true, error: r?.error ?? null });
          for (let i = 0; i < 8 && capAfter.bag !== "bag_legendary"; i += 1) {
            await page.waitForTimeout(500);
            capAfter = await bagOf();
          }
        }
        obs.bagCapacity = { before: capBefore, after: capAfter, actions: capActions };
        for (const a of capActions) summary.gm.push(a);
        const setup = {};
        for (const tool of FIVE_HEIST_TOOLS) {
          const want = Math.max(1, Number(baselines[tool] ?? 0));
          const r = await gmExact(tool, want);
          setup[tool] = { want, ok: r.ok === true, before: r.before ?? null, after: r.after ?? null, reason: r.reason ?? null, actions: r.actions ?? [] };
        }
        obs.toolsSetup = setup;
        if (gmTouched) {
          await closeIntro(page).catch(() => undefined);
          await ensureInput(page, { timeoutMs: 4_000 }).catch(() => undefined);
          await closePanels(page).catch(() => undefined);
          const crim2 = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
          const mask2Wait = await pollUntil(() => readMaskState(page), (s) => Boolean(s && s.identity === "criminal" && s.masked === true), { timeoutMs: 10_000, pollMs: 250, label: "ROW-353-mask2", log: false });
          const mask2 = mask2Wait.value ?? (await readMaskState(page));
          if (!(crim2.ok && mask2?.identity === "criminal" && mask2?.masked === true)) {
            skipAll(testInfo, "state", `GM 签收重进后红名无法保持（identity=${mask2?.identity ?? "无"} masked=${mask2?.masked === true}）`);
            earlySkipReasons.push("state:identity-lost-after-gm");
            return;
          }
        }
        const vNow = await readVaultState(page);
        obs.setupInv = { ok: Boolean(vNow?.ok), locId: vNow?.locId ?? null, inv: vNow?.inv ?? null, sites: vNow?.sites ?? null, cooldown: vNow?.cooldown ?? null };
        if (!vNow?.ok || vNow?.locId !== "roam") {
          skipAll(testInfo, "scene", `工具 setup 后场景异常（locId=${vNow?.locId ?? "无"}）`);
          earlySkipReasons.push("scene:loc-not-roam-after-tools");
          return;
        }
        addStep(testInfo, "S0.5 五工具 setup", "passed",
          `背包=${capBefore.bag ?? "无"}/${capBefore.cells}格→${capAfter.bag ?? "无"}/${capAfter.cells}格 钻机=${vNow?.inv?.drill ?? "无"} 银行卡=${vNow?.inv?.idcard_bank ?? "无"} 军械卡=${vNow?.inv?.idcard_armory ?? "无"} 玻璃刀=${vNow?.inv?.glasscutter ?? "无"} 干扰器=${vNow?.inv?.jammer ?? "无"} 重进签收=${gmTouched ? "是" : "否"}`);
      });

      await test.step("S1 RN-1127-0430 已领奖后离开重返案点并尝试再次领取", async () => {
        if (skippedRows.includes(ROW_0430)) return;
        const stNow = await readVaultState(page);
        const pick = chooseRewardHeistSite(stNow);
        obs.rewardChoice = { ok: pick.ok === true, key: pick.key ?? null, siteId: pick.siteId ?? null, tool: pick.tool ?? null, rewardItem: pick.rewardItem ?? null, reasons: pick.reasons ?? [] };
        if (!pick.ok) {
          skipRow(testInfo, ROW_0430, "state", `egg/buletti 均非可重开初始态（state：阶段/冷却；${(pick.reasons ?? []).join(",")}）`);
          return;
        }
        const toolCount = Number(stNow?.inv?.[pick.tool] ?? 0);
        if (toolCount < 1) {
          skipRow(testInfo, ROW_0430, "inventory", `缺少 ${pick.tool}（inventory：背包 工具 库存=0）`);
          return;
        }
        let menuShot = false;
        let attShot = false;
        const attempt = await attemptHeistPlace(page, {
          siteId: pick.siteId, wantPhase: "attempt", testInfo, reason: `ROW-353-0430-${pick.key}-attempt`,
          hooks: {
            onReady: async () => { if (!menuShot && !page.isClosed()) { menuShot = true; await shot(page, testInfo, "01-reward-menu.png", `${pick.key} 奖励案点站定菜单（放置可用）`).catch(() => undefined); } },
            onPlaced: async () => { if (!attShot && !page.isClosed()) { attShot = true; await shot(page, testInfo, "02-reward-attempt.png", `${pick.key} 案点真实按 E 后进入作业阶段 attempt`).catch(() => undefined); } },
          },
        }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140) }));
        obs.attempt0430 = {
          siteKey: pick.key, siteId: pick.siteId, tool: pick.tool, rewardItem: pick.rewardItem,
          ok: attempt.ok, stage: attempt.stage ?? null, reason: attempt.reason ?? null, pressError: attempt.pressError ?? null,
          before: attempt.before ?? null, after: attempt.after ?? null, invBefore: attempt.invBefore ?? null, invAfter: attempt.invAfter ?? null,
          actionSeen: attempt.actionSeen ?? null, ms: attempt.ms ?? null,
        };
        if (!attempt.ok) {
          const kind = attempt.stage === "input" ? "input" : "state";
          addStep(testInfo, "S1 奖励案点放置作业", "failed", `案点=${pick.key} 阶段=${attempt.stage ?? "无"} 原因=${attempt.reason ?? "未知"}`);
          skipRow(testInfo, ROW_0430, kind, `奖励案点未进入 attempt（${attempt.stage ?? "?"}:${attempt.reason ?? "unknown"}）`);
          return;
        }
        const wait = await waitHeistPhase(page, pick.siteId, "ready", { timeoutMs: pick.attemptTimeoutMs, pollMs: 250 })
          .catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), state: null, trajectory: [], ms: 0 }));
        const readyReward = Number(wait.state?.inv?.[pick.rewardItem] ?? NaN);
        const readyBaseline = Number(baselines[pick.rewardItem] ?? 0);
        obs.wait0430 = {
          ok: wait.ok, reason: wait.reason ?? null, ms: wait.ms ?? null, trajectory: wait.trajectory ?? [],
          phase: wait.state?.sites?.[pick.key]?.phase ?? null, left: wait.state?.sites?.[pick.key]?.left ?? null,
          inv: wait.state?.inv ?? null, toasts: wait.state?.toasts ?? [],
          rewardItem: pick.rewardItem, readyReward: Number.isFinite(readyReward) ? readyReward : null,
          readyBaseline, readyDelta: Number.isFinite(readyReward) ? readyReward - readyBaseline : null,
        };
        if (!wait.ok) {
          const kind = /timeout|phase/.test(String(wait.reason ?? "")) ? "state" : "input";
          addStep(testInfo, "S1 等待奖励作业完成", "failed", `案点=${pick.key} 原因=${wait.reason ?? "未知"} 阶段=${obs.wait0430.phase ?? "无"} 轨迹采样=${obs.wait0430.trajectory.length}`);
          skipRow(testInfo, ROW_0430, kind, `奖励作业未达到 ready（${wait.reason ?? "unknown"}）`);
          return;
        }
        if (!page.isClosed()) await shot(page, testInfo, "03-reward-ready.png", `${pick.key} 作业完成 phase=ready（奖励尚未领取入包）`).catch(() => undefined);
        const claim = await claimHeistReward(page, { siteId: pick.siteId, rewardItem: pick.rewardItem, testInfo, reason: `ROW-353-0430-${pick.key}-claim` })
          .catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140), itemBefore: readyReward, itemAfter: readyReward }));
        obs.claim0430 = {
          ok: claim.ok, stage: claim.stage ?? null, reason: claim.reason ?? null, prep: claim.prep ?? null,
          actionSeen: claim.actionSeen ?? null, before: claim.before ?? null, after: claim.after ?? null,
          itemBefore: claim.itemBefore ?? null, itemAfter: claim.itemAfter ?? null, ms: claim.ms ?? null,
        };
        if (!claim.ok) {
          const kind = claim.stage === "input" ? "input" : "state";
          addStep(testInfo, "S1 真实领取奖励", "failed", `案点=${pick.key} 阶段=${claim.stage ?? "无"} 原因=${claim.reason ?? "未知"}`);
          skipRow(testInfo, ROW_0430, kind, `奖励领取未完成（${claim.stage ?? "?"}:${claim.reason ?? "unknown"}）`);
          return;
        }
        if (!page.isClosed()) await shot(page, testInfo, "04-reward-claimed.png", `${pick.key} 真实按 E 领取后 phase=done、${pick.rewardItem} +1`).catch(() => undefined);
        const recheck = await recheckClaimedHeistSite(page, {
          siteId: pick.siteId, rewardItem: pick.rewardItem, minDist: 6.5, afterPressWaitMs: 1_300, testInfo, reason: "ROW-353-0430",
          hooks: {
            onLeft: async () => { if (!page.isClosed()) await shot(page, testInfo, "05-claimed-left.png", `领取后离开 ${pick.key} 案点交互距离（等待后准备返回）`).catch(() => undefined); },
            onReturned: async () => { if (!page.isClosed()) await shot(page, testInfo, "06-claimed-returned.png", `返回 ${pick.key} 案点：已领取状态与菜单（wait blocked 已被攻破）`).catch(() => undefined); },
            onAfterPress: async () => { if (!page.isClosed()) await shot(page, testInfo, "07-claimed-reinteract.png", "已领取案点再次按 E 后阶段/奖励未重复变化").catch(() => undefined); },
          },
        }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140), reinteract: null }));
        obs.recheck0430 = recheck;
        if (!recheck.ok) {
          const kind = recheck.stage === "input" ? "input" : "state";
          addStep(testInfo, "S1 领奖后离开重返案点", "failed", `案点=${pick.key} 阶段=${recheck.stage ?? "无"} 原因=${recheck.reason ?? "未知"}`);
          skipRow(testInfo, ROW_0430, kind, `领取后离开返回案点失败（${recheck.stage ?? "?"}:${recheck.reason ?? "unknown"}）`);
          return;
        }
        summary.rows[ROW_0430] = {
          status: "executed",
          site: { key: pick.key, siteId: pick.siteId, tool: pick.tool, rewardItem: pick.rewardItem },
          attempt: { phase: obs.attempt0430?.after?.site?.phase ?? null, left: obs.attempt0430?.after?.site?.left ?? null, invBefore: obs.attempt0430?.invBefore ?? null, invAfter: obs.attempt0430?.invAfter ?? null },
          ready: { ok: wait.ok, ms: wait.ms ?? null, phase: obs.wait0430.phase, readyReward: obs.wait0430.readyReward, readyBaseline: obs.wait0430.readyBaseline, readyDelta: obs.wait0430.readyDelta, trajectory: wait.trajectory ?? [] },
          claim: { ok: claim.ok, phase: obs.claim0430?.after?.phase ?? null, itemBefore: obs.claim0430?.itemBefore ?? null, itemAfter: obs.claim0430?.itemAfter ?? null, actionSeen: obs.claim0430?.actionSeen ?? null, reason: claim.reason ?? null, ms: obs.claim0430?.ms ?? null },
          leaveReturn: {
            ok: recheck.ok, returned: recheck.returned === true,
            before: recheck.before ?? null, mid: recheck.mid ?? null, after: recheck.after ?? null,
            menu: recheck.menu ?? null, takeOption: recheck.takeOption ?? null, waitOption: recheck.waitOption ?? null,
            reinteract: recheck.reinteract ?? null,
          },
          note: summary.legacyCsvDiff.claimedRecheck,
        };
        addStep(testInfo, "S1 已领奖后重返案点检查", "passed",
          `案点=${pick.key} 工具=${pick.tool} 放置阶段=${obs.attempt0430?.after?.site?.phase ?? "无"} 工具=${obs.attempt0430?.invBefore ?? "无"}→${obs.attempt0430?.invAfter ?? "无"} 作业完成=${obs.wait0430.phase ?? "无"} 未领奖励=${obs.wait0430.readyReward ?? "无"}(基线${obs.wait0430.readyBaseline ?? "无"}) 领取后阶段=${obs.claim0430?.after?.phase ?? "无"} 奖励=${obs.claim0430?.itemBefore ?? "无"}→${obs.claim0430?.itemAfter ?? "无"} 返回阶段=${recheck.after?.phase ?? "无"} 菜单等待项=${recheck.waitOption?.blocked ?? "无"} 拿取项=${recheck.takeOption ? (recheck.takeOption.blocked ? "阻塞" : "可用") : "无"} 再按E阶段=${recheck.reinteract?.phaseAfterPress ?? "无"} 奖励=${recheck.reinteract?.rewardBefore ?? "无"}→${recheck.reinteract?.rewardAfter ?? "无"}`);
        saveResult(testInfo);
      });

      await test.step("S2 RN-1127-0431 迈阿密五劫案交互点抽测", async () => {
        if (skippedRows.includes(ROW_0431)) return;
        if (!(await refillFiveTools())) {
          skipRow(testInfo, ROW_0431, "inventory", `0431 采样前 GM 补齐后五工具仍未全部≥1（inventory：背包 工具 库存 ${JSON.stringify(obs.toolsRefill?.after ?? {})}）`);
          return;
        }
        const stPre = await readVaultState(page);
        const toolsNow = {};
        let toolsReady = true;
        for (const tool of FIVE_HEIST_TOOLS) {
          const n = Number(stPre?.inv?.[tool] ?? 0);
          toolsNow[tool] = n;
          if (n < 1) toolsReady = false;
        }
        if (!toolsReady) {
          skipRow(testInfo, ROW_0431, "inventory", `GM 补齐后五工具未全部≥1（inventory：背包 工具 库存 ${JSON.stringify(toolsNow)}）`);
          return;
        }
        const siteShots = {
          bank: ["08-bank-menu.png", "银行金库案点阶段/菜单表现"],
          gold: ["09-gold-menu.png", "黄金金库案点阶段表现（外库锁闭房内时只读菜单模型）"],
          armory: ["10-armory-menu.png", "警署军械库案点阶段/菜单表现"],
          egg: ["11-egg-menu.png", "BIG EGG #53 展台案点阶段/菜单表现"],
          buletti: ["12-buletti-menu.png", "BULETTI 展台案点阶段/菜单表现"],
        };
        let probe = null;
        try {
          probe = await probeFiveHeistSites(page, {
            hooks: {
              onSiteDone: async ({ key }) => {
                const s = siteShots[key];
                if (s && !page.isClosed()) await shot(page, testInfo, s[0], s[1]).catch(() => undefined);
              },
            },
          });
        } catch (e) {
          probe = { ok: false, reason: String(e?.message ?? e).slice(0, 140), sites: {}, foundCount: 0, menuOkCount: 0, toolsReady: true };
        }
        const sampling = summarizeFiveSiteSampling(probe);
        obs.probe0431 = sampling;
        if (!probe?.ok || sampling.foundCount < 5 || sampling.menuOkCount < 5) {
          const kind = !probe?.ok || sampling.foundCount < 5 ? "state" : "input";
          addStep(testInfo, "S2 五站点抽测", "failed", `found=${sampling.foundCount}/5 menuOk=${sampling.menuOkCount}/5 原因=${probe?.reason ?? "menu-model-unavailable"}`);
          skipRow(testInfo, ROW_0431, kind, `五交互点/菜单读取不全（${kind}：found=${sampling.foundCount} menuOk=${sampling.menuOkCount}；${probe?.reason ?? "menu-model-unavailable"}）`);
          return;
        }
        const cand = pickStageCandidate(sampling);
        let stage = {
          attempted: false, executed: false, ok: false, skippedReason: cand.reason ?? null,
          candidate: cand, targetPhase: cand.targetPhase ?? null, siteKey: cand.key ?? null, siteId: cand.siteId ?? null,
        };
        if (cand.ok) {
          stage.attempted = true;
          let beforeShot = false;
          let afterShot = false;
          const attemptStage = await attemptHeistPlace(page, {
            siteId: cand.siteId, wantPhase: cand.targetPhase, testInfo, reason: `ROW-353-0431-${cand.key}-stage`,
            hooks: {
              onReady: async () => { if (!beforeShot && !page.isClosed()) { beforeShot = true; await shot(page, testInfo, "13-stage-before.png", `0431 可达阶段执行前：${cand.key} 案点菜单（place 可用）`).catch(() => undefined); } },
              onPlaced: async () => { if (!afterShot && !page.isClosed()) { afterShot = true; await shot(page, testInfo, "14-stage-after.png", `0431 可达阶段已开始：${cand.key} phase=${cand.targetPhase}`).catch(() => undefined); } },
            },
          }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140) }));
          stage = {
            ...stage,
            ok: attemptStage.ok === true, executed: attemptStage.ok === true,
            stage: attemptStage.stage ?? null, reason: attemptStage.reason ?? null,
            afterPhase: attemptStage.after?.site?.phase ?? null, afterLeft: attemptStage.after?.site?.left ?? null,
            invBefore: attemptStage.invBefore ?? null, invAfter: attemptStage.invAfter ?? null,
            actionSeen: attemptStage.actionSeen ?? null, ms: attemptStage.ms ?? null,
            before: attemptStage.before ?? null, after: attemptStage.after ?? null,
          };
          if (!attemptStage.ok) {
            addStep(testInfo, "S2 0431 可达阶段执行", "failed", `候选=${cand.key} 目标阶段=${cand.targetPhase} 实际阶段=${stage.afterPhase ?? "无"} 原因=${stage.reason ?? "未知"}`);
            skipRow(testInfo, ROW_0431, attemptStage.stage === "input" ? "input" : "state", `0431 可达阶段放置未达到目标阶段（${attemptStage.stage ?? "?"}:${attemptStage.reason ?? "unknown"}）`);
            return;
          }
        } else {
          if (!page.isClosed()) await shot(page, testInfo, "13-stage-before.png", "0431 五站点均无可执行放置阶段（记录当前现场）").catch(() => undefined);
          const stEnd = await readVaultState(page);
          stage.finalLocId = stEnd?.locId ?? null;
          if (!page.isClosed()) await shot(page, testInfo, "14-stage-after.png", "0431 五站点抽测结束（未执行放置；记录最终阶段状态）").catch(() => undefined);
        }
        obs.stage0431 = stage;
        summary.rows[ROW_0431] = {
          status: "executed",
          entry: { locId: sampling.locId, mode: obs.envMode?.mode ?? null, remote: obs.envMode?.remote === true, hosted: obs.envMode?.hosted === true },
          tools: toolsNow, toolsReady: sampling.toolsReady,
          sampling, stage,
          pendingAcceptance: true, acceptanceLabel: "待验收", miamiSampling: true, separateFromLootyBay: true,
          lootyBayResult: "not-sampled-in-this-row（卢蒂湾在线不可达，见 RN-1127-0433/ROW-354 与 legacyCsvDiff）",
          note: summary.legacyCsvDiff.fiveSites,
        };
        addStep(testInfo, "S2 迈阿密五劫案交互点抽测", "passed",
          `五站点=${sampling.foundCount}/5 菜单=${sampling.menuOkCount}/5 站定=${sampling.standOkCount}/5 可放置=${sampling.placeReadyCount} 阶段执行=${stage.attempted ? (stage.ok ? `${stage.siteKey}→${stage.targetPhase}（阶段=${stage.afterPhase ?? "无"}）` : `失败:${stage.reason ?? "未知"}`) : "无候选（记录各点阻塞/阶段）"} 迈阿密结果=待验收且与卢蒂湾分开`);
        saveResult(testInfo);
      });

      await test.step("S3 RN-1127-0432 棕榈湾银行金库流程（在线入口不可达）", async () => {
        if (skippedRows.includes(ROW_0432)) return;
        const envNow = await readOnlineEnvMode(page);
        const stNow = await readVaultState(page);
        obs.palmBay0432 = {
          env: envNow,
          locId: stNow?.locId ?? null,
          demoEntryReachable: false,
          entryQuery: "?robberyDemo=1",
          entryMode: "demo",
          hostHome: "robbery",
          roomId: "bank-demo",
          demoRules: {
            bank: { item: "drill", castSec: 5, attemptSec: 120, door: "bank_vault_door", attemptFeed: "银行金库正在被钻开！", doneFeed: "银行金库已被钻开！" },
            gold: { item: "idcard_bank", castSec: 30, attemptSec: 0, needs: "bank_vault_door", door: "gold_vault_door" },
            rearmH: 10, reset: { bankSec: 240, normalSec: 180, prolongSec: 120, maxProlongs: 2 },
          },
          sourceRefs: [
            "game/src/core/data/scenePools.ts:5 主城统一路由 miami（历史 lootybay / palm-bay 已下线/更名）",
            "game/src/main.ts:299-305 isDemo=query.get(\"robberyDemo\")===\"1\" → mode=demo",
            "game/src/net/host.ts:1399,1424,2283-2284 home===\"robbery\" → wireHostedRobbery/enterHostedRobbery",
            "game/src/core/data/robberyDemoRules.ts:1-33 ROBBERY_DEMO_VAULTS/ROBBERY_DEMO_RESET/ROBBERY_DEMO_REARM_H",
            "game/src/platform/robberyDemoNavigation.ts:1-5 仅维护 ?robberyDemo=1 查询参数",
          ],
          legacy: summary.legacyCsvDiff.palmBay,
        };
        const reason = "棕榈湾银行演示仅 ?robberyDemo=1（mode=demo/home=robbery 专用 bank-demo 托管房）非在线真实玩家入口；主城统一路由 miami（scenePools.ts:5 历史 palm-bay 已下线/更名），门禁/场景不可达（state：身份/门禁/场景/菜单）→ 不 URL/GM 强切演示、不伪称覆盖";
        skipRow(testInfo, ROW_0432, "state", reason);
        summary.rows[ROW_0432] = { status: "skipped", kind: "state", reason, observed: obs.palmBay0432, note: summary.legacyCsvDiff.palmBay };
        addStep(testInfo, "S3 棕榈湾银行金库流程", "skipped", `在线 locId=${envNow?.locId ?? "无"} 模式=${envNow?.mode ?? "无"}；棕榈湾演示仅演示查询参数入口（?robberyDemo=1），真实在线入口不可达；冻结规则已记录（bank cast5/attempt120/door=bank_vault_door；gold cast30/needs=bank_vault_door；rearmH=10）`);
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
        for (const tool of FIVE_HEIST_TOOLS) {
          const base = Number(baselines[tool] ?? 0);
          const c = await gmCleanupItemToBaseline(page, tool, base, { timeoutMs: 45_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
          cleanups.push({ item: tool, baseline: base, ok: c.ok === true, after: c.after ?? null, reason: c.reason ?? null, actions: c.actions ?? [] });
          summary.gm.push({ action: `gmCleanupItemToBaseline(${tool},${base})`, ok: c.ok === true, after: c.after ?? null, reason: c.reason ?? null });
        }
        obs.cleanup = {
          items: cleanups,
          rewardItems: {
            imperial_gold_crown: await readInvCount(page, "imperial_gold_crown").catch(() => null),
            buletti_soltempra: await readInvCount(page, "buletti_soltempra").catch(() => null),
          },
        };
        if (!page.isClosed()) await shot(page, testInfo, "15-restored.png", "收尾：恢复身份/锁血/五工具基线后（保留真实奖励物）").catch((e) => log("收尾截图失败", String(e?.message ?? e).slice(0, 120)));
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (earlySkipReasons.length) {
      throw new Error( `data-precondition: ${earlySkipReasons.join("；")}`);
    }
    const otherSkipped = skippedRows.filter((id) => id !== ROW_0432);
    if (otherSkipped.length) {
      throw new Error( `data-precondition: ${otherSkipped.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图=${shots.length} 张，异常=${badShots.length} 张；GM 动作=${summary.gm.length} 条；跳过行=${skippedRows.join("/") || "无"}`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    const stageOk = obs.stage0431?.attempted
      ? (obs.stage0431?.ok === true && obs.stage0431?.afterPhase === obs.stage0431?.targetPhase)
      : (obs.stage0431?.executed === false && Boolean(obs.stage0431?.skippedReason));
    const reinteractRewardDelta = Number(obs.recheck0430?.reinteract?.rewardDelta ?? -1);
    const reinteractAction = obs.recheck0430?.reinteract?.actionSeen ?? null;
    const reinteractTakeStarted = Boolean(reinteractAction && /take|collect/i.test(String(reinteractAction.kind ?? "")));

    // ── 硬断言（0430/0431 真实执行数据 + 0432 固定 state skip 记录）──
    expect(obs.mask?.identity ?? null, "前置应戴面具成为红名（identity=criminal）").toBe("criminal"); // A1
    expect(obs.mask?.masked === true, "前置应已戴面具（masked=true）").toBe(true); // A2
    expect(obs.envMode?.locId ?? null, "在线真实入口场景应为迈阿密海滨特区（roam）").toBe("roam"); // A3
    expect(obs.attempt0430?.after?.site?.phase ?? null, "0430 奖励案点放置后应进入作业阶段（phase=attempt）").toBe("attempt"); // A4
    expect(Number(obs.attempt0430?.invBefore ?? -1) - Number(obs.attempt0430?.invAfter ?? -1), "0430 放置应消耗 1 件对应工具").toBe(1); // A5
    expect(obs.wait0430?.ok === true && obs.wait0430?.phase === "ready", "0430 奖励作业应真实完成进入 phase=ready（未领取）").toBe(true); // A6
    expect(Number(obs.wait0430?.readyDelta ?? -99), "0430 ready 未领取时奖励物品数量应仍等于基线（未提前入包）").toBe(0); // A7
    expect(obs.claim0430?.ok === true && obs.claim0430?.after?.phase === "done", "0430 真实拿取后案点阶段应为 done").toBe(true); // A8
    expect(Number(obs.claim0430?.itemAfter ?? -1) - Number(obs.claim0430?.itemBefore ?? -1), "0430 真实拿取后奖励物品应 +1").toBe(1); // A9
    expect(obs.recheck0430?.ok === true && obs.recheck0430?.returned === true, "0430 领取后离开交互距离应能重新返回案点（dist≤半径+0.8）").toBe(true); // A10
    expect(obs.recheck0430?.after?.phase ?? null, "0430 返回案点后已领取状态应保持 phase=done").toBe("done"); // A11
    expect(String(obs.recheck0430?.waitOption?.blocked ?? ""), "0430 返回案点菜单等待项应阻塞为已被攻破（NOTICE.alreadyBreached）").toMatch(/已被攻破/); // A12
    expect(Boolean(!obs.recheck0430?.takeOption || obs.recheck0430?.takeOption?.blocked), "0430 返回案点后不应出现可用「拿取」(take) 选项").toBe(true); // A13
    expect(obs.recheck0430?.reinteract?.phaseAfterPress ?? null, "0430 再次按 E 后案点阶段应仍为 done").toBe("done"); // A14
    expect(reinteractRewardDelta, "0430 再次按 E 后奖励物品数量不应增加（delta=0）").toBe(0); // A15
    expect(reinteractTakeStarted, "0430 再次按 E 不应启动 take/collect 读条动作").toBe(false); // A16
    expect(Number(obs.probe0431?.foundCount ?? -1), "0431 应逐项读取迈阿密五个劫案交互点（foundCount=5）").toBe(5); // A17
    expect(Number(obs.probe0431?.menuOkCount ?? -1), "0431 五个劫案交互点菜单模型应全部读取成功（menuOkCount=5）").toBe(5); // A18
    expect(obs.probe0431?.toolsReady === true, "0431 采样时五把工具/卡应均已持有（toolsReady=true）").toBe(true); // A19
    expect(stageOk, "0431 可达阶段执行应满足：有候选→阶段达到目标；无候选→记录 skippedReason 且未执行").toBe(true); // A20
    expect(summary.rows?.[ROW_0431]?.status === "executed" && summary.rows?.[ROW_0431]?.pendingAcceptance === true && summary.rows?.[ROW_0431]?.separateFromLootyBay === true, "0431 行应为 executed 且迈阿密结果独立记录/标注待验收/与卢蒂湾分开").toBe(true); // A21
    expect(obs.palmBay0432?.demoEntryReachable === false && (obs.palmBay0432?.sourceRefs?.length ?? 0) > 0 && obs.palmBay0432?.env?.locId === "roam", "0432 应记录棕榈湾 demo-only 入口不可达与源码事实且在线场景为 roam").toBe(true); // A22
    expect(summary.rows?.[ROW_0432]?.status ?? null, "0432 棕榈湾演示不可达应记 skipped 而非 executed").toBe("skipped"); // A23
    expect(summary.rows?.[ROW_0430]?.status ?? null, "RN-1127-0430 行状态应为 executed").toBe("executed"); // A24
    expect(summary.rows?.[ROW_0431]?.status ?? null, "RN-1127-0431 行状态应为 executed").toBe("executed"); // A25
    expect(skippedRows, "skippedRows 应仅包含 RN-1127-0432（棕榈湾演示入口不可达）").toEqual([ROW_0432]); // A26
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A27
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致（17 张）").toEqual(SHOT_NAMES); // A28

    addStep(testInfo, "Z 0432 行级 state skip 事实记录", "passed",
      `在线真实入口=${obs.envMode?.locId ?? "无"}；棕榈湾演示仅 ?robberyDemo=1（mode=demo/home=robbery 专用 bank-demo 托管房）非在线主城入口（scenePools.ts:5 主城统一路由 miami）；0432 按源码事实记最小化行级 state skip，0430/0431 已真实执行且截图齐全（不伪称覆盖）`);
  });
});
