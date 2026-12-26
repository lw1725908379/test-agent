/**
 * ROW-429 RN-1127-0387｜刷新后外观保留
 * 一句话目的：火烈鸟礁 Esc「外观定制」选择并应用一款已拥有面具（与当前不同）→ 整页刷新（page.reload 等价 F5）并续档 motel →
 *             核对 lookMask/storageMask 与刷新前一致，并重开外观面板确认目标面具仍为选中态。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 一次前置 / 单 test：联机外观保存在本机 localStorage `redname.online.appearance.v1`（shop.ts:578,598-614 saveAppearance），
 *     启动 loadOnlineAppearance 读取回填（shop.ts:618-638,820-832）；同浏览器上下文整页刷新后该键保留；
 *   - 刷新方式：Playwright page.reload 等价 F5（CDP 渲染进程不处理浏览器级 F5 快捷键，见经验与迭代/ROW-182 注释）；
 *     刷新后用产品就绪门 reloadAndResumeScene：waitSceneReady(locId=motel)（含 main-menu-recover/map-retravel/卡加载自愈）→ waitPendingClear；
 *   - 定位锚点同 ROW-426：ESC「外观定制」→ [data-panel="skins"] → tab[role=tab][data-tab="character"] → customization-view[data-mode=character] →
 *     槽位 button.rn-pc-custom-slot[data-look="mask"] → 选项 button.rn-pc-custom-opt（aria-pressed）→ 应用 .rn-pc-custom-studio .rn-pc-action；
 *   - 状态驱动等待：面板/选项选中/authority look/storage/刷新后续档外观恢复均 pollUntil；固定 sleep 只用于截图防抖；
 *   - 硬断言只读产品权威：lookMask、loc.player.maskLook、storageMask、刷新后场景 locId=motel 与 lookMask、面板目标选项 aria-pressed/studioTitle；
 *     记录刷新前身份与具体外观项（label/id）供追溯；
 *   - 状态归一：记录原 look/原存储；finally 关闭面板 → 若当前落库外观异于基线用产品命令 shop.setLook 恢复原 look（原未设置则默认 mask_44 并注明）→ 回读；
 *   - 无 GM/TP/红名/锁血；不修改产品；证据成对且 >1KB，result.json 增量中文 steps/shots。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(motel,{force:false,ensureOnFoot:true}) → closeIntro → ensureInput → 记录基线（readAppearanceAuthority：identity/lookMask/sex/storage/remote）
 *            → openAppearancePanel → selectSkinsTab("character") → ensureMaskSlot → 读 mask 选项并选目标面具（与当前不同、可用；无则 state skip）
 *      动作：无额外截图（直接进入 A 组；00-before-reload.png 在应用后截取）
 *      断言：面板/角色视图/mask 槽/目标选项存在（不满足 → scene/input/state skip）
 *      结果：summary.observed.baseline + target 落盘
 *   A 组 RN-1127-0387 选择应用外观 → 刷新续档 → 核对外观
 *      前置：目标选项可用；应用按钮存在（缺失 → input skip）
 *      动作：selectMaskOption(target.label) → 轮询 aria-pressed=true 与 studioTitle=label → 点「应用」applyLookAndWait(mask,target.id)
 *            → 轮询 lookMask/locPlayerMaskLook/storageMask === target.id → 截 00-before-reload.png → 记录 applied
 *            → closeAppearancePanel/ensureCleanUi → reloadAndResumeScene(locId=motel)（page.reload → waitSceneReady → waitPendingClear）
 *            → 失败 → row scene skip；成功 → closeIntro → 轮询 8s 续档后 lookMask===target.id（remote storageMask===target.id）
 *            → 截 02-after-reload-scene.png → 重开面板/角色页签/mask 槽 → 断言目标选项 aria-pressed=true 且 studioTitle=label
 *            → 截 01-after-reload-panel.png
 *      断言：① 刷新前应用成功（look/maskLook/storage=target.id + 选项选中）② 刷新续档成功（locId=motel）且外观与刷新前一致
 *            ③ 重开面板目标面具仍为选中态（与刷新前一致）
 *      证据：00-before-reload.png、02-after-reload-scene.png、01-after-reload-panel.png
 *      结果：rows[RN-1127-0387] status=executed；summary.observed.reload 记录刷新/续档过程与前后 look
 *   Z 收尾（finally 必跑）
 *      动作：closeAppearancePanel/ensureCleanUi → 若当前落库外观异于基线则 restoreMaskLookToBaseline（产品命令 shop.setLook）→ 截 99-restored.png
 *            → attach/save
 *      断言（finally 后统一）：截图完整性 badShots=[]；row executed；A1–A6 硬断言；unmetRows===[]
 *      证据：99-restored.png、result.json
 *
 * 前置 / skip 条件（全部 前置未满足；整链单行）：
 *   - scene：initTestEnv(motel) 失败；刷新后续档失败（reloadAndResumeScene !ok / ready.reasons / reloadError）
 *   - state：mask 槽不存在/禁用、无与当前不同且可用的目标面具选项
 *   - inventory：无
 *   - input：ensureInput !ok；ESC 菜单/外观面板打不开、character tab 未激活、槽位/选项点击失败、应用按钮缺失、刷新后重开面板失败
 *
 * 资源预算：无一次性世界资源；无 GM/TP/红名；仅外观 look 与设备存储 `redname.online.appearance.v1` 变化，finally 用产品命令恢复原 look 并回读。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-before-reload.png、02-after-reload-scene.png、01-after-reload-panel.png、99-restored.png
 *
 * 断言顺序：边执行边截图/落盘 → finally 收尾 → unmetRows 非空 跳过用例 → 截图完整性 → row executed →
 *           应用前/后状态 → 刷新续档成功与 look 保留 → 重开面板选中态 → unmetRows===[]。
 * 预期耗时：1.5–3 分钟（motel init 10–30s + 选择/应用 8–15s + reload 续档 20–80s + 重开面板 5–10s + 收尾；test.setTimeout 420s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { ensureCleanUi } from "../flows/ui-menu.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  MASK_LOOK_OPTIONS, readAppearanceAuthority, effectiveMaskId, readAppearanceUi, openAppearancePanel,
  selectSkinsTab, ensureMaskSlot, readMaskOptions, selectMaskOption, applyLookAndWait, reloadAndResumeScene,
  restoreMaskLookToBaseline, closeAppearancePanel,
} from "../flows/b09-dev-b09-01.mjs";

// [全 skip 零容忍] 场景初始化失败时用产品 travel.go 重新构造一次（force+ensureOnFoot），仍失败按硬失败抛错，不再 跳过用例 落地。
const initTestEnv = async (page, target, opts = {}) => {
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    const retry = await initTestEnvRaw(page, target, { ...(opts ?? {}), force: true, ensureOnFoot: true, why: `${opts?.why ?? "env-init"}:retry` })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    res = { ...retry, firstFailure: res?.reason ?? null, retryAttempted: true };
  }
  return res;
};

const CASE_ID = "ROW-429";
const ROW_CASE = "RN-1127-0387";
const SCENE_MOTEL = "motel";
const MASK_FALLBACK_RESTORE = "mask_44_type_1_paint_1";

const steps = [];
const shots = [];
const unmetRows = [];
const rows = { [ROW_CASE]: { status: "pending" } };
const summary = { wi: "DEV-B09-04", caseId: CASE_ID, scene: SCENE_MOTEL, rows, observed: {}, gm: [], cleanup: {}, limitations: [] };
let appearanceBaseline = null;
let maskRestoreTarget = null;

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: ROW_CASE, name: "RN-1127-0387｜刷新后外观保留",
      module: "载具与驾驶体验", wi: "DEV-B09-04",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)), summary,
    }, null, 2));
  } catch (e) { /* ignore */ }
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
const markRowFailed = (testInfo, kind, reason) => {
  rows[ROW_CASE] = { ...(rows[ROW_CASE] ?? {}), status: "failed", kind, reason };
  if (!unmetRows.some((r) => r.id === ROW_CASE)) unmetRows.push({ id: ROW_CASE, kind, reason });
  addStep(testInfo, `${ROW_CASE} 行前置不足`, "failed", `前置未满足(${kind}): ${reason}`);
};
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 3; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(280);
  }
  const rec = { name, label, path: file, size };
  const idx = shots.findIndex((s) => s.name === name);
  if (idx >= 0) shots[idx] = rec; else shots.push(rec);
  if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  log("shot", name, `${size}B`);
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  return { file, size };
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-429｜外观面具与联机涂装", () => {
  test("RN-1127-0387｜刷新后外观保留", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { page } = game;
    saveResult(testInfo);
    let target = null;
    let applied = null;
    let reloadInfo = null;
    let afterReload = null;

    try {
      await test.step("S0 场景与外观面板前置", async () => {
        const init = await initTestEnv(page, SCENE_MOTEL, { force: false, ensureOnFoot: true, testInfo, why: CASE_ID });
        if (!init.ok) {
          addStep(testInfo, "S0 场景初始化", "failed", `initTestEnv(${SCENE_MOTEL}) 失败：${init.reason ?? "unknown"}`);
          markRowFailed(testInfo, "scene", `initTestEnv(${SCENE_MOTEL}) 失败（${init.reason ?? "unknown"}）`);
          { const failMsg = `前置未满足： 场景初始化失败（${init.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) {
          addStep(testInfo, "S0 输入可用", "failed", `ensureInput 失败：${ub.reason ?? "unknown"}`);
          markRowFailed(testInfo, "input", `ensureInput 失败（${ub.reason ?? "unknown"}）`);
          { const failMsg = `前置未满足： 输入被阻塞（${ub.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        appearanceBaseline = await readAppearanceAuthority(page);
        const beforeEffective = effectiveMaskId(appearanceBaseline);
        maskRestoreTarget = beforeEffective ?? MASK_FALLBACK_RESTORE;
        const opened = await openAppearancePanel(page, { reason: CASE_ID });
        if (!opened.ok) {
          addStep(testInfo, "S0 打开外观定制页", "failed", `外观定制页未就绪（method=${opened.method ?? "无"} reason=${opened.reason ?? "unknown"}）`);
          markRowFailed(testInfo, "input", `外观定制页打不开（${opened.reason ?? "unknown"}）`);
          { const failMsg = `前置未满足： 外观定制页未就绪（${opened.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        const charTab = await selectSkinsTab(page, "character", { reason: CASE_ID });
        if (!charTab.ok) {
          addStep(testInfo, "S0 角色页签", "failed", `角色页签未激活（${charTab.reason ?? "unknown"}）`);
          markRowFailed(testInfo, "input", `角色页签未激活（${charTab.reason ?? "unknown"}）`);
          { const failMsg = `前置未满足： 角色页签未激活（${charTab.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        const slot = await ensureMaskSlot(page, { reason: CASE_ID });
        if (!slot.ok) {
          const kind = slot.stage === "slot" ? "state" : "input";
          addStep(testInfo, "S0 面具槽位", "failed", `面具槽位未就绪（stage=${slot.stage} reason=${slot.reason ?? "unknown"}）`);
          markRowFailed(testInfo, kind, `面具槽位未就绪（${slot.reason ?? "unknown"}）`);
          { const failMsg = `前置未满足： 面具槽位未就绪（${slot.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        const snap = await readMaskOptions(page);
        const enabledOptions = snap.options.filter((o) => o.visible && !o.disabled && !o.locked);
        const candidates = MASK_LOOK_OPTIONS.filter((m) => !m.locked);
        const chosen = candidates.find((m) => m.id !== beforeEffective && enabledOptions.some((o) => o.label === m.label))
          ?? candidates.find((m) => enabledOptions.some((o) => o.label === m.label))
          ?? null;
        if (!snap.ok || !chosen) {
          addStep(testInfo, "S0 选择目标面具", "failed", `无可用目标面具（options=${(snap.options ?? []).map((o) => o.label).join("/") || "无"} 当前=${beforeEffective ?? "无"}）`);
          markRowFailed(testInfo, "state", "无与当前不同且可用的目标面具选项");
          { const failMsg = "前置未满足： 无可用目标面具选项"; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        target = { label: chosen.label, id: chosen.id };
        summary.observed.baseline = {
          locId: appearanceBaseline?.locId ?? null, locKind: appearanceBaseline?.locKind ?? null,
          identity: appearanceBaseline?.identity ?? null, masked: appearanceBaseline?.masked === true,
          sex: appearanceBaseline?.sex ?? null, lookMask: appearanceBaseline?.lookMask ?? null,
          effectiveMask: beforeEffective, maskLook: appearanceBaseline?.locPlayerMaskLook ?? null,
          storageMask: appearanceBaseline?.storageMask ?? null, remote: appearanceBaseline?.remote === true,
          externalCycle: appearanceBaseline?.externalCycle === true,
        };
        summary.observed.target = { ...target, options: snap.options.map((o) => ({ label: o.label, id: o.id, disabled: o.disabled, locked: o.locked })) };
        addStep(testInfo, "S0 场景与外观面板前置", "passed",
          `场景=${appearanceBaseline?.locId ?? "无"} 身份=${appearanceBaseline?.identity ?? "无"} 性别=${appearanceBaseline?.sex ?? "无"} 当前面具=${beforeEffective ?? "无"} 目标面具=${target.label}(${target.id}) 打开方式=${opened.method} 选项=${snap.options.length} 联机=${appearanceBaseline?.remote ? "是" : "否"} 存储键存在=${appearanceBaseline?.storageRaw ? "是" : "否"}`);
      });

      await test.step("A 组 RN-1127-0387 应用外观并刷新续档核对", async () => {
        if (!target) {
          markRowFailed(testInfo, "state", "目标面具未选择");
          return;
        }
        const sel = await selectMaskOption(page, { label: target.label, reason: `${CASE_ID}-select` });
        if (!sel.ok) {
          markRowFailed(testInfo, "input", `选择${target.label}失败（${sel.reason ?? "unknown"}）`);
          return;
        }
        const appliedRes = await applyLookAndWait(page, { expectedId: target.id, kind: "mask", reason: `${CASE_ID}-apply` });
        const authApplied = appliedRes.authority ?? await readAppearanceAuthority(page);
        applied = {
          label: target.label, id: target.id,
          selected: sel.ok === true,
          pressed: sel.optionState?.pressed === true || sel.optionState?.selected === true,
          studioTitle: sel.studioTitle ?? null,
          applyOk: appliedRes.ok === true,
          applyReason: appliedRes.reason ?? appliedRes.clickError ?? null,
          lookMask: authApplied?.lookMask ?? null,
          maskLook: authApplied?.locPlayerMaskLook ?? null,
          storageMask: authApplied?.storageMask ?? null,
          identity: authApplied?.identity ?? null,
          remote: authApplied?.remote === true,
        };
        if (/apply-button-missing/.test(String(appliedRes.reason ?? ""))) {
          markRowFailed(testInfo, "input", `应用按钮缺失（${appliedRes.reason}）`);
          return;
        }
        await shot(page, testInfo, "00-before-reload.png", "应用目标面具后、刷新前的外观定制面板（选中态）");
        addStep(testInfo, "A1 应用目标面具", applied.applyOk && applied.lookMask === target.id && applied.maskLook === target.id ? "passed" : "failed",
          `目标=${applied.label}(${applied.id}) 选中=${applied.pressed ? "是" : "否"} 应用=${applied.applyOk ? "成功" : "未确认"} 落库=${applied.lookMask ?? "无"} 佩戴值=${applied.maskLook ?? "无"} 存储=${applied.storageMask ?? "无"}`);

        await closeAppearancePanel(page, { reason: `${CASE_ID}-before-reload` });
        await ensureCleanUi(page).catch(() => undefined);
        const rl = await reloadAndResumeScene(page, { locId: SCENE_MOTEL, why: CASE_ID, testInfo });
        reloadInfo = {
          ok: rl.ok === true, reloadError: rl.reloadError ?? null,
          ready: rl.ready ?? null, pending: rl.pending ?? null,
          before: { lookMask: rl.before?.lookMask ?? null, maskLook: rl.before?.locPlayerMaskLook ?? null, storageMask: rl.before?.storageMask ?? null, locId: rl.before?.locId ?? null },
          reason: rl.reason ?? null,
        };
        summary.observed.reload = reloadInfo;
        if (!rl.ok) {
          markRowFailed(testInfo, "scene", `刷新后续档失败（${rl.reason ?? "unknown"} ready=${JSON.stringify(rl.ready?.reasons ?? [])}）`);
          return;
        }
        await closeIntro(page);
        const ub2 = await ensureInput(page, { timeoutMs: 5_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        reloadInfo.afterInput = { ok: ub2.ok === true, reason: ub2.reason ?? null };
        const persistHit = await pollUntil(() => readAppearanceAuthority(page), (a) => Boolean(a?.ready
          && a.lookMask === target.id
          && (!a.remote || a.storageMask === target.id)), {
          timeoutMs: 8_000, pollMs: 200, label: `${CASE_ID}:after-reload-look`, log: false,
        });
        const authAfter = persistHit.value ?? await readAppearanceAuthority(page);
        afterReload = {
          ok: persistHit.ok === true,
          locId: authAfter?.locId ?? null, locKind: authAfter?.locKind ?? null,
          lookMask: authAfter?.lookMask ?? null,
          maskLook: authAfter?.locPlayerMaskLook ?? null,
          storageMask: authAfter?.storageMask ?? null,
          identity: authAfter?.identity ?? null,
          remote: authAfter?.remote === true,
          storageRawPresent: Boolean(authAfter?.storageRaw),
        };
        await shot(page, testInfo, "02-after-reload-scene.png", "刷新并续档回火烈鸟礁后的场景");

        const opened2 = await openAppearancePanel(page, { reason: `${CASE_ID}-after-reload` });
        let panelAfter = { ok: false, reason: opened2.reason ?? "panel-open-failed" };
        if (opened2.ok) {
          const tab2 = await selectSkinsTab(page, "character", { reason: `${CASE_ID}-after-reload` });
          const slot2 = tab2.ok ? await ensureMaskSlot(page, { reason: `${CASE_ID}-after-reload` }) : { ok: false, reason: tab2.reason ?? "tab-failed" };
          if (slot2.ok) {
            const snap2 = await readMaskOptions(page);
            const opt2 = snap2.options.find((o) => o.label === target.label) ?? null;
            panelAfter = {
              ok: true,
              targetLabel: target.label,
              selected: opt2 ? (opt2.pressed === true || opt2.selected === true) : false,
              optionState: opt2 ? { label: opt2.label, pressed: opt2.pressed, selected: opt2.selected, disabled: opt2.disabled } : null,
              selectedLabel: snap2.selectedLabel ?? null,
              studioTitle: snap2.studioTitle ?? null,
              reasons: snap2.reasons ?? [],
            };
            await shot(page, testInfo, "01-after-reload-panel.png", "刷新续档后重开外观定制：目标面具仍为选中态");
          } else {
            panelAfter = { ok: false, reason: slot2.reason ?? "mask-slot-failed", openMethod: opened2.method };
          }
        }
        rows[ROW_CASE] = {
          status: "executed",
          target, applied, reload: reloadInfo, afterReload, panelAfter,
          visualEvidence: ["screenshot:00-before-reload.png", "screenshot:02-after-reload-scene.png", "screenshot:01-after-reload-panel.png"],
          visualNote: "刷新前后外观一致性以三张关键截图人读为准（硬判据为 look/storage/选项选中态一致）",
        };
        const persistOk = afterReload.ok && afterReload.locId === SCENE_MOTEL && afterReload.lookMask === target.id;
        addStep(testInfo, "A2 刷新续档并核对外观保留", persistOk && panelAfter.ok && panelAfter.selected && panelAfter.studioTitle === target.label ? "passed" : "failed",
          `刷新前=${applied.lookMask ?? "无"} 续档成功=${rl.ok ? "是" : "否"} 刷新后场景=${afterReload.locId ?? "无"} 刷新后外观=${afterReload.lookMask ?? "无"} 佩戴值=${afterReload.maskLook ?? "无"} 存储=${afterReload.storageMask ?? "无"} 重开面板选中=${panelAfter.selected ? "是" : "否"} 标题=${panelAfter.studioTitle ?? "无"} 关联提示=${panelAfter.reasons?.join(" / ") || "无"}`);
      });
    } finally {
      try {
        await closeAppearancePanel(page, { reason: `${CASE_ID}-cleanup` }).catch(() => ({ ok: false }));
        await ensureCleanUi(page).catch(() => undefined);
        if (maskRestoreTarget) {
          const curAuth = await readAppearanceAuthority(page);
          const maskChanged = (curAuth?.lookMask ?? null) !== (appearanceBaseline?.lookMask ?? null)
            || (curAuth?.locPlayerMaskLook ?? null) !== (appearanceBaseline?.locPlayerMaskLook ?? null)
            || (curAuth?.remote && (curAuth?.storageMask ?? null) !== (appearanceBaseline?.storageMask ?? null));
          if (maskChanged) {
            const lk = await restoreMaskLookToBaseline(page, { targetId: maskRestoreTarget, reason: `${CASE_ID}-restore-mask` })
              .catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
            summary.cleanup.appearanceRestore = {
              target: maskRestoreTarget, originalLookMask: appearanceBaseline?.lookMask ?? null,
              ok: lk.ok === true, skipped: lk.skipped === true, method: lk.method ?? null,
              afterLookMask: lk.after?.lookMask ?? null, afterMaskLook: lk.after?.locPlayerMaskLook ?? null,
              storageMask: lk.after?.storageMask ?? null,
              note: appearanceBaseline?.lookMask ? null : "原 look 未显式设置，收尾恢复为默认面具模型（mask_44_type_1_paint_1）",
            };
          } else {
            summary.cleanup.appearanceRestore = { target: maskRestoreTarget, ok: true, skipped: true, method: "already", afterLookMask: curAuth?.lookMask ?? null };
          }
        }
        summary.cleanup.panelVisibleAfter = (await readAppearanceUi(page))?.panelVisible ?? null;
        if (!page.isClosed()) await shot(page, testInfo, "99-restored.png", "收尾关闭面板并恢复原面具外观").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (unmetRows.length) {
      addStep(testInfo, "Z 前置未满足汇总", "failed", `前置未满足： 存在未执行行（${unmetRows.map((r) => `${r.id}:${r.kind}:${r.reason}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]);
    expect(rows[ROW_CASE]?.status ?? "", "0387 行应实际执行").toBe("executed");
    expect(rows[ROW_CASE]?.applied?.selected ?? false, "刷新前目标面具选项应选中").toBe(true);
    expect((rows[ROW_CASE]?.applied?.lookMask ?? null) === (rows[ROW_CASE]?.target?.id ?? null), "刷新前应用后 look 应为目标面具").toBe(true);
    expect((rows[ROW_CASE]?.applied?.maskLook ?? null) === (rows[ROW_CASE]?.target?.id ?? null), "刷新前应用后 maskLook 应为目标面具").toBe(true);
    expect(rows[ROW_CASE]?.applied?.remote !== true || (rows[ROW_CASE]?.applied?.storageMask ?? null) === (rows[ROW_CASE]?.target?.id ?? null), "刷新前设备存储面具应为目标面具（联机）").toBe(true);
    expect(rows[ROW_CASE]?.reload?.ok ?? false, "整页刷新后续档应成功").toBe(true);
    expect(rows[ROW_CASE]?.afterReload?.locId ?? "", "刷新续档后应回到火烈鸟礁场景").toBe(SCENE_MOTEL);
    expect((rows[ROW_CASE]?.afterReload?.lookMask ?? null) === (rows[ROW_CASE]?.target?.id ?? null) && (rows[ROW_CASE]?.afterReload?.lookMask ?? null) === (rows[ROW_CASE]?.applied?.lookMask ?? null), "刷新后续档外观 look 应与刷新前一致").toBe(true);
    expect(rows[ROW_CASE]?.afterReload?.remote !== true || ((rows[ROW_CASE]?.afterReload?.storageMask ?? null) === (rows[ROW_CASE]?.applied?.storageMask ?? null) && (rows[ROW_CASE]?.afterReload?.storageMask ?? null) === (rows[ROW_CASE]?.target?.id ?? null)), "刷新后设备存储面具应与刷新前一致（联机）").toBe(true);
    expect(rows[ROW_CASE]?.panelAfter?.ok ?? false, "刷新后重开外观匹配面板应成功").toBe(true);
    expect(rows[ROW_CASE]?.panelAfter?.selected ?? false, "刷新后重开面板目标面具仍应为选中态").toBe(true);
    expect((rows[ROW_CASE]?.panelAfter?.studioTitle ?? null) === (rows[ROW_CASE]?.target?.label ?? null), "刷新后重开面板款式标题应仍为目标面具").toBe(true);
    expect(unmetRows, "单行业务应执行，不得以 skip 充数").toEqual([]);
  });
});
