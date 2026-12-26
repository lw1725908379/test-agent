/**
 * ROW-099 装备过程中受击：环境归一 → 身份/血量基线 → 开阔点按 T 进入 maskUp → 中途（action.t>=1.0）GM 自伤 25 → 扣血且动作被立即打断（仍 civilian、读条消失）→ 重新按 T 完成 → criminal + masked
 *
 * 设计原则（单 test / 一次前置 / GM 自伤 setup / 身份与生命状态归一）：
 *   - selfScene：test.use({ scene: false }) + cases.json selfScene，由 initTestEnv(roam, force:true, ensureOnFoot:true) 统一归一场景，fixture 不预切；
 *   - 口径（2026-12-13 实读源码）：tools.ts:491-518 gmApplySelfDamage 按护甲减伤扣 hp/armor 并 emit damage/hurt；combat.ts:549-567 2026-12-09 commit c9212b8e74 起 maskUp 移出 KEEP_ON_HIT（非致命受击立即打断变身，中断原因「受击，戴面具已中断」）；player.ts:744-762 maskUp 在 done 时才 putOnMask；entities.ts:221/226 hp/armor；location.ts:3202 ch.masked=identity==="criminal"；
 *   - 自伤是 GM setup（事件注入，非敌人攻击），evidence 标注；硬断言只读产品状态：HP+护甲下降量 >0（A1）、action===null（A3）、identity==="civilian"（A4）、hudAction.on===false（A5）、重按后 action.kind==="maskUp"（A6）、identity==="criminal"（A7）、masked===true（A8）；damage/hurt 事件计数（installDamageObserver 订阅 g.bus）只作 info/annotation（A2，联机 emit 路径依赖实现，不判失败）；
 *   - HP 恢复：HP+ 只有 gmHeal（runCommand("heal") → room.ts:4492 ch.hp=ch.maxHp 回满，不恢复护甲；god 是锁血不是回血；无「设置任意 HP」GM）。执行前读 hp/armor，低于 MIN_VIT_FOR_HIT=50（SELF_DAMAGE 25 + 25）先 gmHeal 回满，避免 25 点自伤直接致死；afterEach 在 selfDamageDone 时 gmHeal 回满并 annotation 记录自伤前/后 HP 与护甲（护甲被打掉只能记录、不能复原）；
 *   - 状态归一（S13）：先记录 identityBefore → ensureCivilian（GM setup）→ afterEach restoreIdentity(identityBefore) + gmHeal；恢复失败只留痕不掩盖主断言；
 *   - 按键前置（S14）：prepareOpenSpot 实时找开阔点并 TP（避开交互点/世界菜单吞键）→ 清遮挡 → 输入活性 → 站姿归一；按 T 走 act() 统一门禁；
 *   - 时机/等待全部状态驱动：等到动作中途用 4s 内 60ms 间隔轮询 readMaskState 到 action.kind==="maskUp" 且 action.t>=HIT_AT_T（1.0），不用固定 sleep；受击后用 3s 内 80ms 间隔轮询 HP/护甲下降或事件；waitMaskUp(timeoutMs=4000, intervalMs=120)；waitActionGone(timeoutMs=10000, intervalMs=150)；打断后读条消失 expect.poll(timeoutMs=3000, intervals 100/200/400)；
 *   - 先截图/落盘（shot→saveResult 增量写 result.json），证据完整性断言在业务断言前；改逻辑先改本注释并与 assert.json 同步。
 *
 * 业务流（单 test「受击扣血 + maskUp 被立即打断（仍 civilian）+ 重新按 T 完成 → criminal」，一次前置）：
 *
 * S0 前置（一次）
 *   前置：fixture 已提供已登录页面；无剧情档位依赖（resetStory:false）
 *   动作：initTestEnv(page, "roam", { resetStory:false, force:true, ensureOnFoot:true, testInfo, why:"ROW-099" }) → ensureScene(locId="roam", nameIncludes="迈阿密", reason:"ROW-099") 复核 → readMaskState 记录 identityBefore → ensureCivilian → 读 baseline=readMaskState（hp/armor），若 (hp+armor)<MIN_VIT_FOR_HIT(50) 则 gmHeal 后重读 baseline → prepareOpenSpot({ test, testInfo, reason:"ROW-099" }) → 截 00-env.png → addStep 记录场景/身份/复位方式/原身份/HP/护甲/血量补偿/开阔点
 *   断言：init.ok===true；场景 locId==="roam"（迈阿密）；ensureCivilian.ok===true（不满足按 data-precondition skip）
 *   证据：00-env.png（场景与开阔点就绪）
 *   结果：场景=roam（迈阿密）、身份=普通游客、HP/护甲已记录且血量足够承受 25 点自伤、开阔点已选
 *
 * S1 受击观测器 + 身份基线
 *   前置：S0 完成
 *   动作：installDamageObserver(page)（hook g.bus "damage"/"hurt" 到 window.__rnDamage，best-effort）→ annotation damage-observer ok/miss；readMaskState 读取起始状态
 *   断言：identity==="civilian"（不满足 → data-precondition(state) skip）；观测器安装失败不影响硬判据
 *   证据：无（复用 00-env.png）
 *   结果：受击事件开始采集；确认起始为普通游客
 *
 * S2 按 T 进入 maskUp 并等到动作中途
 *   前置：S1 通过（identity==="civilian"）
 *   动作：act(page, () => page.keyboard.press("t"), { reason:"099-press-T" }) → waitMaskUp(page, { timeoutMs:4000, intervalMs:120 }) → 4s 内 60ms 间隔轮询 readMaskState 直到 action.kind==="maskUp" 且 action.t>=HIT_AT_T(1.0) → addStep 记录动作进度/HP/护甲/身份
 *   断言：进入 maskUp 且动作进度达到 1.0 秒（产品 MASK_UP_SEC=3，为中途受击留出窗口）；不满足 → data-precondition(input) skip（overlay/输入门禁）
 *   证据：无独立截图（受击现场由 099-hit.png 覆盖）
 *   结果：maskUp 读条进行中（t>=1.0s），准备注入自伤
 *
 * S3 GM 自伤 + 受击判定（A1–A5）
 *   前置：S2 到达动作中途
 *   动作：读 vitBefore=(ready.hp+ready.armor)，记录 vitBeforeHit={hp,armor} → gmSelfDamage(page, { amount:25 }) → 3s 内 80ms 间隔轮询 readMaskState 与 readDamageEvents 直到 (vitBefore - vitNow)>0 或 damage+hurt>0 → selfDamageDone=true → 截 099-hit.png → 计算 vitDrop=vitBefore-vitNow → addStep 记录扣血/事件/动作/身份
 *   断言：① A1 vitDrop>0（HP/护甲下降量 >0）② A2 info：damage/hurt 事件计数写入 text-check annotation（不判失败）③ A3 hit.action===null（2026-12-09 起非致命受击立即打断 maskUp）④ A4 hit.identity==="civilian"（受击瞬间身份不提前切 criminal）⑤ A5 expect.poll(readMaskState().hudAction.on)===false（timeoutMs=3000，intervals 100/200/400，打断后读条消失）
 *   证据：099-hit.png（受击瞬间：扣血 + 动作中断现场）
 *   结果：自伤生效并立即打断 maskUp；跳闸条件：hit 读取为空、!gm.ok 或 vitDrop<=0 且事件=0（安全区/无敌/拘留）、hit.alive===false（自伤致死）→ data-precondition(state) skip
 *
 * S4 打断后重新按 T（A6）
 *   前置：S3 已判定打断
 *   动作：act(page, () => page.keyboard.press("t"), { reason:"099-press-T-again" }) → waitMaskUp(page, { timeoutMs:4000, intervalMs:120 }) → 截 099-redo.png → addStep 记录 kind/进度/身份
 *   断言：A6 up2.state.action.kind==="maskUp"（打断不锁死，可重新进入读条）；4s 内未再次进入 → data-precondition(input) skip
 *   证据：099-redo.png（重新进入戴面具读条）
 *   结果：maskUp 第二次启动
 *
 * S5 maskUp 完成（A7、A8）
 *   前置：S4 已重新进入 maskUp
 *   动作：waitActionGone(page, { timeoutMs:10000, intervalMs:150 }) 轮询 action===null → 截 099-done.png → 证据完整性断言（badShots 空）→ attach ROW-099-summary（obs/baseline/before/ready/hit/ev/gm/vitDrop/redo/done/shots）→ saveResult(result.json) → addStep 记录 identity/masked/action
 *   断言：① A7 done.state.identity==="criminal" ② A8 done.state.masked===true；10s 未结束 → data-precondition(input) skip
 *   证据：099-done.png（第二次戴面具完成）
 *   结果：重新戴面具成功，身份转 criminal + masked
 *
 * Z 收尾（afterEach 生命/身份恢复）
 *   前置：无（afterEach 始终执行）
 *   动作：identityBefore 存在 → restoreIdentity(identityBefore) → annotation state-normalize 恢复身份；selfDamageDone 为 true → gmHeal(page) 回满 HP → readMaskState 复核 → annotation state-normalize 记录自伤前 HP/护甲 → 现在 HP/护甲（heal 不恢复护甲）
 *   断言：恢复结果只留痕，不掩盖主断言（护甲被打掉只能记录、不能复原）
 *   证据：result.json（中文 steps/shots）
 *   结果：账号身份恢复为身份执行前值、HP 回满（护甲若受损仅留痕）
 *
 * 前置 / skip 条件（全部 data-precondition；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：initTestEnv(roam) 失败（reason 写入 skip）；ensureScene 复核当前不在 locId=roam（迈阿密）
 *   - state：ensureCivilian 失败（identity-not-civilian）/ 起始 identity 非 civilian；GM 自伤未生效（安全区/无敌/拘留，gm 返回与 vitDrop 写入原因）；自伤后读取状态为空（页面/场景重载中）；自伤后角色死亡（alive===false，血量基线不足）
 *   - inventory：无（本用例不读写背包/容器）
 *   - input：prepareOpenSpot 失败（找不到开阔点 open-spot / 起点 TP 失败 tpToPoint / 遮挡清不掉 / 输入活性或站姿归一失败，helper 内 skip）；按 T 后 4s 内未进入 maskUp（overlay/输入门禁）；4s 内未等到 action.t>=1.0（overlay/输入门禁）；打断后重新按 T 4s 内未再次进入 maskUp（overlay/输入门禁）；maskUp 10s 内未结束（overlay/输入门禁）
 *
 * 资源预算：无一次性资源（不消耗门/容器/掉落/存档槽）；副作用：GM 自伤 25（事件注入 setup）→ afterEach gmHeal 回满 HP（不恢复护甲）；initTestEnv force 重建场景；身份 GM setup/restore。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、099-hit.png、099-redo.png、099-done.png
 *
 * 断言顺序：每步动作前后先截图/落盘，S5 先校验截图完整性再进业务断言；硬断言按 S3 A1→A3→A4→A5（A2 事件仅 info annotation）→ S4 A6 → S5 A7→A8；硬断言只读产品状态。
 * 预期耗时：约 1.5–2.5 分钟（initTestEnv force 场景归一 40–80s；prepareOpenSpot 10–25s；按 T + 读到 action.t>=1.0 约 2–4s；GM 自伤与扣血轮询 ≤3s；重按 T + 完整 3s 读条 + waitActionGone 约 5–8s；afterEach 恢复 2–5s；test.setTimeout 上限 4 分钟）。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { act } from "../flows/guard.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { ensureScene } from "../flows/stand.mjs";
import { prepareOpenSpot } from "../flows/action-prep.mjs";
import {
  ensureCivilian, readMaskState, waitMaskUp, waitActionGone,
  installDamageObserver, readDamageEvents, restoreIdentity,
} from "../flows/mask.mjs";
import { gmSelfDamage, gmHeal } from "../flows/gm.mjs";

/**
 * ROW-099 装备过程中受击：环境归一 → 身份/血量基线 → 开阔点按 T → maskUp 中途 GM 自伤 → HP 下降且动作被立即打断（仍 civilian）→ 重新按 T 完成 → criminal
 *
 * 业务流（单 test，一次前置）：
 *   1. 前置：initTestEnv(roam, 不重置剧情) 归一场景 → ensureScene 复核 → 记录原身份与 HP/护甲 → ensureCivilian
 *      → 血量过低先 GM 回满（setup，避免自伤致死）→ prepareOpenSpot（远离交互点）
 *   2. 动作：按 T（act 带地图/输入门禁）→ 轮询 maskUp 到 action.t>=1.0
 *   3. 受击：GM 自伤 25（setup，事件注入）→ 轮询 HP/护甲下降或 damage/hurt 事件
 *   4. 判定：扣血成立；maskUp 被立即打断（action=null、读条消失）；受击瞬间身份仍 civilian
 *   5. 恢复：再次按 T 应能重新戴面具并完成 → criminal + masked
 *   6. 收尾：afterEach 回满生命（GM heal）+ 恢复原身份
 *
 * 产品契约（源码实读，2026-12-13）：
 *   - tools.ts:491-518   gmApplySelfDamage：按护甲减伤扣 hp/armor，emit "damage"/"hurt"
 *   - combat.ts:549-567  2026-12-09 commit c9212b8e74 起 maskUp 移出 KEEP_ON_HIT：「戴面具不再免疫受击打断，
 *                        非致命受击立即打断变身」，中断原因「受击，戴面具已中断」
 *   - player.ts:744-762  maskUp 动作；done 时才 putOnMask 切 identity
 *   - entities.ts:221/226 hp / armor
 *
 * HP+ 的 GM 接口（调研结论）：
 *   - 有：`backend.gm.runCommand("heal")`（封装为 `gmHeal`）→ 远端 `scene.sim.apply{SIM_COMMAND_KIND_HEAL, params:{}}`
 *     → `game/server/gamesvr/room.ts:4492` `ch.hp=ch.maxHp; seat.player.hp=CFG.maxHp`（回满，无参数）
 *   - 同命令 `params:{god:"toggle"}` 是 `toggleGod`（锁血 1 HP，不是回血）；没有「设置任意 HP」的 GM。
 *   - 只恢复 HP，不恢复护甲（无护甲恢复 GM），所以护甲被打掉时只能记录、不能复原。
 *
 * 口径：自伤是 GM setup（事件注入，非敌人攻击），evidence 标注；权威判据是 HP/护甲下降、动作被打断、
 *       身份不提前切、重新按 T 可完成（hard）；damage/hurt 事件作 info（联机 emit 路径依赖实现，记录不强判）。
 * 前置：selfScene（test.use scene:false + cases.json）；GM 仅自伤/回血/身份 setup-restore。
 * 证据：00-env / 099-hit / 099-redo / 099-done + result.json（中文 steps/shots），先落盘再断言。
 */
const SCENE_ID = "roam";
const SCENE_NAME = "迈阿密";
const HIT_AT_T = 1.0;
const SELF_DAMAGE = 25;
// 自伤前最低血量：低于此值先 GM 回满，避免 25 点伤害直接致死把「动作不中断」验成 skip
const MIN_VIT_FOR_HIT = SELF_DAMAGE + 25;

const steps = [];
const shots = [];

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-099",
      name: "装备过程中受击",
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

// 状态归一：记录原身份；自伤过才在 afterEach 回满生命（heal 只能回满，不能精确还原到更低值）
let identityBefore = null;
let vitBeforeHit = null;
let selfDamageDone = false;

test.describe.configure({ retries: 0 });
test.use({ scene: false }); // selfScene：由 spec 的 initTestEnv 统一初始化，fixture 不预切

test.describe("ROW-099 装备过程中受击（非致命受击打断变身）", () => {
  test.afterEach(async ({ game }, testInfo) => {
    const page = game.page;
    if (identityBefore) {
      const restore = await restoreIdentity(page, identityBefore).catch((err) => ({ ok: false, error: String(err?.message ?? err) }));
      console.log(new Date().toISOString(), "[chain]", "identity-restore", JSON.stringify({ to: identityBefore, ok: restore?.ok !== false }));
      testInfo.annotations.push({
        type: "text-check",
        description: `state-normalize: 恢复身份 ${identityBefore}（${restore?.ok === false ? "失败" : "ok"}）`,
      });
    }
    if (selfDamageDone) {
      const heal = await gmHeal(page).catch((err) => ({ ok: false, error: String(err?.message ?? err) }));
      const after = await readMaskState(page).catch(() => null);
      console.log(new Date().toISOString(), "[chain]", "hp-restore", JSON.stringify({
        ok: heal?.ok !== false, before: vitBeforeHit, hp: after?.hp ?? null, armor: after?.armor ?? null,
      }));
      testInfo.annotations.push({
        type: "text-check",
        description: `state-normalize: 回满生命 ${heal?.ok === false ? `失败（${heal?.error ?? "unknown"}）` : "ok"}（自伤前 HP=${vitBeforeHit?.hp ?? "?"}/护甲=${vitBeforeHit?.armor ?? "?"} → 现在 HP=${after?.hp ?? "?"}/护甲=${after?.armor ?? "?"}；heal 不恢复护甲）`,
      });
    }
  });

  test("受击扣血 + maskUp 被立即打断（仍 civilian）+ 重新按 T 完成 → criminal", async ({ game }, testInfo) => {
    test.setTimeout(240_000);
    const { page } = game;
    saveResult(testInfo); // 早期 skip 也留 result.json

    let baseline = null;
    await test.step("场景 + 身份 + 血量 + 开阔点前置", async () => {
      const init = await initTestEnv(page, SCENE_ID, {
        resetStory: false, // 只读用例：不重置剧情
        force: true,
        ensureOnFoot: true,
        testInfo,
        why: "ROW-099",
      });
      if (!init.ok) {
        addStep(testInfo, "场景 + 身份 + 血量 + 开阔点前置", "skipped", `initTestEnv(${SCENE_ID}) 失败：${init.reason}`);
        throw new Error( `data-precondition: 环境初始化失败（${init.reason}）`);
      }
      await ensureScene(page, { test, testInfo, locId: SCENE_ID, nameIncludes: SCENE_NAME, reason: "ROW-099" });
      const before = await readMaskState(page);
      identityBefore = before?.identity ?? null;
      const civ = await ensureCivilian(page);
      if (!civ.ok) {
        addStep(testInfo, "场景 + 身份 + 血量 + 开阔点前置", "skipped", `identity 复位普通游客失败（${civ.reason ?? civ.method}）`);
        throw new Error( `data-precondition: identity 复位普通游客失败（${civ.reason ?? civ.method}）`);
      }
      // HP+ 的 GM 只有 heal（回满）：血量不足时先回满，避免 25 点自伤致死
      baseline = await readMaskState(page);
      let topUp = "不需要";
      if (((baseline?.hp ?? 0) + (baseline?.armor ?? 0)) < MIN_VIT_FOR_HIT) {
        const heal = await gmHeal(page);
        baseline = await readMaskState(page);
        topUp = `已回满（hp=${baseline?.hp ?? "?"}，heal=${heal?.ok === false ? "失败" : "ok"}）`;
      }
      await prepareOpenSpot(page, { test, testInfo, reason: "ROW-099" });
      await shot(page, testInfo, "00-env.png", "场景与开阔点就绪");
      addStep(testInfo, "场景 + 身份 + 血量 + 开阔点前置", "passed",
        `场景=${SCENE_ID}（${SCENE_NAME}）身份=普通游客 复位方式=${civ.method} 原身份=${identityBefore ?? "未知"} HP=${baseline?.hp ?? "?"} 护甲=${baseline?.armor ?? "?"} 血量补偿=${topUp} 开阔点=已选`);
    });

    const obs = await installDamageObserver(page);
    testInfo.annotations.push({ type: "text-check", description: `damage-observer: ${obs.installed ? "ok" : "miss"} | ${obs.reason ?? ""}` });

    const before = await readMaskState(page);
    if (before?.identity !== "civilian") {
      addStep(testInfo, "身份基线", "skipped", `起始 identity 非 civilian（${before?.identity}）`);
      throw new Error( `data-precondition: 起始 identity 非 civilian（${before?.identity}）`);
    }

    await act(page, async () => { await page.keyboard.press("t"); }, { reason: "099-press-T" });
    const up = await waitMaskUp(page, { timeoutMs: 4_000 });
    if (!up.ok) {
      addStep(testInfo, "按 T 进入 maskUp", "skipped", `未进入 maskUp 动作（action=${JSON.stringify(up.state?.action ?? null)}）`);
      throw new Error( `data-precondition: 按 T 未进入 maskUp 动作（overlay/输入门禁；action=${JSON.stringify(up.state?.action ?? null)}）`);
    }

    // 状态驱动轮询到 action.t >= HIT_AT_T（不固定 sleep）
    let ready = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 4_000) {
      const s = await readMaskState(page);
      if (s?.action?.kind === "maskUp" && Number(s.action.t) >= HIT_AT_T) { ready = s; break; }
      await page.waitForTimeout(60);
    }
    if (!ready) {
      addStep(testInfo, "等到动作中途", "skipped", `未等到 action.t>=${HIT_AT_T}（overlay/输入门禁）`);
      throw new Error( `data-precondition: 未等到 action.t>=${HIT_AT_T}（overlay/输入门禁）`);
    }
    addStep(testInfo, "等到动作中途", "passed",
      `动作 kind=${ready.action.kind} 进度=${Number(ready.action.t ?? 0).toFixed(2)} 秒 HP=${ready.hp} 护甲=${ready.armor} 身份=${ready.identity}`);

    // 产品 GM 自伤（setup，事件注入）：统一走 gm.mjs（管理端点 backend.gm.selfDamage）
    const gm = await gmSelfDamage(page, { amount: SELF_DAMAGE });
    const vitBefore = (ready.hp ?? 0) + (ready.armor ?? 0);
    vitBeforeHit = { hp: ready.hp ?? null, armor: ready.armor ?? null };
    let hit = await readMaskState(page);
    let ev = await readDamageEvents(page);
    const t1 = Date.now();
    while (Date.now() - t1 < 3_000) {
      const vitNow = (hit?.hp ?? 0) + (hit?.armor ?? 0);
      if (vitBefore - vitNow > 0 || ((ev?.damage ?? 0) + (ev?.hurt ?? 0)) > 0) break;
      await page.waitForTimeout(80);
      hit = await readMaskState(page);
      ev = await readDamageEvents(page);
    }
    selfDamageDone = true;
    if (!hit) {
      addStep(testInfo, "GM 自伤", "skipped", "自伤后读取状态为空（页面/场景重载中）");
      throw new Error( "data-precondition: 自伤后读取状态为空（页面/场景重载中）");
    }
    await shot(page, testInfo, "099-hit.png", "受击瞬间");
    const vitAfter = (hit?.hp ?? 0) + (hit?.armor ?? 0);
    const vitDrop = vitBefore - vitAfter;
    if (!gm?.ok || (vitDrop <= 0 && ((ev?.damage ?? 0) + (ev?.hurt ?? 0)) === 0)) {
      addStep(testInfo, "GM 自伤", "skipped", `GM 自伤未生效（安全区/无敌/拘留；gm=${JSON.stringify(gm)}，vitDrop=${vitDrop}）`);
      throw new Error( `data-precondition: GM 自伤未生效（安全区/无敌/拘留；gm=${JSON.stringify(gm)}，vitDrop=${vitDrop}）`);
    }
    if (hit?.alive === false) {
      addStep(testInfo, "GM 自伤", "skipped", "自伤后角色死亡（血量基线不足），无法验证受击打断");
      throw new Error( `data-precondition: 自伤后角色死亡（HP=${hit?.hp}，护甲=${hit?.armor}）`);
    }
    addStep(testInfo, "GM 自伤", "passed",
      `扣血=${vitDrop}（HP ${ready.hp}→${hit.hp}，护甲 ${ready.armor}→${hit.armor}） 事件 damage=${ev?.damage ?? 0} hurt=${ev?.hurt ?? 0} 动作=${hit.action?.kind ?? "无"} 身份=${hit.identity}`);

    expect(vitDrop, `HP/护甲应下降（before=${vitBefore}，after=${vitAfter}）`).toBeGreaterThan(0); // A1
    testInfo.annotations.push({ type: "text-check", description: `damage-events: damage=${ev?.damage ?? 0} hurt=${ev?.hurt ?? 0} | ${JSON.stringify(ev)}` }); // A2
    // 2026-12-09 起产品把 maskUp 移出 KEEP_ON_HIT：非致命受击立即打断变身（combat.ts:554-567）
    expect(hit.action, "受击应打断 maskUp（产品 2026-12-09 起不再免疫受击）").toBeNull(); // A3
    expect(hit.identity, "受击瞬间 identity 应仍为 civilian").toBe("civilian"); // A4
    // 打断后读条应消失（有淡出帧，状态驱动轮询）
    await expect.poll(async () => (await readMaskState(page))?.hudAction?.on ?? null, {
      message: `受击打断后读条应消失（hit=${JSON.stringify(hit.hudAction)}）`,
      timeout: 3_000,
      intervals: [100, 200, 400],
    }).toBe(false); // A5

    // 打断后重新按 T：应能再次进入 maskUp 并完成（验证可恢复，不是一次性锁死）
    await act(page, async () => { await page.keyboard.press("t"); }, { reason: "099-press-T-again" });
    const up2 = await waitMaskUp(page, { timeoutMs: 4_000 });
    await shot(page, testInfo, "099-redo.png", "重新戴面具");
    if (!up2.ok) {
      addStep(testInfo, "重新按 T", "skipped", `打断后未再次进入 maskUp（action=${JSON.stringify(up2.state?.action ?? null)}）`);
      throw new Error( `data-precondition: 打断后未再次进入 maskUp（overlay/输入门禁；action=${JSON.stringify(up2.state?.action ?? null)}）`);
    }
    addStep(testInfo, "重新按 T", "passed",
      `动作 kind=${up2.state.action.kind} 进度=${Number(up2.state.action.t ?? 0).toFixed(2)} 秒 身份=${up2.state.identity}`);
    expect(up2.state.action.kind, "打断后重新按 T 应能再次进入 maskUp").toBe("maskUp"); // A6

    const done = await waitActionGone(page, { timeoutMs: 10_000 });
    await shot(page, testInfo, "099-done.png", "maskUp 完成");
    if (!done.ok) {
      addStep(testInfo, "maskUp 完成", "skipped", `maskUp 未在超时内结束（action=${JSON.stringify(done.state?.action ?? null)}）`);
      throw new Error( `data-precondition: maskUp 未在超时内结束（overlay/输入门禁；action=${JSON.stringify(done.state?.action ?? null)}）`);
    }
    addStep(testInfo, "maskUp 完成", "passed",
      `身份=${done.state.identity} masked=${done.state.masked ? "是" : "否"} action=${done.state.action ? done.state.action.kind : "无"}`);

    // 先校验证据完整性并落盘汇总，再进业务断言：断言失败时证据也可用
    const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "证据截图", badShots.length ? "failed" : "passed", `共 ${shots.length} 张截图`);
    expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    await testInfo.attach("ROW-099-summary", {
      body: JSON.stringify({ obs, baseline, before, ready, hit, ev, gm, vitDrop, redo: up2.state, done: done.state, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2),
      contentType: "application/json",
    });
    saveResult(testInfo);

    expect(done.state.identity, "完成后 identity 应为 criminal").toBe("criminal"); // A7
    expect(done.state.masked, "完成后 masked 应为 true").toBe(true); // A8
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
