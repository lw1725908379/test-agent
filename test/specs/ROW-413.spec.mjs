/**
 * ROW-413 RN-1127-0473~0474｜脏钱不足时尝试解锁 / 在城市或本人据点尝试解锁
 * 一句话目的：验证脏钱总额不足时解锁被拒且不部分扣款（0473），以及城市场景可查看货源节点但解锁被地点规则拒绝（0474，源码允许火烈鸟礁与自有据点，城市拒绝）。步骤链：S0 reset 清树+前置 → 0473 不足节点查看/尝试/余额不变 → 0474 切城市→查看节点/尝试解锁/地点拒绝与余额不变 → Z 收尾。WI DEV-B08-03 batch=B08。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次前置：initTestEnv(motel,{resetStory:true,resetStoryMode:"lenny",clearResearchTree:true,force:true,ensureOnFoot:true}) 清空研究树；guide.skip 产品命令补 lennyStart；不依赖其他 spec；视口先扩到 1280×720，避开 ≤1100px 媒体查询收起展示舱；
 *   - 状态驱动等待：切分支/点节点/面板打开/场景切换全部 pollUntil；不使用固定 sleep 当就绪判据；
 *   - 0473：遍历 8 分支查找 is-st-available.is-price-short 节点（可检查但脏钱不足）；若账号脏钱过多不存在该状态，用产品 UI 解锁高费用候选作为 setup 消耗脏钱后再查找（不添加现金、不启用 free_research；setup 解锁记录）；读五源+deposit 前后与 tree，断言解锁按钮 disabled、禁用原因含「热钱不足」、点击不弹确认框、产品命令 economy.research 返回「热钱不足」、余额完全不变且节点未写入 tree；
 *   - 0474：选择未解锁且脏钱可覆盖的 level0 候选（不足时仅 GM 现金签收 setup 并记录 summary.gm）；通过 travel.go 切到城市 roam（非火烈鸟礁/自有据点），H 打开黑市货源可查看并选中节点；断言解锁按钮 disabled、原因含「只能在海岸据点和火烈鸟礁解锁」、点击不弹确认框、产品命令返回同拒绝文案、五源+deposit 不变且 tree 未写入；源码允许自有据点解锁的口径记录 info（CSV 写「城市或本人据点」）；
 *   - 硬断言只读产品状态与语义 DOM；文案差异（旧 CSV 5000 美元节点 vs 源码 lockpick=4000 等）只记录 info；
 *   - 清理：关面板/弹窗/escMenu；0473 setup 解锁写入 g.p.tree、0474 GM 签收现金为不可逆/残留，记录 summary.cleanup 限制；
 *   - 零 skip：initTestEnv 失败按产品 travel.go（force+ensureOnFoot）重建一次；0474 切城市失败再走一次产品 travel.go 到 roam 并归一输入；
 *     整链前置失败记 failed 步骤并抛错，行级缺口记 markRowFailed 后由末尾 expect(unmetRows).toEqual([]) 硬断言判失败，任何路径不落地 skip。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：视口扩到 1280×720 → initTestEnv(motel, reset lenny + clearResearchTree)；closeIntro；ensureInput；ensureLennyStart
 *      断言：场景/清树/输入/首谈就绪（失败 → 记录失败步骤并抛错（零 skip））
 *      证据：00-env.png
 *   RN-1127-0473 脏钱不足时尝试解锁
 *      动作：H 打开树→截 01-tree.png→找 is-st-available.is-price-short 节点（必要时产品 UI 解锁高费用候选作 setup 消耗脏钱）→点节点→读展示舱禁用原因→记五源+deposit→force click 禁用按钮 + 调 economy.research→读 after→截 02/03/04
 *      断言：A1 0473 问题数组为空（按钮禁用+原因含热钱不足+无确认弹窗+命令返回热钱不足+五源/deposit/tree 不变+节点仍 available/priceShort）
 *      证据：01-tree.png、02-insufficient-node.png、03-insufficient-reason.png、04-insufficient-unchanged.png
 *      结果：summary.rows["RN-1127-0473"].status="executed"
 *   RN-1127-0474 在城市或本人据点尝试解锁
 *      动作：选未解锁候选（不足则 GM 现金签收）→enterScene(roam) 切城市（失败时产品 travel.go 重构造一次，记录 attempts）→H 打开树→截 05-city-tree.png→选节点→截 06-city-node.png→读禁用原因→force click 禁用按钮 + 调 economy.research→读 after→截 07-city-reason.png
 *      断言：A2 0474 问题数组为空（城市树/节点可查看选中、按钮禁用且原因含地点拒绝文案、无确认弹窗、命令返回地点文案、五源/deposit/tree 不变）
 *      证据：05-city-tree.png、06-city-node.png、07-city-reason.png
 *      结果：summary.rows["RN-1127-0474"].status="executed"
 *   Z 收尾
 *      动作：关弹窗/面板/escMenu；截 08-restored.png；attach steps + result.json；记录 cleanup 限制
 *      断言：A3 unmetRows===[]（两行均 executed）；A4 截图完整性（assert.json 列出的截图均存在且 >1KB）
 *
 * 前置 / 失败口径（零 skip；整链前置失败即抛错，行级缺口由末尾 unmetRows 硬断言判失败）：
 *   - scene：initTestEnv(motel, reset+clearResearchTree) 失败；0474 切城市 roam 失败
 *   - input：ensureInput 失败；黑市货源面板打不开；目标节点不可选中
 *   - state：lennyStart 无法补齐；0473 账号脏钱过高且 setup 后仍无可检查且不足节点；0474 无未解锁候选且 GM 补款失败；余额/tree 不保持（产品失败不 skip）
 *   - inventory：不消耗一次性资源；0473 无 GM 现金；0474 仅可能 GM 现金签收 setup
 *
 * 资源预算：resetStory+clearResearchTree 清树；0473 可能在 setup 用产品 UI 解锁若干候选节点消耗脏钱（写入 g.p.tree 不可回滚）；0474 可能 GM 现金签收（记录 summary.gm，现金保留）；无道具/容器消耗；记录 cleanup 限制。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、01-tree.png、02-insufficient-node.png、03-insufficient-reason.png、04-insufficient-unchanged.png、
 *   05-city-tree.png、06-city-node.png、07-city-reason.png、08-restored.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：约 150–240 秒（reset/场景 30–50s；0473 分支扫描/尝试 ~20s；0474 切城市/面板 ~30s；test.setTimeout 480s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { enterScene } from "../flows/scene.mjs";
import {
  SUPPLY_CANDIDATES, readTreeState, readGameEconomy, openTreeByKey, closeTreePanel,
  selectTreeBranch, selectTreeNode, ensureLennyStart, ensureDirtyCashAtLeast,
} from "../flows/b08-dev-b08-01.mjs";
import { closeShopPanel } from "../flows/b08-dev-b08-01.mjs";
import {
  ensureInsufficientNode, clickTreeNode, tryClickUnlockButton, attemptResearchCommand,
  enterCityForPlaceCheck, unchangedMismatches,
} from "../flows/b08-dev-b08-03.mjs";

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

const CASE_ID = "ROW-413";
const CASE_IDS = ["RN-1127-0473", "RN-1127-0474"];
const steps = [];
const shots = [];
const summary = { wi: "DEV-B08-03", rows: {}, gm: [], observed: {} };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0473~0474｜脏钱不足时尝试解锁 / 在城市或本人据点尝试解锁",
      module: "基地经营与黑市劫案",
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
const unmetRows = [];
const markRowFailed = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "failed", kind, reason };
  unmetRows.push({ id, kind, reason });
  addStep(testInfo, id, "failed", `前置未满足(${kind}): ${reason}`);
};
const failHard = (testInfo, message) => {
  addStep(testInfo, "前置构造失败（零 skip）", "failed", message);
  throw new Error(message);
};
const closeAllPanels = async (page) => {
  for (let i = 0; i < 4; i += 1) {
    await page.keyboard.press("Escape").catch(() => undefined);
    await page.waitForTimeout(120);
  }
  await page.evaluate(() => { try { window.__panels?.closeAll?.(); } catch { /* ignore */ } }).catch(() => undefined);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-413｜黑市货源树", () => {
  test("RN-1127-0473~0474｜脏钱不足时尝试解锁 / 在城市或本人据点尝试解锁", async ({ game }, testInfo) => {
    test.setTimeout(480_000);
    const { page } = game;
    saveResult(testInfo);
    const observed = summary.observed;
    await page.setViewportSize({ width: 1280, height: 720 }).catch(() => undefined);
    observed.viewport = await page.evaluate(() => {
      return { width: window.innerWidth, height: window.innerHeight };
    }).catch(() => null);
    let problems073 = [];
    let problems074 = [];
    let setupUnlocks = [];
    let candidate074 = null;

    const shot = async (name, label) => {
      const file = testInfo.outputPath(name);
      let size = 0;
      for (let i = 0; i < 2; i += 1) {
        await page.screenshot({ path: file }).catch(() => undefined);
        try { size = fs.statSync(file).size; } catch { size = 0; }
        if (size > 1_000) break;
        await page.waitForTimeout(300);
      }
      shots.push({ name, label, path: file, size });
      if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
      saveResult(testInfo);
      log("shot", name, `${size}B`);
      if (size <= 1_000) throw new Error(`证据截图异常：${name}（${size} 字节）`);
      return size;
    };

    try {
      await test.step("S0 场景与清树前置", async () => {
        const init = await initTestEnv(page, "motel", {
          resetStory: true, resetStoryMode: "lenny", clearResearchTree: true,
          force: true, ensureOnFoot: true, testInfo, why: "ROW-413",
        });
        addStep(testInfo, "S0 场景与清树", init.ok ? "passed" : "failed", `场景=motel 重置=${init.reset?.ok ?? "无"} 清树=${init.reset?.data?.researchTreeCleared ?? "无"} 原因=${init.reason ?? "无"}`);
        if (!init.ok) {
          for (const id of CASE_IDS) markRowFailed(testInfo, id, "scene", `initTestEnv(motel, reset+clearResearchTree) 失败：${init.reason ?? "unknown"}`);
          failHard(testInfo, `前置未满足： 环境初始化失败（${init.reason ?? "unknown"}）`);
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) {
          for (const id of CASE_IDS) markRowFailed(testInfo, id, "input", `输入被阻塞：${ub.reason ?? ub.overlay?.state ?? "unknown"}`);
          failHard(testInfo, `前置未满足： 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
        }
        const lenny = await ensureLennyStart(page);
        observed.lennyStartSetup = { ok: lenny.ok, changed: lenny.changed, before: lenny.before?.lennyStart ?? null, after: lenny.after?.lennyStart ?? null };
        if (!lenny.ok) {
          for (const id of CASE_IDS) markRowFailed(testInfo, id, "state", "lennyStart 无法补齐（guide.skip 失败）");
          failHard(testInfo, "前置未满足： 莱尼首谈前置无法建立");
        }
        await shot("00-env.png", "场景与清树前置完成");
      });

      await test.step("RN-1127-0473 脏钱不足时尝试解锁", async () => {
        const opened = await openTreeByKey(page, { testInfo, reason: "ROW-413:0473" });
        if (!opened.ok) { markRowFailed(testInfo, "RN-1127-0473", "input", "黑市货源面板无法打开"); return; }
        await shot("01-tree.png", "黑市货源面板（0473）");
        const foundRes = await ensureInsufficientNode(page, { maxSetupUnlocks: 10 });
        setupUnlocks = foundRes.setupUnlocks ?? [];
        observed.setupUnlocks0473 = setupUnlocks;
        if (!foundRes.ok) {
          markRowFailed(testInfo, "RN-1127-0473", "state", `无法构造可检查且热钱不足的节点：${foundRes.reason ?? "unknown"}`);
          return;
        }
        const node = foundRes.found.node;
        const branch = foundRes.found.branch;
        const clicked = await clickTreeNode(page, node.id);
        const st = clicked.state ?? await readTreeState(page);
        const sc = st?.showcase ?? null;
        const before = await readGameEconomy(page);
        observed.insufficient0473 = {
          node: { id: node.id, name: node.name, tier: node.tierLabel, sub: node.subText, priceShort: node.priceShort, status: node.status },
          branch, showcase: sc, beforeSources: before?.sources ?? null, deposit: before?.deposit ?? null,
          treeBefore: before?.tree ?? [], setupUnlocks,
        };
        await shot("02-insufficient-node.png", "0473 脏钱不足节点");
        await shot("03-insufficient-reason.png", "0473 禁用原因");
        const btn = await tryClickUnlockButton(page, { settleMs: 600 });
        const cmd = await attemptResearchCommand(page, node.id);
        const after = await readGameEconomy(page);
        const stAfter = await readTreeState(page);
        const nodeAfter = (stAfter?.nodes ?? []).find((n) => n.id === node.id) ?? null;
        await shot("04-insufficient-unchanged.png", "0473 尝试后未扣款");
        observed.insufficient0473.button = btn;
        observed.insufficient0473.ret = cmd.ret;
        observed.insufficient0473.afterSources = after?.sources ?? null;
        observed.insufficient0473.afterDeposit = after?.deposit ?? null;
        observed.insufficient0473.nodeAfter = nodeAfter ? { status: nodeAfter.status, priceShort: nodeAfter.priceShort, sub: nodeAfter.subText } : null;

        problems073 = [];
        if (!st?.open || !st.viewVisible) problems073.push("tree-not-visible");
        if (sc?.lockedVisible !== true) problems073.push("locked-card-hidden");
        if (sc?.unlockBtnVisible !== true) problems073.push("unlock-btn-hidden");
        if (sc?.unlockDisabled !== true) problems073.push("unlock-btn-not-disabled");
        if (!String(sc?.reasonText ?? "").includes("热钱不足")) problems073.push(`reason-text:${sc?.reasonText ?? "无"}`);
        if (btn.disabled !== true) problems073.push(`click-disabled:${btn.disabled}`);
        if (btn.dialogSeen === true) problems073.push("confirm-dialog-opened");
        if (cmd.ret !== "热钱不足") problems073.push(`command-ret:${cmd.ret ?? "null"}`);
        if (nodeAfter?.status !== "available" || nodeAfter?.priceShort !== true) problems073.push(`node-after:${nodeAfter?.status ?? "none"}/${nodeAfter?.priceShort}`);
        problems073.push(...unchangedMismatches(before, after, node.id));
        if (after?.freeResearch) problems073.push("free-research-enabled");

        summary.rows["RN-1127-0473"] = {
          status: "executed",
          expected: "记录各脏钱来源余额与系统反馈；脏钱不足时余额不部分扣除且节点未解锁",
          actual: { ...observed.insufficient0473, problems: problems073, note: "old CSV 5000 节点 vs 源码 lockpick=4000 差异记录；不启用 free_research" },
        };
        addStep(testInfo, "RN-1127-0473", problems073.length === 0 ? "passed" : "failed",
          `节点=${node.id} 费用=${node.subText || "无"} 按钮禁用=${sc?.unlockDisabled ? "是" : "否"} 原因=${sc?.reasonText ?? "无"} 命令返回=${cmd.ret ?? "无"} 余额=${before?.sources?.total ?? "?"}→${after?.sources?.total ?? "?"} 问题=${problems073.length}`);
        saveResult(testInfo);
      });

      await test.step("RN-1127-0474 在城市或本人据点尝试解锁", async () => {
        let econ = await readGameEconomy(page);
        const treeSet = new Set(econ?.tree ?? []);
        candidate074 = SUPPLY_CANDIDATES.find((c) => !treeSet.has(c.id)) ?? null;
        if (!candidate074) {
          markRowFailed(testInfo, "RN-1127-0474", "state", "无未解锁候选节点，无法验证城市解锁地点限制");
          return;
        }
        if ((econ?.sources?.total ?? 0) < candidate074.cost) {
          const top = await ensureDirtyCashAtLeast(page, candidate074.cost, { summary, locId: "motel", reason: "0474 城市节点可解锁余额前置" });
          observed.cashTopup0474 = { ok: top.ok, granted: top.granted ?? 0, before: top.before?.sources?.total ?? null, after: top.after?.sources?.total ?? null };
          econ = await readGameEconomy(page);
        }
        if (!econ || econ.sources.total < candidate074.cost) {
          markRowFailed(testInfo, "RN-1127-0474", "state", `脏钱不足且 GM 补款失败（total=${econ?.sources?.total ?? "?"} cost=${candidate074.cost}）`);
          return;
        }
        // [零 skip 前置构造] 首次切城市失败时按产品 travel.go（force）再进一次 roam 并归一输入，仍失败才记行级 failed。
        let city = await enterCityForPlaceCheck(page, { testInfo, reason: "ROW-413" });
        const cityAttempts = [{ attempt: 1, ok: Boolean(city.ok), how: city.how ?? null, reason: city.reason ?? null }];
        if (!city.ok) {
          const re = await enterScene(page, "roam", { force: true, why: "ROW-413:0474-city-retry", testInfo, travelTimeoutMs: 120_000 })
            .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          const ub = await ensureInput(page, { timeoutMs: 5_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          observed.cityTravelRetry = { ok: re?.ok === true, how: re?.how ?? null, reason: re?.reason ?? null, inputOk: ub?.ok === true };
          addStep(testInfo, "0474 切城市重构造", re?.ok === true ? "passed" : "failed",
            `产品 travel.go 重进城市=${re?.ok === true ? "成功" : "失败"}（${re?.reason ?? "无"}）输入就绪=${ub?.ok === true ? "是" : "否"}`);
          log("0474 切城市重构造", JSON.stringify(observed.cityTravelRetry));
          city = { ok: re?.ok === true, how: re?.how ?? null, reason: re?.reason ?? null, locId: re?.locId ?? "roam" };
          cityAttempts.push({ attempt: 2, ok: Boolean(city.ok), how: city.how ?? null, reason: city.reason ?? null });
        }
        observed.cityTravel = { ...city, attempts: cityAttempts };
        if (!city.ok) {
          markRowFailed(testInfo, "RN-1127-0474", "scene", `切城市 roam 失败（已含一次 travel.go 重构造）：${city.reason ?? "unknown"}；尝试=${JSON.stringify(cityAttempts)}`);
          return;
        }
        const opened = await openTreeByKey(page, { testInfo, reason: "ROW-413:0474-city" });
        if (!opened.ok) { markRowFailed(testInfo, "RN-1127-0474", "input", "城市内黑市货源面板无法打开"); return; }
        await shot("05-city-tree.png", "城市内黑市货源面板");
        const sb = await selectTreeBranch(page, candidate074.branch);
        const sn = sb.ok ? await selectTreeNode(page, candidate074.id, { expectName: candidate074.name }) : { ok: false };
        if (!sn.ok) { markRowFailed(testInfo, "RN-1127-0474", "input", `城市内目标节点不可选中（${candidate074.id}）`); return; }
        const st = sn.state ?? await readTreeState(page);
        const sc = st?.showcase ?? null;
        const before = await readGameEconomy(page);
        await shot("06-city-node.png", "城市内选中节点");
        const btn = await tryClickUnlockButton(page, { settleMs: 600 });
        const cmd = await attemptResearchCommand(page, candidate074.id);
        const after = await readGameEconomy(page);
        const stAfter = await readTreeState(page);
        const nodeAfter = (stAfter?.nodes ?? []).find((n) => n.id === candidate074.id) ?? null;
        await shot("07-city-reason.png", "城市解锁地点拒绝");
        observed.city0474 = {
          candidate: candidate074, locIdBefore: before?.locId ?? null, locAfter: after?.locId ?? null,
          showcase: sc, button: btn, ret: cmd.ret,
          beforeSources: before?.sources ?? null, afterSources: after?.sources ?? null,
          depositBefore: before?.deposit ?? null, depositAfter: after?.deposit ?? null,
          nodeAfter: nodeAfter ? { status: nodeAfter.status, sub: nodeAfter.subText } : null,
        };

        problems074 = [];
        if (!st?.open || !st.viewVisible) problems074.push("city-tree-not-visible");
        if (!sc?.visible) problems074.push("showcase-hidden");
        if (sc?.name !== candidate074.name) problems074.push(`showcase-name:${sc?.name ?? "无"}`);
        if (sc?.unlockBtnVisible !== true) problems074.push("unlock-btn-hidden");
        if (sc?.unlockDisabled !== true) problems074.push("unlock-btn-not-disabled");
        if (!String(sc?.reasonText ?? "").includes("只能在海岸据点和火烈鸟礁解锁")) problems074.push(`reason-text:${sc?.reasonText ?? "无"}`);
        if (btn.disabled !== true) problems074.push(`click-disabled:${btn.disabled}`);
        if (btn.dialogSeen === true) problems074.push("confirm-dialog-opened");
        if (cmd.ret !== "只能在海岸据点和火烈鸟礁解锁") problems074.push(`command-ret:${cmd.ret ?? "null"}`);
        if (before?.locId !== "roam" && before?.locKind !== "city") problems074.push(`not-in-city:${before?.locId ?? "无"}/${before?.locKind ?? "无"}`);
        if (nodeAfter?.status === "passed") problems074.push("node-unlocked-in-city");
        problems074.push(...unchangedMismatches(before, after, candidate074.id));
        if (after?.freeResearch) problems074.push("free-research-enabled");

        summary.rows["RN-1127-0474"] = {
          status: "executed",
          expected: "城市可查看节点；解锁受地点限制并核对提示；脏钱与节点状态不变",
          actual: {
            ...observed.city0474, problems: problems074,
            note: "源码 researchPlaceBlock 允许火烈鸟礁 motel 与自有 settlement，城市 roam 被拒；CSV 写城市或本人据点，城市拒绝路径已实测",
          },
        };
        addStep(testInfo, "RN-1127-0474", problems074.length === 0 ? "passed" : "failed",
          `节点=${candidate074.id} 城市=${before?.locId ?? "无"} 禁用=${sc?.unlockDisabled ? "是" : "否"} 原因=${sc?.reasonText ?? "无"} 命令返回=${cmd.ret ?? "无"} 问题=${problems074.length}`);
        saveResult(testInfo);
      });

      // 统一硬断言（对应 assert.json，按 // A* 行号同步）
      expect(problems073, "0473 脏钱不足应禁用解锁、拒绝且不部分扣款/不写 tree").toEqual([]); // A1
      expect(problems074, "0474 城市可查看节点但解锁应被地点规则拒绝且余额/树不变").toEqual([]); // A2
      expect(unmetRows, "两行业务均应执行（不允许行跳过冒充通过）").toEqual([]); // A3
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      expect(badShots.map((s) => s.name), "证据截图缺失或过小").toEqual([]); // A4
    } finally {
      try {
        await closeTreePanel(page).catch(() => false);
        await closeShopPanel(page).catch(() => false);
        await closeAllPanels(page).catch(() => undefined);
        summary.cleanup = {
          resetStory: "initTestEnv resetStory(clearResearchTree)",
          setupUnlocks0473: setupUnlocks,
          gmCash0474: summary.gm.filter((g) => /cash/i.test(String(g.action ?? ""))),
          treePersisted: [...(setupUnlocks.map((u) => u.nodeId)), candidate074?.id].filter(Boolean),
          note: "0473 setup 解锁与 0474 GM 现金签收不可由 GM 精确回滚；无道具/容器残留",
        };
        await shot("08-restored.png", "收尾状态").catch(() => undefined);
      } catch { /* cleanup best-effort */ }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }
  });
});
