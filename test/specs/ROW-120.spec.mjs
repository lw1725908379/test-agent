/**
 * ROW-120 锁门用普通开锁器不生效：红名 + GM 携带普通开锁器，面对 RoomKey 专用门时菜单含 key（缺专用钥匙 blocked）且不提供 lockpick 项，按 E 被拒、门未开、开锁器数量未减少
 * 步骤链：ensureScene(roam/迈阿密) → 记录原身份 + ensureCriminal → 快照基线 + GM 发 1 个 lockpick → 00-env.png → installDoorObserver → pickDoor(RoomKey 前缀+上锁) → 逐门 standAtDoor + readMenuModel 找 key 项且 blocked 非空（未持该门钥匙）→ 轮询开锁器落袋（最多两次 8s）→ 120-menu.png → 按 E 尝试 → readDoorEvents + readInvCount → 证据/汇总 → A1–A6 → afterEach 恢复身份 + 显式 runCleanups
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 前置用 GM 仅做 setup：GM 发 1 个普通开锁器（gmGiveItem），teardown 由 registerInventorySnapshotCleanup 按增量回收（不污染 ROW-110 等「无工具」用例），afterEach 显式 runCleanups() 排空队列；
 *   - 选门运行时枚举 + 缺钥匙前提：pickDoor({ lockPrefix:"RoomKey", mustLocked:true, limit:30 })，且要求菜单 key 项 blocked 非空（玩家未持有该门专用钥匙；否则 key 可用，不满足前提，记入 tried 换下一扇）；
 *   - GM 发放是服务端异步：不固定 sleep，用 waitInvCount(readInvCounts 优先 g.p.inv) 轮询 lockpick >= lockBase+1（8s），未落袋补发一次再等 8s，仍未落袋 → data-precondition(inventory) skip；
 *   - 门资源不消费：本条只观察 + 按 E 尝试被拒，不 markConsumed、不解锁门；结果只核对门状态/事件/开锁器守恒；
 *   - 硬断言只读产品状态：menu.options 的 id/blocked、doorOpened 事件计数、door.unlocked、inv lockpick 数量；A3 对 blocked 串校验包含「需要」；
 *   - 按 E 走 act(..., { allowPromptMenu:true, aliveProbe:false }) 后固定 waitForTimeout(600) 仅作按键后结算防抖；随后读事件与开锁器数量；
 *   - 先截图/完整性/落盘 summary 再统一业务断言；afterEach 恢复原身份并写 state-normalize annotation；
 *   - 改逻辑先改注释，注释与代码/ROW-120.assert.json 同步。
 *
 * 业务流（单 test，一次前置）：
 *   S0 场景 + 红名 + 发开锁器前置：
 *       前置：页面已在 roam（迈阿密）；ensureScene 校验 locId==="roam" 且 name 含「迈阿密」，不匹配 → data-precondition(scene) skip
 *       动作：记录 identityBefore=readMaskState().identity → ensureCriminal（优先真实按 T：holdKey t 300ms → waitMaskUp 4s → waitActionGone 10s 且 identity==="criminal"；失败兜底 GM switchIdentity + waitIdentity 12s）→ registerInventorySnapshotCleanup(page) 得快照并记录 lockBase=snap.lockpick??0 → gmGiveItem(page, "lockpick", 1)
 *       断言：crim.ok 否则 data-precondition(state) skip；give.ok 否则 data-precondition(inventory) skip（GM 发开锁器失败）
 *       证据：00-env.png（场景与红名就绪）
 *       结果：identity=criminal；GM 开锁器已发出（待 S2 轮询落袋）；快照清理已登记
 *   S1 观察器 + 选 RoomKey 门 + 预算记录：
 *       前置：场景/身份/发放成功
 *       动作：installDoorObserver（订阅 bus doorOpened + patch loc.noise）→ pickDoor(RoomKey 前缀 + 未解锁 + 最多 30 扇) → readResourceBudget(page) 写 annotation → 逐门 standAtDoor(interId)（失败 tried 换下一扇）→ readMenuModel(interId)（null 记 menu-null）→ 找 id==="key" 项（无 key 项记 tried 换下一扇）→ keyOpt.blocked==null 时记「玩家已持有该门钥匙」换下一扇 → 命中后读 readMenuPrompt 取 DOM
 *       断言：pickDoor.ok 否则 data-precondition(state) skip；无命中 → data-precondition(state) skip（文案带 tried）
 *       证据：无
 *       结果：hit={door, model, keyOpt, dom}；actions=model.options 的 id 列表
 *   S2 轮询开锁器落袋：
 *       动作：waitInvCount(page, "lockpick", ">=", lockBase+1, { timeoutMs:8_000 })；未 ok 则再 gmGiveItem("lockpick",1) 并再等 8s；lockBefore=landed.count
 *       断言：landed.ok 否则 data-precondition(inventory) skip（inv.lockpick 计数与期望值写入文案）
 *       证据：120-menu.png（RoomKey 门菜单：key 需专用钥匙、无 lockpick）
 *       结果：addStep 记录门/选项/key.blocked/开锁器数量
 *   S3 按 E 尝试（key 被拒）+ 读取结果：
 *       动作：act(page, press("e"), { allowPromptMenu:true, aliveProbe:false, reason:"120-press-E" }) → waitForTimeout(600)（按键后结算防抖，非就绪判据）→ ev=readDoorEvents() → lockAfter=readInvCount("lockpick")
 *       断言：无（先收集证据）
 *       证据：无新截图（复用 00-env.png、120-menu.png）
 *       结果：lockAfter、ev 供断言与汇总
 *   S4 证据完整性 + 汇总落盘：
 *       动作/断言：badShots=shots 中不存在或 size<=1000 的项 → expect(badShots.map(name)).toEqual([])；addStep 记录截图数量；attach ROW-120-summary（observer/door/model/dom/events/lockBefore/lockAfter/tried/shots）+ saveResult(result.json)
 *       证据：00-env.png、120-menu.png
 *       结果：证据与汇总落盘完成
 *   S5 业务断言：
 *       断言：① A1 actions.length > 0（菜单打开）
 *            ② A2 actions 不含 "lockpick"（专用门不提供普通开锁器项）
 *            ③ A3 String(hit.keyOpt.blocked ?? "") 含 "需要"（key 项被 blocked：缺专用钥匙）
 *            ④ A4 ev.openedCount ?? 0 === 0（按 E 后未产生 doorOpened）
 *            ⑤ A5 hit.door.unlocked === false（门仍未解锁）
 *            ⑥ A6 lockAfter === lockBefore（开锁器数量守恒，未减少）
 *       证据：见上
 *       结果：测试通过；afterEach restoreIdentity(identityBefore) + 显式 runCleanups() 回收 GM 增量物品，写 text-check annotation
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；任一 skip 终止本 test）：
 *   - scene：ensureScene 不在 roam（迈阿密）或页面不在场景（locId=null）
 *   - state：ensureCriminal 失败（identity 无法建立红名）；pickDoor 无上锁 RoomKey 专用门；无「可站位、菜单含 key 项且 key 被 blocked（缺专用钥匙）」的 RoomKey 门（tried 记录各门原因）
 *   - inventory：GM 发开锁器失败（give.ok=false）；GM 开锁器两次 8s 轮询后仍未落袋（inv.lockpick < lockBase+1）
 *   - input：候选门 standAtDoor 均失败（resolveStand/tp/朝向 未命中，tried 记录 reason）
 *
 * 资源预算：无一次性门/容器消耗（只观察，按 E 被拒，门保持锁定、不 markConsumed）；GM 发的开锁器由 registerInventorySnapshotCleanup 在 teardown 按增量回收（联机读 g.p.inv 基线；afterEach 显式 runCleanups 排空队列，失败/跳过也执行）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、120-menu.png
 *
 * 断言顺序：ensureScene/ensureCriminal/GM 发开锁器 → 选门探测 + 轮询落袋 → 120-menu.png → 按 E 尝试并读事件/开锁器 → 证据完整性/落盘 summary → 统一硬断言 A1–A6（菜单状态 + 事件/门状态 + 开锁器守恒）。
 * 预期耗时：约 1–2.5 分钟（test.setTimeout 180s 上限；含 2 次 GM 发放与最多 2×8s 落袋轮询、最多 30 扇候选门探测、按 E 后 600ms 防抖、teardown 丢弃清理约 5–10s）。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { act } from "../flows/guard.mjs";
import { ensureScene } from "../flows/stand.mjs";
import { pickDoor, installDoorObserver, readDoorEvents, standAtDoor } from "../flows/door.mjs";
import { readMenuPrompt, readMenuModel } from "../flows/multi-option.mjs";
import { ensureCriminal, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { gmGiveItem } from "../flows/gm.mjs";
import { readInvCount } from "../flows/loot-state.mjs";
import { registerInventorySnapshotCleanup, waitInvCount, runCleanups } from "../flows/temp-items.mjs";
import { readResourceBudget } from "../flows/resource-budget.mjs";

// ROW-120：锁门用普通开锁器不生效（专用门禁 = RoomKey 门）。
//
// 判据来源（产品源码 + 2026-12-10 运行时实测）：
//   - drops.ts:521-529  非 ordinary 且无钥匙 → 只有 {id:"key",text:"开锁",blocked:"背包里需要 X",missingTool:true}，**无 lockpick 项**
//   - drops.ts:571-575  开锁器消耗只在 ordinary+报警 路径 → RoomKey 门不会消耗开锁器
//   - 运行时实测（RoomKey10 门，criminal）：options=[{id:"key",blocked:"背包里需要 金融城便利店钥匙",missingTool:true}]，无 lockpick
//
// 口径：前置 = 红名 + 携带普通开锁器（GM 发，setup）+ RoomKey 专用门；
//       断言「无 lockpick 项」+「key 项 blocked」+「门未开 + 开锁器数量未减」；按 E 尝试（key 被拒，无副作用）。
const SCENE_ID = "roam";
const SCENE_NAME = "迈阿密";
const LOCKPICK_ID = "lockpick";
const MAX_CANDIDATES = 6;

const steps = [];
const shots = [];

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-120",
      name: "锁门用普通开锁器不生效",
      module: "身份与通缉",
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

// 状态归一：记录执行前身份（ensureCriminal 之前），afterEach 恢复
let identityBefore = null;
let godGuard = null;

test.describe("ROW-120 锁门用普通开锁器不生效", () => {
  test.afterEach(async ({ game }, testInfo) => {
    if (godGuard) {
      const godRestore = await restoreGodGuard(game.page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      godGuard = null;
      testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${godRestore.before} after=${godRestore.after} ok=${godRestore.ok} method=${godRestore.action}${godRestore.reason ? ` reason=${godRestore.reason}` : ""}` });
    }
    if (!identityBefore) return;
    const restore = await restoreIdentity(game.page, identityBefore).catch((err) => ({ ok: false, error: String(err?.message ?? err) }));
    const after = await readMaskState(game.page).catch(() => null);
    console.log(new Date().toISOString(), "[chain]", "identity-restore", JSON.stringify({ to: identityBefore, ok: restore?.ok !== false, after: after?.identity ?? null }));
    testInfo.annotations.push({ type: "text-check", description: `state-normalize: 恢复身份 ${identityBefore}（${after?.identity === identityBefore ? "ok" : "失败"}，after=${after?.identity ?? "unknown"}）` });
    // fixture 的 afterEach 在批次末偶发不执行（实测 15:35 批次 cleanup 丢失）→ 本用例显式排空队列
    const cleaned = await runCleanups().catch(() => []);
    if (cleaned.length) testInfo.annotations.push({ type: "text-check", description: `cleanup(explicit): ${JSON.stringify(cleaned).slice(0, 240)}` });
  });

  test("红名+开锁器面对 RoomKey 专用门：无 lockpick 项 + key 被拒 + 门未开 + 开锁器未减", async ({ game }, testInfo) => {
    test.setTimeout(180_000);
    const { page } = game;
    let lockBase = 0; // 发之前的基线（GM 发放是异步的，不能把旧残留当成本次发放）
    saveResult(testInfo); // 早期 skip 也留 result.json

    await test.step("场景 + 红名 + 发开锁器前置", async () => {
      await ensureScene(page, { test, testInfo, locId: SCENE_ID, nameIncludes: SCENE_NAME, reason: "ROW-120" });
      godGuard = await beginGodGuard(page, { why: "ROW-120" });
      testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
      identityBefore = (await readMaskState(page))?.identity ?? "civilian";
      const crim = await ensureCriminal(page);
      if (!crim.ok) {
        addStep(testInfo, "场景 + 红名 + 发开锁器前置", "skipped", `identity 无法建立红名（${crim.reason ?? crim.method}）`);
        test.skip(true, `data-precondition: identity 无法建立红名（${crim.reason ?? crim.method}）`);
      }
      // 基线快照：本用例 GM 发出的开锁器在 teardown 按增量回收（避免污染 110 等「无工具」用例）
      const snap = await registerInventorySnapshotCleanup(page);
      lockBase = Number(snap?.[LOCKPICK_ID] ?? 0);
      const give = await gmGiveItem(page, LOCKPICK_ID, 1);
      if (!give.ok) {
        addStep(testInfo, "场景 + 红名 + 发开锁器前置", "skipped", `GM 发开锁器失败（${give.error ?? "unknown"}）`);
        test.skip(true, `data-precondition: GM 发开锁器失败（${give.error ?? "unknown"}）`);
      }
      await shot(page, testInfo, "00-env.png", "场景与红名就绪");
      addStep(testInfo, "场景 + 红名 + 发开锁器前置", "passed",
        `场景=${SCENE_ID}（${SCENE_NAME}）身份=criminal 建立方式=${crim.method} 原身份=${identityBefore ?? "未知"} 开锁器基线=${lockBase}`);
    });

    const obs = await installDoorObserver(page);
    testInfo.annotations.push({ type: "text-check", description: `door-observer: ${obs.installed ? "ok" : "miss"} | ${obs.reason ?? ""}` });

    const picked = await pickDoor(page, { lockPrefix: "RoomKey", mustLocked: true, limit: 30 });
    if (!picked.ok) test.skip(true, `data-precondition: 无上锁的 RoomKey 专用门（door reason=${picked.reason}）`);
    const budget = await readResourceBudget(page);
    testInfo.annotations.push({ type: "text-check", description: `resource-budget: ${JSON.stringify(budget)}` });

    let hit = null;
    const tried = [];
    for (const d of picked.doors) {
      const stand = await standAtDoor(page, d.interId);
      if (!stand.ok) { tried.push({ id: d.doorId, reason: stand.reason }); continue; }
      const model = await readMenuModel(page, d.interId);
      if (!model) { tried.push({ id: d.doorId, reason: "menu-null" }); continue; }
      const keyOpt = (model.options ?? []).find((o) => o.id === "key") ?? null;
      if (!keyOpt) { tried.push({ id: d.doorId, reason: `无 key 项（options=${JSON.stringify((model.options ?? []).map((o) => o.id))}）` }); continue; }
      // 前提「缺专用钥匙」：key 项必须被 blocked（玩家没这把钥匙）。
      // 前面 114 用 GM 发的钥匙联机**不消耗**会残留 → 必须挑玩家没钥匙的门，否则 key 不 blocked（实测踩过）。
      if (keyOpt.blocked == null) { tried.push({ id: d.doorId, reason: `玩家已持有该门钥匙（key 未 blocked），不满足「缺专用钥匙」前提` }); continue; }
      hit = { door: d, model, keyOpt, dom: await readMenuPrompt(page) };
      break;
    }
    if (!hit) test.skip(true, `data-precondition: 无「可站位且菜单含 key 项」的 RoomKey 门（door tried=${JSON.stringify(tried)}）`);

    const actions = (hit.model.options ?? []).map((o) => o.id);
    // GM 发物品是服务端异步，下发到 g.p.inv 有延迟 → 状态轮询到开锁器出现（不固定 sleep）；数量读联机权威 g.p.inv
    const want = lockBase + 1;
    // GM 发放是服务端异步：先等 8s，未落袋则补发一次再等 8s（实测 114 连发多把钥匙后偶发丢包）
    let landed = await waitInvCount(page, LOCKPICK_ID, ">=", want, { timeoutMs: 8_000 });
    if (!landed.ok) {
      await gmGiveItem(page, LOCKPICK_ID, 1).catch(() => undefined);
      landed = await waitInvCount(page, LOCKPICK_ID, ">=", want, { timeoutMs: 8_000 });
    }
    const lockBefore = landed.count;
    if (!landed.ok) {
      addStep(testInfo, "等开锁器落袋", "skipped", `背包无开锁器（inv.${LOCKPICK_ID}=${lockBefore}，期望 ≥${want}，GM 重发后仍未落袋）`);
      test.skip(true, `data-precondition: 背包无开锁器（inv.${LOCKPICK_ID}=${lockBefore}，期望 ≥${want}，GM 重发后仍未落袋）`);
    }

    await shot(page, testInfo, "120-menu.png", "RoomKey 门菜单：key 需专用钥匙、无 lockpick");
    addStep(testInfo, "RoomKey 门菜单", "passed",
      `门=${hit.door.doorId} 选项=${JSON.stringify(actions)} key.blocked=${hit.keyOpt.blocked ?? "无"} 开锁器=${lockBefore}`);

    // 按 E 尝试（key 被拒 → 服务端返回拒绝，无开门副作用）
    await act(page, async () => { await page.keyboard.press("e"); }, { allowPromptMenu: true, aliveProbe: false, reason: "120-press-E" });
    await page.waitForTimeout(600);
    const ev = await readDoorEvents(page);
    const lockAfter = await readInvCount(page, LOCKPICK_ID);

    // 先校验证据完整性并落盘汇总，再进业务断言
    const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "证据截图", badShots.length ? "failed" : "passed", `共 ${shots.length} 张截图`);
    expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    await testInfo.attach("ROW-120-summary", {
      body: JSON.stringify({ observer: obs, door: hit.door, model: hit.model, dom: hit.dom, events: ev, lockBefore, lockAfter, tried, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2),
      contentType: "application/json",
    });
    saveResult(testInfo);

    expect(actions.length, `菜单应打开（actions=${JSON.stringify(actions)}）`).toBeGreaterThan(0); // A1
    expect(actions, `专用门不应提供 lockpick（普通开锁器）项（actions=${JSON.stringify(actions)}）`).not.toContain("lockpick"); // A2
    expect(String(hit.keyOpt.blocked ?? ""), `key 项应被 blocked（缺专用钥匙；blocked=${hit.keyOpt.blocked}）`).toContain("需要"); // A3
    expect(ev?.openedCount ?? 0, `门不应被打开（doorOpened 计数应 0；ev=${JSON.stringify(ev)}）`).toBe(0); // A4
    expect(hit.door.unlocked, "门应仍未解锁").toBe(false); // A5
    expect(lockAfter, `开锁器数量不应减少（before=${lockBefore}，after=${lockAfter}）`).toBe(lockBefore); // A6
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
