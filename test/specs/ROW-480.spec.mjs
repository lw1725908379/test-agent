/**
 * ROW-480 RN-1127-0108~0110｜开锁器路径验证 / 破门路径验证 / 商店门进入验证
 * 一句话目的：在迈阿密城区用红名劫匪真实完成三种门锁进入路径：① 携带 1 个开锁器走「悄悄开锁」→ 门打开、开锁器减为 0；② 无开锁工具走「破门」→ 门破坏打开且可进入室内；③ 商店门打开并进入商店室内，确认室内容器可搜刮。WI DEV-B00-10 batch=B00。
 *
 * 设计原则：
 *   - 场景/身份：initTestEnv(roam,force:true,ensureOnFoot:true) → closeIntro/ensureInput → beginGodGuard 锁血 → ensureCriminal（原身份记录供 afterEach/收尾恢复）；
 *   - 门运行时枚举（不写死门 id/坐标）：pickDoor({mustLocked:true, lock:"ordinary", breakable:true}) + registryKey 资源预算过滤已消费门；
 *   - 开锁器仅 setup：gmGiveItem(page,"lockpick",1) 后登记 registerInventorySnapshotCleanup 回收基线；动作全部走产品交互命令 actMenu(page, interId, "lockpick"/"force") 并轮询 readDoor 权威状态；
 *   - 进入室内：enterThroughDoor + readZoneAt(zoneKind) 校验 zoneAt===door.zone；商店室内容器用 listCityLootTargets(["city_container"]) 按 zone 过滤数量≥1；
 *   - 硬断言：A1 开锁器路径门 unlocked+open；A2 开锁器 1→0；A3 破门路径门 open+unlocked；A4 破门 stuckOpen=true；A5 商店门打开；A6 进入商店 zone；A7 商店室内容器≥1；
 *   - 收尾：restoreGodGuard、restoreIdentity、runCleanups、关闭面板，落盘 result.json + steps + 截图。
 *
 * 业务流（单 test 串联三案例）：
 * S0 环境/身份/观察器：initTestEnv(roam) → closeIntro/ensureInput → godGuard → identityBefore → ensureCriminal → installDoorObserver → 截 00-env.png
 * S1 RN-0108 开锁器路径：pickDoor(ordinary,breakable) → gmGiveItem lockpick×1 → 逐门 standAtDoor/readMenuModel 找 lockpick 可用 → 截 108-menu.png → actMenu("lockpick") → 轮询 readDoor(unlocked&&open) → 核 readInvCount(lockpick)=0（1→0）→ 截 108-open.png → markConsumed
 * S2 RN-0109 破门路径：确认无开锁器 → pickDoor fresh → standAtDoor/readMenuModel 找 force 可用 → 截 109-menu.png → actMenu("force") → 轮询 open/unlocked/stuckOpen → 截 109-open.png → enterThroughDoor/readZoneAt 校验室内 → 截 109-inside.png → markConsumed
 * S3 RN-0110 商店门进入：pickDoor fresh + zoneType∈商店类型 + 该 zone 有 city_container → stand/menu 找可用开启项（force/silent）→ 截 110-menu.png → actMenu → 等 open → enterThroughDoor/readZoneAt === door.zone → 截 110-inside.png → 容器 count≥1 → markConsumed
 * Z 收尾：restoreGodGuard/restoreIdentity/runCleanups；attach(steps)+result.json
 *
 * 前置 / skip 条件：
 *   - scene：initTestEnv(roam) 失败
 *   - state：ensureCriminal 失败；pickDoor 无本用例所需 fresh 门（ordinary/商店带容器）
 *   - inventory：破门用例前背包仍有开锁器（不满足「未携带任何开锁工具」）；gmGiveItem lockpick 失败
 *   - input：ensureInput !ok；standAtDoor 逐门失败；enterThroughDoor 失败
 *
 * 证据清单：00-env.png、108-menu.png、108-open.png、109-menu.png、109-open.png、109-inside.png、110-menu.png、110-open.png、110-inside.png
 * 预期耗时：约 2–4 分钟（三扇门 TP/交互/读条 + 进入室内；test.setTimeout 360s）。
 * 断言顺序：S0 环境/身份/观察器 → S1 RN-0108 开锁器路径（A1 门 unlocked+open / A2 开锁器 1→0）→ S2 RN-0109 破门路径（A3 门 open+unlocked / A4 stuckOpen）→ S3 RN-0110 商店门进入+室内容器（A5–A7）→ finally 收尾/截图 → 硬断言 → skippedRows 守卫。
 * 资源预算：beginGodGuard + ensureCriminal（收尾 restoreGodGuard/restoreIdentity）；GM 仅 setup 开锁器 1 个（gmGiveItem lockpick，registerInventorySnapshotCleanup 回收基线）；门/容器/商店资源一次性（registryKey 预算过滤，失败即停不重放消耗）；收尾 runCleanups/关面板；不改 lane/账号/共享房。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import {
  pickDoor, readDoor, installDoorObserver, readDoorEvents, readZoneAt,
  enterThroughDoor, standAtDoor,
} from "../flows/door.mjs";
import { readMenuModel } from "../flows/multi-option.mjs";
import { ensureCriminal, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { gmGiveItem } from "../flows/gm.mjs";
import { actMenu } from "../flows/ui-bridge.mjs";
import { readInvCount } from "../flows/loot-state.mjs";
import { listCityLootTargets } from "../flows/loot-interact.mjs";
import { registerInventorySnapshotCleanup, runCleanups } from "../flows/temp-items.mjs";
import { isConsumed, markConsumed, registryKey, readResourceBudget } from "../flows/resource-budget.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";

const LOCKPICK_ID = "lockpick";
const SHOP_ZONE_TYPES = new Set([
  "convenience", "pharmacy", "gunshop", "electronics", "jewelry", "gearshop", "club", "bar", "gas",
]);
const steps = [];
const shots = [];
const summary = { wi: "DEV-B00-10", rows: {}, observed: {} };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-480", caseRows: ["RN-1127-0108", "RN-1127-0109", "RN-1127-0110"], name: "门锁进入与容器搜刮（开锁器/破门/商店门）", module: "搜刮与收益",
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

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-480｜门锁进入与容器搜刮", () => {
  test("RN-1127-0108~0110｜开锁器路径 / 破门路径 / 商店门进入", async ({ game }, testInfo) => {
    test.setTimeout(360_000);
    const { page } = game;
    saveResult(testInfo);
    let identityBefore = null;
    let godGuard = null;
    let lockAfter = null;
    let forceDoorAfter = null;
    let shopDoorAfter = null;
    let shopDoor = null;
    let shopZone = null;
    let shopContainerCount = 0;
    let lockpickDoorAfter = null;

    const shot = async (name, label) => {
      const file = testInfo.outputPath(name);
      let size = 0;
      for (let i = 0; i < 2; i += 1) {
        await page.screenshot({ path: file }).catch(() => undefined);
        try { size = fs.statSync(file).size; } catch { size = 0; }
        if (size > 1_000) break;
        await page.waitForTimeout(250);
      }
      shots.push({ name, label, path: file, size });
      if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
      saveResult(testInfo);
      return size;
    };
    const poll = async (reader, predicate, timeoutMs = 12_000, intervalMs = 200) => {
      const t0 = Date.now();
      let value = null;
      while (Date.now() - t0 < timeoutMs) {
        value = await reader().catch(() => null);
        if (predicate(value)) return value;
        await page.waitForTimeout(intervalMs);
      }
      return value;
    };
    const freshDoors = async (filters) => {
      const picked = await pickDoor(page, filters);
      if (!picked.ok) return { ok: false, reason: picked.reason ?? "no-door", fresh: [], tried: [] };
      const fresh = [];
      const tried = [];
      for (const d of picked.doors) {
        const key = await registryKey(page, "door", d.doorId);
        if (isConsumed(key)) { tried.push({ id: d.doorId, reason: "consumed-before" }); continue; }
        fresh.push({ ...d, regKey: key });
      }
      return { ok: fresh.length > 0, reason: fresh.length ? null : "all-consumed", fresh, tried };
    };
    const findOpenable = async (candidates, preferOptions, { waitMs = 5_000 } = {}) => {
      const tried = [];
      for (const d of candidates) {
        const stand = await standAtDoor(page, d.interId);
        if (!stand.ok) { tried.push({ id: d.doorId, reason: stand.reason }); continue; }
        // 开锁器库存/服务端同步可能有延迟：同一门内短轮询菜单直到目标 option blocked 清空。
        const deadline = Date.now() + waitMs;
        let model = null;
        let opt = null;
        while (Date.now() < deadline) {
          model = await readMenuModel(page, d.interId);
          opt = (model?.options ?? []).find((o) => preferOptions.includes(o.id) && o.blocked == null) ?? null;
          if (opt) break;
          await page.waitForTimeout(250);
        }
        if (!opt) { tried.push({ id: d.doorId, reason: `no-open-option(${JSON.stringify((model?.options ?? []).map((o) => `${o.id}:${o.blocked ?? "ok"}`))})` }); continue; }
        return { ok: true, door: d, model, option: opt, stand, tried };
      }
      return { ok: false, tried };
    };
    const openDoorByOption = async (door, option) => {
      const act = await actMenu(page, `inter:${door.interId}`, option).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      const doorState = await poll(() => readDoor(page, door.doorId), (d) => Boolean(d?.unlocked && d?.open), 15_000);
      return { act, doorAfter: doorState };
    };

    try {
      // S0 环境 + 红名 + 观察器
      const init = await initTestEnv(page, "roam", { force: true, ensureOnFoot: true, why: "ROW-480", testInfo });
      addStep(testInfo, "S0 场景初始化", init.ok ? "passed" : "failed", `scene=${init.scene?.how ?? "-"} reason=${init.reason ?? "-"}`);
      if (!init.ok) throw new Error( `data-precondition: 场景初始化失败（${init.reason ?? "unknown"}）`);
      await closeIntro(page);
      const ub = await ensureInput(page, { timeoutMs: 5_000 });
      if (!ub.ok) throw new Error( `data-precondition: 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
      godGuard = await beginGodGuard(page, { why: "ROW-480" }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      identityBefore = (await readMaskState(page).catch(() => null))?.identity ?? "civilian";
      const crim = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      if (!crim.ok) throw new Error( `data-precondition: 红名身份无法建立（${crim.reason ?? crim.method}）`);
      const obs = await installDoorObserver(page);
      summary.observed.observer = obs;
      await registerInventorySnapshotCleanup(page);
      const budget = await readResourceBudget(page);
      summary.observed.budget = budget;
      await shot("00-env.png", "迈阿密城区红名就绪");
      addStep(testInfo, "S0 红名与门观察器", "passed", `identity=criminal via=${crim.method ?? "-"} guard=${godGuard?.ok === true} observer=${obs?.installed === true}`);

      // S1 RN-0108 开锁器路径（悄悄开锁 → 门开、开锁器 1→0）
      await test.step("RN-0108 开锁器路径", async () => {
        const picked = await freshDoors({ lock: "ordinary", breakable: true, mustLocked: true, limit: 40 });
        if (!picked.ok) throw new Error( `data-precondition: 无可用 ordinary fresh 门（${picked.reason}）`);
        const baseLockpick = Number(await readInvCount(page, LOCKPICK_ID)) || 0;
        let lockBefore = baseLockpick;
        if (baseLockpick === 0) {
          const give = await gmGiveItem(page, LOCKPICK_ID, 1).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          if (!give.ok) throw new Error( `data-precondition: GM 发开锁器失败（${give.error ?? "unknown"}）`);
          // 等客户端库存同步到 ≥1（GM 指令异步生效），再读门菜单；否则 lockpick 仍显示 blocked「需要开锁器」。
          lockBefore = await poll(() => readInvCount(page, LOCKPICK_ID), (v) => Number(v) >= 1, 6_000);
        }
        if (Number(lockBefore) !== 1) {
          throw new Error( `data-precondition: RN-0108 需要恰好 1 个开锁器（当前 inv.lockpick=${lockBefore ?? "null"}）`);
        }
        const hit = await findOpenable(picked.fresh.slice(0, 8), ["lockpick"], { waitMs: 4_000 });
        if (!hit.ok) throw new Error( `data-precondition: 无 lockpick 可用门（tried=${JSON.stringify(hit.tried).slice(0, 300)}）`);
        summary.observed.lockpickDoor = hit.door;
        await shot("108-menu.png", "开锁器门菜单");
        addStep(testInfo, "RN-0108 开锁器菜单", "passed", `door=${hit.door.doorId} lock=${hit.door.lock} option=${hit.option.id} lockpick=${lockBefore}`);
        const act = await actMenu(page, `inter:${hit.door.interId}`, "lockpick").catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        const opened = await poll(() => readDoor(page, hit.door.doorId), (d) => Boolean(d?.unlocked && d?.open), 18_000);
        lockpickDoorAfter = opened ?? await readDoor(page, hit.door.doorId).catch(() => null);
        lockAfter = await readInvCount(page, LOCKPICK_ID);
        const ev = await readDoorEvents(page);
        summary.observed.lockpick = { door: hit.door, act, lockBefore, lockAfter, doorAfter: lockpickDoorAfter, events: ev };
        await shot("108-open.png", "开锁器开门");
        if (lockpickDoorAfter?.unlocked && lockpickDoorAfter?.open) markConsumed(hit.door.regKey, { doorId: hit.door.doorId, method: "lockpick", run: process.env.RUN_ID ?? null });
        addStep(testInfo, "RN-0108 悄悄开锁", lockpickDoorAfter?.unlocked && lockpickDoorAfter?.open && lockAfter === 0 ? "passed" : "failed",
          `door=${hit.door.doorId} unlocked=${lockpickDoorAfter?.unlocked ?? "-"} open=${lockpickDoorAfter?.open ?? "-"} lockpick=${lockBefore}->${lockAfter} actOk=${act?.ok === true} actRet=${act?.ret ?? "-"} ack=${act?.ack ?? "-"} events=${ev?.opened?.map((e) => e.method).join(",") ?? "-"}`);
        summary.rows["RN-1127-0108"] = { status: "executed", door: hit.door.doorId, option: "lockpick", lockBefore, lockAfter, unlocked: lockpickDoorAfter?.unlocked, open: lockpickDoorAfter?.open };
        saveResult(testInfo);
        expect(Boolean(lockpickDoorAfter?.unlocked && lockpickDoorAfter?.open), "开锁器路径后门应解锁并打开").toBe(true); // A1
        expect(lockAfter, "开锁器应消耗 1 个（数量应为 0）").toBe(0); // A2
      });

      // S2 RN-0109 破门路径（无开锁工具；破门后门破坏打开并可进入室内）
      await test.step("RN-0109 破门路径", async () => {
        const tools = await readInvCount(page, LOCKPICK_ID);
        if ((tools ?? 0) > 0) throw new Error( `data-precondition: 破门前置要求未携带开锁工具（inv.lockpick=${tools}）`);
        const picked = await freshDoors({ lock: "ordinary", breakable: true, mustLocked: true, limit: 40 });
        if (!picked.ok) throw new Error( `data-precondition: 无可用 ordinary fresh 门（${picked.reason}）`);
        const hit = await findOpenable(picked.fresh.slice(0, 10), ["force", "silent"]);
        if (!hit.ok) throw new Error( `data-precondition: 无 force/silent 可用门（tried=${JSON.stringify(hit.tried).slice(0, 300)}）`);
        summary.observed.forceDoor = hit.door;
        await shot("109-menu.png", "破门路径门菜单");
        addStep(testInfo, "RN-0109 破门菜单", "passed", `door=${hit.door.doorId} lock=${hit.door.lock} option=${hit.option.id} lockpick=${tools}`);
        const { act, doorAfter } = await openDoorByOption(hit.door, hit.option.id);
        forceDoorAfter = doorAfter ?? await readDoor(page, hit.door.doorId).catch(() => null);
        await shot("109-open.png", "破门后门状态");
        if (forceDoorAfter?.unlocked && forceDoorAfter?.open) markConsumed(hit.door.regKey, { doorId: hit.door.doorId, method: hit.option.id, run: process.env.RUN_ID ?? null });
        const enter = await enterThroughDoor(page, hit.door).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        const zone = enter.ok ? await readZoneAt(page, enter.zoneKind ?? "building") : null;
        await shot("109-inside.png", "破门进入室内");
        summary.observed.force = { door: hit.door, option: hit.option.id, act, doorAfter: forceDoorAfter, enter, zone };
        addStep(testInfo, "RN-0109 破门并进入", forceDoorAfter?.open && forceDoorAfter?.stuckOpen && enter.ok && zone?.zoneId === hit.door.zone ? "passed" : "failed",
          `door=${hit.door.doorId} option=${hit.option.id} open=${forceDoorAfter?.open ?? "-"} stuckOpen=${forceDoorAfter?.stuckOpen ?? "-"} zone=${zone?.zoneId ?? "-"} expect=${hit.door.zone} actRet=${act?.ret ?? "-"} ack=${act?.ack ?? "-"} enter=${enter.ok === true}`);
        summary.rows["RN-1127-0109"] = { status: "executed", door: hit.door.doorId, option: hit.option.id, open: forceDoorAfter?.open, unlocked: forceDoorAfter?.unlocked, stuckOpen: forceDoorAfter?.stuckOpen, zone: zone?.zoneId ?? null };
        saveResult(testInfo);
        expect(Boolean(forceDoorAfter?.open && forceDoorAfter?.unlocked), "破门路径后门应解锁并打开").toBe(true); // A3
        expect(forceDoorAfter?.stuckOpen, "破门路径门应为破坏常开（stuckOpen=true）").toBe(true); // A4
        expect(zone?.zoneId ?? null, `破门后应能进入室内（door.zone=${hit.door.zone}）`).toBe(hit.door.zone);
      });

      // S3 RN-0110 商店门进入 + 室内容器可搜刮
      await test.step("RN-0110 商店门进入", async () => {
        const containers = await listCityLootTargets(page, ["city_container"]).catch(() => []);
        const zonesWithContainers = new Set((containers ?? []).filter((t) => t.enabled !== false && t.hidden !== true).map((t) => t.zone).filter(Boolean));
        const picked = await freshDoors({ lock: "ordinary", breakable: true, mustLocked: true, limit: 80 });
        if (!picked.ok) throw new Error( `data-precondition: 无可用 ordinary fresh 门（${picked.reason}）`);
        const shopCandidates = picked.fresh.filter((d) => SHOP_ZONE_TYPES.has(d.zoneType) && zonesWithContainers.has(d.zone));
        if (!shopCandidates.length) throw new Error( `data-precondition: 无带容器的商店类 fresh 门（zonesWithContainers=${zonesWithContainers.size}）`);
        const hit = await findOpenable(shopCandidates.slice(0, 12), ["force", "silent"]);
        if (!hit.ok) throw new Error( `data-precondition: 商店门无可用 force/silent 选项（tried=${JSON.stringify(hit.tried).slice(0, 300)}）`);
        shopDoor = hit.door;
        await shot("110-menu.png", "商店门菜单");
        addStep(testInfo, "RN-0110 商店门菜单", "passed", `door=${shopDoor.doorId} zone=${shopDoor.zone} type=${shopDoor.zoneType} name=${shopDoor.zoneName ?? "-"} option=${hit.option.id}`);
        const { act, doorAfter } = await openDoorByOption(shopDoor, hit.option.id);
        shopDoorAfter = doorAfter ?? await readDoor(page, shopDoor.doorId).catch(() => null);
        await shot("110-open.png", "商店门打开");
        if (shopDoorAfter?.unlocked && shopDoorAfter?.open) markConsumed(shopDoor.regKey, { doorId: shopDoor.doorId, method: hit.option.id, run: process.env.RUN_ID ?? null });
        const enter = await enterThroughDoor(page, shopDoor).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        shopZone = enter.ok ? await readZoneAt(page, enter.zoneKind ?? "building") : null;
        const zoneContainers = (containers ?? []).filter((t) => t.zone === shopDoor.zone && t.enabled !== false && t.hidden !== true);
        shopContainerCount = zoneContainers.length;
        await shot("110-inside.png", "进入商店室内");
        summary.observed.shop = { door: shopDoor, option: hit.option.id, act, doorAfter: shopDoorAfter, enter, zone: shopZone, containers: zoneContainers.slice(0, 6).map((t) => t.id), containerCount: shopContainerCount };
        addStep(testInfo, "RN-0110 商店门进入与容器", shopDoorAfter?.open && enter.ok && shopZone?.zoneId === shopDoor.zone && shopContainerCount >= 1 ? "passed" : "failed",
          `door=${shopDoor.doorId} zone=${shopZone?.zoneId ?? "-"} expect=${shopDoor.zone} containers=${shopContainerCount} type=${shopDoor.zoneType} actRet=${act?.ret ?? "-"} ack=${act?.ack ?? "-"} enter=${enter.ok === true}`);
        summary.rows["RN-1127-0110"] = { status: "executed", door: shopDoor.doorId, zoneType: shopDoor.zoneType, zoneName: shopDoor.zoneName, open: shopDoorAfter?.open, enteredZone: shopZone?.zoneId ?? null, containerCount: shopContainerCount };
        saveResult(testInfo);
        expect(shopDoorAfter?.open, "商店门应打开").toBe(true); // A5
        expect(shopZone?.zoneId === shopDoor.zone, `应进入商店所在 zone（door.zone=${shopDoor.zone}，实际=${shopZone?.zoneId ?? "null"}）`).toBe(true); // A6
        expect(shopContainerCount, `商店室内应有可搜刮容器（count=${shopContainerCount}）`).toBeGreaterThanOrEqual(1); // A7
      });
    } finally {
      try {
        for (const id of ["settings", "tree", "map", "confirmDialog"]) {
          await page.evaluate((panelId) => { try { window.__panels?.close?.(panelId); } catch { /* ignore */ } }, id).catch(() => undefined);
        }
        if (godGuard) await restoreGodGuard(page, godGuard).catch(() => null);
        if (identityBefore) await restoreIdentity(page, identityBefore).catch(() => null);
        const cleaned = await runCleanups().catch(() => []);
        addStep(testInfo, "Z 收尾清理", "passed", `guard/identity/cleanups=${cleaned.length}`);
      } catch { /* cleanup best-effort */ }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }
  });
});
