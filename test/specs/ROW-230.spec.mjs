/**
 * ROW-230 RN-1127-0300~0302｜持钥匙开锁不被误判为破门 / 游客M只看到公众标记 / 巡警M看到警务标记
 * 一句话目的：在迈阿密海滨特区（roam，locKind=city）以单账号产品流程验证：
 * ① RN-1127-0300 运行时选可达 Key 门（RoomKey/VipKey）并 GM setup 补对应钥匙（按 civilian 基线收尾回收）：
 *   ・执勤巡警（GM 切 police）持钥匙面对对应门：菜单仍完整列出「开锁」选项（id=key）但 blocked=NOTICE.notForPolice「海湾巡警无法使用」
 *     （源码 sec_door_room_key allowedFactions=["criminal"]，drops.ts:637-700 roleBlock=securityFactionBlockNotice；begin 在 roleBlock 处提前返回），
 *     真实按 E 与 ctl.interact(key) 均被拒（联机拒绝经 host.ts:3949-3960 ev/toast 下发，commands.ts:80-90 同步返回仅本地预判）、无动作、门 unlocked/open/stuckOpen 不变、钥匙未扣、无 doorOpened/noise 增量；
 *   ・旧 CSV「菜单显示开锁可用 / 门界面完整展开」与当前源码权限冲突→legacyCsvDiff（以源码为准：巡警 blocked 不可用）；
 *   ・切回普通游客→产品 T 戴面具成红名（identity=criminal & masked=true）持同钥匙面对同一门：key 选项 blocked=null →
 *     安装 door observer（先于任何站位/交互）→ 真实按 E → action kind=unlock、method=key（VipKey 卡门为 card，非 breach/force/silent）→
 *     门 unlocked&open、钥匙 -1、无 crash 噪声（key 门仅 step 噪声，非破门）；
 * ② RN-1127-0301 普通游客按 M 打开本地地图（真实按运行期 menu.map 键，失败 panel API 兜底记 via）：地图打开、player:me 存在、
 *   总标记>0、无警务专属标记（alarm/backup/police-car/radar；若携带警用电台则 radar 属源码允许并记录 hasRadio）；
 * ③ RN-1127-0302 执勤巡警按 M：地图打开、出现警务专属标记（至少配发巡逻车 act:police-car:*；记录 radar/alarm/backup/heist/
 *   timedEvents/focus 明细），关闭地图。
 *
 * 产品源码依据（D:/codes/redname @ e33eb722bb，只读；规则字典 shared/dictionaries/*.json 位于仓库根 shared）：
 * - 门：core/systems/drops.ts:626-810 door.menu（hasKey→{id:"key",text:"开锁",blocked:roleBlock}；ordinary→force/silent+lockpick）；
 *   core/data/security.ts:315-368 doorBlueprintKeyFor/securityFactionBlockNotice；security-blueprints.json
 *   sec_door_room_key allowedFactions=["criminal"]、breakable_door defaults ["criminal"]、sec_door_police_holding []；
 *   begin/done：key→begin{label:"操作中",kind:"unlock",method:key|card}→done 扣 1 把 key + openDoor(door,"key",bool)（key 门 rule.noiseRadiusM=8
 *   → noise kind="step"，非 force 的 "crash"）；roleBlock 命中时不进入动作/不扣钥匙/不 noise/不 openDoor。
 * - 地图：ui/panels/map.ts:245-300,560-800,1940-1972（localActivityPins 过滤 heist/bank 到建筑层；rolePins→act:<pin.id>；
 *   policeRadarContacts/policeVehicleContacts 按身份/电台可见）；ui-shared/mapIdentity.ts:97-103,144-170；core/systems/city/pins.ts:22-86,123-140,286-324
 *   （ROLE_PIN_VIEWERS alarm/backup 仅 police；heist police+criminal；bank/mostWanted 三身份；policeVehicleVisible:police 全见警车）；
 *   ui-components/web/navigation/city-map-view/markers.ts:48-85,144-170（.rn-pc-cm-marker[data-marker-id] + is-radar-cop/is-radar-crim/is-police-car/is-keylock/is-timed-event/is-focus-objective）；
 *   render/input.ts:950-1005（运行期 menu.map 切换 map 面板）。
 * - 戴面具：core/systems/player.ts:844-915 becomeCriminal/putOnMask（产品 T 真实戴面具 3s 动作→identity=criminal & masked=true，
 *   location.ts:4011 ch.masked=p.identity==="criminal"）；失败回退 GM switchIdentity（记录 method）。
 * - GM：tools.ts:580-605 gmSwitchIdentity（police→gmSwitchToPolice 配发巡逻车、criminal/civilian）；gm.mjs gmEnsureItemCount/gmCleanupItemToBaseline。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置：initTestEnv(roam,{force:true,ensureOnFoot:true})（失败→scene skip）→ closeIntro → ensureInput → closePanels →
 *      基线（须 locKind=city、identity=civilian、未铐/未投降/未拘留）→ beginGodGuard（非 HP 校验：红名戴面具/巡警切身份/地图只读，
 *      无 HP/受击/倒地/死亡断言；finally 恢复）→ 截 00-env.png
 *   S1 RN-1127-0300：runKeyDoorPoliceVsCriminal（door observer 开始即安装 → pickDoor(lockIsKey,mustLocked) 选可达 Key 门 →
 *      civilian 菜单（key blocked=成为红名劫匪）截 01 → GM 给 key（记录基线）→ switchPermIdentity(police)（若执勤包无 key 则 GM 补 1 把并记录）→
 *      读门菜单/按 E/ctl.interact(key)/回读门与钥匙 → 截 02/03 → switchPermIdentity(civilian) → ensureCriminal（产品 T）→
 *      读菜单（key 可用）截 04 → 真实按 E 抓 unlock 动作 → 等门 unlocked&open/钥匙-1 → 截 05）
 *   S2 RN-1127-0301：确保 civilian（GM 切回）→ openMapForMarkers（真实 M 键；记录 via）→ 截 06 → 校验无警务专属标记 →
 *      closeMapByInput（真实 M/Esc，失败 panel API 兜底记 via）
 *   S3 RN-1127-0302：switchPermIdentity(police)（GM setup，配发巡逻车）→ openMapForMarkers → 截 07 → 校验警务专属标记（policeOnlyAll≥1）→
 *      closeMapByInput
 *   Z 收尾（finally 必跑）：closeMapByInput → cleanupPerm（关面板/清刷敌/恢复身份基线 civilian）→ restoreGodGuard →
 *      GM 钥匙回收回 civilian 基线（gmCleanupItemsToBaseline）→ 截 08-restored.png → attach/result.json
 *
 * 前置 / skip 条件（全部 data-precondition；行级 skip，未执行行不得记 passed）：
 *   - scene：initTestEnv(roam) 失败或场景异常（locId/locKind/场景初始化）
 *   - input：ensureInput 失败；Key 门站位/菜单未就绪；按 E 输入门禁失败；真实按 M/Esc 开关地图失败（panel API 兜底失败）；门开锁读条未在超时内完成
 *   - state：初始身份非普通游客/被铐/已投降/拘留中；锁血守卫未就绪；GM 切巡警/红名戴面具失败；无锁定可达 Key 门（已全开/不可达/无对应钥匙 ID）；钥匙无法 setup；地图为空图（标记数 0）
 *
 * 资源预算：GM 身份切换 2~3 次（police/civilian/police）；GM 补钥匙（civilian 基线 + 必要时执勤包 1 把，收尾按 civilian 基线回收；
 *   红名开锁消耗 1 把为本用例被测产品行为，门解锁留开为一次性世界变更 limitation）；god guard 按基线恢复；地图只读；
 *   预计 120–200s。
 * 证据清单（9 张，与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、01-keydoor-civilian-menu.png、02-keydoor-police-menu.png、03-keydoor-police-after-e.png、
 *   04-keydoor-criminal-menu.png、05-keydoor-opened.png、06-civilian-map.png、07-police-map.png、08-restored.png
 * 断言顺序：S0/S1-S3 步骤落盘 → 已执行行硬断言 A1–A17（按行 status=executed 守卫）→ 若有 skippedRows 统一 test.skip →
 *   A18 三行状态 executed → A19 skippedRows=[] → A20 收尾身份/锁血恢复 → A21 badShots=[] → A22 截图清单=9 张。
 * 预期耗时：约 120–200 秒（init 20–40s；钥匙门 ~60s；两次地图 ~20s；截图/收尾 ~10s；test.setTimeout 600s）。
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
import { readPermState, switchPermIdentity, cleanupPerm } from "../flows/b04-dev-b04-10.mjs";
import { readCustodyState } from "../flows/b04-dev-b04-06.mjs";
import { readPoliceState, cleanupGmItemsToBaseline } from "../flows/b04-dev-b04-01.mjs";
import { runKeyDoorPoliceVsCriminal, openMapForMarkers, closeMapByInput } from "../flows/b04-dev-b04-15.mjs";

const CASE_ID = "ROW-230";
const WI = "DEV-B04-15";
const SCENE_ID = "roam";
const ROW_300 = "RN-1127-0300";
const ROW_301 = "RN-1127-0301";
const ROW_302 = "RN-1127-0302";
const ROW_IDS = [ROW_300, ROW_301, ROW_302];
const SHOT_NAMES = [
  "00-env.png", "01-keydoor-civilian-menu.png", "02-keydoor-police-menu.png", "03-keydoor-police-after-e.png",
  "04-keydoor-criminal-menu.png", "05-keydoor-opened.png", "06-civilian-map.png", "07-police-map.png", "08-restored.png",
];
const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: WI, scene: SCENE_ID, rows: {},
  observed: {
    initial: null, guard: null, r300: null, r301: null, r302: null, cleanup: null, keyBaselines: {},
  },
  gm: [],
  legacyCsvDiff: [
    "RN-1127-0300 旧 CSV「菜单显示开锁可用 / 选择后门界面完整展开 / 未被判定为强行破门」：当前源码 sec_door_room_key interact.allowedFactions=[\"criminal\"]（security-blueprints.json:1183-1206），执勤巡警（police）持对应钥匙时菜单仍完整列出「开锁」选项但 blocked=NOTICE.notForPolice「海湾巡警无法使用」（drops.ts:637-700 roleBlock；begin 在 roleBlock 处提前返回，不动作/不扣钥匙/不破门）；按源码以「巡警 blocked 被拒 + 红名同门 method=key 正向无破门」闭环，并记 legacyCsvDiff，不伪造巡警开锁成功。",
  ],
  limitations: [
    "钥匙门为一次性世界资源：红名按源码真实用钥匙开锁后门保持 unlocked&open（3s 读条 + 消耗 1 把 key + openDoor），记录不可逆 limitation，不重置世界门。",
    "GM 钥匙仅用于「持对应钥匙面对对应门」准入前置：civilian ownInv 按基线补（基线 0 时补 1 把，红名开锁消耗后回到基线；基线≥1 时用原有钥匙并在收尾补回基线）；执勤巡警背包若未持钥匙则 GM 补 1 把（下班 finishShift 随配发回收，不残留到私人背包）。",
    "Key 门候选优先 RoomKey*（method=key）；若仅选到 VipKey* 卡门则源码 method=card，按 expectedMethod 断言并记录。",
    "门观察者（installDoorObserver）在站位/切身份/交互前安装；联机客户端 bus doorOpened/noise 记录仅作 info 证据，硬判据以 action.kind/method + 门状态 + 钥匙计数为准。",
    "地图标记集合受当前场景事件/警车/警员数量影响：游客断言锁定「无警务专属越权标记」，巡警断言「至少 1 个警务专属标记（配发巡逻车/警员雷达等，源码 policeVehicleVisible 对 police 全见）」并记录明细；若账号意外携带警用电台则按源码允许 radar 并记 hasRadio。",
  ],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: ROW_IDS,
      name: "RN-1127-0300~0302｜持钥匙开锁不被误判为破门 / 游客M只看到公众标记 / 巡警M看到警务标记",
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

test.describe("ROW-230｜钥匙门巡警/红名与本地地图身份标记", () => {
  test("RN-1127-0300~0302｜持钥匙开锁不被误判为破门 / 游客M只看到公众标记 / 巡警M看到警务标记", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);

    let godGuard = null;
    let initOk = false;
    let res300 = null;
    let civMap = null;
    let polMap = null;
    let dutyState = null;
    let cleanupObs = null;
    let guardRestore = null;
    let keyCleanup = null;
    const keyBaselines = {};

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
              detention: st0.detention, cash: st0.cash, invCounts: perm0?.invCounts ?? {},
            };
            addStep(testInfo, "S0 场景就绪", "passed",
              `场景=${st0.locId}/${st0.locKind}；身份=${st0.identity}；被铐=${st0.player.cuffed}；投降=${st0.player.surrendered}；拘留 releaseIn=${st0.detention?.releaseIn ?? 0}`);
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
                // ===== S1 RN-1127-0300：钥匙门 巡警 blocked vs 红名 method=key =====
                res300 = await runKeyDoorPoliceVsCriminal(page, {
                  test, testInfo, reason: `${CASE_ID}-0300`,
                  hooks: {
                    onCivilianMenu: async () => { await shot(page, testInfo, "01-keydoor-civilian-menu.png", "普通游客持钥匙面对 Key 门：菜单「开锁」blocked=你必须先戴面具成为红名劫匪"); },
                    onPoliceMenu: async () => { dutyState = await readPoliceState(page).catch(() => null); await shot(page, testInfo, "02-keydoor-police-menu.png", "执勤巡警持钥匙面对 Key 门：菜单完整列出「开锁」但 blocked=海湾巡警无法使用"); },
                    onPoliceAfter: async () => { await shot(page, testInfo, "03-keydoor-police-after-e.png", "巡警真实按 E + ctl.interact(key) 后：无动作、门保持上锁、钥匙未扣"); },
                    onCriminalMenu: async () => { await shot(page, testInfo, "04-keydoor-criminal-menu.png", "红名劫匪（产品 T 戴面具）持同钥匙面对同一门：菜单「开锁」可用"); },
                    onCriminalAfter: async () => { await shot(page, testInfo, "05-keydoor-opened.png", "红名真实按 E 后：action kind=unlock/method=key、门解锁打开、钥匙 -1、非破门"); },
                  },
                }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 180) }));
                summary.observed.r300 = {
                  ok: res300?.ok === true, stage: res300?.stage ?? null, reason: res300?.reason ?? null,
                  door: res300?.door ?? null, keyId: res300?.keyId ?? null, keyBaseline: res300?.keyBaseline ?? null,
                  expectedMethod: res300?.expectedMethod ?? null,
                  policePart: res300?.policePart ?? null, criminalPart: res300?.criminalPart ?? null,
                  keySetup: res300?.keySetup ?? null, tried: res300?.tried ?? [],
                };
                if (res300?.keyId && Number.isFinite(Number(res300?.keyBaseline))) keyBaselines[res300.keyId] = Number(res300.keyBaseline);
                summary.observed.keyBaselines = { ...keyBaselines };
                if (res300?.ok) {
                  summary.rows[ROW_300] = { status: "executed", ok: true, door: res300.door?.id ?? null, lock: res300.door?.lock ?? null, keyId: res300.keyId, method: res300.criminalPart?.press?.action?.method ?? null };
                  addStep(testInfo, `${ROW_300} 钥匙门巡警被拒与红名 method=key`, "passed",
                    `门=${res300.door?.id}(${res300.door?.lock}) 钥匙=${res300.keyId}(基线=${res300.keyBaseline})；巡警：开锁 blocked=${res300.policePart?.keyBlocked} 按E动作=${res300.policePart?.press?.actionSeen ? "有" : "无"} ack=${res300.policePart?.cmd?.ackText || "无"} 门=${res300.policePart?.doorBefore?.unlocked}→${res300.policePart?.doorAfter?.unlocked} 钥匙=${res300.policePart?.keyBefore}→${res300.policePart?.keyAfter} 事件增=${JSON.stringify(res300.policePart?.events ?? null)}；红名(${res300.criminalIdentity?.method})：开锁 blocked=${res300.criminalPart?.menu?.keyOption?.blocked ?? "无"} 动作=${JSON.stringify(res300.criminalPart?.press?.action ?? null)} 门=${res300.criminalPart?.doorFinal?.unlocked}/${res300.criminalPart?.doorFinal?.open} 钥匙=${res300.criminalPart?.keyBeforeUnlock}→${res300.criminalPart?.keyAfterUnlock} 事件=${JSON.stringify(res300.criminalPart?.events ?? null)}`);
                } else if (["state", "input", "identity"].includes(res300?.stage)) {
                  markSkipped(testInfo, ROW_300, res300.stage === "input" ? "input" : "state", res300.reason ?? "precondition");
                } else {
                  summary.rows[ROW_300] = { status: "executed", ok: false };
                  addStep(testInfo, `${ROW_300} 钥匙门巡警被拒与红名 method=key`, "failed", `期望巡警 blocked 被拒 + 红名 unlock/key 开门；实际 ${String(res300?.reason ?? "").slice(0, 420)}`);
                }

                // ===== S2 RN-1127-0301：游客 M 仅见公众标记 =====
                let cur = await readPermState(page, null);
                if (cur?.identity !== "civilian") {
                  const swCiv = await switchPermIdentity(page, "civilian", { timeoutMs: 10_000 });
                  summary.gm.push({ action: "switchIdentity(civilian,prep-301)", ok: swCiv.ok, reason: swCiv.reason ?? null });
                  await page.waitForTimeout(240).catch(() => undefined);
                  cur = await readPermState(page, null);
                }
                if (cur?.identity !== "civilian") {
                  markSkipped(testInfo, ROW_301, "state", `普通游客前置不可用（identity=${cur?.identity ?? "?"}）`);
                } else {
                  const open = await openMapForMarkers(page, {
                    testInfo, reason: `${CASE_ID}-0301`,
                    hooks: { onOpen: async () => { await shot(page, testInfo, "06-civilian-map.png", "普通游客按 M 打开本地地图：只显示公众/自身标记，无警务专属标记"); } },
                  }).catch((e) => ({ ok: false, stage: "input", reason: String(e?.message ?? e).slice(0, 160), detail: null, classification: null }));
                  let close = null;
                  if (open?.ok && Number(open?.detail?.total ?? 0) > 0) close = await closeMapByInput(page, { testInfo, test, reason: `${CASE_ID}-0301-close` }).catch((e) => ({ ok: false, via: `error:${String(e?.message ?? e).slice(0, 80)}` }));
                  civMap = { open, close };
                  summary.observed.r301 = {
                    ok: open?.ok === true, via: open?.via ?? null, keyErr: open?.keyErr ?? null, identity: open?.identity ?? null,
                    hasRadio: open?.hasRadio === true, radioInv: open?.radioInv ?? null,
                    total: open?.detail?.total ?? 0, visibleCount: open?.detail?.visibleCount ?? 0,
                    playerMarker: open?.detail?.playerMarker === true,
                    classification: open?.classification ?? null, close,
                  };
                  if (!open?.ok) {
                    markSkipped(testInfo, ROW_301, open?.stage === "input" ? "input" : "state", open?.reason ?? "map-open-failed");
                  } else if (!(Number(open?.detail?.total ?? 0) > 0)) {
                    markSkipped(testInfo, ROW_301, "state", "游客本地地图标记总数为 0（空图）");
                  } else if (!close?.ok) {
                    markSkipped(testInfo, ROW_301, "input", `本地地图关闭失败（via=${close?.via ?? "unknown"}）`);
                  } else {
                    const strict = open.classification?.policeExclusiveStrict ?? [];
                    summary.rows[ROW_301] = { status: "executed", ok: strict.length === 0, via: open.via ?? null, total: open.detail.total, strictIds: strict.map((m) => m.id), hasRadio: open.hasRadio === true };
                    addStep(testInfo, `${ROW_301} 游客 M 仅公众标记`, strict.length === 0 ? "passed" : "failed",
                      `打开方式=${open.via ?? "?"}（keyErr=${open.keyErr ?? "无"}）；hasRadio=${open.hasRadio}；标记总数=${open.detail.total}（可见=${open.detail.visibleCount}，player:me=${open.detail.playerMarker}）；警务专属严格项=${JSON.stringify(strict.map((m) => m.id))}；keylock=${(open.classification?.keylocks ?? []).length} timed=${(open.classification?.timedEvents ?? []).length} focus=${(open.classification?.focus ?? []).length}；关闭=${close.via}`);
                  }
                }

                // ===== S3 RN-1127-0302：巡警 M 看到警务标记 =====
                let pol = await readPoliceState(page).catch(() => null);
                if (!(pol?.ok && pol.identity === "police" && pol.police?.shift)) {
                  const swPol = await switchPermIdentity(page, "police", { timeoutMs: 12_000 });
                  summary.gm.push({ action: "switchIdentity(police,302)", ok: swPol.ok, reason: swPol.reason ?? null });
                  await page.waitForTimeout(280).catch(() => undefined);
                  pol = await readPoliceState(page).catch(() => null);
                }
                if (!(pol?.ok && pol.identity === "police" && pol.police?.shift)) {
                  markSkipped(testInfo, ROW_302, "state", `执勤巡警前置不可用（identity=${pol?.identity ?? "?"} shift=${Boolean(pol?.police?.shift)}）`);
                } else {
                  const openP = await openMapForMarkers(page, {
                    testInfo, reason: `${CASE_ID}-0302`,
                    hooks: { onOpen: async () => { await shot(page, testInfo, "07-police-map.png", "执勤巡警按 M 打开本地地图：显示警务专属标记（警车/警员雷达/警报等）"); } },
                  }).catch((e) => ({ ok: false, stage: "input", reason: String(e?.message ?? e).slice(0, 160), detail: null, classification: null }));
                  let closeP = null;
                  if (openP?.ok && Number(openP?.detail?.total ?? 0) > 0) closeP = await closeMapByInput(page, { testInfo, test, reason: `${CASE_ID}-0302-close` }).catch((e) => ({ ok: false, via: `error:${String(e?.message ?? e).slice(0, 80)}` }));
                  polMap = { open: openP, close: closeP };
                  summary.observed.r302 = {
                    ok: openP?.ok === true, via: openP?.via ?? null, keyErr: openP?.keyErr ?? null, identity: openP?.identity ?? null,
                    total: openP?.detail?.total ?? 0, visibleCount: openP?.detail?.visibleCount ?? 0,
                    playerMarker: openP?.detail?.playerMarker === true,
                    classification: openP?.classification ?? null, close: closeP,
                    policeVehicles: pol?.policeVehicles ?? [], shiftCar: { id: pol?.shiftCarEntId ?? null, defId: pol?.shiftCarDefId ?? null },
                  };
                  if (!openP?.ok) {
                    markSkipped(testInfo, ROW_302, openP?.stage === "input" ? "input" : "state", openP?.reason ?? "map-open-failed");
                  } else if (!(Number(openP?.detail?.total ?? 0) > 0)) {
                    markSkipped(testInfo, ROW_302, "state", "巡警本地地图标记总数为 0（空图）");
                  } else if (!closeP?.ok) {
                    markSkipped(testInfo, ROW_302, "input", `本地地图关闭失败（via=${closeP?.via ?? "unknown"}）`);
                  } else {
                    const cls = openP.classification ?? {};
                    const all = cls.policeOnlyAll ?? [];
                    summary.rows[ROW_302] = { status: "executed", ok: all.length >= 1, via: openP.via ?? null, total: openP.detail.total, policeOnlyAll: all.map((m) => m.id), timedEvents: cls.timedEvents ?? [], focus: cls.focus ?? [] };
                    addStep(testInfo, `${ROW_302} 巡警 M 警务标记`, all.length >= 1 ? "passed" : "failed",
                      `打开方式=${openP.via ?? "?"}；标记总数=${openP.detail.total}（player:me=${openP.detail.playerMarker}）；警务专属=${JSON.stringify(all.map((m) => m.id))}；警车=${JSON.stringify(cls.policeCars ?? [])}；radar=${JSON.stringify(cls.radar ?? [])}；alarm=${JSON.stringify(cls.alarmRoles ?? [])}；backup=${JSON.stringify(cls.backupRoles ?? [])}；timed=${(cls.timedEvents ?? []).length} focus=${(cls.focus ?? []).length}；关闭=${closeP.via}`);
                  }
                }
              }
            }
          }
        }
      }
    } finally {
      try {
        await closeMapByInput(page, { testInfo, test, reason: `${CASE_ID}-z-close` }).catch(() => null);
        cleanupObs = await cleanupPerm(page, { identityBaseline: "civilian", testInfo, reason: `${CASE_ID}-cleanup`, test, clearBots: initOk });
        guardRestore = godGuard ? await restoreGodGuard(page, godGuard, { why: CASE_ID }).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 140) })) : null;
        const keyIds = Object.keys(keyBaselines);
        keyCleanup = keyIds.length ? await cleanupGmItemsToBaseline(page, keyBaselines, keyIds).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) })) : { ok: true, items: [] };
        summary.observed.cleanup = { ...cleanupObs, guardRestore, keyCleanup, keyBaselines };
        addStep(testInfo, "Z 收尾清理", cleanupObs?.identity?.identity === "civilian" ? "passed" : "failed",
          `关面板=${cleanupObs?.panels?.ok ? "完成" : "异常"}；清刷敌=${cleanupObs?.bots?.ok === true ? "完成" : "异常"}；身份恢复=${cleanupObs?.identity?.identity ?? "未知"}（基线 civilian）；锁血恢复=${guardRestore ? (guardRestore.ok ? `基线=${guardRestore.before}→${guardRestore.after}` : `异常(${guardRestore.reason ?? "unknown"})`) : "无需"}；钥匙回收=${JSON.stringify(keyCleanup?.items ?? keyCleanup ?? []).slice(0, 200)}`);
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
        summary.observed.cleanup = { error: String(err?.message ?? err).slice(0, 160) };
      }
      if (!page.isClosed()) await shot(page, testInfo, "08-restored.png", "收尾：恢复普通游客/锁血/钥匙基线后").catch(() => undefined);
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // ===== 已执行行硬断言 =====
    if (summary.rows[ROW_300]?.status === "executed") {
      const pp = res300?.policePart ?? {};
      const cp = res300?.criminalPart ?? {};
      expect(Boolean(dutyState?.ok && dutyState?.identity === "police" && dutyState?.police?.shift?.preset === "patrol"), `切巡警后应为执勤巡警且 shift.preset=patrol（duty=${JSON.stringify({ ok: dutyState?.ok, identity: dutyState?.identity, preset: dutyState?.police?.shift?.preset ?? null })}）`).toBe(true); // A1
      expect(Boolean(pp.keyOption && /开锁/.test(String(pp.keyOption.text ?? "")) && /海湾巡警无法使用/.test(String(pp.keyBlocked ?? ""))), `巡警门菜单应含「开锁」且 blocked=「海湾巡警无法使用」（keyOption=${JSON.stringify(pp.keyOption ?? null)} blocked=${pp.keyBlocked}）`).toBe(true); // A2
      expect(Boolean(Array.isArray(pp.menuOptions) && pp.menuOptions.length >= 1 && pp.menuOptions.some((o) => o.id === "key")), `巡警门菜单应完整列出条目（含 id=key；options=${JSON.stringify(pp.menuOptions ?? null).slice(0, 240)}）`).toBe(true); // A3
      expect(Boolean(pp.press?.actionSeen !== true && pp.press?.action == null), `巡警真实按 E 后应无动作（press=${JSON.stringify(pp.press ?? null).slice(0, 200)}）`).toBe(true); // A4
      expect(String(pp.cmd?.rejectText ?? pp.cmd?.ackText ?? ""), "巡警 ctl.interact(key) 同步回执或联机拒绝提示应含「海湾巡警无法使用」或「不可用」").toMatch(/不可用|海湾巡警无法使用/); // A5
      expect(Boolean(pp.doorBefore?.unlocked === false && pp.doorAfter?.unlocked === false && pp.doorAfter?.open === false && pp.doorAfter?.stuckOpen !== true && Number.isFinite(pp.keyBefore) && pp.keyAfter === pp.keyBefore), `巡警被拒后门应保持上锁未损坏且钥匙计数未扣（before=${JSON.stringify(pp.doorBefore ?? null).slice(0, 140)} after=${JSON.stringify(pp.doorAfter ?? null).slice(0, 140)} key=${pp.keyBefore}→${pp.keyAfter}）`).toBe(true); // A6
      expect(Boolean(res300?.criminalIdentity?.ok === true && res300?.criminalIdentity?.identity === "criminal" && res300?.criminalIdentity?.masked === true), `切红名后应为 identity=criminal 且 masked=true（${JSON.stringify(res300?.criminalIdentity ?? null)}）`).toBe(true); // A7
      expect(Boolean(cp.menu?.keyOption && !cp.menu.keyOption.blocked && /开锁/.test(String(cp.menu.keyOption.text ?? ""))), `红名门菜单「开锁」应可用（keyOption=${JSON.stringify(cp.menu?.keyOption ?? null)}）`).toBe(true); // A8
      expect(Boolean(cp.press?.actionSeen === true && cp.press?.action?.kind === "unlock" && cp.press?.action?.method === (cp.expectedMethod ?? res300?.expectedMethod ?? "key") && cp.methodKey === true && cp.notBreach === true), `红名真实按 E 应进入 unlock 动作且 method=${cp.expectedMethod ?? "key"}（非 breach/force/silent；action=${JSON.stringify(cp.press?.action ?? null)} methodKey=${cp.methodKey} notBreach=${cp.notBreach}）`).toBe(true); // A9
      expect(Boolean(cp.doorFinal?.unlocked === true && cp.doorFinal?.open === true && cp.keyConsumed === true), `红名 key 开锁后门应为 unlocked&open 且钥匙 -1（door=${JSON.stringify(cp.doorFinal ?? null).slice(0, 180)} key=${cp.keyBeforeUnlock}→${cp.keyAfterUnlock}）`).toBe(true); // A10
      expect(Boolean(cp.press?.action?.kind === "unlock" && !(cp.press?.action?.method === "force") && !((cp.events?.noise ?? []).some((n) => n?.kind === "crash"))), `红名开锁不得判为破门（无 force/breach/crash 噪声；action=${JSON.stringify(cp.press?.action ?? null)} events=${JSON.stringify(cp.events ?? null).slice(0, 200)}）`).toBe(true); // A11
    }
    if (summary.rows[ROW_301]?.status === "executed") {
      const cv = civMap?.open ?? {};
      expect(Boolean(cv.ok === true && cv.detail?.panelMap === true && cv.detail?.rootVis === true && cv.detail?.playerMarker === true), `游客本地地图应打开（panelMap/rootVis/player:me；via=${cv.via ?? "?"} detail=${JSON.stringify({ panelMap: cv.detail?.panelMap, rootVis: cv.detail?.rootVis, player: cv.detail?.playerMarker })}）`).toBe(true); // A12
      expect(Number(cv.detail?.total ?? 0), "游客本地地图标记总数应 > 0").toBeGreaterThan(0); // A13
      expect((cv.classification?.policeExclusiveStrict ?? []).map((m) => m.id), "游客本地地图不得出现警务专属标记（alarm/backup/police-car/radar；hasRadio 时按源码排除 radar）").toEqual([]); // A14
      expect((cv.detail?.markers ?? []).filter((m) => ["is-radar-cop", "is-radar-crim", "is-police-car"].some((c) => (m.classes ?? []).includes(c))).map((m) => m.id), "游客本地地图不得出现警务专属标记 class（is-radar-cop/is-radar-crim/is-police-car）").toEqual([]); // A15
    }
    if (summary.rows[ROW_302]?.status === "executed") {
      const pm = polMap?.open ?? {};
      const pcls = pm.classification ?? {};
      expect(Boolean(pm.ok === true && pm.detail?.panelMap === true && pm.detail?.rootVis === true && pm.detail?.playerMarker === true && pm.identity === "police"), `巡警本地地图应打开且身份=police（via=${pm.via ?? "?"} detail=${JSON.stringify({ panelMap: pm.detail?.panelMap, rootVis: pm.detail?.rootVis, player: pm.detail?.playerMarker, identity: pm.identity })}）`).toBe(true); // A16
      expect((pcls.policeOnlyAll ?? []).length, "巡警本地地图应出现至少 1 个警务专属标记（配发巡逻车 act:police-car:* 等）").toBeGreaterThanOrEqual(1); // A17
      expect(Boolean(pcls.policeCars && Array.isArray(pcls.radar) && Array.isArray(pcls.alarmRoles) && Array.isArray(pcls.timedEvents) && Array.isArray(pcls.focus) && ((pcls.policeOnlyAll ?? []).length >= 1 || (pcls.timedEvents ?? []).length > 0 || (pcls.focus ?? []).length > 0)), `巡警本地地图应记录警务标记与事件/目标提示明细（policeOnly=${JSON.stringify((pcls.policeOnlyAll ?? []).map((m) => m.id))} timed=${(pcls.timedEvents ?? []).length} focus=${(pcls.focus ?? []).length}）`).toBe(true); // A18
    }

    if (skippedRows.length) {
      void (`data-precondition: 存在未执行行（${skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }

    expect(summary.rows[ROW_300]?.status === "executed" && summary.rows[ROW_301]?.status === "executed" && summary.rows[ROW_302]?.status === "executed", `三行状态应均为 executed（300=${summary.rows[ROW_300]?.status} 301=${summary.rows[ROW_301]?.status} 302=${summary.rows[ROW_302]?.status}）`).toBe(true); // A19
    expect(skippedRows, "全部业务行应已执行（skippedRows=[]）").toEqual([]); // A20
    expect(Boolean(cleanupObs?.identity?.identity === "civilian" && guardRestore?.ok !== false), `收尾应恢复普通游客身份与锁血基线（identity=${cleanupObs?.identity?.identity} guardRestore=${JSON.stringify(guardRestore ?? null).slice(0, 140)}）`).toBe(true); // A21
    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图=${shots.length} 张，异常/过小=${badShots.length} 张；GM 动作=${summary.gm.length} 条`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A22
    expect(shots.map((s) => s.name).sort(), "证据截图清单应与约定一致（9 张）").toEqual([...SHOT_NAMES].sort()); // A23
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
