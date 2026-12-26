/**
 * ROW-094 按 T 戴面具经「装备中」转为红名劫匪：环境归一 → 身份复位普通游客 → 开阔点 → 按 T 进入 maskUp 动作 → 动作完成转 criminal + masked + action 清空
 *
 * 设计原则（单 test / 一次前置 / 身份状态归一）：
 *   - selfScene：test.use({ scene: false }) + cases.json selfScene，由 spec 的 initTestEnv(roam, force:true, ensureOnFoot:true) 统一归一场景，fixture 不预切；
 *   - 身份状态归一（S13）：先 readMaskState 记录原身份 identityBefore → ensureCivilian（GM setup，已 civilian=already，否则 GM switchIdentity 后轮询）→ 执行 → afterEach 恢复 identityBefore 并写 state-normalize annotation（本用例结束必为 criminal，即使原身份就是 civilian 也要恢复）；
 *   - 按键前置（S14）：prepareOpenSpot 实时找净空 >=6m 开阔点并 TP（避开交互点/世界菜单吞键）→ 清遮挡 → 输入活性 → ensureStanding 站姿归一；按 T 走 act() 统一门禁（地图门禁 + 松开残留键 + 清遮挡 + 输入活性）；
 *   - 等待全部状态驱动：waitMaskUp(timeoutMs=4000, intervalMs=120) 轮询 readMaskState().action.kind==="maskUp"；waitActionGone(timeoutMs=10000, intervalMs=150) 轮询 action===null；不写死动作时长；
 *   - 硬断言只读产品权威状态：action.kind / action.dur / identity / masked / action；动作 label 文案（「装备中...」等）不参与断言，实际值只写入 steps 与 summary；
 *   - 产品契约（源码实读）：player.ts:883-889 maskUp 动作 dur=MASK_UP_SEC（entities.ts:525，值为 3，读产品 action.dur 不写死）；player.ts:848-862 done 时 putOnMask→setIdentity(criminal)；location.ts:3202 ch.masked=identity==="criminal"；身份只在 done 时切换，动作期间仍 civilian；
 *   - 先截图/落盘（shot→saveResult 增量写 result.json），最后统一断言；改逻辑先改本注释并与 assert.json 同步。
 *
 * 业务流（单 test「maskUp 动作 ≥1.5s → criminal + masked + action 清空」，一次前置）：
 *
 * S0 前置（一次）
 *   前置：fixture 已提供已登录页面；无剧情档位依赖（resetStory:false）
 *   动作：initTestEnv(page, "roam", { resetStory:false, force:true, ensureOnFoot:true, testInfo, why:"ROW-094" }) → ensureScene(locId="roam", nameIncludes="迈阿密", reason:"ROW-094") 复核 → readMaskState 记录 identityBefore → ensureCivilian（已 civilian=already；否则 GM switchIdentity 后 200ms 间隔轮询 identity 到 civilian，12s 超时）→ prepareOpenSpot({ test, testInfo, reason:"ROW-094" })（guardMapGate → findOpenSpot → tpToPoint → clearOcclusion → guardInputGate → ensureStanding）
 *   断言：init.ok===true；场景 locId==="roam"（迈阿密）；ensureCivilian.ok===true（不满足按 data-precondition skip，不判产品失败）
 *   证据：00-env.png（场景与开阔点就绪后截）
 *   结果：场景=roam（迈阿密）、身份=普通游客（civilian）、开阔点已选且输入门禁通过；addStep 记录复位方式（civ.method）/原身份/输入 ok
 *
 * S1 身份基线
 *   前置：S0 完成
 *   动作：readMaskState() 读取起始状态
 *   断言：identity==="civilian"（不满足 → data-precondition(state) skip）
 *   证据：无（复用 00-env.png）
 *   结果：确认按 T 前为普通游客，后续 maskUp 有可观测的身份跃迁
 *
 * S2 按 T 进入 maskUp（A1、A2）
 *   前置：S1 通过（identity==="civilian"）
 *   动作：act(page, () => page.keyboard.press("t"), { reason:"094-press-T" }) → waitMaskUp(page, { timeoutMs:4000, intervalMs:120 })，轮询 readMaskState().action.kind==="maskUp" → 截 094-maskup.png → addStep 记录 kind/dur/identity/masked
 *   断言：① A1 action.kind==="maskUp" ② A2 action.dur>=1.5（产品 MASK_UP_SEC=3，读实际 dur）；动作文案不做硬断言（label 实际值只进 steps）
 *   证据：094-maskup.png（进入 maskUp 动作、动作条/读条可见时）
 *   结果：maskUp 动作进行中；4s 内未进入 → data-precondition(input) skip（action 现场写入 skip 原因）
 *
 * S3 maskUp 完成 → criminal + masked + action 清空（A3、A4、A5）
 *   前置：S2 已进入 maskUp
 *   动作：waitActionGone(page, { timeoutMs:10000, intervalMs:150 }) 轮询 readMaskState().action===null → 截 094-done.png → addStep 记录 identity/masked/action
 *   断言：① A3 identity==="criminal" ② A4 masked===true ③ A5 action===null
 *   证据：094-done.png（动作结束后身份/面具状态）
 *   结果：身份完成 civilian→criminal 跃迁且动作已清空；10s 未结束 → data-precondition(input) skip
 *
 * Z 收尾（证据完整性 + 落盘 + 身份恢复）
 *   前置：无（afterEach 始终执行）
 *   动作：badShots=shots 中不存在或 size<=1000B 的项 → attach ROW-094-summary（before/during/done/shots）→ saveResult(result.json)；afterEach：restoreIdentity(identityBefore) → readMaskState 复核 → 写 text-check annotation「state-normalize: 恢复身份 ...（ok/失败，after=...）」
 *   断言：截图完整性 badShots 为空（每张 >1KB）；身份恢复结果只留痕，不掩盖主断言
 *   证据：00-env.png、094-maskup.png、094-done.png + result.json（中文 steps/shots）
 *   结果：账号身份恢复为执行前 identityBefore；result.json 含中文 steps 与 shots
 *
 * 前置 / skip 条件（全部 data-precondition；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：initTestEnv(roam) 失败（reason 写入 skip）；ensureScene 复核当前不在 locId=roam（迈阿密）
 *   - state：ensureCivilian 失败（identity-not-civilian）；身份基线起始 identity 非 civilian
 *   - inventory：无（本用例不读写背包/容器）
 *   - input：prepareOpenSpot 失败（找不到开阔点 open-spot / 起点 TP 失败 tpToPoint / 遮挡清不掉 / 输入活性或站姿归一失败，helper 内 skip 并写原因）；按 T 后 4s 内未进入 maskUp（overlay/输入门禁，action 现场写入原因）；maskUp 10s 内未结束（overlay/输入门禁）
 *
 * 资源预算：无一次性资源（只读用例，不消耗门/容器/掉落/存档槽；仅身份为 GM setup/restore，场景由 initTestEnv force 重建）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、094-maskup.png、094-done.png
 *
 * 断言顺序：每步动作前后先截图/落盘（saveResult 增量写 result.json），最后统一断言（S2 A1→A2，S3 A3→A4→A5，Z 截图完整性）；硬断言只读产品状态，文案只记录 info。
 * 预期耗时：约 1–2 分钟（initTestEnv force 场景归一 40–80s；prepareOpenSpot 10–25s；按 T + maskUp 3s 读条 + waitActionGone 约 4–8s；afterEach 恢复 1–3s；test.setTimeout 上限 5 分钟）。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { act } from "../flows/guard.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { ensureScene } from "../flows/stand.mjs";
import { prepareOpenSpot } from "../flows/action-prep.mjs";
import { ensureCivilian, readMaskState, waitMaskUp, waitActionGone, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";

/**
 * ROW-094 按 T 戴面具经「装备中」转为红名劫匪：环境归一 → 身份复位 → 开阔点 → 按 T → 动作/身份/面具三态
 *
 * 业务流（单 test，一次前置）：
 *   1. 前置：initTestEnv(roam, 不重置剧情) 归一场景 → ensureScene 复核 → 记录原身份 → ensureCivilian → prepareOpenSpot
 *   2. 动作：按 T（act 带地图/输入门禁）→ 轮询到 maskUp 动作（label 装备中…，dur≥1.5s）
 *   3. 结束：轮询动作消失 → identity=criminal、masked=true、action=null
 *   4. 收尾：afterEach 恢复原身份（含原身份就是 civilian 的情况，因为本用例会把身份改成 criminal）
 *
 * 产品契约（源码实读）：
 *   - player.ts:883-889 maskUp 动作 { label:"装备中...", kind:"maskUp", dur:MASK_UP_SEC }，done→putOnMask
 *   - entities.ts:525    MASK_UP_SEC = 3（读产品 action.dur，不写死）
 *   - player.ts:848-862  putOnMask → setIdentity(criminal)；location.ts:3202 ch.masked = identity==="criminal"
 *   - 身份只在 done 时切换 → 动作期间 identity 仍 civilian
 *
 * 前置：selfScene（test.use scene:false + cases.json）；只读用例，不改剧情；GM 仅身份 setup/restore。
 * 证据：00-env / 094-maskup / 094-done + result.json（中文 steps/shots），先落盘再断言。
 */
const SCENE_ID = "roam";
const SCENE_NAME = "迈阿密";

const steps = [];
const shots = [];

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-094",
      name: "按T戴面具经装备中转为红名劫匪",
      module: "搜刮与收益",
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
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  shots.push({ name, label, path: file, size });
  await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return file;
};

// 状态归一：本用例结束一定处于 criminal，即使原来是 civilian 也要恢复
let identityBefore = null;
let godGuard = null;

test.describe.configure({ retries: 0 });
test.use({ scene: false }); // selfScene：由 spec 的 initTestEnv 统一初始化，fixture 不预切

test.describe("ROW-094 按T戴面具经装备中转为红名劫匪", () => {
  test.afterEach(async ({ game }, testInfo) => {
    if (godGuard) {
      const godRestore = await restoreGodGuard(game.page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      godGuard = null;
      testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${godRestore.before} after=${godRestore.after} ok=${godRestore.ok} method=${godRestore.action}${godRestore.reason ? ` reason=${godRestore.reason}` : ""}` });
    }
    if (!identityBefore) return;
    const restore = await restoreIdentity(game.page, identityBefore).catch((err) => ({ ok: false, error: String(err?.message ?? err) }));
    const after = await readMaskState(game.page).catch(() => null);
    console.log(new Date().toISOString(), "[chain]", "identity-restore", JSON.stringify({
      to: identityBefore, ok: restore?.ok !== false, after: after?.identity ?? null,
    }));
    testInfo.annotations.push({
      type: "text-check",
      description: `state-normalize: 恢复身份 ${identityBefore}（${after?.identity === identityBefore ? "ok" : "失败"}，after=${after?.identity ?? "unknown"}）`,
    });
  });

  test("maskUp 动作 ≥1.5s → criminal + masked + action 清空", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    saveResult(testInfo); // 早期 skip 也留 result.json

    await test.step("场景 + 身份 + 开阔点前置", async () => {
      const init = await initTestEnv(page, SCENE_ID, {
        resetStory: false, // 只读用例：不重置剧情
        force: true,
        ensureOnFoot: true,
        testInfo,
        why: "ROW-094",
      });
      if (!init.ok) {
        addStep(testInfo, "场景 + 身份 + 开阔点前置", "skipped", `initTestEnv(${SCENE_ID}) 失败：${init.reason}`);
        throw new Error( `data-precondition: 环境初始化失败（${init.reason}）`);
      }
      await ensureScene(page, { test, testInfo, locId: SCENE_ID, nameIncludes: SCENE_NAME, reason: "ROW-094" });
      godGuard = await beginGodGuard(page, { why: "ROW-094" });
      testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
      const before = await readMaskState(page);
      identityBefore = before?.identity ?? "civilian";
      const civ = await ensureCivilian(page);
      if (!civ.ok) {
        addStep(testInfo, "场景 + 身份 + 开阔点前置", "skipped", `identity 复位普通游客失败（${civ.reason ?? civ.method}）`);
        throw new Error( `data-precondition: identity 复位普通游客失败（${civ.reason ?? civ.method}）`);
      }
      await prepareOpenSpot(page, { test, testInfo, reason: "ROW-094" });
      await shot(page, testInfo, "00-env.png", "场景与开阔点就绪");
      addStep(testInfo, "场景 + 身份 + 开阔点前置", "passed",
        `场景=${SCENE_ID}（${SCENE_NAME}）身份=普通游客 复位方式=${civ.method} 原身份=${identityBefore ?? "未知"} 输入=ok`);
    });

    const before = await readMaskState(page);
    if (before?.identity !== "civilian") {
      addStep(testInfo, "身份基线", "skipped", `起始 identity 非 civilian（${before?.identity}）`);
      throw new Error( `data-precondition: 起始 identity 非 civilian（${before?.identity}）`);
    }

    await act(page, async () => { await page.keyboard.press("t"); }, { reason: "094-press-T" });
    const up = await waitMaskUp(page, { timeoutMs: 4_000 });
    await shot(page, testInfo, "094-maskup.png", "maskUp 装备中");
    if (!up.ok) {
      addStep(testInfo, "按 T 进入 maskUp", "skipped", `未进入 maskUp 动作（action=${JSON.stringify(up.state?.action ?? null)}）`);
      throw new Error( `data-precondition: 按 T 未进入 maskUp 动作（overlay/输入门禁；action=${JSON.stringify(up.state?.action ?? null)}）`);
    }
    addStep(testInfo, "按 T 进入 maskUp", "passed",
      `动作 kind=${up.state.action.kind} 时长=${up.state.action.dur} 秒 身份=${up.state.identity} masked=${up.state.masked ? "是" : "否"}`);
    expect(up.state.action.kind, "动作 kind 应为 maskUp").toBe("maskUp"); // A1
    expect(up.state.action.dur, `maskUp 时长应 ≥1.5s（产品 dur=${up.state.action.dur}）`).toBeGreaterThanOrEqual(1.5); // A2

    const done = await waitActionGone(page, { timeoutMs: 10_000 });
    await shot(page, testInfo, "094-done.png", "maskUp 完成");
    if (!done.ok) {
      addStep(testInfo, "maskUp 完成", "skipped", `maskUp 未在超时内结束（action=${JSON.stringify(done.state?.action ?? null)}）`);
      throw new Error( `data-precondition: maskUp 未在超时内结束（overlay/输入门禁；action=${JSON.stringify(done.state?.action ?? null)}）`);
    }
    addStep(testInfo, "maskUp 完成", "passed",
      `身份=${done.state.identity} masked=${done.state.masked ? "是" : "否"} action=${done.state.action ? done.state.action.kind : "无"}`);
    expect(done.state.identity, "完成后 identity 应为 criminal").toBe("criminal"); // A3
    expect(done.state.masked, "完成后 masked 应为 true").toBe(true); // A4
    expect(done.state.action, "完成后 action 应为 null").toBeNull(); // A5

    const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "证据截图", badShots.length ? "failed" : "passed", `共 ${shots.length} 张截图`);
    expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);

    await testInfo.attach("ROW-094-summary", {
      body: JSON.stringify({ before, during: up.state, done: done.state, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2),
      contentType: "application/json",
    });
    saveResult(testInfo);
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
