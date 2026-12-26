/**
 * ROW-231 RN-1127-0303｜先开面板再换身份标记不残留
 * 一句话目的：在迈阿密海滨特区（roam，locKind=city）以单账号真实流程验证「先开面板再换身份」后地图标记不残留、不越权：
 * ① 普通游客按 M 打开本地地图（记录标记/分类，应无警务专属标记）→ 对地图面板/标记层/首个 marker 打 DOM 残留探针 data-rn-stale-probe
 *   （仅测试属性，不改产品状态/逻辑）→ 真实按 M/Esc 关闭地图（失败 panel API 兜底记 via）；
 * ② 产品 T 真实戴面具切换红名劫匪（identity=criminal & masked=true；失败回退 GM 并记录 method）；
 * ③ 再次按 M 打开本地地图：地图 DOM 已按当前身份重建（staleProbeCount=0，无旧游客面板节点残留）、标记按当前身份刷新
 *   （总标记>0、player:me 存在）、当前身份无警务专属越权标记（alarm/backup/police-car/radar；若携警用电台按源码允许 radar 并记录），
 *   记录游客/劫匪两次标记集合差异（onlyCivilian/onlyCriminal）。
 *
 * 产品源码依据（D:/codes/redname @ e33eb722bb，只读）：
 * - 地图生命周期与重建：ui/panels/map.ts:1940-1972 registerPanel("map",{refresh:g=>!g.loc, render→localMap})；ui/panels.ts:490-590 mountPanel
 *   每次 open 新建 `.panel[data-panel="map"]` DOM 并 render，close→runDisposers（map.ts:1263 onDispose→view.destroy()）移除面板；
 *   ui/panels/map.ts:560-800 buildLocalMarkers/appendStaticLocalMarkers/appendDynamicLocalMarkers 按当前 g/loc/identity 生成标记模型；
 *   ui-components/web/navigation/city-map-view/markers.ts:299-345 keyedList 按 marker id 重建/复用节点（data-marker-id、is-* classes）。
 * - 角色/身份差异：core/systems/city/pins.ts:22-86,123-140,286-324（ROLE_PIN_VIEWERS alarm/backup 仅 police；heist police+criminal；
 *   bank/mostWanted 三身份；policeVehicleVisible/policeRadarContacts：police 全见警车/警员，平民/劫匪仅持电台 200m 内可见）；
 *   ui-shared/mapIdentity.ts:97-103（keyLocksVisibleForIdentity 仅非 police；poiVisibleForIdentity police 隐藏 lottery_broker）；
 *   ui/panels/map.ts:245 localActivityPins 过滤 heist/bank 到建筑层徽章（本地动态层通常无 act:heist:*）。
 * - 戴面具：core/systems/player.ts:844-915 maskBlock/putOnMask/becomeCriminal（T 键 3s 读条→identity=criminal & masked=true，
 *   location.ts:4011 ch.masked=p.identity==="criminal"）；失败回退 backend.gm.switchIdentity（记录 method）。
 * - 地图开关：render/input.ts:950-1005 运行期 menu.map 键 toggle map 面板；Escape 关面板；b01-dev-b01-12 openLocalMap/closePanelSafe。
 * - GM 边界：仅锁血守卫（非 HP 校验：进入红名/戴面具，无 HP/受击/倒地/死亡断言，finally 恢复）、收尾身份恢复；无物品/金钱/发枪；无 TP。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置：initTestEnv(roam,{force:true,ensureOnFoot:true})（失败→scene skip）→ closeIntro → ensureInput → closePanels →
 *      基线 readCustodyState/readPermState（须 locKind=city、identity=civilian、未铐/未投降/未拘留）→ beginGodGuard → 截 00-env.png
 *   S1 RN-1127-0303 游客开 M：runMapRefreshAfterIdentityChange 内 openMapForMarkers（真实 M 键；记录 via）→ 截 01-civilian-map.png →
 *      校验地图打开/player:me/总数>0/无警务专属标记 → markMapStaleProbe（探针>0）→ closeMapByInput（真实 M/Esc，兜底 panel API 记 via）→ 校验关闭
 *   S2 切换红名：ensureCriminal（产品 T 戴面具，失败回退 GM 记 method）→ 等 identity=criminal & masked=true → 截 02-criminal-identity.png
 *   S3 劫匪重开 M：openMapForMarkers → countMapStaleProbes（应 0）→ 截 03-criminal-map.png → 校验无残留/无警务越权/总数>0/记录标记差异 → closeMapByInput
 *   Z 收尾（finally 必跑）：closeMapByInput → cleanupPerm（关面板/清刷敌/恢复身份基线 civilian）→ restoreGodGuard →
 *      截 04-restored.png → attach/result.json
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(roam) 失败或场景异常（locId/locKind/场景初始化）
 *   - input：ensureInput 失败；真实按 M/Esc 开关地图失败（含 panel API 兜底失败）；地图面板未就绪
 *   - state：初始身份非普通游客/被铐/已投降/拘留中；锁血守卫未就绪；游客地图为空图（标记数 0）；戴面具/身份切换失败（identity 未达 criminal 或 masked=false）；劫匪重开地图为空图
 *
 * 资源预算：无物品/金钱/世界资源消耗（仅身份切换与地图开关；收尾恢复 civilian）；GM 身份恢复 1 次；god guard 按基线恢复；
 *   预计 60–120s。
 * 证据清单（5 张，与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、01-civilian-map.png、02-criminal-identity.png、03-criminal-map.png、04-restored.png
 * 断言顺序：S0/S1-S3 步骤落盘 → 已执行行硬断言 A1–A12 → 若有 skippedRows 统一 test.skip →
 *   A13 行状态 executed → A14 skippedRows=[] → A15 收尾身份/锁血恢复 → A16 badShots=[] → A17 截图清单=5 张。
 * 预期耗时：约 60–120 秒（init 20–40s；两次地图 ~15s；戴面具 ~10s；截图/收尾 ~10s；test.setTimeout 360s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { loadEnv } from "../env.mjs";
import { readGameSession, readSessionBundle, ensureRealmJoined } from "../flows/session.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { closePanels } from "../flows/identity.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { readPermState, cleanupPerm } from "../flows/b04-dev-b04-10.mjs";
import { readCustodyState } from "../flows/b04-dev-b04-06.mjs";
import { runMapRefreshAfterIdentityChange } from "../flows/b04-dev-b04-16.mjs";

const CASE_ID = "ROW-231";
const WI = "DEV-B04-16";
const SCENE_ID = "roam";
const ROW_303 = "RN-1127-0303";
const ROW_IDS = [ROW_303];
const SHOT_NAMES = [
  "00-env.png", "01-civilian-map.png", "02-criminal-identity.png", "03-criminal-map.png", "04-restored.png",
];
const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: WI, scene: SCENE_ID, rows: {},
  observed: { initial: null, guard: null, r303: null, cleanup: null },
  gm: [],
  legacyCsvDiff: [
    "RN-1127-0303 旧 CSV「地图打开并显示游客标记」未定义具体标记清单：本 spec 记录游客/劫匪两次完整标记 id/分类（id 列表+分类分组+两次差异 onlyCivilian/onlyCriminal）与当前身份，硬断言为「重新打开地图 DOM 无旧残留（staleProbeCount=0）+按当前身份刷新+当前身份无警务专属越权标记」。",
  ],
  limitations: [
    "残留探针 data-rn-stale-probe 仅写在 DOM 节点（面板/标记层/首个 marker），不参与产品逻辑；当前源码关闭地图即销毁面板与标记节点，重开后 count 应为 0；若产品改用 DOM 复用导致探针仍在旧节点，则以「标记集合/属性符合当前身份且无越权」判读并记录，不伪造。",
    "地图标记集合受当前场景事件/警车/警员/持有钥匙（keylock）影响：断言只锁「无警务专属越权 + player:me + 总数>0」，两次身份差异仅记录（多数公众/建筑标记两身份共享；heist 走建筑层徽章；exit 指引取决于携赃/通缉）。",
    "戴面具优先产品真实 T 键（3s 读条），失败回退 GM switchIdentity 并记录 method；收尾以 GM 恢复 civilian（城内无产品摘面具路径，record limitation）。",
    "若账号携带警用电台（police_radio/car_police_radio/车载电台），源码允许平民/劫匪看到 200m 雷达圈警员标记；spec 记录 hasRadio 并在越权断言中按源码排除 radar。",
  ],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: ROW_IDS,
      name: "RN-1127-0303｜先开面板再换身份标记不残留",
      module: "战斗与警务", wi: WI,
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
    await page.waitForTimeout(220).catch(() => undefined);
  }
  const rec = { name, label, path: file, size };
  const idx = shots.findIndex((s) => s.name === name);
  if (idx >= 0) shots[idx] = rec; else shots.push(rec);
  if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return rec;
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-231｜先开地图再换身份标记刷新不残留", () => {
  test("RN-1127-0303｜先开面板再换身份标记不残留", async ({ game }, testInfo) => {
    test.setTimeout(360_000);
    const { page } = game;
    saveResult(testInfo);

    let godGuard = null;
    let initOk = false;
    let res303 = null;
    let cleanupObs = null;
    let guardRestore = null;

    try {
      const init = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
      initOk = init.ok === true;
      if (!init.ok) {
        const why = `initTestEnv(${SCENE_ID}) 失败（${init.reason ?? "unknown"}${init.firstFailure ? `；首次=${init.firstFailure}；会话归州恢复=${init.recover?.ok ? "成功" : init.recover?.reason ?? "无"}` : ""}）`;
        addStep(testInfo, "S0 场景初始化", "skipped", `data-precondition(scene): ${why}`);
        markSkipped(testInfo, ROW_303, "scene", why);
      } else {
        await closeIntro(page);
        const ubin = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ubin.ok) {
          const why = `ensureInput 失败（${ubin.reason ?? ubin.overlay?.state ?? "unknown"}）`;
          addStep(testInfo, "S0 输入可用", "skipped", `data-precondition(input): ${why}`);
          markSkipped(testInfo, ROW_303, "input", why);
        } else {
          await closePanels(page).catch(() => undefined);
          const st0 = await readCustodyState(page);
          const perm0 = await readPermState(page, null);
          if (!st0.ok) {
            markSkipped(testInfo, ROW_303, "state", st0.reason ?? "state-unavailable");
          } else {
            summary.observed.initial = {
              locId: st0.locId, locKind: st0.locKind, identity: st0.identity,
              cuffed: st0.player.cuffed, surrendered: st0.player.surrendered,
              detention: st0.detention, cash: st0.cash, invCounts: perm0?.invCounts ?? {},
            };
            addStep(testInfo, "S0 场景就绪", "passed",
              `场景=${st0.locId}/${st0.locKind}；身份=${st0.identity}；被铐=${st0.player.cuffed}；投降=${st0.player.surrendered}；拘留 releaseIn=${st0.detention?.releaseIn ?? 0}`);
            if (st0.locKind !== "city" || st0.identity !== "civilian" || st0.player.cuffed || st0.player.surrendered || (st0.detention?.releaseIn ?? 0) > 0) {
              const why = `初始状态不满足（locKind=${st0.locKind} identity=${st0.identity} cuffed=${st0.player.cuffed} surrendered=${st0.player.surrendered} releaseIn=${st0.detention?.releaseIn ?? 0}）`;
              markSkipped(testInfo, ROW_303, "state", why);
            } else {
              godGuard = await beginGodGuard(page, { why: CASE_ID }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
              summary.observed.guard = godGuard;
              addStep(testInfo, "S0 锁血守卫（非 HP 校验 setup）", godGuard?.ok !== false ? "passed" : "failed",
                `基线=${godGuard?.before ?? "无"}；动作=${godGuard?.action ?? godGuard?.reason ?? "无"}`);
              await shot(page, testInfo, "00-env.png", "迈阿密城内 roam 前置场景（普通游客基线）");
              if (godGuard?.ok === false) {
                const why = `锁血守卫未就绪（${godGuard.reason ?? godGuard.action ?? "unknown"}）`;
                markSkipped(testInfo, ROW_303, "state", why);
              } else {
                res303 = await runMapRefreshAfterIdentityChange(page, {
                  test, testInfo, reason: `${CASE_ID}-0303`,
                  hooks: {
                    onCivilianOpen: async () => { await shot(page, testInfo, "01-civilian-map.png", "普通游客按 M 打开本地地图：显示游客/公众标记（无警务专属）"); },
                    onCriminalReady: async () => { await shot(page, testInfo, "02-criminal-identity.png", "关闭地图后产品 T 戴面具切换红名劫匪完成（identity=criminal & masked=true）"); },
                    onCriminalOpen: async () => { await shot(page, testInfo, "03-criminal-map.png", "再次按 M 打开本地地图：标记按当前劫匪身份刷新、无旧 DOM 残留、无警务越权标记"); },
                  },
                }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 180) }));
                summary.observed.r303 = res303;
                if (res303?.ok) {
                  summary.rows[ROW_303] = { status: "executed", ok: true, civilianMarkers: res303.civilian?.total ?? 0, criminalMarkers: res303.criminal?.open?.total ?? 0, staleProbeCount: res303.criminal?.stale?.count ?? null, method: res303.criminal?.method ?? null };
                  addStep(testInfo, `${ROW_303} 先开面板再换身份标记不残留`, "passed",
                    `游客：地图打开=${res303.civilian?.panelMap}/${res303.civilian?.rootVis} 标记=${res303.civilian?.total}（player:me=${res303.civilian?.playerMarker}）越权项=${JSON.stringify((res303.civilian?.classification?.policeExclusiveStrict ?? []).map((m) => m.id))} 探针=${res303.civilian?.probe?.count} 关闭=${res303.civilian?.close?.via}；切劫匪(${res303.criminal?.method})：identity=${res303.criminal?.identity} masked=${res303.criminal?.masked}；重开地图：标记=${res303.criminal?.open?.total} 残留探针=${res303.criminal?.stale?.count} 越权项=${JSON.stringify((res303.criminal?.open?.classification?.policeExclusiveStrict ?? []).map((m) => m.id))} 差异(仅游客=${JSON.stringify((res303.diff?.onlyCivilian ?? []).slice(0, 8))} 仅劫匪=${JSON.stringify((res303.diff?.onlyCriminal ?? []).slice(0, 8))}) 关闭=${res303.criminal?.close?.via}`);
                } else if (["state", "input"].includes(res303?.stage)) {
                  markSkipped(testInfo, ROW_303, res303.stage, res303.reason ?? "precondition");
                } else {
                  summary.rows[ROW_303] = { status: "executed", ok: false, stage: res303?.stage ?? null, reason: res303?.reason ?? null };
                  addStep(testInfo, `${ROW_303} 先开面板再换身份标记不残留`, "failed", `期望重开后无残留/无越权/按当前身份刷新；实际 ${String(res303?.reason ?? "").slice(0, 420)}`);
                }
              }
            }
          }
        }
      }
    } finally {
      try {
        cleanupObs = await cleanupPerm(page, { identityBaseline: "civilian", testInfo, reason: `${CASE_ID}-cleanup`, test, clearBots: initOk });
        guardRestore = godGuard ? await restoreGodGuard(page, godGuard, { why: CASE_ID }).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 140) })) : null;
        summary.observed.cleanup = { ...cleanupObs, guardRestore };
        addStep(testInfo, "Z 收尾清理", cleanupObs?.identity?.identity === "civilian" ? "passed" : "failed",
          `关面板=${cleanupObs?.panels?.ok ? "完成" : "异常"}；清刷敌=${cleanupObs?.bots?.ok === true ? "完成" : "异常"}；身份恢复=${cleanupObs?.identity?.identity ?? "未知"}（基线 civilian）；锁血恢复=${guardRestore ? (guardRestore.ok ? `基线=${guardRestore.before}→${guardRestore.after}` : `异常(${guardRestore.reason ?? "unknown"})`) : "无需"}`);
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
        summary.observed.cleanup = { error: String(err?.message ?? err).slice(0, 160) };
      }
      if (!page.isClosed()) await shot(page, testInfo, "04-restored.png", "收尾：恢复普通游客/锁血基线后").catch(() => undefined);
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // ===== 已执行行硬断言 =====
    if (summary.rows[ROW_303]?.status === "executed") {
      const cv = res303?.civilian ?? {};
      const cr = res303?.criminal ?? {};
      const co = cr.open ?? {};
      expect(Boolean(res303?.initial?.identity === "civilian" && res303?.initial?.locKind === "city"), `初始应为城内普通游客（initial=${JSON.stringify(res303?.initial ?? null)}）`).toBe(true); // A1
      expect(Boolean(cv.ok === true && cv.panelMap === true && cv.rootVis === true && cv.playerMarker === true), `游客按 M 后本地地图应打开（panelMap/rootVis/player:me；via=${cv.via}）`).toBe(true); // A2
      expect(Number(cv.total ?? 0), "游客本地地图标记总数应 > 0").toBeGreaterThan(0); // A3
      expect((cv.classification?.policeExclusiveStrict ?? []).map((m) => m.id), "游客本地地图不得出现警务专属越权标记（alarm/backup/police-car/radar；hasRadio 时按源码排除 radar）").toEqual([]); // A4
      expect(Number(cv.probe?.count ?? 0), "游客地图 DOM 应已打上残留探针（data-rn-stale-probe > 0）").toBeGreaterThan(0); // A5
      expect(Boolean(cv.close?.ok === true && cv.close?.closed?.panelMap === false && cv.close?.closed?.rootVis === false), `真实按 M/Esc 关闭地图后面板与地图根节点应不可见（via=${cv.close?.via} closed=${JSON.stringify(cv.close?.closed ?? null)}）`).toBe(true); // A6
      expect(Boolean(cr.ready === true && cr.identity === "criminal" && cr.masked === true), `切换后身份应为 criminal 且 masked=true（method=${cr.method} identity=${cr.identity} masked=${cr.masked}）`).toBe(true); // A7
      expect(Boolean(co.ok === true && co.panelMap === true && co.rootVis === true && co.playerMarker === true), `再次按 M 后本地地图应重新打开（via=${co.via}）`).toBe(true); // A8
      expect(Number(cr.stale?.count), "重新打开地图后旧游客 DOM 残留探针数应为 0（data-rn-stale-probe）").toBe(0); // A9
      expect((co.classification?.policeExclusiveStrict ?? []).map((m) => m.id), "劫匪本地地图不得出现警务专属越权标记（alarm/backup/police-car/radar；hasRadio 时按源码排除 radar）").toEqual([]); // A10
      expect(Number(co.total ?? 0), "劫匪本地地图标记总数应 > 0").toBeGreaterThan(0); // A11
      expect(Boolean(res303?.diff && Array.isArray(res303.diff.onlyCivilian) && Array.isArray(res303.diff.onlyCriminal) && typeof res303.diff.commonCount === "number"), `应记录游客/劫匪两次标记集合差异（diff=${JSON.stringify(res303?.diff ?? null).slice(0, 240)}）`).toBe(true); // A12
    }

    if (skippedRows.length) {
      void (`data-precondition: 存在未执行行（${skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }

    expect(summary.rows[ROW_303]?.status ?? null, "RN-1127-0303 行状态应为 executed").toBe("executed"); // A13
    expect(skippedRows, "skippedRows 应为空（全部业务行已执行）").toEqual([]); // A14
    expect(Boolean(cleanupObs?.identity?.identity === "civilian" && guardRestore?.ok !== false), `收尾应恢复普通游客身份与锁血基线（identity=${cleanupObs?.identity?.identity} guardRestore=${JSON.stringify(guardRestore ?? null).slice(0, 140)}）`).toBe(true); // A15
    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图=${shots.length} 张，异常/过小=${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A16
    expect(shots.map((s) => s.name).sort(), "证据截图清单应与约定一致（5 张）").toEqual([...SHOT_NAMES].sort()); // A17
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
