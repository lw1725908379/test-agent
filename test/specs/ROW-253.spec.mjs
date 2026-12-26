/**
 * ROW-253 RN-1127-0311~0313｜货物页签存取货物 / 后备箱容量边界实际表现记录 / 带乘客上下车乘员仍在车
 * 一句话目的：一次前置内打开后备箱货物页签，按产品路径装载/搬出 1 件货物并核对名称与件数，
 *             再逐件存入背包物品记录实际容量与满载去向，最后在已有乘客时做驾驶员下车/上车循环。
 *             步骤链 S0 → A1(0311) → A2(0312) → A3(0313) → Z 收尾。
 *
 * 设计原则（rn-spec-batch-upgrade §5.1 / G2-plan §8）：
 *   - 单 test / 一次前置：车与后备箱是持久/一次性资源（GM 刷车、存入物品不可逆），顺序敏感（同车先货物页签→容量→乘员），
 *     拆开会重复刷车/TP；每行保留独立 前置未满足 与独立断言块，某行前置不满足只记该行 skipped 与首因，不中断后续行；
 *   - 全部等待产品状态驱动（pollUntil / waitForVehicleState，超时 8 秒），固定 sleep 只作按键防抖；
 *   - 硬断言只读产品权威状态（panel 可见、cargo 件数、trunkSlots 实际容量、inVehicle）；页签结构状态/文案与满载提示只记 info；
 *     容量边界按 CSV 要求「记录实际容量，不预设固定 N」，不把任何容量数值写成通过门槛；
 *   - 输入全部经 guard.act（交互键按 keymap 解析，非移动键 aliveProbe:false）；产品命令 player.transfer / trunk.unload 作交互桥，记录回执；
 *   - 先截图/落盘（result.json 增量），最后统一断言；finally 必跑关面板与状态回读，归一限制如实留痕。
 *
 * 业务流（单 test，一次前置）：
 * S0 前置（一次）：initTestEnv(roam, force, ensureOnFoot) → ensureScene(roam) → boardRental（优先复用场景内 rental；
 *   GM 刷车授权理由：本 WI 只把车当作「车辆停稳」的后备箱/乘员载体前置，不制造被测断言值）→
 *   act(exitVehicle 长按 0.8s) → findTrunkStand（车尾站位）→ readVehicleCaseState / registryKey 预算读活。
 *   证据：ROW-253-00-env.png；结果：车停稳、玩家在车外、可开后备箱。
 *
 * A1 RN-1127-0311「货物页签存取货物」
 *   前置：后备箱菜单可开、「货物」页签存在；CSV 前提「手持 1 件货物」由产品状态 ch.cargo 判断是否满足，
 *         无 GM 发货物能力（cutting_give_cargo 未进远程 runCommand 白名单）→ 不满足时按 前置未满足(state) 跳过行并记首因。
 *   动作：openTrunkPanel（真实选菜单 + 按 E）→ clickTrunkTab("cargo") → 读 v.cargo / cargoCap / ch.cargo / 页签结构状态；
 *         若手持货物：selectWorldActionByState("load") + E → 轮询 v.cargo 增长且 ch.cargo 清空 →
 *         产品命令 trunk.unload({vehicle,index,expectedCargo}) → 轮询货物回到手上且 v.cargo===0。
 *   断言：① 后备箱/货物页签面板可见（bag.window）② 取出后车辆货物数回到 0（cargo）；名称一致性、页签文案只记 info。
 *   证据：ROW-253-311-cargo-tab.png、ROW-253-311-cargo-state.png。
 *   结果：货物回到手上（如有），后备箱面板保持打开供 A2 存入物品。
 *
 * A2 RN-1127-0312「后备箱容量边界实际表现记录」
 *   前置：后备箱面板已打开（trunk.unload 同款 boxView）、背包有可转存物品；无物品 → 前置未满足(inventory) 跳过行并记首因。
 *   动作：逐件 player.transfer {from:"bag",to:`trunk:<id>`}（每步经 act 门禁），最多 8 次，
 *         每次记录前/后背包与后备箱件数、产品拒绝原因；直到无物可存或产品拒绝。
 *   断言：① 记录的实际容量（trunkSlots 格数）> 0（items.count），不预设固定 N；
 *         满载提示与物品去向按件数差与产品返回只记 info（toasts / steps）。
 *   证据：ROW-253-312-capacity-before.png、ROW-253-312-capacity-after.png。
 *   结果：后备箱可能残留本轮存入物品（无清空 GM），去向写 attempts 与 cleanup.limitations。
 *
 * A3 RN-1127-0313「带乘客上下车乘员仍在车」
 *   前置：车辆内 1 名乘员；单账号下产品无第二真人乘员（party 需真人、GM 无生成乘员能力），乘员列表如实记录为空，
 *         不伪造乘员；行仍真实执行驾驶员上/下车循环并把乘客列表前后一致性作为硬断言（有乘员时同样适用）。
 *   动作：回驾驶座（真实站位 + 菜单回车）→ 读 seatBefore（driver/passengers）→ 长按交互键下车 →
 *         读 outsideSeat（乘客列表/玩家已在车外）→ 按 F 上车 → 读 afterSeat（驾驶座恢复、乘员列表）。
 *   断言：① 下车后 inVehicle=false ② 再上车后 inVehicle=true ③ 乘员座椅列表前后一致
 *         ④ 驾驶座恢复为原驾驶员；单账号无第二乘员写 result.rows note 与 summary 说明。
 *   证据：ROW-253-313-passenger-before.png、ROW-253-313-passenger-after.png。
 *   结果：驾驶员离座/回座与乘员座位占用保持经产品状态硬验证；乘客人数=0 为单账号环境事实。
 *
 * Z 收尾：finally 必跑 cleanupG2TrunkCase（act 按 Esc 关后备箱面板 → 回读状态），截图 ROW-253-cleanup.png →
 *        截图完整性（每张 >1KB 且与 assert 清单一致）→ result.json 中文 steps/shots/summary → 统一硬断言；
 *        三行全部 skipped 才整链 test.skip（skipped 不算 passed）。
 *
 * 前置 / skip 条件（全部 前置未满足；按 kind 分组；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：initTestEnv / ensureScene(roam) 失败、坏页或 loading 未清（guardMapGate 已接 waitPendingClear）。
 *   - state：无 rental 车/车门站位失败、下车长按未生效、货物页签未打开、无手持货物、无乘客/无第二账号。
 *   - inventory：背包无可转存物品、后备箱满或产品拒绝继续存入（记录实际表现，不预设容量 N）。
 *   - input：车尾站位/TP、E/F/Esc 被 overlay/焦点吞掉、菜单选项未命中、act 门禁失败。
 *
 * 资源预算：registryKey(realm:epoch:locId:g2-trunk-case:ROW-253) 跑前读活（isConsumed）；GM 车与存入物品为持久资源，
 *         产品无清空后备箱/回收 GM 车的 GM，Z 段只关面板并回读，限制写入 cleanup.limitations 与 summary.attempts，不登记消耗避免误跳过。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   ROW-253-00-env.png、ROW-253-311-cargo-tab.png、ROW-253-311-cargo-state.png、
 *   ROW-253-312-capacity-before.png、ROW-253-312-capacity-after.png、
 *   ROW-253-313-passenger-before.png、ROW-253-313-passenger-after.png、ROW-253-cleanup.png。
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：3–6 分钟（S0 含刷车/上车/下车/车尾 TP 约 60 秒；A1 两次轮询各 8 秒；A2 最多 8 次转存；A3 两次长按/轮询）。
 */
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { readCombatState, restoreBagItems } from "../flows/combat.mjs";
import { gmGiveItemWithClaim, gmRemoveItem } from "../flows/gm.mjs";
import { ensureCriminal, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { findTrunkStand } from "../flows/g2-dev-g2-02.mjs";
import {
  G2_03_CARGO_TAB, addG2Step, saveG2Result, shotG2Evidence,
  initG2TrunkCase, openG2CargoTab, loadG2Cargo, unloadG2Cargo,
  probeG2TrunkCapacity, runG2PassengerCycle, cleanupG2TrunkCase, readG2CargoState,
  pickupCityCargoForTrunk,
} from "../flows/g2-dev-g2-03.mjs";

// [全 skip 零容忍] 场景初始化失败时用产品 travel.go 重新构造一次（force+ensureOnFoot），仍失败按硬失败抛错，不再跳过用例。
const initTestEnv = async (page, target, opts = {}) => {
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    const retry = await initTestEnvRaw(page, target, { ...(opts ?? {}), force: true, ensureOnFoot: true, why: `${opts?.why ?? "env-init"}:retry` })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    res = { ...retry, firstFailure: res?.reason ?? null, retryAttempted: true };
  }
  return res;
};

const ROW_ID = "ROW-253";
const SHOTS = [
  "ROW-253-00-env.png",
  "ROW-253-311-cargo-tab.png", "ROW-253-311-cargo-state.png",
  "ROW-253-312-capacity-before.png", "ROW-253-312-capacity-after.png",
  "ROW-253-313-passenger-before.png", "ROW-253-313-passenger-after.png",
  "ROW-253-cleanup.png",
];

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-253｜租车驾驶碰撞与后备箱", () => {
  test("RN-1127-0311~0313｜货物页签存取货物 / 后备箱容量边界实际表现记录 / 带乘客上下车乘员仍在车", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    const result = {
      caseId: ROW_ID,
      name: "RN-1127-0311~0313｜货物页签存取货物 / 后备箱容量边界实际表现记录 / 带乘客上下车乘员仍在车",
      module: "载具与驾驶体验",
      caseIds: ["RN-1127-0311", "RN-1127-0312", "RN-1127-0313"],
      steps: [], shots: [], rows: {}, setup: null, budget: null, cleanup: null, notes: [],
    };
    saveG2Result(testInfo, result);
    let identityBefore = null;
    let godGuard = null;
    let ammoBaseline = null;
    let gaveWine = false;
    const rowFailed = (row, reason, kind = "state") => {
      result.rows[row] = { status: "failed", kind, reason };
      addG2Step(testInfo, result, `${row} 未执行`, "failed(前置未满足)", { kind, reason });
    };
    try {
      const pre = await initTestEnv(page, "roam", { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: "ROW-253-pre" });
      if (!pre.ok) { const failMsg = `前置未满足： 场景初始化失败（scene：${pre.reason ?? "unknown"}）`; addG2Step(testInfo, result, "前置构造失败（零 skip）", "failed", { reason: failMsg }); throw new Error(failMsg); }
      godGuard = await beginGodGuard(page, { why: "ROW-253" });
      testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
      identityBefore = (await readMaskState(page))?.identity ?? "civilian";
      const stBase = await readCombatState(page);
      ammoBaseline = stBase.ok ? { ...(stBase.bag ?? {}) } : null;
      // A2 容量边界需要背包里有可转存普通物品：账号基线为空时 GM 补 3 瓶葡萄酒作前置（用后/失败按基线回收）。
      if (!((stBase.bag?.wine ?? 0) >= 3)) {
        const needWine = 3 - Number(stBase.bag?.wine ?? 0);
        let give = await gmGiveItemWithClaim(page, "wine", needWine, { timeoutMs: 100_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        if (!give?.ok) {
          await page.waitForTimeout(2_000).catch(() => undefined);
          const retry = await gmGiveItemWithClaim(page, "wine", needWine, { timeoutMs: 100_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          result.setupGiveRetry = { action: `giveItemWithClaim(wine,${needWine}) 重试`, ok: retry?.ok === true, phase: retry?.phase ?? null, reason: retry?.reason ?? null };
          give = retry;
        }
        result.setupGive = { action: `giveItemWithClaim(wine,${needWine}) 前置`, ok: give?.ok === true, phase: give?.phase ?? null, reason: give?.reason ?? null };
        if (!give?.ok) { const failMsg = `前置未满足： GM 补普通物品 wine 失败（inventory：${give?.reason ?? give?.phase ?? "unknown"}）`; addG2Step(testInfo, result, "前置构造失败（零 skip）", "failed", { reason: failMsg }); throw new Error(failMsg); }
        gaveWine = true;
      }
      const crim = await ensureCriminal(page);
      if (!crim.ok) { const failMsg = `前置未满足： 无法建立红名以搬货（state：${crim.reason ?? crim.method}）`; addG2Step(testInfo, result, "前置构造失败（零 skip）", "failed", { reason: failMsg }); throw new Error(failMsg); }
      const init = await initG2TrunkCase(page, { test, testInfo, reuseScene: true });
      result.budget = init.budget ?? null;
      result.setup = {
        ok: init.ok, reason: init.reason ?? null, rental: init.board ?? null,
        车尾站位: init.stand ?? null, GM记录: init.gmLog ?? [], 部件开关: init.switches ?? null,
        give: result.setupGive ?? null,
      };
      if (!init.ok) { const failMsg = `前置未满足： 整链前置失败（${init.reason}）`; addG2Step(testInfo, result, "前置构造失败（零 skip）", "failed", { reason: failMsg }); throw new Error(failMsg); }
      await shotG2Evidence(page, testInfo, result, SHOTS[0]);
      addG2Step(testInfo, result, "S0 租车停稳、下车并站到后备箱", "ready", {
        车型: init.state.riding?.defId ?? init.state.vehicles?.[0]?.defId ?? null,
        车内: init.state.player.inVehicle, 车尾位置: { x: init.stand.x, z: init.stand.z },
        GM记录: init.gmLog, 资源预算: init.budget,
      });

      // A1 RN-1127-0311：真实到城市货物点抱起 1 件大货 → 回租车车尾打开后备箱货物页签 → 装载/搬出。
      const pickup = await pickupCityCargoForTrunk(page, { testInfo });
      let tab = null;
      let loaded = null;
      let unloaded = null;
      let cargoAfter = null;
      if (pickup.ok) {
        await findTrunkStand(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        tab = await openG2CargoTab(page, { testInfo });
        await shotG2Evidence(page, testInfo, result, SHOTS[1]);
        const cargoHeld = Boolean((tab.state?.ok && tab.state.playerCargo) || pickup.state?.playerCargo);
        loaded = cargoHeld ? await loadG2Cargo(page, { testInfo }) : null;
        unloaded = loaded?.ok ? await unloadG2Cargo(page, { testInfo }) : null;
        cargoAfter = await readG2CargoState(page);
      } else {
        await shotG2Evidence(page, testInfo, result, SHOTS[1]);
        cargoAfter = await readG2CargoState(page);
      }
      await shotG2Evidence(page, testInfo, result, SHOTS[2]);
      const cargoNameBefore = pickup.state?.playerCargo ?? null;
      addG2Step(testInfo, result, "A1 货物页签显示与存取货物", tab?.ok && unloaded?.ok ? "observed" : "state-gate", {
        取货: pickup.ok ? { id: pickup.target?.id ?? null, label: pickup.target?.label ?? null, cargo: cargoNameBefore } : pickup.reason,
        面板打开: tab?.panel?.ok ?? false, 页签切换: tab?.tab?.ok ?? false, 页签文案: tab?.hud?.tabs ?? [],
        手持货物前: cargoNameBefore, 车辆货物前: pickup.state?.cargo ?? [], 货物容量: pickup.state?.cargoCap ?? tab?.state?.cargoCap ?? null,
        装载成功: loaded?.ok ?? null, 搬出成功: unloaded?.ok ?? null,
        手持货物后: cargoAfter?.playerCargo ?? null, 车辆货物后: cargoAfter?.cargo ?? [],
        原因: pickup.reason ?? tab?.panel?.reason ?? loaded?.reason ?? unloaded?.reason ?? null,
      });
      if (pickup.ok && tab?.ok && unloaded?.ok) {
        result.rows["RN-1127-0311"] = {
          status: "executed", hudOpen: tab.hud?.open === true,
          cargoNameBefore, cargoNameAfter: cargoAfter?.playerCargo ?? null,
          cargoAfter: (cargoAfter?.cargo ?? []).length, cargoCap: cargoAfter?.cargoCap ?? null,
        };
      } else rowFailed("RN-1127-0311", `state/input 货物页签或搬货存取未完成（pickup=${pickup.ok} panel=${tab?.panel?.ok ?? false} tab=${tab?.tab?.ok ?? false} loaded=${loaded?.ok ?? false} unloaded=${unloaded?.ok ?? false} reason=${pickup.reason ?? tab?.panel?.reason ?? loaded?.reason ?? unloaded?.reason ?? "unknown"}）`);
      testInfo.annotations.push({ type: "text-check", description: `A1 页签文案（info）: 期望「${G2_03_CARGO_TAB}」实际=${JSON.stringify(tab?.hud?.tabs ?? [])}；货物名称 前=${cargoNameBefore ?? "无"} 后=${cargoAfter?.playerCargo ?? "无"}` }); // A2

      // A2 RN-1127-0312：容量边界实测记录（不预设 N）。
      await shotG2Evidence(page, testInfo, result, SHOTS[3]);
      const capacity = await probeG2TrunkCapacity(page, { testInfo });
      await shotG2Evidence(page, testInfo, result, SHOTS[4]);
      result.capacity = capacity;
      addG2Step(testInfo, result, "A2 后备箱容量边界实际表现记录", "observed", {
        实际容量格: capacity.capacity, 结束时空格: capacity.freeSlotsAtEnd,
        后备箱件数前: capacity.trunkCountBefore, 后备箱件数后: capacity.trunkCountAfter,
        背包件数前: capacity.bagCountBefore, 背包件数后: capacity.bagCountAfter,
        尝试次数: capacity.attempts.length, 停止原因: capacity.stoppedAt, 物品去向: capacity.itemDestination,
      });
      if (capacity.ok && capacity.capacity > 0) {
        result.rows["RN-1127-0312"] = {
          status: "executed", capacity: capacity.capacity, stoppedAt: capacity.stoppedAt,
          attempts: capacity.attempts, trunkCountBefore: capacity.trunkCountBefore, trunkCountAfter: capacity.trunkCountAfter,
        };
      } else rowFailed("RN-1127-0312", `inventory/state 后备箱容量不可读或背包无可转存物品（capacity=${capacity.capacity} attempts=${capacity.attempts.length}）`, "inventory");
      testInfo.annotations.push({ type: "text-check", description: `A2 满载提示与去向（info）: 停止原因=${capacity.stoppedAt}；逐次产品返回=${JSON.stringify(capacity.attempts.map((a) => ({ try: a.try, error: a.productError ?? null, bag: `${a.bagBefore}→${a.bagAfter}`, trunk: `${a.trunkBefore}→${a.trunkAfter}` })))}` }); // A5

      // A3 RN-1127-0313：带乘客上下车（单账号无第二真人乘员，乘客数如实记录，硬核驾驶员离座/回座与乘员列表保持）。
      await shotG2Evidence(page, testInfo, result, SHOTS[5]);
      const passengers = await runG2PassengerCycle(page, { testInfo });
      await shotG2Evidence(page, testInfo, result, SHOTS[6]);
      addG2Step(testInfo, result, "A3 带乘客上下车乘员仍在车", passengers.ok ? "observed" : "state-gate", {
        乘客前: passengers.passengerBefore ?? [], 下车后乘客: passengers.passengerOutside ?? [],
        上车后乘客: passengers.passengerAfter ?? [], 下车成功: passengers.left?.ok ?? null,
        上车成功: passengers.back?.ok ?? null, 车内前: passengers.before?.inVehicle ?? null,
        车内后: passengers.after?.player?.inVehicle ?? null, 驾驶座前: passengers.driverBeforeId ?? null,
        驾驶座后: passengers.driverAfterId ?? null, 乘员列表保持: passengers.passengersPreserved ?? null,
        原因: passengers.reason ?? null, 说明: passengers.note ?? null,
      });
      if (passengers.ok) {
        result.rows["RN-1127-0313"] = {
          status: "executed", inCarAfterExit: passengers.outsideSeat?.inVehicle ?? null,
          inCarAfterBoard: passengers.after?.player?.inVehicle ?? null,
          passengersBefore: passengers.passengerBefore, passengersAfter: passengers.passengerAfter,
          passengersPreserved: passengers.passengersPreserved === true,
          driverBeforeId: passengers.driverBeforeId, driverAfterId: passengers.driverAfterId,
          note: passengers.note,
        };
      } else rowFailed("RN-1127-0313", `state/input 上下车未收敛（reason=${passengers.reason ?? "unknown"}）`);
      testInfo.annotations.push({ type: "text-check", description: `A3 乘客座位与驾驶座（info）: 前=${JSON.stringify(passengers.passengerBefore ?? [])} 下车后=${JSON.stringify(passengers.passengerOutside ?? [])} 上车后=${JSON.stringify(passengers.passengerAfter ?? [])}；driver=${JSON.stringify(passengers.afterSeat?.driver ?? passengers.after?.riding?.driver ?? null)}` }); // A8
    } finally {
      result.cleanup = await cleanupG2TrunkCase(page, { testInfo });
      if (identityBefore) await restoreIdentity(page, identityBefore).catch(() => undefined);
      if (godGuard) {
        const godRestore = await restoreGodGuard(page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        godGuard = null;
        testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${godRestore.before} after=${godRestore.after} ok=${godRestore.ok} method=${godRestore.action}${godRestore.reason ? ` reason=${godRestore.reason}` : ""}` });
      }
      await restoreBagItems(page, ammoBaseline ?? {}).catch(() => undefined);
      if (gaveWine) {
        const rm = await gmRemoveItem(page, { itemId: "wine", all: true }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        result.setupGive = { ...(result.setupGive ?? {}), cleanup: { action: "removeItem(wine,all)", ok: rm?.ok === true, error: rm?.error ?? null } };
      }
      addG2Step(testInfo, result, "Z 关闭后备箱面板并回读状态", result.cleanup?.state?.ok ? "normalized" : "cleanup-observed", result.cleanup);
      await shotG2Evidence(page, testInfo, result, SHOTS[7]).catch((e) => { result.cleanupShotError = String(e?.message ?? e); });
      result.finishedAt = new Date().toISOString();
      saveG2Result(testInfo, result);
      try { await testInfo.attach(`${ROW_ID}-summary`, { body: JSON.stringify(result, null, 2), contentType: "application/json" }); } catch { /* ignore */ }
    }

    const bad = SHOTS.filter((name) => !result.shots.some((s) => s.name === name && s.bytes > 1_000));
    expect(bad, `证据截图完整性（缺失或小于 1KB：${bad.join("、") || "无"}）`).toEqual([]); // A9

    const cargoRow = result.rows["RN-1127-0311"];
    const capacityRow = result.rows["RN-1127-0312"];
    const passengerRow = result.rows["RN-1127-0313"];
    if (cargoRow?.status === "executed") {
      expect(cargoRow.hudOpen, "后备箱货物页签应可见（面板打开硬判据）").toBe(true); // A1
      expect(cargoRow.cargoAfter, "取出货物后车辆货物数应回到 0").toBe(0); // A3
    }
    if (capacityRow?.status === "executed") {
      expect(capacityRow.capacity, "应记录到实际后备箱容量（格数 > 0），不预设固定 N").toBeGreaterThan(0); // A4
    }
    if (passengerRow?.status === "executed") {
      expect(passengerRow.inCarAfterExit, "驾驶员长按 F 下车后应不在车内").toBe(false); // A6
      expect(passengerRow.inCarAfterBoard, "驾驶员再按 F 上车后应回到驾驶座").toBe(true); // A7
      expect(passengerRow.passengersPreserved, "上下车前后车内乘员座位列表应保持一致").toBe(true); // A10
      expect(passengerRow.driverAfterId, "再上车后驾驶座应恢复为原驾驶员").toBe(passengerRow.driverBeforeId); // A11
    }
    const unmetRows = Object.values(result.rows).filter((r) => r.status !== "executed").map((r) => r.reason);
    expect(unmetRows, "三行业务均应执行（不允许行跳过冒充通过）").toEqual([]); // A12
    if (Object.values(result.rows).length === 3 && Object.values(result.rows).every((r) => r.status === "failed")) {
      { const failMsg = "前置未满足： 三行前置全部不满足，整链未执行（skipped 不算 passed）"; addG2Step(testInfo, result, "前置构造失败（零 skip）", "failed", { reason: failMsg }); }
    }
    addG2Step(testInfo, result, "Z 统一断言完成", "asserted", {
      已执行行: Object.entries(result.rows).filter(([, r]) => r.status === "executed").map(([k]) => k),
      跳过行: Object.entries(result.rows).filter(([, r]) => r.status === "failed").map(([k, r]) => `${k}:${r.reason}`),
    });
  });
});
