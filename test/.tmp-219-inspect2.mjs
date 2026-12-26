import { chromium } from 'playwright';
const b = await chromium.connectOverCDP('http://127.0.0.1:9382');
for (const ctx of b.contexts()) for (const p of ctx.pages()) {
  if (!/rn-test/.test(p.url())) continue;
  const st = await p.evaluate(() => {
    const root = window.__game; const g = root?.link?.g ?? root;
    if (!g) return { err: 'no-game' };
    const l = g.loc;
    return {
      chars: (l?.chars ?? []).filter(c => c && c.faction !== 'police').slice(0, 12).map(c => ({ id: c.id, kind: c.kind, faction: c.faction, name: c.name, alive: c.alive, hp: c.hp, maxHp: c.maxHp, armor: c.armor, botId: c.botId, surrendered: c.surrendered, cuffed: c.cuffed, x: c.x, z: c.z })),
      playerWeapons: (l?.player?.weapons ?? []).map(w => ({ id: w?.id, ammo: w?.ammo, cd: w?.cd, reload: w?.reload })),
      activeWeapon: l?.player?.activeWeapon ?? null,
      sysPoliceKeys: Object.keys(g.s?.sys?.police ?? {}),
      seatPoliceKeys: Object.keys(g.seat?.sys?.police ?? {}),
      shift: g.s?.sys?.police?.shift ?? null,
      seatShift: g.seat?.sys?.police?.shift ?? null,
      remote: g.remote, hasServer: g.hasServer,
      policeOfRoot: root?.p?.identity ?? null,
    };
  }).catch(e => ({ err: String(e.message) }));
  console.log(JSON.stringify(st, null, 2));
}
await b.close();
