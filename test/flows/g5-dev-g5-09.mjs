/**
 * g5-dev-g5-09：ROW-319（浏览器禁存储时的表现 / 刷新后现金存款背包逐项对账 / 进行中洗钱刷新后批次保留）
 * 专属能力 flow（DEV-G5-09 独占）。
 *
 * 产品源码（D:\codes\redname @ c911bce52c，只读）：
 *   - 禁存储：`main.ts:333-336`（启动阶段 `const local = window.localStorage; const soloStorage = soloSlotStorage(local, slot)`）；
 *     `ui/soloSaveSession.ts:21+ bindSoloSaveSession`（监听 soloSaveState；failed/stale 弹「重试写入/重新读取存档/回退已保存位置」对话框，
 *     backdrop `.fatal` role=presentation）；`ui/panels/servers.ts:574-605 mainMenu` 面板。
 *   - 单机刷新/主菜单：`main.ts:1138-1149,1462`；`ui/panels/servers.ts:104-116,1152-1172`；`ui/boot.ts:18-27 showHome`；
 *     `core/game.ts:492-520,802,842`；`core/soloSave.ts:4-89`。
 *   - 洗钱台一轮：`core/systems/base/laundering.ts:114-155,185-205`（loadLaunder/setLaunderActive/tickDesk/settle/takeClean→creditDeskBalance→deposit）；
 *     `core/systems/base/index.ts:1084-1098 base.launder/base.launderActive/base.takeClean`（commandBench 校验 ownBuilding+enterableBuilding ≤6m）。
 *   - 购买：`core/systems/economy/index.ts:108 economy.buy` → `shops.ts:281-329 buyFromShop`；单机非 hosted：blackmarket 不受 lennyCounterBlock 限制
 *     （`economy/shared.ts:77-79`）；`shopCatalog("blackmarket")` 恒含全部 ammo（`shops.ts:106-144`）；`items-weapons.json` pistol_ammo_1 price=2。
 *   - 莱尼代洗批次：`core/systems/economy/portableLaundering.ts:54-108 lennyLaunderStatus`（remaining/total/credited/progress/nextCreditSec/totalRemainingSec；
 *     字典 `shared/dictionaries/realm-economy-rules.json laundering.lennySlot{cap:100000,ratePerSec:60,slice:10000,cleanRatio:0.5}`）；
 *     `:125-155 loadLaunderer`（`economy.loadLaunderer`；`laundererAccess` 单机仅校验角色可操作，不校验位置；需 bankOpen、无已有批次、amount≤cap、cash≥amount；
 *     本地批次 `{id,total,credited:0,remaining,progress:0,damaged:false}` 写 `p.lenny.launder`）；`:165-215 tickPortableLaunder`（单机按服务小时推进，每满 slice 结算入账）。
 *   - 洗钱界面：`ui/panels/econ.ts:54-58 registerPanel("launderer")`（标题「莱尼洗钱」）；`ui/panels/bank.ts:228-266` 莱尼菜单（仅 lennyStart>0 才显示「洗钱」项）；
 *     面板可由产品事件 `g.bus.emit("openPanel",{panel:"launderer"})` 打开（与 escMenu 同一 openPanel 总线路径）。
 *
 * 约束：0513 只记录页面表现/提示原文/存档是否保留，不判产品通过或失败；0514/0515 在隔离 incognito solo slot b09_319 内 GM setup+产品命令；
 *       不写死坐标（站位复用 G5-06 standAtOwnBuilding/prepareCityLootStand）；等待全部 pollUntil。
 */
import { pollUntil } from "./poll.mjs";
import { openIsolatedGame, closeIsolated } from "./b02-dev-b02-01.mjs";
import { soloGameUrl } from "./b09-dev-b09-06.mjs";
import { actGame } from "./b08-dev-b08-02.mjs";
import { readLaunderState, setupSoloLaunder, flushSoloSave } from "./g5-dev-g5-06.mjs";
import { readSoloFullSnapshot, diffSoloSnapshots } from "./g5-dev-g5-08.mjs";

export { flushSoloSave };
export { closeIsolated as closeStorageContext, openIsolatedGame };

/** 莱尼代洗字典常量（只读自 shared/dictionaries/realm-economy-rules.json laundering.lennySlot）。 */
export const LENNY_SLOT = { cap: 100000, ratePerSec: 60, slice: 10000, cleanRatio: 0.5 };

/** 读取页面异常（pageerror/console error）监听结果。 */
export function attachStorageErrorCollectors(page) {
  const errors = { pageErrors: [], consoleErrors: [], failedRequests: [] };
  page.on("pageerror", (err) => {
    const msg = String(err?.message ?? err ?? "").slice(0, 240);
    if (msg && errors.pageErrors.length < 20) errors.pageErrors.push(msg);
  });
  page.on("console", (msg) => {
    try {
      if (msg.type() !== "error") return;
      const text = String(msg.text() ?? "").slice(0, 240);
      if (text && errors.consoleErrors.length < 20) errors.consoleErrors.push(text);
    } catch { /* ignore */ }
  });
  page.on("requestfailed", (req) => {
    const u = String(req?.url?.() ?? "").slice(0, 160);
    if (u && errors.failedRequests.length < 10) errors.failedRequests.push(u);
  });
  return errors;
}

/** 打开「浏览器禁用本地存储」隔离页（addInitScript 让 window.localStorage/sessionStorage getter 抛 SecurityError）。 */
export async function openStorageBlockedGame(browser, { slot = "b09_319_nostorage", timeoutMs = 45_000, settleMs = 600 } = {}) {
  const url = soloGameUrl(slot);
  let context = null;
  let page = null;
  let errors = { pageErrors: [], consoleErrors: [], failedRequests: [] };
  try {
    context = await browser.newContext({
      viewport: { width: 1440, height: 810 },
      deviceScaleFactor: 1,
      locale: "zh-CN",
      reducedMotion: "no-preference",
    });
    await context.addInitScript(() => {
      const deny = (prop) => {
        const err = new DOMException(`${prop} is disabled by browser settings (storage blocked)`, "SecurityError");
        Object.defineProperty(window, prop, {
          configurable: true,
          enumerable: true,
          get() { throw err; },
          set() { throw err; },
        });
      };
      try { deny("localStorage"); } catch { /* ignore */ }
      try { deny("sessionStorage"); } catch { /* ignore */ }
      try {
        for (const fn of ["getItem", "setItem", "removeItem", "clear", "key"]) {
          const orig = Storage.prototype[fn];
          if (typeof orig !== "function") continue;
          Storage.prototype[fn] = function blockedStorageMethod() {
            throw new DOMException(`Storage.${fn} is disabled by browser settings (storage blocked)`, "SecurityError");
          };
        }
      } catch { /* ignore */ }
    });
    page = await context.newPage();
    await page.bringToFront().catch(() => undefined);
    errors = attachStorageErrorCollectors(page);
    let gotoError = null;
    try {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
    } catch (e) {
      gotoError = String(e?.message ?? e).slice(0, 180);
    }
    if (settleMs > 0) await page.waitForTimeout(settleMs);
    return { ok: Boolean(page), context, page, url, errors, gotoError };
  } catch (e) {
    if (context) await context.close().catch(() => undefined);
    return { ok: false, context: null, page: null, url, errors, gotoError: String(e?.message ?? e).slice(0, 180) };
  }
}

/** 读禁存储页面状态（DOM/游戏/loading/提示原文/存储可读性/存档键）。 */
export async function readStorageBlockedState(page, errors = null) {
  const dom = await page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      if (el.hidden === true) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const bodyText = tx(document.body).slice(0, 400);
    const panel = [...document.querySelectorAll('#ui .panel[data-panel="mainMenu"]')].find(vis) ?? null;
    const view = [...document.querySelectorAll('[data-rn-component="main-menu-view"]')].find(vis) ?? null;
    const runBtn = panel ? [...panel.querySelectorAll(".rn-pc-main-menu-run-btn, [data-role='run']")].find(vis) ?? null : null;
    const loadEl = document.querySelector('[data-rn-component="loading-screen"]');
    const loadingVisible = Boolean(loadEl && loadEl.hidden !== true && vis(loadEl));
    const fatalEl = [...document.querySelectorAll(".fatal, .rn-pc-fatal, [role='alert'], .rn-pc-loading-status")].find(vis) ?? null;
    const toasts = [...document.querySelectorAll(".hud-toasts > *, .hud-toast, .toast")].filter(vis).map((e) => tx(e)).filter(Boolean).slice(-6);
    const dialogEl = [...document.querySelectorAll("[role='dialog'], .rn-pc-dialog, .rn-pc-service-notice-modal")].find(vis) ?? null;
    let storageProbe = { localReadable: null, localError: null, sessionReadable: null, sessionError: null, savedKeys: [], saveReadError: null };
    try {
      const ls = window.localStorage;
      void ls.length;
      storageProbe.localReadable = true;
    } catch (e) {
      storageProbe.localReadable = false;
      storageProbe.localError = String(`${e?.name ?? "Error"}: ${e?.message ?? e}`).slice(0, 200);
    }
    try {
      const ss = window.sessionStorage;
      void ss.length;
      storageProbe.sessionReadable = true;
    } catch (e) {
      storageProbe.sessionReadable = false;
      storageProbe.sessionError = String(`${e?.name ?? "Error"}: ${e?.message ?? e}`).slice(0, 200);
    }
    if (storageProbe.localReadable === true) {
      try {
        for (let i = 0; i < window.localStorage.length; i += 1) {
          const k = window.localStorage.key(i);
          if (k) storageProbe.savedKeys.push(k);
        }
      } catch (e) {
        storageProbe.saveReadError = String(e?.message ?? e).slice(0, 160);
      }
    }
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const panels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel);
    return {
      href: String(location.href || ""),
      readyState: document.readyState,
      bodyText,
      bodyLen: String(document.body?.innerText || "").length,
      htmlLen: String(document.documentElement?.outerHTML || "").length,
      canvasCount: document.querySelectorAll("canvas").length,
      panelOpen: Boolean(panel),
      viewVisible: Boolean(view),
      runBtn: runBtn ? { present: true, text: tx(runBtn).slice(0, 40), disabled: runBtn.disabled === true } : { present: false, text: "", disabled: null },
      loadingVisible,
      loadingPresent: Boolean(loadEl),
      fatalText: fatalEl ? tx(fatalEl).slice(0, 200) : "",
      dialogText: dialogEl ? tx(dialogEl).slice(0, 200) : "",
      toasts,
      panels,
      hasGame: Boolean(g),
      hasServer: Boolean(g?.hasServer),
      locId: g?.loc?.def?.id ?? null,
      storageProbe,
    };
  }).catch((e) => ({
    href: "", readyState: "eval-error", bodyText: "", bodyLen: 0, htmlLen: 0, canvasCount: 0, panelOpen: false, viewVisible: false,
    runBtn: { present: false, text: "", disabled: null }, loadingVisible: false, loadingPresent: false, fatalText: "", dialogText: "",
    toasts: [], panels: [], hasGame: false, hasServer: false, locId: null,
    storageProbe: { localReadable: null, localError: `eval-error:${String(e?.message ?? e).slice(0, 120)}`, sessionReadable: null, sessionError: null, savedKeys: [], saveReadError: null },
  }));
  const promptText = dom.fatalText || dom.dialogText || (dom.toasts ?? [].join(" | ")) || (errors?.pageErrors ?? [])[0] || (errors?.consoleErrors ?? [])[0] || "";
  return {
    ...dom,
    pageErrors: errors?.pageErrors ?? [],
    consoleErrors: errors?.consoleErrors ?? [],
    promptText: String(promptText).slice(0, 240),
    promptSource: dom.fatalText ? "fatal-ui" : dom.dialogText ? "dialog-ui" : (dom.toasts ?? []).length ? "toast-ui" : (errors?.pageErrors ?? []).length ? "pageerror" : (errors?.consoleErrors ?? []).length ? "console-error" : "none",
  };
}

/** 多次采样禁存储页面（取信息最丰富的样本 + 最终样本），用于首开/刷新后观测。 */
export async function observeStorageBlocked(page, errors = null, { windowMs = 7_000, pollMs = 500 } = {}) {
  const t0 = Date.now();
  let best = null;
  let samples = 0;
  let last = null;
  while (Date.now() - t0 < windowMs) {
    const cur = await readStorageBlockedState(page, errors);
    samples += 1;
    last = cur;
    const score = (s) => (s ? (s.hasGame ? 4 : 0) + (s.panelOpen ? 4 : 0) + (s.promptText ? 3 : 0) + (s.loadingVisible ? 1 : 0) + (s.bodyLen > 0 ? 1 : 0) : 0);
    if (!best || score(cur) > score(best)) best = cur;
    if (cur.hasGame && cur.panelOpen) break;
    if (cur.promptText && cur.pageErrors.length > 0 && samples >= 3) break;
    await page.waitForTimeout(pollMs);
  }
  return { ok: Boolean(last), samples, ms: Date.now() - t0, best: best ?? last, final: last };
}

/** 禁存储页尝试「打开游戏并建角」：若主菜单/出发入口出现则真实点击；否则记录入口未出现。 */
export async function tryBuildCharacterOnBlocked(page, errors = null, { timeoutMs = 12_000 } = {}) {
  const before = await readStorageBlockedState(page, errors);
  const out = { attempted: false, clicked: false, reason: null, before, after: null };
  if (!before.runBtn?.present) {
    out.reason = `页面未出现主菜单/出发入口（panelOpen=${before.panelOpen} hasGame=${before.hasGame} loading=${before.loadingVisible} prompt=${before.promptText || "无"}）`;
    out.after = before;
    return out;
  }
  out.attempted = true;
  let err = null;
  try {
    const btn = page.locator('#ui .panel[data-panel="mainMenu"] .rn-pc-main-menu-run-btn, #ui .panel[data-panel="mainMenu"] [data-role="run"]').first();
    await btn.waitFor({ state: "visible", timeout: 4_000 });
    await btn.click({ timeout: 4_000 });
  } catch (e) {
    err = String(e?.message ?? e).slice(0, 140);
  }
  if (err) { out.reason = `出发点击失败:${err}`; out.after = await readStorageBlockedState(page, errors); return out; }
  out.clicked = true;
  const t0 = Date.now();
  let last = before;
  while (Date.now() - t0 < timeoutMs) {
    last = await readStorageBlockedState(page, errors);
    if (last.hasServer || last.locId || last.promptText) break;
    await page.waitForTimeout(400);
  }
  out.after = last;
  return out;
}

/** 0514 购买：产品命令 economy.buy 黑市手枪弹药 qty 发（价格 2=items-weapons.json pistol_ammo_1.price）。 */
export async function buyAmmoForReconcile(page, { qty = 3, why = "ROW-319-buy" } = {}) {
  const out = { ok: false, ret: null, error: null, before: null, after: null };
  const before = await readSoloFullSnapshot(page);
  if (!before?.ok) { out.error = "snapshot-before-unavailable"; return out; }
  const cash0 = before.wallet.cash;
  const ammo0 = before.ammo.totalAmmo;
  const r = await actGame(page, "economy.buy", { shop: "blackmarket", entry: { kind: "item", id: "pistol_ammo_1", price: 2 }, qty });
  out.ret = r.ret ?? null; out.error = r.error ?? null;
  if (!r.ok) { out.error = out.error || `economy-buy-rejected:${r.ret ?? "unknown"}`; return out; }
  const hit = await pollUntil(() => readSoloFullSnapshot(page), (s) => Boolean(s?.ok && s.wallet.cash <= cash0 - 2 * qty && s.ammo.totalAmmo >= ammo0 + qty), { timeoutMs: 4_500, pollMs: 160, label: why, log: false });
  out.after = hit.value ?? await readSoloFullSnapshot(page);
  out.before = { cash: cash0, deposit: before.wallet.deposit, ammo: ammo0 };
  out.ok = hit.ok === true;
  if (!out.ok) out.error = `buy-not-applied(ret=${out.ret ?? "无"} cash=${out.after?.wallet?.cash ?? "无"} ammo=${out.after?.ammo?.totalAmmo ?? "无"})`;
  return out;
}

/** 0514 前置：隔离单机 slot 内完成一轮洗钱（setupSoloLaunder→base.takeClean→关台）+ 购买（economy.buy 黑市弹药）。 */
export async function prepareLaunderRoundForRefresh(page, { testInfo = null, buyQty = 3 } = {}) {
  const out = { ok: false, stage: "setup", reason: null, phases: [], uid: null, benchUid: null, settlementId: null, setup: null, takeClean: null, off: null, buy: null, after: null };
  const rec = (phase, ok, detail = null) => { out.phases.push({ name: phase, ok: Boolean(ok), detail }); };
  const setup = await setupSoloLaunder(page, { testInfo });
  out.setup = { ok: setup.ok, stage: setup.stage, reason: setup.reason ?? null, uid: setup.uid, benchUid: setup.benchUid, settlementId: setup.settlementId, phases: setup.phases, gm: setup.gm, advance: setup.advance ?? null, stand: setup.stand ?? null };
  if (!setup.ok) {
    out.stage = setup.stage === "input" ? "input" : (setup.stage === "scene" ? "scene" : "state");
    out.reason = `setupSoloLaunder-failed(${setup.stage}:${setup.reason ?? "unknown"})`;
    return out;
  }
  out.uid = setup.uid; out.benchUid = setup.benchUid; out.settlementId = setup.settlementId;
  const st0 = await readLaunderState(page);
  const bench0 = ((st0.buildings ?? []).find((x) => x.uid === out.uid)?.benches ?? []).find((bb) => bb.uid === out.benchUid) ?? null;
  const dep0 = st0.wallet?.deposit ?? 0;
  const clean0 = bench0?.clean ?? 0;
  if (!(clean0 > 0)) { out.stage = "state"; out.reason = `no-clean-to-take(clean=${clean0})`; return out; }
  const take = await actGame(page, "base.takeClean", { uid: out.uid, bench: out.benchUid });
  out.takeClean = { ok: take.ok, ret: take.ret ?? null, error: take.error ?? null, cleanBefore: clean0, depositBefore: dep0 };
  rec("base.takeClean（洗钱完成入账）", take.ok, { ret: take.ret, error: take.error, clean0, dep0 });
  if (!take.ok) { out.stage = "input"; out.reason = `take-clean-rejected:${take.ret ?? take.error ?? "unknown"}`; return out; }
  const takeHit = await pollUntil(() => readLaunderState(page), (s) => {
    const bk = ((s?.buildings ?? []).find((x) => x.uid === out.uid)?.benches ?? []).find((bb) => bb.uid === out.benchUid);
    return Boolean(bk && (bk.clean ?? 0) === 0 && (s?.wallet?.deposit ?? 0) >= dep0 + clean0 - 2);
  }, { timeoutMs: 5_000, pollMs: 160, label: "ROW-319-take-clean", log: false });
  rec("takeClean 生效（bench.clean=0，存款增加）", takeHit.ok === true, { cleanAfter: takeHit.value ? (((takeHit.value.buildings ?? []).find((x) => x.uid === out.uid)?.benches ?? []).find((bb) => bb.uid === out.benchUid)?.clean ?? null) : null, depositAfter: takeHit.value?.wallet?.deposit ?? null });
  if (!takeHit.ok) { out.stage = "state"; out.reason = `take-clean-not-applied(ret=${take.ret ?? "无"} deposit=${dep0})`; return out; }
  const off = await actGame(page, "base.launderActive", { uid: out.uid, bench: out.benchUid, active: false });
  const offHit = await pollUntil(() => readLaunderState(page), (s) => {
    const bk = ((s?.buildings ?? []).find((x) => x.uid === out.uid)?.benches ?? []).find((bb) => bb.uid === out.benchUid);
    return Boolean(bk && bk.active !== true);
  }, { timeoutMs: 3_500, pollMs: 160, label: "ROW-319-launder-off", log: false });
  out.off = { ok: off.ok && offHit.ok === true, ret: off.ret ?? null, error: off.error ?? null };
  rec("base.launderActive false（停台，完成一轮）", out.off.ok, { ret: off.ret, error: off.error });
  if (!out.off.ok) { out.stage = "input"; out.reason = `launder-off-failed:${off.ret ?? off.error ?? "unknown"}`; return out; }
  const buy = await buyAmmoForReconcile(page, { qty: buyQty });
  out.buy = { ok: buy.ok, ret: buy.ret, error: buy.error, before: buy.before, after: buy.after ? { cash: buy.after.wallet.cash, deposit: buy.after.wallet.deposit, ammo: buy.after.ammo.totalAmmo } : null };
  rec(`economy.buy 黑市手枪弹药 x${buyQty}（购买）`, buy.ok, { ret: buy.ret, error: buy.error });
  if (!buy.ok) { out.stage = "state"; out.reason = `purchase-failed:${buy.error ?? "unknown"}`; return out; }
  const endLaunder = await readLaunderState(page);
  out.after = { launder: endLaunder, snapshot: await readSoloFullSnapshot(page) };
  out.ok = true; out.stage = "done"; out.reason = null;
  return out;
}

/** 读对账快照：全量快照 + 洗钱台状态（bench 字段/建筑现金/钱包）。 */
export async function readReconcileState(page) {
  const [snap, launder] = await Promise.all([readSoloFullSnapshot(page), readLaunderState(page)]);
  return { ok: Boolean(snap?.ok), snapshot: snap, launder };
}

/** 对比刷新前后对账快照（字段逐项 same/delta + noDoubleBookkeeping）。 */
export function diffReconcileStates(before, after) {
  if (!before?.snapshot?.ok || !after?.snapshot?.ok) return { ok: false, reason: "missing-snapshot" };
  const base = diffSoloSnapshots(before.snapshot, after.snapshot);
  const pickBench = (st) => {
    const all = [];
    for (const b of (st?.launder?.buildings ?? [])) {
      for (const bk of (b.benches ?? [])) {
        all.push({ buildingUid: b.uid, uid: bk.uid, item: bk.item, dirty: bk.dirty, clean: bk.clean, active: bk.active, cableCut: bk.cableCut });
      }
    }
    return all;
  };
  const benchBefore = pickBench(before.launder);
  const benchAfter = pickBench(after.launder);
  const benchSame = JSON.stringify(benchBefore) === JSON.stringify(benchAfter);
  const fields = {
    ...base.fields,
    benches: { before: benchBefore, after: benchAfter },
    buildingCash: {
      before: ((before.launder?.buildings ?? []).map((b) => ({ uid: b.uid, cash: b.cash }))),
      after: ((after.launder?.buildings ?? []).map((b) => ({ uid: b.uid, cash: b.cash }))),
    },
  };
  const diff = {
    ...base.diff,
    benches: { before: benchBefore, after: benchAfter, same: benchSame },
    buildingCash: { before: fields.buildingCash.before, after: fields.buildingCash.after, same: JSON.stringify(fields.buildingCash.before) === JSON.stringify(fields.buildingCash.after) },
  };
  const same = { ...base.same, bench: benchSame, buildingCash: diff.buildingCash.same };
  const noDoubleBookkeeping = base.noDoubleBookkeeping && benchSame && diff.buildingCash.same;
  return { ok: true, bagDiff: base.bagDiff, fields, diff, same, noDoubleBookkeeping, delta: base.delta, loc: base.loc };
}

/** 读莱尼代洗批次与推算剩余时间（单机字段 + 字典常量 ratePerSec=60 / slice=10000）。 */
export function readLennyBatch(page) {
  return page.evaluate((dict) => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    if (!g) return { ok: false, reason: "game-not-ready", present: false, batch: null, derived: null };
    const p = g.p ?? null;
    if (!p) return { ok: false, reason: "player-missing", present: false, batch: null, derived: null };
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
    const raw = p.lenny?.launder ?? null;
    const batch = raw ? {
      id: raw.id ?? null, total: num(raw.total), credited: num(raw.credited), remaining: num(raw.remaining),
      progress: num(raw.progress), damaged: raw.damaged === true, startedAtMs: num(raw.startedAtMs),
    } : null;
    const present = Boolean(batch && (batch.remaining ?? 0) > 0);
    let derived = null;
    if (present) {
      const slice = Math.max(0, Number(dict.slice) || 10000);
      const rate = Math.max(1, Number(dict.ratePerSec) || 60);
      const remaining = Math.max(0, Number(batch.remaining) || 0);
      const progress = Math.max(0, Number(batch.progress) || 0);
      const leftInSlice = Math.max(1, Math.min(remaining, slice - progress));
      derived = {
        remainingSec: Math.ceil(remaining / rate),
        nextSliceSec: Math.ceil(leftInSlice / rate),
        expectedCleanRemaining: Math.floor(remaining * (Number(dict.cleanRatio) || 0.5)),
        ratePerSec: rate, slice,
      };
    }
    return {
      ok: true,
      remote: Boolean(g.remote),
      hasServer: Boolean(g.hasServer),
      locId: g.loc?.def?.id ?? null,
      identity: p.identity ?? null,
      bankOpen: p.bankOpen === true,
      cash: num(p.cash), deposit: num(p.deposit),
      clockH: num(g.clockH),
      lennyStashCash: num(p.lenny?.cash) ?? 0,
      present, batch, derived,
      href: String(location.href || ""),
    };
  }, LENNY_SLOT).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), present: false, batch: null, derived: null }));
}

/** 0515 前置：构造进行中的莱尼代洗批次（economy.loadLaunderer；单机 laundererAccess 不校验位置，需 bankOpen+cash）。 */
export async function loadLennyBatch(page, { amount = 30000, timeoutMs = 5_000 } = {}) {
  const out = { ok: false, stage: "command", reason: null, command: null, before: null, batch: null };
  const before = await readLennyBatch(page);
  out.before = before;
  if (!before?.ok) { out.reason = "state-unreadable"; return out; }
  if (before.remote) { out.reason = "not-solo-page"; return out; }
  if (before.present) { out.stage = "state"; out.reason = "batch-already-active"; out.batch = before; return out; }
  const r = await actGame(page, "economy.loadLaunderer", { amount });
  out.command = { ok: r.ok, ret: r.ret ?? null, error: r.error ?? null };
  if (!r.ok) { out.stage = "state"; out.reason = `loadLaunderer-rejected:${r.ret ?? r.error ?? "unknown"}`; return out; }
  const hit = await pollUntil(() => readLennyBatch(page), (s) => Boolean(s?.ok && s.present && s.batch && s.batch.total === amount), { timeoutMs, pollMs: 180, label: "ROW-319-lenny-batch", log: false });
  out.batch = hit.value ?? await readLennyBatch(page);
  out.ok = hit.ok === true && out.batch?.present === true;
  out.stage = out.ok ? "done" : "state";
  out.reason = out.ok ? null : `batch-not-active(total=${out.batch?.batch?.total ?? "无"} remaining=${out.batch?.batch?.remaining ?? "无"})`;
  return out;
}

/** 读洗钱界面面板（panel "launderer"）DOM 原文与控件。 */
export function readLaundererPanel(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      if (el.hidden === true) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const panel = [...document.querySelectorAll('#ui .panel[data-panel="launderer"]')].find(vis) ?? null;
    const panels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel);
    const toasts = [...document.querySelectorAll(".hud-toasts > *, .hud-toast, .toast")].filter(vis).map((e) => tx(e)).filter(Boolean).slice(-6);
    const fatalEl = [...document.querySelectorAll(".fatal, .rn-pc-fatal, .rn-pc-loading-status[role=alert]")].find(vis) ?? null;
    const buttons = panel ? [...panel.querySelectorAll("button")].filter(vis).map((b) => ({ text: tx(b).slice(0, 40), disabled: b.disabled === true || b.getAttribute("aria-disabled") === "true" })).slice(0, 12) : [];
    const inputs = panel ? [...panel.querySelectorAll("input")].filter(vis).map((i) => ({ type: i.type || "", value: String(i.value || "").slice(0, 20), placeholder: i.getAttribute("placeholder") || "" })).slice(0, 8) : [];
    const text = panel ? tx(panel) : "";
    const numbers = (text.match(/\$[\d,]+|\d{1,2}:\d{2}(?::\d{2})?/g) ?? []).slice(0, 16);
    return {
      visible: Boolean(panel && vis(panel)),
      panels,
      title: tx(panel?.querySelector(".rn-pc-screen-title, h1, h2, h3, .rn-pc-launderer-title")).slice(0, 60),
      text: text.slice(0, 500),
      numbers,
      buttons,
      inputs,
      toasts,
      fatalText: fatalEl ? tx(fatalEl).slice(0, 140) : "",
    };
  }).catch((e) => ({ visible: false, panels: [], title: "", text: "", numbers: [], buttons: [], inputs: [], toasts: [], fatalText: "", error: String(e?.message ?? e).slice(0, 140) }));
}

/** 0515 步骤 3：尝试打开洗钱界面并读原文（产品事件 openPanel{panel:"launderer"}；单机莱尼菜单需 lennyStart>0 才显示「洗钱」项）。 */
export async function tryOpenLaundererPanel(page, { timeoutMs = 4_000 } = {}) {
  const out = { ok: false, via: "bus-openPanel", emit: null, panel: null, reason: null };
  const emit = await page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    if (!g?.bus?.emit) return { ok: false, reason: "no-bus" };
    try {
      g.bus.emit("openPanel", { panel: "launderer" });
      return { ok: true, reason: null };
    } catch (e) {
      return { ok: false, reason: String(e?.message ?? e).slice(0, 140) };
    }
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  out.emit = emit;
  if (!emit.ok) { out.reason = `emit-failed:${emit.reason ?? "unknown"}`; out.panel = await readLaundererPanel(page); return out; }
  const hit = await pollUntil(() => readLaundererPanel(page), (s) => Boolean(s?.visible), { timeoutMs, pollMs: 160, label: "ROW-319-launderer-panel", log: false });
  out.panel = hit.value ?? await readLaundererPanel(page);
  out.ok = hit.ok === true && out.panel?.visible === true;
  out.reason = out.ok ? null : `launderer-panel-not-open(panels=${(out.panel?.panels ?? []).join("/") || "无"} toasts=${(out.panel?.toasts ?? []).join(" | ") || "无"})`;
  return out;
}

export default {
  LENNY_SLOT,
  attachStorageErrorCollectors,
  openStorageBlockedGame,
  readStorageBlockedState,
  observeStorageBlocked,
  tryBuildCharacterOnBlocked,
  buyAmmoForReconcile,
  prepareLaunderRoundForRefresh,
  readReconcileState,
  diffReconcileStates,
  readLennyBatch,
  loadLennyBatch,
  readLaundererPanel,
  tryOpenLaundererPanel,
  closeStorageContext: closeIsolated,
  openIsolatedGame,
  flushSoloSave,
};
