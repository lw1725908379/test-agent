/**
 * ROW-175 RN-1127-0366~0368｜点击建筑弹出信息卡 / 信息卡显示可以找到的内容 / 小型商户信息卡内容正确
 * 一句话目的：在 M 地图点击建筑标记，验证信息卡弹出并显示名称/规模（中商户示例 声浪海滩影音）、有物资建筑的「可以找到：」奖励条目数（枫丹湾大酒店 4 条）、小型商户（海洋晨报咖啡馆）规模「小型商户」与 2 条奖励与建筑资料一致。步骤链：S0 场景+地图前置 → 地图布局归一 → 行1 0366 → 行2 0367 → 行3 0368 → 统一断言 → Z 收尾恢复。WI DEV-B01-09 batch=B01。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次前置：initTestEnv(roam)（当前在线场景迈阿密海滨特区，CSV 旧称卢蒂湾；源码 sceneDestination 将 city/roam 均指向 miami）→ closeIntro → ensureInput → identity 非 police（police 会清空 rewards，必要时 GM 切 civilian 并 finally 恢复）→ M 打开地图；
 *   - 三次用例复用同一打开的地图（只读 UI，不消耗资源）；每行独立 data-precondition：标记不可点击只跳过该行并记原因，不中断后续行；
 *   - 目标定位：点击 `button.rn-pc-cm-marker[data-bldg="1"][data-marker-id="zone:<id>"]`；打开后若半屏停靠切全屏、缩放滑杆值归一到 norm 0.28–0.42（保证 level-1 建筑可见且在视口内），不可见时真实鼠标拖拽平移兜底（≤4 次）；选择器与状态读取集中在 flow b01-dev-b01-09；
 *   - 等待产品状态驱动：地图打开等 `[data-panel="map"]` 可见且 `buildingMarkerCount>0`（≤7s）；点击后等 `selectedMarkerId===zoneId && info-card visible && title 非空`（≤4.5s）；缩放点按钮后轮询滑杆值变化；固定 250ms 仅动画防抖；
 *   - 硬断言只读产品 UI/状态：信息卡可见、标记选中、标题/规模文本、奖励区表头匹配 /可以找到|can be found/i、奖励条目数 === Oracle（MAP_BUILDINGS + items-weapons.json 静态推导）；零物资建筑按源码 applyIdentityToInfo 清空 rewards 并提示「无室内可搜刮物资」（mapInfoData.ts:191-194），该分支硬断言提示文案与 0 条奖励；描述/统计/临时投放只记 info；
 *   - 收尾：关闭信息卡（真实关闭按钮）→ 恢复缩放/停靠偏好并回写 `localStorage["robrun.mapObjectives.v1"]` 原快照 → 关闭地图 → 恢复身份（若 setup）→ 截图 `05-restored.png`。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(roam,{force:false,ensureOnFoot:true})；closeIntro；ensureInput；ensureCivilianForMap
 *      动作：按 M（guard.act aliveProbe:false）打开地图 → 等面板与建筑标记；快照地图偏好 → 需要时切全屏 + 缩放归一（记录点击序列）
 *      断言：地图面板/建筑标记可见（失败 → 记 failed 步骤并抛错，零 skip）
 *      证据：00-env.png、01-map-open.png
 *      结果：地图打开且目标标记可点击范围就绪
 *   A 组 RN-1127-0366 点击建筑弹出信息卡
 *      前置：目标 zone:miami_3（声浪海滩影音，infoRoot ElectronicsStore → 中型商户）
 *      动作：ensureMarkerClickable（隐藏→缩放/遮挡→拖拽平移）→ 点击标记 → 轮询信息卡可见/选中/标题非空 → 读卡
 *      断言：① 信息卡可见 ② marker 选中 ③ title===声浪海滩影音 ④ size===中型商户
 *      证据：02-0366-card.png
 *      结果：行记 executed；关闭信息卡
 *   B 组 RN-1127-0367 信息卡显示可以找到的内容
 *      前置：目标 zone:grandhotel（枫丹湾大酒店，infoRoot GrandHotel → 大型商户，city_hotel_grand rewards 映射 4 条）
 *      动作：ensureMarkerClickable → 点击 → 读卡
 *      断言：① 信息卡可见 ② title===枫丹湾大酒店 ③ rewardsVisible=true ④ rewardsHeader 匹配 /可以找到|can be found/i ⑤ rewardCount===4
 *      证据：03-0367-card.png
 *      结果：行记 executed；关闭信息卡
 *   C 组 RN-1127-0368 小型商户信息卡内容正确
 *      前置：目标 zone:miami_1（海洋晨报咖啡馆，infoRoot Cafe_02 → 小型商户，city_cafe_pier rewards 映射 2 条）
 *      动作：ensureMarkerClickable → 点击 → 读卡
 *      断言：① 信息卡可见 ② size===小型商户 ③ title===海洋晨报咖啡馆 ④ 有室内物资时 rewardsHeader 匹配且 rewardCount===2；零物资时 notice===「无室内可搜刮物资」且 rewardCount===0（源码 mapInfoData.ts:191-194）
 *      证据：04-0368-card.png
 *      结果：行记 executed
 *   Z 收尾
 *      动作：clearInfoCard；restoreMapLayout（逆序缩放/切回停靠/回写偏好快照）；closeMapPanel；restoreMapIdentity（若 setup）；截 05-restored.png；attach steps + result.json
 *      断言：截图完整性（assert.json 列出的截图存在且 >1KB）；末尾 unmetRows：全部 executed 时 ===[]，有行未执行时硬断言失败（零 skip）
 *
 * 前置 / 失败归因条件（全部 前置未满足；行级不中断链；整链前置失败直接抛错，零 skip）：
 *   - scene：initTestEnv(roam) 失败或 locId 非 roam（源码 miami id=roam）
 *   - state：目标建筑 zone 在当前场景不存在；信息卡标题/规模/奖励数与建筑资料不一致（产品失败，不 skip）
 *   - input：ensureInput 失败；地图打不开；目标标记隐藏/遮挡/平移后仍不可点击；点击后信息卡未弹出
 *   - inventory：不消耗（只读 UI，无 GM 物品）
 *
 * 资源预算：无一次性资源（只读地图 UI，不消耗门/容器/掉落/存档槽；不写业务状态；地图偏好/身份在收尾恢复）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、01-map-open.png、02-0366-card.png、03-0367-card.png、04-0368-card.png、05-restored.png
 *
 * 断言顺序：每行动作/读卡后先截图/落盘，全部行动作完成后再统一硬断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：约 45–90 秒（前置 15–35s；地图打开/布局归一 ~8s；3 行点击读卡 ~12s；收尾 ~5s；test.setTimeout 300s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  MAP_BUILDING_ORACLE, REWARD_HEADER_RE, readMapState, openMapPanel, captureMapPrefSnapshot,
  ensureMapLayoutForCard, ensureMarkerClickable, clickBuildingMarker, clearInfoCard,
  restoreMapLayout, closeMapPanel, ensureCivilianForMap, restoreMapIdentity,
} from "../flows/b01-dev-b01-09.mjs";

const CASE_ID = "ROW-175";
const SCENE_ID = "roam";
const CASE_IDS = ["RN-1127-0366", "RN-1127-0367", "RN-1127-0368"];
const NO_LOOT_NOTICE = "无室内可搜刮物资";
const steps = [];
const shots = [];
const summary = { wi: "DEV-B01-09", rows: {}, gm: [], observed: {} };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, name: "RN-1127-0366~0368｜点击建筑弹出信息卡 / 信息卡显示可以找到的内容 / 小型商户信息卡内容正确",
      module: "载具与驾驶体验",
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
const rowFailed = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "failed", kind, reason };
  addStep(testInfo, id, "failed", `前置未满足(${kind}): ${reason}`);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-175｜地图建筑信息卡", () => {
  test("RN-1127-0366~0368｜点击建筑弹出信息卡 / 信息卡显示可以找到的内容 / 小型商户信息卡内容正确", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    saveResult(testInfo);
    const observed = summary.observed;
    let prefSnap = null;
    let layout = null;
    let identitySetup = null;
    const cards = { miami_3: null, grandhotel: null, miami_1: null };
    const markers = { miami_3: null, grandhotel: null, miami_1: null };

    const shot = async (name, label) => {
      const file = testInfo.outputPath(name);
      let size = 0;
      for (let i = 0; i < 2; i += 1) {
        await page.screenshot({ path: file }).catch(() => undefined);
        try { size = fs.statSync(file).size; } catch { size = 0; }
        if (size > 1_000) break;
        await page.waitForTimeout(300);
      }
      shots.push({ name, label, path: file, size });
      if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
      saveResult(testInfo);
      log("shot", name, `${size}B`);
      if (size <= 1_000) throw new Error(`证据截图异常：${name}（${size} 字节）`);
      return size;
    };

    try {
      await test.step("S0 场景与地图前置", async () => {
        const init = await initTestEnv(page, SCENE_ID, { resetStory: false, force: false, ensureOnFoot: true, testInfo, why: "ROW-175" });
        addStep(testInfo, "S0 场景就绪", init.ok ? "passed" : "failed", `场景=${SCENE_ID} 方式=${init.scene?.how ?? "无"} 原因=${init.reason ?? "无"}`);
        if (!init.ok) {
          for (const id of CASE_IDS) rowFailed(testInfo, id, "scene", `initTestEnv(${SCENE_ID}) 失败：${init.reason ?? "unknown"}`);
          throw new Error(`data-precondition: 环境初始化失败（${init.reason ?? "unknown"}）`);
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) {
          for (const id of CASE_IDS) rowFailed(testInfo, id, "input", `输入被阻塞：${ub.reason ?? ub.overlay?.state ?? "unknown"}`);
          throw new Error(`data-precondition: 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
        }
        identitySetup = await ensureCivilianForMap(page);
        if (!identitySetup.ok) {
          for (const id of CASE_IDS) rowFailed(testInfo, id, "input", `玩家身份状态不可读或无法归一：${identitySetup.reason ?? "unknown"}`);
          throw new Error(`data-precondition: 玩家身份状态不可用（${identitySetup.reason ?? "unknown"}）`);
        }
        if (identitySetup.changed) {
          summary.gm.push({ action: "gm.switchIdentity(civilian)", reason: "原身份为 police 时源码清空建筑 rewards", ok: identitySetup.ok, before: identitySetup.before?.identity ?? null, after: identitySetup.after?.identity ?? null });
          addStep(testInfo, "S0 身份归一（GM setup）", "passed", `原身份=${identitySetup.before?.identity ?? "无"} 当前身份=${identitySetup.after?.identity ?? "无"} 收尾恢复为原身份`);
        }
        await shot("00-env.png", "场景与输入就绪");
        const opened = await openMapPanel(page, { testInfo, reason: "ROW-175" });
        addStep(testInfo, "S0 打开地图", opened.ok ? "passed" : "failed", `方式=${opened.via} 面板=${opened.state?.open ?? false} 建筑标记数=${opened.state?.buildingMarkerCount ?? 0}`);
        if (!opened.ok) {
          for (const id of CASE_IDS) rowFailed(testInfo, id, "input", `地图面板无法打开（via=${opened.via}，open=${opened.state?.open ?? false}）`);
          throw new Error(`data-precondition: 地图面板无法打开（via=${opened.via}）`);
        }
        prefSnap = await captureMapPrefSnapshot(page);
        observed.mapPrefBefore = prefSnap;
        layout = await ensureMapLayoutForCard(page);
        observed.layout = { ok: layout.ok, dockToggled: layout.dockToggled, zoomBefore: layout.before?.zoomValue ?? null, zoomAfter: layout.after?.zoomValue ?? null, zoomLog: layout.zoomLog };
        addStep(testInfo, "S0 地图布局归一", layout.ok ? "passed" : "failed",
          `原停靠=${layout.before?.docked ? "半屏" : "全屏"} 原缩放=${layout.before?.zoomValue ?? "无"} 现缩放=${layout.after?.zoomValue ?? "无"} 点击次数=${layout.zoomLog?.length ?? 0}`);
        await shot("01-map-open.png", "地图打开与缩放归一");
      });

      const runRow = async (rowId, zoneId, shotName, shotLabel) => {
        const oracle = MAP_BUILDING_ORACLE[zoneId];
        if (!oracle) {
          rowFailed(testInfo, rowId, "state", `Oracle 缺目标建筑 ${zoneId}`);
          return;
        }
        const markerId = `zone:${zoneId}`;
        const clickable = await ensureMarkerClickable(page, markerId);
        markers[zoneId] = clickable.state ?? null;
        if (!clickable.ok) {
          rowFailed(testInfo, rowId, "input", `建筑标记不可点击（${markerId}：${clickable.reason ?? "unknown"}；已拖拽 ${clickable.pans?.length ?? 0} 次）`);
          return;
        }
        const clicked = await clickBuildingMarker(page, markerId);
        markers[zoneId] = clicked.markerAfter ?? markers[zoneId];
        cards[zoneId] = clicked.card;
        if (!clicked.ok) {
          rowFailed(testInfo, rowId, "input", `点击建筑后信息卡未弹出（${markerId}；via=${clicked.via}；selected=${clicked.state?.selectedMarkerId ?? "无"}）`);
          return;
        }
        await shot(shotName, shotLabel);
        const card = clicked.card;
        summary.rows[rowId] = {
          status: "executed",
          expected: `建筑信息卡：${oracle.title}（${oracle.sizeText}）`,
          actual: {
            zoneId, markerId, via: clicked.via,
            title: card.title, size: card.size,
            descLen: (card.desc || "").length, stats: card.stats, notice: card.notice, trialText: card.trialText,
            rewardsHeader: card.rewardsHeader, rewardAlts: card.rewardAlts, rewardCount: card.rewardCount,
            selectedMarkerId: clicked.state?.selectedMarkerId ?? null,
          },
        };
        addStep(testInfo, rowId, "passed",
          `建筑=${zoneId} 标题=${card.title ?? "无"} 规模=${card.size ?? "无"} 奖励表头=${card.rewardsHeader || "无"} 奖励数=${card.rewardCount} 条目=${(card.rewardAlts ?? []).join("/") || "无"}`);
        saveResult(testInfo);
        await clearInfoCard(page);
      };

      await runRow("RN-1127-0366", "miami_3", "02-0366-card.png", "0366 声浪海滩影音信息卡");
      await runRow("RN-1127-0367", "grandhotel", "03-0367-card.png", "0367 枫丹湾大酒店可以找到内容");
      await runRow("RN-1127-0368", "miami_1", "04-0368-card.png", "0368 海洋晨报咖啡馆信息卡");

      const executed366 = summary.rows["RN-1127-0366"]?.status === "executed";
      const executed367 = summary.rows["RN-1127-0367"]?.status === "executed";
      const executed368 = summary.rows["RN-1127-0368"]?.status === "executed";
      const c366 = cards.miami_3;
      const c367 = cards.grandhotel;
      const c368 = cards.miami_1;

      if (executed366) {
        expect(c366.visible, "点击建筑后信息卡应可见（0366）").toBe(true); // A1
        expect(Boolean(markers.miami_3?.selected), "点击建筑标记后应处于选中态（0366）").toBe(true); // A2
        expect(c366.title, "信息卡应显示建筑名称（声浪海滩影音）").toBe("声浪海滩影音"); // A3
        expect(c366.size, "信息卡应显示建筑规模（中型商户）").toBe("中型商户"); // A4
      }
      if (executed367) {
        expect(c367.visible, "点击有物资建筑后信息卡应可见（0367）").toBe(true); // A5
        expect(c367.title, "信息卡应显示建筑名称（枫丹湾大酒店）").toBe("枫丹湾大酒店"); // A6
        expect(c367.rewardsVisible, "信息卡「可以找到」区域应可见（0367）").toBe(true); // A7
        expect(c367.rewardsHeader, "信息卡应显示「可以找到：」区域标题").toMatch(REWARD_HEADER_RE); // A8
        expect(c367.rewardCount, "枫丹湾大酒店可找到条目数应等于建筑资料映射数（4）").toBe(4); // A9
      }
      if (executed368) {
        expect(c368.visible, "点击小型商户后信息卡应可见（0368）").toBe(true); // A10
        expect(c368.size, "小型商户信息卡规模应显示「小型商户」").toBe("小型商户"); // A11
        expect(c368.title, "信息卡应显示小型商户名称（海洋晨报咖啡馆）").toBe("海洋晨报咖啡馆"); // A12
        const noLoot = String(c368.notice || "").includes(NO_LOOT_NOTICE);
        if (noLoot) {
          expect(c368.notice, "零物资建筑应按源码提示「无室内可搜刮物资」（mapInfoData.ts:191-194）").toBe(NO_LOOT_NOTICE); // A13
          expect(c368.rewardCount, "零物资建筑按源码清空奖励，条目数应为 0（mapInfoData.ts:193）").toBe(0); // A14
        } else {
          expect(c368.rewardsHeader, "小型商户信息卡应显示「可以找到：」区域标题").toMatch(REWARD_HEADER_RE); // A15
          expect(c368.rewardCount, "海洋晨报咖啡馆可找到条目数应等于建筑资料映射数（2）").toBe(2); // A16
        }
      }

      const unmetRows = Object.keys(summary.rows).filter((id) => (summary.rows[id]?.status === "executed" ? false : true));
      if (unmetRows.length > 0) {
        const details = unmetRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "?"}:${summary.rows[id]?.reason ?? "?"}`).join("；");
        throw new Error(`前置未满足：部分行未执行（${details}）`);
      }
      expect(unmetRows, "多行 spec 结束时所有行应已执行").toEqual([]);
    } finally {
      try {
        await clearInfoCard(page).catch(() => undefined);
        if (layout && prefSnap) {
          const restored = await restoreMapLayout(page, layout, prefSnap).catch((e) => ({ ok: false, form: null, zoomValue: null, log: [String(e?.message ?? e).slice(0, 80)] }));
          observed.mapPrefRestore = restored;
          testInfo.annotations.push({ type: "text-check", description: `state-normalize: 地图偏好恢复 ${restored.ok ? "ok" : "部分"}（form=${restored.form ?? "无"} zoom=${restored.zoomValue ?? "无"} wantZoom=${restored.wantZoom ?? "无"}）` });
          addStep(testInfo, "Z 收尾恢复地图偏好", restored.ok ? "passed" : "failed", `停靠=${restored.form ?? "无"} 缩放=${restored.zoomValue ?? "无"} 原缩放=${restored.wantZoom ?? "无"} 动作=${(restored.log ?? []).join("/") || "无"}`);
        }
        const mapClosed = await closeMapPanel(page).catch(() => false);
        observed.mapClosed = mapClosed;
        if (identitySetup?.changed) {
          const restoredId = await restoreMapIdentity(page, identitySetup.before?.identity).catch((e) => ({ ok: false, identity: null, reason: String(e?.message ?? e).slice(0, 80) }));
          summary.gm.push({ action: "restoreIdentity", ok: restoredId.ok, target: identitySetup.before?.identity ?? null, after: restoredId.identity ?? null });
          testInfo.annotations.push({ type: "text-check", description: `state-normalize: 恢复身份 ${identitySetup.before?.identity ?? "?"} ${restoredId.ok ? "ok" : "失败"}` });
        }
        await shot("05-restored.png", "收尾恢复状态").catch(() => undefined);
      } catch { /* cleanup best-effort */ }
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
