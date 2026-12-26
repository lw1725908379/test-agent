/**
 * ROW-314 RN-1127-0258｜执勤后HUD显示巡警身份
 * 一句话目的：在联机迈阿密海滨特区（roam）经产品前台流程「开始执勤」进入 patrol 执勤巡警身份，核对：① HUD 身份标识（vitals 角色胶囊
 *            `.rn-pc-vitals-pill.is-police` 文案「警察」+ Cop_Buff 图标，权威 g.p.identity=police / shift.preset=patrol）；② 执勤中真实按 Tab 观察受限
 *            （2026-12-19 源码复核：playerBagAccess.ts:36-56 bagOpenBlock(police)=「个人物品取用受限」，inventory.ts:682-694 toast 后 close 不驻留；
 *            期间权威 identity 仍 police、HUD 胶囊保持）；③ ESC 菜单按联机规则核对（escMenu.ts:179-203 局内追加 worldMap「返回州地图」，
 *            sceneExit.ts:31-46 city 场景置灰「请从城市出口或地图边缘撤离」；其余 11 项可用，authority/land 由 escMenu.ts:91 放行）；收尾产品结束执勤（失败回退 GM）恢复 civilian 基线。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test / 一次前置：initTestEnv(roam,{force:false,ensureOnFoot:true}) → closeIntro → closeAllVisiblePanels → ensureInput；
 *     开始执勤用产品前台（b02-dev-b02-11#preparePoliceDeskMenu + b04-dev-b04-05#runDeskDutyJoin：真实交互菜单「开始执勤」→ policeEquip 确认 patrol），不 GM 直接切身份；
 *     若账号已在执勤巡警（police+shift.preset）直接复用为「已完成开始执勤」；非 civilian 且非执勤巡警 → state skip。
 *   - 源码口径（D:\codes\redname @ 47d35716ec 只读；旧 CSV 差异写 limitations，不放宽断言）：
 *       HUD：`ui/hudStatus.ts:43-62` IDENTITY_BUFF.police={label:"警察", icon:"icons:Cop_Buff"} → buildSelfMetaPills tone=police →
 *       `ui-components/web/hud/vitals/index.ts:100-160`（`.rn-pc-vitals-pill.is-police`、`.rn-pc-vitals-pill-icon`、`.rn-pc-vitals-pill-text`）；
 *       `ui/policeOrderHud.ts:72-97`（`.hud-police-order` / `[data-rn-component="police-order-hud"]`）。
 *       前台/入职：`core/systems/police/index.ts:2432-2503,2525-2584,2773-2830`；`ui/panels/policeEquip.ts`；`data/police.ts:291-420`。
 *       Tab：`core/data/controls.ts:102 menu.inventory=Tab` → `ui/panels/inventory.ts:682-694`（渲染时 bagOpenBlock(police)=NOTICE.bagRestricted「个人物品取用受限」→ toast 后 close，不驻留；playerBagAccess.ts:36-56，同 ROW-229/ROW-219 口径）。
 *       ESC：`ui/panels/escMenu.ts:49-60,88-98,179-203`（第 91 行 caps.realmWorldMap 放行 authority/land；局内 buildExtraActions 追加 worldMap「返回州地图」；
 *       `ui-shared/sceneExit.ts:31-46` city 场景 worldMapReturnReason=「请从城市出口或地图边缘撤离」→ 仅 worldMap 置灰，其余 11 项可用）。
 *   - 等待全部 pollUntil 产品状态（执勤落地 identity=police/preset=patrol、Tab/ESC 面板、菜单视图）；固定 sleep 仅截图防抖。
 *   - 硬断言只读产品权威/DOM；文案只记录（「警察」vs CSV「巡警/执勤巡警」差异写 limitation）；每一步前后截图 >1KB；result.json 增量中文 steps/shots。
 *   - 清理：产品 `cleanupPoliceDuty`（前台结束执勤归还私人装备/身份）→ 失败回退 gmIdentity(civilian) 并回读；记录 cleanup 残留。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(roam,{force:false,ensureOnFoot:true}) 成功且 remote=true、locId=roam；closeIntro；closeAllVisiblePanels；ensureInput ok（失败 → 0258 scene/input skip）
 *      动作：截 00-env-roam.png；读基线身份（readPoliceState：identityBefore/shift）
 *      断言：基线可读（记录 identityBefore）
 *   A 组 RN-1127-0258 执勤后HUD显示巡警身份
 *      前置：ensureOnDutyPolice 成功（已执勤复用或 civilian 前台入职 patrol；失败 → input/state skip 并写明 stage/reason）
 *      动作：readPoliceHudBadge + readIdentityHudSnapshot → 截 01-hud-police.png
 *            → 真实 Tab 打开背包（readPoliceInventoryIdentity，onOpen 截 02-tab-identity.png，随后 Tab 关闭）
 *            → 真实 ESC 打开菜单（readPoliceEscMenu/readEscMenuDetailed）→ 截 03-esc-menu.png → closeAllVisiblePanels
 *      断言：identity=police 且 shift.preset=patrol；HUD 角色胶囊 `.rn-pc-vitals-pill.is-police` 可见、文案匹配 /海湾巡警|巡警|警察/、图标 src 非空；
 *            Tab 期间 toast「个人物品取用受限」、inventory 面板不驻留、身份仍 police 且 HUD 胶囊保持；
 *            ESC 条目 ids 完整（含 worldMap，共 12 项），worldMap 置灰「请从城市出口或地图边缘撤离」，其余 11 项可用；problems=[]
 *      证据：01-hud-police.png、02-tab-identity.png、03-esc-menu.png
 *   Z 收尾（finally 必跑）
 *      动作：若本次入职（joined=true）则 restorePoliceBaseline（cleanupPoliceDuty→GM 兜底）→ closeAllVisiblePanels → 截 99-restored.png → attach/save
 *      断言：executed 行 problems=[]；cleanup.after identity=civilian（或记录残留 limitation）；badShots=[]；unmetRows===[]。
 *
 * 前置 / skip 条件（全部 前置未满足）：
 *   - scene：initTestEnv(roam) 失败
 *   - state：基线身份非 civilian 且非执勤巡警；前台入职未落地 identity=police/preset=patrol；ESC 条目与联机规则不符（产品/环境异常按 failed 暴露，不 skip）
 *   - inventory：无
 *   - input：ensureInput 失败；preparePoliceDeskMenu 前台菜单/站位未就绪；真实 Tab/ESC 未打开面板
 *
 * 资源预算：无 GM 发放/无刷敌/无给钱；入职/结束执勤由产品流程保存/归还私人装备与身份；若结束执勤失败记录 cleanup 残留并 GM 兜底恢复 civilian。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env-roam.png、01-hud-police.png、02-tab-identity.png、03-esc-menu.png、99-restored.png
 *
 * 断言顺序：边执行边截图/落盘 → finally 收尾 → unmetRows 非空 跳过用例 → 已执行行硬断言（problems/HUD/Tab/ESC/cleanup）→ 截图完整性 → unmetRows===[]。
 * 预期耗时：1.5–3 分钟（init roam 10–30s + 前台入职 15–30s + HUD/Tab/ESC 8–15s + 结束执勤清理 10–30s；test.setTimeout 300s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { closeAllVisiblePanels } from "../flows/b09-dev-b09-06.mjs";
import { readIdentityHudSnapshot } from "../flows/b02-dev-b02-09.mjs";
import {
  readPoliceHudBadge, ensureOnDutyPolice, readPoliceInventoryIdentity, readPoliceEscMenu, restorePoliceBaseline,
  POLICE_ESC_EXPECTED_IDS, POLICE_ESC_EXPECTED_DISABLED, POLICE_ESC_EXPECTED_ENABLED,
} from "../flows/g5-dev-g5-04.mjs";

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

const CASE_ID = "ROW-314";
const ROW_0258 = "RN-1127-0258";
const SCENE_ID = "roam";
const ROLE_PILL_RE = /海湾巡警|巡警|警察/;

const steps = [];
const shots = [];
const unmetRows = [];
const rows = { [ROW_0258]: { status: "pending" } };
const summary = { wi: "DEV-G5-04", caseId: CASE_ID, rows, observed: {}, setup: {}, cleanup: {}, limitations: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: ROW_0258,
      name: "RN-1127-0258｜执勤后HUD显示巡警身份",
      module: "战斗与警务", wi: "DEV-G5-04",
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
const markRowFailed = (testInfo, row, kind, reason) => {
  rows[row] = { ...(rows[row] ?? {}), status: "failed", kind, reason };
  if (!unmetRows.some((r) => r.id === row)) unmetRows.push({ id: row, kind, reason });
  addStep(testInfo, `${row} 行前置不足`, "failed", `前置未满足(${kind}): ${reason}`);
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

test.describe("ROW-314｜警局入职换装下班领薪", () => {
  test("RN-1127-0258｜执勤后HUD显示巡警身份", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    saveResult(testInfo);
    let envOk = false;
    let duty = null;
    let identityBefore = "civilian";
    let deskId = null;

    try {
      await test.step("S0 roam 场景与输入前置", async () => {
        const init = await initTestEnv(page, SCENE_ID, { force: false, ensureOnFoot: true, testInfo, why: CASE_ID });
        if (!init.ok) {
          addStep(testInfo, "S0 场景初始化", "failed", `initTestEnv(${SCENE_ID}) 失败：${init.reason ?? "unknown"}`);
          summary.setup.env = { ok: false, stage: "init", reason: init.reason ?? "unknown" };
          return;
        }
        await closeIntro(page).catch(() => undefined);
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) {
          addStep(testInfo, "S0 输入前置", "failed", `ensureInput 失败：${ub.reason ?? "unknown"}`);
          summary.setup.env = { ok: false, stage: "input", reason: ub.reason ?? "unknown" };
          return;
        }
        envOk = true;
        await shot(page, testInfo, "00-env-roam.png", "联机迈阿密海滨特区（roam）就绪");
        addStep(testInfo, "S0 roam 场景与输入前置", "passed", "场景=roam 输入就绪");
      });

      await test.step("A 组 RN-1127-0258 执勤后HUD显示巡警身份", async () => {
        if (!envOk) {
          markRowFailed(testInfo, ROW_0258, summary.setup.env?.stage === "input" ? "input" : "scene", `${summary.setup.env?.stage ?? "unknown"}:${summary.setup.env?.reason ?? "unknown"}`);
          return;
        }
        duty = await ensureOnDutyPolice(page, { testInfo, reason: CASE_ID });
        summary.observed.duty = { ok: duty.ok, stage: duty.stage, reason: duty.reason ?? null, joined: duty.joined === true, joinedAlready: duty.joinedAlready === true, desk: duty.desk ?? null, before: duty.before ?? null, join: duty.join ?? null };
        deskId = duty.desk?.id ?? null;
        identityBefore = duty.before?.identity ?? "civilian";
        if (!duty.ok) {
          markRowFailed(testInfo, ROW_0258, duty.stage === "input" ? "input" : "state", `开始执勤前置未满足（${duty.stage}:${duty.reason ?? "unknown"}）`);
          return;
        }
        const problems = [];
        const limits = [];

        const badge = await readPoliceHudBadge(page);
        const snap = await readIdentityHudSnapshot(page);
        await shot(page, testInfo, "01-hud-police.png", `执勤巡警 HUD 身份标识（${badge.rolePill?.text || "无胶囊"}）`);
        if (!badge.ok) problems.push(`HUD 状态不可读（${badge.error ?? "unknown"}）`);
        if (badge.identity !== "police") problems.push(`权威身份非 police（实际=${badge.identity ?? "无"}）`);
        if (badge.shift?.preset !== "patrol") problems.push(`执勤档位非 patrol（实际=${badge.shift?.preset ?? "无"}）`);
        if (!badge.hudPresent) problems.push("HUD vitals 不可见");
        if (!badge.rolePill) problems.push(`HUD 未找到角色身份胶囊（pills=${(badge.pills ?? []).map((x) => x.text).join("/") || "无"}）`);
        else {
          if (!badge.rolePill.visible) problems.push("HUD 角色身份胶囊不可见");
          if (!ROLE_PILL_RE.test(String(badge.rolePill.text ?? ""))) problems.push(`HUD 角色胶囊文案非巡警/警察（实际=${badge.rolePill.text || "空"}）`);
          if (badge.rolePill.isPolice !== true) problems.push("HUD 角色胶囊未带 is-police 警用色调类");
          if (!String(badge.rolePill.iconSrc ?? "").length) problems.push("HUD 角色胶囊缺少警用图标（rn-pc-vitals-pill-icon src 为空）");
        }
        if (snap?.identity !== "police") problems.push(`身份快照 identity 非 police（实际=${snap?.identity ?? "无"}）`);
        limits.push(`HUD 角色胶囊文案实测「${badge.rolePill?.text ?? "无"}」（源码 IDENTITY_BUFF.police.label=「警察」，ui/hudStatus.ts:47；旧 CSV「巡警/执勤巡警」按源码记录）；警用图标 src 非空=${Boolean(String(badge.rolePill?.iconSrc ?? "").length)}`);
        limits.push(`执勤底栏 police-order-hud 实测：存在=${badge.policeOrderHud?.present === true} 可见=${badge.policeOrderHud?.visible === true}（ui/policeOrderHud.ts:72-97；隐藏时仅记录不判失败）`);

        // Tab 查看身份（onOpen 时截面板）
        const inv = await readPoliceInventoryIdentity(page, {
          testInfo,
          onOpen: async () => { await shot(page, testInfo, "02-tab-identity.png", "真实按 Tab 查看身份（背包面板 + HUD 身份胶囊）"); },
        });
        if (!inv.ok) problems.push(`执勤中真实按 Tab 未触发受限提示「个人物品取用受限」（toast=${inv.restrictedToast ?? "无"}）`);
        if (!/个人物品取用受限/.test(String(inv.restrictedToast ?? ""))) problems.push(`Tab 受限 toast 文案不符（实际=${inv.restrictedToast ?? "无"}）`);
        if ((inv.openPanels ?? []).includes("inventory")) problems.push("Tab 后可见面板含 inventory（执勤巡警 bagOpenBlock 应拒绝打开背包）");
        if (inv.inventory?.panelVisible) problems.push("执勤巡警 Tab 后 inventory 面板仍可见（应 toast 后 close 不驻留）");
        if (inv.identity !== "police") problems.push(`Tab 期间权威身份非 police（实际=${inv.identity ?? "无"}）`);
        if (!ROLE_PILL_RE.test(String(inv.hudRolePill ?? ""))) problems.push(`Tab 期间 HUD 身份胶囊异常（实际=${inv.hudRolePill ?? "无"}）`);
        if (!inv.closed) problems.push("Tab 后关闭残留面板失败");
        limits.push(`执勤中 Tab 背包受限：toast=${inv.restrictedToast ?? "无"} inventory 面板可见=${Boolean(inv.inventory?.panelVisible)}（playerBagAccess.ts:36-56 bagOpenBlock(police)=NOTICE.bagRestricted；inventory.ts:682-694 toast 后 close 不驻留；旧 CSV「Tab 查看身份栏」按源码口径记录）`);
        summary.observed.badge = { rolePill: badge.rolePill, pills: badge.pills, policeOrderHud: badge.policeOrderHud, shift: badge.shift, identity: badge.identity };
        summary.observed.tab = inv;

        // ESC 菜单
        const esc = await readPoliceEscMenu(page, { timeoutMs: 4_000, maxTries: 5 });
        if (!esc.ok) {
          problems.push(`真实 ESC 未打开菜单（${esc.reason ?? "unknown"}）`);
        } else {
          await shot(page, testInfo, "03-esc-menu.png", "执勤巡警 ESC 菜单（联机可用项与置灰项）");
          const ids = esc.ids ?? [];
          if (ids.join(",") !== POLICE_ESC_EXPECTED_IDS.join(",")) problems.push(`ESC 条目列表不符（实际=${ids.join("/")} 期望=${POLICE_ESC_EXPECTED_IDS.join("/")}）`);
          for (const exp of POLICE_ESC_EXPECTED_DISABLED) {
            const e = (esc.entries ?? []).find((x) => x.id === exp.id);
            if (!e) problems.push(`缺少 ESC 条目 ${exp.id}`);
            else {
              if (e.disabled !== true) problems.push(`${e.label || exp.id} 联机应置灰，实际可用`);
              if (!String(e.reason ?? "").includes(exp.reasonIncludes)) problems.push(`${e.label || exp.id} 置灰原因应含「${exp.reasonIncludes}」，实际=${e.reason || "无"}`);
            }
          }
          for (const id of POLICE_ESC_EXPECTED_ENABLED) {
            const e = (esc.entries ?? []).find((x) => x.id === id);
            if (!e) problems.push(`缺少 ESC 条目 ${id}`);
            else if (e.disabled !== false) problems.push(`${e.label || id} 联机应可用，实际禁用（reason=${e.reason || "无"}）`);
          }
        }
        summary.observed.esc = esc.ok ? { ids: esc.ids, entries: esc.entries } : { ok: false, reason: esc.reason ?? null };
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));

        for (const x of limits) summary.limitations.push(`0258 ${x}`);
        rows[ROW_0258] = {
          status: "executed",
          joined: duty.joined === true,
          joinedAlready: duty.joinedAlready === true,
          desk: duty.desk ?? null,
          identity: badge.identity ?? null,
          shift: badge.shift ?? null,
          hud: { present: badge.hudPresent === true, rolePill: badge.rolePill ?? null, pills: badge.pills ?? [], policeOrderHud: badge.policeOrderHud ?? null },
          tab: { ok: inv.ok === true, openPanels: inv.openPanels ?? [], identity: inv.identity ?? null, hudRolePill: inv.hudRolePill ?? null, restrictedToast: inv.restrictedToast ?? null, inventory: inv.inventory ?? null, closed: inv.closed === true },
          esc: esc.ok ? { ids: esc.ids, entries: (esc.entries ?? []).map((e) => ({ id: e.id, label: e.label, disabled: e.disabled, reason: e.reason })) } : { ok: false, reason: esc.reason ?? null },
          limitations: limits,
          problems,
          sourceMap: "ui/hudStatus.ts:43-62；ui-components/web/hud/vitals/index.ts:100-160；ui/policeOrderHud.ts:72-97；core/systems/playerBagAccess.ts:36-56（bagOpenBlock(police)=NOTICE.bagRestricted）；ui/panels/inventory.ts:682-694（toast 后 close 不驻留）；ui/panels/escMenu.ts:49-60,88-98,179-203（第 91 行 realmWorldMap 放行 authority/land；局内追加 worldMap 返回州地图）；ui-shared/sceneExit.ts:31-46（city 场景 worldMap 置灰原因）；backend/remote/index.ts:37；core/systems/police/index.ts:2432-2584,2773-2830；flows/b04-dev-b04-05.mjs runDeskDutyJoin；flows/b04-dev-b04-01.mjs cleanupPoliceDuty",
          visualEvidence: ["screenshot:01-hud-police.png", "screenshot:02-tab-identity.png", "screenshot:03-esc-menu.png"],
        };
        addStep(testInfo, "0258 执勤后HUD显示巡警身份", problems.length ? "failed" : "passed",
          `执勤=${duty.joined ? "真实前台入职" : (duty.joinedAlready ? "已执勤复用" : "未完成")} 身份=${badge.identity ?? "无"} 档位=${badge.shift?.preset ?? "无"} HUD 胶囊=${badge.rolePill?.text ?? "无"}(${badge.rolePill?.isPolice ? "is-police" : "非警用色"}) 图标=${badge.rolePill?.iconSrc ? "有" : "无"} Tab 受限提示=${inv.restrictedToast ?? "无"} Tab 面板=${inv.openPanels.join("/") || "无"} Tab 身份=${inv.identity ?? "无"} ESC 条目=${(esc.ids ?? []).length} problems=${problems.join("；") || "无"}`);
      });
    } finally {
      try {
        if (duty?.joined === true) {
          const restore = await restorePoliceBaseline(page, { deskId, identityBefore: identityBefore || "civilian", testInfo }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 160), after: null }));
          summary.cleanup.restore = { ok: restore.ok === true, reason: restore.reason ?? null, after: restore.after ?? null, endShift: restore.cleanup?.endShift ?? null, gm: restore.gm ?? null };
          if (!restore.ok) summary.limitations.push(`0258 收尾未完全恢复基线（${restore.reason ?? "unknown"}）；cleanup=${JSON.stringify(restore.after ?? null)}`);
        } else {
          summary.cleanup.restore = { ok: true, skipped: true, reason: duty?.joinedAlready ? "already-on-duty-kept" : "not-joined" };
        }
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        if (!page.isClosed()) await shot(page, testInfo, "99-restored.png", "收尾：结束执勤/关闭面板（基线恢复）").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (rows[ROW_0258]?.status === "executed") {
      expect(rows[ROW_0258].problems, `0258 执勤巡警 HUD/身份/ESC 问题：${(rows[ROW_0258].problems ?? []).join("；") || "无"}`).toEqual([]);
      expect(rows[ROW_0258].identity ?? "", "0258 执勤后权威身份应为 police").toBe("police");
      expect(rows[ROW_0258].shift?.preset ?? "", "0258 执勤档位应为 patrol").toBe("patrol");
      expect(Boolean(rows[ROW_0258].hud?.rolePill?.isPolice), "0258 HUD 应显示警用身份胶囊（is-police）").toBe(true);
      expect(Boolean(String(rows[ROW_0258].hud?.rolePill?.iconSrc ?? "").length), "0258 HUD 警用身份胶囊应带图标").toBe(true);
      expect(rows[ROW_0258].tab?.identity ?? "", "0258 Tab 期间身份应保持 police").toBe("police");
      expect((rows[ROW_0258].esc?.ids ?? []).join(","), "0258 ESC 菜单条目应与联机规则一致（含局内 worldMap）").toBe(POLICE_ESC_EXPECTED_IDS.join(","));
    }
    if (unmetRows.length) {
      addStep(testInfo, "Z 前置未满足汇总", "failed", `前置未满足： 存在未执行行（${unmetRows.map((r) => `${r.id}:${r.kind}:${r.reason}`).join("；")}）`);
    }
    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]);
    expect(rows[ROW_0258]?.status ?? "", "0258 应实际执行").toBe("executed");
    expect(unmetRows, "全部业务行应已执行（多行 spec 不允许跳过行冒充通过）").toEqual([]);
  });
});
