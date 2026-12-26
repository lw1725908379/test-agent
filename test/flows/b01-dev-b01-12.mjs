/**
 * b01-dev-b01-12：ROW-178（RN-1127-0375~0377）局部地图 DOM/信息卡/缩放/mapBuildings 对照助手。
 *
 * 仅本 WI 独占使用（不建共享 help 导出壳；共享条目走 merge 请求）。
 * 产品锚点：
 *   - 面板 #ui .panel[data-panel="map"]；局部地图 [data-rn-component="city-map-view"]（ui/panels/map.ts:1942-1964, city-map-view/index.ts:221）。
 *   - 建筑标记 .rn-pc-cm-marker[data-marker-id="zone:<id>"][data-bldg="1"]（city-map-view/markers.ts:144,155,299）。
 *   - 信息卡 .rn-pc-cm-info-card（city-map-view/infoCard.ts:124-155）。
 *   - 缩放条 input.rn-pc-cm-pubgm-zoom-range 0..1000 与 +/- 按钮（city-map-view/pubgmRail.ts:81-107）；wrap --pct=zoomOf(norm)（index.ts:146-148）。
 *   - 面板开关走 __panels.close（setup/cleanup 允许）；被测的空白点击/Esc 关闭信息卡由 spec 发真实输入。
 */
import { pollUntil } from "./poll.mjs";
import { act as guardAct } from "./guard.mjs";
import { waitPendingClear } from "./pending.mjs";
import { waitForReady } from "./ready.mjs";
import { leaveScene, readRealmInfo, mapUrlOf, travelGo } from "./travel.mjs";

/** 运行时 keymap：menu.map 默认 KeyM（core/data/controls.ts:47-48,103；ui-shared/keymap.ts:8,240-262）。 */
export async function readCityMapKey(page) {
  return page.evaluate(() => {
    let code = "KeyM";
    try {
      const raw = localStorage.getItem("robrun.keymap.v1");
      if (raw) {
        const o = JSON.parse(raw) || {};
        if (Object.prototype.hasOwnProperty.call(o, "menu.map")) code = typeof o["menu.map"] === "string" ? o["menu.map"] : "";
      }
    } catch { /* 用默认 KeyM */ }
    let key = null;
    if (/^Key[A-Z]$/.test(code)) key = code.slice(3).toLowerCase();
    else if (/^Digit\d$/.test(code)) key = code.slice(5);
    else if (code === "Escape") key = "Escape";
    else if (code === "Tab") key = "Tab";
    else if (code === "Backquote") key = "`";
    else if (code === "Minus") key = "-";
    else if (code === "Equal") key = "=";
    else if (code === "BracketLeft") key = "[";
    else if (code === "BracketRight") key = "]";
    else if (code === "Semicolon") key = ";";
    else if (code === "Quote") key = "'";
    else if (code === "Comma") key = ",";
    else if (code === "Period") key = ".";
    else if (code === "Slash") key = "/";
    return { code, key };
  }).catch(() => ({ code: "KeyM", key: "m" }));
}

/** 读取局部地图/面板/信息卡完整状态（只读，DOM 语义 + wrap --pct/range 值）。 */
export async function readCityMapState(page) {
  return page.evaluate(() => {
    const vis = (e) => Boolean(e && e.getClientRects().length > 0 && !e.hidden);
    const tx = (e) => (e?.innerText || e?.textContent || "").replace(/\s+/g, " ").trim();
    const rect = (e) => {
      const r = e?.getBoundingClientRect?.();
      return r ? { x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2, right: r.right, bottom: r.bottom } : null;
    };
    const panel = [...document.querySelectorAll("#ui .panel[data-panel]")].find((e) => e.dataset.panel === "map" && vis(e)) ?? null;
    const root = document.querySelector('[data-rn-component="city-map-view"]');
    const rootVis = vis(root);
    const wrap = root?.querySelector(".rn-pc-cm-wrap") ?? null;
    const frame = root?.querySelector(".rn-pc-cm-frame") ?? null;
    const plane = root?.querySelector(".rn-pc-cm-plane") ?? null;
    const infoCard = root?.querySelector(".rn-pc-cm-info-card") ?? null;
    const cardVis = vis(infoCard);
    const frameRect = rect(frame);
    const pctRaw = wrap ? getComputedStyle(wrap).getPropertyValue("--pct").trim() : "";
    const pct = Number(pctRaw);
    const zoomNorm = Number.isFinite(pct) && pct > 0 ? Math.max(0, Math.min(1, (pct - 1) / 4.5)) : null;
    const range = root?.querySelector(".rn-pc-cm-pubgm-zoom-range") ?? null;
    const rangeVal = range ? Number(range.value) : null;
    const zoomButtons = [...(root?.querySelectorAll(".rn-pc-cm-pubgm-zoom-key") ?? [])];
    const markers = [...(root?.querySelectorAll(".rn-pc-cm-marker") ?? [])].map((btn) => {
      const r = rect(btn);
      let topBtn = null;
      if (r && frameRect && r.cx >= frameRect.x && r.cx <= frameRect.right && r.cy >= frameRect.y && r.cy <= frameRect.bottom) {
        const top = document.elementFromPoint(r.cx, r.cy);
        topBtn = top?.closest?.("button") ?? null;
      }
      return {
        id: btn.dataset.markerId || "",
        building: btn.dataset.bldg === "1",
        ariaLabel: btn.getAttribute("aria-label") || "",
        text: tx(btn),
        hidden: Boolean(btn.hidden) || !vis(btn),
        lvHidden: btn.classList.contains("is-lv-hidden"),
        decluttered: btn.classList.contains("is-decluttered"),
        onBorder: btn.classList.contains("is-on-border"),
        selected: btn.classList.contains("is-selected"),
        rect: r,
        topmost: Boolean(topBtn && (topBtn === btn || btn.contains(topBtn))),
      };
    });
    const secHeads = [...(infoCard?.querySelectorAll(".rn-pc-cm-info-rewards .rn-pc-cm-info-sec-head") ?? [])];
    const card = cardVis ? {
      title: tx(infoCard.querySelector(".rn-pc-cm-info-title")),
      size: tx(infoCard.querySelector(".rn-pc-cm-info-size")),
      desc: tx(infoCard.querySelector(".rn-pc-cm-info-desc")),
      stats: tx(infoCard.querySelector(".rn-pc-cm-info-stats")),
      notice: tx(infoCard.querySelector(".rn-pc-cm-info-notice")),
      acts: [...infoCard.querySelectorAll(".rn-pc-cm-info-act")].map(tx).filter(Boolean),
      trialHeader: tx(secHeads[0]),
      trialText: tx(infoCard.querySelector(".rn-pc-cm-info-trial-text")),
      rewardsHeader: tx(secHeads[1]),
      rewards: [...infoCard.querySelectorAll(".rn-pc-cm-info-reward-grid img")].map((img) => img.getAttribute("alt") || "").filter(Boolean),
      closeLabel: infoCard.querySelector(".rn-pc-cm-info-close")?.getAttribute("aria-label") || "",
    } : null;
    const selectedMarkerId = markers.find((m) => m.selected)?.id ?? null;
    return {
      locId: window.__game?.loc?.def?.id ?? null,
      locName: window.__game?.loc?.def?.name ?? null,
      locKind: window.__game?.loc?.def?.kind ?? null,
      panelMap: Boolean(panel),
      panelForm: panel?.dataset?.form ?? null,
      rootVis,
      panelText: panel ? tx(panel).slice(0, 800) : "",
      cardOpen: cardVis,
      card,
      selectedMarkerId,
      markers,
      zoom: {
        norm: zoomNorm,
        pct: Number.isFinite(pct) ? pct : null,
        rangeVal,
        rangeLabel: range?.getAttribute("aria-label") || "",
        rangeMax: range ? Number(range.max) : null,
      },
      zoomInDisabled: Boolean(zoomButtons[0]?.disabled),
      zoomOutDisabled: Boolean(zoomButtons[1]?.disabled),
      frameRect,
      planeRect: rect(plane),
      markersVisible: markers.filter((m) => !m.hidden && !m.lvHidden && !m.decluttered).length,
    };
  }).catch(() => null);
}

/** 读当前缩放条与可见建筑标记（供 spec 记录与选候选）。 */
export function pickCleanBuildingCandidate(state, { excludeIds = [] } = {}) {
  if (!state?.frameRect) return null;
  const fr = state.frameRect;
  const margin = 6;
  const list = (state.markers || []).filter((m) => m.building && !excludeIds.includes(m.id)
    && !m.hidden && !m.lvHidden && !m.decluttered && m.topmost && m.rect
    && m.rect.cx >= fr.x + margin && m.rect.cx <= fr.right - margin
    && m.rect.cy >= fr.y + margin && m.rect.cy <= fr.bottom - margin);
  if (!list.length) return null;
  list.sort((a, b) => {
    const da = Math.hypot(a.rect.cx - (fr.x + fr.w / 2), a.rect.cy - (fr.y + fr.h / 2));
    const db = Math.hypot(b.rect.cx - (fr.x + fr.w / 2), b.rect.cy - (fr.y + fr.h / 2));
    if (a.onBorder !== b.onBorder) return a.onBorder ? 1 : -1;
    return da - db;
  });
  return list[0];
}

/** 打开局部地图：优先运行时 menu.map 键（真实输入），失败/未绑定回退产品面板 API 并标注 via。 */
export async function openLocalMap(page, { testInfo = null } = {}) {
  const st0 = await readCityMapState(page);
  if (st0?.panelMap && st0.rootVis) return { ok: true, via: "already", state: st0 };
  const keyInfo = await readCityMapKey(page);
  let via = null;
  let keyErr = null;
  if (keyInfo.key) {
    try {
      await guardAct(page, async () => {
        await page.keyboard.press(keyInfo.key);
      }, { aliveProbe: false, testInfo, reason: "ROW-178-open-map" });
      const hit = await pollUntil(() => readCityMapState(page), (s) => Boolean(s?.panelMap && s.rootVis), {
        timeoutMs: 6000, pollMs: 180, label: "ROW-178-map-open", log: false,
      });
      if (hit.ok) via = `key:${keyInfo.code}`;
      else keyErr = "map-not-visible-after-key";
    } catch (error) {
      keyErr = String(error?.message ?? error).slice(0, 160);
    }
  } else {
    keyErr = "menu.map-unbound";
  }
  if (!via) {
    await page.evaluate(() => {
      try { window.__panels?.open?.("map"); } catch { /* ignore */ }
    }).catch(() => undefined);
    via = keyErr ? `panel-api-fallback(${keyErr})` : "panel-api-fallback";
    await pollUntil(() => readCityMapState(page), (s) => Boolean(s?.panelMap && s.rootVis), {
      timeoutMs: 6000, pollMs: 180, label: "ROW-178-map-open-fallback", log: false,
    });
  }
  const state = await readCityMapState(page);
  if (!state?.panelMap || !state?.rootVis) return { ok: false, reason: "map-not-open", via, keyErr, state };
  return { ok: true, via, keyInfo, state };
}

/** 产品面板 API 关闭面板（setup/cleanup），带 ESC 兜底；不用于被测的 Esc 关卡片断言。 */
export async function closePanelSafe(page, id) {
  const visible = async () => page.evaluate((panelId) => {
    const el = [...document.querySelectorAll("#ui .panel[data-panel]")].find((e) => e.dataset.panel === panelId);
    return Boolean(el && el.getClientRects().length > 0);
  }, id).catch(() => false);
  if (!(await visible())) return { ok: true, already: true };
  await page.evaluate((panelId) => {
    try { window.__panels?.close?.(panelId); } catch { /* ignore */ }
  }, id).catch(() => undefined);
  let closed = (await pollUntil(visible, (v) => v === false, { timeoutMs: 2000, pollMs: 150, label: `close-${id}`, log: false })).ok;
  if (closed) return { ok: true, via: "panel-api" };
  await page.keyboard.press("Escape").catch(() => undefined);
  closed = (await pollUntil(visible, (v) => v === false, { timeoutMs: 2000, pollMs: 150, label: `close-${id}-esc`, log: false })).ok;
  return { ok: closed, via: closed ? "esc" : "failed" };
}

/** 点击某个 marker（真实 locator click，经 guard.act keepPanels）；等选中与信息卡出现。 */
export async function clickMarkerById(page, markerId, { testInfo = null, timeoutMs = 6000 } = {}) {
  const locator = page.locator(`.rn-pc-cm-marker[data-marker-id="${markerId}"]`).first();
  try {
    await guardAct(page, async () => {
      await locator.click({ timeout: 3500 });
    }, { keepPanels: true, allowPromptMenu: true, aliveProbe: false, testInfo, reason: `ROW-178-click-marker:${markerId}` });
  } catch (error) {
    return { ok: false, reason: `click-failed:${String(error?.message ?? error).slice(0, 140)}`, clickedId: markerId, state: await readCityMapState(page) };
  }
  const hit = await pollUntil(() => readCityMapState(page), (s) => Boolean(s?.cardOpen && s?.selectedMarkerId), {
    timeoutMs, pollMs: 180, label: `ROW-178-card-open:${markerId}`, log: false,
  });
  const state = hit.value ?? (await readCityMapState(page));
  return {
    clicked: true,
    ok: Boolean(hit.ok && state?.cardOpen),
    clickedId: markerId,
    selectedId: state?.selectedMarkerId ?? null,
    state,
    reason: hit.ok ? null : "card-not-open",
  };
}

/** 找 frame 内部安全空白点（非 marker/info-card/rail/controls/top-tools/title）。 */
export async function findBlankMapPoint(page) {
  return page.evaluate(() => {
    const frame = document.querySelector('[data-rn-component="city-map-view"] .rn-pc-cm-frame');
    if (!frame) return { ok: false, reason: "no-frame" };
    const r = frame.getBoundingClientRect();
    if (r.width < 24 || r.height < 24) return { ok: false, reason: "frame-too-small" };
    const badSel = ".rn-pc-cm-marker,.rn-pc-cm-info-card,.rn-pc-cm-rail,.rn-pc-cm-pubgm-rail,.rn-pc-cm-controls,.rn-pc-cm-top-tools,.rn-pc-cm-title";
    const margin = Math.max(8, Math.min(28, Math.min(r.width, r.height) * 0.07));
    for (let gy = 1; gy < 12; gy += 1) {
      for (let gx = 1; gx < 12; gx += 1) {
        const x = r.left + margin + (r.width - margin * 2) * (gx / 12);
        const y = r.top + margin + (r.height - margin * 2) * (gy / 12);
        const el = document.elementFromPoint(x, y);
        if (!el || !frame.contains(el)) continue;
        if (el.closest && el.closest(badSel)) continue;
        return { ok: true, x: Math.round(x), y: Math.round(y), target: `${el.tagName}.${String(el.className || "").slice(0, 40)}` };
      }
    }
    return { ok: false, reason: "no-blank-point" };
  }).catch((error) => ({ ok: false, reason: `eval-error:${String(error?.message ?? error).slice(0, 80)}` }));
}

/** 真实鼠标点击安全空白点（guard.act keepPanels）；返回点击点。 */
export async function clickBlankMapPoint(page, { testInfo = null } = {}) {
  const pt = await findBlankMapPoint(page);
  if (!pt.ok) return pt;
  try {
    await guardAct(page, async () => {
      await page.mouse.click(pt.x, pt.y);
    }, { keepPanels: true, allowPromptMenu: true, aliveProbe: false, testInfo, reason: "ROW-178-click-blank" });
    return { ...pt, clicked: true };
  } catch (error) {
    return { ...pt, ok: false, reason: `guard-act-failed:${String(error?.message ?? error).slice(0, 120)}` };
  }
}

/** 用滚轮把局部地图缩放到 0（min）或 1（max）；anchor 建议传建筑中心以保持目标在视口内。 */
export async function zoomLocalByWheel(page, { direction = "min", anchor = null, testInfo = null } = {}) {
  const st0 = await readCityMapState(page);
  if (!st0?.rootVis) return { ok: false, reason: "map-not-visible", state: st0 };
  const target = direction === "min" ? 0 : 1;
  if (st0.zoom?.norm !== null && Math.abs(st0.zoom.norm - target) < 0.005) {
    return { ok: true, already: true, state: st0 };
  }
  const fr = st0.frameRect;
  if (!fr) return { ok: false, reason: "no-frame-rect", state: st0 };
  const ax = anchor && Number.isFinite(anchor.cx) ? anchor.cx : fr.x + fr.w / 2;
  const ay = anchor && Number.isFinite(anchor.cy) ? anchor.cy : fr.y + fr.h / 2;
  const delta = direction === "min" ? 120 : -120;
  try {
    await guardAct(page, async () => {
      await page.mouse.move(ax, ay);
      const atTarget = (n) => Number.isFinite(n) && Math.abs(n - target) < 0.005;
      const center = { x: fr.x + fr.w / 2, y: fr.y + fr.h / 2 };
      let lastNorm = st0.zoom?.norm;
      let stalled = 0;
      for (let i = 0; i < 14; i += 1) {
        const cur = await readCityMapState(page);
        const n = cur?.zoom?.norm;
        if (n === null || n === undefined || atTarget(n)) break;
        if (Number.isFinite(lastNorm) && Math.abs(n - lastNorm) < 0.001) {
          stalled += 1;
          if (stalled >= 2) await page.mouse.move(center.x, center.y);
        } else {
          stalled = 0;
        }
        lastNorm = n;
        await page.mouse.wheel(0, delta);
        await page.waitForTimeout(80);
      }
    }, { keepPanels: true, allowPromptMenu: true, aliveProbe: false, testInfo, reason: `ROW-178-zoom-${direction}` });
  } catch (error) {
    return { ok: false, reason: `guard-act-failed:${String(error?.message ?? error).slice(0, 140)}`, state: st0 };
  }
  const hit = await pollUntil(() => readCityMapState(page), (s) => {
    if (!s?.rootVis) return false;
    const n = s.zoom?.norm;
    if (n === null || n === undefined) return false;
    return direction === "min" ? n <= 0.005 : n >= 0.995;
  }, { timeoutMs: 6000, pollMs: 180, label: `ROW-178-zoom-${direction}`, log: false });
  const state = hit.value ?? (await readCityMapState(page));
  return { ok: Boolean(hit.ok), anchor: { x: Math.round(ax), y: Math.round(ay) }, state, reason: hit.ok ? null : "zoom-timeout" };
}

/** 读取角色位置/朝向/开火/弹药快照（关闭地图后不穿透校验）。 */
export async function readPlayerSnapshot(page) {
  return page.evaluate(() => {
    const pl = window.__game?.loc?.player;
    if (!pl) return null;
    const w = pl.active >= 0 ? pl.weapons?.[pl.active] : null;
    return {
      x: Number(pl.x),
      z: Number(pl.z),
      yaw: Number(pl.yaw ?? 0),
      lastShotT: Number(pl.lastShotT ?? -99),
      active: Number(pl.active ?? -1),
      weaponId: w?.id ?? null,
      ammo: w && w.ammo !== undefined ? Number(w.ammo) : null,
      actionKind: pl.action?.kind ?? null,
    };
  }).catch(() => null);
}

/** 玩家水平位移（米）。 */
export function playerMoveDistance(before, after) {
  if (!before || !after) return null;
  return Math.round(Math.hypot(after.x - before.x, after.z - before.z) * 1000) / 1000;
}

/** mapPrefs localStorage 原值（robrun.mapObjectives.v1）读取/恢复（只恢复持久偏好，不改产品代码）。 */
export async function readMapPrefsRaw(page) {
  return page.evaluate(() => {
    try { return localStorage.getItem("robrun.mapObjectives.v1"); } catch { return null; }
  }).catch(() => null);
}

export async function restoreMapPrefsRaw(page, raw) {
  return page.evaluate((value) => {
    try {
      if (value === null || value === undefined) localStorage.removeItem("robrun.mapObjectives.v1");
      else localStorage.setItem("robrun.mapObjectives.v1", value);
      return true;
    } catch { return false; }
  }, raw ?? null).catch(() => false);
}

/** 读取世界/面板简况（全局地图与场景切换共用）。 */
export async function readWorldState(page) {
  return page.evaluate(() => {
    const vis = (e) => Boolean(e && e.getClientRects().length > 0 && !e.hidden);
    const panelEls = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis);
    const g = window.__game;
    const rmEl = document.querySelector('[data-rn-component="realm-map-view"]');
    const cmEl = document.querySelector('[data-rn-component="city-map-view"]');
    return {
      locId: g?.loc?.def?.id ?? null,
      locName: g?.loc?.def?.name ?? null,
      panelIds: panelEls.map((e) => e.dataset.panel),
      realmRootVis: vis(rmEl),
      cityRootVis: vis(cmEl),
      realmPins: document.querySelectorAll('[data-rn-component="realm-map-view"] button[data-kind], button.rn-pc-rm-pin').length,
      linkScene: g?.link?.view?.scene ?? null,
      hasServer: Boolean(g?.hasServer),
      url: location.href.slice(0, 200),
    };
  }).catch(() => null);
}

/** 从场景退出并直达全局地图（leaveScene → mapUrlOf goto → waitForReady(realm) → 面板可见）。 */
export async function leaveToRealmMap(page, { testInfo = null } = {}) {
  const close = await closePanelSafe(page, "map");
  const lv = await leaveScene(page, { timeoutMs: 30_000 });
  if (!lv.ok) return { ok: false, reason: `leave:${lv.reason ?? "failed"}`, leave: lv, close };
  const info = await readRealmInfo(page);
  if (!info?.realm || !info?.epoch) return { ok: false, reason: "realm-info-missing", info };
  const url = mapUrlOf(page.url(), { realm: info.realm, epoch: info.epoch });
  await page.goto(url, { waitUntil: "domcontentloaded" }).catch(() => undefined);
  const ready = await waitForReady(page, { expect: "realm", timeoutMs: 90_000, stableMs: 500 });
  if (!ready.ok) return { ok: false, reason: `ready:${ready.reason ?? "timeout"}`, ready, url };
  const pend = await waitPendingClear(page, { testInfo, reason: "ROW-178-realm-map" }).catch((err) => ({ ok: false, reason: String(err?.message ?? err) }));
  if (!pend.ok) return { ok: false, reason: `pending:${pend.failureText ?? pend.reason ?? "timeout"}`, pend, url };
  let panelOpen = await pollUntil(() => readWorldState(page), (s) => Boolean(s?.realmRootVis && (s.panelIds || []).includes("map")), {
    timeoutMs: 8000, pollMs: 200, label: "ROW-178-realm-panel", log: false,
  });
  if (!panelOpen.ok) {
    await page.evaluate(() => { try { window.__panels?.open?.("map"); } catch { /* ignore */ } }).catch(() => undefined);
    panelOpen = await pollUntil(() => readWorldState(page), (s) => Boolean(s?.realmRootVis && (s.panelIds || []).includes("map")), {
      timeoutMs: 6000, pollMs: 200, label: "ROW-178-realm-panel-fallback", log: false,
    });
  }
  const state = panelOpen.value ?? (await readWorldState(page));
  if (!panelOpen.ok) return { ok: false, reason: "realm-map-panel-not-open", state, ready, url };
  return { ok: true, url, ready, state, realm: info.realm, epoch: info.epoch };
}

/** 从全局地图回到 Miami 场景（travel.go 服务端交接；不写死坐标）。 */
export async function returnToRoamScene(page, { testInfo = null } = {}) {
  await closePanelSafe(page, "map");
  const st = await readWorldState(page);
  if (st?.locId === "roam") return { ok: true, already: true, state: st };
  if (st?.locId) return { ok: false, reason: `in-other-scene(${st.locId})`, state: st };
  const tg = await travelGo(page, "roam", { timeoutMs: 120_000, pollMs: 400 });
  if (!tg.ok) return { ok: false, reason: `travel:${tg.reason ?? "failed"}`, travel: tg };
  const hit = await pollUntil(() => readWorldState(page), (s) => s?.locId === "roam", { timeoutMs: 30_000, pollMs: 300, label: "ROW-178-return-roam", log: false });
  if (hit.ok) await waitPendingClear(page, { testInfo, reason: "ROW-178-return-roam" }).catch(() => undefined);
  return { ok: Boolean(hit.ok), state: hit.value ?? (await readWorldState(page)), reason: hit.ok ? null : "scene-not-roam" };
}

/**
 * mapBuildings.ts 静态预期表（D:/codes/redname/game/src/core/data/mapBuildings.ts:42-348；奖励数按 mapRewardItems
 * + shared/dictionaries/items-weapons.json 实际存在的 id 过滤，_mN→_mkN 映射）。仅列已核对的 Miami root。
 */
export const MAP_BUILDINGS_EXPECTED = Object.freeze({
  Bank: { title: "比斯坎储备银行", size: "大型商户", rewards: ["cash_1"] },
  Gallery: { title: "佩拉尔塔现代艺术馆", size: "大型商户", rewards: ["antique_1"] },
  GrandHotel: { title: "枫丹湾大酒店", size: "大型商户", rewards: ["royal_diamond_tiara", "alligator_clutch", "heart_of_bay_diamond", "earrings_2"] },
  ElectronicStore_02: { title: "弗拉格勒数码城", size: "大型商户", rewards: ["stream_lapel_mic", "laptop_4"] },
  ElectronicsStore: { title: "声浪海滩影音", size: "中型商户", rewards: ["stream_lapel_mic", "laptop_4"] },
  Hotel_01: { title: "德拉玛艺术酒店", size: "中型商户", rewards: ["cigar_humidor"] },
  Jewelry_01: { title: "奥罗维斯珠宝", size: "中型商户", rewards: ["coral_bracelet", "ring_5", "earrings_2"] },
  GasStation: { title: "阳光州际加油站", size: "中型商户", rewards: ["alcohol_1", "car_device_2", "car_parts_5", "boat_nitrous_system"] },
  StripClub_01: { title: "九号霓虹夜总会", size: "大型商户", rewards: ["cash_1", "gold_casino_chips"] },
  WeaponShop_02: { title: "鳄鱼湾枪械行", size: "中型商户", rewards: ["rifle_ammo_1", "suppressor_sleeve", "rc556_mk3", "weapon_trinket_3"] },
  Cafe_02: { title: "海洋晨报咖啡馆", size: "小型商户", rewards: ["alcohol_3", "alcohol_1"] },
  Cafe_01: { title: "美洲豹烘焙咖啡", size: "小型商户", rewards: ["alcohol_3", "alcohol_1"] },
  EquipShop_02: { title: "大沼泽户外战术", size: "小型商户", rewards: ["equipment_2", "carbon_recon_drone"] },
  MiniMarket_02: { title: "索尔街角杂货铺", size: "小型商户", rewards: ["alcohol_3", "alcohol_1"] },
  Pharmacy_01: { title: "梅西十字药房", size: "小型商户", rewards: ["artisan_aroma_oil", "pharma_tools_4", "vial_5"] },
  Cottage_03: { title: "芙蓉巷平顶屋", size: "建筑物", rewards: ["miabay_postcards", "drugs_1"] },
  PoliceStation: { title: "大都会海湾警署", size: "建筑物", rewards: ["cash_1", "drugs_1", "rc556_mk3"] },
  Cottage_05: { title: "老椰林海螺木屋", size: "建筑物", rewards: ["comics_3", "journal_5"] },
  Cottage_02: { title: "维斯卡珊瑚庄园", size: "建筑物", rewards: ["comics_3", "journal_5"] },
  Cottage_01: { title: "星湾海景公馆", size: "建筑物", rewards: ["comics_3", "journal_5"] },
});

/** 优先核对顺序：覆盖大/中/小/建筑物四档（按源码存在且 Miami zone 可命中）。 */
export const PREFERRED_BUILDING_ROOTS = Object.freeze([
  "Bank", "ElectronicsStore", "Cafe_02", "Cottage_03",
  "Gallery", "GrandHotel", "PoliceStation", "EquipShop_02",
  "Jewelry_01", "Hotel_01", "Cafe_01", "ElectronicStore_02",
  "MiniMarket_02", "Pharmacy_01", "GasStation", "StripClub_01", "WeaponShop_02", "Cottage_05",
]);

/** 读运行时 building zones（含 id/name/type/buildingId/infoRoot）。 */
export async function readBuildingZones(page) {
  return page.evaluate(() => {
    const loc = window.__game?.loc;
    const zones = Array.isArray(loc?.def?.zones) ? loc.def.zones : [];
    return zones.filter((z) => z && z.kind === "building").map((z) => ({
      id: String(z.id ?? ""),
      name: String(z.name ?? ""),
      type: String(z.type ?? ""),
      buildingId: z.buildingId ?? null,
      infoRoot: z.infoRoot ?? null,
    }));
  }).catch(() => []);
}

/** 将当前地图状态里的干净建筑标记与运行时 zones / mapBuildings 预期表匹配，按偏好返回候选列表。 */
export function pickBuildingCandidates(state, zones, { excludeIds = [] } = {}) {
  if (!state?.frameRect || !Array.isArray(zones)) return [];
  const fr = state.frameRect;
  const margin = 6;
  const byId = new Map(zones.map((z) => [z.id, z]));
  const out = [];
  for (const m of state.markers || []) {
    if (!m.building || excludeIds.includes(m.id)) continue;
    if (m.hidden || m.lvHidden || m.decluttered || !m.topmost || !m.rect) continue;
    const r = m.rect;
    if (!(r.cx >= fr.x + margin && r.cx <= fr.right - margin && r.cy >= fr.y + margin && r.cy <= fr.bottom - margin)) continue;
    const zoneId = String(m.id || "").replace(/^zone:/, "");
    const zone = byId.get(zoneId);
    if (!zone) continue;
    const root = zone.infoRoot || zone.name;
    const expected = MAP_BUILDINGS_EXPECTED[root];
    if (!expected) continue;
    out.push({
      markerId: m.id, zone, root, expected, rect: r, ariaLabel: m.ariaLabel || "",
      onBorder: Boolean(m.onBorder),
      pref: PREFERRED_BUILDING_ROOTS.includes(root) ? PREFERRED_BUILDING_ROOTS.indexOf(root) : 900,
      dist: Math.hypot(r.cx - (fr.x + fr.w / 2), r.cy - (fr.y + fr.h / 2)),
    });
  }
  out.sort((a, b) => (a.pref - b.pref) || (a.onBorder === b.onBorder ? 0 : a.onBorder ? 1 : -1) || (a.dist - b.dist));
  return out;
}

/** 读当前玩家身份（ui-shared/mapInfoData.ts:180-203 applyIdentityToInfo：police 清奖励、civilian 加提示；只读）。 */
export async function readPlayerIdentity(page) {
  return page.evaluate(() => {
    const g = window.__game;
    const id = g?.p?.identity ?? g?.link?.g?.p?.identity ?? null;
    return typeof id === "string" ? id : null;
  }).catch(() => null);
}

/**
 * 将信息卡字段与 mapBuildings 预期逐项核对；返回差异列表（trial 只单独记录，不当原版资料）。
 * 身份口径按源码 applyIdentityToInfo：police 会清空 rewards，按 0 条核对并记录 identity。
 */
export function diffCardAgainstExpected(card, expected, { zone = null, identity = null } = {}) {
  const errs = [];
  if (!card) return ["信息卡未打开"];
  const title = String(card.title || "");
  if (title !== expected.title) errs.push(`标题=${title} 期望=${expected.title}`);
  if (zone && zone.name && title && title !== zone.name) errs.push(`标题=${title} 与运行时 zone.name=${zone.name} 不一致`);
  const size = String(card.size || "");
  if (size !== expected.size) errs.push(`规模=${size} 期望=${expected.size}`);
  const notice = String(card.notice || "");
  const zeroLootCleared = notice.includes("无室内可搜刮物资");
  const rewards = Array.isArray(card.rewards) ? card.rewards : [];
  const policeCleared = identity === "police";
  const expectedCount = policeCleared || zeroLootCleared ? 0 : expected.rewards.length;
  if (expectedCount > 0) {
    const header = String(card.rewardsHeader || "");
    if (!header.includes("可以找到")) errs.push(`奖励区标题=${header || "空"} 期望含「可以找到：」`);
    if (rewards.length !== expectedCount) errs.push(`奖励数量=${rewards.length} 期望=${expectedCount}（${expected.rewards.join(",")}）`);
    if (rewards.some((r) => !String(r || "").trim())) errs.push("奖励项存在空名称");
  } else if (rewards.length !== 0) {
    errs.push(`${policeCleared ? "警察身份按源码清空" : "无室内物资时"}奖励应为 0，实际=${rewards.length}`);
  }
  return errs;
}

/** 探测地图坐标点上的最上层 marker / 卡片信息（用于重叠点击记录）。 */
export async function probeMapPoint(page, x, y) {
  return page.evaluate((pt) => {
    const el = document.elementFromPoint(pt.x, pt.y);
    if (!el) return { ok: false, reason: "no-element" };
    const marker = el.closest?.(".rn-pc-cm-marker") ?? null;
    const inCard = Boolean(el.closest?.(".rn-pc-cm-info-card"));
    return {
      ok: true,
      tag: el.tagName,
      className: String(el.className || "").slice(0, 60),
      markerId: marker?.dataset?.markerId ?? null,
      markerBuilding: marker?.dataset?.bldg === "1",
      markerAria: marker?.getAttribute?.("aria-label") ?? null,
      inCard,
      inFrame: Boolean(el.closest?.(".rn-pc-cm-frame")),
    };
  }, { x: Math.round(x), y: Math.round(y) }).catch(() => ({ ok: false, reason: "eval-error" }));
}

/** 在指定坐标点真实鼠标点击（guard.act keepPanels），用于建筑重叠处点击。 */
export async function clickMapPoint(page, x, y, { testInfo = null } = {}) {
  try {
    await guardAct(page, async () => {
      await page.mouse.click(Math.round(x), Math.round(y));
    }, { keepPanels: true, allowPromptMenu: true, aliveProbe: false, testInfo, reason: "ROW-178-click-point" });
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: `guard-act-failed:${String(error?.message ?? error).slice(0, 140)}` };
  }
}

/** 真实按 Esc 关闭信息卡（guard.act keepPanels）；等待 cardOpen=false。 */
export async function closeInfoCardByEsc(page, { testInfo = null, timeoutMs = 5000 } = {}) {
  try {
    await guardAct(page, async () => {
      await page.keyboard.press("Escape");
    }, { keepPanels: true, allowPromptMenu: true, aliveProbe: false, testInfo, reason: "ROW-178-esc-close-card" });
  } catch (error) {
    return { ok: false, reason: `guard-act-failed:${String(error?.message ?? error).slice(0, 140)}`, state: await readCityMapState(page) };
  }
  const hit = await pollUntil(() => readCityMapState(page), (s) => Boolean(s && !s.cardOpen && !s.selectedMarkerId), {
    timeoutMs, pollMs: 180, label: "ROW-178-esc-close", log: false,
  });
  const state = hit.value ?? (await readCityMapState(page));
  return { ok: Boolean(hit.ok && state && !state.cardOpen), state, reason: hit.ok ? null : "card-still-open" };
}

/** 用滚轮把局部地图调到目标归一化缩放（真实 wheel；按当前 norm 方向逐步滚动，最多 maxWheels 次）。 */
export async function zoomLocalToTargetNorm(page, { targetNorm = 0.42, anchor = null, maxWheels = 8, testInfo = null } = {}) {
  const st0 = await readCityMapState(page);
  if (!st0?.rootVis) return { ok: false, reason: "map-not-visible", state: st0 };
  if (st0.zoom?.norm !== null && st0.zoom?.norm !== undefined && Math.abs(st0.zoom.norm - targetNorm) <= 0.06) {
    return { ok: true, already: true, state: st0, wheels: 0 };
  }
  const fr = st0.frameRect;
  if (!fr) return { ok: false, reason: "no-frame-rect", state: st0 };
  const ax = anchor && Number.isFinite(anchor.cx) ? anchor.cx : fr.x + fr.w / 2;
  const ay = anchor && Number.isFinite(anchor.cy) ? anchor.cy : fr.y + fr.h / 2;
  let wheels = 0;
  try {
    await guardAct(page, async () => {
      await page.mouse.move(ax, ay);
      for (let i = 0; i < maxWheels; i += 1) {
        const cur = await readCityMapState(page);
        const n = cur?.zoom?.norm;
        if (n === null || n === undefined) break;
        if (Math.abs(n - targetNorm) <= 0.06) break;
        const delta = n < targetNorm ? -120 : 120;
        await page.mouse.wheel(0, delta);
        wheels += 1;
        await page.waitForTimeout(80);
      }
    }, { keepPanels: true, allowPromptMenu: true, aliveProbe: false, testInfo, reason: "ROW-178-zoom-target" });
  } catch (error) {
    return { ok: false, reason: `guard-act-failed:${String(error?.message ?? error).slice(0, 140)}`, state: st0, wheels };
  }
  const state = await readCityMapState(page);
  const n = state?.zoom?.norm;
  const ok = Boolean(state?.rootVis && n !== null && n !== undefined && Math.abs(n - targetNorm) <= 0.11);
  return { ok, wheels, anchor: { x: Math.round(ax), y: Math.round(ay) }, state, reason: ok ? null : `zoom-not-target(norm=${n ?? "unknown"})` };
}

/** 扫描当前地图可见建筑标记两两 rect 交集，返回重叠区域候选点（spec 再用 elementFromPoint 验证命中 marker）。 */
export function findOverlapPoints(state) {
  const list = (state?.markers || []).filter((m) => m.building && !m.hidden && !m.lvHidden && !m.decluttered && m.rect);
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      const a = list[i].rect;
      const b = list[j].rect;
      const x1 = Math.max(a.x, b.x);
      const y1 = Math.max(a.y, b.y);
      const x2 = Math.min(a.right, b.right);
      const y2 = Math.min(a.bottom, b.bottom);
      if (x2 - x1 < 2 || y2 - y1 < 2) continue;
      out.push({
        ids: [list[i].id, list[j].id],
        labels: [list[i].ariaLabel, list[j].ariaLabel],
        x: Math.round((x1 + x2) / 2),
        y: Math.round((y1 + y2) / 2),
        w: Math.round(x2 - x1),
        h: Math.round(y2 - y1),
      });
    }
  }
  out.sort((a, b) => (b.w * b.h) - (a.w * a.h));
  return out;
}

/** 关闭当前地图信息卡（若打开）：优先 Esc（真实输入），供多建筑核对时清卡；返回关闭后状态。 */
export async function closeInfoCardIfOpen(page, { testInfo = null } = {}) {
  const st = await readCityMapState(page);
  if (!st?.cardOpen) return { ok: true, already: true, state: st };
  return closeInfoCardByEsc(page, { testInfo });
}
