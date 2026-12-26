/**
 * b11-dev-b11-02：ROW-457（RN-1127-0201/0202/0204 程序化货物与战利品显示）独占能力 flow（DEV-B11-02）。
 *
 * 产品源码（D:\codes\redname，只读）：
 *   - col_uncommon 货物：`core/data/cargo.ts:41-45` cargoAppearanceId（collection_reward_cargo_10..17 → col_uncommon）；
 *     `render/sceneProps.ts:30-35,225-261` CARGO_SPEC 含 COLLECTION_PARCEL(col_uncommon)，cloneSceneCargo/loadCargoDisplay 返回
 *     `scene-cargo:col_uncommon` 并 markCargoSource(tpl, "skinlab-procedural")；`render/actors.ts:4614-4636` setCrate 挂 person.cargoMount(CargoParent)；
 *     `render/groundCargo.ts` GroundCargoView `placed()/rootOf()`（测试接口）显示地面 kind:"cargo" 模型，root.name=groundCargo:<id>。
 *   - 获取 col_uncommon 的产品路径（无 cargo GM）：GM `rent1` 租地（若尚无地块/房屋）→ GM `grantSupply("camp1",{only:"collection_reward_cargo_10"})`
 *     （`core/systems/gmSupplies.ts:116-160` campManifest tier1 含 col_upgrade_1 → 收录 tab1 收藏单 → reward collection_reward_cargo_10 source=cargo；
 *     `storeExchangeCargo` 入据点走私船坞库存）→ `enterScene(settlementId)`（`net/realmClient.ts:317` st\d+ → settlement 场景）→
 *     站在 salescenter 交互点按 E 打开 `#ui .panel[data-panel="salescenter"]`（`ui/panels/baseSales.ts:189-200`；`base-sales-view` 内 station-board
 *     瓦片 `button.rn-pc-station-tile[data-tile="stock:collection_reward_cargo_10"]`，`station-board/index.ts:150`；检查器动作按钮
 *     `button.rn-pc-station-btn[data-action-id="carry"]` 调 `base.exchangeTake {sell:false}` → liftBaseCargo 搬起读条 → ch.cargo=id）。
 *   - 城市货物/散件：`core/systems/city/index.ts:1475-1535` city_cargo 拿取 ch.cargo=id；city_scatter 拿取直接入包（无手持模型）；
 *     `render/miami/interactions.ts:1093-1055,2705-2760` city_scatter 的显示模型：`hasProcItemModel(reward)` → `reward/<id>` → `loadProcItemModel(id)`
 *     （节点名 proc-item/fna-item/static-item:<id>）；否则 REWARD_DISPLAY → loot/<key> / generic_item。MiamiInteractionView `sites` WeakMap
 *     （interactions.ts:3277-3288 Site.root）保存每个交互点渲染根节点（flows 只读其节点名/签名）。
 *   - 战利品模型冲突记录：`core/data/lootDisplay.ts` 注释称钥匙/解码器走 GENERIC_LOOT_KEY，但 `miami/interactions.ts:1029-1046` 在
 *     `hasProcItemModel(d.reward)` 为真时优先 `reward/<reward>`，而 `render/procItems/ids.ts` 含 key_* / room_key_* / safekey_* / decoder_* 共 354 件模型；
 *     因此当前源码迈阿密散件显示专用程序化物品模型而非通用深灰包裹（旧 CSV 预期过期，记录 src 说明）。
 *
 * 只读：仅读取渲染视图测试接口与 DOM/运行时产品状态；GM 仅 setup（rent1 / camp1 only 物资），不改产品规则。
 */
import { pollUntil } from "./poll.mjs";
import { readMaskState } from "./mask.mjs";
import { gmGrantSupply, gmRunCommand, reenterSceneForClaim } from "./gm.mjs";
import { enterScene } from "./scene.mjs";
import { prepareCityLootStand, pressInteractE } from "./loot-interact.mjs";
import { ensureCriminal } from "./mask.mjs";
import { listCityLootTargets } from "./loot-interact.mjs";

export const COL_UNCOMMON_REWARD_CARGO = "collection_reward_cargo_10";
export const COL_UNCOMMON_APPEARANCE = "col_uncommon";

/** 读场景/身份/地块/库存等运行时状态（只读）。 */
export function readWorldState(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const p = g?.p ?? null;
    const l = g?.loc ?? null;
    const plotId = p?.onlineHomestead?.plotId ?? g?.s?.sys?.world?.playerPlotId ?? g?.world?.playerPlotId ?? null;
    const m = typeof plotId === "string" ? plotId.match(/^st[0-9]+/) : null;
    let buildings = 0;
    for (const base of [p?.onlineHomestead?.base, g?.s?.sys?.base]) {
      if (!base) continue;
      if (Array.isArray(base.buildings)) buildings += base.buildings.length;
      if (base.plots && typeof base.plots === "object") {
        for (const k of Object.keys(base.plots)) {
          const entry = base.plots[k];
          if (Array.isArray(entry?.buildings)) buildings += entry.buildings.length;
        }
      }
    }
    return {
      locId: l?.def?.id ?? null, locKind: l?.def?.kind ?? null,
      identity: p?.identity ?? null,
      playerCargo: l?.player?.cargo ?? null,
      playerId: l?.player?.id ?? null,
      plotId, settlementId: m ? m[0] : null, buildings,
    };
  }).catch(() => null);
}

/** 读 groundCargo / 玩家手持 crate 的只读显示快照（节点名/网格数/材质色/挂点/位置朝向）。 */
export function readDisplayState(page) {
  return page.evaluate(() => {
    const view = window.__view ?? null;
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const loc = g?.loc ?? null;
    const ch = loc?.player ?? null;
    const sigOf = (root) => {
      if (!root) return null;
      const names = [];
      const colors = [];
      let meshCount = 0;
      try {
        root.traverse((o) => {
          if (names.length < 64) names.push(String(o.name || ""));
          if (o.isMesh) {
            meshCount += 1;
            const mats = Array.isArray(o.material) ? o.material : [o.material];
            for (const m of mats) {
              const hex = m?.color?.getHexString?.();
              if (hex) colors.push(hex);
            }
          }
        });
      } catch { /* ignore */ }
      const uniqColors = [...new Set(colors)].sort();
      const cleanNames = names.filter(Boolean);
      return {
        name: String(root.name || ""), meshCount, colors: uniqColors, names: cleanNames.slice(0, 24),
        hasFallback: /fallback|whitebox|placeholder/i.test(String(root.name || "")) || cleanNames.some((n) => /fallback|whitebox/i.test(n)),
        hasFallbackColor: uniqColors.includes("6f5841") || uniqColors.includes("3b3f44"),
        signature: `${root.name || ""}|${meshCount}|${uniqColors.join(",")}|${cleanNames.join(",")}`,
      };
    };
    const withPose = (root) => {
      if (!root) return null;
      const out = sigOf(root);
      out.position = { x: Number(root.position?.x), y: Number(root.position?.y), z: Number(root.position?.z) };
      out.rotationY = Number(root.rotation?.y ?? 0);
      return out;
    };
    const groundView = view?.groundCargo ?? null;
    const ground = [];
    if (groundView?.placed) {
      const map = groundView.placed() || {};
      for (const [id, rec] of Object.entries(map)) {
        const root = typeof groundView.rootOf === "function" ? groundView.rootOf(id) : null;
        const model = root?.children?.[0] ?? null;
        ground.push({
          id, cargo: rec?.cargo ?? null, source: rec?.source ?? null,
          root: withPose(root), model: { ...withPose(model), source: model?.userData?.cargoDisplaySource ?? null },
          yaw: Number(root?.rotation?.y ?? 0),
        });
      }
    }
    let hand = null;
    try {
      const actors = view?.actors ?? null;
      const vis = actors?.chars && typeof actors.chars.get === "function" ? actors.chars.get(ch) : null;
      if (vis) {
        const crate = vis.crate ?? null;
        const mount = vis.person?.cargoMount ?? null;
        hand = {
          cargoId: vis.cargoId ?? null,
          crate: crate ? { ...withPose(crate), source: crate?.userData?.cargoDisplaySource ?? null } : null,
          crateParentName: crate?.parent?.name ?? null,
          crateParentIsCargoMount: Boolean(crate && mount && crate.parent === mount),
          cargoMountName: mount?.name ?? null,
          throwId: vis.throwId ?? null,
          throwProp: withPose(vis.throwProp ?? null),
        };
      }
    } catch (e) {
      hand = { error: String(e?.message ?? e) };
    }
    return {
      locId: loc?.def?.id ?? null, locKind: loc?.def?.kind ?? null,
      playerId: ch?.id ?? null, playerCargo: ch?.cargo ?? null,
      ground: { placed: ground },
      hand,
    };
  }).catch(() => null);
}

/** 读迈阿密交互点渲染节点（Site.root 或默认 PROP_INSTANCES 合批模板 + idle 实例批）的只读节点信息。 */
export function readMiamiSiteDisplay(page, interId) {
  return page.evaluate((id) => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const loc = g?.loc ?? null;
    const list = !loc ? [] : (typeof loc.interById?.values === "function" ? [...loc.interById.values()] : (loc.inter ?? []));
    const it = typeof loc?.getInter === "function" ? loc.getInter(id) : list.find((x) => x?.id === id);
    if (!it) return { ok: false, reason: "inter-not-found", id };
    const view = window.__view?.cityFixtures ?? null;
    let site = null;
    try {
      site = view?.sites && typeof view.sites.get === "function" ? view.sites.get(it) : null;
    } catch { site = null; }
    const root = site?.root ?? null;
    // 当前产品 PROP_INSTANCES 默认开启（render/miami/interactions.ts:1774,3777）：静置件走 PropIdleInstancer
    // 合批，visit() 只在 submit() 返回 remainder 时挂 Site.root（interactions.ts:5714,5757-5765）。
    // 可见散件通常 root=null，由 batches.props(id) 的 idle 实例 + Site.rendered.model 模板出图。
    const rec = view?.batches?.props?.get?.(id) ?? null;
    const template = site?.rendered?.model ?? site?.displayed?.model ?? null;
    const batched = !root && template && rec?.state === "idle" && (rec?.slots?.length ?? 0) > 0
      && rec?.tags?.modelKey === site?.key;
    const signatureRoot = root ?? (batched ? template : null);
    if (!signatureRoot) return {
      ok: false, reason: "site-root-not-ready", id, kind: it.kind ?? null, reward: it.data?.reward ?? null,
      siteKey: site?.key ?? null, batchState: rec?.state ?? null, batchModelKey: rec?.tags?.modelKey ?? null,
      batchSlots: rec?.slots?.length ?? 0,
    };
    const names = [];
    const colors = [];
    let meshCount = 0;
    try {
      signatureRoot.traverse((o) => {
        if (names.length < 80) names.push(String(o.name || ""));
        if (o.isMesh) {
          meshCount += 1;
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          for (const m of mats) {
            const hex = m?.color?.getHexString?.();
            if (hex) colors.push(hex);
          }
        }
      });
    } catch { /* ignore */ }
    const cleanNames = names.filter(Boolean);
    return {
      ok: true, id, kind: it.kind ?? null, label: it.label ?? null,
      reward: it.data?.reward ?? null, prop: it.data?.prop ?? null,
      rootName: String(signatureRoot.name || ""), meshCount,
      siteKey: site?.key ?? null, displaySource: root ? "site-root" : "instanced-template",
      batchState: rec?.state ?? null, batchModelKey: rec?.tags?.modelKey ?? null, batchSlots: rec?.slots?.length ?? 0,
      modelNames: cleanNames.slice(0, 24),
      hasProcItemModelName: cleanNames.some((n) => /^(proc-item|fna-item|static-item):/.test(n)),
      hasGenericParcelName: cleanNames.some((n) => /generic_item|genericLoot/i.test(n)),
      hasFallback: /fallback|whitebox|placeholder/i.test(String(signatureRoot.name || "")) || cleanNames.some((n) => /fallback|whitebox|placeholder/i.test(n)),
      rotationY: root ? Number(root.rotation?.y ?? 0) : Number(site?.yaw ?? 0),
      rotationX: root ? Number(root.rotation?.x ?? 0) : 0,
      rotationZ: root ? Number(root.rotation?.z ?? 0) : 0,
      position: root
        ? { x: Number(root.position?.x), y: Number(root.position?.y), z: Number(root.position?.z) }
        : { x: Number(rec?.pose?.elements?.[12]), y: Number(rec?.pose?.elements?.[13]), z: Number(rec?.pose?.elements?.[14]) },
      siteYaw: Number.isFinite(Number(it.yaw)) ? Number(it.yaw) : null,
      colors: [...new Set(colors)].sort().slice(0, 16),
    };
  }, interId).catch(() => ({ ok: false, reason: "eval-error", id: interId }));
}

/** 读基地结算：rent1（必要时）→ camp1 only 给 col_uncommon 到自有据点走私船坞库存 → 进入据点 → 站 salescenter 打开面板。 */
export async function prepareSettlementCargo(page, { summary = null, testInfo = null, reason = "ROW-457" } = {}) {
  const out = { ok: false, stage: "init", reason: null, gm: [], settlementId: null, target: null, method: null, receipt: null };
  let ws = await readWorldState(page);
  if (!ws) return { ...out, stage: "world", reason: "world-state-unreadable" };
  if (!ws.settlementId || !ws.buildings) {
    const rent = await gmRunCommand(page, "rent1").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    out.gm.push({ action: "GM rent1", ok: rent?.ok === true, data: rent?.data ?? null, error: rent?.error ?? null });
    if (!rent?.ok) {
      const prep = await gmRunCommand(page, "base_prepare_rentals").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      out.gm.push({ action: "GM base_prepare_rentals", ok: prep?.ok === true, data: prep?.data ?? null, error: prep?.error ?? null });
      const rent2 = await gmRunCommand(page, "rent1").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      out.gm.push({ action: "GM rent1 retry", ok: rent2?.ok === true, data: rent2?.data ?? null, error: rent2?.error ?? null });
    }
    ws = await readWorldState(page);
    if (!ws?.settlementId) {
      const re = await reenterSceneForClaim(page, { locId: ws?.locId ?? null, timeoutMs: 60_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      out.gm.push({ action: "reenterSceneForClaim 同步租赁", ok: re.ok === true, reason: re.reason ?? null, locId: re.locId ?? null });
      ws = await readWorldState(page);
    }
  }
  if (!ws?.settlementId) { out.stage = "plot"; out.reason = `no-settlement(plotId=${ws?.plotId ?? "null"} buildings=${ws?.buildings ?? 0})`; out.ws = ws; if (summary) summary.gm.push(...out.gm); return out; }
  out.settlementId = ws.settlementId;
  const grant = await gmGrantSupply(page, "camp1", { only: COL_UNCOMMON_REWARD_CARGO }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  const receipt = grant?.data ?? null;
  const line = Array.isArray(receipt?.lines) ? receipt.lines.find((x) => x?.id === COL_UNCOMMON_REWARD_CARGO) : null;
  out.receipt = receipt;
  out.gm.push({ action: `GM grantSupply camp1:only:${COL_UNCOMMON_REWARD_CARGO}`, ok: grant?.ok === true, error: grant?.error ?? null, line: line ?? null, depotId: receipt?.depotId ?? null, depot: receipt?.depot ?? null });
  if (summary) summary.gm.push(...out.gm);
  if (!grant?.ok || !line || Number(line.given ?? 0) < 1) {
    out.stage = "grant"; out.reason = `grant-failed(${grant?.error ?? "no-line"}; line=${JSON.stringify(line ?? null)})`;
    return out;
  }
  const enter = await enterScene(page, ws.settlementId, { force: true, why: `${reason}:settlement`, testInfo, travelTimeoutMs: 120_000 });
  if (!enter.ok) { out.stage = "enter"; out.reason = `enter-settlement:${enter.reason ?? "failed"}`; return out; }
  const inLoc = await pollUntil(async () => readWorldState(page), (s) => Boolean(s && s.locKind === "settlement" && s.locId === `settlement:${ws.settlementId}`), {
    timeoutMs: 12_000, pollMs: 200, label: `${reason}:settlement-ready`, log: false,
  });
  if (!inLoc.ok) { out.stage = "settlement"; out.reason = `settlement-not-ready(loc=${(await readWorldState(page))?.locId ?? "null"})`; return out; }
  const crim = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!crim.ok) { out.stage = "identity"; out.reason = `ensureCriminal-failed:${crim.reason ?? crim.method ?? "unknown"}`; return out; }
  const target = await page.evaluate(() => {
    const l = window.__game?.loc;
    const list = l?.interById && typeof l.interById.values === "function" ? [...l.interById.values()] : (l?.inter ?? []);
    const it = list.find((x) => x?.kind === "salescenter" && x?.enabled !== false && x?.hidden !== true);
    return it ? { id: it.id, kind: it.kind, label: it.label ?? null, x: Number(it.x), z: Number(it.z), y: Number(it.yOffset ?? it.y ?? l?.player?.y ?? 0.2), data: it.data ?? null } : null;
  }).catch(() => null);
  if (!target) { out.stage = "salescenter"; out.reason = "salescenter-inter-not-found"; return out; }
  out.target = target;
  const prep = await prepareCityLootStand(page, target, { distance: 1.6, requireMenu: false, timeoutMs: 6_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!prep.ok) { out.stage = "stand"; out.reason = `${prep.reason ?? "stand-failed"}`; out.prep = prep; return out; }
  // 按 E 打开走私船坞面板；失败时产品面板 API 兜底（仍校验真实面板渲染）
  await pressInteractE(page, { testInfo, reason: `${reason}:salescenter-open` }).catch(() => null);
  let panel = await pollUntil(() => page.evaluate(() => {
    const p = document.querySelector('#ui .panel[data-panel="salescenter"]');
    const v = p?.querySelector('[data-rn-component="base-sales-view"]');
    return { panel: Boolean(p && p.getClientRects().length > 0), view: Boolean(v) };
  }).catch(() => null), (x) => Boolean(x?.panel && x?.view), { timeoutMs: 4_000, pollMs: 130, label: `${reason}:sales-panel`, log: false });
  out.method = "E";
  if (!panel.ok) {
    await page.evaluate((sid) => {
      try { window.__panels?.open?.("salescenter", { settlement: sid }); return { ok: true }; } catch (e) { return { ok: false, error: String(e?.message ?? e) }; }
    }, ws.settlementId).catch(() => undefined);
    panel = await pollUntil(() => page.evaluate(() => {
      const p = document.querySelector('#ui .panel[data-panel="salescenter"]');
      const v = p?.querySelector('[data-rn-component="base-sales-view"]');
      return { panel: Boolean(p && p.getClientRects().length > 0), view: Boolean(v) };
    }).catch(() => null), (x) => Boolean(x?.panel && x?.view), { timeoutMs: 4_000, pollMs: 150, label: `${reason}:sales-panel-api`, log: false });
    out.method = "panel-api";
  }
  if (!panel.ok) { out.stage = "panel"; out.reason = "salescenter-panel-not-ready"; return out; }
  out.ok = true; out.stage = "panel-open";
  return out;
}

/** 在已打开的走私船坞面板点击 stock:collection_reward_cargo_10 瓦片 → 检查器「搬出」→ 等 ch.cargo 到位。 */
export async function takeExchangeCargoViaPanel(page, { cargoId = COL_UNCOMMON_REWARD_CARGO, testInfo = null, reason = "ROW-457" } = {}) {
  const sel = `#ui .panel[data-panel="salescenter"] button.rn-pc-station-tile[data-tile="stock:${cargoId}"]`;
  const tile = page.locator(sel).first();
  const tileExists = await tile.count().catch(() => 0);
  if (!tileExists) {
    const tiles = await page.evaluate(() => {
      return [...document.querySelectorAll('#ui .panel[data-panel="salescenter"] button.rn-pc-station-tile[data-tile]')]
        .map((b) => b.dataset.tile || "").slice(0, 30);
    }).catch(() => []);
    return { ok: false, stage: "tile", reason: `stock-tile-missing:${cargoId}`, tiles };
  }
  await tile.click({ timeout: 3_000 }).catch(() => undefined);
  const carry = page.locator('#ui .panel[data-panel="salescenter"] button.rn-pc-station-btn[data-action-id="carry"]').first();
  const carryReady = await pollUntil(async () => {
    return { count: await carry.count().catch(() => 0), disabled: await carry.isDisabled().catch(() => true), text: await carry.innerText().catch(() => "") };
  }, (x) => x.count > 0 && x.disabled === false, { timeoutMs: 3_000, pollMs: 120, label: `${reason}:carry-btn`, log: false });
  if (!carryReady.ok) {
    return { ok: false, stage: "carry-button", reason: `carry-unavailable:${JSON.stringify(carryReady.last ?? null)}` };
  }
  await carry.click({ timeout: 3_000 }).catch(() => undefined);
  const held = await pollUntil(() => readWorldState(page), (s) => Boolean(s && s.playerCargo === cargoId), {
    timeoutMs: 8_000, pollMs: 150, label: `${reason}:cargo-taken`, log: false,
  });
  return { ok: held.ok, stage: held.ok ? "taken" : "pickup", reason: held.ok ? null : `cargo-not-in-hand:${JSON.stringify(held.last?.playerCargo ?? null)}`, tilesFound: true };
}

/** 关闭走私船坞面板与 ESC 菜单。 */
export async function closeSalesPanel(page) {
  const isOpen = () => page.evaluate(() => {
    const p = document.querySelector('#ui .panel[data-panel="salescenter"]');
    return Boolean(p && p.getClientRects().length > 0);
  }).catch(() => false);
  if (!(await isOpen())) return { ok: true };
  await page.keyboard.press("Escape").catch(() => undefined);
  let closed = await pollUntil(isOpen, (v) => v === false, { timeoutMs: 2_000, pollMs: 120, label: "sales-panel-close", log: false });
  if (!closed.ok) {
    await page.evaluate(() => { try { window.__panels?.close?.("salescenter"); } catch { /* ignore */ } }).catch(() => undefined);
    closed = await pollUntil(isOpen, (v) => v === false, { timeoutMs: 2_000, pollMs: 120, label: "sales-panel-close-api", log: false });
  }
  return { ok: !(await isOpen()) };
}

/** 枚举可用城市散件候选（带奖励且未消费在 spec 中过滤）。 */
export async function listScatterCandidates(page, { excludeCash = true, limit = 20 } = {}) {
  const list = await listCityLootTargets(page, ["city_scatter"]);
  return (list ?? []).filter((t) => t.enabled !== false && !t.hidden && t.looted !== true && t.reward
    && (!excludeCash || t.reward !== "cash_1")).slice(0, limit);
}

export default {
  COL_UNCOMMON_REWARD_CARGO, COL_UNCOMMON_APPEARANCE,
  readWorldState, readDisplayState, readMiamiSiteDisplay,
  prepareSettlementCargo, takeExchangeCargoViaPanel, closeSalesPanel, listScatterCandidates,
};
