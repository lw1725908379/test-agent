/**
 * ROW-019-032 火烈鸟礁主线串联链（一次前置串行：RESET_LENNY → 回 motel → 寻路/TP 到莱尼 → 对话 → 黑市领枪 → 停车终端租车/召唤 → 到车门并上车 → A* 驾驶到桥中段/桥出口 → 按住 W 冲线回大世界地图）
 * 一句话目的：单 test 走完火烈鸟礁主线，串联校验 ROW-019（到莱尼并出现提示）→ ROW-020（对话推进至 lennyStart=1 / lenny_talk）→ ROW-021/023/026（黑市打开 + 首次免费领枪或已有枪重复领取校验）→ ROW-030/031（租车/召唤、到车门、上车）→ ROW-032（A* 驾驶与冲线回大世界地图），形成一条可复现的主线证据链。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test / 一次前置：整条主线共享同一次 RESET_LENNY + travel 进 motel 的会话与存档，拆成多条会重复加载与重置，故按状态依赖顺序串行；
 *   - 每步独立记录在 steps（add 1..16）并增量写 result.json，独立硬断言/轮询；中途失败即 throw/expect 失败并保留此前截图与 steps；
 *   - 全部等待产品状态驱动：panelIds、prompt.title、lennyStart/guide.done、menuOf 选项、vehicles[].defId/owner/uid、inCar、readReadiness.mode、mapState.mapVisible；固定 waitForTimeout 仅用于动画/重建短抖动（300–1600ms）；
 *   - 移动统一「真实走位 walk 优先、失败 GM TP 兜底（findStandFor/findVehicleStandFor/tpToPoint）」，逐步记录 via/reason；载具实体按 uid 重解析（id 变打 car-reid），到门后 faceTarget 对齐朝向再 actMenu；
 *   - 硬断言只读产品状态（guide flags/done、loc.menuOf 提示、面板/背包/车辆/地图状态）；文案与提示只作 step message / text-check annotation（info）；
 *   - 一枪一车为一次性/持久状态：RESET_LENNY 每次重置 guide 与背包，领枪按 hadPistol 分支只验幂等（已有枪不重复发放），租车优先复用已有 rental；截图先自校验 >1KB 再计入证据，最后统一断言；
 *   - 改逻辑先改注释，注释与代码/assert.json 同步。
 *
 * 业务流（单 test，一次前置，按状态依赖顺序）：
 *   S0 环境初始化（add 1）
 *      前置：无（每次重置；依赖 RN_SESSION_TOKEN/会话 bundle 可用，initTestEnv 内部完成 pre-join）
 *      动作：initTestEnv(page, "motel", { resetStory:true, resetStoryMode:"lenny", force:true, ensureOnFoot:true, why:"ROW-019-032", testInfo }) —— RESET_LENNY 重置 guide/进度 → travel.go 回 motel → 不在载具上；closeIntro；ensureInput({ timeoutMs:3000 })；logSnapshot("state-scene")（读 loc/realm/epoch/pos/quest/guide/inv/equip/inter/vehicles）
 *      断言：init.ok === true（失败 → test.skip data-precondition 环境初始化失败（init.reason））；ensureInput.ok === true（否则 test.skip data-precondition 输入被阻塞）
 *      证据：无单独截图（01-reset.png 记录重置后场景与背包状态）
 *      结果：账号处于 motel 的莱尼起点档（guide 已重置），可输入
 *   S1 重置后状态（add 2）
 *      前置：S0 通过
 *      动作：readPanelState(page) 读 pistol flag、inv.dp9_mk1、inv.pistol_ammo_1、lennyStart、quest；记录 resetHadPistol（dp9>0 || pistol>0 || ammo>0，仅写总览/annotation）
 *      断言：① lennyStart === 0（硬：guide.flags.lennyStart） ② quest 只记录不阻塞（任务卡可能延迟渲染）
 *      证据：01-reset.png（重置后场景与背包状态）
 *      结果：resetBag 记录基准；resetHadPistol 透传到 add 15 总览与 text-check
 *   S2 到莱尼（add 3–4）
 *      前置：S1 通过；readInteractable(page,"lenny") 返回交互点（否则 test.skip data-precondition 当前场景没有 lenny 交互点）
 *      动作：walk("111.0,288.8;111.0,284.0;110.9,281.8", { stopRadius:0.8, maxMs:90000, expectY:2.1, yTol:0.8, log:walk-lenny.log }) 优先真实走位；未到达 → findStandFor(lenny, { dists:[1.2,1.6,2.2], requireMenu:true, settleMs:250 }) TP 兜底并 faceTarget(tolerance 0.08)；再 readPromptData(page,"lenny")（产品 loc.menuOf 优先、DOM 兜底）
 *      断言：① 到达 via ∈ {walk, tp}（none → throw 无法到达莱尼） ② prompt.title === "莱尼"（硬）
 *      证据：02-lenny.png（莱尼停点与提示）
 *      结果：站到莱尼可交互位并读到提示，via 记入 add 3 与 add 15
 *   S3 莱尼对话（add 5）
 *      前置：S2 通过（提示为「莱尼」）
 *      动作：设 window.__rnDeterministicUi=true；installDialogueHook；openDialogue(page,"lenny","speak")（产品 ctl.interact → openPanel）；expect.poll readDialogue.dom.open 5s、dom.line 或 dom.answers 非空 5s；读首行后循环最多 5 次 advanceDialogue（答案点击/交互键）并等待 700ms 读 readDialogue，命中 lennyStart===1 或对话关闭即停
 *      断言：① 对话打开并读到台词（否则 throw 无法打开/推进失败） ② lennyStart === 1（硬） ③ guide.done includes "lenny_talk"（硬）
 *      证据：03-dialogue.png（莱尼对话结束）
 *      结果：lenny_talk 完成，世界菜单/黑市入口可用
 *   S4 黑市与领枪（add 6–7）
 *      前置：S3 通过；assert.json 未列独立 skip（打开失败即 throw/轮询失败）
 *      动作：g.act("ctl.interact", { menu:"inter:lenny", option:"market" }) 直接开黑市并 expect.poll panelIds includes "shop"（8s）；失败回退 faceTarget → expect.poll menuActions includes "market"（10s）→ selectWorldAction("market") + pressAction("interact") → 再 poll shop（8s）；readBagState 取 beforeClaim（equipped = equipPrimary/equipBelt === "dp9_mk1"；hadPistol = inv.dp9_mk1>0 || pistol>0 || equipped）；未持枪：expect.poll 免费解锁按钮可见 10s（.rn-pc-mt-starter / .rn-pc-mt-primary / .bm-starter / getByRole 免费解锁）后点击最多 2 次、每次等 1600ms；已持枪：只检查入口可见不点击并写 text-check annotation；readPanelState 取 afterClaim；closeTopPanel 关黑市；readBagState 读 bagAfter
 *      断言：① 黑市面板打开 shop（硬前置：两次 poll 8s 均不打开则失败） ② 未持枪分支：afterClaim.pistol === 1（硬；弹药 pistol_ammo_1 与 claimOk 仅写入 step message） ③ 已持枪分支：!claimDup（dp9_mk1 不增加，硬） ④ add 7 记录 bagAfter 枪/弹药/装备状态；免费入口按钮文案/可见性只 info
 *      证据：04-market-claim.png（黑市领取结果）
 *      结果：背包/装备含 dp9_mk1 或 pistol flag=1；黑市已关闭
 *   S5 到停车终端并租车/召唤（add 8–9）
 *      前置：S4 通过；readVehicleState.terminals 过滤 id 含 "parking" 非空（否则 throw 找不到停车终端交互点）；无 rent/summon 且场景无玩家自有车辆 → test.skip data-precondition（文案带 menu 选项）
 *      动作：取 terms[0]（id/x/y/z/label）；walk(fromTerm → term, stopRadius 2.0, maxMs 25000) 优先；未到 → findStandFor(dists [1.2,1.6,2.2], requireMenu, settleMs 250)；faceTarget 后等 300ms；首个终端 readInteraction(id).options 为空则对 terms.slice(1) 逐个 findStandFor TP 换终端；expect.poll termOptions.length>0（10s）；readVehicleState 读 menuOf 选项，rent 优先否则 summon；产品 summon 按车库当前车辆召回（私有/租赁皆可，不一定是 rental），故按运行时实际玩家自有车 defId（carDef）追踪；actInteraction(term.id, spawnAction)（失败回退 selectWorldAction + pressAction("interact")）并 poll 出现 owner==="player" 的车辆（10s）；无 spawn 选项时复用已有玩家车辆
 *      断言：① 到终端 via ≠ none（硬 throw 无法到达停车终端） ② 终端菜单选项数 >0（poll 10s） ③ 新租/召唤：玩家自有车辆实体存在（硬 toBeTruthy），owner==="player"（soft）；复用分支：owner==="player"（soft）
 *      证据：05-terminal.png（停车终端）
 *      结果：场景内存在玩家自有车辆（实际 defId 记入 carDef），owner 记为 player（持久状态，下次可复用）
 *   S6 到车门并上车（add 10–11）
 *      前置：S5 通过；readVehicleState 读 vehicles 过滤 defId===carDef 并优先 owner==="player"（找不到 → throw 找不到车辆）；若已 inCar 跳过本段动作
 *      动作：每 500ms 轮询 readVehicleState 最多 24 次等车坐标稳定（|Δx|、|Δz| ≤0.15 且 i≥1），按 uid 重解析实体（找不到打 car-settle found:false，id 变打 car-reid）；读 seatEntryPoint(player, car, 0) 得 entry；walk 经 entry 外侧 1.0m approach 到 entry（stopRadius 0.6, maxMs 20000；无 entry 时走向车心 stopRadius 2.2, maxMs 15000）；未到 → findVehicleStandFor({ defId: carDef })；到点后车又位移 >1m 则重算 entry 并 tpToPoint（tol 1.0）；距离 > BOARD_SAFE_DIST 1.9m 时 tpToPoint(entry) 复核 boardDist；faceTarget(entry, tolerance 0.08, maxRounds 4)；actMenu(page, `veh:${carLive.id}:door`, "enter") 并 expect.poll readVehicleState.inCar（8s），未上车且 action.kind !== "boardEnter" 时 selectWorldAction("enter") + pressAction("interact") 再 poll 8s；readBoardState 记录 inCar/pos/action
 *      断言：① 到门 via ≠ none 且 boardDist === null 或 ≤2.0m（否则 throw） ② 上车成功 readVehicleState.inCar === true（否则 throw 上车失败，带 dist/prompt/action/board/entry） ③ add 11 记录 inCar
 *      证据：06-car.png（车门/车内）
 *      结果：玩家在自有车辆内，可驾驶
 *   S7 驾驶到桥中段与桥出口（add 12–13）
 *      前置：S6 通过（inCar）
 *      动作：driveTo({ to:[138,40], radius:1.05, margin:24, maxMs:180000, planLog:plan-bridge.json, driveLog:drive-bridge.log })（A* 规划 + 闭环驾驶）；再 driveTo({ to:[138,30], radius:1.05, margin:10, maxMs:60000, planLog:plan-near.json, driveLog:drive-near.log })
 *      断言：① 到桥中段 drive.plan.ok === true 且 drive.ok === true（硬） ② 到桥出口 driveNear.plan.ok === true 且 driveNear.ok === true（硬）
 *      证据：07-bridge.png（桥中段）、08-near.png（桥出口）
 *      结果：车辆停在桥出口附近，准备冲线
 *   S8 冲线闭环（add 14；Z 收尾 add 15–16）
 *      前置：S7 通过
 *      动作：holdKeyUntil(page, "w", predicate, { timeoutMs:180000, intervalMs:500 }) 按住 W，谓词每 500ms 读 readReadiness（mode/loadingDone/locId/failure）+ mapState（mapVisible = realm-map-view 可见或正文含「碧浪角」、targetVisible = 含「迈阿密海滨特区」、pins、done、flags、quest）；优先用产品终态 loc=roam 且 guide.done 含 enter_miami 判到达（case ROW-032 success.md S5，新版 roam 加载约 78s，旧 60s 窗口会误判超时）；mapVisible 且 targetVisible/pins>0、mode === "realm"、切到非 motel 场景也视为闭环；failure → 记 loadFailure 并结束；出现 exit/leave/travel/map/go/离开/前往 选项（最多 3 次）→ selectWorldAction + pressAction("interact") 后继续等；闭环后关闭首次进城的「城内身份」提示卡（知道了），再等 2000ms 读 finalMap
 *      断言：① 冲线 crossed.ok === true（否则 throw；loadFailure 时带 failureText） ② arrivedOk：finalMap.mapVisible && (targetVisible || pins>0) 或 loc=roam 且 guide.done 含 enter_miami（硬；州地图是中间态，roam+enter_miami 是最终态） ③ taskOk：guide.done 含 rent_and_board/enter_miami/city_enter 之一，或 quest 匹配 /迈阿密|全局地图/（硬） ④ add 16 shots.length ≥ 9（硬，expect(shots.length).toBeGreaterThanOrEqual(9)） ⑤ 证据截图 >1KB（shot 超时重试 2 次仍 ≤1KB 即 throw）
 *      证据：09-cross.png（冲线后迈阿密终态：州地图或 roam 街景）
 *      结果：完成冲线闭环（进入迈阿密阶段）；保存 result.json 与 text-check 汇总；任务卡切到「找地方躲好」阶段
 *   Z 收尾（add 15–16）：add 15 总览（lenny/terminal/inCar/drive/cross/resetHadPistol）→ add 16 证据截图完整性 → testInfo.annotations 写 chain text-check → save() 落盘 result.json（steps + shots）
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；本链为单 test，任一步 skip 或 throw 即终止整链）：
 *   - scene：initTestEnv 失败（reset/scene/onFoot/prejoin/token 任一不满足，文案带 init.reason；assert.json 的 skip 仅登记 !hasInter('lenny')）
 *   - state：本链不做档位 skip；前置档位由 initTestEnv resetStoryMode:"lenny" 每次构造
 *   - inventory：租车分支终端无 rent/summon 选项且场景无已有 rental 车（data-precondition，文案带 menu 选项列表）
 *   - input：ensureInput 3000ms 未通过（overlay/loading/焦点，文案带 ub.reason）；当前场景没有 lenny 交互点（data-precondition 当前场景没有 lenny 交互点，assert.json kind=input）
 *   - oracle/非 skip：判据缺失（找不到停车终端/rental 车辆、到门超半径、上车轮询超时、A* 规划或驾驶失败、冲线超时/加载失败）均为 expect/throw failed，不 skip
 *
 * 资源预算：无一次性门/容器/掉落资源；本链修改账号持久状态：每次开头 RESET_LENNY 重置 guide 与进度（可重复执行），领枪分支按 hadPistol 幂等校验，租车优先复用已存在的 rental（无则终端 rent/summon 生成），冲线后停留在迈阿密大世界地图阶段；不登记 markConsumed。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   01-reset.png、02-lenny.png、03-dialogue.png、04-market-claim.png、05-terminal.png、06-car.png、07-bridge.png、08-near.png、09-cross.png
 *
 * 断言顺序：逐步截图（shot 自校验 >1KB）与 steps/result.json 增量落盘，过程中执行各步轮询/硬断言（重置 lennyStart=0 → 提示 title=莱尼 → 对话 lennyStart=1 且 lenny_talk → 领枪 pistol=1 或不重复发放 → 租车 rental 存在 → 上车 inCar → 驾驶 plan.ok 且 ok → 冲线 mapOk 且 taskOk），最后统一校验证据完整性（shots ≥ 9）并 save()；提示/文案/免费入口可见性只写 info。说明：assert.json 当前仅登记 A1–A5（重置 lennyStart=0 / 提示莱尼 / 对话后 lennyStart=1 与 lenny_talk / 黑市 shop），代码另含租车/上车/驾驶/冲线/截图完整性硬断言。
 * 预期耗时：约 6–10 分钟（test.setTimeout 900s 上限；分部：RESET_LENNY + travel 60–120s、走位到莱尼 ≤90s、对话 15–25s、黑市领枪 15–30s、终端与租车 15–40s、到车门与上车 20–60s、驾驶到桥中段 ≤180s 约 40–90s、到桥出口 ≤60s、冲线 ≤60s、收尾 5s）。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { closeIntro, walk } from "../flows/prologue.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { faceTarget, readInteractable } from "../flows/stand.mjs";
import { findStandFor } from "../flows/tp.mjs";
import { tpToPoint, precheckStandPoint } from "../flows/start.mjs";
import { findVehicleStandFor } from "../flows/vehicle-stand.mjs";
import { readPromptData } from "../flows/prompt.mjs";
import { installDialogueHook, openDialogue, readDialogue } from "../flows/dialogue.mjs";
import { advanceDialogue, actInteraction, actMenu, pressAction, closeTopPanel, readInteraction } from "../flows/ui-bridge.mjs";
import { readPanelState } from "../flows/panel-state.mjs";
import { readVehicleState } from "../flows/vehicle-state.mjs";
import { readBagState } from "../flows/bag-state.mjs";
import { selectWorldAction } from "../../tools/recorder/lumine2/case-point-lib.mjs";
import { driveTo, holdKeyUntil } from "../flows/drive.mjs";
import { readReadiness } from "../flows/ready.mjs";

// ROW-019 → ROW-032 火烈鸟礁主线合并链：
// RESET_LENNY → travel.go 回 motel → 莱尼对话 → 黑市领枪 → 租车 → 上车 → 驾驶到桥中段。
// 移动统一“优先寻路、失败 TP 兜底”，逐步记录 via/reason，作为寻路与 TP 可行性证据。
const START = { x: 111.0, y: 2.1, z: 288.8 };
const LENNY_WAYPOINTS = "111.0,288.8;111.0,284.0;110.9,281.8";
const BRIDGE_MID = [138, 40];
const BRIDGE_NEAR = [138, 30];
const RENTAL = "rental";

test.describe.configure({ retries: 0 });
test.use({ scene: false });

function arrived(r) {
  return Boolean(r && (r.ok === true || (r.ok === undefined && r.done === true)));
}

// 产品 boardReach：汽车按车身中心 2m 判定（game/src/core/world/vehicle.ts）。
// walk 的 stopRadius=0.6 可能停在圈外 4cm（实测 2.04m），必须到门后复核距离并贴到 entry。
const BOARD_SAFE_DIST = 1.9;
const readBoardState = (page) => page.evaluate(() => {
  const ch = window.__game?.loc?.player;
  return {
    inCar: !!ch?.vehicle,
    pos: ch ? { x: +ch.x.toFixed(2), y: +ch.y.toFixed(2), z: +ch.z.toFixed(2) } : null,
    action: ch?.action ? { kind: ch.action.kind, t: ch.action.t ?? null, dur: ch.action.dur ?? null, seat: ch.action.seat ?? null } : null,
  };
}).catch(() => null);

test.describe("ROW-019-032 火烈鸟礁主线", () => {
  test("重置 → 寻路/TP → 对话领枪 → 召唤车辆 → 上车 → 冲线闭环", async ({ game }, testInfo) => {
    test.setTimeout(900_000);
    const { page } = game;
    const steps = [];
    const shots = [];
    const log = (...args) => console.log(new Date().toISOString(), "[chain]", ...args);

    const save = () => {
      try {
        fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
          caseId: "ROW-019-032",
          name: "火烈鸟礁主线",
          module: "进入与准备",
          steps,
          shots: shots.filter((item) => item.path && fs.existsSync(item.path)),
        }, null, 2));
      } catch { /* ignore */ }
    };
    const add = (index, name, status, message, durationMs = null) => {
      name = humanStepName(name);
      message = humanStepMessage(message);
      steps.push({ index, name, status, message, durationMs });
      log(`step ${index} ${status} ${name} | ${message}`);
      save();
    };
    const shot = async (name, label) => {
      const file = testInfo.outputPath(name);
      let size = 0;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await page.screenshot({ path: file }).catch(() => {});
        try { size = fs.statSync(file).size; } catch { size = 0; }
        if (size > 1_000) break;
        await page.waitForTimeout(300);
      }
      if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
      shots.push({ label, path: file, size });
      log(`shot ${name} ${size}B ${file}`);
      await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => {});
      save();
      return file;
    };
    const state = () => readPanelState(page);
    // 产品源码语义快照：loc/realm/epoch、interactionBlock、menuOf(blocked)、车辆 seat0/owner/locked、guide/inv/equip
    const snapshot = () => page.evaluate(() => {
      const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
      const g = window.__game;
      const l = g?.loc;
      const p = l?.player;
      const it = (id) => l?.getInter?.(id) ?? null;
      const block = (i) => { try { return l?.interactionBlock?.(p, i, false, true) ?? null; } catch { return "eval-error"; } };
      const menu = (i) => {
        try {
          const m = i && l?.menuOf ? l.menuOf(p, i) : null;
          return m ? { title: m.title, options: (m.options || []).map((o) => ({ id: o.id, text: o.text, blocked: o.blocked ?? null })) } : null;
        } catch { return null; }
      };
      const inter = (id) => {
        const i = it(id);
        return i ? { id, label: i.label, x: +i.x.toFixed(2), z: +i.z.toFixed(2), block: block(i), menu: menu(i) } : null;
      };
      const slots = g?.profile?.inv?.slots ?? g?.p?.inv?.slots ?? [];
      const count = (sid) => slots.filter((s) => s?.id === sid).reduce((n, s) => n + (Number(s.n) || 0), 0);
      const equip = g?.profile?.equip ?? g?.p?.equip ?? {};
      const flags = g?.profile?.sys?.guide?.flags ?? {};
      const done = g?.profile?.sys?.guide?.done ?? [];
      const vehicles = (l?.vehicles || []).map((v) => ({
        id: v.id, defId: v.def?.id ?? null, uid: v.uid ?? null,
        x: +v.x.toFixed(2), z: +v.z.toFixed(2), yaw: +(v.yaw ?? 0).toFixed(2),
        owner: v.owner ?? null, locked: v.locked ?? null,
        driver: v.driver?.name ?? null, driverIsPlayer: Boolean(v.driverIsPlayer),
        seats: v.def?.seats?.length ?? null, seat0ExitX: v.def?.seats?.[0]?.exitX ?? null,
        dist: p && Number.isFinite(v.x) ? +Math.hypot(p.x - v.x, p.z - v.z).toFixed(2) : null,
      }));
      return {
        loc: l?.def?.id ?? null,
        realm: g?.realm?.realm ?? null, epoch: g?.realm?.epoch ?? null, scene: g?.realm?.scene ?? null,
        pos: p ? { x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2), yaw: +(p.yaw ?? 0).toFixed(2), grounded: p.grounded ?? null, swimming: Boolean(p.swimming), inCar: Boolean(p.vehicle) } : null,
        quest: tx(document.querySelector(".hud-quest-row.is-primary, .rn-pc-task-row.is-primary")),
        guide: { lennyStart: Number(flags.lennyStart ?? 0), done: done.filter((x) => /lenny|pistol|rent|board|miami/i.test(String(x))) },
        inv: { dp9_mk1: count("dp9_mk1"), pistol_ammo_1: count("pistol_ammo_1") },
        equip: { primary: equip?.primary?.id ?? null, belt: equip?.belt?.id ?? null },
        inter: { lenny: inter("lenny"), parking: inter("motel_parking"), parking1: inter("motel_parking_1") },
        vehicles,
      };
    }).catch((err) => ({ error: String(err?.message ?? err) }));
    const logSnapshot = async (tag) => log(tag, JSON.stringify(await snapshot()));
    // 大世界地图/任务状态接口：页面产品状态（guide.done/flags）+ 地图标题/目标 pin 文案
    const mapState = () => page.evaluate(() => {
      const g = window.__game;
      const text = document.body?.innerText || "";
      return {
        loc: g?.loc?.def?.id ?? null,
        hasGame: Boolean(g),
        mapVisible: (() => { const el = document.querySelector('[data-rn-component="realm-map-view"]'); const r = el ? el.getBoundingClientRect() : null; return Boolean(r && r.width > 2 && r.height > 2) || /碧浪角/.test(text); })(),
        targetVisible: /迈阿密海滨特区/.test(text),
        pins: document.querySelectorAll("button.realm-pin, .realm-pin, [data-realm-pin]").length,
        done: g?.profile?.sys?.guide?.done ?? [],
        flags: g?.profile?.sys?.guide?.flags ?? {},
        quest: (document.querySelector(".hud-quest-row.is-primary, .rn-pc-task-row.is-primary")?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 60),
      };
    }).catch(() => null);

    // 1) 环境：RESET_LENNY（释放场景）→ travel.go 回火烈鸟礁 → 不在载具上
    const t0 = Date.now();
    const init = await initTestEnv(page, "motel", {
      resetStory: true,
      resetStoryMode: "lenny",
      force: true,
      ensureOnFoot: true,
      why: "ROW-019-032", testInfo,
    });
    add(1, "环境初始化：重置 + travel 火烈鸟礁", init.ok ? "passed" : "failed",
      `reset=${init.reset?.ok ?? "-"} scene=${init.scene?.how ?? "-"} onFoot=${init.onFoot?.how ?? "-"} source=${init.sessionSource ?? "-"} seeded=${init.seeded?.ok ?? "-"} prejoin=${init.prejoin?.ok ?? "-"} bundle=${init.bundleSaved ? "y" : "n"} ${Date.now() - t0}ms`,
      Date.now() - t0);
    log("init", JSON.stringify({
      ok: init.ok, reset: init.reset?.ok, resetError: init.reset?.error ?? null,
      scene: init.scene?.how ?? null, sceneMs: init.scene?.ms ?? null,
      onFoot: init.onFoot?.how ?? null, source: init.sessionSource,
      realm: init.session?.realm ?? null, epoch: init.session?.epoch ?? null, reason: init.reason,
    }));
    if (!init.ok) throw new Error( `data-precondition: 环境初始化失败（${init.reason}）`);
    await closeIntro(page);
    const ub = await ensureInput(page, { timeoutMs: 3_000 });
    if (!ub.ok) throw new Error( `data-precondition: 输入被阻塞（${ub.reason ?? ub.unknown ?? "unknown"}）`);
    await logSnapshot("state-scene");

    // 2) 重置后背包/枪状态（关键校验 1）
    const resetState = await state();
    const resetBag = {
      pistolFlag: resetState.pistol,
      dp9: resetState.inv.dp9_mk1,
      ammo: resetState.inv.pistol_ammo_1,
      lennyStart: resetState.lennyStart,
      quest: resetState.quest,
    };
    const resetHadPistol = resetBag.dp9 > 0 || resetBag.pistolFlag > 0 || resetBag.ammo > 0;
    add(2, "重置后背包手枪状态", "passed",
      `pistol=${resetBag.pistolFlag} dp9=${resetBag.dp9} ammo=${resetBag.ammo} lennyStart=${resetBag.lennyStart} quest=${resetBag.quest || "(未渲染)"}`);
    // 重置硬判据用产品标记；quest 可能延迟渲染，只记录不阻塞
    expect(resetBag.lennyStart, "重置后 lennyStart 应为 0").toBe(0);
    await shot("01-reset.png", "重置后场景与背包状态");

    // 3) 优先寻路到莱尼；失败 TP 兜底
    const lenny = await readInteractable(page, "lenny");
    if (!lenny) throw new Error( "data-precondition: 当前场景没有 lenny 交互点");
    let walkLenny = walk(LENNY_WAYPOINTS, {
      stopRadius: 0.8, maxMs: 90_000, expectY: START.y, yTol: 0.8,
      log: testInfo.outputPath("walk-lenny.log"),
    });
    let lennyVia = arrived(walkLenny) ? "walk" : "tp";
    let tpLenny = null;
    if (!arrived(walkLenny)) {
      tpLenny = await findStandFor(page, lenny, { dists: [1.2, 1.6, 2.2], requireMenu: true, settleMs: 250 });
      lennyVia = tpLenny.ok ? "tp" : "none";
    }
    if (lennyVia === "tp") await faceTarget(page, lenny, { tolerance: 0.08 }).catch(() => null);
    add(3, "到莱尼：寻路优先 / TP 兜底", lennyVia !== "none" ? "passed" : "failed",
      `via=${lennyVia} walk=${arrived(walkLenny) ? "ok" : walkLenny?.reason ?? "fail"} tp=${tpLenny ? (tpLenny.ok ? "ok" : tpLenny.reason) : "-"} pos=${JSON.stringify((await state()).pos)}`);
    if (lennyVia === "none") throw new Error("无法到达莱尼（寻路与 TP 都失败）");

    const prompt = await readPromptData(page, "lenny");
    add(4, "莱尼提示", prompt?.title === "莱尼" ? "passed" : "failed",
      `source=${prompt?.source} title=${prompt?.title} options=${(prompt?.options ?? []).join("|")}`);
    expect(prompt?.title, "应出现「莱尼」提示").toBe("莱尼");
    await shot("02-lenny.png", "莱尼停点与提示");

    // 4) 对话：产品 ctl.interact + openPanel，逐段 E
    await page.evaluate(() => {
      window.__rnDeterministicUi = true;
      document.documentElement.dataset.deterministicUi = "true";
    }).catch(() => {});
    await installDialogueHook(page);
    const opened = await openDialogue(page, "lenny", "speak");
    if (!opened.ok) throw new Error(`无法打开莱尼对话（${opened.reason}）`);
    await expect.poll(async () => Boolean((await readDialogue(page)).dom?.open), { timeout: 5_000 }).toBe(true);
    await expect.poll(async () => {
      const d = await readDialogue(page);
      return Boolean(d.dom?.line || (d.dom?.answers ?? []).length);
    }, { timeout: 5_000 }).toBe(true);
    const lines = [];
    const first = await readDialogue(page);
    lines.push({ i: 0, talk: first.dom?.speaker ?? "", line: first.dom?.line ?? "", answers: (first.dom?.answers ?? []).map((a) => a.text) });
    for (let i = 1; i <= 5; i += 1) {
      const adv = await advanceDialogue(page);
      if (!adv.ok) throw new Error(`对话推进失败（${adv.reason}）`);
      await page.waitForTimeout(700);
      const st = await readDialogue(page);
      lines.push({ i, talk: st.dom?.speaker ?? "", line: st.dom?.line ?? "", answers: (st.dom?.answers ?? []).map((a) => a.text) });
      if ((await state()).lennyStart === 1) break;
      if (!st.dom?.open && !(st.dom?.answers ?? []).length) break;
    }
    const afterTalk = await state();
    const advances = lines.filter((l) => l.line).length;
    add(5, "莱尼对话逐段推进", afterTalk.lennyStart === 1 ? "passed" : "failed",
      `lines=${advances} lennyStart=${afterTalk.lennyStart} done=${afterTalk.guideDone.includes("lenny_talk")} menu=${afterTalk.menuActions.join("|")}`);
    expect(afterTalk.lennyStart, "对话后 lennyStart 应为 1").toBe(1);
    expect(afterTalk.guideDone.includes("lenny_talk"), "应完成 lenny_talk").toBe(true);
    await shot("03-dialogue.png", "莱尼对话结束");

    // 5) 黑市与领枪（关键校验 2；重置可能保留背包枪，走重复领取校验）
    // 对话结束后世界菜单不一定立刻重建：直接走产品 ctl.interact(option=market)，失败再回退世界菜单
    const marketErr = await page.evaluate(() => {
      try {
        window.__game.act("ctl.interact", { menu: "inter:lenny", option: "market" });
        return null;
      } catch (err) {
        return String(err?.message ?? err);
      }
    }).catch((err) => String(err?.message ?? err));
    let shopOpen = false;
    try {
      await expect.poll(async () => (await state()).panelIds.includes("shop"), { timeout: 8_000 }).toBe(true);
      shopOpen = true;
    } catch { /* fallback below */ }
    if (!shopOpen) {
      await faceTarget(page, lenny, { tolerance: 0.08 }).catch(() => null);
      await expect.poll(async () => (await state()).menuActions.includes("market"), { timeout: 10_000 }).toBe(true).catch(() => null);
      await selectWorldAction(page, "market");
      const pressed = await pressAction(page, "interact");
      if (!pressed.ok) throw new Error(`打开黑市按键缺失（${pressed.reason}）`);
      await expect.poll(async () => (await state()).panelIds.includes("shop"), { timeout: 8_000 }).toBe(true);
    }
    const beforeClaim = await readBagState(page);
    const equipped = beforeClaim.equipPrimary?.id === "dp9_mk1" || beforeClaim.equipBelt?.id === "dp9_mk1";
    const hadPistol = beforeClaim.inv.dp9_mk1 > 0 || beforeClaim.pistol > 0 || equipped;
    const freeButton = async () => {
      const candidates = [
        page.locator(".rn-pc-mt-starter").first(),
        page.locator(".rn-pc-mt-primary").first(),
        page.locator(".bm-starter").first(),
        page.getByRole("button", { name: /免费解锁/ }).first(),
      ];
      for (const loc of candidates) {
        const count = await loc.count().catch(() => 0);
        if (count > 0 && (await loc.isVisible().catch(() => false))) return loc;
      }
      return null;
    };
    let clicks = 0;
    let freeVisible = false;
    if (!hadPistol) {
      await expect.poll(async () => Boolean(await freeButton()), { timeout: 10_000 }).toBe(true);
      for (let i = 0; i < 2; i += 1) {
        const btn = await freeButton();
        if (!btn) break;
        await btn.click({ timeout: 5_000 }).catch(() => null);
        clicks += 1;
        await page.waitForTimeout(1_600);
      }
    } else {
      // 已有枪（含装备槽）：只检查免费入口是否仍出现，不点击，避免制造重复发放
      freeVisible = Boolean(await freeButton());
      if (freeVisible) testInfo.annotations.push({ type: "text-check", description: "black-market-free-entry-while-owned=true" });
    }
    const afterClaim = await state();
    const claimDup = afterClaim.inv.dp9_mk1 > beforeClaim.inv.dp9_mk1;
    const claimOk = hadPistol ? !claimDup : (afterClaim.pistol === 1 && afterClaim.inv.pistol_ammo_1 >= 28);
    add(6, hadPistol ? "已有手枪：重复领取入口检查" : "领取免费手枪与弹药", claimOk ? "passed" : "failed",
      `had=${hadPistol} equipped=${equipped} free=${freeVisible} clicks=${clicks} dp9=${beforeClaim.inv.dp9_mk1}->${afterClaim.inv.dp9_mk1} ammo=${afterClaim.inv.pistol_ammo_1} pistol=${afterClaim.pistol}`);
    expect(hadPistol ? !claimDup : afterClaim.pistol === 1, hadPistol ? "已有枪时不应重复发放" : "应领取到手枪（pistol=1）").toBe(true);
    await shot("04-market-claim.png", "黑市领取结果");

    const closed = await closeTopPanel(page);
    if (!closed.ok) throw new Error(`关闭黑市失败（${closed.reason}）`);
    await page.waitForTimeout(500);
    const bagAfter = await readBagState(page).catch(() => state());
    add(7, "背包枪/弹药", bagAfter.pistol === 1 || bagAfter.inv?.dp9_mk1 > 0 || bagAfter.equipPrimary?.id === "dp9_mk1" || bagAfter.equipBelt?.id === "dp9_mk1" ? "passed" : "failed",
      `pistol=${bagAfter.pistol} dp9=${bagAfter.inv?.dp9_mk1} equipped=${bagAfter.equipPrimary?.id ?? "-"} ammo=${bagAfter.inv?.pistol_ammo_1}`);

    // 6) 到停车终端：寻路优先 / TP 兜底（终端菜单读产品 menuOf，不读 DOM action）
    await logSnapshot("state-terminal-before");
    const termState = await readVehicleState(page);
    const terms = (termState.terminals || []).filter((t) => String(t.id || "").includes("parking"));
    if (!terms.length) throw new Error("找不到停车终端交互点");
    const termOptions = async (id) => (await readInteraction(page, id))?.options ?? [];
    let term = terms[0];
    let termTarget = { id: term.id, x: term.x, y: term.y, z: term.z, label: term.label };
    const fromTerm = (await state()).pos ?? { x: term.x - 1, z: term.z };
    const walkTerm = walk(`${fromTerm.x},${fromTerm.z};${term.x},${term.z}`, { stopRadius: 2.0, maxMs: 25_000 });
    let termVia = arrived(walkTerm) ? "walk" : "tp";
    let tpTerm = null;
    if (!arrived(walkTerm)) {
      tpTerm = await findStandFor(page, termTarget, { dists: [1.2, 1.6, 2.2], requireMenu: true, settleMs: 250 });
      termVia = tpTerm.ok ? "tp" : "none";
    }
    if (termVia !== "none" && !(await termOptions(term.id)).length) {
      await faceTarget(page, termTarget, { tolerance: 0.08 }).catch(() => null);
      await page.waitForTimeout(300);
    }
    // 第一个终端不可交互时，尝试另一个 parking 终端
    if (!(await termOptions(term.id)).length) {
      for (const alt of terms.slice(1)) {
        const retry = await findStandFor(page, alt, { dists: [1.2, 1.6, 2.2], requireMenu: true, settleMs: 250 });
        if (retry.ok) {
          term = alt;
          termTarget = { id: alt.id, x: alt.x, y: alt.y, z: alt.z, label: alt.label };
          termVia = `${termVia}+tp`;
          break;
        }
      }
    }
    add(8, "到停车终端：寻路优先 / TP 兜底", termVia !== "none" ? "passed" : "failed",
      `via=${termVia} walk=${arrived(walkTerm) ? "ok" : walkTerm?.reason ?? "fail"} tp=${tpTerm ? (tpTerm.ok ? "ok" : tpTerm.reason) : "-"} term=${JSON.stringify(term)} menu=${JSON.stringify((await termOptions(term.id)).map((o) => o.id))}`);
    if (termVia === "none") throw new Error("无法到达停车终端");
    await expect.poll(async () => (await termOptions(term.id)).length, { timeout: 10_000 }).toBeGreaterThan(0);
    await shot("05-terminal.png", "停车终端");

    // 7) 租车或复用已有车辆（召唤/租车都按运行时实际车辆 defId 追踪；产品 summon 招回车库当前车，不一定是 rental）
    let vs = await readVehicleState(page);
    const menuOptions = await termOptions(term.id);
    const spawnAction = menuOptions.some((o) => o.id === "rent") ? "rent"
      : menuOptions.some((o) => o.id === "summon") ? "summon"
        : null;
    const playerCar = (list) => (list || []).find((v) => v.owner === "player" && v.defId) ?? null;
    let carDef = RENTAL;
    if (!spawnAction) {
      const existing = playerCar(vs.vehicles) ?? (vs.vehicles || []).find((v) => v.defId === RENTAL);
      if (!existing) throw new Error( `data-precondition: 终端无 rent/summon 且场景无玩家车辆（menu=${menuOptions.map((o) => o.id).join("|")}）`);
      carDef = existing.defId || RENTAL;
      add(9, "租车", "passed", `复用已有车辆（def=${carDef} owner=${existing.owner}, menu=${menuOptions.map((o) => o.id).join("|")}）`);
      expect.soft(existing.owner, "已有车辆应为玩家所有").toBe("player");
    } else {
      const beforeIds = new Set((vs.vehicles || []).map((v) => v.id));
      const spawned = await actInteraction(page, term.id, spawnAction);
      log("spawn", JSON.stringify({ action: spawnAction, spawned, before: (vs.vehicles || []).map((v) => `${v.defId}#${v.id}(${v.owner})`) }));
      if (!spawned.ok) {
        await selectWorldAction(page, spawnAction);
        const pressed = await pressAction(page, "interact");
        if (!pressed.ok) throw new Error(`${spawnAction} 按键缺失（${pressed.reason}）`);
      }
      // 等任意玩家自有车出现（新 id 优先；不写死 defId==="rental"：车库已有私车时 summon 召回的是私车）
      await expect.poll(async () => {
        const list = (await readVehicleState(page)).vehicles || [];
        return list.some((v) => v.owner === "player" && v.defId && !beforeIds.has(v.id))
          || Boolean(playerCar(list));
      }, { timeout: 10_000 }).toBe(true);
      vs = await readVehicleState(page);
      const list = vs.vehicles || [];
      const car = list.find((v) => v.owner === "player" && v.defId && !beforeIds.has(v.id))
        ?? playerCar(list);
      carDef = car?.defId || RENTAL;
      log("spawn-car", JSON.stringify({ carDef, car, vehicles: list.map((v) => `${v.defId}#${v.id}(${v.owner})`) }));
      add(9, spawnAction === "summon" ? "召唤车辆" : "租车", car ? "passed" : "failed",
        `def=${carDef} vehicles=${list.map((v) => `${v.defId}@${v.x},${v.z}(${v.owner})`).join(";")}`);
      expect(car, "应出现玩家自有车辆").toBeTruthy();
      expect.soft(car?.owner, "车辆应为玩家所有").toBe("player");
    }

    await logSnapshot("state-terminal-after");

    // 8) 到车门：先取产品上车点（seatEntryPoint），从车宽外侧绕到门点；失败 TP 兜底
    vs = await readVehicleState(page);
    if (!vs.inCar) {
      const rentalCars = (vs.vehicles || []).filter((v) => v.defId === carDef);
      const car = rentalCars.find((v) => v.owner === "player") || rentalCars[0];
      if (!car) throw new Error(`找不到车辆（defId=${carDef}）`);
      // 召唤车辆会先出实体、再驶到停车位：等坐标稳定后再计算上车点。
      // 注意：停靠/召唤完成时产品可能重建车辆实体（id 变、uid 不变），必须按 uid 重解析；
      // 实测 id=2(133.8) 被替换为 id=15(150.4) 后，旧 id 的 find 一直为空，导致走错点和 entry=null。
      let carLive = car;
      for (let i = 0; i < 24; i += 1) {
        await page.waitForTimeout(500);
        const list = (await readVehicleState(page)).vehicles || [];
        const byUid = carLive.uid ? list.filter((v) => v.uid === carLive.uid) : [];
        const now = byUid.at(-1) || list.find((v) => v.id === carLive.id);
        if (!now) {
          log("car-settle", JSON.stringify({ i, found: false, wantId: carLive.id, wantUid: carLive.uid, have: list.map((v) => `${v.id}:${v.uid}`).slice(0, 8) }));
          continue;
        }
        const stable = Math.abs(now.x - carLive.x) <= 0.15 && Math.abs(now.z - carLive.z) <= 0.15;
        if (now.id !== carLive.id) log("car-reid", JSON.stringify({ fromId: carLive.id, toId: now.id, uid: now.uid }));
        carLive = now;
        log("car-settle", JSON.stringify({ i, id: now.id, x: now.x, z: now.z, yaw: now.yaw, stable, locked: now.locked, owner: now.owner }));
        if (stable && i >= 1) break;
      }
      const readEntry = () => page.evaluate((carId) => {
        const g = window.__game;
        const l = g?.loc;
        const ch = l?.player;
        const v = (l?.vehicles || []).find((x) => x.id === carId);
        const p = v && l?.seatEntryPoint ? l.seatEntryPoint(ch, v, 0) : null;
        return p ? { x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2) } : null;
      }, carLive.id).catch(() => null);
      let entry = await readEntry();
      const fromCar = (await state()).pos ?? { x: carLive.x - 1, z: carLive.z };
      let approach = null;
      let walkCar = null;
      if (entry) {
        const dx = entry.x - carLive.x;
        const dz = entry.z - carLive.z;
        const len = Math.hypot(dx, dz) || 1;
        approach = { x: +(entry.x + (dx / len) * 1.0).toFixed(2), z: +(entry.z + (dz / len) * 1.0).toFixed(2) };
        walkCar = walk(`${fromCar.x},${fromCar.z};${approach.x},${approach.z};${entry.x},${entry.z}`, { stopRadius: 0.6, maxMs: 20_000 });
      } else {
        walkCar = walk(`${fromCar.x},${fromCar.z};${carLive.x},${carLive.z}`, { stopRadius: 2.2, maxMs: 15_000 });
      }
      let carVia = arrived(walkCar) ? "walk" : "tp";
      let carStand = null;
      if (!arrived(walkCar)) {
        carStand = await findVehicleStandFor(page, { defId: carDef }, {});
        carVia = carStand.ok ? "tp" : "none";
      }
      // 到门点后车若又移动（召唤完成/停车位吸附），重算门点并 TP 追上
      const liveList = (await readVehicleState(page)).vehicles || [];
      const liveByUid = carLive.uid ? liveList.filter((v) => v.uid === carLive.uid) : [];
      const liveAfter = liveByUid.at(-1) || liveList.find((v) => v.id === carLive.id);
      if (liveAfter && Math.hypot(liveAfter.x - carLive.x, liveAfter.z - carLive.z) > 1) {
        if (liveAfter.id !== carLive.id) log("car-reid", JSON.stringify({ fromId: carLive.id, toId: liveAfter.id, uid: liveAfter.uid, at: "after-walk" }));
        carLive = liveAfter;
        const entry2 = await readEntry();
        if (entry2) {
          entry = entry2;
          const tpEntry = await tpToPoint(page, entry2, { tolX: 1.0, tolZ: 1.0, tolY: 1.0 }).catch(() => ({ ok: false }));
          if (tpEntry.ok) carVia = `${carVia}+re-tp`;
        }
      }
      // walk 失败时先 TP 到门点，再复核距离
      if (carVia === "none" && entry) {
        const tpEntry = await tpToPoint(page, entry, { tolX: 1.0, tolZ: 1.0, tolY: 1.0 }).catch(() => ({ ok: false }));
        if (tpEntry.ok) carVia = "tp-entry";
      }
      // 到门后复核到车中心距离；超出安全距离直接 TP 到 entry，避免 walk 的 stopRadius=0.6 停在 2m 判据外
      let boardDist = null;
      let boardSnap = null;
      const posNow = (await readVehicleState(page)).pos;
      if (posNow) {
        boardDist = +Math.hypot(posNow.x - carLive.x, posNow.z - carLive.z).toFixed(2);
        if (boardDist > BOARD_SAFE_DIST) {
          const len = Math.hypot(posNow.x - carLive.x, posNow.z - carLive.z) || 1;
          let target = entry;
          if (!target) {
            const raw = {
              x: +(carLive.x + ((posNow.x - carLive.x) / len) * 1.45).toFixed(2),
              z: +(carLive.z + ((posNow.z - carLive.z) / len) * 1.45).toFixed(2),
              y: carLive.y,
            };
            const check = await precheckStandPoint(page, raw, { bodyRadius: 0.35 });
            target = check.ok ? check.point : null;
          }
          const tp = target
            ? await tpToPoint(page, target, { tolX: 0.3, tolZ: 0.3, tolY: 1.0 }).catch(() => ({ ok: false, reason: "tp-error" }))
            : { ok: false, reason: "no-safe-stand" };
          await page.waitForTimeout(300);
          const pos2 = (await readVehicleState(page)).pos;
          if (pos2) boardDist = +Math.hypot(pos2.x - carLive.x, pos2.z - carLive.z).toFixed(2);
          boardSnap = { target, tp, dist: boardDist };
          log("board-close", JSON.stringify(boardSnap));
        }
      }
      const boardPrompt = await readPromptData(page);
      add(10, "到车门：寻路优先 / TP 兜底",
        carVia !== "none" && (boardDist === null || boardDist <= 2.0) ? "passed" : "failed",
        `via=${carVia} walk=${arrived(walkCar) ? "ok" : walkCar?.reason ?? "fail"} tp=${carStand ? (carStand.ok ? "ok" : carStand.reason) : "-"} entry=${JSON.stringify(entry)} approach=${JSON.stringify(approach)} car=${carLive.x},${carLive.z} id=${carLive.id} dist=${boardDist} prompt=${JSON.stringify(boardPrompt)} close=${JSON.stringify(boardSnap)}`);
      if (carVia === "none") throw new Error("无法到达车门");
      if (boardDist !== null && boardDist > 2.0) {
        throw new Error(`到车门后仍超出上车半径（dist=${boardDist}，entry=${JSON.stringify(entry)}，prompt=${JSON.stringify(boardPrompt)}）`);
      }
      // 产品 enter 判定看角色朝向：站到门点后先把 yaw 对齐车辆交互点，避免「人到了但背对车门」导致上车无响应
      const facePoint = entry ? { x: entry.x, z: entry.z } : { x: carLive.x, z: carLive.z };
      const face = await faceTarget(page, facePoint, { tolerance: 0.08, maxRounds: 4 }).catch(() => null);
      log("board-face", JSON.stringify({ point: facePoint, face }));
      await logSnapshot("state-board-before");
      // 产品动作直接上车（带服务端 ack，失败原因可回查）
      const board = await actMenu(page, `veh:${carLive.id}:door`, "enter");
      const preAction = await readBoardState(page);
      log("board", JSON.stringify({ menu: `veh:${carLive.id}:door`, board, entry, approach, carId: carLive.id, carUid: carLive.uid, dist: boardDist, prompt: boardPrompt, action: preAction?.action, inCar: preAction?.inCar }));
      let boarded = false;
      try {
        await expect.poll(async () => (await readVehicleState(page)).inCar, { timeout: 8_000 }).toBe(true);
        boarded = true;
      } catch { /* fallback below */ }
      if (!boarded) {
        // 已经进入 boardEnter 动作就不要再按 E：会打断/重启，反而永远上不了车
        const act = await readBoardState(page);
        if (act?.action?.kind !== "boardEnter") {
          await selectWorldAction(page, "enter");
          const pressed = await pressAction(page, "interact");
          if (pressed.ok) {
            try {
              await expect.poll(async () => (await readVehicleState(page)).inCar, { timeout: 8_000 }).toBe(true);
              boarded = true;
            } catch { /* ignore */ }
          }
        }
      }
      const after = await readBoardState(page);
      log("boarded", JSON.stringify({ boarded, inCar: after?.inCar ?? null, pos: after?.pos ?? null, action: after?.action ?? null, dist: boardDist, prompt: boardPrompt }));
      if (!boarded) throw new Error(`上车失败（dist=${boardDist} prompt=${JSON.stringify(boardPrompt)} action=${JSON.stringify(after?.action)} board=${JSON.stringify(board)} entry=${JSON.stringify(entry)}）`);
    }
    await logSnapshot("state-board-after");
    add(11, "上车", "passed", `inCar=${(await readVehicleState(page)).inCar}`);
    await shot("06-car.png", "车门/车内");

    // 9) 驾驶可行性：A* 规划 + A* 驾驶到桥中段
    const drive = driveTo({
      to: BRIDGE_MID,
      radius: 1.05,
      margin: 24,
      maxMs: 180_000,
      planLog: testInfo.outputPath("plan-bridge.json"),
      driveLog: testInfo.outputPath("drive-bridge.log"),
    });
    log("drive-mid", JSON.stringify({ target: BRIDGE_MID, plan: drive.plan ? { ok: drive.plan.ok, reason: drive.plan.reason ?? null, waypoints: drive.plan.waypoints?.length ?? null, smoothLen: drive.plan.smoothLen ?? null, rawLen: drive.plan.rawLen ?? null, sweep: drive.plan.sweep ?? null } : null, drive: drive.drive ? { ok: drive.drive.ok, reason: drive.drive.reason ?? null, rec: drive.drive.rec ?? null, track: drive.drive.track ?? null } : null }));
    add(12, "驾驶到桥中段（A* + 闭环）", drive.plan?.ok && drive.ok ? "passed" : "failed",
      `plan=${drive.plan?.ok ? "ok" : drive.plan?.reason ?? "fail"} drive=${drive.ok ? "ok" : drive.drive?.reason ?? "fail"} track=${JSON.stringify(drive.drive?.track ?? null)}`);
    expect(drive.plan?.ok, `A* 规划失败（${drive.plan?.reason}）`).toBe(true);
    expect(drive.ok, `驾驶失败（${drive.drive?.reason}）`).toBe(true);
    await shot("07-bridge.png", "桥中段");

    // 10) 开到桥出口并冲线：按住 W，直到州地图/新场景出现（产品状态闭环）
    const driveNear = driveTo({
      to: BRIDGE_NEAR,
      radius: 1.05,
      margin: 10,
      maxMs: 60_000,
      planLog: testInfo.outputPath("plan-near.json"),
      driveLog: testInfo.outputPath("drive-near.log"),
    });
    log("drive-near", JSON.stringify({ target: BRIDGE_NEAR, plan: driveNear.plan ? { ok: driveNear.plan.ok, reason: driveNear.plan.reason ?? null, waypoints: driveNear.plan.waypoints?.length ?? null, smoothLen: driveNear.plan.smoothLen ?? null, rawLen: driveNear.plan.rawLen ?? null } : null, drive: driveNear.drive ? { ok: driveNear.drive.ok, reason: driveNear.drive.reason ?? null, rec: driveNear.drive.rec ?? null } : null }));
    add(13, "开到桥出口", driveNear.plan?.ok && driveNear.ok ? "passed" : "failed",
      `plan=${driveNear.plan?.ok ? "ok" : driveNear.plan?.reason ?? "fail"} drive=${driveNear.ok ? "ok" : driveNear.drive?.reason ?? "fail"}`);
    expect(driveNear.plan?.ok, `A* 规划到桥出口失败（${driveNear.plan?.reason}）`).toBe(true);
    expect(driveNear.ok, `驾驶到桥出口失败（${driveNear.drive?.reason}）`).toBe(true);
    await shot("08-near.png", "桥出口");

    let loadFailure = null;
    let exitHandled = 0;
    let lastMode = null;
    let lastLoggedMode = null;
    let hadScene = false;
    // 到达迈阿密的产品硬判据（case ROW-032 success.md S5）：loc=roam 且 guide.done 含 enter_miami。
    // 新版 roam 场景加载约 78s，州地图只是中间态；用产品状态而非加载层判定终态，避免 60s 窗口误判超时。
    const arrivedMiami = (ms) => Boolean(ms && ms.loc === "roam" && (ms.done ?? []).includes("enter_miami"));
    const crossed = await holdKeyUntil(page, "w", async () => {
      const rd = await readReadiness(page);
      lastMode = rd.mode;
      if (rd.mode === "scene" && rd.locId) hadScene = true;
      const ms = await mapState();
      if (arrivedMiami(ms)) {
        log("miami", JSON.stringify({ loc: ms.loc, done: ms.done, quest: ms.quest }));
        return true;
      }
      if (ms?.mapVisible && (ms.targetVisible || ms.pins > 0)) {
        log("map", JSON.stringify({ mapVisible: ms.mapVisible, targetVisible: ms.targetVisible, pins: ms.pins, loc: ms.loc, done: ms.done }));
        return true;
      }
      if (rd.mode !== lastLoggedMode) {
        lastLoggedMode = rd.mode;
        log("cross", JSON.stringify({ mode: rd.mode, loadingDone: rd.loadingDone, pins: rd.pins, locId: rd.locId, failure: rd.failure, map: ms?.mapVisible ?? false }));
      }
      if (rd.failure) { loadFailure = rd; return true; }
      if (!rd.loadingDone) return false;
      if (rd.mode === "realm") return true;
      if (rd.mode === "scene" && rd.locId && rd.locId !== "motel") return true;
      // 出口菜单（离开/前往）出现时先确认，再继续等州地图
      const st = await readVehicleState(page);
      const exitish = (st.menuActions ?? []).find((a) => /exit|leave|travel|map|go|离开|前往/i.test(String(a)));
      if (exitish && exitHandled < 3) {
        exitHandled += 1;
        await selectWorldAction(page, exitish).catch(() => null);
        await pressAction(page, "interact").catch(() => null);
        return false;
      }
      return false;
    }, { timeoutMs: 180_000, intervalMs: 500 });
    if (loadFailure) throw new Error(`冲线后加载失败：${loadFailure.failureText}`);
    // 首次进 roam 的产品「城内身份」提示卡会遮住街景；按参考实现关掉，保证终态截图/输入可用。
    for (let i = 0; i < 6; i += 1) {
      const known = page.locator('.dialog-shell button:has-text("知道了")').first();
      if (!(await known.count())) break;
      await known.click({ force: true, timeout: 3_000 }).catch(() => null);
      await page.waitForTimeout(500);
    }
    await page.waitForTimeout(2_000);
    const finalMap = await mapState();
    log("cross-done", JSON.stringify({ ok: crossed.ok, mode: lastMode, hadScene, exitMenus: exitHandled, reason: crossed.reason ?? null, map: finalMap }));
    const mapOk = Boolean(finalMap?.mapVisible && (finalMap.targetVisible || finalMap.pins > 0));
    const arrivedOk = mapOk || arrivedMiami(finalMap);
    const taskDone = finalMap?.done ?? [];
    const taskByGuide = ["rent_and_board", "enter_miami", "city_enter"].some((x) => taskDone.includes(x));
    const taskByQuest = /迈阿密|全局地图/.test(finalMap?.quest ?? "");
    const taskOk = taskByGuide || taskByQuest;
    add(14, "冲线闭环", crossed.ok && arrivedOk ? "passed" : "failed",
      `mode=${lastMode} arrived=${arrivedOk} map=${mapOk} miami=${arrivedMiami(finalMap)} target=${finalMap?.targetVisible} pins=${finalMap?.pins} done=${(finalMap?.done ?? []).join("|")} quest=${finalMap?.quest ?? "-"} exitMenus=${exitHandled} reason=${crossed.reason ?? "-"}`);
    expect(crossed.ok, `冲线未闭环（${crossed.reason ?? "timeout"}）`).toBe(true);
    expect(arrivedOk, "应完成冲线闭环（州地图选迈亚港进入，或已在 roam 且 enter_miami 完成）").toBe(true);
    expect(taskOk, "任务状态应处于驾车前往迈阿密/进城后阶段（guide 或地图任务文本）").toBe(true);
    await shot("09-cross.png", "冲线后迈阿密终态");
    log("state-cross", JSON.stringify(await readReadiness(page)));

    add(15, "总览", "passed",
      `lenny=${lennyVia} terminal=${termVia} car=${(await readVehicleState(page)).inCar ? "in-car" : "foot"} drive=${drive.ok ? "ok" : "fail"} cross=${crossed.ok ? "ok" : "fail"} resetHadPistol=${resetHadPistol}`);
    add(16, "证据截图完整性", shots.length >= 9 ? "passed" : "failed",
      `shots=${shots.length} sizes=${shots.map((s) => s.size).join("|")}`);
    expect(shots.length, "证据截图数量应 ≥9").toBeGreaterThanOrEqual(9);
    testInfo.annotations.push({
      type: "text-check",
      description: `chain: resetHadPistol=${resetHadPistol} claim=${hadPistol ? "existing" : "fresh"} lenny=${lennyVia} term=${termVia} drive=${drive.ok ? "ok" : "fail"} cross=${crossed.ok ? "ok" : "fail"}`,
    });
    save();
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
