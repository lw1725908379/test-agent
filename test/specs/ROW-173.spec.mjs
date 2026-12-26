/**
 * ROW-173 RN-1127-0332~0334｜冲突键提示与恢复默认 → 聊天中输入 E 不触发交互 → 缩放窗口至窄屏记录各界面布局
 * 一句话目的：在 settings 控制页制造冲突键并确认重置/恢复默认（记录实际提示与保存结果）；站在警局前台前按 Enter 开聊天输入 E，确认输入框显示 E 且交互菜单/对象状态不变；把视口缩到窄屏后依次运行 Tab 背包、M 地图、确认弹窗（成交/危险确认共用 confirmDialog）与警局前台菜单，记录布局/裁切/退出行为（YC 记录类，不宣称移动端适配）。
 *
 * 设计原则：
 *   - 单 test / 一次前置：`initTestEnv(roam)`（selfScene：`test.use({scene:false})` + cases.json `selfScene:true`；roam 提供警局前台 `policedesk` 交互点）；
 *     面板打开后的 UI 键鼠操作不走 guard.act（clean 遮挡会关面板）；仅开面板的 Tab/M/U/E/Enter 与游戏内按键走 guard.act(aliveProbe:false, allowPromptMenu:true)。
 *   - 每行独立前置与 rowFailed(kind)：0332/0333/0334 各行失败记 failed 并保留归因；末尾 `unmetRows` 硬断言统一拦截（零 skip，不伪记 executed）。
 *   - 等待全部产品状态驱动：键位捕获/键帽/overrides、confirmDialog 开闭、世界菜单、聊天面板/输入框/值、面板开闭、视口 innerWidth/Height 与布局；无固定 sleep 当就绪。
 *   - 硬断言只读产品状态/结构：localStorage['robrun.keymap.v1'] 覆盖、键帽文本、`#ui .panel[data-panel]` 可见面板、`chat.open/value/focused`、交互对象指纹/菜单标题、视口尺寸、面板开闭；冲突/提示文案、裁切/遮挡明细只记 summary/info。
 *   - 不写死坐标：警局前台目标从 `loc.inter` 运行时查询（kind=policedesk，label=拉美西斯），`resolveStand` 解析站位/朝向/prompt（flow 内复用 stand.mjs）；不贴模、不入水。
 *   - 成对恢复：S0 记录键位基线与原视口尺寸，finally 无条件恢复视口（回读 innerWidth/Height）、恢复键位基线（默认 + UI 重绑/回退限制记录）、关闭所有面板、若蹲下恢复站立；截 99-restored.png。
 *   - 先截图/落盘（shot 校验 >1KB，失败抛错），最后统一断言。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(roam) ok（scene 失败抛错）；closeIntro；ensureInput ok（input 挡住则抛错）
 *      动作：记录原视口 innerWidth/Height/dpr；记录 localStorage['robrun.keymap.v1'] 原值；U 打开设置→控制设置页签（键位行渲染）→ 若有旧覆盖“全部恢复默认键位”
 *      断言：设置面板/键位行可用（供 0332）；若不可用 rowFailed(0332 input)
 *      证据：00-env.png
 *      结果：默认键帽（jump Space / melee V / shoulder X）与空覆盖；原视口/键位基线留档
 *   ── A 组：冲突键提示与恢复默认（RN-1127-0332）──
 *   A1 RN-1127-0332
 *      前置：设置已开、键位默认；否则 rowFailed(state/input)
 *      动作：先改 jump→KeyY（无冲突，验证可修改键位）→ 改 melee(V)→X（与默认 shoulder=X 冲突）→ 轮询 confirmDialog 出现并记录标题/正文/按钮
 *            → 截 01-conflict-dialog.png → 点击 [data-role="confirm"]「重置」→ 轮询对话框关闭、melee 键帽 X、shoulder 未绑定、overrides melee=KeyX/shoulder="" → 截 02-conflict-applied.png
 *            → 点击「全部恢复默认键位」→ 轮询 overrides 空、jump Space/melee V/shoulder X → 截 03-keybind-reset.png
 *      断言：对话框出现（panelIds 含 confirmDialog）；提示文案只记 summary；重置后 meleeCap=X/shoulderCap=未绑定/override shoulder=""；恢复默认后 overrideCount=0、meleeCap=V、jumpCap=Space
 *      证据：01-conflict-dialog.png、02-conflict-applied.png、03-keybind-reset.png
 *      结果：键位恢复默认；关闭设置
 *   ── B 组：聊天中输入 E 不触发交互（RN-1127-0333）──
 *   B1 RN-1127-0333
 *      前置：警局前台交互点存在且 resolveStand 站位成功（否则回退其它可交互点给聊天行；警局点失败记录并影响 0334）
 *      动作：轮询世界交互菜单出现 → 读 before 交互对象语义快照（对象字段指纹/promptTitle/menuIds/actionKind/面板）→ 截 04-chat-open.png 前先 Enter 开聊天？
 *            顺序：截 04-chat-open.png（聊天打开）→ 输入 E（不按 Enter，不发送）→ 读 chatState（value/focused）→ 读 during 快照（面板仅 chat、动作空、指纹未变）
 *            → 截 05-chat-typed-e.png → Escape 关闭聊天（确认 open=false 且无 escMenu）→ 等世界菜单恢复 → 读 after 快照 → 截 06-chat-closed.png
 *      断言：chat.open=true、chat.value==="E"、chat.focused=true；during.panelIds===["chat"]、during.actionKind===null；after.promptTitle===before.promptTitle、after.objectFingerprint===before.objectFingerprint
 *      证据：04-chat-open.png、05-chat-typed-e.png、06-chat-closed.png
 *      结果：聊天关闭、未发送消息、交互未触发、对象状态未变；角色仍在警局前台前
 *   ── C 组：窄屏布局记录（RN-1127-0334）──
 *   C1 RN-1127-0334
 *      前置：警局前台站位成功（否则 rowFailed(scene)）；记录原视口
 *      动作：视口缩到窄屏（目标宽 max(640,min(960,floor(origW/2))) 高 max(480,min(700,floor(origH/2))) 且保证小于原视口）并回读 innerWidth/Height
 *            → 测 HUD（.hud 与 hud-tl/tr/bc/br/toasts rect/越界子元素）截 07-narrow-hud.png
 *            → Tab 开背包 → 测 panel rect/裁切 → 截 08-narrow-inventory.png → Escape 关闭（记录 via/escMenu）
 *            → M 开地图 → 测 map panel/city-map-view/controls/zoom rail/rail → 截 09-narrow-map.png → Escape 关闭
 *            → U 开设置→其他页→点危险操作入口（logoutRealm/resetOnline）→ confirmDialog（成交/危险确认共用组件，不确认）→ 测布局 → 截 10-narrow-confirm.png → Escape 取消关闭 → 关设置
 *            → 等世界菜单在警局前台恢复 → 测 [data-rn-component=interaction-menu] 布局与选项 → 截 11-narrow-police-menu.png
 *            → 按 E 打开警局前台默认项面板（警徽库/警局装备/对话之一）→ 测布局 → 截 12-narrow-police-panel.png → Escape 关闭
 *      断言：视口变窄；HUD rect 有尺寸；背包/地图/确认框/警局菜单面板打开；四个界面关闭成功（inventoryClosed/mapClosed/confirmClosed/policePanelClosed）
 *      证据：07-narrow-hud.png、08-narrow-inventory.png、09-narrow-map.png、10-narrow-confirm.png、11-narrow-police-menu.png、12-narrow-police-panel.png
 *      结果：记录各界面 rect/clip/overflow/越界子元素样本与关闭方式（只记 summary，不据此宣称移动端适配）；视口待收尾恢复
 *   Z 收尾（finally 必跑）
 *      动作：恢复视口到原 innerWidth/Height 并回读 → 关闭所有可见面板（chat/inventory/map/confirmDialog/settings/policedesk/policeEquip/dialogue/escMenu）
 *            → 恢复键位默认并按 baselineRaw UI 重绑（不可映射键记限制，必要时回退 localStorage 原值）→ 若蹲下恢复站立 → 截 99-restored.png
 *      断言：截图完整性；unmetRows 为空；按断言清单统一硬断言
 *   ──
 * 前置 / 失败归因条件（全部 前置未满足；失败按硬断言/抛错，不 skip）：
 *   - scene：initTestEnv(roam) 失败/不在 roam；警局前台交互点缺失或 resolveStand 站位失败（scene：交互点/站位未满足）
 *   - input：ensureInput 失败（overlay/loading 遮挡）；U 打开设置/键位表未渲染；Tab/M/确认入口/聊天面板/输入框/世界菜单/警局面板未打开；视口缩放后 innerWidth 未变（loading/menu 前置未满足）
 *   - state：键位默认归一失败、冲突键未弹确认框、聊天输入框不可用（menu/option 前置未满足）
 *   - inventory：无（不读背包/物品；背包面板仅测布局）
 *
 * 资源预算：无一次性资源（不消耗容器/门/存档槽；不改身份/背包/现金/任务；不确认危险/交易操作；聊天输入不发送）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、01-conflict-dialog.png、02-conflict-applied.png、03-keybind-reset.png、04-chat-open.png、05-chat-typed-e.png、06-chat-closed.png、
 *   07-narrow-hud.png、08-narrow-inventory.png、09-narrow-map.png、10-narrow-confirm.png、11-narrow-police-menu.png、12-narrow-police-panel.png、99-restored.png
 *
 * 断言顺序：边执行边截图/落盘（finally 收尾）→ unmetRows 非空则记失败步骤并由末尾硬断言拦截 → 证据截图完整性（缺失/过小 = []）→ 0332（对话框/提示 info/重置保存/恢复默认）→ 0333（chat open/value/focused、during 面板与动作、after 提示与对象指纹未变）→ 0334（视口变窄、HUD 测量、四界面打开、四界面关闭）。
 * 预期耗时：2–3 分钟（init roam 15–35 秒 + 键位冲突/重置 8–15 秒 + 站位/聊天 8–15 秒 + 视口/四界面布局 15–25 秒 + 14 张截图/落盘 8–12 秒；test.setTimeout 360 秒）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { closeChat, readChatState } from "../flows/chat.mjs";
import {
  KEYMAP_STORE_KEY, readKeymapState, openSettingsControls, startKeyCapture, capturePress,
  confirmConflictReset, clickResetAllKeybinds, closeSettings, applyKeymapBaseline, keyOfCode,
  listInteractableCandidates, standAtFirstInteractable, readWorldMenuLayout, readInteractionSnapshot,
  readPanelFlags, openPanelByKey, closePanelByEscape, openChatGuarded, typeChatGuarded,
  readViewport, resizeViewport, measureLayout, LAYOUT_SELECTORS,
} from "../flows/b01-dev-b01-07.mjs";
import { act } from "../flows/guard.mjs";

const CASE_ID = "ROW-173";
const ROW_KEYBIND = "RN-1127-0332";
const ROW_CHAT = "RN-1127-0333";
const ROW_LAYOUT = "RN-1127-0334";
const SCENE_ID = "roam";
const POLICE_PANEL_IDS = ["policedesk", "policeEquip", "dialogue"];

const steps = [];
const shots = [];
const unmetRows = [];
const summary = {
  wi: "DEV-B01-07", scene: SCENE_ID, rows: {}, gm: [],
  conflict: {}, chat: {}, layout: { hud: null, inventory: null, map: null, confirm: null, policeMenu: null, policePanel: null },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, name: "RN-1127-0332~0334｜冲突键提示与恢复默认 / 聊天中输入E不触发交互 / 缩放窗口后Tab与地图不遮挡", module: "载具与驾驶体验",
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

test.describe("ROW-173｜地图设置改键与收尾", () => {
  test("RN-1127-0332~0334｜冲突键提示与恢复默认 / 聊天中输入E不触发交互 / 缩放窗口后Tab与地图不遮挡", async ({ game }, testInfo) => {
    test.setTimeout(360_000);
    const { page } = game;
    saveResult(testInfo);

    let baselineRaw = null;
    let origViewport = null;
    let finalViewport = null;
    let keybindState0 = null;
    let conflictInfo = null;
    let savedInfo = null;
    let resetInfo = null;
    let chatTarget = null;
    let promptBefore = "";
    let menuBefore = null;
    let objectBefore = "";
    let chatOpenState = null;
    let typedState = null;
    let duringChat = null;
    let afterChat = null;
    let chatClosed = null;
    let pdStand = null;
    let narrowAfter = null;
    let layout = null;
    let restoreInfo = null;
    let keyRestoreInfo = null;
    let cleanupClosed = [];

    try {
      await test.step("S0 场景、输入、视口与键位基线", async () => {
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
        origViewport = await readViewport(page);
        summary.originalViewport = origViewport;
        const st0 = await readKeymapState(page);
        baselineRaw = st0?.overridesRaw ?? null;
        summary.keymapBaselineRaw = baselineRaw;
        summary.keymapBaselineOverrides = st0?.overrides ?? {};
        await shot(page, testInfo, "00-env.png", "场景与输入就绪");

        const opened = await openSettingsControls(page, { testInfo, reason: "ROW-173-settings-open" });
        if (!opened.ok || !opened.state) {
          rowFailed(testInfo, ROW_KEYBIND, "input", `U 键/设置面板或键位表未就绪（input：menu/overlay 面板未渲染，reason=${opened.reason ?? "unknown"}）`);
          return;
        }
        keybindState0 = opened.state;
        if (Object.keys(keybindState0.overrides || {}).length > 0) {
          const reset0 = await clickResetAllKeybinds(page);
          keybindState0 = reset0.state ?? (await readKeymapState(page));
        }
        summary.keymap0 = { panelIds: keybindState0?.panelIds ?? [], rows: keybindState0?.rows?.length ?? 0, overrides: keybindState0?.overrides ?? {} };
        addStep(testInfo, "S0 前置", "passed",
          `场景=${SCENE_ID} 视口=${origViewport?.w}x${origViewport?.h} 设置面板=是 键位行=${keybindState0?.rows?.length ?? 0} 覆盖数=${Object.keys(keybindState0?.overrides ?? {}).length}`);
      });

      await test.step("A 组：冲突键提示与恢复默认（RN-1127-0332）", async () => {
        let st = keybindState0 ?? (await readKeymapState(page));
        if (!st?.settingsVisible) {
          const reopened = await openSettingsControls(page, { testInfo, reason: "ROW-173-conflict-settings" });
          st = reopened.state ?? (await readKeymapState(page));
        }
        if (!st?.settingsVisible) {
          rowFailed(testInfo, ROW_KEYBIND, "input", "设置面板未打开（input：menu/overlay 面板被关闭）");
          return;
        }
        if (Object.keys(st.overrides || {}).length > 0) {
          await clickResetAllKeybinds(page);
          st = (await readKeymapState(page)) ?? st;
        }
        if (rowOf(st, "melee")?.keyCap !== "V" || rowOf(st, "shoulder")?.keyCap !== "X" || rowOf(st, "jump")?.keyCap !== "Space") {
          rowFailed(testInfo, ROW_KEYBIND, "state", `默认键位不符（state：option/menu 前置未满足，melee=${rowOf(st, "melee")?.keyCap ?? "无"} shoulder=${rowOf(st, "shoulder")?.keyCap ?? "无"} jump=${rowOf(st, "jump")?.keyCap ?? "无"}）`);
          return;
        }
        // 先修改一个键位（jump → KeyY，无冲突）
        const jumpCapStart = await startKeyCapture(page, "jump");
        if (!jumpCapStart.ok) {
          rowFailed(testInfo, ROW_KEYBIND, "input", `jump 捕获态未建立（input：menu/option 面板未响应，reason=${jumpCapStart.reason ?? "unknown"}）`);
          return;
        }
        const jumpPress = await capturePress(page, "jump", "y");
        let jumpOk = await pollUntil(
          () => readKeymapState(page),
          (s) => Boolean(s && !s.confirm.visible && rowOf(s, "jump")?.keyCap === "Y" && (s.overrides || {}).jump === "KeyY"),
          { timeoutMs: 3_000, pollMs: 120, label: "jump-rebind-y" },
        );
        if (!jumpOk.ok) {
          rowFailed(testInfo, ROW_KEYBIND, "input", `预置改键 jump→Y 未保存（input：menu/panel 未更新，jump=${rowOf(jumpPress.state, "jump")?.keyCap ?? "无"} overrides=${JSON.stringify(jumpPress.state?.overrides ?? {})}）`);
          return;
        }
        // 冲突：melee(V) → X（已分配给 shoulder）
        const meleeCap = await startKeyCapture(page, "melee");
        if (!meleeCap.ok) {
          rowFailed(testInfo, ROW_KEYBIND, "input", `melee 捕获态未建立（input：menu/option 面板未响应，reason=${meleeCap.reason ?? "unknown"}）`);
          return;
        }
        const conflictPress = await capturePress(page, "melee", "x");
        const dialogRes = await pollUntil(
          () => readKeymapState(page),
          (s) => Boolean(s && s.confirm.visible && s.panelIds.includes("confirmDialog")),
          { timeoutMs: 2_500, pollMs: 100, label: "conflict-dialog" },
        );
        let cst = dialogRes.last ?? (await readKeymapState(page));
        conflictInfo = {
          dialogOpen: Boolean(dialogRes.ok),
          panelIds: cst?.panelIds ?? [],
          title: cst?.confirm?.title ?? "",
          lines: cst?.confirm?.lines ?? [],
          buttons: cst?.confirm?.buttons ?? [],
        };
        summary.conflict.dialog = { ...conflictInfo };
        if (!conflictInfo.dialogOpen) {
          rowFailed(testInfo, ROW_KEYBIND, "state", `冲突键未弹出确认框（state：option/menu 前置未满足，overrides=${JSON.stringify(cst?.overrides ?? {})}）`);
          return;
        }
        await shot(page, testInfo, "01-conflict-dialog.png", "冲突键确认框");
        const confirmed = await confirmConflictReset(page);
        const savedRes = await pollUntil(
          () => readKeymapState(page),
          (s) => Boolean(s && !s.confirm.visible && !s.panelIds.includes("confirmDialog")
            && rowOf(s, "melee")?.keyCap === "X" && rowOf(s, "shoulder")?.keyCap === "未绑定"
            && (s.overrides || {}).melee === "KeyX" && (s.overrides || {}).shoulder === ""),
          { timeoutMs: 4_000, pollMs: 120, label: "conflict-settled" },
        );
        const sst = savedRes.last ?? (await readKeymapState(page));
        savedInfo = {
          confirmed: confirmed.ok, settled: savedRes.ok,
          meleeCap: rowOf(sst, "melee")?.keyCap ?? null,
          shoulderCap: rowOf(sst, "shoulder")?.keyCap ?? null,
          jumpCap: rowOf(sst, "jump")?.keyCap ?? null,
          overrideMelee: (sst?.overrides ?? {}).melee ?? null,
          overrideShoulder: hasOwn(sst?.overrides, "shoulder") ? sst.overrides.shoulder : null,
          overrides: { ...(sst?.overrides ?? {}) },
        };
        summary.conflict.saved = { ...savedInfo };
        await shot(page, testInfo, "02-conflict-applied.png", "冲突确认后键位保存结果");
        if (!savedRes.ok) {
          rowFailed(testInfo, ROW_KEYBIND, "input", `冲突确认后键位未保存（input：menu/panel 未更新，melee=${savedInfo.meleeCap} shoulder=${savedInfo.shoulderCap} overrides=${JSON.stringify(savedInfo.overrides)}）`);
          return;
        }
        // 恢复默认
        const resetAll = await clickResetAllKeybinds(page);
        const resetRes = await pollUntil(
          () => readKeymapState(page),
          (s) => Boolean(s && Object.keys(s.overrides || {}).length === 0
            && rowOf(s, "melee")?.keyCap === "V" && rowOf(s, "shoulder")?.keyCap === "X" && rowOf(s, "jump")?.keyCap === "Space"),
          { timeoutMs: 4_000, pollMs: 120, label: "keybind-reset-default" },
        );
        const rst = resetRes.last ?? (await readKeymapState(page));
        resetInfo = {
          overrideCount: Object.keys(rst?.overrides ?? {}).length,
          meleeCap: rowOf(rst, "melee")?.keyCap ?? null,
          shoulderCap: rowOf(rst, "shoulder")?.keyCap ?? null,
          jumpCap: rowOf(rst, "jump")?.keyCap ?? null,
          resetAllOk: resetAll.ok,
        };
        summary.conflict.reset = { ...resetInfo };
        await shot(page, testInfo, "03-keybind-reset.png", "全部恢复默认键位");
        if (!resetRes.ok) {
          rowFailed(testInfo, ROW_KEYBIND, "input", `全部恢复默认键位未生效（input：menu/panel 未更新，overrides=${JSON.stringify(rst?.overrides ?? {})} melee=${resetInfo.meleeCap} jump=${resetInfo.jumpCap}）`);
          return;
        }
        executeRow(testInfo, ROW_KEYBIND,
          `预置改键 jump→Y；冲突提示=${conflictInfo.title || "已弹出"}（正文=${conflictInfo.lines.join(" / ") || "无"}）；确认重置后 melee=${savedInfo.meleeCap} shoulder=${savedInfo.shoulderCap}（覆盖 shoulder=${JSON.stringify(savedInfo.overrideShoulder)} melee=${savedInfo.overrideMelee}）；恢复默认后覆盖数=${resetInfo.overrideCount} melee=${resetInfo.meleeCap} jump=${resetInfo.jumpCap}`,
          { conflict: conflictInfo, saved: savedInfo, reset: resetInfo });
        // 关闭设置，进入游戏交互/聊天
        const closed = await closeSettings(page);
        if (!closed.ok) summary.conflict.close = { ok: closed.ok, via: closed.via };
      });

      await test.step("B 组：聊天中输入 E 不触发交互（RN-1127-0333）", async () => {
        // 关掉可能残留的设置/面板
        if ((await readPanelFlags(page, "settings")).visible) await closePanelByEscape(page, "settings");
        // 警局前台优先；失败回退其它可交互点给聊天行
        let cands = await listInteractableCandidates(page, ["policedesk"]);
        pdStand = cands.length ? await standAtFirstInteractable(page, cands, { maxTries: 1 }) : { ok: false, tried: [] };
        summary.stand = { policeDeskCandidates: cands.length, policeDesk: pdStand.tried };
        let stand = pdStand;
        if (!stand.ok) {
          const fb = await listInteractableCandidates(page, ["city_fence", "bank", "parking", "heli_terminal", "talk", "vendor", "policedesk"]);
          stand = await standAtFirstInteractable(page, fb, { maxTries: 3 });
          summary.stand.fallback = stand.tried;
        }
        if (!stand.ok || !stand.target) {
          rowFailed(testInfo, ROW_CHAT, "scene", `找不到可站位交互点（scene：站位/交互点未满足，tried=${JSON.stringify(summary.stand)}）`);
          return;
        }
        chatTarget = stand.target;
        summary.stand.chatTarget = { id: chatTarget.id, kind: chatTarget.kind, label: chatTarget.label };
        const menuReady = await pollUntil(() => readWorldMenuLayout(page), (m) => Boolean(m && m.open), { timeoutMs: 3_500, pollMs: 150, label: "world-menu-before-chat" });
        const menu0 = menuReady.last ?? (await readWorldMenuLayout(page));
        if (!menuReady.ok) {
          rowFailed(testInfo, ROW_CHAT, "input", `交互提示菜单未出现（input：menu/overlay 未就绪 target=${chatTarget.id} kind=${chatTarget.kind} block=${menu0?.state ? "read" : "none"}）`);
          return;
        }
        const before = await readInteractionSnapshot(page, chatTarget.id);
        promptBefore = before?.promptTitle ?? "";
        menuBefore = before?.menuIds ?? [];
        objectBefore = before?.objectFingerprint ?? "";
        summary.chat.before = { promptTitle: promptBefore, menuIds: menuBefore, object: before?.object ?? {}, actionKind: before?.actionKind ?? null, panelIds: before?.panelIds ?? [], inReach: before?.interactionBlock ?? null };

        const opened = await openChatGuarded(page, { testInfo, reason: "ROW-173-chat-open" });
        chatOpenState = opened.state;
        if (!opened.ok || !chatOpenState?.open) {
          rowFailed(testInfo, ROW_CHAT, "input", `Enter 未打开聊天面板/输入框（input：menu/overlay 未渲染，open=${opened.ok} via=${chatOpenState?.via ?? "无"}）`);
          return;
        }
        if (chatOpenState.disabled) {
          rowFailed(testInfo, ROW_CHAT, "state", `聊天输入框不可用（state：menu/option 前置未满足，disabled=true via=${chatOpenState.via ?? "无"}）`);
          return;
        }
        await shot(page, testInfo, "04-chat-open.png", "聊天面板打开");
        const typed = await typeChatGuarded(page, "E", { delay: 80 });
        const typedRes = await pollUntil(
          () => readChatState(page),
          (s) => Boolean(s && s.open && s.exists && s.value === "E" && s.focused),
          { timeoutMs: 2_000, pollMs: 120, label: "chat-value-E" },
        );
        typedState = typedRes.last ?? typed;
        duringChat = await readInteractionSnapshot(page, chatTarget.id);
        await shot(page, testInfo, "05-chat-typed-e.png", "聊天框输入 E");
        const closedChat = await closeChat(page);
        chatClosed = { open: closedChat.open, escMenu: closedChat.escMenu, via: closedChat.via ?? null };
        await pollUntil(() => readChatState(page), (s) => Boolean(s && !s.open), { timeoutMs: 2_500, pollMs: 120, label: "chat-close" }).catch(() => null);
        await pollUntil(() => readWorldMenuLayout(page), (m) => Boolean(m && m.open), { timeoutMs: 3_500, pollMs: 150, label: "world-menu-after-chat" }).catch(() => null);
        afterChat = await readInteractionSnapshot(page, chatTarget.id);
        await shot(page, testInfo, "06-chat-closed.png", "聊天关闭后交互未触发");
        executeRow(testInfo, ROW_CHAT,
          `目标=${chatTarget.kind}/${chatTarget.label}；聊天打开=${chatOpenState.open} 值=${typedState?.value ?? "无"} 聚焦=${typedState?.focused ? "是" : "否"}；聊天中面板=${JSON.stringify(duringChat?.panelIds ?? [])} 动作=${duringChat?.actionKind ?? "无"}；关闭后 open=${chatClosed.open} escMenu=${chatClosed.escMenu} 提示标题=${afterChat?.promptTitle ?? "无"}（前=${promptBefore || "无"}） 对象指纹未变=${afterChat?.objectFingerprint === objectBefore ? "是" : "否"}`,
          {
            target: { id: chatTarget.id, kind: chatTarget.kind, label: chatTarget.label },
            before: summary.chat.before,
            typed: { value: typedState?.value ?? null, focused: Boolean(typedState?.focused), via: typedState?.via ?? null },
            during: { panelIds: duringChat?.panelIds ?? [], actionKind: duringChat?.actionKind ?? null, objectFingerprint: duringChat?.objectFingerprint ?? null },
            closed: chatClosed,
            after: { promptTitle: afterChat?.promptTitle ?? null, menuIds: afterChat?.menuIds ?? [], objectFingerprint: afterChat?.objectFingerprint ?? null, panelIds: afterChat?.panelIds ?? [], actionKind: afterChat?.actionKind ?? null },
          });
      });

      await test.step("C 组：缩放窗口至窄屏记录布局（RN-1127-0334）", async () => {
        if (!pdStand?.ok) {
          rowFailed(testInfo, ROW_LAYOUT, "scene", `警局前台交互点缺失或站位失败（scene：policedesk 交互点/站位未满足，tried=${JSON.stringify(pdStand?.tried ?? [])}）`);
          return;
        }
        const vw0 = origViewport?.w ?? (await readViewport(page))?.w ?? 0;
        const vh0 = origViewport?.h ?? (await readViewport(page))?.h ?? 0;
        const planW = Math.max(640, Math.min(960, Math.floor(vw0 * 0.5)));
        const planH = Math.max(480, Math.min(700, Math.floor(vh0 * 0.5)));
        const targetW = vw0 > 0 ? Math.min(planW, Math.max(1, vw0 - 160)) : planW;
        const targetH = vh0 > 0 ? Math.min(planH, Math.max(1, vh0 - 120)) : planH;
        const resized = await resizeViewport(page, targetW, targetH);
        narrowAfter = resized.after;
        summary.layout.resize = { before: resized.before, after: resized.after, wanted: resized.wanted, via: resized.via, ok: resized.ok };
        if (!resized.ok) {
          rowFailed(testInfo, ROW_LAYOUT, "input", `视口缩放未生效（input：loading/menu 前置未满足，innerWidth=${resized.after?.w ?? "无"} 需要=${targetW}）`);
          return;
        }
        // 视口就绪以产品布局回读为准（HUD 根可测量且 innerWidth/Height 与目标一致），不用固定 sleep
        const hudReady = await pollUntil(
          () => measureLayout(page, LAYOUT_SELECTORS.hud),
          (m) => Boolean(m && m.viewport?.w === narrowAfter?.w && m.viewport?.h === narrowAfter?.h && m.items?.[0]?.found),
          { timeoutMs: 2_000, pollMs: 100, label: "narrow-hud-ready" },
        );
        const hudMeasure = hudReady.last ?? (await measureLayout(page, LAYOUT_SELECTORS.hud));

        const errors = [];
        layout = {
          hud: null, inventory: null, map: null, confirm: null, policeMenu: null, policePanel: null,
          inventoryClosed: false, mapClosed: false, confirmClosed: false, policePanelClosed: false,
        };
        // 1) HUD
        layout.hud = hudMeasure;
        summary.layout.hud = hudMeasure;
        await shot(page, testInfo, "07-narrow-hud.png", "窄屏主 HUD");

        // 2) Tab 背包
        const invOpen = await openPanelByKey(page, "Tab", "inventory", { testInfo, reason: "ROW-173-inventory" });
        layout.inventoryOpened = Boolean(invOpen.ok);
        if (!invOpen.ok) errors.push("Tab 背包面板未打开（input：menu/overlay 面板未出现）");
        else {
          layout.inventory = await measureLayout(page, LAYOUT_SELECTORS.inventory);
          summary.layout.inventory = layout.inventory;
          await shot(page, testInfo, "08-narrow-inventory.png", "窄屏背包面板");
          const cInv = await closePanelByEscape(page, "inventory");
          layout.inventoryClosed = Boolean(cInv.ok);
          layout.inventoryExit = { via: cInv.via, escMenu: cInv.escMenu };
          if (cInv.escMenu) await closePanelByEscape(page, "escMenu");
          if (!cInv.ok) errors.push(`背包面板未能关闭（input：menu/overlay，via=${cInv.via}）`);
        }

        // 3) M 地图
        const mapOpen = await openPanelByKey(page, "m", "map", { testInfo, reason: "ROW-173-map" });
        layout.mapOpened = Boolean(mapOpen.ok);
        if (!mapOpen.ok) errors.push("M 地图面板未打开（input：menu/overlay 面板未出现）");
        else {
          await pollUntil(() => readPanelFlags(page, "map"), (f) => Boolean(f && f.visible), { timeoutMs: 3_000, pollMs: 150, log: false }).catch(() => null);
          layout.map = await measureLayout(page, LAYOUT_SELECTORS.map);
          summary.layout.map = layout.map;
          await shot(page, testInfo, "09-narrow-map.png", "窄屏地图面板");
          const cMap = await closePanelByEscape(page, "map");
          layout.mapClosed = Boolean(cMap.ok);
          layout.mapExit = { via: cMap.via, escMenu: cMap.escMenu };
          if (cMap.escMenu) await closePanelByEscape(page, "escMenu");
          if (!cMap.ok) errors.push(`地图面板未能关闭（input：menu/overlay，via=${cMap.via}）`);
        }

        // 4) 确认弹窗（设置-其他-危险操作，与成交确认共用 confirmDialog；仅记录布局，不确认）
        const settingsOpen = await openSettingsControls(page, { testInfo, reason: "ROW-173-narrow-settings" });
        if (!settingsOpen.ok) errors.push("U 设置面板未打开（input：menu/overlay 面板未出现）");
        else {
          const otherTab = page.locator('#ui .panel[data-panel="settings"] [role="tab"][data-tab="other"]').first();
          if (await otherTab.count().catch(() => 0)) await otherTab.click({ timeout: 3_000 }).catch(() => undefined);
          const dangerSel = '#ui .panel[data-panel="settings"] [data-action-id="logoutRealm"], #ui .panel[data-panel="settings"] [data-action-id="resetOnline"]';
          const dangerBtn = page.locator(dangerSel).first();
          let dangerOk = false;
          const dangerRes = await pollUntil(async () => (await dangerBtn.count().catch(() => 0)) > 0, Boolean, { timeoutMs: 3_000, pollMs: 120, log: false }).catch(() => ({ ok: false }));
          dangerOk = Boolean(dangerRes.ok);
          if (!dangerOk) errors.push("设置页无 confirmDialog 入口（input：menu/option 未渲染 logoutRealm/resetOnline）");
          else {
            await dangerBtn.click({ timeout: 3_000 }).catch(() => undefined);
            const confirmRes = await pollUntil(() => readPanelFlags(page, "confirmDialog"), (f) => Boolean(f && (f.visible || f.has)), { timeoutMs: 3_500, pollMs: 150, label: "confirm-open" });
            layout.confirmOpened = Boolean(confirmRes.ok);
            if (!confirmRes.ok) errors.push("confirmDialog 未打开（input：menu/overlay 面板未出现）");
            else {
              const st = await readKeymapState(page);
              layout.confirm = await measureLayout(page, LAYOUT_SELECTORS.confirm);
              layout.confirmMeta = { title: st?.confirm?.title ?? "", lines: st?.confirm?.lines ?? [], buttons: st?.confirm?.buttons ?? [], panelIds: st?.panelIds ?? [] };
              summary.layout.confirm = { measure: layout.confirm, meta: layout.confirmMeta };
              await shot(page, testInfo, "10-narrow-confirm.png", "窄屏确认弹窗（不确认）");
              const cConfirm = await closePanelByEscape(page, "confirmDialog");
              layout.confirmClosed = Boolean(cConfirm.ok);
              layout.confirmExit = { via: cConfirm.via, escMenu: cConfirm.escMenu };
              if (cConfirm.escMenu) await closePanelByEscape(page, "escMenu");
              if (!cConfirm.ok) errors.push(`确认弹窗未能取消关闭（input：menu/overlay，via=${cConfirm.via}）`);
            }
          }
          // 关闭设置
          const closedSettings = await closePanelByEscape(page, "settings");
          layout.settingsExit = { via: closedSettings.via, escMenu: closedSettings.escMenu };
          if (closedSettings.escMenu) await closePanelByEscape(page, "escMenu");
        }

        // 5) 警局菜单（回到警局前台站位/朝向）
        let menuNow = await readWorldMenuLayout(page);
        if (!menuNow.open && pdStand?.target) {
          const reStand = await standAtFirstInteractable(page, [pdStand.target], { maxTries: 1 });
          summary.layout.policeRestand = reStand.tried;
          await pollUntil(() => readWorldMenuLayout(page), (m) => Boolean(m && m.open), { timeoutMs: 3_000, pollMs: 150, log: false }).catch(() => null);
          menuNow = await readWorldMenuLayout(page);
        }
        layout.policeMenuOpened = Boolean(menuNow.open);
        layout.policeMenu = { open: menuNow.open, dom: menuNow.dom, title: menuNow.state?.title ?? menuNow.prompt?.title ?? "", options: (menuNow.state?.options ?? []).map((o) => ({ id: o.id ?? null, text: o.text ?? "", blocked: o.blocked ?? null })) };
        layout.policeMenuMeasure = await measureLayout(page, LAYOUT_SELECTORS.policeMenu);
        summary.layout.policeMenu = { ...layout.policeMenu, measure: layout.policeMenuMeasure };
        await shot(page, testInfo, "11-narrow-police-menu.png", "窄屏警局前台菜单");
        if (!layout.policeMenuOpened) errors.push("警局前台世界交互菜单未出现（input：menu/overlay 未就绪）");
        else {
          try {
            await act(page, () => page.keyboard.press("e"), { testInfo, reason: "ROW-173-police-option", aliveProbe: false, allowPromptMenu: true });
          } catch { /* 下方按面板轮询判断 */ }
          const openedPanel = await pollUntil(
            () => readKeymapState(page),
            (s) => Boolean(s && s.panelIds.some((id) => POLICE_PANEL_IDS.includes(id))),
            { timeoutMs: 3_500, pollMs: 150, label: "police-panel-open" },
          );
          const panelSt = openedPanel.last ?? (await readKeymapState(page));
          const panelId = (panelSt?.panelIds ?? []).find((id) => POLICE_PANEL_IDS.includes(id)) ?? null;
          layout.policePanelOpened = Boolean(openedPanel.ok && panelId);
          layout.policePanelId = panelId;
          if (!layout.policePanelOpened) {
            errors.push(`警局菜单按 E 未打开面板（input：menu/overlay 未出现，panelIds=${JSON.stringify(panelSt?.panelIds ?? [])}）`);
          } else {
            layout.policePanel = await measureLayout(page, LAYOUT_SELECTORS.policePanel);
            summary.layout.policePanel = { panelId, measure: layout.policePanel };
            await shot(page, testInfo, "12-narrow-police-panel.png", "窄屏警局面板");
            const cPanel = await closePanelByEscape(page, panelId);
            layout.policePanelClosed = Boolean(cPanel.ok);
            layout.policePanelExit = { via: cPanel.via, escMenu: cPanel.escMenu };
            if (cPanel.escMenu) await closePanelByEscape(page, "escMenu");
            if (!cPanel.ok) errors.push(`警局面板未能关闭（input：menu/overlay，via=${cPanel.via}）`);
          }
        }
        layout.errors = errors;
        summary.layout.errors = errors;
        if (errors.length) {
          rowFailed(testInfo, ROW_LAYOUT, "input", errors.join("；"));
          return;
        }
        const hudItem = layout.hud?.items?.[0] ?? null;
        const toClipText = (m) => (m?.items ?? []).filter((i) => i.found && (i.clip.left || i.clip.top || i.clip.right || i.clip.bottom || i.overflowX || i.overflowY || i.outside > 0)).map((i) => `${i.name}:clip=${JSON.stringify(i.clip)}/overflowX=${i.overflowX}/overflowY=${i.overflowY}/outside=${i.outside}`).join("；") || "无越界";
        executeRow(testInfo, ROW_LAYOUT,
          `视口 ${vw0}x${vh0}→${narrowAfter?.w}x${narrowAfter?.h}；HUD rect=${hudItem?.rect ? `${hudItem.rect.w}x${hudItem.rect.h}` : "无"}；背包=${layout.inventoryOpened ? "开" : "否"}/${layout.inventoryClosed ? "关" : "否"} 裁切=${toClipText(layout.inventory)}；地图=${layout.mapOpened ? "开" : "否"}/${layout.mapClosed ? "关" : "否"} 裁切=${toClipText(layout.map)}；确认框=${layout.confirmOpened ? "开" : "否"}/${layout.confirmClosed ? "关" : "否"} 裁切=${toClipText(layout.confirm)}；警局菜单=${layout.policeMenuOpened ? "开" : "否"} 选项=${layout.policeMenu?.options?.length ?? 0}；警局面板=${layout.policePanelId ?? "无"}/${layout.policePanelClosed ? "关" : "否"}`,
          {
            viewport: { before: { w: vw0, h: vh0 }, after: narrowAfter },
            hud: layout.hud,
            inventory: { measure: layout.inventory, opened: layout.inventoryOpened, closed: layout.inventoryClosed, exit: layout.inventoryExit },
            map: { measure: layout.map, opened: layout.mapOpened, closed: layout.mapClosed, exit: layout.mapExit },
            confirm: { measure: layout.confirm, meta: layout.confirmMeta, opened: layout.confirmOpened, closed: layout.confirmClosed, exit: layout.confirmExit },
            policeMenu: { open: layout.policeMenuOpened, title: layout.policeMenu?.title ?? "", options: layout.policeMenu?.options ?? [], measure: layout.policeMenuMeasure, exit: layout.policePanelExit ?? null },
            policePanel: { id: layout.policePanelId, opened: layout.policePanelOpened, closed: layout.policePanelClosed, measure: layout.policePanel, exit: layout.policePanelExit },
            settingsExit: layout.settingsExit ?? null,
          });
      });
    } finally {
      try {
        // 1) 恢复视口
        if (origViewport && origViewport.w > 0 && origViewport.h > 0) {
          try {
            const r = await resizeViewport(page, origViewport.w, origViewport.h);
            finalViewport = r.after ?? (await readViewport(page));
            summary.restoreViewport = { ok: r.ok, via: r.via, before: origViewport, after: finalViewport };
          } catch (err) {
            summary.restoreViewport = { ok: false, error: String(err?.message ?? err).slice(0, 120) };
          }
        }
        // 2) 关闭所有可见面板（真实 Escape，失败用 __panels.close）
        const ids = ["chat", "inventory", "map", "confirmDialog", "settings", "policedesk", "policeEquip", "dialogue", "escMenu"];
        for (const id of ids) {
          const f = await readPanelFlags(page, id).catch(() => ({ visible: false, has: false }));
          if (!f.visible && !f.has) continue;
          const c = await closePanelByEscape(page, id).catch((err) => ({ ok: false, via: `error:${String(err?.message ?? err).slice(0, 40)}` }));
          cleanupClosed.push({ id, ok: c.ok, via: c.via, escMenu: c.escMenu ?? false });
        }
        summary.cleanupPanels = cleanupClosed;
        // 3) 恢复键位基线（覆盖与基线不一致才做恢复；设置若已关则重新打开设置做 UI 恢复）
        const curKey = await readKeymapState(page);
        const keyDirty = Boolean(curKey && curKey.overridesRaw !== baselineRaw);
        const emptyDefaultRaw = Boolean(curKey && baselineRaw === null && curKey.overridesRaw !== null && Object.keys(curKey.overrides ?? {}).length === 0);
        if (keyDirty) {
          if (emptyDefaultRaw) {
            // 默认无覆盖时把遗留空对象键恢复为“无该键”，保持与基线一致
            await page.evaluate((key) => {
              try { localStorage.removeItem(key); } catch { /* ignore */ }
            }, KEYMAP_STORE_KEY).catch(() => undefined);
            summary.keyRestore = { applied: [], skipped: [], rawAfter: null, via: "remove-empty-overrides" };
          } else {
            const opened = await openSettingsControls(page, { testInfo, reason: "ROW-173-key-restore" }).catch(() => ({ ok: false }));
            if (opened.ok) {
              keyRestoreInfo = await applyKeymapBaseline(page, baselineRaw).catch((err) => ({ ok: false, error: String(err?.message ?? err).slice(0, 120) }));
              summary.keyRestore = { applied: keyRestoreInfo?.applied ?? [], skipped: keyRestoreInfo?.skipped ?? [], rawAfter: keyRestoreInfo?.rawAfter ?? null };
              await closeSettings(page).catch(() => undefined);
              if (keyRestoreInfo && keyRestoreInfo.rawAfter !== baselineRaw) {
                await page.evaluate((cfg) => {
                  try {
                    if (cfg.raw === null) localStorage.removeItem(cfg.key);
                    else localStorage.setItem(cfg.key, cfg.raw);
                  } catch { /* ignore */ }
                }, { key: KEYMAP_STORE_KEY, raw: baselineRaw }).catch(() => undefined);
                summary.keyRestore.fallback = "localStorage-only(restart-page-for-runtime-keymap)";
              }
            } else {
              summary.keyRestore = { error: "settings-reopen-failed" };
            }
          }
        }
        // 4) 若仍蹲下，按当前蹲下键恢复站立
        const stAfter = await readKeymapState(page);
        if (stAfter?.player?.crouched) {
          const crouchCode = (stAfter.overrides || {}).crouch ?? "KeyC";
          const crouchKey = keyOfCode(crouchCode) || "c";
          await page.bringToFront().catch(() => undefined);
          await page.keyboard.press(crouchKey).catch(() => undefined);
          await pollUntil(() => readKeymapState(page), (s) => Boolean(s && s.player.crouched === false), { timeoutMs: 2_000, pollMs: 120, log: false }).catch(() => undefined);
        }
        if (!page.isClosed()) await shot(page, testInfo, "99-restored.png", "收尾恢复视口/键位/面板").catch((err) => log("收尾截图失败", String(err?.message ?? err)));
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

    // 0332：冲突键提示/保存结果/恢复默认（硬断言只读键位状态；提示文案只记 summary）
    expect(conflictInfo.panelIds.includes("confirmDialog"), `冲突键应弹出 confirmDialog（panelIds=${JSON.stringify(conflictInfo.panelIds)}）`).toBe(true); // A1
    expect(savedInfo.meleeCap, `确认重置后 melee 键帽应为 X（实际=${savedInfo.meleeCap ?? "无"}）`).toBe("X"); // A2
    expect(savedInfo.shoulderCap, `确认重置后 shoulder 应显示未绑定（实际=${savedInfo.shoulderCap ?? "无"}）`).toBe("未绑定"); // A3
    expect(savedInfo.overrideShoulder, "冲突处理后被占用动作 shoulder 覆盖应为空字符串").toBe(""); // A4
    expect(resetInfo.overrideCount, `恢复默认后 localStorage 键位覆盖应为空（实际=${JSON.stringify(resetInfo)}）`).toBe(0); // A5
    expect(resetInfo.meleeCap, `恢复默认后 melee 键帽应回 V（实际=${resetInfo.meleeCap ?? "无"}）`).toBe("V"); // A6
    expect(resetInfo.jumpCap, `恢复默认后 jump 键帽应回 Space（实际=${resetInfo.jumpCap ?? "无"}）`).toBe("Space"); // A7

    // 0333：聊天输入 E 不触发交互
    expect(chatOpenState.open, "Enter 应打开聊天面板").toBe(true); // A8
    expect(typedState.value, `聊天输入框应显示 E（实际=${typedState.value ?? "无"}）`).toBe("E"); // A9
    expect(typedState.focused, "输入 E 后焦点应保持在聊天输入框").toBe(true); // A10
    expect(duringChat.panelIds, `聊天输入 E 期间可见面板应只有 chat（实际=${JSON.stringify(duringChat.panelIds)}）`).toEqual(["chat"]); // A11
    expect(duringChat.actionKind, "聊天输入 E 期间不应触发玩家动作").toBeNull(); // A12
    expect(afterChat.promptTitle, `聊天输入 E 后交互提示标题应保持（前=${promptBefore || "无"}，后=${afterChat.promptTitle || "无"}）`).toBe(promptBefore); // A13
    expect(afterChat.objectFingerprint, `聊天输入 E 后交互对象状态应未变化（前=${objectBefore}，后=${afterChat.objectFingerprint}）`).toBe(objectBefore); // A14

    // 0334：窄屏布局与退出
    expect((origViewport?.w ?? 0) - (narrowAfter?.w ?? 0), `视口应缩窄（原=${origViewport?.w}，窄屏=${narrowAfter?.w}）`).toBeGreaterThan(0); // A15
    expect(layout?.hud?.items?.[0]?.found, "窄屏 HUD 根应可测量").toBe(true); // A16
    expect(layout?.inventoryOpened, "Tab 背包面板应在窄屏打开").toBe(true); // A17
    expect(layout?.mapOpened, "M 地图面板应在窄屏打开").toBe(true); // A18
    expect(layout?.confirmOpened, "confirmDialog 确认弹窗应在窄屏打开（且未确认）").toBe(true); // A19
    expect(layout?.policeMenuOpened, "警局前台世界菜单应在窄屏出现").toBe(true); // A20
    expect(layout?.inventoryClosed, "背包面板应可关闭退出").toBe(true); // A21
    expect(layout?.mapClosed, "地图面板应可关闭退出").toBe(true); // A22
    expect(layout?.confirmClosed, "确认弹窗应按 Esc 取消关闭").toBe(true); // A23
    expect(layout?.policePanelClosed, "警局菜单打开的警局面板应可关闭退出").toBe(true); // A24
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
