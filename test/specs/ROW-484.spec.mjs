/**
 * ROW-484 RN-1127-0151~0153｜存入车辆货物栏后数量一致 → 从车辆取出货物 → 搬货物到走私货车名称与所有权正确
 * 一句话目的：在迈阿密（roam）用红名劫匪真实拿 1 件城市货物，走到空货物车辆车尾：① 选「装载货物」把货物存入车辆货物栏，打开后备箱切「货物」页签核对数量=1 且手上为空；② 在货物页真实点击「拿取」把货物取回双手（货物离开车辆，车辆货物=0）；③ 把货物搬到走私货车按 E「交入队列」，核对队列新条目 id/名称（产品货物字典）与所有权归属当前玩家。
 *
 * 设计原则：
 *   - 一次前置 / 单 test 顺序链三行：拿货（0151 前置）→ 0151 装车验页签 → 0152 取货回手（为 0153 提供手持货物）→ 0153 走私交付；每行保留独立 前置未满足 与独立结果（executed|failed），不把 skip 记 passed；
 *   - 运行时定位不写死：货物 pickupCargoForCarry（findCargoSource 等动态占位 live.data.cargo，准备站位+真实 E；2026-12-18 起对 tp-rejected 候选按当前位置重排重试最多 30 个，避开船载/封闭室内不可达货位）；车辆 readCargoVehicle 选空货物车辆（无则 GM spawnVehicle("rental") 作独立环境 setup）；车尾站位 standAtVehicleTrunk（trunkPointForVehicle + precheckStandPoint + tpToPoint）；走私点 findSmuggler + prepareCityLootStand；
 *   - 交互桥：装载走世界菜单 load + 真实 E（失败 actMenu 兜底记 via）；后备箱面板用 openTrunkPanel/clickTrunkTab("cargo")（data-panel=trunk + role=tab[data-tab][aria-selected]）；取货优先真实点击 `.rn-pc-cg-take` 按钮（失败产品命令 trunk.unload 兜底记 via）；交付走菜单 put + 真实 E（失败 actMenu 兜底）；
 *   - 状态驱动等待：pollUntil 等 v.cargo 增长/清空、playerCargo、面板页签 activeTab=cargo、DOM `.rn-pc-cg-tile[data-cargo]`、readSmugglerQueue 新增条目；无固定 sleep 当就绪；
 *   - 断言只读产品权威状态（v.cargo 件数/id、ch.cargo、面板/页签 DOM、货物格 data-cargo 与拿取 aria-label 名称、走私菜单标题/put 选项、queue 条目 id/owner/expectedOwner、mismatches/unmetRows）；文案只记录；
 *   - 每步动作前后截图（>1KB），result.json 增量写中文 steps/shots，日志 [chain] ISO 行首。
 *
 * 业务流（单 test，一次前置）：
 *   S0 公共前置（一次）
 *      前置：initTestEnv(roam,force:true,ensureOnFoot:true) 成功；closeIntro；ensureInput ok；beginGodGuard；ensureCriminal；记录原身份
 *      动作：截 00-env.png
 *      断言：locId=roam、identity=criminal；失败 → 前置未满足(scene/input/state) 整链抛错失败（禁止 skip 落地）
 *      结果：红名/锁血就绪
 *   S1 准备（三行共享）
 *      前置：城市有可用 city_cargo（动态占位等 live.data.cargo ≤10s）；场景内有空货物车辆（无则 GM spawnVehicle("rental") setup 并记录）
 *      动作：pickupCargoForCarry 拿 1 件货物（记录 cargoId/货位/名称）→ ensureCargoVehicle（记录 vehicleId/defId/cargoCap/spawned）
 *      断言：cargoId 非空；vehicle.id/cargoCap>0；不满足 → 三行按 前置未满足(state/inventory/input) skip 并记录原因
 *      证据：无独立截图（00-env.png 已记录环境）
 *      结果：手持 1 件货物 + 车辆 cargo 为空，供三行复用
 *   ── A1 RN-1127-0151 存入车辆货物栏后数量一致 ──
 *      前置：手持货物 + 车辆 cargoCap>0 且 cargo 为空；不满足 → 行 skip(state/input)
 *      动作：loadHeldCargoIntoVehicle（standAtVehicleTrunk → 等世界菜单 load 可用 → 真实组选+按 E，失败 actMenu 兜底记 via → 轮询 v.cargo+1 且 ch.cargo 清空）→ ensureTrunkCargoTab（真实 open+E 打开后备箱面板 → 真实点「货物」页签）→ readTrunkCargoUi → 截 151-cargo-tab.png
 *      断言：① v.cargo 长度=1 且 cargo[0]===cargoId ② playerCargo===null（手上为空）③ 后备箱面板可见且 activeTab=cargo、货物视图可见 ④ DOM 货物格 data-cargo===cargoId 且拿取按钮 aria-label 含货物字典名 ⑤ 截图完整
 *      证据：151-cargo-tab.png
 *      结果：后备箱面板保持打开在货物页签，供 0152 取货；summary.rows[RN-1127-0151] 记录装载/页签/条目
 *   ── A2 RN-1127-0152 从车辆取出货物 ──
 *      前置：车辆 cargo 含该货物且后备箱面板 cargo 页有该条目；不满足 → 行 skip(state/input)
 *      动作：takeCargoFromTrunkByUi（确保面板+cargo 页 → 真实点击 `.rn-pc-cg-tile[data-cargo] .rn-pc-cg-take`，失败 trunk.unload 命令兜底记 via → 轮询 v.cargo 清空且 ch.cargo===cargoId）→ 读手持状态 → 截 152-taken.png
 *      断言：① 取货前货物页显示该货物条目 ② 取货后 v.cargo 长度=0 ③ ch.cargo===cargoId（双手举持该货物）④ 手持时武器收起（weapon.active=-1）⑤ 截图完整
 *      证据：152-taken.png
 *      结果：货物回到手上供 0153 交付；summary.rows[RN-1127-0152] 记录取货前页签/前后车辆与手部/方式
 *   ── A3 RN-1127-0153 搬货物到走私货车名称与所有权正确 ──
 *      前置：手持该货物；findSmuggler 找到 city_smuggler 且 prepareCityLootStand 菜单出现可用 put；不满足 → 行 skip(state/input)
 *      动作：读走私队列基线 → prepareCityLootStand 到位读菜单(title/options) → 截 153-smuggler-menu.png → selectWorldActionByState(put)+真实 E（失败 actMenu 兜底记 via）→ 轮询 readSmugglerQueue 新增 {id:cargoId} 且手部清空 → 截 153-queued.png
 *      断言：① 出现走私货车交互提示（菜单标题非空且含 put「交入队列」选项）② 队列新增条目 id===cargoId 且 cargoId 可解析为产品货物字典名（与 0151 页签显示名一致）③ 所有权归属当前玩家（队列条目 owner===expectedOwner）④ 交付后 ch.cargo===null ⑤ 队列长度 before+1 ⑥ 截图完整
 *      证据：153-smuggler-menu.png、153-queued.png
 *      结果：summary.rows[RN-1127-0153] 记录走私点/菜单/队列前后/新增条目 owner/名称；队列条目为持久残留写入 limitations
 *   Z 收尾（finally + afterEach 必跑）
 *      清理：finally 关闭后备箱面板（若开）→ 若仍手持货物按反引号放下（best-effort）→ 截 99-restored.png；afterEach restoreGodGuard → restoreIdentity；attach(steps)+result.json
 *      硬断言：末尾 expect(unmetRows).toEqual([]) 与 expect(summary.mismatches).toEqual([])
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：initTestEnv(roam) 失败 / 不在迈阿密场景
 *   - state：ensureCriminal 失败；无可用 city_cargo 货位；无空货物车辆且 GM 刷车失败；车辆 cargo 前置/手持货物前置不满足；无 city_smuggler 或 put 选项不可用
 *   - inventory：GM 刷车失败（setup）；无空货物位
 *   - input：ensureInput !ok；prepareCityLootStand/standAtVehicleTrunk 站位菜单未就绪；装载/取货/交付真实输入失败且交互桥兜底失败
 *
 * 资源预算：不消耗一次性门/容器；拿取消耗 1 处 city_cargo 货位（城市 116 处）；如场景无可复用空车则 GM spawnVehicle("rental") 1 辆（setup，产品下次刷车自动收走上一辆 GM 车，写入 summary.gm/limitations）；走私队列条目持久（容量 100/14，每次 run +1；不调用 city.sellCargo 以免改现金/货款待领，容量不足 → state skip）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、151-cargo-tab.png、152-taken.png、153-smuggler-menu.png、153-queued.png、99-restored.png
 *
 * 断言顺序：每步动作前后先截图/增量写盘，最后统一硬断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：约 2–4 分钟（拿货候选等待 + 车辆 TP + 后备箱面板 + 走私车 TP；test.setTimeout 480s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { ensureScene } from "../flows/stand.mjs";
import { act } from "../flows/guard.mjs";
import { ensureCriminal, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { readTrunkPanelState } from "../flows/g2-dev-g2-02.mjs";
import { readVehicleCargoState } from "../flows/t1-safe-cargo.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { pickupCargoForCarry, tapBackquote } from "../flows/b00-dev-b00-13.mjs";
import {
  ensureCargoVehicle, loadHeldCargoIntoVehicle, ensureTrunkCargoTab, takeCargoFromTrunkByUi,
  deliverCargoToSmuggler, cargoNameOf,
} from "../flows/b00-dev-b00-14.mjs";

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

const CASE_ID = "ROW-484";
const WI = "DEV-B00-14";
const CASE_IDS = ["RN-1127-0151", "RN-1127-0152", "RN-1127-0153"];
const SCENE_ID = "roam";
const SCENE_NAME = "迈阿密";
const steps = [];
const shots = [];
const unmetRows = [];
const summary = { wi: WI, rows: {}, observed: {}, mismatches: [], gm: [], limitations: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0151~0153｜存入车辆货物栏后数量一致 / 从车辆取出货物 / 搬货物到走私货车名称与所有权正确",
      module: "搜刮与收益", wi: WI,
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
const markRowFailed = (testInfo, caseRow, kind, reason) => {
  if (summary.rows[caseRow]?.status === "failed") return;
  summary.rows[caseRow] = { status: "failed", kind, reason };
  if (!unmetRows.includes(caseRow)) unmetRows.push(caseRow);
  addStep(testInfo, `${caseRow} 行前置不足`, "failed", `前置未满足(${kind}): ${reason}`);
};
const recordMismatch = (tag, msg) => {
  const item = `${tag}: ${msg}`;
  summary.mismatches.push(item);
  log("mismatch", item);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });
let identityBefore = null;
let godGuard = null;

test.describe("ROW-484｜拾取钻保险箱与货物搬运（车辆货物栏/走私货车）", () => {
  test.afterEach(async ({ game }, testInfo) => {
    if (godGuard) {
      const godRestore = await restoreGodGuard(game.page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      godGuard = null;
      testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${godRestore.before} after=${godRestore.after} ok=${godRestore.ok} method=${godRestore.action}${godRestore.reason ? ` reason=${godRestore.reason}` : ""}` });
    }
    if (!identityBefore) return;
    await restoreIdentity(game.page, identityBefore).catch(() => ({ ok: false }));
    const after = await readMaskState(game.page).catch(() => null);
    testInfo.annotations.push({ type: "text-check", description: `state-normalize: 恢复身份 ${identityBefore}（${after?.identity === identityBefore ? "ok" : "失败"}，after=${after?.identity ?? "unknown"}）` });
    identityBefore = null;
  });

  test("RN-1127-0151~0153｜存入车辆货物栏后数量一致 / 从车辆取出货物 / 搬货物到走私货车名称与所有权正确", async ({ game }, testInfo) => {
    test.setTimeout(480_000);
    const { page } = game;
    saveResult(testInfo);
    let cargoId = null;
    let cargoName = null;
    let vehicle = null;
    let tabUiName = null;

    const shot = async (name, label) => {
      const file = testInfo.outputPath(name);
      let size = 0;
      for (let i = 0; i < 3; i += 1) {
        await page.screenshot({ path: file }).catch(() => undefined);
        try { size = fs.statSync(file).size; } catch { size = 0; }
        if (size > 1_000) break;
        await page.waitForTimeout(250);
      }
      const rec = { name, label, path: file, size };
      const idx = shots.findIndex((s) => s.name === name);
      if (idx >= 0) shots[idx] = rec;
      else shots.push(rec);
      if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
      saveResult(testInfo);
      log("shot", name, `${size}B`);
      if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
      return { file, size };
    };

    try {
      // ══ S0 公共前置 ══
      await test.step("S0 场景与红名前置", async () => {
        const init = await initTestEnv(page, SCENE_ID, { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
        addStep(testInfo, "S0 场景初始化", init.ok ? "passed" : "failed", `scene=${init.scene?.how ?? "-"} loc=${SCENE_ID} reason=${init.reason ?? "-"}`);
        if (!init.ok) {
          for (const id of CASE_IDS) markRowFailed(testInfo, id, "scene", `initTestEnv(roam) 失败（${init.reason ?? "unknown"}）`);
          await attachSteps(testInfo);
          throw new Error( `前置未满足： 场景初始化失败（${init.reason ?? "unknown"}）`);
        }
        await ensureScene(page, { test, testInfo, locId: SCENE_ID, nameIncludes: SCENE_NAME, reason: CASE_ID });
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        addStep(testInfo, "S0 输入可用", ub.ok ? "passed" : "failed", `input=${ub.ok ? "ok" : (ub.reason ?? ub.overlay?.state ?? "unknown")}`);
        if (!ub.ok) {
          for (const id of CASE_IDS) markRowFailed(testInfo, id, "input", `ensureInput 失败（${ub.reason ?? "unknown"}）`);
          await attachSteps(testInfo);
          throw new Error( `前置未满足： 输入被阻塞（${ub.reason ?? "unknown"}）`);
        }
        godGuard = await beginGodGuard(page, { why: CASE_ID }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
        identityBefore = (await readMaskState(page).catch(() => null))?.identity ?? "civilian";
        const crim = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        if (!crim.ok) {
          for (const id of CASE_IDS) markRowFailed(testInfo, id, "state", `identity 无法建立红名（${crim.reason ?? crim.method ?? "unknown"}）`);
          await attachSteps(testInfo);
          throw new Error( `前置未满足： identity 无法建立红名（${crim.reason ?? crim.method ?? "unknown"}）`);
        }
        await shot("00-env.png", "迈阿密红名就绪");
        addStep(testInfo, "S0 红名与锁血守卫", "passed", `身份=criminal 方式=${crim.method ?? "-"} 原身份=${identityBefore} 锁血守卫=${godGuard.ok === true}`);
      });

      // ══ S1 准备：拿货 + 车辆 ══
      await test.step("S1 准备：拿取 1 件货物与空货物车辆", async () => {
        const picked = await pickupCargoForCarry(page, { testInfo, waitTimeoutMs: 10_000, maxTries: 30 });
        if (!picked.ok) {
          addStep(testInfo, "S1 拿取货物", "failed", `未拿到货物（${picked.reason ?? "unknown"}；tried=${(picked.tried ?? []).length} 条，前 4 条=${JSON.stringify((picked.tried ?? []).slice(0, 4)).slice(0, 320)}）`);
          for (const id of CASE_IDS) markRowFailed(testInfo, id, "state", `无可用 city_cargo 货物（${picked.reason ?? "unknown"}）`);
          return;
        }
        cargoId = String(picked.cargoId || "");
        cargoName = cargoNameOf(cargoId);
        summary.observed.cargo = { cargoId, cargoName, expectedCargo: picked.expectedCargo, source: picked.source, target: picked.target ?? null };
        addStep(testInfo, "S1 拿取货物", cargoId ? "passed" : "failed", `货物=${cargoId}(${cargoName ?? "字典无名称"}) 来源=${picked.source === "held" ? "已手持" : "产品拿取"} 货位=${picked.target?.id ?? "复用/已持"}`);
        const veh = await ensureCargoVehicle(page, { timeoutMs: 8_000 });
        if (veh.gm) summary.gm.push(veh.gm);
        if (!veh.ok) {
          addStep(testInfo, "S1 准备车辆", "failed", `无可用空货物车辆（${veh.reason ?? "unknown"}；gm=${JSON.stringify(veh.gm)}）`);
          for (const id of CASE_IDS) markRowFailed(testInfo, id, "state", `无可用空货物车辆（${veh.reason ?? "unknown"}）`);
          return;
        }
        vehicle = veh.vehicle;
        summary.observed.vehicle = { id: vehicle.id, uid: vehicle.uid, defId: vehicle.defId, name: vehicle.name, cargoCap: vehicle.cargoCap, cargoBefore: vehicle.cargo, spawned: veh.spawned };
        addStep(testInfo, "S1 准备车辆", "passed", `车辆=${vehicle.id}/${vehicle.defId ?? "?"}(${vehicle.name ?? "?"}) 货物容量=${vehicle.cargoCap} 初始货物=${vehicle.cargo.length} 来源=${veh.spawned ? "GM spawnVehicle(rental) setup" : "场景现有空车"}`);
        if (veh.spawned) summary.limitations.push("场景无空货物车辆，GM spawnVehicle(rental) 作环境 setup（不制造断言值）；产品下次刷车自动收走上一辆 GM 车辆");
      });

      // ══ A1 RN-1127-0151 存入车辆货物栏后数量一致 ══
      await test.step("A1 RN-1127-0151 存入车辆货物栏后数量一致", async () => {
        const CASE_ROW = "RN-1127-0151";
        if (!cargoId || !vehicle) {
          markRowFailed(testInfo, CASE_ROW, "state", "缺手持货物或空货物车辆前置");
          return;
        }
        const load = await loadHeldCargoIntoVehicle(page, vehicle.id, cargoId, { testInfo });
        const tabs = await ensureTrunkCargoTab(page, { testInfo });
        await shot("151-cargo-tab.png", "装载后后备箱货物页签");
        const ui = tabs.ui ?? {};
        const tile = (ui.tiles ?? []).find((t) => String(t.cargoId ?? "") === String(cargoId)) ?? null;
        tabUiName = tile?.takeLabel ?? null;
        addStep(testInfo, "0151 装载货物并打开货物页签核对", load.ok && tabs.ok ? "passed" : "failed",
          `装载=${load.ok ? "成功" : `失败(${load.reason})`} 方式=${load.via} v.cargo=${JSON.stringify(load.after?.cargo ?? [])} 手部=${load.after?.playerCargo ?? "空"} 页签=${ui.activeTab ?? "无"} 货物视图=${ui.cargoViewVisible ? "可见" : "不可见"} 货物格=${(ui.tiles ?? []).map((t) => `${t.bay}:${t.cargoId ?? "-"}${t.takeHidden ? "(hidden)" : ""}[${t.takeLabel || "-"}]`).join("/")}`);
        if (!load.ok) recordMismatch(CASE_ROW, `货物未装载进入车辆货物栏（${load.reason ?? "unknown"}；before=${JSON.stringify(load.before?.cargo ?? [])} after=${JSON.stringify(load.after?.cargo ?? [])} via=${load.via}）`);
        if (!tabs.ok) recordMismatch(CASE_ROW, `后备箱货物页签未就绪（${tabs.reason ?? "unknown"}）`);
        if (ui.activeTab !== "cargo") recordMismatch(CASE_ROW, `货物页签未激活（activeTab=${ui.activeTab}）`);
        if (!tile) recordMismatch(CASE_ROW, `货物页签未显示货物条目 ${cargoId}（tiles=${JSON.stringify(ui.tiles ?? [])}）`);
        if (tile && cargoName && !String(tile.takeLabel || "").includes(cargoName)) recordMismatch(CASE_ROW, `货物格拿取按钮名称(${tile.takeLabel}) 未包含货物字典名(${cargoName})`);
        summary.rows[CASE_ROW] = {
          status: "executed", cargoId, cargoName, cargoCap: vehicle.cargoCap,
          load: { ok: load.ok, via: load.via, beforeCargo: load.before?.cargo ?? [], afterCargo: load.after?.cargo ?? [], playerCargoAfter: load.after?.playerCargo ?? null, reason: load.reason ?? null },
          tab: { ok: tabs.ok, activeTab: ui.activeTab ?? null, cargoViewVisible: Boolean(ui.cargoViewVisible), filledCount: ui.filledCount ?? 0, tile: tile ?? null, tiles: ui.tiles ?? [], reason: tabs.reason ?? null },
        };
        saveResult(testInfo);
      });

      // ══ A2 RN-1127-0152 从车辆取出货物 ══
      await test.step("A2 RN-1127-0152 从车辆取出货物", async () => {
        const CASE_ROW = "RN-1127-0152";
        const pre = cargoId && vehicle ? await readVehicleCargoState(page, vehicle.id) : { ok: false };
        if (!cargoId || !vehicle || !(pre.ok && (pre.cargo ?? []).includes(String(cargoId)))) {
          markRowFailed(testInfo, CASE_ROW, "state", `车辆货物栏无 ${cargoId ?? "货物"}（v.cargo=${JSON.stringify(pre?.cargo ?? [])}）`);
          return;
        }
        const took = await takeCargoFromTrunkByUi(page, vehicle.id, cargoId, { testInfo });
        await shot("152-taken.png", "从车辆货物栏取出货物回手");
        const beforeUiTiles = took.beforeUi?.tiles ?? [];
        const beforeHasEntry = beforeUiTiles.some((t) => String(t.cargoId ?? "") === String(cargoId));
        const afterCargo = took.after?.cargo ?? [];
        const playerCargo = took.after?.playerCargo ?? null;
        const weaponActive = took.mask?.weapon?.active ?? null;
        addStep(testInfo, "0152 货物页签取货并核对手部/车辆", took.ok ? "passed" : "failed",
          `取货前条目=${beforeHasEntry ? "有" : "无"} 取货前页签=${took.beforeUi?.activeTab ?? "无"} 方式=${took.via} 车辆货物=${JSON.stringify(took.before?.cargo ?? [])}→${JSON.stringify(afterCargo)} 手部=${playerCargo ?? "空"} 武器active=${weaponActive}`);
        if (!beforeHasEntry) recordMismatch(CASE_ROW, `取货前货物页签未显示条目 ${cargoId}`);
        if (!took.ok) recordMismatch(CASE_ROW, `货物未从车辆货物栏取出（${took.reason ?? "unknown"}；via=${took.via}）`);
        if (afterCargo.length !== 0) recordMismatch(CASE_ROW, `取货后车辆货物数应为 0（实际 ${afterCargo.length}）`);
        if (String(playerCargo ?? "") !== String(cargoId)) recordMismatch(CASE_ROW, `取货后 ch.cargo 应为 ${cargoId}（实际 ${playerCargo}）`);
        if (weaponActive !== -1) recordMismatch(CASE_ROW, `手持货物时 weapon.active=${weaponActive}（期望 -1）`);
        summary.rows[CASE_ROW] = {
          status: "executed", cargoId,
          beforeTiles: beforeUiTiles,
          beforeHasEntry,
          via: took.via,
          beforeCargo: took.before?.cargo ?? [],
          afterCargo,
          playerCargo,
          weaponActive,
          action: took.mask?.action ?? null,
          ok: took.ok,
          reason: took.reason ?? null,
        };
        saveResult(testInfo);
      });

      // ══ A3 RN-1127-0153 搬货物到走私货车名称与所有权正确 ══
      await test.step("A3 RN-1127-0153 搬货物到走私货车名称与所有权正确", async () => {
        const CASE_ROW = "RN-1127-0153";
        const held = await readMaskState(page).catch(() => null);
        if (!cargoId || String(held?.cargo ?? "") !== String(cargoId)) {
          markRowFailed(testInfo, CASE_ROW, "state", `当前未手持 ${cargoId ?? "货物"}（cargo=${held?.cargo ?? null}）`);
          return;
        }
        const del = await deliverCargoToSmuggler(page, cargoId, {
          testInfo,
          beforeAction: async () => { await shot("153-smuggler-menu.png", "走私货车交互菜单（交入队列前）"); },
        });
        await shot("153-queued.png", "交入走私货车队列后");
        const qBefore = del.queueBefore?.queue ?? [];
        const qAfter = del.queueAfter?.queue ?? [];
        const addedItem = qAfter.length ? qAfter[qAfter.length - 1] : null;
        const expectedOwner = del.queueAfter?.expectedOwner ?? null;
        const ownerMatches = Boolean(addedItem && expectedOwner && String(addedItem.owner) === String(expectedOwner));
        const cargoNameFromDict = cargoNameOf(cargoId);
        const nameViaUiOk = Boolean(cargoNameFromDict && tabUiName && String(tabUiName).includes(cargoNameFromDict));
        const menuTitle = del.menu?.title ?? "";
        const putExists = Boolean(del.putOption && del.putOption.blocked == null);
        addStep(testInfo, "0153 走私货车交付并核对名称/所有权", del.ok ? "passed" : "failed",
          `走私点=${del.target?.id ?? "无"} 菜单=${menuTitle || "无"} 选项=${(del.menu?.options ?? []).map((o) => `${o.id}:${o.text}${o.blocked ? `(blocked:${o.blocked})` : ""}`).join("/") || "无"} 方式=${del.via} 队列 ${qBefore.length}→${qAfter.length} 新增=${addedItem ? `${addedItem.id}@${addedItem.owner}` : "无"} 期望Owner=${expectedOwner ?? "无"} 货物名=${cargoNameFromDict ?? "无"} 页签显示名=${tabUiName ?? "无"} 手部=${del.state?.cargo ?? "空"}`);
        if (!del.ok) recordMismatch(CASE_ROW, `货物未进入走私货车队列（${del.reason ?? "unknown"}；via=${del.via}；menu=${JSON.stringify(del.menu ?? null)}）`);
        if (!menuTitle) recordMismatch(CASE_ROW, "走私货车交互菜单标题为空");
        if (!putExists) recordMismatch(CASE_ROW, `走私货车菜单缺少可用 put 选项（putOption=${JSON.stringify(del.putOption ?? null)}）`);
        if (!addedItem) recordMismatch(CASE_ROW, `走私队列未找到新增条目（before=${qBefore.length} after=${qAfter.length}）`);
        else if (String(addedItem.id) !== String(cargoId)) recordMismatch(CASE_ROW, `新增队列条目 id=${addedItem.id} 与手持货物 ${cargoId} 不一致`);
        if (addedItem && !ownerMatches) recordMismatch(CASE_ROW, `队列条目 owner=${addedItem.owner} 与当前玩家 expectedOwner=${expectedOwner} 不一致`);
        if (!cargoNameFromDict) recordMismatch(CASE_ROW, `产品货物字典未解析到 ${cargoId} 的名称`);
        if (!nameViaUiOk) recordMismatch(CASE_ROW, `货物页签显示名(${tabUiName}) 未匹配产品货物字典名(${cargoNameFromDict})`);
        if ((del.state?.cargo ?? null) !== null) recordMismatch(CASE_ROW, `交付后手部应清空（cargo=${del.state?.cargo}）`);
        if (qAfter.length !== qBefore.length + 1) recordMismatch(CASE_ROW, `走私队列应 +1（${qBefore.length}→${qAfter.length}）`);
        summary.rows[CASE_ROW] = {
          status: "executed", cargoId,
          cargoName: cargoNameFromDict,
          uiName: tabUiName,
          nameViaUiOk,
          target: del.target ?? null,
          menu: del.menu ?? null,
          putOption: del.putOption ?? null,
          via: del.via,
          queueBefore: qBefore,
          queueAfter: qAfter,
          addedItem,
          expectedOwner,
          ownerMatches,
          queueBeforeExpectedOwner: del.queueBefore?.expectedOwner ?? null,
          handCargoAfter: del.state?.cargo ?? null,
          ok: del.ok,
          reason: del.reason ?? null,
        };
        summary.limitations.push("走私货车队列条目为城市共享持久状态（无清空 GM）；本 run 新增 1 件排队未结算（不调用 city.sellCargo/不改现金）；队列容量 100/14，重复跑测前读活");
        saveResult(testInfo);
      });

      // ══ 统一硬断言（只读产品状态/快照；文案与提示只 info） ══
      const row151 = summary.rows["RN-1127-0151"] ?? {};
      const row152 = summary.rows["RN-1127-0152"] ?? {};
      const row153 = summary.rows["RN-1127-0153"] ?? {};
      addStep(testInfo, "Z 汇总核对", "passed",
        `0151装载=${row151.load?.ok === true} v.cargo=${JSON.stringify(row151.load?.afterCargo ?? [])} 手部=${row151.load?.playerCargoAfter ?? "未知"} 页签=${row151.tab?.activeTab ?? "无"} 条目=${row151.tab?.tile?.cargoId ?? "无"} 0152取前条目=${row152.beforeHasEntry === true} 取后车辆=${(row152.afterCargo ?? []).length} 手部=${row152.playerCargo ?? "无"} 0153菜单=${row153.menu?.title ?? "无"} 队列 ${(row153.queueBefore ?? []).length}→${(row153.queueAfter ?? []).length} 新增=${row153.addedItem ? `${row153.addedItem.id}@${row153.addedItem.owner}` : "无"} owner匹配=${row153.ownerMatches === true} 名称匹配=${row153.nameViaUiOk === true} mismatches=${summary.mismatches.length}`);

      expect(row151.load?.afterCargo?.length ?? 0, "0151 车辆货物栏数量应为 1").toBe(1); // A1
      expect(row151.load?.afterCargo ?? [], "0151 车辆货物栏应含所装货物 id").toContain(row151.cargoId); // A2
      expect(row151.load?.playerCargoAfter ?? null, "0151 装载后手上应为空").toBeNull(); // A3
      expect(row151.tab?.ok ?? false, "0151 后备箱货物页签应就绪可见").toBe(true); // A4
      expect(row151.tab?.activeTab ?? "", "0151 当前页签应为 cargo").toBe("cargo"); // A5
      expect(row151.tab?.filledCount ?? 0, "0151 货物页签货架应显示 1 件货物").toBe(1); // A6
      expect(row151.tab?.tile?.cargoId ?? "", "0151 货物页条目应与所装货物一致").toBe(row151.cargoId ?? ""); // A7
      expect(row152.beforeHasEntry ?? false, "0152 取货前货物页应显示该货物条目").toBe(true); // A8
      expect(row152.afterCargo ?? [], "0152 取货后车辆货物应为空").toEqual([]); // A9
      expect(row152.playerCargo ?? "", "0152 取货后手部应持有该货物").toBe(row152.cargoId ?? ""); // A10
      expect(row152.weaponActive, "0152 手持货物时武器应收起（active=-1）").toBe(-1); // A11
      expect((row153.menu?.title ?? "").length, "0153 应出现走私货车交互提示（菜单标题非空）").toBeGreaterThan(0); // A12
      expect(row153.putOption && row153.putOption.blocked, "0153 走私货车菜单应有可用 put（交入队列）选项").toBeNull(); // A13
      expect(row153.addedItem?.id ?? "", "0153 队列新增条目应为手持货物 id").toBe(row153.cargoId ?? ""); // A14
      expect(row153.ownerMatches ?? false, "0153 队列条目所有权应归属当前玩家").toBe(true); // A15
      expect(row153.nameViaUiOk ?? false, "0153 货物名称应与产品货物字典/页签显示一致").toBe(true); // A16
      expect(row153.handCargoAfter === null, "0153 交付后手部应清空").toBe(true); // A17
      expect((row153.queueAfter ?? []).length - (row153.queueBefore ?? []).length, "0153 走私队列应增加 1 条").toBe(1); // A18
      expect(summary.mismatches, "逐项核对差异应为空").toEqual([]); // A19
      expect(unmetRows, "三行均应执行，不得以 skip 充数").toEqual([]); // A20
    } finally {
      try {
        const ps = await readTrunkPanelState(page).catch(() => null);
        if (ps?.panel) {
          await act(page, async () => { await page.keyboard.press("Escape"); }, { testInfo, aliveProbe: false, allowPromptMenu: true }).catch(() => null);
          await page.waitForTimeout(250);
        }
        const held = await readMaskState(page).catch(() => null);
        if (held?.cargo) {
          const tap = await tapBackquote(page, { testInfo, reason: "b00-14-cleanup-drop" });
          await page.waitForTimeout(700);
          summary.observed.cleanup = { cargo: held.cargo, dropOk: tap.ok };
        }
        summary.observed.cleanupPanel = await readTrunkPanelState(page).catch(() => null);
        await shot("99-restored.png", "收尾：关闭面板/放下残留货物");
      } catch (error) {
        log("cleanup error", String(error?.message ?? error).slice(0, 150));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }
  });
});
