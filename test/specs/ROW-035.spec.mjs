/**
 * ROW-035 以普通游客身份进入迈阿密海滨特区：initTestEnv(skipAll + force travel.go 进城) → 清提示卡/面板/输入可用 → identity=civilian 与 HUD 普通游客 → Tab 背包仍显示普通游客 → 尝试装备并左键不产生射击
 * 一句话目的：身份类验收：产品 travel.go 服务端交接进入 roam 后，g.p.identity 必须为 civilian、HUD 显示普通游客/特区市民（双文案），Tab 打开背包期间仍成立，且普通游客按 1 装备后左键不产生射击（weapon.active===-1、lastShotT 不变）。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 身份类用例不做 guide 档位校验：进城由产品 enterCity(g,"civilian") → setIdentity(g,"civilian") 设置，与 guide 进度无关；不读 guide.done 做前置；
 *   - 前置只有 initTestEnv 一个入口（resetStory:true + resetStoryMode:"skipAll" + force:true + ensureOnFoot:true）：
 *     SKIP_ALL 仅写 guide.flags.skipped=1 隐藏主线引导，不改变 identity/任务进度、不代替越狱/入州，也不用于切身份；不手工调用 g.backend.gm.switchIdentity；
 *     force 重建（先 leave 再 travel.go 进城）保证每次重置运行时残留，已在城内且为 criminal（戴面具）时重建后仍是 civilian；落点由服务端 spawn 决定，不写死坐标；
 *   - 场景/状态读取统一走 flows：readIdentityState（identity=__game.p.identity、locId/locName、hudTourist=body 匹配 /普通游客|特区市民/、weapon.active/lastShotT、panelIds、inCar）
 *     + readVehicleState；进入业务断言前先 assertIdentityStateShape / assertVehicleStateShape 做字段形状自检，防止 undefined 跑进断言；
 *   - 等待由产品状态驱动：Tab 打开后 6s 内每 300ms 轮询 readIdentityState().panelIds.length>0；identity 读取最多 10×300ms（约 3s，导航期 evaluate 返回 null 时重试）；
 *     Tab 关闭 400ms、按 1 后 500ms、开火 down 120ms / 后 500ms 均为按键/动画防抖（≤600ms 级），不作就绪判据；
 *   - 硬断言只读产品状态：locId、locName、identity、hudTourist、panelIds.length、tab.hudTourist、weapon.active、lastShotT；
 *     HUD 文案按 /普通游客|特区市民/ 双文案容忍，仅作为 hudTourist 布尔证据；expectedCoverage 显式标注「州地图可选中迈亚港并进入」executed:false（州地图 UI 由 ROW-032 覆盖）；
 *   - 先执行步骤并 shot()（两次尝试、size>1KB 校验，异常直接抛错）→ add() 增量写 result.json → attach steps → 最后统一断言 + 证据完整性；
 *   - 不改账号持久状态（不切身份、不发枪/不动背包，无 afterEach 恢复）；setup 的 skipAll 重置由 initTestEnv 自身完成并持久化 session bundle。
 *
 * 业务流（单 test，一次前置）：
 *
 * S0.1 环境初始化（test.step "环境：travel.go 进入迈阿密海滨特区"）
 *   前置：test.use({ scene: false })（selfScene，不依赖 fixture 预切图）；页面有 openid 或可由 .session/game-session.json、RN_SESSION_TOKEN 注入。
 *   动作：initTestEnv(page, "roam", { resetStory:true, resetStoryMode:"skipAll", force:true, ensureOnFoot:true, why:"ROW-035", testInfo })：
 *         读/注入会话 → 无 realm/epoch 时 prejoin（ensureRealmJoined 走 world.list/realm.join 接口，失败回退 enterScene）→
 *         gmResetStory(mode=skipAll) → enterScene("roam", { force:true })（leaveScene → ensureMap → travel.go 服务端交接 → waitSceneReady）→
 *         waitPendingClear → ensureOnFoot → 写回 session bundle；记录 init 日志（ok/reset/scene/sceneMs/travel{ok,navMs,route,dest,arrived}/onFoot/realm/epoch/reason/ms）。
 *   断言：init.ok 必须为真；失败 → add(1,…,failed) 后 `data-precondition: 环境初始化失败（reason；scene=how）` 整链 skip；成功 → add(1,…,passed)。
 *   证据：00-env.png（shot：travel.go 到迈阿密后，size>1KB 校验）。
 *   结果：处于 roam（迈阿密海滨特区）场景、不在载具上、session bundle 已保存。
 *
 * S0.2 关提示卡 / 清面板 / 输入可用（test.step "收尾：关提示卡 / 清面板 / 输入可用"——实为进入校验前的状态归一）
 *   前置：S0.1 完成。
 *   动作：closeIntro(page)（clearOcclusion allowPromptMenu + 可见 .dialog-shell 按 E）→ closePanels(page)（dismissSafe + 最多 6 次 ESC/450ms，遇 sessionKicked 即返回）→
 *         ensureInput(page, { timeoutMs: 5_000 })（inspectDismissPanel + probeInput：检查 session-kicked/unknown-panel/loading/text-focus，必要时按策略关闭可注册遮挡）。
 *   断言：ensureInput().ok 必须为真；否则 `data-precondition: 输入被阻塞（ub.reason ?? ub.overlay?.state ?? "unknown"）` 整链 skip。
 *   证据：本步无独立截图（下一张 01-ingame.png 记录归一后状态）。
 *   结果：提示卡/面板已清、输入可用。
 *
 * A1 进城身份（add(2)；ROW-035 身份核心）
 *   前置：S0.2 完成；页面已在 roam。
 *   动作：最多 10 次（间隔 300ms，约 3s）轮询 readIdentityState(page) 直到非 null；读 st = readVehicleState(page)；
 *         assertIdentityStateShape(idn, expect, "ingame")（校验 IDENTITY_STATE_KEYS 全字段）；assertVehicleStateShape(st, expect, "ingame")（校验 VEHICLE_STATE_KEYS 全字段）；
 *         log state-ingame（locId/locName/identity/hudTourist/weapon/inCar/activeStep）；shot("01-ingame.png")；add(2, …, identity==="civilian" && hudTourist ? passed : failed)。
 *   断言：idn 非 null（否则 skip）；形状自检；收尾硬断言 A0 idn.locId === "roam"、A1 idn.locName === "迈阿密海滨特区"、
 *         A2 idn.identity === "civilian"、A3 idn.hudTourist === true。
 *   证据：01-ingame.png（进城后身份/普通游客 HUD）。
 *   结果：普通游客身份与 HUD 就绪。
 *
 * A2 Tab 背包打开时 HUD 仍显示普通游客（add(3)）
 *   前置：A1 完成；输入可用。
 *   动作：keyboard.press("Tab") → 6s 内每 300ms 轮询 readIdentityState(page)，直到 tabState 非空且 panelIds.length>0；
 *         log tab（panelIds/hudTourist/ms）；shot("02-tab.png")；add(3, …, panelIds.length && hudTourist ? passed : failed)；
 *         再按 Tab 关闭 → waitForTimeout(400)（关闭防抖）。
 *   断言：收尾硬断言 A4 tabState 为真且 tabState.panelIds.length > 0；A5 tabState.hudTourist === true。
 *   证据：02-tab.png（Tab 背包与 HUD）。
 *   结果：背包面板打开期间 HUD 仍为普通游客，随后背包关闭回常态。
 *
 * A3 尝试装备并左键开火（普通游客不应产生射击；add(4)）
 *   前置：A2 完成（Tab 已关、400ms 防抖后）；输入可用。
 *   动作：keyboard.press("1") 尝试装备 → waitForTimeout(500) → fireBefore = readIdentityState(page)；vp = getViewportSize(page)；
 *         mouse.click(中心点) → mouse.down → waitForTimeout(120) → mouse.up → waitForTimeout(500) → fireAfter = readIdentityState(page)；
 *         fireBefore/fireAfter 任一为 null 直接 throw Error("[flow] 开火前后身份状态读取失败")；log fire（active/lastShotT 初值与终值）；
 *         shot("03-fire.png")；add(4, …, fireAfter.weapon.active === -1 && fireAfter.lastShotT === fireBefore.lastShotT ? passed : failed)。
 *   断言：收尾硬断言 A6 fireAfter.weapon.active === -1；A7 fireAfter.lastShotT 与 fireBefore.lastShotT 完全相等（unchanged）。
 *   证据：03-fire.png（左键开火后）；attach "steps" 中记录 fire.before/after {weapon, lastShotT}。
 *   结果：普通游客无手持武器、左键未产生射击时间戳变化。
 *
 * Z 收尾
 *   前置：A1–A3 已执行。
 *   动作：attach "steps" JSON（mode strict/debug-weak、init 摘要、expectedCoverage、ingame、tab、fire、shots(name/size)、timings.totalMs）；
 *         test.step("身份与开火校验")：RN_DEBUG=1 → 仅 expect(idn.locId).toBe("roam")（D1 hard）并 return；strict → 按顺序断言 A0→A1→A2→A3→A4→A5→A6→A7；
 *         test.step("证据截图完整性")：bad = shots 中文件不存在或 size<=1000 的项 → add(5, …, bad.length ? failed : passed, `shots=N sizes=…`) →
 *         硬断言 bad.map(name) 等于 []（shot() 已保证单张 >1KB，未抛错才进入此处）；save() 写 result.json（steps 1–5 + shots 4 张有效 path）。
 *   断言：见「断言顺序」。
 *   证据：result.json；00-env.png、01-ingame.png、02-tab.png、03-fire.png；steps 附件。
 *   结果：判定 passed/failed；无状态恢复需求（未改身份/武器/物品）。
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：initTestEnv 失败（reset 失败 gm.guide.reset / travel.go 或 enterScene 场景未建立 / waitPendingClear 未清或载入失败 / ensureOnFoot 失败；含 assert.json 所列
 *            loading-visible / no-server / player-not-ready / loc-mismatch 等场景未就绪原因）→ add(1,failed) 后 `data-precondition: 环境初始化失败（reason；scene=how）` 整链 skip；
 *   - state：readIdentityState 连续 10 次（每 300ms，约 3s）仍为 null（页面导航中）→ `data-precondition: 身份状态读取失败（页面导航中，3s 内读不到 identity）` 整链 skip；
 *            identity 形状自检失败 / idn.locId≠roam / identity≠civilian 等是硬断言失败（不是 skip）；
 *   - input：ensureInput !ok（输入被阻塞：overlay/焦点/加载/会话被顶等，timeoutMs 5000）→ `data-precondition: 输入被阻塞（reason）` 整链 skip；
 *   - inventory：无。
 *
 * 资源预算：无一次性资源（不消耗 GM 物品/容器/门/存档槽；不使用 GM 物品/传送/发枪/切身份；仅 setup 阶段 initTestEnv 的 skipAll 重置由前置入口自身执行并持久化 session bundle）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、01-ingame.png、02-tab.png、03-fire.png
 *
 * 断言顺序：每步执行后 shot()（>1KB 校验、失败即抛错）+ add() 增量写 result.json → 收尾 attach steps → 统一断言（硬断言只读产品状态；文案只作 hudTourist 布尔证据）：
 *   test.step "身份与开火校验"：RN_DEBUG=1 仅 D1 idn.locId==="roam" 后 return；strict：A0 locId==="roam" → A1 locName==="迈阿密海滨特区" →
 *   A2 identity==="civilian" → A3 hudTourist===true → A4 tabState 真且 panelIds.length>0 → A5 tabState.hudTourist===true →
 *   A6 fireAfter.weapon.active===-1 → A7 fireAfter.lastShotT===fireBefore.lastShotT；
 *   随后 test.step "证据截图完整性"：bad 列表为空 → save() 终态 result.json。
 *
 * 预期耗时：约 1.5–3 分钟（initTestEnv skipAll 重置 + force travel.go 进城 + pending 清理约 60–120s；关提示卡/清面板/ensureInput <10s；
 *   identity 轮询最多 3s；Tab 最多 6s + 关闭 0.4s；按 1/开火流程约 1.2s；截图与断言 <10s；test.setTimeout 900s 为硬上限）。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { assertVehicleStateShape, readVehicleState } from "../flows/vehicle-state.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import {
  readIdentityState, assertIdentityStateShape, closePanels, getViewportSize,
} from "../flows/identity.mjs";

// ROW-035：以普通游客身份进入迈阿密海滨特区 —— **重点是身份校验**（identity / HUD / Tab / 开火）。
// 前置通过 initTestEnv 请求跳过全部剧情引导（gm.guide.reset(SKIP_ALL)），并尝试由 travel.go 进入 roam：
//   产品每次进城都以 civilian 角色进入（game/src/core/locations/miami.ts 的 pick → enterCity(g,"civilian")
//   → setIdentity(g,"civilian")），identity 与 guide 进度无关；已在城里且是 criminal（戴面具）时，
//   force 重建会先 leave 再进城，进城角色仍是 civilian（面具只有离开城市才会摘）。
//   SKIP_ALL 只跳过/隐藏主线引导，不改变 identity/任务进度，也不代替越狱/入州；进城仍须 travel.go 成功。
//   手工兜底：`g.backend.gm.switchIdentity("civilian")`（清 wanted/surrendered），仅 setup 用。
//   场景：产品 travel.go 服务端交接进入 roam，force=true 每次都重建；落点 ensureOnFoot，位置由服务端 spawn 决定。
const MIAMI_NAME = "迈阿密海滨特区";
const TARGET_LOC = "roam";
const DEBUG = process.env.RN_DEBUG === "1";

test.describe.configure({ retries: 0 });
test.use({ scene: false }); //为了满足现场单用例执行，绕过编排执行方式执行...后续场景由用例自己初始化，不依赖 fixture 预切图/上一条用例

test.describe("ROW-035 以普通游客身份进入迈阿密海滨特区（身份校验）", () => {
  test("travel.go 进城 → identity=civilian → Tab 仍显示普通游客 → 左键不产生射击", async ({ game }, testInfo) => {
    test.setTimeout(900_000);
    const { page } = game;
    const tAll = Date.now();
    const log = (...args) => console.log(new Date().toISOString(), "[chain]", ...args);
    const shots = [];
    const steps = [];
    // runner 的“详情/截图”读 result.json；必须落盘，不能只 attach（否则前端显示未产出截图）
    const save = () => {
      try {
        fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
          caseId: "ROW-035",
          name: "以普通游客身份进入迈阿密海滨特区",
          module: "进入与准备",
          steps,
          shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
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
    // 截图校验：两次尝试保证非空，尺寸过小视为证据异常（直接失败，避免「有文件但全黑/全白」）
    const shot = async (name, label) => {
      const file = testInfo.outputPath(name);
      let size = 0;
      for (let i = 0; i < 2; i += 1) {
        await page.screenshot({ path: file }).catch(() => undefined);
        try { size = fs.statSync(file).size; } catch { size = 0; }
        if (size > 1_000) break;
        await page.waitForTimeout(300);
      }
      if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
      shots.push({ name, label, path: file, size });
      log("shot", name, size + "B", file);
      await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
      save();
      return file;
    };

    let init = null;
    await test.step("环境：travel.go 进入迈阿密海滨特区", async () => {
      const t0 = Date.now();
      init = await initTestEnv(page, TARGET_LOC, {
        resetStory: true,
        resetStoryMode: "skipAll",
        force: true,
        ensureOnFoot: true,
        why: "ROW-035", testInfo,
      });
      log("init", JSON.stringify({
        ok: init.ok,
        reset: init.reset ? { ok: init.reset.ok, mode: init.reset.mode ?? null, error: init.reset.error ?? null } : null,
        scene: init.scene?.how ?? null, sceneMs: init.scene?.ms ?? null,
        travel: init.scene?.travel ? {
          ok: init.scene.travel.ok,
          navMs: init.scene.travel.navMs ?? null,
          route: init.scene.travel.route?.status ?? null,
          dest: init.scene.travel.dest?.scene ?? null,
          arrived: init.scene.travel.scene?.loc ?? null,
        } : null,
        onFoot: init.onFoot?.how ?? null,
        source: init.sessionSource ?? null, seeded: init.seeded?.ok ?? null,
        prejoin: init.prejoin?.ok ?? null,
        realm: init.session?.realm ?? null, epoch: init.session?.epoch ?? null,
        reason: init.reason ?? null, ms: Date.now() - t0,
      }));
      if (!init.ok) {
        add(1, "环境初始化：跳过剧情引导 + travel.go 进入迈阿密", "failed", `reset=${init.reset?.ok ?? "-"} reason=${init.reason ?? "unknown"} scene=${init.scene?.how ?? "-"}`);
        throw new Error( `data-precondition: 环境初始化失败（${init.reason ?? "unknown"}；scene=${init.scene?.how ?? "-"}）`);
      }
      add(1, "环境初始化：跳过剧情引导 + travel.go 进入迈阿密", "passed",
        `reset=${init.reset?.ok ?? "-"} scene=${init.scene?.how ?? "-"} nav=${init.scene?.travel?.navMs ?? "?"}ms onFoot=${init.onFoot?.how ?? "-"} realm=${init.session?.realm ?? "-"}/${init.session?.epoch ?? "-"} ${Date.now() - t0}ms`);
      await shot("00-env.png", "travel.go 到迈阿密后（进城身份由产品设置）");
    });

    await test.step("收尾：关提示卡 / 清面板 / 输入可用", async () => {
      await closeIntro(page);
      await closePanels(page);
      const ub = await ensureInput(page, { timeoutMs: 5_000 });
      if (!ub.ok) throw new Error( `data-precondition: 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
    });

    let idn = null;
    for (let i = 0; i < 10 && !idn; i += 1) {
      idn = await readIdentityState(page);
      if (!idn) await page.waitForTimeout(300);
    }
    if (!idn) throw new Error( "data-precondition: 身份状态读取失败（页面导航中，3s 内读不到 identity）");
    assertIdentityStateShape(idn, expect, "ingame");
    const st = await readVehicleState(page);
    assertVehicleStateShape(st, expect, "ingame");
    log("state-ingame", JSON.stringify({
      locId: idn.locId, locName: idn.locName, identity: idn.identity, hudTourist: idn.hudTourist,
      weapon: idn.weapon, inCar: idn.inCar, activeStep: st.activeStep ?? null,
    }));
    await shot("01-ingame.png", "进城后身份（普通游客）");
    add(2, "进城身份", idn.identity === "civilian" && idn.hudTourist ? "passed" : "failed",
      `loc=${idn.locId} identity=${idn.identity} hudTourist=${idn.hudTourist} weapon.active=${idn.weapon?.active ?? "?"}`);

    let tabState = null;
    await test.step("Tab 背包打开时 HUD 仍显示普通游客", async () => {
      const t0 = Date.now();
      await page.keyboard.press("Tab");
      while (Date.now() - t0 < 6_000) {
        tabState = await readIdentityState(page);
        if (tabState && tabState.panelIds.length > 0) break;
        await page.waitForTimeout(300);
      }
      log("tab", JSON.stringify({ panelIds: tabState?.panelIds ?? null, hudTourist: tabState?.hudTourist ?? null, ms: Date.now() - t0 }));
      await shot("02-tab.png", "Tab 背包与 HUD");
      add(3, "Tab 背包", tabState?.panelIds?.length && tabState?.hudTourist ? "passed" : "failed",
        `panelIds=${JSON.stringify(tabState?.panelIds ?? [])} hudTourist=${tabState?.hudTourist} ${Date.now() - t0}ms`);
      await page.keyboard.press("Tab");
      await page.waitForTimeout(400);
    });

    let fireBefore = null;
    let fireAfter = null;
    await test.step("尝试装备并左键开火（普通游客不应产生射击）", async () => {
      const t0 = Date.now();
      await page.keyboard.press("1");
      await page.waitForTimeout(500);
      fireBefore = await readIdentityState(page);
      const vp = await getViewportSize(page);
      await page.mouse.click(Math.round(vp.w / 2), Math.round(vp.h / 2));
      await page.mouse.down();
      await page.waitForTimeout(120);
      await page.mouse.up();
      await page.waitForTimeout(500);
      fireAfter = await readIdentityState(page);
      if (!fireBefore || !fireAfter) throw new Error("[flow] 开火前后身份状态读取失败");
      log("fire", JSON.stringify({
        ms: Date.now() - t0,
        active: fireAfter.weapon.active,
        lastShotT: [fireBefore.lastShotT, fireAfter.lastShotT],
      }));
      await shot("03-fire.png", "左键开火后");
      add(4, "左键开火", fireAfter.weapon.active === -1 && fireAfter.lastShotT === fireBefore.lastShotT ? "passed" : "failed",
        `active=${fireAfter.weapon.active} lastShotT=${fireBefore.lastShotT}->${fireAfter.lastShotT} ${Date.now() - t0}ms`);
    });

    await testInfo.attach("steps", {
      body: JSON.stringify({
        mode: DEBUG ? "debug-weak" : "strict",
        init: {
          ok: init.ok,
          scene: init.scene?.how ?? null, sceneMs: init.scene?.ms ?? null,
          travel: init.scene?.travel ? { ok: init.scene.travel.ok, navMs: init.scene.travel.navMs ?? null } : null,
          onFoot: init.onFoot?.how ?? null,
          realm: init.session?.realm ?? null, epoch: init.session?.epoch ?? null,
        },
        expectedCoverage: [
          { index: 0, text: "州地图可选中迈亚港并进入", executed: false, via: "travel.go 服务端交接（州地图 UI 由 ROW-032 覆盖）" },
        ],
        ingame: { locId: idn.locId, locName: idn.locName, identity: idn.identity, hudTourist: idn.hudTourist, weapon: idn.weapon, inCar: idn.inCar },
        tab: tabState ? { panelIds: tabState.panelIds, hudTourist: tabState.hudTourist } : null,
        fire: {
          before: fireBefore && { weapon: fireBefore.weapon, lastShotT: fireBefore.lastShotT },
          after: fireAfter && { weapon: fireAfter.weapon, lastShotT: fireAfter.lastShotT },
        },
        shots: shots.map((s) => ({ name: s.name, size: s.size })),
        timings: { totalMs: Date.now() - tAll },
      }, null, 2),
      contentType: "application/json",
    });

    await test.step("身份与开火校验", async () => {
      if (DEBUG) {
        expect(idn.locId, `调试：应在 ${TARGET_LOC}（locId=${idn.locId}）`).toBe(TARGET_LOC);
        return;
      }
      // 地图正确（前置从宽后仍确认结果）
      expect(idn.locId, `[flow] 应在 ${TARGET_LOC}（locId=${idn.locId}）`).toBe(TARGET_LOC);
      expect(idn.locName, `[product] 场景名应为 ${MIAMI_NAME}（locName=${idn.locName}）`).toBe(MIAMI_NAME);
      // S2 进城 identity=civilian、HUD 显示普通游客
      expect(idn.identity, `[product] 身份应为 civilian（identity=${idn.identity}）`).toBe("civilian");
      expect(idn.hudTourist, `[product] HUD/body 应显示普通游客/特区市民（body=${String(idn.bodyHead ?? "").slice(0, 120)}）`).toBe(true);
      // S3 Tab 背包打开时 HUD 仍为普通游客
      expect(tabState, "[ui] Tab 后应能读到身份/面板状态").toBeTruthy();
      expect(tabState.panelIds.length, `[ui] Tab 后应有面板打开（panelIds=${JSON.stringify(tabState?.panelIds)}）`).toBeGreaterThan(0);
      expect(tabState.hudTourist, "[product] Tab 背包打开时 HUD 仍应显示普通游客/特区市民（文案随版本）").toBe(true);
      // S4 左键开火不产生射击
      expect(fireAfter.weapon.active, `[product] 普通游客不应有手持武器（active=${fireAfter.weapon.active}）`).toBe(-1);
      expect(fireAfter.lastShotT, `[product] 左键不应产生射击（lastShotT ${fireBefore.lastShotT} → ${fireAfter.lastShotT}）`).toEqual(fireBefore.lastShotT);
    });

    await test.step("证据截图完整性", async () => {
      const bad = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      add(5, "证据截图完整性", bad.length ? "failed" : "passed",
        `shots=${shots.length} sizes=${shots.map((s) => s.size).join("|")}`);
      expect(bad.map((s) => s.name), "截图缺失或过小").toEqual([]);
    });
    save();
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
