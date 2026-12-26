/**
 * ROW-196 RN-1127-0104｜用钥匙开锁进入商店
 * 一句话目的：商店钥匙开锁：红名 + 对应钥匙对商店建筑钥匙门走 key 路径开锁（门 unlocked/open、非 stuckOpen、开锁器未消耗）→ 穿过门进入室内（zoneAt===door.zone）→ 门保持开启。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：ensureScene/initTestEnv（失败 → 抛错硬失败，零 skip）→ 身份/observer
 *   A1
 *      前置：见「前置 / 硬失败条件」；不满足记 failed 步骤并抛错
 *      动作：商店钥匙开锁：红名 + 对应钥匙对商店建筑钥匙门走 key 路径开锁（门 unlocked/open、非 stuckOpen、开锁器未消耗）→ 穿过门进入室内（zoneAt===door.zone）→ 门保持开启。
 *      断言：硬断言只读产品状态（assert.json expected）；文案/提示只 info
 *      证据：见证据清单（与 assert.json screenshots 一一对应）
 *      结果：行 executed 或前置失败硬失败；finally 恢复身份/GM 归一
 *   Z 收尾：清理 → 截图完整性 → result.json → 硬断言
 *
 * 前置 / 硬失败条件（零 skip；GM 物品/travel.go/运行时 TP 构造优先；前置失败记 failed 步骤并抛错，不落地 skip）：
 *   - scene：当前不在目标场景（locId=roam，迈阿密）
 *   - state：identity 无法建立红名（门交互为红名专属）；无上锁的钥匙门或商店建筑内无钥匙门；无法穿过 door 进入室内（enterThroughDoor / zoneAt）
 *   - inventory：背包无对应钥匙（inv.<keyId>=0）
 *   - input：找不到可交互站位（standAtDoor）
 *
 * 资源预算：不登记一次性门柜；不 GM 发物。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、196-menu.png、196-open.png、196-inside.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：3–8 分钟（含 GM setup / 签收往返时取上限）。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { act } from "../flows/guard.mjs";
import { pressActionKey } from "../flows/combat.mjs";
// [零 skip] ensureScene 共享 flow 内部仍会 test.skip 落地；场景改由 spec 内产品状态回读硬判（不改共享 flow）
import { pickDoor, readDoor, installDoorObserver, readDoorEvents, readZoneAt, enterThroughDoor, standAtDoor, resolveKeyIdForLock } from "../flows/door.mjs";
import { readMenuModel } from "../flows/multi-option.mjs";
import { ensureCriminal, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { readInvCount } from "../flows/loot-state.mjs";
import { gmEnsureItemCount, gmCleanupItemToBaseline } from "../flows/gm.mjs";
import { isConsumed, markConsumed, registryKey, readResourceBudget } from "../flows/resource-budget.mjs";

const SCENE_ID = "roam";
const SCENE_NAME = "迈阿密";
const SHOP_TYPES = new Set(["gunshop", "electronics", "gearshop", "jewelry", "convenience", "pharmacy", "coffee", "burger", "cafe", "bar", "club", "gas", "hotel", "museum", "bank"]);
const LOCKPICK_ID = "lockpick";

const steps = [];
const shots = [];
const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-196", name: "RN-1127-0104｜用钥匙开锁进入商店", module: "搜刮与收益",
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
let itemCleanups = [];

test.describe("ROW-196｜门锁进入与容器搜刮", () => {
  test.afterEach(async ({ game }, testInfo) => {
    if (godGuard) {
      const godRestore = await restoreGodGuard(game.page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      godGuard = null;
      testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${godRestore.before} after=${godRestore.after} ok=${godRestore.ok} method=${godRestore.action}${godRestore.reason ? ` reason=${godRestore.reason}` : ""}` });
    }
    for (const rec of itemCleanups) {
      const clean = await gmCleanupItemToBaseline(game.page, rec.itemId, rec.baseline).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      testInfo.annotations.push({ type: "text-check", description: `item-cleanup: ${rec.itemId} baseline=${rec.baseline} after=${clean?.after ?? "?"} ok=${clean?.ok === true} ${JSON.stringify(clean?.actions ?? clean?.reason ?? null)}` });
    }
    itemCleanups = [];
    if (!identityBefore) return;
    await restoreIdentity(game.page, identityBefore).catch(() => ({ ok: false }));
    const after = await readMaskState(game.page).catch(() => null);
    testInfo.annotations.push({ type: "text-check", description: `state-normalize: 恢复身份 ${identityBefore}（${after?.identity === identityBefore ? "ok" : "失败"}，after=${after?.identity ?? "unknown"}）` });
  });

  test("RN-1127-0104｜用钥匙开锁进入商店", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);

    await test.step("场景 + 红名前置", async () => {
      if (!(await page.evaluate((want) => { const d = window.__game?.loc?.def; return Boolean(d && (!want.id || d.id === want.id) && (!want.name || String(d.name ?? "").includes(want.name))); }, { id: SCENE_ID, name: SCENE_NAME }).catch(() => false))) throw new Error(`前置未满足: 当前不在目标场景（${SCENE_ID}/${SCENE_NAME}）；场景门禁由产品状态回读硬判，零 skip`);
      godGuard = await beginGodGuard(page, { why: "ROW-196" });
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

    const picked = await pickDoor(page, { lockIsKey: true, mustLocked: true, limit: 60 });
    if (!picked.ok) throw new Error(`前置未满足: 无上锁的钥匙门（door reason=${picked.reason}）`);
    const shopDoors = picked.doors.filter((d) => SHOP_TYPES.has(d.zoneType));
    if (!shopDoors.length) throw new Error(`前置未满足: 无商店建筑内的上锁钥匙门（zoneType=${JSON.stringify(picked.doors.map((d) => d.zoneType))}）`);

    // 本案只验证「用钥匙开锁」动作而非获取钥匙：按实际选中的候选门所需 keyId 延迟用 GM 补齐（缺多少补多少），
    // 一次只补当前门需要的 1 把钥匙（GM pending 签收每把约 60-70s，预先补齐所有商店门钥匙会超时），afterEach 销毁并回读基线。
    const budget = await readResourceBudget(page);
    let hit = null;
    const tried = [];
    const provisioned = new Set();
    const provisionKey = async (keyId) => {
      if (provisioned.has(keyId)) return { ok: true, already: true };
      provisioned.add(keyId);
      const baseline = await readInvCount(page, keyId);
      const setupKey = await gmEnsureItemCount(page, keyId, 1).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      itemCleanups.push({ itemId: keyId, baseline });
      if (!setupKey.ok) return { ok: false, reason: setupKey.reason ?? "unknown", setupKey };
      if (setupKey.phase && setupKey.phase !== "already" && setupKey.phase !== "direct") {
        const crim2 = await ensureCriminal(page);
        if (!crim2.ok) return { ok: false, reason: `recrim:${crim2.reason ?? crim2.method}` };
      }
      testInfo.annotations.push({ type: "text-check", description: `item-setup: key ${keyId} baseline=${baseline} granted=${setupKey.granted ?? 0} after=${setupKey.after ?? "?"} phase=${setupKey.phase ?? "?"}` });
      return { ok: true, baseline, setupKey };
    };
    for (const d of shopDoors) {
      const regKey = await registryKey(page, "door", d.doorId);
      if (isConsumed(regKey)) { tried.push({ id: d.doorId, reason: "consumed-before" }); continue; }
      const keyId = resolveKeyIdForLock(d.lock);
      if (!keyId) { tried.push({ id: d.doorId, lock: d.lock, reason: "no-key-id" }); continue; }
      const stand = await standAtDoor(page, d.interId);
      if (!stand.ok) { tried.push({ id: d.doorId, reason: stand.reason }); continue; }
      let model = await readMenuModel(page, d.interId);
      let keyOpt = (model?.options ?? []).find((o) => o.id === "key") ?? null;
      if (!keyOpt) { tried.push({ id: d.doorId, reason: "no-key-opt" }); continue; }
      const held = await readInvCount(page, keyId);
      let needWait = false;
      if ((held ?? 0) < 1) {
        const pk = await provisionKey(keyId);
        if (!pk.ok) {
          addStep(testInfo, "钥匙前置", "failed", `GM 补齐钥匙 ${keyId} 失败（${pk.reason ?? "unknown"}）`);
          throw new Error(`前置未满足: GM 补齐钥匙失败（${pk.reason ?? "unknown"}）`);
        }
        // 待领签收会离场重进：重进后重新走到该门前再读 key 选项。
        const stand2 = await standAtDoor(page, d.interId);
        if (!stand2.ok) { tried.push({ id: d.doorId, reason: `restand-after-claim:${stand2.reason}` }); continue; }
        needWait = true;
      }
      const t0 = Date.now();
      while (Date.now() - t0 < 8_000) {
        model = await readMenuModel(page, d.interId);
        keyOpt = (model?.options ?? []).find((o) => o.id === "key") ?? null;
        if (keyOpt && keyOpt.blocked == null) break;
        if (!needWait && keyOpt?.blocked == null) break;
        await page.waitForTimeout(150);
      }
      if (!keyOpt || keyOpt.blocked != null) { tried.push({ id: d.doorId, reason: `key 仍 blocked（${keyOpt?.blocked ?? "no-key-opt"}）` }); continue; }
      hit = { door: { ...d, regKey }, keyId };
      break;
    }
    if (!hit) throw new Error(`前置未满足: 无「可站位 + 钥匙生效」的商店门（door tried=${JSON.stringify(tried)}，预算=${JSON.stringify(budget)}）`);

    const keyBefore = await readInvCount(page, hit.keyId);
    const lockBefore = await readInvCount(page, LOCKPICK_ID);
    if ((keyBefore ?? 0) < 1) throw new Error(`前置未满足: 背包无对应钥匙（inv.${hit.keyId}=${keyBefore}）`);
    await shot(page, testInfo, "196-menu.png", "商店钥匙门：key 项可用");
    addStep(testInfo, "钥匙生效", "passed", `门=${hit.door.doorId} lock=${hit.door.lock} 钥匙=${hit.keyId}（背包 ${keyBefore} 把） 开锁器=${lockBefore}`);

    await act(page, async () => { await pressActionKey(page, "interact", { settleMs: 0 }); }, { allowPromptMenu: true, aliveProbe: false, reason: "196-unlock" });
    let doorAfter = null;
    const t1 = Date.now();
    while (Date.now() - t1 < 10_000) {
      doorAfter = await readDoor(page, hit.door.doorId);
      if (doorAfter?.unlocked && doorAfter?.open) break;
      await page.waitForTimeout(200);
    }
    const ev = await readDoorEvents(page);
    const keyAfter = await readInvCount(page, hit.keyId);
    const lockAfter = await readInvCount(page, LOCKPICK_ID);
    if (doorAfter?.unlocked && doorAfter?.open) markConsumed(hit.door.regKey, { doorId: hit.door.doorId, lock: hit.door.lock, keyId: hit.keyId, run: process.env.RN_RUN_ID ?? null });
    await shot(page, testInfo, "196-open.png", "商店门已解锁并打开");
    addStep(testInfo, "开锁", "passed", `门 unlocked=${doorAfter?.unlocked} open=${doorAfter?.open} 钥匙 ${keyBefore}→${keyAfter} 开锁器 ${lockBefore}→${lockAfter} method=${ev?.opened?.at(-1)?.method ?? "未触发"}`);

    expect(doorAfter?.unlocked ?? false, "门应已解锁").toBe(true); // A1
    expect(doorAfter?.open ?? false, "门应已打开").toBe(true); // A2
    expect(doorAfter?.stuckOpen ?? false, "key 路径不应 stuckOpen").toBe(false); // A3
    expect(lockAfter, `开锁器不应被消耗（before=${lockBefore}，after=${lockAfter}）`).toBe(lockBefore); // A4

    const enter = await enterThroughDoor(page, hit.door);
    if (!enter.ok) throw new Error(`前置未满足: 无法穿过 door 进入室内（reason=${enter.reason}，tried=${JSON.stringify(enter.tried)}）`);
    const zone = await readZoneAt(page, enter.zoneKind);
    await shot(page, testInfo, "196-inside.png", "进入商店室内");
    addStep(testInfo, "进入室内", "passed", `zone=${zone?.zoneId ?? "无"}（期望 ${hit.door.zone}）`);
    expect(zone?.zoneId ?? null, `应进入门所在 zone（door.zone=${hit.door.zone}）`).toBe(hit.door.zone); // A5

    const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "证据截图", badShots.length ? "failed" : "passed", `共 ${shots.length} 张截图`);
    expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]); // A6
    await testInfo.attach("ROW-196-summary", {
      body: JSON.stringify({ observer: obs, door: hit.door, keyId: hit.keyId, events: ev, doorAfter, keyBefore, keyAfter, lockBefore, lockAfter, enter, zone, tried, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2),
      contentType: "application/json",
    });
    saveResult(testInfo);
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
