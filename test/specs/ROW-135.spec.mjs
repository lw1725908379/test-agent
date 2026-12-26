/**
 * ROW-135 未停用安防时犯罪触发警报倒计时与通缉（电控警报路径）
 * 一句话目的：红名劫匪在有启用电箱的商店内按 E 搜刮一个容器，校验搜刮完成触发犯罪（恶名点数 +5000），并由摄像头蓄热触发 10s 电控警报倒计时（HUD「电控警报倒计时」）；按用户确认口径不验「通缉等级上升」（旧版口径作废，以源码为准，wanted 保持 0）。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test / 一次前置：initTestEnv(roam, force, ensureOnFoot) → ensureScene；红名劫匪优先进真实 T 戴面具（ensureCriminal，失败才用 GM switchIdentity fallback 并记录）；afterEach 尽力还原原身份；
 *   - 只验证搜刮动作：按 E 完成 open_search 1.5s 搜索读条/打开容器（trigger cityCrime(kind=loot,loud=false,points=1,action=search)），**不点击容器格、不点全部拿走、不取走任何物品**（无 pickup 额外 +5000）；
 *   - 电控警报路径：运行时从 loc.def 枚举有启用 city_alarm（data.alarm===false）+ 摄像头（city_camera 未 destroyed、alertId/zone 归属本店、视锥/视线覆盖站位）+ 新鲜 open_search 容器（city.cooldowns 不含 target??id，live inter 未 opened/looted）的商店，优先 B62 `miami_coastline_fuel` / `b62_mart_desk`；GM TP 到摄像头视野内距容器 1.2–1.5m 的合法站位（tpToPoint 落点校验 + readInReach + 正面 prompt）；摄像头蓄热 3.75s→triggerSecurityAlarm(bypassPanel=false)→alarmPending 10s；HUD 必须为「电控警报倒计时」，若误走店员目击（bypassPanel=true，HUD「店员报警（电箱无效）」）不算通过；
 *   - 已确认口径（2026-12-15）：① 初始 wanted=0（HUD 无 city_wanted chip）；② 搜刮完成 run.points 增加（单人为 +5000，按 party 倍率记录实际值）；③ run.alarmPending>0 且 alarmPendingBypassPanel!==true、HUD「电控警报倒计时」数字 1..10；④ 搜刮后 wanted 保持 0（旧预期「通缉等级上升」作废，以源码为准，不做断言）；
 *   - GM 只做 setup/收尾：仅 wanted≠0 时 gmSetWanted({level:0}) 归零、身份真实 T 优先/GM fallback、tpToPoint 站位；不取物，收尾只用产品路径丢弃现金/物品（dropCash/player.drop）、不调用 gmRemoveItem；不修改电箱/安防/警报/倒计时（无此类 GM）；
 *   - 全部等待产品状态轮询（mirrorBox/run.points/run.alarmPending/run.cameraHeat/HUD DOM），不作固定 sleep 当就绪；时间源为服务端权威，禁用客户端假时钟；警报 observer 必须在 TP/站位/镜头预检之前安装，警报最早出现时间以 observer 为准（轮询 tAlarmSeen 只是本轮看到时间）；
 *   - 硬断言只读产品状态 + HUD 合同；文案只断言确认后的电控倒计时 label；关闭 Playwright trace（避免失败时 trace.zip 过大卡 worker）；
 *   - 关键前后截图 + result.json 增量落盘；改逻辑先改注释，注释与代码/assert.json 同步。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *     S0.1 initTestEnv(roam, {resetStory:false, force:true, ensureOnFoot:true}) → ensureScene(roam/迈阿密)；失败 data-precondition(scene) skip
 *     S0.2 身份：identityBefore=readMaskState().identity；ensureCriminal（真实 T）；失败 fallback gmIdentity("criminal") 并轮询；断言 identity==="criminal" 且 masked；afterEach restoreIdentity
 *     S0.3 环境观测：读 g.s.sys.city.run（必须存在，否则 data-precondition(state)）；等初始 alarmPending 清零（≤12s，残留则 skip）；若 wanted!==0 → gmSetWanted({level:0}) + 回读 run.wanted===0（失败 skip）；记录 before{wanted,level,points,cash,bag,alarmPending}
 *     S0.4 选店/柜/站位：page.evaluate 枚举启用电箱 + 摄像头覆盖 + 新鲜 open_search 容器的商店；优先 B62 miami_coastline_fuel/b62_mart_desk；计算摄像头视锥内（dist<8m、dot>0.6428 保守双档）且 loc.grid.clear 的 1.2–1.5m 合法站位；找不到 → data-precondition(state) skip
 *     S0.5 tpToPoint(stand) → faceWithPrompt(容器 label) → readInReach valid/inReach → 轮询 run.cameraHeat>0 确认镜头能看到红名（≤1.5s；看不到则换候选/失败）；截图 00-env.png；安装 loot observer（警报 observer 已在 TP 前安装）
 *   S1 直接搜刮一个容器（只验证搜刮动作）
 *     前置：S0 通过；容器在仓库/交互半径且 prompt 指向容器；记录 tSearchStart
 *     动作：act(pressE)；轮询 readLootState ≤5s 直到 mirrorBox.key==="city:<id>" 且（pending>0 或面板可见/ui.lootOpen）；记录 tSearchDone、box 快照、run.points before/after；不点击任何格子/不取物；截图 02-search-done.png
 *     断言：A4 searchDone===true；A5 pointsDelta>=5000（记录实际值，单人为 5000）
 *     证据：02-search-done.png
 *     结果：容器揭示开始、run.points 增加、cityCrime(kind=loot,loud=false,action=search) 已发生
 *   S2 等电控警报倒计时出现
 *     前置：S1 已完成；run.alarmPending 采样中；alarm page observer 采样中
 *     动作：轮询 readAlarmSnapshot ≤12s（100–150ms）：等 run.alarmPending>0 且 HUD 警报条 .rn-pc-alert-alarm（排除 cam-heat/hidden）可见；记录 label/timeText/bypassPanel/panel.alarm/cameraHeat/tAlarmSeen；同时从 TP 前开始的 observer 取警报最早样本 tAlarmFirst，并如实记录是否早于搜刮开始/完成（摄像头从进入视锥即蓄热，警报可能先于搜刮完成）；若出现「店员报警（电箱无效）」或 bypassPanel===true → 记为 clerk 路径（失败）；截图 03-alarm-countdown.png
 *     断言：A6 alarmVisible===true；A7 alarmPending>0；A8 bypassPanel===false；A9 label==="电控警报倒计时"；A10 timeText 为 1..10 数字；A12 面板 alarm 仍为 false
 *     证据：03-alarm-countdown.png
 *     结果：电控警报倒计时出现（10s 待响），未误走店员报警
 *   S3 通缉/恶名状态（已确认以源码为准）
 *     前置：S1/S2 完成；读 after{wanted,level,points,alarmPending} + HUD chips（city_wanted、city_notoriety）
 *     断言：A11 after.wanted===0（旧口径「通缉等级上升」作废；若意外上升判异常）；city_wanted chip 不可见；记录 points/level/wanted before/after；截图 04-after-wanted.png
 *     结果：wanted 保持 0、恶名 points 已增加
 *   Z 收尾（finally 必跑）
 *     closeLootIfOpen → 若现金/背包偏离 before，moveToIsolatedSpot + dropCashViaProduct / discardItemByCommand 产品路径清理并回读 → 若 wanted 变化且允许 G1 则 gmSetWanted({level:0}) 回读 → restoreIdentity(identityBefore) → 截 99-cleanup.png → 保存 result.json + summary attach；等待/记录警报残余（无 GM 清警报，pending 自然结束，60s 响铃/180s 楼栋重置写 summary）
 *
 * S2.1（RN-1127-0129 / Excel 130）：观察选定摄像头的同一待响警报；以真实 3s 窗口连续采样，
 *   HUD 整数持续可见、可重复不可回升且末值小于初值；记录权威剩余、警报 ID/截止时间和首尾截图。
 *   窗口取同一次待响警报内第一段「连续 ≥3s、段内无 >350ms 采样断档」的候选：断档（页面渲染/GC 让
 *   setInterval 迟到，与产品是否遮挡 HUD 无关）只作废断档所在的那段候选，同一警报的后续样本可另起候选；
 *   断档本身不是产品失败。HUD 中途消失或数字回升仍判失败，不因断档重试；起点余量不足或窗口无法归属不计通过。
 * 前置 / skip 条件（data-precondition；新增窗口的 skip 在原有硬断言通过后才判定）：
 *   - scene：initTestEnv 失败；ensureScene 不在 roam（迈阿密）；场景无启用电箱/摄像头覆盖/新鲜 open_search 容器的商店
 *   - state：无法建立 criminal/masked；g.s.sys.city.run 不可用；初始 wanted≠0 且归零失败（或不允许 G1）；已有未结束 alarmPending 清除等待 12s 仍>0；容器均已在 city.cooldowns/已 opened/looted
 *   - inventory：无（本用例不要求背包空/满，仅搜刮开箱不取物）
 *   - input：tpToPoint 落点校验失败/飘移；faceWithPrompt 未出现容器提示；readInReach 无效或不在半径；按 E 后未出现 mirrorBox/面板（overlay/输入门禁）
 *   - oracle：非联机/readLootState 不可用（mirrorBox 不可用）；readAlarmSnapshot 读取失效
 *   - state（窗口观察）：同一次待响警报内找不到合格窗口（断档后余量不足 / 到期 / 来源或会话改变 / 无法归属同一警报）
 *
 * 资源预算：无 GM 物品/门/容器构造；只消耗 1 个新鲜 open_search 容器（开柜设 cooldowns[id]=clockH+10 并触发楼栋 180s 重置周期，重置后自动刷新）；不 markConsumed，不影响一次性资源预算；
 *          副作用与恢复：开箱可能自动入账 LOOSE_CASH（产品路径丢弃回原现金）；触发 10s 待响+60s 响铃/楼栋 180s 冷却/巡警派警（无 GM 清除，只等待/记录残余）；初始/收尾 wanted 由源码口径保持 0（不调用 setWanted，除非初始非 0）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、02-search-done.png、03-alarm-countdown.png、03-countdown-start.png、03-countdown-end.png、04-after-wanted.png、99-cleanup.png
 *
 * 断言顺序：动作前后截图/result.json 增量落盘 → 最后统一断言（硬断言只读产品状态/HUD 合同）：
 *   A1 初始 wanted===0 → A2 初始 HUD 无 city_wanted chip → A3 目标电箱 alarm===false → A4 搜刮完成 searchDone===true → A5 run.points 增量>=5000
 *   → A6 HUD 电控警报条可见 → A7 run.alarmPending>0 → A8 alarmPendingBypassPanel!==true → A9 label==="电控警报倒计时" → A10 timeText 1..10
 *   → A11 搜刮后 wanted===0 → A12 电箱仍 alarm===false → A13 三秒提示持续可见 → A14 秒数递减 → A15 首尾截图。
 *
 * 预期耗时：约 1–2.5 分钟（initTestEnv/load 常见 60–120s，最坏待 pending；真实 T 3s；选店/TP/朝向约 3–8s；搜刮 1.5s + 揭示；摄像头 3.75s 蓄热 + 轮询余量；截图/清理/等待 alarmPending 结束约 5–15s；test.setTimeout 上限 300s/预留 420s）。
 */
import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { act } from "../flows/guard.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { ensureScene, faceWithPrompt, readInReach } from "../flows/stand.mjs";
import { closeLootIfOpen } from "../flows/multi-option.mjs";
import { ensureCriminal, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { gmAvailable, gmIdentity, gmSetWanted } from "../flows/gm.mjs";
import { readLootState, installLootObserver, counts, visibleCount } from "../flows/loot-state.mjs";
import { pressE, dropCashViaProduct } from "../flows/container.mjs";
import { tpToPoint } from "../flows/start.mjs";
import { moveToIsolatedSpot, discardItemByCommand, readInvCounts } from "../flows/temp-items.mjs";

const ROW_ID = "ROW-135";
const STEP_TIMEOUT_MS = 420_000;
const COUNTDOWN_WINDOW_MS = 3_000;
const COUNTDOWN_MIN_LEFT = 3.5; // 3s + 0.5s 初始余量，实跑后再定标
const COUNTDOWN_MAX_GAP_MS = 350;
const SAFE_BLUEPRINTS = [
  "bp_cupboard", "bp_desk", "bp_miami_tool_chest", "bp_miami_crate_wood",
  "bp_miami_pharm_rx_cooler", "bp_miami_server_rack", "bp_miami_tech_vault_cage",
  "bp_drawer", "bp_dresser", "bp_miami_sideboard",
];

const steps = [];
const shots = [];
let countdownEvidence = null;
const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: ROW_ID,
      name: "未停用安防时犯罪触发警报倒计时与通缉（电控警报）",
      module: "搜刮与收益",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
      ...(countdownEvidence ? { countdown: countdownEvidence } : {}),
    }, null, 2));
  } catch { /* ignore */ }
};
const addStep = (testInfo, name, status, message) => {
  name = humanStepName(name);
  message = humanStepMessage(message);
  steps.push({ name, status, message, durationMs: null });
  console.log(new Date().toISOString(), "[chain]", `步骤 ${steps.length} ${status} ${name} | ${message}`);
  saveResult(testInfo);
};
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  let error = null;
  for (let i = 0; i < 2; i += 1) {
    try { await page.screenshot({ path: file, timeout: 5000 }); }
    catch (err) { error = String(err?.message ?? err).slice(0, 240); }
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) { error = null; break; }
    await page.waitForTimeout(250);
  }
  const existing = shots.findIndex((item) => item.path === file);
  if (existing >= 0) shots.splice(existing, 1);
  shots.push({ name, label, path: file, size, error });
  if (size <= 1_000) console.error(new Date().toISOString(), "[chain] screenshot-failed", JSON.stringify({ name, size, error }));
  else await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return file;
};

/** 读客户端同步的权威 run + HUD 警报条/通缉/恶名 chips + 背包现金。 */
const readAlarmSnapshot = async (page) => page.evaluate(() => {
  const g = window.__game;
  const loc = g?.loc;
  const run = g?.s?.sys?.city?.run ?? g?.seat?.sys?.cityRun ?? null;
  const p = loc?.player;
  const isVisible = (el) => Boolean(el && !el.hidden && el.getClientRects().length > 0);
  const tx = (e) => String(e?.textContent ?? "").replace(/\s+/g, " ").trim();
  const alarmEl = [...document.querySelectorAll('[data-rn-component="alert-banner-stack"] .rn-pc-alert-alarm')]
    .find((el) => !el.classList.contains("rn-pc-alert-cam-heat") && isVisible(el)) ?? null;
  const chip = (id) => {
    const el = document.querySelector(`[data-rn-component="task-list"] .rn-pc-task-status-chip[data-chip="${id}"]`);
    if (!el || !isVisible(el)) return null;
    return {
      label: tx(el.querySelector(".rn-pc-task-status-label")),
      value: tx(el.querySelector(".rn-pc-task-status-val")),
      note: tx(el.querySelector(".rn-pc-task-status-sub")),
    };
  };
  const alarmLabelEl = alarmEl?.querySelector(".rn-pc-alert-alarm-label");
  const alarmTimeEl = alarmEl?.querySelector(".rn-pc-alert-alarm-time");
  const alarmFillEl = alarmEl?.querySelector(".rn-pc-alert-alarm-fill");
  return {
    at: Date.now(),
    locId: loc?.def?.id ?? null,
    identity: g?.p?.identity ?? null,
    masked: Boolean(p?.masked),
    pos: p ? { x: +Number(p.x).toFixed(2), y: +Number(p.y).toFixed(2), z: +Number(p.z).toFixed(2) } : null,
    run: run ? {
      wanted: Number(run.wanted ?? 0),
      level: Number(run.level ?? 0),
      points: Number(run.points ?? 0),
      alarmPending: Number(run.alarmPending ?? 0),
      alarmPendingBypassPanel: run.alarmPendingBypassPanel === true,
      cameraHeat: Number(run.cameraHeat ?? 0),
      timerLeft: Number(run.timerLeft ?? 0),
      identity: run.identity ?? null,
    } : null,
    alarm: alarmEl ? {
      visible: true,
      label: tx(alarmLabelEl),
      timeText: tx(alarmTimeEl),
      fillWidth: alarmFillEl?.style?.width ?? null,
    } : { visible: false, label: null, timeText: null, fillWidth: null },
    chips: { wanted: chip("city_wanted"), notoriety: chip("city_notoriety") },
    bag: {
      cash: Number(g?.p?.cash ?? 0),
      slots: (g?.p?.inv?.slots ?? []).map((s) => (s ? { id: s.id, n: Number(s.n) || 0 } : null)),
    },
  };
}).catch(() => null);

const readPanel = async (page, id) => page.evaluate((pid) => {
  const l = window.__game?.loc;
  const it = l?.getInter?.(pid) ?? (Array.isArray(l?.def?.inter) ? l.def.inter.find((x) => x.id === pid) : null) ?? null;
  if (!it) return null;
  return {
    id: it.id,
    kind: it.kind ?? null,
    label: it.label ?? null,
    zone: it.zone ?? null,
    x: Number(it.x),
    z: Number(it.z),
    alarmId: it.data?.alarmId ?? it.zone ?? null,
    alarmDisabled: it.data?.alarm === true,
    repair: Number(it.data?.repair ?? 0),
  };
}, id).catch(() => null);

/** 警报/通缉/HUD 页面侧 100ms 采样（必须在 TP/站位/镜头预检之前安装，才能拿到警报最早出现时间）。 */
const installAlarmObserver = async (page) => page.evaluate(() => {
  const store = window.__rnAlarmObs = { samples: [], timer: null };
  const tx = (e) => String(e?.textContent ?? "").replace(/\s+/g, " ").trim();
  const read = () => {
    const g = window.__game;
    const run = g?.s?.sys?.city?.run ?? g?.seat?.sys?.cityRun ?? null;
    const al = [...document.querySelectorAll('[data-rn-component="alert-banner-stack"] .rn-pc-alert-alarm')]
      .find((el) => !el.classList.contains("rn-pc-alert-cam-heat") && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && el.getClientRects().length > 0) ?? null;
    store.samples.push({
      at: Date.now(),
      mono: performance.now(),
      connected: g?.hasServer === true,
      locId: g?.loc?.def?.id ?? null,
      identity: g?.p?.identity ?? null,
      sources: Array.isArray(run?.alarmSources) ? run.alarmSources.map((entry) => ({
        id: entry.alarmId, until: entry.until, phase: entry.phase, kind: entry.source?.kind, sourceId: entry.source?.id,
        bypass: entry.bypassPanel === true,
      })) : [],
      wanted: run ? Number(run.wanted ?? 0) : null,
      points: run ? Number(run.points ?? 0) : null,
      level: run ? Number(run.level ?? 0) : null,
      alarmPending: run ? Number(run.alarmPending ?? 0) : 0,
      bypass: run?.alarmPendingBypassPanel === true,
      cameraHeat: run ? Number(run.cameraHeat ?? 0) : 0,
      alarmVisible: Boolean(al),
      alarmLabel: al ? tx(al.querySelector(".rn-pc-alert-alarm-label")) : null,
      alarmTime: al ? tx(al.querySelector(".rn-pc-alert-alarm-time")) : null,
      width: al?.querySelector(".rn-pc-alert-alarm-fill")?.style?.width ?? null,
    });
    if (store.samples.length > 1_200) store.samples.splice(0, store.samples.length - 1_200);
  };
  read();
  store.timer = setInterval(read, 100);
  return true;
}).catch(() => false);

/** 读取（可选停止）页面侧警报采样。 */
const readAlarmObserver = async (page, { stop = false } = {}) => page.evaluate((stopIt) => {
  const s = window.__rnAlarmObs;
  if (!s) return [];
  if (stopIt && s.timer) { clearInterval(s.timer); s.timer = null; }
  return s.samples.slice();
}, stop).catch(() => []);

const countdownNumber = (sample) => /^(?:[1-9]|10)$/.test(sample.alarmTime ?? "") ? Number(sample.alarmTime) : null;
const electricHud = (sample) => sample.alarmVisible && sample.alarmLabel === "电控警报倒计时" && !sample.bypass;
const pendingSources = (sample) => sample.sources.filter((entry) => entry.phase === "pending");

/**
 * 解析三秒倒计时窗口：在同一次待响警报（同一 alarmId+until、同一摄像头来源、同一健康会话）的样本里，
 * 取第一段「连续采样 ≥3 秒、段内无超过 350ms 断档、HUD 持续可见且为整数 1..10、数字不回升」的窗口。
 * 采样断档只作废断档所在的那段候选窗口——同一次警报的后续样本可另起候选，因此一次主线程卡顿
 * （页面渲染/GC 造成 setInterval 迟到，与产品是否遮挡 HUD 无关）不会把整次警报观察作废。
 * 断档本身不是产品失败；HUD 中途隐藏或数字回升仍判产品失败（failed），不因断档重试。
 */
function readCountdownWindow(samples, start, source) {
  const scoped = samples.filter((sample) => sample.mono >= start.mono);
  let anchor = null;
  let previous = null;
  for (const sample of scoped) {
    const gapBreak = Boolean(previous) && sample.mono - previous.mono > COUNTDOWN_MAX_GAP_MS;
    const at = () => anchor ?? start;
    const result = (status, reason) => ({ status, reason, source, start: at(), end: sample, elapsedMs: sample.mono - at().mono });
    if (!sample.connected || sample.locId !== start.locId || sample.identity !== start.identity) return result("blocked", "session-or-scene-changed");
    const pending = pendingSources(sample);
    if (pending.length !== 1 || pending[0].id !== source.id || pending[0].until !== source.until
      || pending[0].sourceId !== source.sourceId || pending[0].kind !== source.kind || pending[0].bypass || sample.bypass) {
      return result("blocked", "alarm-ended-or-source-changed");
    }
    if (!(sample.alarmPending > 0)) return result("blocked", "pending-expired-or-unsynced");
    const value = countdownNumber(sample);
    if (!electricHud(sample) || value === null) return result("failed", "pending-hud-hidden-or-not-numeric");
    if (previous && value > countdownNumber(previous)) return result("failed", "hud-count-increased");
    // 首个样本是起点；上一个候选被断档作废后，从断档后的样本另起一段候选窗口。
    if (!anchor || gapBreak) anchor = sample;
    previous = sample;
    if (sample.mono - anchor.mono >= COUNTDOWN_WINDOW_MS) {
      const initial = countdownNumber(anchor);
      return result(value < initial ? "passed" : "failed", value < initial ? "decreased" : "hud-count-did-not-decrease");
    }
  }
  return { status: "accumulating", reason: null, source, start: anchor ?? start, end: null, elapsedMs: 0 };
}

async function observeCountdownWindow(page, testInfo, targetCamera, signal) {
  const deadline = performance.now() + 12_000;
  let start;
  let source;
  let startShot;
  let anchorMono = null;
  let lastReason = "target-alarm-not-observed";
  while (!signal.aborted && performance.now() < deadline) {
    const samples = await readAlarmObserver(page);
    const latest = samples.at(-1);
    if (!start && latest?.connected && latest.identity === "criminal" && latest.alarmPending > 0) {
      const pending = pendingSources(latest);
      const target = pending.find((entry) => entry.kind === "camera" && entry.sourceId === targetCamera && !entry.bypass);
      if (!target || pending.length !== 1 || !target.id || !Number.isFinite(target.until) || latest.bypass) lastReason = "alarm-source-unmapped-or-ambiguous";
      else if (latest.alarmPending <= COUNTDOWN_MIN_LEFT) lastReason = "insufficient-remaining-time";
      else if (!electricHud(latest) || countdownNumber(latest) === null) lastReason = "start-hud-not-ready";
      else {
        start = latest;
        source = target;
        continue;
      }
    }
    const result = start ? readCountdownWindow(samples, start, source) : null;
    if (result) {
      // 起点截图跟随实际选中的窗口锚点（断档后另起候选时锚点会后移，避免首图与窗口不对应）。
      if (result.start && result.start.mono !== anchorMono) {
        anchorMono = result.start.mono;
        startShot = await shot(page, testInfo, "03-countdown-start.png", "三秒窗口起点附近");
      }
      if (result.status === "accumulating") { await page.waitForTimeout(100); continue; }
      const endShot = await shot(page, testInfo, "03-countdown-end.png", "三秒窗口结束附近");
      const screenshotOk = [startShot, endShot].every((file) => shots.some((item) => item.path === file && item.size > 1000));
      return { ...result, screenshotOk, samples: samples.filter((sample) => sample.mono >= result.start.mono && sample.mono <= result.end.mono) };
    }
    await page.waitForTimeout(100);
  }
  return { status: "blocked", reason: start ? "window-incomplete" : lastReason, source: source ?? null, start: start ?? null };
}

/**
 * 运行时枚举「启用电箱 + 摄像头覆盖 + 新鲜 open_search 容器」的商店候选与站位。
 * 摄像头几何保守按室外档 dist<8m / dot>0.6428（室内档 28m/0.2588 更宽松）；同时用 loc.grid.clear 验直线视线。
 */
const pickAlarmTargets = async (page) => page.evaluate((cfg) => {
  const g = window.__game;
  const l = g?.loc;
  if (!l) return { ok: false, reason: "no-scene" };
  const defs = Array.isArray(l.def?.inter) ? l.def.inter : [];
  const zones = Array.isArray(l.def?.zones) ? l.def.zones : [];
  const spawns = l.def?.spawns ?? {};
  const city = g?.s?.sys?.city ?? {};
  const cooldownKeys = new Set(Object.keys(city.cooldowns ?? {}));
  const allowedBp = new Set(cfg.safeBlueprints);
  const zoneById = new Map(zones.map((z) => [z.id, z]));
  const rootOfZone = (zid) => {
    const z = zoneById.get(zid);
    return z?.parent ?? zid ?? null;
  };
  const inRoot = (zid, root) => {
    if (!zid) return false;
    return zid === root || rootOfZone(zid) === root || zoneById.get(zid)?.parent === root;
  };
  const gyOf = (x, z, fallback) => {
    try {
      const v = l?.grid?.groundAt?.(x, z);
      if (Number.isFinite(Number(v))) return Number(v);
    } catch { /* ignore */ }
    return Number.isFinite(Number(fallback)) ? Number(fallback) : 0.27;
  };
  const circleBlocked = (x, z) => {
    try { return Boolean(l?.grid?.circleBlocked?.(x, z, 0.35)); } catch { return false; }
  };
  const panels = defs.filter((v) => v?.kind === "city_alarm" && v.data?.alarm !== true);
  const cams = defs.filter((v) => v?.kind === "city_camera" && v.data?.destroyed !== true && !v.hidden);
  const containers = defs.filter((v) => {
    if (!v || v.kind !== "city_container" || v.hidden === true || v.enabled === false) return false;
    const d = v.data || {};
    if (d.pick === true || d.table === "cash_register" || d.blueprintId === "bp_register") return false;
    if (!allowedBp.has(d.blueprintId)) return false;
    const tid = d.target ?? v.id;
    if (cooldownKeys.has(tid) || cooldownKeys.has(v.id) || cooldownKeys.has(`city:${v.id}`)) return false;
    const live = l?.getInter?.(v.id) ?? null;
    if (live && (live.hidden === true || live.enabled === false || live.data?.opened === true || live.data?.looted === true)) return false;
    return Number.isFinite(Number(v.x)) && Number.isFinite(Number(v.z));
  });
  const out = [];
  for (const panel of panels) {
    const panelZoneRaw = panel.data?.alarmId ?? panel.zone ?? null;
    const root = rootOfZone(panelZoneRaw);
    if (!root) continue;
    const storeZones = zones.filter((z) => inRoot(z.id, root)).map((z) => z.id);
    if (!storeZones.includes(root)) storeZones.push(root);
    const storeCams = cams.filter((c) => {
      const cid = c.data?.alarmId ?? c.zone ?? null;
      return inRoot(c.zone, root) || inRoot(cid, root) || storeZones.includes(c.zone);
    }).filter((c) => {
      const cid = c.data?.alarmId ?? c.zone ?? null;
      return cid === null || inRoot(cid, root) || storeZones.includes(c.zone);
    });
    if (!storeCams.length) continue;
    const storeContainers = containers.filter((c) => storeZones.includes(c.zone) || inRoot(c.zone, root));
    if (!storeContainers.length) continue;
    for (const box of storeContainers) {
      const cx = Number(box.x);
      const cz = Number(box.z);
      const by = Number.isFinite(Number(box.data?.floorY)) ? Number(box.data.floorY) : gyOf(cx, cz, box.yOffset);
      for (const cam of storeCams) {
        const camY = Number.isFinite(Number(cam.data?.y)) ? Number(cam.data.y) : (Number.isFinite(Number(cam.yOffset)) ? Number(cam.yOffset) : 3.5);
        const yaw = Number.isFinite(Number(cam.data?.yaw)) ? Number(cam.data.yaw) : (Number.isFinite(Number(cam.yaw)) ? Number(cam.yaw) : 0);
        const pitch = Number.isFinite(Number(cam.data?.pitch)) ? Number(cam.data.pitch) : (15 * Math.PI / 180);
        const cosP = Math.cos(pitch);
        const sinP = Math.sin(pitch);
        for (const dist of [1.3, 1.2, 1.4, 1.5, 1.6]) {
          for (let deg = 0; deg < 360; deg += 10) {
            const a = deg * Math.PI / 180;
            const sx = cx + Math.sin(a) * dist;
            const sz = cz + Math.cos(a) * dist;
            if (Math.hypot(sx - cx, sz - cz) > 1.62) continue;
            if (circleBlocked(sx, sz)) continue;
            const sy = gyOf(sx, sz, by);
            const py = sy + 1.2;
            let clear = true;
            try { clear = l?.grid?.clear ? Boolean(l.grid.clear(cam.x, camY, cam.z, sx, py, sz)) : true; } catch { clear = true; }
            if (!clear) continue;
            const dx = sx - cam.x;
            const dy = py - camY;
            const dz = sz - cam.z;
            const d3 = Math.hypot(dx, dy, dz);
            if (d3 <= 0.1 || d3 >= 8) continue;
            const dot = (dx * Math.sin(yaw) * cosP + dz * Math.cos(yaw) * cosP - dy * sinP) / d3;
            if (dot <= 0.6428) continue;
            const priority = (root === "miami_coastline_fuel" ? 0 : 2) + (box.id === "b62_mart_desk" ? 0 : 0.5) + (dot > 0.7 ? 0 : 0.2);
            out.push({
              score: priority - dot * 0.1 + dist * 0.01,
              priority,
              store: { root, name: zoneById.get(root)?.name ?? root, buildingId: zoneById.get(root)?.buildingId ?? null },
              panel: { id: panel.id, label: panel.label ?? null, alarmId: panelZoneRaw, x: Number(panel.x), z: Number(panel.z), alarmDisabled: panel.data?.alarm === true },
              camera: { id: cam.id, label: cam.label ?? null, x: Number(cam.x), y: camY, z: Number(cam.z), yaw, alarmId: cam.data?.alarmId ?? cam.zone ?? null },
              container: {
                id: box.id, label: box.label ?? null, x: cx, z: cz, y: by, zone: box.zone ?? null,
                blueprintId: box.data?.blueprintId ?? null, shape: box.shape ?? null,
              },
              stand: { x: +sx.toFixed(2), y: +sy.toFixed(2), z: +sz.toFixed(2), dist: +Math.hypot(sx - cx, sz - cz).toFixed(2) },
              cameraGeom: { dist3: +d3.toFixed(2), dot: +dot.toFixed(3), clear, clerkSpawns: storeZones.reduce((n, z) => n + (Array.isArray(spawns[`clerk:${z}`]) ? spawns[`clerk:${z}`].length : 0), 0) },
            });
          }
        }
      }
    }
  }
  out.sort((a, b) => a.score - b.score || a.cameraGeom.dist3 - b.cameraGeom.dist3);
  // 每容器只保留最优站位，避免重复 TP
  const seenBox = new Set();
  const uniq = [];
  for (const c of out) {
    if (seenBox.has(c.container.id)) continue;
    seenBox.add(c.container.id);
    uniq.push(c);
    if (uniq.length >= 12) break;
  }
  return { ok: uniq.length > 0, candidates: uniq, counts: { zones: zones.length, panels: panels.length, cams: cams.length, containers: containers.length }, cooldownKeys: [...cooldownKeys].slice(0, 8) };
}, { safeBlueprints: SAFE_BLUEPRINTS }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

let identityBefore = null;
let godGuard = null;

test.describe("ROW-135 未停用安防时犯罪触发警报倒计时与通缉", () => {
  test.afterEach(async ({ game }, testInfo) => {
    const page = game.page;
    await closeLootIfOpen(page).catch(() => undefined);
    if (!identityBefore) return;
    const cur = await readMaskState(page).catch(() => null);
    if (cur?.identity === identityBefore) {
      testInfo.annotations.push({ type: "text-check", description: `state-normalize: 身份已是 ${identityBefore}（afterEach 无需重复恢复）` });
      return;
    }
    const restore = await restoreIdentity(page, identityBefore).catch((err) => ({ ok: false, error: String(err?.message ?? err) }));
    const after = await readMaskState(page).catch(() => null);
    console.log(new Date().toISOString(), "[chain]", "identity-restore", JSON.stringify({ to: identityBefore, ok: restore?.ok !== false, after: after?.identity ?? null, method: restore?.method ?? null }));
    testInfo.annotations.push({ type: "text-check", description: `state-normalize: 恢复身份 ${identityBefore}（${after?.identity === identityBefore ? "ok" : "失败"}，after=${after?.identity ?? "unknown"}）` });
  });

  test("ROW-135 未停用安防时犯罪触发警报倒计时（电控警报路径）", async ({ game }, testInfo) => {
    test.setTimeout(STEP_TIMEOUT_MS);
    const { page } = game;
    countdownEvidence = null;
    saveResult(testInfo);
    const summary = {
      caseId: ROW_ID,
      excelRow: 129,
      confirmedRules: {
        wanted: "旧版口径作废，以源码为准：搜刮不增 wanted（仅袭击 +1/+2），断言初始/搜刮后 wanted===0；旧预期不作断言",
        alarm: "电控警报倒计时（摄像头→triggerSecurityAlarm bypassPanel=false）；店员报警（bypassPanel=true）不算通过",
        action: "只验证搜刮动作：按 E 完成 1.5s 搜索/打开容器，不取物",
      },
      gm: { setup: [], cleanup: [] },
      before: null, after: null, candidates: null, search: null, alarm: null, observer: null, cleanup: null, fatal: null,
    };
    let fatal = null;
    let selected = null;
    let beforeSnap = null;
    let afterSnap = null;
    let searchDone = false;
    let searchBox = null;
    let tSearchStart = null;
    let tSearchDone = null;
    let pointsBefore = null;
    let pointsAfter = null;
    let pointsDelta = null;
    let tAlarmSeen = null;
    let tAlarmFirst = null;
    let alarmBeforeSearchStart = null;
    let alarmBeforeSearchDone = null;
    let firstElectricSample = null;
    let alarmSnap = null;
    let panelBefore = null;
    let panelAfter = null;
    let alarmVisible = false;
    let alarmPending = 0;
    let alarmBypass = true;
    let alarmLabel = "";
    let alarmTimeOk = false;
    let obsSamples = [];
    let observerInstalled = false;
    const countdownAbort = new AbortController();
    let countdownTask;
    let countdown;
    let lootObserver = null;
    let cameraHeatSeen = false;
    let searchShotPath = null;
    let alarmShotPath = null;
    let afterShotPath = null;
    let cleanupShotPath = null;
    let envShotPath = null;

    try {
      // ---------- S0 前置 ----------
      const init = await initTestEnv(page, "roam", { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: ROW_ID });
      if (!init.ok) {
        addStep(testInfo, "S0 前置：场景 + 身份 + 候选探测 + 站位", "skipped", `initTestEnv(roam) 失败：${init.reason ?? "unknown"}`);
        throw new Error( `data-precondition: 环境初始化失败（${init.reason ?? "unknown"}）`);
      }
      await ensureScene(page, { test, testInfo, locId: "roam", nameIncludes: "迈阿密", reason: ROW_ID });
      godGuard = await beginGodGuard(page, { why: "ROW-135" });
      testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
      const maskBefore = await readMaskState(page).catch(() => null);
      identityBefore = maskBefore?.identity ?? "civilian";
      let crim = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      let crimMethod = crim?.method ?? "unknown";
      if (!crim?.ok) {
        const gmCrim = await gmIdentity(page, "criminal").catch(() => ({ ok: false }));
        await page.waitForTimeout(800);
        const afterCrim = await readMaskState(page).catch(() => null);
        if (afterCrim?.identity === "criminal") {
          crim = { ok: true, method: "gm-switchIdentity-fallback" };
          crimMethod = "gm-switchIdentity-fallback";
          summary.gm.setup.push({ action: "switchIdentity(criminal)", reason: "ensureCriminal(real-T) failed", ok: gmCrim?.ok !== false });
        } else {
          crim = { ok: false, reason: `ensureCriminal failed: ${crim?.reason ?? "unknown"}; gm fallback=${gmCrim?.ok ? "ok" : gmCrim?.error ?? "fail"}` };
        }
      }
      const maskAfterCrim = await readMaskState(page).catch(() => null);
      if (!crim?.ok || maskAfterCrim?.identity !== "criminal" || !maskAfterCrim?.masked) {
        addStep(testInfo, "S0 前置：场景 + 身份 + 候选探测 + 站位", "skipped", `无法建立红名劫匪（${crim?.reason ?? `identity=${maskAfterCrim?.identity} masked=${maskAfterCrim?.masked}`}）`);
        throw new Error( `data-precondition: identity 无法建立 red-name criminal/masked（${crim?.reason ?? "not-masked"}）`);
      }

      // 等初始警报归零（若上一动作残留 pending/响铃）
      let initSnap = await readAlarmSnapshot(page);
      if (!initSnap?.run) {
        addStep(testInfo, "S0 前置：场景 + 身份 + 候选探测 + 站位", "skipped", "客户端无 g.s.sys.city.run（非联机/未进入城市行动）");
        throw new Error( "data-precondition: 联机 cityRun 不可用（非联机/城市行动未就绪）");
      }
      const waitAlarmStart = Date.now();
      while (initSnap?.run && Number(initSnap.run.alarmPending ?? 0) > 0 && Date.now() - waitAlarmStart < 12_000) {
        await page.waitForTimeout(250);
        initSnap = await readAlarmSnapshot(page);
      }
      if (Number(initSnap?.run?.alarmPending ?? 0) > 0) {
        addStep(testInfo, "S0 前置：场景 + 身份 + 候选探测 + 站位", "skipped", `初始已有未结束警报（alarmPending=${initSnap.run.alarmPending}，等待 12s 未清）`);
        throw new Error( `data-precondition: 初始已有警报倒计时未结束（alarmPending=${initSnap.run.alarmPending}）`);
      }
      if (Number(initSnap.run.wanted ?? 0) !== 0) {
        const setZ = await gmSetWanted(page, { level: 0 }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        let zeroed = false;
        for (let i = 0; i < 16; i += 1) {
          await page.waitForTimeout(200);
          const s = await readAlarmSnapshot(page);
          if (s?.run && Number(s.run.wanted) === 0) { zeroed = true; break; }
        }
        summary.gm.setup.push({ action: "setWanted({level:0})", reason: "initial run.wanted !== 0", beforeWanted: initSnap.run.wanted, ok: setZ?.ok === true && zeroed, error: setZ?.error ?? null });
        testInfo.annotations.push({ type: "text-check", description: `gm-setup: setWanted(level=0) ${zeroed ? "ok" : "失败"} | before=${initSnap.run.wanted} after=${zeroed ? 0 : "?"}` });
        if (!zeroed) {
          addStep(testInfo, "S0 前置：场景 + 身份 + 候选探测 + 站位", "skipped", `初始通缉非 0 且 gmSetWanted(0) 未收敛（before=${initSnap.run.wanted}，gm=${setZ?.ok ? "ok" : setZ?.error ?? "fail"}）`);
          throw new Error( `data-precondition: 初始通缉非 0 且归零失败（wanted=${initSnap.run.wanted}）`);
        }
        initSnap = await readAlarmSnapshot(page);
      }
      beforeSnap = initSnap;
      summary.before = {
        at: beforeSnap.at, identity: beforeSnap.identity, masked: beforeSnap.masked, run: beforeSnap.run,
        alarm: beforeSnap.alarm, chips: beforeSnap.chips, cash: beforeSnap.bag.cash, bagCounts: counts(beforeSnap.bag.slots),
      };
      pointsBefore = Number(beforeSnap.run.points ?? 0);
      // 必须在 TP/站位/镜头预检之前开始采样：摄像头从角色进入视锥起就开始蓄热，警报可能在搜刮完成前出现
      observerInstalled = await installAlarmObserver(page);
      if (!observerInstalled) {
        addStep(testInfo, "S0 前置：场景 + 身份 + 候选探测 + 站位", "skipped", "页面侧警报 observer 安装失败（无法采样最早警报时间）");
        throw new Error( "data-precondition: 页面侧警报 observer 安装失败");
      }

      // 枚举候选（电箱启用 + 摄像头覆盖 + 新鲜 open_search 容器）并给出站位
      const pick = await pickAlarmTargets(page);
      summary.candidates = { ok: pick?.ok, counts: pick?.counts ?? null, tried: (pick?.candidates ?? []).map((c) => ({ container: c.container.id, store: c.store.root, panel: c.panel.id, camera: c.camera.id, stand: c.stand, geom: c.cameraGeom, priority: +c.priority.toFixed(2) })) };
      if (!pick?.ok || !pick.candidates?.length) {
        addStep(testInfo, "S0 前置：场景 + 身份 + 候选探测 + 站位", "skipped", `未找到「启用电箱+摄像头覆盖+新鲜 open_search 容器」的商店候选（${JSON.stringify(summary.candidates).slice(0, 300)}）`);
        throw new Error( "data-precondition: 候选池无启用电箱+摄像头覆盖+新鲜可搜容器的商店");
      }
      // 依次尝试候选：TP 到摄像头视野内站位 → 朝向提示 → 触发镜头蓄热确认（cameraHeat>0）
      let standOk = false;
      let lastReason = "";
      for (const cand of pick.candidates.slice(0, 5)) {
        selected = cand;
        const tp = await tpToPoint(page, cand.stand, { tolX: 0.8, tolZ: 0.8, tolY: 0.9 });
        if (!tp.ok) { lastReason = `tp:${tp.reason}`; continue; }
        const target = { id: cand.container.id, label: cand.container.label, x: cand.container.x, z: cand.container.z, radius: 1.6 };
        const face = await faceWithPrompt(page, target, { timeoutMs: 4_000 });
        if (!face.ok) { lastReason = `face:${face.reason ?? "no-prompt"} prompt=${String(face.prompt ?? "").slice(0, 60)}`; continue; }
        const reach = await readInReach(page, cand.container.id);
        if (!reach.valid || !reach.inReach) { lastReason = `inReach:${reach.valid ? reach.reason ?? "false" : reach.reason ?? "invalid"}`; continue; }
        // 确认摄像头确实看到（run.cameraHeat 由服务端私发本人，0..100）；最多等 1.5s
        const heatStart = Date.now();
        let heat = 0;
        while (Date.now() - heatStart < 1_500) {
          const hs = await readAlarmSnapshot(page);
          heat = Number(hs?.run?.cameraHeat ?? 0);
          if (heat > 0) break;
          await page.waitForTimeout(150);
        }
        if (!(heat > 0)) {
          // 若此时已意外出现 pending 也算被安防发现，但优先要求镜头蓄热
          const hs = await readAlarmSnapshot(page);
          if (!(Number(hs?.run?.alarmPending ?? 0) > 0)) { lastReason = `cameraHeat=0（摄像头未看见；pos=${JSON.stringify(hs?.pos)} stand=${JSON.stringify(cand.stand)}）`; continue; }
        }
        cameraHeatSeen = true;
        standOk = true;
        break;
      }
      if (!standOk || !selected) {
        addStep(testInfo, "S0 前置：场景 + 身份 + 候选探测 + 站位", "skipped", `候选站位/朝向/镜头可见性未通过（tried=${(summary.candidates.tried ?? []).map((t) => t.container).join(",")}；最后原因=${lastReason ?? "unknown"}）`);
        throw new Error( `data-precondition: 候选站位/朝向/摄像头可见性未满足（${lastReason ?? "unknown"}）`);
      }
      panelBefore = await readPanel(page, selected.panel.id);
      if (!panelBefore || panelBefore.alarmDisabled) {
        addStep(testInfo, "S0 前置：场景 + 身份 + 候选探测 + 站位", "skipped", `目标电箱不存在或已停用（panel=${JSON.stringify(panelBefore)}）`);
        throw new Error( `data-precondition: 目标电箱不存在/已停用（panel=${selected?.panel?.id ?? "-"}）`);
      }
      // 采集窗口与已有搜刮链并行观察；不等搜刮结束才开始，也不阻塞原有真实输入。
      countdownTask = observeCountdownWindow(page, testInfo, selected.camera.id, countdownAbort.signal)
        .catch((error) => ({ status: "blocked", reason: `observer-error:${String(error?.message ?? error).slice(0, 160)}` }));
      envShotPath = await shot(page, testInfo, "00-env.png", "场景/商店/容器站位/初始 HUD（无 city_wanted）");
      addStep(testInfo, "S0 前置：场景 + 身份 + 候选探测 + 站位", "passed",
        `商店=${selected.store.root}（${selected.store.name ?? "?"}/${selected.store.buildingId ?? "?"}） 电箱=${selected.panel.id}（disabled=${panelBefore.alarmDisabled}） 摄像头=${selected.camera.id}（dist=${selected.cameraGeom.dist3}m dot=${selected.cameraGeom.dot}） 容器=${selected.container.id}/${selected.container.blueprintId} 站位=(${selected.stand.x},${selected.stand.y},${selected.stand.z}) 镜头蓄热=${cameraHeatSeen ? "可见" : "未见"} 身份=${crimMethod} 初始wanted=${beforeSnap.run.wanted} points=${beforeSnap.run.points} cash=${beforeSnap.bag.cash}`);

      // 容器揭示 observer（警报 observer 已在 TP 前安装）
      lootObserver = await installLootObserver(page).catch(() => ({ installed: false }));

      // ---------- S1 直接搜刮一个容器（只验证搜刮动作、不取物） ----------
      tSearchStart = Date.now();
      await act(page, async () => { await pressE(page); }, { allowPromptMenu: true, aliveProbe: false, reason: "135-search", testInfo });
      const boxKey = `city:${selected.container.id}`;
      const searchStart = Date.now();
      let lootState = null;
      while (Date.now() - searchStart < 5_000) {
        lootState = await readLootState(page, { key: boxKey });
        const keyOk = lootState?.box?.key === boxKey || (lootState?.ui?.lootOpen === true);
        if (keyOk) {
          searchDone = true;
          searchBox = lootState?.box ? { key: lootState.box.key, pending: lootState.box.pending, visible: visibleCount(lootState.box), slots: lootState.box.slots?.length ?? 0 } : null;
          break;
        }
        await page.waitForTimeout(100);
      }
      tSearchDone = Date.now();
      summary.search = {
        boxKey, tSearchStart, tSearchDone, durationMs: tSearchDone - tSearchStart, searchDone, box: searchBox,
        panelOpen: Boolean(lootState?.ui?.lootOpen), lootSample: lootState ? { key: lootState.box?.key ?? null, pending: lootState.box?.pending ?? null, visible: lootState.box ? visibleCount(lootState.box) : null } : null,
      };
      if (!searchDone) {
        addStep(testInfo, "S1 搜刮动作完成", "failed", `按 E 后 5s 内未出现容器揭示/面板（boxKey=${boxKey}；loot=${JSON.stringify(summary.search.lootSample)}）`);
      } else {
        searchShotPath = await shot(page, testInfo, "02-search-done.png", "搜刮动作完成（容器揭示/面板，不取物）");
        addStep(testInfo, "S1 搜刮动作完成", "passed", `容器=${selected.container.id} boxKey=${boxKey} 耗时=${tSearchDone - tSearchStart}ms 揭示=${JSON.stringify(searchBox)} 面板=${lootState?.ui?.lootOpen ? "可见" : "否"}（未取任何物品）`);
      }

      // ---------- S2 等电控警报倒计时出现 ----------
      const alarmStart = Date.now();
      let alarmSawClerk = false;
      let lastSnap = null;
      let bestAlarm = null;
      while (Date.now() - alarmStart < 12_000) {
        const snap = await readAlarmSnapshot(page);
        if (snap?.run) lastSnap = snap;
        const run = snap?.run;
        const hud = snap?.alarm;
        if (run && (Number(run.alarmPending ?? 0) > 0 || run.alarmPendingBypassPanel === true)) {
          // 等到 HUD 也画出（同帧应该已有，给 250ms 容差）
          if (run.alarmPendingBypassPanel === true || /店员报警/.test(String(hud?.label ?? ""))) {
            alarmSawClerk = true;
            alarmSnap = snap;
            tAlarmSeen = tAlarmSeen ?? Date.now();
            break;
          }
          if (hud?.visible && /电控警报倒计时/.test(String(hud?.label ?? ""))) {
            alarmSnap = snap;
            bestAlarm = { snap, tAlarmSeen: Date.now() };
            break;
          }
        }
        if (hud?.visible && /店员报警/.test(String(hud?.label ?? ""))) {
          alarmSawClerk = true;
          alarmSnap = snap;
          tAlarmSeen = tAlarmSeen ?? Date.now();
          break;
        }
        if (hud?.visible && /电控警报倒计时/.test(String(hud?.label ?? ""))) {
          // HUD 已出现但 run 字段可能稍后；再轮询一帧取 run
          alarmSnap = snap;
          bestAlarm = { snap, tAlarmSeen: Date.now() };
          if (Number(run?.alarmPending ?? 0) > 0) break;
        }
        await page.waitForTimeout(100);
      }
      if (!alarmSnap && bestAlarm) alarmSnap = bestAlarm.snap;
      if (!alarmSnap) alarmSnap = lastSnap ? await readAlarmSnapshot(page) : null;
      tAlarmSeen = tAlarmSeen ?? (bestAlarm?.tAlarmSeen ?? null);
      if (!alarmSnap?.run) alarmSnap = await readAlarmSnapshot(page);
      // 警报最早出现时间以页面侧 observer 为准（observer 自 TP 前开始采样；轮询 tAlarmSeen 只是“本轮看到”的时间）
      const liveSamples = await readAlarmObserver(page);
      firstElectricSample = liveSamples.find((s) => s.alarmVisible === true && /电控警报倒计时/.test(String(s.alarmLabel ?? "")) && s.bypass !== true)
        ?? liveSamples.find((s) => Number(s.alarmPending ?? 0) > 0 && s.bypass !== true)
        ?? null;
      const firstAnyAlarmSample = liveSamples.find((s) => s.alarmVisible === true || Number(s.alarmPending ?? 0) > 0) ?? null;
      tAlarmFirst = firstElectricSample?.at ?? firstAnyAlarmSample?.at ?? null;
      alarmBeforeSearchStart = tAlarmFirst !== null && tSearchStart !== null ? tAlarmFirst < tSearchStart : null;
      alarmBeforeSearchDone = tAlarmFirst !== null && tSearchDone !== null ? tAlarmFirst < tSearchDone : null;
      const runAlarm = alarmSnap?.run ?? {};
      const hudAlarm = alarmSnap?.alarm ?? { visible: false, label: null, timeText: null };
      alarmPending = Number(runAlarm.alarmPending ?? 0);
      alarmBypass = runAlarm.alarmPendingBypassPanel === true;
      alarmVisible = hudAlarm.visible === true;
      alarmLabel = String(hudAlarm.label ?? "");
      const alarmTimeNum = Number(String(hudAlarm.timeText ?? "").replace(/[^\d.]/g, ""));
      alarmTimeOk = Number.isFinite(alarmTimeNum) && alarmTimeNum >= 1 && alarmTimeNum <= 10;
      alarmSnap = alarmSnap ?? {};
      alarmSnap.clerkPath = alarmSawClerk || alarmBypass || /店员报警/.test(alarmLabel);
      alarmSnap.tAlarmSeen = tAlarmSeen;
      const alarmShotFile = await shot(page, testInfo, "03-alarm-countdown.png", "警报倒计时（电控警报倒计时）");
      alarmShotPath = alarmShotFile;
      if (alarmVisible && alarmLabel === "电控警报倒计时" && !alarmBypass) {
        addStep(testInfo, "S2 电控警报倒计时出现", "passed", `容器=${selected.container.id} alarmPending=${alarmPending} bypass=${alarmBypass} HUD=${alarmLabel}/${hudAlarm.timeText} cameraHeat=${runAlarm.cameraHeat ?? 0} observer最早警报=${tAlarmFirst ?? "?"}（搜刮开始前=${alarmBeforeSearchStart} / 搜刮完成前=${alarmBeforeSearchDone}） 轮询首次观测=${tAlarmSeen ?? "?"}`);
      } else if (alarmSnap.clerkPath) {
        addStep(testInfo, "S2 电控警报倒计时出现", "failed", `误走店员报警路径（HUD=${alarmLabel || "-"} bypass=${alarmBypass} alarmPending=${alarmPending}）；未验证电控倒计时`);
      } else {
        addStep(testInfo, "S2 电控警报倒计时出现", "failed", `12s 内未观测到电控警报倒计时（alarmPending=${alarmPending} bypass=${alarmBypass} HUD=${alarmVisible ? alarmLabel : "hidden"} cameraHeat=${runAlarm.cameraHeat ?? 0} tSearchDone=${tSearchDone}）`);
      }

      // 保留原有搜刮后状态取样时机，不等新增倒计时的窗口/截图结束才读 wanted 和 points。
      afterSnap = await readAlarmSnapshot(page);
      countdown = await countdownTask;
      summary.countdown = countdown;
      countdownEvidence = countdown;
      const countdownStatus = countdown.status === "passed" && !countdown.screenshotOk ? "failed" : countdown.status;
      addStep(testInfo, "S2.1 电控警报三秒倒计时", countdownStatus,
        `${countdown.reason} | HUD ${countdown.start?.alarmTime ?? "?"}→${countdown.end?.alarmTime ?? "?"} | pending ${countdown.start?.alarmPending ?? "?"}→${countdown.end?.alarmPending ?? "?"} | elapsed=${countdown.elapsedMs ?? "?"}ms | alarm=${countdown.source?.id ?? "?"} | 首尾截图=${countdown.screenshotOk === true}`);
      await testInfo.attach("ROW-135-countdown", { body: JSON.stringify(countdown, null, 2), contentType: "application/json" });

      // 读取 observer 样本（同时停止页面侧采样）
      obsSamples = observerInstalled ? await readAlarmObserver(page, { stop: true }) : [];
      summary.observer = {
        installed: observerInstalled, samples: obsSamples.length,
        maxCameraHeat: obsSamples.reduce((m, x) => Math.max(m, Number(x.cameraHeat) || 0), 0),
        maxPoints: obsSamples.reduce((m, x) => Math.max(m, Number(x.points) || 0), 0),
        firstAlarmSample: obsSamples.find((x) => x.alarmVisible === true || Number(x.alarmPending ?? 0) > 0) ?? null,
        firstElectricSample: obsSamples.find((x) => x.alarmVisible === true && /电控警报倒计时/.test(String(x.alarmLabel ?? "")) && x.bypass !== true) ?? null,
        sampleSummary: obsSamples.filter((x, i) => i === 0 || i === obsSamples.length - 1 || (x.alarmVisible && (!obsSamples[i - 1]?.alarmVisible))).slice(0, 8),
      };

      // ---------- S3 通缉/恶名状态（已确认以源码为准） ----------
      pointsAfter = Number(afterSnap?.run?.points ?? 0);
      pointsDelta = pointsAfter - Number(pointsBefore ?? 0);
      afterSnap = afterSnap ?? {};
      summary.after = {
        at: afterSnap.at ?? null, identity: afterSnap.identity ?? null, masked: afterSnap.masked ?? null, run: afterSnap.run ?? null,
        alarm: afterSnap.alarm ?? null, chips: afterSnap.chips ?? null, cash: afterSnap.bag?.cash ?? null,
      };
      summary.alarm = {
        visible: alarmVisible, label: alarmLabel, timeText: hudAlarm.timeText ?? null, alarmPending, bypass: alarmBypass,
        cameraHeat: runAlarm.cameraHeat ?? 0, tSearchStart, tSearchDone, tAlarmFirst, tAlarmSeen,
        alarmBeforeSearchStart, alarmBeforeSearchDone,
        firstElectricSample, clerkPath: Boolean(alarmSnap.clerkPath), panelBefore,
        samples: obsSamples.filter((x) => x.alarmVisible).slice(-10),
      };
      afterShotPath = await shot(page, testInfo, "04-after-wanted.png", "搜刮后通缉/恶名状态（wanted 保持 0）");
      addStep(testInfo, "S3 搜刮后通缉/恶名状态", (Number(afterSnap?.run?.wanted ?? 0) === 0 && pointsDelta >= 5000) ? "passed" : "failed",
        `before{wanted=${beforeSnap.run.wanted},level=${beforeSnap.run.level},points=${beforeSnap.run.points}} after{wanted=${afterSnap?.run?.wanted ?? "?"},level=${afterSnap?.run?.level ?? "?"},points=${afterSnap?.run?.points ?? "?"}} pointsΔ=${pointsDelta} HUD wantedChip=${afterSnap?.chips?.wanted ? JSON.stringify(afterSnap.chips.wanted) : "无"} notorietyChip=${afterSnap?.chips?.notoriety ? JSON.stringify(afterSnap.chips.notoriety) : "无"}（旧预期「通缉等级上升」已确认作废，以源码为准）`);
    } catch (err) {
      fatal = err;
      const msg = String(err?.message ?? err).slice(0, 300);
      if (/^data-precondition:/.test(msg) || /Test is skipped/i.test(msg)) {
        summary.skipped = msg;
      } else {
        summary.fatal = { message: msg };
        addStep(testInfo, "异常", "failed", msg);
        console.error(new Date().toISOString(), "[chain]", "fatal", String(err?.stack ?? err).slice(0, 1200));
      }
    } finally {
      // ---------- Z 收尾（产品路径清理 + 身份/通缉恢复） ----------
      try {
        countdownAbort.abort();
        await countdownTask;
        await closeLootIfOpen(page).catch(() => undefined);
        await page.evaluate(() => { const s = window.__rnAlarmObs; if (s?.timer) clearInterval(s.timer); }).catch(() => undefined);
        // 1) 现金/物品恢复（只做搜刮开箱；若开箱自动入账 LOOSE_CASH/异常物品，用产品路径丢弃）
        const clean = { cashBefore: beforeSnap?.bag?.cash ?? null, cashAfter: null, droppedCash: null, droppedItems: [], bagBefore: beforeSnap ? counts(beforeSnap.bag.slots) : null, bagAfter: null };
        const lootNow = await readLootState(page).catch(() => null);
        if (lootNow?.bag) {
          clean.cashAfter = Number(lootNow.bag.cash ?? 0);
          const nowCounts = counts(lootNow.bag.slots);
          const beforeCounts = counts(beforeSnap?.bag?.slots ?? []);
          const extra = Object.entries(nowCounts).filter(([id, n]) => n > (beforeCounts[id] ?? 0));
          if (extra.length || (clean.cashBefore !== null && clean.cashAfter > clean.cashBefore)) {
            await moveToIsolatedSpot(page).catch(() => undefined);
            if (clean.cashBefore !== null && clean.cashAfter > clean.cashBefore) {
              clean.droppedCash = await dropCashViaProduct(page).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
            }
            for (const [id, n] of extra) {
              const r = await discardItemByCommand(page, id, { count: n - (beforeCounts[id] ?? 0) }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
              clean.droppedItems.push({ id, count: n - (beforeCounts[id] ?? 0), ok: r?.ok !== false });
            }
            await page.waitForTimeout(300);
          }
          const afterClean = await readLootState(page).catch(() => null);
          clean.bagAfter = afterClean?.bag ? counts(afterClean.bag.slots) : null;
          clean.cashAfterClean = afterClean?.bag?.cash ?? null;
        }
        summary.cleanup = clean;
        if (clean.droppedCash || clean.droppedItems.length) {
          testInfo.annotations.push({ type: "text-check", description: `cleanup: product-drop cash=${JSON.stringify(clean.droppedCash)} items=${JSON.stringify(clean.droppedItems)}` });
        }
        // 2) 通缉恢复（正常情况下 wanted 保持 0；若异常变化且允许 G1 则清零并回读）
        const endSnap = await readAlarmSnapshot(page).catch(() => null);
        if (endSnap?.run && Number(endSnap.run.wanted ?? 0) !== 0) {
          const zr = await gmSetWanted(page, { level: 0 }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          let zeroed = false;
          for (let i = 0; i < 12; i += 1) {
            await page.waitForTimeout(200);
            const s = await readAlarmSnapshot(page);
            if (s?.run && Number(s.run.wanted) === 0) { zeroed = true; break; }
          }
          summary.gm.cleanup.push({ action: "setWanted({level:0})", reason: "wanted changed during test", ok: zr?.ok !== false && zeroed, error: zr?.error ?? null });
          testInfo.annotations.push({ type: "text-check", description: `gm-cleanup: setWanted(level=0) ${zeroed ? "ok" : "失败"} | before=${endSnap.run.wanted}` });
        }
        // 3) 身份还原
        if (identityBefore) {
          const restored = await restoreIdentity(page, identityBefore).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          const afterId = await readMaskState(page).catch(() => null);
          testInfo.annotations.push({ type: "text-check", description: `state-normalize: 恢复身份 ${identityBefore}（${afterId?.identity === identityBefore ? "ok" : "失败"}，after=${afterId?.identity ?? "unknown"}，method=${restored?.method ?? "?"}）` });
          console.log(new Date().toISOString(), "[chain]", "identity-restore", JSON.stringify({ to: identityBefore, ok: restored?.ok !== false, after: afterId?.identity ?? null, method: restored?.method ?? null }));
        }
        if (godGuard) {
          const godRestore = await restoreGodGuard(page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          godGuard = null;
          testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${godRestore.before} after=${godRestore.after} ok=${godRestore.ok} method=${godRestore.action}${godRestore.reason ? ` reason=${godRestore.reason}` : ""}` });
        }
        cleanupShotPath = await shot(page, testInfo, "99-cleanup.png", "收尾后（状态归一/残余）").catch(() => null);
        summary.gm.available = await gmAvailable(page).catch(() => null);
        await testInfo.attach("ROW-135-summary", { body: JSON.stringify(summary, null, 2), contentType: "application/json" }).catch(() => undefined);
        saveResult(testInfo);
      } catch (cleanupErr) {
        console.error(new Date().toISOString(), "[chain]", "cleanup-error", String(cleanupErr?.message ?? cleanupErr).slice(0, 300));
        summary.cleanupError = String(cleanupErr?.message ?? cleanupErr).slice(0, 300);
        saveResult(testInfo);
      }
    }

    if (fatal) throw fatal;

    // ---------- 硬断言（只读产品状态/HUD 合同） ----------
    const panelAfterFinal = selected ? await readPanel(page, selected.panel.id).catch(() => null) : panelAfter;
    const initWanted = Number(beforeSnap?.run?.wanted ?? NaN);
    const initWantedChip = beforeSnap?.chips?.wanted ?? null;
    const panelInitDisabled = panelBefore?.alarmDisabled ?? null;
    const panelFinalDisabled = panelAfterFinal?.alarmDisabled ?? null;
    const afterWanted = Number(afterSnap?.run?.wanted ?? NaN);

    expect(initWanted).toBe(0); // A1
    expect(Boolean(initWantedChip)).toBe(false); // A2
    expect(panelInitDisabled).toBe(false); // A3
    expect(searchDone).toBe(true); // A4
    expect(Number(pointsDelta)).toBeGreaterThanOrEqual(5000); // A5
    expect(alarmVisible).toBe(true); // A6
    expect(Number(alarmPending)).toBeGreaterThan(0); // A7
    expect(alarmBypass).toBe(false); // A8
    expect(alarmLabel).toBe("电控警报倒计时"); // A9
    expect(alarmTimeOk).toBe(true); // A10
    expect(afterWanted).toBe(0); // A11
    expect(panelFinalDisabled).toBe(false); // A12
    if (countdown?.status === "blocked") throw new Error(`data-precondition: 倒计时观察窗口不足（${countdown?.reason}）`);
    expect(countdown?.status, countdown?.reason).toBe("passed"); // A13
    expect(countdownNumber(countdown.start) - countdownNumber(countdown.end)).toBeGreaterThan(0); // A14
    expect(countdown.screenshotOk).toBe(true); // A15
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
