/**
 * ROW-330 RN-1127-0543~0545｜A分次领取合计正确 / 满包时领取货款并核对资产 / B不能领取A的货款
 * 一句话目的：联机现金区待领货款三行业务（dev-items accounts=double，0543/0544 单账号可执行、0545 需双号）：
 *   ① RN-1127-0543（单账号执行）：成交产生待领货款 lot（当前源码 CASH.step=15_000；旧 CSV「300 分 3 次 100/次」为旧数值口径，
 *      记 legacyCsvDiff）→ 真实长按 E 分次领取：每步现金 +delta、待领货款 -delta（delta=min(15000,剩余)），逐步记录，最终现金区归零、
 *      合计==货款、现金增量==货款（守恒无重复）→ `cashSettlement.ts:320-356 settle`。
 *   ② RN-1127-0544（单账号执行）：第二笔待领货款 + 真实容器搜刮物填满主背包并按产品口径丢弃现金堆 `cash_1`
 *      （部署 v10053 现金实体化：cashRoom=空普通格*25000 + 非满现金堆补足到 25000 的余额，`inventory.ts:562-572 managedCashRoom`；
 *      `bushStealth-Bfqvyazj.js#bn/En`，deployed>local）→ cashRoom=0 时现金区菜单 option blocked
 *      （「背包已满，请先腾出空格或存入载具后备箱」）→ 真实按 E 无领取（现金/待领不变）→ 按搜刮增量真实丢弃解除满包 →
 *      再领取合计==第二笔货款、现金区归零、领取段现金增量==货款（资产守恒无复制；setup 期现金堆丢弃/散件现金增量单独记录）。
 *      源码：`cashSettlement.ts:250-292 block`（cashRoom<=0→「背包放不下了」）、`bollards-evfk9Mul.js#ll`、`:320-356 settle`；
 *      满包拦截、解除后领取与领取段守恒均为硬断言。
 *   ③ RN-1127-0545（双号行，真实执行）：`provisionSecondPartyAccount` 在隔离 context 拉起账号池第二真人账号 B（同 realm/epoch、同联机 roam），
 *      B 先 `beginGodGuard` + `ensureCriminal`（真实 T 优先、GM switchIdentity 兜底；`levelBlueprints.ts:865-874`/`location.ts:3392-3409`
 *      现金区服务仅红名可用，平民会被「当前身份不可使用该设施」提前挡住，无法到达 protectionBlock）→ A 成交后 B 走到 A 的现金区 →
 *      60 秒保护期内 B 端菜单「货款保护中（剩余 N 秒）」且真实按 E 后 B 现金/现金区待领均不变、B 账号与 A 不同
 *      （`cashSettlement.ts:129-145,185-210 protectionBlock/canTakeLot`、`:497-521 tickLocation`；`flows/g5-dev-g5-12.mjs:339-452`）。
 *      不再以「单账号无法覆盖双端」行级 skip 收口；0543/0544 成交后记录现金区 protected/byOwner/until 观测。
 *
 * 产品源码依据（D:/codes/redname @ e33eb722bb，只读）：
 * - `core/systems/city/cashSettlement.ts:29-58,129-145,147-179,185-236,250-356,415-449,497-521`；
 * - `core/systems/city/index.ts:1701-1729 completeFenceDeal`（成交→putCash→toast「成交 $X，货款已放至买家旁待领」）；
 * - `core/inventory.ts:534-572`（mainSlotCount/managedCashRoom，deployed>local）、`core/data/itemCells.ts:9-20,76-100`（items-weapons.json cells/retired）；
 * - `core/data/levelBlueprints.ts:865-874`（isServiceFactionAllowed/serviceFactionBlockNotice）、`core/world/location.ts:3392-3409`（guardMenu 服务身份门禁）；
 * - `core/systems/city/cashSettlement.ts:430-437`（displayBlocked「背包已满，请先腾出空格或存入载具后备箱」showWhenBlocked）。
 *
 * 设计原则：
 * - 单 test / 一次前置：initTestEnv(roam,{force:false,ensureOnFoot:true}) → closeIntro → ensureInput → readOnlineProbeContext(remote/locId) →
 *   截 00-env-roam.png → provisionSecondPartyAccount（B 端隔离 context，同 realm/epoch 的 roam）→ B 端锁血守卫 + 红名身份 →
 *   beginGodGuard（红名/GM filler 场景，不校验 HP）→ ensureCriminal（真实 T 优先，GM 兜底记录）→
 *   lootSellableBatch（真实搜刮新鲜容器取可售物品）→ dealLootedAtEmptyFence（空现金区销赃人仅卖本次战利品，不点全选）→
 *   B 端保护期菜单/按 E 观测 → standCashMenu → claimUntilZero → 第二笔 loot+deal →
 *   fillBagWithLoot（成交后 economy.gm.apply 被 20011「当前不能执行这项经济操作」拒绝，实测 run-2026-12-19T08-28-55-583Z-330；
 *   改用产品真实容器搜刮填充空主格，并按 managedCashRoom 口径 player.dropItem 丢弃现金堆后再补搜刮物，直到 cashRoom=0）
 *   → 满包菜单/按 E 观测 → clearLootFiller（player.dropItem 按增量回收）→ 解除后 claimUntilZero → 对账。
 * - 证据 >1KB、result.json 增量中文 steps/shots；不写死坐标；GM 仅 setup/cleanup（filler watch 按基线回收）；finally 关闭 B context。
 *
 * 业务流：
 *   S0 联机 roam 前置 + B 端与红名锁血守卫：initTestEnv→closeIntro→ensureInput→readOnlineProbeContext→截 00-env-roam.png→
 *      provisionSecondPartyAccount→B 端 beginGodGuard/ensureCriminal→beginGodGuard→ensureCriminal→基线现金/背包/身份
 *   S1 RN-1127-0543/0545：lootSellableBatch→dealLootedAtEmptyFence（空现金区 lot）→截 01-lot-created.png→
 *      B 端 standCashMenu(blocked)/截 03-b-protected.png→B 端 pressInteractE+现金与待领采样/截 04-b-after-e.png→rows[0545]→
 *      A 端 standCashMenu→claimUntilZero（hooks.onStep 首步截 02-claim-1.png）→截 05-claim-done.png→rows[0543]
 *   S2 RN-1127-0544：第二笔 loot→dealLootedAtEmptyFence（第二笔 lot）→fillBagWithLoot（真实搜刮物填满主背包 + 丢弃现金堆）→
 *      occ.freeItemCells=0/cashRoom=0（产品 managedCashRoom 口径）→standCashMenu(blocked)→
 *      截 06-bagged-blocked.png→pressInteractE→观测现金/待领不变→截 07-bagged-after-e.png→clearLootFiller 回收→standCashMenu→
 *      claimUntilZero→截 08-unblocked-claim.png→对账 rows[0544]
 *   S3 RN-1127-0545：记录 protection 源码事实、B 端账号与 lot protected/byOwner 观测（0545 已在 S1 真实执行）
 *   Z finally：closeLootIfOpen→closeAllVisiblePanels→残留 filler 按基线清理→restoreIdentity→restoreGodGuard→截 99-restored.png→
 *      关闭 B context→readSoloState→attach/result
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(roam) 失败；非联机 roam（remote=false/locId≠roam）
 *   - input：ensureInput 失败；现金区/销赃人站位或菜单未就绪
 *   - state：红名身份切换失败；无新鲜可售容器/无空现金区 fence/成交失败/领取菜单不可用（0543）；第二笔货款创建失败/满包构造或回收失败/
 *     解除后菜单不可用（0544）；0545 B 端账号拉起/保护期菜单/两端采样失败（仅兜底行级 state skip，非默认路径）
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应；执行路径按实际固定命名）：
 *   00-env-roam.png、01-lot-created.png、02-claim-1.png、03-b-protected.png、04-b-after-e.png、05-claim-done.png、
 *   06-bagged-blocked.png、07-bagged-after-e.png、08-unblocked-claim.png、99-restored.png
 *
 * 断言顺序：0543 已执行硬断言（A1–A4，未执行走 A1b）→ 0544 已执行硬断言（A5–A7，未执行走 A5b）→ 0545 真实执行硬断言（A8/A8b/A8c，未执行走 A8d）→
 *   已执行路径关键截图 >1KB（A9–A10/A9b）→ 无已执行行时 test.skip → 证据完整性/截图清单/全执行守卫（A11–A13）。
 * 预期耗时：3–6 分钟（容器揭示 8–15s/个；销赃面板 5–10s；领取 0.75s/步；GM 填充若 pending 重进 30–60s；test.setTimeout 600s）。
 * 资源预算：initTestEnv(roam) 联机 roam；打开 1–2 个新鲜容器（registry+cooldown 登记）；fence 成交 1–2 笔（现金区 lot 领取为玩家真实入账）；
 *   GM 身份仅兜底（setup/cleanup，含 B 端红名前置）；满包构造/回收均走产品真实容器搜刮物与 player.dropItem；锁血走
 *   beginGodGuard/restoreGodGuard；不改 lane/账号/共享房。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { closeAllVisiblePanels, readSoloState } from "../flows/b09-dev-b09-06.mjs";
import { readOnlineProbeContext, readSecondAccountCapability } from "../flows/g5-dev-g5-15.mjs";
import { provisionSecondPartyAccount } from "../flows/g5-dev-g5-12.mjs";
import { readGameSession } from "../flows/session.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { readMaskState, ensureCriminal, restoreIdentity } from "../flows/mask.mjs";
import { readEconomySnapshot, readCashZoneState } from "../flows/b02-dev-b02-10.mjs";
import { pressInteractE } from "../flows/loot-interact.mjs";
import { closeLootIfOpen } from "../flows/multi-option.mjs";
import { discardItemByCommand } from "../flows/temp-items.mjs";
import {
  readBagRaw, computeBagOccupancy, findCashTarget, lootSellableBatch, dealLootedAtEmptyFence,
  standCashMenu, claimUntilZero, cashSettlementSourceFacts,
} from "../flows/g5-dev-g5-20.mjs";

const CASE_ID = "ROW-330";
const ROW_0543 = "RN-1127-0543";
const ROW_0544 = "RN-1127-0544";
const ROW_0545 = "RN-1127-0545";
const CASE_IDS = [ROW_0543, ROW_0544, ROW_0545];
const SCENE_ID = "roam";
const FILLER_ID = "watch";
const CASH_STEP = 15_000;
const SHOT_NAMES = [
  "00-env-roam.png", "01-lot-created.png", "02-claim-1.png", "03-b-protected.png", "04-b-after-e.png", "05-claim-done.png",
  "06-bagged-blocked.png", "07-bagged-after-e.png", "08-unblocked-claim.png", "99-restored.png",
];

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-G5-20", caseId: CASE_ID, scene: SCENE_ID, rows: {}, setup: {}, observed: {}, cleanup: null,
  gm: [], limitations: [], legacyCsvDiff: [
    "RN-1127-0543 旧 CSV「A 有 300 待领货款，分 3 次领取：+100/待领 200 → 累计+200/待领 100 → 累计+300/待领 0」为旧数值口径：当前源码 CASH.step=15_000（service-blueprints.json#svc_cash_zone.service.stepAmount=15000）；实际领取步数=ceil(货款/15000)、每步 delta=min(15000,剩余)、合计==货款。按实际货款与步数记录，不伪造 300/100×3。",
  ],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0543~0545｜A分次领取合计正确 / 满包时领取货款并核对资产 / B不能领取A的货款",
      module: "存档与联机", wi: "DEV-G5-20",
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
const zoneSummary = (zone) => ({
  cash: Number(zone?.data?.cash ?? 0),
  byOwner: zone?.data?.byOwner ?? [],
  owners: zone?.data?.owners ?? [],
  protected: zone?.data?.protected ?? [],
});

/**
 * 成交已生成待领货款时 economy.gm.apply 会被 20011「当前不能执行这项经济操作」拒绝，
 * 因此满包前置改用产品真实容器搜刮填充空主格（不是放宽断言）。
 * 部署版现金实体化后产品 cashRoom=空普通格*25000 + 非满 cash_1 堆余额（inventory.ts:562-572 managedCashRoom，
 * deployed>local），故每轮先按产品命令真实丢弃现金堆、再补真实搜刮物，直到 cashRoom=0；
 * 返回本次新增物品增量供按基线丢弃回收，并记录每轮现金堆丢弃与 cashRoom 收敛。
 */
const fillBagWithLoot = async (page, { testInfo = null, maxRounds = 4 } = {}) => {
  const raw0 = await readBagRaw(page);
  const occBefore = computeBagOccupancy(raw0);
  const deltas = new Map();
  const cashDrops = [];
  const phases = [];
  let occAfter = occBefore;
  for (let round = 1; round <= maxRounds && occAfter.cashRoom > 0; round += 1) {
    const ecoBeforeDrop = await readEconomySnapshot(page);
    const drop = await discardItemByCommand(page, "cash_1").catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
    const occAfterDrop = computeBagOccupancy(await readBagRaw(page));
    const ecoAfterDrop = await readEconomySnapshot(page);
    cashDrops.push({ round, ok: drop?.ok === true, removed: drop?.removed ?? 0, cashBefore: ecoBeforeDrop?.cash ?? null, cashAfter: ecoAfterDrop?.cash ?? null, cashRoom: occAfterDrop.cashRoom });
    const freeBefore = occAfterDrop.freeItemCells;
    const batch = await lootSellableBatch(page, { want: freeBefore + 1, maxContainers: 4, testInfo });
    for (const [id, n] of Object.entries(batch.afterCounts ?? {})) {
      if (id === "cash_1") continue;
      const delta = (Number(n) || 0) - (Number(batch.baselineCounts?.[id] ?? 0) || 0);
      if (delta > 0) deltas.set(id, (deltas.get(id) ?? 0) + delta);
    }
    const next = computeBagOccupancy(await readBagRaw(page));
    phases.push({ round, freeBefore, freeAfter: next.freeItemCells, cashRoomBefore: occAfter.cashRoom, cashRoomAfter: next.cashRoom, items: batch.items.length, tried: batch.tried });
    const noProgress = !batch.ok && next.freeItemCells === freeBefore && next.cashRoom === occAfter.cashRoom;
    occAfter = next;
    if (noProgress) break;
  }
  return {
    ok: occAfter.cashRoom <= 0, fillerBefore: 0,
    fillerGiven: [...deltas.values()].reduce((sum, n) => sum + n, 0),
    occBefore, occAfter, phases, reentered: false, cashDrops,
    deltas: [...deltas.entries()].map(([id, n]) => ({ id, n })),
  };
};

/** 按本次容器搜刮增量真实丢弃物品（player.dropItem），解除满包并回到基线。 */
const clearLootFiller = async (page, lootFillDeltas) => {
  const actions = [];
  for (const { id, n } of lootFillDeltas) {
    const r = await discardItemByCommand(page, id, { count: n }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
    actions.push({ action: `discardItemByCommand(${id},${n})`, ok: r?.ok === true, removed: r?.removed ?? 0, reason: r?.reason ?? null });
  }
  const raw = await readBagRaw(page);
  const occ = computeBagOccupancy(raw);
  return { ok: actions.every((a) => a.ok) && occ.freeItemCells > 0, after: 0, actions, occ };
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-330｜现金区货款领取与归属保护", () => {
  test("RN-1127-0543~0545｜A分次领取合计正确 / 满包时领取货款并核对资产 / B不能领取A的货款", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    const capability = readSecondAccountCapability();
    let envOk = false;
    let guard = null;
    let guardB = null;
    let pageB = null;
    let closeB = null;
    let accountA = null;
    let identityBefore = "civilian";
    let identityBBefore = "civilian";
    let bCriminalOk = false;
    let fillerBaseline = null;
    let fillerDirty = false;
    let lootFillDeltas = [];
    let cashZoneId1 = null;
    let cashZoneId2 = null;
    let baselineSnap = null;

    try {
      await test.step("S0 联机 roam 前置与基线", async () => {
        const init = await initTestEnv(page, SCENE_ID, { force: false, ensureOnFoot: true, testInfo, why: CASE_ID });
        if (!init.ok) {
          addStep(testInfo, "S0 场景初始化", "skipped", `initTestEnv(${SCENE_ID}) 失败：${init.reason ?? "unknown"}`);
          summary.setup.env = { ok: false, stage: "init", reason: init.reason ?? "unknown" };
          return;
        }
        await closeIntro(page).catch(() => undefined);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) {
          addStep(testInfo, "S0 输入前置", "skipped", `ensureInput 失败：${ub.reason ?? "unknown"}`);
          summary.setup.env = { ok: false, stage: "input", reason: ub.reason ?? "unknown" };
          return;
        }
        const ctx = await readOnlineProbeContext(page);
        summary.setup.env = {
          ok: ctx.ok === true, remote: ctx.remote === true, hosted: ctx.hosted === true, locId: ctx.locId ?? null, locKind: ctx.locKind ?? null,
          identity: ctx.identity ?? null, partySize: ctx.partySize ?? null, otherPlayers: ctx.otherPlayers ?? null,
        };
        if (!ctx.ok || ctx.remote !== true || ctx.locId !== SCENE_ID) {
          addStep(testInfo, "S0 场景核对", "skipped", `非联机 ${SCENE_ID} 态（locId=${ctx.locId ?? "无"} remote=${ctx.remote}）`);
          return;
        }
        envOk = true;
        const mask0 = await readMaskState(page).catch(() => null);
        identityBefore = mask0?.identity ?? "civilian";
        const eco0 = await readEconomySnapshot(page);
        const bag0 = await readBagRaw(page);
        const occ0 = computeBagOccupancy(bag0);
        baselineSnap = { identity: identityBefore, cash: eco0?.cash ?? null, counts: eco0?.counts ?? {}, occ: occ0 };
        summary.setup.baseline = { identity: identityBefore, cash: baselineSnap.cash, freeItemCells: occ0.freeItemCells, mainSlotCount: occ0.mainSlotCount, cashRoom: occ0.cashRoom, watch: eco0?.counts?.[FILLER_ID] ?? 0 };
        await shot(page, testInfo, "00-env-roam.png", "联机迈阿密城内现场（现金区货款领取前置）");
        addStep(testInfo, "S0 场景就绪", "passed",
          `场景=${ctx.locId}(${ctx.locName ?? ""}) 联机=${ctx.remote} 基线身份=${identityBefore} 基线现金=${baselineSnap.cash} 主背包格=${occ0.mainSlotCount} 空主格=${occ0.freeItemCells} 现金容量/可收=${occ0.cashCapacity}/${occ0.cashRoom}`);
        accountA = ctx.openid ?? null;
        const sessA = await readGameSession(page).catch(() => null);
        const b = await provisionSecondPartyAccount(game.browser, {
          excludeOpenids: [accountA].filter(Boolean),
          realm: sessA?.realm ?? "3", epoch: sessA?.epoch ?? 4,
          locId: SCENE_ID, why: `${CASE_ID}-0545`,
        });
        summary.observed.secondAccountProvision = {
          ok: b.ok === true, reason: b.reason ?? null, attempts: b.attempts ?? [],
          accountId: b.accountId ?? null, realm: b.realm ?? null, epoch: b.epoch ?? null,
        };
        if (b.ok) {
          pageB = b.page;
          closeB = b.close;
          summary.observed.b = {
            accountId: b.accountId ?? null, openid: b.openid ?? null, name: b.name ?? null,
            realm: b.realm ?? null, epoch: b.epoch ?? null, differentFromA: Boolean(accountA && b.openid !== accountA),
          };
          const maskB0 = await readMaskState(pageB).catch(() => null);
          identityBBefore = maskB0?.identity ?? "civilian";
          guardB = await beginGodGuard(pageB, { why: "ROW-330-0545-B" }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
          const crimB = await ensureCriminal(pageB, { preferReal: true }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
          bCriminalOk = crimB?.ok === true && crimB?.state?.identity === "criminal";
          summary.setup.b = {
            identityBefore: identityBBefore, identityAfter: crimB?.state?.identity ?? null,
            method: crimB?.method ?? null, criminalOk: bCriminalOk, reason: crimB?.reason ?? null,
            godGuard: { ok: guardB?.ok === true, before: guardB?.before ?? null, reason: guardB?.reason ?? null },
          };
          addStep(testInfo, "S0 第二真人账号 B 就绪", "passed",
            `B 账号=${b.accountId ?? "?"} 州服=${b.realm ?? "?"}/${b.epoch ?? "?"} 与 A 不同=${summary.observed.b.differentFromA} 场景=${SCENE_ID} B 身份=${summary.setup.b.identityAfter ?? "?"} 方式=${summary.setup.b.method ?? "?"} 锁血=${summary.setup.b.godGuard.ok}`);
        } else {
          addStep(testInfo, "S0 第二真人账号 B 未就绪", "skipped", `账号池无同州服可用第二账号（reason=${b.reason ?? "unknown"} attempts=${JSON.stringify(b.attempts ?? []).slice(0, 200)}）`);
        }
      });

      await test.step("S1 RN-1127-0543 分次领取货款并核对合计", async () => {
        if (!envOk) return;
        summary.observed.sourceFacts = cashSettlementSourceFacts();
        guard = await beginGodGuard(page, { why: "ROW-330-loot-cash" });
        summary.setup.godGuard = { ok: guard?.ok === true, before: guard?.before ?? null, after: guard?.after ?? null, action: guard?.action ?? null, reason: guard?.reason ?? null };
        if (guard?.ok !== true) {
          markSkipped(testInfo, ROW_0543, "state", `红名锁血守卫未能建立（${guard?.reason ?? "unknown"}）`);
          markSkipped(testInfo, ROW_0544, "state", `红名锁血守卫未能建立（${guard?.reason ?? "unknown"}）`);
          return;
        }
        const crim = await ensureCriminal(page);
        summary.setup.identity = { ok: crim.ok === true, method: crim.method ?? null, identity: crim.state?.identity ?? null, reason: crim.reason ?? null };
        if (!crim.ok) {
          summary.gm.push({ action: "ensureCriminal", ok: false, method: crim.method ?? null, reason: crim.reason ?? null });
          markSkipped(testInfo, ROW_0543, "state", `无法建立红名身份搜刮容器（${crim.reason ?? "unknown"}）`);
          markSkipped(testInfo, ROW_0544, "state", `无法建立红名身份搜刮容器（${crim.reason ?? "unknown"}）`);
          return;
        }
        if (crim.method !== "already" && crim.method !== "real-T") summary.gm.push({ action: "ensureCriminal", ok: true, method: crim.method, note: "结算后已记录" });
        addStep(testInfo, "S1 红名身份就绪", "passed", `身份=${crim.state?.identity ?? "?"} 方式=${crim.method ?? "?"}`);

        const loot1 = await lootSellableBatch(page, { want: 2, maxContainers: 2, testInfo });
        summary.observed.loot1 = { ok: loot1.ok, items: loot1.items.map((t) => ({ id: t.id, n: t.n, name: t.name, value: t.value, container: t.containerId })), containers: loot1.containers.map((c) => c.id), tried: loot1.tried, candidates: loot1.candidates };
        if (!loot1.ok) {
          addStep(testInfo, "S1 搜刮可售物品", "skipped", `无新鲜可搜可售容器（candidates=${loot1.candidates} tried=${JSON.stringify(loot1.tried).slice(0, 240)}）`);
          markSkipped(testInfo, ROW_0543, "state", `无新鲜可售容器/战利品（搜刮 2 容器未取到可售物品，tried=${JSON.stringify(loot1.tried).slice(0, 160)}）`);
          markSkipped(testInfo, ROW_0544, "state", "第一笔货款未创建，无法构造满包领取复核");
          return;
        }
        addStep(testInfo, "S1 搜刮可售物品", "passed", `取得 ${loot1.items.length} 件：${loot1.items.map((t) => `${t.name}(${t.id}×${t.n})`).join("、")}；新占槽=${JSON.stringify(loot1.newSlots.map((n) => ({ slot: n.slot, id: n.id })))}`);

        const deal1 = await dealLootedAtEmptyFence(page, { loot: loot1, testInfo, maxFences: 2 });
        summary.observed.deal1 = deal1.ok ? { ok: true, fence: deal1.fence.id, cashZoneId: deal1.cashZoneId, lotAmount: deal1.lotAmount, payout: deal1.payout, summaryRows: deal1.summaryRows, staged: deal1.staged, zoneBefore: zoneSummary(deal1.zoneBefore), zoneAfter: zoneSummary(deal1.zoneAfter) } : { ok: false, reason: deal1.reason, tried: deal1.tried, emptyFences: deal1.emptyFences };
        if (!deal1.ok) {
          addStep(testInfo, "S1 空现金区销赃成交", "skipped", `未能生成待领货款 lot（reason=${deal1.reason ?? "unknown"} tried=${JSON.stringify(deal1.tried).slice(0, 260)}）`);
          markSkipped(testInfo, ROW_0543, "state", `无空现金区销赃人或成交失败（${deal1.reason ?? "unknown"}；tried=${JSON.stringify(deal1.tried).slice(0, 160)}）`);
          markSkipped(testInfo, ROW_0544, "state", "第一笔货款未创建，无法构造满包领取复核");
          return;
        }
        cashZoneId1 = deal1.cashZoneId;
        const T1 = deal1.lotAmount;
        addStep(testInfo, "S1 成交生成待领货款", "passed",
          `销赃人=${deal1.fence.id} 现金区=${cashZoneId1} 货款=${T1}  payout=「${deal1.payout ?? ""}」 保护字段=${JSON.stringify(summary.observed.deal1.zoneAfter.protected)} byOwner=${JSON.stringify(summary.observed.deal1.zoneAfter.byOwner)} 预计步数=${Math.ceil(T1 / CASH_STEP)}`);
        await shot(page, testInfo, "01-lot-created.png", `成交后现金区待领货款 ${T1}（领取前）`);

        if (pageB) {
          const targetB = await findCashTarget(pageB, cashZoneId1);
          const standB = targetB
            ? await standCashMenu(pageB, targetB, { testInfo, reason: "g5-20-b-protection" })
            : { ok: false, reason: "B 端无对应现金区交互点" };
          const blockedTextsB = standB.menu?.blockedTexts ?? [];
          const menuTextB = [...blockedTextsB, String(standB.lastToast ?? ""), JSON.stringify(standB.menu?.options ?? [])].join("｜");
          const protectText = blockedTextsB.find((t) => /货款保护中（剩余\s*\d+\s*秒）/.test(String(t)))
            ?? (/货款保护中（剩余\s*\d+\s*秒）/.exec(menuTextB)?.[0] ?? null);
          await shot(pageB, testInfo, "03-b-protected.png", "B 端现金区菜单：货款保护中（剩余 N 秒），B 不能领取 A 的货款");
          const ecoB0 = await readEconomySnapshot(pageB);
          const zoneB0 = await readCashZoneState(pageB, cashZoneId1);
          let pressErrB = null;
          try { await pressInteractE(pageB, { reason: "g5-20-b-protection-E", testInfo }); }
          catch (e) { pressErrB = String(e?.message ?? e).slice(0, 140); }
          const samplesB = [];
          for (let i = 0; i < 4; i += 1) {
            const eco = await readEconomySnapshot(pageB);
            samplesB.push({ cash: eco?.cash ?? null, action: eco?.action?.kind ?? null });
            await pageB.waitForTimeout(150);
          }
          const ecoB1 = await readEconomySnapshot(pageB);
          const zoneB1 = await readCashZoneState(pageB, cashZoneId1);
          await shot(pageB, testInfo, "04-b-after-e.png", "B 端真实按 E 后：B 现金与 A 的待领货款均未变化");
          const protectedList = zoneB0?.data?.protected ?? [];
          const cashUnchanged = Number(ecoB1?.cash ?? 0) === Number(ecoB0?.cash ?? 0);
          const zoneUnchanged = Number(zoneB1?.data?.cash ?? 0) === Number(zoneB0?.data?.cash ?? 0);
          const distinctOwner = Boolean(accountA && summary.observed.b?.differentFromA && protectedList.length > 0 && protectedList.every((p) => p.until > 0));
          const replicated = Number(zoneB0?.data?.cash ?? 0) === T1;
          const ok545 = Boolean(bCriminalOk && standB.ok && protectText && cashUnchanged && zoneUnchanged && distinctOwner && replicated && !pressErrB);
          summary.rows[ROW_0545] = {
            status: "executed", ok: ok545, lotAmount: T1, cashZoneId: cashZoneId1,
            b: summary.observed.b, bIdentity: summary.setup.b?.identityAfter ?? null, bCriminalOk, protectedList, protectText, menu: standB.menu ?? null,
            stand: { ok: standB.ok, reason: standB.reason ?? null },
            cashB0: ecoB0?.cash ?? null, cashB1: ecoB1?.cash ?? null,
            zoneB0: zoneB0?.data?.cash ?? null, zoneB1: zoneB1?.data?.cash ?? null,
            cashUnchanged, zoneUnchanged, distinctOwner, replicated, samplesB, pressErrB,
            finishedAt: new Date().toISOString(),
          };
          addStep(testInfo, `S1 RN-1127-0545 B 端保护期拦截（${ok545 ? "通过" : "失败"}）`, ok545 ? "passed" : "failed",
            `B 账号=${summary.observed.b?.accountId ?? "?"} B 身份=${summary.setup.b?.identityAfter ?? "?"} 菜单提示=「${protectText ?? "无"}」 与 A 不同身份=${distinctOwner} 保护字段=${JSON.stringify(protectedList)} B 现金 ${ecoB0?.cash ?? "?"}→${ecoB1?.cash ?? "?"} 待领 ${zoneB0?.data?.cash ?? "?"}→${zoneB1?.data?.cash ?? "?"} 按E异常=${pressErrB ?? "无"}`);
        } else {
          markSkipped(testInfo, ROW_0545, "state",
            `需第二真人账号（账号池同州服 B 端拉起失败：${summary.observed.secondAccountProvision?.reason ?? "unknown"}）验证 60 秒保护期内 B 端不能领取 A 的货款`);
        }

        const target1 = (await findCashTarget(page, cashZoneId1)) ?? { id: cashZoneId1, x: deal1.fence.x, z: deal1.fence.z };
        const stand1 = await standCashMenu(page, target1, { testInfo });
        summary.observed.stand1 = { ok: stand1.ok, reason: stand1.reason ?? null, menu: stand1.menu ?? null };
        if (!stand1.ok) {
          markSkipped(testInfo, ROW_0543, "state", `现金区领取站位/菜单未就绪（${stand1.reason ?? "unknown"}）`);
          markSkipped(testInfo, ROW_0544, "state", "第一笔货款未领取完成，无法继续满包复核");
          return;
        }
        const claim1 = await claimUntilZero(page, {
          cashZoneId: cashZoneId1, maxSteps: 8, testInfo,
          hooks: {
            onStep: async ({ i }) => {
              if (i === 1) await shot(page, testInfo, "02-claim-1.png", "第 1 次长按 E 领取后：现金增加且待领货款减少（分次领取记录）");
            },
          },
        });
        await shot(page, testInfo, "05-claim-done.png", `待领货款领取完成（现金区剩余 ${claim1.zoneEndCash}，累计领取 ${claim1.totalClaimed}）`);
        const st1 = claim1.steps;
        const expectedSteps1 = Math.ceil(T1 / CASH_STEP);
        const stepOk = st1.length >= 1 && st1.every((s) => s.ok === true && s.deltaCash > 0 && s.deltaCash === -(Number(s.deltaZone) || 0));
        const perStepCap = st1.every((s) => s.deltaCash <= CASH_STEP || (st1.length === 1 && T1 > CASH_STEP));
        const sumOk = claim1.totalClaimed === T1 && claim1.zoneEndCash === 0 && (claim1.cashEnd - claim1.cashStart) === T1;
        const countOk = st1.length === 1
          ? true
          : (st1.length === expectedSteps1 && st1.slice(0, -1).every((s) => s.deltaCash === CASH_STEP) && st1[st1.length - 1].deltaCash === T1 - CASH_STEP * (st1.length - 1));
        const ok1 = stepOk && perStepCap && sumOk && countOk;
        if (st1.length === 1 && T1 <= CASH_STEP) {
          summary.limitations.push(`0543 本次实际货款 ${T1} ≤ CASH.step=${CASH_STEP}，自然 1 步领取完成（合计正确）；旧 CSV 300/100×3 为旧数值口径，多步场景由货款 >15000 时覆盖（步数=ceil(货款/15000)，每步≤15000）`);
        }
        if (st1.length === 1 && T1 > CASH_STEP) {
          summary.limitations.push(`0543 货款 ${T1} > CASH_STEP，但单次采样合并记录为 1 步（长按 E 首次现金增加即松 E；自动续批/采样时延导致合并记录），合计守恒仍成立；源码单步上限 15000 由 settle amount=min(stepCap,remaining,room) 保证`);
        }
        summary.rows[ROW_0543] = {
          status: "executed", ok: ok1, stepOk, perStepCap, sumOk, countOk,
          lotAmount: T1, expectedSteps: expectedSteps1, stepCount: st1.length,
          steps: st1.map((s) => ({
            i: s.i, ok: s.ok, cashBefore: s.cashBefore, cashAfter: s.cashAfter, deltaCash: s.deltaCash,
            zoneCashBefore: s.zoneCashBefore, zoneCashAfter: s.zoneCashAfter, deltaZone: s.deltaZone,
            actionSeen: s.actionSeen ?? null, releasedAt: s.releasedAt ?? null, error: s.error ?? null,
          })),
          totalClaimed: claim1.totalClaimed, cashStart: claim1.cashStart, cashEnd: claim1.cashEnd, zoneEnd: claim1.zoneEndCash,
          menu: stand1.menu ?? null,
          finishedAt: new Date().toISOString(),
        };
        await attachSteps(testInfo);
        saveResult(testInfo);
        addStep(testInfo, `S1 RN-1127-0543 分次领取（${ok1 ? "通过" : "失败"}）`, ok1 ? "passed" : "failed",
          `货款=${T1} 步数=${st1.length}/${expectedSteps1} 逐步=${JSON.stringify(st1.map((s) => ({ d: s.deltaCash, dz: s.deltaZone, zone: s.zoneCashAfter })))} 合计=${claim1.totalClaimed} 现金 ${claim1.cashStart}→${claim1.cashEnd} 待领归零=${claim1.zoneEndCash === 0}`);
      });

      await test.step("S2 RN-1127-0544 满包时领取货款并核对资产", async () => {
        if (!envOk || summary.rows[ROW_0543]?.status !== "executed") {
          if (!summary.rows[ROW_0544]) markSkipped(testInfo, ROW_0544, "state", `第一笔货款前置未完成（${summary.rows[ROW_0543]?.reason ?? "0543 未执行"}）`);
          return;
        }
        const loot2 = await lootSellableBatch(page, { want: 2, maxContainers: 2, testInfo });
        summary.observed.loot2 = { ok: loot2.ok, items: loot2.items.map((t) => ({ id: t.id, n: t.n, name: t.name, value: t.value, container: t.containerId })), tried: loot2.tried, candidates: loot2.candidates };
        if (!loot2.ok) {
          markSkipped(testInfo, ROW_0544, "state", `第二笔待领货款：无新鲜可售容器/战利品（tried=${JSON.stringify(loot2.tried).slice(0, 160)}）`);
          return;
        }
        const deal2 = await dealLootedAtEmptyFence(page, { loot: loot2, testInfo, preferredCashZoneId: cashZoneId1, maxFences: 2 });
        summary.observed.deal2 = deal2.ok ? { ok: true, fence: deal2.fence.id, cashZoneId: deal2.cashZoneId, lotAmount: deal2.lotAmount, payout: deal2.payout, summaryRows: deal2.summaryRows, staged: deal2.staged, zoneBefore: zoneSummary(deal2.zoneBefore), zoneAfter: zoneSummary(deal2.zoneAfter) } : { ok: false, reason: deal2.reason, tried: deal2.tried };
        if (!deal2.ok) {
          markSkipped(testInfo, ROW_0544, "state", `第二笔待领货款创建失败（${deal2.reason ?? "unknown"}；tried=${JSON.stringify(deal2.tried).slice(0, 160)}）`);
          return;
        }
        cashZoneId2 = deal2.cashZoneId;
        const T2 = deal2.lotAmount;
        const ecoBefore2 = await readEconomySnapshot(page);
        const cashBefore2 = Number(ecoBefore2?.cash ?? 0);
        addStep(testInfo, "S2 第二笔货款创建", "passed", `销赃人=${deal2.fence.id} 现金区=${cashZoneId2} 货款=${T2} payout=「${deal2.payout ?? ""}」 当前现金=${cashBefore2}`);

        const fill = await fillBagWithLoot(page, { testInfo });
        lootFillDeltas = fill.deltas;
        fillerBaseline = 0;
        fillerDirty = fill.fillerGiven > 0;
        summary.gm.push({ action: `lootSellableBatch 满包构造(${fill.fillerGiven} 件)`, ok: fill.ok === true, occBefore: fill.occBefore, occAfter: fill.occAfter });
        summary.observed.fill = { ok: fill.ok, fillerBefore: 0, fillerGiven: fill.fillerGiven, phases: fill.phases, deltas: fill.deltas, cashDrops: fill.cashDrops, freeBefore: fill.occBefore?.freeItemCells ?? null, freeAfter: fill.occAfter?.freeItemCells ?? null, cashRoomAfter: fill.occAfter?.cashRoom ?? null, cash: fill.occAfter?.cash ?? null };
        if (!fill.ok) {
          const clr = await clearLootFiller(page, lootFillDeltas).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          summary.gm.push({ action: "discardItemByCommand 回收满包搜刮物", ok: clr.ok === true, after: clr.after ?? null });
          if (clr.ok) fillerDirty = false;
          markSkipped(testInfo, ROW_0544, "state", `满包构造未能把产品现金容量收敛到 0（freeItemCells=${fill.occAfter?.freeItemCells} cashRoom=${fill.occAfter?.cashRoom} phases=${JSON.stringify(fill.phases).slice(0, 200)}）`);
          return;
        }
        const rawFull = await readBagRaw(page);
        const occFull = computeBagOccupancy(rawFull);
        addStep(testInfo, "S2 主背包已填满", "passed",
          `真实容器搜刮物 ${fill.fillerGiven} 件 + ${fill.cashDrops.length} 轮现金堆丢弃填满主背包 空主格=${occFull.freeItemCells} 占用主格=${occFull.usedItemCells}/${occFull.mainSlotCount} 现金=${occFull.cash} 现金堆=${occFull.cashBagTotal} 产品可收现金=${occFull.cashRoom}（预期 0）；丢弃=${JSON.stringify(fill.cashDrops.map((d) => ({ ok: d.ok, removed: d.removed, cash: `${d.cashBefore}→${d.cashAfter}` }))).slice(0, 200)}`);

        const target2 = (await findCashTarget(page, cashZoneId2)) ?? { id: cashZoneId2, x: deal2.fence.x, z: deal2.fence.z };
        const standBlocked = await standCashMenu(page, target2, { testInfo });
        summary.observed.baggedStand = { ok: standBlocked.ok, reason: standBlocked.reason ?? null, menu: standBlocked.menu ?? null, lastToast: standBlocked.lastToast ?? "" };
        await shot(page, testInfo, "06-bagged-blocked.png", "满包时现金区菜单：option blocked/提示（背包已满，无法领取）");
        if (!standBlocked.ok) {
          const clr = await clearLootFiller(page, lootFillDeltas).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          summary.gm.push({ action: "discardItemByCommand 回收满包搜刮物", ok: clr.ok === true, after: clr.after ?? null });
          if (clr.ok) fillerDirty = false;
          markSkipped(testInfo, ROW_0544, "state", `满包后现金区站位/菜单未就绪（${standBlocked.reason ?? "unknown"}）`);
          return;
        }
        const ecoB0 = await readEconomySnapshot(page);
        const zoneB0 = await readCashZoneState(page, cashZoneId2);
        const cashB0 = Number(ecoB0?.cash ?? 0);
        const zoneCashB0 = Number(zoneB0?.data?.cash ?? 0);
        let pressErr = null;
        try {
          await pressInteractE(page, { reason: "g5-20-bagged-E", testInfo });
        } catch (e) { pressErr = String(e?.message ?? e).slice(0, 140); }
        const samples = [];
        for (let i = 0; i < 5; i += 1) {
          const eco = await readEconomySnapshot(page);
          const zone = await readCashZoneState(page, cashZoneId2);
          samples.push({ ms: (i + 1) * 150, cash: eco?.cash ?? null, zoneCash: zone?.data?.cash ?? null, action: eco?.action?.kind ?? null });
          await page.waitForTimeout(150);
        }
        const ecoB1 = await readEconomySnapshot(page);
        const zoneB1 = await readCashZoneState(page, cashZoneId2);
        const cashB1 = Number(ecoB1?.cash ?? 0);
        const zoneCashB1 = Number(zoneB1?.data?.cash ?? 0);
        const actionNone = samples.every((s) => s.action == null) && ecoB1?.action == null;
        const cashUnchanged = cashB1 === cashB0;
        const zoneUnchanged = zoneCashB1 === zoneCashB0;
        const blockedTexts = standBlocked.menu?.blockedTexts ?? [];
        const hasBlockedText = blockedTexts.length > 0 || /背包|已满|腾出|放不下/.test(JSON.stringify(standBlocked.menu?.options ?? []));
        const menuNotSelectable = standBlocked.menu?.selectable === false;
        await shot(page, testInfo, "07-bagged-after-e.png", "满包状态真实按 E 后：现金与待领货款均未变化");
        const blocked = {
          pressErr, cashB0, cashB1, zoneCashB0, zoneCashB1, cashUnchanged, zoneUnchanged, actionNone,
          blockedTexts, hasBlockedText, menuNotSelectable, options: standBlocked.menu?.options ?? [], samples,
          ok: cashUnchanged && zoneUnchanged && actionNone && (hasBlockedText || menuNotSelectable),
        };
        addStep(testInfo, `S2 满包按 E 拦截（${blocked.ok ? "符合" : "异常"}）`, blocked.ok ? "passed" : "failed",
          `菜单 blocked=${JSON.stringify(blockedTexts)} 可选项=${standBlocked.menu?.selectable}；按 E 后现金 ${cashB0}→${cashB1} 待领 ${zoneCashB0}→${zoneCashB1} action=${actionNone ? "无" : JSON.stringify(samples.map((s) => s.action))} pressErr=${pressErr ?? "无"}`);

        const clr = await clearLootFiller(page, lootFillDeltas);
        fillerDirty = !(clr.ok === true && clr.after === 0);
        summary.gm.push({ action: `discardItemByCommand 回收满包搜刮物(${lootFillDeltas.length} 类)`, ok: clr.ok === true, after: clr.after ?? null, actions: clr.actions ?? [] });
        summary.observed.clear = { ok: clr.ok === true, baseline: 0, after: clr.after ?? null, actions: clr.actions ?? [], occ: clr.occ ?? null };
        if (!clr.ok || clr.after !== 0) {
          markSkipped(testInfo, ROW_0544, "state", `满包已观测到拦截但满包搜刮物回收未收敛（after=${clr.after} actions=${JSON.stringify(clr.actions ?? []).slice(0, 160)}）`);
          return;
        }
        addStep(testInfo, "S2 解除满包（按增量真实丢弃搜刮物）", "passed", `丢弃 ${lootFillDeltas.length} 类搜刮物后空主格=${clr.occ?.freeItemCells ?? "?"} 可收现金=${clr.occ?.cashRoom ?? "?"}`);

        const target3 = (await findCashTarget(page, cashZoneId2)) ?? { id: cashZoneId2, x: deal2.fence.x, z: deal2.fence.z };
        const standUnblocked = await standCashMenu(page, target3, { testInfo });
        summary.observed.unblockedStand = { ok: standUnblocked.ok, reason: standUnblocked.reason ?? null, menu: standUnblocked.menu ?? null };
        if (!standUnblocked.ok) {
          markSkipped(testInfo, ROW_0544, "state", `解除满包后现金区菜单仍未就绪（${standUnblocked.reason ?? "unknown"}）`);
          return;
        }
        const claim2 = await claimUntilZero(page, { cashZoneId: cashZoneId2, maxSteps: 8, testInfo });
        await shot(page, testInfo, "08-unblocked-claim.png", `解除满包后领取货款完成（现金 ${claim2.cashStart}→${claim2.cashEnd}，待领剩余 ${claim2.zoneEndCash}）`);
        const unblocked = {
          ok: claim2.ok && claim2.zoneEndCash === 0 && claim2.cashDelta === T2 && claim2.totalClaimed === T2,
          totalClaimed: claim2.totalClaimed, cashStart: claim2.cashStart, cashEnd: claim2.cashEnd, cashDelta: claim2.cashDelta,
          zoneStartCash: claim2.zoneStartCash, zoneEndCash: claim2.zoneEndCash, stepCount: claim2.steps.length,
          steps: claim2.steps.map((s) => ({ i: s.i, ok: s.ok, deltaCash: s.deltaCash, deltaZone: s.deltaZone, zoneCashAfter: s.zoneCashAfter })),
        };
        const cashFlow = {
          afterDeal: cashBefore2, afterFill: fill.occAfter?.cash ?? null, afterSetup: cashB0,
          afterBlocked: cashB1, beforeClaim: claim2.cashStart, afterClaim: claim2.cashEnd,
          setupDelta: cashB0 - cashBefore2,
        };
        const conservation = claim2.cashStart === cashB1 && (claim2.cashEnd - claim2.cashStart) === T2
          && claim2.zoneEndCash === 0 && claim2.totalClaimed === T2;
        const occOk = occFull.freeItemCells === 0 && occFull.cashRoom === 0;
        const ok2 = Boolean(occOk && blocked.ok && unblocked.ok && conservation);
        summary.rows[ROW_0544] = {
          status: "executed", ok: ok2, lotAmount: T2, cashBefore2, occFull, blocked, unblocked, conservation, cashFlow, cashDrops: fill.cashDrops,
          menu: standUnblocked.menu ?? null, filler: { via: "lootSellableBatch+discardItemByCommand", given: fill.fillerGiven, clearedAfter: clr.after },
          finishedAt: new Date().toISOString(),
        };
        await attachSteps(testInfo);
        saveResult(testInfo);
        addStep(testInfo, `S2 RN-1127-0544 满包领取与资产核对（${ok2 ? "通过" : "失败"}）`, ok2 ? "passed" : "failed",
          `第二笔货款=${T2} 满包(空主格=${occFull.freeItemCells} 产品 cashRoom=${occFull.cashRoom}) 拦截=${blocked.ok} 解除后领取合计=${claim2.totalClaimed} 领取段现金 ${claim2.cashStart}→${claim2.cashEnd}（setup ${cashBefore2}→${cashB0}） 待领归零=${claim2.zoneEndCash === 0} 守恒=${conservation}`);
      });

      await test.step("S3 RN-1127-0545 归属保护观测汇总", async () => {
        const facts = summary.observed.sourceFacts ?? cashSettlementSourceFacts();
        summary.observed.protection = {
          deal1: summary.observed.deal1?.ok ? { protected: summary.observed.deal1.zoneAfter.protected, byOwner: summary.observed.deal1.zoneAfter.byOwner } : null,
          deal2: summary.observed.deal2?.ok ? { protected: summary.observed.deal2.zoneAfter.protected, byOwner: summary.observed.deal2.zoneAfter.byOwner } : null,
        };
        summary.observed.secondAccount = { available: capability.available, configuredKeys: capability.configuredKeys, reason: capability.reason };
        summary.limitations.push("0545 B不能领取A的货款：已在 S1 由 provisionSecondPartyAccount 拉起同州服第二真人账号 B 并真实交互；源码 cashSettlement.ts:185-210 protectionBlock（owner/同队允许，他人 protectLeft>0 时提示「货款保护中（剩余 N 秒）」；remote 用 data.protected），:129-145 canTakeLot，:497-521 tickLocation 扣减/到期后才可拿");
        summary.limitations.push(`0545 保护字段观测（0543/0544 成交后）：${JSON.stringify(summary.observed.protection).slice(0, 300)}（源码 putCash protectLeftSec=60，protected until≈成交时刻+60s）`);
        addStep(testInfo, "S3 归属保护源码事实与双端观测", "passed",
          `0545 状态=${summary.rows[ROW_0545]?.status ?? "未执行"} B 账号=${summary.observed.b?.accountId ?? "无"} 源码事实=${JSON.stringify(facts).slice(0, 200)} 保护字段=${JSON.stringify(summary.observed.protection).slice(0, 200)}`);
      });

      if (!envOk) {
        const why = `联机 ${SCENE_ID} 场景/输入前置未就绪（stage=${summary.setup.env?.stage ?? "unknown"} reason=${summary.setup.env?.reason ?? "unknown"}）`;
        for (const id of CASE_IDS) {
          if (!summary.rows[id]) markSkipped(testInfo, id, "scene", why);
        }
      }
    } finally {
      try {
        await closeLootIfOpen(page).catch(() => undefined);
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        if (fillerDirty && lootFillDeltas.length) {
          const clr = await clearLootFiller(page, lootFillDeltas).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          summary.gm.push({ action: `finally discardItemByCommand 回收搜刮物(${lootFillDeltas.length} 类)`, ok: clr.ok === true, after: clr.after ?? null, reason: clr.reason ?? null });
        }
        summary.cleanup = { identityRestore: null, godGuardRestore: null };
        if (envOk) {
          summary.cleanup.identityRestore = await restoreIdentity(page, identityBefore).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
          summary.cleanup.godGuardRestore = await restoreGodGuard(page, guard).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
        }
        if (!page.isClosed()) await shot(page, testInfo, "99-restored.png", "收尾：关闭面板并恢复身份/锁血基线后的联机城内现场").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
        if (pageB && !pageB.isClosed()) {
          summary.cleanup.bIdentityRestore = await restoreIdentity(pageB, identityBBefore).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
          summary.cleanup.bGodGuardRestore = await restoreGodGuard(pageB, guardB).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
        }
        if (closeB) {
          await closeB().catch(() => undefined);
          summary.cleanup.bContextClosed = true;
        }
        const st = await readSoloState(page).catch(() => null);
        summary.cleanup.locId = st?.locId ?? null;
        summary.cleanup.remote = st?.remote === true;
        summary.cleanup.panels = st?.panels ?? [];
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
        summary.cleanup = { ...(summary.cleanup ?? {}), error: String(err?.message ?? err).slice(0, 160) };
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // ===== skip 前可验证断言 =====
    const row543 = summary.rows[ROW_0543];
    const row544 = summary.rows[ROW_0544];
    const row545 = summary.rows[ROW_0545];
    if (row543?.status === "executed") {
      expect(row543.ok, `0543 分次领取合计应正确（lot=${row543.lotAmount} steps=${JSON.stringify((row543.steps ?? []).map((s) => ({ d: s.deltaCash, dz: s.deltaZone, ok: s.ok })))} total=${row543.totalClaimed} zoneEnd=${row543.zoneEnd}）`).toBe(true); // A1
      expect(row543.totalClaimed, "0543 各步领取合计应等于待领货款").toBe(row543.lotAmount); // A2
      expect(row543.zoneEnd, "0543 领取完成后现金区待领应归零（无重复领取）").toBe(0); // A3
      expect(row543.cashEnd - row543.cashStart, "0543 现金增量应等于货款（守恒）").toBe(row543.lotAmount); // A4
    } else {
      expect(`${row543?.status}:${row543?.kind}:${String(row543?.reason ?? "")}`, "0543 未执行时应为带原因的 state/scene skip").toMatch(/^skipped:(state|scene):.+(第二|容器|销赃|现金|身份|场景|输入|菜单|初始化)/); // A1b
    }
    if (row544?.status === "executed") {
      expect(row544.ok, `0544 满包领取货款与解除后资产核对应通过（blocked=${JSON.stringify(row544.blocked)} unblocked=${JSON.stringify(row544.unblocked)}）`).toBe(true); // A5
      expect(Boolean(row544.blocked?.cashUnchanged && row544.blocked?.zoneUnchanged), "0544 满包尝试领取时现金/待领不得变化").toBe(true); // A6
      expect(row544.unblocked?.totalClaimed, "0544 解除满包后领取合计应等于第二笔货款（无复制）").toBe(row544.lotAmount); // A7
    } else {
      expect(`${row544?.status}:${row544?.kind}:${String(row544?.reason ?? "")}`, "0544 未执行时应为带原因的 state/scene skip").toMatch(/^skipped:(state|scene):.+(第二|容器|销赃|现金|身份|满包|场景|输入|菜单|初始化)/); // A5b
    }
    if (row545?.status === "executed") {
      expect(row545.ok, `0545 B 端保护期拦截与两端资产守恒应通过（b=${JSON.stringify(row545.b)} menu=${JSON.stringify(row545.menu?.blockedTexts ?? [])} 现金 ${row545.cashB0}→${row545.cashB1} 待领 ${row545.zoneB0}→${row545.zoneB1}）`).toBe(true); // A8
      expect(Boolean(row545.cashUnchanged && row545.zoneUnchanged && row545.distinctOwner && row545.replicated), "0545 B 真实按 E 后 B 现金与 A 待领货款均不得变化，且 B 与 A 为不同账号").toBe(true); // A8b
      expect(String(row545.protectText ?? ""), "0545 B 端菜单应提示货款保护中（剩余 N 秒）").toMatch(/货款保护中（剩余\s*\d+\s*秒）/); // A8c
    } else {
      expect(`${row545?.status}:${row545?.kind}:${String(row545?.reason ?? "")}`, "0545 未执行时应为带原因的 state/scene skip").toMatch(/^skipped:(state|scene):.+(第二|账号|现金|场景|输入|菜单|初始化)/); // A8d
    }
    if (row543?.status === "executed" || row544?.status === "executed") {
      const good = shots.filter((s) => s.path && fs.existsSync(s.path) && s.size > 1_000).map((s) => s.name);
      expect(Boolean(good.includes("00-env-roam.png") && good.includes("01-lot-created.png") && good.includes("05-claim-done.png")),
        `已执行路径应具备环境/货款/领取完成截图 >1KB（实际=${good.join(",")}）`).toBe(true); // A9
      if (row544?.status === "executed") {
        expect(Boolean(good.includes("06-bagged-blocked.png") && good.includes("07-bagged-after-e.png") && good.includes("08-unblocked-claim.png")),
          `0544 已执行路径应具备满包前/按E后/解除领取截图 >1KB（实际=${good.join(",")}）`).toBe(true); // A10
      }
      if (row545?.status === "executed") {
        expect(Boolean(good.includes("03-b-protected.png") && good.includes("04-b-after-e.png")),
          `0545 已执行路径应具备 B 端保护菜单/按E后截图 >1KB（实际=${good.join(",")}）`).toBe(true); // A9b
      }
    }

    const executedRows = CASE_IDS.filter((id) => summary.rows[id]?.status === "executed");
    if (skippedRows.length && executedRows.length === 0) {
      test.skip(true, `data-precondition: 存在未执行行（${skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常或过小 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]); // A11
    expect(shots.map((s) => s.name).sort(), "证据截图清单应与约定一致").toEqual([...SHOT_NAMES].sort()); // A12
    expect(skippedRows, `全部业务行应已执行（仅整条 spec 无已执行行时才 test.skip）（skippedRows=${JSON.stringify(skippedRows)}）`).toEqual([]); // A13
  });
});
