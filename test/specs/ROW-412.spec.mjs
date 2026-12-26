/**
 * ROW-412 RN-1127-0407/0471/0472｜同一节点重复操作 / 从文档列出的入口打开同一货源面板 / 解锁节点时核对各脏钱来源
 * 一句话目的：验证已解锁节点再次尝试解锁不重复扣款（0407）、H/ESC/莱尼菜单/黑市商品卡底部入口打开同一货源面板且 8 分支一致（0471）、以及五源脏钱（现金/寄存/建筑现金/洗钱台待洗/随身洗钱机待洗）按 spendDirtyCash 顺序扣款且 deposit 不参与（0472）。步骤链：S0 reset 清树+前置 → 0407 重复解锁 → 0471 四入口 → 0472 五源脏钱构造+解锁扣款 → Z 收尾。WI DEV-B08-02 batch=B08。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次前置：initTestEnv(motel,{resetStory:true,resetStoryMode:"lenny",clearResearchTree:true,force:true,ensureOnFoot:true}) 清空研究树到莱尼首谈；guide.skip 产品命令补 lennyStart；不依赖其他 spec 顺序；
 *   - 入口定位：H（menu.tree=KeyH）/ ESC `[data-esc="shipments"]` / 莱尼交互菜单 tree 与 market→黑市底部 `[data-foot-btn="tree"]`；面板根 `#ui .panel[data-panel="tree"] [data-rn-component="supply-tree-view"]`；
 *   - 五源脏钱全部由产品命令/真实交互构造：economy.stashCash（莱尼旁）、base.deposit+base.launder（自有据点 bld_trailer 内置 bench_launder）、economy.loadLaunderer（莱尼旁，开户后），不直接改内存、不启用 free_research；
 *   - 状态驱动等待：场景切换、面板打开/关闭、节点选中、确认弹窗、g.p.tree/余额/库存收敛全部 pollUntil；不使用固定 sleep 当就绪判据；
 *   - 硬断言：0407 UI 已解锁/无解锁按钮 + 再次 economy.research 同步端返回「已研究」、异步权威（game.ts:181 isAsyncAuthority）返回 null（提交成功，由 tree/余额/UI 判定）+ 五源与 deposit 完全不变 + tree 去重计数 1；0471 四入口均打开同一视图根/title/8 分支；0472 解锁弹窗/写入 tree/owned 卡 + spendDirtyCash 顺序逐源期望===实际 + portrait（portable）实际被扣减 >0 + deposit 不变；
 *   - 旧 CSV 差异按源码记录：controls.ts H=黑市货源、L=帮派（旧写 L）；lockpick 源码 research=4000（旧写 5000）；当前面板标题「黑市货源」（旧文档「黑市货源 · 供货渠道」仅 i18n 残留）；
 *   - 清理：关面板/弹窗/escMenu；0472 解锁写入 g.p.tree 与消耗脏钱不可回滚、自有地块/洗钱台/存款/在途 portable 为 setup 残留，记录 summary.cleanup 限制；
 *   - 零 skip：initTestEnv 失败按产品 travel.go（force+ensureOnFoot）重建一次；0472 五源构造失败按产品离场重进签收 GM 经济动作后重构造一次；
 *     整链前置失败记 failed 步骤并抛错，行级缺口记 markRowFailed 后由末尾 expect(unmetRows).toEqual([]) 硬断言判失败，任何路径不落地 skip。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(motel,{resetStory:true,resetStoryMode:"lenny",clearResearchTree:true,force:true,ensureOnFoot:true})；closeIntro；ensureInput；ensureLennyStart
 *      断言：场景与 lennyStart 就绪（失败 → 记录失败步骤并抛错（零 skip））
 *      证据：00-env.png
 *   RN-1127-0407 同一节点重复操作
 *      前置：从 g.p.tree 找任一已解锁候选；若无则用产品 UI 解锁一个候选作前置（不足时 GM 现金签收，记录 summary.gm）
 *      动作：打开树→切分支→选中该节点→记五源+deposit+tree→截 05-repeat-before.png→调产品命令 economy.research {id}→读返回值与状态→截 06-repeat-attempt.png
 *      断言：A1 重复操作问题数组为空（前后节点 is-st-passed/owned 可见/无可见解锁按钮/命令返回「已研究」或异步权威 null）；A2 余额与树问题数组为空（五源+deposit 完全不变、tree 中该 id 仍 1 次）
 *      证据：05-repeat-before.png、06-repeat-attempt.png
 *      结果：summary.rows["RN-1127-0407"].status="executed"
 *   RN-1127-0471 从文档列出的入口打开同一货源面板
 *      动作：依次 H、ESC「黑市货源」、莱尼菜单「黑市货源」、莱尼菜单「黑市」→点黑市底部货源入口打开树；每次记录 title/branch ids/labels 并关面板
 *      断言：A3 入口问题数组为空（四入口均成功打开）；A4 入口一致性数组为空（每次视图可见、标题/8 分支序列一致）
 *      证据：01-entry-h.png、02-entry-esc.png、03-entry-lenny.png、04-entry-shop-tree.png
 *      结果：summary.rows["RN-1127-0471"].status="executed"
 *   RN-1127-0472 解锁节点时核对各脏钱来源
 *      前置：prepareFiveDirtySources：开户（必要时 GM deposit）/自有地块（必要时 GM rent1+reenter）/GM 现金签收保证现金足够→stashCash 700→据点 base.deposit 1100+base.launder 500→回 motel loadLaunderer 保留现金 800→动态选 cost>(前四项和) 且 cost<=total 的未解锁节点；
 *            构造失败时 reenterSceneForClaim 离场重进签收 + 输入/首谈归一后重构造一次（记录 attempts），仍失败记行级 failed
 *      动作：打开树→切分支→点节点→截 07-sources-before.png→记五源+deposit→点解锁 CTA→确认弹窗 confirm→轮询 g.p.tree 含节点→读 after→截 08-unlock.png、09-sources-after.png
 *      断言：A5 解锁问题数组为空（确认弹窗出现/关闭、节点写入 tree、ownedCard 可见、节点 is-st-passed）；A6 扣款差异数组为空（spendDirtyCash 顺序 cash→stash→baseCash→deskDirty→portable 逐源期望===实际且 deposit 不变）；A7 portable 扣款问题数组为空（portable 实际扣减===cost-前四项和>0）
 *      证据：07-sources-before.png、08-unlock.png、09-sources-after.png
 *      结果：summary.rows["RN-1127-0472"].status="executed"
 *   Z 收尾
 *      动作：关弹窗/面板/escMenu；截 10-restored.png；attach steps + result.json；记录 cleanup 限制
 *      断言：A8 三行均 executed（unmetRows===[]）；A9 截图完整性（assert.json 列出截图均存在且 >1KB）
 *
 * 前置 / 失败口径（零 skip；整链前置失败即抛错，行级缺口由末尾 unmetRows 硬断言判失败）：
 *   - scene：initTestEnv(motel, reset lenny + clearResearchTree) 失败
 *   - input：ensureInput 失败；树/商店/Lenny 菜单打不开；确认弹窗/商品卡不可用
 *   - state：lennyStart 无法补齐；无未解锁候选；脏钱/建筑/洗钱台五源构造失败；余额/树不收敛（产品失败不 skip）
 *   - inventory：不消耗一次性资源；五源脏钱由产品命令/交互构造；GM 仅 setup（rent1/deposit/现金签收）
 *
 * 资源预算：resetStory+clearResearchTree 清空研究树；GM rent1 自有地块（bld_trailer 含 bench_launder）；GM deposit 开户+$500000 clean deposit（若未开户）；GM 现金签收保证现金；产品命令/交互构造五源脏钱并在解锁时消耗 4000–100000（按动态节点）；解锁写 g.p.tree 不可回滚；记录限制。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、01-entry-h.png、02-entry-esc.png、03-entry-lenny.png、04-entry-shop-tree.png、
 *   05-repeat-before.png、06-repeat-attempt.png、07-sources-before.png、08-unlock.png、
 *   09-sources-after.png、10-restored.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：约 180–300 秒（reset/场景 30–50s；0407 ~20s；0471 四入口 ~25s；0472 五源构造/往返 ~60–100s；test.setTimeout 600s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { reenterSceneForClaim } from "../flows/gm.mjs";
import {
  TREE_BRANCH_IDS, SUPPLY_CANDIDATES, TREE_PANEL_SEL, SHOP_PANEL_SEL,
  readGameEconomy, readTreeState, readShopState, openTreeByKey, closeTreePanel, closeShopPanel,
  selectTreeBranch, selectTreeNode, unlockNodeViaUi, pickUnlockedCandidate, ensureLennyStart,
  ensureDirtyCashAtLeast, dirtyDeductionMismatches,
} from "../flows/b08-dev-b08-01.mjs";
import {
  actGame, openTreeViaEsc, lennyMenuAction, prepareFiveDirtySources,
} from "../flows/b08-dev-b08-02.mjs";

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

const CASE_ID = "ROW-412";
const CASE_IDS = ["RN-1127-0407", "RN-1127-0471", "RN-1127-0472"];
const steps = [];
const shots = [];
const summary = { wi: "DEV-B08-02", rows: {}, gm: [], observed: {} };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0407/0471/0472｜同一节点重复操作 / 从文档列出的入口打开同一货源面板 / 解锁节点时核对各脏钱来源",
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
const candidateOf = (id) => SUPPLY_CANDIDATES.find((c) => c.id === id) ?? null;
const closeAllPanels = async (page) => {
  for (let i = 0; i < 4; i += 1) {
    await page.keyboard.press("Escape").catch(() => undefined);
    await page.waitForTimeout(120);
  }
  await page.evaluate(() => { try { window.__panels?.closeAll?.(); } catch { /* ignore */ } }).catch(() => undefined);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-412｜黑市货源树", () => {
  test("RN-1127-0407/0471/0472｜同一节点重复操作 / 从文档列出的入口打开同一货源面板 / 解锁节点时核对各脏钱来源", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    const observed = summary.observed;
    let duplicateProblems = [];
    let repeatBalanceProblems = [];
    let entryProblems = [];
    let entryConsistencyProblems = [];
    let unlock472Problems = [];
    let deduction472Problems = [];
    let portable472Problems = [];
    let unlock472Node = null;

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
          force: true, ensureOnFoot: true, testInfo, why: "ROW-412",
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
        const econ = await readGameEconomy(page);
        observed.treeAfterReset = econ?.tree ?? [];
        await shot("00-env.png", "场景与清树前置完成");
      });

      await test.step("RN-1127-0407 同一节点重复操作", async () => {
        let econ = await readGameEconomy(page);
        let node = SUPPLY_CANDIDATES.find((c) => (econ?.tree ?? []).includes(c.id)) ?? null;
        let setupUnlock = null;
        if (!node) {
          const cand = pickUnlockedCandidate(econ);
          if (!cand) {
            markRowFailed(testInfo, "RN-1127-0407", "state", "无未解锁候选节点且账号无已解锁候选");
            return;
          }
          if (econ.sources.total < cand.cost) {
            const top = await ensureDirtyCashAtLeast(page, cand.cost, { summary, locId: "motel", reason: "0407 前置解锁补脏钱" });
            observed.cashTopup0407 = { ok: top.ok, granted: top.granted ?? 0 };
            econ = await readGameEconomy(page);
          }
          const opened = await openTreeByKey(page, { testInfo, reason: "ROW-412:0407-setup" });
          if (!opened.ok) { markRowFailed(testInfo, "RN-1127-0407", "input", "黑市货源面板无法打开"); return; }
          const sb = await selectTreeBranch(page, cand.branch);
          const sn = sb.ok ? await selectTreeNode(page, cand.id, { expectName: cand.name }) : { ok: false };
          if (!sn.ok) { const st = await readTreeState(page); observed.setupNode0407 = { sn, open: st?.open, selectedNodeId: st?.selectedNodeId, showcase: st?.showcase, node: (st?.nodes ?? []).find((n) => n.id === cand.id) ?? null }; log("0407-setup-select-fail", JSON.stringify(observed.setupNode0407)); markRowFailed(testInfo, "RN-1127-0407", "input", `前置节点不可选中（${cand.id}）`); return; }
          const su = await actGame(page, "economy.research", { id: cand.id }); const suWait = await pollUntil(() => readGameEconomy(page), (e) => Boolean(e?.tree?.includes(cand.id)), { timeoutMs: 8_000, pollMs: 160, label: "ROW-412:0407-setup:research" });
          setupUnlock = { nodeId: cand.id, via: "command", confirm: false, ret: su.ret, unlocked: suWait.ok, reason: su.ret ?? null };
          observed.repeatSetup = setupUnlock;
          if (!suWait.ok) { markRowFailed(testInfo, "RN-1127-0407", "state", `前置解锁失败（${su.ret ?? "unknown"}）`); return; }
          await closeTreePanel(page);
          node = cand;
        }
        const opened2 = await openTreeByKey(page, { testInfo, reason: "ROW-412:0407" });
        if (!opened2.ok) { markRowFailed(testInfo, "RN-1127-0407", "input", "黑市货源面板无法重新打开"); return; }
        const sb2 = await selectTreeBranch(page, node.branch);
        const sn2 = sb2.ok ? await selectTreeNode(page, node.id, { expectName: node.name }) : { ok: false };
        if (!sn2.ok) { markRowFailed(testInfo, "RN-1127-0407", "input", `重复操作节点不可选中（${node.id}）`); return; }
        const stBefore = sn2.state ?? await readTreeState(page);
        const before = await readGameEconomy(page);
        const beforeNode = (stBefore?.nodes ?? []).find((n) => n.id === node.id) ?? null;
        observed.repeat0407 = {
          nodeId: node.id, setupUnlock,
          beforeUi: { status: beforeNode?.status ?? null, ownedVisible: stBefore?.showcase?.ownedVisible ?? null, unlockBtnVisible: stBefore?.showcase?.unlockBtnVisible ?? null, name: stBefore?.showcase?.name ?? null },
          beforeSources: before?.sources ?? null, deposit: before?.deposit ?? null, treeCount: (before?.tree ?? []).filter((x) => x === node.id).length,
        };
        await shot("05-repeat-before.png", "0407 重复操作前");
        const res = await actGame(page, "economy.research", { id: node.id });
        const after = await readGameEconomy(page);
        const stAfter = await readTreeState(page);
        const afterNode = (stAfter?.nodes ?? []).find((n) => n.id === node.id) ?? null;
        observed.repeat0407.ret = res.ret ?? null;
        observed.repeat0407.afterUi = { status: afterNode?.status ?? null, ownedVisible: stAfter?.showcase?.ownedVisible ?? null, unlockBtnVisible: stAfter?.showcase?.unlockBtnVisible ?? null };
        observed.repeat0407.afterSources = after?.sources ?? null;
        observed.repeat0407.afterDeposit = after?.deposit ?? null;
        observed.repeat0407.afterTreeCount = (after?.tree ?? []).filter((x) => x === node.id).length;
        await shot("06-repeat-attempt.png", "0407 重复操作尝试后");

        duplicateProblems = [];
        if (beforeNode?.status !== "passed") duplicateProblems.push(`before-ui-status:${beforeNode?.status ?? "none"}`);
        if (stBefore?.showcase?.ownedVisible !== true) duplicateProblems.push("before-owned-card-missing");
        if (stBefore?.showcase?.unlockBtnVisible === true) duplicateProblems.push("before-unlock-btn-visible");
        if (res.ret !== "已研究" && res.ret !== null) duplicateProblems.push(`ret:${res.ret ?? "null"}`);
        if (afterNode?.status !== "passed") duplicateProblems.push(`after-ui-status:${afterNode?.status ?? "none"}`);
        if (stAfter?.showcase?.ownedVisible !== true) duplicateProblems.push("after-owned-card-missing");
        if (stAfter?.showcase?.unlockBtnVisible === true) duplicateProblems.push("after-unlock-btn-visible");

        repeatBalanceProblems = [];
        if (!before || !after) repeatBalanceProblems.push("economy-missing");
        else {
          for (const key of ["cash", "stash", "baseCash", "deskDirty", "portable", "total"]) {
            if (before.sources[key] !== after.sources[key]) repeatBalanceProblems.push(`${key}:${before.sources[key]}->${after.sources[key]}`);
          }
          if (before.deposit !== after.deposit) repeatBalanceProblems.push(`deposit:${before.deposit}->${after.deposit}`);
          if ((before.tree ?? []).filter((x) => x === node.id).length !== 1) repeatBalanceProblems.push(`tree-count-before:${(before.tree ?? []).filter((x) => x === node.id).length}`);
          if ((after.tree ?? []).filter((x) => x === node.id).length !== 1) repeatBalanceProblems.push(`tree-count-after:${(after.tree ?? []).filter((x) => x === node.id).length}`);
          if (after.freeResearch) repeatBalanceProblems.push("free-research-enabled");
        }
        summary.rows["RN-1127-0407"] = {
          status: "executed",
          expected: "节点已解锁时再次尝试解锁不重复扣款，界面反馈已研究/已解锁，tree 不重复写入",
          actual: { ...observed.repeat0407, duplicateProblems, repeatBalanceProblems },
        };
        addStep(testInfo, "RN-1127-0407", duplicateProblems.length + repeatBalanceProblems.length === 0 ? "passed" : "failed",
          `节点=${node.id} 返回=${res.ret ?? "无"} 前状态=${beforeNode?.status ?? "无"} 后状态=${afterNode?.status ?? "无"} tree次数=${(after?.tree ?? []).filter((x) => x === node.id).length} 余额差异=${repeatBalanceProblems.join(",") || "无"} 问题=${duplicateProblems.length + repeatBalanceProblems.length}`);
        saveResult(testInfo);
      });

      await test.step("RN-1127-0471 从文档列出的入口打开同一货源面板", async () => {
        entryProblems = [];
        entryConsistencyProblems = [];
        const entries = [];
        const recordEntry = (name, ok, st, extra = {}) => {
          const ids = (st?.branches ?? []).map((b) => b.id);
          const labels = (st?.branches ?? []).map((b) => b.label);
          const rec = {
            name, ok: Boolean(ok), title: st?.title ?? "", viewVisible: Boolean(st?.viewVisible),
            branchIds: ids, branchLabels: labels, ...extra,
          };
          entries.push(rec);
          if (!rec.ok || !st?.open) entryProblems.push(`${name}:not-open`);
          if (!rec.viewVisible) entryConsistencyProblems.push(`${name}:view-missing`);
          if (rec.title !== "黑市货源") entryConsistencyProblems.push(`${name}:title=${rec.title || "无"}`);
          if (JSON.stringify(ids) !== JSON.stringify([...TREE_BRANCH_IDS])) entryConsistencyProblems.push(`${name}:branches=${ids.join(",") || "无"}`);
          return rec;
        };

        await closeShopPanel(page);
        await closeTreePanel(page);
        await closeAllPanels(page);

        // 1) H 键入口
        const h = await openTreeByKey(page, { testInfo, reason: "ROW-412:entry-h" });
        recordEntry("H键", h.ok, h.state, { via: h.via });
        await shot("01-entry-h.png", "H 键打开黑市货源");
        await closeTreePanel(page);

        // 2) ESC 菜单「黑市货源」入口
        const esc = await openTreeViaEsc(page, { testInfo, reason: "ROW-412:entry-esc" });
        recordEntry("ESC菜单", esc.ok, esc.state, { reason: esc.reason ?? null });
        await shot("02-entry-esc.png", "ESC 菜单打开黑市货源");
        await closeTreePanel(page);

        // 3) 莱尼交互菜单「黑市货源」入口
        const lt = await lennyMenuAction(page, "tree");
        const ltTree = await pollUntil(
          () => readTreeState(page),
          (s) => Boolean(s && s.open && s.viewVisible && s.branches.length >= 8),
          { timeoutMs: 5_000, pollMs: 150, label: "entry:lenny-tree" },
        );
        recordEntry("莱尼菜单-黑市货源", lt.ok && ltTree.ok, ltTree.value, { actionOk: lt.ok, actionReason: lt.reason ?? null, menu: lt.menu?.options?.map((o) => o.id) ?? null });
        await shot("03-entry-lenny.png", "莱尼菜单打开黑市货源");
        await closeTreePanel(page);

        // 4) 莱尼「黑市」→ 商品卡货源入口（shop 底部 data-foot-btn=tree）
        const lm = await lennyMenuAction(page, "market");
        const shopOpened = await pollUntil(
          () => readShopState(page),
          (s) => Boolean(s && s.open && s.viewVisible),
          { timeoutMs: 5_000, pollMs: 150, label: "entry:lenny-market-shop" },
        );
        const shopState = shopOpened.value ?? await readShopState(page);
        observed.lennyMarket = { actionOk: lm.ok, actionReason: lm.reason ?? null, shopOpen: shopOpened.ok, shop: shopState?.shop ?? null, title: shopState?.title ?? "", treeBtnVisible: shopState?.treeBtnVisible ?? false };
        if (!lm.ok || !shopOpened.ok) {
          entryProblems.push("莱尼菜单-黑市:not-open");
          entryConsistencyProblems.push("莱尼菜单-黑市:shop-missing");
          entries.push({ name: "莱尼黑市-商品卡货源入口", ok: false, title: shopState?.title ?? "", branchIds: [], branchLabels: [] });
        } else {
          const treeBtn = page.locator(`${SHOP_PANEL_SEL} button[data-foot-btn="tree"]`).first();
          let clicked = false;
          if (await treeBtn.count().catch(() => 0) && await treeBtn.isVisible().catch(() => false)) {
            clicked = await treeBtn.click({ timeout: 3_000 }).then(() => true, () => false);
          }
          const shopTree = await pollUntil(
            () => readTreeState(page),
            (s) => Boolean(s && s.open && s.viewVisible && s.branches.length >= 8),
            { timeoutMs: 5_000, pollMs: 150, label: "entry:shop-tree" },
          );
          recordEntry("莱尼黑市-商品卡货源入口", clicked && shopTree.ok, shopTree.value, { shopTitle: shopState?.title ?? "", shop: shopState?.shop ?? null, treeBtnVisible: shopState?.treeBtnVisible ?? false, treeBtnText: shopState?.treeBtnText ?? "" });
          await shot("04-entry-shop-tree.png", "黑市商品卡货源入口打开树");
          await closeTreePanel(page);
          await closeShopPanel(page);
        }

        observed.entries0471 = entries;
        observed.entryNote = "源码 controls.ts:106-108 H=menu.tree(黑市货源)/L=menu.gang(帮派)，旧 CSV 写 L 按源码归位记录；当前面板标题「黑市货源」，旧文档「黑市货源 · 供货渠道」仅 i18n 残留；四入口均打开同一 supply-tree-view";
        summary.rows["RN-1127-0471"] = {
          status: "executed",
          expected: "H、ESC「黑市货源」、莱尼菜单、黑市商品卡货源入口均打开同一货源面板，标题与武器/装备/工具/载具/产权证/产线/家具/建筑 8 页签一致",
          actual: { entries, entryProblems, entryConsistencyProblems, lennyMarket: observed.lennyMarket, note: observed.entryNote },
        };
        addStep(testInfo, "RN-1127-0471", entryProblems.length + entryConsistencyProblems.length === 0 ? "passed" : "failed",
          `入口=${entries.length} 成功=${entries.filter((e) => e.ok).length} 标题=${entries[0]?.title ?? "无"} 分支=${(entries[0]?.branchIds ?? []).join("/")} 问题=${entryProblems.length + entryConsistencyProblems.length}`);
        saveResult(testInfo);
      });

      await test.step("RN-1127-0472 解锁节点时核对各脏钱来源", async () => {
        // [零 skip 前置构造] hosted 州服下 GM rent1 可能只写座位 homes、不生成 bld_trailer/bench_launder；
        // 首次构造失败时先按产品离场重进签收 GM 经济动作（reenterSceneForClaim），补齐输入/首谈后再构造一次，仍失败才记行级 failed。
        const setupAttempts = [];
        let setup = await prepareFiveDirtySources(page, { summary, testInfo, reason: "ROW-412" });
        setupAttempts.push({ attempt: 1, ok: Boolean(setup.ok), reason: setup.reason ?? null, steps: setup.steps ?? [] });
        if (!setup.ok) {
          const claim = await reenterSceneForClaim(page, { locId: "motel", timeoutMs: 60_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          await closeIntro(page);
          const ub = await ensureInput(page, { timeoutMs: 5_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          const lenny = await ensureLennyStart(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          observed.fiveSourcesRetry = { claimOk: claim?.ok === true, claimReason: claim?.reason ?? null, inputOk: ub?.ok === true, lennyOk: lenny?.ok === true };
          addStep(testInfo, "0472 五源环境重构造", claim?.ok === true ? "passed" : "failed",
            `离场重进签收=${claim?.ok === true ? "成功" : "失败"}（${claim?.reason ?? "无"}）输入就绪=${ub?.ok === true ? "是" : "否"} 首谈就绪=${lenny?.ok === true ? "是" : "否"}`);
          log("0472 五源环境重构造", JSON.stringify(observed.fiveSourcesRetry));
          setup = await prepareFiveDirtySources(page, { summary, testInfo, reason: "ROW-412:retry" });
          setupAttempts.push({ attempt: 2, ok: Boolean(setup.ok), reason: setup.reason ?? null, steps: setup.steps ?? [] });
        }
        observed.fiveSourcesSetup = {
          ok: setup.ok, reason: setup.reason ?? null, steps: setup.steps ?? [], econ: setup.econ ?? null,
          candidate: setup.candidate ?? null, sum4: setup.sum4 ?? null, portableAmt: setup.portableAmt ?? null,
          expectedPortableSpend: setup.expectedPortableSpend ?? null, attempts: setupAttempts,
        };
        if (!setup.ok) {
          markRowFailed(testInfo, "RN-1127-0472", "state", `五源脏钱环境构造失败（已含一次离场重进重构造）：${setup.reason ?? "unknown"}；尝试=${JSON.stringify(setupAttempts.map((a) => ({ attempt: a.attempt, ok: a.ok, reason: a.reason })))}`);
          return;
        }
        const cand = setup.candidate;
        unlock472Node = cand;
        const opened = await openTreeByKey(page, { testInfo, reason: "ROW-412:0472" });
        if (!opened.ok) { markRowFailed(testInfo, "RN-1127-0472", "input", "黑市货源面板无法打开"); return; }
        const sb = await selectTreeBranch(page, cand.branch);
        const sn = sb.ok ? await selectTreeNode(page, cand.id, { expectName: cand.name }) : { ok: false };
        if (!sn.ok) { markRowFailed(testInfo, "RN-1127-0472", "input", `目标节点不可选中（${cand.id}）`); return; }
        const before = await readGameEconomy(page);
        await shot("07-sources-before.png", "0472 解锁前五源余额");
        if (!before) { markRowFailed(testInfo, "RN-1127-0472", "state", "解锁前余额状态不可读"); return; }
        const sum4 = before.sources.cash + before.sources.stash + before.sources.baseCash + before.sources.deskDirty;
        const expectedPortableSpend = cand.cost - sum4;
        observed.sourcesBefore = { candidate: cand, cost: cand.cost, sum4, expectedPortableSpend, sources: before.sources, deposit: before.deposit };
        const unlocked = await unlockNodeViaUi(page, cand.id, { timeoutMs: 9_000 });
        const after = unlocked.after ?? await readGameEconomy(page);
        const stAfter = await readTreeState(page);
        const afterNode = (stAfter?.nodes ?? []).find((n) => n.id === cand.id) ?? null;
        await shot("08-unlock.png", "0472 解锁后");
        await shot("09-sources-after.png", "0472 解锁后五源余额");

        unlock472Problems = [];
        if (!unlocked.confirm) unlock472Problems.push("confirm-dialog-missing");
        if (!unlocked.dialogGone) unlock472Problems.push("confirm-dialog-not-closed");
        if (!unlocked.unlocked || !(after?.tree ?? []).includes(cand.id)) unlock472Problems.push("node-not-unlocked");
        if (afterNode?.status !== "passed") unlock472Problems.push(`node-status:${afterNode?.status ?? "none"}`);
        if (stAfter?.showcase?.ownedVisible !== true) unlock472Problems.push("owned-card-not-visible");
        if (after?.freeResearch) unlock472Problems.push("free-research-enabled");

        deduction472Problems = dirtyDeductionMismatches(before, after, cand.cost);
        portable472Problems = [];
        const portableDelta = before.sources.portable - (after?.sources?.portable ?? 0);
        if (!(expectedPortableSpend > 0)) portable472Problems.push(`expected-not-positive:${expectedPortableSpend}`);
        if (portableDelta !== expectedPortableSpend) portable472Problems.push(`portable-delta:${portableDelta}!=${expectedPortableSpend}`);

        observed.sourcesAfter = { sources: after?.sources ?? null, deposit: after?.deposit ?? null, portableDelta, deductionMismatches: deduction472Problems, portableProblems: portable472Problems };
        summary.rows["RN-1127-0472"] = {
          status: "executed",
          expected: "五源脏钱均备有余额；解锁指定节点时按随身现金→现金寄存→建筑现金→洗钱台待洗→随身洗钱机待洗扣款，银行存款不参与",
          actual: {
            candidate: cand.id, cost: cand.cost, sum4, expectedPortableSpend,
            setupSteps: setup.steps ?? [], beforeSources: before.sources, afterSources: after?.sources ?? null,
            depositBefore: before.deposit, depositAfter: after?.deposit ?? null,
            portableDelta, deductionMismatches: deduction472Problems, portableProblems: portable472Problems,
            unlockProblems: unlock472Problems,
            note: "CSV 写 5000 美元节点（如 lockpick）；源码 tree.ts lockpick research=4000，按源码金额核对；五源由产品命令/交互构造，不启用 free_research",
          },
        };
        addStep(testInfo, "RN-1127-0472", unlock472Problems.length + deduction472Problems.length + portable472Problems.length === 0 ? "passed" : "failed",
          `节点=${cand.id} 费用=${cand.cost} 前四项和=${sum4} 前portable=${before.sources.portable} 后portable=${after?.sources?.portable ?? "?"} 扣款差异=${deduction472Problems.join(",") || "无"} 问题=${unlock472Problems.length + portable472Problems.length}`);
        saveResult(testInfo);
      });

      // 统一硬断言（对应 assert.json，按 // A* 行号同步）
      expect(duplicateProblems, "已解锁节点重复操作应返回「已研究」且界面保持已解锁/无解锁按钮").toEqual([]); // A1
      expect(repeatBalanceProblems, "重复操作不应重复扣款或重复写 tree（五源与 deposit 不变）").toEqual([]); // A2
      expect(entryProblems, "H/ESC/莱尼菜单/黑市商品卡入口均应能打开黑市货源").toEqual([]); // A3
      expect(entryConsistencyProblems, "各入口应打开同一面板（标题/视图/8 分支序列一致）").toEqual([]); // A4
      expect(unlock472Problems, "0472 解锁确认弹窗/写入 g.p.tree/owned 卡片应满足").toEqual([]); // A5
      expect(deduction472Problems, "0472 解锁应按 spendDirtyCash 顺序逐源扣款且 deposit 不变").toEqual([]); // A6
      expect(portable472Problems, "0472 解锁应实际扣到最后一源 portable 且金额等于 cost-前四项和").toEqual([]); // A7
      expect(unmetRows, "三行业务均应执行（不允许行跳过冒充通过）").toEqual([]); // A8
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      expect(badShots.map((s) => s.name), "证据截图缺失或过小").toEqual([]); // A9
    } finally {
      try {
        await closeTreePanel(page).catch(() => false);
        await closeShopPanel(page).catch(() => false);
        await closeAllPanels(page).catch(() => undefined);
        summary.cleanup = {
          resetStory: "initTestEnv resetStory(clearResearchTree)" ,
          plotsOrDeposit: "GM rent1/deposit 仅按需 setup（记录 summary.gm）；自有地块/房屋/开户存款保留",
          treeUnlockPersisted: Boolean(unlock472Node?.id),
          treeUnlockNode: unlock472Node?.id ?? null,
          dirtyCashSpent: unlock472Node?.cost ?? null,
          dirtyCashNote: "解锁消耗脏钱不可回滚；洗钱台待洗/随身洗钱机剩余由产品自然结算，GM 无退还能力",
        };
        await shot("10-restored.png", "收尾状态").catch(() => undefined);
      } catch { /* cleanup best-effort */ }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }
  });
});
