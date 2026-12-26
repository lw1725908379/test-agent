/**
 * ROW-032 驾车前往迈阿密（A* 规划 + Pure Pursuit 闭环跟踪 + 跨桥离岛 + 州地图进入）→ 前置校验（任务 enter_miami + 场景有车）→ 环境预检 → 起点归一（已在车内或车门 enter 上车）→ A* 规划并真实驾驶到桥中段 → 开到桥出口并冲线（等州地图）→ 州地图选「迈亚港」pin 并进入 → 等载入确认 locId=roam / 迈阿密海滨特区 → 关闭提示卡 → 到达与任务校验
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次执行；GM 只做 setup（场景由 fixture 按 cases.json scene=motel 走 travel.go 归一；车门站位 findVehicleStandFor 先按产品 seatEntryPoint/grid 预计算再单次 tpToPoint + 正对车门；车辆依赖场景已有车，不在此召唤）；驾驶全程真实键盘：driveTo = drive-planner A* 预规划（drive.mjs planDrivePath）+ drive-coach Pure Pursuit 闭环跟踪（driveAlong，CLI execFileSync，超时 maxMs+60s）；
 *   - 冲线 / 切场景会触发页面导航，evaluate 执行上下文销毁：状态读取走 safeState / readReadiness（内部 catch→null / unknown，视为未到位继续轮询）；载入期不发新输入（rn-dialog）；加载失败态 data-state="failure" 立即停止按键并抛错；
 *   - 州地图 pin 与进入入口走 UI 契约解析（ui-contract.mjs resolveByContract：realmPin = role button + accessible name「迈亚港」；realmEnter = 「进入」按钮），点击走 robustClick（click 8s → 坐标点击 → dispatchEvent）并记录实际路径；可能不存在的读取全部走 safe*（count 守卫 + 短超时），避免 locator 自动等待挂死轮询；
 *   - 硬断言只读产品权威状态：driveTo 的 plan.ok / drive.ok（否则 throw [product]）、maxCrossTrack<=1m、冲线后州地图 realm.ok（否则 throw）、pin aria-pressed==="true"、进入入口可见且 enabled 且无错误 toast、URL location=roam、locId|locName|loading|.hud-locname 联合等式、guideDone 含 enter_miami、loading=false；质量指标（rec / hits / 横 track / pullOut / sceneReady / realm 耗时 / waypoints / quest / 覆盖 / 4K / hy4）记录 info 并汇总 quality-violations 附件；
 *   - 等待全部由产品状态驱动：holdKeyUntil 每 400ms（timeout 30s）、waitForReady（scene, timeout 120s, stableMs 400）、URL poll 60s、场景状态 poll 90s、pin/enter 可见性 poll 30s/15s/10s；
 *   - RN_DEBUG=1 为 debug-weak：跳过 activeStep / vehicles 前置，仅断言 final.locId==="roam"（质量指标仍记录）；
 *   - 截图用 page.screenshot 直接落盘、步骤快照与质量汇总挂 steps / quality-violations 附件（按当前实现如实记录，未写 result.json / 未做 >1KB 校验）。
 *
 * 业务流（单 test，一次前置）：
 *
 * S0 前置校验（任务状态 + 车辆存在）
 *   前置：起始状态用 safeState() 最多重试 20 次 × 1s 读取（仍失败 → throw [flow] 起始状态读取失败）；assertVehicleStateShape(st, expect, "start")；截 start.png
 *   动作：checkPreconditions(st,{locId:"motel"})；DEBUG 时结束前置校验；否则校验 st.activeStep==="enter_miami"（由 guideDone 按 CHAIN 顺序推导）、(st.vehicles||[]).length>0
 *   断言：不满足 → data-precondition skip（scene / state）
 *   证据：start.png
 *   结果：确认 motel、当前任务为「驾车前往迈阿密」且场景有车
 *
 * S1 环境预检
 *   前置：S0 通过
 *   动作：closeIntro(page)（clearOcclusion allowPromptMenu + 最多 3 次按 E 关 .dialog-shell）→ ensureInput(page,{timeoutMs:3_000})
 *   断言：ensureInput !ok → data-precondition skip（带 reason ?? overlay.state）
 *   证据：无独立截图（结果进 steps 附件）
 *   结果：输入可用、无遮挡
 *
 * S2 起点归一：已在车内或轻量上车
 *   前置：S1 完成
 *   动作：st=safeState() ?? st；若 st.inCar===true → setup={mode:"already-in-car"}；否则 findVehicleStandFor(page,{defId:"rental"},{}) → !ok 时 data-precondition skip（找不到车门站位，先跑 ROW-030/031）→ selectWorldAction(page,"enter") → press "e" → expect.poll safeState()?.inCar===true（timeout 8s, intervals [300,600,1000]）→ setup={mode:"door-board", stand}
 *   断言：已在车内免上车；否则 poll 到 inCar=true（超时失败）
 *   证据：无独立截图（setup 写入 steps 附件）
 *   结果：玩家坐在驾驶位，准备真实驾驶
 *
 * S3 A* 规划并驾驶到桥中段
 *   前置：S2 完成（在车内）
 *   动作：driveTo({to:BRIDGE_MID=[138,40], radius:1.05, margin:24, maxMs:180_000, planLog:testInfo.outputPath("plan-bridge.json"), driveLog:testInfo.outputPath("coach-bridge.log")}) → A* 预规划 + Pure Pursuit 跟踪；截 bridge.png
 *   断言：!drive1.plan.ok → throw [product] A* 规划到桥中段失败（带 reason / sweep）；!drive1.drive.ok → throw [product] 驾驶到桥中段失败（带 reason / rec，assert A0 / A1）
 *   证据：bridge.png（日志附件 plan-bridge.json、coach-bridge.log）
 *   结果：车辆沿 A* 途径点真实驾驶到达桥中段
 *
 * S4 开到桥出口并冲线（等州地图就绪）
 *   前置：S3 完成
 *   动作：driveTo({to:BRIDGE_NEAR=[138,30], radius:1.05, margin:10, maxMs:60_000, planLog:"plan-near.json", driveLog:"coach-near.log"}) → realmNear；holdKeyUntil(page,"w", predicate, {timeoutMs:30_000, intervalMs:400})：每轮读 readReadiness → failure 记 loadFailure 并返回 true 停止按键；!loadingDone 继续等（不输入）；出现出口菜单（promptTitle 非空且 menuActions 匹配 /exit|leave|travel|map|go|离开|前往/i，最多处理 3 次）则 selectWorldAction + press "e"；州地图就绪 = rd.mode==="realm" 且 resolvePin("迈亚港").loc 可解析；realmTrace 只记事件变化；截 realm.png
 *   断言：loadFailure → throw [product] 冲线后加载失败（data-state / role / failureText）；!realm.ok → throw [product] 冲线后未出现州地图（带 near / trace / reason，assert A3）
 *   证据：realm.png（日志附件 plan-near.json、coach-near.log）
 *   结果：冲过桥线后进入州地图，目标 pin「迈亚港」可解析
 *
 * S5 州地图按 id 选择「迈亚港」并进入
 *   前置：S4 州地图已打开
 *   动作：resolvePin("迈亚港") 取 loc/how/title/pressed/disabled/departure → !loc 时 attach ui-candidates-pin-not-found + throw；pin.loc.waitFor visible timeout 30s；pin.disabled||pin.departure → attach ui-candidates-pin-disabled + throw；pressedBefore=aria-pressed；非 "true" 时 robustClick(pin.loc)（记录 click/mouse/dispatch）；expect.poll aria-pressed==="true"（timeout 15s, intervals [200,500,1000]）；截 realm-selected.png；expect.poll 解析进入入口：readReadiness 未 loadingDone → "loading"，resolveEnter() 无 loc → "no-enter"，有 loc → "visible"（timeout 30s, intervals [300,600,1000]）；enter 为空 → attach enter-not-found + throw；enter.settlement（存在 button.realm-enter:has-text("购买据点")）→ throw；enter.disabled||ariaDisabled==="true" → attach ui-candidates-enter-blocked + throw（带 p.realm-enter-reason 文案）；poll locatorState(enter.loc,"isEnabled")===true（timeout 10s）；toastsBefore=readToasts(page)；robustClick(enter.loc)；最多 8 次 × 250ms 读 toastsAfter，比对点击后新增 toast（text/cls 均新），命中 /失败|无法|不可|权限|不足|错误|error|fail/i 或 cls /bad|error|fail/i → throw；realmSel 记录 pin/enter/resolve 与点击路径
 *   断言：pin aria-pressed==="true"（A4）；进入入口可用（A5）；pin 缺失 / 出发地禁用 / 入口禁用或被拦 / 变成购买据点 / 点击后新增错误 toast → throw [product] 失败
 *   证据：realm-selected.png
 *   结果：选中「迈亚港」并触发 travel.go 进入，无产品报错 toast
 *
 * S6 等待载入并确认进入迈阿密（状态/id 校验）
 *   前置：S5 已点击进入
 *   动作：waitForReady(page,{expect:"scene", timeoutMs:120_000, stableMs:400})（加载层隐藏 + __game.loc + window.__view 连续稳定 400ms，failure 立即返回）；poll URL searchParams.get("location")==="roam"（timeout 60s, intervals [500,1000,2000]）；poll safeState() 拼 `locId|locName|loading|.hud-locname` === `roam|迈阿密海滨特区|false|迈阿密海滨特区`（timeout 90s, intervals [1000,2000,3000]）；arrived=safeState()；readyInfo={ms,samples,last}；截 miami.png
 *   断言：!ready.ok → throw [product] 进入后场景未就绪（reason/samples/ms，A15）；URL location=roam（A14）；联合状态等式（A6/A7/A9 的运行时来源）；超时即失败
 *   证据：miami.png
 *   结果：进入迈阿密海滨特区（locId=roam、loading=false、HUD 地名一致）
 *
 * S7 关闭提示卡
 *   前置：S6 已到达迈阿密
 *   动作：最多 6 轮：查 .dialog-shell button:has-text("知道了")，存在则 click({force:true, timeout:3000}) 后 wait 700ms，直到无按钮
 *   断言：过渡清理，不产生独立断言
 *   证据：无独立截图（结果进 steps 附件）
 *   结果：清除到达提示卡，避免遮挡
 *
 * Z 收尾：final=safeState()（最多 5 次 × 1s 重试，仍失败 → throw [flow] 读取最终状态失败）；env=page.evaluate 读取 fullscreenElement / 实际分辨率 / 分辨率上限 / innerWidth / innerHeight / dpr 计算 is4k（仅 info）；attach steps JSON（mode/setup/drive1/realmNear/realm/realmTrace/realmSel/readyInfo/env/arrived/final）
 *
 * S8 到达与任务校验
 *   前置：final / drive1 / realmSel / env 已就绪，steps 附件已挂
 *   动作：quality()/noteText() 将指标写入 text-check annotation；violations 非空 → console.warn + attach quality-violations JSON
 *   断言：① 硬（过程 throw 已保证）：drive1.plan.ok===true（A0）；drive1.drive.ok===true（A1）；州地图打开 realm.ok===true（A3）；pin 选中（A4）；进入入口可用并点击（A5，realm-selected.png）；waitForReady scene 就绪（A15）
 *        ② 硬（到达）：drive1.drive.maxCrossTrack <= 1（A2，阈值 1m）；final.locId==="roam"（A6）；final.locName==="迈阿密海滨特区"（A7）；final.guideDone 含 "enter_miami"（A8）；final.loading===false（A9）
 *        ③ info（text-check annotation，不判失败；超阈值仅汇总 quality-violations 附件）：横 track 分段、冲线段横 track、rec===0（A10）、hits===0（A13）、pullOut.len>0、sceneReady<=60000ms、realm<=15000ms、覆盖动态车辆 / 交互物障碍 / 无碰撞体明细、hy4 强制自检与仲裁、4K 出图合规、避障参数、waypoints>=2（A11）、quest 匹配 /找地方躲好|戴上面具/（A12）
 *        ④ DEBUG 模式走弱校验：final.locId==="roam"
 *   证据：start.png、bridge.png、realm.png、miami.png、realm-selected.png（日志附件 plan-bridge.json、coach-bridge.log、plan-near.json、coach-near.log；另 attach steps、ui-candidates-*、quality-violations）
 *   结果：全程真实驾驶跨桥到州地图并进入迈阿密，任务推进 enter_miami 完成、任务卡切到后续
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；均为整链 skip）：
 *   - scene：st.locId !== "motel"（checkPreconditions locId=motel）
 *   - state：st.activeStep !== "enter_miami"（当前任务不是「驾车前往迈阿密」）；(st.vehicles||[]).length === 0（场景没有车辆，先跑 ROW-030/031）；DEBUG=1 时跳过这两项前置
 *   - input：ensureInput !ok（overlay/loading/焦点/文本焦点/session-kicked 等，timeoutMs 3000）；findVehicleStandFor !ok（找不到车门站位，no-vehicle / no-enter-menu / trunk-menu / land-invalid；已 inCar 时跳过上车直接 mode=already-in-car）
 *   - inventory：无
 *   - 失败非 skip（流程 / 产品）：起始或最终状态持续读取失败 → throw [flow]；A* 规划失败、驾驶失败、冲线后加载失败、未出现州地图、pin 缺失 / 出发地不可选、进入入口缺失 / 被拦 / 变成「购买据点」、点击进入后新增错误 toast、进入后场景未就绪 / URL 非 roam / 状态未到迈阿密 → throw [product] 失败并留注截图 / 附件
 *
 * 资源预算：无 registryKey / markConsumed 登记；持久状态推进（不可逆）：车辆跨桥 → travel.go 进入迈阿密（locId=roam、locName=迈阿密海滨特区），guide.done 新增 enter_miami，任务卡切到后续（找地方躲好 / 戴上面具），账号不再回到火烈鸟礁起点；下一轮 / 后续用例需按新进度或重置；临时产物（plan-bridge.json、coach-bridge.log、plan-near.json、coach-near.log）写入 testInfo.outputPath。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   start.png、bridge.png、realm.png、miami.png、realm-selected.png
 *
 * 断言顺序：S0 前置 skip → S1 输入门禁 → S2 起点归一（上车）→ S3 A* 规划 + 驾驶到桥中段（plan/drive 失败即 throw，bridge.png）→ S4 冲线 holdKeyUntil 等州地图（失败即 throw，realm.png）→ S5 pin 选择 + 进入（aria-pressed / 入口可用，realm-selected.png）→ S6 就绪门 + URL + 三字段状态等式（miami.png）→ S7 关提示卡 → Z 收尾采样/attach → S8 质量 info（violations 告警 + 附件）→ 严格模式统一硬断言（maxCrossTrack → locId → locName → guideDone enter_miami → loading）。
 * 预期耗时：约 4–6 分钟（A* 规划 + 驾驶至桥中段 maxMs 上限 180s；桥出口段 60s；冲线 holdKeyUntil ≤30s；进入等待 ready ≤120s / URL ≤60s / 状态 ≤90s；提示卡关闭最多 6×0.7s；playwright.config 全局单用例 timeout 300s，spec 未单独 test.setTimeout，实际由 runner 续租 / 超时机制控制，以最新代码为准）。
 */

import { test, expect } from "../fixtures.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { selectWorldAction } from "../../tools/recorder/lumine2/case-point-lib.mjs";
import { checkPreconditions } from "../flows/preconditions.mjs";
import { driveTo, holdKeyUntil } from "../flows/drive.mjs";
import { findVehicleStandFor } from "../flows/vehicle-stand.mjs";
import { assertVehicleStateShape, readVehicleState } from "../flows/vehicle-state.mjs";
import { readReadiness, waitForReady, readToasts } from "../flows/ready.mjs";
import { UI_CONTRACTS, resolveByContract, safeAttr, safeState as locatorState, safeText, safeCount, listCandidates } from "../flows/ui-contract.mjs";

// ROW-032：驾车前往迈阿密（A* 预规划 + Pure Pursuit 闭环跟踪 + 跨桥离岛 + 州地图进入）。
// GM 只做 setup（直进 / 传送 / 终端召唤租车）；驾驶全程真实键盘（drive-planner + drive-coach）。
const BRIDGE_MID = [138, 40]; // 桥中段（A* 目标）
const BRIDGE_NEAR = [138, 30]; // 桥出口线附近
const MAX_CROSS_TRACK = 1; // verifier：横track ≤ 1m
const MIAMI_NAME = "迈阿密海滨特区";
const PIN_NAME = "迈亚港"; // 州地图 pin 的稳定 id（title / aria-label / .realm-landmark-name）
const DEBUG = process.env.RN_DEBUG === "1";

test.describe.configure({ retries: 0 });

test.describe("ROW-032 驾车前往迈阿密（A* + Pure Pursuit）", () => {
  test("已在车内或轻量上车 → A* 规划 → 真实驾驶跨桥 → 州地图进迈亚港", async ({ game }, testInfo) => {
    const { page } = game;
    // 冲线 / 切场景会触发页面导航，导航期 evaluate 的 execution context 会被销毁：
    // 读取失败一律当作「还没到位」，继续轮询，不把导航误判成用例失败。
    const safeState = async () => {
      try {
        return await readVehicleState(page);
      } catch {
        return null;
      }
    };
    // 载入层判定走就绪探针（与产品源码判据对齐：.loading-screen 的 hidden / data-state）；
    // 导航期 evaluate 会被销毁 → 探针内部 catch，不抛给调用方；载入期不发新输入
    const loadingVisible = async () => !(await readReadiness(page)).loadingDone;
    // 失败时把契约尝试路径 + 可见候选快照挂到报告里（不穷举 DOM，靠快照归因/自愈）
    const attachCandidates = async (tag, info) => {
      await testInfo.attach(`ui-candidates-${tag}`, {
        body: JSON.stringify({ tag, ...info, candidates: info.candidates ?? await listCandidates(page, { role: "button" }) }, null, 2),
        contentType: "application/json",
      }).catch(() => undefined);
    };
    // 州地图 pin：契约 = role:button + accessible name（产品对出发地会加「 · 当前出发地」且 disabled）
    const resolvePin = async (name) => {
      const r = await resolveByContract(page, UI_CONTRACTS.realmPin, { name });
      if (!r.ok) return { loc: null, how: null, attempts: r.attempts, candidates: r.candidates, llm: r.llm ?? null };
      const [title, pressed, disabled, cls] = await Promise.all([
        safeAttr(r.loc, "title"), safeAttr(r.loc, "aria-pressed"), locatorState(r.loc, "isDisabled"), safeAttr(r.loc, "class"),
      ]);
      return {
        loc: r.loc, how: r.how, title, pressed, disabled: disabled === true,
        departure: String(cls ?? "").includes("is-departure"),
        attempts: r.attempts, candidates: r.candidates, llm: r.llm ?? null,
      };
    };
    // 进入入口：契约 = role:button + 文案「进入」（class 仅兜底）；被拦时读产品给的原因。
    // 注意：所有「可能不存在」的读取都走 safe*（count 守卫 + 短超时），否则 locator 自动等待会把轮询挂死。
    const resolveEnter = async () => {
      const r = await resolveByContract(page, UI_CONTRACTS.realmEnter);
      if (!r.ok) {
        return { loc: null, how: null, attempts: r.attempts, candidates: r.candidates, llm: r.llm ?? null, label: "", disabled: null, ariaDisabled: null, reason: "", settlement: false };
      }
      const [label, disabled, ariaDisabled, reason, settlement] = await Promise.all([
        safeText(r.loc),
        locatorState(r.loc, "isDisabled"),
        safeAttr(r.loc, "aria-disabled"),
        safeText(page.locator("p.realm-enter-reason").first()),
        safeCount(page.locator('button.realm-enter:has-text("购买据点")')),
      ]);
      return {
        loc: r.loc, how: r.how, label, disabled: disabled === true, ariaDisabled, reason, settlement: settlement > 0,
        attempts: r.attempts, candidates: r.candidates, llm: r.llm ?? null,
      };
    };
    // 点击兜底：被遮挡 / 指针锁时依次尝试 click → 坐标点击 → 事件派发，并记录实际路径
    const robustClick = async (loc) => {
      try {
        await loc.click({ timeout: 8_000 });
        return "click";
      } catch {
        try {
          const box = await loc.boundingBox();
          if (box) {
            await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
            return "mouse";
          }
        } catch { /* ignore */ }
        await loc.dispatchEvent("click").catch(() => undefined);
        return "dispatch";
      }
    };
    let st = null;
    for (let i = 0; i < 20 && !st; i += 1) {
      st = await safeState();
      if (!st) await page.waitForTimeout(1_000);
    }
    if (!st) {
      throw new Error("[flow] 起始状态读取失败（页面持续导航，evaluate 上下文不可用）");
    }
    assertVehicleStateShape(st, expect, "start");
    await page.screenshot({ path: testInfo.outputPath("start.png") }).catch(() => {});

    await test.step("前置校验（任务状态 + 车辆存在）", async () => {
      const pre = checkPreconditions(st, { locId: "motel" });
      if (!pre.ok) {
        throw new Error( `data-precondition: ${pre.failures.join("; ")}`);
      }
      if (DEBUG) return;
      // 任务状态：当前 step 必须是 enter_miami（guide.ts:223「驾车前往迈阿密」）
      if (st.activeStep !== "enter_miami") {
        throw new Error( `data-precondition: 当前任务不是 enter_miami（activeStep=${st.activeStep}, guideDone=${JSON.stringify(st.guideDone)}）`);
      }
      // 车辆存在：场景有车即可（uid/defId 由后续步骤使用）
      if (!(st.vehicles || []).length) {
        throw new Error( "data-precondition: 场景没有车辆（vehicles=[]；先跑 ROW-030/031）");
      }
    });

    await test.step("环境预检", async () => {
      await closeIntro(page);
      const ub = await ensureInput(page, { timeoutMs: 3_000 });
      if (!ub.ok) {
        throw new Error( `data-precondition: 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
      }
    });

    let setup = null;
    await test.step("起点归一：已在车内或轻量上车", async () => {
      st = (await safeState()) ?? st;
      if (st.inCar) {
        setup = { mode: "already-in-car" };
        return;
      }
      const vs = await findVehicleStandFor(page, { defId: "rental" }, {});
      if (!vs.ok) {
        throw new Error( `data-precondition: 找不到车门站位（reason=${vs.reason}；先跑 ROW-030/031）`);
      }
      await selectWorldAction(page, "enter");
      await page.keyboard.press("e");
      await expect.poll(async () => (await safeState())?.inCar ?? false, { timeout: 8_000, intervals: [300, 600, 1_000] })
        .toBe(true);
      setup = { mode: "door-board", stand: vs.stand };
    });

    let drive1 = null;
    await test.step("A* 规划并驾驶到桥中段", async () => {
      drive1 = driveTo({
        to: BRIDGE_MID,
        radius: 1.05,
        margin: 24,
        maxMs: 180_000,
        planLog: testInfo.outputPath("plan-bridge.json"),
        driveLog: testInfo.outputPath("coach-bridge.log"),
      });
      if (!drive1.plan.ok) {
        throw new Error(`[product] A* 规划到桥中段失败（reason=${drive1.plan.reason}, sweep=${JSON.stringify(drive1.plan.sweep)}）`);
      }
      if (!drive1.drive.ok) {
        throw new Error(`[product] 驾驶到桥中段失败（reason=${drive1.drive.reason}, rec=${drive1.drive.rec}）`);
      }
      await page.screenshot({ path: testInfo.outputPath("bridge.png") }).catch(() => {});
    });

    let realm = null;
    let realmNear = null; // 冲线段（桥出口前）的 plan/drive 证据
    const realmTrace = [];
    const noteRealm = (ev) => {
      // 只记录事件变化，避免轮询把 steps 撑大
      const last = realmTrace[realmTrace.length - 1];
      if (last && last.ev === ev.ev && last.how === ev.how) return;
      realmTrace.push(ev);
    };
    await test.step("开到桥出口并冲线（等州地图就绪）", async () => {
      realmNear = driveTo({
        to: BRIDGE_NEAR,
        radius: 1.05,
        margin: 10,
        maxMs: 60_000,
        planLog: testInfo.outputPath("plan-near.json"),
        driveLog: testInfo.outputPath("coach-near.log"),
      });
      let exitMenuHandled = 0;
      let loadFailure = null;
      realm = await holdKeyUntil(page, "w", async () => {
        const rd = await readReadiness(page);
        // 产品加载失败态（data-state="failure" + role=alert）：立刻停止按键并把原因带出去
        if (rd.failure) { loadFailure = rd; noteRealm({ ev: "load-failure", state: rd.state, text: rd.failureText }); return true; }
        // 载入期不发新输入（rn-dialog：载入阶段禁止键盘输入）
        if (!rd.loadingDone) { noteRealm({ ev: "loading", state: rd.state }); return false; }
        // 出口若弹菜单（需按 E 确认离开），先处理再继续等州地图
        const st = await safeState();
        const acts = st?.menuActions ?? [];
        const exitish = acts.find((a) => /exit|leave|travel|map|go|离开|前往/i.test(String(a)));
        if (st?.promptTitle && exitish && exitMenuHandled < 3) {
          exitMenuHandled += 1;
          noteRealm({ ev: "exit-menu", title: st.promptTitle, actions: acts, picked: exitish });
          await selectWorldAction(page, exitish).catch(() => undefined);
          await page.keyboard.press("e");
          return false;
        }
        // 州地图就绪 = 探针判定 realm 模式（pins>0 且 loc=null）+ 目标 pin 可解析
        const pin = await resolvePin(PIN_NAME);
        if (rd.mode === "realm" && pin.loc) { noteRealm({ ev: "pin", how: pin.how, mode: rd.mode, pins: rd.pins }); return true; }
        noteRealm({ ev: "wait", mode: rd.mode, pins: rd.pins, nav: rd.nav });
        return false;
      }, { timeoutMs: 30_000, intervalMs: 400 });
      await page.screenshot({ path: testInfo.outputPath("realm.png") }).catch(() => {});
      if (loadFailure) {
        throw new Error(`[product] 冲线后加载失败（data-state=${loadFailure.state}, role=${loadFailure.role}）：${loadFailure.failureText}`);
      }
      if (!realm.ok) {
        throw new Error(`[product] 冲线后未出现州地图（near=${JSON.stringify({ ok: realmNear?.ok, stage: realmNear?.stage })}, trace=${JSON.stringify(realmTrace.slice(-6))}, reason=${realm.reason ?? ""}）`);
      }
    });

    let realmSel = null;
    await test.step("州地图按 id 选择「迈亚港」并进入", async () => {
      const pin = await resolvePin(PIN_NAME);
      if (!pin.loc) {
        await attachCandidates("pin-not-found", { attempts: pin.attempts, candidates: pin.candidates, llm: pin.llm });
        throw new Error(`[product] 州地图没有「${PIN_NAME}」pin（attempts=${JSON.stringify(pin.attempts)}, trace=${JSON.stringify(realmTrace.slice(-6))}）`);
      }
      await pin.loc.waitFor({ state: "visible", timeout: 30_000 });
      // 出发地 pin 被产品禁用（disabled + is-departure + title 带「当前出发地」）：不能点，直接报原因
      if (pin.disabled || pin.departure) {
        await attachCandidates("pin-disabled", { pin: { how: pin.how, title: pin.title, disabled: pin.disabled, departure: pin.departure } });
        throw new Error(`[product] 「${PIN_NAME}」pin 不可选（disabled=${pin.disabled}, is-departure=${pin.departure}, title=${pin.title}）`);
      }
      const pressedBefore = await safeAttr(pin.loc, "aria-pressed");
      let pinClick = "already-selected";
      if (pressedBefore !== "true") pinClick = await robustClick(pin.loc);
      // 选中态以 aria-pressed=true 为准（状态校验，不用固定 sleep）
      await expect.poll(async () => await safeAttr(pin.loc, "aria-pressed"), { timeout: 15_000, intervals: [200, 500, 1_000] })
        .toBe("true");
      await page.screenshot({ path: testInfo.outputPath("realm-selected.png") }).catch(() => {});
      // 进入入口：等它出现（期间可能有加载层）。解析器只返回**可见**候选（逐个 nth 检查，
      // 避免多匹配时落到隐藏副本或触发 strict 违规），这里不再自行判可见性
      let enter = null;
      await expect.poll(async () => {
        if (await loadingVisible()) return "loading";
        const r = await resolveEnter();
        if (!r.loc) return "no-enter";
        enter = r;
        return "visible";
      }, { timeout: 30_000, intervals: [300, 600, 1_000] }).toBe("visible");
      if (!enter) {
        await attachCandidates("enter-not-found", { note: "轮询期间始终 no-enter/loading" });
        throw new Error("[product] 州地图没有可用的进入入口（no-enter）");
      }
      if (enter.settlement) {
        throw new Error(`[product] 进入入口变成「购买据点」（settlementId 流程），不是本次要验的进入：label=${enter.label}`);
      }
      if (enter.disabled || enter.ariaDisabled === "true") {
        await attachCandidates("enter-blocked", { enter: { how: enter.how, label: enter.label, reason: enter.reason, attempts: enter.attempts } });
        throw new Error(`[product] 进入被产品拦截（disabled=${enter.disabled}, aria-disabled=${enter.ariaDisabled}）：label=${enter.label}，reason=${enter.reason || "(无)"}`);
      }
      await expect.poll(async () => (await locatorState(enter.loc, "isEnabled")) === true, { timeout: 10_000, intervals: [300, 600] })
        .toBe(true);
      // 产品对 travel.go 失败只用 toast 报错（不抛异常）；`.hud-toasts` 里还混着常驻警报/字幕，
      // 所以只比对「点击后新增」的 toast，避免误判
      const toastsBefore = await readToasts(page);
      const enterClick = await robustClick(enter.loc);
      let badToast = null;
      let toastsAfter = [];
      for (let i = 0; i < 8 && !badToast; i += 1) {
        toastsAfter = await readToasts(page);
        const fresh = toastsAfter.filter((t) => !toastsBefore.some((b) => b.text === t.text && b.cls === t.cls));
        badToast = fresh.find((t) => /失败|无法|不可|权限|不足|错误|error|fail/i.test(t.text) || /bad|error|fail/i.test(t.cls)) ?? null;
        if (!badToast) await page.waitForTimeout(250);
      }
      if (badToast) {
        throw new Error(`[product] 点击进入后产品 toast 报错：${badToast.text}（cls=${badToast.cls}）`);
      }
      realmSel = {
        pin: pin.how, pinTitle: pin.title, pinLlm: pin.llm, pinAttempts: pin.attempts, pressedBefore, pinClick,
        enter: enter.how, enterLabel: enter.label, enterLlm: enter.llm, enterAttempts: enter.attempts,
        enterClick, toastsBefore, toastsAfter,
      };
    });

    let arrived = null;
    let readyInfo = null;
    await test.step("等待载入并确认进入迈阿密（状态/id 校验）", async () => {
      // ① 载入层消失（DOM 判定，导航期安全）
      // ① 产品就绪门（源码判据）：加载层结束 + __game.loc + window.__view，连续稳定 stableMs
      const ready = await waitForReady(page, { expect: "scene", timeoutMs: 120_000, stableMs: 400 });
      if (!ready.ok) {
        throw new Error(`[product] 进入后场景未就绪（${ready.reason}，samples=${ready.samples}, ms=${ready.ms}）`);
      }
      // ② 路由 id：URL 出现 location=roam
      await expect.poll(async () => {
        try { return new URL(page.url()).searchParams.get("location") ?? "none"; } catch { return "bad-url"; }
      }, { timeout: 60_000, intervals: [500, 1_000, 2_000] }).toBe("roam");
      // ③ 权威状态 + HUD 地名：locId / locName / loading / .hud-locname
      await expect.poll(async () => {
        const s = await safeState();
        if (!s) return "pending";
        const hud = await safeText(page.locator(".hud-locname").first());
        return `${s.locId}|${s.locName}|${s.loading}|${hud}`;
      }, { timeout: 90_000, intervals: [1_000, 2_000, 3_000] }).toBe(`roam|${MIAMI_NAME}|false|${MIAMI_NAME}`);
      arrived = await safeState();
      readyInfo = { ms: ready.ms, samples: ready.samples, last: ready.last };
      await page.screenshot({ path: testInfo.outputPath("miami.png") }).catch(() => {});
    });

    await test.step("关闭提示卡", async () => {
      for (let i = 0; i < 6; i += 1) {
        const btn = page.locator('.dialog-shell button:has-text("知道了")').first();
        if (!(await btn.count())) break;
        await btn.click({ force: true, timeout: 3_000 }).catch(() => undefined);
        await page.waitForTimeout(700);
      }
    });

    let final = await safeState();
    for (let i = 0; i < 5 && !final; i += 1) {
      await page.waitForTimeout(1_000);
      final = await safeState();
    }
    if (!final) {
      throw new Error("[flow] 读取最终状态失败（页面持续导航，evaluate 上下文不可用）");
    }
    // 环境合规（4K/全屏）取证：非 4K 时截图不能当出图证据（只记录 + annotation，不 fail）
    const env = await page.evaluate(() => {
      const text = document.body.innerText || "";
      const res = text.match(/实际分辨率\s*([0-9]+)\s*[×x]\s*([0-9]+)/) || [];
      const cap = (text.match(/分辨率上限\s*([0-9A-Za-z.]+)/) || [])[1] ?? null;
      const w = res[1] ? Number(res[1]) : window.innerWidth;
      return {
        fullscreen: Boolean(document.fullscreenElement),
        hudRes: res[1] ? `${res[1]}×${res[2]}` : null,
        hudCap: cap,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        dpr: window.devicePixelRatio,
        is4k: Boolean(document.fullscreenElement) && (cap === "4K" || w >= 3840),
      };
    }).catch(() => null);

    await testInfo.attach("steps", {
      body: JSON.stringify({ mode: DEBUG ? "debug-weak" : "strict", setup, drive1, realmNear, realm, realmTrace, realmSel, readyInfo, env, arrived, final }, null, 2),
      contentType: "application/json",
    });

    await test.step("到达与任务校验", async () => {
      const noteText = (name, ok, detail) => {
        testInfo.annotations.push({ type: "text-check", description: `${name}: ${ok ? "ok" : "miss"} | ${detail}` });
      };

      // —— 质量与覆盖指标：debug / strict 都记录；超阈值标 miss 并置顶告警 ——
      // （debug-weak 只校验到达，若不记录这些指标，「通过」会被误读成「质量达标」）
      const violations = [];
      const quality = (name, ok, detail) => {
        noteText(name, ok, detail);
        if (!ok) violations.push(`${name} → ${detail}`);
      };
      const plan = drive1.plan ?? {};
      const drive = drive1.drive ?? {};
      const avoid = plan.avoid ?? {};
      const pullOut = plan.start?.pullOut ?? null;
      quality("横 track", Number.isFinite(drive.maxCrossTrack) && drive.maxCrossTrack <= MAX_CROSS_TRACK,
        `maxCrossTrack=${drive.maxCrossTrack}m（阈值 ≤${MAX_CROSS_TRACK}m）`);
      noteText("横 track 分段", true,
        `maxAt=${JSON.stringify(drive.maxCrossTrackAt ?? null)}, bySegment=${JSON.stringify(drive.crossTrackBySegment ?? [])}`);
      if (realmNear?.drive) {
        const nd = realmNear.drive;
        quality("冲线段横 track", Number.isFinite(nd.maxCrossTrack) && nd.maxCrossTrack <= MAX_CROSS_TRACK,
          `nearMaxCrossTrack=${nd.maxCrossTrack}m, rec=${nd.rec}, hits=${nd.hits}, ms=${nd.ms}, maxAt=${JSON.stringify(nd.maxCrossTrackAt ?? null)}`);
      }
      quality("驾驶恢复 rec", drive.rec === 0, `rec=${drive.rec}, ms=${drive.ms}, frames=${drive.frames}`);
      quality("碰撞 hits", drive.hits === 0, `hits=${drive.hits}, hp=${drive.end?.hp ?? "n/a"}`);
      quality("起步外开 pullOut", (pullOut?.len ?? 0) > 0,
        `len=${pullOut?.len ?? "n/a"}m, yaw=${plan.start?.fromYaw ?? "n/a"}, planFrom=${JSON.stringify(plan.start?.planFrom ?? null)}`);
      quality("载入就绪 sceneReady", (readyInfo?.ms ?? Number.MAX_SAFE_INTEGER) <= 60_000,
        `sceneReady=${readyInfo?.ms ?? "n/a"}ms, samples=${readyInfo?.samples ?? "n/a"}（阈值 ≤60000ms）`);
      quality("州地图就绪 realm", (realm?.ms ?? Number.MAX_SAFE_INTEGER) <= 15_000,
        `realm=${realm?.ms ?? "n/a"}ms（阈值 ≤15000ms）`);
      // 覆盖缺口：没跑到 ≠ 没问题，显式标注
      noteText("覆盖：动态车辆", (plan.dynamic?.candidates ?? 0) > 0,
        `candidates=${plan.dynamic?.candidates ?? 0}, solids=${plan.dynamic?.solids ?? 0}, used=${plan.dynamic?.used ?? null}（0 = 本轮未覆盖）`);
      noteText("覆盖：交互物障碍", (avoid.inter?.solids ?? 0) > 0,
        `interSolids=${avoid.inter?.solids ?? 0}, total=${avoid.inter?.total ?? "n/a"}, skipped=${JSON.stringify(avoid.inter?.skipped ?? null)}, withoutSolid=${avoid.inter?.withoutSolidCount ?? "n/a"}（0 = 本轮未覆盖）`);
      noteText("交互物无碰撞体明细", true,
        `withoutSolid=${JSON.stringify((avoid.inter?.withoutSolid ?? []).slice(0, 8))}（据此决定是否扩 --inter-obstacles 正则）`);
      noteText("hy4 强制自检", process.env.RN_UI_LLM_FORCE === "1",
        `RN_UI_LLM_FORCE=${process.env.RN_UI_LLM_FORCE ?? "unset"}（=1 时跳过 L1/L2 强制走 L3，用于验证仲裁链路）`);
      noteText("覆盖：hy4 仲裁", Boolean(realmSel?.pinLlm || realmSel?.enterLlm),
        `pinLlm=${JSON.stringify(realmSel?.pinLlm ?? null)}, enterLlm=${JSON.stringify(realmSel?.enterLlm ?? null)}（null = L1 契约命中，未走 L3）`);
      noteText("出图合规（4K/全屏）", Boolean(env?.is4k),
        `fullscreen=${env?.fullscreen}, hudRes=${env?.hudRes ?? "n/a"}, hudCap=${env?.hudCap ?? "n/a"}, inner=${env?.innerWidth}x${env?.innerHeight}, dpr=${env?.dpr}, RN_FULLSCREEN=${process.env.RN_FULLSCREEN ?? "unset"}（false = 截图不能当 4K 出图证据）`);
      noteText("避障参数", true,
        `trackMargin=${avoid.trackMargin ?? "n/a"}, minClearance=${avoid.minClearance ?? "n/a"}, yawSpread=${avoid.yawSpread ?? "n/a"}, rayFalseUsed=${avoid.rayFalseUsed ?? "n/a"}, usedAttempt=${avoid.usedAttempt ?? "n/a"}, clearanceFloor=${avoid.clearanceFloor ?? "n/a"}`);
      if (violations.length) {
        // 置顶：控制台告警 + 独立附件，便于在报告里第一眼看到
        console.warn(`[quality] 超阈值 ${violations.length} 项：\n  - ${violations.join("\n  - ")}`);
        await testInfo.attach("quality-violations", {
          body: JSON.stringify({ mode: DEBUG ? "debug-weak" : "strict", violations }, null, 2),
          contentType: "application/json",
        });
      }

      if (DEBUG) {
        expect(final.locId, `调试：应到达 roam（locId=${final.locId}）`).toBe("roam");
        return;
      }

      // 硬：驾驶质量 / 到达 / 任务
      expect(drive1.drive.maxCrossTrack, `[product] 横track 应 ≤ ${MAX_CROSS_TRACK}m（实际 ${drive1.drive.maxCrossTrack}）`)
        .toBeLessThanOrEqual(MAX_CROSS_TRACK);
      expect(final.locId, `[flow] 应到达 roam（locId=${final.locId}）`).toBe("roam");
      expect(final.locName, `[product] 场景名应为 ${MIAMI_NAME}（locName=${final.locName}）`).toBe(MIAMI_NAME);
      expect((final.guideDone || []).includes("enter_miami"), "[product] guideDone 应含 enter_miami").toBe(true);
      expect(final.loading, "[ui] 不应仍在 loading").toBe(false);

      // info：途径点 / 任务卡
      noteText("途径点数", (drive1.plan.waypoints || []).length >= 2, `waypoints=${(drive1.plan.waypoints || []).length}, smoothLen=${drive1.plan.smoothLen}`);
      noteText("任务卡切换", /找地方躲好|戴上面具/.test(final.quest ?? ""), final.quest ?? "");
    });
  });
});
