/**
 * ROW-050 聊天框内输入 WASD 不移动角色：环境归一 → Enter 开聊天 → 自动聚焦 → 输入 wasd（value/focus/位移/未发送）→ Escape 关闭（面板关闭/不误开 esc-menu/无残留位移）
 * 一句话目的：验证聊天面板打开期间打字不被世界输入消费（输入 wasd 后 value=wasd、保持焦点、位移 <0.1m、未按 Enter 不发送），关闭后不误开 .esc-menu 且无残留位移。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test / 一次前置：initTestEnv(roam, skipAll, force) 统一初始化，selfScene（test.use scene:false）避免 fixture 预切
 *   - 全流程复用 flows/chat.mjs 双端解析（[data-panel="chat"] → aria-label「聊天输入」→ PC .rn-pc-sc-input / Mobile .chat-input → textarea/input 结构兜底，状态带 via/inputDesc/candidates），spec 内不散落单端类名
 *   - 全部等待产品状态驱动：openChat 轮询 [data-panel="chat"] ≤5s/150ms；waitChatFocused 轮询 focused ≤2s/80ms；closeChat 轮询 open=false ≤3s/120ms（最多两次 Escape，误开 esc-menu 再 ESC 收回）；waitPending 轮询 .loading-screen/pendingH/loc 30s/500ms；禁止固定 sleep 当就绪判据
 *   - 数据前置分支：partyMemberCount<2 时公共聊天输入框 disabled → 仍验证「面板打开 + WASD 不位移」，文本写入按 data-precondition(state) skip，不空过
 *   - 硬断言只读产品状态：面板/输入框解析结果、value、activeElement 焦点、玩家坐标位移（readPlayer）、sentText 计数、closeChat 的 open/escMenu；annotation 只记录诊断
 *   - 先截图/落盘（shot 校验 >1KB，addStep 增量写 result.json），最后统一断言
 *   - 改逻辑先改注释，注释与代码/assert.json 同步
 *
 * 业务流（单 test，一次前置）：
 *
 * S0 场景与输入前置（test.step「场景与输入前置」）
 *   前置：页面门禁可用；账号已在州服（skipAll 只隐藏引导）
 *   动作：initTestEnv(roam=迈阿密, resetStory:true, resetStoryMode:"skipAll", force:true, ensureOnFoot:true) → guardMapGate(reason ROW-050)
 *        → waitPending(30s：.loading-screen 不可见 && pendingH===0 && loc 非空) → closeIntro 清提示卡 → ensureInput({ timeoutMs:3_000 })
 *   断言：init.ok、pending 非空、ensureInput.ok（失败按 data-precondition skip）
 *   证据：00-env.png（场景与输入就绪）
 *   结果：角色在迈阿密地面、无遮挡、输入门禁通过；记录 scene={locId:"roam"}
 *
 * S1 打开聊天（Enter）
 *   前置：S0 通过；before=readPlayer(page) 可读（否则 skip scene no-scene）
 *   动作：读 party=__game.link.g.backend.social.partyMemberCount()（异常记 -1）→ openChat(page)：按 Enter 后轮询 readChatState 至 open（≤5s）
 *        → annotation text-check 记 loc/open/exists/disabled/focused/party → shot 050-chat-open.png → addStep「打开聊天」passed/failed
 *   断言：若 !open || !exists，addStep 记 failed 并保留截图后进入硬断言 A1：opened.open===true、A2：opened.exists===true
 *   证据：050-chat-open.png（聊天面板打开）
 *   结果：聊天面板已开；opened 含 firstOpen/disabled/value/focused/sentText/via
 *
 * S1b 数据前置分支：聊天输入框 disabled（未组队）
 *   前置：opened.disabled===true（party 公共聊天不可用，partyMemberCount<2）
 *   动作：直接 keyboard.type("wasd", { delay:60 }) → posDelta(before, readPlayer) 计算面板打开时位移 → shot 050-chat-disabled.png
 *        → addStep「聊天输入」skipped（记 disabled 与 delta）
 *   断言：MOVE_TOL - delta > 0（0.1m 容差内不移动）；随后 抛错(data-precondition：公共聊天输入不可用 party/disabled，文本写入需组队后验证)
 *   证据：050-chat-disabled.png（聊天输入不可用分支）
 *   结果：disabled 场景仅完成位移校验后 skip，不伪造文本写入通过
 *
 * S2 首次打开自动聚焦
 *   前置：opened.disabled 为 false（或非首次）
 *   动作：opened.firstOpen===true 时 waitChatFocused(page)（≤2s，允许一帧渲染延迟）；否则 annotation 记「reopened → 跳过 autofocus 断言（focusChat 仅首次渲染）」
 *   断言：A3：focusState.focused===true（首次打开时）
 *   证据：无独立截图（复用 050-chat-open.png）
 *   结果：输入框 activeElement 为聊天输入框；addStep「自动聚焦」
 *
 * S3 输入 wasd
 *   前置：聊天面板已开、输入框可用
 *   动作：typeChat(page, "wasd", { delay:60 })（若未聚焦先点击/聚焦输入框，不按 Enter）→ readPlayer 计算输入后位移 delta
 *        → sentBefore/sentAfter = opened.sentText 与 typed.sentText 中匹配含 "wasd" 的条数 → shot 050-chat-typed.png → addStep「输入 wasd」
 *   断言：A4：typed.value==="wasd" ② A5：typed.focused===true（打字期间 activeElement 仍为输入框）
 *        ③ A6：MOVE_TOL - delta > 0（输入后位移 <0.1m，typing 门禁 + 面板打开停用世界输入）
 *        ④ A8：sentAfter - sentBefore===0（未按 Enter 不发送消息）
 *   证据：050-chat-typed.png（输入 wasd 后）
 *   结果：输入文本留在输入框、未发送、角色未移动
 *
 * S4 Escape 关闭聊天
 *   动作：closeChat(page)（Escape 最多两次直到 open=false，误开 .esc-menu 时再 ESC 收回 ≤2 次）→ readPlayer 计算关闭后累计位移 deltaAfter
 *        → shot 050-chat-closed.png → addStep「关闭聊天」
 *   断言：A9：closed.open===false ② A10：closed.escMenu===false（不误开局内菜单）③ A7：MOVE_TOL - deltaAfter > 0（无残留位移）
 *   证据：050-chat-closed.png（关闭聊天后）
 *   结果：聊天面板关闭、无 esc-menu、输入链路无残留状态
 *
 * S5 证据与统一断言
 *   动作：badShots = shots 中缺失或 size<=1_000 的项 → addStep「证据截图」→ attach ROW-050-summary（scene/party/opened/typed/closed/delta/deltaAfter/sent 计数/截图尺寸）
 *   断言：badShots 名称列表 toEqual([])；再按 A1-A10 顺序统一 expect
 *   证据：00-env.png、050-chat-open.png、050-chat-typed.png、050-chat-closed.png（disabled 分支另存 050-chat-disabled.png）+ result.json + ROW-050-summary 附件
 *   结果：只读验证，不改背包/身份/任务；SKIP_ALL 仅写 guide.flags.skipped
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；整链 skip 仅限整链前置失败）：
 *   - scene：initTestEnv(roam) 失败（${init.reason}）；waitPending 30s 未清（场景 pending 未结束）；before/after readPlayer 为 null（no-scene/no-player）；posDelta 位移非有限值
 *   - input：ensureInput !ok（overlay/loading/焦点，reason 可归因）
 *   - state：opened.disabled===true（partyMemberCount<2，公务聊天输入不可用，文本写入需组队后验证）
 *   - inventory：无
 *
 * 资源预算：无一次性资源（不消耗容器/门/掉落/存档槽）；不改背包/身份，无 GM setup。
 *
 * 证据清单（assert.json 未声明 evidence 段；以下为 spec 实际截图）：
 *   00-env.png、050-chat-open.png、050-chat-typed.png、050-chat-closed.png、050-chat-disabled.png（仅 disabled 分支）
 *
 * 断言顺序：S0-S4 边执行边截图并 addStep 增量写 result.json，最后 S5 检查截图完整性后统一 expect；硬断言只读产品状态与可解析的聊天控件状态，annotation/文案只 info。
 * 预期耗时：约 0.7–1.5 分钟（test.setTimeout 300_000 上限 5 分钟）：前置 20–40 秒（initTestEnv + waitPending ≤30s + ensureInput ≤3s）；openChat ≤5s；waitChatFocused ≤2s；打字约 0.3 秒；closeChat ≤ 约 6 秒。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { guardMapGate } from "../flows/guard.mjs";
import { readPlayer } from "../../packages/precise-interact/index.mjs";
import { openChat, waitChatFocused, typeChat, closeChat } from "../flows/chat.mjs";

// ROW-050：聊天框内输入 WASD 不移动角色。
//
// 业务流（单 test）：
//   1. initTestEnv 重置 SKIP_ALL → travel.go 到迈阿密（roam）→ guardMapGate / 等 pending；
//   2. Enter 打开聊天 → 检查面板/输入框/焦点（首次打开才断言 autofocus）；
//   3. 输入 wasd → value=wasd、保持焦点、角色位移 <0.1m、未发送消息；
//   4. Escape 关闭聊天 → 面板关闭、不误开 .esc-menu、关闭后仍无残留位移。
//
// 产品契约：Enter 开聊天（hud.ts:744）；focusChat（social.ts:129-132）；
// typing() 屏蔽 WASD（input.ts:471-479）；面板打开停用世界输入（input.ts:534）；
// 仅 Enter 发送（social.ts:187-194）。
//
// 数据前置：未组队时 `.chat-input` disabled，只验证「面板打开 + WASD 不位移」，文本写入 skip。
// 证据：00-env / chat-open / chat-typed / chat-closed（disabled 分支另存 disabled）+ result.json。
const TYPE_TEXT = "wasd";
const MOVE_TOL = 0.1;
const SCENE_ID = "roam";

const steps = [];
const shots = [];

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-050",
      name: "聊天框内输入 WASD 不移动角色",
      module: "进入与准备",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
    }, null, 2));
  } catch { /* ignore */ }
};

const addStep = (testInfo, name, status, message) => {
  name = humanStepName(name);
  message = humanStepMessage(message);
  steps.push({ name, status, message, durationMs: null });
  console.log(new Date().toISOString(), "[chain]", `步骤 ${steps.length} ${status} ${name} | ${message}`);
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
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  shots.push({ name, label, path: file, size });
  await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return file;
};

const waitPending = async (page, timeoutMs = 30_000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const s = await page.evaluate(() => {
      const g = window.__game;
      const el = document.querySelector(".loading-screen");
      const loading = el ? getComputedStyle(el).display !== "none" && el.hidden === false : false;
      return { loading, pending: Number(g?.pendingH ?? 0), loc: g?.loc?.def?.id ?? null };
    }).catch(() => null);
    if (s && !s.loading && s.pending === 0 && s.loc) return s;
    await page.waitForTimeout(500);
  }
  return null;
};

test.describe.configure({ retries: 0 });
test.use({ scene: false }); // 由 spec 的 initTestEnv 统一初始化，fixture 不预切

test.describe("ROW-050 聊天框内输入 WASD 不移动", () => {
  test("Enter 开聊天 → 输入 wasd → value=wasd 且位移 <0.1m", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;

    const posDelta = (a, b, label) => {
      if (!a || !b) throw new Error( `data-precondition: ${label}读不到玩家位置（no-player）`);
      const d = Math.hypot(b.x - a.x, b.z - a.z);
      if (!Number.isFinite(d)) throw new Error( `data-precondition: ${label}位移非有限值（${d}）`);
      return d;
    };

    let scene = null;
    await test.step("场景与输入前置", async () => {
      const init = await initTestEnv(page, SCENE_ID, {
        resetStory: true,
        resetStoryMode: "skipAll",
        force: true,
        ensureOnFoot: true,
        testInfo,
        why: "ROW-050",
      });
      if (!init.ok) {
        addStep(testInfo, "场景与输入前置", "skipped", `initTestEnv(${SCENE_ID}) 失败：${init.reason}`);
        throw new Error( `data-precondition: 环境初始化失败（${init.reason}）`);
      }
      await guardMapGate(page, { test, testInfo, reason: "ROW-050" });
      const pending = await waitPending(page);
      if (!pending) {
        addStep(testInfo, "场景与输入前置", "skipped", "loading/pending 未结束");
        throw new Error( "data-precondition: 场景 pending 未结束");
      }
      await closeIntro(page);
      const ub = await ensureInput(page, { timeoutMs: 3_000 });
      if (!ub.ok) {
        addStep(testInfo, "场景与输入前置", "skipped", `输入被阻塞：${ub.reason ?? ub.overlay?.state ?? "unknown"}`);
        throw new Error( `data-precondition: 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
      }
      scene = { locId: SCENE_ID };
      await shot(page, testInfo, "00-env.png", "场景与输入就绪");
      addStep(testInfo, "场景与输入前置", "passed", `场景=${SCENE_ID} 输入=ok`);
    });

    const party = await page.evaluate(() => {
      try {
        return window.__game?.link?.g?.backend?.social?.partyMemberCount?.() ?? -1;
      } catch {
        return -1;
      }
    }).catch(() => -1);

    const before = await readPlayer(page);
    if (!before) throw new Error( "data-precondition: 读不到玩家位置（no-scene）");

    const opened = await openChat(page);
    testInfo.annotations.push({
      type: "text-check",
      description: `chat: loc=${scene?.locId ?? "?"} open=${opened.open} exists=${opened.exists} disabled=${opened.disabled} focused=${opened.focused} party=${party}`,
    });
    await shot(page, testInfo, "050-chat-open.png", "聊天面板打开");
    addStep(testInfo, "打开聊天", opened.open && opened.exists ? "passed" : "failed",
      `面板=${opened.open} 输入框=${opened.exists} disabled=${opened.disabled} party=${party}`);
    if (!opened.open || !opened.exists) {
      addStep(testInfo, "证据截图", "failed", "聊天面板/输入框未出现，保留现场截图");
      expect(opened.open, "Enter 应打开聊天面板（[data-panel=chat]）").toBe(true);
      expect(opened.exists, "聊天面板内应存在 .chat-input").toBe(true);
    }

    if (opened.disabled) {
      await page.keyboard.type(TYPE_TEXT, { delay: 60 });
      const delta = posDelta(before, await readPlayer(page), "面板打开时");
      await shot(page, testInfo, "050-chat-disabled.png", "聊天输入不可用");
      addStep(testInfo, "聊天输入", "skipped", `公共聊天 disabled（party=${party}）；WASD delta=${delta.toFixed(3)}m`);
      expect(MOVE_TOL - delta, `[data] 面板打开时 WASD 不应移动（delta=${delta.toFixed(3)}m，party=${party}）`).toBeGreaterThan(0);
      throw new Error( `data-precondition: 公共聊天输入不可用（party=${party}，disabled=true；文本写入需组队后验证）`);
    }

    if (opened.firstOpen) {
      const focusState = await waitChatFocused(page);
      addStep(testInfo, "自动聚焦", focusState.focused ? "passed" : "failed", `activeElement=${focusState.activeTag}`);
      expect(focusState.focused, `聊天首次打开应自动聚焦输入框（social.ts:129-132；activeElement=${focusState.activeTag}）`).toBe(true);
    } else {
      testInfo.annotations.push({ type: "text-check", description: "chat: reopened → 跳过 autofocus 断言（focusChat 仅首次渲染）" });
    }

    const typed = await typeChat(page, TYPE_TEXT);
    const delta = posDelta(before, await readPlayer(page), "输入后");
    const sentBefore = opened.sentText.filter((t) => t.includes(TYPE_TEXT)).length;
    const sentAfter = typed.sentText.filter((t) => t.includes(TYPE_TEXT)).length;
    await shot(page, testInfo, "050-chat-typed.png", "输入 wasd 后");
    addStep(testInfo, "输入 wasd", typed.value === TYPE_TEXT && typed.focused && delta < MOVE_TOL && sentAfter - sentBefore === 0 ? "passed" : "failed",
      `value=${typed.value} focused=${typed.focused} delta=${delta.toFixed(3)}m sent=${sentAfter - sentBefore}`);

    const closed = await closeChat(page);
    const deltaAfter = posDelta(before, await readPlayer(page), "关闭后");
    await shot(page, testInfo, "050-chat-closed.png", "关闭聊天后");
    addStep(testInfo, "关闭聊天", !closed.open && !closed.escMenu && deltaAfter < MOVE_TOL ? "passed" : "failed",
      `面板=${closed.open} escMenu=${closed.escMenu} delta=${deltaAfter.toFixed(3)}m`);

    const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "证据截图", badShots.length ? "failed" : "passed", `共 ${shots.length} 张截图`);
    await testInfo.attach("ROW-050-summary", {
      body: JSON.stringify({ scene, party, opened, typed, closed, delta, deltaAfter, sentBefore, sentAfter, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2),
      contentType: "application/json",
    });

    expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    expect(opened.open, "Enter 应打开聊天面板（[data-panel=chat]）").toBe(true);
    expect(opened.exists, "聊天面板内应存在 .chat-input").toBe(true);
    expect(typed.value, `输入框 value 应为 ${TYPE_TEXT}（实际 ${typed.value}）`).toBe(TYPE_TEXT);
    expect(typed.focused, `打字时输入框应保持焦点（activeElement=${typed.activeTag}）`).toBe(true);
    expect(MOVE_TOL - delta, `输入 ${TYPE_TEXT} 后位移应 <${MOVE_TOL}m（实际 ${delta.toFixed(3)}m）`).toBeGreaterThan(0);
    expect(sentAfter - sentBefore, "未按 Enter 不应发送聊天消息").toBe(0);
    expect(closed.open, "Escape 后聊天面板应关闭").toBe(false);
    expect(closed.escMenu, "关闭聊天后不应误开局内菜单（.esc-menu）").toBe(false);
    expect(MOVE_TOL - deltaAfter, `关闭聊天后也不应残留位移（delta=${deltaAfter.toFixed(3)}m）`).toBeGreaterThan(0);
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
