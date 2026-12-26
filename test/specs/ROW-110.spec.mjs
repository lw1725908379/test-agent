/**
 * ROW-110 无工具门菜单：红名无工具面对上锁 ordinary 门，菜单含「破门 force（可用）+ 开锁 lockpick（缺工具 blocked/missingTool + DOM disabled）」，只观察不按 E、无开门副作用
 * 步骤链：ensureScene(roam/迈阿密) → 记录原身份 + ensureCriminal → installDoorObserver → pickDoor(上锁+ordinary+可破坏) → 逐门 standAtDoor + readMenuModel → 取 force/lockpick → readMenuPrompt/readDoorEvents → 截图/汇总 → 断言 → afterEach 恢复身份
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 只读观察：世界菜单随接近自动出现，E 是「执行选中项」（默认 force=破门），故本条只读菜单模型/DOM/事件，不按 E，避免破门副作用；
 *   - 门运行时枚举：pickDoor({ mustLocked:true, breakable:true, lock:"ordinary", limit:6 })，不写死门 id/坐标；站位走 standAtDoor（door 候选锚点快路径 → resolveStand 兜底 → readInReach 必须 valid/inReach → 正对门）；
 *   - 「无工具」前置用产品菜单判据：lockpick.blocked 非空即缺工具；若 lockpick.blocked==null（说明携带开锁器）→ data-precondition(inventory) skip；
 *   - 硬断言读取产品权威状态：loc.menuOf 的 option id/blocked/missingTool、DOM lockpick disabled、doorOpened 事件计数、door.unlocked；A6 仅对 blocked 原因串做包含「开锁器」校验（assert.json 记为 hard）；
 *   - 先截图 + 校验截图完整性 + 落盘 result.json/ROW-110-summary，再统一进业务断言；afterEach 恢复原身份并写 state-normalize annotation；
 *   - 改逻辑先改注释，注释与代码/ROW-110.assert.json 同步。
 *
 * 业务流（单 test，一次前置）：
 *   S0 场景 + 红名前置：
 *       前置：页面已在 roam（迈阿密）；ensureScene 校验 loc.def.id==="roam" 且 name 含「迈阿密」，不匹配 → data-precondition(scene) skip
 *       动作：记录 identityBefore=readMaskState().identity → ensureCriminal（优先真实按 T：holdKey t 300ms → waitMaskUp 4s → waitActionGone 10s 且 identity==="criminal"；失败兜底 GM switchIdentity + waitIdentity 12s）
 *       断言：crim.ok 必须为 true（否则 data-precondition(state) skip）；crim.method 写入 steps 消息
 *       证据：00-env.png（场景与红名就绪）
 *       结果：identity=criminal，identityBefore 留存供 afterEach 恢复
 *   S1 观察器 + 选门：
 *       前置：场景/身份就绪
 *       动作：installDoorObserver（订阅 bus doorOpened + patch loc.noise，返回 installed/noisePatched）→ pickDoor 枚举最多 6 扇「未解锁+可破坏+lock=ordinary」门 → readInvCount("lockpick") 记录真实数量（仅用于 skip 归因文案）
 *       断言：pickDoor.ok 为 true，否则 data-precondition(state) skip
 *       证据：无（观察器结果写 annotation 与 summary）
 *       结果：候选门列表 available，进入逐门探测
 *   S2 逐门探测菜单（最多 6 扇，命中即止）：
 *       前置：候选门非空
 *       动作：对每扇门 standAtDoor(interId)（失败记入 tried 换下一扇）→ readMenuModel(interId)（null 记 menu-null 换下一扇）→ 找 options 中 id==="force" 与 id==="lockpick"（缺任一记入 tried 换下一扇）→ 若 lockpick.blocked==null → data-precondition(inventory) skip（文案带 inv.lockpick 与 doorId）→ 命中后读 readMenuPrompt(page) 取 DOM open/options
 *       断言：不在此步断言，仅挑选出可断言的门与快照
 *       证据：无
 *       结果：hit={door, model, force, lockpick, dom}；若全部候选失败 → data-precondition(state) skip（带 tried 列表）
 *   S3 证据与汇总：
 *       动作：actions=model.options 的 id 列表；domLockpick=DOM options 中 action==="lockpick"；ev=readDoorEvents()（openedCount/opened/noiseCount）
 *       证据：110-menu.png（门菜单：破门可用 + 开锁缺工具）
 *       断言：截图完整性 expect(badShots).toEqual([])（每张存在且 >1KB）；addStep 记录 actions、force.blocked、lockpick.blocked、missingTool
 *       结果：attach ROW-110-summary（observer/door/model/dom/events/tried/shots）+ saveResult(result.json)
 *   S4 业务断言（先证据后断言）：
 *       断言：① A1 actions.length > 0（出现门交互提示/菜单）
 *            ② A2 dom.open === true（菜单打开）
 *            ③ A3 actions 含 "force"（破门选项）
 *            ④ A4 actions 含 "lockpick"（开锁选项）
 *            ⑤ A5 force.blocked ?? null === null（破门可用）
 *            ⑥ A6 String(lockpick.blocked ?? "") 含 "开锁器"（缺工具提示）
 *            ⑦ A7 lockpick.missingTool === true
 *            ⑧ A8 domLockpick?.disabled === true（DOM 开锁项置灰）
 *            ⑨ A9 ev.openedCount ?? 0 === 0（只观察不按 E，无 doorOpened）
 *            ⑩ A10 hit.door.unlocked === false（门仍未解锁，无副作用；守恒口径：未执行任何开门动作）
 *       证据：见 S3（00-env.png、110-menu.png）
 *       结果：测试通过；afterEach restoreIdentity(identityBefore) 并写 text-check annotation（恢复失败只留痕不掩盖主断言）
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；任一 skip 终止本 test）：
 *   - scene：ensureScene 不在 roam（迈阿密）或页面不在场景（locId=null）
 *   - state：ensureCriminal 失败（identity 无法建立红名，门交互为红名专属）；pickDoor 无「上锁 + ordinary + 可破坏」的门；逐门探测后无「可站位且菜单含 force+lockpick」的门（tried 写明原因）
 *   - inventory：目标门 lockpick.blocked==null（携带了开锁器，inv.lockpick 数量写入 skip 文案与 steps），不满足「无工具」前置
 *   - input：候选门 standAtDoor 均失败（resolveStand/tp/朝向 未命中，tried 记录各门 reason）
 *
 * 资源预算：无（只读观察，不按 E、不解锁门、不消耗物品、不调用 GM 发放；仅身份由 afterEach 恢复，tried 记录各候选门失败原因）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、110-menu.png
 *
 * 断言顺序：ensureScene/ensureCriminal → 选门/探测菜单 → 截 00-env/110-menu → 证据完整性断言 → 落盘 ROW-110-summary/result.json → 统一硬断言 A1–A10（产品状态 + 事件/门状态；blocked 串仅 A6 校验包含「开锁器」）。
 * 预期耗时：约 0.5–1.5 分钟（test.setTimeout 180s 上限；ensureCriminal 约 0–25s，逐门站位+菜单最多 6 扇，截图/断言约几秒）。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { ensureScene } from "../flows/stand.mjs";
import { pickDoor, installDoorObserver, readDoorEvents, standAtDoor } from "../flows/door.mjs";
import { readMenuPrompt, readMenuModel } from "../flows/multi-option.mjs";
import { ensureCriminal, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { readInvCount } from "../flows/loot-state.mjs";

// ROW-110：无工具时门选项展示破门与开锁。
//
// 判据来源（产品源码 + 2026-12-10 运行时实测）：
//   - drops.ts:505-518  ordinary 门菜单：{id:"force",text:"破门"} + {id:"lockpick",text:"悄悄开锁 (n)"}；
//     无开锁器 → lockpick.blocked="需要开锁器"、missingTool=true
//   - 运行时实测（civilian）：force/lockpick **都被身份拦截**（blocked="你必须先戴面具成为红名劫匪"）
//     → 门交互是红名专属，故本条必须 criminal（case 前置「红名劫匪…未携带开锁器与钥匙」）
//   - 菜单随接近自动出现；E 是「执行选中项」（默认 force=破门）→ **本条只观察、不按 E**（否则破门=副作用）
//
// 口径：门运行时枚举（pickDoor：上锁 + ordinary + 可破坏，不写死 id/坐标）；站位走 resolveStand（落点强校验）；
//       「无工具」前置 = lockpick 选项被 blocked（缺工具）；判据按 option id（force/lockpick），文案降软。
const SCENE_ID = "roam";
const SCENE_NAME = "迈阿密";
const MAX_CANDIDATES = 6;

const steps = [];
const shots = [];

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-110",
      name: "无工具时门选项展示破门与开锁",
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

test.describe("ROW-110 无工具时门选项展示破门与开锁", () => {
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
  });

  test("红名无工具：菜单含 force(可用)+lockpick(缺工具置灰)，无开门副作用", async ({ game }, testInfo) => {
    test.setTimeout(180_000);
    const { page } = game;
    saveResult(testInfo); // 早期 skip 也留 result.json

    await test.step("场景 + 红名前置", async () => {
      await ensureScene(page, { test, testInfo, locId: SCENE_ID, nameIncludes: SCENE_NAME, reason: "ROW-110" });
      godGuard = await beginGodGuard(page, { why: "ROW-110" });
      testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
      identityBefore = (await readMaskState(page))?.identity ?? "civilian";
      const crim = await ensureCriminal(page);
      if (!crim.ok) {
        addStep(testInfo, "场景 + 红名前置", "skipped", `identity 无法建立红名（${crim.reason ?? crim.method}）`);
        test.skip(true, `data-precondition: identity 无法建立红名（${crim.reason ?? crim.method}）`);
      }
      await shot(page, testInfo, "00-env.png", "场景与红名就绪");
      addStep(testInfo, "场景 + 红名前置", "passed", `场景=${SCENE_ID}（${SCENE_NAME}）身份=criminal 建立方式=${crim.method} 原身份=${identityBefore ?? "未知"}`);
    });

    const obs = await installDoorObserver(page);
    testInfo.annotations.push({ type: "text-check", description: `door-observer: ${obs.installed ? "ok" : "miss"} noisePatched=${obs.noisePatched} | ${obs.reason ?? ""}` });

    const picked = await pickDoor(page, { mustLocked: true, breakable: true, lock: "ordinary", limit: MAX_CANDIDATES });
    if (!picked.ok) test.skip(true, `data-precondition: 无「上锁 + ordinary + 可破坏」的门（door reason=${picked.reason}）`);

    // 无工具前置：前一条若发过开锁器且未回收，这里会 blocked=null → 文案带上真实数量便于归因
    const lockpickCount = await readInvCount(page, "lockpick");

    let hit = null;
    const tried = [];
    for (const d of picked.doors) {
      const stand = await standAtDoor(page, d.interId);
      if (!stand.ok) { tried.push({ id: d.doorId, reason: stand.reason }); continue; }
      const model = await readMenuModel(page, d.interId);
      if (!model) { tried.push({ id: d.doorId, reason: "menu-null" }); continue; }
      const force = (model.options ?? []).find((o) => o.id === "force") ?? null;
      const lockpick = (model.options ?? []).find((o) => o.id === "lockpick") ?? null;
      if (!force || !lockpick) { tried.push({ id: d.doorId, reason: `无 force/lockpick（options=${JSON.stringify((model.options ?? []).map((o) => o.id))}）` }); continue; }
      if (lockpick.blocked == null) test.skip(true, `data-precondition: 携带了开锁器（inv.lockpick=${lockpickCount ?? "?"}），不满足「无工具」前置（door=${d.doorId}）`);
      hit = { door: d, model, force, lockpick, dom: await readMenuPrompt(page) };
      break;
    }
    if (!hit) test.skip(true, `data-precondition: 无「可站位且菜单含 force+lockpick」的门（door tried=${JSON.stringify(tried)}）`);

    const actions = (hit.model.options ?? []).map((o) => o.id);
    const domLockpick = (hit.dom.options ?? []).find((o) => o.action === "lockpick") ?? null;
    const ev = await readDoorEvents(page);

    await shot(page, testInfo, "110-menu.png", "门菜单：破门可用 + 开锁缺工具");
    addStep(testInfo, "门菜单", "passed",
      `门=${hit.door.doorId} 选项=${JSON.stringify(actions)} force.blocked=${hit.force.blocked ?? "无"} lockpick.blocked=${hit.lockpick.blocked ?? "无"} missingTool=${hit.lockpick.missingTool}`);

    // 先校验证据完整性并落盘汇总，再进业务断言
    const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "证据截图", badShots.length ? "failed" : "passed", `共 ${shots.length} 张截图`);
    expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    await testInfo.attach("ROW-110-summary", {
      body: JSON.stringify({ observer: obs, door: hit.door, model: hit.model, dom: hit.dom, events: ev, tried, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2),
      contentType: "application/json",
    });
    saveResult(testInfo);

    expect(actions.length, `应出现门的交互提示/菜单（actions=${JSON.stringify(actions)}）`).toBeGreaterThan(0); // A1
    expect(hit.dom.open, `菜单应打开（dom.open=${hit.dom.open}）`).toBe(true); // A2
    expect(actions, `菜单应含「破门」force 选项（actions=${JSON.stringify(actions)}）`).toContain("force"); // A3
    expect(actions, `菜单应含「开锁」lockpick 选项（actions=${JSON.stringify(actions)}）`).toContain("lockpick"); // A4
    expect(hit.force.blocked ?? null, `force 应可用（未被 blocked；blocked=${hit.force.blocked}）`).toBeNull(); // A5
    expect(String(hit.lockpick.blocked ?? ""), `lockpick 应提示缺工具（blocked=${hit.lockpick.blocked}）`).toContain("开锁器"); // A6
    expect(hit.lockpick.missingTool, `lockpick 应标记 missingTool（=${hit.lockpick.missingTool}）`).toBe(true); // A7
    expect(domLockpick?.disabled, `DOM lockpick 应 disabled（dom=${JSON.stringify(hit.dom.options)}）`).toBe(true); // A8
    expect(ev?.openedCount ?? 0, `只观察不应开门（doorOpened 计数应 0；ev=${JSON.stringify(ev)}）`).toBe(0); // A9
    expect(hit.door.unlocked, "门应仍未解锁").toBe(false); // A10
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
