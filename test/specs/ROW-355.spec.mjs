/**
 * ROW-355 RN-1127-0501｜完成战斗并核对结算及离场
 * 一句话目的：在线真实入口火烈鸟礁（motel）只读探测「单机地盘战已进入可完成状态」的可构造性：记录在线环境模式、
 * 是否 war:* 房间、g.s.sys.gangs 可读性、帮派/战局列表、小队人数与后端 capabilities；过滤 GM_RUN_COMMANDS 中
 * 帮派/地盘战动作；按源码事实（在线托管 war 房由服务端 cluster GangRealm.admit/prepareGangWar 下发，prepareHostedWar
 * 拒绝 externalCycle/realm；单机入口需帮派竞标/两帮战局/离线本地）判定 constructible=false 并按 data-precondition(state)
 * skip；同时记录结算/离场源码事实（阶段 7/15/8 分钟、胜负大字与结算条、WAR_PRIZE/pending/business.owner/district 变化、
 * ctl.leaveWar 仅 prep、end 到点自动送回 origin）待未来可执行环境对照；不切离线、不 GM 强构造、不伪造战斗/结算/离场。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(motel,{force:true,ensureOnFoot:true})（失败→scene skip）；closeIntro；ensureInput；closePanels；
 *            readOnlineEnvMode + readVaultState（只读，不改身份/不碰 GM 物品/无锁血需求）
 *      动作：截 00-env.png
 *   S1 RN-1127-0501 地盘战可构造性只读探测
 *      动作：readWarCapability + summarizeWarConstructibility（GM_RUN_COMMANDS 过滤帮派/地盘战动作）+ warSourceFacts；
 *            截 01-war-capability.png；skipRow(0501,state) 写 observed
 *      断言：locId=motel；envMode 可读；warCap ok 且 locIsWarRoom=false；constructible=false；gmGangWarCommands=[]；
 *            inactiveWarCount=0；reasons 记录完整（联机 hosted/离线口径/无 GM 动作）；行 skipped(state)
 *   Z 收尾（finally 必跑）
 *      动作：closePanels；截 02-restored.png；attach/result.json
 *      断言：badShots=[]；skippedRows=[RN-1127-0501]；证据清单 3 张一致
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(motel) 失败/场景未就绪
 *   - state：在线场景/模式不可读；或（固定主因）单机地盘战已进入可完成状态在在线单账号不可构造（身份/帮派竞标/两帮战局/服务端 hosted 房/无 GM 帮派战争动作；旧 CSV 前置属离线单机入口）
 *   - inventory：无
 *   - input：ensureInput 失败/面板遮挡
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应，固定 3 张）：
 *   00-env.png、01-war-capability.png、02-restored.png
 *
 * 断言顺序：S0 前置 skip → S1 能力探测记录 → skipRow(state) → finally 收尾/截图 → earlySkipReasons 则 test.skip →
 *           证据完整性 → A1–A14 → 最后因 0501 固定 state skip test.skip（skip≠passed）。
 * 预期耗时：约 1–2 分钟（motel init 30–60s；能力读取 5s；收尾 5s；test.setTimeout 420s）。
 * 资源预算：不切离线、不 GM 强构造、不伪造战斗/结算/离场；只读 motel 联机环境/帮派战局能力与 GM_RUN_COMMANDS 过滤（RN-1127-0501 行 state skip）；无 GM 物品/资金/锁血；收尾关面板；不改 lane/账号/共享房。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { closePanels } from "../flows/identity.mjs";
import { closeLootIfOpen } from "../flows/multi-option.mjs";
import { GM_RUN_COMMANDS } from "../flows/gm.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  readOnlineEnvMode, readWarCapability, summarizeWarConstructibility, warSourceFacts,
} from "../flows/g6-dev-g6-15.mjs";

const CASE_ID = "ROW-355";
const ROW_0501 = "RN-1127-0501";
const ROWS = [ROW_0501];
const SHOT_NAMES = ["00-env.png", "01-war-capability.png", "02-restored.png"];
const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-G6-15", rows: {}, observed: {}, gm: [],
  legacyCsvDiff: {
    war: "CSV RN-1127-0501 前置「单机地盘战已进入可完成状态」：当前产品地盘战分单机离线帮派战（core/systems/gangs/wars.ts warEntryStatus/joinWar，需 g.hasServer+玩家帮派在 war.bids+allowed(fight)+平民身份+party≤1）与在线托管（net/cluster.ts gangs.joinWar→GangRealm.admit→prepareGangWar→travelToGangWar；war.ts prepareHostedWar 拒绝 externalCycle/realm）。在线单账号测试池无帮派/竞标/两帮战局，GM 命令目录无帮派/地盘战动作，单机入口属离线本地非在线真实入口；按 2026-12-18 口径不切离线、不 GM 强构造、不伪称覆盖 → 行 data-precondition(state) skipped；结算/离场源码事实已记录（阶段 7/15/8 分钟、胜负大字/结算条、WAR_PRIZE[0,250000,500000,900000]、pending/business.owner/district 变化、ctl.leaveWar 仅 prep 可离场、end 到点自动送回 origin），原版数值待确认。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: ROWS,
      name: "RN-1127-0501｜完成战斗并核对结算及离场",
      module: "基地经营与黑市劫案", wi: "DEV-G6-15",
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
const skipRow = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "skipped", kind, reason };
  if (!skippedRows.includes(id)) skippedRows.push(id);
  addStep(testInfo, `${id} 跳过`, "skipped", `data-precondition(${kind}): ${reason}`);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-355｜地盘战结算与离场（在线不可构造，记录源码事实）", () => {
  test("RN-1127-0501｜完成战斗并核对结算及离场", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { page } = game;
    saveResult(testInfo);
    const obs = {
      init: null, input: null, envMode: null, warCap: null, construct: null, warFacts: null, cleanup: null,
    };
    summary.observed = obs;
    const earlySkipReasons = [];

    try {
      await test.step("S0 火烈鸟礁在线场景与输入前置", async () => {
        const init = await initTestEnv(page, "motel", { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
        obs.init = { ok: init.ok, how: init.scene?.how ?? null, sceneMs: init.scene?.ms ?? null, reason: init.reason ?? null };
        if (!init.ok) {
          skipRow(testInfo, ROW_0501, "scene", `initTestEnv(motel) 失败（${init.reason ?? "unknown"}）`);
          earlySkipReasons.push(`scene:initTestEnv(${init.reason ?? "unknown"})`);
          return;
        }
        await closeIntro(page).catch(() => undefined);
        const ub = await ensureInput(page, { timeoutMs: 4_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        obs.input = { ok: ub.ok === true, reason: ub.reason ?? null };
        if (!ub.ok) {
          skipRow(testInfo, ROW_0501, "input", `ensureInput 失败（${ub.reason ?? "unknown"}）`);
          earlySkipReasons.push(`input:ensureInput(${ub.reason ?? "unknown"})`);
          return;
        }
        await closePanels(page).catch(() => undefined);
        obs.envMode = await readOnlineEnvMode(page);
        if (!obs.envMode?.ok) {
          skipRow(testInfo, ROW_0501, "state", `在线环境模式不可读（state：locId/场景；${obs.envMode?.reason ?? "unknown"}）`);
          earlySkipReasons.push("state:env-mode-unreadable");
          return;
        }
        await shot(page, testInfo, "00-env.png", "在线真实入口火烈鸟礁场景（非战场）");
        addStep(testInfo, "S0 场景/输入前置", "passed",
          `场景=${obs.init.how ?? "无"} locId=${obs.envMode?.locId ?? "无"} 模式=${obs.envMode?.mode ?? "无"} remote=${obs.envMode?.remote ? "是" : "否"} hosted=${obs.envMode?.hosted ? "是" : "否"} hasServer=${obs.envMode?.hasServer ? "是" : "否"} externalCycle=${obs.envMode?.externalCycle ? "是" : "否"} 后端=${obs.envMode?.backendMode ?? "无"}`);
      });

      await test.step("S1 RN-1127-0501 地盘战可构造性只读探测", async () => {
        if (!obs.input?.ok || skippedRows.includes(ROW_0501)) return;
        const warCap = await readWarCapability(page);
        const construct = summarizeWarConstructibility({ envMode: obs.envMode, warCap, gmCommands: GM_RUN_COMMANDS });
        const facts = warSourceFacts();
        obs.warCap = warCap;
        obs.construct = construct;
        obs.warFacts = facts;
        await shot(page, testInfo, "01-war-capability.png", "地盘战可构造性只读探测现场（当前在线场景 motel，非 war:* 战场）");
        const reason = `单机地盘战已进入可完成状态在在线单账号不可构造（state：身份/门禁/帮派竞标/服务端 hosted 战局；locId=${warCap?.locId ?? "无"}，constructible=${construct.constructible}，GM 帮派/地盘战命令=${construct.gmGangWarCommands.length}，未结束战局=${construct.inactiveWarCount}）；在线托管 war 房仅由服务端 cluster GangRealm.admit/prepareGangWar 下发（prepareHostedWar 拒绝 externalCycle/realm）；旧 CSV 前置属离线单机入口，按 2026-12-18 口径不切离线、不 GM 强构造`;
        skipRow(testInfo, ROW_0501, "state", reason);
        summary.rows[ROW_0501] = {
          status: "skipped", kind: "state", reason,
          observed: { env: obs.envMode, warCap, construct, sourceFacts: facts },
          note: summary.legacyCsvDiff.war,
        };
        addStep(testInfo, "S1 地盘战可构造性探测", "passed",
          `locId=${warCap?.locId ?? "无"} 在战场房=${warCap?.locIsWarRoom === true ? "是" : "否"} 战局可读=${warCap?.gangsSysReadable === true ? "是" : "否"} 未结束战局=${construct.inactiveWarCount} 帮派数=${Array.isArray(warCap?.gangs) ? warCap.gangs.length : "不可读"} 小队人数=${construct.partySize} 可构造=${construct.constructible ? "是" : "否"} GM帮派/战局命令=${construct.gmGangWarCommands.length} 原因=${construct.reasons.length} 条（${construct.reasons.slice(0, 3).join("；")}） 结算/离场源码事实=阶段${facts.timings.prepSec}/${facts.timings.fightSec}/${facts.timings.endSec}秒 奖金${facts.prizes.join("/")} 离场=${facts.leave?.end ? "已记录" : "无"}`);
        saveResult(testInfo);
      });
    } catch (err) {
      log("执行异常", String(err?.message ?? err).slice(0, 200));
      obs.error = String(err?.message ?? err).slice(0, 200);
    } finally {
      try {
        await closeLootIfOpen(page).catch(() => false);
        await closePanels(page).catch(() => undefined);
        obs.cleanup = { gmTouched: 0, note: "本 WI 纯只读探测，无 GM 写操作/无资源消耗" };
        if (!page.isClosed()) await shot(page, testInfo, "02-restored.png", "收尾：关闭面板后在线场景现场").catch((e) => log("收尾截图失败", String(e?.message ?? e).slice(0, 120)));
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (earlySkipReasons.length) {
      throw new Error( `data-precondition: ${earlySkipReasons.join("；")}`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图=${shots.length} 张，异常=${badShots.length} 张；GM 动作=${summary.gm.length} 条；跳过行=${skippedRows.join("/") || "无"}`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    const warCap = obs.warCap ?? {};
    const construct = obs.construct ?? {};
    const facts = obs.warFacts ?? {};

    // ── 硬断言（只读在线环境/地盘战不可构造记录）──
    expect(obs.envMode?.locId ?? null, "在线真实入口场景应为火烈鸟礁（motel）").toBe("motel"); // A1
    expect(obs.envMode?.ok === true && typeof obs.envMode?.mode === "string", "在线环境模式应可读取（mode 字段）").toBe(true); // A2
    expect(warCap?.ok === true && warCap?.locIsWarRoom === false, "地盘战能力应可读且当前不在 war:* 战场房间").toBe(true); // A3
    expect(construct?.constructible, "在线单账号地盘战可构造性应为 false").toBe(false); // A4
    expect(construct?.gmGangWarCommands ?? null, "GM 命令目录不应含帮派/地盘战动作").toEqual([]); // A5
    expect(Number(construct?.inactiveWarCount ?? -1), "未观测到未结束地盘战战局（inactiveWarCount=0）").toBe(0); // A6
    expect(Number(construct?.reasons?.length ?? 0), "不可构造原因应完整记录（至少 3 条）").toBeGreaterThanOrEqual(3); // A7
    expect(construct?.onlineManaged === true, "应记录在线托管模式（remote/hosted/externalCycle 之一）").toBe(true); // A8
    expect(facts?.prizes?.length === 4 && facts?.timings?.prepSec === 420 && facts?.timings?.fightSec === 900 && facts?.timings?.endSec === 480 && (facts?.sourceRefs?.length ?? 0) > 0, "应记录地盘战阶段/奖金/离场结算源码事实").toBe(true); // A9
    expect(summary.rows?.[ROW_0501]?.status ?? null, "RN-1127-0501 行状态应为 skipped").toBe("skipped"); // A10
    expect(summary.rows?.[ROW_0501]?.kind ?? null, "RN-1127-0501 跳过类型应为 state").toBe("state"); // A11
    expect(skippedRows, "skippedRows 应仅包含 RN-1127-0501").toEqual([ROW_0501]); // A12
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A13
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致（3 张）").toEqual(SHOT_NAMES); // A14

    throw new Error( `data-precondition: ${ROW_0501} 单机地盘战已进入可完成状态在在线单账号不可构造（state：帮派竞标/服务端 hosted 战局/离线单机入口；skip≠passed）`);
  });
});
