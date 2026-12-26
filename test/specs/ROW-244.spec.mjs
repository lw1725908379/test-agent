/**
 * ROW-244 RN-1127-0243/0244/0247｜致命伤后进入倒地且1秒后可爬行 / 倒地约1秒后按F放弃 / 救援进度条可见并完成
 * 一句话目的：一次前置内用非 kill 致命伤害触发产品倒地，立刻按 W 与产品状态允许爬行后按 W 对比位移，
 *             长按 F 走产品放弃流程；再用真实 AI 巡警同僚（SwitchToPolice + GM 刷巡逻警 AI）救援倒地角色。
 *             步骤链 S0 → A1(0243) → A2(0244) → A3(0247) → Z 收尾。
 *
 * 设计原则（rn-spec-batch-upgrade §5.1 / G1-plan §8）：
 *   - 单 test / 一次前置：倒地是一次性污染性状态（清场景/身份/HP），顺序敏感（先倒地→爬行→放弃），拆开会重复自伤与归一；
 *     每行保留独立 前置未满足 与独立断言块：某行前置不满足只记该行 skipped 与首因，不中断后续行；
 *   - 全部等待产品状态驱动（waitForCombatState 等 downed / crawlEnabled / alive，超时 6–8 秒），固定 sleep 只作按键防抖；
 *   - 硬断言只读产品权威字段（action.kind / action.canMove / hp / alive / 位移米数）；文案/toast/救援读条只记 info；
 *   - 输入全部经 guard.act，且按 W 的 act 必须 aliveProbe:false（门禁自带 W 200ms 探针会污染「倒地瞬间无位移」读数）；
 *   - 先截图/落盘（result.json 增量），最后统一断言；finally 必跑 GM 归一与身份恢复。
 *
 * 业务流（单 test，一次前置）：
 * S0 前置（一次）：initTestEnv(roam, force, ensureOnFoot) → ensureScene(roam) → ensureCriminal（红名，0243 前提）→
 *   prepareOpenSpot（爬行位移净空）→ 记录 identityBefore / 战斗状态 / registryKey 预算读活；
 *   GM 归一能力自检（gmPlayerState(normal)/gmHeal 用于 Z 段，不制造断言值）。
 *   证据：ROW-244-00-env.png；结果：可控战斗场景与开阔站位就位。
 *
 * A1 RN-1127-0243「致命伤后进入倒地且 1 秒后可爬行」
 *   前置：红名、在城市场景、GM 自伤可用；致命伤若直接死亡/被捕（downed.eligible 排除项）→ 前置未满足(state) 跳过行并记首因。
 *   动作：gmSelfDamage({amount:hp+armor+100})（非 kill 致命伤害，让 downed 系统 goDown）→ waitForCombatState 等 downed===true && action.kind==="downed"（8 秒）
 *     → 立即 act(holdKeyMeasure("w",300), aliveProbe:false) 读位移 → waitForCombatState 等 crawlEnabled===true（6 秒，downed.ts:387 每帧刷新）
 *     → act(holdKeyMeasure("w",700), aliveProbe:false) 读位移。
 *   断言：① 倒地动作 kind="downed"（action.kind）② 倒地瞬间按 W 位移 |dist| < 0.3 米（action.walk.dist，S11 噪声下限）
 *         ③ 产品允许爬行后按 W 位移 > 0.05 米（action.move.dist，0.65 米/秒 × 0.7 秒）；crawlEnabled / downLeftSec / downPool 记 steps。
 *   证据：ROW-244-243-down.png、ROW-244-243-early-w.png、ROW-244-243-crawl.png。
 *   结果：仍在倒地（未被放弃），供 A2 继续使用；一次性倒地状态登记在 rows，不做第二次自伤。
 *
 * A2 RN-1127-0244「倒地约 1 秒后按 F 放弃」
 *   前置：A1 后仍倒地且 crawlEnabled=true（即倒地超过 1 秒）、vehicle 键可解析（运行时 keymap，默认 KeyF）；
 *         F 键双义：heal=KeyF 与倒地放弃 vehicle=KeyF 共存，必须走 combat.giveUpDowned 长按路径（G1 §3.2）。
 *   动作：act(giveUpDowned(holdMs=GIVE_UP_HOLD_SEC*1000+300), aliveProbe:false) → waitForCombatState 等 alive===false（8 秒）。
 *   断言：① hp=0（hp）② 倒地动作已消失（action.gone，读 action?.kind 为 null）；
 *         「你放弃了，流血而死」toast/放弃确认文案只记 info（action.label / text-check）。
 *   证据：ROW-244-244-giveup-before.png、ROW-244-244-giveup-after.png。
 *   结果：角色进入死亡结算（deadT 记录）；Z 段 gmPlayerState(normal) + gmHeal 归一。
 *
 * A3 RN-1127-0247「救援进度条可见并完成」
 *   前置：单账号用产品真实同僚救援：gmPlayerState(normal)+gmHeal → ensurePolice（GM switchIdentity police）→
 *         gmSpawnBots(police,1) 刷巡逻警 AI → 非 kill 致命伤害使玩家倒地（downed.ts 7 秒读条、站起 50 HP）。
 *   动作：等待巡警 AI assistDownedOfficer 走到身边 startRevive（action.kind=heal 无 item），采样读条进度并等救起。
 *   断言：A9 action.kind=heal、A10 进度推进 >0.3s、A11 角色起身、A12 救起 HP>0、A13 三行均 executed。
 *   证据：ROW-244-247-rescue.png；结果：进度条推进并完成救起，HP=REVIVE_HP(50)。
 *
 * Z 收尾：finally 必跑 cleanupG1DownCase（gmPlayerState("normal") → gmHeal → restoreIdentity → 回读），截图 ROW-244-cleanup.png
 *        → 截图完整性（每张 >1KB 且与 assert 清单一致）→ result.json 中文 steps/shots/summary → 统一硬断言；
 *        三行全部 skipped 才整链 test.skip（skipped 不算 passed）。
 *
 * 前置 / skip 条件（全部 前置未满足；按 kind 分组；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：initTestEnv / ensureScene(roam) 失败、坏页或 loading 未清（guardMapGate 已接 waitPendingClear）。
 *   - state：红名身份未建立、致命伤直接死亡/被捕、倒地动作未同步、crawlEnabled 未打开、AI 救援读条未观测/未救起。
 *   - inventory：本 WI 不消耗背包资源；保留空分组说明（无 GM 发物）。
 *   - input：开阔点站位/TP 失败、W/F 键被 overlay 吞掉、keymap 无 vehicle 键、act 门禁失败。
 *
 * 资源预算：registryKey(realm:epoch:locId:g1-down-case:ROW-244) 跑前读活（isConsumed）；倒地/死亡是污染性状态，
 *          Z 段统一归一后不登记消耗；归一失败写入 cleanup.state 与 steps，不掩盖主断言。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   ROW-244-00-env.png、ROW-244-243-down.png、ROW-244-243-early-w.png、ROW-244-243-crawl.png、
 *   ROW-244-244-giveup-before.png、ROW-244-244-giveup-after.png、ROW-244-247-rescue-skip.png、ROW-244-cleanup.png。
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：3–6 分钟（S0 开阔点 20–40 秒；A1 自伤+两段 W 约 30 秒；A2 长按产品常量+300ms + 轮询 8 秒；Z 归一 20–30 秒）。
 */
import { test, expect } from "../fixtures.mjs";
import {
  G1_09_GIVE_UP_MS, addG1DownStep, saveG1DownResult, shotG1DownEvidence,
  initG1DownCase as initG1DownCaseRaw, triggerG1Downed, pressG1W, waitG1CrawlEnabled, giveUpG1Downed, cleanupG1DownCase,
} from "../flows/g1-dev-g1-09.mjs";
import { gmSpawnBots, gmHeal } from "../flows/gm.mjs";
import { gmPlayerState } from "../flows/gm-extra.mjs";
import { ensurePolice } from "../flows/g1-dev-g1-11.mjs";
import { readCombatState } from "../flows/combat.mjs";

// [全 skip 零容忍] 环境初始化失败时重试一次（隔离 context/产品入口重建），仍失败由调用点按硬失败抛出。
const retryOnceSetup = async (fn, label) => {
  let r = await fn().catch((e) => ({ ok: false, reason: `${label}: ${String(e?.message ?? e)}` }));
  if (!r?.ok) {
    if (r?.context && typeof r.context.close === "function") await r.context.close().catch(() => undefined);
    r = await fn().catch((e) => ({ ok: false, reason: `${label}-retry: ${String(e?.message ?? e)}` }));
  }
  return r;
};
const initG1DownCase = (page, opts = {}) => retryOnceSetup(() => initG1DownCaseRaw(page, opts), "initG1DownCase");

const ROW_ID = "ROW-244";
const SHOTS = [
  "ROW-244-00-env.png",
  "ROW-244-243-down.png", "ROW-244-243-early-w.png", "ROW-244-243-crawl.png",
  "ROW-244-244-giveup-before.png", "ROW-244-244-giveup-after.png",
  "ROW-244-247-rescue.png", "ROW-244-cleanup.png",
];

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-244｜受伤倒地死亡与重生", () => {
  test("RN-1127-0243/0244/0247｜致命伤后进入倒地且1秒后可爬行 / 倒地约1秒后按F放弃 / 救援进度条可见并完成", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    const result = {
      caseId: ROW_ID,
      name: "RN-1127-0243/0244/0247｜致命伤后进入倒地且1秒后可爬行 / 倒地约1秒后按F放弃 / 救援进度条可见并完成",
      module: "战斗与警务",
      caseIds: ["RN-1127-0243", "RN-1127-0244", "RN-1127-0247"],
      steps: [], shots: [], rows: {}, setup: null, budget: null, cleanup: null, notes: [],
    };
    saveG1DownResult(testInfo, result);
    let identityBefore = null;
    const rowFailed = (row, reason, kind = "state") => {
      result.rows[row] = { status: "failed", kind, reason };
      addG1DownStep(testInfo, result, `${row} 未执行`, "failed(前置未满足)", { kind, reason });
    };
    try {
      const init = await initG1DownCase(page, { test, testInfo });
      result.budget = init.budget ?? null;
      if (init.identityBefore) identityBefore = init.identityBefore;
      await shotG1DownEvidence(page, testInfo, result, SHOTS[0], { label: "进场现场", required: false });
      if (!init.ok) {
        addG1DownStep(testInfo, result, "整链跳过", "failed", `前置未满足： 整链前置失败（${init.reason}）`);
        { const failMsg = `前置未满足： 整链前置失败（${init.reason}）`; addG1DownStep(testInfo, result, "前置构造失败（零 skip）", "failed", { reason: failMsg }); throw new Error(failMsg); }
      }
      result.setup = { identityBefore, clearance: init.spot?.clearance ?? null, degraded: init.spot?.degraded ?? null, crim: init.crim };
      await shotG1DownEvidence(page, testInfo, result, SHOTS[0], { label: "红名与开阔站位" });
      addG1DownStep(testInfo, result, "S0 红名可控战斗场景与开阔站位", "ready", {
        红名身份: init.state.player.identity, 生命: `${init.state.player.hp}/${init.state.player.maxHp}`,
        开阔净空米: init.spot?.clearance ?? null, 降级开阔点: init.spot?.degraded ?? null, 资源预算: init.budget,
      });

      // A1 RN-1127-0243：致命伤倒地、倒地瞬间按 W、1 秒后可爬。
      const down = await triggerG1Downed(page);
      await shotG1DownEvidence(page, testInfo, result, SHOTS[1]);
      if (down.ok) {
        const early = await pressG1W(page, 300, { testInfo, reason: "ROW-244-downed-early-w" });
        await shotG1DownEvidence(page, testInfo, result, SHOTS[2]);
        const crawlGate = await waitG1CrawlEnabled(page);
        const late = crawlGate.ok ? await pressG1W(page, 700, { testInfo, reason: "ROW-244-downed-crawl-w" }) : null;
        await shotG1DownEvidence(page, testInfo, result, SHOTS[3]);
        addG1DownStep(testInfo, result, "A1 致命伤倒地与 1 秒前后按 W 位移对比", crawlGate.ok && late?.ok ? "observed" : "state-gate", {
          倒地动作: down.after.action?.kind ?? null, 倒地剩余秒: down.after.downLeftSec ?? null,
          补刀血池: down.after.player.downPool ?? null, 倒地前生命: down.before.player.hp,
          "倒地瞬间按 W 毫秒": early.ms, 倒地瞬间位移米: early.dist,
          允许爬行: crawlGate.ok, 允许爬行等待毫秒: crawlGate.ms,
          "爬行按 W 毫秒": late?.ms ?? null, 爬行动作进度秒: crawlGate.state?.action?.t ?? null,
          爬行位移米: late?.dist ?? null, 自伤回执: down.dmg?.ok !== false, 原因: crawlGate.reason ?? null,
        });
        if (early.ok && crawlGate.ok && late?.ok) {
          result.rows["RN-1127-0243"] = {
            status: "executed", actionKind: down.after.action?.kind ?? null,
            earlyDist: early.dist, crawlEnabled: crawlGate.state?.crawlEnabled === true,
            crawlDist: late.dist, downLeftSec: down.after.downLeftSec, downPool: down.after.player.downPool,
          };
        } else rowFailed("RN-1127-0243", `input/state 位移测量或爬行门禁未就绪（early=${early.ok} crawl=${crawlGate.ok} late=${late?.ok ?? false} reason=${crawlGate.reason ?? "unknown"}）`, "input");
      } else {
        addG1DownStep(testInfo, result, "A1 致命伤实际去向", "state-gate", {
          存活: down.after.player.alive, 倒地: down.after.downed, 生命: down.after.player.hp,
          动作: down.after.action?.kind ?? null, 自伤回执: down.dmg?.ok !== false, 原因: down.reason,
        });
        rowFailed("RN-1127-0243", `致命伤未进入倒地（不预设必倒地；alive=${down.after.player.alive} downed=${down.after.downed} reason=${down.reason ?? down.dmg?.error ?? "unknown"}）`);
      }

      // A2 RN-1127-0244：倒地超过 1 秒后按 F 长按放弃。
      const stillDowned = await readCombatState(page);
      const canGiveUp = stillDowned.ok && stillDowned.downed === true && stillDowned.crawlEnabled === true
        && stillDowned.player.alive === true;
      await shotG1DownEvidence(page, testInfo, result, SHOTS[4]);
      const giveUp = canGiveUp ? await giveUpG1Downed(page, { testInfo }) : null;
      await shotG1DownEvidence(page, testInfo, result, SHOTS[5]);
      addG1DownStep(testInfo, result, "A2 长按 F 放弃倒地并核对死亡结算", giveUp?.ok ? "observed" : "state-gate", {
        前置倒地: canGiveUp, 允许爬行: stillDowned.crawlEnabled ?? null,
        按键: giveUp?.key ?? null, 按住毫秒: giveUp?.holdMs ?? null, 要求毫秒: giveUp?.requiredMs ?? G1_09_GIVE_UP_MS,
        放弃前生命: giveUp?.before?.player?.hp ?? null, 放弃后生命: giveUp?.after?.player?.hp ?? null,
        放弃后动作: giveUp?.after?.action?.kind ?? null, 死亡时刻: giveUp?.after?.player?.deadT ?? null,
        轮询: giveUp?.poll ?? null, 原因: giveUp?.reason ?? null,
      });
      if (giveUp?.ok) {
        result.rows["RN-1127-0244"] = {
          status: "executed", hp: giveUp.after.player.hp, alive: giveUp.after.player.alive,
          actionKind: giveUp.after.action?.kind ?? null, deadT: giveUp.after.player.deadT,
          holdMs: giveUp.holdMs, key: giveUp.key,
        };
      } else rowFailed("RN-1127-0244", `state/input 倒地超过 1 秒前置或长按 F 未结算（canGiveUp=${canGiveUp} reason=${giveUp?.reason ?? "unknown"}）`);
      testInfo.annotations.push({ type: "text-check", description: `A2 放弃提示文案（info）: 按键=${giveUp?.key ?? "无"} 按住=${giveUp?.holdMs ?? "无"} 毫秒；倒地面板标题=${giveUp?.before?.hud?.downedScreen?.title ?? "无"}；放弃后动作=${giveUp?.after?.action?.kind ?? "无"}` }); // A7

      // A3 RN-1127-0247：单账号用产品真实 AI 同僚救援（SwitchToPolice + GM 刷巡逻警 AI + 致命伤倒地；
      // 巡警 AI assistDownedOfficer 走到身边 startRevive 7 秒读条，读条推进并救起→扮演「队友正在救援」）。
      await gmPlayerState(page, "normal").catch(() => undefined);
      await gmHeal(page).catch(() => undefined);
      for (let i = 0; i < 30; i += 1) {
        const s = await readCombatState(page);
        if (s?.ok && s.player?.alive === true && s.downed !== true) break;
        await page.waitForTimeout(150);
      }
      const rescueState = await readCombatState(page);
      const pol = await ensurePolice(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      const bots = await gmSpawnBots(page, "police", 1).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      result.rescueSetup = { police: pol?.ok === true, bots: bots?.ok !== false, error: bots?.error ?? null };
      await page.waitForTimeout(400);
      const down2 = pol?.ok ? await triggerG1Downed(page) : { ok: false, after: { downed: false, player: { alive: true } }, reason: "police-not-ready" };
      const rescue = {
        progressSeen: false, progressAdvanced: false, progressStart: null, progressEnd: null,
        rescued: false, hpAfter: null, rescuerId: null, samples: [], last: null,
      };
      await shotG1DownEvidence(page, testInfo, result, SHOTS[6], { label: "AI 同僚救援读条", required: false });
      if (down2.ok && down2.after?.downed === true) {
        const t0 = Date.now();
        let shotTaken = false;
        while (Date.now() - t0 < 40_000) {
          const s = await page.evaluate(() => {
            const l = window.__game?.loc;
            const pl = l?.player;
            if (!l || !pl) return null;
            const rescuers = (l.chars || [])
              .filter((c) => c && c.id !== pl.id && c.alive !== false && c.action && c.action.kind === "heal" && !c.action.item)
              .map((c) => ({ id: c.id, t: Number(c.action.t ?? 0), dur: Number(c.action.dur ?? 0), label: c.action.label ?? null }));
            return {
              alive: pl.alive !== false,
              downed: Boolean(pl.downPool > 0 || pl.action?.kind === "downed" || pl.action?.kind === "bleed"),
              hp: Number(pl.hp ?? 0),
              rescuers,
            };
          }).catch(() => null);
          if (s) {
            rescue.last = s;
            const r = (s.rescuers || []).find((x) => Number(x.dur) > 0) ?? null;
            if (r) {
              if (!rescue.progressSeen) { rescue.progressSeen = true; rescue.progressStart = r.t; rescue.rescuerId = r.id; }
              rescue.progressEnd = r.t;
              rescue.samples.push(+Number(r.t).toFixed(2));
              if (r.t > (rescue.progressStart ?? 0) + 0.3) rescue.progressAdvanced = true;
              if (!shotTaken && r.t > 0.2) {
                await shotG1DownEvidence(page, testInfo, result, SHOTS[6], { label: "AI 同僚救援读条" }).catch(() => undefined);
                shotTaken = true;
              }
            }
            if (s.alive && !s.downed) { rescue.rescued = true; rescue.hpAfter = s.hp; break; }
          }
          await page.waitForTimeout(200);
        }
      }
      if (rescue.rescued && rescue.progressSeen && rescue.progressAdvanced) {
        result.rows["RN-1127-0247"] = {
          status: "executed",
          actionKind: "heal",
          progressSeen: true, progressAdvanced: true, revived: true, rescued: true,
          progressStart: rescue.progressStart, progressEnd: rescue.progressEnd,
          hpAfter: rescue.hpAfter, rescuerId: rescue.rescuerId,
          samples: rescue.samples.slice(0, 16), police: pol?.ok === true, downedOk: down2.ok === true,
        };
        addG1DownStep(testInfo, result, "A3 AI 同僚救援读条推进并救起", "observed", {
          救援进度起点秒: rescue.progressStart, 救援进度终点秒: rescue.progressEnd,
          采样进度: rescue.samples.slice(0, 10), 救援者: rescue.rescuerId, 救起后生命: rescue.hpAfter,
          巡警身份: pol?.ok === true, 刷警员: bots?.ok !== false,
        });
      } else {
        rowFailed("RN-1127-0247", `AI 同僚救援未观测到完整读条/救起（progressSeen=${rescue.progressSeen} advanced=${rescue.progressAdvanced} rescued=${rescue.rescued} police=${pol?.ok} downed=${down2.after?.downed} reason=${down2.reason ?? "无"}）`, "state");
        testInfo.annotations.push({ type: "text-check", description: `A3 救援进度（info）: progressSeen=${rescue.progressSeen} advanced=${rescue.progressAdvanced} rescued=${rescue.rescued} 前状态=${rescueState.player?.identity ?? "无"} 当前动作=${rescue.last?.action ?? "无"}` });
      }
    } finally {
      result.cleanup = await cleanupG1DownCase(page, { identityBefore });
      addG1DownStep(testInfo, result, "Z 归一角色状态、回满生命并恢复身份", result.cleanup?.state?.ok ? "normalized" : "cleanup-observed", result.cleanup);
      await shotG1DownEvidence(page, testInfo, result, SHOTS[7]).catch((e) => { result.cleanupShotError = String(e?.message ?? e); });
      result.finishedAt = new Date().toISOString();
      saveG1DownResult(testInfo, result);
      try { await testInfo.attach(`${ROW_ID}-summary`, { body: JSON.stringify(result, null, 2), contentType: "application/json" }); } catch { /* ignore */ }
    }

    const executedAny = Object.values(result.rows).some((r) => r.status === "executed");
    const needShots = executedAny ? SHOTS : [SHOTS[0]];
    const bad = needShots.filter((name) => !result.shots.some((s) => s.name === name && (s.bytes ?? s.size) > 1_000));
    expect(bad, `证据截图完整性（缺失或小于 1KB：${bad.join("、") || "无"}）`).toEqual([]); // A6

    const downRow = result.rows["RN-1127-0243"];
    const giveUpRow = result.rows["RN-1127-0244"];
    const rescueRow = result.rows["RN-1127-0247"];
    if (downRow?.status === "executed") {
      expect(downRow.actionKind, "致命伤后应进入产品倒地动作（kind=downed）").toBe("downed"); // A1
      expect(Math.abs(downRow.earlyDist), "倒地瞬间按 W 应无位移（噪声容差 0.3 米）").toBeLessThan(0.3); // A2
      expect(downRow.crawlDist, "约 1 秒后产品允许爬行，按 W 应产生位移（>0.05 米）").toBeGreaterThan(0.05); // A3
    }
    if (giveUpRow?.status === "executed") {
      expect(giveUpRow.hp, "放弃倒地应结算死亡（hp=0）").toBe(0); // A4
      expect(giveUpRow.actionKind, "放弃倒地后倒地读条动作应消失").toBeNull(); // A5
    }
    if (rescueRow?.status === "executed") {
      expect(rescueRow.actionKind, "应观察到同僚救援读条（正在救人）").toBe("heal"); // A9
      expect(rescueRow.progressEnd - rescueRow.progressStart, "救援读条进度应推进").toBeGreaterThan(0.3); // A10
      expect(rescueRow.revived, "倒地角色应被救起起身").toBe(true); // A11
      expect(rescueRow.hpAfter, "被救起后 HP 应恢复为正值").toBeGreaterThan(0); // A12
    }
    const unmetRows = Object.values(result.rows).filter((r) => r.status !== "executed").map((r) => r.reason);
    expect(unmetRows, "三行业务均应执行（不允许行跳过冒充通过）").toEqual([]); // A13
    if (Object.values(result.rows).length === 3 && Object.values(result.rows).every((r) => r.status === "failed")) {
      { const failMsg = "前置未满足： 三行前置全部不满足，整链未执行（skipped 不算 passed）"; addG1DownStep(testInfo, result, "前置构造失败（零 skip）", "failed", { reason: failMsg }); }
    }
    addG1DownStep(testInfo, result, "Z 统一断言完成", "asserted", {
      已执行行: Object.entries(result.rows).filter(([, r]) => r.status === "executed").map(([k]) => k),
      跳过行: Object.entries(result.rows).filter(([, r]) => r.status === "failed").map(([k, r]) => `${k}:${r.reason}`),
    });
  });
});
