/**
 * ROW-030 提车终端租免费本天思域 EK（原子 A）→ 起点/前置校验 → 环境预检 → 公用 TP 组件定位终端可交互站位 → 确认交互对象有效 → 等「停车终端」菜单 → 选中「租车」按 E 确认 → 租车结果（车辆/车库/距离/任务子目标）校验
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次执行；GM 只做 setup（findStandFor 运行时读终端坐标 + 产品高度解析链，零硬编码常量，GM TP 到终端旁），终端菜单选择（selectWorldAction 滚轮）与 E 确认走真实世界菜单交互；
 *   - 状态统一走 test/flows/vehicle-state.mjs readVehicleState(page,{targetId:"motel_parking"}) + assertVehicleStateShape；目标终端 id "motel_parking" 由 readVehicleState 按 interById 运行时读取，不硬编码坐标；
 *   - 硬断言只读产品状态/结构/数值：menuActions（无车时只有 1 项 rent）、vehicles（defId/owner/hp/坐标与终端站位的平面距离 ≤ MAX_SPAWN_DIST=24）、garage（含 rental 且 rental===true、长度 >=1）、p.vehicles 数；菜单标题/选项文案/toast/车型名/任务子目标样式只记 info（text-check annotation）；
 *   - 无「租车」菜单项（parkingService / 报废租车 / 已有车）按数据前置 skip；菜单等待 toPass 20s；租车后车辆生成轮询 8s；
 *   - 交互前用 closeIntro 清提示卡/对话、ensureInput(timeoutMs 3000) 校验输入；
 *   - RN_DEBUG=1 为 debug-weak：跳过 guideDone / garage / clockLeftH 前置，仅校验菜单含 rent；
 *   - 截图用 page.screenshot 直接落盘、步骤快照挂 steps 附件（按当前实现如实记录，未写 result.json / 未做 >1KB 校验）。
 *
 * 业务流（单 test，一次前置）：
 *
 * S0 起点与前置校验
 *   前置：test 开始即读 before=readVehicleState(page,{targetId:"motel_parking"}) 并跑 assertVehicleStateShape(before, expect, "before")，截 start.png
 *   动作：checkPreconditions(before,{locId:"motel", done: DEBUG?[]:["unlock_pistol"]})；DEBUG 时结束前置校验；否则校验 guideDone 不含 "rent_and_board"、garage.length===0、clockLeftH>20
 *   断言：任一不满足 → data-precondition skip（带 failures / 实际值），不进后续步骤
 *   证据：start.png（步骤执行前落盘）
 *   结果：确认 motel、任务停在 unlock_pistol 之后且尚未租车 / 无车、七日窗口充足
 *
 * S1 环境预检
 *   前置：S0 通过
 *   动作：closeIntro(page)（clearOcclusion allowPromptMenu + 最多 3 次按 E 关 .dialog-shell）→ ensureInput(page,{timeoutMs:3_000})
 *   断言：ensureInput !ok → data-precondition skip（带 reason ?? overlay.state）
 *   证据：无独立截图（结果进 steps 附件）
 *   结果：输入可用、无遮挡
 *
 * S2 定位可交互站位（公用 TP 组件，零常量）
 *   前置：S1 完成
 *   动作：findStandFor(page,{id:"motel_parking"},{})：resolveStandTarget 运行时解析终端 x/z/yaw/radius/高度（floorY → surfaceSupportAt/groundAt → yOffset → player.y），复用 packages computeStand 预计算最优候选（真实交互半径/supportY 支撑面/非水域/胶囊碰撞/interactionBlock/视线/NPC 避让）→ 单次 tpToPoint 落点校验 → 用产品 menuOf(p,it)!==null 判定；不再循环 TP 试错
 *   断言：!standInfo.ok → data-precondition skip（带 reason / target / trace 末尾 4 条）；ok 后将人物置于可触发终端菜单的站位
 *   证据：无独立截图（stand 信息写入 steps 附件）
 *   结果：人物站到终端旁可交互站位
 *
 * S3 确认交互对象有效（判据前置）
 *   前置：S2 完成
 *   动作：expect.poll 读 readVehicleState(page,{targetId:"motel_parking"}).hasLiveInter（timeout 5s）；再读 probe.inReach
 *   断言：hasLiveInter===true（assert A0）；probe.inReach ∈ {no-live-inter,eval-error,block-err,eval-err} → throw oracle-invalid（判据失效，非业务 skip / 非产品失败）
 *   证据：无截图（结果进 steps 附件）
 *   结果：终端交互实例存活、判据字段可信
 *
 * S4 等「停车终端」菜单（无 rent 判数据前置）
 *   前置：S3 通过
 *   动作：expect(...).toPass（timeout 20s, intervals [500,1000,2000]）轮询 readVehicleState(targetId)：inReach===null、menuActions.length>0；menu=readVehicleState(targetId)；若 !menu.menuActions.includes("rent") → data-precondition skip（parkingService / 报废租车 / 已有车）；截 terminal-menu.png
 *   断言：菜单出现且含 "rent"；缺 rent 按数据前置 skip
 *   证据：terminal-menu.png
 *   结果：终端菜单就绪且仅有租车入口可选
 *
 * S5 选中「租车」并按 E 确认
 *   前置：S4 菜单含 rent
 *   动作：selectWorldAction(page,"rent")（滚轮最多 8 次、每次 350ms 切到选中态，记录是否命中）→ 截 rent-selected.png → press "e" → expect.poll 读 readVehicleState(targetId).vehicles.length > 0（timeout 8s, intervals [300,600,1000]）→ rented=readVehicleState(targetId)；截 after-rent.png；attach steps JSON（mode/before/stand/menu/rented）
 *   断言：车辆在 8s 内生成（poll 超时失败）；结果断言在 S6
 *   证据：rent-selected.png、after-rent.png
 *   结果：terminalVehicleSpot 在终端附近生成 rental 车
 *
 * S6 租车结果校验
 *   前置：rented 已读取，steps 附件已挂
 *   动作：car=rented.vehicles[0] ?? null；dist=Math.hypot(car.x - standInfo.target.x, car.z - standInfo.target.z) 保留 2 位；hasDone/hasActive 读 rented.subs 的 cls
 *   断言：① 硬：menu.menuActions.length===1（A2，无车时菜单只有 1 条）；menu.menuActions[0]==="rent"（A3）；rented.vehicles.length>0（A4）；car.defId==="rental"（A5）；car.owner==="player"（A6）；car.hp===100（A7）；rented.garage 含 def==="rental" 且存在 rental===true（A8）；dist!==null 且 dist<=24（A9，MAX_SPAWN_DIST=24）；rented.garage.length>=1（A16，p.vehicles >=1）
 *        ② info（text-check annotation，不判失败）：menu.promptTitle 含「停车终端」（A11）；menu.promptOptions 含「租车」（A12）；选项无价格文案 /\$|价格|元/（A13）；rented.toasts 含「租到一辆车（免费）」（A14）；car.name 含「本天思域 EK（免费租车）」（A15）；subs 同时存在 is-done 与 is-active（A10）
 *        ③ DEBUG 模式走弱校验：菜单含 rent
 *   证据：terminal-menu.png、after-rent.png
 *   结果：免费 rental 车生成在终端 24m 内、归玩家所有、车库登记免费租车，供 ROW-031 / ROW-032 使用
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；均为整链 skip）：
 *   - scene：before.locId !== "motel"
 *   - state：guideDone 未含 "unlock_pistol"；guideDone 已含 "rent_and_board"；garage.length !== 0（起点已有车，有车时终端不给「租车」）；clockLeftH <= 20（七日收网窗口需 >20h）；S4 终端菜单无 "rent"（parkingService / 报废租车 / 已有车，代码 skip data-precondition，assert.json skip 未单列）；DEBUG=1 时跳过 guideDone / garage / clockLeftH
 *   - input：ensureInput !ok（overlay/loading/焦点/文本焦点/session-kicked 等，timeoutMs 3000）；findStandFor !ok（no-target / 高度解析失败 / 无可交互站位，assert.json kind=input）
 *   - inventory：无（不涉及物品 / 现金前置；免费租车）
 *   - oracle（assert.json 另列，代码为 throw 非 skip）：!hasLiveInter（poll 5s 超时失败）或 inReach ∈ {no-live-inter,eval-error,block-err,eval-err} → throw oracle-invalid
 *   - 说明：S4 菜单 toPass 20s / S5 poll 8s 超时属产品/交互失败，不是 skip
 *
 * 资源预算：无 registryKey / markConsumed 登记；本用例产生持久状态：p.vehicles / garage 新增 rental（rental=true、owner=player、hp=100），是后续 ROW-031（上下车）与 ROW-032（驾车去迈阿密）的起点；不回退 / 不回收；起点已有车（garage 非空）即 data-precondition skip，避免重复租车。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   start.png、terminal-menu.png、rent-selected.png、after-rent.png
 *
 * 断言顺序：S0 前置 skip / S3 oracle 校验 → S2 站位搜索 → S4 菜单等待与 rent 前置 → S5 选租车截图 + E 确认（poll 车辆生成）→ after-rent 截图并 attach steps → S6 统一硬断言（菜单唯一 rent → 车辆生成 → defId/owner/hp → 车库登记免费 → 生成距离 ≤24m → garage 数量）→ 文案与子目标 info 记 annotation。
 * 预期耗时：约 1–2 分钟（findStandFor 最多 16 候选 × 350ms settle + 菜单 toPass ≤20s + 租车轮询 ≤8s + 滚轮最多 8×350ms；playwright.config 全局单用例 timeout 300s，spec 未单独 test.setTimeout）。
 */

import { test, expect } from "../fixtures.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { selectWorldAction } from "../../tools/recorder/lumine2/case-point-lib.mjs";
import { checkPreconditions } from "../flows/preconditions.mjs";
import { findStandFor } from "../flows/tp.mjs";
import { assertVehicleStateShape, readVehicleState } from "../flows/vehicle-state.mjs";

// ROW-030（原子 A）：提车终端租免费本天思域 EK。
// 起点 = 火烈鸟礁、无车、guide 停在 unlock_pistol 之后。
// GM 只做坐标传送（setup）；终端选择与租车确认走真实 E 交互。
const TERMINAL_ID = "motel_parking"; // 终端坐标运行时读取（不硬编码，避免地图版本差异）
const RENT_ACTION = "rent";
const RENTAL_DEF = "rental";
const MAX_SPAWN_DIST = 24; // parking.ts terminalVehicleSpot：reefCayV2 → bayMaxDistance = max(24, maxDist)
const RENT_TOAST = "租到一辆车（免费）";
const MODEL_NAME = "本天思域 EK（免费租车）";
const PRICE_TEXT = /\$|价格|元/;
const DEBUG = process.env.RN_DEBUG === "1";
const ORACLE_ERRORS = new Set(["no-live-inter", "eval-error", "block-err", "eval-err"]);

test.describe.configure({ retries: 0 });

test.describe("ROW-030 提车终端租免费本天思域 EK", () => {
  test("终端菜单只有「租车」→ 按 E → 终端附近生成 rental 车", async ({ game }, testInfo) => {
    const { page } = game;
    const before = await readVehicleState(page, { targetId: TERMINAL_ID });
    assertVehicleStateShape(before, expect, "before");
    await page.screenshot({ path: testInfo.outputPath("start.png") }).catch(() => {});

    await test.step("起点与前置校验", async () => {
      const pre = checkPreconditions(before, {
        locId: "motel",
        done: DEBUG ? [] : ["unlock_pistol"],
      });
      if (!pre.ok) {
        throw new Error( `data-precondition: ${pre.failures.join("; ")}`);
      }
      if (DEBUG) return;
      if ((before.guideDone || []).includes("rent_and_board")) {
        throw new Error( "data-precondition: guide.done 已含 rent_and_board（应停在 unlock_pistol 之后）");
      }
      if ((before.garage || []).length !== 0) {
        throw new Error( `data-precondition: 起点已有车（garage=${JSON.stringify(before.garage)}；有车时终端不给「租车」）`);
      }
      if (!(before.clockLeftH > 20)) {
        throw new Error( `data-precondition: 州服剩余 ${before.clockLeftH}h 不足（七日收网窗口需 >20h）`);
      }
    });

    await test.step("环境预检", async () => {
      await closeIntro(page);
      const ub = await ensureInput(page, { timeoutMs: 3_000 });
      if (!ub.ok) {
        throw new Error( `data-precondition: 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
      }
    });

    let standInfo = null;
    await test.step("定位可交互站位（公用 TP 组件，零常量）", async () => {
      // 高度来自产品解析链（floorY → surfaceSupportAt/groundAt → yOffset → player.y）；
      // 判据用 menuOf（与 UI 菜单一致）；落点校验不在车内/不游泳；trace 完整可判读
      standInfo = await findStandFor(page, { id: TERMINAL_ID }, {});
      if (!standInfo.ok) {
        throw new Error( `data-precondition: 找不到可交互站位（reason=${standInfo.reason}, target=${JSON.stringify(standInfo.target)}, trace=${JSON.stringify((standInfo.trace || []).slice(-4))}）`);
      }
    });

    await test.step("确认交互对象有效（判据前置）", async () => {
      await expect.poll(async () => (await readVehicleState(page, { targetId: TERMINAL_ID })).hasLiveInter, { timeout: 5_000 })
        .toBe(true);
      const probe = await readVehicleState(page, { targetId: TERMINAL_ID });
      if (ORACLE_ERRORS.has(probe.inReach)) {
        throw new Error(`oracle-invalid: inReach=${probe.inReach}（判据失效，非业务失败）`);
      }
    });

    let menu = null;
    await test.step("等「停车终端」菜单（无 rent 判数据前置）", async () => {
      await expect(async () => {
        const s = await readVehicleState(page, { targetId: TERMINAL_ID });
        expect(s.inReach, `应可交互（inReach=${s.inReach}, pos=${JSON.stringify(s.pos)}）`).toBeNull();
        expect(s.menuActions.length, `应出现终端菜单（menuActions=${s.menuActions.join("|")}）`).toBeGreaterThan(0);
      }).toPass({ timeout: 20_000, intervals: [500, 1_000, 2_000] });
      menu = await readVehicleState(page, { targetId: TERMINAL_ID });
      if (!menu.menuActions.includes(RENT_ACTION)) {
        // garage.ts:659-671 —— parkingService / 报废租车 / 已有车时菜单不含 rent，属数据前置
        throw new Error( `data-precondition: 终端菜单无「租车」（menu=${menu.menuActions.join("|")}；可能 parkingService / 报废租车 / 已有车）`);
      }
      await page.screenshot({ path: testInfo.outputPath("terminal-menu.png") }).catch(() => {});
    });

    await test.step("选中「租车」并按 E 确认", async () => {
      await selectWorldAction(page, RENT_ACTION);
      await page.screenshot({ path: testInfo.outputPath("rent-selected.png") }).catch(() => {});
      await page.keyboard.press("e");
      await expect.poll(
        async () => (await readVehicleState(page, { targetId: TERMINAL_ID })).vehicles.length,
        { timeout: 8_000, intervals: [300, 600, 1_000] },
      ).toBeGreaterThan(0);
    });

    const rented = await readVehicleState(page, { targetId: TERMINAL_ID });
    await page.screenshot({ path: testInfo.outputPath("after-rent.png") }).catch(() => {});
    await testInfo.attach("steps", {
      body: JSON.stringify({
        mode: DEBUG ? "debug-weak" : "strict",
        before,
        stand: standInfo && {
          ok: standInfo.ok,
          stand: standInfo.stand,
          reason: standInfo.reason,
          target: standInfo.target,
          trace: (standInfo.trace || []).slice(-6),
        },
        menu,
        rented,
      }, null, 2),
      contentType: "application/json",
    });

    await test.step("租车结果校验", async () => {
      const car = (rented.vehicles || [])[0] ?? null;
      const dist = car && standInfo?.target ? +Math.hypot(car.x - standInfo.target.x, car.z - standInfo.target.z).toFixed(2) : null;
      const hasDone = (rented.subs || []).some((s) => s.cls.includes("is-done"));
      const hasActive = (rented.subs || []).some((s) => s.cls.includes("is-active"));

      if (DEBUG) {
        expect(menu.menuActions.includes(RENT_ACTION), `调试：菜单应含 rent（menuActions=${menu.menuActions.join("|")}）`).toBe(true);
        return;
      }

      // 硬：结构 / 稳定 id / 数值
      expect(menu.menuActions.length, `[product] 无车时菜单应只有 1 条选项（menuActions=${menu.menuActions.join("|")}）`).toBe(1);
      expect(menu.menuActions[0] === RENT_ACTION, `[product] 唯一选项应为 ${RENT_ACTION}（menuActions=${menu.menuActions.join("|")}）`).toBe(true);
      expect(rented.vehicles.length, `[product] 租车后应生成车辆（vehicles=${rented.vehicles.length}）`).toBeGreaterThan(0);
      expect(car?.defId === RENTAL_DEF, `[product] 车辆 defId 应为 ${RENTAL_DEF}（car=${JSON.stringify(car)}）`).toBe(true);
      expect(car?.owner === "player", `[product] 车辆 owner 应为 player（owner=${car?.owner}）`).toBe(true);
      expect(car?.hp === 100, `[product] 车辆 hp 应为 100（hp=${car?.hp}）`).toBe(true);
      expect(
        rented.garage.map((g) => g.def).includes(RENTAL_DEF) && rented.garage.some((g) => g.rental === true),
        `[product] 车库应含 rental 且标记免费（garage=${JSON.stringify(rented.garage)}）`,
      ).toBe(true);
      expect(dist !== null && dist <= MAX_SPAWN_DIST, `[product] 车辆应生成在终端附近（dist=${dist}m, 上限 ${MAX_SPAWN_DIST}m）`).toBe(true);
      expect(rented.garage.length, `[product] p.vehicles 应 ≥1（guide.ts:185 rent 子目标 done 条件；garage=${JSON.stringify(rented.garage)}）`).toBeGreaterThanOrEqual(1);

      // info：文案类只记录，改版不影响结果
      const noteText = (name, ok, detail) => {
        testInfo.annotations.push({ type: "text-check", description: `${name}: ${ok ? "ok" : "miss"} | ${detail}` });
      };
      noteText("菜单标题「停车终端」", menu.promptTitle.includes("停车终端"), menu.promptTitle);
      noteText("选项文本「租车」", menu.promptOptions.some((o) => o.includes("租车")), menu.promptOptions.join("|"));
      noteText("无价格文案", !menu.promptOptions.some((o) => PRICE_TEXT.test(o)), menu.promptOptions.join("|"));
      noteText("租车 toast", (rented.toasts || []).some((t) => t.includes(RENT_TOAST)), (rented.toasts || []).join("|"));
      noteText("车型名", (car?.name ?? "").includes(MODEL_NAME), car?.name ?? "");
      noteText("任务子目标推进", hasDone && hasActive, JSON.stringify(rented.subs));
    });
  });
});
