/**
 * ROW-432 RN-1127-0571~0573｜单机逐个可用入口打开 / 监狱船状态下核对前6项置灰 / 被铐状态下核对前6项置灰
 * 一句话目的：隔离单机档（?backend=local 独立 slot）内：① 首次到达红名号（监狱船）核对 ESC 菜单前 6 项置灰表现；
 *             ② travel.go 火烈鸟礁逐个打开/关闭单机可用入口（authority/skins/mall/shipments/land/clan/mail/codex/settings）；
 *             ③ 城内经本地 GM（切红名+刷警+锁血基线）+ 产品投降流程构造被铐态，核对 ESC 前 6 项置灰表现。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 隔离单机环境：openSoloGame（browser.newContext 空存储 + `?backend=local&slot=b09_432`）→ 主菜单出发 → joinFreshServer 首次到达红名号；
 *   - 源码规则：`ui/panels/escMenu.ts:49-60` ESC_ENTRIES 前 6 项 = authority, skins, mall, shipments, land, party；
 *     `:73-77` isArrestedOrPrisoner（prison 场景 / surrendered / cuffed / arrestOf / detention）；`:84-95` escEntryReason：
 *     authority/skins/shipments/land 带 greyWhenArrested → 被押时 disabled 原因「被捕受限」；party 单机 offline=false → 「仅联机可用」；
 *     mall 无 greyWhenArrested → 被押时仍可用（CSV 旧口径「前6项全置灰」与当前源码冲突，按源码记录并写 limitations）；
 *   - 入口打开目标（`escMenu.ts:261-268` handleEntryAction 与各 registerPanel）：authority→authority、skins→skins、mall→mall、
 *     shipments→tree、land→pyramid、clan→gang、mail→mail、codex→codex、settings→settings（exit 为离场确认、party 单机置灰，不在逐个打开范围）；
 *   - 被铐态构造（setup 仅构造环境，不替代被测 ESC 读取）：本地 GM `backend.gm.switchIdentity("criminal")` + `spawnBots("police",2)`
 *     → 产品命令 `police.surrenderOrShout` 投降 → `core/systems/police/index.ts:1815-1824,2168-2182` AI 警察 arrestStep 走到 1.15m
 *     startCuffing(2.5s)→completeCuff → ch.cuffed=true；建红名前 beginSoloGodGuard（显式 god_on/god_off + 回读 p.godMode），finally 按基线恢复；
 *   - 菜单/面板交互：真实 Escape 键 + locator 点击（按键前等产品输入门禁 isLoadingOverlayVisible=false，input.ts:335-338/925 会吞 loading 遮罩期按键）；
 *     关闭统一 closeAllVisiblePanels（真实 Esc 优先，止于面板清空）；ESC 在单机经 mainMenu→escMenu 转交（`render/input.ts:953-959`），openEscMenuByKey 循环覆盖；
 *   - 首次登船货梯过场 iframe.freight-arrival 持焦会吞掉父页面 Escape（`freightArrival.ts:36-55`、`render/input.ts:236,953-959`）；
 *     监狱船 ESC 前用 waitFreightIntroClear（`g5-dev-g5-07.mjs:264-322`）轮询过场帧卸载 + 焦点回游戏页，不伪造面板打开；
 *   - 等待全部 pollUntil 产品状态（ESC 视图/面板可见/无面板/被铐/锁血），固定 sleep 仅按键防抖（≤360ms）；
 *   - 硬断言只读产品运行态/DOM：前 6 项 id/disabled/reason、打开面板 id、关闭后无面板、被铐态 cuffed/surrendered；文案只 info；
 *   - 证据成对 >1KB，result.json 增量中文 steps/shots；收尾恢复锁血/清理面板/关闭隔离 context。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：openSoloGame（隔离 context + 本地后端 + 主菜单出发 → 红名号）成功（失败 → scene/input skip 三行）
 *      动作：closeAllVisiblePanels；读 state（locId=prison/remote=false）；summary 记录
 *      断言：remote=false、locId=prison（不满足按 scene skip）
 *      结果：summary.observed.solo 落盘
 *   A 组 RN-1127-0572 监狱船状态下核对前 6 项置灰
 *      前置：waitFreightIntroClear 轮询货梯过场结束（iframe 卸载/焦点回游戏页）→ openEscMenuByKey 成功（否则 input skip 0572）
 *      动作：读 readEscMenuDetailed 前 6 项 → 截 00-prison-esc.png → 与源码期望逐项比对
 *      断言：前 6 项 id=[authority,skins,mall,shipments,land,party]；authority/skins/shipments/land disabled 且原因含「被捕受限」；
 *            队伍 disabled 且原因含「仅联机」；商城（无 greyWhenArrested）按源码 enabled；problems=[]
 *      证据：00-prison-esc.png
 *      结果：rows[0572] executed + firstSix/problems/limitations
 *   B 组 RN-1127-0571 单机逐个可用入口打开
 *      前置：closeAllVisiblePanels；soloTravelTo(motel) 成功（失败 → scene skip 0571）；截 01-esc-motel.png
 *      动作：对每个可用入口（authority/skins/mall/shipments/land/clan/mail/codex/settings）：保证 ESC 菜单打开 → 核对该条目可用
 *            → 点击条目 → 轮询目标面板可见 → 截 02~10-panel-<entry>.png → closeAllVisiblePanels 关闭 → 核对无面板
 *      断言：9 个入口全部条目可用、目标面板均能打开并关闭、过程无面板残留；problems=[]
 *      证据：01-esc-motel.png、02-panel-authority.png、03-panel-skins.png、04-panel-mall.png、05-panel-shipments.png、
 *            06-panel-land.png、07-panel-clan.png、08-panel-mail.png、09-panel-codex.png、10-panel-settings.png
 *      结果：rows[0571] executed + results/problems
 *   C 组 RN-1127-0573 被铐状态下核对前 6 项置灰
 *      前置：closeAllVisiblePanels；soloTravelTo(roam) 成功且 locKind=city（失败 → scene skip 0573）；beginSoloGodGuard 成功记录；
 *            soloPrepareCuffed（本地 GM 切红名+刷警、产品投降、等 AI 上铐）成功（失败 → state skip 0573）
 *      动作：closeAllVisiblePanels（关逮捕令）→ openEscMenuByKey（必要时先关残留）→ 读前 6 项 → 截 11-cuffed-esc.png
 *      断言：cuffed=true/surrendered=true；前 6 项 id 同模式；authority/skins/shipments/land disabled 原因「被捕受限」；
 *            队伍 disabled 原因「仅联机」；商城按源码 enabled；problems=[]
 *      证据：11-cuffed-esc.png
 *      结果：rows[0573] executed + firstSix/cuffed/problems/limitations
 *   Z 收尾（finally 必跑）
 *      动作：closeAllVisiblePanels → restoreSoloGodGuard 按基线恢复 → 截 99-restored.png → closeIsolated(context) → attach/save
 *      断言（finally 后统一）：badShots=[]；三行 executed；各 problems=[]；unmetRows===[]
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链）：
 *   - scene：隔离单机页打开/主菜单/出发到达失败；travel.go motel/roam 失败或非 city（scene：场景/单机入口未就绪）
 *   - state：被铐态构造失败（本地 GM/刷警/投降/AI 上铐超时）；前 6 项无法读取（state：前置未满足）
 *   - inventory：无
 *   - input：货梯过场未结束/ESC 菜单打不开；起始面板无法清空（input：按键/菜单交互未就绪）
 *
 * 资源预算：隔离 incognito context + 独立 slot（b09_432），结束关闭 context，不改 lane 账号/存储；
 *          城内被铐段本地 GM 刷警（≤4 只）与临时红名在隔离 context 内，finally restoreSoloGodGuard + closeBots/关闭 context。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-prison-esc.png、01-esc-motel.png、02-panel-authority.png、03-panel-skins.png、04-panel-mall.png、05-panel-shipments.png、
 *   06-panel-land.png、07-panel-clan.png、08-panel-mail.png、09-panel-codex.png、10-panel-settings.png、11-cuffed-esc.png、99-restored.png
 *
 * 断言顺序：边执行边截图/落盘 → finally 收尾 → unmetRows 非空 跳过用例 → 截图完整性 → 三行 executed →
 *           0572/0571/0573 problems=[] → 被铐态 cuffed=true → unmetRows===[]。
 * 预期耗时：2.5–4.5 分钟（隔离单机启动/出发 15–40s + 监狱菜单 5s + travel motel 5–15s + 9 入口开关 25–45s +
 *             travel roam 10–25s + 被铐构造 10–45s + 菜单/收尾 10s；test.setTimeout 480s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { closeIsolated } from "../flows/b02-dev-b02-01.mjs";
import {
  openSoloGame as openSoloGameRaw, readSoloState, soloTravelTo as soloTravelToRaw, soloBackendGm, beginSoloGodGuard, restoreSoloGodGuard,
  soloPrepareCuffed, readEscMenuDetailed, openEscMenuByKey, closeAllVisiblePanels, clickEscMenuItem, waitPanelVisible,
} from "../flows/b09-dev-b09-06.mjs";
import { waitFreightIntroClear } from "../flows/g5-dev-g5-07.mjs";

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

const CASE_ID = "ROW-432";
const ROW_0571 = "RN-1127-0571";
const ROW_0572 = "RN-1127-0572";
const ROW_0573 = "RN-1127-0573";
const SOLO_SLOT = "b09_432";
const FIRST_SIX = Object.freeze([
  { id: "authority", disabled: true, reasonIncludes: "被捕受限" },
  { id: "skins", disabled: true, reasonIncludes: "被捕受限" },
  { id: "mall", disabled: false, reasonIncludes: null },
  { id: "shipments", disabled: true, reasonIncludes: "被捕受限" },
  { id: "land", disabled: true, reasonIncludes: "被捕受限" },
  { id: "party", disabled: true, reasonIncludes: "仅联机" },
]);
const ENTRY_PANELS = Object.freeze([
  ["authority", "authority"],
  ["skins", "skins"],
  ["mall", "mall"],
  ["shipments", "tree"],
  ["land", "pyramid"],
  ["clan", "gang"],
  ["mail", "mail"],
  ["codex", "codex"],
  ["settings", "settings"],
]);

const steps = [];
const shots = [];
const unmetRows = [];
const rows = { [ROW_0571]: { status: "pending" }, [ROW_0572]: { status: "pending" }, [ROW_0573]: { status: "pending" } };
const summary = { wi: "DEV-B09-07", caseId: CASE_ID, rows, observed: {}, gm: [], cleanup: {}, limitations: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: "RN-1127-0571~0573",
      name: "RN-1127-0571~0573｜单机逐个可用入口打开 / 监狱船状态下核对前6项置灰 / 被铐状态下核对前6项置灰",
      module: "存档与联机", wi: "DEV-B09-07",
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
  for (const id of [ROW_0571, ROW_0572, ROW_0573]) if (!unmetRows.some((r) => r.id === id)) markRowFailed(testInfo, id, kind, reason);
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

/** 比对前 6 项与源码规则（authority/skins/shipments/land 被捕受限、party 仅联机、mall 仍可用）。 */
function checkFirstSix(st, label) {
  const firstSix = (st?.main ?? []).slice(0, 6).map((e) => ({ id: e.id, label: e.label, disabled: e.disabled, reason: e.reason }));
  const problems = [];
  if (firstSix.length !== 6) problems.push(`${label}：主菜单前 6 项数量=${firstSix.length}`);
  for (let i = 0; i < FIRST_SIX.length; i += 1) {
    const exp = FIRST_SIX[i];
    const got = firstSix[i] ?? null;
    if (!got) { problems.push(`${label}：缺少第 ${i + 1} 项（期望 ${exp.id}）`); continue; }
    if (got.id !== exp.id) problems.push(`${label}：第 ${i + 1} 项 id=${got.id}（期望 ${exp.id}）`);
    if (got.disabled !== exp.disabled) problems.push(`${label}：${got.label || got.id} disabled=${got.disabled}（期望 ${exp.disabled}）`);
    if (exp.reasonIncludes && !String(got.reason ?? "").includes(exp.reasonIncludes)) problems.push(`${label}：${got.label || got.id} reason=${got.reason || "无"}（期望含「${exp.reasonIncludes}」）`);
  }
  return { firstSix, problems };
}

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-432｜HUD聊天ESC菜单与语音快捷", () => {
  test("RN-1127-0571~0573｜单机逐个可用入口打开 / 监狱船状态下核对前6项置灰 / 被铐状态下核对前6项置灰", async ({ game }, testInfo) => {
    test.setTimeout(480_000);
    saveResult(testInfo);
    let solo = null;
    let soloPage = null;
    let soloContext = null;
    let godGuard = null;

    try {
      await test.step("S0 隔离单机档到达红名号（监狱船）", async () => {
        solo = await openSoloGame(game.browser, { slot: SOLO_SLOT, reason: CASE_ID });
        soloPage = solo.page;
        soloContext = solo.context;
        if (!solo.ok || !soloPage) {
          addStep(testInfo, "S0 单机环境初始化", "failed", `隔离单机档未就绪（stage=${solo.stage} reason=${solo.reason ?? "unknown"}）`);
          markAllRows(testInfo, "scene", `隔离单机档未就绪（${solo.stage}:${solo.reason ?? "unknown"}）`);
          { const failMsg = `前置未满足： 单机环境未就绪（${solo.stage}:${solo.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        await closeAllVisiblePanels(soloPage).catch(() => ({ ok: false }));
        const st = await readSoloState(soloPage);
        summary.observed.solo = { url: solo.url, stage: solo.stage, remote: st.remote === true, backendMode: st.backendMode, hasServer: st.hasServer === true, locId: st.locId, locKind: st.locKind };
        if (st.remote === true || st.locId !== "prison") {
          addStep(testInfo, "S0 单机监狱态核对", "failed", `非单机红名号态（remote=${st.remote} locId=${st.locId ?? "无"}）`);
          markAllRows(testInfo, "scene", `非单机红名号态（remote=${st.remote} locId=${st.locId ?? "无"}）`);
          { const failMsg = `前置未满足： 非单机红名号态（remote=${st.remote} locId=${st.locId ?? "无"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        addStep(testInfo, "S0 隔离单机档到达红名号", "passed",
          `URL=${solo.url} 后端=${st.backendMode ?? "无"} 单机=${st.remote ? "否" : "是"} 场景=${st.locId} 类型=${st.locKind ?? "无"} 玩家=${st.playerReady ? "就绪" : "未就绪"}`);
      });

      await test.step("A 组 RN-1127-0572 监狱船状态下核对前 6 项置灰", async () => {
        if (!soloPage) {
          markRowFailed(testInfo, ROW_0572, "scene", "单机页未就绪");
          return;
        }
        await closeAllVisiblePanels(soloPage).catch(() => ({ ok: false }));
        const intro = await waitFreightIntroClear(soloPage, {
          timeoutMs: 40_000,
          label: `${CASE_ID}:prison-esc-input-gate`,
          onStep: (name, status, message) => addStep(testInfo, name, status, message),
        });
        summary.observed.freightIntro = { ok: intro.ok, already: intro.already, introClearedMs: intro.introClearedMs, introActiveSeen: intro.introActiveSeen, samples: intro.samples };
        const open = await openEscMenuByKey(soloPage, { timeoutMs: 4_000, maxTries: 6 });
        if (!open.ok) {
          const dbg = await readSoloState(soloPage).catch(() => null);
          markRowFailed(testInfo, ROW_0572, "input", `ESC 菜单未打开（panels=${(dbg?.panels ?? []).join("/") || "无"} loc=${dbg?.locId ?? "无"} reason=${open.reason ?? "unknown"}）`);
          return;
        }
        const st = open.state;
        await shot(soloPage, testInfo, "00-prison-esc.png", "红名号（监狱船）ESC 菜单前 6 项");
        const checked = checkFirstSix(st, "监狱船");
        const soloState = await readSoloState(soloPage);
        const problems = [...checked.problems];
        if (soloState.locKind !== "prison") problems.push(`场景类型=${soloState.locKind ?? "无"}（期望 prison）`);
        rows[ROW_0572] = {
          status: "executed",
          locId: soloState.locId, locKind: soloState.locKind,
          firstSix: checked.firstSix,
          problems,
          csvDiffNote: "CSV 0572 预期「记录前 6 项的置灰表现」；当前源码 ui/panels/escMenu.ts:49-60 mall 无 greyWhenArrested → 被押/监狱时商城仍可用；authority/skins/shipments/land 置灰原因「被捕受限」，party 单机置灰原因「仅联机可用」；按源码记录实际置灰项不扩展推断",
          visualEvidence: "screenshot:00-prison-esc.png",
        };
        summary.limitations.push("0572 口径：当前 ESC_ENTRIES 的商城（mall）无 greyWhenArrested 标志，监狱船/被铐时仍可用；前 6 项中 authority/skins/shipments/land 置灰「被捕受限」、party「仅联机可用」，按源码实际记录");
        addStep(testInfo, "0572 监狱船 ESC 前 6 项置灰表现", problems.length ? "failed" : "passed",
          `场景=${soloState.locId}(${soloState.locKind}) 前6项=${checked.firstSix.map((e) => `${e.id}:${e.disabled ? "灰" : "亮"}(${e.reason || "-"})`).join(" ")} problems=${problems.join("；") || "无"}`);
      });

      await test.step("B 组 RN-1127-0571 单机逐个可用入口打开", async () => {
        if (!soloPage) {
          markRowFailed(testInfo, ROW_0571, "scene", "单机页未就绪");
          return;
        }
        await closeAllVisiblePanels(soloPage).catch(() => ({ ok: false }));
        const tr = await soloTravelTo(soloPage, "motel", { reason: `${CASE_ID}:motel` });
        if (!tr.ok) {
          markRowFailed(testInfo, ROW_0571, "scene", `travel.go motel 失败（${tr.reason ?? "unknown"}）`);
          return;
        }
        await closeAllVisiblePanels(soloPage).catch(() => ({ ok: false }));
        const st0 = await readSoloState(soloPage);
        if (st0.locId !== "motel") {
          markRowFailed(testInfo, ROW_0571, "scene", `未到火烈鸟礁（locId=${st0.locId ?? "无"}）`);
          return;
        }
        await shot(soloPage, testInfo, "01-esc-motel.png", "单机火烈鸟礁场景（逐个入口打开前）");
        const results = [];
        const problems = [];
        for (let i = 0; i < ENTRY_PANELS.length; i += 1) {
          const [entryId, panelId] = ENTRY_PANELS[i];
          const shotName = `${String(i + 2).padStart(2, "0")}-panel-${entryId}.png`;
          let st = await readEscMenuDetailed(soloPage);
          if (!st.panelVisible || !st.viewPresent) {
            const open = await openEscMenuByKey(soloPage, { timeoutMs: 4_000, maxTries: 5 });
            if (!open.ok) { problems.push(`${entryId}：ESC 菜单未打开`); results.push({ entryId, panelId, opened: false, closed: false }); break; }
            st = open.state;
          }
          const entry = entryById(st, entryId);
          if (!entry) { problems.push(`${entryId}：菜单条目缺失`); results.push({ entryId, panelId, opened: false, closed: false, reason: "entry-missing" }); continue; }
          if (entry.disabled) { problems.push(`${entryId}(${entry.label})：单机常规态应可用，实际禁用（reason=${entry.reason || "无"}）`); results.push({ entryId, panelId, label: entry.label, disabled: true, opened: false, closed: false }); await closeAllVisiblePanels(soloPage).catch(() => undefined); continue; }
          const click = await clickEscMenuItem(soloPage, entryId);
          if (!click.ok) { problems.push(`${entryId}：点击失败（${click.reason ?? "unknown"}）`); results.push({ entryId, panelId, label: entry.label, clicked: false, opened: false, closed: false }); await closeAllVisiblePanels(soloPage).catch(() => undefined); continue; }
          const opened = await waitPanelVisible(soloPage, panelId, { timeoutMs: 6_000 });
          if (!opened.ok) { problems.push(`${entryId}：面板 ${panelId} 未打开（panels=${(opened.panelIds ?? []).join("/") || "无"}）`); results.push({ entryId, panelId, label: entry.label, clicked: true, opened: false, closed: false }); await closeAllVisiblePanels(soloPage).catch(() => undefined); continue; }
          await shot(soloPage, testInfo, shotName, `单机打开入口 ${entry.label || entryId}（${panelId}）`);
          const closed = await closeAllVisiblePanels(soloPage, { maxTries: 8 });
          if (!closed.ok) problems.push(`${entryId}：关闭后仍有面板（${(closed.panelIds ?? []).join("/") || "无"}）`);
          results.push({ entryId, panelId, label: entry.label, clicked: true, opened: true, closed: closed.ok === true, panelsAfter: closed.panelIds ?? [], shot: shotName });
        }
        const stEnd = await readSoloState(soloPage);
        if (stEnd.locId !== "motel") problems.push(`逐个打开后场景异常：locId=${stEnd.locId ?? "无"}`);
        if ((stEnd.panels ?? []).length) problems.push(`逐个打开后仍有面板：${(stEnd.panels ?? []).join("/")}`);
        rows[ROW_0571] = {
          status: "executed",
          results,
          problems,
          sourceMap: ENTRY_PANELS.map(([e, p]) => `${e}→${p}`),
          csvDiffNote: "CSV 0571 列红名热度/外观定制/黑市货源/土地所有权/帮派/邮件/图鉴/设置；当前源码另有商城（mall→mall）且「图鉴」对应 codex（玩法指南）；exit 为离场确认、party 单机置灰，不在逐个打开范围",
          visualEvidence: ["screenshot:01-esc-motel.png", ...results.filter((r) => r.shot).map((r) => `screenshot:${r.shot}`)],
        };
        summary.limitations.push("0571 口径：逐个打开 9 个单机可用入口（authority/skins/mall/shipments/land/clan/mail/codex/settings → authority/skins/mall/tree/pyramid/gang/mail/codex/settings 面板）；不含单机置灰的 party 与离场确认 exit");
        addStep(testInfo, "0571 单机逐个可用入口打开", problems.length ? "failed" : "passed",
          `入口=${results.map((r) => `${r.entryId}:${r.opened ? "开" : "未开"}/${r.closed ? "关" : "未关"}`).join(" ")} 完成后场景=${stEnd.locId} panels=${(stEnd.panels ?? []).join("/") || "无"} problems=${problems.join("；") || "无"}`);
      });

      await test.step("C 组 RN-1127-0573 被铐状态下核对前 6 项置灰", async () => {
        if (!soloPage) {
          markRowFailed(testInfo, ROW_0573, "scene", "单机页未就绪");
          return;
        }
        await closeAllVisiblePanels(soloPage).catch(() => ({ ok: false }));
        const preCity = await readSoloState(soloPage);
        let tr = { ok: true, skipped: true, via: "already-city" };
        if (preCity.locKind !== "city") {
          tr = await soloTravelTo(soloPage, "roam", { reason: `${CASE_ID}:roam` });
          if (!tr.ok) {
            // 产品 travel.go 在城市场景会返回「请从城市出口或地图边缘撤离」（core/systems/travel.ts:175-176）；
            // 若当前已在城市（例如前一步面板操作后仍在城内），直接继续被铐构造而不误判前置失败。
            const again = await readSoloState(soloPage);
            if (again.locKind === "city") tr = { ok: true, via: "already-city-after-reject", firstReason: tr.reason ?? null };
          }
        }
        summary.observed.cityTravel = { preLocId: preCity.locId ?? null, preLocKind: preCity.locKind ?? null, ...tr };
        if (!tr.ok) {
          markRowFailed(testInfo, ROW_0573, "scene", `travel.go roam 失败（${tr.reason ?? "unknown"}）`);
          return;
        }
        await closeAllVisiblePanels(soloPage).catch(() => ({ ok: false }));
        const stCity = await readSoloState(soloPage);
        if (stCity.locKind !== "city") {
          markRowFailed(testInfo, ROW_0573, "scene", `不在城内（locId=${stCity.locId ?? "无"} kind=${stCity.locKind ?? "无"}）`);
          return;
        }
        godGuard = await beginSoloGodGuard(soloPage, { why: `${CASE_ID}:cuffed` }).catch((e) => ({ ok: false, before: null, after: null, reason: String(e?.message ?? e) }));
        summary.gm.push({ action: "solo-god-guard(begin)", ok: godGuard.ok === true, before: godGuard.before ?? null, after: godGuard.after ?? null, method: godGuard.action ?? null, reason: godGuard.reason ?? null });
        const prep = await soloPrepareCuffed(soloPage, { timeoutMs: 40_000 });
        summary.gm.push({ action: "soloPrepareCuffed", ok: prep.ok === true, stage: prep.stage, reason: prep.reason ?? null, identityBefore: prep.identityBefore, identityAfter: prep.identityAfter, surrendered: prep.surrendered, cuffed: prep.cuffed, policeSpawned: prep.policeSpawned, attempts: prep.attempts ?? [], gm: prep.gm ?? [] });
        if (!prep.ok) {
          markRowFailed(testInfo, ROW_0573, "state", `被铐态构造失败（stage=${prep.stage} reason=${prep.reason ?? "unknown"}）`);
          return;
        }
        await closeAllVisiblePanels(soloPage).catch(() => ({ ok: false }));
        const open = await openEscMenuByKey(soloPage, { timeoutMs: 5_000, maxTries: 8 });
        if (!open.ok) {
          markRowFailed(testInfo, ROW_0573, "input", "被铐后 ESC 菜单未打开");
          return;
        }
        const st = open.state;
        const cuffedState = await readSoloState(soloPage);
        await shot(soloPage, testInfo, "11-cuffed-esc.png", "被铐状态 ESC 菜单前 6 项");
        const checked = checkFirstSix(st, "被铐");
        const problems = [...checked.problems];
        if (cuffedState.player?.cuffed !== true) problems.push(`角色未被铐（cuffed=${cuffedState.player?.cuffed}）`);
        if (cuffedState.player?.surrendered !== true) problems.push(`角色投降状态异常（surrendered=${cuffedState.player?.surrendered}）`);
        if (cuffedState.locKind !== "city") problems.push(`场景类型=${cuffedState.locKind ?? "无"}（期望 city）`);
        rows[ROW_0573] = {
          status: "executed",
          locId: cuffedState.locId, locKind: cuffedState.locKind,
          player: cuffedState.player,
          identity: cuffedState.pIdentity,
          prepare: { identityBefore: prep.identityBefore, identityAfter: prep.identityAfter, surrendered: prep.surrendered, cuffed: prep.cuffed, policeSpawned: prep.policeSpawned, attempts: prep.attempts ?? [], gm: prep.gm ?? [] },
          firstSix: checked.firstSix,
          problems,
          csvDiffNote: "CSV 0573 预期「记录前 6 项的置灰表现」；被铐属 isArrestedOrPrisoner → authority/skins/shipments/land 置灰「被捕受限」、party「仅联机可用」，mall 无 greyWhenArrested 仍可用（同 0572 源码口径）；被铐态由本地 GM 切红名+刷警+产品投降流程构造（非直接改 ch.cuffed）",
          visualEvidence: "screenshot:11-cuffed-esc.png",
        };
        summary.limitations.push("0573 口径：与 0572 相同（mall 无 greyWhenArrested 仍可用）；被铐前置为隔离单机城内本地 GM 切 criminal+刷警 2 名+产品命令投降+AI 警察上铐（构造失败按 state skip），不直接修改 ch.cuffed");
        addStep(testInfo, "0573 被铐状态 ESC 前 6 项置灰表现", problems.length ? "failed" : "passed",
          `场景=${cuffedState.locId}(${cuffedState.locKind}) cuffed=${cuffedState.player?.cuffed ? "是" : "否"} surrendered=${cuffedState.player?.surrendered ? "是" : "否"} 前6项=${checked.firstSix.map((e) => `${e.id}:${e.disabled ? "灰" : "亮"}(${e.reason || "-"})`).join(" ")} problems=${problems.join("；") || "无"}`);
      });
    } finally {
      try {
        if (godGuard) {
          const gr = await restoreSoloGodGuard(soloPage, godGuard).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          godGuard = null;
          summary.gm.push({ action: "solo-god-guard(restore)", ok: gr.ok === true, before: gr.before ?? null, after: gr.after ?? null, method: gr.method ?? null, reason: gr.reason ?? null });
        }
        if (soloPage && !soloPage.isClosed()) {
          const cleared = await soloBackendGm(soloPage, "clearBots").catch(() => ({ ok: false }));
          summary.cleanup.clearBots = { ok: cleared.ok === true };
          await closeAllVisiblePanels(soloPage).catch(() => ({ ok: false }));
          await shot(soloPage, testInfo, "99-restored.png", "收尾关闭面板（隔离单机档）").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
        }
        await closeIsolated(soloContext).catch(() => undefined);
        summary.cleanup.contextClosed = true;
        summary.cleanup.slot = SOLO_SLOT;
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
    expect(rows[ROW_0571]?.status ?? "", "0571 行应实际执行").toBe("executed");
    expect(rows[ROW_0572]?.status ?? "", "0572 行应实际执行").toBe("executed");
    expect(rows[ROW_0573]?.status ?? "", "0573 行应实际执行").toBe("executed");
    expect(rows[ROW_0572]?.problems ?? ["missing"], `0572 监狱船前 6 项问题：${(rows[ROW_0572]?.problems ?? []).join("；") || "无"}`).toEqual([]);
    expect(rows[ROW_0571]?.problems ?? ["missing"], `0571 逐个入口打开问题：${(rows[ROW_0571]?.problems ?? []).join("；") || "无"}`).toEqual([]);
    expect(rows[ROW_0573]?.problems ?? ["missing"], `0573 被铐前 6 项问题：${(rows[ROW_0573]?.problems ?? []).join("；") || "无"}`).toEqual([]);
    expect(rows[ROW_0573]?.player?.cuffed ?? false, "0573 构造后角色应为被铐状态").toBe(true);
    expect(unmetRows, "三行业务均应执行（多行 spec 不允许跳过行冒充通过）").toEqual([]);
  });
});
