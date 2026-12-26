/**
 * g5-dev-g5-04：ROW-314（执勤后HUD显示巡警身份）专属能力 flow（DEV-G5-04 独占）。
 *
 * 产品源码（D:\codes\redname @ 47d35716ec，只读）：
 *   - 开始执勤（产品路径）：`core/systems/police/index.ts:2432-2503`（registerInteraction("policedesk")，title=c.it.label）、`:2525-2584 deskOptions`
 *     （duty 未 blocked 文案「开始执勤」）、`:2773-2830 joinPolice/startDuty`（保存 ownEquip/ownInv、整套替换、setIdentity("police")、配车）；
 *     `ui/panels/policeEquip.ts`（装备面板）；既有 flow `b02-dev-b02-11#preparePoliceDeskMenu` + `b04-dev-b04-05#runDeskDutyJoin`。
 *   - HUD 身份：`ui/hudStatus.ts:43-62`（IDENTITY_BUFF.police={label:"警察", icon:"icons:Cop_Buff"} → buildSelfMetaPills tank tone=police）；
 *     `ui-components/web/hud/vitals/index.ts:100-160`（`.rn-pc-vitals-pill.is-police`、`.rn-pc-vitals-pill-icon`(img src)、`.rn-pc-vitals-pill-text`）；
 *     执勤底栏 `ui/policeOrderHud.ts:72-97`（`.hud-police-order` / `[data-rn-component="police-order-hud"]`）。
 *   - Tab 身份：`core/data/controls.ts:102 menu.inventory=Tab` → `ui/panels/inventory.ts:682-735` 背包面板（只渲染背包格，不渲染身份栏文案；
 *     身份权威读 g.p.identity + shift + HUD 角色胶囊，口径同 ROW-189 `b02-dev-b02-09#readIdentityHudSnapshot`）。
 *   - ESC 菜单：`ui/panels/escMenu.ts:49-115`（联机 accountMenu=true：authority/land online=false →「暂未开放」；其余 skins/mall/shipments/party/clan/mail/codex/settings/exit 可用）；
 *     视图 `ui-components/web/navigation/esc-menu-view/index.ts`；既有 `b09-dev-b09-06#openEscMenuByKey/readEscMenuDetailed`。
 *
 * 约束：只读产品状态/DOM；输入走真实 Tab/ESC 与产品前台菜单；清理优先产品结束执勤，兜底 GM switchIdentity 回基线；不写死坐标；不记录凭据。
 */
import { pollUntil } from "./poll.mjs";
import { readPoliceState, cleanupPoliceDuty, closePanel, clearSalaryChestViaDesk, pressTabOnDutyObserve } from "./b04-dev-b04-01.mjs";
import { runDeskDutyJoin } from "./b04-dev-b04-05.mjs";
import { preparePoliceDeskMenu } from "./b02-dev-b02-11.mjs";
import { readIdentityHudSnapshot, openTabInventory, closeTabInventory } from "./b02-dev-b02-09.mjs";
import { readEscMenuDetailed, openEscMenuByKey, closeAllVisiblePanels } from "./b09-dev-b09-06.mjs";
import { gmIdentity } from "./gm.mjs";
import { waitPoliceState } from "./b04-dev-b04-01.mjs";

export const POLICE_ESC_EXPECTED_IDS = ["authority", "skins", "mall", "shipments", "land", "party", "clan", "mail", "codex", "worldMap", "settings", "exit"];
// 2026-12-19 源码复核：escMenu.ts:179-203 buildExtraActions 在局内（g.loc 存在，执勤巡警必有 loc）追加「返回州地图」id=worldMap；
// ui-shared/sceneExit.ts:31-46 worldMapReturnReason：city 场景返回「请从城市出口或地图边缘撤离」→ 该行置灰；
// escMenu.ts:88-98 其余 11 项（含 realmWorldMap 放行的 authority/land）在执勤巡警非被捕态均可用，无其它置灰项。
export const POLICE_ESC_EXPECTED_DISABLED = [{ id: "worldMap", reasonIncludes: "请从城市出口或地图边缘撤离" }];
export const POLICE_ESC_EXPECTED_ENABLED = ["authority", "skins", "mall", "shipments", "land", "party", "clan", "mail", "codex", "settings", "exit"];

/** 读 HUD 警用身份标识（vitals 角色胶囊 is-police/文案/图标 + 执勤底栏 + 权威 identity/shift）。 */
export function readPoliceHudBadge(page) {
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
    const loc = g?.loc ?? null;
    const p = g?.p ?? null;
    const ps = g?.s?.sys?.police ?? g?.seat?.sys?.police ?? null;
    const shift = ps?.shift ?? null;
    const vitals = document.querySelector('[data-rn-component="vitals"]');
    const pillEls = vitals ? [...vitals.querySelectorAll(".rn-pc-vitals-pill")] : [];
    const pills = pillEls.map((el) => {
      const img = el.querySelector(".rn-pc-vitals-pill-icon");
      const textEl = el.querySelector(".rn-pc-vitals-pill-text");
      return {
        text: tx(textEl), visible: vis(el), isPolice: el.classList.contains("is-police"),
        iconSrc: img ? String(img.getAttribute("src") || "") : "",
        iconVisible: vis(img),
      };
    });
    const rolePill = pills.find((x) => x.isPolice) ?? pills.find((x) => /普通游客|特区市民|红名劫匪|红名选手|海湾巡警|巡警|警察/.test(x.text)) ?? null;
    const po = document.querySelector('[data-rn-component="police-order-hud"]');
    const poWrap = document.querySelector(".hud-police-order");
    return {
      ok: Boolean(g && loc && p),
      locId: loc?.def?.id ?? null,
      locKind: loc?.def?.kind ?? null,
      identity: p?.identity ?? null,
      shift: shift ? { preset: shift.preset ?? null, stage: Number.isFinite(Number(shift.stage)) ? Number(shift.stage) : null, car: shift.car ?? null, earnings: Number.isFinite(Number(shift.earnings)) ? Number(shift.earnings) : null } : null,
      hudPresent: Boolean(vitals && vis(vitals)),
      pills,
      rolePill,
      policeOrderHud: {
        present: Boolean(po),
        visible: vis(po),
        wrapperPresent: Boolean(poWrap),
        wrapperVisible: vis(poWrap),
        wrapperHiddenAttr: poWrap ? poWrap.hidden === true : null,
        text: tx(po).slice(0, 120),
      },
      panels: [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel),
    };
  }).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 140), identity: null, pills: [], rolePill: null, policeOrderHud: { present: false, visible: false }, panels: [] }));
}

/**
 * 确保进入「执勤巡警」身份：已执勤复用；civilian → 若此前执勤把奖励留在罚没箱（产品源码 core/systems/police/index.ts:248-258
 * roleChangeBlock：policeSalaryValue>0 时 joinPoliceBlock 返回「请先领完执勤奖励」，duty 被 blocked），先经前台产品领薪清零，
 * 再真实前台「开始执勤」→ 装备面板确认（patrol）；其余 state/input 失败返回原因。
 */
export async function ensureOnDutyPolice(page, { testInfo = null, reason = "ROW-314" } = {}) {
  const out = { ok: false, stage: "state", reason: null, joined: false, joinedAlready: false, desk: null, join: null, before: null, state: null };
  const st0 = await readPoliceState(page);
  if (!st0.ok) { out.reason = "police-state-unreadable"; return out; }
  out.before = { identity: st0.identity ?? null, preset: st0.police?.shift?.preset ?? null, hasShift: Boolean(st0.police?.shift), locId: st0.locId ?? null, salaryValue: Number(st0.police?.salaryValue ?? 0) || 0 };
  if (st0.identity === "police" && st0.police?.shift?.preset) {
    out.ok = true; out.joinedAlready = true; out.stage = "done"; out.state = st0; return out;
  }
  if (st0.identity !== "civilian" || st0.police?.shift) {
    out.reason = `baseline-not-civilian(identity=${st0.identity ?? "无"} shift=${st0.police?.shift ? "有" : "无"})`;
    return out;
  }
  const prep = await preparePoliceDeskMenu(page, { testInfo, reason });
  out.desk = prep?.desk ? { id: prep.desk.id ?? null, label: prep.desk.label ?? null } : null;
  if (!prep?.ok || !prep?.desk?.id) {
    out.stage = "input";
    out.reason = `desk-menu-not-ready:${prep?.reason ?? "unknown"}`;
    out.prep = { ok: prep?.ok === true, reason: prep?.reason ?? null, tried: (prep?.tried ?? []).slice(-2) };
    return out;
  }
  let deskId = prep.desk.id;
  const dutyOpt = () => ((prep?.menu?.options ?? []).find((o) => o.id === "duty") ?? null);
  const chestBlocked = () => String(dutyOpt()?.blocked ?? "").includes("请先领完执勤奖励");
  const salaryDue = Number(st0.police?.salaryValue ?? 0) > 0;
  out.salary = { dueBefore: salaryDue, cleared: false, reason: null, after: null };
  if (salaryDue || chestBlocked()) {
    const cleared = await clearSalaryChestViaDesk(page, { deskId, testInfo }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 160) }));
    const afterVal = Number(cleared?.after?.police?.salaryValue ?? -1);
    out.salary = { dueBefore: salaryDue, cleared: cleared?.ok === true && afterVal === 0, reason: cleared?.reason ?? null, after: Number.isFinite(afterVal) ? afterVal : null, loops: cleared?.loops ?? [] };
    if (!out.salary.cleared) {
      out.stage = "state";
      out.reason = `salary-chest-clear-failed:${out.salary.reason ?? JSON.stringify(out.salary.loops ?? []).slice(0, 120)}`;
      return out;
    }
    const prep2 = await preparePoliceDeskMenu(page, { testInfo, reason: `${reason}-after-clear` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 160) }));
    out.desk = prep2?.desk ? { id: prep2.desk.id ?? null, label: prep2.desk.label ?? null } : out.desk;
    if (!prep2?.ok || !prep2?.desk?.id) {
      out.stage = "input";
      out.reason = `desk-menu-not-ready-after-salary-clear:${prep2?.reason ?? "unknown"}`;
      return out;
    }
    deskId = prep2.desk.id;
  }
  const join = await runDeskDutyJoin(page, { deskId, preset: "patrol", timeoutMs: 15_000 }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 160) }));
  out.join = { ok: join.ok === true, stage: join.stage ?? null, reason: join.reason ?? null, duty: join.duty ?? null, pick: join.pick ?? null, confirmClick: join.confirmClick ?? null, landed: join.landed === true };
  if (!join.ok) {
    out.stage = join.stage === "land" ? "state" : "input";
    out.reason = `desk-join-failed:${join.stage ?? "?"}:${join.reason ?? "unknown"}`;
    return out;
  }
  const st1 = await readPoliceState(page);
  out.state = st1;
  out.joined = true;
  out.ok = st1.ok && st1.identity === "police" && st1.police?.shift?.preset === "patrol";
  out.stage = out.ok ? "done" : "state";
  out.reason = out.ok ? null : `join-not-landed(identity=${st1.identity ?? "无"} preset=${st1.police?.shift?.preset ?? "无"})`;
  return out;
}

/**
 * 执勤中真实按 Tab 并读身份（产品源码口径）：
 *   core/systems/playerBagAccess.ts:36-56 bagOpenBlock(police)=NOTICE.bagRestricted「个人物品取用受限」；
 *   ui/panels/inventory.ts:682-694 渲染时 locked→toast(locked,"warn")+close()，背包界面不驻留（同 ROW-229/ROW-219 口径）。
 * 故本函数采样 Tab 后 toast/面板（pressTabOnDutyObserve）并读权威 identity + HUD 角色胶囊；inventory 不应打开。
 */
export async function readPoliceInventoryIdentity(page, { testInfo = null, onOpen = null } = {}) {
  const tab = await pressTabOnDutyObserve(page, { testInfo, reason: "ROW-314-tab" });
  const snap = await readIdentityHudSnapshot(page);
  const invEl = page.locator('#ui .panel[data-panel="inventory"]').first();
  const invVisible = (await invEl.count().catch(() => 0)) > 0 && (await invEl.isVisible().catch(() => false));
  let invText = "";
  if (invVisible) invText = await invEl.innerText().then((t) => String(t ?? "").replace(/\s+/g, " ").trim().slice(0, 260)).catch(() => "");
  if (typeof onOpen === "function") await onOpen({ snap, invVisible, invText, tab }).catch(() => undefined);
  const close = await closeTabInventory(page, { testInfo, reason: "ROW-314-tab-close" });
  return {
    ok: tab.ok === true,
    openMs: null,
    openPanels: snap?.panels ?? [],
    identity: snap?.identity ?? null,
    hudPills: snap?.hudPills ?? [],
    hudRolePill: snap?.hudRolePill ?? null,
    restrictedToast: tab.restrictedToast ?? null,
    inventory: {
      panelVisible: invVisible,
      transientSeen: tab.inventorySeenTransient === true,
      textExcerpt: invText,
      hasIdentityWording: /身份|巡警|警察|执勤/.test(invText),
      bodyKeepsPill: Boolean(snap?.hudRolePill),
      panelAbsent: invVisible === false,
    },
    closed: close.ok === true,
  };
}

/** 真实 ESC 打开菜单并读条目（联机规则核对由调用方/spec）。 */
export async function readPoliceEscMenu(page, { timeoutMs = 4_000, maxTries = 5 } = {}) {
  const open = await openEscMenuByKey(page, { timeoutMs, maxTries });
  if (!open.ok) return { ok: false, reason: open.reason ?? "esc-menu-not-open", tries: open.tries, state: open.state ?? null };
  const st = open.state ?? await readEscMenuDetailed(page);
  const entries = (st.all ?? []).map((e) => ({ id: e.id, label: e.label, disabled: e.disabled, reason: e.reason, visible: e.visible }));
  return { ok: true, method: open.method, tries: open.tries, state: st, entries, ids: entries.map((e) => e.id) };
}

/** 收尾恢复：产品结束执勤（前台或命令）→ 仍非基线则 GM 切回 identityBefore；回读记录 shift 残留。 */
export async function restorePoliceBaseline(page, { deskId = null, identityBefore = "civilian", testInfo = null } = {}) {
  const out = { ok: false, cleanup: null, gm: null, after: null, reason: null };
  const target = identityBefore || "civilian";
  const cleanup = await cleanupPoliceDuty(page, { testInfo, deskId, reason: "ROW-314-cleanup" }).catch((e) => ({ error: String(e?.message ?? e).slice(0, 160) }));
  out.cleanup = { endShift: cleanup?.endShift ?? null, identity: cleanup?.identity ?? null, notes: cleanup?.notes ?? null, error: cleanup?.error ?? null };
  let st = await readPoliceState(page);
  if (st.ok && (st.identity !== target || st.police?.shift)) {
    const gm = await gmIdentity(page, target).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 160) }));
    out.gm = { ok: gm?.ok !== false, error: gm?.error ?? null };
    await waitPoliceState(page, (s) => s.identity === target, { timeoutMs: 8_000, pollMs: 200, label: "ROW-314-gm-identity" }).catch(() => null);
    st = await readPoliceState(page);
  }
  out.after = st.ok ? { identity: st.identity ?? null, shift: st.police?.shift ?? null, preset: st.police?.shift?.preset ?? null } : null;
  out.ok = Boolean(st.ok && st.identity === target && !st.police?.shift);
  out.reason = out.ok ? null : `baseline-not-restored(identity=${st.identity ?? "无"} shift=${st.police?.shift ? "有" : "无"})`;
  return out;
}

export default {
  POLICE_ESC_EXPECTED_IDS,
  POLICE_ESC_EXPECTED_DISABLED,
  POLICE_ESC_EXPECTED_ENABLED,
  readPoliceHudBadge,
  ensureOnDutyPolice,
  readPoliceInventoryIdentity,
  readPoliceEscMenu,
  restorePoliceBaseline,
};
