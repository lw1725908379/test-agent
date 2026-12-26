/**
 * ROW-459 RN-1127-0208/0209/0210｜迷你钻机读条架设模型 / 劫案工具进行阶段模型 / 地面货物与手持货物模型对比
 * 一句话目的：在迈阿密（roam）用红名劫匪真实验证三件显示契约：
 *   ① RN-1127-0208：对可钻保险箱按 E「钻开/架设钻机」，读条进度出现（action.kind=drill + HUD action-progress-bar 可见），
 *      ChannelToolView 把迷你钻机程序化模型（channelTool:minidrill）架在保险箱位置（有网格、非兜底、位置朝向有限）；
 *   ② RN-1127-0209：空闲劫案点无工具模型（终端方块）；用对应工具架设后进入 phase=attempt，
 *      HeistToolView 在劫案点显示程序化模型（heistTool:drill|glasscutter|jammer，有网格、非兜底、位于目标附近）；
 *   ③ RN-1127-0210：真实拿走一件城市货物后，手持模型挂在 CargoParent（有网格、非棕黄 fallback），反引号放下后
 *      地面 GroundCargoView 模型与手持模型同模板同外观签名、底面中心对齐交互点、朝向取交互点 yaw（缺省 0）。
 * WI DEV-B11-04 batch=B11。仅显示只读核对，不改产品规则、不推断功能规则。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次前置：initTestEnv(roam,{resetStory:false,force:true,ensureOnFoot:true}) → spec 内 loc.def.id/name 回读硬判(迈阿密，零 skip) → closeIntro → ensureInput；
 *   - 红名 + 锁血：beginGodGuard 先于 ensureCriminal；行间 GM 签收若重进场景后复核 ensureCriminal；finally 先恢复身份再 restoreGodGuard；
 *   - 运行时定位不写死坐标：findMinidrillSafe（bp_safe_minidrill）/ listHeistCandidates（city_heist phase=idle，工具∈{glasscutter,jammer,drill}）/
 *     pickupCargoForCarry（city_cargo 动态占位等 live.data.cargo 就绪）；站位走 prepareDrillSafeStand / prepareCityLootStand（computeStand+tpToPoint+朝向/可达/菜单）；
 *   - 状态驱动等待：轮询 action/phase/显示视图 placed/rootOf（60–200ms），observer（轮询快照）先于按 E 安装；固定等待只用于截图重试；
 *   - 显示硬判据只读产品渲染视图的测试可读接口与节点签名：channelTools.placed()/rootOf()、heistTools.placed()/rootOf()/covers()、
 *     groundCargo.placed()/rootOf()、actors.chars.get(player).crate/person.cargoMount；签名=节点名+网格数+材质色+子节点名；
 *   - GM 边界：仅 setup/清理——minidrill（ensureMinidrillSupply）、劫案工具（gmEnsureItemCount 至 1），finally 全部 gmCleanupItemToBaseline 归还；
 *     不刷车/发钱/改建筑；一次性资源登记 registryKey(markConsumed)：保险箱（仅在未中断成 drilling 时不消费）、劫案点（每点一次）、城市货位（一次）；
 *   - 收尾：关闭面板/若仍手持货物按反引号放下；恢复身份/锁血/物品基线；截 99-restored.png；写 result.json 中文 steps/shots 增量；
 *   - 未实测锚点与源码口径差异记录 summary.limitations / 关键画面人读（朝向/比例）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(roam,force:true,ensureOnFoot:true) 成功（失败 → 前置未满足抛错）；spec 内 window.__game.loc.def.id/name 回读硬判(roam/迈阿密，零 skip)；closeIntro；ensureInput ok；
 *            beginGodGuard；记录 identityBefore 与 minidrill/glasscutter/jammer 基线；ensureCriminal（失败 → 前置未满足抛错）
 *      动作：截 00-env.png
 *      断言：场景/身份/锁血就绪（场景不匹配先记 failed 步骤再抛错，零 skip）
 *      结果：summary.gm / summary.identityBefore / 基线
 *   A 组：RN-1127-0208 迷你钻机读条架设模型
 *      前置：ensureMinidrillSupply 补 minidrill≥1（失败 → inventory skip）；findMinidrillSafe 有未消费候选（跳过 registry 已消费），否则 state skip
 *      动作：候选逐个 prepareDrillSafeStand（drill 可用）→ 截 459-0208-before.png → 真实按 E → 轮询捕捉 action.kind=drill + HUD 进度条 on +
 *            ChannelToolView 模型已挂（channelTool:minidrill 或 drilling 后 safeDrill:<id>）→ 截 459-0208-drill.png → 离开交互距离中断架设/等动作结束
 *      断言：读条进度出现（action.kind=drill、dur>0、hudAction.on）且模型名匹配、非兜底、meshCount>0、位于目标附近（≤3m）、rotationY 有限
 *      证据：459-0208-before.png、459-0208-drill.png
 *      结果：summary.rows["RN-1127-0208"].status="executed"，记录目标/菜单/动作/模型位置与朝向/中断后状态/problems
 *   B 组：RN-1127-0209 劫案工具进行阶段模型
 *      前置：listHeistCandidates 有未消费 idle 劫案点（egg/buletti/bank），否则 state skip；对应工具 gmEnsureItemCount≥1（失败 → inventory skip）；
 *            GM 签收重进场景后复核 ensureCriminal
 *      动作：候选逐个 prepareCityLootStand（menu option id=place 可用）→ 记空闲无工具模型 → 截 459-0209-idle.png → 按 E 架设 →
 *            轮询 data.phase="attempt" 且 heistTools.placed() 含该点 → 截 459-0209-attempt.png → 登记 heist 消费
 *      断言：空闲 covers=false/无 placed 且 phase=idle（终端方块）；attempt 阶段 phase=attempt、placed item=工具、root.name^=heistTool:、
 *            非兜底、meshCount>0、位于目标附近（≤4.5m）
 *      证据：459-0209-idle.png、459-0209-attempt.png
 *      结果：summary.rows["RN-1127-0209"].status="executed"，记录目标/heist/工具/阶段/模型/problems；世界进行阶段与其后冷却无法 GM 复位记 limitations
 *   C 组：RN-1127-0210 地面货物与手持货物模型对比
 *      前置：手上为空（若已持则复用）→ pickupCargoForCarry 真实按 E 拿走一件城市货物（失败 → state skip）；记录手持模型轮询（CargoParent 挂载）
 *      动作：等手持 crate 加载 → 截 459-0210-hand.png → 记地面基线 → 反引号放下并轮询 ch.cargo=null/动作=null/地面+1 →
 *            读取新落地 kind:"cargo" 交互点与 GroundCargoView 模型 → 截 459-0210-ground.png → 登记 cargo 货位消费
 *      断言：手持 crate 名非空、meshCount>0、非兜底、parent===person.cargoMount（CargoParent）；地面模型 meshCount>0、非兜底、
 *            hand.signature===ground.signature；地面 root 位置对齐交互点、rotation.y=交互点 yaw??0
 *      证据：459-0210-hand.png、459-0210-ground.png
 *      结果：summary.rows["RN-1127-0210"].status="executed"，记录货位/cargoId/手持与地面模型签名/yaw/problems；地面货物留在场景记 limitations
 *   Z 收尾（finally 必跑）
 *      动作：若仍手持货物按反引号放下 → 关闭面板 → gmCleanupItemToBaseline(minidrill/glasscutter/jammer/drill) → restoreIdentity(identityBefore) →
 *            restoreGodGuard → 截 99-restored.png → attach steps/summary → saveResult
 *      断言：截图完整性（缺失/过小=[]）；行级 problems 数组均=[]；skippedRows===[] 多行守卫（缺口由硬断言判失败，零 skip 落地）
 *      证据：99-restored.png、result.json
 *
 * 前置 / 零 skip 条件（前置不满足记 failed 步骤并抛错；行级缺口由末尾 expect(skippedRows).toEqual([]) 硬断言判失败）：
 *   - scene：initTestEnv(roam) 失败 / loc.def.id/name 回读不匹配（场景门禁由产品状态回读硬判，不再 skip）
 *   - input：ensureInput !ok；prepareDrillSafeStand/prepareCityLootStand 站位/朝向/菜单未就绪；按 E 未进入读条或未出现模型；放下货物未落地
 *   - state：ensureCriminal 失败；无可用 minidrill 保险箱/劫案点/城市货物；动作结束/阶段未进入
 *   - inventory：GM 补齐 minidrill/劫案工具失败或未落袋（inventory：背包 minidrill 工具库存）
 *
 * 资源预算：GM 补齐 minidrill 1 台与劫案工具 1 件（finally 按基线清理并回读）；minidrill 保险箱架设被中断不消费（若已进入 drilling 则登记消费）；
 *           劫案点架设进入 attempt 消耗对应工具 1 件并登记 heist 消费（世界进行阶段/冷却无法 GM 复位，记 limitations）；城市货物货位拿取消耗 1 处并登记 cargo 消费；
 *           地面货物留在场景/随 Location 重建复位（记 limitations）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、459-0208-before.png、459-0208-drill.png、459-0209-idle.png、459-0209-attempt.png、
 *   459-0210-hand.png、459-0210-ground.png、99-restored.png
 *
 * 断言顺序：边执行边截图/落盘 → finally 收尾 → skippedRows 非空由末尾硬断言判失败（零 skip 落地） → 截图完整性 →
 *           A1 0208 problems=[] → A2 0209 problems=[] → A3 0210 problems=[] → A4 skippedRows=[]。
 * 预期耗时：约 2–4 分钟（三行 + 候选站位/等待；test.setTimeout 480s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
// [零 skip] 场景门禁改为 spec 内 window.__game.loc.def.id/name 回读硬判；不再经 flows/stand.mjs#ensureScene 的间接 skip 出口。
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { ensureCriminal, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { gmEnsureItemCount, gmCleanupItemToBaseline } from "../flows/gm.mjs";
import { readInvCount } from "../flows/loot-state.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { registryKey, isConsumed, markConsumed } from "../flows/resource-budget.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { ensureMinidrillSupply, pickupCargoForCarry, dropHeldCargoByBackquote, tapBackquote } from "../flows/b00-dev-b00-13.mjs";
import { findMinidrillSafe, countGroundCargo } from "../flows/t1-safe-cargo.mjs";
import {
  readDisplayState, readGroundCargoTargets, listHeistCandidates,
  drillSafeAndObserveChannelModel, placeHeistToolAndObserveModel,
} from "../flows/b11-dev-b11-04.mjs";

const CASE_ID = "ROW-459";
const WI = "DEV-B11-04";
const CASE_IDS = ["RN-1127-0208", "RN-1127-0209", "RN-1127-0210"];
const SCENE_ID = "roam";
const SCENE_NAME = "迈阿密";
const steps = [];
const shots = [];
const skippedRows = [];
const summary = { wi: WI, scene: SCENE_ID, rows: {}, gm: [], observed: {}, limitations: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0208/0209/0210｜迷你钻机读条架设模型 / 劫案工具进行阶段模型 / 地面货物与手持货物模型对比",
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
const markSkipped = (testInfo, row, kind, reason) => {
  summary.rows[row] = { status: "skipped", kind, reason };
  if (!skippedRows.some((r) => r.id === row)) skippedRows.push({ id: row, kind, reason });
  addStep(testInfo, `${row} 行前置不足`, "skipped", `data-precondition(${kind}): ${reason}`);
};
const distXZ = (a, b) => (a && b && Number.isFinite(Number(a.x)) && Number.isFinite(Number(b.x)) ? Math.hypot(Number(a.x) - Number(b.x), Number(a.z) - Number(b.z)) : null);

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-459｜程序化道具显示（迷你钻/劫案工具/货物对比）", () => {
  test("RN-1127-0208/0209/0210｜迷你钻机读条架设模型 / 劫案工具进行阶段模型 / 地面货物与手持货物模型对比", async ({ game }, testInfo) => {
    test.setTimeout(480_000);
    const { page } = game;
    saveResult(testInfo);
    let godGuard = null;
    let identityBefore = null;
    let baselines = null;
    const row0208 = { status: "skipped", problems: [] };
    const row0209 = { status: "skipped", problems: [] };
    const row0210 = { status: "skipped", problems: [] };
    let inHandCargo = null;

    const shot = async (name, label) => {
      const file = testInfo.outputPath(name);
      let size = 0;
      for (let i = 0; i < 3; i += 1) {
        await page.screenshot({ path: file }).catch(() => undefined);
        try { size = fs.statSync(file).size; } catch { size = 0; }
        if (size > 1_000) break;
        await page.waitForTimeout(280);
      }
      const rec = { name, label, path: file, size };
      const idx = shots.findIndex((s) => s.name === name);
      if (idx >= 0) shots[idx] = rec; else shots.push(rec);
      if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
      saveResult(testInfo);
      log("shot", name, `${size}B`);
      if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
      return { file, size };
    };

    try {
      // ══ S0 前置 ══
      await test.step("S0 场景、输入、锁血与红名前置", async () => {
        const init = await initTestEnv(page, SCENE_ID, { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
        if (!init.ok) {
          for (const id of CASE_IDS) markSkipped(testInfo, id, "scene", `initTestEnv(${SCENE_ID}) 失败（${init.reason ?? "unknown"}）`);
          throw new Error( `data-precondition: 场景初始化失败（${init.reason ?? "unknown"}）`);
        }
        if (!(await page.evaluate((want) => { const d = window.__game?.loc?.def; return Boolean(d && (!want.id || d.id === want.id) && (!want.name || String(d.name ?? "").includes(want.name))); }, { id: SCENE_ID, name: SCENE_NAME }).catch(() => false))) { addStep(testInfo, "S0 场景回读硬判", "failed", `当前不在目标场景（${SCENE_ID}/${SCENE_NAME}），不再 skip`); throw new Error(`前置未满足: 当前不在目标场景（${SCENE_ID}/${SCENE_NAME}），不再 skip；场景门禁由产品状态回读硬判`); }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) {
          for (const id of CASE_IDS) markSkipped(testInfo, id, "input", `ensureInput 失败（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
          throw new Error( `data-precondition: 输入被阻塞（${ub.reason ?? "unknown"}）`);
        }
        godGuard = await beginGodGuard(page, { why: CASE_ID }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
        identityBefore = (await readMaskState(page).catch(() => null))?.identity ?? "civilian";
        baselines = {
          minidrill: Number(await readInvCount(page, "minidrill")) || 0,
          glasscutter: Number(await readInvCount(page, "glasscutter")) || 0,
          jammer: Number(await readInvCount(page, "jammer")) || 0,
          drill: Number(await readInvCount(page, "drill")) || 0,
        };
        summary.baselines = baselines;
        summary.identityBefore = identityBefore;
        const crim = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        if (!crim.ok) {
          for (const id of CASE_IDS) markSkipped(testInfo, id, "state", `identity 无法建立红名（${crim.reason ?? crim.method ?? "unknown"}）`);
          throw new Error( `data-precondition: identity 无法建立红名（${crim.reason ?? crim.method ?? "unknown"}）`);
        }
        await shot("00-env.png", "迈阿密红名与锁血前置就绪");
        addStep(testInfo, "S0 场景与红名前置", "passed", `场景=roam(迈阿密) 身份=${crim.method ?? "criminal"} 原身份=${identityBefore} 锁血=${godGuard.ok === true} 基线=${JSON.stringify(baselines)}`);
      });

      // ══ A RN-1127-0208 迷你钻机读条架设模型 ══
      await test.step("A 组 RN-1127-0208 迷你钻机读条架设模型", async () => {
        const CASE_ROW = "RN-1127-0208";
        const supply = await ensureMinidrillSupply(page);
        summary.gm.push({ action: "ensureMinidrill(1)", baseline: supply.baseline, granted: supply.granted, count: supply.count, ok: supply.ok, phase: supply.phase });
        if (!supply.ok) {
          markSkipped(testInfo, CASE_ROW, "inventory", `GM 补齐 minidrill 失败（${supply.reason ?? "unknown"}）`);
          return;
        }
        const crimAfter = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        if (!crimAfter.ok) {
          markSkipped(testInfo, CASE_ROW, "state", `GM 签收后身份无法保持红名（${crimAfter.reason ?? crimAfter.method ?? "unknown"}）`);
          return;
        }
        const found = await findMinidrillSafe(page);
        if (!found.ok) {
          markSkipped(testInfo, CASE_ROW, "state", "无可用 minidrill 保险箱（bp_safe_minidrill 未钻/未开/未搜刮）");
          return;
        }
        const tried = [];
        for (const cand of (found.all ?? []).slice(0, 6)) {
          const regKey = await registryKey(page, "safe", cand.id);
          if (regKey && isConsumed(regKey)) { tried.push({ id: cand.id, reason: "consumed-before" }); continue; }
          let beforeShotOk = false;
          let drillShotOk = false;
          const res = await drillSafeAndObserveChannelModel(page, cand, {
            testInfo, reason: `${CASE_ID}-0208`,
            onReady: async () => { await shot("459-0208-before.png", "迷你钻保险箱前（按 E 前）"); beforeShotOk = true; },
            onHit: async () => { await shot("459-0208-drill.png", "钻机架设读条与通道工具模型"); drillShotOk = true; },
          });
          if (!res.ok) { tried.push({ id: cand.id, stage: res.stage, reason: res.reason }); continue; }
          const hit = res.hit ?? {};
          const root = hit.entry?.root ?? hit.safeRoot ?? null;
          const modelName = root?.name ?? null;
          const atMs = hit.atMs ?? null;
          const late = hit.late === true;
          const action = hit.mask?.action ?? null;
          const hud = hit.mask?.hudAction ?? null;
          const near = root ? distXZ(root.position, { x: cand.x, z: cand.z }) : null;
          const problems = [];
          if (!action || action.kind !== "drill" || !(Number(action.dur ?? 0) > 0)) problems.push(`读条动作 kind/dur 异常（action=${JSON.stringify(action)}）`);
          if (late) problems.push("仅在架设读条结束后才观察到 safeDrill 模型（读条期间 channelTool 未出现）");
          if (!hud || hud.on !== true) problems.push(`HUD 读条进度条未显示（hudAction=${JSON.stringify(hud)}）`);
          if (!root) problems.push("ChannelToolView 未挂迷你钻机模型");
          else {
            if (!/^channelTool:minidrill$|^safeDrill:/.test(String(modelName ?? ""))) problems.push(`模型节点名异常：${modelName}（期望 channelTool:minidrill 或 safeDrill:<id>）`);
            if (Number(root.meshCount ?? 0) <= 0) problems.push(`模型无网格（meshCount=${root.meshCount}）`);
            if (root.hasFallback === true) problems.push("迷你钻机显示为兜底/占位模型");
            if (near === null || near > 3.0) problems.push(`模型未位于保险箱附近（距离=${near}）`);
            if (!Number.isFinite(Number(root.rotationY))) problems.push("模型朝向 rotationY 非有限数");
          }
          if (res.after?.drilling === true || res.after?.unlocked === true) {
            markConsumed(regKey, { id: cand.id, kind: "safe", row: CASE_ROW, run: process.env.RN_RUN_ID ?? null, note: "钻机架设完成进入 drilling" });
            summary.limitations.push(`0208 保险箱 ${cand.id} 在捕捉期间已完成架设（drilling=${res.after?.drilling} unlocked=${res.after?.unlocked}），已登记消费`);
          }
          Object.assign(row0208, {
            status: "executed", targetId: cand.id, targetKind: cand.kind, zone: cand.zone ?? null,
            menu: res.prep?.menu ?? null, drillOption: res.prep?.drill ?? null,
            hitAtMs: atMs, late, action, hudAction: hud,
            modelName, modelRoot: root, modelDistanceToTarget: near,
            afterInterrupt: res.after,
            screenshotBefore: beforeShotOk, screenshotDrill: drillShotOk,
            tried, problems,
          });
          summary.rows[CASE_ROW] = row0208;
          saveResult(testInfo);
          addStep(testInfo, "0208 钻开读条与迷你钻机模型", problems.length ? "failed" : "passed",
            `保险箱=${cand.id}(${cand.zone ?? "-"}) 动作=${action?.kind ?? "无"} dur=${action?.dur ?? "-"} t=${action?.t ?? "-"} HUD进度条=${hud?.on === true ? "显示" : "未显示"}(${hud?.text ?? ""}${hud?.time ? " " + hud.time : ""}) 模型=${modelName ?? "无"} 网格=${root?.meshCount ?? "-"} 兜底=${root?.hasFallback === true} 距目标=${near === null ? "-" : near.toFixed(2)}m 朝向=${root?.rotationY ?? "-"} 中断后 drilling=${res.after?.drilling} unlocked=${res.after?.unlocked}`);
          return;
        }
        summary.observed["0208_tried"] = tried;
        markSkipped(testInfo, CASE_ROW, "input", `无可站位/按 E 出现读条模型的可钻保险箱（tried=${JSON.stringify(tried).slice(0, 260)}）`);
      });

      // ══ B RN-1127-0209 劫案工具进行阶段模型 ══
      await test.step("B 组 RN-1127-0209 劫案工具进行阶段模型", async () => {
        const CASE_ROW = "RN-1127-0209";
        const all = await listHeistCandidates(page);
        const fresh = [];
        for (const s of all) {
          const regKey = await registryKey(page, "heist", s.id);
          if (regKey && isConsumed(regKey)) continue;
          fresh.push({ ...s, regKey });
        }
        const order = { egg: 0, buletti: 1, bank: 2 };
        fresh.sort((a, b) => (order[a.heist] ?? 9) - (order[b.heist] ?? 9));
        if (!fresh.length) {
          markSkipped(testInfo, CASE_ROW, "state", `无未消费的空闲劫案点（全部=${all.length}，已消费=${all.length - fresh.length}）`);
          return;
        }
        const tried = [];
        for (const site of fresh.slice(0, 4)) {
          const item = site.item;
          if (!item || !["glasscutter", "jammer", "drill"].includes(item)) { tried.push({ id: site.id, reason: `unsupported-tool:${item}` }); continue; }
          const supply = await gmEnsureItemCount(page, item, 1, { timeoutMs: 100_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          summary.gm.push({ action: `ensureItem(${item},1)`, baseline: baselines?.[item] ?? null, ok: supply.ok, granted: supply.granted ?? 0, phase: supply.phase ?? null, reason: supply.reason ?? null });
          if (!supply.ok) { tried.push({ id: site.id, reason: `supply-failed:${supply.reason ?? "unknown"}` }); continue; }
          if (supply.phase && supply.phase !== "already" && supply.phase !== "direct") {
            const crim = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
            if (!crim.ok) { tried.push({ id: site.id, reason: `identity-after-claim:${crim.reason ?? crim.method ?? "failed"}` }); continue; }
          }
          let idleShotOk = false;
          let attemptShotOk = false;
          const res = await placeHeistToolAndObserveModel(page, site, item, {
            testInfo, reason: `${CASE_ID}-0209`,
            onReady: async () => { await shot("459-0209-idle.png", "劫案点空闲阶段（终端方块）"); idleShotOk = true; },
            onAttempt: async () => { await shot("459-0209-attempt.png", "劫案工具进行阶段程序化模型"); attemptShotOk = true; },
          });
          if (!res.ok) { tried.push({ id: site.id, stage: res.stage, reason: res.reason }); continue; }
          const beforeSite = res.before?.site ?? null;
          const beforeEntry = res.before?.placedEntry ?? null;
          const afterSite = res.after?.site ?? null;
          const entry = res.after?.placedEntry ?? null;
          const root = entry?.root ?? null;
          const near = root ? distXZ(root.position, { x: site.x, z: site.z }) : null;
          const problems = [];
          if (!(beforeSite?.inter?.phase === "idle")) problems.push(`架设前 phase 非 idle（${beforeSite?.inter?.phase ?? "null"}）`);
          if (beforeEntry || res.before?.covers === true) problems.push(`空闲阶段不应有工具模型（placed=${JSON.stringify(beforeEntry ?? null)} covers=${res.before?.covers ?? null}）`);
          if (!(afterSite?.inter?.phase === "attempt")) problems.push(`架设后 phase 非 attempt（${afterSite?.inter?.phase ?? "null"}）`);
          if (!entry || entry.item !== item) problems.push(`HeistToolView 未挂工具模型（期望 item=${item}，实际=${JSON.stringify(entry ?? null)}）`);
          else {
            if (!/^heistTool:/.test(String(root?.name ?? ""))) problems.push(`模型节点名异常：${root?.name ?? "无"}（期望 heistTool:*）`);
            if (Number(root?.meshCount ?? 0) <= 0) problems.push(`工具模型无网格（meshCount=${root?.meshCount}）`);
            if (root?.hasFallback === true) problems.push("劫案工具显示为兜底/占位模型");
            if (near === null || near > 4.5) problems.push(`工具模型未位于劫案点附近（距离=${near}）`);
          }
          markConsumed(site.regKey, { id: site.id, heist: site.heist, item, row: CASE_ROW, run: process.env.RN_RUN_ID ?? null, note: "架设进入 attempt 消耗工具并进入冷却" });
          summary.limitations.push(`0209 劫案点 ${site.id}（${site.heist}）已进入 attempt/后续冷却，世界阶段无法 GM 复位；每次运行消耗一个未消费劫案点`);
          Object.assign(row0209, {
            status: "executed", site: { id: site.id, heist: site.heist, item, label: site.label, zone: site.zone, x: site.x, z: site.z, yaw: site.yaw ?? null },
            menu: res.prep, before: { phase: beforeSite?.inter?.phase ?? null, placedEntry: beforeEntry, covers: res.before?.covers ?? null },
            after: { phase: afterSite?.inter?.phase ?? null, left: afterSite?.inter?.left ?? null, placedEntry: entry, action: res.after?.mask?.action ?? null },
            modelName: root?.name ?? null, modelRoot: root, modelDistanceToTarget: near,
            screenshotIdle: idleShotOk, screenshotAttempt: attemptShotOk,
            tried, problems,
          });
          summary.rows[CASE_ROW] = row0209;
          saveResult(testInfo);
          addStep(testInfo, "0209 劫案点空闲与进行阶段模型", problems.length ? "failed" : "passed",
            `劫案点=${site.id}(${site.heist}/${site.label ?? "-"}) 工具=${item} 空闲 covers=${res.before?.covers ?? false} 阶段 ${beforeSite?.inter?.phase ?? "?"}→${afterSite?.inter?.phase ?? "?"} 模型=${root?.name ?? "无"} 网格=${root?.meshCount ?? "-"} 兜底=${root?.hasFallback === true} 距目标=${near === null ? "-" : near.toFixed(2)}m`);
          return;
        }
        summary.observed["0209_tried"] = tried;
        markSkipped(testInfo, CASE_ROW, "input", `无可站位/可架设的劫案点（tried=${JSON.stringify(tried).slice(0, 260)}）`);
      });

      // ══ C RN-1127-0210 地面货物与手持货物模型对比 ══
      await test.step("C 组 RN-1127-0210 地面货物与手持货物模型对比", async () => {
        const CASE_ROW = "RN-1127-0210";
        const picked = await pickupCargoForCarry(page, { testInfo, waitTimeoutMs: 10_000, maxTries: 12 });
        if (!picked.ok) {
          markSkipped(testInfo, CASE_ROW, "state", `未拿到可搬货物（${picked.reason ?? "unknown"}；tried=${JSON.stringify((picked.tried ?? []).slice(0, 4)).slice(0, 200)}）`);
          return;
        }
        const cargoId = String(picked.cargoId ?? "");
        inHandCargo = cargoId || null;
        if (!cargoId) {
          markSkipped(testInfo, CASE_ROW, "state", "ch.cargo 为空（未拿到货物）");
          return;
        }
        if (picked.source === "pickup" && picked.target?.id) {
          const regKey = await registryKey(page, "cargo", picked.target.id);
          if (regKey) markConsumed(regKey, { id: picked.target.id, cargo: cargoId, row: CASE_ROW, run: process.env.RN_RUN_ID ?? null });
        }
        const handHit = await pollUntil(() => readDisplayState(page), (d) => Boolean(d?.hand?.crate && Number(d.hand.crate.meshCount ?? 0) > 0 && d.hand.crateParentIsCargoMount), {
          timeoutMs: 12_000, pollMs: 200, label: "ROW-459-0210-hand-model", log: false,
        });
        const handDisp = handHit.value ?? await readDisplayState(page);
        const handCrate = handDisp?.hand?.crate ?? null;
        await shot("459-0210-hand.png", "手持货物模型（CargoParent 挂点）");
        const beforeGroundIds = new Set((await readGroundCargoTargets(page, cargoId)).map((t) => t.id));
        const groundBefore = Number(await countGroundCargo(page, cargoId));
        const drop = await dropHeldCargoByBackquote(page, { cargoId, expectedGround: groundBefore + 1, testInfo, reason: `${CASE_ID}-0210-drop` });
        if (!drop.ok) {
          inHandCargo = (await readMaskState(page).catch(() => null))?.cargo ? cargoId : null;
          markSkipped(testInfo, CASE_ROW, "input", `按反引号放下货物未在超时内落地（state=${JSON.stringify(drop.state ?? null)} ground=${drop.ground}）`);
          return;
        }
        inHandCargo = null;
        const groundHit = await pollUntil(async () => ({
          disp: await readDisplayState(page),
          targets: await readGroundCargoTargets(page, cargoId),
        }), (x) => {
          const fresh = (x?.targets ?? []).find((t) => !beforeGroundIds.has(t.id));
          const placed = (x?.disp?.ground?.placed ?? []).find((g) => g.cargo === cargoId && fresh && g.id === fresh.id);
          return Boolean(fresh && placed && placed.model && Number(placed.model.meshCount ?? 0) > 0);
        }, { timeoutMs: 10_000, pollMs: 200, label: "ROW-459-0210-ground-model", log: false });
        const gDisp = groundHit.value?.disp ?? await readDisplayState(page);
        const gTargets = groundHit.value?.targets ?? await readGroundCargoTargets(page, cargoId);
        const freshTarget = gTargets.find((t) => !beforeGroundIds.has(t.id)) ?? null;
        const groundEntry = (gDisp?.ground?.placed ?? []).find((g) => g.cargo === cargoId && (!freshTarget || g.id === freshTarget.id)) ?? null;
        const groundModel = groundEntry?.model ?? null;
        await shot("459-0210-ground.png", "放下后地面货物模型与交互点");
        const expectedGroundYaw = Number(freshTarget?.yaw ?? 0);
        const groundYaw = Number(groundEntry?.yaw ?? groundEntry?.root?.rotationY ?? 0);
        const yawDiff = Math.abs(Math.atan2(Math.sin(groundYaw - expectedGroundYaw), Math.cos(groundYaw - expectedGroundYaw)));
        const groundDist = groundEntry?.root && freshTarget ? distXZ(groundEntry.root.position, { x: freshTarget.x, z: freshTarget.z }) : null;
        const problems = [];
        if (!handCrate) problems.push("手持货物 crate 模型缺失（v.crate=null）");
        else {
          if (!handDisp?.hand?.crateParentIsCargoMount) problems.push(`手持货物模型未挂在 person.cargoMount（parent=${handDisp?.hand?.crateParentName ?? "null"} mount=${handDisp?.hand?.cargoMountName ?? "null"}）`);
          if (Number(handCrate.meshCount ?? 0) <= 0) problems.push(`手持模型无网格（meshCount=${handCrate.meshCount}）`);
          if (handCrate.hasFallback === true) problems.push("手持货物显示为兜底/棕黄方块");
          if (!handCrate.name) problems.push("手持模型节点名为空");
        }
        if (!groundEntry || !groundModel) problems.push("地面 GroundCargoView 未显示货物模型");
        else {
          if (Number(groundModel.meshCount ?? 0) <= 0) problems.push(`地面模型无网格（meshCount=${groundModel.meshCount}）`);
          if (groundModel.hasFallback === true) problems.push("地面货物显示为兜底/棕黄方块");
          if (!handCrate || handCrate.signature !== groundModel.signature) problems.push(`地面模型与手持模型外观签名不一致（hand=${handCrate?.signature ?? "无"} ground=${groundModel.signature}）`);
          if (yawDiff > 1e-3) problems.push(`地面模型朝向 ${groundYaw} 与交互点 yaw ${expectedGroundYaw} 不一致`);
          if (groundDist === null || groundDist > 0.05) problems.push(`地面模型中心未对齐交互点（距离=${groundDist}）`);
        }
        summary.limitations.push("0210 地面货物留在场景（随 Location 重建复位），货位按 registry cargo 消费登记；手持/地面朝向仅硬核对挂点与交互点 yaw，比例/穿模以截图人读为准");
        Object.assign(row0210, {
          status: "executed", cargoId, source: picked.source, target: picked.target ?? null,
          hand: {
            crateName: handCrate?.name ?? null, meshCount: handCrate?.meshCount ?? null, hasFallback: handCrate?.hasFallback ?? null,
            signature: handCrate?.signature ?? null, parentName: handDisp?.hand?.crateParentName ?? null,
            parentIsCargoMount: handDisp?.hand?.crateParentIsCargoMount ?? false,
            cargoMountName: handDisp?.hand?.cargoMountName ?? null,
          },
          ground: {
            beforeCount: groundBefore, afterCount: Number(await countGroundCargo(page, cargoId)),
            target: freshTarget, entry: groundEntry ? { id: groundEntry.id, cargo: groundEntry.cargo, source: groundEntry.source, yaw: groundEntry.yaw, root: groundEntry.root, model: groundEntry.model } : null,
            expectedYaw: expectedGroundYaw, yawDiff, distanceToTarget: groundDist,
          },
          visualNote: "手持朝向与角色一致/穿模/比例以 459-0210-hand.png、459-0210-ground.png 关键画面人读为准",
          problems,
        });
        summary.rows[CASE_ROW] = row0210;
        saveResult(testInfo);
        addStep(testInfo, "0210 手持与地面货物模型对比", problems.length ? "failed" : "passed",
          `货物=${cargoId}(${picked.target?.id ?? "已持"}) 手持=${handCrate?.name ?? "无"} 挂点=${handDisp?.hand?.crateParentName ?? "无"} 网格=${handCrate?.meshCount ?? "-"} 兜底=${handCrate?.hasFallback === true} 地面=${groundModel?.name ?? "无"} 签名一致=${Boolean(handCrate && groundModel && handCrate.signature === groundModel.signature)} 地面yaw=${groundYaw} 期望=${expectedGroundYaw} 距点=${groundDist === null ? "-" : groundDist.toFixed(3)}m`);
      });
    } finally {
      try {
        const held = await readMaskState(page).catch(() => null);
        if (held?.cargo) {
          await tapBackquote(page, { testInfo, reason: `${CASE_ID}-cleanup-drop` }).catch(() => null);
          await page.waitForTimeout(700);
          summary.observed.cleanupDrop = { cargo: held.cargo };
        }
        const cleanups = [];
        if (baselines) {
          for (const itemId of ["minidrill", "glasscutter", "jammer", "drill"]) {
            const c = await gmCleanupItemToBaseline(page, itemId, baselines[itemId] ?? 0).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
            cleanups.push({ itemId, baseline: baselines[itemId] ?? 0, ok: c.ok === true, after: c.after ?? null, reason: c.reason ?? null, actions: c.actions ?? null });
          }
        }
        summary.cleanup = { items: cleanups, inHandCargoBeforeCleanup: inHandCargo };
        if (identityBefore) {
          const restored = await restoreIdentity(page, identityBefore).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          summary.identityRestore = restored;
        }
        if (godGuard) {
          const g = await restoreGodGuard(page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${g.before} after=${g.after} ok=${g.ok} method=${g.action}${g.reason ? ` reason=${g.reason}` : ""}` });
          summary.godGuardRestore = g;
          godGuard = null;
        }
        if (!page.isClosed()) await shot("99-restored.png", "收尾恢复身份/锁血/物品基线").catch((err) => log("收尾截图失败", String(err?.message ?? err)));
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (skippedRows.length) {
      // [全 skip 零容忍] 移除 test.skip 落地：行级缺口由末尾 expect(skippedRows).toEqual([]) 硬断言判失败
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]);
    expect(row0208.problems, `0208 迷你钻读条与模型核对问题：${row0208.problems.join("；") || "无"}`).toEqual([]); // A1
    expect(row0209.problems, `0209 劫案工具模型核对问题：${row0209.problems.join("；") || "无"}`).toEqual([]); // A2
    expect(row0210.problems, `0210 手持/地面货物模型对比问题：${row0210.problems.join("；") || "无"}`).toEqual([]); // A3
    expect(skippedRows, "三行业务均应执行（多行 spec 不允许跳过行冒充通过）").toEqual([]); // 多行守卫
  });
});
