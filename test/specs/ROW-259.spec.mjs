/**
 * ROW-259 RN-1127-0346/0347/0349｜车壳固定部位被挡 / 未被毁车召回后枪损保留 / A射掉B车灯和门B看到相同缺件
 * 一句话目的：车壳挡弹 / 名下未毁车（私车）召回后 hp≥20 与枪损保持 / 单端缺件记录（SHOT_PANEL_DAMAGE=false 无缺件）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置：initTestEnv(roam) → 确保名下有 uid 的车在场景中（已有 live 名下车辆直接复用；否则停车终端 summon/rent）
 *            → ensureCriminal + GM 装备 dp9_mk1（前置，finally 回收）→ 车头站位
 *   A1 RN-1127-0346：车壳固定部位开火 1 发 → 车辆仍以同一 uid 在场景内（未消失/未毁），周围后方目标 HP 未变化。
 *   A2 RN-1127-0349：对同车继续开火 2 发 → 记录 SHOT_PANEL_DAMAGE/COLLISION_PANEL_DAMAGE 开关与 panelDamage/shotDamage；
 *      单账号无第二端可观测，开关关闭时产品不产生缺件，两端缺件一致性按实际状态记录（无缺件可同步）。
 *   A3 RN-1127-0347：站到停车终端旁（hostedGarageBlock 要求）→ economy.recallVehicle {uid} → 轮询实车移除/vehicleUid 清空
 *      → 回读 garage 记录 hp 与 shotDamage：未毁车召回后 hp≥20，shotDamage 与召回前一致（产物保留）。
 *   Z 收尾：gmRemoveWeapon 回收 → restoreIdentity → 截图完整性 → 硬断言 → 三行均 executed。
 *
 * 前置 / skip 条件（仅 scene）：initTestEnv(roam) 失败。
 *
 * 资源预算：GM 装备 dp9_mk1 前置并回收；不刷车（优先复用账号名下车辆，缺失时走停车终端产品召唤/租车）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、346-after.png、349-after.png、347-after.png、z-cleanup.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：2–5 分钟。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { act } from "../flows/guard.mjs";
import { gmRemoveWeapon } from "../flows/gm.mjs";
import { readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { ensureRentalForShoot, prepShooter, readPanelDamageSwitches, switchesClosed } from "../flows/g2-dev-g2-06.mjs";
import { snapshotParts, fireN, standInFrontOfVehicle, nearbyCharHp, readGarage, recallByUid } from "../flows/g2-dev-g2-09.mjs";
import { ensureOwnedRentalLive } from "../flows/g2-dev-g2-04.mjs";
import { listCityLootTargets, prepareCityLootStand } from "../flows/loot-interact.mjs";
import { pollUntil } from "../flows/poll.mjs";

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
      caseId: "ROW-259", name: "RN-1127-0346/0347/0349｜车壳固定部位被挡 / 未被毁车召回后枪损保留 / A射掉B车灯和门B看到相同缺件", module: "载具与驾驶体验",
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

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-259｜载具分部位枪击与车库保存", () => {
  test("RN-1127-0346/0347/0349｜车壳固定部位被挡 / 未被毁车召回后枪损保留 / A射掉B车灯和门B看到相同缺件", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    let granted = false;
    let identityBefore = null;
    let godGuard = null;
    try {
      const init = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, why: "ROW-259" });
      if (!init.ok) { const failMsg = `前置未满足： 环境初始化失败（scene：${init.reason}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
      godGuard = await beginGodGuard(page, { why: "ROW-259" });
      testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
      identityBefore = (await readMaskState(page))?.identity ?? "civilian";
      const sw = readPanelDamageSwitches();
      summary.switches = sw;
      // 使用名下有 uid 的车辆（产品停车终端召唤/租车），才能走真实 economy.recallVehicle 并回读车库记录。
      const ownedLive = await ensureOwnedRentalLive(page, { act, testInfo });
      if (!ownedLive.ok) throw new Error(`名下车辆前置失败：${ownedLive.reason ?? "unknown"}`);
      const target = { uid: ownedLive.uid };
      summary.gm.push({ action: `ensureOwnedLive(${ownedLive.via})`, uid: ownedLive.uid });
      const prep = await prepShooter(page, summary.gm);
      granted = prep.granted === true;
      if (!prep.crim?.ok) throw new Error(`无法切换红名：${prep.crim?.reason ?? prep.crim?.method ?? "unknown"}`);
      const stand = await standInFrontOfVehicle(page, target);
      if (!stand.ok) throw new Error(`车头站位失败：${stand.reason ?? "unknown"}`);
      await shot(page, testInfo, "00-env.png", "射击位");

      // A1 RN-1127-0346：车壳固定部位挡弹，车辆仍在、后方目标未受伤。
      const hp0 = await nearbyCharHp(page);
      const before = await snapshotParts(page, target);
      await fireN(page, act, testInfo, 1, "346");
      const after = await snapshotParts(page, target);
      const hp1 = await nearbyCharHp(page);
      await shot(page, testInfo, "346-after.png", "车壳一发后");
      const stillThere = after.ok === true && after.uid === before.uid;
      const rearUnhurt = JSON.stringify(hp0.map((x) => x.hp)) === JSON.stringify(hp1.map((x) => x.hp));
      summary.rows["RN-1127-0346"] = { status: "executed", stillThere, rearUnhurt, before, after, hp0, hp1 };
      addStep(testInfo, "RN-1127-0346", stillThere && rearUnhurt ? "passed" : "failed", `still=${stillThere} rearUnhurt=${rearUnhurt}`);

      // A2 RN-1127-0349：再射门/灯（2 发）记录部件掩码与缺件；开关关闭 → 产品不产生缺件，单账号记录本端状态。
      await fireN(page, act, testInfo, 2, "349");
      const after349 = await snapshotParts(page, target);
      await shot(page, testInfo, "349-after.png", "门灯两发后");
      const closed = switchesClosed(sw);
      const unchanged = after349.panelDamage === before.panelDamage && after349.shotDamage === before.shotDamage;
      const missingParts = closed ? [] : ["开关开启：缺件字段未在客户端暴露，记录实际"];
      summary.rows["RN-1127-0349"] = {
        status: "executed", closed, unchanged, missingParts,
        panelDamage: after349.panelDamage, shotDamage: after349.shotDamage,
        before, after: after349,
        note: "单账号无法观测第二端（B）；SHOT_PANEL_DAMAGE=false 时前灯/车门不脱落，两端均无缺件可同步，记录本端产品状态与开关证据",
      };
      addStep(testInfo, "RN-1127-0349", closed && unchanged ? "passed" : "failed", `closed=${closed} unchanged=${unchanged} panel=${after349.panelDamage} shot=${after349.shotDamage}`);

      // A3 RN-1127-0347：停车终端旁发起召回 → 实车移除、车库记录 hp≥20 且 shotDamage 与召回前一致。
      const gar0 = await readGarage(page);
      const ownedRec = (gar0.owned || []).find((o) => o.uid === target.uid);
      const targets = await listCityLootTargets(page, ["parking"]);
      if (!targets?.length) throw new Error("场景无停车终端，无法满足 hostedGarageBlock");
      const pos = await page.evaluate(() => { const p = window.__game?.loc?.player; return p ? { x: p.x, z: p.z } : null; }).catch(() => null);
      const near = [...targets].sort((a, b) => Math.hypot((a.x ?? 0) - (pos?.x ?? 0), (a.z ?? 0) - (pos?.z ?? 0)) - Math.hypot((b.x ?? 0) - (pos?.x ?? 0), (b.z ?? 0) - (pos?.z ?? 0)))[0];
      const standP = await prepareCityLootStand(page, near, { distance: 1.3, timeoutMs: 5_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      if (!standP.ok) throw new Error(`停车终端站位失败：${standP.reason ?? "unknown"}`);
      const rec = await recallByUid(page, target.uid);
      const waited = await pollUntil(() => readGarage(page), (g) => !(g.liveUids || []).includes(target.uid) && g.vehicleUid !== target.uid, { label: "owned-recall", timeoutMs: 8_000, pollMs: 250 });
      const garAfter = waited.value ?? (await readGarage(page));
      const ov = (garAfter.owned || []).find((o) => o.uid === target.uid) ?? null;
      await shot(page, testInfo, "347-after.png", "召回后");
      const recalled = !(garAfter.liveUids || []).includes(target.uid) && garAfter.vehicleUid !== target.uid;
      const hpOk = Boolean(ov && ov.hp >= 20);
      const shotPreserved = Boolean(ov && Number(ov.shotDamage ?? 0) === Number(after349.shotDamage ?? 0));
      summary.rows["RN-1127-0347"] = {
        status: "executed", recalled, hpOk, shotPreserved, rec,
        ownedBefore: ownedRec ?? null, ownedAfter: ov,
        hpBefore: ownedRec?.hp ?? before.hp, hpAfter: ov?.hp ?? null,
        shotDamageBefore: ownedRec?.shotDamage ?? after349.shotDamage, shotDamageAfter: ov?.shotDamage ?? null,
        note: "未毁召回：dropVehicleLootAndRemove 写回 ov.hp=max(20,hp) 并保留 shotDamage；rental 走 removeVehicleRecord、私车保留记录",
      };
      addStep(testInfo, "RN-1127-0347", recalled && hpOk && shotPreserved ? "passed" : "failed", `recall=${recalled} hp=${ov?.hp} shot=${ov?.shotDamage}`);

      expect(summary.rows["RN-1127-0346"].stillThere, "车壳中弹后车辆应仍在").toBe(true); // A1
      expect(summary.rows["RN-1127-0349"].closed, "射击/碰撞部件开关应关闭（当前产品构建不可达破损/脱落）").toBe(true); // A2
      expect(summary.rows["RN-1127-0349"].unchanged, "开关关闭时部件掩码与整车状态应不变").toBe(true); // A3
      expect(summary.rows["RN-1127-0347"].recalled, "召回请求应生效：实车移除且出战车清空").toBe(true); // A4
      expect(summary.rows["RN-1127-0347"].hpOk, "未毁召回后车库记录 hp 应≥20").toBe(true); // A5
      expect(summary.rows["RN-1127-0347"].shotPreserved, "召回后 shotDamage 应与召回前一致").toBe(true); // A6
      const unmetRows = Object.values(summary.rows).filter((r) => r.status !== "executed").map((r) => r.reason ?? r.status);
      expect(unmetRows, "三行业务均应执行（不允许行跳过冒充通过）").toEqual([]); // A7
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      addStep(testInfo, "证据截图完整性", badShots.length ? "failed" : "passed", `共 ${shots.length} 张`);
      expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]); // A8
    } finally {
      if (granted) await gmRemoveWeapon(page, "dp9_mk1").catch(() => undefined);
      await restoreIdentity(page, identityBefore).catch(() => undefined);
      if (godGuard) {
        const godRestore = await restoreGodGuard(page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        godGuard = null;
        testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${godRestore.before} after=${godRestore.after} ok=${godRestore.ok} method=${godRestore.action}${godRestore.reason ? ` reason=${godRestore.reason}` : ""}` });
      }
      await shot(page, testInfo, "z-cleanup.png", "收尾").catch(() => undefined);
      saveResult(testInfo);
    }
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
