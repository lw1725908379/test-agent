/**
 * ROW-174 RN-1127-0335~0336｜测试保留键及aimMode未绑定处理 / 核对逗号视角、O邮件、[单机帮派、C蹲下及聊天焦点
 * 一句话目的：在 U 设置键位表实测保留键（方向键/F6/F8–F10/反斜杠/Esc）不可绑定与冲突键弹窗+恢复默认，记录逗号/aimMode 现状；核对当前键位表映射（C 蹲下/O 邮件/L 帮派，按源码）并验证聊天输入焦点不触发动作键与菜单键。步骤链：S0 前置 → S1 保留键 → S2 冲突+恢复默认 → S3 aimMode/逗号记录 → S4 映射核对 → S5 聊天焦点 → Z 收尾恢复。WI DEV-B01-08 batch=B01。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次前置：initTestEnv(motel, force:false, ensureOnFoot:true) → closeIntro → ensureInput；设置与聊天是面板/overlay，不需要 TP/步行；
 *   - 键位状态双源：localStorage["robrun.keymap.v1"]（产品 ui-shared/keymap.ts:8）+ 设置页 [data-action-id] 键帽/捕获态；
 *   - 保留键尝试/冲突/恢复默认全部走产品 UI（click 键帽 → keyboard.press → capturing 回读 → 冲突弹窗 [data-role] → .rn-pc-keybind-reset-all），不写 localStorage 伪造；
 *   - 硬断言只读产品状态：键位覆盖不变、冲突弹窗存在、确认后 force 绑定生效、恢复默认覆盖清空、键帽与运行时覆盖一致、聊天输入 value/focused、身份/蹲下/动作/开火时刻/可见面板/位移不变；
 *   - 文案（保留键 toast、冲突弹窗正文、aimMode 说明）只记 info/steps；「toast 出现」作为提示可见独立硬判据（保留键提示）；
 *   - 当前源码无 aimMode 动作且无逗号视角动作、帮派键为 L（旧 CSV 写 `[` 单机帮派）——按源码记录差异，不伪造存在性；
 *   - 进入时快照键位覆盖，finally 无条件恢复基线并关面板，截图/落盘后统一断言。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(motel,{force:false,ensureOnFoot:true})；closeIntro；ensureInput
 *      动作：按 U 打开设置（默认控制设置页）→ 等 [data-rn-component="keybind-table"] 与 [data-action-id="crouch"] 可见
 *      断言：设置面板/键位表可见（不满足 → 记 failed 步骤并抛错，零 skip）
 *      证据：00-settings-before.png
 *      结果：快照基线覆盖 originalOverrides
 *   S1 RN-1127-0335 保留键尝试
 *      前置：键位表可见；crouch 当前键帽=expectedCapOf(crouch, 基线覆盖)
 *      动作：逐项点 crouch 键帽进入 capturing → 按 ArrowUp/ArrowDown/ArrowLeft/ArrowRight/F6/F8/F9/F10/Backslash/Escape → 等 capturing=false 并采集 subtitles-bar toast
 *      断言：① 每次尝试后 crouch 覆盖与键帽保持基线值（不变）② 至少一次保留键提示 toast 出现（/保留键|reserved/i）
 *      证据：01-reserved-keys.png（F6 尝试后）
 *      结果：无覆盖写入（Esc 为取消捕获，按源码 keybind-table/index.ts:259-262 记录 info）
 *   S2 RN-1127-0335 冲突键提示与恢复默认
 *      前置：先点「全部恢复默认键位」得到干净默认键位（crouch C / melee V）
 *      动作：点 crouch 键帽 → 按 KeyV（与 melee 默认 V 冲突）→ 等冲突确认弹窗（duty-confirm-dialog）→ 截图 02-conflict-dialog.png → 点取消 → 回读；再次点 crouch 键帽 → 按 KeyV → 点确认（重置）→ 回读；点 .rn-pc-keybind-reset-all → 回读
 *      断言：① 弹窗出现且含 confirm/cancel ② 取消后覆盖为空、crouch 键帽 C ③ 确认后 crouch override=KeyV、melee override=""（清空被冲突动作）④ 全部恢复默认后覆盖为空、crouch C、melee V
 *      证据：02-conflict-dialog.png、03-conflict-confirmed.png、04-reset-default.png
 *      结果：键位回到默认，后续映射核对基线干净
 *   S3 RN-1127-0335 逗号/aimMode 记录（info）
 *      前置：S2 后键位为默认
 *      动作：读键位表全部动作锚点与覆盖：aimMode 行/覆盖、Comma 覆盖、键帽显示 "," 的动作列表
 *      断言：仅记录（info）：当前源码 controls.ts 无 aimMode、无默认逗号动作；若旧档有冲突覆盖按重置方式记录
 *      证据：复用 04-reset-default.png
 *      结果：summary.observed.aimMode 写入
 *   S4 RN-1127-0336 键位映射核对
 *      前置：默认键位 + 键位表可见
 *      动作：滚动到「其他」分组（menu.gang 行）截图；读 crouch/menu.mail/menu.gang/menu.map/menu.settings/menu.chat 键帽并与 expectedCapOf 推导比对
 *      断言：全部键帽与运行时覆盖推导一致（mismatch=[]；旧 CSV `[` 帮派键按源码 L 记录 info；无逗号视角动作记录 info）
 *      证据：05-keymap-other.png
 *      结果：RN-1127-0335 行记 executed
 *   S5 RN-1127-0336 聊天焦点
 *      前置：关闭设置面板；聊天可打开且输入框可用（未禁言/未组队才可用则记 failed 并抛错）
 *      动作：Enter 打开聊天（openChat）→ waitChatFocused → 截 06-chat-open.png → 读 before 状态 → typeChat("ecvtmu")（动作键 E/C/V/T + 菜单键 M/U）→ 读 after 状态 → 截 07-chat-typed.png → closeChat
 *      断言：① 输入框 value==="ecvtmu" 且 focused=true ② identity/masked/crouched/actionKind/lastShotT 不变 ③ 位移<0.1m ④ 可见面板仅 ["chat"]（未弹 map/settings）⑤ 关闭后 chat.open=false 且无 esc-menu
 *      证据：06-chat-open.png、07-chat-typed.png
 *      结果：RN-1127-0336 行记 executed；末尾 unmetRows===[] 守卫
 *   Z 收尾
 *      动作：关弹窗/面板/聊天/escm；恢复键位基线（空基线→全部恢复默认；非空→按基线重绑）；截 08-restored.png；attach steps + result.json
 *      断言：截图完整性（assert.json 列出的截图存在且 >1KB）+ unmetRows 为空
 *
 * 前置 / 失败归因条件（全部 前置未满足；按 kind 分组；整链前置失败直接抛错，零 skip）：
 *   - scene：initTestEnv(motel) 失败或 locId 非 motel
 *   - state：键位表键帽与运行时覆盖推导不一致（产品改键链路异常）；聊天输入被禁言/频道限制 disabled
 *   - input：ensureInput 失败；设置面板/键位表打不开；设置面板关不掉；聊天面板/输入框打不开或未聚焦
 *   - inventory：不消耗（只读 UI，无 GM 物品）
 *
 * 资源预算：无一次性资源（只读 UI；不消耗门/容器/掉落/存档槽；键位覆盖只做临时尝试并在 S2/收尾恢复基线；无 GM）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-settings-before.png、01-reserved-keys.png、02-conflict-dialog.png、03-conflict-confirmed.png、
 *   04-reset-default.png、05-keymap-other.png、06-chat-open.png、07-chat-typed.png、08-restored.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：约 60–120 秒（前置 15–35s；键位尝试+冲突+恢复 ~20s；映射 ~3s；聊天 ~10s；收尾 ~5s；test.setTimeout 300s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { openChat, waitChatFocused, typeChat, closeChat } from "../flows/chat.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  KEYBIND_DEFAULTS, MAPPING_ACTIONS, RESERVED_KEY_ATTEMPTS, CONFLICT_PAIR, CHAT_TYPED_TEXT,
  openSettingsKeybind, closePanelById, closeEscMenu, readEscMenuOpen, readKeybindTable, attemptRebindKey,
  clickConfirmDialogAction, clickResetAll, expectedCapOf, restoreKeymapBaseline, readFocusGameState,
} from "../flows/b01-dev-b01-08.mjs";

const CASE_ID = "ROW-174";
const SCENE_ID = "motel";
const CASE_IDS = ["RN-1127-0335", "RN-1127-0336"];
const steps = [];
const shots = [];
const summary = { wi: "DEV-B01-08", rows: {}, gm: [], observed: {} };

const aimInfoSummary = (info) => {
  if (!info) return null;
  return {
    aimModeRowExists: info.aimModeRowExists,
    aimModeOverride: info.aimModeOverride,
    commaOverrides: info.commaOverrides,
    rowsWithCommaCap: info.rowsWithCommaCap,
    actionsCount: info.actionsCount,
  };
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, name: "RN-1127-0335~0336｜测试保留键及aimMode未绑定处理 / 核对逗号视角、O邮件、[单机帮派、C蹲下及聊天焦点",
      module: "载具与驾驶体验",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)), summary,
    }, null, 2));
  } catch { /* ignore */ }
};
const attachSteps = async (testInfo) => {
  await testInfo.attach("steps", {
    body: Buffer.from(JSON.stringify({ steps, summary, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2)),
    contentType: "application/json",
  }).catch(() => undefined);
};
const log = (...a) => console.log(new Date().toISOString(), "[chain]", ...a);
const addStep = (testInfo, name, status, message) => {
  name = humanStepName(name);
  message = humanStepMessage(message);
  steps.push({ name, status, message, durationMs: null });
  log(`步骤 ${steps.length} ${status} ${name} | ${message}`);
  saveResult(testInfo);
};
const rowFailed = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "failed", kind, reason };
  addStep(testInfo, id, "failed", `前置未满足(${kind}): ${reason}`);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-174｜地图设置改键与收尾", () => {
  test("RN-1127-0335~0336｜测试保留键及aimMode未绑定处理 / 核对逗号视角、O邮件、[单机帮派、C蹲下及聊天焦点", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    saveResult(testInfo);
    let originalOverridesRaw = null;
    let originalOverrides = {};
    const observed = summary.observed;

    const shot = async (name, label) => {
      const file = testInfo.outputPath(name);
      let size = 0;
      for (let i = 0; i < 2; i += 1) {
        await page.screenshot({ path: file }).catch(() => undefined);
        try { size = fs.statSync(file).size; } catch { size = 0; }
        if (size > 1_000) break;
        await page.waitForTimeout(300);
      }
      shots.push({ name, label, path: file, size });
      if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
      saveResult(testInfo);
      log("shot", name, `${size}B`);
      if (size <= 1_000) throw new Error(`证据截图异常：${name}（${size} 字节）`);
      return size;
    };

    try {
      await test.step("S0 场景与键位表前置", async () => {
        const init = await initTestEnv(page, SCENE_ID, { resetStory: false, force: false, ensureOnFoot: true, testInfo, why: "ROW-174" });
        addStep(testInfo, "S0 场景就绪", init.ok ? "passed" : "failed", `场景=${SCENE_ID} 方式=${init.scene?.how ?? "无"} 原因=${init.reason ?? "无"}`);
        if (!init.ok) {
          for (const id of CASE_IDS) rowFailed(testInfo, id, "scene", `initTestEnv(${SCENE_ID}) 失败：${init.reason ?? "unknown"}`);
          throw new Error(`data-precondition: 环境初始化失败（${init.reason ?? "unknown"}）`);
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) {
          for (const id of CASE_IDS) rowFailed(testInfo, id, "input", `输入被阻塞：${ub.reason ?? ub.overlay?.state ?? "unknown"}`);
          throw new Error(`data-precondition: 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
        }
        const opened = await openSettingsKeybind(page, { testInfo, reason: "ROW-174" });
        addStep(testInfo, "S0 打开设置键位表", opened.ok ? "passed" : "failed", `方式=${opened.via} 可见=${opened.snapshot?.tableVisible ?? false} 行数=${opened.snapshot?.rowCount ?? 0}`);
        if (!opened.ok) {
          for (const id of CASE_IDS) rowFailed(testInfo, id, "input", `设置面板/键位表无法打开（via=${opened.via}）`);
          throw new Error(`data-precondition: 设置键位表无法打开（via=${opened.via}）`);
        }
        originalOverridesRaw = opened.snapshot.overridesRaw;
        originalOverrides = opened.snapshot.overrides ?? {};
        observed.originalOverrides = originalOverrides;
        observed.baselineCrouchCap = opened.snapshot.rows?.crouch?.text ?? null;
        await shot("00-settings-before.png", "设置页键位表初始");
      });

      let reservedMismatches = [];
      let reservedToastCount = 0;
      await test.step("S1 保留键尝试", async () => {
        const expectedCrouchCap = expectedCapOf(CONFLICT_PAIR.actionId, originalOverrides);
        const expectedCrouchOverride = Object.prototype.hasOwnProperty.call(originalOverrides, CONFLICT_PAIR.actionId)
          ? originalOverrides[CONFLICT_PAIR.actionId] : null;
        const results = [];
        for (const att of RESERVED_KEY_ATTEMPTS) {
          const r = await attemptRebindKey(page, CONFLICT_PAIR.actionId, att.key);
          const row = r.after?.rows?.[CONFLICT_PAIR.actionId] ?? null;
          const overrideNow = r.after?.overrides && Object.prototype.hasOwnProperty.call(r.after.overrides, CONFLICT_PAIR.actionId)
            ? r.after.overrides[CONFLICT_PAIR.actionId] : null;
          const toastsNow = r.toastsNow ?? [];
          const hasReservedToast = toastsNow.some((t) => /保留键|reserved/i.test(t));
          if (hasReservedToast) reservedToastCount += 1;
          const unchanged = Boolean(row) && r.captured === true && row.capturing === false
            && overrideNow === expectedCrouchOverride && row.text === expectedCrouchCap;
          results.push({
            key: att.key, captured: r.captured, cancelled: r.cancelled, capturingAfter: row?.capturing ?? null,
            capAfter: row?.text ?? null, overrideAfter: overrideNow, unchanged, toastSeen: hasReservedToast, toastsNow,
          });
          if (!unchanged) {
            reservedMismatches.push({ key: att.key, expectedCap: expectedCrouchCap, actualCap: row?.text ?? null, expectedOverride: expectedCrouchOverride, actualOverride: overrideNow, captured: r.captured });
          }
          if (att.key === "F6") await shot("01-reserved-keys.png", "保留键 F6 尝试后提示");
        }
        observed.reserved = results;
        observed.escCaptureCancelled = Boolean(results.find((x) => x.key === "Escape")?.cancelled);
        addStep(testInfo, "S1 保留键尝试", reservedMismatches.length === 0 ? "passed" : "failed",
          `尝试次数=${results.length} 提示出现次数=${reservedToastCount} 键位变化数=${reservedMismatches.length} Esc取消捕获=${observed.escCaptureCancelled ? "是" : "否"}`);
        expect(reservedMismatches, "保留键尝试不应改变原键位覆盖/键帽").toEqual([]); // A1
        expect(reservedToastCount, "保留键尝试应出现系统保留键提示（subtitle toast）").toBeGreaterThan(0); // A2
      });

      let conflictObserved = null;
      let cancelAction = null;
      let afterCancel = null;
      let afterConfirm = null;
      let afterResetAll = null;
      await test.step("S2 冲突键提示与恢复默认", async () => {
        const preReset = await clickResetAll(page);
        observed.preResetOk = preReset.ok;
        const first = await attemptRebindKey(page, CONFLICT_PAIR.actionId, CONFLICT_PAIR.key);
        conflictObserved = first.dialog;
        observed.conflictDialog = first.dialog;
        observed.conflictToastText = (first.toastsNow ?? []).slice(-3);
        if (first.dialog) await shot("02-conflict-dialog.png", "改键冲突确认弹窗");
        if (first.dialog?.hasCancel) {
          // 产品 confirmDialog 取消是 ESC 热键（无 [data-role="cancel"] 按钮），flow 内按真实按钮/ESC 兜底
          cancelAction = await clickConfirmDialogAction(page, "cancel");
          afterCancel = await readKeybindTable(page);
          observed.cancelAction = cancelAction;
          observed.afterCancel = { overrides: afterCancel?.overrides ?? null, crouch: afterCancel?.rows?.[CONFLICT_PAIR.actionId]?.text ?? null, melee: afterCancel?.rows?.[CONFLICT_PAIR.conflictActionId]?.text ?? null, dialogOpen: Boolean(afterCancel?.dialog) };
        }
        const second = await attemptRebindKey(page, CONFLICT_PAIR.actionId, CONFLICT_PAIR.key);
        observed.secondDialog = second.dialog;
        if (second.dialog?.hasConfirm) {
          await clickConfirmDialogAction(page, "confirm");
          afterConfirm = await readKeybindTable(page);
          observed.afterConfirm = {
            overrides: afterConfirm?.overrides ?? null,
            crouch: afterConfirm?.rows?.[CONFLICT_PAIR.actionId]?.text ?? null,
            melee: afterConfirm?.rows?.[CONFLICT_PAIR.conflictActionId]?.text ?? null,
          };
          await shot("03-conflict-confirmed.png", "冲突确认后键位");
        }
        const reset2 = await clickResetAll(page);
        afterResetAll = reset2.snapshot ?? await readKeybindTable(page);
        observed.afterResetAll = {
          ok: reset2.ok,
          overrides: afterResetAll?.overrides ?? null,
          crouch: afterResetAll?.rows?.[CONFLICT_PAIR.actionId]?.text ?? null,
          melee: afterResetAll?.rows?.[CONFLICT_PAIR.conflictActionId]?.text ?? null,
        };
        await shot("04-reset-default.png", "全部恢复默认键位后");
        const conflictProblems = [];
        if (!first.dialog?.hasConfirm || !first.dialog?.hasCancel) conflictProblems.push("first-dialog-missing");
        if (afterCancel) {
          if (cancelAction && cancelAction.ok !== true) conflictProblems.push(`cancel-action-failed:${cancelAction.reason ?? cancelAction.via ?? "unknown"}`);
          if (Object.keys(afterCancel.overrides ?? {}).length !== 0) conflictProblems.push("cancel-wrote-overrides");
          if (afterCancel.rows?.[CONFLICT_PAIR.actionId]?.text !== "C") conflictProblems.push(`cancel-crouch-cap=${afterCancel.rows?.[CONFLICT_PAIR.actionId]?.text ?? "无"}`);
          if (afterCancel.dialog) conflictProblems.push("cancel-dialog-still-open");
        } else {
          conflictProblems.push("cancel-not-observed");
        }
        if (!second.dialog?.hasConfirm) conflictProblems.push("second-dialog-missing");
        if (afterConfirm) {
          if (afterConfirm.overrides?.[CONFLICT_PAIR.actionId] !== CONFLICT_PAIR.key) conflictProblems.push(`confirm-crouch-override=${afterConfirm.overrides?.[CONFLICT_PAIR.actionId] ?? "无"}`);
          if (afterConfirm.overrides?.[CONFLICT_PAIR.conflictActionId] !== "") conflictProblems.push(`confirm-melee-override=${afterConfirm.overrides?.[CONFLICT_PAIR.conflictActionId] ?? "无"}`);
        } else {
          conflictProblems.push("confirm-not-observed");
        }
        if (afterResetAll) {
          if (Object.keys(afterResetAll.overrides ?? {}).length !== 0) conflictProblems.push("reset-left-overrides");
          if (afterResetAll.rows?.[CONFLICT_PAIR.actionId]?.text !== "C") conflictProblems.push(`reset-crouch-cap=${afterResetAll.rows?.[CONFLICT_PAIR.actionId]?.text ?? "无"}`);
          if (afterResetAll.rows?.[CONFLICT_PAIR.conflictActionId]?.text !== "V") conflictProblems.push(`reset-melee-cap=${afterResetAll.rows?.[CONFLICT_PAIR.conflictActionId]?.text ?? "无"}`);
        } else {
          conflictProblems.push("reset-not-observed");
        }
        observed.conflictProblems = conflictProblems;
        addStep(testInfo, "S2 冲突与恢复默认",
          conflictProblems.length === 0 ? "passed" : "failed",
          `冲突弹窗=${conflictObserved ? "出现" : "未出现"} 取消后蹲下=${observed.afterCancel?.crouch ?? "无"} 确认后蹲下=${observed.afterConfirm?.crouch ?? "无"} 恢复默认后覆盖数=${Object.keys(afterResetAll?.overrides ?? {}).length} 蹲下=${observed.afterResetAll.crouch ?? "无"} 近战=${observed.afterResetAll.melee ?? "无"} 问题数=${conflictProblems.length}`);
        expect(conflictProblems, "冲突弹窗/取消/确认重置/恢复默认应满足产品键位语义").toEqual([]); // A3
      });

      await test.step("S3 逗号与 aimMode 现状记录", async () => {
        const snap = afterResetAll ?? await readKeybindTable(page);
        const rowCaps = Object.entries(snap?.rows ?? {}).map(([id, row]) => ({ id, text: row?.text ?? "" }));
        const anyCommaCap = rowCaps.filter((x) => x.text === "," || x.text === "Comma");
        observed.aimMode = {
          aimModeRowExists: Boolean(snap?.aimModeRowExists),
          aimModeOverride: snap?.aimModeOverride ?? null,
          commaOverrides: snap?.commaOverrides ?? [],
          rowsWithCommaCap: anyCommaCap,
          actionsCount: snap?.rowCount ?? 0,
          sourceNote: "controls.ts:128-134 保留键表；controls.ts 全表无 aimMode 动作；keymap.ts:76 仅键帽映射 Comma",
        };
        addStep(testInfo, "S3 逗号与aimMode记录", "passed",
          `aimMode行=${observed.aimMode.aimModeRowExists ? "存在" : "不存在"} aimMode覆盖=${observed.aimMode.aimModeOverride ?? "无"} 逗号覆盖数=${observed.aimMode.commaOverrides.length} 逗号键帽行数=${anyCommaCap.length} 动作数=${observed.aimMode.actionsCount}`);
      });

      let mappingMismatch = [];
      await test.step("S4 键位映射核对", async () => {
        const gangRow = page.locator('#ui .panel[data-panel="settings"] button[data-action-id="menu.gang"]').first();
        if (await gangRow.count().catch(() => 0)) {
          await gangRow.scrollIntoViewIfNeeded({ timeout: 2_500 }).catch(() => undefined);
        }
        await shot("05-keymap-other.png", "键位表其他分组（邮件/帮派）");
        const snap = await readKeybindTable(page);
        const rowsOut = {};
        mappingMismatch = [];
        for (const id of MAPPING_ACTIONS) {
          const row = snap?.rows?.[id] ?? null;
          const expectedCap = expectedCapOf(id, snap?.overrides ?? {});
          const actualCap = row?.text ?? null;
          rowsOut[id] = { expectedCap, actualCap, unbound: row?.unbound ?? null, override: snap?.overrides?.[id] ?? null };
          if (!row || actualCap !== expectedCap) mappingMismatch.push({ id, expectedCap, actualCap, missing: !row });
        }
        observed.mapping = {
          rows: rowsOut,
          defaults: KEYBIND_DEFAULTS,
          gangNote: "CSV 写 [ 单机帮派；当前在线源码 controls.ts:109 menu.gang=KeyL（全场景帮派窗口）",
          commaNote: "当前键位表无逗号视角动作（aimMode 已不在 controls.ts）",
        };
        addStep(testInfo, "S4 键位映射核对", mappingMismatch.length === 0 ? "passed" : "failed",
          `动作数=${MAPPING_ACTIONS.length} 蹲下=${rowsOut.crouch?.actualCap ?? "无"} 邮件=${rowsOut["menu.mail"]?.actualCap ?? "无"} 帮派=${rowsOut["menu.gang"]?.actualCap ?? "无"} 地图=${rowsOut["menu.map"]?.actualCap ?? "无"} 设置=${rowsOut["menu.settings"]?.actualCap ?? "无"} 聊天=${rowsOut["menu.chat"]?.actualCap ?? "无"} 不一致数=${mappingMismatch.length}`);
        summary.rows["RN-1127-0335"] = {
          status: "executed",
          expected: "保留键不可绑定且键位不变；冲突提示后可恢复默认；逗号/aimMode 按实际记录",
          actual: {
            reservedMismatches: reservedMismatches.length,
            reservedToastCount,
            conflictDialog: Boolean(conflictObserved?.hasConfirm),
            afterConfirm: observed.afterConfirm,
            afterResetAll: observed.afterResetAll,
            aimMode: aimInfoSummary(observed.aimMode),
          },
        };
        saveResult(testInfo);
        expect(mappingMismatch, "键位表键帽应与运行时键位一致（无覆盖时为默认键）").toEqual([]); // A5
      });

      let beforeState = null;
      let afterState = null;
      let typed = null;
      let closedChat = null;
      let escMenuAfterChat = null;
      let escMenuAfterCleanup = null;
      await test.step("S5 聊天焦点不触发动作", async () => {
        const closedSettings = await closePanelById(page, "settings");
        await closeEscMenu(page);
        beforeState = await readFocusGameState(page);
        if (!closedSettings || !beforeState) {
          rowFailed(testInfo, "RN-1127-0336", "input", `设置面板无法关闭或玩家状态不可读（closed=${closedSettings} state=${Boolean(beforeState)}）`);
          throw new Error(`data-precondition: 设置面板无法关闭或玩家状态不可读（closed=${closedSettings} state=${Boolean(beforeState)}）`);
        }
        const opened = await openChat(page, { timeoutMs: 5_000 });
        observed.chatOpened = { open: opened.open, exists: opened.exists, disabled: opened.disabled, focused: opened.focused, via: opened.via, activeTag: opened.activeTag };
        if (!opened.open || !opened.exists) {
          rowFailed(testInfo, "RN-1127-0336", "input", `聊天面板/输入框未打开（open=${opened.open} exists=${opened.exists}）`);
          throw new Error(`data-precondition: 聊天面板/输入框未打开（open=${opened.open} exists=${opened.exists}）`);
        }
        if (opened.disabled) {
          rowFailed(testInfo, "RN-1127-0336", "state", `聊天输入 disabled（公共/频道受限；activeTag=${opened.activeTag ?? "无"}）`);
          throw new Error(`data-precondition: 聊天输入不可用（disabled=true）`);
        }
        const focusState = await waitChatFocused(page, { timeoutMs: 2_500 });
        observed.chatFocusedBeforeType = focusState.focused;
        await shot("06-chat-open.png", "聊天面板打开");
        if (!focusState.focused) {
          rowFailed(testInfo, "RN-1127-0336", "input", `聊天输入框未获得焦点（activeTag=${focusState.activeTag ?? "无"}）`);
          throw new Error(`data-precondition: 聊天输入框未获得焦点（activeTag=${focusState.activeTag ?? "无"}）`);
        }
        typed = await typeChat(page, CHAT_TYPED_TEXT, { delay: 60 });
        afterState = await readFocusGameState(page);
        await shot("07-chat-typed.png", "聊天框输入动作键后");
        observed.chatAfterType = {
          value: typed.value, focused: typed.focused, activeTag: typed.activeTag, activeClass: typed.activeClass,
          before: { identity: beforeState.identity, masked: beforeState.masked, crouched: beforeState.crouched, actionKind: beforeState.actionKind, panelIds: beforeState.panelIds, lastShotT: beforeState.lastShotT },
          after: { identity: afterState?.identity ?? null, masked: afterState?.masked ?? null, crouched: afterState?.crouched ?? null, actionKind: afterState?.actionKind ?? null, panelIds: afterState?.panelIds ?? null, lastShotT: afterState?.lastShotT ?? null },
          moveDistance: afterState ? Math.max(Math.abs(afterState.x - beforeState.x), Math.abs(afterState.z - beforeState.z)) : null,
        };
        addStep(testInfo, "S5 聊天输入动作键", typed.value === CHAT_TYPED_TEXT && typed.focused ? "passed" : "failed",
          `输入内容=${typed.value ?? "无"} 焦点=${typed.focused ? "是" : "否"} 焦点元素=${typed.activeTag ?? "无"} 动作=${afterState?.actionKind ?? "无"} 蹲下=${afterState?.crouched ? "是" : "否"} 面板=${(afterState?.panelIds ?? []).join(",") || "无"}`);

        closedChat = await closeChat(page);
        escMenuAfterChat = await readEscMenuOpen(page);
        await closeEscMenu(page);
        escMenuAfterCleanup = await readEscMenuOpen(page);
        observed.chatClosed = { open: closedChat.open, escMenu: closedChat.escMenu, escMenuAfterChat, escMenuAfterCleanup };
        summary.rows["RN-1127-0336"] = {
          status: "executed",
          expected: "键位表映射一致；聊天输入内容显示；输入焦点不触发场景动作",
          actual: {
            mappingMismatch: mappingMismatch.length,
            typedValue: typed.value, focused: typed.focused,
            identityUnchanged: afterState?.identity === beforeState.identity,
            crouchedUnchanged: afterState?.crouched === beforeState.crouched,
            panelsAfter: afterState?.panelIds ?? null,
            moveDistance: observed.chatAfterType.moveDistance,
            chatClosed: closedChat.open === false && escMenuAfterChat === false && escMenuAfterCleanup === false,
          },
        };
        saveResult(testInfo);

        const focusBefore = beforeState;
        const focusAfter = afterState ?? beforeState;
        expect(typed.value, `聊天输入框应显示输入内容 ${CHAT_TYPED_TEXT}`).toBe(CHAT_TYPED_TEXT); // A6
        expect(typed.focused, "输入后聊天输入框应保持焦点").toBe(true); // A7
        expect(focusAfter.identity, "聊天焦点下输入动作键不应改变玩家身份").toBe(focusBefore.identity); // A8
        expect(focusAfter.crouched, "聊天焦点下输入 C 不应切换蹲下").toBe(focusBefore.crouched); // A9
        expect(focusAfter.actionKind, "聊天焦点下输入动作键不应触发角色动作").toBe(focusBefore.actionKind); // A10
        expect(focusAfter.lastShotT, "聊天焦点下不应触发开火").toBe(focusBefore.lastShotT); // A11
        expect(Math.max(Math.abs(focusAfter.x - focusBefore.x), Math.abs(focusAfter.z - focusBefore.z)), "聊天焦点下输入不应造成角色位移（<0.1 米）").toBeLessThan(0.1); // A12
        expect(focusAfter.panelIds, "聊天焦点下输入 M/U 不应打开地图/设置，仅聊天面板可见").toEqual(["chat"]); // A13
        expect(closedChat.open, "关闭聊天后聊天面板应关闭").toBe(false); // A14
        expect(escMenuAfterChat, "关闭聊天后不应误开局内菜单（escMenu 面板）").toBe(false); // A15
        expect(escMenuAfterCleanup, "收尾后不应残留局内菜单（escMenu 面板）").toBe(false); // A16

        const unmetRows = Object.keys(summary.rows).filter((id) => (summary.rows[id]?.status === "executed" ? false : true));
        expect(unmetRows, "多行 spec 结束时所有行应已执行").toEqual([]);
      });
    } finally {
      try {
        await clickConfirmDialogAction(page, "cancel").catch(() => undefined);
        await closePanelById(page, "confirmDialog").catch(() => false);
        await closeChat(page).catch(() => undefined);
        await closeEscMenu(page).catch(() => undefined);
        await closePanelById(page, "settings").catch(() => false);
        const restore = await restoreKeymapBaseline(page, originalOverridesRaw, { testInfo, reason: "ROW-174" }).catch((e) => ({ ok: false, method: "error", limitations: [String(e?.message ?? e).slice(0, 80)] }));
        observed.keymapRestore = { ok: restore.ok, method: restore.method, limitations: restore.limitations ?? [], current: restore.current ?? null };
        testInfo.annotations.push({ type: "text-check", description: `state-normalize: 键位覆盖恢复 ${restore.ok ? "ok" : "失败"}（${restore.method}）` });
        addStep(testInfo, "Z 收尾恢复键位", restore.ok ? "passed" : "failed", `恢复方式=${restore.method} 覆盖=${JSON.stringify(restore.current ?? {})} 限制=${(restore.limitations ?? []).join(",") || "无"}`);
        await closePanelById(page, "settings").catch(() => false);
        await closeEscMenu(page).catch(() => undefined);
        await shot("08-restored.png", "收尾恢复状态").catch(() => undefined);
      } catch { /* cleanup best-effort */ }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }
  });
});

// [全 skip 零容忍] 场景初始化失败时用产品 travel.go 重新构造一次（force+ensureOnFoot），仍失败按硬失败抛错，不再 test.skip 落地。
const initTestEnv = async (page, target, opts = {}) => {
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    const retry = await initTestEnvRaw(page, target, { ...(opts ?? {}), force: true, ensureOnFoot: true, why: `${opts?.why ?? "env-init"}:retry` })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    res = { ...retry, firstFailure: res?.reason ?? null, retryAttempted: true };
  }
  return res;
};
