/**
 * ROW-221 RN-1127-0272~0274｜巡警靠近喊话两端提示一致 / Q举手后巡警接近上铐 / 举手后反悔窗口内逃跑
 * 一句话目的：在迈阿密海滨特区（roam）用产品真实流程验证：① 玩家执勤巡警真实 Q 喊话：巡警端 HUD（底栏执勤口哨
 * role=officer is-active + shift.shoutUntil 喊话加成）与世界喊话标记（speaker=玩家、气泡「放下武器，举手弃权！」），
 * 目标（GM 刷出的 camper）按 answerShout 规则进入投降；② 玩家红名时 AI 巡警接近喊话：劫匪端 HUD（role=criminal，
 * 提示「举手弃权！」/「放下武器…」）与巡警喊话标记（speaker=巡警）；③ 劫匪真实按 Q 举手：surrendered=true、HUD
 * is-surrendered（「放下手」/「附近有警员」），AI 巡警接近（距离递减）→ 读条上铐（action kind=arrest method=cuff 2.5s）
 * → cuffed=true 并弹出 arrest 逮捕令面板；④ 举手后反悔窗口：按 W 慢走（源码允许 2.1m/s 慢走且不打断投降；被铐/正在上铐
 * 时 rooted 不动），再按 Shift+W 冲刺（源码 movement.ts:515 冲刺主动打断举手→退出投降进入冷却）；若已被巡警先上铐
 * 则记录「保持被铐」。按 CSV「按规则退出投降或保持被铐，记录实际结果」硬断言实际分支自洽。
 *
 * 产品源码依据（D:/codes/redname @ e33eb722bb，只读；redname-server @ ad3966a 只读）：
 * - 键位/命令：core/data/controls.ts:72（surrender=KeyQ）；core/systems/police/index.ts:3249,3284 police.surrenderOrShout；
 *   ui/panels/police.ts registerKey("surrender")；net/host.ts:344 联机白名单放行。
 * - 喊话/投降：police/index.ts:826-895（警员 shift.shoutUntil=POLICE_SHOUT.sec 20s、fx sound police_shout、最近可见嫌犯
 *   answerShout；罪犯切换 surrendered，SURRENDER_GUARD_M=6m 限制、SURRENDER_COOLDOWN_SEC=10s）；ai/index.ts:98-116 answerShout
 *   （!armed 或 hp≤40% 或 25m 内站立警察数≥2、老手≥3 → surrender）。
 * - HUD/标记：ui/policeOrderHud.ts:31-62,110-320；ui-components/web/hud/police-order-hud/index.ts
 *   （.hud-police-order > .rn-pc-police-order-hud[data-role=officer|criminal].is-active/.is-surrendered/.is-guarded/.is-cooling
 *    + .rn-pc-police-order-hud-prompt/.rn-pc-police-order-hud-key；.rn-pc-police-order-hud-markers >
 *    .rn-pc-police-order-hud-mark[data-speaker] > .rn-pc-police-order-hud-bubble「放下武器，举手弃权！」）。
 * - AI 上铐：police/index.ts:1805-1830 baseDecision（可见 40m 内 criminal 为 suspect；surrendered/downed→"arrest"）、
 *   :2162-2182 arrestStep（贴近 ≤cuffReachM=4m→startCuffing）；human.ts:144-213 startCuffing（CUFF_SEC=2.5、label 逮捕中...）
 *   /completeCuff（cuffed=true/surrendered=true、player→openArrest）；data/police.ts:117-128 ARREST（cuffSec 2.5、cuffReachM 4）。
 * - 投降移动：core/world/movement.ts:324（surrendered→MOVE.aimed=2.1m/s）、:391-406（rooted=被铐/isBeingCuffed/不可移动动作）、
 *   :515（surrendered && !rooted && wantSprint → surrendered=false）、:561（aimedMove）。
 * - 面板/DOM：ui/panels/police.ts:86-100 registerPanel("arrest"/"bribeOffer")；ui/panels/policeCustody.ts:54-160（title 警方勒令投降、
 *   copy cuffed/未铐文案、按钮 data-role=surrender/bribe）；ui-components/web/police/arrest-dialog。
 * - GM：game/server/gamesvr/room.ts:6271-6280,6401-6430,6602-6640（identity/spawn_enemy/ai_control）；tools.ts:580-605,999-1085；
 *   police/index.ts:2249 gmSpawnCop（PoliceBrain）；god-guard.mjs beginGodGuard/restoreGodGuard。
 *
 * 设计原则：
 * - 单 test 一次前置：initTestEnv(roam,{force:false,ensureOnFoot:true}) → closeIntro → ensureInput → 关闭迈阿密街头 bots 人口
 *   （GM setup，隔离环境避免自然劫匪/警察干扰；cleanup 恢复）→ beginGodGuard（非 HP 校验：本 WI 不校验 HP/护甲/受击/倒地/死亡，
 *   但进入红名+刷警+可能被开枪，须锁血）→ finally 清刷敌/恢复身份后 restoreGodGuard；
 * - GM 仅 setup/清理：身份切换（gmIdentity）、刷/清 AI（gmSpawnBots/gmClearBots）、冻结（gmAiControl freeze，仅用于围观警员与
 *   目标稳定）、人口开关；不直接改 cuffed/surrendered/赏金；
 * - 单账号双端限制（ROW-431 先例）：RN-0272 巡警端/劫匪端分 A/B 两段真实执行，双真人端同一帧指向同一角色记 limitation；
 * - 等待全部产品状态驱动（HUD class/prompt、标记 data-speaker、action、cuffed、arrest 面板）；真实 Q/W/Shift+W 键盘输入优先，
 *   Q 无效时回退产品命令并记录 via；evidence >1KB、result.json 增量中文 steps/shots；
 * - 行级 independent：RN-0272/0273/0274 各自 executed/skipped；末尾 skippedRows 守卫。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置：initTestEnv(roam)/closeIntro/ensureInput；读基线；关闭 bots 人口（记录）；beginGodGuard；初始非 civilian/被铐/拘留 → 三行 state skip
 *      （若上条 run 残留 cuffed，先按产品 Q 重开逮捕令 + cleanupCustody 投降/重生，再 travel.go 重进 roam 自主构造前置）
 *   S1 RN-1127-0272 A 段（巡警端）：gmIdentity(police) → 刷 2 警（冻结，作站立警察数）+ 1 camper（冻结）→ 真实 Q → 读 HUD/标记/目标
 *      投降 → 截 00-shout-police-side.png
 *   S2 RN-1127-0272 B 段（劫匪端）：清场 → gmIdentity(civilian)→gmIdentity(criminal) → 刷 2 警（不冻结，AI 真实喊话）→ 等
 *      劫匪 HUD 提示 + 巡警喊话标记 → 截 01-shout-criminal-side.png
 *   S3 RN-1127-0274 反悔窗口 + RN-1127-0273 上铐（同一红名场景）：真实 Q 举手 → 截 04-surrendered.png → 按 W 800ms 采样位移与状态
 *      → 截 02-escape-w-window.png → 按 Shift+W 700ms 采样 → 截 03-escape-result.png → 若 escaped：等冷却结束，按
 *      police/index.ts:1795-1819（巡警仅感知 40m 内可见嫌犯）核对最近警距，超出就用 GM（tools.ts:1006-1013 面前 10m）
 *      重新刷巡警构造可感知前置，再按 Q → 等 AI 上铐（watchCuffSequence）→ 截 05-cuffed-arrest-panel.png；
 *      若 cuffed：直接读 arrest 面板并截 05…；若 held：等待上铐
 *      → 若已被铐但逮捕令面板被输入门禁清遮挡关掉，按产品 police/index.ts:846-849（被铐者再按 Q 重新打开逮捕令）
 *      走真实按键/产品命令恢复检查点，再截 05…
 *   Z 清理（finally）：cleanupCustody（关面板/downed 按钮/产品 acceptArrest+respawn/gmClearBots/gmIdentity civilian）→
 *      恢复 bots 人口 → restoreGodGuard（按基线）→ attach steps/result；证据完整性/截图清单/多行守卫 skippedRows=[]。
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(roam) 失败
 *   - input：ensureInput 失败；世界交互站位/菜单未就绪；面板/按钮点击失败
 *   - state：初始非普通游客/被铐/已投降/拘留中；锁血守卫未就绪；GM 身份切换失败；GM 刷警/刷敌失败；
 *            AI 巡警未对红名玩家喊话（0272-B state skip）；未进入投降/未被上铐/逮捕令面板未出现（0273 state skip）；
 *            反悔窗口结果既非 escaped 也非 cuffed（0274 state skip）
 *
 * 资源预算：GM 刷 AI 每段 2–3 个（上限 8，cleanup gmClearBots）；无物品/金钱 GM；god guard 按基线恢复；
 *   迈阿密 bots 人口开关按清理恢复 true；被铐后由产品流程重生回 motel（记录 locId）；预计耗时 60–150s（timeout 360s）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-shout-police-side.png、01-shout-criminal-side.png、04-surrendered.png、02-escape-w-window.png、
 *   03-escape-result.png、05-cuffed-arrest-panel.png（按真实截图时序）
 *
 * 断言顺序：已执行行硬断言（A1–A8）→ 若有 skippedRows 统一 data-precondition skip → 证据完整性（A9）→ 截图清单（A10）→
 *   多行守卫 skippedRows=[]。
 * 预期耗时：60–150 秒（init 20–35s；A 段 10–20s；B 段 8–15s；举手/反悔/上铐 15–35s；截图 6s；test.setTimeout 360s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { act } from "../flows/guard.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { gmSetMiamiPopulation, gmClearBots } from "../flows/gm.mjs";
import {
  readCustodyState, waitCustody, setIdentityAndWait, spawnTrackedBots, pressSurrenderKey,
  watchCuffSequence, cleanupCustody,
} from "../flows/b04-dev-b04-06.mjs";

const CASE_ID = "ROW-221";
const SCENE_ID = "roam";
const ROW_SHOUT = "RN-1127-0272";
const ROW_CUFF = "RN-1127-0273";
const ROW_ESCAPE = "RN-1127-0274";
const CASE_IDS = [ROW_SHOUT, ROW_CUFF, ROW_ESCAPE];
const SHOT_NAMES = [
  "00-shout-police-side.png", "01-shout-criminal-side.png", "04-surrendered.png",
  "02-escape-w-window.png", "03-escape-result.png", "05-cuffed-arrest-panel.png",
];

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-B04-06", scene: SCENE_ID, rows: {}, observed: { setup: {}, cleanup: null, initial: null, shoutA: null, shoutB: null, escape: null, cuff: null },
  gm: [], limitations: [
    "单账号无第二真人端：RN-0272 巡警端（A 段：玩家执勤 Q 喊话 GM criminal bot）与劫匪端（B 段：AI 巡警对红名玩家喊话）分别在两次真实场景验证两端提示一致，未在同一帧由两个真人端对照同一目标；A 段目标 id 与 B 段目标（玩家自身）记录在 summary。",
  ],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0272~0274｜巡警靠近喊话两端提示一致 / Q举手后巡警接近上铐 / 举手后反悔窗口内逃跑",
      module: "战斗与警务", wi: "DEV-B04-06",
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
const markSkipped = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "skipped", kind, reason };
  if (!skippedRows.includes(id)) skippedRows.push(id);
  addStep(testInfo, `${id} 行前置不足`, "skipped", `data-precondition(${kind}): ${reason}`);
};
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 2; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(220);
  }
  const rec = { name, label, path: file, size };
  const idx = shots.findIndex((s) => s.name === name);
  if (idx >= 0) shots[idx] = rec; else shots.push(rec);
  if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return rec;
};
const compactState = (s) => {
  if (!s?.ok) return { ok: false, reason: s?.reason ?? null };
  const pid = s.player.id;
  const pCuff = (s.chars ?? []).find((c) => c.faction === "police" && c.action?.method === "cuff");
  return {
    t: s.time, dist: s.nearestPoliceDist, surrendered: s.player.surrendered, cuffed: s.player.cuffed,
    pos: { x: s.player.x, z: s.player.z }, action: s.player.action,
    policeCuff: pCuff ? { id: pCuff.id, target: pCuff.action?.targetId ?? null, label: pCuff.action?.label ?? null, t: pCuff.action?.t ?? 0, dur: pCuff.action?.dur ?? 0 } : null,
    arrestPanel: s.arrest.panelVisible,
    hud: { role: s.policeOrder.role, active: s.policeOrder.active, surrendered: s.policeOrder.surrendered, guarded: s.policeOrder.guarded, cooling: s.policeOrder.cooling, prompt: s.policeOrder.promptText, cd: s.policeOrder.cdText },
    playerId: pid,
  };
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-221｜追捕投降拘捕行贿收监", () => {
  test("RN-1127-0272~0274｜巡警靠近喊话两端提示一致 / Q举手后巡警接近上铐 / 举手后反悔窗口内逃跑", async ({ game }, testInfo) => {
    test.setTimeout(360_000);
    const { page } = game;
    saveResult(testInfo);

    let godGuard = null;
    let botsPopBefore = null;
    let botsPopChanged = false;
    let shoutA = null;
    let shoutB = null;
    let escape = null;
    let cuff = null;

    try {
      const init = await initTestEnv(page, SCENE_ID, { force: false, ensureOnFoot: true, testInfo, why: CASE_ID });
      if (!init.ok) {
        const why = `initTestEnv(${SCENE_ID}) 失败（${init.reason ?? "unknown"}）`;
        addStep(testInfo, "S0 场景初始化", "skipped", `data-precondition(scene): ${why}`);
        for (const id of CASE_IDS) markSkipped(testInfo, id, "scene", why);
        throw new Error(`data-precondition: ${why}`);
      }
      await closeIntro(page);
      const ubin = await ensureInput(page, { timeoutMs: 5_000 });
      if (!ubin.ok) {
        const why = `ensureInput 失败（${ubin.reason ?? ubin.overlay?.state ?? "unknown"}）`;
        addStep(testInfo, "S0 输入可用", "skipped", `data-precondition(input): ${why}`);
        for (const id of CASE_IDS) markSkipped(testInfo, id, "input", why);
        throw new Error(`data-precondition: ${why}`);
      }
      let st0 = await readCustodyState(page);
      if (st0.player?.cuffed) {
        // 上一条 run 残留 cuffed：按产品 police/index.ts:846-849（被铐者 Q 重开逮捕令）走 cleanupCustody 投降/重生，
        // 再用产品 travel.go 重进 roam，保证本条独立可执行；不改后续硬断言口径。
        const recovered = await cleanupCustody(page, { testInfo, reason: `${CASE_ID}-s0-recover` });
        const reenter = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, testInfo, why: `${CASE_ID}-s0-recover` });
        summary.observed.recover = { acceptOk: recovered.accept?.ok === true, cuffedAfter: recovered.identity?.cuffed ?? null,
          identity: recovered.identity?.identity ?? null, reenterOk: reenter.ok === true, reenterReason: reenter.reason ?? null };
        st0 = await readCustodyState(page);
      }
      if (!st0.ok) {
        const why = `${st0.reason ?? "state-unavailable"}`;
        for (const id of CASE_IDS) markSkipped(testInfo, id, "state", why);
        throw new Error(`data-precondition(state): ${why}`);
      }
      summary.observed.initial = {
        locId: st0.locId, locKind: st0.locKind, identity: st0.identity,
        cuffed: st0.player.cuffed, surrendered: st0.player.surrendered,
        detention: st0.detention, cash: st0.cash, deposit: st0.deposit, bankOpen: st0.bankOpen,
      };
      addStep(testInfo, "S0 场景就绪", "passed",
        `场景=${st0.locId}/${st0.locKind}；身份=${st0.identity}；被铐=${st0.player.cuffed}；拘留 releaseIn=${st0.detention.releaseIn} points=${st0.detention.points}；cash=${st0.cash}`);

      if (st0.locKind !== "city" || st0.identity !== "civilian" || st0.player.cuffed || st0.player.surrendered || st0.detention.releaseIn > 0) {
        const why = `初始状态不满足（locKind=${st0.locKind} identity=${st0.identity} cuffed=${st0.player.cuffed} surrendered=${st0.player.surrendered} releaseIn=${st0.detention.releaseIn}）`;
        for (const id of CASE_IDS) markSkipped(testInfo, id, "state", why);
      } else {
        // 关闭迈阿密街头 bots 人口（GM setup，隔离环境；cleanup 恢复）
        const pop = await page.evaluate(() => {
          const root = window.__game;
          const g = root?.link?.g ?? root;
          const explicit = g?.s?.sys?.miamiPopulation?.bots;
          return { explicit: explicit === undefined ? null : explicit === true, ok: Boolean(g?.s?.sys) };
        }).catch(() => ({ explicit: null, ok: false }));
        botsPopBefore = pop.explicit;
        const off = await gmSetMiamiPopulation(page, "bots", false).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        botsPopChanged = off?.ok === true;
        summary.gm.push({ action: "gmSetMiamiPopulation(bots,false)", ok: botsPopChanged, before: botsPopBefore, error: off?.error ?? null });
        await page.waitForTimeout(350).catch(() => undefined);

        // 非 HP 校验：进入红名/AI 警可能开火，前置锁血守卫（finally 清刷敌/恢复身份后按基线恢复）
        godGuard = await beginGodGuard(page, { why: CASE_ID });
        summary.observed.guard = { begin: godGuard };
        addStep(testInfo, "S0 锁血守卫（非 HP 校验 setup）", godGuard.ok ? "passed" : "failed",
          `基线=${godGuard.before}；动作=${godGuard.action ?? godGuard.reason ?? "无"}`);
        if (!godGuard.ok) {
          const why = `锁血守卫未就绪（${godGuard.reason ?? godGuard.action ?? "unknown"}）`;
          for (const id of CASE_IDS) markSkipped(testInfo, id, "state", why);
          throw new Error(`data-precondition(state): ${why}`);
        }

        // ===== S1 RN-1127-0272 A 段：玩家执勤巡警真实 Q 喊话 =====
        const setPol = await setIdentityAndWait(page, "police");
        summary.gm.push({ action: "switchIdentity(police)", ok: setPol.ok, gm: setPol.gm ?? null });
        if (!setPol.ok) {
          markSkipped(testInfo, ROW_SHOUT, "state", `GM 切巡警失败（${setPol.reason ?? "unknown"}）`);
        } else {
          const copsA = await spawnTrackedBots(page, "police", 2, { freeze: true });
          const tgtA = await spawnTrackedBots(page, "camper", 1, { freeze: true });
          summary.gm.push({ action: "spawnBots(police×2,camper×1)", copsOk: copsA.ok, targetOk: tgtA.ok, cops: copsA.spawned?.map((c) => ({ id: c.id, dist: c.dist, frozen: c.frozen })), target: tgtA.spawned?.[0] ? { id: tgtA.spawned[0].id, faction: tgtA.spawned[0].faction, dist: tgtA.spawned[0].dist, frozen: tgtA.spawned[0].frozen } : null });
          const camper = tgtA.spawned?.[0] ?? null;
          if (!copsA.ok || !camper) {
            markSkipped(testInfo, ROW_SHOUT, "state", `GM 刷警/刷敌失败（cops=${copsA.reason ?? "ok"} target=${tgtA.reason ?? "ok"}）`);
          } else {
            const preA = await readCustodyState(page);
            const pressed = await pressSurrenderKey(page, { testInfo, reason: `${CASE_ID}-shout-cop` });
            const hudWait = await pollUntil(() => readCustodyState(page), (s) => Boolean(s?.ok && (
              (s.policeOrder.role === "officer" && s.policeOrder.active)
              && s.shoutMarkers.some((m) => m.speaker === String(preA.player.id) && /放下武器|举手/.test(m.bubble))
            )), { timeoutMs: 2_200, pollMs: 100, label: "b04-shout-cop-hud", log: false });
            const afterHud = hudWait.value ?? hudWait.last ?? (await readCustodyState(page));
            await shot(page, testInfo, "00-shout-police-side.png", "巡警端 Q 喊话：底栏执勤提示 + 世界喊话标记");
            const targetWait = await waitCustody(page, (s) => {
              const c = (s.chars ?? []).find((x) => x.id === camper.id);
              return Boolean(c && c.surrendered === true);
            }, { timeoutMs: 2_500, pollMs: 120, label: "b04-shout-target-surrender" });
            const afterA = targetWait.state ?? afterHud;
            const targetAfter = (afterA.chars ?? []).find((x) => x.id === camper.id) ?? null;
            const marker = (afterHud.shoutMarkers ?? []).find((m) => m.speaker === String(preA.player.id) && /放下武器|举手/.test(m.bubble))
              ?? (afterHud.shoutMarkers ?? []).find((m) => m.speaker === String(preA.player.id)) ?? null;
            shoutA = {
              ok: Boolean(pressed.ok && afterHud.policeOrder.role === "officer" && afterHud.policeOrder.active
                && Number(afterHud.police?.shift?.shoutUntil ?? 0) > Number(afterHud.time ?? 0)
                && marker && /放下武器|举手/.test(marker.bubble)
                && camper && targetAfter?.surrendered === true),
              via: pressed.via, pressedOk: pressed.ok === true, reason: pressed.reason ?? null,
              playerId: preA.player.id,
              hud: { role: afterHud.policeOrder.role, active: afterHud.policeOrder.active, prompt: afterHud.policeOrder.promptText, key: afterHud.policeOrder.key },
              shout: { until: afterHud.police?.shift?.shoutUntil ?? null, now: afterHud.time },
              marker, markersAll: afterHud.shoutMarkers ?? [],
              target: { id: camper.id, name: camper.name, faction: camper.faction, surrendered: targetAfter?.surrendered === true, distBefore: camper.dist, distAfter: targetAfter?.dist ?? null },
              hudHitMs: hudWait.ms ?? null, targetHitMs: targetWait.ms ?? null,
            };
            summary.observed.shoutA = shoutA;
            addStep(testInfo, "S1 巡警端 Q 喊话与目标反应", shoutA.ok ? "passed" : "failed",
              `方式=${shoutA.via ?? "无"}；HUD role=${shoutA.hud.role} active=${shoutA.hud.active} prompt=${shoutA.hud.prompt || "无"}；shoutUntil=${shoutA.shout.until ?? "无"}(now=${shoutA.shout.now})；标记 speaker=${marker?.speaker ?? "无"} bubble=${marker?.bubble ?? "无"}；目标=${camper.id}(${camper.name}) 投降=${shoutA.target.surrendered ? "是" : "否"}`);
            if (!shoutA.ok) {
              // 保留观测，按前置不足 skip 该行（不伪造）
              markSkipped(testInfo, ROW_SHOUT, "state", `巡警端喊话观测不完整（via=${shoutA.via ?? "无"} hud=${shoutA.hud.role}/${shoutA.hud.active} marker=${marker?.bubble ?? "无"} targetSurr=${shoutA.target.surrendered}）`);
            }
          }
        }

        // ===== S2 RN-1127-0272 B 段：红名玩家被 AI 巡警喊话 =====
        let copsB = null;
        await gmClearBots(page).catch(() => undefined);
        await page.waitForTimeout(200).catch(() => undefined);
        const setCiv1 = await setIdentityAndWait(page, "civilian");
        if (setCiv1.ok) {
          const setCrim = await setIdentityAndWait(page, "criminal");
          summary.gm.push({ action: "switchIdentity(civilian→criminal)", ok: setCrim.ok, gm: setCrim.gm ?? null });
          if (setCrim.ok) {
            await page.waitForTimeout(300).catch(() => undefined);
            const copsBRes = await spawnTrackedBots(page, "police", 2, { freeze: false });
            copsB = copsBRes.spawned ?? [];
            summary.gm.push({ action: "spawnBots(police×2)", ok: copsBRes.ok, cops: copsB.map((c) => ({ id: c.id, dist: c.dist })) });
            if (copsBRes.ok) {
              const copId = copsB[0]?.id ?? null;
              const shoutWait = await pollUntil(() => readCustodyState(page), (s) => Boolean(s?.ok && (
                s.policeOrder.role === "criminal"
                && (s.policeOrder.active || /举手弃权|放下武器|投降/.test(s.policeOrder.promptText))
                && s.shoutMarkers.some((m) => /放下武器|举手/.test(m.bubble))
              )), { timeoutMs: 7_000, pollMs: 150, label: "b04-ai-shout-at-player", log: false });
              const hit = shoutWait.value ?? shoutWait.last ?? (await readCustodyState(page));
              const copMarker = (hit?.shoutMarkers ?? []).find((m) => m.speaker === String(copId) && /放下武器|举手/.test(m.bubble))
                ?? (hit?.shoutMarkers ?? []).find((m) => /放下武器|举手/.test(m.bubble)) ?? null;
              await shot(page, testInfo, "01-shout-criminal-side.png", "劫匪端被 AI 巡警喊话：底栏举手/投降提示 + 喊话标记");
              const bOk = Boolean(shoutWait.ok && hit.policeOrder.role === "criminal" && /举手|放下武器|投降/.test(hit.policeOrder.promptText) && copMarker);
              shoutB = {
                ok: bOk, copId, cops: copsB.map((c) => ({ id: c.id, dist: c.dist })),
                playerId: hit?.player?.id ?? null,
                hud: { role: hit?.policeOrder?.role ?? null, active: hit?.policeOrder?.active === true, prompt: hit?.policeOrder?.promptText ?? "", guarded: hit?.policeOrder?.guarded === true, key: hit?.policeOrder?.key ?? "", visible: hit?.policeOrder?.visible === true },
                marker: copMarker, markersAll: hit?.shoutMarkers ?? [],
                nearestPoliceDist: hit?.nearestPoliceDist ?? null, waitedMs: shoutWait.ms ?? null,
                reason: bOk ? null : `ai-shout-not-observed(role=${hit?.policeOrder?.role ?? "无"} prompt=${hit?.policeOrder?.promptText ?? "无"} markers=${(hit?.shoutMarkers ?? []).length})`,
              };
              summary.observed.shoutB = shoutB;
              addStep(testInfo, "S2 劫匪端被 AI 巡警喊话", bOk ? "passed" : "skipped",
                bOk ? `巡警=${copId}；玩家 HUD role=${shoutB.hud.role} active=${shoutB.hud.active} prompt=${shoutB.hud.prompt}；标记 speaker=${copMarker?.speaker ?? "无"} bubble=${copMarker?.bubble ?? "无"}；最近警距=${shoutB.nearestPoliceDist ?? "无"}`
                  : `data-precondition(state): ${shoutB.reason}`);
            }
          }
        }

        // 若 A 段失败导致 ROW_SHOUT 已 skip，仍保留 B 段观测；仅当 A、B 均 ok 时行 executed
        if (summary.rows[ROW_SHOUT]?.status !== "skipped") {
          if (!(shoutA?.ok && shoutB?.ok)) {
            markSkipped(testInfo, ROW_SHOUT, "state", `两端提示未完整观测（A=${shoutA?.ok === true} B=${shoutB?.ok === true} ${shoutB?.reason ?? ""}）`);
          } else {
            summary.rows[ROW_SHOUT] = {
              status: "executed", aEnd: { via: shoutA.via, hudRole: shoutA.hud.role, active: shoutA.hud.active, shoutUntil: shoutA.shout.until, marker: shoutA.marker, target: shoutA.target },
              bEnd: { hud: shoutB.hud, marker: shoutB.marker, playerId: shoutB.playerId, nearestPoliceDist: shoutB.nearestPoliceDist },
              limitation: "单账号无第二真人端：两端分别在 A/B 两段真实执行，未在同一帧由两真人端对照同一目标",
            };
            addStep(testInfo, `${ROW_SHOUT} 巡警靠近喊话两端提示一致`, "passed",
              `A 端：HUD officer/active=${shoutA.hud.active} 标记“${shoutA.marker?.bubble ?? "无"}” 目标=${shoutA.target.id} 投降=${shoutA.target.surrendered}；B 端：HUD criminal prompt“${shoutB.hud.prompt}” 标记“${shoutB.marker?.bubble ?? "无"}” 目标=玩家(${shoutB.playerId})；双端同帧对照=limitation`);
          }
        }

        // ===== S3 RN-1127-0274 反悔窗口 + RN-1127-0273 举手→上铐（同一红名场景）=====
        let stNow = await readCustodyState(page);
        if (!stNow.ok || stNow.identity !== "criminal" || stNow.player.cuffed) {
          const why = `红名场景未就绪（identity=${stNow?.identity ?? "无"} cuffed=${stNow?.player?.cuffed}）`;
          markSkipped(testInfo, ROW_CUFF, "state", why);
          markSkipped(testInfo, ROW_ESCAPE, "state", why);
        } else {
          // 确保场上有警（B 段可能刷警失败）：至少 1 名
          if (!copsB || copsB.length === 0) {
            const extra = await spawnTrackedBots(page, "police", 1, { freeze: false });
            if (extra.ok) copsB = extra.spawned ?? [];
          }
          // 真实 Q 举手
          const q1 = await pressSurrenderKey(page, { testInfo, reason: `${CASE_ID}-q-surrender` });
          const surrWait = await waitCustody(page, (s) => Boolean(s.player.surrendered === true && s.policeOrder.role === "criminal"
            && (s.policeOrder.surrendered === true || /放下手|附近有警员/.test(s.policeOrder.promptText))), { timeoutMs: 2_800, pollMs: 100, label: "b04-surrendered" });
          const surrState = surrWait.state ?? q1.state ?? (await readCustodyState(page));
          const surrHud = surrState?.policeOrder ?? null;
          await shot(page, testInfo, "04-surrendered.png", "按 Q 举手投降（底栏举手/放下手提示）");
          const surrInfo = {
            ok: Boolean(surrWait.ok && surrState?.player?.surrendered === true),
            via: q1.via, qOk: q1.ok === true, qReason: q1.reason ?? null,
            surrendered: surrState?.player?.surrendered === true,
            hud: surrHud ? { role: surrHud.role, active: surrHud.active, surrendered: surrHud.surrendered, guarded: surrHud.guarded, prompt: surrHud.promptText, key: surrHud.key } : null,
            pos0: { x: surrState?.player?.x ?? null, z: surrState?.player?.z ?? null },
            nearestPoliceDist: surrState?.nearestPoliceDist ?? null,
            actionAtSurrender: surrState?.player?.action ?? null,
          };

          // 采样窗口：W 慢走 800ms（源码 surrendered→MOVE.aimed=2.1m/s，不打断举手；若 rooted 则不动）
          const sampleWindow = async (ms, everyMs = 120) => {
            const arr = [];
            const t0 = Date.now();
            while (Date.now() - t0 < ms) {
              const s = await readCustodyState(page);
              arr.push(compactState(s));
              await page.waitForTimeout(everyMs).catch(() => undefined);
            }
            const s = await readCustodyState(page);
            arr.push(compactState(s));
            return arr;
          };
          const runKeyHold = async (keys, ms) => {
            await page.bringToFront().catch(() => undefined);
            return act(page, async () => {
              const downed = [];
              try {
                for (const k of keys) { await page.keyboard.down(k); downed.push(k); }
                await page.waitForTimeout(ms);
              } finally {
                for (const k of downed.reverse()) await page.keyboard.up(k).catch(() => undefined);
              }
            }, { aliveProbe: false, allowPromptMenu: true, testInfo, reason: `${CASE_ID}-hold-${keys.join("-")}` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          };

          const beforeW = await readCustodyState(page);
          const wPress = runKeyHold(["w"], 800);
          const wSamples = await sampleWindow(820, 140);
          await wPress;
          const afterW = await readCustodyState(page);
          await shot(page, testInfo, "02-escape-w-window.png", "举手窗口内按 W 移动（慢走/或已被上铐钉住）");
          const wDelta = Math.hypot(Number(afterW?.player?.x ?? 0) - Number(beforeW?.player?.x ?? 0), Number(afterW?.player?.z ?? 0) - Number(beforeW?.player?.z ?? 0));
          const wState = {
            positioned: Boolean(afterW?.ok),
            wDelta: Math.round(wDelta * 100) / 100,
            surrenderedAfterW: afterW?.player?.surrendered === true,
            cuffedAfterW: afterW?.player?.cuffed === true,
            actorCuffing: Boolean(afterW?.player?.action?.method === "cuff" || (afterW?.chars ?? []).some((c) => c.faction === "police" && c.action?.method === "cuff")),
            samples: wSamples.slice(0, 12),
          };

          // Shift+W 冲刺 700ms：源码冲刺主动打断举手（若非 rooted/未铐）；若已被铐/正在上铐则 rooted 保持
          const beforeSprint = await readCustodyState(page);
          const sprintPress = runKeyHold(["Shift", "w"], 700);
          const sprintSamples = await sampleWindow(720, 140);
          await sprintPress;
          const afterSprint = await readCustodyState(page);
          await shot(page, testInfo, "03-escape-result.png", "Shift+W 冲刺后结果（退出投降冷却 / 或保持被铐）");
          const sprintDelta = Math.hypot(Number(afterSprint?.player?.x ?? 0) - Number(beforeSprint?.player?.x ?? 0), Number(afterSprint?.player?.z ?? 0) - Number(beforeSprint?.player?.z ?? 0));

          // 判定实际分支
          let mode = null;
          if (afterSprint?.player?.cuffed || afterW?.player?.cuffed) mode = "cuffed";
          else if (afterSprint?.player?.surrendered === false) mode = "escaped";
          else mode = "held";

          let coolingSeen = false;
          let cooldownMs = null;
          let cuffState = afterSprint;
          let seq = null;
          let finalSurr = surrInfo;

          if (mode === "escaped") {
            // 等待 10s 投降冷却结束（先等 HUD 进入 is-cooling 出现，再等冷却消失；若 HUD 未出现冷却则保守等待 10.5s）
            let coolingSeenLocal = false;
            let cooldownMsLocal = null;
            const coolOn = await pollUntil(() => readCustodyState(page), (s) => Boolean(s?.ok && (s.policeOrder.cooling === true || /\d+s/.test(s.policeOrder.cdText ?? ""))), { timeoutMs: 2_000, pollMs: 100, label: "b04-surrender-cooldown-on", log: false });
            if (coolOn.ok) {
              coolingSeenLocal = true;
              const cdStart = Date.now();
              const coolOff = await pollUntil(() => readCustodyState(page), (s) => Boolean(s?.ok && (s.policeOrder.cooling === false || s.player.surrendered === true)), { timeoutMs: 12_500, pollMs: 250, label: "b04-surrender-cooldown-off", log: false });
              cooldownMsLocal = Date.now() - cdStart;
              void coolOff;
            } else {
              coolingSeenLocal = false;
              await page.waitForTimeout(10_500).catch(() => undefined);
            }
            coolingSeen = coolingSeenLocal;
            cooldownMs = cooldownMsLocal;
            // 反悔冲刺 + 10s 冷却期间 B 段 GM 巡警会巡逻出 40m 感知范围（实测最近警距 83.8m），
            // 按产品 GM 规则重新在面前构造可感知警力前置（仅 setup），再按 Q 等真实接近/上铐。
            const beforeQ2 = await readCustodyState(page);
            const nearBefore = beforeQ2?.nearestPoliceDist ?? null;
            if (!(typeof nearBefore === "number" && nearBefore <= 8)) {
              await gmClearBots(page).catch(() => undefined);
              await page.waitForTimeout(200).catch(() => undefined);
              const anchor = await spawnTrackedBots(page, "police", 2, { freeze: false })
                .catch((e) => ({ ok: false, spawned: [], reason: String(e?.message ?? e) }));
              const anchored = await waitCustody(page, (s) => s.nearestPoliceDist !== null && s.nearestPoliceDist <= 20,
                { timeoutMs: 3_000, pollMs: 150, label: "b04-cuff-cops-reanchored" });
              summary.gm.push({ action: "reanchorBots(police×2)", ok: anchor.ok, beforeDist: nearBefore,
                dist: anchor.spawned?.[0]?.dist ?? null, nearestAfter: anchored.state?.nearestPoliceDist ?? null, reason: anchor.reason ?? null });
            }
            // 再次 Q 举手 → 等 AI 上铐
            const q2 = await pressSurrenderKey(page, { testInfo, reason: `${CASE_ID}-q-surrender-2` });
            const surr2 = await waitCustody(page, (s) => Boolean(s.player.surrendered === true && s.policeOrder.role === "criminal"
              && (s.policeOrder.surrendered === true || /放下手|附近有警员/.test(s.policeOrder.promptText))), { timeoutMs: 2_800, pollMs: 100, label: "b04-surrendered-2" });
            if (surr2.ok) {
              finalSurr = { ...surrInfo, ok: true, via: q2.via, qOk: q2.ok, hud: { role: surr2.state?.policeOrder?.role ?? null, active: surr2.state?.policeOrder?.active === true, surrendered: surr2.state?.policeOrder?.surrendered === true, guarded: surr2.state?.policeOrder?.guarded === true, prompt: surr2.state?.policeOrder?.promptText ?? "", key: surr2.state?.policeOrder?.key ?? "" } };
            }
            if (surr2.ok) {
              seq = await watchCuffSequence(page, { timeoutMs: 22_000, pollMs: 150 });
              cuffState = seq.last ?? (await readCustodyState(page));
            }
          } else if (mode === "cuffed") {
            const arWait = await waitCustody(page, (s) => s.arrest.panelVisible === true, { timeoutMs: 4_000, pollMs: 150, label: "b04-arrest-panel-shown" });
            cuffState = arWait.state ?? (await readCustodyState(page));
          } else {
            // held：仍举手未被铐（可能 rooted 或未被 AI 识别）；继续观察上铐
            seq = await watchCuffSequence(page, { timeoutMs: 18_000, pollMs: 150 });
            cuffState = seq.last ?? (await readCustodyState(page));
            if (cuffState?.player?.cuffed) mode = "cuffed";
          }
          if (cuffState?.player?.cuffed && cuffState?.arrest?.panelVisible !== true) {
            // 输入门禁 clearOcclusion 会关掉举手期间弹出的 arrest 面板；产品自身允许被铐者按 Q 重新打开，不改断言口径。
            await pressSurrenderKey(page, { testInfo, reason: `${CASE_ID}-reopen-arrest` });
            const reopen = await waitCustody(page, (s) => s.arrest.panelVisible === true,
              { timeoutMs: 6_000, pollMs: 150, label: "b04-arrest-panel-reopened" });
            cuffState = reopen.state ?? (await readCustodyState(page));
          }
          if (cuffState?.player?.cuffed) {
            await shot(page, testInfo, "05-cuffed-arrest-panel.png", "上铐完成后的逮捕令面板（警方勒令投降）");
          } else {
            await shot(page, testInfo, "05-cuffed-arrest-panel.png", "上铐未完成现场（失败取证）");
          }
          const arrest = cuffState?.arrest ?? null;
          const arrestOk = Boolean(arrest?.panelVisible && /警方勒令投降/.test(arrest.title ?? "") && arrest.surrender?.present && arrest.bribe?.present && /戴上手铐|别乱动/.test(arrest.copy ?? ""));

          // 汇总 0274 反悔窗口
          const cuffedAfterSprint = afterSprint?.player?.cuffed === true;
          const escapedOk = mode === "escaped" && afterSprint?.player?.surrendered === false && !cuffedAfterSprint && (wState.wDelta > 0.1 || wState.actorCuffing === false);
          const cuffedModeOk = mode === "cuffed" && cuffState?.player?.cuffed === true;
          escape = {
            mode, ok: Boolean(escapedOk || cuffedModeOk), cuffedFinal: cuffState?.player?.cuffed === true,
            w: wState, sprint: {
              delta: Math.round(sprintDelta * 100) / 100,
              surrenderedAfter: afterSprint?.player?.surrendered === true,
              cuffedAfter: cuffedAfterSprint,
              hud: { role: afterSprint?.policeOrder?.role ?? null, cooling: afterSprint?.policeOrder?.cooling === true, prompt: afterSprint?.policeOrder?.promptText ?? "", cd: afterSprint?.policeOrder?.cdText ?? "" },
              samples: sprintSamples.slice(0, 12),
            },
            coolingSeen, cooldownMs: cooldownMs ?? null,
            rule: mode === "escaped" ? "源码 movement.ts:515 冲刺打断举手→surrendered=false 进入 10s 冷却，未上铐"
              : mode === "cuffed" ? "被铐/正在上铐（rooted）或巡警先完成上铐，保持被铐（记录实际结果）"
                : "未进入可判定结果",
          };
          summary.observed.escape = escape;
          if (escape.ok) {
            summary.rows[ROW_ESCAPE] = {
              status: "executed", mode: escape.mode,
              wDelta: wState.wDelta, surrenderedAfterW: wState.surrenderedAfterW, cuffedAfterW: wState.cuffedAfterW,
              sprintDelta: escape.sprint.delta, surrenderedAfterSprint: escape.sprint.surrenderedAfter,
              cuffedAfterSprint, coolingSeen, cooldownMs: escape.cooldownMs, rule: escape.rule,
            };
            addStep(testInfo, `${ROW_ESCAPE} 举手后反悔窗口内逃跑`, "passed",
              `结果分支=${escape.mode}；W 慢走位移=${wState.wDelta}m（投降=${wState.surrenderedAfterW} 被铐=${wState.cuffedAfterW} 上铐读条=${wState.actorCuffing ? "是" : "否"}）；Shift+W 冲刺位移=${escape.sprint.delta}m（投降=${escape.sprint.surrenderedAfter} 被铐=${cuffedAfterSprint} HUD冷=${escape.sprint.hud.cooling ? "是" : "否"} ${escape.sprint.hud.cd || ""}）；规则=${escape.rule}`);
          } else {
            markSkipped(testInfo, ROW_ESCAPE, "state", `反悔窗口结果不可判定（mode=${escape.mode} W位移=${wState.wDelta} 投降=${wState.surrenderedAfterW} 被铐=${cuffedAfterSprint}）`);
          }

          // 汇总 0273 举手→上铐
          const seqMinDist = seq?.minDist ?? Math.min(
            ...[...wSamples, ...sprintSamples].map((x) => x.dist).filter((d) => typeof d === "number"),
          );
          const seqCuffSeen = Boolean(seq?.policeCuffSeen || wState.actorCuffing
            || [...wSamples, ...sprintSamples].some((x) => x.policeCuff)
            || (cuffState?.chars ?? []).some((c) => c.action?.method === "cuff"));
          const cuffOk = Boolean(finalSurr.ok && cuffState?.player?.cuffed === true && cuffState?.player?.surrendered === true);
          const approachOk = Boolean(typeof seqMinDist === "number" && seqMinDist <= 4.2 && seqCuffSeen);
          const hudSurrOk = Boolean(finalSurr.hud && finalSurr.hud.role === "criminal"
            && (finalSurr.hud.surrendered === true || /放下手|附近有警员/.test(finalSurr.hud.prompt)));
          cuff = {
            surrendered: finalSurr, approach: { minDist: seqMinDist ?? null, cuffSeen: seqCuffSeen, samples: seq?.samples?.length ?? 0 },
            cuffed: cuffState?.player?.cuffed === true, stillSurrendered: cuffState?.player?.surrendered === true,
            arrest: arrest ? { panelVisible: arrest.panelVisible, title: arrest.title, copy: arrest.copy, countdown: arrest.countdown, surrender: arrest.surrender, bribe: arrest.bribe } : null,
            arrestOk, ok: Boolean(hudSurrOk && approachOk && cuffOk && arrestOk),
          };
          summary.observed.cuff = cuff;
          if (!finalSurr.ok || !cuffState?.player?.cuffed) {
            markSkipped(testInfo, ROW_CUFF, "state", `举手/上铐未完成（surrendered=${finalSurr.surrendered} cuffed=${cuffState?.player?.cuffed} approachMin=${seqMinDist ?? "无"} cuffSeen=${seqCuffSeen}）`);
          } else {
            summary.rows[ROW_CUFF] = {
              status: "executed",
              surrendered: true, hud: finalSurr.hud, minDist: seqMinDist ?? null, cuffActionSeen: seqCuffSeen,
              cuffed: true, arrestPanel: arrest?.panelVisible === true, arrestTitle: arrest?.title ?? null,
              arrestCopy: arrest?.copy ?? null, surrenderBtn: arrest?.surrender ?? null, bribeBtn: arrest?.bribe ?? null,
              ok: cuff.ok,
            };
            addStep(testInfo, `${ROW_CUFF} Q举手后巡警接近上铐`, cuff.ok ? "passed" : "failed",
              `举手=${finalSurr.surrendered ? "是" : "否"}（HUD role=${finalSurr.hud?.role ?? "无"} suppressed=${finalSurr.hud?.surrendered ? "是" : "否"} prompt=${finalSurr.hud?.prompt || "无"}）；接近最小警距=${seqMinDist ?? "无"}m；上铐读条=${seqCuffSeen ? "见" : "无"}；被铐=${cuffState?.player?.cuffed ? "是" : "否"}；逮捕令面板=${arrest?.panelVisible ? "可见" : "不可见"}（title=${arrest?.title ?? "无"} copy=${(arrest?.copy ?? "").slice(0, 40)} 投降按钮=${arrest?.surrender?.present ? "有" : "无"} 贿赂按钮=${arrest?.bribe?.present ? "有" : "无"}）；原因=${cuff.ok ? "无" : `hud=${hudSurrOk} approach=${approachOk} cuff=${cuffOk} arrest=${arrestOk}`}`);
          }
        }
      }
    } finally {
      try {
        const cleanup = await cleanupCustody(page, { testInfo, reason: `${CASE_ID}-cleanup` });
        // 产品被捕后走投降/重生离开城市：GM 人口与锁血恢复必须在有 active server 的城市态执行，
        // 故先等产品场景就绪（waitCustody），离开则用 travel.go 重进 roam，再按基线恢复。
        const sceneWait = await waitCustody(page, (s) => Boolean(s.ok), { timeoutMs: 20_000, pollMs: 250, label: "b04-cleanup-scene-ready" });
        let stEnd = sceneWait.state ?? (await readCustodyState(page));
        let reenter = null;
        if ((botsPopChanged || godGuard) && (stEnd?.ok !== true || stEnd.locKind !== "city")) {
          reenter = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, testInfo, why: `${CASE_ID}-cleanup-restore` });
          stEnd = await readCustodyState(page);
        }
        let popRestore = null;
        if (botsPopChanged) {
          const target = botsPopBefore === false ? false : true;
          const r = await gmSetMiamiPopulation(page, "bots", target).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          popRestore = { ok: r?.ok === true, target, error: r?.error ?? null };
          await page.waitForTimeout(250).catch(() => undefined);
        }
        let guardRestore = null;
        if (godGuard) guardRestore = await restoreGodGuard(page, godGuard, { why: CASE_ID }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        summary.observed.cleanup = { ...cleanup, reenter: reenter ? { ok: reenter.ok === true, reason: reenter.reason ?? null } : null,
          finalState: { ok: stEnd?.ok === true, locId: stEnd?.locId ?? null, locKind: stEnd?.locKind ?? null, identity: stEnd?.identity ?? null, cuffed: stEnd?.player?.cuffed ?? null }, popRestore, guardRestore };
        const cleanupOk = Boolean(stEnd?.ok === true && stEnd.identity === "civilian"
          && (!popRestore || popRestore.ok === true) && (!guardRestore || guardRestore.ok === true));
        addStep(testInfo, "Z 收尾清理", cleanupOk ? "passed" : "failed",
          `身份=${stEnd?.identity ?? "未知"}；位置=${stEnd?.locId ?? "无"}；清刷敌=${cleanup.bots?.ok === true ? "完成" : "异常"}；重进城市场景=${reenter ? (reenter.ok ? "完成" : `异常(${reenter.reason ?? "unknown"})`) : "无需"}；人口恢复=${popRestore ? (popRestore.ok ? `bots=${popRestore.target}` : `异常(${popRestore.error ?? "unknown"})`) : "无需"}；锁血恢复=${guardRestore ? (guardRestore.ok ? `基线=${guardRestore.before}→${guardRestore.after}` : `异常(${guardRestore.reason ?? "unknown"})`) : "无需"}`);
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
        summary.observed.cleanup = { error: String(err?.message ?? err).slice(0, 160) };
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // 已执行行硬断言
    if (summary.rows[ROW_SHOUT]?.status === "executed") {
      expect(Boolean(shoutA?.ok && shoutA.hud.role === "officer" && shoutA.hud.active && Number(shoutA.shout.until ?? 0) > Number(shoutA.shout.now ?? 0)),
        `巡警端应出现喊话底栏激活与喊话加成（hud=${JSON.stringify(shoutA?.hud ?? null)} until=${shoutA?.shout?.until ?? "无"} now=${shoutA?.shout?.now ?? "无"} via=${shoutA?.via ?? "无"}）`).toBe(true); // A1
      expect(Boolean(shoutA?.marker && /放下武器|举手/.test(shoutA.marker.bubble) && String(shoutA.marker.speaker) === String(shoutA?.playerId)),
        `巡警端世界喊话标记应指向喊话者并显示「放下武器，举手弃权」（marker=${JSON.stringify(shoutA?.marker ?? null)} playerId=${shoutA?.playerId ?? "无"} all=${JSON.stringify(shoutA?.markersAll ?? [])}）`).toBe(true); // A2
      expect(Boolean(shoutA?.target?.surrendered === true),
        `被喊话的目标应指向最近可见红名并进入投降（target=${JSON.stringify(shoutA?.target ?? null)}）`).toBe(true); // A3
      expect(Boolean(shoutB?.ok && shoutB.hud.role === "criminal" && /举手|放下武器|投降/.test(shoutB.hud.prompt) && shoutB.marker && /放下武器|举手/.test(shoutB.marker.bubble)),
        `劫匪端应出现被喊话 HUD 提示与巡警喊话标记（hud=${JSON.stringify(shoutB?.hud ?? null)} marker=${JSON.stringify(shoutB?.marker ?? null)} copId=${shoutB?.copId ?? "无"} reason=${shoutB?.reason ?? ""}）`).toBe(true); // A4
    }
    if (summary.rows[ROW_CUFF]?.status === "executed") {
      expect(Boolean(cuff?.surrendered?.ok && cuff.surrendered.surrendered === true && cuff.surrendered.hud && cuff.surrendered.hud.role === "criminal"
        && (cuff.surrendered.hud.surrendered === true || /放下手|附近有警员/.test(cuff.surrendered.hud.prompt))),
        `劫匪按 Q 后应进入举手投降并显示投降/监管提示（surr=${JSON.stringify(cuff?.surrendered ?? null)}）`).toBe(true); // A5
      expect(Boolean(cuff?.approach?.cuffSeen === true && typeof cuff?.approach?.minDist === "number" && cuff.approach.minDist <= 4.2),
        `AI 巡警应接近到上铐距离并出现上铐读条（approach=${JSON.stringify(cuff?.approach ?? null)}）`).toBe(true); // A6
      expect(Boolean(cuff?.cuffed === true && cuff?.stillSurrendered === true && cuff?.arrestOk === true),
        `上铐后应为 cuffed/surrendered 且弹出 arrest 逮捕令（警方勒令投降，含投降/贿赂按钮与文案）（cuffed=${cuff?.cuffed} surrendered=${cuff?.stillSurrendered} arrest=${JSON.stringify(cuff?.arrest ?? null)}）`).toBe(true); // A7
    }
    if (summary.rows[ROW_ESCAPE]?.status === "executed") {
      const m = escape?.mode;
      expect(Boolean(escape?.ok && (m === "escaped" || m === "cuffed")
        && (m === "cuffed"
          ? escape.cuffedFinal === true
          : (escape.w.surrenderedAfterW === true && escape.sprint.surrenderedAfter === false && escape.sprint.cuffedAfter === false))),
        `举手后反悔窗口应记录实际结果：W 慢走（不打断举手）后 Shift+W 冲刺退出投降进入冷却（escaped），或被巡警先上铐（cuffed）保持被铐（escape=${JSON.stringify({ mode: escape?.mode, w: escape?.w ? { delta: escape.w.wDelta, surrendered: escape.w.surrenderedAfterW, cuffed: escape.w.cuffedAfterW, actorCuffing: escape.w.actorCuffing } : null, sprint: escape?.sprint ? { delta: escape.sprint.delta, surrendered: escape.sprint.surrenderedAfter, cuffed: escape.sprint.cuffedAfter, hud: escape.sprint.hud } : null, coolingSeen: escape?.coolingSeen, ok: escape?.ok })}）`).toBe(true); // A8
    }

    if (skippedRows.length) {
      void (`data-precondition: 存在未执行行（${skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常或过小 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]); // A9
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A10
    expect(skippedRows, `全部业务行应已执行（skippedRows=${JSON.stringify(skippedRows)}）`).toEqual([]); // 多行守卫
  });
});

// [全 skip 零容忍] 场景初始化失败时用产品 travel.go 重新构造一次（force+ensureOnFoot），仍失败按硬失败抛错，不再 test.skip 落地。
const initTestEnv = async (page, target, opts = {}) => {
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    const retry = await initTestEnvRaw(page, target, { ...(opts ?? {}), force: true, ensureOnFoot: true, why: `${opts?.why ?? "env-init"}:retry` })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    res = { ...retry, firstFailure: res?.reason ?? null, retryAttempted: true };
  }
  return res;
};
