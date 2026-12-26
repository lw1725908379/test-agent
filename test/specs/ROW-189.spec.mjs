/**
 * ROW-189 RN-1127-0191/0194/0195｜冷进与同会话重进时长分别记录 / M 地图显示 8 个片区与自身位置 / 迈阿密海滨特区以普通游客身份登岸
 * 一句话目的：在迈阿密海滨特区（roam）①关闭旧页后冷启动重建页签并计时进入 roam、同会话回火烈鸟礁再进 roam 分别计时；②按 M 打开局部地图核对 8 个片区标签与自身位置标记（worldToMap 投影/最近片区）；③核对 HUD 身份胶囊、Tab 面板身份为 civilian、普通游客左键开火被拒（active=-1 且 lastShotT 不变）。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次前置 / 三条行级块：S0 initTestEnv(roam, force, ensureOnFoot) 一次；0191（冷进+同会话重进）→ 0194（M 地图）→ 0195（身份/Tab/开火）；
 *   - 每行独立 data-precondition skip：某行前置不满足只 skip 该行并记 skippedRows，末尾若有 skippedRows 统一 data-precondition skip，不伪造 passed；
 *   - 冷启动避免同 profile 双游戏 tab 互相顶号：先新建 blank 页签→注入内存 sessionStorage token→关闭旧游戏页→再导航 resume URL；
 *     token 只在内存使用，不打印/不写 summary/不落盘；
 *   - 所有等待由产品状态驱动：冷进/重进以 initTestEnv/enterScene 返回 + waitLoc(locId) 为准；地图以 [data-rn-component="city-map-view"] 可见与片区/标记节点为准；
 *     Tab 以 panelIds 非空为准；开火后以 450ms 防抖窗回读权威状态，不用固定 sleep 当加载完成判据；
 *   - 硬断言只读产品权威状态/DOM 契约：locId、g.p.identity、weapon.active、lastShotT、地图 8 片区名称集合、player:me data-wx/wz 与 worldToMap 投影误差、最近片区属于 8 片区；
 *     HUD 身份文案沿用 /普通游客|特区市民/ 双容忍（源码当前 civilian 标签为「特区市民」，旧 CSV 文案「普通游客」记 legacyCsvDiff/info）；
 *   - 先执行步骤并 shot()（两次尝试、size>1KB 校验，异常直接抛错）→ addStep 增量写 result.json → attach steps → 最后统一断言 + 证据完整性；
 *   - 不改账号持久状态（无 GM 写操作、无 TP、不发枪/不动背包/不切身份）。
 *
 * 业务流（单 test，一次前置）：
 *
 * S0 初始进城前置（initTestEnv 一次）
 *   前置：test.use({ scene:false, trace:"off" })（selfScene，不依赖 fixture 预切图）；页面有 openid 或可由 bundle/RN_SESSION_TOKEN 注入；initTestEnv 前按产品 `?pcUi=pc` / `robrun.pc-ui-scheme=pc` 构造 PC UI 方案（桌面默认 mobile，见 ui-shared/pcUiScheme.ts:6,68-93 与 main.ts:219-246），afterEach 恢复偏好基线。
 *   动作：initTestEnv(page,"roam",{force:true, ensureOnFoot:true, testInfo, why:"ROW-189"})（leaveScene → ensureMap → travel.go 服务端交接 → waitSceneReady → waitPendingClear → ensureOnFoot → 写回 session bundle）；
 *        closeIntro；ensureInput(timeoutMs 5000)；closePanels。
 *   断言：init.ok 必须为真；ensureInput.ok 必须为真；失败 → 三行 skipRow(scene/input) + 整链 data-precondition skip。
 *   证据：无独立截图（下一张 00-cold-enter.png 为冷启动后现场）。
 *   结果：处于 roam（迈阿密海滨特区）、不在载具、输入可用。
 *
 * ── 0191 冷进与同会话重进时长分别记录（RN-1127-0191）──
 * S1.1 读取会话与 token（不打印）
 *   前置：S0 完成。
 *   动作：readColdSessionInfo(page) 读 openid/realm/epoch/token（sessionStorage 优先，缺则 bundle）；token 缺失/invalid/realm-epoch 缺失 → skipRow(0191, state)。
 *   断言：无（前置）。
 *   证据：summary 只记 hasToken/tokenSource/openid 尾位与 realm/epoch，不记 token。
 * S1.2 冷启动进入迈阿密并计时
 *   前置：S1.1 有 session。
 *   动作：coldStartEnterMiami(page,{session,testInfo})：新建页签→addInitScript 内存注入 sessionStorage→关闭旧游戏页→
 *        t0 导航 `origin/game/?resume=1&realm=<r>&epoch=<e>`（domcontentloaded）→ 轮询 window.__game 就绪（≤60s）→
 *        initTestEnv(cold,"roam",{force:true, ensureOnFoot:true}) → waitLoc(roam)；返回 openMs/initMs/coldMs/sceneMs/navMs/travelMs/locId；
 *        截 00-cold-enter.png。失败 → skipRow(0191, scene 或 state) 并跳过后续两行（旧页已关）。
 *   断言：冷进加载完成且到达 roam（A1 locId=roam），冷进时长 coldMs>0（A4）。
 *   证据：00-cold-enter.png。
 *   结果：obs.cold 记录 {openMs,initMs,coldMs,sceneMs,navMs,travelMs,locId}。
 * S1.3 同会话回火烈鸟礁（motel）再进迈阿密（roam）并分别计时
 *   前置：S1.2 冷进成功。
 *   动作：measureSameSessionReentry(cold,{testInfo})：t1 enterScene(motel,{force:true}) → waitLoc(motel)；t2 enterScene(roam,{force:true}) → waitLoc(roam)；
 *        截 01-same-session-reenter.png；失败 → skipRow(0191, scene)。
 *   断言：回 motel 成功（A2 locId=motel）、再次进 roam 成功（A3 locId=roam），hotelMs>0（A5）、reentryMs>0（A6），两次时长与冷进时长分别记录（summary/row）。
 *   证据：01-same-session-reenter.png。
 *   结果：rows[RN-1127-0191]={status:"executed", coldMs, hotelMs, reentryMs, ...}。
 *
 * ── 0194 M 地图显示 8 个片区与自身位置（RN-1127-0194）──
 * S2 M 局部地图片区与自身位置标记
 *   前置：S1 完成且当前在 roam（冷进失败则 skipRow(0194, scene)）。
 *   动作：openMapForRow(cold,{testInfo})（复用 openLocalMap：真实 M 键，失败面板 API 兜底并记 via）→ 等 [data-rn-component="city-map-view"] 可见 →
 *        readCityMapDistrictSnapshot：读 8 个 `.rn-pc-cm-district` 文案/data-wx,data-wz/屏幕矩形、player:me 标记（is-me/data-wx,data-wz/left/top%/data-coral-proj/transform）与玩家坐标/loc.def.w/h；
 *        截 02-city-map.png；closeMapForRow(Esc/面板 API 兜底)。打不开 → skipRow(0194, state)。
 *   断言：片区名称集合与期望 8 片区完全一致（A7 districtMismatch=[]、A8 数量=8）；自身标记存在且可见（A9）、data-wx/wz 与 loc.player 坐标一致（A10/A11 near 0.1）、
 *        投影按当前产品视口核算：非珊瑚视口 style.left/top% 对 worldToMap(u=(w-x)/w, v=(h-z)/h)；迈阿密珊瑚 GPU 视口（`ui/panels/map.ts:948,1160`、`markers.ts:158-164`）不写 left/top，按 `coralMapOverlay.ts:386-451` 投影的标记中心相对地图平面居中；两种口径误差均≤0.01（A15）、最近片区属于 8 片区（A16）。
 *   证据：02-city-map.png。
 *   结果：rows[RN-1127-0194]={status:"executed", districtNames, nearestDistrictWorld, nearestDistrictScreen, projectionError, marker}。
 *
 * ── 0195 以普通游客身份登岸（RN-1127-0195）──
 * S3 HUD 身份 / Tab 查看身份 / 尝试开火
 *   前置：S2 完成且当前在 roam。
 *   动作：readIdentityHudSnapshot → 断言 identity=civilian（A14）、HUD 角色胶囊 `.rn-pc-vitals-pill-text` 匹配 /普通游客|特区市民/（A15），截 03-hud-civilian.png；
 *        openTabInventory（真实 Tab，轮询 panelIds 非空）→ 读 identity+胶囊 → 截 04-tab-identity.png → closeTabInventory；
 *        attemptFireAsCivilian（真实按 1 + 鼠标左键 140ms）→ 截 05-fire-rejected.png。
 *   断言：Tab 面板打开（A16 panels>0）且 identity=civilian（A17）、Tab 期间 HUD 胶囊仍匹配（A18）；开火后 weapon.active=-1（A19）、lastShotT 前后不变（A20 unchanged）、弹药不变（A21）。
 *   证据：03-hud-civilian.png、04-tab-identity.png、05-fire-rejected.png。
 *   结果：rows[RN-1127-0195]={status:"executed", identity, hudRolePill, tab, fire}。
 *
 * Z 收尾（finally 必跑）
 *   动作：closeMapForRow/closeTabInventory/closePanels 兜底 → 截 06-restored.png（若页面未关）→ attach(steps)+result.json。
 *   断言：若有 skippedRows → 统一 data-precondition skip（不伪造 passed）；否则：三行 rows status=executed（A22）、skippedRows=[]（A23）、
 *        证据截图完整 >1KB（A24 badShots=[]）。
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：initTestEnv(roam) 失败；冷启动新页导航/进场景失败（cold-loc!=roam）；enterScene(motel|roam) 失败。
 *   - state：session/token 缺失或 realm/epoch 缺失无法冷启动；局部地图打不开/片区或自身标记缺失（state：地图/片区/自身标记）；身份不是 civilian（state：identity 前置）。
 *   - inventory：无。
 *   - input：ensureInput 失败（遮挡/焦点/加载）；M/Tab/鼠标输入被吞（input：...）。
 *
 * 资源预算：无一次性资源（不消耗 GM 物品/容器/门/存档槽；仅 S0 initTestEnv 的场景归一，无 GM 写操作）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-cold-enter.png、01-same-session-reenter.png、02-city-map.png、03-hud-civilian.png、04-tab-identity.png、05-fire-rejected.png、06-restored.png
 *
 * 断言顺序：每步执行后 shot()（>1KB 校验、失败即抛错）+ addStep 增量 result.json → 收尾 attach steps → 若有 skippedRows 统一 skip →
 *   证据完整性（badShots=[]）→ A1–A23（硬断言只读产品状态；HUD 文案双容忍仅记录实际值）。
 * 预期耗时：约 3–5 分钟（初始 initTestEnv 40–120s；冷启动新页+travel 40–120s；同会话 motel→roam 30–100s；地图/身份/开火 15–30s；test.setTimeout 900s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { loadEnv } from "../env.mjs";
import { readGameSession, readSessionBundle, ensureRealmJoined } from "../flows/session.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { closePanels } from "../flows/identity.mjs";
import {
  EXPECTED_DISTRICTS, readColdSessionInfo, coldStartEnterMiami, measureSameSessionReentry,
  openMapForRow, closeMapForRow, readCityMapDistrictSnapshot, readIdentityHudSnapshot,
  openTabInventory, closeTabInventory, attemptFireAsCivilian, enablePcUiScheme, restorePcUiScheme,
} from "../flows/b02-dev-b02-09.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";

const CASE_ID = "ROW-189";
const CASE_IDS = ["RN-1127-0191", "RN-1127-0194", "RN-1127-0195"];
const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-B02-09", rows: {}, observed: {}, gm: [],
  legacyCsvDiff: {
    hudCivilianLabel: "CSV 写「HUD 显示普通游客」；当前源码 ui/hudStatus.ts:43-48 的 civilian 标签为「特区市民」，按 /普通游客|特区市民/ 双容忍并记录实际文案",
    districts: "8 个片区名称取自产品源码 core/locations/miami-gameplay.gen.json mapDistricts",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0191/0194/0195｜冷进与同会话重进时长分别记录 / M地图显示8个片区与自身位置 / 迈阿密海滨特区以普通游客身份登岸",
      module: "搜刮与收益",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
      summary,
    }, null, 2));
  } catch { /* ignore */ }
};
const attachSteps = async (testInfo) => {
  await testInfo.attach("steps", {
    body: Buffer.from(JSON.stringify({ steps, summary, skippedRows, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2)),
    contentType: "application/json",
  }).catch(() => undefined);
};
const log = (...a) => console.log(new Date().toISOString(), "[chain]", ...a);
const addStep = (testInfo, name, status, message) => {
  const safeName = humanStepName(name);
  const safeMessage = humanStepMessage(message);
  steps.push({ name: safeName, status, message: safeMessage, durationMs: null });
  log(`步骤 ${steps.length} ${status} ${safeName} | ${safeMessage}`);
  saveResult(testInfo);
};
let activePage = null;
const shot = async (testInfo, name, label) => {
  if (!activePage || activePage.isClosed()) throw new Error(`证据截图失败：页面已关闭（${name}）`);
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 2; i += 1) {
    await activePage.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await activePage.waitForTimeout(300);
  }
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  shots.push({ name, label, path: file, size });
  log("shot", name, `${size}B`, file);
  await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return file;
};
const skipRow = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "skipped", kind, reason };
  if (!skippedRows.includes(id)) skippedRows.push(id);
  addStep(testInfo, `${id} 跳过`, "skipped", `data-precondition(${kind}): ${reason}`);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-189｜迈阿密海滨特区进城与城市抽样", () => {
  test("RN-1127-0191/0194/0195｜冷进与同会话重进时长分别记录 / M地图显示8个片区与自身位置 / 迈阿密海滨特区以普通游客身份登岸", async ({ game }, testInfo) => {
    test.setTimeout(900_000);
    const { page } = game;
    activePage = page;
    saveResult(testInfo);
    const obs = {
      init: null, session: null, cold: null, reentry: null, map: null, hud: null, tab: null, fire: null,
    };
    summary.observed = obs;
    try {
      await test.step("S0 初始进城环境与输入前置", async () => {
        const init = await initTestEnv(page, "roam", { force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
        obs.init = {
          ok: init.ok, scene: init.scene?.how ?? null, sceneMs: init.scene?.ms ?? null,
          travelMs: init.scene?.travel?.ms ?? null, navMs: init.scene?.travel?.navMs ?? null,
          onFoot: init.onFoot?.how ?? null, realm: init.session?.realm ?? null, epoch: init.session?.epoch ?? null,
          reason: init.reason ?? null, pcUi: init.pcUi?.ok ?? null,
        };
        addStep(testInfo, "S0 初始进城环境", init.ok ? "passed" : "failed",
          `进入迈阿密场景成功=${init.ok ? "是" : "否"}；方式=${obs.init.scene ?? "无"}；耗时毫秒=${obs.init.sceneMs ?? "无"}；原因=${obs.init.reason ?? "无"}${init.firstFailure ? `（首次=${init.firstFailure}；会话归州恢复=${init.recover?.ok ? "成功" : init.recover?.reason ?? "无"}）` : ""}；UI方案=${init.pcUi?.ok ? "pc" : "默认"}`);
        if (!init.ok) {
          for (const id of CASE_IDS) skipRow(testInfo, id, "scene", `initTestEnv(roam) 失败（${init.reason ?? "unknown"}${init.firstFailure ? `；首次=${init.firstFailure}` : ""}）`);
          await attachSteps(testInfo);
          throw new Error(`data-precondition: 环境初始化失败（scene：${init.reason ?? "unknown"}${init.firstFailure ? `；首次=${init.firstFailure}` : ""}）`);
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        addStep(testInfo, "S0 输入可用性", ub.ok ? "passed" : "failed", `输入可用=${ub.ok ? "是" : "否"}；原因=${ub.reason ?? "无"}`);
        if (!ub.ok) {
          for (const id of CASE_IDS) skipRow(testInfo, id, "input", `ensureInput 失败（${ub.reason ?? "unknown"}）`);
          await attachSteps(testInfo);
          throw new Error(`data-precondition: 输入被阻塞（input：${ub.reason ?? "unknown"}）`);
        }
        await closePanels(page).catch(() => undefined);
      });

      await test.step("A1 RN-1127-0191 冷启动与同会话重进计时", async () => {
        const session = await readColdSessionInfo(page);
        obs.session = {
          hasToken: session.hasToken, tokenSource: session.tokenSource, openid: session.openid,
          openidTail: session.openid ? String(session.openid).slice(-6) : null,
          realm: session.realm, epoch: session.epoch,
        };
        if (!session.hasToken || !session.token || !session.realm || !session.epoch) {
          skipRow(testInfo, "RN-1127-0191", "state", `会话/token/realm/epoch 不可用（hasToken=${session.hasToken} realm=${session.realm ?? "无"} epoch=${session.epoch ?? "无"}）`);
          skipRow(testInfo, "RN-1127-0194", "scene", "冷启动未完成，当前页不在迈阿密");
          skipRow(testInfo, "RN-1127-0195", "scene", "冷启动未完成，当前页不在迈阿密");
          return;
        }
        const cold = await coldStartEnterMiami(page, { session, testInfo, why: CASE_ID });
        activePage = cold.activePage || page;
        obs.cold = {
          ok: cold.ok, stage: cold.stage ?? null, oldClosed: cold.oldClosed === true,
          openMs: cold.openMs ?? null, initMs: cold.initMs ?? null, coldMs: cold.coldMs ?? null,
          sceneHow: cold.sceneHow ?? null, sceneMs: cold.sceneMs ?? null, navMs: cold.navMs ?? null,
          travelMs: cold.travelMs ?? null, locId: cold.locId ?? null, locName: cold.locName ?? null,
          reason: cold.reason ?? null,
        };
        addStep(testInfo, "S1 冷启动进入迈阿密", cold.ok ? "passed" : "failed",
          `冷进成功=${cold.ok ? "是" : "否"}；旧页已关闭=${cold.oldClosed ? "是" : "否"}；页面打开毫秒=${cold.openMs ?? "无"}；总加载毫秒=${cold.coldMs ?? "无"}；场景=${cold.locId ?? "无"}；原因=${cold.reason ?? "无"}`);
        if (!cold.ok) {
          const kind = cold.stage === "session" ? "state" : "scene";
          skipRow(testInfo, "RN-1127-0191", kind, `冷启动进入迈阿密失败（${cold.reason ?? "unknown"}）`);
          skipRow(testInfo, "RN-1127-0194", "scene", "冷启动未到达 roam，无法核对地图");
          skipRow(testInfo, "RN-1127-0195", "scene", "冷启动未到达 roam，无法核对身份");
          return;
        }
        await shot(testInfo, "00-cold-enter.png", "冷启动进入迈阿密后");
        const reentry = await measureSameSessionReentry(activePage, { testInfo, why: CASE_ID });
        obs.reentry = {
          ok: reentry.ok, hotelMs: reentry.hotelMs, reentryMs: reentry.reentryMs,
          hotel: reentry.hotel, reentry: reentry.reentry, reason: reentry.reason ?? null,
        };
        addStep(testInfo, "S1 同会话回火烈鸟礁再进迈阿密", reentry.ok ? "passed" : "failed",
          `回火烈鸟礁耗时毫秒=${reentry.hotelMs}；到达=${reentry.hotel?.locId ?? "无"}；再进迈阿密耗时毫秒=${reentry.reentryMs}；到达=${reentry.reentry?.locId ?? "无"}；原因=${reentry.reason ?? "无"}`);
        if (!reentry.ok) {
          skipRow(testInfo, "RN-1127-0191", "scene", `同会话重进失败（${reentry.reason ?? "unknown"}）`);
          skipRow(testInfo, "RN-1127-0194", "scene", "同会话重进失败，当前页不在 roam");
          skipRow(testInfo, "RN-1127-0195", "scene", "同会话重进失败，当前页不在 roam");
          return;
        }
        await shot(testInfo, "01-same-session-reenter.png", "同会话重进迈阿密后");
        summary.rows["RN-1127-0191"] = {
          status: "executed",
          coldMs: obs.cold.coldMs, coldOpenMs: obs.cold.openMs, coldInitMs: obs.cold.initMs, coldLocId: obs.cold.locId,
          hotelMs: reentry.hotelMs, hotelLocId: reentry.hotel.locId,
          reentryMs: reentry.reentryMs, reentryLocId: reentry.reentry.locId,
          coldSceneMs: obs.cold.sceneMs, coldNavMs: obs.cold.navMs,
          reentryTravelMs: reentry.reentry.travelMs, reentryNavMs: reentry.reentry.navMs,
        };
        saveResult(testInfo);
      });

      if (!skippedRows.length) {
        await test.step("A2 RN-1127-0194 M 地图 8 片区与自身位置", async () => {
          const opened = await openMapForRow(activePage, { testInfo });
          if (!opened.ok) {
            skipRow(testInfo, "RN-1127-0194", "state", `局部地图无法打开（${opened.reason ?? "unknown"}）`);
            return;
          }
          const mapSnap = await readCityMapDistrictSnapshot(activePage);
          obs.map = {
            ok: mapSnap.ok, via: opened.via ?? null, locId: mapSnap.locId,
            w: mapSnap.w, h: mapSnap.h, player: mapSnap.player,
            panelOpen: mapSnap.panelOpen, rootVisible: mapSnap.rootVisible,
            districtNames: mapSnap.districtNames,
            marker: mapSnap.playerMarker,
            expectedMarkerPct: mapSnap.expectedMarkerPct,
            projectionError: mapSnap.projectionError, projectionMode: mapSnap.projectionMode,
            nearestDistrictWorld: mapSnap.nearestDistrictWorld,
            nearestDistrictScreen: mapSnap.nearestDistrictScreen,
            planeRect: mapSnap.planeRect,
          };
          await shot(testInfo, "02-city-map.png", "M 局部地图（8 片区与自身位置标记）");
          await closeMapForRow(activePage);
          const names = mapSnap.districtNames ?? [];
          const missing = EXPECTED_DISTRICTS.filter((n) => !names.includes(n));
          const extra = names.filter((n) => !EXPECTED_DISTRICTS.includes(n));
          obs.map.missingDistricts = missing;
          obs.map.extraDistricts = extra;
          obs.map.nearestInExpected = Boolean(mapSnap.nearestDistrictWorld?.name && EXPECTED_DISTRICTS.includes(mapSnap.nearestDistrictWorld.name));
          addStep(testInfo, "S2 M 地图片区与自身位置", mapSnap.ok ? "passed" : "failed",
            `地图已打开=${mapSnap.ok ? "是" : "否"}；方式=${opened.via ?? "无"}；片区数量=${names.length}；片区=${names.join("、") || "无"}；缺失=${missing.join("、") || "无"}；多余=${extra.join("、") || "无"}；自身标记可见=${mapSnap.playerMarker?.visible ? "是" : "否"}；投影方式=${mapSnap.projectionMode ?? "无"}；投影误差=${mapSnap.projectionError ?? "无"}；最近片区=${mapSnap.nearestDistrictWorld?.name ?? "无"}`);
          if (!mapSnap.ok) {
            skipRow(testInfo, "RN-1127-0194", "state", `地图快照不可用（${mapSnap.reason ?? "unknown"}）`);
            return;
          }
          summary.rows["RN-1127-0194"] = {
            status: "executed",
            districtNames: names,
            nearestDistrictWorld: mapSnap.nearestDistrictWorld,
            nearestDistrictScreen: mapSnap.nearestDistrictScreen,
            projectionError: mapSnap.projectionError,
            marker: mapSnap.playerMarker,
            missingDistricts: missing,
            extraDistricts: extra,
          };
          saveResult(testInfo);
        });
      }

      if (!skippedRows.length) {
        await test.step("A3 RN-1127-0195 普通游客身份 / Tab / 开火被拒", async () => {
          const hud = await readIdentityHudSnapshot(activePage);
          if (!hud.ok) {
            skipRow(testInfo, "RN-1127-0195", "state", "身份/HUD 状态读取失败");
            return;
          }
          obs.hud = {
            locId: hud.locId, locName: hud.locName, identity: hud.identity, masked: hud.masked,
            hudPills: hud.hudPills, hudRolePill: hud.hudRolePill, hudTourist: hud.hudTourist,
            bodyHead: hud.bodyHead, weapon: hud.weapon, lastShotT: hud.lastShotT,
          };
          await shot(testInfo, "03-hud-civilian.png", "普通游客登岸后 HUD 身份");
          addStep(testInfo, "S3 HUD 身份", hud.identity === "civilian" ? "passed" : "failed",
            `身份=${hud.identity ?? "无"}；HUD 角色胶囊=${hud.hudRolePill ?? "无"}；HUD 含普通游客/特区市民=${hud.hudTourist ? "是" : "否"}`);

          const tab = await openTabInventory(activePage, { testInfo });
          const tabSnap = tab.state ?? (await readIdentityHudSnapshot(activePage));
          obs.tab = {
            ok: tab.ok, ms: tab.ms ?? null,
            panels: tabSnap?.panels ?? [], invPanel: tabSnap?.invPanel === true,
            identity: tabSnap?.identity ?? null, hudRolePill: tabSnap?.hudRolePill ?? null,
            hudTourist: tabSnap?.hudTourist === true, invText: tabSnap?.invText ?? "",
          };
          await shot(testInfo, "04-tab-identity.png", "Tab 查看身份（背包面板）");
          await closeTabInventory(activePage, { testInfo });
          addStep(testInfo, "S3 Tab 查看身份", tab.ok ? "passed" : "failed",
            `面板已打开=${tab.ok ? "是" : "否"}；可见面板=${(obs.tab.panels || []).join("|") || "无"}；身份=${obs.tab.identity ?? "无"}；HUD 角色胶囊=${obs.tab.hudRolePill ?? "无"}；耗时毫秒=${tab.ms ?? "无"}`);

          const fire = await attemptFireAsCivilian(activePage, { testInfo });
          obs.fire = {
            ok: fire.ok, pointerLock: fire.pointerLock === true,
            before: fire.before ? {
              identity: fire.before.identity, weapon: fire.before.weapon, lastShotT: fire.before.lastShotT, toasts: fire.before.toasts,
            } : null,
            after: fire.after ? {
              identity: fire.after.identity, weapon: fire.after.weapon, lastShotT: fire.after.lastShotT, toasts: fire.after.toasts,
            } : null,
          };
          await shot(testInfo, "05-fire-rejected.png", "普通游客左键开火被拒后");
          if (!fire.ok) {
            skipRow(testInfo, "RN-1127-0195", "input", "普通游客开火尝试前后状态读取失败");
            return;
          }
          const fireRejected = fire.after.weapon.active === -1
            && fire.after.lastShotT === fire.before.lastShotT
            && fire.after.weapon.ammo === fire.before.weapon.ammo;
          addStep(testInfo, "S3 普通游客开火被拒", fireRejected ? "passed" : "failed",
            `开火前手持槽=${fire.before.weapon.active}；开火后手持槽=${fire.after.weapon.active}；开火时刻前=${fire.before.lastShotT ?? "无"}；开火时刻后=${fire.after.lastShotT ?? "无"}；弹药前=${fire.before.weapon.ammo ?? "无"}；弹药后=${fire.after.weapon.ammo ?? "无"}；指针锁=${fire.pointerLock ? "是" : "否"}`);
          summary.rows["RN-1127-0195"] = {
            status: "executed",
            identity: hud.identity,
            hudRolePill: hud.hudRolePill,
            tabIdentity: obs.tab.identity,
            tabHudRolePill: obs.tab.hudRolePill,
            fireRejected,
            fireBefore: obs.fire.before,
            fireAfter: obs.fire.after,
            fireBlockSource: "core/world/combat.ts:1311-1319（civilian 直接返回 fireBlock=\"civilian\"，不扣弹不改 lastShotT）",
          };
          saveResult(testInfo);
        });
      }
    } finally {
      try {
        await closeMapForRow(activePage).catch(() => undefined);
        if (activePage && !activePage.isClosed()) await closePanels(activePage).catch(() => undefined);
        if (activePage && !activePage.isClosed()) await shot(testInfo, "06-restored.png", "收尾状态").catch((e) => log("收尾截图失败", String(e?.message ?? e).slice(0, 120)));
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (skippedRows.length) {
      void (`data-precondition: 存在未执行行（${skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图数量=${shots.length}；异常数量=${badShots.length}`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    // ── 硬断言（只读产品权威状态/DOM 契约）──
    expect(obs.cold?.locId, "冷启动进入后应到达迈阿密海滨特区（locId=roam）").toBe("roam"); // A1
    expect(obs.reentry?.hotel?.locId, "同会话应先回到火烈鸟礁（locId=motel）").toBe("motel"); // A2
    expect(obs.reentry?.reentry?.locId, "同会话再次进入后应到达迈阿密海滨特区（locId=roam）").toBe("roam"); // A3
    expect(Number(obs.cold?.coldMs), "冷启动加载时长应记录且 >0 毫秒").toBeGreaterThan(0); // A4
    expect(Number(obs.reentry?.hotelMs), "同会话回火烈鸟礁耗时应记录且 >0 毫秒").toBeGreaterThan(0); // A5
    expect(Number(obs.reentry?.reentryMs), "同会话重进迈阿密耗时应记录且 >0 毫秒").toBeGreaterThan(0); // A6
    expect(summary.rows?.["RN-1127-0191"]?.status, "RN-1127-0191 行状态应为 executed").toBe("executed"); // A7

    expect(obs.map?.panelOpen === true && obs.map?.rootVisible === true, "M 局部地图面板应可见").toBe(true); // A8
    expect(obs.map?.missingDistricts ?? ["未读取"], "M 地图应显示全部 8 个片区名称（缺失列表应为空）").toEqual([]); // A9
    expect((obs.map?.districtNames ?? []).length, "M 地图片区数量应为 8").toBe(EXPECTED_DISTRICTS.length); // A10
    expect(obs.map?.extraDistricts ?? ["未读取"], "M 地图不应出现期望 8 片区之外的片区名称").toEqual([]); // A11
    expect(obs.map?.marker?.visible, "自身位置标记 player:me 应可见").toBe(true); // A12
    expect(Math.abs((obs.map?.marker?.wx ?? 999) - (obs.map?.player?.x ?? 0)), "自身标记 data-wx 应与玩家世界坐标一致").toBeLessThanOrEqual(0.1); // A13
    expect(Math.abs((obs.map?.marker?.wz ?? 999) - (obs.map?.player?.z ?? 0)), "自身标记 data-wz 应与玩家世界坐标一致").toBeLessThanOrEqual(0.1); // A14
    expect(Math.abs(obs.map?.projectionError ?? 9), "自身标记投影应符合当前地图视口：left/top 对齐 worldToMap 或 coral 跟随镜头居中（误差≤0.01）").toBeLessThanOrEqual(0.01); // A15
    expect(obs.map?.nearestInExpected, "自身位置最近片区应属于 8 个片区之一").toBe(true); // A16

    expect(obs.hud?.identity, "迈阿密登岸后权威身份应为 civilian").toBe("civilian"); // A17
    expect(String(obs.hud?.hudRolePill ?? ""), "HUD 身份胶囊应显示普通游客/特区市民（源码当前文案为特区市民）").toMatch(/普通游客|特区市民/); // A18
    expect(obs.hud?.hudTourist, "HUD/页面应可见普通游客/特区市民身份标签").toBe(true); // A19
    expect(Number(obs.tab?.panels?.length ?? 0), "按 Tab 后应打开背包/面板").toBeGreaterThan(0); // A20
    expect(obs.tab?.identity, "Tab 面板打开时身份仍应为 civilian").toBe("civilian"); // A21
    expect(String(obs.tab?.hudRolePill ?? obs.hud?.hudRolePill ?? ""), "Tab 面板打开时 HUD 身份胶囊仍应显示普通游客/特区市民").toMatch(/普通游客|特区市民/); // A22
    expect(obs.fire?.after?.weapon?.active, "普通游客尝试开火后不应有手持武器（active=-1）").toBe(-1); // A23
    expect(obs.fire?.after?.lastShotT, "普通游客尝试开火前后 lastShotT 应保持不变（before 对比）").toEqual(obs.fire?.before?.lastShotT); // A24
    expect(obs.fire?.after?.weapon?.ammo, "普通游客尝试开火前后弹药应保持不变").toEqual(obs.fire?.before?.weapon?.ammo); // A25
    expect(summary.rows?.["RN-1127-0194"]?.status, "RN-1127-0194 行状态应为 executed").toBe("executed"); // A26
    expect(summary.rows?.["RN-1127-0195"]?.status, "RN-1127-0195 行状态应为 executed").toBe("executed"); // A27
    expect(skippedRows, "三行业务均应执行（多行 spec 不允许跳过行冒充通过）").toEqual([]); // A28
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A29
  });
});

// [全 skip 零容忍] 场景初始化失败时用产品 travel.go 重新构造一次（force+ensureOnFoot），仍失败按硬失败抛错，不再 test.skip 落地。
const initTestEnv = async (page, target, opts = {}) => {
  // 本用例的地图/HUD 硬断言读 PC DOM 契约；产品桌面默认 mobile 方案，先按产品 pcUi=pc 构造再进城。
  const pcUi = opts?.why === CASE_ID
    ? await enablePcUiScheme(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }))
    : null;
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (pcUi) res = { ...res, pcUi };
  if (!res?.ok) {
    // 首次失败常因场景加载期间页面掉回主菜单（waitSceneReady 的 main-menu-recover 失败后停在 /game/）：
    // 重试前先用产品接口 profile.view/realm.join/world.list 归州并 resume，避免直接命中 novice-realm-empty。
    const firstFailure = res?.reason ?? "unknown";
    const sess = await readGameSession(page).catch(() => null);
    const bundle = readSessionBundle();
    const env = (() => { try { return loadEnv(); } catch { return {}; } })();
    const realm = process.env.RN_REALM || env.RN_REALM || sess?.realm || bundle?.realm || null;
    const epoch = Number(process.env.RN_EPOCH) > 0 ? Number(process.env.RN_EPOCH) : (Number(sess?.epoch) || Number(bundle?.epoch) || null);
    const recover = realm
      ? await ensureRealmJoined(page, { realm, epoch }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }))
      : { ok: false, reason: "realm-missing" };
    const retry = await initTestEnvRaw(page, target, { ...(opts ?? {}), force: true, ensureOnFoot: true, why: `${opts?.why ?? "env-init"}:retry` })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    res = { ...retry, firstFailure, recover: { ok: recover?.ok === true, reason: recover?.reason ?? null }, retryAttempted: true, pcUi };
  }
  return res;
};

test.afterEach(async () => {
  if (activePage && !activePage.isClosed()) await restorePcUiScheme(activePage).catch(() => undefined);
});
