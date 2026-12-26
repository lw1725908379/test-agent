/**
 * ROW-176 RN-1127-0369~0371｜中型商户信息卡内容正确 / 大型商户信息卡内容正确 / 建筑物信息卡内容正确
 * 一句话目的：在 M 地图依次点击中型商户（声浪海滩影音）、大型商户（九号霓虹夜总会）、普通建筑物（老椰林海螺木屋）建筑标记，验证信息卡规模分别为「中型商户 / 大型商户 / 建筑物」，名称与「可以找到：」奖励条目数与 MAP_BUILDINGS 建筑资料一致。步骤链：S0 场景+地图前置 → 地图布局归一 → 行1 0369 中型 → 行2 0370 大型 → 行3 0371 建筑物 → 统一断言 → Z 收尾恢复。WI DEV-B01-10 batch=B01。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次前置：initTestEnv(roam) → closeIntro → ensureInput → identity 非 police（必要时 GM 切 civilian 并 finally 恢复）→ M 打开地图；
 *   - 只读 UI：同一张地图依次点击三个目标建筑（不消耗资源）；每行独立 data-precondition：目标标记不可点击/卡未弹出仅跳过该行，不中断后续行；
 *   - 目标定位：`button.rn-pc-cm-marker[data-bldg="1"][data-marker-id="zone:<id>"]`；打开后按需切全屏并缩放滑杆值归一到 norm 0.28–0.42（miami_27 距出生点约 471m，需放大视野范围；level-1 建筑需 norm≥0.2），不可见时真实鼠标拖拽平移兜底（≤4 次）；能力复用 flows b01-dev-b01-09 + b01-dev-b01-10；
 *   - 等待产品状态驱动：地图打开建筑标记数（≤7s）；点击后 selectedMarkerId===zoneId && card.visible && title 非空（≤4.5s）；缩放点按钮后轮询滑杆值变化；固定 250ms 仅动画防抖；
 *   - 硬断言只读产品 UI/状态：信息卡可见、标题文本、规模文本（中型商户/大型商户/建筑物）、奖励区表头与条目数按产品当前物资状态核对（mapInfoData.ts:188-195：totalLoot=0 时提示「无室内可搜刮物资」且 rewards 清空，静态 mapRewardItems 仅作有物资时的 Oracle）；描述/统计/notice/临时投放只记 info；
 *   - 收尾：关闭信息卡（真实关闭按钮）→ 恢复缩放/停靠偏好并回写 `localStorage["robrun.mapObjectives.v1"]` 快照 → 关闭地图 → 恢复身份（若 setup）→ 截图 `05-restored.png`。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(roam,{force:false,ensureOnFoot:true})；closeIntro；ensureInput；ensureCivilianForMap
 *      动作：按 M（guard.act aliveProbe:false）打开地图 → 快照偏好 → 必要时切全屏 + 缩放归一（记录点击序列）
 *      断言：地图面板/建筑标记可见（失败 → 记 failed 步骤并抛错，零 skip）
 *      证据：00-env.png、01-map-open.png
 *      结果：地图打开且三目标可点击范围就绪
 *   A 组 RN-1127-0369 中型商户信息卡内容正确
 *      前置：目标 zone:miami_3（声浪海滩影音，infoRoot ElectronicsStore → city_electronics_store_west medium，rewards 2）
 *      动作：ensureMarkerClickable → 点击标记 → 轮询信息卡可见/选中/标题非空 → 读卡 → 截图 → 关闭信息卡
 *      断言：① 信息卡可见 ② title===声浪海滩影音 ③ size===中型商户 ④ rewardsHeader/rewardCount 与室内物资状态一致（无室内物资时表头为空、rewardCount===0；否则为「可以找到：」/2）
 *      证据：02-0369-medium.png
 *      结果：行记 executed
 *   B 组 RN-1127-0370 大型商户信息卡内容正确
 *      前置：目标 zone:miami_19（九号霓虹夜总会，infoRoot StripClub_01 → city_strip_club large，rewards 2）
 *      动作：同上点击/读卡/截图/关卡
 *      断言：① 信息卡可见 ② title===九号霓虹夜总会 ③ size===大型商户 ④ rewardsHeader/rewardCount 与室内物资状态一致（无室内物资时表头为空、rewardCount===0；否则为「可以找到：」/2）
 *      证据：03-0370-large.png
 *      结果：行记 executed
 *   C 组 RN-1127-0371 建筑物信息卡内容正确
 *      前置：目标 zone:miami_27（老椰林海螺木屋，infoRoot Cottage_05 → city_house_6 building，rewards 2；距出生点约 471m，缩放归一+拖拽兜底）
 *      动作：同上点击/读卡/截图/关卡
 *      断言：① 信息卡可见 ② title===老椰林海螺木屋 ③ size===建筑物 ④ rewardsHeader/rewardCount 与室内物资状态一致（无室内物资时表头为空、rewardCount===0；否则为「可以找到：」/2）
 *      证据：04-0371-building.png
 *      结果：行记 executed
 *   Z 收尾
 *      动作：clearInfoCard；restoreMapLayout；closeMapPanel；restoreMapIdentity（若 setup）；截 05-restored.png；attach steps + result.json
 *      断言：截图完整性（assert.json 列出的截图存在且 >1KB）；末尾 unmetRows：全部 executed 时 ===[]，有行未执行时硬断言失败（零 skip）
 *
 * 前置 / 失败归因条件（全部 前置未满足；行级不中断链；整链前置失败直接抛错，零 skip）：
 *   - scene：initTestEnv(roam) 失败或 locId 非 roam（源码 miami id=roam）
 *   - state：Oracle 缺目标建筑或场景 zone 不存在（state：建筑资料前置）
 *   - input：ensureInput 失败；地图打不开；目标标记隐藏/遮挡/平移后仍不可点击；点击后信息卡未弹出
 *   - inventory：不消耗（只读 UI，无 GM 物品）
 *
 * 资源预算：无一次性资源（只读地图 UI，不消耗门/容器/掉落/存档槽；不写业务状态；地图偏好/身份在收尾恢复）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、01-map-open.png、02-0369-medium.png、03-0370-large.png、04-0371-building.png、05-restored.png
 *
 * 断言顺序：每行动作/读卡后先截图/落盘，全部行动作完成后再统一硬断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：约 50–100 秒（前置 15–35s；地图打开/布局归一 ~8s；三行点击读卡 ~15s；收尾 ~5s；test.setTimeout 300s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  REWARD_HEADER_RE, openMapPanel, captureMapPrefSnapshot, ensureMapLayoutForCard, clearInfoCard,
  restoreMapLayout, closeMapPanel, ensureCivilianForMap, restoreMapIdentity,
} from "../flows/b01-dev-b01-09.mjs";
import { SIZE_CARD_CASES, openSizeBuildingCard, cardOracleMismatches } from "../flows/b01-dev-b01-10.mjs";

const CASE_ID = "ROW-176";
const SCENE_ID = "roam";
const CASE_IDS = ["RN-1127-0369", "RN-1127-0370", "RN-1127-0371"];
const steps = [];
const shots = [];
const summary = { wi: "DEV-B01-10", rows: {}, gm: [], observed: {} };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, name: "RN-1127-0369~0371｜中型商户信息卡内容正确 / 大型商户信息卡内容正确 / 建筑物信息卡内容正确",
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

test.describe("ROW-176｜地图建筑信息卡", () => {
  test("RN-1127-0369~0371｜中型商户信息卡内容正确 / 大型商户信息卡内容正确 / 建筑物信息卡内容正确", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    saveResult(testInfo);
    const observed = summary.observed;
    let prefSnap = null;
    let layout = null;
    let identitySetup = null;
    const cards = {};
    const markers = {};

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
        const init = await initTestEnv(page, SCENE_ID, { resetStory: false, force: false, ensureOnFoot: true, testInfo, why: "ROW-176" });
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
        const opened = await openMapPanel(page, { testInfo, reason: "ROW-176" });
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

      const runRow = async (spec) => {
        const res = await openSizeBuildingCard(page, spec.zoneId);
        markers[spec.zoneId] = res.marker ?? null;
        if (!res.ok) {
          rowFailed(testInfo, spec.rowId, res.kind ?? "input", res.reason ?? "unknown");
          return;
        }
        cards[spec.zoneId] = res.card;
        const mismatch = cardOracleMismatches(res.card, res.oracle);
        await shot(spec.shotName, spec.shotLabel);
        summary.rows[spec.rowId] = {
          status: "executed",
          expected: `${spec.bucket}：${res.oracle.title}（${res.oracle.sizeText}），可找到 ${res.oracle.rewardCount} 条`,
          actual: {
            zoneId: spec.zoneId, via: res.via,
            title: res.card.title, size: res.card.size,
            descLen: (res.card.desc || "").length, stats: res.card.stats, notice: res.card.notice, trialText: res.card.trialText,
            rewardsHeader: res.card.rewardsHeader, rewardAlts: res.card.rewardAlts, rewardCount: res.card.rewardCount,
            oracleMismatches: mismatch,
          },
        };
        addStep(testInfo, spec.rowId, mismatch.length === 0 ? "passed" : "failed",
          `分桶=${spec.bucket} 建筑=${spec.zoneId} 标题=${res.card.title ?? "无"} 规模=${res.card.size ?? "无"} 奖励表头=${res.card.rewardsHeader || "无"} 奖励数=${res.card.rewardCount} 条目=${(res.card.rewardAlts ?? []).join("/") || "无"} 资料差异数=${mismatch.length}`);
        saveResult(testInfo);
        await clearInfoCard(page);
      };

      for (const item of SIZE_CARD_CASES) await runRow(item);

      const executed369 = summary.rows["RN-1127-0369"]?.status === "executed";
      const executed370 = summary.rows["RN-1127-0370"]?.status === "executed";
      const executed371 = summary.rows["RN-1127-0371"]?.status === "executed";
      const c369 = cards.miami_3;
      const c370 = cards.miami_19;
      const c371 = cards.miami_27;

      if (executed369) {
        expect(c369.visible, "点击中型商户后信息卡应可见（0369）").toBe(true); // A1
        expect(c369.title, "中型商户信息卡应显示建筑名称（声浪海滩影音）").toBe("声浪海滩影音"); // A2
        expect(c369.size, "中型商户信息卡规模应显示「中型商户」").toBe("中型商户"); // A3
        const noLoot369 = /无室内可搜刮物资/.test(String(c369.notice ?? ""));
        expect(c369.rewardsHeader, "奖励区表头应按室内物资状态显示（无室内物资时为空）").toMatch(noLoot369 ? /^$/ : REWARD_HEADER_RE); // A4
        expect(c369.rewardCount, "奖励条目数应等于建筑资料映射数（无室内物资时按源码为 0）").toBe(noLoot369 ? 0 : 2); // A5
      }
      if (executed370) {
        expect(c370.visible, "点击大型商户后信息卡应可见（0370）").toBe(true); // A6
        expect(c370.title, "大型商户信息卡应显示建筑名称（九号霓虹夜总会）").toBe("九号霓虹夜总会"); // A7
        expect(c370.size, "大型商户信息卡规模应显示「大型商户」").toBe("大型商户"); // A8
        const noLoot370 = /无室内可搜刮物资/.test(String(c370.notice ?? ""));
        expect(c370.rewardsHeader, "奖励区表头应按室内物资状态显示（无室内物资时为空）").toMatch(noLoot370 ? /^$/ : REWARD_HEADER_RE); // A9
        expect(c370.rewardCount, "奖励条目数应等于建筑资料映射数（无室内物资时按源码为 0）").toBe(noLoot370 ? 0 : 2); // A10
      }
      if (executed371) {
        expect(c371.visible, "点击建筑物后信息卡应可见（0371）").toBe(true); // A11
        expect(c371.title, "建筑物信息卡应显示建筑名称（老椰林海螺木屋）").toBe("老椰林海螺木屋"); // A12
        expect(c371.size, "建筑物信息卡规模应显示「建筑物」").toBe("建筑物"); // A13
        const noLoot371 = /无室内可搜刮物资/.test(String(c371.notice ?? ""));
        expect(c371.rewardsHeader, "奖励区表头应按室内物资状态显示（无室内物资时为空）").toMatch(noLoot371 ? /^$/ : REWARD_HEADER_RE); // A14
        expect(c371.rewardCount, "奖励条目数应等于建筑资料映射数（无室内物资时按源码为 0）").toBe(noLoot371 ? 0 : 2); // A15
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
