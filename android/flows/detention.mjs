/**
 * Temporary detention (holding cell) gate for Android city GM/TP.
 *
 * Product facts (read-only /d/codes/redname):
 *  - `commands.ts:59-70` `execute()` returns「临时拘留中」when
 *    `g.hasServer && g.p.detention?.releaseIn && detentionBlocks(name)`;
 *    `tools.teleport` is blocked. `ctl.intent/jump/emote` are not.
 *  - `room.ts:6441-6442` maps that string to `{code:action_rejected}`; Admin
 *    then surfaces `wallet.action_rejected` (name is misleading).
 *  - `detention.ts:113-137,210-224` fills at points=20 then `releaseIn=D.seconds`
 *    (90s in police-identity-rules.json). Hosted tick decrements; `g.remote`
 *    replicas skip. Offline resume uses `ageDetention`.
 *  - There is no SIM/GM clear-detention command. HEAL in `room.ts:6446-6459`
 *    writes HP directly and does not go through `execute()`, so it can succeed
 *    while teleport is still blocked.
 *
 * Android QA `/__qa/status` does not project detention. Live remaining time is
 * taken from HUD `[data-rn-component=detention-notice] .rn-detention-time`
 * (mm:ss) and, when the debug global exists, `g.p.detention`.
 */
export const DETENTION_HOLD_SEC = 90;
export const DETENTION_WAIT_CAP_MS = 95_000;

const finite = v => typeof v === 'number' && Number.isFinite(v);

/** Parse HUD remaining text (`m:ss` / `mm:ss`) into seconds; null if unreadable. */
export function parseDetentionCountdown(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const m = /^(\d{1,2}):([0-5]\d)$/.exec(text.trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/** HUD notice projection: held when visible with phase held/entry or countdown > 0. */
export function evaluateDetentionHud(dom) {
  const n = dom?.detentionNotice && typeof dom.detentionNotice === 'object' ? dom.detentionNotice : null;
  if (!n) return {ok: false, reason: 'detention-hud-unexposed', held: false, seconds: null, phase: null};
  const seconds = parseDetentionCountdown(n.remainingText);
  const phase = n.phase === 'held' || n.phase === 'entry' ? n.phase : null;
  const visible = n.visible === true;
  const held = visible === true && (phase === 'held' || phase === 'entry' || (finite(seconds) && seconds > 0));
  return {ok: true, reason: null, held, seconds: finite(seconds) ? seconds : null, phase, visible};
}

/** Product-state detention (PC `p.detention` shape); missing channel is not held. */
export function evaluateDetentionProduct(product) {
  const d = product?.ok === true && product.state?.detention && typeof product.state.detention === 'object'
    ? product.state.detention : null;
  if (!d) return {ok: product?.ok === true, reason: product?.ok === true ? 'detention-unexposed' : (product?.reason ?? 'product-state-unavailable'),
    held: false, points: null, decayIn: null, releaseIn: null};
  const releaseIn = finite(d.releaseIn) ? d.releaseIn : 0;
  return {
    ok: true, reason: null, held: releaseIn > 0,
    points: finite(d.points) ? d.points : null,
    decayIn: finite(d.decayIn) ? d.decayIn : null,
    releaseIn,
  };
}

/** True when Admin ACK carries the product detention reject (not nearestFree / wallet). */
export function isDetentionReject(ack) {
  const blob = `${ack?.message ?? ''} ${ack?.reason ?? ''} ${ack?.data?.message ?? ''}`;
  return /临时拘留中/.test(blob);
}

/**
 * Wait until HUD/product say not held, or cap. Does not treat timeout as released.
 * Injected IO only.
 */
export async function waitDetentionRelease({
  readHud, readProduct = null, sleep, record = async () => {},
  timeoutMs = DETENTION_WAIT_CAP_MS, pollMs = 500,
} = {}) {
  if (typeof readHud !== 'function' || typeof sleep !== 'function')
    return {ok: false, reason: 'detention-wait-arguments-invalid', held: null, samples: []};
  const deadline = Date.now() + Math.max(1000, timeoutMs);
  const samples = [];
  let last = null;
  do {
    let hud = null, product = null;
    try { hud = evaluateDetentionHud(await readHud()); } catch { hud = {ok: false, held: false, seconds: null}; }
    if (typeof readProduct === 'function') {
      try { product = evaluateDetentionProduct(await readProduct()); } catch { product = null; }
    }
    const held = hud?.held === true || product?.held === true;
    last = {hud, product, held};
    samples.push({at: new Date().toISOString(), held, hudSeconds: hud?.seconds ?? null, releaseIn: product?.releaseIn ?? null});
    await record({event: 'detention-sample', held, hudSeconds: hud?.seconds ?? null, releaseIn: product?.releaseIn ?? null});
    if (!held) return {ok: true, reason: null, held: false, samples, last};
    if (samples.length >= 6) {
      const remainings = samples.slice(-6).map(s => finite(s.releaseIn) ? s.releaseIn
        : (finite(s.hudSeconds) ? s.hudSeconds : null)).filter(finite);
      if (remainings.length >= 4 && remainings[remainings.length - 1] >= remainings[0] - 0.5) {
        return {ok: false, reason: 'detention-tick-stalled', held: true, samples, last};
      }
    }
    await sleep(pollMs);
  } while (Date.now() < deadline);
  return {ok: false, reason: 'detention-unreleased', held: true, samples, last};
}
