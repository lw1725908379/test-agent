/**
 * ROW-348 RN-1127-0415~0417｜持身份卡进入黄金库阶段 / 黄金库开启后可搜刮 / 未完成外库阶段时尝试黄金库
 * 一句话目的：在迈阿密海滨特区（roam）真实走完银行黄金库链：①外库未开时只读黄金库菜单 blocked + 靠近锁库门被挡（0417，不 TP 穿锁门）；
 * ②产品路径开启外库后持 idcard_bank 在黄金库终端使用身份卡使黄金库阶段推进 open 并拿取 1 根金条（0415）；
 * ③进入黄金内库对金条托盘真实按 E 搜刮 2 步，核对揭示数（pile left 减量）与入包数（背包 gold_bar 增量）一致（0416）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(roam,{force:true,ensureOnFoot:true})（失败 → scene skip）；closeIntro；ensureInput；closePanels；
 *            beginGodGuard → ensureCriminal（失败 state skip）；基线 drill/idcard_bank；readVaultState 分类初始态
 *            （freshIdle / 外库已开 / 黄金库已开 / 外库 attempt；否则 state skip，不可 GM 复位）
 *      动作：截 00-env.png、00b-masked.png
 *      结果：summary.observed.baseline/vault0/mode
 *   S0.5 物品 setup（先于任何开库动作，避免 GM 签收重进破坏既有阶段）
 *      动作：按分支 gmEnsureItemCount("idcard_bank",1)（0417/0415 需要）与 "drill"（外库未开时需要）；
 *            如 pending_inbox 重进城市则 closeIntro/ensureInput/closePanels/ensureCriminal 并重读 vault 态；失败 → inventory skip
 *      结果：summary.gm 记录；obs.setupInv
 *   S1 RN-1127-0417 未完成外库阶段时尝试黄金库
 *      前置：外库尚未开启（bank/gold idle、双门未锁开）
 *      动作：probeGoldBeforeOuter：readVaultMenu(heist_gold,{atTarget:true})（持 idcard 时 blocked=需要先攻破外层金库）→
 *            站到银行案点合法近位（截 01-gold-attempt-before.png）→ 面向黄金库方向真实按 W 靠近锁闭外库门 → 读 toasts/zone/dist/阶段 →
 *            截 02-gold-blocked-after.png
 *      断言：option place blocked 非空；bank/gold phase 仍 idle；bank_vault_door.unlocked=false；玩家未进入 bank_vault_room（外库阶段未被跳过）
 *      结果：行 0417 executed（初始非外库未开时 state skip）
 *   S2 RN-1127-0415 持身份卡进入黄金库阶段并拿取奖励
 *      前置：黄金库尚未开启（gold phase=idle）
 *      动作：若外库未开：attemptBankDrill（prepareBankSite place 可用→真实按 E，截 03-bank-attempt.png）→ waitBankOuterOpen（≤170s，心跳轨迹）→
 *            截 04-outer-open.png；若外库已开直接进入黄金库步骤；站到 heist_gold（place 可用）→ 截 05-gold-menu.png →
 *            真实按 E → 轮询 gold phase=open 且 gold_vault_door 解锁/打开 → 截 06-gold-open.png；
 *            prepareGoldPileStand 站到金条托盘 → 真实按 E 拿取 1 步（lootGoldPileOnce）→ 截 07-reward-taken.png
 *      断言：外库已开（bank phase=open & bank_vault_door unlocked）；黄金库阶段 open & gold_vault_door unlocked/open；idcard_bank 消耗 1；
 *            奖励 gold_bar 入包 +1 与托盘 left -1 一致
 *      结果：行 0415 executed（初始黄金库已开则 state skip；外库/站位失败按 state/input/inventory skip）
 *   S3 RN-1127-0416 黄金库开启后可搜刮并核对背包
 *      前置：黄金库已开启（0415 或持久态）
 *      动作：prepareGoldPileStand 站到可用金条托盘（须在 bank_gold_room 内）→ 截 08-gold-room-before.png →
 *            lootGoldPileOnce ×2（每步真实按 E，记录 action/揭示/入包）→ readGoldLootSnapshot → 截 09-gold-room-looted.png
 *      断言：玩家区域=bank_gold_room；2 步均成功；Σ背包 gold_bar 增量 === Σ揭示数（pile left 减量）=== 2；无多给/丢失
 *      结果：行 0416 executed；无可用托盘 → inventory skip；站位/动作失败 → input skip
 *   Z 收尾（finally 必跑）
 *      动作：closeLootIfOpen/closePanels → restoreIdentity(identityBefore) → restoreGodGuard → gmCleanupItemToBaseline(drill, idcard_bank)；
 *            截 10-restored.png；attach steps + result.json 增量
 *      断言：身份/锁血恢复、物品基线与记录一致；badShots=[]；skippedRows=[]；三行 status=executed
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(roam) 失败/场景未就绪（场景）
 *   - state：红名无法建立；初始 vault 非可识别/可重开态（前次消耗/冷却/门开且不可 GM 复位）；初始外库已开导致 0417 不可执行；
 *            初始黄金库已开导致 0415 阶段推进动作不适用；外库未能开启（钻机被中止/超时）；黄金库未开启导致 0416 不可进入
 *   - inventory：GM 补齐 drill/idcard_bank 失败或未落袋；黄金库内无可用金条托盘（left=0/empty/冷却）
 *   - input：ensureInput 失败；站到 heist_bank/heist_gold/金条托盘无合法站位或菜单未就绪；按 E 未启动读条/搜刮动作
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、00b-masked.png、01-gold-attempt-before.png、02-gold-blocked-after.png、03-bank-attempt.png、04-outer-open.png、
 *   05-gold-menu.png、06-gold-open.png、07-reward-taken.png、08-gold-room-before.png、09-gold-room-looted.png、10-restored.png
 *
 * 断言顺序：S0/S0.5 前置 skip → S1 未开外库尝试黄金库（oracle/站位失败 skip）→ S2 外库/黄金库/奖励（失败按 state/input/inventory skip）→
 *           S3 黄金库内搜刮（无托盘 inventory skip）→ finally 收尾/截图 → skippedRows 非空则 data-precondition skip → 证据完整性 → A1–A23。
 * 预期耗时：约 4–9 分钟（roam init 60–120s；0417 10–20s；GM 签收 10–40s；外库产品开启 120s；黄金库 10s；金条搜刮 5–10s；收尾 20s；test.setTimeout 1200s）。
 * 资源预算：红名非 HP 用例（beginGodGuard/restoreGodGuard + restoreIdentity）；GM 仅按分支补物品到下限（gmEnsureItemCount idcard_bank/drill）并按基线回收；黄金库阶段/开库奖励为产品一次性状态（不可回滚）；无 GM 资金；不改 lane/账号/共享房。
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
import { gmEnsureItemCount, gmCleanupItemToBaseline } from "../flows/gm.mjs";
import { readInvCount } from "../flows/loot-state.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  readVaultState, isVaultFreshIdle, attemptBankDrill, waitBankOuterOpen, useGoldCard,
  probeGoldBeforeOuter, prepareGoldPileStand, lootGoldPileOnce, readGoldLootSnapshot,
} from "../flows/g6-dev-g6-08.mjs";

const CASE_ID = "ROW-348";
const ROW_0415 = "RN-1127-0415";
const ROW_0416 = "RN-1127-0416";
const ROW_0417 = "RN-1127-0417";
const ROWS = [ROW_0415, ROW_0416, ROW_0417];
const SHOT_NAMES = [
  "00-env.png", "00b-masked.png", "01-gold-attempt-before.png", "02-gold-blocked-after.png",
  "03-bank-attempt.png", "04-outer-open.png", "05-gold-menu.png", "06-gold-open.png",
  "07-reward-taken.png", "08-gold-room-before.png", "09-gold-room-looted.png", "10-restored.png",
];
const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-G6-08", rows: {}, observed: {}, gm: [],
  legacyCsvDiff: {
    goldTerminal: "黄金库终端 heist_gold（x=314.13,z=709.77）位于外库房间 bank_vault_room 内，外库门（lock vault_bank）未开时步行不可达；0417 记录可达最近点（银行厅）、玩家未进内库、黄金库终端权威菜单 blocked（heists.ts:242-262）与阶段仍 idle，不 TP 穿锁门。",
    goldReward: "黄金库终端无 take 奖励（def.reward 未配置，complete 后 phase=open）；实际奖励为黄金内库金条托盘 city_pile（b83_bankgold_g1..g7，data.pile=bank_gold_4，固定 3 步×1 gold_bar，heists.ts:283-305,940-1045），以托盘 data.left 减量=揭示数、背包 gold_bar 增量=入包数核对守恒。",
    reset: "源码 buildingReset.ts 普通楼栋重置对大劫案楼 bank 跳过 city_heist 机关；外库/黄金库开启与 10h 冷却仅能靠离城清缴/周期重置，无 GM 复位；本 spec 初始非可识别态直接 state skip。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: ROWS,
      name: "RN-1127-0415~0417｜持身份卡进入黄金库阶段 / 黄金库开启后可搜刮 / 未完成外库阶段时尝试黄金库",
      module: "基地经营与黑市劫案", wi: "DEV-G6-08",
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

test.describe("ROW-348｜黄金库身份卡阶段/搜刮/未开外库阻挡", () => {
  test("RN-1127-0415~0417｜持身份卡进入黄金库阶段 / 黄金库开启后可搜刮 / 未完成外库阶段时尝试黄金库", async ({ game }, testInfo) => {
    test.setTimeout(1_200_000);
    const { page } = game;
    saveResult(testInfo);
    const obs = {
      init: null, identityBefore: null, godGuard: null, mask: null, baseline: null, vault0: null, mode: null,
      setupInv: null, gm: [], beforeOuter: null, outer: null, gold: null, reward: null, loot: null,
      identityRestore: null, godGuardRestore: null, cleanup: null,
    };
    summary.observed = obs;
    let godGuard = null;
    let identityBefore = null;
    let baselines = { drill: 0, idcard_bank: 0 };
    let gmFailed = { drill: false, idcard_bank: false };

    const classify = (v) => {
      const fresh = isVaultFreshIdle(v);
      const bankOpen = Boolean(v?.sites?.bank?.phase === "open" && v?.doors?.bank?.unlocked === true);
      const goldOpen = Boolean(v?.sites?.gold?.phase === "open" && v?.doors?.gold?.unlocked === true);
      const bankAttempt = v?.sites?.bank?.phase === "attempt";
      return { fresh: fresh.ok, freshReasons: fresh.reasons ?? [], bankOpen, goldOpen, bankAttempt };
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
        const maskWait = await pollUntil(() => readMaskState(page), (s) => Boolean(s && s.identity === "criminal" && s.masked === true), { timeoutMs: 10_000, pollMs: 250, label: "ROW-348-mask", log: false });
        const maskState = maskWait.value ?? (await readMaskState(page));
        obs.mask = { ok: Boolean(crim.ok && maskState?.identity === "criminal" && maskState?.masked === true), method: crim.method ?? null, identity: maskState?.identity ?? null, masked: maskState?.masked === true, reason: crim.reason ?? null };
        if (!obs.mask.ok) {
          skipAll(testInfo, "state", `红名身份无法建立（identity=${obs.mask.identity ?? "无"} masked=${obs.mask.masked}）`);
          return;
        }
        baselines = {
          drill: Number(await readInvCount(page, "drill")) || 0,
          idcard_bank: Number(await readInvCount(page, "idcard_bank")) || 0,
        };
        obs.baseline = baselines;
        const v0 = await readVaultState(page);
        obs.vault0 = { ok: v0?.ok, bank: v0?.sites?.bank ?? null, gold: v0?.sites?.gold ?? null, doors: v0?.doors ?? null, cooldown: v0?.cooldown ?? null };
        const mode0 = classify(v0);
        obs.mode = mode0;
        await shot(page, testInfo, "00-env.png", "迈阿密城内银行黄金库前置场景");
        await shot(page, testInfo, "00b-masked.png", "红名劫匪与锁血守卫就绪");
        addStep(testInfo, "S0 场景/红名/银行状态前置", "passed",
          `场景=${obs.init.how ?? "无"} 身份=${obs.mask.identity ?? "无"} 面具=${obs.mask.masked ? "是" : "否"} 方法=${obs.mask.method ?? "无"} 基线钻机=${baselines.drill} 身份卡=${baselines.idcard_bank} 银行阶段=${v0?.sites?.bank?.phase ?? "无"} 黄金库阶段=${v0?.sites?.gold?.phase ?? "无"} 外库门解锁=${v0?.doors?.bank?.unlocked ? "是" : "否"} 黄金库门解锁=${v0?.doors?.gold?.unlocked ? "是" : "否"} 可重开=${mode0.fresh ? "是" : "否"} 外库已开=${mode0.bankOpen ? "是" : "否"} 黄金库已开=${mode0.goldOpen ? "是" : "否"}`);
        if (!(mode0.fresh || mode0.bankOpen || mode0.bankAttempt || mode0.goldOpen)) {
          skipAll(testInfo, "state", `银行/黄金库非可识别初始态（${(mode0.freshReasons ?? []).join(",")}；前次消耗/冷却不可 GM 复位）`);
        }
      });

      await test.step("S0.5 按分支补齐身份卡/钻机（GM 仅 setup，先于开库动作）", async () => {
        if (skippedRows.length >= ROWS.length) return;
        const v0 = await readVaultState(page);
        const mode = obs.mode ?? classify(v0);
        obs.mode = mode;
        const needIdcard = Boolean(mode.fresh || mode.bankOpen || mode.bankAttempt);
        const needDrill = Boolean(mode.fresh);
        let reentered = false;
        const ensureOne = async (item, needed) => {
          if (!needed || baselines[item] >= 1) return { ok: true, skipped: true };
          const g = await gmEnsureItemCount(page, item, 1).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
          summary.gm.push({ action: `gmEnsureItemCount(${item},1)`, ok: g.ok === true, before: g.before ?? null, after: g.after ?? null, phase: g.phase ?? null, reason: g.reason ?? null });
          obs.gm.push({ item, ok: g.ok === true, before: g.before ?? null, after: g.after ?? null, phase: g.phase ?? null });
          if (/reenter|claimed/.test(String(g.phase ?? ""))) reentered = true;
          if (!g.ok) gmFailed[item] = true;
          return g;
        };
        if (needIdcard) await ensureOne("idcard_bank", true);
        if (needDrill) await ensureOne("drill", true);
        if (reentered) {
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
        const modeNow = classify(vNow);
        obs.mode = modeNow;
        obs.setupInv = { ok: Boolean(vNow?.ok), drill: vNow?.inv?.drill ?? null, idcard_bank: vNow?.inv?.idcard_bank ?? null, reentered, mode: modeNow };
        if (!vNow?.ok || vNow?.locId !== "roam" || !(modeNow.fresh || modeNow.bankOpen || modeNow.bankAttempt || modeNow.goldOpen)) {
          skipAll(testInfo, "scene", `物品补齐后场景/银行态异常（locId=${vNow?.locId ?? "无"}）`);
          return;
        }
        // GM 失败按行分层标记
        if (gmFailed.idcard_bank) {
          if (modeNow.fresh || modeNow.bankOpen || modeNow.bankAttempt) {
            skipRow(testInfo, ROW_0417, "inventory", "GM 补齐黄金库身份卡失败或未落袋（inventory：idcard_bank 工具库存）");
            skipRow(testInfo, ROW_0415, "inventory", "GM 补齐黄金库身份卡失败或未落袋（inventory：idcard_bank 工具库存）");
            skipRow(testInfo, ROW_0416, "state", "黄金库未能推进开启（缺少身份卡前置，state：前置未满足）");
          }
        }
        if (gmFailed.drill && modeNow.fresh) {
          skipRow(testInfo, ROW_0415, "inventory", "GM 补齐钻机失败或未落袋（inventory：drill 工具库存，外库无法开启）");
          skipRow(testInfo, ROW_0416, "state", "外库/黄金库未能开启（钻孔道具缺失，state：前置未满足）");
        }
        addStep(testInfo, "S0.5 道具补齐", "passed",
          `钻机=${obs.setupInv.drill ?? "无"} 身份卡=${obs.setupInv.idcard_bank ?? "无"} 基线=钻机${baselines.drill}/身份卡${baselines.idcard_bank} 是否重进签收=${reentered ? "是" : "否"} 外库阶段=${vNow?.sites?.bank?.phase ?? "无"} 黄金库阶段=${vNow?.sites?.gold?.phase ?? "无"}`);
      });

      await test.step("S1 RN-1127-0417 未完成外库阶段时尝试黄金库", async () => {
        if (skippedRows.includes(ROW_0417)) return;
        const mode = obs.mode ?? {};
        if (!mode.fresh) {
          skipRow(testInfo, ROW_0417, "state", `初始外库/黄金库已推进（bankOpen=${mode.bankOpen} goldOpen=${mode.goldOpen} bankAttempt=${mode.bankAttempt}），无法构造“银行外库尚未开启”前置`);
          return;
        }
        let beforeShot = false;
        const probe = await probeGoldBeforeOuter(page, {
          testInfo, reason: "ROW-348-gold-before-outer",
          hooks: {
            onReady: async () => {
              if (!beforeShot && !page.isClosed()) { beforeShot = true; await shot(page, testInfo, "01-gold-attempt-before.png", "外库未开时到银行案点/黄金库方向（菜单 oracle 读取前）").catch(() => undefined); }
            },
          },
        }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140), menu: null, analysis: null, approach: null, stateBefore: null, stateAfter: null }));
        obs.beforeOuter = {
          ok: probe.ok, stage: probe.stage ?? null, reason: probe.reason ?? null,
          menu: probe.menu ? { ok: probe.menu.ok, id: probe.menu.id, atTarget: probe.menu.atTarget, title: probe.menu.title, options: probe.menu.options } : null,
          analysis: probe.analysis ?? null,
          stand: probe.stand ? { target: probe.stand.target, stand: probe.stand.stand } : null,
          approach: probe.approach ?? null,
          stateBefore: probe.stateBefore ? { bankPhase: probe.stateBefore.sites?.bank?.phase ?? null, goldPhase: probe.stateBefore.sites?.gold?.phase ?? null, doors: probe.stateBefore.doors, inv: probe.stateBefore.inv } : null,
          stateAfter: probe.stateAfter ? { bankPhase: probe.stateAfter.sites?.bank?.phase ?? null, goldPhase: probe.stateAfter.sites?.gold?.phase ?? null, doors: probe.stateAfter.doors, inv: probe.stateAfter.inv, zones: probe.stateAfter.player?.zones ?? [], toasts: probe.stateAfter.toasts ?? [] } : null,
        };
        if (probe.stage === "oracle-invalid") {
          skipRow(testInfo, ROW_0417, "state", `黄金库交互点只读菜单 oracle 不可用（${probe.reason ?? "menu-null"}）`);
          return;
        }
        if (probe.stage === "stand") {
          skipRow(testInfo, ROW_0417, "input", `银行案点合法站位未就绪（${probe.reason ?? "stand-failed"}）`);
          return;
        }
        if (!page.isClosed()) await shot(page, testInfo, "02-gold-blocked-after.png", "尝试靠近未开外库失败后：阶段仍 idle、黄金库 blocked").catch(() => undefined);
        summary.rows[ROW_0417] = {
          status: "executed",
          blocked: obs.beforeOuter.analysis?.place?.blocked ?? null,
          missingTool: obs.beforeOuter.analysis?.place?.missingTool === true,
          menuOptions: obs.beforeOuter.analysis?.options ?? [],
          bankPhaseBefore: obs.beforeOuter.stateBefore?.bankPhase ?? null,
          goldPhaseBefore: obs.beforeOuter.stateBefore?.goldPhase ?? null,
          bankPhaseAfter: obs.beforeOuter.stateAfter?.bankPhase ?? null,
          goldPhaseAfter: obs.beforeOuter.stateAfter?.goldPhase ?? null,
          outerDoorLocked: obs.beforeOuter.stateAfter?.doors?.bank?.unlocked === false,
          approach: obs.beforeOuter.approach,
          note: summary.legacyCsvDiff.goldTerminal,
        };
        addStep(testInfo, "S1 外库未开时尝试黄金库", obs.beforeOuter.analysis?.placeBlocked ? "passed" : "failed",
          `黄金库终端菜单=${obs.beforeOuter.menu?.ok ? "可读" : "不可读"} 选项文本=${obs.beforeOuter.analysis?.place?.text ?? "无"} 阻挡原因=${obs.beforeOuter.analysis?.place?.blocked ?? "无"} 缺少工具标记=${obs.beforeOuter.analysis?.place?.missingTool ? "是" : "否"} 靠近前区域=${obs.beforeOuter.approach?.beforeZone ?? "无"} 靠近后区域=${obs.beforeOuter.approach?.afterZone ?? "无"} 位移=${obs.beforeOuter.approach?.moved ?? "无"} 距黄金库=${obs.beforeOuter.approach?.beforeDistGold ?? "无"}→${obs.beforeOuter.approach?.afterDistGold ?? "无"} 银行阶段=${obs.beforeOuter.stateAfter?.bankPhase ?? "无"} 黄金库阶段=${obs.beforeOuter.stateAfter?.goldPhase ?? "无"} 外库门解锁=${obs.beforeOuter.stateAfter?.doors?.bank?.unlocked ? "是" : "否"} 提示=${(obs.beforeOuter.stateAfter?.toasts ?? []).join(" / ") || "无"}`);
        saveResult(testInfo);
      });

      await test.step("S2 RN-1127-0415 持身份卡进入黄金库阶段并拿取奖励", async () => {
        if (skippedRows.includes(ROW_0415)) return;
        let vNow = await readVaultState(page);
        let mode = classify(vNow);
        obs.mode = { ...obs.mode, ...mode };
        if (mode.goldOpen) {
          skipRow(testInfo, ROW_0415, "state", "初始黄金库已开启（身份卡阶段动作已不适用，阶段已推进/open）");
          return;
        }
        // 1) 外库开启（持久态已开则直接复用；否则产品路径开启）
        let outer = null;
        if (mode.bankOpen) {
          outer = { ok: true, alreadyOpen: true, ms: 0, state: vNow };
          if (!page.isClosed()) await shot(page, testInfo, "04-outer-open.png", "黄金库前置：外库已处于开启状态").catch(() => undefined);
        } else if (mode.bankAttempt) {
          if (!page.isClosed()) await shot(page, testInfo, "03-bank-attempt.png", "外库钻机作业进行中（attempt）").catch(() => undefined);
          outer = await waitBankOuterOpen(page, { timeoutMs: 170_000, pollMs: 500 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), trajectory: [], state: null }));
        } else if (mode.fresh) {
          const drill = await attemptBankDrill(page, {
            testInfo, reason: "ROW-348-outer-drill",
            hooks: {
              onAttempt: async () => { if (!page.isClosed()) await shot(page, testInfo, "03-bank-attempt.png", "银行进入钻机作业阶段（attempt）").catch(() => undefined); },
            },
          }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140) }));
          obs.outerDrill = { ok: drill.ok, stage: drill.stage ?? null, reason: drill.reason ?? null, invBefore: drill.invBefore ?? null, invAfter: drill.invAfter ?? null, afterPhase: drill.after?.site?.phase ?? null, afterLeft: drill.after?.site?.left ?? null };
          if (!drill.ok) {
            skipRow(testInfo, ROW_0415, drill.stage === "input" ? "input" : "state", `外库钻机未进入 attempt（${drill.stage ?? "?"}:${drill.reason ?? "unknown"}）`);
            skipRow(testInfo, ROW_0416, "state", "外库未能开启，黄金库不可达（前置未满足）");
            return;
          }
          outer = await waitBankOuterOpen(page, { timeoutMs: 170_000, pollMs: 500 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), trajectory: [], state: null }));
        } else {
          skipRow(testInfo, ROW_0415, "state", `外库未处于可开启状态（bankPhase=${vNow?.sites?.bank?.phase ?? "无"}）`);
          return;
        }
        obs.outer = { ok: outer.ok === true, alreadyOpen: outer.alreadyOpen === true, reason: outer.reason ?? null, ms: outer.ms ?? null, trajectory: outer.trajectory ?? [], state: outer.state ?? null };
        if (!outer.ok) {
          addStep(testInfo, "S2 外库开启", "failed", `外库开启失败：${outer.reason ?? "unknown"}`);
          skipRow(testInfo, ROW_0415, "state", `外库作业未完成开启（${outer.reason ?? "unknown"}）`);
          skipRow(testInfo, ROW_0416, "state", "外库未开启，黄金库不可达（前置未满足）");
          return;
        }
        if (!outer.alreadyOpen && !page.isClosed()) await shot(page, testInfo, "04-outer-open.png", "银行外库开启（外库门解锁常开）").catch(() => undefined);
        // 2) 使用身份卡开启黄金库
        let goldMenuShot = false;
        const gold = await useGoldCard(page, {
          testInfo, reason: "ROW-348-gold-card",
          hooks: {
            onReady: async () => { if (!goldMenuShot && !page.isClosed()) { goldMenuShot = true; await shot(page, testInfo, "05-gold-menu.png", "黄金库终端菜单（使用身份卡可用）").catch(() => undefined); } },
          },
        }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140) }));
        obs.gold = {
          ok: gold.ok, stage: gold.stage ?? null, reason: gold.reason ?? null, pressError: gold.pressError ?? null,
          prep: gold.prep ? { target: gold.prep.target, stand: gold.prep.stand, menuTitle: gold.prep.menu?.title ?? null, options: gold.prep.menu?.options ?? [] } : null,
          actionSeen: gold.actionSeen ?? null,
          before: gold.before ?? null, after: gold.after ?? null,
          invBefore: gold.invBefore ?? null, invAfter: gold.invAfter ?? null, ms: gold.ms ?? null,
        };
        if (!gold.ok && gold.stage === "input" && !gold.prep?.ok) {
          skipRow(testInfo, ROW_0415, "input", `黄金库终端站位/菜单未就绪（${gold.reason ?? "unknown"}）`);
          skipRow(testInfo, ROW_0416, "state", "黄金库未开启（黄金库终端交互未就绪，前置未满足）");
          return;
        }
        if (gold.ok && !page.isClosed()) await shot(page, testInfo, "06-gold-open.png", "黄金库经身份卡按真实阶段开启（黄金库门开）").catch(() => undefined);
        // 3) 拿取当前可领取奖励：黄金内库金条托盘 1 步
        let reward = null;
        if (gold.ok) {
          reward = await lootGoldPileOnce(page, { testInfo, reason: "ROW-348-0415-reward" }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140) }));
          obs.reward = reward;
          if (reward.ok && !page.isClosed()) await shot(page, testInfo, "07-reward-taken.png", "开启黄金库后拿取第一根金条（奖励）").catch(() => undefined);
          if (!reward.ok && (reward.stage === "inventory" || reward.stage === "input")) {
            skipRow(testInfo, ROW_0415, reward.stage, `黄金库已开启但奖励拿取未成功（${reward.stage}:${reward.reason ?? "unknown"}）`);
            return;
          }
        }
        summary.rows[ROW_0415] = {
          status: "executed",
          outer: { alreadyOpen: outer.alreadyOpen === true, ms: outer.ms ?? null, phase: outer.state?.sites?.bank?.phase ?? null, door: outer.state?.doors?.bank ?? null },
          gold: { ok: gold.ok, phase: obs.gold?.after?.site?.phase ?? null, door: obs.gold?.after?.door ?? null, invBefore: obs.gold?.invBefore ?? null, invAfter: obs.gold?.invAfter ?? null, ms: obs.gold?.ms ?? null, reason: gold.reason ?? null },
          reward: reward ? { ok: reward.ok, item: reward.item ?? "gold_bar", bagDelta: reward.bagDelta ?? null, revealed: reward.revealed ?? null, pileId: reward.pileId ?? null, before: reward.before ?? null, after: reward.after ?? null } : null,
          note: summary.legacyCsvDiff.goldReward,
        };
        addStep(testInfo, "S2 持身份卡开启黄金库并拿取奖励", gold.ok && reward?.ok ? "passed" : "failed",
          `外库阶段=${outer.state?.sites?.bank?.phase ?? "无"}（已开=${outer.alreadyOpen ? "是" : "否"} 耗时=${outer.ms ?? "无"}毫秒） 黄金库阶段=${obs.gold?.after?.site?.phase ?? "无"} 黄金库门解锁=${obs.gold?.after?.door?.unlocked ? "是" : "否"} 黄金库门开=${obs.gold?.after?.door?.open ? "是" : "否"} 身份卡=${obs.gold?.invBefore ?? "无"}→${obs.gold?.invAfter ?? "无"} 奖励=${reward?.item ?? "无"} 入包=${reward?.before?.goldBar ?? "无"}→${reward?.after?.goldBar ?? "无"} 托盘剩余=${reward?.before?.left ?? "无"}→${reward?.after?.left ?? "无"} 原因=${gold.reason ?? reward?.reason ?? "无"}`);
        saveResult(testInfo);
      });

      await test.step("S3 RN-1127-0416 黄金库开启后进入内部搜刮并核对背包", async () => {
        if (skippedRows.includes(ROW_0416)) return;
        const vNow = await readVaultState(page);
        const mode = classify(vNow);
        if (!mode.goldOpen) {
          skipRow(testInfo, ROW_0416, "state", `黄金库尚未开启（gold phase=${vNow?.sites?.gold?.phase ?? "无"} unlocked=${vNow?.doors?.gold?.unlocked ?? "无"}），无法进入黄金库内部搜刮`);
          return;
        }
        const prep0 = await prepareGoldPileStand(page, {}).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140) }));
        if (!prep0.ok) {
          skipRow(testInfo, ROW_0416, prep0.stage === "inventory" ? "inventory" : "input", `黄金库内金条托盘站位/候选未就绪（${prep0.stage ?? "?"}:${prep0.reason ?? "unknown"}）`);
          return;
        }
        if (!page.isClosed()) await shot(page, testInfo, "08-gold-room-before.png", "进入黄金库内部站在金条托盘前（搜刮前）").catch(() => undefined);
        const lootSteps = [];
        for (let i = 0; i < 2; i += 1) {
          const r = await lootGoldPileOnce(page, { testInfo, reason: `ROW-348-0416-loot-${i + 1}`, pileId: i === 0 ? prep0.pile?.id ?? null : null }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140) }));
          lootSteps.push(r);
          if (!r.ok && (r.stage === "inventory" || r.stage === "input")) {
            if (lootSteps.filter((s) => s.ok).length === 0) {
              skipRow(testInfo, ROW_0416, r.stage, `黄金库内搜刮未成功（${r.stage}:${r.reason ?? "unknown"}）`);
              return;
            }
            break;
          }
        }
        const afterSnap = await readGoldLootSnapshot(page);
        obs.loot = {
          prep: { pile: prep0.pile, stand: prep0.stand, menuTitle: prep0.menu?.title ?? null, options: prep0.menu?.options ?? [] },
          steps: lootSteps.map((s) => ({
            ok: s.ok, stage: s.stage ?? null, reason: s.reason ?? null, pileId: s.pileId ?? null,
            item: s.item ?? null, bagDelta: s.bagDelta ?? null, revealed: s.revealed ?? null,
            before: s.before ?? null, after: s.after ?? null, actionSeen: s.actionSeen ?? null,
            menu: s.menu ?? null,
          })),
          bagDelta: lootSteps.reduce((n, s) => n + Number(s.bagDelta ?? 0), 0),
          revealed: lootSteps.reduce((n, s) => n + Number(s.revealed ?? 0), 0),
          zoneAfter: afterSnap.playerZone ?? null,
          zonesAfter: afterSnap.playerZones ?? [],
          snapshotAfter: { goldBar: afterSnap.goldBar, totalLeft: afterSnap.totalLeft, piles: (afterSnap.piles ?? []).map((p) => ({ id: p.id, left: p.left, empty: p.empty })) },
        };
        if (!page.isClosed()) await shot(page, testInfo, "09-gold-room-looted.png", "黄金库内按 E 搜刮后核对背包与托盘剩余").catch(() => undefined);
        summary.rows[ROW_0416] = {
          status: "executed",
          zone: obs.loot.zoneAfter,
          steps: obs.loot.steps.map((s) => ({ ok: s.ok, pileId: s.pileId, bagDelta: s.bagDelta, revealed: s.revealed, before: s.before, after: s.after })),
          bagDelta: obs.loot.bagDelta,
          revealed: obs.loot.revealed,
          snapshotAfter: obs.loot.snapshotAfter,
          note: summary.legacyCsvDiff.goldReward,
        };
        const okSteps = lootSteps.filter((s) => s.ok).length;
        addStep(testInfo, "S3 黄金库内搜刮并核对背包", okSteps === 2 && obs.loot.bagDelta === obs.loot.revealed ? "passed" : "failed",
          `所在区域=${obs.loot.zoneAfter ?? "无"} 搜刮步数=${okSteps} 背包金条增量=${obs.loot.bagDelta} 揭示数=${obs.loot.revealed} 步明细=${lootSteps.map((s) => `${s.pileId ?? "?"}:${s.bagDelta ?? "?"}/${s.revealed ?? "?"}${s.ok ? "" : `(${s.reason ?? "失败"})`}`).join(" | ")}`);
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
        for (const [item, base] of [["drill", baselines.drill], ["idcard_bank", baselines.idcard_bank]]) {
          const c = await gmCleanupItemToBaseline(page, item, base).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
          cleanups.push({ item, baseline: base, ok: c.ok === true, after: c.after ?? null, reason: c.reason ?? null, actions: c.actions ?? [] });
          summary.gm.push({ action: `gmCleanupItemToBaseline(${item},${base})`, ok: c.ok === true, after: c.after ?? null, reason: c.reason ?? null });
        }
        obs.cleanup = { items: cleanups };
        if (!page.isClosed()) await shot(page, testInfo, "10-restored.png", "收尾：恢复身份/锁血/物品基线后").catch((e) => log("收尾截图失败", String(e?.message ?? e).slice(0, 120)));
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
    expect(Boolean(obs.beforeOuter?.analysis?.place?.blocked), "外库未开时黄金库交互点应被阻挡（blocked 非空）").toBe(true); // A3
    expect(obs.beforeOuter?.stateAfter?.bankPhase ?? null, "尝试黄金库后银行外库阶段应仍为 idle（未被跳过）").toBe("idle"); // A4
    expect(obs.beforeOuter?.stateAfter?.goldPhase ?? null, "尝试黄金库后黄金库阶段应仍为 idle（未被跳过）").toBe("idle"); // A5
    expect(obs.beforeOuter?.stateAfter?.doors?.bank?.unlocked === false, "尝试黄金库后 bank_vault_door 应仍上锁（unlocked=false）").toBe(false); // A6
    expect(obs.beforeOuter?.approach?.enteredVaultRoom === true, "未开外库时玩家不应能进入 bank_vault_room（未穿锁门）").toBe(false); // A7
    expect(obs.outer?.ok === true, "0415 前置银行外库应已开启").toBe(true); // A8
    expect(obs.outer?.state?.sites?.bank?.phase ?? null, "外库阶段应为 open").toBe("open"); // A9
    expect(obs.outer?.state?.doors?.bank?.unlocked === true, "外库门 bank_vault_door 应解锁（unlocked=true）").toBe(true); // A10
    expect(obs.gold?.after?.site?.phase ?? null, "使用 idcard_bank 后黄金库阶段应推进为 open").toBe("open"); // A11
    expect(obs.gold?.after?.door?.unlocked === true, "黄金库开启后 gold_vault_door 应解锁（unlocked=true）").toBe(true); // A12
    expect(Number(obs.gold?.invBefore ?? -1) - Number(obs.gold?.invAfter ?? -1), "开启黄金库应消耗 1 张 idcard_bank").toBe(1); // A13
    expect(obs.reward?.ok === true, "0415 应成功拿取当前可领取奖励（金条托盘 1 步）").toBe(true); // A14
    expect(Boolean(Number(obs.reward?.bagDelta ?? 0) > 0 && obs.reward?.bagDelta === obs.reward?.revealed), "0415 奖励入包数量应与揭示数一致（均 >0）").toBe(true); // A15
    expect(obs.loot?.zoneAfter ?? null, "0416 玩家应已进入黄金库内部（bank_gold_room）").toBe("bank_gold_room"); // A16
    expect((obs.loot?.steps ?? []).filter((s) => s.ok).length, "0416 应完成 2 步黄金内库搜刮（每步入包=揭示=1）").toBe(2); // A17
    expect(obs.loot?.bagDelta ?? null, "0416 背包 gold_bar 总增量应为 2（与步数一致）").toBe(2); // A18
    expect(obs.loot?.revealed ?? null, "0416 托盘揭示总数应与入包总数一致（无丢失/多给）").toBe(obs.loot?.bagDelta ?? null); // A19
    expect(summary.rows?.[ROW_0415]?.status ?? null, "RN-1127-0415 行状态应为 executed").toBe("executed"); // A20
    expect(summary.rows?.[ROW_0416]?.status ?? null, "RN-1127-0416 行状态应为 executed").toBe("executed"); // A21
    expect(summary.rows?.[ROW_0417]?.status ?? null, "RN-1127-0417 行状态应为 executed").toBe("executed"); // A22
    expect(skippedRows, "三行均应执行（skippedRows=[]）").toEqual([]); // A23
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A24
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A25
  });
});
