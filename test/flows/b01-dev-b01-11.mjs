/**
 * b01-dev-b01-11：ROW-177（RN-1127-0372~0374）局部地图 DOM/信息卡/缩放/面板开关助手。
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
      }, { aliveProbe: false, testInfo, reason: "ROW-177-open-map" });
      const hit = await pollUntil(() => readCityMapState(page), (s) => Boolean(s?.panelMap && s.rootVis), {
        timeoutMs: 6000, pollMs: 180, label: "ROW-177-map-open", log: false,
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
      timeoutMs: 6000, pollMs: 180, label: "ROW-177-map-open-fallback", log: false,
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
    }, { keepPanels: true, allowPromptMenu: true, aliveProbe: false, testInfo, reason: `ROW-177-click-marker:${markerId}` });
  } catch (error) {
    return { ok: false, reason: `click-failed:${String(error?.message ?? error).slice(0, 140)}`, clickedId: markerId, state: await readCityMapState(page) };
  }
  const hit = await pollUntil(() => readCityMapState(page), (s) => Boolean(s?.cardOpen && s?.selectedMarkerId), {
    timeoutMs, pollMs: 180, label: `ROW-177-card-open:${markerId}`, log: false,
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
    }, { keepPanels: true, allowPromptMenu: true, aliveProbe: false, testInfo, reason: "ROW-177-click-blank" });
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
      for (let i = 0; i < 6; i += 1) {
        await page.mouse.wheel(0, delta);
        await page.waitForTimeout(80);
      }
    }, { keepPanels: true, allowPromptMenu: true, aliveProbe: false, testInfo, reason: `ROW-177-zoom-${direction}` });
  } catch (error) {
    return { ok: false, reason: `guard-act-failed:${String(error?.message ?? error).slice(0, 140)}`, state: st0 };
  }
  const hit = await pollUntil(() => readCityMapState(page), (s) => {
    if (!s?.rootVis) return false;
    const n = s.zoom?.norm;
    if (n === null || n === undefined) return false;
    return direction === "min" ? n <= 0.005 : n >= 0.995;
  }, { timeoutMs: 6000, pollMs: 180, label: `ROW-177-zoom-${direction}`, log: false });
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
  const info = await readRealmInfo(page);
  const lv = await leaveScene(page, { timeoutMs: 30_000 });
  if (!lv.ok) return { ok: false, reason: `leave:${lv.reason ?? "failed"}`, leave: lv, close };
  if (!info?.realm || !info?.epoch) return { ok: false, reason: "realm-info-missing", info };
  const url = mapUrlOf(page.url(), { realm: info.realm, epoch: info.epoch });
  await page.goto(url, { waitUntil: "domcontentloaded" }).catch(() => undefined);
  const ready = await waitForReady(page, { expect: "realm", timeoutMs: 90_000, stableMs: 500 });
  if (!ready.ok) return { ok: false, reason: `ready:${ready.reason ?? "timeout"}`, ready, url };
  const pend = await waitPendingClear(page, { testInfo, reason: "ROW-177-realm-map" }).catch((err) => ({ ok: false, reason: String(err?.message ?? err) }));
  if (!pend.ok) return { ok: false, reason: `pending:${pend.failureText ?? pend.reason ?? "timeout"}`, pend, url };
  let panelOpen = await pollUntil(() => readWorldState(page), (s) => Boolean(s?.realmRootVis && (s.panelIds || []).includes("map")), {
    timeoutMs: 8000, pollMs: 200, label: "ROW-177-realm-panel", log: false,
  });
  if (!panelOpen.ok) {
    await page.evaluate(() => { try { window.__panels?.open?.("map"); } catch { /* ignore */ } }).catch(() => undefined);
    panelOpen = await pollUntil(() => readWorldState(page), (s) => Boolean(s?.realmRootVis && (s.panelIds || []).includes("map")), {
      timeoutMs: 6000, pollMs: 200, label: "ROW-177-realm-panel-fallback", log: false,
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
  const hit = await pollUntil(() => readWorldState(page), (s) => s?.locId === "roam", { timeoutMs: 30_000, pollMs: 300, label: "ROW-177-return-roam", log: false });
  if (hit.ok) await waitPendingClear(page, { testInfo, reason: "ROW-177-return-roam" }).catch(() => undefined);
  return { ok: Boolean(hit.ok), state: hit.value ?? (await readWorldState(page)), reason: hit.ok ? null : "scene-not-roam" };
}
