/**
 * ROW-031 查车坐标 → TP 到车门旁 → E 上车 → 长按 E 下车（原子 B）→ 起点/前置校验 → 环境预检 → 车辆站位搜索（零常量）→ 等车门菜单 enter → 按 E 上车 → 长按 E 0.8s 下车 → 上下车/HUD/任务 info 校验
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次执行；场景无 rental 时先经停车终端召回名下租车，车库为空时真实租车；GM 只做站位 setup；
 *   - 上车走世界菜单 enter（selectWorldAction 滚轮选中 + press "e"）；下车走交互键 E 长按（产品 trunk.ts 车内菜单 exit 需 hold 0.5s；上车后 300ms 冷却输入被忽略；本 spec hold 800ms >= 500ms 阈值，finally 必松开按键）；
 *   - 状态统一走 test/flows/vehicle-state.mjs readVehicleState + assertVehicleStateShape；硬断言只读产品状态/结构/数值（inCar、driverIsPlayer、hudDrive.inCar/on/vname、stats.vehicle_entered、defId、exited.menuActions/pos 与车平面距离、panelIds/pausePanels）；菜单标题 / 相机模式 / guideDone 只记 info（text-check annotation）；
 *   - 下车距离上限 BOARD_REACH=3.4m（vehicle.ts:436）；菜单等待 toPass 10s；上车 / 下车 inCar 轮询 8s、intervals [300,600,1000]；
 *   - 交互前用 closeIntro 清提示卡/对话、ensureInput(timeoutMs 3000) 校验输入；
 *   - RN_DEBUG=1 为 debug-weak：跳过车辆 / 车库 / 在场等前置，仅校验上下车 inCar 状态；
 *   - 截图用 page.screenshot 直接落盘、步骤快照挂 steps 附件（按当前实现如实记录，未写 result.json / 未做 >1KB 校验）。
 *
 * 业务流（单 test，一次前置）：
 *
 * S0 起点与前置校验
 *   前置：test 开始即读 before=readVehicleState(page) 并跑 assertVehicleStateShape(before, expect, "before")，截 start.png
 *   动作：checkPreconditions(before,{locId:"motel"})；DEBUG 时结束前置校验；若无场景租车则在真实停车终端执行 rent/summon，轮询真实车辆出现，再校验自有、可用、车外及 clockLeftH>20
 *   断言：账号/车辆前置不满足 → data-precondition skip（带实际值）；终端调用或车辆生成失败则报错
 *   证据：start.png（步骤执行前落盘）
 *   结果：确认 motel、场景有可用的自有 rental 车、玩家不在车内、七日窗口充足
 *
 * S1 环境预检
 *   前置：S0 通过
 *   动作：closeIntro(page)（clearOcclusion allowPromptMenu + 最多 3 次按 E 关 .dialog-shell）→ ensureInput(page,{timeoutMs:3_000})
 *   断言：ensureInput !ok → data-precondition skip（带 reason ?? overlay.state）
 *   证据：无独立截图（结果进 steps 附件）
 *   结果：输入可用、无遮挡
 *
 * S2 定位车门站位（车辆站位搜索，零常量）
 *   前置：S1 完成
 *   动作：findVehicleStandFor(page,{defId:"rental"},{})：复用产品 seatEntryPoint（boardDoorLocal 门点 + 碰撞/支撑/水域校验）与 grid 胶囊/视线/boardReach 预计算唯一合法车门点 → 单次 tpToPoint 落点校验 → 正对车门 → 轮询产品菜单 veh:<id>:door 的 enter（menus 不含后备箱且不在车内）；不再循环 TP 试错
 *   断言：!standInfo.ok → data-precondition skip（带 reason / trace 末尾 4 条）
 *   证据：无独立截图（stand 信息写入 steps 附件）
 *   结果：人物站在车门旁可触发的 enter 世界菜单站位
 *
 * S3 等车门菜单（action=enter）
 *   前置：S2 完成
 *   动作：expect(...).toPass（timeout 10s, intervals [500,1000]）轮询 readVehicleState(page)：menuActions 含 "enter"、inCar===false；menu=readVehicleState(page)；截 door-menu.png
 *   断言：菜单出现 enter 且上车前不在车内（超时失败）
 *   证据：door-menu.png
 *   结果：车门菜单就绪
 *
 * S4 按 E 上车（世界菜单 enter）
 *   前置：S3 菜单就绪
 *   动作：selectWorldAction(page,"enter")（滚轮最多 8 次、每次 350ms）→ press "e" → expect.poll 读 readVehicleState(page).inCar===true（timeout 8s, intervals [300,600,1000]）→ boarded=readVehicleState(page)；截 in-car.png
 *   断言：inCar 轮询到 true（超时失败）；详细断言在 S6
 *   证据：in-car.png
 *   结果：玩家坐进驾驶座（产品 boardVehicle）
 *
 * S5 长按 E 下车（交互键 Get Out，hold 0.5s）
 *   前置：S4 已上车（boarded）
 *   动作：wait(LEAVE_BLOCK_MS + 100)=400ms 避开上车 300ms 冷却 → keyboard.down("e") → try 内 wait HOLD_MS=800ms（按满 exit hold 0.5s 阈值那一拍触发 exitVehicle）→ finally keyboard.up("e") 防止按键卡住 → expect.poll 读 readVehicleState(page).inCar===false（timeout 8s, intervals [300,600,1000]）→ exited=readVehicleState(page)；截 after-exit.png；attach steps JSON（mode/before/stand/menu/boarded/exited）
 *   断言：inCar 轮询到 false（超时失败）；详细断言在 S6
 *   证据：after-exit.png
 *   结果：下车回到车旁，菜单恢复
 *
 * S6 上下车校验
 *   前置：boarded / exited / menu 已读取，steps 附件已挂
 *   动作：car=boarded.vehicles 中 driverIsPlayer===true 的车辆（玩家实际驾驶的那辆）；distAfterExit=exited.pos 与 car x/z 的平面距离保留 2 位
 *   断言：① 硬（上车）：boarded.inCar===true（A1）；car.driverIsPlayer===true（A2，坐驾驶座）；boarded.hudDrive.inCar===true（A3）；boarded.hudDrive.on===true（A4，车内 HUD 显示）；expect.poll 读 readVehicleState().stats.vehicle_entered >=1（timeout 5s，A5）
 *        ② 硬（车内 HUD / 车辆）：car.defId==="rental"（A19）；boarded.hudDrive.vname === car.name（A6，HUD 车名等于 v.def.name；speed / speed-cap / drive-hp / 按键提示非本用例目标）
 *        ③ 硬（下车）：exited.inCar===false（A11）；exited.menuActions 含 "enter"（A12）；distAfterExit!==null 且 <= 3.4（A13，BOARD_REACH）
 *        ④ 硬（收尾）：exited.panelIds.length===0（A14）；exited.pausePanels===0（A15）
 *        ⑤ info（text-check annotation，不判失败）：menu.promptTitle 含 car.name（A16）；boarded.camera.mode==="CarVCam"（A17）；exited.guideDone 含 "rent_and_board"（A18）
 *        ⑥ DEBUG 模式走弱校验：boarded.inCar===true、exited.inCar===false
 *   证据：door-menu.png、in-car.png、after-exit.png
 *   结果：上车坐驾驶座、车内 HUD 显示车名、stats 计数 +1、长按 E 下车回车门旁、无面板残留
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；均为整链 skip）：
 *   - scene：before.locId !== "motel"
 *   - state：租车无法召回或停车终端不可租车；car.owner !== "player"；车辆不可用（destroyed / hp<=0 / alt<-0.6）；before.inCar===true；clockLeftH <= 20；DEBUG=1 时跳过以上前置
 *   - inventory：无（不涉及物品 / 现金前置）
 *   - input：ensureInput !ok（overlay/loading/焦点/文本焦点/session-kicked 等，timeoutMs 3000）；findVehicleStandFor !ok（no-vehicle / no-enter-menu / trunk-menu / land-invalid(swim/grounded) 等，assert.json kind=input）
 *   - oracle：assert.json 未列 oracle 条；本 spec 无 hasLiveInter 判定
 *   - 说明：S3 菜单 toPass 10s 超时、S4 / S5 inCar 轮询 8s 超时属产品/交互失败，不是 skip
 *
 * 资源预算：无一次性资源消耗、无 registryKey / markConsumed；状态副作用：上车推进 stats.vehicle_entered 与 guide rent_and_board（产品自然进度），下车回到车旁；车辆不消耗、不移动、不回收；账号不恢复。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   start.png、door-menu.png、in-car.png、after-exit.png
 *
 * 断言顺序：S0 前置 skip → S1 输入门禁 → S2 车门站位搜索 → S3 菜单等待（toPass 10s）→ S4 上车（poll inCar 8s）→ S5 长按 E 下车（poll inCar 8s）→ attach steps → S6 统一硬断言（上车 inCar/driver/HUD in-car/HUD on → poll stats.vehicle_entered → defId/HUD 车名 → 下车 inCar/菜单 enter/距离 ≤3.4m → 面板栈/暂停层）→ 文案 / 相机 / guideDone info 记 annotation。
 * 预期耗时：约 1–2 分钟（findVehicleStandFor 最多 18 候选 × 350ms settle + 菜单 toPass ≤10s + 上/下车 poll 各 ≤8s + 固定等待 0.4s/0.8s；playwright.config 全局单用例 timeout 300s，spec 未单独 test.setTimeout）。
 */

import { test, expect } from "../fixtures.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { selectWorldAction } from "../../tools/recorder/lumine2/case-point-lib.mjs";
import { checkPreconditions } from "../flows/preconditions.mjs";
import { findStandFor } from "../flows/tp.mjs";
import { findVehicleStandFor } from "../flows/vehicle-stand.mjs";
import { assertVehicleStateShape, readVehicleState } from "../flows/vehicle-state.mjs";
import { readVehicleHud } from "../flows/g2-dev-g2-05.mjs";

// ROW-031：查车坐标 → TP 到车门旁 → E 上车 → F 下车（原子）。
// 上车走世界菜单 enter（trunk.ts:283 → useVehicleOption → boardVehicle）；
// 下车走 F（controls.ts:207 ctl.vehicle → exitVehicle，不经按住、无 0.3s 冷却）。
const RENTAL_DEF = "rental";
const ENTER_ACTION = "enter";
const BOARD_REACH = 3.4; // vehicle.ts:436
const LEAVE_HOLD_SEC = 0.5; // vehicle.ts:457（交互键 Get Out 需按住）
const LEAVE_BLOCK_MS = 300; // vehicle.ts:458（上车后冷却，期间交互键输入被忽略）
const HOLD_MS = 800; // ≥ LEAVE_HOLD_SEC + 余量
const DEBUG = process.env.RN_DEBUG === "1";

test.describe.configure({ retries: 0 });

test.describe("ROW-031 查车坐标 → TP → E 上车 → 长按 E 下车", () => {
  test("驾驶侧车门旁 E 上车 → 车内 HUD → 长按 E 下车回到车旁", async ({ game }, testInfo) => {
    const { page } = game;
    let before = await readVehicleState(page);
    assertVehicleStateShape(before, expect, "before");
    await page.screenshot({ path: testInfo.outputPath("start.png") }).catch(() => {});

    await test.step("起点与前置校验", async () => {
      const pre = checkPreconditions(before, { locId: "motel" });
      if (!pre.ok) {
        throw new Error( `data-precondition: ${pre.failures.join("; ")}`);
      }
      if (DEBUG) return;
      if (before.inCar) {
        throw new Error( "data-precondition: 玩家已在车内");
      }
      if (!(before.clockLeftH > 20)) {
        throw new Error( `data-precondition: 州服剩余 ${before.clockLeftH}h 不足（七日收网窗口需 >20h）`);
      }
      let car = (before.vehicles || []).find((v) => v.defId === RENTAL_DEF);
      if (!car) {
        const garage = before.garage || [];
        const rental = garage.find((v) => v.def === RENTAL_DEF && v.rental);
        const option = rental && before.vehicleUid === rental.uid ? "summon" : garage.length === 0 ? "rent" : null;
        if (!option) {
          throw new Error( `data-precondition: 无可召回的当前租车（garage=${JSON.stringify(garage)}, vehicleUid=${before.vehicleUid}）`);
        }
        await closeIntro(page);
        const input = await ensureInput(page, { timeoutMs: 3_000 });
        if (!input.ok) throw new Error( `data-precondition: 停车终端输入被阻塞（${input.reason ?? input.overlay?.state ?? "unknown"}）`);
        const stand = await findStandFor(page, { id: "motel_parking" }, {});
        if (!stand.ok) throw new Error(`停车终端站位失败：${stand.reason}，trace=${JSON.stringify((stand.trace || []).slice(-4))}`);
        const terminal = await page.evaluate(({ option }) => {
          const g = window.__game;
          const it = g?.loc?.getInter?.("motel_parking");
          const menu = it && g.loc.menuOf(g.loc.player, it);
          const options = (menu?.options ?? []).map((o) => ({ id: o.id, blocked: o.blocked ?? null }));
          const selected = options.find((o) => o.id === option);
          return { options, available: Boolean(selected && !selected.blocked) };
        }, { option });
        if (!terminal.available) {
          throw new Error( `data-precondition: 停车终端不可${option}（garage=${JSON.stringify(garage)}, options=${JSON.stringify(terminal.options)}）`);
        }
        const response = await page.evaluate(({ option }) => {
          return window.__game.act("ctl.interact", { menu: "inter:motel_parking", option });
        }, { option });
        console.log("[ROW-031] 车辆前置", JSON.stringify({ option, garage, response: response ?? null }));
        if (typeof response === "string" && response) throw new Error(`停车终端 ${option} 被拒绝：${response}`);
        await expect.poll(async () => (await readVehicleState(page)).vehicles.some((v) => v.defId === RENTAL_DEF && v.owner === "player"), {
          message: `停车终端 ${option} 后应出现真实自有租车`, timeout: 20_000, intervals: [300, 600, 1_000],
        }).toBe(true);
        before = await readVehicleState(page);
        car = (before.vehicles || []).find((v) => v.defId === RENTAL_DEF && v.owner === "player");
      }
      if (car.owner !== "player") {
        throw new Error( `data-precondition: 车辆非自有（owner=${car.owner}）`);
      }
      if (car.destroyed || car.hp <= 0 || (car.alt ?? 0) < -0.6) {
        throw new Error( `data-precondition: 车辆不可用（destroyed=${car.destroyed}, hp=${car.hp}, alt=${car.alt}）`);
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
    await test.step("定位车门站位（车辆站位搜索，零常量）", async () => {
      // 判据：世界菜单出现 data-action=enter（与 vehicleMenu 的 enter 一致）+ 不在车内
      standInfo = await findVehicleStandFor(page, { defId: RENTAL_DEF }, {});
      if (!standInfo.ok) {
        throw new Error( `data-precondition: 找不到可上车站位（reason=${standInfo.reason}, trace=${JSON.stringify((standInfo.trace || []).slice(-4))}）`);
      }
    });

    let menu = null;
    await test.step("等车门菜单（action=enter）", async () => {
      await expect(async () => {
        const s = await readVehicleState(page);
        expect(s.menuActions.includes(ENTER_ACTION), `菜单应含 action=${ENTER_ACTION}（menuActions=${s.menuActions.join("|")}）`).toBe(true);
        expect(s.inCar, "上车前不应在车内").toBe(false);
      }).toPass({ timeout: 10_000, intervals: [500, 1_000] });
      menu = await readVehicleState(page);
      await page.screenshot({ path: testInfo.outputPath("door-menu.png") }).catch(() => {});
    });

    let boarded = null;
    await test.step("按 E 上车（世界菜单 enter）", async () => {
      await selectWorldAction(page, ENTER_ACTION);
      await page.keyboard.press("e");
      await expect.poll(async () => (await readVehicleState(page)).inCar, { timeout: 8_000, intervals: [300, 600, 1_000] })
        .toBe(true);
      boarded = await readVehicleState(page);
      if (!boarded.hudDrive.on) {
        const hud = await readVehicleHud(page);
        Object.assign(boarded.hudDrive, { on: hud.visible, vname: hud.name ?? "", via: hud.source });
      }
      await page.screenshot({ path: testInfo.outputPath("in-car.png") }).catch(() => {});
    });

    let exited = null;
    await test.step("长按 E 下车（交互键 Get Out，hold 0.5s）", async () => {
      // 源码：trunk.ts:241 车内菜单 { id: "exit", seconds: LEAVE_HOLD_SEC, hold: true }；
      //      trunk.ts:316 上车后 0.3s 内交互键输入被忽略；trunk.ts:322 startAction({ hold: true, dur: 0.5 })
      // 车内菜单 DOM 不一定渲染在 .hud-prompt.on（menuActions 可能为空），因此不依赖菜单 DOM，直接长按交互键。
      await page.waitForTimeout(LEAVE_BLOCK_MS + 100); // 避开上车冷却
      await page.keyboard.down("e");
      try {
        await page.waitForTimeout(HOLD_MS); // 按满 LEAVE_HOLD_SEC 那一拍才 exitVehicle
      } finally {
        await page.keyboard.up("e"); // 异常也要松开，避免按键卡住
      }
      await expect.poll(async () => (await readVehicleState(page)).inCar, { timeout: 8_000, intervals: [300, 600, 1_000] })
        .toBe(false);
      exited = await readVehicleState(page);
      await page.screenshot({ path: testInfo.outputPath("after-exit.png") }).catch(() => {});
    });

    await testInfo.attach("steps", {
      body: JSON.stringify({
        mode: DEBUG ? "debug-weak" : "strict",
        before,
        stand: standInfo && { ok: standInfo.ok, stand: standInfo.stand, reason: standInfo.reason, trace: (standInfo.trace || []).slice(-6) },
        menu,
        boarded,
        exited,
      }, null, 2),
      contentType: "application/json",
    });

    await test.step("上下车校验", async () => {
      const car = (boarded.vehicles || []).find((v) => v.driverIsPlayer) ?? null; // 必须取玩家实际驾驶的车辆
      const distAfterExit = exited.pos && car ? +Math.hypot(exited.pos.x - car.x, exited.pos.z - car.z).toFixed(2) : null;

      if (DEBUG) {
        expect(boarded.inCar, "调试：应已上车").toBe(true);
        expect(exited.inCar, "调试：应已下车").toBe(false);
        return;
      }

      // 硬：上车（状态机 / 结构）
      expect(boarded.inCar, "[product] 上车后应在车内（inCar）").toBe(true);
      expect(car?.driverIsPlayer, "[product] 应坐驾驶座（v.driver === player）").toBe(true);
      expect(boarded.hudDrive.inCar, "[product] HUD 应带 in-car").toBe(true);
      expect(boarded.hudDrive.on, "[product] 车内 HUD 应显示（.hud-drive.on）").toBe(true);
      await expect.poll(async () => (await readVehicleState(page)).stats?.vehicle_entered ?? 0, { timeout: 5_000 })
        .toBeGreaterThanOrEqual(1);

      // 硬：车内 HUD（数值从产品读，不硬编码）
      expect(car?.defId === RENTAL_DEF, `[product] 玩家所驾车辆应为 ${RENTAL_DEF}（car=${JSON.stringify(car)}）`).toBe(true);
      expect(boarded.hudDrive.vname === car?.name, `[product] HUD 车名应等于 v.def.name（hud=${boarded.hudDrive.vname}, def=${car?.name}）`).toBe(true);
      // 车内 HUD 只校验用例目标：.hud-drive.on + 车名（speed / speed-cap / drive-hp / 按键提示非本用例目标）

      // 硬：下车
      expect(exited.inCar, "[product] 下车后不应在车内").toBe(false);
      expect(exited.menuActions.includes(ENTER_ACTION), `[product] 下车后菜单应恢复 enter（menuActions=${exited.menuActions.join("|")}）`).toBe(true);
      expect(distAfterExit !== null && distAfterExit <= BOARD_REACH, `[product] 下车后应在车旁（dist=${distAfterExit}m, BOARD_REACH=${BOARD_REACH}）`).toBe(true);

      // 硬：收尾
      expect(exited.panelIds.length, `[ui] 面板栈应为空（panelIds=${exited.panelIds.join("|")}）`).toBe(0);
      expect(exited.pausePanels, `[ui] 不应残留暂停层（pausePanels=${exited.pausePanels}）`).toBe(0);

      // info：文案 / 相机 / 任务推进
      const noteText = (name, ok, detail) => {
        testInfo.annotations.push({ type: "text-check", description: `${name}: ${ok ? "ok" : "miss"} | ${detail}` });
      };
      noteText("菜单标题", menu.promptTitle.includes(car?.name ?? ""), menu.promptTitle);
      noteText("相机 CarVCam", boarded.camera.mode === "CarVCam", JSON.stringify(boarded.camera));
      noteText("guideDone 含 rent_and_board", (exited.guideDone || []).includes("rent_and_board"), JSON.stringify(exited.guideDone));
    });
  });
});
