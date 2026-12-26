/**
 * ROW-265 RN-1127-0503~0505｜解锁文档指定私家车节点 / 无房屋角色尝试购买 / 购买后从停车终端召车并驾驶
 * 一句话目的：黑市载具节点解锁（solano）/ 无房屋购买被拒且不扣款 / 购车后停车终端召唤并驾驶。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置：initTestEnv(motel) → guide.skip（跳过序章解锁莱尼黑市）→ GM 租地/补现金作前置（GM 记录在 summary.gm）
 *   A1 RN-1127-0503：
 *      前置：有房屋（GM rent1 租一级地块，homes.house=true）与足够热钱（GM cash 待领快递柜 → 离场重进签收）
 *      动作：economy.research {id:"solano"}（产品命令 + toast/状态轮询）→ 读 p.tree / p.cash
 *      断言：① solano 节点已在产品研究树中（unlocked=true）② 源码节点价格 $50,000（node.research）
 *      证据：503-after.png
 *   A2 RN-1127-0504：
 *      前置：GM base_clear_estate 清房屋并重进 motel 同步（homes.house=false, plotId=null）
 *      动作：真实站位到莱尼柜台（prepareCityLootStand）→ economy.buy 购买 solano
 *      断言：① 产品返回「购买私家车需要房屋」（未购得）② 余额/车辆数均未变化（未误扣款）
 *      证据：504-after.png
 *   A3 RN-1127-0505：
 *      前置：GM rent1 重建房屋并重进同步；GM 补足热钱（GM cash 签收）使余额 ≥ $200,000
 *      动作：近莱尼柜台 economy.buy 购 solano（读余额扣款与名下车 uid）→ 停车终端 ctl.interact summon 召唤实车 →
 *            真实上车 → W 驾驶 2 秒，读位移与 HUD/车辆定义名
 *      断言：① 购车成功且扣款 $200,000 ② 名下有 solano 且场景出现对应 uid 实车 ③ 能上车并驶离（位移 > 0.4m）
 *            ④ 车辆定义名/HUD 名称为「星澜 S4 轿车」（solano）
 *      证据：505-buy.png、505-summon.png、505-after.png
 *   Z 收尾：留痕 GM 前置（房屋/现金/车辆）；截图完整性 → 硬断言 → 三行均须 executed。
 *
 * 前置 / skip 条件（全部 前置未满足；整链 skip 仅限环境初始化失败）：
 *   - scene：initTestEnv(motel) 失败（剧情/场景/travel 无法建立）
 *   - state：莱尼柜台不可达、房屋状态同步失败、购车/召唤/上车/驾驶任一产品状态未达成（行不 skip，由硬断言失败暴露）
 *
 * 资源预算：GM 前置：cash（待领签收后用于研究/购车）、rent1（房屋前置）、base_clear_estate（构造无房屋状态，测试后 rent1 恢复）；
 *          购得 solano 为产品购买产物（保留供 0506/0508 与后续跑测使用）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、503-after.png、504-after.png、505-buy.png、505-summon.png、505-after.png、z-cleanup.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：5–8 分钟（含 GM 现金签收往返与财产清空重进）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { act } from "../flows/guard.mjs";
import { gmRunCommand, reenterSceneForClaim } from "../flows/gm.mjs";
import { boardVehicleDef } from "../flows/g2-dev-g2-02.mjs";
import { holdDrive } from "../flows/g2-dev-g2-01.mjs";
import { readVehicleCaseState } from "../flows/vehicle-case.mjs";
import {
  L1_VEHICLE_NODE, readTreeVehicle, researchNode, tryBuyVehicle,
  ensureNearLenny, gmGrantCashAndClaim, summonOwnedVehicle, readVehicleHud,
} from "../flows/g2-dev-g2-15.mjs";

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

const SCENE_ID = "motel";
const steps = [];
const shots = [];
const summary = { rows: {}, gm: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-265", name: "RN-1127-0503~0505｜解锁文档指定私家车节点 / 无房屋角色尝试购买 / 购买后从停车终端召车并驾驶", module: "基地经营与黑市劫案",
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

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-265｜私家车", () => {
  test("RN-1127-0503~0505｜解锁文档指定私家车节点 / 无房屋角色尝试购买 / 购买后从停车终端召车并驾驶", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    try {
      const init = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-265" });
      if (!init.ok) { const failMsg = `前置未满足： 环境初始化失败（scene：${init.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      await shot(page, testInfo, "00-env.png", "火烈鸟礁");
      // 解锁莱尼黑市/商店交互（产品 skip 教程命令，仅前置）。
      const skipGuide = await page.evaluate(() => {
        try { const r = window.__game.act("guide.skip", {}); return { ok: !r, ret: r ?? null }; } catch (e) { return { ok: false, reason: String(e?.message ?? e) }; }
      }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      summary.gm.push({ action: "guide.skip", ok: skipGuide?.ok !== false, ret: skipGuide?.ret ?? null });
      await page.waitForTimeout(700);

      const before = await readTreeVehicle(page);
      // A1 RN-1127-0503：有房屋 + 足够热钱 → 解锁 solano 一级节点（价格/等级来自产品源码 tree.ts）。
      if (!before.homeHouse) {
        const rent = await gmRunCommand(page, "rent1").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        summary.gm.push({ action: "rent1 研究前置房屋", ok: rent?.ok === true, data: rent?.data ?? null, error: rent?.error ?? null });
        const re = await reenterSceneForClaim(page, { locId: SCENE_ID, timeoutMs: 60_000 });
        summary.gm.push({ action: "reenter 同步房屋", ok: re.ok === true, reason: re.reason ?? null });
        await page.waitForTimeout(700);
      }
      let st = await readTreeVehicle(page);
      const researchCost = Number(L1_VEHICLE_NODE.research ?? 50000);
      if (Number(st.cash ?? 0) < researchCost) {
        const need = researchCost - Number(st.cash ?? 0) + 10_000;
        const cash = await gmGrantCashAndClaim(page, need, { locId: SCENE_ID });
        summary.gm.push({ action: `GM cash ${need} 签收（研究前置）`, ok: cash.ok === true, stage: cash.stage, cashBefore: cash.cashBefore ?? null, cashAfter: cash.cashAfter ?? null, error: cash.error ?? cash.reason ?? null });
        await page.waitForTimeout(600);
      }
      st = await readTreeVehicle(page);
      const already = (st.tree || []).includes(L1_VEHICLE_NODE.id);
      const res = await researchNode(page, L1_VEHICLE_NODE.id);
      const after = await readTreeVehicle(page);
      await shot(page, testInfo, "503-after.png", "研究节点");
      const unlocked = (after.tree || []).includes(L1_VEHICLE_NODE.id);
      summary.rows["RN-1127-0503"] = {
        status: "executed",
        node: L1_VEHICLE_NODE,
        res, unlocked, already,
        cashBefore: st.cash, cashAfter: after.cash,
        homeHouse: after.homeHouse, plot: after.plot,
        note: "CSV 马兹拉/卡洛拉 → solano $50000 level1；GM 前置：rent1 房屋 + GM cash 热钱（待领签收）",
      };
      addStep(testInfo, "RN-1127-0503", unlocked ? "passed" : "failed", `research ok=${res.ok} err=${res.error} unlocked=${unlocked} already=${already} cash ${st.cash}→${after.cash}`);

      // A2 RN-1127-0504：清房屋 → 重进同步 → 莱尼柜台前购车被房屋条件阻挡且不扣款。
      const clear = await gmRunCommand(page, "base_clear_estate").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      summary.gm.push({ action: "base_clear_estate 构造无房屋", ok: clear?.ok === true, data: clear?.data ?? null, error: clear?.error ?? null });
      await page.waitForTimeout(1_000);
      const reInit = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-265-no-house" });
      if (!reInit.ok) { const failMsg = `前置未满足： 清房屋后重进 motel 失败（scene：${reInit.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      await page.waitForTimeout(400);
      const stNoHouse = await readTreeVehicle(page);
      const near = await ensureNearLenny(page);
      const buyNoHouse = await tryBuyVehicle(page, L1_VEHICLE_NODE.id, 200000);
      await shot(page, testInfo, "504-after.png", "无房屋购买");
      const houseBlock = buyNoHouse.bought !== true && /房屋/.test(String(buyNoHouse.error ?? ""));
      const noDeduct = buyNoHouse.after.cash === buyNoHouse.before.cash && buyNoHouse.after.owned === buyNoHouse.before.owned;
      summary.rows["RN-1127-0504"] = {
        status: "executed", houseBlock, noDeduct, buy: buyNoHouse, nearLenny: near.ok,
        homeHouse: stNoHouse.homeHouse, homes: stNoHouse.homes, cash: stNoHouse.cash,
        note: "无房屋（homes.house=false）在莱尼柜台购车：产品返回「购买私家车需要房屋」，余额/持有车辆未变化",
      };
      addStep(testInfo, "RN-1127-0504", houseBlock && noDeduct ? "passed" : "failed", `houseBlock=${houseBlock} noDeduct=${noDeduct} err=${buyNoHouse.error}`);

      // A3 RN-1127-0505：恢复房屋 + 补足热钱 → 购车成功 → 停车终端召唤 → 上车驾驶 → HUD/名称核对。
      const rent2 = await gmRunCommand(page, "rent1").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      summary.gm.push({ action: "rent1 购车前置房屋", ok: rent2?.ok === true, data: rent2?.data ?? null, error: rent2?.error ?? null });
      await page.waitForTimeout(700);
      const reHouse = await reenterSceneForClaim(page, { locId: SCENE_ID, timeoutMs: 60_000 });
      summary.gm.push({ action: "reenter 同步房屋", ok: reHouse.ok === true, reason: reHouse.reason ?? null });
      await page.waitForTimeout(600);
      st = await readTreeVehicle(page);
      if (Number(st.cash ?? 0) < 200000) {
        const need = 200000 - Number(st.cash ?? 0) + 10_000;
        const cash = await gmGrantCashAndClaim(page, need, { locId: SCENE_ID });
        summary.gm.push({ action: `GM cash ${need} 签收（购车前置）`, ok: cash.ok === true, stage: cash.stage, cashBefore: cash.cashBefore ?? null, cashAfter: cash.cashAfter ?? null, error: cash.error ?? cash.reason ?? null });
        await page.waitForTimeout(600);
      }
      const near2 = await ensureNearLenny(page);
      const buy = await tryBuyVehicle(page, L1_VEHICLE_NODE.id, 200000);
      await shot(page, testInfo, "505-buy.png", "购车后");
      const deducted = buy.bought === true && buy.before.cash - buy.after.cash === 200000;
      const ownedUid = buy.uid ?? null;
      const summoned = ownedUid ? await summonOwnedVehicle(page, { defId: L1_VEHICLE_NODE.id }) : { ok: false, reason: "no-uid" };
      await shot(page, testInfo, "505-summon.png", "召唤后");
      let boarded = { ok: false, reason: "not-summoned" };
      let moved = 0;
      let ridingName = null;
      let ridingDefId = null;
      let hud = null;
      if (summoned.ok) {
        boarded = await boardVehicleDef(page, act, testInfo, L1_VEHICLE_NODE.id, summary.gm).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        if (boarded.ok) {
          const a = await readVehicleCaseState(page);
          const r0 = a.riding;
          await holdDrive(page, act, testInfo, "carForward", 2000, "265-solano-w");
          const c = await readVehicleCaseState(page);
          const r1 = c.riding;
          moved = r0 && r1 ? Math.hypot(r1.x - r0.x, r1.z - r0.z) : 0;
          ridingName = r1?.name ?? r1?.defId ?? null;
          ridingDefId = r1?.defId ?? null;
          hud = await readVehicleHud(page).catch(() => null);
        }
      }
      await shot(page, testInfo, "505-after.png", "驾驶后");
      const nameOk = ridingDefId === L1_VEHICLE_NODE.id && ridingName === "星澜 S4 轿车";
      const drove = boarded.ok === true && moved > 0.4;
      summary.rows["RN-1127-0505"] = {
        status: "executed", bought: buy.bought === true, paid: 200000, deducted,
        cashBefore: buy.before.cash, cashAfter: buy.after.cash, uid: ownedUid,
        summoned: summoned.ok === true, summon: { ok: summoned.ok, via: summoned.via ?? null, live: summoned.live ?? null, reason: summoned.reason ?? null },
        boarded: boarded.ok === true, moved, drove, nameOk, ridingName, ridingDefId, hud,
        nearLenny: near2.ok, note: "购车扣款 200000；停车终端召唤名下 solano 实车；真实上车 W 2s 位移；HUD/定义名核对",
      };
      addStep(testInfo, "RN-1127-0505", buy.bought && deducted && summoned.ok && drove && nameOk ? "passed" : "failed",
        `bought=${buy.bought} deducted=${deducted} summoned=${summoned.ok} drove=${drove} moved=${moved.toFixed(2)} name=${ridingName}`);

      expect(summary.rows["RN-1127-0503"].node.research, "一级节点研究价应为 50000").toBe(50000); // A1
      expect(summary.rows["RN-1127-0503"].unlocked, "solano 节点应已解锁并写入研究树").toBe(true); // A2
      expect(summary.rows["RN-1127-0504"].houseBlock, "无房屋购买应提示需要房屋").toBe(true); // A3
      expect(summary.rows["RN-1127-0504"].noDeduct, "无房屋购买失败不应扣款或增加车辆").toBe(true); // A4
      expect(summary.rows["RN-1127-0505"].bought, "有房屋且有资金时应购车成功").toBe(true); // A5
      expect(summary.rows["RN-1127-0505"].deducted, "购车应扣款 200000").toBe(true); // A6
      expect(summary.rows["RN-1127-0505"].summoned, "停车终端应能召唤名下 solano 实车").toBe(true); // A7
      expect(summary.rows["RN-1127-0505"].drove, "召唤后应能上车并驾驶驶离").toBe(true); // A8
      expect(summary.rows["RN-1127-0505"].nameOk, "车辆定义名/HUD 名称应为星澜 S4 轿车").toBe(true); // A9
      const unmetRows = Object.values(summary.rows).filter((r) => r.status !== "executed").map((r) => r.reason ?? r.status);
      expect(unmetRows, "三行业务均应执行（不允许行跳过冒充通过）").toEqual([]); // A10
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      addStep(testInfo, "证据截图完整性", badShots.length ? "failed" : "passed", `共 ${shots.length} 张`);
      expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]); // A11
    } finally {
      await shot(page, testInfo, "z-cleanup.png", "收尾").catch(() => undefined);
      saveResult(testInfo);
    }
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
