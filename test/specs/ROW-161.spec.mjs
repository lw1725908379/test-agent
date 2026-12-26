/**
 * ROW-161｜RN-1127-0138｜重复破解同一台电脑。
 * S0：initSecurityCase → 检查新鲜 city_computer → 无可用 USB 时按授权 GM 发放 1 个（finally remove 归一）→
 *     找新鲜 city_computer + 可充能 USB → 合法站位 → 菜单唯一「破解」option 可用。
 * S1：真实 E 完成一次破解，轮询 action.kind="hack" 并等动作结束；记录完成后的 USB/冷却/积分。
 * S2：回读同一电脑的菜单模型：唯一「破解」option 存在，但 blocked 为冷却提示（/冷却中|剩余/）；
 *     DOM 是否可见 disabled 仅记录（city_computer 不在 menusFor 全 blocked 隐藏列表）。
 * S3：真实 E 后短窗口采样：不得出现新的 hack 动作，USB fill/count 与 cooldown 不得变化（不重复发奖）。
 * 硬判据：①首次破解完成且写入冷却；②再次打开同机菜单 blocked 为冷却文案；③重复按 E 不产生 hack 动作/不重复发奖；
 *        ④冷却仍 >0 且未被本次按 E 重置。
 * 源码口径差异：CSV 写「破解选项不可用或提示空」，源码实际返回冷却 blocked 文案并保留 option；以源码为准。
 *          USB 物品定义无 minNotoriety；fillAccumulator 默认门槛 1，而 notorietyLevel 最低为 1，因此 USB 不受该门槛阻塞。
 * 证据：ROW-161-first-menu.png、ROW-161-after-first.png、ROW-161-repeat-menu.png、ROW-161-repeat-sample.png、ROW-161-cleanup.png、result.json。
 */
import { test, expect } from "../fixtures.mjs";
import {
  addStep, finalizeSecurityCase, initSecurityCase, saveResult, shotEvidence,
} from "../flows/security-case.mjs";
import {
  findHackableComputer, pressInteractE, prepareCityLootStand, readLootMenu, readRunState,
  readUsbState, ensureUsbForCase, removeGmUsb, waitForAction, waitForActionEnd, waitState,
} from "../flows/loot-interact.mjs";

const ROW_ID = "ROW-161";

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-161 重复破解同一台电脑", () => {
  test("同机冷却期间重复 E 不再次破解/发奖", async ({ game }, testInfo) => {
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
      const firstOption = prepared.menu?.modelOption ?? null;
      result.target = { id: target.id, label: target.label, points: target.points };
      result.firstMenu = { title: prepared.menu?.modelTitle, options: prepared.menu?.options ?? [] };
      await shotEvidence(page, testInfo, result, "ROW-161-first-menu.png");
      addStep(testInfo, result, "S0 首次破解菜单", firstOption?.text === "破解" && !firstOption?.blocked ? "ready" : "blocked", result.firstMenu);
      expect(Boolean(firstOption && firstOption.text === "破解" && firstOption.blocked == null), `首次菜单应为可用「破解」（options=${JSON.stringify(prepared.menu?.options ?? null)}）`).toBe(true); // A1

      await pressInteractE(page, { reason: `${ROW_ID}-first-E`, testInfo });
      const hack = await waitForAction(page, (action) => action?.kind === "hack", { timeoutMs: 3_000, pollMs: 60 });
      if (!hack.ok) throw new Error( "data-precondition: 首次按 E 未进入 hack 读条（overlay/焦点或菜单选中异常）");
      const ended = await waitForActionEnd(page, { timeoutMs: 6_000, pollMs: 100 });
      const slotBeforeHack = usbBefore.fillable[0];
      const settledUsb = await waitState(
        page,
        readUsbState,
        (state) => Number(state?.slots?.find((slot) => slot.slot === slotBeforeHack.slot)?.fill ?? 0) > Number(slotBeforeHack.fill ?? 0),
        { timeoutMs: 6_000, pollMs: 100 },
      );
      const settledRun = await waitState(
        page,
        readRunState,
        (state) => Number(state?.usbCooldowns?.[target.id] ?? 0) > 0,
        { timeoutMs: 6_000, pollMs: 100 },
      );
      const usbAfterFirst = settledUsb.state ?? await readUsbState(page);
      const runAfterFirst = settledRun.state ?? await readRunState(page);
      const cooldownAfterFirst = Number(runAfterFirst?.usbCooldowns?.[target.id] ?? 0);
      result.first = {
        actionEnded: ended.ok,
        usb: usbAfterFirst,
        cooldown: cooldownAfterFirst,
        points: runAfterFirst?.points ?? null,
      };
      await shotEvidence(page, testInfo, result, "ROW-161-after-first.png");
      addStep(testInfo, result, "S1 首次破解结算", "settled", result.first);
      expect(cooldownAfterFirst, `首次完成后同一电脑个人冷却应 >0（got ${cooldownAfterFirst}）`).toBeGreaterThan(0); // A2

      const repeatMenu = await readLootMenu(page, target.id);
      const repeatOption = repeatMenu.modelOption;
      const repeatBlockedIsCooldown = Boolean(repeatMenu.modelReady
        && repeatMenu.options?.length === 1
        && repeatOption?.text === "破解"
        && /冷却中|剩余/.test(String(repeatOption?.blocked ?? "")));
      result.repeatMenu = {
        modelReady: repeatMenu.modelReady,
        title: repeatMenu.modelTitle,
        options: repeatMenu.options,
        domVisible: repeatMenu.visible,
        domOptions: repeatMenu.domOptions,
      };
      await shotEvidence(page, testInfo, result, "ROW-161-repeat-menu.png");
      addStep(testInfo, result, "S2 冷却期菜单模型", repeatBlockedIsCooldown ? "blocked" : "unexpected", result.repeatMenu);
      expect(repeatBlockedIsCooldown, `冷却期菜单应保留「破解」option 但 blocked 为冷却提示（model=${JSON.stringify(repeatMenu.options ?? null)}）`).toBe(true); // A3

      const fillBeforeRepeat = Number(usbAfterFirst?.fillTotal ?? 0);
      const countBeforeRepeat = Number(usbAfterFirst?.count ?? 0);
      await pressInteractE(page, { reason: `${ROW_ID}-repeat-E`, testInfo });
      const repeatHack = await waitForAction(page, (action) => action?.kind === "hack", { timeoutMs: 900, pollMs: 60 });
      const usbAfterRepeat = await readUsbState(page);
      const runAfterRepeat = await readRunState(page);
      const cooldownAfterRepeat = Number(runAfterRepeat?.usbCooldowns?.[target.id] ?? 0);
      result.repeat = {
        startedHack: repeatHack.ok,
        usbBefore: { fillTotal: fillBeforeRepeat, count: countBeforeRepeat },
        usbAfter: { fillTotal: usbAfterRepeat?.fillTotal ?? null, count: usbAfterRepeat?.count ?? null },
        cooldownBefore: cooldownAfterFirst,
        cooldownAfter: cooldownAfterRepeat,
      };
      await shotEvidence(page, testInfo, result, "ROW-161-repeat-sample.png");
      addStep(testInfo, result, "S3 冷却期重复 E 采样", repeatHack.ok ? "unexpected-action" : "ignored", result.repeat);
      const repeatNoSideEffect = Boolean(!repeatHack.ok
        && Number(usbAfterRepeat?.fillTotal ?? -1) === fillBeforeRepeat
        && Number(usbAfterRepeat?.count ?? -1) === countBeforeRepeat
        && cooldownAfterRepeat > 0
        && cooldownAfterRepeat <= cooldownAfterFirst);
      expect(repeatNoSideEffect, `冷却期重复 E 不应启动 hack / 增加 fill / 重置冷却（started=${repeatHack.ok} fill=${fillBeforeRepeat}->${usbAfterRepeat?.fillTotal} cd=${cooldownAfterFirst}->${cooldownAfterRepeat}）`).toBe(true); // A4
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
