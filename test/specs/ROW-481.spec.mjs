/**
 * ROW-481 RN-1127-0111~0112｜住宅门进入验证 → 仓库门进入验证
 * 一句话目的：在迈阿密（roam）用红名劫匪真实走到住宅门与仓库类门前，按 E 选择可用开启路径（破门/静音开启/开锁）打开门并进入室内，核对室内住宅容器与仓库货位/容器可交互。
 *
 * 设计原则：
 *   - 一次前置 / 单 test 串行两行：initTestEnv(roam,force:true,ensureOnFoot:true) → 红名 + 锁血守卫 → 两行共享场景/身份，但每行保留独立 前置未满足 与独立结果（executed|failed），某行缺门/缺室内目标只跳该行并记原因；
 *   - 门与交互物不写死 id/坐标：door.mjs pickDoor 按 zoneType/zoneName+lock/breakable+mustLocked 运行时筛；standAtDoor 用门法线锚点 + 产品 interactionBlock（readInReach）；enterThroughDoor 用 zoneAt 判进入；prepareCityLootStand 验证室内目标可达与菜单就绪；
 *   - 资源预算：门在 Location 生命周期内解锁持久，用 registryKey(page,"door",doorId) 过滤已消费门并成功后 markConsumed；候选耗尽按 前置未满足(state) 行 skip（不洗绿）；
 *   - GM 边界：仅 setup/恢复——仓库类 RoomKey/VipKey 门按产品物品字典 resolveKeyIdForLock 解析钥匙 id 后 gmEnsureItemCount 补 1 把，afterEach gmCleanupItemToBaseline 按基线归还/清除；开启动作必走产品菜单 + 真实 E（selectWorldActionByState + pressActionKey，失败才 actMenu 交互桥兜底并记录 via）；
 *   - 断言只读产品权威状态（door unlocked/open、zoneAt===door.zone、室内可交互目标数≥1 且产品菜单可打开、钥匙数量差值、截图完整性、unmetRows/mismatches）；菜单/提示文案只记录；
 *   - 每步动作前后截图（>1KB），result.json 增量写中文 steps/shots，日志 [chain] ISO 行首。
 *
 * 业务流（单 test，一次前置）：
 *   S0 公共前置（一次）
 *      前置：initTestEnv(roam,force:true,ensureOnFoot:true) 成功；closeIntro；ensureInput ok；beginGodGuard ok；ensureCriminal ok；
 *      动作：installDoorObserver（订阅 doorOpened/noise）；记录原身份；截 00-env.png
 *      断言：locId=roam、identity=criminal；失败 → 前置未满足(scene/input/state) 整链抛错失败（禁止 skip 落地）
 *      结果：红名就绪、观察器安装、GM/身份基线记录
 *   ── A1 RN-1127-0111 住宅门进入验证 ──
 *      前置：pickDoor(ordinary,breakable,mustLocked) 中 zoneType=residence 且 registryKey 未消费、门所在 zone 内有未搜刮 city_container ≥1；不满足 → 行 skip(state)
 *      动作：standAtDoor → readMenuModel 找第一个可用开启项（force/silent/lockpick/key，blocked 为空）→ 截 111-menu.png → selectWorldActionByState(option)+真实交互键（失败 actMenu 兜底记 via）→ pollUntil door unlocked&&open → 截 111-open.png → enterThroughDoor → readZoneAt(enter.zoneKind) → probeZoneInteractable(city_container, 准备到位+菜单就绪，不搜刮) → 截 111-inside.png
 *      断言：① 门 unlocked=true ② 门 open=true ③ zoneAt.zoneId===door.zone ④ 室内 city_container 目标数≥1 ⑤ 至少一个容器产品菜单可打开（menuReady=true）⑥ 截图完整
 *      证据：111-menu.png、111-open.png、111-inside.png
 *      结果：summary.rows[RN-1127-0111] 记录门/菜单/开启方式/事件/zone/室内探测；成功门 markConsumed
 *   ── A2 RN-1127-0112 仓库门进入验证 ──
 *      前置：pickDoor(mustLocked) 中 zoneType=warehouse 或 zoneName 含 仓库/货仓/库房/仓储/卸货/储物，且 zone 内有未搜刮可交互目标（city_safe/city_cargo/city_container/city_display/city_scatter/city_pile）≥1 且 registryKey 未消费；不满足 → 行 skip(state)
 *      动作：若门锁为 RoomKey/VipKey → resolveKeyIdForLock 解析钥匙 id → gmEnsureItemCount(keyId,1)（记录基线/补发，轮询库存≥1，登记 afterEach 清理）→ standAtDoor → 轮询 readMenuModel 找 key/force/silent/lockpick 可用项 → 截 112-menu.png → 组选+真实 E 开锁（失败 actMenu 兜底记 via）→ pollUntil unlocked&&open → 截 112-open.png → enterThroughDoor → readZoneAt(enter.zoneKind) → probeZoneInteractable → 截 112-inside.png
 *      断言：① 门 unlocked=true ② 门 open=true ③ zoneAt.zoneId===door.zone ④ 室内可交互目标数≥1 且产品菜单可打开（menuReady=true）⑤ 若走 key 选项钥匙库存减少 1（按基线核对）⑥ 截图完整
 *      证据：112-menu.png、112-open.png、112-inside.png
 *      结果：summary.rows[RN-1127-0112] 记录门/钥匙/菜单/开启方式/事件/zone/室内探测；成功门 markConsumed
 *   Z 收尾（finally + afterEach 必跑）
 *      清理：afterEach restoreGodGuard（锁血基线）→ gmCleanupItemToBaseline（钥匙基线）→ restoreIdentity（原身份）；记录 annotation；attach(steps) + result.json
 *      硬断言：末尾 expect(unmetRows).toEqual([]) 与 expect(summary.mismatches).toEqual([])
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：initTestEnv(roam) 失败 / 不在迈阿密场景
 *   - state：ensureCriminal 失败；无匹配 zoneType/name 且未消费的门；门所在 zone 无未搜刮可交互目标；候选门全被消费
 *   - inventory：GM 补齐钥匙失败或钥匙未落袋（key 不可用）
 *   - input：ensureInput !ok；standAtDoor/菜单选项/穿过门进入室内失败
 *
 * 资源预算：门 registryKey(page,"door",doorId) 过滤已消费并成功后 markConsumed（Location 重建会复位门锁，预算用于同 epoch 避免重复选同一门）；GM 钥匙 1 把按基线归还/清除（gmCleanupItemToBaseline）；无容器资源消耗（只探测菜单不搜刮）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、111-menu.png、111-open.png、111-inside.png、112-menu.png、112-open.png、112-inside.png
 *
 * 断言顺序：每步动作前后先截图/增量写盘，最后统一硬断言（硬断言只读产品状态；文案/提示只 info）。
 * 预期耗时：约 2–4 分钟（两扇门 + 室内探测；test.setTimeout 420s）。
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
import { installDoorObserver, resolveKeyIdForLock } from "../flows/door.mjs";
import { readInvCount } from "../flows/loot-state.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  pickDoorWithInterior, findDoorOption, activateDoorOption, enterDoorZone, ensureDoorKey,
  probeZoneInteractable, markDoorConsumed,
} from "../flows/b00-dev-b00-11.mjs";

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

const CASE_ID = "ROW-481";
const WI = "DEV-B00-11";
const CASE_IDS = ["RN-1127-0111", "RN-1127-0112"];
const SCENE_ID = "roam";
const SCENE_NAME = "迈阿密";
const steps = [];
const shots = [];
const unmetRows = [];
const summary = { wi: WI, rows: {}, observed: {}, mismatches: [], gm: [], limitations: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS, name: "RN-1127-0111~0112｜住宅门进入验证 / 仓库门进入验证",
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
let itemBaselines = [];

test.describe("ROW-481｜门锁进入与容器搜刮（住宅门/仓库门）", () => {
  test.afterEach(async ({ game }, testInfo) => {
    if (godGuard) {
      const godRestore = await restoreGodGuard(game.page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      godGuard = null;
      testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${godRestore.before} after=${godRestore.after} ok=${godRestore.ok} method=${godRestore.action}${godRestore.reason ? ` reason=${godRestore.reason}` : ""}` });
    }
    for (const item of itemBaselines) {
      const clean = await gmCleanupItemToBaseline(game.page, item.itemId, item.baseline).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      testInfo.annotations.push({ type: "text-check", description: `item-cleanup: ${item.itemId} baseline=${item.baseline} after=${clean?.after ?? "?"} ok=${clean?.ok === true} ${JSON.stringify(clean?.actions ?? clean?.reason ?? null)}` });
    }
    itemBaselines = [];
    if (!identityBefore) return;
    await restoreIdentity(game.page, identityBefore).catch(() => ({ ok: false }));
    const after = await readMaskState(game.page).catch(() => null);
    testInfo.annotations.push({ type: "text-check", description: `state-normalize: 恢复身份 ${identityBefore}（${after?.identity === identityBefore ? "ok" : "失败"}，after=${after?.identity ?? "unknown"}）` });
    identityBefore = null;
  });

  test("RN-1127-0111~0112｜住宅门进入验证 / 仓库门进入验证", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { page } = game;
    saveResult(testInfo);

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
      await test.step("S0 场景、红名与门观察器", async () => {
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
        const obs = await installDoorObserver(page);
        summary.observed.observer = obs;
        await shot("00-env.png", "迈阿密红名与门观察器就绪");
        addStep(testInfo, "S0 红名与门观察器", "passed", `身份=criminal 方式=${crim.method ?? "-"} 原身份=${identityBefore} 锁血守卫=${godGuard.ok === true} 观察器=${obs?.installed === true}`);
      });

      // ══ A1 RN-1127-0111 住宅门进入验证 ══
      await test.step("A1 RN-1127-0111 住宅门进入验证", async () => {
        const CASE_ROW = "RN-1127-0111";
        const pick = await pickDoorWithInterior(page, {
          doorFilter: (d) => d.zoneType === "residence",
          doorOpts: { lock: "ordinary", breakable: true },
          kinds: ["city_container"],
          minCount: 1,
        });
        if (!pick.ok) {
          markRowFailed(testInfo, CASE_ROW, "state", `无可用住宅门（${pick.reason ?? "unknown"}；tried=${JSON.stringify((pick.tried ?? []).slice(0, 4)).slice(0, 240)}；doors=${JSON.stringify((pick.sample ?? []).slice(0, 5))}）`);
          return;
        }
        const door = pick.door;
        summary.observed["0111_candidates"] = { matchedDoor: { doorId: door.doorId, zone: door.zone, zoneName: door.zoneName, lock: door.lock }, internalTargets: pick.targets.length };
        const hit = await findDoorOption(page, [door], ["force", "silent", "lockpick", "key"], { waitMs: 4_500 });
        if (!hit.ok) {
          markRowFailed(testInfo, CASE_ROW, "input", `门无可用开启选项/站位失败（${JSON.stringify(hit.tried).slice(0, 260)}）`);
          return;
        }
        const menuOptions = (hit.model?.options ?? []).map((o) => `${o.id}:${o.text}${o.blocked ? `(blocked:${o.blocked})` : ""}${o.missingTool ? "[missingTool]" : ""}`);
        await shot("111-menu.png", "住宅门菜单（按 E 前）");
        addStep(testInfo, "0111 住宅门菜单", "passed", `门=${door.doorId} zone=${door.zoneName ?? door.zone} 选项=${hit.option.id}(${hit.option.text}) 全部选项=${menuOptions.join("/")}`);
        const actRes = await activateDoorOption(page, door, hit.option.id, { testInfo });
        await shot("111-open.png", "住宅门已打开");
        addStep(testInfo, "0111 住宅门开启", actRes.ok ? "passed" : "failed",
          `选项=${hit.option.id} 方式=${actRes.via} 门 unlocked=${actRes.doorAfter?.unlocked ?? "-"} open=${actRes.doorAfter?.open ?? "-"} stuckOpen=${actRes.doorAfter?.stuckOpen ?? "-"} 事件=${(actRes.events?.opened ?? []).map((e) => e.method).join(",") || "无"}`);
        if (!actRes.ok) recordMismatch(CASE_ROW, `门未打开（unlocked=${actRes.doorAfter?.unlocked}, open=${actRes.doorAfter?.open}, via=${actRes.via}）`);
        if (actRes.ok) markDoorConsumed(door, { row: CASE_ROW, method: hit.option.id });
        const zoneRes = await enterDoorZone(page, door, { testInfo });
        const probe = await probeZoneInteractable(page, door.zone, ["city_container"], { maxTries: 5 });
        await shot("111-inside.png", "住宅室内（容器探测）");
        addStep(testInfo, "0111 进入住宅并核对室内容器", zoneRes.ok && probe.ok ? "passed" : "failed",
          `室内 zone=${zoneRes.zone?.zoneId ?? "无"}${zoneRes.zoneMatched ? "(匹配)" : `(期望 ${door.zone})`} zoneType=${zoneRes.zone?.zoneType ?? "-"} 容器数=${probe.count ?? 0} 探测目标=${probe.target?.id ?? "无"}(${probe.target?.kind ?? "-"}) 菜单=${probe.ok ? (probe.menu?.title || "可打开") : `失败:${probe.tried?.map((t) => `${t.id}:${t.reason}`).join("|") ?? "无"}`}`);
        if (!zoneRes.ok) recordMismatch(CASE_ROW, `未进入住宅室内（${zoneRes.reason ?? "unknown"}）`);
        if (!probe.ok) recordMismatch(CASE_ROW, `住宅室内容器不可交互（count=${probe.count ?? 0}，tried=${JSON.stringify(probe.tried ?? []).slice(0, 200)}）`);
        summary.rows[CASE_ROW] = {
          status: "executed",
          doorId: door.doorId,
          zone: door.zone,
          zoneName: door.zoneName,
          option: { id: hit.option.id, text: hit.option.text },
          via: actRes.via,
          doorAfter: actRes.doorAfter ? { unlocked: actRes.doorAfter.unlocked, open: actRes.doorAfter.open, stuckOpen: actRes.doorAfter.stuckOpen } : null,
          events: actRes.events,
          zoneMatched: zoneRes.zoneMatched,
          zoneState: zoneRes.zone,
          interior: { count: probe.count ?? 0, probeOk: probe.ok, target: probe.target ?? null, menu: probe.menu ?? null, tried: probe.tried },
        };
        saveResult(testInfo);
      });

      // ══ A2 RN-1127-0112 仓库门进入验证 ══
      await test.step("A2 RN-1127-0112 仓库门进入验证", async () => {
        const CASE_ROW = "RN-1127-0112";
        const warehouseMatch = (d) => d.zoneType === "warehouse" || /仓库|货仓|库房|仓储|卸货|储物/i.test(String(d.zoneName ?? ""));
        const pick = await pickDoorWithInterior(page, {
          doorFilter: warehouseMatch,
          doorOpts: {},
          kinds: ["city_safe", "city_cargo", "city_container", "city_display", "city_scatter", "city_pile"],
          minCount: 1,
        });
        if (!pick.ok) {
          markRowFailed(testInfo, CASE_ROW, "state", `无可用仓库类门（${pick.reason ?? "unknown"}；tried=${JSON.stringify((pick.tried ?? []).slice(0, 4)).slice(0, 240)}；doors=${JSON.stringify((pick.sample ?? []).slice(0, 5))}）`);
          return;
        }
        const door = pick.door;
        summary.observed["0112_candidates"] = {
          matchedDoor: { doorId: door.doorId, zone: door.zone, zoneName: door.zoneName, lock: door.lock, breakable: door.breakable },
          internalTargets: pick.targets.length,
          targetKinds: [...new Set(pick.targets.map((t) => t.kind))],
        };
        let keyInfo = { keyId: null, baseline: 0, granted: 0, before: null, after: null };
        const keyId = resolveKeyIdForLock(door.lock);
        if (keyId) {
          const before = await readInvCount(page, keyId);
          const ens = await ensureDoorKey(page, door);
          keyInfo = {
            keyId, baseline: ens.baseline ?? Number(before) ?? 0, granted: ens.granted ?? 0,
            preGrant: Number(before) ?? null, before: Number(ens.after ?? before) ?? null, after: ens.after ?? null, ok: ens.ok, reason: ens.reason ?? null, lock: door.lock,
          };
          summary.gm.push({ action: `ensureDoorKey(${keyId})`, door: door.doorId, lock: door.lock, baseline: keyInfo.baseline, granted: keyInfo.granted });
          if (keyInfo.baseline !== undefined) itemBaselines.push({ itemId: keyId, baseline: keyInfo.baseline });
          if (!ens.ok) {
            markRowFailed(testInfo, CASE_ROW, "inventory", `无法为 ${door.lock} 门准备钥匙（keyId=${keyId}, reason=${ens.reason ?? "unknown"}）`);
            return;
          }
          addStep(testInfo, "0112 准备门钥匙（GM setup）", "passed", `门=${door.doorId} 锁=${door.lock} 钥匙=${keyId} 基线=${keyInfo.baseline} 补发=${keyInfo.granted} 当前=${keyInfo.after}`);
        }
        const optionPreference = keyId ? ["key", "force", "silent", "lockpick"] : ["force", "silent", "lockpick", "key"];
        const hit = await findDoorOption(page, [door], optionPreference, { waitMs: 5_500 });
        if (!hit.ok) {
          markRowFailed(testInfo, CASE_ROW, "input", `仓库类门无可用开启选项/站位失败（${JSON.stringify(hit.tried).slice(0, 260)}）`);
          return;
        }
        const menuOptions = (hit.model?.options ?? []).map((o) => `${o.id}:${o.text}${o.blocked ? `(blocked:${o.blocked})` : ""}${o.missingTool ? "[missingTool]" : ""}`);
        await shot("112-menu.png", "仓库门菜单（按 E 前）");
        addStep(testInfo, "0112 仓库门菜单", "passed", `门=${door.doorId} zone=${door.zoneName ?? door.zone} 选项=${hit.option.id}(${hit.option.text}) 全部选项=${menuOptions.join("/")}`);
        const actRes = await activateDoorOption(page, door, hit.option.id, { testInfo });
        await shot("112-open.png", "仓库门已打开");
        const keyAfter = keyId ? await readInvCount(page, keyId) : null;
        const keyDelta = keyId ? Number(keyAfter) - Number(keyInfo.before ?? keyAfter) : 0;
        addStep(testInfo, "0112 仓库门开启", actRes.ok ? "passed" : "failed",
          `选项=${hit.option.id} 方式=${actRes.via} 门 unlocked=${actRes.doorAfter?.unlocked ?? "-"} open=${actRes.doorAfter?.open ?? "-"} stuckOpen=${actRes.doorAfter?.stuckOpen ?? "-"} 钥匙=${keyId ? `${keyInfo.before}→${keyAfter}` : "不适用"} 事件=${(actRes.events?.opened ?? []).map((e) => e.method).join(",") || "无"}`);        if (!actRes.ok) recordMismatch(CASE_ROW, `仓库门未打开（unlocked=${actRes.doorAfter?.unlocked}, open=${actRes.doorAfter?.open}, via=${actRes.via}）`);
        if (hit.option.id === "key" && keyId && keyDelta !== -1) recordMismatch(CASE_ROW, `钥匙开锁后库存应减少 1（${keyInfo.before}→${keyAfter}）`);
        if (actRes.ok) markDoorConsumed(door, { row: CASE_ROW, method: hit.option.id });
        const zoneRes = await enterDoorZone(page, door, { testInfo });
        const probe = await probeZoneInteractable(page, door.zone, ["city_safe", "city_cargo", "city_container", "city_display", "city_scatter", "city_pile"], { maxTries: 5 });
        await shot("112-inside.png", "仓库室内（货位/容器探测）");
        addStep(testInfo, "0112 进入仓库并核对室内货位/容器", zoneRes.ok && probe.ok ? "passed" : "failed",
          `室内 zone=${zoneRes.zone?.zoneId ?? "无"}${zoneRes.zoneMatched ? "(匹配)" : `(期望 ${door.zone})`} zoneName=${zoneRes.zone?.zoneName ?? "-"} 可交互目标数=${probe.count ?? 0} 探测目标=${probe.target?.id ?? "无"}(${probe.target?.kind ?? "-"}) 菜单=${probe.ok ? (probe.menu?.title || "可打开") : `失败:${probe.tried?.map((t) => `${t.id}:${t.reason}`).join("|") ?? "无"}`}`);
        if (!zoneRes.ok) recordMismatch(CASE_ROW, `未进入仓库室内（${zoneRes.reason ?? "unknown"}）`);
        if (!probe.ok) recordMismatch(CASE_ROW, `仓库室内货位/容器不可交互（count=${probe.count ?? 0}，tried=${JSON.stringify(probe.tried ?? []).slice(0, 200)}）`);
        summary.rows[CASE_ROW] = {
          status: "executed",
          doorId: door.doorId,
          zone: door.zone,
          zoneName: door.zoneName,
          lock: door.lock,
          key: keyId ? { ...keyInfo, afterAction: keyAfter, delta: keyDelta } : null,
          option: { id: hit.option.id, text: hit.option.text },
          via: actRes.via,
          doorAfter: actRes.doorAfter ? { unlocked: actRes.doorAfter.unlocked, open: actRes.doorAfter.open, stuckOpen: actRes.doorAfter.stuckOpen } : null,
          events: actRes.events,
          zoneMatched: zoneRes.zoneMatched,
          zoneState: zoneRes.zone,
          interior: { count: probe.count ?? 0, probeOk: probe.ok, target: probe.target ?? null, menu: probe.menu ?? null, tried: probe.tried },
        };
        summary.limitations.push("仓库类房间门（RoomKey/VipKey）开锁消耗的钥匙由 afterEach GM 按基线归还；已解锁门在 Location 生命周期内持久，registryKey 预算防同 epoch 重复选门");
        saveResult(testInfo);
      });

      // ══ 统一硬断言（只读产品状态/快照；文案与提示只 info） ══
      const row111 = summary.rows["RN-1127-0111"] ?? {};
      const row112 = summary.rows["RN-1127-0112"] ?? {};
      addStep(testInfo, "Z 汇总核对", "passed",
        `0111门=${row111.doorId ?? "无"} unlocked=${row111.doorAfter?.unlocked ?? "未知"} open=${row111.doorAfter?.open ?? "未知"} 室内容器=${row111.interior?.count ?? 0} 探测=${row111.interior?.probeOk === true ? "ok" : "fail"} 0112门=${row112.doorId ?? "无"} unlocked=${row112.doorAfter?.unlocked ?? "未知"} open=${row112.doorAfter?.open ?? "未知"} 室内目标=${row112.interior?.count ?? 0} 探测=${row112.interior?.probeOk === true ? "ok" : "fail"} mismatches=${summary.mismatches.length}`);

      expect(row111.doorAfter?.unlocked ?? false, "0111 住宅门应已解锁").toBe(true); // A1
      expect(row111.doorAfter?.open ?? false, "0111 住宅门应已打开").toBe(true); // A2
      expect(row111.zoneMatched, "0111 应进入住宅室内 zone").toBe(true); // A3
      expect(row111.interior?.count ?? 0, "0111 住宅室内应有可搜刮容器").toBeGreaterThanOrEqual(1); // A4
      expect(row111.interior?.probeOk ?? false, "0111 住宅室内容器产品菜单应可打开").toBe(true); // A5
      expect(row112.doorAfter?.unlocked ?? false, "0112 仓库门应已解锁").toBe(true); // A6
      expect(row112.doorAfter?.open ?? false, "0112 仓库门应已打开").toBe(true); // A7
      expect(row112.zoneMatched, "0112 应进入仓库室内 zone").toBe(true); // A8
      expect(row112.interior?.count ?? 0, "0112 仓库室内应有可交互货位/容器").toBeGreaterThanOrEqual(1); // A9
      expect(row112.interior?.probeOk ?? false, "0112 仓库室内货位/容器产品菜单应可打开").toBe(true); // A10
      if (row112.key?.keyId) expect(row112.key?.delta ?? 0, "0112 钥匙开锁后库存应减少 1").toBe(-1); // A11
      expect(summary.mismatches, "逐项核对差异应为空").toEqual([]); // A12
      expect(unmetRows, "两行均应执行，不得以 skip 充数").toEqual([]); // A13
    } finally {
      await attachSteps(testInfo);
      saveResult(testInfo);
    }
  });
});
