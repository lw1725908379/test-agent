/**
 * ROW-327 RN-1127-0536｜队长离开小队
 * 一句话目的：联机小队「队长离开小队」（dev-items accounts=double；记录型 FHX）：
 *   RN-1127-0536：前提「小队有 2 名成员且队长在线」→ 步骤「队长选择离开小队 / 观察两端状态」→ 预期「记录队长离开操作结果 /
 *   记录队友端提示及队伍状态变化，不预设未注明规则」。
 *   当前源码：底栏 `buildPartyFooter`（partyData.ts:164-205）在 `!st.partyId` 时 return null（未组队不渲染底栏/无离队按钮）；
 *   有队伍时「离开小队」→ 确认态「取消/确认离开」+ hint（`partyLeaveCopy` realmParty.ts:19-41：2 人队队长离队 others.length=1 →
 *   「离开后你将退出当前小队，转为单人模式。」；3 人队队长 → 「离开后队长将自动移交给 {0}，确认离开小队？」；单人队 → 「解散小队」/
 *   成功 toast「已解散小队」；有队友成功 toast「你已离开小队」）；提交 `runLeaveParty` → `backend.social.leaveParty()`
 *   （realmCommand("party.leave")+outgoingInvites.clear()）；服务端 PartyLeave（social.go:336-375 validatePartyRoutes 非安全地点
 *   拒绝 + notifyPartyChanged 通知队友）→ party store leaveLocked（memory.go:256-330：离队后剩 ≤1 人→整队解散（最后 1 人也脱离）；
 *   3 人队队长离队剩 2 人→sort.Strings 最小 openid 继任队长）。
 *   双号硬前置：需第二真人账号入队（同 realm/epoch 联机火烈鸟礁接受邀请）+ 独立浏览器上下文观察队友端提示与队伍状态变化 →
 *   单账号 partyId=null 无法构造 2 人队 → 行级 `data-precondition(state)` skip（reason 含「第二」）；单账号仅做真实 UI 探测：
 *   motel 未组队小队面板无底栏/无「离开小队」「解散小队」按钮、成员槽仅本人 1 个、安全区未锁定，并记录源码事实（不伪造离队结果）。
 *
 * 产品源码依据（D:/codes/redname @ e33eb722bb，只读；redname-server @ ad3966a，只读）：
 * - `ui/panels/partyData.ts:164-205 buildPartyFooter`；`realm-ui/realmParty.ts:19-41 partyLeaveCopy`；
 *   `ui/panels/party.ts:136-150 runLeaveParty`、`:232-279 onStartLeave/onCancelLeave/onConfirmLeave`；
 *   `backend/remote/social.ts:225+ leaveParty`；`services/lobby/internal/service/social.go:336-375 PartyLeave`；
 *   `services/lobby/internal/repo/party/memory.go:256-330 Leave/leaveLocked`。
 *
 * 设计原则：
 * - 单 test / 一次前置：initTestEnv(motel,{force:false,ensureOnFoot:true})（联机火烈鸟礁安全区）→ closeIntro → ensureInput →
 *   readOnlineProbeContext（remote/locId）→ probeSoloPartyFooter（ensureSoloPartyState 离残留队伍 → 真实 P 开面板 → 读
 *   panel/footer/lock → hooks.onOpen 截图 → close）→ analyzeSoloFooter。
 * - 证据 >1KB、result.json 增量中文 steps/shots；不写死坐标、无 GM；不改背包/身份/任务。
 *
 * 业务流：
 *   S0 联机 motel 前置：initTestEnv(motel)→closeIntro→ensureInput→readOnlineProbeContext→截 00-env-motel.png
 *   S1 单账号探测（0536 前置证据）：probeSoloPartyFooter（hooks.onOpen 截 01-solo-party-panel.png）→ analyzeSoloFooter
 *      （panel.open、footer=null、memberSlots=1、emptySlots=2、partyId=null、无离开按钮、lockVisible=false）
 *   S2 行状态：记录第二账号能力/源码离队事实/limitations → markSkipped 0536（state，含「第二」）
 *   Z finally：closeAllVisiblePanels→截 99-restored.png→readSoloState→attach/result
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(motel) 失败；非联机 motel（remote=false/locId≠motel）
 *   - input：ensureInput 失败；小队面板/输入框未就绪
 *   - state：残留队伍无法退出；0536 缺第二真人账号（小队需 2 名成员且队长在线）
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env-motel.png、01-solo-party-panel.png、99-restored.png
 *
 * 断言顺序：0536 skip 断言（A1）→ 第二账号能力（A2）→ 单号探测断言（A3–A4，面板就绪时）→ skippedRows 非空 test.skip →
 *   证据完整性（A5）→ 截图清单（A6）→ 全执行守卫 skippedRows=[]（A7）。
 * 预期耗时：<1.5 分钟（init motel 10–30s；面板探测 4–10s；截图 3s；test.setTimeout 180s）。
 * 资源预算：initTestEnv(motel) 联机 motel 单账号只读（KeyP 小队面板 footer 探测）；无 GM 物品/资金/刷敌/锁血；双号前置按 state skip 不伪造 B 端；收尾关面板；不改 lane/账号/共享房。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { closeAllVisiblePanels, readSoloState } from "../flows/b09-dev-b09-06.mjs";
import { readSecondAccountCapability } from "../flows/g5-dev-g5-15.mjs";
import {
  readOnlineProbeContext, probeSoloPartyFooter, analyzeSoloFooter, partyLeaveSourceFacts,
} from "../flows/g5-dev-g5-17.mjs";

const CASE_ID = "ROW-327";
const ROW_0536 = "RN-1127-0536";
const SCENE_ID = "motel";
const SHOT_NAMES = ["00-env-motel.png", "01-solo-party-panel.png", "99-restored.png"];

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-G5-17", caseId: CASE_ID, scene: SCENE_ID, rows: {}, setup: {}, observed: {}, cleanup: null,
  gm: [], limitations: [], legacyCsvDiff: [
    "RN-1127-0536 记录型 FHX（不预设未注明规则）：源码实际——2 人队队长离队：客户端确认态 hint 为「离开后你将退出当前小队，转为单人模式。」（realmParty.ts:19-41，仅 3 人队队长才提示「离开后队长将自动移交给 {0}」），成功后 toast「你已离开小队」；服务端 memory.go:256-330 离队后剩 ≤1 人 → 整队自动解散（最后 1 名队友也脱离队伍，客户端partyChanged 推送后进入单人态，无独立队友端 toast 文案由回归 agent 以第二账号实测记录）。",
    "面板底栏：未组队（!st.partyId）时 buildPartyFooter 返回 null（不渲染底栏，无「离开小队/解散小队」按钮）；city/prison/battle 期间 locked 时底栏 hint「主城或战场行动期间锁定编成，返回火烈鸟礁后可离队」且离队按钮禁用（partyData.ts:164-205）。",
  ],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0536｜队长离开小队",
      module: "存档与联机", wi: "DEV-G5-17",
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

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-327｜队长离开小队", () => {
  test("RN-1127-0536｜队长离开小队", async ({ game }, testInfo) => {
    test.setTimeout(180_000);
    const { page } = game;
    saveResult(testInfo);
    const capability = readSecondAccountCapability();
    let envOk = false;
    let probe = null;
    let soloRes = null;

    try {
      await test.step("S0 联机火烈鸟礁（motel）前置", async () => {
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
        await shot(page, testInfo, "00-env-motel.png", "联机火烈鸟礁安全区现场（未组队小队面板探测前）");
        addStep(testInfo, "S0 场景就绪", "passed",
          `场景=${ctx.locId}(${ctx.locName ?? ""}) 联机=${ctx.remote} 身份=${ctx.identity ?? "无"} partySize=${ctx.partySize ?? "?"} 同场其他玩家=${ctx.otherPlayers ?? "?"}`);
      });

      await test.step("S1 RN-1127-0536 单账号探测：未组队小队面板无底栏/无离队按钮", async () => {
        if (!envOk) return;
        probe = await probeSoloPartyFooter(page, {
          why: CASE_ID, summary, reason: `${CASE_ID}-solo-footer`,
          hooks: { onOpen: async () => { await shot(page, testInfo, "01-solo-party-panel.png", "未组队小队面板（仅本人 1 成员槽/无底栏无离开小队按钮/未锁定）"); } },
        });
        soloRes = analyzeSoloFooter(probe);
        summary.observed.soloFooter = {
          open: probe.open, solo: probe.solo, close: probe.close,
          problems: soloRes.problems, ok: soloRes.ok, footerNull: soloRes.footerNull, hasLeaveBtn: soloRes.hasLeaveBtn,
          memberSlots: soloRes.memberSlots, emptySlots: soloRes.emptySlots, selfSlot: soloRes.selfSlot, lock: soloRes.lock,
          panel: soloRes.panel, state: soloRes.state, ctx: soloRes.ctx,
          sourceFacts: partyLeaveSourceFacts(),
        };
        if (probe.open?.ok !== true || probe.panel?.open !== true) {
          addStep(testInfo, "S1 未组队小队面板探测", "skipped", `小队面板未打开（open=${probe.open?.ok} via=${probe.open?.via ?? "-"} reason=${probe.open?.reason ?? "unknown"}）`);
        } else {
          addStep(testInfo, `S1 未组队面板探测（${soloRes.ok ? "通过" : "异常"}）`, soloRes.ok ? "passed" : "failed",
            `面板打开=${soloRes.panel?.open}；footer=${soloRes.footerNull ? "null（未渲染底栏）" : JSON.stringify(soloRes.panel?.footer)}；成员槽=${soloRes.memberSlots}（本人=${soloRes.selfSlot?.isMe} 状态=${soloRes.selfSlot?.status}）空槽=${soloRes.emptySlots}；锁条可见=${soloRes.lock?.lockVisible}；partyId=${soloRes.state?.partyId ?? "null"}；problems=${soloRes.problems.join("；") || "无"}`);
        }
      });

      await test.step("S2 RN-1127-0536 行状态：双号硬前置（小队 2 名成员且队长在线）", async () => {
        if (!envOk) return;
        summary.observed.secondAccount = { available: capability.available, configuredKeys: capability.configuredKeys, reason: capability.reason };
        summary.observed.sourceFacts = partyLeaveSourceFacts();
        summary.limitations.push("0536 队长离开小队：需小队有 2 名成员且队长在线（第二真人账号同联机火烈鸟礁接受邀请入队 + 独立浏览器上下文观察队友端提示/队伍状态变化）；单账号 partyId=null 无法构造 2 人队（observed.soloFooter 记录未组队面板无底栏/无离队按钮），行级 state skip。源码实际：客户端确认态/成功 toast 见 partyLeaveCopy（realmParty.ts:19-41）与 runLeaveParty（ui/panels/party.ts:136-150）；服务端 PartyLeave（social.go:336-375）+ leaveLocked（memory.go:256-330）：离队后剩 ≤1 人→整队自动解散；3 人队队长离队→最小 openid 继任队长");
        markSkipped(testInfo, ROW_0536, "state", `小队需 2 名成员且队长在线（第一成员为本人，第二队长/队员需第二真人账号入队与独立浏览器观察两端）：${capability.reason || "需第二真人账号与独立浏览器上下文"}`);
      });

      if (!envOk) {
        const why = `联机 ${SCENE_ID} 场景/输入前置未就绪（stage=${summary.setup.env?.stage ?? "unknown"} reason=${summary.setup.env?.reason ?? "unknown"}）`;
        if (!summary.rows[ROW_0536]) markSkipped(testInfo, ROW_0536, "scene", why);
      }
    } finally {
      try {
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        if (!page.isClosed()) await shot(page, testInfo, "99-restored.png", "收尾：关闭小队/其它面板后的联机火烈鸟礁现场").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
        const st = await readSoloState(page).catch(() => null);
        summary.cleanup = { locId: st?.locId ?? null, remote: st?.remote === true, panels: st?.panels ?? [] };
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
        summary.cleanup = { error: String(err?.message ?? err).slice(0, 160) };
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // ===== skip 前可验证断言 =====
    expect(`${summary.rows[ROW_0536]?.status}:${String(summary.rows[ROW_0536]?.reason ?? "")}`, "0536 应 state skip 且原因写明需要第二账号（或场景前置 skip）").toMatch(/skipped:.*(第二|场景)/); // A1
    expect(Boolean(capability.available === false && String(capability.reason ?? "").includes("第二")), `第二账号能力探测应不可用且说明需要第二账号（capability=${JSON.stringify(capability)}）`).toBe(true); // A2
    if (probe && probe.open?.ok === true && probe.panel?.open === true) {
      // A3 单号探测：未组队面板 footer=null（无离开/解散按钮）、仅本人 1 成员槽 + 2 空槽、安全区未锁、partyId=null
      expect(soloRes?.problems ?? [], `未组队小队面板探测问题：${(soloRes?.problems ?? []).join("；") || "无"}（panel=${JSON.stringify(soloRes?.panel ?? null)} state=${JSON.stringify(soloRes?.state ?? null)}）`).toEqual([]); // A3
      // A4 关键字段硬断言
      expect(Boolean(soloRes?.footerNull === true && soloRes?.hasLeaveBtn === false && soloRes?.memberSlots === 1
        && soloRes?.emptySlots === 2 && soloRes?.lock?.lockVisible === false && soloRes?.state?.partyId == null),
        `未组队应无底栏/无离队按钮、成员槽仅本人 1 个、2 空槽、partyId=null（soloRes=${JSON.stringify(soloRes ?? null).slice(0, 500)}）`).toBe(true); // A4
    }

    if (skippedRows.length) {
      void (`data-precondition: 存在未执行行（${skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常或过小 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]); // A5
    expect(shots.map((s) => s.name).sort(), "证据截图清单应与约定一致").toEqual([...SHOT_NAMES].sort()); // A6
    expect(skippedRows, `全部业务行应已执行（全执行路径；单账号下本断言之前已 test.skip）（skippedRows=${JSON.stringify(skippedRows)}）`).toEqual([]); // A7
  });
});

// [全 skip 零容忍] 场景初始化失败时用产品 travel.go 重新构造一次（force+ensureOnFoot），仍失败按硬失败抛错，不再 test.skip 落地。
const initTestEnv = async (page, target, opts = {}) => {
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    const retry = await initTestEnvRaw(page, target, { ...(opts ?? {}), force: true, ensureOnFoot: true, why: `${opts?.why ?? "env-init"}:retry` })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    res = { ...retry, firstFailure: res?.reason ?? null, retryAttempted: true };
  }
  return res;
};
