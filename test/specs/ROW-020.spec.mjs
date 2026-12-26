/**
 * ROW-020 莱尼交谈对话逐段展示：RESET_LENNY → TP 到莱尼并正对 → 打开产品对话 → 逐段推进（≥3 段有台词）→ 对话关闭并停在「莱尼」菜单，校验 lennyStart=1、lenny_talk 完成
 * 一句话目的：以产品入口（ctl.interact speak → openPanel）打开莱尼对话，按 E/点击答案逐段推进并截图，结束时校验对话框关闭、菜单含可用选项、无暂停层、lennyStart=1 且 guide.done 含 lenny_talk，并用规则+LLM 对台词语义做软校验。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 每次 RESET_LENNY（resetStory:true, resetStoryMode:"lenny", force:true, ensureOnFoot:true）重建场景与 guide，避免复用旧客户端档位拿到错误对话分支；selfScene（test.use({ scene:false })，cases.json selfScene:true）；
 *   - 单 test / 一次执行：对话是一次性持久状态推进（talk.outcome 写服务端 guide），拆步会重复重置；
 *   - 移动优先 findStandFor（多距离×8 方向 requireMenu 校验）TP 到可交互站位，失败回退 ensureStart 定点；faceTarget(tolerance 0.08) 正对；
 *   - 打开确定性 UI（__rnDeterministicUi）让产品面板即时 settle、答案立即出现，避免逐字动画导致盲按 E 选不中答案；
 *   - 等待全部由产品状态驱动：readDialogue.dom.open/line/answers 5s 轮询、readPromptData toPass 20s、lennyStart/guide.done 5s 轮询；固定 1100ms 仅用于每段按键后的渲染等待；
 *   - 硬断言只读产品状态（guide flags/done、对话 DOM open、菜单 actions、pausePanels）；台词文本/任务卡文案/语义 LLM 评审为软断言，llm-verdict 作为附件保留；
 *   - 改逻辑先改注释，注释与代码/assert.json 同步。
 *
 * 业务流（单 test，一次前置）：
 *   S0 环境初始化
 *      前置：RN_SESSION_TOKEN/会话 bundle 可用
 *      动作：Escape 关可能残留的对话/菜单 + 等 300ms；initTestEnv(page, "motel", { resetStory:true, resetStoryMode:"lenny", force:true, ensureOnFoot:true, why:"ROW-020 reset-lenny", testInfo }) —— RESET_LENNY → travel.go 回 motel → 下车；写 text-check annotation（reset/scene/onFoot）；closeIntro(page)；readDialogState(page) 读快照 before（locId/pos/hasLiveInter/inReach/quest/talk/line/answers/panels/pausePanels/dialog/menuActions/lennyStart/guideDone/promptTitle/promptOptions/promptSource）；截 start.png（page.screenshot，未做 >1KB 校验）
 *      断言：init.ok === true（失败 → test.skip data-precondition 环境初始化失败（init.reason））
 *      证据：start.png（环境初始化后）
 *      结果：位于 motel、莱尼对话开始前档位、可输入
 *   S1 前置校验
 *      前置：S0 通过
 *      动作：基于 before 与 hasInter(page,"lenny") 判定；RN_DEBUG==="1" 时跳过档位与任务卡检查
 *      断言（不满足即 test.skip data-precondition）：① locId === "motel"（scene） ② hasInter("lenny") 为真（input） ③ lennyStart === 0（state） ④ guide.done 不含 "lenny_talk"（state） ⑤ quest 为空或匹配 /和莱尼谈谈/（state；assert.json 旧口径 kind=ui） ⑥ ensureInput({ timeoutMs:3000 }).ok（input，否则 skip 输入被阻塞，带 ub.reason 或 overlay.state）
 *      证据：无
 *      结果：确认处于「和莱尼谈谈」前置档且输入未被遮挡
 *   S2 实时查莱尼位置并 TP 正对
 *      前置：S1 通过
 *      动作：readInteractable(page,"lenny") → findStandFor(lenny, { dists:[1.2,1.6,2.2], requireMenu:true, settleMs:250 })；失败回退 ensureStart(page, { x:110.9, y:2.1, z:281.8 }, { locId:"motel", mode:"tp", testInfo })；tp.ok && lenny 时 faceTarget(lenny, { tolerance:0.08 })；写 text-check annotation（tp ok/via/stand/reason）
 *      断言：tp.ok === true（否则 skip data-precondition 无法到达莱尼旁（tp.reason））
 *      证据：无（后续 prompt.png 记录提示现场，但不在 assert.json evidence.screenshots）
 *      结果：站在莱尼旁并面向交互点，世界菜单可弹出
 *   S3 确认交互对象有效 + 等「莱尼 / 交谈」提示
 *      前置：S2 通过
 *      动作：expect.poll(readDialogState.hasLiveInter, { timeout:5000 })；expect(...).toPass({ timeout:20000, intervals:[500,1000,2000] }) 轮询 readPromptData(page,"lenny")（产品 loc.menuOf 优先，DOM 兜底）；成功后截 prompt.png
 *      断言：① hasLiveInter === true（硬，A0） ② prompt.title === "莱尼"，options 含「交谈」（硬前置，toPass 未命中即失败）
 *      证据：prompt.png（仅本地 result.json/附件，不在 assert.json 截图清单）
 *      结果：提示已就绪，可打开对话
 *   S4 打开对话（产品入口）
 *      前置：S3 通过
 *      动作：页面设 window.__rnDeterministicUi=true 与 documentElement.dataset.deterministicUi="true"；installDialogueHook（监听 g.bus "openPanel" 捕获 TalkData script）；openDialogue(page,"lenny","speak")（g.act("ctl.interact", { menu:"inter:lenny", option:"speak" })）；expect.poll(readDialogue.dom.open, { timeout:5000 })；读 initial = readDialogue(page) 取产品对话树 nodes/name/shop；写 text-check annotation dialogue-tree
 *      断言：① hooked 可用且 opened.ok（否则 test.skip data-precondition 无法打开莱尼对话（opened.reason）） ② 对话面板可见（dom.open === true，硬前置）
 *      证据：无（首段截图 dialogue-1.png 在 S5）
 *      结果：对话树已登记，面板打开在第 0 段
 *   S5 逐段推进对话
 *      前置：S4 通过
 *      动作：push(0, initial) 记录第 0 段并截 dialogue-0.png；循环 i=1..5：page.keyboard.press("e") → 等 1100ms → readDialogue(page)；push(i, st) 记录 { talk, line, answers, dialogVisible = dom.open, lineInTree } 并截 dialogue-{i}.png；若对话已关闭且无 answers 则 break
 *      断言：每段记录 lineInTree（DOM 台词与产品对话树交叉校验，软）；推进段数在 S6 统一硬判
 *      证据：dialogue-1.png、dialogue-2.png、dialogue-3.png（代码另可能产出 dialogue-0/4/5.png，仅本地附件）
 *      结果：对话推进完毕并关闭/回到莱尼菜单，lines 供语义评审
 *   S6 对话结束现场 + 落盘 + 语义评审 + 统一断言
 *      前置：S5 完成
 *      动作：readDialogState(page) 读 after（dialog/dialogClosed、menuActions、panels、pausePanels、lennyStart、guideDone、quest、promptOptions）；截 end-menu.png；attach steps（before/tp/lines/after JSON）；judgeDialogue({ segments:lines, flags:{ lennyStart }, quest, menuActions })（HY4_URL 未配置或调用失败时降级 ruleVerdict；超时 25s）→ attach "llm-verdict"；写 result.json（caseId ROW-020，steps 1–4 + shots start/prompt/dialogue-1..5/end-menu）；随后 test.step 最后统一断言（RN_DEBUG==="1" 时仅弱校验并返回）
 *      断言（硬）：① advances（dialogVisible 段数）≥ 3（A1） ② dialogClosed（!after.dialog）=== true（A2） ③ menuActions.length > 0（A3） ④ noPause：after.panels 不含 tone-system 且 after.pausePanels === 0（A4/A5） ⑤ lennyStart === 1（5s 轮询，A6） ⑥ guide.done includes "lenny_talk"（5s 轮询，A7）；软：lines 含「莱尼」台词（A8）、有对话轮次 line 非空（A9）、quest 匹配 /解锁并领取起步手枪/ 或 /驾车前往迈阿密|前往迈阿密|提车|租车/（A10）、每段 lineInTree、promptOptions 含「黑市」（A11）、verdict.pass（规则/LLM，A12）；info：text-check 记录 advances/closed/menu/quest 与 dialogue-tree/dialogue-lines
 *      证据：end-menu.png（对话结束停在莱尼菜单）；llm-verdict（日志附件）
 *      结果：完成首段主线任务交接，账号进入 lennyStart=1（持久进度），对话关闭停在「莱尼」菜单
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；整链 skip 仅限前置失败）：
 *   - scene：initTestEnv 失败（init.ok=false，带 init.reason）；locId !== "motel"；无法到达莱尼旁（tp.ok=false，带 tp.reason）；无法打开莱尼对话（opened.ok=false）
 *   - state：lennyStart !== 0（应为 0）；guide.done 已含 lenny_talk；quest 非空且不匹配 /和莱尼谈谈/（assert.json 旧口径 kind=ui）
 *   - inventory：无
 *   - input：!hasInter("lenny")；ensureInput 3000ms 未通过（带 ub.reason 或 overlay.state）
 *   - oracle/非 skip：hasLiveInter 轮询 5s 失败；advances/dialogClosed/menuActions/noPause/lennyStart/lenny_talk 均为硬断言失败
 *
 * 资源预算：无一次性资源（无门/容器/掉落/存档槽消耗）；本用例修改账号持久状态：每次开头 RESET_LENNY 重置 guide/进度（可重复执行），对话完成写入 lennyStart=1 与 guide.done 含 lenny_talk（一次性推进的持久状态，结束后停留在「莱尼」菜单，供 ROW-021/023 等后续用例使用）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   start.png、dialogue-1.png、dialogue-2.png、dialogue-3.png、end-menu.png
 *
 * 断言顺序：先读 before → 截 start.png；TP/提示/打开对话均先轮询产品状态；逐段推进实时截图 dialogue-i.png；结束时截 end-menu.png、attach steps 与 llm-verdict 并写 result.json → 最后统一断言（硬状态在前，台词/任务卡/LLM 软断言在后；文案只记 text-check annotation）。说明：assert.json evidence.screenshots 只列 start/dialogue-1..3/end-menu，代码另产出 prompt.png、dialogue-0/4/5.png（仅本地 result.json/附件，未列入合同）。
 * 预期耗时：约 2–4 分钟（spec 未显式 test.setTimeout，playwright 默认 300s 上限；分部：RESET_LENNY + travel 60–120s、TP/正对/提示 10–30s、对话逐段 ≤5 轮 × 约 1.3s 约 10–20s、LLM 评审 ≤25s 或规则降级、收尾 3s）。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { closeIntro, hasInter } from "../flows/prologue.mjs";
import { ensureStart } from "../flows/start.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { faceTarget, readInteractable } from "../flows/stand.mjs";
import { findStandFor } from "../flows/tp.mjs";
import { readPromptData } from "../flows/prompt.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { judgeDialogue } from "../flows/llm-judge.mjs";
import { installDialogueHook, openDialogue, readDialogue } from "../flows/dialogue.mjs";

// ROW-020：莱尼交谈对话逐段展示（原子）。
// 自包含：RESET_LENNY → travel 到火烈鸟礁 → 实时查莱尼 TP 正对 → 逐段按 E 推进；
// 场景由本 spec 负责（selfScene），避免编排层预进图 + reset 重进的两次加载。
const START = { x: 110.9, y: 2.1, z: 281.8 };
const START_QUEST = /和莱尼谈谈/;
const NEXT_QUEST = /解锁并领取起步手枪/;
const DEBUG = process.env.RN_DEBUG === "1";
const ORACLE_ERRORS = new Set(["no-live-inter", "eval-error", "block-err", "eval-err"]);

test.describe.configure({ retries: 0 });
test.use({ scene: false });

/** 只读状态：位置 / 可交互 / prompt（产品菜单优先） / 对话 / 任务 / 面板 */
async function readDialogState(page) {
  const state = await page.evaluate(() => {
    const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const g = window.__game;
    const l = g?.loc;
    const ch = l?.player;
    const flags = g?.profile?.sys?.guide?.flags ?? {};
    const it = l?.getInter?.("lenny") ?? l?.interById?.get?.("lenny") ?? null;
    let inReach = null;
    try {
      if (!it) inReach = "no-live-inter";
      else inReach = l?.interactionBlock ? (l.interactionBlock(ch, it, false, true) ?? null) : null;
    } catch {
      inReach = "eval-error";
    }
    const visible = (e) => Boolean(e && e.offsetParent !== null);
    const panel = document.querySelector('#ui .panel[data-panel="dialogue"]');
    const nameEl = panel?.querySelector(".rn-pc-dlg-name, .rn-pc-dlg-name-text, .talk-name") ?? document.querySelector(".talk-name");
    const lineEl = panel?.querySelector(".rn-pc-dlg-line") ?? document.querySelector(".talk-line");
    const answerEls = [...document.querySelectorAll('#ui .panel[data-panel="dialogue"] button.rn-pc-dlg-answer, .talk-answer-box button, .talk-answer button')];
    const group = [...document.querySelectorAll(".rn-pc-interaction-group")].find(visible) ?? null;
    return {
      locId: l?.def?.id ?? null,
      pos: ch ? { x: +ch.x.toFixed(2), y: +ch.y.toFixed(2), z: +ch.z.toFixed(2) } : null,
      hasLiveInter: Boolean(it),
      inReach,
      quest: tx(document.querySelector(".hud-quest-row.is-primary, .rn-pc-task-row.is-primary")),
      talk: tx(nameEl).slice(0, 40),
      line: tx(lineEl).slice(0, 160),
      answers: answerEls.map(tx).slice(0, 4),
      panels: [...document.querySelectorAll(".panels > *")].map((e) => String(e.className)).slice(0, 6),
      pausePanels: [...document.querySelectorAll("#ui .panel[data-panel], .esc-menu")].filter(visible).length,
      dialog: Boolean(panel && visible(panel)) || Boolean(document.querySelector(".talk-answer, .rn-pc-dlg-answer, .dialog-shell")),
      menuActions: group ? [...group.querySelectorAll(".rn-pc-interaction-option")].map((o) => o.dataset?.action ?? "").filter(Boolean) : [],
      lennyStart: Number(flags.lennyStart ?? 0),
      guideDone: g?.profile?.sys?.guide?.done ?? [],
    };
  });
  const prompt = await readPromptData(page, "lenny");
  return {
    ...state,
    promptTitle: prompt?.title ?? "",
    promptOptions: prompt?.options ?? [],
    promptSource: prompt?.source ?? "none",
    menuActions: state.menuActions?.length ? state.menuActions : (prompt?.options ?? []),
  };
}

test.describe("ROW-020 交谈对话内容逐段展示", () => {
  test("莱尼对话逐段推进至结束并停在「莱尼」菜单", async ({ game }, testInfo) => {
    const { page } = game;
    const t0 = Date.now();

    // 进入前先关掉可能残留的对话/菜单，避免场景切换被面板挡住
    await page.keyboard.press("Escape").catch(() => {});
    await page.waitForTimeout(300);

    // 环境初始化：**每次 RESET_LENNY**（会释放场景）→ travel 回火烈鸟礁 → 不在载具上。
    // 不复用客户端状态：客户端的 guide 标记可能是旧副本（服务端已推进），复用会拿到错误的对话分支。
    const init = await initTestEnv(page, "motel", {
      resetStory: true,
      resetStoryMode: "lenny",
      force: true,
      ensureOnFoot: true,
      why: "ROW-020 reset-lenny", testInfo,
    });
    testInfo.annotations.push({
      type: "text-check",
      description: `init: ok=${init.ok} reset=${init.reset?.ok ?? "reuse"} scene=${init.scene?.how ?? "-"} onFoot=${init.onFoot?.how ?? "-"}`,
    });
    if (!init.ok) test.skip(true, `data-precondition: 环境初始化失败（${init.reason}）`);

    await closeIntro(page);
    const before = await readDialogState(page);
    const startShot = testInfo.outputPath("start.png");
    await page.screenshot({ path: startShot }).catch(() => {});

    // 前置校验（初始化后应满足）
    if (before.locId !== "motel") test.skip(true, `data-precondition: 不在火烈鸟礁（loc=${before.locId}）`);
    if (!(await hasInter(page, "lenny"))) test.skip(true, "data-precondition: 当前场景没有 lenny 交互点");
    if (!DEBUG && before.lennyStart !== 0) test.skip(true, `data-precondition: lennyStart=${before.lennyStart}（应为 0）`);
    if (!DEBUG && (before.guideDone || []).includes("lenny_talk")) test.skip(true, "data-precondition: guide.done 已含 lenny_talk");
    if (!DEBUG && before.quest && !START_QUEST.test(before.quest)) test.skip(true, `data-precondition: 任务卡=${before.quest}`);

    const ub = await ensureInput(page, { timeoutMs: 3_000 });
    if (!ub.ok) test.skip(true, `data-precondition: 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);

    // 实时查莱尼位置 → TP 到可交互站位（GM TP 会先 leaveSeat）→ 正对
    const lenny = await readInteractable(page, "lenny");
    let tp = lenny ? await findStandFor(page, lenny, { dists: [1.2, 1.6, 2.2], requireMenu: true, settleMs: 250 }) : { ok: false, reason: "no-target" };
    if (!tp.ok) {
      const fallback = await ensureStart(page, START, { locId: "motel", mode: "tp", testInfo });
      tp = fallback.ok ? { ok: true, stand: START, via: "ensureStart" } : { ok: false, reason: fallback.reason, via: "ensureStart" };
    }
    if (tp.ok && lenny) await faceTarget(page, lenny, { tolerance: 0.08 }).catch(() => null);
    testInfo.annotations.push({
      type: "text-check",
      description: `tp: ok=${tp.ok} via=${tp.via ?? "findStandFor"} ${tp.ok ? `stand=${JSON.stringify(tp.stand)}` : `reason=${tp.reason}`}`,
    });
    if (!tp.ok) test.skip(true, `data-precondition: 无法到达莱尼旁（${tp.reason}）`);

    await expect.poll(async () => (await readDialogState(page)).hasLiveInter, { timeout: 5_000 }).toBe(true);

    // 等「莱尼 / 交谈」提示（产品菜单优先，DOM 兜底）
    await expect(async () => {
      const p = await readPromptData(page, "lenny");
      expect(p?.title, `应出现「莱尼」提示（source=${p?.source}）`).toBe("莱尼");
      expect((p?.options ?? []).some((o) => o.includes("交谈")), `应有「交谈」选项（${(p?.options ?? []).join("|")}）`).toBe(true);
    }).toPass({ timeout: 20_000, intervals: [500, 1_000, 2_000] });
    const promptShot = testInfo.outputPath("prompt.png");
    await page.screenshot({ path: promptShot }).catch(() => {});

    // 逐段按 E 推进对话：产品入口打开（loc.interact → openPanel），DOM 只读当前行。
    // 打开确定性 UI（面板会即时 settle，答案立即出现），避免逐字动画导致盲按 E 选不中答案。
    await page.evaluate(() => {
      window.__rnDeterministicUi = true;
      document.documentElement.dataset.deterministicUi = "true";
    }).catch(() => {});
    const hooked = await installDialogueHook(page);
    const opened = hooked ? await openDialogue(page, "lenny", "speak") : { ok: false, reason: "no-bus" };
    if (!opened.ok) test.skip(true, `data-precondition: 无法打开莱尼对话（${opened.reason}）`);
    await expect.poll(async () => Boolean((await readDialogue(page)).dom?.open), { timeout: 5_000 }).toBe(true);
    const initial = await readDialogue(page);
    const tree = initial.product?.nodes ?? [];
    testInfo.annotations.push({
      type: "text-check",
      description: `dialogue-tree: speaker=${initial.product?.name ?? "-"} nodes=${tree.length} shop=${initial.product?.shop ?? "-"}`,
    });

    const lines = [];
    await test.step("逐段推进对话", async () => {
      const push = async (i, st) => {
        const dom = st.dom ?? {};
        lines.push({
          i, talk: dom.speaker ?? "", line: dom.line ?? "",
          answers: (dom.answers ?? []).map((a) => a.text),
          dialogVisible: Boolean(dom.open), lineInTree: st.lineInTree,
        });
        await page.screenshot({ path: testInfo.outputPath(`dialogue-${i}.png`) }).catch(() => {});
      };
      await push(0, initial);
      for (let i = 1; i <= 5; i += 1) {
        await page.keyboard.press("e");
        await page.waitForTimeout(1_100);
        const st = await readDialogue(page);
        await push(i, st);
        if (!st.dom?.open && !(st.dom?.answers ?? []).length) break;
      }
    });

    const after = await readDialogState(page);
    const endShot = testInfo.outputPath("end-menu.png");
    await page.screenshot({ path: endShot }).catch(() => {});
    await testInfo.attach("steps", {
      body: JSON.stringify({ mode: DEBUG ? "debug-weak" : "strict", init, before, tp, lines, after }, null, 2),
      contentType: "application/json",
    });

    const verdict = await judgeDialogue({
      segments: lines,
      flags: { lennyStart: after.lennyStart },
      quest: after.quest,
      menuActions: after.menuActions ?? [],
    });
    await testInfo.attach("llm-verdict", { body: JSON.stringify(verdict, null, 2), contentType: "application/json" });

    const advances = lines.filter((l) => l.dialogVisible).length;
    const inTree = lines.filter((l) => l.dialogVisible).every((l) => l.lineInTree);
    testInfo.annotations.push({ type: "text-check", description: `dialogue-lines: advances=${advances} inTree=${inTree} dom=${lines.map((l) => (l.line || "-").slice(0, 10)).join(" / ")}` });
    const dialogClosed = !after.dialog;
    const menuActions = after.menuActions ?? [];
    const noPause = !after.panels.some((p) => p.includes("tone-system")) && after.pausePanels === 0;

    // 机器可读结果：runner 据此落步骤与截图
    const steps = [
      {
        index: 1,
        name: "环境初始化：重置/复用 + 进入火烈鸟礁",
        status: init.ok ? "passed" : "failed",
        durationMs: init.scene?.ms ?? null,
        message: `reset=${init.reset?.ok ?? "reuse"} scene=${init.scene?.how ?? "-"} onFoot=${init.onFoot?.how ?? "-"}`,
      },
      {
        index: 2,
        name: "实时查莱尼位置并 TP 正对",
        status: tp.ok ? "passed" : "failed",
        durationMs: null,
        message: `via=${tp.via ?? "findStandFor"} stand=${JSON.stringify(tp.stand ?? null)} prompt=${after.promptSource}:${after.promptTitle}`,
      },
      {
        index: 3,
        name: "逐段推进对话",
        status: advances >= 3 ? "passed" : "failed",
        durationMs: null,
        message: `advances=${advances} lines=${lines.map((l) => (l.talk || l.line || "-").slice(0, 12)).join(" / ")}`,
      },
      {
        index: 4,
        name: "对话结束与任务/菜单校验",
        status: dialogClosed && menuActions.length > 0 && noPause && after.lennyStart === 1 ? "passed" : "failed",
        durationMs: null,
        message: `closed=${dialogClosed} menu=${menuActions.join("|")} quest=${(after.quest || "-").slice(0, 40)} lennyStart=${after.lennyStart} done=${(after.guideDone || []).includes("lenny_talk")} llm=${verdict.llm}`,
      },
    ];
    const resultFile = testInfo.outputPath("result.json");
    fs.writeFileSync(resultFile, JSON.stringify({
      caseId: "ROW-020",
      name: "交谈对话内容逐段展示",
      module: "进入与准备",
      steps,
      shots: [
        { label: "环境初始化后", path: startShot },
        { label: "莱尼提示（TP 正对）", path: promptShot },
        ...[1, 2, 3, 4, 5].map((i) => ({ label: `对话第 ${i} 段`, path: testInfo.outputPath(`dialogue-${i}.png`) })),
        { label: "对话结束停在莱尼菜单", path: endShot },
      ].filter((item) => item.path && fs.existsSync(item.path)),
    }, null, 2));
    testInfo.annotations.push({ type: "text-check", description: `result: ${resultFile}` });

    await test.step("对话与任务校验", async () => {
      if (DEBUG) {
        expect(advances, "调试：应至少推进到对话").toBeGreaterThan(0);
        expect(dialogClosed, "调试：对话应关闭").toBe(true);
        return;
      }
      expect(advances, `对话推进轮次应 ≥3（实际 ${advances}）`).toBeGreaterThanOrEqual(3);
      expect(dialogClosed, `对话应关闭（dialog=${after.dialog}）`).toBe(true);
      expect(menuActions.length, `菜单应有可用选项（${menuActions.join("|")}）`).toBeGreaterThan(0);
      expect(noPause, `不应出现暂停层（panels=${after.panels.join("|")}, pausePanels=${after.pausePanels}）`).toBe(true);
      await expect.poll(async () => (await readDialogState(page)).lennyStart, { timeout: 5_000 }).toBe(1);
      await expect.poll(async () => (await readDialogState(page)).guideDone.includes("lenny_talk"), { timeout: 5_000 }).toBe(true);

      expect.soft(lines.some((l) => (l.talk || "").includes("莱尼")), "应有莱尼台词（文本）").toBe(true);
      expect.soft(lines.filter((l) => l.dialogVisible).every((l) => (l.line || "").length > 0), "有对话的轮次应有台词").toBe(true);
      const questAdvanced = NEXT_QUEST.test(after.quest) || /驾车前往迈阿密|前往迈阿密|提车|租车/.test(after.quest);
      expect.soft(questAdvanced, `任务卡应推进到后续（quest=${after.quest}）`).toBe(true);
      expect.soft(inTree, "每段 DOM 台词都应能在产品对话树中找到").toBe(true);
      expect.soft(after.promptOptions.some((o) => o.includes("黑市")), `菜单文本应含「黑市」（${after.promptOptions.join("|")}）`).toBe(true);
      expect.soft(verdict.pass, `语义评审（llm=${verdict.llm}, model=${verdict.judgeModel}, prompt=${verdict.promptVersion}）：${verdict.reason}`).toBe(true);
      testInfo.annotations.push({ type: "text-check", description: `dialog: advances=${advances} closed=${dialogClosed} menu=${menuActions.join("|")} quest=${(after.quest || "-").slice(0, 40)} in ${Date.now() - t0}ms` });
    });
  });
});
