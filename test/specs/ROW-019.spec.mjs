/**
 * ROW-019 酒吧入口 → 莱尼停点：真实走位到莱尼停点并出现「莱尼 / 交谈」提示，全程不按 E、不对话、不开黑市，校验交互可达且零副作用
 * 一句话目的：RESET_LENNY 后从火烈鸟礁出生点按三段途径点走到莱尼旁，校验可交互（inReach=null）+ 产品提示「莱尼 / 交谈」+ guide/任务/对话/面板/stats 均未变化。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 每次 RESET_LENNY（resetStory:true, resetStoryMode:"lenny", force:true, ensureOnFoot:true）重建场景与 guide，不复用客户端旧副本；selfScene（test.use({ scene:false })）由 spec 自己初始化；
 *   - 只读用例：只读产品状态并截图，不按 E、不交互；硬断言只读产品字段（inReach/prompt/lennyStart/guide.done/面板/stats），文案、坐标、任务卡为软判或 info；
 *   - 等待产品状态驱动：提示与可交互用 expect.toPass(40s) 读 readLennyState/readPromptData（loc.menuOf 优先、DOM 兜底）；固定等待只出现在 closeIntro 内部；
 *   - 判据自身失效（hasLiveInter=false 或 inReach ∈ ORACLE_ERRORS）按 oracle-invalid 抛错，不算业务失败；
 *   - 改逻辑先改注释，注释与代码/assert.json 同步。
 *
 * 业务流（单 test，一次前置）：
 *   S0 环境初始化
 *      前置：RN_SESSION_TOKEN/会话 bundle 可用；初始无场景要求
 *      动作：initTestEnv(page, "motel", { resetStory:true, resetStoryMode:"lenny", force:true, ensureOnFoot:true, why:"ROW-019 reset-lenny", testInfo }) —— RESET_LENNY → travel.go 回 motel → 下车；写 text-check annotation（reset/scene/onFoot）；随后 readLennyState(page) 读快照 before（locId/pos/hasLiveInter/inReach/quest/dialog/panels/lennyStart/guideDone/stats/promptTitle/promptOptions/promptSource）并截 start.png（直接 page.screenshot，未做 >1KB 校验）
 *      断言：init.ok === true（失败 → test.skip data-precondition 环境初始化失败（init.reason））
 *      证据：start.png（环境初始化后/出生点）
 *      结果：位于 motel、lenny 主线段起点、步行状态
 *   S1 起点与前置校验
 *      前置：S0 通过
 *      动作：使用 before 快照 + hasInter(page,"lenny")（读 loc.def.inter 是否含 lenny）；RN_DEBUG==="1" 时跳过档位/任务卡检查（调试弱模式）
 *      断言（不满足即 test.skip data-precondition）：① locId === "motel"（scene） ② hasInter("lenny") 为真（input） ③ lennyStart === 0（state） ④ guide.done 不含 "lenny_talk"（state） ⑤ quest 为空或匹配 /和莱尼谈谈/（state；assert.json 旧口径 kind=ui）
 *      证据：无（start.png 已在 S0 截取）
 *      结果：确认账号处于「和莱尼谈谈」前置档
 *   S2 环境预检与起点归一（GM TP）
 *      前置：S1 通过
 *      动作：closeIntro(page) 关提示卡/开场壳；ensureInput({ timeoutMs:3000 })；ensureStart(page, { x:111.0, y:2.1, z:288.8 }, { locId:"motel", mode:"tp", testInfo })：产品 waitSceneReady 就绪后若距起点 ≤0.5m 则 already，否则 gm.teleport（tolX 2 / tolZ 2.5 / tolY 0.8）并复核落地 grounded/非游泳/非载具
 *      断言：① ensureInput.ok（否则 skip data-precondition 输入被阻塞，带 ub.reason 或 overlay.state） ② startInfo.ok（否则 skip data-precondition 起点归一失败，带 reason：scene-not-ready/no-scene/teleport-fail/tp-rejected）
 *      证据：无
 *      结果：角色站在出生点 (111.0, 2.1, 288.8)
 *   S3 走位到莱尼
 *      前置：S2 通过
 *      动作：walk("111.0,288.8;111.0,284.0;110.9,281.8", { stopRadius:0.8, maxMs:90000, log:walk.log, expectY:2.1, yTol:0.8 })（真实按键走位，walk-coach 子进程，轨迹写 walk.log）
 *      断言：walkResult.ok === true 或 (ok===undefined && done===true)（硬：到位）
 *      证据：walk.log（text/plain 附件 walk-log）；start.png 已在 S0 截取
 *      结果：角色位于莱尼停点附近（约 110.9, 281.8）
 *   S4 确认交互对象有效（判据前置）
 *      前置：S3 通过
 *      动作：expect.poll(readLennyState(page).hasLiveInter, { timeout:5000 }) 为 true；再读 probe 检查 inReach（loc.interactionBlock(player, lenny, false, true)）
 *      断言：① hasLiveInter === true（硬，assert.json A0） ② 若 inReach ∈ {no-live-inter, eval-error, block-err, eval-err} → throw oracle-invalid（判据失效，非业务失败）
 *      证据：无
 *      结果：交互对象存在且判据可用
 *   S5 等提示与可交互
 *      前置：S4 通过
 *      动作：expect(...).toPass({ timeout:40000, intervals:[500,1000,2000] }) 轮询 readLennyState —— inReach 取 loc.interactionBlock 结果；提示取 readPromptData(page,"lenny")（产品 loc.menuOf 优先，DOM 兜底，带 source）
 *      断言：① inReach === null（硬，可交互） ② promptTitle === "莱尼"（硬） ③ promptOptions 含「交谈」（硬）
 *      证据：无（toPass 成功后截 path.png）
 *      结果：产品菜单与提示同时命中
 *   S6 快照、落盘与零副作用校验
 *      前置：S5 通过
 *      动作：读 after = readLennyState(page)；截 path.png（page.screenshot）；attach walk-log 与 steps（含 before/start/walk/after JSON）；写 result.json（caseId ROW-019，steps 1–4 + shots start/path）；test.step 最后统一断言（RN_DEBUG==="1" 时仅做弱校验并返回）
 *      断言（硬）：① inReach === null ② promptTitle === "莱尼" ③ promptOptions 含「交谈」 ④ guide.done 不含 "lenny_talk" ⑤ lennyStart === 0 ⑥ dialog === false ⑦ panels.length === 0 ⑧ stats.prison_spit / prison_escaped / visit_motel 与 before 相同（unchanged）；软：pos 在停点容差内（x 110.9±2、z 281.8±2.5）、quest 匹配 /和莱尼谈谈/；info：text-check annotation 记录 prompt source/title/options
 *      证据：path.png（莱尼停点与交互提示）；walk.log
 *      结果：只读用例结束，账号状态/统计零副作用
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；整链 skip 仅限前置失败）：
 *   - scene：initTestEnv 失败（init.ok=false，文案带 init.reason）；locId !== "motel"；ensureStart 失败（scene-not-ready/no-scene/teleport-fail/tp-rejected）
 *   - state：lennyStart !== 0（应为 0）；guide.done 已含 lenny_talk；quest 非空且不匹配 /和莱尼谈谈/（assert.json 旧口径 kind=ui）
 *   - inventory：无
 *   - input：ensureInput 3000ms 未通过（overlay/loading/焦点，带 ub.reason 或 overlay.state）；!hasInter("lenny")
 *   - oracle-invalid（非 skip，throw）：hasLiveInter 轮询 5s 失败；inReach ∈ ORACLE_ERRORS
 *
 * 资源预算：无一次性资源（无门/容器/掉落/存档槽消耗）；只读用例，每次开头 RESET_LENNY 会把账号 guide 进度与背包重置到莱尼之前（本用例自身不修改任何状态，结束后保持 lennyStart=0）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   start.png、path.png
 *
 * 断言顺序：先读 before → 截 start.png；走位后轮询可交互/提示 → 读 after → 截 path.png 并落盘 result.json/steps → 最后统一断言（先硬后软；文案只记 text-check annotation）。
 * 预期耗时：约 2–4 分钟（spec 未显式 test.setTimeout，按 playwright 默认 300s 上限；分部：RESET_LENNY + travel 60–120s、起点归一/输入预检 5–15s、走位 ≤90s 约 15–40s、提示轮询 ≤40s、收尾 2s）。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { closeIntro, hasInter, walk } from "../flows/prologue.mjs";
import { ensureStart } from "../flows/start.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { readPromptData } from "../flows/prompt.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";

// ROW-019：酒吧入口 → 莱尼停点，仅验证寻路 + 可交互 + 零副作用；不按 E、不对话、不开黑市。
const START = { x: 111.0, y: 2.1, z: 288.8 };
const STOP = { x: 110.9, z: 281.8 };
const WAYPOINTS = "111.0,288.8;111.0,284.0;110.9,281.8";
const START_QUEST = /和莱尼谈谈/;
const DEBUG = process.env.RN_DEBUG === "1";
// 判据自身失效（对象/实例缺失、求值异常），不属于业务失败，需 fail-fast
const ORACLE_ERRORS = new Set(["no-live-inter", "eval-error", "block-err", "eval-err"]);

// 场景由 initTestEnv 自己负责（reset + travel），关闭 fixture 自动门禁，避免重复换图
test.use({ scene: false });

test.describe.configure({ retries: 0 });

/** 只读状态：位置 / 可交互 / prompt / 任务状态 / 面板 / 关键 stats */
async function readLennyState(page) {
  const state = await page.evaluate(() => {
    const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const g = window.__game;
    const l = g?.loc;
    const ch = l?.player;
    const flags = g?.profile?.sys?.guide?.flags ?? {};
    const stats = g?.profile?.stats ?? {};
    const it = l?.getInter?.("lenny") ?? l?.interById?.get?.("lenny") ?? null;
    let inReach = null;
    try {
      if (!it) inReach = "no-live-inter";
      else inReach = l?.interactionBlock ? (l.interactionBlock(ch, it, false, true) ?? null) : null;
    } catch {
      inReach = "eval-error";
    }
    const panels = [...document.querySelectorAll(".dialog-shell, .talk-answer, .loot-shell, #ui .modal, .esc-menu, #ui .panel[data-panel]")]
      .filter((e) => e.offsetParent !== null)
      .map((e) => String(e.className || "").slice(0, 40));
    return {
      locId: l?.def?.id ?? null,
      pos: ch ? { x: +ch.x.toFixed(2), y: +ch.y.toFixed(2), z: +ch.z.toFixed(2) } : null,
      hasLiveInter: Boolean(it),
      inReach,
      quest: tx(document.querySelector(".hud-quest-row.is-primary, .rn-pc-task-row.is-primary")),
      dialog: Boolean(document.querySelector(".talk-answer, .dialog-shell")),
      panels,
      lennyStart: Number(flags.lennyStart ?? 0),
      guideDone: g?.profile?.sys?.guide?.done ?? [],
      stats: {
        prison_spit: stats.prison_spit ?? 0,
        prison_escaped: stats.prison_escaped ?? 0,
        visit_motel: stats.visit_motel ?? 0,
      },
    };
  });
  // 提示：产品菜单数据（loc.menuOf）优先，DOM 选择器只做兜底
  const prompt = await readPromptData(page, "lenny");
  return {
    ...state,
    promptTitle: prompt?.title ?? "",
    promptOptions: prompt?.options ?? [],
    promptSource: prompt?.source ?? "none",
  };
}

test.describe("ROW-019 走到岛主莱尼并出现交谈提示", () => {
  test("酒吧入口 → 莱尼停点，出现「莱尼 / 交谈」提示，不交互", async ({ game }, testInfo) => {
    const { page } = game;

    // 环境初始化：**每次 RESET_LENNY**（会释放场景）→ travel 回火烈鸟礁 → 确保不在载具上。
    // 不复用客户端状态：客户端的 guide 标记可能是旧副本（服务端已推进），复用会误判节点。
    const init = await initTestEnv(page, "motel", {
      resetStory: true,
      resetStoryMode: "lenny",
      force: true,
      ensureOnFoot: true,
      why: "ROW-019 reset-lenny", testInfo,
    });
    testInfo.annotations.push({
      type: "text-check",
      description: `init: ok=${init.ok} reset=${init.reset?.ok ?? "null"} scene=${init.scene?.how ?? "null"} onFoot=${init.onFoot?.how ?? (init.onFoot ? "fail" : "skip")}`,
    });
    if (!init.ok) test.skip(true, `data-precondition: 环境初始化失败（${init.reason}）`);

    const before = await readLennyState(page);
    const startShot = testInfo.outputPath("start.png");
    await page.screenshot({ path: startShot }).catch(() => {});

    await test.step("起点与前置校验", async () => {
      if (before.locId !== "motel") {
        test.skip(true, `data-precondition: 不在火烈鸟礁（loc=${before.locId}）`);
      }
      if (!(await hasInter(page, "lenny"))) {
        test.skip(true, "data-precondition: 当前场景没有 lenny 交互点");
      }
      if (DEBUG) return;
      if (before.lennyStart !== 0) {
        test.skip(true, `data-precondition: lennyStart=${before.lennyStart}（应为 0）`);
      }
      if (before.guideDone.includes("lenny_talk")) {
        test.skip(true, "data-precondition: guide.done 已含 lenny_talk");
      }
      if (before.quest && !START_QUEST.test(before.quest)) {
        test.skip(true, `data-precondition: 任务卡=${before.quest}`);
      }
    });

    let startInfo = null;
    await test.step("环境预检与起点归一（GM TP）", async () => {
      await closeIntro(page);
      const ub = await ensureInput(page, { timeoutMs: 3_000 });
      if (!ub.ok) {
        test.skip(true, `data-precondition: 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
      }
      startInfo = await ensureStart(page, START, { locId: "motel", mode: "tp", testInfo });
      if (!startInfo.ok) {
        test.skip(true, `data-precondition: 起点归一失败（${startInfo.reason}）`);
      }
    });

    let walkResult = null;

    await test.step("走位到莱尼", async () => {
      const log = testInfo.outputPath("walk.log");
      walkResult = walk(WAYPOINTS, {
        stopRadius: 0.8, maxMs: 90_000, log, expectY: START.y, yTol: 0.8,
      });
      const arrived = walkResult.ok === true || (walkResult.ok === undefined && walkResult.done === true);
      expect(arrived, `走位应完成（reason=${walkResult.reason}, rec=${walkResult.rec}）`).toBe(true);
    });

    await test.step("确认交互对象有效（判据前置）", async () => {
      await expect.poll(async () => (await readLennyState(page)).hasLiveInter, { timeout: 5_000 })
        .toBe(true);
      const probe = await readLennyState(page);
      if (ORACLE_ERRORS.has(probe.inReach)) {
        throw new Error(`oracle-invalid: inReach=${probe.inReach}（判据失效，非业务失败）`);
      }
    });

    await test.step("等提示与可交互", async () => {
      await expect(async () => {
        const s = await readLennyState(page);
        expect(s.inReach, `应可交互（inReach=${s.inReach}, pos=${JSON.stringify(s.pos)}）`).toBeNull();
        expect(s.promptTitle, "应出现「莱尼」提示").toBe("莱尼");
        expect(s.promptOptions.some((o) => o.includes("交谈")), `应有「交谈」选项（${s.promptOptions.join("|")}）`).toBe(true);
      }).toPass({ timeout: 40_000, intervals: [500, 1_000, 2_000] });
    });

    const after = await readLennyState(page);
    const pathShot = testInfo.outputPath("path.png");
    await page.screenshot({ path: pathShot }).catch(() => {});
    await testInfo.attach("walk-log", { path: testInfo.outputPath("walk.log"), contentType: "text/plain" }).catch(() => {});
    await testInfo.attach("steps", {
      body: JSON.stringify({ mode: DEBUG ? "debug-weak" : "strict", before, start: startInfo, walk: walkResult, after }, null, 2),
      contentType: "application/json",
    });

    // 机器可读结果：runner 据此落步骤与截图（否则任务页只有注解、无图）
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
        name: "走位到莱尼停点",
        status: (walkResult?.ok === true || walkResult?.done === true) ? "passed" : "failed",
        durationMs: walkResult?.ms ?? null,
        message: `reason=${walkResult?.reason ?? "-"} rec=${walkResult?.rec ?? "-"} pos=${JSON.stringify(after.pos)}`,
      },
      {
        index: 3,
        name: "交互提示（莱尼 / 交谈）",
        status: after.promptTitle === "莱尼" && after.inReach === null ? "passed" : "failed",
        durationMs: null,
        message: `source=${after.promptSource} title=${after.promptTitle} options=${after.promptOptions.join("|")}`,
      },
      {
        index: 4,
        name: "零副作用校验",
        status: (!after.dialog && after.panels.length === 0 && after.lennyStart === 0 && !after.guideDone.includes("lenny_talk")) ? "passed" : "failed",
        durationMs: null,
        message: `quest=${(after.quest || "-").slice(0, 40)} lennyStart=${after.lennyStart} dialog=${after.dialog} panels=${after.panels.length} stats=${JSON.stringify(after.stats)}`,
      },
    ];
    const resultFile = testInfo.outputPath("result.json");
    fs.writeFileSync(resultFile, JSON.stringify({
      caseId: "ROW-019",
      name: "走到岛主莱尼并出现交谈提示",
      module: "进入与准备",
      steps,
      shots: [
        { label: "环境初始化后（出生点）", path: startShot },
        { label: "莱尼停点与交互提示", path: pathShot },
      ].filter((item) => item.path),
    }, null, 2));

    await test.step("可交互与零副作用校验", async () => {
      if (DEBUG) {
        expect(after.inReach, `调试：应可交互（inReach=${after.inReach}）`).toBeNull();
        expect(after.promptTitle, "调试：应出现「莱尼」提示").toBe("莱尼");
        expect.soft(after.promptOptions.some((o) => o.includes("交谈")), "调试：应有「交谈」选项").toBe(true);
        return;
      }
      expect(after.inReach, `应可交互（inReach=${after.inReach}）`).toBeNull();
      expect(after.promptTitle, "应出现「莱尼」提示").toBe("莱尼");
      expect(after.promptOptions.some((o) => o.includes("交谈")), `应有「交谈」选项（${after.promptOptions.join("|")}）`).toBe(true);
      expect(after.guideDone.includes("lenny_talk"), "不应完成 lenny_talk").toBe(false);
      expect(after.lennyStart, "lennyStart 应保持 0").toBe(0);
      expect(after.dialog, "不应打开对话").toBe(false);
      expect(after.panels.length, `不应打开面板（${after.panels.join("|")}）`).toBe(0);
      expect(after.stats.prison_spit, "prison_spit 不应变化").toBe(before.stats.prison_spit);
      expect(after.stats.prison_escaped, "prison_escaped 不应变化").toBe(before.stats.prison_escaped);
      expect(after.stats.visit_motel, "visit_motel 不应变化").toBe(before.stats.visit_motel);
      expect.soft(
        Boolean(after.pos) && Math.abs(after.pos.x - STOP.x) <= 2 && Math.abs(after.pos.z - STOP.z) <= 2.5,
        `坐标应在停点容差内（${JSON.stringify(after.pos)}）`,
      ).toBe(true);
      expect.soft(START_QUEST.test(after.quest), `任务卡应仍为「和莱尼谈谈」（quest=${after.quest}）`).toBe(true);
      testInfo.annotations.push({ type: "text-check", description: `prompt: ${after.promptSource} | ${after.promptTitle} | ${after.promptOptions.join("|")}` });
    });
  });
});
