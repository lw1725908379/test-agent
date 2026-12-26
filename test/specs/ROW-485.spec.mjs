/**
 * ROW-485 RN-1127-0154~0155｜拿起、放下货物时核对武器状态 / 搬运中切图货物不丢不复制
 * 一句话目的：真实完成货物拿取→记录手持期武器状态→反引号放下（记录放下后武器状态恢复情况，只记录不推断未说明规则）→再次拿起同一件落地货物→持货触发城市撤离切图→核对切图后手上仍为同一件货物且无复制。WI DEV-B00-15 batch=B00。
 *
 * 设计原则：
 *   - initTestEnv(roam,force,ensureOnFoot) → closeIntro/ensureInput → beginGodGuard → ensureCriminal → 记录原身份供收尾恢复；
 *   - 货物不写死 id/坐标：findCargoSource 运行时枚举 city_cargo 货位；地面落地货物按 kind="cargo" + cargoId 就近读取；
 *   - 武器状态只读产品运行时（readMaskState.weapon: active/id/ammo）与动作 action；CSV 0154 只要求记录，不硬编码“放下后必须恢复”；
 *   - 放下动作按产品真实时长：cargoPutdown dur≈3.03s、约 2.03s 松手落地；轮询 cargo/action 状态，不用固定 sleep 当判据；
 *   - 切图：运行时枚举 kind="exit" 撤离点（西/东跨海大桥）→ 站位 → 按住 E 触发真实城市撤离（hold 1.5s）→ 轮询场景切换（最多 2 次，单次 60s）；
 *   - 硬断言：A1 拿货后 ch.cargo===货物 id；A2 手持期武器状态可读；A3 放下动作 kind=cargoPutdown；A4 放下后 ch.cargo=null；
 *     A5 地面落地货物 +1；A6 放下后武器状态可读并记录；A7 切图成功离开 roam；A8 切图后仍手持同一件货物；A9 新场景无落地复制件。
 *
 * 业务流（单 test 串联）：
 * S0 环境/身份：initTestEnv(roam) → closeIntro/ensureInput → godGuard → identityBefore → ensureCriminal → 记录 weaponBefore → 00-env.png
 * S1 RN-0154 拿货/放下武器状态记录：findCargoSource → prepareCityLootStand(拿走货物可用) → pressInteractE → 轮询 cargo===id && action=null →
 *    记录 weaponHolding → 154-holding.png → 按反引号 → 捕捉 action.kind=cargoPutdown → 等 cargo=null/action=null → 记录 weponAfter/ground → 154-dropped.png
 * S2 RN-0155 搬运切图：找回落地货物 → prepareCityLootStand → pressInteractE → 轮询手持（有界 3 次重试）→ 155-holding.png →
 *    枚举 exit 撤离点 → prepareCityLootStand(离开可用) → keyboard.down(e) 按住至场景切换(≤10s) → up →
 *    等新场景可读且 locId!==roam（≤60s）→ 未切换则重站位再按一次 → 记录动作/场景诊断 → 155-after-switch.png
 * Z 收尾：若仍手持则反引号放下清理；restoreGodGuard / restoreIdentity；attach(steps)+result.json
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(roam) 失败；切图后新场景不可读（超时）
 *   - input：ensureInput 失败；货物站位/菜单未就绪；撤离点站位/离开选项未就绪
 *   - state：ensureCriminal 失败；无可用 city_cargo 货位；未拿到货物；无可用 exit 撤离点
 *
 * 证据清单：00-env.png、154-holding.png、154-dropped.png、155-holding.png、155-after-switch.png
 * 预期耗时：约 2–4 分钟（两次真实读条 + 切图；test.setTimeout 300s）。
 * 断言顺序：S0 环境/身份 → S1 RN-0154 拿货/放下武器状态记录（A1–A6）→ S2 RN-0155 搬运中切图不丢不复制（A7–A9）→ finally 收尾/截图 → 硬断言 → skippedRows 守卫。
 * 资源预算：beginGodGuard + ensureCriminal（收尾 restoreGodGuard/restoreIdentity）；无 GM 物品/资金；运行时枚举 city_cargo 货物与 exit 撤离点（真实跨图一次性，失败即停不重放）；货物为产品持货/落地状态；收尾关面板；不改 lane/账号/共享房。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { readMaskState, ensureCriminal, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { act } from "../flows/guard.mjs";
import {
  findCargoSource, prepareCityLootStand, pressInteractE, countGroundCargo,
  readStudioInterState, waitStudioActionEnd,
} from "../flows/t1-safe-cargo.mjs";
import { readWorldMenuState } from "../flows/multi-option.mjs";
import { registryKey, isConsumed, markConsumed } from "../flows/resource-budget.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";

const CASE_ID = "ROW-485";
const steps = [];
const shots = [];
const summary = { wi: "DEV-B00-15", rows: {}, observed: {} };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRows: ["RN-1127-0154", "RN-1127-0155"], name: "拿起、放下货物时核对武器状态 / 搬运中切图货物不丢不复制", module: "搜刮与收益",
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

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-485｜拾取钻保险箱与货物搬运", () => {
  test("RN-1127-0154~0155｜拿起、放下货物时核对武器状态 / 搬运中切图货物不丢不复制", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    saveResult(testInfo);
    let identityBefore = null;
    let godGuard = null;
    let holdCargoId = null;

    const shot = async (name, label) => {
      const file = testInfo.outputPath(name);
      let size = 0;
      for (let i = 0; i < 2; i += 1) {
        await page.screenshot({ path: file }).catch(() => undefined);
        try { size = fs.statSync(file).size; } catch { size = 0; }
        if (size > 1_000) break;
        await page.waitForTimeout(250);
      }
      shots.push({ name, label, path: file, size });
      if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
      saveResult(testInfo);
      return size;
    };
    const poll = async (reader, predicate, timeoutMs = 6_000, intervalMs = 120) => {
      const t0 = Date.now();
      let value = null;
      while (Date.now() - t0 < timeoutMs) {
        value = await reader().catch(() => null);
        if (predicate(value)) return value;
        await page.waitForTimeout(intervalMs);
      }
      return value;
    };
    const readLocId = () => page.evaluate(() => { return window.__game?.loc?.def?.id ?? null; }).catch(() => null);
    const readDropPrecondition = () => page.evaluate(() => {
      const ch = window.__game?.loc?.player;
      return {
        grounded: ch?.grounded ?? null,
        swimming: ch?.swimming ?? null,
        vehicle: Boolean(ch?.vehicle),
        action: ch?.action?.kind ?? null,
      };
    }).catch(() => null);
    const findDroppedCargo = async (cargoId) => page.evaluate((want) => {
      const l = window.__game?.loc;
      const p = l?.player;
      const map = l?.interById;
      const list = !map ? [] : (typeof map.values === "function" ? [...map.values()] : Object.values(map));
      const cands = list
        .filter((it) => it?.kind === "cargo" && it?.data?.cargo === want && it.enabled !== false && it.hidden !== true)
        .map((it) => ({
          id: it.id, kind: it.kind, label: it.label ?? null, cargoId: it.data?.cargo ?? null,
          x: Number(it.x), z: Number(it.z),
          y: (() => {
            if (Number.isFinite(Number(p?.y))) return Number(p.y);
            if (Number.isFinite(Number(it.y))) return Number(it.y);
            const gy = l?.grid?.groundAt ? l.grid.groundAt(Number(it.x), Number(it.z)) : null;
            return Number.isFinite(Number(gy)) ? Number(gy) : 0.2;
          })(),
          radius: Number(it.radius ?? 1.6) || 1.6,
          dist: p ? Math.hypot(Number(it.x) - p.x, Number(it.z) - p.z) : 0,
        }))
        .sort((a, b) => a.dist - b.dist);
      return cands[0] ?? null;
    }, cargoId).catch(() => null);
    const findExitTarget = async () => page.evaluate(() => {
      const l = window.__game?.loc;
      const p = l?.player;
      const map = l?.interById;
      const list = !map ? [] : (typeof map.values === "function" ? [...map.values()] : Object.values(map));
      return list
        .filter((it) => it?.kind === "exit" && it.enabled !== false && it.hidden !== true)
        .map((it) => {
          const gy = l?.grid?.groundAt ? l.grid.groundAt(Number(it.x), Number(it.z)) : null;
          const rad = typeof l?.defaultInteractRadius === "function" ? Number(l.defaultInteractRadius(it)) : Number(it.radius ?? 5);
          return {
            id: it.id, kind: it.kind, label: it.label ?? null,
            x: Number(it.x), z: Number(it.z),
            y: Number.isFinite(Number(it.y)) ? Number(it.y) : (Number.isFinite(Number(gy)) ? Number(gy) : 0.2),
            radius: Number.isFinite(rad) && rad > 0 ? rad : 5,
            dist: p ? Math.hypot(Number(it.x) - p.x, Number(it.z) - p.z) : 0,
          };
        })
        .sort((a, b) => a.dist - b.dist);
    }).catch(() => []);
    const dropIfHolding = async () => {
      const st = await readMaskState(page).catch(() => null);
      if (st?.cargo && !st?.action) {
        await page.keyboard.press("Backquote").catch(() => undefined);
        await poll(() => readMaskState(page), (s) => Boolean(s && s.cargo === null && s.action === null), 5_500, 150);
      }
    };

    try {
      // S0 环境 + 身份
      const init = await initTestEnv(page, "roam", { force: true, ensureOnFoot: true, why: "ROW-485", testInfo });
      addStep(testInfo, "S0 场景初始化", init.ok ? "passed" : "failed", `scene=${init.scene?.how ?? "-"} reason=${init.reason ?? "-"}`);
      if (!init.ok) throw new Error( `data-precondition: 场景初始化失败（${init.reason ?? "unknown"}）`);
      await closeIntro(page);
      const ub = await ensureInput(page, { timeoutMs: 5_000 });
      if (!ub.ok) throw new Error( `data-precondition: 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
      godGuard = await beginGodGuard(page, { why: "ROW-485" }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      identityBefore = (await readMaskState(page).catch(() => null))?.identity ?? "civilian";
      const crim = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      if (!crim.ok) throw new Error( `data-precondition: 红名身份无法建立（${crim.reason ?? crim.method}）`);
      await dropIfHolding();
      await shot("00-env.png", "迈阿密城区红名就绪");
      addStep(testInfo, "S0 红名与货物前置", "passed", `identity=criminal via=${crim.method ?? "-"} guard=${godGuard?.ok === true}`);

      // S1 RN-0154 拿货/放下时武器状态记录
      let dropAfter = null;
      let dropActionKind = null;
      let cargoId = null;
      await test.step("RN-0154 拿起放下与武器状态", async () => {
        const found = await findCargoSource(page);
        if (!found.ok) throw new Error( "data-precondition: 无可用 city_cargo 货物容器");
        const cands = [];
        for (const t of found.all) {
          if (t.kind !== "city_cargo") continue;
          const key = await registryKey(page, "cargo", t.id);
          if (isConsumed(key)) continue;
          cands.push({ ...t, regKey: key });
        }
        const ordered = [...cands.filter((t) => t.live === true), ...cands.filter((t) => t.live !== true)].slice(0, 8);
        let source = null;
        let prep = null;
        const triedSources = [];
        for (const cand of ordered) {
          const attempt = await prepareCityLootStand(page, cand, {
            distance: 1.2, requireMenu: true,
            menuPredicate: (m) => (m.options ?? []).some((o) => /拿走货物/.test(o.text) && o.blocked == null),
          });
          triedSources.push({ id: cand.id, ok: attempt.ok, reason: attempt.reason ?? null });
          if (attempt.ok) { source = cand; prep = attempt; break; }
          if (/container-not-live-after-tp|not-in-reach|no-stand/.test(String(attempt.reason ?? ""))) markConsumed(cand.regKey, { targetId: cand.id, reason: attempt.reason });
        }
        if (!source || !prep?.ok) throw new Error( `data-precondition: 货物站位/菜单未就绪（tried=${JSON.stringify(triedSources.slice(0, 8))}）`);
        const expectedCargo = source.data?.cargo ?? null;
        cargoId = expectedCargo ?? source.cargoId ?? source.id;
        const before = await readMaskState(page);
        summary.observed["RN-1127-0154"] = { source, expectedCargo, cargoId, weaponBefore: before?.weapon ?? null, triedSources };

        // 动态货位在流式实例化后才由服务端写入 data.cargo（dynamicCargo.ts:221-230）；菜单可能先渲染，
        // 未写入时 cargoPickupBlock 的 empty 分支会让按 E 空转，因此先等运行时货物 id 解析出来。
        const runtimeCargo = await poll(() => readStudioInterState(page, source.id),
          (st) => Boolean(st?.cargoId), expectedCargo ? 1_000 : 5_000);
        const runtimeCargoId = runtimeCargo?.cargoId ?? null;
        summary.observed["RN-1127-0154"].runtimeCargoId = runtimeCargoId;

        let holding = null;
        const takeAttempts = [];
        for (let attempt = 1; attempt <= 3; attempt += 1) {
          const ready = attempt === 1 ? { ok: true } : await prepareCityLootStand(page, source, {
            distance: 1.2, requireMenu: true,
            menuPredicate: (m) => (m.options ?? []).some((o) => /拿走货物/.test(o.text) && o.blocked == null),
          });
          if (!ready.ok) {
            takeAttempts.push({ attempt, prepOk: false, reason: ready.reason ?? null });
            continue;
          }
          await waitStudioActionEnd(page, { timeoutMs: 3_000, pollMs: 120 });
          await pressInteractE(page, { reason: `ROW-485-take-${attempt}`, testInfo });
          const observed = await poll(() => readMaskState(page), (s) => Boolean(s && s.cargo && s.action === null), 6_000);
          takeAttempts.push({
            attempt,
            cargo: observed?.cargo ?? null,
            action: observed?.action?.kind ?? null,
            runtimeCargoId: (await readStudioInterState(page, source.id).catch(() => null))?.cargoId ?? null,
          });
          if (observed?.cargo) { holding = observed; break; }
        }
        summary.observed["RN-1127-0154"].takeAttempts = takeAttempts;
        await shot("154-holding.png", "手持货物与武器状态");
        const holdingWeapon = holding?.weapon ?? null;
        const holdingCargo = holding?.cargo ? String(holding.cargo) : null;
        const cargoOk = expectedCargo ? holdingCargo === String(expectedCargo) : Boolean(holdingCargo);
        if (holdingCargo) cargoId = holdingCargo;
        holdCargoId = holdingCargo;
        const groundBefore = await countGroundCargo(page, cargoId);
        summary.observed["RN-1127-0154"].cargoId = cargoId;
        summary.observed["RN-1127-0154"].groundBefore = groundBefore;
        summary.observed["RN-1127-0154"].weaponHolding = holdingWeapon;
        addStep(testInfo, "RN-0154 拿货后状态记录", "passed",
          `cargo=${holdingCargo ?? "null"} 期望=${expectedCargo ?? "动态随机"} 运行时货物=${runtimeCargoId ?? "-"} 拿货尝试=${takeAttempts.length} 手持武器 active=${holdingWeapon?.active ?? "-"} id=${holdingWeapon?.id ?? "-"} ammo=${holdingWeapon?.ammo ?? "-"} 拿货前 active=${before?.weapon?.active ?? "-"} id=${before?.weapon?.id ?? "-"}`);
        // A1 拿到货物（静态货位固定 cargo；动态随机占位以实际 ch.cargo 非空为准）
        expect(cargoOk, "拿货后手上应持有该件货物").toBe(true); // A1
        // A2 手持期武器状态可读（只记录）
        expect(String(holdingWeapon?.active ?? "missing"), "手持期武器状态应可读取并记录").toMatch(/^-?\d+$/); // A2

        // 按反引号放下：捕捉 cargoPutdown 动作，等约 2.03s 松手落地 / 约 3.03s 动作结束
        // putDownCargo 仅在 grounded 且非游泳/非载具时播 cargoPutdown（drops.ts:590-600）；
        // 落地状态没稳定时按反引号会瞬间落地，动作不会被创建，因此先等运行时前置就绪。
        const dropPre = await poll(() => readDropPrecondition(),
          (s) => s?.grounded === true && !s.swimming && !s.vehicle && !s.action, 5_000, 100);
        summary.observed["RN-1127-0154"].dropPrecondition = dropPre;
        const pressDrop = act(page, async () => { await page.keyboard.press("Backquote"); }, { reason: "ROW-485-drop", aliveProbe: false, allowPromptMenu: true });
        const sawAction = await poll(() => readMaskState(page), (s) => s?.action?.kind === "cargoPutdown", 2_500, 60);
        dropActionKind = sawAction?.action?.kind ?? null;
        const released = await poll(() => readMaskState(page), (s) => Boolean(s && s.cargo === null), 5_000);
        dropAfter = await poll(() => readMaskState(page), (s) => Boolean(s && s.cargo === null && s.action === null), 5_500);
        await pressDrop;
        const groundAfter = await countGroundCargo(page, cargoId);
        await shot("154-dropped.png", "放下货物后武器状态");
        summary.observed["RN-1127-0154"].dropActionKind = dropActionKind;
        summary.observed["RN-1127-0154"].weaponAfterDrop = dropAfter?.weapon ?? null;
        summary.observed["RN-1127-0154"].groundAfter = groundAfter;
        summary.observed["RN-1127-0154"].releasedCargo = released?.cargo ?? null;
        addStep(testInfo, "RN-0154 放下后状态记录", "passed",
          `动作=${dropActionKind ?? "-"} 放下后 cargo=${dropAfter?.cargo ?? "null"} 地面 ${groundBefore}->${groundAfter} 武器 active=${dropAfter?.weapon?.active ?? "-"} id=${dropAfter?.weapon?.id ?? "-"}（只记录恢复情况）`);
        // A3 捕捉到产品放下动作
        expect(dropActionKind, "放下货物应出现 cargoPutdown 动作").toBe("cargoPutdown"); // A3
        // A4 放下后手上为空
        expect(dropAfter?.cargo ?? null, "放下后手部应为空").toBeNull(); // A4
        // A5 地面货物 +1
        expect(groundAfter - groundBefore, "放下后地面应恰好新增 1 件该货物").toBe(1); // A5
        // A6 放下后武器状态可读（只记录是否恢复）
        expect(String(dropAfter?.weapon?.active ?? "missing"), "放下后武器状态应可读取并记录").toMatch(/^-?\d+$/); // A6
      });

      // S2 RN-0155 搬运中切图货物不丢不复制
      let afterSwitch = null;
      await test.step("RN-0155 搬运中切图", async () => {
        const repickAttempts = [];
        let holding2 = null;
        for (let attempt = 1; attempt <= 3 && !holding2; attempt += 1) {
          const dropped = await findDroppedCargo(cargoId);
          if (!dropped) {
            repickAttempts.push({ attempt, target: null, reason: "no-ground-cargo" });
            continue;
          }
          const prep = await prepareCityLootStand(page, dropped, {
            distance: 1.2, requireMenu: true,
            menuPredicate: (m) => (m.options ?? []).some((o) => /拿走货物/.test(o.text) && o.blocked == null),
          });
          if (!prep.ok) {
            repickAttempts.push({ attempt, target: dropped.id, reason: prep.reason ?? "no-stand" });
            continue;
          }
          await waitStudioActionEnd(page, { timeoutMs: 3_000, pollMs: 120 });
          await pressInteractE(page, { reason: `ROW-485-repick-${attempt}`, testInfo });
          holding2 = await poll(() => readMaskState(page), (s) => Boolean(s && s.cargo && s.action === null), 6_000);
          repickAttempts.push({
            attempt, target: dropped.id, prepOk: true,
            cargo: holding2?.cargo ?? null, action: holding2?.action?.kind ?? null,
          });
        }
        summary.observed["RN-1127-0154"].repickAttempts = repickAttempts;
        if (!holding2) {
          const finalState = await readMaskState(page).catch(() => null);
          holding2 = finalState?.cargo ? finalState : null;
        }
        holdCargoId = holding2?.cargo ? String(holding2.cargo) : null;
        if (!holdCargoId) throw new Error( `data-precondition: 再次拿取未持有货物（${JSON.stringify(repickAttempts)}）`);
        const switchCargoId = holdCargoId;
        await shot("155-holding.png", "持货准备切图");
        addStep(testInfo, "RN-0155 持货就绪", "passed", `cargo=${switchCargoId} loc=${holding2?.locId ?? "-"}`);

        const exits = await findExitTarget();
        if (!exits?.length) throw new Error( "data-precondition: 无可用 exit 撤离点");
        let exit = null;
        let atExit = null;
        const exitTried = [];
        for (const ex of exits.slice(0, 3)) {
          const tryExit = await prepareCityLootStand(page, ex, {
            distance: Math.min(8, Math.max(1.5, ex.radius * 0.2)), requireMenu: true,
            menuPredicate: (m) => (m.options ?? []).some((o) => /离开/.test(o.text) && o.blocked == null),
          });
          let focus = null;
          if (tryExit.ok) {
            focus = await poll(() => readWorldMenuState(page), (m) => Boolean(m?.open && String(m.id ?? "").includes(ex.id)), 1_500, 120);
          }
          const focusOk = Boolean(focus?.open && String(focus.id ?? "").includes(ex.id) && (focus.options ?? []).some((o) => /离开/.test(o.text) && !o.blocked));
          exitTried.push({ id: ex.id, radius: ex.radius, y: ex.y, ok: tryExit.ok, reason: tryExit.reason ?? null, focusId: focus?.id ?? null, focusOk });
          if (tryExit.ok && focusOk) { exit = ex; atExit = tryExit; break; }
        }
        if (!exit || !atExit) throw new Error( `data-precondition: 撤离点站位/菜单未就绪（${JSON.stringify(exitTried)}）`);
        summary.observed["RN-1127-0155"] = { exit, cargoId: switchCargoId, menu: atExit.menu?.options ?? null, exitTried };
        await shot("155-at-exit.png", "撤离点持货");
        const holdTries = [];
        let switched = null;
        for (let attempt = 1; attempt <= 2 && !switched; attempt += 1) {
          const holdActions = [];
          await act(page, async () => {
            await page.keyboard.down("e");
            try {
              const t0 = Date.now();
              while (Date.now() - t0 < 10_000) {
                await page.waitForTimeout(120);
                const state = await readMaskState(page).catch(() => null);
                if (state?.action?.kind && holdActions.at(-1) !== state.action.kind) holdActions.push(state.action.kind);
                const locNow = await readLocId();
                if (locNow && locNow !== "roam") break;
              }
            } finally {
              await page.keyboard.up("e");
            }
          }, { reason: `ROW-485-exit-hold-${attempt}`, aliveProbe: false, allowPromptMenu: true });
          switched = await poll(async () => {
            const s = await readMaskState(page);
            return s && s.locId && s.locId !== "roam" ? s : null;
          }, (s) => Boolean(s), 60_000, 250);
          holdTries.push({ attempt, exitId: exit.id, actions: holdActions, loc: await readLocId(), waitOk: Boolean(switched) });
          if (!switched && attempt === 1) {
            const retry = await prepareCityLootStand(page, exit, {
              distance: Math.min(8, Math.max(1.5, exit.radius * 0.2)), requireMenu: true,
              menuPredicate: (m) => (m.options ?? []).some((o) => /离开/.test(o.text) && o.blocked == null),
            });
            if (!retry.ok) break;
            atExit = retry;
          }
        }
        afterSwitch = switched;
        summary.observed["RN-1127-0155"].exitHoldTries = holdTries;
        if (!afterSwitch) throw new Error( `data-precondition: 撤离后新场景未就绪（${holdTries.length} 次 E 长按 / 每次 60s；${JSON.stringify(holdTries)}）`);
        await page.waitForTimeout(500);
        afterSwitch = (await readMaskState(page).catch(() => null)) ?? afterSwitch;
        const groundAfterSwitch = await countGroundCargo(page, switchCargoId);
        summary.observed["RN-1127-0155"].afterSwitch = { locId: afterSwitch?.locId ?? null, cargo: afterSwitch?.cargo ?? null, ground: groundAfterSwitch };
        holdCargoId = afterSwitch?.cargo ? String(afterSwitch.cargo) : null;
        await shot("155-after-switch.png", "切图后持货状态");
        addStep(testInfo, "RN-0155 持货切图结果", afterSwitch?.locId && afterSwitch.locId !== "roam" && String(afterSwitch.cargo ?? "") === String(switchCargoId) && groundAfterSwitch === 0 ? "passed" : "failed",
          `loc=${afterSwitch?.locId ?? "-"} cargo=${afterSwitch?.cargo ?? "null"} expect=${switchCargoId} 地面复制=${groundAfterSwitch}`);
        // A7 已离开 origin 场景
        expect(String(afterSwitch?.locId ?? "")).not.toContain("roam"); // A7
        // A8 切图后仍手持同一件货物
        expect(String(afterSwitch?.cargo ?? ""), "切图后手上应仍持有同一件货物").toBe(String(switchCargoId)); // A8
        // A9 新场景无落地复制件
        expect(groundAfterSwitch, "切图后新场景不应出现复制落地货物").toBe(0); // A9
        summary.rows["RN-1127-0155"] = { status: "executed", cargoId: switchCargoId, fromLoc: "roam", toLoc: afterSwitch?.locId ?? null, cargoAfter: afterSwitch?.cargo ?? null, groundAfter: groundAfterSwitch };
        summary.rows["RN-1127-0154"] = { status: "executed", cargoId, weaponBefore: summary.observed["RN-1127-0154"].weaponBefore, weaponHolding: summary.observed["RN-1127-0154"].weaponHolding, weaponAfterDrop: summary.observed["RN-1127-0154"].weaponAfterDrop };
        saveResult(testInfo);
      });
    } finally {
      try {
        await dropIfHolding();
        if (godGuard) await restoreGodGuard(page, godGuard).catch(() => null);
        if (identityBefore) await restoreIdentity(page, identityBefore).catch(() => null);
        addStep(testInfo, "Z 收尾清理", "passed", `guard=${godGuard?.ok === true} identity=${identityBefore ?? "-"}`);
      } catch { /* cleanup best-effort */ }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }
  });
});
