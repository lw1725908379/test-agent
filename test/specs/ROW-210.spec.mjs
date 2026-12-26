/**
 * ROW-210 RN-1127-0150｜手持货物连续按两次反引号；步骤链 S0 前置 → 各行动作 → Z 收尾
 * 一句话目的：RN-1127-0150｜手持货物连续按两次反引号
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：ensureScene/initTestEnv（失败 → 抛错硬失败，零 skip）→ 身份/observer
 *   A1
 *      前置：见「前置 / 硬失败条件」；不满足记 failed 步骤并抛错
 *      动作：RN-1127-0150｜手持货物连续按两次反引号
 *      断言：硬断言只读产品状态（assert.json expected）；文案/提示只 info
 *      证据：见证据清单（与 assert.json screenshots 一一对应）
 *      结果：行 executed 或前置失败硬失败；finally 恢复身份/GM 归一
 *   Z 收尾：清理 → 截图完整性 → result.json → 硬断言
 *
 * 前置 / 硬失败条件（零 skip；GM 物品/travel.go/运行时 TP 构造优先；前置失败记 failed 步骤并抛错，不落地 skip）：
 *   - scene：当前不在目标场景（locId=roam，迈阿密）
 *   - state：identity 无法建立红名（货物拿取为红名专属）；无可用 city_cargo 货位容器
 *   - inventory：背包/钥匙/弹药/工具不足且 GM 发物构造失败（硬失败）
 *   - input：找不到可交互站位（prepareCityLootStand；动态货位占位未 roll 出货物时逐个改试其他货位）
 *
 * 资源预算：不登记一次性门柜；不 GM 发物。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、210-dropped.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 放下时序：产品 cargoPutdown 在 2.03s 才落地（bodyActions.ts:51），按 ch.cargo/地面计数轮询而非固定 sleep。
 * 预期耗时：3–8 分钟（含 GM setup / 签收往返时取上限）。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { act } from "../flows/guard.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
// [零 skip] ensureScene 共享 flow 内部仍会 test.skip 落地；场景改由 spec 内产品状态回读硬判（不改共享 flow）
import { ensureCriminal, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { findCargoSource, prepareCityLootStand, pressInteractE, readCarryState, countGroundCargo } from "../flows/t1-safe-cargo.mjs";

const ROW = "ROW-210";
const SCENE_ID = "roam";
const SCENE_NAME = "迈阿密";
const steps = [];
const shots = [];
const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: ROW, name: "手持货物连续按两次反引号", module: "搜刮与收益",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
    }, null, 2));
  } catch { /* ignore */ }
};
const addStep = (testInfo, name, status, message) => {
  name = humanStepName(name);
  message = humanStepMessage(message);
  steps.push({ name, status, message, durationMs: null });
  console.log(new Date().toISOString(), "[chain]", `步骤 ${steps.length} ${status} ${name} | ${message}`);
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
  return file;
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });
let identityBefore = null;
let godGuard = null;

test.describe("ROW-210 手持货物连续按两次反引号", () => {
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
  });

  test("放下后连续按 Backquote：地面仍 1 件、手部为空", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    saveResult(testInfo);

    await test.step("场景 + 红名前置", async () => {
      const init = await initTestEnv(page, SCENE_ID, { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: ROW });
      if (!init.ok) { addStep(testInfo, "场景 + 红名前置", "failed", `initTestEnv 失败（${init.reason}）`); throw new Error(`前置未满足: 环境初始化失败（${init.reason}）`); }
      if (!(await page.evaluate((want) => { const d = window.__game?.loc?.def; return Boolean(d && (!want.id || d.id === want.id) && (!want.name || String(d.name ?? "").includes(want.name))); }, { id: SCENE_ID, name: SCENE_NAME }).catch(() => false))) throw new Error(`前置未满足: 当前不在目标场景（${SCENE_ID}/${SCENE_NAME}）；场景门禁由产品状态回读硬判，零 skip`);
      godGuard = await beginGodGuard(page, { why: "ROW-210" });
      testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
      identityBefore = (await readMaskState(page))?.identity ?? "civilian";
      const crim = await ensureCriminal(page);
      if (!crim.ok) { addStep(testInfo, "场景 + 红名前置", "failed", `identity 无法建立红名（${crim.reason ?? crim.method}）`); throw new Error(`前置未满足: identity 无法建立红名（${crim.reason ?? crim.method}）`); }
      await shot(page, testInfo, "00-env.png", "场景与红名就绪");
      addStep(testInfo, "场景 + 红名前置", "passed", `场景=${SCENE_ID}（${SCENE_NAME}）身份=criminal 原身份=${identityBefore ?? "未知"}`);
    });

    let target = null;
    let carry = await readCarryState(page);
    const carrySource = carry?.cargo ? "held" : "pickup";
    if (!carry?.cargo) {
      const usable = (t) => t.live !== false || Boolean(t.data?.cargo || t.cargoId);
      let found = await findCargoSource(page);
      const liveDeadline = Date.now() + 10_000;
      while (Date.now() < liveDeadline && !found.all.some(usable)) {
        await page.waitForTimeout(500);
        found = await findCargoSource(page);
      }
      const candidates = found.all.filter(usable);
      if (!candidates.length) {
        const diag = {
          all: found.all.length,
          live: found.all.filter((t) => t.live === true).length,
          staticCargo: found.all.filter((t) => Boolean(t.data?.cargo)).length,
          sample: found.all.slice(0, 8).map((t) => ({ id: t.id, kind: t.kind, live: t.live ?? null, enabled: t.enabled, hidden: t.hidden, cargo: t.data?.cargo ?? t.cargoId ?? null, blueprintId: t.blueprintId ?? null, looted: t.looted })),
        };
        console.log("[ROW-210][cargo-diag]", JSON.stringify(diag));
        addStep(testInfo, "货物目标", "failed", `无可用货位（all=${diag.all}, live=${diag.live}, static=${diag.staticCargo}）`);
        throw new Error("前置未满足: 无 live city_cargo 货位");
      }
      const withCargo = candidates.filter((t) => Boolean(t.data?.cargo || t.cargoId));
      const ordered = [...withCargo, ...candidates.filter((t) => !withCargo.includes(t))];
      const attempts = [];
      for (const candidate of ordered.slice(0, 8)) {
        const prep = await prepareCityLootStand(page, candidate, { distance: 1.2, requireMenu: true, menuPredicate: (m) => (m.options ?? []).some((o) => /拿走货物/.test(o.text) && o.blocked == null) });
        if (!prep.ok) { attempts.push({ id: candidate.id, reason: prep.reason }); continue; }
        target = candidate;
        await pressInteractE(page, { reason: `${ROW}-take:${candidate.id}`, testInfo });
        const t0 = Date.now();
        while (Date.now() - t0 < 6_000 && !carry?.cargo) {
          await page.waitForTimeout(120);
          carry = await readCarryState(page);
        }
        if (carry?.cargo) break;
        attempts.push({ id: candidate.id, reason: "no-cargo-after-e" });
      }
      if (!carry?.cargo) {
        console.log("[ROW-210][cargo-diag]", JSON.stringify({ all: found.all.length, attempts }));
        addStep(testInfo, "拿货", "failed", `未拿到货物（尝试 ${attempts.length} 个货位，ch.cargo=${carry?.cargo ?? null}）`);
        throw new Error("前置未满足: 未拿到货物（候选货位均未就绪）");
      }
    }
    const cargoId = String(carry.cargo);
    const groundBefore = await countGroundCargo(page, cargoId);
    addStep(testInfo, "拿货", "passed", `货物 ID=${cargoId} 来源=${carrySource} 地面基线=${groundBefore}`);

    await act(page, async () => { await page.keyboard.press("Backquote"); }, { reason: `${ROW}-drop-1`, aliveProbe: false, allowPromptMenu: true });
    const waitDrop = async (expectedGround) => {
      const deadline = Date.now() + 8_000;
      let state = null;
      let ground = -1;
      while (Date.now() < deadline) {
        state = await readCarryState(page);
        ground = await countGroundCargo(page, cargoId);
        if ((state?.cargo ?? null) === null && ground === expectedGround) break;
        await page.waitForTimeout(120);
      }
      return { state, ground };
    };
    const dropped1 = await waitDrop(groundBefore + 1);
    const afterDrop1 = dropped1.state;
    const ground1 = dropped1.ground;
    await act(page, async () => { await page.keyboard.press("Backquote"); }, { reason: `${ROW}-drop-2`, aliveProbe: false, allowPromptMenu: true });
    await page.waitForTimeout(500);
    const dropped2 = await waitDrop(ground1);
    const afterDrop2 = dropped2.state;
    const ground2 = dropped2.ground;
    await shot(page, testInfo, "210-dropped.png", "连续按两次反引号后地面货物");
    addStep(testInfo, "连续放下", "passed", `ground ${groundBefore}→${ground1}→${ground2} 手部 cargo=${afterDrop2?.cargo}`);
    expect(afterDrop1?.cargo ?? null, "第一次放下后手部应为空").toBeNull(); // A1
    expect(ground1, "第一次放下后地面应 +1 件").toBe(groundBefore + 1); // A2
    expect(afterDrop2?.cargo ?? null, "第二次按下后手部应仍为空").toBeNull(); // A3
    expect(ground2, "第二次按下不应复制货物").toBe(groundBefore + 1); // A4

    const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "证据截图", badShots.length ? "failed" : "passed", `共 ${shots.length} 张截图`);
    expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]); // A5
    await testInfo.attach("ROW-210-summary", {
      body: JSON.stringify({ target, cargoId, groundBefore, ground1, ground2, afterDrop1, afterDrop2, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2),
      contentType: "application/json",
    });
    saveResult(testInfo);
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
