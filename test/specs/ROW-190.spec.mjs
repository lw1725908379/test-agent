/**
 * ROW-190 RN-1127-0196~0198｜室内外上下层桥上桥下各走一段 / 记录穿墙掉地门洞不通 / 迈阿密海滨特区戴面具搜容器销赃取热钱闭环
 * 一句话目的：在迈阿密海滨特区（roam）①运行时扫出室内/室外/桥上/桥下四类合法落点各真实按 W 走一段并校验位移/高度/层/区域；②沿街逐段真实行走采样并尝试真实门洞开门穿门，记录掉地/疑似穿墙/门洞不通异常并附地图位置截图（记录型）；③普通游客按 T 戴面具→搜刮一个普通容器拿可售物品→销赃人面板成交出现待领货款→现金区长按 E 领取热钱使现金增加。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次前置 / 三行独立块：S0 initTestEnv(roam, force, ensureOnFoot) 一次；0196 行走 → 0197 沿街/门洞记录 → 0198 红名搜刮销赃取现闭环；
 *   - 每行独立 data-precondition skip：某行前置不满足只 skip 该行并记 skippedRows，末尾若有 skippedRows 统一 data-precondition skip，不伪造 passed；
 *   - 行走只用真实键盘 W；TP 仅作点位构造 setup（precheckStandPoint + tpToPoint，全部运行时从产品网格/zone/spawns 扫点，不写死坐标），setup 记录在 summary.gm；
 *   - 桥上/桥下按运行时 groundAt 与 surfaceSupportAt(includeGround=false)+isOnElevatedDeck 判定；不写死坐标；
 *   - 0197 为 YC 记录型：不把「零异常」当通过条件，按实际记录异常（掉地/落水/实体重叠疑似穿墙/门洞不通），每个异常附 M 局部地图截图；
 *   - 0198 红名/城内长链非 HP 校验：按 2026-12-17 共性加固在建红名前 beginGodGuard，finally 先恢复身份再 restoreGodGuard 按基线恢复；
 *   - 容器/销赃/现金区全部按产品权威状态轮询（mirrorBox pending→0、背包/容器/现金区 data.cash、fence 面板 DOM 契约），g.act 回执/null 不能代替结算；
 *   - 一次性容器资源按 registryKey/isConsumed/markConsumed 登记，耗尽换下一个（最多 5 个），最后仍无可用 → skipRow(inventory)；
 *   - 证据成对 >1KB：每段行走/门洞/容器/成交/取现前后；result.json 增量中文 steps/shots、[chain] ISO 行首；
 *   - 改逻辑先改注释，注释与代码/assert.json 同步。
 *
 * 业务流（单 test，一次前置）：
 *
 * S0 环境前置（initTestEnv 一次）
 *   前置：test.use({ scene:false, trace:"off" })（selfScene）；页面有 openid 或可由 bundle/RN_SESSION_TOKEN 注入。
 *   动作：initTestEnv(page,"roam",{resetStory:false, force:true, ensureOnFoot:true, testInfo, why:"ROW-190"}) →
 *        ensureScene(roam, 迈阿密) → closeIntro → dismissHintCards → ensureInput(5000) → closePanels。
 *   断言：init.ok / ensureInput.ok 必须为真；失败 → 三行 skipRow(scene/input) + 整链 data-precondition skip。
 *   证据：00-env.png（环境就绪）。
 *   结果：处于 roam 城内、步行状态、输入可用。
 *
 * ── A 组：RN-1127-0196 室内外/桥上/桥下各走一段 ──
 * A1 运行时选点
 *   前置：S0 完成。
 *   动作：discoverWalkSpots(page)：室内=建筑 zone 内 standable/无碰撞/净空≥2.2m；室外=spawns 点无 building/room zone + 净空≥2.5m；
 *        桥上=网格扫描 elevated deck（deck > ground+1.8、非建筑、isOnElevatedDeck=true、standable/无碰撞/净空≥2.2m）；
 *        桥下=同点/邻点底层干地（>waterY+0.2、非建筑/room、standable、isOnElevatedDeck=false、净空≥2.2m）。
 *   断言：四类点均找到否则 skipRow(0196, state)；记录 tried 与坐标（运行时来源）。
 *   证据：无独立截图（各段前后截图见下）。
 * A2 四段真实行走（indoor → outdoor → bridge → under，各 800ms）
 *   前置：A1 四类点就绪。
 *   动作：每段 precheckStandPoint + tpToPoint（setup，summary.gm 记录）→ 写 yaw（forward=(sin,cos)）→ planMoveRunway 按净空收紧按压时长 → guard.act(aliveProbe:true) 内真实按住 W →
 *        回读前后 readLayerPlayerState（x/y/z/groundY/deckY/onDeck/zoneBuilding/grounded/swimming）。每段前/后截 196-<seg>-before/after.png。
 *   断言：① 四段位移均 >0.6m；② 室内/室外/桥下脚底与地面差在 [-0.4,+1.25] 且未游泳/未倒地；
 *        ③ 桥上前后 onDeck=true 且 |Δy|≤1.25m；④ 室内前后 zoneBuilding 相同且非空；⑤ 桥下 after.onDeck=false。
 *   证据：196-indoor-before/after.png、196-outdoor-before/after.png、196-bridge-before/after.png、196-under-before/after.png。
 *   结果：rows[RN-1127-0196]={status:"executed", walkSummary, walk 明细}。
 *
 * ── B 组：RN-1127-0197 沿街逐段行走 + 门洞尝试（记录型）──
 * B1 沿街逐段真实行走与采样
 *   前置：A 组完成。
 *   动作：shot 197-walk-before.png → recordStreetSegments(page,{maxAnchors:3, ms:1200})：从 def.spawns 入口点（不写死坐标）取最多 3 个点，
 *        8 向净空找可走 yaw → precheck/tpToPoint（setup）→ guard.act 内真实按住 W 1200ms，每 120ms 采样 readStreetSample
 *        （x/y/z/groundY/insideSolid/zoneBuilding/swimming/alive）→ 计算位移/掉地样本(y<ground-0.6 或 swimming)/实体重叠样本(circleBlocked 0.12)/卡住 → shot 197-walk-after.png。
 *   断言：街段记录 ≥2 且每条含有限坐标采样；异常分类写入 anomalies（记录型，不判失败）。
 *   证据：197-walk-before.png、197-walk-after.png。
 * B2 门洞真实尝试
 *   前置：B1 完成。
 *   动作：pickDoorTargets(page,{max:2})：pickDoor 全量门过滤 unlocked/无锁且有 zone（跳过已消费门）；shot 197-door-before.png；
 *        每扇门 tryDoorWalkThrough：standAtDoor（TP setup）→ readDoorMenu 选可用 open/toggle 项 → 真实 E（guard.act allowPromptMenu aliveProbe:false）
 *        → 轮询 readDoor.open=true → faceDoor → 真实 W 900ms → 回读位移/zone；不通记 anomaly(type=door-blocked)。shot 197-door-after.png。
 *   断言：门洞尝试 ≥1；每项记录 through(布尔)/moved/zoneBefore/zoneAfter（可通行或记录不通位置，不伪造）。
 *   证据：197-door-before.png、197-door-after.png。
 * B3 异常地图位置截图 + 收尾地图
 *   前置：B1/B2 完成。
 *   动作：对每个 anomaly：openLocalMap（真实 M 键，失败面板 API 兜底并记 via）→ shot 197-anomaly-<n>-<type>-map.png（含玩家位置标记）→ closePanelSafe("map")；
 *        最后再 openLocalMap → shot 197-final-map.png → closePanelSafe("map")。
 *   断言：anomaly 数量可为 0..N（不判零异常）；若存在 anomaly，每项 mapShot 文件存在且 >1KB（missing 列表为空）；rows[RN-1127-0197].status="executed"。
 *   证据：197-final-map.png（异常地图截图存入 shots/summary，按实际数量动态）。
 *
 * ── C 组：RN-1127-0198 戴面具→搜容器→销赃→取现闭环 ──
 * C0 身份归一与守卫
 *   前置：B 组完成；记录 identityBefore（非 civilian 时 GM ensureCivilian setup，记录 summary.gm）。
 *   动作：beginGodGuard(page,{why:"ROW-190"})（本用例不校验 HP/受击/倒地）→ ensureCriminal（真实 T 优先，失败 GM 兜底记录 summary.gm）
 *        → 轮询 readMaskState.identity==="criminal" && masked===true；截 198-masked.png。
 *   断言：identity=="criminal" 且 masked==true；失败 → skipRow(0198, state)。
 *   证据：198-masked.png。
 * C1 搜刮普通容器
 *   前置：C0 红名成功。
 *   动作：shot 198-container-before.png → lootOneSellableContainer(page,{maxProbes:5})：listContainerCandidates 过滤 registryKey/isConsumed 与 city cooldowns，
 *        按远离 city_camera 排序；每个候选 prepareCityLootStand(1.3m) → 菜单「搜索」非 blocked → 真实 E 开柜 → waitBoxKey("city:<id>") → waitPendingZero(pending=0)
 *        → 选可售物品（items-weapons.json price/sell>0，优先 1×1 格）→ 双击格取 1 件（guard.act keepPanels:true）→ 轮询背包增加/容器减少 → markConsumed 登记 → 截 198-container-after.png → closeLootIfOpen。
 *   断言：容器搜刮成功（背包对应物品计数增加≥1、容器件数减少、conserved=true）；无可用容器/无可售物 → skipRow(0198, inventory)。
 *   证据：198-container-before.png、198-container-after.png。
 * C2 销赃人成交
 *   前置：C1 拿到可售物品；当前在 roam。
 *   动作：pickFenceTargets 选带关联现金区的 city_fence；openFencePanel（prepareCityLootStand 1.3m + 真实 E trade）→ 轮询 [data-panel="fence"]/.rn-pc-fence-trade-view 可见 → 读面板先截 198-fence-before.png；
 *        stageFenceGoods：优先点「全选赃物」.rn-pc-fence-select-all，否则双击背包中该物品格（guard.act keepPanels:true）→ 读 .rn-pc-fence-primary 非 disabled 且文本含「完成交易」；
 *        clickFencePrimary 真实点击 → 轮询面板关闭 → waitFenceSettlement 轮询背包物品减少 + 关联 cashZone.data.cash 增加（待领货款）→ 截 198-fence-after.png。
 *   断言：成交后关联现金区 data.cash > 成交前（待领货款出现）且背包该物品减少；面板/按钮前置失败按 input skip，服务端未结算记失败不伪造。
 *   证据：198-fence-before.png、198-fence-after.png。
 * C3 现金区领取热钱
 *   前置：C2 成交产生待领货款；记录 cashBeforeClaim 与 cashZoneBeforeClaim。
 *   动作：prepareCashMenuStand(cashTarget,requireMenu:true,menuPredicate 现金/拿走现金) → shot 198-cash-before.png →
 *        holdCashClaim：guard.act(allowPromptMenu:true,aliveProbe:false) 内按住 E，每 120ms 读 economy/action/cashZone，等 collect 动作完成+现金增加+现金区余额下降（≤8s）→ 松 E → shot 198-cash-after.png。
 *   断言：领取后 cashAfter > cashBeforeClaim；现金区余额 zoneAfter.cash < zoneBeforeClaim.cash。
 *   证据：198-cash-before.png、198-cash-after.png。
 *
 * Z 收尾（finally 必跑）
 *   动作：closeLootIfOpen/closePanelSafe("fence")/closePanels → 若身份与 identityBefore 不同 restoreIdentity(identityBefore) → restoreGodGuard(page, godGuard)（先恢复身份再恢复锁血基线）→ 截 198-restored.png → attach(steps)+result.json。
 *   断言：若有 skippedRows → 统一 data-precondition skip；否则：三行 rows status=executed（A 组断言见各段）、skippedRows=[]、证据截图完整性 badShots=[]；全部断言在 finally 后统一执行。
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：initTestEnv(roam) 失败 / ensureScene 不通过。
 *   - state：四类行走点缺失或某段 setup 失败（walk spots 未找到）；无无锁门/门洞站位失败（门洞前置）；无法建立红名（identity 无法建立 criminal）；无带现金区的销赃人/现金区菜单不可用（fence/cash 前置）。
 *   - inventory：容器候选耗尽或无新鲜可售容器/无可售物品（容器资源预算耗尽）。
 *   - input：ensureInput 失败；行走/开门/点击面板/长按 E 被遮挡或未进入动作（input 门禁未生效）。
 *
 * 资源预算：一次性容器资源按 registryKey(page,"container",id) 与 boxKey 登记（isConsumed 过滤、用后 markConsumed）；耗尽 → skipRow(inventory)；
 *          summary 记录 tried 候选与消耗登记；无 GM 物品/发枪/刷敌，仅 TP 点位构造（summary.gm）与锁血守卫/身份恢复（finally）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应；异常地图截图按实际数量另存 shots/summary）：
 *   00-env.png、196-indoor-before.png、196-indoor-after.png、196-outdoor-before.png、196-outdoor-after.png、
 *   196-bridge-before.png、196-bridge-after.png、196-under-before.png、196-under-after.png、
 *   197-walk-before.png、197-walk-after.png、197-door-before.png、197-door-after.png、197-final-map.png、
 *   198-masked.png、198-container-before.png、198-container-after.png、198-fence-before.png、198-fence-after.png、
 *   198-cash-before.png、198-cash-after.png、198-restored.png
 *
 * 断言顺序：每步动作前后先截图/落盘 → finally 收尾恢复 → 若有 skippedRows 统一 skip → 证据完整性（badShots=[]）→ A1..N 硬断言（只读产品权威状态/DOM 契约；文案只 info）。
 * 预期耗时：5–8 分钟（初始进城 60–120s；四段行走+TP 40–60s；沿街3段+门洞2扇 60–90s；开柜 1–3 次 10–25s/次+销赃15–25s+取现10–20s；test.setTimeout 1200s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { loadEnv } from "../env.mjs";
import { readGameSession, readSessionBundle, ensureRealmJoined } from "../flows/session.mjs";
import { ensureScene } from "../flows/stand.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { dismissHintCards } from "../flows/security-case.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { closePanels } from "../flows/identity.mjs";
import { closeLootIfOpen } from "../flows/multi-option.mjs";
import { readMaskState, ensureCriminal, ensureCivilian, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { openLocalMap, closePanelSafe } from "../flows/b01-dev-b01-12.mjs";
import { registryKey, markConsumed } from "../flows/resource-budget.mjs";
import {
  discoverWalkSpots, walkLayerSegment, recordStreetSegments, pickDoorTargets, tryDoorWalkThrough,
  lootOneSellableContainer, pickFenceTargets, openFencePanel, stageFenceGoods,
  clickFencePrimary, waitFenceSettlement, readCashZoneState, readEconomySnapshot, prepareCashMenuStand,
  holdCashClaim,
} from "../flows/b02-dev-b02-10.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";

const CASE_ID = "ROW-190";
const CASE_IDS = ["RN-1127-0196", "RN-1127-0197", "RN-1127-0198"];
const WALK_SEGS = ["indoor", "outdoor", "bridge", "under"];
const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-B02-10", rows: {}, observed: {}, gm: [],
  legacyCsvDiff: {
    doorRecord: "0197 为记录型（YC）：按实际记录异常与门洞通行情况，不把「无异常」当通过门槛",
    cashClaim: "现金区领取热钱按 cashSettlement.ts：成交后货款进现金区 ledger（data.cash），长按 E 0.75s/步领取，非成交即加现金",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0196~0198｜室内外上下层桥上桥下各走一段 / 记录穿墙掉地门洞不通 / 迈阿密海滨特区戴面具搜容器销赃取热钱闭环",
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
const skipRow = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "skipped", kind, reason };
  if (!skippedRows.includes(id)) skippedRows.push(id);
  addStep(testInfo, `${id} 跳过`, "skipped", `data-precondition(${kind}): ${reason}`);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-190｜迈阿密城内行走抽样与红名搜刮销赃取现闭环", () => {
  test("RN-1127-0196~0198｜室内外上下层桥上桥下各走一段 / 记录穿墙掉地门洞不通 / 迈阿密海滨特区戴面具搜容器销赃取热钱闭环", async ({ game }, testInfo) => {
    test.setTimeout(1_200_000);
    const { page } = game;
    saveResult(testInfo);
    const obs = {
      init: null, spots: null, walk: {}, walkSummary: null, street: null, doorAttempts: [],
      anomalies: [], mapFinal: null, mask: null, container: null, fence: null, stage: null,
      deal: null, claim: null, identityBefore: null, identityRestore: null, godGuard: null,
    };
    summary.observed = obs;
    let godGuard = null;
    let identityBefore = null;
    try {
      await test.step("S0 环境前置", async () => {
        const init = await initTestEnv(page, "roam", { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
        obs.init = { ok: init.ok, scene: init.scene?.how ?? null, sceneMs: init.scene?.ms ?? null, reason: init.reason ?? null };
        addStep(testInfo, "S0 环境初始化", init.ok ? "passed" : "failed", `进入迈阿密成功=${init.ok ? "是" : "否"}；方式=${obs.init.scene ?? "无"}；原因=${obs.init.reason ?? "无"}${init.firstFailure ? `（首次=${init.firstFailure}；会话归州恢复=${init.recover?.ok ? "成功" : init.recover?.reason ?? "无"}）` : ""}`);
        if (!init.ok) {
          for (const id of CASE_IDS) skipRow(testInfo, id, "scene", `initTestEnv(roam) 失败（${init.reason ?? "unknown"}${init.firstFailure ? `；首次=${init.firstFailure}` : ""}）`);
          await attachSteps(testInfo);
          throw new Error(`data-precondition: 环境初始化失败（scene：${init.reason ?? "unknown"}${init.firstFailure ? `；首次=${init.firstFailure}` : ""}）`);
        }
        await ensureScene(page, { test, testInfo, locId: "roam", nameIncludes: "迈阿密", reason: CASE_ID });
        await closeIntro(page);
        await dismissHintCards(page, { timeoutMs: 1_800 }).catch(() => 0);
        const ub = await ensureInput(page, { timeoutMs: 5_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        addStep(testInfo, "S0 输入可用", ub.ok ? "passed" : "failed", `输入可用=${ub.ok ? "是" : "否"}；原因=${ub.reason ?? "无"}`);
        if (!ub.ok) {
          for (const id of CASE_IDS) skipRow(testInfo, id, "input", `ensureInput 失败（${ub.reason ?? "unknown"}）`);
          await attachSteps(testInfo);
          throw new Error(`data-precondition: 输入被阻塞（input：${ub.reason ?? "unknown"}）`);
        }
        for (const id of ["map", "fence", "inventory"]) await closePanelSafe(page, id).catch(() => ({ ok: false }));
        await closePanels(page).catch(() => undefined);
        await shot(page, testInfo, "00-env.png", "迈阿密城内环境就绪");
      });

      await test.step("A 组：RN-1127-0196 室内外/桥上/桥下各走一段", async () => {
        const spots = await discoverWalkSpots(page);
        obs.spots = {
          ok: spots.ok, reason: spots.reason ?? null, tried: spots.tried ?? null,
          spots: WALK_SEGS.reduce((acc, k) => {
            if (spots[k]?.point) acc[k] = { point: spots[k].point, moveYaw: spots[k].moveYaw, clearance: spots[k].clearance, source: spots[k].source ?? null, zoneId: spots[k].zoneId ?? null, deckY: spots[k].deckY ?? null, groundY: spots[k].groundY ?? null };
            return acc;
          }, {}),
        };
        addStep(testInfo, "0196 行走落点扫描", spots.ok ? "passed" : "failed",
          `四类点齐全=${spots.ok ? "是" : "否"}；原因=${spots.reason ?? "无"}；室内=${spots.indoor?.point ? `${spots.indoor.point.x},${spots.indoor.point.z}` : "无"}；室外=${spots.outdoor?.point ? `${spots.outdoor.point.x},${spots.outdoor.point.z}` : "无"}；桥上=${spots.bridge?.point ? `${spots.bridge.point.x},${spots.bridge.point.z}` : "无"}；桥下=${spots.under?.point ? `${spots.under.point.x},${spots.under.point.z}` : "无"}`);
        if (!spots.ok) {
          skipRow(testInfo, "RN-1127-0196", "state", `四类行走落点未全部找到（${spots.reason ?? "unknown"}）`);
          return;
        }
        let setupFail = null;
        for (const seg of WALK_SEGS) {
          await shot(page, testInfo, `196-${seg}-before.png`, `0196 ${seg} 行走前`);
          const res = await walkLayerSegment(page, spots[seg], { testInfo, segment: seg, wantMs: 800 });
          obs.walk[seg] = {
            ok: res.ok, reason: res.reason ?? null, moved: res.moved ?? null,
            groundDeltaBefore: res.groundDeltaBefore ?? null, groundDeltaAfter: res.groundDeltaAfter ?? null,
            layerDeltaAfter: res.layerDeltaAfter ?? null,
            startOnDeck: res.startOnDeck ?? null, endOnDeck: res.endOnDeck ?? null,
            before: res.before ? { x: +res.before.x.toFixed(2), y: +res.before.y.toFixed(2), z: +res.before.z.toFixed(2), groundY: res.before.groundY, deckY: res.before.deckY, onDeck: res.before.onDeck, zoneBuilding: res.before.zoneBuilding, grounded: res.before.grounded, swimming: res.before.swimming, alive: res.before.alive } : null,
            after: res.after ? { x: +res.after.x.toFixed(2), y: +res.after.y.toFixed(2), z: +res.after.z.toFixed(2), groundY: res.after.groundY, deckY: res.after.deckY, onDeck: res.after.onDeck, zoneBuilding: res.after.zoneBuilding, grounded: res.after.grounded, swimming: res.after.swimming, alive: res.after.alive } : null,
            spot: res.spot ? { point: res.spot.point, moveYaw: res.spot.moveYaw, clearance: res.spot.clearance } : null,
          };
          if (res.spot?.point) summary.gm.push({ action: `TP 点位(setup walk ${seg})`, point: res.spot.point, ok: true });
          if (String(res.reason ?? "").startsWith("guard:") || String(res.reason ?? "").startsWith("precheck:") || String(res.reason ?? "").startsWith("tp:") || String(res.reason ?? "").startsWith("clearance:") || res.reason === "state-unreadable") {
            if (!setupFail) setupFail = `${seg}:${res.reason}`;
          }
          await shot(page, testInfo, `196-${seg}-after.png`, `0196 ${seg} 行走后`);
          addStep(testInfo, `0196 ${seg} 真实行走`, res.ok ? "passed" : "failed",
            `位移=${res.moved ?? "无"}米；地面差前=${res.groundDeltaBefore ?? "无"}；地面差后=${res.groundDeltaAfter ?? "无"}；高架层前=${res.startOnDeck ? "是" : "否"}；高架层后=${res.endOnDeck ? "是" : "否"}；原因=${res.reason ?? "无"}`);
        }
        if (setupFail) {
          skipRow(testInfo, "RN-1127-0196", setupFail.startsWith("guard:") ? "input" : "state", `行走段前置失败（${setupFail}）`);
          return;
        }
        const segs = WALK_SEGS.map((k) => obs.walk[k]).filter(Boolean);
        const movedList = segs.map((s) => Number(s.moved ?? 0));
        const groundDeltas = ["indoor", "outdoor", "under"].map((k) => obs.walk[k]?.groundDeltaAfter).filter((v) => Number.isFinite(Number(v))).map(Number);
        const indoor = obs.walk.indoor;
        const bridge = obs.walk.bridge;
        const under = obs.walk.under;
        obs.walkSummary = {
          minMoved: movedList.length ? +Math.min(...movedList).toFixed(2) : 0,
          minGroundDelta: groundDeltas.length ? +Math.min(...groundDeltas).toFixed(2) : -99,
          maxGroundDelta: groundDeltas.length ? +Math.max(...groundDeltas).toFixed(2) : 99,
          indoorSameZone: Boolean(indoor?.after?.zoneBuilding && indoor.after.zoneBuilding === indoor.before?.zoneBuilding),
          bridgeOnDeck: Boolean(bridge?.startOnDeck === true && bridge?.endOnDeck === true),
          bridgeLayerDelta: Math.abs(Number(bridge?.layerDeltaAfter ?? 99)),
          underOnDeckAfter: under?.endOnDeck === true,
          groundAliveOk: ["indoor", "outdoor", "under"].every((k) => obs.walk[k]?.after?.alive === true && obs.walk[k]?.after?.swimming !== true),
        };
        summary.rows["RN-1127-0196"] = { status: "executed", walkSummary: obs.walkSummary, walk: obs.walk };
        saveResult(testInfo);
      });

      await test.step("B 组：RN-1127-0197 沿街逐段行走 + 门洞尝试记录", async () => {
        await shot(page, testInfo, "197-walk-before.png", "0197 沿街行走前");
        const street = await recordStreetSegments(page, { testInfo, maxAnchors: 3, ms: 1200 });
        await shot(page, testInfo, "197-walk-after.png", "0197 沿街行走后");
        obs.street = {
          ok: street.ok, anchors: street.anchors ?? 0,
          segments: (street.segments ?? []).map((s) => ({ ...s, anchor: s.anchor ? { key: s.anchor.key, x: s.anchor.x, z: s.anchor.z, moveYaw: s.anchor.moveYaw, clear: s.anchor.clear } : null })),
        };
        for (const seg of street.segments ?? []) {
          if (seg.anchor?.key) summary.gm.push({ action: "TP 点位(setup street anchor)", source: seg.anchor.key, point: { x: seg.anchor.x, z: seg.anchor.z }, ok: true });
        }
        const anomalies = [...(street.anomalies ?? [])];
        addStep(testInfo, "0197 沿街逐段行走记录", street.ok ? "passed" : "failed",
          `街段数=${street.segments?.length ?? 0}；锚点数=${street.anchors ?? 0}；异常数=${anomalies.length}；段明细=${(street.segments ?? []).map((s) => `段${s.index}:位移${s.moved ?? "无"}米/采样${s.sampleCount ?? 0}/卡住${s.stuck ? "是" : "否"}`).join("；") || "无"}`);

        await shot(page, testInfo, "197-door-before.png", "0197 门洞尝试前");
        const picked = await pickDoorTargets(page, { max: 2 });
        const attempts = [];
        if (picked.ok) {
          for (const door of picked.doors) {
            const att = await tryDoorWalkThrough(page, door, { testInfo });
            attempts.push({ ...att, regKey: door.regKey ?? null });
            if (att?.posBefore) summary.gm.push({ action: "standAtDoor/tryDoorCandidates(setup)", doorId: door.doorId, point: att.posBefore, ok: true });
            if (att?.through) {
              if (door.regKey) markConsumed(door.regKey, { doorId: door.doorId, at: new Date().toISOString(), purpose: "ROW-190-door-walkthrough" });
            } else if (att?.ok) {
              anomalies.push({
                type: "door-blocked", doorId: door.doorId, zone: door.zone ?? null,
                reason: `门洞不通（${att.reason ?? "moved-too-short"}）`,
                x: att.posBefore?.x ?? door.x ?? null, z: att.posBefore?.z ?? door.z ?? null, y: att.posBefore?.y ?? null,
              });
            }
          }
        }
        obs.doorAttempts = attempts.map((a) => ({
          ok: a.ok, through: a.through === true, moved: a.moved ?? null, reason: a.reason ?? null,
          info: a.info ?? null, pressed: a.pressed === true,
          menu: a.menu ?? null, opt: a.opt ?? null,
          before: a.before ? { open: a.before.open, unlocked: a.before.unlocked, lock: a.before.lock } : null,
          afterOpen: a.afterOpen ? { open: a.afterOpen.open, unlocked: a.afterOpen.unlocked } : null,
          zoneBefore: a.zoneBefore ?? null, zoneAfter: a.zoneAfter ?? null,
          posBefore: a.posBefore ?? null, posAfter: a.posAfter ?? null,
        }));
        await shot(page, testInfo, "197-door-after.png", "0197 门洞尝试后");
        addStep(testInfo, "0197 门洞真实尝试", picked.ok ? "passed" : "failed",
          `候选门数=${picked.total ?? 0}；可尝试无锁门=${picked.doors?.length ?? 0}；尝试数=${attempts.length}；明细=${attempts.map((a) => `${a.info?.doorId ?? "?"}:${a.through ? "可通行" : "不通(" + (a.reason ?? "?") + ")"}位移${a.moved ?? "无"}米`).join("；") || "无"}`);
        if (!picked.ok) {
          obs.anomalies = anomalies;
          obs.streetSummary = { segments: street.segments?.length ?? 0, doorAttempts: attempts.length, anomalies: anomalies.length, anomalyShotsMissing: ["skipped-door-targets"] };
          skipRow(testInfo, "RN-1127-0197", "state", `无可用无锁门可尝试（${picked.reason ?? "unknown"}）`);
          return;
        }

        for (let i = 0; i < anomalies.length; i += 1) {
          const a = anomalies[i];
          const opened = await openLocalMap(page, { testInfo }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
          if (opened.ok) {
            const shotName = `197-anomaly-${i + 1}-${a.type}-map.png`;
            await shot(page, testInfo, shotName, `0197 异常${i + 1}（${a.type}）地图位置`);
            a.mapShot = shotName;
            a.mapVia = opened.via ?? null;
            await closePanelSafe(page, "map").catch(() => ({ ok: false }));
          } else {
            a.mapShot = null;
            a.mapError = opened.reason ?? "map-open-failed";
          }
        }
        const finalOpened = await openLocalMap(page, { testInfo }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
        if (finalOpened.ok) {
          await shot(page, testInfo, "197-final-map.png", "0197 沿街/门洞记录后最终地图位置");
          obs.mapFinal = { ok: true, via: finalOpened.via ?? null };
          await closePanelSafe(page, "map").catch(() => ({ ok: false }));
        } else {
          obs.mapFinal = { ok: false, reason: finalOpened.reason ?? "map-open-failed" };
        }
        obs.anomalies = anomalies;
        const anomalyShotsMissing = anomalies.filter((a) => !a.mapShot || !shots.some((s) => s.name === a.mapShot && s.size > 1_000)).map((a) => `${a.type}:${a.doorId ?? `seg${a.segment ?? "?"}`}`);
        const finiteSeg = (street.segments ?? []).every((s) => !s.start || (Number.isFinite(Number(s.start.x)) && Number.isFinite(Number(s.start.z))));
        obs.streetSummary = {
          segments: street.segments?.length ?? 0, finiteSeg,
          doorAttempts: attempts.length, throughCount: attempts.filter((a) => a.through).length,
          anomalies: anomalies.length, anomalyShotsMissing,
        };
        addStep(testInfo, "0197 异常地图截图与汇总", anomalyShotsMissing.length ? "failed" : "passed",
          `异常数=${anomalies.length}；缺少地图截图=${anomalyShotsMissing.join("、") || "无"}；最终地图=${obs.mapFinal?.ok ? "已截" : "失败"}`);
        summary.rows["RN-1127-0197"] = {
          status: "executed",
          streetSummary: obs.streetSummary,
          segments: obs.street.segments,
          doors: obs.doorAttempts,
          anomalies,
          legacyCsvNote: summary.legacyCsvDiff.doorRecord,
        };
        saveResult(testInfo);
      });

      await test.step("C 组：RN-1127-0198 戴面具→搜容器→销赃→取现闭环", async () => {
        const beforeMask = await readMaskState(page).catch(() => null);
        identityBefore = beforeMask?.identity ?? "civilian";
        obs.identityBefore = identityBefore;
        if (identityBefore !== "civilian") {
          const civ = await ensureCivilian(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
          summary.gm.push({ action: "ensureCivilian(GM setup)", ok: civ.ok === true, method: civ.method ?? null, from: identityBefore });
          if (!civ.ok) {
            skipRow(testInfo, "RN-1127-0198", "state", `无法复位普通游客前置（${civ.reason ?? "unknown"}）`);
            return;
          }
        }
        godGuard = await beginGodGuard(page, { why: CASE_ID }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
        obs.godGuard = godGuard;
        summary.gm.push({ action: "beginGodGuard", ok: godGuard?.ok !== false, before: godGuard?.before ?? null, after: godGuard?.after ?? null });
        testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard?.before ?? "?"} after=${godGuard?.after ?? "?"} ok=${godGuard?.ok}（仅防城内红名长链被击倒，不参与断言）` });

        const crim = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        if (crim.method && /gm/i.test(String(crim.method))) summary.gm.push({ action: "ensureCriminal(GM fallback)", method: crim.method });
        const maskWait = await pollUntil(() => readMaskState(page), (s) => Boolean(s && s.identity === "criminal" && s.masked === true), {
          timeoutMs: 10_000, pollMs: 250, label: "mask-criminal", log: false,
        });
        const maskState = maskWait.value ?? (await readMaskState(page));
        obs.mask = { ok: Boolean(crim.ok && maskState?.identity === "criminal" && maskState?.masked === true), method: crim.method ?? null, identity: maskState?.identity ?? null, masked: maskState?.masked === true, reason: crim.reason ?? null };
        await shot(page, testInfo, "198-masked.png", "按 T 戴面具成为红名后");
        addStep(testInfo, "0198 戴面具成为红名", obs.mask.ok ? "passed" : "failed",
          `身份=${obs.mask.identity ?? "无"}；已戴面具=${obs.mask.masked ? "是" : "否"}；方式=${obs.mask.method ?? "无"}；原因=${obs.mask.reason ?? "无"}`);
        if (!obs.mask.ok) {
          skipRow(testInfo, "RN-1127-0198", "state", `红名身份无法建立（identity=${obs.mask.identity ?? "无"} masked=${obs.mask.masked}）`);
          return;
        }

        await shot(page, testInfo, "198-container-before.png", "0198 搜刮普通容器前");
        const loot = await lootOneSellableContainer(page, { testInfo, maxProbes: 5 });
        obs.container = loot.ok ? { ok: true, container: loot.container, boxKey: loot.boxKey, pick: loot.pick, before: loot.before, after: loot.after, conserved: loot.conserved, tried: loot.tried } : { ok: false, reason: loot.reason, tried: loot.tried, candidates: loot.candidates };
        await shot(page, testInfo, "198-container-after.png", "0198 搜刮普通容器拿到物品后");
        await closeLootIfOpen(page).catch(() => false);
        addStep(testInfo, "0198 搜刮普通容器", loot.ok ? "passed" : "failed",
          `容器=${loot.container?.id ?? "无"}；物品=${loot.pick?.id ?? "无"}（${loot.pick?.name ?? "无"}）；背包件数前=${loot.before?.bagCount ?? "无"}；背包件数后=${loot.after?.bagCount ?? "无"}；容器件数前=${loot.before?.boxUnits ?? "无"}；容器件数后=${loot.after?.boxUnits ?? "无"}；守恒=${loot.conserved ? "是" : "否"}；尝试=${(loot.tried ?? []).map((t) => `${t.id}:${t.reason}`).join("、") || "无"}；原因=${loot.reason ?? "无"}`);
        if (!loot.ok) {
          skipRow(testInfo, "RN-1127-0198", "inventory", `无可用可售容器（${loot.reason ?? "unknown"}，候选=${loot.candidates ?? "无"}）`);
          return;
        }

        const targets = await pickFenceTargets(page);
        const fence = (targets.fences ?? []).find((f) => f.cashZoneId && (targets.cash ?? []).some((c) => c.id === f.cashZoneId));
        if (!fence) {
          skipRow(testInfo, "RN-1127-0198", "state", `无可用的销赃人+现金区（fences=${targets.fences?.length ?? 0} cash=${targets.cash?.length ?? 0}）`);
          return;
        }
        const cashId = fence.cashZoneId;
        const cashTarget = (targets.cash ?? []).find((c) => c.id === cashId) ?? null;
        const opened = await openFencePanel(page, fence, { testInfo });
        obs.fence = { ok: opened.ok, fence, cashId, menu: opened.menu ?? null, reason: opened.reason ?? null };
        if (!opened.ok) {
          skipRow(testInfo, "RN-1127-0198", "input", `销赃面板打不开（${opened.reason ?? "unknown"}）`);
          return;
        }
        await shot(page, testInfo, "198-fence-before.png", "0198 销赃面板打开（待售前）");
        const staged = await stageFenceGoods(page, { testInfo, itemId: loot.pick.id });
        obs.stage = { ok: staged.ok, reason: staged.reason ?? null, actions: staged.actions ?? [], state: staged.state ? { primary: staged.state.primary, selectAll: staged.state.selectAll, staged: staged.state.staged, summary: staged.state.summary, payout: staged.state.payout } : null };
        addStep(testInfo, "0198 销赃待售物品选择", staged.ok ? "passed" : "failed",
          `主按钮=${staged.state?.primary?.text ?? "无"}；主按钮禁用=${staged.state?.primary?.disabled ? "是" : "否"}；待售格数=${staged.state?.staged?.length ?? 0}；动作=${(staged.actions ?? []).join("、") || "无"}；原因=${staged.reason ?? "无"}`);
        if (!staged.ok) {
          skipRow(testInfo, "RN-1127-0198", "input", `销赃物品未能加入待售或完成交易按钮不可用（${staged.reason ?? "unknown"}）`);
          await closePanelSafe(page, "fence").catch(() => ({ ok: false }));
          return;
        }
        const zoneBefore = await readCashZoneState(page, cashId);
        const ecoBeforeDeal = await readEconomySnapshot(page);
        const itemBefore = Number(ecoBeforeDeal?.counts?.[loot.pick.id] ?? 0);
        const clicked = await clickFencePrimary(page, { testInfo });
        let settled = { ok: false, reason: clicked.reason ?? "not-clicked", eco: null, zone: null };
        if (clicked.ok) {
          settled = await waitFenceSettlement(page, {
            cashZoneId: cashId, itemId: loot.pick.id,
            itemBefore, cashBefore: Number(zoneBefore?.data?.cash ?? 0),
          });
        }
        const zoneAfterDeal = settled.zone ?? (await readCashZoneState(page, cashId));
        await shot(page, testInfo, "198-fence-after.png", "0198 销赃成交后（待领货款）");
        obs.deal = {
          clicked: clicked.ok === true, panelClosed: clicked.ok === true,
          clickReason: clicked.reason ?? null,
          primary: clicked.before?.primary ?? null,
          summary: clicked.before?.summary ?? [],
          zoneBefore: zoneBefore ? { id: cashId, cash: zoneBefore.data.cash, owners: zoneBefore.data.owners, byOwner: zoneBefore.data.byOwner } : null,
          zoneAfter: zoneAfterDeal ? { id: cashId, cash: zoneAfterDeal.data.cash, owners: zoneAfterDeal.data.owners, byOwner: zoneAfterDeal.data.byOwner } : null,
          settled: settled.ok === true, settleReason: settled.reason ?? null,
          itemId: loot.pick.id, itemBefore, itemAfter: Number(settled.eco?.counts?.[loot.pick.id] ?? 0),
        };
        addStep(testInfo, "0198 销赃成交与待领货款", settled.ok ? "passed" : "failed",
          `点击成交=${clicked.ok ? "是" : "否"}；待领货款前=${obs.deal.zoneBefore?.cash ?? "无"}；待领货款后=${obs.deal.zoneAfter?.cash ?? "无"}；物品持有前=${itemBefore}；物品持有后=${obs.deal.itemAfter}；结算=${settled.ok ? "是" : "否"}；原因=${clicked.reason ?? settled.reason ?? "无"}`);

        if (!settled.ok) {
          summary.rows["RN-1127-0198"] = { status: "executed", mask: obs.mask, container: obs.container, deal: obs.deal, claim: null };
          return;
        }
        if (!cashTarget) {
          skipRow(testInfo, "RN-1127-0198", "state", `销赃人关联现金区目标不可用（cashId=${cashId}）`);
          return;
        }

        const preparedCash = await prepareCashMenuStand(page, cashTarget, { testInfo, reason: "ROW-190-cash" }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        if (!preparedCash.ok) {
          skipRow(testInfo, "RN-1127-0198", "input", `现金区站位/菜单未就绪（${preparedCash.reason ?? "unknown"}）`);
          return;
        }
        const cashBeforeClaim = Number((await readEconomySnapshot(page))?.cash ?? 0);
        const zoneBeforeClaim = await readCashZoneState(page, cashId);
        await shot(page, testInfo, "198-cash-before.png", "0198 现金区领取热钱前");
        const claim = await holdCashClaim(page, {
          testInfo, cashZoneId: cashId, cashBefore: cashBeforeClaim, timeoutMs: 8_000,
        });
        await shot(page, testInfo, "198-cash-after.png", "0198 现金区领取热钱后");
        obs.claim = {
          ok: claim.ok, reason: claim.reason ?? null,
          cashBefore: cashBeforeClaim, cashAfter: claim.cashAfter,
          zoneBefore: zoneBeforeClaim ? { cash: zoneBeforeClaim.data.cash, owners: zoneBeforeClaim.data.owners } : null,
          zoneAfter: claim.zoneAfter ? { cash: claim.zoneAfter.data.cash, owners: claim.zoneAfter.data.owners } : null,
          actionSeen: claim.actionSeen ?? null,
          samples: claim.samples ?? [],
          menu: preparedCash.menu ?? null,
        };
        addStep(testInfo, "0198 现金区领取热钱", claim.ok ? "passed" : "failed",
          `领取前现金=${cashBeforeClaim}；领取后现金=${claim.cashAfter ?? "无"}；现金区前=${zoneBeforeClaim?.data?.cash ?? "无"}；现金区后=${claim.zoneAfter?.data?.cash ?? "无"}；动作=${claim.actionSeen?.kind ?? "无"}；原因=${claim.reason ?? "无"}`);
        summary.rows["RN-1127-0198"] = {
          status: "executed",
          mask: obs.mask,
          container: { id: loot.container?.id, itemId: loot.pick?.id, conserved: loot.conserved, before: loot.before, after: loot.after },
          fence: { id: fence.id, cashZoneId: cashId },
          deal: obs.deal,
          claim: obs.claim,
          note: summary.legacyCsvDiff.cashClaim,
        };
        saveResult(testInfo);
      });
    } finally {
      try {
        await closeLootIfOpen(page).catch(() => false);
        await closePanelSafe(page, "fence").catch(() => ({ ok: false }));
        await closePanelSafe(page, "map").catch(() => ({ ok: false }));
        if (obs.godGuard) {
          const curMask = await readMaskState(page).catch(() => null);
          const curIdentity = curMask?.identity ?? null;
          if (identityBefore && curIdentity && curIdentity !== identityBefore) {
            const restored = await restoreIdentity(page, identityBefore).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 140) }));
            obs.identityRestore = { ok: restored?.ok !== false, from: curIdentity, to: identityBefore, method: restored?.method ?? null };
            addStep(testInfo, "Z 收尾恢复身份", restored?.ok !== false ? "passed" : "failed", `恢复前身份=${curIdentity}；目标身份=${identityBefore}；方式=${restored?.method ?? "无"}`);
          } else {
            obs.identityRestore = { ok: true, from: curIdentity, to: identityBefore, method: "already" };
            addStep(testInfo, "Z 收尾恢复身份", "passed", `恢复前身份=${curIdentity ?? "无"}；目标身份=${identityBefore ?? "无"}；方式=无需恢复`);
          }
          const gr = await restoreGodGuard(page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 140) }));
          godGuard = null;
          obs.godGuardRestore = { ok: gr?.ok !== false, before: gr?.before ?? null, after: gr?.after ?? null, method: gr?.method ?? gr?.action ?? null };
          addStep(testInfo, "Z 收尾恢复锁血守卫", gr?.ok !== false ? "passed" : "failed", `恢复后锁血=${gr?.after ?? "未知"}；方式=${gr?.method ?? gr?.action ?? "无"}`);
        }
        await closePanels(page).catch(() => undefined);
        await shot(page, testInfo, "198-restored.png", "收尾恢复身份与锁血基线后");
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
    const ws = obs.walkSummary ?? {};
    expect(obs.spots?.ok, "四类行走落点应全部找到（室内/室外/桥上/桥下）").toBe(true); // A1
    expect(Number(ws.minMoved ?? 0), "四段行走位移最小值应 >0.6 米").toBeGreaterThan(0.6); // A2
    expect(Number(ws.minGroundDelta ?? -99), "室内/室外/桥下脚底相对地面高度最小值应 ≥ -0.4 米（无穿地）").toBeGreaterThanOrEqual(-0.4); // A3
    expect(Math.abs(Number(ws.maxGroundDelta ?? 99)), "室内/室外/桥下脚底相对地面高度最大值应 ≤1.25 米（无悬空）").toBeLessThanOrEqual(1.25); // A4
    expect(ws.groundAliveOk, "室内/室外/桥下行走后应存活且未落水游泳").toBe(true); // A5
    expect(ws.bridgeOnDeck, "桥上行走前后应保持在高架桥面层（isOnElevatedDeck=true）").toBe(true); // A6
    expect(Math.abs(Number(ws.bridgeLayerDelta ?? 99)), "桥上行走前后高度变化应 ≤1.25 米").toBeLessThanOrEqual(1.25); // A7
    expect(ws.indoorSameZone, "室内行走前后应仍位于同一建筑 zone 内").toBe(true); // A8
    expect(ws.underOnDeckAfter, "桥下行走后不应被判定为高架桥面层").toBe(false); // A9
    expect(summary.rows?.["RN-1127-0196"]?.status, "RN-1127-0196 行状态应为 executed").toBe("executed"); // A10

    const ss = obs.streetSummary ?? {};
    expect(Number(ss.segments ?? 0), "沿街行走应记录 ≥2 条街段").toBeGreaterThanOrEqual(2); // A11
    expect(ss.finiteSeg, "沿街记录各段坐标应有限").toBe(true); // A12
    expect(Number(ss.doorAttempts ?? 0), "应至少尝试 1 次门洞通行").toBeGreaterThanOrEqual(1); // A13
    expect(ss.anomalyShotsMissing ?? ["未记录"], "每个记录异常（掉地/疑似穿墙/门洞不通）均应附地图位置截图").toEqual([]); // A14
    expect(obs.mapFinal?.ok, "最终地图位置截图应成功打开局部地图").toBe(true); // A15
    expect(summary.rows?.["RN-1127-0197"]?.status, "RN-1127-0197 行状态应为 executed（记录型不断言零异常）").toBe("executed"); // A16

    expect(obs.mask?.identity, "戴面具后身份应为 criminal").toBe("criminal"); // A17
    expect(obs.mask?.masked, "戴面具后 masked 应为 true").toBe(true); // A18
    expect(obs.container?.conserved, "搜刮容器取物前后应满足背包+容器守恒").toBe(true); // A19
    expect(Number(obs.container?.after?.bagCount ?? 0), "搜刮后背包对应物品计数应增加 ≥1").toBeGreaterThan(Number(obs.container?.before?.bagCount ?? 0)); // A20
    expect(Number(obs.deal?.itemAfter ?? 99) < Number(obs.deal?.itemBefore ?? 0), "销赃成交后背包对应物品计数应减少").toBe(true); // A21
    expect(Number(obs.deal?.zoneAfter?.cash ?? 0), "销赃成交后关联现金区待领货款应增加（>成交前）").toBeGreaterThan(Number(obs.deal?.zoneBefore?.cash ?? 0)); // A22
    expect(Number(obs.claim?.cashAfter ?? 0), "现金区领取热钱后随身现金应增加（>领取前）").toBeGreaterThan(Number(obs.claim?.cashBefore ?? 0)); // A23
    expect(Number(obs.claim?.zoneAfter?.cash ?? 999999) < Number(obs.claim?.zoneBefore?.cash ?? 0), "领取热钱后现金区余额应下降").toBe(true); // A24
    expect(summary.rows?.["RN-1127-0198"]?.status, "RN-1127-0198 行状态应为 executed").toBe("executed"); // A25
    expect(skippedRows, "三行业务均应执行（多行 spec 不允许跳过行冒充通过）").toEqual([]); // A26
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A27
  });
});

// [全 skip 零容忍] 场景初始化失败时用产品 travel.go 重新构造一次（force+ensureOnFoot），仍失败按硬失败抛错，不再 test.skip 落地。
const initTestEnv = async (page, target, opts = {}) => {
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    // 首次失败（页面掉回主菜单/无 server）先走产品接口归州 resume，再 force 重试；不放宽场景门禁。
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
