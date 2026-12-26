/**
 * ROW-228 RN-1127-0294~0296｜巡警不打开普通搜刮页 / 巡警拿散件拿货砸展柜被限 / 警站补弹后弹药回满
 * 一句话目的：在迈阿密海滨特区（roam，locKind=city）以单账号执勤巡警（GM setup 切身份）真实交互验证：
 * ① RN-1127-0294 巡警站在普通容器（city_container + 蓝图不含 police）前：源码对巡警入口隐藏（loc.menuOf=null，无菜单/无 prompt），
 *   真实按 E 无动作、无搜刮界面、容器未打开，产品命令 ctl.interact 回执「不可用」；旧 CSV「出现提示无法使用」按源码口径记 legacyCsvDiff；
 * ② RN-1127-0295 巡警尝试拿街头散件（blocked=「个人物品取用受限」）、拿走货物（blocked=「海湾巡警无法使用」）、砸开展柜（blocked=「海湾巡警无法使用」）：
 *   真实按 E + ctl.interact 被拒、无动作，三段目标快照（opened/looted/broken/cargo/inv/cash）与背包/现金前后完全不变；
 * ③ RN-1127-0296 警站补给点（police_refill，prompt「补充补给」）：GM 仅移除 1 发备弹制造缺口（净零）→ 真实触发 7s 补给动作 →
 *   动作进入并完成、备弹恢复到缺口前且等于当前套装配发上限（expectedLoadout(shift.preset, shift.stage).kit）+ toast「弹药与补给」。
 *
 * 产品源码依据（D:/codes/redname @ e33eb722bb，只读；规则字典 shared/dictionaries/*.json 位于仓库根 shared）：
 * - 权限：core/systems/city/index.ts:708-733 lootBlocked/theftBlocked（police→city_scatter=NOTICE.bagRestricted「个人物品取用受限」、
 *   其余=NOTICE.notForPolice「海湾巡警无法使用」）；studioLootRules.ts:882-891 roleBlockFor 同源；:1736-1737 city_container+police
 *   且蓝图不允许 police→menu 返回 null（入口隐藏）；city/index.ts:1102 非 Studio 普柜对 police 返回 null；
 *   city/index.ts:1515-1525 cargoPickupBlock（loot-blueprints 默认 criminal_only）；city/index.ts:1588-1650 city_display menu
 *   （theftBlocked/Studio roleBlockFor→notForPolice）；core/data/notices.ts:8,50,52,57。
 * - 交互分发：core/world/location.ts interactAs（menu=null→「不可用」；option.blocked→返回文案不 startAction）；controls.ts ctl.interact。
 * - 补给：core/systems/police/index.ts:2585-2635 police_refill（prompt「补充补给」、duration=POLICE_REFILL.sec=7s、begin label「补充中...」
 *   kind=equip、done→refillSupplies→refillAmmo 按 shiftKit kitAmmo 补到配发上限 + toast「弹药与补给已补满/已满」）；
 *   police/loadout.ts:149-166 refillAmmo；core/data/police.ts:42,291-340,476-480 PATROL_STAGES（stage0/1 pistol_ammo_1=60、mp_ammo_1=360）；
 *   police/patrolCars.ts:14-21 refillTrunkBlock（警车后备箱敞开/未上锁时阻断补给）。
 * - GM：tools.ts:580-605 gmSwitchIdentity→police/index.ts:355-376 gmSwitchToPolice/gmLeavePolice；无发枪/给钱/发道具；
 *   仅 removeItemViaGm(pistol_ammo_1,1) 制造缺口（产品补给补回，净零）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：initTestEnv(roam,{force:true,ensureOnFoot:true})（失败→scene skip）→ closeIntro → ensureInput → closePanels →
 *      基线 readCustodyState/readPermState（须 locKind=city、identity=civilian、未铐/未投降/未拘留）→ beginGodGuard（非 HP 校验：
 *      进入巡警/按 E/补给类，无 HP/倒地/死亡断言，finally 按基线恢复）→ 截 00-env.png
 *   S1 RN-1127-0294：runPoliceContainerDenied（findPreparedContainer civilian blocked=你必须先戴面具成为红名劫匪 → 截 01 →
 *      switchPermIdentity(police)（GM setup，等 identity=police & shift.preset=patrol，记录 dutyState）→ 截 02 →
 *      observePoliceHiddenMenu：真实按 E + ctl.interact(use) → 回读容器/box/动作/快照 → 截 03）
 *   S2 RN-1127-0295：runPoliceScatterCargoDisplay（findPreparedFreshTarget 运行时枚举 fresh 候选：city_scatter/city_cargo/city_display；
 *      逐个站位→读 blocked 菜单→截 04/06/08 → 快照→真实按 E + ctl.interact→回读→截 05/07/09）
 *   S3 RN-1127-0296：runPoliceRefillFull（preparePoliceRefillSpot 站定读 prompt「补充补给」→ 截 10 →
 *      refillAtStationAndReadback(makeGap:true)：GM 移除 1 发 pistol_ammo_1 → 真实触发「补充补给」7s 动作 → 轮询动作/备弹/toast → 截 11）
 *   Z 收尾（finally 必跑）：cleanupPerm（关面板/清刷敌/恢复身份基线 civilian）→ restoreGodGuard → 截 12-restored.png → attach/result.json
 *
 * 前置 / skip 条件（全部 data-precondition；行级 skip，未执行行不得记 passed）：
 *   - scene：initTestEnv(roam) 失败或场景异常（locId/locKind/场景初始化）
 *   - input：ensureInput 失败；容器/散件/货物/展柜/补给点站位或菜单未就绪；按 E 输入门禁失败；补给动作未启动
 *   - state：初始身份非普通游客/被铐/已投降/拘留中；锁血守卫未就绪；GM 切巡警失败或无执勤 shift；无 fresh 可达容器/散件/货物/展柜候选（冷却/已消耗/全在锁闭房间）；补给点不可用（无 police_refill/菜单未就绪）
 *
 * 资源预算：GM 身份切换 1~2 次（收尾恢复 civilian）；GM 移除 1 发 pistol_ammo_1 制造补给缺口（产品补给净零）；无发枪/给钱/发道具；
 *   容器/散件/货物/展柜全程被拒未消耗；锁血守卫按基线恢复；预计 90–150s。
 * 证据清单（13 张，与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、01-container-civilian-menu.png、02-container-police-before-e.png、03-container-police-after-e.png、
 *   04-scatter-police-menu.png、05-scatter-after.png、06-cargo-police-menu.png、07-cargo-after.png、
 *   08-display-police-menu.png、09-display-after.png、10-refill-spot-before.png、11-refill-after.png、12-restored.png
 * 断言顺序：S0/S1-S3 步骤落盘 → 已执行行硬断言 A1–A18（按行 status=executed 守卫）→ 若有 skippedRows 统一 test.skip →
 *   A19 skippedRows=[] → A20 badShots=[] → A21 截图清单=13 张。
 * 预期耗时：约 90–150 秒（init 20–40s；容器 ~20s；三目标 ~35s；补给 ~15s；截图/收尾 ~10s；test.setTimeout 420s）。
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
import { readPoliceState } from "../flows/b04-dev-b04-01.mjs";
import { runPoliceContainerDenied, runPoliceScatterCargoDisplay, runPoliceRefillFull } from "../flows/b04-dev-b04-13.mjs";

const CASE_ID = "ROW-228";
const WI = "DEV-B04-13";
const SCENE_ID = "roam";
const ROW_294 = "RN-1127-0294";
const ROW_295 = "RN-1127-0295";
const ROW_296 = "RN-1127-0296";
const ROW_IDS = [ROW_294, ROW_295, ROW_296];
const SHOT_NAMES = [
  "00-env.png", "01-container-civilian-menu.png", "02-container-police-before-e.png", "03-container-police-after-e.png",
  "04-scatter-police-menu.png", "05-scatter-after.png", "06-cargo-police-menu.png", "07-cargo-after.png",
  "08-display-police-menu.png", "09-display-after.png", "10-refill-spot-before.png", "11-refill-after.png", "12-restored.png",
];
const SHOT_PAIRS = {
  scatter: ["04-scatter-police-menu.png", "05-scatter-after.png"],
  cargo: ["06-cargo-police-menu.png", "07-cargo-after.png"],
  display: ["08-display-police-menu.png", "09-display-after.png"],
};
const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: WI, scene: SCENE_ID, rows: {},
  observed: {
    initial: null, guard: null, r294: null, r295: null, r296: null, r296Gap: null, cleanup: null,
  },
  gm: [],
  legacyCsvDiff: [
    "RN-1127-0294 旧 CSV「巡警按 E 出现提示无法使用」：当前源码普通容器（city_container，蓝图不含 police）对巡警交互入口隐藏（studioLootRules.ts:1736-1737 / city/index.ts:1102 menuOf 返回 null，无世界菜单/prompt、无搜刮界面）；真实按 E 无动作且产品命令 ctl.interact 回执「不可用」（location.ts interactAs menu=null）。本 spec 按源码记录「入口隐藏+ack 不可用」并记 legacyCsvDiff，不伪造 toast。",
    "RN-1127-0295 旧 CSV「提示无法使用」：源码巡警对街头散件（city_scatter）的拒绝文案为 NOTICE.bagRestricted「个人物品取用受限」（city/index.ts:714 / studioLootRules.ts:884-886），货物/展柜为 NOTICE.notForPolice「海湾巡警无法使用」；按源码断言并记录。",
  ],
  limitations: [
    "巡警对普通容器/散件/货物/展柜均为只读被拒，无世界资源消耗；三段目标快照仅记录未移动/未破损，未消耗任何容器/Cargo。",
    "警站补给：GM 仅移除 1 发 pistol_ammo_1 制造缺口，产品补给动作按套装配发上限补回（净零）；若账号执勤档 stage≥1 则同时核对 mp_ammo_1 上限。",
    "单账号：巡警由 GM setup 切身份（backend.gm.switchIdentity→gmSwitchToPolice），收尾 cleanupPerm 恢复 civilian（gmLeavePolice→finishShift 归还私人装备/背包）。",
  ],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: ROW_IDS,
      name: "RN-1127-0294~0296｜巡警不打开普通搜刮页 / 巡警拿散件拿货砸展柜被限 / 警站补弹后弹药回满",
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

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-228｜三身份权限与警务补给", () => {
  test("RN-1127-0294~0296｜巡警不打开普通搜刮页 / 巡警拿散件拿货砸展柜被限 / 警站补弹后弹药回满", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { page } = game;
    saveResult(testInfo);

    let godGuard = null;
    let initOk = false;
    let res294 = null;
    let res295 = null;
    let res296 = null;
    let dutyState = null;
    let cleanupObs = null;
    let guardRestore = null;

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
            summary.observed.initial = {
              locId: st0.locId, locKind: st0.locKind, identity: st0.identity,
              cuffed: st0.player.cuffed, surrendered: st0.player.surrendered,
              detention: st0.detention, cash: st0.cash, deposit: st0.deposit,
              invCounts: perm0?.invCounts ?? {}, toasts: perm0?.toasts ?? [],
            };
            addStep(testInfo, "S0 场景就绪", "passed",
              `场景=${st0.locId}/${st0.locKind}；身份=${st0.identity}；被铐=${st0.player.cuffed}；投降=${st0.player.surrendered}；拘留 releaseIn=${st0.detention?.releaseIn ?? 0}；现金=${st0.cash} 存款=${st0.deposit}`);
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
                // ===== S1 RN-1127-0294：巡警普通容器入口隐藏 / 按 E 无搜刮界面 =====
                res294 = await runPoliceContainerDenied(page, {
                  test, testInfo, reason: `${CASE_ID}-0294`,
                  hooks: {
                    onCivilianMenu: async () => {
                      await shot(page, testInfo, "01-container-civilian-menu.png", "普通游客面对普通容器：菜单「搜索」blocked=你必须先戴面具成为红名劫匪");
                    },
                    onPoliceReady: async () => {
                      dutyState = await readPoliceState(page).catch(() => null);
                      await shot(page, testInfo, "02-container-police-before-e.png", "执勤巡警面对同一普通容器：交互入口隐藏（无世界菜单/prompt）");
                    },
                    onAfter: async () => {
                      await shot(page, testInfo, "03-container-police-after-e.png", "巡警真实按 E + ctl.interact 后：无动作、无搜刮界面、容器未打开");
                    },
                  },
                }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 160) }));
                summary.observed.r294 = {
                  ok: res294?.ok === true, stage: res294?.stage ?? null, reason: res294?.reason ?? null,
                  targetId: res294?.target?.id ?? null, blockedCivilian: res294?.blockedCivilian ?? null,
                  switchPolice: res294?.switchPolice ?? null,
                  police: res294?.police
                    ? {
                      initialState: res294.police.initialState ?? null,
                      press: res294.police.obs?.press ?? null, cmd: res294.police.obs?.cmd ?? null,
                      opened: res294.police.obs?.opened === true, after: res294.police.obs?.after ?? null,
                    }
                    : null,
                  tried: res294?.tried ?? [],
                };
                if (res294?.ok) {
                  summary.rows[ROW_294] = { status: "executed", ok: true, targetId: res294.target?.id ?? null, blockedCivilian: res294.blockedCivilian, ack: res294.police?.obs?.rejectText ?? null };
                  addStep(testInfo, `${ROW_294} 巡警普通容器入口隐藏`, "passed",
                    `容器=${res294.target?.id}（${res294.target?.label ?? "无标签"}）；游客菜单 blocked=${res294.blockedCivilian}；巡警菜单模型=null 按E动作=${res294.police?.obs?.press?.actionSeen ? JSON.stringify(res294.police.obs.press.action) : "无"} 容器打开=${res294.police?.obs?.opened ? "是" : "否"}；ctl.interact 拒绝回执=${res294.police?.obs?.rejectText || "无"}（旧 CSV「无法使用提示」按源码入口隐藏记 legacyCsvDiff）`);
                } else if (["state", "input", "identity"].includes(res294?.stage)) {
                  markSkipped(testInfo, ROW_294, res294.stage === "input" ? "input" : "state", res294.reason ?? "precondition");
                } else {
                  summary.rows[ROW_294] = { status: "executed", ok: false, stage: res294?.stage ?? null, reason: res294?.reason ?? null };
                  addStep(testInfo, `${ROW_294} 巡警普通容器入口隐藏`, "failed", `期望入口隐藏+按 E 无动作+ack 不可用；实际 ${JSON.stringify(summary.observed.r294).slice(0, 500)}`);
                }

                // ===== S2 RN-1127-0295：散件/货物/展柜被限 =====
                let policeNow = await readPoliceState(page).catch(() => null);
                if (!(policeNow?.ok && policeNow.identity === "police" && policeNow.police?.shift)) {
                  const sw = await switchPermIdentity(page, "police", { timeoutMs: 12_000 });
                  summary.gm.push({ action: "switchIdentity(police,prep-295)", ok: sw.ok, reason: sw.reason ?? null });
                  await page.waitForTimeout(260).catch(() => undefined);
                  policeNow = await readPoliceState(page).catch(() => null);
                  if (policeNow?.ok && policeNow.identity === "police" && policeNow.police?.shift && !dutyState) dutyState = policeNow;
                }
                if (!(policeNow?.ok && policeNow.identity === "police" && policeNow.police?.shift)) {
                  markSkipped(testInfo, ROW_295, "state", `执勤巡警前置不可用（identity=${policeNow?.identity ?? "?"} shift=${Boolean(policeNow?.police?.shift)}）`);
                  markSkipped(testInfo, ROW_296, "state", "执勤巡警前置不可用（未进入 S3）");
                } else {
                  if (!dutyState) dutyState = policeNow;
                  res295 = await runPoliceScatterCargoDisplay(page, {
                    test, testInfo, reason: `${CASE_ID}-0295`,
                    hooks: {
                      onMenu: async ({ key }) => {
                        const pair = SHOT_PAIRS[key];
                        if (pair) await shot(page, testInfo, pair[0], `${key} 巡警菜单：blocked 文案（散件=个人物品取用受限 / 货物、展柜=海湾巡警无法使用）`);
                      },
                      onAfter: async ({ key }) => {
                        const pair = SHOT_PAIRS[key];
                        if (pair) await shot(page, testInfo, pair[1], `${key} 巡警真实按 E 后被拒：无动作、未移动、未破损`);
                      },
                    },
                  }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 160), results: {} }));
                  summary.observed.r295 = res295;
                  const rres = res295?.results ?? {};
                  if (res295?.ok) {
                    summary.rows[ROW_295] = { status: "executed", ok: true, scatter: rres.scatter?.blocked ?? null, cargo: rres.cargo?.blocked ?? null, display: rres.display?.blocked ?? null };
                    addStep(testInfo, `${ROW_295} 巡警散件/货物/展柜被限`, "passed",
                      `散件 blocked=${rres.scatter?.blocked} 按E动作=${rres.scatter?.press?.actionSeen ? "有" : "无"} 快照不变=${rres.scatter?.unchanged?.ok === true}；货物 blocked=${rres.cargo?.blocked} 按E动作=${rres.cargo?.press?.actionSeen ? "有" : "无"} 快照不变=${rres.cargo?.unchanged?.ok === true}；展柜 blocked=${rres.display?.blocked} 按E动作=${rres.display?.press?.actionSeen ? "有" : "无"} broken=${rres.display?.afterSnap?.data?.broken === true ? "是" : "否"}`);
                  } else {
                    const anyProductFail = Object.values(rres).some((r) => r?.stage === "result");
                    if (!anyProductFail && ["state", "input"].includes(res295?.stage)) {
                      markSkipped(testInfo, ROW_295, res295.stage === "input" ? "input" : "state", res295.reason ?? "precondition");
                    } else {
                      summary.rows[ROW_295] = { status: "executed", ok: false };
                      addStep(testInfo, `${ROW_295} 巡警散件/货物/展柜被限`, "failed", `期望三段 blocked 命中且无动作/快照不变；实际 ${String(res295?.reason ?? "").slice(0, 420)}`);
                    }
                  }

                  // ===== S3 RN-1127-0296：警站补弹回满 =====
                  let police3 = await readPoliceState(page).catch(() => null);
                  if (!(police3?.ok && police3.identity === "police" && police3.police?.shift)) {
                    const sw = await switchPermIdentity(page, "police", { timeoutMs: 12_000 });
                    summary.gm.push({ action: "switchIdentity(police,prep-296)", ok: sw.ok, reason: sw.reason ?? null });
                    await page.waitForTimeout(260).catch(() => undefined);
                    police3 = await readPoliceState(page).catch(() => null);
                  }
                  if (!(police3?.ok && police3.identity === "police" && police3.police?.shift)) {
                    markSkipped(testInfo, ROW_296, "state", `执勤巡警前置不可用（identity=${police3?.identity ?? "?"} shift=${Boolean(police3?.police?.shift)}）`);
                  } else {
                    if (!dutyState) dutyState = police3;
                    res296 = await runPoliceRefillFull(page, {
                      testInfo, reason: `${CASE_ID}-0296`,
                      hooks: {
                        onSpotReady: async () => {
                          await shot(page, testInfo, "10-refill-spot-before.png", "警站补给点：交互提示「补充补给」（GM 已移除 1 发备弹制造缺口前）");
                        },
                        onGap: async ({ gap }) => { summary.observed.r296Gap = gap ?? null; },
                        onRefilled: async () => {
                          await shot(page, testInfo, "11-refill-after.png", "补充补给 7s 动作完成：备弹回满到套装配发上限 + 补满 toast");
                        },
                      },
                    }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 160) }));
                    summary.observed.r296 = res296;
                    if (res296?.ok) {
                      summary.rows[ROW_296] = { status: "executed", ok: true, ammoBefore: res296.ammoBefore, ammoAfter: res296.ammoAfter, expectedAmmo: res296.expectedAmmo, toast: res296.toast ?? null };
                      addStep(testInfo, `${ROW_296} 警站补弹回满`, "passed",
                        `prompt=${res296.promptText}；GM 缺口=${res296.gap?.before}→${res296.gap?.after}（gapOk=${res296.gapOk}）；动作进入/完成=${res296.actionSeen}/${res296.actionGone}；备弹=${res296.ammoBefore}→缺口后补满=${res296.ammoAfter}（套装配发上限=${res296.expectedAmmo}，mp=${res296.mpAfter ?? "无"}/${res296.expectedMpAmmo}）；toast=${res296.toast ?? (res296.freshToasts ?? []).join("｜")}`);
                    } else if (res296?.stage === "stand" || ["state", "input", "identity"].includes(res296?.stage)) {
                      const kind = res296.stage === "stand" ? (/no-police-refill/.test(String(res296.reason ?? "")) ? "state" : "input") : (res296.stage === "input" ? "input" : "state");
                      markSkipped(testInfo, ROW_296, kind, res296.reason ?? "refill-precondition");
                    } else {
                      summary.rows[ROW_296] = { status: "executed", ok: false };
                      addStep(testInfo, `${ROW_296} 警站补弹回满`, "failed", `期望动作完成+备弹回满套装配发上限+补满 toast；实际 ${String(res296?.reason ?? "").slice(0, 420)}`);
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
        summary.observed.cleanup = { ...cleanupObs, guardRestore };
        addStep(testInfo, "Z 收尾清理", cleanupObs?.identity?.identity === "civilian" ? "passed" : "failed",
          `关面板=${cleanupObs?.panels?.ok ? "完成" : "异常"}；清刷敌=${cleanupObs?.bots?.ok === true ? "完成" : "异常"}；身份恢复=${cleanupObs?.identity?.identity ?? "未知"}（基线 civilian）；锁血恢复=${guardRestore ? (guardRestore.ok ? `基线=${guardRestore.before}→${guardRestore.after}` : `异常(${guardRestore.reason ?? "unknown"})`) : "无需"}`);
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
        summary.observed.cleanup = { error: String(err?.message ?? err).slice(0, 160) };
      }
      if (!page.isClosed()) await shot(page, testInfo, "12-restored.png", "收尾：恢复普通游客/锁血基线后").catch(() => undefined);
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // ===== 已执行行硬断言 =====
    if (summary.rows[ROW_294]?.status === "executed") {
      const p294 = res294?.police ?? {};
      const obs294 = p294.obs ?? {};
      expect(Boolean(dutyState?.ok && dutyState?.identity === "police" && dutyState?.police?.shift?.preset === "patrol"), `切巡警后应为执勤巡警且 shift.preset=patrol（duty=${JSON.stringify({ ok: dutyState?.ok, identity: dutyState?.identity, preset: dutyState?.police?.shift?.preset ?? null })}）`).toBe(true); // A1
      expect(String(res294?.blockedCivilian ?? ""), "巡警前置的游客菜单 blocked 应含「你必须先戴面具成为红名劫匪」").toMatch(/成为红名劫匪/); // A2
      expect(Boolean(p294.initialState?.menuModel == null && p294.initialState?.option == null && res294?.menuWait?.ok === true), `巡警对普通容器交互入口应隐藏（menuModel=null、无 option；menuWait=${JSON.stringify(res294?.menuWait ?? null)}）`).toBe(true); // A3
      expect(Boolean(obs294.press?.actionSeen !== true && obs294.press?.action == null && obs294.press?.boxOpened !== true && obs294.opened === false && p294.after?.boxOpen !== true), `巡警按 E 后应无动作、无搜刮界面/box、容器未打开（press=${JSON.stringify(obs294.press ?? null)} opened=${obs294.opened}）`).toBe(true); // A4
      expect(String(obs294.rejectText ?? ""), "巡警对普通容器产品命令 ctl.interact 拒绝回执（同步 ack 或异步 toast）应含「不可用」或「海湾巡警无法使用」").toMatch(/不可用|海湾巡警无法使用/); // A5
      expect(Boolean(res294?.unchanged?.ok === true && res294?.ok === true), `巡警操作前后容器快照应完全一致（未打开/未搜刮/未移动；diffs=${JSON.stringify(res294?.unchanged?.diffs ?? {})}）`).toBe(true); // A6
    }
    if (summary.rows[ROW_295]?.status === "executed") {
      const rr = res295?.results ?? {};
      const sc = rr.scatter ?? {};
      const cg = rr.cargo ?? {};
      const dp = rr.display ?? {};
      expect(String(sc.blocked ?? ""), "巡警对街头散件(city_scatter)菜单 blocked 应为「个人物品取用受限」（NOTICE.bagRestricted）").toMatch(/个人物品取用受限/); // A7
      expect(Boolean(sc.ok === true && sc.press?.actionSeen !== true && sc.unchanged?.ok === true && sc.invUnchanged === true), `散件按 E 后应无动作、未移动/未消耗、背包不变（sc=${JSON.stringify({ ok: sc.ok, press: sc.press?.actionSeen, unchanged: sc.unchanged?.ok, inv: sc.invUnchanged }).slice(0, 300)}）`).toBe(true); // A8
      expect(String(cg.blocked ?? ""), "巡警对货物(city_cargo)菜单 blocked 应为「海湾巡警无法使用」（NOTICE.notForPolice）").toMatch(/海湾巡警无法使用/); // A9
      expect(Boolean(cg.ok === true && cg.press?.actionSeen !== true && cg.unchanged?.ok === true && cg.cargoUnchanged === true), `货物按 E 后应无动作、货物未移动、玩家 cargo 不变（cg=${JSON.stringify({ ok: cg.ok, press: cg.press?.actionSeen, unchanged: cg.unchanged?.ok, cargo: cg.cargoUnchanged }).slice(0, 300)}）`).toBe(true); // A10
      expect(String(dp.blocked ?? ""), "巡警对展柜(city_display)菜单 blocked 应为「海湾巡警无法使用」（NOTICE.notForPolice）").toMatch(/海湾巡警无法使用/); // A11
      expect(Boolean(dp.ok === true && dp.press?.actionSeen !== true && dp.unchanged?.ok === true && dp.beforeSnap?.data?.broken !== true && dp.afterSnap?.data?.broken !== true), `展柜按 E 后应无动作、未砸柜、broken 前后均为 false（dp=${JSON.stringify({ ok: dp.ok, press: dp.press?.actionSeen, beforeBroken: dp.beforeSnap?.data?.broken, afterBroken: dp.afterSnap?.data?.broken }).slice(0, 300)}）`).toBe(true); // A12
      expect(Boolean(sc.ok === true && cg.ok === true && dp.ok === true && sc.invUnchanged === true && cg.invUnchanged === true && dp.invUnchanged === true && sc.cargoUnchanged === true && cg.cargoUnchanged === true && dp.cargoUnchanged === true), "散件/货物/展柜三段操作前后背包计数与 cargo 均应保持不变").toBe(true); // A13
    }
    if (summary.rows[ROW_296]?.status === "executed") {
      expect(String(res296?.promptText ?? ""), "警站补给点交互提示应含「补充补给」").toMatch(/补充补给/); // A14
      expect(Boolean(res296?.actionSeen === true && res296?.actionGone === true), `补充补给动作应进入并完成（actionSeen=${res296?.actionSeen} actionGone=${res296?.actionGone} info=${JSON.stringify(res296?.actionInfo ?? null).slice(0, 160)}）`).toBe(true); // A15
      expect(Boolean(res296?.gapOk === true && res296?.restored === true), `GM 移除 1 发备弹缺口应成功且补满后恢复（gap=${JSON.stringify(res296?.gap ?? null)} gapOk=${res296?.gapOk} restored=${res296?.restored}）`).toBe(true); // A16
      expect(Boolean(res296?.capOk === true && res296?.mpCapOk === true && res296?.ammoAfter === res296?.expectedAmmo), `补弹后备弹应等于当前套装配发上限（ammoAfter=${res296?.ammoAfter} expectedAmmo=${res296?.expectedAmmo} mp=${res296?.mpAfter}/${res296?.expectedMpAmmo} preset=${res296?.expected?.preset}）`).toBe(true); // A17
      expect(String(`${res296?.toast ?? ""} ${(res296?.freshToasts ?? []).join(" ")}`), "补充补给完成应出现「弹药与补给」补满 toast").toMatch(/弹药与补给/); // A18
    }

    if (skippedRows.length) {
      void (`data-precondition: 存在未执行行（${skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }

    expect(skippedRows, "全部业务行应已执行（skippedRows=[]）").toEqual([]); // A19
    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图=${shots.length} 张，异常/过小=${badShots.length} 张；GM 动作=${summary.gm.length} 条`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A20
    expect(shots.map((s) => s.name).sort(), "证据截图清单应与约定一致（13 张）").toEqual([...SHOT_NAMES].sort()); // A21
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
