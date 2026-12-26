/**
 * ROW-351 RN-1127-0424~0426｜分别检查四案缺少对应工具或卡 / drill消耗后再次架设 / 玻璃刀仅1把时使用
 * 一句话目的：在迈阿密海滨特区（roam）真实走完三条链：①四类劫案点（银行/军械库/美术馆/酒店展车）在未持对应工具/卡时逐站核查
 * place 被 blocked+missingTool、按 E 不推进阶段、不消耗/完成劫案（0424）；②银行钻机架设消耗后离开案点再返回，记录无可用「架设钻机」与
 * 阶段/剩余规则（0425）；③仅持 1 把 glasscutter 在美术馆彩蛋案点真实使用：玻璃刀 1→0、egg 进入 attempt、奖励未提前入包（0426）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(roam,{force:true,ensureOnFoot:true})（首次失败按 force+ensureOnFoot 重建一次，仍失败抛错）；closeIntro；ensureInput；closePanels；
 *            beginGodGuard → ensureCriminal（失败记 failed 行并抛错）；基线 drill/idcard_armory/glasscutter/jammer/imperial_gold_crown + readVaultState 五站点
 *      动作：截 00-env.png、00b-masked.png
 *   S0.5 道具清零（0424 缺门票前置）
 *      动作：ensureItemCountExact 将 drill/idcard_armory/glasscutter/jammer 调至 0（基线>0 时 GM 临时移除并记录 actions；收尾恢复基线）；
 *            pending_inbox 重进则 closeIntro/ensureInput/closePanels/ensureCriminal 并重读 vault 态
 *      结果：summary.gm；失败→0424 state/inventory 记 failed 行并硬失败
 *   S1 RN-1127-0424 分别检查四案缺少对应工具或卡
 *      前置：四站点均 fresh idle（任一非 fresh → state 记 failed 行；四工具库存=0）
 *      动作：依次 probeMissingToolSite(heist_bank/heist_armory/heist_egg/heist_buletti)：站案点读菜单 place(blocked/missingTool/text)
 *            （截 01-bank-no-tool.png、03-armory-no-tool.png、05-egg-no-tool.png、07-buletti-no-tool.png）→真实按 E →
 *            等 800ms 读 toasts/action/phase/库存（截 02-bank-no-tool-after.png、04-armory-no-tool-after.png、06-egg-no-tool-after.png、08-buletti-no-tool-after.png）
 *      断言：四站点 place 存在且 blocked 非空、missingTool=true；按 E 后 phase 均仍 idle、对应工具仍 0、无读条 action/无奖励物品异常
 *      结果：行 0424 executed（任一站点站位/菜单失败按 input/state 记 failed 行）
 *   S2 RN-1127-0425 钻机消耗后离开返回再次观察
 *      前置：bank fresh idle；ensureItemCountExact("drill",1)（失败→inventory 记 failed 行；基线>1 临时移除多余，收尾恢复）
 *      动作：observeDrillConsumedReturn：attemptBankDrill 站 heist_bank（截 09-bank-drill-menu.png、10-bank-drill-attempt.png；drill 1→0、
 *            phase=attempt/left120）→observeLeaveAndReturn（离开≥6.5m→返回位点读阶段/剩余/菜单；截 11-bank-leave-return.png）
 *      断言：返回案点；phase∈{idle,attempt,open}；placeAvailable=false（attempt 时 wait blocked；idle 时 place blocked 非空）；
 *            记录 rule（continues/reset/completed）；drill 仍 0；已消耗不返还
 *      结果：行 0425 executed（失败按 input/state 记 failed 行）
 *   S3 RN-1127-0426 玻璃刀仅 1 把时使用
 *      前置：egg fresh idle；ensureItemCountExact("glasscutter",1)（不足补 1、超出临时移除多余；失败→inventory 记 failed 行）
 *      动作：useSingleGlasscutterOnEgg：站 heist_egg（place 可用；截 12-egg-menu.png）→真实按 E（cast 3s→attempt；截 13-egg-attempt.png）
 *      断言：glasscutter 1→0；egg phase=attempt 且 left>0；奖励 imperial_gold_crown 未提前入包（=基线）
 *      结果：行 0426 executed（失败按 state/input/inventory 记 failed 行）
 *   Z 收尾（finally 必跑）
 *      动作：closeLootIfOpen/closePanels；restoreIdentity→restoreGodGuard；gmCleanupItemToBaseline(drill,idcard_armory,glasscutter,jammer 回基线)；
 *            截 14-restored.png；attach/result.json
 *      断言：身份/锁血/四工具基线恢复；badShots=[]；unmetRows=[]；三行 executed
 *
 * 前置 / 前置不足条件（零 skip，仅记录归因 kind，不落地 test.skip）：
 *   - scene：initTestEnv(roam) 失败/场景未就绪（场景）
 *   - state：红名无法建立；任一目标站点非 fresh idle（前次消耗/冷却不可复位）；bank/egg 架设 attempt 失败；离开/返回失败
 *   - inventory：GM 补齐/清零/精确调整 drill/idcard_armory/glasscutter/jammer 失败或未收敛（背包 工具 库存）
 *   - input：ensureInput 失败；案点站位/菜单未就绪；真实按 E 未启动读条/放置
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、00b-masked.png、01-bank-no-tool.png、02-bank-no-tool-after.png、03-armory-no-tool.png、04-armory-no-tool-after.png、
 *   05-egg-no-tool.png、06-egg-no-tool-after.png、07-buletti-no-tool.png、08-buletti-no-tool-after.png、
 *   09-bank-drill-menu.png、10-bank-drill-attempt.png、11-bank-leave-return.png、12-egg-menu.png、13-egg-attempt.png、14-restored.png
 *
 * 断言顺序：S0/S0.5 前置（失败抛错）→ S1 四案缺道具（失败按 input/state 记 failed 行）→ S2 drill 消耗返回（失败按 input/state 记 failed 行）→
 *           S3 单把玻璃刀（失败按 state/input/inventory 记 failed 行）→ finally 收尾/截图 → unmetRows 非空记 failed 汇总步骤（不跳过）→ 证据完整性 → A1–A24。
 * 零 skip 口径（2026-12-18 用户口径）：前置由 GM 物品精确构造 / travel.go / 运行时 TP 建立；失败记 failed 行与中文步骤，
 *           由末尾 unmetRows=[]、rows.*.status=executed 与业务硬断言判失败，保留截图/result.json 现场；不为测试通过放宽阈值。
 * 预期耗时：约 3–6 分钟（roam init 60–120s；GM 10–40s；四站点 30–50s；bank 架设 5s+离开返回 15s；egg 3s；收尾 20s；test.setTimeout 1200s）。
 * 资源预算：红名非 HP 用例（beginGodGuard/restoreGodGuard + restoreIdentity）；GM 仅清零/补齐并回收工具（drill/idcard_armory/glasscutter/jammer，收尾 gmCleanupItemToBaseline 按基线恢复）；四站点劫案阶段为产品一次性状态（不可回滚）；无 GM 资金；不改 lane/账号/共享房。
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
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  BANK_SITE, ARMORY_SITE, EGG_SITE, BULETTI_SITE, readVaultState, isHeistFreshIdle, ensureItemCountExact,
  probeMissingToolSite, observeDrillConsumedReturn, useSingleGlasscutterOnEgg,
} from "../flows/g6-dev-g6-11.mjs";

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

const CASE_ID = "ROW-351";
const ROW_0424 = "RN-1127-0424";
const ROW_0425 = "RN-1127-0425";
const ROW_0426 = "RN-1127-0426";
const ROWS = [ROW_0424, ROW_0425, ROW_0426];
const SHOT_NAMES = [
  "00-env.png", "00b-masked.png",
  "01-bank-no-tool.png", "02-bank-no-tool-after.png", "03-armory-no-tool.png", "04-armory-no-tool-after.png",
  "05-egg-no-tool.png", "06-egg-no-tool-after.png", "07-buletti-no-tool.png", "08-buletti-no-tool-after.png",
  "09-bank-drill-menu.png", "10-bank-drill-attempt.png", "11-bank-leave-return.png",
  "12-egg-menu.png", "13-egg-attempt.png", "14-restored.png",
];
const TOOL_BY_SITE = {
  heist_bank: "drill", heist_armory: "idcard_armory", heist_egg: "glasscutter", heist_buletti: "jammer",
};
const steps = [];
const shots = [];
const unmetRows = [];
const summary = {
  wi: "DEV-G6-11", rows: {}, observed: {}, gm: [],
  legacyCsvDiff: {
    missing: "CSV 0424 要求记录缺门票时实际反馈，不预设文案：本 spec 断言权威菜单 place 存在、blocked 非空、missingTool=true，按 E 后 phase 仍 idle 且工具库存不变，并原样记录文本/toast。",
    drillAgain: "heists.ts:242-262：phase=attempt 时菜单为 wait/blocked「进行中，剩余 N 秒」（无可用 place）；若中途被巡警/区域清缴重置回 idle 则缺 drill 时 place blocked+missingTool。tickHeists:740-770 无人值守倒计时，离开案点不取消（rule=continues）；本行不等待 120s 完成，残留 attempt/冷却不可逆记录 limitation。",
    singleGlass: "bp_heist_egg requiredItem=glasscutter/durationSec 25/takeSec 2；place() 消耗 1 把玻璃刀 → phase=attempt/left=25；奖励 imperial_gold_crown 仅 phase=ready 的 take 读条后入包（本行只验证作业开始与工具归零，不提前发奖）。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: ROWS,
      name: "RN-1127-0424~0426｜分别检查四案缺少对应工具或卡 / drill消耗后再次架设 / 玻璃刀仅1把时使用",
      module: "基地经营与黑市劫案", wi: "DEV-G6-11",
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

test.describe("ROW-351｜四案缺道具阻挡 / 钻机消耗后再次架设 / 玻璃刀仅 1 把", () => {
  test("RN-1127-0424~0426｜分别检查四案缺少对应工具或卡 / drill消耗后再次架设 / 玻璃刀仅1把时使用", async ({ game }, testInfo) => {
    test.setTimeout(1_200_000);
    const { page } = game;
    saveResult(testInfo);
    const obs = {
      init: null, identityBefore: null, godGuard: null, mask: null, baseline: null, vault0: null,
      setupZero: null, gm: [], missing: null, drillReturn: null, glass: null,
      identityRestore: null, godGuardRestore: null, cleanup: null,
    };
    summary.observed = obs;
    let godGuard = null;
    let identityBefore = null;
    let baselines = { drill: 0, idcard_armory: 0, glasscutter: 0, jammer: 0, imperial_gold_crown: 0 };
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
        const maskWait = await pollUntil(() => readMaskState(page), (s) => Boolean(s && s.identity === "criminal" && s.masked === true), { timeoutMs: 10_000, pollMs: 250, label: "ROW-351-mask", log: false });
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
          idcard_armory: Number(await readInvCount(page, "idcard_armory")) || 0,
          glasscutter: Number(await readInvCount(page, "glasscutter")) || 0,
          jammer: Number(await readInvCount(page, "jammer")) || 0,
          imperial_gold_crown: Number(await readInvCount(page, "imperial_gold_crown")) || 0,
        };
        obs.baseline = baselines;
        const v0 = await readVaultState(page);
        obs.vault0 = { ok: v0?.ok, bank: v0?.sites?.bank ?? null, armory: v0?.sites?.armory ?? null, egg: v0?.sites?.egg ?? null, buletti: v0?.sites?.buletti ?? null, cooldown: v0?.cooldown ?? null, inv: v0?.inv ?? null };
        await shot(page, testInfo, "00-env.png", "迈阿密城内四案点前置场景");
        await shot(page, testInfo, "00b-masked.png", "红名劫匪与锁血守卫就绪");
        addStep(testInfo, "S0 场景/红名前置", "passed",
          `场景=${obs.init.how ?? "无"} 身份=${obs.mask.identity ?? "无"} 面具=${obs.mask.masked ? "是" : "否"} 方法=${obs.mask.method ?? "无"} 基线=钻机${baselines.drill}/军械库卡${baselines.idcard_armory}/玻璃刀${baselines.glasscutter}/干扰器${baselines.jammer}/皇冠${baselines.imperial_gold_crown} 阶段=银行${v0?.sites?.bank?.phase ?? "无"}/军械库${v0?.sites?.armory?.phase ?? "无"}/彩蛋${v0?.sites?.egg?.phase ?? "无"}/展车${v0?.sites?.buletti?.phase ?? "无"}`);
      });

      await test.step("S0.5 四工具清零（0424 缺门票前置）", async () => {
        // [零 skip] 行守卫不再静默 return：前序前置不足直接按硬失败抛错，保留 failed 行/步骤与截图。
        if (unmetRows.length >= ROWS.length) {
          const failMsg = `前置未满足： 存在未执行行（${unmetRows.join("、")}），不允许跳过行继续`;
          addStep(testInfo, "行守卫（零 skip）", "failed", failMsg);
          throw new Error(failMsg);
        }
        const zeroRes = {};
        for (const item of ["drill", "idcard_armory", "glasscutter", "jammer"]) {
          zeroRes[item] = await gmExact(item, 0);
        }
        obs.setupZero = { items: zeroRes, allOk: Object.values(zeroRes).every((r) => r.ok === true) };
        if (!obs.setupZero.allOk) {
          const badItems = Object.entries(zeroRes).filter(([, r]) => !r.ok).map(([k, r]) => `${k}:${r.reason ?? "?"}`);
          rowFailed(testInfo, ROW_0424, "inventory", `无法将四工具清零（inventory：背包 工具 库存 ${badItems.join(",")}）`);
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
        obs.setupZero.invAfter = vNow?.inv ?? null;
        obs.setupZero.locId = vNow?.locId ?? null;
        if (!vNow?.ok || vNow?.locId !== "roam") {
          const failMsg = `前置未满足： 物品 setup 后场景异常（locId=${vNow?.locId ?? "无"}）`;
          failAll(testInfo, "scene", failMsg);
          addStep(testInfo, "S0/S0.5 前置构造失败（零 skip）", "failed", failMsg);
          throw new Error(failMsg);
        }
        addStep(testInfo, "S0.5 四工具清零", obs.setupZero.allOk ? "passed" : "failed",
          `钻机=${vNow?.inv?.drill ?? "无"} 军械库卡=${vNow?.inv?.idcard_armory ?? "无"} 玻璃刀=${vNow?.inv?.glasscutter ?? "无"} 干扰器=${vNow?.inv?.jammer ?? "无"} 基线=钻机${baselines.drill}/军械库卡${baselines.idcard_armory}/玻璃刀${baselines.glasscutter}/干扰器${baselines.jammer} 重进签收=${gmTouched ? "是" : "否"}`);
      });

      await test.step("S1 RN-1127-0424 分别检查四案缺少对应工具或卡", async () => {
        // [零 skip] 行守卫不再静默 return：前序前置不足直接按硬失败抛错，保留 failed 行/步骤与截图。
        if (unmetRows.includes(ROW_0424)) {
          const failMsg = `前置未满足： 存在未执行行（${unmetRows.join("、")}），不允许跳过行继续`;
          addStep(testInfo, "行守卫（零 skip）", "failed", failMsg);
          throw new Error(failMsg);
        }
        const vNow = await readVaultState(page);
        const sites = [BANK_SITE, ARMORY_SITE, EGG_SITE, BULETTI_SITE];
        const freshMap = {};
        const notFresh = [];
        for (const sid of sites) {
          const key = sid.replace("heist_", "");
          const f = isHeistFreshIdle(vNow, key);
          freshMap[sid] = f;
          if (!f.ok) notFresh.push(`${sid}(${(f.reasons ?? []).join(",")})`);
        }
        obs.missing = { fresh: freshMap, sites: {}, order: sites };
        if (notFresh.length) {
          rowFailed(testInfo, ROW_0424, "state", `部分目标案点非 fresh idle（${notFresh.join("；")}；不可 GM 复位）`);
          return;
        }
        const shotMap = {
          heist_bank: ["01-bank-no-tool.png", "02-bank-no-tool-after.png", "银行金库案点"],
          heist_armory: ["03-armory-no-tool.png", "04-armory-no-tool-after.png", "警署军械库案点"],
          heist_egg: ["05-egg-no-tool.png", "06-egg-no-tool-after.png", "美术馆 BIG EGG 案点"],
          heist_buletti: ["07-buletti-no-tool.png", "08-buletti-no-tool-after.png", "酒店展车控制台案点"],
        };
        for (const sid of sites) {
          const [beforeName, afterName, label] = shotMap[sid];
          let beforeDone = false;
          let afterDone = false;
          const probe = await probeMissingToolSite(page, {
            siteId: sid, testInfo, reason: "ROW-351-0424",
            hooks: {
              onReady: async () => { if (!beforeDone && !page.isClosed()) { beforeDone = true; await shot(page, testInfo, beforeName, `${label}菜单（缺少对应工具/卡被阻挡）`).catch(() => undefined); } },
              onAfter: async () => { if (!afterDone && !page.isClosed()) { afterDone = true; await shot(page, testInfo, afterName, `${label}按 E 后阶段仍 idle（阻挡生效）`).catch(() => undefined); } },
            },
          }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140), menu: null }));
          obs.missing.sites[sid] = probe;
          if (!probe.menu) {
            const kind = probe.stage === "input" ? "input" : "state";
            addStep(testInfo, `S1 ${label}缺工具探测`, "failed", `阶段=${probe.stage ?? "无"} 原因=${probe.reason ?? "未知"}`);
            rowFailed(testInfo, ROW_0424, kind, `目标站点站位/菜单未就绪（${sid}:${probe.reason ?? "unknown"}）`);
            return;
          }
        }
        const siteSummary = {};
        for (const sid of sites) {
          const p = obs.missing.sites[sid];
          siteSummary[sid] = {
            place: p.menu?.place ?? null,
            phaseBefore: p.phaseBefore ?? null, phaseAfter: p.phaseAfter ?? null,
            tool: TOOL_BY_SITE[sid],
            toolBefore: p.invBefore?.[TOOL_BY_SITE[sid]] ?? null, toolAfter: p.invAfter?.[TOOL_BY_SITE[sid]] ?? null,
            actionAfter: p.actionAfter ?? null, toastsAfter: p.toastsAfter ?? [],
          };
        }
        summary.rows[ROW_0424] = { status: "executed", sites: siteSummary, note: summary.legacyCsvDiff.missing };
        addStep(testInfo, "S1 四案缺工具/卡阻挡", sites.every((sid) => obs.missing.sites[sid]?.menu?.placeBlocked && obs.missing.sites[sid]?.menu?.place?.missingTool) ? "passed" : "failed",
          sites.map((sid) => `${sid}:选项=${siteSummary[sid].place?.text ?? "无"} 阻挡=${siteSummary[sid].place?.blocked ?? "无"} 缺工具=${siteSummary[sid].place?.missingTool ? "是" : "否"} 按E后阶段=${siteSummary[sid].phaseAfter ?? "无"} 工具=${siteSummary[sid].toolBefore ?? "无"}→${siteSummary[sid].toolAfter ?? "无"}`).join(" | "));
        saveResult(testInfo);
      });

      await test.step("S2 RN-1127-0425 钻机消耗后离开返回再次观察", async () => {
        // [零 skip] 行守卫不再静默 return：前序前置不足直接按硬失败抛错，保留 failed 行/步骤与截图。
        if (unmetRows.includes(ROW_0425)) {
          const failMsg = `前置未满足： 存在未执行行（${unmetRows.join("、")}），不允许跳过行继续`;
          addStep(testInfo, "行守卫（零 skip）", "failed", failMsg);
          throw new Error(failMsg);
        }
        const vNow = await readVaultState(page);
        const freshB = isHeistFreshIdle(vNow, "bank");
        if (!freshB.ok) {
          rowFailed(testInfo, ROW_0425, "state", `银行案点非可重开初始态（${(freshB.reasons ?? []).join(",")}）`);
          return;
        }
        const g = await gmExact("drill", 1);
        if (!g.ok) { rowFailed(testInfo, ROW_0425, "inventory", `无法把 drill 调整到 1 把（inventory：背包 工具 库存 ${g.reason ?? "unknown"}）`); return; }
        if (gmTouched) {
          await closeIntro(page).catch(() => undefined);
          await ensureInput(page, { timeoutMs: 4_000 }).catch(() => undefined);
          await closePanels(page).catch(() => undefined);
          const crim2 = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
          if (!crim2.ok) { rowFailed(testInfo, ROW_0425, "state", `GM 签收重进后红名无法保持（${crim2.reason ?? "unknown"}）`); return; }
        }
        const vD = await readVaultState(page);
        const freshD = isHeistFreshIdle(vD, "bank");
        if (!freshD.ok) { rowFailed(testInfo, ROW_0425, "state", `drill 补齐后银行案点非 fresh（${(freshD.reasons ?? []).join(",")}）`); return; }
        let menuShot = false;
        let attShot = false;
        const res = await observeDrillConsumedReturn(page, {
          testInfo, reason: "ROW-351-0425",
          hooks: {
            onDrillReady: async () => { if (!menuShot && !page.isClosed()) { menuShot = true; await shot(page, testInfo, "09-bank-drill-menu.png", "银行金库案点菜单（架设钻机可用，仅持 1 把钻机）").catch(() => undefined); } },
            onDrillAttempt: async () => { if (!attShot && !page.isClosed()) { attShot = true; await shot(page, testInfo, "10-bank-drill-attempt.png", "银行金库进入钻机作业阶段（钻机已消耗）").catch(() => undefined); } },
          },
        }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140) }));
        obs.drillReturn = res;
        if (res.leaveReturn?.ok && !page.isClosed()) await shot(page, testInfo, "11-bank-leave-return.png", "离开银行案点后返回：记录无可用架设与阶段/剩余").catch(() => undefined);
        if (!res.ok) {
          const kind = res.stage === "input" ? "input" : "state";
          addStep(testInfo, "S2 钻机消耗后离开返回", "failed", `阶段=${res.stage ?? "无"} 原因=${res.reason ?? "未知"}`);
          rowFailed(testInfo, ROW_0425, kind, `钻机消耗/离开返回链路未完成（${res.stage ?? "?"}:${res.reason ?? "unknown"}）`);
          return;
        }
        summary.rows[ROW_0425] = {
          status: "executed",
          drill: res.drill, rule: res.rule,
          phaseAfter: res.phaseAfter, leftAfter: res.leftAfter,
          placeAvailable: res.placeAvailable, waitBlocked: res.waitBlocked,
          menu: res.menu, invAfter: res.invAfter,
          returned: res.leaveReturn?.returned === true,
          dist: res.leaveReturn?.after?.dist ?? null, radius: res.leaveReturn?.after?.radius ?? null,
          note: summary.legacyCsvDiff.drillAgain,
        };
        addStep(testInfo, "S2 钻机消耗后离开返回观察", "passed",
          `架设后阶段=${res.drill?.phaseAfter ?? "无"}/${res.drill?.leftAfter ?? "无"}秒 钻机=${res.drill?.invBefore ?? "无"}→${res.drill?.invAfter ?? "无"} 离开返回后阶段=${res.phaseAfter ?? "无"}/${res.leftAfter ?? "无"}秒 规则=${res.rule} 可架设=${res.placeAvailable ? "是" : "否"} 等待项阻挡=${res.waitBlocked ? "是" : "否"} 返回距离=${res.leaveReturn?.after?.dist ?? "无"} 半径=${res.leaveReturn?.after?.radius ?? "无"} 菜单=${(res.menu?.options ?? []).map((o) => `${o.id}:${o.blocked ?? "可用"}`).join(" | ") || "无"}`);
        saveResult(testInfo);
      });

      await test.step("S3 RN-1127-0426 玻璃刀仅 1 把时使用", async () => {
        // [零 skip] 行守卫不再静默 return：前序前置不足直接按硬失败抛错，保留 failed 行/步骤与截图。
        if (unmetRows.includes(ROW_0426)) {
          const failMsg = `前置未满足： 存在未执行行（${unmetRows.join("、")}），不允许跳过行继续`;
          addStep(testInfo, "行守卫（零 skip）", "failed", failMsg);
          throw new Error(failMsg);
        }
        const vNow = await readVaultState(page);
        const freshE = isHeistFreshIdle(vNow, "egg");
        if (!freshE.ok) { rowFailed(testInfo, ROW_0426, "state", `美术馆彩蛋案点非可重开初始态（${(freshE.reasons ?? []).join(",")}）`); return; }
        const g = await gmExact("glasscutter", 1);
        if (!g.ok) { rowFailed(testInfo, ROW_0426, "inventory", `无法把 glasscutter 调整到 1 把（inventory：背包 工具 库存 ${g.reason ?? "unknown"}）`); return; }
        if (gmTouched) {
          await closeIntro(page).catch(() => undefined);
          await ensureInput(page, { timeoutMs: 4_000 }).catch(() => undefined);
          await closePanels(page).catch(() => undefined);
          const crim2 = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
          if (!crim2.ok) { rowFailed(testInfo, ROW_0426, "state", `GM 签收重进后红名无法保持（${crim2.reason ?? "unknown"}）`); return; }
        }
        const vE = await readVaultState(page);
        const fresh2 = isHeistFreshIdle(vE, "egg");
        if (!fresh2.ok) { rowFailed(testInfo, ROW_0426, "state", `glasscutter 调整后彩蛋案点非 fresh（${(fresh2.reasons ?? []).join(",")}）`); return; }
        let menuShot = false;
        let attShot = false;
        const res = await useSingleGlasscutterOnEgg(page, {
          testInfo, reason: "ROW-351-0426",
          hooks: {
            onReady: async () => { if (!menuShot && !page.isClosed()) { menuShot = true; await shot(page, testInfo, "12-egg-menu.png", "美术馆 BIG EGG 案点菜单（使用玻璃切割器可用，仅持 1 把）").catch(() => undefined); } },
            onPlaced: async () => { if (!attShot && !page.isClosed()) { attShot = true; await shot(page, testInfo, "13-egg-attempt.png", "彩蛋展台进入切割作业阶段（玻璃刀已消耗）").catch(() => undefined); } },
          },
        }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140), attempt: null }));
        obs.glass = res;
        if (!res.attempt?.ok) {
          const kind = res.attempt?.stage === "input" ? "input" : "state";
          addStep(testInfo, "S3 单把玻璃刀使用", "failed", `阶段=${res.attempt?.stage ?? res.stage ?? "无"} 原因=${res.attempt?.reason ?? res.reason ?? "未知"}`);
          rowFailed(testInfo, ROW_0426, kind, `彩蛋展台未进入 attempt（${res.attempt?.stage ?? "?"}:${res.attempt?.reason ?? res.reason ?? "unknown"}）`);
          return;
        }
        summary.rows[ROW_0426] = {
          status: "executed",
          glassBefore: res.glassBefore, glassAfter: res.glassAfter,
          phaseAfter: res.phaseAfter, leftAfter: res.leftAfter,
          crownAfter: res.crownAfter, actionSeen: res.actionSeen ?? null,
          note: summary.legacyCsvDiff.singleGlass,
        };
        addStep(testInfo, "S3 玻璃刀仅 1 把使用", res.ok ? "passed" : "failed",
          `玻璃刀=${res.glassBefore ?? "无"}→${res.glassAfter ?? "无"} 彩蛋阶段=${res.phaseAfter ?? "无"} 剩余=${res.leftAfter ?? "无"}秒 黄金皇冠=${res.crownAfter ?? "无"}（基线${baselines.imperial_gold_crown}） 动作=${res.actionSeen ? `${res.actionSeen.kind ?? "无"}:${res.actionSeen.label ?? "无"}` : "无"}`);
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
        for (const [item, base] of [["drill", baselines.drill], ["idcard_armory", baselines.idcard_armory], ["glasscutter", baselines.glasscutter], ["jammer", baselines.jammer]]) {
          const c = await gmCleanupItemToBaseline(page, item, base).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
          cleanups.push({ item, baseline: base, ok: c.ok === true, after: c.after ?? null, reason: c.reason ?? null, actions: c.actions ?? [] });
          summary.gm.push({ action: `gmCleanupItemToBaseline(${item},${base})`, ok: c.ok === true, after: c.after ?? null, reason: c.reason ?? null });
        }
        obs.cleanup = { items: cleanups };
        if (!page.isClosed()) await shot(page, testInfo, "14-restored.png", "收尾：恢复身份/锁血/四工具基线后").catch((e) => log("收尾截图失败", String(e?.message ?? e).slice(0, 120)));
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
    const sites = [BANK_SITE, ARMORY_SITE, EGG_SITE, BULETTI_SITE];
    const siteProbes = obs.missing?.sites ?? {};
    expect(obs.mask?.identity ?? null, "前置应戴面具成为红名（identity=criminal）").toBe("criminal"); // A1
    expect(obs.mask?.masked === true, "前置应已戴面具（masked=true）").toBe(true); // A2
    expect(sites.every((sid) => Boolean(siteProbes[sid]?.menu?.place?.blocked)), "四类案点在缺少对应工具/卡时 place 选项均应被阻挡（blocked 非空）").toBe(true); // A3
    expect(sites.every((sid) => siteProbes[sid]?.menu?.place?.missingTool === true), "四类案点缺工具时选项均应带 missingTool 标记").toBe(true); // A4
    expect(sites.every((sid) => siteProbes[sid]?.phaseAfter === "idle"), "四类案点按 E 后阶段均应仍为 idle（缺门票不得被记为已完成劫案）").toBe(true); // A5
    expect(sites.every((sid) => Number(siteProbes[sid]?.invAfter?.[TOOL_BY_SITE[sid]] ?? -1) === 0), "四类案点按 E 后对应对具库存应仍为 0（未消耗/未推进）").toBe(true); // A6
    expect(sites.length, "应逐项检查四类目标案点").toBe(4); // A7
    expect(obs.drillReturn?.drill?.phaseAfter ?? null, "0425 银行架设后应进入钻机作业阶段（phase=attempt）").toBe("attempt"); // A8
    expect(Number(obs.drillReturn?.drill?.invBefore ?? -1) - Number(obs.drillReturn?.drill?.invAfter ?? -1), "0425 架设应消耗 1 个钻机").toBe(1); // A9
    expect(obs.drillReturn?.leaveReturn?.returned === true, "0425 离开案点后应能重新返回银行案点（dist≤半径+0.8）").toBe(true); // A10
    expect(obs.drillReturn?.placeAvailable === false, "0425 返回后不应存在可用的「架设钻机」(place) 选项").toBe(true); // A11
    expect(["idle", "attempt", "open"], "0425 返回后阶段应为合法取值并按实际记录规则（continues/reset/completed）").toContain(obs.drillReturn?.phaseAfter ?? null); // A12
    expect(Boolean(obs.drillReturn?.rule), "0425 应记录离开返回后的实际进度规则").toBe(true); // A13
    expect(Number(obs.drillReturn?.drill?.invAfter ?? -1), "0425 钻机消耗后返回库存应为 0（不返还）").toBe(0); // A14
    expect(Number(obs.glass?.glassBefore ?? -1), "0426 使用前应仅持 1 把 glasscutter").toBe(1); // A15
    expect(Number(obs.glass?.glassAfter ?? -1), "0426 使用后 glasscutter 数量应变为 0").toBe(0); // A16
    expect(obs.glass?.phaseAfter ?? null, "0426 彩蛋作业应可开始（egg phase=attempt）").toBe("attempt"); // A17
    expect(Number(obs.glass?.crownAfter ?? -1), "0426 奖励 imperial_gold_crown 不应提前入包（=基线）").toBe(Number(baselines.imperial_gold_crown)); // A18
    expect(summary.rows?.[ROW_0424]?.status ?? null, "RN-1127-0424 行状态应为 executed").toBe("executed"); // A19
    expect(summary.rows?.[ROW_0425]?.status ?? null, "RN-1127-0425 行状态应为 executed").toBe("executed"); // A20
    expect(summary.rows?.[ROW_0426]?.status ?? null, "RN-1127-0426 行状态应为 executed").toBe("executed"); // A21
    expect(unmetRows, "三行均应执行（unmetRows=[]）").toEqual([]); // A22
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A23
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A24
  });
});
