/**
 * ROW-478 RN-1127-0102｜离城再进后身份按规则结算
 * 一句话目的：验证红名劫匪从城市撤离回火烈鸟礁、再次进城后的身份结算结果（记录实际 criminal/civilian），不推断未明示的结算规则。WI DEV-B00-08 batch=B00。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 串联：initTestEnv(roam, force, ensureOnFoot) → beginGodGuard 锁血（本用例不校验 HP，finally restoreGodGuard）→ ensureCriminal（真实 T 优先，失败 GM 兜底）→ enterScene(motel) 离城 → enterScene(roam) 再进城 → Tab 查看身份；
 *   - 状态判据只读产品运行时（readMaskState：locId/identity/masked/panelIds），DOM 只辅助读取页面可见身份文案与截图证据；
 *   - 硬断言：A1 戴面具后 identity==="criminal"；A2 离城后 locId==="motel"；A3 再进城后 locId==="roam"；A4 再进城后 identity ∈ {criminal,civilian}（记录实际值，不强制某一具体身份）；
 *   - 收尾恢复执行前身份（restoreIdentity），并写 result.json / steps 附件与关键截图。
 *
 * 业务流（单 test，一次前置）：
 *
 * S0 进城环境与身份前提
 *   前置：test.use({ scene:false })；fixture 不预切场景；账号在州服内
 *   动作：initTestEnv(page,"roam",{force:true,ensureOnFoot:true})；closeIntro；ensureInput；记录 identityBefore；ensureCriminal（真实 T → maskUp → criminal，失败 GM 兜底）；读 readMaskState；截 00-city-criminal.png
 *   断言：identity==="criminal"（A1）
 *
 * S1 从城市撤离回火烈鸟礁
 *   动作：enterScene(page,"motel",{force:true})（产品 leaveScene + travel.go）；轮询 readMaskState 读 locId；截 01-after-leave.png
 *   断言：locId==="motel"（A2）
 *
 * S2 再次进城
 *   动作：enterScene(page,"roam",{force:true})；轮询 readMaskState 读 locId；截 02-reentered.png
 *   断言：locId==="roam"（A3）
 *
 * S3 按 Tab 查看并记录身份
 *   动作：按 Tab；等 panelIds 非空；读 readMaskState().identity 与页面可见身份文案；截 03-tab-identity.png；按 Tab 关包
 *   断言：identity 匹配 /^(criminal|civilian)$/（A4，软记录实际结果）
 *
 * Z 收尾
 *   动作：如身份与执行前不同，restoreIdentity(identityBefore)；截 04-restored.png；attach(steps) + result.json
 *
 * 前置 / skip 条件（全部 data-precondition；整链 skip）：
 *   - scene：initTestEnv(roam) / enterScene(motel|roam) 失败（场景或导航不可用）
 *   - input：ensureInput 失败（overlay/loading/焦点）
 *   - state：ensureCriminal 失败（红名身份无法建立）
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-city-criminal.png、01-after-leave.png、02-reentered.png、03-tab-identity.png、04-restored.png
 *
 * 预期耗时：约 2–4 分钟（两次场景切换 + 身份动作；test.setTimeout 360s）。
 * 断言顺序：S0 进城/红名前提（A1 identity=criminal）→ S1 离城 motel（A2）→ S2 再进城 roam（A3）→ S3 Tab 记录身份（A4 identity∈{criminal,civilian} 记录实际值）→ finally 恢复身份/锁血/关面板 → skippedRows 守卫。
 * 资源预算：beginGodGuard 锁血（本用例不校验 HP，finally restoreGodGuard）+ ensureCriminal（真实 T 优先，失败 GM 兜底；收尾 restoreIdentity）；无 GM 物品/资金；两次真实跨图（roam→motel→roam）为产品状态；不改 lane/账号/共享房。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { enterScene } from "../flows/scene.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { readMaskState, ensureCriminal, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";

const CASE_ID = "ROW-478";
const CASE_ROW = "RN-1127-0102";
const steps = [];
const shots = [];
const summary = { wi: "DEV-B00-08", rows: {}, observed: {} };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: CASE_ROW, name: "离城再进后身份按规则结算", module: "搜刮与收益",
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

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-478｜游客到红名劫匪身份切换", () => {
  test("RN-1127-0102｜离城再进后身份按规则结算", async ({ game }, testInfo) => {
    test.setTimeout(360_000);
    const { page } = game;
    saveResult(testInfo);
    let identityBefore = null;
    let godGuard = null;
    let leaveState = null;
    let reenterState = null;
    let tabState = null;
    let afterIdentity = null;

    const shot = async (name, label) => {
      const file = testInfo.outputPath(name);
      let size = 0;
      for (let i = 0; i < 2; i += 1) {
        await page.screenshot({ path: file }).catch(() => undefined);
        try { size = fs.statSync(file).size; } catch { size = 0; }
        if (size > 1_000) break;
        await page.waitForTimeout(300);
      }
      shots.push({ name, label, path: file, size });
      if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
      saveResult(testInfo);
      return size;
    };
    const waitMask = async (predicate, timeoutMs = 8_000) => {
      const t0 = Date.now();
      let st = null;
      while (Date.now() - t0 < timeoutMs) {
        st = await readMaskState(page).catch(() => null);
        if (st && predicate(st)) return st;
        await page.waitForTimeout(300);
      }
      return st;
    };
    const readVisibleIdentityText = () => page.evaluate(() => {
      const body = (document.body.innerText || "").replace(/\s+/g, " ");
      const hit = body.match(/普通游客|特区市民|红名劫匪|海湾巡警/);
      const panels = [...document.querySelectorAll("#ui .panel[data-panel]")]
        .filter((e) => e.offsetParent !== null)
        .map((e) => (e.innerText || "").replace(/\s+/g, " ").slice(0, 120));
      return { visible: hit ? hit[0] : null, panels };
    }).catch(() => ({ visible: null, panels: [] }));

    try {
      await test.step("进城环境与红名身份前提", async () => {
        const init = await initTestEnv(page, "roam", { force: true, ensureOnFoot: true, why: `ROW-478-enter-city`, testInfo });
        addStep(testInfo, "S0 进城环境初始化", init.ok ? "passed" : "failed",
          `scene=${init.scene?.how ?? "-"} ok=${init.ok} reason=${init.reason ?? "-"}`);
        if (!init.ok) throw new Error( `data-precondition: 进城环境初始化失败（${init.reason ?? "unknown"}）`);
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) throw new Error( `data-precondition: 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
        const beforeScene = await waitMask((s) => s.locId === "roam", 5_000);
        identityBefore = beforeScene?.identity ?? "civilian";
        summary.observed.identityBefore = identityBefore;
        // 红名/城区停留统一锁血守卫（本用例不校验 HP），finally 按基线恢复。
        godGuard = await beginGodGuard(page, { why: CASE_ID }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        const crim = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        const crimState = await waitMask((s) => s.identity === "criminal", 6_000);
        summary.observed.crim = { ok: crim?.ok === true, method: crim?.method ?? null, state: crimState ? { locId: crimState.locId, identity: crimState.identity, masked: crimState.masked } : null };
        addStep(testInfo, "S0 戴面具成为红名劫匪", crim?.ok ? "passed" : "failed",
          `loc=${crimState?.locId ?? "-"} identity=${crimState?.identity ?? "-"} masked=${crimState?.masked ?? "-"} via=${crim?.method ?? crim?.reason ?? "-"}`);
        await shot("00-city-criminal.png", "进城内戴面具后");
        if (!crim?.ok) throw new Error( `data-precondition: 红名身份建立失败（${crim?.reason ?? crim?.method ?? "unknown"}）`);
        expect(crimState?.identity, "戴面具后身份应为 criminal").toBe("criminal"); // A1
      });

      await test.step("从城市撤离回火烈鸟礁", async () => {
        const leave = await enterScene(page, "motel", { force: true, why: "ROW-478-leave-city", testInfo });
        leaveState = await waitMask((s) => s.locId === "motel", 8_000);
        summary.observed.afterLeave = leaveState ? { locId: leaveState.locId, identity: leaveState.identity, masked: leaveState.masked } : null;
        addStep(testInfo, "S1 撤离回火烈鸟礁", leave.ok && leaveState?.locId === "motel" ? "passed" : "failed",
          `travel=${leave.how ?? "-"} loc=${leaveState?.locId ?? "-"} identity=${leaveState?.identity ?? "-"} reason=${leave.reason ?? "-"}`);
        await shot("01-after-leave.png", "撤离后回到火烈鸟礁");
        expect(leaveState?.locId, "离城后应回到火烈鸟礁（motel）").toBe("motel"); // A2
      });

      await test.step("再次前往卢蒂湾进城", async () => {
        const enter = await enterScene(page, "roam", { force: true, why: "ROW-478-reenter-city", testInfo });
        reenterState = await waitMask((s) => s.locId === "roam", 8_000);
        summary.observed.afterReenter = reenterState ? { locId: reenterState.locId, identity: reenterState.identity, masked: reenterState.masked } : null;
        addStep(testInfo, "S2 再次进城", enter.ok && reenterState?.locId === "roam" ? "passed" : "failed",
          `travel=${enter.how ?? "-"} loc=${reenterState?.locId ?? "-"} identity=${reenterState?.identity ?? "-"} reason=${enter.reason ?? "-"}`);
        await shot("02-reentered.png", "再次进城后");
        expect(reenterState?.locId, "再次进城后应位于城区（roam）").toBe("roam"); // A3
      });

      await test.step("按 Tab 查看并记录身份", async () => {
        await page.keyboard.press("Tab");
        tabState = await waitMask((s) => Array.isArray(s.panelIds) && s.panelIds.length > 0, 6_000);
        afterIdentity = tabState?.identity ?? reenterState?.identity ?? null;
        const visible = await readVisibleIdentityText();
        summary.observed.tabIdentity = { identity: afterIdentity, visibleText: visible.visible, panels: visible.panels };
        await shot("03-tab-identity.png", "Tab 查看身份");
        addStep(testInfo, "S3 Tab 查看身份", afterIdentity ? "passed" : "failed",
          `identity=${afterIdentity ?? "-"} masked=${tabState?.masked ?? "-"} ui=${visible.visible ?? "-"} panels=${(tabState?.panelIds ?? []).join("|") || "-"}`);
        if (Array.isArray(tabState?.panelIds) && tabState.panelIds.length > 0) {
          await page.keyboard.press("Tab").catch(() => undefined);
          await page.waitForTimeout(400);
        }
        summary.rows[CASE_ROW] = { status: "executed", expected: "criminal 或 civilian", actual: afterIdentity };
        saveResult(testInfo);
        expect(String(afterIdentity ?? ""), `再进城后身份应按规则结算为 criminal 或 civilian（实际 ${afterIdentity}）`).toMatch(/^(criminal|civilian)$/); // A4
      });
    } finally {
      try {
        if (godGuard) {
          const gr = await restoreGodGuard(page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          godGuard = null;
          addStep(testInfo, "Z 收尾恢复锁血守卫", gr?.ok !== false ? "passed" : "failed", `after=${gr?.after ?? "unknown"} method=${gr?.method ?? "-"}`);
        }
        if (identityBefore) {
          const cur = await readMaskState(page).catch(() => null);
          if (cur?.identity && cur.identity !== identityBefore) {
            const restored = await restoreIdentity(page, identityBefore).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
            addStep(testInfo, "Z 收尾恢复身份", restored?.ok !== false ? "passed" : "failed",
              `to=${identityBefore} after=${restored?.identity ?? "unknown"} method=${restored?.method ?? "-"}`);
          } else {
            addStep(testInfo, "Z 收尾恢复身份", "passed", `to=${identityBefore} already`);
          }
          await shot("04-restored.png", "收尾状态");
        }
      } catch { /* cleanup best-effort */ }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }
  });
});
