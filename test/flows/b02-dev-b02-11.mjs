/**
 * b02-dev-b02-11（ROW-191 / RN-1127-0199）专属 flow：
 *   迈阿密海滨特区（roam）警局前台「拉美西斯」policedesk 真实互动（运行时定位 + 产品菜单模型读取 + 真实 E 交互一次）
 *   + 免费诊所源码口径扫描（全量 inter/zone 扫描：roam 无 clinic 交互点、无诊所 zone，医院仅不可进地标）。
 *
 * 产品事实（D:/codes/redname @ e33eb722bb，只读）：
 * - Miami interaction 全量枚举（core/locations/miami-gameplay.gen.json）：kind=policedesk 仅 1 条
 *   {id:"policedesk", x:509.2, z:831.25, label:"拉美西斯", zone:"police", shape:"npc"}；无任何 clinic 记录；
 *   zones 中 police=name「大都会海湾警署」{kind:"building",type:"police"}。
 * - 警局前台交互：core/systems/police/index.ts:2432-2503 registerInteraction("policedesk", menu title=c.it.label「拉美西斯」，
 *   options 来自 deskOptions + DESK_ROWS（core/data/police.ts:239-245：duty 开始执勤/结束执勤、equip 选择装备(仅巡警)、
 *   salary 领取薪酬、stash 警徽库(平民)、speak 交谈）；done: duty→openPanel("policeEquip")/policeDuty，
 *   salary→openBox，stash→openPanel("policedesk")，speak→openPanel("dialogue")。
 * - 免费诊所不存在于迈阿密：clinic 交互只由 lootybay.ts:599-605（旧 city 场景 `city_clinic`，非联机州服目的地）
 *   与旧 motel.ts:38-47（即时治疗读条，无面板）注册；miamiBuildings.ts:145「不可进医院地标（不挂免费诊所与室外安保补点）」；
 *   mapBuildings.ts:349-353 医院说明「暂不提供城内诊所治疗，重伤撤退请回旅馆休整」；
 *   motelV2.ts 正式火烈鸟礁构建无 clinic；travel.ts:192 只注册 motel 与据点，city 不可达。
 */
import { pollUntil } from "./poll.mjs";
import {
  readInteractable, faceWithPrompt,
} from "./stand.mjs";
import { readLootMenu, waitLootMenu, prepareCityLootStand } from "./loot-interact.mjs";
import { readWorldMenuState } from "./multi-option.mjs";
import { preparePoliceStationSpot } from "./b00-dev-b00-07.mjs";
import { act } from "./guard.mjs";
import { closePanelSafe } from "./b01-dev-b01-12.mjs";
import { closePanels } from "./identity.mjs";

function summarizeMenu(menu) {
  if (!menu) return null;
  const opts = (menu.options ?? menu.model?.options ?? []).map((o) => ({
    id: String(o.id ?? ""), text: String(o.text ?? ""),
    blocked: o.blocked ?? null, missingTool: o.missingTool === true, hold: o.hold === true,
  }));
  return {
    title: menu.title ?? menu.modelTitle ?? menu.model?.title ?? null,
    modelTitle: menu.modelTitle ?? menu.model?.title ?? null,
    domTitle: menu.domTitle ?? menu.dom?.title ?? null,
    visible: menu.visible === true,
    modelReady: menu.modelReady === true,
    options: opts,
    optionIds: opts.map((o) => o.id),
    optionTexts: opts.map((o) => o.text),
  };
}

/** 读当前世界菜单/面板/toast 状态（只读产品 DOM 与运行态）。 */
export async function readPoliceInteractionState(page) {
  const raw = await page.evaluate(() => {
    const tx = (el) => String(el?.innerText || el?.textContent || "").replace(/\s+/g, " ").trim();
    const vis = (el) => Boolean(el && el.getClientRects().length > 0 && !el.hidden);
    const panels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset?.panel ?? "");
    const toasts = [...document.querySelectorAll(".hud-toasts *, .hud-toast, .toast")].map(tx).filter(Boolean).slice(-6);
    const liveMenu = window.__loop?.input?.interaction ?? window.__loop?.hud?.interaction?.menu ?? null;
    const menu = liveMenu && Array.isArray(liveMenu.options) ? {
      id: liveMenu.id ?? null, title: liveMenu.title ?? null,
      options: liveMenu.options.map((o) => ({ id: o.id ?? null, text: o.text ?? null, blocked: o.blocked ?? null, hold: o.hold === true })),
    } : null;
    const g = window.__game;
    const l = g?.loc;
    const pl = l?.player;
    return {
      locId: l?.def?.id ?? null,
      locName: l?.def?.name ?? null,
      identity: g?.p?.identity ?? null,
      panels, toasts, menu,
      action: pl?.action ? { kind: pl.action.kind ?? null, label: pl.action.label ?? null } : null,
      x: pl ? Number(pl.x) : null, z: pl ? Number(pl.z) : null, y: pl ? Number(pl.y) : null,
    };
  }).catch(() => null);
  if (!raw) return null;
  const productMenu = await readWorldMenuState(page).catch(() => null);
  return { ...raw, productMenu: productMenu ? { ok: productMenu.ok === true, open: productMenu.open === true, id: productMenu.id ?? null, title: productMenu.title ?? null, optionCount: productMenu.options?.length ?? 0 } : null };
}

/** 全量扫描 Miami 交互点与 zone（只读）：诊所相关计数、policedesk 列表、医院/诊所 zone、片区名。 */
export async function scanMiamiServices(page) {
  const raw = await page.evaluate(() => {
    const g = window.__game;
    const l = g?.loc;
    const def = l?.def;
    if (!l || !def) return { ok: false, reason: "no-scene" };
    const seen = new Set();
    const all = [];
    const push = (it) => {
      if (!it || !it.id || seen.has(it.id)) return;
      seen.add(it.id);
      all.push(it);
    };
    for (const it of (Array.isArray(def.inter) ? def.inter : [])) push(it);
    for (const it of (Array.isArray(l.inter) ? l.inter : [])) push(it);
    if (l.interById && typeof l.interById.values === "function") {
      for (const it of l.interById.values()) push(it);
    }
    const kinds = {};
    for (const it of all) {
      const k = String(it.kind ?? "?");
      kinds[k] = (kinds[k] ?? 0) + 1;
    }
    const pick = (it) => ({
      id: String(it.id ?? ""), kind: String(it.kind ?? ""), label: it.label ?? null, zone: it.zone ?? null,
      enabled: it.enabled !== false, hidden: it.hidden === true,
      x: Number(it.x), z: Number(it.z),
      y: Number.isFinite(Number(it.y)) ? Number(it.y) : (Number.isFinite(Number(it.yOffset)) ? Number(it.yOffset) : null),
      radius: Number.isFinite(Number(it.radius)) ? Number(it.radius) : 2.8,
    });
    const clinics = all.filter((it) => it.kind === "clinic" || /clinic/i.test(String(it.id ?? ""))).map(pick);
    const clinicByLabel = all.filter((it) => /诊所|clinic|medical|doctor|治疗/i.test(`${it.label ?? ""} ${it.id ?? ""}`)).map(pick);
    const policeDesks = all.filter((it) => it.kind === "policedesk").map(pick);
    const zones = Array.isArray(def.zones) ? def.zones : [];
    const zonePick = (z) => ({ id: String(z.id ?? ""), name: z.name ?? null, type: z.type ?? null, kind: z.kind ?? null });
    const zonesClinic = zones.filter((z) => /诊所|clinic/i.test(`${z.name ?? ""} ${z.id ?? ""} ${z.type ?? ""}`)).map(zonePick);
    const zonesHospital = zones.filter((z) => /医院|hospital/i.test(`${z.name ?? ""} ${z.id ?? ""} ${z.type ?? ""}`)).map(zonePick);
    const zonesPolice = zones.filter((z) => z.type === "police" || /警署|警局|police/i.test(`${z.name ?? ""} ${z.id ?? ""}`)).map(zonePick);
    const mapDistricts = Array.isArray(def.mapDistricts) ? def.mapDistricts.map((d) => String(d?.name ?? "")).filter(Boolean) : [];
    return {
      ok: true, locId: def.id ?? null, locName: def.name ?? null, locKind: def.kind ?? null,
      interTotal: all.length, kinds, clinics, clinicByLabel, policeDesks,
      zonesClinic, zonesHospital, zonesPolice, mapDistricts,
      counts: { clinics: clinics.length, clinicByLabel: clinicByLabel.length, policeDesks: policeDesks.length, zonesClinic: zonesClinic.length, zonesHospital: zonesHospital.length },
      source: { mapDistricts: "core/locations/miami-gameplay.gen.json mapDistricts", inter: "def.inter + live inter（按 id 去重）" },
    };
  }).catch((err) => ({ ok: false, reason: `eval-error:${String(err?.message ?? err).slice(0, 120)}` }));
  return raw;
}

/**
 * 定位 policedesk 并等产品世界菜单就绪：
 *   ① preparePoliceStationSpot（policedesk resolveStand + 警局 zone 回读）→ faceWithPrompt(isFacingOk=readLootMenu modelReady) → waitLootMenu；
 *   ② 失败回退 prepareCityLootStand（computeStand+tpToPoint+faceWithPrompt+readLootMenu）。
 */
export async function preparePoliceDeskMenu(page, { testInfo = null, reason = "ROW-191-police" } = {}) {
  const scan = await scanMiamiServices(page);
  if (!scan?.ok) return { ok: false, reason: "scan-failed", scan, tried: [] };
  const desk = (scan.policeDesks ?? []).find((d) => d.enabled !== false && d.hidden !== true) ?? scan.policeDesks?.[0] ?? null;
  if (!desk) return { ok: false, reason: "no-policedesk", scan, tried: [{ stage: "scan", reason: "policedesk-missing", interTotal: scan.interTotal }] };
  const tried = [];
  // ① 复用 B00-07 警局站位（policedesk resolveStand + zone 校验，失败回退 police zone 网格 TP）
  const spot = await preparePoliceStationSpot(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  if (spot?.ok) {
    const target = (await readInteractable(page, desk.id)) ?? { id: desk.id, label: desk.label ?? "拉美西斯", x: desk.x, z: desk.z, radius: desk.radius };
    const face = await faceWithPrompt(page, target, {
      timeoutMs: 5_000,
      isFacingOk: async () => {
        const m = await readLootMenu(page, desk.id).catch(() => null);
        return Boolean(m?.modelReady && (m.options?.length > 0));
      },
    }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
    const menuWait = face.ok
      ? await waitLootMenu(page, desk.id, (m) => Boolean(m.options && m.options.length > 0), { timeoutMs: 5_000, pollMs: 150 }).catch(() => ({ ok: false, menu: null }))
      : { ok: false, menu: await readLootMenu(page, desk.id).catch(() => null) };
    const menu = summarizeMenu(menuWait.menu);
    if (face.ok && menuWait.ok && menu?.modelReady) {
      return { ok: true, desk, stand: { via: spot.via ?? "preparePoliceStationSpot", zone: spot.zone ?? null }, menu, source: "preparePoliceStationSpot", tried };
    }
    tried.push({ via: "preparePoliceStationSpot", ok: false, face: face.ok === true, faceReason: face.reason ?? null, menuOk: menuWait.ok === true, menuTitle: menu?.title ?? null });
  } else {
    tried.push({ via: "preparePoliceStationSpot", ok: false, reason: spot?.reason ?? "fail" });
  }
  // ② 回退 prepareCityLootStand（computeStand + TP + faceWithPrompt + menu 轮询）
  const prepared = await prepareCityLootStand(page, desk, {
    distance: 1.3, requireMenu: true,
    menuPredicate: (m) => Boolean(m.options && m.options.length > 0),
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  if (prepared.ok) {
    return {
      ok: true, desk, stand: { via: "prepareCityLootStand", point: prepared.stand ?? null },
      menu: summarizeMenu(prepared.menu), source: "prepareCityLootStand", tried,
    };
  }
  tried.push({ via: "prepareCityLootStand", ok: false, reason: prepared.reason ?? "fail", stand: prepared.stand ?? null });
  return {
    ok: false, desk, reason: prepared.reason ?? spot?.reason ?? "menu-not-ready", tried,
    menu: summarizeMenu(await readLootMenu(page, desk.id).catch(() => null)),
    state: await readPoliceInteractionState(page),
  };
}

/** 对警局前台真实按 E 交互一次，等待面板/提示/菜单回执并返回前后状态。 */
export async function interactPoliceDeskOnce(page, { testInfo = null, reason = "ROW-191-e" } = {}) {
  const before = await readPoliceInteractionState(page);
  let pressed = false;
  let guardOk = false;
  let pressError = null;
  try {
    const res = await act(page, async () => { await page.keyboard.press("e"); }, {
      allowPromptMenu: true, aliveProbe: false, testInfo, reason,
    });
    pressed = true;
    guardOk = res.guard?.ok !== false;
  } catch (err) {
    pressError = String(err?.message ?? err).slice(0, 160);
  }
  const beforePanels = (before?.panels ?? []).join("|");
  const beforeToasts = (before?.toasts ?? []).length;
  let after = null;
  if (pressed) {
    const hit = await pollUntil(() => readPoliceInteractionState(page), (s) => {
      if (!s) return false;
      const p = (s.panels ?? []).join("|");
      const changedPanel = p !== beforePanels && (s.panels ?? []).length > 0;
      const newToast = (s.toasts ?? []).length > beforeToasts;
      const hasPanel = (s.panels ?? []).some((id) => /police|dialogue/i.test(String(id)));
      const hasAction = Boolean(s.action?.kind);
      return changedPanel || newToast || hasPanel || hasAction;
    }, { timeoutMs: 2_000, pollMs: 140, label: "police-desk-interact", log: false });
    after = hit.value ?? (await readPoliceInteractionState(page));
  } else {
    await page.waitForTimeout(300).catch(() => undefined);
    after = await readPoliceInteractionState(page);
  }
  const afterPanels = (after?.panels ?? []).join("|");
  const panelsChanged = afterPanels !== beforePanels;
  const newToasts = (after?.toasts ?? []).filter((t) => !(before?.toasts ?? []).includes(t));
  const menuStill = Boolean(after?.menu && Array.isArray(after.menu.options) && after.menu.options.length > 0)
    || after?.productMenu?.open === true;
  const responded = Boolean(pressed && (panelsChanged || newToasts.length > 0 || Boolean(after?.action?.kind) || menuStill));
  return {
    pressed, guardOk, pressError, responded,
    before: before ? { panels: before.panels, toasts: before.toasts, menuTitle: before.menu?.title ?? null, menuId: before.menu?.id ?? null, x: before.x, z: before.z } : null,
    after: after ? { panels: after.panels, toasts: after.toasts, action: after.action, menuTitle: after.menu?.title ?? null, menuId: after.menu?.id ?? null, productMenu: after.productMenu ?? null, x: after.x, z: after.z } : null,
    panelsChanged, newToasts, menuStill,
  };
}

/** 关闭警局相关面板（setup/cleanup 允许面板 API + Esc 兜底）。 */
export async function closePolicePanels(page) {
  const closed = [];
  for (const id of ["policeEquip", "policeDuty", "policedesk", "dialogue"]) {
    const r = await closePanelSafe(page, id).catch(() => ({ ok: false }));
    closed.push({ id, ok: r.ok !== false, via: r.via ?? null });
  }
  await closePanels(page).catch(() => undefined);
  return { closed };
}
