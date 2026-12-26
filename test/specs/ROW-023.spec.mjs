/**
 * ROW-023 领取首次免费 USP Mk1 与 28 发弹药（原子）→ 起点/前置校验 → 环境预检 + GM TP 到黑市起点 → 确认交互对象有效 → 等「莱尼」菜单 → 按 E 打开黑市 → 第一步免费解锁供货权 → 第二步免费领取起步手枪与弹药 → 领取与状态校验 → 关闭面板回退校验
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次执行：首次免费领取资格是一次性资源，领取前严格校验未领过（lennyStart=1、pistol=0、背包无 dp9_mk1 / pistol_ammo_1）；
 *   - 产品可能一次点击即完成解锁+领取，第二步按 unlocked.pistol===0 状态驱动决定是否再点横幅，不按点击次数判定；
 *   - 硬断言只读产品状态/结构：panelIds、flags.pistol、inv.dp9_mk1、inv.pistol_ammo_1、banners 数量；toast / 横幅 / 卡片脚注文案只记 info（text-check annotation），文案改版不导致失败；
 *   - 状态统一走 test/flows/panel-state.mjs 的 readPanelState + assertPanelStateShape 形状自检，避免各 spec 手写字段漂移；
 *   - 交互前用 closeIntro 清提示卡/对话、ensureInput(timeoutMs 3000) 校验输入、ensureStart 做 GM TP 起点归一；菜单/状态等待用 expect(...).toPass / expect.poll；S4–S6 点击后按当前代码使用固定短等待（1200 / 1600 / 1800ms）等 UI 刷新；
 *   - 结束按 ESC 回退黑市面板 / 暂停层，避免污染后续脚本（assert.json expected 第 8 条）；
 *   - RN_DEBUG=1 时为 debug-weak：跳过「未领取」前置，仅校验黑市面板可达与幂等（状态/数量不变、免费横幅为 0）；
 *   - 口径以最新代码为准：本 spec 截图用 page.screenshot 直接落盘、步骤原始状态挂 steps 附件，未单独写 result.json / 未做 >1KB 校验（按当前实现如实记录）。
 *
 * 业务流（单 test，一次前置）：
 *
 * S0 起点与前置校验
 *   前置：test 开始即读 before=readPanelState(page) 并跑 assertPanelStateShape(before, expect, "before")，截 start.png
 *   动作：校验 before.locId==="motel" → hasInter(page,"lenny")=true → DEBUG 时直接返回 → lennyStart===1 → pistol===0 → inv.dp9_mk1===0 且 inv.pistol_ammo_1===0
 *   断言：任一不满足 → data-precondition skip（带 locId / lennyStart / pistol / inv 实际值），不进后续步骤
 *   证据：start.png（在步骤执行前落盘）
 *   结果：确认账号处于「未领过免费枪的 motel 起点」基线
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
 *   动作：expect.poll 读 readPanelState(page).hasLiveInter（timeout 5s）；再读一次 probe.inReach
 *   断言：hasLiveInter===true（assert A0）；probe.inReach ∈ {no-live-inter,eval-error,block-err,eval-err} → throw oracle-invalid（判据失效，非业务 skip / 非产品失败）
 *   证据：无截图（结果进 steps 附件）
 *   结果：lenny 交互实例存活、判据字段可信
 *
 * S3 等「莱尼」菜单
 *   前置：S2 通过
 *   动作：expect(...).toPass（timeout 20s, intervals [500,1000,2000]）轮询 readPanelState(page)：inReach===null、promptTitle==="莱尼"、menuActions 含 "market"（黑市 data-action，ROW-021 固化）
 *   断言：三项同时满足，超时即失败（带 inReach/pos/menuActions 现场信息）
 *   证据：lenny-menu.png
 *   结果：黑市入口菜单就绪
 *
 * S4 按 E 打开黑市
 *   前置：S3 菜单就绪
 *   动作：press "e" → wait 1200ms → 读 market=readPanelState(page)；若 panelIds 不含 "shop" 再 press "e" + wait 1200ms 重读；截 market-before.png
 *   断言：面板是否打开在 S7 统一硬断言（panelIds 含 "shop"）
 *   证据：market-before.png
 *   结果：得到黑市打开前/后的 market 快照
 *
 * S5 第一步：免费解锁供货权
 *   前置：S4 完成
 *   动作：读 marketBannerLocator(page)（语义 role=button + 名「第…步/免费领取/免费解锁」，旧 class 兜底）；仅当 count>0 且 isVisible 时 click({timeout:5_000}) 后 wait 1600ms；读 unlocked=readPanelState(page)；截 unlock-toast.png
 *   断言：unlocked.pistol ∈ {0,1}（0=两步流程、1=一次点击完成）在 S7 soft 断言
 *   证据：unlock-toast.png
 *   结果：unlocked 快照（供货权解锁或已直接领取）
 *
 * S6 第二步：免费领取起步手枪和弹药（状态驱动）
 *   前置：S5 完成
 *   动作：仅当 unlocked.pistol===0 且 marketBannerLocator(page) 可见时 click({timeout:5_000}) 后 wait 1800ms；读 claimed=readPanelState(page)；截 claimed.png；attach steps JSON（mode/before/start/market/unlocked/claimed）
 *   断言：领取结果在 S7 统一断言
 *   证据：claimed.png
 *   结果：claimed 快照（预期 dp9_mk1=1、pistol_ammo_1=28、pistol=1、banners=0）
 *
 * S7 领取与状态校验
 *   前置：claimed 已读取
 *   动作：从 claimed.cards 取 offer==="dp9_mk1" 的 dp9Card；按顺序做硬断言、poll 与 info 记录
 *   断言：① 硬：market.panelIds 含 "shop"（A1）；before.inv.dp9_mk1===0（A2）、before.inv.pistol_ammo_1===0（A3）；poll 读 readPanelState().pistol===1（timeout 5s，A12）；claimed.inv.dp9_mk1===1（A7）；claimed.inv.pistol_ammo_1===28（A8）；claimed.banners.length===0（A9）
 *        ② soft：unlocked.pistol ∈ {0,1}（「两步或一次点击完成」状态机容忍）
 *        ③ info（text-check annotation，不判失败）：解锁 toast 含「已解锁 USP Mk1 供货权」（A4）、第二步横幅含「第二步」（A5，仅 unlocked.pistol===0 时记录）、领取 toast 含「已领取起步手枪和 28 发弹药」（A6）、dp9_mk1 卡脚注 "$280"（A10）且 cls 不含 is-free（A11）
 *        ④ 数量口径：发放前 dp9_mk1=0 / pistol_ammo_1=0 → 发放后 1 / 28（按 guide.ts:116 STARTER_PISTOL 固定发放数断言，非守恒场景）
 *        ⑤ DEBUG 模式走弱校验：黑市面板打开、pistol/两物品数量不变、banners=0
 *   证据：unlock-toast.png、claimed.png
 *   结果：免费枪与弹药发放到位、免费横幅消失
 *
 * Z1 UI 状态回退（关闭黑市面板）
 *   前置：S7 断言完成
 *   动作：读 state=readPanelState(page)；若 panelIds.length>0 或 pausePanels>0 → press Escape + wait 700ms 重读；若 panels 含 tone-system 或 pausePanels>0 → 再 press Escape + wait 700ms 重读；restored=state；截 restored.png；attach restore JSON（panelIds/panels/pausePanels/promptTitle）
 *   断言：回退结果在 Z2 校验
 *   证据：restored.png
 *   结果：面板栈/暂停层回到干净态
 *
 * Z2 回退校验
 *   前置：Z1 完成
 *   动作：对 restored 断言
 *   断言：restored.panelIds.length===0（A13）；restored.pausePanels===0（A14）；restored.panels 不含 tone-system（A15）
 *   证据：restored.png
 *   结果：用例结束后无面板残留，不污染后续脚本
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；均为整链 skip）：
 *   - scene：before.locId !== "motel"（不在火烈鸟礁）；ensureStart !ok（scene-not-ready / no-scene / teleport-fail / tp-rejected）
 *   - state：lennyStart !== 1；pistol !== 0（已领过枪）；DEBUG=1 时这两项不检查
 *   - inventory：before.inv.dp9_mk1 !== 0 或 before.inv.pistol_ammo_1 !== 0（背包已有手枪/弹药）
 *   - input：hasInter(page,"lenny") 为 false（当前场景没有 lenny 交互点）；ensureInput !ok（overlay/loading/焦点/文本焦点/session-kicked 等，timeoutMs 3000）
 *   - oracle（assert.json 另列，代码为 throw 非 skip）：!hasLiveInter（poll 5s 超时失败）或 inReach ∈ {no-live-inter,eval-error,block-err,eval-err} → throw oracle-invalid
 *   - 说明：S4–S6 按当前代码使用固定 waitForTimeout（1200/1600/1800ms）等待点击后 UI 刷新；S3 超时（20s）与 S7 poll（5s）失败属产品/交互失败，不是 skip
 *
 * 资源预算：无 registryKey / markConsumed 登记；一次性资源 = 首次免费领取资格（guideFlags.pistol 0→1、marketBannerLocator 对应的免费横幅），本用例消耗后不恢复（持久状态：背包 +dp9_mk1×1、+pistol_ammo_1×28、guideFlags.pistol=1，是 ROW-024 / ROW-026 的起点档）；领取前以 pistol===0 且背包两物品为 0 作前置，已领过即 data-precondition skip，不重复消耗。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   start.png、lenny-menu.png、market-before.png、unlock-toast.png、claimed.png、restored.png
 *
 * 断言顺序：S0 前置 skip / S2 oracle 校验 → S3 菜单等待 → S4–S6 动作与截图落盘（claimed.png 后 attach steps）→ S7 统一硬断言（panelIds → 领取前计数 → poll pistol → 领取后数量 → 横幅 0）→ 文案 info 记 annotation → Z1 回退截图 → Z2 面板栈/暂停层回退硬断言。
 * 预期耗时：约 1–2 分钟（单 test；waitSceneReady 稳定 1.2s + 菜单 toPass ≤20s + 两段固定等待 1.2–1.8s + poll 5s 上限；playwright.config 全局单用例 timeout 300s，spec 未单独 test.setTimeout）。
 */

import { test, expect } from "../fixtures.mjs";
import { closeIntro, hasInter } from "../flows/prologue.mjs";
import { ensureStart } from "../flows/start.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { assertPanelStateShape, readPanelState } from "../flows/panel-state.mjs";
import { marketBannerLocator } from "../../tools/recorder/lumine2/bag-ui.mjs";

// ROW-023：领取首次免费 USP Mk1 与 28 发弹药（原子）。
// 起点 = 火烈鸟礁、lennyStart=1、pistol=0、背包无 dp9_mk1 / pistol_ammo_1。
// 流程：黑市 → 第一步免费解锁供货权 → 第二步免费领取 → 数量/状态校验；只领一次，不按 ESC。
const START = { x: 110.9, y: 2.1, z: 281.8 };
const MARKET_ACTION = "market"; // 「黑市」菜单项 data-action（ROW-021 已固化）
const SHOP_PANEL = "shop"; // 黑市面板 data-panel（ROW-021 已固化）
const PISTOL_ID = "dp9_mk1"; // guide.ts:116 STARTER_PISTOL.id
const AMMO_ID = "pistol_ammo_1"; // guide.ts:116 STARTER_PISTOL.ammo
const AMMO_COUNT = 28; // guide.ts:116 STARTER_PISTOL.ammoCount
const DEBUG = process.env.RN_DEBUG === "1";
const ORACLE_ERRORS = new Set(["no-live-inter", "eval-error", "block-err", "eval-err"]);

test.describe.configure({ retries: 0 });

/** 状态读取统一走 test/flows/panel-state.mjs（readPanelState），避免各 spec 手写导致字段漂移 */

test.describe("ROW-023 领取首次免费 USP Mk1 与 28 发弹药", () => {
  test("黑市解锁供货权 → 免费领取手枪与弹药", async ({ game }, testInfo) => {
    const { page } = game;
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
        throw new Error( `data-precondition: lennyStart=${before.lennyStart}（应为 1）`);
      }
      if (before.pistol !== 0) {
        throw new Error( `data-precondition: pistol=${before.pistol}（已领过枪，应为 0）`);
      }
      if (before.inv.dp9_mk1 !== 0 || before.inv.pistol_ammo_1 !== 0) {
        throw new Error( `data-precondition: 背包已有手枪/弹药（dp9_mk1=${before.inv.dp9_mk1}, pistol_ammo_1=${before.inv.pistol_ammo_1}）`);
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
        expect(s.menuActions.includes(MARKET_ACTION), `菜单应含「黑市」action=${MARKET_ACTION}（${s.menuActions.join("|")}）`).toBe(true);
      }).toPass({ timeout: 20_000, intervals: [500, 1_000, 2_000] });
    });

    await page.screenshot({ path: testInfo.outputPath("lenny-menu.png") }).catch(() => {});

    let market = null;
    await test.step("按 E 打开黑市", async () => {
      await page.keyboard.press("e");
      await page.waitForTimeout(1_200);
      market = await readPanelState(page);
      if (!market.panelIds.includes(SHOP_PANEL)) {
        await page.keyboard.press("e");
        await page.waitForTimeout(1_200);
        market = await readPanelState(page);
      }
      await page.screenshot({ path: testInfo.outputPath("market-before.png") }).catch(() => {});
    });

    let unlocked = null;
    await test.step("第一步：免费解锁供货权", async () => {
      const starter = marketBannerLocator(page).first();
      const clickable = (await starter.count()) > 0 && (await starter.isVisible().catch(() => false));
      if (clickable) {
        await starter.click({ timeout: 5_000 });
        await page.waitForTimeout(1_600);
      }
      unlocked = await readPanelState(page);
      await page.screenshot({ path: testInfo.outputPath("unlock-toast.png") }).catch(() => {});
    });

    let claimed = null;
    await test.step("第二步：免费领取起步手枪和弹药（状态驱动）", async () => {
      // 产品可能一次点击即完成解锁+领取；仅当仍未领取且仍有可点横幅时才点
      if (unlocked && unlocked.pistol === 0) {
        const starter = marketBannerLocator(page).first();
        const clickable = (await starter.count()) > 0 && (await starter.isVisible().catch(() => false));
        if (clickable) {
          await starter.click({ timeout: 5_000 });
          await page.waitForTimeout(1_800);
        }
      }
      claimed = await readPanelState(page);
      await page.screenshot({ path: testInfo.outputPath("claimed.png") }).catch(() => {});
    });

    await testInfo.attach("steps", {
      body: JSON.stringify({ mode: DEBUG ? "debug-weak" : "strict", before, start: startInfo, market, unlocked, claimed }, null, 2),
      contentType: "application/json",
    });

    await test.step("领取与状态校验", async () => {
      const dp9Card = (claimed.cards || []).find((c) => c.offer === PISTOL_ID);

      if (DEBUG) {
        // 弱校验：已完成（已领取）状态下跳过「已验证通过」的结果态断言，
        // 只验证交互可达 + 幂等（不重复发放、不回退、不可再领）。
        expect(market.panelIds.includes(SHOP_PANEL), `调试：黑市面板应打开（panelIds=${market.panelIds.join("|")}）`).toBe(true);
        expect(claimed.pistol, `调试：pistol 不应变化（${before.pistol} -> ${claimed.pistol}）`).toBe(before.pistol);
        expect(claimed.inv.dp9_mk1, `调试：手枪数量不应变化（${before.inv.dp9_mk1} -> ${claimed.inv.dp9_mk1}）`).toBe(before.inv.dp9_mk1);
        expect(claimed.inv.pistol_ammo_1, `调试：弹药数量不应变化（${before.inv.pistol_ammo_1} -> ${claimed.inv.pistol_ammo_1}）`).toBe(before.inv.pistol_ammo_1);
        expect(claimed.banners.length, `调试：已领取后不应再出现免费横幅（${JSON.stringify(claimed.banners)}）`).toBe(0);
        return;
      }

      // 硬：结构 / 状态机 / 数量
      expect(market.panelIds.includes(SHOP_PANEL), `[prompt-action] 黑市面板应打开（panelIds=${market.panelIds.join("|")}）`).toBe(true);
      expect(before.inv.dp9_mk1, `[data-precondition] 领取前手枪应为 0（invSource=${before.invSource}）`).toBe(0);
      expect(before.inv.pistol_ammo_1, `[data-precondition] 领取前弹药应为 0（invSource=${before.invSource}）`).toBe(0);
      expect.soft([0, 1].includes(unlocked.pistol), `[product] 解锁后 pistol 应为 0（两步）或 1（一次点击完成）（pistol=${unlocked.pistol}）`).toBe(true);
      await expect.poll(async () => (await readPanelState(page)).pistol, { timeout: 5_000 }).toBe(1);
      expect(claimed.inv.dp9_mk1, `[product] 领取后手枪应为 1（invSource=${claimed.invSource}, ui=${JSON.stringify(claimed.uiCells.slice(0, 4))}）`).toBe(1);
      expect(claimed.inv.pistol_ammo_1, `[product] 领取后弹药应为 ${AMMO_COUNT}（invSource=${claimed.invSource}）`).toBe(AMMO_COUNT);
      expect(claimed.banners.length, `[product] 免费横幅应消失（banners=${JSON.stringify(claimed.banners)}）`).toBe(0);

      // 软：文本 / 表现
      // 文案类只记录（info）：文案改版不应导致用例失败；结构/状态/数量仍是硬断言
      const noteText = (name, ok, detail) => {
        testInfo.annotations.push({ type: "text-check", description: `${name}: ${ok ? "ok" : "miss"} | ${detail}` });
      };
      noteText("解锁 toast", unlocked.toasts.some((t) => t.includes("已解锁 USP Mk1 供货权")), unlocked.toasts.join("|"));
      if (unlocked.pistol === 0) {
        noteText("第二步横幅", unlocked.banners.some((b) => b.text.includes("第二步")), JSON.stringify(unlocked.banners));
      }
      noteText("领取 toast", claimed.toasts.some((t) => t.includes("已领取起步手枪和 28 发弹药")), claimed.toasts.join("|"));
      noteText("dp9_mk1 脚注", Boolean(dp9Card) && dp9Card.foot === "$280", JSON.stringify(dp9Card));
      noteText("dp9_mk1 免费态", Boolean(dp9Card) && !dp9Card.cls.includes("is-free"), dp9Card?.cls ?? "");
    });

    let restored = null;
    await test.step("UI 状态回退（关闭黑市面板）", async () => {
      // 面板未关闭会污染后续脚本：有面板才按 ESC；若出现暂停层再兜底一次
      let state = await readPanelState(page);
      if (state.panelIds.length > 0 || state.pausePanels > 0) {
        await page.keyboard.press("Escape");
        await page.waitForTimeout(700);
        state = await readPanelState(page);
      }
      if (state.panels.some((p) => p.includes("tone-system")) || state.pausePanels > 0) {
        await page.keyboard.press("Escape");
        await page.waitForTimeout(700);
        state = await readPanelState(page);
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
