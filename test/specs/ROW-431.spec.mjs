/**
 * ROW-431 RN-1127-0568~0570｜单机ESC菜单可用项完整 / ESC菜单打开与关闭流程 / 单机队伍置灰且帮派入口可用
 * 一句话目的：在隔离单机档（?backend=local 独立 slot）进入火烈鸟礁，真实按 ESC 打开菜单：核对单机可用项（含当前新增商城、玩法指南，队伍置灰）、
 *             ESC 打开→关闭→再打开流程，以及队伍置灰且帮派入口可打开并关闭。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 隔离单机环境：browser.newContext（openIsolatedGame，空 localStorage）+ `?backend=local&slot=b09_431&pcUi=pc`（桌面默认 UI 为 mobile：ui-shared/pcUiScheme.ts:6,81-83；带 pcUi=pc 才渲染 PC 主菜单/ESC 菜单 DOM；本地后端，accountMenu=g.remote=false）；
 *     主菜单「出发」→ joinFreshServer 首次到达红名号 → 产品命令 travel.go 到 motel（单人常规场景：非监狱/非被捕）；
 *   - 入口与规则源码：ESC 在单机经 mainMenu→escMenu 转交（`render/input.ts:953-959` + `servers.ts` render）；
 *     `ui/panels/escMenu.ts:49-60` ESC_ENTRIES（authority/skins/mall/shipments/land/party/clan/mail/codex/settings/exit），
 *     `:84-95` escEntryReason：单机 accountMenu=false 按 offline 判定（party.offline=false → 「仅联机可用」；其余 offline=true；被捕才按 greyWhenArrested）；
 *     视图 DOM `ui-components/web/navigation/esc-menu-view/index.ts:122,334`：`button.rn-pc-em-item[data-esc]`、`aria-disabled`、`.rn-pc-em-reason`；
 *   - 口径（按最新源码重写，旧 CSV 差异记 limitations，不放宽断言）：CSV 0568 列「红名热度、外观定制、黑市货源、土地所有权、帮派、邮件、图鉴、设置、退出可用；队伍置灰」；
 *     当前源码另有「商城」（mall，offline=true 可开）且「图鉴」更名/实现为「玩法指南」（codex）；按当前源码断言可用项 = 除队伍外全部 ESC_ENTRIES（含商城/玩法指南），队伍 disabled 且原因含「仅联机」；
 *   - 菜单/面板用真实 Escape 键与 locator 点击；关闭面板统一 closeAllVisiblePanels（真实 Esc 优先，止于面板清空避免多按重开）；
 *   - 等待 pollUntil 产品状态（ESC 菜单视图/面板可见/关闭后无面板），固定 sleep 仅按键防抖（≤360ms）；
 *   - 硬断言只读产品运行态/DOM：菜单条目 id/disabled/reason、面板开关、场景仍 motel；文案只 info；截图成对 >1KB，result.json 增量中文 steps/shots；
 *   - 收尾关闭面板、截 99-restored.png、关闭隔离 context（不污染 lane 浏览器存储/账号）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：openSoloGame（隔离 context + 单机入口 + 主菜单出发 → 红名号）成功（失败 → scene/input skip 三行）；
 *            soloTravelTo(motel) 成功（失败 → scene skip 三行）；closeAllVisiblePanels 清入场面板
 *      动作：截 00-env-solo.png；记录单机运行态（remote=false/locId=motel/hasServer）
 *      断言：remote=false 且 locId=motel（否则按 scene/input skip）
 *      证据：00-env-solo.png
 *      结果：summary.observed.solo 落盘
 *   A 组 RN-1127-0568 单机 ESC 菜单可用项完整
 *      前置：openEscMenuByKey 成功（失败 → input skip 0568）
 *      动作：读 readEscMenuDetailed；截 01-esc-single.png；核对 main+footer 条目 id/disabled/reason 与源码 offline 规则
 *      断言：main+footer ids = authority,skins,mall,shipments,land,party,clan,mail,codex,settings,exit；
 *            队伍 disabled=true 且 reason 含「仅联机」；其余全部 disabled=false；标题/玩家名非空；problems=[]
 *      证据：01-esc-single.png
 *      结果：rows[0568] executed + entries/problems/limitations（商城新增/图鉴→玩法指南）
 *   B 组 RN-1127-0569 ESC 菜单打开与关闭流程
 *      前置：closeAllVisiblePanels 成功（否则 input skip 0569）
 *      动作：真实按 ESC → 轮询 escMenu 可见（open1）→ 真实按 ESC → 轮询无可见面板（close1，scene 仍 motel）
 *            → 再按 ESC → 轮询 escMenu 可见（open2）→ 截 02-esc-reopen.png
 *      断言：open1/close1/open2 均成功；关闭后无面板且 locId 仍 motel；problems=[]
 *      证据：02-esc-reopen.png
 *      结果：rows[0569] executed
 *   C 组 RN-1127-0570 单机队伍置灰且帮派入口可用
 *      前置：ESC 菜单已打开（未开则 openEscMenuByKey，失败 → input skip 0570）
 *      动作：核对 party.disabled/reason 与 clan.disabled → 点击帮派条目（clickEscMenuItem("clan")）→ 等 #ui .panel[data-panel="gang"] 可见
 *            → 截 03-gang-open.png → closeAllVisiblePanels 关闭 → 核对无面板
 *      断言：队伍置灰且原因含「仅联机」；帮派条目可用；帮派面板打开并关闭成功；problems=[]
 *      证据：03-gang-open.png
 *      结果：rows[0570] executed
 *   Z 收尾（finally 必跑）
 *      动作：closeAllVisiblePanels → 截 99-restored.png → closeIsolated(context) → attach/save
 *      断言（finally 后统一）：badShots=[]；三行 executed；各 problems=[]；unmetRows===[]
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链）：
 *   - scene：隔离单机页打开/主菜单/出发到达失败；travel.go(motel) 失败（scene：场景/单机入口未就绪）
 *   - state：无
 *   - inventory：无
 *   - input：ESC 菜单打不开；clean 面板关闭失败（input：按键/菜单交互未就绪）
 *
 * 资源预算：隔离 incognito context + 独立 slot（b09_431），结束关闭 context，不改 lane 账号/存储；单机内仅 travel.go 到 motel（无资产/身份/容器改动）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env-solo.png、01-esc-single.png、02-esc-reopen.png、03-gang-open.png、99-restored.png
 *
 * 断言顺序：边执行边截图/落盘 → finally 收尾 → unmetRows 非空 跳过用例 → 截图完整性 → 三行 executed →
 *           0568/0569/0570 problems=[]（含队伍置灰/帮派可用/开关流程）→ unmetRows===[]。
 * 预期耗时：1–2.5 分钟（隔离 context 启动+单机出发 15–40s + travel motel 5–15s + 菜单/面板交互 10s + 收尾；test.setTimeout 300s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { closeIsolated } from "../flows/b02-dev-b02-01.mjs";
import {
  openSoloGame as openSoloGameRaw, readSoloState, soloTravelTo as soloTravelToRaw, readEscMenuDetailed, readVisiblePanelIds,
  openEscMenuByKey, closeAllVisiblePanels, clickEscMenuItem, waitPanelVisible,
} from "../flows/b09-dev-b09-06.mjs";

// [全 skip 零容忍] 环境构造失败时自动重试一次（隔离 context/产品入口重建），仍失败由调用点按硬失败抛出，不再 跳过用例 落地。
const retryOnceSetup = async (fn, label) => {
  let r = await fn().catch((e) => ({ ok: false, reason: `${label}: ${String(e?.message ?? e)}` }));
  if (!r?.ok) {
    if (r?.context && typeof r.context.close === "function") await r.context.close().catch(() => undefined);
    r = await fn().catch((e) => ({ ok: false, reason: `${label}-retry: ${String(e?.message ?? e)}` }));
  }
  return r;
};

const soloTravelTo = (page, dest, opts = {}) => retryOnceSetup(() => soloTravelToRaw(page, dest, opts), "soloTravelTo");

const openSoloGame = (browser, opts = {}) => retryOnceSetup(() => openSoloGameRaw(browser, opts), "openSoloGame");

const CASE_ID = "ROW-431";
const ROW_0568 = "RN-1127-0568";
const ROW_0569 = "RN-1127-0569";
const ROW_0570 = "RN-1127-0570";
const SOLO_SLOT = "b09_431";
const EXPECTED_IDS = ["authority", "skins", "mall", "shipments", "land", "party", "clan", "mail", "codex", "settings", "exit"];
const EXPECTED_ENABLED_OFFLINE = ["authority", "skins", "mall", "shipments", "land", "clan", "mail", "codex", "settings", "exit"];

const steps = [];
const shots = [];
const unmetRows = [];
const rows = { [ROW_0568]: { status: "pending" }, [ROW_0569]: { status: "pending" }, [ROW_0570]: { status: "pending" } };
const summary = { wi: "DEV-B09-06", caseId: CASE_ID, rows, observed: {}, gm: [], cleanup: {}, limitations: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: "RN-1127-0568~0570",
      name: "RN-1127-0568~0570｜单机ESC菜单可用项完整 / ESC菜单打开与关闭流程 / 单机队伍置灰且帮派入口可用",
      module: "存档与联机", wi: "DEV-B09-06",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)), summary,
    }, null, 2));
  } catch (e) { /* ignore */ }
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
const markRowFailed = (testInfo, row, kind, reason) => {
  rows[row] = { ...(rows[row] ?? {}), status: "failed", kind, reason };
  if (!unmetRows.some((r) => r.id === row)) unmetRows.push({ id: row, kind, reason });
  addStep(testInfo, `${row} 行前置不足`, "failed", `前置未满足(${kind}): ${reason}`);
};
const markAllRows = (testInfo, kind, reason) => {
  for (const id of [ROW_0568, ROW_0569, ROW_0570]) if (!unmetRows.some((r) => r.id === id)) markRowFailed(testInfo, id, kind, reason);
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
  return { file, size };
};
const entryById = (st, id) => (st?.all ?? []).find((e) => e.id === id) ?? null;

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-431｜HUD聊天ESC菜单与语音快捷", () => {
  test("RN-1127-0568~0570｜单机ESC菜单可用项完整 / ESC菜单打开与关闭流程 / 单机队伍置灰且帮派入口可用", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    saveResult(testInfo);
    let solo = null;
    let soloPage = null;
    let soloContext = null;

    try {
      await test.step("S0 隔离单机档进入火烈鸟礁", async () => {
        solo = await openSoloGame(game.browser, { slot: SOLO_SLOT, reason: CASE_ID });
        soloPage = solo.page;
        soloContext = solo.context;
        if (!solo.ok || !soloPage) {
          addStep(testInfo, "S0 单机环境初始化", "failed", `隔离单机档未就绪（stage=${solo.stage} reason=${solo.reason ?? "unknown"}）`);
          markAllRows(testInfo, "scene", `隔离单机档未就绪（${solo.stage}:${solo.reason ?? "unknown"}）`);
          { const failMsg = `前置未满足： 单机环境未就绪（${solo.stage}:${solo.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        await closeAllVisiblePanels(soloPage).catch(() => ({ ok: false }));
        const tr = await soloTravelTo(soloPage, "motel", { reason: `${CASE_ID}:motel` });
        if (!tr.ok) {
          addStep(testInfo, "S0 单机进入 motel", "failed", `travel.go motel 失败（${tr.reason ?? "unknown"}）`);
          markAllRows(testInfo, "scene", `travel.go motel 失败（${tr.reason ?? "unknown"}）`);
          { const failMsg = `前置未满足： 单机进入 motel 失败（${tr.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        await closeAllVisiblePanels(soloPage).catch(() => ({ ok: false }));
        const st = await readSoloState(soloPage);
        summary.observed.solo = {
          url: solo.url, stage: solo.stage, remote: st.remote === true, backendMode: st.backendMode,
          hasServer: st.hasServer === true, locId: st.locId, locKind: st.locKind, panels: st.panels,
        };
        if (st.remote === true || st.locId !== "motel") {
          addStep(testInfo, "S0 单机态核对", "failed", `非单机 motel 态（remote=${st.remote} locId=${st.locId ?? "无"}）`);
          markAllRows(testInfo, "scene", `非单机 motel 态（remote=${st.remote} locId=${st.locId ?? "无"}）`);
          { const failMsg = `前置未满足： 非单机 motel 态（remote=${st.remote} locId=${st.locId ?? "无"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        await shot(soloPage, testInfo, "00-env-solo.png", "隔离单机档进入火烈鸟礁");
        addStep(testInfo, "S0 隔离单机档进入火烈鸟礁", "passed",
          `URL=${solo.url} 后端=${st.backendMode ?? "无"} 单机=${st.remote ? "否" : "是"} 有州服=${st.hasServer ? "是" : "否"} 场景=${st.locId} 玩家=${st.playerReady ? "就绪" : "未就绪"}`);
      });

      await test.step("A 组 RN-1127-0568 单机 ESC 菜单可用项完整", async () => {
        if (!soloPage) {
          markRowFailed(testInfo, ROW_0568, "scene", "单机页未就绪");
          return;
        }
        const open = await openEscMenuByKey(soloPage, { timeoutMs: 4_000, maxTries: 5 });
        if (!open.ok) {
          markRowFailed(testInfo, ROW_0568, "input", `ESC 菜单未打开（tries=${open.tries}）`);
          return;
        }
        const st = open.state;
        await shot(soloPage, testInfo, "01-esc-single.png", "单机 ESC 菜单（可用项与队伍置灰）");
        const mainIds = (st.main ?? []).map((e) => e.id);
        const footerIds = (st.footer ?? []).map((e) => e.id);
        const allIds = [...mainIds, ...footerIds];
        const problems = [];
        if (st.panelVisible !== true || st.viewPresent !== true) problems.push("ESC 菜单视图不可见");
        if (allIds.join(",") !== EXPECTED_IDS.join(",")) problems.push(`条目列表不符：实际=${allIds.join("/")} 期望=${EXPECTED_IDS.join("/")}`);
        for (const id of EXPECTED_ENABLED_OFFLINE) {
          const e = entryById(st, id);
          if (!e) problems.push(`缺少条目 ${id}`);
          else if (e.disabled !== false) problems.push(`单机常规态 ${e.label || id} 应可用，实际禁用（reason=${e.reason || "无"}）`);
        }
        const party = entryById(st, "party");
        if (!party) problems.push("缺少条目 party（队伍）");
        else {
          if (party.disabled !== true) problems.push(`队伍应置灰，实际可用（label=${party.label}）`);
          if (!/仅联机/.test(String(party.reason ?? ""))) problems.push(`队伍置灰原因应含「仅联机」，实际=${party.reason || "无"}`);
        }
        if (!String(st.title ?? "").length) problems.push("菜单标题为空");
        if (!String(st.playerName ?? "").length) problems.push("玩家名为空");
        const entries = (st.all ?? []).map((e) => ({ id: e.id, label: e.label, disabled: e.disabled, reason: e.reason }));
        rows[ROW_0568] = {
          status: "executed",
          openMethod: open.method,
          mainIds, footerIds, entries,
          title: st.title, playerName: st.playerName,
          extraIds: (st.extra ?? []).map((e) => e.id),
          problems,
          csvDiffNote: "CSV 0568 列「红名热度、外观定制、黑市货源、土地所有权、帮派、邮件、图鉴、设置、退出可用；队伍置灰」；当前源码 ESC_ENTRIES 新增商城（mall，offline=true）且「图鉴」对应 codex（文案「玩法指南」），按源码断言可用项=除队伍外全部条目；队伍 offline=false → 「仅联机可用」",
          visualEvidence: "screenshot:01-esc-single.png",
        };
        summary.limitations.push("0568 口径：当前 ESC_ENTRIES 含商城（新）且 codex 文案为「玩法指南」（旧 CSV「图鉴」）；单机常规态可用=除队伍外全部条目，队伍置灰原因「仅联机可用」");
        addStep(testInfo, "0568 单机 ESC 菜单可用项完整", problems.length ? "failed" : "passed",
          `条目=${allIds.join("/")} 标题=${st.title || "无"} 玩家=${st.playerName || "无"} 队伍禁用=${party?.disabled ? "是" : "否"} 队伍原因=${party?.reason || "无"} problems=${problems.join("；") || "无"}`);
      });

      await test.step("B 组 RN-1127-0569 ESC 菜单打开与关闭流程", async () => {
        if (!soloPage) {
          markRowFailed(testInfo, ROW_0569, "scene", "单机页未就绪");
          return;
        }
        const clean = await closeAllVisiblePanels(soloPage, { maxTries: 8 });
        if (!clean.ok) {
          markRowFailed(testInfo, ROW_0569, "input", `起始面板未清空（残留=${clean.panelIds.join("/") || "无"}）`);
          return;
        }
        const beforePanels = await readVisiblePanelIds(soloPage);
        await soloPage.keyboard.press("Escape").catch(() => undefined);
        const open1Hit = await pollUntil(() => readEscMenuDetailed(soloPage), (s) => Boolean(s && s.panelVisible && s.viewPresent), { timeoutMs: 4_000, pollMs: 150, label: "0569-esc-open", log: false });
        const open1 = open1Hit.ok === true;
        await soloPage.keyboard.press("Escape").catch(() => undefined);
        await soloPage.waitForTimeout(280);
        const closeHit = await pollUntil(() => readVisiblePanelIds(soloPage), (ids) => Array.isArray(ids) && ids.length === 0, { timeoutMs: 3_000, pollMs: 140, label: "0569-esc-close", log: false });
        const close1 = closeHit.ok === true;
        const stClosed = await readSoloState(soloPage);
        await soloPage.keyboard.press("Escape").catch(() => undefined);
        const open2Hit = await pollUntil(() => readEscMenuDetailed(soloPage), (s) => Boolean(s && s.panelVisible && s.viewPresent), { timeoutMs: 4_000, pollMs: 150, label: "0569-esc-reopen", log: false });
        const open2 = open2Hit.ok === true;
        if (open2) await shot(soloPage, testInfo, "02-esc-reopen.png", "ESC 关闭后再次打开菜单");
        const problems = [];
        if (beforePanels.length) problems.push(`起始存在残留面板：${beforePanels.join("/")}`);
        if (!open1) problems.push("按 ESC 后 ESC 菜单未打开");
        if (!close1) problems.push(`再按 ESC 后面板未关闭（panels=${(closeHit.last ?? []).join("/") || "无"}）`);
        if (stClosed.locId !== "motel") problems.push(`关闭菜单后场景异常：locId=${stClosed.locId ?? "无"}（期望 motel）`);
        if ((stClosed.panels ?? []).length) problems.push(`关闭菜单后仍有可见面板：${(stClosed.panels ?? []).join("/")}`);
        if (!open2) problems.push("关闭后再次按 ESC 未能重新打开 ESC 菜单");
        rows[ROW_0569] = {
          status: "executed",
          beforePanels, open1, close1, reopen: open2,
          stateAfterClose: { locId: stClosed.locId, panels: stClosed.panels, playerReady: stClosed.playerReady },
          problems,
          visualEvidence: open2 ? "screenshot:02-esc-reopen.png" : null,
          visualNote: "打开→关闭→再打开流程；关闭后无面板且 scene 仍 motel（不额外以移动断言，避免单机出生朝向干扰）",
        };
        addStep(testInfo, "0569 ESC 菜单打开与关闭流程", problems.length ? "failed" : "passed",
          `起始面板=${beforePanels.join("/") || "无"} 第一次打开=${open1 ? "成功" : "失败"} 关闭=${close1 ? "成功" : "失败"} 关闭后 panels=${(closeHit.last ?? []).join("/") || "无"} 场景=${stClosed.locId ?? "无"} 再次打开=${open2 ? "成功" : "失败"} problems=${problems.join("；") || "无"}`);
      });

      await test.step("C 组 RN-1127-0570 单机队伍置灰且帮派入口可用", async () => {
        if (!soloPage) {
          markRowFailed(testInfo, ROW_0570, "scene", "单机页未就绪");
          return;
        }
        let st = await readEscMenuDetailed(soloPage);
        if (!st.panelVisible || !st.viewPresent) {
          const open = await openEscMenuByKey(soloPage, { timeoutMs: 4_000, maxTries: 5 });
          if (!open.ok) {
            markRowFailed(testInfo, ROW_0570, "input", "ESC 菜单未打开");
            return;
          }
          st = open.state;
        }
        const party = entryById(st, "party");
        const clan = entryById(st, "clan");
        const problems = [];
        if (!party) problems.push("缺少队伍条目");
        else {
          if (party.disabled !== true) problems.push("队伍应置灰可用状态不符");
          if (!/仅联机/.test(String(party.reason ?? ""))) problems.push(`队伍原因应为「仅联机可用」，实际=${party.reason || "无"}`);
        }
        if (!clan) problems.push("缺少帮派条目");
        else {
          if (clan.disabled !== false) problems.push(`帮派应可用，实际禁用（reason=${clan.reason || "无"}）`);
          if (clan.label !== "帮派") problems.push(`帮派条目标签=${clan.label || "无"}`);
        }
        let clicked = null;
        let gangOpen = null;
        let closed = null;
        if (clan && clan.disabled === false) {
          clicked = await clickEscMenuItem(soloPage, "clan");
          if (!clicked.ok) problems.push(`点击帮派条目失败（${clicked.reason ?? "unknown"}）`);
          else {
            gangOpen = await waitPanelVisible(soloPage, "gang", { timeoutMs: 6_000 });
            if (!gangOpen.ok) problems.push(`帮派面板未打开（panels=${(gangOpen.panelIds ?? []).join("/") || "无"}）`);
            else await shot(soloPage, testInfo, "03-gang-open.png", "单机帮派窗口已打开");
            closed = await closeAllVisiblePanels(soloPage, { maxTries: 8 });
            if (!closed.ok) problems.push(`帮派/菜单关闭失败（残留=${(closed.panelIds ?? []).join("/") || "无"}）`);
          }
        }
        rows[ROW_0570] = {
          status: "executed",
          party: party ? { id: party.id, label: party.label, disabled: party.disabled, reason: party.reason } : null,
          clan: clan ? { id: clan.id, label: clan.label, disabled: clan.disabled, reason: clan.reason } : null,
          clicked, gangOpen: gangOpen ? { ok: gangOpen.ok, panelIds: gangOpen.panelIds } : null,
          closed: closed ? { ok: closed.ok, panelIds: closed.panelIds } : null,
          problems,
          visualEvidence: gangOpen?.ok ? "screenshot:03-gang-open.png" : null,
        };
        addStep(testInfo, "0570 单机队伍置灰且帮派入口可用", problems.length ? "failed" : "passed",
          `队伍禁用=${party?.disabled ? "是" : "否"} 队伍原因=${party?.reason || "无"} 帮派禁用=${clan?.disabled ? "是" : "否"} 点击=${clicked?.ok ? "成功" : "未执行/失败"} 帮派面板=${gangOpen?.ok ? "已打开" : "未打开"} 关闭后面板=${(closed?.panelIds ?? []).join("/") || "无"} problems=${problems.join("；") || "无"}`);
      });
    } finally {
      try {
        if (soloPage && !soloPage.isClosed()) {
          await closeAllVisiblePanels(soloPage).catch(() => ({ ok: false }));
          await shot(soloPage, testInfo, "99-restored.png", "收尾关闭面板（隔离单机档）").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
        }
        await closeIsolated(soloContext).catch(() => undefined);
        summary.cleanup = { contextClosed: true, slot: SOLO_SLOT };
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (unmetRows.length) {
      addStep(testInfo, "Z 前置未满足汇总", "failed", `前置未满足： 存在未执行行（${unmetRows.map((r) => `${r.id}:${r.kind}:${r.reason}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]);
    expect(rows[ROW_0568]?.status ?? "", "0568 行应实际执行").toBe("executed");
    expect(rows[ROW_0569]?.status ?? "", "0569 行应实际执行").toBe("executed");
    expect(rows[ROW_0570]?.status ?? "", "0570 行应实际执行").toBe("executed");
    expect(rows[ROW_0568]?.problems ?? ["missing"], `0568 单机 ESC 可用项问题：${(rows[ROW_0568]?.problems ?? []).join("；") || "无"}`).toEqual([]);
    expect(rows[ROW_0569]?.problems ?? ["missing"], `0569 ESC 开关流程问题：${(rows[ROW_0569]?.problems ?? []).join("；") || "无"}`).toEqual([]);
    expect(rows[ROW_0570]?.problems ?? ["missing"], `0570 队伍置灰/帮派入口问题：${(rows[ROW_0570]?.problems ?? []).join("；") || "无"}`).toEqual([]);
    expect(rows[ROW_0570]?.gangOpen?.ok ?? false, "帮派窗口应能打开").toBe(true);
    expect(unmetRows, "三行业务均应执行（多行 spec 不允许跳过行冒充通过）").toEqual([]);
  });
});
