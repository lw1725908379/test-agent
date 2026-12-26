/**
 * ROW-254 RN-1127-0314/0316/0318｜有乘员时召回或还车 / 按右方括号键切台与关闭电台 / 普通车按N警笛权限核对
 * 一句话目的：有乘员召回 / 电台 / 普通车警笛
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：initTestEnv(roam)（失败 → scene skip 整链）→ 记录身份（必要时 GM 切平民以便使用停车终端，finally 恢复）
 *   A1 RN-1127-0314：
 *      前置：产品路径取得名下有 uid 的租车实体（已有场景内名下租车直接复用；否则 TP 最近停车终端按产品菜单 summon/rent 召回/租车）
 *      动作：真实站位到车门 → ctl.vehicle{seat:1} 坐副驾驶（单账号无第二真人乘客，玩家本人作为车内乘员）→
 *            ① 车内直接发 economy.recallVehicle → 产品规则拒绝（车内不可操作车库/召回，toast 采集）车/人保持；
 *            ② 长按交互键下车并站到停车终端旁 → 再次发 economy.recallVehicle → 产品受理并移除车辆实体与名下记录
 *      断言：① 上车后玩家位于副驾驶（seat=1）② 车内召回被拒且车/人保持 ③ 下车到终端旁召回受理且车辆移除
 *            ④ 召回后玩家不在车内（inVehicle=false）
 *      证据：314-before.png（副驾在车）/ 314-after.png（召回后）
 *   A2 RN-1127-0316：车内按 ] 切换电台，读 riding.radio 是否变化（截图不算音频通过）
 *   A3 RN-1127-0318：普通租车按 Q（源码）与 N（CSV）警笛均保持关闭（siren=false）
 *   Z 收尾：恢复身份 → 截图完整性 → result.json → 硬断言（三行均须 executed，不允许 skip 冒充通过）
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：环境初始化失败（剧情/场景/travel 无法建立）
 *   - state：停车终端不可用/无租车可召、车辆站位失败、无法坐入车内（input：站位或菜单）
 *
 * 资源预算：不登记一次性门柜；不 GM 发物。A1 召回会移除名下租车记录（产品经济后果，下次进城 prepareCityVehicle 可再租）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、314-before.png、314-after.png、316-before.png、316-after.png、318-before.png、318-after.png、z-cleanup.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：3–8 分钟（含终端/站位往返时取上限）。
 */

import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { act } from "../flows/guard.mjs";
import { describeVehicleState, readVehicleCaseState } from "../flows/vehicle-case.mjs";
import { boardRental } from "../flows/g2-dev-g2-02.mjs";
import { cycleRadio, tapSiren, recallOccupiedOwnedVehicle } from "../flows/g2-dev-g2-04.mjs";
import { gmIdentity } from "../flows/gm.mjs";
import { readMaskState, restoreIdentity } from "../flows/mask.mjs";

// [全 skip 零容忍] 场景初始化失败时用产品 travel.go 重新构造一次（force+ensureOnFoot），仍失败按硬失败抛错，不再跳过用例。
const initTestEnv = async (page, target, opts = {}) => {
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    const retry = await initTestEnvRaw(page, target, { ...(opts ?? {}), force: true, ensureOnFoot: true, why: `${opts?.why ?? "env-init"}:retry` })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    res = { ...retry, firstFailure: res?.reason ?? null, retryAttempted: true };
  }
  return res;
};

const SCENE_ID = "roam";
const steps = [];
const shots = [];
const summary = { rows: {}, gm: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-254", name: "RN-1127-0314/0316/0318｜有乘员时召回或还车 / 按右方括号键切台与关闭电台 / 普通车按N警笛权限核对", module: "载具与驾驶体验",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)), summary,
    }, null, 2));
  } catch { /* ignore */ }
};
const log = (...a) => console.log(new Date().toISOString(), "[chain]", ...a);
const addStep = (testInfo, name, status, message) => {
  name = humanStepName(name);
  message = humanStepMessage(message);
  steps.push({ name, status, message, durationMs: null });
  log(`步骤 ${steps.length} ${status} ${name} | ${message}`);
  saveResult(testInfo);
};
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 2; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(200);
  }
  const rec = { name, label, path: file, size };
  const i = shots.findIndex((s) => s.name === name);
  if (i >= 0) shots[i] = rec;
  else shots.push(rec);
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
};
const rowFailed = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "failed", kind, reason };
  addStep(testInfo, id, "failed", `前置未满足(${kind}): ${reason}`);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-254｜租车驾驶碰撞与后备箱", () => {
  test("RN-1127-0314/0316/0318｜有乘员时召回或还车 / 按右方括号键切台与关闭电台 / 普通车按N警笛权限核对", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    let identityBefore = null;
    try {
      const init = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-254" });
      if (!init.ok) { const failMsg = `前置未满足： 环境初始化失败（scene：${init.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      identityBefore = (await readMaskState(page))?.identity ?? "civilian";
      if (identityBefore !== "civilian") {
        const sw = await gmIdentity(page, "civilian").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        summary.gm.push({ action: "identity(civilian) 供停车终端", ok: sw?.ok !== false });
      }
      addStep(testInfo, "S0", "passed", describeVehicleState(await readVehicleCaseState(page)));
      await shot(page, testInfo, "00-env.png", "场景就绪");

      await runRecall(page, testInfo);
      await runRadio(page, testInfo);
      await runSiren(page, testInfo);

      const executed = Object.values(summary.rows).filter((r) => r.status === "executed");
      if (!executed.length) { const failMsg = `前置未满足： 三行均未执行（${Object.entries(summary.rows).map(([k, v]) => `${k}:${v.reason}`).join("；")}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); }
      if (summary.rows["RN-1127-0314"]?.status === "executed") {
        const r = summary.rows["RN-1127-0314"];
        expect(r.beforeSeat, "召回前玩家应坐在车内副驾驶（乘员）").toBe(1);
        expect(r.inCarRecallBlocked, "车内有乘员时直接召回应按规则被拒绝（车/人保持）").toBe(true);
        expect(r.recallAccepted, "下车到停车终端旁后产品应受理召回请求").toBe(true);
        expect(r.vehicleRemoved, "召回后车辆实体与名下记录应被移除").toBe(true);
        expect(r.ejected, "召回后场景内不再有玩家占用车辆（inVehicle=false）").toBe(true);
      }
      if (summary.rows["RN-1127-0316"]?.status === "executed") {
        const r = summary.rows["RN-1127-0316"];
        expect(r.changed, "按 ] 后电台字段应变化").toBe(true);
      }
      if (summary.rows["RN-1127-0318"]?.status === "executed") {
        const r = summary.rows["RN-1127-0318"];
        expect(r.sirenAfter, "普通租车警笛应保持关闭").toBe(false);
      }
      const unmetRows = Object.values(summary.rows).filter((r) => r.status !== "executed").map((r) => r.reason);
      expect(unmetRows, "三行业务均应执行（不允许行跳过冒充通过）").toEqual([]);
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      addStep(testInfo, "证据截图完整性", badShots.length ? "failed" : "passed", `共 ${shots.length} 张`);
      expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    } finally {
      if (identityBefore) await restoreIdentity(page, identityBefore).catch(() => undefined);
      await shot(page, testInfo, "z-cleanup.png", "收尾").catch(() => undefined);
      saveResult(testInfo);
    }
  });
});

async function runRecall(page, testInfo) {
  const id = "RN-1127-0314";
  await shot(page, testInfo, "314-before.png", "召回前");
  const r = await recallOccupiedOwnedVehicle(page, { act, testInfo });
  await shot(page, testInfo, "314-after.png", "召回后");
  summary.recall = {
    uid: r.uid ?? null, via: r.before?.ensured?.via ?? r.ensured?.via ?? null,
    passengerSeated: r.passengerSeated ?? null, beforeSeat: r.beforeSeat?.seat ?? null,
    inCarRecallBlocked: r.inCarRecallBlocked ?? null, inCarToasts: r.inCarToasts ?? [],
    terminal: r.terminal ?? null, terminalToasts: r.terminalToasts ?? [],
    vehicleRemoved: r.vehicleRemoved ?? null, ejected: r.ejected ?? null,
    after: r.afterSnap ? { owned: r.afterSnap.owned, liveOwned: r.afterSnap.liveOwned, playerInVehicle: r.afterSnap.playerInVehicle } : null,
  };
  if (!r.ok) return rowFailed(testInfo, id, r.stage === "stand" || r.stage === "board" ? "input" : "state", `有乘员召回规则验证未完成（stage=${r.stage} reason=${r.reason ?? "unknown"}）`);
  summary.rows[id] = {
    status: "executed", beforeSeat: r.beforeSeat?.seat ?? null, passengerSeated: r.passengerSeated === true,
    inCarRecallBlocked: r.inCarRecallBlocked === true, inCarToasts: r.inCarToasts,
    terminal: r.terminal, recallAccepted: r.recallAccepted === true,
    vehicleRemoved: r.vehicleRemoved === true, ejected: r.ejected === true, uid: r.uid,
    note: "单账号无第二真人乘员：玩家本人坐副驾（ctl.vehicle seat:1）作为车内乘员；车内直接召回被产品规则拒绝（车内不可操作车库/召回），下车到停车终端旁召回受理并移除车辆实体与名下记录",
  };
  addStep(testInfo, id, "passed", `seat=${r.beforeSeat?.seat} inCarBlocked=${r.inCarRecallBlocked} removed=${r.vehicleRemoved} ejected=${r.ejected}`);
}

async function runRadio(page, testInfo) {
  const id = "RN-1127-0316";
  if (!(await readVehicleCaseState(page)).player?.inVehicle) {
    const b = await boardRental(page, act, testInfo, summary.gm);
    if (!b.ok) return rowFailed(testInfo, id, "input", "电台前未在车内（站位）");
  }
  await shot(page, testInfo, "316-before.png", "电台前");
  const a = await cycleRadio(page, act, testInfo, 1);
  const b = await cycleRadio(page, act, testInfo, 2);
  await shot(page, testInfo, "316-after.png", "电台后");
  const changed = a.changed === true || b.changed === true || a.before !== b.after;
  summary.rows[id] = {
    status: "executed", changed, a, b, note: "截图不算音频通过；只读 riding.radio",
  };
  addStep(testInfo, id, "passed", `radio ${a.before}→${a.after}→${b.after} changed=${changed}`);
}

async function runSiren(page, testInfo) {
  const id = "RN-1127-0318";
  if (!(await readVehicleCaseState(page)).player?.inVehicle) {
    const b = await boardRental(page, act, testInfo, summary.gm);
    if (!b.ok) return rowFailed(testInfo, id, "input", "警笛前未在车内（站位）");
  }
  await shot(page, testInfo, "318-before.png", "警笛前");
  const q = await tapSiren(page, act, testInfo);
  await act(page, async () => { await page.keyboard.press("n"); }, { testInfo, reason: "siren-n-csv", aliveProbe: false, allowPromptMenu: true });
  const afterN = (await readVehicleCaseState(page)).riding?.siren === true;
  await shot(page, testInfo, "318-after.png", "警笛后");
  summary.rows[id] = {
    status: "executed", sirenAfter: q.after === true || afterN, q, afterN,
    note: "CSV N；源码 KeyQ；普通车不得开警笛",
  };
  addStep(testInfo, id, "passed", `siren Q=${q.after} N=${afterN}`);
}
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
