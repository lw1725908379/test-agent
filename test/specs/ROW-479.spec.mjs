/**
 * ROW-479 RN-1127-0104~0106｜用钥匙开锁进入商店 / 用开锁器悄悄开锁进入 / 破门进入商店
 * 一句话目的：红名状态下分别用三扇不同商店门验证三条路径：① 对应钥匙/门禁卡 → 菜单「开锁」可用 → 门解锁打开、key 消耗、进入商店 zone；
 *              ② 携带 2 个开锁器 → 菜单「悄悄开锁 (2)」→ 选中 lockpick 执行 → 出现开锁读条/动作 → 门打开且无警报、开锁器 2→1、进入 zone；
 *              ③ 菜单「破门」可用 → 破门读条 → 门撞开常开（stuckOpen）→ 进入 zone。
 *
 * 设计原则：
 *   - 单 test / 一次前置：initTestEnv(roam, resetStory:false, force:true, ensureOnFoot:true) 归一场景；开门后 enterThroughDoor 重新进入 zone 校验；
 *     会进入红名且不校验 HP → 建红名前 beginGodGuard，finally 先恢复身份再恢复锁血基线。
 *   - 行级独立：三条路径各自选门/前置/markRowFailed(kind)，使用不同门且排除 registry 已消费；末尾 unmetRows 非空统一硬断言判失败，零 skip 落地。
 *   - 状态驱动等待：GM 物品落袋用 gmGiveItemWithClaim/waitInvCount/pollUntil；菜单选项、门动作、门状态、zone 全 pollUntil；固定等待仅动作后结算防抖。
 *   - 硬断言只读产品状态：loc.menuOf options id/text/blocked、readDoor unlocked/open/stuckOpen、开锁器/key 数量前后差、loc.zoneAt(building) zoneId、
 *     maskUp/开锁动作 kind；联机客户端 doorOpened/noise 观察不可靠（ROW-114 经验）仅作 summary/info。
 *   - 资源与归一：每扇开门后 markConsumed(door)（含 key/锁类型）；GM 给 key/开锁器前记录基线，finally gmCleanupItemToBaseline 恢复数量；
 *     force 会累计 wanted 并常开门，summary 记录副作用；无 GM 复位门，耗尽时对应行 state skip。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(roam) ok（失败 → 前置未满足抛错）；spec 内 window.__game.loc.def.id/name 回读硬判(roam/迈阿密，零 skip)；identityBefore 记录；beginGodGuard；
 *            ensureCriminal（真实 T 优先，失败兜底 GM；失败 → 前置未满足抛错）；installDoorObserver（doorOpened/noise 观察，仅 info）
 *      动作：截 00-env.png；读 resource budget 写 summary
 *      断言：场景/身份/观察器就绪
 *      证据：00-env.png
 *      结果：identity=criminal、identityBefore、godGuard 基线、doorObserver
 *   A 组：RN-1127-0104 用钥匙开锁进入商店
 *      前置：pickFreshShopDoor(mode=key)（商店 building zone 的 RoomKey/VipKey 锁门，未消费）；ensureInvAtLeast(keyId,1)（GM 补发可能
 *            pending_inbox 重进 → 重 ensureCriminal；签收未落袋再重试一次同一 GM 前置）；否则 inventory/state skip
 *      动作：standAtDoor → 轮询同门菜单 key 选项 blocked 为空（≤8s）→ 截 479-104-menu.png → selectDoorOptionAndPressE("key")
 *            → observeDoorOutcome ≤12s → 截 479-104-open.png → 读 key 数量 → 成功后 markConsumed → enterAndReadZone → 截 479-104-inside.png
 *      断言：菜单 key 选项存在/文本含「开锁」/blocked 为空（A1–A3）；门 unlocked/open/非 stuckOpen（A4–A6）；key 数量减少 1（A7）；
 *            进入 zone===door.zone（A8）
 *      证据：479-104-menu.png、479-104-open.png、479-104-inside.png
 *      结果：记录门/锁/zone/key 前后/actionKinds/zone/observer
 *   B 组：RN-1127-0105 用开锁器悄悄开锁进入
 *      前置：normalizeInvExact("lockpick",2)（GM setup；可能重进 → 重 ensureCriminal）；pickFreshShopDoor(mode=ordinary)（ordinary 可破商店门）；
 *            否则 inventory/state skip
 *      动作：standAtDoor → 轮询同门菜单含 lockpick 且 blocked 为空（≤8s）→ 截 479-105-menu.png → 记录 lockBefore=2 与 alarm/observer 基线
 *            → selectDoorOptionAndPressE("lockpick")（真实滚轮选中 lockpick，避免默认首项 force）→ observeDoorOutcome（记录 actionKinds/hudAction）→ 截 479-105-open.png
 *            → 读 lockAfter 与 alarm/events → 成功后 markConsumed → enterAndReadZone → 截 479-105-inside.png
 *      断言：lockpick 选项存在/文本含「悄悄开锁」和「2」/blocked 为空（A9–A11）；开锁进度动作出现 unlock（A12）；门 unlocked/open/非 stuckOpen（A13–A15）；
 *            开锁器 2→1（A16–A17）；绑警门才比较全局 alarmPending（免警门 alarmId=null 时该全局倒计时受城市 ambient 影响，不作门级判据）、
 *            无 crash noise 且 opened.method=lockpick（产品 lockpick 不调 triggerSecurityAlarm）（A18）；进入 zone（A19）
 *      证据：479-105-menu.png、479-105-open.png、479-105-inside.png
 *      结果：记录 lock 前后、alarm/events 差值、actionKinds、zone、tried
 *   C 组：RN-1127-0106 破门进入商店
 *      前置：pickFreshShopDoor(mode=ordinary)（排除前两行已用/已消费）；否则 state skip
 *      动作：standAtDoor → 轮询同门菜单含 force 且 blocked 为空（≤8s）→ 截 479-106-menu.png → selectDoorOptionAndPressE("force")
 *            → observeDoorOutcome ≤12s（记录 actionKinds breach）→ 截 479-106-open.png → 成功后 markConsumed → enterAndReadZone → 截 479-106-inside.png
 *      断言：force 选项存在/文本含「破门」/blocked 为空（A20–A22）；动作/门 unlocked/open/stuckOpen=true（A23–A26）；进入 zone（A27）
 *      证据：479-106-menu.png、479-106-open.png、479-106-inside.png
 *      结果：记录门/锁/zone/actionKinds/stuckOpen/observer/wanted 副作用
 *   Z 收尾（finally 必跑）
 *      动作：cleanupInvToBaseline(keyId,keyBaseline) → cleanupInvToBaseline("lockpick",lockBaseline) → restoreIdentity(identityBefore) → restoreGodGuard
 *            → 截 99-restored.png → attach steps/summary → saveResult
 *      断言：截图完整性、A1–A27、多行守卫 unmetRows===[]（硬断言判失败，禁止 skip 落地）
 *      证据：99-restored.png、result.json
 *
 * 前置 / 零 skip 条件（前置不满足记 failed 步骤并抛错；行级缺口由末尾 expect(unmetRows).toEqual([]) 硬断言判失败）：
 *   - scene：initTestEnv(roam) 失败 / loc.def.id/name 回读不匹配（场景门禁由产品状态回读硬判，不再 skip）；enterThroughDoor 无法进入建筑内部（state：door/zone 站位/几何不满足，tried 记录）
 *   - state：ensureCriminal 失败；无可用商店门（候选为空/全部已消费）；菜单模型为空/目标选项缺失（key/option 前置不满足）
 *   - inventory：GM 给 key/开锁器未落袋或开锁器无法归一到 2（inventory：inv.key/lockpick 不满足）
 *   - input：standAtDoor 全部候选失败；selectWorldActionByState 无法选中目标选项；按 E 门禁失败
 *
 * 资源预算：一次性门资源按 registryKey(page,"door",doorId) 登记：每行成功后 markConsumed，后续/下一轮跳过；无 fresh 候选 → state skip（文案带预算/tried）。
 *           GM 物品（key 门禁卡/开锁器）记录基线，finally gmCleanupItemToBaseline 恢复数量；force 的 wanted/常开门副作用写 summary。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、479-104-menu.png、479-104-open.png、479-104-inside.png、479-105-menu.png、479-105-open.png、479-105-inside.png、
 *   479-106-menu.png、479-106-open.png、479-106-inside.png、99-restored.png
 *
 * 断言顺序：边执行边截图/落盘 → finally 收尾 → unmetRows 非空由末尾硬断言判失败（零 skip 落地） → 截图完整性（缺失/过小 = []）→
 *           A1–A8（104 key）→ A9–A19（105 lockpick）→ A20–A27（106 force）→ 多行守卫 unmetRows===[]。
 * 预期耗时：120–240 秒（init/身份 30–60s + 3 行每行 20–40s + GM 物品落袋/回收 + 清理/截图 10–20s；test.setTimeout 480s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
// [零 skip] 场景门禁改为 spec 内 window.__game.loc.def.id/name 回读硬判；不再经 flows/stand.mjs#ensureScene 的间接 skip 出口。
import { pollUntil } from "../flows/poll.mjs";
import { ensureCriminal, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { readDoor, standAtDoor, installDoorObserver, readDoorEvents } from "../flows/door.mjs";
import { gmReadInvCount } from "../flows/gm.mjs";
import { readResourceBudget, registryKey, markConsumed } from "../flows/resource-budget.mjs";
import {
  pickFreshShopDoor, readDoorMenuState, selectDoorOptionAndPressE, observeDoorOutcome,
  normalizeInvExact, ensureInvAtLeast, cleanupInvToBaseline, enterAndReadZone, readAlarmBudget,
} from "../flows/b00-dev-b00-09.mjs";

import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";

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
const CASE_ID = "ROW-479";
const ROW_KEY = "RN-1127-0104";
const ROW_PICK = "RN-1127-0105";
const ROW_FORCE = "RN-1127-0106";
const SCENE_ID = "roam";
const SCENE_NAME = "迈阿密";

const steps = [];
const shots = [];
const unmetRows = [];
const summary = {
  wi: "DEV-B00-09", scene: SCENE_ID, rows: {}, gm: [], doors: {}, observer: null, budget: null, cleanup: null,
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0104~0106｜用钥匙开锁进入商店 / 用开锁器悄悄开锁进入 / 破门进入商店",
      module: "搜刮与收益",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
      summary,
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
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 2; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(250);
  }
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  shots.push({ name, label, path: file, size });
  await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return file;
};
const markRowFailed = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "failed", kind, reason };
  unmetRows.push({ id, kind, reason });
  addStep(testInfo, id, "failed", `前置未满足(${kind}): ${reason}`);
};
const executeRow = (testInfo, id, message, data) => {
  summary.rows[id] = { status: "executed", ...data };
  addStep(testInfo, id, "passed", message);
};
const ensureStillCriminal = async (page) => {
  const st = await readMaskState(page);
  if (st?.identity === "criminal") return { ok: true, already: true, state: st };
  const crim = await ensureCriminal(page, { preferReal: false, timeoutMs: 15_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
  return { ok: crim?.ok === true, already: false, state: crim?.state ?? (await readMaskState(page)), method: crim?.method ?? null, reason: crim?.reason ?? null };
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-479｜商店门锁三路径进入", () => {
  test("RN-1127-0104~0106｜用钥匙开锁进入商店 / 用开锁器悄悄开锁进入 / 破门进入商店", async ({ game }, testInfo) => {
    test.setTimeout(480_000);
    const { page } = game;
    saveResult(testInfo);

    let identityBefore = null;
    let godGuard = null;
    let obs = null;
    const usedDoorIds = [];
    const markDoorConsumed = async (door, rowId, extra = {}) => {
      if (!door) return null;
      const regKey = door.regKey ?? (await registryKey(page, "door", door.doorId));
      if (regKey) {
        markConsumed(regKey, {
          doorId: door.doorId, lock: door.lock, zone: door.zone, row: rowId,
          ...extra, run: process.env.RN_RUN_ID ?? null,
        });
      }
      return regKey;
    };

    // key row
    let keyDoor = null;
    let keyEnsure = null;
    let keyBaseline = null;
    let keyMenu = null;
    let keyOpt = null;
    let keyBefore = null;
    let keyAfter = null;
    let keyOutcome = null;
    let keyEnter = null;
    // lockpick row
    let lockBaseline = null;
    let lockNorm = null;
    let pickDoor = null;
    let pickMenu = null;
    let pickOpt = null;
    let lockBefore = null;
    let lockAfter = null;
    let pickOutcome = null;
    let pickEnter = null;
    let pickAlarmBefore = null;
    let pickAlarmAfter = null;
    let pickNoiseBefore = 0;
    let pickEventsAfter = null;
    let pickNoAlarm = false;
    // force row
    let forceDoor = null;
    let forceMenu = null;
    let forceOpt = null;
    let forceBefore = null;
    let forceOutcome = null;
    let forceEnter = null;
    let forceAlarmBefore = null;
    let forceAlarmAfter = null;
    let forceEvents = null;

    try {
      await test.step("S0 场景、红名与门观察器前置", async () => {
        const init = await initTestEnv(page, SCENE_ID, {
          resetStory: false, force: true, ensureOnFoot: true, testInfo, why: CASE_ID,
        });
        if (!init.ok) {
          addStep(testInfo, "S0 场景与身份前置", "failed", `initTestEnv(${SCENE_ID}) 失败：${init.reason ?? "unknown"}`);
          throw new Error( `前置未满足： 场景初始化失败（scene：initTestEnv(${SCENE_ID}) ${init.reason ?? "unknown"}）`);
        }
        if (!(await page.evaluate((want) => { const d = window.__game?.loc?.def; return Boolean(d && (!want.id || d.id === want.id) && (!want.name || String(d.name ?? "").includes(want.name))); }, { id: SCENE_ID, name: SCENE_NAME }).catch(() => false))) { addStep(testInfo, "S0 场景回读硬判", "failed", `当前不在目标场景（${SCENE_ID}/${SCENE_NAME}），不再 skip`); throw new Error(`前置未满足: 当前不在目标场景（${SCENE_ID}/${SCENE_NAME}），不再 skip；场景门禁由产品状态回读硬判`); }
        identityBefore = (await readMaskState(page))?.identity ?? "civilian";
        summary.identityBefore = identityBefore;
        godGuard = await beginGodGuard(page, { why: CASE_ID });
        testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
        const crim = await ensureCriminal(page);
        if (!crim.ok) {
          addStep(testInfo, "S0 红名前置", "failed", `identity 无法建立红名（${crim.reason ?? crim.method}）`);
          throw new Error( `前置未满足： identity 无法建立红名（state：identity 无法建立 criminal）`);
        }
        summary.gm.push({ action: "ensureCriminal", ok: true, method: crim.method, identityBefore });
        obs = await installDoorObserver(page);
        summary.observer = { installed: obs.installed === true, noisePatched: obs.noisePatched === true, reason: obs.reason ?? null };
        summary.budget = await readResourceBudget(page);
        await shot(page, testInfo, "00-env.png", "场景与红名就绪");
        addStep(testInfo, "S0 场景、红名与门观察器前置", "passed",
          `场景=${SCENE_ID}（${SCENE_NAME}）身份=criminal 建立方式=${crim.method} 原身份=${identityBefore} 预算=${JSON.stringify(summary.budget)}`);
      });

      await test.step("A 组：用钥匙开锁进入商店（RN-1127-0104）", async () => {
        const crim = await ensureStillCriminal(page);
        if (!crim.ok) { markRowFailed(testInfo, ROW_KEY, "state", `identity 无法维持 criminal（state：identity=${crim.state?.identity ?? "无"}）`); return; }
        const picked = await pickFreshShopDoor(page, { mode: "key", excludeIds: usedDoorIds });
        summary.doors.keyPick = { ok: picked.ok, reason: picked.reason ?? null, tried: picked.tried, candidates: picked.candidates ?? 0 };
        if (!picked.ok) { markRowFailed(testInfo, ROW_KEY, "state", `无可用的 keyed 商店门（state：door/门 前置未满足，reason=${picked.reason} tried=${JSON.stringify(picked.tried).slice(0, 300)}）`); return; }
        keyDoor = picked.door;
        usedDoorIds.push(keyDoor.doorId);
        keyEnsure = await ensureInvAtLeast(page, keyDoor.keyId, 1);
        keyBaseline = keyEnsure.baseline;
        if (!keyEnsure.ok && /not-claimed|not-landed|action_rejected|20011/.test(String(keyEnsure.reason ?? ""))) {
          const claimRetry = await ensureInvAtLeast(page, keyDoor.keyId, 1);
          summary.gm.push({ action: `ensureInvAtLeast(${keyDoor.keyId},1)#retry`, ok: claimRetry.ok === true, phase: claimRetry.phase ?? null, reason: claimRetry.reason ?? null });
          keyEnsure = { ...claimRetry, baseline: keyBaseline };
        }
        summary.gm.push({ action: `ensureInvAtLeast(${keyDoor.keyId},1)`, ok: keyEnsure.ok === true, baseline: keyBaseline, current: keyEnsure.current, phase: keyEnsure.phase ?? null });
        if (!keyEnsure.ok) { markRowFailed(testInfo, ROW_KEY, "inventory", `GM 补发对应钥匙失败（inventory：inv.${keyDoor.keyId} baseline=${keyBaseline} current=${keyEnsure.current} reason=${keyEnsure.reason ?? "unknown"}）`); return; }
        if (keyEnsure.phase && keyEnsure.phase !== "direct") {
          const again = await ensureStillCriminal(page);
          if (!again.ok) { markRowFailed(testInfo, ROW_KEY, "state", `签收重进后 identity 未回到 criminal（state：identity=${again.state?.identity ?? "无"}）`); return; }
        }
        const stand = await standAtDoor(page, keyDoor.interId);
        if (!stand.ok) { markRowFailed(testInfo, ROW_KEY, "input", `站位未就绪（input：站到门/站位/menu 未满足，door=${keyDoor.doorId} reason=${stand.reason}）`); return; }
        const menuWait = await pollUntil(
          () => readDoorMenuState(page, keyDoor.interId),
          (m) => Boolean(m?.ok && m.options.some((o) => o.id === "key" && o.blocked == null)),
          { timeoutMs: 8_000, pollMs: 150, label: "key-menu-ready" },
        );
        keyMenu = menuWait.last ?? (await readDoorMenuState(page, keyDoor.interId));
        keyOpt = keyMenu.options.find((o) => o.id === "key") ?? null;
        keyBefore = Number(keyEnsure.current ?? (await gmReadInvCount(page, keyDoor.keyId)) ?? 0);
        await shot(page, testInfo, "479-104-menu.png", "商店门菜单：开锁（key）可用");
        if (!keyOpt) {
          executeRow(testInfo, ROW_KEY, `门=${keyDoor.doorId} 菜单缺 key 选项（options=${JSON.stringify(keyMenu.options)}）`, { door: keyDoor.doorId, menu: keyMenu.options });
          return;
        }
        const actKey = await selectDoorOptionAndPressE(page, keyDoor.interId, "key", { test, testInfo, reason: "ROW-479-104-key-open" });
        if (!actKey.ok) { markRowFailed(testInfo, ROW_KEY, "input", `选择/执行 key 选项失败（input：menu/滚轮/按键未响应，stage=${actKey.stage} reason=${actKey.reason}）`); return; }
        keyOutcome = await observeDoorOutcome(page, keyDoor.doorId, { timeoutMs: 12_000, pollMs: 120 });
        await shot(page, testInfo, "479-104-open.png", "钥匙开锁后门已打开");
        keyAfter = Number(await gmReadInvCount(page, keyDoor.keyId));
        if (keyOutcome.ok) await markDoorConsumed(keyDoor, ROW_KEY, { keyId: keyDoor.keyId, keyBefore, keyAfter });
        const enter = await enterAndReadZone(page, keyDoor);
        keyEnter = enter;
        await shot(page, testInfo, "479-104-inside.png", "钥匙开锁后进入商店内部");
        if (!enter.ok) { markRowFailed(testInfo, ROW_KEY, "state", `无法穿过门进入商店内部（state：door/zone 站位未满足，reason=${enter.reason ?? "zone-mismatch"} zone=${enter.zone?.zoneId ?? "无"} doorZone=${keyDoor.zone}）`); return; }
        executeRow(testInfo, ROW_KEY,
          `门=${keyDoor.doorId} 锁=${keyDoor.lock} 店=${keyDoor.zoneName} 选项=${keyOpt.text}（blocked=${keyOpt.blocked ?? "无"}） 钥匙=${keyDoor.keyId} ${keyBefore}→${keyAfter} 门 unlocked=${keyOutcome.door?.unlocked} open=${keyOutcome.door?.open} stuckOpen=${keyOutcome.door?.stuckOpen} 动作=${JSON.stringify(keyOutcome.actionKinds)} 进入区=${enter.zone?.zoneId}`,
          { door: keyDoor, menuOption: keyOpt, keyBefore, keyAfter, doorAfter: keyOutcome.door, actionKinds: keyOutcome.actionKinds, zone: enter.zone });
      });

      await test.step("B 组：用开锁器悄悄开锁进入（RN-1127-0105）", async () => {
        const crim = await ensureStillCriminal(page);
        if (!crim.ok) { markRowFailed(testInfo, ROW_PICK, "state", `identity 无法维持 criminal（state：identity=${crim.state?.identity ?? "无"}）`); return; }
        lockNorm = await normalizeInvExact(page, "lockpick", 2);
        lockBaseline = lockNorm.baseline;
        summary.gm.push({ action: "normalizeInvExact(lockpick,2)", ok: lockNorm.ok === true, baseline: lockBaseline, current: lockNorm.current, phase: lockNorm.phase ?? null, reason: lockNorm.reason ?? null });
        if (!lockNorm.ok) { markRowFailed(testInfo, ROW_PICK, "inventory", `开锁器无法归一到 2（inventory：inv.lockpick baseline=${lockBaseline} current=${lockNorm.current} reason=${lockNorm.reason ?? "unknown"}）`); return; }
        if (lockNorm.phase && lockNorm.phase !== "direct" && lockNorm.phase !== "already") {
          const again = await ensureStillCriminal(page);
          if (!again.ok) { markRowFailed(testInfo, ROW_PICK, "state", `签收重进后 identity 未回到 criminal（state：identity=${again.state?.identity ?? "无"}）`); return; }
        }
        const picked = await pickFreshShopDoor(page, { mode: "ordinary", excludeIds: usedDoorIds });
        summary.doors.pickPick = { ok: picked.ok, reason: picked.reason ?? null, tried: picked.tried, candidates: picked.candidates ?? 0 };
        if (!picked.ok) { markRowFailed(testInfo, ROW_PICK, "state", `无可用的 ordinary 可破商店门（state：door/门 前置未满足，reason=${picked.reason} tried=${JSON.stringify(picked.tried).slice(0, 300)}）`); return; }
        pickDoor = picked.door;
        usedDoorIds.push(pickDoor.doorId);
        const stand = await standAtDoor(page, pickDoor.interId);
        if (!stand.ok) { markRowFailed(testInfo, ROW_PICK, "input", `站位未就绪（input：站到门/站位/menu 未满足，door=${pickDoor.doorId} reason=${stand.reason}）`); return; }
        const menuWait = await pollUntil(
          () => readDoorMenuState(page, pickDoor.interId),
          (m) => Boolean(m?.ok && m.options.some((o) => o.id === "lockpick" && o.blocked == null)),
          { timeoutMs: 8_000, pollMs: 150, label: "lockpick-menu-ready" },
        );
        pickMenu = menuWait.last ?? (await readDoorMenuState(page, pickDoor.interId));
        pickOpt = pickMenu.options.find((o) => o.id === "lockpick") ?? null;
        lockBefore = Number(await gmReadInvCount(page, "lockpick"));
        pickAlarmBefore = await readAlarmBudget(page);
        const ev0 = await readDoorEvents(page);
        pickNoiseBefore = Number(ev0?.noiseCount ?? 0);
        await shot(page, testInfo, "479-105-menu.png", "商店门菜单：悄悄开锁 (2)");
        if (!pickOpt) {
          executeRow(testInfo, ROW_PICK, `门=${pickDoor.doorId} 菜单缺 lockpick 选项（options=${JSON.stringify(pickMenu.options)}）`, { door: pickDoor.doorId, menu: pickMenu.options });
          return;
        }
        const actPick = await selectDoorOptionAndPressE(page, pickDoor.interId, "lockpick", { test, testInfo, reason: "ROW-479-105-lockpick-open" });
        if (!actPick.ok) { markRowFailed(testInfo, ROW_PICK, "input", `选择/执行 lockpick 选项失败（input：menu/滚轮/按键未响应，stage=${actPick.stage} reason=${actPick.reason}）`); return; }
        pickOutcome = await observeDoorOutcome(page, pickDoor.doorId, { timeoutMs: 12_000, pollMs: 120 });
        await shot(page, testInfo, "479-105-open.png", "悄悄开锁后门已打开");
        lockAfter = Number(await gmReadInvCount(page, "lockpick"));
        pickAlarmAfter = await readAlarmBudget(page);
        pickEventsAfter = await readDoorEvents(page);
        if (pickOutcome.ok) await markDoorConsumed(pickDoor, ROW_PICK, { lockBefore, lockAfter });
        const noiseAfter = (pickEventsAfter?.noise ?? []).slice(pickNoiseBefore);
        const openedAfter = (pickEventsAfter?.opened ?? []).filter((o) => o.doorId === pickDoor.doorId);
        pickNoAlarm = Boolean(
          (!pickDoor.alarmId || Number(pickAlarmAfter?.alarmPending ?? 0) <= Number(pickAlarmBefore?.alarmPending ?? 0))
          && !noiseAfter.some((n) => n.kind === "crash")
          && openedAfter.every((o) => o.method === "lockpick"),
        );
        const enter = await enterAndReadZone(page, pickDoor);
        pickEnter = enter;
        await shot(page, testInfo, "479-105-inside.png", "悄悄开锁后进入商店内部");
        if (!enter.ok) { markRowFailed(testInfo, ROW_PICK, "state", `无法穿过门进入商店内部（state：door/zone 站位未满足，reason=${enter.reason ?? "zone-mismatch"} zone=${enter.zone?.zoneId ?? "无"} doorZone=${pickDoor.zone}）`); return; }
        executeRow(testInfo, ROW_PICK,
          `门=${pickDoor.doorId} 锁=${pickDoor.lock} 店=${pickDoor.zoneName} 选项=${pickOpt.text}（blocked=${pickOpt.blocked ?? "无"}） 开锁器=${lockBefore}→${lockAfter} 门 unlocked=${pickOutcome.door?.unlocked} open=${pickOutcome.door?.open} stuckOpen=${pickOutcome.door?.stuckOpen} 动作=${JSON.stringify(pickOutcome.actionKinds)} 无警报=${pickNoAlarm ? "是" : "否"} 进入区=${enter.zone?.zoneId}`,
          { door: pickDoor, menuOption: pickOpt, lockBefore, lockAfter, doorAfter: pickOutcome.door, actionKinds: pickOutcome.actionKinds, noAlarm: pickNoAlarm, alarmBefore: pickAlarmBefore, alarmAfter: pickAlarmAfter, eventsNoiseTail: noiseAfter, zone: enter.zone });
      });

      await test.step("C 组：破门进入商店（RN-1127-0106）", async () => {
        const crim = await ensureStillCriminal(page);
        if (!crim.ok) { markRowFailed(testInfo, ROW_FORCE, "state", `identity 无法维持 criminal（state：identity=${crim.state?.identity ?? "无"}）`); return; }
        const picked = await pickFreshShopDoor(page, { mode: "ordinary", excludeIds: usedDoorIds });
        summary.doors.forcePick = { ok: picked.ok, reason: picked.reason ?? null, tried: picked.tried, candidates: picked.candidates ?? 0 };
        if (!picked.ok) { markRowFailed(testInfo, ROW_FORCE, "state", `无可用的 ordinary 可破商店门（state：door/门 前置未满足，reason=${picked.reason} tried=${JSON.stringify(picked.tried).slice(0, 300)}）`); return; }
        forceDoor = picked.door;
        usedDoorIds.push(forceDoor.doorId);
        const stand = await standAtDoor(page, forceDoor.interId);
        if (!stand.ok) { markRowFailed(testInfo, ROW_FORCE, "input", `站位未就绪（input：站到门/站位/menu 未满足，door=${forceDoor.doorId} reason=${stand.reason}）`); return; }
        const menuWait = await pollUntil(
          () => readDoorMenuState(page, forceDoor.interId),
          (m) => Boolean(m?.ok && m.options.some((o) => o.id === "force" && o.blocked == null)),
          { timeoutMs: 8_000, pollMs: 150, label: "force-menu-ready" },
        );
        forceMenu = menuWait.last ?? (await readDoorMenuState(page, forceDoor.interId));
        forceOpt = forceMenu.options.find((o) => o.id === "force") ?? null;
        forceBefore = await readDoor(page, forceDoor.doorId);
        forceAlarmBefore = await readAlarmBudget(page);
        await shot(page, testInfo, "479-106-menu.png", "商店门菜单：破门可用");
        if (!forceOpt) {
          executeRow(testInfo, ROW_FORCE, `门=${forceDoor.doorId} 菜单缺 force 选项（options=${JSON.stringify(forceMenu.options)}）`, { door: forceDoor.doorId, menu: forceMenu.options });
          return;
        }
        const actForce = await selectDoorOptionAndPressE(page, forceDoor.interId, "force", { test, testInfo, reason: "ROW-479-106-force-open" });
        if (!actForce.ok) { markRowFailed(testInfo, ROW_FORCE, "input", `选择/执行 force 选项失败（input：menu/滚轮/按键未响应，stage=${actForce.stage} reason=${actForce.reason}）`); return; }
        forceOutcome = await observeDoorOutcome(page, forceDoor.doorId, { timeoutMs: 12_000, pollMs: 120 });
        await shot(page, testInfo, "479-106-open.png", "破门后门被撞开常开");
        forceAlarmAfter = await readAlarmBudget(page);
        forceEvents = await readDoorEvents(page);
        if (forceOutcome.ok) await markDoorConsumed(forceDoor, ROW_FORCE, { force: true });
        const enter = await enterAndReadZone(page, forceDoor);
        forceEnter = enter;
        await shot(page, testInfo, "479-106-inside.png", "破门后进入商店内部");
        if (!enter.ok) { markRowFailed(testInfo, ROW_FORCE, "state", `无法穿过门进入商店内部（state：door/zone 站位未满足，reason=${enter.reason ?? "zone-mismatch"} zone=${enter.zone?.zoneId ?? "无"} doorZone=${forceDoor.zone}）`); return; }
        executeRow(testInfo, ROW_FORCE,
          `门=${forceDoor.doorId} 锁=${forceDoor.lock} 店=${forceDoor.zoneName} 选项=${forceOpt.text}（blocked=${forceOpt.blocked ?? "无"}） 门 unlocked=${forceOutcome.door?.unlocked} open=${forceOutcome.door?.open} stuckOpen=${forceOutcome.door?.stuckOpen} 动作=${JSON.stringify(forceOutcome.actionKinds)} 进入区=${enter.zone?.zoneId}`,
          { door: forceDoor, menuOption: forceOpt, doorBefore: forceBefore, doorAfter: forceOutcome.door, actionKinds: forceOutcome.actionKinds, alarmBefore: forceAlarmBefore, alarmAfter: forceAlarmAfter, observerEvents: forceEvents, zone: enter.zone });
      });
    } finally {
      try {
        if (keyDoor?.keyId && Number.isFinite(Number(keyBaseline)) && Number(keyBaseline) >= 0) {
          summary.cleanup = summary.cleanup || {};
          summary.cleanup.key = await cleanupInvToBaseline(page, keyDoor.keyId, keyBaseline);
        }
        if (lockBaseline !== null && lockBaseline !== undefined && Number.isFinite(Number(lockBaseline)) && Number(lockBaseline) >= 0) {
          summary.cleanup = summary.cleanup || {};
          summary.cleanup.lockpick = await cleanupInvToBaseline(page, "lockpick", lockBaseline);
        }
        if (identityBefore) {
          const restored = await restoreIdentity(page, identityBefore).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 120) }));
          summary.identityRestore = restored;
        }
        if (godGuard) {
          const g = await restoreGodGuard(page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${g.before} after=${g.after} ok=${g.ok} method=${g.action}${g.reason ? ` reason=${g.reason}` : ""}` });
          summary.godGuardRestore = g;
          godGuard = null;
        }
        if (!page.isClosed()) await shot(page, testInfo, "99-restored.png", "收尾恢复身份/物品/锁血").catch((err) => log("收尾截图失败", String(err?.message ?? err)));
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (unmetRows.length) {
      // [全 skip 零容忍] 移除 跳过用例 落地：行级缺口由末尾 expect(unmetRows).toEqual([]) 硬断言判失败
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]);

    // A 组（RN-1127-0104）：钥匙开锁进入商店
    expect(keyOpt?.id, `商店门菜单应有 key 选项（options=${JSON.stringify(keyMenu?.options ?? [])}）`).toBe("key"); // A1
    expect(String(keyOpt?.text ?? ""), `key 选项文本应含「开锁」（实际=${keyOpt?.text ?? "无"}）`).toContain("开锁"); // A2
    expect(keyOpt?.blocked ?? null, `key 选项应可用（blocked 为空，实际=${keyOpt?.blocked ?? "无"}）`).toBeNull(); // A3
    expect(keyOutcome?.door?.unlocked, `钥匙开锁后门应解锁（door=${JSON.stringify(keyOutcome?.door ?? null)} action=${JSON.stringify(keyOutcome?.actionKinds ?? [])}）`).toBe(true); // A4
    expect(keyOutcome?.door?.open, "钥匙开锁后门应打开").toBe(true); // A5
    expect(keyOutcome?.door?.stuckOpen ?? false, "key 路径不应 stuckOpen（破门才常开）").toBe(false); // A6
    expect(keyBefore - keyAfter, `key 路径应消耗 1 把对应钥匙（before=${keyBefore} after=${keyAfter} keyId=${keyDoor?.keyId}）`).toBe(1); // A7
    expect(keyEnter?.zone?.zoneId ?? null, `应进入商店 building zone（door.zone=${keyDoor?.zone} zone=${keyEnter?.zone?.zoneId ?? "无"}）`).toBe(keyDoor?.zone ?? null); // A8

    // B 组（RN-1127-0105）：开锁器悄悄开锁进入
    expect(pickOpt?.id, `商店门菜单应有 lockpick 选项（options=${JSON.stringify(pickMenu?.options ?? [])}）`).toBe("lockpick"); // A9
    expect(String(pickOpt?.text ?? ""), `lockpick 选项文本应含「悄悄开锁」（实际=${pickOpt?.text ?? "无"}）`).toContain("悄悄开锁"); // A10
    expect(String(pickOpt?.text ?? ""), `lockpick 选项文本应显示开锁器数量 2（实际=${pickOpt?.text ?? "无"}）`).toContain("2"); // A11
    expect(pickOpt?.blocked ?? null, `lockpick 选项应可用（blocked 为空，实际=${pickOpt?.blocked ?? "无"}）`).toBeNull(); // A12
    expect(pickOutcome?.actionSeen === true && (pickOutcome?.actionKinds ?? []).includes("unlock"), `悄悄开锁应出现开锁进度/动作（actionKinds=${JSON.stringify(pickOutcome?.actionKinds ?? [])} actionSeen=${pickOutcome?.actionSeen}）`).toBe(true); // A13
    expect(pickOutcome?.door?.unlocked, `悄悄开锁后门应解锁（door=${JSON.stringify(pickOutcome?.door ?? null)}）`).toBe(true); // A14
    expect(pickOutcome?.door?.open, "悄悄开锁后门应打开").toBe(true); // A15
    expect(pickOutcome?.door?.stuckOpen ?? false, "lockpick 路径不应 stuckOpen（破门才常开）").toBe(false); // A16
    expect(lockBefore, "悄悄开锁前开锁器数量应归一为 2").toBe(2); // A17
    expect(lockBefore - lockAfter, `悄悄开锁应消耗 1 个开锁器（before=${lockBefore} after=${lockAfter}）`).toBe(1); // A18
    expect(pickNoAlarm, `悄悄开锁不应触发警报/巨响（alarmBefore=${JSON.stringify(pickAlarmBefore)} alarmAfter=${JSON.stringify(pickAlarmAfter)} noise=${JSON.stringify(pickEventsAfter?.noise ?? [])}）`).toBe(true); // A19
    expect(pickEnter?.zone?.zoneId ?? null, `应进入商店 building zone（door.zone=${pickDoor?.zone} zone=${pickEnter?.zone?.zoneId ?? "无"}）`).toBe(pickDoor?.zone ?? null); // A20

    // C 组（RN-1127-0106）：破门进入商店
    expect(forceOpt?.id, `商店门菜单应有 force 选项（options=${JSON.stringify(forceMenu?.options ?? [])}）`).toBe("force"); // A21
    expect(String(forceOpt?.text ?? ""), `force 选项文本应含「破门」（实际=${forceOpt?.text ?? "无"}）`).toContain("破门"); // A22
    expect(forceOpt?.blocked ?? null, `force 选项应可用（blocked 为空，实际=${forceOpt?.blocked ?? "无"}）`).toBeNull(); // A23
    expect(forceOutcome?.door?.unlocked, `破门后门应解锁（door=${JSON.stringify(forceOutcome?.door ?? null)} actionKinds=${JSON.stringify(forceOutcome?.actionKinds ?? [])}）`).toBe(true); // A24
    expect(forceOutcome?.door?.open, "破门后门应打开").toBe(true); // A25
    expect(forceOutcome?.door?.stuckOpen, `破门后门应出现破坏表现 stuckOpen=true（door=${JSON.stringify(forceOutcome?.door ?? null)}）`).toBe(true); // A26
    expect(forceEnter?.zone?.zoneId ?? null, `应进入商店 building zone（door.zone=${forceDoor?.zone} zone=${forceEnter?.zone?.zoneId ?? "无"}）`).toBe(forceDoor?.zone ?? null); // A27
    expect(unmetRows, "三行业务均应执行（多行 spec 不允许跳过行冒充通过）").toEqual([]); // 多行守卫
  });
});
