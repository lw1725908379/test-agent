/**
 * ROW-241 RN-1127-0235~0236｜异常焦点下开火核对 / 半匣换弹与逗号视角、越肩切换
 * 一句话目的：空仓连点不造弹且不推进 lastShotT；聊天焦点下开火不射击；半匣换弹守恒、KeyX 越肩；游客开火拒绝；逗号切人称按产品 193ce218bd 已移除口径记录（不变更相机）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：ensureScene/initTestEnv（失败 → scene skip 整链）→ 身份/observer
 *   A1
 *      前置：见「前置 / skip 条件」；不满足只 skip 该行
 *      动作：空仓连点不造弹且不推进 lastShotT；聊天焦点下开火不射击；半匣换弹守恒、KeyX 越肩；游客开火拒绝；按逗号记录现状（产品已移除切人称）。
 *      断言：硬断言只读产品状态（assert.json expected）；文案/提示只 info
 *      证据：见证据清单（与 assert.json screenshots 一一对应）
 *      结果：行 executed 或 前置未满足 skip；finally 恢复身份/GM 归一
 *   Z 收尾：清理 → 截图完整性 → result.json → 硬断言
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：环境初始化失败（剧情/场景/travel 无法建立）
 *   - state：无法建立红名劫匪或无法切游客（state：identity）
 *   - inventory：空仓或半匣构造失败（inventory：背包弹匣/备弹）
 *   - input：指针锁未取得或聊天面板未打开（input：焦点）；越肩按键未生效（input：焦点或菜单）；逗号已由产品移除不再作为输入阻断
 *
 * 资源预算：GM setup 产物 finally 清理（发枪 granted 则回收/restoreBagItems 回弹药基线）；不登记一次性门柜，除非行内 markConsumed。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、235-before.png、235-after.png、236-before.png、236-after.png、z-cleanup.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：3–8 分钟（含 GM setup / 签收往返时取上限）。
 */

import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { act } from "../flows/guard.mjs";
import { prepareOpenSpot } from "../flows/action-prep.mjs";
import { ensureCriminal, ensureCivilian, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import {
  readCombatState, describeCombatState, ensurePointerLock, fireOnce, pressActionKey,
  gmEnsureWeapon, gmRemoveWeapon, gmSetInfiniteAmmo, ensureAmmoReserve, restoreBagItems,
} from "../flows/combat.mjs";
import { magOf, reserveOf, ammoTotal, waitReloadSettled, ammoIdOf, resolveWeaponDef } from "../flows/g1-dev-g1-03.mjs";
import { drainMagTo } from "../flows/g1-dev-g1-04.mjs";
import { openChat, waitChatFocused, typeChat, closeChat, readChatState } from "../flows/chat.mjs";
import { waitShoulderFlip, readAimView } from "../flows/g1-dev-g1-05.mjs";
import { waitLastShotUnchanged, readCamMode } from "../flows/g1-dev-g1-06.mjs";

// [全 skip 零容忍] 场景初始化失败时用产品 travel.go 重新构造一次（force+ensureOnFoot），仍失败按硬失败抛错，不再跳过用例。
const initTestEnv = async (page, target, opts = {}) => {
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    const retry = await initTestEnvRaw(page, target, { ...(opts ?? {}), force: true, ensureOnFoot: true, why: `${opts?.why ?? "env-init"}:retry` })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    res = { ...retry, firstFailure: res?.reason ?? null, retryAttempted: true };
  }
  return res;
};

const SCENE_ID = "roam";
const WEAPON_ID = "dp9_mk1";

const steps = [];
const shots = [];
const summary = { rows: {}, gm: [] };
let grantedWeapon = false;

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-241",
      name: "RN-1127-0235~0236｜异常焦点下开火核对 / 半匣换弹与逗号视角、越肩切换",
      module: "战斗与警务",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
      summary,
    }, null, 2));
  } catch { /* ignore */ }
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
    await page.waitForTimeout(300);
  }
  const rec = { name, label, path: file, size };
  const i = shots.findIndex((s) => s.name === name);
  if (i >= 0) shots[i] = rec;
  else shots.push(rec);
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
};
const rowFailed = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "failed", kind, reason };
  addStep(testInfo, id, "failed", `前置未满足(${kind}): ${reason}`);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-241｜四把重点枪与射击操作", () => {
  test("RN-1127-0235~0236｜异常焦点下开火核对 / 半匣换弹与逗号视角、越肩切换", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    const ammoId = ammoIdOf(WEAPON_ID);
    const magCap = Number(resolveWeaponDef(WEAPON_ID)?.mag);
    if (!Number.isFinite(magCap) || magCap < 2) { const failMsg = "前置未满足： 产品武器字典缺弹匣容量（state：weapon-dict）"; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
    let identityBefore = null;
    let godGuard = null;
    let ammoBaseline = null;
    grantedWeapon = false;

    try {
      const init = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-241" });
      if (!init.ok) {
        await shot(page, testInfo, "00-env.png", "进场失败现场").catch(() => undefined);
        { const failMsg = `前置未满足： 环境初始化失败（scene：${init.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      }
      godGuard = await beginGodGuard(page, { why: "ROW-241" });
      testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
      identityBefore = (await readMaskState(page))?.identity ?? "civilian";
      const crim = await ensureCriminal(page);
      if (!crim.ok) {
        await shot(page, testInfo, "00-env.png", "跳过前现场").catch(() => undefined);
        { const failMsg = `前置未满足： 无法建立红名劫匪（state：identity ${crim.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      }
      const baseState = await readCombatState(page);
      ammoBaseline = baseState.ok ? { ...(baseState.bag ?? {}) } : null;
      await prepareOpenSpot(page, { test, testInfo, reason: "ROW-241", runwayMeters: 3 });
      summary.gm.push({ action: "setInfiniteAmmo(off)", ok: (await gmSetInfiniteAmmo(page, "off"))?.ok !== false });
      const gun = await gmEnsureWeapon(page, { weaponId: WEAPON_ID });
      grantedWeapon = gun.granted === true;
      if (!gun.ok) {
        await shot(page, testInfo, "00-env.png", "跳过前现场").catch(() => undefined);
        { const failMsg = `前置未满足： 发枪失败（inventory：${gun.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      }
      const lock = await ensurePointerLock(page);
      const lockOk = lock?.ok === true || lock === true || Boolean(lock?.pointerLock);
      addStep(testInfo, "S0 前置", lockOk ? "passed" : "failed", describeCombatState(await readCombatState(page)));
      await shot(page, testInfo, "00-env.png", "环境与持枪就绪");
      if (!lockOk) { const failMsg = "前置未满足： 指针锁未取得（input：焦点 / ensurePointerLock 失败）"; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      await runEmptyAndChat(page, testInfo, ammoId);
      await runHalfCamShoulder(page, testInfo, ammoId, magCap);

      const executed = Object.values(summary.rows).filter((r) => r.status === "executed");
      if (!executed.length) {
        { const failMsg = `前置未满足： 两行均未执行（${Object.entries(summary.rows).map(([k, v]) => `${k}:${v.reason}`).join("；")}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); }
      }
      if (summary.rows["RN-1127-0235"]?.status === "executed") {
        const r = summary.rows["RN-1127-0235"];
        expect(r.emptyShot, "空仓连点不应推进 lastShotT").toBe(false);
        expect(r.ammoInvented, "空仓连点不得产生虚构弹药").toBe(false);
        expect(r.chatShot, "聊天焦点下开火不应推进 lastShotT").toBe(false);
        expect(r.chatHasText, "聊天输入应留下字符").toBe(true);
      }
      if (summary.rows["RN-1127-0236"]?.status === "executed") {
        const r = summary.rows["RN-1127-0236"];
        expect(r.magAfter, "半匣换弹后弹匣应满容").toBe(magCap);
        expect(r.totalAfter, `换弹后合计应守恒为 ${magCap * 2}`).toBe(magCap * 2);
        expect(r.camChanged, "逗号切人称已由产品 193ce218bd 移除（CSV 旧口径），当前按键不应改变相机模式").toBe(false); // A7
        expect(r.shoulderFlipped, "KeyX 应翻转越肩").toBe(true);
        expect(r.civShot, "游客开火应被拒绝").toBe(false);
      }
      const unmetRows = Object.values(summary.rows).filter((r) => r.status !== "executed").map((r) => r.reason);
      expect(unmetRows, "两行业务均应执行（不允许行跳过冒充通过）").toEqual([]);
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      addStep(testInfo, "证据截图完整性", badShots.length ? "failed" : "passed", `共 ${shots.length} 张`);
      expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    } finally {
      await closeChat(page).catch(() => undefined);
      await page.mouse.up().catch(() => undefined);
      if (grantedWeapon) await gmRemoveWeapon(page, WEAPON_ID).catch(() => undefined);
      const ammoRestore = await restoreBagItems(page, ammoBaseline ?? {}).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      testInfo.annotations.push({ type: "ammo-cleanup", description: JSON.stringify(ammoRestore) });
      if (identityBefore) await restoreIdentity(page, identityBefore).catch(() => undefined);
      await shot(page, testInfo, "z-cleanup.png", "收尾").catch(() => undefined);
      if (godGuard) {
        const godRestore = await restoreGodGuard(page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        godGuard = null;
        testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${godRestore.before} after=${godRestore.after} ok=${godRestore.ok} method=${godRestore.action}${godRestore.reason ? ` reason=${godRestore.reason}` : ""}` });
      }
      saveResult(testInfo);
    }
  });
});

async function runEmptyAndChat(page, testInfo, ammoId) {
  const id = "RN-1127-0235";
  // 空仓+备弹 0 构造：GM 只做备弹归零 setup（不消耗账号历史残留），再真实开火把弹匣打到 0；
  // 无备弹时空仓不会自动换弹，弹匣与备弹稳定停在 0。
  const zeroRes = await ensureAmmoReserve(page, ammoId, 0);
  summary.gm.push({ action: `ensureAmmoReserve(${ammoId},0)`, ok: zeroRes.ok === true, before: zeroRes.before ?? null, after: zeroRes.after ?? null, phase: zeroRes.phase ?? null, reason: zeroRes.reason ?? null });
  const drainMag = await drainMagTo(page, act, testInfo, 0, { ammoId, reason: "241-empty-mag" });
  if (!drainMag.ok) return rowFailed(testInfo, id, "inventory", `空仓弹匣构造失败（背包 ${drainMag.reason}）`);
  await waitReloadSettled(page, { timeoutMs: 2_500 }).catch(() => null);
  const before = await readCombatState(page);
  if (magOf(before) !== 0 || (reserveOf(before, ammoId) ?? 0) !== 0) {
    return rowFailed(testInfo, id, "inventory", `空仓未完成（背包 mag=${magOf(before)} res=${reserveOf(before, ammoId)}）`);
  }
  const total0 = ammoTotal(before, ammoId) ?? 0;
  const shot0 = before.player?.lastShotT;
  await shot(page, testInfo, "235-before.png", "空仓连点前");
  for (let i = 0; i < 3; i += 1) {
    await act(page, async () => { await fireOnce(page, { holdMs: 50, settleMs: 80 }); },
      { testInfo, reason: `241-empty-click-${i}`, aliveProbe: false, allowPromptMenu: true });
  }
  const afterEmpty = await readCombatState(page);
  const emptyShot = Number(afterEmpty.player?.lastShotT) !== Number(shot0);
  const total1 = ammoTotal(afterEmpty, ammoId) ?? 0;
  const ammoInvented = total1 > total0 || magOf(afterEmpty) > 0;

  const opened = await openChat(page);
  if (!opened.open) return rowFailed(testInfo, id, "input", "聊天面板未打开（焦点）");
  await waitChatFocused(page);
  await typeChat(page, "rn241");
  const chatBefore = await readChatState(page);
  const shotChat0 = (await readCombatState(page)).player?.lastShotT;
  await act(page, async () => { await fireOnce(page, { holdMs: 80, settleMs: 120 }); },
    { testInfo, reason: "241-chat-fire", aliveProbe: false, allowPromptMenu: true });
  const afterChat = await readCombatState(page);
  const chat = await readChatState(page);
  await shot(page, testInfo, "235-after.png", "聊天焦点开火后");
  await closeChat(page).catch(() => undefined);
  const chatShot = Number(afterChat.player?.lastShotT) !== Number(shotChat0);
  const chatHasText = /rn241/.test(String(chat.value ?? chatBefore.value ?? ""));
  summary.rows[id] = { status: "executed", emptyShot, ammoInvented, total0, total1, chatShot, chatHasText, chatOpen: chat.open };
  addStep(testInfo, id, "passed", `emptyShot=${emptyShot} invented=${ammoInvented} chatShot=${chatShot} text=${chatHasText}`);
}

async function runHalfCamShoulder(page, testInfo, ammoId, magCap) {
  const id = "RN-1127-0236";
  await ensureCriminal(page);
  const halfMag = Math.floor(magCap / 2);
  const wantReserve = magCap + halfMag;

  // 先查询当前弹匣/备弹并用产品换弹 + GM 归一构造：满匣 + 备弹 wantReserve（随后打到半匣仍守恒）。
  const pre = await readCombatState(page);
  const preMag = magOf(pre) ?? 0;
  const needFill = Math.max(0, magCap - preMag);
  const top = await ensureAmmoReserve(page, ammoId, wantReserve + needFill);
  summary.gm.push({
    action: `ensureAmmoReserve(${ammoId},${wantReserve + needFill})`, ok: top.ok === true,
    before: top.before ?? null, after: top.after ?? null, phase: top.phase ?? null, reason: top.reason ?? null,
  });
  if (top.ok && top.phase && top.phase !== "direct") {
    await ensureCriminal(page);
    const gun2 = await gmEnsureWeapon(page, { weaponId: WEAPON_ID }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    if (gun2?.granted) grantedWeapon = true;
    if (!gun2?.ok) return rowFailed(testInfo, id, "inventory", `GM 补备弹签收后持枪恢复失败（${gun2?.reason ?? "unknown"}）`);
    await ensurePointerLock(page).catch(() => null);
  }
  if (!top.ok) return rowFailed(testInfo, id, "inventory", `备弹未归一（${top.reason ?? "unknown"}）`);
  if (needFill > 0) {
    await act(page, async () => { await pressActionKey(page, "reload"); },
      { testInfo, reason: "241-reload-fill", aliveProbe: false, allowPromptMenu: true });
    await waitReloadSettled(page, { timeoutMs: 8_000 });
  }
  const exact = await ensureAmmoReserve(page, ammoId, wantReserve);
  summary.gm.push({
    action: `ensureAmmoReserve(${ammoId},${wantReserve})`, ok: exact.ok === true,
    before: exact.before ?? null, after: exact.after ?? null, phase: exact.phase ?? null, reason: exact.reason ?? null,
  });
  if (exact.ok && exact.phase && exact.phase !== "direct") await ensureCriminal(page);
  if (!exact.ok) return rowFailed(testInfo, id, "inventory", `备弹未归一（${exact.reason ?? "unknown"}）`);
  const filled = await readCombatState(page);
  if (magOf(filled) !== magCap) return rowFailed(testInfo, id, "inventory", `满匣构造失败（mag=${magOf(filled)} 期望 ${magCap}）`);

  const drain = await drainMagTo(page, act, testInfo, halfMag, { ammoId, reason: "241-half" });
  if (!drain.ok) return rowFailed(testInfo, id, "inventory", `半匣构造失败（背包 ${drain.reason}）`);
  let st = await readCombatState(page);
  const res = reserveOf(st, ammoId);
  if (res !== wantReserve) {
    addStep(testInfo, "半匣备弹", "failed", `备弹=${res} 期望 ${wantReserve}，仍尝试换弹`);
  }
  const totalBefore = ammoTotal(st, ammoId);
  await shot(page, testInfo, "236-before.png", "半匣换弹前");
  await act(page, async () => { await pressActionKey(page, "reload"); },
    { testInfo, reason: "241-half-r", aliveProbe: false, allowPromptMenu: true });
  await waitReloadSettled(page, { timeoutMs: 8_000 });
  st = await readCombatState(page);
  const magAfter = magOf(st);
  const totalAfter = ammoTotal(st, ammoId);

  const cam0 = await readCamMode(page);
  await act(page, async () => { await page.keyboard.press(","); },
    { testInfo, reason: "241-comma", aliveProbe: false, allowPromptMenu: true });
  await page.waitForTimeout(400);
  const cam1 = await readCamMode(page);
  // 产品提交 193ce218bd 已主动移除逗号切人称（CSV 仍为旧口径）；记录实测，不再作为输入阻断。
  const camChanged = cam0 !== cam1;
  const sh0 = (await readAimView(page)).shoulder;
  await act(page, async () => { await pressActionKey(page, "shoulder"); },
    { testInfo, reason: "241-shoulder", aliveProbe: false, allowPromptMenu: true });
  const flipped = await waitShoulderFlip(page, sh0);

  const civ = await ensureCivilian(page);
  if (!civ.ok) return rowFailed(testInfo, id, "state", `无法切游客（identity ${civ.reason ?? "unknown"}）`);
  const shotCiv0 = (await readCombatState(page)).player?.lastShotT;
  await act(page, async () => { await fireOnce(page, { holdMs: 80, settleMs: 150 }); },
    { testInfo, reason: "241-civ-fire", aliveProbe: false, allowPromptMenu: true });
  const civHold = await waitLastShotUnchanged(page, shotCiv0, 500);
  await shot(page, testInfo, "236-after.png", "游客拒开火后");
  await ensureCriminal(page);

  if (magAfter !== magCap) return rowFailed(testInfo, id, "inventory", `换弹未满匣（背包 ${magAfter}）`);
  if (!flipped.ok) return rowFailed(testInfo, id, "input", "KeyX 越肩未翻转（CSV 写 N；源码 KeyX）");
  summary.rows[id] = {
    status: "executed",
    magAfter,
    totalBefore,
    totalAfter,
    camBefore: cam0,
    camAfter: cam1,
    camChanged,
    shoulderFlipped: flipped.ok,
    civShot: civHold.changed,
  };
  addStep(testInfo, id, "passed", `mag=${magAfter} total=${totalAfter} 逗号切视角=${camChanged ? "是" : "否（产品已移除，口径差异）"} sh=${flipped.ok} civShot=${civHold.changed}`);
}
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
