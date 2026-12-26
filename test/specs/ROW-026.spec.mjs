/**
 * ROW-026 第二次领取免费枪被拒（原子）→ 起点/前置校验 → 环境预检 + GM TP 回黑市起点 → 确认交互对象有效 → 等「莱尼」菜单 → 按 E 打开黑市（不点卡片）→ 免费入口消失/标价恢复/数量守恒校验 → 关闭面板回退校验
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次执行；起点依赖 ROW-023 after 档（guideFlags.pistol=1），领取资格以 guide flag 为准，不校验物品数量（物品会因装备/购买/消耗变化）；
 *   - 只读用例：刻意不点击 $280 卡片（现金足够时点击会真的买入第二把枪），只打开黑市读面板状态；
 *   - 硬断言只读产品状态/结构：panelIds、banners 数量、dp9_mk1 卡 foot/cls、flags.pistol、手枪总数（背包 + 装备）守恒、弹药数不变；面板文本与打开前菜单文案只记 info（text-check annotation）；
 *   - 状态统一走 test/flows/bag-state.mjs 的 readBagState + assertBagStateShape（相对 panel-state 多 invCounts / equipPrimary / gear 等字段）；手枪总数口径 countPistol = invCounts.dp9_mk1 + (equipPrimary.id==="dp9_mk1" ? 1 : 0)；
 *   - 交互前用 closeIntro 清提示卡/对话、ensureInput(timeoutMs 3000) 校验输入、ensureStart 做 GM TP 起点归一；菜单/状态等待用 expect(...).toPass / expect.poll；打开黑市点击后按当前代码使用固定短等待（1200ms）；
 *   - 结束按 ESC 回退黑市面板 / 暂停层，避免污染后续脚本（assert.json expected 第 6 条）；
 *   - RN_DEBUG=1 为 debug-weak：跳过 pistol flag 前置，仅校验黑市面板打开；
 *   - 截图用 page.screenshot 直接落盘、步骤快照与 restore JSON 挂附件（按当前实现如实记录，未写 result.json / 未做 >1KB 校验）。
 *
 * 业务流（单 test，一次前置）：
 *
 * S0 起点与前置校验
 *   前置：test 开始即读 before=readBagState(page) 并跑 assertBagStateShape(before, expect, "before")，截 start.png
 *   动作：checkPreconditions(before,{locId:"motel", flags: DEBUG?{}:{pistol:1}})；hasInter(page,"lenny") 校验
 *   断言：pre.ok 为 false → data-precondition skip（带 failures）；无 lenny 交互点 → data-precondition skip
 *   证据：start.png（步骤执行前落盘）
 *   结果：确认 motel 场景、pistol=1、存在 lenny 交互点
 *
 * S1 环境预检与起点归一（GM TP）
 *   前置：S0 通过
 *   动作：closeIntro(page) 清提示卡/对话 → ensureInput(page,{timeoutMs:3_000}) → ensureStart(page, START={x:110.9,y:2.1,z:281.8}, {locId:"motel", mode:"tp", testInfo})（内部 waitSceneReady + tpToPoint，已在 0.5m 内则 mode=already）
 *   断言：ensureInput !ok → data-precondition skip（带 reason/overlay.state）；ensureStart !ok → data-precondition skip（带 reason）
 *   证据：无独立截图（startInfo 写入 steps 附件）
 *   结果：人物站在黑市交互范围内，输入可用
 *
 * S2 确认交互对象有效（判据前置）
 *   前置：S1 完成
 *   动作：expect.poll 读 readBagState(page).hasLiveInter（timeout 5s）；再读 probe.inReach
 *   断言：hasLiveInter===true（assert A0）；probe.inReach ∈ {no-live-inter,eval-error,block-err,eval-err} → throw oracle-invalid（判据失效，非业务 skip / 非产品失败）
 *   证据：无截图（结果进 steps 附件）
 *   结果：lenny 交互实例存活、判据字段可信
 *
 * S3 等「莱尼」菜单
 *   前置：S2 通过
 *   动作：expect(...).toPass（timeout 20s, intervals [500,1000,2000]）轮询 readBagState(page)：inReach===null、promptTitle==="莱尼"、menuActions 含 "market"
 *   断言：三项同时满足，超时即失败（带 inReach/pos/menuActions 现场）
 *   证据：lenny-menu.png
 *   结果：黑市入口菜单就绪
 *
 * S4 按 E 打开黑市（不点击任何卡片）
 *   前置：S3 菜单就绪
 *   动作：press "e" → wait 1200ms → 读 market=readBagState(page)；若 panelIds 不含 "shop" 再 press "e" + wait 1200ms 重读；截 market-second.png；attach steps JSON（mode/before/start/market/pistolWhere，pistolWhere 记录 equip/bag 位置）；全程不点击任何卡片
 *   断言：面板是否打开与入口是否消失等在 S5 统一断言
 *   证据：market-second.png
 *   结果：第二次打开黑市后的 market 快照
 *
 * S5 入口不可用与数量未变校验
 *   前置：market 已读取
 *   动作：dp9Card=market.cards 中 offer==="dp9_mk1" 的项 ?? null；按顺序硬断言 + info 记录
 *   断言：① 硬：market.panelIds 含 "shop"（A1）；market.banners.length===0（A2，免费横幅消失）；dp9Card 存在且 foot==="$280"（A3）；dp9Card.cls 不含 "is-free"（A4）；market.pistol===1（A5）；countPistol(market)===countPistol(before)（A6，手枪总数守恒）；market.invCounts.pistol_ammo_1===before.invCounts.pistol_ammo_1（A7，弹药未增加）
 *        ② info（text-check annotation，不判失败）：market.panelText 不匹配 /免费解锁|免费领取（首把）/（A8、A9 同源）、before.promptOptions 含「黑市」
 *        ③ DEBUG 模式走弱校验：仅断言黑市面板打开
 *   证据：market-second.png
 *   结果：免费入口消失、dp9_mk1 恢复 $280 标价、手枪/弹药数量与打开前一致
 *
 * Z1 UI 状态回退（关闭黑市面板）
 *   前置：S5 断言完成
 *   动作：读 state=readBagState(page)；若 panelIds.length>0 或 pausePanels>0 → press Escape + wait 700ms 重读；若 panels 含 tone-system 或 pausePanels>0 → 再 press Escape + wait 700ms 重读；restored=state；截 restored.png；attach restore JSON（panelIds/panels/pausePanels/promptTitle，对应 assert.json evidence.logs 的 "restore"）
 *   断言：回退结果在 Z2 校验
 *   证据：restored.png
 *   结果：面板栈/暂停层回到干净态
 *
 * Z2 回退校验
 *   前置：Z1 完成
 *   动作：对 restored 断言
 *   断言：restored.panelIds.length===0（A10）；restored.pausePanels===0（A11）；restored.panels 不含 tone-system（A12）
 *   证据：restored.png
 *   结果：用例结束后无面板残留，不污染后续脚本
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；均为整链 skip）：
 *   - scene：before.locId !== "motel"；ensureStart !ok（scene-not-ready / no-scene / teleport-fail / tp-rejected）
 *   - state：guideFlags.pistol !== 1（DEBUG=1 时跳过）
 *   - input：hasInter(page,"lenny") 为 false（当前场景没有 lenny 交互点）；ensureInput !ok（overlay/loading/焦点/文本焦点/session-kicked 等，timeoutMs 3000）
 *   - inventory：无（资格以 guide flag 为准，不校验物品数量；assert.json 无 inventory 条）
 *   - oracle（assert.json 另列，代码为 throw 非 skip）：!hasLiveInter（poll 5s 超时失败）或 inReach ∈ {no-live-inter,eval-error,block-err,eval-err} → throw oracle-invalid
 *   - 说明：S4 按当前代码使用固定 waitForTimeout(1200ms)；S3 超时（20s）与 S5 断言失败属产品/交互失败，不是 skip
 *
 * 资源预算：无（只读用例，不点击卡片、不改变背包 / 现金 / guideFlags，无 registryKey / markConsumed，无状态需要恢复）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   start.png、lenny-menu.png、market-second.png、restored.png
 *
 * 断言顺序：S0 前置 skip / S2 oracle 校验 → S3 菜单等待 → S4 打开黑市截图并 attach steps → S5 统一硬断言（面板打开 → 横幅 0 → 卡片报价/非免费 → flag=1 → 手枪总数守恒 → 弹药守恒）→ 文案 info 记 annotation → Z1 回退截图 → Z2 面板栈/暂停层回退硬断言。
 * 预期耗时：约 1–2 分钟（单 test；waitSceneReady 稳定 1.2s + 菜单 toPass ≤20s + 两段 1.2s 固定等待 + poll 5s 上限；playwright.config 全局单用例 timeout 300s，spec 未单独 test.setTimeout）。
 */

import { test, expect } from "../fixtures.mjs";
import { closeIntro, hasInter } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { assertBagStateShape, readBagState } from "../flows/bag-state.mjs";
import { checkPreconditions } from "../flows/preconditions.mjs";
import { ensureStart } from "../flows/start.mjs";

// ROW-026：第二次领取免费枪被拒（原子）。
// 起点 = ROW-023 after 档（已领过 USP Mk1 + 28 发弹药）。
// 再开黑市：免费横幅消失、dp9_mk1 卡片恢复 $280、数量不变。
// 刻意不点击 $280 卡片（现金足够，点了会真的买第二把）。
const START = { x: 110.9, y: 2.1, z: 281.8 };
const MARKET_ACTION = "market"; // 「黑市」菜单项 data-action（ROW-021 已固化）
const SHOP_PANEL = "shop"; // 黑市面板 data-panel（ROW-021 已固化）
const PISTOL_ID = "dp9_mk1";
const AMMO_ID = "pistol_ammo_1";
const AMMO_COUNT = 28;
const PRICE = "$280";
const FREE_TEXT = /免费解锁|免费领取（首把）/;
const DEBUG = process.env.RN_DEBUG === "1";
const ORACLE_ERRORS = new Set(["no-live-inter", "eval-error", "block-err", "eval-err"]);

// 手枪总数 = 背包 + 装备（装备后物品移入 equip.primary，inv.slots 不再包含）
const countPistol = (s) => (s.invCounts[PISTOL_ID] ?? 0) + (s.equipPrimary?.id === PISTOL_ID ? 1 : 0);
const pistolWhere = (s) => (s.equipPrimary?.id === PISTOL_ID ? "equip" : "bag");

test.describe.configure({ retries: 0 });

test.describe("ROW-026 第二次领取免费枪被拒", () => {
  test("再开黑市：免费入口消失、标价恢复、数量不变", async ({ game }, testInfo) => {
    const { page } = game;
    const before = await readBagState(page);
    assertBagStateShape(before, expect, "before");
    await page.screenshot({ path: testInfo.outputPath("start.png") }).catch(() => {});

    await test.step("起点与前置校验", async () => {
      // 资格以 guide flag 为准（不看物品数量）；物品数量会因装备/购买/消耗而变
      const pre = checkPreconditions(before, {
        locId: "motel",
        flags: DEBUG ? {} : { pistol: 1 },
      });
      if (!pre.ok) {
        throw new Error( `data-precondition: ${pre.failures.join("; ")}`);
      }
      if (!(await hasInter(page, "lenny"))) {
        throw new Error( "data-precondition: 当前场景没有 lenny 交互点");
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
      await expect.poll(async () => (await readBagState(page)).hasLiveInter, { timeout: 5_000 })
        .toBe(true);
      const probe = await readBagState(page);
      if (ORACLE_ERRORS.has(probe.inReach)) {
        throw new Error(`oracle-invalid: inReach=${probe.inReach}（判据失效，非业务失败）`);
      }
    });

    await test.step("等「莱尼」菜单", async () => {
      await expect(async () => {
        const s = await readBagState(page);
        expect(s.inReach, `应可交互（inReach=${s.inReach}, pos=${JSON.stringify(s.pos)}）`).toBeNull();
        expect(s.promptTitle, "应出现「莱尼」提示").toBe("莱尼");
        expect(s.menuActions.includes(MARKET_ACTION), `菜单应含「黑市」action=${MARKET_ACTION}（${s.menuActions.join("|")}）`).toBe(true);
      }).toPass({ timeout: 20_000, intervals: [500, 1_000, 2_000] });
    });

    await page.screenshot({ path: testInfo.outputPath("lenny-menu.png") }).catch(() => {});

    let market = null;
    await test.step("按 E 打开黑市（不点击任何卡片）", async () => {
      await page.keyboard.press("e");
      await page.waitForTimeout(1_200);
      market = await readBagState(page);
      if (!market.panelIds.includes(SHOP_PANEL)) {
        await page.keyboard.press("e");
        await page.waitForTimeout(1_200);
        market = await readBagState(page);
      }
      await page.screenshot({ path: testInfo.outputPath("market-second.png") }).catch(() => {});
    });

    await testInfo.attach("steps", {
      body: JSON.stringify({ mode: DEBUG ? "debug-weak" : "strict", before, start: startInfo, market, pistolWhere: { before: pistolWhere(before), market: pistolWhere(market) } }, null, 2),
      contentType: "application/json",
    });

    await test.step("入口不可用与数量未变校验", async () => {
      const dp9Card = (market.cards || []).find((c) => c.offer === PISTOL_ID) ?? null;

      if (DEBUG) {
        expect(market.panelIds.includes(SHOP_PANEL), `调试：黑市面板应打开（panelIds=${market.panelIds.join("|")}）`).toBe(true);
        return;
      }

      // 硬：结构 / 状态机 / 数量
      expect(market.panelIds.includes(SHOP_PANEL), `[prompt-action] 黑市面板应打开（panelIds=${market.panelIds.join("|")}）`).toBe(true);
      expect(market.banners.length, `[product] 免费横幅应消失（banners=${JSON.stringify(market.banners)}）`).toBe(0);
      expect(Boolean(dp9Card) && dp9Card.foot === PRICE, `[product] dp9_mk1 脚注应恢复 ${PRICE}（card=${JSON.stringify(dp9Card)}）`).toBe(true);
      expect(Boolean(dp9Card) && !dp9Card.cls.includes("is-free"), `[product] dp9_mk1 不应再是免费（cls=${dp9Card?.cls ?? ""}）`).toBe(true);
      expect(market.pistol, `[product] pistol flag 应保持 1（pistol=${market.pistol}）`).toBe(1);
      expect(countPistol(market) === countPistol(before), `[product] 手枪总数不应增加（${countPistol(before)} -> ${countPistol(market)}，bag=${market.invCounts[PISTOL_ID] ?? 0}, equip=${market.equipPrimary?.id ?? "none"}）`).toBe(true);
      expect((market.invCounts[AMMO_ID] ?? 0) === (before.invCounts[AMMO_ID] ?? 0), `[product] 弹药不应增加（${before.invCounts[AMMO_ID] ?? 0} -> ${market.invCounts[AMMO_ID] ?? 0}）`).toBe(true);

      // info：文案类只记录，改版不影响结果
      const noteText = (name, ok, detail) => {
        testInfo.annotations.push({ type: "text-check", description: `${name}: ${ok ? "ok" : "miss"} | ${detail}` });
      };
      noteText("面板无免费字样", !FREE_TEXT.test(market.panelText), market.panelText.slice(0, 160));
      noteText("菜单「黑市」（打开前）", before.promptOptions.some((o) => o.includes("黑市")), before.promptOptions.join("|"));
    });

    let restored = null;
    await test.step("UI 状态回退（关闭黑市面板）", async () => {
      // 面板未关闭会污染后续脚本：有面板才按 ESC；若出现暂停层再兜底一次
      let state = await readBagState(page);
      if (state.panelIds.length > 0 || state.pausePanels > 0) {
        await page.keyboard.press("Escape");
        await page.waitForTimeout(700);
        state = await readBagState(page);
      }
      if (state.panels.some((p) => p.includes("tone-system")) || state.pausePanels > 0) {
        await page.keyboard.press("Escape");
        await page.waitForTimeout(700);
        state = await readBagState(page);
      }
      restored = state;
      await page.screenshot({ path: testInfo.outputPath("restored.png") }).catch(() => {});
      await testInfo.attach("restore", {
        body: JSON.stringify({
          panelIds: state.panelIds,
          panels: state.panels,
          pausePanels: state.pausePanels,
          promptTitle: state.promptTitle,
        }, null, 2),
        contentType: "application/json",
      });
    });

    await test.step("回退校验", async () => {
      expect(restored.panelIds.length, `[ui] 测试结束后面板栈应为空（panelIds=${restored.panelIds.join("|")}）`).toBe(0);
      expect(restored.pausePanels, `[ui] 不应残留暂停层（pausePanels=${restored.pausePanels}）`).toBe(0);
      expect(restored.panels.some((p) => p.includes("tone-system")), `[ui] 不应出现 tone-system（panels=${restored.panels.join("|")}）`).toBe(false);
    });
  });
});
