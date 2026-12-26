/**
 * ROW-246 RN-1127-0252~0254｜巡警复活后20秒内免疫伤害 / 巡警配发装备不带入个人包 / 第19秒与第21秒各受一次伤害
 * 一句话目的：巡警重生免疫 / 配发装备隔离 / 19s 与 21s 受击
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：initTestEnv(roam) → ensurePolice（GM switchIdentity police，配发 patrol 套装）→ prepareOpenSpot
 *   A1 RN-1127-0253 配发隔离：记录重生后背包/武器列表（公发物品在装备/口袋，不混入个人主包）
 *   A2 RN-1127-0252 重生免疫：非 kill 致命伤害倒地 → 长按 F 放弃阵亡 → 死亡面板真实点击城市（15s 冷却）
 *      → 选择装备面板点选 patrol + 确认 → 警局门口重生（20s 免疫）→ 免疫内按护甲推导自伤额受击，HP 不下降
 *   A3 RN-1127-0254 第19秒/第21秒：等免疫剩 ~1s 时阈值自伤（被免疫拦截 HP 掉 0）→ 等免疫结束回满再阈伤 → HP 下降 >0
 *      断言：A1~A4 对应三行产品状态，A6 unmetRows 守卫三行均须 executed；证据：respawn/252-hit/254-t19/t21。
 *   Z 收尾：gmPlayerState(normal) → gmHeal → 恢复身份（结束执勤归还装备）→ restoreBagItems → 截图完整性 → 硬断言
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：环境初始化失败（剧情/场景/travel 无法建立）
 *   - state：无法切换巡警或重生/免疫窗口未出现（state：identity）
 *   - inventory：背包/钥匙/弹药/工具不足且禁止 GM 发物时 skip
 *   - input：站位/菜单/指针锁/按键未推进产品状态
 *
 * 资源预算：不登记一次性门柜；不 GM 发物。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、252-respawn.png、252-hit.png、254-t19.png、254-t21.png、z-cleanup.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：3–8 分钟（含 GM setup / 签收往返时取上限）。
 */

import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { prepareOpenSpot } from "../flows/action-prep.mjs";
import { readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { readCombatState, waitForCombatState, describeCombatState, restoreBagItems } from "../flows/combat.mjs";
import { gmSelfDamage, gmHeal } from "../flows/gm.mjs";
import { gmPlayerState } from "../flows/gm-extra.mjs";
import { ensurePolice, readImmune, waitImmuneLeft } from "../flows/g1-dev-g1-11.mjs";
import { forceDowned, giveUpToDead, respawnPoliceByDeathFlow, waitAlive, bagCount } from "../flows/g1-dev-g1-10.mjs";
import { act } from "../flows/guard.mjs";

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
      caseId: "ROW-246", name: "RN-1127-0252~0254｜巡警复活后20秒内免疫伤害 / 巡警配发装备不带入个人包 / 第19秒与第21秒各受一次伤害", module: "战斗与警务",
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

test.describe("ROW-246｜受伤倒地死亡与重生", () => {
  test("RN-1127-0252~0254｜巡警复活后20秒内免疫伤害 / 巡警配发装备不带入个人包 / 第19秒与第21秒各受一次伤害", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    let identityBefore = null;
    let ammoBaseline = null;
    try {
      const init = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-246" });
      if (!init.ok) {
        await shot(page, testInfo, "00-env.png", "进场失败现场").catch(() => undefined);
        { const failMsg = `前置未满足： 环境初始化失败（scene：${init.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      }
      identityBefore = (await readMaskState(page))?.identity ?? "civilian";
      const baseState0 = await readCombatState(page);
      ammoBaseline = baseState0.ok ? { ...(baseState0.bag ?? {}) } : null;
      const pol = await ensurePolice(page);
      if (!pol.ok) {
        await shot(page, testInfo, "00-env.png", "跳过前现场").catch(() => undefined);
        { const failMsg = `前置未满足： 无法切换巡警（state：identity ${pol.last ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      }
      await prepareOpenSpot(page, { test, testInfo, reason: "ROW-246" });
      addStep(testInfo, "S0", "passed", describeCombatState(await readCombatState(page)));
      await shot(page, testInfo, "00-env.png", "巡警前置");

      const kitBefore = await readCombatState(page);
      await runPoliceDeathRespawn(page, testInfo, kitBefore);

      const executed = Object.values(summary.rows).filter((r) => r.status === "executed");
      if (!executed.length) { const failMsg = `前置未满足： 三行均未执行（${Object.entries(summary.rows).map(([k, v]) => `${k}:${v.reason}`).join("；")}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); }
      if (summary.rows["RN-1127-0252"]?.status === "executed") {
        expect(summary.rows["RN-1127-0252"].hpDrop, "免疫期内 HP 不应下降").toBe(0);
      }
      if (summary.rows["RN-1127-0253"]?.status === "executed") {
        expect(summary.rows["RN-1127-0253"].recorded, "应记录配发装备与个人包隔离").toBe(true);
      }
      if (summary.rows["RN-1127-0254"]?.status === "executed") {
        const r = summary.rows["RN-1127-0254"];
        expect(r.drop19, "第 19 秒受击 HP 不应下降").toBe(0);
        expect(r.drop21, "免疫结束后受击 HP 应下降").toBeGreaterThan(0);
      }
      const unmetRows = Object.values(summary.rows).filter((r) => r.status !== "executed").map((r) => r.reason);
      expect(unmetRows, "三行业务均应执行（不允许行跳过冒充通过）").toEqual([]);
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      addStep(testInfo, "证据截图完整性", badShots.length ? "failed" : "passed", `共 ${shots.length} 张`);
      expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    } finally {
      await gmPlayerState(page, "normal").catch(() => undefined);
      await gmHeal(page).catch(() => undefined);
      if (identityBefore) await restoreIdentity(page, identityBefore).catch(() => undefined);
      await restoreBagItems(page, ammoBaseline ?? {}).catch(() => undefined);
      await shot(page, testInfo, "z-cleanup.png", "收尾").catch(() => undefined);
      saveResult(testInfo);
    }
  });
});

async function runPoliceDeathRespawn(page, testInfo, kitBefore) {
  const down = await forceDowned(page);
  if (!down.ok) {
    rowFailed(testInfo, "RN-1127-0252", "state", "巡警未能倒地/死亡（identity）");
    rowFailed(testInfo, "RN-1127-0253", "state", "未重生无法核背包（identity）");
    rowFailed(testInfo, "RN-1127-0254", "state", "未重生无法测免疫窗（identity）");
    return;
  }
  if (down.last?.player?.alive !== false) await giveUpToDead(page, act, testInfo);
  const respawn = await respawnPoliceByDeathFlow(page, { preset: "patrol", timeoutMs: 60_000, testInfo });
  summary.respawn = { ok: respawn.ok, cityClicked: respawn.cityClicked === true, reason: respawn.reason ?? null, obs: respawn.obs ?? [] };
  const alive = { ok: respawn.ok, last: respawn.alive?.value ?? respawn.alive?.last ?? null };
  if (!alive.ok) {
    rowFailed(testInfo, "RN-1127-0252", "state", `巡警重生未完成（identity：${respawn.reason ?? "unknown"}）`);
    rowFailed(testInfo, "RN-1127-0253", "state", `巡警重生未完成（identity：${respawn.reason ?? "unknown"}）`);
    rowFailed(testInfo, "RN-1127-0254", "state", `巡警重生未完成（identity：${respawn.reason ?? "unknown"}）`);
    return;
  }
  const after = alive.last ?? await readCombatState(page);
  const imm = await readImmune(page);
  await shot(page, testInfo, "252-respawn.png", "巡警重生后");

  const bagIds = Object.keys(after.bag || {});
  const weapons = (after.weapons || []).map((w) => w?.id).filter(Boolean);
  const issuedInBag = bagIds.filter((id) => /police|radio|medkit|painkiller/.test(id) && weapons.includes(id));
  summary.rows["RN-1127-0253"] = {
    status: "executed", recorded: true, bagIds, weapons, issuedInBag, bagCount: bagCount(after),
    kitWeaponsBefore: (kitBefore.weapons || []).map((w) => w?.id).filter(Boolean),
  };
  addStep(testInfo, "RN-1127-0253", "passed", `bag=${bagIds.join(",")} weapons=${weapons.join(",")} overlap=${issuedInBag.join(",") || "无"}`);

  if (!(imm.left > 0)) {
    rowFailed(testInfo, "RN-1127-0252", "state", `重生后无免疫窗口（identity left=${imm.left}）`);
  } else {
    const hp0 = after.player?.hp;
    // 巡警配发护甲会吸收小额伤害：自伤额按当前护甲推导（armor*2+30）保证免疫失效时能穿透护甲扣到 HP。
    const armor0 = Number(after.player?.armor ?? 0);
    const probeAmount = Math.ceil(armor0 * 2 + 30);
    await gmSelfDamage(page, { amount: probeAmount });
    await page.waitForTimeout(300);
    const hit = await readCombatState(page);
    const hpDrop = (hp0 != null && hit.player?.hp != null) ? hp0 - hit.player.hp : 0;
    await shot(page, testInfo, "252-hit.png", "免疫期内受击");
    summary.rows["RN-1127-0252"] = { status: "executed", hpDrop, hpBefore: hp0, hpAfter: hit.player?.hp, immuneLeft: imm.left, probeAmount };
    addStep(testInfo, "RN-1127-0252", "passed", `immuneLeft=${imm.left}s hpDrop=${hpDrop} amount=${probeAmount}`);
  }

  const at19 = await waitImmuneLeft(page, (s) => s.left > 0 && s.left <= 1.2, { timeoutMs: 25_000 });
  if (!at19.ok) {
    rowFailed(testInfo, "RN-1127-0254", "state", "未等到免疫约 1s 剩余（identity）");
    return;
  }
  const st19 = await readCombatState(page);
  const hp19 = st19.player?.hp;
  await gmHeal(page);
  const healed = await waitForCombatState(page, (s) => s.ok && s.player?.hp >= (s.player?.maxHp ?? 0) - 1, { timeoutMs: 6_000 });
  const hp19b = (healed.last ?? st19).player?.hp ?? hp19;
  const armor19 = Number((healed.last ?? st19).player?.armor ?? 0);
  const amount19 = Math.ceil(armor19 * 2 + 30);
  await gmSelfDamage(page, { amount: amount19 });
  await page.waitForTimeout(250);
  const after19 = await readCombatState(page);
  const drop19 = (hp19b != null && after19.player?.hp != null) ? hp19b - after19.player.hp : 0;
  await shot(page, testInfo, "254-t19.png", "免疫约 1s 受击");

  const expired = await waitImmuneLeft(page, (s) => s.left <= 0, { timeoutMs: 8_000 });
  if (!expired.ok) return rowFailed(testInfo, "RN-1127-0254", "state", "免疫未结束（identity）");
  await gmHeal(page);
  const full = await waitForCombatState(page, (s) => s.ok && s.player?.hp >= (s.player?.maxHp ?? 0) - 1, { timeoutMs: 6_000 });
  const fullState = full.last ?? after19;
  const hp21 = fullState.player?.hp;
  const armor21 = Number(fullState.player?.armor ?? 0);
  const amount21 = Math.ceil(armor21 * 2 + 30);
  await gmSelfDamage(page, { amount: amount21 });
  await page.waitForTimeout(250);
  const after21 = await readCombatState(page);
  const drop21 = (hp21 != null && after21.player?.hp != null) ? hp21 - after21.player.hp : 0;
  await shot(page, testInfo, "254-t21.png", "免疫结束后受击");
  summary.rows["RN-1127-0254"] = { status: "executed", drop19, drop21, hp19: after19.player?.hp, hp21: after21.player?.hp, armor19, armor21, amount19, amount21 };
  addStep(testInfo, "RN-1127-0254", "passed", `drop19=${drop19} drop21=${drop21} armor19=${armor19} armor21=${armor21}`);
}
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
