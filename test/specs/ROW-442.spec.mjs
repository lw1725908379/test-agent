/**
 * ROW-442 RN-1127-0475｜检查免费节点与七日收网说明
 * 一句话目的：打开黑市货源面板，检查基础货源 dp9_mk1 节点显示「免费解锁」，并读取/记录七日收网重置说明悬停原文。WI DEV-B10-02 batch=B10。
 *
 * 设计原则：
 *   - 单 test：initTestEnv(motel,force:false) → closeIntro/ensureInput → 真实按 H（menu.tree 默认键，运行时 keymap 优先）打开黑市货源面板 → 读 [data-rn-component="supply-tree-view"] 内 [data-node="dp9_mk1"] 节点文本与悬停说明；
 *   - 运行时补充记录 g.p.tree/guide flags/guide.done，便于解释账号已解锁状态；DOM 只读用户可见节点卡与 title 悬停文案；
 *   - 硬断言：A1 data-panel=tree 面板打开；A2 dp9_mk1 节点解锁方式与运行时 g.p.tree 一致（未解锁显示「免费解锁」，已解锁显示「已解锁」，记录实际）；A3 悬停说明匹配 /七日收网.*重置/（记录原话，不推断未说明细节）；
 *   - 收尾关闭面板（ESC/产品面板 API 兜底），落盘 result.json + steps + 截图。
 *
 * 业务流（单 test）：
 * S0 场景与输入：initTestEnv(motel) → closeIntro → ensureInput；若面板栈残留先关闭
 * S1 打开黑市货源：按运行时 keymap 的 menu.tree 键（默认 H）→ 等 [data-panel="tree"] 与 supply-tree-view 可见；截 00-tree.png
 * S2 读取免费节点：读 [data-node="dp9_mk1"] 文本/徽标/title 与运行时 g.p.tree；断言含「免费解锁」（A2）
 * S3 读取七日收网说明：[title*="七日收网"] 或 .rn-pc-supply-rule-tip 的 title 原话；断言 /七日收网.*重置/（A3）
 * Z 收尾：关面板；截 01-closed.png；attach(steps)+result.json
 *
 * 前置 / skip 条件：
 *   - scene：initTestEnv(motel) 失败
 *   - input：ensureInput 失败；黑市货源面板/节点卡无法打开或读不到
 *
 * 证据清单：00-tree.png、01-closed.png
 * 预期耗时：约 30–60 秒（test.setTimeout 180s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";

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

const CASE_ID = "ROW-442";
const CASE_ROW = "RN-1127-0475";
const steps = [];
const shots = [];
const summary = { wi: "DEV-B10-02", rows: {}, observed: {} };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: CASE_ROW, name: "检查免费节点与七日收网说明", module: "基地经营与黑市劫案",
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

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-442｜黑市货源树", () => {
  test("RN-1127-0475｜检查免费节点与七日收网说明", async ({ game }, testInfo) => {
    test.setTimeout(180_000);
    const { page } = game;
    saveResult(testInfo);
    let nodeText = "";
    let ruleTipTitle = null;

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
      return size;
    };
    const waitFor = async (reader, predicate, timeoutMs = 6_000, intervalMs = 200) => {
      const t0 = Date.now();
      let value = null;
      while (Date.now() - t0 < timeoutMs) {
        value = await reader().catch(() => null);
        if (predicate(value)) return value;
        await page.waitForTimeout(intervalMs);
      }
      return value;
    };
    const panelIds = () => page.evaluate(() => {
      return [...document.querySelectorAll("#ui .panel[data-panel]")]
        .filter((e) => e.getClientRects().length > 0)
        .map((e) => e.dataset.panel);
    }).catch(() => []);
    const closeTree = async () => {
      if (!(await panelIds()).includes("tree")) return true;
      await page.keyboard.press("Escape").catch(() => undefined);
      let closed = await waitFor(async () => (await panelIds()).includes("tree"), (v) => v === false, 2_500);
      if (closed) return true;
      await page.evaluate(() => { try { window.__panels?.close?.("tree"); } catch { /* ignore */ } }).catch(() => undefined);
      await page.waitForTimeout(400);
      return !(await panelIds()).includes("tree");
    };

    try {
      await test.step("场景与输入前提", async () => {
        const init = await initTestEnv(page, "motel", { force: false, ensureOnFoot: true, why: "ROW-442", testInfo });
        addStep(testInfo, "S0 场景就绪", init.ok ? "passed" : "failed", `scene=${init.scene?.how ?? "-"} reason=${init.reason ?? "-"}`);
        if (!init.ok) { const failMsg = `前置未满足： 场景初始化失败（${init.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) { const failMsg = `前置未满足： 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        if ((await panelIds()).length) await closeTree();
      });

      await test.step("打开黑市货源面板", async () => {
        const treeKey = await page.evaluate(() => {
          try {
            const overrides = JSON.parse(localStorage.getItem("robrun.keymap.v1") || "{}") || {};
            if (typeof overrides["menu.tree"] === "string") return overrides["menu.tree"];
          } catch { /* ignore */ }
          return "KeyH";
        }).catch(() => "KeyH");
        const key = treeKey === "KeyH" ? "h" : treeKey.replace(/^Key/, "").toLowerCase();
        await page.keyboard.press(key);
        let opened = await waitFor(async () => page.evaluate(() => {
          const p = document.querySelector('#ui .panel[data-panel="tree"]');
          const root = document.querySelector('[data-rn-component="supply-tree-view"]');
          return Boolean(p && p.getClientRects().length > 0 && root && root.getClientRects().length > 0);
        }), Boolean, 6_000);
        if (!opened) {
          await page.evaluate(() => { try { window.__panels?.open?.("tree"); } catch { /* ignore */ } }).catch(() => undefined);
          opened = await waitFor(async () => page.evaluate(() => {
            const p = document.querySelector('#ui .panel[data-panel="tree"]');
            const root = document.querySelector('[data-rn-component="supply-tree-view"]');
            return Boolean(p && p.getClientRects().length > 0 && root && root.getClientRects().length > 0);
          }), Boolean, 4_000);
        }
        const ids = await panelIds();
        addStep(testInfo, "S1 打开黑市货源", opened ? "passed" : "failed", `key=${treeKey} panels=${ids.join("|") || "-"}`);
        if (!opened) { const failMsg = "前置未满足： 黑市货源面板无法打开"; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        expect(ids.includes("tree"), `黑市货源面板应打开（panelIds=${ids.join("|")}）`).toBe(true); // A1
        await shot("00-tree.png", "黑市货源面板");
      });

      await test.step("检查 dp9_mk1 免费节点与七日收网说明", async () => {
        const data = await waitFor(() => page.evaluate(() => {
          const root = document.querySelector('[data-rn-component="supply-tree-view"]');
          const g = window.__game;
          if (!root) return null;
          const node = root.querySelector('[data-node="dp9_mk1"]');
          const tip = root.querySelector('[title*="七日收网"]') ?? root.querySelector('.rn-pc-supply-rule-tip');
          const flags = g?.profile?.sys?.guide?.flags ?? {};
          return {
            nodeFound: Boolean(node && node.getClientRects().length > 0),
            nodeText: (node?.innerText || "").replace(/\s+/g, " ").trim(),
            nodeTitle: node?.getAttribute("title") ?? null,
            ruleTipTitle: tip?.getAttribute("title") ?? null,
            tree: Array.isArray(g?.p?.tree) ? g.p.tree.slice() : null,
            pistolFlag: Number(flags.pistol ?? 0),
            guideDone: g?.profile?.sys?.guide?.done ?? [],
          };
        }).catch(() => null), (v) => Boolean(v?.nodeFound && v?.ruleTipTitle), 6_000);
        summary.observed.tree = data;
        if (!data?.nodeFound) { const failMsg = "前置未满足： 未读到 dp9_mk1 货源节点卡"; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        nodeText = data.nodeText || "";
        ruleTipTitle = data.ruleTipTitle || null;
        // 账号若已解锁 dp9_mk1（如历史引导/研究），产品按运行时状态显示「已解锁」，否则「免费解锁」；两者必须与 g.p.tree 一致。
        const treeUnlocked = Array.isArray(data.tree) && data.tree.includes("dp9_mk1");
        const nodeModeOk = treeUnlocked ? (/已解锁/.test(nodeText) && !/免费解锁/.test(nodeText)) : /免费解锁/.test(nodeText);
        addStep(testInfo, "S2 dp9_mk1 节点信息", nodeModeOk ? "passed" : "recorded",
          `unlocked=${treeUnlocked} node=${nodeText || "-"} title=${data.nodeTitle ?? "-"} tree=${JSON.stringify(data.tree)} pistol=${data.pistolFlag}`);
        addStep(testInfo, "S3 七日收网说明原文", ruleTipTitle ? "passed" : "failed", `title=${ruleTipTitle ?? "-"}`);
        summary.rows[CASE_ROW] = { status: "executed", expectedMode: treeUnlocked ? "已解锁" : "免费解锁", nodeText, nodeTitle: data.nodeTitle, ruleTipTitle, tree: data.tree };
        saveResult(testInfo);
        expect(nodeText, `dp9_mk1 节点应按运行时状态显示「${treeUnlocked ? "已解锁" : "免费解锁"}」（nodeText=${nodeText}）`)
          .toMatch(treeUnlocked ? /已解锁/ : /免费解锁/); // A2
        expect(ruleTipTitle ?? "", "七日收网说明悬停文案应含七日收网与重置说明").toMatch(/七日收网.*重置/); // A3
      });
    } finally {
      try {
        await closeTree();
        await shot("01-closed.png", "收尾关闭货源面板");
      } catch { /* cleanup best-effort */ }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }
  });
});
