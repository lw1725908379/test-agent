/**
 * ROW-427 RN-1127-0381~0383｜面具27切换验证 / 面具34切换验证 / 面具38切换验证
 * 一句话目的：火烈鸟礁 Esc「外观定制」依次切换并应用面具 27/34/38（宽檐面罩/软帽面罩/浅色面罩）→ 切图迈阿密城内按 T 戴面具 →
 *             逐款切换佩戴面具外观并核对 look/maskLook 与选中态，关键截图留证外观表现。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 一次前置 / 单 test：联机外观面板仅在火烈鸟礁放行（skins.ts:92-104 lookBlocked），按 T 戴面具仅在城内（player.ts maskBlock 需 loc.def.kind==="city"）；
 *     motel 面板逐个选择+应用三款面具（行级不中断）；随后每款面具按「火烈鸟礁换装 → travel.go 进城 → 按 T 佩戴观察」循环核对（2026-12-18 源码复核）；
 *   - 城内外观冻结（RealmClient.send shop.setLook：scene!=="tavern" 返回「请在大地图或火烈鸟礁换装」net/realmClient.ts:1399-1408,1429-1431；
 *     GameSvr executeSyncGameplayCmd 拒绝 shop.* 且忽略 player.maskLook，game/server/gamesvr/room.ts:4382-4387），旧用例在城内热切外观的假设已按源码更新；
 *     火烈鸟礁换装走与面板「应用」相同的产品命令 `g.act("shop.setLook",{slot:"mask",id})`（非 GM；shop.ts:463-476 同步写 look 与 pl.maskLook）；
 *   - 行级独立 前置未满足：某行选项缺失/点击失败只跳过该行并记原因（unmetRows 末尾硬守卫），不中断后续行；
 *   - 硬断言只读产品权威：选项 aria-pressed/studioTitle、shopProfile.look[sex].mask、storageMask、loc.player.maskLook、g.p.identity、loc.player.masked、action.kind；
 *   - 城内 T 输入经 guard.act(holdKey("t",300), aliveProbe:false)，waitMaskUp 观察动作、轮询 identity==="criminal"&&masked===true&&action===null（12s）；
 *   - 红名/非 HP 校验：建红名前 beginGodGuard，finally 先恢复身份再 restoreGodGuard 按基线恢复；
 *   - 状态归一：记录原身份/原 look，finally 关闭面板 → 恢复身份 → 恢复锁血 → 产品命令 shop.setLook 恢复原面具 look（原未设置则恢复默认 mask_44 并注明）；
 *   - 显示验收：三款面具外观以 04/05/06 关键截图人读为准（不用像素推断做通过判据）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(motel,{force:false,ensureOnFoot:true}) → closeIntro → ensureInput → 记录基线（identity/lookMask/sex/storage）→
 *            openAppearancePanel → selectSkinsTab("character") → ensureMaskSlot
 *      动作：读 mask 选项；截 00-env-motel.png
 *      断言：面板/角色视图/mask 槽可用（不满足 → scene/input/state skip）
 *      证据：00-env-motel.png
 *      结果：summary.observed.baseline/maskOptions 落盘
 *   A 组 motel 面板逐行选择+应用（0381 宽檐面罩 / 0382 软帽面罩 / 0383 浅色面罩）
 *      前置：mask 槽就绪；目标选项可点击（缺失/点击失败 → 该行 input skip，继续下一行）
 *      动作：每行 selectMaskOption(label) → 轮询 aria-pressed=true 与 studioTitle=label → 点「应用」applyLookAndWait(mask, id)
 *            → 轮询 lookMask/locPlayerMaskLook/storageMask === id → 截 01-mask27.png / 02-mask34.png / 03-mask38.png
 *      断言：选项选中（pressed 或 selected）且标题===label；应用后 lookMask===id && maskLook===id（remote storageMask===id）
 *      证据：01-mask27.png、02-mask34.png、03-mask38.png
 *      结果：rows[id].panel 记录 label/id/pressed/studioTitle/applied；失败行记 skipped
 *   B 组 火烈鸟礁换装 → 城内按 T 佩戴逐款核对
 *      前置：closeAppearancePanel；逐款：若不在 motel 先 initTestEnv(motel) → 产品命令 shop.setLook 应用目标 mask（tavern 放行）
 *            → initTestEnv(roam)（失败 → 该行 scene failed）→ closeIntro → prepareOpenSpot → 非 civilian ensureCivilian → beginGodGuard（一次）
 *      动作：act(holdKey t 300ms, aliveProbe:false) → waitMaskUp（≤6s）→ 轮询 identity=criminal&&masked=true&&action=null（≤12s）
 *            → 350ms 防抖复读 look/maskLook/存储 → 截 04-worn-mask27.png / 05-worn-mask34.png / 06-worn-mask38.png
 *      断言：每行佩戴态 identity=criminal、masked=true、稳定后 maskLook===id 且 lookMask===id；maskUp 动作曾出现
 *      证据：04-worn-mask27.png、05-worn-mask34.png、06-worn-mask38.png
 *      结果：rows[id].worn 记录（switchWhere=motel）；未执行行 failed
 *   Z 收尾（finally 必跑）
 *      动作：closeAppearancePanel/ensureCleanUi → 若不在 motel 先 initTestEnv(motel) → restoreMaskLookToBaseline（原 look；城市外观冻结）
 *            → restoreIdentity（原身份或 civilian）→ restoreGodGuard
 *            → 截 99-restored.png → attach/save
 *      断言（finally 后统一）：截图完整性 badShots=[]；三行 executed；每行面板选中/标题/应用/佩戴断言；unmetRows===[]
 *      证据：99-restored.png、result.json
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链）：
 *   - scene：initTestEnv(motel)/initTestEnv(roam) 失败、不在城市场景（scene：场景未就绪）
 *   - state：mask 槽不存在/禁用、目标面具选项缺失（state：option/mask 前置未满足）；无法建立 civilian 前置
 *   - inventory：无
 *   - input：ensureInput !ok；ESC 菜单/外观面板打不开、character tab 未激活、槽位/选项点击失败、应用按钮缺失、prepareOpenSpot 站位失败、T 输入未执行
 *
 * 资源预算：无一次性世界资源；GM 仅 ensureCivilian 清残留（setup）+ god-guard 基线恢复；外观 look 与设备存储 `redname.online.appearance.v1` 在 finally 用产品命令恢复并回读。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env-motel.png、01-mask27.png、02-mask34.png、03-mask38.png、04-worn-mask27.png、05-worn-mask34.png、06-worn-mask38.png、99-restored.png
 *
 * 断言顺序：边执行边截图/落盘 → finally 收尾 → unmetRows 非空 跳过用例 → 截图完整性 → 三行 executed →
 *           逐行面板选中/标题/look 落库 → 逐行佩戴 identity/masked/maskLook/lookMask → unmetRows===[]。
 * 预期耗时：6–10 分钟（motel init 10–30s + 面板 3 行 15–30s + 3 轮 motel 换装/切图 roam 各 40–90s + 2 次回 motel + open spot/T/截图 + 收尾回 motel 恢复外观；test.setTimeout 720s）。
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
  ensureMaskSlot, readMaskOptions, selectMaskOption, applyLookAndWait, switchLookByCommand,
  restoreMaskLookToBaseline, pressMaskKey, closeAppearancePanel,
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

const CASE_ID = "ROW-427";
const SCENE_MOTEL = "motel";
const SCENE_CITY = "roam";
const MASK_FALLBACK_RESTORE = "mask_44_type_1_paint_1";
const TARGETS = Object.freeze([
  { row: "RN-1127-0381", short: "mask27", label: "宽檐面罩", id: "mask_27_type_1_paint_1", panelShot: "01-mask27.png", wornShot: "04-worn-mask27.png", key: "5381" },
  { row: "RN-1127-0382", short: "mask34", label: "软帽面罩", id: "mask_34_type_1_paint_1", panelShot: "02-mask34.png", wornShot: "05-worn-mask34.png", key: "5382" },
  { row: "RN-1127-0383", short: "mask38", label: "浅色面罩", id: "mask_38_type_1_paint_1", panelShot: "03-mask38.png", wornShot: "06-worn-mask38.png", key: "5383" },
]);
const ROW_IDS = TARGETS.map((t) => t.row);

const steps = [];
const shots = [];
const unmetRows = [];
const rows = Object.fromEntries(ROW_IDS.map((id) => [id, { status: "pending" }]));
const summary = { wi: "DEV-B09-02", caseId: CASE_ID, scene: SCENE_MOTEL, rows, observed: {}, gm: [], cleanup: {}, limitations: [] };
let identityBeforeMotel = null;
let godGuard = null;
let appearanceBaseline = null;
let maskRestoreTarget = null;

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: "RN-1127-0381~0383",
      name: "RN-1127-0381~0383｜面具27切换验证 / 面具34切换验证 / 面具38切换验证",
      module: "载具与驾驶体验", wi: "DEV-B09-02",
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
const markRowFailed = (testInfo, row, kind, reason, extra = null) => {
  rows[row] = { ...(extra ? { panel: extra } : {}), status: "failed", kind, reason };
  if (!unmetRows.some((r) => r.id === row)) unmetRows.push({ id: row, kind, reason });
  addStep(testInfo, `${row} 行前置不足`, "failed", `前置未满足(${kind}): ${reason}`);
};
const markAllRows = (testInfo, kind, reason) => {
  for (const id of ROW_IDS) if (!unmetRows.some((r) => r.id === id)) markRowFailed(testInfo, id, kind, reason);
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

test.describe("ROW-427｜外观面具与联机涂装", () => {
  test("RN-1127-0381~0383｜面具27切换验证 / 面具34切换验证 / 面具38切换验证", async ({ game }, testInfo) => {
    test.setTimeout(720_000);
    const { page } = game;
    saveResult(testInfo);
    let maskUpObserved = false;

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
          locId: appearanceBaseline?.locId ?? null, locKind: appearanceBaseline?.locKind ?? null,
          identity: identityBeforeMotel, masked: appearanceBaseline?.masked === true,
          sex: appearanceBaseline?.sex ?? null, lookMask: appearanceBaseline?.lookMask ?? null,
          effectiveMask: maskRestoreTarget, storageMask: appearanceBaseline?.storageMask ?? null,
          remote: appearanceBaseline?.remote === true, equippedMask: appearanceBaseline?.equippedMask ?? null,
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
        summary.observed.maskOptions = maskSnap.options.map((o) => ({ label: o.label, id: o.id, disabled: o.disabled, locked: o.locked, pressed: o.pressed }));
        if (!maskSnap.ok) {
          addStep(testInfo, "S0 面具选项读取", "failed", `面具选项为空（mode=${maskSnap.mode ?? "无"}）`);
          markAllRows(testInfo, "state", "面具槽选项为空");
          { const failMsg = "前置未满足： 面具槽选项为空"; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        await shot(page, testInfo, "00-env-motel.png", "火烈鸟礁外观定制面板与面具槽就绪");
        addStep(testInfo, "S0 场景与外观面板前置", "passed",
          `场景=${appearanceBaseline?.locId ?? "无"} 身份=${identityBeforeMotel} 性别=${appearanceBaseline?.sex ?? "无"} 原面具=${maskRestoreTarget} 打开方式=${opened.method} 槽位=${slot.state?.selectedSlot ?? "无"} 选项=${maskSnap.options.length}`);
      });

      await test.step("A 组 RN-1127-0381/0382/0383 motel 面板逐款切换并应用", async () => {
        for (const t of TARGETS) {
          const sel = await selectMaskOption(page, { label: t.label, reason: `${CASE_ID}-${t.short}-select` });
          if (!sel.ok) {
            markRowFailed(testInfo, t.row, "input", `选择${t.label}失败（${sel.reason ?? "unknown"}）`);
            continue;
          }
          const applied = await applyLookAndWait(page, { expectedId: t.id, kind: "mask", reason: `${CASE_ID}-${t.short}-apply` });
          const auth = applied.authority ?? await readAppearanceAuthority(page);
          const panel = {
            label: t.label, id: t.id,
            pressed: sel.optionState?.pressed === true || sel.optionState?.selected === true,
            selectedLabel: sel.selectedLabel ?? null,
            studioTitle: sel.studioTitle ?? null,
            usedFallback: sel.usedFallback === true,
            appliedOk: applied.ok === true,
            applyReason: applied.reason ?? applied.clickError ?? null,
            lookMask: auth?.lookMask ?? null,
            maskLook: auth?.locPlayerMaskLook ?? null,
            storageMask: auth?.storageMask ?? null,
            remote: auth?.remote === true,
          };
          if (/apply-button-missing/.test(String(applied.reason ?? ""))) {
            markRowFailed(testInfo, t.row, "input", `应用按钮缺失（${applied.reason}）`, panel);
            continue;
          }
          await shot(page, testInfo, t.panelShot, `外观定制选中并应用${t.label}`);
          rows[t.row] = { status: "executed", panel, visualEvidence: `screenshot:${t.panelShot}`, visualNote: `${t.label}选中态以面板截图人读为准（硬判据为 aria-pressed/studioTitle/lookMask）` };
          addStep(testInfo, `${t.key} 面板切换并应用${t.label}`, panel.pressed && panel.studioTitle === t.label && panel.lookMask === t.id ? "passed" : "failed",
            `选项=${t.label} 选中=${panel.pressed ? "是" : "否"} 标题=${panel.studioTitle ?? "无"} 应用=${panel.appliedOk ? "成功" : "未确认"} 落库=${panel.lookMask ?? "无"} 佩戴值=${panel.maskLook ?? "无"} 存储=${panel.storageMask ?? "无"}`);
        }
      });

      await test.step("B 组 motel 换装 → 城内按 T 佩戴逐款核对", async () => {
        await closeAppearancePanel(page, { reason: `${CASE_ID}-before-city` });
        await ensureCleanUi(page).catch(() => undefined);
        const execRows = TARGETS.filter((t) => rows[t.row]?.status === "executed");
        if (!execRows.length) {
          addStep(testInfo, "B 组跳过", "failed", "无可穿戴行（面板阶段无已执行行）");
          return;
        }
        // 2026-12-18 源码复核：联机行动场景（城市）外观冻结——RealmClient send shop.setLook 在 scene!=="tavern" 时返回
        // 「请在大地图或火烈鸟礁换装」（net/realmClient.ts:1399-1408,1429-1431），GameSvr executeSyncGameplayCmd 同样拒绝 shop.*
        // 并吞掉 player.maskLook（game/server/gamesvr/room.ts:4382-4387）。因此每款面具必须先在火烈鸟礁改 look，再进城按 T 佩戴观察。
        const ensureMotelForLook = async (t) => {
          const auth = await readAppearanceAuthority(page);
          if (auth?.locId === SCENE_MOTEL) return { ok: true, via: "already-motel", locId: auth.locId };
          const back = await initTestEnv(page, SCENE_MOTEL, { force: false, ensureOnFoot: true, testInfo, why: `${CASE_ID}:${t.short}:motel` });
          return { ok: back.ok === true, via: "initTestEnv(motel)", locId: back.scene?.locId ?? null, reason: back.reason ?? null };
        };
        const travelCity = async (t) => {
          const init = await initTestEnv(page, SCENE_CITY, { force: false, ensureOnFoot: true, testInfo, why: `${CASE_ID}:${t.short}:city` });
          if (!init.ok) return { ok: false, reason: init.reason ?? "unknown" };
          await closeIntro(page);
          const auth = await readAppearanceAuthority(page);
          if (auth?.locKind !== "city") return { ok: false, reason: `不在城市场景（locId=${auth?.locId ?? "无"} kind=${auth?.locKind ?? "无"}）` };
          try {
            await prepareOpenSpot(page, { test, testInfo, reason: `${CASE_ID}:${t.short}:city` });
          } catch (err) {
            return { ok: false, reason: `开阔点/输入门禁未就绪：${String(err?.message ?? err).slice(0, 140)}` };
          }
          return { ok: true, auth };
        };
        for (let i = 0; i < TARGETS.length; i += 1) {
          const t = TARGETS[i];
          const prev = rows[t.row];
          if (prev?.status !== "executed") continue;
          // 1) 在火烈鸟礁（tavern）用与面板「应用」同一产品命令 shop.setLook 切到本行面具（联机安全区放行）
          const motel = await ensureMotelForLook(t);
          if (!motel.ok) {
            markRowFailed(testInfo, t.row, "scene", `返回火烈鸟礁失败（${motel.reason ?? "unknown"}）`, prev.panel ?? null);
            rows[t.row] = { ...rows[t.row], status: "failed", kind: "scene", reason: `返回火烈鸟礁失败（${motel.reason ?? "unknown"}）` };
            continue;
          }
          const sw = await switchLookByCommand(page, { slot: "mask", id: t.id, expectedId: t.id, reason: `${CASE_ID}-${t.short}-motel-switch` });
          summary.observed[`switch_${t.short}`] = { ok: sw.ok, reason: sw.reason ?? null, locId: (sw.authority ?? await readAppearanceAuthority(page))?.locId ?? null };
          if (!sw.ok) {
            markRowFailed(testInfo, t.row, "state", `火烈鸟礁切换外观失败（${sw.reason ?? "unknown"}）`, prev.panel ?? null);
            rows[t.row] = { ...rows[t.row], status: "failed", kind: "state", reason: `火烈鸟礁切换外观失败（${sw.reason ?? "unknown"}）` };
            continue;
          }
          // 2) 产品 travel.go 进城，按 T 戴面具后核对佩戴态与外观落库
          const city = await travelCity(t);
          if (!city.ok) {
            markRowFailed(testInfo, t.row, "scene", `进入 ${SCENE_CITY} 失败（${city.reason ?? "unknown"}）`, prev.panel ?? null);
            rows[t.row] = { ...rows[t.row], status: "failed", kind: "scene", reason: `进入 ${SCENE_CITY} 失败（${city.reason ?? "unknown"}）` };
            continue;
          }
          if (city.auth?.identity !== "civilian") {
            const civ = await ensureCivilian(page).catch((e) => ({ ok: false, method: "throw", reason: String(e?.message ?? e) }));
            summary.gm.push({ action: `ensureCivilian(${t.short})`, ok: civ.ok === true, method: civ.method ?? null, reason: civ.reason ?? null });
          }
          if (!godGuard) {
            godGuard = await beginGodGuard(page, { why: CASE_ID }).catch((e) => ({ ok: false, before: null, after: null, reason: String(e?.message ?? e) }));
            summary.gm.push({ action: "god-guard(begin)", ok: godGuard.ok === true, before: godGuard.before ?? null, after: godGuard.after ?? null, method: godGuard.action ?? null, reason: godGuard.reason ?? null });
            testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
          }
          const key = await pressMaskKey(page, { reason: `${CASE_ID}-${t.short}-maskup-T` });
          if (!key.ok) {
            markRowFailed(testInfo, t.row, "input", `T 输入未执行（${key.reason ?? "unknown"}）`, prev.panel ?? null);
            rows[t.row] = { ...rows[t.row], status: "failed", kind: "input", reason: `T 输入未执行（${key.reason ?? "unknown"}）` };
            continue;
          }
          const up = await waitMaskUp(page, { timeoutMs: 6_000 });
          if (up.ok) maskUpObserved = true;
          const doneHit = await pollUntil(() => readMaskState(page), (s2) => Boolean(s2 && s2.identity === "criminal" && s2.masked === true && s2.action === null), {
            timeoutMs: 12_000, pollMs: 160, label: `${CASE_ID}:${t.short}:maskup-done`, log: false,
          });
          await page.waitForTimeout(350);
          const settled = await readAppearanceAuthority(page);
          const worn = {
            switchOk: sw.ok === true,
            switchWhere: "motel",
            switchReason: sw.reason ?? null,
            command: sw.command ?? null,
            maskUpObserved: up.ok === true,
            identity: settled?.identity ?? null,
            masked: settled?.masked === true,
            maskLook: settled?.locPlayerMaskLook ?? null,
            lookMask: settled?.lookMask ?? null,
            storageMask: settled?.storageMask ?? null,
            remote: settled?.remote === true,
            locId: settled?.locId ?? null,
            locKind: settled?.locKind ?? null,
            action: settled?.action ?? null,
          };
          let shotOk = false;
          try { await shot(page, testInfo, t.wornShot, `城内佩戴${t.label}外观`); shotOk = true; } catch (e) { log("佩戴截图失败", t.wornShot, String(e?.message ?? e)); }
          rows[t.row] = {
            ...prev,
            worn,
            visualEvidence: `screenshot:${t.wornShot}`,
            visualNote: `角色面部呈现${t.label}外观以 ${t.wornShot} 关键画面人读为准（硬判据为 masked + maskLook/lookMask 稳定为目标 id）`,
            shotOk,
          };
          addStep(testInfo, `${t.key} 城内佩戴${t.label}外观`, worn.identity === "criminal" && worn.masked && worn.maskLook === t.id && worn.lookMask === t.id ? "passed" : "failed",
            `换装位置=火烈鸟礁 切换命令=${worn.switchOk ? "成功" : (worn.switchReason ?? "失败")} 身份=${worn.identity ?? "无"} 戴面具=${worn.masked ? "是" : "否"} 佩戴面具=${worn.maskLook ?? "无"} 外观落库=${worn.lookMask ?? "无"} 存储=${worn.storageMask ?? "无"} 场景=${worn.locId ?? "无"}`);
        }
        summary.limitations.push("联机行动场景外观冻结源码：shop.setLook 在城市（scene!==tavern）被 RealmClient 拒绝「请在大地图或火烈鸟礁换装」（net/realmClient.ts:1399-1408,1429-1431），GameSvr executeSyncGameplayCmd 也拒绝 shop.* 且忽略 player.maskLook（game/server/gamesvr/room.ts:4382-4387）；故每款面具先在火烈鸟礁用同一产品命令 shop.setLook 应用（与面板应用等价），再 travel.go 进城按 T 佩戴观察；旧用例在城内热切外观的假设与当前产品口径冲突，已按源码更新流程");
      });

    } finally {
      try {
        await closeAppearancePanel(page, { reason: `${CASE_ID}-cleanup` }).catch(() => ({ ok: false }));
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
          let curAuth = await readAppearanceAuthority(page);
          if (curAuth?.locId !== SCENE_MOTEL) {
            const back = await initTestEnv(page, SCENE_MOTEL, { force: false, ensureOnFoot: false, testInfo, why: `${CASE_ID}:cleanup-motel` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
            summary.cleanup.motelForRestore = { ok: back.ok === true, reason: back.reason ?? null, from: curAuth?.locId ?? null };
            curAuth = await readAppearanceAuthority(page);
          }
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
    expect(rows["RN-1127-0381"]?.status ?? "", "0381 行应实际执行").toBe("executed");
    expect(rows["RN-1127-0382"]?.status ?? "", "0382 行应实际执行").toBe("executed");
    expect(rows["RN-1127-0383"]?.status ?? "", "0383 行应实际执行").toBe("executed");
    expect(rows["RN-1127-0381"]?.panel?.pressed ?? false, "0381 宽檐面罩选项应选中").toBe(true);
    expect(rows["RN-1127-0381"]?.panel?.studioTitle ?? "", "0381 款式标题应为宽檐面罩").toBe("宽檐面罩");
    expect(rows["RN-1127-0381"]?.panel?.lookMask ?? "", "0381 应用后 look 应为 mask_27_type_1_paint_1").toBe("mask_27_type_1_paint_1");
    expect(rows["RN-1127-0381"]?.worn?.identity ?? "", "0381 佩戴时身份应为红名劫匪").toBe("criminal");
    expect(rows["RN-1127-0381"]?.worn?.masked ?? false, "0381 佩戴时 masked 应为是").toBe(true);
    expect(rows["RN-1127-0381"]?.worn?.maskLook ?? "", "0381 稳定后佩戴面具应为 mask_27_type_1_paint_1").toBe("mask_27_type_1_paint_1");
    expect(rows["RN-1127-0381"]?.worn?.lookMask ?? "", "0381 稳定后外观 look 应为 mask_27_type_1_paint_1").toBe("mask_27_type_1_paint_1");
    expect(rows["RN-1127-0382"]?.panel?.pressed ?? false, "0382 软帽面罩选项应选中").toBe(true);
    expect(rows["RN-1127-0382"]?.panel?.studioTitle ?? "", "0382 款式标题应为软帽面罩").toBe("软帽面罩");
    expect(rows["RN-1127-0382"]?.panel?.lookMask ?? "", "0382 应用后 look 应为 mask_34_type_1_paint_1").toBe("mask_34_type_1_paint_1");
    expect(rows["RN-1127-0382"]?.worn?.identity ?? "", "0382 佩戴时身份应为红名劫匪").toBe("criminal");
    expect(rows["RN-1127-0382"]?.worn?.masked ?? false, "0382 佩戴时 masked 应为是").toBe(true);
    expect(rows["RN-1127-0382"]?.worn?.maskLook ?? "", "0382 稳定后佩戴面具应为 mask_34_type_1_paint_1").toBe("mask_34_type_1_paint_1");
    expect(rows["RN-1127-0382"]?.worn?.lookMask ?? "", "0382 稳定后外观 look 应为 mask_34_type_1_paint_1").toBe("mask_34_type_1_paint_1");
    expect(rows["RN-1127-0383"]?.panel?.pressed ?? false, "0383 浅色面罩选项应选中").toBe(true);
    expect(rows["RN-1127-0383"]?.panel?.studioTitle ?? "", "0383 款式标题应为浅色面罩").toBe("浅色面罩");
    expect(rows["RN-1127-0383"]?.panel?.lookMask ?? "", "0383 应用后 look 应为 mask_38_type_1_paint_1").toBe("mask_38_type_1_paint_1");
    expect(rows["RN-1127-0383"]?.worn?.identity ?? "", "0383 佩戴时身份应为红名劫匪").toBe("criminal");
    expect(rows["RN-1127-0383"]?.worn?.masked ?? false, "0383 佩戴时 masked 应为是").toBe(true);
    expect(rows["RN-1127-0383"]?.worn?.maskLook ?? "", "0383 稳定后佩戴面具应为 mask_38_type_1_paint_1").toBe("mask_38_type_1_paint_1");
    expect(rows["RN-1127-0383"]?.worn?.lookMask ?? "", "0383 稳定后外观 look 应为 mask_38_type_1_paint_1").toBe("mask_38_type_1_paint_1");
    expect(maskUpObserved, "按 T 应观察到 maskUp 戴面具动作").toBe(true);
    expect(unmetRows, "三行业务均应执行（多行 spec 不允许跳过行冒充通过）").toEqual([]);
  });
});
