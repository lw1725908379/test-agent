/**
 * ROW-426 RN-1127-0378~0380｜选面具后戴面具显示变化 / 纯外观切换不改变身份规则 / 面具10切换验证
 * 一句话目的：火烈鸟礁 Esc「外观定制」选择并应用面具 10（半面呼吸器）→ 切图迈阿密城内按 T 戴面具（maskUp 3s → 红名）→
 *             校验角色佩戴面具模型为 mask_10_type_1_paint_1；再按 T 按产品规则不摘面具/不改身份；并核对纯外观切换前后身份一致。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 一次前置 / 单 test：外观面板仅在火烈鸟礁（motel）联机放行（skins.ts:92-104 lookBlocked），T 戴面具仅在城内（player.ts maskBlock 需 loc.def.kind==="city"）；
 *     故先在 motel 面板完成面具 10 选中+应用，再经 travel.go 切到 roam（迈阿密）城内戴面具；
 *   - 面板 DOM 走产品锚点：#ui .panel[data-panel="skins"] → skins-hub-view → tab[role=tab][data-tab] → customization-view[data-mode=character] →
 *     槽位 button.rn-pc-custom-slot[data-look="mask"] → 选项 button.rn-pc-custom-opt（aria-pressed/data-selected）→ 应用 .rn-pc-custom-studio .rn-pc-action；
 *   - 硬断言只读产品权威状态：shopProfile.look[sex].mask、loc.player.maskLook、g.p.identity、loc.player.masked、action.kind；toast/原因文案只 info；
 *   - 城内 T 输入经 guard.act(holdKey("t",300), aliveProbe:false)，waitMaskUp 观察动作、轮询 identity==="criminal"&&masked===true&&action===null（12s）；
 *   - 红名/非 HP 校验：建红名前 beginGodGuard(page,{why:"ROW-426"})，finally 先恢复身份再 restoreGodGuard 按基线恢复；
 *   - 状态归一（S13）：执行前记录原身份（motel 常为 free）、原 look/storage；finally 关闭面板 → 恢复身份（motel 原身份非 GM 可切值时恢复 civilian）→ 恢复锁血 →
 *     用产品命令 shop.setLook 恢复原面具 look（原 look 未显式设置时恢复默认 mask_44_type_1_paint_1 并注明）；先截图/落盘再统一断言；
 *   - 源码口径：城内再按 T 被 maskBlock 返回「已经戴着面具了」，城内无摘面具路径，按实际记录（不伪造摘面具）；显示以 03-mask10-worn.png 关键画面人读为准。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(motel,{force:false,ensureOnFoot:true}) 成功（失败 → scene skip）；closeIntro；ensureInput（失败 → input skip）；
 *            记录 readAppearanceAuthority 基线（原身份/原 look/maskLook/storage/sex）；openAppearancePanel（ESC「外观定制」，失败走 __panels.open("skins") 兜底）；
 *            selectSkinsTab("character")；ensureMaskSlot（失败 → state/input skip）
 *      动作：读 mask 选项快照；截 00-env-motel.png
 *      断言：面板/hub/character 视图就绪、mask 槽可选且有选项（不满足按 state skip）
 *      证据：00-env-motel.png
 *      结果：summary.observed.baseline/maskOptions 记录
 *   A 组 RN-1127-0378 + RN-1127-0380 面具 10 选中/应用与城内按 T 佩戴
 *      前置：mask 槽就绪；选项「半面呼吸器」存在（缺失 → input/state skip 相关行）
 *      动作：selectMaskOption("半面呼吸器") → 轮询 aria-pressed=true 且 studioTitle=半面呼吸器 → 截 01-mask10-selected.png
 *            → 记录应用前身份（纯外观选择不改身份）→ 点「应用」applyLookAndWait(mask_10_type_1_paint_1)（轮询 look/maskLook/storage）→ 截 02-mask10-applied.png
 *            → closeAppearancePanel → initTestEnv(roam)（失败 → scene skip）→ closeIntro → prepareOpenSpot（实时开阔点，不写死坐标）
 *            → 非 civilian 时 ensureCivilian（GM setup 仅清残留）→ beginGodGuard → act(holdKey t 300ms) → waitMaskUp（≤6s）
 *            → 轮询 identity=criminal && masked=true && action=null（≤12s）→ 读 maskLook/lookMask → 截 03-mask10-worn.png
 *      断言：① 0378：maskUp 动作出现、identity=criminal、masked=true、action=null、maskLook=lookMask=mask_10_type_1_paint_1（截图人读外观）
 *            ② 0380：目标选项 aria-pressed=true、studioTitle=半面呼吸器、应用/佩戴后 look 与 maskLook 均为 mask_10_type_1_paint_1
 *      证据：01-mask10-selected.png、02-mask10-applied.png、03-mask10-worn.png
 *      结果：rows[0378]/rows[0380] status=executed；记录 applied/worn 快照
 *   B 组 RN-1127-0379 纯外观切换不改变身份规则与城内再按 T
 *      前置：A 组已应用/佩戴；记录 motel 原身份 vs 应用后身份
 *      动作：act(holdKey t 300ms, aliveProbe:false) → 1.5s 内 140ms 轮询读 readMaskState（是否出现 maskUp 动作、toast 文案 info、identity/masked）→ 截 04-after-second-T.png
 *      断言：① 纯外观应用前后身份一致且 masked=false（应用未改身份规则）
 *            ② 再按 T 后 identity 仍 criminal、masked 仍 true、未出现 maskUp 动作（toast 文案只 info）
 *      证据：04-after-second-T.png
 *      结果：rows[0379] status=executed；summary.limitations 记录城内无摘面具路径（player.ts maskBlock）
 *   Z 收尾（finally 必跑）
 *      动作：closeAppearancePanel/ensureCleanUi → restoreIdentity（motel 原身份或 civilian）→ restoreGodGuard → restoreMaskLookToBaseline（产品命令 shop.setLook 恢复原 look）
 *            → 截 99-restored.png → attach steps/summary/saveResult
 *      断言（try/finally 之后统一）：截图完整性 badShots=[]；三行 status 均 executed；A1–A8 硬断言；unmetRows===[]
 *      证据：99-restored.png、result.json
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：initTestEnv(motel) 失败 / enterScene 或 initTestEnv(roam) 失败、当前 locKind 非 city（scene：场景未就绪）
 *   - state：mask 槽不存在/禁用、目标面具选项缺失、无法建立 civilian 前置（state：option/mask 前置未满足）
 *   - inventory：无
 *   - input：ensureInput !ok；ESC 菜单/外观面板打不开、character tab 未激活、槽位/选项点击失败、应用按钮缺失、prepareOpenSpot 站位/遮挡/输入门禁失败、pressMaskKey act 失败
 *
 * 资源预算：无一次性世界资源；GM 仅 ensureCivilian 清身份残留（setup）+ god-guard（锁血基线恢复）；不改产品；
 *          appearance 设备存储 `redname.online.appearance.v1` 在 finally 用产品命令恢复原 look 并回读。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env-motel.png、01-mask10-selected.png、02-mask10-applied.png、03-mask10-worn.png、04-after-second-T.png、99-restored.png
 *
 * 断言顺序：边执行边截图/落盘（saveResult 增量写 result.json）→ finally 收尾 → 若 unmetRows 非空 跳过用例 → 截图完整性 →
 *           rows executed → 0378 佩戴态（identity/masked/action/maskUp/lookMask/maskLook）→ 0380 选中态与标题/应用态 →
 *           0379 纯外观身份一致/再按 T 不改身份/无 maskUp → unmetRows===[]。
 * 预期耗时：3–5 分钟（motel init 10–30s + 面板/选择/应用 10–20s + 切图 roam 40–90s + open spot/T 读条 10–20s + 收尾 5s；test.setTimeout 480s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { prepareOpenSpot } from "../flows/action-prep.mjs";
import { readMaskState, waitMaskUp, ensureCivilian, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { ensureCleanUi } from "../flows/ui-menu.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  readAppearanceAuthority, effectiveMaskId, readAppearanceUi, openAppearancePanel, selectSkinsTab,
  ensureMaskSlot, readMaskOptions, selectMaskOption, applyLookAndWait, restoreMaskLookToBaseline,
  pressMaskKey, closeAppearancePanel,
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

const CASE_ID = "ROW-426";
const ROW_0378 = "RN-1127-0378";
const ROW_0379 = "RN-1127-0379";
const ROW_0380 = "RN-1127-0380";
const SCENE_MOTEL = "motel";
const SCENE_CITY = "roam";
const MASK10 = Object.freeze({ label: "半面呼吸器", id: "mask_10_type_1_paint_1" });
const MASK_FALLBACK_RESTORE = "mask_44_type_1_paint_1";

const steps = [];
const shots = [];
const unmetRows = [];
const rows = {
  [ROW_0378]: { status: "pending" },
  [ROW_0379]: { status: "pending" },
  [ROW_0380]: { status: "pending" },
};
const summary = { wi: "DEV-B09-01", caseId: CASE_ID, scene: SCENE_MOTEL, rows, observed: {}, gm: [], cleanup: {}, limitations: [] };
let identityBeforeMotel = null;
let godGuard = null;
let appearanceBaseline = null;
let maskRestoreTarget = null;

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: "RN-1127-0378~0380",
      name: "RN-1127-0378~0380｜选面具后戴面具显示变化 / 纯外观切换不改变身份规则 / 面具10切换验证",
      module: "载具与驾驶体验", wi: "DEV-B09-01",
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
  for (const id of [ROW_0378, ROW_0379, ROW_0380]) if (!unmetRows.some((r) => r.id === id)) markRowFailed(testInfo, id, kind, reason);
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

test.describe("ROW-426｜外观面具与联机涂装", () => {
  test("RN-1127-0378~0380｜选面具后戴面具显示变化 / 纯外观切换不改变身份规则 / 面具10切换验证", async ({ game }, testInfo) => {
    test.setTimeout(480_000);
    const { page } = game;
    saveResult(testInfo);
    let panelOpened = false;
    let selectInfo = null;
    let applyInfo = null;
    let wornDisplay = null;
    let cityReady = false;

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
        identityBeforeMotel = appearanceBaseline?.identity ?? "civilian";
        maskRestoreTarget = effectiveMaskId(appearanceBaseline) ?? MASK_FALLBACK_RESTORE;
        summary.observed.baseline = {
          locId: appearanceBaseline?.locId ?? null,
          locKind: appearanceBaseline?.locKind ?? null,
          identity: identityBeforeMotel,
          masked: appearanceBaseline?.masked === true,
          sex: appearanceBaseline?.sex ?? null,
          lookMask: appearanceBaseline?.lookMask ?? null,
          effectiveMask: maskRestoreTarget,
          storageMask: appearanceBaseline?.storageMask ?? null,
          remote: appearanceBaseline?.remote === true,
          equippedMask: appearanceBaseline?.equippedMask ?? null,
        };
        const opened = await openAppearancePanel(page, { reason: CASE_ID });
        panelOpened = opened.ok;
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
        summary.observed.maskOptions = maskSnap.options.map((o) => ({
          label: o.label, id: o.id, disabled: o.disabled, locked: o.locked, pressed: o.pressed, visible: o.visible,
        }));
        if (!maskSnap.ok) {
          addStep(testInfo, "S0 面具选项读取", "failed", `面具选项为空（mode=${maskSnap.mode ?? "无"}）`);
          markAllRows(testInfo, "state", "面具槽选项为空");
          { const failMsg = "前置未满足： 面具槽选项为空"; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        await shot(page, testInfo, "00-env-motel.png", "火烈鸟礁外观定制面板与面具槽就绪");
        addStep(testInfo, "S0 场景与外观面板前置", "passed",
          `场景=${appearanceBaseline?.locId ?? "无"} 身份=${identityBeforeMotel} 性别=${appearanceBaseline?.sex ?? "无"} 原面具=${maskRestoreTarget} 打开方式=${opened.method} 槽位=${slot.state?.selectedSlot ?? "无"} 选项=${maskSnap.options.length}`);
      });

      await test.step("A 组 RN-1127-0378/0380 面具10选中应用与城内按 T 佩戴", async () => {
        const sel = await selectMaskOption(page, { label: MASK10.label, reason: `${CASE_ID}-mask10-select` });
        if (!sel.ok) {
          addStep(testInfo, "0378/0380 选择面具10", "failed", `选择面具10失败：${sel.reason ?? "unknown"}（method=${sel.usedFallback ? "hasText兜底" : "accessible-name"} click=${sel.clickError ?? "无"}）`);
          markRowFailed(testInfo, ROW_0378, "input", `选择面具10失败（${sel.reason ?? "unknown"}）`);
          markRowFailed(testInfo, ROW_0380, "input", `选择面具10失败（${sel.reason ?? "unknown"}）`);
          markRowFailed(testInfo, ROW_0379, "state", "依赖纯外观应用，未执行");
          return;
        }
        const authAfterSelect = await readAppearanceAuthority(page);
        selectInfo = {
          label: MASK10.label, id: MASK10.id,
          pressed: sel.optionState?.pressed === true || sel.optionState?.selected === true,
          selectedLabel: sel.selectedLabel ?? null,
          studioTitle: sel.studioTitle ?? null,
          usedFallback: sel.usedFallback === true,
          identityAfterSelect: authAfterSelect?.identity ?? null,
          lookMaskAfterSelect: authAfterSelect?.lookMask ?? null,
        };
        await shot(page, testInfo, "01-mask10-selected.png", "外观定制选择面具10半面呼吸器（选中态）");
        const applied = await applyLookAndWait(page, { expectedId: MASK10.id, kind: "mask", reason: `${CASE_ID}-mask10-apply` });
        const authAfterApply = applied.authority ?? await readAppearanceAuthority(page);
        applyInfo = {
          ok: applied.ok === true,
          reason: applied.reason ?? applied.clickError ?? null,
          lookMask: authAfterApply?.lookMask ?? null,
          maskLook: authAfterApply?.locPlayerMaskLook ?? null,
          storageMask: authAfterApply?.storageMask ?? null,
          identity: authAfterApply?.identity ?? null,
          masked: authAfterApply?.masked === true,
          remote: authAfterApply?.remote === true,
        };
        await shot(page, testInfo, "02-mask10-applied.png", "面具10应用后外观定制面板");
        if (/apply-button-missing/.test(String(applied.reason ?? ""))) {
          addStep(testInfo, "0378/0380 应用面具10", "failed", `应用按钮缺失（${applied.reason}）`);
          markRowFailed(testInfo, ROW_0378, "input", "应用按钮缺失");
          markRowFailed(testInfo, ROW_0380, "input", "应用按钮缺失");
          markRowFailed(testInfo, ROW_0379, "state", "依赖纯外观应用，未执行");
          return;
        }
        await closeAppearancePanel(page, { reason: `${CASE_ID}-before-city` });
        await ensureCleanUi(page).catch(() => undefined);
        panelOpened = false;

        const cityInit = await initTestEnv(page, SCENE_CITY, { force: false, ensureOnFoot: true, testInfo, why: `${CASE_ID}:city` });
        if (!cityInit.ok) {
          addStep(testInfo, "A 切图迈阿密", "failed", `initTestEnv(${SCENE_CITY}) 失败：${cityInit.reason ?? "unknown"}`);
          markRowFailed(testInfo, ROW_0378, "scene", `进入 ${SCENE_CITY} 失败（${cityInit.reason ?? "unknown"}）`);
          markRowFailed(testInfo, ROW_0379, "scene", `进入 ${SCENE_CITY} 失败（${cityInit.reason ?? "unknown"}）`);
          markRowFailed(testInfo, ROW_0380, "scene", `进入 ${SCENE_CITY} 失败（${cityInit.reason ?? "unknown"}）`);
          return;
        }
        await closeIntro(page);
        const cityAuth = await readAppearanceAuthority(page);
        summary.observed.city = {
          locId: cityAuth?.locId ?? null, locKind: cityAuth?.locKind ?? null,
          identity: cityAuth?.identity ?? null, masked: cityAuth?.masked === true,
          maskLook: cityAuth?.locPlayerMaskLook ?? null, lookMask: cityAuth?.lookMask ?? null,
        };
        if (cityAuth?.locKind !== "city") {
          addStep(testInfo, "A 城市场景核对", "failed", `当前不是城市场景（locId=${cityAuth?.locId ?? "无"} kind=${cityAuth?.locKind ?? "无"}）`);
          markRowFailed(testInfo, ROW_0378, "scene", `不在城市场景（kind=${cityAuth?.locKind ?? "无"}）`);
          markRowFailed(testInfo, ROW_0379, "scene", `不在城市场景（kind=${cityAuth?.locKind ?? "无"}）`);
          markRowFailed(testInfo, ROW_0380, "scene", `不在城市场景（kind=${cityAuth?.locKind ?? "无"}）`);
          return;
        }
        try {
          await prepareOpenSpot(page, { test, testInfo, reason: `${CASE_ID}:city` });
        } catch (err) {
          const msg = String(err?.message ?? err).slice(0, 160);
          markAllRows(testInfo, "input", `开阔点/输入门禁未就绪：${msg}`);
          throw err;
        }
        cityReady = true;
        if (cityAuth?.identity !== "civilian") {
          const civ = await ensureCivilian(page).catch((e) => ({ ok: false, method: "throw", reason: String(e?.message ?? e) }));
          summary.gm.push({ action: "ensureCivilian", ok: civ.ok === true, method: civ.method ?? null, reason: civ.reason ?? null });
        }
        godGuard = await beginGodGuard(page, { why: CASE_ID }).catch((e) => ({ ok: false, before: null, after: null, reason: String(e?.message ?? e) }));
        summary.gm.push({ action: "god-guard(begin)", ok: godGuard.ok === true, before: godGuard.before ?? null, after: godGuard.after ?? null, method: godGuard.action ?? null, reason: godGuard.reason ?? null });
        testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });

        const key = await pressMaskKey(page, { reason: `${CASE_ID}-maskup-T` });
        if (!key.ok) {
          addStep(testInfo, "0378 按 T 戴面具", "failed", `T 输入未执行：${key.reason ?? "unknown"}`);
          markRowFailed(testInfo, ROW_0378, "input", `T 输入未执行（${key.reason ?? "unknown"}）`);
          markRowFailed(testInfo, ROW_0379, "input", `T 输入未执行（${key.reason ?? "unknown"}）`);
          markRowFailed(testInfo, ROW_0380, "state", "佩戴阶段未执行");
          return;
        }
        const up = await waitMaskUp(page, { timeoutMs: 6_000 });
        const doneHit = await pollUntil(() => readMaskState(page), (s) => Boolean(s && s.identity === "criminal" && s.masked === true && s.action === null), {
          timeoutMs: 12_000, pollMs: 160, label: `${CASE_ID}:maskup-done`, log: false,
        });
        const maskAfter = doneHit.value ?? await readMaskState(page);
        await page.waitForTimeout(500);
        const authWorn = await readAppearanceAuthority(page);
        wornDisplay = {
          maskUpObserved: up.ok === true,
          maskUpKind: up.state?.action?.kind ?? null,
          identity: maskAfter?.identity ?? null,
          masked: maskAfter?.masked === true,
          action: maskAfter?.action ?? null,
          maskLook: authWorn?.locPlayerMaskLook ?? null,
          lookMask: authWorn?.lookMask ?? null,
          storageMask: authWorn?.storageMask ?? null,
          hp: authWorn?.hp ?? null,
        };
        await shot(page, testInfo, "03-mask10-worn.png", "城内按 T 戴面具后的半面呼吸器外观");
        rows[ROW_0378] = { status: "executed", display: wornDisplay, visualEvidence: "screenshot:03-mask10-worn.png", visualNote: "角色面部呈现半面呼吸器外观以截图人读为准（硬判据为 masked + maskLook/lookMask）" };
        rows[ROW_0380] = {
          status: "executed", option: selectInfo, applied: applyInfo, worn: wornDisplay,
          visualEvidence: "screenshot:03-mask10-worn.png",
          visualNote: "面具10被选中与角色显示半面呼吸器外观以 01/03 关键截图人读为准",
        };
        addStep(testInfo, "0378 按 T 戴面具显示面具10", wornDisplay.maskUpObserved && wornDisplay.identity === "criminal" && wornDisplay.masked && wornDisplay.maskLook === MASK10.id ? "passed" : "failed",
          `读条动作=${wornDisplay.maskUpObserved ? "maskUp" : "未观察到"} 身份=${wornDisplay.identity ?? "无"} 戴面具=${wornDisplay.masked ? "是" : "否"} 动作=${wornDisplay.action?.kind ?? "无"} 佩戴面具=${wornDisplay.maskLook ?? "无"} 已应用外观=${wornDisplay.lookMask ?? "无"}`);
        addStep(testInfo, "0380 面具10切换验证", selectInfo.pressed && selectInfo.studioTitle === MASK10.label && applyInfo.lookMask === MASK10.id ? "passed" : "failed",
          `选项=${selectInfo.label} 选中=${selectInfo.pressed ? "是" : "否"} 标题=${selectInfo.studioTitle ?? "无"} 应用=${applyInfo.ok ? "成功" : "未确认"} 落库=${applyInfo.lookMask ?? "无"} 佩戴=${wornDisplay.maskLook ?? "无"}`);
      });

      await test.step("B 组 RN-1127-0379 纯外观切换不改身份规则与城内再按 T", async () => {
        if (!selectInfo || !applyInfo || !wornDisplay) {
          if (rows[ROW_0379].status !== "failed") markRowFailed(testInfo, ROW_0379, "state", "A 组未完成，0379 依赖前置未满足");
          return;
        }
        const pureAppearanceUnchanged = applyInfo.identity === identityBeforeMotel && applyInfo.masked === false;
        const key2 = await pressMaskKey(page, { reason: `${CASE_ID}-second-T` });
        const started = Date.now();
        let maskUpSeen = false;
        let toastText = "";
        let lastState = null;
        while (Date.now() - started < 1_500) {
          lastState = await readMaskState(page);
          if (lastState?.action?.kind === "maskUp") maskUpSeen = true;
          const toasts = Array.isArray(lastState?.toasts) ? lastState.toasts.join(" | ") : "";
          if (toasts && /面具|戴着/.test(toasts)) toastText = toasts;
          await page.waitForTimeout(140);
        }
        const authT2 = await readAppearanceAuthority(page);
        await shot(page, testInfo, "04-after-second-T.png", "城内红名再按 T 后状态（不摘面具）");
        rows[ROW_0379] = {
          status: "executed",
          pureAppearance: { identityBefore: identityBeforeMotel, identityAfterApply: applyInfo.identity, maskedAfterApply: applyInfo.masked, unchanged: pureAppearanceUnchanged },
          secondT: {
            pressed: key2.ok === true, maskUpSeen, toastSeen: Boolean(toastText), toastText,
            identity: authT2?.identity ?? null, masked: authT2?.masked === true, action: authT2?.action ?? null,
          },
          ruleNote: "按产品源码 player.ts:660-679 maskBlock：城内 criminal 再按 T 返回「已经戴着面具了」，城内无摘面具路径（仅离城结算恢复）；纯外观切换不改变身份规则",
          visualEvidence: "screenshot:04-after-second-T.png",
        };
        summary.limitations.push("按最新产品源码（player.ts maskBlock），城内红名再按 T 不摘面具（提示「已经戴着面具了」），城内无摘面具路径；0379 按实际产品行为记录");
        addStep(testInfo, "0379 纯外观切换不改身份规则与再按 T", pureAppearanceUnchanged && authT2?.identity === "criminal" && authT2?.masked === true && !maskUpSeen ? "passed" : "failed",
          `纯外观应用前身份=${identityBeforeMotel} 应用后身份=${applyInfo.identity ?? "无"} 戴面具后身份=${wornDisplay.identity ?? "无"} 再按 T 身份=${authT2?.identity ?? "无"} 仍戴面具=${authT2?.masked ? "是" : "否"} 再按 T 出现 maskUp=${maskUpSeen ? "是" : "否"} 提示=${toastText || "无"}`);
      });
    } finally {
      try {
        await closeAppearancePanel(page, { reason: `${CASE_ID}-cleanup` }).catch(() => ({ ok: false }));
        panelOpened = false;
        await ensureCleanUi(page).catch(() => undefined);
        const restoreTarget = identityBeforeMotel && ["civilian", "criminal", "police"].includes(identityBeforeMotel) ? identityBeforeMotel : "civilian";
        const idBefore = await readMaskState(page).catch(() => null);
        let idRes = null;
        if (idBefore?.identity && idBefore.identity !== restoreTarget) {
          idRes = await restoreIdentity(page, restoreTarget).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        } else {
          idRes = { ok: true, method: "already", identity: idBefore?.identity ?? null };
        }
        const idAfter = await readMaskState(page).catch(() => null);
        summary.identityRestore = {
          originalMotel: identityBeforeMotel, target: restoreTarget,
          before: idBefore?.identity ?? null, after: idAfter?.identity ?? null,
          ok: idAfter?.identity === restoreTarget, method: idRes?.method ?? null,
        };
        if (godGuard) {
          const gRes = await restoreGodGuard(page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          godGuard = null;
          summary.godGuardRestore = { ok: gRes.ok === true, before: gRes.before ?? null, after: gRes.after ?? null, method: gRes.action ?? null, reason: gRes.reason ?? null };
          testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${gRes.before} after=${gRes.after} ok=${gRes.ok} method=${gRes.action}${gRes.reason ? ` reason=${gRes.reason}` : ""}` });
        }
        if (maskRestoreTarget) {
          const curAuth = await readAppearanceAuthority(page);
          const maskChanged = (curAuth?.lookMask ?? null) !== (appearanceBaseline?.lookMask ?? null)
            || (curAuth?.locPlayerMaskLook ?? null) !== (appearanceBaseline?.locPlayerMaskLook ?? null)
            || (curAuth?.remote === true && (curAuth?.storageMask ?? null) !== (appearanceBaseline?.storageMask ?? null));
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
            summary.cleanup.appearanceRestore = {
              target: maskRestoreTarget, originalLookMask: appearanceBaseline?.lookMask ?? null,
              ok: true, skipped: true, method: "already",
              afterLookMask: curAuth?.lookMask ?? null, afterMaskLook: curAuth?.locPlayerMaskLook ?? null,
              storageMask: curAuth?.storageMask ?? null,
            };
          }
        }
        summary.cleanup.panelVisibleAfter = (await readAppearanceUi(page))?.panelVisible ?? null;
        if (!page.isClosed()) await shot(page, testInfo, "99-restored.png", "收尾恢复身份/锁血/面具外观").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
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
    expect(rows[ROW_0378]?.status ?? "", "0378 行应实际执行").toBe("executed");
    expect(rows[ROW_0379]?.status ?? "", "0379 行应实际执行").toBe("executed");
    expect(rows[ROW_0380]?.status ?? "", "0380 行应实际执行").toBe("executed");
    expect(rows[ROW_0378]?.display?.maskUpObserved ?? false, "按 T 应观察到 maskUp 戴面具动作").toBe(true);
    expect(rows[ROW_0378]?.display?.identity ?? "", "戴面具完成后身份应为红名劫匪").toBe("criminal");
    expect(rows[ROW_0378]?.display?.masked ?? false, "戴面具完成后 masked 应为是").toBe(true);
    expect(rows[ROW_0378]?.display?.action ?? null, "戴面具完成后不应残留动作").toBeNull();
    expect(rows[ROW_0378]?.display?.maskLook ?? "", "角色佩戴面具模型应为面具10（mask_10_type_1_paint_1）").toBe(MASK10.id);
    expect(rows[ROW_0378]?.display?.lookMask ?? "", "已应用外观 look.mask 应为面具10").toBe(MASK10.id);
    expect(rows[ROW_0380]?.option?.pressed ?? false, "面具10选项应进入选中态").toBe(true);
    expect(rows[ROW_0380]?.option?.studioTitle ?? "", "款式标题应为半面呼吸器").toBe(MASK10.label);
    expect(rows[ROW_0380]?.applied?.lookMask ?? "", "应用后面具 look 应为面具10").toBe(MASK10.id);
    expect(rows[ROW_0380]?.applied?.maskLook ?? "", "应用后面具 maskLook 应为面具10").toBe(MASK10.id);
    expect(rows[ROW_0379]?.pureAppearance?.unchanged ?? false, "纯外观切换前后身份应保持一致且未戴面具").toBe(true);
    expect(rows[ROW_0379]?.secondT?.identity ?? "", "城内红名再按 T 身份应仍为红名劫匪").toBe("criminal");
    expect(rows[ROW_0379]?.secondT?.masked ?? false, "城内红名再按 T 仍应戴面具").toBe(true);
    expect(rows[ROW_0379]?.secondT?.maskUpSeen ?? true, "城内红名再按 T 不应再次进入 maskUp").toBe(false);
    expect(unmetRows, "三行业务均应执行（多行 spec 不允许跳过行冒充通过）").toEqual([]);
  });
});
