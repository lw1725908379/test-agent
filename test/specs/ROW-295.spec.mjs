/**
 * ROW-295 RN-1127-0499~0500｜HUD 可进入后从冲突页进入战场 / 查看销售中心一号机库战场
 * 一句话目的：等待/读取 HUD「可进入」提示后从帮派面板冲突页进入已预约的帮战战场，核对集结区与准备倒计时（0499）；
 * 准备结束后读取战场右上角战况 HUD 与占旗进度条，记录战场场景/位置与战斗过程表现（0500）。
 * 步骤链：S0 前置 → 0499 HUD 可进入+冲突页进入+准备阶段 → 0500 准备结束战场与战况 HUD → Z 收尾。WI DEV-G4-05 batch=G4。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次前置：initTestEnv(motel,{force:true,ensureOnFoot:true})；test.use({scene:false}) 与 cases.json selfScene:true 同步；
 *   - 预约来源只读产品状态：`backend.clan.battleOffers()` / realm.contests（status=scheduled、sides 含本帮、roster[openid]=本帮、
 *     now∈[prepare, entryEnd)）；缺失时仅做 Admin `clan.battle.list` 只读核对，不使用其他账号 openid、不伪造预约、不硬改战争状态；
 *     单账号无法构造有效帮战预约（Admin clan.battle.schedule 需 ≥2 活跃账号）时两行 data-precondition(state) 跳过；
 *   - 状态驱动等待：进入战场（整页交接/场景加载）与战况阶段转换（准备阶段→交战阶段/战斗结束）全部 pollUntil，不固定 sleep 当就绪；
 *   - 断言只读产品 DOM/状态：HUD 任务栈 `li.rn-pc-task-row[data-task-id="war_entry"/"war_progress"].is-war`、冲突页 `article.rn-pc-gv-war[data-war-id]`、
 *     战场 loc（war:/battle）+ `def.warLayout`/zones（war_rally_a/b、war_flag_zone）、`.rn-pc-battle-hud .rn-pc-bh-text` 阶段与倒计时、
 *     占旗进度 `.rn-pc-bh-track[role=progressbar]`；CSV 旧称「销售中心一号机库」与产品当前战场名仅记录 info；
 *   - 资源/清理：仅进入/观看既有或已预约场次；战斗中离开会放弃本场，收尾 best-effort 以产品 travel 回 motel 并记录结果；不修改产品代码。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：initTestEnv(motel) → closeIntro → ensureInput → shot 00-env.png
 *   RN-1127-0499 HUD 可进入后从冲突页进入战场
 *      前置：存在可用帮战预约（battleOffers 或 scheduled 含本帮/本 openid）；否则两行 data-precondition(state) skip（记录 admin 只读核对）
 *      动作：读 HUD war_entry 行 → shot 01-hud-entry.png → 打开帮派面板冲突页读卡片/进入按钮 → shot 02-conflicts-page.png
 *            → 点「进入」（当前产品直接 clan.enterBattle；如出现入场确认弹窗 .rn-pc-war-entry-dialog@realmSummon 则 shot 03-war-entry-dialog.png 并点主按钮）→ 等战场场景加载
 *            → 读 loc/warLayout/zones/玩家集结区/战况 HUD → shot 04-battle-prep.png
 *      断言：A1 问题数组空（HUD 可进入提示可见；冲突页场次卡片进入按钮可用；进入战场 loc 含 warLayout 与 war_rally_a/b/flag_zone；
 *            玩家位于本方集结区；准备阶段且倒计时 0<remaining≤7 分钟+容差）
 *      证据：01-hud-entry.png、02-conflicts-page.png、（本地）03-war-entry-dialog.png、04-battle-prep.png
 *   RN-1127-0500 查看销售中心一号机库战场
 *      动作：等准备阶段结束进入交战（或结束）→ 读 loc/名称/战况 HUD 文本与占旗进度条 → shot 05-battle-live.png → 间隔取样记录战斗过程表现
 *      断言：A2 问题数组空（战场 loc 含 warLayout；战况 HUD 可见且文本为「交战阶段/战斗结束」+ 秒数格式；占旗进度条可见且 aria-valuenow 可读、
 *            aria-valuemax=1200；记录当前战场名与 CSV 旧称「销售中心一号机库」差异仅 info）
 *      证据：05-battle-live.png
 *   Z 收尾：关面板；若仍在战场则 best-effort 产品 travel 回 motel（记录结果/残留）；shot 06-restored.png；attach steps + result.json
 *      断言：A3 skippedRows=[]（两行均 executed）；A4 截图完整性（>1KB）
 *
 * 前置 / skip 条件（data-precondition；行级继续，末尾仍有 skipped 则 test.skip，不冒充 passed）：
 *   - scene：initTestEnv(motel) 失败（场景无法建立）
 *   - input：ensureInput 失败；ESC 菜单/帮派面板入口不可达；冲突页页签/进入按钮打不开（menu/option）
 *   - state：无帮派身份；无可用帮战预约（未预约/无第二账号无法构造/场次不在入场窗口）；进入战场未完成（一次性场次/身份/场景交接前置）
 *   - inventory：不消耗背包物品
 *
 * 资源预算：不消耗现金/物品；进入战场会占据一个参战席位（离开按产品规则结算/缺席）；不使用 GM 刷敌/改归属；无 GM 写操作（仅 Admin clan.battle.list 只读）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、01-no-offer.png、01-hud-entry.png、02-conflicts-page.png、03-war-entry-dialog.png、04-battle-prep.png、05-battle-live.png、06-restored.png
 *
 * 断言顺序：每行动作后先截图/落盘，最后统一硬断言（只读产品状态/面板语义）。
 * 预期耗时：约 60–560 秒（无预约即跳过 ~30s；进入战场 15–40s；准备阶段剩余≤7 分钟；test.setTimeout 780s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { enterScene } from "../flows/scene.mjs";
import { readGangState, closeGangPanels, briefGang } from "../flows/g4-dev-g4-03.mjs";
import {
  readWarHud, findUsableBattleOffer, openGangConflicts, clickConflictJoin, confirmWarEntryDialog,
  waitBattleScene, waitBattlePhase,
} from "../flows/g4-dev-g4-05.mjs";

const CASE_ID = "ROW-295";
const CASE_IDS = ["RN-1127-0499", "RN-1127-0500"];
const steps = [];
const shots = [];
const summary = { wi: "DEV-G4-05", rows: {}, gm: [], observed: {}, cleanup: {}, legacyCsvDiff: { warEntryDialog: "旧 clanWarEntry 面板已移除：当前冲突页进入直接 backend.clan.enterBattle（ui/panels/gangLive.ts:246-261）；入场确认弹窗挂 realmSummon 的 .rn-pc-war-entry-dialog（ui/panels/realmContest.ts:139-160、realm-ui/realmContest.ts:618,647）。" } };
const PHASE_RE = /(准备阶段|交战阶段|战斗结束|系统取消)/;
const LIVE_RE = /(交战阶段|战斗结束)/;

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0499~0500｜HUD 可进入后从冲突页进入战场 / 查看销售中心一号机库战场",
      module: "基地经营与黑市劫案",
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
const skipRow = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "skipped", kind, reason };
  addStep(testInfo, id, "skipped", `data-precondition(${kind}): ${reason}`);
};
const mmssToSec = (s) => {
  const m = String(s ?? "").match(/(\d+):(\d+)/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-295｜地盘战 HUD 进入与战场观战", () => {
  test("RN-1127-0499~0500｜HUD 可进入后从冲突页进入战场 / 查看销售中心一号机库战场", async ({ game }, testInfo) => {
    test.setTimeout(780_000);
    const { page } = game;
    saveResult(testInfo);
    const observed = summary.observed;
    let problems0499 = [];
    let problems0500 = [];

    const shot = async (name, label) => {
      const file = testInfo.outputPath(name);
      let size = 0;
      for (let i = 0; i < 2; i += 1) {
        await page.screenshot({ path: file }).catch(() => undefined);
        try { size = fs.statSync(file).size; } catch { size = 0; }
        if (size > 1_000) break;
        await page.waitForTimeout(300);
      }
      shots.push({ name, label, path: file, size });
      if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
      saveResult(testInfo);
      log("shot", name, `${size}B`);
      if (size <= 1_000) throw new Error(`证据截图异常：${name}（${size} 字节）`);
      return size;
    };

    try {
      await test.step("S0 场景前置", async () => {
        const init = await initTestEnv(page, "motel", { force: true, ensureOnFoot: true, testInfo, why: "ROW-295" });
        addStep(testInfo, "S0 场景就绪", init.ok ? "passed" : "failed", `场景=motel 方式=${init.scene?.how ?? "无"} 原因=${init.reason ?? "无"}`);
        if (!init.ok) {
          for (const id of CASE_IDS) skipRow(testInfo, id, "scene", `initTestEnv(motel) 场景无法建立：${init.reason ?? "unknown"}`);
          test.skip(true, `data-precondition: 场景初始化失败（${init.reason ?? "unknown"}）`);
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) {
          for (const id of CASE_IDS) skipRow(testInfo, id, "input", `输入被阻塞（overlay/menu）：${ub.reason ?? ub.overlay?.state ?? "unknown"}`);
          test.skip(true, `data-precondition: 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
        }
        await shot("00-env.png", "场景与输入就绪");
      });

      await test.step("RN-1127-0499 HUD 可进入后从冲突页进入战场", async () => {
        const state = await readGangState(page);
        if (!state?.clan?.id) {
          skipRow(testInfo, "RN-1127-0499", "state", "无帮派身份（一次性身份前置未满足），无帮战可进入");
          skipRow(testInfo, "RN-1127-0500", "state", "无帮派身份（一次性身份前置未满足），无战场可观战");
          return;
        }
        const usable = await findUsableBattleOffer(page, state);
        observed.offer0499 = {
          ok: usable.ok, reason: usable.reason ?? null, source: usable.source ?? null,
          offer: usable.offer ? { id: usable.offer.id ?? null, target: usable.offer.target ?? null, prepare: usable.offer.prepare ?? null, close: usable.offer.close ?? null } : null,
          detail: usable.detail ?? usable.admin ?? null, stateBrief: briefGang(state),
        };
        if (!usable.ok) {
          await shot("01-no-offer.png", "无可用帮战预约现场");
          const why = `无可用帮战预约（一次性场次/身份/时段前置）：${usable.reason ?? "unknown"}`;
          skipRow(testInfo, "RN-1127-0499", "state", why);
          skipRow(testInfo, "RN-1127-0500", "state", why);
          return;
        }
        const offer = usable.offer;
        problems0499 = [];
        const hudBefore = await readWarHud(page);
        observed.hudBefore0499 = {
          locId: hudBefore?.locId ?? null, locKind: hudBefore?.locKind ?? null,
          warEntryRow: hudBefore?.warEntryRow ?? null, warProgressRow: hudBefore?.warProgressRow ?? null,
          battleHud: hudBefore?.battleHud ?? null,
        };
        await shot("01-hud-entry.png", "HUD 可进入提示");
        const conflicts = await openGangConflicts(page);
        if (!conflicts.ok) {
          skipRow(testInfo, "RN-1127-0499", "input", `冲突页/页签打不开（menu/option 前置失败）：${conflicts.reason ?? "unknown"}`);
          skipRow(testInfo, "RN-1127-0500", "state", "前置未进入战场（一次性场次）：冲突页打不开");
          return;
        }
        const wars = conflicts.panel?.conflicts?.wars ?? [];
        const card = wars.find((w) => w.id === offer.id)
          ?? wars.find((w) => w.id === offer.target || String(w.id).includes(String(offer.id ?? "")))
          ?? wars.find((w) => !w.joinDisabled) ?? null;
        observed.conflicts0499 = {
          wars: wars.map((w) => ({ id: w.id, title: w.title, kind: w.kind, size: w.size, joinText: w.joinText, joinDisabled: w.joinDisabled, joinReason: w.joinReason, prep: w.kvs })),
          chosenCard: card ? { id: card.id, joinText: card.joinText, joinDisabled: card.joinDisabled } : null,
        };
        await shot("02-conflicts-page.png", "帮派冲突页（进行中的场次卡片）");
        if (!card) {
          skipRow(testInfo, "RN-1127-0499", "state", "冲突页无可用场次卡片（一次性场次/身份/时段前置）");
          skipRow(testInfo, "RN-1127-0500", "state", "冲突页无可用场次卡片（一次性场次/身份/时段前置）");
          return;
        }
        if (card.joinDisabled) {
          const why = `冲突页进入按钮禁用（一次性场次/身份/时段前置）：${card.joinReason || "unknown"}`;
          skipRow(testInfo, "RN-1127-0499", "state", why);
          skipRow(testInfo, "RN-1127-0500", "state", why);
          return;
        }
        const click = await clickConflictJoin(page, card.id, { timeoutMs: 3_000 });
        observed.joinClick0499 = { cardId: card.id, ok: click.ok, reason: click.reason ?? null, after: click.after ?? null };
        if (click.ok && click.after?.warEntryOpen) {
          await shot("03-war-entry-dialog.png", "帮派大战入场确认弹窗（本地模式）");
          const confirmed = await confirmWarEntryDialog(page);
          observed.joinClick0499.dialog = confirmed;
          if (!confirmed.ok) {
            const why = `帮派大战入场确认失败（一次性场次/身份前置）：${confirmed.reason ?? "unknown"}`;
            skipRow(testInfo, "RN-1127-0499", "state", why);
            skipRow(testInfo, "RN-1127-0500", "state", why);
            return;
          }
        }
        const entered = await waitBattleScene(page, { timeoutMs: 120_000, pollMs: 500 });
        const hudPrep = entered.hud ?? await readWarHud(page);
        observed.battleEnter0499 = {
          entered: entered.ok, reason: entered.reason ?? null,
          locId: hudPrep?.locId ?? null, locKind: hudPrep?.locKind ?? null, locName: hudPrep?.locName ?? null,
          warLayout: hudPrep?.warLayout ?? null, zones: hudPrep?.zones ?? [], player: hudPrep?.player ?? null,
          battleHud: hudPrep?.battleHud ?? null, warProgressRow: hudPrep?.warProgressRow ?? null,
        };
        if (!entered.ok) {
          const why = `进入战场未完成（一次性场次/身份/场景交接前置）：${entered.reason ?? "unknown"}`;
          skipRow(testInfo, "RN-1127-0499", "state", why);
          skipRow(testInfo, "RN-1127-0500", "state", why);
          return;
        }
        await shot("04-battle-prep.png", "战场准备阶段（集结区与倒计时）");
        problems0499 = [];
        if (!hudBefore?.warEntryRow) problems0499.push("hud-war-entry-missing");
        else if (!hudBefore.warEntryRow.isWar) problems0499.push("hud-war-entry-not-war-tone");
        if (!card || card.joinDisabled) problems0499.push("conflict-card-unusable");
        if (!hudPrep?.inBattleLoc) problems0499.push("not-in-battle-loc");
        if (!hudPrep?.warLayout) problems0499.push("war-layout-missing");
        const zoneIds = (hudPrep?.zones ?? []).map((z) => z.id);
        for (const zid of ["war_flag_zone", "war_rally_a", "war_rally_b"]) {
          if (!zoneIds.includes(zid)) problems0499.push(`zone-missing:${zid}`);
        }
        const team = hudPrep?.player?.team ?? null;
        const inRallyA = hudPrep?.playerInRallyA === true;
        const inRallyB = hudPrep?.playerInRallyB === true;
        if (team === "war_a") { if (!inRallyA) problems0499.push("player-not-in-rally-a"); }
        else if (team === "war_b") { if (!inRallyB) problems0499.push("player-not-in-rally-b"); }
        else if (!inRallyA && !inRallyB) problems0499.push("player-not-in-any-rally");
        const phaseText = hudPrep?.battleHud?.text ?? "";
        const phase = hudPrep?.battleHud?.phase ?? (PHASE_RE.exec(hudPrep?.warProgressRow?.title ?? "")?.[1] ?? null);
        const isPrep = phase === "准备阶段" || /待命/.test(hudPrep?.warProgressRow?.title ?? "");
        if (!isPrep) problems0499.push(`not-prep-phase:${phase ?? "null"}|${phaseText.slice(0, 60)}`);
        let remainingSec = hudPrep?.battleHud?.remainingSec ?? null;
        if (remainingSec === null) {
          const fromRow = mmssToSec(hudPrep?.warProgressRow?.note ?? "");
          if (fromRow !== null) remainingSec = fromRow;
        }
        if (!(remainingSec !== null && remainingSec > 0 && remainingSec <= 450)) problems0499.push(`prep-remaining-out-of-range:${remainingSec}`);
        observed.battlePrep0499 = {
          phase, phaseText, remainingSec, team, inRallyA, inRallyB,
          rallyA: hudPrep?.rallyA ?? null, rallyB: hudPrep?.rallyB ?? null, flagZone: hudPrep?.flagZone ?? null,
          player: hudPrep?.player ?? null, warProgressRow: hudPrep?.warProgressRow ?? null,
          note: "集结区按实际攻守（layout.a/layout.b）核对，CSV 旧称「西南角/北侧」仅作语义参考",
        };
        summary.rows["RN-1127-0499"] = {
          status: "executed",
          expected: "HUD 显示可进入提示；冲突页场次可进入；进入战场 loc 含 warLayout 与攻守集结区，玩家在集结区且处于准备阶段（≤7 分钟倒计时）",
          actual: { offer: observed.offer0499, hud: observed.hudBefore0499, conflicts: observed.conflicts0499, prep: observed.battlePrep0499, problems: problems0499 },
        };
        addStep(testInfo, "RN-1127-0499 HUD 可进入后从冲突页进入战场", problems0499.length === 0 ? "passed" : "failed",
          `场次=${offer.id} 场景=${hudPrep?.locId ?? "?"}（${hudPrep?.locName ?? "?"}） 阶段=${phase ?? "?"} 剩余=${remainingSec ?? "?"}s 集结区=${team ?? "-"}:${inRallyA ? "A" : inRallyB ? "B" : "不在"} 问题=${problems0499.length}`);
        saveResult(testInfo);
      });

      await test.step("RN-1127-0500 查看销售中心一号机库战场", async () => {
        if (summary.rows["RN-1127-0499"]?.status !== "executed") {
          if (summary.rows["RN-1127-0500"]?.status !== "skipped") skipRow(testInfo, "RN-1127-0500", "state", "前置未进入战场（一次性场次/身份）");
          return;
        }
        const prep = observed.battlePrep0499;
        const waitMs = Math.min(470_000, Math.max(30_000, (Number(prep?.remainingSec ?? 420) + 45) * 1000));
        let live = await waitBattlePhase(page, "live", { timeoutMs: waitMs, pollMs: 500 });
        let hud = live.hud ?? await readWarHud(page);
        if (!live.ok && (hud?.battleHud?.phase === "战斗结束" || /结束/.test(hud?.warProgressRow?.title ?? ""))) {
          live = { ok: true, hud, reason: null };
        }
        await shot("05-battle-live.png", "准备结束后的战场与右上角战况 HUD");
        const hudState = live.hud ?? hud ?? await readWarHud(page);
        const text = hudState?.battleHud?.text ?? "";
        const hudPhase = hudState?.battleHud?.phase ?? PHASE_RE.exec(text)?.[1] ?? null;
        const rowTitle = hudState?.warProgressRow?.title ?? "";
        const sample1 = { text, phase: hudPhase, progressNow: hudState?.battleHud?.progressNow ?? null, remainingSec: hudState?.battleHud?.remainingSec ?? null, rowTitle, at: Date.now() };
        await page.waitForTimeout(2500);
        const hudState2 = await readWarHud(page);
        const sample2 = {
          text: hudState2?.battleHud?.text ?? "", phase: hudState2?.battleHud?.phase ?? PHASE_RE.exec(hudState2?.battleHud?.text ?? "")?.[1] ?? null,
          progressNow: hudState2?.battleHud?.progressNow ?? null, remainingSec: hudState2?.battleHud?.remainingSec ?? null,
          rowTitle: hudState2?.warProgressRow?.title ?? "", at: Date.now(),
        };
        observed.battleLive0500 = {
          scene: { locId: hudState?.locId ?? null, locKind: hudState?.locKind ?? null, locName: hudState?.locName ?? null },
          warLayout: hudState?.warLayout ?? null,
          zones: (hudState?.zones ?? []).map((z) => ({ id: z.id, name: z.name, x0: z.x0, z0: z.z0, x1: z.x1, z1: z.z1 })),
          battleHud: hudState?.battleHud ?? null, warProgressRow: hudState?.warProgressRow ?? null,
          samples: [sample1, sample2],
          csvOldNameNote: "CSV 旧称「销售中心一号机库」；当前产品战场由 warMap.buildWarYard 生成（name=业务名+地盘战，id=war:* 或 battle）",
        };
        problems0500 = [];
        if (!hudState?.inBattleLoc) problems0500.push("not-in-battle-loc");
        if (!hudState?.warLayout) problems0500.push("war-layout-missing");
        if (!hudState?.battleHud?.visible) problems0500.push("battle-hud-not-visible");
        if (!LIVE_RE.test(text) && !/全灭对手|占领旗帜|公会战结束/.test(rowTitle)) problems0500.push(`not-live-phase:${hudPhase ?? "null"}|${text.slice(0, 60)}`);
        if (!/·/.test(text) || !/\d+\s*s/.test(text)) problems0500.push(`hud-status-format:${text.slice(0, 60)}`);
        const pbar = hudState?.battleHud ?? null;
        if (!pbar?.progressVisible) problems0500.push("battle-progress-not-visible");
        else {
          if (!(Number.isFinite(pbar.progressNow) && pbar.progressNow >= 0)) problems0500.push(`progress-now:${pbar.progressNow}`);
          if (pbar.progressMax !== 1200) problems0500.push(`progress-max:${pbar.progressMax}`);
        }
        const zoneIds = (hudState?.zones ?? []).map((z) => z.id);
        if (!zoneIds.includes("war_flag_zone")) problems0500.push("flag-zone-missing");
        summary.rows["RN-1127-0500"] = {
          status: "executed",
          expected: "准备结束后战况 HUD 显示交战/结束与占旗进度条，战场 loc 含 warLayout 与旗区；记录场景位置与战斗表现（CSV 旧称仅 info）",
          actual: { ...observed.battleLive0500, problems: problems0500 },
        };
        addStep(testInfo, "RN-1127-0500 查看销售中心一号机库战场", problems0500.length === 0 ? "passed" : "failed",
          `场景=${hudState?.locId ?? "?"}（${hudState?.locName ?? "?"}） 阶段=${hudPhase ?? "?"} 战况=${text.slice(0, 48) || "无"} 进度=${pbar?.progressNow ?? "?"}/${pbar?.progressMax ?? "?"} 问题=${problems0500.length}`);
        saveResult(testInfo);
      });

      // 统一硬断言（对应 assert.json，按 // A* 行号同步）
      expect(problems0499, "0499 HUD 可进入提示/冲突页进入/战场集结区与准备阶段核对应通过").toEqual([]); // A1
      expect(problems0500, "0500 准备结束后战场战况 HUD/占旗进度条与场景核对应通过").toEqual([]); // A2
      const skippedRows = Object.keys(summary.rows).filter((id) => summary.rows[id]?.status !== "executed");
      if (skippedRows.length > 0) {
        const detail = skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "?"}:${summary.rows[id]?.reason ?? "?"}`).join("；");
        test.skip(true, `data-precondition: 部分行未执行（${detail}）`);
      }
      expect(skippedRows, "两行业务均应执行（不允许跳过冒充通过）").toEqual([]); // A3
      const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
      expect(badShots.map((s) => s.name), "证据截图缺失或过小").toEqual([]); // A4
    } finally {
      try {
        await closeGangPanels(page).catch(() => undefined);
        const hudEnd = await readWarHud(page).catch(() => null);
        let leave = null;
        if (hudEnd?.inBattleLoc) {
          leave = await enterScene(page, "motel", { force: true, why: "ROW-295:cleanup", testInfo }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        }
        summary.cleanup = {
          ...(summary.cleanup ?? {}),
          enteredBattle: Boolean(observed.battleEnter0499?.entered),
          leftBattle: leave ? { ok: leave.ok === true, reason: leave.reason ?? null } : "未在战场",
          note: "仅进入并观看既有/已预约帮战；若中途离开可能按缺席结算（记录 leave）；未修改产品/领地；无 GM 写操作",
        };
        await shot("06-restored.png", "收尾状态").catch(() => undefined);
      } catch { /* cleanup best-effort */ }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }
  });
});
