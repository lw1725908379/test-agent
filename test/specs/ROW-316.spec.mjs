/**
 * ROW-316 RN-1127-0493｜刷新与联机房观察洗钱台
 * 一句话目的：在隔离单机 slot（?backend=local&slot=b09_316）经 GM setup（deposit/cash/rent1）与产品命令（base.deposit/base.launder/base.launderActive + GM h1 推进）
 *            构造住宅洗钱台可观察状态（bench dirty→clean、active、建筑现金/存款/现金）→ 落盘 g.save → 整页刷新 → 主菜单真实点「出发」→ showHome →
 *            产品 travel.go 回自有据点 → 重新检查洗钱台与余额并与刷新前对比记录（记录型，不预设恢复表现）；联机共享房（房主在线同据点）需第二账号，
 *            记录为「待确认」并写 limitation，不以单机结果代替联机结论。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 隔离：browser.newContext（openSoloGame，独立 slot b09_316，空 localStorage）；GM 仅在该可丢弃隔离 slot 做 setup（tools.gm deposit/cash/rent1/h1）；
 *     结束关闭 context，不触碰 lane 账号/共享房。不写死坐标（自有建筑目标运行时读取 + prepareCityLootStand 站位，失败回退 resolveStand）。
 *   - 源码口径（D:\codes\redname @ 47d35716ec 只读）：
 *       洗钱 `core/systems/base/laundering.ts`（bench dirty/clean/active/elapsed/launderTickH/cableCut；loadLaunder 建筑现金→dirty 需 bankOpen；setLaunderActive；tickDesk 每 30s 周期
 *       按 launderBreakdown 速率结算 → settle 记入 clean；registerSystem base_laundering tickServer 在 !g.hosted 时 tickLaundry）；
 *       `core/systems/base/index.ts:344-360 base.deposit`（ownBuilding+enterableBuilding 距建筑≤6m+cashCap；bld_trailer cashCap=5,000,000）、`:692-698 commandBench`、
 *       `:1084-1099 base.launder/base.launderActive/base.takeClean`；`core/data/laundering.ts:20-44`；`items-weapons.json bld_trailer.builtin=[bench_launder,bench_laptop]`。
 *       单机存档/刷新 `core/soloSave.ts:5-13,51-88`（slot 键 `robrun.slot.<slot>.robrun.save`={profile,server}）；`core/game.ts:500-524`（load 恢复 server + advance(offlineSec) 离线补算）、
 *       `:562-606 save/writeSave`；`main.ts:1054-1058 pagehide→g.save`；`ui/boot.ts:18-28 showHome`（本地已有州服→map）；`ui/panels/servers.ts:111-116 startSoloFromMenu`。
 *       建地 GM：`core/systems/tools.ts:186 gmRent` → `core/systems/base/index.ts:262-291 gmClaimPlot`（newStarterBuildings→bld_trailer 含 bench_launder）。
 *   - 等待全部 pollUntil（base.deposit/launder/active 前后字段、h1 推进 clean>0/dirty 减少、启动主菜单、产物回据点、loading 清）；固定 sleep 仅截图/落盘防抖。
 *   - 硬断言只读产品状态/DOM：刷新前后 bench/钱包快照完整、刷新进据点成功、bench 仍在、对比 diff 落盘；联机共享房 status=待确认 + limitation；problems=[]；证据 >1KB。
 *   - 资源预算：隔离 slot 内 GM deposit（开户+$500000 存款）/cash（+$100000 现金）/rent1（一级地块+starter trailer）/h1（推进 1h）；结束关闭 context 丢弃；不改 lane/共享房。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：openSoloGame(browser,{slot:"b09_316"}) 成功（隔离 incognito + 单机入口 + 主菜单出发 → 红名号；失败 → 0493 scene skip）
 *      动作：closeAllVisiblePanels；读基线（readLaunderState）；截 00-env-solo.png
 *   A 组 RN-1127-0493 刷新与联机房观察洗钱台
 *      前置：S0 就绪；setupSoloLaunder（GM deposit/cash/rent1 → 读建筑/bench → soloTravelTo(settlementId) → 站位 → base.deposit 5000 → base.launder 3600 →
 *            base.launderActive true → GM h1 推进 → 轮询 clean>0/dirty 减少）；失败 → input/state/scene skip 并写 stage/reason
 *      动作：记录 before 快照（dirty/clean/active/building cash/wallet/serverId）→ 截 01-launder-before-reload.png → flushSoloSave（g.save 回读）
 *            → reloadSoloResumeSettlement（page.reload → 等本地启动主菜单 → 真实点「出发」→ showHome → soloTravelTo(settlementId)）
 *            → readLaunderState after → 截 02-after-reload-scene.png、03-launder-after-reload.png → compareLaunderStates（diff/persisted 记录）
 *            → 联机共享房：记录 onlineShared={available:false,status:"待确认",reason:需第二账号且房主在线同据点} + limitation（不以单机结果代替联机结论）
 *      断言：构造成功（bankOpen、settlementId/building/bench、deposit/launder/active 前后字段满足、clean>0 或 dirty 减少）；刷新前快照完整；
 *            刷新成功进据点（locId=settlementId、loading 隐藏）；刷新后 building/bench 仍在且快照完整；diff/persisted 落盘；onlineShared.status=待确认；problems=[]
 *      证据：01-launder-before-reload.png、02-after-reload-scene.png、03-launder-after-reload.png
 *   Z 收尾（finally 必跑）
 *      动作：closeAllVisiblePanels → 截 99-restored.png → closeIsolated(context) → attach/save
 *      断言：badShots=[]；0493 executed；problems=[]；persisted.benchPresentAfter=true；onlineShared.status=待确认；unmetRows===[]。
 *
 * 前置 / skip 条件（全部 前置未满足）：
 *   - scene：openSoloGame 失败；刷新启动/续档进据点失败（reload/boot/travel）
 *   - state：GM 建地/建筑/bench 缺失；base.deposit/base.launder/base.launderActive 未生效或无洗钱可观察状态（clean=0 且 dirty 未变）
 *   - inventory：无
 *   - input：自有建筑站位失败（prepareCityLootStand + resolveStand 回退）；base.* 命令被拒（突袭封锁等）
 *
 * 资源预算：隔离 incognito context + slot b09_316；GM 仅在该可丢弃 slot 做 setup（deposit/cash/rent1/h1）；不改 lane/共享房；结束关闭 context。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env-solo.png、01-launder-before-reload.png、02-after-reload-scene.png、03-launder-after-reload.png、99-restored.png
 *
 * 断言顺序：边执行边截图/落盘 → finally 收尾 → unmetRows 非空 跳过用例 → 已执行行硬断言（problems/构造/刷新进据点/before-after/persisted/onlineShared）→ 截图完整性 → unmetRows===[]。
 * 预期耗时：2.5–4.5 分钟（openSolo 15–40s + GM/建地/travel 10–30s + 站位/洗钱/推进 10–20s + reload 续档进据点 20–60s + 收尾；test.setTimeout 420s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { closeIsolated } from "../flows/b02-dev-b02-01.mjs";
import { openSoloGame as openSoloGameRaw, closeAllVisiblePanels } from "../flows/b09-dev-b09-06.mjs";
import {
  readLaunderState, setupSoloLaunder, flushSoloSave, reloadSoloResumeSettlement, compareLaunderStates,
} from "../flows/g5-dev-g5-06.mjs";

// [全 skip 零容忍] 环境构造失败时自动重试一次（隔离 context/产品入口重建），仍失败由调用点按硬失败抛出，不再 跳过用例 落地。
const retryOnceSetup = async (fn, label) => {
  let r = await fn().catch((e) => ({ ok: false, reason: `${label}: ${String(e?.message ?? e)}` }));
  if (!r?.ok) {
    if (r?.context && typeof r.context.close === "function") await r.context.close().catch(() => undefined);
    r = await fn().catch((e) => ({ ok: false, reason: `${label}-retry: ${String(e?.message ?? e)}` }));
  }
  return r;
};

const openSoloGame = (browser, opts = {}) => retryOnceSetup(() => openSoloGameRaw(browser, opts), "openSoloGame");

const CASE_ID = "ROW-316";
const ROW_0493 = "RN-1127-0493";
const SOLO_SLOT = "b09_316";
const ONLINE_SHARED = {
  available: false,
  status: "待确认",
  reason: "需第二账号且房主在线并处于同一共享据点（单账号环境无法进入联机共享房；不同 slot ≠ 服务端角色隔离；不以单机结果代替联机结论）",
};

const steps = [];
const shots = [];
const unmetRows = [];
const rows = { [ROW_0493]: { status: "pending" } };
const summary = { wi: "DEV-G5-06", caseId: CASE_ID, rows, observed: {}, setup: {}, cleanup: {}, limitations: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: ROW_0493,
      name: "RN-1127-0493｜刷新与联机房观察洗钱台",
      module: "基地经营与黑市劫案", wi: "DEV-G5-06",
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

test.describe("ROW-316｜住宅洗钱台", () => {
  test("RN-1127-0493｜刷新与联机房观察洗钱台", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { browser } = game;
    saveResult(testInfo);
    let solo = null;
    let page = null;
    let context = null;

    try {
      await test.step("S0 隔离单机档（slot b09_316）", async () => {
        solo = await openSoloGame(browser, { slot: SOLO_SLOT, reason: CASE_ID });
        page = solo.page;
        context = solo.context;
        if (!solo.ok || !page) {
          addStep(testInfo, "S0 隔离单机档", "failed", `隔离单机档未就绪（stage=${solo.stage} reason=${solo.reason ?? "unknown"}）`);
          summary.setup.solo = { ok: false, stage: solo.stage, reason: solo.reason ?? "unknown" };
          return;
        }
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        await page.bringToFront().catch(() => undefined);
        const st = await readLaunderState(page);
        summary.setup.solo = { ok: st.ok === true, remote: st.remote === true, hasServer: st.hasServer === true, locId: st.locId, url: solo.url, slotKeys: st.slotKeys ?? [] };
        await shot(page, testInfo, "00-env-solo.png", "隔离单机档（slot b09_316）初始现场");
        addStep(testInfo, "S0 隔离单机档", st.ok ? "passed" : "failed", `URL=${solo.url} 单机=${st.remote ? "否" : "是"} 有州服=${st.hasServer ? "是" : "否"} 场景=${st.locId ?? "无"} 存档槽键=${(st.slotKeys ?? []).join("/") || "无"}`);
      });

      await test.step("A 组 RN-1127-0493 刷新与联机房观察洗钱台", async () => {
        if (!solo?.ok || !page) {
          markRowFailed(testInfo, ROW_0493, "scene", `隔离单机档未就绪（${solo?.stage ?? "?"}:${solo?.reason ?? "unknown"}）`);
          return;
        }
        const setup = await setupSoloLaunder(page, { testInfo });
        summary.setup.launder = { ok: setup.ok, stage: setup.stage, reason: setup.reason ?? null, uid: setup.uid, benchUid: setup.benchUid, settlementId: setup.settlementId, phases: setup.phases, gm: setup.gm, advance: setup.advance ?? null, stand: setup.stand ?? null };
        if (!setup.ok) {
          const kind = setup.stage === "input" ? "input" : (setup.stage === "scene" ? "scene" : "state");
          markRowFailed(testInfo, ROW_0493, kind, `单机洗钱台前置未构造成功（${setup.stage}:${setup.reason ?? "unknown"}）`);
          return;
        }
        const before = setup.after ?? await readLaunderState(page);
        const bBench = ((before.buildings ?? []).find((x) => x.uid === setup.uid)?.benches ?? []).find((bb) => bb.uid === setup.benchUid) ?? null;
        await shot(page, testInfo, "01-launder-before-reload.png", "刷新前洗钱台与余额（已产生可观察状态）");
        const save = await flushSoloSave(page);
        summary.observed.save = save;
        const beforeSummary = { locId: before.locId, settlementId: setup.settlementId, plotId: before.plotId, serverId: before.serverId, serverName: before.serverName, bankOpen: before.bankOpen, wallet: before.wallet, building: (before.buildings ?? []).find((x) => x.uid === setup.uid) ?? null, bench: bBench, slotKeys: before.slotKeys, hasSlotSave: before.hasSlotSave };

        const reload = await reloadSoloResumeSettlement(page, { settlementId: setup.settlementId, testInfo });
        summary.observed.reload = { ok: reload.ok, stage: reload.stage, reason: reload.reason ?? null, reloadError: reload.reloadError ?? null, boot: reload.boot ?? null, runClick: reload.runClick ?? null, homePanels: reload.homePanels ?? null, travel: reload.travel ?? null };
        if (!reload.ok) {
          const kind = reload.stage === "click" ? "input" : "scene";
          markRowFailed(testInfo, ROW_0493, kind, `刷新后续档进据点失败（${reload.stage}:${reload.reason ?? "unknown"}）`);
          return;
        }
        const after = reload.state ?? await readLaunderState(page);
        await shot(page, testInfo, "02-after-reload-scene.png", "刷新后续档回到自有据点场景");
        await shot(page, testInfo, "03-launder-after-reload.png", "刷新后重新检查洗钱台与余额");
        const cmp = compareLaunderStates(before, after, { uid: setup.uid, benchUid: setup.benchUid });
        const problems = [];
        const limits = [];
        if (!beforeSummary.bench) problems.push("刷新前未读到洗钱台状态（bench 缺失）");
        if (!after.ok) problems.push(`刷新后洗钱台状态不可读（${after.reason ?? "unknown"}）`);
        if (!cmp.persisted.buildingPresentAfter) problems.push("刷新后自有建筑不在存档/基地状态（building 缺失）");
        if (!cmp.persisted.benchPresentAfter) problems.push("刷新后洗钱台（bench_launder）缺失");
        if (!save?.ok) limits.push(`g.save() 落盘回读异常（${save?.reason ?? "unknown"} state=${save?.state ?? "无"}）；pagehide 仍会触发保存`);
        limits.push(`刷新前后对比（记录型）：dirty ${cmp.fields.dirty.before}→${cmp.fields.dirty.after}；clean ${cmp.fields.clean.before}→${cmp.fields.clean.after}；active ${cmp.fields.active.before ? "是" : "否"}→${cmp.fields.active.after ? "是" : "否"}；建筑现金 ${cmp.fields.buildingCash.before}→${cmp.fields.buildingCash.after}；随身现金 ${cmp.fields.cash.before}→${cmp.fields.cash.after}；存款 ${cmp.fields.deposit.before}→${cmp.fields.deposit.after}；bankOpen ${cmp.fields.bankOpen.before ? "是" : "否"}→${cmp.fields.bankOpen.after ? "是" : "否"}（刷新离线补算可能推进洗钱，按实测记录）`);
        limits.push("单机存档键：core/soloSave.ts `robrun.slot.<slot>.robrun.save` = {profile,server}；刷新由本地启动主菜单→出发→showHome(map)→travel.go 回据点；单机存档恢复走 game.ts:500-524（含 advance 离线补算）");
        limits.push(`联机共享房：${ONLINE_SHARED.reason} → 共享房表现标「待确认」，不以单机结果代替联机结论`);
        for (const x of limits) summary.limitations.push(`0493 ${x}`);
        rows[ROW_0493] = {
          status: "executed",
          recorded: true,
          setup: { uid: setup.uid, benchUid: setup.benchUid, settlementId: setup.settlementId, stand: setup.stand ?? null, phases: setup.phases, gm: setup.gm, advance: setup.advance ?? null },
          save: { ok: save?.ok === true, state: save?.state ?? null, reason: save?.reason ?? null },
          before: beforeSummary,
          after: { locId: after.locId, locKind: after.locKind, loadingVisible: after.loadingVisible !== true, serverId: after.serverId, serverName: after.serverName, bankOpen: after.bankOpen, wallet: after.wallet, building: cmp.after.building, bench: cmp.after.bench, slotKeys: after.slotKeys, hasSlotSave: after.hasSlotSave, href: after.href },
          reload: summary.observed.reload,
          diff: cmp.diff,
          persisted: cmp.persisted,
          onlineShared: ONLINE_SHARED,
          limitations: limits,
          problems,
          sourceMap: "core/systems/base/laundering.ts:55-205；core/systems/base/index.ts:262-291,344-360,692-698,924-930,1084-1099；core/data/laundering.ts:20-44；core/soloSave.ts:5-13,51-88；core/game.ts:500-524,562-606,647-660；main.ts:1054-1058；ui/boot.ts:18-28；ui/panels/servers.ts:111-116；flows/g5-dev-g5-06.mjs；flows/b08-dev-b08-02.mjs；flows/loot-interact.mjs prepareCityLootStand",
          visualEvidence: ["screenshot:01-launder-before-reload.png", "screenshot:02-after-reload-scene.png", "screenshot:03-launder-after-reload.png"],
        };
        addStep(testInfo, "0493 刷新与联机房观察洗钱台", problems.length ? "failed" : "passed",
          `建筑=${setup.uid} 洗钱台=${setup.benchUid} 刷新前 dirty=${cmp.fields.dirty.before} clean=${cmp.fields.clean.before} active=${cmp.fields.active.before ? "是" : "否"} 建筑现金=${cmp.fields.buildingCash.before} 现金=${cmp.fields.cash.before} 存款=${cmp.fields.deposit.before} → 刷新后 dirty=${cmp.fields.dirty.after} clean=${cmp.fields.clean.after} active=${cmp.fields.active.after ? "是" : "否"} 建筑现金=${cmp.fields.buildingCash.after} 现金=${cmp.fields.cash.after} 存款=${cmp.fields.deposit.after} 刷新后据点=${after.locId ?? "无"} 联机共享房=${ONLINE_SHARED.status} problems=${problems.join("；") || "无"}`);
      });
    } finally {
      try {
        if (page && !page.isClosed()) {
          await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
          await shot(page, testInfo, "99-restored.png", "收尾：关闭面板（隔离单机档）").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
          const cur = await readLaunderState(page).catch(() => null);
          summary.cleanup = { contextClosed: true, slot: SOLO_SLOT, locId: cur?.locId ?? null, serverId: cur?.serverId ?? null };
        } else {
          summary.cleanup = { contextClosed: true, slot: SOLO_SLOT };
        }
        await closeIsolated(context).catch(() => undefined);
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (rows[ROW_0493]?.status === "executed") {
      expect(rows[ROW_0493].problems, `0493 洗钱台刷新问题：${(rows[ROW_0493].problems ?? []).join("；") || "无"}`).toEqual([]);
      expect(rows[ROW_0493].recorded, "0493 应记录刷新前后洗钱台与余额").toBe(true);
      expect(rows[ROW_0493].persisted?.benchPresentAfter ?? false, "0493 刷新后洗钱台应仍在存档/基地状态").toBe(true);
      expect(rows[ROW_0493].persisted?.buildingPresentAfter ?? false, "0493 刷新后自有建筑应保留").toBe(true);
      expect(rows[ROW_0493].onlineShared?.status ?? "", "0493 联机共享房表现应标待确认").toBe("待确认");
    }
    if (unmetRows.length) {
      addStep(testInfo, "Z 前置未满足汇总", "failed", `前置未满足： 存在未执行行（${unmetRows.map((r) => `${r.id}:${r.kind}:${r.reason}`).join("；")}）`);
    }
    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]);
    expect(rows[ROW_0493]?.status ?? "", "0493 应实际执行").toBe("executed");
    expect(unmetRows, "全部业务行应已执行（多行 spec 不允许跳过行冒充通过）").toEqual([]);
  });
});
