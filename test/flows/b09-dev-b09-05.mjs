/**
 * b09-dev-b09-05：ROW-430（州地图目的地卡片组队选项 / 续档进州地图并悬停湾区）独占能力 flow（DEV-B09-05）。
 *
 * 复用：`test/flows/realm-map.mjs`（readRealmMapState / readRealmHover / enterRealmMap / restoreRealmToScene / clickRealmPoint / pickCleanMarker / pickLayerPoints）。
 *
 * 产品源码（D:\codes\redname，只读）：
 *   - 全局地图视图：`ui/panels/map.ts:1950-1970`（g.loc 为空渲染 realm-map-view）；`:1775-1784` 初始选中迈阿密；
 *     `:1439-1555` buildRealmInfoCard（enterLabel/enterBlock/partyRows/soloMode）；`ui-components/web/navigation/realm-map-view/cards.ts:72-120,140-320`
 *     （`.rn-pc-rm-info` 标题/进入按钮 `.rn-pc-rm-enter`/原因；`.rn-pc-rm-enter-reason`）。
 *   - 组队入口规则：`core/systems/party.ts:48-77` partyCityEntryPlan（标签「进入」/「全队进入」/「准备并提醒队长」/「提醒队长出发」；基态无阻止时单人为「进入」）；
 *     `:442-445` requiresGroupDeparture（city/settlement/outpost 才需整队）；`:430-433` partyMemberCount 取 realm.party.party.members 数；
 *     `core/systems/travel.ts:89-115` destinations/realmDestinations（realmWorldMap 过滤 kind==="event" 的无提供者目的地）。
 *   - 悬停轮廓：`ui/realmHover.ts:8-16,19-114`（overlay svg `.rn-pc-rm-hover-svg` 两个 path：path[0]=region，path[1]=cell；outline(4) → stroke-width="4"，
 *     不写 selected/不触发 travel；命中 cell 时 region opacity=0.55 否则 1）；`ui/panels/map.ts:1697` new RealmHover。
 *   - 进入州地图：`test/flows/b01-dev-b01-11.mjs:369-393` leaveToRealmMap（leaveScene → mapUrlOf ?resume&realm&epoch → waitForReady(realm) → map 面板/realm-map-view）。
 */

import { pollUntil } from "./poll.mjs";
import {
  readRealmMapState, readRealmHover, enterRealmMap, restoreRealmToScene, clickRealmPoint, pickCleanMarker, pickLayerPoints,
} from "./realm-map.mjs";

/** 读联机小队/目的地基础状态（party 成员数来自 g.realm.party.party.members，见 core/systems/party.ts:430-433）。 */
export function readRealmPartyInfo(page) {
  return page.evaluate(() => {
    const g = window.__game;
    if (!g) return { hasGame: false };
    const party = g.realm?.party?.party ?? null;
    const members = party?.members && typeof party.members === "object" ? Object.keys(party.members) : [];
    return {
      hasGame: true,
      remote: Boolean(g.remote),
      hasServer: Boolean(g.hasServer),
      realm: g.realm?.realm ?? null,
      openid: g.realm?.openid ?? g.openid ?? null,
      locId: g.loc?.def?.id ?? null,
      partyId: party?.id ?? null,
      leaderOpenId: party?.leader_openid ?? party?.leaderOpenId ?? null,
      memberCount: members.length,
      members,
    };
  }).catch(() => ({ hasGame: false }));
}

/** 读可见目的地信息卡文本与按钮文案（用于核对旧口径标签/按钮组）。 */
export function readRealmCardText(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const root = document.querySelector('[data-rn-component="realm-map-view"]');
    const info = root?.querySelector(".rn-pc-rm-info") ?? null;
    const buttons = [...(info?.querySelectorAll("button") ?? [])].filter(vis).map((b) => ({ text: tx(b), disabled: Boolean(b.disabled), cls: String(b.className || "").slice(0, 60) }));
    return { visible: Boolean(info && vis(info)), text: tx(info), buttons };
  }).catch(() => ({ visible: false, text: "", buttons: [] }));
}

/** 读全局地图选择态（选中扇区/地点/据点格/信息卡标题；纯 DOM aria-pressed + 卡片标题）。 */
export function readRealmSelection(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    };
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const root = document.querySelector('[data-rn-component="realm-map-view"]');
    if (!root) return { present: false, sectors: [], pins: [], cells: [], facilities: [], infoTitle: "", infoVisible: false, panels: [] };
    const pressed = (sel, nameAttr) => [...root.querySelectorAll(sel)].filter((b) => b.getAttribute("aria-pressed") === "true")
      .map((b) => (nameAttr === "label" ? (b.getAttribute("aria-label") || b.getAttribute("title") || "") : tx(b.querySelector(".rn-pc-rm-sector-name"))));
    const info = root.querySelector(".rn-pc-rm-info");
    const panels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel);
    return {
      present: true,
      sectors: pressed(".rn-pc-rm-sector", "sector"),
      pins: pressed(".rn-pc-rm-pin", "label"),
      cells: pressed(".rn-pc-rm-cell", "label"),
      facilities: pressed(".rn-pc-rm-facility", "label"),
      infoTitle: tx(info?.querySelector(".rn-pc-rm-info-title")),
      infoVisible: Boolean(info && vis(info)),
      panels,
    };
  }).catch(() => ({ present: false, sectors: [], pins: [], cells: [], facilities: [], infoTitle: "", infoVisible: false, panels: [] }));
}

/** 进入全局地图并等面板/realm-map-view 就绪（离开场景 → ?resume&realm&epoch → 面板 map）。 */
export async function openRealmMapPage(page, { testInfo = null, reason = "ROW-430" } = {}) {
  const enter = await enterRealmMap(page, { testInfo });
  if (!enter.ok) return { ok: false, stage: "enter", reason: enter.reason ?? "enter-realm-failed", detail: enter };
  const state = enter.state ?? await readRealmMapState(page);
  const ready = await pollUntil(() => readRealmMapState(page), (s) => Boolean(s?.rootVis && s?.panelMap && s?.zoom?.present), {
    timeoutMs: 8_000, pollMs: 200, label: `${reason}:realm-ready`, log: false,
  });
  return { ok: Boolean(ready.ok), stage: ready.ok ? "done" : "ready", reason: ready.ok ? null : "realm-map-dom-not-ready", enter, state: ready.value ?? state };
}

/** 鼠标点击一个可见 pin 选中目的地，等信息卡出现；返回前后状态。 */
export async function selectDestinationPin(page, { preferKinds = ["roam", "hub", "city", "prison", "settlement", "district"], reason = "select-dest" } = {}) {
  const before = await readRealmMapState(page);
  if (!before?.rootVis) return { ok: false, stage: "map", reason: "realm-map-not-visible", before };
  let pin = null;
  for (const kind of preferKinds) {
    pin = pickCleanMarker(before, "pins", { filter: (m) => m.kind === kind && !m.hidden && m.rect });
    if (pin) break;
  }
  if (!pin) pin = pickCleanMarker(before, "pins", { filter: (m) => !m.hidden && m.rect });
  if (!pin) return { ok: false, stage: "pin", reason: "no-visible-pin", before };
  const click = await clickRealmPoint(page, pin.rect.cx, pin.rect.cy);
  const hit = await pollUntil(() => readRealmMapState(page), (s) => Boolean(s?.infoCard?.visible && String(s?.infoCard?.title ?? "").length > 0), {
    timeoutMs: 6_000, pollMs: 160, label: `${reason}:info-card`, log: false,
  });
  const after = hit.value ?? await readRealmMapState(page);
  return {
    ok: Boolean(hit.ok), stage: hit.ok ? "done" : "wait", pin: { name: pin.name, kind: pin.kind, rect: pin.rect }, click,
    before, after, reason: hit.ok ? null : "destination-card-not-open",
  };
}

/** 真实鼠标悬停一个扇区（湾区/分区）区域，等待 .rn-pc-rm-hover-svg region path 出现轮廓（dLen>0）。 */
export async function hoverRealmRegion(page, { maxPoints = 16, settleMs = 220 } = {}) {
  const state = await readRealmMapState(page);
  if (!state?.rootVis) return { ok: false, reason: "realm-map-not-visible", attempts: [], state };
  const points = [];
  const seen = new Set();
  const push = (tag, x, y) => {
    const k = `${Math.round(x)},${Math.round(y)}`;
    if (seen.has(k)) return;
    seen.add(k);
    points.push({ tag, x: Math.round(x), y: Math.round(y) });
  };
  const sectors = [...(state.sectors ?? [])].filter((s) => !s.hidden && s.rect).sort((a, b) => Number(b.topmost) - Number(a.topmost));
  for (const s of sectors) push(`sector:${s.name}`, s.rect.cx, s.rect.cy);
  for (const p of pickLayerPoints(state, { maxPoints: 8, blankCount: 4 })) push(p.tag, p.x, p.y);
  const attempts = [];
  for (const pt of points.slice(0, maxPoints)) {
    await page.mouse.move(pt.x, pt.y, { steps: 2 }).catch(() => undefined);
    await page.waitForTimeout(settleMs);
    let hover = await readRealmHover(page);
    if (!(hover?.region?.dLen > 0)) {
      await page.waitForTimeout(180);
      hover = await readRealmHover(page);
    }
    attempts.push({ tag: pt.tag, x: pt.x, y: pt.y, regionDLen: hover?.region?.dLen ?? 0, cellDLen: hover?.cell?.dLen ?? 0, opacity: hover?.region?.opacity ?? null });
    if (hover?.region?.dLen > 0) return { ok: true, point: pt, hover, attempts, state };
  }
  return { ok: false, reason: "hover-region-not-drawn", attempts, state, hover: await readRealmHover(page) };
}

/** 退出全局地图并 travel.go 回指定场景（默认 motel），用于收尾恢复。 */
export async function restoreRealmMapToScene(page, { destId = "motel", testInfo = null } = {}) {
  return restoreRealmToScene(page, { destId, testInfo });
}

export default {
  readRealmPartyInfo,
  readRealmCardText,
  readRealmSelection,
  openRealmMapPage,
  selectDestinationPin,
  hoverRealmRegion,
  restoreRealmMapToScene,
};
