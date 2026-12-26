/**
 * b11-dev-b11-05：ROW-460（RN-1127-0218 自动采集记录型 spec）独占只读采样 flow（DEV-B11-05）。
 *
 * 用途：把「显示资源抽查」里真正被多处复用的只读页面采集集中到一个 helper，
 *       spec 只在采样前后各调一次，避免把 DOM/节点签名散落到 spec（rn-spec-batch-upgrade S1/S2）。
 *       不做视觉通过判定、不改产品状态、不推断功能规则、不写像素判据。
 *
 * 产品源码（D:\codes\redname，只读）：
 *   - `game/src/render/locationView.ts:478,889,1608`（CampFurnitureView；`window.__view` 由 `main.ts:1554` 暴露）；
 *     `game/src/render/campFurniture.ts:646-655` `placed()` / `rootOf(key)` 测试接口。
 *   - `game/src/render/groundCargo.ts`（placed()/rootOf()）、`render/channelTools.ts`、`render/heistTools.ts`
 *     同类只读视图接口（见 `test/flows/b11-dev-b11-04.mjs#readDisplayState`）。
 *   - `game/src/ui-components/web/economy/market-trade-view/inventoryPane.ts:261-279`
 *     背包格 `[data-rn-inv-cell][data-slot]` 与 `img.rn-pc-mt-cell-img` 的 artSrc/onerror fallback。
 *   - `game/src/render/procItems/index.ts:96-108,200-236`、`render/sceneProps.ts:287-301`、
 *     `render/miami/interactions.ts:2813-2895`：显示失败/兜底的多级回退与 `console.warn`；
 *     本 flow 只记录节点名/网格数/材质色/兜底名，不把「有回退」直接判为渲染异常抛错。
 *
 * 只读：所有 page.evaluate 均为块体、只遍历产品视图测试接口与 DOM；GM/输入/截图/断言全在 spec。
 */
export const VIEW_KEYS = Object.freeze(["groundCargo", "channelTools", "heistTools", "campFurniture"]);

/** 采样产品渲染视图的摆件清单与节点签名（记录型，不判视觉通过）。 */
export function readDisplaySampling(page) {
  return page.evaluate((keys) => {
    const view = window.__view ?? null;
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const loc = g?.loc ?? null;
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
      const clean = names.filter(Boolean);
      return {
        name: String(root.name || ""), meshCount,
        names: clean.slice(0, 24), colors: [...new Set(colors)].sort().slice(0, 16),
        hasFallback: /fallback|whitebox|placeholder/i.test(String(root.name || "")) || clean.some((n) => /fallback|whitebox|placeholder/i.test(n)),
        hasGenericParcel: clean.some((n) => /generic_item|genericLoot/i.test(n)),
        hasProcItemModel: clean.some((n) => /^(proc-item|fna-item|static-item):/.test(n)),
        position: { x: Number(root.position?.x), y: Number(root.position?.y), z: Number(root.position?.z) },
        rotationY: Number(root.rotation?.y ?? 0),
      };
    };
    const views = {};
    const counts = {};
    const problems = [];
    for (const key of keys) {
      const v = view?.[key] ?? null;
      const entries = [];
      if (v && typeof v.placed === "function") {
        try {
          const raw = v.placed();
          const list = raw && typeof raw[Symbol.iterator] === "function" ? [...raw] : [];
          for (const rec of list) {
            const id = Array.isArray(rec) ? rec[0] : rec;
            const root = typeof v.rootOf === "function" ? v.rootOf(id) : (Array.isArray(rec) && rec[1]?.root) || null;
            entries.push({ id: String(id), item: Array.isArray(rec) ? (rec[1] ?? null) : null, root: sigOf(root) });
          }
        } catch (e) {
          problems.push(`${key}:placed:${String(e?.message ?? e).slice(0, 120)}`);
        }
      } else {
        problems.push(`${key}:view-unavailable`);
      }
      views[key] = { available: Boolean(v && typeof v.placed === "function"), placed: entries };
      counts[key] = entries.length;
    }
    return {
      ok: Boolean(view && loc),
      locId: loc?.def?.id ?? null, locKind: loc?.def?.kind ?? null,
      views, counts, problems,
      sourceNames: Object.values(views).flatMap((v) => v.placed.map((e) => e.root?.name ?? "").filter(Boolean)).slice(0, 40),
    };
  }, VIEW_KEYS).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 160), views: {}, counts: {}, problems: [], sourceNames: [] }));
}

/** 采样背包/商店 DOM 图标的加载与 fallback 状态（记录型，不判视觉通过）。 */
export function readIconSampling(page) {
  return page.evaluate(() => {
    const cells = [...document.querySelectorAll('[data-rn-inv-cell][data-slot]')];
    const imgs = [];
    for (const cell of cells) {
      const img = cell.querySelector("img");
      imgs.push({
        slot: cell.dataset?.slot ?? null,
        src: String(img?.getAttribute?.("src") ?? "").slice(0, 220),
        complete: Boolean(img?.complete),
        naturalWidth: Number(img?.naturalWidth ?? 0),
        fallback: /fallback|placeholder|generic/i.test(String(img?.getAttribute?.("src") ?? "")),
        ariaLabel: String(cell.getAttribute?.("aria-label") ?? "").slice(0, 80),
      });
    }
    const shopImgs = [...document.querySelectorAll('#ui .panel[data-panel="shop"] img')].slice(0, 40).map((img) => ({
      src: String(img.getAttribute?.("src") ?? "").slice(0, 220),
      complete: Boolean(img.complete), naturalWidth: Number(img.naturalWidth ?? 0),
    }));
    const panels = [...document.querySelectorAll("#ui .panel[data-panel]")]
      .filter((e) => e.getClientRects().length > 0).map((e) => e.dataset?.panel ?? "");
    return {
      ok: true,
      panelIds: panels,
      cellCount: cells.length,
      imgCount: imgs.length,
      completeCount: imgs.filter((i) => i.complete && i.naturalWidth > 0).length,
      fallbackCount: imgs.filter((i) => i.fallback).length,
      imgs: imgs.slice(0, 40),
      shopImgCount: shopImgs.length,
      shopImgs,
    };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 160), panelIds: [], cellCount: 0, imgCount: 0, completeCount: 0, fallbackCount: 0, imgs: [], shopImgCount: 0, shopImgs: [] }));
}

export default { VIEW_KEYS, readDisplaySampling, readIconSampling };
