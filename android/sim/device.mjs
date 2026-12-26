/**
 * Host-side SIL fake device for RED NAME Android (simulation only).
 *
 * Serves the eight read-only `/__qa/*` routes that `createQaDiagChannel`
 * already whitelist, plus a fake ADB table and a virtual clock + seeded PRNG.
 * Production `device/qa-diag.mjs` is the code under test; this module only
 * replaces IO. Never write these payloads into a real-device result.json.
 */
import http from 'node:http';
import {createHash} from 'node:crypto';

/** Mulberry32: one seed, exact replay. Source: common DST practice, not a product RNG. */
export function createPrng(seed) {
  let t = seed >>> 0;
  return function next() {
    t += 0x6D2B79F5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/** Virtual clock that tests can advance without wall time. */
export function createVirtualClock({startMs = 1_700_000_000_000} = {}) {
  let now = startMs;
  return {
    now: () => now,
    /** Advance the fake clock by `ms` milliseconds. */
    advance: ms => { now += Math.max(0, Number(ms) || 0); return now; },
  };
}

/**
 * Build the in-memory QA world.
 * Assumptions (explicit, not product facts):
 * - `/__qa/status` body shape comes from `android/.reports/qa-final.json` (cassette).
 * - `/__qa/host` is derived from status.host; agents list is synthetic if absent.
 * - `/__qa/entities` is empty unless the cassette supplies arrays (qa-final has counts only).
 * - `/__qa/stand` and `/__qa/path` return reachable=true at the cassette player XYZ.
 * - identity oracle is `player.faction` (qaReadonlyDiag / location.ts), not a UI string.
 */
export function createSimWorld({cassetteStatus, clock, prng, faults = {}} = {}) {
  if (!cassetteStatus || cassetteStatus.ok !== true) throw new Error('sim-world-cassette-required');
  const world = {
    status: structuredClone(cassetteStatus),
    clock,
    prng,
    faults: {
      staleFrame: faults.staleFrame === true,
      disconnect: faults.disconnect === true,
      panelStuck: faults.panelStuck === true,
      missingHost: faults.missingHost === true,
    },
    assumptions: [
      {id: 'status-schema', source: 'android/.reports/qa-final.json and qaReadonlyDiag.ts:1145-1196'},
      {id: 'identity-from-faction', source: 'qa-diag.mjs projectQaStatus + location.ts syncPlayer'},
      {id: 'entities-empty-unless-cassette', source: 'qa-final.json has counts but no entity arrays'},
      {id: 'stand-path-at-player', source: 'walk cassette start XYZ / player pose, not a live planner'},
    ],
  };
  if (world.faults.panelStuck) {
    world.status.ui = {...(world.status.ui || {}), panelsOpen: true, topPanel: 'hintCard'};
  }
  return world;
}

/** JSON body for one QA route. Faults are applied here so every consumer sees them. */
export function routeBody(world, pathname, searchParams) {
  if (world.faults.disconnect) return {ok: false, error: 'sim-disconnect'};
  const status = world.status;
  if (pathname === '/__qa/ping') {
    return {ok: true, hostKind: status.host?.kind ?? 'hybrid-scene', locSeq: status.connection?.locSeq ?? 0, latestSeq: 0, timestampMs: world.clock.now()};
  }
  if (pathname === '/__qa/host') {
    if (world.faults.missingHost) return {ok: false, reason: 'host-unavailable'};
    return {
      ok: true,
      port: 18790,
      journalPhase: 'scene',
      journalOwner: 'sim',
      transitionId: status.host?.hybrid?.transitionId ?? null,
      agents: [{hostKind: status.host?.kind ?? 'hybrid-scene', ageMs: 10}],
      ...status.host,
    };
  }
  if (pathname === '/__qa/status') {
    const body = structuredClone(status);
    if (!world.faults.staleFrame) body.timestampMs = world.clock.now();
    return body;
  }
  if (pathname === '/__qa/ui') {
    return {ok: true, ...(status.ui || {})};
  }
  if (pathname === '/__qa/entities') {
    return {
      ok: true,
      locSeq: status.connection?.locSeq ?? 0,
      locId: status.scene?.locId ?? null,
      playerPos: {x: status.player?.x, y: status.player?.y, z: status.player?.z, grounded: status.player?.grounded, camYaw: status.player?.camYaw, charYaw: status.player?.charYaw},
      counts: {npcs: 0, containers: 0, interactables: 0, vehicles: 0},
      npcs: [], containers: [], interactables: [], vehicles: [],
      includeNpcs: searchParams.get('includeNpcs') !== 'false',
    };
  }
  if (pathname === '/__qa/stand') {
    const id = searchParams.get('id') || searchParams.get('targetId') || '';
    return {ok: true, id, reachable: Boolean(id), x: status.player?.x ?? null, y: status.player?.y ?? null, z: status.player?.z ?? null};
  }
  if (pathname === '/__qa/path') {
    return {ok: true, x: Number(searchParams.get('x')), z: Number(searchParams.get('z')), y: status.player?.y ?? null, found: true};
  }
  if (pathname === '/__qa/trajectory') {
    return {ok: true, points: [], sinceSeq: Number(searchParams.get('since') || searchParams.get('sinceSeq') || 0)};
  }
  return {ok: false, error: `unknown_qa_op:${pathname}`};
}

/**
 * Bind 127.0.0.1:0 (or a requested port). Port-in-use is an environment failure:
 * callers retry with port 0. This is the flexible-install path when 18790 is taken.
 */
export function startQaHttp(world, {port = 0} = {}) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const body = routeBody(world, url.pathname, url.searchParams);
    const raw = JSON.stringify(body);
    res.writeHead(200, {'content-type': 'application/json', 'content-length': Buffer.byteLength(raw)});
    res.end(raw);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        server,
        base: `http://127.0.0.1:${address.port}`,
        port: address.port,
        /** Close the loopback server. No device forwards exist. */
        close: () => new Promise((done, fail) => server.close(err => err ? fail(err) : done())),
      });
    });
  });
}

/** Fake ADB: devices/forward/dumpsys/input. Never shells out. */
export function createFakeAdb({serial = 'sim-device'} = {}) {
  const forwards = new Map();
  return {
    serial,
    /** Record a fake `adb forward`; does not touch a daemon. */
    async run(_adb, _serial, args) {
      const cmd = args?.[1];
      if (args?.[0] === 'devices' || cmd === 'devices') return `${serial}\tdevice`;
      if (cmd === '--list') return [...forwards.values()].join('\n');
      if (cmd === 'tcp:0' || (typeof cmd === 'string' && cmd.startsWith('tcp:'))) {
        const local = 'tcp:18791';
        forwards.set(local, `${serial} ${local} tcp:18790`);
        return '18791';
      }
      if (cmd === '--remove') {
        forwards.delete(args[2]);
        return '';
      }
      if (String(args).includes('dumpsys')) return 'mCurrentFocus=com.redname/.HybridUnityActivity';
      if (String(args).includes('input')) return 'sim-input-not-delivered';
      return '';
    },
  };
}

/** Stable tag for cassette openid so reports never echo the raw value. */
export function accountTag(openid) {
  if (typeof openid !== 'string' || !openid) return null;
  return `sha256:${createHash('sha256').update(openid).digest('hex').slice(0, 12)}`;
}
