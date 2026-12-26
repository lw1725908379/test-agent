import { chromium } from 'playwright';
const b = await chromium.connectOverCDP('http://127.0.0.1:9382');
const ctx = b.contexts()[0];
const pages = ctx.pages();
for (const p of pages) {
  const url = p.url();
  if (!/rn-test|game/.test(url)) continue;
  const st = await p.evaluate(() => {
    const root = window.__game; const g = root?.link?.g ?? root;
    if (!g) return { err: 'no-game' };
    const l = g.loc; const ch = l?.player; const ps = g.s?.sys?.police ?? null;
    const desk = (l?.inter ?? []).find(it => it?.kind === 'policedesk');
    const menu = desk && l?.menuOf ? l.menuOf(ch, desk) : null;
    return {
      url: location.href, remote: g.remote, hasServer: g.hasServer, hosted: g.hosted,
      loc: l?.def?.id ?? null, time: l?.time ?? null,
      identity: g.p?.identity ?? null, faction: ch?.faction ?? null,
      busyAction: ch?.action ? { kind: ch.action.kind, label: ch.action.label, t: ch.action.t, dur: ch.action.dur } : null,
      detention: g.p?.detention ?? null,
      police: ps ? { chest: ps.chest, badges: ps.chestBadges, shift: ps.shift ? { preset: ps.shift.preset, earnings: ps.shift.earnings, kills: ps.shift.kills } : null, roleChangeUntil: ps.roleChangeUntil, banUntil: ps.banUntil } : null,
      desk: desk ? { id: desk.id, x: desk.x, z: desk.z, y: desk.y ?? desk.yOffset } : null,
      at: ch ? { x: ch.x, y: ch.y, z: ch.z } : null,
      menu: menu ? { title: menu.title, options: menu.options.map(o => ({ id: o.id, text: o.text, blocked: o.blocked })) } : null,
      panels: [...document.querySelectorAll('#ui .panel[data-panel]')].filter(e => e.getClientRects().length > 0).map(e => e.dataset.panel),
      toasts: [...document.querySelectorAll('.hud-toasts > *')].map(e => e.innerText).slice(-5),
    };
  }).catch(e => ({ err: String(e.message) }));
  console.log(JSON.stringify(st, null, 2));
}
await b.close();
