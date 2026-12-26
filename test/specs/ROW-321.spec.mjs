/**
 * ROW-321 RN-1127-0519｜成交未取刷新后待领货款保留
 * 一句话目的：在隔离单机存档 slot（?backend=local&slot=b09_321）里真实走完「GM setup 发可售物品 watch → 产品 travel.go 进迈阿密海滨特区 roam →
 *            锁血守卫 + 真实 T 戴面具成为红名 → 销赃人真实交易成交（未领取，现金区产生待领货款）→ 到现金区读菜单提示原文 → g.save 落盘 →
 *            F5 整页刷新 → 主菜单真实点「出发」续档 → travel.go 回 roam → 重读全部现金区/菜单提示原文/随身现金/背包」，
 *            按 CSV 预期「记录实际表现及提示原文，不预设未确认的恢复规则，也不判通过或失败」执行：待领货款是否保留只以布尔+前后数值如实记录，
 *            不以 preserved=true 作为硬失败阈值；硬断言只覆盖可验证的基础设施、成交产生待领货款、刷新续档成功与记录完整性。
 *
 * 产品源码口径（D:/codes/redname @ e33eb722bb，只读）：
 *   - 销赃成交待领货款：`core/systems/city/index.ts:1641-1748 completeFenceDeal` → `cashSettlement.ts:206-227 putCash`
 *     （CashLot{owner,team,source,sourceKind,protectLeftSec:60,total,remaining,paid,stolen,seized} 写入 `g.s.sys.cashSettlement.lots[loc/inter]`，
 *     并 syncZone 投影 `city_cash` 交互点 data.cash/owners/byOwner/protected；toast「成交 $X，货款已放至买家旁待领」）；
 *     `cashSettlement.ts:239-338` 需长按 E 才 addCash（CASH{step:15000,reach:3,seconds:0.75,protectSec:60}），未领取前 g.p.cash 不变。
 *   - 销赃角色门槛：`service-blueprints svc_fence_buyer.interact.allowedFactions=["criminal"]`（非罪犯提示「需要先戴上面具成为罪犯」）；
 *     单机内走真实 T 戴面具（失败 local GM switchIdentity 兜底并记录 method；applyIdentity→refreshLoadout 同步 faction/masked）。
 *   - 单机存档/刷新：`core/soloSave.ts:5-13,51-88`（slot 键 `robrun.slot.<slot>.robrun.save` = {profile,server}，server.sys.cashSettlement.lots）；
 *     `core/game.ts:500-524,562-606`（load 恢复 server + advance 离线补算；save 写盘）；`main.ts:1054-1058 pagehide→g.save`；
 *     刷新后本地启动主菜单「出发」→ `startSoloFromMenu`→`ui/boot.ts:18-28 showHome` → `travel.go`（`miami.ts:24-28 pick=enterCity civilian→g.go("roam")`）
 *     → `enterLocation` 调 `restoreCashZones`（`cashSettlement.ts:446+`）按账本余额投影 `city_cash` data.cash。
 *   - 现金区菜单：`cashSettlement.ts:424-441 registerInteraction("city_cash")`：title=交互点 label，Miami note「长按交互领取货款。」、
 *     option「领取现金」（非 Miami 为「拿走现金」/「销赃货款现区（3 米内长按取现）」）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：openSoloGame(browser,{slot:"b09_321"})（隔离 incognito 本地存档 + 主菜单出发 → 红名号 prison）；失败 → 0519 scene skip
 *      动作：closeAllVisiblePanels；readSoloSaleState 基线（remote=false/hasServer=true/locId=prison/identity/masked/faction/cash）；截 00-env-solo.png
 *      断言：A1 remote=false、A2 hasServer=true；记录 summary.setup.solo
 *   S1 GM setup 与进城
 *      前置：S0 就绪
 *      动作：soloGmGiveItem(page,"watch",1)（仅隔离单机 slot setup，轮询背包 +1）→ enterSoloRoam（产品命令 travel.go{id:"roam"}→enterCity）→ 截 01-solo-city.png
 *      断言：A3 进入 locId=roam；GM 发放失败按 inventory skip，进城失败按 scene skip
 *   S2 锁血守卫 + 红名身份
 *      前置：roam 场景玩家就绪
 *      动作：beginGodGuard(page,{why:"ROW-321"})（基线读取→显式/回退开启并回读）→ ensureSoloCriminal（真实 T 优先，失败 local GM switchIdentity 兜底，轮询 identity=criminal/masked/faction）
 *      断言：A4 identity=criminal 且 masked/faction 罪犯就绪；失败按 state skip；记录 guard/method
 *   S3 销赃成交（未领取）并读现金区提示原文
 *      前置：罪犯身份 + 背包 watch≥1 + 城内销赃人/现金区已实例化
 *      动作：doSoloFenceDeal(page,{itemId:"watch"})：pickFenceTargets 选 fence+cashZone → prepareCityLootStand 动态站位（不写死坐标）→ openFencePanel 真实 E/面板
 *            → 截 02-fence-before-deal.png → stageFenceGoods 选赃物 → clickFencePrimary 完成交易（UI 未命中时以同源产品命令 city.fence{slots,expected} 兜底并记 via）
 *            → 轮询 cashZone.data.cash 增加且背包 watch 减少 → 截 03-deal-pending-toast.png → 记录 pendingBefore/toast/背包/cash
 *            → readCashPrompt：站到现金区 1.5m 读产品菜单模型/DOM 原文（title/note/options/toast，不点击/不领取）→ 截 04-pending-before-reload.png
 *      断言：A5 成交结算成功、A6 待领货款 pendingBefore>0、A7 背包 watch 减少、A8 成交未领取时随身现金不变；
 *            站位/菜单/命令失败按 input skip，成交未产生待领货款按 state skip
 *   S4 落盘与刷新续档
 *      前置：S3 完成且未领取（现金区 cash>0）
 *      动作：flushSoloSave(page,"b09_321")（调用产品 g.save() 并回读 slot save 摘要：hasCashSettlement/lots）→ reloadSoloResumeRoam：
 *            page.reload（等价 F5）→ 等本地启动主菜单 → 截 05-after-reload-boot.png → 真实点击「出发」→ showHome → 产品 travel.go 回 roam → 截 06-after-reload-city.png
 *      断言：A9 g.save() 成功、A10 刷新续档回 roam（loading 隐藏）；save 内 cashSettlement 结构按记录写入 limitation（不硬判 shape）；
 *            刷新启动/续档失败按 scene/input skip
 *   S5 刷新后核对（记录型，不预设恢复规则）
 *      动作：readAllCashZones（全部 city_cash 投影）→ readCashPrompt 读刷新后现金区菜单提示原文 → 截 07-after-reload-cashzone.png
 *            → readSoloSaleState after → diffPending(before,after) 对比 pending/zones/cash/背包
 *      断言：A11 刷新后至少 1 个 city_cash 可读、A12 刷新后现金区菜单可读、A13 刷新后提示原文含「现金」、A14 刷新前提示原文含「现金」、
 *            A15 刷新后菜单提示含长按/取现说明、A16 刷新前后随身现金未变、A17 刷新前后背包未变、A18 preserved 为布尔记录（不判 true/false）；
 *            失败原因写入 observed/limitations
 *   Z 收尾（finally 必跑）
 *      动作：closeAllVisiblePanels →（身份变化时）restoreIdentity 回基线 → restoreGodGuard(page,guard) 按基线恢复锁血 → 截 99-restored.png → closeIsolated(context) → attach/result
 *      断言：A19 problems=[]、A20 行 0519 executed、A21 skippedRows=[]、A22 badShots=[]、A23 截图清单一致
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：openSoloGame 失败；产品 travel.go 进城失败；刷新后启动/续档进城失败（scene：场景/交互点）
 *   - inventory：GM 发放 watch 未落袋（inventory：背包 库存）
 *   - input：站位/交互菜单/销赃面板/按钮或命令兜底失败（input：menu/option/站位）
 *   - state：无法戴面具成为罪犯、销赃成交未产生待领货款、现金区缺失或菜单前置未满足（state：身份/面具/一次性前置）
 *
 * 资源预算/清理：隔离 incognito context + 单机 slot b09_321（空 localStorage，结束随 context 关闭丢弃）；GM 仅在该可丢弃隔离 slot 内做 setup
 *   （giveItem watch 1 件；身份真实 T 失败时 switchIdentity 兜底）与收尾恢复（restoreIdentity/restoreGodGuard）；不触碰 lane/共享账号/共享房。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env-solo.png、01-solo-city.png、02-fence-before-deal.png、03-deal-pending-toast.png、04-pending-before-reload.png、
 *   05-after-reload-boot.png、06-after-reload-city.png、07-after-reload-cashzone.png、99-restored.png
 *
 * 断言顺序：S0–S5 边执行边截图/落盘 → finally 收尾/恢复/关闭 context → skippedRows 非空则 data-precondition skip →
 *           证据完整性 + A1–A23 硬断言（按 // A* 行号同步 assert.json）→ skippedRows===[] 末尾守卫。
 * 预期耗时：约 2.5–4.5 分钟（openSolo 15–40s + 进城/戴面具/站位/成交 20–50s + reload 续档进城 20–60s + 收尾；test.setTimeout 540s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { closeIsolated } from "../flows/b02-dev-b02-01.mjs";
import { openSoloGame, closeAllVisiblePanels } from "../flows/b09-dev-b09-06.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  readSoloSaleState, flushSoloSave, soloGmGiveItem, enterSoloRoam, ensureSoloCriminal,
  readAllCashZones, readCashPrompt, doSoloFenceDeal, reloadSoloResumeRoam, diffPending,
} from "../flows/g5-dev-g5-11.mjs";

const CASE_ID = "ROW-321";
const ROW_0519 = "RN-1127-0519";
const SOLO_SLOT = "b09_321";
const SHOT_NAMES = [
  "00-env-solo.png", "01-solo-city.png", "02-fence-before-deal.png", "03-deal-pending-toast.png",
  "04-pending-before-reload.png", "05-after-reload-boot.png", "06-after-reload-city.png",
  "07-after-reload-cashzone.png", "99-restored.png",
];

const steps = [];
const shots = [];
const skippedRows = [];
const rows = { [ROW_0519]: { status: "pending" } };
const summary = {
  wi: "DEV-G5-11", caseId: CASE_ID, rows, observed: {}, setup: {}, cleanup: {}, limitations: [],
  legacyCsvDiff: {
    preserveRule: "CSV 0519 预期明确「记录实际表现及提示原文，不预设未确认的恢复规则，也不判通过或失败」：本 spec 不对 preserved（刷新后待领货款是否保留）作硬断言，只把成交待领金额/pendingAfter/zones/cash/背包/提示原文/存档 lots 摘要写入 observed/steps/result.json 与截图；preserved 布尔与 preservedExact 如实记录。",
    prompt: "旧 CSV「观察提示」未固定文案：按当前源码 cashSettlement.ts:424-441，Miami 现金区菜单 title=交互点 label、note「长按交互领取货款。」、option「领取现金」；成交 toast「成交 $X，货款已放至买家旁待领」（city/index.ts:1680）。记录原文，不强迫旧文案。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: ROW_0519,
      name: "RN-1127-0519｜成交未取刷新后待领货款保留",
      module: "存档与联机", wi: "DEV-G5-11",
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
  const safeName = humanStepName(name);
  const safeMessage = humanStepMessage(message);
  steps.push({ name: safeName, status, message: safeMessage, durationMs: null });
  log(`步骤 ${steps.length} ${status} ${safeName} | ${safeMessage}`);
  saveResult(testInfo);
};
const markSkipped = (testInfo, kind, reason) => {
  rows[ROW_0519] = { ...(rows[ROW_0519] ?? {}), status: "skipped", kind, reason };
  if (!skippedRows.some((r) => r.id === ROW_0519)) skippedRows.push({ id: ROW_0519, kind, reason });
  addStep(testInfo, `${ROW_0519} 行前置不足`, "skipped", `data-precondition(${kind}): ${reason}`);
};
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 3; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(280);
  }
  const rec = { name, label, path: file, size };
  const idx = shots.findIndex((s) => s.name === name);
  if (idx >= 0) shots[idx] = rec; else shots.push(rec);
  if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  log("shot", name, `${size}B`);
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  return rec;
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-321｜单机存档刷新与安全重进", () => {
  test("RN-1127-0519｜成交未取刷新后待领货款保留", async ({ game }, testInfo) => {
    test.setTimeout(540_000);
    const { browser } = game;
    saveResult(testInfo);
    let solo = null;
    let page = null;
    let context = null;
    let godGuard = null;
    let identityBefore = null;
    const obs = { s0: null, give: null, roam: null, criminal: null, godGuard: null, deal: null, promptBefore: null, save: null, reload: null, zonesAfter: null, promptAfter: null, diff: null, identityRestore: null, godGuardRestore: null, problems: [] };
    summary.observed = obs;

    try {
      await test.step("S0 隔离单机档（slot b09_321）", async () => {
        solo = await openSoloGame(browser, { slot: SOLO_SLOT, reason: CASE_ID });
        page = solo.page;
        context = solo.context;
        if (!solo.ok || !page) {
          summary.setup.solo = { ok: false, stage: solo.stage, reason: solo.reason ?? "unknown", url: solo.url ?? null };
          addStep(testInfo, "S0 隔离单机档", "skipped", `隔离单机档未就绪（阶段=${solo.stage ?? "未知"} 原因=${solo.reason ?? "unknown"}）`);
          markSkipped(testInfo, "scene", `隔离单机档未就绪（scene：场景/入口 ${solo.stage ?? "?"}:${solo.reason ?? "unknown"}）`);
          return;
        }
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        await page.bringToFront().catch(() => undefined);
        const st = await readSoloSaleState(page);
        obs.s0 = { ok: st.ok === true, reason: st.reason ?? null, remote: st.remote === true, hasServer: st.hasServer === true, locId: st.locId, identity: st.identity, masked: st.masked === true, faction: st.faction ?? null, cash: st.cash, slotKeys: st.slotKeys ?? [], url: solo.url };
        identityBefore = st.identity ?? "civilian";
        summary.setup.solo = { ok: st.ok === true, stage: solo.stage, url: solo.url, remote: st.remote === true, hasServer: st.hasServer === true, locId: st.locId, slotKeys: st.slotKeys ?? [] };
        if (st.ok !== true) {
          obs.problems.push(`S0 单机档状态不可读（${st.reason ?? "unknown"}）`);
          markSkipped(testInfo, "scene", `隔离单机档场景状态不可读（scene：场景 locId=${st.locId ?? "无"}）`);
          return;
        }
        await shot(page, testInfo, "00-env-solo.png", "隔离单机档（slot b09_321）初始现场（红名号）");
        addStep(testInfo, "S0 隔离单机档", "passed", `地址=${solo.url} 单机=${st.remote ? "否" : "是"} 有州服=${st.hasServer ? "是" : "否"} 初始场景=${st.locId ?? "无"} 身份=${st.identity ?? "无"} 存档槽键=${(st.slotKeys ?? []).join("/") || "无"}`);
      });

      if (skippedRows.length) return;

      await test.step("S1 GM setup 发可售物品并进城", async () => {
        if (!page) return;
        const give = await soloGmGiveItem(page, "watch", 1);
        obs.give = { ok: give.ok, before: give.before, after: give.after, reason: give.reason ?? null, res: give.res ?? null };
        summary.setup.give = obs.give;
        if (!give.ok) {
          markSkipped(testInfo, "inventory", `GM 发放 watch 未落袋（inventory：背包 库存 ${give.reason ?? "unknown"}）`);
          return;
        }
        const roam = await enterSoloRoam(page);
        obs.roam = { ok: roam.ok === true, reason: roam.reason ?? null, locId: roam.state?.locId ?? null, loadingVisible: roam.state?.loadingVisible ?? null };
        if (!roam.ok) {
          markSkipped(testInfo, "scene", `产品 travel.go 进城失败（scene：场景/交互点 ${roam.reason ?? "unknown"}）`);
          return;
        }
        await shot(page, testInfo, "01-solo-city.png", "产品 travel.go 进入迈阿密海滨特区（roam）");
        addStep(testInfo, "S1 GM setup 发可售物品并进城", "passed", `watch 背包 ${give.before}→${give.after}；进入场景=${roam.state?.locId ?? "无"}`);
      });

      if (skippedRows.length) return;

      await test.step("S2 锁血守卫与红名身份", async () => {
        if (!page) return;
        godGuard = await beginGodGuard(page, { why: CASE_ID }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        obs.godGuard = { ok: godGuard?.ok === true, before: godGuard?.before ?? null, after: godGuard?.after ?? null, action: godGuard?.action ?? null, reason: godGuard?.reason ?? null };
        summary.setup.godGuard = obs.godGuard;
        if (!godGuard?.ok) summary.limitations.push(`锁血守卫未确认开启（${godGuard?.reason ?? "unknown"}），按实际记录`);
        const crim = await ensureSoloCriminal(page);
        obs.criminal = { ok: crim.ok === true, method: crim.method ?? null, reason: crim.reason ?? null, before: crim.before ?? null, identity: crim.state?.identity ?? null, masked: crim.state?.masked === true, faction: crim.state?.faction ?? null };
        if (!crim.ok) {
          markSkipped(testInfo, "state", `无法戴面具成为罪犯（state：身份/面具 identity=${crim.state?.identity ?? "无"} masked=${crim.state?.masked ?? false}）`);
          return;
        }
        addStep(testInfo, "S2 锁血守卫与红名身份", "passed", `锁血守卫=${obs.godGuard.ok ? "已开启" : "未确认"}（基线=${obs.godGuard.before}） 红名方式=${crim.method ?? "无"} 身份=${crim.state?.identity ?? "无"} 面具=${crim.state?.masked ? "是" : "否"} 阵营=${crim.state?.faction ?? "无"}`);
      });

      if (skippedRows.length) return;

      await test.step("S3 销赃成交（未领取）并读现金区提示原文", async () => {
        if (!page) return;
        const deal = await doSoloFenceDeal(page, {
          itemId: "watch", testInfo, reason: "ROW-321-fence",
          onStaged: async () => { await shot(page, testInfo, "02-fence-before-deal.png", "销赃人面板已选入 watch 待成交"); },
          onAfter: async () => { await shot(page, testInfo, "03-deal-pending-toast.png", "成交后待领货款入现金区（未领取，观察提示）"); },
        }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 140), last: null, targets: null }));
        obs.deal = deal;
        if (!deal.ok) {
          const lastUi = deal.last?.ui ?? deal.ui ?? null;
          const uiFail = Boolean(lastUi && ((lastUi.panel && lastUi.panel.ok === false) || (lastUi.staged && lastUi.staged.ok === false) || (lastUi.command && lastUi.command.ok === false)));
          if (deal.stage === "precondition") {
            markSkipped(testInfo, "inventory", `背包无 watch 可售（inventory：背包 物品 ${deal.reason ?? "unknown"}）`);
          } else if (deal.stage === "targets") {
            markSkipped(testInfo, "scene", `未找到带现金区的销赃人（scene：交互点 ${deal.reason ?? "unknown"}）`);
          } else if (uiFail || deal.stage === "command") {
            markSkipped(testInfo, "input", `销赃站位/交互菜单或命令兜底失败（input：menu/option/站位 ${deal.reason ?? "unknown"} / ${lastUi?.panel?.reason ?? lastUi?.staged?.reason ?? lastUi?.command?.error ?? "无"}）`);
          } else {
            markSkipped(testInfo, "state", `销赃成交未产生待领货款（state：一次性前置 ${deal.stage ?? "?"}:${deal.reason ?? deal.last?.reason ?? "unknown"}）`);
          }
          return;
        }
        const promptBefore = await readCashPrompt(page, deal.cashZoneId, { testInfo, reason: "ROW-321-cash-before" }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), prompt: null, promptText: "" }));
        obs.promptBefore = { ok: promptBefore.ok === true, reason: promptBefore.reason ?? null, zone: promptBefore.zone ?? null, prompt: promptBefore.prompt ?? null, promptText: promptBefore.promptText ?? "", menuModel: promptBefore.menuModel ?? null, stand: promptBefore.stand ?? null };
        if (!promptBefore.ok) {
          const kind = /stand|face|tp|reach|menu/i.test(String(promptBefore.reason ?? "")) ? "input" : "state";
          markSkipped(testInfo, kind, `刷新前现金区站位/菜单未就绪（${kind}：${promptBefore.reason ?? "unknown"}）`);
          return;
        }
        await shot(page, testInfo, "04-pending-before-reload.png", "刷新前现金区待领货款与提示原文");
        addStep(testInfo, "S3 销赃成交与现金区提示", "passed", `成交方式=${deal.via} 销赃人=${deal.fence?.id ?? "无"} 现金区=${deal.cashZoneId} 待领金额=${deal.pendingBefore} 背包 watch ${deal.before?.invItem ?? "无"}→${deal.after?.invItem ?? "无"} 随身现金 ${deal.before?.cash ?? "无"}→${deal.after?.cash ?? "无"} 提示原文=${obs.promptBefore.promptText || "无"}`);
      });

      if (skippedRows.length) return;

      await test.step("S4 落盘与刷新续档", async () => {
        if (!page) return;
        const save = await flushSoloSave(page, SOLO_SLOT);
        const sm = save.summary ?? {};
        obs.save = { ok: save.ok === true, reason: save.reason ?? null, key: sm.key ?? null, bytes: sm.bytes ?? 0, hasServer: sm.hasServer === true, hasCashSettlement: sm.hasCashSettlement === true, hasLots: sm.hasLots === true, lots: sm.lots ?? [], lotsRemainingSum: sm.lotsRemainingSum ?? 0 };
        summary.setup.save = obs.save;
        if (!obs.save.hasCashSettlement) summary.limitations.push(`单机 slot 存档内未读到 sys.cashSettlement（hasCashSettlement=false；save.ok=${obs.save.ok} bytes=${obs.save.bytes}），按实际记录不硬失败`);
        if (!save.ok) summary.limitations.push(`g.save() 返回非成功（${save.reason ?? "unknown"}）；pagehide 仍会触发保存`);
        const beforeReload = await readSoloSaleState(page);
        const reload = await reloadSoloResumeRoam(page, {
          locId: "roam", testInfo,
          onBoot: async () => { await shot(page, testInfo, "05-after-reload-boot.png", "F5 刷新后本地启动停留在主菜单（续档入口）"); },
        }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 140) }));
        obs.beforeReload = beforeReload;
        obs.reload = { ok: reload.ok === true, stage: reload.stage ?? null, reason: reload.reason ?? null, reloadError: reload.reloadError ?? null, boot: reload.boot ?? null, runClick: reload.runClick ?? null, home: reload.home ?? null, travel: reload.travel ?? null, locId: reload.state?.locId ?? null, loadingVisible: reload.state?.loadingVisible ?? null };
        if (!reload.ok) {
          const kind = reload.stage === "click" ? "input" : "scene";
          markSkipped(testInfo, kind, `刷新后续档回城失败（${kind}：${reload.stage ?? "?"}:${reload.reason ?? "unknown"}）`);
          return;
        }
        await shot(page, testInfo, "06-after-reload-city.png", "刷新后续档回到迈阿密海滨特区（roam）");
        addStep(testInfo, "S4 落盘与刷新续档", "passed", `落盘=${obs.save.ok ? "成功" : "失败"} 字节=${obs.save.bytes} 存档含现金结算=${obs.save.hasCashSettlement ? "是" : "否"} 待领合计=${obs.save.lotsRemainingSum} 刷新续档场景=${obs.reload.locId ?? "无"} 启动停留=${(obs.reload.boot?.panels ?? []).join("/") || "无"} 进城方式=${obs.reload.travel?.already ? "已在城内" : "travel.go"}`);
      });

      if (skippedRows.length) return;

      await test.step("S5 刷新后核对（记录型）", async () => {
        if (!page) return;
        const zonesAfter = await readAllCashZones(page);
        obs.zonesAfter = { ok: zonesAfter.ok === true, count: zonesAfter.count, total: zonesAfter.total, zones: zonesAfter.zones ?? [] };
        if (!zonesAfter.ok || zonesAfter.count < 1) {
          markSkipped(testInfo, "state", `刷新后未读到任何 city_cash 现金区（state：交互点/一次性前置 count=${zonesAfter.count ?? 0}）`);
          return;
        }
        const promptAfter = await readCashPrompt(page, obs.deal.cashZoneId, { testInfo, reason: "ROW-321-cash-after" }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), prompt: null, promptText: "" }));
        obs.promptAfter = { ok: promptAfter.ok === true, reason: promptAfter.reason ?? null, zone: promptAfter.zone ?? null, prompt: promptAfter.prompt ?? null, promptText: promptAfter.promptText ?? "", menuModel: promptAfter.menuModel ?? null, stand: promptAfter.stand ?? null };
        if (!promptAfter.ok) {
          const kind = /stand|face|tp|reach|menu/i.test(String(promptAfter.reason ?? "")) ? "input" : "state";
          markSkipped(testInfo, kind, `刷新后现金区站位/菜单未就绪（${kind}：${promptAfter.reason ?? "unknown"}）`);
          return;
        }
        await shot(page, testInfo, "07-after-reload-cashzone.png", "刷新后现金区核对：待领货款与提示原文（记录型）");
        const afterState = await readSoloSaleState(page);
        const diff = diffPending(obs.beforeReload ?? {}, afterState, { itemId: "watch", targetCashZoneId: obs.deal.cashZoneId });
        obs.diff = diff;
        obs.afterState = { ok: afterState.ok === true, locId: afterState.locId, cash: afterState.cash, counts: afterState.counts, cashZones: afterState.cashZones ?? [] };
        if (afterState.ok !== true || obs.beforeReload?.ok !== true) obs.problems.push(`刷新前后状态读取异常（before=${obs.beforeReload?.ok ?? "无"} after=${afterState.ok}）`);
        // 记录型：刷新后待领货款保留与否均按实际写入 observed/steps/result，不预设恢复规则、不因此判失败
        summary.limitations.push(`刷新前待领=${obs.diff.pendingBefore} → 刷新后待领=${obs.diff.pendingAfter}（preserved=${obs.diff.preserved} preservedExact=${obs.diff.preservedExact} zoneStillPresent=${obs.diff.zoneStillPresent}）`);
        summary.limitations.push(`刷新前后提示原文：前「${obs.promptBefore?.promptText ?? "无"}」/ 后「${obs.promptAfter?.promptText ?? "无"}」`);
        summary.limitations.push(`单机存档键 robrun.slot.${SOLO_SLOT}.robrun.save={profile,server}；server.sys.cashSettlement.lots 记录 lots=${obs.save?.lots?.length ?? 0} 条，待领合计=${obs.save?.lotsRemainingSum ?? 0}`);
        rows[ROW_0519] = {
          status: "executed",
          recorded: true,
          solo: obs.s0,
          give: obs.give,
          roam: obs.roam,
          godGuard: obs.godGuard,
          criminal: obs.criminal,
          deal: {
            ok: obs.deal.ok, via: obs.deal.via, fenceId: obs.deal.fence?.id ?? null, cashZoneId: obs.deal.cashZoneId,
            pendingBefore: obs.deal.pendingBefore, invDelta: obs.deal.invDelta, pendingDelta: obs.deal.pendingDelta,
            before: obs.deal.before ?? null, after: obs.deal.after ?? null, toasts: obs.deal.toasts ?? [],
          },
          promptBefore: obs.promptBefore,
          save: obs.save,
          reload: obs.reload,
          zonesAfter: obs.zonesAfter,
          promptAfter: obs.promptAfter,
          diff: {
            targetCashZoneId: obs.diff.targetCashZoneId, pendingBefore: obs.diff.pendingBefore, pendingAfter: obs.diff.pendingAfter,
            totalBefore: obs.diff.totalBefore, totalAfter: obs.diff.totalAfter,
            preserved: obs.diff.preserved, preservedExact: obs.diff.preservedExact, zoneStillPresent: obs.diff.zoneStillPresent,
            cashBefore: obs.diff.cashBefore, cashAfter: obs.diff.cashAfter, cashUnchanged: obs.diff.cashUnchanged,
            invBefore: obs.diff.invBefore, invAfter: obs.diff.invAfter, invUnchanged: obs.diff.invUnchanged,
            zonesBefore: obs.diff.zonesBefore, zonesAfter: obs.diff.zonesAfter,
          },
          limitations: summary.limitations,
          problems: obs.problems,
          sourceMap: "core/systems/city/index.ts:1641-1748；core/systems/city/cashSettlement.ts:29-55,110-338,393-441,446+；service-blueprints svc_fence_buyer allowedFactions=[criminal]；core/soloSave.ts:5-13,51-88；core/game.ts:500-524,562-606；main.ts:1054-1058；ui/boot.ts:18-28；core/locations/miami.ts:24-28；flows/g5-dev-g5-11.mjs；flows/b02-dev-b02-10.mjs；flows/loot-interact.mjs prepareCityLootStand；flows/mask.mjs；flows/god-guard.mjs",
          visualEvidence: ["screenshot:02-fence-before-deal.png", "screenshot:03-deal-pending-toast.png", "screenshot:04-pending-before-reload.png", "screenshot:05-after-reload-boot.png", "screenshot:06-after-reload-city.png", "screenshot:07-after-reload-cashzone.png"],
        };
        addStep(testInfo, "S5 刷新后核对（记录型）", "passed", `刷新前待领=${obs.diff.pendingBefore} 刷新后待领=${obs.diff.pendingAfter} 保留=${obs.diff.preserved ? "是" : "否"} 精确一致=${obs.diff.preservedExact ? "是" : "否"} 现金区仍在=${obs.diff.zoneStillPresent ? "是" : "否"} 现金=${obs.diff.cashBefore}→${obs.diff.cashAfter} 背包一致=${obs.diff.invUnchanged ? "是" : "否"} 刷新后提示原文=${obs.promptAfter.promptText || "无"}（按 CSV 口径记录实际表现，不预设恢复规则）`);
        saveResult(testInfo);
      });
    } catch (err) {
      log("执行异常", String(err?.message ?? err).slice(0, 200));
      obs.error = String(err?.message ?? err).slice(0, 200);
      obs.problems.push(`执行异常：${obs.error}`);
    } finally {
      try {
        if (page && !page.isClosed()) {
          await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
          const curMask = await readMaskState(page).catch(() => null);
          const curIdentity = curMask?.identity ?? null;
          if (identityBefore && curIdentity && curIdentity !== identityBefore) {
            const restored = await restoreIdentity(page, identityBefore).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 140) }));
            obs.identityRestore = { ok: restored?.ok !== false, from: curIdentity, to: identityBefore, method: restored?.method ?? null };
          } else {
            obs.identityRestore = { ok: true, from: curIdentity, to: identityBefore, method: "already" };
          }
          if (godGuard) {
            const gr = await restoreGodGuard(page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 140) }));
            godGuard = null;
            obs.godGuardRestore = { ok: gr?.ok !== false, before: gr?.before ?? null, after: gr?.after ?? null, action: gr?.action ?? null, reason: gr?.reason ?? null };
          }
          await shot(page, testInfo, "99-restored.png", "收尾：恢复身份与锁血基线后（隔离单机档）").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
          const cur = await readSoloSaleState(page).catch(() => null);
          summary.cleanup = { contextClosed: true, slot: SOLO_SLOT, locId: cur?.locId ?? null, identityRestore: obs.identityRestore, godGuardRestore: obs.godGuardRestore };
        } else {
          summary.cleanup = { contextClosed: true, slot: SOLO_SLOT, identityRestore: obs.identityRestore, godGuardRestore: obs.godGuardRestore };
        }
        await closeIsolated(context).catch(() => undefined);
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (skippedRows.length) {
      // [全 skip 零容忍] 移除 test.skip 落地：行级缺口由末尾 expect(skippedRows).toEqual([]) 硬断言判失败
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图=${shots.length} 张，异常=${badShots.length} 张；待领保留记录=${obs.diff?.preserved ?? "无"}；GM 动作=${summary.setup?.give ? 1 : 0} 条`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    // ── 硬断言（基础设施/成交产生待领/刷新续档/记录完整性；不预设刷新恢复规则，不断言 preserved=true）──
    expect(obs.s0?.remote, "S0 隔离单机档应处于本地单机模式（remote=false）").toBe(false); // A1
    expect(obs.s0?.hasServer, "S0 隔离单机档应已有州服存档（hasServer=true）").toBe(true); // A2
    expect(obs.roam?.locId ?? null, "应经产品 travel.go 进入迈阿密海滨特区（locId=roam）").toBe("roam"); // A3
    expect(obs.criminal?.ok, "应通过真实 T 或 GM 兜底戴面具成为红名劫匪（identity=criminal）").toBe(true); // A4
    expect(obs.deal?.ok, "销赃成交应结算成功（产生待领货款）").toBe(true); // A5
    expect(Number(obs.deal?.pendingBefore ?? 0), "成交后现金区待领货款应 > 0").toBeGreaterThan(0); // A6
    expect(Number(obs.deal?.before?.invItem ?? 0) - Number(obs.deal?.after?.invItem ?? 0), "成交后背包 watch 应减少（未取货款）").toBeGreaterThan(0); // A7
    expect(Number.isFinite(Number(obs.deal?.before?.cash)) && obs.deal?.after?.cash === obs.deal?.before?.cash, "成交未领取时随身现金应不变").toBe(true); // A8
    expect(obs.save?.ok, "g.save() 应成功落盘单机存档").toBe(true); // A9
    expect(obs.reload?.ok, "F5 刷新后应续档回迈阿密海滨特区（roam）").toBe(true); // A10
    expect(Number(obs.zonesAfter?.count ?? 0), "刷新后应能读到至少 1 个 city_cash 现金区投影").toBeGreaterThan(0); // A11
    expect(obs.promptAfter?.ok, "刷新后应能在现金区读到交互菜单提示原文").toBe(true); // A12
    expect(obs.promptAfter?.promptText ?? "", "刷新后现金区提示原文应包含「现金」菜单文案").toMatch(/现金/); // A13
    expect(obs.promptBefore?.promptText ?? "", "刷新前现金区提示原文应包含「现金」菜单文案").toMatch(/现金/); // A14
    expect(obs.promptAfter?.prompt?.note ?? "", "刷新后现金区菜单提示应含长按/取现说明（提示原文）").toMatch(/长按|取现/); // A15
    expect(obs.diff?.cashUnchanged, "刷新前后随身现金应未变化").toBe(true); // A16
    expect(obs.diff?.invUnchanged, "刷新前后背包物品应未变化").toBe(true); // A17
    expect(typeof obs.diff?.preserved, "刷新后待领货款是否保留应以布尔记录（不预设恢复规则，不判通过或失败）").toBe("boolean"); // A18
    expect(obs.problems, "执行基础设施问题列表应为空").toEqual([]); // A19
    expect(rows[ROW_0519]?.status ?? null, "RN-1127-0519 行状态应为 executed").toBe("executed"); // A20
    expect(skippedRows, "全部业务行应已执行（多行/单行 spec 不允许跳过行冒充通过）").toEqual([]); // A21
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A22
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A23
  });
});
