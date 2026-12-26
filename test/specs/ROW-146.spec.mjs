/**
 * ROW-146｜RN-1127-0132 / A07｜停用同楼电箱后真实步行到新鲜容器并完成搜索。
 * S0：initTestEnv(roam) → setup-only identity（GM 切身份后须按 mask.mjs#waitIdentity 轮询状态，gm.mjs:154-168 返回 ok 只代表命令被接受）→ 动态枚举同店 enabled panel + 新鲜 container →
 *     只读计算 panel 站位 → 站位 TP 仅用于动作前 setup → 从实际站位用产品碰撞网格（loc.grid.circleBlocked）A* 规划至同店新鲜容器的步行折线
 *     （联机客户端 loc.nav 为 1×1 占位，不能使用 loc.nav.findPath）。
 * S1：真实 E 停用 panel，轮询同 ID alarm=false→true；产品菜单标题「报警电箱」(game/src/core/systems/city/security.ts:277)，def.label「安保电箱」已过期。
 * S2：从该站位用 walk-coach 的真实键鼠沿预计算路径步行至同店目标 container（本段禁止 TP；主城玩家门禁需手动 E，
 *     路径穿过未上锁门时先在门前真实按 E 开门、回读同一 door.open=true 后再继续步行）→
 *     正对/读交互提示与菜单，必要时只用真实滚轮选中搜索 → 一次 E → 轮询 `mirrorBox.key` 与 pending/UI。
 *     不点格子、不取物；报警不是本条 verdict。搜索成功唯一判据为目标 mirrorBox 开始揭示或目标面板打开。
 * Z：关闭实际打开的容器面板，恢复原 identity，记录电箱/容器残余；不 GM 恢复电箱或容器。
 * Skip：缺 enabled panel、新鲜同店容器、safe stand、walk path、search option、输入/服务器 oracle 时说明首因。
 * Evidence：panel 前后图、walk.log、容器搜索前后图、99-cleanup.png，保存 result.json.shots。
 * Resource：1 个启用电箱 + 1 个新鲜容器；预计 T + 5s 停用 + 实际步行 + 搜索结算。
 */
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { initTestEnv } from "../flows/env-init.mjs";
import { ensureScene, faceWithPrompt, readInReach } from "../flows/stand.mjs";
// 产品世界菜单标题「报警电箱」(game/src/core/systems/city/security.ts:277)；def.label「安保电箱」只是安保字典标签。
import { ensureCriminal, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { act } from "../flows/guard.mjs";
import { pressE, listContainerCandidates, readCityCooldownState } from "../flows/container.mjs";
import { closeLootIfOpen } from "../flows/multi-option.mjs";
import { readLootState } from "../flows/loot-state.mjs";
import { readMenuModel, readMenuPrompt, wheelToIndex } from "../flows/multi-option.mjs";
import { walk } from "../flows/prologue.mjs";
import { computeSecurityPanelStand, listFreshContainersForPanel, listSecurityPanels, planWalkPathToTarget, prepareSecurityPanelMenu, readSecurityPanel, waitForSecurityPanel } from "../flows/security-panel.mjs";

const ROW_ID = "ROW-146";
const STEP_TIMEOUT_MS = 360_000;

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

let identityBefore = null;
let godGuard = null;

function saveResult(testInfo, result) {
  try { fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify(result, null, 2)); } catch { /* reporter keeps the attachment */ }
}

function step(testInfo, result, name, status, detail = null) {
  const humanName = humanStepName(name);
  const message = humanStepMessage(detail ?? "");
  result.steps.push({ name: humanName, status, message, at: new Date().toISOString(), detail });
  console.log(new Date().toISOString(), "[chain]", ROW_ID, status, humanName, message);
  saveResult(testInfo, result);
}

async function shot(page, testInfo, result, name) {
  const file = testInfo.outputPath(name);
  let error = null;
  try { await page.screenshot({ path: file, timeout: 5_000 }); } catch (e) { error = String(e?.message ?? e).slice(0, 180); }
  let size = 0;
  try { size = fs.statSync(file).size; } catch { /* recorded below */ }
  result.shots.push({ name, path: file, bytes: size, error });
  if (size > 1_000) await testInfo.attach(name, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo, result);
  expect(size, `[evidence] ${name} 截图应可读；error=${error}`).toBeGreaterThan(1_000);
}

function polylineLength(points) {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  }
  return total;
}

function pointAtDistance(points, distance) {
  const total = polylineLength(points);
  const target = Math.max(0, Math.min(total, Number(distance) || 0));
  let acc = 0;
  for (let i = 1; i < points.length; i += 1) {
    const ax = points[i - 1][0];
    const az = points[i - 1][1];
    const bx = points[i][0];
    const bz = points[i][1];
    const len = Math.hypot(bx - ax, bz - az);
    if (acc + len >= target || i === points.length - 1) {
      const t = len > 0 ? (target - acc) / len : 0;
      return [Number((ax + (bx - ax) * t).toFixed(2)), Number((az + (bz - az) * t).toFixed(2))];
    }
    acc += len;
  }
  return points[points.length - 1];
}

function slicePolyline(points, fromDist, toDist, step = 0.5) {
  const total = polylineLength(points);
  const start = Math.max(0, Math.min(total, Number(fromDist) || 0));
  const end = Math.max(start, Math.min(total, Number(toDist) || 0));
  const result = [];
  const push = (p) => {
    if (!result.length || Math.hypot(p[0] - result[result.length - 1][0], p[1] - result[result.length - 1][1]) > 0.05) result.push(p);
  };
  push(pointAtDistance(points, start));
  const n = Math.max(1, Math.ceil((end - start) / step));
  for (let i = 1; i <= n; i += 1) push(pointAtDistance(points, start + ((end - start) * i) / n));
  return result;
}

test.afterEach(async ({ game }, testInfo) => {
  const page = game.page;
  await closeLootIfOpen(page).catch(() => undefined);
  if (!identityBefore) return;
  const current = await readMaskState(page).catch(() => null);
  if (current?.identity !== identityBefore) {
    const restored = await restoreIdentity(page, identityBefore).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    const after = await readMaskState(page).catch(() => null);
    testInfo.annotations.push({ type: "text-check", description: `state-normalize: identity ${identityBefore}; result=${restored?.ok !== false && after?.identity === identityBefore}` });
  }
});

test.describe("ROW-146 安防停用后容器搜索完成", () => {
  test("同楼先真实停用，再真实步行并完成一次容器搜索", async ({ game }, testInfo) => {
    test.setTimeout(STEP_TIMEOUT_MS);
    const { page } = game;
    const result = { caseId: ROW_ID, steps: [], shots: [], setup: null, panelBefore: null, panelAfter: null, container: null, walk: null, search: null, lootSamples: null, cleanup: null };
    saveResult(testInfo, result);
    try {
      const init = await initTestEnv(page, "roam", { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: ROW_ID });
      if (!init.ok) throw new Error( `data-precondition: 环境初始化失败（${init.reason ?? "unknown"}）`);
      await ensureScene(page, { test, testInfo, locId: "roam", nameIncludes: "迈阿密", reason: ROW_ID });
      godGuard = await beginGodGuard(page, { why: "ROW-146" });
      testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
      const identity = await readMaskState(page).catch(() => null);
      identityBefore = identity?.identity ?? null;
      if (!identityBefore) throw new Error( "data-precondition: 无法读取当前身份");
      if (identityBefore !== "criminal") {
        const setup = await ensureCriminal(page, { preferReal: false }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        const after = await readMaskState(page).catch(() => null);
        result.setup = { action: "ensureCriminal(gm-only)", responseOk: setup?.ok === true, identityBefore, identityAfter: after?.identity ?? null };
        if (!setup?.ok || after?.identity !== "criminal") throw new Error( `data-precondition: 红名 setup 不可用（identity=${after?.identity ?? "unknown"}）`);
      }

      const panels = (await listSecurityPanels(page)).filter((panel) => panel.alarm === false)
        .sort((a, b) => Number(b.id === "miami_density_B62_panel") - Number(a.id === "miami_density_B62_panel"));
      const candidates = [];
      for (const panel of panels) {
        const containers = await listFreshContainersForPanel(page, panel);
        if (!containers.ok) continue;
        const stand = await computeSecurityPanelStand(page, panel, { distance: 1.5 });
        if (stand.ok) candidates.push({ panel, containers: containers.containers, stand });
      }
      if (!candidates.length) throw new Error( "data-precondition: 没有同店启用电箱+安全站位+新鲜可搜容器");
      const selected = candidates[0];
      const prepared = await prepareSecurityPanelMenu(page, { ...selected.panel, label: "报警电箱" }, { distance: 1.5, computed: selected.stand });
      if (!prepared.ok) throw new Error( `data-precondition: 面板菜单不可用（panel=${selected.panel.id}, reason=${prepared.reason}）`);
      result.setup = { ...(result.setup ?? {}), panelId: selected.panel.id, stand: prepared.computed.stand, tp: prepared.tp, face: prepared.face };
      result.panelBefore = prepared.menu.currentPanel;
      await shot(page, testInfo, result, "00-panel-enabled.png");
      const menuReady = prepared.menu.ready;
      expect(menuReady, `panel=${selected.panel.id} 的「停用」项须唯一、选中且可用`).toBe(true); // A1
      const panelInitiallyEnabled = result.panelBefore?.alarm === false;
      expect(panelInitiallyEnabled, `panel=${selected.panel.id} E 前应为 alarm=false`).toBe(true); // A2

      const walkAttempts = [];
      let targetBox = null;
      let path = null;
      for (const box of selected.containers.slice(0, 8)) {
        const plan = await planWalkPathToTarget(page, box, { res: 0.4, bodyRadius: 0.35 });
        walkAttempts.push({ id: box.id, label: box.label, ok: plan.ok, reason: plan.reason ?? null, distance: plan.distance ?? null, stand: plan.stand ?? null });
        if (plan.ok) { targetBox = box; path = plan; break; }
      }
      result.walkCandidates = walkAttempts;
      if (!path || !targetBox) throw new Error( `data-precondition: 电箱至同店新鲜容器无可达步行路径（locId=roam, panel=${selected.panel.id}, tried=${JSON.stringify(walkAttempts.map((a) => ({ id: a.id, reason: a.reason })))}）`);
      result.container = { id: targetBox.id, label: targetBox.label, zone: targetBox.zone, building: targetBox.building, x: targetBox.x, y: targetBox.y, z: targetBox.z, target: targetBox.target, radius: targetBox.radius };
      result.setup.targetContainerId = targetBox.id;
      result.walk = { path, log: testInfo.outputPath("panel-to-container.walk.log"), result: null };
      result.search = { key: `city:${targetBox.id}`, before: await readLootState(page, { key: `city:${targetBox.id}` }), completed: false };
      if (!result.search.before?.remote || !result.search.before?.hasServer) throw new Error( "data-precondition: 联机 mirrorBox oracle 不可用");

      await act(page, async () => {
        // guard 的 releaseAllKeys 会对含 KeyE 在内的游戏键各发一次 keyup；监听必须安装在门禁之后、真实按键之前，
        // 只采集本次 pressE 的一组 down/up，避免把门禁松键噪声当作业务输入。
        await page.evaluate((store) => {
          const events = [];
          const on = (event) => { if (event.code === "KeyE") events.push({ type: event.type, code: event.code, trusted: event.isTrusted, at: performance.now() }); };
          document.addEventListener("keydown", on, true);
          document.addEventListener("keyup", on, true);
          window[store] = { events, on };
        }, "__rnPanelEEvents");
        await pressE(page);
      }, { allowPromptMenu: true, aliveProbe: false, reason: "146-disable-panel", testInfo });
      const panelEEvents = await page.evaluate(() => {
        const state = window.__rnPanelEEvents;
        if (!state) return [];
        document.removeEventListener("keydown", state.on, true);
        document.removeEventListener("keyup", state.on, true);
        delete window.__rnPanelEEvents;
        return state.events;
      }).catch(() => []);
      result.panelInput = panelEEvents.map((event) => ({ type: event.type, code: event.code, trusted: event.trusted }));
      const panelEKeyPair = panelEEvents.length === 2 && panelEEvents[0]?.type === "keydown" && panelEEvents[1]?.type === "keyup"
        && panelEEvents.every((event) => event.code === "KeyE" && event.trusted === true);
      expect(panelEKeyPair, "面板停用输入应为一组可信 KeyE down/up").toBe(true); // A3
      const panelDisabled = await waitForSecurityPanel(page, selected.panel.id, (panel) => panel?.alarm === true, { timeoutMs: 15_000, pollMs: 200 });
      result.panelAfter = panelDisabled.state;
      step(testInfo, result, "S1 同一电箱停用结算", panelDisabled.ok ? "observed" : "timeout", { waitedMs: panelDisabled.ms, panel: panelDisabled.state });
      await shot(page, testInfo, result, "01-panel-disabled.png");
      expect(panelDisabled.ok && panelDisabled.state?.id === selected.panel.id && panelDisabled.state.alarm === true,
        `同一 panel=${selected.panel.id} 停用后应 alarm=true（last=${JSON.stringify(panelDisabled.state)}）`).toBe(true); // A4

      const routeLog = testInfo.outputPath("panel-to-container.walk.log");
      const walkTotal = polylineLength(path.points);
      const sortedDoors = Array.isArray(path.doors) ? [...path.doors].sort((a, b) => a.s - b.s) : [];
      const walkSegments = [];
      const doorsOpened = [];
      let segIndex = 0;
      let cursorS = 0;
      let walkFail = null;
      const runWalkSegment = async (fromS, toS, stopRadius, label) => {
        const pts = slicePolyline(path.points, fromS, toS, 0.5);
        if (pts.length < 2) return { ok: true, reason: "already-there", points: pts, logFile: null, end: null };
        const waypoints = pts.map(([x, z]) => `${x},${z}`).join(";");
        const logFile = testInfo.outputPath(`panel-to-container.walk.${segIndex + 1}.log`);
        segIndex += 1;
        let res = null;
        try {
          res = walk(waypoints, {
            stopRadius,
            maxMs: Math.max(15_000, Math.min(90_000, Math.round((toS - fromS) * 1500 + 12_000))),
            log: logFile,
            expectY: path.y,
            yTol: 0.8,
          });
        } catch (e) { res = { ok: false, reason: String(e?.message ?? e) }; }
        const ok = res?.ok === true || (res?.ok === undefined && res?.done === true);
        walkSegments.push({ label, fromS: +Number(fromS).toFixed(2), toS: +Number(toS).toFixed(2), ok, reason: res?.reason ?? null, end: res?.end ?? null, logFile });
        return { ...res, ok, logFile, points: pts };
      };
      for (const door of sortedDoors) {
        let preS = Math.max(cursorS + 0.2, Number.isFinite(door.sStop) ? door.sStop : door.s - 0.7);
        if (preS > cursorS + 0.25) {
          const seg = await runWalkSegment(cursorS, preS, 0.35, `to-door:${door.id}`);
          if (!seg.ok) { walkFail = `walk-to-door:${door.id}:${seg.reason ?? "failed"}`; break; }
        } else {
          preS = cursorS;
        }
        const doorState = await page.evaluate((doorId) => {
          const d = window.__game?.loc?.doors?.get?.(doorId);
          return d ? { open: Boolean(d.open), unlocked: Boolean(d.unlocked) } : null;
        }, door.id);
        if (!doorState) { walkFail = `door-missing:${door.id}`; break; }
        if (!doorState.open) {
          const doorTarget = { id: door.targetId, label: "门", x: door.face?.x ?? door.x, y: door.y, z: door.face?.z ?? door.z, radius: 2.3 };
          const doorFace = await faceWithPrompt(page, doorTarget, { timeoutMs: 5_000 });
          if (!doorFace.ok) { walkFail = `door-prompt:${door.id}:${doorFace.reason ?? "no-prompt"}`; break; }
          let doorDom = await readMenuPrompt(page);
          const doorModel = await readMenuModel(page, door.targetId);
          const modelOpen = (doorModel?.options ?? []).map((option, index) => ({ option, index }))
            .find(({ option }) => option.id === "open" || String(option.text ?? "").includes("打开"));
          const domOpen = (doorDom?.options ?? []).map((option, index) => ({ option, index }))
            .find(({ option }) => option.action === "open" || String(option.text ?? "").includes("打开"));
          if (!modelOpen || !domOpen || modelOpen.option.blocked != null || domOpen.option.disabled) {
            walkFail = `door-option-unavailable:${door.id}:${JSON.stringify({ dom: doorDom?.options ?? null, model: doorModel?.options ?? null })}`;
            break;
          }
          if (doorDom.selectedIndex !== domOpen.index) {
            const wheeled = await wheelToIndex(page, domOpen.index);
            if (!wheeled.ok) { walkFail = `door-select-failed:${door.id}`; break; }
            doorDom = wheeled.state;
          }
          const doorChosen = doorDom.options?.[domOpen.index];
          if (!doorChosen?.selected || doorChosen.disabled || doorChosen.action !== "open") {
            walkFail = `door-not-selected:${door.id}:${JSON.stringify(doorDom.options ?? null)}`;
            break;
          }
          await act(page, async () => { await pressE(page); }, { allowPromptMenu: true, aliveProbe: false, reason: `146-open-door-${door.id}`, testInfo });
          const openedBy = Date.now() + 5_000;
          let opened = false;
          while (Date.now() < openedBy) {
            opened = await page.evaluate((doorId) => {
              return Boolean(window.__game?.loc?.doors?.get?.(doorId)?.open);
            }, door.id).catch(() => false);
            if (opened) break;
            await page.waitForTimeout(150);
          }
          doorsOpened.push({ id: door.id, opened, via: "real-E" });
          if (!opened) { walkFail = `door-not-opened:${door.id}`; break; }
        } else {
          doorsOpened.push({ id: door.id, opened: true, via: "already-open" });
        }
        cursorS = preS;
      }
      if (!walkFail) {
        const tail = await runWalkSegment(cursorS, walkTotal, 0.35, "to-container");
        if (!tail.ok) walkFail = `walk-to-container:${tail.reason ?? "failed"}`;
      }
      let mergedLog = "";
      for (const seg of walkSegments) {
        try {
          if (seg.logFile && fs.existsSync(seg.logFile)) {
            mergedLog += `# segment ${seg.label} (${seg.fromS}m..${seg.toS}m) ok=${seg.ok}\n${fs.readFileSync(seg.logFile, "utf8")}`;
          }
        } catch { /* keep remaining segment logs */ }
      }
      try { fs.writeFileSync(routeLog, mergedLog); } catch { /* evidence attachment checked below */ }
      const walked = { ok: !walkFail, reason: walkFail ?? "arrived", segments: walkSegments, doors: doorsOpened, end: walkSegments.at(-1)?.end ?? null };
      result.walk.result = walked;
      const walkOk = walked.ok === true;
      if (fs.existsSync(routeLog)) await testInfo.attach("panel-to-container.walk.log", { path: routeLog, contentType: "text/plain" }).catch(() => undefined);
      step(testInfo, result, "S2 面板至容器真实步行", walkOk ? "arrived" : "incomplete", {
        walkOk, reason: walked.reason, start: path.start, end: walked.end, distance: path.distance,
        doors: doorsOpened, segments: walkSegments.map((s) => ({ label: s.label, ok: s.ok, reason: s.reason })),
      });
      expect(walkOk, `必须由 walk-coach 真实到达容器附近；result=${JSON.stringify(walked)}`).toBe(true); // A5

      const target = { id: targetBox.id, label: targetBox.label, x: targetBox.x, y: targetBox.y, z: targetBox.z, radius: targetBox.radius };
      const face = await faceWithPrompt(page, target, { timeoutMs: 5_000 });
      if (!face.ok) throw new Error( `data-precondition: 步行后容器 prompt 不可用（${face.reason ?? "unknown"}）`);
      const reach = await readInReach(page, targetBox.id);
      if (!reach.valid) throw new Error( `oracle-invalid: 搜索目标交互判据失效（${reach.reason ?? "unknown"}）`);
      if (!reach.inReach) throw new Error( `data-precondition: 到达后不在容器交互范围（${reach.reason ?? "outside"}）`);
      let model = await readMenuModel(page, targetBox.id);
      let dom = await readMenuPrompt(page);
      const modelSearches = (model?.options ?? []).map((option, index) => ({ option, index }))
        .filter(({ option }) => /搜索/.test(String(option.text ?? "")) && option.blocked == null);
      const domSearches = (dom?.options ?? []).map((option, index) => ({ option, index }))
        .filter(({ option }) => /搜索/.test(String(option.text ?? "")));
      const searchIndex = modelSearches.length === 1 ? modelSearches[0].index : -1;
      if (domSearches.length !== 1 || domSearches[0].index !== searchIndex
        || modelSearches[0]?.option?.id !== domSearches[0]?.option?.action) {
        throw new Error( `data-precondition: 目标容器搜索菜单 DOM/model 不匹配（model=${JSON.stringify(model)}, dom=${JSON.stringify(dom)}）`);
      }
      if (!dom?.open || searchIndex < 0) throw new Error( `data-precondition: 目标容器没有可用搜索选项（model=${JSON.stringify(model)}, dom=${JSON.stringify(dom)})`);
      if (dom.selectedIndex !== searchIndex) {
        const selectedOption = await wheelToIndex(page, searchIndex);
        if (!selectedOption.ok) throw new Error( `data-precondition: 无法将菜单选中到搜索项（${selectedOption.reason ?? "wheel-failed"}）`);
        dom = selectedOption.state;
      }
      const domSearch = dom.options?.[searchIndex];
      if (!domSearch?.selected || domSearch.disabled || domSearch.action !== modelSearches[0].option.id) throw new Error( `data-precondition: 搜索菜单项未选中、不可用或 action 不匹配（${JSON.stringify(domSearch)}）`);
      result.search.menu = { model, dom, searchIndex, face, reach };
      await shot(page, testInfo, result, "02-container-search-ready.png");

      await act(page, async () => { await pressE(page); }, { allowPromptMenu: true, aliveProbe: false, reason: "146-search-container", testInfo });
      const deadline = Date.now() + 8_000;
      let lootAfter = null;
      while (Date.now() < deadline) {
        lootAfter = await readLootState(page, { key: `city:${targetBox.id}` });
        if (lootAfter?.box?.key === `city:${targetBox.id}` && (lootAfter.box.pending > 0 || lootAfter.ui.lootOpen)) break;
        await page.waitForTimeout(150);
      }
      result.search.after = lootAfter;
      result.search.completed = lootAfter?.box?.key === `city:${targetBox.id}` && (lootAfter.box.pending > 0 || lootAfter.ui.lootOpen);
      await shot(page, testInfo, result, "03-container-search-complete.png");
      step(testInfo, result, "S3 容器搜索结算（不取物）", result.search.completed ? "opened" : "not-opened", { key: lootAfter?.box?.key ?? null, pending: lootAfter?.box?.pending ?? null, lootOpen: lootAfter?.ui?.lootOpen ?? false });
      expect(result.search.completed, `mirrorBox 必须指向 city:${targetBox.id} 且搜索进入揭示/可用面板状态`).toBe(true); // A6
    } finally {
      await page.evaluate(() => {
        const state = window.__rnPanelEEvents;
        if (!state) return;
        document.removeEventListener("keydown", state.on, true);
        document.removeEventListener("keyup", state.on, true);
        delete window.__rnPanelEEvents;
      }).catch(() => undefined);
      const lootClosed = await closeLootIfOpen(page).catch(() => false);
      if (identityBefore) {
        const current = await readMaskState(page).catch(() => null);
        if (current?.identity !== identityBefore) {
          const restore = await restoreIdentity(page, identityBefore).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          const after = await readMaskState(page).catch(() => null);
          result.cleanup = { action: "restoreIdentity", responseOk: restore?.ok !== false, identity: after?.identity ?? null, restored: after?.identity === identityBefore };
        } else result.cleanup = { identity: current.identity, restored: true };
      }
      result.cleanup = { ...(result.cleanup ?? {}), lootClosed, panelAfter: result.panelAfter, containerKey: result.search?.after?.box?.key ?? null, manualTakeInput: false };
      if (godGuard) {
        const godRestore = await restoreGodGuard(page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        godGuard = null;
        testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${godRestore.before} after=${godRestore.after} ok=${godRestore.ok} method=${godRestore.action}${godRestore.reason ? ` reason=${godRestore.reason}` : ""}` });
      }
      await shot(page, testInfo, result, "99-cleanup.png");
      saveResult(testInfo, result);
      await testInfo.attach("ROW-146-summary", { body: JSON.stringify(result, null, 2), contentType: "application/json" }).catch(() => undefined);
    }
  });
});
