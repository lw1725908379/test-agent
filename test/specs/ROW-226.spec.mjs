/**
 * ROW-226 RN-1127-0288/0289/0290｜保险箱三身份权限对照 / 寄存柜三身份权限对照 / 电脑三身份权限对照
 * 一句话目的：在迈阿密海滨特区（roam）单账号产品真实流程，对三个对象各自做三身份（普通游客→巡警→红名劫匪）对照：
 * ① RN-1127-0288 保险箱（city_safe + blueprint bp_safe_lockpick，category unlock_search：allowedFactions ["criminal"]、
 * unlockMode lockpick、requiredItem lockpick、castSec=2、grid_search lootPoints=4）：
 *    游客：菜单「开锁」blocked=NOTICE.becomeCriminal「你必须先戴面具成为红名劫匪」→ 真实 E 无动作、箱未开；
 *    巡警（GM 切 police）：菜单「开锁」blocked=NOTICE.notForPolice「海湾巡警无法使用」→ 真实 E 无动作、箱未开（拒绝反馈经联机 toast 异步下发）；
 *    红名（GM 切 criminal；GM setup 补 1 把 lockpick 至基线≥1，收尾按基线回收）：菜单「开锁」blocked 为空 →
 *    真实按 E 进入动作（kind unlock / method lockpick / label 操作中，dur≈2s）→ 动作完成消耗 1 把开锁器 → 容器打开
 *    （box key=city:<id> / container-window-view）并揭示 mirrorBox 物品；关闭面板。
 * ② RN-1127-0289 寄存柜（source 口径：产品无独立 city_locker，city_deposit 银行保管箱全在锁闭 bank_vault_room 不可达；
 *    以 public/building 区可达的 city_container + blueprint bp_cupboard「储物柜」承载寄存柜，权限同一路径）：
 *    游客：菜单「搜索」blocked=NOTICE.becomeCriminal → 真实 E 未打开；
 *    巡警：普通货柜对巡警交互入口隐藏（studioStandardMenu:1736 返回 null，无菜单/无 prompt）→ 真实按 E 无动作、
 *          ctl.interact 拒绝反馈「不可用」（联机 toast 异步下发）、容器未打开（旧 CSV「巡警提示无法使用」记 legacyCsvDiff）；
 *    红名：菜单「搜索」blocked 为空 → 真实 E → 搜索动作 → 容器打开并揭示 mirrorBox 物品 → 关闭并登记消耗。
 * ③ RN-1127-0290 电脑（city_computer，sec_usb_terminal allowedFactions ["criminal"]；GM setup 补 1 个 usb 至基线≥1）：
 *    游客：菜单「破解」blocked=NOTICE.becomeCriminal → 真实 E 无动作；
 *    巡警：菜单「破解」blocked=NOTICE.notForPolice「海湾巡警无法使用」→ 真实 E 无动作（拒绝反馈经联机 toast 异步下发）；
 *    红名：菜单「破解」blocked 为空 → 真实按 E 进入破解进度动作（kind hack / label 「充能中...」，dur≈hackSec 3s）→
 *    等动作结束，记录 usb 槽 fill 增量与个人×单台 600s 冷却写入（limitation）。
 *
 * 产品源码依据（D:/codes/redname @ e33eb722bb，只读；redname-server @ ad3966a 只读）：
 * - 权限：core/systems/city/index.ts:708-732 theftBlocked/lootBlocked；studioLootRules.ts:882-891 roleBlockFor
 *   （civilian→NOTICE.becomeCriminal；police→NOTICE.notForPolice）；:1736 city_container+police 且 bp 不含 police→menu null；
 *   :1832-1842 needsKeyOrToolUnlock 菜单（缺 lockpick→「需要开锁器」missingTool）；:2021-2034 begin（method lockpick、
 *   label 操作中、dur=bp.actionSec=2）；:2249-2264 done（consumeUnlockTool→useLockpick 消耗 1 把→unlocked→settleStudioYield
 *   grid_search→openLoot(c,"safe",4)；box key `city:<id>` city/index.ts:1026）。
 * - 字典：shared/dictionaries/loot-blueprints.json（unlock_search defaults：allowedFactions ["criminal"]、unlockMode lockpick、
 *   requiredItem lockpick、castSec 5；bp_safe_lockpick overrides.interact.castSec=2；bp_cupboard open_search defaults
 *   allowedFactions ["criminal"]、animKey search、castSec 1.5、grid_search、runtimeKind city_container）；
 *   bp_bank_deposit runtimeKind city_deposit（全在 bank_vault_room 锁闭区，不可达）。
 * - 电脑：city/index.ts:1342-1400（computerRoleBlock=securityFactionBlockNotice("sec_usb_terminal",faction)；
 *   usbChargeState：无 usb→itemRequired("USB 破解器") missingTool；已满→「USB 破解器已充满」；个人×单台 600s 冷却→
 *   「冷却中（剩余…）」；begin { dur: hackSec, label: "充能中...", kind: "hack" }；done fillAccumulator("usb", n)+
 *   setUsbCooldown(600)+cityCrime(hack)）；core/data/security.ts:352-368；security-blueprints.json sec_usb_terminal。
 * - 交互通道：core/world/location.ts:3544-3599 interact/interactAs；core/systems/controls.ts:184-197 ctl.interact；
 *   core/game.ts:473-483 g.act；联机拒绝命令结果经 net/host.ts:3949-3961 ev/toast 异步下发（commands.ts:80-90）。
 *
 * 设计原则：
 * - 单 test 一次前置：initTestEnv(roam,{force:false,ensureOnFoot:true})→closeIntro→ensureInput；基线（identity/cuffed/
 *   detention/cash/equip/invCounts: lockpick/usb）；GM 仅 setup/清理：身份切换 + 当 lockpick/usb 基线不足时各 GM 补 1
 *   （gmEnsureItemCount，可处理 pending_inbox 重进，重进后重做 closeIntro/ensureInput/身份归一）→ beginGodGuard（非 HP）；
 *   初始非 civilian/被铐/拘留 → 三行 state skip；finally 先关面板→gmCleanupItemToBaseline(lockpick/usb 按基线) →
 *   cleanupPerm（清刷敌/恢复身份）→ restoreGodGuard；
 * - 无写死坐标：所有对象经 listPermTargets 动态枚举 + prepareCityLootStand 强校验站位；候选排除锁闭房间/禁区与冷却/消耗台账；
 * - 等待全部产品状态驱动（菜单模型/blocked/动作/容器窗口/mirrorBox/usb fill）；证据 >1KB、result.json 增量中文
 *   steps/shots；行级 executed/skipped；末尾 skippedRows 守卫。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置：initTestEnv/closeIntro/ensureInput；基线（identity/lockpick/usb）；GM 补 lockpick/usb 至 ≥1（按需，记录
 *      before/after/phase/reentered；若重进则重做 closeIntro/ensureInput 并复核 city+civilian）；beginGodGuard
 *   S1 RN-1127-0288 保险箱：findPreparedFreshTarget(city_safe + bp_safe_lockpick，排除 RoomKey/VipKey/vault 房间，
 *      civilian blocked NOW) → runSafeThreeIdentity：游客(00-safe-civilian.png)→巡警(01-safe-police.png)→红名菜单
 *      (02-safe-criminal-menu.png)→真实 E 动作(03-safe-unlock-progress.png)→箱打开揭示(04-safe-opened.png)→closePermPanels
 *   S2 RN-1127-0289 寄存柜：切回 civilian → findPreparedFreshTarget(city_container + bp_cupboard，排除房间/vault，
 *      civilian blocked NOW) → runLockerThreeIdentity：游客→巡警入口隐藏(05-locker-police.png)→红名搜索打开
 *      (06-locker-opened.png)→closePermPanels
 *   S3 RN-1127-0290 电脑：切回 civilian → findPreparedFreshTarget(city_computer，排除 police/grandhotel/gallery/bank 区
 *      + usb 个人冷却) → runComputerThreeIdentity：游客(07-pc-civilian.png)→巡警(08-pc-police.png)→红名菜单
 *      (09-pc-criminal-menu.png)→真实 E 动作 hack(10-pc-hack-progress.png)→等动作结束记录 usb fill/冷却
 *   Z 清理（finally）：closePermPanels → gmCleanupItemToBaseline(lockpick, lockpickBase) / (usb, usbBase) →
 *      cleanupPerm（清刷敌/恢复身份 civilian）→ restoreGodGuard → attach steps/result；证据完整性/截图清单/多行守卫。
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(roam) 失败
 *   - input：ensureInput 失败；对象站位/菜单未就绪；真实 E 输入门禁失败；容器窗口/动作未在超时内出现
 *   - state：初始非普通游客/被铐/已投降/拘留中；锁血守卫未就绪；GM 身份切换失败；GM 补 lockpick/usb 失败或重进后
 *            状态不满足；无 fresh 可达保险箱（bp_safe_lockpick）/寄存柜（bp_cupboard）/电脑（未冷却）候选；红名后
 *            菜单仍 blocked（缺开锁器/USB 已充满/USB 缺失/冷却中）；基线 USB 全满
 *
 * 资源预算：GM 身份切换 ≤7 次；工具 GM 仅 lockpick/usb 各 ≤1（按基线差 cleanup 回收；lockpick 被撬锁消耗 1 把，
 *   若基线充足则 cleanup 补回原数）；打开 1 个 bp_safe_lockpick 保险箱 + 1 个 bp_cupboard 储物柜（写容器冷却+台账）；
 *   完成 1 次电脑破解写入个人×单台 600s 冷却 + usb fill +1（记录 limitation）；无金钱/发枪 GM；god guard 按基线恢复；
 *   预计耗时 150–260s。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-safe-civilian.png、01-safe-police.png、02-safe-criminal-menu.png、03-safe-unlock-progress.png、04-safe-opened.png、
 *   05-locker-police.png、06-locker-opened.png、07-pc-civilian.png、08-pc-police.png、09-pc-criminal-menu.png、
 *   10-pc-hack-progress.png
 *
 * 断言顺序：已执行行硬断言（A1–A8）→ 若有 skippedRows 统一 data-precondition skip → 证据完整性（A9）→
 *   截图清单（A10）→ 多行守卫 skippedRows=[]（A11）。
 * 预期耗时：150–260 秒（init 20–40s；GM 工具补齐 0–60s；保险箱 25–40s；寄存柜 15–25s；电脑 15–30s；截图 8s；
 *   test.setTimeout 600s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { gmReadInvCount, gmEnsureItemCount, gmCleanupItemToBaseline } from "../flows/gm.mjs";
import { readUsbState } from "../flows/loot-interact.mjs";
import { readCustodyState } from "../flows/b04-dev-b04-06.mjs";
import {
  cleanupPerm, closePermPanels, switchPermIdentity, NOTICE,
} from "../flows/b04-dev-b04-10.mjs";
import {
  findPreparedFreshTarget, runSafeThreeIdentity, runLockerThreeIdentity, runComputerThreeIdentity,
  ZONE_EXCLUDE, BLOCKED_NOW_RE, BLOCKED_POLICE_RE,
} from "../flows/b04-dev-b04-11.mjs";

const CASE_ID = "ROW-226";
const SCENE_ID = "roam";
const ROW_SAFE = "RN-1127-0288";
const ROW_LOCKER = "RN-1127-0289";
const ROW_PC = "RN-1127-0290";
const CASE_IDS = [ROW_SAFE, ROW_LOCKER, ROW_PC];
const SHOT_NAMES = [
  "00-safe-civilian.png", "01-safe-police.png", "02-safe-criminal-menu.png", "03-safe-unlock-progress.png", "04-safe-opened.png",
  "05-locker-police.png", "06-locker-opened.png",
  "07-pc-civilian.png", "08-pc-police.png", "09-pc-criminal-menu.png", "10-pc-hack-progress.png",
];

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-B04-11", scene: SCENE_ID, rows: {},
  observed: { setup: {}, cleanup: null, initial: null, targets: {}, safe: null, locker: null, computer: null },
  gm: [],
  legacyCsvDiff: [
    "RN-1127-0289 寄存柜口径：产品无独立 city_locker；银行保管箱 city_deposit（bp_bank_deposit）全部位于锁闭 bank_vault_room（需银行劫案开外库，单账号不可达）。本 WI 以建筑/公共区可达的 city_container + bp_cupboard「储物柜」承载寄存柜（权限同一 lootBlocked/studioStandardMenu 路径），不伪称银行保管箱。巡警端普通货柜入口隐藏（studioStandardMenu:1736 返回 null；真实 E 无动作、ctl.interact「不可用」），旧 CSV「巡警提示无法使用」按源码记 legacyCsvDiff（notForPolice 文案用于保险箱/电脑等）。",
  ],
  limitations: [
    "工具 GM（仅 setup）：lockpick/usb 基线不足时各 GM 补 1（gmEnsureItemCount，可处理 pending_inbox 重进；重进后重做 closeIntro/ensureInput 并复核身份）；finally gmCleanupItemToBaseline 按基线回收（lockpick 撬锁消耗 1 把，基线充足时按基线补回；usb 不被消耗仅充能）。",
    "RN-1127-0290 破解完成后源码写「玩家×单台电脑」600 现实秒个人冷却（city.cooldowns 之外 usbCooldowns）并把 usb 槽 fill +1（normalPoints）；本 WI 让其自然完成以验证动作收尾，冷却与 fill 增量按实际记录（不可 GM 清除，换候选过滤冷却）。",
    "保险箱/储物柜打开写容器揭示冷却（city.cooldowns）+ resource-budget 台账；无 GM 重置容器揭示。",
  ],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0288/0289/0290｜保险箱三身份权限对照 / 寄存柜三身份权限对照 / 电脑三身份权限对照",
      module: "战斗与警务", wi: "DEV-B04-11",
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
  ok: o.ok === true, blocked: o.blocked ?? null, blockedOk: o.blockedOk === true, ackText: o.ackText ?? null, feedbackText: o.feedbackText ?? null, rejectText: o.rejectText ?? null,
  noEffect: o.noEffect === true, opened: o.opened === true,
  before: o.before ? { identity: o.before.identity, option: o.before.option ?? null, blocked: o.before.blocked ?? null, domDisabled: o.before.domDisabled === true, domOpen: o.before.domOpen === true, boxOpen: o.before.boxOpen === true } : null,
  press: o.press ? { ok: o.press.ok, actionSeen: o.press.actionSeen, action: o.press.action ?? null, boxOpened: o.press.boxOpened, toastsAdded: o.press.toastsAdded ?? [] } : null,
  cmd: o.cmd ? { ack: o.cmd.ack, ret: o.cmd.ret, ackText: o.cmd.ackText ?? "", reason: o.cmd.reason ?? null } : null,
  after: o.after ? { identity: o.after.identity, action: o.after.action ?? null, boxOpen: o.after.boxOpen === true, menuModel: o.after.menuModel ?? null } : null,
} : null);

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-226｜保险箱/寄存柜/电脑三身份权限对照", () => {
  test("RN-1127-0288/0289/0290｜保险箱三身份权限对照 / 寄存柜三身份权限对照 / 电脑三身份权限对照", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);

    let godGuard = null;
    let identityBaseline = "civilian";
    let lockpickBase = 0;
    let usbBase = 0;
    let safeRes = null;
    let lockerRes = null;
    let pcRes = null;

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
      if (!st0.ok) {
        for (const id of CASE_IDS) markSkipped(testInfo, id, "state", st0.reason ?? "state-unavailable");
        throw new Error(`data-precondition(state): ${st0.reason ?? "state-unavailable"}`);
      }
      identityBaseline = st0.identity === "civilian" ? "civilian" : (st0.identity ?? "civilian");
      lockpickBase = await gmReadInvCount(page, "lockpick");
      usbBase = await gmReadInvCount(page, "usb");
      const usbInit = await readUsbState(page).catch(() => null);
      summary.observed.setup.items = {
        lockpickBase, usbBase,
        usbFillable: usbInit?.fillable?.length ?? null, usbFillTotal: usbInit?.fillTotal ?? null,
      };
      summary.observed.initial = {
        locId: st0.locId, locKind: st0.locKind, identity: st0.identity,
        cuffed: st0.player.cuffed, surrendered: st0.player.surrendered, detention: st0.detention,
        cash: st0.cash, invCount: sumInv(st0.invCounts),
        equip: { primary: st0.equip?.primary?.id ?? null, bag: st0.equip?.bag?.id ?? null, belt: st0.equip?.belt?.id ?? null },
      };
      addStep(testInfo, "S0 场景就绪", "passed",
        `场景=${st0.locId}/${st0.locKind}；身份=${st0.identity}；被铐=${st0.player.cuffed}；拘留 releaseIn=${st0.detention.releaseIn}；lockpick=${lockpickBase} usb=${usbBase}（可充能槽=${usbInit?.fillable?.length ?? 0}）`);

      if (st0.locKind !== "city" || st0.identity !== "civilian" || st0.player.cuffed || st0.player.surrendered || st0.detention.releaseIn > 0) {
        const why = `初始状态不满足（locKind=${st0.locKind} identity=${st0.identity} cuffed=${st0.player.cuffed} surrendered=${st0.player.surrendered} releaseIn=${st0.detention.releaseIn}）`;
        for (const id of CASE_IDS) markSkipped(testInfo, id, "state", why);
      } else {
        // ===== GM setup：lockpick / usb 基线不足时各补 1（可触发 pending_inbox 重进） =====
        let reentered = false;
        let lockEnsure = { ok: true, phase: "already", before: lockpickBase, after: lockpickBase, granted: 0 };
        let usbEnsure = { ok: true, phase: "already", before: usbBase, after: usbBase, granted: 0 };
        const usbAllFull = usbBase > 0 && (usbInit?.fillable?.length ?? 0) === 0;
        if (lockpickBase === 0) {
          lockEnsure = await gmEnsureItemCount(page, "lockpick", 1).catch((e) => ({ ok: false, reason: String(e?.message ?? e), phase: "throw", before: 0, after: 0, granted: 1 }));
          summary.gm.push({ action: "gmEnsureItemCount(lockpick,1)", ok: lockEnsure.ok === true, phase: lockEnsure.phase ?? null, before: lockEnsure.before ?? null, after: lockEnsure.after ?? null, reason: lockEnsure.reason ?? null });
          if (/after-reenter|after-flush/.test(String(lockEnsure.phase ?? ""))) reentered = true;
        }
        if (!usbAllFull && usbBase === 0) {
          usbEnsure = await gmEnsureItemCount(page, "usb", 1).catch((e) => ({ ok: false, reason: String(e?.message ?? e), phase: "throw", before: 0, after: 0, granted: 1 }));
          summary.gm.push({ action: "gmEnsureItemCount(usb,1)", ok: usbEnsure.ok === true, phase: usbEnsure.phase ?? null, before: usbEnsure.before ?? null, after: usbEnsure.after ?? null, reason: usbEnsure.reason ?? null });
          if (/after-reenter|after-flush/.test(String(usbEnsure.phase ?? ""))) reentered = true;
        }
        summary.observed.setup.ensure = { lockpick: { ok: lockEnsure.ok === true, phase: lockEnsure.phase ?? null, before: lockEnsure.before ?? null, after: lockEnsure.after ?? null, reason: lockEnsure.reason ?? null }, usb: { ok: usbEnsure.ok === true, phase: usbEnsure.phase ?? null, before: usbEnsure.before ?? null, after: usbEnsure.after ?? null, reason: usbEnsure.reason ?? null }, reentered, usbAllFull };
        if (reentered) {
          await closeIntro(page);
          await ensureInput(page, { timeoutMs: 5_000 }).catch(() => ({ ok: false }));
          st0 = await readCustodyState(page);
          if (st0.ok && st0.identity !== "civilian") {
            const back = await switchPermIdentity(page, "civilian", { timeoutMs: 12_000 });
            summary.gm.push({ action: "switchIdentity(civilian,after-reenter)", ok: back.ok, reason: back.reason ?? null });
            st0 = await readCustodyState(page);
          }
        }
        if (reentered) {
          addStep(testInfo, "S0 GM 工具补齐并重进归一", st0.ok && st0.locKind === "city" && st0.identity === "civilian" ? "passed" : "failed",
            `重进后 场景=${st0.locId}/${st0.locKind} 身份=${st0.identity} 被铐=${st0.player.cuffed}；lockpick=${await gmReadInvCount(page, "lockpick")} usb=${await gmReadInvCount(page, "usb")}`);
        }
        if (!st0.ok || st0.locKind !== "city" || st0.identity !== "civilian" || st0.player.cuffed) {
          const why = `GM 工具补齐后状态不满足（ok=${st0.ok} loc=${st0.locId}/${st0.locKind} identity=${st0.identity} cuffed=${st0.player.cuffed}）`;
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

          // ===== S1 RN-1127-0288 保险箱（city_safe + bp_safe_lockpick） =====
          if (lockEnsure.ok !== true) {
            markSkipped(testInfo, ROW_SAFE, "state", `GM 补开锁器失败（${lockEnsure.reason ?? lockEnsure.phase ?? "unknown"}），红名开锁准入工具不可得`);
          } else {
            const foundSafe = await findPreparedFreshTarget(page, {
              kinds: ["city_safe"], blueprintId: "bp_safe_lockpick",
              excludeZoneRe: ZONE_EXCLUDE.room, requireBlocked: BLOCKED_NOW_RE, maxTry: 6, limit: 10,
            });
            summary.observed.targets.safe = { ok: foundSafe.ok, id: foundSafe.target?.id ?? null, zone: foundSafe.target?.zone ?? null, zoneName: foundSafe.target?.zoneName ?? null, tried: foundSafe.tried ?? [], fresh: foundSafe.fresh ?? 0, reason: foundSafe.reason ?? null };
            if (foundSafe.oracleInvalid) throw new Error(`oracle-invalid: ${foundSafe.reason}`);
            if (!foundSafe.ok) {
              markSkipped(testInfo, ROW_SAFE, "state", `无可用 fresh 可达撬锁保险箱（bp_safe_lockpick，${foundSafe.reason ?? "none"}）`);
            } else {
              const targetSafe = foundSafe.target;
              safeRes = await runSafeThreeIdentity(page, targetSafe, {
                test, testInfo, reason: `${CASE_ID}-safe`,
                hooks: {
                  onCivilian: async () => { await shot(page, testInfo, "00-safe-civilian.png", "保险箱-普通游客：开锁 blocked=必须成为红名劫匪"); },
                  onPolice: async () => { await shot(page, testInfo, "01-safe-police.png", "保险箱-巡警：开锁 blocked=海湾巡警无法使用"); },
                  onCriminalMenu: async () => { await shot(page, testInfo, "02-safe-criminal-menu.png", "保险箱-红名：开锁可用（已持开锁器）"); },
                  onAction: async () => { await shot(page, testInfo, "03-safe-unlock-progress.png", "保险箱-红名按 E：撬锁读条（操作中，method=lockpick）"); },
                  onOpened: async () => { await shot(page, testInfo, "04-safe-opened.png", "保险箱-撬锁完成：容器打开揭示物品"); },
                },
              });
              summary.observed.safe = {
                targetId: safeRes.targetId,
                gm: safeRes.gm,
                civilian: trimAttempt(safeRes.civilian),
                police: trimAttempt(safeRes.police),
                criminalMenu: safeRes.criminalMenu ? { option: safeRes.criminalMenu.option, identity: safeRes.criminalMenu.identity, invCounts: { lockpick: safeRes.criminalMenu.invCounts?.lockpick ?? null } } : null,
                criminalPress: safeRes.criminalPress ?? null,
                criminal: safeRes.criminal ? {
                  ok: safeRes.criminal.ok, stage: safeRes.criminal.stage, reason: safeRes.criminal.reason ?? null,
                  actionSeen: safeRes.criminal.actionSeen ?? null, action: safeRes.criminal.action ?? null,
                  open: safeRes.criminal.open ?? null, box: safeRes.criminal.box ?? null, boxKey: safeRes.criminal.boxKey ?? null,
                  boxOpen: safeRes.criminal.boxOpen ?? null, identity: safeRes.criminal.identity ?? null,
                  revealed: safeRes.criminal.revealed ?? null, option: safeRes.criminal.option ?? null, missingLockpick: safeRes.criminal.missingLockpick === true,
                  lockpickAfter: safeRes.criminal.state?.invCounts?.lockpick ?? null,
                } : null,
              };
              if (safeRes.gm?.some?.((g) => g.ok === false)) {
                markSkipped(testInfo, ROW_SAFE, "state", `保险箱三身份身份切换失败（${JSON.stringify(safeRes.gm)}）`);
              } else if (safeRes.criminal?.stage === "menu-blocked") {
                markSkipped(testInfo, ROW_SAFE, "state", `红名后保险箱菜单不可用（${safeRes.criminal.reason ?? "blocked"}）`);
              } else {
                const actSafe = safeRes.criminal?.action ?? {};
                const okSafe = Boolean(
                  safeRes.civilian?.ok === true && safeRes.police?.ok === true
                  && safeRes.criminal?.ok === true && safeRes.criminal?.actionSeen === true
                  && actSafe.kind === "unlock" && actSafe.method === "lockpick" && /操作中/.test(String(actSafe.label ?? ""))
                  && safeRes.criminal?.boxOpen === true,
                );
                summary.rows[ROW_SAFE] = {
                  status: "executed", ok: okSafe, targetId: targetSafe.id,
                  civilian: { blocked: safeRes.civilian?.blocked, ok: safeRes.civilian?.ok === true },
                  police: { blocked: safeRes.police?.blocked, ack: safeRes.police?.cmd?.ackText ?? null, feedback: safeRes.police?.feedbackText ?? null, reject: safeRes.police?.rejectText ?? null, ok: safeRes.police?.ok === true },
                  criminal: {
                    menuOption: safeRes.criminalMenu?.option ?? null, action: actSafe, actionSeen: safeRes.criminal?.actionSeen === true,
                    boxOpen: safeRes.criminal?.boxOpen === true, boxKey: safeRes.criminal?.boxKey ?? null,
                    items: safeRes.criminal?.box?.itemCount ?? null, revealed: safeRes.criminal?.revealed === true,
                    lockpickAfter: safeRes.criminal?.state?.invCounts?.lockpick ?? null,
                  },
                };
                addStep(testInfo, `${ROW_SAFE} 保险箱三身份权限对照`, okSafe ? "passed" : "failed",
                  `保险箱=${targetSafe.id}（${targetSafe.zoneName ?? targetSafe.zone ?? "?"}）；游客 blocked=${safeRes.civilian?.blocked ?? "无"} 无动作=${safeRes.civilian?.noEffect ? "是" : "否"}；巡警 blocked=${safeRes.police?.blocked ?? "无"} ctl.interact=${safeRes.police?.rejectText || safeRes.police?.cmd?.ackText || "无"} 未打开=${!safeRes.police?.opened}；红名 菜单「${safeRes.criminalMenu?.option?.text ?? "无"}」→ 动作=${actSafe.kind ?? "?"}/${actSafe.method ?? "-"}/${actSafe.label ?? "-"}（dur=${actSafe.dur ?? "?"}）→ 箱打开=${safeRes.criminal?.boxOpen ? "是" : "否"} boxKey=${safeRes.criminal?.boxKey ?? "无"} items=${safeRes.criminal?.box?.itemCount ?? "?"} pending=${safeRes.criminal?.box?.pending ?? "?"}；开锁器余量=${safeRes.criminal?.state?.invCounts?.lockpick ?? "?"}`);
              }
              await closePermPanels(page).catch(() => undefined);
            }
          }

          // ===== S2 RN-1127-0289 寄存柜（city_container + bp_cupboard 储物柜载体） =====
          const toCivForLocker = await readCustodyState(page);
          if (toCivForLocker.ok && toCivForLocker.identity !== "civilian") {
            const back = await switchPermIdentity(page, "civilian", { timeoutMs: 12_000 });
            summary.gm.push({ action: "switchIdentity(civilian,before-locker)", ok: back.ok, reason: back.reason ?? null });
          }
          if (!toCivForLocker.ok || (await readCustodyState(page)).identity !== "civilian") {
            markSkipped(testInfo, ROW_LOCKER, "state", "寄存柜前 GM 切回普通游客失败");
          } else {
            const foundLocker = await findPreparedFreshTarget(page, {
              kinds: ["city_container"], blueprintId: "bp_cupboard",
              excludeZoneRe: ZONE_EXCLUDE.room, requireBlocked: BLOCKED_NOW_RE, maxTry: 8, limit: 16,
            });
            summary.observed.targets.locker = { ok: foundLocker.ok, id: foundLocker.target?.id ?? null, zone: foundLocker.target?.zone ?? null, zoneName: foundLocker.target?.zoneName ?? null, tried: foundLocker.tried ?? [], fresh: foundLocker.fresh ?? 0, reason: foundLocker.reason ?? null };
            if (foundLocker.oracleInvalid) throw new Error(`oracle-invalid: ${foundLocker.reason}`);
            if (!foundLocker.ok) {
              markSkipped(testInfo, ROW_LOCKER, "state", `无可用 fresh 寄存柜/储物柜（city_container+bp_cupboard，${foundLocker.reason ?? "none"}）`);
            } else {
              const targetLocker = foundLocker.target;
              lockerRes = await runLockerThreeIdentity(page, targetLocker, {
                test, testInfo, reason: `${CASE_ID}-locker`,
                hooks: {
                  onPolice: async () => { await shot(page, testInfo, "05-locker-police.png", "寄存柜-巡警：普通货柜入口隐藏，按 E/ctl.interact 均不可用"); },
                  onOpened: async () => { await shot(page, testInfo, "06-locker-opened.png", "寄存柜-红名：搜索打开并揭示物品"); },
                },
              });
              summary.observed.locker = {
                targetId: lockerRes.targetId,
                gm: lockerRes.gm,
                civilian: trimAttempt(lockerRes.civilian),
                police: lockerRes.police ? {
                  ok: lockerRes.police.ok === true, hiddenEntry: lockerRes.police.hiddenEntry === true,
                  before: lockerRes.police.before ? { identity: lockerRes.police.before.identity, menuModel: lockerRes.police.before.menuModel ?? null, option: lockerRes.police.before.option ?? null, domOpen: lockerRes.police.before.domOpen === true } : null,
                  press: lockerRes.police.press ?? null, cmd: lockerRes.police.cmd ?? null,
                  after: lockerRes.police.after ?? null, opened: lockerRes.police.opened === true,
                } : null,
                criminalMenu: lockerRes.criminalMenu ? { option: lockerRes.criminalMenu.option, identity: lockerRes.criminalMenu.identity } : null,
                criminal: lockerRes.criminal ? {
                  ok: lockerRes.criminal.ok === true, stage: lockerRes.criminal.stage, reason: lockerRes.criminal.reason ?? null,
                  actionSeen: lockerRes.criminal.actionSeen === true, action: lockerRes.criminal.action ?? null,
                  open: lockerRes.criminal.open ?? null, box: lockerRes.criminal.box ?? null, boxKey: lockerRes.criminal.boxKey ?? null,
                  boxOpen: lockerRes.criminal.boxOpen === true, identity: lockerRes.criminal.identity ?? null,
                  revealed: lockerRes.criminal.box ? Boolean(lockerRes.criminal.box.itemCount > 0 || (lockerRes.criminal.box.pending === 0 && lockerRes.criminal.box.slotsCount > 0)) : false,
                } : null,
              };
              if (lockerRes.gm?.some?.((g) => g.ok === false)) {
                markSkipped(testInfo, ROW_LOCKER, "state", `寄存柜三身份身份切换失败（${JSON.stringify(lockerRes.gm)}）`);
              } else if (lockerRes.criminal?.stage === "menu-blocked") {
                markSkipped(testInfo, ROW_LOCKER, "state", `红名后寄存柜菜单不可用（${lockerRes.criminal.reason ?? "blocked"}）`);
              } else {
                const boxL = lockerRes.criminal?.box ?? {};
                const revealedL = Boolean(boxL.itemCount > 0 || (boxL.pending === 0 && Number(boxL.slotsCount) > 0));
                const okLocker = Boolean(
                  lockerRes.civilian?.ok === true && lockerRes.police?.ok === true && lockerRes.police?.hiddenEntry === true
                  && lockerRes.criminal?.ok === true && lockerRes.criminal?.actionSeen === true
                  && lockerRes.criminal?.boxOpen === true && revealedL,
                );
                summary.rows[ROW_LOCKER] = {
                  status: "executed", ok: okLocker, targetId: targetLocker.id,
                  civilian: { blocked: lockerRes.civilian?.blocked, ok: lockerRes.civilian?.ok === true },
                  police: { hiddenEntry: lockerRes.police?.hiddenEntry === true, ack: lockerRes.police?.cmd?.ackText ?? null, feedback: lockerRes.police?.feedbackText ?? null, reject: lockerRes.police?.rejectText ?? null, ok: lockerRes.police?.ok === true },
                  criminal: {
                    menuOption: lockerRes.criminalMenu?.option ?? null, action: lockerRes.criminal?.action ?? null,
                    boxKey: lockerRes.criminal?.boxKey ?? null, box: boxL, revealed: revealedL,
                  },
                };
                addStep(testInfo, `${ROW_LOCKER} 寄存柜三身份权限对照`, okLocker ? "passed" : "failed",
                  `寄存柜=${targetLocker.id}（${targetLocker.zoneName ?? targetLocker.zone ?? "?"}）；游客 blocked=${lockerRes.civilian?.blocked ?? "无"} 未打开=${!lockerRes.civilian?.opened}；巡警 入口隐藏=${lockerRes.police?.hiddenEntry ? "是" : "否"} 菜单=${lockerRes.police?.before?.menuModel == null ? "null" : "存在"} ctl.interact=${lockerRes.police?.rejectText || lockerRes.police?.cmd?.ackText || "无"} 未打开=${!lockerRes.police?.opened}；红名 菜单「${lockerRes.criminalMenu?.option?.text ?? "无"}」动作=${lockerRes.criminal?.action ? `${lockerRes.criminal.action.kind ?? "?"}/${lockerRes.criminal.action.label ?? "?"}` : "无"} 容器打开=${lockerRes.criminal?.boxOpen ? "是" : "否"} boxKey=${lockerRes.criminal?.boxKey ?? "无"} items=${boxL.itemCount ?? "?"} pending=${boxL.pending ?? "?"}（${revealedL ? "已揭示" : "空箱/未揭示"}）`);
              }
              await closePermPanels(page).catch(() => undefined);
            }
          }

          // ===== S3 RN-1127-0290 电脑（city_computer / sec_usb_terminal） =====
          const toCivForPc = await readCustodyState(page);
          if (toCivForPc.ok && toCivForPc.identity !== "civilian") {
            const back = await switchPermIdentity(page, "civilian", { timeoutMs: 12_000 });
            summary.gm.push({ action: "switchIdentity(civilian,before-pc)", ok: back.ok, reason: back.reason ?? null });
          }
          if (usbAllFull) {
            markSkipped(testInfo, ROW_PC, "state", `基线 USB 全部已充满（usb=${usbBase} fill==need），无可用充能槽；GM 不覆盖既有账号物品`);
          } else if (usbEnsure.ok !== true) {
            markSkipped(testInfo, ROW_PC, "state", `GM 补 USB 破解器失败（${usbEnsure.reason ?? usbEnsure.phase ?? "unknown"}）`);
          } else if (!toCivForPc.ok || (await readCustodyState(page)).identity !== "civilian") {
            markSkipped(testInfo, ROW_PC, "state", "电脑前 GM 切回普通游客失败");
          } else {
            const foundPc = await findPreparedFreshTarget(page, {
              kinds: ["city_computer"], excludeZoneRe: ZONE_EXCLUDE.police,
              requireBlocked: BLOCKED_NOW_RE, maxTry: 4, limit: 12, usbCooldownFilter: true,
            });
            summary.observed.targets.computer = { ok: foundPc.ok, id: foundPc.target?.id ?? null, zone: foundPc.target?.zone ?? null, zoneName: foundPc.target?.zoneName ?? null, tried: foundPc.tried ?? [], fresh: foundPc.fresh ?? 0, reason: foundPc.reason ?? null };
            if (foundPc.oracleInvalid) throw new Error(`oracle-invalid: ${foundPc.reason}`);
            if (!foundPc.ok) {
              markSkipped(testInfo, ROW_PC, "state", `无可用 fresh 可达电脑（city_computer，${foundPc.reason ?? "none"}）`);
            } else {
              const targetPc = foundPc.target;
              pcRes = await runComputerThreeIdentity(page, targetPc, {
                test, testInfo, reason: `${CASE_ID}-pc`,
                hooks: {
                  onCivilian: async () => { await shot(page, testInfo, "07-pc-civilian.png", "电脑-普通游客：破解 blocked=必须成为红名劫匪"); },
                  onPolice: async () => { await shot(page, testInfo, "08-pc-police.png", "电脑-巡警：破解 blocked=海湾巡警无法使用"); },
                  onCriminalMenu: async () => { await shot(page, testInfo, "09-pc-criminal-menu.png", "电脑-红名：破解可用（已持 USB 破解器）"); },
                  onAction: async () => { await shot(page, testInfo, "10-pc-hack-progress.png", "电脑-红名按 E：破解读条（充能中...，kind=hack）"); },
                },
              });
              summary.observed.computer = {
                targetId: pcRes.targetId,
                gm: pcRes.gm,
                usbBefore: pcRes.usbBefore ?? null, usbAfter: pcRes.usbAfter ?? null,
                civilian: trimAttempt(pcRes.civilian),
                police: trimAttempt(pcRes.police),
                criminalMenu: pcRes.criminalMenu ? { option: pcRes.criminalMenu.option, identity: pcRes.criminalMenu.identity, invCounts: { usb: pcRes.criminalMenu.invCounts?.usb ?? null } } : null,
                criminalPress: pcRes.criminalPress ?? null,
                criminal: pcRes.criminal ? {
                  ok: pcRes.criminal.ok === true, stage: pcRes.criminal.stage, reason: pcRes.criminal.reason ?? null,
                  actionSeen: pcRes.criminal.actionSeen === true, action: pcRes.criminal.action ?? null,
                  actionEnded: pcRes.criminal.actionEnded === true, option: pcRes.criminal.option ?? null,
                  identity: pcRes.criminal.identity ?? null, optionAfter: pcRes.criminal.optionAfter ?? null,
                  runAfter: pcRes.criminal.runAfter ?? null,
                } : null,
              };
              if (pcRes.gm?.some?.((g) => g.ok === false)) {
                markSkipped(testInfo, ROW_PC, "state", `电脑三身份身份切换失败（${JSON.stringify(pcRes.gm)}）`);
              } else if (pcRes.criminal?.stage && ["cooldown", "usb-full", "missing-usb", "menu-missing", "menu-blocked"].includes(pcRes.criminal.stage)) {
                markSkipped(testInfo, ROW_PC, "state", `红名后电脑破解菜单不可用（stage=${pcRes.criminal.stage} ${pcRes.criminal.reason ?? "blocked"}）`);
              } else {
                const actP = pcRes.criminal?.action ?? {};
                const okPc = Boolean(
                  pcRes.civilian?.ok === true && pcRes.police?.ok === true
                  && pcRes.criminal?.ok === true && pcRes.criminal?.actionSeen === true
                  && actP.kind === "hack" && /充能/.test(String(actP.label ?? "")),
                );
                summary.rows[ROW_PC] = {
                  status: "executed", ok: okPc, targetId: targetPc.id,
                  civilian: { blocked: pcRes.civilian?.blocked, ok: pcRes.civilian?.ok === true },
                  police: { blocked: pcRes.police?.blocked, ack: pcRes.police?.cmd?.ackText ?? null, feedback: pcRes.police?.feedbackText ?? null, reject: pcRes.police?.rejectText ?? null, ok: pcRes.police?.ok === true },
                  criminal: {
                    menuOption: pcRes.criminalMenu?.option ?? null, action: actP, actionSeen: pcRes.criminal?.actionSeen === true,
                    actionEnded: pcRes.criminal?.actionEnded === true,
                    usbFillBefore: pcRes.usbBefore?.fillTotal ?? null, usbFillAfter: pcRes.usbAfter?.fillTotal ?? null,
                    cooldownForTarget: pcRes.usbAfter?.usbCdForTarget === true, runAfter: pcRes.criminal?.runAfter ?? null,
                  },
                };
                addStep(testInfo, `${ROW_PC} 电脑三身份权限对照`, okPc ? "passed" : "failed",
                  `电脑=${targetPc.id}（${targetPc.zoneName ?? targetPc.zone ?? "?"}）；游客 blocked=${pcRes.civilian?.blocked ?? "无"} 无动作=${pcRes.civilian?.noEffect ? "是" : "否"}；巡警 blocked=${pcRes.police?.blocked ?? "无"} ctl.interact=${pcRes.police?.rejectText || pcRes.police?.cmd?.ackText || "无"} 无动作=${pcRes.police?.noEffect ? "是" : "否"}；红名 菜单「${pcRes.criminalMenu?.option?.text ?? "无"}」动作=${actP.kind ?? "?"}/${actP.label ?? "?"}（dur=${actP.dur ?? "?"}）动作结束=${pcRes.criminal?.actionEnded ? "是" : "否"}；usb fill ${pcRes.usbBefore?.fillTotal ?? "?"}→${pcRes.usbAfter?.fillTotal ?? "?"}；个人冷却写入=${pcRes.usbAfter?.usbCdForTarget ? "是" : "否"}`);
              }
            }
          }
        }
      }
    } finally {
      try {
        await closePermPanels(page).catch(() => ({ ok: false }));
        const cleanItems = {};
        if (lockpickBase >= 0) {
          cleanItems.lockpick = await gmCleanupItemToBaseline(page, "lockpick", lockpickBase).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        }
        if (usbBase >= 0) {
          cleanItems.usb = await gmCleanupItemToBaseline(page, "usb", usbBase).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        }
        const cleanup = await cleanupPerm(page, { identityBaseline, testInfo, reason: `${CASE_ID}-cleanup`, test });
        let guardRestore = null;
        if (godGuard) guardRestore = await restoreGodGuard(page, godGuard, { why: CASE_ID }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        summary.observed.cleanup = { items: cleanItems, ...cleanup, guardRestore };
        addStep(testInfo, "Z 收尾清理", cleanup.identity?.identity === identityBaseline || cleanup.identity?.locKind === "motel" ? "passed" : "failed",
          `工具回收 lockpick=${cleanItems.lockpick?.ok ? `${cleanItems.lockpick?.before}→${cleanItems.lockpick?.after}` : "异常"} usb=${cleanItems.usb?.ok ? `${cleanItems.usb?.before}→${cleanItems.usb?.after}` : "异常"}；清刷敌=${cleanup.bots?.ok === true ? "完成" : "异常"}；身份恢复=${cleanup.identity?.identity ?? "未知"}（基线 ${identityBaseline}）；位置=${cleanup.identity?.locId ?? "无"}；锁血恢复=${guardRestore ? (guardRestore.ok ? `基线=${guardRestore.before}→${guardRestore.after}` : `异常(${guardRestore.reason ?? "unknown"})`) : "无需"}`);
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
        summary.observed.cleanup = { error: String(err?.message ?? err).slice(0, 160) };
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // ===== 已执行行硬断言 =====
    if (summary.rows[ROW_SAFE]?.status === "executed") {
      const sa = safeRes ?? {};
      // A1 0288 游客 + 巡警：blocked 文案（NOW / notForPolice）且按 E/命令均未打开箱、无动作
      expect(Boolean(sa.civilian?.ok === true && BLOCKED_NOW_RE.test(String(sa.civilian?.blocked ?? ""))
        && sa.civilian?.noEffect === true
        && sa.police?.ok === true && BLOCKED_POLICE_RE.test(String(sa.police?.blocked ?? ""))
        && sa.police?.noEffect === true && /海湾巡警无法使用/.test(String(sa.police?.rejectText ?? sa.police?.feedbackText ?? sa.police?.cmd?.ackText ?? ""))),
        `保险箱三身份-游客应 blocked「${NOTICE.becomeCriminal}」、巡警应 blocked「${NOTICE.notForPolice}」，且按 E/ctl.interact 均无动作、未开箱（civ=${JSON.stringify(trimAttempt(sa.civilian))} pol=${JSON.stringify(trimAttempt(sa.police))}）`).toBe(true); // A1
      // A2 0288 红名：菜单可用 + 动作 unlock/lockpick/操作中 + 容器打开
      const act = sa.criminal?.action ?? {};
      expect(Boolean(sa.criminal?.ok === true && sa.criminal?.actionSeen === true
        && act.kind === "unlock" && act.method === "lockpick" && /操作中/.test(String(act.label ?? ""))
        && sa.criminal?.boxOpen === true && sa.criminal?.identity === "criminal"),
        `保险箱三身份-红名：菜单开锁可用，真实 E 进入 unlock/lockpick 动作（操作中），完成消耗开锁器并打开保险箱（box key city:<id>）（criminalMenu=${JSON.stringify(sa.criminalMenu ?? null)} action=${JSON.stringify(act)} criminal=${JSON.stringify(sa.criminal?.boxOpen)}）`).toBe(true); // A2
    }
    if (summary.rows[ROW_LOCKER]?.status === "executed") {
      const lk = lockerRes ?? {};
      // A3 0289 游客
      expect(Boolean(lk.civilian?.ok === true && BLOCKED_NOW_RE.test(String(lk.civilian?.blocked ?? ""))
        && lk.civilian?.opened !== true && lk.civilian?.noEffect === true),
        `寄存柜三身份-游客：搜索 blocked「${NOTICE.becomeCriminal}」，按 E 未打开寄存柜（civ=${JSON.stringify(trimAttempt(lk.civilian))}）`).toBe(true); // A3
      // A4 0289 巡警：普通货柜入口隐藏（menu null）+ 按 E 无动作 + ctl.interact「不可用」+ 未打开（legacyCsvDiff）
      const pol = lk.police ?? {};
      expect(Boolean(pol.ok === true && pol.hiddenEntry === true && pol.before?.identity === "police" && pol.before?.menuModel == null
        && pol.press?.actionSeen !== true && pol.opened === false && pol.after?.boxOpen !== true
        && /不可用|海湾巡警无法使用/.test(String(pol.rejectText ?? pol.feedbackText ?? pol.cmd?.ackText ?? ""))),
        `寄存柜三身份-巡警：普通货柜对巡警入口隐藏（menuOf=null、无 prompt），按 E 无动作、容器未打开，ctl.interact 被拒「${NOTICE.unavailable}」/「${NOTICE.notForPolice}」（pol=${JSON.stringify({ ok: pol.ok, hiddenEntry: pol.hiddenEntry, before: pol.before, press: pol.press, cmd: pol.cmd, after: pol.after, opened: pol.opened }).slice(0, 700)}）`).toBe(true); // A4
      // A5 0289 红名：搜索动作 + 容器打开并揭示
      const cr = lk.criminal ?? {};
      const boxL = cr.box ?? {};
      expect(Boolean(cr.ok === true && cr.actionSeen === true && cr.action
        && cr.boxOpen === true && cr.identity === "criminal"
        && (Number(boxL.itemCount) > 0 || (boxL.pending === 0 && Number(boxL.slotsCount) > 0))),
        `寄存柜三身份-红名：菜单搜索可用，真实 E 进入搜索动作，容器打开（box key city:<id>）并揭示物品（cr=${JSON.stringify(cr).slice(0, 600)}）`).toBe(true); // A5
    }
    if (summary.rows[ROW_PC]?.status === "executed") {
      const pc = pcRes ?? {};
      // A6 0290 游客
      expect(Boolean(pc.civilian?.ok === true && BLOCKED_NOW_RE.test(String(pc.civilian?.blocked ?? "")) && pc.civilian?.noEffect === true),
        `电脑三身份-游客：破解 blocked「${NOTICE.becomeCriminal}」，真实 E 无动作（civ=${JSON.stringify(trimAttempt(pc.civilian))}）`).toBe(true); // A6
      // A7 0290 巡警
      expect(Boolean(pc.police?.ok === true && BLOCKED_POLICE_RE.test(String(pc.police?.blocked ?? ""))
        && pc.police?.noEffect === true && /海湾巡警无法使用/.test(String(pc.police?.rejectText ?? pc.police?.feedbackText ?? pc.police?.cmd?.ackText ?? ""))),
        `电脑三身份-巡警：破解 blocked「${NOTICE.notForPolice}」，真实 E/ctl.interact 无动作（pol=${JSON.stringify(trimAttempt(pc.police))}）`).toBe(true); // A7
      // A8 0290 红名：菜单可用 + 动作 hack/充能中...
      const actP = pc.criminal?.action ?? {};
      expect(Boolean(pc.criminal?.ok === true && pc.criminal?.actionSeen === true
        && actP.kind === "hack" && /充能/.test(String(actP.label ?? "")) && pc.criminal?.identity === "criminal"),
        `电脑三身份-红名：菜单破解可用，真实 E 进入破解进度（kind=hack / label 充能中...）（menu=${JSON.stringify(pc.criminalMenu ?? null)} action=${JSON.stringify(actP)} criminal=${JSON.stringify(pc.criminal ?? null).slice(0, 400)}）`).toBe(true); // A8
    }

    if (skippedRows.length) {
      void (`data-precondition: 存在未执行行（${skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常或过小 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]); // A9
    expect(shots.map((s) => s.name).sort(), "证据截图清单应与约定一致").toEqual([...SHOT_NAMES].sort()); // A10
    expect(skippedRows, `全部业务行应已执行（skippedRows=${JSON.stringify(skippedRows)}）`).toEqual([]); // A11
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
