/**
 * ROW-024 按 Tab 放入武器槽后可用（原子）→ 场景就绪/前置校验 → 环境预检 → Tab 开背包 → 拖 USP Mk1 到主武器槽（只拖一次）→ 关背包回场景 → 按 1 切主武器 → 装备/守恒/HUD 校验
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次执行；起点依赖 ROW-023 after 档（guideFlags.pistol=1、背包有 dp9_mk1 与 pistol_ammo_1、主武器槽未占用）；
 *   - 只拖一次，走原生 HTML5 DnD（bag-ui.mjs dragCellToGear：.bm-cell[data-slot] → .bm-eq[data-gear="0"]，dragTo timeout 10s + 900ms settle），不做重试；
 *   - 场景就绪用 waitSceneReady(page,{locId:"motel"})（产品 route/loading/server/player/canvas 判据）；输入门禁 closeIntro + ensureInput(timeoutMs 3000)；
 *   - 状态统一走 test/flows/bag-state.mjs readBagState + assertBagStateShape（在 panel-state 基础上追加 bagWindow/bagTitle/bagCells/gear/hud/equipPrimary/equipBelt/invSlots）；
 *   - 硬断言只读产品/UI 状态字段：bagWindow、panelIds、gear[0].cls/dragStack/count、equipPrimary.id、invCounts 差值、panels、hud.mag/hud.res；背包标题 / 背包内物品名 / HUD 名称 / HUD 选中态只记 info（text-check annotation）；
 *   - 库存守恒：before.invCounts[dp9_mk1] - afterDrag.invCounts[dp9_mk1] === 1（物品从背包移入主武器槽，总数不增不减）；
 *   - RN_DEBUG=1 为 debug-weak：跳过 pistol / 背包 / 主武器槽前置，仅校验背包打开与关包后 panels 为空；
 *   - 截图用 page.screenshot 直接落盘、步骤快照挂 steps 附件（按当前实现如实记录，未写 result.json / 未做 >1KB 校验）。
 *
 * 业务流（单 test，一次前置）：
 *
 * S0 场景就绪与前置校验
 *   前置：test 开始即读 before=readBagState(page) 并跑 assertBagStateShape(before, expect, "before")，截 start.png
 *   动作：waitSceneReady(page,{locId:"motel",testInfo})（稳定 1200ms 轮询，带 pending 心跳续租）；DEBUG 时停在前置校验；否则校验 before.pistol===1、invCounts.dp9_mk1>=1、invCounts.pistol_ammo_1>=1、gear 中 gear===0 的 primary 未占用（!primary.empty && primary.dragStack 判已占用）
 *   断言：ready.ready 为 false → data-precondition skip（带 reasons）；pistol / invCounts / gear 不满足 → data-precondition skip（带实际值）
 *   证据：start.png（步骤执行前落盘）
 *   结果：确认 motel 场景就绪且账号为 ROW-023 after 基线
 *
 * S1 环境预检
 *   前置：S0 通过
 *   动作：closeIntro(page)（clearOcclusion allowPromptMenu + 最多 3 次按 E 关 .dialog-shell）→ ensureInput(page,{timeoutMs:3_000})
 *   断言：ensureInput !ok → data-precondition skip（带 reason ?? overlay.state）
 *   证据：无独立截图（结果进 steps 附件）
 *   结果：输入可用、无遮挡
 *
 * S2 Tab 打开背包
 *   前置：S1 完成
 *   动作：openBag(page)（press Tab → 等 .iw.iw-bag visible timeout 8000ms → wait 400ms）→ bagOpen=readBagState(page) → assertBagStateShape(bagOpen, expect, "bagOpen")；截 bag-open.png
 *   断言：形状自检立即校验；背包是否打开在 S6 硬断言
 *   证据：bag-open.png
 *   结果：背包窗口打开，获得 bagOpen 快照（含 bagCells / gear）
 *
 * S3 拖 USP Mk1 到主武器槽（只拖一次）
 *   前置：bagOpen.bagCells 中存在 aria-label 前缀 "USP Mk1" 的格；否则 throw [data-precondition]
 *   动作：dragCellToGear(page, cell.slot, GEAR.primary="0")（原生 HTML5 DnD，dragTo timeout 10s + wait 900ms）→ afterDrag=readBagState(page)；截 weapon-slot.png
 *   断言：装备结果在 S6 统一断言
 *   证据：weapon-slot.png
 *   结果：dp9_mk1 进入主武器槽（只拖一次，不重试）
 *
 * S4 关背包回场景
 *   前置：S3 完成
 *   动作：closeBag(page)（press Tab + wait 600ms）→ closed=readBagState(page)；截 bag-closed.png
 *   断言：关包后 panels 为空在 S6 断言
 *   证据：bag-closed.png
 *   结果：背包关闭回到场景
 *
 * S5 按 1 切主武器
 *   前置：S4 完成
 *   动作：press "Digit1" → wait 1000ms → hudState=readBagState(page)（hud 取自 .qs.wpn 的 name/mag/res/cls）；attach steps JSON（mode/before/bagOpen/afterDrag/closed/hudState）
 *   断言：HUD 弹匣 / 备弹在 S6 断言
 *   证据：hud-weapon1.png
 *   结果：主手切到 USP Mk1，获得 HUD 快照
 *
 * S6 装备与可用性校验
 *   前置：所有快照已读取，steps 附件已挂
 *   动作：primary=afterDrag.gear 中 gear===0 的项；drag=JSON.parse(primary?.dragStack ?? "")；hud=hudState.hud
 *   断言：① 硬：bagOpen.bagWindow===true（A0）；bagOpen.panelIds 含 "inventory"（A12）；primary.cls 符合 /filled/（A2）；drag.id==="dp9_mk1"（A3）；drag.ammo===14（A13）；primary.count==="14"（A4）；before.invCounts[dp9_mk1] - afterDrag.invCounts[dp9_mk1] === 1（A5，守恒）；afterDrag.equipPrimary.id==="dp9_mk1"（A11）；closed.panels.length===0（A6）；hud.mag==="14"（A7）；Number(hud.res ?? -1) === before.invCounts.pistol_ammo_1（A8，HUD 备弹等于背包弹药数）
 *        ② info（text-check annotation，不判失败）：背包标题含「背包」（A9）、背包内存在「USP Mk1」格（A1）、HUD 名称含 "USP Mk1"（A10）、HUD 选中态 cls 含 "sel"（A14）
 *        ③ DEBUG 模式走弱校验：背包打开 + 关包后 panels 为空
 *   证据：bag-open.png、weapon-slot.png、bag-closed.png、hud-weapon1.png
 *   结果：主武器槽 filled、弹匣 14 / 备弹=背包弹药数、背包手枪 -1（守恒）、HUD 显示 USP Mk1
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；均为整链 skip）：
 *   - input：waitSceneReady !ready（loading/server/player/canvas/loc 未就绪，assert.json 将本条记为 kind=input）；ensureInput !ok（overlay/loading/焦点，timeoutMs 3000）
 *   - state：guideFlags.pistol !== 1（应为 1，需先完成 ROW-023）；主武器槽已占用（gear===0 的 primary 非空且 !empty 且有 dragStack）；DEBUG=1 时跳过这两项
 *   - inventory：before.invCounts.dp9_mk1 < 1（背包没有可拖的手枪；已装备需先卸下）；before.invCounts.pistol_ammo_1 < 1（无手枪弹药，代码 skip，assert.json skip 列表未单列本条）；另：S3 开包后 bagCells 找不到前缀 "USP Mk1" 的格 → throw [data-precondition]（失败而非 skip）
 *   - scene：assert.json 无 scene kind 条目（场景就绪失败走 waitSceneReady !ready）
 *   - 说明：S6 各硬断言失败属产品/交互失败；拖拽未生效不重试（按当前代码只拖一次）
 *
 * 资源预算：无一次性资源消耗、无 registryKey / markConsumed；执行后账号状态变为「主武器槽已装备 dp9_mk1（弹匣 14）、背包 dp9_mk1 减少 1、备弹 28」，不回退，由产品持久化承接后续用例。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   start.png、bag-open.png、weapon-slot.png、bag-closed.png、hud-weapon1.png
 *
 * 断言顺序：S0 前置 skip → S1 输入门禁 → S2 开包快照 + 形状自检 → S3 拖拽（只拖一次）→ S4 关包 → S5 按 1 切枪 → attach steps → S6 统一硬断言（背包窗体/面板 id → 主武器槽 filled/id/ammo/count → 背包守恒 → equipPrimary → 面板关闭 → HUD 弹匣/备弹）→ 文案 info 记 annotation。
 * 预期耗时：约 1–2 分钟（waitSceneReady 轮询 + openBag 8s 上限 + 拖拽 10s 上限与 0.9s settle + 固定等待 0.4/0.6/1.0s；playwright.config 全局单用例 timeout 300s，spec 未单独 test.setTimeout）。
 */

import { test, expect } from "../fixtures.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { GEAR, closeBag, dragCellToGear, openBag } from "../../tools/recorder/lumine2/bag-ui.mjs";
import { assertBagStateShape, readBagState } from "../flows/bag-state.mjs";
import { waitSceneReady } from "../flows/start.mjs";

// ROW-024：按 Tab 把 USP Mk1 放进主武器槽后可用（原子）。
// 起点 = ROW-023 after 档（手枪 + 28 发弹药在背包、未装备）；只拖一次，走原生 HTML5 DnD。
const PISTOL_ID = "dp9_mk1"; // guide.ts:116 STARTER_PISTOL.id
const AMMO_ID = "pistol_ammo_1";
const AMMO_COUNT = 28;
const MAG = "14";
const DEBUG = process.env.RN_DEBUG === "1";

test.describe.configure({ retries: 0 });

const parseDragStack = (raw) => {
  try { return raw ? JSON.parse(raw) : null; } catch { return null; }
};

test.describe("ROW-024 按 Tab 放入武器槽后可用", () => {
  test("Tab 开背包 → 拖 USP Mk1 到主武器槽 → 关背包 → 按 1 可用", async ({ game }, testInfo) => {
    const { page } = game;
    const before = await readBagState(page);
    assertBagStateShape(before, expect, "before");
    await page.screenshot({ path: testInfo.outputPath("start.png") }).catch(() => {});

    await test.step("场景就绪与前置校验", async () => {
      const ready = await waitSceneReady(page, { locId: "motel", testInfo });
      if (!ready.ready) {
        throw new Error( `data-precondition: 场景未就绪（${(ready.reasons || []).join(",")}）`);
      }
      if (DEBUG) return;
      if (before.pistol !== 1) {
        throw new Error( `data-precondition: pistol=${before.pistol}（应为 1，需先完成 ROW-023）`);
      }
      if ((before.invCounts[PISTOL_ID] ?? 0) < 1) {
        throw new Error( `data-precondition: 背包没有可拖的手枪（inv=${before.invCounts[PISTOL_ID] ?? 0}；若已装备请先卸下）`);
      }
      if ((before.invCounts[AMMO_ID] ?? 0) < 1) {
        throw new Error( `data-precondition: 没有手枪弹药（inv=${before.invCounts[AMMO_ID] ?? 0}）`);
      }
      const primary = (before.gear || []).find((g) => g.gear === 0);
      if (primary && !primary.empty && primary.dragStack) {
        throw new Error( "data-precondition: 主武器槽已占用（应为未装备）");
      }
    });

    await test.step("环境预检", async () => {
      await closeIntro(page);
      const ub = await ensureInput(page, { timeoutMs: 3_000 });
      if (!ub.ok) {
        throw new Error( `data-precondition: 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
      }
    });

    let bagOpen = null;
    await test.step("Tab 打开背包", async () => {
      await openBag(page);
      bagOpen = await readBagState(page);
      assertBagStateShape(bagOpen, expect, "bagOpen");
      await page.screenshot({ path: testInfo.outputPath("bag-open.png") }).catch(() => {});
    });

    let afterDrag = null;
    await test.step("拖 USP Mk1 到主武器槽（只拖一次）", async () => {
      const cell = (bagOpen.bagCells || []).find((c) => c.label.startsWith("USP Mk1"));
      if (!cell) {
        throw new Error(`[data-precondition] 背包里没有 USP Mk1（cells=${JSON.stringify((bagOpen.bagCells || []).slice(0, 6))}）`);
      }
      await dragCellToGear(page, cell.slot, GEAR.primary);
      afterDrag = await readBagState(page);
      await page.screenshot({ path: testInfo.outputPath("weapon-slot.png") }).catch(() => {});
    });

    let closed = null;
    await test.step("关背包回场景", async () => {
      await closeBag(page);
      closed = await readBagState(page);
      await page.screenshot({ path: testInfo.outputPath("bag-closed.png") }).catch(() => {});
    });

    let hudState = null;
    await test.step("按 1 切主武器", async () => {
      await page.keyboard.press("Digit1");
      await page.waitForTimeout(1_000);
      hudState = await readBagState(page);
      await page.screenshot({ path: testInfo.outputPath("hud-weapon1.png") }).catch(() => {});
    });

    await testInfo.attach("steps", {
      body: JSON.stringify({ mode: DEBUG ? "debug-weak" : "strict", before, bagOpen, afterDrag, closed, hudState }, null, 2),
      contentType: "application/json",
    });

    await test.step("装备与可用性校验", async () => {
      const primary = (afterDrag.gear || []).find((g) => g.gear === 0) ?? null;
      const drag = parseDragStack(primary?.dragStack ?? "");
      const hud = hudState.hud ?? null;

      if (DEBUG) {
        expect(bagOpen.bagWindow, "调试：背包应打开").toBe(true);
        expect(closed.panels.length, `调试：关背包后应无面板（panels=${closed.panels.join("|")}）`).toBe(0);
        return;
      }

      // 硬：结构 / 状态机 / 数值
      expect(bagOpen.bagWindow, "[ui] 背包窗口应打开（.iw.iw-bag）").toBe(true);
      expect(bagOpen.panelIds.includes("inventory"), `[ui] 背包面板 id 应为 inventory（panelIds=${bagOpen.panelIds.join("|")}）`).toBe(true);
      expect(Boolean(primary) && /filled/.test(primary.cls), `[product] 主武器槽应 filled（cls=${primary?.cls ?? ""}）`).toBe(true);
      expect(Boolean(drag) && drag.id === PISTOL_ID, `[product] 主武器槽 dragStack 应为 ${PISTOL_ID}（dragStack=${primary?.dragStack ?? ""}）`).toBe(true);
      expect(Boolean(drag) && drag.ammo === 14, `[product] dragStack.ammo 应为 14（dragStack=${primary?.dragStack ?? ""}）`).toBe(true);
      expect(primary?.count === MAG, `[product] 主武器槽弹匣应为 ${MAG}（count=${primary?.count ?? ""}）`).toBe(true);
      expect((before.invCounts[PISTOL_ID] ?? 0) - (afterDrag.invCounts[PISTOL_ID] ?? 0), `[product] 装备后背包手枪应减少 1（${before.invCounts[PISTOL_ID] ?? 0} -> ${afterDrag.invCounts[PISTOL_ID] ?? 0}）`).toBe(1);
      expect(afterDrag.equipPrimary?.id === PISTOL_ID, `[product] equip.primary 应为 ${PISTOL_ID}（equipPrimary=${JSON.stringify(afterDrag.equipPrimary)}）`).toBe(true);
      expect(closed.panels.length, `[ui] 关背包后 panels 应为空（panels=${closed.panels.join("|")}）`).toBe(0);
      expect(hud?.mag === MAG, `[product] HUD 弹匣应为 ${MAG}（hud=${JSON.stringify(hud)}）`).toBe(true);
      expect(Number(hud?.res ?? -1) === (before.invCounts[AMMO_ID] ?? 0), `[product] HUD 备弹应等于背包弹药数（hud=${hud?.res}, inv=${before.invCounts[AMMO_ID] ?? 0}）`).toBe(true);

      // info：文案类只记录，文案改版不应导致失败
      const noteText = (name, ok, detail) => {
        testInfo.annotations.push({ type: "text-check", description: `${name}: ${ok ? "ok" : "miss"} | ${detail}` });
      };
      noteText("背包标题", bagOpen.bagTitle.includes("背包"), bagOpen.bagTitle);
      noteText("背包内手枪", (bagOpen.bagCells || []).some((c) => c.label.startsWith("USP Mk1")), JSON.stringify((bagOpen.bagCells || []).slice(0, 6)));
      noteText("HUD 名称", (hud?.name ?? "").includes("USP Mk1"), hud?.name ?? "");
      noteText("HUD 选中态", (hud?.cls ?? "").includes("sel"), hud?.cls ?? "");
    });
  });
});
