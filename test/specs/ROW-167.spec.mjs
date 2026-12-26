/**
 * ROW-167 RN-1127-0057~0059｜加载页显示对应加载图与红名标识 → 进游戏后切换为背景音乐 → 音量拖到 0 时静音
 * 一句话目的：先在主菜单确认菜单配乐，再以 travel.go 进入火烈鸟礁（motel）并发轮询真实加载页（背景 reef 加载图 + red-name 标识），进场后确认配乐切换为场景曲并平滑淡入（1.5s），最后在设置音频页把主音量滑杆置 0 验证滑杆/偏好/主输出增益全静音并在收尾恢复原值。
 *
 * 设计原则：
 *   - 单 test / 一次前置：本 WI 只读本机显示/音频偏好；唯一进场入口 `initTestEnv(motel, force:true)`（selfScene：`test.use({scene:false})` + cases.json `selfScene:true`）；
 *   - 三行独立结果：RN-1127-0057（加载页/加载图/红名标识/进入场景）、RN-1127-0058（菜单配乐 → 场景配乐 + 淡入排程）、
 *     RN-1127-0059（主音量 0 静音 + 收尾恢复）；任一行前置不满足只 skip 该行并记原因，末尾若有 skippedRows 统一 data-precondition skip，绝不伪记 executed；
 *   - 全部等待产品状态驱动：主菜单 `main-menu-view`、加载页可见样本 + `data-location`、`locId`、音频 `music.current{id,fromVal,toVal,fromT,toT}` 与 `ctx.state`、
 *     滑杆值/偏好 `robrun.prefs.v1.master`/主增益 `__rednameSfxNodes.preLimiter.gain`；无固定 sleep 当就绪判据（仅截图失败 250ms 重试）；
 *   - 硬断言只读产品权威状态（DOM 契约 / 运行时音频对象 / localStorage 偏好 / 主输出增益）；曲名文案只记录 info；
 *   - 先截图/落盘（shot >1KB），finally 必跑恢复主音量原值并回读，最后统一断言；
 *   - 源码依据（只读，D:/codes/redname）：loadingView.ts:108-121；loading-screen/index.ts:149-242 + style.css:29-45（motel→reef.webp）；
 *     backgroundMusic.ts:36-65,128-205（MENU_MUSIC/MUSIC_FADE_IN_SEC=1.5/ARRIVAL_MUSIC.motel）；audio.ts:699-754,794-800；
 *     sfx.ts:367-419,758-775（__rednameSfxNodes.preLimiter=master，0.55*mix.master）；prefs.ts:243-256（master 默认 1、step 0.05）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 主菜单与菜单配乐（RN-1127-0058 前半）
 *      前置：页面可读 `__game`；在场景内则 leaveScene 回主菜单；主菜单 `main-menu-view` 可见（失败用面板 API 兜底）
 *      动作：记录原始 `robrun.prefs.v1` → 真实鼠标点击空白角 (8,8) 解锁 AudioContext → 轮询音频状态（ctx.state=running 且 current.id=BGM/Mus_Loby，≤15s）
 *      断言：ctx 未运行 → 整链 data-precondition(state)；ctx 运行但曲目不是 MENU_MUSIC → 保留 failed（A7 判据）
 *      证据：00-mainmenu.png
 *      结果：记录 menuAudio（cur/activeTrack/gain/fromVal/toVal/fadeSec）
 *   S1 进场与加载页（RN-1127-0057）
 *      前置：S0 已完成；initTestEnv(motel, force:true, ensureOnFoot:true) 成功（scene 失败 → 整链 skip）；closeIntro；ensureInput 通过（input 失败 → 整链 skip）
 *      动作：与 initTestEnv 并发轮询加载页真实 DOM（≤60ms 间隔）：首见可见样本即截 01-loading.png；若随后出现 data-location=motel 则覆盖样本/截图；
 *             init 完成后轮询加载页不可见（≤8s）
 *      断言：A1 背景图匹配 /reef[^/"')]*\.webp/；A2 data-location=motel；A3 logo src 匹配 /red-name/；A4 logo alt 非空；
 *            A5 进场后 locId=motel；A6 进场后加载页 visible=false
 *      证据：01-loading.png、02-scene.png
 *      结果：记录 loadingSample（backgroundImage/location/logoSrc/logoAlt/brandScript/brandCss/statusText/progress）与 sceneData
 *   S2 场景配乐切换与平滑淡入（RN-1127-0058）
 *      前置：S1 已进场；ensureInput 通过；音频上下文可用（不可用 → skip 本行 state）
 *      动作：安装页面侧 60ms 采样器 → act(press "y", aliveProbe:false) 解锁场景音频 → 轮询 ctx.state=running（≤8s）
 *            → 轮询 current.id=BGM/Mus_HuoLie（≤12s）→ 读淡入排程（fromVal/fadeSec）→ 停采样并统计首增益/最大步进
 *      断言：A8 场景曲 === BGM/Mus_HuoLie；A9 场景曲 != 菜单曲；A10 |fadeSec-1.5|<0.25s（near）；A11 fromVal===0；
 *            A12(info) 采样 verdict 固定 recorded-only；场景曲非基线且身份/通缉/倒地/战争命中 → skip 本行 state
 *      证据：无新增（沿用 02-scene.png）
 *      结果：summary.audio.scene / sampler 记录；角色保持原地站立，不改业务状态
 *   S3 主音量 0 静音与恢复（RN-1127-0059）
 *      前置：场景内可开设置（openSettings !ok → skip input）；可切到音频页且 audio-core 主音量滑杆存在（!ok → skip input）
 *      动作：记录改前偏好 prefsBefore → page.bringToFront → End 置 1 建立可听基线（轮询滑杆=1 且 preGain>0.3，≤6s）→ 截 03-settings-audio.png
 *            → Home 拖到 0（真实键事件）→ 轮询滑杆=0、storedMaster=0、|preGain|<0.002（≤6s）→ 截 04-master-zero.png
 *      断言：A13 滑杆值===0；A14 偏好 master===0；A15 __rednameSfxNodes 存在===true；A16 |preGain|<0.002（near）；
 *            A17 基线 preGain>0.3（gt）；A18 收尾 storedMaster 等于改前值（unchanged）
 *      证据：03-settings-audio.png、04-master-zero.png
 *      结果：volumeTouched=true；由 finally 恢复
 *   Z 收尾（finally 必跑）
 *      动作：若 volumeTouched：重开设置/音频页（必要时）→ 滑杆按键恢复到 prefsBefore.master（缺省 1）→ 回读滑杆值 → 按原 raw 精确恢复
 *            localStorage['robrun.prefs.v1']（原为 null 则移除）→ 截 05-master-restored.png → 关闭设置面板
 *      断言：证据截图完整（>1KB 且与清单一致）；A1–A19；skippedRows 必须为空（否则最后 data-precondition skip）
 *      证据：05-master-restored.png
 *      结果：主音量与偏好回到进入前；设置面板关闭
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：页面无 `__game` 或加载页样本/截图未命中；leaveScene/主菜单 main-menu-view 未就绪；initTestEnv(motel) 失败（locId/场景/loading 未就绪）
 *   - input：ensureInput 失败（loading/overlay 遮挡）；设置面板/音频页签/主音量滑杆无法打开（menu/overlay/loading 焦点未就绪）
 *   - state：AudioContext 未运行（音频资源未就绪）；场景配乐基线非默认（身份/通缉/倒地/战争导致 scoreFor 非 motel 曲）
 *   - inventory：无（不读/不改背包、现金、任务、身份）
 *
 * 资源预算：无一次性资源（无容器/门/掉落/存档槽消耗）；仅改本机 master 偏好（localStorage + 会话音频总线），finally 按原值/原 raw 恢复回读。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-mainmenu.png、01-loading.png、02-scene.png、03-settings-audio.png、04-master-zero.png、05-master-restored.png
 *
 * 断言顺序：每步动作前后截图/result.json 增量落盘（finally 恢复并截 05）→ 若有 skippedRows 先 data-precondition skip →
 *          证据完整性（缺失/过小=[]）→ A1–A6 加载页与进场 → A7–A12 配乐与淡入 → A13–A18 静音与恢复 → A19 截图清单。
 * 预期耗时：70–120 秒（主菜单整页导航 10–20s；菜单音频加载 2–10s；travel 进场 + 加载页采样 20–40s；设置/音量 5–8s；test.setTimeout 420s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { leaveScene } from "../flows/travel.mjs";
import { act } from "../flows/guard.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  readLoadingScreen, readMainMenu, readAudioState, readScoreContext,
  startAudioSampler, stopAudioSampler, readAudioPrefs, readAudioSettings,
  panelVisible, closePanel, openSettings, selectSettingsTab, pressMasterSlider,
} from "../flows/b01-dev-b01-01.mjs";

const CASE_ID = "ROW-167";
const SCENE_ID = "motel";
const ROW_LOADING = "RN-1127-0057";
const ROW_MUSIC = "RN-1127-0058";
const ROW_VOLUME = "RN-1127-0059";
const CASE_IDS = [ROW_LOADING, ROW_MUSIC, ROW_VOLUME];
const MENU_MUSIC = "BGM/Mus_Loby";
const SCENE_MUSIC = "BGM/Mus_HuoLie";
const SHOT_NAMES = [
  "00-mainmenu.png", "01-loading.png", "02-scene.png",
  "03-settings-audio.png", "04-master-zero.png", "05-master-restored.png",
];

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-B01-01", scene: SCENE_ID, rows: {}, gm: [], loading: {}, audio: {}, prefs: {},
  verdict: "recorded-only",
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0057~0059｜加载页显示对应加载图与红名标识 / 进游戏后切换为背景音乐 / 音量拖到0时静音",
      module: "进入与准备", wi: "DEV-B01-01",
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
  const rec = { name, label, path: file, size };
  const old = shots.findIndex((s) => s.name === name);
  if (old >= 0) shots[old] = rec; else shots.push(rec);
  await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return file;
};
const markRowSkipped = (testInfo, id, kind, reason) => {
  if (!summary.rows[id]) summary.rows[id] = { status: "skipped", kind, reason };
  else if (summary.rows[id].status !== "executed") Object.assign(summary.rows[id], { status: "skipped", kind, reason });
  if (!skippedRows.includes(id)) skippedRows.push(id);
  addStep(testInfo, `${id} 行前置不足`, "skipped", `data-precondition(${kind}): ${reason}`);
};
const skipAllRows = (testInfo, kind, reason) => {
  for (const id of CASE_IDS) {
    if (!summary.rows[id]) summary.rows[id] = { status: "skipped", kind, reason };
    if (!skippedRows.includes(id)) skippedRows.push(id);
  }
  addStep(testInfo, "整链前置不足", "skipped", `data-precondition(${kind}): ${reason}`);
};
const restorePrefsRaw = (page, raw) => page.evaluate((value) => {
  try {
    if (value === null || value === undefined) localStorage.removeItem("robrun.prefs.v1");
    else localStorage.setItem("robrun.prefs.v1", String(value));
    return true;
  } catch {
    return false;
  }
}, raw).catch(() => false);

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-167｜加载页与音频偏好", () => {
  test("RN-1127-0057~0059｜加载页显示对应加载图与红名标识 / 进游戏后切换为背景音乐 / 音量拖到0时静音", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { page } = game;
    saveResult(testInfo);

    let mainMenuInfo = null;
    let originalPrefs = { raw: null, master: null };
    let menuAudio = null;
    let loadingSample = null;
    let loadingShotOk = false;
    let loadingShotErr = null;
    let loadingAfter = { present: false, visible: false, hidden: true };
    let sceneData = null;
    let sceneAudio = null;
    let scoreCtx = null;
    let samplerStats = null;
    let prefsBefore = null;
    let volumeTouched = false;
    let baseline = { audio: null, settings: null };
    let zeroState = null;
    let restoredInfo = null;
    let finalPrefs = null;
    let closeInfo = null;
    let shot05Done = false;

    try {
      await test.step("S0 主菜单与菜单配乐", async () => {
        const pageReady = await pollUntil(() => readMainMenu(page), (m) => Boolean(m && m.hasGame), { timeoutMs: 8_000, pollMs: 250, label: "ROW-167-page-ready" });
        if (!pageReady.ok) {
          const st = pageReady.last ?? { hasGame: false, locId: null, url: "" };
          skipAllRows(testInfo, "scene", `页面未就绪（场景/__game 未就绪，hasGame=${st.hasGame ? "是" : "否"} url=${st.url || "无"}）`);
          throw new Error(`data-precondition: 页面未就绪（scene：无 __game，${st.url || "unknown"}）`);
        }
        let st = await readMainMenu(page);
        if (st.locId) {
          const left = await leaveScene(page, { timeoutMs: 30_000 });
          addStep(testInfo, "S0 离开场景回主菜单", left.ok ? "passed" : "skipped", `离开场景成功=${left.ok ? "是" : "否"} 方式=${left.how ?? left.reason ?? "无"} 耗时=${left.ms ?? 0} 毫秒`);
          if (!left.ok) {
            skipAllRows(testInfo, "scene", `leaveScene 回主菜单失败（scene：locId=${st.locId} reason=${left.reason ?? left.how ?? "unknown"}）`);
            throw new Error(`data-precondition: 返回主菜单失败（scene：leaveScene ${left.reason ?? "unknown"}）`);
          }
        }
        let menuRes = await pollUntil(() => readMainMenu(page), (m) => Boolean(m && m.viewVisible), { timeoutMs: 15_000, pollMs: 250, label: "ROW-167-main-menu" });
        if (!menuRes.ok) {
          await page.evaluate(() => { try { window.__panels?.open?.("mainMenu"); } catch { /* ignore */ } }).catch(() => undefined);
          menuRes = await pollUntil(() => readMainMenu(page), (m) => Boolean(m && m.viewVisible), { timeoutMs: 6_000, pollMs: 250, label: "ROW-167-main-menu-fallback" });
        }
        mainMenuInfo = menuRes.last ?? await readMainMenu(page);
        if (!menuRes.ok) {
          skipAllRows(testInfo, "scene", `主菜单 main-menu-view 不可见（scene：url=${mainMenuInfo?.url ?? "无"} panelOpen=${mainMenuInfo?.panelOpen ? "是" : "否"}）`);
          throw new Error(`data-precondition: 主菜单未就绪（scene：main-menu-view 不可见，${mainMenuInfo?.url ?? "unknown"}）`);
        }
        originalPrefs = await readAudioPrefs(page);
        summary.prefs.original = originalPrefs;
        summary.mainMenu = { url: mainMenuInfo.url, panelOpen: mainMenuInfo.panelOpen, viewVisible: mainMenuInfo.viewVisible, viewTextLen: (mainMenuInfo.viewText || "").length };

        await page.bringToFront().catch(() => undefined);
        await page.mouse.click(8, 8).catch(() => undefined);
        const audioRes = await pollUntil(() => readAudioState(page), (s) => Boolean(s && s.ctxState === "running" && s.currentTrack === MENU_MUSIC), { timeoutMs: 15_000, pollMs: 250, label: "ROW-167-menu-music" });
        menuAudio = audioRes.last ?? await readAudioState(page);
        summary.audio.menu = menuAudio;
        await shot(page, testInfo, "00-mainmenu.png", "主菜单与菜单配乐");
        if (!menuAudio || menuAudio.ctxState !== "running") {
          skipAllRows(testInfo, "state", `音频上下文未运行（ctx=${menuAudio?.ctxState ?? "无"} 曲目=${menuAudio?.currentTrack ?? "无"}；AudioContext 未解锁或浏览器无音频设备）`);
          throw new Error(`data-precondition: 音频上下文未运行（state：ctx=${menuAudio?.ctxState ?? "unknown"}）`);
        }
        addStep(testInfo, "S0 主菜单与菜单配乐", menuAudio.currentTrack === MENU_MUSIC ? "passed" : "failed",
          `主菜单可见=是 菜单曲=${menuAudio.currentTrack ?? "无"} 期望=${MENU_MUSIC} 音频上下文=${menuAudio.ctxState} 淡入时长=${menuAudio.fadeSec ?? "无"} 秒`);
      });

      await test.step("S1 进场与加载页", async () => {
        let stopSampling = false;
        let fallbackShotOk = false;
        let motelShotOk = false;
        const sampler = (async () => {
          while (!stopSampling) {
            const s = await readLoadingScreen(page);
            if (s && s.present && s.visible) {
              if (!loadingSample) loadingSample = s;
              if (s.location === SCENE_ID) {
                loadingSample = s;
                if (!motelShotOk) {
                  try {
                    await shot(page, testInfo, "01-loading.png", "加载页-火烈鸟礁加载图与红名标识");
                    motelShotOk = true;
                    loadingShotOk = true;
                    break;
                  } catch (err) {
                    loadingShotErr = String(err?.message ?? err).slice(0, 120);
                  }
                }
              } else if (!fallbackShotOk && !motelShotOk) {
                fallbackShotOk = true;
                try {
                  await shot(page, testInfo, "01-loading.png", "加载页-首见样本");
                  loadingShotOk = true;
                } catch (err) {
                  loadingShotErr = String(err?.message ?? err).slice(0, 120);
                }
              }
            }
            await new Promise((resolve) => { setTimeout(resolve, 50); });
          }
        })();
        const init = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: CASE_ID, testInfo });
        stopSampling = true;
        await sampler.catch(() => undefined);
        summary.loading = { sample: loadingSample, shotOk: loadingShotOk, shotErr: loadingShotErr, initReason: init.reason ?? null };
        if (!init.ok) {
          skipAllRows(testInfo, "scene", `initTestEnv(${SCENE_ID}) 失败（scene：locId=${SCENE_ID} 未就绪，原因=${init.reason ?? "unknown"}）`);
          throw new Error(`data-precondition: 场景初始化失败（scene：initTestEnv(${SCENE_ID}) ${init.reason ?? "unknown"}）`);
        }
        if (!loadingSample || !loadingShotOk) {
          skipAllRows(testInfo, "scene", `加载页样本未命中或截图失败（scene：样本=${loadingSample ? "有" : "无"} 截图=${loadingShotOk ? "是" : "否"} 错误=${loadingShotErr ?? "无"}）`);
          throw new Error(`data-precondition: 加载页未捕获（scene：sample=${loadingSample ? "yes" : "no"} shot=${loadingShotOk ? "ok" : (loadingShotErr ?? "fail")}）`);
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 4_000 });
        if (!ub.ok) {
          skipAllRows(testInfo, "input", `输入被阻塞（input：overlay/loading ${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
          throw new Error(`data-precondition: 输入被阻塞（input：overlay/loading ${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
        }
        const hiddenRes = await pollUntil(() => readLoadingScreen(page), (s) => !s || !s.visible, { timeoutMs: 8_000, pollMs: 200, label: "ROW-167-loading-hidden" });
        loadingAfter = hiddenRes.last ?? (await readLoadingScreen(page)) ?? { present: false, visible: false, hidden: true };
        const sceneState = await readMainMenu(page);
        sceneData = { locId: sceneState.locId, loadingVisible: loadingAfter?.visible === true, loadingHidden: loadingAfter?.hidden === true, loadingPresent: loadingAfter?.present === true };
        summary.scene = sceneData;
        await shot(page, testInfo, "02-scene.png", "进入火烈鸟礁场景");
        addStep(testInfo, "S1 进场与加载页", sceneData.locId === SCENE_ID && sceneData.loadingVisible === false ? "passed" : "failed",
          `目标场景=${SCENE_ID} 进场后场景=${sceneData.locId ?? "无"} 加载页可见=${sceneData.loadingVisible ? "是" : "否"} 加载位置=${loadingSample.location || "空"} 背景图=${String(loadingSample.backgroundImage || "无").slice(0, 120)} 标识含红名=${/red-name/.test(String(loadingSample.logoSrc || "")) ? "是" : "否"} 标识说明长度=${String(loadingSample.logoAlt || "").length}`);
        summary.rows[ROW_LOADING] = { status: "executed", locId: sceneData.locId, loadingVisibleAfter: sceneData.loadingVisible, sample: loadingSample };
        saveResult(testInfo);
      });

      await test.step("S2 场景配乐切换与平滑淡入", async () => {
        await startAudioSampler(page);
        await act(page, () => page.keyboard.press("y"), {
          aliveProbe: false, allowPromptMenu: true, reason: "ROW-167-unlock-scene-audio", testInfo,
        }).catch(() => undefined);
        const ctxRes = await pollUntil(() => readAudioState(page), (s) => Boolean(s && s.ctxState === "running"), { timeoutMs: 8_000, pollMs: 200, label: "ROW-167-scene-audio-ctx" });
        sceneAudio = ctxRes.last ?? await readAudioState(page);
        if (!sceneAudio || sceneAudio.ctxState !== "running") {
          await stopAudioSampler(page);
          summary.audio.scene = sceneAudio;
          markRowSkipped(testInfo, ROW_MUSIC, "state", `音频上下文未运行（ctx=${sceneAudio?.ctxState ?? "无"} 曲目=${sceneAudio?.currentTrack ?? "无"}；audioRunning 未就绪）`);
          return;
        }
        const musicRes = await pollUntil(() => readAudioState(page), (s) => Boolean(s && s.currentTrack === SCENE_MUSIC), { timeoutMs: 12_000, pollMs: 200, label: "ROW-167-scene-music" });
        sceneAudio = musicRes.last ?? await readAudioState(page);
        const samp = await stopAudioSampler(page);
        const samples = samp?.samples ?? [];
        let maxStep = 0;
        let prev = null;
        let firstGain = null;
        for (const x of samples) {
          if (x.track !== SCENE_MUSIC || x.gain === null) continue;
          if (firstGain === null) firstGain = x.gain;
          if (prev !== null) maxStep = Math.max(maxStep, Math.abs(x.gain - prev));
          prev = x.gain;
        }
        samplerStats = {
          count: samples.length,
          trackSamples: samples.filter((x) => x.track === SCENE_MUSIC).length,
          firstGain,
          maxStep: Number(maxStep.toFixed(4)),
          verdict: "recorded-only",
        };
        summary.audio.scene = sceneAudio;
        summary.audio.sampler = samplerStats;
        scoreCtx = await readScoreContext(page);
        summary.audio.scoreContext = scoreCtx;
        const baselineDefault = Boolean(scoreCtx && scoreCtx.locKind === SCENE_ID && !scoreCtx.down && !scoreCtx.war
          && !(scoreCtx.identity === "criminal" && Number(scoreCtx.wanted ?? 0) > 0));
        if (sceneAudio.currentTrack !== SCENE_MUSIC && !baselineDefault) {
          markRowSkipped(testInfo, ROW_MUSIC, "state",
            `场景配乐基线非默认（实际曲目=${sceneAudio.currentTrack ?? "无"} 身份=${scoreCtx?.identity ?? "无"} 通缉=${scoreCtx?.wanted ?? "无"} 倒地=${scoreCtx?.down ? "是" : "否"} 战争=${scoreCtx?.war ? "是" : "否"}；身份/通缉/倒地/战争改变了 scoreFor）`);
          return;
        }
        addStep(testInfo, "S2 场景配乐切换", sceneAudio.currentTrack === SCENE_MUSIC ? "passed" : "failed",
          `菜单曲=${menuAudio?.currentTrack ?? "无"} 场景曲=${sceneAudio.currentTrack ?? "无"} 期望=${SCENE_MUSIC} 淡入时长=${sceneAudio.fadeSec ?? "无"} 秒 起始增益=${sceneAudio.fromVal ?? "无"} 末端增益=${sceneAudio.toVal ?? "无"} 采样=${samplerStats.trackSamples} 条 首增益=${samplerStats.firstGain ?? "无"} 最大步进=${samplerStats.maxStep} 结论=${samplerStats.verdict}`);
        summary.rows[ROW_MUSIC] = { status: "executed", menuTrack: menuAudio?.currentTrack ?? null, sceneTrack: sceneAudio.currentTrack, fadeSec: sceneAudio.fadeSec, fromVal: sceneAudio.fromVal, sampler: samplerStats };
        saveResult(testInfo);
      });

      await test.step("S3 主音量 0 静音", async () => {
        const opened = await openSettings(page, { testInfo });
        if (!opened.ok) {
          markRowSkipped(testInfo, ROW_VOLUME, "input", `设置面板无法打开（input：menu/overlay/loading，key=${opened.key ?? "无"} via=${opened.via ?? "无"} error=${opened.keyError ?? "无"}）`);
          return;
        }
        const tab = await selectSettingsTab(page, "audio");
        if (!tab.ok) {
          markRowSkipped(testInfo, ROW_VOLUME, "input", `设置音频页签无法切换（input：menu/overlay tab=${tab.reason ?? "unknown"}）`);
          return;
        }
        const ready = await pollUntil(() => readAudioSettings(page), (s) => Boolean(s && s.open && s.activeTab === "audio" && s.sectionPresent && s.master), { timeoutMs: 6_000, pollMs: 150, label: "ROW-167-audio-tab" });
        const settings0 = ready.last ?? await readAudioSettings(page);
        if (!ready.ok) {
          markRowSkipped(testInfo, ROW_VOLUME, "input", `设置音频页未就绪（input：menu/overlay activeTab=${settings0?.activeTab ?? "无"} section=${settings0?.sectionPresent ?? "无"} 滑杆=${settings0?.sliderCount ?? 0}）`);
          return;
        }
        prefsBefore = await readAudioPrefs(page);
        volumeTouched = true;
        summary.prefs.before = prefsBefore;
        summary.audio.settingsBefore = { master: settings0.master, storedMaster: settings0.storedMaster, preGain: settings0.preGain, ctxState: settings0.ctxState, hasSfxNodes: settings0.hasSfxNodes };
        await page.bringToFront().catch(() => undefined);

        await pressMasterSlider(page, "End", { testInfo });
        const baseRes = await pollUntil(async () => ({ audio: await readAudioState(page), settings: await readAudioSettings(page) }),
          (x) => Boolean(x.settings && x.settings.master && x.settings.master.value === 1 && x.audio && x.audio.preGain !== null && x.audio.preGain > 0.3),
          { timeoutMs: 6_000, pollMs: 180, label: "ROW-167-audio-baseline" });
        baseline = baseRes.last ?? { audio: await readAudioState(page), settings: await readAudioSettings(page) };
        await shot(page, testInfo, "03-settings-audio.png", "设置-音频页（主音量基线）");

        await pressMasterSlider(page, "Home", { testInfo });
        const zeroRes = await pollUntil(() => readAudioSettings(page),
          (s) => Boolean(s && s.master && s.master.value === 0 && s.storedMaster === 0 && s.preGain !== null && Math.abs(s.preGain) < 0.002),
          { timeoutMs: 6_000, pollMs: 180, label: "ROW-167-master-zero" });
        zeroState = zeroRes.last ?? await readAudioSettings(page);
        await shot(page, testInfo, "04-master-zero.png", "设置-音频页（主音量 0 静音）");
        summary.audio.volume = {
          baselinePreGain: baseline?.audio?.preGain ?? baseline?.settings?.preGain ?? null,
          baselineSlider: baseline?.settings?.master?.value ?? null,
          zeroSlider: zeroState?.master?.value ?? null,
          zeroStoredMaster: zeroState?.storedMaster ?? null,
          zeroPreGain: zeroState?.preGain ?? null,
          hasSfxNodes: zeroState?.hasSfxNodes === true,
          zeroSettled: zeroRes.ok,
        };
        addStep(testInfo, "S3 主音量 0 静音", zeroRes.ok ? "passed" : "failed",
          `基线滑杆=${baseline?.settings?.master?.value ?? "无"} 基线主增益=${baseline?.audio?.preGain ?? baseline?.settings?.preGain ?? "无"} 置零后滑杆=${zeroState?.master?.value ?? "无"} 偏好=${zeroState?.storedMaster ?? "无"} 主增益=${zeroState?.preGain ?? "无"} 音频节点存在=${zeroState?.hasSfxNodes ? "是" : "否"}`);
        summary.rows[ROW_VOLUME] = { status: "executed", baselinePreGain: baseline?.audio?.preGain ?? baseline?.settings?.preGain ?? null, zeroSlider: zeroState?.master?.value ?? null, zeroStoredMaster: zeroState?.storedMaster ?? null, zeroPreGain: zeroState?.preGain ?? null };
        saveResult(testInfo);
      });
    } finally {
      try {
        if (volumeTouched && prefsBefore) {
          const target = typeof prefsBefore.master === "number" ? prefsBefore.master : 1;
          let panelOk = await panelVisible(page, "settings");
          if (!panelOk) {
            const reopened = await openSettings(page, { testInfo }).catch(() => ({ ok: false }));
            panelOk = reopened?.ok === true;
          }
          if (panelOk) {
            await selectSettingsTab(page, "audio").catch(() => undefined);
            if (target >= 0.999) {
              await pressMasterSlider(page, "End", { testInfo });
            } else {
              await pressMasterSlider(page, "Home", { testInfo });
              const rightTimes = Math.round(target / 0.05);
              if (rightTimes > 0) await pressMasterSlider(page, "ArrowRight", { times: rightTimes, testInfo });
            }
            const restoreRes = await pollUntil(() => readAudioSettings(page),
              (s) => Boolean(s && s.master && Math.abs(Number(s.master.value) - target) <= 0.001),
              { timeoutMs: 4_000, pollMs: 150, label: "ROW-167-master-restore" });
            const rawOk = await restorePrefsRaw(page, prefsBefore.raw);
            finalPrefs = await readAudioPrefs(page);
            const afterSettings = await readAudioSettings(page);
            restoredInfo = {
              target, sliderValue: afterSettings?.master?.value ?? null, preGain: afterSettings?.preGain ?? null,
              storedMaster: finalPrefs.master, rawRestored: rawOk, pollOk: restoreRes.ok,
            };
            summary.prefs.after = finalPrefs;
            summary.audio.restored = restoredInfo;
            await shot(page, testInfo, "05-master-restored.png", "收尾-恢复主音量并回读");
            shot05Done = true;
          } else {
            await restorePrefsRaw(page, prefsBefore.raw);
            finalPrefs = await readAudioPrefs(page);
            restoredInfo = { limitation: "设置面板不可重新打开，已直接恢复本地偏好原值", storedMaster: finalPrefs.master };
            summary.prefs.after = finalPrefs;
            summary.audio.restored = restoredInfo;
            if (!page.isClosed()) await shot(page, testInfo, "05-master-restored.png", "收尾-恢复主音量（面板不可用）").catch((err) => log("收尾截图失败", String(err?.message ?? err)));
            shot05Done = true;
          }
        } else if (!finalPrefs) {
          finalPrefs = await readAudioPrefs(page);
        }
        closeInfo = await closePanel(page, "settings", { testInfo }).catch(() => false);
        summary.close = closeInfo;
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 200));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (skippedRows.length) {
      void (`data-precondition: 存在未执行行（${skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常 ${badShots.length} 张；已恢复主音量=${shot05Done ? (restoredInfo?.storedMaster ?? "无") : "无"}`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    expect(skippedRows, `全部业务行应已执行（skippedRows=${JSON.stringify(skippedRows)}）`).toEqual([]);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]);

    // 硬断言：加载页与进场（RN-1127-0057）
    expect(loadingSample.backgroundImage, "加载页背景应显示火烈鸟礁对应加载图 reef.webp").toMatch(/reef[^/"')]*\.webp/); // A1
    expect(loadingSample.location, "加载页 data-location 应为 motel").toBe(SCENE_ID); // A2
    expect(String(loadingSample.logoSrc ?? ""), "加载页红名标识 logo src 应包含 red-name").toMatch(/red-name/); // A3
    expect(String(loadingSample.logoAlt ?? "").trim().length, "加载页红名标识 alt 应非空").toBeGreaterThan(0); // A4
    expect(sceneData.locId, "进场后场景应为 motel").toBe(SCENE_ID); // A5
    expect(loadingAfter.visible, "进场后加载页应隐藏（不可见）").toBe(false); // A6

    // 硬断言：配乐切换与淡入（RN-1127-0058）
    expect(menuAudio.currentTrack, "主菜单配乐应为 BGM/Mus_Loby").toBe(MENU_MUSIC); // A7
    expect(sceneAudio.currentTrack, "进入场景后背景音乐应切换为 BGM/Mus_HuoLie").toBe(SCENE_MUSIC); // A8
    expect(sceneAudio.currentTrack === menuAudio.currentTrack, "场景配乐应与主菜单配乐不同").toBe(false); // A9
    expect(Math.abs(Number(sceneAudio.fadeSec) - 1.5), `场景配乐淡入时长应约 1.5 秒（实际=${sceneAudio.fadeSec}）`).toBeLessThan(0.25); // A10
    expect(sceneAudio.fromVal, "场景配乐淡入应从 0 增益开始（无响度突变）").toBe(0); // A11
    expect(summary.audio.sampler?.verdict, "页面侧增益采样只记录（recorded-only）").toBe("recorded-only"); // A12 info

    // 硬断言：主音量 0 静音与恢复（RN-1127-0059）
    expect(zeroState.master.value, "主音量滑杆应停在 0").toBe(0); // A13
    expect(zeroState.storedMaster, "本机偏好 master 应落盘为 0").toBe(0); // A14
    expect(zeroState.hasSfxNodes, "主输出音频节点 __rednameSfxNodes 应存在").toBe(true); // A15
    expect(Math.abs(Number(zeroState.preGain)), `主音量 0 时主输出增益应≈0（实际=${zeroState.preGain}）`).toBeLessThan(0.002); // A16
    expect(baseline.audio?.preGain, `主音量 1 基线主输出增益应>0.3（实际=${baseline.audio?.preGain}）`).toBeGreaterThan(0.3); // A17
    expect(finalPrefs.master, "收尾恢复后 storedMaster 应等于改前值").toBe(prefsBefore.master); // A18

    // 证据清单
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A19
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
