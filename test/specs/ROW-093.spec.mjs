/**
 * ROW-093 普通游客拿货物被拒：环境归一+身份复位 → 运行时找货箱并站位/朝向 → 读货物菜单（标题非空/拿走货物 disabled/blocked 提示）→ 按 E 被拒（cargo 仍 null/身份仍 civilian/无面板）→ afterEach 恢复原身份
 * 一句话目的：验证普通游客对 city_cargo 货箱的「拿走货物」选项被产品拒绝（菜单 blocked 含「必须先戴面具成为红名劫匪」且 DOM disabled），按 E 后不产生货物（ch.cargo 仍 null）、身份不变、不打开面板。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test / 一次前置：initTestEnv(roam, resetStory:false, force:true, ensureOnFoot:true) 归一场景；只读用例不重置剧情（skipAll/lenny 只增加账号副作用）
 *   - 状态归一（S13 记录→setup→执行→恢复）：执行前 readMaskState 记录 identityBefore → ensureCivilian（GM backend.gm.switchIdentity 仅做身份复位 setup，记录 method）→ test.afterEach 若非 civilian 用 gmIdentity 恢复原身份并写 state-normalize annotation（失败/跳过也执行）
 *   - 货箱不写死 id/坐标：运行时 listCityLootTargets(["city_cargo"])（静态 def + live，覆盖懒实例化）过滤 enabled && !hidden 且 live 优先逐个尝试（动态货位未必已实例化）；prepareCityLootStand 按产品坐标预计算站位→单次 TP→等 live→menuOf/朝向/可达复核（解决出生点无 live cargo 的 precondition skip）
 *   - 菜单判据：waitCargoMenu 轮询 readMenuModel（产品 loc.menuOf）≤5s/200ms 直到出现匹配 /拿走货物/ 的选项，再等 120ms 让 DOM 跟上后读 readMenuPrompt 校验 DOM disabled；blocked 文案取产品模型 takeOpt.blocked；轮询期间若城里随机弹出「警局招募巡警」模态面板（#ui .panel[data-panel="policeBackup"]，modal、ESC 锁定，遮挡 HUD 交互菜单 DOM 致 dom=[]）按产品 UI 点「暂不加入」（[data-role="decline"] → police.answerRecruit accept=false）做环境归一后重读，DOM 也出现「拿走货物」项才返回（5s 内仍缺 DOM 则返回最后样本、A2 照常失败）
 *   - 判据失效（readInReach.valid=false：no-live-inter/eval-error）→ 抛 oracle-invalid fail-fast；前置不满足 → skip data-precondition；产品菜单模型存在但缺「拿走货物」项 → 产品偏差直接 failed（不 skip 掩盖）
 *   - 动作走 guard.act(page, press "e", { allowPromptMenu:true, reason:"093-press-E", testInfo })（地图/输入门禁，世界菜单已开允许保留）；按下 E 后等 600ms 让服务端拒绝回执/状态落定，再读 readMaskState
 *   - 硬断言只读产品权威状态/契约：menuOf 模型 title/blocked、DOM disabled（.rn-pc-interaction-option is-disabled/aria-disabled，hud.ts:2304，A2 属于 UI 契约）、ch.cargo、g.p.identity、#ui .panel[data-panel] 可见面板列表；annotation/文案只 info
 *   - 先截图/落盘（shot >1KB，addStep 增量写 result.json），最后统一断言
 *   - 改逻辑先改注释，注释与代码/assert.json 同步
 *
 * 业务流（单 test，一次前置）：
 *
 * S0 场景与身份前置（test.step「场景与身份前置」）
 *   前置：页面门禁可用；账号已在州服
 *   动作：saveResult 先落空结果 → initTestEnv(roam=迈阿密, resetStory:false, force:true, ensureOnFoot:true) → ensureScene(locId roam, nameIncludes 迈阿密)
 *        → beforeState=readMaskState 记录 identityBefore → ensureCivilian(page)（已 civilian 则 already；否则 GM switchIdentity setup）
 *   断言：init.ok、ensureScene、civ.ok（失败 skip）
 *   证据：00-env.png（场景与普通游客身份）
 *   结果：玩家在迈阿密且身份=civilian；addStep 记「场景=roam（迈阿密）身份=普通游客 复位方式=... 原身份=...」；afterEach 负责恢复 identityBefore
 *
 * S1 货物点与站位（test.step「货物点与站位」）
 *   前置：S0 通过
 *   动作：listCityLootTargets(["city_cargo"])（静态 def + live）过滤 enabled && !hidden → live 优先取前 6 个候选逐个尝试
 *        → prepareCityLootStand(page, candidate, { distance:1.2, requireMenu:true }) 预计算站位+单次 TP+等懒实例化 live
 *        → menuOf/朝向/可达复核；!ok 且 reason=oracle-invalid → 抛 oracle-invalid fail-fast
 *        → 其余前置不满足 → skip input（data-precondition）
 *   断言：readInReach.valid===true（判据有效，否则 fail-fast）；readInReach.inReach===true（否则 skip input）
 *   证据：无独立截图（站位结果写入 steps/ROW-093-summary 的 cargo/label）
 *   结果：target 含 id/label，stand 含落点坐标；addStep 记货物/站位/朝向方式/可达
 *
 * S2 菜单与禁用判据
 *   前置：S1 通过；target.id 的货物菜单可读
 *   动作：waitCargoMenu(page, target.id)（轮询 readMenuModel ≤MENU_WAIT_MS=5_000/200ms；每轮先 dismissAmbientRecruit 关闭城市随机「警局招募巡警」模态面板；命中 /拿走货物/ 后等 120ms → 再清一次弹窗 → 读 readMenuPrompt，DOM 也命中 /拿走货物/ 才返回）
 *        → menu.model 为空 → skip input；takeOpt 缺失 → 抛「产品菜单缺少拿走货物项」（failed，不 skip）
 *        → domTake = DOM options 中匹配 /拿走货物/ 的项；blockedText=String(takeOpt.blocked ?? "") → shot 093-menu.png → addStep「菜单与禁用判据」（含环境弹窗清理次数）
 *   断言（assert.json A1-A3）：
 *        A1：menu.model.title 非空长度 >0（货箱名）
 *        A2：domTake?.disabled===true（DOM「拿走货物」disabled；判定 is-disabled/aria-disabled/disabled，hud.ts:2304）
 *        A3：blockedText 含 NOTICE「必须先戴面具成为红名劫匪」（产品模型 blocked；city/index.ts:1701-1733 cargoPickupBlock → theftBlocked → NOTICE.becomeCriminal；notices.ts:8）
 *   证据：093-menu.png（货物菜单，拿走货物 disabled）
 *   结果：证明菜单已出现且被产品标记为禁用/blocked；等待耗时写入 steps 与 summary
 *
 * S3 按 E 被拒
 *   前置：S2 通过；before=readMaskState（记录 cargo/identity/panelIds）
 *   动作：act(page, async () => page.keyboard.press("e"), { allowPromptMenu:true, reason:"093-press-E", testInfo }) → waitForTimeout(600) → after=readMaskState
 *        → shot 093-after-e.png → addStep「按 E 被拒」
 *   断言（assert.json A4-A6）：
 *        A4：after.cargo===null（按 E 后 ch.cargo 仍为 null，entities.ts:244）
 *        A5：after.identity==="civilian"（按 E 后身份仍为普通游客 g.p.identity）
 *        A6：after.panelIds toEqual([])（按 E 后未打开任何面板，#ui .panel[data-panel] 可见项为空）
 *   证据：093-after-e.png（按 E 被拒后）
 *   结果：证明服务端拒绝拾取，不落地货物、不改身份、不弹面板；只读，不改背包
 *
 * S4 证据完整性与收尾
 *   动作：badShots = shots 中缺失或 size<=1_000 的项 → addStep「证据截图」→ attach ROW-093-summary（cargo/label/identityMethod/menuWaitMs/model/dom/before/after/shots）→ saveResult
 *   断言：badShots 名称列表 toEqual([])
 *   证据：00-env.png、093-menu.png、093-after-e.png + result.json + ROW-093-summary 附件
 *   结果：主流程只读；afterEach 恢复 identityBefore（非 civilian 时 gmIdentity，annotation 写「state-normalize: 恢复身份 <x>（ok/失败）」）
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；整链 skip 仅限整链前置失败）：
 *   - scene：initTestEnv(roam) 失败（${init.reason}）；ensureScene 当前不在目标场景（locId=roam，迈阿密）；当前地图无 city_cargo 交互点（listCityLootTargets 静态 def+live 过滤后为空）
 *   - state：ensureCivilian 失败（identity 复位普通游客失败，GM backend.gm.switchIdentity setup 未成功）
 *   - input：prepareCityLootStand 未就绪（reason=no-stand/tp/container-not-live-after-tp/face/not-in-reach/menu-not-ready；oracle-invalid 抛错不 skip）；waitCargoMenu 5 秒轮询后 menu.model 仍为空（menuOf null）
 *   - inventory：无（不要求背包/货物前置）
 *
 * 资源预算：无一次性资源（不消耗货箱/门/掉落/存档槽；按 E 被拒不产生拾取，cargo 保持 null）；GM 仅做身份复位 setup，执行前记录 identityBefore 并在 afterEach 恢复。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、093-menu.png、093-after-e.png
 *
 * 断言顺序：S0-S3 边执行边截图并 addStep 增量写 result.json；菜单阶段先断言 A1-A3，按 E 后断言 A4-A6，最后断言截图完整性；硬断言只读产品模型/DOM 契约状态/ch.cargo/g.p.identity/面板列表，annotation 只 info。
 * 预期耗时：约 0.6–1.5 分钟（test.setTimeout 300_000 上限 5 分钟）：前置 initTestEnv + ensureScene + ensureCivilian 约 20–40 秒；找货箱与站位朝向约 5–15 秒；菜单轮询 ≤5 秒 + 120ms 帧等待；按 E 后 600ms 落定；截图约 3 秒。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { act } from "../flows/guard.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { ensureScene } from "../flows/stand.mjs";
import { listCityLootTargets, prepareCityLootStand } from "../flows/loot-interact.mjs";
import { readMenuPrompt, readMenuModel } from "../flows/multi-option.mjs";
import { ensureCivilian, readMaskState } from "../flows/mask.mjs";
import { gmIdentity } from "../flows/gm.mjs";

/**
 * ROW-093 普通游客拿货物被拒：环境归一 → 身份复位 → 找货箱站位 → 菜单判据 → 按 E 被拒
 *
 * 业务流（单 test，一次前置）：
 *   1. 前置：initTestEnv(roam, 不重置剧情) 归一场景 → ensureScene 复核 locId/名称 → ensureCivilian 复位普通游客
 *   2. 找点：运行时枚举静态 def+live 的 city_cargo（不写死 id/坐标）→ prepareCityLootStand 预计算站位+TP 等流式加载 → 产品菜单/可达复核
 *   3. 菜单：轮询到「拿走货物」项出现（最多 5 秒）→ 记录产品模型 blocked 与 DOM disabled
 *   4. 动作：按 E 执行被拒项（act 带地图/输入门禁）→ cargo 仍为 null、身份仍 civilian、无面板
 *   5. 证据：00-env / 093-menu / 093-after-e + result.json（中文 steps/shots），先落盘再断言
 *
 * 判据来源（产品源码，实读核对）：
 *   - city/index.ts:1701-1733  cargoPickupBlock → theftBlocked → NOTICE.becomeCriminal；
 *     city_cargo 菜单 title=货物名、option「拿走货物」
 *   - notices.ts:8             becomeCriminal = "你必须先戴面具成为红名劫匪"
 *   - 平民对 city_cargo：option.blocked 非空（产品模型 menuOf，权威）；DOM 渲染 disabled（hud.ts:2304）
 *   - cargo：ch.cargo（entities.ts:244），被拒时保持 null
 *
 * 口径：判据失效（no-live-inter/eval-error）→ oracle-invalid fail-fast；前置不满足 → skip data-precondition；
 *       产品模型存在但缺「拿走货物」项 → 产品偏差，直接 fail（不当 skip 掩盖）。
 *       GM 仅做身份复位 setup（backend.gm.switchIdentity）；执行前记录原身份，afterEach 恢复原身份（状态归一），在 evidence 里标注。
 */
const SCENE_ID = "roam";
const SCENE_NAME = "迈阿密";
const CARGO_KIND = "city_cargo";
const TAKE_OPTION = /拿走货物/;
const NOTICE = "必须先戴面具成为红名劫匪";
const MENU_WAIT_MS = 5_000;

const steps = [];
const shots = [];

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-093",
      name: "普通游客拿货物被拒",
      module: "搜刮与收益",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
    }, null, 2));
  } catch { /* ignore */ }
};

const addStep = (testInfo, name, status, message) => {
  name = humanStepName(name);
  message = humanStepMessage(message);
  steps.push({ name, status, message, durationMs: null });
  console.log(new Date().toISOString(), "[chain]", `步骤 ${steps.length} ${status} ${name} | ${message}`);
  saveResult(testInfo);
};

const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 2; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(200);
  }
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  shots.push({ name, label, path: file, size });
  await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return file;
};

/**
 * 环境干扰清理：迈阿密城内每有报案嫌犯且真人警察不足时，产品会对平民弹「警局招募巡警」模态面板
 * （police/index.ts:3061/3177 pressure → recruitment.request → policeBackup kind=recruit，modal、ESC 锁定，
 * ui/panels/police.ts:36-72）。模态打开时 HUD 交互菜单 DOM 不渲染（readMenuPrompt dom=[]）；按产品 UI
 * 点「暂不加入」（[data-role="decline"] → police.answerRecruit accept=false）关闭并让交互菜单恢复。
 * 只做环境归一（不触碰货箱/身份/cargo），不是被测项。
 */
const dismissAmbientRecruit = async (page) => {
  const st = await page.evaluate(() => {
    const vis = (e) => Boolean(e && e.getClientRects().length > 0);
    const el = [...document.querySelectorAll('#ui .panel[data-panel="policeBackup"]')].filter(vis).at(-1) ?? null;
    if (!el) return null;
    return { text: (el.innerText || "").replace(/\s+/g, " ").trim().slice(0, 80) };
  }).catch(() => null);
  if (!st) return false;
  const sel = '#ui .panel[data-panel="policeBackup"] [data-role="decline"]';
  const clicked = await page.locator(sel).last().click({ timeout: 2_000 }).then(() => true).catch(() => false);
  if (!clicked) {
    await page.evaluate(() => {
      const vis = (e) => Boolean(e && e.getClientRects().length > 0);
      const el = [...document.querySelectorAll('#ui .panel[data-panel="policeBackup"]')].filter(vis).at(-1) ?? null;
      const btn = el?.querySelector('[data-role="decline"]') ?? [...(el?.querySelectorAll("button") ?? [])].find((b) => /暂不加入|拒绝/.test(b.innerText || ""));
      btn?.click();
    }).catch(() => undefined);
  }
  await page.waitForTimeout(350);
  return true;
};

/** 轮询货物菜单：等产品模型里出现「拿走货物」项且 DOM 同步出现（清掉随机模态面板后）。 */
const waitCargoMenu = async (page, targetId, { timeoutMs = MENU_WAIT_MS } = {}) => {
  const t0 = Date.now();
  let model = null;
  let dom = null;
  let texts = [];
  let dismissed = 0;
  while (Date.now() - t0 < timeoutMs) {
    if (await dismissAmbientRecruit(page)) dismissed += 1;
    model = await readMenuModel(page, targetId);
    texts = (model?.options ?? []).map((o) => String(o.text ?? ""));
    if (model && texts.some((t) => TAKE_OPTION.test(t))) {
      // 再等一帧让 DOM 跟上（A2 读的是 DOM disabled）；若此刻被招募弹窗遮挡则清掉后重读
      await page.waitForTimeout(120);
      if (await dismissAmbientRecruit(page)) dismissed += 1;
      dom = await readMenuPrompt(page);
      if ((dom?.options ?? []).some((o) => TAKE_OPTION.test(String(o.text ?? "")))) {
        return { model, dom, texts, waitedMs: Date.now() - t0, dismissed };
      }
    }
    await page.waitForTimeout(200);
  }
  dom = await readMenuPrompt(page);
  return { model, dom, texts, waitedMs: Date.now() - t0, dismissed };
};

test.describe.configure({ retries: 0 });
test.use({ scene: false }); // selfScene：由 spec 的 initTestEnv 统一初始化，fixture 不预切

// 状态归一：记录执行前的身份，结束后恢复（只读用例不得把账号留在 civilian）
let identityBefore = null;

test.describe("ROW-093 普通游客拿货物被拒", () => {
  test.afterEach(async ({ game }, testInfo) => {
    if (!identityBefore || identityBefore === "civilian") return;
    const restore = await gmIdentity(game.page, identityBefore).catch((err) => ({ ok: false, error: String(err?.message ?? err) }));
    console.log(new Date().toISOString(), "[chain]", "identity-restore", JSON.stringify({ to: identityBefore, ok: restore?.ok !== false }));
    testInfo.annotations.push({
      type: "text-check",
      description: `state-normalize: 恢复身份 ${identityBefore}（${restore?.ok === false ? "失败" : "ok"}）`,
    });
  });

  test("菜单「拿走货物」disabled + blocked 提示 + cargo 保持 null", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    saveResult(testInfo); // 早期 skip 也留 result.json

    let target = null;
    let civMethod = null;
    await test.step("场景与身份前置", async () => {
      const init = await initTestEnv(page, SCENE_ID, {
        // 只读用例：不重置剧情（skipAll/lenny 都不改变本用例验的东西，只增加账号副作用）
        resetStory: false,
        force: true,
        ensureOnFoot: true,
        testInfo,
        why: "ROW-093",
      });
      if (!init.ok) {
        addStep(testInfo, "场景与身份前置", "skipped", `initTestEnv(${SCENE_ID}) 失败：${init.reason}`);
        throw new Error( `data-precondition: 环境初始化失败（${init.reason}）`);
      }
      await ensureScene(page, { test, testInfo, locId: SCENE_ID, nameIncludes: SCENE_NAME, reason: "ROW-093" });
      // 状态归一：记录原身份，GM 复位到普通游客，afterEach 恢复（避免污染后续用例）
      const beforeState = await readMaskState(page);
      identityBefore = beforeState?.identity ?? "civilian";
      const civ = await ensureCivilian(page);
      if (!civ.ok) {
        addStep(testInfo, "场景与身份前置", "skipped", `identity 复位普通游客失败（${civ.reason ?? civ.method}）`);
        throw new Error( `data-precondition: identity 复位普通游客失败（${civ.reason ?? civ.method}）`);
      }
      civMethod = civ.method;
      await shot(page, testInfo, "00-env.png", "场景与普通游客身份");
      addStep(testInfo, "场景与身份前置", "passed",
        `场景=${SCENE_ID}（${SCENE_NAME}）身份=普通游客 复位方式=${civ.method} 原身份=${identityBefore ?? "未知"}`);
    });

    await test.step("货物点与站位", async () => {
      // 城市货箱懒实例化：出生点附近 interById 可能为空；动态货位未必都已实例化，live 优先逐个尝试。
      const cargos = (await listCityLootTargets(page, [CARGO_KIND]))
        .filter((c) => c.enabled && !c.hidden)
        .sort((a, b) => (b.live === true ? 1 : 0) - (a.live === true ? 1 : 0));
      if (!cargos.length) {
        addStep(testInfo, "货物点与站位", "skipped", `当前地图无 ${CARGO_KIND} 交互点（locId=${SCENE_ID}）`);
        throw new Error( `data-precondition: 当前地图无 ${CARGO_KIND} 交互点（locId=${SCENE_ID}）`);
      }
      // 静态 def 目标尚未 live：按产品坐标预计算站位 → 单次 TP → 等懒实例化 → menuOf/朝向/可达用产品判据复核。
      const failed = [];
      let prepared = null;
      for (const candidate of cargos.slice(0, 6)) {
        const attempt = await prepareCityLootStand(page, candidate, { distance: 1.2, requireMenu: true });
        if (attempt.ok) { prepared = attempt; target = candidate; break; }
        if (String(attempt.reason ?? "").startsWith("oracle-invalid")) throw new Error(`oracle-invalid: ${attempt.reason}`);
        failed.push(`${candidate.id}:${attempt.reason}`);
      }
      if (!prepared) {
        const reason = failed.join(" | ") || "no-candidate";
        addStep(testInfo, "货物点与站位", "skipped", `货物站位/菜单未就绪（${reason}）`);
        throw new Error( `data-precondition: 货物站位/菜单未就绪（${reason}）`);
      }
      addStep(testInfo, "货物点与站位", "passed",
        `货物=${target.id}（${target.label}）站位=(${prepared.stand?.x}, ${prepared.stand?.z}) 朝向=menu 可达=是（via=prepareCityLootStand）`);
    });

    const menu = await waitCargoMenu(page, target.id);
    if (!menu.model) {
      addStep(testInfo, "菜单与禁用判据", "skipped", `读不到货物菜单模型（menu=menuOf null，targetId=${target.id}，等待 ${menu.waitedMs} 毫秒）`);
      throw new Error( `data-precondition: 读不到货物菜单模型（menu=menuOf null，targetId=${target.id}）`);
    }
    const takeOpt = (menu.model.options ?? []).find((o) => TAKE_OPTION.test(String(o.text ?? ""))) ?? null;
    if (!takeOpt) {
      // 菜单模型存在却没有「拿走货物」→ 产品偏差，不能 skip 掩盖
      throw new Error(`产品菜单缺少「拿走货物」项（targetId=${target.id}，title=${menu.model.title}，options=${JSON.stringify(menu.texts)}）`);
    }

    const domTake = (menu.dom?.options ?? []).find((o) => TAKE_OPTION.test(String(o.text ?? ""))) ?? null;
    const blockedText = String(takeOpt.blocked ?? "");
    await shot(page, testInfo, "093-menu.png", "货物菜单（拿走货物 disabled）");
    addStep(testInfo, "菜单与禁用判据", "passed",
      `标题=${menu.model.title}；选项=${menu.texts.join("/") || "无"}；DOM disabled=${domTake?.disabled === true ? "是" : "否"}；blocked=${blockedText || "无"}；等待 ${menu.waitedMs} 毫秒；环境弹窗清理=${menu.dismissed ?? 0} 次`);

    expect(String(menu.model.title ?? "").length, `菜单标题应非空（货箱名，title=${menu.model.title}）`).toBeGreaterThan(0); // A1
    expect(domTake?.disabled, `「拿走货物」应 disabled（dom=${JSON.stringify(menu.dom?.options)}）`).toBe(true); // A2
    expect(blockedText, `blocked 应含提示（blocked=${blockedText}）`).toContain(NOTICE); // A3

    // 按 E 执行被拒项（服务端返回拒绝，cargo 不落地）；世界菜单已开 → allowPromptMenu
    const before = await readMaskState(page);
    await act(page, async () => { await page.keyboard.press("e"); }, { allowPromptMenu: true, reason: "093-press-E", testInfo });
    await page.waitForTimeout(600);
    const after = await readMaskState(page);
    await shot(page, testInfo, "093-after-e.png", "按 E 被拒后");
    addStep(testInfo, "按 E 被拒", "passed",
      `cargo=${after.cargo === null ? "无" : String(after.cargo)}；身份=${after.identity === "civilian" ? "普通游客" : String(after.identity)}；面板=${after.panelIds?.join("/") || "无"}`);

    expect(after.cargo, `按 E 后 cargo 应为 null（before=${before.cargo}）`).toBeNull(); // A4
    expect(after.identity, "按 E 后身份应仍为 civilian").toBe("civilian"); // A5
    expect(after.panelIds, "按 E 后不应打开面板").toEqual([]); // A6

    const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "证据截图", badShots.length ? "failed" : "passed", `共 ${shots.length} 张截图`);
    expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);

    await testInfo.attach("ROW-093-summary", {
      body: JSON.stringify({
        cargo: target.id,
        label: target.label,
        identityMethod: civMethod,
        menuWaitMs: menu.waitedMs,
        ambientRecruitDismissed: menu.dismissed ?? 0,
        model: menu.model,
        dom: menu.dom,
        before,
        after,
        shots: shots.map((s) => ({ name: s.name, size: s.size })),
      }, null, 2),
      contentType: "application/json",
    });
    saveResult(testInfo);
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
