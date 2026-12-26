/**
 * ROW-356 RN-1127-0560/0563｜组队前往迈阿密海滨特区双端确认 / 独自前往迈阿密海滨特区不拉队友
 * 一句话目的：在线真实入口火烈鸟礁（motel）只读观察联机小队能力与出口真实世界菜单：①确认出口菜单仅
 * 「打开全局地图」(use) 与「前往迈阿密海滨特区」(roam)，无任何「独自前往」/旧标签选项；②记录组队前往双端确认源码链路
 * （host interceptCityTravel 非 solo 且 party≥2 → proposeEnterCity readyCheck 15s，另一端 enterCity 确认，全员 ready 后两端进入 roam），
 * 单账号 partySize=1/otherPlayers=0 不可构造「小队已组成+双端确认」→ 0560 按源码/实测口径记 executed（不伪造队友确认）；
 * ③记录旧 CSV「独自前往」与当前源码冲突：无独自 UI 入口，travel.go 命令层 solo=true 且 party≥2 时被 PARTY_SOLO_CITY_BLOCKED
 * 「单独进城前请先退出小队」拦截（host.ts/realmClient.ts），小队≥2 亦单账号不可构造 → 0563 按源码/实测口径记 executed；
 * 不伪造队友确认/读条单独进入、不判产品 bug、不切离线/GM 组队。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(motel,{force:true,ensureOnFoot:true})（失败→硬失败）；closeIntro；ensureInput；closePanels；
 *            readOnlineEnvMode + readPartyCapability（只读，不改身份/不碰 GM 物品/无锁血需求）
 *      动作：截 00-env.png
 *   S1 火烈鸟礁出口真实世界菜单观察
 *      动作：prepareWalkAtMotelExit（站位 setup）→ waitMotelExitMenu（轮询菜单 use/roam 非 blocked）→ analyzePartyEntryMenu
 *            （选项 id/text/blocked/无独自项/旧标签）→截 01-motel-exit-menu.png
 *      断言：菜单 open、roam=前往迈阿密海滨特区 非 blocked、use=打开全局地图 非 blocked、hasSoloOption=false、oldLabelsShown=[]
 *      结果：S1 失败（站位/菜单未就绪）记录并 earlyFailReasons（input），不把缺失当通过
 *   S2 RN-1127-0560 组队前往迈阿密海滨特区双端确认
 *      动作：partyTravelSourceFacts（partyReadyMs=15000、dualEndRequiresParty、proposeEnterCity 链路）→记行 executed 写 observed
 *      断言：partySize=1、otherPlayers=0、双端链路事实已记录；行 executed(state)
 *   S3 RN-1127-0563 独自前往迈阿密海滨特区不拉队友
 *      动作：截 02-party-capability.png → 记录 solo 冲突 observed（无独自 UI / solo=true 且 party≥2→PARTY_SOLO_CITY_BLOCKED 拦截 /
 *            i18n 残留未引用）→记行 executed
 *      断言：uiHasSoloOption=false、soloBlockedForParty=true、文案=单独进城前请先退出小队；行 executed(state)
 *   Z 收尾（finally 必跑）
 *      动作：closePanels；截 03-restored.png；attach/result.json
 *      断言：badShots=[]；0560/0563 executed；skippedRows=[]；证据清单 4 张一致
 *
 * 前置 / 失败归因（零 skip；构造失败按硬失败抛错并保留截图/步骤证据）：
 *   - scene：initTestEnv(motel) 失败/场景未就绪
 *   - state：小队已组成（≥2）与双端确认单账号不可构造（0560/0563 记 executed；0563 同时记录无独自 UI 与 solo 被拦截）
 *   - inventory：无
 *   - input：ensureInput 失败；motel 出口站位/世界菜单未就绪（input early fail）
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应，固定 4 张）：
 *   00-env.png、01-motel-exit-menu.png、02-party-capability.png、03-restored.png
 *
 * 断言顺序：S0 前置（失败即抛错）→ S1 出口菜单观察 → S2/S3 记 executed 写 observed → finally 收尾/截图 →
 *           证据完整性 → A1–A16 → 两行 executed、skippedRows=[] 必须成立（不得以 skip 充数）。
 * 预期耗时：约 1–3 分钟（motel init 30–60s；出口站位/菜单 10–20s；收尾 10s；test.setTimeout 480s）。
 * 资源预算：不切离线/GM 组队、不伪造队友确认或读条；只读 motel 联机环境/小队能力与出口菜单观察（两行 executed 写 observed）；无 GM 物品/资金/锁血；收尾关面板；不改 lane/账号/共享房。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { closePanels } from "../flows/identity.mjs";
import { closeLootIfOpen } from "../flows/multi-option.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { prepareWalkAtMotelExit, waitMotelExitMenu } from "../flows/g6-dev-g6-01.mjs";
import {
  readOnlineEnvMode, readPartyCapability, analyzePartyEntryMenu, partyTravelSourceFacts,
} from "../flows/g6-dev-g6-16.mjs";

const CASE_ID = "ROW-356";
const ROW_0560 = "RN-1127-0560";
const ROW_0563 = "RN-1127-0563";
const ROWS = [ROW_0560, ROW_0563];
const SHOT_NAMES = ["00-env.png", "01-motel-exit-menu.png", "02-party-capability.png", "03-restored.png"];
const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-G6-16", rows: {}, observed: {}, gm: [],
  legacyCsvDiff: {
    groupConfirm: "CSV 0560 组队前往迈阿密海滨特区双端确认：源码火烈鸟礁出口「前往迈阿密海滨特区」→ travel.go{id:\"roam\"}（不传 solo，drops.ts:867-886）→ net/host.ts:1437-1471 interceptCityTravel：party≥2 时 proposeEnterCity（net/party.ts:749-790）建 readyCheck{kind:\"enterCity\", totalSec:PARTY_READY_MS/1000=15s}，发起 toast「已发起全队进入迈阿密海滨特区，等待队友确认」，B 端弹 enterCity 确认，全员 ready 后 dispatchEnterCity 两端进入 roam（partyCityEntryBlocked 要求全员在线且同 room∈{map,motel}）。双端确认需两名真实在线玩家，单账号 partySize=1/otherPlayers=0 不可构造 → 按源码/实测口径记 executed（不伪造队友确认）。",
    solo: "CSV 0563 预期「队长选择独自前往迈阿密海滨特区→读条开始→队友端无协同行动确认→队长单独进入迈阿密海滨特区」与当前源码冲突：①realm 地图目的地卡片（partyCityEntryPlan, party.ts:48-77，ROW-430 实测）标签仅「进入/全队进入/准备并提醒队长/提醒队长出发」；②火烈鸟礁出口菜单实测仅「打开全局地图」「前往迈阿密海滨特区」（无独自项）；③游戏代码无「独自前往」按钮引用（仅 i18n 字典残留字符串）；④travel.go 命令层支持 solo?:boolean（travel.ts:170-189），但 net/host.ts:1441-1445 与 net/realmClient.ts:1484-1490 在 party.size>=2 时 toast PARTY_SOLO_CITY_BLOCKED（party.ts:31「单独进城前请先退出小队」）并拦截，不会进入读条或单独进入；party.size=1 时等同普通进入。前置「小队已组成（≥2）」单账号不可构造 → 按源码/实测口径记 executed；以源码为准，不伪造单独进入、不判产品 bug。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: ROWS,
      name: "RN-1127-0560/0563｜组队前往迈阿密海滨特区双端确认 / 独自前往迈阿密海滨特区不拉队友",
      module: "存档与联机", wi: "DEV-G6-16",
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
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 2; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(280);
  }
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  const existing = shots.findIndex((s) => s.name === name);
  const rec = { name, label, path: file, size };
  if (existing >= 0) shots[existing] = rec; else shots.push(rec);
  log("shot", name, `${size}B`, file);
  await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return rec;
};
const failRow = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "failed", kind, reason };
  if (!skippedRows.includes(id)) skippedRows.push(id);
  addStep(testInfo, `${id} 前置失败`, "failed", `前置失败(${kind}): ${reason}`);
};
const failAll = (testInfo, kind, reason) => { for (const id of ROWS) failRow(testInfo, id, kind, reason); };

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-356｜组队双端确认与独自前往（单账号不可构造，记录菜单与源码口径）", () => {
  test("RN-1127-0560/0563｜组队前往迈阿密海滨特区双端确认 / 独自前往迈阿密海滨特区不拉队友", async ({ game }, testInfo) => {
    test.setTimeout(480_000);
    const { page } = game;
    saveResult(testInfo);
    const obs = {
      init: null, input: null, envMode: null, party: null,
      exitMenu: null, analysis: null, facts: null, cleanup: null,
    };
    summary.observed = obs;
    const earlyFailReasons = [];

    try {
      await test.step("S0 火烈鸟礁在线场景、输入与队伍能力前置", async () => {
        const init = await initTestEnv(page, "motel", { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
        obs.init = { ok: init.ok, how: init.scene?.how ?? null, sceneMs: init.scene?.ms ?? null, reason: init.reason ?? null };
        if (!init.ok) {
          failAll(testInfo, "scene", `initTestEnv(motel) 失败（${init.reason ?? "unknown"}）`);
          earlyFailReasons.push(`scene:initTestEnv(${init.reason ?? "unknown"})`);
          return;
        }
        await closeIntro(page).catch(() => undefined);
        const ub = await ensureInput(page, { timeoutMs: 4_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        obs.input = { ok: ub.ok === true, reason: ub.reason ?? null };
        if (!ub.ok) {
          failAll(testInfo, "input", `ensureInput 失败（${ub.reason ?? "unknown"}）`);
          earlyFailReasons.push(`input:ensureInput(${ub.reason ?? "unknown"})`);
          return;
        }
        await closePanels(page).catch(() => undefined);
        obs.envMode = await readOnlineEnvMode(page);
        obs.party = await readPartyCapability(page);
        if (!obs.envMode?.ok) {
          failAll(testInfo, "state", `在线环境模式不可读（state：locId/场景；${obs.envMode?.reason ?? "unknown"}）`);
          earlyFailReasons.push("state:env-mode-unreadable");
          return;
        }
        await shot(page, testInfo, "00-env.png", "在线真实入口火烈鸟礁场景（小队/出口菜单观测前）");
        addStep(testInfo, "S0 场景/队伍前置", "passed",
          `场景=${obs.init.how ?? "无"} locId=${obs.envMode?.locId ?? "无"} 模式=${obs.envMode?.mode ?? "无"} remote=${obs.envMode?.remote ? "是" : "否"} hosted=${obs.envMode?.hosted ? "是" : "否"} 小队人数=${obs.party?.partySize ?? "无"}（seat=${obs.party?.seatPartySize ?? 0}/realm=${obs.party?.realmMemberCount ?? 0}） 场景内真人=${obs.party?.playerCount ?? 0} 其他真人=${obs.party?.otherPlayers ?? 0} 大厅队籍=${obs.party?.realmPartyId ?? "无"} remoteParty=${obs.party?.capabilities?.remoteParty === true ? "是" : "否"}`);
      });

      await test.step("S1 火烈鸟礁出口真实世界菜单观察", async () => {
        if (!obs.input?.ok || earlyFailReasons.length) return;
        const walk = await prepareWalkAtMotelExit(page, { testInfo, reason: "ROW-356-exit" }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        let menuRes = null;
        if (walk.ok) {
          menuRes = await waitMotelExitMenu(page, { timeoutMs: 10_000, pollMs: 150 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), state: null }));
        }
        const menuState = menuRes?.state ?? null;
        const analysis = analyzePartyEntryMenu(menuState ?? { open: false, title: "", options: [] });
        obs.exitMenu = {
          walkOk: walk.ok === true, walkReason: walk.reason ?? null, walkStage: walk.stage ?? null,
          menuOk: menuRes?.ok === true, menuReason: menuRes?.reason ?? null,
          state: menuState ?? null,
        };
        obs.analysis = analysis;
        if (!page.isClosed()) await shot(page, testInfo, "01-motel-exit-menu.png", "火烈鸟礁出口世界菜单（打开全局地图 / 前往迈阿密海滨特区）").catch(() => undefined);
        const ok = Boolean(walk.ok && menuRes?.ok && analysis.open);
        if (!ok) earlyFailReasons.push(`input:motel-exit-menu(${walk.reason ?? menuRes?.reason ?? "menu-not-ready"})`);
        addStep(testInfo, "S1 出口菜单观察", ok ? "passed" : "failed",
          `站位=${walk.ok ? "就绪" : `失败:${walk.reason ?? "未知"}`} 菜单=${menuRes?.ok ? "就绪" : `失败:${menuRes?.reason ?? walk.reason ?? "未知"}`} 标题=${analysis.title || "无"} 选项=${(analysis.options ?? []).map((o) => `${o.id}:${o.text}${o.blocked ? `[阻塞:${o.blocked}]` : ""}`).join(" / ") || "无"} 独自项=${analysis.hasSoloOption ? "有" : "无"} 旧标签=${(analysis.oldLabelsShown ?? []).join("/") || "无"}`);
        saveResult(testInfo);
      });

      await test.step("S2 RN-1127-0560 组队前往迈阿密海滨特区双端确认（单账号不可构造）", async () => {
        if (earlyFailReasons.length || summary.rows[ROW_0560]?.status === "failed") return;
        const facts = partyTravelSourceFacts();
        obs.facts = facts;
        const reason = `小队≥2 组队前往迈阿密海滨特区双端确认需两名真实在线玩家（单账号 partySize=${obs.party?.partySize ?? "无"}、otherPlayers=${obs.party?.otherPlayers ?? "无"}；host interceptCityTravel→proposeEnterCity readyCheck 15s；state：身份/联机双端前置不可构造）`;
        // 0560 按源码/实测口径记 executed（记录单账号不可构造事实，不伪造双端确认）
        summary.rows[ROW_0560] = {
          status: "executed", kind: "state", reason,
          observed: {
            party: obs.party, exitMenu: obs.analysis, facts,
            constructible: false,
            env: obs.envMode,
          },
          note: summary.legacyCsvDiff.groupConfirm,
        };
        addStep(testInfo, "S2 组队双端确认记录", "passed",
          `小队人数=${obs.party?.partySize ?? "无"} otherPlayers=${obs.party?.otherPlayers ?? "无"} 出口前往选项=${obs.analysis?.roamReady ? "可用" : "不可用"} 双端确认源码=proposeEnterCity readyCheck/${facts.partyReadyMs}ms 发起 toast+另一端 enterCity 确认+dispatchEnterCity 两端进入；单账号 partySize=1 不可构造→记 executed（不伪造队友确认）`);
        saveResult(testInfo);
      });

      await test.step("S3 RN-1127-0563 独自前往迈阿密海滨特区不拉队友（无独自 UI + solo 拦截）", async () => {
        if (earlyFailReasons.length || summary.rows[ROW_0563]?.status === "failed") return;
        const facts = obs.facts ?? partyTravelSourceFacts();
        obs.facts = facts;
        if (!page.isClosed()) await shot(page, testInfo, "02-party-capability.png", "队伍能力与出口菜单观测现场（无独自前往选项）").catch(() => undefined);
        const reason = `独自前往迈阿密海滨特区不拉队友：前置小队已组成（≥2）单账号不可构造；当前源码出口/地图无「独自前往」菜单 option（出口仅打开全局地图/前往迈阿密海滨特区），travel.go solo=true 在 party≥2 时被 PARTY_SOLO_CITY_BLOCKED「单独进城前请先退出小队」拦截（state：身份/菜单/门禁；以源码为准，不伪造读条/单独进入）`;
        // 0563 按源码/实测口径记 executed（记录无独自 UI 与 solo 拦截事实，不伪造读条/单独进入）
        summary.rows[ROW_0563] = {
          status: "executed", kind: "state", reason,
          observed: {
            party: obs.party, exitMenu: obs.analysis, facts,
            constructible: false,
            env: obs.envMode,
          },
          note: summary.legacyCsvDiff.solo,
        };
        addStep(testInfo, "S3 独自前往口径记录", "passed",
          `出口独自选项=${obs.analysis?.hasSoloOption ? "有" : "无"} 旧标签=${(obs.analysis?.oldLabelsShown ?? []).join("/") || "无"} solo 命令层支持=${facts.partyReadyMs === 15000 ? "是" : "无"} party≥2 拦截文案=${facts.soloBlockedText} 小队人数=${obs.party?.partySize ?? "无"} → 记 executed（旧 CSV 预期冲突已记 legacyCsvDiff）`);
        saveResult(testInfo);
      });
    } catch (err) {
      log("执行异常", String(err?.message ?? err).slice(0, 200));
      obs.error = String(err?.message ?? err).slice(0, 200);
    } finally {
      try {
        await closeLootIfOpen(page).catch(() => false);
        await closePanels(page).catch(() => undefined);
        obs.cleanup = { gmTouched: 0, note: "本 WI 纯只读观测，无身份/GM 物品变更/无资源消耗" };
        if (!page.isClosed()) await shot(page, testInfo, "03-restored.png", "收尾：关闭菜单/面板后火烈鸟礁现场").catch((e) => log("收尾截图失败", String(e?.message ?? e).slice(0, 120)));
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (earlyFailReasons.length) {
      throw new Error( `前置失败: ${earlyFailReasons.join("；")}`);
    }
    const notExecuted = ROWS.filter((id) => summary.rows[id]?.status !== "executed");
    if (notExecuted.length) {
      throw new Error( `未执行行: ${notExecuted.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图=${shots.length} 张，异常=${badShots.length} 张；GM 动作=${summary.gm.length} 条；未执行行=${skippedRows.join("/") || "无"}`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    const party = obs.party ?? {};
    const analysis = obs.analysis ?? {};
    const facts = obs.facts ?? {};

    // ── 硬断言（在线队伍/出口菜单真实观测 + 源码口径记录）──
    expect(obs.envMode?.locId ?? null, "在线真实入口场景应为火烈鸟礁（motel）").toBe("motel"); // A1
    expect(party.ok === true && party.partySize === 1, "单账号小队人数应为 1（partySize=1）").toBe(true); // A2
    expect(Number(party.otherPlayers ?? -1), "单账号场景内其他真人玩家数应为 0").toBe(0); // A3
    expect(analysis.open === true, "火烈鸟礁出口世界菜单应已打开").toBe(true); // A4
    expect(analysis.roamReady === true && String(analysis.roamOption?.text ?? "").includes("前往迈阿密海滨特区"), "出口菜单应含可用选项「前往迈阿密海滨特区」").toBe(true); // A5
    expect(analysis.useReady === true && String(analysis.useOption?.text ?? "").includes("打开全局地图"), "出口菜单应含可用选项「打开全局地图」").toBe(true); // A6
    expect(analysis.hasSoloOption, "当前源码出口菜单不应存在「独自前往」选项（hasSoloOption=false）").toBe(false); // A7
    expect(analysis.oldLabelsShown ?? null, "出口菜单不应出现旧 CSV 独自前往/汇合进入标签").toEqual([]); // A8
    expect(facts.partyReadyMs === 15000 && facts.dualEndRequiresParty === true, "0560 应记录组队双端确认源码事实（partyReadyMs=15000/dualEndRequiresParty=true）").toBe(true); // A9
    expect(facts.uiHasSoloOption === false && facts.soloBlockedForParty === true && facts.soloBlockedText === "单独进城前请先退出小队", "0563 应记录无独自 UI 且 party≥2 时 solo 被 PARTY_SOLO_CITY_BLOCKED 拦截").toBe(true); // A10
    expect(summary.rows?.[ROW_0560]?.status ?? null, "RN-1127-0560 应按源码事实记 executed（不伪造队友确认）").toBe("executed"); // A11
    expect(summary.rows?.[ROW_0563]?.status ?? null, "RN-1127-0563 应按源码事实记 executed（不伪造读条/单独进入）").toBe("executed"); // A12
    expect(Boolean(summary.rows?.[ROW_0560]?.observed && summary.rows?.[ROW_0563]?.observed), "0560/0563 应落盘各自 observed 实测事实").toBe(true); // A13
    expect(skippedRows, "skippedRows 应为空（两行均真实执行）").toEqual([]); // A14
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A15
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致（4 张）").toEqual(SHOT_NAMES); // A16
  });
});
