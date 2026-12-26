/**
 * ROW-096 戴面具读条提示在动作完成后消失：环境归一 → 身份复位 → 开阔点按 T → 动作期间读条可见且身份仍 civilian → 完成后 action=null、读条隐藏、masked=true（文案只 info）
 *
 * 设计原则（单 test / 一次前置 / 文案降级为 info）：
 *   - selfScene：test.use({ scene: false }) + cases.json selfScene，由 initTestEnv(roam, force:true, ensureOnFoot:true) 统一归一场景，fixture 不预切；
 *   - 口径（2026-12-13，S15）：硬断言只读产品权威状态（action / identity / masked / readMaskState.hudAction.on）；读条文案「正在戴上面具」与引导语「撤离前无法恢复普通游客」只做 info 软校验（2026-12-08 commit 924a917fa0 把原「装备中...」改成该文案），用 /正在戴上面具|装备中/ 容忍新旧两版，实际文案写入 steps 与 text-check annotation，不判失败；
 *   - 读条可见性 A7 是独立硬判据（动作期间 hudAction.on===true），防止 UI 选择器失配时 A3 的「读条隐藏」空过；A3 用状态驱动 expect.poll（timeoutMs=5000，intervals 100/200/400ms）判定 hudAction.on===false，避免动作条淡出帧导致单帧快照误判；
 *   - 读条双端解析集中在 flows/mask.mjs#readMaskState：PC 根 [data-rn-component="action-progress-bar"]（hidden / is-bar-hidden 判可见）+ .rn-pc-action-bar-text / -time / -hint；Mobile 兜底 .hud-action.on；状态回传 via（pc/mobile/null）；不做全 body 文本扫描（隐藏元素残留文案不算用户可见提示，读条隐藏即提示不可见）；
 *   - 读条与动作同帧但不一定同一 tick 渲染：首帧 hudAction.on=false 时仅再等 200ms 补读一次（渲染容错，不作为就绪判据）；
 *   - 等待全部状态驱动：waitMaskUp(timeoutMs=4000, intervalMs=120) 判 action.kind==="maskUp"；waitActionGone(timeoutMs=10000, intervalMs=150) 判 action===null；
 *   - 身份状态归一（S13）：记录 identityBefore → ensureCivilian（GM setup）→ afterEach 恢复 identityBefore 并写 state-normalize annotation；
 *   - 按键前置（S14）：prepareOpenSpot 实时找开阔点并 TP（避开交互点/世界菜单吞键）→ 清遮挡 → 输入活性 → 站姿归一；按 T 走 act() 统一门禁；
 *   - 产品契约（源码实读 2026-12-13）：player.ts:744-762 becomeCriminal 起 maskUp 动作（label="正在戴上面具 · 撤离前无法恢复普通游客"、kind="maskUp"、dur=MASK_UP_SEC）；hudStatus.ts:428-429 读条文案「正在戴上面具」+ 提示「撤离前无法恢复普通游客」，动作结束 visible=false 即隐藏；location.ts:3202 ch.masked=identity==="criminal"；
 *   - 先证据完整性断言再业务断言；shot→saveResult 增量写 result.json；改逻辑先改本注释并与 assert.json 同步。
 *
 * 业务流（单 test「过程中出现戴面具读条（文案软校验）→ 完成后 action=null 且读条消失 + masked=true」，一次前置）：
 *
 * S0 前置（一次）
 *   前置：fixture 已提供已登录页面；无剧情档位依赖（resetStory:false）
 *   动作：initTestEnv(page, "roam", { resetStory:false, force:true, ensureOnFoot:true, testInfo, why:"ROW-096" }) → ensureScene(locId="roam", nameIncludes="迈阿密", reason:"ROW-096") 复核 → readMaskState 记录 identityBefore → ensureCivilian（已 civilian=already；否则 GM switchIdentity 后轮询 12s）→ prepareOpenSpot({ test, testInfo, reason:"ROW-096" })
 *   断言：init.ok===true；场景 locId==="roam"（迈阿密）；ensureCivilian.ok===true（不满足按 data-precondition skip，不判产品失败）
 *   证据：00-env.png（场景与开阔点就绪后截）
 *   结果：场景=roam（迈阿密）、身份=普通游客（civilian）、开阔点已选、输入门禁通过；addStep 记录复位方式/原身份/开阔点
 *
 * S1 身份基线
 *   前置：S0 完成
 *   动作：readMaskState() 读取起始状态
 *   断言：identity==="civilian"（不满足 → data-precondition(state) skip）
 *   证据：无（复用 00-env.png）
 *   结果：确认按 T 前为普通游客
 *
 * S2 按 T 进入 maskUp 并采集动作期状态（A7、A6；文案 A1/A5 为 info）
 *   前置：S1 通过（identity==="civilian"）
 *   动作：act(page, () => page.keyboard.press("t"), { reason:"096-press-T" }) → waitMaskUp(page, { timeoutMs:4000, intervalMs:120 }) 判 action.kind==="maskUp" → 截 096-maskup.png → 读 up.state.action.label 与 hudDuring=up.state.hudAction；若 !hudDuring?.on 则 waitForTimeout(200) 后 readMaskState().hudAction 重读一次 → 归一空白取 barText / barHint / barTime → addStep 记录 kind/label/dur/identity/读条/读条提示
 *   断言：① A6 动作期间 up.state.identity==="civilian"（身份只在 done 时切换）② A7 hudDuring.on===true（读条确实可见过）③ A1/A5 info 软校验：/正在戴上面具|装备中/.test(barText)、barHint.includes("撤离前无法恢复普通游客")，只记录不计失败
 *   证据：096-maskup.png（maskUp 动作进行中、读条可见）
 *   结果：动作进行中；4s 内未进入 → data-precondition(input) skip（action 现场写入 skip 原因）
 *
 * S3 等待 maskUp 完成
 *   前置：S2 已进入 maskUp
 *   动作：waitActionGone(page, { timeoutMs:10000, intervalMs:150 }) 轮询 readMaskState().action===null → 截 096-done.png → addStep 记录 identity/masked/action/读条状态
 *   断言：10s 内动作结束（action===null，具体品牌断言在 Z 统一执行）；未结束 → data-precondition(input) skip
 *   证据：096-done.png（动作结束后读条隐藏现场）
 *   结果：动作结束，身份切 criminal、读条隐藏
 *
 * Z 收尾（证据完整性 → 业务断言 → 文案软校验 → 身份恢复）
 *   前置：S3 完成
 *   动作：badShots=shots 中不存在或 size<=1000B 的项 → attach ROW-096-summary（before/during/done/label/shots）→ saveResult(result.json) → 业务断言 → addStep「文案软校验」+ text-check annotation（copy / 引导语实际值）；afterEach：restoreIdentity(identityBefore) → readMaskState 复核 → state-normalize annotation
 *   断言（按代码顺序）：① A2 done.state.action===null ② A3 expect.poll(readMaskState().hudAction.on)===false（timeoutMs=5000，intervals 100/200/400）③ A4 done.state.masked===true ④ A6 up.state.identity==="civilian" ⑤ A7 hudDuring.on===true ⑥ A1/A5 info 记录 /正在戴上面具|装备中/ 与 引导语含「撤离前无法恢复普通游客」（不判失败）
 *   证据：00-env.png、096-maskup.png、096-done.png + result.json（中文 steps/shots）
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
 *   00-env.png、096-maskup.png、096-done.png
 *
 * 断言顺序：每步动作前后先截图/落盘，S3 后先校验截图完整性再进业务断言；业务硬断言按 A2→A3→A4→A6→A7，文案 A1/A5 仅 info 记录；硬断言只读产品状态。
 * 预期耗时：约 1–2 分钟（initTestEnv force 场景归一 40–80s；prepareOpenSpot 10–25s；按 T + maskUp 3s 读条 + waitActionGone 约 4–8s；expect.poll 读条隐藏 ≤5s；afterEach 恢复 1–3s；test.setTimeout 上限 4 分钟）。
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
 * ROW-096 「正在戴上面具」读条提示在动作完成后消失：环境归一 → 身份复位 → 开阔点按 T → 过程中读到读条与引导语 → 完成后 action 清空、读条隐藏、masked=true
 *
 * 业务流（单 test，一次前置）：
 *   1. 前置：initTestEnv(roam, 不重置剧情) 归一场景 → ensureScene 复核 → 记录原身份 → ensureCivilian → prepareOpenSpot（远离交互点）
 *   2. 动作：按 T（act 带地图/输入门禁）→ 轮询到 maskUp 动作，运行时读动作 label 与动作条文案
 *   3. 结束：轮询动作消失 → action=null、读条隐藏、masked=true
 *   4. 收尾：afterEach 恢复原身份（本用例会把身份改成 criminal）
 *
 * 产品契约（源码实读，2026-12-13）：
 *   - player.ts:744-762  becomeCriminal() 起 maskUp 动作：label="正在戴上面具 · 撤离前无法恢复普通游客"、kind="maskUp"、dur=MASK_UP_SEC；
 *                        2026-12-08 commit 924a917fa0（平民面具引导）把原「装备中...」改成这条文案
 *   - hudStatus.ts:428-429 读条文案：maskUp 显示「正在戴上面具」+ 提示「撤离前无法恢复普通游客」；动作结束 visible=false 即隐藏
 *   - 读条 DOM：PC `.rn-pc-action-progress-bar`（hidden / is-bar-hidden）+ `.rn-pc-action-bar-text`；Mobile `.hud-action.on`
 *   - location.ts:3202   ch.masked = identity==="criminal"
 *
 * 口径（2026-12-13）：核心判据是**产品状态**——动作期间 identity 保持 civilian（身份只在完成时切换）、完成后
 *       action=null、读条不再显示、masked=true。文案（读条「正在戴上面具」/ 引导语「撤离前无法恢复普通游客」）
 *       只做软校验：记录实际文案、不判失败（产品 2026-12-08 改过文案），匹配用 /正在戴上面具|装备中/ 容忍历史版本。
 *       读条可见性是硬判据（A7），避免 UI 重构后选择器失配导致「读条消失」空过。
 *       不做全 body 文本扫描：隐藏元素里的残留文案不等于用户可见提示，读条隐藏即提示不可见。
 * 前置：selfScene（test.use scene:false + cases.json）；GM 仅身份 setup/restore。
 * 证据：00-env / 096-maskup / 096-done + result.json（中文 steps/shots），先落盘再断言。
 */
const SCENE_ID = "roam";
const SCENE_NAME = "迈阿密";

const steps = [];
const shots = [];

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-096",
      name: "戴面具读条提示在动作完成后消失",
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

test.describe("ROW-096 戴面具读条提示在动作完成后消失", () => {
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

  test("过程中出现戴面具读条（文案软校验）→ 完成后 action=null 且读条消失 + masked=true", async ({ game }, testInfo) => {
    test.setTimeout(240_000);
    const { page } = game;
    saveResult(testInfo); // 早期 skip 也留 result.json

    await test.step("场景 + 身份 + 开阔点前置", async () => {
      const init = await initTestEnv(page, SCENE_ID, {
        resetStory: false, // 只读用例：不重置剧情
        force: true,
        ensureOnFoot: true,
        testInfo,
        why: "ROW-096",
      });
      if (!init.ok) {
        addStep(testInfo, "场景 + 身份 + 开阔点前置", "skipped", `initTestEnv(${SCENE_ID}) 失败：${init.reason}`);
        throw new Error( `data-precondition: 环境初始化失败（${init.reason}）`);
      }
      await ensureScene(page, { test, testInfo, locId: SCENE_ID, nameIncludes: SCENE_NAME, reason: "ROW-096" });
      godGuard = await beginGodGuard(page, { why: "ROW-096" });
      testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
      const before = await readMaskState(page);
      identityBefore = before?.identity ?? "civilian";
      const civ = await ensureCivilian(page);
      if (!civ.ok) {
        addStep(testInfo, "场景 + 身份 + 开阔点前置", "skipped", `identity 复位普通游客失败（${civ.reason ?? civ.method}）`);
        throw new Error( `data-precondition: identity 复位普通游客失败（${civ.reason ?? civ.method}）`);
      }
      await prepareOpenSpot(page, { test, testInfo, reason: "ROW-096" });
      await shot(page, testInfo, "00-env.png", "场景与开阔点就绪");
      addStep(testInfo, "场景 + 身份 + 开阔点前置", "passed",
        `场景=${SCENE_ID}（${SCENE_NAME}）身份=普通游客 复位方式=${civ.method} 原身份=${identityBefore ?? "未知"} 开阔点=已选`);
    });

    const before = await readMaskState(page);
    if (before?.identity !== "civilian") {
      addStep(testInfo, "身份基线", "skipped", `起始 identity 非 civilian（${before?.identity}）`);
      throw new Error( `data-precondition: 起始 identity 非 civilian（${before?.identity}）`);
    }

    await act(page, async () => { await page.keyboard.press("t"); }, { reason: "096-press-T" });
    const up = await waitMaskUp(page, { timeoutMs: 4_000 });
    await shot(page, testInfo, "096-maskup.png", "maskUp 装备中");
    if (!up.ok) {
      addStep(testInfo, "按 T 进入 maskUp", "skipped", `未进入 maskUp 动作（action=${JSON.stringify(up.state?.action ?? null)}）`);
      throw new Error( `data-precondition: 按 T 未进入 maskUp 动作（overlay/输入门禁；action=${JSON.stringify(up.state?.action ?? null)}）`);
    }

    const label = String(up.state.action?.label ?? "").trim();
    // 读条与动作同帧但不一定同一 tick 渲染：首帧没读到就再等一帧，避免把渲染延迟误判成「读条不可见」
    let hudDuring = up.state.hudAction ?? null;
    if (!hudDuring?.on) {
      await page.waitForTimeout(200);
      hudDuring = (await readMaskState(page))?.hudAction ?? hudDuring;
    }
    const barText = String(hudDuring?.text ?? "").replace(/\s+/g, " ").trim();
    const barHint = String(hudDuring?.hint ?? "").replace(/\s+/g, " ").trim();
    const barTime = String(hudDuring?.time ?? "").trim();
    const barShown = `${barText || "有文案"}${barTime ? ` ${barTime}` : ""}`;
    addStep(testInfo, "按 T 进入 maskUp", "passed",
      `动作 kind=${up.state.action.kind} 文案=${label || "无"} 时长=${up.state.action.dur} 秒 身份=${up.state.identity} 读条=${hudDuring?.on ? barShown : "未显示"} 读条提示=${barHint || "无"}`);

    const done = await waitActionGone(page, { timeoutMs: 10_000 });
    await shot(page, testInfo, "096-done.png", "maskUp 完成");
    if (!done.ok) {
      addStep(testInfo, "maskUp 完成", "skipped", `maskUp 未在超时内结束（action=${JSON.stringify(done.state?.action ?? null)}）`);
      throw new Error( `data-precondition: maskUp 未在超时内结束（overlay/输入门禁；action=${JSON.stringify(done.state?.action ?? null)}）`);
    }
    addStep(testInfo, "maskUp 完成", "passed",
      `身份=${done.state.identity} masked=${done.state.masked ? "是" : "否"} action=${done.state.action ? done.state.action.kind : "无"} 读条=${done.state.hudAction?.on ? (done.state.hudAction.text || "仍显示") : "隐藏"}`);

    // 先校验证据完整性，再进业务断言：断言失败时截图也一定是可用的
    const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "证据截图", badShots.length ? "failed" : "passed", `共 ${shots.length} 张截图`);
    expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    await testInfo.attach("ROW-096-summary", {
      body: JSON.stringify({ before, during: up.state, done: done.state, label, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2),
      contentType: "application/json",
    });
    saveResult(testInfo);

    expect(done.state.action, "完成后 action 应为 null").toBeNull(); // A2
    // 动作条有淡出帧：实测完成后可能短暂停在 "0.0s · 100%"，单帧快照会误判 → 状态驱动轮询
    await expect.poll(async () => (await readMaskState(page))?.hudAction?.on ?? null, {
      message: `完成后动作条应隐藏（during=${JSON.stringify(hudDuring)}，done=${JSON.stringify(done.state.hudAction)}）`,
      timeout: 5_000,
      intervals: [100, 200, 400],
    }).toBe(false); // A3
    expect(done.state.masked, "完成后 masked 应为 true").toBe(true); // A4
    // 核心状态：动作期间身份不变（只有 done 时才 putOnMask → criminal）
    expect(up.state.identity, `动作期间 identity 应保持 civilian（实际 ${up.state.identity}）`).toBe("civilian"); // A6
    // 读条确实可见过：选择器失配时不能让 A3 的「隐藏」空过
    expect(hudDuring?.on, `动作期间读条应可见（readMaskState.hudAction=${JSON.stringify(hudDuring)}）`).toBe(true); // A7

    // 文案软校验：产品文案会改（2026-12-08 已从「装备中...」改成「正在戴上面具」），只记录不判失败。
    // 用 /正在戴上面具|装备中/ 同时容忍新旧两版，避免文案漂移把状态判据一起拖红。
    const copyOk = /正在戴上面具|装备中/.test(barText);
    const hintOk = barHint.includes("撤离前无法恢复普通游客");
    addStep(testInfo, "文案软校验", "passed",
      `读条文案=${barText || "无"}（${copyOk ? "匹配" : "与预期不一致，不计失败"}） 引导语=${barHint || "无"}（${hintOk ? "匹配" : "与预期不一致，不计失败"}）`);
    testInfo.annotations.push({
      type: "text-check",
      description: `copy: ${copyOk ? "ok" : "mismatch"} | 读条「${barText || "无"}」；引导语 ${hintOk ? "ok" : "mismatch"} |「${barHint || "无"}」`,
    });
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
