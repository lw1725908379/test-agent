/**
 * ROW-177 RN-1127-0372~0374｜点空白或Esc关闭不穿透 → 切换场景图与全局图后信息卡跟随 → 地图缩放到最小级别点击建筑
 * 一句话目的：在 Miami（roam，在线唯一可达场景图）局部地图上真实打开信息卡，验证空白点击/Esc 只关信息卡且不穿透到角色操作；验证场景图↔全局地图切换后信息卡不串场景；验证最小缩放（norm=0）下点击建筑可打开对应当前场景的信息卡。
 *
 * 设计原则：
 *   - 一次前置 / 单 test 串行三行：只读 UI，无 GM/TP/身份/背包改动；`initTestEnv(roam)` 归一场景，三行共享同一场景与地图面板开关，但每行保留独立前置检查与独立结果（status=executed|skipped + reason），不把 skip 记 passed；
 *   - 产品状态驱动等待：`pollUntil` 等面板/信息卡/选中态/缩放值（6s 超时）；固定等待仅用于点击/按键后 350ms 防抖，不当就绪判据；
 *   - 定位走产品语义锚点：`#ui .panel[data-panel="map"]`、`[data-rn-component="city-map-view"]`、`button.rn-pc-cm-marker[data-marker-id="zone:<id>"][data-bldg="1"]`、`.rn-pc-cm-info-card`、`input.rn-pc-cm-pubgm-zoom-range`（选择器集中独占 flow `b01-dev-b01-11.mjs`）；运行时读 `menu.map` 键，不写死 M；
 *   - 输入当地图面板存在时经 `guard.act(..., {keepPanels:true, allowPromptMenu:true, aliveProbe:false})`；全局地图阶段仅只读校验（`clearOcclusion` 将 stateMap 判为不可清遮挡，`flows/input.mjs:107-110,150-152`）；
 *   - 硬断言只读产品状态/DOM 契约（信息卡 open、panel map、缩放 norm、位移/开火快照、mismatches=[]）；文案/旧口径只记 info；
 *   - 每步前后成对截图（>1KB），`result.json` 增量写中文 steps/shots，日志 `[chain]` ISO 行首；
 *   - Looty Bay（`locId=city`）在线不可达（scenePools.ts:5 / travel.ts:180-182 / realmClient.ts:315-318 / lootybay.ts:992 仅离线），按 2026-12-18 总控裁决在线核对 Miami↔全局地图并在 summary/notes 记录该事实，不伪称覆盖、不用 GM 强切离线。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(roam,force:false,ensureOnFoot:true) 成功；closeIntro；ensureInput ok；关闭残留面板；记录 mapPrefs localStorage 原值
 *      动作：无产品写操作；地图延迟到 A1 打开
 *      断言：scene locId=roam；失败 → data-precondition(scene/input) 整链 skip
 *      证据：00-env.png
 *      结果：环境归一，只读基线就绪；无 GM/TP
 *   ── A1 RN-1127-0372 点空白或 Esc 关闭不穿透 ──
 *      前置：menu.map 键（运行时 keymap）打开局部地图，面板 data-panel=map 与 city-map-view 可见；存在 frame 内 topmost 的建筑标记；不满足 → 行 skip(input/state)
 *      动作：点击干净建筑标记 → pollUntil 信息卡 open（6s）→ 截 0372-card-open.png → 读 before（位置/朝向/lastShotT/弹药/active）→ flow 找 frame 内安全空白点（elementFromPoint 非 button/aside/rail/controls）→ 真实鼠标点击（guard.act keepPanels）→ pollUntil 信息卡关闭且无 .is-selected（5s）→ 防抖 350ms → 读 after1 → 截 0372-after-blank.png
 *            → 再次点击干净建筑标记重开卡 → 截 0372-card-reopen.png → 读 before2 → 真实按 Escape（guard.act keepPanels）→ pollUntil 信息卡关闭（5s）且 map 面板仍开 → 防抖 350ms → 读 after2 → 截 0372-after-esc.png
 *      断言：① 首次点击信息卡打开（map.infoCard.open=true）② 空白点击后信息卡关闭（map.infoCard.open=false）且地图面板仍开（panel.ids 含 map）③ Esc 后信息卡关闭（map.infoCard.open=false）④ 两次关闭后角色最大位移 ≤0.3m（action.move.dist near 0）且 lastShotT 差分=0（weapon.lastShotT eq 0，未开火）⑤ 文字/标记命中细节仅 info
 *      证据：0372-card-open.png、0372-after-blank.png、0372-card-reopen.png、0372-after-esc.png
 *      结果：摘要 rows[RN-1127-0372] 记录点击/关闭/位移/开火快照；不改变游戏业务状态
 *   ── A2 RN-1127-0373 切换场景图与全局图后信息卡跟随 ──
 *      前置：局部地图可见；全局地图可由产品 leaveScene(scene.quit)→mapUrlOf goto→waitForReady(realm) 到达；不满足 → 行 skip(scene/input)
 *      动作：确保 Miami 局部地图打开 → 点击干净建筑 → pollUntil 卡片 open → 记录 first{markerId, ariaLabel, title, size} → 截 0373-miami-card.png
 *            → 面板 API 关地图 → leaveToRealmMap（leaveScene→?resume=1&realm&epoch→waitForReady expect=realm→map 面板/realm-map-view 可见）→ 截 0373-realm-map.png；记录 realm 状态与局部卡片不存在（readCityMapState.cardOpen=false）
 *            → returnToRoamScene（travel.go id=roam → locId=roam）→ openLocalMap → 点击干净建筑 → pollUntil 卡片 open → 记录 second{...} → 截 0373-miami-card-again.png
 *      断言：① 场景切换成功：realm 打开（realm.open=true）且回到 roam（locId=roam）② 全局地图无残留局部信息卡（map.infoCard.open=false）③ 两次局部点击卡片各自选中标记均等于所点建筑 marker、标题非空（返回场景后镜头/可见建筑可能变化，两次点击不一定是同一建筑，不要求标题相同；记录进 mismatches；map.mismatches=[] 校验）④ Looty Bay 离线不可达写 summary.observed.lootyUnavailable（info，不伪称覆盖）
 *      证据：0373-miami-card.png、0373-realm-map.png、0373-miami-card-again.png
 *      结果：账号回到 roam 场景；局部地图面板保持到 A3 复用（关闭则由 A3 重开）
 *   ── A3 RN-1127-0374 地图缩放到最小级别点击建筑 ──
 *      前置：局部地图打开；存在可用建筑标记作缩放锚点；不满足 → 行 skip(input/state)
 *      动作：取干净建筑标记 center 作锚点 → mouse.move 到锚点 + wheel 缩小（deltaY>0 ×6）→ pollUntil zoom.norm≈0（6s）→ 截 0374-zoom-min.png → 记录缩放级别（norm/--pct/range 值/缩放按钮 disabled）与可见建筑 marker 数
 *            → 在最小缩放重新扫描干净可见建筑标记（优先原锚点）→ 真实点击 → pollUntil 卡片 open（6s）→ 截 0374-info-card.png → 记录 clicked/selected/title/size/rewards 等实际值
 *      断言：① 缩放达最小级别（map.zoom eq 0）② 点击后信息卡打开（map.infoCard.open=true）且所选标记为 zone 建筑（map.marker.selected match /^zone:/），选中标记与点击一致、标题非空（mismatches=[]）；极端缩放重叠造成选中其它建筑时按实际选中记录并核对选中与卡片对应，不以极端缩放精度作门槛
 *      证据：0374-zoom-min.png、0374-info-card.png
 *      结果：摘要 rows[RN-1127-0374] 记录 zoom/marker/卡片；地图保持只读
 *   Z 收尾（finally 必跑）
 *      清理：closePanelSafe("map")；restoreMapPrefsRaw（恢复 robrun.mapObjectives.v1）；annotation state-normalize；截 99-restored.png（失败不掩盖主断言）
 *      证据：截图完整性断言各 shot 存在且 >1KB；attach(steps) + result.json（中文 steps/shots + summary）
 *      硬断言：见上；末尾 `expect(skippedRows).toEqual([])` 与 `expect(summary.mismatches).toEqual([])`
 *
 * 前置 / skip 条件（全部 data-precondition；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：initTestEnv(roam) 失败；leaveScene/ensureMap/mapUrlOf/waitForReady(realm) 失败；map 面板/city-map-view 打不开
 *   - state：最小缩放/重开后无可用干净建筑标记；全图切换后无法回到 roam
 *   - input：ensureInput !ok；找不到 frame 内安全空白点；真实点击/按键失败（Playwright 被遮挡/无效）
 *   - inventory：不适用（只读 UI，无 GM/背包变更）
 *
 * 资源预算：无一次性容器/门/掉落资源；仅读取并恢复 localStorage `robrun.mapObjectives.v1`（mapPrefs: halfScreen/zoomNorm/objectivesOpen），不登记 markConsumed。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、0372-card-open.png、0372-after-blank.png、0372-card-reopen.png、0372-after-esc.png、
 *   0373-miami-card.png、0373-realm-map.png、0373-miami-card-again.png、0374-zoom-min.png、0374-info-card.png、99-restored.png
 *
 * 断言顺序：每步动作前后先截图/增量写盘，最后统一硬断言（硬断言只读产品状态；文案/旧口径只 info）。
 * 预期耗时：约 2–4 分钟（三行一次前置；0373 含 leaveScene→全局图→travel.go 回 Miami 约 20–80s；test.setTimeout 600s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { act as guardAct } from "../flows/guard.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  readCityMapState, pickCleanBuildingCandidate, openLocalMap, closePanelSafe, clickMarkerById,
  clickBlankMapPoint, zoomLocalByWheel, readPlayerSnapshot, playerMoveDistance,
  readMapPrefsRaw, restoreMapPrefsRaw, readWorldState, leaveToRealmMap, returnToRoamScene,
} from "../flows/b01-dev-b01-11.mjs";

const CASE_ID = "ROW-177";
const WI = "DEV-B01-11";
const CASE_IDS = ["RN-1127-0372", "RN-1127-0373", "RN-1127-0374"];
const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: WI, rows: {}, observed: {}, mismatches: [],
  lootyUnavailable: "Looty Bay(locId=city) 在线不可达：scenePools.ts:5 主城统一路由 miami，lootybay 已下线；travel.ts:180-182/realmClient.ts:315-318 city→roam；lootybay.ts:992 仅离线注册；在线仅核对 Miami(roam) 场景图与全局地图",
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS, name: "RN-1127-0372~0374｜点空白或Esc关闭不穿透 / 切换场景图与全局图后信息卡跟随 / 地图缩放到最小级别点击建筑",
      module: "载具与驾驶体验", wi: WI,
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
const markSkipped = (testInfo, caseRow, kind, reason, extra = {}) => {
  if (!summary.rows[caseRow]) summary.rows[caseRow] = { status: "skipped", kind, reason, ...extra };
  else Object.assign(summary.rows[caseRow], { status: "skipped", kind, reason, ...extra });
  if (!skippedRows.includes(caseRow)) skippedRows.push(caseRow);
  addStep(testInfo, `${caseRow} 行前置不足`, "skipped", `data-precondition(${kind}): ${reason}`);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-177｜地图建筑信息卡（关闭不穿透/切图跟随/最小缩放）", () => {
  test("RN-1127-0372~0374｜点空白或Esc关闭不穿透 / 切换场景图与全局图后信息卡跟随 / 地图缩放到最小级别点击建筑", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    let prefsRaw = null;
    let mapOpen = false;
    let leftSceneForRealm = false;

    const shot = async (name, label) => {
      const file = testInfo.outputPath(name);
      let size = 0;
      for (let i = 0; i < 3; i += 1) {
        await page.screenshot({ path: file }).catch(() => undefined);
        try { size = fs.statSync(file).size; } catch { size = 0; }
        if (size > 1_000) break;
        await page.waitForTimeout(280);
      }
      shots.push({ name, label, path: file, size });
      if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
      saveResult(testInfo);
      log("shot", name, `${size}B`);
      if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
      return { file, size };
    };

    const ensureLocalMap = async (reason) => {
      const opened = await openLocalMap(page, { testInfo });
      if (!opened.ok) return { ok: false, reason: `open:${opened.reason ?? "failed"}`, opened };
      mapOpen = true;
      return opened;
    };

    const readCardSummary = (click) => ({
      markerId: click.clickedId ?? null,
      selectedId: click.selectedId ?? null,
      cardOpen: Boolean(click.state?.cardOpen),
      title: click.state?.card?.title ?? "",
      size: click.state?.card?.size ?? "",
      descLen: String(click.state?.card?.desc ?? "").length,
      rewardsHeader: click.state?.card?.rewardsHeader ?? "",
      rewards: click.state?.card?.rewards ?? [],
      trialHeader: click.state?.card?.trialHeader ?? "",
      trialText: click.state?.card?.trialText ?? "",
      notice: click.state?.card?.notice ?? "",
    });

    const recordMismatch = (tag, msg) => {
      const item = `${tag}: ${msg}`;
      summary.mismatches.push(item);
      log("mismatch", item);
    };

    try {
      await test.step("S0 场景与输入前提", async () => {
        const init = await initTestEnv(page, "roam", { force: false, ensureOnFoot: true, why: "ROW-177", testInfo });
        addStep(testInfo, "S0 场景就绪", init.ok ? "passed" : "failed", `scene=${init.scene?.how ?? "-"} loc=roam reason=${init.reason ?? "-"}`);
        if (!init.ok) {
          for (const id of CASE_IDS) markSkipped(testInfo, id, "scene", `initTestEnv(roam) 失败（${init.reason ?? "unknown"}）`);
          await attachSteps(testInfo);
          throw new Error(`data-precondition: 场景初始化失败（${init.reason ?? "unknown"}）`);
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        addStep(testInfo, "S0 输入可用", ub.ok ? "passed" : "failed", `input=${ub.ok ? "ok" : (ub.reason ?? ub.overlay?.state ?? "unknown")}`);
        if (!ub.ok) {
          for (const id of CASE_IDS) markSkipped(testInfo, id, "input", `ensureInput 失败（${ub.reason ?? "unknown"}）`);
          await attachSteps(testInfo);
          throw new Error(`data-precondition: 输入被阻塞（${ub.reason ?? "unknown"}）`);
        }
        for (const id of ["map", "settings", "tree", "confirmDialog"]) await closePanelSafe(page, id).catch(() => ({ ok: false }));
        prefsRaw = await readMapPrefsRaw(page);
        summary.observed.prefsBefore = prefsRaw;
        await shot("00-env.png", "环境就绪（Miami 场景）");
      });

      // ══ A1 RN-1127-0372 点空白或 Esc 关闭不穿透 ══
      await test.step("A1 RN-1127-0372 点空白或 Esc 关闭不穿透", async () => {
        const CASE_ROW = "RN-1127-0372";
        const opened = await ensureLocalMap("0372");
        if (!opened.ok) {
          markSkipped(testInfo, CASE_ROW, "input", `局部地图无法打开（${opened.reason}）`);
          return;
        }
        addStep(testInfo, "0372 打开局部地图", "passed", `via=${opened.via ?? "-"} loc=${opened.state?.locId ?? "-"} markers=${opened.state?.markersVisible ?? 0} form=${opened.state?.panelForm ?? "-"}`);
        const st0 = opened.state;
        const cand = pickCleanBuildingCandidate(st0);
        if (!cand) {
          markSkipped(testInfo, CASE_ROW, "state", "地图上找不到 frame 内 topmost 的建筑标记（markersVisible=" + (st0?.markersVisible ?? 0) + "）");
          return;
        }
        const click1 = await clickMarkerById(page, cand.id, { testInfo });
        if (!click1.clicked) {
          markSkipped(testInfo, CASE_ROW, "input", `首次点击建筑标记失败（${click1.reason}）`);
          return;
        }
        const first = readCardSummary(click1);
        summary.observed["0372_firstCard"] = first;
        addStep(testInfo, "0372 点击建筑打开信息卡", first.cardOpen ? "passed" : "failed",
          `点击=${cand.id} 选中=${first.selectedId ?? "无"} 标题=${first.title || "无"} 规模=${first.size || "无"} 卡片=${first.cardOpen ? "开" : "闭"}`);
        if (first.cardOpen && first.selectedId !== first.markerId) recordMismatch(CASE_ROW, `选中标记(${first.selectedId})与点击(${first.markerId})不一致`);
        if (first.cardOpen && !first.title) recordMismatch(CASE_ROW, "信息卡标题为空");
        await shot("0372-card-open.png", "0372 信息卡已打开（点空白前）");

        const before1 = await readPlayerSnapshot(page);
        const blank = await clickBlankMapPoint(page, { testInfo });
        let blankClosed = false;
        let blankState = null;
        if (!blank.ok) {
          markSkipped(testInfo, CASE_ROW, "input", `找不到/点击失败安全空白点（${blank.reason ?? "unknown"}）`);
          return;
        }
        addStep(testInfo, "0372 点击地图空白处", "passed", `坐标 ${blank.x},${blank.y}；命中 ${blank.target ?? "-"}`);
        const closedHit = await pollUntil(() => readCityMapState(page), (s) => Boolean(s && s.panelMap && !s.cardOpen && !s.selectedMarkerId), {
          timeoutMs: 5_000, pollMs: 180, label: "ROW-177-blank-close", log: false,
        });
        blankClosed = Boolean(closedHit.ok);
        blankState = closedHit.value ?? (await readCityMapState(page));
        await page.waitForTimeout(350);
        const after1 = await readPlayerSnapshot(page);
        const blankMove = playerMoveDistance(before1, after1);
        summary.observed["0372_blank"] = {
          blankClosed, cardOpenAfter: Boolean(blankState?.cardOpen), panelStillOpen: Boolean(blankState?.panelMap), locId: blankState?.locId ?? null,
          move: blankMove, beforeShotT: before1?.lastShotT ?? null, afterShotT: after1?.lastShotT ?? null,
        };
        addStep(testInfo, "0372 空白点击后信息卡状态", blankClosed ? "passed" : "failed",
          `信息卡=${blankClosed ? "关闭" : "仍开"} 地图面板=${blankState?.panelMap ? "保持打开" : "已关闭"} 位移=${blankMove ?? "未知"}米`);
        await shot("0372-after-blank.png", "0372 点空白关闭后");

        // 再次点击建筑 → Esc
        let stateNow = await readCityMapState(page);
        let cand2 = pickCleanBuildingCandidate(stateNow);
        if (!cand2) {
          // 若卡片未关（产品异常）先取现有卡；否则尝试重新打开
          if (!stateNow?.cardOpen) {
            markSkipped(testInfo, CASE_ROW, "state", "重开信息卡时找不到可点建筑标记");
            return;
          }
        }
        let second = { cardOpen: Boolean(stateNow?.cardOpen), selectedId: stateNow?.selectedMarkerId ?? null, clickedId: cand2?.id ?? stateNow?.selectedMarkerId ?? null, title: stateNow?.card?.title ?? "" };
        if (cand2 && (!second.cardOpen || second.selectedId !== cand2.id)) {
          const click2 = await clickMarkerById(page, cand2.id, { testInfo });
          if (!click2.clicked) {
            if (!second.cardOpen) { markSkipped(testInfo, CASE_ROW, "input", `重开信息卡点击失败（${click2.reason}）`); return; }
          } else {
            second = readCardSummary(click2);
          }
        }
        addStep(testInfo, "0372 再次点击建筑重开信息卡", second.cardOpen ? "passed" : "failed",
          `点击=${second.markerId ?? "无"} 选中=${second.selectedId ?? "无"} 标题=${second.title || "无"}`);
        await shot("0372-card-reopen.png", "0372 信息卡重新打开（按 Esc 前）");
        if (!second.cardOpen) {
          summary.rows[CASE_ROW] = { status: "executed", blankClosed, escClosed: false, escReason: "card-not-open-before-esc", ...summary.observed["0372_blank"] };
          return;
        }
        const before2 = await readPlayerSnapshot(page);
        try {
          await guardAct(page, async () => {
            await page.keyboard.press("Escape");
          }, { keepPanels: true, allowPromptMenu: true, aliveProbe: false, testInfo, reason: "ROW-177-esc-close-card" });
        } catch (error) {
          markSkipped(testInfo, CASE_ROW, "input", `Esc 输入失败（${String(error?.message ?? error).slice(0, 120)}）`);
          return;
        }
        const escHit = await pollUntil(() => readCityMapState(page), (s) => Boolean(s && !s.cardOpen && !s.selectedMarkerId), {
          timeoutMs: 5_000, pollMs: 180, label: "ROW-177-esc-close", log: false,
        });
        const escState = escHit.value ?? (await readCityMapState(page));
        await page.waitForTimeout(350);
        const after2 = await readPlayerSnapshot(page);
        const escMove = playerMoveDistance(before2, after2);
        const escClosed = Boolean(escHit.ok);
        const panelStillOpen = Boolean(escState?.panelMap);
        summary.observed["0372_esc"] = {
          escClosed, panelStillOpen, move: escMove,
          beforeShotT: before2?.lastShotT ?? null, afterShotT: after2?.lastShotT ?? null,
          cardOpenAfter: Boolean(escState?.cardOpen),
        };
        addStep(testInfo, "0372 按 Esc 后信息卡状态", escClosed ? "passed" : "failed",
          `信息卡=${escClosed ? "关闭" : "仍开"} 地图面板=${panelStillOpen ? "保持打开" : "已关闭"} 位移=${escMove ?? "未知"}米`);
        await shot("0372-after-esc.png", "0372 Esc 关闭信息卡后");
        if (!escClosed) recordMismatch(CASE_ROW, "Esc 后信息卡未关闭");
        if (!panelStillOpen) recordMismatch(CASE_ROW, "Esc 关闭信息卡时把地图面板也关闭（期望只关信息卡）");
        if (blankMove !== null && blankMove > 0.3) recordMismatch(CASE_ROW, `空白点击后角色位移 ${blankMove}米 > 0.3米`);
        if (escMove !== null && escMove > 0.3) recordMismatch(CASE_ROW, `Esc 关闭后角色位移 ${escMove}米 > 0.3米`);
        summary.rows[CASE_ROW] = {
          status: "executed",
          firstClick: { markerId: first.markerId, selectedId: first.selectedId, cardOpen: first.cardOpen, title: first.title, size: first.size },
          blank: summary.observed["0372_blank"],
          esc: summary.observed["0372_esc"],
          reopened: { markerId: second.markerId, selectedId: second.selectedId, title: second.title },
        };
        saveResult(testInfo);
      });

      // ══ A2 RN-1127-0373 切换场景图与全局图后信息卡跟随 ══
      await test.step("A2 RN-1127-0373 切换场景图与全局图后信息卡跟随", async () => {
        const CASE_ROW = "RN-1127-0373";
        let opened = await readCityMapState(page);
        if (!opened?.panelMap || !opened?.rootVis) {
          const re = await ensureLocalMap("0373");
          if (!re.ok) { markSkipped(testInfo, CASE_ROW, "scene", `局部地图无法打开（${re.reason}）`); return; }
          opened = re.state;
        } else {
          mapOpen = true;
        }
        const cand = pickCleanBuildingCandidate(opened, { excludeIds: [summary.observed["0372_firstCard"]?.markerId].filter(Boolean) }) ?? pickCleanBuildingCandidate(opened);
        if (!cand) { markSkipped(testInfo, CASE_ROW, "state", "Miami 场景图找不到可点建筑标记"); return; }
        const clickA = await clickMarkerById(page, cand.id, { testInfo });
        if (!clickA.clicked) { markSkipped(testInfo, CASE_ROW, "input", `点击建筑失败（${clickA.reason}）`); return; }
        const cardA = readCardSummary(clickA);
        summary.observed["0373_miamiCardA"] = { ...cardA, ariaLabel: cand.ariaLabel };
        addStep(testInfo, "0373 Miami 场景图点击建筑", cardA.cardOpen ? "passed" : "failed",
          `点击=${cand.id} 标签=${cand.ariaLabel || "无"} 标题=${cardA.title || "无"} 规模=${cardA.size || "无"}`);
        await shot("0373-miami-card.png", "0373 Miami 场景图建筑信息卡");
        if (cardA.cardOpen) {
          if (cardA.selectedId !== cardA.markerId) recordMismatch(CASE_ROW, `Miami 场景选中(${cardA.selectedId})≠点击(${cardA.markerId})`);
          if (!cardA.title) recordMismatch(CASE_ROW, "Miami 场景信息卡标题为空");
        }

        const realmRes = await leaveToRealmMap(page, { testInfo });
        if (!realmRes.ok) {
          markSkipped(testInfo, CASE_ROW, "scene", `进入全局地图失败（${realmRes.reason ?? "unknown"}）`);
          return;
        }
        leftSceneForRealm = true;
        mapOpen = false;
        const realmWorld = await readWorldState(page);
        const realmCityState = await readCityMapState(page);
        summary.observed["0373_realm"] = {
          URL: realmRes.url, readyMs: realmRes.ready?.ms ?? null, world: realmWorld,
          localCardVisible: Boolean(realmCityState?.cardOpen), localRootVisible: Boolean(realmCityState?.rootVis),
        };
        addStep(testInfo, "0373 切到全局地图", realmWorld?.realmRootVis ? "passed" : "failed",
          `URL=${realmRes.url} 面板=${(realmWorld?.panelIds ?? []).join("|") || "无"} realmRoot=${realmWorld?.realmRootVis ? "可见" : "不可见"} 残留局部卡=${realmCityState?.cardOpen ? "有" : "无"}`);
        await shot("0373-realm-map.png", "0373 全局地图（切换后）");
        if (realmCityState?.cardOpen) recordMismatch(CASE_ROW, "切到全局地图后仍残留局部建筑信息卡");

        const back = await returnToRoamScene(page, { testInfo });
        if (!back.ok) {
          markSkipped(testInfo, CASE_ROW, "scene", `从全局地图返回 Miami 失败（${back.reason ?? "unknown"}）`);
          return;
        }
        leftSceneForRealm = false;
        const backState = back.state ?? (await readWorldState(page));
        const reopenedMap = await ensureLocalMap("0373-back");
        if (!reopenedMap.ok) { markSkipped(testInfo, CASE_ROW, "input", `返回 Miami 后局部地图打不开（${reopenedMap.reason}）`); return; }
        const stB = reopenedMap.state;
        const candB = pickCleanBuildingCandidate(stB);
        if (!candB) { markSkipped(testInfo, CASE_ROW, "state", "返回 Miami 后找不到可点建筑标记"); return; }
        const clickB = await clickMarkerById(page, candB.id, { testInfo });
        if (!clickB.clicked) { markSkipped(testInfo, CASE_ROW, "input", `返回 Miami 后点击建筑失败（${clickB.reason}）`); return; }
        const cardB = readCardSummary(clickB);
        summary.observed["0373_miamiCardB"] = { ...cardB, ariaLabel: candB.ariaLabel };
        addStep(testInfo, "0373 切回 Miami 场景图再次点击建筑", cardB.cardOpen ? "passed" : "failed",
          `场景=${backState?.locId ?? "-"} 点击=${candB.id} 标题=${cardB.title || "无"} 规模=${cardB.size || "无"} 首点建筑=${cand.id}`);
        await shot("0373-miami-card-again.png", "0373 切回 Miami 场景图信息卡");
        if (!cardB.cardOpen) recordMismatch(CASE_ROW, "切回 Miami 后信息卡未打开");
        if (cardB.cardOpen) {
          if (cardB.selectedId !== cardB.markerId) recordMismatch(CASE_ROW, `切回后选中(${cardB.selectedId})≠点击(${cardB.markerId})`);
          if (!cardB.title) recordMismatch(CASE_ROW, "切回后信息卡标题为空");
        }
        summary.rows[CASE_ROW] = {
          status: "executed",
          firstCard: { markerId: cardA.markerId, title: cardA.title, size: cardA.size, ariaLabel: cand.ariaLabel },
          realm: summary.observed["0373_realm"],
          backLocId: backState?.locId ?? null,
          secondCard: { markerId: cardB.markerId, title: cardB.title, size: cardB.size, ariaLabel: candB.ariaLabel },
          lootyBay: "离线不可达（源码事实，见 summary.lootyUnavailable）",
        };
        saveResult(testInfo);
      });

      // ══ A3 RN-1127-0374 地图缩放到最小级别点击建筑 ══
      await test.step("A3 RN-1127-0374 地图缩放到最小级别点击建筑", async () => {
        const CASE_ROW = "RN-1127-0374";
        let st = await readCityMapState(page);
        if (!st?.panelMap || !st?.rootVis) {
          const re = await ensureLocalMap("0374");
          if (!re.ok) { markSkipped(testInfo, CASE_ROW, "input", `局部地图无法打开（${re.reason}）`); return; }
          st = re.state;
        }
        const anchorCand = pickCleanBuildingCandidate(st);
        if (!anchorCand) { markSkipped(testInfo, CASE_ROW, "state", "最小缩放前找不到建筑标记锚点"); return; }
        const zoomRes = await zoomLocalByWheel(page, { direction: "min", anchor: anchorCand.rect, testInfo });
        if (!zoomRes.ok) { markSkipped(testInfo, CASE_ROW, "state", `缩放到最小失败（${zoomRes.reason ?? "timeout"}）`); return; }
        const minState = zoomRes.state;
        const minInfo = {
          norm: minState?.zoom?.norm ?? null,
          pct: minState?.zoom?.pct ?? null,
          rangeVal: minState?.zoom?.rangeVal ?? null,
          zoomOutDisabled: Boolean(minState?.zoomOutDisabled),
          markersVisible: minState?.markersVisible ?? 0,
          buildingVisible: (minState?.markers ?? []).filter((m) => m.building && !m.hidden && !m.lvHidden && !m.decluttered).map((m) => ({ id: m.id, ariaLabel: m.ariaLabel, onBorder: m.onBorder })),
        };
        summary.observed["0374_zoomMin"] = minInfo;
        addStep(testInfo, "0374 缩放到最小级别", minState?.zoom?.norm === 0 ? "passed" : "failed",
          `缩放值=${minInfo.norm ?? "未知"} 倍数=${minInfo.pct ?? "未知"} 滑杆=${minInfo.rangeVal ?? "未知"} 缩小按钮禁用=${minInfo.zoomOutDisabled ? "是" : "否"} 可见建筑=${minInfo.buildingVisible.length} 可见标点=${minInfo.markersVisible}`);
        await shot("0374-zoom-min.png", "0374 最小缩放级别");
        if (minInfo.norm !== 0) recordMismatch(CASE_ROW, `最小缩放未到 0（norm=${minInfo.norm}）`);

        let minCand = pickCleanBuildingCandidate(minState);
        if (!minCand) {
          // 锚点可能被 declutter/边缘裁剪，尝试选任一可见建筑标记（极端缩放不作为准确性门槛）
          const anyB = (minState?.markers ?? []).find((m) => m.building && !m.hidden && !m.lvHidden && !m.decluttered && m.rect);
          if (!anyB) { markSkipped(testInfo, CASE_ROW, "state", "最小缩放下没有可见建筑标记"); return; }
          minCand = anyB;
        }
        const clickMin = await clickMarkerById(page, minCand.id, { testInfo });
        if (!clickMin.clicked) { markSkipped(testInfo, CASE_ROW, "input", `最小缩放点击建筑失败（${clickMin.reason}）`); return; }
        const cardMin = readCardSummary(clickMin);
        summary.observed["0374_click"] = { ...cardMin, clickedRect: minCand.rect, ariaLabel: minCand.ariaLabel, clickedAt: { x: Math.round(minCand.rect?.cx ?? 0), y: Math.round(minCand.rect?.cy ?? 0) } };
        addStep(testInfo, "0374 最小缩放点击建筑并核对信息卡", cardMin.cardOpen ? "passed" : "failed",
          `缩放=0 点击=${minCand.id} 位置=${Math.round(minCand.rect?.cx ?? 0)},${Math.round(minCand.rect?.cy ?? 0)} 选中=${cardMin.selectedId ?? "无"} 标题=${cardMin.title || "无"} 规模=${cardMin.size || "无"}`);
        await shot("0374-info-card.png", "0374 最小缩放点击建筑后的信息卡");
        if (!cardMin.cardOpen) recordMismatch(CASE_ROW, "最小缩放点击建筑后信息卡未打开");
        if (cardMin.cardOpen) {
          if (cardMin.selectedId !== cardMin.markerId) recordMismatch(CASE_ROW, `最小缩放选中(${cardMin.selectedId})≠点击(${cardMin.markerId})`);
          if (!cardMin.title) recordMismatch(CASE_ROW, "最小缩放信息卡标题为空");
          if (cardMin.markerId && !String(cardMin.markerId).startsWith("zone:")) recordMismatch(CASE_ROW, `最小缩放点击标记不是 zone 建筑（${cardMin.markerId}）`);
        }
        summary.rows[CASE_ROW] = { status: "executed", zoom: minInfo, click: summary.observed["0374_click"] };
        saveResult(testInfo);
      });

      // ══ 统一硬断言（只读产品状态/快照；文案与旧口径只 info） ══
      const row372 = summary.rows["RN-1127-0372"] ?? {};
      const row374 = summary.rows["RN-1127-0374"] ?? {};
      const blankObs = summary.observed["0372_blank"] ?? {};
      const escObs = summary.observed["0372_esc"] ?? {};
      const firstCard = summary.observed["0372_firstCard"] ?? {};
      const realmObs = summary.observed["0373_realm"] ?? {};
      const clickMin = summary.observed["0374_click"] ?? {};
      const escFinalState = await readCityMapState(page);
      const worldNow = await readWorldState(page);
      const moveMax = Math.max(Number(blankObs.move ?? 0), Number(escObs.move ?? 0), 0);
      const shotTDelta = Math.max(
        Math.abs(Number(blankObs.afterShotT ?? 0) - Number(blankObs.beforeShotT ?? 0)),
        Math.abs(Number(escObs.afterShotT ?? 0) - Number(escObs.beforeShotT ?? 0)),
      );
      const panelIdsNow = (worldNow?.panelIds ?? []);

      addStep(testInfo, "Z 汇总核对", "passed",
        `0372卡片首开=${firstCard.cardOpen ? "开" : "闭"} 空白关闭=${blankObs.blankClosed ? "是" : "否"} Esc关闭=${escObs.escClosed ? "是" : "否"} 最大位移=${moveMax}米 开火差值=${shotTDelta} 0373全局图=${realmObs.world?.realmRootVis ? "可见" : "不可见"} 0374缩放=${row374.zoom?.norm ?? "未知"} mismatches=${summary.mismatches.length}`);

      expect(firstCard.cardOpen, "0372 首次点击建筑后信息卡应打开").toBe(true); // A1 map.infoCard.open eq true
      expect(blankObs.cardOpenAfter, "0372 点地图空白处后信息卡应关闭").toBe(false); // A2 map.infoCard.open eq false
      expect(escObs.cardOpenAfter, "0372 按 Esc 后信息卡应关闭").toBe(false); // A3 map.infoCard.open eq false
      expect(Math.abs(moveMax), "0372 关闭信息卡后角色位移应 ≤0.3 米").toBeLessThanOrEqual(0.3); // A4 action.move.dist near 0
      expect(shotTDelta, "0372 关闭信息卡后不得触发开火（lastShotT 差分=0）").toBe(0); // A5 weapon.lastShotT eq 0
      expect(panelIdsNow, "关闭信息卡后地图面板应保持打开（panel.ids 含 map）").toContain("map"); // A6 panel.ids includes map
      expect(summary.observed["0373_realm"]?.world?.realmRootVis, "0373 切到全局地图后 realm-map-view 应可见").toBe(true); // A7 realm.open eq true
      expect(summary.rows["RN-1127-0373"]?.backLocId, "0373 从全局地图切回后应回到 Miami（roam）").toBe("roam"); // A8 locId eq roam
      expect(realmObs.localCardVisible, "0373 切到全局地图后不应残留局部建筑信息卡").toBe(false); // A9 map.infoCard.open eq false
      expect(row374.zoom?.norm, "0374 缩放应到最小级别 norm=0").toBe(0); // A10 map.zoom eq 0
      expect(clickMin.cardOpen, "0374 最小缩放点击建筑后信息卡应打开").toBe(true); // A11 map.infoCard.open eq true
      expect(clickMin.markerId, "0374 点击对象应为 zone 建筑标记（map.marker.selected）").toMatch(/^zone:/); // A12 map.marker.selected match /^zone:/
      expect(summary.mismatches, "逐项核对差异应为空").toEqual([]); // A13 map.mismatches eq []
      expect(skippedRows, "三行均应执行，不得以 skip 充数").toEqual([]);
    } finally {
      try {
        await closePanelSafe(page, "map").catch(() => ({ ok: false }));
        if (leftSceneForRealm) {
          await returnToRoamScene(page, { testInfo }).catch(() => ({ ok: false }));
        }
        if (prefsRaw !== undefined) {
          const restored = await restoreMapPrefsRaw(page, prefsRaw).catch(() => false);
          await testInfo.annotations?.push?.({ type: "state-normalize", description: `恢复 mapPrefs localStorage：${restored ? "ok" : "failed"}；未改身份/背包/HP` });
        }
        await shot("99-restored.png", "收尾：关闭面板并恢复地图偏好").catch((error) => log("restore shot failed", String(error?.message ?? error)));
      } catch (error) {
        log("cleanup error", String(error?.message ?? error).slice(0, 160));
      }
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
