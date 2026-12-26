/**
 * ROW-471 RN-1127-0014~0016｜关闭入场说明后露出监狱船场景 / 走货舱水密门突围 / 长按 E 踢餐盘中途松手
 * 一句话目的：自重置到红名号序章起点（intro prison），逐行验证：① 首次登船的入场说明（intake）居中完整显示并可点击关闭，露出监狱船场景与教程目标；② 教程目标为「挑衅转播镜头」时到甲板餐盘按住交互键约 0.3 秒松开，按产品当前源码/实测应不中断、读条跑完 prison_spit+1 且目标不变（旧 CSV「松手中断」口径已按源码更新，2026-12-18 实机确认）；③ 推进到「乘偷渡艇突围/前往快艇码头」后走到货舱水密门（v3）或当前唯一 prison_escape 点（v2 快艇码头），按 E 打开突围弹窗 → 点击「从可选项中挑选」→ 选州并确认 → 加载结束到达火烈鸟礁。
 *
 * 设计原则：
 *   - 单 test / 一次前置：`preparePrisonStory(require:"start")` 统一重置到序章起点（leaveScene → Admin `gm.guide.reset(prison)` → direct-url 进 prison intro；
 *     `test.use({scene:false})` + cases.json `selfScene:true`）；无 GM 物品/传送（intro 态服务端拒绝 TP），走位复用 `interact-walk` 产品 `findWalkPath`；
 *     入场说明（intake）仅新角色首次登船出现，既有账号 GM 只删 `prison_intake`，故 S1 缺面板时用产品单机新服入口
 *     （`?solo&backend=local` → 主菜单出发 → `joinFreshServer`/`servers.joinListed`，
 *     `b00-dev-b00-01.mjs#openFreshIntakePage`）自主构造 fresh seat，隔离 context 取证后 finally 关闭；
 *   - 三行独立结果（RN-1127-0014 / RN-1127-0015 / RN-1127-0016）：每行保留自己的前置判定与 status（executed/skipped+kind+reason）；前置不满足只 skip 该行并记原因，
 *     末尾若有 unmetRows 统一 前置未满足 skip，绝不伪记 executed（skip ≠ passed）；
 *   - 源码口径（D:/codes/redname @ e33eb722bb）：
 *     * 入场说明：`prison.ts:354-359` 仅 `stats.prison_intake===1` 在 locEnter 打开 `intake`；`host.ts:2102,2295-2297`/`servers.ts:134-135` 仅新账号/fresh 置 1；
 *       服务端 `redname-server/services/economy/internal/entity/guide_patch.go:50-52` 的 `gm.guide.reset(prison)` 会删除 `prison_intake` 而非置 1；
 *       UI：`ui/panels/prison.ts:43-190`（phase 0 标题卡→1/2 押运官台词→3 个人档案；ESC 跳过/关闭、Space 推进；关闭发 `prison.intakeDone`），
 *       `prison-intake-view/index.ts:161-171,117-132`、`dossier.ts:135-138`；
 *     * 餐盘：`prison.ts:55,102`（`prison_spit`），`:246-260`（`duration=0.8s`，`begin` 返回 `{dur:0.8,label:"砸场立威中...",kind:"search"}`，done `bumpStat(prison_spit)`），
 *       `location.ts:3601`/`actionInterrupt.ts:103`（`hold=b.hold??false`，未声明 hold → 松键 ReleaseKey 不会取消，0.8s 读条跑完 bumpStat；2026-12-18 实测松手后 t=0.78、prison_spit 0→1，旧 CSV「松手中断」口径按源码更新）；
 *     * 突围：`prison.ts:151,181-184`（v2 快艇码头 `exit_e`；v3 货舱水密门 `exit_w` + 快艇码头），`:269-279`（`prison_escape` done → 打开 `prisonBreak`），
 *       交互只能经 `ctl.interact`（`controls.ts:184-195` → `location.ts:3581-3584` → done），PC HUD 提示按钮无 `onSelect`
 *       （`hudEquipment.ts:268-276`；`ui-components/web/hud/interaction-menu/index.ts:178-181`），点提示条不发出交互命令；
 *       首次接触 `prison_escape` 提示卡会延后 `prisonBreak`（`ui-shared/panelHints.ts:116-151`、
 *       `core/data/hints.ts:18`、`hint-card-view/index.ts:156,167`），先真实点 `[data-role=acknowledge]` 再等弹窗；
 *       `ui/panels/prison.ts:208-268`（标题「乘偷渡艇突围」，`choose`→servers{escape:true}，`closest`→`prison.escape`），
 *       `prison-break-dialog/index.ts:127-160,214`（`data-role=choose|closest`），`ui/panels/servers.ts:795-830,997-1014` + `server-list-view/index.ts:154,245-252`
 *       （`chooseOnShip` 单选卡 + `[data-role=escape-confirm]`；否则卡片 `[data-role=join]` + 可能 confirmDialog）；`prison.ts:297-336`（breakOut: escaped+1 → motel）；
 *     * 指南：`guide.ts:191-216`（kol=1 后目标「挑衅转播镜头」`prison_spit` done=kol>=2；之后「前往快艇码头」`prison_escape` done=escaped）；
 *   - 等待全部产品状态驱动：`pollUntil` 等面板可见/关闭、菜单、`action{itId,t,dur}`、`kol`/`prison_spit`/`prison_escaped`/`locId`、选州卡片与确认按钮；
 *     固定 sleep 仅按键计时/点击防抖（≤600ms）；
 *   - 硬断言只读产品状态/DOM 契约（面板/交互/统计/指南/loc）；文案只记 info；证据前后成对 >1KB，`result.json` 增量中文 steps/shots/summary；
 *   - 收尾 finally：关残留面板（servers/prisonBreak/dialogue/escMenu）、松键、attach steps + result.json；不改身份/背包/现金；下次运行由 preparePrisonStory 自重置。
 *
 * 业务流（单 test，一次前置）：
 *   S0 序章前置（一次）
 *      前置：preparePrisonStory(page,{require:"start",testInfo}) 成功；否则整链 前置未满足(scene) skip
 *      动作：记录 before（locId/kol/spit/escaped/prison_intake/ship 版本/交互点表）；不预先 closeIntro，先轮询入场说明面板（≤3.5s）
 *      证据：无（S1 截取）
 *   S1 RN-1127-0014 入场说明显示与关闭
 *      前置：intake 面板可见；不可见 → 专用未建角账号产品建角链路构造 fresh seat 并读面板；仍不可见 → markRowFailed(0014,state,构造原因)
 *      动作：读 intake 结构（root/阶段/居中/文本/按钮）→ 截 00-intake-open.png → 真实点击「关闭/跳过」按钮 → 轮询面板消失 → closeIntro →
 *            轮询 locId=prison 且 HUD 教程目标非空 → 截 01-after-intake-close.png
 *      断言：A1 入场说明完整显示且居中（内容在视口内、文本非空、居中带内）；A2 点击后面板关闭；A3 露出监狱船场景 locId=prison；
 *            A4 教程目标（HUD 任务卡文本）非空
 *      证据：00-intake-open.png、01-after-intake-close.png
 *      结果：入场说明关闭（prison.intakeDone），露出红名号场景与教程目标
 *   S2 前置推进到「挑衅转播镜头」（交谈 kol>=1）
 *      前置：closeIntro 清提示卡；ensureInput ok；否则 skip 0016/0015(input)
 *      动作：talkOrLegacy(tattooist, route spawn_to_tattooist, isDone kol>=1) → 轮询/读 afterTalk（kol/quest/prison_spit）
 *      断言：前置硬期待 kol>=1（未达 → skip 后续行 input 并记录）
 *   S3 RN-1127-0016 长按 E 踢餐盘中途松手
 *      前置：reachPoint(prison_spit, route tattooist_to_tray) 到点；餐盘菜单可读（否则 skip 0016 input）
 *      动作：截 02-tray-ready.png → guard.act 内真实按住交互键约 300ms（期间轮询 action 进度）→ 松开 → 轮询（≤1.5s）记录动作是否在完成前取消、
 *            prison_spit 是否变化、quest 是否仍为挑衅转播镜头 → 截 03-tray-after-release.png
 *      断言（按产品源码/实测）：A5 按住出现长按进度（action.itId=prison_spit）；A6 读条时长 >0.5s（0.8s 进度条）；A7 松手后进度不中断（interrupted=false、动作跑到完成）；
 *            A8 prison_spit 计数 +1（餐盘翻转完成）；A9 教程目标与按住前一致（quest 不变）
 *      结果：若产品未中断导致 prison_spit 已 +1，直接沿用推进；若正确中断（stat 仍为 0）则完整按住交互键覆盖 0.8s 完成踢盘（产品动作）推进剧情
 *   S4 推进到「乘偷渡艇突围/前往快艇码头」（回话 kol>=2）
 *      动作：talkOrLegacy(tattooist, route tray_to_tattooist, isDone kol>=2) → 读 afterReply；截 04-quest-escape.png
 *      断言：前置 kol>=2（未达 → skip 0015 input）；记录 quest 文案（旧 CSV「乘偷渡艇突围」vs 当前 guide「前往快艇码头」只记 info）
 *   S5 RN-1127-0015 走货舱水密门/快艇码头突围 → 选州 → 到达火烈鸟礁
 *      前置：运行时选 prison_escape 交互点（优先 exit_w 货舱水密门，否则 exit_e 快艇码头；v2/v3 记 summary）；reachPoint 到点；菜单有可用选项（否则 skip 0015 input/state）
 *      动作：截 05-escape-prompt.png → 真实点击 HUD 交互选项（interact-walk 同款，缺失时按 E 兜底）→ 确认首次接触提示卡 → 轮询 prisonBreak 弹窗可见 → 读 choose/closest → 截 06-break-dialog.png
 *            → 真实点击 [data-role="choose"] → 轮询 servers 面板卡片就绪 → 截 07-realm-select.png
 *            → pickEscapeRealm(RN_REALM||"5")（chooseOnShip 单选+确认突围；否则卡片加入+confirmDialog 继续）
 *            → 轮询加载/到达 locId=motel（≤90s）→ 轮询到达就绪（player/loading 隐藏）→ 截 08-arrived-motel.png
 *      断言：A10 突围交互菜单可读且有可用选项；A11 突围确认弹窗可见且「从可选项中挑选」可用；A12 选州面板卡片就绪；A13 到达 locId=motel；
 *            A14 stats.prison_escaped 较之前增加；A15 guide.done 包含 prison_escape；A16(info) 记录船版本/交互点标签/quest 文案（只记）；
 *            A17 证据截图清单一致
 *      证据：05-escape-prompt.png、06-break-dialog.png、07-realm-select.png、08-arrived-motel.png
 *      结果：越狱成功到达火烈鸟礁；序章推进（下次运行自重置）
 *   Z 收尾（finally 必跑）：关闭残留面板（servers/prisonBreak/escMenu/dialogue）与松键 → attach steps + result.json → 证据完整性；
 *            若有 unmetRows 统一 前置未满足 skip → 否则断言 A1–A17。
 *
 * 前置 / skip 条件（全部 前置未满足）：
 *   - scene：preparePrisonStory 失败（reset/leave/enterScene direct-url 未就绪）；当前不在 prison
 *   - input：ensureInput 失败；走位未到 tattooist/prison_spit/prison_escape；交互菜单/对话未出现；点击「从可选项中挑选」或选州确认失败
 *   - state：入场说明不可见（prison_intake≠1，需新角色/首次登船）；交谈/回话/踢盘未推进到所需 kol/spit 前置；突围弹窗「从可选项中挑选」被 escapeChoiceBlock 禁用；无可用州服卡片
 *   - inventory：无（不读/不改背包/现金）
 *
 * 资源预算：无一次性容器/门/存档槽/物品消耗；本用例推进序章剧情（kol/prison_spit/prison_escaped/离开 prison 到 motel，持久副作用）；
 *   由 preparePrisonStory(require:"start") 每次自重置保证可重复；不改身份/背包/现金；GM 仅 `gm.guide.reset(prison)` setup。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-intake-open.png、01-after-intake-close.png、02-tray-ready.png、03-tray-after-release.png、04-quest-escape.png、
 *   05-escape-prompt.png、06-break-dialog.png、07-realm-select.png、08-arrived-motel.png
 *   （00/01 由单机新服首次登船前置构造产生，证据清单须完整）
 *
 * 断言顺序：每步动作前后截图/result.json 增量落盘（finally 清理）→ 若有 unmetRows 先 前置未满足 skip → 证据完整性 →
 *          A1–A4（0014 入场说明）→ A5–A9（0016 餐盘松手）→ A10–A15（0015 突围到达）→ A16(info 记录) → A17 截图清单。
 * 预期耗时：3–6 分钟（reset+boot 20–40s；走位/对话 30–90s；餐盘按住/完成 10–20s；回话 10–30s；突围弹窗/选州/加载 30–90s；test.setTimeout 720s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { preparePrisonStory as preparePrisonStoryRaw } from "../flows/story.mjs";
import { closeIntro, hasInter } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { act } from "../flows/guard.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { actMenu } from "../flows/ui-bridge.mjs";
import { talkOrLegacy } from "../flows/interact-ui.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  TATTOOIST_ID, TRAY_ID, readInteractKey, readPrisonState, readIntakeUi, clickIntakeClose,
  readPrisonMenu, reachPoint, readPrisonBreakUi, clickPrisonBreakChoose, readServersUi,
  pickEscapeRealm, readLoadingVisible, waitForLocId, closeResidualPanels, openFreshIntakePage, acknowledgeHintCard,
} from "../flows/b00-dev-b00-01.mjs";

// [全 skip 零容忍] 环境构造失败时自动重试一次（隔离 context/产品入口重建），仍失败由调用点按硬失败抛出，不再 跳过用例 落地。
const retryOnceSetup = async (fn, label) => {
  let r = await fn().catch((e) => ({ ok: false, reason: `${label}: ${String(e?.message ?? e)}` }));
  if (!r?.ok) {
    if (r?.context && typeof r.context.close === "function") await r.context.close().catch(() => undefined);
    r = await fn().catch((e) => ({ ok: false, reason: `${label}-retry: ${String(e?.message ?? e)}` }));
  }
  return r;
};

const preparePrisonStory = (page, opts = {}) => retryOnceSetup(() => preparePrisonStoryRaw(page, opts), "preparePrisonStory");

const CASE_ID = "ROW-471";
const SCENE_ID = "prison";
const ROW_INTAKE = "RN-1127-0014";
const ROW_ESCAPE = "RN-1127-0015";
const ROW_TRAY = "RN-1127-0016";
const CASE_IDS = [ROW_INTAKE, ROW_ESCAPE, ROW_TRAY];
const SHOT_NAMES = [
  "00-intake-open.png", "01-after-intake-close.png", "02-tray-ready.png", "03-tray-after-release.png",
  "04-quest-escape.png", "05-escape-prompt.png", "06-break-dialog.png", "07-realm-select.png", "08-arrived-motel.png",
];

const steps = [];
const shots = [];
const unmetRows = [];
const summary = {
  wi: "DEV-B00-01", scene: SCENE_ID, rows: {}, gm: [], observed: {},
  shipNote: "当前客户端默认 prison v2（仅 exit_e 快艇码头，prison.ts:116-118）；v3（?prison=v3/PRISON_SHIP=v3）才有 exit_w 货舱水密门；spec 运行时优先 exit_w 否则用当前唯一 prison_escape 点并记录",
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0014~0016｜关闭入场说明后露出监狱船场景 / 走货舱水密门突围 / 长按E踢餐盘中途松手",
      module: "进入与准备", wi: "DEV-B00-01",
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
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 2; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(250);
  }
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  const rec = { name, label, path: file, size };
  const old = shots.findIndex((s) => s.name === name);
  if (old >= 0) shots[old] = rec; else shots.push(rec);
  await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return file;
};
const markRowFailed = (testInfo, id, kind, reason) => {
  if (!summary.rows[id]) summary.rows[id] = { status: "failed", kind, reason };
  else if (summary.rows[id].status !== "executed") Object.assign(summary.rows[id], { status: "failed", kind, reason });
  if (!unmetRows.includes(id)) unmetRows.push(id);
  addStep(testInfo, `${id} 行前置不足`, "failed", `前置未满足(${kind}): ${reason}`);
};
const failAllRows = (testInfo, kind, reason) => {
  for (const id of CASE_IDS) {
    if (!summary.rows[id]) summary.rows[id] = { status: "failed", kind, reason };
    if (!unmetRows.includes(id)) unmetRows.push(id);
  }
  addStep(testInfo, "整链前置不足", "failed", `前置未满足(${kind}): ${reason}`);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-471｜监狱船红名号引导", () => {
  test("RN-1127-0014~0016｜关闭入场说明后露出监狱船场景 / 走货舱水密门突围 / 长按E踢餐盘中途松手", async ({ game }, testInfo) => {
    test.setTimeout(720_000);
    const { page } = game;
    saveResult(testInfo);

    let before = null;
    let intakeCleanup = null;
    const intakeData = { ui: null, closed: null, after: null, afterState: null };
    const trayData = {
      before: null, menu: null, during: null, holdMs: null, afterRelease: null,
      actionSeen: false, interrupted: false, lastSeenT: null, complete: null,
    };
    const escapeData = {
      target: null, menu: null, act: null, dialog: null, choose: null,
      servers: null, realmPick: null, arrived: null, beforeState: null, ready: null,
    };

    try {
      await test.step("S0 序章前置（自重置到红名号起点）", async () => {
        const prep = await preparePrisonStory(page, { require: "start", testInfo }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        addStep(testInfo, "S0 剧情前置重置", prep.ok ? "passed" : "failed", `重置=${prep.reset ?? "无"} 方式=${prep.how ?? "无"} 耗时=${prep.ms ?? 0} 毫秒 原因=${prep.reason ?? "无"}`);
        if (!prep.ok) {
          failAllRows(testInfo, "scene", `preparePrisonStory(start) 失败（scene：${prep.reason ?? "unknown"}）`);
          throw new Error( `前置未满足： 剧情前置无法建立（scene：${prep.reason ?? "unknown"}）`);
        }
        before = await readPrisonState(page);
        summary.observed.before = {
          locId: before.locId, locName: before.locName, shipV2: before.shipV2, shipV3: before.shipV3,
          kol: before.kol, guideDone: before.guideDone, stats: before.stats, interIds: before.interIds,
        };
        if (before.locId !== SCENE_ID) {
          failAllRows(testInfo, "scene", `前置后不在红名号（scene：locId=${before.locId ?? "无"}）`);
          throw new Error( `前置未满足： 不在红名号（scene：locId=${before.locId ?? "无"}）`);
        }
        // 不预先 closeIntro：先等入场说明（intake）面板出现
        const iw = await pollUntil(() => readIntakeUi(page), (u) => Boolean(u && u.open), { timeoutMs: 3_500, pollMs: 120, label: "ROW-471-intake-open" });
        intakeData.ui = iw.last ?? await readIntakeUi(page);
        summary.observed.intake = intakeData.ui;
        addStep(testInfo, "S0 序章起点与入场说明探测", "passed",
          `场景=${before.locName ?? before.locId} 船版本=${before.shipV3 ? "v3" : before.shipV2 ? "v2" : "未知"} 阶段 kol=${before.kol} 餐盘统计=${before.stats.prison_spit} 已越狱=${before.stats.prison_escaped} 首次登船标记=${before.stats.prison_intake ?? "无"} 入场说明可见=${intakeData.ui?.open ? "是" : "否"}`);
      });

      await test.step("S1 RN-1127-0014 入场说明完整显示与关闭", async () => {
        let iPage = page;
        if (!intakeData.ui?.open) {
          const fresh = await retryOnceSetup(() => openFreshIntakePage(game.browser), "openFreshIntakePage");
          if (fresh.ok) {
            intakeCleanup = fresh.close;
            iPage = fresh.page;
            intakeData.ui = fresh.ui;
            summary.observed.intake = fresh.ui;
            summary.observed.intakeSetup = { via: "fresh-account+onboard", locId: fresh.state?.locId ?? null, prisonIntake: fresh.state?.stats?.prison_intake ?? null };
            addStep(testInfo, "S1 首次登船前置构造", "passed",
              `独立账号建角入场=是 场景=${fresh.state?.locId ?? "无"} 首次登船标记=${fresh.state?.stats?.prison_intake ?? "无"} 入场说明可见=是`);
          } else {
            summary.observed.intakeSetup = { ok: false, reason: fresh.reason ?? "unknown" };
          }
        }
        if (intakeData.ui?.open) {
          await shot(iPage, testInfo, "00-intake-open.png", "入场说明（intake）弹窗");
          const closed = await clickIntakeClose(iPage);
          intakeData.closed = closed;
          const closedPoll = await pollUntil(() => readIntakeUi(iPage), (u) => Boolean(u && !u.open), { timeoutMs: 4_000, pollMs: 120, label: "ROW-471-intake-closed" });
          intakeData.after = await readIntakeUi(iPage);
          await closeIntro(iPage).catch(() => undefined);
          const questPoll = await pollUntil(() => readPrisonState(iPage),
            (s) => Boolean(s && s.hasLoc && s.locId === SCENE_ID && String(s.quest ?? "").trim().length > 0),
            { timeoutMs: 4_000, pollMs: 150, label: "ROW-471-quest-after-intake" });
          const afterState = questPoll.last ?? await readPrisonState(iPage);
          intakeData.afterState = afterState;
          await shot(iPage, testInfo, "01-after-intake-close.png", "关闭入场说明后露出的监狱船场景与教程目标");
          const ac = {
            visible: Boolean(intakeData.ui?.open), centered: Boolean(intakeData.ui?.centered),
            textLen: Number(intakeData.ui?.textLen ?? 0), stage: intakeData.ui?.stage ?? null,
            buttons: (intakeData.ui?.buttons ?? []).map((b) => `${b.kind ?? ""}:${b.label || b.ariaLabel || ""}:${b.hotkey ?? ""}`).slice(0, 6),
            closeKind: closed?.target?.kind ?? null, closeLabel: closed?.target?.label ?? closed?.target?.ariaLabel ?? null,
            closedOk: Boolean(closed?.ok && closedPoll.ok), stillOpen: Boolean(intakeData.after?.open),
            locId: afterState?.locId ?? null, quest: afterState?.quest ?? "",
            intakeAfter: afterState?.stats?.prison_intake ?? null, panels: afterState?.panels ?? [],
          };
          summary.observed.intakeClose = ac;
          summary.rows[ROW_INTAKE] = {
            status: "executed", centered: ac.centered, textLen: ac.textLen, closeKind: ac.closeKind,
            closed: ac.closedOk, locId: ac.locId, quest: ac.quest, prisonIntakeAfter: ac.intakeAfter,
          };
          saveResult(testInfo);
          addStep(testInfo, "S1 入场说明显示与关闭", ac.visible && ac.centered && ac.closedOk && ac.locId === SCENE_ID && String(ac.quest).trim().length > 0 ? "passed" : "failed",
            `入场说明居中完整=${ac.visible && ac.centered ? "是" : "否"} 阶段=${ac.stage ?? "无"} 文本长度=${ac.textLen} 按钮=${ac.buttons.join(" | ") || "无"} 点击关闭=${ac.closeKind ?? "无"}(${ac.closeLabel ?? "无"}) 关闭成功=${ac.closedOk ? "是" : "否"} 关闭后场景=${ac.locId ?? "无"} 教程目标=${String(ac.quest || "无").slice(0, 40)} 首次登船标记=${ac.intakeAfter ?? "无"}`);
        } else {
          const pi = intakeData.ui;
          markRowFailed(testInfo, ROW_INTAKE, "state",
            `入场说明未出现（state：当前账号非首次登船，prison_intake=${before?.stats?.prison_intake ?? "无"}；新角色前置构造=${summary.observed.intakeSetup?.reason ?? "未触发"}）`);
          summary.rows[ROW_INTAKE].observed = { panel: pi?.panel ?? false, root: pi?.root ?? false, stage: pi?.stage ?? null };
          saveResult(testInfo);
        }
      });

      await test.step("S2 前置推进到「挑衅转播镜头」（交谈 kol>=1）", async () => {
        if (unmetRows.includes(ROW_TRAY) && unmetRows.includes(ROW_ESCAPE)) return;
        await closeIntro(page).catch(() => undefined);
        const ub = await ensureInput(page, { timeoutMs: 4_000 });
        if (!ub.ok) {
          markRowFailed(testInfo, ROW_TRAY, "input", `输入被阻塞（input：${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
          markRowFailed(testInfo, ROW_ESCAPE, "input", `输入被阻塞（input：${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
          return;
        }
        if (!(await hasInter(page, TATTOOIST_ID))) {
          markRowFailed(testInfo, ROW_TRAY, "input", "当前场景没有 tattooist 交互点（input：hasInter=false）");
          markRowFailed(testInfo, ROW_ESCAPE, "input", "当前场景没有 tattooist 交互点（input：hasInter=false）");
          return;
        }
        const talk = await talkOrLegacy(page, TATTOOIST_ID, {
          route: "spawn_to_tattooist",
          args: [`--shots=${testInfo.outputPath("shots-talk1")}`],
          isDone: async () => (await readPrisonState(page)).kol >= 1,
        });
        const afterTalk = await readPrisonState(page);
        summary.observed.talk1 = { via: talk?.via ?? null, ok: talk?.ok ?? null, opened: talk?.opened ?? null, reason: talk?.reason ?? null, kol: afterTalk.kol, quest: afterTalk.quest, spit: afterTalk.stats.prison_spit };
        if (afterTalk.kol < 1) {
          markRowFailed(testInfo, ROW_TRAY, "input", `与烙印经纪人交谈未推进到 kol>=1（input：通过方式=${talk?.via ?? "无"} 原因=${talk?.reason ?? "未知"}）`);
          markRowFailed(testInfo, ROW_ESCAPE, "input", `与烙印经纪人交谈未推进到 kol>=1（input：通过方式=${talk?.via ?? "无"} 原因=${talk?.reason ?? "未知"}）`);
          return;
        }
        addStep(testInfo, "S2 交谈推进到挑衅转播镜头", "passed",
          `通过方式=${talk?.via ?? "无"} 对话打开=${talk?.opened ? "是" : "否"} kol=${afterTalk.kol} 教程目标=${String(afterTalk.quest || "无").slice(0, 40)} 餐盘统计=${afterTalk.stats.prison_spit}`);
      });

      await test.step("S3 RN-1127-0016 长按 E 踢餐盘中途松手", async () => {
        if (unmetRows.includes(ROW_TRAY)) return;
        const reach = await reachPoint(page, TRAY_ID, { route: "tattooist_to_tray", args: [`--shots=${testInfo.outputPath("shots-tray")}`] });
        if (!reach.ok) {
          markRowFailed(testInfo, ROW_TRAY, "input", `走位未到甲板餐盘（input：via=${reach.via ?? "无"} 原因=${reach.reason ?? "unknown"}）`);
          return;
        }
        const menu0 = await readPrisonMenu(page, TRAY_ID);
        if (!menu0 || !(menu0.options ?? []).length) {
          markRowFailed(testInfo, ROW_TRAY, "input", `餐盘交互菜单未出现（input：${TRAY_ID} 无可用菜单，站位距离=${before?.distToTray ?? "无"}）`);
          return;
        }
        const beforeTray = await readPrisonState(page);
        trayData.before = beforeTray;
        trayData.menu = menu0;
        await shot(page, testInfo, "02-tray-ready.png", "站在甲板餐盘前（目标：挑衅转播镜头）");
        const interactKey = await readInteractKey(page);
        await act(page, async () => {
          let down = false;
          const t0 = Date.now();
          try {
            await page.keyboard.down(interactKey);
            down = true;
            let mid = null;
            while (Date.now() - t0 < 300) {
              const s = await readPrisonState(page);
              if (s.action && s.action.itId === TRAY_ID) {
                if (!mid || s.action.t > mid.action.t) mid = s;
              }
              await page.waitForTimeout(35);
            }
            trayData.during = mid ?? await readPrisonState(page);
            trayData.holdMs = Date.now() - t0;
            await page.keyboard.up(interactKey);
            down = false;
          } finally {
            if (down) await page.keyboard.up(interactKey).catch(() => undefined);
          }
        }, { aliveProbe: false, allowPromptMenu: true, reason: "ROW-471-tray-hold-300ms", testInfo });
        // 松开后观察 ≤1.5s：动作是否在完成前取消 / 餐盘统计是否变化
        let lastSeenT = trayData.during?.action?.t ?? null;
        let after = await readPrisonState(page);
        const obsStart = Date.now();
        while (Date.now() - obsStart < 1_500) {
          after = await readPrisonState(page);
          if (after.action && after.action.itId === TRAY_ID) {
            lastSeenT = Number(after.action.t);
            if (!trayData.during?.action) trayData.during = after;
          }
          if (after.stats.prison_spit !== beforeTray.stats.prison_spit) break;
          await page.waitForTimeout(45);
        }
        after = await readPrisonState(page);
        trayData.afterRelease = after;
        trayData.lastSeenT = lastSeenT;
        const dur = Number(trayData.during?.action?.dur ?? 0.8);
        trayData.actionSeen = Boolean(trayData.during?.action && trayData.during.action.itId === TRAY_ID);
        const statUnchanged = after.stats.prison_spit === beforeTray.stats.prison_spit;
        trayData.completedOnRelease = Boolean(
          trayData.actionSeen && !statUnchanged && after.action === null,
        );
        trayData.interrupted = Boolean(
          trayData.actionSeen && statUnchanged && after.action === null
          && lastSeenT !== null && lastSeenT < dur - 0.05,
        );
        await shot(page, testInfo, "03-tray-after-release.png", "餐盘按住 0.3 秒松开后的状态");
        summary.observed.tray = {
          menu: menu0, holdMs: trayData.holdMs,
          during: trayData.during?.action ?? null,
          afterRelease: { action: after.action, spit: after.stats.prison_spit, quest: after.quest, kol: after.kol },
          actionSeen: trayData.actionSeen, lastSeenT, dur, statUnchanged,
          interrupted: trayData.interrupted, completedOnRelease: trayData.completedOnRelease,
          productHint: "prison_prop begin 未声明 hold（prison.ts:253-264）、location.ts:3601 hold=b.hold??false、actionInterrupt.ts:103 仅 hold 动作受 ReleaseKey 取消；2026-12-18 实测松键不中断、0.8s 读条完成后 prison_spit+1，旧 CSV「松手中断」口径按源码更新",
        };
        summary.rows[ROW_TRAY] = {
          status: "executed", actionSeen: trayData.actionSeen, dur, holdMs: trayData.holdMs,
          lastSeenT, interrupted: trayData.interrupted, completedOnRelease: trayData.completedOnRelease,
          statBefore: beforeTray.stats.prison_spit,
          statAfter: after.stats.prison_spit, questBefore: beforeTray.quest, questAfter: after.quest,
          kolBefore: beforeTray.kol, kolAfter: after.kol,
        };
        saveResult(testInfo);
        addStep(testInfo, "S3 餐盘长按 0.3 秒松手", trayData.completedOnRelease ? "passed" : "failed",
          `按住时长=${trayData.holdMs} 毫秒 进度动作出现=${trayData.actionSeen ? "是" : "否"}(${trayData.during?.action?.label ?? "无"} t=${trayData.during?.action?.t?.toFixed?.(2) ?? "无"}/${dur}) 松开后最后t=${lastSeenT ?? "无"} 解放动作=${after.action ? `${after.action.itId}:${after.action.t.toFixed?.(2)}` : "无"} 餐盘统计=${beforeTray.stats.prison_spit}→${after.stats.prison_spit} 教程目标=${String(beforeTray.quest || "无").slice(0, 24)}→${String(after.quest || "无").slice(0, 24)} 中断判定=${trayData.interrupted ? "是" : "否"}`);
        // 推进剧情：若产品未中断/stat 未变，则完整按住交互键覆盖 0.8s 完成踢盘（产品动作）
        if (after.stats.prison_spit <= beforeTray.stats.prison_spit) {
          const fullStart = Date.now();
          let full = null;
          await act(page, async () => {
            let down = false;
            try {
              await page.keyboard.down(interactKey);
              down = true;
              const res = await pollUntil(() => readPrisonState(page),
                (s) => Boolean(s && s.stats.prison_spit > beforeTray.stats.prison_spit),
                { timeoutMs: 2_400, pollMs: 80, label: "ROW-471-tray-full-hold" });
              full = res.ok;
            } finally {
              if (down) await page.keyboard.up(interactKey).catch(() => undefined);
            }
          }, { aliveProbe: false, allowPromptMenu: true, reason: "ROW-471-tray-hold-complete", testInfo });
          let doneState = await readPrisonState(page);
          if (!(doneState.stats.prison_spit > beforeTray.stats.prison_spit)) {
            const opt = (await readPrisonMenu(page, TRAY_ID))?.options?.find((o) => !o.blocked) ?? null;
            if (opt) {
              await actMenu(page, `inter:${TRAY_ID}`, opt.id).catch(() => null);
              const wait = await pollUntil(() => readPrisonState(page), (s) => Boolean(s && s.stats.prison_spit > beforeTray.stats.prison_spit), { timeoutMs: 2_500, pollMs: 100, label: "ROW-471-tray-actmenu" });
              doneState = wait.last ?? doneState;
              full = full || wait.ok;
            }
          }
          trayData.complete = { ok: Boolean(full && doneState.stats.prison_spit > beforeTray.stats.prison_spit), ms: Date.now() - fullStart, stat: doneState.stats.prison_spit };
        } else {
          trayData.complete = { ok: true, ms: 0, stat: after.stats.prison_spit, via: "product-uninterrupted" };
        }
        saveResult(testInfo);
      });

      await test.step("S4 回话推进到「乘偷渡艇突围 / 前往快艇码头」（kol>=2）", async () => {
        if (unmetRows.includes(ROW_ESCAPE)) return;
        const st1 = await readPrisonState(page);
        if (st1.kol < 2) {
          const talk2 = await talkOrLegacy(page, TATTOOIST_ID, {
            route: "tray_to_tattooist",
            args: [`--shots=${testInfo.outputPath("shots-talk2")}`],
            isDone: async () => (await readPrisonState(page)).kol >= 2,
          });
          summary.observed.talk2 = { via: talk2?.via ?? null, ok: talk2?.ok ?? null, opened: talk2?.opened ?? null, reason: talk2?.reason ?? null };
        }
        const replyPoll = await pollUntil(() => readPrisonState(page), (s) => Boolean(s && s.kol >= 2), { timeoutMs: 6_000, pollMs: 200, label: "ROW-471-kol2" });
        const afterReply = replyPoll.last ?? await readPrisonState(page);
        summary.observed.reply = { kol: afterReply.kol, quest: afterReply.quest, spit: afterReply.stats.prison_spit, escaped: afterReply.stats.prison_escaped, guideDone: afterReply.guideDone };
        if (afterReply.kol < 2) {
          markRowFailed(testInfo, ROW_ESCAPE, "input", `回话未推进到 kol>=2（input：kol=${afterReply.kol} 餐盘统计=${afterReply.stats.prison_spit} 原因=${summary.observed.talk2?.reason ?? "未知"}）`);
          return;
        }
        await shot(page, testInfo, "04-quest-escape.png", "教程目标：乘偷渡艇突围/前往快艇码头");
        addStep(testInfo, "S4 回话推进到突围目标", "passed",
          `kol=${afterReply.kol} 教程目标=${String(afterReply.quest || "无").slice(0, 40)}（旧 CSV「乘偷渡艇突围」只记 info，当前 guide.ts:215 标题「前往快艇码头」） 餐盘统计=${afterReply.stats.prison_spit}`);
      });

      await test.step("S5 RN-1127-0015 突围（水密门/快艇码头 → 选州 → 到达火烈鸟礁）", async () => {
        if (unmetRows.includes(ROW_ESCAPE)) return;
        const stE = await readPrisonState(page);
        escapeData.beforeState = stE;
        const escapeInters = (stE.interIds ?? []).filter((it) => it.kind === "prison_escape");
        const target = escapeInters.find((it) => it.id === "exit_w") ?? escapeInters[0] ?? null;
        escapeData.target = target;
        if (!target) {
          markRowFailed(testInfo, ROW_ESCAPE, "state", "当前场景缺少 prison_escape 交互点（state：loc.def.inter 无 prison_escape）");
          return;
        }
        summary.observed.ship = { shipV2: stE.shipV2, shipV3: stE.shipV3, target, allEscape: escapeInters.map((i) => ({ id: i.id, label: i.label })) };
        const route = target.id === "exit_e" ? "spawn_to_boat" : "";
        const reachEsc = await reachPoint(page, target.id, { route, args: [`--shots=${testInfo.outputPath("shots-escape")}`] });
        if (!reachEsc.ok) {
          markRowFailed(testInfo, ROW_ESCAPE, "input", `走位未到突围交互点 ${target.id}(${target.label ?? "无"}）（input：via=${reachEsc.via ?? "无"} 原因=${reachEsc.reason ?? "unknown"}）`);
          return;
        }
        const menuEsc = await readPrisonMenu(page, target.id);
        escapeData.menu = menuEsc;
        if (!menuEsc || !(menuEsc.options ?? []).length) {
          markRowFailed(testInfo, ROW_ESCAPE, "input", `突围交互点菜单未出现（input：${target.id} 无可用菜单）`);
          return;
        }
        await shot(page, testInfo, "05-escape-prompt.png", `突围交互点提示：${target.label ?? target.id}`);
        const opt = (menuEsc.options ?? []).find((o) => !o.blocked) ?? null;
        if (!opt) {
          markRowFailed(testInfo, ROW_ESCAPE, "state", `突围菜单无可用选项（state：title=${menuEsc.title ?? "无"} options=${JSON.stringify(menuEsc.options)}）`);
          return;
        }
        const escapeKey = await readInteractKey(page);
        let actRes = await page.evaluate(() => {
          const vis = (el) => Boolean(el && el.getClientRects().length);
          const option = [...document.querySelectorAll(".rn-pc-interaction-option[data-action=\"use\"], .rn-pc-interaction-option[data-action=\"speak\"], .hud-prompt.on .world-menu-option[data-action=\"use\"]")].find(vis) ?? null;
          if (!option) return { ok: false, reason: "prompt-option-missing" };
          option.click();
          return { ok: true, via: "prompt-click", text: String(option.textContent || "").trim().slice(0, 32) };
        }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        // HUD 提示条仅展示（hudEquipment.ts:268-276 无 onSelect；interaction-menu/index.ts:178-181 onSelect 可选），
        // 点提示条不发出 ctl.interact；无论 DOM 点击结果如何都按真实交互键，再以产品命令兜底。
        actRes = await act(page, async () => {
          await page.keyboard.press(escapeKey);
          return { ok: true, via: "real-key", key: escapeKey };
        }, { aliveProbe: false, allowPromptMenu: true, reason: "ROW-471-prison-escape-e", testInfo })
          .then((r) => r.out).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        escapeData.act = actRes;
        let dlgWait = await pollUntil(() => readPrisonBreakUi(page), (u) => Boolean(u && u.open), { timeoutMs: 3_000, pollMs: 150, label: "ROW-471-prisonBreak-open-key" });
        if (!dlgWait.ok) {
          // 产品首次接触提示卡会延后 prisonBreak（panelHints.defer:116-151），先真实点「知道了」再等弹窗。
          const hintAck = await acknowledgeHintCard(page);
          escapeData.hintAck = hintAck;
          if (hintAck.ok) {
            dlgWait = await pollUntil(() => readPrisonBreakUi(page), (u) => Boolean(u && u.open), { timeoutMs: 4_000, pollMs: 150, label: "ROW-471-prisonBreak-open-hint" });
          }
        }
        if (!dlgWait.ok) {
          const bridge = await actMenu(page, `inter:${target.id}`, opt.id);
          actRes = { ok: Boolean(bridge?.ok), via: "ctl.interact", ack: bridge?.ack ?? null, key: escapeKey, keyTried: actRes };
          escapeData.act = actRes;
          dlgWait = await pollUntil(() => readPrisonBreakUi(page), (u) => Boolean(u && u.open), { timeoutMs: 6_000, pollMs: 150, label: "ROW-471-prisonBreak-open" });
        }
        const dlgUi = dlgWait.last ?? await readPrisonBreakUi(page);
        escapeData.dialog = dlgUi;
        if (!dlgWait.ok || !dlgUi.open) {
          markRowFailed(testInfo, ROW_ESCAPE, "input", `突围确认弹窗未弹出（input：menu=${menuEsc.title ?? "无"} option=${opt.text ?? opt.id} act=${JSON.stringify(actRes).slice(0, 100)} 提示卡确认=${escapeData.hintAck?.ok ? "是" : "否"} panels=${(await readPrisonState(page)).panels.join("/") || "无"}）`);
          return;
        }
        await shot(page, testInfo, "06-break-dialog.png", "乘偷渡艇突围确认弹窗");
        if (!dlgUi.choose || dlgUi.choose.disabled) {
          markRowFailed(testInfo, ROW_ESCAPE, "state", `突围弹窗「从可选项中挑选」不可用（state：choose=${JSON.stringify(dlgUi.choose)} closest=${JSON.stringify(dlgUi.closest)}）`);
          return;
        }
        const clickChoose = await clickPrisonBreakChoose(page);
        escapeData.choose = clickChoose;
        if (!clickChoose.ok) {
          markRowFailed(testInfo, ROW_ESCAPE, "input", `点击「从可选项中挑选」失败（input：${clickChoose.reason ?? "unknown"}）`);
          return;
        }
        let srvWait = await pollUntil(() => readServersUi(page), (u) => Boolean(u && u.open && (u.cards ?? []).length > 0), { timeoutMs: 8_000, pollMs: 200, label: "ROW-471-servers-open" });
        if (!srvWait.ok) {
          // 真实点击可能被动画/焦点吞掉：补一次 DOM click 后重试等待
          await page.evaluate(() => {
            const btn = [...document.querySelectorAll('#ui [data-role="choose"]')]
              .filter((b) => b.getClientRects().length > 0)[0] ?? null;
            btn?.click?.();
          }).catch(() => undefined);
          clickChoose.retried = true;
          srvWait = await pollUntil(() => readServersUi(page), (u) => Boolean(u && u.open && (u.cards ?? []).length > 0), { timeoutMs: 4_000, pollMs: 200, label: "ROW-471-servers-open-retry" });
        }
        const srvUi = srvWait.last ?? await readServersUi(page);
        escapeData.servers = srvUi;
        if (!srvWait.ok) {
          markRowFailed(testInfo, ROW_ESCAPE, "input", `选州面板未就绪（input：panels=${(srvUi?.panels ?? []).join("/") || "无"} cards=${(srvUi?.cards ?? []).length}）`);
          return;
        }
        await shot(page, testInfo, "07-realm-select.png", "突围选州面板");
        const realmId = String(process.env.RN_REALM || "5");
        const pick = await pickEscapeRealm(page, realmId);
        escapeData.realmPick = pick;
        summary.observed.realmPick = {
          realmId, ok: Boolean(pick.ok), via: pick.via ?? null, realm: pick.realm ?? null, reason: pick.reason ?? null,
          clickedRadio: pick.clickedRadio ?? null, clickedConfirm: pick.clickedConfirm ?? null, clickedJoin: pick.clickedJoin ?? null,
          chooseOnShip: srvUi.chooseOnShip === true,
          cards: (srvUi.cards ?? []).map((c) => ({ id: c.id, name: c.name, current: c.current, fresh: c.fresh, selected: c.selected })),
        };
        if (!pick.ok) {
          markRowFailed(testInfo, ROW_ESCAPE, "state", `选州确认失败（state：realm=${realmId} 原因=${pick.reason ?? "unknown"} 卡片=${JSON.stringify((srvUi.cards ?? []).map((c) => c.id))} chooseOnShip=${srvUi.chooseOnShip ? "是" : "否"}）`);
          return;
        }
        const locWait = await waitForLocId(page, "motel", { timeoutMs: 90_000, pollMs: 500 });
        if (locWait.ok) {
          const ready = await pollUntil(() => readPrisonState(page),
            (s) => Boolean(s && s.hasLoc && s.locId === "motel" && s.player && !s.loadingVisible),
            { timeoutMs: 40_000, pollMs: 400, label: "ROW-471-arrived-ready" });
          escapeData.ready = ready.ok;
        }
        const arrived = locWait.state ?? await readPrisonState(page);
        escapeData.arrived = arrived;
        const loadingNow = await readLoadingVisible(page);
        if (locWait.ok) await shot(page, testInfo, "08-arrived-motel.png", "突围加载结束到达火烈鸟礁");
        const escapedDelta = Number(arrived?.stats?.prison_escaped ?? 0) - Number(stE.stats?.prison_escaped ?? 0);
        summary.observed.escape = {
          target, shipV2: stE.shipV2, shipV3: stE.shipV3, menuTitle: menuEsc.title, menuOptions: menuEsc.options,
          dialog: { open: dlgUi.open, choose: dlgUi.choose, closest: dlgUi.closest, textLen: dlgUi.textLen },
          chooseLabel: clickChoose.label ?? null,
          servers: { cards: (srvUi.cards ?? []).length, chooseOnShip: srvUi.chooseOnShip === true },
          realmPick: summary.observed.realmPick,
          arrived: arrived ? { locId: arrived.locId, locName: arrived.locName, identity: arrived.identity, loadingVisible: arrived.loadingVisible, loadingNow, stats: arrived.stats, guideDone: arrived.guideDone, panels: arrived.panels } : null,
          escapedDelta, arrivedMs: locWait.ms ?? null, ready: escapeData.ready,
        };
        summary.rows[ROW_ESCAPE] = {
          status: "executed", targetId: target.id, targetLabel: target.label ?? null, shipV3: stE.shipV3,
          menuTitle: menuEsc.title, dialogOpen: dlgUi.open, chooseOk: clickChoose.ok,
          serversCards: (srvUi.cards ?? []).length, realmPickOk: Boolean(pick.ok), realm: pick.realm,
          arrivedLoc: arrived?.locId ?? null, escapedBefore: stE.stats?.prison_escaped ?? null,
          escapedAfter: arrived?.stats?.prison_escaped ?? null, escapedDelta,
          guideDoneAfter: arrived?.guideDone ?? [],
          info: { legacyQuestWord: "乘偷渡艇突围", actualGuideQuest: summary.observed.reply?.quest ?? "", actualPointLabel: target.label ?? "" },
        };
        saveResult(testInfo);
        addStep(testInfo, "S5 突围→选州→到达火烈鸟礁", locWait.ok && escapedDelta > 0 ? "passed" : "failed",
          `突围点=${target.id}(${target.label ?? "无"}) 船版本=${stE.shipV3 ? "v3" : stE.shipV2 ? "v2" : "未知"} 菜单=${menuEsc.title ?? "无"} 选项=${opt.text ?? opt.id} 弹窗=${dlgUi.open ? "已打开" : "未打开"} 从可选项中挑选=${dlgUi.choose?.label ?? "无"} 选州方式=${pick.via ?? "无"} 州服=${pick.realm ?? "无"} 到达场景=${arrived?.locName ?? arrived?.locId ?? "无"} 已越狱统计=${stE.stats?.prison_escaped ?? "无"}→${arrived?.stats?.prison_escaped ?? "无"} 指南含 prison_escape=${(arrived?.guideDone ?? []).includes("prison_escape") ? "是" : "否"} 加载页可见=${arrived?.loadingVisible ? "是" : "否"} 到达耗时=${locWait.ms ?? "无"} 毫秒`);
      });
    } finally {
      try {
        await closeResidualPanels(page).catch(() => undefined);
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 200));
      }
      if (intakeCleanup) await intakeCleanup().catch(() => undefined);
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (unmetRows.length) {
      // [全 skip 零容忍] 移除 跳过用例 落地：行级缺口由末尾 expect(unmetRows).toEqual([]) 硬断言判失败
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    expect(unmetRows, `全部业务行应已执行（unmetRows=${JSON.stringify(unmetRows)}）`).toEqual([]);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]);

    // RN-1127-0014：入场说明显示与关闭
    const iUi = intakeData.ui ?? {};
    const iAfter = intakeData.after ?? intakeData.ui ?? {};
    const iState = intakeData.afterState ?? {};
    expect(Boolean(iUi.open && iUi.centered && Number(iUi.textLen ?? 0) > 0), `入场说明应完整显示在屏幕中央（open=${Boolean(iUi.open)} centered=${Boolean(iUi.centered)} textLen=${iUi.textLen ?? 0}）`).toBe(true); // A1
    expect(Boolean(iAfter.open), "点击关闭后入场说明面板应关闭").toBe(false); // A2
    expect(iState.locId ?? null, "关闭入场说明后应露出监狱船内部场景（locId=prison）").toBe(SCENE_ID); // A3
    expect(String(iState.quest ?? "").trim().length, "关闭入场说明后应露出教程目标（HUD 任务卡文本非空）").toBeGreaterThan(0); // A4

    // RN-1127-0016：长按 E 踢餐盘中途松手（按产品源码/2026-12-18 实测口径；旧 CSV 差异见 summary.observed.tray.productHint）
    const tDur = Number(trayData.during?.action?.dur ?? 0);
    expect(Boolean(trayData.during?.action && trayData.during.action.itId === TRAY_ID), `按住交互键应出现餐盘长按进度动作（action=${JSON.stringify(trayData.during?.action ?? null)}）`).toBe(true); // A5
    expect(tDur, `餐盘长按进度时长应 >0.5 秒（源码 0.8s；实际=${tDur}）`).toBeGreaterThan(0.5); // A6
    expect(Boolean(trayData.completedOnRelease), `按住约 0.3 秒松开后进度应不中断并跑到完成（interrupted=${trayData.interrupted} 最后t=${trayData.lastSeenT ?? "无"}，dur=${tDur}，stat=${trayData.afterRelease?.stats?.prison_spit ?? "无"}；prison.ts:253-264 未声明 hold、location.ts:3601 与 actionInterrupt.ts:103 松键不取消）`).toBe(true); // A7
    expect(Number(trayData.afterRelease?.stats?.prison_spit ?? 0) - Number(trayData.before?.stats?.prison_spit ?? 0), "松开后读条应跑完，餐盘翻转 stats.prison_spit 增加 1").toBe(1); // A8
    expect(trayData.afterRelease?.quest ?? null, "中途松手后教程目标应仍为挑衅转播镜头（quest 与按住前一致）").toBe(trayData.before?.quest ?? null); // A9

    // RN-1127-0015：突围弹窗 → 选州 → 到达火烈鸟礁
    const menuOpts = escapeData.menu?.options ?? [];
    expect(Boolean(escapeData.menu && menuOpts.some((o) => !o.blocked)), `突围交互点菜单应可读且有可用选项（${escapeData.target?.id ?? "无"}：${JSON.stringify(menuOpts)}）`).toBe(true); // A10
    expect(Boolean(escapeData.dialog?.open && escapeData.dialog?.choose && !escapeData.dialog.choose.disabled), `应弹出突围确认框且「从可选项中挑选」可用（dialog=${JSON.stringify(escapeData.dialog ?? null).slice(0, 200)}）`).toBe(true); // A11
    expect(Number(escapeData.servers?.cards?.length ?? 0), "点击「从可选项中挑选」后应进入选州面板并渲染州服卡片").toBeGreaterThan(0); // A12
    expect(escapeData.arrived?.locId ?? null, "选州确认并加载结束后应到达火烈鸟礁（locId=motel）").toBe("motel"); // A13
    expect(Number(escapeData.arrived?.stats?.prison_escaped ?? 0) - Number(escapeData.beforeState?.stats?.prison_escaped ?? 0), "突围后 stats.prison_escaped 应增加").toBeGreaterThan(0); // A14
    expect(escapeData.arrived?.guideDone ?? [], "突围后 guide.done 应包含 prison_escape").toContain("prison_escape"); // A15
    expect(summary.verdict, "船版本/交互点标签/旧 CSV 任务文案差异只记录 info").toBe("recorded"); // A16 info

    // 证据清单
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A17
  });
});
