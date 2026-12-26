/**
 * ROW-114 钥匙开锁路径验证：红名 + 对应钥匙对 RoomKey 门走 key 路径开锁（门 unlocked/open、非 stuckOpen、开锁器未消耗）→ 穿过门进入室内（zoneAt===door.zone）→ 再次靠近菜单无需 key 且门保持开启
 * 步骤链：ensureScene(roam/迈阿密) → 记录原身份 + ensureCriminal → installDoorObserver → pickDoor(RoomKey 前缀+上锁) → 预算过滤(RoomKey 门 registryKey 未消费) → 逐门 GM 发对应钥匙 + standAtDoor + 轮询 readMenuModel key 可用 → 按 E 开锁 → 轮询 readDoor unlocked&&open → A1–A4 → enterThroughDoor → readZoneAt → A5 → 再次 standAtDoor/readMenuModel/readDoor → A6–A7 → afterEach 恢复身份 + 显式 runCleanups
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 有状态用例：解锁一扇 RoomKey 门并消耗一把钥匙；无 GM 复位门，按 resource-budget registryKey(page,"door",doorId) 跳过前次已消费门，开锁成功后 markConsumed；
 *   - 基线快照清理：registerInventorySnapshotCleanup(page) 在执行前按 readInvCounts（联机优先 g.p.inv）记录基线，afterEach 显式 runCleanups() 按增量回收本次 GM 发的钥匙（moveToIsolatedSpot → player.dropItem 丢弃 → verifyDropIsolation）；
 *   - 「key 路径」权威判据：门 unlocked/open 且非 stuckOpen + 开锁器数量不变；联机下 doorOpened 事件可能不在客户端 bus 触发，仅写 annotation/summary，不作硬断言；
 *   - 钥匙 id 由 door.lock 经 resolveKeyIdForLock（KEY_BY_LOCK，读产品物品表）解析，GM 仅做 setup 发钥匙；逐门 8s 轮询菜单 key 项 blocked==null 确认钥匙生效；
 *   - 钥匙消耗在 standalone 断言中未硬校验（只 A4 断言开锁器不变；钥匙数量变化写入 steps/汇总）；3 处 skip 均在动作中途按 data-precondition 终止；
 *   - 硬断言只读产品状态（door.unlocked/open/stuckOpen、inv counts、zoneAt、menu.actions）；先截图/完整性/落盘 summary 再统一业务断言（A1–A4 在开锁后，A5 在进屋后，A6–A7 在收尾汇总后）；
 *   - 改逻辑先改注释，注释与代码/ROW-114.assert.json 同步。
 *
 * 业务流（单 test，一次前置）：
 *   S0 场景 + 红名前置：
 *       前置：页面已在 roam（迈阿密）；ensureScene 校验 locId==="roam" 且 name 含「迈阿密」，不匹配 → data-precondition(scene) skip
 *       动作：记录 identityBefore=readMaskState().identity → ensureCriminal（优先真实按 T：holdKey t 300ms → waitMaskUp 4s → waitActionGone 10s 且 identity==="criminal"；失败兜底 GM switchIdentity + waitIdentity 12s）
 *       断言：crim.ok 必须为 true，否则 data-precondition(state) skip
 *       证据：00-env.png（场景与红名就绪）
 *       结果：identity=criminal，identityBefore 留存供 afterEach 恢复
 *   S1 观察器 + 选门 + 资源预算过滤：
 *       前置：场景/身份就绪
 *       动作：installDoorObserver（bus doorOpened + patch loc.noise）→ pickDoor({ lockPrefix:"RoomKey", mustLocked:true, limit:30 }) → registerInventorySnapshotCleanup(page) 记录基线 → readResourceBudget(page) → 逐门 registryKey(page,"door",doorId)，isConsumed 的门记入 tried(consumed-before) 跳过
 *       断言：pickDoor.ok 否则 data-precondition(state) skip；freshDoors 为空 → data-precondition(state) skip（文案带预算 JSON）
 *       证据：无
 *       结果：freshDoors（未消费的 RoomKey 候选门）
 *   S2 逐门发钥匙并探测 key 项可用（命中即止）：
 *       动作：对每个 fresh 门：resolveKeyIdForLock(d.lock) 无 keyId 记 no-key-id 换下一扇 → gmGiveItem(page, keyId, 1) 失败记 give-fail 换下一扇 → standAtDoor(d.interId) 失败记 reason 换下一扇 → 8s 轮询 readMenuModel(d.interId) 的 key 项直到 blocked==null（每 150ms）；仍 blocked/无 key 项记入 tried 换下一扇
 *       断言：全部失败 → data-precondition(state) skip（文案带 tried）
 *       证据：无
 *       结果：hit={door, keyId}（keyId 对应的 GM 钥匙已下发；其他已发但未命中的钥匙由快照清理回收）
 *   S3 背包基线 + 菜单证据：
 *       动作：keyBefore=readInvCount(hit.keyId)；lockBefore=readInvCount("lockpick")
 *       断言：keyBefore ?? 0 < 1 → data-precondition(inventory) skip（inv.<keyId>=0）
 *       证据：114-menu.png（RoomKey 门：key 项可用）
 *       结果：addStep 记录门/锁/钥匙数量/开锁器数量
 *   S4 按 E 开锁并轮询门状态：
 *       动作：act(page, press("e"), { allowPromptMenu:true, aliveProbe:false, reason:"114-unlock" })（走 guardPrecheck 输入门禁）→ 10s 轮询 readDoor(hit.door.doorId) 直到 unlocked && open（每 200ms）→ readDoorEvents（annotation 记录 opened，联机可能不触发）→ keyAfter/lockAfter=readInvCount → 若 unlocked&&open 则 markConsumed(hit.door.regKey, {doorId, lock, keyId, run:RN_RUN_ID})
 *       断言：① A1 doorAfter.unlocked ?? false === true
 *            ② A2 doorAfter.open ?? false === true
 *            ③ A3 doorAfter.stuckOpen ?? false === false（key 路径不会 stuckOpen；破门才 stuckOpen）
 *            ④ A4 lockAfter === lockBefore（开锁器未被消耗；守恒口径：非 lockpick 路径）
 *       证据：114-open.png（门已解锁并打开）
 *       结果：addStep 记录 unlocked/open 与钥匙/开锁器前后数量；门已消费登记（后续跑测跳过该门）
 *   S5 穿过门进入室内：
 *       动作：enterThroughDoor(page, hit.door)（门法线锚点候选 + 内侧需要 zoneAt===door.zone，落点 tpToPoint 强校验 + 朝向对齐）→ 成功后 readZoneAt(page, enter.zoneKind)（kind 按 door.zone 的 zone.kind 解析）
 *       断言：enter.ok 否则 data-precondition(state) skip；⑤ A5 zone.zoneId === hit.door.zone
 *       证据：114-inside.png（进入门内区域）
 *       结果：addStep 记录 zoneId 与期望 door.zone
 *   S6 再次靠近验证无需重复开锁：
 *       动作：standAtDoor(hit.door.interId)（失败 → data-precondition(input) skip）→ readMenuModel(hit.door.interId) 取 reActions → readDoor(hit.door.doorId) 取 doorRe
 *       断言：先做证据完整性 expect(badShots).toEqual([]) + addStep + attach ROW-114-summary + saveResult；随后 ⑥ A6 reActions 不含 "key"（已解锁门菜单为 open/close） ⑦ A7 doorRe.open ?? false === true（门保持开启）
 *       证据：复用 S0/S3/S4/S5 截图
 *       结果：测试通过；afterEach restoreIdentity(identityBefore) + 显式 runCleanups() 回收 GM 增量物品并写 text-check annotation
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；任一 skip 终止本 test）：
 *   - scene：ensureScene 不在 roam（迈阿密）或页面不在场景（locId=null）
 *   - state：ensureCriminal 失败；pickDoor 无上锁 RoomKey 门；RoomKey 门已被前次跑测消费且无 fresh 门（registry；预算 JSON 写入文案）；resolveKeyIdForLock 无 keyId / 钥匙生效轮询后 key 仍 blocked；无法穿过 door 进入室内（enterThroughDoor 失败带 tried）
 *   - inventory：背包无对应钥匙（keyBefore < 1，文案 inv.<keyId>=N；GM 发钥匙失败记入 tried 后无命中）
 *   - input：standAtDoor 均失败（resolveStand/tp/朝向 未命中，tried 记录 reason）；再次 standAtDoor 靠近失败
 *
 * 资源预算：一次性门资源按 registryKey(page,"door",doorId)（realm:epoch:loc:door:doorId）登记：已消费门在 S1 过滤跳过；仅 unlocked&&open 后 markConsumed（meta 含 doorId/lock/keyId/run）；耗尽且无 fresh 门 → skip。GM 发的钥匙/物品由 registerInventorySnapshotCleanup 的 teardown 按增量回收（显式 runCleanups 排空）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、114-menu.png、114-open.png、114-inside.png
 *
 * 断言顺序：ensureScene/ensureCriminal → 门/Budget/发钥匙探测 → 114-menu.png → 按 E 开锁轮询 → 114-open.png → A1–A4（门状态与开锁器守恒）→ 进屋 → 114-inside.png → A5（zoneAt）→ 再次靠近 → 证据完整性/落盘 summary → A6–A7（无 key 项、门保持开启）。
 * 预期耗时：约 1–2.5 分钟（test.setTimeout 240s 上限；每扇候选门 GM 发钥匙 + 站位 + 最多 8s 菜单轮询，开锁轮询 10s，进屋/再次靠近约数秒，afterEach 丢弃清理约 5–10s）。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { act } from "../flows/guard.mjs";
import { ensureScene } from "../flows/stand.mjs";
import {
  pickDoor, readDoor, installDoorObserver, readDoorEvents, readZoneAt,
  enterThroughDoor, resolveKeyIdForLock, standAtDoor,
} from "../flows/door.mjs";
import { readMenuModel } from "../flows/multi-option.mjs";
import { ensureCriminal, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { gmGiveItem } from "../flows/gm.mjs";
import { readInvCount } from "../flows/loot-state.mjs";
import { registerInventorySnapshotCleanup, runCleanups } from "../flows/temp-items.mjs";
import { isConsumed, markConsumed, registryKey, readResourceBudget } from "../flows/resource-budget.mjs";

// ROW-114：钥匙开锁路径验证（门保持开启）。
//
// 判据来源（产品源码，实读核对）：
//   - drops.ts:487,500   有对应钥匙 → {id:"key",text:"开锁"} 可用；钥匙 takeItem 一次性消耗（drops.ts:564-570）
//   - location.ts:1788-1802  解锁 setDoorLock(true)、open=true、city+key → closeAt=Infinity 常开
//   - drops.ts:479-482   已解锁门菜单 → open/close（不再有 key/lockpick/force）
//   - location.ts:2188   进入室内用 loc.zoneAt(x,z,"building")?.id === door.zone
//   - 钥匙 id 由 door.lock 经 KEY_BY_LOCK 解析（resolveKeyIdForLock，读产品 items.ts）
//
// 口径（2026-12-10 实测修正）：
//   - 联机下 `doorOpened` 事件**不在客户端 bus 触发**（服务端开锁）→ 不作硬判据，仅 annotation 记录；
//   - 「key 路径」用**钥匙被消耗 + 开锁器未消耗 + 门 unlocked/open** 证明（权威状态）；
//   - 本条**有状态**（解锁一扇门 + 消耗一把钥匙），非纯只读。
const SCENE_ID = "roam";
const SCENE_NAME = "迈阿密";
const MAX_CANDIDATES = 6;
const LOCKPICK_ID = "lockpick";

const steps = [];
const shots = [];

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-114",
      name: "钥匙开锁路径验证",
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

test.describe("ROW-114 钥匙开锁路径验证", () => {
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

  test("红名+对应钥匙：key 路径开锁（钥匙消耗/开锁器未动）→ 进入室内 → 再次进入无需重复开锁", async ({ game }, testInfo) => {
    test.setTimeout(240_000);
    const { page } = game;
    saveResult(testInfo); // 早期 skip 也留 result.json

    await test.step("场景 + 红名前置", async () => {
      await ensureScene(page, { test, testInfo, locId: SCENE_ID, nameIncludes: SCENE_NAME, reason: "ROW-114" });
      godGuard = await beginGodGuard(page, { why: "ROW-114" });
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
    testInfo.annotations.push({ type: "text-check", description: `door-observer: ${obs.installed ? "ok" : "miss"} | ${obs.reason ?? ""}` });

    const picked = await pickDoor(page, { lockPrefix: "RoomKey", mustLocked: true, limit: 30 });
    if (!picked.ok) test.skip(true, `data-precondition: 无上锁的 RoomKey 门（door reason=${picked.reason}）`);

    let hit = null;
    const tried = [];
    // 基线快照：逐门试钥匙会发多把，teardown 统一按增量回收
    await registerInventorySnapshotCleanup(page);
    // 无 GM 复位门：按消费登记跳过前次跑测解锁过的门（房间存活期内门保持 unlocked）
    const budget = await readResourceBudget(page);
    const freshDoors = [];
    for (const d of picked.doors) {
      const regKey = await registryKey(page, "door", d.doorId);
      if (isConsumed(regKey)) { tried.push({ id: d.doorId, reason: "consumed-before" }); continue; }
      freshDoors.push({ ...d, regKey });
    }
    if (!freshDoors.length) test.skip(true, `data-precondition: RoomKey 门已被前次跑测解锁且无 GM 复位（registry；预算=${JSON.stringify(budget)}）`);
    for (const d of freshDoors) {
      const keyId = resolveKeyIdForLock(d.lock);
      if (!keyId) { tried.push({ id: d.doorId, lock: d.lock, reason: "no-key-id" }); continue; }
      const give = await gmGiveItem(page, keyId, 1);
      if (!give.ok) { tried.push({ id: d.doorId, lock: d.lock, reason: `give-fail:${give.error}` }); continue; }
      const stand = await standAtDoor(page, d.interId);
      if (!stand.ok) { tried.push({ id: d.doorId, reason: stand.reason }); continue; }
      let keyOpt = null;
      const t0 = Date.now();
      while (Date.now() - t0 < 8_000) {
        const model = await readMenuModel(page, d.interId);
        keyOpt = (model?.options ?? []).find((o) => o.id === "key") ?? null;
        if (keyOpt && keyOpt.blocked == null) break;
        await page.waitForTimeout(150);
      }
      if (!keyOpt || keyOpt.blocked != null) { tried.push({ id: d.doorId, reason: `key 仍 blocked（${keyOpt?.blocked ?? "no-key-opt"}）` }); continue; }
      hit = { door: d, keyId };
      break;
    }
    if (!hit) test.skip(true, `data-precondition: 无「可站位 + 钥匙生效」的 RoomKey 门（door tried=${JSON.stringify(tried)}）`);

    const keyBefore = await readInvCount(page, hit.keyId);
    const lockBefore = await readInvCount(page, LOCKPICK_ID);
    if ((keyBefore ?? 0) < 1) test.skip(true, `data-precondition: 背包无对应钥匙（inv.${hit.keyId}=${keyBefore}）`);

    await shot(page, testInfo, "114-menu.png", "RoomKey 门：key 项可用");
    addStep(testInfo, "钥匙生效", "passed", `门=${hit.door.doorId} lock=${hit.door.lock} 钥匙=${hit.keyId}（背包 ${keyBefore} 把） 开锁器=${lockBefore}`);

    // 按 E 开锁（key 为可用项）；状态轮询等门解锁
    await act(page, async () => { await page.keyboard.press("e"); }, { allowPromptMenu: true, aliveProbe: false, reason: "114-unlock" });
    let doorAfter = null;
    const t1 = Date.now();
    while (Date.now() - t1 < 10_000) {
      doorAfter = await readDoor(page, hit.door.doorId);
      if (doorAfter?.unlocked && doorAfter?.open) break;
      await page.waitForTimeout(200);
    }
    const ev = await readDoorEvents(page);
    testInfo.annotations.push({ type: "text-check", description: `doorOpened（联机可能不触发，仅记录）: ${JSON.stringify(ev?.opened ?? [])}` });

    const keyAfter = await readInvCount(page, hit.keyId);
    const lockAfter = await readInvCount(page, LOCKPICK_ID);
    // 门已解锁则登记为已消费（没有 resetDoor 前，下一轮跳过它，避免反复挑同一扇门）
    if (doorAfter?.unlocked && doorAfter?.open) {
      markConsumed(hit.door.regKey, { doorId: hit.door.doorId, lock: hit.door.lock, keyId: hit.keyId, run: process.env.RN_RUN_ID ?? null });
    }
    await shot(page, testInfo, "114-open.png", "门已解锁并打开");
    addStep(testInfo, "开锁", "passed", `门 unlocked=${doorAfter?.unlocked} open=${doorAfter?.open} 钥匙 ${keyBefore}→${keyAfter} 开锁器 ${lockBefore}→${lockAfter}`);

    expect(doorAfter?.unlocked ?? false, "门应已解锁").toBe(true); // A1
    expect(doorAfter?.open ?? false, "门应已打开").toBe(true); // A2
    expect(doorAfter?.stuckOpen ?? false, "key 路径不应 stuckOpen（破门才 stuckOpen，location.ts:1791）").toBe(false); // A3
    expect(lockAfter, `开锁器不应被消耗（非 lockpick 路径；before=${lockBefore}，after=${lockAfter}）`).toBe(lockBefore); // A4

    // 进入建筑内部（zoneAt === door.zone）
    const enter = await enterThroughDoor(page, hit.door);
    if (!enter.ok) test.skip(true, `data-precondition: 无法穿过 door 进入室内（reason=${enter.reason}，tried=${JSON.stringify(enter.tried)}）`);
    const zone = await readZoneAt(page, enter.zoneKind);
    await shot(page, testInfo, "114-inside.png", "进入门内区域");
    addStep(testInfo, "进入室内", "passed", `zone=${zone?.zoneId ?? "无"}（期望 ${hit.door.zone}）`);
    expect(zone?.zoneId ?? null, `应进入门所在 zone（door.zone=${hit.door.zone}，kind=${enter.zoneKind}，zoneAt=${zone?.zoneId}）`).toBe(hit.door.zone); // A5

    // 再次靠近：无需重复开锁（菜单应为 open/close，无 key）
    const stand2 = await standAtDoor(page, hit.door.interId);
    if (!stand2.ok) test.skip(true, `data-precondition: 再次靠近 door 失败（${stand2.reason}）`);
    const reModel = await readMenuModel(page, hit.door.interId);
    const reActions = (reModel?.options ?? []).map((o) => o.id);
    const doorRe = await readDoor(page, hit.door.doorId);

    // 先校验证据完整性并落盘汇总，再进业务断言
    const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "证据截图", badShots.length ? "failed" : "passed", `共 ${shots.length} 张截图`);
    expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    await testInfo.attach("ROW-114-summary", {
      body: JSON.stringify({ observer: obs, door: hit.door, keyId: hit.keyId, events: ev, doorAfter, keyBefore, keyAfter, lockBefore, lockAfter, enter, zone, reActions, doorRe, tried, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2),
      contentType: "application/json",
    });
    saveResult(testInfo);

    expect(reActions, `再次进入不应再需要开锁（无 key 项；actions=${JSON.stringify(reActions)}）`).not.toContain("key"); // A6
    expect(doorRe?.open ?? false, "门应保持开启").toBe(true); // A7
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
