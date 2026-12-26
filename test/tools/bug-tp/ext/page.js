(() => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const g = () => window.__game?.link?.g ?? window.__game ?? null;
  const locId = () => {
    try { return g()?.loc?.def?.id ?? null; } catch { return null; }
  };
  const pos = () => {
    try {
      const p = g()?.me?.pos;
      if (!p) return null;
      return { x: +p.x, y: +p.y, z: +p.z };
    } catch { return null; }
  };
  const waitUntil = async (fn, ms) => {
    const t = Date.now() + ms;
    while (Date.now() < t) {
      const v = fn();
      if (v) return v;
      await sleep(250);
    }
    return fn();
  };

  window.addEventListener("message", async (ev) => {
    const d = ev.data;
    if (!d || d.source !== "bug-tp-cmd") return;
    const job = d.job;
    const row = job?.row;
    const reply = (result) => window.postMessage({ source: "bug-tp-res", id: d.id, result }, "*");
    if (!row) return reply({ ok: false, reason: "no-row" });
    const runtime = g();
    if (!runtime) return reply({ retry: true, reason: "no-game" });

    try {
      const cur = locId();
      if (cur !== row.locId) {
        if (cur) {
          try { await runtime.backend?.session?.leaveToMainMenu?.(); } catch { /* ignore */ }
          await sleep(500);
          return reply({ retry: true, reason: "left-scene" });
        }
        const status = window.__view?.route?.view?.status;
        if (status !== "map") {
          try {
            const u = new URL(job.gameUrl || location.href);
            u.searchParams.set("resume", "1");
            if (job.realm) u.searchParams.set("realm", String(job.realm));
            if (job.epoch) u.searchParams.set("epoch", String(job.epoch));
            location.href = u.toString();
          } catch { /* ignore */ }
          return reply({ retry: true, reason: "resume" });
        }
        try { runtime.act("travel.go", { id: row.region }); } catch { /* ignore */ }
        const arrived = await waitUntil(() => locId() === row.locId, 90_000);
        if (!arrived) return reply({ ok: false, reason: "map-timeout", loc: locId(), row: { code: row.code, locId: row.locId } });
      }

      if (!runtime.backend?.gm?.teleport) return reply({ ok: false, reason: "no-gm" });
      await runtime.backend.gm.teleport(row.x, row.z, row.y);
      await sleep(900);
      const p = pos();
      const dist = p ? +Math.hypot(p.x - row.x, p.z - row.z).toFixed(2) : null;
      const ok = dist != null && dist <= 2.5;
      reply({
        ok,
        dist,
        pos: p,
        loc: locId(),
        landed: { ok, pos: p, dist },
        row: { code: row.code, locId: row.locId },
        reason: ok ? null : (dist == null ? "no-pos" : `land:${dist}m`),
      });
    } catch (e) {
      reply({ ok: false, reason: String(e?.message || e).slice(0, 180), row: { code: row.code } });
    }
  });
})();
