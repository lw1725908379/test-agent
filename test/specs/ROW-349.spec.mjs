/**
 * ROW-349 RN-1127-0418~0420｜外库已开但缺少 idcard_bank / 用 idcard_armory 开启军械库权限 / 军械库搜刮并搬走所得
 * 一句话目的：在迈阿密海滨特区（roam）真实走完三条链：①银行外库已开且未持 idcard_bank 时到黄金库交互点尝试开启被阻挡（0418）；
 * ②红名持 idcard_armory 在军械库案点真实按 E 刷卡开权限并搜刮所得（0419）；③进入军械库内部再搜刮并搬走可搬大货箱（随角色移动、放下数量守恒）（0420）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(roam,{force:true,ensureOnFoot:true})（首次失败按 force+ensureOnFoot 重建一次，仍失败抛错）；closeIntro；ensureInput；closePanels；
 *            beginGodGuard → ensureCriminal（失败记 failed 行并抛错）；基线 drill/idcard_bank/idcard_armory；readVaultState（bank/armory 阶段/门/冷却）
 *      动作：截 00-env.png、00b-masked.png
 *      结果：summary.observed.baseline/vault0
 *   S0.5 物品 setup（先于开库动作，GM 仅 setup/清理）
 *      动作：ensureItemCountExact("idcard_bank",0)（缺卡前置；基线>0 临时移除并记录）；ensureItemCountExact("idcard_armory",≥1)；
 *            若外库未开 ensureItemCountExact("drill",≥1)；pending_inbox 重进城市则 closeIntro/ensureInput/closePanels/ensureCriminal 并重读 vault 态
 *      结果：摘要写入 summary.gm/observed.setupInv；失败按 inventory/state 记 failed 行，末尾硬断言兜底
 *   S1 RN-1127-0418 外库已开但缺少 idcard_bank 尝试黄金库
 *      前置：银行外库开启（已开复用 / attempt 等待 / fresh 走 attemptBankDrill→waitBankOuterOpen≤170s）；idcard_bank=0
 *      动作：截 03-bank-before-open.png；外库开启后截 04-outer-open.png；probeGoldMissingCard：站 heist_gold（place 项存在，截 01-gold-no-card-menu.png）→
 *            真实按 E → 等 800ms 读 toasts/action/phase/库存/奖励（截 02-gold-no-card-after.png）
 *      断言：option place 存在且 blocked 非空、missingTool=true；按 E 后 gold phase 仍 idle、idcard_bank 仍 0、未出现读条；外库 open/门解锁
 *      结果：行 0418 executed（外库未开/站位失败按 state/input 记 failed 行；提示文案原文记录不硬判）
 *   S2 RN-1127-0419 军械库身份卡开权限并搜刮所得
 *      前置：armory fresh idle（否则按 state 记 failed 行并硬失败）；idcard_armory≥1
 *      动作：attemptHeistPlace(heist_armory,wantPhase:"open")：站 heist_armory（截 05-armory-menu.png）→真实按 E（cast 3s）→
 *            截 06-armory-open.png；lootArmoryPileOnce 在军械库内真实按 E 搜刮 1 步（截 07-armory-loot.png）
 *      断言：armory phase=open、armory_door unlocked/open、idcard_armory 消耗 1；搜刮背包总件数增量=托盘 left 减量（>0）
 *      结果：行 0419 executed（失败按 failed 步骤/行记录阶段）
 *   S3 RN-1127-0420 进入军械库搜刮并搬走可搬物品
 *      前置：armory phase=open（0419 或持久态）
 *      动作：lootArmoryPileOnce 再搜刮 1 步（截 08-armory-loot-2.png）→ carryArmoryCargo：站到可用 city_cargo 货箱→真实按 E 拿起
 *            （ch.cargo=cargo_equip_case，截 09-cargo-held.png）→多方向真实按 W 移动>0.2m 且仍手持→反引号放下（截 10-cargo-dropped.png）→读地面件数与目标 looted
 *      断言：玩家 zone=police_armory；搜刮 bagDelta=revealed>0；拿起/移动/放下过程 conserved=true（手持 0+地面 1=1，moved>0.2m，target.looted=true）
 *      结果：行 0420 executed（无可用 pile/cargo → inventory failed 行；站位/按键未生效 → input failed 行）
 *   Z 收尾（finally 必跑）
 *      动作：closeLootIfOpen/closePanels；若仍手持货物按反引号放下；restoreIdentity(identityBefore)→restoreGodGuard；
 *            gmCleanupItemToBaseline(drill, idcard_bank, idcard_armory 回基线)；截 11-restored.png；attach + result.json
 *      断言：身份/锁血/物品基线恢复；badShots=[]；unmetRows=[]；三行 executed
 *
 * 前置 / 前置不足条件（零 skip，仅记录归因 kind，不落地 test.skip）：
 *   - scene：initTestEnv(roam) 失败/场景未就绪（场景）
 *   - state：红名无法建立；银行外库无法开启（attempt 中止/超时/非 fresh）；armory 非 fresh idle/冷却中（前次消耗不可复位）；巡警/区域清缴中断
 *   - inventory：GM 补齐/清零 drill/idcard_bank/idcard_armory 失败或未收敛；军械库无可用 pile/cargo（left=0/empty/looted）
 *   - input：ensureInput 失败；案点/托盘/货箱站位/菜单未就绪；按 E 未启动读条/搜刮/搬运；移动全方向受阻
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、00b-masked.png、01-gold-no-card-menu.png、02-gold-no-card-after.png、03-bank-before-open.png、04-outer-open.png、
 *   05-armory-menu.png、06-armory-open.png、07-armory-loot.png、08-armory-loot-2.png、09-cargo-held.png、10-cargo-dropped.png、11-restored.png
 *
 * 断言顺序：S0/S0.5 前置（失败抛错）→ S1 外库/缺卡（失败按 state/input 记 failed 行）→ S2 军械库开权限/搜刮（失败按 state/input/inventory 记 failed 行）→
 *           S3 搜刮/搬运（无可用→inventory failed 行）→ finally 收尾/截图 → unmetRows 非空记 failed 汇总步骤（不跳过）→ 证据完整性 → A1–A27。
 * 零 skip 口径（2026-12-18 用户口径）：前置由 GM 物品精确构造 / travel.go / 运行时 TP 建立；失败记 failed 行与中文步骤，
 *           由末尾 unmetRows=[]、rows.*.status=executed 与业务硬断言判失败，保留截图/result.json 现场；不为测试通过放宽阈值。
 * 预期耗时：约 5–10 分钟（roam init 60–120s；GM 签收 10–40s；外库 120s；0418 10s；军械库 10–20s；搜刮/搬运 10s；收尾 20s；test.setTimeout 1200s）。
 * 资源预算：红名非 HP 用例（beginGodGuard/restoreGodGuard + restoreIdentity）；GM 仅按基线精确调整物品（idcard_bank/idcard_armory/drill，收尾 gmCleanupItemToBaseline 回收）；银行外库/军械库阶段与搜刮奖励为产品一次性状态（不可回滚）；无 GM 资金；不改 lane/账号/共享房。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { closePanels } from "../flows/identity.mjs";
import { closeLootIfOpen } from "../flows/multi-option.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { readMaskState, ensureCriminal, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { gmCleanupItemToBaseline } from "../flows/gm.mjs";
import { readInvCount } from "../flows/loot-state.mjs";
import { dropHeldCargoByBackquote } from "../flows/b00-dev-b00-13.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  BANK_SITE, GOLD_SITE, ARMORY_SITE, readVaultState, isHeistFreshIdle, isVaultFreshIdle,
  ensureItemCountExact, attemptBankDrill, waitBankOuterOpen, attemptHeistPlace,
  probeGoldMissingCard, readArmoryLoot, lootArmoryPileOnce, carryArmoryCargo,
} from "../flows/g6-dev-g6-09.mjs";

// [零 skip] 场景初始化失败时用产品 travel.go 重建一次（force+ensureOnFoot），仍失败按硬失败抛错，不再跳过用例。
const initTestEnv = async (page, target, opts = {}) => {
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    const retry = await initTestEnvRaw(page, target, { ...(opts ?? {}), force: true, ensureOnFoot: true, why: `${opts?.why ?? "env-init"}:retry` })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    res = { ...retry, firstFailure: res?.reason ?? null, retryAttempted: true };
  }
  return res;
};

const CASE_ID = "ROW-349";
const ROW_0418 = "RN-1127-0418";
const ROW_0419 = "RN-1127-0419";
const ROW_0420 = "RN-1127-0420";
const ROWS = [ROW_0418, ROW_0419, ROW_0420];
const SHOT_NAMES = [
  "00-env.png", "00b-masked.png", "01-gold-no-card-menu.png", "02-gold-no-card-after.png",
  "03-bank-before-open.png", "04-outer-open.png", "05-armory-menu.png", "06-armory-open.png",
  "07-armory-loot.png", "08-armory-loot-2.png", "09-cargo-held.png", "10-cargo-dropped.png", "11-restored.png",
];
const steps = [];
const shots = [];
const unmetRows = [];
const summary = {
  wi: "DEV-G6-09", rows: {}, observed: {}, gm: [],
  legacyCsvDiff: {
    goldMissing: "CSV 0418 不预设提示文字：本 spec 只断言权威菜单 place 存在且 blocked 非空 + missingTool=true、按 E 后 phase 仍 idle/idcard_bank 仍 0，并原样记录 blocked 文本与 toast。",
    armory: "军械库规则读权威字典 heist-event-rules.json police_armory（idcard_armory/cast3/attempt0）+ core/data/heists.ts HEISTS.armory（door=armory_door）；security-blueprints sec_vault_armory_card allowedFactions=[criminal,police]。军械库内 city_pile 警用军械箱每步 0.75s 随机给 1 件物品（以背包总件数增量=left 减量核对，不限定物品 id）；city_cargo 大货箱 cargo_equip_case 拿起/移动/放下数量守恒。",
    reset: "buildingReset.ts 普通楼栋重置对大劫案楼/军械库跳过 city_heist 机关；bank 外库/armory 开启与 10h 冷却不可 GM 复位（仅离城清缴/周期重置）；初始态不可开启/非 fresh 按 state 记 failed 行并硬失败。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: ROWS,
      name: "RN-1127-0418~0420｜外库已开但缺少 idcard_bank / 用 idcard_armory 开启军械库权限 / 军械库搜刮并搬走所得",
      module: "基地经营与黑市劫案", wi: "DEV-G6-09",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
      summary,
    }, null, 2));
  } catch { /* ignore */ }
};
const attachSteps = async (testInfo) => {
  await testInfo.attach("steps", {
    body: Buffer.from(JSON.stringify({ steps, summary, unmetRows, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2)),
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
const rowFailed = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "failed", kind, reason };
  if (!unmetRows.includes(id)) unmetRows.push(id);
  addStep(testInfo, `${id} 前置不足`, "failed", `前置未满足(${kind}): ${reason}`);
};
const failAll = (testInfo, kind, reason) => { for (const id of ROWS) rowFailed(testInfo, id, kind, reason); };

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-349｜黄金库缺卡阻挡与军械库开权限/搜刮/搬运", () => {
  test("RN-1127-0418~0420｜外库已开但缺少 idcard_bank / 用 idcard_armory 开启军械库权限 / 军械库搜刮并搬走所得", async ({ game }, testInfo) => {
    test.setTimeout(1_200_000);
    const { page } = game;
    saveResult(testInfo);
    const obs = {
      init: null, identityBefore: null, godGuard: null, mask: null, baseline: null, vault0: null,
      setupInv: null, gm: [], outer: null, goldMissing: null, armory: null, loot1: null,
      loot2: null, cargo: null, armoryRoom: null, cleanupBag: null,
      identityRestore: null, godGuardRestore: null, cleanup: null,
    };
    summary.observed = obs;
    let godGuard = null;
    let identityBefore = null;
    let baselines = { drill: 0, idcard_bank: 0, idcard_armory: 0 };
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
          const failMsg = `前置未满足： 环境初始化失败（scene：${init.reason ?? "unknown"}；已按 force+ensureOnFoot 重建一次）`;
          failAll(testInfo, "scene", failMsg);
          addStep(testInfo, "S0/S0.5 前置构造失败（零 skip）", "failed", failMsg);
          throw new Error(failMsg);
        }
        await closeIntro(page).catch(() => undefined);
        const ub = await ensureInput(page, { timeoutMs: 4_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        if (!ub.ok) {
          const failMsg = `前置未满足： 输入被阻塞（input：${ub.reason ?? "unknown"}）`;
          failAll(testInfo, "input", failMsg);
          addStep(testInfo, "S0/S0.5 前置构造失败（零 skip）", "failed", failMsg);
          throw new Error(failMsg);
        }
        await closePanels(page).catch(() => undefined);
        const beforeMask = await readMaskState(page).catch(() => null);
        identityBefore = beforeMask?.identity ?? "civilian";
        obs.identityBefore = identityBefore;
        godGuard = await beginGodGuard(page, { why: CASE_ID }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
        obs.godGuard = godGuard;
        summary.gm.push({ action: "beginGodGuard", ok: godGuard?.ok !== false, before: godGuard?.before ?? null, after: godGuard?.after ?? null });
        const crim = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        const maskWait = await pollUntil(() => readMaskState(page), (s) => Boolean(s && s.identity === "criminal" && s.masked === true), { timeoutMs: 10_000, pollMs: 250, label: "ROW-349-mask", log: false });
        const maskState = maskWait.value ?? (await readMaskState(page));
        obs.mask = { ok: Boolean(crim.ok && maskState?.identity === "criminal" && maskState?.masked === true), method: crim.method ?? null, identity: maskState?.identity ?? null, masked: maskState?.masked === true, reason: crim.reason ?? null };
        if (!obs.mask.ok) {
          const failMsg = `前置未满足： 红名身份无法建立（identity=${obs.mask.identity ?? "无"} masked=${obs.mask.masked}）`;
          failAll(testInfo, "state", failMsg);
          addStep(testInfo, "S0/S0.5 前置构造失败（零 skip）", "failed", failMsg);
          throw new Error(failMsg);
        }
        baselines = {
          drill: Number(await readInvCount(page, "drill")) || 0,
          idcard_bank: Number(await readInvCount(page, "idcard_bank")) || 0,
          idcard_armory: Number(await readInvCount(page, "idcard_armory")) || 0,
        };
        obs.baseline = baselines;
        const v0 = await readVaultState(page);
        obs.vault0 = { ok: v0?.ok, bank: v0?.sites?.bank ?? null, gold: v0?.sites?.gold ?? null, armory: v0?.sites?.armory ?? null, doors: v0?.doors ?? null, cooldown: v0?.cooldown ?? null, inv: v0?.inv ?? null };
        await shot(page, testInfo, "00-env.png", "迈阿密城内黄金库/军械库前置场景");
        await shot(page, testInfo, "00b-masked.png", "红名劫匪与锁血守卫就绪");
        addStep(testInfo, "S0 场景/红名前置", "passed",
          `场景=${obs.init.how ?? "无"} 身份=${obs.mask.identity ?? "无"} 面具=${obs.mask.masked ? "是" : "否"} 方法=${obs.mask.method ?? "无"} 基线=钻机${baselines.drill}/黄金库卡${baselines.idcard_bank}/军械库卡${baselines.idcard_armory} 银行阶段=${v0?.sites?.bank?.phase ?? "无"} 外库门解锁=${v0?.doors?.bank?.unlocked ? "是" : "否"} 军械库阶段=${v0?.sites?.armory?.phase ?? "无"} 军械库门解锁=${v0?.doors?.armory?.unlocked ? "是" : "否"}`);
      });

      await test.step("S0.5 物品 setup（缺卡/钻机/军械库卡）", async () => {
        // [零 skip] 行守卫不再静默 return：前序前置不足直接按硬失败抛错，保留 failed 行/步骤与截图。
        if (unmetRows.length >= ROWS.length) {
          const failMsg = `前置未满足： 存在未执行行（${unmetRows.join("、")}），不允许跳过行继续`;
          addStep(testInfo, "行守卫（零 skip）", "failed", failMsg);
          throw new Error(failMsg);
        }
        const bankOpen0 = Boolean(obs.vault0?.bank?.phase === "open" && obs.vault0?.doors?.bank?.unlocked === true);
        const bankAttempt0 = obs.vault0?.bank?.phase === "attempt";
        const bankFresh0 = isHeistFreshIdle(obs.vault0, "bank").ok;
        const needDrill = !bankOpen0 && (bankFresh0 || bankAttempt0 || obs.vault0?.bank?.phase === "idle");
        const gm1 = await gmExact("idcard_bank", 0);
        if (!gm1.ok) rowFailed(testInfo, ROW_0418, "inventory", `无法把 idcard_bank 置 0（inventory：背包 工具 库存 ${gm1.reason ?? "unknown"}）`);
        const gm2 = await gmExact("idcard_armory", Math.max(1, baselines.idcard_armory));
        if (!gm2.ok) {
          rowFailed(testInfo, ROW_0419, "inventory", `GM 补齐 idcard_armory 失败或未收敛（inventory：背包 工具 库存 ${gm2.reason ?? "unknown"}）`);
          rowFailed(testInfo, ROW_0420, "state", "军械库身份卡前置不足（state：前置未满足）");
        }
        let gm3 = { ok: true, notNeeded: true };
        if (needDrill) {
          gm3 = await gmExact("drill", Math.max(1, baselines.drill));
          if (!gm3.ok && !bankOpen0) rowFailed(testInfo, ROW_0418, "inventory", `GM 补齐 drill 失败或未收敛（inventory：背包 工具 库存 ${gm3.reason ?? "unknown"}）`);
        }
        if (gmTouched) {
          await closeIntro(page).catch(() => undefined);
          await ensureInput(page, { timeoutMs: 4_000 }).catch(() => undefined);
          await closePanels(page).catch(() => undefined);
          const crim2 = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
          if (!crim2.ok) {
            const failMsg = `前置未满足： GM 签收重进后红名无法保持（${crim2.reason ?? "unknown"}）`;
            failAll(testInfo, "state", failMsg);
            addStep(testInfo, "S0/S0.5 前置构造失败（零 skip）", "failed", failMsg);
            throw new Error(failMsg);
          }
        }
        const vNow = await readVaultState(page);
        obs.setupInv = { ok: Boolean(vNow?.ok), locId: vNow?.locId ?? null, inv: vNow?.inv ?? null, bankPhase: vNow?.sites?.bank?.phase ?? null, armoryPhase: vNow?.sites?.armory?.phase ?? null, armoryFresh: isHeistFreshIdle(vNow, "armory"), bankFresh: isHeistFreshIdle(vNow, "bank"), bankOpen: Boolean(vNow?.sites?.bank?.phase === "open" && vNow?.doors?.bank?.unlocked === true), bankAttempt: vNow?.sites?.bank?.phase === "attempt" };
        if (!vNow?.ok || vNow?.locId !== "roam") {
          const failMsg = `前置未满足： 物品 setup 后场景异常（locId=${vNow?.locId ?? "无"}）`;
          failAll(testInfo, "scene", failMsg);
          addStep(testInfo, "S0/S0.5 前置构造失败（零 skip）", "failed", failMsg);
          throw new Error(failMsg);
        }
        addStep(testInfo, "S0.5 物品 setup", "passed",
          `黄金库卡=${obs.setupInv.inv?.idcard_bank ?? "无"}（基线${baselines.idcard_bank}） 军械库卡=${obs.setupInv.inv?.idcard_armory ?? "无"}（基线${baselines.idcard_armory}） 钻机=${obs.setupInv.inv?.drill ?? "无"}（基线${baselines.drill}） 外库阶段=${obs.setupInv.bankPhase ?? "无"} 军械库阶段=${obs.setupInv.armoryPhase ?? "无"} 军械库可重开=${obs.setupInv.armoryFresh?.ok ? "是" : "否"} 重进签收=${gmTouched ? "是" : "否"}`);
      });

      await test.step("S1 RN-1127-0418 外库已开但缺少 idcard_bank 尝试黄金库", async () => {
        // [零 skip] 行守卫不再静默 return：前序前置不足直接按硬失败抛错，保留 failed 行/步骤与截图。
        if (unmetRows.includes(ROW_0418)) {
          const failMsg = `前置未满足： 存在未执行行（${unmetRows.join("、")}），不允许跳过行继续`;
          addStep(testInfo, "行守卫（零 skip）", "failed", failMsg);
          throw new Error(failMsg);
        }
        const vNow = await readVaultState(page);
        if (!vNow?.ok) { rowFailed(testInfo, ROW_0418, "scene", "场景状态不可读"); return; }
        if (!page.isClosed()) await shot(page, testInfo, "03-bank-before-open.png", "尝试黄金库前：银行外库/黄金库现场状态").catch(() => undefined);
        const bankOpen = vNow?.sites?.bank?.phase === "open" && vNow?.doors?.bank?.unlocked === true;
        const bankAttempt = vNow?.sites?.bank?.phase === "attempt";
        const bankFresh = isHeistFreshIdle(vNow, "bank").ok;
        let outer = null;
        if (bankOpen) {
          outer = { ok: true, alreadyOpen: true, ms: 0, trajectory: [], state: vNow };
        } else if (bankAttempt) {
          outer = await waitBankOuterOpen(page, { timeoutMs: 170_000, pollMs: 500 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), trajectory: [], state: null }));
        } else if (bankFresh) {
          const drill = await attemptBankDrill(page, { testInfo, reason: "ROW-349-open-outer" }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140) }));
          obs.outerDrill = { ok: drill.ok, stage: drill.stage ?? null, reason: drill.reason ?? null, invBefore: drill.invBefore ?? null, invAfter: drill.invAfter ?? null, afterPhase: drill.after?.site?.phase ?? null, afterLeft: drill.after?.site?.left ?? null };
          if (!drill.ok) {
            rowFailed(testInfo, ROW_0418, drill.stage === "input" ? "input" : "state", `架设钻机开启外库未进入 attempt（${drill.stage ?? "?"}:${drill.reason ?? "unknown"}）`);
            return;
          }
          outer = await waitBankOuterOpen(page, { timeoutMs: 170_000, pollMs: 500 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), trajectory: [], state: null }));
        } else {
          rowFailed(testInfo, ROW_0418, "state", `银行外库不可开启或非 fresh（bankPhase=${vNow?.sites?.bank?.phase ?? "无"} unlocked=${vNow?.doors?.bank?.unlocked ?? "无"}）`);
          return;
        }
        obs.outer = { ok: outer.ok === true, alreadyOpen: outer.alreadyOpen === true, reason: outer.reason ?? null, ms: outer.ms ?? null, trajectory: outer.trajectory ?? [], state: outer.state ?? null };
        if (!outer.ok) {
          rowFailed(testInfo, ROW_0418, "state", `外库未能开启（${outer.reason ?? "unknown"}）`);
          return;
        }
        if (!page.isClosed()) await shot(page, testInfo, "04-outer-open.png", "银行外库开启（外库门解锁常开）").catch(() => undefined);
        let menuShot = false;
        let afterShot = false;
        const probe = await probeGoldMissingCard(page, {
          testInfo, reason: "ROW-349-0418",
          hooks: {
            onReady: async () => { if (!menuShot && !page.isClosed()) { menuShot = true; await shot(page, testInfo, "01-gold-no-card-menu.png", "外库已开但未持黄金库身份卡时黄金库交互点菜单（架设被阻挡）").catch(() => undefined); } },
            onAfter: async () => { if (!afterShot && !page.isClosed()) { afterShot = true; await shot(page, testInfo, "02-gold-no-card-after.png", "缺身份卡按 E 后黄金库阶段仍 idle（阻挡生效）").catch(() => undefined); } },
          },
        }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140), menu: null }));
        obs.goldMissing = {
          ok: probe.ok, stage: probe.stage ?? null, reason: probe.reason ?? null, prep: probe.prep ?? null,
          menu: probe.menu ?? null, pressError: probe.pressError ?? null,
          phaseBefore: probe.phaseBefore ?? null, phaseAfter: probe.phaseAfter ?? null,
          leftAfter: probe.leftAfter ?? null, doorAfter: probe.doorAfter ?? null, outerDoor: probe.outerDoor ?? null,
          invBefore: probe.invBefore ?? null, invAfter: probe.invAfter ?? null,
          actionAfter: probe.actionAfter ?? null, toastsBefore: probe.toastsBefore ?? [], toastsAfter: probe.toastsAfter ?? [],
          stateBefore: probe.stateBefore ?? null, stateAfter: probe.stateAfter ?? null,
        };
        if (!probe.menu) {
          rowFailed(testInfo, ROW_0418, probe.stage === "state" ? "state" : "input", `黄金库交互点站位/菜单未就绪（${probe.reason ?? "unknown"}）`);
          return;
        }
        summary.rows[ROW_0418] = {
          status: "executed",
          outer: { alreadyOpen: outer.alreadyOpen === true, ms: outer.ms ?? null, phase: outer.state?.sites?.bank?.phase ?? null, door: outer.state?.doors?.bank ?? null },
          blocked: obs.goldMissing.menu?.place?.blocked ?? null,
          missingTool: obs.goldMissing.menu?.place?.missingTool === true,
          text: obs.goldMissing.menu?.place?.text ?? null,
          phaseBefore: obs.goldMissing.phaseBefore, phaseAfter: obs.goldMissing.phaseAfter,
          idcardBefore: obs.goldMissing.invBefore?.idcard_bank ?? null, idcardAfter: obs.goldMissing.invAfter?.idcard_bank ?? null,
          actionAfter: obs.goldMissing.actionAfter, toastsAfter: obs.goldMissing.toastsAfter,
          note: summary.legacyCsvDiff.goldMissing,
        };
        addStep(testInfo, "S1 外库已开缺身份卡尝试黄金库", probe.ok ? "passed" : "failed",
          `外库阶段=${outer.state?.sites?.bank?.phase ?? "无"}（已开=${outer.alreadyOpen ? "是" : "否"} 耗时=${outer.ms ?? "无"}毫秒） 黄金库选项=${obs.goldMissing.menu?.place?.text ?? "无"} 阻挡原因=${obs.goldMissing.menu?.place?.blocked ?? "无"} 缺少工具=${obs.goldMissing.menu?.place?.missingTool ? "是" : "否"} 按E前阶段=${obs.goldMissing.phaseBefore ?? "无"} 按E后阶段=${obs.goldMissing.phaseAfter ?? "无"} 黄金库卡=${obs.goldMissing.invBefore?.idcard_bank ?? "无"}→${obs.goldMissing.invAfter?.idcard_bank ?? "无"} 读条动作=${obs.goldMissing.actionAfter ? JSON.stringify(obs.goldMissing.actionAfter) : "无"} 提示=${(obs.goldMissing.toastsAfter ?? []).join(" / ") || "无"} 原因=${probe.reason ?? probe.pressError ?? "无"}`);
        saveResult(testInfo);
      });

      await test.step("S2 RN-1127-0419 军械库身份卡开权限并搜刮所得", async () => {
        // [零 skip] 行守卫不再静默 return：前序前置不足直接按硬失败抛错，保留 failed 行/步骤与截图。
        if (unmetRows.includes(ROW_0419)) {
          const failMsg = `前置未满足： 存在未执行行（${unmetRows.join("、")}），不允许跳过行继续`;
          addStep(testInfo, "行守卫（零 skip）", "failed", failMsg);
          throw new Error(failMsg);
        }
        const vNow = await readVaultState(page);
        const freshA = isHeistFreshIdle(vNow, "armory");
        if (!freshA.ok) {
          rowFailed(testInfo, ROW_0419, "state", `军械库非可重开初始态（${(freshA.reasons ?? []).join(",")}）`);
          rowFailed(testInfo, ROW_0420, "state", `军械库非可重开初始态（${(freshA.reasons ?? []).join(",")}）`);
          return;
        }
        if (Number(vNow?.inv?.idcard_armory ?? 0) < 1) {
          rowFailed(testInfo, ROW_0419, "inventory", "缺少 idcard_armory（inventory：背包 工具 库存）");
          rowFailed(testInfo, ROW_0420, "state", "军械库未开启（身份卡前置不足）");
          return;
        }
        let menuShot = false;
        let openShot = false;
        const armory = await attemptHeistPlace(page, {
          siteId: ARMORY_SITE, wantPhase: "open", testInfo, reason: "ROW-349-0419-armory",
          hooks: {
            onReady: async () => { if (!menuShot && !page.isClosed()) { menuShot = true; await shot(page, testInfo, "05-armory-menu.png", "军械库案点菜单（使用身份卡可用）").catch(() => undefined); } },
            onPlaced: async () => { if (!openShot && !page.isClosed()) { openShot = true; await shot(page, testInfo, "06-armory-open.png", "军械库身份卡刷卡完成（权限阶段 open/门开）").catch(() => undefined); } },
          },
        }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140) }));
        obs.armory = {
          ok: armory.ok, stage: armory.stage ?? null, reason: armory.reason ?? null, pressError: armory.pressError ?? null,
          prep: armory.prep ? { target: armory.prep.target, stand: armory.prep.stand, menuTitle: armory.prep.menu?.title ?? null, options: armory.prep.menu?.options ?? [] } : null,
          actionSeen: armory.actionSeen ?? null, before: armory.before ?? null, after: armory.after ?? null,
          invBefore: armory.invBefore ?? null, invAfter: armory.invAfter ?? null, ms: armory.ms ?? null,
        };
        if (!armory.ok) {
          const kind = armory.stage === "input" ? "input" : "state";
          addStep(testInfo, "S2 军械库开权限", "failed", `阶段=${armory.stage ?? "无"} 原因=${armory.reason ?? "未知"}`);
          rowFailed(testInfo, ROW_0419, kind, `军械库刷卡未进入 open（${armory.stage ?? "?"}:${armory.reason ?? "unknown"}）`);
          rowFailed(testInfo, ROW_0420, "state", "军械库未开启（前置未满足）");
          return;
        }
        const loot1 = await lootArmoryPileOnce(page, { testInfo, reason: "ROW-349-0419-loot" }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140) }));
        obs.loot1 = loot1;
        if (!loot1.ok && (loot1.stage === "inventory" || loot1.stage === "input")) {
          rowFailed(testInfo, ROW_0419, loot1.stage, `军械库开权限后搜刮未成功（${loot1.stage}:${loot1.reason ?? "unknown"}）`);
          rowFailed(testInfo, ROW_0420, loot1.stage === "inventory" ? "inventory" : "state", "军械库无可用搜刮目标/未就绪（前置未满足）");
          return;
        }
        if (loot1.ok && !page.isClosed()) await shot(page, testInfo, "07-armory-loot.png", "军械库内真实按 E 搜刮一步（背包入包）").catch(() => undefined);
        summary.rows[ROW_0419] = {
          status: "executed",
          armory: { ok: armory.ok, phase: obs.armory?.after?.site?.phase ?? null, door: obs.armory?.after?.door ?? null, invBefore: obs.armory?.invBefore ?? null, invAfter: obs.armory?.invAfter ?? null, ms: obs.armory?.ms ?? null },
          loot: loot1 ? { ok: loot1.ok, pileId: loot1.pileId, pileKind: loot1.pileKind, bagDelta: loot1.bagDelta ?? null, revealed: loot1.revealed ?? null, addedIds: loot1.addedIds ?? [], countDeltas: loot1.countDeltas ?? null, before: loot1.before ?? null, after: loot1.after ?? null, reason: loot1.reason ?? null } : null,
          note: summary.legacyCsvDiff.armory,
        };
        addStep(testInfo, "S2 军械库开权限并搜刮", armory.ok && loot1?.ok ? "passed" : "failed",
          `军械库阶段=${obs.armory?.after?.site?.phase ?? "无"} 军械库门解锁=${obs.armory?.after?.door?.unlocked ? "是" : "否"} 军械库门开=${obs.armory?.after?.door?.open ? "是" : "否"} 身份卡=${obs.armory?.invBefore ?? "无"}→${obs.armory?.invAfter ?? "无"} 搜刮托盘=${loot1?.pileId ?? "无"}(${loot1?.pileKind ?? "无"}) 背包增量=${loot1?.bagDelta ?? "无"} 揭示数=${loot1?.revealed ?? "无"} 获得物品=${JSON.stringify(loot1?.countDeltas ?? {})} 原因=${armory.reason ?? loot1?.reason ?? "无"}`);
        saveResult(testInfo);
      });

      await test.step("S3 RN-1127-0420 进入军械库搜刮并搬走可搬物品", async () => {
        // [零 skip] 行守卫不再静默 return：前序前置不足直接按硬失败抛错，保留 failed 行/步骤与截图。
        if (unmetRows.includes(ROW_0420)) {
          const failMsg = `前置未满足： 存在未执行行（${unmetRows.join("、")}），不允许跳过行继续`;
          addStep(testInfo, "行守卫（零 skip）", "failed", failMsg);
          throw new Error(failMsg);
        }
        const vNow = await readVaultState(page);
        if (vNow?.sites?.armory?.phase !== "open" || vNow?.doors?.armory?.unlocked !== true) {
          rowFailed(testInfo, ROW_0420, "state", `军械库未处于开启状态（phase=${vNow?.sites?.armory?.phase ?? "无"} unlocked=${vNow?.doors?.armory?.unlocked ?? "无"}）`);
          return;
        }
        const loot2 = await lootArmoryPileOnce(page, { testInfo, reason: "ROW-349-0420-loot" }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140) }));
        obs.loot2 = loot2;
        if (!loot2.ok && (loot2.stage === "inventory" || loot2.stage === "input")) {
          rowFailed(testInfo, ROW_0420, loot2.stage, `军械库内搜刮未成功（${loot2.stage}:${loot2.reason ?? "unknown"}）`);
          return;
        }
        if (loot2.ok && !page.isClosed()) await shot(page, testInfo, "08-armory-loot-2.png", "军械库内再搜刮一步（核对背包与托盘）").catch(() => undefined);
        let heldShot = false;
        let dropShot = false;
        const cargo = await carryArmoryCargo(page, {
          testInfo, reason: "ROW-349-0420-cargo",
          hooks: {
            onHeld: async () => { if (!heldShot && !page.isClosed()) { heldShot = true; await shot(page, testInfo, "09-cargo-held.png", "搬起整搬战术装备大货箱并随角色移动（仍手持）").catch(() => undefined); } },
            onDropped: async () => { if (!dropShot && !page.isClosed()) { dropShot = true; await shot(page, testInfo, "10-cargo-dropped.png", "反引号放下大货箱（地面 1 件、目标已拿空）").catch(() => undefined); } },
          },
        }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140) }));
        obs.cargo = {
          ok: cargo.ok, stage: cargo.stage ?? null, reason: cargo.reason ?? null, cargoId: cargo.cargoId ?? null,
          target: cargo.target ?? null, prep: cargo.prep ?? null, pick: cargo.pick ?? null, pickedState: cargo.pickedState ?? null,
          pos: cargo.pos ?? null, tries: cargo.tries ?? [], movedOk: cargo.movedOk === true,
          holdCheck: cargo.holdCheck ?? null, drop: cargo.drop ?? null, afterDrop: cargo.afterDrop ?? null,
          targetAfter: cargo.targetAfter ?? null, conserved: cargo.conserved === true,
          totalBefore: cargo.totalBefore ?? null, totalAfter: cargo.totalAfter ?? null,
        };
        obs.armoryRoom = await readArmoryLoot(page).catch(() => null);
        if (!cargo.ok && (cargo.stage === "inventory" || cargo.stage === "input")) {
          rowFailed(testInfo, ROW_0420, cargo.stage, `军械库可搬大货箱搬运未成功（${cargo.stage}:${cargo.reason ?? "unknown"}）`);
          return;
        }
        summary.rows[ROW_0420] = {
          status: "executed",
          zone: obs.armoryRoom?.playerZones?.map((z) => z.id) ?? [],
          inArmoryRoom: obs.armoryRoom?.inArmoryRoom === true,
          loot: loot2 ? { ok: loot2.ok, pileId: loot2.pileId, bagDelta: loot2.bagDelta ?? null, revealed: loot2.revealed ?? null, addedIds: loot2.addedIds ?? [], countDeltas: loot2.countDeltas ?? null, reason: loot2.reason ?? null } : null,
          cargo: { ok: obs.cargo.ok, cargoId: obs.cargo.cargoId, moved: obs.cargo.pos?.moved ?? null, stillHeld: obs.cargo.holdCheck?.stillHeld === true, drop: obs.cargo.drop?.ok === true, ground: obs.cargo.afterDrop?.ground ?? null, held: obs.cargo.afterDrop?.cargo ?? null, targetLooted: obs.cargo.targetAfter?.looted === true, conserved: obs.cargo.conserved, totalBefore: obs.cargo.totalBefore, totalAfter: obs.cargo.totalAfter, reason: obs.cargo.reason ?? null },
          note: summary.legacyCsvDiff.armory,
        };
        addStep(testInfo, "S3 军械库搜刮并搬走大货箱", loot2?.ok && obs.cargo?.conserved ? "passed" : "failed",
          `所在区域=${(obs.armoryRoom?.playerZones ?? []).map((z) => z.id).join("/") || "无"} 再搜刮背包增量=${loot2?.bagDelta ?? "无"} 揭示数=${loot2?.revealed ?? "无"} 货箱=${obs.cargo?.cargoId ?? "无"} 移动位移=${obs.cargo?.pos?.moved ?? "无"} 仍手持=${obs.cargo?.holdCheck?.stillHeld ? "是" : "否"} 放下成功=${obs.cargo?.drop?.ok ? "是" : "否"} 地面件数=${obs.cargo?.afterDrop?.ground ?? "无"} 总数=${obs.cargo?.totalBefore ?? "无"}→${obs.cargo?.totalAfter ?? "无"} 目标已拿=${obs.cargo?.targetAfter?.looted ? "是" : "否"} 守恒=${obs.cargo?.conserved ? "是" : "否"} 原因=${loot2?.reason ?? obs.cargo?.reason ?? "无"}`);
        saveResult(testInfo);
      });
    } catch (err) {
      log("执行异常", String(err?.message ?? err).slice(0, 200));
      obs.error = String(err?.message ?? err).slice(0, 200);
    } finally {
      try {
        await closeLootIfOpen(page).catch(() => false);
        const m = await readMaskState(page).catch(() => null);
        if (m?.cargo) {
          const cid = String(m.cargo);
          const d = await dropHeldCargoByBackquote(page, { cargoId: cid, testInfo, reason: "ROW-349-cleanup-drop" }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
          obs.cleanupBag = { cargo: cid, drop: d };
        }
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
        for (const [item, base] of [["drill", baselines.drill], ["idcard_bank", baselines.idcard_bank], ["idcard_armory", baselines.idcard_armory]]) {
          const c = await gmCleanupItemToBaseline(page, item, base).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
          cleanups.push({ item, baseline: base, ok: c.ok === true, after: c.after ?? null, reason: c.reason ?? null, actions: c.actions ?? [] });
          summary.gm.push({ action: `gmCleanupItemToBaseline(${item},${base})`, ok: c.ok === true, after: c.after ?? null, reason: c.reason ?? null });
        }
        obs.cleanup = { items: cleanups };
        if (!page.isClosed()) await shot(page, testInfo, "11-restored.png", "收尾：恢复身份/锁血/物品基线后").catch((e) => log("收尾截图失败", String(e?.message ?? e).slice(0, 120)));
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // [零 skip] 末尾汇总只记 failed 步骤，不抛错/不跳过：由后续 unmetRows=[] 与 rows.*.status=executed 硬断言判失败。
    if (unmetRows.length) {
      addStep(testInfo, "Z 前置未满足汇总", "failed", `前置未满足： 存在未执行行（${unmetRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图=${shots.length} 张，异常=${badShots.length} 张；GM 动作=${summary.gm.length} 条`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    // ── 硬断言（只读产品权威状态/DOM 契约）──
    expect(obs.mask?.identity ?? null, "前置应戴面具成为红名（identity=criminal）").toBe("criminal"); // A1
    expect(obs.mask?.masked === true, "前置应已戴面具（masked=true）").toBe(true); // A2
    expect(obs.outer?.state?.sites?.bank?.phase ?? null, "0418 前置银行外库阶段应为 open").toBe("open"); // A3
    expect(obs.outer?.state?.doors?.bank?.unlocked === true, "0418 前置 bank_vault_door 应解锁（unlocked=true）").toBe(true); // A4
    expect(Boolean(obs.goldMissing?.menu?.place?.blocked), "外库已开缺 idcard_bank 时黄金库 place 选项应被阻挡（blocked 非空）").toBe(true); // A5
    expect(obs.goldMissing?.menu?.place?.missingTool === true, "缺 idcard_bank 时黄金库选项应带 missingTool 标记").toBe(true); // A6
    expect(obs.goldMissing?.phaseAfter ?? null, "缺卡按 E 后黄金库阶段应仍为 idle（未被推进）").toBe("idle"); // A7
    expect(Number(obs.goldMissing?.invAfter?.idcard_bank ?? -1), "缺卡操作后 idcard_bank 仍应为 0").toBe(0); // A8
    expect(obs.goldMissing?.actionAfter ?? null, "缺卡按 E 不应启动读条动作（action=null）").toBeNull(); // A9
    expect(obs.armory?.after?.site?.phase ?? null, "军械库使用 idcard_armory 后阶段应推进为 open").toBe("open"); // A10
    expect(obs.armory?.after?.door?.unlocked === true, "军械库开启后 armory_door 应解锁（unlocked=true）").toBe(true); // A11
    expect(obs.armory?.after?.door?.open === true, "军械库开启后 armory_door 应处于打开状态（open=true）").toBe(true); // A12
    expect(Number(obs.armory?.invBefore ?? -1) - Number(obs.armory?.invAfter ?? -1), "开启军械库应消耗 1 张 idcard_armory").toBe(1); // A13
    expect(Boolean(Number(obs.loot1?.bagDelta ?? 0) > 0 && obs.loot1?.bagDelta === obs.loot1?.revealed), "0419 军械库搜刮入包件数应等于托盘揭示数（均 >0）").toBe(true); // A14
    expect(obs.armoryRoom?.inArmoryRoom === true, "0420 应已进入军械库内部（police_armory）").toBe(true); // A15
    expect(Boolean(Number(obs.loot2?.bagDelta ?? 0) > 0 && obs.loot2?.bagDelta === obs.loot2?.revealed), "0420 军械库内搜刮入包件数应等于托盘揭示数（均 >0）").toBe(true); // A16
    expect(obs.cargo?.cargoId ?? null, "0420 应真实搬起大货箱 cargo_equip_case").toBe("cargo_equip_case"); // A17
    expect(Boolean(Number(obs.cargo?.pos?.moved ?? 0) > 0.2 && obs.cargo?.holdCheck?.stillHeld === true), "手持大货箱随角色移动应发生位移（>0.2m）且仍在手持").toBe(true); // A18
    expect(obs.cargo?.conserved === true, "大货箱搬运/放下应数量守恒（手持0+地面1，目标 looted=true）").toBe(true); // A19
    expect(Number(obs.cargo?.totalBefore ?? -1), "搬运前大货箱总数应为 1").toBe(1); // A20
    expect(Number(obs.cargo?.totalAfter ?? -1), "放下后大货箱总数应仍为 1（守恒未复制）").toBe(1); // A21
    expect(summary.rows?.[ROW_0418]?.status ?? null, "RN-1127-0418 行状态应为 executed").toBe("executed"); // A22
    expect(summary.rows?.[ROW_0419]?.status ?? null, "RN-1127-0419 行状态应为 executed").toBe("executed"); // A23
    expect(summary.rows?.[ROW_0420]?.status ?? null, "RN-1127-0420 行状态应为 executed").toBe("executed"); // A24
    expect(unmetRows, "三行均应执行（unmetRows=[]）").toEqual([]); // A25
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A26
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A27
  });
});
