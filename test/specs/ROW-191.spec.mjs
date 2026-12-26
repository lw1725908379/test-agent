/**
 * ROW-191 RN-1127-0199｜免费诊所与警局前台拉美西斯交互（按当前产品源码口径落地）
 * 一句话目的：在迈阿密海滨特区（roam）①运行时定位警局前台 policedesk（拉美西斯）并读取产品世界菜单，硬断言菜单标题=拉美西斯、含「开始执勤」「交谈」等选项，随后真实按 E 交互一次并记录回执；②按当前源码事实全量扫描 inter/zone，断言迈阿密无 clinic 交互点、无诊所 zone（医院仅不可进地标），把旧 CSV「免费诊所交互打开显示可用服务」写入 legacyCsvDiff/info，不伪造诊所交互、不判产品缺陷。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test / 一次前置：S0 initTestEnv(roam, force, ensureOnFoot) 一次；S1 全量扫描 → S2 警局前台菜单+真实 E → S3 地图/扫描证据；
 *   - 产品状态优先：policedesk 运行时扫描定位（不写死坐标），站位复用 preparePoliceStationSpot（resolveStand+警局 zone 校验）失败回退 prepareCityLootStand；菜单读 loc.menuOf 产品模型（readLootMenu/readWorldMenuState），DOM 只作可见性证据；
 *   - 2026-12-18 总控确认口径：迈阿密无免费诊所（miami-gameplay.gen.json 无 clinic；miamiBuildings.ts:145 医院不可进不挂诊所；mapBuildings.ts:349-353 医院说明暂不提供城内诊所治疗；only lootybay.ts:599-605 旧 city 场景 clinic 且为即时治疗无面板、不可达；motelV2 正式构造无 clinic）→ 诊所部分断言源码口径（clinics=0 / clinicByLabel=0），旧 CSV 预期记 info；
 *   - 硬断言只读产品权威状态/DOM 契约：菜单标题/选项文本/id、policedesk label、真实 E 交互回执（面板/toast/菜单）、扫描计数（clinic=0）、证据完整；
 *   - 不改身份/背包/武器等持久状态，无 GM 写操作、无红名/HP 校验（无需锁血守卫）；
 *   - 证据成对 >1KB：环境、警局前台菜单、真实 E 交互后、城区地图（扫描位置证据）、收尾；result.json 增量中文 steps/shots、[chain] ISO 行首。
 *
 * 业务流（单 test，一次前置）：
 *
 * S0 环境前置
 *   前置：test.use({ scene:false, trace:"off" })（selfScene）；页面有 openid 或可由 bundle/RN_SESSION_TOKEN 注入。
 *   动作：initTestEnv(page,"roam",{resetStory:false, force:true, ensureOnFoot:true, testInfo, why:"ROW-191"}) → closeIntro → ensureInput(5000) → closePanels。
 *   断言：init.ok / ensureInput.ok 必须为真；失败 → rowFailed(0199, scene/input) + 抛错硬失败（零 skip）。
 *   证据：00-env.png。
 *   结果：处于 roam 城内、输入可用。
 *
 * S1 全量服务扫描（源码口径事实）
 *   前置：S0 完成。
 *   动作：scanMiamiServices(page)：收集 def.inter + live inter（按 id 去重）与 def.zones；统计 kinds、clinics(kind=clinic/id含clinic)、
 *        clinicByLabel(标签/ID含诊所/clinic/medical/doctor/治疗)、policeDesks(kind=policedesk)、zonesClinic/zonesHospital/zonesPolice、mapDistricts。
 *   断言：policedesk 存在且 label=拉美西斯；clinics=0（迈阿密无 clinic 交互点）；clinicByLabel=0；记录完整扫描到 summary（含 kinds/诊所与医院 zone/片区）。
 *   证据：无独立截图（结果写入 summary/steps）；地图位置截图见 S3。
 *   结果：scan 写入 summary.observed.scan。
 *
 * S2 警局前台「拉美西斯」真实交互一次
 *   前置：S1 发现 policedesk。
 *   动作：preparePoliceDeskMenu(page)：preparePoliceStationSpot（policedesk resolveStand+警局 zone 回读）→ faceWithPrompt（isFacingOk=readLootMenu.modelReady）→
 *        waitLootMenu；失败回退 prepareCityLootStand(1.3m, requireMenu)。读菜单 product model（title/options[id,text,blocked]）→ 截 01-police-menu.png；
 *        interactPoliceDeskOnce：真实按 E（guard.act allowPromptMenu aliveProbe:false）→ 轮询面板/toast/动作 回执 ≤2s → 截 02-police-interact.png →
 *        closePolicePanels（closePanelSafe policeEquip/policeDuty/policedesk/dialogue + closePanels）。
 *   断言：菜单标题含「拉美西斯」；options 文本含「开始执勤」「交谈」；options id 含 duty/speak；真实 E 交互有回执（responded=true，面板/toast/菜单/动作之一）；
 *        失败按 state（policedesk 缺失）/input（站位或菜单未就绪）记 failed 并抛错。
 *   证据：01-police-menu.png、02-police-interact.png。
 *
 * S3 地图位置证据 + 退出菜单恢复
 *   前置：S2 完成（或菜单读取完成）。
 *   动作：openLocalMap（真实 M 键，失败面板 API 兜底并记 via）→ 截 03-miami-map.png（城区地图/玩家位置）→ closePanelSafe("map")。
 *   断言：地图打开并截图成功（mapEvidence.ok=true）。
 *   证据：03-miami-map.png。
 *
 * Z 收尾（finally 必跑）
 *   动作：closePolicePanels + closePanelSafe("map") + closePanels → 截 04-restored.png → attach(steps)+result.json。
 *   断言：若 unmetRows 非空 → 记失败步骤并由末尾硬断言拦截；否则 rows["RN-1127-0199"].status="executed"、unmetRows=[]、证据截图完整 badShots=[]。
 *
 * 前置 / 失败归因条件（全部 前置未满足；整链/行级失败均按硬断言/抛错，零 skip）：
 *   - scene：initTestEnv(roam) 失败/场景未就绪。
 *   - state：全量扫描失败或 policedesk 缺失（state 前置）；身份/HUD 不可读。
 *   - inventory：无。
 *   - input：ensureInput 失败（输入被阻塞/焦点/遮挡）；警局前台站位/朝向/世界菜单模型未就绪（input）。
 *
 * 资源预算：无一次性资源消耗（不打开容器/不消费门/GM 物品/存档槽；无 GM 写操作）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、01-police-menu.png、02-police-interact.png、03-miami-map.png、04-restored.png
 *
 * 断言顺序：每步动作前后先截图/落盘 → finally 收尾恢复 → 若有 unmetRows 记失败步骤并由末尾硬断言拦截 → 证据完整性（badShots=[]）→ A1..N 硬断言（只读产品权威状态/DOM 契约；文案只 info）。
 * 预期耗时：约 1.5–3 分钟（initTestEnv 60–120s；警局站位+菜单+交互+关面板 10–20s；扫描+地图截图 5–10s；test.setTimeout 420s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { loadEnv } from "../env.mjs";
import { readGameSession, readSessionBundle, ensureRealmJoined } from "../flows/session.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { closePanels } from "../flows/identity.mjs";
import { openLocalMap, closePanelSafe } from "../flows/b01-dev-b01-12.mjs";
import {
  scanMiamiServices, preparePoliceDeskMenu, interactPoliceDeskOnce, closePolicePanels,
} from "../flows/b02-dev-b02-11.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";

const CASE_ID = "ROW-191";
const CASE_ROW = "RN-1127-0199";
const steps = [];
const shots = [];
const unmetRows = [];
const summary = {
  wi: "DEV-B02-11", rows: {}, observed: {}, gm: [],
  legacyCsvDiff: {
    clinic: "旧 CSV 预期「找到免费诊所并交互一次 → 诊所交互打开并显示可用服务」与当前源码冲突：迈阿密（roam）无任何 clinic 交互点/诊所 zone；医院仅不可进地标（miamiBuildings.ts:145、mapBuildings.ts:349-353）；clinic 交互只在卢蒂湾 lootybay.ts:599-605（旧 city 场景，非联服目的地，且 registerInteraction 为即时治疗读条、无面板）与旧 motel.ts（motelV2 正式构造无 clinic）注册。按总控 2026-12-18 口径以源码为准：不伪造诊所交互、不判产品 bug，改为断言 roam clinics=0 并记录扫描事实。",
    police: "警局前台 policedesk（label=拉美西斯，zone=police 大都会海湾警署）真实存在，菜单 title=拉美西斯，options 含 开始执勤/领取薪酬/警徽库/交谈（按身份过滤与 blocked 记录，见 summary.observed.menu）。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      caseRow: CASE_ROW,
      name: "RN-1127-0199｜免费诊所与警局前台拉美西斯交互",
      module: "搜刮与收益",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
      summary,
    }, null, 2));
  } catch { /* ignore */ }
};
const attachSteps = async (testInfo) => {
  await testInfo.attach("steps", {
    body: Buffer.from(JSON.stringify({ steps, summary, unmetRows, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2)),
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
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 2; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(300);
  }
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  shots.push({ name, label, path: file, size });
  log("shot", name, `${size}B`, file);
  await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return file;
};
const rowFailed = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "failed", kind, reason };
  if (!unmetRows.includes(id)) unmetRows.push(id);
  addStep(testInfo, `${id} 前置未满足`, "failed", `前置未满足(${kind}): ${reason}`);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-191｜迈阿密城区服务抽样：警局前台拉美西斯与免费诊所源码口径", () => {
  test("RN-1127-0199｜免费诊所与警局前台拉美西斯交互（源码口径：roam 无 clinic + policedesk 真实交互）", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { page } = game;
    saveResult(testInfo);
    const obs = { init: null, scan: null, police: null, interact: null, mapEvidence: null, cleanup: null };
    summary.observed = obs;
    try {
      await test.step("S0 环境前置", async () => {
        const init = await initTestEnv(page, "roam", { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
        obs.init = { ok: init.ok, scene: init.scene?.how ?? null, sceneMs: init.scene?.ms ?? null, reason: init.reason ?? null };
        addStep(testInfo, "S0 环境初始化", init.ok ? "passed" : "failed", `进入迈阿密成功=${init.ok ? "是" : "否"}；方式=${obs.init.scene ?? "无"}；原因=${obs.init.reason ?? "无"}${init.firstFailure ? `（首次=${init.firstFailure}；会话归州恢复=${init.recover?.ok ? "成功" : init.recover?.reason ?? "无"}）` : ""}`);
        if (!init.ok) {
          rowFailed(testInfo, CASE_ROW, "scene", `initTestEnv(roam) 失败（${init.reason ?? "unknown"}${init.firstFailure ? `；首次=${init.firstFailure}` : ""}）`);
          await attachSteps(testInfo);
          throw new Error(`data-precondition: 环境初始化失败（scene：${init.reason ?? "unknown"}${init.firstFailure ? `；首次=${init.firstFailure}` : ""}）`);
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        addStep(testInfo, "S0 输入可用", ub.ok ? "passed" : "failed", `输入可用=${ub.ok ? "是" : "否"}；原因=${ub.reason ?? "无"}`);
        if (!ub.ok) {
          rowFailed(testInfo, CASE_ROW, "input", `ensureInput 失败（${ub.reason ?? "unknown"}）`);
          await attachSteps(testInfo);
          throw new Error(`data-precondition: 输入被阻塞（input：${ub.reason ?? "unknown"}）`);
        }
        for (const id of ["map", "fence", "inventory"]) await closePanelSafe(page, id).catch(() => ({ ok: false }));
        await closePanels(page).catch(() => undefined);
        await shot(page, testInfo, "00-env.png", "迈阿密城内环境就绪");
      });

      await test.step("S1 全量 inter/zone 服务扫描（源码口径）", async () => {
        const scan = await scanMiamiServices(page);
        obs.scan = scan?.ok ? {
          ok: true, locId: scan.locId, locName: scan.locName, locKind: scan.locKind,
          interTotal: scan.interTotal, kinds: scan.kinds,
          counts: scan.counts,
          clinics: scan.clinics, clinicByLabel: scan.clinicByLabel,
          policeDesks: scan.policeDesks,
          zonesClinic: scan.zonesClinic, zonesHospital: scan.zonesHospital, zonesPolice: scan.zonesPolice,
          mapDistricts: scan.mapDistricts, source: scan.source,
        } : { ok: false, reason: scan?.reason ?? "unknown" };
        const policeDesk = (obs.scan.policeDesks ?? []).find((d) => d.enabled !== false && d.hidden !== true) ?? obs.scan.policeDesks?.[0] ?? null;
        addStep(testInfo, "S1 迈阿密服务扫描", scan?.ok ? "passed" : "failed",
          `交互点总数=${obs.scan.interTotal ?? "无"}；警局前台数=${obs.scan.counts?.policeDesks ?? 0}；警局前台=${policeDesk ? `${policeDesk.id}/${policeDesk.label ?? "无"}` : "无"}；诊所交互数(clinic)=${obs.scan.counts?.clinics ?? "无"}；诊所相关标签数=${obs.scan.counts?.clinicByLabel ?? "无"}；诊所zone数=${obs.scan.counts?.zonesClinic ?? "无"}；医院zone数=${obs.scan.counts?.zonesHospital ?? "无"}；片区数=${(obs.scan.mapDistricts ?? []).length}；原因=${obs.scan.reason ?? "无"}`);
        if (!scan?.ok) {
          rowFailed(testInfo, CASE_ROW, "state", `全量服务扫描不可用（${scan?.reason ?? "unknown"}）`);
          return;
        }
        if (!policeDesk) {
          rowFailed(testInfo, CASE_ROW, "state", `当前 roam 未找到 policedesk（interTotal=${scan.interTotal}）`);
          return;
        }
      });

      if (!unmetRows.length) {
        await test.step("S2 警局前台「拉美西斯」菜单与真实交互", async () => {
          const prep = await preparePoliceDeskMenu(page, { testInfo, reason: "ROW-191-police" });
          obs.police = prep.ok ? {
            ok: true, source: prep.source, desk: prep.desk, stand: prep.stand ?? null,
            menu: prep.menu, tried: prep.tried ?? [],
          } : { ok: false, reason: prep.reason ?? "unknown", desk: prep.desk ?? null, menu: prep.menu ?? null, tried: prep.tried ?? [], state: prep.state ?? null };
          const optionTexts = obs.police.menu?.optionTexts ?? [];
          const optionIds = obs.police.menu?.optionIds ?? [];
          addStep(testInfo, "S2 警局前台菜单", prep.ok ? "passed" : "failed",
            `定位成功=${prep.ok ? "是" : "否"}；方式=${obs.police.source ?? "无"}；前台=${obs.police.desk?.id ?? "无"}（${obs.police.desk?.label ?? "无"}）；菜单标题=${obs.police.menu?.title ?? "无"}；选项=${optionTexts.join("、") || "无"}；选项编号=${optionIds.join("|") || "无"}；尝试=${(obs.police.tried ?? []).map((t) => `${t.via}:${t.ok ? "成功" : (t.reason ?? t.faceReason ?? t.menuTitle ?? "失败")}`).join("、") || "无"}；原因=${obs.police.reason ?? "无"}`);
          if (!prep.ok) {
            const kind = /no-policedesk|scan-failed/.test(String(prep.reason ?? "")) ? "state" : "input";
            rowFailed(testInfo, CASE_ROW, kind, `警局前台菜单未就绪（${prep.reason ?? "unknown"}）`);
            return;
          }
          await shot(page, testInfo, "01-police-menu.png", "警局前台拉美西斯世界菜单");
          const interact = await interactPoliceDeskOnce(page, { testInfo, reason: "ROW-191-e" });
          obs.interact = {
            pressed: interact.pressed, guardOk: interact.guardOk, pressError: interact.pressError ?? null,
            responded: interact.responded, panelsChanged: interact.panelsChanged,
            newToasts: interact.newToasts, menuStill: interact.menuStill,
            before: interact.before, after: interact.after,
          };
          addStep(testInfo, "S2 警局前台真实 E 交互一次", interact.responded ? "passed" : "failed",
            `已按 E=${interact.pressed ? "是" : "否"}；门禁通过=${interact.guardOk ? "是" : "否"}；有产品回执=${interact.responded ? "是" : "否"}；交互后面板=${(interact.after?.panels ?? []).join("|") || "无"}；交互后提示=${(interact.after?.toasts ?? []).join(" / ") || "无"}；错误=${interact.pressError ?? "无"}`);
          await shot(page, testInfo, "02-police-interact.png", "警局前台真实 E 交互后");
          if (!interact.pressed) {
            rowFailed(testInfo, CASE_ROW, "input", `警局前台真实按 E 失败（${interact.pressError ?? "unknown"}）`);
            return;
          }
          obs.cleanup = await closePolicePanels(page);
        });
      }

      if (!unmetRows.length) {
        await test.step("S3 地图位置证据", async () => {
          const opened = await openLocalMap(page, { testInfo }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
          if (opened.ok) {
            await shot(page, testInfo, "03-miami-map.png", "迈阿密城区局部地图（扫描位置证据）");
            obs.mapEvidence = { ok: true, via: opened.via ?? null };
            await closePanelSafe(page, "map").catch(() => ({ ok: false }));
          } else {
            obs.mapEvidence = { ok: false, reason: opened.reason ?? "map-open-failed" };
          }
          addStep(testInfo, "S3 城区地图位置证据", obs.mapEvidence.ok ? "passed" : "failed",
            `地图已打开=${obs.mapEvidence.ok ? "是" : "否"}；方式=${obs.mapEvidence.via ?? "无"}；原因=${obs.mapEvidence.reason ?? "无"}`);
          if (!obs.mapEvidence.ok) {
            rowFailed(testInfo, CASE_ROW, "input", `城区局部地图打不开（${obs.mapEvidence.reason ?? "unknown"}）`);
            return;
          }
          summary.rows[CASE_ROW] = {
            status: "executed",
            police: {
              deskId: obs.police?.desk?.id ?? null, deskLabel: obs.police?.desk?.label ?? null,
              menuTitle: obs.police?.menu?.title ?? null,
              optionTexts: obs.police?.menu?.optionTexts ?? [],
              optionIds: obs.police?.menu?.optionIds ?? [],
              options: obs.police?.menu?.options ?? [],
              interact: obs.interact ? { pressed: obs.interact.pressed, responded: obs.interact.responded, panelsAfter: obs.interact.after?.panels ?? [], toastsAfter: obs.interact.after?.toasts ?? [] } : null,
            },
            clinic: {
              sourceVerdict: "no-clinic-in-miami",
              clinics: obs.scan?.counts?.clinics ?? null,
              clinicByLabel: obs.scan?.counts?.clinicByLabel ?? null,
              zonesClinic: obs.scan?.counts?.zonesClinic ?? null,
              zonesHospital: obs.scan?.zonesHospital ?? [],
              scannedInterTotal: obs.scan?.interTotal ?? null,
            },
            legacyCsvDiff: summary.legacyCsvDiff,
          };
          saveResult(testInfo);
        });
      }
    } finally {
      try {
        await closePolicePanels(page).catch(() => undefined);
        await closePanelSafe(page, "map").catch(() => ({ ok: false }));
        await closePanels(page).catch(() => undefined);
        await shot(page, testInfo, "04-restored.png", "收尾状态");
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (unmetRows.length) {
      addStep(testInfo, "未执行行汇总", "failed", `前置未满足：存在未执行行（${unmetRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图数量=${shots.length}；异常数量=${badShots.length}`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    // ── 硬断言（只读产品权威状态/DOM 契约）──
    const deskLabels = (obs.scan?.policeDesks ?? []).map((d) => String(d.label ?? ""));
    expect(deskLabels, "roam 应存在 label=拉美西斯的警局前台 policedesk").toContain("拉美西斯"); // A1
    const menuTitle = String(obs.police?.menu?.title ?? "");
    expect(menuTitle, "警局前台世界菜单标题应为拉美西斯（loc.menuOf 产品模型）").toContain("拉美西斯"); // A2
    const optionTexts = obs.police?.menu?.optionTexts ?? [];
    expect(optionTexts, "警局前台菜单应显示「开始执勤」选项").toContain("开始执勤"); // A3
    expect(optionTexts, "警局前台菜单应显示「交谈」选项").toContain("交谈"); // A4
    const optionIds = obs.police?.menu?.optionIds ?? [];
    expect(optionIds, "警局前台菜单应包含 duty 编号选项").toContain("duty"); // A5
    expect(optionIds, "警局前台菜单应包含 speak 编号选项").toContain("speak"); // A6
    expect(obs.interact?.responded, "真实按 E 交互一次应有产品回执（面板/toast/菜单/动作之一）").toBe(true); // A7
    expect(Number(obs.scan?.counts?.clinics), "当前源码 roam 不应存在 clinic 交互点（旧 CSV 免费诊所口径按源码记录）").toBe(0); // A8
    expect(obs.scan?.clinicByLabel ?? ["未读取"], "roam 不应存在诊所相关标签交互点（clinicByLabel=0）").toEqual([]); // A9
    expect(obs.mapEvidence?.ok, "城区局部地图位置证据应成功打开").toBe(true); // A10
    expect(summary.rows?.[CASE_ROW]?.status, "RN-1127-0199 行状态应为 executed（源码口径）").toBe("executed"); // A11
    expect(unmetRows, "RN-1127-0199 行应已执行（不得跳过冒充通过）").toEqual([]); // A12
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A13
  });
});

// [全 skip 零容忍] 场景初始化失败时用产品 travel.go 重新构造一次（force+ensureOnFoot），仍失败按硬失败抛错，不再 test.skip 落地。
const initTestEnv = async (page, target, opts = {}) => {
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    // 首次失败（页面掉回主菜单/无 server 或账号未入州）先走产品接口归州 resume，再 force 重试；不放宽场景门禁。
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
    res = { ...retry, firstFailure, recover: { ok: recover?.ok === true, reason: recover?.reason ?? null }, retryAttempted: true };
  }
  return res;
};
