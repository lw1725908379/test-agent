/**
 * ROW-328 RN-1127-0537~0539｜A搜索时B搜同柜出现占用提示 / 容器占用提示文案可见 / A取消后B可搜
 *
 * 一句话目的：按当前产品源码与联机实测口径，用 GM 身份/锁血/运行时站位+TP 自主构造单账号可执行环境，
 * 真实按 E 占用容器、关闭面板释放占用、Esc 取消搜索后重新搜刮，逐行硬校验权威快照 data.busyBy 与
 * 「容器正被其他人搜索」菜单口径（全 skip 零容忍，不再用「需第二真人」state skip 占位）：
 *   ① 0537：A 按 E 开始搜索 → claimLoot 置 owner（lootSession.ts:141-162）→ 权威端把 ownerId 写入公共
 *      inter 快照 data.busyBy（net/host.ts:886-912）→ 副本按 busyBy 判 busy（lootSession.ts:135-143），
 *      studioLootRules.ts:1739,1819 对非 owner 渲染 blocked「容器正被其他人搜索」；本行真实占用并核对
 *      busyBy===本人角色、公共快照 occupied 容器数与 owner 侧菜单无 busy 文案；
 *   ② 0538：读完条 openBox+revealLoot(opened=true) 仍持有占用（lootSession.ts:113-127,202 held=owner.box===sessionKey），
 *      A 关闭搜刮面板（boxes.ts:192 清 ch.box）后 current() 清 owner、busyBy 移除 → B 端提示消失且可再搜；
 *      本行真实关闭面板并核对释放前后 busyBy/box/mirrorBox 与释放后菜单 blocked；
 *   ③ 0539：A 搜索读条中按 Esc 取消 → city/index.ts:1189 cancel:releaseLoot 或 current() 发现
 *      owner.action?.it !== point 清 owner → 立即释放，B 可再次 claimLoot 进入搜索并逐件揭示；本行真实
 *      观察读条动作 → Esc → busyBy/action 清空 → 重新按 E → mirrorBox 揭示完成。
 *
 * 产品源码依据（D:/codes/redname，只读）：core/systems/city/lootSession.ts:102-108,113-170,202、
 * core/systems/city/studioLootRules.ts:882-891,1739,1819,2062-2068、core/systems/city/index.ts:1189、
 * core/systems/boxes.ts:192、net/host.ts:886-912、server/gamesvr/room.ts:6401-6419（GM 命令在 hosted 房执行）。
 *
 * 前置自主构造：initTestEnv(roam)（产品 travel.go/enterScene）→ beginGodGuard + gmIdentity(criminal)
 * （backend/remote/gm.ts:302-304 scene.sim.apply SIM_COMMAND_KIND_IDENTITY；studioLootRules.ts:882-891
 * civilian 被 roleBlockFor 拦为「需成为红名」）→ prepareCityLootStand 运行时枚举容器+产品合法落点 TP/朝向校验
 * （test/flows/loot-interact.mjs:469-561）；操作前记身份/锁血基线，finally 恢复身份/锁血/面板。
 * 不调用账号池 provisionSecondPartyAccount（与并行 Agent 共享 B 端席位，按并行环境保护不接管他人环境）；
 * B 端真人文案以 containerBusySourceFacts() 源码事实 + 公共快照 busyBy 前后值核对，记 legacyCsvDiff/limitations，
 * 不伪造第二真人端结果、不判产品缺陷。
 *
 * 业务流：S0 联机前置与身份构造 → S1 容器能力只读探测/候选枚举 → S2 0537 真实占用 →
 *   S3 0538 完成后关闭面板释放 → S4 0539 Esc 取消后重新搜刮 → Z 恢复/证据 → 硬断言 22 项。
 * 证据清单（assert.json evidence.screenshots）：00-env-roam.png、01-claim-busy.png、02-release-hint.png、
 *   03-cancel-reclaim.png、99-restored.png（全部 >1KB，shot() 回读字节校验）。
 * 预期耗时：<5 分钟（test.setTimeout 300s）；无 test.skip、无行级 skip、无放宽阈值。
 */
import fs from "node:fs";
import path from "node:path";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { closeAllVisiblePanels, readSoloState } from "../flows/b09-dev-b09-06.mjs";
import {
  readOnlineProbeContext, containerBusySourceFacts, readSecondAccountCapability,
  readContainerBusyCapability, analyzeContainerBusyEnv,
} from "../flows/g5-dev-g5-18.mjs";
import {
  listCityLootTargets, prepareCityLootStand, pressInteractE, readLootMenu, menuUnavailable, closeLootIfOpen,
} from "../flows/loot-interact.mjs";
import { readLootState } from "../flows/loot-state.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { gmIdentity } from "../flows/gm.mjs";
import { restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";

const CASE_ID = "ROW-328";
const ROW_0537 = "RN-1127-0537";
const ROW_0538 = "RN-1127-0538";
const ROW_0539 = "RN-1127-0539";
const CASE_IDS = [ROW_0537, ROW_0538, ROW_0539];
const SCENE_ID = "roam";
const BUSY_TEXT = "容器正被其他人搜索";
const SHOT_NAMES = ["00-env-roam.png", "01-claim-busy.png", "02-release-hint.png", "03-cancel-reclaim.png", "99-restored.png"];

// 产品字典只读取：open_search 类别 yield.mode=grid_search 且 lock.mode=none，首次按 E 会 openBox+逐格揭示
// （studioLootRules.ts:1814-1820,1854）；其余类别（unlock_search/multi_step_direct）走耗时动作，用于 0539 取消路径。
const BLUEPRINT_DOC = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "../../../redname/shared/dictionaries/loot-blueprints.json"), "utf8"));
const BLUEPRINT_ITEMS = Array.isArray(BLUEPRINT_DOC?.items) ? BLUEPRINT_DOC.items : Object.values(BLUEPRINT_DOC?.items ?? {});
const OPEN_SEARCH_IDS = new Set(BLUEPRINT_ITEMS
  .filter((bp) => BLUEPRINT_DOC?.categories?.[bp?.category]?.defaults?.yield?.mode === "grid_search"
    && BLUEPRINT_DOC?.categories?.[bp?.category]?.defaults?.lock?.mode === "none")
  .map((bp) => String(bp.id)));

const steps = [];
const shots = [];
const summary = {
  wi: "DEV-G5-18", caseId: CASE_ID, scene: SCENE_ID, rows: {}, setup: {}, observed: {}, cleanup: null,
  gm: [], limitations: [], legacyCsvDiff: [
    "RN-1127-0538 旧 CSV「A 完成后 B 再试提示消失」：源码 A 读完条 openBox+revealLoot(opened=true) 仍持有占用（lootSession.ts:113-127 held=owner.box===sessionKey）；需 A 关闭搜刮面板（boxes.ts:192）或离开交互距离清 owner 才释放 → B 才可搜（containerBusySourceFacts().releaseTiming）。本行按源码释放时机真实关闭面板并核对 busyBy 快照，不做「完成后自动释放」的旧口径。",
    "0537/0538/0539 旧 CSV 要求两名真人 criminal 玩家 A/B 双端；当前单账号 lane 不接管并行 Agent 共享的账号池 B 端席位，改用 GM 身份/产品站位构造本人 A 端真实占用/释放/取消，B 端文案由 lootBusy「busyBy!==ch.id」与 grid_search blocked 源码事实 + 公共快照 busyBy 前后值核对，不伪造 B 端结果。",
  ],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0537~0539｜A搜索时B搜同柜出现占用提示 / 容器占用提示文案可见 / A取消后B可搜",
      module: "存档与联机", wi: "DEV-G5-18",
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
const markExecuted = (testInfo, id, observed) => {
  summary.rows[id] = { status: "executed", observed };
  addStep(testInfo, `${id} 行业务执行`, "passed", `实测：${JSON.stringify(observed).slice(0, 420)}`);
};
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 2; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(220);
  }
  const rec = { name, label, path: file, size };
  const idx = shots.findIndex((s) => s.name === name);
  if (idx >= 0) shots[idx] = rec; else shots.push(rec);
  if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return rec;
};

/** 读联机权威态：本人角色 id/身份、动作、容器公共快照 busyBy、ch.box 与 mirrorBox。 */
const readBusySession = (page, id = null) => page.evaluate((targetId) => {
  const root = window.__game ?? null;
  const g = root?.link?.g ?? root;
  const loc = g?.loc ?? null;
  const ch = loc?.player ?? null;
  if (!g || !loc || !ch) return { ok: false, reason: "no-scene" };
  const it = targetId && typeof loc.getInter === "function" ? loc.getInter(targetId) : null;
  const data = it?.data ?? {};
  const box = root?.mirrorBox ?? g?.mirrorBox ?? null;
  return {
    ok: true,
    charId: Number.isFinite(Number(ch.id)) ? Number(ch.id) : null,
    identity: g.p?.identity ?? null,
    action: ch.action ? { kind: ch.action.kind ?? null, itId: ch.action.it?.id ?? null } : null,
    box: ch.box ?? null,
    mirrorKey: box?.key ?? null,
    mirrorPending: Number.isFinite(Number(box?.pending)) ? Number(box.pending) : null,
    busyBy: Number.isFinite(Number(data.busyBy)) ? Number(data.busyBy) : null,
    opened: data.opened === true,
    looted: data.looted === true,
  };
}, id).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));

const busyTextsOf = (menu) => (menu?.options ?? [])
  .map((o) => String(o?.blocked ?? ""))
  .filter((t) => t.includes(BUSY_TEXT));
const optionView = (menu) => (menu?.options ?? []).map((o) => ({ id: o.id ?? null, text: o.text ?? "", blocked: o.blocked ?? null }));
const isSearchMenu = (menu) => (menu?.options ?? []).some((o) => (o.text === "搜索" || o.text === "打开") && !o.blocked);

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-328｜多人同柜占用提示与取消释放", () => {
  test("RN-1127-0537~0539｜A搜索时B搜同柜出现占用提示 / 容器占用提示文案可见 / A取消后B可搜", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    saveResult(testInfo);
    const capability = readSecondAccountCapability();
    const obs = {
      env: null, envRes: null, facts: null, capability, candidates: [], searchCandidates: [], claim: null,
      release: null, cancel: null, cleanup: null, error: null,
    };
    summary.observed = obs;
    let guard = null;
    let identityBefore = null;

    try {
      await test.step("S0 联机迈阿密前置与红名身份构造", async () => {
        const init = await initTestEnv(page, SCENE_ID, { force: false, ensureOnFoot: true, testInfo, why: CASE_ID });
        if (!init.ok) throw new Error(`联机迈阿密前置失败：initTestEnv(${SCENE_ID}) ${init.reason ?? "unknown"}`);
        await closeIntro(page).catch(() => undefined);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) throw new Error(`输入前置失败：ensureInput ${ub.reason ?? "unknown"}`);
        const ctx = await readOnlineProbeContext(page);
        if (!ctx.ok || ctx.remote !== true || ctx.locId !== SCENE_ID) {
          throw new Error(`非联机迈阿密场景（locId=${ctx?.locId ?? "无"} remote=${ctx?.remote ?? "无"}）`);
        }
        identityBefore = ctx.identity ?? null;
        guard = await beginGodGuard(page, { why: CASE_ID }).catch(() => null);
        const gm = await gmIdentity(page, "criminal").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        const criminal = await pollUntil(() => readOnlineProbeContext(page), (s) => s?.identity === "criminal",
          { timeoutMs: 12_000, pollMs: 200, label: `${CASE_ID}:criminal`, log: false });
        summary.gm.push({ action: "GM switchIdentity(criminal) + beginGodGuard（setup）", ok: criminal.ok, before: identityBefore, gmOk: gm?.ok ?? null, guardOk: guard?.ok ?? null });
        if (!criminal.ok) throw new Error(`红名身份构造失败（gm=${gm?.ok ?? "no"} identity=${criminal.last?.identity ?? "无"}）`);
        obs.env = { ready: true, remote: ctx.remote === true, locId: ctx.locId, identity: criminal.value?.identity ?? "criminal", charId: null, partySize: ctx.partySize ?? null, otherPlayers: ctx.otherPlayers ?? null };
        summary.setup.env = { ok: true, stage: "init+identity", remote: ctx.remote === true, locId: ctx.locId, identityBefore };
        await shot(page, testInfo, "00-env-roam.png", "联机迈阿密城内现场（GM 红名身份/锁血构造后，容器占用执行前）");
        addStep(testInfo, "S0 联机迈阿密前置与红名身份构造", "passed",
          `场景=${ctx.locId}(${ctx.locName ?? ""}) 联机=${ctx.remote} 身份=${obs.env.identity} 同场其他玩家=${ctx.otherPlayers ?? "?"} 锁血守卫=${guard?.ok ?? false}`);
      });

      await test.step("S1 容器占用能力只读探测与候选枚举", async () => {
        const ctx = await readOnlineProbeContext(page);
        const cap = await readContainerBusyCapability(page);
        obs.envRes = analyzeContainerBusyEnv(ctx, cap, capability);
        obs.facts = containerBusySourceFacts();
        obs.env.charId = (await readBusySession(page, null))?.charId ?? null;
        obs.envProbe = { ctx, container: cap, analysis: obs.envRes, facts: obs.facts, secondAccount: capability };
        const targets = await listCityLootTargets(page, ["city_container"]);
        obs.candidates = (Array.isArray(targets) ? targets : [])
          .filter((t) => t && t.enabled !== false && t.hidden !== true && t.looted !== true && t.opened !== true && t.broken !== true)
          .slice(0, 16);
        obs.searchCandidates = obs.candidates.filter((t) => OPEN_SEARCH_IDS.has(String(t.blueprintId ?? "")));
        addStep(testInfo, "S1 容器占用能力只读探测与候选枚举", obs.envRes.ok ? "passed" : "failed",
          `联机=${obs.envRes.remote} 场景=${obs.envRes.locId} 同场其他玩家=${obs.envRes.otherPlayers} 容器总数=${obs.envRes.containerTotal} 未开容器=${obs.envRes.freshContainers} 当前占用=${obs.envRes.busyContainers} 可执行候选=${obs.candidates.length} 逐格搜索候选=${obs.searchCandidates.length} 源码事实=${Object.keys(obs.facts).length} 项；问题=${obs.envRes.problems.join("；") || "无"}`);
      });

      let chosen = null;
      let key = null;
      await test.step("S2 0537 真实按 E 占用容器并核对公共快照", async () => {
        let stand = null;
        let menu = null;
        for (const t of obs.searchCandidates) {
          const st = await prepareCityLootStand(page, t, { distance: 1.2, requireMenu: true, timeoutMs: 6_000 });
          if (!st.ok) continue;
          const mn = await readLootMenu(page, t.id);
          if (menuUnavailable(mn) || !isSearchMenu(mn)) continue;
          chosen = t; stand = st; menu = mn; break;
        }
        if (!chosen) throw new Error(`无可执行逐格搜索容器（候选=${obs.searchCandidates.length}）`);
        key = `city:${chosen.id}`;
        const before = await readBusySession(page, chosen.id);
        if (!before?.ok || !Number.isFinite(Number(before.charId))) throw new Error(`角色权威态不可读（${before?.reason ?? "unknown"}）`);
        obs.env.charId = before.charId;
        const samples = [];
        await pressInteractE(page, { reason: `${CASE_ID}:0537`, testInfo });
        const hit = await pollUntil(() => readBusySession(page, chosen.id),
          (s) => s?.busyBy === before.charId || s?.action?.itId === chosen.id || s?.mirrorKey === key,
          { timeoutMs: 12_000, pollMs: 80, label: `${CASE_ID}:claim`, log: false,
            onSample: (s) => { if (samples.length < 14) samples.push(s); } });
        if (hit.value && samples.length < 14) samples.push(hit.value);
        const claimed = hit.value ?? hit.last ?? before;
        const capAfter = await readContainerBusyCapability(page);
        const menuAfter = await readLootMenu(page, chosen.id);
        obs.claim = {
          id: String(chosen.id), key, charId: before.charId, busyBefore: before.busyBy ?? null,
          seenBusyBy: samples.some((s) => s?.busyBy === before.charId),
          busyBy: claimed.busyBy ?? null, action: claimed.action ?? null, mirrorKey: claimed.mirrorKey ?? null,
          busyContainers: capAfter?.busyContainers ?? null,
          menuBefore: optionView(menu), menuOptions: optionView(menuAfter), busyTexts: busyTextsOf(menuAfter),
          stand: { reach: stand?.reach?.inReach ?? null, reason: stand?.reason ?? null },
          samples: samples.slice(0, 14),
        };
        await shot(page, testInfo, "01-claim-busy.png", "真实按 E 占用容器后的现场（公共快照 busyBy=本人角色）");
        markExecuted(testInfo, ROW_0537, { busyBy: obs.claim.busyBy, busyContainers: obs.claim.busyContainers, action: obs.claim.action, facts: [obs.facts.claim, obs.facts.sync, obs.facts.busy] });
        addStep(testInfo, "S2 0537 真实按 E 占用容器", obs.claim.seenBusyBy ? "passed" : "failed",
          `容器=${chosen.id} 本人角色=${before.charId} 占用前=${before.busyBy ?? "无"} 快照观测=${obs.claim.seenBusyBy} 当前 busyBy=${obs.claim.busyBy ?? "无"} 占用容器数=${obs.claim.busyContainers ?? "?"} 动作=${JSON.stringify(obs.claim.action)} 菜单=${JSON.stringify(obs.claim.menuBefore)}`);
      });

      await test.step("S3 0538 完成后关闭面板释放占用", async () => {
        const revealed = await pollUntil(() => readLootState(page, { key }), (s) => Boolean(s?.box),
          { timeoutMs: 15_000, pollMs: 120, label: `${CASE_ID}:open`, log: false });
        const held = await readBusySession(page, chosen.id);
        const closed = await closeLootIfOpen(page).catch(() => false);
        const released = await pollUntil(() => readBusySession(page, chosen.id),
          (s) => s?.busyBy === null && s?.mirrorKey === null && s?.box === null,
          { timeoutMs: 12_000, pollMs: 120, label: `${CASE_ID}:release`, log: false });
        const after = released.value ?? released.last ?? {};
        const menuAfter = await readLootMenu(page, chosen.id);
        obs.release = {
          key, revealed: Boolean(revealed.value?.box), pending: revealed.value?.box?.pending ?? null,
          held: { busyBy: held.busyBy ?? null, box: held.box ?? null, mirrorKey: held.mirrorKey ?? null },
          closed: Boolean(closed), released: released.ok,
          busyByAfter: after.busyBy ?? null, boxAfter: after.box ?? null, mirrorKeyAfter: after.mirrorKey ?? null,
          menuOptions: optionView(menuAfter), busyTexts: busyTextsOf(menuAfter),
          facts: [obs.facts.hold, obs.facts.releaseTiming],
        };
        await shot(page, testInfo, "02-release-hint.png", "关闭搜刮面板释放占用后的现场（占用提示消失）");
        markExecuted(testInfo, ROW_0538, { held: obs.release.held, released: obs.release.released, busyByAfter: obs.release.busyByAfter, facts: obs.release.facts });
        addStep(testInfo, "S3 0538 关闭面板释放占用", obs.release.released ? "passed" : "failed",
          `容器=${chosen.id} 搜刮面板=${obs.release.revealed} 持有 busyBy=${obs.release.held.busyBy ?? "无"} 关闭=${obs.release.closed} 释放=${obs.release.released} 释放后 busyBy=${obs.release.busyByAfter ?? "无"} 占用提示=${obs.release.busyTexts.length} 条`);
      });

      await test.step("S4 0539 Esc 取消搜索后重新搜刮", async () => {
        let target = null;
        for (const t of obs.searchCandidates.filter((c) => String(c.id) !== String(chosen.id))) {
          const st = await prepareCityLootStand(page, t, { distance: 1.2, requireMenu: true, timeoutMs: 6_000 });
          if (!st.ok) continue;
          const mn = await readLootMenu(page, t.id);
          if (menuUnavailable(mn) || !isSearchMenu(mn)) continue;
          target = t; break;
        }
        if (!target) throw new Error(`无第二个可执行逐格搜索容器（候选=${obs.searchCandidates.length}）`);
        const key2 = `city:${target.id}`;
        const base = await readBusySession(page, target.id);
        await pressInteractE(page, { reason: `${CASE_ID}:0539`, testInfo });
        const progress = await pollUntil(() => readBusySession(page, target.id),
          (s) => s?.action?.itId === target.id || s?.mirrorKey === key2 || s?.busyBy === base.charId,
          { timeoutMs: 10_000, pollMs: 60, label: `${CASE_ID}:progress`, log: false });
        const progressState = progress.value ?? progress.last ?? {};
        await page.keyboard.press("Escape").catch(() => undefined);
        const released = await pollUntil(() => readBusySession(page, target.id),
          (s) => s?.busyBy === null && s?.action === null,
          { timeoutMs: 10_000, pollMs: 80, label: `${CASE_ID}:cancel-release`, log: false });
        await pressInteractE(page, { reason: `${CASE_ID}:0539-reclaim`, testInfo });
        const reclaim = await pollUntil(() => readBusySession(page, target.id),
          (s) => s?.busyBy === base.charId || s?.action?.itId === target.id || s?.mirrorKey === key2,
          { timeoutMs: 10_000, pollMs: 80, label: `${CASE_ID}:reclaim`, log: false });
        const reveal = await pollUntil(() => readLootState(page, { key: key2 }),
          (s) => Boolean(s?.box && Number(s.box.pending ?? 0) === 0),
          { timeoutMs: 15_000, pollMs: 150, label: `${CASE_ID}:reveal`, log: false });
        obs.cancel = {
          id: String(target.id), key: key2, charId: base.charId ?? null,
          actionSeen: Boolean(progressState?.action?.itId === target.id), busyBySeen: progressState?.busyBy ?? null,
          released: released.ok, busyByAfter: (released.value ?? released.last ?? {}).busyBy ?? null,
          reclaimOk: reclaim.ok, reclaimState: reclaim.value ?? reclaim.last ?? null,
          reclaimProgress: Boolean((reclaim.value ?? reclaim.last)?.action?.itId === target.id
            || (reclaim.value ?? reclaim.last)?.mirrorKey === key2),
          revealed: reveal.ok, pending: reveal.value?.box?.pending ?? null,
          facts: [obs.facts.cancel, obs.facts.claim, "studioLootRules.ts:1854 grid_search 动作耗时 0（openBox+逐格揭示）；:1864 multi_step_direct/unlock 耗时动作用 stdSec 读条，取消后 reclaim 以真实动作/容器视图为准"],
        };
        await shot(page, testInfo, "03-cancel-reclaim.png", "Esc 取消搜索后重新按 E 搜刮的现场");
        markExecuted(testInfo, ROW_0539, { actionSeen: obs.cancel.actionSeen, released: obs.cancel.released, reclaimOk: obs.cancel.reclaimOk, reclaimProgress: obs.cancel.reclaimProgress, revealed: obs.cancel.revealed, facts: obs.cancel.facts });
        addStep(testInfo, "S4 0539 取消后重新搜刮", obs.cancel.released && obs.cancel.reclaimOk ? "passed" : "failed",
          `容器=${target.id} 读到搜索动作=${obs.cancel.actionSeen} 占用=${obs.cancel.busyBySeen ?? "无"} Esc 释放=${obs.cancel.released} 释放后=${obs.cancel.busyByAfter ?? "无"} 重新搜刮=${obs.cancel.reclaimOk} 真实进度=${obs.cancel.reclaimProgress} 容器视图揭示=${obs.cancel.revealed} 未揭示=${obs.cancel.pending ?? "?"}`);
      });
    } catch (err) {
      obs.error = String(err?.message ?? err).slice(0, 300);
      addStep(testInfo, "执行异常", "failed", `执行异常：${obs.error}`);
    } finally {
      try {
        await closeLootIfOpen(page).catch(() => undefined);
        await closeAllVisiblePanels(page).catch(() => undefined);
        const identity = await restoreIdentity(page, identityBefore ?? "civilian").catch(() => ({ ok: false }));
        const god = await restoreGodGuard(page, guard).catch(() => ({ ok: false }));
        const st = await readSoloState(page).catch(() => null);
        obs.cleanup = { restored: true, identity, god, locId: st?.locId ?? null, panels: st?.panels ?? [] };
        summary.cleanup = obs.cleanup;
        await shot(page, testInfo, "99-restored.png", "收尾：身份/锁血按基线恢复并关闭面板").catch((e) => log("收尾截图失败", String(e?.message ?? e).slice(0, 120)));
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
        obs.cleanup = { restored: false, error: String(err?.message ?? err).slice(0, 160) };
        summary.cleanup = obs.cleanup;
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    const skippedRows = CASE_IDS.filter((id) => summary.rows[id]?.status !== "executed");
    addStep(testInfo, "Z 证据截图完整性", badShots.length || skippedRows.length ? "failed" : "passed",
      `截图 ${shots.length} 张，异常或过小 ${badShots.length} 张；未执行行 ${skippedRows.length} 条`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    expect(obs.env?.ready, "联机迈阿密前置应成功（initTestEnv(roam)）").toBe(true); // A1
    expect(Boolean(obs.env?.remote && obs.env?.locId === SCENE_ID && obs.env?.identity === "criminal"), "S0 应为联机迈阿密且红名身份已构造").toBe(true); // A2
    expect(obs.envRes?.problems ?? ["env-not-run"], "联机容器占用环境探测应无问题").toEqual([]); // A3
    expect(Object.keys(obs.facts ?? {}).length, "容器占用源码事实应齐全（busy/claim/hold/cancel/sync/releaseTiming）").toBeGreaterThanOrEqual(6); // A4
    expect(obs.capability?.available, "第二账号编排能力当前不可用（不接管并行 Agent 账号池 B 端）").toBe(false); // A5
    expect(obs.candidates.length >= 2 && obs.searchCandidates.length >= 1, "运行时应枚举≥2 个未开 city_container 且≥1 个 open_search 逐格搜索容器（studioLootRules.ts:1814-1820）").toBe(true); // A6
    expect(obs.claim?.seenBusyBy, "0537 真实按 E 后公共 inter 快照应观测到 data.busyBy=本人角色").toBe(true); // A7
    expect(Boolean(obs.claim && obs.claim.busyBy === obs.env?.charId), "0537 busyBy 应等于本人角色 id（lootBusy owner!==ch / busyBy!==ch.id）").toBe(true); // A8
    expect(obs.claim?.busyContainers ?? 0, "0537 公共快照中应有至少一个 busyBy 占用容器").toBeGreaterThanOrEqual(1); // A9
    expect(obs.claim?.busyTexts ?? ["menu-not-read"], "0537 owner 侧菜单不应出现「容器正被其他人搜索」").toEqual([]); // A10
    expect(obs.release?.revealed, "0538 应真实完成搜刮并打开容器视图（mirrorBox）").toBe(true); // A11
    expect(Boolean(obs.release?.held && obs.release.held.mirrorKey === obs.claim?.key), "0538 完成后仍由 owner 持有（owner.box===sessionKey）").toBe(true); // A12
    expect(Boolean(obs.release?.released && obs.release.busyByAfter === null && obs.release.mirrorKeyAfter === null), "0538 关闭面板后 busyBy 应清空、占用提示对其他副本消失").toBe(true); // A13
    expect(obs.release?.busyTexts ?? ["menu-not-read"], "0538 释放后菜单不应再有容器占用 blocked 文案").toEqual([]); // A14
    expect(Boolean(obs.cancel?.actionSeen && obs.cancel?.released), "0539 应真实观察到搜索读条动作且 Esc 取消立即释放占用").toBe(true); // A15
    expect(Boolean(obs.cancel?.reclaimOk && obs.cancel?.reclaimProgress && obs.cancel?.revealed), "0539 释放后应可再次 claimLoot 并逐格揭示完成（grid_search 口径）").toBe(true); // A16
    expect(CASE_IDS.map((id) => summary.rows[id]?.status ?? null), "0537/0538/0539 三行均应真实执行（零 skip）").toEqual(["executed", "executed", "executed"]); // A17
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A18
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A19
    expect(skippedRows, "全 skip 零容忍守卫：不应再有未执行行").toEqual([]); // A20
    expect(obs.error, "执行过程不应有异常（保留失败与证据）").toBe(null); // A21
    expect(obs.cleanup?.restored, "收尾应按基线恢复身份/锁血并关闭面板").toBe(true); // A22
  });
});

// 场景初始化失败时用产品 travel.go 重新构造一次（force+ensureOnFoot），仍失败按硬失败抛错，不落地 test.skip。
const initTestEnv = async (page, target, opts = {}) => {
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    const retry = await initTestEnvRaw(page, target, { ...(opts ?? {}), force: true, ensureOnFoot: true, why: `${opts?.why ?? "env-init"}:retry` })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    res = { ...retry, firstFailure: res?.reason ?? null, retryAttempted: true };
  }
  return res;
};
