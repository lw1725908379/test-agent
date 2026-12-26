/**
 * ROW-483 RN-1127-0147/0148/0150｜钻开中断不提前给奖励 → 拿走货物后手上持有货物 → 手持货物连续按两次反引号
 * 一句话目的：在迈阿密（roam）用红名劫匪真实验证：① 架设钻机读条进行中走出交互距离会中断、保险箱保持锁定且背包无新增奖励、返回可重新架设；② 走到城市货位真实按 E「拿走货物」→ 货位移除、双手举持（ch.cargo=货物id、weapon active=-1）；③ 对该手持货物连续按两次反引号：第一次落地手上为空且地面 +1，第二次无额外动作且不复制（地面仍 1 件）。
 *
 * 设计原则：
 *   - 一次前置 / 单 test 串行三行：initTestEnv(roam,force:true,ensureOnFoot:true) → 红名 + 锁血守卫；每行保留独立 前置未满足 与独立结果（executed|failed）；
 *   - 运行时定位不写死：保险箱 findMinidrillSafe；货物 findCargoSource 等动态占位 live.data.cargo 就绪（≤10s）后按静态优先+距离排序逐候选 prepareCityLootStand；站位/离开走 prepareCityLootStand / tpAwayFromTarget（产品坐标+computeStand+tpToPoint）；
 *   - 状态驱动等待：waitForAction 捕捉 drill 架设读条（kind=drill、dur>0、t<dur）；waitStudioActionEnd 等动作结束；inventorySnapshot/inventoryDelta 背包守恒差量；countGroundCargo 地面件数；放下轮询 cargo=null && action=null && 地面+1；第二次 500ms 复读确认无复制；
 *   - GM 边界：仅 setup/清理——0147 前 ensureMinidrillSupply（gmEnsureItemCount minidrill=1，pending 签收后 ensureCriminal 复核），afterEach gmCleanupItemToBaseline(minidrill,baseline) 归还；不发货物/钱/车；
 *   - 断言只读产品状态（保险箱 unlocked/opened/drilling、背包 addedIds=0、redo drill 可用、ch.cargo/货位 hidden|looted/weapon.active=-1/action=null、两次放下 cargo 与地面件数差、mismatches/unmetRows）；文案只记录；
 *   - 每步动作前后截图（>1KB），result.json 增量写中文 steps/shots，日志 [chain] ISO 行首。
 *
 * 业务流（单 test，一次前置）：
 *   S0 公共前置（一次）
 *      前置：initTestEnv(roam,force:true,ensureOnFoot:true) 成功；closeIntro；ensureInput ok；beginGodGuard；ensureCriminal；记录 minidrill 基线
 *      动作：无产品动作；截 00-env.png
 *      断言：locId=roam、identity=criminal；失败 → 前置未满足(scene/input/state) 整链抛错失败（禁止 skip 落地）
 *      结果：红名/锁血/钻机基线就绪
 *   ── A1 RN-1127-0147 钻开中断不提前给奖励 ──
 *      前置：GM 提供 minidrill≥1；findMinidrillSafe 有锁定 bp_safe_minidrill；prepareDrillSafeStand(drill 可用) 成功；不满足 → 行 skip(inventory/state/input)
 *      动作：背包快照 before → pressInteractE → waitForAction(drill 读条进行中) → 截 147-progress.png → tpAwayFromTarget(minDist 6.5) → 等动作结束+500ms → 读保险箱/背包差量/钻机 → 截 147-interrupt.png → 返回 prepareDrillSafeStand(drill 可用) → 截 147-redo.png
 *      断言：① 架设读条出现 ② 中断后 unlocked=false ③ opened=false ④ drilling=false ⑤ 背包 addedIds 长度=0（不提前给奖励）⑥ 返回后 drill 可重新架设 ⑦ 截图完整
 *      证据：147-progress.png、147-interrupt.png、147-redo.png
 *      结果：summary.rows[RN-1127-0147] 记录读条/离开点/保险箱/背包差量/重钻可用
 *   ── A2 RN-1127-0148 拿走货物后手上持有货物 ──
 *      前置：手上为空；waitUsableCargoCandidates 找到可拿取 city_cargo（动态占位等 live.data.cargo）；prepareCityLootStand 菜单出现可用「拿走货物」；不满足 → 行 skip(state/input)
 *      动作：真实按 E → 轮询 ch.cargo 手持且动作结束 → 读货位权威状态 → 截 148-carry.png
 *      断言：① ch.cargo===实际 cargoId（与货位 data.cargo 对应）② 货位 hidden||looted 移除/已拿 ③ weapon.active=-1（手部占用、武器收起）④ action=null（拿取动作结束）⑤ 截图完整
 *      证据：148-carry.png
 *      结果：summary.rows[RN-1127-0148] 记录货位/cargoId/货位状态/手持状态；货物留在手上供 0150 使用
 *   ── A3 RN-1127-0150 手持货物连续按两次反引号 ──
 *      前置：当前手持 1 件货物（来自 0148，或已手持复用）；不满足 → 行 skip(state)
 *      动作：读地面基线 groundBefore → 真实按 Backquote（guard.act）→ 轮询 cargo=null/action=null/地面=before+1 → 记 after1/ground1 → 再按一次 Backquote → 等 500ms 后复读状态与地面 → 截 150-dropped.png
 *      断言：① 第一次放下后手部为空 ② 地面件数差 +1 ③ 第二次按下后手部仍为空 ④ 地面件数差 0（未复制）⑤ 截图完整
 *      证据：150-dropped.png
 *      结果：summary.rows[RN-1127-0150] 记录地面基数/两次放下状态与差值
 *   Z 收尾（finally + afterEach 必跑）
 *      清理：finally 若仍手持货物按反引号放下（best-effort）；afterEach restoreGodGuard → gmCleanupItemToBaseline(minidrill,baseline) → restoreIdentity；attach(steps)+result.json
 *      硬断言：末尾 expect(unmetRows).toEqual([]) 与 expect(summary.mismatches).toEqual([])
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：initTestEnv(roam) 失败 / 不在迈阿密场景
 *   - state：ensureCriminal 失败；无未钻 bp_safe_minidrill；无可用 city_cargo 货位（动态占位未 roll 出）；当前未手持货物
 *   - inventory：GM 提供 minidrill 失败/未落袋
 *   - input：ensureInput !ok；prepareCityLootStand 站位/菜单未就绪；离开交互距离失败；按 E 未出现 drill 读条
 *
 * 资源预算：GM 提供 minidrill 1 台（afterEach 按基线清理）；拿取消耗 1 处 city_cargo 货位（城市 116 处，dynamic 受冷却/roll；耗尽 → state skip）；保险箱未打开（中断不消耗；可复用）；反引号落地货物随 Location 重建复位；不消耗容器/钥匙。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、147-progress.png、147-interrupt.png、147-redo.png、148-carry.png、150-dropped.png
 *
 * 断言顺序：每步动作前后先截图/增量写盘，最后统一硬断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：约 2–4 分钟（架设读条中断 + 货物候选等待/搬起/放下 3s 读条；test.setTimeout 420s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { ensureScene } from "../flows/stand.mjs";
import { ensureCriminal, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { gmCleanupItemToBaseline } from "../flows/gm.mjs";
import { readInvCount } from "../flows/loot-state.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  ensureMinidrillSupply, findMinidrillSafe, interruptDrillSetup, redoDrillAvailable,
  pickupCargoForCarry, dropHeldCargoByBackquote, tapBackquote, countGroundCargo,
} from "../flows/b00-dev-b00-13.mjs";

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

const CASE_ID = "ROW-483";
const WI = "DEV-B00-13";
const CASE_IDS = ["RN-1127-0147", "RN-1127-0148", "RN-1127-0150"];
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
      name: "RN-1127-0147/0148/0150｜钻开中断不提前给奖励 / 拿走货物后手上持有货物 / 手持货物连续按两次反引号",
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
let drillBaseline = null;

test.describe("ROW-483｜拾取钻保险箱与货物搬运（中断/手持/连按反引号）", () => {
  test.afterEach(async ({ game }, testInfo) => {
    if (godGuard) {
      const godRestore = await restoreGodGuard(game.page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      godGuard = null;
      testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${godRestore.before} after=${godRestore.after} ok=${godRestore.ok} method=${godRestore.action}${godRestore.reason ? ` reason=${godRestore.reason}` : ""}` });
    }
    if (drillBaseline !== null) {
      const clean = await gmCleanupItemToBaseline(game.page, "minidrill", drillBaseline).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      testInfo.annotations.push({ type: "text-check", description: `item-cleanup: minidrill baseline=${drillBaseline} after=${clean?.after ?? "?"} ok=${clean?.ok === true} ${JSON.stringify(clean?.actions ?? clean?.reason ?? null)}` });
      drillBaseline = null;
    }
    if (!identityBefore) return;
    await restoreIdentity(game.page, identityBefore).catch(() => ({ ok: false }));
    const after = await readMaskState(game.page).catch(() => null);
    testInfo.annotations.push({ type: "text-check", description: `state-normalize: 恢复身份 ${identityBefore}（${after?.identity === identityBefore ? "ok" : "失败"}，after=${after?.identity ?? "unknown"}）` });
    identityBefore = null;
  });

  test("RN-1127-0147/0148/0150｜钻开中断不提前给奖励 / 拿走货物后手上持有货物 / 手持货物连续按两次反引号", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { page } = game;
    saveResult(testInfo);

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
      await test.step("S0 场景、红名与钻机基线", async () => {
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
        drillBaseline = Number(await readInvCount(page, "minidrill")) || 0;
        await shot("00-env.png", "迈阿密红名就绪");
        addStep(testInfo, "S0 红名与钻机基线", "passed", `身份=criminal 方式=${crim.method ?? "-"} 原身份=${identityBefore} 锁血守卫=${godGuard.ok === true} minidrill基线=${drillBaseline}`);
      });

      // ══ A1 RN-1127-0147 钻开中断不提前给奖励 ══
      await test.step("A1 RN-1127-0147 钻开中断不提前给奖励", async () => {
        const CASE_ROW = "RN-1127-0147";
        const supply = await ensureMinidrillSupply(page);
        summary.gm.push({ action: "ensureMinidrill(1)", baseline: supply.baseline, granted: supply.granted, count: supply.count, ok: supply.ok, phase: supply.phase });
        if (!supply.ok) {
          markRowFailed(testInfo, CASE_ROW, "inventory", `GM 提供 minidrill 失败（${supply.reason ?? "unknown"}）`);
          return;
        }
        const found = await findMinidrillSafe(page);
        if (!found.ok) {
          markRowFailed(testInfo, CASE_ROW, "state", "无可用 minidrill 保险箱（未钻/未开/未搜刮）");
          return;
        }
        const target = found.target;
        summary.observed["0147_target"] = { id: target.id, kind: target.kind, zone: target.zone, label: target.label };
        const res = await interruptDrillSetup(page, target, {
          testInfo,
          beforeInterrupt: async () => { await shot("147-progress.png", "钻机架设读条进行中"); },
        });
        if (!res.ok) {
          markRowFailed(testInfo, CASE_ROW, "input", `无法进入钻开中断流程（阶段=${res.stage ?? "?"} 原因=${res.reason ?? "unknown"}）`);
          return;
        }
        await shot("147-interrupt.png", "走出范围中断后保险箱与背包");
        const redo = await redoDrillAvailable(page, target);
        await shot("147-redo.png", "返回后重新架设可用");
        const after = res.afterInterrupt ?? {};
        const addedCount = res.addedCount;
        addStep(testInfo, "0147 钻开读条中断并核对状态", !after.unlocked && !after.opened && !after.drilling && addedCount === 0 && redo.ok ? "passed" : "failed",
          `目标=${target.id} 中断动作=${JSON.stringify(res.action)} 离开=${res.far?.ok === true ? "ok" : `失败(${res.far?.reason ?? "?"})`} 中断后 unlocked=${after.unlocked} opened=${after.opened} drilling=${after.drilling} 背包新增=${addedCount} 钻机 ${res.drillBefore}→${res.drillAfter} 重钻可用=${redo.ok}`);
        if (after.unlocked) recordMismatch(CASE_ROW, "中断后保险箱 unlocked 变为 true");
        if (after.opened) recordMismatch(CASE_ROW, "中断后保险箱 opened 变为 true");
        if (after.drilling) recordMismatch(CASE_ROW, "中断后保险箱仍处于 drilling");
        if (addedCount !== 0) recordMismatch(CASE_ROW, `中断提前给背包奖励（addedIds=${JSON.stringify(res.delta?.addedIds ?? [])}）`);
        if (!redo.ok) recordMismatch(CASE_ROW, `返回后无法重新架设（${redo.reason ?? "unknown"}）`);
        summary.rows[CASE_ROW] = {
          status: "executed", targetId: target.id, zone: target.zone,
          settingOk: res.settingOk, action: res.action,
          farOk: res.far?.ok === true, afterInterrupt: after,
          delta: res.delta ? { addedIds: res.delta.addedIds, removedIds: res.delta.removedIds, itemDelta: res.delta.itemDelta } : null,
          addedCount, drillBefore: res.drillBefore, drillAfter: res.drillAfter,
          redoOk: redo.ok, redoDrill: redo.drill ?? null,
        };
        saveResult(testInfo);
      });

      // ══ A2 RN-1127-0148 拿走货物后手上持有货物 ══
      await test.step("A2 RN-1127-0148 拿走货物后手上持有货物", async () => {
        const CASE_ROW = "RN-1127-0148";
        const picked = await pickupCargoForCarry(page, { testInfo, waitTimeoutMs: 10_000, maxTries: 30 });
        if (!picked.ok) {
          markRowFailed(testInfo, CASE_ROW, "state", `未拿到货物（${picked.reason ?? "unknown"}；tried=${JSON.stringify((picked.tried ?? []).slice(0, 4)).slice(0, 220)}；sample=${JSON.stringify(picked.sample ?? [])}）`);
          return;
        }
        await shot("148-carry.png", "拿走货物后手持状态");
        const st = picked.state ?? null;
        const tgt = picked.targetState ?? null;
        const targetRemoved = Boolean(tgt && (tgt.hidden === true || tgt.looted === true));
        const cargoId = String(picked.cargoId ?? "");
        const expectedCargo = picked.expectedCargo ? String(picked.expectedCargo) : cargoId;
        const weaponActive = st?.weapon?.active ?? null;
        const actionNull = st ? st.action === null : false;
        addStep(testInfo, "0148 拿走货物并核对手持状态", cargoId === expectedCargo && targetRemoved && weaponActive === -1 && actionNull ? "passed" : "failed",
          `货位=${picked.target?.id ?? "复用/已持"}(${picked.target?.label ?? "-"}) ch.cargo=${cargoId || "无"} 期望=${expectedCargo || "无"} 货位hidden=${tgt?.hidden ?? "-"} looted=${tgt?.looted ?? "-"}`);
        if (cargoId !== expectedCargo) recordMismatch(CASE_ROW, `ch.cargo(${cargoId}) 与货位 cargo(${expectedCargo}) 不一致`);
        if (!targetRemoved) recordMismatch(CASE_ROW, `货位未被移除/标记已拿（hidden=${tgt?.hidden}, looted=${tgt?.looted}）`);
        if (weaponActive !== -1) recordMismatch(CASE_ROW, `手持货物时 weapon.active=${weaponActive}（期望 -1 收起武器）`);
        if (!actionNull) recordMismatch(CASE_ROW, `拿取动作未结束（action=${JSON.stringify(st?.action ?? null)}）`);
        summary.rows[CASE_ROW] = {
          status: "executed",
          source: picked.source,
          target: picked.target ?? null,
          cargoId, expectedCargo,
          targetState: tgt ? { hidden: tgt.hidden, looted: tgt.looted } : null,
          targetRemoved,
          carry: st ? { cargo: st.cargo ?? null, weapon: st.weapon ?? null, action: st.action ?? null } : null,
          weaponActive, actionNull,
          tried: picked.tried ?? [],
        };
        saveResult(testInfo);
      });

      // ══ A3 RN-1127-0150 手持货物连续按两次反引号 ══
      await test.step("A3 RN-1127-0150 手持货物连续按两次反引号", async () => {
        const CASE_ROW = "RN-1127-0150";
        const held = await readMaskState(page).catch(() => null);
        if (!held?.cargo) {
          markRowFailed(testInfo, CASE_ROW, "state", `当前未手持货物（cargo=${held?.cargo ?? null}）`);
          return;
        }
        const cargoId = String(held.cargo);
        const groundBefore = Number(await countGroundCargo(page, cargoId));
        const d1 = await dropHeldCargoByBackquote(page, { cargoId, expectedGround: groundBefore + 1, testInfo, reason: "b00-13-0150-drop1" });
        const after1 = d1.state ?? null;
        const ground1 = Number(d1.ground);
        const tap2 = await tapBackquote(page, { testInfo, reason: "b00-13-0150-drop2" });
        await page.waitForTimeout(650);
        const after2 = await readMaskState(page).catch(() => null);
        const ground2 = Number(await countGroundCargo(page, cargoId));
        await shot("150-dropped.png", "连续按两次反引号后地面货物");
        const delta1 = ground1 - groundBefore;
        const delta2 = ground2 - ground1;
        addStep(testInfo, "0150 连续两次反引号放下货物", d1.ok && (after1?.cargo ?? null) === null && delta1 === 1 && tap2.ok && (after2?.cargo ?? null) === null && delta2 === 0 ? "passed" : "failed",
          `货物=${cargoId} 地面 ${groundBefore}→${ground1}→${ground2} 第一次后手部=${after1?.cargo ?? "空"} 第二次后手部=${after2?.cargo ?? "空"} 第二次动作=${JSON.stringify(after2?.action ?? null)}（期望无额外动作）`);
        if (!d1.ok || (after1?.cargo ?? null) !== null) recordMismatch(CASE_ROW, `第一次放下未完成（ok=${d1.ok} cargo=${after1?.cargo ?? null} 地面=${ground1}）`);
        if (delta1 !== 1) recordMismatch(CASE_ROW, `第一次放下地面件数差应为 +1（实际 ${delta1}）`);
        if ((after2?.cargo ?? null) !== null) recordMismatch(CASE_ROW, `第二次按下后手部应为空（cargo=${after2?.cargo}）`);
        if (delta2 !== 0) recordMismatch(CASE_ROW, `第二次按下不应复制货物（地面差值 ${delta2}）`);
        summary.rows[CASE_ROW] = {
          status: "executed", cargoId, groundBefore, ground1, ground2,
          delta1, delta2,
          afterDrop1: after1 ? { cargo: after1.cargo ?? null, action: after1.action ?? null } : null,
          afterSecond: after2 ? { cargo: after2.cargo ?? null, action: after2.action ?? null } : null,
          firstOk: d1.ok, secondTapOk: tap2.ok,
        };
        saveResult(testInfo);
      });

      // ══ 统一硬断言（只读产品状态/快照；文案与提示只 info） ══
      const row147 = summary.rows["RN-1127-0147"] ?? {};
      const row148 = summary.rows["RN-1127-0148"] ?? {};
      const row150 = summary.rows["RN-1127-0150"] ?? {};
      addStep(testInfo, "Z 汇总核对", "passed",
        `0147读条=${row147.settingOk === true} 中断后 unlocked=${row147.afterInterrupt?.unlocked} opened=${row147.afterInterrupt?.opened} drilling=${row147.afterInterrupt?.drilling} 背包新增=${row147.addedCount ?? "未知"} 重钻=${row147.redoOk === true} 0148货位=${row148.target?.id ?? "无"} ch.cargo=${row148.cargoId ?? "无"} 货位移除=${row148.targetRemoved === true} 武器active=${row148.weaponActive ?? "未知"} 0150地面 ${row150.groundBefore}→${row150.ground1}→${row150.ground2} mismatches=${summary.mismatches.length}`);

      expect(row147.settingOk ?? false, "0147 按 E 后应出现 drill 架设读条").toBe(true); // A1
      expect(row147.afterInterrupt?.unlocked ?? false, "0147 中断后保险箱应保持解锁=false").toBe(false); // A2
      expect(row147.afterInterrupt?.opened ?? false, "0147 中断后保险箱应保持打开=false").toBe(false); // A3
      expect(row147.afterInterrupt?.drilling ?? false, "0147 中断后保险箱应保持 drilling=false").toBe(false); // A4
      expect(row147.addedCount ?? -1, "0147 中断不应提前给背包奖励").toBe(0); // A5
      expect(row147.redoOk ?? false, "0147 返回后应可重新架设钻机").toBe(true); // A6
      expect(row148.cargoId ?? "", "0148 拿走货物后 ch.cargo 应为实际货物 id").toBe(row148.expectedCargo ?? ""); // A7
      expect(row148.targetRemoved ?? false, "0148 货位应被移除/标记已拿").toBe(true); // A8
      expect(row148.weaponActive, "0148 手持货物时武器应收起（active=-1）").toBe(-1); // A9
      expect(row148.actionNull ?? false, "0148 拿取动作应结束").toBe(true); // A10
      expect(row150.afterDrop1 && row150.afterDrop1.cargo, "0150 第一次放下后手部应为空").toBeNull(); // A11
      expect(row150.delta1 ?? 0, "0150 第一次放下后地面货物应 +1").toBe(1); // A12
      expect(row150.afterSecond && row150.afterSecond.cargo, "0150 第二次按下后手部仍应为空").toBeNull(); // A13
      expect(row150.delta2 ?? -1, "0150 第二次按下不应复制货物").toBe(0); // A14
      expect(summary.mismatches, "逐项核对差异应为空").toEqual([]); // A15
      expect(unmetRows, "三行均应执行，不得以 skip 充数").toEqual([]); // A16
    } finally {
      try {
        const held = await readMaskState(page).catch(() => null);
        if (held?.cargo) {
          const tap = await tapBackquote(page, { testInfo, reason: "b00-13-cleanup-drop" });
          await page.waitForTimeout(700);
          summary.observed.cleanupDrop = { cargo: held.cargo, ok: tap.ok };
        }
      } catch (error) {
        log("cleanup drop error", String(error?.message ?? error).slice(0, 140));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }
  });
});
