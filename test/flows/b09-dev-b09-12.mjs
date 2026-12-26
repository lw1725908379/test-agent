/**
 * b09-dev-b09-12：ROW-437 聊天守卫站位 / HUD 数值观测 / 疾跑体力 / 自伤血量变化 专属能力。
 *
 * 产品源码（D:\codes\redname @ 47d35716ec，只读）：
 *   - HUD 布局与数值：`ui/hud.ts:120-170,459-483`（.hud-status 内 partyCardsSlot + selfVitals；体力 showSwimBar=swimming||stamina<100 → .hud-swim-stamina on）；
 *     `ui/hudStatus.ts:303-377 selfVitals.update`（health=displayCombatInt(hp)、armor、metaPills：squadN=max(0,members-1)）；
 *     `ui-components/web/hud/vitals/index.ts:170-345`（`.rn-pc-vitals.is-hud`、`.rn-pc-vitals-track[aria-valuenow/aria-valuemax][aria-label="生命值"]`、
 *     `.rn-pc-vitals-hp-cur`、`.rn-pc-vitals-value`、`.rn-pc-vitals-pill-text`）；
 *     `ui-components/web/hud/compass/index.ts:252-285`（`.rn-pc-compass[data-rn-component="compass"]`，HUD 用 canvas）；
 *     `ui-components/web/hud/quickbar/index.ts:196-320`（`.rn-pc-quickbar[data-rn-component="quickbar"]`、`button.rn-pc-quick-item.is-empty/.is-filled`、
 *     `aria-label`、`.rn-pc-quick-key`）；`ui-components/web/hud/stamina-ring/index.ts:26-60`（`.rn-pc-stamina-ring[data-rn-component="stamina-ring"]`）；
 *     `ui/hudCombat.ts:34,81-84 updateStamina`（ring visible = visible && stamina<100）；`ui/hudParty.ts:176-240 updatePartyCards`（队友卡片=成员排除自己）。
 *   - 体力：`core/world/movement.ts:518-544`（当前源码仅游泳消耗 STAMINA.waste；陆上疾跑不扣体力；恢复 delay/recovery）。
 *   - 站位：`flows/stand.mjs:57-105 resolveStand/readInReach`（`core/world/location.ts:3193-3235 interactionBlock`）；
 *     `flows/open-spot.mjs:24+ findOpenSpot`；`flows/start.mjs:379-405 tpToPoint`（落点强校验）。
 *   - 自伤/回血：`flows/gm.mjs:193-203 gmSelfDamage/gmHeal`（联机走 scene.sim.apply；走真实 damage/hurt，仅受击 setup）。
 * 约束：不写死坐标；站位/开阔点运行时查询；等待全部 pollUntil；不改产品内部状态（GM 仅 selfDamage/heal/teleport 校验后 TP）。
 */
import { pollUntil } from "./poll.mjs";
import { resolveStand, readInReach } from "./stand.mjs";
import { tpToPoint } from "./start.mjs";
import { findOpenSpot } from "./open-spot.mjs";
import { readActionState } from "./input.mjs";
import { gmSelfDamage } from "./gm.mjs";

/** 读 HUD/角色数值组合状态（只读）。 */
export function readChatHudState(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const pl = g?.loc?.player ?? null;
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const vis = (el) => {
      if (!el) return false;
      if (el.hidden === true) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const selfVitals = document.querySelector(".hud-status .rn-pc-vitals.is-hud") ?? document.querySelector(".rn-pc-vitals.is-hud");
    const track = selfVitals?.querySelector(".rn-pc-vitals-track") ?? null;
    const armorEl = selfVitals?.querySelector(".rn-pc-vitals-armor") ?? null;
    const pills = selfVitals ? [...selfVitals.querySelectorAll(".rn-pc-vitals-pill-text")].map(tx) : [];
    const mateNodes = [...document.querySelectorAll(".hud-party-cards .rn-pc-vitals, .rn-pc-vitals.is-mate")];
    const mateCards = mateNodes.map((el) => ({
      name: tx(el.querySelector(".rn-pc-vitals-name")),
      hpNow: el.querySelector(".rn-pc-vitals-track")?.getAttribute("aria-valuenow") ?? null,
      visible: vis(el),
    }));
    const compassEl = document.querySelector('.hud-tc [data-rn-component="compass"], [data-rn-component="compass"]');
    const compassCanvas = compassEl?.querySelector("canvas") ?? null;
    const quickbarEl = document.querySelector('.hud-br [data-rn-component="quickbar"], [data-rn-component="quickbar"]');
    const quickSlots = quickbarEl ? [...quickbarEl.querySelectorAll("button.rn-pc-quick-item")].map((b) => ({
      label: b.getAttribute("aria-label") || "",
      key: tx(b.querySelector(".rn-pc-quick-key")),
      empty: b.classList.contains("is-empty"),
      filled: b.classList.contains("is-filled"),
      selected: b.getAttribute("aria-pressed") === "true",
      weaponName: tx(b.querySelector(".rn-pc-quick-wpn-name")),
    })) : [];
    const staminaRing = document.querySelector('[data-rn-component="stamina-ring"]');
    const swimStamina = document.querySelector(".hud-swim-stamina");
    const partyCardsHost = document.querySelector(".hud-party-cards");
    const hudEl = document.querySelector(".hud");
    const canvasRect = compassCanvas ? compassCanvas.getBoundingClientRect() : null;
    return {
      ok: Boolean(g && pl),
      locId: g?.loc?.def?.id ?? null,
      identity: g?.p?.identity ?? null,
      raw: {
        hp: Number.isFinite(Number(pl?.hp)) ? Number(pl.hp) : null,
        maxHp: Number.isFinite(Number(pl?.maxHp)) ? Number(pl.maxHp) : null,
        armor: Number.isFinite(Number(pl?.armor)) ? Number(pl.armor) : null,
        stamina: Number.isFinite(Number(pl?.stamina)) ? Number(pl.stamina) : null,
        active: Number.isInteger(pl?.active) ? pl.active : -1,
        lastShotT: Number.isFinite(Number(pl?.lastShotT)) ? Number(pl.lastShotT) : null,
        alive: pl?.alive === true,
      },
      hudPresent: Boolean(hudEl && vis(hudEl)),
      vitals: selfVitals ? {
        present: true,
        visible: vis(selfVitals),
        name: tx(selfVitals.querySelector(".rn-pc-vitals-name")),
        value: tx(selfVitals.querySelector(".rn-pc-vitals-value")),
        hpCur: tx(selfVitals.querySelector(".rn-pc-vitals-hp-cur")),
        hpMax: tx(selfVitals.querySelector(".rn-pc-vitals-hp-max")),
        trackNow: track ? track.getAttribute("aria-valuenow") : null,
        trackMax: track ? track.getAttribute("aria-valuemax") : null,
        trackLabel: track ? track.getAttribute("aria-label") : null,
        armorNow: armorEl ? armorEl.getAttribute("aria-valuenow") : null,
        armorMax: armorEl ? armorEl.getAttribute("aria-valuemax") : null,
        armorVisible: Boolean(armorEl && vis(armorEl) && armorEl.hidden !== true),
        pills,
      } : { present: false, visible: false, name: "", value: "", hpCur: "", hpMax: "", trackNow: null, trackMax: null, trackLabel: null, armorNow: null, armorMax: null, armorVisible: false, pills: [] },
      partyCards: { hostPresent: Boolean(partyCardsHost), hostVisible: vis(partyCardsHost), count: mateCards.filter((m) => m.visible).length, cards: mateCards },
      compass: {
        present: Boolean(compassEl),
        visible: vis(compassEl),
        hasCanvas: Boolean(compassCanvas),
        canvasVisible: Boolean(canvasRect && canvasRect.width > 1 && canvasRect.height > 1),
        ariaLabel: compassEl?.getAttribute("aria-label") ?? "",
      },
      quickbar: {
        present: Boolean(quickbarEl),
        visible: vis(quickbarEl),
        ariaLabel: quickbarEl?.getAttribute("aria-label") ?? "",
        slots: quickSlots,
        emptyCount: quickSlots.filter((s) => s.empty).length,
        filledCount: quickSlots.filter((s) => s.filled).length,
      },
      stamina: {
        ringPresent: Boolean(staminaRing),
        ringVisible: vis(staminaRing),
        ringNow: staminaRing ? staminaRing.getAttribute("aria-valuenow") : null,
        swimPresent: Boolean(swimStamina),
        swimOn: Boolean(swimStamina?.classList.contains("on")),
        swimNow: swimStamina ? swimStamina.getAttribute("aria-valuenow") : null,
        swimPct: tx(swimStamina?.querySelector(".hud-swim-stamina-pct")),
      },
    };
  }).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 160), raw: {}, vitals: { present: false }, partyCards: { count: 0, cards: [] }, compass: { present: false }, quickbar: { present: false, slots: [] }, stamina: { ringVisible: false } }));
}

/** 枚举当前场景可用交互物候选（按与玩家距离排序，不含 exit/vehicle；不写死坐标）。 */
export function listInteractables(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const loc = g?.loc ?? null;
    const pl = loc?.player ?? null;
    if (!loc || !pl) return [];
    let arr = [];
    if (Array.isArray(loc.inter)) arr = loc.inter;
    else if (Array.isArray(loc.def?.inter)) arr = loc.def.inter;
    const px = Number(pl.x);
    const pz = Number(pl.z);
    return arr
      .filter((it) => it && it.enabled !== false && it.hidden !== true && Number.isFinite(Number(it.x)) && Number.isFinite(Number(it.z)) && it.kind !== "exit" && it.kind !== "door" && it.kind !== "vehicle")
      .map((it) => ({
        id: it.id ?? null,
        label: String(it.label ?? it.kind ?? ""),
        kind: String(it.kind ?? ""),
        x: Number(it.x),
        z: Number(it.z),
        y: Number.isFinite(Number(it.yOffset)) ? Number(it.yOffset) : 0.2,
        radius: Number.isFinite(Number(it.radius)) ? Number(it.radius) : 3.4,
        dist: Math.round(Math.hypot(Number(it.x) - px, Number(it.z) - pz) * 10) / 10,
      }))
      .filter((it) => Boolean(it.id))
      .sort((a, b) => a.dist - b.dist)
      .slice(0, 8);
  }).catch(() => []);
}

/**
 * 站到可交互对象前（运行时枚举候选 → resolveStand 站位/朝向 → readInReach 校验）；失败返回原因由调用方按 state skip。
 */
export async function standNearInteractable(page, { maxCandidates = 3 } = {}) {
  const candidates = await listInteractables(page);
  const attempts = [];
  for (const it of candidates.slice(0, maxCandidates)) {
    const target = { id: it.id, label: it.label, x: it.x, z: it.z, radius: it.radius, y: it.y };
    const res = await resolveStand(page, target, {
      dists: [1.6, 2.0], maxDy: 2.0, degOffsets: [0, 30, -30, 60, -60, 120, -120, 180],
      isFacingOk: async () => {
        const reach = await readInReach(page, it.id);
        return reach.inReach === true;
      },
    }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
    const reach = await readInReach(page, it.id);
    attempts.push({ id: it.id, label: it.label, kind: it.kind, dist: it.dist, standOk: res.ok === true, reason: res.reason ?? null, inReach: reach.inReach === true, reachReason: reach.reason ?? null });
    if (res.ok === true && reach.inReach === true) {
      return { ok: true, target: it, stand: res.stand ?? null, face: res.face ?? null, reach, attempts };
    }
  }
  return {
    ok: false,
    attempts,
    reason: attempts.length
      ? attempts.map((a) => `${a.id}:${a.standOk ? "站位成功" : (a.reason || "站位失败")}/${a.inReach ? "可达" : (a.reachReason || "不可达")}`).join("；")
      : "场景内无可用交互物候选",
  };
}

/** 读角色体力/疾跑状态（只读）。 */
export function readStaminaState(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const pl = g?.loc?.player ?? null;
    return {
      ok: Boolean(pl),
      stamina: Number.isFinite(Number(pl?.stamina)) ? Number(pl.stamina) : null,
      sprinting: pl?.sprinting === true,
      x: Number.isFinite(Number(pl?.x)) ? Number(pl.x) : null,
      z: Number.isFinite(Number(pl?.z)) ? Number(pl.z) : null,
    };
  }).catch(() => ({ ok: false, stamina: null, sprinting: false, x: null, z: null }));
}

/** 在开阔点按住 W+Shift 疾跑采样体力（保证 finally 松键）。 */
export async function sprintSample(page, { sprintMs = 520, timeoutMs = 2_000 } = {}) {
  const before = await readStaminaState(page);
  let sprinting = false;
  let error = null;
  let timings = null;
  try {
    await page.keyboard.down("w");
    await page.keyboard.down("Shift");
    const hit = await pollUntil(() => readStaminaState(page), (s) => s?.sprinting === true, { timeoutMs, pollMs: 100, label: "sprint-true", log: false });
    sprinting = hit.ok === true;
    timings = { ms: hit.ms, samples: hit.samples };
    if (hit.ok) await page.waitForTimeout(sprintMs);
  } catch (e) {
    error = String(e?.message ?? e).slice(0, 140);
  } finally {
    await page.keyboard.up("Shift").catch(() => undefined);
    await page.keyboard.up("w").catch(() => undefined);
  }
  await page.waitForTimeout(260);
  const after = await readStaminaState(page);
  const drop = before.stamina != null && after.stamina != null ? Math.round((before.stamina - after.stamina) * 100) / 100 : null;
  const moved = before.x != null && after.x != null ? Math.round(Math.hypot(after.x - before.x, after.z - before.z) * 100) / 100 : null;
  return { ok: before.ok && after.ok, before, after, drop, sprinting, moved, timings, error };
}

/** 找开阔点并 TP（setup；不写死坐标；失败返回原因由调用方 skip）。 */
export async function prepareRoamRunSpot(page, { minClearance = 6, floorClearance = 4 } = {}) {
  const found = await findOpenSpot(page, { minClearance, floorClearance, log: null });
  if (!found?.ok) return { ok: false, reason: found?.reason ?? "no-open-spot", spot: found ?? null, tp: null, state: null };
  const tp = await tpToPoint(page, found.point, { tolX: 2, tolZ: 2.5, tolY: 1.2 });
  if (!tp?.ok) return { ok: false, reason: `tp:${tp?.reason ?? "failed"}`, spot: found, tp, state: null };
  await page.waitForTimeout(420);
  const st = await readActionState(page).catch(() => null);
  return { ok: true, reason: null, spot: found, tp, state: st };
}

/** GM 自伤后轮询产品 HP/护甲与 HUD 血量卡同步下降（只读对比）。 */
export async function selfDamageAndObserveHud(page, { amount = 20, timeoutMs = 6_000 } = {}) {
  const before = await readChatHudState(page);
  const beforeTrack = before?.vitals?.trackNow != null ? Number(before.vitals.trackNow) : null;
  const beforeArmorTrack = before?.vitals?.armorNow != null ? Number(before.vitals.armorNow) : null;
  const beforeTotal = (Number(before?.raw?.hp) || 0) + (Number(before?.raw?.armor) || 0);
  const gm = await gmSelfDamage(page, { amount }).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 160) }));
  const hit = await pollUntil(() => readChatHudState(page), (s) => {
    if (!s?.ok) return false;
    const total = (Number(s?.raw?.hp) || 0) + (Number(s?.raw?.armor) || 0);
    const track = s?.vitals?.trackNow != null ? Number(s.vitals.trackNow) : null;
    const armorTrack = s?.vitals?.armorNow != null ? Number(s.vitals.armorNow) : null;
    const hpDropped = track != null && beforeTrack != null && track < beforeTrack;
    const armorDropped = armorTrack != null && beforeArmorTrack != null && armorTrack < beforeArmorTrack;
    return total < beforeTotal && (hpDropped || armorDropped);
  }, { timeoutMs, pollMs: 160, label: "hud-hp-drop", log: false });
  const after = hit.value ?? hit.last ?? await readChatHudState(page);
  const afterTrack = after?.vitals?.trackNow != null ? Number(after.vitals.trackNow) : null;
  const afterArmorTrack = after?.vitals?.armorNow != null ? Number(after.vitals.armorNow) : null;
  const hpDrop = Math.round((((Number(before?.raw?.hp) || 0) - (Number(after?.raw?.hp) || 0))) * 100) / 100;
  const armorDrop = Math.round((((Number(before?.raw?.armor) || 0) - (Number(after?.raw?.armor) || 0))) * 100) / 100;
  const totalDrop = Math.round((beforeTotal - ((Number(after?.raw?.hp) || 0) + (Number(after?.raw?.armor) || 0))) * 100) / 100;
  const hudHpUpdated = beforeTrack != null && afterTrack != null && afterTrack < beforeTrack;
  const hudArmorUpdated = beforeArmorTrack != null && afterArmorTrack != null && afterArmorTrack < beforeArmorTrack;
  const hudUpdated = hudHpUpdated || hudArmorUpdated;
  const hudMatchesRaw = afterTrack != null && after?.raw?.hp != null && Math.abs(afterTrack - Math.round(Number(after.raw.hp))) <= 1;
  return { ok: Boolean(hit.ok), gm, before, after, hpDrop, armorDrop, totalDrop, hudUpdated, hudHpUpdated, hudArmorUpdated, hudMatchesRaw, beforeTrack, afterTrack, beforeArmorTrack, afterArmorTrack, reason: hit.ok ? null : "hud-hp-drop-timeout" };
}

export default {
  readChatHudState,
  listInteractables,
  standNearInteractable,
  readStaminaState,
  sprintSample,
  prepareRoamRunSpot,
  selfDamageAndObserveHud,
};
