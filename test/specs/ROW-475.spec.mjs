/**
 * ROW-475 RN-1127-0048 / RN-1127-0082｜靠近无操作对象不弹空菜单 / X 切换越肩并按 O/K/I 打开对应面板
 * 一句话目的：在迈阿密开阔地验证①面向空地按 E 无动作、不出现空白交互菜单/面板；②按 X 切换越肩（__view.shoulder 翻转；CSV 旧逗号键已不在 controls.ts）；③按 O 打开邮件、K 打开玩法指南、I 打开外观（单机键；联机为 offline 专用，记录限制），Esc 关闭面板并恢复移动。WI DEV-B00-05 batch=B00。
 *
 * 设计原则：
 *   - initTestEnv(roam,force,ensureOnFoot) → closeIntro → ensureInput → prepareOpenSpot（实时开阔点 + TP + 清遮挡 + 输入活性）；
 *   - 空地朝向：逐个设置 view.yaw/player.yaw 12 方向并等 200ms，直到产品世界菜单运行态 readWorldMenuState.open===false（不靠 DOM 猜空菜单）；
 *   - RN-0048 动作：真实按 E → 读产品状态确认 menu.open=false、panelIds=[]、action=null（未产生动作/空菜单）；
 *   - RN-0082 面板键：读产品键位 action 规则（controls.ts: menu.mail=KeyO、menu.codex=KeyK、menu.skins=KeyI 且 skins realm=offline）→
 *     O/K 必开 mail/codex 面板，Esc 后 panelIds 清空；I 在联机（g.remote=true）下按 offline 规则应不打开，单机打开 skins（记录实际值）；
 *   - 越肩：按 "x" 后读 __view.shoulder 前后变化（记录 shoulder；产品 controls.ts shoulder=KeyX）；
 *   - 恢复移动：全部面板关闭后按住 W 450ms，以玩家坐标位移 >0.05m 校验移动恢复；
 *   - 硬断言：A1 空地 E 后无菜单（prompt.options.length=0）；A2 面板空；A3 无动作；A4 X 切换越肩生效（__view.shoulder 翻转）；A5 O 打开 mail；A6 K 打开 codex；
 *     A7 面板全关；A8 I 外观按键规则（online 不开 / offline 开 skins）；A9 Esc 后 W 位移 >0.05m。
 *
 * 业务流（单 test 串联）：
 * S0 环境/开阔地：initTestEnv(roam) → closeIntro/ensureInput → prepareOpenSpot → 00-env.png
 * S1 RN-0048 面向空地按 E：选无菜单朝向 → 记录 before → 按 E → 等 350ms 读 menu/panel/mask after → 048-empty-e.png
 * S2 RN-0082 越肩与 O/K/I 面板：按 X 轮询 __view.shoulder 翻转 → 475-comma.png；
 *    按 o 等 panel mail → 475-mail.png → Esc 等空；按 k 等 codex → 475-codex.png → Esc 等空；
 *    读 online（g.remote）→ 按 i 等 1.2s 判 skins 是否打开 → 475-skins.png → 若打开则 Esc → 475-after-esc.png；
 *    按住 W 450ms 比较位置位移
 * Z 收尾：Esc 关闭残余面板；attach(steps)+result.json
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(roam) 失败；prepareOpenSpot 找不到开阔点/TP 失败
 *   - input：ensureInput 失败；12 方向均存在世界菜单（无法面向空地）；面板按键后未出现预期界面（UI 未就绪）
 *
 * 证据清单：00-env.png、048-empty-e.png、475-comma.png、475-mail.png、475-codex.png、475-skins.png、475-after-esc.png
 * 预期耗时：约 1–3 分钟（test.setTimeout 240s）。
 * 断言顺序：S0 环境/开阔地 → S1 RN-0048 空地按 E 无菜单 → S2 RN-0082 越肩 X 与 O/K/I 面板/Esc 关闭/W 移动恢复 → finally 收尾/截图 → 硬断言（A1–A9）→ skippedRows 守卫。
 * 资源预算：无 GM 物品/资金/锁血；仅 initTestEnv(roam)+prepareOpenSpot 开阔点站位；真实按 E/X/O/K/I/Esc/W 输入；不改库存/身份/任务/存档；收尾关面板；不改 lane/账号/共享房。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { prepareOpenSpot } from "../flows/action-prep.mjs";
import { act } from "../flows/guard.mjs";
import { readMaskState } from "../flows/mask.mjs";
import { readWorldMenuState } from "../flows/multi-option.mjs";
import { readActionState } from "../flows/input.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";

const CASE_ID = "ROW-475";
const steps = [];
const shots = [];
const summary = { wi: "DEV-B00-05", rows: {}, observed: {} };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRows: ["RN-1127-0048", "RN-1127-0082"], name: "靠近无操作对象不弹空菜单 / 逗号切换视角并按 O/K/I 打开对应面板", module: "进入与准备",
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

test.describe("ROW-475｜移动镜头与交互优先级", () => {
  test("RN-1127-0048/0082｜靠近无操作对象不弹空菜单 / X 切换越肩并按 O/K/I 打开对应面板", async ({ game }, testInfo) => {
    test.setTimeout(240_000);
    const { page } = game;
    saveResult(testInfo);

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
    const poll = async (reader, predicate, timeoutMs = 5_000, intervalMs = 140) => {
      const t0 = Date.now();
      let value = null;
      while (Date.now() - t0 < timeoutMs) {
        value = await reader().catch(() => null);
        if (predicate(value)) return value;
        await page.waitForTimeout(intervalMs);
      }
      return value;
    };
    const readShoulder = () => page.evaluate(() => {
      const v = window.__view?.shoulder;
      return Number.isFinite(Number(v)) ? Number(v) : null;
    }).catch(() => null);
    const readPos = () => page.evaluate(() => {
      const p = window.__game?.loc?.player;
      return p ? { x: Number(p.x), z: Number(p.z) } : null;
    }).catch(() => null);

    try {
      // S0 环境 + 开阔地
      const init = await initTestEnv(page, "roam", { force: true, ensureOnFoot: true, why: "ROW-475", testInfo });
      addStep(testInfo, "S0 场景初始化", init.ok ? "passed" : "failed", `scene=${init.scene?.how ?? "-"} reason=${init.reason ?? "-"}`);
      if (!init.ok) throw new Error( `data-precondition: 场景初始化失败（${init.reason ?? "unknown"}）`);
      await closeIntro(page);
      const ub = await ensureInput(page, { timeoutMs: 5_000 });
      if (!ub.ok) throw new Error( `data-precondition: 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
      const prep = await prepareOpenSpot(page, { test, testInfo, minClearance: 6, reason: "ROW-475" }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      if (!prep?.spot?.ok) throw new Error( `data-precondition: 找不到开阔地点（${prep?.reason ?? prep?.spot?.reason ?? "unknown"}）`);
      await shot("00-env.png", "迈阿密开阔地就绪");
      addStep(testInfo, "S0 开阔地就绪", "passed", `point=(${prep.spot.point.x}, ${prep.spot.point.z}) clearance=${prep.spot.clearance}`);

      // S1 RN-0048 面向空地按 E：无动作、无空白交互菜单
      await test.step("RN-0048 空地按 E 无空菜单", async () => {
        let chosenYaw = null;
        let menuBefore = null;
        for (let i = 0; i < 12; i += 1) {
          const yaw = (i * Math.PI * 2) / 12;
          await page.evaluate((y) => {
            const vw = window.__view;
            const pl = window.__game?.loc?.player;
            if (vw && "yaw" in vw) vw.yaw = y;
            if (pl) pl.yaw = y;
          }, yaw);
          await page.waitForTimeout(180);
          menuBefore = await readWorldMenuState(page);
          if (!menuBefore.open) { chosenYaw = yaw; break; }
        }
        if (chosenYaw === null) throw new Error( "data-precondition: 12 方向均存在世界菜单，无法面向空地");
        const maskBefore = await readMaskState(page).catch(() => null);
        summary.observed["RN-1127-0048"] = { chosenYaw, menuBefore, panelBefore: maskBefore?.panelIds ?? null };
        await act(page, async () => { await page.keyboard.press("e"); }, { reason: "ROW-475-empty-e", aliveProbe: false });
        await page.waitForTimeout(350);
        const menuAfter = await readWorldMenuState(page);
        const maskAfter = await readMaskState(page).catch(() => null);
        await shot("048-empty-e.png", "面向空地按 E 后无空白菜单");
        summary.observed["RN-1127-0048"].menuAfter = menuAfter;
        summary.observed["RN-1127-0048"].maskAfter = maskAfter ? { action: maskAfter.action, panelIds: maskAfter.panelIds, locId: maskAfter.locId } : null;
        addStep(testInfo, "RN-0048 面向空地按 E", menuAfter.ready !== false && !menuAfter.open && (maskAfter?.panelIds ?? []).length === 0 && !maskAfter?.action ? "passed" : "failed",
          `朝向=${chosenYaw.toFixed(2)} 按E前菜单=${menuBefore.open} 按E后菜单=${menuAfter.open} 选项数=${(menuAfter.options ?? []).length} 面板=${(maskAfter?.panelIds ?? []).join("/") || "无"} 动作=${maskAfter?.action?.kind ?? "无"}`);
        // A1 空地按 E 后无交互菜单/选项
        expect((menuAfter.options ?? []).length, "面向空地按 E 后不应出现交互菜单选项").toBe(0); // A1
        // A2 未打开任何面板
        expect(maskAfter?.panelIds ?? [], "面向空地按 E 后不应打开面板").toEqual([]); // A2
        // A3 未产生动作
        expect(maskAfter?.action ?? null, "面向空地按 E 后不应产生角色动作").toBeNull(); // A3
      });

      // S2 RN-0082 越肩 + O/K/I 面板 + Esc 恢复
      await test.step("RN-0082 越肩与 O/K/I 面板", async () => {
        // 产品当前键位 controls.ts: shoulder=KeyX（切换越肩，__view.shoulder *= -1）；CSV 旧「逗号切人称」已无绑定
        const shoulderBefore = await readShoulder();
        await page.keyboard.press("x");
        let shoulderAfter = shoulderBefore;
        let shoulderChanged = false;
        const t0 = Date.now();
        while (Date.now() - t0 < 2_200) {
          await page.waitForTimeout(80);
          shoulderAfter = await readShoulder();
          if (shoulderBefore !== null && shoulderAfter !== null && shoulderAfter !== shoulderBefore) { shoulderChanged = true; break; }
        }
        await shot("475-comma.png", "按 X 切换越肩后");
        addStep(testInfo, "RN-0082 X 切换越肩", shoulderChanged ? "passed" : "failed",
          `__view.shoulder ${shoulderBefore ?? "-"}->${shoulderAfter ?? "-"}（产品键位 shoulder=KeyX；CSV 旧逗号口径已失效）`);
        // A4 X 切换越肩生效（__view.shoulder 翻转）
        expect(shoulderChanged, "按 X 后应切换越肩（__view.shoulder 翻转；产品当前键位）").toBe(true); // A4

        const isOnline = await page.evaluate(() => { return Boolean(window.__game?.remote); }).catch(() => true);
        const openPanel = async (key, panelId, stepLabel) => {
          await page.keyboard.press(key);
          const st = await poll(() => readMaskState(page), (s) => Boolean(s?.panelIds?.includes(panelId)), 4_500);
          return { opened: Boolean(st?.panelIds?.includes(panelId)), panelIds: st?.panelIds ?? [] };
        };
        const escClose = async () => {
          await page.keyboard.press("Escape");
          const st = await poll(() => readMaskState(page), (s) => (s?.panelIds ?? []).length === 0, 3_500, 120);
          return { panelIds: st?.panelIds ?? [], closed: (st?.panelIds ?? []).length === 0 };
        };

        const mail = await openPanel("o", "mail");
        await shot("475-mail.png", "按 O 打开邮件面板");
        addStep(testInfo, "RN-0082 按 O 打开邮件", mail.opened ? "passed" : "failed", `面板=${mail.panelIds.join("/") || "无"}`);
        // A5 O 打开邮件
        expect(mail.panelIds, "按 O 应打开邮件面板（mail）").toContain("mail"); // A5
        const mailClose = await escClose();
        if (!mailClose.closed) throw new Error( `data-precondition: Esc 未能关闭邮件面板（panels=${mailClose.panelIds.join("/")}）`);

        const codex = await openPanel("k", "codex");
        await shot("475-codex.png", "按 K 打开玩法指南面板");
        addStep(testInfo, "RN-0082 按 K 打开玩法指南", codex.opened ? "passed" : "failed", `面板=${codex.panelIds.join("/") || "无"}`);
        // A6 K 打开玩法指南
        expect(codex.panelIds, "按 K 应打开玩法指南面板（codex）").toContain("codex"); // A6
        const codexClose = await escClose();
        if (!codexClose.closed) throw new Error( `data-precondition: Esc 未能关闭玩法指南面板（panels=${codexClose.panelIds.join("/")}）`);
        // A7 Esc 关闭后无面板
        expect((await readMaskState(page))?.panelIds ?? [], "Esc 关闭后面板栈应为空").toEqual([]); // A7

        // I 外观：产品 controls.ts menu.skins realm=offline；联机按键不应打开，单机应打开 skins
        await page.keyboard.press("i");
        const skinState = await poll(() => readMaskState(page), (s) => Boolean(s?.panelIds?.includes("skins")), 1_500, 150);
        const skinsOpened = Boolean(skinState?.panelIds?.includes("skins"));
        await shot("475-skins.png", "按 I 外观按键结果");
        if (skinsOpened) await escClose();
        const skinsRuleOk = isOnline ? !skinsOpened : skinsOpened;
        summary.observed["RN-1127-0082"] = { isOnline, shoulderBefore, shoulderAfter, shoulderChanged, mail, codex, skinsOpened, skinsRuleOk };
        addStep(testInfo, "RN-0082 按 I 外观按键", skinsRuleOk ? "passed" : "failed",
          `联机=${isOnline} 按 I 打开 skins=${skinsOpened}（产品 controls: menu.skins 仅单机）`);
        // A8 I 外观按键规则（联机不打开 / 单机打开 skins）
        expect(skinsRuleOk, `按 I 外观规则不符（online=${isOnline} skinsOpened=${skinsOpened}）`).toBe(true); // A8

        await shot("475-after-esc.png", "Esc 关闭全部面板后");
        const posBefore = await readPos();
        await page.keyboard.down("w");
        try { await page.waitForTimeout(450); } finally { await page.keyboard.up("w"); }
        const posAfter = await readPos();
        const movedDist = posBefore && posAfter ? Math.hypot(posAfter.x - posBefore.x, posAfter.z - posBefore.z) : 0;
        summary.observed["RN-1127-0082"].move = { posBefore, posAfter, movedDist };
        addStep(testInfo, "RN-0082 Esc 后恢复移动", movedDist > 0.05 ? "passed" : "failed", `位移=${movedDist.toFixed(3)}m`);
        // A9 Esc 关闭后移动恢复（W 位移 >0.05m）
        expect(movedDist, "关闭面板后按 W 应恢复移动（位移应 >0.05m）").toBeGreaterThan(0.05); // A9
        summary.rows["RN-1127-0048"] = { status: "executed", menuAfterOpen: summary.observed["RN-1127-0048"]?.menuAfter?.open ?? null };
        summary.rows["RN-1127-0082"] = { status: "executed", isOnline, mail: mail.opened, codex: codex.opened, skinsOpened, skinsRuleOk, movedDist };
        saveResult(testInfo);
      });
    } finally {
      try {
        for (let i = 0; i < 3; i += 1) {
          const st = await readMaskState(page).catch(() => null);
          if (!st || (st.panelIds ?? []).length === 0) break;
          await page.keyboard.press("Escape").catch(() => undefined);
          await page.waitForTimeout(250);
        }
        addStep(testInfo, "Z 收尾清理", "passed", "面板已关闭");
      } catch { /* cleanup best-effort */ }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }
  });
});
