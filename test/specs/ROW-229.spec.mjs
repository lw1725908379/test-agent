/**
 * ROW-229 RN-1127-0297~0299｜执勤Tab个人背包受限可见 / 巡警破解电脑破门开锁被限 / 合法没收与警站补弹可用
 * 一句话目的：在迈阿密海滨特区（roam，locKind=city）以单账号执勤巡警（GM setup 切 police）真实交互验证：
 * ① RN-1127-0297 执勤中真实按 Tab：源码 locked=bagOpenBlock(g)（police→NOTICE.bagRestricted「个人物品取用受限」）→
 *   toast 受限提示 + inventory 面板不驻留（ui/panels/inventory.ts:688-693 locked→toast+close）；同时核对权威装备 5 槽与
 *   备弹/补给等于当前套装配发（expectedLoadout(preset, stage)）；旧 CSV「背包界面打开/个人物品区受限提示/配发装备区显示套装」
 *   与源码冲突记 legacyCsvDiff；
 * ② RN-1127-0298 巡警破解电脑被拒（sec_usb_terminal allowedFactions=["criminal"]→blocked「海湾巡警无法使用」、按 E/ctl.interact 无动作、
 *   快照不变）＋ ordinary 上锁门 force/silent 破门与 lockpick 悄悄开锁均 blocked「海湾巡警无法使用」、按 E/命令被拒无动作、门未损坏、
 *   开锁器未消耗（begin 在 roleBlock 处提前返回）；
 * ③ RN-1127-0299 警站补给点补弹回满（GM 移除 1 发备弹→7s 补给动作→备弹=套装配发上限+toast）＋ 合法证物没收：
 *   GM 刷 1 个 camper 并冻结（setup）→ 巡警产品武器真实开火击倒 → 产品倒地流血结算死亡（downed.ts:193-213,322-394）→ 红名死亡掉落 drop(criminalLoot=true) → 站到掉落包菜单「没收」→
 *   真实按 E 进入「没收中...」(collect 6s) → 掉落包从场景移除 + shift.earnings 增加 >0（policeSeized→pay loot）；
 *   源码无客户端可见「警用容器」（custodySettlement evidenceOf 仅上铐/送监内存审计）→ 记 legacyCsvDiff/limitation，不伪造容器；
 *
 * 产品源码依据（D:/codes/redname @ e33eb722bb，只读；规则字典 shared/dictionaries/*.json 位于仓库根 shared）：
 * - Tab/背包：core/systems/playerBagAccess.ts:33-56 bagOpenBlock(police)=NOTICE.bagRestricted；ui/panels/inventory.ts:688-693
 *   locked→g.toast(locked,"warn")+close()；render/input.ts:984-988 Tab toggle inventory。
 * - 电脑：core/systems/city/index.ts:1341-1400 computerRoleBlock→securityFactionBlockNotice("sec_usb_terminal",police)=NOTICE.notForPolice
 *   （security-blueprints.json sec_usb_terminal allowedFactions=["criminal"]）；menu 始终返回「破解」blocked。
 * - 门：core/systems/drops.ts:637-810 door.menu（ordinary→force/silent+lockpick，roleBlock=securityFactionBlockNotice(
 *   "sec_door_ordinary_alarmed",police)=NOTICE.notForPolice；breakable_door defaults allowedFactions=["criminal"]）；
 *   begin 在 roleBlock 处返回原因不进入 action/不扣 lockpick/不 noise/不 openDoor；core/data/security.ts:315-368。
 * - 补给：core/systems/police/index.ts:2585-2635 police_refill；police/loadout.ts:149-166 refillAmmo（按当前装备武器弹药类型补到 kitAmmo 上限）；
 *   police/patrolCars.ts:14-21 refillTrunkBlock（警车后备箱敞开/未上锁阻断）；POLICE_REFILL.sec=7。
 * - 证物没收：core/systems/drops.ts:390-505 registerInteraction("drop")：police+criminalLoot===true+执勤→menu option id=seize 文本「没收」；
 *   duration=POLICE_SEIZE_SEC=6s；begin{label:"没收中...",kind:"collect"}；done→settleHeistLoot+removeInter+emit policeSeized；
 *   police/index.ts:3038 pay(g,"loot",amount) 入 shift.earnings（POLICE_REWARD.loot=5000+floor(otherValue*0.2)）；
 *   红名死亡掉落：core/systems/rules.ts:43-48 dropBotLoot（criminalLoot=ch.faction==="criminal"，stacks=inv+gearStacks(weapons)，空则 spawnDrop 返回 null）；
 *   ai/index.ts:245-282 spawnBotChar（camper→faction criminal、masked=true、botSpawnLoadout 保证至少 1 把武器 → 必有掉落物）；联机副本 drop.inv/cash 不同步（boxes.ts:141-145），以没收前后 earnings 差值核验；
 *   tools.ts:1036-1080 tools.botSpawn（GM 生成 camper=raider 风格）；police/custodySettlement.ts:20-31 evidenceOf/logEvidence 仅上铐/送监审计。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：initTestEnv(roam,{force:true,ensureOnFoot:true})（失败→scene skip）→ closeIntro → ensureInput → closePanels →
 *      基线 readCustodyState/readPermState（须 locKind=city、identity=civilian、未铐/未投降/未拘留；记录 lockpick 基线）→
 *      beginGodGuard（非 HP 校验：红名/巡警/真实开火击杀 camper 仅打非玩家目标，无 HP/受击/倒地/死亡断言，finally 恢复）→
 *      截 00-env.png → switchPermIdentity(police)（GM setup，等 identity=police & shift.preset=patrol）
 *   S1 RN-1127-0297：截 01-tab-before.png → runPoliceTabRestricted（真实按 Tab 采样 1.2s：toast「个人物品取用受限」+ inventory 不驻留；
 *      equipMatchesGear 5 槽 + kitDiff 备弹/补给 对 expectedLoadout）→ 截 02-tab-after.png
 *   S2 RN-1127-0298：probeBlockedLootTarget(city_computer, /海湾巡警无法使用/)（截 03/04）→ runPoliceDoorDenied（运行时选 ordinary 上锁可破门，
 *      必要时执勤背包 GM 补 1 个 lockpick 用于非消耗核对 → 读菜单 force/lockpick blocked → 截 05 → 真实按 E + ctl.interact(force/lockpick) →
 *      回读门/开锁器 → 截 06）
 *   S3 RN-1127-0299：runPoliceRefillFull（GM 移除 1 发备弹→7s 补给→备弹=上限+toast；截 07/08）→ runPoliceEvidenceSeize
 *      （gmSpawnBots camper + gmAiControl freeze → alignShotLane/switchToWeaponSlot(0)/fireG1StandingOnce 真实击杀 → 等 drop →
 *      站到 drop 菜单「没收」截 09 → 真实按 E 进入「没收中...」截 10 → 轮询 drop 移除/earnings 增加 截 11）
 *   Z 收尾（finally 必跑）：cleanupPerm（关面板/清刷敌/恢复身份基线 civilian）→ restoreGodGuard →
 *      cleanupGmItemsToBaseline(lockpick, civilian 基线) → 截 12-restored.png → attach/result.json
 *
 * 前置 / skip 条件（全部 data-precondition；行级 skip，未执行行不得记 passed）：
 *   - scene：initTestEnv(roam) 失败或场景异常（locId/locKind/场景初始化）
 *   - input：ensureInput 失败；电脑/门/补给点/掉落包站位或菜单未就绪；按 E/瞄准开火输入门禁失败；补给动作未启动
 *   - state：初始身份非普通游客/被铐/已投降/拘留中；锁血守卫未就绪；GM 切巡警失败或无执勤 shift；无 fresh 可达电脑/ordinary 上锁门候选；无 police_refill；GM 刷 camper 失败/未击杀/未产生 criminalLoot 掉落（状态前置不足）
 *
 * 资源预算：GM 身份切换 1 次（收尾恢复 civilian）；GM 移除 1 发备弹（产品补给净零）；GM 临时补 1 个 lockpick 仅用于非消耗核对（finally 按基线回收）；
 *   GM 刷 1 个 camper 并冻结（清除敌）+ 真实击杀产生 1 个 criminalLoot 掉落并被没收（一次性世界掉落，记录）；
 *   普通容器/电脑/门保持未打开/上锁未消耗；锁血守卫按基线恢复；预计 150–240s。
 * 证据清单（13 张，与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、01-tab-before.png、02-tab-after.png、03-computer-menu.png、04-computer-after.png、05-door-before.png、
 *   06-door-after-e.png、07-refill-before.png、08-refill-after.png、09-evidence-menu.png、10-evidence-seizing.png、
 *   11-evidence-seized.png、12-restored.png
 * 断言顺序：S0/S1-S3 步骤落盘 → 已执行行硬断言 A1–A19（按行 status=executed 守卫）→ 若有 skippedRows 统一 test.skip →
 *   A20 skippedRows=[] → A21 badShots=[] → A22 截图清单=13 张。
 * 预期耗时：约 150–240 秒（init 20–40s；Tab/装备比对 ~10s；电脑/门 ~40s；补弹 ~20s；刷敌击杀/没收 ~60s；截图/收尾 ~10s；test.setTimeout 600s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { loadEnv } from "../env.mjs";
import { readGameSession, readSessionBundle, ensureRealmJoined } from "../flows/session.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { closePanels } from "../flows/identity.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { readPermState, switchPermIdentity, cleanupPerm, NOTICE } from "../flows/b04-dev-b04-10.mjs";
import { readCustodyState } from "../flows/b04-dev-b04-06.mjs";
import { readPoliceState, cleanupGmItemsToBaseline } from "../flows/b04-dev-b04-01.mjs";
import { probeBlockedLootTarget, runPoliceRefillFull } from "../flows/b04-dev-b04-13.mjs";
import { runPoliceTabRestricted, runPoliceDoorDenied, runPoliceEvidenceSeize } from "../flows/b04-dev-b04-14.mjs";

const CASE_ID = "ROW-229";
const WI = "DEV-B04-14";
const SCENE_ID = "roam";
const ROW_297 = "RN-1127-0297";
const ROW_298 = "RN-1127-0298";
const ROW_299 = "RN-1127-0299";
const ROW_IDS = [ROW_297, ROW_298, ROW_299];
const SHOT_NAMES = [
  "00-env.png", "01-tab-before.png", "02-tab-after.png", "03-computer-menu.png", "04-computer-after.png",
  "05-door-before.png", "06-door-after-e.png", "07-refill-before.png", "08-refill-after.png",
  "09-evidence-menu.png", "10-evidence-seizing.png", "11-evidence-seized.png", "12-restored.png",
];
const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: WI, scene: SCENE_ID, rows: {},
  observed: {
    initial: null, guard: null, duty: null, r297: null, r298: null, r298Lockpick: null, r299: null, cleanup: null,
  },
  gm: [],
  legacyCsvDiff: [
    "RN-1127-0297 旧 CSV「背包界面打开 / 个人物品区显示受限提示 / 配发装备区显示当前套装物品」：当前源码执勤巡警按 Tab 由 ui/panels/inventory.ts:688-693 locked=bagOpenBlock(g)（playerBagAccess.ts:33-56→NOTICE.bagRestricted「个人物品取用受限」）直接 toast 并 close()，背包界面不驻留、无执勤受限背包/配发装备区 UI；配发装备与补给为权威状态 equip/invCounts，与 PATROL_STAGES 一致（本 spec 用 equipMatchesGear + kitDiff 核对），不伪造受限背包界面。",
    "RN-1127-0299 旧 CSV「没收成功并把物品转入警用容器」：当前源码地面证物没收 done 仅 settleHeistLoot + loc.removeInter(drop.id) + bus.emit(\"policeSeized\")→shift.earnings 入赏金；custodySettlement.ts evidenceOf/logEvidence 仅用于上铐逮捕/送监内存审计，无客户端可见警用容器；按源码断言掉落包移除+earnings 增加>0 并记录。",
  ],
  limitations: [
    "Tab 装备/补给核对使用权威状态（equip 5 槽 + invCounts kit）对照 expectedLoadout(patrol, shift.stage)；stage 随州服真实运行时长取档（stage0/1 pistol_ammo_1=60、mp_ammo_1=360）。",
    "证物没收为一次性世界掉落消耗（camper 被真实击杀→掉落被没收→drop 移除）；若击杀/掉落/没收任何阶段前置不足，按 row skip 留证，不伪造容器。",
    "开锁器：仅在执勤背包无 lockpick 时 GM 补 1 个用于「悄悄开锁被拒且开锁器未消耗」核对（pending_inbox 签收若导致执勤态变化由 flow 恢复并记录）；收尾按 civilian 基线回收。",
    "单账号：巡警由 GM setup 切身份；camper 由 GM 刷出并冻结（setup），开火击杀为产品真实武器/输入；god guard 保护玩家不被 camper 反击致死。",
  ],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: ROW_IDS,
      name: "RN-1127-0297~0299｜执勤Tab个人背包受限可见 / 巡警破解电脑破门开锁被限 / 合法没收与警站补弹可用",
      module: "战斗与警务", wi: WI,
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
      summary,
    }, null, 2));
  } catch { /* ignore */ }
};
const attachSteps = async (testInfo) => {
  await testInfo.attach("steps", {
    body: Buffer.from(JSON.stringify({ steps, summary, skippedRows, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2)),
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
    await page.waitForTimeout(220).catch(() => undefined);
  }
  const rec = { name, label, path: file, size };
  const idx = shots.findIndex((s) => s.name === name);
  if (idx >= 0) shots[idx] = rec; else shots.push(rec);
  if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return rec;
};
const ensurePolice = async (page, tag) => {
  let st = await readPoliceState(page).catch(() => null);
  if (st?.ok && st.identity === "police" && st.police?.shift) return { ok: true, state: st, switched: false };
  const sw = await switchPermIdentity(page, "police", { timeoutMs: 12_000 });
  summary.gm.push({ action: `switchIdentity(police,${tag})`, ok: sw.ok, reason: sw.reason ?? null });
  await page.waitForTimeout(260).catch(() => undefined);
  st = await readPoliceState(page).catch(() => null);
  return { ok: Boolean(st?.ok && st.identity === "police" && st.police?.shift), state: st, switched: true, sw };
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-229｜巡警执勤背包/破门/证物没收与补给", () => {
  test("RN-1127-0297~0299｜执勤Tab个人背包受限可见 / 巡警破解电脑破门开锁被限 / 合法没收与警站补弹可用", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);

    let godGuard = null;
    let initOk = false;
    let lockpickBaseline = 0;
    let tabRes = null;
    let compRes = null;
    let doorRes = null;
    let refillRes = null;
    let seizeRes = null;
    let cleanupObs = null;
    let guardRestore = null;
    let itemCleanup = null;

    try {
      const init = await initTestEnv(page, SCENE_ID, { force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
      initOk = init.ok === true;
      if (!init.ok) {
        const why = `initTestEnv(${SCENE_ID}) 失败（${init.reason ?? "unknown"}${init.firstFailure ? `；首次=${init.firstFailure}；会话归州恢复=${init.recover?.ok ? "成功" : init.recover?.reason ?? "无"}` : ""}）`;
        addStep(testInfo, "S0 场景初始化", "skipped", `data-precondition(scene): ${why}`);
        for (const id of ROW_IDS) markSkipped(testInfo, id, "scene", why);
      } else {
        await closeIntro(page);
        const ubin = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ubin.ok) {
          const why = `ensureInput 失败（${ubin.reason ?? ubin.overlay?.state ?? "unknown"}）`;
          addStep(testInfo, "S0 输入可用", "skipped", `data-precondition(input): ${why}`);
          for (const id of ROW_IDS) markSkipped(testInfo, id, "input", why);
        } else {
          await closePanels(page).catch(() => undefined);
          const st0 = await readCustodyState(page);
          const perm0 = await readPermState(page, null);
          if (!st0.ok) {
            for (const id of ROW_IDS) markSkipped(testInfo, id, "state", st0.reason ?? "state-unavailable");
          } else {
            lockpickBaseline = Number(perm0?.invCounts?.lockpick ?? 0) || 0;
            summary.observed.initial = {
              locId: st0.locId, locKind: st0.locKind, identity: st0.identity,
              cuffed: st0.player.cuffed, surrendered: st0.player.surrendered,
              detention: st0.detention, cash: st0.cash, deposit: st0.deposit,
              lockpick: lockpickBaseline, invCounts: perm0?.invCounts ?? {},
            };
            addStep(testInfo, "S0 场景就绪", "passed",
              `场景=${st0.locId}/${st0.locKind}；身份=${st0.identity}；被铐=${st0.player.cuffed}；投降=${st0.player.surrendered}；拘留 releaseIn=${st0.detention?.releaseIn ?? 0}；开锁器基线=${lockpickBaseline}`);
            if (st0.locKind !== "city" || st0.identity !== "civilian" || st0.player.cuffed || st0.player.surrendered || (st0.detention?.releaseIn ?? 0) > 0) {
              const why = `初始状态不满足（locKind=${st0.locKind} identity=${st0.identity} cuffed=${st0.player.cuffed} surrendered=${st0.player.surrendered} releaseIn=${st0.detention?.releaseIn ?? 0}）`;
              for (const id of ROW_IDS) markSkipped(testInfo, id, "state", why);
            } else {
              godGuard = await beginGodGuard(page, { why: CASE_ID }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
              summary.observed.guard = godGuard;
              addStep(testInfo, "S0 锁血守卫（非 HP 校验 setup）", godGuard?.ok !== false ? "passed" : "failed",
                `基线=${godGuard?.before ?? "无"}；动作=${godGuard?.action ?? godGuard?.reason ?? "无"}`);
              await shot(page, testInfo, "00-env.png", "迈阿密城内 roam 前置场景（普通游客基线）");
              if (godGuard?.ok === false) {
                const why = `锁血守卫未就绪（${godGuard.reason ?? godGuard.action ?? "unknown"}）`;
                for (const id of ROW_IDS) markSkipped(testInfo, id, "state", why);
              } else {
                const swP = await switchPermIdentity(page, "police", { timeoutMs: 12_000 });
                summary.gm.push({ action: "switchIdentity(police,S0)", ok: swP.ok, reason: swP.reason ?? null });
                await page.waitForTimeout(280).catch(() => undefined);
                const duty0 = await readPoliceState(page).catch(() => null);
                summary.observed.duty = duty0 ? { ok: duty0.ok, identity: duty0.identity, shift: duty0.police?.shift ? { preset: duty0.police.shift.preset, stage: duty0.police.shift.stage } : null } : null;
                if (!(swP.ok && duty0?.ok && duty0.identity === "police" && duty0.police?.shift)) {
                  const why = `GM 切执勤巡警失败（${swP.reason ?? "shift-missing"}）`;
                  for (const id of ROW_IDS) markSkipped(testInfo, id, "state", why);
                } else {
                  // ===== S1 RN-1127-0297：执勤 Tab 受限 + 配发装备核对 =====
                  await shot(page, testInfo, "01-tab-before.png", "执勤巡警按 Tab 前（身份=police，执勤中）");
                  tabRes = await runPoliceTabRestricted(page, {
                    testInfo, reason: `${CASE_ID}-0297`,
                    hooks: {
                      onAfter: async () => {
                        await shot(page, testInfo, "02-tab-after.png", "执勤中真实按 Tab 后：仅 toast「个人物品取用受限」，背包界面不驻留");
                      },
                    },
                  }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 160) }));
                  summary.observed.r297 = tabRes;
                  if (tabRes?.ok) {
                    summary.rows[ROW_297] = { status: "executed", ok: true, toast: tabRes.tab?.restrictedToast ?? null, equipOk: tabRes.equipped?.ok === true, kitOk: tabRes.kit?.ok === true };
                    addStep(testInfo, `${ROW_297} 执勤 Tab 受限与配发装备`, "passed",
                      `toast=${tabRes.tab?.restrictedToast}；背包面板驻留=${tabRes.tab?.bagAfter?.panelVisible === true ? "是" : "否"}；仍执勤=${tabRes.after?.identity}/${tabRes.after?.shift?.preset}；装备 5 槽一致=${tabRes.equipped?.ok}（diffs=${JSON.stringify(tabRes.equipped?.diffs ?? {})}）；补给 kit 一致=${tabRes.kit?.ok}（diffs=${JSON.stringify(tabRes.kit?.diffs ?? {})}）`);
                  } else if (["state", "identity"].includes(tabRes?.stage)) {
                    markSkipped(testInfo, ROW_297, "state", tabRes?.reason ?? "precondition");
                  } else {
                    summary.rows[ROW_297] = { status: "executed", ok: false };
                    addStep(testInfo, `${ROW_297} 执勤 Tab 受限与配发装备`, "failed", `期望受限 toast+面板不驻留+装备/补给一致；实际 ${String(tabRes?.reason ?? "").slice(0, 420)}`);
                  }

                  // ===== S2 RN-1127-0298：电脑破解被拒 + 普通上锁门 force/lockpick 被拒 =====
                  const ensure298 = await ensurePolice(page, "prep-298");
                  summary.observed.r298Lockpick = { baseline: lockpickBaseline };
                  if (!ensure298.ok) {
                    markSkipped(testInfo, ROW_298, "state", "执勤巡警前置不可用（S2）");
                    markSkipped(testInfo, ROW_299, "state", "执勤巡警前置不可用（未进入 S3）");
                  } else {
                    compRes = await probeBlockedLootTarget(page, {
                      kind: "city_computer", expectedBlocked: /海湾巡警无法使用/, testInfo, test, reason: `${CASE_ID}-0298-pc`,
                      hooks: {
                        onMenu: async () => { await shot(page, testInfo, "03-computer-menu.png", "执勤巡警站在电脑前：菜单「破解」blocked=海湾巡警无法使用"); },
                        onAfter: async () => { await shot(page, testInfo, "04-computer-after.png", "巡警真实按 E + ctl.interact 后：无动作、目标/背包不变"); },
                      },
                    }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 160) }));
                    doorRes = await runPoliceDoorDenied(page, {
                      testInfo, test, reason: `${CASE_ID}-0298-door`,
                      hooks: {
                        onMenu: async ({ lockpickBefore, lockpickSetup }) => {
                          summary.observed.r298Lockpick.guard = { lockpickBefore, lockpickSetup };
                          await shot(page, testInfo, "05-door-before.png", "执勤巡警站在 ordinary 上锁门前：破门/悄悄开锁选项均 blocked=海湾巡警无法使用");
                        },
                        onAfter: async () => { await shot(page, testInfo, "06-door-after-e.png", "巡警真实按 E + ctl.interact(force/lockpick) 后：无动作、门未损坏、开锁器未消耗"); },
                      },
                    }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 160) }));
                    summary.observed.r298 = { computer: compRes, door: doorRes };
                    const cOk = compRes?.ok === true;
                    const dOk = doorRes?.ok === true;
                    if (cOk && dOk) {
                      summary.rows[ROW_298] = { status: "executed", ok: true, computerBlocked: compRes?.blocked ?? null, doorLock: doorRes?.door?.lock ?? null };
                      addStep(testInfo, `${ROW_298} 巡警电脑/破门/悄悄开锁被限`, "passed",
                        `电脑 ${compRes?.target?.id} blocked=${compRes?.blocked} 按E动作=${compRes?.press?.actionSeen ? "有" : "无"} ack=${compRes?.cmd?.ackText || "无"} 快照不变=${compRes?.unchanged?.ok === true}；门 ${doorRes?.door?.id}(${doorRes?.door?.lock}) 选项=${(doorRes?.menu?.options ?? []).map((o) => `${o.id}:${o.blocked ?? "ok"}`).join("/")} 按E动作=${doorRes?.press?.actionSeen ? "有" : "无"} 门完整=${doorRes?.doorIntact} 开锁器=${doorRes?.before?.lockpickCount}→${doorRes?.after?.lockpickCount}`);
                    } else if (![compRes?.stage, doorRes?.stage].includes("result")) {
                      const kind = [compRes?.stage, doorRes?.stage].includes("input") ? "input" : "state";
                      markSkipped(testInfo, ROW_298, kind, `电脑=${compRes?.stage}:${String(compRes?.reason ?? "").slice(0, 120)}；门=${doorRes?.stage}:${String(doorRes?.reason ?? "").slice(0, 160)}`);
                    } else {
                      summary.rows[ROW_298] = { status: "executed", ok: false };
                      addStep(testInfo, `${ROW_298} 巡警电脑/破门/悄悄开锁被限`, "failed", `期望电脑与门均被拒且无动作/门未损坏/开锁器未消耗；实际 电脑=${String(compRes?.reason ?? "").slice(0, 200)}；门=${String(doorRes?.reason ?? "").slice(0, 200)}`);
                    }

                    // ===== S3 RN-1127-0299：警站补弹 + 证物合法没收 =====
                    const ensure299 = await ensurePolice(page, "prep-299");
                    if (!ensure299.ok) {
                      markSkipped(testInfo, ROW_299, "state", "执勤巡警前置不可用（S3）");
                    } else {
                      refillRes = await runPoliceRefillFull(page, {
                        testInfo, reason: `${CASE_ID}-0299-refill`,
                        hooks: {
                          onSpotReady: async () => { await shot(page, testInfo, "07-refill-before.png", "警站补给点：交互提示「补充补给」（GM 移除 1 发备弹缺口前）"); },
                          onRefilled: async () => { await shot(page, testInfo, "08-refill-after.png", "补充补给 7s 完成：备弹回满套装配发上限 + 补满 toast"); },
                        },
                      }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 160) }));
                      seizeRes = await runPoliceEvidenceSeize(page, {
                        testInfo, test, reason: `${CASE_ID}-0299-seize`,
                        hooks: {
                          onMenu: async () => { await shot(page, testInfo, "09-evidence-menu.png", "站在红名死亡掉落包前：菜单选项「没收」（id=seize，非 blocked）"); },
                          onSeizing: async () => { await shot(page, testInfo, "10-evidence-seizing.png", "真实按 E 开始合法没收：动作「没收中...」(collect 6s)"); },
                          onAfter: async () => { await shot(page, testInfo, "11-evidence-seized.png", "没收完成：掉落包从场景移除，shift.earnings 入账增加"); },
                        },
                      }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 160) }));
                      summary.observed.r299 = { refill: refillRes, seize: seizeRes };
                      const rOk = refillRes?.ok === true;
                      const sOk = seizeRes?.ok === true;
                      if (rOk && sOk) {
                        summary.rows[ROW_299] = { status: "executed", ok: true, ammoAfter: refillRes?.ammoAfter, earningsDelta: seizeRes?.earningsDelta ?? null };
                        addStep(testInfo, `${ROW_299} 警站补弹与证物合法没收`, "passed",
                          `补弹：prompt=${refillRes?.promptText} 动作=${refillRes?.actionSeen}/${refillRes?.actionGone} 缺口=${refillRes?.gap?.before}→${refillRes?.gap?.after} 备弹=${refillRes?.ammoBefore}→${refillRes?.ammoAfter}/${refillRes?.expectedAmmo} toast=${refillRes?.toast ?? "无"}；没收：掉包=${seizeRes?.drop?.id}(物品=${seizeRes?.drop?.invCount} 现金=${seizeRes?.drop?.cashN}) 菜单=${seizeRes?.menu?.option?.text}/${seizeRes?.menu?.option?.blocked ?? "ok"} 动作=${JSON.stringify(seizeRes?.actionSeen ?? null)} 掉落移除=${seizeRes?.dropGone} earnings=${seizeRes?.earningsBefore}→${seizeRes?.earningsAfter}(+${seizeRes?.earningsDelta})`);
                      } else if (![refillRes?.stage, seizeRes?.stage].includes("result")) {
                        const inputish = [refillRes?.stage, seizeRes?.stage].some((s) => s === "input" || s === "lane")
                          || (refillRes?.stage === "stand" && !/no-police-refill/.test(String(refillRes?.reason ?? "")));
                        markSkipped(testInfo, ROW_299, inputish ? "input" : "state",
                          `补弹=${refillRes?.stage}:${String(refillRes?.reason ?? "").slice(0, 140)}；没收=${seizeRes?.stage}:${String(seizeRes?.reason ?? "").slice(0, 180)}`);
                      } else {
                        summary.rows[ROW_299] = { status: "executed", ok: false };
                        addStep(testInfo, `${ROW_299} 警站补弹与证物合法没收`, "failed", `期望补弹回满+没收成功入账；实际 补弹=${String(refillRes?.reason ?? "").slice(0, 180)}；没收=${String(seizeRes?.reason ?? "").slice(0, 240)}`);
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    } finally {
      try {
        cleanupObs = await cleanupPerm(page, { identityBaseline: "civilian", testInfo, reason: `${CASE_ID}-cleanup`, test, clearBots: initOk });
        guardRestore = godGuard ? await restoreGodGuard(page, godGuard, { why: CASE_ID }).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 140) })) : null;
        itemCleanup = await cleanupGmItemsToBaseline(page, { lockpick: lockpickBaseline }, ["lockpick"]).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        summary.observed.cleanup = { ...cleanupObs, guardRestore, itemCleanup };
        addStep(testInfo, "Z 收尾清理", cleanupObs?.identity?.identity === "civilian" ? "passed" : "failed",
          `关面板=${cleanupObs?.panels?.ok ? "完成" : "异常"}；清刷敌=${cleanupObs?.bots?.ok === true ? "完成" : "异常"}；身份恢复=${cleanupObs?.identity?.identity ?? "未知"}（基线 civilian）；锁血恢复=${guardRestore ? (guardRestore.ok ? `基线=${guardRestore.before}→${guardRestore.after}` : `异常(${guardRestore.reason ?? "unknown"})`) : "无需"}；开锁器回收=${itemCleanup?.ok === true ? `基线=${lockpickBaseline}` : JSON.stringify(itemCleanup ?? null).slice(0, 120)}`);
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
        summary.observed.cleanup = { error: String(err?.message ?? err).slice(0, 160) };
      }
      if (!page.isClosed()) await shot(page, testInfo, "12-restored.png", "收尾：恢复普通游客/锁血/开锁器基线后").catch(() => undefined);
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // ===== 已执行行硬断言 =====
    if (summary.rows[ROW_297]?.status === "executed") {
      expect(Boolean(summary.observed.duty?.identity === "police" && summary.observed.duty?.shift?.preset === "patrol"), `入职巡警后应为 identity=police 且 shift.preset=patrol（duty=${JSON.stringify(summary.observed.duty ?? null)}）`).toBe(true); // A1
      expect(String(tabRes?.tab?.restrictedToast ?? ""), "执勤中按 Tab 应出现「个人物品取用受限」toast（NOTICE.bagRestricted）").toMatch(/个人物品取用受限/); // A2
      expect(Boolean(tabRes?.tab?.bagAfter?.panelVisible === false && tabRes?.after?.identity === "police" && Boolean(tabRes?.after?.shift)), `执勤中按 Tab 后背包界面不应驻留且身份仍为执勤巡警（bagVisible=${tabRes?.tab?.bagAfter?.panelVisible} identity=${tabRes?.after?.identity} shift=${Boolean(tabRes?.after?.shift)}）`).toBe(true); // A3
      expect(Boolean(tabRes?.equipped?.ok === true), `配发装备 5 槽应等于当前套装配发（diffs=${JSON.stringify(tabRes?.equipped?.diffs ?? {})}）`).toBe(true); // A4
      expect(Boolean(tabRes?.kit?.ok === true), `配发备弹/补给应等于当前套装 kit（diffs=${JSON.stringify(tabRes?.kit?.diffs ?? {})}）`).toBe(true); // A5
    }
    if (summary.rows[ROW_298]?.status === "executed") {
      expect(String(compRes?.blocked ?? ""), "巡警对电脑(city_computer)菜单 blocked 应为「海湾巡警无法使用」（sec_usb_terminal allowedFactions=[criminal]）").toMatch(/海湾巡警无法使用/); // A6
      expect(Boolean(compRes?.ok === true && compRes?.press?.actionSeen !== true && compRes?.unchanged?.ok === true && compRes?.invUnchanged === true && /海湾巡警无法使用/.test(String(compRes?.rejectText ?? ""))), `电脑按 E 应无动作、ctl.interact 拒否反馈（ack 或 host toast）含「海湾巡警无法使用」、目标/背包不变（ok=${compRes?.ok} actionSeen=${compRes?.press?.actionSeen} reject=${compRes?.rejectText ?? ""} unchanged=${compRes?.unchanged?.ok}）`).toBe(true); // A7
      const dOpts = doorRes?.menu?.options ?? [];
      const forceOpt = dOpts.find((o) => o.id === "force" || o.id === "silent") ?? null;
      const pickOpt = dOpts.find((o) => o.id === "lockpick") ?? null;
      expect(Boolean(forceOpt && pickOpt && /海湾巡警无法使用/.test(String(forceOpt.blocked ?? "")) && /海湾巡警无法使用/.test(String(pickOpt.blocked ?? ""))), `ordinary 门菜单应同时含 force/silent 与 lockpick 且 blocked 均为「海湾巡警无法使用」（options=${JSON.stringify(dOpts).slice(0, 260)}）`).toBe(true); // A8
      expect(Boolean(doorRes?.press?.actionSeen !== true && doorRes?.noAction === true), `巡警对 ordinary 门按 E 应无动作（未进入破门/开锁动作；press=${JSON.stringify(doorRes?.press ?? null).slice(0, 200)}）`).toBe(true); // A9
      expect(Boolean(doorRes?.doorIntact === true && doorRes?.lockpickUnchanged === true && doorRes?.after?.doorState?.unlocked === false && doorRes?.after?.doorState?.open === false && doorRes?.after?.doorState?.stuckOpen !== true), `巡警尝试破门/开锁后门应保持上锁未损坏且开锁器未消耗（doorIntact=${doorRes?.doorIntact} lockpick=${doorRes?.before?.lockpickCount}→${doorRes?.after?.lockpickCount} door=${JSON.stringify(doorRes?.after?.doorState ?? null).slice(0, 200)}）`).toBe(true); // A10
    }
    if (summary.rows[ROW_299]?.status === "executed") {
      expect(String(refillRes?.promptText ?? ""), "警站补给点交互提示应含「补充补给」").toMatch(/补充补给/); // A11
      expect(Boolean(refillRes?.actionSeen === true && refillRes?.actionGone === true && refillRes?.gapOk === true && refillRes?.restored === true), `补弹动作应进入并完成、GM 缺口成功、备弹恢复（seen=${refillRes?.actionSeen} gone=${refillRes?.actionGone} gapOk=${refillRes?.gapOk} restored=${refillRes?.restored}）`).toBe(true); // A12
      expect(Boolean(refillRes?.capOk === true && refillRes?.mpCapOk === true && refillRes?.ammoAfter === refillRes?.expectedAmmo), `补弹后备弹应等于当前套装配发上限（ammoAfter=${refillRes?.ammoAfter} expected=${refillRes?.expectedAmmo} mp=${refillRes?.mpAfter}/${refillRes?.expectedMpAmmo}）`).toBe(true); // A13
      expect(String(`${refillRes?.toast ?? ""} ${(refillRes?.freshToasts ?? []).join(" ")}`), "补充补给完成应出现「弹药与补给」toast").toMatch(/弹药与补给/); // A14
      expect(Boolean(seizeRes?.hadLoot === true && seizeRes?.drop?.id && Number(seizeRes?.seizureDelta ?? 0) > 5000), `红名死亡掉落包应存在且没收赏金应超出基础奖励 5000（drop=${JSON.stringify(seizeRes?.drop ?? null).slice(0, 220)} seizureDelta=${seizeRes?.seizureDelta} hadLoot=${seizeRes?.hadLoot}）`).toBe(true); // A15
      expect(Boolean(seizeRes?.menu?.option && seizeRes.menu.option.id === "seize" && /没收/.test(String(seizeRes.menu.option.text ?? "")) && !seizeRes.menu.option.blocked), `执勤巡警对 criminalLoot 掉落包菜单应含非 blocked 的「没收」选项（option=${JSON.stringify(seizeRes?.menu?.option ?? null)}）`).toBe(true); // A16
      expect(Boolean(seizeRes?.actionSeen && (seizeRes.actionSeen.kind === "collect" || /没收/.test(String(seizeRes.actionSeen.label ?? "")))), `真实按 E 后应进入「没收中...」collect 动作（action=${JSON.stringify(seizeRes?.actionSeen ?? null).slice(0, 200)} via=${seizeRes?.via}）`).toBe(true); // A17
      expect(Boolean(seizeRes?.dropGone === true && seizeRes?.afterDropPresent === false), `没收完成后掉落包应从场景移除（dropGone=${seizeRes?.dropGone} afterDropPresent=${seizeRes?.afterDropPresent}）`).toBe(true); // A18
      expect(Number(seizeRes?.earningsDelta ?? 0), `没收完成后 shift.earnings 应增加 > 0（${seizeRes?.earningsBefore}→${seizeRes?.earningsAfter}）`).toBeGreaterThan(0); // A19
    }

    if (skippedRows.length) {
      void (`data-precondition: 存在未执行行（${skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }

    expect(skippedRows, "全部业务行应已执行（skippedRows=[]）").toEqual([]); // A20
    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图=${shots.length} 张，异常/过小=${badShots.length} 张；GM 动作=${summary.gm.length} 条`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A21
    expect(shots.map((s) => s.name).sort(), "证据截图清单应与约定一致（13 张）").toEqual([...SHOT_NAMES].sort()); // A22
  });
});

// [全 skip 零容忍] 场景初始化失败时用产品 travel.go 重新构造一次（force+ensureOnFoot），仍失败按硬失败抛错，不再 test.skip 落地。
const initTestEnv = async (page, target, opts = {}) => {
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    // 首次失败（页面掉回主菜单/无 server 或账号未入州）先走产品接口归州 resume，再 force 重试；不放宽场景门禁。
    const firstFailure = res?.reason ?? "unknown";
    const sess = await readGameSession(page).catch(() => null);
    const bundle = readSessionBundle();
    const env = (() => { try { return loadEnv(); } catch { return {}; } })();
    const realm = process.env.RN_REALM || env.RN_REALM || sess?.realm || bundle?.realm || null;
    const epoch = Number(process.env.RN_EPOCH) > 0 ? Number(process.env.RN_EPOCH) : (Number(sess?.epoch) || Number(bundle?.epoch) || null);
    const recover = realm
      ? await ensureRealmJoined(page, { realm, epoch }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }))
      : { ok: false, reason: "realm-missing" };
    const retry = await initTestEnvRaw(page, target, { ...(opts ?? {}), force: true, ensureOnFoot: true, why: `${opts?.why ?? "env-init"}:retry` })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    res = { ...retry, firstFailure, recover: { ok: recover?.ok === true, reason: recover?.reason ?? null }, retryAttempted: true };
  }
  return res;
};
