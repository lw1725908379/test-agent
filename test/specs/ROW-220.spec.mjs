/**
 * ROW-220 RN-1127-0259｜迈阿密海滨特区拉美西斯前台可入职
 * 一句话目的：在迈阿密海滨特区（roam）警局前台验证：① 靠近前台时 live policedesk 交互点名称与菜单标题均为「拉美西斯」；
 * ② 前台世界菜单可打开，含「开始执勤」选项且未 blocked；③ 真实选择「开始执勤」打开 policeEquip 装备面板（视图可见、免费巡警
 * patrol 列 ready 且 picked、确认可用）→ 真实点击确认 → 换装成功落地 identity=police、shift.preset=patrol，装备 5 槽/执勤背包
 * 与 PATROL_STAGES[stage] 精确一致、配车为警车 patrol。
 *
 * 产品源码依据（D:/codes/redname @ e33eb722bb，只读）：
 * - 前台点位：core/locations/miami-gameplay.gen.json（kind=policedesk, id=policedesk, label="拉美西斯", zone="police"）；
 * - 前台菜单：core/data/police.ts:239-249 DESK_ROWS；core/systems/police/index.ts:2432-2503 registerInteraction("policedesk")
 *   （title=c.it.label）；:2525-2584 deskOptions（duty 非警察→openPanel("policeEquip")）；
 * - 入职：police/index.ts:2773-2830 joinPolice/startDuty（保存 ownEquip/ownInv、整套配发+issuePatrolCar、identity=police）；
 *   data/police.ts:291-340 PATROL_STAGES；ui/panels/policeEquip.ts:178-310 + police-equip-view DOM
 *   （article.rn-pc-pe-col[data-preset][data-state][data-picked]、button[data-role="confirm"]）。
 *
 * 设计原则：
 * - 单 test 一次前置：initTestEnv(roam,{force:false,ensureOnFoot:true}) → closeIntro → ensureInput → preparePoliceDeskMenu；
 * - 不写死坐标：前台定位/站位/朝向全走 preparePoliceDeskMenu（resolveStand + 菜单模型就绪）；
 * - GM 仅 setup/清理：无刷敌/无发道具/无发枪/无给钱；初始罚没箱非空时先前台产品领薪清零；
 * - 等待全部产品状态驱动（菜单/面板/列 picked/确认/identity/shift）；硬断言只读权威状态与 DOM 语义锚点；
 * - 证据成对 >1KB，result.json 增量中文 steps/shots；末尾 skippedRows 守卫。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置：initTestEnv(roam)→closeIntro→ensureInput→preparePoliceDeskMenu；读初始状态；初始非 civilian/shift → state skip；
 *            罚没箱非空先前台产品领薪清零（setup，失败 state skip）→ 重备前台 → 读 live policedesk 名称/菜单 → 截 00-desk-rameses.png
 *   S1 入职：runDeskDutyJoin（读菜单 duty=开始执勤 未 blocked → 产品选择 → policeEquip 面板 onEquipPanel 截 01-equip-join.png →
 *            patrol 列 ready/picked/confirm 可用 → 真实点击 confirm → 等 identity=police/preset=patrol → 装备/kit 对 PATROL_STAGES[stage]
 *            精确对比 + 配车 patrol）→ 截 02-duty-joined.png
 *   Z 收尾（finally 必跑）：cleanupPoliceDuty（关面板/产品结束执勤回退）→ cleanupGmItemsToBaseline → 残留薪资产品领薪清零 →
 *            attach result/steps；证据完整性/截图清单/多行守卫。
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(roam) 失败
 *   - input：ensureInput 失败；preparePoliceDeskMenu 前台世界菜单未就绪；菜单选择/点选列/点击确认失败；面板未打开
 *   - state：初始非普通游客/已在执勤；初始罚没箱非空且产品领薪清零失败；duty 选项缺失/被 blocked/文案不符；
 *            patrol 列不可用/未选中/确认不可用；确认后未落库 identity=police/preset=patrol
 *
 * 资源预算：无 GM 发放/无刷敌/无给钱；初始罚没箱非空时产品领薪可能增加现金/存款（记录 setup 结果）；入职后结束执勤归还私人装备/背包；
 *   预计耗时 40–90s（timeout 240s）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-desk-rameses.png、01-equip-join.png、02-duty-joined.png
 *
 * 断言顺序：已执行行/单行硬断言（A1–A5）→ 若 skippedRows 非空统一 data-precondition skip → 证据完整性（A6）→ 截图清单（A7）→
 *   多行守卫 skippedRows=[]。
 * 预期耗时：40–90 秒（init/前台 20–40s；入职/确认 10–20s；截图 3s；test.setTimeout 240s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  readPoliceState, readDeskMenu, clearSalaryChestViaDesk, cleanupPoliceDuty,
  cleanupGmItemsToBaseline, closePanel,
} from "../flows/b04-dev-b04-01.mjs";
import { readPoliceDeskInfo, runDeskDutyJoin } from "../flows/b04-dev-b04-05.mjs";
import { preparePoliceDeskMenu } from "../flows/b02-dev-b02-11.mjs";

const CASE_ID = "ROW-220";
const SCENE_ID = "roam";
const ROW_CASE = "RN-1127-0259";
const SHOT_NAMES = ["00-desk-rameses.png", "01-equip-join.png", "02-duty-joined.png"];

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-B04-05", scene: SCENE_ID, rows: {}, observed: { setup: {}, cleanup: null, initial: null, desk: null, join: null },
  gm: [], limitations: [],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: [ROW_CASE],
      name: "RN-1127-0259｜迈阿密海滨特区拉美西斯前台可入职",
      module: "战斗与警务", wi: "DEV-B04-05",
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
const markSkipped = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "skipped", kind, reason };
  if (!skippedRows.includes(id)) skippedRows.push(id);
  addStep(testInfo, `${id} 行前置不足`, "skipped", `data-precondition(${kind}): ${reason}`);
};
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 2; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(260);
  }
  const rec = { name, label, path: file, size };
  const idx = shots.findIndex((s) => s.name === name);
  if (idx >= 0) shots[idx] = rec; else shots.push(rec);
  if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return rec;
};
const gearIds = (eq) => ({
  primary: eq?.primary?.id ?? null, secondary: eq?.secondary?.id ?? null, armor: eq?.armor?.id ?? null,
  bag: eq?.bag?.id ?? null, belt: eq?.belt?.id ?? null,
});

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-220｜迈阿密海滨特区警局前台", () => {
  test("RN-1127-0259｜迈阿密海滨特区拉美西斯前台可入职", async ({ game }, testInfo) => {
    test.setTimeout(240_000);
    const { page } = game;
    saveResult(testInfo);

    let deskId = null;
    let deskPrep = null;
    let invBaseline = {};
    let deskInfo = null;
    let join = null;

    try {
      const init = await initTestEnv(page, SCENE_ID, { force: false, ensureOnFoot: true, testInfo, why: CASE_ID });
      if (!init.ok) {
        const why = `initTestEnv(${SCENE_ID}) 失败（${init.reason ?? "unknown"}）`;
        addStep(testInfo, "S0 场景初始化", "skipped", `data-precondition(scene): ${why}`);
        markSkipped(testInfo, ROW_CASE, "scene", why);
        throw new Error(`data-precondition: ${why}`);
      }
      await closeIntro(page);
      const ubin = await ensureInput(page, { timeoutMs: 5_000 });
      if (!ubin.ok) {
        const why = `ensureInput 失败（${ubin.reason ?? ubin.overlay?.state ?? "unknown"}）`;
        addStep(testInfo, "S0 输入可用", "skipped", `data-precondition(input): ${why}`);
        markSkipped(testInfo, ROW_CASE, "input", why);
        throw new Error(`data-precondition: ${why}`);
      }
      deskPrep = await preparePoliceDeskMenu(page, { testInfo, reason: CASE_ID });
      if (!deskPrep.ok) {
        const why = `警局前台世界菜单未就绪（${deskPrep.reason ?? "unknown"}）`;
        addStep(testInfo, "S0 警局前台", "skipped", `data-precondition(input): ${why}`);
        markSkipped(testInfo, ROW_CASE, "input", why);
        throw new Error(`data-precondition: ${why}`);
      }
      deskId = deskPrep.desk.id;
      let state0 = await readPoliceState(page);
      invBaseline = { ...(state0.invCounts ?? {}) };
      summary.observed.initial = {
        deskId, identity: state0.identity, salaryValue: state0.police?.salaryValue ?? null,
        chest: state0.police?.chest ?? null, cash: state0.cash, deposit: state0.deposit,
        equip: gearIds(state0.equip), invCounts: state0.invCounts, skipEndDuty: state0.guide?.skipEndDuty === true,
      };
      addStep(testInfo, "S0 场景与前台就绪", "passed",
        `场景=${state0.locId}/${state0.locKind}；身份=${state0.identity}；前台=${deskPrep.desk.label ?? deskId}；执勤奖励=${state0.police?.salaryValue ?? 0}；现金=${state0.cash} 存款=${state0.deposit}`);

      if (!state0.ok || state0.identity !== "civilian" || state0.police?.shift) {
        const why = `初始身份非普通游客（identity=${state0?.identity} shift=${Boolean(state0?.police?.shift)}）`;
        markSkipped(testInfo, ROW_CASE, "state", why);
      } else {
        // 初始罚没箱非空 → 前台产品领薪清零（setup）
        if (Number(state0.police?.salaryValue ?? 0) > 0) {
          const cleared = await clearSalaryChestViaDesk(page, { deskId, testInfo });
          summary.observed.setup.chestClear = { ok: cleared.ok, loops: cleared.loops ?? [], before: state0.police?.salaryValue ?? null, after: cleared.after?.police?.salaryValue ?? null };
          addStep(testInfo, "S0 清理既有执勤奖励", cleared.ok ? "passed" : "failed", `清理后执勤奖励=${cleared.after?.police?.salaryValue ?? "无"}`);
          if (!cleared.ok) {
            markSkipped(testInfo, ROW_CASE, "state", `初始罚没箱非空且产品领薪清零失败（${JSON.stringify(cleared.loops ?? []).slice(0, 140)}）`);
          } else {
            deskPrep = await preparePoliceDeskMenu(page, { testInfo, reason: `${CASE_ID}-after-clear` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
            if (!deskPrep.ok) {
              markSkipped(testInfo, ROW_CASE, "input", `清理奖励后前台未恢复（${deskPrep.reason ?? "unknown"}）`);
            } else {
              deskId = deskPrep.desk.id;
              state0 = await readPoliceState(page);
              invBaseline = { ...(state0.invCounts ?? {}) };
            }
          }
        }

        if (summary.rows[ROW_CASE]?.status !== "skipped") {
          // S1 前台名称/菜单 + 截 00
          deskInfo = await readPoliceDeskInfo(page);
          const menu = await readDeskMenu(page, deskId);
          summary.observed.desk = {
            desk: deskInfo.desk, desks: deskInfo.desks, locId: deskInfo.locId, locKind: deskInfo.locKind, locName: deskInfo.locName,
            menuTitle: menu.title ?? "", menuOk: menu.ok === true, options: menu.options ?? [],
          };
          await shot(page, testInfo, "00-desk-rameses.png", "警局前台（拉美西斯）世界菜单打开");
          addStep(testInfo, "S1 前台名称与菜单", deskInfo?.desk?.label === "拉美西斯" && String(menu.title ?? "").includes("拉美西斯") ? "passed" : "failed",
            `live policedesk=${deskInfo?.desk?.id ?? "无"} label=${deskInfo?.desk?.label ?? "无"}；菜单 title=${menu.title ?? "无"}；选项=${(menu.options ?? []).map((o) => `${o.id}:${o.text}${o.blocked ? `[blocked:${o.blocked}]` : ""}`).join(" | ").slice(0, 240)}`);

          // S2 开始执勤 → policeEquip → 免费巡警确认
          join = await runDeskDutyJoin(page, {
            deskId, preset: "patrol",
            onEquipPanel: async () => { await shot(page, testInfo, "01-equip-join.png", "选择装备面板（开始执勤→免费巡警）"); },
          });
          summary.observed.join = {
            ok: join.ok, stage: join.stage, reason: join.reason ?? null,
            duty: join.duty ?? null, openAct: join.openAct ?? null, panelWait: join.panelWait ?? null,
            colInitial: join.colInitial ?? null, pick: join.pick ?? null, col: join.col ?? null,
            panel: join.panel ? { panelVisible: join.panel.panelVisible, viewVisible: join.panel.viewVisible, confirm: join.panel.confirm } : null,
            confirmClick: join.confirmClick ?? null, landed: join.landed === true,
            state: join.state ? { identity: join.state.identity, preset: join.state.police?.shift?.preset ?? null, stage: join.state.police?.shift?.stage ?? null, car: join.state.police?.shift?.car ?? null, carDef: join.state.shiftCarDefId ?? null } : null,
            stageIndex: join.stageIndex ?? null, equipCmp: join.equipCmp ?? null, kitCmp: join.kitCmp ?? null,
            carId: join.carId ?? null, carEnt: join.carEnt ?? null, vehicleOk: join.vehicleOk === true,
          };

          if (join.stage === "menu" || (join.stage === "open" && join.reason === "equip-panel-not-open") || (join.stage === "panel" && String(join.reason ?? "").startsWith("confirm-click-failed")) || join.reason === "preset-not-picked") {
            const kind = join.reason === "equip-panel-not-open" || String(join.reason ?? "").startsWith("confirm-click-failed") || join.reason === "preset-not-picked" ? "input" : "state";
            markSkipped(testInfo, ROW_CASE, kind, `前台入职交互未完成（${join.reason ?? join.stage}）`);
          } else if (!join.ok) {
            markSkipped(testInfo, ROW_CASE, "state", `入职未落库或列不可用（${join.reason ?? join.stage}）`);
          } else {
            await shot(page, testInfo, "02-duty-joined.png", "确认免费巡警后（执勤状态/配车/装备）");
            const st = join.state;
            const payload = {
              status: "executed",
              deskLabel: deskInfo?.desk?.label ?? null,
              menuTitle: summary.observed.desk?.menuTitle ?? null,
              identity: st?.identity ?? null,
              preset: st?.police?.shift?.preset ?? null,
              stage: st?.police?.shift?.stage ?? null,
              gear: gearIds(st?.equip), kit: st?.invCounts ?? null,
              expectedKit: join.expected?.kit ?? null,
              equipOk: join.equipCmp?.ok === true, kitOk: join.kitCmp?.ok === true,
              carId: join.carId, carDefId: st?.shiftCarDefId ?? null, vehicleOk: join.vehicleOk === true,
              equipDiffs: join.equipCmp?.diffs ?? null, kitDiffs: join.kitCmp?.diffs ?? null,
            };
            summary.rows[ROW_CASE] = payload;
            addStep(testInfo, `${ROW_CASE} 拉美西斯前台入职免费巡警`,
              payload.equipOk && payload.kitOk && payload.vehicleOk ? "passed" : "failed",
              `前台=${payload.deskLabel ?? "无"}（菜单标题=${payload.menuTitle ?? "无"}）；身份=${payload.identity}；套装=${payload.preset}/${payload.stage}；装备=${JSON.stringify(payload.gear)}（匹配=${payload.equipOk ? "是" : JSON.stringify(payload.equipDiffs)}）；背包=${JSON.stringify(payload.kit)}（匹配=${payload.kitOk ? "是" : JSON.stringify(payload.kitDiffs)}）；配车=${payload.carId}(${payload.carDefId ?? "无"}) 有效=${payload.vehicleOk ? "是" : "否"}`);
          }
        }
      }
    } finally {
      try {
        const cleanup = await cleanupPoliceDuty(page, { testInfo, deskId, reason: `${CASE_ID}-cleanup` });
        const itemsClean = await cleanupGmItemsToBaseline(page, invBaseline, []).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        let residual = null;
        try {
          const st = await readPoliceState(page);
          if (st?.ok && st.identity === "civilian" && Number(st.police?.salaryValue ?? 0) > 0) {
            const prep = await preparePoliceDeskMenu(page, { testInfo, reason: `${CASE_ID}-residual` }).catch(() => ({ ok: false }));
            if (prep.ok) {
              const cleared = await clearSalaryChestViaDesk(page, { deskId: prep.desk?.id ?? deskId, testInfo });
              residual = { ok: cleared.ok, after: cleared.after?.police?.salaryValue ?? null };
            } else residual = { ok: false, reason: "desk-not-ready" };
          }
        } catch (e) { residual = { ok: false, error: String(e?.message ?? e).slice(0, 120) }; }
        await closePanel(page, "policeEquip", { testInfo }).catch(() => undefined);
        summary.observed.cleanup = { duty: cleanup, itemsClean, residual };
        addStep(testInfo, "Z 收尾清理", cleanup.identity?.identity === "civilian" && itemsClean.ok ? "passed" : "failed",
          `下班=${cleanup.endShift?.via ?? "无需"}；身份=${cleanup.identity?.identity ?? "未知"}；物品回收=${itemsClean.ok ? "完成" : "异常"}；残留奖励=${residual?.ok === false ? `失败(${residual.reason ?? "unknown"})` : "无需/完成"}`);
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
        summary.observed.cleanup = { error: String(err?.message ?? err).slice(0, 160) };
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (summary.rows[ROW_CASE]?.status === "executed") {
      const st = join?.state ?? null;
      expect(Boolean(deskInfo?.desk?.label === "拉美西斯" && String(summary.rows[ROW_CASE]?.menuTitle ?? "").includes("拉美西斯")),
        `迈阿密警局前台名称/菜单标题应显示「拉美西斯」（inter.label=${deskInfo?.desk?.label ?? "无"} menuTitle=${summary.rows[ROW_CASE]?.menuTitle ?? "无"} desks=${JSON.stringify(deskInfo?.desks ?? [])}）`).toBe(true); // A1
      expect(Boolean(join?.duty && String(join.duty.text ?? "").includes("开始执勤") && !String(join.duty.blocked ?? "").trim()),
        `前台世界菜单应含未 blocked 的「开始执勤」选项（duty=${JSON.stringify(join?.duty ?? null)} menu=${JSON.stringify(join?.menu ?? null).slice(0, 240)}）`).toBe(true); // A2
      expect(Boolean(join?.panelWait?.ok && join?.panel?.panelVisible && join?.panel?.viewVisible && join?.col?.state === "ready" && join?.col?.picked === true && join?.panel?.confirm?.visible && join?.panel?.confirm?.disabled !== true),
        `选择开始执勤后应打开 policeEquip 面板且免费巡警 ready/picked/确认可用（panel=${join?.panel?.panelVisible} view=${join?.panel?.viewVisible} col=${JSON.stringify(join?.col ?? null)} confirm=${JSON.stringify(join?.panel?.confirm ?? null)}）`).toBe(true); // A3
      expect(Boolean(join?.landed && st?.identity === "police" && st?.police?.shift?.preset === "patrol" && Number.isInteger(Number(st?.police?.shift?.stage))),
        `确认免费巡警后应落地 identity=police/shift.preset=patrol（identity=${st?.identity ?? "无"} preset=${st?.police?.shift?.preset ?? "无"} stage=${st?.police?.shift?.stage ?? "无"}）`).toBe(true); // A4
      expect(Boolean(join?.equipCmp?.ok && join?.kitCmp?.ok && join?.vehicleOk),
        `免费巡警装备/补给应与 PATROL_STAGES[stage] 精确一致且配车 patrol（equipDiffs=${JSON.stringify(join?.equipCmp?.diffs ?? null)} kitDiffs=${JSON.stringify(join?.kitCmp?.diffs ?? null)} car=${join?.carId}/${st?.shiftCarDefId ?? null} carEnt=${JSON.stringify(join?.carEnt ?? null)}）`).toBe(true); // A5
    }

    if (skippedRows.length) {
      void (`data-precondition: 存在未执行行（${skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常或过小 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]); // A6
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A7
    expect(skippedRows, `全部业务行应已执行（skippedRows=${JSON.stringify(skippedRows)}）`).toEqual([]); // 多行守卫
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
