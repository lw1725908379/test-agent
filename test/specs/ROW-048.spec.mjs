/**
 * ROW-048 多选交互点滚轮校验（不做 E 交互）：环境归一 → 候选枚举+按 kind 分层抽样 → 逐点下滚/上滚/环绕/大增量/Shift 滚轮/无副作用 → 汇总断言
 * 一句话目的：验证多选世界菜单滚轮逐项切换（跳过 blocked、在可用选项中环绕、不同 delta 每次一格、Shift+滚轮不切换），且仅滚轮不触发躲藏或打开搜刮面板；有效候选失败则任务失败。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test / 一次前置：同一场景内逐点多选交互点一次性扫描；候选按 kind 分层随机抽样（RN048_LIMIT 默认 30，0=全量；RN048_SEED 默认 20261212 固定种子）保证可复现且覆盖多类型
 *   - selfScene：test.use({ scene:false })，由 spec 自己 initTestEnv(roam, skipAll, force) 统一初始化
 *   - 每个候选独立 try/catch 与独立分类：CandidateUnavailable（target-missing/target-menu-unavailable/menu-lost/menu-changed/usable-options/selection-*）→ skip:menu-changed；
 *     消息命中 /\[env\]|data-precondition|输入未激活|遮挡|pending|场景/ → skip:env；其余 → failed 并保留候选失败截图，单点异常不中断后续候选
 *   - 菜单归属与稳定性一律读产品运行态：__loop.input.interaction（live 菜单）+ __loop.input.option（选中下标），归属按 owner/pairedInter/targetId（menuTargetsId）实时判定，不依赖 inter:<id> 命名，不变式由 menuIssue 校验（目标一致、可用项≥2、签名不变、选中项可执行）
 *   - 全部等待产品状态驱动：observeWheel 轮询 readCurrentWorldMenu（timeoutMs 3000 / pollMs 100）；menu-lost 恢复轮询 3s/150ms；wheelStep settle 350ms 仅用于滚轮事件后动画防抖；禁止固定 sleep 当就绪判据
 *   - 动作统一走 guard.act({ allowPromptMenu:true, aliveProbe:false })：地图/输入门禁在先，非移动按键不做 W 活性探测
 *   - 硬断言只读产品状态：产品菜单 selectedIndex、menuSignature、readMenuPrompt 的 hidden/lootOpen；文案/DOM 提示只做诊断
 *   - 每个动作前后截图 + result.json 增量落盘，最后统一断言
 *   - 改逻辑先改注释，注释与代码/assert.json 同步
 *
 * 业务流（单 test，一次前置）：
 *
 * S0 场景与输入前置（test.step「场景与输入前置」）
 *   前置：页面门禁可用；账号已在州服（skipAll 只隐藏引导，不补序章/入州）
 *   动作：initTestEnv(roam=迈阿密, resetStory:true, resetStoryMode:"skipAll", force:true, ensureOnFoot:true) → guardMapGate(reason ROW-048)
 *        → closeIntro 清提示卡 → ensureInput({ timeoutMs:3_000 })（遮挡/焦点/输入就绪）
 *   断言：init.ok、ensureInput.ok（失败按 data-precondition skip）
 *   证据：00-env.png（场景与输入就绪）
 *   结果：角色在迈阿密地面、无遮挡、输入门禁通过
 *
 * S1 候选筛选与抽样（一次）
 *   前置：S0 通过；readMenuPrompt 可读（hidden 应为 false）；readCurrentWorldMenu 返回 available=true
 *   动作：readMenuPrompt 读角色隐藏态；readCurrentWorldMenu 探产品菜单运行态可用性 → listInteractables 过滤 enabled && !hidden
 *        → 逐个 readMenuModel(page, it.id, { atTarget:true })（产品 loc.menuOf 预测模型），usableOptions(model)（!blocked && !disabled）>=2 计入候选
 *        → 统计 noMenu / insufficient → sampleByKind(candidates, SAMPLE_LIMIT, SAMPLE_SEED)：组内 mulberry32 洗牌后按 kind 轮转取样
 *        → annotation 记 candidates/sampled/kinds 与各候选选项数；log [chain] multi-option sample
 *   断言：containers.length>0（否则 data-precondition skip）
 *   证据：无截图；筛选计数写入 annotation 与 ROW-048-summary
 *   结果：得到本次校验的有序候选列表 containers（kind 元数据 + 预测 model）
 *
 * S2 逐候选滚轮校验（循环 containers，单点独立）
 *   前置：候选仍存在（readInteractable(c.id) 非空）；readMenuModel 当前可用项 >=2
 *   动作：resolveStand(page, live, { dists:[1.2,1.6,2.2], strict:true, isFacingOk: menuOnTarget=readMenuPresence(c.id).ok })
 *          （失败再用 faceWithPrompt(steps 6) 鼠标闭环兜底，仍失败 → skip:stand）
 *        → readMenuWithRecovery(signature)：readCurrentWorldMenu(page, c.id) + menuIssue(state, c.id, sig)；issue=menu-lost 时 faceWithPrompt + 3s/150ms 轮询恢复
 *          （initialIssue=product-menu-unavailable → 抛「产品菜单运行态不可读取」→ failed；其余 issue → CandidateUnavailable）
 *        → 记 signature=menuSignature(menu)、m=usableOptions(menu)、start=selectedIndex → 截图（候选菜单，证据文件名由 evidenceName(c.id,"menu") 生成）
 *        → 在 act({ allowPromptMenu:true, aliveProbe:false, reason:"048-<id>-wheel-<down|up>" }) 内：
 *          对 direction ∈ [1, -1]：循环 i=1..m：
 *            requireCurrent()（每次重读并校验 signature 不变）→ expected=nextSelectableIndex(options, selectedIndex, direction)（跳过 blocked/disabled 并环绕）
 *            → delta = direction * (i===2 ? WHEEL_DELTA_LARGE=480 : WHEEL_DELTA=120) → wheelStep(page, { deltaY: delta })
 *            → observeWheel(() => readCurrentWorldMenu(page, c.id), c.id, signature, expected, { timeoutMs:3000, pollMs:100 })
 *            → issue 非空 → CandidateUnavailable；否则 expect(selectedIndex === expected)
 *          方向循环结束后 expect(cur === start)（环绕回起点）
 *        → 在 act(..., reason:"048-<id>-wheel-shift") 内：wheelStep({ deltaY:-120, shift:true }) → requireCurrent() → expect selectedIndex 不变
 *        → 截图（候选滚轮后，evidenceName(c.id,"after")）→ readMenuPrompt 读 hidden / lootOpen / selectedIndex
 *   断言（与 assert.json A1-A7 对应）：
 *        A2/A3：每个滚轮步 observed.state.selectedIndex===expected（正向 & 反向逐项切换、跳过锁定项、480 大增量同样一格）
 *        环绕：cur===start
 *        A4：Shift+滚轮后 selectedIndex===before.selectedIndex
 *        A5：after.hidden===false（滚轮不应触发躲藏）
 *        A6：after.lootOpen===false（滚轮不应打开搜刮面板）
 *   证据：00-env.png（固定清单）；候选菜单/滚轮后及各类失败现场截图由 evidenceName 动态命名（过程证据，不在 assert.json 固定清单）
 *   结果：候选 → r.status="verified"，addStep「容器 <id>」passed；CandidateUnavailable → skip:menu-changed；环境类异常 → skip:env；其余 → failed；结果全部进 results
 *
 * S3 汇总与统一断言
 *   动作：attach ROW-048-summary（scene + containers 各点 status/steps/error）→ classifyResults(results) 得 verified/skipped/failed/status
 *        → addStep「汇总」→ annotation text-check 记计数 → 无 verified 且无 failed → 抛错(data-precondition 无有效多选目标)
 *   断言（assert.json A1/A7）：
 *        A7：failed.length===0（有效候选滚轮校验失败即任务失败，expect failed 0）
 *        A1：verified.length>0（至少一个有效交互点完成滚轮校验）
 *   证据：ROW-048-summary 附件 + result.json（中文 steps/shots）
 *   结果：只读滚轮（不按 E、不改背包/躲藏/容器状态），无账号副作用
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；候选级 skip 只跳过该点并记原因，不中断后续候选）：
 *   - scene：initTestEnv(roam) 失败（${init.reason}）；readCurrentWorldMenu.available=false（__loop.input 不可用）；当前场景无可用选项≥2 的交互点（candidates/containers 为空）；无 verified 且无 failed（无有效多选目标）
 *   - state：角色处于躲藏状态（readMenuPrompt.hidden=true）；候选菜单可用选项 <2 或目标/菜单运行中变化（CandidateUnavailable：target-missing / target-menu-unavailable / menu-lost 恢复失败 / menu-changed / usable-options / selection-*）；product-menu-unavailable 归产品失败不 skip
 *   - input：ensureInput !ok（overlay/焦点/输入被阻塞）；resolveStand 站位失败（skip:stand）；act 内输入未激活/遮挡/pending 等环境异常（skip:env）
 *   - inventory：无
 *
 * 资源预算：无一次性资源（不消耗容器/门/掉落/存档槽，只滚轮不交互）；抽样上限 RN048_LIMIT 默认 30（0=全量）、RN048_SEED 默认 20261212；候选耗尽/跳过后以 skipped 计数写入 summary。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png
 *
 * 断言顺序：每个候选先站位/读菜单并截图，再做滚轮与 Shift 断言，最后汇总统一断言 failed=0 与 verified>0；硬断言只读产品菜单状态，DOM 提示/文案仅诊断。
 * 预期耗时：约 5–12 分钟（上限 20 分钟，test.setTimeout 1_200_000）：前置约 40–60 秒；候选枚举约 10–30 秒；每候选约 8–20 秒（站位 + 下/上滚各 m 步，每步轮询 ≤3s + 350ms 动画防抖 + Shift 与无副作用检查），随 RN048_LIMIT 与候选选项数线性变化。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { act } from "../flows/guard.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { guardMapGate } from "../flows/guard.mjs";
import { readInteractable, resolveStand, faceWithPrompt } from "../flows/stand.mjs";
import { listInteractables } from "../../packages/precise-interact/index.mjs";
import {
  readMenuPrompt,
  readMenuModel,
  wheelStep,
  nextSelectableIndex,
} from "../flows/multi-option.mjs";
import { usableOptions, menuSignature, menuIssue, readCurrentWorldMenu, readMenuPresence, observeWheel, classifyResults, evidenceName } from "../flows/row-048-menu.mjs";

// ROW-048：迈阿密多选交互点的滚轮校验（不做 E 交互）。
//
// 业务流（单 test，一次前置）：
//   1. initTestEnv 重置 SKIP_ALL → travel.go 到迈阿密（roam）→ 产品状态门禁。
//   2. 实时枚举 loc.inter，用产品 loc.menuOf(atTarget) 筛出至少两个未锁定选项；
//      按 kind 分层抽样（默认 30；RN048_LIMIT=0 全量，RN048_SEED 固定种子）。
//   3. 每个交互点：resolveStand(strict) 按真实交互半径 + 胶囊 + 落点校验 TP/朝向；
//      读产品菜单模型 → 下滚/上滚（跳过 blocked/环绕）→ Shift 不切换 → 确认无躲藏/搜刮副作用。
//      菜单归属用 live 菜单的 owner/pairedInter/targetId 实时判定（menuTargetsId），不依赖 inter:<id> 命名。
//   4. 每个点输出 menu/after（失败另存 failed/stand-fail/no-menu）截图 + result.json；
//      单点异常记录并继续；有效目标失败则任务失败，无有效目标则按前置不足跳过。
//
// 滚轮断言读取产品 input.interaction/option；每步确认目标及选项未变化。
// 说明：SKIP_ALL 只隐藏引导，不补序章/入州；本用例要求账号已在 realm/州服。
const SCENE_ID = "roam"; // 迈阿密
const WHEEL_DELTA = 120;
const WHEEL_DELTA_LARGE = 480; // 验证 Math.sign：大小不影响步数
const SAMPLE_LIMIT = Number(process.env.RN048_LIMIT || 30); // 分层随机抽样数；0=全量
const SAMPLE_SEED = Number(process.env.RN048_SEED || 20261212);

class CandidateUnavailable extends Error {
  constructor(reason, state = null) { super(reason); this.reason = reason; this.state = state; }
}

const steps = [];
const shots = [];

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-048",
      name: "多选项滚轮选中",
      module: "进入与准备",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
    }, null, 2));
  } catch { /* ignore */ }
};

const addStep = (testInfo, name, status, message) => {
  name = humanStepName(name);
  message = humanStepMessage(message);
  steps.push({ name, status, message, durationMs: null });
  console.log(new Date().toISOString(), "[chain]", `步骤 ${steps.length} ${status} ${name} | ${message}`);
  saveResult(testInfo);
};

const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 2; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(200);
  }
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  shots.push({ name, label, path: file, size });
  await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return file;
};

test.describe.configure({ retries: 0 });
test.use({ scene: false }); // 由 initTestEnv 显式 SKIP_ALL + travel.go 到迈阿密

test.describe("ROW-048 多选容器滚轮校验", () => {
  test("多选交互点逐个校验滚轮切换（不做 E 交互）", async ({ game }, testInfo) => {
    test.setTimeout(1_200_000);
    const { page } = game;

    await test.step("场景与输入前置", async () => {
      const init = await initTestEnv(page, SCENE_ID, {
        resetStory: true,
        resetStoryMode: "skipAll",
        force: true,
        ensureOnFoot: true,
        testInfo,
        why: "ROW-048",
      });
      if (!init.ok) {
        addStep(testInfo, "场景与输入前置", "skipped", `initTestEnv(${SCENE_ID}) 失败：${init.reason}`);
        throw new Error( `data-precondition: 环境初始化失败（${init.reason}）`);
      }
      await guardMapGate(page, { test, testInfo, reason: "ROW-048" });
      await closeIntro(page);
      const ub = await ensureInput(page, { timeoutMs: 3_000 });
      if (!ub.ok) {
        addStep(testInfo, "场景与输入前置", "skipped", `输入被阻塞：${ub.reason ?? ub.overlay?.state ?? "unknown"}`);
        throw new Error( `data-precondition: 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
      }
      await shot(page, testInfo, "00-env.png", "场景与输入就绪");
      addStep(testInfo, "场景与输入前置", "passed", `场景=${SCENE_ID} 输入=ok`);
    });

    const initial = await readMenuPrompt(page);
    if (initial.hidden) throw new Error( "data-precondition: 角色处于躲藏状态（hidden=true，无法验证多选项 menu）");
    if (!(await readCurrentWorldMenu(page)).available) {
      throw new Error( "data-precondition: 场景产品菜单状态不可读取（__loop.input 不可用）");
    }

    const all = (await listInteractables(page)).filter((it) => it.enabled && !it.hidden);
    const candidates = [];
    const filtered = { noMenu: 0, insufficient: 0 };
    for (const it of all) {
      const model = await readMenuModel(page, it.id, { atTarget: true });
      if (!model) filtered.noMenu += 1;
      else if (usableOptions(model) < 2) filtered.insufficient += 1;
      else candidates.push({ ...it, model });
    }
    const containers = sampleByKind(candidates, SAMPLE_LIMIT, SAMPLE_SEED);
    if (!containers.length) {
      addStep(testInfo, "候选筛选", "skipped", `场景 ${SCENE_ID}；交互点 ${all.length}；无菜单 ${filtered.noMenu}；可用选项不足 ${filtered.insufficient}`);
      throw new Error( `data-precondition: 当前场景没有至少两个可用选项的交互点（locId=${SCENE_ID}，inter=${all.length}）`);
    }
    const sampledKinds = containers.reduce((m, c) => { const k = c.kind ?? "?"; m[k] = (m[k] ?? 0) + 1; return m; }, {});
    testInfo.annotations.push({
      type: "text-check",
      description: `multi-option candidates=${candidates.length} sampled=${containers.length} kinds=${JSON.stringify(sampledKinds)} | ${containers.map((c) => `${c.id}(${c.model.options.length})`).join(",")}`,
    });
    console.log(new Date().toISOString(), "[chain]", "multi-option sample", JSON.stringify({
      total: candidates.length, filtered, sampled: containers.length, limit: SAMPLE_LIMIT, seed: SAMPLE_SEED, kinds: sampledKinds,
      ids: containers.map((c) => `${c.kind}:${c.id}`),
    }));

    const results = [];
    for (const c of containers) {
      await test.step(`容器 ${c.id}（${c.label}）`, async () => {
        const r = { id: c.id, label: c.label, kind: c.kind, status: "pending", steps: {} };
        results.push(r);

        try {
        // 站位/朝向：resolveStand → findStand + 落点强校验；face 判据用“菜单出现且归属目标”，不靠 label 文本
        const live = await readInteractable(page, c.id);
        if (!live) throw new CandidateUnavailable("target-missing");
        const menuOnTarget = async () => (await readMenuPresence(page, c.id)).ok;
        let stand = await resolveStand(page, live, { dists: [1.2, 1.6, 2.2], strict: true, isFacingOk: menuOnTarget });
        // 兜底：resolveStand 的 yaw 写入可能被相机回弹，再用鼠标闭环对一次脸
        if (!stand.ok && (stand.stand || await menuOnTarget())) {
          await faceWithPrompt(page, live, { steps: 6, isFacingOk: menuOnTarget });
          if (await menuOnTarget()) {
            stand = { ...stand, ok: true, faceFallback: true, face: { ...(stand.face ?? {}), method: "menu-fallback" } };
          }
        }
        r.steps.stand = { ok: stand.ok, reason: stand.reason ?? null, faceFallback: Boolean(stand.faceFallback), trace: (stand.trace ?? []).slice(-2) };
        if (!stand.ok) {
          r.status = "skip:stand";
          await shot(page, testInfo, evidenceName(c.id, "stand-fail"), `${c.label} 站位失败`).catch(() => null);
          addStep(testInfo, `容器 ${c.id}`, "skipped", `站位失败：${stand.reason ?? "unknown"}`);
          return;
        }

        if (!(await readInteractable(page, c.id))) throw new CandidateUnavailable("target-missing");
        const currentModel = await readMenuModel(page, c.id);
        if (!currentModel || usableOptions(currentModel) < 2) throw new CandidateUnavailable("target-menu-unavailable");
        // atTarget 只是采样预测；配对交互（容器+躲藏槽）的预测签名本就与合并后的 live 菜单不同，
        // 归属统一由 live 菜单的 owner/pairedInter/targetId 判定（menuIssue），不再比较预测签名。
        // menu-lost 时先重对脸 + 轮询菜单（相机回弹/长门禁都会让菜单掉），仍不在才按前置失效跳过。
        const readMenuWithRecovery = async (sig = null) => {
          let state = await readCurrentWorldMenu(page, c.id);
          let issue = menuIssue(state, c.id, sig);
          if (issue === "menu-lost") {
            await faceWithPrompt(page, live, { steps: 6, isFacingOk: menuOnTarget });
            const t0 = Date.now();
            while (Date.now() - t0 < 3_000) {
              state = await readCurrentWorldMenu(page, c.id);
              issue = menuIssue(state, c.id, sig);
              if (!issue) break;
              await page.waitForTimeout(150);
            }
          }
          return { state, issue };
        };
        const initial = await readMenuWithRecovery(null);
        const initialState = initial.state;
        const initialIssue = initial.issue;
        if (initialIssue === "product-menu-unavailable") throw new Error("产品菜单运行态不可读取");
        if (initialIssue) throw new CandidateUnavailable(initialIssue, initialState);
        const signature = menuSignature(initialState.menu);
        const m = usableOptions(initialState.menu);
        const start = initialState.selectedIndex;
        r.steps.menu = initialState;
        const requireCurrent = async () => {
          const { state, issue } = await readMenuWithRecovery(signature);
          if (issue === "product-menu-unavailable") throw new Error("产品菜单运行态不可读取");
          if (issue) throw new CandidateUnavailable(issue, state);
          return state;
        };
        await shot(page, testInfo, evidenceName(c.id, "menu"), `${c.label} 滚轮菜单`);

        let cur = start;
        for (const direction of [1, -1]) {
          const trace = [];
          r.steps[direction === 1 ? "wheelDown" : "wheelUp"] = { start, selectable: m, trace };
          await act(page, async () => {
            for (let i = 1; i <= m; i += 1) {
              const before = await requireCurrent();
              const expected = nextSelectableIndex(before.menu.options, before.selectedIndex, direction);
              const delta = direction * (i === 2 ? WHEEL_DELTA_LARGE : WHEEL_DELTA);
              await wheelStep(page, { deltaY: delta });
              const observed = await observeWheel(() => readCurrentWorldMenu(page, c.id), c.id, signature, expected, { wait: (ms) => page.waitForTimeout(ms) });
              trace.push({ step: i, delta, before: before.selectedIndex, expected, actual: observed.state?.selectedIndex ?? null, issue: observed.issue });
              if (observed.issue) throw new CandidateUnavailable(observed.issue, observed.state);
              expect(observed.state.selectedIndex, `[${c.id}] 滚轮应切换到下一可用选项（trace=${JSON.stringify(trace)}）`).toBe(expected);
              cur = observed.state.selectedIndex;
            }
          }, { allowPromptMenu: true, aliveProbe: false, reason: `048-${c.id}-wheel-${direction === 1 ? "down" : "up"}` });
          expect(cur, `[${c.id}] 滚轮应环绕回起点（trace=${JSON.stringify(trace)}）`).toBe(start);
        }

        await act(page, async () => {
          const before = await requireCurrent();
          await wheelStep(page, { deltaY: -WHEEL_DELTA, shift: true });
          const afterShift = await requireCurrent();
          expect(afterShift.selectedIndex, `[${c.id}] Shift+滚轮不应切换菜单`).toBe(before.selectedIndex);
        }, { allowPromptMenu: true, aliveProbe: false, reason: `048-${c.id}-wheel-shift` });

        // 本步只校验滚轮：不得产生交互副作用（未按 E → 不躲藏、不打开搜刮面板）
        await shot(page, testInfo, evidenceName(c.id, "after"), `${c.label} 滚轮后`);
        const after = await readMenuPrompt(page);
        r.steps.afterWheel = { hidden: after.hidden, lootOpen: after.lootOpen, selectedIndex: after.selectedIndex };
        expect(after.hidden, `[${c.id}] 滚轮不应触发躲藏（hidden）`).toBe(false);
        expect(after.lootOpen, `[${c.id}] 滚轮不应打开搜刮面板（loot-shell）`).toBe(false);

        r.status = "verified";
        addStep(testInfo, `容器 ${c.id}`, "passed", `可切换 ${m} 项；下滚 ${m} 步、上滚 ${m} 步；Shift 不切换；未触发躲藏/搜刮`);
        } catch (err) {
          if (err instanceof CandidateUnavailable) {
            r.status = "skip:menu-changed";
            r.error = err.reason;
            r.steps.lastState = err.state;
            if (err.state) console.log(new Date().toISOString(), "[chain]", "candidate-unavailable", JSON.stringify({ id: c.id, reason: err.reason, state: err.state }));
            await shot(page, testInfo, evidenceName(c.id, "unavailable"), `${c.label} 菜单不可用`).catch(() => null);
            addStep(testInfo, `交互点 ${c.id}`, "skipped", `候选前置变化：${err.reason}`);
            return;
          }
          const msg = String(err?.message ?? err);
          // 环境/前置类（遮挡、pending、输入未激活、场景）不算产品失败：记 skip 并保留现场
          if (/\[env\]|data-precondition|输入未激活|遮挡|pending|场景/.test(msg)) {
            r.status = "skip:env";
            r.error = msg.slice(0, 300);
            r.steps.lastState = await readCurrentWorldMenu(page, c.id).catch(() => null);
            await shot(page, testInfo, evidenceName(c.id, "unavailable"), `${c.label} 环境前置不满足`).catch(() => null);
            addStep(testInfo, `交互点 ${c.id}`, "skipped", `环境前置不满足：${msg.slice(0, 160)}`);
            return;
          }
          r.status = "failed";
          r.error = String(err?.message ?? err).slice(0, 300);
          r.steps.lastState = await readCurrentWorldMenu(page, c.id).catch(() => null);
          await shot(page, testInfo, evidenceName(c.id, "failed"), `${c.label} 校验失败`).catch(() => null);
          addStep(testInfo, `交互点 ${c.id}`, "failed", r.error);
        }
      });
    }

    await testInfo.attach("ROW-048-summary", {
      body: JSON.stringify({ scene: SCENE_ID, containers: results }, null, 2),
      contentType: "application/json",
    });

    const { verified, skipped, failed, status } = classifyResults(results);
    addStep(testInfo, "汇总", status,
      `交互点 ${containers.length}；校验通过 ${verified.length}；前置跳过 ${skipped.length}；失败 ${failed.length}`);
    testInfo.annotations.push({
      type: "text-check",
      description: `containers: ${containers.length} | wheel-verified=${verified.length} skipped=${skipped.length} failed=${failed.length}`,
    });

    if (!verified.length && !failed.length) {
      throw new Error( `data-precondition: 无有效多选目标（场景=${SCENE_ID}；${skipped.map((x) => `${x.id}:${x.error ?? x.steps.stand?.reason ?? x.status}`).join("; ")}）`);
    }
    expect(failed.length, `有效交互点滚轮校验失败：${failed.map((x) => `${x.id}:${x.error}`).join("；")}`).toBe(0);
    expect(verified.length, `应至少有一个交互点完成滚轮校验（结果=${JSON.stringify(results.map((x) => [x.id, x.status]))}）`).toBeGreaterThan(0);
  });
});

/** 按 kind 分层随机抽样：先组内洗牌，再轮询各类型取样，避免只跑列表前几个。 */
const sampleByKind = (items, limit, seed) => {
  const mulberry32 = (a) => () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const rng = mulberry32(Number(seed) || 1);
  const shuffle = (arr) => {
    for (let i = arr.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  };
  const all = shuffle([...items]);
  if (!limit || limit >= all.length) return all;
  const groups = new Map();
  for (const it of all) {
    const k = it.kind ?? "?";
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(it);
  }
  const kinds = [...groups.keys()].sort();
  for (const k of kinds) shuffle(groups.get(k));
  const out = [];
  for (let round = 0; out.length < limit; round += 1) {
    let added = false;
    for (const k of kinds) {
      const g = groups.get(k);
      if (round < g.length) {
        out.push(g[round]);
        added = true;
        if (out.length >= limit) break;
      }
    }
    if (!added) break;
  }
  return out;
};
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
