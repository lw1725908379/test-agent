/**
 * ROW-025 口袋拖入与右键退回数量一致（原子）→ 场景就绪/前置校验 → 环境预检 → Tab 开背包并快照 → 拖 1 件止痛片进口袋 → 口袋右键菜单 → 点「放回背包」退回 → 关背包回场景 → 口袋往返/守恒校验
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次执行；起点为已装备腰包 belt_4（提供口袋槽 data-gear 5..8）且背包有 painkiller（止痛片），缺前置时按产品 GM/产品命令自主构造（见 S0）；
 *   - 口袋与背包共用同一份 PlayerState.inv：拖入只改装备槽视图、不改服务端物品总数，用 invCounts.painkiller 前后一致做守恒硬断言；
 *   - 口袋落点不假设在 p0：目标取第一个空口袋（无空位取 pockets[0]），计数扫描全部口袋槽（gear >= GEAR.pocket0=5 且 dragStack.id==="painkiller"）；
 *   - 拖拽源先用产品 invSlots 索引定位 slot，再回退 aria-label 前缀「止痛片」；
 *   - 右键菜单读取与点选收敛到 bag-ui.mjs slotMenuItems + [data-rn-component="context-menu"] [role="menuitem"]（旧 .slot-menu 兜底）；点选文本优先匹配「放回背包」且非 disabled，fallback 第一个非 disabled 项；
 *   - 状态统一走 readBagState + assertBagStateShape；硬断言只读产品/槽位状态（bagWindow、panelIds、belt filled、口袋进/出计数、invCounts 守恒、panels）；菜单文案、点击项文案、背包 UI 计数只记 info（text-check annotation）；
 *   - RN_DEBUG=1 为 debug-weak：跳过腰包 / painkiller 前置，仅校验背包打开、口袋往返交互与关包后 panels 为空；
 *   - 截图用 page.screenshot 直接落盘、步骤快照挂 steps 附件（按当前实现如实记录，未写 result.json / 未做 >1KB 校验）。
 *
 * 业务流（单 test，一次前置）：
 *
 * S0 场景就绪与前置校验
 *   前置：test 开始即读 before=readBagState(page) 并跑 assertBagStateShape(before, expect, "before")，截 start.png
 *   动作：waitSceneReady(page,{locId:"motel",testInfo})（稳定 1200ms 轮询，带 pending 心跳续租）；DEBUG 时停在前置校验；否则 ensurePocketPreconditions 用 GM 发放/签收 belt_4+painkiller、产品命令 player.moveEquipment 装备腰包，重读 before 并复核场景就绪
 *   断言：ready.ready 为 false → data-precondition skip（带 reasons）；GM 构造 / 装备 / 构造后场景失败 → [setup] 真实失败（不 skip）
 *   证据：start.png（步骤执行前落盘）
 *   结果：确认 motel 场景就绪、已装备腰包、背包有止痛片
 *
 * S1 环境预检
 *   前置：S0 通过
 *   动作：closeIntro(page)（clearOcclusion allowPromptMenu + 最多 3 次按 E 关 .dialog-shell）→ ensureInput(page,{timeoutMs:3_000})
 *   断言：ensureInput !ok → data-precondition skip（带 reason ?? overlay.state）
 *   证据：无独立截图（结果进 steps 附件）
 *   结果：输入可用、无遮挡
 *
 * S2 Tab 打开背包并快照
 *   前置：S1 完成
 *   动作：openBag(page)（press Tab → 等 [data-rn-component="bag-window-view"]（PC）/ .iw.iw-bag（旧） visible timeout 8000ms → wait 400ms）→ bagOpen=readBagState(page) → assertBagStateShape(bagOpen, expect, "bagOpen")；截 bag-open.png
 *   断言：形状自检立即校验；背包是否打开在 S7 硬断言
 *   证据：bag-open.png
 *   结果：背包窗口打开，获得 bagOpen 快照
 *
 * S3 拖 1 件消耗品进口袋（目标=第一个空口袋，断言扫描全部口袋）
 *   前置：bagOpen.gear 中 gear>=GEAR.pocket0(5) 的口袋槽非空（否则 data-precondition skip：未装备腰包）；能定位可拖 painkiller 格（bySlot：before.invSlots 中 id==="painkiller" 的 index 对应 bagOpen.bagCells 非空格；byLabel：bagCells 中 label 前缀「止痛片」且非空；都无 → data-precondition skip）
 *   动作：targetGear = 第一个 empty 的口袋 gear，否则 pockets[0].gear → dragCellToGear(page, cell.slot, String(targetGear))（原生 HTML5 DnD，dragTo timeout 10s + wait 900ms）→ expect.poll 扫描 readBagState(page).gear 中 dragStack.id==="painkiller" 的口袋数 === 1（timeout 5s, intervals [300,600,1000]）→ afterIn=readBagState(page)；截 pocket-in.png
 *   断言：poll 到口袋恰有 1 件 painkiller（超时则失败）；最终断言在 S7
 *   证据：pocket-in.png
 *   结果：1 件止痛片从背包格移入某个口袋槽（不假设是 p0）
 *
 * S4 口袋右键菜单
 *   前置：S3 完成（afterIn 中有 dragStack 含 painkiller 的口袋项）
 *   动作：取 pocketGear（gear>=5 且 dragStack.id==="painkiller"），gearIndex=pocketGear?.gear ?? 5 → 对 [data-rn-gear-cell][data-gear="${gearIndex}"]（旧 .bm-eq 兜底）右键 click({button:"right"}) → wait 600ms → menu=slotMenuItems(page)（读 [data-rn-component="context-menu"] [role=menuitem] 的 label/disabled/title）；截 pocket-menu.png
 *   断言：菜单可点项数量在 S7 硬断言（≥1）
 *   证据：pocket-menu.png
 *   结果：得到口袋右键菜单项快照
 *
 * S5 点「放回背包」退回（文本优先，fallback 第一个可点项）
 *   前置：menu 已读取；存在非 disabled 菜单项（否则 throw [ui] 右键菜单没有可点项）
 *   动作：byText = label 含「放回背包」且非 disabled 的索引；fallback = 第一个非 disabled 索引；idx=byText>=0?byText:fallback；menuClicked=items[idx].label → clickSlotMenuItem(page, menuClicked)（role=menuitem+name，旧 .slot-menu 兜底）→ expect.poll 扫描 readBagState(page).gear 中 painkiller 口袋数 === 0（timeout 5s, intervals [300,600,1000]）→ afterOut=readBagState(page)；截 pocket-out.png
 *   断言：poll 到口袋不再有 painkiller；最终断言在 S7
 *   证据：pocket-out.png
 *   结果：止痛片退回背包，口袋清空
 *
 * S6 关背包回场景
 *   前置：S5 完成
 *   动作：closeBag(page)（press Tab + wait 600ms）→ closed=readBagState(page)；截 bag-closed.png；attach steps JSON（mode/before/bagOpen/afterIn/menu/menuClicked/afterOut/closed）
 *   断言：关包后 panels 为空在 S7 断言
 *   证据：bag-closed.png
 *   结果：背包关闭回到场景
 *
 * S7 口袋往返校验
 *   前置：所有快照已读取，steps 附件已挂
 *   动作：计算 belt（bagOpen.gear 中 gear===4）、inCount/outCount（口袋扫描）、invBefore/invAfter（before.invCounts / afterOut.invCounts 的 painkiller）、bagBefore/bagAfterIn/bagAfterOut（按「止痛片」前缀统计 bagCells）、pocketBefore
 *   断言：① 硬：bagOpen.bagWindow===true（A0）；bagOpen.panelIds 含 "inventory"（A1）；belt 存在且 cls 符合 /filled/（A2）；inCount===1（A3）；menu 中非 disabled 项数量 >= 1（A4，gte 1）；outCount===0（A5）；afterOut.invCounts.painkiller === before.invCounts.painkiller（A7，同一份 inv 守恒）；closed.panels.length===0（A6）
 *        ② info（text-check annotation，不判失败）：背包标题含「背包」（A8）、菜单存在「放回背包」非禁用项（A9）、实际点击项含「放回背包」（A13）、拖入后背包计数 -1（A10）、退回后背包计数恢复（A11）、背包+口袋合计守恒（A12）
 *        ③ DEBUG 模式走弱校验：背包打开 + 关包后 panels 为空
 *   证据：bag-open.png、pocket-in.png、pocket-menu.png、pocket-out.png、bag-closed.png
 *   结果：口袋往返一轮后 painkiller 总数不变、全部回到背包、无面板残留
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；均为整链 skip）：
 *   - input：waitSceneReady !ready（loading/server/player/canvas/loc 未就绪，assert.json 将本条记为 kind=input）；ensureInput !ok（overlay/loading/焦点，timeoutMs 3000）
 *   - state：S3 中口袋槽为空（gear>=5 的 gear 项不存在，代码 skip data-precondition，assert.json 未单列本条）；DEBUG=1 时跳过前置构造
 *   - inventory：S3 中背包找不到可拖的 painkiller 格（bySlot/byLabel 均为空，代码 skip data-precondition）
 *   - 原 equipBelt / painkiller 行级 data-precondition skip 已按产品源码改为 GM 前置构造（assert.json skipPolicy）：game/src/backend/remote/gm.ts:348-356、game/src/ui/panels/bagDrag.ts:264-269、game/src/core/systems/player.ts:502-533；afterEach 按增量恢复基线
 *   - scene：assert.json 无 scene kind 条目（场景就绪失败走 waitSceneReady !ready）
 *   - 失败非 skip：右键菜单无非 disabled 项 → throw [ui]；拖入/退回 expect.poll 5s 超时失败
 *
 * 资源预算：无一次性资源消耗、无 registryKey / markConsumed；动作只挪动物品槽位并退回背包，painkiller 总数不变；本轮 GM 发放/装备在 afterEach 按增量恢复账号基线。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   start.png、bag-open.png、pocket-in.png、pocket-menu.png、pocket-out.png、bag-closed.png
 *
 * 断言顺序：S0 前置 skip → S1 输入门禁 → S2 开包快照 + 形状自检 → S3 拖入口袋（poll 5s）→ S4 右键菜单快照 → S5 点击退回（poll 5s）→ S6 关包 → attach steps → S7 统一硬断言（背包窗体/面板 id → 腰包 filled → 口袋进 1 件 → 菜单可点 → 退回 0 件 → inv 守恒 → 关包 panels 0）→ 文案与 UI 计数 info。
 * 预期耗时：约 1–2 分钟（waitSceneReady 轮询 + openBag 8s 上限 + 拖拽 10s 上限与 0.9s settle + 固定等待 0.4/0.6/0.6s + 两段 5s poll 上限；playwright.config 全局单用例 timeout 300s，spec 未单独 test.setTimeout）。
 */

import { test, expect } from "../fixtures.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { GEAR, clickSlotMenuItem, closeBag, dragCellToGear, openBag, slotMenuItems } from "../../tools/recorder/lumine2/bag-ui.mjs";
import { assertBagStateShape, readBagState } from "../flows/bag-state.mjs";
import { waitSceneReady } from "../flows/start.mjs";
import { gmGiveItemsWithClaim, gmRemoveItem } from "../flows/gm.mjs";

// ROW-025：口袋拖入与右键退回，数量一致（原子）。
// 起点 = 已装备腰包（belt_4）+ 背包内有消耗品（painkiller）；口袋与背包共用同一份 PlayerState.inv。
const ITEM_ID = "painkiller";
const ITEM_LABEL = "止痛片";
const BELT_ID = "belt_4";
const DEBUG = process.env.RN_DEBUG === "1";

test.describe.configure({ retries: 0 });

const parseDragStack = (raw) => {
  try { return raw ? JSON.parse(raw) : null; } catch { return null; }
};
const countBagItem = (cells, label) => (cells || [])
  .filter((c) => c.label.startsWith(label))
  .reduce((n, c) => n + (/^\d+$/.test(c.count) ? Number(c.count) : 1), 0);
const countPocketItem = (gear, id) => (gear || [])
  .filter((g) => g.gear >= Number(GEAR.pocket0) && parseDragStack(g.dragStack)?.id === id).length;

/** 本轮发放/装备记录：afterEach 按增量恢复账号基线（GM 只做 setup）。 */
let provisioned = { belt: false, med: false, equipped: false };

/**
 * 自主构造 ROW-025 起点：账号无 belt_4 / painkiller 时按产品 economy.gm.apply 发放并签收
 * （game/src/backend/remote/gm.ts:348-356、test/flows/gm.mjs#gmGiveItemsWithClaim），
 * 再用产品命令 player.moveEquipment(slot:"belt",equip:true) 装备腰包
 * （game/src/ui/panels/bagDrag.ts:264-269、game/src/core/systems/player.ts:502-533）。
 * 口袋往返/守恒硬断言口径不变；构造失败按真实失败抛出，不用 data-precondition skip。
 */
async function ensurePocketPreconditions(page, testInfo) {
  let state = await readBagState(page);
  const missing = [];
  if (state.equipBelt?.id !== BELT_ID && !(state.invSlots || []).some((s) => s.id === BELT_ID)) missing.push(BELT_ID);
  if ((state.invCounts[ITEM_ID] ?? 0) < 1) missing.push(ITEM_ID);
  provisioned = { belt: missing.includes(BELT_ID), med: missing.includes(ITEM_ID), equipped: false };
  if (missing.length) {
    const give = await gmGiveItemsWithClaim(page, missing, { countEach: 1 })
      .catch((err) => ({ ok: false, reason: String(err?.message ?? err) }));
    if (!give?.ok) throw new Error(`[setup] GM 发放腰包/止痛片失败（${give?.reason ?? give?.phase ?? "unknown"}）`);
    testInfo.annotations.push({ type: "text-check", description: `前置构造: ${missing.join("+")} GM 发放与签收（phase=${give.phase}）` });
    state = await readBagState(page);
  }
  if (state.equipBelt?.id !== BELT_ID) {
    const beltSlot = (state.invSlots || []).find((s) => s.id === BELT_ID)?.index;
    if (beltSlot == null) throw new Error(`[setup] ${BELT_ID} 发放后背包仍无腰带（invSlots=${JSON.stringify(state.invSlots)}）`);
    const moved = await page.evaluate((index) => {
      const g = window.__game;
      const stack = g?.p?.inv?.slots?.[index];
      if (!stack) return { ok: false, reason: "no-stack" };
      try {
        const err = g.act("player.moveEquipment", { slot: "belt", index, equip: true, expected: { ...stack, n: Number(stack.n ?? 1) } });
        return err == null ? { ok: true } : { ok: false, reason: String(err) };
      } catch (err) { return { ok: false, reason: String(err?.message ?? err) }; }
    }, beltSlot).catch((err) => ({ ok: false, reason: String(err?.message ?? err) }));
    if (!moved.ok) throw new Error(`[setup] 产品命令装备腰包失败（${moved.reason}）`);
    provisioned.equipped = true;
    for (let i = 0; i < 20 && state.equipBelt?.id !== BELT_ID; i += 1) {
      await page.waitForTimeout(200);
      state = await readBagState(page);
    }
    if (state.equipBelt?.id !== BELT_ID) throw new Error(`[setup] 腰包未装备成功（equipBelt=${JSON.stringify(state.equipBelt)}）`);
    testInfo.annotations.push({ type: "text-check", description: "前置构造: 产品命令 player.moveEquipment 装备 belt_4" });
  }
  if ((state.invCounts[ITEM_ID] ?? 0) < 1) throw new Error(`[setup] 前置构造后仍无 ${ITEM_ID}（invCounts=${JSON.stringify(state.invCounts)}）`);
  return state;
}

/** afterEach 恢复：卸下本轮装备的腰包并回收本轮发放的 belt_4 / painkiller（best-effort，不改判据）。 */
async function restorePocketPreconditions(page, grant) {
  if (grant.equipped) {
    await openBag(page).catch(() => null);
    const cells = await readBagState(page).then((s) => s.bagCells || []).catch(() => []);
    const free = cells.find((c) => c.empty && Number.isInteger(c.slot));
    if (free) {
      await page.evaluate(({ index }) => {
        const g = window.__game;
        const belt = g?.p?.equip?.belt;
        if (!belt) return;
        try { g.act("player.moveEquipment", { slot: "belt", index, equip: false, expected: { ...belt, n: Number(belt.n ?? 1) } }); } catch {}
      }, { index: free.slot }).catch(() => null);
      await page.waitForTimeout(400);
    }
    await closeBag(page).catch(() => null);
  }
  if (grant.belt) await gmRemoveItem(page, { itemId: BELT_ID, count: 1 }, { retries: 1 }).catch(() => null);
  if (grant.med) await gmRemoveItem(page, { itemId: ITEM_ID, count: 1 }, { retries: 1 }).catch(() => null);
}

test.describe("ROW-025 口袋拖入与右键退回数量一致", () => {
  test.afterEach(async ({ game }) => {
    const grant = provisioned;
    provisioned = { belt: false, med: false, equipped: false };
    if (!grant.belt && !grant.med && !grant.equipped) return;
    await restorePocketPreconditions(game.page, grant).catch(() => null);
  });

  test("Tab 开背包 → 拖 1 件进口袋 → 右键放回背包 → 合计一致", async ({ game }, testInfo) => {
    const { page } = game;
    let before = await readBagState(page);
    assertBagStateShape(before, expect, "before");
    await page.screenshot({ path: testInfo.outputPath("start.png") }).catch(() => {});

    await test.step("场景就绪与前置校验", async () => {
      const ready = await waitSceneReady(page, { locId: "motel", testInfo });
      if (!ready.ready) {
        throw new Error( `data-precondition: 场景未就绪（${(ready.reasons || []).join(",")}）`);
      }
      if (DEBUG) return;
      before = await ensurePocketPreconditions(page, testInfo);
      assertBagStateShape(before, expect, "before");
      const settled = await waitSceneReady(page, { locId: "motel", testInfo });
      if (!settled.ready) {
        throw new Error(`[setup] 前置构造后场景未就绪（${(settled.reasons || []).join(",")}）`);
      }
      before = await readBagState(page);
    });

    await test.step("环境预检", async () => {
      await closeIntro(page);
      const ub = await ensureInput(page, { timeoutMs: 3_000 });
      if (!ub.ok) {
        throw new Error( `data-precondition: 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
      }
    });

    let bagOpen = null;
    await test.step("Tab 打开背包并快照", async () => {
      await openBag(page);
      bagOpen = await readBagState(page);
      assertBagStateShape(bagOpen, expect, "bagOpen");
      await page.screenshot({ path: testInfo.outputPath("bag-open.png") }).catch(() => {});
    });

    let afterIn = null;
    await test.step("拖 1 件消耗品进口袋（目标=第一个空口袋，断言扫描全部口袋）", async () => {
      // 交互前提（debug 也校验）：口袋槽必须存在（需已装备腰包）
      const pockets = (bagOpen.gear || []).filter((g) => g.gear >= Number(GEAR.pocket0));
      if (pockets.length === 0) {
        throw new Error( `data-precondition: 口袋槽不存在（未装备腰包，gear=${JSON.stringify((bagOpen.gear || []).map((g) => g.gear))}）`);
      }
      const targetGear = pockets.find((g) => g.empty)?.gear ?? pockets[0].gear;

      // 拖拽源：优先产品 invSlots 索引，其次文案；必须是 filled 格
      const slotIndex = (before.invSlots || []).find((s) => s.id === ITEM_ID)?.index;
      const bySlot = (bagOpen.bagCells || []).find((c) => c.slot === slotIndex && !c.empty);
      const byLabel = (bagOpen.bagCells || []).find((c) => c.label.startsWith(ITEM_LABEL) && !c.empty);
      const cell = bySlot ?? byLabel;
      if (!cell) {
        throw new Error( `data-precondition: 背包里找不到可拖的 ${ITEM_ID}（slotIndex=${slotIndex}, cells=${JSON.stringify((bagOpen.bagCells || []).slice(0, 8))}）`);
      }
      await dragCellToGear(page, cell.slot, String(targetGear));
      await expect.poll(
        async () => countPocketItem((await readBagState(page)).gear, ITEM_ID),
        { timeout: 5_000, intervals: [300, 600, 1_000] },
      ).toBe(1);
      afterIn = await readBagState(page);
      await page.screenshot({ path: testInfo.outputPath("pocket-in.png") }).catch(() => {});
    });

    let menu = null;
    let menuClicked = null;
    await test.step("口袋右键菜单", async () => {
      const pocketGear = (afterIn.gear || []).find((g) => g.gear >= Number(GEAR.pocket0) && parseDragStack(g.dragStack)?.id === ITEM_ID);
      const gearIndex = pocketGear?.gear ?? Number(GEAR.pocket0);
      await page.locator(`[data-rn-gear-cell][data-gear="${gearIndex}"], .bm-eq[data-gear="${gearIndex}"]`).first().click({ button: "right" });
      await page.waitForTimeout(600);
      menu = await slotMenuItems(page);
      await page.screenshot({ path: testInfo.outputPath("pocket-menu.png") }).catch(() => {});
    });

    let afterOut = null;
    await test.step("点「放回背包」退回（文本优先，fallback 第一个可点项）", async () => {
      const items = menu || [];
      const byText = items.findIndex((m) => m.label.includes("放回背包") && !m.disabled);
      const fallback = items.findIndex((m) => !m.disabled);
      const idx = byText >= 0 ? byText : fallback;
      if (idx < 0) {
        throw new Error(`[ui] 右键菜单没有可点项（menu=${JSON.stringify(items)}）`);
      }
      menuClicked = items[idx].label;
      await clickSlotMenuItem(page, menuClicked);
      await expect.poll(
        async () => countPocketItem((await readBagState(page)).gear, ITEM_ID),
        { timeout: 5_000, intervals: [300, 600, 1_000] },
      ).toBe(0);
      afterOut = await readBagState(page);
      await page.screenshot({ path: testInfo.outputPath("pocket-out.png") }).catch(() => {});
    });

    let closed = null;
    await test.step("关背包回场景", async () => {
      await closeBag(page);
      closed = await readBagState(page);
      await page.screenshot({ path: testInfo.outputPath("bag-closed.png") }).catch(() => {});
    });

    await testInfo.attach("steps", {
      body: JSON.stringify({ mode: DEBUG ? "debug-weak" : "strict", before, bagOpen, afterIn, menu, menuClicked, afterOut, closed }, null, 2),
      contentType: "application/json",
    });

    await test.step("口袋往返校验", async () => {
      const belt = (bagOpen.gear || []).find((g) => g.gear === Number(GEAR.belt)) ?? null;
      const inCount = countPocketItem(afterIn.gear, ITEM_ID);
      const outCount = countPocketItem(afterOut.gear, ITEM_ID);
      const invBefore = before.invCounts[ITEM_ID] ?? 0;
      const invAfter = afterOut.invCounts[ITEM_ID] ?? 0;
      const bagBefore = countBagItem(bagOpen.bagCells, ITEM_LABEL);
      const bagAfterIn = countBagItem(afterIn.bagCells, ITEM_LABEL);
      const bagAfterOut = countBagItem(afterOut.bagCells, ITEM_LABEL);
      const pocketBefore = countPocketItem(bagOpen.gear, ITEM_ID);

      if (DEBUG) {
        expect(bagOpen.bagWindow, "调试：背包应打开").toBe(true);
        expect(closed.panels.length, `调试：关背包后应无面板（panels=${closed.panels.join("|")}）`).toBe(0);
        return;
      }

      // 硬：结构 / 稳定 id / 状态守恒（口袋扫描全部槽位，不假设落在 p0）
      expect(bagOpen.bagWindow, "[ui] 背包窗口应打开（rn-pc bag-window-view / .iw.iw-bag）").toBe(true);
      expect(bagOpen.panelIds.includes("inventory"), `[ui] 背包面板 id 应为 inventory（panelIds=${bagOpen.panelIds.join("|")}）`).toBe(true);
      expect(Boolean(belt) && belt.filled === true, `[data-precondition] 腰包槽应 filled（filled=${belt?.filled ?? null}, itemId=${belt?.itemId ?? null}）`).toBe(true);
      expect(inCount, `[product] 拖入后口袋应恰好 1 件 ${ITEM_ID}（inCount=${inCount}）`).toBe(1);
      expect((menu || []).filter((m) => !m.disabled).length, `[ui] 右键菜单应有可点项（menu=${JSON.stringify(menu)}）`).toBeGreaterThanOrEqual(1);
      expect(outCount, `[product] 退回后口袋不应有 ${ITEM_ID}（outCount=${outCount}）`).toBe(0);
      expect(invAfter === invBefore, `[product] 同一份 inv 应守恒（${ITEM_ID}: ${invBefore} -> ${invAfter}）`).toBe(true);
      expect(closed.panels.length, `[ui] 关背包后 panels 应为空（panels=${closed.panels.join("|")}）`).toBe(0);

      // info：文案 / UI 计数只记录，改版不影响结果
      const noteText = (name, ok, detail) => {
        testInfo.annotations.push({ type: "text-check", description: `${name}: ${ok ? "ok" : "miss"} | ${detail}` });
      };
      noteText("背包标题", bagOpen.bagTitle.includes("背包"), bagOpen.bagTitle);
      noteText("菜单「放回背包」", (menu || []).some((m) => m.label.includes("放回背包") && !m.disabled), JSON.stringify(menu));
      noteText("实际点击菜单项", String(menuClicked ?? "").includes("放回背包"), String(menuClicked ?? ""));
      noteText("拖入后背包计数 -1", bagAfterIn === bagBefore - 1, `bag ${bagBefore} -> ${bagAfterIn}`);
      noteText("退回后背包计数恢复", bagAfterOut === bagBefore, `bag ${bagBefore} -> ${bagAfterOut}`);
      noteText("背包+口袋合计守恒", bagAfterOut + outCount === bagBefore + pocketBefore, `total ${bagBefore + pocketBefore} -> ${bagAfterOut + outCount}`);
    });
  });
});
