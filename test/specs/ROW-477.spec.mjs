/**
 * ROW-477 RN-1127-0097/0099/0101｜装备中剩余0.2秒时尝试开火 / 移动、中断或连按 T/X 时记录切换结果 / 警局范围内戴面具被允许
 * 一句话目的：在市政城内验证 maskUp 读条末段（约 0.2s 剩余）点击鼠标左键不开火且不扣弹、身份完成后才变 criminal；
 *              再记录 maskUp 期间移动/连按 T/X 的实际结果（不提前获得红名权限、物品守恒）；最后验证警局范围内按 T
 *              不再被拦截（无「请离开警局后再戴面具」提示）并正常完成 maskUp 转 criminal。
 *
 * 设计原则：
 *   - 单 test / 一次前置：initTestEnv(roam, resetStory:false, force:true, ensureOnFoot:true) 归一场景；行间 ensureCivilian 复位身份；
 *     角色会经 maskUp 进入红名且不校验 HP/护甲/受击/倒地/死亡 → 建红名前 beginGodGuard，finally 先恢复身份再恢复锁血基线。
 *   - 行级独立：RN-1127-0097/0099/0101 各自前置判断与 markRowFailed(kind)；不满足只 skip 该行，末尾 unmetRows 非空统一 前置未满足 skip。
 *   - 等待产品状态驱动：maskUp 进入/结束（waitMaskUp/waitActionGone）、剩余 0.2s 窗口（pollUntil 20ms 读 dur-t）、警局拦截 toast、
 *     身份/武器状态全部状态轮询；指针锁 acquirePointerLock（未锁时首击只请求锁不开火）。
 *   - 硬断言只读产品权威状态：action.kind/identity/masked、lastShotT、武器槽 ammo、背包件数守恒、loc.zoneAt(building).type/name、toast 是否含警局拦截提示；
 *     label/提示原文/越肩翻转/移动位移只记 summary/info。
 *   - GM 仅 setup/清理：identity（ensureCivilian/restoreIdentity）、锁血 god-guard、为可观测弹药不改身份地准备武器槽（gmEquipWeapon 后立刻 GM 切回 civilian；
 *     仅本次新发武器由 gmRemoveWeapon 回收，弹药差由 gmCleanupItemToBaseline 按基线恢复）；不修改任何业务进度/不取物。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(roam) ok（失败 → scene skip）；ensureScene(roam/迈阿密)；identityBefore 记录；beginGodGuard；
 *            ensureCivilian（失败 → state skip）；prepareOpenSpot（开阔点，失败 → input skip）
 *      动作：截 00-env.png；记录默认键位/初始状态
 *      断言：场景/身份/开阔点就绪
 *      证据：00-env.png
 *      结果：identity=civilian、godGuard 基线、identityBefore
 *   A 组：RN-1127-0097 装备中剩余约 0.2 秒时尝试开火
 *      前置：prepareCivilianWeaponBaseline（无武器 → GM equipWeapon → GM 切回 civilian；已有有效武器则复用；失败 → inventory/state skip）
 *            → acquirePointerLock（失败 → input skip）
 *      动作：记录 ammoBefore/lastShotTBefore → 按 T（act aliveProbe:false allowPromptMenu:true）→ waitMaskUpNearEnd（dur-t ∈ [0.05,0.35]s，
 *            先截 477-097-maskup.png（动作刚进入，避免截图耗时挤掉末段窗口）→ waitMaskUpNearEnd（dur-t ∈ [0.05,0.35]s，
 *            只按 action.dur-t 落在窗口判定，点击时 identity/masked 由硬断言核对；超时 → input skip 并等动作结束）→ 鼠标左键短按 40ms 尝试开火
 *            → 立即读状态/战斗状态 → 截 477-097-after-fire.png → waitActionGone ≤10s → 截 477-097-done.png
 *      断言：点击时 action.kind=maskUp（A1）且 identity=civilian（A2）且指针锁已持有（A3）；点击后 lastShotT 不变（A4）、
 *            完成后仍不变（A5）；武器槽 ammo 不减少（A6）；完成后 identity=criminal（A7）、masked=true（A8）、action=null（A9）
 *      证据：477-097-maskup.png、477-097-after-fire.png、477-097-done.png
 *      结果：记录剩余时间、ammo/lastShotT 前后、maskUp/完成状态、pointerLock
 *   B 组：RN-1127-0099 移动、中断或连按 T/X 时记录切换结果（YC）
 *      前置：ensureCivilian + prepareOpenSpot；记录 bag counts 基线
 *      动作：按 T → waitMaskUp（失败 → input skip）→ probeMaskUpInputs（W 300ms、连按 T、按 X；逐步采样 identity/masked/action/toast/shoulder/位置）
 *            → 截 477-099-maskup-inputs.png → waitActionGone ≤10s → 读最终状态与 bag counts → 截 477-099-done.png
 *      断言：期间采样含 action.kind=maskUp（A10）；重复输入前 maskUp 期间不提前 identity=criminal/masked=true（A11）；背包件数前后一致（A12）；
 *            最终 action=null（A13）；实际 move/连按/最终身份写入 summary（A14 info）
 *      证据：477-099-maskup-inputs.png、477-099-done.png
 *      结果：记录 moved、toasts、shoulder 翻转、最终 identity/masked
 *   C 组：RN-1127-0101 警局范围内戴面具被允许
 *      前置：ensureCivilian；preparePoliceStationSpot（policedesk resolveStand 或 police zone 网格采样 TP，回读 zoneAt 为警署；失败 → scene skip）
 *      动作：按 T（act aliveProbe:false allowPromptMenu:true）→ 轮询 maskUp 或「请离开警局」toast（≤4s）→ 截 477-101-police-maskup.png
 *            → waitActionGone ≤10s → 截 477-101-done.png
 *      断言：站位所在 building zone 为 police/警署（A15）；无「请离开警局」拦截 toast（A16）；进入 action.kind=maskUp（A17）；
 *            完成 identity=criminal（A18）、masked=true（A19）、action=null（A20）
 *      证据：477-101-police-maskup.png、477-101-done.png
 *      结果：记录 zoneId/zoneName/zoneType、toast 文本、maskUp/完成状态
 *   Z 收尾（finally 必跑）
 *      动作：清理武器/弹药（cleanupCivilianWeaponBaseline）→ restoreIdentity(identityBefore) → restoreGodGuard（按基线）→ 截 99-restored.png → attach steps/summary → saveResult
 *      断言：截图完整性、A1–A20、多行守卫 unmetRows===[]（硬断言判失败，禁止 skip 落地）
 *      证据：99-restored.png、result.json
 *
 * 前置 / skip 条件（全部 前置未满足）：
 *   - scene：initTestEnv(roam) 失败 / 不在 roam（迈阿密）场景；警局 zone/policedesk 站位不可达（scene：交互点/站位/场景未满足）
 *   - input：prepareOpenSpot 未找到开阔点/站位；acquirePointerLock 指针锁失败；按 T 4s 内未进入 maskUp（除警局行有拦截 toast 时按产品失败处理）；maskUp 10s 未结束；0.2s 剩余窗口未命中
 *   - state：ensureCivilian 失败（state：identity 无法建立 civilian）；武器槽前置不满足
 *   - inventory：武器/弹药不足且 GM 补给未落袋（inventory：inv.武器/ammo 未满足）
 *
 * 资源预算：无一次性资源（不消耗容器/门/存档槽）；GM 仅身份/锁血/武器弹药 setup，finally 按基线清理（gmRemoveWeapon 仅回收本次新发武器 + gmCleanupItemToBaseline 恢复弹药差）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、477-097-maskup.png、477-097-after-fire.png、477-097-done.png、477-099-maskup-inputs.png、477-099-done.png、
 *   477-101-police-maskup.png、477-101-done.png、99-restored.png
 *
 * 断言顺序：边执行边截图/落盘 → finally 收尾 → unmetRows 非空则 前置未满足 skip → 截图完整性（缺失/过小 = []）→
 *           A1–A9（RN-1127-0097）→ A10–A14（RN-1127-0099）→ A15–A20（RN-1127-0101）→ 多行守卫 unmetRows===[]。
 * 预期耗时：120–180 秒（init 30–60s + 开阔点 10–20s + 武器 setup 5–10s + 三次 maskUp 3s×3 + 警局站位 5–15s + 清理/截图 10s；test.setTimeout 360s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { ensureScene } from "../flows/stand.mjs";
import { act } from "../flows/guard.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { prepareOpenSpot } from "../flows/action-prep.mjs";
import {
  readMaskState, waitMaskUp, waitActionGone, ensureCivilian, restoreIdentity,
} from "../flows/mask.mjs";
import { readCombatState, ensurePointerLock } from "../flows/combat.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import {
  prepareCivilianWeaponBaseline, cleanupCivilianWeaponBaseline, waitMaskUpNearEnd,
  attemptFireDuringMask, probeMaskUpInputs, preparePoliceStationSpot,
} from "../flows/b00-dev-b00-07.mjs";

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
const CASE_ID = "ROW-477";
const ROW_FIRE = "RN-1127-0097";
const ROW_MOVE = "RN-1127-0099";
const ROW_POLICE = "RN-1127-0101";
const SCENE_ID = "roam";
const SCENE_NAME = "迈阿密";

const steps = [];
const shots = [];
const unmetRows = [];
const summary = {
  wi: "DEV-B00-07", scene: SCENE_ID, rows: {}, gm: [], fire: {}, move099: {}, police: {}, cleanup: null,
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0097/0099/0101｜装备中剩余0.2秒时尝试开火 / 移动、中断或连按 T/X 时记录切换结果 / 警局范围内戴面具被允许",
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
const weaponOf = (combat, weaponId) => {
  const list = combat?.ok ? (combat.weapons ?? []) : [];
  return list.find((w) => w && w.id === weaponId) ?? list.find((w) => w && Number(w.ammo) > 0) ?? null;
};
const bagKey = (bag) => JSON.stringify(Object.fromEntries(
  Object.entries(bag ?? {}).filter(([, v]) => Number(v) > 0).sort(([a], [b]) => a.localeCompare(b)),
));

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-477｜装备中开火 / 中途输入与连按 / 警局戴面具", () => {
  test("RN-1127-0097/0099/0101｜装备中剩余0.2秒时尝试开火 / 移动、中断或连按 T/X 时记录切换结果 / 警局范围内戴面具被允许", async ({ game }, testInfo) => {
    test.setTimeout(360_000);
    const { page } = game;
    saveResult(testInfo);

    let identityBefore = null;
    let godGuard = null;
    let weaponSetup = null;

    let near097 = null;
    let fire097 = null;
    let combat097Before = null;
    let combat097AfterClick = null;
    let combat097Done = null;
    let done097 = null;
    let weaponId097 = null;

    let bag099Before = null;
    let probe099 = null;
    let done099 = null;
    let bag099After = null;

    let policeSetup101 = null;
    let policeZoneOk101 = false;
    let policeUp101 = null;
    let policeDone101 = null;
    let policeBlockToast101 = null;
    let policeBlockSeen101 = false;

    try {
      await test.step("S0 场景、身份、锁血与开阔点前置", async () => {
        const init = await initTestEnv(page, SCENE_ID, {
          resetStory: false, force: true, ensureOnFoot: true, testInfo, why: CASE_ID,
        });
        if (!init.ok) {
          addStep(testInfo, "S0 场景与输入前置", "failed", `initTestEnv(${SCENE_ID}) 失败：${init.reason ?? "unknown"}`);
          throw new Error( `前置未满足： 场景初始化失败（scene：initTestEnv(${SCENE_ID}) ${init.reason ?? "unknown"}）`);
        }
        await ensureScene(page, { test, testInfo, locId: SCENE_ID, nameIncludes: SCENE_NAME, reason: CASE_ID });
        identityBefore = (await readMaskState(page))?.identity ?? "civilian";
        summary.identityBefore = identityBefore;
        godGuard = await beginGodGuard(page, { why: CASE_ID });
        testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
        const civ = await ensureCivilian(page);
        if (!civ.ok) {
          addStep(testInfo, "S0 身份前置", "failed", `identity 复位普通游客失败（${civ.reason ?? civ.method}）`);
          throw new Error( `前置未满足： identity 复位普通游客失败（state：identity 无法建立 civilian）`);
        }
        summary.gm.push({ action: "ensureCivilian(GM setup)", ok: true, method: civ.method, identityBefore });
        await prepareOpenSpot(page, { test, testInfo, reason: "ROW-477-open-spot" });
        await shot(page, testInfo, "00-env.png", "场景、普通游客与开阔点就绪");
        addStep(testInfo, "S0 场景、身份与开阔点前置", "passed",
          `场景=${SCENE_ID}（${SCENE_NAME}）身份=普通游客 原身份=${identityBefore} 开阔点=已选 锁血基线=${godGuard.before}`);
      });

      await test.step("A 组：装备中剩余约 0.2 秒时尝试开火（RN-1127-0097）", async () => {
        weaponSetup = await prepareCivilianWeaponBaseline(page, { weaponId: "dp9_mk1" });
        summary.fire.weaponSetup = {
          ok: weaponSetup?.ok, reason: weaponSetup?.reason ?? null, granted: weaponSetup?.granted === true,
          weaponId: weaponSetup?.weaponId ?? null, ammo: weaponSetup?.ammo ?? null, slotIndex: weaponSetup?.slotIndex ?? null,
          bagBefore: weaponSetup?.bagBefore ?? null,
        };
        if (!weaponSetup?.ok) {
          markRowFailed(testInfo, ROW_FIRE, weaponSetup?.reason === "armed-weapon-no-ammo" ? "inventory" : "inventory",
            `武器/弹药前置未就绪（inventory：inv.武器/ammo 不满足，reason=${weaponSetup?.reason ?? "unknown"} weaponId=${weaponSetup?.weaponId ?? "?"} ammo=${weaponSetup?.ammo ?? "?"}）`);
          return;
        }
        weaponId097 = weaponSetup.weaponId;
        const lock = await ensurePointerLock(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
        summary.fire.pointerLock = { ok: lock?.ok === true, reason: lock?.reason ?? null, tries: lock?.tries ?? null };
        if (!lock?.ok) {
          markRowFailed(testInfo, ROW_FIRE, "input", `指针锁未取得（input：焦点/overlay，reason=${lock?.reason ?? "unknown"}）`);
          return;
        }
        combat097Before = await readCombatState(page);
        const wBefore = weaponOf(combat097Before, weaponId097);
        const ammoBefore = Number(wBefore?.ammo ?? 0);
        const lastShotBefore = combat097Before?.player?.lastShotT ?? null;
        if (!combat097Before?.ok || ammoBefore <= 0 || combat097Before.player?.identity !== "civilian") {
          markRowFailed(testInfo, ROW_FIRE, "inventory", `平民武器基线无效（inventory：inv.武器 ammo=${ammoBefore} identity=${combat097Before?.player?.identity ?? "?"}）`);
          return;
        }
        await act(page, () => page.keyboard.press("t"), { testInfo, reason: "ROW-477-097-press-t", allowPromptMenu: true, aliveProbe: false });
        summary.fire.afterPressT = await readMaskState(page);
        const up097 = await waitMaskUp(page, { timeoutMs: 4_000 });
        if (!up097.ok) {
          await waitActionGone(page, { timeoutMs: 10_000 }).catch(() => null);
          markRowFailed(testInfo, ROW_FIRE, "input", `按 T 未进入 maskUp（input：action=${JSON.stringify(up097.state?.action ?? null)}）`);
          return;
        }
        await shot(page, testInfo, "477-097-maskup.png", "maskUp 进入（点击前）");
        near097 = await waitMaskUpNearEnd(page, { minRemaining: 0.05, maxRemaining: 0.35, timeoutMs: 4_500, pollMs: 25 });
        if (!near097.ok) {
          await waitActionGone(page, { timeoutMs: 10_000 }).catch(() => null);
          markRowFailed(testInfo, ROW_FIRE, "input", `未捕捉到 maskUp 末段窗口（input：overlay/loading 或轮询错过，remaining=${near097.remaining ?? "无"} state=${JSON.stringify(near097.state)} afterPressT=${JSON.stringify(summary.fire.afterPressT)}）`);
          return;
        }
        fire097 = await attemptFireDuringMask(page, { holdMs: 40, settleMs: 80 });
        combat097AfterClick = await readCombatState(page);
        await shot(page, testInfo, "477-097-after-fire.png", "装备中点击左键后仍不开火");
        const gone = await waitActionGone(page, { timeoutMs: 10_000 });
        done097 = gone.state ?? null;
        combat097Done = await readCombatState(page);
        if (!gone.ok) {
          markRowFailed(testInfo, ROW_FIRE, "input", `maskUp 未在超时内结束（input：overlay/loading，action=${JSON.stringify(done097?.action ?? null)}）`);
          return;
        }
        await shot(page, testInfo, "477-097-done.png", "maskUp 完成（身份转红名）");
        const wAfterClick = weaponOf(combat097AfterClick, weaponId097);
        const wDone = weaponOf(combat097Done, weaponId097);
        executeRow(testInfo, ROW_FIRE,
          `剩余=${near097.remaining?.toFixed?.(2) ?? "?"}s；点击时 action=${near097.state?.action?.kind ?? "无"} 身份=${near097.state?.identity ?? "无"} 指针锁=${fire097.pointerLock ? "是" : "否"}；ammo ${ammoBefore}→${wAfterClick?.ammo ?? "无"}（完成=${wDone?.ammo ?? "无"}）；lastShotT ${lastShotBefore}→${combat097AfterClick?.player?.lastShotT ?? "无"}（完成=${combat097Done?.player?.lastShotT ?? "无"}）；完成身份=${done097?.identity ?? "无"} masked=${done097?.masked ? "是" : "否"}`,
          {
            remaining: near097.remaining, actionKind: near097.state?.action?.kind ?? null,
            duringIdentity: near097.state?.identity ?? null, pointerLock: fire097.pointerLock === true,
            ammoBefore, ammoAfterClick: wAfterClick?.ammo ?? null, ammoDone: wDone?.ammo ?? null,
            lastShotBefore, lastShotAfterClick: combat097AfterClick?.player?.lastShotT ?? null,
            lastShotDone: combat097Done?.player?.lastShotT ?? null,
            doneIdentity: done097?.identity ?? null, doneMasked: done097?.masked ?? null,
          });
      });

      await test.step("B 组：移动、中断或连按 T/X 时记录切换结果（RN-1127-0099）", async () => {
        const civ = await ensureCivilian(page);
        if (!civ.ok) {
          markRowFailed(testInfo, ROW_MOVE, "state", `identity 复位普通游客失败（state：identity 无法建立 civilian，${civ.reason ?? civ.method}）`);
          return;
        }
        await prepareOpenSpot(page, { test, testInfo, reason: "ROW-477-open-spot-099" });
        const combatStart = await readCombatState(page);
        bag099Before = { ...(combatStart.bag ?? {}) };
        summary.move099.bagBefore = bag099Before;
        await act(page, () => page.keyboard.press("t"), { testInfo, reason: "ROW-477-099-press-t", allowPromptMenu: true, aliveProbe: false });
        const up = await waitMaskUp(page, { timeoutMs: 4_000 });
        if (!up.ok) {
          markRowFailed(testInfo, ROW_MOVE, "input", `按 T 未进入 maskUp（input：menu/overlay 未响应，action=${JSON.stringify(up.state?.action ?? null)}）`);
          return;
        }
        probe099 = await probeMaskUpInputs(page, { test, testInfo, reason: "ROW-477-099" });
        const earlySamples099 = [probe099.start, probe099.afterMove].filter(Boolean);
        summary.move099EarlySamples = earlySamples099;
        await shot(page, testInfo, "477-099-maskup-inputs.png", "maskUp 期间移动/连按 T/X 后");
        const gone = await waitActionGone(page, { timeoutMs: 10_000 });
        done099 = gone.state ?? null;
        const combatEnd = await readCombatState(page);
        bag099After = { ...(combatEnd.bag ?? {}) };
        await shot(page, testInfo, "477-099-done.png", "maskUp 动作结束后实际身份");
        summary.move099 = {
          start: probe099.start, afterMove: probe099.afterMove, afterT: probe099.afterT, afterX: probe099.afterX,
          moved: probe099.moved, shoulderBefore: probe099.shoulderBefore, shoulderAfter: probe099.shoulderAfter,
          shoulderFlipped: probe099.shoulderFlipped, samples: probe099.samples,
          bagBefore: bag099Before, bagAfter: bag099After, final: done099,
        }; // A14 info：实际移动/连按/最终身份记录
        if (!gone.ok) {
          markRowFailed(testInfo, ROW_MOVE, "input", `maskUp 未在超时内结束（input：overlay/loading，action=${JSON.stringify(done099?.action ?? null)}）`);
          return;
        }
        executeRow(testInfo, ROW_MOVE,
          `位移=${probe099.moved ?? "无"}m 越肩=${probe099.shoulderBefore}→${probe099.shoulderAfter} 连按T后动作=${probe099.afterT?.actionKind ?? "无"} 按X后动作=${probe099.afterX?.actionKind ?? "无"} 最终身份=${done099?.identity ?? "无"} masked=${done099?.masked ? "是" : "否"} 背包守恒=${bagKey(bag099Before) === bagKey(bag099After) ? "是" : "否"}`,
          {
            moved: probe099.moved, shoulderFlipped: probe099.shoulderFlipped,
            afterT: { identity: probe099.afterT?.identity, actionKind: probe099.afterT?.actionKind, toasts: probe099.afterT?.toasts },
            afterX: { identity: probe099.afterX?.identity, actionKind: probe099.afterX?.actionKind, toasts: probe099.afterX?.toasts },
            finalIdentity: done099?.identity ?? null, finalMasked: done099?.masked ?? null, finalAction: done099?.action ?? null,
          });
      });

      await test.step("C 组：警局范围内戴面具被允许（RN-1127-0101）", async () => {
        const civ = await ensureCivilian(page);
        if (!civ.ok) {
          markRowFailed(testInfo, ROW_POLICE, "state", `identity 复位普通游客失败（state：identity 无法建立 civilian，${civ.reason ?? civ.method}）`);
          return;
        }
        policeSetup101 = await preparePoliceStationSpot(page);
        summary.police.setup = {
          ok: policeSetup101?.ok === true, via: policeSetup101?.via ?? null,
          policeZone: policeSetup101?.policeZone ?? null, zone: policeSetup101?.zone ?? null,
          tried: (policeSetup101?.tried ?? []).slice(0, 8), reason: policeSetup101?.reason ?? null,
        };
        if (!policeSetup101?.ok) {
          markRowFailed(testInfo, ROW_POLICE, "scene", `警局范围内站位不可达（scene：policedesk/警署 zone 站位未满足，reason=${policeSetup101?.reason ?? "unknown"} tried=${JSON.stringify((policeSetup101?.tried ?? []).slice(0, 4))}）`);
          return;
        }
        const z = policeSetup101.zone;
        policeZoneOk101 = Boolean(z && (z.zoneType === "police" || /警署|警局/.test(String(z.zoneName ?? "")) || z.zoneId === policeSetup101.policeZone?.id));
        const beforePolice = await readMaskState(page);
        if (beforePolice?.identity !== "civilian") {
          markRowFailed(testInfo, ROW_POLICE, "state", `警局站位后 identity 非 civilian（state：identity=${beforePolice?.identity ?? "无"}）`);
          return;
        }
        await act(page, () => page.keyboard.press("t"), { testInfo, reason: "ROW-477-101-press-t", allowPromptMenu: true, aliveProbe: false });
        const blockedRe = /请离开警局/;
        const pollPoliceMask = (timeoutMs) => pollUntil(
          () => readMaskState(page),
          (s) => Boolean(s && (s.action?.kind === "maskUp" || (s.toasts ?? []).some((t) => blockedRe.test(String(t))))),
          { timeoutMs, pollMs: 80, label: "police-maskup-or-block" },
        );
        const hasBlockToast = (state) => (state?.toasts ?? []).some((t) => blockedRe.test(String(t)));
        let first = await pollPoliceMask(1_800);
        const needRepress = !first.ok && !hasBlockToast(first.last);
        summary.police.firstPress = { ok: first.ok, state: first.last ?? null, needRepress };
        if (needRepress) {
          await act(page, () => page.keyboard.press("t"), { testInfo, reason: "ROW-477-101-repress-t", allowPromptMenu: true, aliveProbe: false });
          first = await pollPoliceMask(4_000);
        }
        summary.police.repress = { attempted: needRepress, ok: first.ok, state: first.last ?? null };
        const firstState = first.last ?? (await readMaskState(page));
        const blockText = (firstState?.toasts ?? []).find((t) => blockedRe.test(String(t))) ?? null;
        policeBlockToast101 = blockText;
        policeBlockSeen101 = Boolean(blockText);
        policeUp101 = { ok: firstState?.action?.kind === "maskUp", state: firstState };
        if (!policeUp101.ok && !policeBlockSeen101) {
          markRowFailed(testInfo, ROW_POLICE, "input", `按 T 未进入 maskUp（input：menu/overlay 未响应，action=${JSON.stringify(firstState?.action ?? null)} toasts=${JSON.stringify(firstState?.toasts ?? [])}）`);
          return;
        }
        await shot(page, testInfo, "477-101-police-maskup.png", "警局范围内戴面具动作/提示");
        let policeGone = { ok: false, state: firstState };
        if (policeUp101.ok) {
          policeGone = await waitActionGone(page, { timeoutMs: 10_000 });
        }
        policeDone101 = policeGone.state ?? (await readMaskState(page));
        await shot(page, testInfo, "477-101-done.png", "警局范围内戴面具完成");
        if (policeUp101.ok && !policeGone.ok) {
          markRowFailed(testInfo, ROW_POLICE, "input", `警局内 maskUp 未在超时内结束（input：overlay/loading，action=${JSON.stringify(policeDone101?.action ?? null)}）`);
          return;
        }
        executeRow(testInfo, ROW_POLICE,
          `站位区=${z?.zoneId ?? "无"}（${z?.zoneName ?? "无"} type=${z?.zoneType ?? "无"} via=${policeSetup101.via}）；按T action=${policeUp101.state?.action?.kind ?? "无"} 身份=${policeUp101.state?.identity ?? "无"}；警局拦截提示=${blockText ?? "无"}；完成身份=${policeDone101?.identity ?? "无"} masked=${policeDone101?.masked ? "是" : "否"}`,
          {
            zone: z, policeZoneOk: policeZoneOk101, blockToast: blockText,
            actionKind: policeUp101.state?.action?.kind ?? null, duringIdentity: policeUp101.state?.identity ?? null,
            doneIdentity: policeDone101?.identity ?? null, doneMasked: policeDone101?.masked ?? null,
            doneAction: policeDone101?.action ?? null,
          });
      });
    } finally {
      try {
        if (weaponSetup) {
          summary.cleanup = await cleanupCivilianWeaponBaseline(page, weaponSetup).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 120) }));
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
        if (!page.isClosed()) await shot(page, testInfo, "99-restored.png", "收尾恢复身份/武器/锁血").catch((err) => log("收尾截图失败", String(err?.message ?? err)));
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

    // RN-1127-0097：装备中剩余约 0.2s 尝试开火
    expect(near097?.state?.action?.kind, `点击时应仍处于 maskUp 动作（action=${JSON.stringify(near097?.state?.action ?? null)} remaining=${near097?.remaining ?? "?"}）`).toBe("maskUp"); // A1
    expect(near097?.state?.identity, "点击时身份应仍为 civilian（完成后才切换）").toBe("civilian"); // A2
    expect(fire097?.pointerLock, "点击开火前应持有指针锁（否则首击只请求锁）").toBe(true); // A3
    const combat097BeforeState = combat097Before;
    expect(combat097AfterClick?.player?.lastShotT, `装备中点击后 lastShotT 不应推进（前=${combat097BeforeState?.player?.lastShotT}，后=${combat097AfterClick?.player?.lastShotT}）`).toBe(combat097BeforeState?.player?.lastShotT); // A4
    expect(combat097Done?.player?.lastShotT, `完成后 lastShotT 仍不应推进（前=${combat097BeforeState?.player?.lastShotT}，后=${combat097Done?.player?.lastShotT}）`).toBe(combat097BeforeState?.player?.lastShotT); // A5
    const ammo097Before = Number(weaponOf(combat097BeforeState, weaponId097)?.ammo ?? 0);
    const ammo097AfterClick = Number(weaponOf(combat097AfterClick, weaponId097)?.ammo ?? -1);
    const ammo097Done = Number(weaponOf(combat097Done, weaponId097)?.ammo ?? -1);
    expect(ammo097AfterClick, `装备中点击后武器 ammo 不应减少（前=${ammo097Before}，后=${ammo097AfterClick}）`).toBe(ammo097Before); // A6
    expect(ammo097Done, `完成后武器 ammo 仍不应减少（前=${ammo097Before}，后=${ammo097Done}）`).toBe(ammo097Before); // A7
    expect(done097?.identity, "maskUp 完成后身份应为 criminal").toBe("criminal"); // A8
    expect(done097?.masked, "maskUp 完成后 masked 应为 true").toBe(true); // A9
    expect(done097?.action ?? null, "maskUp 完成后 action 应为 null").toBeNull(); // A10

    // RN-1127-0099：移动/中断/连按 T/X 记录（不预设中断规则，只断言不提前给权限 + 守恒 + 动作结束）
    const maskUpSamples = (probe099?.samples ?? []).filter((s) => s.actionKind === "maskUp");
    const earlyCriminal099 = (summary.move099EarlySamples ?? []).some((s) => s.identity === "criminal" || s.masked === true);
    expect(maskUpSamples.length, `动作期间应至少采样到一次 maskUp（samples=${JSON.stringify((probe099?.samples ?? []).map((s) => ({ tag: s.tag, k: s.actionKind, id: s.identity })))}）`).toBeGreaterThan(0); // A11
    expect(earlyCriminal099, `重复输入前的 maskUp 动作中不应提前成为 criminal/masked（early=${JSON.stringify(summary.move099EarlySamples ?? [])} all=${JSON.stringify(maskUpSamples)}）`).toBe(false); // A12
    expect(bagKey(bag099Before), `背包装备/物品件数应守恒（前=${bagKey(bag099Before)} 后=${bagKey(bag099After)}）`).toBe(bagKey(bag099After)); // A13
    expect(done099?.action ?? null, "RN-0099 maskUp 最终 action 应为 null（完成或中断后均清空）").toBeNull(); // A14
    expect(summary.move099?.samples?.length ?? 0, "RN-0099 应记录中途输入样本").toBeGreaterThan(0); // A15

    // RN-1127-0101：警局范围内戴面具被允许
    expect(policeZoneOk101, `开始按 T 前应站在警局 building zone 内（zone=${JSON.stringify(policeSetup101?.zone ?? null)} policeZone=${JSON.stringify(policeSetup101?.policeZone ?? null)} tried=${JSON.stringify((policeSetup101?.tried ?? []).slice(0, 4))}）`).toBe(true); // A16
    expect(policeBlockSeen101, `警局内按 T 不应出现「请离开警局后再戴面具」提示（toast=${policeBlockToast101 ?? "无"}）`).toBe(false); // A17
    expect(policeUp101?.state?.action?.kind, `警局内按 T 应进入 maskUp 动作（action=${JSON.stringify(policeUp101?.state?.action ?? null)} toasts=${JSON.stringify(policeUp101?.state?.toasts ?? [])}）`).toBe("maskUp"); // A18
    expect(policeDone101?.identity, "警局内 maskUp 完成后身份应为 criminal").toBe("criminal"); // A19
    expect(policeDone101?.masked, "警局内 maskUp 完成后 masked 应为 true").toBe(true); // A20
    expect(policeDone101?.action ?? null, "警局内 maskUp 完成后 action 应为 null").toBeNull(); // A21
    expect(unmetRows, "三行业务均应执行（多行 spec 不允许跳过行冒充通过）").toEqual([]); // 多行守卫
  });
});
