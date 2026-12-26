/**
 * ROW-482 RN-1127-0144~0146｜有minidrill时出现钻开选项 → 钻开进度完成后可搜刮 → 无minidrill时钻开不可用
 * 一句话目的：在迈阿密（roam）用红名劫匪真实验证 minidrill 保险箱三态：① 持有 minidrill 时菜单出现可用「架设钻机」；② 选择钻开后架设读条完成、保险箱打开并可搜刮（搜索/打开选项可用）且背包 minidrill 减少 1；③ 无 minidrill 时「架设钻机」不可用并 missingTool。
 *
 * 设计原则：
 *   - 一次前置 / 单 test 串行三行：initTestEnv(roam,force:true,ensureOnFoot:true) → 红名 + 锁血守卫；每行保留独立 前置未满足 与独立结果（executed|failed），不把 skip 记 passed；
 *   - 目标不写死：t1-safe-cargo findMinidrillSafe 运行时枚举 `city_safe` 中 bp_safe_minidrill 且未钻/未开/未搜刮目标；prepareCityLootStand 以产品坐标+computeStand+tpToPoint 预检站位并等菜单；
 *   - 状态驱动等待：waitForAction 捕捉 drill 架设读条（kind=drill、dur>0、t<dur）；waitStudioActionEnd 等读条结束；pollUntil 轮询 drilling+库存减少、unlocked&&opened（60s 钻开，≤95s）；无固定 sleep 当就绪；
 *   - GM 边界：仅 setup/清理——0144/0145 前 gmEnsureItemCount(minidrill,1) 补 1 台（pending_inbox 自动签收并 ensureCriminal 复核红名）；0146 前 gmCleanupItemToBaseline(minidrill,0) 清到 0；afterEach gmCleanupItemToBaseline(minidrill,baseline) 归还基线；
 *   - 断言只读产品权威状态（菜单 drill 选项 exists/blocked/missingTool、action.kind、drilling、minidrill 库存差值、unlocked/opened、搜索/打开选项、mismatches/unmetRows）；文案只记录；
 *   - 每步动作前后截图（>1KB），result.json 增量写中文 steps/shots，日志 [chain] ISO 行首。
 *
 * 业务流（单 test，一次前置）：
 *   S0 公共前置（一次）
 *      前置：initTestEnv(roam,force:true,ensureOnFoot:true) 成功；closeIntro；ensureInput ok；beginGodGuard；ensureCriminal；
 *      动作：记录原身份与 minidrill 基线（readInvCount）；截 00-env.png
 *      断言：locId=roam、identity=criminal；失败 → 前置未满足(scene/input/state) 整链抛错失败（禁止 skip 落地）
 *      结果：红名/锁血/钻机基线就绪
 *   ── A1 RN-1127-0144 有minidrill时出现钻开选项 ──
 *      前置：GM 提供 minidrill≥1；findMinidrillSafe 有未钻目标；prepareCityLootStand 到位且菜单含 drill（允许 blocked 以便记录产品实际）；不满足 → 行 skip(inventory/state/input)
 *      动作：读菜单 drill 选项摘要 → 截 144-menu.png
 *      断言：① 菜单含 drill 选项 ② drill.blocked===null ③ drill.missingTool!==true（技能可用）④ 截图完整
 *      证据：144-menu.png
 *      结果：summary.rows[RN-1127-0144] 记录目标/菜单/drill 选项；目标留给 0145 复用
 *   ── A2 RN-1127-0145 钻开进度完成后可搜刮 ──
 *      前置：可钻目标与可用 drill 选项（minidrill≥1、prepareCityLootStand + drill blocked==null）；不满足 → 行 skip(inventory/state/input)
 *      动作：pressInteractE → waitForAction(drill 读条进行中) → 截 145-drilling.png → waitStudioActionEnd → 轮询 drilling && minidrill===before-1（6s）→ 轮询 unlocked&&opened（≤95s）→ 截 145-open.png → readLootMenu 找 /搜索|打开/ 且 blocked==null
 *      断言：① 架设读条出现（action.kind=drill）② drilling===true ③ minidrill 库存差值=-1 ④ unlocked&&opened===true ⑤ 搜索/打开选项可用 ⑥ 截图完整
 *      证据：145-drilling.png、145-open.png
 *      结果：目标保险箱已 opened（一次性消耗）；summary.rows[RN-1127-0145] 记录读条/库存/打开耗时/搜索菜单
 *   ── A3 RN-1127-0146 无minidrill时钻开不可用 ──
 *      前置：minidrill 库存清到 0（当前>0 时 GM 清理并回读 0，基线已记录供 afterEach 归还）；findMinidrillSafe 另取未钻目标；prepareCityLootStand 到位且菜单含 drill；不满足 → 行 skip(inventory/state/input)
 *      动作：读菜单 drill 选项 → 截 146-menu.png
 *      断言：① 菜单含 drill 选项 ② drill.blocked 非空 ③ drill.missingTool===true ④ 截图完整
 *      证据：146-menu.png
 *      结果：summary.rows[RN-1127-0146] 记录目标/菜单/drill blocked 原因
 *   Z 收尾（finally + afterEach 必跑）
 *      清理：afterEach restoreGodGuard → gmCleanupItemToBaseline(minidrill,baseline)（归还/清除 GM 增量与 0146 清理消耗）→ restoreIdentity；attach(steps) + result.json
 *      硬断言：末尾 expect(unmetRows).toEqual([]) 与 expect(summary.mismatches).toEqual([])
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：initTestEnv(roam) 失败 / 不在迈阿密场景
 *   - state：ensureCriminal 失败；无未钻/未开/未搜刮的 bp_safe_minidrill 保险箱
 *   - inventory：GM 补齐 minidrill 失败/未落袋；0146 无法把 minidrill 清到 0
 *   - input：ensureInput !ok；prepareCityLootStand 站位/菜单未就绪；按 E 后未出现 drill 读条
 *
 * 资源预算：GM 提供 minidrill 1 台（pending 可签收），afterEach 按基线归还/清除；每 run 消耗 1 处可钻保险箱（Miami 28 处；已 opened 由 findMinidrillSafe 过滤，耗尽 → state skip）；不消耗容器资源（不实际搜刮）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、144-menu.png、145-drilling.png、145-open.png、146-menu.png
 *
 * 断言顺序：每步动作前后先截图/增量写盘，最后统一硬断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：约 2–4 分钟（含 60s 钻开等待与 GM 签收余量；test.setTimeout 600s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { ensureScene } from "../flows/stand.mjs";
import { ensureCriminal, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { gmCleanupItemToBaseline } from "../flows/gm.mjs";
import { readInvCount } from "../flows/loot-state.mjs";
import { findMinidrillSafe } from "../flows/t1-safe-cargo.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  ensureMinidrillSupply, prepareDrillSafeStand, drillOptionOf, startDrillSetup,
  finishDrillUntilOpened, readSearchableSafeMenu,
} from "../flows/b00-dev-b00-12.mjs";

// [全 skip 零容忍] 场景初始化失败时用产品 travel.go 重新构造一次（force+ensureOnFoot），仍失败按硬失败抛错，不再 跳过用例 落地。
const initTestEnv = async (page, target, opts = {}) => {
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    const retry = await initTestEnvRaw(page, target, { ...(opts ?? {}), force: true, ensureOnFoot: true, why: `${opts?.why ?? "env-init"}:retry` })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    res = { ...retry, firstFailure: res?.reason ?? null, retryAttempted: true };
  }
  return res;
};

const CASE_ID = "ROW-482";
const WI = "DEV-B00-12";
const CASE_IDS = ["RN-1127-0144", "RN-1127-0145", "RN-1127-0146"];
const SCENE_ID = "roam";
const SCENE_NAME = "迈阿密";
const steps = [];
const shots = [];
const unmetRows = [];
const summary = { wi: WI, rows: {}, observed: {}, mismatches: [], gm: [], limitations: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0144~0146｜有minidrill时出现钻开选项 / 钻开进度完成后可搜刮 / 无minidrill时钻开不可用",
      module: "搜刮与收益", wi: WI,
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)), summary,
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
const markRowFailed = (testInfo, caseRow, kind, reason) => {
  summary.rows[caseRow] = { status: "failed", kind, reason };
  if (!unmetRows.includes(caseRow)) unmetRows.push(caseRow);
  addStep(testInfo, `${caseRow} 行前置不足`, "failed", `前置未满足(${kind}): ${reason}`);
};
const recordMismatch = (tag, msg) => {
  const item = `${tag}: ${msg}`;
  summary.mismatches.push(item);
  log("mismatch", item);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });
let identityBefore = null;
let godGuard = null;
let drillBaseline = null;

test.describe("ROW-482｜拾取钻保险箱与货物搬运（minidrill 三态）", () => {
  test.afterEach(async ({ game }, testInfo) => {
    if (godGuard) {
      const godRestore = await restoreGodGuard(game.page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      godGuard = null;
      testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${godRestore.before} after=${godRestore.after} ok=${godRestore.ok} method=${godRestore.action}${godRestore.reason ? ` reason=${godRestore.reason}` : ""}` });
    }
    if (drillBaseline !== null) {
      const clean = await gmCleanupItemToBaseline(game.page, "minidrill", drillBaseline).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      testInfo.annotations.push({ type: "text-check", description: `item-cleanup: minidrill baseline=${drillBaseline} after=${clean?.after ?? "?"} ok=${clean?.ok === true} ${JSON.stringify(clean?.actions ?? clean?.reason ?? null)}` });
      drillBaseline = null;
    }
    if (!identityBefore) return;
    await restoreIdentity(game.page, identityBefore).catch(() => ({ ok: false }));
    const after = await readMaskState(game.page).catch(() => null);
    testInfo.annotations.push({ type: "text-check", description: `state-normalize: 恢复身份 ${identityBefore}（${after?.identity === identityBefore ? "ok" : "失败"}，after=${after?.identity ?? "unknown"}）` });
    identityBefore = null;
  });

  test("RN-1127-0144~0146｜有minidrill时出现钻开选项 / 钻开进度完成后可搜刮 / 无minidrill时钻开不可用", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    let drillTarget = null;

    const shot = async (name, label) => {
      const file = testInfo.outputPath(name);
      let size = 0;
      for (let i = 0; i < 3; i += 1) {
        await page.screenshot({ path: file }).catch(() => undefined);
        try { size = fs.statSync(file).size; } catch { size = 0; }
        if (size > 1_000) break;
        await page.waitForTimeout(250);
      }
      const rec = { name, label, path: file, size };
      const idx = shots.findIndex((s) => s.name === name);
      if (idx >= 0) shots[idx] = rec;
      else shots.push(rec);
      if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
      saveResult(testInfo);
      log("shot", name, `${size}B`);
      if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
      return { file, size };
    };

    try {
      // ══ S0 公共前置 ══
      await test.step("S0 场景、红名与钻机基线", async () => {
        const init = await initTestEnv(page, SCENE_ID, { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
        addStep(testInfo, "S0 场景初始化", init.ok ? "passed" : "failed", `scene=${init.scene?.how ?? "-"} loc=${SCENE_ID} reason=${init.reason ?? "-"}`);
        if (!init.ok) {
          for (const id of CASE_IDS) markRowFailed(testInfo, id, "scene", `initTestEnv(roam) 失败（${init.reason ?? "unknown"}）`);
          await attachSteps(testInfo);
          throw new Error( `前置未满足： 场景初始化失败（${init.reason ?? "unknown"}）`);
        }
        await ensureScene(page, { test, testInfo, locId: SCENE_ID, nameIncludes: SCENE_NAME, reason: CASE_ID });
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        addStep(testInfo, "S0 输入可用", ub.ok ? "passed" : "failed", `input=${ub.ok ? "ok" : (ub.reason ?? ub.overlay?.state ?? "unknown")}`);
        if (!ub.ok) {
          for (const id of CASE_IDS) markRowFailed(testInfo, id, "input", `ensureInput 失败（${ub.reason ?? "unknown"}）`);
          await attachSteps(testInfo);
          throw new Error( `前置未满足： 输入被阻塞（${ub.reason ?? "unknown"}）`);
        }
        godGuard = await beginGodGuard(page, { why: CASE_ID }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
        identityBefore = (await readMaskState(page).catch(() => null))?.identity ?? "civilian";
        const crim = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        if (!crim.ok) {
          for (const id of CASE_IDS) markRowFailed(testInfo, id, "state", `identity 无法建立红名（${crim.reason ?? crim.method ?? "unknown"}）`);
          await attachSteps(testInfo);
          throw new Error( `前置未满足： identity 无法建立红名（${crim.reason ?? crim.method ?? "unknown"}）`);
        }
        drillBaseline = Number(await readInvCount(page, "minidrill")) || 0;
        await shot("00-env.png", "迈阿密红名就绪");
        addStep(testInfo, "S0 红名与钻机基线", "passed", `身份=criminal 方式=${crim.method ?? "-"} 原身份=${identityBefore} 锁血守卫=${godGuard.ok === true} minidrill基线=${drillBaseline}`);
      });

      // ══ A1 RN-1127-0144 有minidrill时出现钻开选项 ══
      await test.step("A1 RN-1127-0144 有minidrill时出现钻开选项", async () => {
        const CASE_ROW = "RN-1127-0144";
        const supply = await ensureMinidrillSupply(page);
        summary.gm.push({ action: "ensureMinidrill(1)", baseline: supply.baseline, granted: supply.granted, count: supply.count, ok: supply.ok, phase: supply.phase });
        if (!supply.ok) {
          markRowFailed(testInfo, CASE_ROW, "inventory", `GM 提供 minidrill 失败（${supply.reason ?? "unknown"}；基线=${supply.baseline} 当前=${supply.count}）`);
          return;
        }
        addStep(testInfo, "0144 准备 minidrill（GM setup）", "passed", `基线=${supply.baseline} 补发=${supply.granted} 当前=${supply.count} 阶段=${supply.phase ?? "-"}（afterEach 按基线清理）`);
        const found = await findMinidrillSafe(page);
        if (!found.ok) {
          markRowFailed(testInfo, CASE_ROW, "state", "无可用 minidrill 保险箱（未钻/未开/未搜刮）");
          return;
        }
        drillTarget = found.target;
        summary.observed["0144_target"] = { id: drillTarget.id, zone: drillTarget.zone, label: drillTarget.label, live: drillTarget.live };
        const prep = await prepareDrillSafeStand(page, drillTarget, { requireAvailable: false });
        if (!prep.ok) {
          markRowFailed(testInfo, CASE_ROW, "input", `保险箱站位/菜单未就绪（${prep.reason ?? "unknown"}）`);
          return;
        }
        const dr = prep.drill ?? drillOptionOf(prep.menu);
        await shot("144-menu.png", "有 minidrill：保险箱菜单");
        addStep(testInfo, "0144 持有钻机的保险箱菜单", dr.exists && dr.available ? "passed" : "failed",
          `目标=${drillTarget.id}(${drillTarget.label ?? drillTarget.zone}) 选项=${dr.options.map((o) => `${o.id}:${o.text}${o.blocked ? `(blocked:${o.blocked})` : ""}${o.missingTool ? "[missingTool]" : ""}`).join("/")}`);
        if (!dr.exists) recordMismatch(CASE_ROW, "菜单未出现「架设钻机」选项");
        if (dr.exists && dr.blocked != null) recordMismatch(CASE_ROW, `有 minidrill 时 drill 仍被 blocked（${dr.blocked}）`);
        if (dr.exists && dr.missingTool === true) recordMismatch(CASE_ROW, "有 minidrill 时 drill 仍 missingTool=true");
        summary.rows[CASE_ROW] = {
          status: "executed", targetId: drillTarget.id, zone: drillTarget.zone,
          drill: { exists: dr.exists, text: dr.text, blocked: dr.blocked, missingTool: dr.missingTool, available: dr.available },
          options: dr.options, minidrill: await readInvCount(page, "minidrill"),
        };
        saveResult(testInfo);
      });

      // ══ A2 RN-1127-0145 钻开进度完成后可搜刮 ══
      await test.step("A2 RN-1127-0145 钻开进度完成后可搜刮", async () => {
        const CASE_ROW = "RN-1127-0145";
        const drillBefore = Number(await readInvCount(page, "minidrill"));
        if (!(drillBefore > 0)) {
          markRowFailed(testInfo, CASE_ROW, "inventory", `背包无 minidrill（当前=${drillBefore}）`);
          return;
        }
        if (!drillTarget) {
          const found = await findMinidrillSafe(page);
          if (!found.ok) { markRowFailed(testInfo, CASE_ROW, "state", "无可用 minidrill 保险箱（未钻/未开/未搜刮）"); return; }
          drillTarget = found.target;
        }
        const prep = await prepareDrillSafeStand(page, drillTarget, { requireAvailable: true });
        if (!prep.ok) {
          markRowFailed(testInfo, CASE_ROW, "input", `站位/可用 drill 菜单未就绪（${prep.reason ?? "unknown"}；drill=${JSON.stringify(drillOptionOf(prep.menu))}）`);
          return;
        }
        addStep(testInfo, "0145 保险箱站位与菜单", "passed", `目标=${drillTarget.id} drill 可用=${prep.drill?.available === true} 钻机=${drillBefore}`);
        const start = await startDrillSetup(page, drillTarget, { testInfo, reason: "b00-12-0145-drill" });
        await shot("145-drilling.png", "钻机架设读条/钻开中");
        addStep(testInfo, "0145 架设钻机读条", start.ok ? "passed" : "failed", `动作=${JSON.stringify(start.action)} 期望 kind=drill 进行中`);
        if (!start.ok) recordMismatch(CASE_ROW, `按 E 后未出现 drill 架设读条（action=${JSON.stringify(start.action ?? null)}）`);
        const fin = await finishDrillUntilOpened(page, drillTarget, { drillBefore, openTimeoutMs: 95_000 });
        await shot("145-open.png", "钻开完成保险箱已打开");
        const search = await readSearchableSafeMenu(page, drillTarget.id);
        const drillDelta = Number(fin.drillCount) - Number(drillBefore);
        addStep(testInfo, "0145 钻开完成、库存与可搜刮", fin.drillingOk && fin.openedOk && search.ok ? "passed" : "failed",
          `drilling=${fin.drillingState?.drilling ?? "-"} 钻机 ${drillBefore}→${fin.drillCount} 耗时=${fin.openMs ?? "未知"}ms unlocked=${fin.openedState?.unlocked ?? "-"} opened=${fin.openedState?.opened ?? "-"} 搜索选项=${search.option?.text ?? "无"}`);
        if (!fin.drillingOk) recordMismatch(CASE_ROW, `架设后未进入 drilling 或钻机未减少（drilling=${fin.drillingState?.drilling}, 钻机 ${drillBefore}→${fin.drillCount}）`);
        if (drillDelta !== -1) recordMismatch(CASE_ROW, `钻机库存差值应 -1（实际 ${drillDelta}）`);
        if (!fin.openedOk) recordMismatch(CASE_ROW, `drilling 到期后保险箱未 unlocked/opened（unlocked=${fin.openedState?.unlocked}, opened=${fin.openedState?.opened}）`);
        if (!search.ok) recordMismatch(CASE_ROW, `钻开后未出现可用搜索/打开选项（menu=${JSON.stringify(search.menu)}）`);
        summary.rows[CASE_ROW] = {
          status: "executed", targetId: drillTarget.id,
          setupOk: start.ok, action: start.action,
          drilling: fin.drillingState ? { drilling: fin.drillingState.drilling, drillEnd: fin.drillingState.drillEnd, unlocked: fin.drillingState.unlocked, opened: fin.drillingState.opened } : null,
          drillBefore, drillCount: fin.drillCount, drillDelta, drillingOk: fin.drillingOk,
          unlocked: fin.openedState?.unlocked ?? false, opened: fin.openedState?.opened ?? false, openedOk: fin.openedOk, openMs: fin.openMs,
          search: { ok: search.ok, option: search.option ?? null, menu: search.menu },
        };
        summary.limitations.push("0145 消耗 1 处 bp_safe_minidrill 保险箱（已 opened 自动被下一次 findMinidrillSafe 过滤）；Location 重建/冷却后可能恢复");
        saveResult(testInfo);
      });

      // ══ A3 RN-1127-0146 无minidrill时钻开不可用 ══
      await test.step("A3 RN-1127-0146 无minidrill时钻开不可用", async () => {
        const CASE_ROW = "RN-1127-0146";
        const beforeClean = Number(await readInvCount(page, "minidrill"));
        if (beforeClean > 0) {
          const clean = await gmCleanupItemToBaseline(page, "minidrill", 0).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          summary.gm.push({ action: "cleanupMinidrill(0) for 0146", before: beforeClean, after: clean.after ?? null, ok: clean.ok === true, reason: clean.reason ?? null });
          addStep(testInfo, "0146 清空钻机（无工具前置）", clean.ok ? "passed" : "failed", `GM 清理 minidrill：${beforeClean}→${clean.after ?? "?"}（基线 ${drillBaseline} 将在 afterEach 归还）`);
          if (!clean.ok) {
            markRowFailed(testInfo, CASE_ROW, "inventory", `无法清理残留 minidrill（${clean.reason ?? "unknown"}）`);
            return;
          }
        } else {
          addStep(testInfo, "0146 清空钻机（无工具前置）", "passed", `背包 minidrill=${beforeClean}（无工具前置已满足）`);
        }
        const count0 = Number(await readInvCount(page, "minidrill"));
        if (count0 !== 0) {
          markRowFailed(testInfo, CASE_ROW, "inventory", `无工具前置未满足（minidrill=${count0}）`);
          return;
        }
        const found = await findMinidrillSafe(page);
        if (!found.ok) {
          markRowFailed(testInfo, CASE_ROW, "state", "无可用 minidrill 保险箱（未钻/未开/未搜刮）");
          return;
        }
        const target = found.target;
        summary.observed["0146_target"] = { id: target.id, zone: target.zone, label: target.label, live: target.live };
        const prep = await prepareDrillSafeStand(page, target, { requireAvailable: false });
        if (!prep.ok) {
          markRowFailed(testInfo, CASE_ROW, "input", `保险箱站位/菜单未就绪（${prep.reason ?? "unknown"}）`);
          return;
        }
        const dr = prep.drill ?? drillOptionOf(prep.menu);
        await shot("146-menu.png", "无 minidrill：保险箱菜单");
        addStep(testInfo, "0146 无钻机的保险箱菜单", dr.exists && dr.blocked != null && dr.missingTool ? "passed" : "failed",
          `目标=${target.id}(${target.label ?? target.zone}) 选项=${dr.options.map((o) => `${o.id}:${o.text}${o.blocked ? `(blocked:${o.blocked})` : ""}${o.missingTool ? "[missingTool]" : ""}`).join("/")}`);
        if (!dr.exists) recordMismatch(CASE_ROW, "菜单未出现「架设钻机」选项");
        if (dr.exists && dr.blocked == null) recordMismatch(CASE_ROW, "无 minidrill 时 drill 仍为可用（blocked 为空）");
        if (dr.exists && dr.missingTool !== true) recordMismatch(CASE_ROW, "无 minidrill 时 drill 未标注 missingTool=true");
        summary.rows[CASE_ROW] = {
          status: "executed", targetId: target.id, zone: target.zone,
          drill: { exists: dr.exists, text: dr.text, blocked: dr.blocked, blockedPresent: dr.blocked != null, missingTool: dr.missingTool, available: dr.available },
          options: dr.options, minidrill: count0,
        };
        saveResult(testInfo);
      });

      // ══ 统一硬断言（只读产品状态/快照；文案与提示只 info） ══
      const row144 = summary.rows["RN-1127-0144"] ?? {};
      const row145 = summary.rows["RN-1127-0145"] ?? {};
      const row146 = summary.rows["RN-1127-0146"] ?? {};
      addStep(testInfo, "Z 汇总核对", "passed",
        `0144目标=${row144.targetId ?? "无"} drill存在=${row144.drill?.exists === true} blocked=${row144.drill?.blocked ?? "null"} 0145读条=${row145.setupOk === true} drilling=${row145.drilling?.drilling === true} 钻机差值=${row145.drillDelta ?? "未知"} opened=${row145.opened === true} 可搜刮=${row145.search?.ok === true} 0146 drill blocked=${row146.drill?.blocked ?? "null"} missingTool=${row146.drill?.missingTool === true} mismatches=${summary.mismatches.length}`);

      expect(row144.drill?.exists ?? false, "0144 菜单应含「架设钻机」选项").toBe(true); // A1
      expect(row144.drill?.blocked ?? null, "0144 有 minidrill 时 drill 应可用（blocked 为空）").toBeNull(); // A2
      expect(row144.drill?.missingTool ?? false, "0144 有 minidrill 时 drill 不应 missingTool").toBe(false); // A3
      expect(row145.setupOk ?? false, "0145 按 E 后应出现 drill 架设读条").toBe(true); // A4
      expect(row145.drilling?.drilling ?? false, "0145 架设完成后应进入 drilling").toBe(true); // A5
      expect(row145.drillDelta ?? 0, "0145 架设完成应消耗 1 台 minidrill").toBe(-1); // A6
      expect(row145.unlocked ?? false, "0145 钻开完成后保险箱应 unlocked").toBe(true); // A7
      expect(row145.opened ?? false, "0145 钻开完成后保险箱应 opened").toBe(true); // A8
      expect(row145.search?.ok ?? false, "0145 钻开后应出现可用的搜索/打开选项").toBe(true); // A9
      expect(row146.drill?.exists ?? false, "0146 菜单应含「架设钻机」选项").toBe(true); // A10
      expect(row146.drill?.blockedPresent ?? false, "0146 无 minidrill 时 drill 应被 blocked").toBe(true); // A11
      expect(row146.drill?.missingTool ?? false, "0146 无 minidrill 时 drill 应 missingTool=true").toBe(true); // A12
      expect(summary.mismatches, "逐项核对差异应为空").toEqual([]); // A13
      expect(unmetRows, "三行均应执行，不得以 skip 充数").toEqual([]); // A14
    } finally {
      await attachSteps(testInfo);
      saveResult(testInfo);
    }
  });
});
