/**
 * g5-dev-g5-07：ROW-317（不满足可进入条件时检查战场入口）专属能力 flow（DEV-G5-07 独占）。
 *
 * 产品源码（D:\codes\redname @ c911bce52c，只读）：
 *   - 帮派面板：`ui/panels/gang.ts:248-345`（mode=syncing|gate|main；main 四页签 帮派/冲突/生意控制/成员；
 *     `state.tab==="conflicts"` 时 `buildConflictsData` → `ui/panels/gangLive.ts:221-278 realmConflicts`）；
 *     `ui-components/web/gang-land/gang-view/conflictTab.ts:159-367`（`article.rn-pc-gv-war[data-war-id]`、
 *     `.rn-pc-gv-war-title/.rn-pc-gv-war-kind/.rn-pc-gv-war-size/.rn-pc-gv-kv-k/.rn-pc-gv-kv-v/.rn-pc-gv-note`；
 *     空态 `.rn-pc-gv-note` 文案 warsEmptyText「当前没有进行中的战争」；joinWrap 仅在 w.onJoin 存在时可见）。
 *   - 冲突数据：`realm-ui/realmContest.ts:519-528 buildRealmConflictsData`（本地 `backend/local/clan.ts:107-196 contests()` 由
 *     gangs.wars / businesses / districts bids 生成回合；`core/realm.ts:262-266 contestRole` 仅 sides 含本帮(side)或有本帮出价(bidder)才非 none）。
 *   - 参战判定/命令：`core/systems/gangs/wars.ts:36-67 warEntryStatus/warJoinBlock/canJoinWar/joinWar`；
 *     `core/systems/gangs/index.ts:127-132 gangs.joinWar`（无未结算战争 → 「战争不存在」）。
 *   - HUD chip：`ui/panels/gang.ts:390-407 registerHudChip("war_entry")`（本地 worldContests:false 走
 *     `g.s.sys.gangs.wars.find(canJoinWar)`；label 源码为「公会战可进入」，CSV 写「地盘战可进入」→ 两者都扫并按实测记录）。
 *   - 建帮：`core/systems/gangs/management.ts:245-256 foundGang`（需 eligible、bankOpen、deposit ≥ foundCost 5500）；
 *     `core/data/gang.ts:43-44,64 clanTagError`（CLAN_TAG_RE=/^[A-Za-z0-9]{4}$/，标签 4 位字母或数字）；
 *     本地 GM `backend/local/gm.ts:21-24 runCommand`（deposit=开户+$500,000 存款，仅 setup）。
 *   - 首次登船货梯过场输入门禁（2026-12-18 ROW-317 本地失败根因，见 docs/tmp/test/row-317-local-failure-triage.md）：
 *     `main.ts:1676-1683` 先 `loadingScreen.hidden = true` 再 `freight.enter(...)`，所以「loading 隐藏 + locId」不是真实输入就绪；
 *     `freightArrival.ts:34-54` 建 `iframe.freight-arrival`（z-index 200）并 `frame.focus()`，靠 localStorage `redname:freight-arrival:v1:<playerId>` 去重，
 *     隔离 incognito 空档每次首进 prison 必播；`freightArrival.ts:19-27` `freight:cut` 后淡出 → `cancel()` 移除 iframe → `canvas.focus()`；
 *     `render/input.ts:236` 把 `onKeyDown` 挂在父页面 `window`，`:924-1002` 的菜单键分发（`menu.gang=KeyL` → `panels.open("gang")`）
 *     只在父页面收到 keydown 时发生，iframe 持焦时按键被过场吞掉；
 *     `freight-intro/intro.js:7-11,219-226,524-529,599-602,658-667` 字幕到 15.05s + `ended` → `freight:cut` + 1.5s 黑屏 + 0.45s 淡出，典型 20~25s。
 *
 * 约束：只在隔离 incognito solo slot（b09_317）内 GM setup + 产品命令建帮；不写死坐标（不涉及站位/TP）；
 *       等待全部 pollUntil 产品状态；不改变被测入口判定（只读/真实点击/产品命令探测并记录原文）。
 *
 * 货梯过场门禁（目标 → 前置/动作/断言/证据/结果 → 预算/清理）：
 *   目标：过场 iframe 卸载、`document.activeElement` 回游戏页、游戏 shell 就绪后，才允许 GM/键盘输入（rn-dialog 铁律「载入阶段禁止 GM」）。
 *   前置：隔离单机页已打开、页面已置前；读取只读探针 `readFreightIntroProbe`（iframe/焦点/游戏态/加载层/视频字幕，全部产品运行期字段）。
 *   动作：`pollUntil` 每 250ms 读探针，连续 3 次（≥500ms）满足 `clean` 才放行；上限 40s（覆盖典型 20~25s，留环境余量，不放大面板轮询 5s）。
 *   断言：`iframe.freight-arrival` 不存在、`activeElement` 非 IFRAME/输入框、`g.p/loc/hasServer` 就绪、loading 遮罩不可见。
 *   证据：`introClearedMs` / `introProbe`（首次+末次采样、稳定次数）写独立日志 `intro-gate.jsonl` 与中文 steps、result.json 的 setup/observed。
 *   结果：放行才 `readRuntimeKeymap`/`pressCode`/`clickGangTab`；超时记 failed 步骤并 throw「前置未满足(输入): 货梯过场未结束…」，不 skip、不伪造面板、不固定 sleep。
 *   预算/清理：门禁只多等稳定采样或至多 40s；无 GM、无物品/身份/载具改动，无资源需清理；日志由 spec 在 finally 落盘/attach。
 */
import fs from "node:fs";
import { pollUntil } from "./poll.mjs";
import { closeAllVisiblePanels, soloBackendGm } from "./b09-dev-b09-06.mjs";
import { actGame } from "./b08-dev-b08-02.mjs";
import { readRuntimeKeymap, pressCode, readGangPanelState, clickGangTab } from "./b09-dev-b09-13.mjs";

/** 隔离单机页 GM runCommand 包装（仅 setup）。 */
export async function soloGmRun(page, id) {
  const res = await soloBackendGm(page, "runCommand", [id]);
  return { ok: res?.ok === true, data: res?.data ?? null, error: res?.error ?? null, id };
}

/** 读单机帮派战争/入口状态（g 权威字段 + 帮派冲突页 DOM + HUD 文本）。 */
export function readGangWarState(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      if (el.hidden === true) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const p = g?.p ?? null;
    const loc = g?.loc ?? null;
    if (!g || !p) return { ok: false, reason: "game-not-ready", panels: [], hud: { hints: [] } };
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
    const st = g.s?.sys?.gangs ?? null;
    const gangs = Array.isArray(st?.gangs) ? st.gangs : [];
    const mine = gangs.find((xg) => Array.isArray(xg?.members) && xg.members.some((m) => m && m.id === "player")) ?? null;
    const wars = (Array.isArray(st?.wars) ? st.wars : []).map((w) => ({
      businessId: w?.businessId ?? null,
      resolved: w?.resolved === true,
      prepareH: num(w?.prepareH),
      slotOwner: w?.slotOwner ?? null,
      attacker: w?.attacker ?? null,
      rosterLocked: Boolean(w?.roster && w.roster.length),
      bids: (Array.isArray(w?.bids) ? w.bids : []).map((b) => ({ gangId: b?.gangId ?? null, amount: num(b?.amount) })),
      involvesPlayerGang: Boolean(mine && (w?.bids ?? []).some((b) => b && b.gangId === mine.id)),
      slotOwnerIsPlayerGang: Boolean(mine && w?.slotOwner && w.slotOwner === mine.id),
    }));
    const bidTargets = Object.keys(st?.bids ?? {});
    const businesses = (Array.isArray(st?.businesses) ? st.businesses : []).map((b) => ({ id: b?.id ?? null, tier: num(b?.tier), owner: b?.owner ?? null }));
    const clockH = num(g.clockH);
    const panels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel);
    const gangPanel = [...document.querySelectorAll('#ui .panel[data-panel="gang"]')].find(vis) ?? null;
    const cards = gangPanel ? [...gangPanel.querySelectorAll("article.rn-pc-gv-war")].filter(vis).map((card) => {
      const btns = [...card.querySelectorAll("button")].filter(vis);
      const joinBtn = btns.find((b) => !b.closest(".rn-pc-gv-subtle")) ?? btns[btns.length - 1] ?? null;
      return {
        warId: card.dataset?.warId ?? null,
        title: tx(card.querySelector(".rn-pc-gv-war-title")),
        kind: tx(card.querySelector(".rn-pc-gv-war-kind")),
        size: tx(card.querySelector(".rn-pc-gv-war-size")),
        note: tx(card.querySelector(".rn-pc-gv-note")),
        text: tx(card).slice(0, 240),
        join: joinBtn ? {
          text: tx(joinBtn).slice(0, 40),
          disabled: joinBtn.disabled === true || joinBtn.getAttribute("aria-disabled") === "true",
          visible: vis(joinBtn),
          parentVisible: vis(joinBtn.parentElement),
        } : null,
        joinVisible: btns.some((b) => vis(b) && b.closest(".rn-pc-gv-war") && b.getBoundingClientRect().width > 1),
      };
    }) : [];
    const emptyEls = gangPanel ? [...gangPanel.querySelectorAll(".rn-pc-gv-note")].filter(vis).map((e) => tx(e)).filter(Boolean) : [];
    const claimsEls = gangPanel ? [...gangPanel.querySelectorAll("[data-claim-id]")].filter(vis).map((e) => tx(e).slice(0, 120)) : [];
    const hudScan = [];
    const hintRe = /公会战可进入|地盘战可进入|可进入/;
    for (const el of [...document.querySelectorAll("#ui *")]) {
      if (!vis(el)) continue;
      const t = tx(el);
      if (t && t.length <= 80 && hintRe.test(t)) {
        const parentText = tx(el.parentElement).slice(0, 80);
        if (!hudScan.some((x) => x.text === t)) hudScan.push({ text: t, tag: el.tagName, cls: String(el.className || "").slice(0, 60), parentText });
      }
    }
    const toasts = [...document.querySelectorAll(".hud-toasts > *, .hud-toast, .toast")].filter(vis).map((e) => tx(e)).filter(Boolean).slice(-6);
    const loadEl = document.querySelector('[data-rn-component="loading-screen"]');
    const loadingVisible = Boolean(loadEl && loadEl.hidden !== true && vis(loadEl));
    const fatalEl = [...document.querySelectorAll(".fatal, .rn-pc-fatal, .rn-pc-loading-status[role=alert]")].find(vis) ?? null;
    return {
      ok: true,
      remote: Boolean(g.remote),
      hasServer: Boolean(g.hasServer),
      locId: loc?.def?.id ?? null,
      loadingVisible,
      panels,
      gangPanelVisible: Boolean(gangPanel && vis(gangPanel)),
      clockH,
      hourOfDay: clockH === null ? null : Math.round(((clockH % 24) + 24) % 24 * 100) / 100,
      identity: p.identity ?? null,
      bankOpen: p.bankOpen === true,
      deposit: num(p.deposit),
      playerGang: mine ? {
        id: mine.id ?? null, name: mine.name ?? null, tag: mine.tag ?? null,
        memberCount: Array.isArray(mine.members) ? mine.members.length : 0,
        bank: num(mine.bank), frozen: num(mine.frozen),
      } : null,
      wars,
      unresolvedWars: wars.filter((w) => !w.resolved).length,
      playerInvolvedWars: wars.filter((w) => w.involvesPlayerGang).length,
      bidTargets,
      businesses,
      conflictUi: {
        cardCount: cards.length,
        cards,
        emptyTexts: emptyEls,
        claims: claimsEls,
        joinButtons: cards.map((c) => c.join).filter(Boolean),
        usableJoinCount: cards.filter((c) => c.join && c.join.visible && !c.join.disabled).length,
      },
      hud: {
        hints: hudScan,
        anyHintVisible: hudScan.length > 0,
        hitText: hudScan.map((x) => x.text).join(" | "),
      },
      toasts,
      fatalText: fatalEl ? tx(fatalEl).slice(0, 140) : "",
      href: String(location.href || ""),
    };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), panels: [], conflictUi: { cardCount: 0, cards: [], emptyTexts: [], claims: [], joinButtons: [], usableJoinCount: 0 }, hud: { hints: [], anyHintVisible: false, hitText: "" }, wars: [], toasts: [] }));
}

/** 隔离单机 slot 建帮（GM 仅 deposit 开户+存款 setup；foundGang 产品命令）。
 *  tag 必须满足 core/data/gang.ts:43-44,64 的 CLAN_TAG_RE=/^[A-Za-z0-9]{4}$/（旧默认 "TST" 3 位会返回「标签须为 4 位字母或数字」）。 */
export async function setupSoloGang(page, { name = "测试帮派", tag = "TST1" } = {}) {
  const out = { ok: false, stage: "init", reason: null, phases: [], gm: [], found: null, state: null };
  const rec = (stageName, ok, detail = null) => { out.phases.push({ name: stageName, ok: Boolean(ok), detail }); };
  const s0 = await readGangWarState(page);
  if (!s0.ok) { out.reason = "state-unreadable"; return out; }
  if (s0.remote) { out.reason = "not-solo-page"; return out; }
  if (s0.playerGang) { out.ok = true; out.stage = "done"; out.found = { ok: true, already: true }; out.state = s0; rec("已存在玩家帮派", true, { id: s0.playerGang.id }); return out; }
  const dep = await soloGmRun(page, "deposit");
  out.gm.push(dep);
  const hitBank = await pollUntil(() => readGangWarState(page), (s) => Boolean(s?.ok && s?.bankOpen === true), { timeoutMs: 4_500, pollMs: 160, label: "solo-deposit-bank-open", log: false });
  rec("GM deposit（开户+存款，仅 setup）", dep.ok && hitBank.ok === true, { ok: dep.ok, error: dep.error, bankOpen: hitBank.value?.bankOpen ?? null, deposit: hitBank.value?.deposit ?? null });
  if (!dep.ok || !hitBank.ok) { out.stage = "state"; out.reason = `gm-deposit-failed:${dep.error ?? "not-applied"}`; out.state = await readGangWarState(page); return out; }
  const fg = await actGame(page, "gangs.foundGang", { name, tag });
  out.found = fg;
  const hitGang = await pollUntil(() => readGangWarState(page), (s) => Boolean(s?.ok && s?.playerGang && s.playerGang.id), { timeoutMs: 4_500, pollMs: 160, label: "solo-found-gang", log: false });
  rec("产品命令 gangs.foundGang", fg.ok && hitGang.ok === true, { ret: fg.ret, error: fg.error, playerGang: hitGang.value?.playerGang ?? null });
  const st = hitGang.value ?? await readGangWarState(page);
  out.state = st;
  if (!hitGang.ok || !st.playerGang) { out.stage = "state"; out.reason = `found-gang-failed:${fg.ret ?? fg.error ?? "not-applied"}`; return out; }
  out.ok = true; out.stage = "done"; out.reason = null;
  return out;
}

/** 货梯过场输入门禁只读探针：iframe / 焦点 / 游戏 shell / 加载层 / 过场视频字幕（产品运行期字段，不发输入、不改状态）。 */
export function readFreightIntroProbe(page) {
  return page.evaluate(() => {
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const frame = document.querySelector("iframe.freight-arrival");
    const active = document.activeElement ?? null;
    const activeTag = active ? String(active.tagName ?? "").toUpperCase() : "";
    const typingTarget = Boolean(active && (activeTag === "INPUT" || activeTag === "TEXTAREA" || activeTag === "SELECT" || active.isContentEditable === true));
    const canvas = document.querySelector("canvas") ?? null;
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const inp = window.__loop?.input ?? null;
    const loadingOverlay = typeof inp?.isLoadingOverlayVisible === "function" ? inp.isLoadingOverlayVisible() === true : null;
    const loadEl = document.querySelector('[data-rn-component="loading-screen"], .loading-screen');
    const loadingVisible = Boolean(loadEl && loadEl.hidden !== true);
    let video = null;
    let captionCue = "";
    try {
      const doc = frame?.contentDocument ?? null;
      const v = doc?.querySelector("video") ?? null;
      if (v) {
        video = {
          currentTime: Math.round(Number(v.currentTime ?? 0) * 100) / 100,
          readyState: Number(v.readyState ?? 0),
          paused: v.paused === true,
          ended: v.ended === true,
          errorCode: v.error?.code ?? null,
        };
      }
      captionCue = tx(doc?.querySelector('div[lang="zh-CN"]')).slice(0, 120);
    } catch (err) {
      video = { unreadable: String(err?.message ?? err).slice(0, 80) };
    }
    return {
      ok: true,
      at: Date.now(),
      framePresent: Boolean(frame),
      frameFocused: Boolean(frame && active === frame),
      activeTag,
      activeClass: active ? String(active.className ?? "").slice(0, 80) : "",
      canvasFocused: Boolean(canvas && active === canvas),
      documentHasFocus: document.hasFocus() === true,
      typingTarget,
      focusBack: activeTag !== "IFRAME" && !typingTarget,
      gameShellReady: Boolean(g && g.p && g.loc && g.loc.def?.id && g.hasServer === true),
      locId: g?.loc?.def?.id ?? null,
      loadingVisible,
      loadingOverlay,
      video,
      captionCue,
      href: String(location.href ?? ""),
    };
  }).catch((e) => ({
    ok: false, reason: String(e?.message ?? e).slice(0, 140), at: Date.now(),
    framePresent: null, frameFocused: null, activeTag: "", activeClass: "", canvasFocused: false,
    documentHasFocus: false, typingTarget: false, focusBack: false, gameShellReady: false,
    locId: null, loadingVisible: null, loadingOverlay: null, video: null, captionCue: "", href: "",
  }));
}

/** 探针「过场已结束、焦点回到游戏页」判据（只读原始字段，不判派生布尔量）。 */
const freightIntroClean = (s) => Boolean(s && s.ok === true
  && s.framePresent === false && s.frameFocused === false && s.focusBack === true
  && s.gameShellReady === true && s.loadingVisible === false && s.loadingOverlay !== true);

/** 中文诊断文案（供独立日志 / steps / 抛错共用；原始探针值另存 introProbe 字段）。 */
function freightIntroDiagnosis(s) {
  const p = s ?? {};
  const frameText = p.framePresent === true ? "仍在" : (p.framePresent === false ? "已卸载" : "未知");
  return `探针读取：${p.ok === true ? "正常" : `异常（${p.reason ?? "未知"}）`}；过场帧：${frameText}；过场帧持焦：${p.frameFocused ? "是" : "否"}；焦点标签：${p.activeTag || "无"}；游戏页焦点：${p.focusBack ? "是" : "否"}；画布持焦：${p.canvasFocused ? "是" : "否"}；游戏页就绪：${p.gameShellReady ? "是" : "否"}；游戏场景：${p.locId ?? "无"}；加载遮罩：${p.loadingVisible ? "可见" : "隐藏"}；字幕：${p.captionCue || "无"}；视频时间：${p.video?.currentTime ?? "无"} 秒`;
}

/**
 * 等首次登船货梯过场结束（pollUntil 产品状态 + 连续稳定采样），之后才允许 GM / 键盘输入。
 * 超时：写独立日志与 failed 中文步骤，并 throw「前置未满足(输入): 货梯过场未结束…」（硬失败留证，不 skip）。
 */
export async function waitFreightIntroClear(page, {
  timeoutMs = 40_000, pollMs = 250, stableSamples = 3, logPath = null, onStep = null, label = "货梯过场输入门禁",
} = {}) {
  const t0 = Date.now();
  let first = null;
  let last = null;
  let streak = 0;
  let samples = 0;
  let firstCleanAt = null;
  let introActiveSeen = false;
  let nextHeartbeatMs = 5_000;
  const writeLog = (stage, text, extra = {}) => {
    const at = new Date().toISOString();
    const rec = { at, stage, label, 耗时毫秒: Date.now() - t0, 说明: text, ...extra };
    if (logPath) {
      try { fs.appendFileSync(logPath, `${JSON.stringify(rec)}\n`); } catch { /* 诊断日志不影响主流程 */ }
    }
    console.log(at, "[intro-gate]", `${stage} | ${text}`, JSON.stringify(extra));
  };
  writeLog("开始", `等待过场帧卸载、焦点回游戏页并连续 ${stableSamples} 次稳定采样；上限 ${Math.round(timeoutMs / 1000)} 秒（iframe.freight-arrival + document.activeElement）`, { introClearedMs: null, introProbe: null });
  const hit = await pollUntil(() => readFreightIntroProbe(page), (s) => {
    samples += 1;
    if (!first) first = s;
    last = s;
    if (s?.framePresent === true || s?.frameFocused === true) introActiveSeen = true;
    const ok = freightIntroClean(s);
    if (ok) {
      if (streak === 0) firstCleanAt = Date.now();
      streak += 1;
    } else {
      streak = 0;
      firstCleanAt = null;
    }
    const ms = Date.now() - t0;
    if (ms >= nextHeartbeatMs) {
      writeLog("心跳", `第 ${samples} 次采样，稳定采样 ${streak}/${stableSamples}；${freightIntroDiagnosis(s)}`, { introClearedMs: null, introProbe: s, stable: `${streak}/${stableSamples}` });
      nextHeartbeatMs += 5_000;
    }
    return ok && streak >= stableSamples && firstCleanAt !== null && Date.now() - firstCleanAt >= 500;
  }, { timeoutMs, pollMs, label: "freight-intro-clear", log: false });
  const introClearedMs = hit.ok ? hit.ms : null;
  const introProbe = (hit.ok ? hit.value : hit.last) ?? last;
  const out = {
    ok: Boolean(hit.ok), introClearedMs, introProbe, firstProbe: first,
    samples, stableSamples, streak, introActiveSeen,
    already: Boolean(hit.ok && introActiveSeen === false),
    reason: hit.reason ?? null, logPath: logPath ?? null,
  };
  if (!hit.ok) {
    const text = `前置未满足(输入): 货梯过场未结束（等待 ${(hit.ms / 1000).toFixed(1)} 秒仍未满足；${freightIntroDiagnosis(introProbe)}；稳定采样 ${streak}/${stableSamples}；采样 ${samples} 次；曾见过过场：${introActiveSeen ? "是" : "否"}；独立日志：${logPath ?? "无"}）`;
    writeLog("超时", text, { introClearedMs, introProbe, firstProbe: first, stable: `${streak}/${stableSamples}` });
    if (onStep) onStep("货梯过场输入门禁", "failed", text);
    throw new Error(text);
  }
  const cleared = `货梯过场结束，耗时 ${(introClearedMs / 1000).toFixed(1)} 秒；连续稳定采样 ${stableSamples} 次（共 ${samples} 次）；${introActiveSeen ? "确认见过过场帧并已卸载" : "本次未播放过场（已有访问标记）"}；${freightIntroDiagnosis(introProbe)}`;
  writeLog("放行", cleared, { introClearedMs, introProbe, firstProbe: first, stable: `${streak}/${stableSamples}` });
  if (onStep) onStep("货梯过场输入门禁", "passed", cleared);
  return out;
}

/** 运行期键位打开帮派面板并真实点击「冲突」页签。
 *  入口门禁：先等货梯过场 iframe 卸载 + 焦点回游戏页（稳定采样、40s 上限），才允许读键位/按键；不伪造 __panels.open。 */
export async function openGangConflictsTab(page, { timeoutMs = 5_000, introTimeoutMs = 40_000, introLogPath = null, onIntroStep = null } = {}) {
  const out = { ok: false, stage: "intro-gate", reason: null, intro: null, introClearedMs: null, introProbe: null, keymap: null, press: null, panel: null, tab: null };
  const intro = await waitFreightIntroClear(page, {
    timeoutMs: introTimeoutMs, logPath: introLogPath, onStep: onIntroStep, label: "打开帮派冲突页前二次确认货梯过场",
  });
  out.intro = { ok: intro.ok, already: intro.already, samples: intro.samples, introActiveSeen: intro.introActiveSeen, stableSamples: intro.stableSamples };
  out.introClearedMs = intro.introClearedMs;
  out.introProbe = intro.introProbe;
  out.stage = "keymap";
  const km = await readRuntimeKeymap(page);
  out.keymap = { codes: km.codes ?? {}, caps: km.caps ?? {}, source: km.source ?? null };
  const gangCode = km.codes?.["menu.gang"] ?? "KeyL";
  const pr = await pressCode(page, gangCode, { settleMs: 120 });
  out.press = { ok: pr.ok === true, code: gangCode, reason: pr.reason ?? null };
  if (!pr.ok) { out.stage = "press"; out.reason = `press-failed:${pr.reason ?? "unknown"}`; return out; }
  const hit = await pollUntil(() => readGangPanelState(page), (s) => Boolean(s?.panelVisible), { timeoutMs, pollMs: 150, label: "solo-gang-panel-open", log: false });
  const panel = hit.value ?? await readGangPanelState(page);
  out.panel = { ok: hit.ok === true, panelVisible: panel.panelVisible === true, viewPresent: panel.viewPresent === true, mode: panel.mode ?? "unknown", tabs: panel.visibleTabs ?? panel.tabs ?? [], panelIds: panel.panelIds ?? [] };
  if (!hit.ok || panel.panelVisible !== true) { out.stage = "panel"; out.reason = `gang-panel-not-open(panels=${(panel.panelIds ?? []).join("/") || "无"} mode=${panel.mode ?? "unknown"})`; return out; }
  if (panel.mode !== "main") { out.stage = "state"; out.reason = `gang-panel-not-main(mode=${panel.mode ?? "unknown"})`; return out; }
  const tab = await clickGangTab(page, "conflicts", { timeoutMs: 4_000 });
  out.tab = { ok: tab.ok === true, tabId: "conflicts", reason: tab.reason ?? null, selected: (tab.state?.tabs ?? []).filter((x) => x.selected).map((x) => x.id) };
  if (!tab.ok) { out.stage = "input"; out.reason = `conflict-tab-click-failed:${tab.reason ?? "unknown"}`; return out; }
  await page.waitForTimeout(260);
  out.ok = true; out.stage = "done"; out.reason = null;
  return out;
}

/** 在无可用进入入口时尝试进入：优先真实点击可用 join 按钮；否则记录无入口 + 产品命令 gangs.joinWar 返回原文。 */
export async function attemptWarEntry(page, { timeoutMs = 4_500 } = {}) {
  const out = { ok: false, stage: "init", reason: null, before: null, clicked: false, click: null, after: null, uiEntryAvailable: false, uiFeedback: null, command: null, blocked: null };
  const before = await readGangWarState(page);
  out.before = { conflictUi: before.conflictUi, hud: before.hud, wars: before.wars, unresolvedWars: before.unresolvedWars, playerInvolvedWars: before.playerInvolvedWars, locId: before.locId, clockH: before.clockH };
  const cards = before.conflictUi?.cards ?? [];
  const usable = cards.find((c) => c.join && c.join.visible && !c.join.disabled) ?? null;
  if (usable) {
    out.uiEntryAvailable = true;
    const cardLoc = page.locator(`#ui .panel[data-panel="gang"] article.rn-pc-gv-war[data-war-id="${usable.warId}"] button`).filter({ visible: true }).last();
    let err = null;
    const cnt = await cardLoc.count().catch(() => 0);
    if (cnt > 0) await cardLoc.click({ timeout: 3_500 }).catch((e) => { err = String(e?.message ?? e).slice(0, 140); });
    else err = "join-button-locator-missing";
    out.clicked = !err;
    out.click = { ok: !err, reason: err, warId: usable.warId };
    if (!err) {
      const hit = await pollUntil(() => readGangWarState(page), (s) => Boolean(s?.ok && ((s.panels ?? []).length === 0 || (s.locId ?? "").startsWith("war:") || (s.toasts ?? []).length > 0)), { timeoutMs, pollMs: 200, label: "war-entry-click", log: false });
      const after = hit.value ?? await readGangWarState(page);
      out.after = { locId: after.locId, panels: after.panels, toasts: after.toasts, warEntryCards: after.conflictUi?.cardCount ?? 0 };
      out.uiFeedback = (after.toasts ?? []).join(" | ") || null;
    }
  } else {
    out.uiEntryAvailable = false;
    out.uiFeedback = `冲突页无可用进入按钮（战争卡片 ${cards.length} 张；空态=${(before.conflictUi?.emptyTexts ?? []).join("/") || "无"}）`;
  }
  const target = (before.wars ?? []).find((w) => !w.resolved && w.businessId)?.businessId ?? (before.businesses ?? [])[0]?.id ?? null;
  if (target) {
    const probe = await actGame(page, "gangs.joinWar", { businessId: target });
    out.command = { businessId: target, ret: probe.ret ?? null, error: probe.error ?? null };
  } else {
    out.command = { businessId: null, ret: null, error: "no-business-target" };
  }
  const cmdRejected = Boolean(out.command && (out.command.ret !== null && out.command.ret !== undefined && String(out.command.ret).length > 0));
  out.blocked = !out.clicked && !out.uiEntryAvailable && cmdRejected;
  out.ok = true; out.stage = "done"; out.reason = null;
  return out;
}

/** 关闭所有可见面板并回读 HUD（供截图记录无进入提示）。 */
export async function closePanelsAndReadHud(page) {
  const closeRes = await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
  const hit = await pollUntil(() => readGangWarState(page), (s) => Boolean(s?.ok && !(s.panels ?? []).includes("gang")), { timeoutMs: 4_000, pollMs: 160, label: "gang-panel-closed", log: false });
  const st = hit.value ?? await readGangWarState(page);
  return { closed: closeRes?.ok === true, gangPanelVisible: st.gangPanelVisible === true, panels: st.panels ?? [], hud: st.hud, locId: st.locId, conflictUi: st.conflictUi, wars: st.wars };
}

export default {
  soloGmRun,
  readGangWarState,
  readFreightIntroProbe,
  waitFreightIntroClear,
  setupSoloGang,
  openGangConflictsTab,
  attemptWarEntry,
  closePanelsAndReadHud,
};
