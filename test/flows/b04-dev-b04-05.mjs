/**
 * b04-dev-b04-05（ROW-220）专属 flow：迈阿密警局前台「拉美西斯」名称/菜单读取 + 前台入职免费巡警编排。
 *
 * 产品依据（D:/codes/redname @ e33eb722bb，只读）：
 * - 前台交互：core/systems/police/index.ts:2432-2503 registerInteraction("policedesk")（title=c.it.label）；拉美西斯点位
 *   core/locations/miami-gameplay.gen.json（kind=policedesk, id=policedesk, label="拉美西斯", zone="police"）。
 * - 菜单：core/data/police.ts:239-249 DESK_ROWS；police/index.ts:2525-2584 deskOptions（duty 未 blocked 时文字「开始执勤」，
 *   done 非警察→openPanel("policeEquip")）。
 * - 入职：police/index.ts:2773-2830 joinPolice/startDuty（ownEquip/ownInv 备份、outfit/issueKit/issuePatrolCar、identity=police）；
 *   data/police.ts:291-340 PATROL_STAGES；ui/panels/policeEquip.ts:178-310 + police-equip-view DOM。
 *
 * 复用 b04-dev-b04-01.mjs 的只读状态/面板/前台原语；本模块只做 ROW-220 专属编排：
 *   readPoliceDeskInfo（live policedesk inter 列表与 label）
 *   runDeskDutyJoin（读菜单 duty→产品选择→等 policeEquip→读列/确认→真实点击 confirm→等 identity=police/shift.preset
 *   与配车实体同步）
 */
import {
  readPoliceState, readDeskMenu, actDeskOption, readEquipPanel, waitEquipPanel, waitPanel,
  clickEquipColumn, clickEquipConfirm, waitPoliceState, expectedLoadout, equipMatchesGear, kitDiff,
} from "./b04-dev-b04-01.mjs";

/** 读取当前场景 live 的 policedesk 交互点（id/label/坐标/半径）与玩家距离。 */
export async function readPoliceDeskInfo(page) {
  try {
    const raw = await page.evaluate(() => {
      const root = window.__game;
      const g = root?.link?.g ?? root;
      const loc = g?.loc ?? null;
      const ch = loc?.player ?? null;
      if (!loc || !ch) return { ok: false, reason: "no-scene" };
      const list = Array.isArray(loc.inter) ? loc.inter : [];
      const desks = list
        .filter((it) => it && it.kind === "policedesk" && it.enabled !== false && it.hidden !== true)
        .map((it) => ({
          id: String(it.id ?? ""), kind: String(it.kind ?? ""), label: String(it.label ?? ""),
          x: Number(it.x), z: Number(it.z), y: Number(it.y ?? it.yOffset ?? 0), radius: Number(it.radius ?? 2.8),
          dist: Math.round(Math.hypot(Number(it.x) - Number(ch.x), Number(it.z) - Number(ch.z)) * 10) / 10,
        }));
      return { ok: true, locId: loc.def?.id ?? null, locKind: loc.def?.kind ?? null, locName: loc.def?.name ?? null, desks };
    });
    if (!raw?.ok) return { ok: false, reason: raw?.reason ?? "eval-failed", desks: [] };
    return { ...raw, desk: raw.desks.find((d) => d.enabled !== false) ?? raw.desks[0] ?? null };
  } catch (err) {
    return { ok: false, reason: `eval-error:${String(err?.message ?? err).slice(0, 120)}`, desks: [] };
  }
}

/**
 * 前台「开始执勤」→ policeEquip → 免费巡警确认编排（ROW-220 单行链路）。
 * 返回每步观测（菜单 duty 选项/面板初始与 picked 后快照/点击/落库状态/装备 kit 与配车对比）与 ok/reason。
 * 不 preskip：失败原因区分 input / state 由调用方决定 skip 或失败断言。
 */
export async function runDeskDutyJoin(page, { deskId, preset = "patrol", onEquipPanel = null, timeoutMs = 15_000 } = {}) {
  const out = { ok: false, stage: "menu", reason: null, preset };
  const menu = await readDeskMenu(page, deskId);
  out.menu = { ok: menu.ok, title: menu.title ?? "", options: menu.options ?? [] };
  const duty = (menu.options ?? []).find((o) => o.id === "duty") ?? null;
  out.duty = duty;
  if (!duty) { out.reason = "duty-option-missing"; return out; }
  if (String(duty.blocked ?? "").trim()) { out.reason = `duty-blocked:${duty.blocked}`; return out; }
  if (!String(duty.text ?? "").includes("开始执勤")) { out.reason = `duty-text:${duty.text}`; return out; }

  out.stage = "open";
  const openAct = await actDeskOption(page, deskId, "duty");
  out.openAct = { ok: openAct.ok ?? null, ack: openAct.ack ?? null, errorText: openAct.errorText ?? null, reason: openAct.reason ?? null };
  const panelWait = await waitPanel(page, "policeEquip", { visible: true, timeoutMs: 6_000 });
  let panel = await readEquipPanel(page);
  out.panelWait = { ok: panelWait.ok, ms: panelWait.ms ?? null };
  if (!panelWait.ok || !panel.panelVisible) {
    out.reason = "equip-panel-not-open";
    return out;
  }
  if (typeof onEquipPanel === "function") await onEquipPanel(panel).catch(() => undefined);

  out.stage = "panel";
  let col = panel.columns.find((c) => c.preset === preset) ?? null;
  out.colInitial = col;
  let pickAct = null;
  if (col && col.state === "ready" && !col.picked) {
    pickAct = await clickEquipColumn(page, preset);
    const picked = await waitEquipPanel(page, (p) => Boolean(p.columns.find((c) => c.preset === preset)?.picked), { timeoutMs: 3_500, label: `b04-220-picked-${preset}` });
    if (picked.ok) panel = picked.panel;
    out.pick = { ok: pickAct?.ok === true, reason: pickAct?.reason ?? null, waited: picked.ok };
    if (!picked.ok) { out.reason = "preset-not-picked"; out.panel = panel; return out; }
  }
  out.panel = panel;
  col = panel.columns.find((c) => c.preset === preset) ?? null;
  out.col = col;
  if (!col) { out.reason = `preset-column-missing:${preset}`; return out; }
  if (col.state === "blocked") { out.reason = `preset-blocked:${col.reason ?? ""}`; return out; }
  if (!panel.confirm?.visible || panel.confirm?.disabled === true) { out.reason = `confirm-not-ready:${panel.confirm?.reason ?? ""}`; return out; }

  out.stage = "confirm";
  const clickConfirm = await clickEquipConfirm(page);
  out.confirmClick = { ok: clickConfirm.ok === true, reason: clickConfirm.reason ?? null };
  if (!clickConfirm.ok) { out.reason = `confirm-click-failed:${clickConfirm.reason ?? "unknown"}`; return out; }

  out.stage = "land";
  const landed = await waitPoliceState(page, (s) => s.identity === "police" && s.police?.shift?.preset === preset, {
    timeoutMs, pollMs: 200, label: "b04-220-join-landed",
  });
  let st = landed.state ?? (await readPoliceState(page));
  out.landed = landed.ok === true;
  // `you` 中的执勤档案可能先于场景载具实体到达；短暂等待配车实体同步，避免客户端跨包竞态误判。
  const expectedCar = expectedLoadout(preset, 0)?.car ?? null;
  if (landed.ok && expectedCar) {
    const carWait = await waitPoliceState(page, (s) => {
      const carId = s?.police?.shift?.car ?? null;
      const carEnt = (s?.policeVehicles ?? []).find((v) => v.id === carId) ?? null;
      return Boolean(carId !== null && s?.shiftCarDefId === expectedCar && carEnt && carEnt.defId === expectedCar && carEnt.owner === 'police');
    }, { timeoutMs: Math.min(timeoutMs, 5_000), pollMs: 120, label: 'b04-220-join-vehicle' });
    out.vehicleWait = { ok: carWait.ok, ms: carWait.ms ?? null };
    st = carWait.state ?? st;
  }
  out.state = st;
  const stage = Number.isFinite(Number(st?.police?.shift?.stage)) ? Number(st.police.shift.stage) : 0;
  const expected = expectedLoadout(preset, stage);
  out.stageIndex = stage;
  out.expected = expected;
  out.equipCmp = equipMatchesGear(st?.equip, expected?.gear ?? {});
  out.kitCmp = kitDiff(st?.invCounts, expected?.kit ?? {});
  const carId = st?.police?.shift?.car ?? null;
  const carEnt = (st?.policeVehicles ?? []).find((v) => v.id === carId) ?? null;
  out.carId = carId;
  out.carEnt = carEnt;
  out.vehicleOk = Boolean(carId !== null && st?.shiftCarDefId === expected?.car && carEnt && carEnt.defId === expected?.car && carEnt.owner === "police");
  if (!landed.ok) {
    out.reason = `join-not-landed(identity=${st?.identity ?? "无"} preset=${st?.police?.shift?.preset ?? "无"})`;
    return out;
  }
  out.ok = true;
  out.stage = "done";
  out.reason = null;
  return out;
}
