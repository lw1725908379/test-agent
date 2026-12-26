/**
 * ROW-313 RN-1127-0245/0246/0249｜倒地时刷新后的状态 / 队友E救援后起身且HP恢复 / 重复救援第二次无效
 * 一句话目的：联机 roam 用 GM 构造倒地 → 整页刷新（等价 F5）→ 如实记录刷新后状态/位置；再用第二真人同阵营账号+
 *            独立浏览器上下文同场景真实按 E 完成 7s 救援，起身后再次按 E 校验交互点已移除、HP 不再增加。
 *
 * 设计原则（rn-spec-batch-upgrade / 全 skip 零容忍）：
 *   - 单 test / 一次前置：initTestEnv(roam,{force:false,ensureOnFoot:true})；0245 记录型只读观测，0246/0249 真实双号执行。
 *     前置由产品已有 GM/接口/账号池自主构造，构造失败按硬断言失败并保留截图/步骤，不跳过用例、不缺前置即行级 skip。
 *   - 源码口径（D:\codes\redname 只读）：
 *       倒地 `core/systems/downed.ts:163-213`（eligible=城市场景且 player/botId；goDown hp=DOWN_HP、downPool、action kind="downed"）；
 *       GM 设置 `core/systems/tools.ts:1103-1118`（tools.playerState→forceDowned）、`downed.ts:231-250`（挂载 downed_<id> 交互）、
 *       `game/server/gamesvr/room.ts:6262-6270`；测试封装 `flows/gm-extra.mjs:110-113`、`flows/g5-dev-g5-03.mjs#forceDownedForRescue`。
 *       救援 `downed.ts:252-262`（canAllyAssist 同阵营）、`:264-293 startRevive`（7s kind="heal"「正在救人」→standUp 50HP）、
 *       `:295-309` prompt「救起」、`:215-222 clearDown` 移除交互点、`:397-401 inRescueReach`（3m/2.6m/clear line）；
 *       字典 `shared/dictionaries/police-identity-rules.json:162-175`；双号 `flows/g5-dev-g5-12.mjs:339-452`。
 *       刷新恢复 `src/net/downed.ts` saveDowned/restoreSavedDowned、`game/server/gamesvr/restore.ts:16-78 restoreCharacter`。
 *   - 等待全部产品状态：waitRespawnImmuneExpired / waitSceneReady(roam) / waitPendingClear / pollUntil / menuOf；真实 E 走 guard.act 输入门禁。
 *   - 硬断言只读产品运行态：0245 reload.ok、刷新后状态/位置字段完整；0246 双号同阵营、距离/楼层、救起提示、救人动作、
 *       起身且 HP>0；0249 起身后无 downed 交互/提示、无救人读条、HP 不变；三行 executed + unmetRows=[] + 截图 >1KB。
 *   - 资源预算：不改背包/现金/任务；GM 仅状态/身份/TP/收尾 normal+heal setup，按基线恢复身份并关闭第二账号上下文；
 *       不锁血（校验倒地/HP 真实链路），不写死坐标（运行时站位查询+预检+TP）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置：initTestEnv(roam)+closeIntro+closeAllVisiblePanels+ensureInput → 读基线 → 截 00-env-roam.png
 *   A 组 0245：triggerDownedForRefresh（非 kill 致命伤，失败 opt-in 用 player_state(downed) 构造）→ 截 01-downed-before-reload.png
 *            → reloadAndReadDownedState（page.reload→waitSceneReady→waitPendingClear→readDownedSnapshot）→ 截 02-after-reload.png
 *   B/C 组 0246/0249：收尾归一 A → provisionRescueAccount 拉起 B → 截 03-b-ready.png → 对齐阵营与站位 →
 *            forceDownedForRescue(A) → readRescueMenu(B)「救起」→ 截 04-b-rescue-prompt.png → 真实按 E →
 *            waitRescueComplete（A 起身 HP>0 且 B 出现 kind=heal）→ 截 05-after-rescue.png →
 *            再次按 E → 产品状态轮询确认无交互/无读条/HP 不变 → 截 06-second-e.png
 *   Z 收尾（finally 必跑）：恢复双号身份 → 关闭 B 隔离上下文 → recoverPlayerNormal(A) → closeAllVisiblePanels →
 *            截 99-restored.png → attach/save → 逐行/截图/unmetRows 硬断言
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env-roam.png、01-downed-before-reload.png、02-after-reload.png、03-b-ready.png、04-b-rescue-prompt.png、
 *   05-after-rescue.png、06-second-e.png、99-restored.png
 *
 * 预期耗时：4–6 分钟（双号入场 30–60s + 对齐/倒地 10–20s + 7s 救援 + reload 续档 20–60s；test.setTimeout 480s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { closeAllVisiblePanels, readSoloState } from "../flows/b09-dev-b09-06.mjs";
import {
  readDownedSnapshot, triggerDownedForRefresh, reloadAndReadDownedState, recoverPlayerNormal,
  provisionRescueAccount, alignRescueFactions, restoreRescueFactions, alignRescuePair,
  forceDownedForRescue, readRescueActor, readRescueMenu, pressRescueE, waitRescueComplete,
} from "../flows/g5-dev-g5-03.mjs";

// [全 skip 零容忍] 场景初始化失败时用产品 travel.go 重新构造一次（force+ensureOnFoot），仍失败按硬失败抛错，不再 跳过用例 落地。
const initTestEnv = async (page, target, opts = {}) => {
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    const retry = await initTestEnvRaw(page, target, { ...(opts ?? {}), force: true, ensureOnFoot: true, why: `${opts?.why ?? "env-init"}:retry` })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    res = { ...retry, firstFailure: res?.reason ?? null, retryAttempted: true };
  }
  return res;
};

const CASE_ID = "ROW-313";
const ROW_0245 = "RN-1127-0245";
const ROW_0246 = "RN-1127-0246";
const ROW_0249 = "RN-1127-0249";
const SCENE_ID = "roam";

const steps = [];
const shots = [];
const unmetRows = [];
const rows = { [ROW_0245]: { status: "pending" }, [ROW_0246]: { status: "pending" }, [ROW_0249]: { status: "pending" } };
const summary = { wi: "DEV-G5-03", caseId: CASE_ID, rows, observed: {}, setup: {}, cleanup: {}, limitations: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: "RN-1127-0245/0246/0249",
      name: "RN-1127-0245/0246/0249｜倒地时刷新后的状态 / 队友E救援后起身且HP恢复 / 重复救援第二次无效",
      module: "战斗与警务", wi: "DEV-G5-03",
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
const markRowFailed = (testInfo, row, kind, reason) => {
  rows[row] = { ...(rows[row] ?? {}), status: "failed", kind, reason };
  if (!unmetRows.some((r) => r.id === row)) unmetRows.push({ id: row, kind, reason });
  addStep(testInfo, `${row} 行前置不足`, "failed", `前置未满足(${kind}): ${reason}`);
};
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  await page.bringToFront().catch(() => undefined);
  for (let i = 0; i < 3; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(280);
  }
  const rec = { name, label, path: file, size };
  const idx = shots.findIndex((s) => s.name === name);
  if (idx >= 0) shots[idx] = rec; else shots.push(rec);
  if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  log("shot", name, `${size}B`);
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  return rec;
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-313｜受伤倒地死亡与重生", () => {
  test("RN-1127-0245/0246/0249｜倒地时刷新后的状态 / 队友E救援后起身且HP恢复 / 重复救援第二次无效", async ({ game }, testInfo) => {
    test.setTimeout(480_000);
    const { page } = game;
    saveResult(testInfo);
    let baselineOk = false;
    let baseline = null;
    let pageB = null;
    let closeB = null;
    let factionAlign = null;

    try {
      await test.step("S0 roam 场景与输入前置", async () => {
        const init = await initTestEnv(page, SCENE_ID, { force: false, ensureOnFoot: true, testInfo, why: CASE_ID });
        if (!init.ok) {
          addStep(testInfo, "S0 场景初始化", "failed", `initTestEnv(${SCENE_ID}) 失败：${init.reason ?? "unknown"}`);
          summary.setup.env = { ok: false, stage: "init", reason: init.reason ?? "unknown" };
          return;
        }
        await closeIntro(page).catch(() => undefined);
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) {
          addStep(testInfo, "S0 输入前置", "failed", `ensureInput 失败：${ub.reason ?? "unknown"}`);
          summary.setup.env = { ok: false, stage: "input", reason: ub.reason ?? "unknown" };
          return;
        }
        const st = await readDownedSnapshot(page);
        baseline = st;
        summary.setup.env = { ok: st.ok && st.locId === SCENE_ID, locId: st.locId, locKind: st.locKind, remote: st.remote, identity: st.identity, stateKind: st.stateKind, player: st.player, href: st.href };
        if (!st.ok || st.locId !== SCENE_ID) {
          addStep(testInfo, "S0 场景核对", "failed", `非联机 roam 态（locId=${st.locId ?? "无"} remote=${st.remote}）`);
          return;
        }
        baselineOk = true;
        await shot(page, testInfo, "00-env-roam.png", `联机进城场景就绪（${st.locName || st.locId}，${st.identity ?? "身份未知"}，${st.stateKind}）`);
        addStep(testInfo, "S0 roam 场景与输入前置", "passed", `场景=${st.locId}(${st.locName ?? "无名称"}) 联机=${st.remote ? "是" : "否"} 身份=${st.identity ?? "无"} 状态=${st.stateKind} 生命=${st.player?.hp ?? "无"}/${st.player?.maxHp ?? "无"} 坐标=(${st.player?.x ?? "?"}, ${st.player?.z ?? "?"})`);
      });

      await test.step("A 组 RN-1127-0245 倒地时刷新后的状态", async () => {
        if (!baselineOk) {
          markRowFailed(testInfo, ROW_0245, "scene", `roam 场景/输入前置未就绪（${summary.setup.env?.stage ?? "unknown"}:${summary.setup.env?.reason ?? "unknown"}）`);
          return;
        }
        if (baseline?.stateKind !== "alive") {
          markRowFailed(testInfo, ROW_0245, "state", `基线非存活态（stateKind=${baseline?.stateKind ?? "unknown"}），无法构造倒地前置`);
          return;
        }
        const trig = await triggerDownedForRefresh(page, { timeoutMs: 8_000, allowPlayerStateSetup: true });
        summary.observed.down = { ok: trig.ok, fate: trig.fate, via: trig.via, immune: trig.immune, gm: trig.forceState?.gm ?? null, reason: trig.reason ?? null };
        if (!trig.ok) {
          markRowFailed(testInfo, ROW_0245, "state", `致命伤未进入倒地（${trig.reason ?? "fate≠downed"}；不预设必倒地）`);
          return;
        }
        const before = trig.after;
        await shot(page, testInfo, "01-downed-before-reload.png", "倒地后刷新前（记录状态与位置）");
        const reload = await reloadAndReadDownedState(page, { locId: SCENE_ID, testInfo, stableMs: 800 });
        const after = reload.after;
        await shot(page, testInfo, "02-after-reload.png", `刷新后续档现场（状态=${after.stateKind}，场景=${after.locId ?? "无"}）`);
        const problems = [];
        if (!reload.ok) problems.push(`刷新续档未就绪（${reload.reason ?? "unknown"}；ready=${(reload.ready?.reasons ?? []).join(",") || "无"} pending=${(reload.pending?.reasons ?? []).join(",") || "无"}）`);
        if (!after.ok) problems.push(`刷新后运行态不可读（${after.reason ?? "unknown"}）`);
        if (!["downed", "dead", "alive"].includes(after.stateKind)) problems.push(`刷新后状态无法归类（stateKind=${after.stateKind ?? "unknown"} loc=${after.locId ?? "无"}）`);
        if (!after.locId) problems.push(`刷新后未进入游戏场景（locId 空；屏幕=${(after.panels ?? []).join("/") || "无"} href=${after.href ?? "无"}）`);
        if (!after.player || !Number.isFinite(Number(after.player.x)) || !Number.isFinite(Number(after.player.z))) problems.push("刷新后位置坐标缺失");
        if (!after.player || !Number.isFinite(Number(after.player.hp))) problems.push("刷新后生命值缺失");
        const sameLoc = Boolean(before.locId && after.locId && before.locId === after.locId);
        let distanceM = null;
        if (sameLoc && before.player && after.player && Number.isFinite(Number(before.player.x)) && Number.isFinite(Number(after.player.x))) {
          distanceM = Math.round(Math.hypot(Number(before.player.x) - Number(after.player.x), Number(before.player.z) - Number(after.player.z)) * 10) / 10;
        }
        const notes = [
          `刷新前：状态=${before.stateKind}(action=${before.action?.kind ?? "无"}) 位置=(${before.player?.x ?? "?"}, ${before.player?.z ?? "?"}) 剩余倒地秒=${before.downLeftSec ?? "无"} 生命=${before.player?.hp ?? "无"}`,
          `刷新后：状态=${after.stateKind}(action=${after.action?.kind ?? "无"}) 位置=(${after.player?.x ?? "?"}, ${after.player?.z ?? "?"}) 场景=${after.locId ?? "无"} 剩余倒地秒=${after.downLeftSec ?? "无"} 生命=${after.player?.hp ?? "无"} 面板=${(after.panels ?? []).join("/") || "无"}`,
          `说明：不预设刷新后的恢复方式，按产品实际状态记录（服务端 restoreCharacter/managedDowned/重生调度；game/server/gamesvr/restore.ts:16-78）`,
        ];
        summary.limitations.push(`0245 ${notes.join("；")}`);
        rows[ROW_0245] = {
          status: "executed",
          recorded: true,
          before: { stateKind: before.stateKind, locId: before.locId, locName: before.locName, action: before.action, downLeftSec: before.downLeftSec, downPool: before.player?.downPool ?? null, player: before.player, href: before.href },
          after: { stateKind: after.stateKind, locId: after.locId, locName: after.locName, locKind: after.locKind, action: after.action, downLeftSec: after.downLeftSec, downPool: after.player?.downPool ?? null, player: after.player, panels: after.panels, downedScreen: after.downedScreen, href: after.href, loadingVisible: after.loadingVisible },
          reload: { ok: reload.ok, ms: reload.reloadMs, reloadError: reload.reloadError, ready: reload.ready, pending: reload.pending, reason: reload.reason },
          sameLoc, distanceM, stateNotes: notes,
          problems,
          sourceMap: "core/systems/downed.ts:163-213,231-250,264-309；core/systems/tools.ts:1103-1118；game/server/gamesvr/room.ts:6262-6270；src/net/downed.ts；game/server/gamesvr/restore.ts:16-78；flows/start.mjs waitSceneReady；flows/g1-dev-g1-10.mjs forceDowned；flows/g1-dev-g1-09.mjs cleanup 口径",
          visualEvidence: ["screenshot:01-downed-before-reload.png", "screenshot:02-after-reload.png"],
        };
        addStep(testInfo, "0245 倒地时刷新后的状态", problems.length ? "failed" : "passed",
          `刷新前状态=${before.stateKind} 位置=(${before.player?.x ?? "?"}, ${before.player?.z ?? "?"}) → 刷新后状态=${after.stateKind} 场景=${after.locId ?? "无"} 位置=(${after.player?.x ?? "?"}, ${after.player?.z ?? "?"}) 生命=${after.player?.hp ?? "无"} 距离=${distanceM ?? "无"} 米 重载用时=${reload.reloadMs} 毫秒 problems=${problems.join("；") || "无"}`);
      });

      await test.step("B/C 组 RN-1127-0246 队友E救援后起身且HP恢复 / RN-1127-0249 重复救援第二次无效", async () => {
        if (!baselineOk) {
          addStep(testInfo, "双号救援场景前置", "failed", "S0 roam 场景与输入前置未就绪，无法构造独立第二账号同场景救援");
          throw new Error("双号救援场景前置未就绪");
        }
        summary.observed.rescueFacts = {
          canAllyAssist: "core/systems/downed.ts:252-262（普通城区 by.faction===target.faction，不要求同小队）",
          revive: "core/systems/downed.ts:264-293,295-309（7s kind=heal「正在救人」→standUp 50HP，prompt「救起」）",
          clearDown: "core/systems/downed.ts:215-222（起身后移除 downed_<id> 交互点）",
          reach: "core/systems/downed.ts:397-401 + shared/dictionaries/police-identity-rules.json:162-175（3m/2.6m/clear line）",
        };
        const normalize = await recoverPlayerNormal(page, { testInfo, timeoutMs: 9_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 160), state: null }));
        summary.observed.rescueEnv = { recover: { ok: normalize.ok === true, reason: normalize.reason ?? null, locId: normalize.state?.locId ?? null } };
        if (!normalize.ok || normalize.state?.locId !== SCENE_ID) {
          const reenter = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, testInfo, why: `${CASE_ID}:B/C` })
            .catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 160) }));
          summary.observed.rescueEnv.reenter = { ok: reenter.ok === true, reason: reenter.reason ?? null };
          if (!reenter.ok) {
            addStep(testInfo, "双号救援主端场景归一", "failed", `刷新后续档态归一失败（${reenter.reason ?? "unknown"}）`);
            throw new Error(`双号救援主端场景归一失败（${reenter.reason ?? "unknown"}）`);
          }
        }
        const account = await provisionRescueAccount(game.browser, page, { why: CASE_ID, locId: SCENE_ID });
        summary.observed.secondAccount = {
          ok: account.ok === true, accountId: account.accountId ?? null, name: account.name ?? null,
          realm: account.realm ?? null, epoch: account.epoch ?? null,
          differentFromA: Boolean(account.openid && account.primary?.openid && account.openid !== account.primary.openid),
          reason: account.reason ?? null, attempts: account.attempts ?? [],
        };
        if (!account.ok) {
          addStep(testInfo, "第二真人同阵营队友账号构造", "failed", `账号池入场失败（${account.reason ?? "unknown"}）`);
          throw new Error(`第二真人账号前置构造失败（${account.reason ?? "unknown"}）`);
        }
        pageB = account.page;
        closeB = account.close;
        await pageB.bringToFront().catch(() => undefined);
        await shot(pageB, testInfo, "03-b-ready.png", "第二真人账号独立浏览器上下文进入同城现场");
        addStep(testInfo, "第二真人同阵营队友账号构造", "passed",
          `B 账号=${account.accountId ?? "无"}（${account.name ?? "无"}） 州服=${account.realm ?? "无"}/${account.epoch ?? "无"} 场景=${SCENE_ID}`);

        factionAlign = await alignRescueFactions(page, pageB);
        summary.observed.rescueFactions = { ok: factionAlign.ok, via: factionAlign.via, a: factionAlign.a?.faction ?? null, b: factionAlign.b?.faction ?? null, reason: factionAlign.reason };
        const pair = await alignRescuePair(page, pageB);
        summary.observed.rescuePair = { ok: pair.ok, distanceM: pair.distanceM, floorDelta: pair.floorDelta, stand: pair.stand, tp: pair.tp, face: pair.face, tried: pair.tried.length, reason: pair.reason };
        if (!factionAlign.ok || !pair.ok) {
          addStep(testInfo, "双号同阵营与救援距离前置", "failed", `阵营=${factionAlign.reason ?? factionAlign.via} 站位=${pair.reason ?? "已对齐"}`);
          throw new Error(`双号同阵营与救援距离前置失败（${factionAlign.reason ?? "faction"} / ${pair.reason ?? "pair"}）`);
        }
        const down = await forceDownedForRescue(page);
        summary.observed.rescueDown = { ok: down.ok, gm: down.gm, hp: down.after?.hp ?? null, action: down.after?.action ?? null, inter: down.after?.downedInters ?? [], reason: down.reason };
        if (!down.ok) {
          addStep(testInfo, "救援前倒地前置构造", "failed", `产品状态未进入倒地（${down.reason ?? "unknown"}）`);
          throw new Error(`救援前倒地前置构造失败（${down.reason ?? "unknown"}）`);
        }
        const actor = await readRescueActor(page);
        const menu = await readRescueMenu(pageB, actor.id);
        await shot(pageB, testInfo, "04-b-rescue-prompt.png", "队友靠近倒地角色后的救起提示现场");
        const first = await pressRescueE(pageB, { testInfo, reason: `${CASE_ID}-0246` });
        const actionAfterE = await readRescueActor(pageB);
        const rescue = await waitRescueComplete(page, pageB, { timeoutMs: 30_000 });
        const healSeen = rescue.healSeen || actionAfterE.action?.kind === "heal";
        await shot(page, testInfo, "05-after-rescue.png", "队友按 E 救援读条完成后角色起身且生命恢复");
        const problems = [];
        if (!menu.ok || !menu.interPresent) problems.push(`队友端无倒地交互点（${menu.reason ?? menu.interId}）`);
        if (menu.promptText !== "救起") problems.push(`队友端提示不是救起（${menu.promptText ?? "无"}）`);
        if (!healSeen) problems.push("未观察到队友端正在救人读条（kind=heal）");
        if (!rescue.rescued) problems.push(`倒地角色未起身（${rescue.reason ?? "unknown"}）`);
        if (!Number.isFinite(Number(rescue.hpAfter)) || Number(rescue.hpAfter) <= 0) problems.push(`救援后生命值无效（${rescue.hpAfter ?? "无"}）`);
        if (rescue.after?.a?.downed !== false) problems.push("救援后仍处于倒地状态");
        rows[ROW_0246] = {
          status: "executed", promptText: menu.promptText, rescueInterId: menu.interId,
          healSeen, healSamples: rescue.healSamples + (actionAfterE.action?.kind === "heal" ? 1 : 0),
          rescued: rescue.rescued, hpBefore: down.after?.hp ?? null, hpAfter: rescue.hpAfter,
          samples: rescue.samples, ms: rescue.ms, factionVia: factionAlign.via,
          distanceM: pair.distanceM, floorDelta: pair.floorDelta,
          firstPress: { ok: first.ok, guard: first.guard }, after: rescue.after,
          problems, sourceMap: "core/systems/downed.ts:252-309,397-401；core/systems/menu.ts:88-110,248-262；render/input.ts:1094-1143",
          visualEvidence: ["screenshot:03-b-ready.png", "screenshot:04-b-rescue-prompt.png", "screenshot:05-after-rescue.png"],
        };
        addStep(testInfo, "队友E救援后起身且HP恢复", problems.length ? "failed" : "passed",
          `双号距离=${pair.distanceM ?? "无"}米 楼层差=${pair.floorDelta ?? "无"}米 提示=${menu.promptText ?? "无"} 救人读条=${healSeen ? "是" : "否"} 起身=${rescue.rescued ? "是" : "否"} 生命=${down.after?.hp ?? "无"}→${rescue.hpAfter ?? "无"} 用时=${rescue.ms}毫秒 problems=${problems.join("；") || "无"}`);

        const hpBefore = (await readRescueActor(page)).hp;
        const menuBeforeSecond = await readRescueMenu(pageB, actor.id);
        const second = await pressRescueE(pageB, { testInfo, reason: `${CASE_ID}-0249` });
        const settle = await pollUntil(async () => ({
          a: await readRescueActor(page), b: await readRescueActor(pageB), menu: await readRescueMenu(pageB, actor.id),
        }), (s) => s.a.ok && s.b.ok && s.menu.ok && s.menu.interPresent === false && s.b.action?.kind !== "heal"
          && Number.isFinite(Number(s.a.hp)) && Number(s.a.hp) === Number(hpBefore),
        { timeoutMs: 4_000, pollMs: 200, label: "second-rescue-E", log: false });
        const last = settle.value ?? { a: await readRescueActor(page), b: await readRescueActor(pageB), menu: await readRescueMenu(pageB, actor.id) };
        const noTarget = last.menu.interPresent === false && last.menu.promptText === null;
        const noHeal = last.b?.action?.kind !== "heal";
        const hpUnchanged = Number.isFinite(Number(last.a?.hp)) && Number(last.a.hp) === Number(hpBefore);
        const standing = last.a?.alive === true && last.a?.downed === false;
        const secondProblems = [];
        if (!settle.ok) secondProblems.push(`重复按 E 后产品状态未稳定（${settle.reason ?? "unknown"}）`);
        if (!noTarget) secondProblems.push(`起身后仍有倒地交互或提示（${last.menu.promptText ?? "无"}）`);
        if (!noHeal) secondProblems.push("重复按 E 后再次进入救人读条");
        if (!hpUnchanged) secondProblems.push(`生命值发生变化（${hpBefore ?? "无"}→${last.a?.hp ?? "无"}）`);
        if (!standing) secondProblems.push("角色未保持起身存活态");
        await shot(pageB, testInfo, "06-second-e.png", "救援完成后队友再次按 E 无目标提示且生命不再增加");
        rows[ROW_0249] = {
          status: "executed", hpBefore, hpAfter: last.a?.hp ?? null,
          noTarget, noHeal, hpUnchanged, standing, settleOk: settle.ok,
          promptBefore: menuBeforeSecond.promptText, promptAfter: last.menu.promptText,
          secondPress: { ok: second.ok, guard: second.guard }, after: { a: last.a, b: last.b },
          problems: secondProblems,
          sourceMap: "core/systems/downed.ts:215-222,295-309；core/world/interact.ts:234-255；core/world/interactionOrder.ts:6-32",
          visualEvidence: ["screenshot:06-second-e.png"],
        };
        addStep(testInfo, "重复救援第二次无效", secondProblems.length ? "failed" : "passed",
          `起身后交互点=${last.menu.interPresent ? "仍在" : "已移除"} 提示=${last.menu.promptText ?? "无"} 救人读条=${noHeal ? "无" : "有"} 生命=${hpBefore ?? "无"}→${last.a?.hp ?? "无"} 保持不变=${hpUnchanged ? "是" : "否"} problems=${secondProblems.join("；") || "无"}`);
      });
    } finally {
      try {
        if (factionAlign && pageB && !pageB.isClosed()) {
          const restored = await restoreRescueFactions(page, pageB, factionAlign).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 160), gm: [] }));
          summary.cleanup.factions = { ok: restored.ok === true, reason: restored.reason ?? null, gm: restored.gm ?? [] };
        }
        if (closeB) {
          await closeB().catch((e) => log("第二账号上下文关闭失败", String(e?.message ?? e).slice(0, 120)));
          summary.cleanup.secondAccountClosed = true;
        }
        const cleanup = await recoverPlayerNormal(page, { testInfo, timeoutMs: 9_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 160), state: null }));
        summary.cleanup.recover = { ok: cleanup.ok === true, reason: cleanup.reason ?? null, gm: cleanup.gm ?? [], enter: cleanup.enter ?? null };
        summary.cleanup.state = cleanup.state ? { stateKind: cleanup.state.stateKind, locId: cleanup.state.locId, alive: cleanup.state.player?.alive ?? null, hp: cleanup.state.player?.hp ?? null } : null;
        if (!cleanup.ok) summary.limitations.push(`0245 收尾归一未完全恢复（${cleanup.reason ?? "unknown"}），已记录 cleanup.state`);
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        if (!page.isClosed()) await shot(page, testInfo, "99-restored.png", "收尾：双号上下文已关闭、倒地归一后（存活+回血）").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
        const st = await readSoloState(page).catch(() => null);
        summary.cleanup.after = { locId: st?.locId ?? null, panels: st?.panels ?? [], remote: st?.remote === true };
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (rows[ROW_0245]?.status === "executed") {
      expect(rows[ROW_0245].problems, `0245 倒地刷新问题：${(rows[ROW_0245].problems ?? []).join("；") || "无"}`).toEqual([]);
      expect(rows[ROW_0245].recorded, "0245 应记录刷新后实际状态与位置").toBe(true);
      expect(rows[ROW_0245].reload?.ok ?? false, "0245 刷新后应续档进入 roam 场景").toBe(true);
      expect(["downed", "dead", "alive"].includes(rows[ROW_0245].after?.stateKind ?? ""), "0245 刷新后状态应可归类（倒地/死亡/存活）").toBe(true);
      expect(Number.isFinite(Number(rows[ROW_0245].after?.player?.x)) && Number.isFinite(Number(rows[ROW_0245].after?.player?.z)), "0245 刷新后位置坐标应为数值").toBe(true);
    }
    expect(rows[ROW_0246]?.status ?? "", "0246 应真实双号执行").toBe("executed");
    expect(rows[ROW_0249]?.status ?? "", "0249 应真实双号执行").toBe("executed");
    expect(rows[ROW_0246]?.problems ?? ["未执行"], `0246 救援现场问题：${(rows[ROW_0246]?.problems ?? []).join("；") || "无"}`).toEqual([]);
    expect(rows[ROW_0249]?.problems ?? ["未执行"], `0249 重复救援现场问题：${(rows[ROW_0249]?.problems ?? []).join("；") || "无"}`).toEqual([]);
    expect(rows[ROW_0246]?.promptText ?? null, "0246 队友端应出现救起提示").toBe("救起");
    expect(rows[ROW_0246]?.healSeen ?? false, "0246 应观察到正在救人读条").toBe(true);
    expect(rows[ROW_0246]?.rescued ?? false, "0246 倒地角色应真实起身").toBe(true);
    expect(Number(rows[ROW_0246]?.hpAfter ?? 0), "0246 救援后生命值应为正").toBeGreaterThan(0);
    expect(rows[ROW_0249]?.noTarget ?? false, "0249 起身后应无倒地交互目标与提示").toBe(true);
    expect(rows[ROW_0249]?.hpUnchanged ?? false, "0249 重复救援后生命值不应再增").toBe(true);
    expect(rows[ROW_0249]?.noHeal ?? false, "0249 重复救援不应再次进入救人读条").toBe(true);

    if (unmetRows.length) {
      addStep(testInfo, "Z 前置未满足汇总", "failed", `前置未满足： 存在未执行行（${unmetRows.map((r) => `${r.id}:${r.kind}:${r.reason}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]);
    expect(rows[ROW_0245]?.status ?? "", "0245 应实际执行").toBe("executed");
    expect(unmetRows, "全部业务行应已执行（多行 spec 不允许跳过行冒充通过）").toEqual([]);
  });
});
