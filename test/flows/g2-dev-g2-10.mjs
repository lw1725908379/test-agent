/**
 * DEV-G2-10 / ROW-260：租车名称/模型/上下车位。
 * CSV「本天思域 EK」→ 产品 rental「海湾公社 租用掀背车」model=car_hatchback。
 * 下车长按 0.8s，不是瞬间。
 */
export const CSV_VEHICLE_MAP = Object.freeze({
  rental: { csv: "本天思域 EK（免费租车）", id: "rental", name: "海湾公社 租用掀背车", model: "car_hatchback" },
  solano: { csv: "本天思域三厢", id: "solano", name: "星澜 S4 轿车", model: "car_sedan" },
  van: { csv: "雪芙兰 Express", id: "van", name: "铁锚 H3 厢式货车", model: "car_cargo_van" },
  blaze: { csv: "道琦挑战者", id: "blaze", name: "炽焰 C8 肌肉跑车", model: "car_luxury" },
  patrol: { csv: "道琦 Charger 巡逻车", id: "patrol", name: "海湾警务 巡逻车", model: "car_police_cruiser" },
});

export async function inspectVehicleDef(page, defId) {
  return page.evaluate((id) => {
    const g = window.__game;
    const listed = (g?.loc?.vehicles ?? []).find((x) => x.def?.id === id) ?? null;
    const riding = g?.loc?.player?.vehicle ?? null;
    const v = listed ?? (riding?.def?.id === id ? riding : null);
    if (!v?.def) return { ok: false, reason: "def-not-present", defId: id };
    return {
      ok: true,
      defId: v.def.id,
      name: v.def.name ?? null,
      model: v.def.model ?? null,
      uid: v.uid ?? null,
      x: v.x, z: v.z, yaw: v.yaw,
    };
  }, defId);
}

export async function readBoardSides(page) {
  return page.evaluate(() => {
    const g = window.__game;
    const p = g?.loc?.player;
    const v = p?.vehicle ?? null;
    return {
      inVehicle: Boolean(v),
      px: p?.x ?? null, pz: p?.z ?? null,
      vx: v?.x ?? null, vz: v?.z ?? null, yaw: v?.yaw ?? null,
    };
  });
}
