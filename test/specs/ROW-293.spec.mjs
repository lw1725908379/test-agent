/**
 * ROW-293 RN-1127-0494~0496｜打开帮派面板并操作帮库 / 查看告示并进行区域竞标 / 撤回出价并核对冻结资金
 * 一句话目的：ESC 帮派入口打开帮派面板并走产品路径完成建帮/入帮与帮库存款（0494）；在生意控制页打开竞标面板核对
 * 无地帮派一级区起步与最低出价 20万/30万/50万并尝试商户/区域竞标（0495）；对有效出价撤回并核对冻结返还与总资金守恒（0496）。
 * 步骤链：S0 前置 → 0494 帮派面板+帮库 → 0495 告示/竞标核对+尝试 → 0496 撤标对账 → Z 收尾。WI DEV-G4-03 batch=G4。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次前置：initTestEnv(motel,{force:true,ensureOnFoot:true})；test.use({scene:false}) 与 cases.json selfScene:true 同步；
 *   - GM 仅 setup：开户/存款不足时 GM `deposit`（开户+存款 500k）+ reenter 签收（记录 summary.gm）；帮派由产品 UI 建帮
 *     （ESC→帮派→创建帮派→clanForm 填名称/标签提交）；帮库存款走帮派首页「转入账户」对话框；不直接改世界/帮派内存；
 *   - 状态驱动等待：面板打开/页签切换/clanForm 提交/存款到账/竞标面板打开/确认弹窗/冻结与返还全部 pollUntil，不固定 sleep 当就绪；
 *   - 断言只读产品状态与面板语义：帮派金库/银行存款/冻结差值、竞标面板「最低出价」行、无地帮派扩张 check（`.rn-pc-dl-cond[data-ok]`）、
 *     撤回前后冻结返还与总资金守恒；CSV 旧文案（如「地盘战可进入」）仅 info；
 *   - 资源/清理：帮派创建与帮库转入（不可退回）为不可逆产品状态，记录 summary.cleanup；竞标仅在可执行时下最低价并在 0496 撤回（冻结返还）；
 *     结束时关闭所有面板；不修改产品代码。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：initTestEnv(motel) → closeIntro → ensureInput → shot 00-env.png
 *   RN-1127-0494 打开帮派面板并操作帮库
 *      前置：ESC 菜单「帮派」入口可点；无帮派时确保银行开户+存款≥建帮费 5500（GM deposit 仅 setup），gate 创建帮派（名称 4–16/标签 4 位）
 *      动作：打开帮派面板记录 mode/tabs/入口；建帮或读取已有帮派；首页点「转入账户」→ 读存款对话框金额 → 确认转入；轮询帮库/银行
 *      断言：A1 问题数组空（入口可达、帮派存在、存款金额=对话框金额、帮派金库 +amount、银行存款 -amount）
 *      证据：01-gang-entry.png、02-gang-home.png、03-gang-deposited.png
 *   RN-1127-0495 查看告示并进行区域竞标
 *      前置：已入帮；生意控制页「竞标申请」展开可见
 *      动作：打开生意控制页读目标行（区域/商户）；依次打开 1/2/3 级区域「查看」面板与商户告示面板，读「最低出价」与 checks；
 *            尝试区域/商户竞标命令（不满足时被拒且不误扣；满足时按最低价真实提交并冻结记录给 0496）
 *      断言：A2 问题数组空（面板可达；1/2/3 级最低出价与产品 territory.minimum/DISTRICT_MIN 一致；无地帮派二级/三级显示一级区起步 check=false；
 *            尝试竞标若被拒则资金/冻结/出价均未变，若成交则金库-amount、冻结+amount）
 *      证据：04-gang-businesses.png、05-district-panel.png、06-merchant-panel.png
 *   RN-1127-0496 撤回出价并核对冻结资金
 *      前置：存在有效出价（沿用 0495 成交结果或账号已有出价；否则满足 3 成员/权限/窗口/资金时现场以面板最低价真实出价）
 *      动作：打开该目标竞标面板记录本帮已冻结与撤回按钮 → 点「撤回出价」→ 确认弹窗点确认 → 轮询冻结返还/出价清空
 *      断言：A3 问题数组空（有效出价金额>0；撤回后该目标出价消失、冻结减少 held、金库增加 held、金库+冻结总额守恒）
 *      证据：07-bid-before-withdraw.png、08-bid-withdrawn.png
 *   Z 收尾：关面板、记录 cleanup（帮派/帮库不可逆；冻结已撤回）、shot 09-restored.png、attach steps + result.json
 *      断言：A4 skippedRows=[]（三行均 executed）；A5 截图完整性（>1KB）
 *
 * 前置 / 硬失败条件（零 skip；GM deposit/travel.go/产品 UI 构造优先；行级继续执行其它行，缺口记 failed 步骤，末尾 A4 硬断言判失败，不冒充 passed）：
 *   - scene：initTestEnv(motel) 失败（场景无法建立）
 *   - input：ensureInput 失败；ESC 菜单/帮派入口不可达；帮派/竞标面板打不开（menu/option/站位失败）
 *   - state：无帮派且建帮不可构造（离会冷却/未开户/存款无法补齐/身份已入帮冷却）；无有效出价且成员不足 3 人/无竞标权限/非竞标时段/帮库资金不足，
 *            无法构造有效出价或撤回；竞标一轮在提交/撤回期间关闭
 *   - inventory：不消耗背包物品
 *
 * 资源预算：GM `deposit` 至多 1 次（+$500,000 银行存款，仅在开户/存款不足时）；建帮费 $5500（一次性，产品不可逆）；
 * 帮库转入=当前银行存款（不可退回，仅一次）；竞标冻结仅用最低价且同轮撤回（若窗口关闭无法撤回则记录冻结残留）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、01-gang-entry.png、02-gang-home.png、03-gang-deposited.png、04-gang-businesses.png、
 *   05-district-panel.png、06-merchant-panel.png、07-bid-before-withdraw.png、08-bid-withdrawn.png、09-restored.png
 *
 * 断言顺序：每行动作后先截图/落盘，最后统一硬断言（只读产品状态/面板语义）。
 * 预期耗时：约 120–240 秒（GM 签收如需 ~20s；建帮/存款 ~15s；四个竞标面板打开 ~20s；收尾 ~5s；test.setTimeout 480s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  readGangState, readGangPanel, openGangPanel, closeGangPanels, ensureGang, ensureBankDeposit,
  openGangTab, depositToGangViaUi, readGangBusinessRows, openTargetPanelViaBusinessRow, readBidPanel,
  attemptBidCommand, myBidsOf, computeBidWindows, clickBidSubmitAndConfirm, clickWithdrawAndConfirm, briefGang,
} from "../flows/g4-dev-g4-03.mjs";

const CASE_ID = "ROW-293";
const CASE_IDS = ["RN-1127-0494", "RN-1127-0495", "RN-1127-0496"];
const steps = [];
const shots = [];
const summary = { wi: "DEV-G4-03", rows: {}, gm: [], observed: {}, cleanup: {} };
const DISTRICT_MIN = { 1: 200000, 2: 300000, 3: 500000 };
const WAR_MIN = [0, 50000, 100000, 200000];

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0494~0496｜打开帮派面板并操作帮库 / 查看告示并进行区域竞标 / 撤回出价并核对冻结资金",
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
const markRowFailed = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "failed", kind, reason };
  addStep(testInfo, id, "failed", `前置未满足(${kind}): ${reason}`);
};
const parseMoney = (s) => {
  const m = String(s ?? "").replace(/[,$，\s]/g, "").match(/\d+/g);
  return m ? Number(m[m.length - 1]) : NaN;
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-293｜帮派面板、帮库与竞标", () => {
  test("RN-1127-0494~0496｜打开帮派面板并操作帮库 / 查看告示并进行区域竞标 / 撤回出价并核对冻结资金", async ({ game }, testInfo) => {
    test.setTimeout(480_000);
    const { page } = game;
    saveResult(testInfo);
    const observed = summary.observed;
    let problems0494 = [];
    let problems0495 = [];
    let problems0496 = [];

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
        const init = await initTestEnv(page, "motel", { force: true, ensureOnFoot: true, testInfo, why: "ROW-293" });
        addStep(testInfo, "S0 场景就绪", init.ok ? "passed" : "failed", `场景=motel 方式=${init.scene?.how ?? "无"} 原因=${init.reason ?? "无"}`);
        if (!init.ok) {
          for (const id of CASE_IDS) markRowFailed(testInfo, id, "scene", `initTestEnv(motel) 场景无法建立：${init.reason ?? "unknown"}`);
          throw new Error(`前置未满足(scene): 场景初始化失败（${init.reason ?? "unknown"}）`);
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) {
          for (const id of CASE_IDS) markRowFailed(testInfo, id, "input", `输入被阻塞（overlay/menu）：${ub.reason ?? ub.overlay?.state ?? "unknown"}`);
          throw new Error(`前置未满足(input): 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
        }
        await shot("00-env.png", "场景与输入就绪");
      });

      await test.step("RN-1127-0494 打开帮派面板并操作帮库", async () => {
        const entry = await openGangPanel(page);
        if (!entry.ok) {
          markRowFailed(testInfo, "RN-1127-0494", "input", `帮派面板入口不可达（menu/ESC 入口）：${entry.reason ?? "unknown"}`);
          return;
        }
        let panel = entry.panel ?? await readGangPanel(page);
        const entryInfo = {
          mode: panel.mode, title: panel.title, gateReason: panel.gate?.createReason ?? null,
          gateCreateDisabled: panel.gate?.createDisabled ?? null, tabs: panel.tabs ?? [], text: (panel.text ?? "").slice(0, 200),
        };
        observed.entry0494 = entryInfo;
        await shot("01-gang-entry.png", "帮派面板入口（gate/主界面）");
        let state = await readGangState(page);
        if (!state?.clan?.id) {
          const ensured = await ensureGang(page, { summary, why: "ROW-293:0494" });
          if (!ensured.ok) {
            markRowFailed(testInfo, "RN-1127-0494", "state", `帮派身份/建帮前置未满足（一次性身份条件，菜单创建禁用）：${ensured.reason ?? "unknown"}`);
            return;
          }
          state = ensured.state ?? await readGangState(page);
        }
        const reopened = await openGangPanel(page);
        if (reopened.ok) {
          const tab = await openGangTab(page, "home");
          panel = tab.panel ?? reopened.panel ?? await readGangPanel(page);
        }
        await shot("02-gang-home.png", "帮派首页（建帮/已有帮派）");
        observed.home0494 = {
          heading: panel.home?.heading ?? panel.title ?? "", balances: panel.home?.balances ?? [],
          stats: panel.home?.stats ?? [], depositText: panel.home?.depositText ?? "",
          depositDisabled: panel.home?.depositDisabled ?? null, depositReason: panel.home?.depositReason ?? "",
          stateBrief: briefGang(state),
        };
        let dep = await depositToGangViaUi(page, { summary, why: "ROW-293:0494" });
        if (!dep.ok && /deposit-(disabled|button)/.test(String(dep.reason ?? ""))) {
          const bank = await ensureBankDeposit(page, { minBank: 6_000, summary, why: "ROW-293:0494" });
          if (bank.ok) {
            const re = await openGangPanel(page);
            if (re.ok) dep = await depositToGangViaUi(page, { summary, why: "ROW-293:0494" });
          }
        }
        if (dep.ok) await shot("03-gang-deposited.png", "帮库存款到账");
        else await shot("03-gang-deposit-failed.png", "帮库存款未完成现场");
        problems0494 = [];
        if (!entry.ok) problems0494.push("entry-unreachable");
        if (!state?.clan?.id) problems0494.push("no-gang-after-ensure");
        if (!dep.ok) problems0494.push(`deposit:${dep.reason ?? "failed"}`);
        else {
          if (!(dep.expectedAmount > 0)) problems0494.push(`deposit-amount:${dep.expectedAmount}`);
          if (dep.deltaGang !== dep.expectedAmount) problems0494.push(`gang-bank-delta:${dep.deltaGang}!=${dep.expectedAmount}`);
          if (dep.deltaBank !== -dep.expectedAmount) problems0494.push(`wallet-bank-delta:${dep.deltaBank}!=-${dep.expectedAmount}`);
        }
        observed.deposit0494 = dep.ok ? {
          expectedAmount: dep.expectedAmount, deltaGang: dep.deltaGang, deltaBank: dep.deltaBank,
          dialogPrimary: dep.dialog?.primaryText ?? "", dialogAmount: dep.dialog?.amount ?? null, dialogClosed: dep.dialogClosed ?? null,
        } : { ok: false, reason: dep.reason ?? "unknown", dialog: dep.dialog ?? null, before: briefGang(dep.before), after: briefGang(dep.after) };
        summary.rows["RN-1127-0494"] = {
          status: "executed",
          expected: "帮派面板入口可达；建帮/入帮成功；帮库存款完成且帮派金库+amount、银行存款-amount",
          actual: { entry: entryInfo, deposit: observed.deposit0494, problems: problems0494 },
        };
        addStep(testInfo, "RN-1127-0494 打开帮派面板并操作帮库", problems0494.length === 0 ? "passed" : "failed",
          `入口=${entryInfo.mode} 帮派=${state?.clan ? `${state.clan.tag}/${state.clan.name}` : "无"} 存款额=${dep.expectedAmount ?? 0} 金库增量=${dep.deltaGang ?? "?"} 银行增量=${dep.deltaBank ?? "?"} 问题=${problems0494.length}`);
        await closeGangPanels(page);
        saveResult(testInfo);
      });

      await test.step("RN-1127-0495 查看告示并进行区域竞标", async () => {
        let state = await readGangState(page);
        if (!state?.clan?.id) {
          markRowFailed(testInfo, "RN-1127-0495", "state", "无帮派身份（帮助/身份前置未满足），无法查看竞标告示");
          return;
        }
        const opened = await openGangPanel(page);
        if (!opened.ok) {
          markRowFailed(testInfo, "RN-1127-0495", "input", `帮派面板打开失败（menu 入口不可用）：${opened.reason ?? "unknown"}`);
          return;
        }
        const biz = await readGangBusinessRows(page);
        if (!biz.ok || !(biz.rows?.length)) {
          markRowFailed(testInfo, "RN-1127-0495", "input", `生意控制页签/竞标申请列表不可打开（menu/option 前置失败）：${biz.reason ?? "no-rows"}`);
          return;
        }
        await shot("04-gang-businesses.png", "生意控制与竞标申请列表");
        state = await readGangState(page) ?? state;
        const districts = state.districts ?? [];
        const districtIds = new Set(districts.map((d) => d.id));
        const rowIds = biz.rows.map((r) => r.id);
        const districtRows = biz.rows.filter((r) => districtIds.has(r.id));
        const merchantRows = biz.rows.filter((r) => !districtIds.has(r.id));
        observed.businesses0495 = {
          rows: biz.rows.map((r) => ({ id: r.id, name: r.name, sub: r.sub, viewText: r.viewText })),
          districtRows: districtRows.length, merchantRows: merchantRows.length,
          blockReason: biz.panel?.businesses?.blockReason ?? "", catalogOpen: biz.panel?.businesses?.catalogOpen ?? null,
        };
        problems0495 = [];
        const minChecks = [];
        const landChecks = [];
        const openedTargets = {};
        const districtsByLevel = {};
        for (const lv of [1, 2, 3]) {
          const d = districts.find((x) => Number(x.level) === lv);
          if (d) districtsByLevel[lv] = d;
        }
        const noLand = !districts.some((d) => d.gangId === state.clan.id);
        let shotDistrict = false;
        for (const lv of [1, 2, 3]) {
          const d = districtsByLevel[lv];
          if (!d) { problems0495.push(`level${lv}-district-missing-in-world`); continue; }
          if (!rowIds.includes(d.id)) { problems0495.push(`level${lv}-row-missing:${d.id}`); continue; }
          const o = await openBidPanelFor(d.id);
          if (!o.ok) { problems0495.push(`level${lv}-panel-open:${o.reason ?? "failed"}`); continue; }
          const bp = o.panel ?? await readBidPanel(page);
          const minRow = (bp.rows ?? []).find((r) => /最低出价/.test(r.k));
          const minObserved = parseMoney(minRow?.v);
          const target = state.targets?.[d.id] ?? null;
          const expectedMin = Number(target?.minimum ?? DISTRICT_MIN[lv]);
          const okMin = Number.isFinite(minObserved) && minObserved === expectedMin;
          minChecks.push({ level: lv, districtId: d.id, observed: minObserved, expected: expectedMin, source: target?.minimum !== undefined ? "realm.territory" : "DISTRICT_MIN", ok: okMin });
          if (!okMin) problems0495.push(`level${lv}-min-mismatch:${minObserved}!=${expectedMin}`);
          const allChecks = bp.checks ?? [];
          const expand = allChecks.find((c) => /领地扩张|一级区域|相邻|申请/.test(c.text)) ?? null;
          if (noLand && lv > 1) {
            const startCheck = allChecks.find((c) => /一级|起步/.test(c.text)) ?? null;
            const ok = Boolean(startCheck && startCheck.ok === false);
            landChecks.push({ level: lv, check: startCheck?.text ?? null, ok });
            if (!ok) problems0495.push(`level${lv}-no-land-start-check-missing`);
          } else if (noLand && lv === 1) {
            const ok = Boolean(expand && expand.ok === true);
            landChecks.push({ level: 1, check: expand?.text ?? null, ok });
            if (!ok && !/相邻/.test(String(expand?.text ?? ""))) problems0495.push(`level1-expand-check-not-ok:${expand?.text ?? "none"}`);
          }
          openedTargets[`d${lv}`] = { districtId: d.id, title: bp.title || bp.districtName, minObserved, checks: allChecks, blockedNote: bp.blockedNote };
          if (!shotDistrict) { await shot("05-district-panel.png", "区域竞标面板（最低出价与条件）"); shotDistrict = true; }
          await closeGangPanels(page);
        }
        let merchantTarget = null;
        if (merchantRows.length) {
          const mr = merchantRows[0];
          const o = await openBidPanelFor(mr.id);
          if (!o.ok) problems0495.push(`merchant-panel-open:${o.reason ?? "failed"}`);
          else {
            const bp = o.panel ?? await readBidPanel(page);
            const minRow = (bp.rows ?? []).find((r) => /最低出价/.test(r.k));
            const minObserved = parseMoney(minRow?.v);
            const target = state.targets?.[mr.id] ?? null;
            const tier = Number(target?.tier ?? 1);
            const expectedMin = Number(target?.minimum ?? WAR_MIN[Math.min(3, Math.max(1, tier))]);
            const okMin = Number.isFinite(minObserved) && minObserved === expectedMin;
            minChecks.push({ kind: "merchant", targetId: mr.id, observed: minObserved, expected: expectedMin, source: target?.minimum !== undefined ? "realm.territory" : "WAR_MIN", ok: okMin });
            if (!okMin) problems0495.push(`merchant-min-mismatch:${minObserved}!=${expectedMin}`);
            merchantTarget = mr.id;
            openedTargets.merchant = { targetId: mr.id, title: bp.title, minObserved, blockedNote: bp.blockedNote, rows: bp.rows, checks: bp.checks };
            await shot("06-merchant-panel.png", "商户告示竞标面板（最低出价与阻挡提示）");
            await closeGangPanels(page);
          }
        } else {
          problems0495.push("merchant-row-missing");
        }
        observed.minChecks0495 = minChecks;
        observed.landChecks0495 = landChecks;
        observed.opened0495 = openedTargets;
        // 尝试竞标（真实产品命令；不满足时被拒且不误扣；满足时成交冻结，交给 0496 撤回）
        const attempts = [];
        const tryAttempt = async (kind, id, amount) => {
          const res = await attemptBidCommand(page, kind, id, amount);
          const before = res.before; const after = res.after;
          const beforeBids = myBidsOf(before); const afterBids = myBidsOf(after);
          const placed = afterBids.some((b) => b.target === id && b.amount >= amount) || (after?.clan?.frozen ?? 0) > (before?.clan?.frozen ?? 0);
          const fundsChanged = (before?.clan?.bank ?? 0) !== (after?.clan?.bank ?? 0)
            || (before?.clan?.frozen ?? 0) !== (after?.clan?.frozen ?? 0)
            || (before?.realmFrozen ?? 0) !== (after?.realmFrozen ?? 0)
            || beforeBids.length !== afterBids.length;
          const rec = {
            kind, targetId: id, amount, accepted: res.accepted, ret: res.ret, error: res.error, placed,
            before: before?.clan ? { bank: before.clan.bank, frozen: before.clan.frozen, realmFrozen: before.realmFrozen, bids: beforeBids.length } : null,
            after: after?.clan ? { bank: after.clan.bank, frozen: after.clan.frozen, realmFrozen: after.realmFrozen, bids: afterBids.length } : null,
          };
          if (placed) {
            const dBank = (after?.clan?.bank ?? 0) - (before?.clan?.bank ?? 0);
            const dFrozen = ((after?.clan?.frozen ?? 0) + (after?.realmFrozen ?? 0)) - ((before?.clan?.frozen ?? 0) + (before?.realmFrozen ?? 0));
            rec.deltaBank = dBank; rec.deltaFrozen = dFrozen;
            if (dBank !== -amount || dFrozen !== amount) problems0495.push(`attempt-place-mismatch:${kind}:${id}:bank${dBank}/frozen${dFrozen}/${amount}`);
            if (!observed.placedBid) observed.placedBid = { kind: kind === "merchant" ? "merchant" : "district", targetId: id, amount, from: "0495-attempt" };
          } else if (fundsChanged) {
            problems0495.push(`attempt-no-bid-but-funds-changed:${kind}:${id}`);
          }
          attempts.push(rec);
        };
        const lv1 = districtsByLevel[1];
        if (lv1) {
          const min1 = minChecks.find((m) => m.level === 1)?.expected ?? DISTRICT_MIN[1];
          await tryAttempt("district", lv1.id, Number(min1));
        }
        if (merchantTarget) {
          const mc = minChecks.find((m) => m.targetId === merchantTarget);
          await tryAttempt("merchant", merchantTarget, Number(mc?.expected ?? WAR_MIN[1]));
        }
        observed.attempts0495 = attempts;
        summary.rows["RN-1127-0495"] = {
          status: "executed",
          expected: "告示/竞标面板可达；1/2/3 级最低出价 20万/30万/50万与产品参数一致；无地帮派仅一级区可竞标；尝试竞标不误扣（或成交正确冻结）",
          actual: { minChecks, landChecks, attempts, problems: problems0495 },
        };
        addStep(testInfo, "RN-1127-0495 查看告示并进行区域竞标", problems0495.length === 0 ? "passed" : "failed",
          `区域行=${districtRows.length} 商户行=${merchantRows.length} 最低价核对=${minChecks.map((m) => `${m.level ?? "m"}:${m.observed}/${m.expected}`).join(",")} 尝试=${attempts.map((a) => `${a.kind}:${a.placed ? "成交" : a.ret ? "被拒" : "未生效"}`).join(",")} 问题=${problems0495.length}`);
        await closeGangPanels(page);
        saveResult(testInfo);
      });

      await test.step("RN-1127-0496 撤回出价并核对冻结资金", async () => {
        let state = await readGangState(page);
        if (!state?.clan?.id) {
          markRowFailed(testInfo, "RN-1127-0496", "state", "无帮派身份（一次性身份前置未满足），无法撤回出价");
          return;
        }
        let bidsToWithdraw = myBidsOf(state).map((b) => ({
          targetId: b.target, amount: b.amount,
          kind: (state.districts ?? []).some((d) => d.id === b.target) ? "district" : "merchant", from: "existing",
        }));
        if (!bidsToWithdraw.length && observed.placedBid) {
          const bid = observed.placedBid;
          if (myBidsOf(state).some((b) => b.target === bid.targetId)) {
            bidsToWithdraw = [{ targetId: bid.targetId, amount: bid.amount, kind: bid.kind, from: bid.from }];
          }
        }
        if (!bidsToWithdraw.length) {
          // 尝试现场构造有效出价：需 3 成员/权限/窗口/资金（面板最低价真实提交）
          const windows = computeBidWindows(state);
          const districts = state.districts ?? [];
          const candidates = districts.map((d) => {
            const w = windows[d.id] ?? null;
            const target = state.targets?.[d.id] ?? null;
            const min = Number(target?.minimum ?? DISTRICT_MIN[d.level] ?? DISTRICT_MIN[1]);
            return { d, w, target, min };
          }).filter((c) => c.w && c.w.open && c.target && c.d);
          const membersOk = (state.clan.memberCount ?? 0) >= 3;
          const permOk = Boolean(state.me?.perms?.bid);
          const funds = (state.clan.bank ?? 0) + (state.clan.frozen ?? 0);
          const canTry = membersOk && permOk && candidates.length > 0 && funds >= Math.min(...candidates.map((c) => c.min));
          if (!canTry) {
            const why = `有效出价不可构造（一次性身份/前置）：成员=${state.clan.memberCount ?? 0}(需≥3) 竞标权限=${permOk ? "有" : "无"} 开放窗口目标=${candidates.length} 可用资金=${funds}`;
            observed.bid0496 = { skip: why, memberCount: state.clan.memberCount ?? 0, perms: state.me?.perms ?? null, openTargets: candidates.map((c) => c.d.id) };
            markRowFailed(testInfo, "RN-1127-0496", "state", why);
            return;
          }
          const pick = candidates.sort((a, b) => a.d.level - b.d.level)[0];
          const o = await openBidPanelFor(pick.d.id);
          if (!o.ok) {
            markRowFailed(testInfo, "RN-1127-0496", "input", `竞标面板打开失败（menu/option）：${o.reason ?? "unknown"}`);
            return;
          }
          const bp = o.panel ?? await readBidPanel(page);
          if (bp.submitDisabled) {
            markRowFailed(testInfo, "RN-1127-0496", "state", `面板竞标按钮禁用，有效出价不可构造（一次性身份/窗口/资金）：${bp.blockedNote || bp.text.slice(0, 80)}`);
            return;
          }
          const submit = await clickBidSubmitAndConfirm(page, { timeoutMs: 8_000 });
          if (!submit.ok) {
            const fresh = await readGangState(page);
            const w2 = computeBidWindows(fresh ?? state)[pick.d.id];
            if (w2 && w2.open === false) {
              markRowFailed(testInfo, "RN-1127-0496", "state", `竞标窗口在提交时关闭（时段边界）：${w2.blocked ?? "closed"}`);
              return;
            }
            problems0496 = [`place-bid-failed:${submit.reason ?? "unknown"}`];
            summary.rows["RN-1127-0496"] = { status: "executed", expected: "有效出价撤回并返还冻结资金", actual: { problems: problems0496, submit: { reason: submit.reason ?? null, dialog: submit.dialog ?? null } } };
            addStep(testInfo, "RN-1127-0496 撤回出价并核对冻结资金", "failed", `现场出价失败：${submit.reason ?? "unknown"}`);
            await closeGangPanels(page);
            return;
          }
          bidsToWithdraw = [{ targetId: pick.d.id, amount: submit.amount, kind: "district", from: "0496-place" }];
          observed.placeBid0496 = { targetId: pick.d.id, amount: submit.amount, dialog: submit.dialog ?? null, before: briefGang(submit.before), after: briefGang(submit.after) };
          await closeGangPanels(page);
        }
        problems0496 = [];
        const withdrawResults = [];
        let shotBefore = false;
        for (let i = 0; i < bidsToWithdraw.length; i += 1) {
          const held = bidsToWithdraw[i];
          const o = await openBidPanelFor(held.targetId);
          if (!o.ok) {
            const now = await readGangState(page);
            if (!myBidsOf(now).some((b) => b.target === held.targetId)) {
              observed[`settledBeforePanel:${held.targetId}`] = true;
              continue;
            }
            problems0496.push(`panel-open:${held.targetId}:${o.reason ?? "failed"}`);
            continue;
          }
          const bp = o.panel ?? await readBidPanel(page);
          if (!shotBefore) { await shot("07-bid-before-withdraw.png", "撤回前竞标面板（本帮已冻结与撤回按钮）"); shotBefore = true; }
          observed.bidBefore0496 = {
            bids: bidsToWithdraw, panelName: bp.panelName, rows: bp.rows, withdrawText: bp.withdrawText,
            withdrawVisible: bp.withdrawVisible, withdrawDisabled: bp.withdrawDisabled, blockedNote: bp.blockedNote,
          };
          if (!(held.amount > 0)) problems0496.push(`held-amount:${held.targetId}:${held.amount}`);
          const w = await clickWithdrawAndConfirm(page, { targetId: held.targetId, timeoutMs: 10_000 });
          if (!w.ok) {
            const fresh = await readGangState(page);
            const win = computeBidWindows(fresh ?? state)[held.targetId];
            if (w.reason === "withdraw-disabled" && win && win.open === false) {
              markRowFailed(testInfo, "RN-1127-0496", "state", `撤回时竞标窗口已关闭（时段边界）：${win.blocked ?? "closed"}`);
              return;
            }
            problems0496.push(`withdraw:${held.targetId}:${w.reason ?? "failed"}`);
            withdrawResults.push({ targetId: held.targetId, ok: false, reason: w.reason ?? "failed" });
            await closeGangPanels(page);
            continue;
          }
          const before = w.before; const after = w.after; const beforeBid = w.beforeBid;
          const amount = Number(beforeBid?.amount ?? held.amount);
          const dBank = (after?.clan?.bank ?? 0) - (before?.clan?.bank ?? 0);
          const dFrozen = ((after?.clan?.frozen ?? 0) + (after?.realmFrozen ?? 0)) - ((before?.clan?.frozen ?? 0) + (before?.realmFrozen ?? 0));
          const still = myBidsOf(after).some((b) => b.target === held.targetId);
          if (still) problems0496.push(`bid-still-present:${held.targetId}`);
          if (dBank !== amount) problems0496.push(`bank-not-refunded:${held.targetId}:${dBank}!=${amount}`);
          if (dFrozen !== -amount) problems0496.push(`frozen-not-released:${held.targetId}:${dFrozen}!=-${amount}`);
          const totalBefore = (before?.clan?.bank ?? 0) + (before?.clan?.frozen ?? 0) + (before?.realmFrozen ?? 0);
          const totalAfter = (after?.clan?.bank ?? 0) + (after?.clan?.frozen ?? 0) + (after?.realmFrozen ?? 0);
          if (totalBefore !== totalAfter) problems0496.push(`total-not-conserved:${held.targetId}:${totalBefore}->${totalAfter}`);
          withdrawResults.push({ targetId: held.targetId, ok: true, amount, deltaBank: dBank, deltaFrozen: dFrozen, totalBefore, totalAfter, dialog: w.dialog ?? null });
          await closeGangPanels(page);
        }
        const finalState = await readGangState(page);
        const remaining = myBidsOf(finalState).map((b) => `${b.target}:${b.amount}`);
        if (remaining.length) problems0496.push(`remaining-bids:${remaining.join(",")}`);
        if (withdrawResults.some((r) => r.ok)) await shot("08-bid-withdrawn.png", "撤回出价后（冻结返还）");
        else await shot("08-bid-withdraw-failed.png", "撤回出价未完成现场");
        observed.bidAfter0496 = { results: withdrawResults, remaining, final: briefGang(finalState) };
        summary.rows["RN-1127-0496"] = {
          status: "executed",
          expected: "有效出价撤回后冻结资金全额返还、出价记录清空、金库+冻结总额守恒",
          actual: { before: observed.bidBefore0496 ?? null, after: observed.bidAfter0496, problems: problems0496 },
        };
        addStep(testInfo, "RN-1127-0496 撤回出价并核对冻结资金", problems0496.length === 0 ? "passed" : "failed",
          `撤标=${withdrawResults.map((r) => `${r.targetId}:${r.ok ? "已撤回" : "失败"}`).join(",") || "无"} 余额=${observed.bidAfter0496.final} 问题=${problems0496.length}`);
        saveResult(testInfo);
      });

      // 统一硬断言（对应 assert.json，按 // A* 行号同步）
      expect(problems0494, "0494 帮派面板入口/建帮入帮/帮库存款应完成且资金守恒").toEqual([]); // A1
      expect(problems0495, "0495 告示与竞标面板、20万/30万/50万最低出价与无地一级区起步核对应通过且尝试不误扣").toEqual([]); // A2
      expect(problems0496, "0496 有效出价撤回后冻结资金应全额返还且总资金守恒").toEqual([]); // A3
      const skippedRows = Object.keys(summary.rows).filter((id) => summary.rows[id]?.status !== "executed");
      if (skippedRows.length > 0) {
        const detail = skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "?"}:${summary.rows[id]?.reason ?? "?"}`).join("；");
        addStep(testInfo, "Z 行级缺口", "failed", `前置未满足(state): 部分行未执行（${detail}）`);
      }
      expect(skippedRows, "三行业务均应执行（不允许跳过冒充通过）").toEqual([]); // A4
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      expect(badShots.map((s) => s.name), "证据截图缺失或过小").toEqual([]); // A5
    } finally {
      try {
        await closeGangPanels(page).catch(() => undefined);
        summary.cleanup = {
          ...(summary.cleanup ?? {}),
          createdGang: summary.cleanup?.createdGang ?? null,
          deposit: observed.deposit0494?.expectedAmount ? { expectedAmount: observed.deposit0494.expectedAmount, note: "帮库转入不可退回玩家账户（产品规则）" } : null,
          frozenBid: observed.bidAfter0496?.remaining?.length === 0 ? "已撤回返还" : (observed.placedBid || observed.bidBefore0496 ? "可能残留冻结（未完成撤回，窗口关闭/失败）" : "无"),
          note: "GM deposit 仅用于开户+存款 setup；建帮费/帮库转入为不可逆产品状态，已记录 summary.gm/observed；未改产品",
        };
        await shot("09-restored.png", "收尾状态（面板已关闭）").catch(() => undefined);
      } catch { /* cleanup best-effort */ }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }
  });
});
