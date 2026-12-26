/**
 * ROW-203 RN-1127-0112｜仓库门进入验证
 * 一句话目的：203 仓库门进入验证：红名面对上锁 ordinary 门，菜单 force 可用，选中后按 E 破门（unlocked/open/stuckOpen=true），角色穿过门进入室内。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：ensureScene/initTestEnv（失败 → 抛错硬失败，零 skip）→ 身份/observer
 *   A1
 *      前置：见「前置 / 硬失败条件」；不满足记 failed 步骤并抛错
 *      动作：203 仓库门进入验证：红名面对上锁 ordinary 门，菜单 force 可用，选中后按 E 破门（unlocked/open/stuckOpen=true），角色穿过门进入室内。
 *      断言：硬断言只读产品状态（assert.json expected）；文案/提示只 info
 *      证据：见证据清单（与 assert.json screenshots 一一对应）
 *      结果：行 executed 或前置失败硬失败；finally 恢复身份/GM 归一
 *   Z 收尾：清理 → 截图完整性 → result.json → 硬断言
 *
 * 前置 / 硬失败条件（零 skip；GM 物品/travel.go/运行时 TP 构造优先；前置失败记 failed 步骤并抛错，不落地 skip）：
 *   - scene：当前不在目标场景（locId=roam，迈阿密）
 *   - state：identity 无法建立红名（门交互为红名专属）；无「上锁 + ordinary + 可破坏」的 door 或无匹配的门（zoneType/zoneName 过滤）；无法穿过 door 进入室内（enterThroughDoor / zoneAt）
 *   - inventory：背包/钥匙/弹药/工具不足且 GM 发物构造失败（硬失败）
 *   - input：找不到可交互站位或无法选中 force（standAtDoor / 滚轮选中）
 *
 * 资源预算：不登记一次性门柜；不 GM 发物。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、203-menu.png、203-open.png、203-inside.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：3–8 分钟（含 GM setup / 签收往返时取上限）。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { act } from "../flows/guard.mjs";
import { pressActionKey } from "../flows/combat.mjs";
// [零 skip] ensureScene 共享 flow 内部仍会 test.skip 落地；场景改由 spec 内产品状态回读硬判（不改共享 flow）
import { pickDoor, readDoor, installDoorObserver, readDoorEvents, readZoneAt, enterThroughDoor, standAtDoor } from "../flows/door.mjs";
import { readMenuModel } from "../flows/multi-option.mjs";
import { ensureCriminal, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { selectWorldActionByState } from "../flows/multi-option.mjs";

const SCENE_ID = "roam";
const SCENE_NAME = "迈阿密";
const MATCH = (d) => d.zoneType === "warehouse" || /仓库|货仓|库房|仓储|收货储物间|储物间|warehouse|hangar/i.test(String(d.zoneName ?? ""));

const steps = [];
const shots = [];
const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-203", name: "RN-1127-0112｜仓库门进入验证", module: "搜刮与收益",
      steps: steps.map((step, i) => ({ ...step, index: i + 1 })),
      shots: shots.filter((shot) => shot.path && fs.existsSync(shot.path)),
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
  const rec = { name, label, path: file, size };
  const i = shots.findIndex((s) => s.name === name);
  if (i >= 0) shots[i] = rec;
  else shots.push(rec);
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return file;
};

test.describe.configure({ retries: 0 });
let identityBefore = null;
let godGuard = null;

test.describe("ROW-203｜门锁进入与容器搜刮", () => {
  test.afterEach(async ({ game }, testInfo) => {
    if (godGuard) {
      const godRestore = await restoreGodGuard(game.page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      godGuard = null;
      testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${godRestore.before} after=${godRestore.after} ok=${godRestore.ok} method=${godRestore.action}${godRestore.reason ? ` reason=${godRestore.reason}` : ""}` });
    }
    if (!identityBefore) return;
    await restoreIdentity(game.page, identityBefore).catch(() => ({ ok: false }));
    const after = await readMaskState(game.page).catch(() => null);
    testInfo.annotations.push({ type: "text-check", description: `state-normalize: 恢复身份 ${identityBefore}（${after?.identity === identityBefore ? "ok" : "失败"}）` });
  });

  test("RN-1127-0112｜仓库门进入验证", async ({ game }, testInfo) => {
    test.setTimeout(240_000);
    const { page } = game;
    saveResult(testInfo);

    await test.step("场景 + 红名前置", async () => {
      if (!(await page.evaluate((want) => { const d = window.__game?.loc?.def; return Boolean(d && (!want.id || d.id === want.id) && (!want.name || String(d.name ?? "").includes(want.name))); }, { id: SCENE_ID, name: SCENE_NAME }).catch(() => false))) throw new Error(`前置未满足: 当前不在目标场景（${SCENE_ID}/${SCENE_NAME}）；场景门禁由产品状态回读硬判，零 skip`);
      godGuard = await beginGodGuard(page, { why: "ROW-203" });
      testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
      identityBefore = (await readMaskState(page))?.identity ?? "civilian";
      const crim = await ensureCriminal(page);
      if (!crim.ok) {
        addStep(testInfo, "场景 + 红名前置", "failed", `identity 无法建立红名（${crim.reason ?? crim.method}）`);
        throw new Error(`前置未满足: identity 无法建立红名（${crim.reason ?? crim.method}）`);
      }
      await shot(page, testInfo, "00-env.png", "场景与红名就绪");
      addStep(testInfo, "场景 + 红名前置", "passed", `场景=${SCENE_ID}（${SCENE_NAME}）身份=criminal 建立方式=${crim.method} 原身份=${identityBefore ?? "未知"}`);
    });

    const obs = await installDoorObserver(page);
    testInfo.annotations.push({ type: "text-check", description: `door-observer: ${obs.installed ? "ok" : "miss"} | ${obs.reason ?? ""}` });

    const picked = await pickDoor(page, { mustLocked: true, breakable: true, lock: "ordinary", limit: 80 });
    if (!picked.ok) throw new Error(`前置未满足: 无「上锁 + ordinary + 可破坏」的门（door reason=${picked.reason}）`);
    const matching = picked.doors.filter(MATCH);
    if (!matching.length) {
      const kinds = picked.doors.map((d) => ({ zoneType: d.zoneType, zoneName: d.zoneName }));
      throw new Error(`前置未满足: 无匹配的门（filter=仓库类 zoneType=warehouse 或名称含仓库/货仓/库房/仓/warehouse/hangar；doors=${JSON.stringify(kinds)}）`);
    }

    let hit = null;
    const tried = [];
    for (const d of matching) {
      const stand = await standAtDoor(page, d.interId);
      if (!stand.ok) { tried.push({ id: d.doorId, reason: stand.reason }); continue; }
      const model = await readMenuModel(page, d.interId);
      const force = (model?.options ?? []).find((o) => o.id === "force") ?? null;
      if (!force) { tried.push({ id: d.doorId, reason: "no-force-opt" }); continue; }
      if (force.blocked != null) { tried.push({ id: d.doorId, reason: `force blocked（${force.blocked}）` }); continue; }
      hit = { door: d, force };
      break;
    }
    if (!hit) throw new Error(`前置未满足: 无「可站位且 force 可用」的匹配门（tried=${JSON.stringify(tried)}）`);

    await shot(page, testInfo, "203-menu.png", "门菜单：force 破门可用");
    addStep(testInfo, "门菜单", "passed", `门=${hit.door.doorId} zoneType=${hit.door.zoneType} zoneName=${hit.door.zoneName} force.blocked=${hit.force.blocked ?? "无"}`);

    const selected = await selectWorldActionByState(page, "force");
    if (!selected) throw new Error("前置未满足: 无法用滚轮选中 force 选项");
    await act(page, async () => { await pressActionKey(page, "interact", { settleMs: 0 }); }, { allowPromptMenu: true, aliveProbe: false, reason: "203-force" });
    let doorAfter = null;
    const t1 = Date.now();
    while (Date.now() - t1 < 12_000) {
      doorAfter = await readDoor(page, hit.door.doorId);
      if (doorAfter?.unlocked && doorAfter?.open) break;
      await page.waitForTimeout(200);
    }
    const ev = await readDoorEvents(page);
    await shot(page, testInfo, "203-open.png", "门已破开");
    addStep(testInfo, "破门", "passed", `门 unlocked=${doorAfter?.unlocked} open=${doorAfter?.open} stuckOpen=${doorAfter?.stuckOpen} noiseCount=${ev?.noiseCount ?? 0}`);

    expect(doorAfter?.unlocked ?? false, "门应已解锁").toBe(true); // A1
    expect(doorAfter?.open ?? false, "门应已打开").toBe(true); // A2
    expect(doorAfter?.stuckOpen ?? false, "破门应 stuckOpen（破坏表现）").toBe(true); // A3

    const enter = await enterThroughDoor(page, hit.door);
    if (!enter.ok) throw new Error(`前置未满足: 无法穿过 door 进入室内（reason=${enter.reason}，tried=${JSON.stringify(enter.tried)}）`);
    const zone = await readZoneAt(page, enter.zoneKind);
    await shot(page, testInfo, "203-inside.png", "进入室内");
    addStep(testInfo, "进入室内", "passed", `zone=${zone?.zoneId ?? "无"}（期望 ${hit.door.zone}）`);
    expect(zone?.zoneId ?? null, `应进入门所在 zone（door.zone=${hit.door.zone}）`).toBe(hit.door.zone); // A4

    const badShots = shots.filter((shot) => !fs.existsSync(shot.path) || shot.size <= 1_000);
    addStep(testInfo, "证据截图", badShots.length ? "failed" : "passed", `共 ${shots.length} 张截图`);
    expect(badShots.map((shot) => shot.name), "截图缺失或过小").toEqual([]); // A5
    await testInfo.attach("ROW-203-summary", {
      body: JSON.stringify({ observer: obs, door: hit.door, events: ev, doorAfter, enter, zone, tried, shots: shots.map((shot) => ({ name: shot.name, size: shot.size })) }, null, 2),
      contentType: "application/json",
    });
    saveResult(testInfo);
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
