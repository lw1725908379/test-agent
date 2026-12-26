/**
 * ROW-225 RN-1127-0285/0286/0287｜普通游客容器提示成为红名劫匪 / 红名劫匪搜索容器逐件揭示 / 三身份同一容器权限对照
 * 一句话目的：在迈阿密海滨特区（roam）单账号产品真实流程验证商店类开放搜索容器（city_container + blueprint
 * category=open_search）的三身份权限（源码 core/systems/city/index.ts:708-732、studioLootRules.ts:882-891,1655-1760）：
 * ① RN-1127-0285 普通游客站在 fresh 容器前：菜单模型 option「搜索」blocked=NOTICE.becomeCriminal「你必须先戴面具成为
 * 红名劫匪」，但产品 menusFor（location.ts:3506-3509）对 blocked 且无 showWhenBlocked 的 city_container 抑制世界菜单/DOM
 * prompt（DOM 无选项、不弹出）；真实按 E 后容器不打开（container-window-view/box key 未见）、无动作、身份仍 civilian；
 * ② RN-1127-0286 GM 切红名劫匪（setup）后同一容器：option「搜索」blocked 为空；真实按 E 进入搜索动作（action.kind/label
 * 记录）→ 容器窗口打开（box key=city:<id> / container-window-view）、mirrorBox 内容揭示（items/pending 记录，空箱记
 * limitation）；关闭容器并登记资源消耗；③ RN-1127-0287 第二个 fresh 容器三身份逐一对照：游客 blocked=NOW 按 E 不打开；
 * 巡警（GM 切 police）下普通货柜对巡警交互入口隐藏（studioStandardMenu 返回 null；无菜单/无 prompt；真实按 E 无动作、
 * 容器不打开；ctl.interact 在联机路径经 host.ts:3958 以 toast 下发「不可用」，command ack 仅本地预测）——与旧 CSV「巡警提示
 * 无法使用」口径差异记 legacyCsvDiff；
 * 切回红名后按 E 可搜索并打开揭示物品。
 *
 * 产品源码依据（D:/codes/redname @ e33eb722bb，只读；redname-server @ ad3966a 只读）：
 * - 权限：core/systems/city/index.ts:708-732 theftBlocked/lootBlocked；studioLootRules.ts:882-891 roleBlockFor
 *   （civilian→NOTICE.becomeCriminal，police→NOTICE.notForPolice）；:1736 city_container+police 且 bp 不允许 police →
 *   menu 返回 null（入口隐藏）；core/data/notices.ts:8,50,57（becomeCriminal「你必须先戴面具成为红名劫匪」、
 *   notForPolice「海湾巡警无法使用」、unavailable「不可用」）。
 * - 菜单/DOM：core/world/location.ts:3506-3509 menusFor 跳过 blocked 且未声明 showWhenBlocked 的容器菜单（DOM prompt 不弹出）；
 *   studioLootRules.ts:1814-1820 grid_search 返回 option「搜索」blocked=role（isReopen=opened||unlocked||looted 时变「打开」，
 *   :1886 重开 dur=0 无搜索动作）；location.ts:3380-3390 menuOf 仍可读该 blocked 模型。
 * - E 分发口径：core/systems/menu.ts:88-110,168-172 worldMenu 取 menusFor 首选（id=`inter:<id>`）并可补附近遗落物选项；
 *   render/input.ts:1094-1153 按该世界菜单的选中 option 发 ctl.interact，而非目标专属 menuOf。故站位/候选必须校验世界菜单归属
 *   （worldMenuTargetsContainer/worldMenuIdleFor）与首次开启「搜索」，否则附近交互点会吞掉 E（旧口径只校验 menuOf 与站位）。
 * - 交互分发：core/world/location.ts:3544-3599 interact/interactAs（menu=null→「不可用」；option.blocked→返回 blocked；
 *   dur>0→startAction）。
 * - 命令/输入：core/systems/controls.ts:184-197 ctl.interact；core/game.ts:473-483 g.act；容器打开态 core/systems/boxes.ts
 *   openBox/boxView（key/inv.slots/pending）；g.mirrorBox。
 * - 联机反馈：core/commands.ts:80-90 Link.send 返回值仅本地预测；core/net/host.ts:3958 将命令拒绝 err 以 ev toast（warn）下发。
 * - 资源：容器揭示冷却 city.cooldowns（container.mjs 事实；buildingReset 楼栋重置后可复用）+ resource-budget 台账。
 *
 * 设计原则：
 * - 单 test 一次前置：initTestEnv(roam,{force:false,ensureOnFoot:true})→closeIntro→ensureInput；基线（identity/cuffed/
 *   surrendered/detention/cash/inv/equip）；beginGodGuard（非 HP 校验：进入红名/可能触发警报与安保，不校验 HP/倒地/死亡）；
 *   初始非 civilian/被铐/拘留 → 三行 state skip；finally cleanupPerm（关面板/清刷敌/恢复身份基线）后 restoreGodGuard；
 * - GM 仅 setup/清理：身份切换（criminal/police/civilian）；无物品/金钱 GM；不写死坐标（prepareCityLootStand 强校验站位）；
 * - 等待全部产品状态驱动（菜单模型/动作/容器窗口/box/pending 轮询）；证据 >1KB、result.json 增量中文 steps/shots；
 *   行级 executed/skipped；末尾 skippedRows 守卫。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置：initTestEnv(roam)/closeIntro/ensureInput；基线；beginGodGuard；初始校验；身份基线=civilian
 *   S1 RN-1127-0285：findPreparedContainer（fresh 首次开启「搜索」+ 站好 + civilian blocked + 场上无其它世界菜单）→
 *      readPermState（option blocked/ DOM prompt 被抑制）→ 截 00-civilian-menu.png → 真实按 E（pressEAndObserve）→ 容器未打开/无动作/身份不变 →
 *      截 01-civilian-after-e.png
 *   S2 RN-1127-0286：switchPermIdentity(criminal) → waitPermMenu（首次开启「搜索」且世界菜单 inter:<id> 指向目标；不达标则
 *      重新站位/按 fresh 口径另选容器，均属前置构造）→ 截 02-criminal-menu.png →
 *      searchAndOpenContainer（真实 E→动作→等容器打开→mirrorBox 揭示）→ 截 03-criminal-searched.png（onOpen）→
 *      closePermPanels（登记 consumed）
 *   S3 RN-1127-0287（第二容器）：findPreparedContainer(exclude 第一容器) → ①游客：blocked/按 E 不打开（记录）；
 *      ②switchPermIdentity(police) → observePoliceHiddenMenu（菜单 null/无 prompt/真实 E 无动作/ctl.interact 被拒 toast「不可用」/
 *      容器未打开）→ 截 04-police-attempt.png；③switchPermIdentity(criminal) → waitPermMenu → searchAndOpenContainer →
 *      截 05-criminal-open.png → closePermPanels。
 *   Z 清理（finally）：cleanupPerm（关面板/清刷敌/恢复身份基线=civilian）→ restoreGodGuard → attach steps/result；
 *      证据完整性/截图清单/多行守卫 skippedRows=[]。
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(roam) 失败
 *   - input：ensureInput 失败；容器站位/菜单未就绪；真实 E 输入门禁失败；容器窗口未在超时内打开
 *   - state：初始非普通游客/被铐/已投降/拘留中；锁血守卫未就绪；GM 身份切换失败；当前地图无 fresh 首次开启商店容器
 *            （冷却中/已打开/已消耗/无候选）；红名后菜单仍被 blocked
 *
 * 资源预算：GM 身份切换 3~4 次；无物品/金钱 GM；god guard 按基线恢复；每成功打开 1 个商店容器消耗 1 份容器资源
 *   （city.cooldowns 冷却 10 游戏时 + 台账登记；本次最多 2 个：0286 第一容器、0287 第二容器）；玩家收尾回普通游客；
 *   预计耗时 70–130s。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-civilian-menu.png、01-civilian-after-e.png、02-criminal-menu.png、03-criminal-searched.png、
 *   04-police-attempt.png、05-criminal-open.png
 *
 * 断言顺序：已执行行硬断言（A1–A5）→ 若有 skippedRows 统一 data-precondition skip → 证据完整性（A6）→
 *   截图清单（A7）→ 多行守卫 skippedRows=[]（A8）。
 * 预期耗时：70–130 秒（init 20–40s；两容器站位 ~14s；三次身份切换+交互 ~20s；截图 6s；test.setTimeout 300s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { readCustodyState } from "../flows/b04-dev-b04-06.mjs";
import {
  NOTICE, findPreparedContainer, readPermState, pressEAndObserve, waitPermMenu, searchAndOpenContainer,
  switchPermIdentity, observePoliceHiddenMenu, closePermPanels, cleanupPerm, readContainerGameState, containerIsOpen,
  worldMenuTargetsContainer, preparePermStand,
} from "../flows/b04-dev-b04-10.mjs";

const CASE_ID = "ROW-225";
const SCENE_ID = "roam";
const ROW_VISITOR = "RN-1127-0285";
const ROW_ROBBER = "RN-1127-0286";
const ROW_THREE = "RN-1127-0287";
const CASE_IDS = [ROW_VISITOR, ROW_ROBBER, ROW_THREE];
const SHOT_NAMES = [
  "00-civilian-menu.png", "01-civilian-after-e.png", "02-criminal-menu.png",
  "03-criminal-searched.png", "04-police-attempt.png", "05-criminal-open.png",
];
const BLOCKED_RE = /你必须先戴面具成为红名劫匪|成为红名劫匪/;
// 首次开启「搜索」+ 世界菜单确实指向目标（studioLootRules.ts:1814-1820、menu.ts:88-110、input.ts:1094-1153）。
const freshSearch = (s, id) => Boolean(s.option && !s.option.blocked && s.option.text === "搜索" && worldMenuTargetsContainer(s, id));

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-B04-10", scene: SCENE_ID, rows: {},
  observed: { setup: {}, cleanup: null, initial: null, visitor: null, robber: null, threeIdentity: null, containers: {} },
  gm: [],
  legacyCsvDiff: [
    "RN-1127-0287 巡警端旧 CSV「巡警提示无法使用」：源码普通货柜（city_container + open_search 且蓝图 allowedFactions 不含 police）在 studioStandardMenu:1736 对 police 返回 null（交互入口隐藏，无世界菜单/prompt）；真实按 E 无动作，ctl.interact 的 interactAs(menu=null) 返回「不可用」并由 host.ts:3958 以 toast 下发（联机 command ack 仅本地预测，commands.ts:80-90）。「海湾巡警无法使用」文案只出现在保险箱/寄存柜/货物/电脑/安防等允许显示 blocked 的交互（见 ROW-226/227）。本行按源码/实测记录「入口隐藏 + toast/ack 拒绝不可用」并记 legacyCsvDiff。",
  ],
  limitations: [
    "容器资源：每成功打开 1 个 open_search 商店容器写 city.cooldowns 揭示冷却 + resource-budget 台账（本次最多 2 个：0286 第一容器、0287 第二容器）；无 GM 重置容器揭示。",
    "「逐件揭示物品」以容器窗口打开后 g.mirrorBox.inv.slots 非空或 pending===0（全部揭开）为据；若该容器本身为空箱（slots 全 null 且 pending=0）记录 limitation，权限主判据仍为搜索动作+容器打开。",
    "单账号无第二真人端：三身份对照逐次 GM 切换（setup）在同一账号上执行，不同身份间复用同一站位/容器；未构造多真人同时在线。",
  ],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0285/0286/0287｜普通游客容器提示成为红名劫匪 / 红名劫匪搜索容器 / 三身份同一容器权限对照",
      module: "战斗与警务", wi: "DEV-B04-10",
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

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-225｜容器身份权限与三身份对照", () => {
  test("RN-1127-0285/0286/0287｜普通游客容器提示成为红名劫匪 / 红名劫匪搜索容器 / 三身份同一容器权限对照", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    saveResult(testInfo);

    let godGuard = null;
    let identityBaseline = "civilian";
    let targetA = null;
    let targetB = null;
    let civ285 = null;
    let three287 = null;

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
      const basePerm = await readPermState(page, null);
      summary.observed.initial = {
        locId: st0.locId, locKind: st0.locKind, identity: st0.identity,
        cuffed: st0.player.cuffed, surrendered: st0.player.surrendered, detention: st0.detention,
        cash: st0.cash, deposit: st0.deposit, invCount: sumInv(st0.invCounts),
        equip: { primary: st0.equip?.primary?.id ?? null, bag: st0.equip?.bag?.id ?? null, belt: st0.equip?.belt?.id ?? null },
        permOk: basePerm?.ok === true, toasts: basePerm?.toasts ?? [],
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

        // ===== S1 RN-1127-0285：普通游客容器 blocked 提示 + 按 E 不打开 =====
        const foundA = await findPreparedContainer(page, { test, testInfo, reason: `${CASE_ID}-A`, requireBlocked: BLOCKED_RE, requireFreshOption: true, requireWorldMenu: "none" });
        if (foundA.oracleInvalid) throw new Error(`oracle-invalid: ${foundA.reason}`);
        summary.observed.containers.findA = { ok: foundA.ok, reason: foundA.reason ?? null, tried: foundA.tried ?? [], fresh: foundA.fresh ?? 0, id: foundA.target?.id ?? null };
        if (!foundA.ok) {
          const why = `无可用 fresh 商店容器（state：${foundA.reason ?? "none"}）`;
          for (const id of CASE_IDS) markSkipped(testInfo, id, "state", `容器候选/站位前置不足：${why}`);
        } else {
          targetA = foundA.target;
          summary.gm.push({ action: "prepareCityLootStand(containerA)", ok: true, via: foundA.prep?.faceMethod ?? null, reach: foundA.prep?.reach?.inReach === true });
          const v0 = await readPermState(page, targetA.id);
          const optCiv = v0.option ?? null;
          const blockedText = String(optCiv?.blocked ?? "");
          const domOption = v0.containerMenu?.domOption ?? null;
          const domOpen = v0.interaction?.domOpen === true;
          const domHidden = !domOpen && domOption == null;
          await shot(page, testInfo, "00-civilian-menu.png", "普通游客容器菜单（搜索 blocked=必须成为红名劫匪，DOM 菜单被抑制）");
          const pressCiv = await pressEAndObserve(page, targetA.id, { test, testInfo, reason: `${CASE_ID}-285-e`, before: v0, waitAction: false, settleMs: 750 });
          const csAfter = await readContainerGameState(page, targetA.id).catch(() => null);
          const openedAfter = Boolean(pressCiv.boxOpened || containerIsOpen(csAfter ?? {}, targetA.id));
          await shot(page, testInfo, "01-civilian-after-e.png", "普通游客按 E 后被拒：容器未打开、无动作、身份仍为游客");
          const blockedOk = v0.ok === true && Boolean(optCiv) && BLOCKED_RE.test(blockedText);
          const ok285 = Boolean(blockedOk && domHidden && !openedAfter && pressCiv.actionSeen !== true
            && pressCiv.state?.identity === "civilian" && pressCiv.state?.boxOpen !== true);
          civ285 = {
            ok: ok285, blockedOk, blockedText, domDisabled: domOption?.disabled === true, domHidden,
            domOption, domOpen, optionText: optCiv?.text ?? null,
            press: { ok: pressCiv.ok, actionSeen: pressCiv.actionSeen, action: pressCiv.action, toastsAdded: pressCiv.toastsAdded, ms: pressCiv.ms },
            openedAfter, containerState: csAfter, identityAfter: pressCiv.state?.identity ?? null,
            boxOpenAfter: pressCiv.state?.boxOpen === true, boxKey: pressCiv.boxKey ?? null,
          };
          summary.observed.visitor = civ285;
          if (ok285) {
            summary.rows[ROW_VISITOR] = { status: "executed", ok: true, ...civ285 };
            addStep(testInfo, `${ROW_VISITOR} 普通游客容器被拒`, "passed",
              `容器=${targetA.id}（${targetA.label ?? "无标签"}，${targetA.zoneName ?? targetA.zone ?? "?"}）；菜单「${optCiv?.text ?? "无"}」blocked=${blockedText} DOM菜单=${domOpen ? "弹出" : "隐藏"} 选项=${domOption?.text ?? "无"}；按E后动作=${pressCiv.actionSeen ? JSON.stringify(pressCiv.action) : "无"} 容器打开=${openedAfter ? "是" : "否"} 身份=${pressCiv.state?.identity} toast=${pressCiv.toastsAdded.join("｜") || "无"}`);
          } else {
            summary.rows[ROW_VISITOR] = { status: "executed", ok: false, ...civ285 };
            addStep(testInfo, `${ROW_VISITOR} 普通游客容器被拒`, "failed",
              `期望 blocked 含「成为红名劫匪」+DOM 菜单隐藏+按E不打开+身份不变；实际 blockedOk=${blockedOk} blocked=${blockedText || "无"} domHidden=${domHidden} domOpen=${domOpen} domOption=${JSON.stringify(domOption)} opened=${openedAfter} action=${JSON.stringify(pressCiv.action)} identity=${pressCiv.state?.identity}`);
          }

          // ===== S2 RN-1127-0286：红名后同一容器可搜索并打开 =====
          const sw286 = await switchPermIdentity(page, "criminal", { timeoutMs: 12_000 });
          summary.gm.push({ action: "switchIdentity(criminal,286)", ok: sw286.ok, gm: sw286.gm ?? null, reason: sw286.reason ?? null });
          if (!sw286.ok) {
            markSkipped(testInfo, ROW_ROBBER, "state", `GM 切红名失败（${sw286.reason ?? "unknown"}）`);
          } else {
            let mw = await waitPermMenu(page, targetA.id, (s) => freshSearch(s, targetA.id), { timeoutMs: 5_000 });
            if (!mw.ok) {
              await preparePermStand(page, targetA, { requireMenu: true }).catch(() => null);
              mw = await waitPermMenu(page, targetA.id, (s) => freshSearch(s, targetA.id), { timeoutMs: 3_000 });
            }
            if (!mw.ok) {
              // 同一容器已被打开/解锁/搜空（产品切「打开」）或有其它世界菜单时，按产品 fresh 口径另选容器并站好，不放宽 A2。
              const repick = await findPreparedContainer(page, {
                test, testInfo, reason: `${CASE_ID}-286-repick`, requireFreshOption: true, requireWorldMenu: "target", excludeIds: [targetA.id],
              });
              summary.observed.containers.repick286 = { ok: repick.ok, reason: repick.reason ?? null, id: repick.target?.id ?? null, tried: repick.tried ?? [] };
              if (repick.ok) {
                targetA = repick.target;
                mw = { ok: true, state: repick.view, repicked: true };
              }
            }
            if (!mw.ok) {
              markSkipped(testInfo, ROW_ROBBER, "state", `红名后无首次开启且世界菜单归属目标的容器（${mw.reason ?? "timeout"} menu=${JSON.stringify(mw.state?.menuModel)} option=${JSON.stringify(mw.state?.option)} world=${JSON.stringify(mw.state?.interaction?.worldId ?? null)}）`);
            } else {
              await shot(page, testInfo, "02-criminal-menu.png", "红名劫匪同一容器菜单（搜索可用）");
              const search = await searchAndOpenContainer(page, targetA, {
                test, testInfo, reason: `${CASE_ID}-286-search`, before: mw.state,
                hooks: { onOpen: async () => { await shot(page, testInfo, "03-criminal-searched.png", "红名搜索后容器窗口打开（mirrorBox 揭示物品）"); } },
              });
              summary.observed.robber = {
                ok: search.ok, stage: search.stage, reason: search.reason ?? null, menu: search.menu ?? null,
                press: search.press ?? null, actionSeen: search.actionSeen === true, action: search.action ?? null,
                open: search.open ?? null, box: search.box ?? null, boxKey: search.boxKey ?? null,
                identity: search.state?.identity ?? null, boxOpen: search.state?.boxOpen === true,
              };
              const box = search.box ?? {};
              const revealed = Boolean(box.itemCount > 0 || (box.pending === 0 && box.slotsCount > 0));
              if (!search.ok && search.stage === "menu") {
                markSkipped(testInfo, ROW_ROBBER, "state", `红名后容器搜索菜单/选项不可用（${search.reason ?? "unknown"}）`);
              } else if (!search.ok && search.press?.ok === false) {
                markSkipped(testInfo, ROW_ROBBER, "input", `按 E 输入门禁失败（${search.press?.guardReason ?? "unknown"}）`);
              } else {
                const ok286 = Boolean(search.ok && search.actionSeen === true && search.action && search.open?.ok === true
                  && search.state?.boxOpen === true && revealed);
                summary.rows[ROW_ROBBER] = {
                  status: "executed", ok: ok286,
                  menuOption: search.menu?.option ?? null, action: search.action ?? null,
                  boxKey: search.boxKey, box, revealed, openMs: search.open?.ms ?? null,
                  identity: search.state?.identity ?? null,
                };
                addStep(testInfo, `${ROW_ROBBER} 红名搜索容器`, ok286 ? "passed" : "failed",
                  `菜单「${search.menu?.option?.text ?? "无"}」blocked=${search.menu?.option?.blocked ?? "无"}；按E动作=${search.actionSeen ? `${search.action?.kind ?? "?"}/${search.action?.label ?? "?"}` : "未观测到"}；容器打开=${search.open?.ok ? `是(${search.open.ms ?? "?"}ms)` : "否"} boxKey=${search.boxKey ?? "无"}；揭示 slots=${box.slotsCount ?? 0} items=${box.itemCount ?? 0} pending=${box.pending ?? "?"}（${revealed ? "已揭示" : "空箱/未揭示"}）；身份=${search.state?.identity}`);
              }
              await closePermPanels(page).catch(() => undefined);
            }
          }

          // ===== S3 RN-1127-0287：第二容器三身份逐一对照 =====
          const cur287 = await readPermState(page, null);
          summary.observed.containers.beforeFindB = { identity: cur287?.identity ?? null, locId: cur287?.locId ?? null };
          // 先切回游客再找第二容器（按游客菜单 blocked 校验）
          let ready287 = cur287?.identity === "civilian";
          if (!ready287) {
            const back = await switchPermIdentity(page, "civilian", { timeoutMs: 12_000 });
            summary.gm.push({ action: "switchIdentity(civilian,287-prep)", ok: back.ok, gm: back.gm ?? null });
            ready287 = back.ok === true;
          }
          if (!ready287) {
            markSkipped(testInfo, ROW_THREE, "state", "找第二容器前 GM 切回普通游客失败");
          } else {
            const foundB = await findPreparedContainer(page, { test, testInfo, reason: `${CASE_ID}-B`, requireBlocked: BLOCKED_RE, requireFreshOption: true, requireWorldMenu: "none", excludeIds: [targetA.id] });
            if (foundB.oracleInvalid) throw new Error(`oracle-invalid: ${foundB.reason}`);
            summary.observed.containers.findB = { ok: foundB.ok, reason: foundB.reason ?? null, tried: foundB.tried ?? [], fresh: foundB.fresh ?? 0, id: foundB.target?.id ?? null };
            if (!foundB.ok) {
              markSkipped(testInfo, ROW_THREE, "state", `无第二个 fresh 商店容器可对照（${foundB.reason ?? "none"}）`);
            } else {
              targetB = foundB.target;
              summary.gm.push({ action: "prepareCityLootStand(containerB)", ok: true, via: foundB.prep?.faceMethod ?? null, reach: foundB.prep?.reach?.inReach === true });
              three287 = { containerId: targetB.id, civilian: null, police: null, criminal: null };

              // ① 游客
              const vB = await readPermState(page, targetB.id);
              const optCivB = vB.option ?? null;
              const blockedB = String(optCivB?.blocked ?? "");
              const domOptionB = vB.containerMenu?.domOption ?? null;
              const domOpenB = vB.interaction?.domOpen === true;
              const domHiddenB = !domOpenB && domOptionB == null;
              const pressCivB = await pressEAndObserve(page, targetB.id, { test, testInfo, reason: `${CASE_ID}-287-civ-e`, before: vB, waitAction: false, settleMs: 750 });
              const csCivB = await readContainerGameState(page, targetB.id).catch(() => null);
              const civOpened = Boolean(pressCivB.boxOpened || containerIsOpen(csCivB ?? {}, targetB.id));
              const civOk = Boolean(BLOCKED_RE.test(blockedB) && domHiddenB && !civOpened && pressCivB.actionSeen !== true && pressCivB.state?.identity === "civilian");
              three287.civilian = {
                ok: civOk, blocked: blockedB, optionText: optCivB?.text ?? null, domHidden: domHiddenB,
                domDisabled: domOptionB?.disabled === true, domOption: domOptionB, domOpen: domOpenB,
                press: { ok: pressCivB.ok, actionSeen: pressCivB.actionSeen, toastsAdded: pressCivB.toastsAdded },
                opened: civOpened, identityAfter: pressCivB.state?.identity ?? null,
              };
              addStep(testInfo, `${ROW_THREE} 游客端`, civOk ? "passed" : "failed",
                `容器=${targetB.id}；菜单「${optCivB?.text ?? "无"}」blocked=${blockedB || "无"} DOM菜单=${domOpenB ? "弹出" : "隐藏"} 选项=${domOptionB?.text ?? "无"}；按E后容器打开=${civOpened ? "是" : "否"} 身份=${pressCivB.state?.identity}`);

              // ② 巡警：普通货柜入口隐藏（menu null）→ 真实 E 无动作 + ctl.interact「不可用」
              const swPol = await switchPermIdentity(page, "police", { timeoutMs: 12_000 });
              summary.gm.push({ action: "switchIdentity(police,287)", ok: swPol.ok, gm: swPol.gm ?? null, reason: swPol.reason ?? null });
              if (!swPol.ok) {
                three287.police = { ok: false, skipped: "gm-police-failed", reason: swPol.reason ?? "unknown" };
                markSkipped(testInfo, ROW_THREE, "state", `GM 切巡警失败（${swPol.reason ?? "unknown"}）`);
              } else {
                const stPol = await readPermState(page, targetB.id);
                const polObs = await observePoliceHiddenMenu(page, targetB.id, { test, testInfo, reason: `${CASE_ID}-287-police`, before: stPol });
                await shot(page, testInfo, "04-police-attempt.png", "巡警对普通货柜：入口隐藏无菜单，按 E 与产品命令均不可用");
                three287.police = { ok: polObs.ok, ...polObs };
                addStep(testInfo, `${ROW_THREE} 巡警端（入口隐藏）`, polObs.ok ? "passed" : "failed",
                  `身份=${stPol.identity}；菜单模型=${stPol.menuModel ? JSON.stringify(stPol.menuModel.options) : "null(隐藏)"} DOM prompt=${stPol.interaction?.domOpen ? "有" : "无"}；按E动作=${polObs.press.actionSeen ? JSON.stringify(polObs.press.action) : "无"} 容器打开=${polObs.opened ? "是" : "否"}；ctl.interact ack=${polObs.cmd.ackText || "无"} 拒绝反馈=${polObs.feedbackText || "无"}（源码 menu=null→host 以 toast 下发「不可用」，旧 CSV「无法使用」记 legacyCsvDiff）`);
              }

              // ③ 红名：可搜索并打开
              const swCr2 = await switchPermIdentity(page, "criminal", { timeoutMs: 12_000 });
              summary.gm.push({ action: "switchIdentity(criminal,287)", ok: swCr2.ok, gm: swCr2.gm ?? null, reason: swCr2.reason ?? null });
              if (!swCr2.ok) {
                three287.criminal = { ok: false, skipped: "gm-criminal-failed", reason: swCr2.reason ?? "unknown" };
                if (!skippedRows.includes(ROW_THREE)) markSkipped(testInfo, ROW_THREE, "state", `GM 切红名失败（${swCr2.reason ?? "unknown"}）`);
              } else {
                let mwB = await waitPermMenu(page, targetB.id, (s) => freshSearch(s, targetB.id), { timeoutMs: 5_000 });
                if (!mwB.ok) {
                  await preparePermStand(page, targetB, { requireMenu: true }).catch(() => null);
                  mwB = await waitPermMenu(page, targetB.id, (s) => freshSearch(s, targetB.id), { timeoutMs: 3_000 });
                }
                if (!mwB.ok) {
                  three287.criminal = { ok: false, skipped: "menu-not-ready", state: mwB.state ? { menu: mwB.state.menuModel, option: mwB.state.option } : null };
                  if (!skippedRows.includes(ROW_THREE)) markSkipped(testInfo, ROW_THREE, "state", `红名后第二容器菜单未可用（${mwB.reason ?? "timeout"}）`);
                } else {
                  const searchB = await searchAndOpenContainer(page, targetB, {
                    test, testInfo, reason: `${CASE_ID}-287-crimin-search`, before: mwB.state,
                    hooks: { onOpen: async () => { await shot(page, testInfo, "05-criminal-open.png", "三身份对照容器：红名后搜索打开并揭示物品"); } },
                  });
                  const boxB = searchB.box ?? {};
                  const revealedB = Boolean(boxB.itemCount > 0 || (boxB.pending === 0 && boxB.slotsCount > 0));
                  const crimOk = Boolean(searchB.ok && searchB.actionSeen === true && searchB.action
                    && searchB.open?.ok === true && searchB.state?.boxOpen === true && revealedB);
                  three287.criminal = {
                    ok: crimOk, actionSeen: searchB.actionSeen === true, action: searchB.action ?? null,
                    menuOption: searchB.menu?.option ?? null, open: searchB.open ?? null, box: boxB, boxKey: searchB.boxKey ?? null,
                    revealed: revealedB, press: searchB.press ?? null, stage: searchB.stage, reason: searchB.reason ?? null,
                    identity: searchB.state?.identity ?? null, boxOpen: searchB.state?.boxOpen === true,
                  };
                  await closePermPanels(page).catch(() => undefined);
                  summary.observed.threeIdentity = three287;
                  const partsOk = Boolean(three287.civilian?.ok && three287.police?.ok && three287.criminal?.ok);
                  if (!crimOk && searchB.stage === "open" && searchB.press?.ok === false) {
                    if (!skippedRows.includes(ROW_THREE)) markSkipped(testInfo, ROW_THREE, "input", `按 E 输入门禁失败（${searchB.press?.guardReason ?? "unknown"}）`);
                  } else {
                    summary.rows[ROW_THREE] = { status: "executed", ok: partsOk, containerId: targetB.id, civilian: three287.civilian, police: { ...three287.police, before: undefined, containerState: undefined }, criminal: three287.criminal };
                    addStep(testInfo, `${ROW_THREE} 三身份同一容器对照`, partsOk ? "passed" : "failed",
                      `容器=${targetB.id}；游客 blocked=${three287.civilian?.blocked || "无"} 按E不打开=${!three287.civilian?.opened}；巡警 入口隐藏=${three287.police?.before?.menuModel == null ? "是" : "否"} ctl.interact=${three287.police?.cmd?.ackText || "无"} 未打开=${!three287.police?.opened}；红名 动作=${three287.criminal?.action ? `${three287.criminal.action.kind ?? "?"}/${three287.criminal.action.label ?? "?"}` : "无"} 打开=${three287.criminal?.open?.ok ? "是" : "否"} boxKey=${three287.criminal?.boxKey ?? "无"} items=${three287.criminal?.box?.itemCount ?? 0} pending=${three287.criminal?.box?.pending ?? "?"}`);
                  }
                }
              }
            }
          }
        }
      }
    } finally {
      try {
        const cleanup = await cleanupPerm(page, { identityBaseline, testInfo, reason: `${CASE_ID}-cleanup`, test });
        let guardRestore = null;
        if (godGuard) guardRestore = await restoreGodGuard(page, godGuard, { why: CASE_ID }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        summary.observed.cleanup = { ...cleanup, guardRestore };
        addStep(testInfo, "Z 收尾清理", cleanup.identity?.identity === identityBaseline || cleanup.identity?.locKind === "motel" ? "passed" : "failed",
          `关面板=${cleanup.panels?.ok ? "完成" : "异常"}；清刷敌=${cleanup.bots?.ok === true ? "完成" : "异常"}；身份恢复=${cleanup.identity?.identity ?? "未知"}（基线 ${identityBaseline}）；位置=${cleanup.identity?.locId ?? "无"}；锁血恢复=${guardRestore ? (guardRestore.ok ? `基线=${guardRestore.before}→${guardRestore.after}` : `异常(${guardRestore.reason ?? "unknown"})`) : "无需"}`);
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
        summary.observed.cleanup = { error: String(err?.message ?? err).slice(0, 160) };
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // ===== 已执行行硬断言 =====
    if (summary.rows[ROW_VISITOR]?.status === "executed") {
      // A1 0285：游客菜单 blocked=NOW + world/DOM prompt 被抑制（无选项/不弹出）+ 按 E 不打开、无动作、身份不变
      expect(Boolean(civ285?.ok === true && BLOCKED_RE.test(civ285.blockedText ?? "")
        && civ285.domOpen === false && civ285.domOption == null
        && civ285.openedAfter === false && civ285.press?.actionSeen !== true && civ285.identityAfter === "civilian" && civ285.boxOpenAfter === false),
        `普通游客在普通容器前应提示「${NOTICE.becomeCriminal}」且世界菜单/DOM prompt 被抑制；按 E 后容器不得打开/无动作/身份不变（civ285=${JSON.stringify(civ285 ?? null).slice(0, 600)}）`).toBe(true); // A1
    }
    if (summary.rows[ROW_ROBBER]?.status === "executed") {
      // A2 0286：红名后菜单可用 + 真实 E 触发搜索动作 + 容器打开并揭示
      const obs = summary.observed.robber ?? {};
      const box = obs.box ?? {};
      expect(Boolean(obs.ok === true && obs.actionSeen === true && obs.action && obs.open?.ok === true
        && obs.boxOpen === true && obs.identity === "criminal"
        && (Number(box.itemCount) > 0 || (box.pending === 0 && Number(box.slotsCount) > 0))),
        `红名劫匪对同一容器应可搜索：菜单 blocked 为空、按 E 进入搜索动作、容器打开（box key city:<id>/container-window-view）并揭示物品（obs=${JSON.stringify(obs).slice(0, 700)}）`).toBe(true); // A2
    }
    if (summary.rows[ROW_THREE]?.status === "executed") {
      // A3 0287 游客端
      expect(Boolean(three287?.civilian?.ok === true && BLOCKED_RE.test(three287?.civilian?.blocked ?? "")
        && three287?.civilian?.domOpen === false && three287?.civilian?.domOption == null
        && three287?.civilian?.opened === false && three287?.civilian?.identityAfter === "civilian"),
        `三身份对照-游客：同容器 blocked 含「${NOTICE.becomeCriminal}」且 DOM prompt 被抑制，按 E 不打开容器且身份仍 civilian（civ=${JSON.stringify(three287?.civilian ?? null)}）`).toBe(true); // A3
      // A4 0287 巡警端：普通货柜入口隐藏（menu null）+ 按 E 无动作/未打开 + ctl.interact 被拒反馈（ack/toast）「不可用」（legacyCsvDiff）
      const pol = three287?.police ?? {};
      const polReject = pol.rejectText ?? [pol.cmd?.ackText, pol.feedbackText].filter(Boolean).join(" | ");
      expect(Boolean(pol.ok === true && pol.before?.identity === "police" && pol.before?.menuModel == null
        && pol.press?.actionSeen !== true && pol.opened === false && pol.after?.boxOpen !== true
        && /不可用|海湾巡警无法使用/.test(polReject)),
        `三身份对照-巡警：普通货柜对巡警交互入口隐藏（menuOf=null、无 prompt），按 E 无动作且容器不打开，ctl.interact 被拒反馈（ack/toast）「${NOTICE.unavailable}」/「${NOTICE.notForPolice}」（pol=${JSON.stringify({ ok: pol.ok, before: pol.before, press: pol.press, cmd: pol.cmd, feedback: pol.feedback, rejectText: pol.rejectText, after: pol.after }).slice(0, 700)}）`).toBe(true); // A4
      // A5 0287 红名端：可搜索打开并揭示
      const cr = three287?.criminal ?? {};
      const boxB = cr.box ?? {};
      expect(Boolean(cr.ok === true && cr.actionSeen === true && cr.action && cr.open?.ok === true && cr.boxOpen === true
        && cr.identity === "criminal" && (Number(boxB.itemCount) > 0 || (boxB.pending === 0 && Number(boxB.slotsCount) > 0))),
        `三身份对照-红名：同容器菜单 blocked 为空、真实 E 触发搜索动作、容器打开并揭示物品（cr=${JSON.stringify(cr).slice(0, 700)}）`).toBe(true); // A5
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
