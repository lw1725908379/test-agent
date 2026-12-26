/**
 * ROW-160｜RN-1127-0137｜破解进度完成才结算奖励。
 * S0：initSecurityCase(roam/迈阿密) → 检查新鲜 city_computer → 无可用 USB 时按授权 GM 发放 1 个（finally remove 归一）→
 *     确认背包 USB 有可充能槽 → 枚举新鲜 city_computer；
 *     计算 1.0–1.6m 合法站位 → tpToPoint 强校验落点 → faceWithPrompt（isFacingOk=菜单模型）→ readInReach。
 * S1：只读核对标题=电脑 label，唯一「破解」option（id=use, blocked=null, missingTool=null）；
 *     记录 USB slots/count/fillTotal、个人冷却、run.points/wanted 基线。
 * S2：真实 E → 轮询 action.kind="hack" 且动作中途 t>0 && t<dur，采样 USB/冷却/积分未变；
 *     等待动作结束，轮询 USB fill 增长与冷却写入。
 * 硬判据：①动作中途未提前发奖励/写冷却；②动作完成后 USB fill 按 n（普通 1/高风险 2）增长且 USB 数量不变；
 *         ③同一电脑个人冷却写入且 >0（产品 600s）；④run.points 不作无条件断言（cityCrime 未传 action），仅记录。
 * 源码口径差异：CSV 写「背包 usb 数量减少」，源码 fillAccumulator 只增加 fill、不减少 n；以源码为准。
 *          USB 物品定义无 minNotoriety；fillAccumulator 默认门槛 1，而 notorietyLevel 最低为 1，因此 USB 不受该门槛阻塞。
 * Skip：USB 已满(5/5) / GM USB 发放失败或背包无空位 / 无新鲜电脑 / 无合法站位 / 菜单未就绪 / oracle-invalid。
 * 证据：ROW-160-menu.png、ROW-160-mid.png、ROW-160-done.png、ROW-160-cleanup.png、result.json。
 */
import { test, expect } from "../fixtures.mjs";
import {
  addStep, finalizeSecurityCase, initSecurityCase, saveResult, shotEvidence,
} from "../flows/security-case.mjs";
import {
  findHackableComputer, pressInteractE, prepareCityLootStand, readRunState,
  readUsbState, ensureUsbForCase, removeGmUsb, waitForAction, waitForActionEnd, waitState,
} from "../flows/loot-interact.mjs";

const ROW_ID = "ROW-160";

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-160 破解进度完成才结算奖励", () => {
  test("USB 破解动作完成后才充能并写个人冷却", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    const result = { caseId: ROW_ID, steps: [], shots: [], setup: null, cleanup: null };
    saveResult(testInfo, result);
    let identityBefore = null;
    let usbSetup = null;
    try {
      const init = await initSecurityCase(page, { test, testInfo, rowId: ROW_ID });
      identityBefore = init.identityBefore;
      result.setup = init.setup;
      const precheck = await findHackableComputer(page);
      if (!precheck.ok) throw new Error( `data-precondition: 无可用电脑（${precheck.reason}）`);
      usbSetup = await ensureUsbForCase(page);
      result.usbSetup = {
        ok: usbSetup.ok,
        gmGranted: usbSetup.gmGranted,
        baselineCount: usbSetup.baselineCount ?? null,
        reason: usbSetup.reason ?? null,
        beforeCount: usbSetup.before?.count ?? null,
        afterCount: usbSetup.after?.count ?? null,
        givePhase: usbSetup.give?.phase ?? null,
      };
      if (!usbSetup.ok) throw new Error( `data-precondition: USB 前置不可用（${usbSetup.reason ?? "unknown"}）`);
      const found = await findHackableComputer(page, { requireFillable: true });
      if (!found.ok) throw new Error( `data-precondition: 无可用电脑或 USB 不可充能（${found.reason}）`);
      const target = found.target;
      const usbBefore = await readUsbState(page);
      const runBefore = await readRunState(page);
      if (!usbBefore || !usbBefore.fillable?.length) throw new Error( "data-precondition: 背包无 fill < need 的 USB 破解器");
      if (!runBefore) throw new Error( "data-precondition: city run oracle 不可用");
      const neededPoints = Number(target.points ?? 1) >= 2 ? 2 : 1;
      const slotBefore = usbBefore.fillable[0];

      const prepared = await prepareCityLootStand(page, target, { distance: 1.2 });
      result.target = { id: target.id, label: target.label, zone: target.zone, points: target.points };
      result.stand = { ok: prepared.ok, reason: prepared.reason, stand: prepared.stand ?? null, reach: prepared.reach ?? null };
      if (!prepared.ok) {
        throw new Error( `data-precondition: ${prepared.reason?.startsWith("oracle-invalid") || prepared.reason?.includes("not-in-reach") ? "oracle-invalid" : "input"} 站位/菜单未就绪（${prepared.reason}）`);
      }
      const menu = prepared.menu;
      const option = menu?.modelOption ?? null;
      const menuReady = Boolean(menu?.modelReady
        && menu.modelTitle
        && String(menu.modelTitle).includes(String(target.label ?? ""))
        && menu.options?.length === 1
        && option?.text === "破解"
        && option?.id === "use"
        && option?.blocked == null
        && !option?.missingTool);
      result.menu = { title: menu?.modelTitle, domTitle: menu?.domTitle, options: menu?.options ?? [], menuReady };
      await shotEvidence(page, testInfo, result, "ROW-160-menu.png");
      addStep(testInfo, result, "S0 电脑站位与破解菜单就绪", menuReady ? "ready" : "menu-not-ready", {
        target: target.id, points: target.points, usbCount: usbBefore.count, slotBefore, runBefore: { points: runBefore.points, wanted: runBefore.wanted },
      });
      expect(menuReady, `电脑菜单应为唯一可用「破解」选项（model=${JSON.stringify(menu?.options ?? null)}）`).toBe(true); // A1

      const pressed = await pressInteractE(page, { reason: `${ROW_ID}-press-E`, testInfo });
      result.press = { guardOk: pressed?.guard?.ok !== false };
      const mid = await waitForAction(page, (action) => action?.kind === "hack" && Number(action.t) > 0 && Number(action.t) < Number(action.dur ?? 0), {
        timeoutMs: 3_000, pollMs: 60,
      });
      if (!mid.ok) throw new Error( "data-precondition: 输入门禁未进入 hack 读条（overlay/焦点或菜单选中异常）");
      const usbMid = await readUsbState(page);
      const runMid = await readRunState(page);
      await shotEvidence(page, testInfo, result, "ROW-160-mid.png");
      result.mid = {
        action: mid.state?.action ?? null,
        slot: usbMid?.slots?.find((slot) => slot.slot === slotBefore.slot) ?? null,
        cooldown: runMid?.usbCooldowns?.[target.id] ?? 0,
        points: runMid?.points ?? null,
      };
      addStep(testInfo, result, "S1 破解中途采样", "observed", result.mid);
      const midSlot = result.mid.slot;
      const midUnchanged = Boolean(midSlot && midSlot.fill === slotBefore.fill && midSlot.n === slotBefore.n
        && (result.mid.cooldown ?? 0) === 0 && (usbMid?.count ?? -1) === usbBefore.count);
      expect(midUnchanged, `破解中途不得提前增加 fill / 写冷却（before=${JSON.stringify(slotBefore)} mid=${JSON.stringify(midSlot)} cd=${result.mid.cooldown}）`).toBe(true); // A2

      const ended = await waitForActionEnd(page, { timeoutMs: 6_000, pollMs: 100 });
      const usbAfterWait = await waitState(
        page,
        readUsbState,
        (state) => Boolean(state?.slots?.some((slot) => slot.slot === slotBefore.slot && slot.fill >= Math.min(slotBefore.need, slotBefore.fill + neededPoints))),
        { timeoutMs: 6_000, pollMs: 100 },
      );
      const after = usbAfterWait.state ?? await readUsbState(page);
      const runAfterWait = await waitState(
        page,
        readRunState,
        (state) => Boolean(state?.usbCooldowns?.[target.id] > 0),
        { timeoutMs: 6_000, pollMs: 100 },
      );
      const runAfter = runAfterWait.state ?? await readRunState(page);
      const slotAfter = after?.slots?.find((slot) => slot.slot === slotBefore.slot) ?? null;
      const expectedFill = Math.min(slotBefore.need, slotBefore.fill + neededPoints);
      const cooldownAfter = Number(runAfter?.usbCooldowns?.[target.id] ?? 0);
      result.after = {
        actionEnded: ended.ok,
        slot: slotAfter,
        fillDelta: (slotAfter?.fill ?? 0) - slotBefore.fill,
        expectedFill,
        usbCountBefore: usbBefore.count,
        usbCountAfter: after?.count ?? null,
        cooldown: cooldownAfter,
        runPointsBefore: runBefore.points,
        runPointsAfter: runAfter?.points ?? null,
        wantedBefore: runBefore.wanted,
        wantedAfter: runAfter?.wanted ?? null,
      };
      await shotEvidence(page, testInfo, result, "ROW-160-done.png");
      addStep(testInfo, result, "S2 破解完成结算与冷却回读", "settled", result.after);
      const usbSettled = Boolean(slotAfter
        && slotAfter.fill === expectedFill
        && (slotAfter.n === slotBefore.n)
        && (after?.count === usbBefore.count)
        && (after?.fillTotal === usbBefore.fillTotal + (expectedFill - slotBefore.fill)));
      expect(usbSettled, `动作完成后 USB fill 应按 n=${neededPoints} 增长且数量不变（before=${JSON.stringify(slotBefore)} after=${JSON.stringify(slotAfter)} count=${usbBefore.count}->${after?.count}）`).toBe(true); // A3
      expect(cooldownAfter, `完成破解后同一电脑应写入个人冷却 >0（run.usbCooldowns[${target.id}]=${cooldownAfter}）`).toBeGreaterThan(0); // A4
    } finally {
      if (usbSetup?.gmGranted) {
        const usbCleanup = await removeGmUsb(page, usbSetup.baselineCount)
          .catch((e) => ({ ok: false, action: "gmRemoveItem(usb,1)", error: String(e?.message ?? e).slice(0, 160) }));
        result.cleanupUsb = usbCleanup;
        addStep(testInfo, result, "S3 GM USB 回收归一", usbCleanup.ok ? "normalized" : "cleanup-failed", usbCleanup);
        if (!usbCleanup.ok) testInfo.annotations.push({ type: "text-check", description: `cleanup-usb: failed | ${JSON.stringify(usbCleanup).slice(0, 220)}` });
      }
      await finalizeSecurityCase(page, testInfo, result, identityBefore);
    }
  });
});
