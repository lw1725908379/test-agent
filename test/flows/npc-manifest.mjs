// 读取可交互 NPC 服务点；容器和设施不因名称包含 npc/clerk 而入选。
export async function readNpcManifest(page) {
  return page.evaluate(() => {
    const loc = window.__game?.loc;
    const def = loc?.def;
    if (!def || !Array.isArray(def.inter)) return { ok: false, reason: "no-scene-or-inter", npcs: [] };
    const npcs = [];
    const ids = new Set();
    for (const it of def.inter) {
      const kind = String(it.kind ?? "");
      const person = it.shape === "npc" || kind === "city_fence"
        || (kind === "bank" && it.data?.bankTeller === true)
        || ((it.shape == null || it.shape === "none") && (kind === "vendor" || kind === "talk"));
      if (!person || /^(city_container|city_safe|city_deposit|city_display|city_trash|container)$/.test(kind)) continue;
      const id = it.id == null ? "" : String(it.id);
      if (!id || ids.has(id)) continue;
      ids.add(id);
      const x = Number(it.x);
      const z = Number(it.z);
      const y = Number.isFinite(x) && Number.isFinite(z) && typeof loc.grid?.groundAt === "function" ? loc.grid.groundAt(x, z) : null;
      const issues = [];
      if (!it.label) issues.push("no-label");
      if (!Number.isFinite(x) || !Number.isFinite(z)) issues.push("bad-coord");
      if (!Number.isFinite(y)) issues.push("no-ground");
      npcs.push({ id, kind, label: it.label ?? null, x, z, y: Number.isFinite(y) ? y : null,
        radius: Number.isFinite(it.radius) ? it.radius : null, shape: it.shape ?? null, issues });
    }
    return { ok: true, locId: def.id ?? null, counts: { inter: def.inter.length, npc: npcs.length }, npcs, at: new Date().toISOString() };
  }).catch((error) => ({ ok: false, reason: `eval-error:${String(error?.message ?? error).slice(0, 120)}`, npcs: [] }));
}
