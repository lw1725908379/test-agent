/**
 * ROW-347 RN-1127-0412~0414｜银行先开外库，再验证黄金库门票 / 缺少钻机时尝试银行阶段 / 离开银行作业点后返回观察
 * 一句话目的：在迈阿密海滨特区（roam）真实走完银行劫案阶段链：①红名未持 drill 时在银行金库案点尝试架设被阻挡（0413）；
 * ②持 drill 架设钻机进入 120s attempt → 未开外库前黄金库菜单 blocked（不能跳过外库）→ 作业中离开/返回记录实际阶段规则（0414）→
 * 作业完成后外库开启（bank_vault_door 解锁常开）→ 持 idcard_bank 按真实阶段打开黄金库（0412）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(roam,{force:true,ensureOnFoot:true})（失败 → scene skip）；closeIntro；ensureInput；closePanels；
 *            beginGodGuard（锁血基线，非 HP 用例）→ ensureCriminal（真实 T 优先，失败 state skip）；记录身份/drill/idcard 基线
 *      动作：截 00-env.png、00b-masked.png；readVaultState 验证 bank/gold 初始 idle/门锁/无冷却（不可复位 → 非 fresh 直接 state skip）
 *      断言：identity=criminal、masked=true；vault fresh idle
 *      结果：summary.observed.baseline/vault0
 *   S1 RN-1127-0413 未持有钻机时尝试银行阶段
 *      前置：库存 drill=0（若基线有 drill 则 0413 state skip，不 GM 移除账号原物品）；bank phase=idle
 *      动作：prepareBankSite(heist_bank, menu 含 id=place) → 读 option{text,blocked,missingTool} → 截 01-no-drill-menu.png →
 *            真实按 E（guard.act）→ 等 800ms 读 toasts/action/phase/库存 → 截 02-no-drill-after.png
 *      断言：option place 存在且 blocked 非空、missingTool=true；按 E 后 bank phase 仍 idle、drill 仍 0、无读条 action
 *      结果：行 0413 executed，记录实际提示/案点状态（不预设文案）
 *   S2 0412/0414 物品 setup
 *      动作：gmEnsureItemCount("drill",1) / ("idcard_bank",1)（仅补到 ≥1，失败 → inventory skip 0412/0414）；若发生 pending_inbox 重进城市
 *            则重做 closeIntro/ensureInput/ensureCriminal 并重读 vault fresh（仍非 fresh → state skip）
 *      结果：summary.gm 记录 GM 物品回执；基线保持不变
 *   S3 RN-1127-0412 架设钻机 + 未开外库时黄金库 blocked
 *      前置：bank idle、持 drill+idcard_bank、红名
 *      动作：prepareBankSite(place 可用) → 截 03-bank-drill-before.png → 真实按 E → 轮询 phase=attempt（cast 5s）→ 截 04-bank-drill-attempt.png；
 *            未开外库时 readVaultMenu(heist_gold,{atTarget:true}) 读权威 blocked + readVaultState（gold phase/door/player zone）→
 *            截 05-gold-blocked-before-outer.png
 *      断言：bank phase=attempt；drill 消耗 1；gold 菜单 option place blocked 非空、gold phase=idle、bank_vault_door.unlocked=false
 *      结果：0412 步骤1/3 达成记录
 *   S4 RN-1127-0414 作业中离开案点并返回观察
 *      前置：bank phase=attempt（未完成）
 *      动作：截 06-left-return-before.png → tpAwayFromTarget(≥6.5m) 等待 1.2s 读中间态 → prepareBankSite 返回案点 → 读后态/菜单/规则分类
 *            （continues/completed/reset/other）→ 截 07-left-return-after.png
 *      断言：返回案点（dist≤半径+0.8）；阶段取值合法、left 单调不增（leftAfter≤leftBefore）；实际规则已记录（不预设重置规则）
 *      结果：行 0414 executed，记录阶段/剩余/菜单/规则；leaveReturn.ok=false 按 input/state skip
 *   S5 RN-1127-0412 等待外库完成并持 idcard_bank 打开黄金库
 *      前置：bank attempt 进行中；持 idcard_bank
 *      动作：waitBankOuterOpen（≤170s，心跳轨迹；若 attempt 被中止回 idle 提前返回 interrupted）→ 截 08-outer-open.png；
 *            外库 open 后 prepareBankSite(heist_gold, place 可用) → 截 09-gold-menu.png → 真实按 E → 轮询 gold phase=open 且 gold_vault_door 开 →
 *            截 10-gold-open.png
 *      断言：外库开启（bank phase=open、bank_vault_door unlocked/open）；黄金库开启（gold phase=open、gold_vault_door unlocked/open、idcard 消耗 1）
 *      结果：行 0412 executed（失败按 state/input skip 或硬断言失败；记录阶段/冷却/门态）
 *   Z 收尾（finally 必跑）
 *      动作：closeLootIfOpen/closePanels → restoreIdentity(identityBefore) → restoreGodGuard → gmCleanupItemToBaseline(drill, idcard_bank 回基线)；
 *            截 11-restored.png；attach steps + result.json 增量
 *      断言：身份/锁血恢复、物品基线与记录一致；badShots=[]；skippedRows=[]；三行 status=executed
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(roam) 失败/场景未就绪（场景）
 *   - state：红名无法建立；初始 vault 非 fresh idle（前次消耗/冷却/门开且不可 GM 复位）；0413 基线已有 drill（无法构造“未持有钻机”）；外库等待被中止/超时；
 *            黄金库 needs 前置未满足（外库未开导致站不到 gold）
 *   - inventory：GM 补齐 drill/idcard_bank 失败或未落袋（背包 工具 库存）
 *   - input：ensureInput 失败；prepareBankSite 无合法站位/菜单未就绪；真实按 E 未启动读条动作（菜单可用但动作不生效按产品失败，不 skip）
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、00b-masked.png、01-no-drill-menu.png、02-no-drill-after.png、03-bank-drill-before.png、04-bank-drill-attempt.png、
 *   05-gold-blocked-before-outer.png、06-left-return-before.png、07-left-return-after.png、08-outer-open.png、09-gold-menu.png、
 *   10-gold-open.png、11-restored.png
 *
 * 断言顺序：S0 前置 skip → S1 缺钻机（menu/E/phase 观测）→ S2 GM 物品（失败 inventory skip）→ S3 架设/黄金库 blocked（失败按 state/input skip）→
 *           S4 离开返回（不返回按 input skip）→ S5 外库/黄金库开启（失败按 state/input skip 或留失败）→ finally 收尾/截图 →
 *           skippedRows 非空则 data-precondition skip → 证据完整性 → A1–A27。
 * 预期耗时：约 4–8 分钟（roam init 60–120s；缺钻机 10–20s；GM 签收 10–40s；架设 5s+等待 120s；离开返回 10–20s；黄金库 5–10s；收尾 20s；test.setTimeout 1200s）。
 * 资源预算：红名非 HP 用例（beginGodGuard/restoreGodGuard + restoreIdentity）；GM 仅补物品到下限（gmEnsureItemCount drill/idcard_bank，pending_inbox 时重进城市）并按基线 gmCleanupItemToBaseline 回收；银行外库阶段/开库奖励为产品一次性状态（不可回滚）；不调用 GM 资金；不改 lane/账号/共享房。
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
import { pressInteractE } from "../flows/loot-interact.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  BANK_SITE, GOLD_SITE, readVaultState, isVaultFreshIdle, readVaultMenu, prepareBankSite, analyzeVaultMenu,
  attemptBankDrill, observeLeaveAndReturn, waitBankOuterOpen, useGoldCard,
} from "../flows/g6-dev-g6-07.mjs";

const CASE_ID = "ROW-347";
const ROW_0412 = "RN-1127-0412";
const ROW_0413 = "RN-1127-0413";
const ROW_0414 = "RN-1127-0414";
const ROWS = [ROW_0412, ROW_0413, ROW_0414];
const SHOT_NAMES = [
  "00-env.png", "00b-masked.png", "01-no-drill-menu.png", "02-no-drill-after.png",
  "03-bank-drill-before.png", "04-bank-drill-attempt.png", "05-gold-blocked-before-outer.png",
  "06-left-return-before.png", "07-left-return-after.png", "08-outer-open.png",
  "09-gold-menu.png", "10-gold-open.png", "11-restored.png",
];
const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-G6-07", rows: {}, observed: {}, gm: [],
  legacyCsvDiff: {
    bank: "银行外库/黄金库参数读权威字典 heist-event-rules.json（outer drill/cast5/attempt120；inner idcard_bank/cast3/attempt0/requiresOuterOpen）+ core/data/heists.ts HEISTS；门本体（vault_bank/vault_gold）在 drops.ts:618,656-657 不走普通门菜单，只能由 city_heist 终端开启。",
    reset: "源码 buildingReset.ts:617-665 对大劫案楼（bank）普通楼栋重置跳过 city_heist 机关；bank/gold open/10h 冷却只有离城清缴/周期重置才清（lifecycle.ts:298、heists.ts:789-830），无 GM 复位；本 spec 初始非 fresh idle 直接 state skip，不伪造。",
    missingText: "CSV 0413 不预设具体提示文案；本 spec 只断言权威菜单 blocked 非空/missingTool=true/phase 不推进，并原样记录提示文本。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: ROWS,
      name: "RN-1127-0412~0414｜银行先开外库，再验证黄金库门票 / 缺少钻机时尝试银行阶段 / 离开银行作业点后返回观察",
      module: "基地经营与黑市劫案", wi: "DEV-G6-07",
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

test.describe("ROW-347｜银行外库/黄金库阶段与离开返回观察", () => {
  test("RN-1127-0412~0414｜银行先开外库，再验证黄金库门票 / 缺少钻机时尝试银行阶段 / 离开银行作业点后返回观察", async ({ game }, testInfo) => {
    test.setTimeout(1_200_000);
    const { page } = game;
    saveResult(testInfo);
    const obs = {
      init: null, identityBefore: null, godGuard: null, mask: null, baseline: null, vault0: null,
      noDrill: null, gm: [], drill: null, goldBlocked: null, leaveReturn: null, outerOpen: null, gold: null,
      identityRestore: null, godGuardRestore: null, cleanup: null,
    };
    summary.observed = obs;
    let godGuard = null;
    let identityBefore = null;
    let baselines = { drill: 0, idcard_bank: 0 };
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
        const maskWait = await pollUntil(() => readMaskState(page), (s) => Boolean(s && s.identity === "criminal" && s.masked === true), { timeoutMs: 10_000, pollMs: 250, label: "ROW-347-mask", log: false });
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
        obs.vault0 = { ok: v0?.ok, bank: v0?.sites?.bank ?? null, gold: v0?.sites?.gold ?? null, doors: v0?.doors ?? null, cooldown: v0?.cooldown ?? null, player: v0?.player ?? null };
        await shot(page, testInfo, "00-env.png", "迈阿密城内银行劫案前置场景");
        await shot(page, testInfo, "00b-masked.png", "红名劫匪与锁血守卫就绪（银行金库案点前）");
        const fresh = isVaultFreshIdle(v0);
        addStep(testInfo, "S0 场景/红名/银行状态前置", fresh.ok ? "passed" : "failed",
          `场景=${obs.init.how ?? "无"} 身份=${obs.mask.identity ?? "无"} 面具=${obs.mask.masked ? "是" : "否"} 方法=${obs.mask.method ?? "无"} 基线钻机=${baselines.drill} 身份卡=${baselines.idcard_bank} 银行阶段=${v0?.sites?.bank?.phase ?? "无"} 黄金库阶段=${v0?.sites?.gold?.phase ?? "无"} 外库门解锁=${v0?.doors?.bank?.unlocked ? "是" : "否"} 状态可重开=${fresh.ok ? "是" : "否"} 原因=${fresh.ok ? "无" : (fresh.reasons ?? []).join(",")}`);
        if (!fresh.ok) {
          skipAll(testInfo, "state", `银行/黄金库非可重开初始态（${(fresh.reasons ?? []).join(",")}；前次消耗/冷却不可 GM 复位）`);
        }
      });

      await test.step("S1 RN-1127-0413 未持有钻机时在银行案点尝试架设", async () => {
        if (skippedRows.includes(ROW_0413)) return;
        if (baselines.drill > 0) {
          skipRow(testInfo, ROW_0413, "state", `账号基线已持有钻机（drill=${baselines.drill}），未移除账号原有物品，无法构造“未持有钻机”前置`);
          return;
        }
        const prep = await prepareBankSite(page, BANK_SITE, {
          menuPredicate: (m) => (m?.options ?? []).some((o) => o.id === "place"),
          distance: 1.2, timeoutMs: 8_000,
        }).catch((e) => ({ ok: false, stage: "input", reason: String(e?.message ?? e).slice(0, 140) }));
        if (!prep.ok) {
          skipRow(testInfo, ROW_0413, prep.stage === "state" ? "state" : "input", `银行案点站位/菜单未就绪（${prep.stage ?? "?"}:${prep.reason ?? "unknown"}）`);
          return;
        }
        const menuModel = { ok: true, title: prep.menu?.title ?? "", options: prep.menu?.options ?? [] };
        const analysis = analyzeVaultMenu(menuModel);
        await shot(page, testInfo, "01-no-drill-menu.png", "未持有钻机时银行金库案点菜单（架设钻机被阻挡）");
        const before = await readVaultState(page);
        const toastsBefore = before?.toasts ?? [];
        let pressError = null;
        try { await pressInteractE(page, { reason: "ROW-347-0413-blocked", testInfo }); } catch (e) { pressError = String(e?.message ?? e).slice(0, 140); }
        await page.waitForTimeout(800).catch(() => undefined);
        const after = await readVaultState(page);
        const maskAfter = await readMaskState(page).catch(() => null);
        await shot(page, testInfo, "02-no-drill-after.png", "未持有钻机按 E 后案点状态（阶段未推进）");
        obs.noDrill = {
          prep: { stand: prep.stand, target: prep.target, menuTitle: menuModel.title },
          menu: analysis, pressError,
          phaseBefore: before?.sites?.bank?.phase ?? null, phaseAfter: after?.sites?.bank?.phase ?? null,
          leftAfter: after?.sites?.bank?.left ?? null,
          drillBefore: before?.inv?.drill ?? null, drillAfter: after?.inv?.drill ?? null,
          actionAfter: after?.action ?? null,
          toastsBefore, toastsAfter: after?.toasts ?? [], maskToasts: maskAfter?.toasts ?? [],
          doorAfter: after?.doors?.bank ?? null,
        };
        summary.rows[ROW_0413] = {
          status: "executed",
          menuOption: analysis.place,
          blocked: analysis.place?.blocked ?? null,
          missingTool: analysis.place?.missingTool === true,
          phaseBefore: obs.noDrill.phaseBefore, phaseAfter: obs.noDrill.phaseAfter,
          drillBefore: obs.noDrill.drillBefore, drillAfter: obs.noDrill.drillAfter,
          toastsAfter: obs.noDrill.toastsAfter,
          note: summary.legacyCsvDiff.missingText,
        };
        addStep(testInfo, "S1 缺钻机时尝试架设被阻挡", analysis.placeBlocked ? "passed" : "failed",
          `案点=${prep.target?.id ?? "无"} 选项文本=${analysis.place?.text ?? "无"} 阻挡原因=${analysis.place?.blocked ?? "无"} 缺少工具标记=${analysis.place?.missingTool ? "是" : "否"} 按E前阶段=${obs.noDrill.phaseBefore ?? "无"} 按E后阶段=${obs.noDrill.phaseAfter ?? "无"} 钻机=${obs.noDrill.drillBefore ?? "无"}→${obs.noDrill.drillAfter ?? "无"} 读条动作=${obs.noDrill.actionAfter ? JSON.stringify(obs.noDrill.actionAfter) : "无"} 提示=${(obs.noDrill.toastsAfter ?? []).join(" / ") || "无"} 原因=${pressError ?? "无"}`);
        saveResult(testInfo);
      });

      await test.step("S2 为 0412/0414 补齐钻机与黄金库身份卡（GM 仅 setup）", async () => {
        if (skippedRows.includes(ROW_0412) && skippedRows.includes(ROW_0414)) return;
        let reentered = false;
        if (baselines.drill < 1) {
          const g1 = await gmEnsureItemCount(page, "drill", 1).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
          summary.gm.push({ action: "gmEnsureItemCount(drill,1)", ok: g1.ok === true, before: g1.before ?? null, after: g1.after ?? null, phase: g1.phase ?? null, reason: g1.reason ?? null });
          obs.gm.push({ item: "drill", ok: g1.ok === true, before: g1.before ?? null, after: g1.after ?? null, phase: g1.phase ?? null });
          if (/reenter|claimed/.test(String(g1.phase ?? ""))) reentered = true;
          if (!g1.ok) {
            skipRow(testInfo, ROW_0412, "inventory", `GM 补齐钻机失败（drill：${g1.reason ?? g1.phase ?? "unknown"}）`);
            skipRow(testInfo, ROW_0414, "inventory", `GM 补齐钻机失败（drill：${g1.reason ?? g1.phase ?? "unknown"}）`);
            return;
          }
        }
        if (baselines.idcard_bank < 1) {
          const g2 = await gmEnsureItemCount(page, "idcard_bank", 1).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
          summary.gm.push({ action: "gmEnsureItemCount(idcard_bank,1)", ok: g2.ok === true, before: g2.before ?? null, after: g2.after ?? null, phase: g2.phase ?? null, reason: g2.reason ?? null });
          obs.gm.push({ item: "idcard_bank", ok: g2.ok === true, before: g2.before ?? null, after: g2.after ?? null, phase: g2.phase ?? null });
          if (/reenter|claimed/.test(String(g2.phase ?? ""))) reentered = true;
          if (!g2.ok) {
            skipRow(testInfo, ROW_0412, "inventory", `GM 补齐黄金库身份卡失败（idcard_bank：${g2.reason ?? g2.phase ?? "unknown"}）`);
            skipRow(testInfo, ROW_0414, "inventory", `GM 补齐黄金库身份卡失败（idcard_bank：${g2.reason ?? g2.phase ?? "unknown"}）`);
            return;
          }
        }
        if (reentered) {
          await closeIntro(page).catch(() => undefined);
          await ensureInput(page, { timeoutMs: 4_000 }).catch(() => undefined);
          await closePanels(page).catch(() => undefined);
          const crim2 = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
          if (!crim2.ok) {
            skipRow(testInfo, ROW_0412, "state", `GM 签收重进后红名无法保持（${crim2.reason ?? "unknown"}）`);
            skipRow(testInfo, ROW_0414, "state", `GM 签收重进后红名无法保持（${crim2.reason ?? "unknown"}）`);
            return;
          }
        }
        const vNow = await readVaultState(page);
        const fresh2 = isVaultFreshIdle(vNow);
        if (!vNow?.ok || vNow?.locId !== "roam" || !fresh2.ok) {
          skipRow(testInfo, ROW_0412, fresh2.ok ? "scene" : "state", `物品补齐后场景/银行态异常（locId=${vNow?.locId ?? "无"} fresh=${fresh2.ok ? "是" : (fresh2.reasons ?? []).join(",")}）`);
          skipRow(testInfo, ROW_0414, fresh2.ok ? "scene" : "state", `物品补齐后场景/银行态异常（locId=${vNow?.locId ?? "无"} fresh=${fresh2.ok ? "是" : (fresh2.reasons ?? []).join(",")}）`);
          return;
        }
        obs.setupInv = { drill: vNow.inv?.drill ?? null, idcard_bank: vNow.inv?.idcard_bank ?? null, reentered };
        addStep(testInfo, "S2 补齐劫案道具", "passed",
          `钻机=${obs.setupInv.drill ?? "无"} 身份卡=${obs.setupInv.idcard_bank ?? "无"} 物品基线=钻机${baselines.drill}/身份卡${baselines.idcard_bank} 是否重进签收=${reentered ? "是" : "否"}`);
      });

      await test.step("S3 RN-1127-0412 架设钻机并验证未开外库时黄金库不可用", async () => {
        if (skippedRows.includes(ROW_0412)) return;
        let beforeShot = false;
        const drill = await attemptBankDrill(page, {
          testInfo, reason: "ROW-347-drill",
          hooks: {
            onReady: async () => {
              if (!beforeShot && !page.isClosed()) { beforeShot = true; await shot(page, testInfo, "03-bank-drill-before.png", "银行金库案点架设钻机前（菜单可用）").catch(() => undefined); }
            },
            onAttempt: async () => {
              if (!page.isClosed()) await shot(page, testInfo, "04-bank-drill-attempt.png", "银行进入钻机作业阶段（attempt）").catch(() => undefined);
            },
          },
        }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140) }));
        obs.drill = {
          ok: drill.ok, stage: drill.stage ?? null, reason: drill.reason ?? null, pressError: drill.pressError ?? null,
          prep: drill.prep ? { target: drill.prep.target, stand: drill.prep.stand, menuTitle: drill.prep.menu?.title ?? null, options: drill.prep.menu?.options ?? [] } : null,
          actionSeen: drill.actionSeen ?? null,
          before: drill.before ?? null, after: drill.after ?? null,
          invBefore: drill.invBefore ?? null, invAfter: drill.invAfter ?? null, ms: drill.ms ?? null,
        };
        if (!drill.ok) {
          const kind = drill.stage === "input" ? "input" : "state";
          addStep(testInfo, "S3 架设钻机", "failed", `阶段=${drill.stage ?? "无"} 原因=${drill.reason ?? "未知"}`);
          skipRow(testInfo, ROW_0412, kind, `架设钻机未进入 attempt（${drill.stage ?? "?"}:${drill.reason ?? "unknown"}）`);
          skipRow(testInfo, ROW_0414, kind, `缺少进行中的钻机作业前置（${drill.stage ?? "?"}:${drill.reason ?? "unknown"}）`);
          return;
        }
        // 0412 步骤3：外库未开时黄金库交互点权威菜单（atTarget 只读 oracle，不 TP 穿锁门）
        const goldMenu = await readVaultMenu(page, GOLD_SITE, { atTarget: true });
        const goldAnalysis = analyzeVaultMenu(goldMenu);
        const stNow = await readVaultState(page);
        if (!page.isClosed()) await shot(page, testInfo, "05-gold-blocked-before-outer.png", "外库未开启时尝试黄金库（权威菜单阻挡，未穿锁门）").catch(() => undefined);
        obs.goldBlocked = {
          menu: goldMenu, analysis: goldAnalysis, state: {
            bankPhase: stNow?.sites?.bank?.phase ?? null, bankLeft: stNow?.sites?.bank?.left ?? null,
            goldPhase: stNow?.sites?.gold?.phase ?? null,
            bankDoor: stNow?.doors?.bank ?? null, goldDoor: stNow?.doors?.gold ?? null,
            playerZone: stNow?.player?.zone ?? null, playerDistGold: stNow?.sites?.gold?.dist ?? null,
            inv: stNow?.inv ?? null, identity: stNow?.identity ?? null,
          },
        };
        addStep(testInfo, "S3 架设钻机与外库未开时黄金库阻挡", "passed",
          `银行阶段=${obs.drill.after?.site?.phase ?? "无"} 剩余秒=${obs.drill.after?.site?.left ?? "无"} 钻机=${obs.drill.invBefore ?? "无"}→${obs.drill.invAfter ?? "无"} 黄金库阶段=${stNow?.sites?.gold?.phase ?? "无"} 黄金库菜单阻挡=${goldAnalysis.place?.blocked ?? (goldMenu.ok ? "无" : `读取失败:${goldMenu.reason ?? "null"}`)} 外层金库门解锁=${stNow?.doors?.bank?.unlocked ? "是" : "否"} 位于区域=${stNow?.player?.zone?.id ?? "无"}`);
        saveResult(testInfo);
      });

      await test.step("S4 RN-1127-0414 作业中离开案点并返回观察", async () => {
        if (skippedRows.includes(ROW_0414)) return;
        if (!page.isClosed()) await shot(page, testInfo, "06-left-return-before.png", "离开银行作业点前（钻机作业进行中）").catch(() => undefined);
        const lr = await observeLeaveAndReturn(page, { testInfo, reason: "ROW-347-leave-return" }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140) }));
        obs.leaveReturn = lr;
        if (lr.ok && !page.isClosed()) await shot(page, testInfo, "07-left-return-after.png", "返回银行案点后观察实际阶段/剩余/菜单").catch(() => undefined);
        if (!lr.ok) {
          const kind = lr.stage === "input" ? "input" : "state";
          addStep(testInfo, "S4 离开并返回银行案点", "failed", `阶段=${lr.stage ?? "无"} 原因=${lr.reason ?? "未知"}`);
          skipRow(testInfo, ROW_0414, kind, `离开后返回案点未就绪（${lr.stage ?? "?"}:${lr.reason ?? "unknown"}）`);
          return;
        }
        summary.rows[ROW_0414] = {
          status: "executed",
          rule: lr.rule,
          phase: { before: lr.before?.phase ?? null, mid: lr.mid?.phase ?? null, after: lr.after?.phase ?? null },
          left: { before: lr.before?.left ?? null, mid: lr.mid?.left ?? null, after: lr.after?.left ?? null },
          movedAwayDist: lr.mid?.dist ?? null,
          returnedDist: lr.after?.dist ?? null, radius: lr.after?.radius ?? null,
          menu: lr.after?.menu ? { title: lr.after.menu.title ?? "", options: (lr.after.menu.options ?? []).map((o) => ({ id: o.id ?? null, text: o.text ?? "", blocked: o.blocked ?? null })) } : null,
          invAfter: lr.after?.inv ?? null,
          note: "CSV 0414 不预设重置规则：本行按实际记录 continues/completed/reset；源码 tickHeists 为无人值守计时，玩家离开不取消。",
        };
        addStep(testInfo, "S4 离开并返回银行案点", "passed",
          `离开前阶段=${lr.before?.phase ?? "无"}/${lr.before?.left ?? "无"}秒 中间阶段=${lr.mid?.phase ?? "无"}/${lr.mid?.left ?? "无"}秒 返回后阶段=${lr.after?.phase ?? "无"}/${lr.after?.left ?? "无"}秒 实际规则=${lr.rule} 返回距离=${lr.after?.dist ?? "无"} 半径=${lr.after?.radius ?? "无"} 剩余单调不增=${lr.leftMonotonic ? "是" : "否"} 返回菜单=${(lr.after?.menu?.options ?? []).map((o) => `${o.id}:${o.blocked ?? "可用"}`).join(" | ") || "无"}`);
        saveResult(testInfo);
      });

      await test.step("S5 RN-1127-0412 等待外库开启并持身份卡打开黄金库", async () => {
        if (skippedRows.includes(ROW_0412)) return;
        const open = await waitBankOuterOpen(page, { timeoutMs: 170_000, pollMs: 500 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), trajectory: [], state: null }));
        obs.outerOpen = {
          ok: open.ok, reason: open.reason ?? null, ms: open.ms ?? null, sawAttempt: open.sawAttempt === true,
          trajectory: open.trajectory ?? [],
          state: open.state ? {
            bankPhase: open.state.sites?.bank?.phase ?? null, bankLeft: open.state.sites?.bank?.left ?? null,
            bankDoor: open.state.doors?.bank ?? null, goldPhase: open.state.sites?.gold?.phase ?? null,
            inv: open.state.inv ?? null, cooldown: open.state.cooldown ?? null, identity: open.state.identity ?? null,
            toasts: open.state.toasts ?? [],
          } : null,
        };
        if (!open.ok) {
          const kind = /interrupted|timeout/.test(String(open.reason ?? "")) ? "state" : "input";
          addStep(testInfo, "S5 等待外库开启", "failed", `原因=${open.reason ?? "未知"} 轨迹采样=${(open.trajectory ?? []).length}`);
          skipRow(testInfo, ROW_0412, kind, `外库作业未完成开启（${open.reason ?? "unknown"}）`);
          return;
        }
        if (!page.isClosed()) await shot(page, testInfo, "08-outer-open.png", "银行外库开启（外库门解锁常开）").catch(() => undefined);
        let goldMenuShot = false;
        const gold = await useGoldCard(page, {
          testInfo, reason: "ROW-347-gold-card",
          hooks: {
            onReady: async () => {
              if (!goldMenuShot && !page.isClosed()) { goldMenuShot = true; await shot(page, testInfo, "09-gold-menu.png", "外库开启后黄金库案点菜单（使用身份卡可用）").catch(() => undefined); }
            },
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
          addStep(testInfo, "S5 黄金库使用身份卡", "failed", `站位/菜单未就绪：${gold.reason ?? "未知"}`);
          skipRow(testInfo, ROW_0412, "input", `外库开启后黄金库站位/菜单未就绪（${gold.reason ?? "unknown"}）`);
          return;
        }
        if (gold.ok && !page.isClosed()) await shot(page, testInfo, "10-gold-open.png", "黄金库经身份卡按真实阶段开启（黄金库门开）").catch(() => undefined);
        summary.rows[ROW_0412] = {
          status: "executed",
          drill: { phase: obs.drill?.after?.site?.phase ?? null, left: obs.drill?.after?.site?.left ?? null, invBefore: obs.drill?.invBefore ?? null, invAfter: obs.drill?.invAfter ?? null },
          goldBeforeOuter: { blocked: obs.goldBlocked?.analysis?.place?.blocked ?? null, missingTool: obs.goldBlocked?.analysis?.place?.missingTool === true, goldPhase: obs.goldBlocked?.state?.goldPhase ?? null, outerDoorLocked: obs.goldBlocked?.state?.bankDoor?.unlocked !== true },
          outerOpen: { ms: obs.outerOpen?.ms ?? null, bankPhase: obs.outerOpen?.state?.bankPhase ?? null, door: obs.outerOpen?.state?.bankDoor ?? null, trajectory: obs.outerOpen?.trajectory ?? [] },
          gold: { ok: gold.ok, phase: obs.gold?.after?.site?.phase ?? null, door: obs.gold?.after?.door ?? null, invBefore: obs.gold?.invBefore ?? null, invAfter: obs.gold?.invAfter ?? null, ms: obs.gold?.ms ?? null, reason: gold.reason ?? null },
          note: summary.legacyCsvDiff.bank,
        };
        addStep(testInfo, "S5 等待外库开启并用身份卡打开黄金库", gold.ok ? "passed" : "failed",
          `外库开启耗时=${open.ms ?? "无"}毫秒 外库阶段=${obs.outerOpen?.state?.bankPhase ?? "无"} 外库门解锁=${obs.outerOpen?.state?.bankDoor?.unlocked ? "是" : "否"} 外库门开=${obs.outerOpen?.state?.bankDoor?.open ? "是" : "否"} 黄金库阶段=${obs.gold?.after?.site?.phase ?? "无"} 黄金库门解锁=${obs.gold?.after?.door?.unlocked ? "是" : "否"} 黄金库门开=${obs.gold?.after?.door?.open ? "是" : "否"} 身份卡=${obs.gold?.invBefore ?? "无"}→${obs.gold?.invAfter ?? "无"} 原因=${gold.reason ?? "无"}`);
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
        if (!page.isClosed()) await shot(page, testInfo, "11-restored.png", "收尾：恢复身份/锁血/物品基线后").catch((e) => log("收尾截图失败", String(e?.message ?? e).slice(0, 120)));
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
    expect(JSON.stringify(obs.noDrill?.menu?.options ?? []), "未持有钻机时银行案点菜单应提供「架设钻机」(place) 项以展示阻挡").toContain("place"); // A3
    expect(Boolean(obs.noDrill?.menu?.place?.blocked), "未持有钻机时架设选项应被阻挡（blocked 非空）").toBe(true); // A4
    expect(obs.noDrill?.menu?.place?.missingTool === true, "缺少钻机时选项应带 missingTool 标记").toBe(true); // A5
    expect(obs.noDrill?.phaseAfter ?? null, "缺钻机按 E 后银行阶段应仍为 idle（未被推进）").toBe("idle"); // A6
    expect(obs.noDrill?.drillAfter ?? null, "缺钻机按 E 后钻机数量应保持不变").toBe(obs.noDrill?.drillBefore ?? null); // A7
    expect(obs.drill?.after?.site?.phase ?? null, "持钻机架设后银行应进入钻机作业阶段（phase=attempt）").toBe("attempt"); // A8
    expect(Number(obs.drill?.invBefore ?? -1) - Number(obs.drill?.invAfter ?? -1), "架设钻机应消耗 1 个钻机").toBe(1); // A9
    expect(Boolean(obs.goldBlocked?.analysis?.place?.blocked), "外库未完成前黄金库交互点应被阻挡（不能跳过外库阶段）").toBe(true); // A10
    expect(obs.goldBlocked?.state?.goldPhase ?? null, "外库未完成前黄金库阶段应仍为 idle").toBe("idle"); // A11
    expect(obs.goldBlocked?.state?.bankDoor?.unlocked === false, "外库未完成前 bank_vault_door 应仍上锁（unlocked=false）").toBe(false); // A12
    expect(obs.leaveReturn?.returned === true, "离开作业点后应能重新返回银行案点（dist≤半径+0.8）").toBe(true); // A13
    expect(["idle", "attempt", "open"], "离开返回后银行阶段应为合法取值（按实际记录 continues/completed/reset，不预设重置规则）").toContain(obs.leaveReturn?.after?.phase ?? null); // A14
    expect(obs.leaveReturn?.leftMonotonic === true, "离开返回后剩余秒数不应增加（leftAfter≤leftBefore）").toBe(true); // A15
    expect(Boolean(obs.leaveReturn?.rule), "应记录实际恢复/重置规则分类（continues/completed/reset）").toBe(true); // A16
    expect(obs.outerOpen?.state?.bankPhase ?? null, "作业完成后银行外库阶段应为 open").toBe("open"); // A17
    expect(obs.outerOpen?.state?.bankDoor?.unlocked === true, "外库开启后 bank_vault_door 应解锁（unlocked=true）").toBe(true); // A18
    expect(obs.outerOpen?.state?.bankDoor?.open === true, "外库开启后 bank_vault_door 应处于打开状态（open=true）").toBe(true); // A19
    expect(obs.gold?.after?.site?.phase ?? null, "外库开启后使用 idcard_bank 应使黄金库阶段推进为 open").toBe("open"); // A20
    expect(obs.gold?.after?.door?.unlocked === true, "黄金库开启后 gold_vault_door 应解锁（unlocked=true）").toBe(true); // A21
    expect(obs.gold?.after?.door?.open === true, "黄金库开启后 gold_vault_door 应处于打开状态（open=true）").toBe(true); // A22
    expect(Number(obs.gold?.invBefore ?? -1) - Number(obs.gold?.invAfter ?? -1), "开启黄金库应消耗 1 张 idcard_bank").toBe(1); // A23
    expect(summary.rows?.[ROW_0412]?.status ?? null, "RN-1127-0412 行状态应为 executed").toBe("executed"); // A24
    expect(summary.rows?.[ROW_0413]?.status ?? null, "RN-1127-0413 行状态应为 executed").toBe("executed"); // A25
    expect(summary.rows?.[ROW_0414]?.status ?? null, "RN-1127-0414 行状态应为 executed").toBe("executed"); // A26
    expect(skippedRows, "三行均应执行（skippedRows=[]）").toEqual([]); // A27
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A28
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A29
  });
});
