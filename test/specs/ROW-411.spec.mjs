/**
 * ROW-411 RN-1127-0404~0406｜查看节点状态、据点门槛、搜索与可解锁筛选 / 解锁商品节点后再到黑市购买 / 从黑市购买已解锁商品
 * 一句话目的：在 H 打开的黑市货源树读取节点状态/据点门槛/搜索/仅看可解锁筛选（0404），用产品 UI 解锁一个未解锁商品节点并到黑市单独购买（0405），再从黑市购买同一已解锁商品核对单独扣款（0406）。步骤链：S0 前置+打开树 → 0404 只读检查 → 0405 解锁+黑市购买 → 0406 再次黑市购买 → Z 收尾。WI DEV-B08-01 batch=B08。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次前置：initTestEnv(motel,{force:true,ensureOnFoot:true}) → closeIntro → ensureInput → ensureLennyStart（lennyStart<1 时产品命令 guide.skip）；黑市货源为 H 面板，无需步行/TP；
 *   - 入口：H（menu.tree 默认 KeyH）；面板根 #ui .panel[data-panel="tree"] [data-rn-component="supply-tree-view"]；节点/分支/展示舱锚点见 flows/b08-dev-b08-01.mjs 头部；
 *   - 状态驱动等待：打开面板/切分支/点节点/搜索/筛选/确认弹窗/g.p.tree 写入/商店打开与购买全部 pollUntil；不使用固定 sleep 当就绪判据；
 *   - 硬断言只读产品状态与语义 DOM：8 分支 data-branch 顺序、节点状态类与 g.p.tree/passed 一致、搜索 dim 集合、onlyReady 与 is-ready-pay 集合一致、解锁扣款按 spendDirtyCash 顺序逐源相等、购买按 spendShopCash 顺序逐源相等且 deposit 不变、背包 +1；文案（标签/价格/提示）只记录 info；
 *   - 旧 CSV 写 lockpick 为 5000 美元节点，源码 tree.ts 为 research=4000，按源码核对并记录差异；不启用 GM 免扣款（if freeResearch 为真先用 GM 关闭并记录）；
 *   - 购买物品在 finally 用 GM removeItem 回收（best-effort），解锁写入 g.p.tree 属产品不可逆状态，记录限制；
 *   - 零 skip：initTestEnv 失败按产品 travel.go（force+ensureOnFoot）重建一次；已拥有 CTA 打不开黑市时按产品莱尼菜单「黑市」+ 商品搜索重构造；
 *     整链前置失败记 failed 步骤并抛错，行级缺口记 markRowFailed 后由末尾 expect(unmetRows).toEqual([]) 硬断言判失败，任何路径不落地 skip。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(motel,{force:true,ensureOnFoot:true})；closeIntro；ensureInput；ensureLennyStart；关闭 freeResearch（若开）
 *      动作：按 H 打开黑市货源 → 等 supply-tree-view 与 8 分支可见
 *      断言：面板与树视图可见（失败 → 记录失败步骤并抛错（零 skip））
 *      证据：00-env.png、01-tree-open.png
 *   RN-1127-0404 节点状态/据点门槛/搜索/筛选（只读）
 *      动作：读 8 分支 data-branch/标签；遍历 8 分支读节点 status/tier/badge/sub；搜索当前分支首节点 id；清空；切换仅看可解锁筛选再切回
 *      断言：A1 分支 id 顺序===源码 8 分支；A2 节点问题数组为空（每节点唯一 is-st-*、passed 与 g.p.tree 一致、tierLabel 为「基础」或「需N级据点」）；A3 搜索命中问题数组为空；A4 筛选问题数组为空（aria-pressed/ready 集合/dim 集合一致）
 *      证据：02-ready-filter.png、03-0404-search.png
 *      结果：summary.rows["RN-1127-0404"].status="executed"
 *   RN-1127-0405 解锁商品节点后再到黑市购买
 *      前置：候选集 SUPPLY_CANDIDATES 选第一个未解锁节点（level0 无前置、非武器）；总脏钱不足则 GM 现金签收（记录 summary.gm）
 *      动作：切分支→点节点→记五源+deposit→点解锁 CTA→确认弹窗点 confirm→轮询 g.p.tree 含节点→读 after→点 owned CTA 打开黑市（失败则产品莱尼菜单「黑市」+ 商品搜索重构造，记录 attempts）→记余额/背包→点主按钮购买→轮询背包+1
 *      断言：A5 解锁流程问题数组为空（确认弹窗出现、节点写入 tree、ownedCard 可见）；A6 解锁扣款差异数组为空（按 spendDirtyCash 顺序逐源相等、deposit 不变）；A7 购买问题数组为空（卡为 buy/可见、背包+1、按 spendShopCash 顺序逐源相等、deposit 不变）
 *      证据：04-0405-unlocked.png、05-0405-shop.png、06-0405-bought.png
 *      结果：summary.rows["RN-1127-0405"].status="executed"
 *   RN-1127-0406 从黑市购买已解锁商品
 *      动作：关黑市后回到树点 owned CTA 再打开黑市（同样保留莱尼黑市入口重构造）→选中同一已解锁商品→记余额/背包→点主按钮购买→轮询背包再+1
 *      断言：A8 第二次购买问题数组为空（黑市打开、商品卡 state=buy、背包+1、单独扣款按 spendShopCash 逐源相等、deposit 不变）
 *      证据：07-0406-shop.png、08-0406-bought.png
 *      结果：summary.rows["RN-1127-0406"].status="executed"
 *   Z 收尾
 *      动作：关弹窗/面板/escMenu；GM 回收本次购买物品（best-effort）；截 09-restored.png；attach steps + result.json
 *      断言：A9 三行均 executed 且 unmetRows===[]；A10 截图完整性（assert.json 列出的截图均存在且 >1KB）；A11 研究树快照可读
 *
 * 前置 / 失败口径（零 skip；整链前置失败即抛错，行级缺口由末尾 unmetRows 硬断言判失败）：
 *   - scene：initTestEnv(motel) 失败
 *   - input：ensureInput 失败；H/面板 API 打不开树；确认弹窗/商店面板/商品卡找不到
 *   - state：无未解锁候选节点；脏钱不足且 GM 签收失败；lennyStart 无法补齐；余额/树/背包不收敛（产品失败不 skip）
 *   - inventory：不消耗一次性资源；购买品用 GM 回收（记录）
 *
 * 资源预算：解锁 1 个货源节点（g.p.tree 持久化，不可回滚）+ 同一商品购买 2 次；GM 仅可能用于现金签收（脏钱不足 setup）与 finally removeItem 回收；不启用 free_research。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、01-tree-open.png、02-ready-filter.png、03-0404-search.png、04-0405-unlocked.png、
 *   05-0405-shop.png、06-0405-bought.png、07-0406-shop.png、08-0406-bought.png、09-restored.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：约 90–150 秒（test.setTimeout 360s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { gmRemoveItem, gmRunCommand } from "../flows/gm.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { lennyMenuAction } from "../flows/b08-dev-b08-02.mjs";
import {
  TREE_BRANCH_IDS, pickUnlockedCandidate, readGameEconomy, readTreeState, readShopState,
  openTreeByKey, closeTreePanel, closeShopPanel, selectTreeBranch, selectTreeNode,
  setTreeSearch, toggleOnlyReady, openShopFromOwnedCta, shopFindAndSelect, buyShopSelected,
  unlockNodeViaUi, ensureLennyStart, ensureDirtyCashAtLeast, dirtyDeductionMismatches,
} from "../flows/b08-dev-b08-01.mjs";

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

const CASE_ID = "ROW-411";
const CASE_IDS = ["RN-1127-0404", "RN-1127-0405", "RN-1127-0406"];
const steps = [];
const shots = [];
const summary = { wi: "DEV-B08-01", rows: {}, gm: [], observed: {} };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0404~0406｜查看节点状态、据点门槛、搜索与可解锁筛选 / 解锁商品节点后再到黑市购买 / 从黑市购买已解锁商品",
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
const parseUsd = (text) => {
  const m = String(text || "").replace(/,/g, "").match(/\$([0-9]+)/);
  return m ? Number(m[1]) : null;
};
const closeAllPanels = async (page) => {
  for (let i = 0; i < 4; i += 1) {
    await page.keyboard.press("Escape").catch(() => undefined);
    await page.waitForTimeout(120);
  }
  await page.evaluate(() => { try { window.__panels?.closeAll?.(); } catch { /* ignore */ } }).catch(() => undefined);
};

// [零 skip 前置构造] 已拥有 CTA 打开黑市失败时，用产品莱尼交互菜单「黑市」入口 + 商品搜索重构造（不改判据/阈值）。
// 实测 0405 曾因「已拥有 CTA 未能打开黑市或聚焦商品」整条 skip；此处先走原 CTA 路径，失败再走产品入口。
const constructShopForOffer = async (page, itemId, { reason, searchName }) => {
  const attempts = [];
  const viaCta = await openShopFromOwnedCta(page, itemId, { timeoutMs: 6_000 });
  attempts.push({ via: "owned-cta", ok: Boolean(viaCta.ok), reason: viaCta.reason ?? null });
  if (viaCta.ok) return { ok: true, via: "owned-cta", attempts, state: viaCta.state };
  await closeTreePanel(page);
  const lm = await lennyMenuAction(page, "market").catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  const opened = await pollUntil(
    () => readShopState(page),
    (s) => Boolean(s && s.open && s.viewVisible),
    { timeoutMs: 6_000, pollMs: 150, label: `${reason}:shop-via-lenny` },
  );
  attempts.push({ via: "lenny-market", ok: Boolean(lm.ok && opened.ok), reason: lm.reason ?? lm.res?.reason ?? null });
  if (!opened.ok) return { ok: false, via: "failed", attempts, state: opened.value ?? await readShopState(page) };
  const found = await shopFindAndSelect(page, itemId, { searchName, timeoutMs: 5_000 });
  attempts.push({ via: "shop-search-select", ok: Boolean(found.ok), reason: found.reason ?? null });
  return { ok: Boolean(found.ok), via: found.ok ? "lenny-market+search" : "failed", attempts, state: found.state ?? await readShopState(page) };
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-411｜黑市货源树", () => {
  test("RN-1127-0404~0406｜查看节点状态、据点门槛、搜索与可解锁筛选 / 解锁商品节点后再到黑市购买 / 从黑市购买已解锁商品", async ({ game }, testInfo) => {
    test.setTimeout(360_000);
    const { page } = game;
    saveResult(testInfo);
    const observed = summary.observed;
    let candidate = null;
    let purchasedCount = 0;
    let unlockResult = null;
    let unlockProblems = [];
    let unlockDeductionProblems = [];
    let purchaseProblems1 = [];
    let purchaseProblems2 = [];
    let branchProblems = [];
    let nodeProblems = [];
    let searchProblems = [];
    let filterProblems = [];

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
      await test.step("S0 场景与黑市货源前置", async () => {
        const init = await initTestEnv(page, "motel", { force: true, ensureOnFoot: true, testInfo, why: "ROW-411" });
        addStep(testInfo, "S0 场景就绪", init.ok ? "passed" : "failed", `场景=motel 方式=${init.scene?.how ?? "无"} 原因=${init.reason ?? "无"}`);
        if (!init.ok) {
          for (const id of CASE_IDS) markRowFailed(testInfo, id, "scene", `initTestEnv(motel) 失败：${init.reason ?? "unknown"}`);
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
        addStep(testInfo, "S0 莱尼首谈状态", lenny.ok ? "passed" : "failed", `已首谈=${lenny.after?.lennyStart ?? 0} 需补齐=${lenny.changed ? "是" : "否"}`);
        if (!lenny.ok) {
          for (const id of CASE_IDS) markRowFailed(testInfo, id, "state", "lennyStart 无法补齐（guide.skip 失败）");
          failHard(testInfo, "前置未满足： 莱尼首谈前置无法建立");
        }
        let gameEconomy = await readGameEconomy(page);
        if (gameEconomy?.freeResearch) {
          const off = await gmRunCommand(page, "free_research").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          summary.gm.push({ action: "free_research 关闭（cleanup）", ok: off?.ok === true, error: off?.error ?? null });
          gameEconomy = await readGameEconomy(page);
        }
        await shot("00-env.png", "场景与输入就绪");
        const opened = await openTreeByKey(page, { testInfo, reason: "ROW-411" });
        addStep(testInfo, "S0 打开黑市货源", opened.ok ? "passed" : "failed", `方式=${opened.via} 标题=${opened.state?.title ?? "无"} 分支数=${opened.state?.branches?.length ?? 0}`);
        if (!opened.ok) {
          for (const id of CASE_IDS) markRowFailed(testInfo, id, "input", `黑市货源面板无法打开（via=${opened.via}）`);
          failHard(testInfo, `前置未满足： 黑市货源面板无法打开（via=${opened.via}）`);
        }
        await shot("01-tree-open.png", "黑市货源面板打开");
      });

      await test.step("RN-1127-0404 节点状态/门槛/搜索/筛选", async () => {
        let st = await readTreeState(page);
        const branchIds = (st?.branches ?? []).map((b) => b.id);
        observed.branches = { title: st?.title ?? "", ids: branchIds, labels: (st?.branches ?? []).map((b) => b.label), counts: (st?.branches ?? []).map((b) => b.count) };
        if (JSON.stringify(branchIds) !== JSON.stringify([...TREE_BRANCH_IDS])) branchProblems.push(`branch-ids:${branchIds.join(",")}`);
        if (st?.title !== "黑市货源") branchProblems.push(`title:${st?.title ?? "无"}`);

        const econ = await readGameEconomy(page);
        const treeSet = new Set(econ?.tree ?? []);
        const statusCounts = { passed: 0, available: 0, years: 0, locked: 0 };
        const tierCounts = { base: 0, tiered: 0 };
        const samples = [];
        for (const b of st.branches) {
          const sel = await selectTreeBranch(page, b.id);
          if (!sel.ok || !sel.state) { nodeProblems.push(`branch-open:${b.id}`); continue; }
          for (const n of sel.state.nodes) {
            if (n.statusCount !== 1 || !n.status) nodeProblems.push(`status-class:${n.id}:${n.statusCount}`);
            if (n.status) statusCounts[n.status] += 1;
            if (n.status === "passed" && !treeSet.has(n.id)) nodeProblems.push(`passed-not-in-tree:${n.id}`);
            if (n.status !== "passed" && treeSet.has(n.id)) nodeProblems.push(`tree-not-passed-ui:${n.id}:${n.status}`);
            if (!/^(基础|需[0-9]+级据点)$/.test(n.tierLabel)) nodeProblems.push(`tier-label:${n.id}:${n.tierLabel}`);
            if (n.tierLabel === "基础") tierCounts.base += 1; else tierCounts.tiered += 1;
            if (samples.length < 12) samples.push({ id: n.id, status: n.status, tier: n.tierLabel, badge: n.badgeText, sub: n.subText });
          }
        }
        observed.nodeStates = { statusCounts, tierCounts, samples, treeSize: treeSet.size };

        await selectTreeBranch(page, TREE_BRANCH_IDS[0]);
        st = await readTreeState(page);
        const first = st?.nodes?.[0] ?? null;
        if (!first) {
          searchProblems.push("no-node-to-search");
        } else {
          const query = first.id;
          await setTreeSearch(page, query);
          const afterSearch = await readTreeState(page);
          const nodes = afterSearch?.nodes ?? [];
          const target = nodes.find((n) => n.id === query);
          if (!target) searchProblems.push(`target-missing:${query}`);
          else if (target.dim) searchProblems.push(`target-dim:${query}`);
          for (const n of nodes) {
            if (n.id !== query && !n.dim) searchProblems.push(`non-target-not-dim:${n.id}`);
          }
          if (afterSearch?.toolbar?.filterEmptyVisible) searchProblems.push("filter-empty-visible");
          observed.search = { query, nodes: nodes.length, matched: nodes.filter((n) => !n.dim).map((n) => n.id), filterEmpty: afterSearch?.toolbar?.filterEmptyVisible ?? null };
          await shot("03-0404-search.png", "搜索货源结果");
          await setTreeSearch(page, "");
        }

        const beforeFilter = await readTreeState(page);
        const toggled = await toggleOnlyReady(page);
        const afterOn = toggled.state ?? await readTreeState(page);
        if (!toggled.ok || !afterOn?.toolbar?.onlyReady) filterProblems.push("filter-not-on");
        const nodesOn = afterOn?.nodes ?? [];
        const readyCount = nodesOn.filter((n) => n.ready).length;
        for (const n of nodesOn) {
          if (n.ready && n.dim) filterProblems.push(`ready-dim:${n.id}`);
          if (!n.ready && !n.dim) filterProblems.push(`nonready-not-dim:${n.id}`);
        }
        if (readyCount === 0 && !afterOn?.toolbar?.filterEmptyVisible) filterProblems.push("filter-empty-not-visible");
        if (readyCount > 0 && afterOn?.toolbar?.filterEmptyVisible) filterProblems.push("filter-empty-visible-with-ready");
        observed.onlyReady = { readyCount, filterEmpty: afterOn?.toolbar?.filterEmptyVisible ?? null, btnText: afterOn?.toolbar?.readyBtnText ?? "", dimCount: nodesOn.filter((n) => n.dim).length, toggleOk: toggled.ok, problems: [...filterProblems] };
        await shot("02-ready-filter.png", "仅看可解锁筛选");
        const toggledOff = await toggleOnlyReady(page);
        observed.onlyReady.toggleOffOk = toggledOff.ok; observed.onlyReady.afterOffOnlyReady = toggledOff.state?.toolbar?.onlyReady ?? null;
        if (!toggledOff.ok || toggledOff.state?.toolbar?.onlyReady) filterProblems.push("filter-not-off");
        if (beforeFilter?.toolbar?.onlyReady) filterProblems.push("filter-was-on-before");

        summary.rows["RN-1127-0404"] = {
          status: "executed",
          expected: "记录基础/需X级据点与四态、搜索结果、可解锁筛选结果及异常",
          actual: {
            branches: branchIds, nodeStates: observed.nodeStates, search: observed.search, onlyReady: observed.onlyReady,
            branchProblems: branchProblems.length, nodeProblems: nodeProblems.length, searchProblems: searchProblems.length, filterProblems: filterProblems.length,
            sourceNote: "节点状态/门槛按 tree.ts 与当前 g.p.tree 核对；旧 CSV 5000 美元节点在当前源码 lockpick=4000",
          },
        };
        addStep(testInfo, "RN-1127-0404", branchProblems.length + nodeProblems.length + searchProblems.length + filterProblems.length === 0 ? "passed" : "failed",
          `分支=${branchIds.length} 状态=${JSON.stringify(statusCounts)} 门槛基础=${tierCounts.base}/分级=${tierCounts.tiered} 搜索命中=${(observed.search?.matched ?? []).length} 可解锁=${readyCount} 问题=${branchProblems.length + nodeProblems.length + searchProblems.length + filterProblems.length}`);
        saveResult(testInfo);
      });

      await test.step("RN-1127-0405 解锁商品节点后再到黑市购买", async () => {
        let gameEconomy = await readGameEconomy(page);
        candidate = pickUnlockedCandidate(gameEconomy);
        observed.candidate = candidate;
        if (!candidate) {
          markRowFailed(testInfo, "RN-1127-0405", "state", "候选商品节点均已解锁，无法验证解锁动作");
          return;
        }
        if (gameEconomy.sources.total < candidate.cost) {
          const top = await ensureDirtyCashAtLeast(page, candidate.cost, { summary, locId: "motel", reason: "0405 解锁前补足脏钱" });
          observed.cashTopup0405 = { ok: top.ok, granted: top.granted ?? 0, before: top.before?.sources?.total ?? null, after: top.after?.sources?.total ?? null };
          gameEconomy = await readGameEconomy(page);
        }
        if (!gameEconomy || gameEconomy.sources.total < candidate.cost) {
          markRowFailed(testInfo, "RN-1127-0405", "state", `脏钱不足且补款失败（total=${gameEconomy?.sources?.total ?? "?"} cost=${candidate.cost}）`);
          return;
        }
        const treeOpen = await readTreeState(page);
        if (!treeOpen?.open) {
          const reopened = await openTreeByKey(page, { testInfo, reason: "ROW-411:0405" });
          if (!reopened.ok) { markRowFailed(testInfo, "RN-1127-0405", "input", "黑市货源面板无法重新打开"); return; }
        }
        const selBranch = await selectTreeBranch(page, candidate.branch);
        if (!selBranch.ok) { markRowFailed(testInfo, "RN-1127-0405", "input", `分支不可切换（${candidate.branch}）`); return; }
        const selNode = await selectTreeNode(page, candidate.id, { expectName: candidate.name });
        observed.selected0405 = { nodeId: candidate.id, reason: selNode.reason ?? null, showcase: selNode.state?.showcase ?? null, toolbar: (await readTreeState(page))?.toolbar ?? null };
        if (!selNode.ok) { markRowFailed(testInfo, "RN-1127-0405", "input", `节点不可选中（${candidate.id}）：${selNode.reason ?? "wait-timeout"}`); return; }
        const beforeUnlock = await readGameEconomy(page);
        unlockResult = await unlockNodeViaUi(page, candidate.id);
        if (!unlockResult.confirm && unlockResult.reason) {
          markRowFailed(testInfo, "RN-1127-0405", "input", `解锁 CTA 不可用：${unlockResult.reason}`);
          return;
        }
        const stAfterUnlock = await readTreeState(page);
        const passedNow = stAfterUnlock?.nodes?.find((n) => n.id === candidate.id);
        unlockProblems = [];
        unlockProblems.push(...(unlockResult.confirm ? [] : ["confirm-dialog-missing"]));
        unlockProblems.push(...(unlockResult.dialogGone ? [] : ["confirm-dialog-not-closed"]));
        unlockProblems.push(...(unlockResult.unlocked ? [] : ["tree-not-updated"]));
        unlockProblems.push(...(unlockResult.after?.tree?.includes(candidate.id) ? [] : ["after-tree-missing"]));
        unlockProblems.push(...(stAfterUnlock?.showcase?.ownedVisible ? [] : ["owned-card-not-visible"]));
        unlockProblems.push(...(passedNow?.status === "passed" ? [] : [`node-status-after:${passedNow?.status ?? "none"}`]));
        unlockProblems.push(...(stAfterUnlock?.showcase?.name === candidate.name ? [] : [`showcase-name:${stAfterUnlock?.showcase?.name ?? "none"}`]));
        unlockProblems.push(...(unlockResult.after?.freeResearch ? ["free-research-enabled"] : []));
        unlockDeductionProblems = dirtyDeductionMismatches(beforeUnlock, unlockResult.after, candidate.cost);
        observed.unlock0405 = {
          candidate, confirm: unlockResult.confirm, confirmText: unlockResult.confirmText, unlocked: unlockResult.unlocked,
          dialogGone: unlockResult.dialogGone, reason: unlockResult.reason ?? null, toasts: unlockResult.toasts?.slice(-3) ?? [],
          before: beforeUnlock?.sources ?? null, after: unlockResult.after?.sources ?? null, price: candidate.cost,
          deductionMismatches: unlockDeductionProblems, problems: unlockProblems, clickProbe: unlockResult.clickProbe ?? null,
          depositBefore: beforeUnlock?.deposit ?? null, depositAfter: unlockResult.after?.deposit ?? null,
        };
        await shot("04-0405-unlocked.png", "0405 节点解锁后");
        addStep(testInfo, "RN-1127-0405 解锁", unlockProblems.length === 0 ? "passed" : "failed",
          `节点=${candidate.id} 费用=${candidate.cost} 确认弹窗=${unlockResult.confirm ? "出现" : "未出现"} tree写入=${unlockResult.unlocked ? "是" : "否"} 扣款差异=${unlockDeductionProblems.join(",") || "无"} 问题=${unlockProblems.length}`);

        const opened = await constructShopForOffer(page, candidate.id, { reason: "ROW-411:0405", searchName: candidate.name });
        observed.shop0405Open = { ok: opened.ok, via: opened.via, attempts: opened.attempts, selected: opened.state?.selectedOfferId ?? null, title: opened.state?.title ?? "" };
        log("0405 黑市入口构造", JSON.stringify(opened.attempts));
        if (!opened.ok) {
          markRowFailed(testInfo, "RN-1127-0405", "input", `已拥有 CTA 与莱尼黑市入口均未能打开黑市或聚焦商品（${JSON.stringify(opened.attempts)}）`);
          return;
        }
        const shopState = opened.state ?? await readShopState(page);
        const card = (shopState?.cards ?? []).find((c) => c.offer === candidate.id) ?? null;
        const price = parseUsd(shopState?.primary?.text) ?? parseUsd(card?.foot) ?? null;
        observed.shop0405 = { card, primary: shopState?.primary ?? null, price };
        await shot("05-0405-shop.png", "0405 黑市找到已解锁商品");
        if (!price || price <= 0) {
          markRowFailed(testInfo, "RN-1127-0405", "state", `无法从界面读取商品买价（primary=${shopState?.primary?.text ?? "无"}）`);
          return;
        }
        const purchase1 = await buyShopSelected(page, candidate.id, { price, pooled: Boolean(candidate.pooled) });
        if (purchase1.ok) purchasedCount += 1;
        purchaseProblems1 = [];
        purchaseProblems1.push(...(card?.state === "buy" ? [] : [`card-state:${card?.state ?? "missing"}`]));
        purchaseProblems1.push(...(card?.visible ? [] : ["card-not-visible"]));
        purchaseProblems1.push(...(purchase1.invBefore >= 0 && purchase1.invAfter === purchase1.invBefore + 1 ? [] : [`inv:${purchase1.invBefore}->${purchase1.invAfter}`]));
        purchaseProblems1.push(...(purchase1.waitOk ? [] : ["purchase-not-settled"]));
        purchaseProblems1.push(...(purchase1.mismatches ?? []));
        purchaseProblems1.push(...(purchase1.after?.freeResearch ? ["free-research-enabled"] : []));
        observed.purchase0405 = {
          itemId: candidate.id, price, invBefore: purchase1.invBefore, invAfter: purchase1.invAfter,
          before: purchase1.before?.sources ?? null, after: purchase1.after?.sources ?? null,
          depositBefore: purchase1.before?.deposit ?? null, depositAfter: purchase1.after?.deposit ?? null,
          primaryText: purchase1.primaryText, mismatches: purchase1.mismatches ?? [], problems: purchaseProblems1, toasts: purchase1.toasts?.slice(-3) ?? [],
        };
        await shot("06-0405-bought.png", "0405 黑市购买后");
        addStep(testInfo, "RN-1127-0405 黑市购买", purchaseProblems1.length === 0 ? "passed" : "failed",
          `商品=${candidate.id} 买价=${price} 背包=${purchase1.invBefore}→${purchase1.invAfter} 余额=${purchase1.before?.sources?.total ?? "?"}→${purchase1.after?.sources?.total ?? "?"} 差异=${(purchase1.mismatches ?? []).join(",") || "无"} 问题=${purchaseProblems1.length}`);

        summary.rows["RN-1127-0405"] = {
          status: "executed",
          expected: "解锁动作完成并按解锁金额扣款与更新状态；进入黑市查找商品并单独购买、单独扣款",
          actual: {
            candidate: candidate.id, unlockCost: candidate.cost,
            confirmDialog: unlockResult.confirm, unlocked: unlockResult.unlocked,
            unlockProblems, unlockDeductionMismatches: unlockDeductionProblems,
            beforeUnlock: beforeUnlock?.sources ?? null, afterUnlock: unlockResult.after?.sources ?? null,
            shopOpen: opened.ok, cardState: card?.state ?? null, buyPrice: price,
            invBefore: purchase1.invBefore, invAfter: purchase1.invAfter,
            purchaseDeductionMismatches: purchase1.mismatches ?? [], purchaseProblems: purchaseProblems1,
            beforePurchase: purchase1.before?.sources ?? null, afterPurchase: purchase1.after?.sources ?? null,
            depositBefore: purchase1.before?.deposit ?? null, depositAfter: purchase1.after?.deposit ?? null,
          },
        };
        saveResult(testInfo);
      });

      await test.step("RN-1127-0406 从黑市购买已解锁商品", async () => {
        if (!candidate || !unlockResult?.unlocked) {
          markRowFailed(testInfo, "RN-1127-0406", "state", "前置节点未解锁，无法验证已解锁商品购买");
          return;
        }
        await closeShopPanel(page);
        const treeState = await readTreeState(page);
        if (!treeState?.open) {
          const reopened = await openTreeByKey(page, { testInfo, reason: "ROW-411:0406" });
          if (!reopened.ok) { markRowFailed(testInfo, "RN-1127-0406", "input", "黑市货源面板无法重新打开"); return; }
        }
        const branch = await selectTreeBranch(page, candidate.branch);
        const node = branch.ok ? await selectTreeNode(page, candidate.id, { expectName: candidate.name }) : { ok: false };
        if (!node.ok) { markRowFailed(testInfo, "RN-1127-0406", "input", `目标节点不可选中（${candidate.id}）`); return; }
        const opened = await constructShopForOffer(page, candidate.id, { reason: "ROW-411:0406", searchName: candidate.name });
        observed.shop0406Open = { ok: opened.ok, via: opened.via, attempts: opened.attempts, selected: opened.state?.selectedOfferId ?? null, title: opened.state?.title ?? "", shop: opened.state?.shop ?? null };
        log("0406 黑市入口构造", JSON.stringify(opened.attempts));
        if (!opened.ok) { markRowFailed(testInfo, "RN-1127-0406", "input", `未能从树 CTA 或莱尼黑市入口打开黑市（${JSON.stringify(opened.attempts)}）`); return; }
        const shopState = opened.state ?? await readShopState(page);
        const card = (shopState?.cards ?? []).find((c) => c.offer === candidate.id) ?? null;
        const price = parseUsd(shopState?.primary?.text) ?? parseUsd(card?.foot) ?? null;
        observed.shop0406 = { card, primary: shopState?.primary ?? null, price };
        await shot("07-0406-shop.png", "0406 黑市已解锁商品");
        if (!price || price <= 0) { markRowFailed(testInfo, "RN-1127-0406", "state", "无法从界面读取商品买价"); return; }
        const purchase2 = await buyShopSelected(page, candidate.id, { price, pooled: Boolean(candidate.pooled) });
        if (purchase2.ok) purchasedCount += 1;
        purchaseProblems2 = [];
        purchaseProblems2.push(...(opened.ok ? [] : ["shop-not-open"]));
        purchaseProblems2.push(...(card?.state === "buy" ? [] : [`card-state:${card?.state ?? "missing"}`]));
        purchaseProblems2.push(...(card?.visible ? [] : ["card-not-visible"]));
        purchaseProblems2.push(...(purchase2.invBefore >= 0 && purchase2.invAfter === purchase2.invBefore + 1 ? [] : [`inv:${purchase2.invBefore}->${purchase2.invAfter}`]));
        purchaseProblems2.push(...(purchase2.waitOk ? [] : ["purchase-not-settled"]));
        purchaseProblems2.push(...(purchase2.mismatches ?? []));
        purchaseProblems2.push(...(purchase2.after?.freeResearch ? ["free-research-enabled"] : []));
        observed.purchase0406 = {
          itemId: candidate.id, price, invBefore: purchase2.invBefore, invAfter: purchase2.invAfter,
          before: purchase2.before?.sources ?? null, after: purchase2.after?.sources ?? null,
          depositBefore: purchase2.before?.deposit ?? null, depositAfter: purchase2.after?.deposit ?? null,
          primaryText: purchase2.primaryText, mismatches: purchase2.mismatches ?? [], problems: purchaseProblems2, toasts: purchase2.toasts?.slice(-3) ?? [],
        };
        await shot("08-0406-bought.png", "0406 黑市购买后");
        addStep(testInfo, "RN-1127-0406", purchaseProblems2.length === 0 ? "passed" : "failed",
          `商品=${candidate.id} 买价=${price} 背包=${purchase2.invBefore}→${purchase2.invAfter} 余额=${purchase2.before?.sources?.total ?? "?"}→${purchase2.after?.sources?.total ?? "?"} 差异=${(purchase2.mismatches ?? []).join(",") || "无"} 问题=${purchaseProblems2.length}`);
        summary.rows["RN-1127-0406"] = {
          status: "executed",
          expected: "打开莱尼黑市、找到已解锁商品并单独购买、核对买价扣款与商品增加",
          actual: {
            shopOpen: opened.ok, shopTitle: shopState?.title ?? "", cardState: card?.state ?? null, buyPrice: price,
            invBefore: purchase2.invBefore, invAfter: purchase2.invAfter,
            purchaseDeductionMismatches: purchase2.mismatches ?? [], purchaseProblems: purchaseProblems2,
            beforePurchase: purchase2.before?.sources ?? null, afterPurchase: purchase2.after?.sources ?? null,
            depositBefore: purchase2.before?.deposit ?? null, depositAfter: purchase2.after?.deposit ?? null,
          },
        };
        saveResult(testInfo);
      });

      // 统一硬断言（对应 assert.json，按 // A* 行号同步）
      const economyNow = await readGameEconomy(page);
      const treeSetFinal = new Set(economyNow?.tree ?? []);
      expect(branchProblems, "黑市货源应显示标题与源码 8 个分支页签顺序").toEqual([]); // A1
      expect(nodeProblems, "节点应有唯一状态类且 passed 与产品 g.p.tree 一致、门槛标签为「基础/需N级据点」").toEqual([]); // A2
      expect(searchProblems, "搜索节点 id 应仅命中目标（其余 dim、无空态干扰）").toEqual([]); // A3
      expect(filterProblems, "仅看可解锁筛选应只保留 ready 节点且可恢复关闭").toEqual([]); // A4
      expect(unlockProblems, "解锁确认弹窗/写入 g.p.tree/owned 卡片应满足").toEqual([]); // A5
      expect(unlockDeductionProblems, "解锁扣款应按 spendDirtyCash 顺序逐源一致且 deposit 不变").toEqual([]); // A6
      expect(purchaseProblems1, "黑市购买已解锁商品应单独扣款、背包 +1 且余额顺序一致").toEqual([]); // A7
      expect(purchaseProblems2, "再次从黑市购买已解锁商品应单独扣款、背包再 +1 且 deposit 不变").toEqual([]); // A8
      expect(unmetRows, "三行业务均应执行（不允许行跳过冒充通过）").toEqual([]); // A9
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      expect(badShots.map((s) => s.name), "证据截图缺失或过小").toEqual([]); // A10
      expect(treeSetFinal.size, "研究树快照应可读").toBeGreaterThan(0); // A11
    } finally {
      try {
        await closeShopPanel(page).catch(() => false);
        await closeTreePanel(page).catch(() => false);
        await closeAllPanels(page).catch(() => undefined);
        if (purchasedCount > 0 && candidate?.id) {
          const rm = await gmRemoveItem(page, { itemId: candidate.id, count: purchasedCount }, { retries: 2, retryMs: 700 }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          summary.gm.push({ action: `GM removeItem(${candidate.id},${purchasedCount}) 回收购买品`, ok: rm?.ok === true, error: rm?.error ?? null });
          summary.cleanup = { purchasedRemoved: rm?.ok === true, purchasedCount, itemId: candidate.id, treeUnlockPersisted: Boolean(unlockResult?.unlocked) };
        }
        await shot("09-restored.png", "收尾状态").catch(() => undefined);
      } catch { /* cleanup best-effort */ }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }
  });
});
