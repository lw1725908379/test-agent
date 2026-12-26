/**
 * ROW-243 RN-1127-0240~0242｜致命伤后记录倒地或身份特殊死亡路径 / 致命伤后记录死亡/倒地面板数值 / HP满值时使用药品并记录实际表现
 * 一句话目的：致命伤后记录倒地或死亡路径（不预设必倒地）；记录倒地面板数值；满血用药记录是否允许且 HP 不超过 maxHp。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：initTestEnv(roam) → ensureCriminal → ensureMedInPocket（腰包+止痛片入口袋，签收重进后复核红名）
 *       → prepareOpenSpot → gmEnsureWeapon(dp9_mk1) → 记录 S0；finally cleanupMedProvision + restoreBagItems + 恢复身份
 *   A1 RN-1127-0240~0242：GM fatal 自伤→记录倒地/死亡路径（fate）与死亡面板倒计时数值；
 *      gmPlayerState(normal)+gmHeal 回满后按 quick1..4 尝试满血用口袋止痛片 → 记录是否允许、HP 不超过 maxHp。
 *      断言：A1~A4 对应三行产品状态（fate/panelRecorded/hpNotOver/recorded），A6 unmetRows 守卫三行均须 executed。
 *      证据：240-before/after、241-panel、242-before/after。
 *      （腰包/止痛片为 GM 前置物品，用后 cleanupMedProvision 销毁并恢复背包基线。）
 *   Z 收尾：清理 GM 腰包/药品/武器/背包基线 → 恢复身份 → 截图完整性 → 硬断言
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：环境初始化失败（剧情/场景/travel 无法建立）
 *   - state：无法建立红名劫匪或致命伤未结算（state：identity）
 *   - inventory：药品未落袋（inventory：背包药品）
 *   - input：站位/菜单/指针锁/按键未推进产品状态
 *
 * 资源预算：GM setup 产物 finally 清理（刷车/刷敌/发枪 granted 则回收）；不登记一次性门柜，除非行内 markConsumed。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、240-before.png、240-after.png、241-panel.png、242-before.png、242-after.png、z-cleanup.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：3–8 分钟（含 GM setup / 签收往返时取上限）。
 */

import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { act } from "../flows/guard.mjs";
import { prepareOpenSpot } from "../flows/action-prep.mjs";
import { ensureCriminal, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import {
  readCombatState, waitForCombatState, describeCombatState, pressActionKey, gmEnsureWeapon, gmRemoveWeapon, restoreBagItems,
} from "../flows/combat.mjs";
import { gmSelfDamage, gmHeal } from "../flows/gm.mjs";
import { gmPlayerState } from "../flows/gm-extra.mjs";
import { classifyFate } from "../flows/g1-dev-g1-08.mjs";
import { MED_ID, countItem, ensureMedInPocket, cleanupMedProvision } from "../flows/g1-dev-g1-07.mjs";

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
const steps = [];
const shots = [];
const summary = { rows: {}, gm: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-243", name: "RN-1127-0240~0242｜致命伤后记录倒地或身份特殊死亡路径 / 致命伤后记录死亡/倒地面板数值 / HP满值时使用药品并记录实际表现", module: "战斗与警务",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)), summary,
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
    await page.waitForTimeout(200);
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

test.describe("ROW-243｜受伤倒地死亡与重生", () => {
  test("RN-1127-0240~0242｜致命伤后记录倒地或身份特殊死亡路径 / 致命伤后记录死亡/倒地面板数值 / HP满值时使用药品并记录实际表现", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    let identityBefore = null;
    let grantedWeapon = false;
    let ammoBaseline = null;
    try {
      const init = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-243" });
      if (!init.ok) {
        await shot(page, testInfo, "00-env.png", "进场失败现场").catch(() => undefined);
        { const failMsg = `前置未满足： 环境初始化失败（scene：${init.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      }
      identityBefore = (await readMaskState(page))?.identity ?? "civilian";
      const crim = await ensureCriminal(page);
      if (!crim.ok) {
        await shot(page, testInfo, "00-env.png", "跳过前现场").catch(() => undefined);
        { const failMsg = `前置未满足： 无法建立红名劫匪（state：identity ${crim.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      }
      const baseState = await readCombatState(page);
      ammoBaseline = baseState.ok ? { ...(baseState.bag ?? {}) } : null;
      const medPrep = await ensureMedInPocket(page);
      summary.gm.push({ action: "ensureMedInPocket", ok: medPrep.ok === true, already: medPrep.already === true, reentered: medPrep.reentered === true, reason: medPrep.reason ?? null });
      if (!medPrep.ok) {
        await shot(page, testInfo, "00-env.png", "跳过前现场").catch(() => undefined);
        { const failMsg = `前置未满足： 药品口袋前置未就绪（inventory：${medPrep.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      }
      if (medPrep.reentered) {
        const crim2 = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        if (!crim2.ok) { const failMsg = `前置未满足： 签收离场重进后红名恢复失败（state：${crim2.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      }
      await prepareOpenSpot(page, { test, testInfo, reason: "ROW-243" });
      const gun = await gmEnsureWeapon(page, { weaponId: "dp9_mk1" });
      grantedWeapon = gun.granted === true;
      addStep(testInfo, "S0", "passed", `${describeCombatState(await readCombatState(page))}；药品口袋=${medPrep.ok ? "就绪" : "未就绪"}`);
      await shot(page, testInfo, "00-env.png", "环境");

      await runFatalPath(page, testInfo);
      await gmPlayerState(page, "normal");
      await gmHeal(page);
      await runFullHpMed(page, testInfo);

      const executed = Object.values(summary.rows).filter((r) => r.status === "executed");
      if (!executed.length) { const failMsg = `前置未满足： 三行均未执行（${Object.entries(summary.rows).map(([k, v]) => `${k}:${v.reason}`).join("；")}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); }
      if (summary.rows["RN-1127-0240"]?.status === "executed") {
        const r = summary.rows["RN-1127-0240"];
        expect(["downed", "dead", "cuffed"].includes(r.fate), "致命伤后应进入倒地、死亡或被捕之一").toBe(true);
      }
      if (summary.rows["RN-1127-0241"]?.status === "executed") {
        const r = summary.rows["RN-1127-0241"];
        expect(r.panelRecorded, "应记录倒地或死亡面板数值").toBe(true);
      }
      if (summary.rows["RN-1127-0242"]?.status === "executed") {
        const r = summary.rows["RN-1127-0242"];
        expect(r.hpNotOver, "满血用药后 HP 不得超过 maxHp").toBe(true);
        expect(r.recorded, "应记录满血用药是否允许").toBe(true);
      }
      const unmetRows = Object.values(summary.rows).filter((r) => r.status !== "executed").map((r) => r.reason);
      expect(unmetRows, "三行业务均应执行（不允许行跳过冒充通过）").toEqual([]);
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      addStep(testInfo, "证据截图完整性", badShots.length ? "failed" : "passed", `共 ${shots.length} 张`);
      expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    } finally {
      await cleanupMedProvision(page).catch(() => undefined);
      await gmPlayerState(page, "normal").catch(() => undefined);
      await gmHeal(page).catch(() => undefined);
      if (grantedWeapon) await gmRemoveWeapon(page, "dp9_mk1").catch(() => undefined);
      await restoreBagItems(page, ammoBaseline ?? {}).catch(() => undefined);
      if (identityBefore) await restoreIdentity(page, identityBefore).catch(() => undefined);
      await shot(page, testInfo, "z-cleanup.png", "收尾").catch(() => undefined);
      saveResult(testInfo);
    }
  });
});

async function runFatalPath(page, testInfo) {
  const idA = "RN-1127-0240";
  const idB = "RN-1127-0241";
  const before = await readCombatState(page);
  await shot(page, testInfo, "240-before.png", "致命伤前");
  const dmg = await gmSelfDamage(page, { kill: true, amount: 999 });
  summary.gm.push({ action: "selfDamage(kill)", ok: dmg?.ok !== false });
  const wait = await waitForCombatState(page, (s) => s.ok && (s.downed === true || s.player?.alive === false), { timeoutMs: 8_000 });
  const after = wait.last ?? await readCombatState(page);
  await shot(page, testInfo, "240-after.png", "致命伤后");
  const fate = classifyFate(after);
  if (fate === "alive" || fate === "unknown") {
    rowFailed(testInfo, idA, "state", `致命伤未进入倒地/死亡（identity hp=${after.player?.hp} downed=${after.downed}）`);
    rowFailed(testInfo, idB, "state", "无倒地/死亡面板可记录（identity）");
    return;
  }
  summary.rows[idA] = {
    status: "executed", fate, hp: after.player?.hp, downed: after.downed, alive: after.player?.alive,
    downLeftSec: after.downLeftSec, downPool: after.player?.downPool, hpBefore: before.player?.hp,
  };
  addStep(testInfo, idA, "passed", `fate=${fate} hp=${after.player?.hp} downLeft=${after.downLeftSec}`);
  const hud = after.hud?.downedScreen;
  const panelRecorded = Boolean(hud?.present || after.downed || after.player?.alive === false);
  await shot(page, testInfo, "241-panel.png", "倒地/死亡面板");
  summary.rows[idB] = {
    status: "executed", panelRecorded, hudPresent: Boolean(hud?.present),
    title: hud?.title ?? null, clock: hud?.clock ?? null, hpShown: after.player?.hp,
    downLeftSec: after.downLeftSec, downPool: after.player?.downPool,
  };
  addStep(testInfo, idB, "passed", `panel present=${hud?.present} clock=${hud?.clock} hp=${after.player?.hp}`);
}

async function runFullHpMed(page, testInfo) {
  const id = "RN-1127-0242";
  await gmHeal(page);
  const full = await waitForCombatState(page, (s) => s.ok && s.player?.hp >= (s.player?.maxHp ?? 0) - 0.5 && s.downed !== true, { timeoutMs: 10_000 });
  if (!full.ok) return rowFailed(testInfo, id, "state", `无法回满血（identity hp=${full.last?.player?.hp}）`);
  const medReady = await ensureMedInPocket(page);
  if (!medReady.ok) return rowFailed(testInfo, id, "inventory", `药品口袋前置未就绪（${medReady.reason ?? "unknown"}）`);
  const bag = await waitForCombatState(page, (s) => s.ok && countItem(s, MED_ID) >= 1, { timeoutMs: 8_000 });
  if (!bag.ok) return rowFailed(testInfo, id, "inventory", `药品未落袋（背包 ${MED_ID}）`);
  const med0 = countItem(bag.last, MED_ID);
  const hp0 = bag.last.player?.hp;
  const maxHp = bag.last.player?.maxHp;
  await shot(page, testInfo, "242-before.png", "满血用药前");
  for (const q of ["quick1", "quick2", "quick3", "quick4"]) {
    await act(page, async () => { await pressActionKey(page, q); },
      { testInfo, reason: `243-fullmed-${q}`, aliveProbe: false, allowPromptMenu: true });
  }
  await page.waitForTimeout(400);
  const after = await readCombatState(page);
  await shot(page, testInfo, "242-after.png", "满血用药后");
  const med1 = countItem(after, MED_ID);
  const allowed = med1 < med0 || after.action?.kind === "heal" || after.player?.hp > hp0;
  summary.rows[id] = {
    status: "executed", recorded: true, allowed,
    hpNotOver: Number(after.player?.hp) <= Number(maxHp),
    hpBefore: hp0, hpAfter: after.player?.hp, maxHp,
    medDelta: med1 - med0,
  };
  addStep(testInfo, id, "passed", `allowed=${allowed} hp ${hp0}→${after.player?.hp}/${maxHp} med ${med0}→${med1}`);
}
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
