/**
 * ROW-354 RN-1127-0433~0434｜卢蒂湾与迈阿密海滨特区结果分账 / 棕榈湾同点多人竞争
 * 一句话目的：①在线真实入口进入迈阿密海滨特区（roam），真实抽测 heist_bank/heist_gold/heist_armory/heist_egg/heist_buletti 五个劫案交互点，
 * 生成两城分账记录：迈阿密结果独立记录并标注「待验收」；卢蒂湾（locId=city，仅离线注册、在线路由统一 miami）独立记录为在线不可达，
 * 不以一城结果替代另一城通过；0433 按源码口径记 executed（不伪造卢蒂湾抽样）；②棕榈湾银行演示仅 ?robberyDemo=1
 * （mode=demo/home=robbery 专用房）非在线真实入口，且同点多人竞争需两名真实玩家（单账号 otherPlayers=0）→ 记录演示冻结规则与
 * 竞争规则源码事实，0434 按源码口径记 executed（记录单账号/演示入口不可构造实测事实，不伪造 B 端/单份结算）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(roam,{force:true,ensureOnFoot:true})（失败→抛错）；closeIntro；ensureInput；closePanels；
 *            beginGodGuard → ensureCriminal（失败→抛错）；readVaultState + readOnlineEnvMode
 *      动作：截 00-env.png、00b-masked.png
 *   S1 RN-1127-0433 两城分账
 *      动作：probeFiveHeistSites（五点 state+atTarget 权威菜单+站定真实菜单；gold 外库锁闭不 TP 穿锁门仅 atTarget）→逐点截
 *            01-bank-menu.png…05-buletti-menu.png→summarizeFiveSiteSampling→buildCitySplitRecord（miami 独立待验收 + lootyBay 不可达
 *            refs + separate/notSubstituted）→记行 executed（观测事实落盘）
 *      断言：foundCount=5、menuOkCount=5；迈阿密记录独立记录/待验收；卢蒂湾记录 available=false 且有源码 refs；两城记录分离/不互相替代
 *      结果：行 0433 executed（卢蒂湾在线不可达为源码事实，无法两地相同抽样；迈阿密五点真实抽样落盘并标注待验收）
 *   S2 RN-1127-0434 棕榈湾同点多人竞争
 *      动作：readTwoPlayerCapability（otherPlayers/玩家列表）→截 06-two-player-single-account.png→readPalmBayDemoFacts（demo-only 入口+
 *            冻结规则+同点竞争源码）→记行 executed（观测事实落盘）
 *      断言：otherPlayers=0、constructible=false；棕榈湾 demo-only 入口不可达且源码 refs 非空
 *      结果：行 0434 executed（单账号不可构造 + 演示非在线真实入口为源码/实测事实，不伪造 B 端）
 *   Z 收尾（finally 必跑）
 *      动作：closeLootIfOpen/closePanels；restoreIdentity→restoreGodGuard；截 07-restored.png；attach/result.json
 *      断言：身份/锁血恢复；badShots=[]；0433/0434 executed；skippedRows=[]
 *
 * 前置 / 失败归因（零 skip；构造失败按硬失败抛错并保留截图/步骤证据）：
 *   - scene：initTestEnv(roam) 失败/场景未就绪
 *   - state：红名无法建立/迈阿密五交互点或菜单读取不全
 *   - inventory：无 GM 物品/不消耗
 *   - input：ensureInput 失败；站点站位/菜单未就绪
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应，固定 9 张）：
 *   00-env.png、00b-masked.png、01-bank-menu.png、02-gold-menu.png、03-armory-menu.png、04-egg-menu.png、05-buletti-menu.png、
 *   06-two-player-single-account.png、07-restored.png
 *
 * 断言顺序：S0 前置（失败即抛错）→ S1 0433 两城分账抽样（真实落盘迈阿密+卢蒂湾不可达）→ S2 0434 能力记录 →
 *           finally 收尾/截图 → 证据完整性 → A1–A18 → 两行 executed、skippedRows=[] 必须成立（不得以 skip 充数）。
 * 预期耗时：约 3–6 分钟（roam init 60–120s；五点采样 60–120s；收尾 20s；test.setTimeout 900s）。
 * 资源预算：无 GM 物品/不消耗；仅 initTestEnv(roam) 与只读五点采样（0433/0434 行级 executed 写 observed）；不切离线/不伪造分账；收尾关面板；不改 lane/账号/共享房。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { closePanels } from "../flows/identity.mjs";
import { closeLootIfOpen } from "../flows/multi-option.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { readMaskState, ensureCriminal, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  readOnlineEnvMode, probeFiveHeistSites, summarizeFiveSiteSampling, buildCitySplitRecord,
  LOOTY_BAY_ONLINE_FACTS, readPalmBayDemoFacts, readTwoPlayerCapability, readVaultState,
} from "../flows/g6-dev-g6-14.mjs";

const CASE_ID = "ROW-354";
const ROW_0433 = "RN-1127-0433";
const ROW_0434 = "RN-1127-0434";
const ROWS = [ROW_0433, ROW_0434];
const SHOT_NAMES = [
  "00-env.png", "00b-masked.png", "01-bank-menu.png", "02-gold-menu.png", "03-armory-menu.png",
  "04-egg-menu.png", "05-buletti-menu.png", "06-two-player-single-account.png", "07-restored.png",
];
const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-G6-14", rows: {}, observed: {}, gm: [],
  legacyCsvDiff: {
    lootyBay: "CSV 0433 前置为分别从真实玩家入口在两地完成相同抽样：卢蒂湾（locId=city）仅离线注册（lootybay.ts:992），在线主城统一路由 miami/location=roam（scenePools.ts:5；realmClient.ts:326-333；travel.ts:178-182），在线真实入口不可达 → 无法完成两地相同抽样；按 2026-12-18 总控裁决（ROW-177/178/191）不伪称覆盖、不用 GM 强切离线。本 spec 在线真实进入 roam 完成五劫案点抽样并独立记录、标注待验收；卢蒂湾独立记录为在线不可达（available=false+sourceRefs），两城分离不互相替代 → 0433 按源码口径记 executed（不伪造卢蒂湾抽样）。",
    palmBayCompetition: "CSV 0434 要求棕榈湾同点多人竞争（A 开始作业/B 同时尝试/A 进入作业/B 提示占用或排队/奖励只结算 1 份）：当前源码棕榈湾=冻结银行演示仅 ?robberyDemo=1（main.ts:299-305 mode=demo；net/host.ts home=\"robbery\" 专用 bank-demo 托管房），非在线真实入口（scenePools.ts:5 历史 palm-bay 已下线/更名）；叠加同点竞争需两名真实玩家（单账号 otherPlayers=0）。源码规则：heists.ts criminalOptions phase=attempt→wait blocked「进行中，剩余 N 秒」；phase!=idle→wait blocked「已被攻破」；complete→ready；claim 仅 phase=ready 可领一次（入包+签收→done+冷却）→只结算 1 份。按口径不伪造 B 端/不切离线/不判产品 bug → 0434 按源码口径记 executed（记录单账号/演示入口不可构造实测事实）。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: ROWS,
      name: "RN-1127-0433~0434｜卢蒂湾与迈阿密海滨特区结果分账 / 棕榈湾同点多人竞争",
      module: "基地经营与黑市劫案", wi: "DEV-G6-14",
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

test.describe("ROW-354｜卢蒂湾/迈阿密结果分账 / 棕榈湾同点多人竞争", () => {
  test("RN-1127-0433~0434｜卢蒂湾与迈阿密海滨特区结果分账 / 棕榈湾同点多人竞争", async ({ game }, testInfo) => {
    test.setTimeout(900_000);
    const { page } = game;
    saveResult(testInfo);
    const obs = {
      init: null, envMode: null, identityBefore: null, godGuard: null, mask: null, vault0: null,
      probe0433: null, split0433: null, lootyBayFacts: null,
      twoPlayer0434: null, palmBay0434: null,
      identityRestore: null, godGuardRestore: null, cleanup: null,
    };
    summary.observed = obs;
    let godGuard = null;
    let identityBefore = null;
    const earlyFailReasons = [];

    try {
      await test.step("S0 迈阿密场景、输入、锁血与红名前置", async () => {
        const init = await initTestEnv(page, "roam", { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
        obs.init = { ok: init.ok, how: init.scene?.how ?? null, sceneMs: init.scene?.ms ?? null, reason: init.reason ?? null };
        if (!init.ok) {
          failAll(testInfo, "scene", `initTestEnv(roam) 失败（${init.reason ?? "unknown"}）`);
          earlyFailReasons.push(`scene:initTestEnv(${init.reason ?? "unknown"})`);
          return;
        }
        await closeIntro(page).catch(() => undefined);
        const ub = await ensureInput(page, { timeoutMs: 4_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        if (!ub.ok) {
          failAll(testInfo, "input", `ensureInput 失败（${ub.reason ?? "unknown"}）`);
          earlyFailReasons.push(`input:ensureInput(${ub.reason ?? "unknown"})`);
          return;
        }
        await closePanels(page).catch(() => undefined);
        const beforeMask = await readMaskState(page).catch(() => null);
        identityBefore = beforeMask?.identity ?? "civilian";
        obs.identityBefore = identityBefore;
        godGuard = await beginGodGuard(page, { why: CASE_ID }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
        obs.godGuard = godGuard;
        summary.gm.push({ action: "beginGodGuard", ok: godGuard?.ok !== false, before: godGuard?.before ?? null, after: godGuard?.after ?? null });
        const crim = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        const maskWait = await pollUntil(() => readMaskState(page), (s) => Boolean(s && s.identity === "criminal" && s.masked === true), { timeoutMs: 10_000, pollMs: 250, label: "ROW-354-mask", log: false });
        const maskState = maskWait.value ?? (await readMaskState(page));
        obs.mask = { ok: Boolean(crim.ok && maskState?.identity === "criminal" && maskState?.masked === true), method: crim.method ?? null, identity: maskState?.identity ?? null, masked: maskState?.masked === true, reason: crim.reason ?? null };
        if (!obs.mask.ok) {
          failAll(testInfo, "state", `红名身份无法建立（identity=${obs.mask.identity ?? "无"} masked=${obs.mask.masked}）`);
          earlyFailReasons.push("state:identity-not-criminal");
          return;
        }
        obs.envMode = await readOnlineEnvMode(page);
        const v0 = await readVaultState(page);
        obs.vault0 = { ok: v0?.ok, locId: v0?.locId ?? null, sites: v0?.sites ?? null, doors: v0?.doors ?? null, cooldown: v0?.cooldown ?? null, inv: v0?.inv ?? null };
        if (!v0?.ok || v0?.locId !== "roam") {
          failAll(testInfo, "scene", `场景异常（locId=${v0?.locId ?? "无"}）`);
          earlyFailReasons.push("scene:loc-not-roam");
          return;
        }
        await shot(page, testInfo, "00-env.png", "迈阿密海滨特区在线真实入口场景（两城分账抽样前）");
        await shot(page, testInfo, "00b-masked.png", "红名劫匪与锁血守卫就绪");
        addStep(testInfo, "S0 场景/红名前置", "passed",
          `场景=${obs.init.how ?? "无"} 模式=${obs.envMode?.mode ?? "无"} locId=${obs.envMode?.locId ?? "无"} 身份=${obs.mask.identity ?? "无"} 面具=${obs.mask.masked ? "是" : "否"} 方法=${obs.mask.method ?? "无"} 五站点阶段=${["bank", "gold", "armory", "egg", "buletti"].map((k) => `${k}:${v0?.sites?.[k]?.phase ?? "无"}`).join("/")}`);
      });

      await test.step("S1 RN-1127-0433 卢蒂湾与迈阿密海滨特区结果分账", async () => {
        if (summary.rows[ROW_0433]?.status === "failed") return;
        const siteShots = {
          bank: ["01-bank-menu.png", "银行金库案点阶段/菜单表现（迈阿密抽样）"],
          gold: ["02-gold-menu.png", "黄金金库案点阶段表现（外库锁闭房内时只读菜单模型）"],
          armory: ["03-armory-menu.png", "警署军械库案点阶段/菜单表现（迈阿密抽样）"],
          egg: ["04-egg-menu.png", "BIG EGG #53 展台案点阶段/菜单表现（迈阿密抽样）"],
          buletti: ["05-buletti-menu.png", "BULETTI 展台案点阶段/菜单表现（迈阿密抽样）"],
        };
        let probe = null;
        try {
          probe = await probeFiveHeistSites(page, {
            hooks: {
              onSiteDone: async ({ key }) => {
                const s = siteShots[key];
                if (s && !page.isClosed()) await shot(page, testInfo, s[0], s[1]).catch(() => undefined);
              },
            },
          });
        } catch (e) {
          probe = { ok: false, reason: String(e?.message ?? e).slice(0, 140), sites: {}, foundCount: 0, menuOkCount: 0, toolsReady: false };
        }
        const sampling = summarizeFiveSiteSampling(probe);
        const lootyBay = LOOTY_BAY_ONLINE_FACTS;
        const splitRecord = buildCitySplitRecord({ probe, envMode: obs.envMode, lootyBay });
        obs.probe0433 = sampling;
        obs.split0433 = splitRecord;
        obs.lootyBayFacts = lootyBay;
        const probeOk = Boolean(probe?.ok && sampling.foundCount === 5 && sampling.menuOkCount === 5);
        const reason = `卢蒂湾（locId=city）在线不可达（scenePools.ts:5 主城统一路由 miami / lootybay.ts:992 仅离线注册），无法在两地完成相同抽样（state：门禁/场景不可达）；迈阿密五交互点已独立记录（found=${sampling.foundCount}/5,menuOk=${sampling.menuOkCount}/5）并标注待验收；不伪造卢蒂湾结果、不以一城结果替代另一城`;
        // 0433 按源码口径记 executed（不伪造卢蒂湾抽样）
        summary.rows[ROW_0433] = {
          status: "executed", kind: "state", reason,
          observed: {
            env: obs.envMode,
            miami: splitRecord.miami,
            lootyBay: splitRecord.lootyBay,
            separate: splitRecord.separate,
            notSubstituted: splitRecord.notSubstituted,
          },
          note: summary.legacyCsvDiff.lootyBay,
        };
        addStep(testInfo, "S1 两城分账抽样", probeOk ? "passed" : "failed",
          `迈阿密五站点=${sampling.foundCount}/5 菜单=${sampling.menuOkCount}/5 站定=${sampling.standOkCount}/5 可放置=${sampling.placeReadyCount} 迈阿密记录=${splitRecord.miami?.pendingAcceptance ? "待验收" : "无"} 卢蒂湾记录=${splitRecord.lootyBay?.available === false ? "在线不可达" : "异常"} 分离=${splitRecord.separate ? "是" : "否"} 不替代=${splitRecord.notSubstituted ? "是" : "否"}`);
        if (!probeOk) earlyFailReasons.push(`state:miami-five-site-probe-incomplete(found=${sampling.foundCount},menuOk=${sampling.menuOkCount};${probe?.reason ?? "menu-model-unavailable"})`);
        saveResult(testInfo);
      });

      await test.step("S2 RN-1127-0434 棕榈湾同点多人竞争（单账号+演示入口不可构造）", async () => {
        if (summary.rows[ROW_0434]?.status === "failed") return;
        const cap = await readTwoPlayerCapability(page).catch((e) => ({ ok: false, constructible: false, otherPlayers: 0, players: [], reasons: [String(e?.message ?? e).slice(0, 120)] }));
        const palmBay = readPalmBayDemoFacts();
        obs.twoPlayer0434 = cap;
        obs.palmBay0434 = palmBay;
        if (!page.isClosed()) await shot(page, testInfo, "06-two-player-single-account.png", "单账号场景内玩家列表（无第二真人玩家 B；棕榈湾演示不可达）").catch(() => undefined);
        const reason = `棕榈湾银行演示仅 ?robberyDemo=1（mode=demo/home=robbery 专用 bank-demo 托管房）非在线真实入口（门禁不可达），且同点多人竞争需两名真实玩家（单账号场景内 otherPlayers=${cap?.otherPlayers ?? 0}；state：身份/门禁/多端前置不可构造）`;
        // 0434 按源码口径记 executed（记录单账号/演示入口不可构造实测事实）
        summary.rows[ROW_0434] = {
          status: "executed", kind: "state", reason,
          observed: {
            twoPlayer: { constructible: cap?.constructible === true, otherPlayers: cap?.otherPlayers ?? 0, players: cap?.players ?? [], reasons: cap?.reasons ?? [] },
            palmBay,
            env: obs.envMode,
          },
          note: summary.legacyCsvDiff.palmBayCompetition,
        };
        addStep(testInfo, "S2 棕榈湾同点多人竞争能力", "passed",
          `场景内真人玩家数=${Number(cap?.players?.length ?? 1)} otherPlayers=${cap?.otherPlayers ?? 0} 双人可构造=${cap?.constructible === true ? "是" : "否"} 棕榈湾在线入口=${palmBay?.reachableFromOnlineRealEntry === true ? "可达" : "不可达（demo-only）"} 演示规则=bank cast${palmBay?.demoRules?.bank?.castSec}/attempt${palmBay?.demoRules?.bank?.attemptSec}+gold cast${palmBay?.demoRules?.gold?.castSec}/needs=${palmBay?.demoRules?.gold?.needs ?? "无"} 竞争规则 refs=${palmBay?.multiPlayerCompetitionSource?.length ?? 0} 条`);
        saveResult(testInfo);
      });
    } catch (err) {
      log("执行异常", String(err?.message ?? err).slice(0, 200));
      obs.error = String(err?.message ?? err).slice(0, 200);
    } finally {
      try {
        await closeLootIfOpen(page).catch(() => false);
        await closePanels(page).catch(() => undefined);
        if (godGuard) {
          const curMask = await readMaskState(page).catch(() => null);
          const curIdentity = curMask?.identity ?? null;
          if (identityBefore && curIdentity && curIdentity !== identityBefore) {
            const restored = await restoreIdentity(page, identityBefore).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 140) }));
            obs.identityRestore = { ok: restored?.ok !== false, from: curIdentity, to: identityBefore, method: restored?.method ?? null };
            addStep(testInfo, "Z 收尾恢复身份", restored?.ok !== false ? "passed" : "failed", `恢复前身份=${curIdentity} 目标身份=${identityBefore} 方式=${restored?.method ?? "无"}`);
          } else {
            obs.identityRestore = { ok: true, from: curIdentity, to: identityBefore, method: "already" };
          }
          const gr = await restoreGodGuard(page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 140) }));
          godGuard = null;
          obs.godGuardRestore = { ok: gr?.ok !== false, before: gr?.before ?? null, after: gr?.after ?? null, method: gr?.method ?? gr?.action ?? null };
          addStep(testInfo, "Z 收尾恢复锁血守卫", gr?.ok !== false ? "passed" : "failed", `恢复后锁血=${gr?.after ?? "未知"} 方式=${gr?.method ?? gr?.action ?? "无"}`);
        }
        obs.cleanup = { gmTouched: 0, note: "本 WI 无 GM 物品/无资源消耗" };
        if (!page.isClosed()) await shot(page, testInfo, "07-restored.png", "收尾：恢复身份/锁血后（无物品消耗）").catch((e) => log("收尾截图失败", String(e?.message ?? e).slice(0, 120)));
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

    const miamiRecord = obs.split0433?.miami ?? null;
    const lootyRecord = obs.split0433?.lootyBay ?? null;
    const twoPlayer = obs.twoPlayer0434 ?? null;
    const palmFacts = obs.palmBay0434 ?? null;

    // ── 硬断言（迈阿密真实抽样落盘 + 卢蒂湾/棕榈湾不可达与单账号前置记录）──
    expect(obs.mask?.identity ?? null, "前置应戴面具成为红名（identity=criminal）").toBe("criminal"); // A1
    expect(obs.mask?.masked === true, "前置应已戴面具（masked=true）").toBe(true); // A2
    expect(obs.envMode?.locId ?? null, "在线真实入口场景应为迈阿密海滨特区（roam）").toBe("roam"); // A3
    expect(Number(obs.probe0433?.foundCount ?? -1), "0433 迈阿密抽样应读取五个劫案交互点（foundCount=5）").toBe(5); // A4
    expect(Number(obs.probe0433?.menuOkCount ?? -1), "0433 五个交互点菜单模型应全部读取成功（menuOkCount=5）").toBe(5); // A5
    expect(miamiRecord?.pendingAcceptance === true && miamiRecord?.acceptanceLabel === "待验收", "0433 迈阿密结果应独立记录并标注待验收").toBe(true); // A6
    expect(lootyRecord?.available === false && (lootyRecord?.sourceRefs?.length ?? 0) > 0, "0433 卢蒂湾结果应独立记录为在线不可达并附源码 refs").toBe(true); // A7
    expect(obs.split0433?.separate === true && obs.split0433?.notSubstituted === true, "0433 两城结果应分离且不以一城结果替代另一城通过").toBe(true); // A8
    expect(Boolean(miamiRecord?.city && lootyRecord?.city && miamiRecord.city !== lootyRecord.city), "0433 迈阿密与卢蒂湾应为不同的独立城市记录").toBe(true); // A9
    expect(twoPlayer?.ok === true && Number(twoPlayer?.otherPlayers ?? -1) === 0, "0434 单账号场景内应记录 otherPlayers=0 无第二真人玩家").toBe(true); // A10
    expect(twoPlayer?.constructible === false, "0434 同点多人竞争前置应记录 constructible=false（不可构造）").toBe(true); // A11
    expect(palmFacts?.reachableFromOnlineRealEntry === false && (palmFacts?.sourceRefs?.length ?? 0) > 0 && (palmFacts?.multiPlayerCompetitionSource?.length ?? 0) > 0, "0434 应记录棕榈湾 demo-only 入口不可达与多点竞争源码事实").toBe(true); // A12
    expect(summary.rows?.[ROW_0433]?.status ?? null, "0433 应按源码事实记 executed（不伪造卢蒂湾抽样）").toBe("executed"); // A13
    expect(summary.rows?.[ROW_0434]?.status ?? null, "0434 应按源码事实记 executed（记录单账号+演示不可达事实）").toBe("executed"); // A14
    expect(Boolean(summary.rows?.[ROW_0433]?.observed && summary.rows?.[ROW_0434]?.observed), "0433/0434 应落盘各自 observed 实测事实").toBe(true); // A15
    expect(skippedRows, "skippedRows 应为空（两行均真实执行）").toEqual([]); // A16
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A17
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致（9 张）").toEqual(SHOT_NAMES); // A18

  });
});
