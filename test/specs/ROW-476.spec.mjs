/**
 * ROW-476 RN-1127-0091/0094/0096｜普通游客按 E 搜容器被拒 / 戴面具后再次尝试搜刮同一容器 / 按 X 备用键戴面具同样生效
 * 一句话目的：在迈阿密商店容器前验证普通游客菜单 blocked+按 E 被拒；按 T 转红名后同一容器可继续打开；再经产品
 *             设置键位表把备用键 mask 绑定为 X（默认 maskUp=KeyT/备用键空/X=越肩，冲突确认重置），按 X 同样进入 maskUp 并转 criminal。
 *
 * 设计原则：
 *   - 单 test / 一次前置：initTestEnv(roam, resetStory:false, force:true, ensureOnFoot:true) 归一场景；面板/菜单 UI 操作不走 guard.act，
 *     世界菜单按 E 与游戏内按键走 guard.act(allowPromptMenu:true, aliveProbe:false)；不把 g.act 返回 null 当结算。
 *   - 行级独立：RN-1127-0091/0094/0096 各有前置判断与 markRowFailed(kind)；不满足只 skip 该行并记原因，末尾 unmetRows 非空统一 前置未满足 skip。
 *   - 状态驱动等待：容器菜单/容器打开/maskUp 进入/动作结束/键位冲突确认全部 pollUntil/状态轮询；固定等待仅 shot 重试与按键后 600ms 结算防抖。
 *   - 硬断言只读产品权威状态：loc.menuOf option.blocked、DOM option.disabled、容器窗口/box/data.opened、g.p.identity、ch.masked、
 *     action.kind、localStorage 键位覆盖；提示文案/默认键位差异只记 summary/info。
 *   - 资源与归一：容器按 registryKey(page,"container",id) 过滤已消耗，打开成功即 markConsumed；身份记录 identityBefore，行间 ensureCivilian、
 *     finally restoreIdentity；本机键位记录 baselineRaw，finally 经产品设置 UI/GS 恢复（含移除空 `{}`）；本 spec 会经 maskUp 进入红名且不校验 HP，
 *     建红名前 beginGodGuard，finally 先恢复身份再按基线恢复锁血。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(roam) ok（失败 → scene skip）；ensureScene(roam/迈阿密)；beginGodGuard 基线；记录 identityBefore/keymap baseline；
 *            ensureCivilian（失败 → state skip）；筛 open_search 商店容器（跳过已消耗）→ prepareCityLootStand（失败候选记 tried，全失败 → state/input skip）
 *      动作：读容器菜单模型+DOM，确认平民 option.blocked 含「必须先戴面具成为红名劫匪」；截 00-env.png
 *      断言：容器菜单存在且 blocked 命中（A1）、DOM 禁用（A2）
 *      证据：00-env.png、476-091-menu.png
 *      结果：记录 container id/label/zone、identity=civilian、keymap raw 原值、tried
 *   A 组：RN-1127-0091 普通游客按 E 搜容器被拒
 *      前置：菜单模型已就绪；否则 markRowFailed(input/state)
 *      动作：截图 476-091-menu.png → 记录容器状态 → act(press e, allowPromptMenu:true) → 600ms 结算 → 读 readLootState/容器状态/mask 状态 → 截 476-091-after-e.png
 *      断言：容器未打开（containerIsOpen=false，A3）、identity 仍 civilian（A4）
 *      证据：476-091-menu.png、476-091-after-e.png
 *      结果：记录 blocked 文案、DOM disabled、after 状态
 *   B 组：RN-1127-0094 戴面具后再次尝试搜刮同一容器（按 T）
 *      前置：identity=civilian；按 T 进入 maskUp 4s 内未进入 → input skip；动作结束 10s 内未结束 → input skip
 *      动作：按 T（act aliveProbe:false allowPromptMenu:true）→ waitMaskUp → waitActionGone → 读 identity/masked；重新读取同一容器菜单 → 截 476-094-criminal-menu.png
 *            → 按 E（act）→ waitContainerOpened ≤10s → 截 476-094-container.png → closeLootIfOpen → 若打开成功登记 registry 消费
 *      断言：结束后 identity=criminal（A5）、masked=true（A6）；同容器菜单 option.blocked=null（A7）；容器已打开（A8）
 *      证据：476-094-criminal-menu.png、476-094-container.png
 *      结果：记录 mask 建立方式、菜单 blocked 前后、容器 key/打开结果
 *   C 组：RN-1127-0096 按 X 备用键戴面具同样生效
 *      前置：ensureCivilian（GM setup，失败 → state skip）→ prepareOpenSpot（开阔点）→ 经设置 UI 绑定备用键 mask=X（失败 → input skip）
 *      动作：bindBackupMaskToX（打开设置→捕获 mask→按 x→冲突确认重置→轮询 overrides.mask=KeyX→关设置）→ 按 X（act aliveProbe:false allowPromptMenu:true）
 *            → waitMaskUp → 截 476-096-maskup-x.png → waitActionGone → 截 476-096-done.png
 *      断言：键位覆盖 mask=KeyX（A9）；X 触发 action.kind=maskUp（A10）且期间 identity=civilian（A11）；完成后 identity=criminal（A12）、masked=true（A13）
 *      证据：476-096-maskup-x.png、476-096-done.png
 *      结果：记录默认键位差异（maskUp=KeyT/mask 默认空/shoulder=KeyX）、冲突确认信息、期间/完成状态
 *   Z 收尾（finally 必跑）
 *      动作：closeLootIfOpen → 恢复键位 baseline（restoreKeymapBaseline，含重开设置/移除空 {}）→ closeSettings → restoreIdentity(identityBefore)
 *            → restoreGodGuard → 截 99-restored.png → attach steps/summary → saveResult
 *      断言：截图完整性、A1–A13、多行守卫 unmetRows===[]（硬断言判失败，禁止 skip 落地）
 *      证据：99-restored.png、result.json
 *
 * 前置 / skip 条件（全部 前置未满足）：
 *   - scene：initTestEnv(roam) 失败 / 不在 roam（迈阿密）场景；当前地图无满足条件的 open_search 商店容器或全部已消耗（state 归容器资源）
 *   - input：prepareCityLootStand/resolveStand 未就绪（站位/朝向/菜单/可达失败，tried 记录）；按 E 菜单交互失败；按 T/X 4s 内未进入 maskUp；maskUp 10s 未结束；按 E 后 10s 容器未打开；设置/键位捕获/冲突确认失败
 *   - state：ensureCivilian/ensureCriminal 失败；容器菜单模型缺失/缺 option；菜单 option.blocked 非平民权限提示（key/option 前置不满足）；容器状态不可读（仅记录归因）
 *   - inventory：无（不读背包/物品数量前置；容器打开不取物）
 *
 * 资源预算：容器 reveal 为一次性服务端资源：按 registryKey(page,"container",id) 跳过已消耗，打开成功后 markConsumed（inter id + box key）；无 fresh 候选 → state skip。
 *           GM 仅做身份 setup/恢复与锁血守卫；无 GM 物品发放；键位 localStorage 记录原值并恢复。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、476-091-menu.png、476-091-after-e.png、476-094-criminal-menu.png、476-094-container.png、
 *   476-096-maskup-x.png、476-096-done.png、99-restored.png
 *
 * 断言顺序：边执行边截图/落盘 → finally 收尾 → 若有 unmetRows 则 前置未满足 skip → 截图完整性（缺失/过小 = []）→
 *           A1 blocked 提示包含 → A2 DOM disabled → A3 容器未打开 → A4 身份仍 civilian → A5 完成后 criminal → A6 masked=true →
 *           A7 同容器 blocked=null → A8 容器已打开 → A9 键位 mask=KeyX → A10 action.kind=maskUp → A11 期间 civilian → A12 完成后 criminal → A13 masked=true → 多行守卫 unmetRows===[]。
 * 预期耗时：60–120 秒（init 30–60s + 容器站位 10–20s + maskUp 3s + 设置改键/冲突 5–10s + 截图/恢复 5–10s；test.setTimeout 300s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { ensureScene } from "../flows/stand.mjs";
import { act } from "../flows/guard.mjs";
import { closeLootIfOpen } from "../flows/multi-option.mjs";
import { prepareCityLootStand } from "../flows/loot-interact.mjs";
import { ensureCivilian, readMaskState, waitMaskUp, waitActionGone, restoreIdentity } from "../flows/mask.mjs";
import { prepareOpenSpot } from "../flows/action-prep.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { registryKey, isConsumed, markConsumed } from "../flows/resource-budget.mjs";
import { closeSettings } from "../flows/b01-dev-b01-06.mjs";
import {
  listSimpleShopContainers, readContainerMenuState, readContainerGameState,
  containerIsOpen, waitContainerOpened, readMaskKeyBindings, bindBackupMaskToX, restoreKeymapBaseline,
} from "../flows/b00-dev-b00-06.mjs";

import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";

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
const CASE_ID = "ROW-476";
const ROW_REFUSE = "RN-1127-0091";
const ROW_REPEAT = "RN-1127-0094";
const ROW_BACKUP = "RN-1127-0096";
const SCENE_ID = "roam";
const SCENE_NAME = "迈阿密";
const NOTICE = "必须先戴面具成为红名劫匪";

const steps = [];
const shots = [];
const unmetRows = [];
const summary = {
  wi: "DEV-B00-06", scene: SCENE_ID, rows: {}, gm: [], container: {}, keymap: {}, mask: {}, blocker: {},
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0091/0094/0096｜普通游客按E搜容器被拒 / 戴面具后再次尝试搜刮同一容器 / 按X备用键戴面具同样生效",
      module: "搜刮与收益",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
      summary,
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
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 2; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(250);
  }
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  shots.push({ name, label, path: file, size });
  await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return file;
};
const markRowFailed = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "failed", kind, reason };
  unmetRows.push({ id, kind, reason });
  addStep(testInfo, id, "failed", `前置未满足(${kind}): ${reason}`);
};
const executeRow = (testInfo, id, message, data) => {
  summary.rows[id] = { status: "executed", ...data };
  addStep(testInfo, id, "passed", message);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-476｜游客到红名劫匪身份切换", () => {
  test("RN-1127-0091/0094/0096｜普通游客按E搜容器被拒 / 戴面具后再次尝试搜刮同一容器 / 按X备用键戴面具同样生效", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    saveResult(testInfo);

    let identityBefore = null;
    let godGuard = null;
    let keyBaselineRaw = null;
    let target = null;
    let menu091 = null;
    let stateBefore091 = null;
    let stateAfter091 = null;
    let maskAfter091 = null;
    let up094 = null;
    let done094 = null;
    let menu094 = null;
    let open094 = null;
    let bind096 = null;
    let maskOverride096 = null;
    let up096 = null;
    let done096 = null;
    let maskStart096 = null;

    try {
      await test.step("S0 场景、身份、容器与键位基线前置", async () => {
        const init = await initTestEnv(page, SCENE_ID, {
          resetStory: false, force: true, ensureOnFoot: true, testInfo, why: CASE_ID,
        });
        if (!init.ok) {
          addStep(testInfo, "S0 场景与输入前置", "failed", `initTestEnv(${SCENE_ID}) 失败：${init.reason ?? "unknown"}`);
          throw new Error( `前置未满足： 场景初始化失败（scene：initTestEnv(${SCENE_ID}) ${init.reason ?? "unknown"}）`);
        }
        await ensureScene(page, { test, testInfo, locId: SCENE_ID, nameIncludes: SCENE_NAME, reason: CASE_ID });
        godGuard = await beginGodGuard(page, { why: CASE_ID });
        testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
        const beforeState = await readMaskState(page);
        identityBefore = beforeState?.identity ?? "civilian";
        summary.identityBefore = identityBefore;
        const bindings = await readMaskKeyBindings(page);
        keyBaselineRaw = bindings.raw;
        summary.keymap.baselineRaw = keyBaselineRaw;
        summary.keymap.defaults = { maskUp: "KeyT", mask: "", shoulder: "KeyX" };
        const civ = await ensureCivilian(page);
        if (!civ.ok) {
          addStep(testInfo, "S0 场景与身份前置", "failed", `identity 复位普通游客失败（${civ.reason ?? civ.method}）`);
          throw new Error( `前置未满足： identity 复位普通游客失败（state：identity 无法建立 civilian）`);
        }
        summary.gm.push({ action: "ensureCivilian(GM setup)", ok: true, method: civ.method, identityBefore });

        const containers = await listSimpleShopContainers(page);
        summary.container.candidates = containers.length;
        if (!containers.length) {
          addStep(testInfo, "S0 容器候选", "failed", `当前地图无 open_search 商店容器（scene：locId=${SCENE_ID} 容器候选 0）`);
          throw new Error( `前置未满足： 当前地图无简单商店容器（state：容器候选为 0，locId=${SCENE_ID}）`);
        }
        const tried = [];
        for (const c of containers.slice(0, 8)) {
          const regKey = await registryKey(page, "container", c.id);
          if (regKey && isConsumed(regKey)) { tried.push({ id: c.id, reason: "consumed-before" }); continue; }
          const attempt = await prepareCityLootStand(page, c, { distance: 1.2, requireMenu: true });
          if (!attempt.ok) {
            if (String(attempt.reason ?? "").startsWith("oracle-invalid")) throw new Error(`oracle-invalid: ${attempt.reason}`);
            tried.push({ id: c.id, reason: attempt.reason ?? "stand-failed" });
            continue;
          }
          const m = await readContainerMenuState(page, c.id);
          if (!m.ok || !m.option) { tried.push({ id: c.id, reason: "menu-model-missing" }); continue; }
          const blocked = String(m.option.blocked ?? "");
          if (!/戴面具|红名|劫匪/.test(blocked)) {
            tried.push({ id: c.id, reason: `blocked-not-civilian-notice(${blocked || "null"})` });
            continue;
          }
          target = { ...c, regKey };
          menu091 = m;
          break;
        }
        summary.container.tried = tried;
        if (!target) {
          addStep(testInfo, "S0 容器与站位", "failed", `无可用简单商店容器（state/input：tried=${JSON.stringify(tried).slice(0, 400)}）`);
          throw new Error( `前置未满足： 无可站位的简单商店容器（state：容器/站位前置未满足，tried=${JSON.stringify(tried).slice(0, 400)}）`);
        }
        summary.container.selected = {
          id: target.id, label: target.label, zone: target.zone, zoneType: target.zoneType, zoneName: target.zoneName,
          blueprintId: target.blueprintId, regKey: target.regKey,
        };
        await shot(page, testInfo, "00-env.png", "场景与普通游客容器前就绪");
        addStep(testInfo, "S0 场景、身份与容器前置", "passed",
          `场景=${SCENE_ID}（${SCENE_NAME}）身份=普通游客 容器=${target.id}（${target.label ?? "无标签"}，${target.zoneName ?? target.zone ?? "?"}） 键位基线=${keyBaselineRaw ?? "无"}`);
      });

      await test.step("A 组：普通游客按 E 搜容器被拒（RN-1127-0091）", async () => {
        if (!menu091?.ok || !menu091.option) {
          menu091 = await readContainerMenuState(page, target.id);
        }
        if (!menu091?.ok || !menu091.option) {
          markRowFailed(testInfo, ROW_REFUSE, "input", `容器菜单模型不可读（input：menu/overlay 未渲染，container=${target.id}）`);
          return;
        }
        stateBefore091 = await readContainerGameState(page, target.id);
        await shot(page, testInfo, "476-091-menu.png", "普通游客容器菜单（搜索被禁用）");
        await act(page, () => page.keyboard.press("e"), { testInfo, reason: "ROW-476-091-press-e", allowPromptMenu: true, aliveProbe: false });
        await page.waitForTimeout(600);
        stateAfter091 = await readContainerGameState(page, target.id);
        maskAfter091 = await readMaskState(page);
        await shot(page, testInfo, "476-091-after-e.png", "普通游客按E被拒后");
        const blockedText = String(menu091.option.blocked ?? "");
        const domDisabled = menu091.domOption?.disabled === true;
        executeRow(testInfo, ROW_REFUSE,
          `容器=${target.id} 选项=${menu091.option.text || "无"} blocked=${blockedText || "无"} DOM禁用=${domDisabled ? "是" : "否"} 按E后容器打开=${containerIsOpen(stateAfter091, target.id) ? "是" : "否"} 身份=${maskAfter091?.identity ?? "无"}`,
          { option: menu091.option, domDisabled, blockedText, before: stateBefore091, after: stateAfter091, identity: maskAfter091?.identity ?? null });
      });

      await test.step("B 组：戴面具后再次尝试搜刮同一容器（RN-1127-0094）", async () => {
        const st0 = await readMaskState(page);
        if (st0?.identity !== "civilian") {
          markRowFailed(testInfo, ROW_REPEAT, "state", `起始 identity 非 civilian（state：identity=${st0?.identity ?? "无"}）`);
          return;
        }
        await act(page, () => page.keyboard.press("t"), { testInfo, reason: "ROW-476-094-press-t", allowPromptMenu: true, aliveProbe: false });
        up094 = await waitMaskUp(page, { timeoutMs: 4_000 });
        if (!up094.ok) {
          markRowFailed(testInfo, ROW_REPEAT, "input", `按 T 未进入 maskUp（input：menu/overlay 未响应，action=${JSON.stringify(up094.state?.action ?? null)}）`);
          return;
        }
        summary.mask.up094 = up094.state;
        done094 = await waitActionGone(page, { timeoutMs: 10_000 });
        if (!done094.ok) {
          markRowFailed(testInfo, ROW_REPEAT, "input", `maskUp 未在超时内结束（input：overlay/loading，action=${JSON.stringify(done094.state?.action ?? null)}）`);
          return;
        }
        summary.mask.done094 = done094.state;
        menu094 = await readContainerMenuState(page, target.id);
        if (!menu094?.ok || !menu094.option) {
          const retry = await prepareCityLootStand(page, target, { distance: 1.2, requireMenu: true });
          if (retry.ok) menu094 = await readContainerMenuState(page, target.id);
        }
        if (!menu094?.ok || !menu094.option) {
          markRowFailed(testInfo, ROW_REPEAT, "input", `红名后同一容器菜单不可读（input：menu/overlay 未就绪，container=${target.id}）`);
          return;
        }
        await shot(page, testInfo, "476-094-criminal-menu.png", "红名后同一容器菜单（搜索可用）");
        await act(page, () => page.keyboard.press("e"), { testInfo, reason: "ROW-476-094-press-e", allowPromptMenu: true, aliveProbe: false });
        open094 = await waitContainerOpened(page, target.id, { timeoutMs: 10_000, pollMs: 150 });
        await shot(page, testInfo, "476-094-container.png", "红名后同一容器打开");
        if (open094.ok) {
          const boxKey = open094.state?.boxKey ?? null;
          if (target.regKey) markConsumed(target.regKey, { id: target.id, boxKey, row: ROW_REPEAT, run: process.env.RN_RUN_ID ?? null });
          if (boxKey) {
            const bk = await registryKey(page, "container", boxKey);
            markConsumed(bk, { id: target.id, boxKey, row: ROW_REPEAT, run: process.env.RN_RUN_ID ?? null });
          }
        }
        await closeLootIfOpen(page).catch(() => false);
        executeRow(testInfo, ROW_REPEAT,
          `按T maskUp→${done094.state.identity}/${done094.state.masked ? "masked" : "unmasked"}；同容器菜单 blocked=${menu094.option.blocked ?? "无"}；按E容器打开=${open094.ok ? "是" : "否"}（box=${open094.state?.boxKey ?? "无"}）`,
          {
            maskUp: up094.state?.action ?? null, identity: done094.state.identity, masked: done094.state.masked,
            menuOption: menu094.option, containerOpened: open094.ok, containerState: open094.state,
          });
      });

      await test.step("C 组：按 X 备用键戴面具同样生效（RN-1127-0096）", async () => {
        const civ2 = await ensureCivilian(page);
        if (!civ2.ok) {
          markRowFailed(testInfo, ROW_BACKUP, "state", `identity 复位普通游客失败（state：identity 无法建立 civilian，${civ2.reason ?? civ2.method}）`);
          return;
        }
        summary.gm.push({ action: "ensureCivilian for backup-key row", ok: true, method: civ2.method });
        await closeLootIfOpen(page).catch(() => false);
        await prepareOpenSpot(page, { test, testInfo, reason: "ROW-476-open-spot-096" });
        bind096 = await bindBackupMaskToX(page, { test, testInfo, reason: "ROW-476-bind-mask-x" });
        if (!bind096.ok) {
          markRowFailed(testInfo, ROW_BACKUP, "input", `备用键 mask 绑定为 X 失败（input：设置/键位捕获/冲突确认未响应，stage=${bind096.stage ?? "bind"} reason=${bind096.reason ?? "unknown"}）`);
          return;
        }
        maskOverride096 = bind096.state?.overrides?.mask ?? bind096.after?.overrides?.mask ?? null;
        summary.keymap.bind096 = {
          conflict: bind096.conflict, confirmInfo: bind096.confirmInfo,
          overrideMask: maskOverride096, before: bind096.before?.mask ?? null,
        };
        await act(page, () => page.keyboard.press("x"), { testInfo, reason: "ROW-476-096-press-x", allowPromptMenu: true, aliveProbe: false });
        up096 = await waitMaskUp(page, { timeoutMs: 4_000 });
        maskStart096 = up096.state ?? null;
        if (!up096.ok) {
          markRowFailed(testInfo, ROW_BACKUP, "input", `按 X 未进入 maskUp（input：menu/overlay 未响应，action=${JSON.stringify(up096.state?.action ?? null)}）`);
          return;
        }
        await shot(page, testInfo, "476-096-maskup-x.png", "按X备用键触发戴面具动作");
        done096 = await waitActionGone(page, { timeoutMs: 10_000 });
        if (!done096.ok) {
          markRowFailed(testInfo, ROW_BACKUP, "input", `X 触发 maskUp 未在超时内结束（input：overlay/loading，action=${JSON.stringify(done096.state?.action ?? null)}）`);
          return;
        }
        await shot(page, testInfo, "476-096-done.png", "按X戴面具完成");
        executeRow(testInfo, ROW_BACKUP,
          `mask 绑定=${maskOverride096 ?? "无"}；按X触发动作=${maskStart096?.action?.kind ?? "无"}（期间身份=${maskStart096?.identity ?? "无"}）；完成身份=${done096.state.identity} masked=${done096.state.masked ? "是" : "否"}；默认差异：maskUp=KeyT mask默认空 shoulder=KeyX`,
          {
            overrideMask: maskOverride096, conflict: bind096.conflict, actionKind: maskStart096?.action?.kind ?? null,
            duringIdentity: maskStart096?.identity ?? null, finalIdentity: done096.state.identity,
            masked: done096.state.masked, finalAction: done096.state.action,
          });
      });
    } finally {
      try {
        await closeLootIfOpen(page).catch(() => false);
        const keyRestore = await restoreKeymapBaseline(page, keyBaselineRaw, { test, testInfo, reason: "ROW-476-key-restore" }).catch((err) => ({ ok: false, error: String(err?.message ?? err).slice(0, 120) }));
        summary.keymap.restore = keyRestore;
        await closeSettings(page).catch(() => undefined);
        if (identityBefore) {
          const restored = await restoreIdentity(page, identityBefore).catch((err) => ({ ok: false, error: String(err?.message ?? err).slice(0, 120) }));
          summary.identityRestore = restored;
        }
        if (godGuard) {
          const g = await restoreGodGuard(page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${g.before} after=${g.after} ok=${g.ok} method=${g.action}${g.reason ? ` reason=${g.reason}` : ""}` });
          summary.godGuardRestore = g;
          godGuard = null;
        }
        if (!page.isClosed()) await shot(page, testInfo, "99-restored.png", "收尾恢复键位/身份/容器").catch((err) => log("收尾截图失败", String(err?.message ?? err)));
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (unmetRows.length) {
      // [全 skip 零容忍] 移除 跳过用例 落地：行级缺口由末尾 expect(unmetRows).toEqual([]) 硬断言判失败
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]);

    // A 组（RN-1127-0091）：普通游客容器拒绝
    expect(String(menu091?.option?.blocked ?? ""), `平民容器菜单 blocked 应提示需戴面具成为红名（blocked=${menu091?.option?.blocked ?? "无"}）`).toContain(NOTICE); // A1
    expect(menu091?.domOption?.disabled, `平民容器「搜索」DOM 选项应 disabled（dom=${JSON.stringify(menu091?.domOption ?? null)}）`).toBe(true); // A2
    expect(containerIsOpen(stateAfter091, target.id), `平民按 E 后容器不应打开（state=${JSON.stringify(stateAfter091)}）`).toBe(false); // A3
    expect(maskAfter091?.identity, "平民按 E 被拒后身份应仍为 civilian").toBe("civilian"); // A4
    // B 组（RN-1127-0094）：按 T 后同一容器可继续
    expect(done094?.state?.identity, "按 T 完成 maskUp 后身份应为 criminal").toBe("criminal"); // A5
    expect(done094?.state?.masked, "按 T 完成 maskUp 后 masked 应为 true").toBe(true); // A6
    expect(menu094?.option?.blocked ?? null, `红名后同一容器菜单 option.blocked 应为空（实际=${menu094?.option?.blocked ?? "无"}）`).toBeNull(); // A7
    expect(open094?.ok === true && containerIsOpen(open094?.state, target.id), `红名后按 E 同一容器应能打开（open=${open094?.ok} state=${JSON.stringify(open094?.state ?? null)}）`).toBe(true); // A8
    // C 组（RN-1127-0096）：备用键 X 经设置绑定后同样生效
    expect(maskOverride096, `键位覆盖 mask 应已绑定为 KeyX（实际=${maskOverride096 ?? "无"}）`).toBe("KeyX"); // A9
    expect(up096?.state?.action?.kind, `按 X 后应进入 maskUp 动作（action=${JSON.stringify(up096?.state?.action ?? null)}）`).toBe("maskUp"); // A10
    expect(up096?.state?.identity, "按 X 进入 maskUp 期间身份应仍为 civilian（不提前变红名）").toBe("civilian"); // A11
    expect(done096?.state?.identity, "按 X 完成 maskUp 后身份应为 criminal").toBe("criminal"); // A12
    expect(done096?.state?.masked, "按 X 完成 maskUp 后 masked 应为 true").toBe(true); // A13
    expect(unmetRows, "三行业务均应执行（多行 spec 不允许跳过行冒充通过）").toEqual([]); // 多行守卫
  });
});
