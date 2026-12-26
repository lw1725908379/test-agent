/**
 * ROW-294 RN-1127-0497~0498｜无权限或不在时段时尝试竞标 / 在登记聚落领湾区控制税
 * 一句话目的：在竞标窗口关闭或无竞标权限时打开竞标面板并真实尝试出价，核对产品边界提示且资金/冻结/出价未误扣（0497）；
 * 到帮派登记的聚落讨债车打开据点面板「控制税」页签，桌前领取湾区控制税并核对桌面现金堆与待领守恒（0498）。
 * 步骤链：S0 前置 → 0497 竞标边界尝试 → 0498 讨债车领税 → Z 收尾。WI DEV-G4-04 batch=G4。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次前置：initTestEnv(motel,{force:true,ensureOnFoot:true})；test.use({scene:false}) 与 cases.json selfScene:true 同步；
 *   - GM/Admin 仅 setup 与核对：无帮派时可为 0497 走产品 UI 建帮（银行不足才 GM `deposit` 记录）；不推进共享州服时钟；
 *     不修改帮派/区域归属；0498 的登记聚落/控制税来自产品状态，不硬编码坐标（运行时查 loc.inter `taxvan` + prepareCityLootStand）；
 *   - 状态驱动等待：面板打开、页签切换、命令回执后状态稳定、travel 到聚落、领税确认弹窗、现金堆/待领变化全部 pollUntil；
 *   - 断言只读产品状态/面板语义：竞标 blockedNote/checks/回执 + 资金/冻结/出价前后不变；控制税页签「组织登记地点/待领」行、
 *     桌面现金堆（loc.inter kind=drop、data.pile）金额与待领守恒、现金堆位于税桌附近；CSV 旧文案只 info；
 *   - 资源/清理：领税会在讨债车旁桌面生成现金堆（附近任何人可拾取，不自动拾取，记录位置/金额）；竞标仅尝试不成交（若意外成交由 0496 同轮撤回或记录残留）；
 *     离开聚落未强制回 motel（下一次 initTestEnv 归一）；结束关面板。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：initTestEnv(motel) → closeIntro → ensureInput → shot 00-env.png
 *   RN-1127-0497 无权限或不在时段时尝试竞标
 *      前置：有帮派（无则产品 UI 建帮）；产品窗口计算（联机 realmBidWindow / 本地 inBidWindow+hour<9）与权限位；
 *            仅当存在关闭窗口的目标（时段边界）或无 bid 权限（权限边界）时执行，否则 data-precondition(state) skip（禁止推进州服时钟）
 *      动作：打开该目标竞标面板记录 blockedNote/submitDisabled/checks → shot 01-bid-panel.png；
 *            调用产品命令 gangs.placeDistrictBid / gangs.placeBid（最低价）读取回执；shot 02-bid-after-attempt.png
 *      断言：A1 问题数组空（面板边界提示/条件或回执体现「当前不在竞标时段/本轮已关闭」或「没有竞标权限/只有首领和干部可以竞标」；
 *            帮派金库/冻结/出价前后完全不变）
 *      证据：01-bid-panel.png、02-bid-after-attempt.png
 *   RN-1127-0498 在登记聚落领湾区控制税
 *      前置：帮派有 account 领取权限、待领控制税 >0、已登记领款聚落（payoutSettlement/deskId），否则 data-precondition(state) skip
 *      动作：travel 到登记聚落（settlement:st 场景）→ 运行时查 taxvan 交互点站位并交互打开据点面板 → 切「控制税」页签
 *            → 读组织登记地点/待领/CTA → shot 03-tax-panel.png → 点「桌前领取」→ 确认弹窗点确认 → 轮询桌面现金堆与待领变化
 *      断言：A2 问题数组空（页签/登记地点=当前聚落/待领>0/CTA 可用；确认后桌面现金堆新增金额 = 原待领 - 领取后待领且 >0，
 *            现金堆位于讨债车税桌附近，玩家随身现金未被自动增加）
 *      证据：03-tax-panel.png、04-tax-claimed.png
 *   Z 收尾：关面板、记录 cleanup（现金堆留在桌面可被拾取；loc 可能在聚落）、shot 05-restored.png、attach steps + result.json
 *      断言：A3 skippedRows=[]（两行均 executed）；A4 截图完整性（>1KB）
 *
 * 前置 / skip 条件（data-precondition；行级继续，末尾仍有 skipped 则 test.skip，不冒充 passed）：
 *   - scene：initTestEnv(motel) 失败；travel 到登记聚落失败
 *   - input：ensureInput 失败；ESC 菜单/帮派入口不可达；竞标面板打不开；讨债车站位/交互/据点面板打不开（menu/option/站位）
 *   - state：无帮派且建帮不可构造（冷却/身份/开户存款）；竞标窗口开放且有竞标权限（时段边界不可构造，禁止推进共享时钟）；
 *            无待领控制税/未登记领款聚落/无领取权限（一次性/身份前置不可构造）；领税时 CTA 禁用原因不可满足
 *   - inventory：不消耗背包物品
 *
 * 资源预算：不消耗资金（0497 被拒）；0498 领取待领控制税生成桌面现金堆（不自动拾取，记录金额/坐标/接收号；附近任何人可拿，不可回滚）；
 * GM deposit 至多 1 次（仅当 0497 需要建帮且未开户/存款不足时，记录 summary.gm）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、01-bid-panel.png、02-bid-after-attempt.png、03-tax-panel.png、04-tax-claimed.png、05-restored.png
 *
 * 断言顺序：每行动作后先截图/落盘，最后统一硬断言（只读产品状态/面板语义）。
 * 预期耗时：约 90–200 秒（建帮如需 ~25s；travel 聚落 ~20–40s；站位与面板 ~10s；收尾 ~5s；test.setTimeout 480s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  readGangState, openGangPanel, closeGangPanels, ensureGang, readGangBusinessRows,
  openTargetPanelViaBusinessRow, readBidPanel, computeBidWindows, briefGang,
} from "../flows/g4-dev-g4-03.mjs";
import {
  pickClosedTarget, probeBidBoundary, readTaxScene, openTaxvanPanel, readSettlementTaxPanel,
  selectSettlementTaxTab, clickClaimTaxAndConfirm, enterScene,
} from "../flows/g4-dev-g4-04.mjs";

const CASE_ID = "ROW-294";
const CASE_IDS = ["RN-1127-0497", "RN-1127-0498"];
const steps = [];
const shots = [];
const summary = { wi: "DEV-G4-04", rows: {}, gm: [], observed: {}, cleanup: {} };
const BOUNDARY_RE = /不在竞标时段|本轮已关闭|本轮已结束|本轮已取消|当前不可竞标|竞标已关闭/;
const PERM_RE = /没有竞标权限|只有首领和干部可以竞标|竞标权限|首领和干部/;

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0497~0498｜无权限或不在时段时尝试竞标 / 在登记聚落领湾区控制税",
      module: "基地经营与黑市劫案",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)), summary,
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
const skipRow = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "skipped", kind, reason };
  addStep(testInfo, id, "skipped", `data-precondition(${kind}): ${reason}`);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-294｜竞标权限与时段边界 / 控制税", () => {
  test("RN-1127-0497~0498｜无权限或不在时段时尝试竞标 / 在登记聚落领湾区控制税", async ({ game }, testInfo) => {
    test.setTimeout(480_000);
    const { page } = game;
    saveResult(testInfo);
    const observed = summary.observed;
    let problems0497 = [];
    let problems0498 = [];

    const shot = async (name, label) => {
      const file = testInfo.outputPath(name);
      let size = 0;
      for (let i = 0; i < 2; i += 1) {
        await page.screenshot({ path: file }).catch(() => undefined);
        try { size = fs.statSync(file).size; } catch { size = 0; }
        if (size > 1_000) break;
        await page.waitForTimeout(300);
      }
      shots.push({ name, label, path: file, size });
      if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
      saveResult(testInfo);
      log("shot", name, `${size}B`);
      if (size <= 1_000) throw new Error(`证据截图异常：${name}（${size} 字节）`);
      return size;
    };

    const openBidPanelFor = async (targetId) => {
      await closeGangPanels(page);
      const p = await openGangPanel(page);
      if (!p.ok) return { ok: false, reason: `gang-panel:${p.reason ?? "unknown"}` };
      return openTargetPanelViaBusinessRow(page, targetId);
    };

    try {
      await test.step("S0 场景前置", async () => {
        const init = await initTestEnv(page, "motel", { force: true, ensureOnFoot: true, testInfo, why: "ROW-294" });
        addStep(testInfo, "S0 场景就绪", init.ok ? "passed" : "failed", `场景=motel 方式=${init.scene?.how ?? "无"} 原因=${init.reason ?? "无"}`);
        if (!init.ok) {
          for (const id of CASE_IDS) skipRow(testInfo, id, "scene", `initTestEnv(motel) 场景无法建立：${init.reason ?? "unknown"}`);
          test.skip(true, `data-precondition: 场景初始化失败（${init.reason ?? "unknown"}）`);
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) {
          for (const id of CASE_IDS) skipRow(testInfo, id, "input", `输入被阻塞（overlay/menu）：${ub.reason ?? ub.overlay?.state ?? "unknown"}`);
          test.skip(true, `data-precondition: 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
        }
        await shot("00-env.png", "场景与输入就绪");
      });

      await test.step("RN-1127-0497 无权限或不在时段时尝试竞标", async () => {
        let state = await readGangState(page);
        if (!state?.clan?.id) {
          const p = await openGangPanel(page);
          if (!p.ok) {
            skipRow(testInfo, "RN-1127-0497", "input", `帮派面板入口不可达（menu 入口）：${p.reason ?? "unknown"}`);
            return;
          }
          const ensured = await ensureGang(page, { summary, why: "ROW-294:0497" });
          if (!ensured.ok) {
            skipRow(testInfo, "RN-1127-0497", "state", `无帮派且建帮不可构造（身份/一次性前置）：${ensured.reason ?? "unknown"}`);
            return;
          }
          state = ensured.state ?? await readGangState(page);
          await closeGangPanels(page);
        }
        if (!state?.clan?.id) {
          skipRow(testInfo, "RN-1127-0497", "state", "无帮派身份（一次性身份前置未满足），无法尝试竞标");
          return;
        }
        const windows = computeBidWindows(state);
        const permOk = Boolean(state.me?.perms?.bid);
        const closedTarget = pickClosedTarget(state, windows);
        const openTargets = Object.entries(windows).filter(([, w]) => w?.open).map(([id]) => id);
        observed.bidBoundary0497 = {
          permOk, rank: state.me?.rank ?? null, closedTarget, openTargets: openTargets.slice(0, 8),
          hour: state.hour, serverNow: state.serverNow, realmStart: state.realmStart,
        };
        if (!closedTarget && permOk) {
          skipRow(testInfo, "RN-1127-0497", "state", `竞标窗口开放且有竞标权限（身份=首领），无权限/非时段边界不可构造；禁止推进共享州服时钟（开放目标=${openTargets.length}）`);
          return;
        }
        problems0497 = [];
        let branch = null;
        let panelInfo = null;
        let target = closedTarget;
        if (closedTarget) {
          branch = "out-of-window";
          // 优先用产品 UI 打开关闭目标的竞标面板（找不到行时换下一个关闭目标）
          const closedAll = Object.entries(windows).filter(([, w]) => w && w.open === false).map(([id, w]) => {
            const t = state.targets?.[id] ?? null;
            const d = (state.districts ?? []).find((x) => x.id === id) ?? null;
            return { id, kind: w.kind, blocked: w.blocked, roundId: w.roundId, tier: Number(t?.tier ?? 1), level: d?.level ?? null, minimum: Number(t?.minimum ?? 0) };
          });
          const candidates = closedAll.length ? closedAll.map((c) => ({ ...c, minimum: c.minimum || 100000 })) : [closedTarget];
          let opened = null;
          for (const c of candidates.slice(0, 4)) {
            const o = await openBidPanelFor(c.id);
            if (o.ok) { opened = { target: c, panel: o.panel ?? await readBidPanel(page) }; break; }
          }
          if (!opened) {
            skipRow(testInfo, "RN-1127-0497", "input", `关闭窗口目标的竞标面板均打不开（menu/option 前置失败）：${candidates.map((c) => c.id).join(",")}`);
            return;
          }
          target = opened.target;
          panelInfo = opened.panel;
          await shot("01-bid-panel.png", "非竞标时段竞标面板（阻挡提示）");
          await closeGangPanels(page);
        } else {
          branch = "no-permission";
          // 无竞标权限（非首领/干部）：打开一个开放目标的面板核对权限 check 与禁用
          const openPick = openTargets.find((id) => (state.targets?.[id]?.kind ?? "") === "sector") ?? openTargets[0];
          target = {
            id: openPick, kind: state.targets?.[openPick]?.kind === "merchant" ? "merchant" : "district",
            blocked: null, roundId: windows[openPick]?.roundId ?? "", tier: Number(state.targets?.[openPick]?.tier ?? 1), level: 1,
            minimum: Number(state.targets?.[openPick]?.minimum ?? 200000),
          };
          const o = await openBidPanelFor(openPick);
          if (!o.ok) {
            skipRow(testInfo, "RN-1127-0497", "input", `竞标面板打不开（menu/option 前置失败）：${o.reason ?? "unknown"}`);
            return;
          }
          panelInfo = o.panel ?? await readBidPanel(page);
          await shot("01-bid-panel.png", "无竞标权限竞标面板（权限条件未满足）");
          await closeGangPanels(page);
        }
        const attempt = await probeBidBoundary(page, {
          id: target.id, kind: target.kind === "merchant" ? "merchant" : "district", blocked: target.blocked, minimum: Number(target.minimum) || 100000, roundId: target.roundId, tier: target.tier, level: target.level,
        }, Number(target.minimum) || 100000);
        await shot("02-bid-after-attempt.png", "尝试竞标后（未误扣现场）");
        observed.attempt0497 = {
          branch, target: { id: target.id, kind: target.kind, blocked: target.blocked, minimum: target.minimum },
          ret: attempt.ret, error: attempt.error, accepted: attempt.accepted, unchanged: attempt.unchanged,
          before: briefGang(attempt.before), after: briefGang(attempt.after),
          panel: panelInfo ? { blockedNote: panelInfo.blockedNote, submitDisabled: panelInfo.submitDisabled, checks: panelInfo.checks, text: (panelInfo.text ?? "").slice(0, 240) } : null,
        };
        if (!panelInfo) problems0497.push("panel-not-read");
        else {
          const panelText = `${panelInfo.blockedNote ?? ""} ${panelInfo.text ?? ""} ${(panelInfo.checks ?? []).map((c) => `${c.ok ? "√" : "×"}${c.text}`).join(" ")}`;
          if (branch === "out-of-window") {
            if (!BOUNDARY_RE.test(panelText)) problems0497.push(`panel-boundary-text-missing:${panelText.slice(0, 80)}`);
            if (!panelInfo.submitDisabled) problems0497.push("out-of-window-submit-not-disabled");
            if (attempt.ret && !(BOUNDARY_RE.test(String(attempt.ret)) || /帮派成员不足|低于最低|至少需要|权限/.test(String(attempt.ret)))) problems0497.push(`receipt-text:${String(attempt.ret).slice(0, 60)}`);
          } else {
            const permCheck = (panelInfo.checks ?? []).find((c) => /竞标权限|首领和干部/.test(c.text)) ?? null;
            if (!(permCheck && permCheck.ok === false)) problems0497.push(`perm-check-missing:${JSON.stringify((panelInfo.checks ?? []).map((c) => `${c.ok}:${c.text}`)).slice(0, 100)}`);
            if (!panelInfo.submitDisabled) problems0497.push("no-permission-submit-not-disabled");
            if (attempt.ret && !PERM_RE.test(String(attempt.ret))) problems0497.push(`receipt-text:${String(attempt.ret).slice(0, 60)}`);
          }
        }
        if (attempt.unchanged.length) problems0497.push(...attempt.unchanged);
        summary.rows["RN-1127-0497"] = {
          status: "executed",
          expected: "非竞标时段或无权限时尝试竞标被阻挡，界面/回执体现对应提示且资金、冻结、出价均未误扣",
          actual: { branch, target: observed.attempt0497.target, panel: observed.attempt0497.panel, ret: attempt.ret, unchanged: attempt.unchanged, problems: problems0497 },
        };
        addStep(testInfo, "RN-1127-0497 无权限或不在时段时尝试竞标", problems0497.length === 0 ? "passed" : "failed",
          `边界=${branch} 目标=${target.id} 回执=${attempt.ret ?? "null（客户端未拦截）"} 未变=${attempt.unchanged.length === 0 ? "是" : attempt.unchanged.join(",")} 问题=${problems0497.length}`);
        saveResult(testInfo);
      });

      await test.step("RN-1127-0498 在登记聚落领湾区控制税", async () => {
        const state = await readGangState(page);
        if (!state?.clan?.id) {
          skipRow(testInfo, "RN-1127-0498", "state", "无帮派身份（一次性身份前置未满足），无法领取湾区控制税");
          return;
        }
        const due = Math.floor(Math.max(Number(state.clan.pending ?? 0), (state.districts ?? []).filter((d) => d.gangId === state.clan.id).reduce((n, d) => n + Number(d.taxPool ?? 0), 0)));
        const registered = state.clan.payoutSettlement || state.clan.deskId || null;
        const allowedAccount = Boolean(state.me?.perms?.account);
        observed.taxPre0498 = { due, registered, allowedAccount, pending: state.clan.pending ?? 0, rank: state.me?.rank ?? null };
        if (due <= 0) {
          skipRow(testInfo, "RN-1127-0498", "state", `登记聚落无可领控制税（待领=0，一次性前置无法构造）：payoutSettlement=${registered ?? "无"}`);
          return;
        }
        if (!registered) {
          skipRow(testInfo, "RN-1127-0498", "state", "帮派未登记领款聚落（一次性身份/前置未满足），无法领取控制税");
          return;
        }
        if (!allowedAccount) {
          skipRow(testInfo, "RN-1127-0498", "state", `当前职级无领取权限（身份=${state.me?.rank ?? "?"}，需 account 权限）`);
          return;
        }
        const knownSettlement = (state.settlements ?? []).some((s) => s.id === registered);
        if (!knownSettlement || !/^st\d+$/.test(String(registered))) {
          skipRow(testInfo, "RN-1127-0498", "state", `登记聚落 ${registered} 不在可进入聚落列表（一次性前置未满足）`);
          return;
        }
        let travel = { ok: true, reused: true };
        if (state.locId !== `settlement:${registered}` && state.locId !== registered) {
          travel = await enterScene(page, registered, { force: true, why: "ROW-294:0498", testInfo }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        }
        if (!travel.ok) {
          skipRow(testInfo, "RN-1127-0498", "scene", `前往登记聚落 ${registered} 场景失败：${travel.reason ?? "unknown"}`);
          return;
        }
        const taxBefore = await readTaxScene(page);
        const opened = await openTaxvanPanel(page);
        if (!opened.ok) {
          skipRow(testInfo, "RN-1127-0498", "input", `讨债车站位/交互/据点面板打不开（menu/option/站位）：${opened.reason ?? "unknown"}`);
          return;
        }
        const tab = await selectSettlementTaxTab(page, "protector");
        if (!tab.ok) {
          skipRow(testInfo, "RN-1127-0498", "input", `控制税页签切换失败（menu/option）：${tab.reason ?? "unknown"}`);
          return;
        }
        const panelBefore = tab.panel ?? await readSettlementTaxPanel(page);
        await shot("03-tax-panel.png", "登记聚落讨债车-控制税页签");
        observed.taxPanel0498 = {
          locId: taxBefore?.locId ?? null, locKind: taxBefore?.locKind ?? null, nearVan: taxBefore?.nearVan ?? null,
          payoutSettlement: state.clan.payoutSettlement ?? state.clan.deskId ?? null,
          activeTab: panelBefore.activeTab, rows: panelBefore.rows, ctaText: panelBefore.ctaText,
          ctaDisabled: panelBefore.ctaDisabled, ctaReason: panelBefore.ctaReason,
          secondaryText: panelBefore.secondaryText, warning: panelBefore.warning, note: panelBefore.note,
          taxvan: taxBefore?.taxvan ?? null,
        };
        problems0498 = [];
        const regRow = (panelBefore.rows ?? []).find((r) => r.id === "reg" || /组织登记地点/.test(r.k)) ?? null;
        const dueRow = (panelBefore.rows ?? []).find((r) => r.id === "due" || /待领/.test(r.k)) ?? null;
        if (!panelBefore.open || panelBefore.activeTab !== "protector") problems0498.push("protector-tab-not-open");
        if (!regRow) problems0498.push("reg-row-missing");
        if (!dueRow) problems0498.push("due-row-missing");
        if (panelBefore.ctaDisabled || panelBefore.ctaReason) {
          const why = String(panelBefore.ctaReason ?? "disabled");
          if (/登记|讨债车旁|没有可领|权限/.test(why)) {
            skipRow(testInfo, "RN-1127-0498", "state", `领取 CTA 被前置阻挡（一次性/身份）：${why}`);
            return;
          }
          problems0498.push(`cta-disabled:${why}`);
        }
        let claim = null;
        const cashBeforeClaim = Number(state.pCash ?? 0);
        if (!problems0498.length) {
          claim = await clickClaimTaxAndConfirm(page, { expectDue: due, timeoutMs: 15_000 });
          if (!claim.ok) {
            const why = String(claim.reason ?? "unknown");
            if (/claim-disabled/.test(why)) {
              skipRow(testInfo, "RN-1127-0498", "state", `领取被产品状态阻挡（一次性/身份/位置）：${claim.panelBefore?.ctaReason || why}`);
              return;
            }
            problems0498.push(`claim:${why}`);
          }
        }
        if (claim?.ok) await shot("04-tax-claimed.png", "领取控制税后桌面现金堆");
        else await shot("04-tax-claim-failed.png", "领税未完成现场");
        if (claim?.ok) {
          const before = claim.before; const after = claim.after;
          const spawned = (after?.pileSum ?? 0) - (before?.pileSum ?? 0);
          const pendingBefore = Number(before?.clan?.pending ?? due);
          const pendingAfter = Number(after?.clan?.pending ?? 0);
          const table = before?.taxvan ? { x: before.taxvan.x + 1.2, z: before.taxvan.z + 1.6 } : null;
          const newDrops = (after?.drops ?? []).slice((before?.drops ?? []).length);
          const dropsInfo = (after?.drops ?? []).map((d) => ({
            id: d.id, cash: d.cash, x: Number(d.x.toFixed(2)), z: Number(d.z.toFixed(2)),
            distToTable: table ? Number(Math.hypot(d.x - table.x, d.z - table.z).toFixed(2)) : null, receipt: d.receipt ?? null,
          }));
          const afterState = await readGangState(page);
          const playerCashAfter = Number(afterState?.pCash ?? 0);
          if (playerCashAfter !== cashBeforeClaim) problems0498.push(`player-cash-changed:${cashBeforeClaim}->${playerCashAfter}`);
          if (!(spawned > 0)) problems0498.push(`no-cash-pile-spawned:pileSum=${before?.pileSum ?? 0}->${after?.pileSum ?? 0}`);
          if (spawned > 0) {
            const expectPending = Math.max(0, Math.floor(pendingBefore - spawned));
            if (Math.abs(pendingAfter - expectPending) > 1) problems0498.push(`pending-mismatch:${pendingBefore}-${spawned}->${expectPending} actual=${pendingAfter}`);
            if (Math.abs((spawned + pendingAfter) - pendingBefore) > 1) problems0498.push(`tax-not-conserved:${spawned}+${pendingAfter}!=${pendingBefore}`);
            const far = dropsInfo.filter((d) => d.distToTable !== null && d.distToTable > 5);
            if (far.length) problems0498.push(`piles-not-at-table:${far.map((d) => `${d.id}@${d.distToTable}m`).join(",")}`);
          }
          observed.taxClaim0498 = {
            due, pendingBefore, pendingAfter, spawned, pileSumBefore: before?.pileSum ?? 0, pileSumAfter: after?.pileSum ?? 0,
            drops: dropsInfo, newDropCount: newDrops.length, dialog: claim.dialog ?? null,
            confirmOpenAfter: claim.panelAfter?.confirmOpen ?? null, panelAfterOpen: claim.panelAfter?.open ?? null,
            playerCashAfter: afterState?.pCash ?? null, note: "现金堆生成于讨债车旁税桌，附近任何人可拾取；脚本不拾取",
          };
        }
        summary.rows["RN-1127-0498"] = {
          status: "executed",
          expected: "到登记聚落讨债车打开控制税页签并领取湾区控制税；桌面生成等额现金堆且待领守恒、玩家现金不自动增加",
          actual: { panel: observed.taxPanel0498, claim: observed.taxClaim0498 ?? null, problems: problems0498 },
        };
        addStep(testInfo, "RN-1127-0498 在登记聚落领湾区控制税", problems0498.length === 0 ? "passed" : "failed",
          `聚落=${registered} 待领前=${observed.taxPre0498.due} 产出=${observed.taxClaim0498?.spawned ?? "?"} 待领后=${observed.taxClaim0498?.pendingAfter ?? "?"} 桌面堆=${observed.taxClaim0498?.drops?.length ?? 0} 问题=${problems0498.length}`);
        await closeGangPanels(page);
        saveResult(testInfo);
      });

      // 统一硬断言（对应 assert.json，按 // A* 行号同步）
      expect(problems0497, "0497 非时段/无权限竞标尝试应被阻挡且资金/冻结/出价未误扣").toEqual([]); // A1
      expect(problems0498, "0498 登记聚落讨债车领取控制税应生成等额桌面现金堆且待领守恒").toEqual([]); // A2
      const skippedRows = Object.keys(summary.rows).filter((id) => summary.rows[id]?.status !== "executed");
      if (skippedRows.length > 0) {
        const detail = skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "?"}:${summary.rows[id]?.reason ?? "?"}`).join("；");
        test.skip(true, `data-precondition: 部分行未执行（${detail}）`);
      }
      expect(skippedRows, "两行业务均应执行（不允许跳过冒充通过）").toEqual([]); // A3
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      expect(badShots.map((s) => s.name), "证据截图缺失或过小").toEqual([]); // A4
    } finally {
      try {
        await closeGangPanels(page).catch(() => undefined);
        summary.cleanup = {
          ...(summary.cleanup ?? {}),
          createdGang: summary.cleanup?.createdGang ?? null,
          taxPiles: observed.taxClaim0498?.drops?.length ? {
            count: observed.taxClaim0498.drops.length, sum: observed.taxClaim0498.pileSumAfter,
            note: "现金堆留在讨债车旁税桌附近任何人可拾取（产品规则），不自动回收",
          } : null,
          loc: observed.taxPanel0498?.locId ?? null,
          note: "0497 仅尝试竞标（被拒绝、资金未变）；0498 领取控制税为产品写入并生成桌面现金堆；未推进共享时钟；GM deposit 仅建帮 setup（如有）",
        };
        await shot("05-restored.png", "收尾状态（面板已关闭）").catch(() => undefined);
      } catch { /* cleanup best-effort */ }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }
  });
});
