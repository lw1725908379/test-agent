/**
 * ROW-162｜RN-1127-0139｜破解中途移动奖励不提前发。
 * S0：initSecurityCase → 检查新鲜 city_computer → 无可用 USB 时按授权 GM 发放 1 个（finally remove 归一）→
 *     找新鲜 city_computer + 可充能 USB → 合法站位 → 菜单「破解」可用；
 *     记录 USB slots/fill/count、个人冷却、run.points/wanted 基线。
 * S1：真实 E → 轮询 action.kind="hack" 且 0<t<dur 中途采样：fill/count/冷却未变。
 * S2：通过 findFarSpawnPoint/findFarStandPoint + tpToPoint（落点强校验，不用裸 gm.teleport）移动到距目标 >3.2m；
 *     轮询 action 消失（cancelAction 由 keep 半径触发）；断言 USB/冷却/积分与基线一致（无提前发奖）。
 * S3：回到原合法站位，重新 faceWithPrompt/读菜单确认「破解」可用；真实 E 再次进入 hack 读条（证明中断不锁死，
 *     且无持久进度）；随后再次移开取消动作，避免在清理前完成奖励并写入冷却。
 * 硬判据：①中途采样尚未发奖；②移开后动作取消且 USB/冷却/积分未变化；③重新站位可再次进入 hack 读条。
 * 源码口径：action.t 为已过时间；keep 回调按 interactionSurfaceDistSq ≤ (1.6+1.6)^2 判定，离开即 cancelAction，无持久进度字段。
 *          USB 物品定义无 minNotoriety；fillAccumulator 默认门槛 1，而 notorietyLevel 最低为 1，因此 USB 不受该门槛阻塞。
 * 证据：ROW-162-menu.png、ROW-162-mid.png、ROW-162-away.png、ROW-162-again-mid.png、ROW-162-cleanup.png、result.json。
 */
import { test, expect } from "../fixtures.mjs";
import {
  addStep, finalizeSecurityCase, initSecurityCase, saveResult, shotEvidence,
} from "../flows/security-case.mjs";
import {
  findHackableComputer, pressInteractE, prepareCityLootStand, readLootMenu, readPlayerPosition, readRunState,
  readUsbState, ensureUsbForCase, removeGmUsb, tpAwayFromTarget, waitForAction, waitForActionEnd, waitState,
} from "../flows/loot-interact.mjs";

const ROW_ID = "ROW-162";

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-162 破解中途移动奖励不提前发", () => {
  test("hack 中途离开交互范围应取消且不结算", async ({ game }, testInfo) => {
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
      if (!usbBefore?.fillable?.length) throw new Error( "data-precondition: 背包无 fill < need 的 USB 破解器");
      if (!runBefore) throw new Error( "data-precondition: city run oracle 不可用");
      const prepared = await prepareCityLootStand(page, target, { distance: 1.2 });
      if (!prepared.ok) {
        throw new Error( `data-precondition: ${prepared.reason?.includes("oracle-invalid") || prepared.reason?.includes("not-in-reach") ? "oracle-invalid" : "input"} 站位/菜单未就绪（${prepared.reason}）`);
      }
      const option = prepared.menu?.modelOption ?? null;
      result.target = { id: target.id, label: target.label, points: target.points };
      result.menu = { title: prepared.menu?.modelTitle, options: prepared.menu?.options ?? [] };
      await shotEvidence(page, testInfo, result, "ROW-162-menu.png");
      addStep(testInfo, result, "S0 破解菜单就绪", option?.text === "破解" && option.blocked == null ? "ready" : "not-ready", result.menu);
      expect(Boolean(option && option.text === "破解" && option.blocked == null), `破解菜单应为可用（options=${JSON.stringify(prepared.menu?.options ?? null)}）`).toBe(true); // A1

      await pressInteractE(page, { reason: `${ROW_ID}-press-E`, testInfo });
      const mid = await waitForAction(page, (action) => action?.kind === "hack" && Number(action.t) > 0 && Number(action.t) < Number(action.dur ?? 0), {
        timeoutMs: 3_000, pollMs: 60,
      });
      if (!mid.ok) throw new Error( "data-precondition: 输入门禁未进入 hack 读条（overlay/焦点或菜单选中异常）");
      const usbMid = await readUsbState(page);
      const runMid = await readRunState(page);
      await shotEvidence(page, testInfo, result, "ROW-162-mid.png");
      const midNoReward = Boolean(usbMid && usbMid.fillTotal === usbBefore.fillTotal && usbMid.count === usbBefore.count
        && Number(runMid?.usbCooldowns?.[target.id] ?? 0) === 0);
      result.mid = {
        action: mid.state?.action ?? null,
        usbBefore: { fillTotal: usbBefore.fillTotal, count: usbBefore.count },
        usbMid: { fillTotal: usbMid?.fillTotal ?? null, count: usbMid?.count ?? null },
        cooldown: runMid?.usbCooldowns?.[target.id] ?? 0,
        points: runMid?.points ?? null,
      };
      addStep(testInfo, result, "S1 破解中途采样", midNoReward ? "not-settled" : "unexpected-settlement", result.mid);
      expect(midNoReward, `破解中途不得提前结算奖励/冷却（before=${JSON.stringify(result.mid.usbBefore)} mid=${JSON.stringify(result.mid.usbMid)} cd=${result.mid.cooldown}）`).toBe(true); // A2

      const away = await tpAwayFromTarget(page, target, { minDist: 5.5 });
      result.away = { ok: away.ok, reason: away.reason ?? null, far: away.far ?? null, pos: away.pos ?? null, distToTarget: away.distToTarget ?? null };
      if (!away.ok) throw new Error( `data-precondition: 无法用合法落点离开交互范围（${away.reason ?? "unknown"}）`);
      const ended = await waitForActionEnd(page, { timeoutMs: 3_000, pollMs: 80 });
      const usbAfterCancel = await readUsbState(page);
      const runAfterCancel = await readRunState(page);
      const pointsAfterCancel = Number(runAfterCancel?.points ?? 0);
      const cooldownAfterCancel = Number(runAfterCancel?.usbCooldowns?.[target.id] ?? 0);
      result.afterCancel = {
        actionGone: ended.ok,
        usb: { fillTotal: usbAfterCancel?.fillTotal ?? null, count: usbAfterCancel?.count ?? null },
        pointsBefore: runBefore.points,
        pointsAfter: pointsAfterCancel,
        cooldown: cooldownAfterCancel,
      };
      await shotEvidence(page, testInfo, result, "ROW-162-away.png");
      addStep(testInfo, result, "S2 移开取消动作并回读", ended.ok ? "cancelled" : "action-still-present", result.afterCancel);
      const cancelNoReward = Boolean(ended.ok
        && usbAfterCancel
        && usbAfterCancel.fillTotal === usbBefore.fillTotal
        && usbAfterCancel.count === usbBefore.count
        && pointsAfterCancel === runBefore.points
        && cooldownAfterCancel === 0
        && Number(runAfterCancel?.wanted ?? 0) === runBefore.wanted);
      expect(cancelNoReward, `移开后应取消动作且不写冷却/不增加充能/不改 points（actionGone=${ended.ok} usb=${JSON.stringify(usbBefore.fillTotal)}->${usbAfterCancel?.fillTotal} points=${runBefore.points}->${pointsAfterCancel} cd=${cooldownAfterCancel}）`).toBe(true); // A3

      const again = await prepareCityLootStand(page, target, { distance: 1.2 });
      if (!again.ok) throw new Error( `data-precondition: 返回原站位失败（${again.reason ?? "unknown"}）`);
      const againOption = again.menu?.modelOption ?? null;
      const againReady = Boolean(againOption && againOption.text === "破解" && againOption.blocked == null);
      await pressInteractE(page, { reason: `${ROW_ID}-again-E`, testInfo });
      const againMid = await waitForAction(page, (action) => action?.kind === "hack" && Number(action.t) > 0 && Number(action.t) < Number(action.dur ?? 0), {
        timeoutMs: 3_000, pollMs: 60,
      });
      await shotEvidence(page, testInfo, result, "ROW-162-again-mid.png");
      result.again = { menuReady: againReady, options: again.menu?.options ?? [], action: againMid.state?.action ?? null };
      addStep(testInfo, result, "S3 重新站位再次进入 hack 读条", againMid.ok ? "restarted" : "not-restarted", result.again);
      expect(Boolean(againReady && againMid.ok), `返回站位后应可再次进入 hack 读条（menu=${JSON.stringify(again.menu?.options ?? null)} action=${JSON.stringify(againMid.state?.action ?? null)}）`).toBe(true); // A4

      const awayAgain = await tpAwayFromTarget(page, target, { minDist: 5.5 });
      if (awayAgain.ok) await waitForActionEnd(page, { timeoutMs: 3_000, pollMs: 80 });
    } finally {
      if (usbSetup?.gmGranted) {
        const usbCleanup = await removeGmUsb(page, usbSetup.baselineCount)
          .catch((e) => ({ ok: false, action: "gmRemoveItem(usb,1)", error: String(e?.message ?? e).slice(0, 160) }));
        result.cleanupUsb = usbCleanup;
        addStep(testInfo, result, "S4 GM USB 回收归一", usbCleanup.ok ? "normalized" : "cleanup-failed", usbCleanup);
        if (!usbCleanup.ok) testInfo.annotations.push({ type: "text-check", description: `cleanup-usb: failed | ${JSON.stringify(usbCleanup).slice(0, 220)}` });
      }
      await finalizeSecurityCase(page, testInfo, result, identityBefore);
    }
  });
});
