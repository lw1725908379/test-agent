/**
 * Read-only QA loopback diagnostics client.
 *
 * Fetches the Unity QA HTTP endpoints over an ADB-forwarded localhost port and
 * projects them into sanitized, fail-closed snapshots. No input is injected and
 * no game state is mutated; sensitive connection fields are reduced to a
 * hashed tag. Used by qa-motion, qa-navigation and their tests. `withQaDiag`
 * owns a temporary forward only for the life of one callback.
 */
// Android QA read-only loopback diagnostics client. It never reuses or removes forwards it did not create.
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolveAndroidRunPolicy, createTimingRecorder, boundedSignal } from '../framework/runtime-policy.mjs';

const QA_TCP_PORT = 18790;
const DEFAULT_POLICY = resolveAndroidRunPolicy();
const DEFAULT_TIMEOUT_MS = DEFAULT_POLICY.qa.httpMs;
// Compatibility alias. The value comes from the framework policy, not from a
// hard-coded adapter constant; callers should prefer the policy snapshot.
export const QA_FORWARD_TIMEOUT_MS = DEFAULT_POLICY.qa.forward.createMs;
const REACH_TARGETS = ['tattooist', 'prison_spit', 'exit_e'];
const REACH_STATES = new Set(['reachable', 'blocked', 'missing', 'unavailable']);
// Bound each entity array projected from `/__qa/entities` so a large scene cannot
// inflate a result.json snapshot. The product endpoint itself caps at 256.
const QA_ENTITIES_MAX_ITEMS = 256;

/** Accept only non-negative safe integers; anything else degrades to null. */
const safeInt = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

/**
 * Pick the first non-negative safe integer across ordered sources and keys.
 * Source order is the priority order (e.g. guide flags before story before
 * top-level), so a value found earlier wins over a later alias.
 * @returns {number|null} null when no source carries a valid value
 */
function firstSafeInt(sources, keys) {
  for (const source of sources) {
    if (!source || typeof source !== 'object') continue;
    for (const key of keys) {
      const value = safeInt(source[key]);
      if (value !== null) return value;
    }
  }
  return null;
}

/**
 * Normalize a reach map to the known target ids and states. Unknown states
 * become null rather than being passed through, so a partial or malformed map
 * cannot be mistaken for a fully observed reach snapshot.
 * @returns {Object<string,'reachable'|'blocked'|'missing'|'unavailable'|null>}
 */
function safeReach(value) {
  if (!value || typeof value !== 'object') return null;
  return Object.fromEntries(REACH_TARGETS.map(id => [
    id,
    REACH_STATES.has(value[id]) ? value[id] : null,
  ]));
}

/**
 * Extract the story/oracle fields from a raw QA status payload.
 * Looks for kol and prison flags across nested stats/guide/story shapes and
 * sanitizes reach states; `exposed` reports which fields are actually present
 * so callers can distinguish "zero" from "not provided". Never passes raw
 * identity through - this is a projection, not a write.
 * @param {Object} json
 * @returns {Object|null} null when the payload is not an object
 */
export function extractQaStoryProbe(json) {
  if (!json || typeof json !== 'object') return null;
  const stats = json.player?.stats ?? json.stats;
  const guideFlags = json.guide?.flags;
  const story = json.story && typeof json.story === 'object' ? json.story : null;
  const kol = firstSafeInt([guideFlags, story, stats, json.guide, json], ['kol']);
  const prisonSpit = firstSafeInt([story, stats, json], ['prison_spit', 'spit']);
  const prisonEscaped = firstSafeInt([story, stats, json], ['prison_escaped', 'escaped']);
  const reach = safeReach(story?.reach ?? json.reach);
  return {
    kol,
    prisonSpit,
    prisonEscaped,
    reach,
    exposed: {
      hasKol: kol !== null,
      hasPrisonSpit: prisonSpit !== null,
      hasPrisonEscaped: prisonEscaped !== null,
      hasReach: Boolean(reach && REACH_TARGETS.every(id => reach[id] !== null)),
    },
  };
}

/**
 * Run one ADB command against the fixed serial with a bounded timeout.
 * `ignoreFailure` turns a failed command into an empty string for best-effort
 * probes (e.g. listing forwards); otherwise the process error propagates.
 */
function adbRun(adb, serial, args, {timeout=10000, ignoreFailure=false}={}) {
  try {
    return execFileSync(adb, ['-s', serial, ...args], {encoding:'utf8', timeout, stdio:['ignore','pipe','ignore']}).trim();
  } catch (error) {
    if (ignoreFailure) return '';
    throw error;
  }
}

/**
 * Async ADB runner with an external AbortSignal. `execFile` kills the child on
 * abort, so a held-path watchdog can cancel an in-flight forward instead of
 * waiting for a synchronous call to return. Used only by `mode:'async'`;
 * non-held probes keep the synchronous runner.
 */
function adbRunAsync(adb, serial, args, {timeout=10000, signal, ignoreFailure=false}={}) {
  return new Promise((resolve, reject) => {
    execFile(adb, ['-s', serial, ...args], {encoding:'utf8', timeout, signal, stdio:['ignore','pipe','pipe']}, (error, stdout) => {
      if (error) {
        if (ignoreFailure) return resolve('');
        return reject(error);
      }
      resolve(String(stdout).trim());
    });
  });
}

/**
 * List active ADB forwards for observation only. A failed `forward --list`
 * degrades to an empty list so a read-only check never crashes on a device
 * that has no forwarding set up.
 * @returns {string[]}
 */
export function listForwards(adb, serial) {
  return adbRun(adb, serial, ['forward', '--list'], {ignoreFailure:true}).split(/\r?\n/).map(x => x.trim()).filter(Boolean);
}

/**
 * Parse `adb forward --list` lines into local/remote pairs. Unrecognised lines
 * are ignored rather than guessed: ownership decisions require explicit serial,
 * local port and remote port, so a malformed line never becomes a cleanup target.
 */
export function parseForwardLines(lines) {
  const seen = new Set();
  const rows = [];
  for (const line of Array.isArray(lines) ? lines : []) {
    const match = /^\S+\s+(tcp:\d+)\s+(tcp:\d+)$/.exec(String(line).trim());
    if (!match) continue;
    const row = { local: match[1], remote: match[2] };
    const key = `${row.local}|${row.remote}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(row);
  }
  return rows;
}

/**
 * Read the forward table with the async runner. Unlike the observation-only
 * `listForwards`, a failure rejects so ownership cannot be inferred from an
 * empty string that may actually be a failed probe.
 */
async function listForwardsAsync(adb, serial, {timeout, signal, runner}) {
  const raw = await runner(adb, serial, ['forward', '--list'], {timeout, signal});
  return parseForwardLines(String(raw).split(/\r?\n/));
}

/**
 * Return forwards present in `after` but not `baseline`. Only this diff can be
 * attributed to the current create attempt; pre-existing forwards are never
 * treated as run-owned.
 */
export function diffForwards(after, baseline) {
  const before = new Set((baseline ?? []).map(row => `${row.local}|${row.remote}`));
  return (after ?? []).filter(row => !before.has(`${row.local}|${row.remote}`));
}

/**
 * GET one QA endpoint and parse JSON body with a timeout.
 * Throws a normalized `qa-diag: http-N-...` error on non-2xx, malformed JSON
 * or non-object payloads so callers can fail closed without inspecting bodies.
 * @returns {Promise<{json:Object, http:number, bytes:number}>} bytes is the
 *   raw response length, useful for evidence without retaining the body.
 */
async function readJson(url, timeoutMs, signal, fetchImpl = globalThis.fetch) {
  const response = await fetchImpl(url, {signal:boundedSignal(timeoutMs, signal)});
  const raw = await response.text();
  let json = null;
  try { json = JSON.parse(raw); } catch { /* caller reports malformed JSON */ }
  if (!response.ok || !json || typeof json !== 'object') {
    throw new Error(`qa-diag: http-${response.status}-${json ? 'ok' : 'invalid-json'}`);
  }
  return {json, http: response.status, bytes: raw.length};
}

/**
 * Project the `/__qa/host` payload into the host/agent facts needed for
 * generation checks. Returns `{ok:false, reason}` when the host reports not
 * ok; fields not present or of the wrong type become null/false rather than
 * guessed, and `hasTransitionId` is a presence flag only.
 */
export function projectQaHost(json) {
  if (!json || json.ok !== true) return {ok:false, reason:json?.reason ?? 'host-unavailable'};
  const agents = Array.isArray(json.agents) ? json.agents : [];
  return {
    ok: true,
    port: Number.isInteger(json.port) ? json.port : null,
    agents: agents.map(agent => ({
      hostKind: typeof agent?.hostKind === 'string' ? agent.hostKind : null,
      ageMs: Number.isFinite(agent?.ageMs) ? Math.round(agent.ageMs) : null,
    })),
    journalPhase: typeof json.journalPhase === 'string' ? json.journalPhase : null,
    journalOwner: typeof json.journalOwner === 'string' ? json.journalOwner : null,
    hasTransitionId: typeof json.transitionId === 'string' && json.transitionId.length > 0,
  };
}

/**
 * Project `/__qa/status` into a bounded snapshot used as the QA oracle.
 * Several connection/scene/player fields are type-checked and nulled when
 * absent; `openid` is reduced to a short sha256 tag (first 12 hex chars) and is
 * never emitted raw, while panel texts are capped at 24 entries. `fieldsExposedByQaStatus`
 * reports which story fields were actually observed so a missing oracle is
 * not read as a zero value. Returns `{ok:false, reason}` when status is not ok.
 */
export function projectQaStatus(json) {
  if (!json || json.ok !== true) return {ok:false, reason:json?.reason ?? 'status-unavailable'};
  const host = json.host ?? {};
  const agentsList = Array.isArray(json.agents) ? json.agents : (Array.isArray(host.agents) ? host.agents : []);
  const connection = json.connection ?? {};
  const ui = json.ui ?? {};
  const scene = json.scene && typeof json.scene === 'object' ? json.scene : null;
  const player = json.player && typeof json.player === 'object' ? json.player : null;
  const guide = json.guide && typeof json.guide === 'object' ? json.guide : null;
  const openid = typeof connection.openid === 'string' && /^[A-Za-z0-9_-]{6,64}$/.test(connection.openid)
    ? connection.openid : null;
  const accountTag = openid ? `sha256:${createHash('sha256').update(openid).digest('hex').slice(0, 12)}` : null;
  const storyProbe = extractQaStoryProbe(json);
  return {
    ok: true,
    timestampMs: Number.isFinite(json.timestampMs) ? json.timestampMs : null,
    monoMs: Number.isFinite(json.monoMs) ? json.monoMs : null,
    host: {
      kind: typeof host.kind === 'string' ? host.kind : null,
      qaAgentKinds: agentsList.map(a => a?.hostKind).filter(Boolean),
      viewport: host.viewport && typeof host.viewport === 'object'
        ? {cssW:Number(host.viewport.cssW)||0, cssH:Number(host.viewport.cssH)||0, dpr:Number(host.viewport.dpr)||0} : null,
      loadingHidden: host.loadingHidden === true,
      hybrid: host.hybrid && typeof host.hybrid === 'object' ? {
        hasSessionId: typeof host.hybrid.sessionId === 'string' && host.hybrid.sessionId.length > 0,
        hasTransitionId: typeof host.hybrid.transitionId === 'string' && host.hybrid.transitionId.length > 0,
        mode: typeof host.hybrid.mode === 'string' ? host.hybrid.mode : null,
        host3dWorldReady: host.hybrid.host3dWorldReady === true,
      } : null,
    },
    connection: {
      hasServer: connection.hasServer === true,
      remote: connection.remote === true,
      accountTag,
      realmId: typeof connection.realmId === 'string' ? connection.realmId : null,
      realmEpoch: Number.isFinite(connection.realmEpoch) ? connection.realmEpoch : null,
      realmScene: typeof connection.realmScene === 'string' ? connection.realmScene : null,
      wireEpoch: Number.isFinite(connection.wireEpoch) ? connection.wireEpoch : null,
      initLoadGen: Number.isFinite(connection.initLoadGen) ? connection.initLoadGen : null,
      routeReady: typeof connection.routeReady === 'boolean' ? connection.routeReady : null,
      awaitingInit: typeof connection.awaitingInit === 'boolean' ? connection.awaitingInit : null,
      helloReceived: typeof connection.helloReceived === 'boolean' ? connection.helloReceived : null,
      podId: typeof connection.podId === 'string' && connection.podId.length ? connection.podId : null,
      serverGeneration: typeof connection.serverGeneration === 'string' && connection.serverGeneration.length
        ? connection.serverGeneration : null,
      locSeq: Number.isFinite(connection.locSeq) ? connection.locSeq : 0,
    },
    scene: scene ? {
      locId: typeof scene.locId === 'string' ? scene.locId : null,
      locKind: typeof scene.locKind === 'string' ? scene.locKind : null,
      simTime: Number.isFinite(scene.simTime) ? scene.simTime : null,
      npcCount: Number.isFinite(scene.npcCount) ? scene.npcCount : null,
      containerCount: Number.isFinite(scene.containerCount) ? scene.containerCount : null,
      interactableCount: Number.isFinite(scene.interactableCount) ? scene.interactableCount : null,
      vehicleCount: Number.isFinite(scene.vehicleCount) ? scene.vehicleCount : null,
    } : null,
    player: player ? {
      present: true,
      id: Number.isFinite(player.id) ? player.id : null,
      alive: player.alive === true,
      grounded: player.grounded === true,
      // TP post-landing proof needs swimming / vehicle / speed from the same
      // live status. Keep them null when absent so landed() fails closed
      // instead of treating a missing oracle as a settled on-foot player.
      swimming: typeof player.swimming === 'boolean' ? player.swimming : null,
      inVehicle: typeof player.inVehicle === 'boolean' ? player.inVehicle : null,
      speed: Number.isFinite(player.speed2d) ? player.speed2d : null,
      x: Number.isFinite(player.x) ? player.x : null,
      y: Number.isFinite(player.y) ? player.y : null,
      z: Number.isFinite(player.z) ? player.z : null,
      // Product identity oracle: location.ts syncPlayer sets ch.faction = p.identity;
      // /__qa/status.player.faction is that authoritative value (civilian|criminal|police).
      identity: typeof player.faction === 'string'
        ? player.faction
        : (typeof player.identity === 'string' ? player.identity : null),
      faction: typeof player.faction === 'string' ? player.faction : null,
      hp: Number.isFinite(player.hp) ? player.hp : null,
      maxHp: Number.isFinite(player.maxHp) ? player.maxHp : null,
      // Product getStatus() currently omits godMode; keep null so god-guard
      // falls back to HEAL ACK instead of treating missing as god=false.
      godMode: typeof player.godMode === 'boolean' ? player.godMode : null,
      crouched: player.crouched === true,
      sprinting: player.sprinting === true,
      cuffed: player.cuffed === true,
      surrendered: player.surrendered === true,
      vehicleId: typeof player.vehicleId === 'string' && player.vehicleId ? player.vehicleId : null,
      drivingUid: typeof player.drivingUid === 'string' && player.drivingUid ? player.drivingUid : null,
      camYaw: Number.isFinite(player.camYaw) ? player.camYaw : null,
      charYaw: Number.isFinite(player.charYaw) ? player.charYaw : null,
      // Bounded PlayerState wallet snapshot once the product publishes it in
      // `getStatus().player.wallet` (qaReadonlyDiag.ts:598-704). Missing fields
      // stay null so economy assertions fail closed instead of reading HUD text.
      wallet: player.wallet && typeof player.wallet === 'object' ? {
        cash: Number.isFinite(player.wallet.cash) ? player.wallet.cash : null,
        deposit: Number.isFinite(player.wallet.deposit) ? player.wallet.deposit : null,
        bankOpen: typeof player.wallet.bankOpen === 'boolean' ? player.wallet.bankOpen : null,
        lennyDebt: Number.isFinite(player.wallet.lennyDebt) ? player.wallet.lennyDebt : null,
        lennyCash: Number.isFinite(player.wallet.lennyCash) ? player.wallet.lennyCash : null,
        treeCount: Number.isInteger(player.wallet.treeCount) ? player.wallet.treeCount : null,
      } : null,
    } : null,
    guide: guide ? {
      step: typeof guide.step === 'string' ? guide.step : null,
      done: Array.isArray(guide.done) ? guide.done.filter(x => typeof x === 'string') : [],
    } : null,
    story: storyProbe ? {
      kol: storyProbe.kol,
      prisonSpit: storyProbe.prisonSpit,
      prisonEscaped: storyProbe.prisonEscaped,
      reach: storyProbe.reach,
    } : null,
    ui: {
      panelsOpen: ui.panelsOpen === true,
      topPanel: typeof ui.topPanel === 'string' ? ui.topPanel : null,
      panelButtonTexts: Array.isArray(ui.panelButtons)
        ? ui.panelButtons.map(b => typeof b?.text === 'string' ? b.text : '').filter(Boolean).slice(0, 24)
        : [],
      action: ui.action && typeof ui.action === 'object' ? {
        active: ui.action.active === true,
        kind: typeof ui.action.kind === 'string' ? ui.action.kind : null,
        t: Number.isFinite(ui.action.t) ? ui.action.t : null,
        dur: Number.isFinite(ui.action.dur) ? ui.action.dur : null,
        progress: Number.isFinite(ui.action.progress) ? ui.action.progress : null,
      } : null,
    },
    fieldsExposedByQaStatus: {
      hasLoc: Boolean(scene && typeof scene.locId === 'string'),
      hasKol: storyProbe?.exposed.hasKol === true,
      hasPrisonSpit: storyProbe?.exposed.hasPrisonSpit === true,
      hasPrisonEscaped: storyProbe?.exposed.hasPrisonEscaped === true,
      hasReach: storyProbe?.exposed.hasReach === true,
      hasOpenid: Boolean(openid),
    },
  };
}

/**
 * Project the raw `/__qa/ui` payload into a sanitized, bounded UI surface.
 * Rect coordinates stay numeric only and keep both CSS and device-pixel
 * centers from the product diagnostic; raw DOM, labels beyond bounded lengths
 * and unknown fields are dropped. In addition to panel controls it preserves
 * the product's semantic `dialogue` / `hudMenu` / `hudTargets` /
 * `touchControls.interactRects` projections used by the broker entry and
 * dialogue state machine. Returns `{ok:false}` when the payload is not ok.
 * @param {Object} json raw `/__qa/ui` payload
 * @returns {Object} projected panel state, dialogue/hud semantics and controls
 */
export function projectQaUi(json) {
  if (!json || json.ok !== true) return {ok:false, reason:json?.reason ?? 'ui-unavailable'};
  const rect = value => {
    if (!value || typeof value !== 'object') return null;
    const keys = ['x','y','w','h','cx','cy'];
    if (keys.some(k => !Number.isFinite(value[k]))) return null;
    const out = Object.fromEntries(keys.map(k => [k, value[k]]));
    if (Number.isInteger(value.devCx) && Number.isInteger(value.devCy)) {
      out.devCx = value.devCx; out.devCy = value.devCy;
    }
    return out;
  };
  const text = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
  const controls = Array.isArray(json.panelButtons)
    ? json.panelButtons.slice(0, 32).map((b, i) => ({
        index: Number.isInteger(b?.index) ? b.index : i,
        text: text(b?.text, 60),
        rect: rect(b?.rect),
      }))
    : [];
  const rawDialogue = json.dialogue && typeof json.dialogue === 'object' ? json.dialogue : null;
  const dialogue = rawDialogue ? {
    open: rawDialogue.open === true,
    speaker: rawDialogue.speaker === null || rawDialogue.speaker === undefined ? null : text(rawDialogue.speaker, 80),
    line: rawDialogue.line === null || rawDialogue.line === undefined ? null : text(rawDialogue.line, 400),
    typing: rawDialogue.typing === true,
    optionsVisible: rawDialogue.optionsVisible === true,
    answers: Array.isArray(rawDialogue.answers) ? rawDialogue.answers.slice(0, 32).map((a, i) => ({
      index: Number.isInteger(a?.index) ? a.index : i,
      id: text(a?.id, 40) || `opt-${i}`,
      text: text(a?.text, 120),
      hint: a?.hint === null || a?.hint === undefined ? null : text(a.hint, 80),
      disabled: a?.disabled === true,
      locked: a?.locked === true,
      selected: a?.selected === true,
      rect: rect(a?.rect),
    })) : [],
    subtitleRect: rect(rawDialogue.subtitleRect),
  } : null;
  const rawMenu = json.hudMenu && typeof json.hudMenu === 'object' && typeof json.hudMenu.id === 'string'
    ? json.hudMenu : null;
  const hudMenu = rawMenu ? {
    id: rawMenu.id.slice(0, 80),
    title: text(rawMenu.title, 80),
    selectedIndex: Number.isInteger(rawMenu.selectedIndex) ? rawMenu.selectedIndex : null,
    options: Array.isArray(rawMenu.options) ? rawMenu.options.slice(0, 32).map((o, i) => ({
      index: Number.isInteger(o?.index) ? o.index : i,
      id: text(o?.id, 40),
      targetId: typeof o?.targetId === 'string' && o.targetId ? o.targetId.slice(0, 80) : null,
      text: text(o?.text, 80),
      seconds: Number.isFinite(o?.seconds) ? o.seconds : 0,
      hold: o?.hold === true,
      blocked: typeof o?.blocked === 'string' && o.blocked ? o.blocked.trim().slice(0, 120) : null,
      missingTool: o?.missingTool === true,
    })) : [],
  } : null;
  const hudTargets = Array.isArray(json.hudTargets) ? json.hudTargets.slice(0, 32).map(target => ({
    id: text(target?.id, 80),
    title: text(target?.title, 80),
    optionCount: Number.isInteger(target?.optionCount) ? target.optionCount : null,
  })) : [];
  const rawTouch = json.touchControls && typeof json.touchControls === 'object' ? json.touchControls : {};
  const interactRects = Array.isArray(rawTouch.interactRects) ? rawTouch.interactRects.slice(0, 32).map((item, i) => ({
    index: Number.isInteger(item?.index) ? item.index : i,
    slot: typeof item?.slot === 'string' && item.slot ? item.slot.slice(0, 40) : null,
    text: text(item?.text, 100),
    rect: rect(item?.rect),
  })) : [];
  const rawAction = json.action && typeof json.action === 'object' ? json.action : null;
  const action = rawAction ? {
    active: rawAction.active === true,
    kind: typeof rawAction.kind === 'string' && rawAction.kind ? rawAction.kind.slice(0, 40) : null,
    method: typeof rawAction.method === 'string' && rawAction.method ? rawAction.method.slice(0, 40) : null,
    label: typeof rawAction.label === 'string' ? rawAction.label.slice(0, 120) : null,
    t: Number.isFinite(rawAction.t) ? rawAction.t : null,
    dur: Number.isFinite(rawAction.dur) ? rawAction.dur : null,
    progress: Number.isFinite(rawAction.progress) ? rawAction.progress : null,
    hold: rawAction.hold === true,
    canMove: rawAction.canMove === true,
    targetInterId: typeof rawAction.targetInterId === 'string' && rawAction.targetInterId
      ? rawAction.targetInterId.slice(0, 80) : null,
  } : null;
  // Product QA shop projection (`qaReadonlyDiag.ts:537-552`): semantic offer ids
  // and prices, not DOM selectors or translated card text used as a verdict.
  const rawMarket = json.market && typeof json.market === 'object' ? json.market : null;
  const market = rawMarket ? {
    open: rawMarket.open === true,
    cards: Array.isArray(rawMarket.cards) ? rawMarket.cards.slice(0, 24).map((c, i) => ({
      index: Number.isInteger(c?.index) ? c.index : i,
      offer: text(c?.offer, 64),
      state: text(c?.state, 24),
      price: text(c?.price, 40),
      text: text(c?.text, 80),
      rect: rect(c?.rect),
    })) : [],
  } : null;
  return {
    ok: true,
    panelsOpen: json.panelsOpen === true,
    topPanel: typeof json.topPanel === 'string' ? json.topPanel : null,
    panelClose: rect(json.panelCloseRect),
    market,
    controls,
    dialogue,
    hudMenu,
    hudTargets,
    interactRects,
    action,
    touchControls: {stickRect: rect(rawTouch.stickRect), vehicleRect: rect(rawTouch.vehicleRect), interactRects},
  };
}

/**
 * Read one bounded `/__qa/ui` snapshot over a temporary QA forward. The
 * forward is created and removed by `withQaDiag`; this function injects no
 * input and performs no writes. Errors propagate so callers can fail closed or
 * keep polling within their own deadline.
 */
export async function readQaUiSnapshot({adb, serial, timeoutMs = DEFAULT_TIMEOUT_MS, ...opts} = {}) {
  return withQaDiag({adb, serial, timeoutMs, ...opts}, async ({get}) => projectQaUi(await get('/__qa/ui')));
}

/**
 * Project the raw `/__qa/entities` payload into a bounded, sanitized snapshot
 * used by the ROW-019-032 Android migration (lenny / parking terminal / vehicle
 * door anchors). Entity `label`/`name` strings are kept for logs and reports
 * only and must never be used as pass/fail matchers: use ids, kinds, coordinates
 * and boolean/state fields instead. Numbers are type-checked to finite values
 * and any missing/unknown field degrades to null/false rather than being guessed.
 * Returns `{ok:false, reason}` when the payload is not ok (e.g. `not_in_scene`).
 * @param {Object} json raw `/__qa/entities` payload
 * @returns {Object} bounded entity snapshot
 */
export function projectQaEntities(json) {
  if (!json || json.ok !== true) return {ok:false, reason:json?.reason ?? 'entities-unavailable'};
  const num = value => Number.isFinite(value) ? value : null;
  const flag = value => value === true;
  const str = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
  const optStr = (value, limit) => typeof value === 'string' && value.length ? value.trim().slice(0, limit) : null;
  // Product character ids are numbers (`qaReadonlyDiag.ts` npc.id) and the
  // hybrid QA provider returns them as-is; string-only projection turned every
  // npc id into '' (RN-040: fresh GM camper filtered out as "already seen").
  // Accept finite numbers as their decimal string form.
  const idStr = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit)
    : (Number.isFinite(value) ? String(value).slice(0, limit) : '');
  const optId = (value, limit) => {
    const text = idStr(value, limit);
    return text.length ? text : null;
  };
  const items = (value, mapper) => Array.isArray(value) ? value.slice(0, QA_ENTITIES_MAX_ITEMS).map(mapper) : [];
  const playerPos = json.playerPos && typeof json.playerPos === 'object' ? {
    x: num(json.playerPos.x), y: num(json.playerPos.y), z: num(json.playerPos.z),
    grounded: flag(json.playerPos.grounded),
    camYaw: num(json.playerPos.camYaw), charYaw: num(json.playerPos.charYaw),
  } : null;
  const counts = json.counts && typeof json.counts === 'object' ? {
    npcs: safeInt(json.counts.npcs), containers: safeInt(json.counts.containers),
    interactables: safeInt(json.counts.interactables), vehicles: safeInt(json.counts.vehicles),
  } : {npcs:null, containers:null, interactables:null, vehicles:null};
  const npcs = items(json.npcs, npc => ({
    id: idStr(npc?.id, 80), botId: optId(npc?.botId, 80), name: optStr(npc?.name, 80),
    kind: str(npc?.kind, 60), faction: str(npc?.faction, 60), role: optStr(npc?.role, 60),
    alive: flag(npc?.alive), hp: num(npc?.hp), maxHp: num(npc?.maxHp),
    x: num(npc?.x), y: num(npc?.y), z: num(npc?.z), yaw: num(npc?.yaw),
    speed2d: num(npc?.speed2d), grounded: flag(npc?.grounded),
    cuffed: flag(npc?.cuffed), surrendered: flag(npc?.surrendered),
    vehicleId: optId(npc?.vehicleId, 80), dist2d: num(npc?.dist2d), dist3d: num(npc?.dist3d),
  }));
  const inter = item => ({
    id: idStr(item?.id, 80), kind: str(item?.kind, 60), label: str(item?.label, 80),
    enabled: flag(item?.enabled), hidden: flag(item?.hidden),
    x: num(item?.x), y: num(item?.y), z: num(item?.z), yaw: num(item?.yaw),
    radius: num(item?.radius), zone: optStr(item?.zone, 80), pairedInter: optStr(item?.pairedInter, 80),
    isContainer: flag(item?.isContainer), emptyOrSearched: flag(item?.emptyOrSearched),
    locked: flag(item?.locked), canInteractNow: flag(item?.canInteractNow),
    blockReason: optStr(item?.blockReason, 120),
    dist2d: num(item?.dist2d), dist3d: num(item?.dist3d),
  });
  const vehicles = items(json.vehicles, v => {
    const door = v?.door && typeof v.door === 'object' ? {x: num(v.door.x), z: num(v.door.z)} : null;
    const body = Array.isArray(v?.body) && v.body.length >= 3 && v.body.slice(0, 3).every(Number.isFinite)
      ? v.body.slice(0, 3).map(num) : null;
    return {
      id: idStr(v?.id, 80), uid: optStr(v?.uid, 80), defId: optStr(v?.defId, 80),
      mine: flag(v?.mine), owner: optStr(v?.owner, 80),
      x: num(v?.x), y: num(v?.y), z: num(v?.z), yaw: num(v?.yaw),
      door, body, speed: num(v?.speed), hp: num(v?.hp),
      destroyed: flag(v?.destroyed), driverId: optId(v?.driverId, 80), dist2d: num(v?.dist2d),
    };
  });
  return {
    ok: true,
    locSeq: safeInt(json.locSeq),
    locId: optStr(json.locId, 80),
    playerPos,
    counts,
    npcs,
    containers: items(json.containers, inter),
    interactables: items(json.interactables, inter),
    vehicles,
  };
}

/**
 * Read one bounded `/__qa/entities` snapshot over a temporary QA forward. The
 * optional query must match the read-only parameter whitelist (same syntax as
 * `createQaDiagChannel`); it injects no input and performs no writes.
 */
export async function readQaEntitiesSnapshot({adb, serial, timeoutMs = DEFAULT_TIMEOUT_MS, query = '', ...opts} = {}) {
  if (typeof query !== 'string' || !/^(?:[A-Za-z0-9_%.,=&+-]{1,512})?$/.test(query))
    throw new Error('env-block: qa entities query invalid');
  const route = query ? `/__qa/entities?${query}` : '/__qa/entities';
  return withQaDiag({adb, serial, timeoutMs, ...opts}, async ({get}) => projectQaEntities(await get(route)));
}

/**
 * Allocate a fresh QA forward for one callback and always remove what this call
 * owns. `mode:'sync'` keeps the legacy runner for non-held probes. `mode:'async'`
 * records a baseline forward table, uses an AbortSignal-aware runner, and on an
 * indeterminate create reconciles the table: only a single new forward to the
 * QA remote port is claimed and removed; zero or several candidates are marked
 * ownership-unverified and no unknown forward is touched. Cleanup always uses an
 * independent bounded signal and records its final status in `timing`.
 *
 * @param {Object} opts
 * @param {'sync'|'async'} [opts.mode='sync']
 * @param {AbortSignal} [opts.signal] cancellation signal for async mode
 * @param {Object} [opts.policy] framework policy snapshot
 * @param {Object} [opts.timing] framework timing recorder
 * @param {Object} [opts.tracker] optional framework task tracker for in-flight work
 * @param {(ctx:{base:string,get:Function,hostPort:number,signal?:AbortSignal})=>Promise<*>} fn
 */
export async function withQaDiag({adb, serial, timeoutMs=DEFAULT_TIMEOUT_MS,
  forwardTimeoutMs=QA_FORWARD_TIMEOUT_MS, adbRunner=adbRun, mode='sync', signal,
  policy=DEFAULT_POLICY, timing=createTimingRecorder(), adbRunnerAsync=adbRunAsync,
  tracker}={}, fn) {
  if (!adb || !serial) throw new Error('env-block: adb and serial required for qa diagnostics');
  if (!Number.isSafeInteger(forwardTimeoutMs) || forwardTimeoutMs <= 0)
    throw new Error('env-block: qa forward timeout invalid');
  if (mode !== 'sync' && mode !== 'async') throw new Error('env-block: qa forward mode invalid');
  const run = async () => {
    if (mode === 'sync') {
      let hostPort = null;
      const runForward = args => adbRunner(adb, serial, args, {timeout:forwardTimeoutMs});
      try {
        const allocated = runForward(['forward', 'tcp:0', `tcp:${QA_TCP_PORT}`]);
        if (!/^\d+$/.test(allocated)) throw new Error('env-block: qa diagnostic forward unavailable');
        hostPort = allocated;
        const base = `http://127.0.0.1:${hostPort}`;
        const get = async route => (await readJson(base + route, timeoutMs)).json;
        return await fn({base, get, hostPort});
      } finally {
        if (hostPort) {
          try { runForward(['forward', '--remove', `tcp:${hostPort}`]); }
          catch { throw new Error('env-block: qa diagnostic cleanup unverified'); }
        }
      }
    }
    // Async mode: establish ownership before create and reconcile only on failure.
    let baseline;
    try {
      baseline = await timing.time('qa.forward.baseline', () => listForwardsAsync(adb, serial,
        {timeout:policy.qa.forward.listMs, signal:boundedSignal(policy.qa.forward.listMs, signal), runner:adbRunnerAsync}));
    } catch { throw new Error('env-block: qa forward baseline unavailable'); }
    let hostPort = null;
    const cleanup = async reason => {
      if (!hostPort) return;
      const port = hostPort;
      hostPort = null;
      timing.record('qa.forward.cleanup', 0, reason);
      try {
        await timing.time('qa.forward.remove', () => adbRunnerAsync(adb, serial, ['forward', '--remove', `tcp:${port}`],
          {timeout:policy.qa.forward.removeMs, signal:AbortSignal.timeout(policy.qa.forward.removeMs)}));
        timing.record('qa.forward.cleanup.result', 0, 'verified');
      } catch {
        timing.record('qa.forward.cleanup.result', 0, 'unverified');
        throw new Error('env-block: qa diagnostic cleanup unverified');
      }
    };
    try {
      try {
        const allocated = await timing.time('qa.forward.create', () =>
          adbRunnerAsync(adb, serial, ['forward', 'tcp:0', `tcp:${QA_TCP_PORT}`], {timeout:forwardTimeoutMs, signal}));
        if (!/^\d+$/.test(String(allocated))) throw new Error('env-block: qa diagnostic forward unavailable');
        hostPort = String(allocated);
        timing.record('qa.forward.ownership', 0, 'returned-port');
      } catch (createError) {
        let after;
        try {
          after = await timing.time('qa.forward.reconcile', () => listForwardsAsync(adb, serial,
            {timeout:policy.qa.forward.listMs, signal:AbortSignal.timeout(policy.qa.forward.listMs), runner:adbRunnerAsync}));
        } catch {
          timing.record('qa.forward.ownership', 0, 'unverified');
          throw new Error('env-block: qa forward ownership unverified');
        }
        const candidates = diffForwards(after, baseline).filter(row =>
          row.remote === `tcp:${QA_TCP_PORT}` && /^tcp:\d+$/.test(row.local));
        // A baseline diff is evidence of a possible side effect, not proof of
        // ownership: tcp:0 output was lost, so deleting any candidate could
        // remove another actor's forward. Record the observation and stop.
        timing.record('qa.forward.ownership.diff', 0, String(candidates.length));
        timing.record('qa.forward.ownership', 0, 'unverified');
        timing.record('qa.forward.cleanup.result', 0, 'not-deleted-unverified');
        throw new Error('env-block: qa forward result indeterminate', { cause: createError });
      }
      const base = `http://127.0.0.1:${hostPort}`;
      const get = async route => (await readJson(base + route, timeoutMs, signal)).json;
      const result = await fn({base, get, hostPort, signal, timing});
      signal?.throwIfAborted();
      return result;
    } finally {
      if (hostPort) await cleanup('normal');
    }
  };
  return tracker ? tracker.track('qa.forward.operation', run) : run();
}

/**
 * Create a read-only QA diagnostic channel over an already-owned loopback
 * forward base. No forward is created/removed here: callers that read QA many
 * times (e.g. S2 motion sampling or S2b face reads) open one owned forward per
 * stage and reuse it, avoiding per-sample `adb forward` churn. Routes are
 * restricted to the fixed read-only QA endpoints with a bounded query string.
 * @param {{base:string,timeoutMs?:number,signal?:AbortSignal,fetchImpl?:Function}} opts
 * @returns {{base:string,get:Function}}
 */
export function createQaDiagChannel({base,timeoutMs=DEFAULT_TIMEOUT_MS,signal=null,fetchImpl=globalThis.fetch}={}) {
  if (typeof base !== 'string' || !/^http:\/\/127\.0\.0\.1:\d+$/.test(base))
    throw new Error('env-block: qa channel base invalid');
  if (typeof fetchImpl !== 'function') throw new Error('env-block: qa channel fetch unavailable');
  const get = async route => {
    if (typeof route !== 'string' ||
        !/^\/__qa\/(?:(?:host|status|ui|ping)|(?:entities(?:\?[A-Za-z0-9_%.,=&+-]{1,512})?)|(?:stand|path|trajectory)\?[A-Za-z0-9_%.,=&+-]{1,512})$/.test(route))
      throw new Error('env-block: qa route invalid');
    return (await readJson(base + route, timeoutMs, signal, fetchImpl)).json;
  };
  return {base, get};
}

/**
 * Read one combined host/status/ping snapshot over a temporary forward.
 * Host is required; status and ping failures degrade to `{ok:false, reason}`
 * so a partial diagnostic still returns rather than throwing. The forward is
 * owned and released by `withQaDiag`.
 * @returns {Promise<{host:Object,status:Object,ping:Object}>}
 */
export async function readQaSnapshot({adb, serial, timeoutMs=DEFAULT_TIMEOUT_MS, qaChannel=null}={}) {
  const readOnce = async get => {
    const hostRaw = await get('/__qa/host');
    const host = projectQaHost(hostRaw);
    let status = null;
    try {
      const statusRaw = await get('/__qa/status');
      status = projectQaStatus(statusRaw);
    } catch (error) {
      status = {ok:false, reason:String(error?.message ?? 'status-unavailable')};
    }
    let ping = null;
    try {
      const pingRaw = await get('/__qa/ping');
      ping = {ok:pingRaw?.ok === true, hostKind:typeof pingRaw?.hostKind === 'string' ? pingRaw.hostKind : null,
        latestSeq:Number.isFinite(pingRaw?.latestSeq) ? pingRaw.latestSeq : null};
    } catch (error) {
      ping = {ok:false, reason:String(error?.message ?? 'ping-unavailable')};
    }
    return {host, status, ping};
  };
  if (qaChannel && typeof qaChannel.get === 'function') return readOnce(qaChannel.get);
  return withQaDiag({adb, serial, timeoutMs}, async ({get}) => readOnce(get));
}


