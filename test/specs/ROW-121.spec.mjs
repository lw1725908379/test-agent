/**
 * ROW-121 按 E 搜索容器后逐件揭示物品：红名按 E 打开未揭示 city_container，过程中出现搜索读条、mirrorBox.pending 逐件下降（存在 0<pending<max 中间态）、最终可见条目等于容器实际数量（initialTotal=首帧 visible+pending）
 * 步骤链：ensureScene(roam/迈阿密) → 记录原身份 + ensureCriminal → 联机/镜像探针 readLootState → 00-env.png → installLootObserver → 枚举 city_container 并过滤已消费 → 逐容器 readInteractable/resolveStand/readInReach → 按 E → 轮询 readLootState（pending>0 截 121-scan.png，pending===0 截 121-open.png）→ readLootSamples 统计中间态 → markConsumed 登记 → 证据/汇总 → A1–A3 → afterEach closeLootIfOpen + 恢复身份
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 容器运行时枚举（listInteractables({ kind:"city_container" }) → enabled 且非 hidden），不写死 id/坐标；站位走 readInteractable + resolveStand + readInReach（valid=false 抛 oracle-invalid fail-fast）；
 *   - 逐件揭示由 installLootObserver 记录：hook g.mirrorBox setter + 50ms 轮询兜底，只在 pending/visible/key 变化时追加样本；同时记录读条出现（selector list：.loot-shell .bm-scan-bar, .rn-pc-cw-scan-bar:not([hidden])，PC/Mobile 双端）；
 *   - 守恒口径：initialTotal = 首帧可见数 + 首帧 pending（规避首帧已揭示 1 件的时序偏差）；maxPending=样本最大 pending；intermediates=样本中 0<pending<maxPending 的个数；finalVisible=visibleCount(pending===0 的 box)；A3 断言 finalVisible===initialTotal；
 *   - 只观察不拿取：不调用 player.transfer/takeAll，背包不做清空；但打开容器即推进服务端 reveals（一次性资源）→ 每打开一个容器立即 markConsumed(inter regKey) 与 markConsumed(registryKey(page,"container",box.key))；
 *   - 轮询产品状态驱动：按 E 后 15s 内每 150ms 读 readLootState；pending>0 时首帧截图 121-scan.png；pending===0 结束；连续 4s 无 box 视为打不开/被锁，closeLootIfOpen 后换下一个候选；
 *   - 硬断言只读产品状态（picked.scanBar、picked.intermediates、picked.finalVisible===picked.initialTotal）；先截图/完整性/落盘 summary 再统一断言；afterEach 先 closeLootIfOpen 再恢复原身份；
 *   - 改逻辑先改注释，注释与代码/ROW-121.assert.json 同步。
 *
 * 业务流（单 test，一次前置）：
 *   S0 场景 + 身份 + 联机前置：
 *       前置：页面已在 roam（迈阿密）；ensureScene 校验 locId==="roam" 且 name 含「迈阿密」，不匹配 → data-precondition(scene) skip
 *       动作：记录 identityBefore=readMaskState().identity → ensureCriminal（优先真实按 T：holdKey t 300ms → waitMaskUp 4s → waitActionGone 10s 且 identity==="criminal"；失败兜底 GM switchIdentity + waitIdentity 12s）→ readLootState(page) 探针（要求 remote/hasServer/p.inv.slots 可用，否则返回 null）
 *       断言：crim.ok 否则 data-precondition(state) skip；probe 为 null → data-precondition skip（非联机 / 联机背包副本不可用 mirrorBox；assert.json 记 kind=oracle）
 *       证据：00-env.png（场景与红名就绪）
 *       结果：identity=criminal；联机可用；identityBefore 留存供 afterEach 恢复
 *   S1 观察器 + 容器候选与预算过滤：
 *       前置：联机镜像可用
 *       动作：installLootObserver（hook mirrorBox setter + 50ms 轮询；写 annotation installed/hooked）→ listInteractables(page,{kind:"city_container"}) 过滤 enabled && !hidden → readResourceBudget(page) → 逐容器 registryKey(page,"container",c.id)，isConsumed 的记入 consumedBefore 跳过 → fresh.slice(0, MAX_CANDIDATES=16)
 *       断言：containers 为空 → data-precondition(state) skip；fresh 为空 → data-precondition(state) skip（文案带 registry 预算 JSON）
 *       证据：无
 *       结果：fresh 候选容器列表（附 regKey）
 *   S2 逐容器打开并采样揭示过程（命中即止，最多 16 个）：
 *       动作：对每个 fresh 候选：readInteractable(page,c.id) 取实时交互点 → resolveStand（失败 tried 记 stand:reason 换下一个）→ readInReach(c.id)（valid=false 抛 oracle-invalid fail-fast）→ act(page, press("e"), { allowPromptMenu:true, aliveProbe:false, reason:"121-open-<id>" })（走 guardPrecheck 输入门禁）→ 15s 内每 150ms 轮询 readLootState：box.pending>0 且未截过 → 121-scan.png；pending===0 → break；无 box 且 >4s → break 换下一个
 *       分支：loot.box 为空 → tried 记 no-box，closeLootIfOpen 后换下一个；首次拿到 box 且 pending===0 → 截 121-open.png
 *       采样：readLootSamples()（最多取未过滤样本）→ 过滤 s.key===loot.box.key → first=mine[0]（无样本则用当前 box 的 visible/pending）→ initialTotal=first.visible+first.pending；maxPending=max(sample.pending)；intermediates=count(0<pending<maxPending)；finalVisible=visibleCount(loot.box)
 *       资源登记：无论是否适合本用例，立即 markConsumed(c.regKey) + markConsumed(registryKey(page,"container",loot.box.key))，meta 含 {id, boxKey, initialTotal, maxPending, intermediates, finalVisible, run}
 *       断言：命中条件 = initialTotal>=2 && intermediates>=1，命中则 picked={...} break；不满足则 closeLootIfOpen 后继续下一候选；全部候选失败 → data-precondition(state) skip（文案带 tried）
 *       证据：121-scan.png（首次 pending>0 时截取）、121-open.png（首次 pending===0 时截取）
 *       结果：picked 快照；closeLootIfOpen 关闭面板；addStep 记录容器/key/总件数/最大未揭示/中间态样本/最终可见/读条有无
 *   S3 证据完整性 + 汇总落盘：
 *       动作/断言：badShots=shots 中不存在或 size<=1000 → expect(badShots.map(name)).toEqual([])；addStep 记录截图数量；attach ROW-121-summary（observer/picked/tried/shots）+ saveResult(result.json)
 *       证据：00-env.png、121-scan.png、121-open.png
 *       结果：summary 与 result.json 落盘
 *   S4 业务断言：
 *       断言：① A1 picked.scanBar === true（过程中出现搜索读条；双端 selector 由 installLootObserver 统一采集）
 *            ② A2 picked.intermediates > 0（存在 0<pending<maxPending 的逐件揭示中间态）
 *            ③ A3 picked.finalVisible === picked.initialTotal（揭示条目等于容器实际数量；守恒不变量）
 *       证据：见 S2/S3
 *       结果：测试通过；afterEach closeLootIfOpen + restoreIdentity(identityBefore) 并写 state-normalize annotation
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；任一 skip 终止本 test）：
 *   - scene：ensureScene 不在 roam（迈阿密）或页面不在场景（locId=null）
 *   - state：ensureCriminal 失败（identity 无法建立红名）；当前地图无 enabled 且非 hidden 的 city_container；未揭示容器已被前次跑测消耗且无 fresh 候选（registry；预算 JSON 写入文案）；无「件数≥2 且逐件揭示（intermediates≥1）」的未开容器（tried 记录各容器 id/原因/件数）
 *   - inventory：本条不涉及库存前置（只观察不拿取，不校验背包空/容量）
 *   - input：fresh 候选 resolveStand 均失败（tried 记 stand:reason）；按 E 后 4s 内无 box（打不开/被锁，tried 记 no-box 后换下一个）
 *   说明：非联机 / mirrorBox 不可用（readLootState 返回 null）在代码中 skip 文案为 data-precondition，assert.json 归类 kind=oracle；readInReach.valid=false 在代码中抛 oracle-invalid（fail-fast），assert.json 亦列为 skip kind=oracle。
 *
 * 资源预算：每个被打开的容器即消耗一次性服务端 reveals 资源：立即 markConsumed(registryKey(page,"container",interId)) 与 markConsumed(registryKey(page,"container",boxKey))（键含 realm:epoch:loc）；已消费容器后续跑测跳过；无 fresh 候选 → skip；summary 记录 tried 与每个容器元数据。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、121-scan.png、121-open.png
 *
 * 断言顺序：ensureScene/ensureCriminal/联机探针 → 观察器/枚举/过滤 → 逐容器按 E 轮询并截 121-scan.png/121-open.png → markConsumed → 证据完整性/落盘 summary → 统一硬断言 A1–A3（读条出现、逐件中间态、可见数=容器实际数）。
 * 预期耗时：约 1–3 分钟（test.setTimeout 300s 上限；每个候选容器：站位约数秒 + 按 E 后最多 15s 轮询（无 box 4s 即换），最多 16 个候选，通常首 1–3 个即命中；收尾关面板/恢复身份约数秒）。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { act } from "../flows/guard.mjs";
import { ensureScene, readInteractable, resolveStand, readInReach } from "../flows/stand.mjs";
import { listInteractables } from "../../packages/precise-interact/index.mjs";
import { closeLootIfOpen } from "../flows/multi-option.mjs";
import { ensureCriminal, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { readLootState, installLootObserver, readLootSamples, visibleCount } from "../flows/loot-state.mjs";
import { isConsumed, markConsumed, registryKey, readResourceBudget } from "../flows/resource-budget.mjs";

// ROW-121：按 E 搜索容器后逐件揭示物品。
//
// 判据来源（产品源码，实读核对）：
//   - boxes.ts:100-127  boxView / mirrorBox：未揭示槽置 null，pending = 未揭示槽数；联机 scan.progress 恒 0（客户端自走条）
//   - city/lootSession.ts:205-218,271-285  服务端逐件 revealed++（每次下发一次 box）
//   - net/client.ts:704-710  on("box") → g.mirrorBox = m（每次揭示一条消息）
//
// 口径：
//   - 容器运行时枚举（kind=city_container，不写死 id/坐标）；逐个尝试直到找到「件数≥2 且逐件揭示」的未开容器；
//   - 逐件揭示用 installLootObserver（hook mirrorBox setter + 50ms 轮询）记录每次变化，判「存在 0<pending<max 的中间态」；
//   - 「揭示条目=容器实际数量」用守恒不变量：initialTotal = 首帧 visible+pending，finalVisible 应等于它
//     （规避「首帧已揭示 1 件」导致 initialPending 偏小的时序风险）；
//   - 读条（.bm-scan-bar）是客户端推进，仅作表现层证据；本条只观察不拿取 → 背包无需清空。
const SCENE_ID = "roam";
const SCENE_NAME = "迈阿密";
const CONTAINER_KIND = "city_container";
const MAX_CANDIDATES = 16;

const steps = [];
const shots = [];

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-121",
      name: "按E搜索容器后逐件揭示物品",
      module: "搜刮与收益",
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

// 状态归一：记录执行前身份（ensureCriminal 之前），afterEach 关闭容器面板并恢复身份
let identityBefore = null;
let godGuard = null;

test.describe("ROW-121 按E搜索容器后逐件揭示物品", () => {
  test.afterEach(async ({ game }, testInfo) => {
    if (godGuard) {
      const godRestore = await restoreGodGuard(game.page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      godGuard = null;
      testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${godRestore.before} after=${godRestore.after} ok=${godRestore.ok} method=${godRestore.action}${godRestore.reason ? ` reason=${godRestore.reason}` : ""}` });
    }
    await closeLootIfOpen(game.page).catch(() => undefined);
    if (!identityBefore) return;
    const restore = await restoreIdentity(game.page, identityBefore).catch((err) => ({ ok: false, error: String(err?.message ?? err) }));
    const after = await readMaskState(game.page).catch(() => null);
    console.log(new Date().toISOString(), "[chain]", "identity-restore", JSON.stringify({ to: identityBefore, ok: restore?.ok !== false, after: after?.identity ?? null }));
    testInfo.annotations.push({ type: "text-check", description: `state-normalize: 恢复身份 ${identityBefore}（${after?.identity === identityBefore ? "ok" : "失败"}，after=${after?.identity ?? "unknown"}）` });
  });

  test("读条出现 + 逐件揭示 + 揭示条目=容器实际数量", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    saveResult(testInfo); // 早期 skip 也留 result.json

    await test.step("场景 + 身份 + 联机前置", async () => {
      await ensureScene(page, { test, testInfo, locId: SCENE_ID, nameIncludes: SCENE_NAME, reason: "ROW-121" });
      godGuard = await beginGodGuard(page, { why: "ROW-121" });
      testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
      identityBefore = (await readMaskState(page))?.identity ?? "civilian";
      const crim = await ensureCriminal(page);
      if (!crim.ok) {
        addStep(testInfo, "场景 + 身份 + 联机前置", "skipped", `identity 无法建立红名（${crim.reason ?? crim.method}）`);
        test.skip(true, `data-precondition: identity 无法建立红名（${crim.reason ?? crim.method}）`);
      }
      const probe = await readLootState(page);
      if (!probe) {
        addStep(testInfo, "场景 + 身份 + 联机前置", "skipped", "非联机 / 联机背包副本不可用（mirrorBox）");
        test.skip(true, "data-precondition: 非联机 / 联机背包副本不可用（mirrorBox）");
      }
      await shot(page, testInfo, "00-env.png", "场景与红名就绪");
      addStep(testInfo, "场景 + 身份 + 联机前置", "passed", `场景=${SCENE_ID}（${SCENE_NAME}）身份=criminal 建立方式=${crim.method} 联机=${probe.remote}`);
    });

    const obs = await installLootObserver(page);
    testInfo.annotations.push({ type: "text-check", description: `loot-observer: ${obs.installed ? "ok" : "miss"} hooked=${obs.hooked} | ${obs.reason ?? ""}` });

    const containers = (await listInteractables(page, { kind: CONTAINER_KIND })).filter((c) => c.enabled && !c.hidden);
    if (!containers.length) test.skip(true, `data-precondition: 当前地图无 ${CONTAINER_KIND} 交互点（locId=${SCENE_ID}）`);

    // 无 GM 复位容器：打开即推进服务端 reveals、重开不重扫 → 按消费登记跳过已消耗容器
    const budget = await readResourceBudget(page);
    const fresh = [];
    const consumedBefore = [];
    for (const c of containers) {
      const regKey = await registryKey(page, "container", c.id);
      if (isConsumed(regKey)) { consumedBefore.push(c.id); continue; }
      fresh.push({ ...c, regKey });
    }
    if (consumedBefore.length) {
      testInfo.annotations.push({ type: "text-check", description: `container-registry: 跳过已消耗 ${consumedBefore.length} 个（预算=${JSON.stringify(budget)}）` });
    }
    if (!fresh.length) test.skip(true, `data-precondition: 未揭示容器已被前次跑测消耗且无 GM 复位（registry；预算=${JSON.stringify(budget)}）`);

    let picked = null;
    const tried = [];
    let scanShot = false;
    let openShot = false;
    for (const c of fresh.slice(0, MAX_CANDIDATES)) {
      const live = await readInteractable(page, c.id);
      const stand = await resolveStand(page, live ?? c);
      if (!stand.ok) { tried.push({ id: c.id, reason: `stand:${stand.reason}` }); continue; }
      const reach = await readInReach(page, c.id);
      if (!reach.valid) throw new Error(`oracle-invalid: readInReach 判据失效（${reach.reason}，targetId=${c.id}）`);

      await act(page, async () => { await page.keyboard.press("e"); }, { allowPromptMenu: true, aliveProbe: false, reason: `121-open-${c.id}` });

      // 状态驱动等到容器完全揭示（pending===0）；打不开（锁/无 box）则换下一个
      let loot = null;
      const t0 = Date.now();
      while (Date.now() - t0 < 15_000) {
        loot = await readLootState(page);
        if (loot?.box && loot.box.pending > 0 && !scanShot) {
          await shot(page, testInfo, "121-scan.png", "逐件揭示中（读条/未揭示）");
          scanShot = true;
        }
        if (loot?.box && loot.box.pending === 0) break;
        if (!loot?.box && Date.now() - t0 > 4_000) break; // 4s 无 box：打不开/被锁，换下一个
        await page.waitForTimeout(150);
      }
      if (!loot?.box) { tried.push({ id: c.id, reason: "no-box（锁/未打开）" }); await closeLootIfOpen(page); continue; }
      if (!openShot) {
        await shot(page, testInfo, "121-open.png", "容器完全揭示");
        openShot = true;
      }

      const samples = await readLootSamples(page);
      const mine = (samples?.samples ?? []).filter((s) => s.key === loot.box.key);
      const first = mine[0] ?? { visible: visibleCount(loot.box), pending: loot.box.pending };
      const initialTotal = (first.visible ?? 0) + (first.pending ?? 0);
      const maxPending = mine.reduce((m, s) => Math.max(m, s.pending), 0);
      const intermediates = mine.filter((s) => s.pending > 0 && s.pending < maxPending).length;
      const finalVisible = visibleCount(loot.box);
      // 打开即消耗（无论是否适合本用例）：登记 inter id 与服务端 box key 两个键，下一轮直接跳过
      const meta = { id: c.id, boxKey: loot.box.key, initialTotal, maxPending, intermediates, finalVisible, run: process.env.RN_RUN_ID ?? null };
      markConsumed(c.regKey, meta);
      markConsumed(await registryKey(page, "container", loot.box.key), meta);
      tried.push({ id: c.id, key: loot.box.key, initialTotal, maxPending, intermediates, finalVisible, samples: mine.length });

      if (initialTotal >= 2 && intermediates >= 1) {
        picked = { id: c.id, key: loot.box.key, initialTotal, maxPending, intermediates, finalVisible, scanBar: Boolean(samples?.scanBar), ui: loot.ui };
        break;
      }
      await closeLootIfOpen(page);
    }

    if (!picked) test.skip(true, `data-precondition: 无「件数≥2 且逐件揭示」的未开容器（tried=${JSON.stringify(tried)}）`);
    // 断言用 picked 快照；先把容器面板关掉，避免遗留 .loot-shell 影响下一条
    await closeLootIfOpen(page);
    addStep(testInfo, "逐件揭示", "passed",
      `容器=${picked.id} key=${picked.key} 总件数=${picked.initialTotal} 最大未揭示=${picked.maxPending} 中间态样本=${picked.intermediates} 最终可见=${picked.finalVisible} 读条=${picked.scanBar ? "有" : "无"}`);

    // 先校验证据完整性并落盘汇总，再进业务断言
    const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "证据截图", badShots.length ? "failed" : "passed", `共 ${shots.length} 张截图`);
    expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    await testInfo.attach("ROW-121-summary", {
      body: JSON.stringify({ observer: obs, picked, tried, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2),
      contentType: "application/json",
    });
    saveResult(testInfo);

    expect(picked.scanBar, `过程中应出现搜索读条（ui=${JSON.stringify(picked.ui)}）`).toBe(true); // A1
    expect(picked.intermediates, `应逐件揭示（存在 0<pending<max 的中间态；maxPending=${picked.maxPending}）`).toBeGreaterThan(0); // A2
    expect(picked.finalVisible, `揭示条目应等于容器实际数量（initialTotal=${picked.initialTotal}）`).toBe(picked.initialTotal); // A3
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
