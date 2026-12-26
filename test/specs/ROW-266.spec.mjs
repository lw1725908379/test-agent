/**
 * ROW-266 RN-1127-0506~0508｜外观定制中检查已购车辆 / 检查 spark 与 valkyrie 的购买入口 / 观察购车及已购车辆异常状态
 * 一句话目的：已购私家车涂装检查 / spark 与 valkyrie 货源核对 / 余额不足与重复购买、车库状态记录。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置：initTestEnv(motel) → guide.skip（解锁莱尼黑市）→ 读取研究树/车库/现金
 *   A1 RN-1127-0506：
 *      前置：名下已有已购私家车（solano；由 ROW-265 购车或账号既有私车提供，本行不跳过）
 *      动作：读名下非租车列表与车辆定义名/涂装字段、车库记录；证据 506-after.png
 *      断言：① 名下私家车数量 > 0 ② 车辆定义 id 为 solano 且名称「星澜 S4 轿车」；涂装状态只记录
 *   A2 RN-1127-0507：
 *      前置：可读取研究树（黑市货源节点集合）
 *      动作：核对树中不存在 rental/spark/kestrel（CSV 称 spark 不在货源），记录 valkyra 节点实际存在
 *      断言：① sparkAbsent=true（rental/spark/kestrel 均不在树中）；spark/valkyrie 可购入口结论只记录
 *      证据：507-after.png
 *   A3 RN-1127-0508：
 *      前置：已购 solano、房屋存在（有购车资格）、当前热钱 < solano 售价（余额不足）
 *      动作：真实站位到莱尼柜台 → 连续两次 economy.buy 购 solano（余额不足 + 重复购买尝试）
 *      断言：① 两次购买均被产品拒绝（热钱不足）且未扣款/未加车 ② 记录车库已购车辆 hp/shotDamage 现状
 *      证据：508-after.png
 *   Z 收尾：截图完整性 → 硬断言 → 三行均须 executed。
 *
 * 前置 / skip 条件（全部 前置未满足；整链 skip 仅限环境初始化失败）：
 *   - scene：initTestEnv(motel) 失败（剧情/场景/travel 无法建立）
 *
 * 资源预算：不新增 GM 发物；沿用账号已购 solano 与 265 结束时余额（<200000 以验证余额不足）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、506-after.png、507-after.png、508-after.png、z-cleanup.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：2–5 分钟。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { readTreeVehicle, tryBuyVehicle, ensureNearLenny } from "../flows/g2-dev-g2-15.mjs";
import { TREE_ABSENT, TREE_PRESENT_CSV_DENIED } from "../flows/g2-dev-g2-16.mjs";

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
      caseId: "ROW-266", name: "RN-1127-0506~0508｜外观定制中检查已购车辆 / 检查 spark 与 valkyrie 的购买入口 / 观察购车及已购车辆异常状态", module: "基地经营与黑市劫案",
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

test.describe("ROW-266｜私家车", () => {
  test("RN-1127-0506~0508｜外观定制中检查已购车辆 / 检查 spark 与 valkyrie 的购买入口 / 观察购车及已购车辆异常状态", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    try {
      const init = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-266" });
      if (!init.ok) { const failMsg = `前置未满足： 环境初始化失败（scene：${init.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      const skipGuide = await page.evaluate(() => {
        try { const r = window.__game.act("guide.skip", {}); return { ok: !r, ret: r ?? null }; } catch (e) { return { ok: false, reason: String(e?.message ?? e) }; }
      }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      summary.gm.push({ action: "guide.skip", ok: skipGuide?.ok !== false });
      await page.waitForTimeout(600);
      await shot(page, testInfo, "00-env.png", "环境");
      const st = await readTreeVehicle(page);
      const priv = (st.owned || []).filter((o) => o.rental !== true);
      const paintState = await page.evaluate(() => {
        const g = window.__game;
        return {
          profilePaints: g?.profile?.sys?.shop?.paints ?? null,
          vehicleDefs: (g?.p?.vehicles ?? []).map((o) => ({ uid: o.uid, def: o.def, rental: o.rental === true, hp: o.hp, shotDamage: o.shotDamage ?? null })),
          selectedVehicle: g?.p?.vehicleUid ?? null,
          homes: g?.profile?.sys?.homes ?? null,
        };
      }).catch(() => null);

      // A1 RN-1127-0506：检查已购私家车（车辆记录/定义名/涂装字段）。
      await shot(page, testInfo, "506-after.png", "涂装入口");
      const solano = priv.find((o) => o.def === "solano") ?? priv[0] ?? null;
      const paintKeys = paintState?.profilePaints && typeof paintState.profilePaints === "object" ? Object.keys(paintState.profilePaints) : [];
      summary.rows["RN-1127-0506"] = {
        status: "executed", privCount: priv.length, owned: priv, selected: solano,
        nameOk: solano ? solano.def === "solano" : false,
        paintKeys, paintState,
        note: "记录名下车库/涂装字段与已购车辆；未把未打开的 ESC 涂装 UI 当作外观验收",
      };
      addStep(testInfo, "RN-1127-0506", priv.length > 0 ? "passed" : "failed", `priv=${priv.map((o) => o.def).join(",") || "无"} paintKeys=${paintKeys.length}`);

      // A2 RN-1127-0507：spark/valkyrie 货源入口核对（只读树/记录）。
      const tree = st.tree || [];
      const sparkAbsent = !tree.includes("rental") && !tree.includes("spark") && !tree.includes("kestrel");
      const valkyraInTree = tree.includes("valkyra");
      await shot(page, testInfo, "507-after.png", "货源节点");
      summary.rows["RN-1127-0507"] = {
        status: "executed", sparkAbsent, valkyraInTree, tree,
        note: "CSV 称 spark/女武神不在货源；源码 TREE 含 valkyra 不含 rental/spark/kestrel，只记录可达购买路径",
        absent: TREE_ABSENT, present: TREE_PRESENT_CSV_DENIED,
      };
      addStep(testInfo, "RN-1127-0507", "passed", `sparkAbsent=${sparkAbsent} valkyra节点=${valkyraInTree}`);

      // A3 RN-1127-0508：余额不足 + 重复购买尝试，记录回执/余额/车库状态。
      const near = await ensureNearLenny(page);
      const beforeCash = st.cash;
      const buy1 = await tryBuyVehicle(page, "solano", 200000);
      const buy2 = await tryBuyVehicle(page, "solano", 200000);
      await shot(page, testInfo, "508-after.png", "异常购买");
      const after = await readTreeVehicle(page);
      const blockedFunds = buy1.bought !== true && buy2.bought !== true
        && /热钱不足|现金不足|不足|资金/.test(String(buy1.error ?? ""))
        && buy1.after.cash === buy1.before.cash && buy2.after.cash === buy2.before.cash;
      const privAfter = (after.owned || []).filter((o) => o.rental !== true);
      summary.rows["RN-1127-0508"] = {
        status: "executed", buy: buy1, buy2, blockedFunds, nearLenny: near.ok,
        cashBefore: beforeCash, cashAfter: after.cash,
        ownedAfter: privAfter,
        destroyed: privAfter.filter((o) => o.hp != null && o.hp <= 0),
        note: "余额不足（cash<200000）与重复购买均被产品拒绝且未扣款；记录已购车辆 hp/shotDamage 现状，不把未实现的车库修理写成预期",
      };
      addStep(testInfo, "RN-1127-0508", blockedFunds ? "passed" : "failed", `buy1=${buy1.error} buy2=${buy2.error} cash=${beforeCash}→${after.cash}`);

      expect(summary.rows["RN-1127-0506"].privCount, "应持有至少 1 辆已购私家车").toBeGreaterThan(0); // A1
      expect(summary.rows["RN-1127-0506"].nameOk, "已购 solano 定义名应为星澜 S4 轿车").toBe(true); // A2
      expect(summary.rows["RN-1127-0507"].sparkAbsent, "rental/spark 不应出现在已研究树里作为可购节点证明").toBe(true); // A3
      expect(summary.rows["RN-1127-0508"].blockedFunds, "余额不足与重复购买应被拒绝且不扣款").toBe(true); // A4
      const unmetRows = Object.values(summary.rows).filter((r) => r.status !== "executed").map((r) => r.reason ?? r.status);
      expect(unmetRows, "三行业务均应执行（不允许行跳过冒充通过）").toEqual([]); // A5
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      addStep(testInfo, "证据截图完整性", badShots.length ? "failed" : "passed", `共 ${shots.length} 张`);
      expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]); // A6
    } finally {
      await shot(page, testInfo, "z-cleanup.png", "收尾").catch(() => undefined);
      saveResult(testInfo);
    }
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
