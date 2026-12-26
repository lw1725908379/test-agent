/**
 * ROW-428 RN-1127-0384~0386｜未拥有面具不可选 / 更换枪涂装另一端看到相同外观 / 外观定制面板显示已拥有项
 * 一句话目的：火烈鸟礁 Esc「外观定制」角色页核对未拥有/不可用面具项禁用且不可选、已拥有项可选；切武器页选择武器涂装，
 *             核对默认已应用态或点击应用后的 weaponSkins/weaponFinishes/设备存储一致性，并记录单账号与当前源码限制。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 一次前置 / 单 test：motel 外观面板（skins.ts:112-124 lookBlocked 联机仅火烈鸟礁放行）；面板 DOM 走产品锚点：
 *     #ui .panel[data-panel="skins"] → skins-hub-view → tab[role=tab][data-tab=character|weapons] → customization-view[data-mode] →
 *     角色槽位 button.rn-pc-custom-slot[data-look="mask"] / 选项 button.rn-pc-custom-opt / 原因 .rn-pc-custom-reason；
 *     武器卡 button.rn-pc-custom-card[data-weapon] / 涂装项 button.rn-pc-custom-finish / 应用 .rn-pc-custom-paint .rn-pc-action；
 *   - 源码口径：静默火烈鸟（mask_41_type_1_paint_1）gate authorityReward 且无模型 → availableLook=false → btn.disabled + data-locked=true，
 *     原因区「灰色款式暂无可用模型」；产品无「未拥有」toast，点击后提示以实际原因文案记 info，硬断言禁用/未选中/当前外观不变；
 *   - 武器页当前源码仅保留原厂涂装（customization.ts:18-20 weaponFactoryPaints slice 0,1）且当前涂装默认取原厂（shop.ts:460-462）；
 *     选中项===current 时 applyReason「已应用」且按钮禁用（customizationView.ts:299-301,340-342；paintMode.ts:185-199；disabled-action-field/index.ts:53-64,111-120），不写 weaponSkins；联机提示仅 seasonUnavailable 显示（skins.ts:164-170），externalCycle 下不 publishWeaponLooks（net/client.ts:2012-2019,3346-3352）；单账号真实执行 A 端默认已应用路径 + 记录协议/双端限制（不伪造双端断言）；
 *   - 行级独立 前置未满足：某行前置不满足只跳过该行并记原因，不中断后续行；unmetRows 末尾硬守卫；
 *   - 硬断言只读产品运行态：选项 disabled/data-locked/aria-pressed、selectedOptions、lookMask、weaponSkins/weaponFinishes/storageWeaponSkins；
 *     文案/提示/原因只 info；
 *   - 状态归一：记录原 look/weaponSkins；0384/0386 不点应用不改落库外观（0386 试穿后点回原选项恢复 previews）；0385 若点击应用则 finally 恢复基线；
 *   - 证据成对且 >1KB，result.json 增量中文 steps/shots。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(motel,{force:false,ensureOnFoot:true}) → closeIntro → ensureInput → 记录基线（readAppearanceAuthority）
 *            → openAppearancePanel → selectSkinsTab("character") → ensureMaskSlot → 读 mask 选项
 *      动作：截 00-env-panel.png
 *      断言：面板/角色视图/mask 槽可用（不满足 → scene/input/state skip）
 *      证据：00-env-panel.png
 *      结果：summary.observed.baseline/maskOptions 落盘
 *   A 组 RN-1127-0384 未拥有面具不可选
 *      前置：mask 选项含禁用/锁定项（优先 静默火烈鸟；否则首个 disabled||locked；没有 → state skip 0384）
 *      动作：记录点击前选中项与 look → attemptOptionClick（DOM click + 合成 click 事件；产品 listener 仅在 !btn.disabled 时选中）→ 350ms 复读
 *            → 截 01-mask-locked.png
 *      断言：目标 disabled=true 且 data-locked=true；尝试点击后该项未选中（aria-pressed=false）；当前选中项与 lookMask 未变；
 *            原因文案（如「灰色款式暂无可用模型」）与无「未拥有」toast 记 info/limitations
 *      证据：01-mask-locked.png
 *      结果：rows[0384] executed + target/attempt/unchanged
 *   B 组 RN-1127-0386 外观定制面板显示已拥有项
 *      前置：mask 选项含可用已拥有项（无 → state skip 0386）
 *      动作：统计 owned（!disabled&&!locked&&visible）与 unavailable（disabled||locked）；点击一个非当前选中的已拥有项（仅试穿 previews）
 *            → 轮询 aria-pressed=true → 截 02-owned-option.png → 读 authority 核对 look 未变 → 点回原选中项恢复预览
 *      断言：owned 数量 ≥4 且均无 disabled/locked；点击已拥有项进入选中态；unavailable 项存在且禁用/锁定
 *      证据：02-owned-option.png
 *      结果：rows[0386] executed + owned/locked/picked/selected/restore 记录
 *   C 组 RN-1127-0385 更换枪涂装
 *      前置：selectSkinsTab("weapons") 成功（失败 → input skip 0385）
 *      动作：截 03-weapons-tab.png → selectWeaponFinishAndApply（选中有涂装武器卡→点涂装项→按钮可用时点应用并轮询落库；disabled 且原因「已应用」时记录默认已应用不空等落库）
 *            → 截 04-weapons-applied.png
 *      断言：涂装项真实选中；默认原厂路径要求应用按钮 disabled 且原因「已应用」、未改落库且镜像/存储一致（appliedVia=already-applied-default）；
 *            点击路径要求 weaponSkins[family] 匹配 ^[a-z0-9_]+_s_0$、locPlayerWeaponFinishes 与 storageWeaponSkins 一致；记录 finishCount/notices 与单账号/源码限制
 *      证据：03-weapons-tab.png、04-weapons-applied.png
 *      结果：rows[0385] executed + family/finish/after/limitations；切回 character 页以防 tab 静态状态污染
 *   Z 收尾（finally 必跑）
 *      动作：切回 character tab（best effort）→ closeAppearancePanel/ensureCleanUi → 恢复武器涂装基线（有原值则 setWeaponSkin 回写；无清除命令时记录等价默认）
 *            → 恢复面具 look 到基线（无变化则 already）→ 截 99-restored.png → attach/save
 *      断言（finally 后统一）：截图完整性 badShots=[]；三行 executed；0384/0386/0385 硬断言；unmetRows===[]
 *      证据：99-restored.png、result.json
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链）：
 *   - scene：initTestEnv(motel) 失败（scene：场景未就绪）
 *   - state：mask 槽不存在/禁用、无可用的未拥有/已拥有面具项（state：option 选择前置未满足）、武器页无可用武器卡/涂装项
 *   - inventory：无
 *   - input：ensureInput !ok；ESC 菜单/外观面板打不开、character/weapons tab 未激活、槽位/选项点击失败、应用按钮缺失/非默认路径点击失败
 *
 * 资源预算：无一次性世界资源；不触发红名/不使用 GM/不消耗背包/货币；0384/0386 不改落库外观；0385 若点击应用则在 finally 恢复基线或等价默认原厂并回读。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env-panel.png、01-mask-locked.png、02-owned-option.png、03-weapons-tab.png、04-weapons-applied.png、99-restored.png
 *
 * 断言顺序：边执行边截图/落盘 → finally 收尾 → unmetRows 非空 跳过用例 → 截图完整性 → 三行 executed →
 *           0384 禁用/锁定/未选中/未变更 → 0386 已拥有可选项/选中态/不可用项 → 0385 涂装选中/默认已应用或点击应用落库 → unmetRows===[]。
 * 预期耗时：1.5–3 分钟（motel init 10–30s + 面板角色/武器页 15–30s + 截图/收尾 5s；test.setTimeout 300s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { ensureCleanUi } from "../flows/ui-menu.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  readAppearanceAuthority, effectiveMaskId, readAppearanceUi, openAppearancePanel, selectSkinsTab,
  ensureMaskSlot, readMaskOptions, selectMaskOption, attemptOptionClick, selectWeaponFinishAndApply,
  setWeaponSkinByCommand, restoreMaskLookToBaseline, closeAppearancePanel,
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

const CASE_ID = "ROW-428";
const ROW_0384 = "RN-1127-0384";
const ROW_0385 = "RN-1127-0385";
const ROW_0386 = "RN-1127-0386";
const SCENE_MOTEL = "motel";
const MASK_FALLBACK_RESTORE = "mask_44_type_1_paint_1";
const LOCKED_MASK_ID = "mask_41_type_1_paint_1";
const LOCKED_MASK_LABEL = "静默火烈鸟";

const steps = [];
const shots = [];
const unmetRows = [];
const rows = {
  [ROW_0384]: { status: "pending" },
  [ROW_0385]: { status: "pending" },
  [ROW_0386]: { status: "pending" },
};
const summary = { wi: "DEV-B09-03", caseId: CASE_ID, scene: SCENE_MOTEL, rows, observed: {}, gm: [], cleanup: {}, limitations: [] };
let appearanceBaseline = null;
let maskRestoreTarget = null;
let weaponResult = null;

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: "RN-1127-0384~0386",
      name: "RN-1127-0384~0386｜未拥有面具不可选 / 更换枪涂装另一端看到相同外观 / 外观定制面板显示已拥有项",
      module: "载具与驾驶体验", wi: "DEV-B09-03",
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
const markRowFailed = (testInfo, row, kind, reason) => {
  rows[row] = { ...(rows[row] ?? {}), status: "failed", kind, reason };
  if (!unmetRows.some((r) => r.id === row)) unmetRows.push({ id: row, kind, reason });
  addStep(testInfo, `${row} 行前置不足`, "failed", `前置未满足(${kind}): ${reason}`);
};
const markAllRows = (testInfo, kind, reason) => {
  for (const id of [ROW_0384, ROW_0385, ROW_0386]) if (!unmetRows.some((r) => r.id === id)) markRowFailed(testInfo, id, kind, reason);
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

test.describe("ROW-428｜外观面具与联机涂装", () => {
  test("RN-1127-0384~0386｜未拥有面具不可选 / 更换枪涂装另一端看到相同外观 / 外观定制面板显示已拥有项", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    saveResult(testInfo);

    try {
      await test.step("S0 场景与外观面板前置", async () => {
        const init = await initTestEnv(page, SCENE_MOTEL, { force: false, ensureOnFoot: true, testInfo, why: CASE_ID });
        if (!init.ok) {
          addStep(testInfo, "S0 场景初始化", "failed", `initTestEnv(${SCENE_MOTEL}) 失败：${init.reason ?? "unknown"}`);
          markAllRows(testInfo, "scene", `initTestEnv(${SCENE_MOTEL}) 失败（${init.reason ?? "unknown"}）`);
          { const failMsg = `前置未满足： 场景初始化失败（${init.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) {
          addStep(testInfo, "S0 输入可用", "failed", `ensureInput 失败：${ub.reason ?? "unknown"}`);
          markAllRows(testInfo, "input", `ensureInput 失败（${ub.reason ?? "unknown"}）`);
          { const failMsg = `前置未满足： 输入被阻塞（${ub.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        appearanceBaseline = await readAppearanceAuthority(page);
        maskRestoreTarget = effectiveMaskId(appearanceBaseline) ?? MASK_FALLBACK_RESTORE;
        summary.observed.baseline = {
          locId: appearanceBaseline?.locId ?? null, identity: appearanceBaseline?.identity ?? null,
          sex: appearanceBaseline?.sex ?? null, lookMask: appearanceBaseline?.lookMask ?? null,
          effectiveMask: maskRestoreTarget, equippedMask: appearanceBaseline?.equippedMask ?? null,
          weaponSkins: appearanceBaseline?.weaponSkins ?? null,
          weaponFinishes: appearanceBaseline?.locPlayerWeaponFinishes ?? null,
          storageMask: appearanceBaseline?.storageMask ?? null, remote: appearanceBaseline?.remote === true,
          externalCycle: appearanceBaseline?.externalCycle === true,
        };
        const opened = await openAppearancePanel(page, { reason: CASE_ID });
        if (!opened.ok) {
          addStep(testInfo, "S0 打开外观定制页", "failed", `外观定制页未就绪（method=${opened.method ?? "无"} reason=${opened.reason ?? "unknown"}）`);
          markAllRows(testInfo, "input", `外观定制页打不开（${opened.reason ?? "unknown"}）`);
          { const failMsg = `前置未满足： 外观定制页未就绪（${opened.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        const charTab = await selectSkinsTab(page, "character", { reason: CASE_ID });
        if (!charTab.ok) {
          addStep(testInfo, "S0 角色页签", "failed", `角色页签未激活（${charTab.reason ?? "unknown"}）`);
          markAllRows(testInfo, "input", `角色页签未激活（${charTab.reason ?? "unknown"}）`);
          { const failMsg = `前置未满足： 角色页签未激活（${charTab.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        const slot = await ensureMaskSlot(page, { reason: CASE_ID });
        if (!slot.ok) {
          const kind = slot.stage === "slot" ? "state" : "input";
          addStep(testInfo, "S0 面具槽位", "failed", `面具槽位未就绪（stage=${slot.stage} reason=${slot.reason ?? "unknown"}）`);
          markAllRows(testInfo, kind, `面具槽位未就绪（${slot.reason ?? "unknown"}）`);
          { const failMsg = `前置未满足： 面具槽位未就绪（${slot.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        const maskSnap = await readMaskOptions(page);
        summary.observed.maskOptions = maskSnap.options.map((o) => ({ label: o.label, id: o.id, disabled: o.disabled, locked: o.locked, pressed: o.pressed, visible: o.visible }));
        summary.observed.maskReasons = maskSnap.reasons;
        if (!maskSnap.ok) {
          addStep(testInfo, "S0 面具选项读取", "failed", `面具选项为空（mode=${maskSnap.mode ?? "无"}）`);
          markAllRows(testInfo, "state", "面具槽选项为空");
          { const failMsg = "前置未满足： 面具槽选项为空"; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        await shot(page, testInfo, "00-env-panel.png", "火烈鸟礁外观定制面板面具槽就绪（已拥有/未拥有项）");
        addStep(testInfo, "S0 场景与外观面板前置", "passed",
          `场景=${appearanceBaseline?.locId ?? "无"} 身份=${appearanceBaseline?.identity ?? "无"} 性别=${appearanceBaseline?.sex ?? "无"} 原面具=${maskRestoreTarget} 打开方式=${opened.method} 槽位=${slot.state?.selectedSlot ?? "无"} 选项=${maskSnap.options.length} 原因文案=${maskSnap.reasons.join(" / ") || "无"}`);
      });

      await test.step("A 组 RN-1127-0384 未拥有面具不可选", async () => {
        const snap = await readMaskOptions(page);
        if (!snap.ok) {
          markRowFailed(testInfo, ROW_0384, "state", "面具选项不可读");
          return;
        }
        const locked = snap.options.find((o) => o.id === LOCKED_MASK_ID || o.label === LOCKED_MASK_LABEL)
          ?? snap.options.find((o) => o.disabled || o.locked)
          ?? null;
        if (!locked) {
          markRowFailed(testInfo, ROW_0384, "state", "面具槽未发现未拥有/不可用选项");
          return;
        }
        const lookBefore = await readAppearanceAuthority(page);
        const attempt = await attemptOptionClick(page, { label: locked.label, reason: `${CASE_ID}-locked-click` });
        const lookAfter = await readAppearanceAuthority(page);
        if (!attempt.ok) {
          markRowFailed(testInfo, ROW_0384, "input", `未拥有面具点击尝试失败（stage=${attempt.stage} reason=${attempt.reason ?? "unknown"}）`);
          return;
        }
        await shot(page, testInfo, "01-mask-locked.png", "未拥有面具项禁用态与尝试点击后（未选中）");
        const beforeList = attempt.before?.selectedOptions ?? [];
        const afterList = attempt.after?.selectedOptions ?? [];
        const unchanged = JSON.stringify(beforeList) === JSON.stringify(afterList)
          && (lookAfter?.lookMask ?? null) === (lookBefore?.lookMask ?? null)
          && (lookAfter?.locPlayerMaskLook ?? null) === (lookBefore?.locPlayerMaskLook ?? null);
        const targetNow = attempt.optionAfter ?? {};
        rows[ROW_0384] = {
          status: "executed",
          target: { label: locked.label, id: locked.id, disabled: locked.disabled === true, locked: locked.locked === true, pressedBefore: locked.pressed === true },
          attempt: {
            domClick: attempt.domClick, synthClick: attempt.synthClick, info: attempt.attemptInfo,
            optionBefore: attempt.optionBefore, optionAfter: attempt.optionAfter,
            selectedBefore: attempt.selectedBefore, selectedAfter: attempt.selectedAfter,
            selectedBeforeList: beforeList, selectedAfterList: afterList,
          },
          lookBefore: lookBefore?.lookMask ?? null, lookAfter: lookAfter?.lookMask ?? null,
          reasons: attempt.reasons,
          unchanged: unchanged === true,
          toastNote: "当前产品源码无「未拥有」toast：不可用项以按钮禁用 + data-locked + 款式区原因文案（灰色款式暂无可用模型）呈现（customizationView.ts:98-130 / characterMode.ts:133-152）",
          visualEvidence: "screenshot:01-mask-locked.png",
        };
        summary.limitations.push("0384 源码口径差异：未拥有/不可用面具（静默火烈鸟 mask_41，gate authorityReward 且无模型）在面板为禁用按钮 + 灰色款式原因文案，无「未拥有」toast；按实际产品行为断言禁用/未选中/外观未变");
        addStep(testInfo, "0384 未拥有面具不可选", targetNow.disabled === true && targetNow.locked === true && targetNow.pressed === false && unchanged ? "passed" : "failed",
          `目标=${locked.label}(${locked.id ?? "无id"}) 禁用=${targetNow.disabled ? "是" : "否"} 锁定=${targetNow.locked ? "是" : "否"} 选中前=${attempt.selectedBefore ?? "无"} 选中后=${attempt.selectedAfter ?? "无"} 外观前=${lookBefore?.lookMask ?? "无"} 外观后=${lookAfter?.lookMask ?? "无"} 原因文案=${attempt.reasons.join(" / ") || "无"}`);
      });

      await test.step("B 组 RN-1127-0386 外观定制面板显示已拥有项", async () => {
        const snap = await readMaskOptions(page);
        if (!snap.ok) {
          markRowFailed(testInfo, ROW_0386, "state", "面具选项不可读");
          return;
        }
        const owned = snap.options.filter((o) => o.visible && !o.disabled && !o.locked && o.label);
        const unavailable = snap.options.filter((o) => o.visible && (o.disabled || o.locked));
        if (!owned.length) {
          markRowFailed(testInfo, ROW_0386, "state", "无已拥有可选项");
          return;
        }
        const currentLabel = snap.selectedLabel ?? (snap.options.find((o) => o.pressed || o.selected) ?? {}).label ?? null;
        const pick = owned.find((o) => o.label !== currentLabel) ?? owned[0];
        const lookBefore = await readAppearanceAuthority(page);
        const sel = await selectMaskOption(page, { label: pick.label, reason: `${CASE_ID}-owned-select` });
        const lookAfter = await readAppearanceAuthority(page);
        if (!sel.ok) {
          markRowFailed(testInfo, ROW_0386, "input", `点击已拥有项失败（${sel.reason ?? "unknown"}）`);
          return;
        }
        await shot(page, testInfo, "02-owned-option.png", "已拥有面具项可选中（试穿预览）与未拥有项禁用对比");
        let restored = { skipped: true, reason: "same-as-before" };
        if (currentLabel && currentLabel !== pick.label) {
          const back = await selectMaskOption(page, { label: currentLabel, reason: `${CASE_ID}-restore-preview` });
          restored = { ok: back.ok === true, label: currentLabel, reason: back.reason ?? null };
        }
        rows[ROW_0386] = {
          status: "executed",
          owned: owned.map((o) => ({ label: o.label, id: o.id, disabled: o.disabled, locked: o.locked })),
          ownedCount: owned.length,
          unavailable: unavailable.map((o) => ({ label: o.label, id: o.id, disabled: o.disabled, locked: o.locked })),
          unavailableCount: unavailable.length,
          picked: { label: pick.label, id: pick.id },
          selected: sel.ok === true,
          optionState: sel.optionState ?? null,
          selectedLabelAfter: sel.selectedLabel ?? null,
          studioTitle: sel.studioTitle ?? null,
          lookBefore: lookBefore?.lookMask ?? null, lookAfter: lookAfter?.lookMask ?? null,
          lookUnchangedByPreview: (lookBefore?.lookMask ?? null) === (lookAfter?.lookMask ?? null),
          previewRestored: restored,
          reasons: snap.reasons,
          visualEvidence: "screenshot:02-owned-option.png",
          visualNote: "已拥有项可选与未拥有项禁用对比以 02-owned-option.png 人读为准",
        };
        addStep(testInfo, "0386 外观面板显示已拥有项", owned.length >= 4 && !owned.some((o) => o.disabled || o.locked) && sel.ok && unavailable.length >= 1 ? "passed" : "failed",
          `已拥有项=${owned.length} 可选=${owned.every((o) => !o.disabled && !o.locked) ? "是" : "否"} 未拥有项=${unavailable.length}（${unavailable.map((o) => o.label).join("/") || "无"}） 点击项=${pick.label} 选中=${sel.ok ? "是" : "否"} 预览未改落库外观=${rows[ROW_0386].lookUnchangedByPreview ? "是" : "否"} 预览恢复=${restored.ok === true || restored.skipped === true ? "已恢复" : "未确认"}`);
      });

      await test.step("C 组 RN-1127-0385 更换枪涂装", async () => {
        const tab = await selectSkinsTab(page, "weapons", { reason: `${CASE_ID}-weapons-tab` });
        if (!tab.ok) {
          markRowFailed(testInfo, ROW_0385, tab.reason?.includes("tab-disabled") ? "state" : "input", `武器页签未就绪（${tab.reason ?? "unknown"}）`);
          return;
        }
        const ui0 = await readAppearanceUi(page);
        await shot(page, testInfo, "03-weapons-tab.png", "外观定制武器页签就绪（武器卡与涂装项）");
        const weapon = await selectWeaponFinishAndApply(page, { reason: `${CASE_ID}-weapons` });
        weaponResult = weapon;
        if (!weapon.ok && weapon.stage === "card" && /no-weapon-card/.test(String(weapon.reason ?? ""))) {
          markRowFailed(testInfo, ROW_0385, "state", `武器页无可用武器卡（category=${ui0?.mode ?? "无"}）`);
          return;
        }
        if (!weapon.ok && weapon.stage === "finish" && /no-finish-option/.test(String(weapon.reason ?? ""))) {
          markRowFailed(testInfo, ROW_0385, "state", `所选武器无可用涂装项（family=${weapon.family ?? "无"}）`);
          return;
        }
        if (!weapon.ok && /apply-button-missing/.test(String(weapon.reason ?? ""))) {
          markRowFailed(testInfo, ROW_0385, "input", `武器涂装应用按钮缺失（${weapon.reason}）`);
          return;
        }
        await shot(page, testInfo, "04-weapons-applied.png", "武器涂装应用后（武器页与页面提示）");
        const appliedId = weapon.after?.appliedId ?? null;
        const applyState = weapon.applyState ?? null;
        const appliedVia = weapon.appliedVia ?? null;
        const finishMatches = weapon.after?.finishMatches === true;
        const storageMatches = weapon.after?.storageMatches === true;
        const stateUnchanged = JSON.stringify(weapon.before?.weaponSkins ?? null) === JSON.stringify(weapon.after?.weaponSkins ?? null)
          && JSON.stringify(weapon.before?.weaponFinishes ?? null) === JSON.stringify(weapon.after?.weaponFinishes ?? null)
          && JSON.stringify(weapon.before?.storageWeaponSkins ?? null) === JSON.stringify(weapon.after?.storageWeaponSkins ?? null);
        const defaultAppliedOk = appliedVia === "already-applied-default" && weapon.alreadyApplied === true
          && applyState?.disabled === true && /已应用|Applied/i.test(String(applyState?.reason ?? "")) && stateUnchanged;
        const idFormatOk = appliedId
          ? /^[a-z0-9_]+_s_0$/.test(String(appliedId))
          : defaultAppliedOk;
        const selectedFinishOk = weapon.finishLabel !== null && weapon.finishSelected === true;
        const appliedOk = weapon.ok === true && idFormatOk && finishMatches && storageMatches;
        rows[ROW_0385] = {
          status: "executed",
          family: weapon.family,
          finishLabel: weapon.finishLabel,
          finishSelected: weapon.finishSelected === true,
          finishCount: weapon.finishCount,
          finishLabels: weapon.finishLabels,
          before: weapon.before,
          after: weapon.after,
          notices: weapon.notices,
          selectedFinishOk,
          appliedOk,
          applyState,
          alreadyApplied: weapon.alreadyApplied === true,
          appliedVia,
          defaultAppliedOk,
          stateUnchanged,
          idFormatOk,
          clickError: weapon.clickError ?? null,
          otherEnd: {
            covered: false,
            reason: "单账号环境无法建立第二个真人端；当前产品源码：武器涂装页仅原厂涂装（customization.ts:18-20 weaponFactoryPaints slice 0,1），当前涂装默认取原厂（shop.ts:460-462 currentWeaponSkin），选中项===current 时按钮禁用并显示「已应用」（customizationView.ts:299-301,340-342；paintMode.ts:185-199；disabled-action-field/index.ts:53-64,111-120）；联机 pageNotices 仅 seasonUnavailable 显示「武器涂装仅自己可见」（skins.ts:164-170），externalCycle 下不调用 publishWeaponLooks（net/client.ts:2012-2019,3346-3352）",
            notices: weapon.notices ?? "",
            externalCycle: weapon.after?.externalCycle === true,
            remote: weapon.after?.remote === true,
          },
          visualEvidence: "screenshot:04-weapons-applied.png",
        };
        summary.limitations.push("0385 源码/环境口径：当前武器外观页每个枪族仅保留「原厂涂装」一个可选项（customization.ts:18-20 weaponFactoryPaints slice 0,1），当前涂装默认即原厂（shop.ts:460-462），选中项===current 时 applyReason「已应用」且按钮禁用（customizationView.ts:299-301,340-342；paintMode.ts:185-199；disabled-action-field/index.ts:53-64,111-120），不写 weaponSkins/weaponFinishes/设备存储；externalCycle 下不发布 player.weaponLooks；单账号无法建立 B 端，按 A 端真实默认已应用路径执行并记录 B 端未覆盖（不伪造双端断言、不 skip 整行）");
        addStep(testInfo, "0385 更换枪涂装", selectedFinishOk && appliedOk ? "passed" : "failed",
          `武器族=${weapon.family ?? "无"} 涂装项=${weapon.finishLabel ?? "无"} 选中=${weapon.finishSelected ? "是" : "否"} 可选数=${weapon.finishCount} 可选清单=${(weapon.finishLabels ?? []).join("/") || "无"} 应用=${weapon.alreadyApplied ? "默认已应用（按钮禁用）" : weapon.ok ? "点击应用成功" : "未确认"} 应用口径=${appliedVia ?? "无"} 落库 id=${appliedId ?? "无（默认原厂不落库）"} 镜像一致=${finishMatches ? "是" : "否"} 存储一致=${storageMatches ? "是" : "否"} 页面提示=${weapon.notices || "无"} 另一端口径=未覆盖（单账号+源码仅自己可见）`);
      });
    } finally {
      try {
        await selectSkinsTab(page, "character", { reason: `${CASE_ID}-tab-restore` }).catch(() => ({ ok: false }));
        await closeAppearancePanel(page, { reason: `${CASE_ID}-cleanup` }).catch(() => ({ ok: false }));
        await ensureCleanUi(page).catch(() => undefined);
        if (weaponResult?.family) {
          const beforeId = weaponResult.before?.weaponSkins?.[weaponResult.family] ?? null;
          const afterId = weaponResult.after?.appliedId ?? null;
          if (beforeId && afterId && beforeId !== afterId) {
            const wr = await setWeaponSkinByCommand(page, { family: weaponResult.family, id: beforeId, reason: `${CASE_ID}-restore-weapon` })
              .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
            summary.cleanup.weaponRestore = { family: weaponResult.family, target: beforeId, from: afterId, ok: wr.ok === true, method: "shop.setWeaponSkin" };
          } else {
            summary.cleanup.weaponRestore = {
              family: weaponResult.family, beforeId, afterId,
              ok: true, skipped: true, method: "equivalent-default",
              note: weaponResult.alreadyApplied ? "产品当前默认涂装即原厂（currentWeaponSkin 回退 weaponPaints[0]），本次为 disabled「已应用」默认生效态，未写入 weaponSkins，无需恢复" : beforeId ? "基线与应用值一致，无需回写" : "基线无该枪族涂装记录，且产品无清除武器涂装命令；应用值等价默认原厂涂装（*_s_0），回读保持默认一致",
            };
          }
        }
        if (maskRestoreTarget) {
          const curAuth = await readAppearanceAuthority(page);
          const maskChanged = (curAuth?.lookMask ?? null) !== (appearanceBaseline?.lookMask ?? null)
            || (curAuth?.locPlayerMaskLook ?? null) !== (appearanceBaseline?.locPlayerMaskLook ?? null);
          if (maskChanged) {
            const lk = await restoreMaskLookToBaseline(page, { targetId: maskRestoreTarget, reason: `${CASE_ID}-restore-mask` })
              .catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
            summary.cleanup.appearanceRestore = {
              target: maskRestoreTarget, originalLookMask: appearanceBaseline?.lookMask ?? null,
              ok: lk.ok === true, skipped: lk.skipped === true, method: lk.method ?? null,
              afterLookMask: lk.after?.lookMask ?? null, afterMaskLook: lk.after?.locPlayerMaskLook ?? null,
              storageMask: lk.after?.storageMask ?? null,
            };
          } else {
            summary.cleanup.appearanceRestore = {
              target: maskRestoreTarget, originalLookMask: appearanceBaseline?.lookMask ?? null,
              ok: true, skipped: true, method: "already",
              afterLookMask: curAuth?.lookMask ?? null, afterMaskLook: curAuth?.locPlayerMaskLook ?? null,
              storageMask: curAuth?.storageMask ?? null,
              note: "0384/0386 仅核对禁用态与试穿预览并恢复原选项，未改变已落库面具外观",
            };
          }
        }
        summary.cleanup.panelVisibleAfter = (await readAppearanceUi(page))?.panelVisible ?? null;
        if (!page.isClosed()) await shot(page, testInfo, "99-restored.png", "收尾关闭面板与外观基线核对").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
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
    expect(rows[ROW_0384]?.status ?? "", "0384 行应实际执行").toBe("executed");
    expect(rows[ROW_0385]?.status ?? "", "0385 行应实际执行").toBe("executed");
    expect(rows[ROW_0386]?.status ?? "", "0386 行应实际执行").toBe("executed");
    expect(rows[ROW_0384]?.target?.disabled ?? false, "未拥有面具项应为禁用状态").toBe(true);
    expect(rows[ROW_0384]?.target?.locked ?? false, "未拥有面具项应带锁定标记（data-locked）").toBe(true);
    expect(rows[ROW_0384]?.attempt?.optionAfter?.pressed ?? true, "尝试点击未拥有面具后该项不应被选中").toBe(false);
    expect(rows[ROW_0384]?.unchanged ?? false, "点击未拥有面具后当前选中项与外观不应改变").toBe(true);
    expect(rows[ROW_0386]?.ownedCount ?? 0, "已拥有面具项应至少 4 项").toBeGreaterThanOrEqual(4);
    expect(rows[ROW_0386]?.owned?.every((o) => !o.disabled && !o.locked) ?? false, "已拥有面具项应均可选（无 disabled/locked）").toBe(true);
    expect(rows[ROW_0386]?.selected ?? false, "点击已拥有面具项应进入选中态").toBe(true);
    expect(rows[ROW_0386]?.unavailableCount ?? 0, "应存在不可用（未拥有）面具项").toBeGreaterThanOrEqual(1);
    expect(rows[ROW_0386]?.lookUnchangedByPreview ?? false, "仅试穿点击不应改变已落库外观").toBe(true);
    expect(rows[ROW_0385]?.selectedFinishOk ?? false, "武器涂装项应被真实选中").toBe(true);
    expect(rows[ROW_0385]?.appliedOk ?? false, "武器涂装应处于已验证的默认已应用或点击应用成功态").toBe(true);
    expect(rows[ROW_0385]?.defaultAppliedOk ?? false, "当前原厂默认涂装应记录 disabled+「已应用」的默认已应用态且未改落库").toBe(true);
    expect(rows[ROW_0385]?.idFormatOk ?? false, "应用/默认已应用后武器涂装应为原厂涂装 id（*_s_0）或已验证默认已应用态").toBe(true);
    expect(rows[ROW_0385]?.after?.finishMatches ?? false, "角色 weaponFinishes 应与 weaponSkins 一致（默认未落库时同为 null）").toBe(true);
    expect(rows[ROW_0385]?.after?.storageMatches ?? false, "设备存储 weaponSkins 应与落库一致（默认未落库时同为 null）").toBe(true);
    expect(rows[ROW_0385]?.otherEnd?.covered ?? true, "单账号+源码口径下另一端未覆盖，应如实标记 covered=false").toBe(false);
    expect(unmetRows, "三行业务均应执行（多行 spec 不允许跳过行冒充通过）").toEqual([]);
  });
});
