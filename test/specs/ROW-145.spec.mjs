/**
 * ROW-145｜RN-1127-0132 / A06｜真实停用后同一电箱 alarm false→true。
 * S0：initTestEnv(roam) → 保留原身份 → setup-only gmIdentity(criminal) → 枚举 live alarm=false 电箱 →
 *     计算同一目标可走侧 1.5m 站位 → tpToPoint 一次并校验 grounded/非水/非载具 →
 *     按产品菜单标题「报警电箱」正对目标（city_alarm registerInteraction，非 def.label），核对同一 panel ID 的 DOM + loc.menuOf，要求唯一 use/停用 selected、enabled、blocked=null。
 * S1：确认 `hold=false` 后，仅发送一次 Playwright E down/up；按服务端同一 panel live data 轮询最多 15s，
 *     判据为同一 `alarm` 从 false 变 true。5 秒是产品动作时长，不是键盘长按时长。
 * Z：finally 恢复原 identity 并截图；不使用 GM 改 alarm，不尝试恢复已停用电箱；红名后先关闭产品「城内身份」提示卡（hint-card-view），否则 panels.isOpen 会屏蔽世界菜单。
 * Skip：场景、身份、panel、合法站位、输入焦点或 DOM/model 前置不成立时，不发送 E。
 * Evidence：00-panel-menu-ready、01-disable-progress、02-panel-disabled、99-cleanup；result.json.shots。
 * Resource：1 个启用电箱，0 个容器；预计 T + 5s 结算及环境初始化。
 */
import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { initTestEnv } from "../flows/env-init.mjs";
import { ensureScene } from "../flows/stand.mjs";
import { gmIdentity } from "../flows/gm.mjs";
import { readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { act } from "../flows/guard.mjs";
import { pressE } from "../flows/container.mjs";
import { closeLootIfOpen } from "../flows/multi-option.mjs";
import { dismissHintCards } from "../flows/security-case.mjs";
import { computeSecurityPanelStand, listSecurityPanels, prepareSecurityPanelMenu, readSecurityPanel, waitForSecurityPanel } from "../flows/security-panel.mjs";

const ROW_ID = "ROW-145";
const STEP_TIMEOUT_MS = 300_000;

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

let identityBefore = null;
let godGuard = null;

function saveResult(testInfo, result) {
  try { fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify(result, null, 2)); } catch { /* reporter still keeps attachments */ }
}

function addStep(testInfo, result, name, status, detail = null) {
  name = humanStepName(name);
  const message = humanStepMessage(detail ?? "");
  result.steps.push({ name, status, message, at: new Date().toISOString(), detail });
  console.log(new Date().toISOString(), "[chain]", ROW_ID, status, name, detail ? JSON.stringify(detail) : "");
  saveResult(testInfo, result);
}

async function shot(page, testInfo, result, name) {
  const file = testInfo.outputPath(name);
  let error = null;
  try { await page.screenshot({ path: file, timeout: 5_000 }); } catch (e) { error = String(e?.message ?? e).slice(0, 180); }
  let size = 0;
  try { size = fs.statSync(file).size; } catch { /* missing screenshot is recorded */ }
  const entry = { name, path: file, bytes: size, error };
  result.shots.push(entry);
  if (size > 1_000) await testInfo.attach(name, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo, result);
  expect(size, `[evidence] ${name} 截图应存在且可读；error=${error}`).toBeGreaterThan(1_000);
  return file;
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

test.describe("ROW-145 执行停用后电箱状态结算", () => {
  test("同一电箱从启用经一次 E 停用", async ({ game }, testInfo) => {
    test.setTimeout(STEP_TIMEOUT_MS);
    const { page } = game;
    const result = { caseId: ROW_ID, steps: [], shots: [], setup: null, panelBefore: null, menuBefore: null, input: null, panelAfter: null, cleanup: null };
    saveResult(testInfo, result);
    try {
      const init = await initTestEnv(page, "roam", { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: ROW_ID });
      if (!init.ok) throw new Error( `data-precondition: 环境初始化失败（${init.reason ?? "unknown"}）`);
      await ensureScene(page, { test, testInfo, locId: "roam", nameIncludes: "迈阿密", reason: ROW_ID });
      godGuard = await beginGodGuard(page, { why: "ROW-145" });
      testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
      const identity = await readMaskState(page).catch(() => null);
      identityBefore = identity?.identity ?? null;
      if (!identityBefore) throw new Error( "data-precondition: 无法读取当前身份");
      if (identityBefore !== "criminal") {
        const setup = await gmIdentity(page, "criminal").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        const after = await readMaskState(page).catch(() => null);
        result.setup = { action: "gmIdentity(criminal)", responseOk: setup?.ok === true, identityBefore, identityAfter: after?.identity ?? null };
        if (!setup?.ok || after?.identity !== "criminal") throw new Error( `data-precondition: 红名 setup 不可用（identity=${after?.identity ?? "unknown"}）`);
      }
      const hintsDismissed = await dismissHintCards(page, { timeoutMs: 1_800 }).catch(() => 0);
      result.setup = { ...(result.setup ?? {}), hintsDismissed };

      const panels = await listSecurityPanels(page);
      const enabled = panels.filter((panel) => panel.alarm === false).sort((a, b) => Number(b.id === "miami_density_B62_panel") - Number(a.id === "miami_density_B62_panel"));
      if (!enabled.length) throw new Error( "data-precondition: 场景无 live enabled city_alarm 电箱（locId=roam）");
      let selected = null;
      let computed = null;
      let tried = null;
      for (const panel of enabled) {
        const candidate = await computeSecurityPanelStand(page, panel, { distance: 1.5 });
        tried = { panelId: panel.id, ok: candidate.ok, reason: candidate.reason, stand: candidate.stand ?? null };
        if (candidate.ok) { selected = panel; computed = candidate; break; }
      }
      if (!computed || !selected) throw new Error( `data-precondition: 无可达电箱站位（locId=roam, last=${JSON.stringify(tried)}）`);
      const prepared = await prepareSecurityPanelMenu(page, { ...selected, label: "报警电箱" }, { distance: 1.5, computed });
      if (!prepared.ok) throw new Error( `data-precondition: 电箱菜单不可用（panel=${selected.id}, reason=${prepared.reason}）`);
      const panelBefore = await readSecurityPanel(page, selected.id);
      result.panelBefore = panelBefore;
      result.menuBefore = prepared.menu;
      result.setup = { ...(result.setup ?? {}), panelId: selected.id, alarmId: selected.alarmId, stand: prepared.computed.stand, tp: prepared.tp, face: prepared.face };
      addStep(testInfo, result, "S0 面板与菜单前置", "ready", { panelId: selected.id, alarm: panelBefore?.alarm, menuReady: prepared.menu.ready });
      await shot(page, testInfo, result, "00-panel-menu-ready.png");

      const menuReady = prepared.menu.ready;
      expect(menuReady, `同一 panel=${selected.id} 的「停用」选项须唯一、选中、可用且 DOM/模型一致`).toBe(true); // A1
      const panelEnabled = panelBefore?.alarm === false;
      expect(panelEnabled, `panel=${selected.id} E 前必须 live alarm=false`).toBe(true); // A2
      if (prepared.menu.hold !== false) throw new Error( `data-precondition: E hold 语义与本脚本单击契约不同（hold=${prepared.menu.hold}）`);

      await act(page, async () => {
        // guard 的 releaseAllKeys 会对含 KeyE 在内的游戏键各发一次 keyup；监听必须安装在门禁之后、真实按键之前，
        // 只采集本次 pressE 的一组 down/up，避免把门禁松键噪声当作业务输入。
        await page.evaluate(() => {
          const events = [];
          const on = (event) => { if (event.code === "KeyE") events.push({ type: event.type, code: event.code, trusted: event.isTrusted, at: performance.now() }); };
          document.addEventListener("keydown", on, true);
          document.addEventListener("keyup", on, true);
          window.__rnPanelEEvents = { events, on };
        });
        await pressE(page);
      }, { allowPromptMenu: true, aliveProbe: false, reason: "145-disable-panel", testInfo });
      await page.waitForTimeout(900);
      const events = await page.evaluate(() => window.__rnPanelEEvents?.events ?? []).catch(() => []);
      result.input = { sentAt: new Date().toISOString(), events: events.map((event) => ({ type: event.type, code: event.code, trusted: event.trusted })) };
      const eKeyPair = events.length === 2 && events[0]?.type === "keydown" && events[1]?.type === "keyup"
        && events.every((event) => event.code === "KeyE" && event.trusted === true);
      expect(eKeyPair, "一次 E 输入应产生一组可信 KeyE down/up").toBe(true); // A3
      addStep(testInfo, result, "S1 E 单击与产品结算轮询", "sent", { eKeyPair, heldForMs: events.length === 2 ? Math.round(events[1].at - events[0].at) : null });
      await shot(page, testInfo, result, "01-disable-progress.png");

      const waited = await waitForSecurityPanel(page, selected.id, (panel) => panel?.alarm === true, { timeoutMs: 15_000, pollMs: 200 });
      result.panelAfter = waited.state;
      addStep(testInfo, result, "S1 同一电箱权威状态结算", waited.ok ? "observed" : "timeout", { waitedMs: waited.ms, panel: waited.state });
      await shot(page, testInfo, result, "02-panel-disabled.png");
      expect(waited.ok && waited.state?.id === selected.id && waited.state.alarm === true,
        `同一 panel=${selected.id} 完成停用后 alarm 应为 true（last=${JSON.stringify(waited.state)}）`).toBe(true); // A4
    } finally {
      await page.evaluate(() => {
        const state = window.__rnPanelEEvents;
        if (!state) return;
        document.removeEventListener("keydown", state.on, true);
        document.removeEventListener("keyup", state.on, true);
        delete window.__rnPanelEEvents;
      }).catch(() => undefined);
      if (identityBefore) {
        const current = await readMaskState(page).catch(() => null);
        if (current?.identity !== identityBefore) {
          const restore = await restoreIdentity(page, identityBefore).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          const after = await readMaskState(page).catch(() => null);
          result.cleanup = { action: "restoreIdentity", responseOk: restore?.ok !== false, identity: after?.identity ?? null, restored: after?.identity === identityBefore };
        } else result.cleanup = { identity: current.identity, restored: true };
      }
      if (godGuard) {
        const godRestore = await restoreGodGuard(page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        godGuard = null;
        testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${godRestore.before} after=${godRestore.after} ok=${godRestore.ok} method=${godRestore.action}${godRestore.reason ? ` reason=${godRestore.reason}` : ""}` });
      }
      await shot(page, testInfo, result, "99-cleanup.png");
      await testInfo.attach("ROW-145-summary", { body: JSON.stringify(result, null, 2), contentType: "application/json" }).catch(() => undefined);
    }
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
