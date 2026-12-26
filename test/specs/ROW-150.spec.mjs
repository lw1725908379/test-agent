/**
 * ROW-150｜RN-1127-0133 / A11｜只读验证启用电箱的「停用」选项可见且可操作。
 * S0：initTestEnv(roam) → setup-only identity → 动态枚举 alarm=false city_alarm →
 *     计算并 TP 到可走侧 1.5m setup 站位，正对并验证 reach。
 * S1：同一 panel ID 同时读取 DOM 与 loc.menuOf；要求唯一 use/停用 selected、enabled、blocked=null；不发送 E。
 * Z：finally 恢复原 identity；回读该 panel alarm 仍为 false 并保存收尾图。
 * 产品 city_alarm 世界菜单标题固定为「报警电箱」(game/src/core/systems/city/security.ts:277)，def.label「安保电箱」只是物件名；
 * 首次进城提示卡由 dismissHintCards 清理，正对与标题绑定按产品菜单标题做。
 * Evidence：00-disable-option-ready.png、99-cleanup.png、result.json.shots。
 * Resource：1 个启用电箱、0 个容器；菜单检查只读。
 */
import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { initTestEnv } from "../flows/env-init.mjs";
import { ensureScene } from "../flows/stand.mjs";
import { gmIdentity } from "../flows/gm.mjs";
import { readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { closeLootIfOpen } from "../flows/multi-option.mjs";
import { computeSecurityPanelStand, listSecurityPanels, prepareSecurityPanelMenu, readSecurityPanel } from "../flows/security-panel.mjs";
import { dismissHintCards } from "../flows/security-case.mjs";

const ROW_ID = "ROW-150";
const PANEL_MENU_TITLE = "报警电箱";

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

let identityBefore = null;
let godGuard = null;

function saveResult(testInfo, result) {
  try { fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify(result, null, 2)); } catch { /* reporter keeps the attachment */ }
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
  try { size = fs.statSync(file).size; } catch { /* recorded below */ }
  result.shots.push({ name, path: file, bytes: size, error });
  if (size > 1_000) await testInfo.attach(name, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo, result);
  expect(size, `[evidence] ${name} 截图应可读；error=${error}`).toBeGreaterThan(1_000);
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

test.describe("ROW-150 停用选项可见且可操作", () => {
  test("启用电箱菜单存在唯一且可用的停用项", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    const result = { caseId: ROW_ID, steps: [], shots: [], setup: null, panelBefore: null, menu: null, panelAfter: null, cleanup: null };
    saveResult(testInfo, result);
    try {
      const init = await initTestEnv(page, "roam", { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: ROW_ID });
      if (!init.ok) throw new Error( `data-precondition: 环境初始化失败（${init.reason ?? "unknown"}）`);
      await ensureScene(page, { test, testInfo, locId: "roam", nameIncludes: "迈阿密", reason: ROW_ID });
      godGuard = await beginGodGuard(page, { why: "ROW-150" });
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
      for (const panel of enabled) {
        const candidate = await computeSecurityPanelStand(page, panel, { distance: 1.5 });
        if (candidate.ok) { selected = panel; computed = candidate; break; }
      }
      if (!selected || !computed) throw new Error( "data-precondition: 找不到可走侧的启用电箱站位（距离≥1.5m）");
      const prepared = await prepareSecurityPanelMenu(page, { ...selected, label: PANEL_MENU_TITLE }, { distance: 1.5, computed });
      if (!prepared.ok) throw new Error( `data-precondition: 菜单未达到唯一可用状态（panel=${selected.id}, reason=${prepared.reason}）`);
      result.setup = { ...(result.setup ?? {}), panelId: selected.id, stand: prepared.computed.stand, tp: prepared.tp, face: prepared.face };
      result.panelBefore = prepared.menu.currentPanel;
      result.menu = prepared.menu;
      addStep(testInfo, result, "S0 启用电箱菜单前置", "ready", { panelId: selected.id, alarm: result.panelBefore?.alarm, menuReady: prepared.menu.ready });
      await shot(page, testInfo, result, "00-disable-option-ready.png");
      const menuReady = prepared.menu.ready;
      expect(menuReady, `panel=${selected.id} 的唯一「停用」项应选中、enabled 且 DOM/model 一致`).toBe(true); // A1
      const enabledBefore = result.panelBefore?.alarm === false;
      expect(enabledBefore, `panel=${selected.id} 应处于启用态`).toBe(true); // A2

      const panelAfter = await readSecurityPanel(page, selected.id);
      result.panelAfter = panelAfter;
      addStep(testInfo, result, "S1 只读检查与状态回读", panelAfter?.alarm === false ? "unchanged" : "changed", { panelId: selected.id, alarmBefore: result.panelBefore?.alarm, alarmAfter: panelAfter?.alarm });
      expect(panelAfter?.id === selected.id && panelAfter.alarm === false,
        `只读菜单检查不得改变 panel=${selected.id} 的 alarm 状态（after=${JSON.stringify(panelAfter)}）`).toBe(true); // A3
    } finally {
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
      await testInfo.attach("ROW-150-summary", { body: JSON.stringify(result, null, 2), contentType: "application/json" }).catch(() => undefined);
    }
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
