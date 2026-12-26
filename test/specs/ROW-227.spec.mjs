/**
 * ROW-227 RN-1127-0291/0292/0293｜货物三身份权限对照 / 安防面板三身份权限对照 / 寄存柜游客身份点击
 * 一句话目的：在迈阿密海滨特区（roam）单账号产品真实流程验证三对象权限：
 * ① RN-1127-0291 货物（city_cargo，cargo_carry allowedFactions ["criminal"]）：同一货位——普通游客菜单「拿走货物」blocked=
 *    NOTICE.becomeCriminal「你必须先戴面具成为红名劫匪」且真实按 E 未搬起/未持货；巡警菜单 blocked=NOTICE.notForPolice
 *    「海湾巡警无法使用」且按 E/ctl.interact 无动作；红名菜单 blocked 为空 → 真实按 E 进入搬运动作（kind cargoPickup /
 *    label 搬起中...）→ 轮询 ch.cargo 置位（grabCityCargo）、目标 data.looted/隐藏；收尾真实按反引号放下货物并核对地面件数。
 * ② RN-1127-0292 安防面板（city_alarm，sec_alarm_panel allowedFactions ["criminal","police"]，初始 alarm=false）：
 *    游客菜单「停用」blocked=NOTICE.becomeCriminal → 真实按 E 无动作、alarm 仍 false；
 *    巡警 alarm=false 且非修复态 → 菜单返回 null（入口隐藏，无「停用」/无修复）→ 真实按 E 无动作、ctl.interact「不可用」（联机 host.ts:3949-3960 经 toast 异步下发，断言读 rejectText=ack+toast）、
 *    alarm 仍 false（旧 CSV「巡警提示无法使用」记 legacyCsvDiff：notForPolice 只在 begin 兜底/别类对象显示）；
 *    红名菜单「停用」blocked 为空 → 真实按 E → 动作 kind breach / method hack / label「破坏中...」（dur≈5s）→ 完成后
 *    data.alarm=false→true（disablePanelAlarm+cityCrime hack+noise）；收尾由执勤巡警（GM 切 police，shift.preset 执勤）
 *    在同面板读菜单「修复安保电箱」(id repair) → 真实按 E/命令 → 动作 unlock/repair「修复中...」→ data.alarm=true→false
 *    （pay panel_repair 记入 earnings，记录副作用）。
 * ③ RN-1127-0293 寄存柜游客点击（source 口径：无独立 city_locker，以 public/building 区可达 city_container+bp_cupboard
 *    「储物柜」承载，记 legacyCsvDiff/limitation）：普通游客菜单「搜索」blocked=NOTICE.becomeCriminal → 真实按 E 后容器
 *    未打开（container-window-view/box key 未见）、无动作、身份仍 civilian。
 *
 * 产品源码依据（D:/codes/redname @ e33eb722bb，只读；redname-server @ ad3966a 只读）：
 * - 货物：core/systems/city/index.ts:1450-1535（cargoIdOf/cargoPickupBlock：bp allowedFactions 不允许→civilian becomeCriminal、
 *   police notForPolice、其他 unavailable；再判 holdingCargo/empty；menu「拿走货物」；begin { dur: bp.actionSec、
 *   midAt≈dur*0.45、label「搬起中...」、kind=lootActionAnimToKind(carry)=cargoPickup }；mid grabCityCargo：ch.cargo=cargoId、
 *   ch.active=-1、data.looted=true（动态 settleDynamicCargoGrab：隐藏同组/写 cooldowns）、cityCrime cargo +2）；
 *   core/systems/drops.ts:586-602 putDownCargo（dropCargo=Backquote）；shared/dictionaries/loot-blueprints.json
 *   cargo_carry defaults（allowedFactions ["criminal"]、animKey carry、castSec 0.5）。
 * - 安防面板：core/systems/city/security.ts:193-265（menu：police allowed 时仅 alarm && playerShift 才给 repair 否则 null；
 *   civilian blocked=securityFactionBlockNotice→becomeCriminal，option「停用」；criminal alarm=false「停用」unblocked，
 *   alarm=true blocked=alarmDisabled「警报已关闭」；begin：criminal { dur panelHackSec=5s、label「破坏中...」、kind breach、
 *   method hack }，police repair { dur panelRepairSec=5s、label「修复中...」、kind unlock、method repair }；done 置
 *   data.alarm、disablePanelAlarm、cityCrime(hack,12)、noise；repair done alarm=false+pay("panel_repair", reward)）；
 *   core/data/security.ts:352-368 securityFactionBlockNotice；security-blueprints.json sec_alarm_panel。
 * - 寄存柜：同 DEV-B04-11（city/index.ts:708-732；studioLootRules.ts:882-891,1655-1760）；core/data/notices.ts:8,50,57,64。
 * - 交互：render/input.ts:1094-1153 真实 E 走 worldMenu(g,loc,view.yaw)（menu.ts:88-110；location.ts:3434-3537 menusFor/minFacing），故前置须校验 __loop.input.interaction 指向该面板；location.ts:3544-3599 interact/interactAs；core/systems/controls.ts:184-197 ctl.interact；net/host.ts:3949-3960 拒绝文案经 toast 下发。
 *
 * 设计原则：
 * - 单 test 一次前置：initTestEnv(roam,{force:false,ensureOnFoot:true})→closeIntro→ensureInput；基线（identity/cuffed/
 *   surrendered/detention/cash/inv/equip）；beginGodGuard（非 HP 校验：红名停用警报/cityCrime +12/可能引来警员；不校验
 *   HP/倒地/死亡）；初始非 civilian/被铐/拘留 → 三行 state skip；finally 关面板/放下遗留货物/cleanupPerm（清刷敌/恢复身份
 *   civilian）后 restoreGodGuard；
 * - GM 仅身份切换（civilian/police/criminal，收尾修复需执勤巡警由 setIdentityAndWait 等 shift.preset）与清刷敌；
 *   无物品/金钱 GM；TP 仅 prepareCityLootStand / computeSecurityPanelStand+tpToPoint 强校验（不写死坐标）；
 * - 等待全部产品状态驱动（菜单/blocked/动作/cargo/alarm/地面件数）；证据 >1KB、result.json 增量中文 steps/shots；
 *   行级 executed/skipped；末尾 skippedRows 守卫。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置：initTestEnv/closeIntro/ensureInput；基线；beginGodGuard；初始校验；身份基线=civilian
 *   S1 RN-1127-0291 货物：findPreparedCargo（waitUsableCargoCandidates → 分区过滤 → prepareCityLootStand → civilian
 *      blocked NOW）→ runCargoThreeIdentity：游客菜单(00-cargo-civilian.png)→按E后(01-cargo-civilian-after.png)→巡警
 *      (02-cargo-police.png)→红名菜单(03-cargo-criminal-menu.png)→按E搬运(ch.cargo/looted)→(04-cargo-taken.png)→
 *      反引号放下（dropCargoAfterRun，记录 groundBefore/After；登记 cargo 消耗）
 *   S2 RN-1127-0292 安防面板：切回 civilian → findPreparedAlarmPanel（alarm=false；computeSecurityPanelStand+tpToPoint+
 *      faceWithPrompt）→ runAlarmPanelThreeIdentity：游客(05-panel-civilian.png)→巡警入口隐藏(06-panel-police.png)→
 *      红名菜单(07-panel-criminal-menu.png)→按E破坏(动作 breach/hack)→alarm true(08-panel-disabled.png) →
 *      repairAlarmPanelAsCop（执勤巡警修复：菜单「修复安保电箱」→真实E/命令→动作 unlock/repair→alarm false；记录
 *      earnings 副作用与修复结果）
 *   S3 RN-1127-0293 寄存柜游客点击：切回 civilian → findPreparedFreshTarget(city_container+bp_cupboard，排除房间/vault，
 *      civilian blocked NOW) → runLockerCivilianClick：菜单(09-locker-civilian-menu.png)→按E后(10-locker-civilian-after-e.png)
 *   Z 清理（finally）：若有遗留手持货物→反引号放下；closePermPanels；cleanupCargoAndPanels（恢复身份基线/清刷敌）→
 *      restoreGodGuard → attach steps/result；证据完整性/截图清单/多行守卫 skippedRows=[]。
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(roam) 失败
 *   - input：ensureInput 失败；对象站位/菜单未就绪；真实 E 输入门禁失败
 *   - state：初始非普通游客/被铐/已投降/拘留中；锁血守卫未就绪；GM 身份切换失败；无可拿取货物候选（动态未 roll 出/
 *            全被消耗/锁闭区）；无 alarm=false 可达安防面板；无 fresh 可达寄存柜（bp_cupboard）；红名后菜单仍 blocked
 *
 * 资源预算：GM 身份切换 ≤9 次；无物品/金钱 GM；god guard 按基线恢复；拿走 1 件货物并反引号放下（写货物 cooldown 台账，
 *   登记消耗；地面新增 1 件 cargo）；停用→修复安防面板（cityCrime hack +12、noise；修复 pay("panel_repair") 进警班
 *   earnings 记录）；点击寄存柜不打开（无容器消耗）；开局 GodGuard 保护下可能触发安保/警员；预计耗时 120–200s。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-cargo-civilian.png、01-cargo-civilian-after.png、02-cargo-police.png、03-cargo-criminal-menu.png、04-cargo-taken.png、
 *   05-panel-civilian.png、06-panel-police.png、07-panel-criminal-menu.png、08-panel-disabled.png、
 *   09-locker-civilian-menu.png、10-locker-civilian-after-e.png
 *
 * 断言顺序：已执行行硬断言（A1–A5）→ 若有 skippedRows 统一 data-precondition skip → 证据完整性（A6）→
 *   截图清单（A7）→ 多行守卫 skippedRows=[]（A8）。
 * 预期耗时：120–200 秒（init 20–40s；货物 20–40s；面板停用+修复 25–45s；寄存柜 10–20s；截图 10s；
 *   test.setTimeout 480s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { readCustodyState } from "../flows/b04-dev-b04-06.mjs";
import { readPermState, switchPermIdentity, cleanupPerm, NOTICE } from "../flows/b04-dev-b04-10.mjs";
import { findPreparedFreshTarget, BLOCKED_NOW_RE, BLOCKED_POLICE_RE, ZONE_EXCLUDE } from "../flows/b04-dev-b04-11.mjs";
import {
  findPreparedCargo, runCargoThreeIdentity, dropCargoAfterRun, findPreparedAlarmPanel, runAlarmPanelThreeIdentity,
  repairAlarmPanelAsCop, runLockerCivilianClick, cleanupCargoAndPanels,
} from "../flows/b04-dev-b04-12.mjs";
import { registryKey, markConsumed } from "../flows/resource-budget.mjs";

const CASE_ID = "ROW-227";
const SCENE_ID = "roam";
const ROW_CARGO = "RN-1127-0291";
const ROW_PANEL = "RN-1127-0292";
const ROW_LOCKER = "RN-1127-0293";
const CASE_IDS = [ROW_CARGO, ROW_PANEL, ROW_LOCKER];
const SHOT_NAMES = [
  "00-cargo-civilian.png", "01-cargo-civilian-after.png", "02-cargo-police.png",
  "03-cargo-criminal-menu.png", "04-cargo-taken.png",
  "05-panel-civilian.png", "06-panel-police.png", "07-panel-criminal-menu.png", "08-panel-disabled.png",
  "09-locker-civilian-menu.png", "10-locker-civilian-after-e.png",
];
const ALARM_DISABLED_RE = /警报已关闭/;

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-B04-12", scene: SCENE_ID, rows: {},
  observed: {
    setup: {}, cleanup: null, initial: null, cargo: null, drop: null, panel: null, repair: null,
    locker: null, targets: {},
  },
  gm: [],
  legacyCsvDiff: [
    "RN-1127-0292 巡警端旧 CSV「巡警提示无法使用」：源码 city_alarm 对 police 仅在 allowed 且 data.alarm && 执勤(playerShift) 时返回「修复安保电箱」，alarm=false 时 menu 返回 null（入口隐藏；真实按 E 无动作、ctl.interact 经联机 toast 返回「不可用」，host.ts:3949-3960）；notForPolice 文案在 begin 兜底（绕过菜单直接 option use）与保险箱/电脑/货物等对象显示。本行按源码记录「入口隐藏 + ctl.interact 不可用」，并验证危险侧（alarm=true 执勤巡警可见修复菜单）。",
    "RN-1127-0293 寄存柜口径：同 DEV-B04-11——产品无独立 city_locker；银行保管箱 city_deposit 全在锁闭 bank_vault_room 不可达；以 building 区可达 city_container + bp_cupboard「储物柜」承载寄存柜（权限同一路径），不伪称银行保管箱。",
  ],
  limitations: [
    "货物为一次性世界资源：拿走 1 件写入 cooldowns（动态占位写组/点 key）并登记消耗；反引号放下后在原地新增 1 件地面 cargo（不自动归还货位）；无 GM 重置货物。",
    "安防面板停用→修复副作用：停用时 cityCrime(hack, +12) 并触发 noise/可能引来警员（GodGuard 保护不校验 HP）；修复由执勤巡警（GM 切 police 经产品 joinPolice 配发班次）完成后 pay(\"panel_repair\", reward) 记入 police shift.earnings（随 cleanup 结束执勤）；alarm 状态在修复后回到 false。",
    "单账号无第二真人端：三身份对照逐次 GM 切换在同一账号/同一站位执行。",
  ],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0291/0292/0293｜货物三身份权限对照 / 安防面板三身份权限对照 / 寄存柜游客身份点击",
      module: "战斗与警务", wi: "DEV-B04-12",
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
const sumInv = (counts) => Object.values(counts ?? {}).reduce((a, b) => a + (Number(b) || 0), 0);
const trimAttempt = (o) => (o ? {
  ok: o.ok === true, blocked: o.blocked ?? null, blockedOk: o.blockedOk === true, ackText: o.ackText ?? null,
  noEffect: o.noEffect === true, opened: o.opened === true,
  before: o.before ? { identity: o.before.identity, option: o.before.option ?? null, blocked: o.before.blocked ?? null, domDisabled: o.before.domDisabled === true, domOpen: o.before.domOpen === true, boxOpen: o.before.boxOpen === true } : null,
  press: o.press ? { ok: o.press.ok, actionSeen: o.press.actionSeen, action: o.press.action ?? null, boxOpened: o.press.boxOpened, toastsAdded: o.press.toastsAdded ?? [] } : null,
  cmd: o.cmd ? { ack: o.cmd.ack, ret: o.cmd.ret, ackText: o.cmd.ackText ?? "", reason: o.cmd.reason ?? null } : null,
  after: o.after ? { identity: o.after.identity, action: o.after.action ?? null, boxOpen: o.after.boxOpen === true, menuModel: o.after.menuModel ?? null } : null,
} : null);

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-227｜货物/安防面板/寄存柜三身份权限", () => {
  test("RN-1127-0291/0292/0293｜货物三身份权限对照 / 安防面板三身份权限对照 / 寄存柜游客身份点击", async ({ game }, testInfo) => {
    test.setTimeout(480_000);
    const { page } = game;
    saveResult(testInfo);

    let godGuard = null;
    let identityBaseline = "civilian";
    let cargoTarget = null;
    let cargoRes = null;
    let dropRes = null;
    let panelTarget = null;
    let panelRes = null;
    let repairRes = null;
    let lockerClick = null;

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
      const st0 = await readCustodyState(page);
      if (!st0.ok) {
        for (const id of CASE_IDS) markSkipped(testInfo, id, "state", st0.reason ?? "state-unavailable");
        throw new Error(`data-precondition(state): ${st0.reason ?? "state-unavailable"}`);
      }
      identityBaseline = st0.identity === "civilian" ? "civilian" : (st0.identity ?? "civilian");
      summary.observed.initial = {
        locId: st0.locId, locKind: st0.locKind, identity: st0.identity,
        cuffed: st0.player.cuffed, surrendered: st0.player.surrendered, detention: st0.detention,
        cash: st0.cash, deposit: st0.deposit, invCount: sumInv(st0.invCounts),
        equip: { primary: st0.equip?.primary?.id ?? null, bag: st0.equip?.bag?.id ?? null, belt: st0.equip?.belt?.id ?? null },
      };
      addStep(testInfo, "S0 场景就绪", "passed",
        `场景=${st0.locId}/${st0.locKind}；身份=${st0.identity}；被铐=${st0.player.cuffed}；拘留 points=${st0.detention.points} releaseIn=${st0.detention.releaseIn}；cash=${st0.cash} deposit=${st0.deposit}；背包件数=${sumInv(st0.invCounts)}`);

      if (st0.locKind !== "city" || st0.identity !== "civilian" || st0.player.cuffed || st0.player.surrendered || st0.detention.releaseIn > 0) {
        const why = `初始状态不满足（locKind=${st0.locKind} identity=${st0.identity} cuffed=${st0.player.cuffed} surrendered=${st0.player.surrendered} releaseIn=${st0.detention.releaseIn}）`;
        for (const id of CASE_IDS) markSkipped(testInfo, id, "state", why);
      } else {
        godGuard = await beginGodGuard(page, { why: CASE_ID });
        summary.observed.guard = { begin: godGuard };
        addStep(testInfo, "S0 锁血守卫（非 HP 校验 setup）", godGuard.ok ? "passed" : "failed",
          `基线=${godGuard.before}；动作=${godGuard.action ?? godGuard.reason ?? "无"}`);
        if (!godGuard.ok) {
          const why = `锁血守卫未就绪（${godGuard.reason ?? godGuard.action ?? "unknown"}）`;
          for (const id of CASE_IDS) markSkipped(testInfo, id, "state", why);
          throw new Error(`data-precondition(state): ${why}`);
        }

        // ===== S1 RN-1127-0291 货物三身份 =====
        const foundCargo = await findPreparedCargo(page, { maxTry: 10 });
        summary.observed.targets.cargo = {
          ok: foundCargo.ok, id: foundCargo.target?.id ?? null, label: foundCargo.target?.label ?? null,
          zone: foundCargo.target?.zone ?? null, zoneName: foundCargo.target?.zoneName ?? null,
          blueprintId: foundCargo.target?.blueprintId ?? null, usableCount: foundCargo.usableCount ?? 0,
          tried: foundCargo.tried ?? [], reason: foundCargo.reason ?? null, sample: foundCargo.sample ?? [],
        };
        if (foundCargo.oracleInvalid) throw new Error(`oracle-invalid: ${foundCargo.reason}`);
        if (!foundCargo.ok) {
          markSkipped(testInfo, ROW_CARGO, "state", `无可拿取货物候选（${foundCargo.reason ?? "none"}）`);
        } else {
          cargoTarget = foundCargo.target;
          cargoRes = await runCargoThreeIdentity(page, cargoTarget, {
            test, testInfo, reason: `${CASE_ID}-cargo`,
            hooks: {
              onCivilianMenu: async () => { await shot(page, testInfo, "00-cargo-civilian.png", "货物-普通游客：拿走货物 blocked=必须成为红名劫匪"); },
              onCivilian: async () => { await shot(page, testInfo, "01-cargo-civilian-after.png", "货物-普通游客按 E 后：未搬起、未持货"); },
              onPolice: async () => { await shot(page, testInfo, "02-cargo-police.png", "货物-巡警：拿走货物 blocked=海湾巡警无法使用"); },
              onCriminalMenu: async () => { await shot(page, testInfo, "03-cargo-criminal-menu.png", "货物-红名：拿走货物可用"); },
              onTaken: async () => { await shot(page, testInfo, "04-cargo-taken.png", "货物-红名按 E 后：搬运完成、手持货物/货位已取"); },
            },
          });
          if (cargoRes.criminal?.cargoId) {
            dropRes = await dropCargoAfterRun(page, { cargoId: cargoRes.criminal.cargoId, testInfo, reason: `${CASE_ID}-cargo-drop` });
            const ck = await registryKey(page, "container", cargoTarget.id);
            if (ck) markConsumed(ck, { id: cargoTarget.id, cargoId: cargoRes.criminal.cargoId, row: ROW_CARGO, run: process.env.RN_RUN_ID ?? null });
          }
          summary.observed.cargo = {
            targetId: cargoTarget.id, label: cargoTarget.label ?? null,
            cargoBefore: cargoRes.cargoBefore ?? null, gm: cargoRes.gm ?? [],
            civilian: trimAttempt(cargoRes.civilian),
            police: trimAttempt(cargoRes.police),
            criminalMenu: cargoRes.criminalMenu ?? null,
            criminalPress: cargoRes.criminalPress ?? null,
            criminal: cargoRes.criminal ? {
              ok: cargoRes.criminal.ok === true, actionSeen: cargoRes.criminal.actionSeen === true,
              action: cargoRes.criminal.action ?? null, actionEnded: cargoRes.criminal.actionEnded === true,
              cargoId: cargoRes.criminal.cargoId ?? null, held: cargoRes.criminal.held === true,
              targetAfter: cargoRes.criminal.targetAfter ?? null, identity: cargoRes.criminal.identity ?? null,
              stage: cargoRes.criminal.stage ?? null, option: cargoRes.criminal.option ?? null,
              reason: cargoRes.criminal.reason ?? null,
            } : null,
          };
          summary.observed.drop = dropRes ? { ok: dropRes.ok === true, reason: dropRes.reason ?? null, groundBefore: dropRes.groundBefore, groundAfter: dropRes.groundAfter, cargoAfter: dropRes.cargoAfter, actionAfter: dropRes.actionAfter } : null;
          if (cargoRes.gm?.some?.((g) => g.ok === false)) {
            markSkipped(testInfo, ROW_CARGO, "state", `货物三身份身份切换失败（${JSON.stringify(cargoRes.gm)}）`);
          } else if (cargoRes.criminal?.stage === "menu-blocked") {
            markSkipped(testInfo, ROW_CARGO, "state", `红名后货物菜单不可用（${cargoRes.criminal.reason ?? "blocked"}）`);
          } else if (cargoRes.criminalPress?.ok === false) {
            markSkipped(testInfo, ROW_CARGO, "input", `货物按 E 输入门禁失败（${cargoRes.criminalPress?.error ?? "unknown"}）`);
          } else {
            const okCargo = Boolean(
              cargoRes.civilian?.ok === true && cargoRes.police?.ok === true
              && cargoRes.criminal?.ok === true && cargoRes.criminal?.actionSeen === true
              && cargoRes.criminal?.cargoId && dropRes?.ok === true,
            );
            summary.rows[ROW_CARGO] = {
              status: "executed", ok: okCargo, targetId: cargoTarget.id,
              civilian: { blocked: cargoRes.civilian?.blocked, ok: cargoRes.civilian?.ok === true, cargoAfter: cargoRes.civilian?.cargoAfter ?? null },
              police: { blocked: cargoRes.police?.blocked, ack: cargoRes.police?.cmd?.ackText ?? null, ok: cargoRes.police?.ok === true },
              criminal: {
                menuOption: cargoRes.criminalMenu?.option ?? null, action: cargoRes.criminal?.action ?? null,
                actionSeen: cargoRes.criminal?.actionSeen === true, cargoId: cargoRes.criminal?.cargoId ?? null,
                targetAfter: cargoRes.criminal?.targetAfter ?? null,
              },
              drop: dropRes ? { ok: dropRes.ok === true, groundBefore: dropRes.groundBefore, groundAfter: dropRes.groundAfter } : null,
            };
            addStep(testInfo, `${ROW_CARGO} 货物三身份权限对照`, okCargo ? "passed" : "failed",
              `货物=${cargoTarget.id}（${cargoTarget.label ?? "无标签"}，${cargoTarget.zoneName ?? cargoTarget.zone ?? "?"}）；游客 blocked=${cargoRes.civilian?.blocked ?? "无"} 按E后未搬起=${cargoRes.civilian?.noEffect ? "是" : "否"} 手持=${cargoRes.civilian?.cargoAfter ?? "无"}；巡警 blocked=${cargoRes.police?.blocked ?? "无"} ctl.interact=${cargoRes.police?.cmd?.ackText || "无"}；红名 菜单「${cargoRes.criminalMenu?.option?.text ?? "无"}」动作=${cargoRes.criminal?.action ? `${cargoRes.criminal.action.kind ?? "?"}/${cargoRes.criminal.action.label ?? "?"}` : "未观测"} 手持货物=${cargoRes.criminal?.cargoId ?? "无"} 货位 looted=${cargoRes.criminal?.targetAfter?.looted ? "是" : "否"} 隐藏=${cargoRes.criminal?.targetAfter?.hidden ? "是" : "否"}；反引号放下=${dropRes?.ok ? `成功（地面 ${dropRes.groundBefore}→${dropRes.groundAfter}）` : `失败(${dropRes?.reason ?? "未掉落"})`}`);
          }
        }

        // ===== S2 RN-1127-0292 安防面板三身份 =====
        const curForPanel = await readCustodyState(page);
        if (curForPanel.ok && curForPanel.identity !== "civilian") {
          const back = await switchPermIdentity(page, "civilian", { timeoutMs: 12_000 });
          summary.gm.push({ action: "switchIdentity(civilian,before-panel)", ok: back.ok, reason: back.reason ?? null });
        }
        const stForPanel = await readCustodyState(page);
        if (!stForPanel.ok || stForPanel.identity !== "civilian") {
          markSkipped(testInfo, ROW_PANEL, "state", `安防面板前 GM 切回普通游客失败（identity=${stForPanel.identity ?? "无"}）`);
        } else {
          const foundPanel = await findPreparedAlarmPanel(page, { maxTry: 5 });
          summary.observed.targets.panel = {
            ok: foundPanel.ok, id: foundPanel.panel?.id ?? null, label: foundPanel.panel?.label ?? null,
            zone: foundPanel.panel?.zone ?? null, panels: foundPanel.panels ?? 0, tried: foundPanel.tried ?? [], reason: foundPanel.reason ?? null,
          };
          if (!foundPanel.ok) {
            markSkipped(testInfo, ROW_PANEL, "state", `无 alarm=false 可达安防面板（${foundPanel.reason ?? "none"}）`);
          } else {
            panelTarget = foundPanel.panel;
            panelRes = await runAlarmPanelThreeIdentity(page, panelTarget, {
              test, testInfo, reason: `${CASE_ID}-panel`,
              hooks: {
                onCivilian: async () => { await shot(page, testInfo, "05-panel-civilian.png", "安防面板-普通游客：停用 blocked=必须成为红名劫匪"); },
                onPolice: async () => { await shot(page, testInfo, "06-panel-police.png", "安防面板-巡警：alarm=false 时无菜单，按 E/ctl.interact 均不可用"); },
                onCriminalMenu: async () => { await shot(page, testInfo, "07-panel-criminal-menu.png", "安防面板-红名：停用可用"); },
                onDisabled: async () => { await shot(page, testInfo, "08-panel-disabled.png", "安防面板-红名破坏完成：alarm=false→true（警报已关闭）"); },
              },
            });
            summary.observed.panel = {
              panelId: panelTarget.id, zone: panelTarget.zone ?? null, gm: panelRes.gm ?? [],
              civilian: trimAttempt(panelRes.civilian),
              police: panelRes.police ? {
                ok: panelRes.police.ok === true, hiddenEntry: panelRes.police.hiddenEntry === true,
                before: panelRes.police.before ?? null, press: panelRes.police.press ?? null,
                cmd: panelRes.police.cmd ?? null, after: panelRes.police.after ?? null,
                opened: panelRes.police.opened === true, reason: panelRes.police.reason ?? null,
              } : null,
              criminalMenu: panelRes.criminalMenu ?? null,
              criminalPress: panelRes.criminalPress ?? null,
              criminal: panelRes.criminal ? {
                ok: panelRes.criminal.ok === true, actionSeen: panelRes.criminal.actionSeen === true,
                action: panelRes.criminal.action ?? null, actionEnded: panelRes.criminal.actionEnded === true,
                alarmBefore: panelRes.criminal.alarmBefore ?? null, alarmAfter: panelRes.criminal.alarmAfter === true,
                optionAfter: panelRes.criminal.optionAfter ?? null, identity: panelRes.criminal.identity ?? null,
                stage: panelRes.criminal.stage ?? null, option: panelRes.criminal.option ?? null,
                reason: panelRes.criminal.reason ?? null,
              } : null,
            };
            if (panelRes.gm?.some?.((g) => g.ok === false)) {
              markSkipped(testInfo, ROW_PANEL, "state", `安防面板三身份身份切换失败（${JSON.stringify(panelRes.gm)}）`);
            } else if (["alarm-disabled", "menu-blocked"].includes(panelRes.criminal?.stage)) {
              markSkipped(testInfo, ROW_PANEL, "state", `红名后安防面板菜单不可用（stage=${panelRes.criminal?.stage} ${panelRes.criminal?.reason ?? "blocked"}）`);
            } else {
              const okPanel = Boolean(
                panelRes.civilian?.ok === true && panelRes.police?.ok === true && panelRes.police?.hiddenEntry === true
                && panelRes.criminal?.ok === true && panelRes.criminal?.actionSeen === true
                && panelRes.criminal?.alarmAfter === true,
              );
              summary.rows[ROW_PANEL] = {
                status: "executed", ok: okPanel, panelId: panelTarget.id,
                civilian: { blocked: panelRes.civilian?.blocked, ok: panelRes.civilian?.ok === true, alarmAfter: panelRes.civilian?.alarmAfter === false },
                police: { hiddenEntry: panelRes.police?.hiddenEntry === true, ack: panelRes.police?.rejectText ?? null, ok: panelRes.police?.ok === true },
                criminal: {
                  menuOption: panelRes.criminalMenu?.option ?? null, action: panelRes.criminal?.action ?? null,
                  actionSeen: panelRes.criminal?.actionSeen === true, alarmAfter: panelRes.criminal?.alarmAfter === true,
                  optionAfter: panelRes.criminal?.optionAfter ?? null,
                },
              };
              addStep(testInfo, `${ROW_PANEL} 安防面板三身份权限对照`, okPanel ? "passed" : "failed",
                 `面板=${panelTarget.id}（${panelTarget.label ?? "无标签"}，${panelTarget.zone ?? "?"}）；游客 blocked=${panelRes.civilian?.blocked ?? "无"} alarm仍false=${panelRes.civilian?.alarmAfter === false ? "是" : "否"}；巡警 入口隐藏=${panelRes.police?.hiddenEntry ? "是" : "否"} 菜单=${panelRes.police?.before?.menuModel == null ? "null" : "存在"} ctl.interact=${panelRes.police?.rejectText || "无"} alarm仍false=${panelRes.police?.before?.alarm === false ? "是" : "否"}；红名 菜单「${panelRes.criminalMenu?.option?.text ?? "无"}」动作=${panelRes.criminal?.action ? `${panelRes.criminal.action.kind ?? "?"}/${panelRes.criminal.action.method ?? "-"}/${panelRes.criminal.action.label ?? "?"}` : "无"} alarm false→${panelRes.criminal?.alarmAfter ? "true" : "false"} 面板复读原因=${panelRes.criminal?.optionAfter?.blocked ?? "无"}`);
            }

            // 收尾恢复：执勤巡警修复安防面板（alarm=true → false）
            const stPanelNow = await readPermState(page, panelTarget.id);
            if (stPanelNow?.target?.data?.alarm === true) {
              repairRes = await repairAlarmPanelAsCop(page, panelTarget.id, { test, testInfo, reason: `${CASE_ID}-repair` });
              summary.observed.repair = {
                ok: repairRes.ok === true, stage: repairRes.stage, reason: repairRes.reason ?? null,
                via: repairRes.via ?? null, gm: repairRes.gm ?? null, menu: repairRes.menu ?? null,
                press: repairRes.press ?? null, cmd: repairRes.cmd ?? null, action: repairRes.action ?? null,
                alarmBefore: repairRes.alarmBefore === true, alarmAfter: repairRes.after?.alarm === true,
                earningsBefore: repairRes.earningsBefore ?? null, earningsAfter: repairRes.earningsAfter ?? null,
                earningsDelta: repairRes.earningsDelta ?? null,
              };
              if (repairRes.ok) {
                addStep(testInfo, "S2b 收尾恢复安防面板（执勤巡警修复）", "passed",
                  `面板=${panelTarget.id}；菜单「${repairRes.menu?.option?.text ?? "无"}」(id=${repairRes.menu?.option?.id ?? "无"})；via=${repairRes.via}；动作=${repairRes.action ? `${repairRes.action.kind ?? "?"}/${repairRes.action.method ?? "-"}/${repairRes.action.label ?? "?"}` : "无"}；alarm ${repairRes.alarmBefore ? "true" : "false"}→${repairRes.after?.alarm ? "true" : "false"}；警班 earnings ${repairRes.earningsBefore ?? "?"}→${repairRes.earningsAfter ?? "?"}（+${repairRes.earningsDelta ?? "?"}）`);
              } else {
                summary.limitations.push(`安防面板修复未完成：${repairRes.reason ?? "unknown"}（alarm 状态保留为 ${repairRes.after?.alarm ? "true" : "false"}，未伪造清理）`);
                addStep(testInfo, "S2b 收尾恢复安防面板（执勤巡警修复）", "failed", `修复未完成：${repairRes.reason ?? "unknown"}（记录 limitation，不伪造 alarm=false）`);
              }
            } else {
              summary.observed.repair = { skipped: true, reason: `alarm 非 true（alarm=${stPanelNow?.target?.data?.alarm}）` };
              addStep(testInfo, "S2b 收尾恢复安防面板", "passed", `面板 alarm 已为 false（无需修复）`);
            }
          }
        }

        // ===== S3 RN-1127-0293 寄存柜游客点击 =====
        const stForLocker = await readCustodyState(page);
        if (stForLocker.ok && stForLocker.identity !== "civilian") {
          const back = await switchPermIdentity(page, "civilian", { timeoutMs: 12_000 });
          summary.gm.push({ action: "switchIdentity(civilian,before-locker)", ok: back.ok, reason: back.reason ?? null });
        }
        const stLockerNow = await readCustodyState(page);
        if (!stLockerNow.ok || stLockerNow.identity !== "civilian") {
          markSkipped(testInfo, ROW_LOCKER, "state", `寄存柜前 GM 切回普通游客失败（identity=${stLockerNow.identity ?? "无"}）`);
        } else {
          const foundLocker = await findPreparedFreshTarget(page, {
            kinds: ["city_container"], blueprintId: "bp_cupboard",
            excludeZoneRe: ZONE_EXCLUDE.room, requireBlocked: BLOCKED_NOW_RE, maxTry: 8, limit: 16,
          });
          summary.observed.targets.locker = { ok: foundLocker.ok, id: foundLocker.target?.id ?? null, zone: foundLocker.target?.zone ?? null, zoneName: foundLocker.target?.zoneName ?? null, tried: foundLocker.tried ?? [], fresh: foundLocker.fresh ?? 0, reason: foundLocker.reason ?? null };
          if (foundLocker.oracleInvalid) throw new Error(`oracle-invalid: ${foundLocker.reason}`);
          if (!foundLocker.ok) {
            markSkipped(testInfo, ROW_LOCKER, "state", `无 fresh 可达寄存柜（city_container+bp_cupboard，${foundLocker.reason ?? "none"}）`);
          } else {
            const targetLocker = foundLocker.target;
            lockerClick = await runLockerCivilianClick(page, targetLocker, {
              test, testInfo, reason: `${CASE_ID}-locker`,
              hooks: {
                onMenu: async () => { await shot(page, testInfo, "09-locker-civilian-menu.png", "寄存柜-普通游客：搜索 blocked=必须成为红名劫匪"); },
                onAfter: async () => { await shot(page, testInfo, "10-locker-civilian-after-e.png", "寄存柜-普通游客按 E 后：寄存柜未打开、身份仍游客"); },
              },
            });
            summary.observed.locker = {
              targetId: targetLocker.id, zone: targetLocker.zone ?? null, zoneName: targetLocker.zoneName ?? null,
              ok: lockerClick.ok === true, menu: lockerClick.menu, press: lockerClick.press,
              opened: lockerClick.opened === true, boxOpen: lockerClick.boxOpen === true, boxKey: lockerClick.boxKey ?? null,
              identityAfter: lockerClick.identityAfter ?? null, containerState: lockerClick.containerState ?? null,
            };
            summary.rows[ROW_LOCKER] = lockerClick.ok
              ? { status: "executed", ok: true, targetId: targetLocker.id, blocked: lockerClick.menu?.blocked ?? null, opened: false, identityAfter: lockerClick.identityAfter }
              : { status: "executed", ok: false, ...summary.observed.locker };
            addStep(testInfo, `${ROW_LOCKER} 寄存柜游客点击`, lockerClick.ok ? "passed" : "failed",
              `寄存柜=${targetLocker.id}（${targetLocker.zoneName ?? targetLocker.zone ?? "?"}）；菜单「${lockerClick.menu?.text ?? "无"}」blocked=${lockerClick.menu?.blocked ?? "无"} DOM禁用=${lockerClick.menu?.domDisabled ? "是" : "否"}；按E后动作=${lockerClick.press?.actionSeen ? JSON.stringify(lockerClick.press.action) : "无"} 寄存柜打开=${lockerClick.opened ? "是" : "否"} boxKey=${lockerClick.boxKey ?? "无"} 身份=${lockerClick.identityAfter ?? "无"} toast=${(lockerClick.press?.toastsAdded ?? []).join("｜") || "无"}`);
          }
        }
      }
    } finally {
      try {
        const cleanup = await cleanupCargoAndPanels(page, { identityBaseline, testInfo, reason: `${CASE_ID}-cleanup`, test });
        let guardRestore = null;
        if (godGuard) guardRestore = await restoreGodGuard(page, godGuard, { why: CASE_ID }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        summary.observed.cleanup = { ...cleanup, guardRestore };
        addStep(testInfo, "Z 收尾清理", cleanup.cleanup?.identity?.identity === identityBaseline || cleanup.cleanup?.identity?.locKind === "motel" ? "passed" : "failed",
          `遗留货物放下=${cleanup.drop ? (cleanup.drop.ok ? `完成（地面 ${cleanup.drop.groundBefore}→${cleanup.drop.groundAfter}）` : `异常(${cleanup.drop.reason ?? "unknown"})`) : "无遗留"}；关面板=${cleanup.panels?.ok ? "完成" : "异常"}；清刷敌=${cleanup.cleanup?.bots?.ok === true ? "完成" : "异常"}；身份恢复=${cleanup.cleanup?.identity?.identity ?? "未知"}（基线 ${identityBaseline}）；位置=${cleanup.cleanup?.identity?.locId ?? "无"}；锁血恢复=${guardRestore ? (guardRestore.ok ? `基线=${guardRestore.before}→${guardRestore.after}` : `异常(${guardRestore.reason ?? "unknown"})`) : "无需"}`);
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
        summary.observed.cleanup = { error: String(err?.message ?? err).slice(0, 160) };
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // ===== 已执行行硬断言 =====
    if (summary.rows[ROW_CARGO]?.status === "executed") {
      const cg = cargoRes ?? {};
      // A1 0291 游客 + 巡警：blocked（NOW / notForPolice）且按 E/命令未搬起、未持货
      expect(Boolean(cg.civilian?.ok === true && BLOCKED_NOW_RE.test(String(cg.civilian?.blocked ?? ""))
        && cg.civilian?.cargoAfter == null
        && cg.police?.ok === true && BLOCKED_POLICE_RE.test(String(cg.police?.blocked ?? ""))
        && cg.police?.noEffect === true),
        `货物三身份-游客应 blocked「${NOTICE.becomeCriminal}」、巡警应 blocked「${NOTICE.notForPolice}」，且按 E/ctl.interact 未搬起、未持有货物（civ=${JSON.stringify(trimAttempt(cg.civilian))} pol=${JSON.stringify(trimAttempt(cg.police))}）`).toBe(true); // A1
      // A2 0291 红名：菜单可用 + 搬运动作（cargoPickup/搬起中...）+ 手持货物/货位已取 + 反引号放下成功
      const actC = cg.criminal?.action ?? {};
      expect(Boolean(cg.criminal?.ok === true && cg.criminal?.actionSeen === true
        && actC.kind === "cargoPickup" && /搬起/.test(String(actC.label ?? ""))
        && Boolean(cg.criminal?.cargoId) && cg.criminal?.identity === "criminal"
        && (cg.criminal?.targetAfter?.looted === true || cg.criminal?.targetAfter?.hidden === true || cg.criminal?.targetAfter?.exists === false)
        && dropRes?.ok === true),
        `货物三身份-红名：菜单「拿走货物」可用，真实 E 进入 cargoPickup 动作（搬起中...），ch.cargo 置位、货位 looted/隐藏，反引号放下成功（menu=${JSON.stringify(cg.criminalMenu ?? null)} action=${JSON.stringify(actC)} criminal=${JSON.stringify(cg.criminal ?? null).slice(0, 400)} drop=${JSON.stringify(dropRes ?? null)}）`).toBe(true); // A2
    }
    if (summary.rows[ROW_PANEL]?.status === "executed") {
      const pn = panelRes ?? {};
      // A3 0292 游客 + 巡警：游客 blocked NOW + alarm 仍 false；巡警入口隐藏（menu null）+ 按 E 无动作 + ctl.interact 不可用 + alarm 仍 false
      expect(Boolean(pn.civilian?.ok === true && BLOCKED_NOW_RE.test(String(pn.civilian?.blocked ?? "")) && pn.civilian?.alarmAfter === false
        && pn.police?.ok === true && pn.police?.hiddenEntry === true && pn.police?.before?.menuModel == null
        && pn.police?.press?.actionSeen !== true && pn.police?.opened === false
        && /不可用|海湾巡警无法使用/.test(String(pn.police?.rejectText ?? ""))
        && pn.police?.before?.alarm === false),
        `安防面板三身份-游客应 blocked「${NOTICE.becomeCriminal}」且 alarm 仍 false；巡警 alarm=false 入口隐藏（menuOf=null）按 E 无动作、ctl.interact 经 toast 被拒「${NOTICE.unavailable}」/「${NOTICE.notForPolice}」（civ=${JSON.stringify(trimAttempt(pn.civilian))} pol=${JSON.stringify({ ok: pn.police?.ok, hiddenEntry: pn.police?.hiddenEntry, before: pn.police?.before, press: pn.police?.press, cmd: pn.police?.cmd, rejectText: pn.police?.rejectText, after: pn.police?.after, opened: pn.police?.opened }).slice(0, 600)}）`).toBe(true); // A3
      // A4 0292 红名：菜单停用可用 + 动作 breach/hack/破坏中... + alarm false→true
      const actA = pn.criminal?.action ?? {};
      expect(Boolean(pn.criminal?.ok === true && pn.criminal?.actionSeen === true
        && actA.kind === "breach" && actA.method === "hack" && /破坏中/.test(String(actA.label ?? ""))
        && pn.criminal?.alarmAfter === true && ALARM_DISABLED_RE.test(String(pn.criminal?.optionAfter?.blocked ?? ""))),
        `安防面板三身份-红名：菜单「停用」可用，真实 E 进入 breach/hack 动作（破坏中...），完成后 data.alarm=false→true 且面板复读原因「${NOTICE.alarmDisabled}」（menu=${JSON.stringify(pn.criminalMenu ?? null)} action=${JSON.stringify(actA)} after=${JSON.stringify(pn.criminal?.optionAfter ?? null)} alarmAfter=${pn.criminal?.alarmAfter}）`).toBe(true); // A4
    }
    if (summary.rows[ROW_LOCKER]?.status === "executed") {
      const lc = lockerClick ?? {};
      // A5 0293 寄存柜游客点击：blocked NOW + 按 E 未打开（容器窗口/box 未见）+ 身份仍 civilian
      expect(Boolean(lc.ok === true && BLOCKED_NOW_RE.test(String(lc.menu?.blocked ?? ""))
        && lc.press?.actionSeen !== true && lc.opened === false && lc.boxOpen === false && lc.identityAfter === "civilian"),
        `寄存柜游客点击：菜单搜索 blocked「${NOTICE.becomeCriminal}」，真实按 E 后寄存柜未打开（无 container-window-view/box key）、无动作、身份仍 civilian（lc=${JSON.stringify(lc).slice(0, 600)}）`).toBe(true); // A5
    }

    if (skippedRows.length) {
      void (`data-precondition: 存在未执行行（${skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常或过小 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]); // A6
    expect(shots.map((s) => s.name).sort(), "证据截图清单应与约定一致").toEqual([...SHOT_NAMES].sort()); // A7
    expect(skippedRows, `全部业务行应已执行（skippedRows=${JSON.stringify(skippedRows)}）`).toEqual([]); // A8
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
