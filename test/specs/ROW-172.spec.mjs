/**
 * ROW-172 RN-1127-0328/0330/0331｜改键后新键生效旧键失效 → 尝试把动作键设为 Esc → 尝试绑定 F6 语音 HUD
 * 一句话目的：在设置「控制设置」键位表用真实点击/按键完成蹲下 C→V 改键（源码默认 melee=KeyV 会先弹冲突确认，确认重置后保存），回游戏验证旧键 C 不再蹲下、新键 V 触发蹲下；再验证 Esc 取消改键捕获且原键位不变、F6 被保留键拦截并提示且原键位不变。
 *
 * 设计原则：
 *   - 单 test / 一次前置：`initTestEnv(motel)` 统一会话与场景（`test.use({scene:false})` + cases.json `selfScene:true`）；
 *     设置面板打开后的 UI 操作不走 `guard.act`（`clearOcclusion` 会关闭面板），仅 U 开设置与游戏内 C/V 按键走 `guard.act/guardPrecheck(aliveProbe:false, allowPromptMenu:true)`。
 *   - 每行独立前置与 rowFailed(kind)：某行前置/捕获未建立记 failed 并保留归因；末尾 `unmetRows` 硬断言统一拦截（零 skip，不伪记 executed）。
 *   - 等待全部产品状态驱动：设置面板/键位行（≤7s/5s）、捕获态 `data-capturing=true`（≤3s）、捕获结束（≤3.5s）、键帽/localStorage 覆盖（≤4s）、HUD 字幕（≤2.5s/100ms）、crouched 轮询（≤2.5s；负向 C 观察 0.9s 采样窗口）。
 *   - 硬断言只读产品状态：设置面板可见、键帽文本、`localStorage['robrun.keymap.v1']` 覆盖、`loc.player.crouched`、HUD 字幕出现；提示文案原文只记 summary/info（不硬判措辞）。
 *   - 口径以最新产品源码为准：① 默认 `melee=KeyV`，蹲下改 V 必触发冲突确认「这个键已经分配给 近战。要重置吗？」→ 点确认「重置」后保存（crouch=KeyV，melee 清空）；② Esc 走取消捕获分支（不绑定、不弹保留键 toast），记录捕获提示含「Esc 取消」，硬断言原键位不变；③ F6 由 `RESERVED_CODES` 拦截 → toast「该按键为系统保留键，不可修改」，记录实际提示。
 *   - 先截图/落盘（shot 校验 >1KB，失败抛错），最后统一断言；S0 记录键位基线并归一默认，finally 恢复基线/默认并关闭设置、恢复站立。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(motel) ok；closeIntro；ensureInput ok；否则记失败步骤并抛错（零 skip）
 *      动作：记录 localStorage['robrun.keymap.v1'] 原值（baselineRaw）→ 读设置/键位表（U）→ 若有覆盖点击「全部恢复默认键位」归一 → 轮询键位行（crouch/jump/shoulder 等）
 *      断言：设置面板可见（A1）
 *      证据：00-env.png、01-settings-controls.png
 *      结果：记录默认键帽基线（C/V/Space/X）；键位覆盖为空
 *   ── A 组：蹲下改 V 并验证新旧键（RN-1127-0328，CSV 1..4）──
 *   A1 RN-1127-0328
 *      前置：设置已开、controls 页签、键位行 crouch 存在且默认键帽 C；否则 rowFailed(input/state)
 *      动作：点击 crouch 键帽按钮 → 捕获态 → 按 v → 产品因默认 melee=KeyV 弹 confirmDialog（记录标题/正文）→ 点击 [data-role="confirm"]「重置」
 *            → 轮询对话框关闭、crouch 键帽 V、melee 未绑定、overrides.crouch==="KeyV" → 截 02-crouch-rebind-v.png
 *            → 关闭设置（Escape；确认无 escMenu）→ 若角色蹲下先按 V 恢复站立
 *            → 按 C（guardGameKey + 按住 900ms 采样：输入 keys 到达，但 crouched 始终 false）→ 截 03-after-c.png
 *            → 按 V（按住轮询 crouched===true）→ 截 04-after-v.png → 松开并再按 V 恢复站立（轮询 false）
 *      断言：设置打开；crouch 键帽 V 且覆盖 crouch=KeyV；按 C 后 crouched=false；按 V 后 crouched=true
 *      证据：02-crouch-rebind-v.png、03-after-c.png、04-after-v.png
 *      结果：角色恢复站立；键位覆盖 crouch=KeyV, melee=""（收尾归一）
 *   ── B 组：Esc 不可绑定（RN-1127-0330，CSV 2 项）──
 *   B1 RN-1127-0330
 *      前置：重新按 U 打开设置控制页；jump 默认键帽 Space 且无覆盖；否则 rowFailed(input/state)
 *      动作：点击 jump 键帽按钮进入捕获（记录捕获提示 hintText 含 Esc 取消）→ 截 05-esc-capture.png → 按 Escape
 *            → 轮询捕获结束（data-capturing=false）→ 读 jump 键帽仍 Space、overrides 无 jump → 截 06-esc-result.png
 *      断言：捕获已结束；jump 键帽仍 Space；overrides.jump 为空（原键位未改变）；捕获提示原文记 summary/info
 *      证据：05-esc-capture.png、06-esc-result.png
 *      结果：键位表仍为默认；不绑定 Esc
 *   ── C 组：F6 保留键（RN-1127-0331，CSV 2 项）──
 *   C1 RN-1127-0331
 *      前置：设置仍开；shoulder 默认键帽 X 且无覆盖；否则 rowFailed(input/state)
 *      动作：点击 shoulder 键帽按钮进入捕获 → 按 F6 → 轮询捕获结束且 HUD 字幕出现（≤2.5s，记录实际字幕文本）
 *            → 读 shoulder 键帽仍 X、overrides 无 shoulder → 截 07-f6-result.png
 *      断言：捕获已结束；HUD 字幕出现（保留键/不可修改提示）；shoulder 键帽仍 X；overrides.shoulder 为空；字幕原文记 summary/info
 *      证据：07-f6-result.png
 *      结果：键位表仍为默认
 *   Z 收尾（finally 必跑）
 *      动作：设置页内恢复键位默认并按 baselineRaw 逐项 UI 重绑（不可映射键记限制；不一致时回退恢复 localStorage 原值并记录限制）
 *            → 关闭设置（Escape/面板 API 兜底）→ 若玩家仍蹲下按当前蹲下键恢复站立 → 截 99-restored.png
 *      断言：截图完整性；unmetRows 为空；按断言清单统一硬断言
 *      证据：99-restored.png
 *      结果：键位/面板/姿态归一
 *
 * 前置 / 失败归因条件（全部 前置未满足；失败按硬断言/抛错，不 skip）：
 *   - scene：initTestEnv(motel) 失败 / 不在 motel 场景（locId/场景未就绪）
 *   - input：ensureInput 失败（overlay/loading 遮挡）；U 键无法打开设置面板/键位表行未渲染；键位捕获态未建立；关闭设置后输入仍被遮挡
 *   - state：键位表缺少 crouch/jump/shoulder 行或默认键帽与源码默认不符（option/menu 前置不满足）；归一后仍非站立（无法恢复站立）
 *   - inventory：无（不读背包/物品）
 *
 * 资源预算：无一次性资源（不消耗容器/门/存档槽；仅本机键位 localStorage，收尾恢复基线）。

 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、01-settings-controls.png、02-crouch-rebind-v.png、03-after-c.png、04-after-v.png、05-esc-capture.png、06-esc-result.png、07-f6-result.png、99-restored.png
 *
 * 断言顺序：边执行边截图/落盘（finally 收尾）→ 若有 unmetRows 则记失败步骤并由末尾硬断言拦截 → 证据截图完整性（缺失/过小 = []）→ A1 设置打开 → A2 键帽 V → A3 覆盖 crouch=KeyV → A4 按 C 不蹲 → A5 按 V 蹲下 → A6 Esc 捕获结束 → A8 jump 仍 Space → A9 无 jump 覆盖 → A10 F6 捕获结束 → A11 字幕出现 → A13 shoulder 仍 X → A14 无 shoulder 覆盖；info 仅记录提示原文。
 * 预期耗时：60–100 秒（init 10–20 秒 + 设置/捕获/冲突确认 8–15 秒 + 游戏内 C/V 观察 5–8 秒 + Esc/F6 4–6 秒 + 9 张截图/落盘 5–8 秒；test.setTimeout 240 秒）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { pollUntil } from "../flows/poll.mjs";
import {
  KEYMAP_STORE_KEY, readKeymapState, openSettingsControls, startKeyCapture, capturePress,
  confirmConflictReset, clickResetAllKeybinds, waitSubtitle, observeCrouchKey, guardGameKey,
  closeSettings, applyKeymapBaseline, keyOfCode,
} from "../flows/b01-dev-b01-06.mjs";

const CASE_ID = "ROW-172";
const ROW_REBIND = "RN-1127-0328";
const ROW_ESC = "RN-1127-0330";
const ROW_F6 = "RN-1127-0331";
const SCENE_ID = "motel";

const steps = [];
const shots = [];
const unmetRows = [];
const summary = {
  wi: "DEV-B01-06", scene: SCENE_ID, rows: {}, gm: [], keymap: { storeKey: KEYMAP_STORE_KEY }, rebind: {}, esc: {}, f6: {},
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, name: "RN-1127-0328/0330/0331｜改键后新键生效旧键失效 / 尝试把动作键设为Esc / 尝试绑定F6语音HUD", module: "载具与驾驶体验",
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
const rowFailed = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "failed", kind, reason };
  unmetRows.push({ id, kind, reason });
  addStep(testInfo, id, "failed", `前置未满足(${kind}): ${reason}`);
};
const executeRow = (testInfo, id, message, data) => {
  summary.rows[id] = { status: "executed", ...data };
  addStep(testInfo, id, "passed", message);
};
const rowOf = (state, id) => (state?.rows ?? []).find((r) => r.id === id) ?? null;
const hasOwn = (obj, key) => Boolean(obj) && Object.prototype.hasOwnProperty.call(obj, key);

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-172｜地图设置改键与收尾", () => {
  test("RN-1127-0328/0330/0331｜改键后新键生效旧键失效 / 尝试把动作键设为Esc / 尝试绑定F6语音HUD", async ({ game }, testInfo) => {
    test.setTimeout(240_000);
    const { page } = game;
    saveResult(testInfo);

    let baselineRaw = null;
    let settingsOpenState = null;
    let rebindResult = null;
    let afterC = null;
    let afterV = null;
    let escResult = null;
    let f6Result = null;
    let f6Toast = { ok: false, texts: [], matched: null };
    let restoreInfo = null;
    let closeInfo = null;

    try {
      await test.step("S0 场景、输入与设置键位表前置", async () => {
        const init = await initTestEnv(page, SCENE_ID, { force: false, ensureOnFoot: true, testInfo, why: CASE_ID });
        if (!init.ok) {
          addStep(testInfo, "S0 场景与输入前置", "failed", `场景初始化失败（locId/${SCENE_ID}）：${init.reason ?? "unknown"}`);
          throw new Error(`data-precondition: 场景初始化失败（scene：initTestEnv(${SCENE_ID}) ${init.reason ?? "unknown"}）`);
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 4_000 });
        if (!ub.ok) {
          addStep(testInfo, "S0 场景与输入前置", "failed", `输入被阻塞（loading/overlay）：${ub.reason ?? ub.overlay?.state ?? "unknown"}`);
          throw new Error(`data-precondition: 输入被阻塞（input：overlay/loading ${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
        }
        const st0 = await readKeymapState(page);
        baselineRaw = st0?.overridesRaw ?? null;
        summary.keymap.baselineRaw = baselineRaw;
        summary.keymap.baselineOverrides = st0?.overrides ?? {};
        await shot(page, testInfo, "00-env.png", "场景与输入就绪");

        const opened = await openSettingsControls(page, { testInfo, reason: "ROW-172-settings-open" });
        if (!opened.ok || !opened.state) {
          addStep(testInfo, "S0 打开设置控制页", "failed", `U 键/设置面板或键位表未就绪（input：menu/overlay 面板未出现）：${opened.reason ?? "unknown"}`);
          throw new Error(`data-precondition: 设置面板/键位表未就绪（input：menu/overlay 未渲染，reason=${opened.reason ?? "keybind-rows-missing"}）`);
        }
        settingsOpenState = opened.state;
        summary.keymap.settingsOpened = { panelIds: settingsOpenState.panelIds, rows: settingsOpenState.rows.length };
        if (Object.keys(settingsOpenState.overrides || {}).length > 0) {
          const reset = await clickResetAllKeybinds(page);
          if (!reset.ok) {
            addStep(testInfo, "S0 归一默认键位", "failed", `全部恢复默认键位未清空覆盖（state：menu/option 前置未满足，overrides=${JSON.stringify(reset.state?.overrides ?? {})}）`);
            throw new Error(`data-precondition: 键位归一失败（state：option/menu 前置未满足，overrides=${JSON.stringify(reset.state?.overrides ?? {})}）`);
          }
          settingsOpenState = reset.state ?? (await readKeymapState(page));
        }
        const norm = await pollUntil(
          () => readKeymapState(page),
          (s) => Boolean(s && s.rows.length > 0 && Object.keys(s.overrides || {}).length === 0
            && rowOf(s, "crouch")?.keyCap === "C" && rowOf(s, "jump")?.keyCap === "Space" && rowOf(s, "shoulder")?.keyCap === "X"),
          { timeoutMs: 4_000, pollMs: 150, label: "keybind-defaults" },
        );
        if (!norm.ok) {
          const s = norm.last ?? (await readKeymapState(page));
          rowFailed(testInfo, ROW_REBIND, "state", `默认键位归一未达标（state：option/menu 前置不满足，crouch=${rowOf(s, "crouch")?.keyCap ?? "无"} jump=${rowOf(s, "jump")?.keyCap ?? "无"} shoulder=${rowOf(s, "shoulder")?.keyCap ?? "无"} overrides=${JSON.stringify(s?.overrides ?? {})}）`);
          rowFailed(testInfo, ROW_ESC, "state", `默认键位基线未建立（state：option/menu 前置不满足）`);
          rowFailed(testInfo, ROW_F6, "state", `默认键位基线未建立（state：option/menu 前置不满足）`);
          return;
        }
        settingsOpenState = norm.last;
        await shot(page, testInfo, "01-settings-controls.png", "设置-控制设置键位表");
        addStep(testInfo, "S0 设置键位表前置", "passed",
          `场景=${SCENE_ID} 面板=是 键位行=${settingsOpenState.rows.length} 覆盖数=${Object.keys(settingsOpenState.overrides).length} 默认键帽 crouch=${rowOf(settingsOpenState, "crouch")?.keyCap} jump=${rowOf(settingsOpenState, "jump")?.keyCap} shoulder=${rowOf(settingsOpenState, "shoulder")?.keyCap}`);
      });

      await test.step("A 组：蹲下改为 V 并验证新旧键（RN-1127-0328）", async () => {
        const cur = await readKeymapState(page);
        if (!cur?.settingsVisible) {
          rowFailed(testInfo, ROW_REBIND, "input", "设置面板未打开（input：menu/overlay 面板被关闭）");
          rowFailed(testInfo, ROW_ESC, "input", "设置面板未打开（input：menu/overlay 面板被关闭）");
          rowFailed(testInfo, ROW_F6, "input", "设置面板未打开（input：menu/overlay 面板被关闭）");
          return;
        }
        const started = await startKeyCapture(page, "crouch");
        if (!started.ok) {
          rowFailed(testInfo, ROW_REBIND, "input", ` crouch 键位捕获态未建立（input：menu/option 面板未响应，reason=${started.reason ?? "unknown"}）`);
          return;
        }
        const pressed = await capturePress(page, "crouch", "v");
        const conflictRes = await pollUntil(
          () => readKeymapState(page),
          (s) => Boolean(s && (s.confirm.visible || (rowOf(s, "crouch")?.keyCap === "V" && (s.overrides || {}).crouch === "KeyV"))),
          { timeoutMs: 1_500, pollMs: 100, log: false },
        );
        let st = conflictRes.last ?? pressed.state ?? (await readKeymapState(page));
        const conflict = {
          visible: Boolean(st?.confirm?.visible),
          title: st?.confirm?.title ?? "",
          lines: st?.confirm?.lines ?? [],
          buttons: st?.confirm?.buttons ?? [],
        };
        if (conflict.visible) {
          const confirmed = await confirmConflictReset(page);
          st = confirmed.state ?? (await readKeymapState(page));
        }
        const settled = await pollUntil(
          () => readKeymapState(page),
          (s) => Boolean(s && !s.confirm.visible && rowOf(s, "crouch")?.keyCap === "V" && (s.overrides || {}).crouch === "KeyV"),
          { timeoutMs: 4_000, pollMs: 120, label: "crouch-rebind-settled" },
        );
        st = settled.last ?? (await readKeymapState(page));
        const crouchRow = rowOf(st, "crouch");
        const meleeRow = rowOf(st, "melee");
        rebindResult = {
          conflict, settled: settled.ok, capturingAfter: Boolean(st?.captureAny),
          crouchCap: crouchRow?.keyCap ?? null, meleeCap: meleeRow?.keyCap ?? null,
          overrideCrouch: (st?.overrides ?? {}).crouch ?? null,
          overrideMelee: hasOwn(st?.overrides, "melee") ? st.overrides.melee : null,
          overrides: { ...(st?.overrides ?? {}) },
        };
        summary.rebind = { conflict, ...rebindResult };
        await shot(page, testInfo, "02-crouch-rebind-v.png", "改键后键帽显示 V");
        if (!settled.ok) {
          rowFailed(testInfo, ROW_REBIND, "input", `蹲下改 V 未保存（input：menu/panel 未更新，crouch=${crouchRow?.keyCap ?? "无"} overrides=${JSON.stringify(st?.overrides ?? {})}）`);
          return;
        }

        const closed = await closeSettings(page);
        if (!closed.ok || closed.state?.settingsVisible) {
          rowFailed(testInfo, ROW_REBIND, "input", `设置面板无法关闭（input：menu/overlay 仍遮挡，via=${closed.via}）`);
          return;
        }
        // 若角色当前蹲着（异常残留），先按新蹲下键 V 恢复站立
        let pre = await readKeymapState(page);
        if (pre?.player?.crouched) {
          try {
            await guardGameKey(page, { testInfo, reason: "ROW-172-pre-stand" });
            await page.keyboard.press("v");
            await pollUntil(() => readKeymapState(page), (s) => Boolean(s && s.player.crouched === false), { timeoutMs: 2_500, pollMs: 120, log: false });
            pre = await readKeymapState(page);
          } catch { /* 失败由下方判断 */ }
        }
        if (pre?.player?.crouched) {
          rowFailed(testInfo, ROW_REBIND, "state", "无法恢复站立（state：input 前置未满足，crouched=true）");
          return;
        }
        afterC = await observeCrouchKey(page, "c", { expectCrouched: false, settleMs: 900, testInfo, reason: "ROW-172-c-negative" });
        await shot(page, testInfo, "03-after-c.png", "按 C 后未蹲下");
        afterV = await observeCrouchKey(page, "v", { expectCrouched: true, timeoutMs: 2_500, testInfo, reason: "ROW-172-v-positive" });
        await shot(page, testInfo, "04-after-v.png", "按 V 触发蹲下");
        // 再按 V 恢复站立（蹲下为切换键）；记录 info，失败留给断言
        let standRes = { ok: false };
        try {
          await guardGameKey(page, { testInfo, reason: "ROW-172-v-stand" });
          await page.keyboard.press("v");
          standRes = await pollUntil(() => readKeymapState(page), (s) => Boolean(s && s.player.crouched === false), { timeoutMs: 2_500, pollMs: 120, log: false });
        } catch { /* finally 仍会尝试恢复 */ }
        executeRow(testInfo, ROW_REBIND,
          `冲突确认=${conflict.visible ? "是" : "否"}；蹲下键帽=${rebindResult.crouchCap ?? "无"} 覆盖 crouch=${rebindResult.overrideCrouch ?? "无"}；近战键帽=${rebindResult.meleeCap ?? "无"}；按 C 蹲下=${afterC.observed ? "是" : "否"}（采样 ${afterC.samples.length} 次，输入 keys=${JSON.stringify(afterC.held.keys)}）；按 V 蹲下=${afterV.observed ? "是" : "否"}；再按 V 起身=${standRes.ok ? "是" : "否"}`,
          {
            conflict, crouchCap: rebindResult.crouchCap, meleeCap: rebindResult.meleeCap,
            overrideCrouch: rebindResult.overrideCrouch, overrideMelee: rebindResult.overrideMelee,
            afterC: { observed: afterC.observed, samples: afterC.samples, held: afterC.held }, afterV: { observed: afterV.observed, samples: afterV.samples, held: afterV.held },
            standAgain: standRes.ok,
          });
      });

      await test.step("B 组：尝试把动作键设为 Esc（RN-1127-0330）", async () => {
        const opened = await openSettingsControls(page, { testInfo, reason: "ROW-172-esc-settings" });
        if (!opened.ok || !opened.state || rowOf(opened.state, "jump")?.keyCap !== "Space" || hasOwn(opened.state.overrides, "jump")) {
          rowFailed(testInfo, ROW_ESC, "input", `重新打开设置/键位表失败或 jump 非默认（input：menu/option 前置未满足，settings=${opened.ok} jump=${rowOf(opened.state, "jump")?.keyCap ?? "无"}）`);
          return;
        }
        const started = await startKeyCapture(page, "jump");
        if (!started.ok) {
          rowFailed(testInfo, ROW_ESC, "input", `jump 捕获态未建立（input：menu/option 面板未响应，reason=${started.reason ?? "unknown"}）`);
          return;
        }
        const captureHint = started.state?.hintText ?? "";
        await shot(page, testInfo, "05-esc-capture.png", "Esc 捕获态（提示 Esc 取消）");
        const pressed = await capturePress(page, "jump", "Escape");
        const st = pressed.state ?? (await readKeymapState(page));
        const jumpRow = rowOf(st, "jump");
        escResult = {
          capturingStarted: true, captureHint, capturingAfter: Boolean(st?.captureAny),
          keyCap: jumpRow?.keyCap ?? null, overrideJump: hasOwn(st?.overrides, "jump") ? st.overrides.jump : null,
          overrides: { ...(st?.overrides ?? {}) }, confirmed: Boolean(st?.confirm?.visible),
        };
        summary.esc = { ...escResult };
        await shot(page, testInfo, "06-esc-result.png", "Esc 结果-原键位不变");
        if (!pressed.ok) {
          rowFailed(testInfo, ROW_ESC, "input", `Esc 后改键捕获未结束（input：menu/panel 未响应，capturing=${Boolean(st?.captureAny)}）`);
          return;
        }
        executeRow(testInfo, ROW_ESC,
          `捕获提示=${captureHint || "无"}；Esc 后捕获结束=${!escResult.capturingAfter ? "是" : "否"}；原键帽=${escResult.keyCap ?? "无"}；jump 覆盖=${escResult.overrideJump === null ? "无" : escResult.overrideJump}`,
          { hintText: captureHint, capturingAfter: escResult.capturingAfter, keyCap: escResult.keyCap, overrideJump: escResult.overrideJump });
      });

      await test.step("C 组：尝试绑定 F6 语音 HUD（RN-1127-0331）", async () => {
        let cur = await readKeymapState(page);
        if (!cur?.settingsVisible) {
          const opened = await openSettingsControls(page, { testInfo, reason: "ROW-172-f6-settings" });
          cur = opened.state ?? (await readKeymapState(page));
        }
        if (!cur?.settingsVisible || rowOf(cur, "shoulder")?.keyCap !== "X" || hasOwn(cur.overrides, "shoulder")) {
          rowFailed(testInfo, ROW_F6, "input", `设置/键位表或 shoulder 前置不满足（input：menu/option 未满足，settings=${Boolean(cur?.settingsVisible)} shoulder=${rowOf(cur, "shoulder")?.keyCap ?? "无"}）`);
          return;
        }
        const started = await startKeyCapture(page, "shoulder");
        if (!started.ok) {
          rowFailed(testInfo, ROW_F6, "input", `shoulder 捕获态未建立（input：menu/option 面板未响应，reason=${started.reason ?? "unknown"}）`);
          return;
        }
        // F6 触发保留键 toast（2.6s 显示窗口）：按一次 F6，随后轮询 HUD 字幕与捕获结束
        await page.keyboard.press("F6").catch(() => undefined);
        f6Toast = await waitSubtitle(page, "保留键|不可修改|占用", { timeoutMs: 2_500, pollMs: 100 });
        const pressed = await pollUntil(
          () => readKeymapState(page),
          (s) => {
            if (!s) return false;
            const row = s.rows.find((r) => r.id === "shoulder");
            return Boolean(row && !row.capturing) && !s.captureAny;
          },
          { timeoutMs: 2_000, pollMs: 100, label: "capture-end-shoulder" },
        );
        const st = pressed.last ?? (await readKeymapState(page));
        const shoulderRow = rowOf(st, "shoulder");
        f6Result = {
          capturingAfter: Boolean(st?.captureAny), keyCap: shoulderRow?.keyCap ?? null,
          overrideShoulder: hasOwn(st?.overrides, "shoulder") ? st.overrides.shoulder : null,
          overrides: { ...(st?.overrides ?? {}) }, toast: { ok: f6Toast.ok, texts: f6Toast.texts, matched: f6Toast.matched, source: f6Toast.source },
        };
        summary.f6 = { ...f6Result };
        await shot(page, testInfo, "07-f6-result.png", "F6 保留键提示与原键位不变");
        if (!pressed.ok) {
          rowFailed(testInfo, ROW_F6, "input", `F6 后改键捕获未结束（input：menu/panel 未响应，capturing=${Boolean(st?.captureAny)}）`);
          return;
        }
        executeRow(testInfo, ROW_F6,
          `F6 字幕=${f6Toast.matched ?? "未捕获"}；捕获结束=${!f6Result.capturingAfter ? "是" : "否"}；原键帽=${f6Result.keyCap ?? "无"}；shoulder 覆盖=${f6Result.overrideShoulder === null ? "无" : f6Result.overrideShoulder}`,
          { hintText: f6Toast.matched ?? "", captureHint: started.state?.hintText ?? "", capturingAfter: f6Result.capturingAfter, keyCap: f6Result.keyCap, overrideShoulder: f6Result.overrideShoulder, toast: f6Result.toast });
      });
    } finally {
      try {
        let cur = await readKeymapState(page);
        const keymapDirty = Boolean(cur && cur.overridesRaw !== baselineRaw);
        // 即使中途异常导致设置已关，只要键位覆盖与基线不一致也要重新打开设置做 UI 恢复
        if (keymapDirty && !cur.settingsVisible) {
          const reopened = await openSettingsControls(page, { testInfo, reason: "ROW-172-key-restore" }).catch(() => ({ ok: false }));
          cur = reopened.state ?? (await readKeymapState(page));
        }
        if (cur?.settingsVisible) {
          restoreInfo = await applyKeymapBaseline(page, baselineRaw);
          summary.keymap.restore = { applied: restoreInfo.applied, skipped: restoreInfo.skipped, overridesAfter: restoreInfo.overridesAfter };
          if (restoreInfo.rawAfter !== baselineRaw) {
            const emptyOverrides = Object.keys(restoreInfo.overridesAfter ?? {}).length === 0;
            if (baselineRaw === null && emptyOverrides) {
              await page.evaluate((key) => {
                try { localStorage.removeItem(key); } catch { /* ignore */ }
              }, KEYMAP_STORE_KEY).catch(() => undefined);
              summary.keymap.baselineFallback = "localStorage-remove-empty-overrides";
            } else if (baselineRaw !== null) {
              await page.evaluate((cfg) => {
                try { localStorage.setItem(cfg.key, cfg.raw); } catch { /* ignore */ }
              }, { key: KEYMAP_STORE_KEY, raw: baselineRaw }).catch(() => undefined);
              summary.keymap.baselineFallback = "localStorage-only(restart-page-for-runtime-keymap)";
            }
          }
        }
        closeInfo = await closeSettings(page);
        summary.keymap.close = { ok: closeInfo.ok, via: closeInfo.via, escMenu: closeInfo.escMenu };
        cur = await readKeymapState(page);
        if (cur?.player?.crouched) {
          const crouchCode = (cur.overrides || {}).crouch ?? "KeyC";
          const crouchKey = keyOfCode(crouchCode) || "c";
          await page.bringToFront().catch(() => undefined);
          await page.keyboard.press(crouchKey).catch(() => undefined);
          await pollUntil(() => readKeymapState(page), (s) => Boolean(s && s.player.crouched === false), { timeoutMs: 2_000, pollMs: 120, log: false }).catch(() => undefined);
          summary.keymap.standRestore = { key: crouchKey, ok: !(await readKeymapState(page))?.player?.crouched };
        }
        if (!page.isClosed()) await shot(page, testInfo, "99-restored.png", "收尾恢复键位/面板/姿态").catch((err) => log("收尾截图失败", String(err?.message ?? err)));
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (unmetRows.length) {
      addStep(testInfo, "未执行行汇总", "failed", `前置未满足：存在未执行行（${unmetRows.map((r) => `${r.id}:${r.kind}:${r.reason}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]); // 证据完整性

    // 硬断言：只读设置/键位/角色产品状态；提示文案只记 summary
    expect(settingsOpenState.settingsVisible, "U 键应打开设置面板（#ui .panel[data-panel=settings]）").toBe(true); // A1
    expect(rebindResult.crouchCap, `蹲下改 V 后键帽应显示 V（实际=${rebindResult.crouchCap ?? "无"}）`).toBe("V"); // A2
    expect(rebindResult.overrideCrouch, `localStorage 键位覆盖 crouch 应为 KeyV（实际=${rebindResult.overrideCrouch ?? "无"}）`).toBe("KeyV"); // A3
    expect(afterC.observed, `改键后按 C 不应再进入蹲下（观察=${afterC.observed}，采样=${JSON.stringify(afterC.samples)}）`).toBe(false); // A4
    expect(afterV.observed, `改键后按 V 应触发蹲下（观察=${afterV.observed}，采样=${JSON.stringify(afterV.samples)}）`).toBe(true); // A5
    expect(escResult.capturingAfter, "按 Esc 后应结束改键捕获（未把 Esc 绑定为动作）").toBe(false); // A6
    expect(escResult.keyCap, `Esc 取消后 jump 键帽应保持默认 Space（实际=${escResult.keyCap ?? "无"}）`).toBe("Space"); // A8
    expect(escResult.overrideJump, "Esc 取消后不应产生 jump 键位覆盖").toBeNull(); // A9
    expect(f6Result.capturingAfter, "按 F6 后应结束改键捕获").toBe(false); // A10
    expect(f6Toast.ok, `按 F6 应出现保留键/不可修改提示（字幕=${JSON.stringify(f6Toast.texts)}）`).toBe(true); // A11
    expect(f6Result.keyCap, `F6 被拒后 shoulder 键帽应保持默认 X（实际=${f6Result.keyCap ?? "无"}）`).toBe("X"); // A13
    expect(f6Result.overrideShoulder, "F6 被拒后不应产生 shoulder 键位覆盖").toBeNull(); // A14
    expect(unmetRows, "三行业务均应执行（多行 spec 不允许跳过行冒充通过）").toEqual([]); // 多行守卫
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
