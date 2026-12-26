/**
 * DEV-G2-05 / ROW-255：非巡警开警车警笛被拒、电台听测记录、租车 HUD 名称。
 * 警车 id=`patrol`；CSV 思域 EK → rental。警笛 KeyQ 非 N。
 * 车辆名以产品运行时 `v.def.name` 为准，HUD 名从产品仪表盘结构锚点 `[data-rn-component="vehicle-dashboard"] .rn-pc-veh-name` 读取，不扫全页 innerText。
 */
export const PATROL_ID = "patrol";

export async function readVehicleHud(page) {
  return page.evaluate(() => {
    const g = window.__game;
    const pl = g?.loc?.player ?? null;
    const v = pl?.vehicle ?? null;
    const root = document.querySelector('[data-rn-component="vehicle-dashboard"]');
    const vis = (el) => Boolean(
      el
      && el.getClientRects().length > 0
      && !el.hidden
      && (typeof el.checkVisibility !== "function" || el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })),
    );
    const nameEl = root?.querySelector(".rn-pc-veh-name") ?? null;
    const speedEl = root?.querySelector(".rn-pc-veh-speed-num") ?? null;
    const speedText = String(speedEl?.textContent ?? "").replace(/[^\d.-]/g, "");
    const speedNum = speedText === "" ? null : Number(speedText);
    return {
      ok: Boolean(v?.def),
      visible: vis(root) && vis(nameEl),
      productName: v?.def?.name ?? null,
      productDefId: v?.def?.id ?? null,
      name: String(nameEl?.textContent ?? "").trim() || null,
      title: nameEl?.getAttribute("title") ?? null,
      speedKmh: Number.isFinite(speedNum) ? speedNum : null,
      source: "product-state+vehicle-dashboard",
    };
  }).catch(() => ({ ok: false, visible: false, productName: null, productDefId: null, name: null, title: null, speedKmh: null, source: "eval-error" }));
}
