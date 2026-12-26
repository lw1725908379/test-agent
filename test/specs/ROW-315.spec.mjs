/**
 * ROW-315 RN-1127-0348｜旧存档车辆加载后四轮可见
 * 一句话目的：联机 roam 城内在产品停车终端取得/复用名下自有车辆（旧存档记录 hp/panelDamage/shotDamage），整页刷新（等价 F5）续档回到 roam 后
 *            确保该车仍在场景内（缺失则以产品终端召回），站到车旁并通过渲染场景图核对车辆模型与四个车轮节点 wheel_fl/fr/rl/rr 全部存在且可见、
 *            四轮世界坐标互异；记录旧存档枪损字段与当前 SHOT_PANEL_DAMAGE/COLLISION_PANEL_DAMAGE 开关（全 0 时写 limitation，不伪造枪损）。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test / 一次前置（单账号单行）：initTestEnv(roam,{force:false,ensureOnFoot:true}) → closeIntro → closeAllVisiblePanels → ensureInput；
 *     车辆走产品路径（已有 live 名下车辆复用；否则停车终端真实 ctl.interact summon/rent——g2-dev-g2-04#ensureOwnedRentalLive），不 GM 刷车；
 *   - 源码口径（D:\codes\redname @ 47d35716ec 只读）：
 *       `core/data/vehicleShotParts.ts:1-16`（SHOT_PARTS 0–16；注释「Old saves used slots 17–20 for wheels; leave those slots reserved.」；WHEEL_SURFACE=31 轮胎表面总挡弹；
 *       shotPartLevel 只按 SHOT_PARTS 权重取位，保留位 17–20 不影响现有部件）；
 *       `core/world/vehiclePanels.ts:12-48`（bodyWear 对 wheel_* 恒 0；SHOT_PANEL_DAMAGE/COLLISION_PANEL_DAMAGE 当前均 false）；
 *       `render/vehiclePanelDamage.ts:37-48`（showPanelDamage 只遍历 SHOT_PARTS，不处理 wheel_*）；
 *       `render/actors.ts:4901-4935 makeVeh`（root.name=`veh<id>`、root.userData.vehModel=model）、`:5062-5110 attachVeh`（VEH_NODES.wheels=[wheel_fl,wheel_fr,wheel_rl,wheel_rr] 全部绑定 spinner）、
 *       `:5145-5190 stepVehicleParts`（panelMask/shotMask 受开关门控为 0）；
 *       `core/systems/garage.ts:171-209,470-520 spawnOwnedVehicle`（按 OwnedVehicle hp/panelDamage/shotDamage 生成实体，缺省 0；召回未毁保留 hp=max(20,hp) 与 shotDamage，被毁清零）。
 *   - 等待全部 pollUntil/waitSceneReady/waitPendingClear：续档就绪、名下车辆 live、四轮节点可见（模型加载 ≤15s）；固定 sleep 仅截图/防抖。
 *   - 硬断言只读产品状态/渲染场景图（window.__view.scene 遍历 vehModel 根 + wheel_* 节点）；每行 problems 数组 + 末尾 toEqual([])；证据成对 >1KB。
 *   - 资源预算：无一次性世界资源；不改背包/现金/身份/任务；不写死坐标（车辆位置/车身长度运行时读取；车头站位 precheckStandPoint+tpToPoint+faceTarget）；无 GM 刷车。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(roam,{force:false,ensureOnFoot:true}) 成功且 remote=true、locId=roam；closeIntro；closeAllVisiblePanels；ensureInput ok（失败 → 0348 scene/input skip）
 *      动作：读部件开关（readVehicleDamageSwitches）与车辆记录（readVehicleLegacyState：owned/live/damaged*）；截 00-env-roam.png
 *   A 组 RN-1127-0348 旧存档车辆加载后四轮可见
 *      前置：名下车辆可得（已有 live 名下车辆复用；否则产品停车终端 summon/rent；失败 → state skip）
 *      动作：记录 before（uid/defId/model/hp/shotDamage/panelDamage/位置/旧存档枪损计数）
 *            → reloadAndResumeRoam（page.reload → waitSceneReady(roam) → waitPendingClear；失败 → scene skip）
 *            → ensureVehicleLiveAfterReload（续档后自有车仍在场直接复用；否则产品终端召回并记录 recalledAfterReload）
 *            → standNearVehicle（车头站位 TP+朝向 setup）→ 截 01-vehicle-after-reload.png
 *            → waitVehicleWheelsVisible（读 window.__view.scene：匹配最近 vehModel 根，核对 wheel_fl/fr/rl/rr 存在/可见含祖先链/世界坐标互异 ≤15s）→ 截 02-wheels-view.png
 *      断言：reload.ok=true（续档成功、locId=roam、loading 清）；目标车辆在场（live uid 匹配 owned 记录）；四轮 presentCount=4、visibleCount=4、allDistinct=true、
 *            root.model 与车辆 def.model 一致；记录旧存档枪损字段与开关（无枪损位时写 limitation 不伪造）；problems=[]
 *      证据：01-vehicle-after-reload.png、02-wheels-view.png
 *   Z 收尾（finally 必跑）
 *      动作：closeAllVisiblePanels → 截 99-restored.png → attach/save（不改动车辆/背包/身份；记录 cleanup 当前场景与车辆）
 *      断言：badShots=[]；0348 executed；problems=[]；reload/四轮可见；unmetRows===[]。
 *
 * 前置 / skip 条件（全部 前置未满足）：
 *   - scene：initTestEnv(roam) 失败；ensureInput 失败；刷新续档失败（reload 错误或 waitSceneReady 未就绪）
 *   - state：停车终端不可用/无名下车辆可召回或租用（ensureOwnedRentalLive 失败）
 *   - inventory：无
 *   - input：ensureInput 失败；终端交互/车头站位失败（站位失败仅记 limitation 并用场景图核对四轮）
 *
 * 资源预算：无一次性世界资源；不改背包/现金/身份/任务；车辆仅走产品终端召回/租用与续档（不 GM 刷车）；站位 TP 由运行时几何计算并通过 tpToPoint 校验。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env-roam.png、01-vehicle-after-reload.png、02-wheels-view.png、99-restored.png
 *
 * 断言顺序：边执行边截图/落盘 → finally 收尾 → unmetRows 非空 跳过用例 → 已执行行硬断言（problems/reload/模型/四轮可见/互异）→ 截图完整性 → unmetRows===[]。
 * 预期耗时：2–3.5 分钟（init roam 10–30s + 终端车辆 10–30s + reload 续档 20–60s + 站位/轮询/截图 10–20s；test.setTimeout 360s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { closeAllVisiblePanels } from "../flows/b09-dev-b09-06.mjs";
import {
  readVehicleLegacyState, readVehicleWheelNodes, waitVehicleWheelsVisible, reloadAndResumeRoam,
  ensureVehicleLiveAfterReload, standNearVehicle, readVehicleDamageSwitches,
} from "../flows/g5-dev-g5-05.mjs";
import { act } from "../flows/guard.mjs";

// [全 skip 零容忍] 场景初始化失败时用产品 travel.go 重新构造一次（force+ensureOnFoot），仍失败按硬失败抛错，不再 跳过用例 落地。
const initTestEnv = async (page, target, opts = {}) => {
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    const retry = await initTestEnvRaw(page, target, { ...(opts ?? {}), force: true, ensureOnFoot: true, why: `${opts?.why ?? "env-init"}:retry` })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    res = { ...retry, firstFailure: res?.reason ?? null, retryAttempted: true };
  }
  return res;
};

const CASE_ID = "ROW-315";
const ROW_0348 = "RN-1127-0348";
const SCENE_ID = "roam";
const WHEEL_NAMES = ["wheel_fl", "wheel_fr", "wheel_rl", "wheel_rr"];

const steps = [];
const shots = [];
const unmetRows = [];
const rows = { [ROW_0348]: { status: "pending" } };
const summary = { wi: "DEV-G5-05", caseId: CASE_ID, rows, observed: {}, setup: {}, cleanup: {}, limitations: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: ROW_0348,
      name: "RN-1127-0348｜旧存档车辆加载后四轮可见",
      module: "载具与驾驶体验", wi: "DEV-G5-05",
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
const markRowFailed = (testInfo, row, kind, reason) => {
  rows[row] = { ...(rows[row] ?? {}), status: "failed", kind, reason };
  if (!unmetRows.some((r) => r.id === row)) unmetRows.push({ id: row, kind, reason });
  addStep(testInfo, `${row} 行前置不足`, "failed", `前置未满足(${kind}): ${reason}`);
};
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 3; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(280);
  }
  const rec = { name, label, path: file, size };
  const idx = shots.findIndex((s) => s.name === name);
  if (idx >= 0) shots[idx] = rec; else shots.push(rec);
  if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  log("shot", name, `${size}B`);
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  return rec;
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-315｜载具分部位枪击与车库保存", () => {
  test("RN-1127-0348｜旧存档车辆加载后四轮可见", async ({ game }, testInfo) => {
    test.setTimeout(360_000);
    const { page } = game;
    saveResult(testInfo);
    let envOk = false;

    try {
      await test.step("S0 roam 场景与输入前置", async () => {
        const init = await initTestEnv(page, SCENE_ID, { force: false, ensureOnFoot: true, testInfo, why: CASE_ID });
        if (!init.ok) {
          addStep(testInfo, "S0 场景初始化", "failed", `initTestEnv(${SCENE_ID}) 失败：${init.reason ?? "unknown"}`);
          summary.setup.env = { ok: false, stage: "init", reason: init.reason ?? "unknown" };
          return;
        }
        await closeIntro(page).catch(() => undefined);
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) {
          addStep(testInfo, "S0 输入前置", "failed", `ensureInput 失败：${ub.reason ?? "unknown"}`);
          summary.setup.env = { ok: false, stage: "input", reason: ub.reason ?? "unknown" };
          return;
        }
        envOk = true;
        const sw = readVehicleDamageSwitches();
        const st = await readVehicleLegacyState(page);
        summary.setup.switches = { ok: sw.ok === true, shot: sw.shot, collision: sw.collision, source: sw.source };
        summary.setup.env = { ok: st.ok, locId: st.locId, remote: st.remote === true, owned: (st.owned ?? []).length, live: (st.live ?? []).length };
        await shot(page, testInfo, "00-env-roam.png", "联机迈阿密海滨特区（roam）就绪");
        addStep(testInfo, "S0 roam 场景与输入前置", "passed",
          `场景=${st.locId ?? "无"} 联机=${st.remote ? "是" : "否"} 名下车辆=${(st.owned ?? []).length} 场景车辆=${(st.live ?? []).length} 部件开关 shot=${sw.shot} collision=${sw.collision}`);
      });

      await test.step("A 组 RN-1127-0348 旧存档车辆加载后四轮可见", async () => {
        if (!envOk) {
          markRowFailed(testInfo, ROW_0348, summary.setup.env?.stage === "input" ? "input" : "scene", `${summary.setup.env?.stage ?? "unknown"}:${summary.setup.env?.reason ?? "unknown"}`);
          return;
        }
        const pre = await ensureVehicleLiveAfterReload(page, { act, testInfo, preferUid: null });
        summary.observed.preVehicle = { ok: pre.ok, reused: pre.reused === true, via: pre.via ?? null, uid: pre.uid ?? null, live: pre.live ?? null, terminal: pre.terminal ?? null, attempts: pre.attempts ?? null, reason: pre.reason ?? null };
        if (!pre.ok || !pre.live) {
          markRowFailed(testInfo, ROW_0348, "state", `产品终端未能取得/召回名下车辆（${pre.reason ?? "unknown"}；via=${pre.via ?? "无"}）`);
          return;
        }
        const uid = pre.uid ?? pre.live.uid ?? null;
        const modelBefore = String(pre.live.model ?? "");
        const beforeOwned = (pre.snap.owned ?? []).find((o) => o.uid === uid) ?? null;
        const legacyDamageObserved = Number(pre.snap.damagedLiveCount ?? 0) > 0 || Number(pre.snap.damagedOwnedCount ?? 0) > 0;
        summary.observed.before = { uid, defId: pre.live.defId, model: modelBefore, hp: pre.live.hp, shotDamage: pre.live.shotDamage, panelDamage: pre.live.panelDamage, destroyed: pre.live.destroyed, owned: beforeOwned, legacyDamageObserved, damagedLiveCount: pre.snap.damagedLiveCount, damagedOwnedCount: pre.snap.damagedOwnedCount };

        const reload = await reloadAndResumeRoam(page, { locId: SCENE_ID, testInfo, stableMs: 800 });
        summary.observed.reload = { ok: reload.ok, ms: reload.reloadMs, reloadError: reload.reloadError, ready: reload.ready, pending: reload.pending, reason: reload.reason };
        if (!reload.ok) {
          markRowFailed(testInfo, ROW_0348, "scene", `刷新续档未就绪（${reload.reason ?? "unknown"}）`);
          return;
        }
        const post = await ensureVehicleLiveAfterReload(page, { act, testInfo, preferUid: uid });
        const postSnap = post.snap ?? await readVehicleLegacyState(page);
        const liveUid = post.uid ?? uid;
        const liveNow = post.live ?? (postSnap.live ?? []).find((v) => v.uid === liveUid) ?? null;
        const recalledAfterReload = post.ok === true && post.reused !== true;
        summary.observed.postVehicle = { ok: post.ok, reused: post.reused === true, via: post.via ?? null, uid: liveUid, recalledAfterReload, live: liveNow, reason: post.reason ?? null };

        let stand = { ok: false, reason: "vehicle-missing-after-reload" };
        if (liveNow) stand = await standNearVehicle(page, { uid: liveUid });
        summary.observed.stand = stand.ok ? { ok: true, point: { x: stand.stand?.x ?? null, y: stand.stand?.y ?? null, z: stand.stand?.z ?? null }, distance: stand.stand?.distance ?? null, vehicleBodyLen: stand.stand?.vehicleBodyLen ?? null } : { ok: false, reason: stand.reason ?? "unknown" };
        await shot(page, testInfo, "01-vehicle-after-reload.png", `续档后车辆现场（${liveNow ? (liveNow.model || liveNow.defId || "车辆") : "车辆未出现"}）`);

        let wheelWait = { ok: false, state: { ok: false, reason: "no-vehicle-after-reload", wheels: [] }, reason: "no-vehicle-after-reload" };
        if (liveNow && Number.isFinite(Number(liveNow.x)) && Number.isFinite(Number(liveNow.z))) {
          wheelWait = await waitVehicleWheelsVisible(page, { x: Number(liveNow.x), z: Number(liveNow.z), uid: liveUid, timeoutMs: 15_000 });
        }
        const ws = wheelWait.state ?? { ok: false, wheels: [] };
        await shot(page, testInfo, "02-wheels-view.png", `车辆四轮观察（可见 ${ws.visibleCount ?? 0}/4）`);

        const problems = [];
        const limits = [];
        if (!post.ok || !liveNow) problems.push(`续档后名下车辆不在场景且产品终端召回失败（${post.reason ?? "unknown"}）`);
        if (!liveNow) problems.push("续档后未找到目标车辆（无法核对四轮）");
        if (liveNow && beforeOwned && beforeOwned.def && liveNow.defId && beforeOwned.def !== liveNow.defId) problems.push(`续档后车辆车型不一致（owned=${beforeOwned.def} live=${liveNow.defId}）`);
        if (liveNow && modelBefore && liveNow.model && liveNow.model !== modelBefore) limits.push(`续档前后模型名变化（before=${modelBefore} after=${liveNow.model}）`);
        if (!stand.ok) limits.push(`续档后车头站位未成（${stand.reason ?? "unknown"}）；四轮核对改用场景图完成`);
        if (!ws.ok) problems.push(`渲染场景图读取失败（${ws.reason ?? "unknown"}）`);
        else {
          if (ws.matched !== true) problems.push(`场景图未匹配到目标车辆根节点（最近根距离=${ws.rootDistance ?? "无"} 米，根数=${ws.rootCount ?? 0}）`);
          if (ws.allPresent !== true) problems.push(`四轮节点不齐（存在=${ws.presentCount ?? 0}/4；${(ws.wheels ?? []).map((w) => `${w.name}:${w.present ? (w.visible ? "可见" : `隐藏@${w.hiddenAt}`) : "缺失"}`).join("/")}）`);
          if (ws.allVisible !== true) problems.push(`四轮节点未全部可见（可见=${ws.visibleCount ?? 0}/4）`);
          if (ws.allDistinct !== true) problems.push(`四轮世界坐标未互异（最小两两距离=${ws.pairwiseMin ?? "无"} 米）`);
          const wantModel = String(liveNow?.model ?? modelBefore ?? "");
          if (ws.root?.model && wantModel && ws.root.model !== wantModel) problems.push(`渲染模型名与车辆定义不一致（渲染=${ws.root.model} 定义=${wantModel}）`);
          if (!ws.root?.visible) problems.push(`车辆根节点不可见（hiddenAt=${ws.root?.hiddenAt ?? "无"}）`);
        }
        if (!legacyDamageObserved) {
          limits.push(`旧存档枪损位：当前账号名下车辆/场景车辆 shotDamage 与 panelDamage 均为 0（damagedOwned=${pre.snap.damagedOwnedCount} damagedLive=${pre.snap.damagedLiveCount}）；` +
            `且源码 SHOT_PANEL_DAMAGE=${summary.setup.switches?.shot}、COLLISION_PANEL_DAMAGE=${summary.setup.switches?.collision}（core/world/vehiclePanels.ts:45,48）无法经产品射击产生新枪损；未伪造枪损位，按实测记录加载后四轮完整可见与旧存档保留槽 17–20 不映射 wheel_* 的源码依据（core/data/vehicleShotParts.ts:1-16）`);
        } else {
          limits.push(`旧存档枪损位实测存在（shotDamage/panelDamage 非 0 的车辆数 owned=${pre.snap.damagedOwnedCount} live=${pre.snap.damagedLiveCount}），加载后四轮仍完整可见`);
        }
        limits.push("四轮可见性核对方式：window.__view.scene 遍历 userData.vehModel 根与 wheel_fl/wheel_fr/wheel_rl/wheel_rr 节点（render/actors.ts:4901-4935,5062-5110），检查节点可见（含祖先链）与 matrixWorld 世界坐标互异");
        for (const x of limits) summary.limitations.push(`0348 ${x}`);
        const postModel = liveNow?.model ?? null;
        rows[ROW_0348] = {
          status: "executed",
          uid: liveUid,
          model: postModel,
          reload: { ok: reload.ok, ms: reload.reloadMs, reloadError: reload.reloadError },
          pre: { via: pre.via ?? null, reused: pre.reused === true, live: pre.live ?? null, owned: beforeOwned },
          post: { ok: post.ok, reused: post.reused === true, via: post.via ?? null, recalledAfterReload, live: liveNow },
          stand: summary.observed.stand,
          switches: summary.setup.switches,
          legacyDamageObserved,
          wheels: {
            ok: wheelWait.ok === true, ms: wheelWait.ms ?? null, reason: wheelWait.reason ?? null,
            rootCount: ws.rootCount ?? null, matched: ws.matched === true, rootDistance: ws.rootDistance ?? null,
            root: ws.root ?? null, wheels: ws.wheels ?? [],
            presentCount: ws.presentCount ?? 0, visibleCount: ws.visibleCount ?? 0,
            pairwiseMin: ws.pairwiseMin ?? null, allPresent: ws.allPresent === true, allVisible: ws.allVisible === true, allDistinct: ws.allDistinct === true,
          },
          limitations: limits,
          problems,
          sourceMap: "core/data/vehicleShotParts.ts:1-16；core/world/vehiclePanels.ts:12-48；render/vehiclePanelDamage.ts:37-48；render/actors.ts:4901-4935,5062-5110,5145-5190；core/systems/garage.ts:171-209,470-520；flows/g2-dev-g2-04.mjs ensureOwnedRentalLive；flows/g2-dev-g2-06.mjs standInFrontOfVehicle；flows/start.mjs waitSceneReady",
          visualEvidence: ["screenshot:01-vehicle-after-reload.png", "screenshot:02-wheels-view.png"],
        };
        addStep(testInfo, "0348 旧存档车辆加载后四轮可见", problems.length ? "failed" : "passed",
          `续档=${reload.ok ? "成功" : "失败"} 车辆=${liveUid ?? "无"}(${postModel ?? "未知车型"}) 续档后召回=${recalledAfterReload ? "是" : "否(已在场/复用)"} 四轮节点=${ws.visibleCount ?? 0}/4 可见 互异=${ws.allDistinct ? "是" : "否"}(最小间距 ${ws.pairwiseMin ?? "无"} 米) 旧存档枪损位=${legacyDamageObserved ? "有" : "无(记 limitation)"} 车头站位=${stand.ok ? "成功" : "失败(记 limitation)"} problems=${problems.join("；") || "无"}`);
      });
    } finally {
      try {
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        if (!page.isClosed()) await shot(page, testInfo, "99-restored.png", "收尾：关闭面板（车辆与场景保持续档后状态）").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
        const cur = await readVehicleLegacyState(page).catch(() => null);
        summary.cleanup = { contextKept: true, locId: cur?.locId ?? null, owned: (cur?.owned ?? []).length, live: (cur?.live ?? []).length };
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (rows[ROW_0348]?.status === "executed") {
      expect(rows[ROW_0348].problems, `0348 四轮可见问题：${(rows[ROW_0348].problems ?? []).join("；") || "无"}`).toEqual([]);
      expect(rows[ROW_0348].reload?.ok ?? false, "0348 续档应成功（reload 就绪）").toBe(true);
      expect(Boolean(rows[ROW_0348].post?.live), "0348 续档后目标车辆应在场景内").toBe(true);
      expect(rows[ROW_0348].wheels?.presentCount ?? 0, "0348 四个车轮节点应全部存在").toBe(4);
      expect(rows[ROW_0348].wheels?.visibleCount ?? 0, "0348 四个车轮节点应全部可见").toBe(4);
      expect(rows[ROW_0348].wheels?.allDistinct ?? false, "0348 四个车轮世界坐标应互异").toBe(true);
      expect(typeof rows[ROW_0348].legacyDamageObserved === "boolean" && Array.isArray(rows[ROW_0348].limitations) && rows[ROW_0348].limitations.length > 0, "0348 应记录旧存档枪损字段/部件开关并写 limitation（无枪损位时不伪造）").toBe(true);
    }
    if (unmetRows.length) {
      addStep(testInfo, "Z 前置未满足汇总", "failed", `前置未满足： 存在未执行行（${unmetRows.map((r) => `${r.id}:${r.kind}:${r.reason}`).join("；")}）`);
    }
    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]);
    expect(rows[ROW_0348]?.status ?? "", "0348 应实际执行").toBe("executed");
    expect(unmetRows, "全部业务行应已执行（多行 spec 不允许跳过行冒充通过）").toEqual([]);
  });
});
