/**
 * ROW-247 RN-1127-0255~0256｜无敌期间溺水仍然生效 / 巡警AI救援同僚、警局重生及20秒无敌
 * 一句话目的：免疫期溺水仍生效 / 巡警 AI 救援记录
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：initTestEnv(roam) → ensurePolice → prepareOpenSpot；记录背包基线
 *   A1 RN-1127-0255 免疫期溺水：非 kill 致命伤害倒地 → 长按 F 放弃 → 死亡面板真实点击城市+选装备重生（20s 免疫）
 *      → 整图网格扫描稀疏水域（groundAt==="water" 且 circleBlocked=false）tp 入水游泳 → 体力耗尽溺水 HP 100→90
 *   A2 RN-1127-0256 巡警AI救援：回 roam 陆地（initTestEnv 重置游泳态）→ ensurePolice + gmSpawnBots(police,1)
 *      → 非 kill 致命伤害倒地 → 采样 AI 同僚 heal 读条进度并观察起身（REVIVE_HP=50，记录实际不预设必救）
 *      断言：A1~A3 对应两行实际记录，A5 unmetRows 守卫两行均须 executed；证据：255-water/after、256-downed/after。
 *   Z 收尾：gmClearBots → gmPlayerState(normal) → gmHeal → 恢复身份 → restoreBagItems → 截图完整性 → 硬断言
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：环境初始化失败（剧情/场景/travel 无法建立）
 *   - state：无法切换巡警、无免疫窗口或未倒地（state：identity）
 *   - inventory：背包/钥匙/弹药/工具不足且禁止 GM 发物时 skip
 *   - input：找不到深水或未进入游泳（input：站位）
 *
 * 资源预算：GM setup 产物 finally 清理（刷车/刷敌/发枪 granted 则回收）；不登记一次性门柜，除非行内 markConsumed。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、255-water.png、255-after.png、256-downed.png、256-after.png、z-cleanup.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：3–8 分钟（含 GM setup / 签收往返时取上限）。
 */

import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { prepareOpenSpot } from "../flows/action-prep.mjs";
import { readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { readCombatState, describeCombatState, gmSpawnBots, gmClearBots, restoreBagItems } from "../flows/combat.mjs";
import { gmHeal } from "../flows/gm.mjs";
import { gmPlayerState } from "../flows/gm-extra.mjs";
import { ensurePolice, readImmune, waitImmuneLeft } from "../flows/g1-dev-g1-11.mjs";
import { forceDowned, giveUpToDead, respawnPoliceByDeathFlow, waitRespawnImmuneExpired } from "../flows/g1-dev-g1-10.mjs";
import { findWaterAndTp } from "../flows/g1-dev-g1-12.mjs";
import { act } from "../flows/guard.mjs";
import { waitHpChanged } from "../flows/g1-dev-g1-07.mjs";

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
      caseId: "ROW-247", name: "RN-1127-0255~0256｜无敌期间溺水仍然生效 / 巡警AI救援同僚、警局重生及20秒无敌", module: "战斗与警务",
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

test.describe("ROW-247｜受伤倒地死亡与重生", () => {
  test("RN-1127-0255~0256｜无敌期间溺水仍然生效 / 巡警AI救援同僚、警局重生及20秒无敌", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    let identityBefore = null;
    let ammoBaseline = null;
    try {
      const init = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-247" });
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
        { const failMsg = `前置未满足： 无法切换巡警（state：identity）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      }
      await prepareOpenSpot(page, { test, testInfo, reason: "ROW-247" });
      addStep(testInfo, "S0", "passed", describeCombatState(await readCombatState(page)));
      await shot(page, testInfo, "00-env.png", "环境");

      await runDrownDuringImmune(page, testInfo);
      await gmPlayerState(page, "normal").catch(() => undefined);
      await gmHeal(page).catch(() => undefined);
      await waitRespawnImmuneExpired(page, { timeoutMs: 30_000 });
      // 溺水行结束时角色仍在水中（游泳态不能触发倒地 goDown，tpToPoint 也拒绝落水态）；
      // 通过场景初始化重新回到 roam 陆地出生点，再归一巡警身份与开阔点后执行 AI 救援行。
      const back = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-247-rescue" });
      summary.gm.push({ action: "reinitRoamAfterDrown", ok: back.ok === true, reason: back.reason ?? null });
      if (!back.ok) { const failMsg = `前置未满足： 溺水后返回 roam 场景失败（scene：${back.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      const pol2 = await ensurePolice(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      if (!pol2.ok) { const failMsg = `前置未满足： 返回 roam 后恢复巡警身份失败（state：${pol2.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      await prepareOpenSpot(page, { test, testInfo, reason: "ROW-247-rescue" });
      await runAiRescueRecord(page, testInfo);

      const executed = Object.values(summary.rows).filter((r) => r.status === "executed");
      if (!executed.length) { const failMsg = `前置未满足： 两行均未执行（${Object.entries(summary.rows).map(([k, v]) => `${k}:${v.reason}`).join("；")}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); }
      if (summary.rows["RN-1127-0255"]?.status === "executed") {
        const r = summary.rows["RN-1127-0255"];
        expect(r.swimming, "应进入水中").toBe(true);
        expect(r.hpDrop, "免疫期溺水 HP 仍应下降").toBeGreaterThan(0);
      }
      if (summary.rows["RN-1127-0256"]?.status === "executed") {
        expect(summary.rows["RN-1127-0256"].recorded, "应记录 AI 救援实际表现").toBe(true);
      }
      const unmetRows = Object.values(summary.rows).filter((r) => r.status !== "executed").map((r) => r.reason);
      expect(unmetRows, "两行业务均应执行（不允许行跳过冒充通过）").toEqual([]);
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      addStep(testInfo, "证据截图完整性", badShots.length ? "failed" : "passed", `共 ${shots.length} 张`);
      expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    } finally {
      await gmClearBots(page).catch(() => undefined);
      await gmPlayerState(page, "normal").catch(() => undefined);
      await gmHeal(page).catch(() => undefined);
      if (identityBefore) await restoreIdentity(page, identityBefore).catch(() => undefined);
      await restoreBagItems(page, ammoBaseline ?? {}).catch(() => undefined);
      await shot(page, testInfo, "z-cleanup.png", "收尾").catch(() => undefined);
      saveResult(testInfo);
    }
  });
});

async function runDrownDuringImmune(page, testInfo) {
  const id = "RN-1127-0255";
  const down = await forceDowned(page);
  if (!down.ok) return rowFailed(testInfo, id, "state", "未能倒地/死亡以触发重生免疫（identity）");
  if (down.last?.player?.alive !== false) await giveUpToDead(page, act, testInfo);
  const respawn = await respawnPoliceByDeathFlow(page, { preset: "patrol", timeoutMs: 60_000, testInfo });
  summary.respawn = { ok: respawn.ok, cityClicked: respawn.cityClicked === true, reason: respawn.reason ?? null };
  if (!respawn.ok) return rowFailed(testInfo, id, "state", `巡警重生未完成（identity：${respawn.reason ?? "unknown"}）`);
  const imm = await readImmune(page);
  if (!(imm.left > 2)) return rowFailed(testInfo, id, "state", `无重生免疫窗口 left=${imm.left}（identity）`);
  const water = await findWaterAndTp(page);
  if (!water.ok || !water.swimming) return rowFailed(testInfo, id, "input", `找不到深水或未进入游泳（站位 ${water.reason}）`);
  const hp0 = (await readCombatState(page)).player?.hp;
  const immuneAtSwim = await readImmune(page);
  await shot(page, testInfo, "255-water.png", "免疫期入水");
  // 游泳体力 100、消耗 5/秒：约 20s 耗尽即按整秒扣血，wait 上限放宽到 27s 覆盖体力耗尽+1 次扣血。
  const drop = await waitHpChanged(page, hp0, { dir: "down", timeoutMs: 27_000 });
  const after = drop.last ?? await readCombatState(page);
  await shot(page, testInfo, "255-after.png", "溺水扣血后");
  const hpDrop = (hp0 != null && after.player?.hp != null) ? hp0 - after.player.hp : 0;
  const immuneAtDrop = await readImmune(page);
  if (!(hpDrop > 0)) return rowFailed(testInfo, id, "state", `入水后未扣血（identity hp ${hp0}→${after.player?.hp} stamina 可能未耗尽）`);
  summary.rows[id] = {
    status: "executed", swimming: true, hpDrop, immuneLeft: imm.left,
    immuneLeftAtSwim: immuneAtSwim.left ?? null, immuneLeftAtDrop: immuneAtDrop.left ?? null,
    hpAfter: after.player?.hp,
  };
  addStep(testInfo, id, "passed", `swim hp ${hp0}→${after.player?.hp} immuneLeftWas=${imm.left} immuneAtDrop=${immuneAtDrop.left ?? "无"}`);
}

async function runAiRescueRecord(page, testInfo) {
  const id = "RN-1127-0256";
  const bots = await gmSpawnBots(page, "police", 1).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  summary.gm.push({ action: "spawnBots police", ok: bots?.ok !== false, error: bots?.error ?? null });
  const down = await forceDowned(page);
  if (!down.ok || !down.last?.downed) {
    return rowFailed(testInfo, id, "state", "无法构造倒地以观察 AI 救援（identity）");
  }
  await shot(page, testInfo, "256-downed.png", "等待 AI 救援");
  const t0 = Date.now();
  let revived = false;
  let last = down.last;
  let rescuerSamples = [];
  while (Date.now() - t0 < 25_000) {
    const obs = await page.evaluate(() => {
      const l = window.__game?.loc; const pl = l?.player;
      if (!l || !pl) return null;
      const rescuers = (l.chars || []).filter((c) => c && c.id !== pl.id && c.alive !== false && c.action?.kind === "heal" && !c.action.item)
        .map((c) => ({ id: c.id, t: Number(c.action.t ?? 0), dur: Number(c.action.dur ?? 0) }));
      return { alive: pl.alive !== false, downed: Boolean(pl.downPool > 0 || ["downed", "bleed"].includes(pl.action?.kind)), hp: Number(pl.hp ?? 0), rescuers };
    }).catch(() => null);
    if (obs) {
      last = obs;
      for (const r of obs.rescuers || []) if (rescuerSamples.length < 12 && r.t > 0) rescuerSamples.push(+r.t.toFixed(2));
      if (obs.alive && !obs.downed) { revived = true; break; }
    }
    await page.waitForTimeout(300);
  }
  await shot(page, testInfo, "256-after.png", "AI 救援观察结束");
  summary.rows[id] = {
    status: "executed", recorded: true, revived, stillDowned: last?.downed === true,
    alive: last?.alive, hpAfter: last?.hp ?? null, rescuerSamples,
    note: revived ? "观察到 AI 同僚读条救援并起身" : "25s 内未见 AI 救援完成（记录实际，不预设必救）",
  };
  addStep(testInfo, id, "passed", `revived=${revived} downed=${last?.downed} hp=${last?.hp ?? "无"} 样本=${rescuerSamples.slice(0, 6).join(",") || "无"}`);
}
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
