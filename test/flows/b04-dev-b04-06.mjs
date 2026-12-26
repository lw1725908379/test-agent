/**
 * b04-dev-b04-06（ROW-221）专属，并供 ROW-222/223 复用的警民拘捕共享能力 flow。
 *
 * 产品依据（D:/codes/redname @ e33eb722bb，只读；redname-server @ ad3966a 只读）：
 * - 喊话/投降：core/data/controls.ts:72（surrender=KeyQ）；core/systems/police/index.ts:826-895 surrenderOrShout/shout
 *   （警员 shift.shoutUntil + fx police_shout + 最近可见嫌犯 answerShout；罪犯切换 surrended，受 SURRENDER_GUARD_M=6 限制）；
 *   core/systems/ai/index.ts:98-116 answerShout（!armed 或 hp≤40% 或站立警察数≥2/老手3 → surrender）；net/host.ts:344 白名单放行。
 * - HUD/标记：ui/policeOrderHud.ts:31-62,110-320；ui-components/web/hud/police-order-hud/index.ts
 *   （.hud-police-order > .rn-pc-police-order-hud[data-role=officer|criminal].is-active/is-surrendered/is-guarded/is-cooling
 *    + .rn-pc-police-order-hud-prompt/.rn-pc-police-order-hud-key；喊话标记 .rn-pc-police-order-hud-markers >
 *    .rn-pc-police-order-hud-mark[data-speaker] > .rn-pc-police-order-hud-bubble）。
 * - AI 上铐/送监：police/index.ts:1805-1830 baseDecision（visible criminal→suspect；surrendered→arrest）、:2162-2182 arrestStep
 *   （≤cuffReachM=4m 调 startCuffing）、:1960-1995 escortStep（held=player 时 AI_JAIL_DELAY=20s 后 startJail）；
 *   human.ts:144-213 cuffBlock/startCuffing（CUFF_SEC=2.5）/completeCuff（cuffed/surrendered、player→openArrest）；
 *   human.ts:309-362 answerBribe；police/index.ts:898-930 takeBotBribe；human.ts:424-446 startJail（JAIL_SEC=7s, label 正在收监）；
 *   human.ts:544-565 finishArrest（confiscate→queueMotelRespawn cause=arrest respawnIn=8s）。
 * - 面板/DOM：ui/panels/police.ts:86-100 registerPanel arrest/bribeOffer；ui/panels/policeCustody.ts:54-160,240-430；
 *   ui-components/web/police/arrest-dialog（section.rn-pc-arrest[data-rn-component="arrest-dialog"]、button[data-role=surrender|bribe]、
 *   .rn-pc-amount-input[data-amount-input=1]）；bribe-offer-dialog（.rn-pc-bribe-offer[data-rn-component="bribe-offer-dialog"]、
 *   .rn-pc-bribe-offer-stat[data-stat=amount|dist|ttl|auto] .rn-pc-bribe-offer-stat-v、button[data-role=accept|reject]）；
 *   ui/hudDowned.ts + ui-components/web/hud/downed-screen（.rn-pc-downed-screen[data-rn-component="downed-screen"]、
 *   .rn-pc-downed-title/.rn-pc-downed-desc/.rn-pc-downed-clock、button.rn-pc-downed-action[data-action-id]）。
 * - GM 联机：net/host.ts:344-350 白名单；game/server/gamesvr/room.ts:6271-6280,6401-6430,6602-6640（identity/spawn_enemy/ai_control）；
 *   core/systems/police/index.ts:2249 gmSpawnCop；tools.ts:580-605 gmSwitchIdentity（police→gmSwitchToPolice→joinPolice）。
 *
 * 约束：GM 仅 setup/清理（身份切换/刷警/清敌/冻结/物品标记），不直接改 cuffed/surrendered/赏金；等待全部产品状态驱动；
 * 交互靠近走 resolveStand（落点强校验），不写死坐标。
 */
import { pollUntil } from "./poll.mjs";
import { act } from "./guard.mjs";
import { readInteractable, resolveStand } from "./stand.mjs";
import { readLootMenu } from "./loot-interact.mjs";
import { actMenu } from "./ui-bridge.mjs";
import { gmIdentity, gmSpawnBots, gmClearBots } from "./gm.mjs";
import { gmAiControl } from "./gm-extra.mjs";
import { closePanel } from "./b04-dev-b04-01.mjs";
import { readRealmMapState, restoreRealmToScene } from "./realm-map.mjs";

/** 读警民拘捕完整状态：玩家/角色/动作/装备/背包/现金存款/拘留/警班/HUD/标记/arrest/bribeOffer/downed 屏。 */
export async function readCustodyState(page) {
  try {
    return await page.evaluate(() => {
      const root = window.__game;
      const g = root?.link?.g ?? root;
      if (!root || !g) return { ok: false, reason: "game-not-ready" };
      const txt = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
      const visEl = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 2 && r.height > 2 && cs.display !== "none" && cs.visibility !== "hidden" && el.hidden !== true;
      };
      const loc = g.loc ?? null;
      const ch = loc?.player ?? null;
      const p = g.p ?? null;
      if (!loc || !ch || !p) return { ok: false, reason: "scene-not-ready" };
      const num = (v) => Number.isFinite(Number(v)) ? Number(v) : 0;
      const rd1 = (v) => Math.round(num(v) * 10) / 10;
      const stackOf = (s) => s && typeof s === "object" && s.id ? { id: s.id, n: num(s.n) || 1, ammo: Number.isFinite(Number(s.ammo)) ? Number(s.ammo) : null } : null;
      const equipOf = (e) => {
        const o = e && typeof e === "object" ? e : {};
        return { primary: stackOf(o.primary), secondary: stackOf(o.secondary), armor: stackOf(o.armor), bag: stackOf(o.bag), belt: stackOf(o.belt), mask: stackOf(o.mask) };
      };
      const actionOf = (c) => c?.action ? {
        kind: c.action.kind ?? null, label: c.action.label ?? null, method: c.action.method ?? null,
        targetId: c.action.targetId ?? null, t: num(c.action.t), dur: num(c.action.dur),
      } : null;
      const downedOf = (c) => Boolean(c && (c.action?.kind === "downed" || c.action?.kind === "bleed"));
      const slots = (p.inv?.slots ?? []).map((s) => s && s.id ? { id: s.id, n: num(s.n) } : null);
      const counts = {};
      for (const s of (p.inv?.slots ?? [])) if (s && s.id) counts[s.id] = (counts[s.id] ?? 0) + num(s.n);
      const panels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(visEl).map((e) => e.dataset?.panel ?? "");
      const visibleOne = (sel) => [...document.querySelectorAll(sel)].find(visEl) ?? null;

      // arrest 面板
      const arrestPanel = visibleOne('#ui .panel[data-panel="arrest"]');
      const arrestRoot = arrestPanel?.querySelector('[data-rn-component="arrest-dialog"]') ?? null;
      const arrestBtn = (role) => {
        const b = arrestPanel?.querySelector(`[data-role="${role}"]`);
        return b ? { present: true, visible: visEl(b), disabled: b.disabled === true || b.getAttribute("aria-disabled") === "true", text: txt(b) } : { present: false, visible: false, disabled: null, text: "" };
      };
      const arrestLedger = {};
      if (arrestPanel) for (const row of arrestPanel.querySelectorAll(".rn-pc-arrest-ledger-row[data-row]")) arrestLedger[String(row.dataset.row || "")] = txt(row);
      const amountEl = arrestPanel?.querySelector('.rn-pc-amount-input[data-amount-input="1"], input.rn-pc-amount-input');
      const arrestReasons = arrestPanel ? [...arrestPanel.querySelectorAll(".rn-pc-arrest-card-reason")].filter(visEl).map(txt).filter(Boolean) : [];
      const arrest = {
        panelVisible: Boolean(arrestPanel), viewVisible: visEl(arrestRoot),
        title: arrestPanel ? txt(arrestPanel.querySelector(".rn-pc-arrest-title")) : "",
        copy: arrestPanel ? txt(arrestPanel.querySelector(".rn-pc-arrest-copy")) : "",
        countdown: arrestPanel ? txt(arrestPanel.querySelector('.rn-pc-arrest-stat[data-stat="countdown"] .rn-pc-arrest-stat-v')) : "",
        surrender: arrestBtn("surrender"),
        bribe: arrestBtn("bribe"),
        amountInput: amountEl ? { present: true, visible: visEl(amountEl), value: String(amountEl.value ?? ""), readOnly: amountEl.readOnly === true } : { present: false, visible: false, value: "", readOnly: null },
        ledgerRows: arrestLedger,
        reasonTexts: arrestReasons,
        panelText: arrestPanel ? txt(arrestPanel).slice(0, 420) : "",
      };

      // bribeOffer 面板（警员一方）
      const offerPanel = visibleOne('#ui .panel[data-panel="bribeOffer"]');
      const offerRoot = offerPanel?.querySelector('[data-rn-component="bribe-offer-dialog"]') ?? null;
      const statVal = (id) => {
        const el = offerPanel?.querySelector(`.rn-pc-bribe-offer-stat[data-stat="${id}"] .rn-pc-bribe-offer-stat-v`);
        return el ? txt(el) : "";
      };
      const offerBtn = (role) => {
        const b = offerPanel?.querySelector(`[data-role="${role}"]`);
        return b ? { present: true, visible: visEl(b), disabled: b.disabled === true || b.getAttribute("aria-disabled") === "true", text: txt(b) } : { present: false, visible: false, disabled: null, text: "" };
      };
      const bribeOffer = {
        panelVisible: Boolean(offerPanel), viewVisible: visEl(offerRoot),
        title: offerPanel ? txt(offerPanel.querySelector(".rn-pc-bribe-offer-title, .rn-pc-notice-title")) : "",
        copy: offerPanel ? txt(offerPanel.querySelector(".rn-pc-bribe-offer-copy")) : "",
        amountText: statVal("amount"), distText: statVal("dist"), ttlText: statVal("ttl"), autoText: statVal("auto"),
        accept: offerBtn("accept"), reject: offerBtn("reject"),
        tabs: offerPanel ? [...offerPanel.querySelectorAll(".rn-pc-bribe-offer-tab")].map((e) => ({ text: txt(e), selected: e.classList.contains("is-selected") || e.getAttribute("aria-selected") === "true" })) : [],
        panelText: offerPanel ? txt(offerPanel).slice(0, 420) : "",
      };

      // fail / 结算屏（downed-screen）
      const downedEl = visibleOne('.rn-pc-downed-screen[data-rn-component="downed-screen"]');
      const downed = {
        visible: Boolean(downedEl),
        title: downedEl ? txt(downedEl.querySelector(".rn-pc-downed-title")) : "",
        desc: downedEl ? txt(downedEl.querySelector(".rn-pc-downed-desc")) : "",
        killer: downedEl ? txt(downedEl.querySelector(".rn-pc-downed-killer")) : "",
        footerClock: downedEl ? txt(downedEl.querySelector(".rn-pc-downed-clock")) : "",
        actions: downedEl ? [...downedEl.querySelectorAll(".rn-pc-downed-action")].map((b) => ({
          id: String(b.dataset?.actionId ?? ""),
          label: txt(b.querySelector(".rn-pc-downed-action-label") || b),
          sub: txt(b.querySelector(".rn-pc-downed-action-sub")),
          disabled: b.disabled === true,
        })) : [],
      };

      // HUD 底栏警方勒令/投降提示 + 世界喊话标记
      const orderRoot = visibleOne('.rn-pc-police-order-hud[data-rn-component="police-order-hud"]');
      const orderShell = document.querySelector(".hud-police-order");
      const policeOrder = {
        shellPresent: Boolean(orderShell),
        shellHidden: orderShell ? (orderShell.hidden === true || !visEl(orderShell)) : null,
        visible: Boolean(orderRoot),
        role: orderRoot?.dataset?.role ?? null,
        active: Boolean(orderRoot?.classList?.contains("is-active")),
        surrendered: Boolean(orderRoot?.classList?.contains("is-surrendered")),
        guarded: Boolean(orderRoot?.classList?.contains("is-guarded")),
        cooling: Boolean(orderRoot?.classList?.contains("is-cooling")),
        promptText: orderRoot ? txt(orderRoot.querySelector(".rn-pc-police-order-hud-prompt")) : "",
        key: orderRoot ? txt(orderRoot.querySelector(".rn-pc-police-order-hud-key")) : "",
        cdText: orderRoot ? txt(orderRoot.querySelector(".rn-pc-police-order-hud-cd-time")) : "",
      };
      const markersRoot = visibleOne('.rn-pc-police-order-hud-markers[data-rn-component="police-order-hud"]');
      const shoutMarkers = markersRoot ? [...markersRoot.querySelectorAll(".rn-pc-police-order-hud-mark[data-speaker]")].map((m) => ({
        speaker: String(m.dataset.speaker ?? ""), visible: visEl(m),
        attention: m.classList.contains("is-attention"),
        bubble: txt(m.querySelector(".rn-pc-police-order-hud-bubble")),
      })) : [];

      // 场内角色
      const chars = (Array.isArray(loc.chars) ? loc.chars : []).map((c) => ({
        id: num(c.id), kind: c.kind ?? null, faction: c.faction ?? null, alive: c.alive !== false,
        cuffed: c.cuffed === true, surrendered: c.surrendered === true, downed: downedOf(c),
        botId: c.botId ?? null, name: c.name ?? "", x: rd1(c.x), y: rd1(c.y), z: rd1(c.z),
        dist: rd1(Math.hypot(num(c.x) - num(ch.x), num(c.z) - num(ch.z))),
        hp: Number.isFinite(Number(c.hp)) ? Number(c.hp) : null, maxHp: Number.isFinite(Number(c.maxHp)) ? Number(c.maxHp) : null,
        masked: c.masked === true, wanted: num(c.wanted), action: actionOf(c),
      }));
      const policeChars = chars.filter((c) => c.faction === "police" && c.alive);
      const nearestPoliceDist = policeChars.length ? Math.min(...policeChars.map((c) => c.dist)) : null;

      const ps = g.s?.sys?.police ?? null;
      const sh = ps?.shift ?? null;
      const det = p.detention ?? null;
      const loadingEl = visibleOne('[data-rn-component="loading-screen"]');
      const toastRoot = document.querySelector(".hud-toasts");
      const toastList = [...(toastRoot?.children ?? [])].map(txt).filter(Boolean);
      const subRoot = document.querySelector('[data-rn-component="subtitles-bar"]');
      const subList = subRoot ? [...subRoot.querySelectorAll(".rn-pc-subtitles-bar-line")].filter(visEl).map(txt).filter(Boolean) : [];

      return {
        ok: true,
        locId: loc.def?.id ?? null, locKind: loc.def?.kind ?? null, locName: loc.def?.name ?? null,
        remote: Boolean(g.remote), time: num(loc.authorityTime ?? loc.time),
        loadingVisible: Boolean(loadingEl),
        identity: p.identity ?? null,
        godMode: p.godMode === true || ch.godMode === true,
        cash: num(p.cash), deposit: num(p.deposit), bankOpen: p.bankOpen === true,
        invSlots: slots, invCounts: counts, equip: equipOf(p.equip),
        detention: det ? { points: num(det.points), decayIn: num(det.decayIn), releaseIn: num(det.releaseIn), recent: Array.isArray(det.recent) ? det.recent.slice(0, 3).map((r) => ({ reason: r?.reason ?? null, points: num(r?.points) })) : [] } : { points: 0, decayIn: 0, releaseIn: 0, recent: [] },
        player: {
          id: num(ch.id), name: ch.name ?? "", x: rd1(ch.x), y: rd1(ch.y), z: rd1(ch.z), yaw: Number(ch.yaw ?? 0),
          alive: ch.alive !== false, cuffed: ch.cuffed === true, surrendered: ch.surrendered === true,
          faction: ch.faction ?? null, masked: ch.masked === true, wanted: num(ch.wanted),
          hp: Number.isFinite(Number(ch.hp)) ? Number(ch.hp) : null, maxHp: Number.isFinite(Number(ch.maxHp)) ? Number(ch.maxHp) : null,
          downed: downedOf(ch), active: Number.isFinite(Number(ch.active)) ? Number(ch.active) : null,
          vehicleId: ch.vehicle?.id ?? null, action: actionOf(ch),
        },
        police: {
          shift: sh ? {
            preset: sh.preset ?? null, stage: Number.isFinite(Number(sh.stage)) ? Number(sh.stage) : null,
            earnings: num(sh.earnings), arrests: num(sh.arrests), kills: num(sh.kills), warnings: num(sh.warnings),
            shoutUntil: num(sh.shoutUntil), car: sh.car ?? null,
          } : null,
          badges: { 1: num(ps?.badges?.[1]), 2: num(ps?.badges?.[2]), 3: num(ps?.badges?.[3]) },
        },
        panels,
        arrest,
        bribeOffer,
        downed,
        policeOrder,
        shoutMarkers,
        chars,
        nearestPoliceDist,
        toasts: [...new Set([...subList, ...toastList])].slice(-10),
      };
    });
  } catch (err) {
    return { ok: false, reason: `eval-error:${String(err?.message ?? err).slice(0, 120)}` };
  }
}

/** 轮询拘捕状态直到谓词满足。 */
export async function waitCustody(page, predicate, { timeoutMs = 12_000, pollMs = 150, label = "b04-custody", onSample = null } = {}) {
  const res = await pollUntil(() => readCustodyState(page), (s) => Boolean(s?.ok && predicate(s)), { timeoutMs, pollMs, label, onSample });
  const state = res.value ?? res.last ?? null;
  return { ok: res.ok, state, ms: res.ms ?? null, samples: res.samples ?? 0, reason: res.ok ? null : res.reason ?? "timeout" };
}

/** GM 切身份并等落地（police 额外等 shift.preset=patrol）。 */
export async function setIdentityAndWait(page, to, { timeoutMs = 10_000 } = {}) {
  const before = await readCustodyState(page);
  if (before.ok && before.identity === to && (to !== "police" || before.police?.shift)) {
    return { ok: true, gm: null, already: true, state: before };
  }
  const gm = await gmIdentity(page, to).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  const wait = await waitCustody(page, (s) => s.identity === to && (to !== "police" || Boolean(s.police?.shift?.preset)), { timeoutMs, pollMs: 200, label: `b04-identity-${to}` });
  return { ok: wait.ok, gm: { ok: gm?.ok === true, error: gm?.error ?? null, data: gm?.data ?? null }, state: wait.state, reason: wait.ok ? null : `identity-not-${to}:${wait.state?.identity ?? "无"}${to === "police" ? `/shift=${Boolean(wait.state?.police?.shift)}` : ""}` };
}

/**
 * GM 刷 AI 并追踪新生成的角色 id（按前后 chars 差集），可选冻结（gmAiControl freeze）。
 * role: police / camper / criminal 等 GM_BOT_ROLES。返回 { ok, spawned:[{id,faction,...,frozen}], gm, freeze }。
 */
export async function spawnTrackedBots(page, role, count = 1, { freeze = false, timeoutMs = 8_000 } = {}) {
  const before = await readCustodyState(page);
  if (!before.ok) return { ok: false, reason: before.reason, spawned: [] };
  const oldIds = new Set(before.chars.map((c) => c.id));
  const gm = await gmSpawnBots(page, role, count).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  const wantFaction = role === "police" ? "police" : "criminal";
  const wait = await waitCustody(page, (s) => (s.chars ?? []).filter((c) => !oldIds.has(c.id) && c.faction === wantFaction).length >= count, { timeoutMs, pollMs: 200, label: `b04-spawn-${role}` });
  const st = wait.state ?? (await readCustodyState(page));
  let fresh = (st.chars ?? []).filter((c) => !oldIds.has(c.id) && c.faction === wantFaction);
  fresh.sort((a, b) => a.dist - b.dist);
  fresh = fresh.slice(0, count);
  const spawned = fresh.map((c) => ({ ...c, frozen: false }));
  const freezeRes = [];
  if (freeze) {
    for (const c of fresh) {
      const r = await gmAiControl(page, { action: "freeze", id: c.id, on: true }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      freezeRes.push({ id: c.id, ok: r?.ok === true, error: r?.error ?? null });
      const hit = spawned.find((s) => s.id === c.id);
      if (hit) hit.frozen = r?.ok === true;
    }
  }
  return {
    ok: fresh.length > 0, gm: { ok: gm?.ok === true, error: gm?.error ?? null, data: gm?.data ?? null },
    spawned, freeze: freezeRes, state: st,
    reason: fresh.length > 0 ? null : `spawn-no-new-${role}(gm=${gm?.ok === true ? "ok" : gm?.error ?? "unknown"})`,
  };
}

/**
 * 真实按 Q（keymap surrender=KeyQ；先尝试真实键盘，状态未变则回退产品命令 police.surrenderOrShout 并记录 via）。
 * 判定变化：玩家 surrendered 变化 或 警员 shift.shoutUntil>time 或 HUD is-active。
 */
export async function pressSurrenderKey(page, { reason = "b04-surrender", testInfo = null, timeoutMs = 1_800 } = {}) {
  const before = await readCustodyState(page);
  if (!before.ok) return { ok: false, via: null, reason: before.reason, before };
  const beforeSurr = before.player.surrendered;
  const beforeShout = Number(before.police?.shift?.shoutUntil ?? 0);
  const changed = (s) => Boolean(s?.ok && (
    s.player?.surrendered !== beforeSurr
    || (s.police?.shift && Number(s.police.shift.shoutUntil) > beforeShout)
    || s.policeOrder?.active === true && s.policeOrder?.role === (s.identity === "police" ? "officer" : "criminal")
  ));
  await page.bringToFront().catch(() => undefined);
  const press = await act(page, async () => { await page.keyboard.press("q"); }, { aliveProbe: false, allowPromptMenu: true, testInfo, reason }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  let hit = await pollUntil(() => readCustodyState(page), (s) => changed(s), { timeoutMs, pollMs: 120, label: `${reason}-key`, log: false });
  if (hit.ok) return { ok: true, via: "key", press, state: hit.value, reason: null };
  // 回退：产品命令（与 registerKey 相同路径 g.act("police.surrenderOrShout")）
  const ret = await page.evaluate(() => {
    const g = window.__game;
    if (!g || typeof g.act !== "function") return { ok: false, reason: "no-game-act" };
    try {
      const r = g.act("police.surrenderOrShout", { voiceSex: g.profile?.sex });
      return { ok: r == null, ret: r == null ? null : String(r).slice(0, 120), reason: null };
    } catch (e) { return { ok: false, ret: null, reason: String(e?.message ?? e).slice(0, 120) }; }
  }).catch((e) => ({ ok: false, ret: null, reason: String(e?.message ?? e).slice(0, 120) }));
  hit = await pollUntil(() => readCustodyState(page), (s) => changed(s), { timeoutMs: timeoutMs + 1_200, pollMs: 150, label: `${reason}-cmd`, log: false });
  const state = hit.value ?? hit.last ?? (await readCustodyState(page));
  return {
    ok: Boolean(hit.ok), via: hit.ok ? "command" : null, press, ret, state,
    reason: hit.ok ? null : `surrender-no-effect(ret=${ret?.ret ?? ret?.reason ?? "无"})`,
  };
}

/**
 * 观察「举手/被喊话 → AI 警接近 → 上铐动作 → cuffed + arrest 面板」全时序（每 150ms 采样）。
 * 返回 samples 摘要、minDist、policeCuffSeen、cuffedAt、arrestPanelSeen。
 */
export async function watchCuffSequence(page, { timeoutMs = 25_000, pollMs = 150, minSurrenderFirst = false } = {}) {
  const started = Date.now();
  const samples = [];
  let minDist = null;
  let policeCuffSeen = false;
  let cuffedAt = null;
  let arrestPanelSeen = false;
  let surrenderedSeen = false;
  let last = null;
  while (Date.now() - started < timeoutMs) {
    const s = await readCustodyState(page);
    last = s;
    if (!s?.ok) { await page.waitForTimeout(pollMs); continue; }
    const pid = s.player.id;
    const cuffAction = (s.chars ?? []).find((c) => c.faction === "police" && c.action?.method === "cuff" && c.action?.targetId === pid) ?? null;
    const jailAction = (s.chars ?? []).find((c) => c.faction === "police" && c.action?.method === "jail" && c.action?.targetId === pid) ?? null;
    if (s.player.surrendered) surrenderedSeen = true;
    if (cuffAction) policeCuffSeen = true;
    if (s.player.cuffed) cuffedAt ??= Date.now() - started;
    if (s.arrest.panelVisible) arrestPanelSeen = true;
    const dist = s.nearestPoliceDist;
    if (dist !== null && dist !== undefined && (minDist === null || dist < minDist)) minDist = dist;
    samples.push({
      at: Date.now() - started, dist, surrendered: s.player.surrendered, guarded: s.policeOrder?.guarded === true,
      cuffAction: cuffAction ? { id: cuffAction.id, action: cuffAction.action } : null,
      jailAction: jailAction ? { id: jailAction.id, action: jailAction.action } : null,
      playerAction: s.player.action, cuffed: s.player.cuffed, arrestPanel: s.arrest.panelVisible,
    });
    if (minSurrenderFirst && !surrenderedSeen && Date.now() - started > 4_000) break;
    if (s.player.cuffed && s.arrest.panelVisible) break;
    await page.waitForTimeout(pollMs);
  }
  if (samples.length > 40) samples.splice(1, samples.length - 40);
  return {
    ok: Boolean(last?.player?.cuffed && last?.arrest?.panelVisible),
    cuffed: last?.player?.cuffed === true, surrenderedSeen, policeCuffSeen, cuffedAt,
    arrestPanelSeen, minDist, samples, last,
  };
}

/** 扫描 live inter（按 kind 或 id），resolveStand 站位并等菜单模型 ready 含期望选项。 */
export async function standAtInter(page, { kind = null, id = null, optionTexts = [], optionIds = [], dists = [1.6, 2.0, 2.6], timeoutMs = 6_000 } = {}) {
  const list = await page.evaluate(({ k, wantId }) => {
    const root = window.__game;
    const g = root?.link?.g ?? root;
    const loc = g?.loc ?? null;
    const arr = Array.isArray(loc?.inter) ? loc.inter : [];
    const seen = new Set();
    const out = [];
    for (const it of arr) {
      if (!it || !it.id || it.enabled === false || it.hidden === true) continue;
      if (k && it.kind !== k) continue;
      if (wantId && it.id !== wantId) continue;
      if (seen.has(it.id)) continue;
      seen.add(it.id);
      out.push({ id: String(it.id), kind: String(it.kind ?? ""), label: String(it.label ?? ""), x: Number(it.x), z: Number(it.z), y: Number(it.y ?? it.yOffset ?? 0), radius: Number(it.radius ?? 2.8) });
    }
    return out;
  }, { k: kind, wantId: id }).catch(() => []);
  if (!list.length) return { ok: false, reason: `no-live-inter:${id ?? kind ?? "any"}`, tried: [] };
  const tried = [];
  const match = (menu) => {
    const opts = (menu?.options ?? []).filter((o) => !String(o.blocked ?? "").trim());
    if (!opts.length) return false;
    const byText = optionTexts.length === 0 || opts.some((o) => optionTexts.some((t) => String(o.text ?? "").includes(t)));
    const byId = optionIds.length === 0 || opts.some((o) => optionIds.includes(String(o.id ?? "")));
    return byText && byId;
  };
  for (const raw of list) {
    const target = (await readInteractable(page, raw.id)) ?? raw;
    const stand = await resolveStand(page, target, {
      dists, strict: false,
      isFacingOk: async () => {
        const m = await readLootMenu(page, raw.id).catch(() => null);
        return Boolean(m?.modelReady && match(m));
      },
    }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    if (stand.ok) {
      const wait = await pollUntil(() => readLootMenu(page, raw.id), (m) => Boolean(m?.modelReady && match(m)), { timeoutMs, pollMs: 150, label: `b04-inter-${raw.kind}` });
      if (wait.ok) return { ok: true, target: raw, stand, menu: wait.value ?? wait.last, tried };
      tried.push({ id: raw.id, stand: true, reason: wait.reason ?? "menu-not-ready" });
    } else {
      tried.push({ id: raw.id, stand: false, reason: stand.reason ?? "stand-failed" });
    }
  }
  return { ok: false, reason: `inter-not-ready:${id ?? kind ?? "any"}`, tried };
}

/** 读世界交互菜单并选择匹配选项（产品 actMenu → ctl.interact）。 */
export async function selectInterOption(page, interId, { optionId = null, textIncludes = null, timeoutMs = 6_000 } = {}) {
  const wait = await pollUntil(() => readLootMenu(page, interId), (m) => {
    if (!m?.modelReady) return false;
    const opts = (m.options ?? []).filter((o) => !String(o.blocked ?? "").trim());
    if (!opts.length) return false;
    if (optionId !== null) return opts.some((o) => String(o.id) === String(optionId));
    if (textIncludes !== null) return opts.some((o) => String(o.text ?? "").includes(textIncludes));
    return true;
  }, { timeoutMs, pollMs: 150, label: `b04-select-${interId}` });
  const menu = wait.value ?? wait.last ?? (await readLootMenu(page, interId));
  if (!wait.ok) return { ok: false, reason: `menu-option-not-ready:${textIncludes ?? optionId ?? ""}`, menu };
  const opts = (menu.options ?? []).filter((o) => !String(o.blocked ?? "").trim());
  const opt = optionId !== null
    ? opts.find((o) => String(o.id) === String(optionId))
    : textIncludes !== null ? opts.find((o) => String(o.text ?? "").includes(textIncludes)) : opts[0];
  if (!opt) return { ok: false, reason: "option-not-found", menu };
  const actRes = await actMenu(page, `inter:${interId}`, String(opt.id), { timeoutMs: 6_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  return { ok: actRes?.ok === true, act: actRes, option: opt, menu, reason: actRes?.ok === true ? null : `act-failed:${actRes?.ack ?? actRes?.reason ?? "unknown"}` };
}

/** 真实点击某面板内按钮（role 或 selector）。 */
export async function clickUi(page, selector, { timeoutMs = 4_000 } = {}) {
  try {
    const loc = page.locator(selector).first();
    await loc.waitFor({ state: "visible", timeout: timeoutMs });
    const disabled = await loc.isDisabled().catch(() => false);
    if (disabled) return { ok: false, reason: `disabled:${selector}` };
    await loc.click({ timeout: timeoutMs });
    return { ok: true, via: "locator-click", selector };
  } catch (err) {
    return { ok: false, reason: String(err?.message ?? err).slice(0, 160), selector };
  }
}

/** 点击 fail/结算屏动作按钮（按 data-action-id）。 */
export async function clickDownedAction(page, actionId, { timeoutMs = 4_000 } = {}) {
  return clickUi(page, `.rn-pc-downed-screen[data-rn-component="downed-screen"] .rn-pc-downed-action[data-action-id="${actionId}"]`, { timeoutMs });
}

/** 玩家（红名被铐）在逮捕令面板点「投降」：自动等待迈阿密 3s 确认缓冲（失败 toast 重试），直到 downed 屏出现。 */
export async function acceptArrestByPanel(page, { timeoutMs = 12_000 } = {}) {
  const started = Date.now();
  const attempts = [];
  while (Date.now() - started < timeoutMs) {
    const s = await readCustodyState(page);
    if (!s?.ok) { await page.waitForTimeout(250); continue; }
    if (s.downed.visible) return { ok: true, attempts, state: s };
    if (!s.player.cuffed) return { ok: false, reason: "not-cuffed", attempts, state: s };
    if (s.arrest.panelVisible && s.arrest.surrender.present) {
      const beforeToasts = s.toasts ?? [];
      const click = await clickUi(page, '#ui .panel[data-panel="arrest"] [data-role="surrender"]', { timeoutMs: 2_500 });
      await page.waitForTimeout(650).catch(() => undefined);
      const after = await readCustodyState(page);
      const fresh = (after?.toasts ?? []).filter((t) => !beforeToasts.includes(t));
      attempts.push({ clickOk: click.ok === true, reason: click.reason ?? null, fresh, cuffed: after?.player?.cuffed === true, downed: after?.downed?.visible === true });
      if (after?.downed?.visible) return { ok: true, attempts, state: after };
      if (fresh.some((t) => /请等待|无法|现在/.test(t))) continue;
    }
    await page.waitForTimeout(450).catch(() => undefined);
  }
  const s = await readCustodyState(page);
  return { ok: Boolean(s?.downed?.visible), attempts, state: s, reason: "accept-arrest-timeout" };
}

/** 等玩家到达旅馆（motel/tavern）且 loading 完成、存活、非被铐/投降；记录 loading 是否出现。 */
export async function waitArriveMotel(page, { timeoutMs = 50_000, pollMs = 120 } = {}) {
  let loadingSeen = false;
  let transitions = 0;
  let lastLoc = null;
  const arrived = (s) => Boolean(s.locId === "motel" && s.player?.alive && !s.player?.cuffed && !s.player?.surrendered && !s.loadingVisible && s.locKind !== "city");
  const sample = (s) => {
    if (s?.loadingVisible) loadingSeen = true;
    if (s?.locId && s.locId !== lastLoc) { transitions += 1; lastLoc = s.locId; }
  };
  let wait = await waitCustody(page, arrived, {
    timeoutMs: Math.min(timeoutMs, 20_000), pollMs, label: "b04-arrive-motel",
    onSample: (s) => {
      sample(s);
    },
  });
  // 联机 city→motel 放行（bribeDeparture）落全局地图：产品 realmScene.ts:1295-1310 仅 city→tavern 直跳，
  // 其余走 lobbyURL()；由产品地图「进入」同链路 travel.go{id:"motel"} 到达检查点（map.ts:1859-1886）。
  let mapHandoff = null;
  if (!wait.ok) {
    const map = await readRealmMapState(page).catch(() => null);
    if (map?.rootVis && (map.panelMap || (map.pins ?? []).length)) {
      const go = await restoreRealmToScene(page, { destId: "motel" }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      mapHandoff = { ok: go.ok === true, reason: go.reason ?? null, already: go.already === true, locId: go.locId ?? null };
      if (go.ok) {
        wait = await waitCustody(page, arrived, { timeoutMs: Math.max(10_000, timeoutMs - 20_000), pollMs, label: "b04-arrive-motel-map", onSample: sample });
      }
    }
  }
  const state = wait.state ?? (await readCustodyState(page));
  return {
    ok: Boolean(wait.ok && state?.locId === "motel" && state?.player?.alive && !state?.player?.cuffed && !state?.player?.surrendered && !state?.loadingVisible),
    state, loadingSeen, transitions, ms: wait.ms, mapHandoff,
    reason: wait.ok ? null : `arrive-motel-failed(loc=${state?.locId ?? "无"} kind=${state?.locKind ?? "无"} alive=${state?.player?.alive} cuffed=${state?.player?.cuffed} loading=${state?.loadingVisible} mapHandoff=${mapHandoff?.reason ?? (mapHandoff ? "ok" : "not-needed")})`,
  };
}

/** 等待 downed 屏出现并读取（cause 识别：title/desc/actions）。 */
export async function waitDownedScreen(page, predicate = null, { timeoutMs = 12_000, pollMs = 150 } = {}) {
  const res = await pollUntil(() => readCustodyState(page), (s) => Boolean(s?.ok && s.downed?.visible && (!predicate || predicate(s))), { timeoutMs, pollMs, label: "b04-downed-screen" });
  const state = res.value ?? res.last ?? (await readCustodyState(page));
  return { ok: Boolean(res.ok && state?.downed?.visible), state, downed: state?.downed ?? null, reason: res.ok ? null : "downed-screen-not-visible" };
}

/**
 * 清理拘捕/失败屏/被铐/身份残留（finally 必跑，不抛异常）：
 * 关面板 → 处理 downed/回执按钮 → gmClearBots → 被铐则产品确认投降/重生 → GM 清身份 → 回读身份/位置/状态。
 */
export async function cleanupCustody(page, { testInfo = null, reason = "b04-custody-cleanup" } = {}) {
  const out = { panels: [], downedClicks: [], bots: null, accept: null, gm: null, identity: null, notes: [] };
  try {
    const beforePanels = await readCustodyState(page).catch(() => null);
    const cuffedAtCleanup = beforePanels?.ok === true && beforePanels.player.cuffed === true;
    for (const id of ["arrest", "bribeOffer", "loot", "inventory", "policeEquip", "policeDuty", "policedesk", "dialogue"]) {
      // 被铐者要靠 arrest 面板的「投降」结束 cuffed；先关面板会让后续 acceptArrestByPanel 不可达，残留到下一条 run。
      if (cuffedAtCleanup && id === "arrest") continue;
      try { await closePanel(page, id, { testInfo }); out.panels.push({ id, closed: true }); } catch { out.panels.push({ id, closed: false }); }
    }
    let st = await readCustodyState(page);
    if (st?.ok && st.downed.visible) {
      const ids = st.downed.actions.map((a) => a.id);
      const pick = ["bribe-exit", "respawn-default", "dismiss-arrest-receipt"].find((x) => ids.includes(x));
      if (pick) {
        const click = await clickDownedAction(page, pick, { timeoutMs: 2_500 });
        out.downedClicks.push({ id: pick, ok: click.ok, reason: click.reason ?? null });
        await page.waitForTimeout(1_200).catch(() => undefined);
      }
    }
    out.bots = await gmClearBots(page).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    st = await readCustodyState(page);
    if (st?.ok && st.player.cuffed && st.player.alive) {
      if (st.arrest.panelVisible !== true) {
        // 产品 police/index.ts:846-849：被铐者再按 Q 重新打开逮捕令（输入门禁清遮挡可能已关掉面板）。
        await pressSurrenderKey(page, { testInfo, reason: `${reason}-reopen-arrest` }).catch(() => undefined);
        const reopen = await waitCustody(page, (s) => s.arrest.panelVisible === true, { timeoutMs: 4_000, pollMs: 200, label: `${reason}-arrest-reopen` });
        if (reopen.ok) st = reopen.state;
      }
      out.accept = await acceptArrestByPanel(page, { timeoutMs: 9_000 });
      const st2 = await readCustodyState(page);
      if (st2?.ok && st2.downed.visible) {
        const ids = st2.downed.actions.map((a) => a.id);
        const pick = ["respawn-default", "bribe-exit", "dismiss-arrest-receipt"].find((x) => ids.includes(x));
        if (pick) {
          const click = await clickDownedAction(page, pick, { timeoutMs: 2_500 });
          out.downedClicks.push({ id: pick, ok: click.ok, phase: "after-accept", reason: click.reason ?? null });
          await page.waitForTimeout(1_500).catch(() => undefined);
        }
      }
    }
    st = await readCustodyState(page);
    if (st?.ok && st.downed.visible) {
      const ids = st.downed.actions.map((a) => a.id);
      const pick = ["dismiss-arrest-receipt", "bribe-exit", "respawn-default"].find((x) => ids.includes(x));
      if (pick) {
        const click = await clickDownedAction(page, pick, { timeoutMs: 2_500 });
        out.downedClicks.push({ id: pick, ok: click.ok, phase: "final", reason: click.reason ?? null });
        await page.waitForTimeout(1_000).catch(() => undefined);
      }
    }
    st = await readCustodyState(page);
    if (st?.ok && (st.identity === "police" || st.identity === "criminal")) {
      const gm = await gmIdentity(page, "civilian").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      out.gm = { ok: gm?.ok === true, error: gm?.error ?? null };
      const wait = await waitCustody(page, (s) => s.identity === "civilian", { timeoutMs: 6_000, pollMs: 200, label: `${reason}-gm-civilian` });
      if (!wait.ok) out.notes.push(`identity-still-${wait.state?.identity ?? "unknown"}`);
    }
    st = await readCustodyState(page);
    out.identity = st?.ok ? {
      identity: st.identity, locId: st.locId, locKind: st.locKind,
      cuffed: st.player.cuffed, surrendered: st.player.surrendered, alive: st.player.alive,
      detention: st.detention, cash: st.cash, deposit: st.deposit,
    } : { error: st?.reason ?? "state-unavailable" };
  } catch (err) {
    out.notes.push(`cleanup-error:${String(err?.message ?? err).slice(0, 120)}`);
  }
  return out;
}
