/**
 * ROW-021 交谈后打开黑市可见商品：莱尼菜单按 E 打开黑市（data-panel=shop、商品行 ≥1）→ ESC 回退到「莱尼」菜单，校验面板栈清空、无暂停层、坐标/任务/状态零副作用
 * 一句话目的：在 lennyStart=1 档位上校验交谈后菜单出现「黑市」action，按 E 打开黑市面板并显示可购买条目，ESC 关闭黑市且回到「莱尼」菜单，全程不改变 lennyStart/pistol/guide.done。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 本 spec 未调用 initTestEnv、未设 test.use({ scene:false })：场景由 fixture 默认门禁（spec-scene 映射 ROW-021 → motel 走 travel.go）保证；开头直接 readPanelState 并校验前置档位，不满足按 data-precondition skip；
 *   - 起点档位（lennyStart=1 且 guide.done 含 lenny_talk）由 spec 内 ensureLennyStart 自主构造：GM TP 到莱尼 → 产品 ctl.interact「交谈」逐段推进（仅 lennyStart=0 时执行），不再依赖 ROW-020 残留；之后只读验证黑市开/关与回退，不改账号状态（noSideEffect 硬断言以构造后 before 快照为基线）；
 *   - 状态读取统一走 test/flows/panel-state.mjs#readPanelState（入参 assertPanelStateShape 形状自检），提示/菜单/面板/背包/任务字段单一来源；
 *   - 按键为真实键盘 press("e")/press("Escape")，固定 waitForTimeout 仅用于按键后动画/面板重建（900–1200ms）；前后都以产品状态（panelIds/itemRows/menuActions/pausePanels）判定；
 *   - 硬断言只读产品状态（menuActions、panelIds、itemRows、panelIds/panels/pausePanels/toneSystem、lennyStart/pistol/guide.done）；文案（黑市、USP Mk1/免费解锁）与任务卡/坐标只记 info 或 soft；
 *   - 改逻辑先改注释，注释与代码/assert.json 同步。
 *
 * 业务流（单 test，一次前置由 fixture 场景门禁 + spec 内前置校验构成）：
 *   S0 起点档位构造与入场快照
 *      前置：fixture 场景门禁已把账号带到 motel（cases.json scene=motel，未标注 selfScene）
 *      动作：ensureLennyStart(page, testInfo) 读档位；lennyStart=0 时 closeIntro/ensureInput/ensureStart(GM TP) → 轮询「莱尼」菜单 → 确定性对话 UI（跳过打字机）→ installDialogueHook + openDialogue("lenny","speak") → 最多 6 次真实 E 推进（每次读 readDialogue/readPanelState，lennyStart=1 且对话关闭即停）→ 复核 guide.done 含 lenny_talk；随后 readPanelState(page) 读 before 并 assertPanelStateShape 校验 PANEL_STATE_KEYS 齐全；截 start.png
 *      断言：构造必须经真实对话到达 lennyStart=1 / lenny_talk（否则抛 data-precondition）；状态形状契约齐全（assertPanelStateShape）
 *      证据：start.png（入场现场）
 *      结果：拿到 before 快照（locId/pos/lennyStart/pistol/guideDone/quest/面板/背包）
 *   S1 起点与前置校验
 *      前置：S0 完成
 *      动作：基于 before 与 hasInter(page,"lenny") 判定；RN_DEBUG==="1" 时跳过档位/任务卡检查
 *      断言（构造后仍不满足即抛 data-precondition）：① locId === "motel"（scene） ② hasInter("lenny") 为真（input） ③ lennyStart === 1（state，由 ensureLennyStart 构造） ④ guide.done 含 "lenny_talk"（state） ⑤ quest 为空或匹配 /解锁并领取起步手枪/（state；assert.json 旧口径 kind=ui）
 *      证据：无
 *      结果：确认处于对话完成后的「解锁并领取起步手枪」档位
 *   S2 环境预检与起点归一（GM TP）
 *      前置：S1 通过
 *      动作：closeIntro(page)；ensureInput({ timeoutMs:3000 })；ensureStart(page, { x:110.9, y:2.1, z:281.8 }, { locId:"motel", mode:"tp", testInfo })：waitSceneReady 就绪后距起点 ≤0.5m 则 already，否则 gm.teleport（tolX 2 / tolZ 2.5 / tolY 0.8）并复核落地
 *      断言：① ensureInput.ok（否则 skip data-precondition 输入被阻塞，带 ub.reason 或 overlay.state） ② startInfo.ok（否则 skip data-precondition 起点归一失败，带 reason）
 *      证据：无
 *      结果：站在莱尼停点 (110.9, 2.1, 281.8)
 *   S3 确认交互对象有效（判据前置）
 *      前置：S2 通过
 *      动作：expect.poll(readPanelState(page).hasLiveInter, { timeout:5000 })；读 probe 检查 inReach
 *      断言：① hasLiveInter === true（硬，A0） ② inReach ∈ ORACLE_ERRORS → throw oracle-invalid（判据失效，非业务失败）
 *      证据：无
 *      结果：交互对象有效
 *   S4 等「莱尼」菜单
 *      前置：S3 通过
 *      动作：expect(...).toPass({ timeout:20000, intervals:[500,1000,2000] }) 轮询 readPanelState：inReach（loc.interactionBlock）为 null、promptTitle === "莱尼"、menuActions.length > 0；读 menu = readPanelState(page) 并截 menu.png
 *      断言：① inReach === null ② promptTitle === "莱尼" ③ menuActions.length > 0（均硬前置，toPass 超时即失败）
 *      证据：menu.png（莱尼菜单）
 *      结果：世界菜单展示出黑市等选项
 *   S5 按 E 打开黑市
 *      前置：S4 通过
 *      动作：page.keyboard.press("e") → 等 1200ms → readPanelState(page) 读 shop；若 shop.panelIds.length === 0 再按一次 "e" → 等 1200ms → 再读 shop；截 market.png
 *      断言：shop 状态留待 S7 统一硬断言（panelIds includes "shop" 且 itemRows ≥ 1）；本步只记录
 *      证据：market.png（黑市面板与商品）
 *      结果：黑市面板打开并显示商品行
 *   S6 ESC 回退
 *      前置：S5 完成
 *      动作：page.keyboard.press("Escape")，escPresses=1 → 等 900ms → readPanelState(page) 读 after；若 after.toneSystem 为真（暂停层）再按一次 Escape、escPresses=2 → 等 700ms → 再读 after；截 after-esc.png；attach steps（before/start/menu/shop/after/escPresses JSON）
 *      断言：after 状态留待 S7 统一断言（panelIds/panels 为空、无 toneSystem、pausePanels 0、menuActions 仍 ≥1）
 *      证据：after-esc.png（ESC 回退后）
 *      结果：黑市关闭并回到「莱尼」菜单，弹栈干净
 *   S7 黑市与回退校验（统一断言）
 *      前置：S0–S6 完成
 *      动作：由 menu/shop/after/before 派生：shopOpened（shop.panelIds.length≥1）、itemsVisible（itemRows≥1）、escClean（after.panelIds.length===0 && after.panels.length===0 && !after.toneSystem && after.pausePanels===0）、menuBack（after.menuActions.length≥1）、noSideEffect（lennyStart/pistol 与 before 相等且 before.guideDone 全部包含于 after.guideDone）；RN_DEBUG==="1" 时执行弱校验后返回
 *      断言（硬）：① menu.menuActions 含 "market"（A1） ② shop.panelIds 含 "shop"（A3） ③ shop.itemRows ≥ 1（A4） ④ escClean === true（A6/A7/A8） ⑤ after.menuActions.length > 0（A9） ⑥ noSideEffect === true（A10）；软：after.quest 匹配 /解锁并领取起步手枪/（A11）、after.pos 在 START 容差内（x 110.9±2、z 281.8±2.5，A12）；info：菜单「黑市」text-check（A2）、商品文案 /USP Mk1|免费解锁/ text-check（A5）
 *      证据：menu.png、market.png、after-esc.png 已在 S4–S6 截图；本步无新截图
 *      结果：只读用例结束，账号状态零副作用，仍停在「莱尼」菜单
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；整链 skip 仅限前置失败）：
 *   - scene：locId !== "motel"（场景不在火烈鸟礁）；ensureStart 失败（scene-not-ready/no-scene/teleport-fail/tp-rejected）
 *   - state：ensureLennyStart 构造后 lennyStart !== 1；guide.done 未含 "lenny_talk"；quest 非空且不匹配 /解锁并领取起步手枪/（assert.json 旧口径 kind=ui）
 *   - inventory：无
 *   - input：!hasInter("lenny")；ensureInput 3000ms 未通过（overlay/loading/焦点，带 ub.reason 或 overlay.state）
 *   - oracle/非 skip：hasLiveInter 轮询 5s 失败或 inReach ∈ ORACLE_ERRORS（throw oracle-invalid）；黑市打开/回退/无副作用均为硬断言失败
 *
 * 资源预算：lennyStart=0 时 ensureLennyStart 经产品首次对话一次性推进 lennyStart=1 / lenny_talk（setup，不调用 RESET_LENNY、不领取/不改动物品或身份）；构造后 before 快照起本用例只读验证，仅做面板开关与 ESC 回退（noSideEffect 硬断言），可重复执行。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   start.png、menu.png、market.png、after-esc.png
 *
 * 断言顺序：先截 start.png → 前置校验/起点归一/等菜单（toPass 20s）→ 截 menu.png → 按 E 截 market.png → ESC 截 after-esc.png 并 attach steps → 最后统一断言（硬：菜单含 market、面板含 shop、商品行 ≥1、ESC 后无面板/暂停层、菜单恢复、零副作用；文案与任务卡/坐标只 info/soft）。
 * 预期耗时：约 1–2 分钟（spec 未显式 test.setTimeout，playwright 默认 300s 上限；主要耗时在 fixture 的 travel.go 场景门禁 30–90s；spec 内 TP/提示 ≤20s、按键等待约 4–6s）。
 */

import { test, expect } from "../fixtures.mjs";
import { closeIntro, hasInter } from "../flows/prologue.mjs";
import { ensureStart } from "../flows/start.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { assertPanelStateShape, readPanelState } from "../flows/panel-state.mjs";
import { installDialogueHook, openDialogue, readDialogue } from "../flows/dialogue.mjs";

// ROW-021：交谈后打开黑市可见商品 + ESC 回退（原子）。GM TP 只做起点归一；必须 ESC 回退且不停在黑市/暂停层。
const START = { x: 110.9, y: 2.1, z: 281.8 };
const START_QUEST = /解锁并领取起步手枪/;
const MARKET_TEXT = /USP Mk1|免费解锁/;
const MARKET_ACTION = "market"; // 「黑市」菜单项的稳定 data-action（首次跑测固化）
const SHOP_PANEL = "shop"; // 黑市面板的稳定 data-panel id（首次跑测固化）
const DEBUG = process.env.RN_DEBUG === "1";
const ORACLE_ERRORS = new Set(["no-live-inter", "eval-error", "block-err", "eval-err"]);

/**
 * 自主构造「已与莱尼交谈」起点档：产品首次对话最后一项 outcome=lenny_start 会
 * setGuideFlag(g,"lennyStart",1) 并 syncTutorial 写入 guide.done 的 lenny_talk。
 * 只用产品权威入口 ctl.interact 打开对话，GM TP 仅作起点归一；不放宽/跳过任何业务断言。
 */
async function ensureLennyStart(page, testInfo) {
  const current = await readPanelState(page);
  if (current.lennyStart === 1 && current.guideDone.includes("lenny_talk")) {
    return { ok: true, how: "already", lennyStart: current.lennyStart };
  }
  await closeIntro(page);
  const ub = await ensureInput(page, { timeoutMs: 3_000 });
  if (!ub.ok) throw new Error(`data-precondition: 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
  const start = await ensureStart(page, START, { locId: "motel", mode: "tp", testInfo });
  if (!start.ok) throw new Error(`data-precondition: 起点归一失败（${start.reason}）`);
  await expect(async () => {
    const state = await readPanelState(page);
    expect(state.promptTitle, `应出现「莱尼」提示（inReach=${state.inReach}）`).toBe("莱尼");
  }).toPass({ timeout: 20_000, intervals: [500, 1_000, 2_000] });
  // 产品对话面板默认逐字动画 + 500ms 答案延迟（ui/panels/dialogue.ts:140-169）；
  // 与 ROW-020 同口径打开确定性 UI，保证真实 E 选中最后一项 outcome=lenny_start。
  await page.evaluate(() => {
    window.__rnDeterministicUi = true;
    document.documentElement.dataset.deterministicUi = "true";
  }).catch(() => {});
  if (!(await installDialogueHook(page))) throw new Error("data-precondition: 对话事件钩子不可用");
  const opened = await openDialogue(page, "lenny", "speak");
  if (!opened.ok) throw new Error(`data-precondition: 无法打开莱尼对话（${opened.reason}）`);
  let presses = 0;
  for (; presses < 6; presses += 1) {
    await page.keyboard.press("e");
    await page.waitForTimeout(1_100);
    const dialogue = await readDialogue(page);
    const state = await readPanelState(page);
    if (state.lennyStart === 1 && !dialogue.dom?.open) break;
  }
  await expect.poll(async () => (await readPanelState(page)).lennyStart, { timeout: 5_000 }).toBe(1);
  const after = await readPanelState(page);
  if (!after.guideDone.includes("lenny_talk")) throw new Error("data-precondition: 首次对话后 guide.done 未含 lenny_talk");
  return { ok: true, how: "lenny-start-dialogue", presses: presses + 1, lennyStart: after.lennyStart };
}

test.describe.configure({ retries: 0 });

/** 状态读取统一走 test/flows/panel-state.mjs（readPanelState），避免各 spec 手写导致字段漂移 */

test.describe("ROW-021 交谈后打开黑市可见商品", () => {
  test("莱尼菜单选黑市 → 商品可见 → ESC 回到菜单", async ({ game }, testInfo) => {
    const { page } = game;
    const setup = await test.step("起点档位构造（莱尼首次对话）", () => ensureLennyStart(page, testInfo));
    const before = await readPanelState(page);
    assertPanelStateShape(before, expect, "before");
    await page.screenshot({ path: testInfo.outputPath("start.png") }).catch(() => {});

    await test.step("起点与前置校验", async () => {
      if (before.locId !== "motel") {
        throw new Error( `data-precondition: 不在火烈鸟礁（loc=${before.locId}）`);
      }
      if (!(await hasInter(page, "lenny"))) {
        throw new Error( "data-precondition: 当前场景没有 lenny 交互点");
      }
      if (DEBUG) return;
      if (before.lennyStart !== 1) {
        throw new Error( `data-precondition: lennyStart=${before.lennyStart}（应为 1，ensureLennyStart 应先构造档位）`);
      }
      if (!before.guideDone.includes("lenny_talk")) {
        throw new Error( "data-precondition: guide.done 未含 lenny_talk");
      }
      if (before.quest && !START_QUEST.test(before.quest)) {
        throw new Error( `data-precondition: 任务卡=${before.quest}`);
      }
    });

    let startInfo = null;
    await test.step("环境预检与起点归一（GM TP）", async () => {
      await closeIntro(page);
      const ub = await ensureInput(page, { timeoutMs: 3_000 });
      if (!ub.ok) {
        throw new Error( `data-precondition: 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
      }
      startInfo = await ensureStart(page, START, { locId: "motel", mode: "tp", testInfo });
      if (!startInfo.ok) {
        throw new Error( `data-precondition: 起点归一失败（${startInfo.reason}）`);
      }
    });

    await test.step("确认交互对象有效（判据前置）", async () => {
      await expect.poll(async () => (await readPanelState(page)).hasLiveInter, { timeout: 5_000 })
        .toBe(true);
      const probe = await readPanelState(page);
      if (ORACLE_ERRORS.has(probe.inReach)) {
        throw new Error(`oracle-invalid: inReach=${probe.inReach}（判据失效，非业务失败）`);
      }
    });

    await test.step("等「莱尼」菜单", async () => {
      await expect(async () => {
        const s = await readPanelState(page);
        expect(s.inReach, `应可交互（inReach=${s.inReach}, pos=${JSON.stringify(s.pos)}）`).toBeNull();
        expect(s.promptTitle, "应出现「莱尼」提示").toBe("莱尼");
        expect(s.menuActions.length, `菜单应有 data-action（${s.menuActions.join("|")}）`).toBeGreaterThan(0);
      }).toPass({ timeout: 20_000, intervals: [500, 1_000, 2_000] });
    });

    const menu = await readPanelState(page);
    await page.screenshot({ path: testInfo.outputPath("menu.png") }).catch(() => {});

    let shop = null;
    await test.step("按 E 打开黑市", async () => {
      await page.keyboard.press("e");
      await page.waitForTimeout(1_200);
      shop = await readPanelState(page);
      if (shop.panelIds.length === 0) {
        await page.keyboard.press("e");
        await page.waitForTimeout(1_200);
        shop = await readPanelState(page);
      }
      await page.screenshot({ path: testInfo.outputPath("market.png") }).catch(() => {});
    });

    let after = null;
    let escPresses = 0;
    await test.step("ESC 回退", async () => {
      await page.keyboard.press("Escape");
      escPresses += 1;
      await page.waitForTimeout(900);
      after = await readPanelState(page);
      if (after.toneSystem) {
        await page.keyboard.press("Escape");
        escPresses += 1;
        await page.waitForTimeout(700);
        after = await readPanelState(page);
      }
      await page.screenshot({ path: testInfo.outputPath("after-esc.png") }).catch(() => {});
    });

    await testInfo.attach("steps", {
      body: JSON.stringify({ mode: DEBUG ? "debug-weak" : "strict", setup, before, start: startInfo, menu, shop, after, escPresses }, null, 2),
      contentType: "application/json",
    });

    await test.step("黑市与回退校验", async () => {
      const shopOpened = shop.panelIds.length >= 1;
      const itemsVisible = shop.itemRows >= 1;
      const escClean = after.panelIds.length === 0 && after.panels.length === 0 && !after.toneSystem && after.pausePanels === 0;
      const menuBack = after.menuActions.length >= 1;
      const noSideEffect = after.lennyStart === before.lennyStart
        && after.pistol === before.pistol
        && before.guideDone.every((id) => after.guideDone.includes(id));

      if (DEBUG) {
        expect(shopOpened, `调试：黑市面板应打开（panelIds=${shop.panelIds.join("|")}）`).toBe(true);
        expect(escClean, `调试：ESC 后应无面板（panelIds=${after.panelIds.join("|")}, pausePanels=${after.pausePanels}）`).toBe(true);
        expect(menuBack, `调试：应回到菜单（${after.menuActions.join("|")}）`).toBe(true);
        return;
      }

      // 硬：结构 / 状态机 / 零副作用
      expect(menu.menuActions.includes(MARKET_ACTION), `[product] 菜单应含「黑市」action=${MARKET_ACTION}（${menu.menuActions.join("|")}）`).toBe(true);
      expect(shop.panelIds.includes(SHOP_PANEL), `[prompt-action] 黑市面板应打开（panel=${SHOP_PANEL}, panelIds=${shop.panelIds.join("|")}, panels=${shop.panels.join("|")}）`).toBe(true);
      expect(shop.itemRows, `[product] 商品行应可见（itemRows=${shop.itemRows}, panelText=${shop.panelText.slice(0, 80)}）`).toBeGreaterThanOrEqual(1);
      expect(escClean, `[ui] ESC 后应无面板/暂停层（panelIds=${after.panelIds.join("|")}, toneSystem=${after.toneSystem}, pausePanels=${after.pausePanels}, esc=${escPresses}）`).toBe(true);
      expect(after.menuActions.length, `[ui] ESC 后应回到「莱尼」菜单（${after.menuActions.join("|")}）`).toBeGreaterThan(0);
      expect(noSideEffect, `[product] 状态不应变化（lennyStart ${before.lennyStart}->${after.lennyStart}, pistol ${before.pistol}->${after.pistol}）`).toBe(true);

      // 软：文本 / 不变性
      // 文案类只记录（info）：文案改版不应导致用例失败；结构/状态仍是硬断言
      const noteText = (name, ok, detail) => {
        testInfo.annotations.push({ type: "text-check", description: `${name}: ${ok ? "ok" : "miss"} | ${detail}` });
      };
      noteText("菜单「黑市」", menu.promptOptions.some((o) => o.includes("黑市")), menu.promptOptions.join("|"));
      noteText("商品文案", MARKET_TEXT.test(shop.panelText), shop.panelText.slice(0, 120));
      expect.soft(START_QUEST.test(after.quest), `任务卡应不变（quest=${after.quest}）`).toBe(true);
      expect.soft(
        Boolean(after.pos) && Math.abs(after.pos.x - START.x) <= 2 && Math.abs(after.pos.z - START.z) <= 2.5,
        `坐标应不变（pos=${JSON.stringify(after.pos)}）`,
      ).toBe(true);
    });
  });
});
