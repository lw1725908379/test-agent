/**
 * ROW-345 RN-1127-0190｜从火烈鸟礁选前往迈阿密海滨特区并记录实际落点
 * 一句话目的：在火烈鸟礁（motel）撤离区 exit_w 世界菜单选择「前往迈阿密海滨特区」，真实按住交互键完成 1.5s 读条→加载→
 * 进入迈阿密海滨特区（roam），记录实际落点所在片区、最近入口组与人物是否在车内（不预设入口组或车内落点）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(motel,{force:true,ensureOnFoot:true})（首败按 force+ensureOnFoot 重建一次，仍失败抛错）；closeIntro；ensureInput（失败抛错）；closePanels
 *      动作：读 before（locId/identity/exit_w 交互/stats）；截 00-env.png
 *      断言：场景 motel 就绪、exit_w 存在、输入可用
 *      结果：summary.observed.before
 *   S1 选择「前往迈阿密海滨特区」
 *      前置：findExitStand(exit_w) 动态站位 → tpToPoint（GM 站位 setup）→ faceTarget(exit_w)
 *      动作：轮询产品世界菜单（readWorldMenuState）出现 id=roam 文本含「前往迈阿密海滨特区」非 blocked → 真实滚轮选中 roam；截 01-exit-menu.png
 *      断言：菜单 title 含跨海港口大桥；option roam 文本匹配且 blocked=null；selectedId=roam
 *      结果：menu/selection 写入 summary.observed；失败 → input/state 记 failed 行并硬失败
 *   S2 按住交互键读条并加载进入迈阿密（不可逆跨图）
 *      前置：S1 已选中 roam
 *      动作：guard.act 内按住交互键 E → 轮询 action{itId=exit_w,t>0} 启动（中段截 02-cast.png）→ 继续按住直到读条完成/loading 可见/
 *            framenavigated → 松开键 → waitForLocId(roam)（≤120s）→ waitPendingClear（新版本迈阿密加载约 50–90s）→ 等待 locId=roam 且 loading 不可见；截 03-arrived-roam.png
 *      断言：读条启动（castItId=exit_w）；transitionObserved（castCompleted/loadingSeen/navCount>0）；到达 locId=roam；loadingVisible=false
 *      结果：cast/arrival 明细写 summary.observed.cast；读条未启动 → input 记 failed 行并硬失败；读条启动后未到达由硬断言判失败
 *   S3 记录实际落点与所在片区
 *      前置：S2 到达 roam
 *      动作：readMiamiLanding：player xyz/yaw/inCar/vehicle、identity、loadingVisible、zone、最近 miami_enter_* 入口组与距离、
 *            入口组片区名映射（MIAMI_ENTRIES）/最近 mapDistricts 片区锚点（name/dist）、stats/guideDone/vehicleUid；截 04-landing-recorded.png
 *      断言：落点已记录（坐标为数字、inCar 为布尔）；入口组推断为 miami_enter_* 且最近距离≤15m（不预设具体组）；片区名非空；
 *            到达身份=civilian；loading 不可见
 *      结果：summary.rows["RN-1127-0190"] 写 executed + landing/menu/cast 摘要
 *   Z 收尾（finally 必跑）
 *      动作：exitVehicleIfAny（若在车长按 E 下车）+ closePanels；截 05-restored.png；attach steps + result.json 增量
 *      断言：截图齐全 >1KB（badShots=[]）；unmetRows=[]；行 status=executed
 *
 * 前置 / 前置不足条件（零 skip；仅记录归因 kind，不落地 test.skip）：
 *   - scene：initTestEnv(motel) 失败/场景未就绪；exit_w 交互缺失（state：交互点/场景）
 *   - input：ensureInput 失败（焦点/遮挡/loading）；findExitStand 无合法站位或 TP 失败；世界菜单未出现 roam 项/滚轮选不中；按住交互键未启动读条
 *   - state：exit 菜单 roam 项被 blocked（桥封锁/当前状态不可离开）
 *   - inventory：无消耗（不读/不改背包/现金）
 *   - 说明：读条已启动但未到达/加载未完成属产品/环境失败，保留失败证据并硬断言失败，不 skip。
 *   - 零 skip 口径（2026-12-18 用户口径）：前置由 GM/travel.go/运行时 TP 构造；失败记 failed 行与中文步骤，
 *           由末尾 unmetRows=[]、行 status=executed 与 A1–A15 硬断言判失败，保留截图/result.json 现场；不为测试通过放宽阈值。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、01-exit-menu.png、02-cast.png、03-arrived-roam.png、04-landing-recorded.png、05-restored.png
 *
 * 断言顺序：S0 前置（失败抛错）→ S1 菜单/选择（失败记 failed 行）→ S2 读条启动（未启动记 failed 行）→ S2 到达观测（硬断言）→
 *           S3 落点读取/截图 → finally 收尾/截图 → unmetRows 非空记 failed 汇总步骤（不跳过）→ 证据完整性 → A1–A15。
 * 预期耗时：约 2–4 分钟（motel init 30–70s；站位/菜单 10–20s；读条+加载+到达 roam 30–60s；落点/截图 10s；test.setTimeout 600s）。
 * 资源预算：GM 仅 setup 一辆 rental（gmCall spawnVehicle）+ TP 站位；无 GM 物品/资金；真实跨图离开（一次性、不可逆，失败即停不重放）；收尾 exitVehicleAndClose/关面板；不改 lane/账号/共享房。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { closePanels } from "../flows/identity.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  EXIT_ID, readEscapeState, prepareRoamSelection, holdRoamExitAndObserve, readMiamiLanding, exitVehicleIfAny,
} from "../flows/g6-dev-g6-05.mjs";

// [零 skip] 场景初始化失败时用产品 travel.go 重建一次（force+ensureOnFoot），仍失败按硬失败抛错，不再跳过用例。
const initTestEnv = async (page, target, opts = {}) => {
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    const retry = await initTestEnvRaw(page, target, { ...(opts ?? {}), force: true, ensureOnFoot: true, why: `${opts?.why ?? "env-init"}:retry` })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    res = { ...retry, firstFailure: res?.reason ?? null, retryAttempted: true };
  }
  return res;
};

const CASE_ID = "ROW-345";
const CASE_ROW = "RN-1127-0190";
const SHOT_NAMES = ["00-env.png", "01-exit-menu.png", "02-cast.png", "03-arrived-roam.png", "04-landing-recorded.png", "05-restored.png"];
const steps = [];
const shots = [];
const unmetRows = [];
const summary = {
  wi: "DEV-G6-05", rows: {}, observed: {}, gm: [],
  legacyCsvDiff: {
    landing: "CSV 要求记录落点片区与是否在车内，不预设入口组或车内落点；源码 motel→roam 走 travel.go→enterCity(g,\"civilian\",MIAMI_ID) 随机 pickMiamiEntry 16 组（cityMaps.ts:10-30,74-81），步行落位按 worldOpening 人行道规则横移约 2.6–4.2m；本 spec 按 loc.def.spawns 最近 miami_enter_* 组 + MIAMI_ENTRIES 片区名 + 最近 mapDistricts 锚点记录，不硬判具体入口组。",
    menuTitle: "motel exit 菜单 title=it.data.name||it.label（drops.ts:852-889）即「跨海港口大桥」，option id=roam 文本「前往迈阿密海滨特区」。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: CASE_ROW,
      name: "RN-1127-0190｜从火烈鸟礁选前往迈阿密海滨特区并记录实际落点",
      module: "搜刮与收益", wi: "DEV-G6-05",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
      summary,
    }, null, 2));
  } catch { /* ignore */ }
};
const attachSteps = async (testInfo) => {
  await testInfo.attach("steps", {
    body: Buffer.from(JSON.stringify({ steps, summary, unmetRows, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2)),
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
  return { file, size };
};
const rowFailed = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "failed", kind, reason };
  if (!unmetRows.includes(id)) unmetRows.push(id);
  addStep(testInfo, `${id} 前置不足`, "failed", `前置未满足(${kind}): ${reason}`);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-345｜迈阿密进城与落点记录", () => {
  test("RN-1127-0190｜从火烈鸟礁选前往迈阿密海滨特区并记录实际落点", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    const obs = {
      init: null, before: null, menu: null, cast: null, landing: null, cleanup: null,
    };
    summary.observed = obs;
    try {
      await test.step("S0 火烈鸟礁场景与输入前置", async () => {
        const init = await initTestEnv(page, "motel", { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
        obs.init = { ok: init.ok, how: init.scene?.how ?? null, sceneMs: init.scene?.ms ?? null, reason: init.reason ?? null };
        if (!init.ok) {
          const failMsg = `前置未满足： 环境初始化失败（scene：${init.reason ?? "unknown"}；已按 force+ensureOnFoot 重建一次）`;
          rowFailed(testInfo, CASE_ROW, "scene", failMsg);
          addStep(testInfo, "S0 前置构造失败（零 skip）", "failed", failMsg);
          throw new Error(failMsg);
        }
        await closeIntro(page).catch(() => undefined);
        const ub = await ensureInput(page, { timeoutMs: 4_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        if (!ub.ok) {
          const failMsg = `前置未满足： 输入被阻塞（input：${ub.reason ?? "unknown"}）`;
          rowFailed(testInfo, CASE_ROW, "input", failMsg);
          addStep(testInfo, "S0 前置构造失败（零 skip）", "failed", failMsg);
          throw new Error(failMsg);
        }
        await closePanels(page).catch(() => undefined);
        const before = await readEscapeState(page, { exitId: EXIT_ID });
        obs.before = {
          locId: before.locId, locKind: before.locKind, identity: before.identity,
          inCar: before.player?.inCar ?? null, exitInter: before.exitInter, exitRadius: before.exitRadius,
          stats: before.stats, panels: before.panels,
        };
        if (before.locId !== "motel" || !before.exitInter) {
          const failMsg = `前置未满足： 火烈鸟礁或 exit_w 交互未就绪（state：locId=${before.locId ?? "无"} exit=${before.exitInter?.id ?? "无"}）`;
          rowFailed(testInfo, CASE_ROW, "state", failMsg);
          addStep(testInfo, "S0 前置构造失败（零 skip）", "failed", failMsg);
          throw new Error(failMsg);
        }
        await shot(page, testInfo, "00-env.png", "火烈鸟礁场景与 exit_w 出口就绪");
        addStep(testInfo, "S0 场景与输入前置", "passed",
          `场景=${before.locId ?? "无"} 身份=${before.identity ?? "无"} 出口=${before.exitInter?.id ?? "无"}(${before.exitInter?.label ?? "无"}) 半径=${before.exitRadius ?? "无"} 在车内=${before.player?.inCar ? "是" : "否"} 进城统计=${before.stats?.visit_city ?? "无"}`);
      });

      await test.step("S1 在撤离区菜单选择「前往迈阿密海滨特区」", async () => {
        // [零 skip] 行守卫不再静默 return：前序前置不足直接按硬失败抛错，保留 failed 行/步骤与截图。
        if (unmetRows.length) {
          const failMsg = `前置未满足： 存在未执行行（${unmetRows.join("、")}），不允许跳过行继续`;
          addStep(testInfo, "行守卫（零 skip）", "failed", failMsg);
          throw new Error(failMsg);
        }
        const prep = await prepareRoamSelection(page, { testInfo, reason: CASE_ID }).catch((e) => ({ ok: false, stage: "input", reason: String(e?.message ?? e).slice(0, 140) }));
        obs.menu = prep;
        if (prep.ok) summary.gm.push({ action: "TP 站位(setup motel exit_w)", point: prep.prep?.stand ?? null, ok: true });
        if (!prep.ok) {
          const kind = prep.stage === "state" ? "state" : "input";
          rowFailed(testInfo, CASE_ROW, kind, `出口菜单/选择未就绪（${prep.stage ?? "?"}:${prep.reason ?? "unknown"}）`);
          return;
        }
        const analysis = prep.menu?.analysis ?? {};
        await shot(page, testInfo, "01-exit-menu.png", "火烈鸟礁跨海港口大桥菜单（选中前往迈阿密海滨特区）");
        addStep(testInfo, "S1 选择「前往迈阿密海滨特区」", "passed",
          `菜单标题=${analysis.title ?? "无"} 选项=${(analysis.options ?? []).map((o) => `${o.id}:${o.text}${o.blocked ? `(阻塞:${o.blocked})` : ""}`).join(" | ") || "无"} 选中=${prep.selection?.selectedId ?? "无"}`);
      });

      await test.step("S2 按住交互键读条并加载进入迈阿密海滨特区", async () => {
        // [零 skip] 行守卫不再静默 return：前序前置不足直接按硬失败抛错，保留 failed 行/步骤与截图。
        if (unmetRows.length) {
          const failMsg = `前置未满足： 存在未执行行（${unmetRows.join("、")}），不允许跳过行继续`;
          addStep(testInfo, "行守卫（零 skip）", "failed", failMsg);
          throw new Error(failMsg);
        }
        let castShotDone = false;
        const cast = await holdRoamExitAndObserve(page, {
          testInfo, reason: CASE_ID, exitId: EXIT_ID,
          onCastMid: async () => { if (!castShotDone && !page.isClosed()) { castShotDone = true; await shot(page, testInfo, "02-cast.png", "出口读条中（前往迈阿密海滨特区）"); } },
        }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), castStarted: false, castItId: null, transitionObserved: false, loadingSeen: false, navCount: 0, after: null }));
        obs.cast = {
          ok: cast.ok, reason: cast.reason ?? null, castStarted: cast.castStarted === true, castItId: cast.castItId ?? null,
          castDuration: cast.castDuration ?? null, lastT: cast.lastT ?? null, castCompleted: cast.castCompleted === true,
          loadingSeen: cast.loadingSeen === true, loadingSamples: cast.loadingSamples ?? 0,
          navCount: cast.navCount ?? 0, navUrls: cast.navUrls ?? [],
          transitionObserved: cast.transitionObserved === true, arrival: cast.arrival ?? null,
          before: cast.before ?? null, after: cast.after ?? null,
        };
        if (!cast.castStarted && !cast.transitionObserved) {
          rowFailed(testInfo, CASE_ROW, "input", `按住交互键未启动 exit_w 读条（${cast.reason ?? "cast-not-started"}）`);
          return;
        }
        if (cast.after?.locId === "roam" && !page.isClosed()) {
          await shot(page, testInfo, "03-arrived-roam.png", "读条完成加载后到达迈阿密海滨特区");
        }
        addStep(testInfo, "S2 按住读条并到达迈阿密", cast.ok ? "passed" : "failed",
          `读条启动=${cast.castStarted ? "是" : "否"} 动作目标=${cast.castItId ?? "无"} 读条时长=${cast.castDuration ?? "无"} 读条完成=${cast.castCompleted ? "是" : "否"} 加载屏可见=${cast.loadingSeen ? "是" : "否"} 页面导航次数=${cast.navCount ?? 0} 到达场景=${cast.after?.locId ?? "无"} 加载页可见=${cast.after?.loadingVisible ? "是" : "否"} 身份=${cast.after?.identity ?? "无"} 原因=${cast.reason ?? "无"}`);
      });

      await test.step("S3 记录实际落点所在片区与车内状态", async () => {
        // [零 skip] 行守卫不再静默 return：前序前置不足直接按硬失败抛错，保留 failed 行/步骤与截图。
        if (unmetRows.length) {
          const failMsg = `前置未满足： 存在未执行行（${unmetRows.join("、")}），不允许跳过行继续`;
          addStep(testInfo, "行守卫（零 skip）", "failed", failMsg);
          throw new Error(failMsg);
        }
        const landing = await readMiamiLanding(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        obs.landing = landing;
        if (!page.isClosed()) {
          await shot(page, testInfo, "04-landing-recorded.png", "到达迈阿密海滨特区后的实际落点与片区记录");
        }
        if (landing?.ok) {
          summary.rows[CASE_ROW] = {
            status: "executed",
            arrivedLoc: obs.cast?.after?.locId ?? null,
            identity: landing.identity,
            inCar: landing.player?.inCar === true,
            entryGroup: landing.entryGroup,
            entryDistrictLabel: landing.entryDistrictLabel,
            district: landing.district,
            zone: landing.zone,
            stats: landing.stats,
            note: summary.legacyCsvDiff.landing,
          };
        }
        addStep(testInfo, "S3 记录落点与片区", landing?.ok ? "passed" : "failed",
          `场景=${landing?.locId ?? "无"} 身份=${landing?.identity ?? "无"} 坐标=(${landing?.player?.x ?? "无"},${landing?.player?.z ?? "无"}) 在车内=${landing?.player?.inCar ? "是" : "否"} 车辆=${landing?.player?.vehicle?.defId ?? "无"} 入口组推断=${landing?.entryGroup?.group ?? "无"} 距离=${landing?.entryGroup?.dist ?? "无"} 片区=${landing?.district?.name ?? landing?.entryDistrictLabel ?? "无"} 加载页可见=${landing?.loadingVisible ? "是" : "否"} 进城统计=${landing?.stats?.visit_city ?? "无"}`);
        saveResult(testInfo);
      });
    } catch (err) {
      log("执行异常", String(err?.message ?? err).slice(0, 200));
      obs.error = String(err?.message ?? err).slice(0, 200);
    } finally {
      try {
        const cleanup = await exitVehicleIfAny(page, { testInfo, reason: "ROW-345-cleanup" }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
        obs.cleanup = cleanup;
        await closePanels(page).catch(() => undefined);
        if (!page.isClosed()) await shot(page, testInfo, "05-restored.png", "收尾：面板清理与状态恢复").catch((e) => log("收尾截图失败", String(e?.message ?? e).slice(0, 120)));
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // [零 skip] 末尾汇总只记 failed 步骤，不抛错/不跳过：由后续 unmetRows=[] 与 rows.*.status=executed 硬断言判失败。
    if (unmetRows.length) {
      addStep(testInfo, "Z 前置未满足汇总", "failed", `前置未满足： 存在未执行行（${unmetRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图=${shots.length} 张，异常=${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    // ── 硬断言（只读产品权威状态/DOM 契约）──
    const roamOpt = obs.menu?.menu?.analysis?.roam ?? null;
    expect(JSON.stringify(obs.menu?.menu?.analysis?.options ?? []), "出口菜单应包含「前往迈阿密海滨特区」项").toContain("前往迈阿密海滨特区"); // A1
    expect(roamOpt?.blocked ?? null, "「前往迈阿密海滨特区」项应可操作（blocked=null）").toBeNull(); // A2
    expect(obs.menu?.selection?.selectedId ?? null, "滚轮应选中 id=roam 项").toBe("roam"); // A3
    expect(obs.cast?.castItId ?? null, "按住交互键应启动 exit_w 的读条动作").toBe(EXIT_ID); // A4
    expect(obs.cast?.transitionObserved === true, "读条完成/加载屏/页面导航至少应观测到一项转场证据").toBe(true); // A5
    expect(obs.cast?.after?.locId ?? null, "加载完成后应进入迈阿密海滨特区（locId=roam）").toBe("roam"); // A6
    expect(obs.cast?.after?.loadingVisible, "到达后加载屏应不可见").toBe(false); // A7
    expect(obs.landing?.identity ?? null, "进城后身份应为普通游客（civilian）").toBe("civilian"); // A8
    expect(typeof obs.landing?.player?.x === "number" && typeof obs.landing?.player?.inCar === "boolean", "落点应记录玩家坐标与是否在车内（布尔）").toBe(true); // A9
    expect(Boolean(obs.landing?.entryGroup && /^miami_enter_[a-z]+$/.test(String(obs.landing.entryGroup.group)) && Number(obs.landing.entryGroup.dist) <= 15), "落点应可推断到最近 miami_enter_* 入口组（≤15m，不预设具体组）").toBe(true); // A10
    expect(Boolean(obs.landing?.district?.name || obs.landing?.entryDistrictLabel), "应记录落点所在片区（最近 mapDistricts 锚点或入口组片区映射）").toBe(true); // A11
    expect(summary.rows?.[CASE_ROW]?.status ?? null, "RN-1127-0190 行状态应为 executed").toBe("executed"); // A12
    expect(unmetRows, "RN-1127-0190 不应跳过（skip 不算通过）").toEqual([]); // A13
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A14
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A15
  });
});
