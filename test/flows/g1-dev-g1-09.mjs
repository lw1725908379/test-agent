import { humanStepName, humanStepMessage } from "./step-text.mjs";
/**
 * g1-dev-g1-09：DEV-G1-09 / ROW-244（RN-1127-0243、0244、0247）专属 flow。
 *
 * 产品事实（`D:\codes\redname` @ 47d35716ec）：
 *   - 倒地：`core/systems/downed.ts:163-213` eligible 排除 god/cuffed/swimming/固定 NPC；`goDown` 写 ch.hp=DOWN_HP、
 *     ch.downPool=DOWN_POOL、`bleed()` 用 `loc.startAction({kind:"downed",label:"倒地流血中",dur:sec,t:0,canMove:canCrawl})`；
 *     `canCrawl` = `loc.time >= downAt + CRAWL_AFTER_SEC`（1 秒），`downed.ts:387` 每帧刷新 `ch.action.canMove`。
 *   - 放弃：`core/data/controls.ts:16` GIVE_UP_HOLD_SEC=1.5；`render/input.ts:1151-1155,1539-1540`、
 *     `core/systems/controls.ts:209-218` → `giveUpDowned`（`downed.ts:185-191`）→ `kill(source:"give_up")`；
 *     `core/world/combat.ts:585-624` 置 alive=false / hp=0 / deadT，`haltDead` 收动作。
 *   - 救援：`downed.ts:264-309` 同阵营 7 秒读条、站起 50 HP；`loc.startAction(by,{label:"正在救人",kind:"heal",dur:REVIVE_SEC})`。
 *     CSV RN-1127-0247 前提「队友正在救援」需要第二账号与独立浏览器；本 WI accounts=single，不满足时按
 *     data-precondition 跳过该行并写明首因，不用 GM 伪造救援进度。
 *   - GM 自伤：`core/systems/tools.ts` gmApplySelfDamage（G1-plan §3 明确可用作 setup），收尾 gmPlayerState("normal") + gmHeal。
 *
 * 约束：只封装「状态读取 / 输入 / GM setup / 恢复 / 证据」；输入全部经 guard.act（W 位移测量必须 aliveProbe:false，
 *       否则门禁自带的 W 活性探针会污染「倒地瞬间无位移」读数）；等待全走 waitForCombatState / pollUntil；
 *       不改产品、不改验收口径、不改其它 WI 文件。
 */
import fs from "node:fs";
import { initTestEnv } from "./env-init.mjs";
import { ensureScene } from "./stand.mjs";
import { act } from "./guard.mjs";
import { prepareOpenSpot } from "./action-prep.mjs";
import { ensureCriminal, readMaskState, restoreIdentity } from "./mask.mjs";
import { holdKeyMeasure } from "./input.mjs";
import { gmSelfDamage, gmHeal, gmClearBots } from "./gm.mjs";
import { gmPlayerState } from "./gm-extra.mjs";
import { registryKey, isConsumed } from "./resource-budget.mjs";
import { readCombatState, waitForCombatState, giveUpDowned, describeCombatState, GIVE_UP_HOLD_SEC } from "./combat.mjs";

/** 放弃倒地按键时长 = 产品 controls.ts GIVE_UP_HOLD_SEC + 300ms 余量（不写死 1800ms）。 */
export const G1_09_GIVE_UP_MS = Math.ceil(GIVE_UP_HOLD_SEC * 1000) + 300;

export function saveG1DownResult(testInfo, result) {
  try { fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify(result, null, 2)); } catch { /* reporter keeps attachment */ }
}

export function addG1DownStep(testInfo, result, name, status, detail = null) {
  name = humanStepName(name);
  const message = humanStepMessage(detail == null
    ? ""
    : typeof detail === "string"
      ? detail
      : Object.entries(detail).map(([k, v]) => `${k}：${v == null ? "无" : typeof v === "object" ? JSON.stringify(v) : v}`).join("；"));
  result.steps.push({
    index: result.steps.length + 1,
    name,
    status,
    message,
    durationMs: null,
    at: new Date().toISOString(),
    detail,
  });
  console.log(new Date().toISOString(), "[chain]", result.caseId, status, name, message);
  saveG1DownResult(testInfo, result);
}

export async function shotG1DownEvidence(page, testInfo, result, name, opts = {}) {
  const label = opts.label || name;
  const required = opts.required !== false;
  const file = testInfo.outputPath(name);
  let error = null;
  try { await page.screenshot({ path: file, timeout: 5_000 }); } catch (e) { error = String(e?.message ?? e).slice(0, 180); }
  let bytes = 0;
  try { bytes = fs.statSync(file).size; } catch { /* recorded below */ }
  const rec = { name, label, path: file, size: bytes, bytes, error };
  const i = (result.shots || []).findIndex((s) => s.name === name);
  if (i >= 0) result.shots[i] = rec;
  else result.shots.push(rec);
  if (bytes > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveG1DownResult(testInfo, result);
  if (required && bytes <= 1_000) throw new Error(`[evidence] ${name} 截图不可读（${bytes} 字节，error=${error ?? "无"}）`);
  return rec;
}

/** 单一前置：initTestEnv(roam) → ensureScene → 红名 → 开阔点（爬行位移净空）→ 预算读活。 */
export async function initG1DownCase(page, { test, testInfo }) {
  const init = await initTestEnv(page, "roam", {
    resetStory: false, force: true, ensureOnFoot: true, testInfo, why: "ROW-244",
  });
  if (!init.ok) return { ok: false, reason: `env-init:${init.reason ?? "unknown"}`, init };
  const scene = await ensureScene(page, { test, testInfo, locId: "roam", reason: "ROW-244" });
  const maskBefore = await readMaskState(page).catch(() => null);
  const identityBefore = maskBefore?.identity ?? "civilian";
  const crim = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!crim.ok) return { ok: false, reason: `criminal:${crim.reason ?? "unknown"}`, init, scene, identityBefore };
  const spot = await prepareOpenSpot(page, { test, testInfo, reason: "ROW-244" });
  const state = await readCombatState(page);
  if (!state.ok) return { ok: false, reason: `combat-state:${state.reason ?? "unknown"}`, init, scene, spot, identityBefore };
  const key = await registryKey(page, "g1-down-case", "ROW-244").catch(() => null);
  return {
    ok: true, init, scene, spot: { clearance: spot.spot?.clearance ?? null, degraded: spot.spot?.degraded ?? null },
    identityBefore,
    crim: { ok: crim.ok, method: crim.method ?? null },
    state, budget: { key, consumedBefore: isConsumed(key) },
  };
}

/** GM setup：致命伤 → 轮询产品倒地动作（kind="downed"）；必须走非 kill 致命伤害让 downed 系统 goDown（kill:true 会直接死亡绕过倒地）。 */
export async function triggerG1Downed(page) {
  const before = await readCombatState(page);
  const hp = Number(before?.player?.hp ?? 100);
  const armor = Number(before?.player?.armor ?? 0);
  const amount = Math.max(200, Math.ceil(hp + armor + 100));
  const dmg = await gmSelfDamage(page, { amount }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  const waited = await waitForCombatState(page, (s) => s.ok && s.downed === true && s.action?.kind === "downed", {
    timeoutMs: 8_000, pollMs: 120, label: "downed-action",
  });
  const after = waited.value ?? await readCombatState(page);
  return {
    ok: waited.ok, dmg, before, after, reason: waited.reason ?? null,
    poll: { ok: waited.ok, ms: waited.ms, samples: waited.samples },
    summary: describeCombatState(after),
  };
}

/** 真实按 W 一段时长并测量位移；aliveProbe:false 避免 guard 自带的 W 探针污染读数。 */
export async function pressG1W(page, ms, { testInfo, reason }) {
  const input = await act(page, () => holdKeyMeasure(page, "w", ms), { aliveProbe: false, testInfo, reason });
  const measure = input.out;
  return {
    ok: input.guard?.ok !== false && Boolean(measure?.metrics),
    ms, guardOk: input.guard?.ok !== false,
    dist: measure?.metrics?.dist ?? null, forward: measure?.metrics?.forward ?? null,
    before: measure?.before ?? null, after: measure?.after ?? null,
  };
}

/** 产品状态驱动等待「1 秒后可爬」：action.canMove 变 true（downed.ts:387），不写固定 sleep 当就绪判据。 */
export async function waitG1CrawlEnabled(page) {
  const waited = await waitForCombatState(page, (s) => s.ok && s.downed === true && s.crawlEnabled === true, {
    timeoutMs: 6_000, pollMs: 100, label: "crawl-enabled",
  });
  return {
    ok: waited.ok, state: waited.value ?? waited.last, reason: waited.reason ?? null,
    ms: waited.ms, samples: waited.samples,
  };
}

/** 按 F（vehicle 键）长按 ≥1.5 秒放弃倒地 → 轮询 alive=false；返回按键时长与前后状态。 */
export async function giveUpG1Downed(page, { testInfo, reason = "ROW-244-give-up" } = {}) {
  const before = await readCombatState(page);
  const input = await act(page, () => giveUpDowned(page, { holdMs: G1_09_GIVE_UP_MS }), {
    aliveProbe: false, testInfo, reason,
  });
  const waited = await waitForCombatState(page, (s) => s.ok && s.player.alive === false, {
    timeoutMs: 8_000, pollMs: 150, label: "give-up-dead",
  });
  const after = waited.value ?? await readCombatState(page);
  return {
    ok: waited.ok, input, before, after, reason: waited.reason ?? null,
    key: input.out?.key ?? null, holdMs: input.out?.holdMs ?? G1_09_GIVE_UP_MS,
    requiredMs: input.out?.requiredMs ?? null,
    poll: { ok: waited.ok, ms: waited.ms, samples: waited.samples },
    summary: describeCombatState(after),
  };
}

/** finally 归一：normal 状态 → 回满 HP → 恢复身份 → 回读。 */
export async function cleanupG1DownCase(page, { identityBefore = null } = {}) {
  const cleanup = { gm: [], identity: null, state: null };
  const bots = await gmClearBots(page).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  cleanup.gm.push({ action: "gm.clearBots", ok: bots?.ok !== false });
  const normal = await gmPlayerState(page, "normal").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  cleanup.gm.push({ action: "gm.playerState(normal)", ok: normal?.ok !== false });
  const heal = await gmHeal(page).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  cleanup.gm.push({ action: "gm.heal", ok: heal?.ok !== false });
  if (identityBefore) cleanup.identity = await restoreIdentity(page, identityBefore || "civilian").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  cleanup.state = await readCombatState(page).catch(() => null);
  return cleanup;
}

export default { initG1DownCase, triggerG1Downed, pressG1W, waitG1CrawlEnabled, giveUpG1Downed, cleanupG1DownCase };
