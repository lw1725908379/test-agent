/**
 * ROW-433 RN-1127-0574~0576｜联机ESC菜单可用项 / 联机UID显示可复制 / 顶部UID复制提示ID已复制
 * 一句话目的：联机火烈鸟礁真实按 ESC 打开菜单：核对联机各入口可用/置灰与当前源码规则（remote/realmWorldMap 联机常规态下
 *             escMenu.ts:91 覆盖 authority/land → 可用；skins/mall/shipments/party/clan/mail/codex/settings/exit 均可用）；核对头部 UID 显示（ID: <短码>，title=完整 openid）与复制按钮，
 *             点击复制后出现 toast「ID 已复制」且剪贴板可读回完整 UID。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test / 一次前置：initTestEnv(motel,{force:false,ensureOnFoot:true}) → closeIntro → ensureInput → 读运行态确认联机（remote=true, hasServer）；
 *     联机 ESC 菜单源码：`ui/panels/escMenu.ts:49-60` ESC_ENTRIES（online 标志）；`:88-98` escEntryReason：第 91 行
 *     `if (caps.realmWorldMap && ["authority","land"].includes(e.id)) return arrested ? ESC_ARRESTED_REASON : null;`
 *     （remote 后端 capabilities.realmWorldMap=true，见 backend/remote/index.ts:37；联机常规态未被捕时 authority/land 可用）；
 *     party/clan 等 online=true；clan 受 hasServer/行动中/拘留限制 remoteClanReason；
 *     `:105-115` openid=backend.session.openid()（RemoteSessionBackend:149-151 → g.realm.openid ?? g.openid）与 copyId（navigator.clipboard.writeText + toast「ID 已复制」）；
 *     `:150-160` uidDisplay=`ID: ${shortOpenId(id)}`、`uidFull=id`（`core/openid.ts:17-19` 长度>16 时前 8 + … + 后 4）；
 *     视图 DOM `ui-components/web/navigation/esc-menu-view/index.ts:122,184-193,334`：`button.rn-pc-em-item[data-esc]`、`.rn-pc-em-uid[title]`、
 *     `.rn-pc-em-uid-text`、`.rn-pc-em-uid-copy`；
 *   - 口径（按最新源码重写，旧 CSV 差异记 limitations，不放宽断言）：CSV 0574 写「外观定制、黑市货源、队伍、邮件、图鉴、设置可用；红名热度、土地所有权、帮派、退出置灰」；
 *     当前源码联机常规态（2026-12-18 源码复核，commit dff67fe75d 起 realmWorldMap 覆盖 + 2026-12-17 f2c3cbd 双端收口）：
 *     authority/land 在 remote realmWorldMap 下可用（仅被捕/监狱时「被捕受限」）；clan online=true 且已入州无行动/拘留时可用；
 *     退出（exit）online/offline 均可用（进入离场确认）；另新增商城（mall）可用；图鉴接为 codex「玩法指南」；按源码断言并记录旧 CSV 差异；
 *   - 剪贴板验证：先 context.grantPermissions（失败回退 CDP Browser.grantPermissions），并安装只读探针包裹 navigator.clipboard.writeText（仍调原实现）；
 *     点击复制后轮询 toast「ID 已复制」+ navigator.clipboard.readText() 读回（读不到时用探针记录判定并记 limitations）；
 *   - 等待全部 pollUntil（ESC 菜单视图/toast/clipboard）；固定 sleep 仅点击后防抖（≤200ms）；
 *   - 硬断言只读产品运行态/DOM：条目 disabled/reason、UID 显示/完整 title/复制按钮可用、toast 文本、剪贴板/探针=完整 UID；
 *   - 证据成对 >1KB：00-esc-uid-before.png（打开菜单与 UID 区域）→ 01-esc-uid-copied.png（复制后 toast）→ 99-restored.png；result.json 增量中文 steps/shots。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(motel,{force:false,ensureOnFoot:true}) 成功（失败 → scene skip）；closeIntro；ensureInput ok（失败 → input skip）；
 *            读 state 确认 remote=true 且 locId=motel（否则 ← state/scene skip）；grantClipboardPermissions + installClipboardProbe；page.bringToFront
 *      断言：联机火烈鸟礁就绪
 *      结果：summary.observed.env/clipboardPermission/probe 落盘
 *   A 组 RN-1127-0574 联机 ESC 菜单可用项
 *      前置：openEscMenuByKey 成功（否则 input skip 0574）
 *      动作：读 readEscMenuDetailed → 截 00-esc-uid-before.png → 逐项核对 11 个 ESC_ENTRIES 联机规则
 *      断言：条目 id=[authority,skins,mall,shipments,land,party,clan,mail,codex,settings,exit]；
 *            联机常规态（remote+realmWorldMap、非被捕）11 项全部可用（authority/land 由 escMenu.ts:91 放行）；problems=[]
 *      证据：00-esc-uid-before.png
 *      结果：rows[0574] executed + entries/problems/limitations（帮派/退出/商城/图鉴源码口径）
 *   B 组 RN-1127-0575 联机 UID 显示可复制 / RN-1127-0576 顶部 UID 复制提示 ID 已复制
 *      前置：ESC 菜单已打开且 UID 显示/完整 openid 非空（缺失 → state skip 两行）
 *      动作：核对 uidDisplay=`ID: ${shortOpenId(full)}`、title=full、复制按钮可见 → 点击 .rn-pc-em-uid-copy
 *            → 轮询 toast「ID 已复制」→ readClipboard/readClipboardProbe → 截 01-esc-uid-copied.png
 *      断言：0575：UID 行可见、显示字符串匹配短码格式、复制按钮可点并触发提示；0576：提示文案含「ID 已复制」且剪贴板读回（或探针记录）=== 完整 UID；problems=[]
 *      证据：01-esc-uid-copied.png
 *      结果：rows[0575]/rows[0576] executed + uid/copy（clipboard/probe/verifiedBy）
 *   Z 收尾（finally 必跑）
 *      动作：closeAllVisiblePanels → 截 99-restored.png → attach/save
 *      断言（finally 后统一）：badShots=[]；三行 executed；各 problems=[]；UID 复制 verified；unmetRows===[]
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链）：
 *   - scene：initTestEnv(motel) 失败（scene：场景未就绪）
 *   - state：当前非联机（remote=false）或非 motel；ESC 中 UID/openid 为空（state：联机/UID 前置未满足）
 *   - inventory：无
 *   - input：ensureInput !ok；ESC 菜单打不开；复制按钮点击失败（input：输入/菜单交互未就绪）
 *
 * 资源预算：无一次性资源；不改资产/身份/背包；仅授予测试 context 剪贴板权限并写入剪贴板（测试环境本机）；收尾关面板。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-esc-uid-before.png、01-esc-uid-copied.png、99-restored.png
 *
 * 断言顺序：边执行边截图/落盘 → finally 收尾 → unmetRows 非空 跳过用例 → 截图完整性 → 三行 executed →
 *           0574 problems=[] → 0575 problems=[] → 0576 problems=[]/uidCopied → unmetRows===[]。
 * 预期耗时：40–90 秒（init motel 10–30s + ESC 菜单/复制 5–10s + 截图/收尾；test.setTimeout 240s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  readSoloState, readEscMenuDetailed, openEscMenuByKey, closeAllVisiblePanels,
  grantClipboardPermissions, installClipboardProbe, clickCopyUidAndObserve, shortOpenId,
} from "../flows/b09-dev-b09-06.mjs";

// [全 skip 零容忍] 场景初始化失败时用产品 travel.go 重新构造一次（force+ensureOnFoot），仍失败按硬失败抛错，不再 跳过用例 落地。
const initTestEnv = async (page, target, opts = {}) => {
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    const retry = await initTestEnvRaw(page, target, { ...(opts ?? {}), force: true, ensureOnFoot: true, why: `${opts?.why ?? "env-init"}:retry` })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    res = { ...retry, firstFailure: res?.reason ?? null, retryAttempted: true };
  }
  return res;
};

const CASE_ID = "ROW-433";
const ROW_0574 = "RN-1127-0574";
const ROW_0575 = "RN-1127-0575";
const ROW_0576 = "RN-1127-0576";
const SCENE_MOTEL = "motel";
const EXPECTED_IDS = ["authority", "skins", "mall", "shipments", "land", "party", "clan", "mail", "codex", "settings", "exit"];
// 2026-12-18 源码复核：escMenu.ts:91 `caps.realmWorldMap && ["authority","land"]` 在联机 remote 常规态放行 → 联机无置灰项。
const EXPECTED_ONLINE_DISABLED = [];
const EXPECTED_ONLINE_ENABLED = ["authority", "skins", "mall", "shipments", "land", "party", "clan", "mail", "codex", "settings", "exit"];

const steps = [];
const shots = [];
const unmetRows = [];
const rows = { [ROW_0574]: { status: "pending" }, [ROW_0575]: { status: "pending" }, [ROW_0576]: { status: "pending" } };
const summary = { wi: "DEV-B09-08", caseId: CASE_ID, rows, observed: {}, gm: [], cleanup: {}, limitations: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: "RN-1127-0574~0576",
      name: "RN-1127-0574~0576｜联机ESC菜单可用项 / 联机UID显示可复制 / 顶部UID复制提示ID已复制",
      module: "存档与联机", wi: "DEV-B09-08",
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
  for (const id of [ROW_0574, ROW_0575, ROW_0576]) if (!unmetRows.some((r) => r.id === id)) markRowFailed(testInfo, id, kind, reason);
};
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 3; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(260);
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

test.describe("ROW-433｜HUD聊天ESC菜单与语音快捷", () => {
  test("RN-1127-0574~0576｜联机ESC菜单可用项 / 联机UID显示可复制 / 顶部UID复制提示ID已复制", async ({ game }, testInfo) => {
    test.setTimeout(240_000);
    const { page } = game;
    saveResult(testInfo);
    let menuOpen = false;

    try {
      await test.step("S0 联机场景与剪贴板前置", async () => {
        const init = await initTestEnv(page, SCENE_MOTEL, { force: false, ensureOnFoot: true, testInfo, why: CASE_ID });
        if (!init.ok) {
          addStep(testInfo, "S0 场景初始化", "failed", `initTestEnv(${SCENE_MOTEL}) 失败：${init.reason ?? "unknown"}`);
          markAllRows(testInfo, "scene", `initTestEnv(${SCENE_MOTEL}) 失败（${init.reason ?? "unknown"}）`);
          { const failMsg = `前置未满足： 场景初始化失败（${init.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) {
          addStep(testInfo, "S0 输入可用", "failed", `ensureInput 失败：${ub.reason ?? "unknown"}`);
          markAllRows(testInfo, "input", `ensureInput 失败（${ub.reason ?? "unknown"}）`);
          { const failMsg = `前置未满足： 输入被阻塞（${ub.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        const st = await readSoloState(page);
        summary.observed.env = { remote: st.remote === true, backendMode: st.backendMode, hasServer: st.hasServer === true, locId: st.locId, locKind: st.locKind, realm: st.realm, openid: st.openid };
        if (st.remote !== true || st.locId !== SCENE_MOTEL) {
          addStep(testInfo, "S0 联机 motel 核对", "failed", `非联机 motel 态（remote=${st.remote} locId=${st.locId ?? "无"}）`);
          markAllRows(testInfo, "state", `非联机 motel 态（remote=${st.remote} locId=${st.locId ?? "无"}）`);
          { const failMsg = `前置未满足： 非联机 motel 态（remote=${st.remote} locId=${st.locId ?? "无"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        }
        const perm = await grantClipboardPermissions(page);
        const probe = await installClipboardProbe(page);
        await page.bringToFront().catch(() => undefined);
        summary.observed.clipboard = { permission: perm, probe };
        addStep(testInfo, "S0 联机场景与剪贴板前置", "passed",
          `场景=${st.locId}(${st.locKind ?? "无"}) 联机=${st.remote ? "是" : "否"} 有州服=${st.hasServer ? "是" : "否"} openid存在=${st.openid ? "是" : "否"} 剪贴板权限=${perm.ok ? `已授予(${perm.via ?? "context"})` : (perm.error ?? "失败")} 探针=${probe.installed ? "已装" : (probe.reason ?? "未装")}`);
      });

      await test.step("A 组 RN-1127-0574 联机 ESC 菜单可用项", async () => {
        const open = await openEscMenuByKey(page, { timeoutMs: 5_000, maxTries: 5 });
        if (!open.ok) {
          markRowFailed(testInfo, ROW_0574, "input", "ESC 菜单未打开");
          return;
        }
        menuOpen = true;
        const st = open.state;
        await shot(page, testInfo, "00-esc-uid-before.png", "联机 ESC 菜单（可用项与 UID 区域）");
        const ids = [...(st.main ?? []).map((e) => e.id), ...(st.footer ?? []).map((e) => e.id)];
        const problems = [];
        if (st.panelVisible !== true || st.viewPresent !== true) problems.push("ESC 菜单视图不可见");
        if (ids.join(",") !== EXPECTED_IDS.join(",")) problems.push(`条目列表不符：实际=${ids.join("/")} 期望=${EXPECTED_IDS.join("/")}`);
        for (const exp of EXPECTED_ONLINE_DISABLED) {
          const e = entryById(st, exp.id);
          if (!e) problems.push(`缺少条目 ${exp.id}`);
          else {
            if (e.disabled !== true) problems.push(`${e.label || exp.id} 联机应置灰，实际可用`);
            if (!String(e.reason ?? "").includes(exp.reasonIncludes)) problems.push(`${e.label || exp.id} 置灰原因=${e.reason || "无"}（期望含「${exp.reasonIncludes}」）`);
          }
        }
        for (const id of EXPECTED_ONLINE_ENABLED) {
          const e = entryById(st, id);
          if (!e) problems.push(`缺少条目 ${id}`);
          else if (e.disabled !== false) problems.push(`联机常规态 ${e.label || id} 应可用，实际禁用（reason=${e.reason || "无"}）`);
        }
        const entries = (st.all ?? []).map((e) => ({ id: e.id, label: e.label, disabled: e.disabled, reason: e.reason }));
        const srcRule = await page.evaluate(() => {
          const g = window.__game?.link?.g ?? window.__game;
          const pl = g?.loc?.player;
          return {
            remote: g?.remote === true,
            realmWorldMap: g?.backend?.capabilities?.realmWorldMap === true,
            locKind: g?.loc?.def?.kind ?? null,
            arrested: Boolean(g?.loc?.def?.kind === "prison" || pl?.surrendered || pl?.cuffed || g?.p?.detention?.releaseIn > 0),
          };
        }).catch(() => null);
        summary.observed.sourceRule = srcRule;
        rows[ROW_0574] = {
          status: "executed",
          openMethod: open.method,
          ids, entries,
          uid: st.uid,
          extraIds: (st.extra ?? []).map((e) => e.id),
          problems,
          sourceRule: srcRule,
          csvDiffNote: "CSV 0574 写「外观定制、黑市货源、队伍、邮件、图鉴、设置可用；红名热度、土地所有权、帮派、退出置灰」；当前源码 escMenu.ts:88-98 第 91 行在 remote realmWorldMap 下将 authority/land 放行（仅被捕/监狱时「被捕受限」；backend/remote/index.ts:37 realmWorldMap=true）；clan online=true（已入州且非行动中/拘留）可用；exit online=true 可用（进入离场确认）；新增商城 mall 可用；图鉴对应 codex「玩法指南」；按当前源码断言并记录旧 CSV 差异",
          visualEvidence: "screenshot:00-esc-uid-before.png",
        };
        summary.limitations.push("0574 口径：当前联机 ESC 菜单（remote+realmWorldMap 常规态、未捕/未押）11 个条目全部可用（escMenu.ts:91 覆盖 authority/land；旧 CSV/旧源码口径的「红名热度、土地所有权、帮派、退出置灰」均已过时，另有商城 mall 可用、图鉴→玩法指南 codex）");
        addStep(testInfo, "0574 联机 ESC 菜单可用项", problems.length ? "failed" : "passed",
          `条目=${ids.join("/")} 置灰=${entries.filter((e) => e.disabled).map((e) => `${e.id}(${e.reason || "-"})`).join("/") || "无"} 可用=${entries.filter((e) => !e.disabled).map((e) => e.id).join("/") || "无"} 源码规则=${srcRule ? `联机=${srcRule.remote ? "是" : "否"} realmWorldMap=${srcRule.realmWorldMap ? "是" : "否"} 被捕=${srcRule.arrested ? "是" : "否"}` : "未读"} problems=${problems.join("；") || "无"}`);
      });

      await test.step("B 组 RN-1127-0575/0576 联机 UID 显示与复制", async () => {
        let st = await readEscMenuDetailed(page);
        if (!st.panelVisible || !st.viewPresent) {
          const open = await openEscMenuByKey(page, { timeoutMs: 5_000, maxTries: 5 });
          if (!open.ok) {
            markRowFailed(testInfo, ROW_0575, "input", "ESC 菜单未打开");
            markRowFailed(testInfo, ROW_0576, "input", "ESC 菜单未打开");
            return;
          }
          menuOpen = true;
          st = open.state;
        }
        const uidState = st.uid ?? {};
        const full = uidState.full ? String(uidState.full) : "";
        if (!uidState.rowVisible || !full) {
          markRowFailed(testInfo, ROW_0575, "state", `UID 未显示或完整 openid 缺失（rowVisible=${uidState.rowVisible} full=${full ? "有" : "无"}）`);
          markRowFailed(testInfo, ROW_0576, "state", `UID 未显示或完整 openid 缺失（rowVisible=${uidState.rowVisible} full=${full ? "有" : "无"}）`);
          return;
        }
        const expectedDisplay = `ID: ${shortOpenId(full)}`;
        const copy = await clickCopyUidAndObserve(page, { uid: full, timeoutMs: 5_000 });
        await shot(page, testInfo, "01-esc-uid-copied.png", "点击 UID 复制后提示 ID 已复制");
        const problems575 = [];
        const problems576 = [];
        if (!uidState.rowVisible) problems575.push("UID 行不可见");
        if (String(uidState.display ?? "") !== expectedDisplay) problems575.push(`UID 显示=${uidState.display || "无"}（期望 ${expectedDisplay}）`);
        if (!uidState.copyVisible) problems575.push("复制按钮不可见");
        if (uidState.copyDisabled === true) problems575.push("复制按钮为禁用态");
        if (!copy.clicked) problems575.push(`复制按钮点击失败（${copy.reason ?? "unknown"}）`);
        if (!copy.toastSeen) problems575.push("点击复制后未出现提示");
        if (!copy.toastSeen) problems576.push("未出现 toast 提示");
        if (!String(copy.toastText ?? "").includes("ID 已复制")) problems576.push(`toast 文案=${copy.toastText || "无"}（期望「ID 已复制」）`);
        if (!copy.ok) problems576.push(`剪贴板未验证为完整 UID（clipboard.ok=${copy.clipboard?.ok} clipText=${String(copy.clipboard?.text ?? "").slice(0, 40)} probe=${String(copy.probe?.lastText ?? "").slice(0, 40)} reason=${copy.reason ?? "unknown"}）`);
        if (!copy.clipboard?.ok) summary.limitations.push(`0576 剪贴板 readText 不可用（${copy.clipboard?.error ?? "unknown"}），以 clipboard.writeText 探针参数验证；verifiedBy=${copy.verifiedBy}`);
        rows[ROW_0575] = {
          status: "executed",
          uid: { rowVisible: uidState.rowVisible, display: uidState.display, full, copyVisible: uidState.copyVisible, copyLabel: uidState.copyLabel, copyDisabled: uidState.copyDisabled },
          expectedDisplay, shortId: shortOpenId(full),
          copy: { ok: copy.ok, clicked: copy.clicked, toastSeen: copy.toastSeen, toastText: copy.toastText, verifiedBy: copy.verifiedBy },
          problems: problems575,
          visualEvidence: "screenshot:00-esc-uid-before.png",
        };
        rows[ROW_0576] = {
          status: "executed",
          uidFull: full,
          expectedDisplay,
          copy: { ok: copy.ok, clicked: copy.clicked, toastSeen: copy.toastSeen, toastText: copy.toastText, toasts: copy.toasts, clipboard: copy.clipboard, probe: copy.probe, clipOk: copy.clipOk, probeOk: copy.probeOk, verifiedBy: copy.verifiedBy },
          problems: problems576,
          visualEvidence: "screenshot:01-esc-uid-copied.png",
        };
        addStep(testInfo, "0575 联机 UID 显示可复制", problems575.length ? "failed" : "passed",
          `显示=${uidState.display || "无"} 完整ID=${full ? `${full.slice(0, 6)}…${full.slice(-4)}` : "无"} 复制按钮可见=${uidState.copyVisible ? "是" : "否"} 点击=${copy.clicked ? "成功" : "失败"} 提示=${copy.toastText || "无"} problems=${problems575.join("；") || "无"}`);
        addStep(testInfo, "0576 顶部 UID 复制提示 ID 已复制", problems576.length ? "failed" : "passed",
          `提示=${copy.toastText || "无"} 剪贴板读取=${copy.clipboard?.ok ? "成功" : (copy.clipboard?.error ?? "失败")} 剪贴板=${String(copy.clipboard?.text ?? "").slice(0, 8)}… 探针=${String(copy.probe?.lastText ?? "").slice(0, 8)}… 校验方式=${copy.verifiedBy} 一致=${copy.ok ? "是" : "否"} problems=${problems576.join("；") || "无"}`);
      });
    } finally {
      try {
        if (menuOpen || (await readEscMenuDetailed(page)).panelVisible) await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        summary.cleanup.panelIdsAfter = await page.evaluate(() => [...document.querySelectorAll("#ui .panel[data-panel]")].filter((e) => e.getClientRects().length > 0).map((e) => e.dataset.panel)).catch(() => []);
        if (!page.isClosed()) await shot(page, testInfo, "99-restored.png", "收尾关闭 ESC 菜单").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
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
    expect(rows[ROW_0574]?.status ?? "", "0574 行应实际执行").toBe("executed");
    expect(rows[ROW_0575]?.status ?? "", "0575 行应实际执行").toBe("executed");
    expect(rows[ROW_0576]?.status ?? "", "0576 行应实际执行").toBe("executed");
    expect(rows[ROW_0574]?.problems ?? ["missing"], `0574 联机 ESC 可用项问题：${(rows[ROW_0574]?.problems ?? []).join("；") || "无"}`).toEqual([]);
    expect(rows[ROW_0575]?.problems ?? ["missing"], `0575 UID 显示复制问题：${(rows[ROW_0575]?.problems ?? []).join("；") || "无"}`).toEqual([]);
    expect(rows[ROW_0576]?.problems ?? ["missing"], `0576 UID 复制提示问题：${(rows[ROW_0576]?.problems ?? []).join("；") || "无"}`).toEqual([]);
    expect(rows[ROW_0576]?.copy?.toastText ?? "", "复制提示应含「ID 已复制」").toMatch(/ID 已复制/);
    expect(rows[ROW_0576]?.copy?.ok ?? false, "剪贴板/探针应记录到与完整 UID 一致").toBe(true);
    expect(unmetRows, "三行业务均应执行（多行 spec 不允许跳过行冒充通过）").toEqual([]);
  });
});
