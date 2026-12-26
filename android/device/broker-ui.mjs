/**
 * Read-only broker/entry UI adapter for the ROW-012 first-dialogue state machine.
 *
 * Layer: device. Supplies the strict, bounded DOM expression read over a PID-
 * scoped scene WebView CDP session, pure normalization/cross-check helpers that
 * merge QA `/__qa/ui` semantic fields with the CDP DOM supplement, and a builder
 * that binds both reads to one live QA status/agent/connection snapshot.
 *
 * I/O ownership: `createBrokerUiSession` only wraps `createSceneCdpSession`
 * with a read-only expression; the caller owns the forward, target and
 * lifecycle. Nothing here writes the DOM/game state, clicks, taps, stores,
 * reads storage or exposes credentials. Missing/mismatched fields stay
 * conflicts or `ok:false`; no coordinate or enabled flag is guessed.
 */
import {createQaSceneToken} from './qa-motion.mjs';
import {createSceneCdpSession} from './scene-leave-cdp.mjs';
import {projectQaStatus} from './qa-diag.mjs';

/** Bound a display string without inventing content. */
const cleanText = (value, limit = 120) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
/** Round to two decimals for CSS/device coordinate metadata. */
const r2 = value => Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
/** True only for a positive finite CSS box. */
const finiteBox = box => Boolean(box) && ['x', 'y', 'w', 'h'].every(key => Number.isFinite(box[key])) &&
  box.w > 1 && box.h > 1;
/** Convert one CSS box plus DPR into CSS/device-pixel center metadata. */
export function projectBrokerRect(boxCss, dpr) {
  if (!finiteBox(boxCss) || !Number.isFinite(dpr) || dpr <= 0) return null;
  const cx = boxCss.x + boxCss.w / 2;
  const cy = boxCss.y + boxCss.h / 2;
  return {
    x: r2(boxCss.x), y: r2(boxCss.y), w: r2(boxCss.w), h: r2(boxCss.h),
    cx: r2(cx), cy: r2(cy), devCx: Math.round(cx * dpr), devCy: Math.round(cy * dpr),
  };
}
/** True when a rect is inside the CSS viewport and its device center is on screen. */
export function brokerRectVisible(rect, viewport) {
  if (!rect || !viewport) return false;
  const {cssW, cssH, widthPx, heightPx} = viewport;
  if (![cssW, cssH, widthPx, heightPx].every(Number.isFinite)) return false;
  if (rect.x < 0 || rect.y < 0 || rect.x + rect.w > cssW + 0.5 || rect.y + rect.h > cssH + 0.5) return false;
  return Number.isInteger(rect.devCx) && Number.isInteger(rect.devCy) &&
    rect.devCx >= 0 && rect.devCy >= 0 && rect.devCx < widthPx && rect.devCy < heightPx;
}
/** Select the unique fresh hybrid-scene QA agent (ageMs < 25s); ambiguity is null. */
function selectSceneAgent(rawHost) {
  const agents = Array.isArray(rawHost?.agents) ? rawHost.agents : [];
  const active = agents.filter(agent => agent?.hostKind === 'hybrid-scene' &&
    typeof agent?.agentId === 'string' && agent.agentId.length > 0 &&
    Number.isFinite(agent?.ageMs) && agent.ageMs >= 0 && agent.ageMs < 25_000);
  return active.length === 1 ? active[0] : null;
}

/**
 * Read-only scene WebView DOM expression for the mobile broker interaction
 * buttons (`.rn-si-item[data-rn-component="scene-interact"]`) and the mobile
 * dialogue choice view (`[data-rn-component="dialogue-choice-view"]`). Returns
 * bounded labels, attributes, geometry and an elementFromPoint obstruction
 * boolean; never clicks/focuses/mutates or reads storage/cookies.
 */
export const BROKER_UI_READ_EXPRESSION = `(() => {
  const MAX = 32;
  const clean = (v, lim = 120) => String(v == null ? "" : v).replace(/\\s+/g, " ").trim().slice(0, lim);
  const viewport = {
    cssW: Math.max(0, Math.round(window.innerWidth || 0)),
    cssH: Math.max(0, Math.round(window.innerHeight || 0)),
    dpr: Number(window.devicePixelRatio) > 0 ? Number(window.devicePixelRatio) : 0,
  };
  const rectOf = el => {
    try {
      const r = el.getBoundingClientRect();
      if (!r || !(r.width > 1) || !(r.height > 1)) return null;
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    } catch { return null; }
  };
  const visible = el => {
    if (!el) return false;
    try {
      const st = window.getComputedStyle(el);
      if (!st || st.display === "none" || st.visibility === "hidden" || st.visibility === "collapse" || Number(st.opacity) === 0) return false;
      if (el.hidden === true) return false;
      const r = rectOf(el);
      if (!r) return false;
      return r.x + r.w > 0 && r.y + r.h > 0 && r.x < window.innerWidth && r.y < window.innerHeight;
    } catch { return false; }
  };
  const obscured = (el, r) => {
    try {
      const cx = Math.min(Math.max(0, r.x + r.w / 2), Math.max(0, window.innerWidth - 1));
      const cy = Math.min(Math.max(0, r.y + r.h / 2), Math.max(0, window.innerHeight - 1));
      const hit = document.elementFromPoint(cx, cy);
      return !(hit && (hit === el || el.contains(hit) || hit.contains(el)));
    } catch { return null; }
  };
  let dialogue = {
    present: false, visible: false, typingAttr: null, speaker: "", line: "",
    optionsWrapHidden: null, optionsVisible: false, answers: [],
    affordance: { present: false, visible: false, boxCss: null },
  };
  const dlg = document.querySelector('[data-rn-component="dialogue-choice-view"]');
  if (dlg) {
    const visibleDlg = visible(dlg);
    const optionsWrap = dlg.querySelector('[data-rn-part="options"]');
    const buttons = [...dlg.querySelectorAll(".rn-dialogue-option")].slice(0, MAX);
    const answers = buttons.map((btn, i) => {
      const r = rectOf(btn);
      const vis = visible(btn);
      const ariaDisabled = btn.getAttribute("aria-disabled") === "true";
      const disabled = btn.disabled === true || ariaDisabled;
      const locked = btn.dataset.optionLocked === "true" || btn.classList.contains("is-locked");
      const label = btn.querySelector(".rn-dialogue-option-label")?.textContent?.trim() || btn.textContent?.trim() || "";
      const hint = btn.querySelector(".rn-dialogue-option-hint")?.textContent?.trim() || "";
      return {
        index: i,
        id: btn.dataset.optionId || ("opt-" + i),
        text: clean(label),
        hint: clean(hint) || null,
        disabled: Boolean(disabled),
        locked: Boolean(locked),
        selected: btn.classList.contains("is-selected"),
        clickable: Boolean(!disabled && !locked && vis),
        visible: Boolean(vis),
        obscured: vis && r ? obscured(btn, r) : null,
        boxCss: vis ? r : null,
      };
    });
    const optionsHidden = optionsWrap ? optionsWrap.hidden === true : null;
    const optionsVisible = visibleDlg && (optionsWrap
      ? !optionsWrap.hidden && answers.some(a => a.visible && a.boxCss)
      : answers.some(a => a.visible && a.boxCss));
    const aff = dlg.querySelector('.rn-dialogue-affordance[data-dialogue-affordance="true"]');
    const affBox = aff && visible(aff) ? rectOf(aff) : null;
    dialogue = {
      present: true,
      visible: visibleDlg,
      typingAttr: dlg.dataset.typing ?? dlg.getAttribute("data-typing"),
      speaker: clean(dlg.querySelector(".rn-dialogue-speaker")?.textContent, 80),
      line: clean(dlg.querySelector(".rn-dialogue-line")?.textContent, 400),
      optionsWrapHidden: optionsHidden,
      optionsVisible: Boolean(optionsVisible),
      answers,
      affordance: { present: Boolean(aff), visible: Boolean(affBox), boxCss: affBox },
    };
  }
  const host = document.querySelector('[data-hud="scene-interact"]');
  const stackLabel = host ? clean(host.querySelector(".rn-si-stack")?.getAttribute("aria-label") || "", 80) : "";
  const buttons = [];
  if (host) {
    const nodes = [...host.querySelectorAll('button.rn-si-item[data-rn-component="scene-interact"]')].slice(0, MAX);
    for (const btn of nodes) {
      const rawId = btn.getAttribute("data-option-id") || "";
      let menuId = null, optionId = null, targetId = null;
      try {
        const arr = JSON.parse(rawId);
        if (Array.isArray(arr)) {
          menuId = typeof arr[0] === "string" ? arr[0] : null;
          optionId = typeof arr[1] === "string" ? arr[1] : null;
          targetId = typeof arr[2] === "string" ? arr[2] : null;
        }
      } catch {}
      const r = rectOf(btn);
      const vis = visible(btn);
      const state = btn.getAttribute("data-state") || "";
      const ariaDisabled = btn.getAttribute("aria-disabled") === "true";
      const disabled = btn.disabled === true || ariaDisabled || state === "locked";
      const busy = btn.getAttribute("aria-busy") === "true" || btn.getAttribute("data-rn-busy") === "true";
      buttons.push({
        menuId, optionId, targetId,
        rawOptionId: clean(rawId, 160),
        label: clean(btn.textContent),
        ariaLabel: clean(btn.getAttribute("aria-label")),
        state: clean(state, 16),
        disabled: Boolean(disabled),
        busy: Boolean(busy),
        clickable: Boolean(!disabled && !busy && vis),
        visible: Boolean(vis),
        obscured: vis && r ? obscured(btn, r) : null,
        boxCss: vis ? r : null,
      });
    }
  }
  return {
    ok: true,
    origin: typeof location.origin === "string" ? location.origin : "",
    url: typeof location.href === "string" ? location.href.slice(0, 512) : "",
    viewport,
    dialogue,
    interact: { present: Boolean(host), stackLabel, buttons },
  };
})()`;

/**
 * Normalize the raw CDP DOM observation into bounded CSS/device rectangles.
 * Returns null when the observation is not ok or its viewport is invalid.
 */
export function projectBrokerDomObservation(raw) {
  if (!raw || raw.ok !== true) return null;
  const viewport = normalizeViewport(raw.viewport);
  if (!viewport) return null;
  const dpr = viewport.dpr;
  const toRect = box => projectBrokerRect(box, dpr);
  const d = raw.dialogue && typeof raw.dialogue === 'object' ? raw.dialogue : null;
  const answers = Array.isArray(d?.answers) ? d.answers.slice(0, 32).map((answer, index) => {
    const rect = toRect(answer?.boxCss);
    const visible = answer?.visible === true && rect !== null;
    const disabled = answer?.disabled === true;
    const locked = answer?.locked === true;
    return {
      index: Number.isInteger(answer?.index) ? answer.index : index,
      id: cleanText(answer?.id) || `opt-${index}`,
      text: cleanText(answer?.text),
      hint: answer?.hint ? cleanText(answer.hint, 80) : null,
      disabled, locked, selected: answer?.selected === true,
      visible, clickable: answer?.clickable === true && visible && !disabled && !locked,
      obscured: typeof answer?.obscured === 'boolean' ? answer.obscured : null,
      rect,
    };
  }) : [];
  const dialogue = d && d.present === true ? {
    present: true, visible: d.visible === true,
    typingAttr: d.typingAttr === 'true' ? true : d.typingAttr === 'false' ? false : null,
    speaker: cleanText(d.speaker, 80), line: cleanText(d.line, 400),
    optionsWrapHidden: typeof d.optionsWrapHidden === 'boolean' ? d.optionsWrapHidden : null,
    optionsVisible: d.optionsVisible === true,
    answers,
    affordance: d.affordance ? {
      present: d.affordance.present === true, visible: d.affordance.visible === true,
      rect: toRect(d.affordance.boxCss),
    } : {present: false, visible: false, rect: null},
    source: 'dom',
  } : null;
  const controls = Array.isArray(raw.interact?.buttons) ? raw.interact.buttons.slice(0, 32).map(button => {
    const rect = toRect(button?.boxCss);
    const visible = button?.visible === true && rect !== null;
    const disabled = button?.disabled === true || button?.state === 'locked';
    const busy = button?.busy === true;
    return {
      menuId: typeof button?.menuId === 'string' ? button.menuId.slice(0, 80) : null,
      optionId: typeof button?.optionId === 'string' ? button.optionId.slice(0, 40) : null,
      targetId: typeof button?.targetId === 'string' ? button.targetId.slice(0, 80) : null,
      text: cleanText(button?.text),
      ariaLabel: cleanText(button?.ariaLabel),
      state: cleanText(button?.state, 16),
      disabled, busy, clickable: button?.clickable === true && visible && !disabled && !busy,
      visible, obscured: typeof button?.obscured === 'boolean' ? button.obscured : null,
      rect, source: 'dom',
    };
  }) : [];
  return {
    viewport,
    dialogue,
    interact: {
      present: raw.interact?.present === true,
      stackLabel: cleanText(raw.interact?.stackLabel, 80),
      controls,
    },
  };
}

/** Normalize QA/DOM viewport into css/device dimensions; null when incomplete. */
export function normalizeViewport(viewport) {
  if (!viewport || typeof viewport !== 'object') return null;
  const cssW = Number(viewport.cssW), cssH = Number(viewport.cssH), dpr = Number(viewport.dpr);
  if (![cssW, cssH, dpr].every(Number.isFinite) || cssW <= 0 || cssH <= 0 || dpr <= 0) return null;
  return {cssW: Math.round(cssW), cssH: Math.round(cssH), dpr, widthPx: Math.round(cssW * dpr), heightPx: Math.round(cssH * dpr)};
}

/**
 * Merge projected QA `/__qa/ui` fields with the optional CDP DOM observation.
 * QA is primary for HUD/dialogue semantics; DOM supplies mobile entry-control
 * geometry/state and `data-typing`, and both are cross-checked. Returns
 * `{ok, conflicts, dialogue, hud, entryControls, qaInteractRects, viewport,
 * displayMapping}`; conflicts are explicit strings for fail-closed callers.
 */
export function normalizeBrokerUi({qaUi = null, rawDom = null, viewport = null, displayMapping = null, tolerancePx = 12} = {}) {
  const conflicts = [];
  const dom = rawDom ? projectBrokerDomObservation(rawDom) : null;
  if (rawDom && !dom) conflicts.push('dom-observation-invalid');
  const qaVp = normalizeViewport(viewport);
  const domVp = dom?.viewport ?? null;
  let vp = qaVp ?? domVp;
  if (qaVp && domVp && (Math.abs(qaVp.cssW - domVp.cssW) > 1 || Math.abs(qaVp.cssH - domVp.cssH) > 1 ||
      Math.abs(qaVp.dpr - domVp.dpr) > 0.01)) conflicts.push('viewport-mismatch');
  const mapping = displayMapping && typeof displayMapping === 'object' ? {
    ok: displayMapping.ok === true, reason: displayMapping.reason ?? null,
    viewport: displayMapping.viewport ?? null, display: displayMapping.display ?? null,
    rotation: Number.isFinite(displayMapping.rotation) ? displayMapping.rotation : null,
  } : null;
  if (mapping) {
    if (!mapping.ok) conflicts.push(`display-mapping-${mapping.reason ?? 'unverified'}`);
    else if (!vp || !mapping.viewport ||
        Math.abs(mapping.viewport.width - vp.widthPx) > 1 || Math.abs(mapping.viewport.height - vp.heightPx) > 1 ||
        Math.abs((mapping.viewport.dpr ?? vp.dpr) - vp.dpr) > 0.01) conflicts.push('display-mapping-viewport-mismatch');
  }
  if (!vp) return {ok: false, reason: 'viewport-unverified', conflicts: [...conflicts, 'viewport-unverified'],
    dialogue: null, hud: null, entryControls: [], qaInteractRects: [], viewport: null, displayMapping: mapping};

  const qaDialogue = qaUi?.dialogue && typeof qaUi.dialogue === 'object' ? qaUi.dialogue : null;
  const domDialogue = dom?.dialogue ?? null;
  const dialogueConflict = reason => { if (!conflicts.includes(reason)) conflicts.push(reason); };
  let dialogue = {open: false, speaker: null, line: null, typing: false, optionsVisible: false, answers: [], sources: {qa: false, dom: false}, conflicts: []};
  if (qaDialogue || domDialogue) {
    const qaOpen = qaDialogue ? qaDialogue.open === true : null;
    const domOpen = domDialogue ? domDialogue.visible === true : null;
    if (qaOpen !== null && domOpen !== null && qaOpen !== domOpen) dialogueConflict('dialogue-open-mismatch');
    const open = qaOpen === true || (qaOpen === null && domOpen === true);
    const speakerQa = cleanText(qaDialogue?.speaker, 80) || null;
    const speakerDom = cleanText(domDialogue?.speaker, 80) || null;
    if (speakerQa && speakerDom && speakerQa !== speakerDom) dialogueConflict('dialogue-speaker-mismatch');
    const speaker = speakerQa ?? speakerDom;
    const line = cleanText(domDialogue?.line, 400) || cleanText(qaDialogue?.line, 400) || null;
    const typing = domDialogue ? domDialogue.typingAttr === true
      : (qaDialogue?.typing === true);
    const qaVisible = qaDialogue ? qaDialogue.optionsVisible === true : null;
    const domVisible = domDialogue ? domDialogue.optionsVisible === true : null;
    if (qaVisible !== null && domVisible !== null && qaVisible !== domVisible) dialogueConflict('dialogue-options-visibility-mismatch');
    const optionsVisible = qaVisible === true ? (domVisible === null || domVisible === true)
      : (qaVisible === null ? domVisible === true : false);
    const qaAnswers = Array.isArray(qaDialogue?.answers) ? qaDialogue.answers : [];
    const domAnswers = Array.isArray(domDialogue?.answers) ? domDialogue.answers : [];
    const baseAnswers = domDialogue ? domAnswers : qaAnswers.map((answer, index) => ({
      index: Number.isInteger(answer?.index) ? answer.index : index,
      id: cleanText(answer?.id) || `opt-${index}`,
      text: cleanText(answer?.text),
      hint: answer?.hint ? cleanText(answer.hint, 80) : null,
      disabled: answer?.disabled === true, locked: answer?.locked === true, selected: answer?.selected === true,
      visible: Boolean(answer?.rect && brokerRectVisible(answer.rect, vp)),
      clickable: answer?.disabled !== true && answer?.locked !== true && Boolean(answer?.rect && brokerRectVisible(answer.rect, vp)),
      obscured: null,
      rect: answer?.rect && brokerRectVisible(answer.rect, vp) ? answer.rect : null,
    }));
    if (qaDialogue && domDialogue && open) {
      if (qaAnswers.length !== domAnswers.length) dialogueConflict('answer-list-mismatch');
      else {
        for (let i = 0; i < qaAnswers.length; i += 1) {
          const qaA = qaAnswers[i], domA = domAnswers[i];
          if (cleanText(qaA?.text) !== cleanText(domA?.text) ||
              (qaA?.disabled === true) !== (domA?.disabled === true) ||
              (qaA?.locked === true) !== (domA?.locked === true)) {
            dialogueConflict('answer-semantics-mismatch');
            break;
          }
          if (qaA?.rect && domA?.rect) {
            const dx = Math.abs(qaA.rect.devCx - domA.rect.devCx);
            const dy = Math.abs(qaA.rect.devCy - domA.rect.devCy);
            if (!Number.isFinite(dx) || !Number.isFinite(dy) || dx > tolerancePx || dy > tolerancePx) {
              dialogueConflict('answer-coordinate-mismatch');
              break;
            }
          }
        }
      }
    }
    const answers = baseAnswers.map((answer, index) => ({
      index: Number.isInteger(answer.index) ? answer.index : index,
      id: answer.id, text: answer.text, hint: answer.hint,
      disabled: answer.disabled === true, locked: answer.locked === true,
      selected: answer.selected === true,
      visible: answer.visible === true, clickable: answer.clickable === true,
      obscured: typeof answer.obscured === 'boolean' ? answer.obscured : null,
      rect: answer.rect ?? null,
    }));
    dialogue = {
      open, speaker, line, typing, optionsVisible, answers,
      domTyping: domDialogue ? domDialogue.typingAttr : null,
      domAffordance: domDialogue ? domDialogue.affordance : null,
      sources: {qa: Boolean(qaDialogue), dom: Boolean(domDialogue)},
      conflicts: [...conflicts],
    };
  }

  const hudMenu = qaUi?.hudMenu && typeof qaUi.hudMenu === 'object' ? {
    id: cleanText(qaUi.hudMenu.id, 80), title: cleanText(qaUi.hudMenu.title, 80),
    selectedIndex: Number.isInteger(qaUi.hudMenu.selectedIndex) ? qaUi.hudMenu.selectedIndex : null,
    options: Array.isArray(qaUi.hudMenu.options) ? qaUi.hudMenu.options.slice(0, 32).map((option, index) => ({
      index: Number.isInteger(option?.index) ? option.index : index,
      id: cleanText(option?.id, 40), targetId: option?.targetId ? cleanText(option.targetId, 80) : null,
      text: cleanText(option?.text, 80),
      seconds: Number.isFinite(option?.seconds) ? option.seconds : 0,
      hold: option?.hold === true,
      blocked: option?.blocked ? cleanText(option.blocked, 120) : null,
      missingTool: option?.missingTool === true,
    })) : [],
  } : null;
  const hud = {
    menu: hudMenu,
    targets: Array.isArray(qaUi?.hudTargets) ? qaUi.hudTargets.slice(0, 32).map(target => ({
      id: cleanText(target?.id, 80), title: cleanText(target?.title, 80),
      optionCount: Number.isInteger(target?.optionCount) ? target.optionCount : null,
    })) : [],
  };
  const qaInteractRects = Array.isArray(qaUi?.interactRects) ? qaUi.interactRects.slice(0, 32).map((item, index) => ({
    index: Number.isInteger(item?.index) ? item.index : index,
    text: cleanText(item?.text, 100), slot: item?.slot ? cleanText(item.slot, 40) : null,
    rect: item?.rect && brokerRectVisible(item.rect, vp) ? item.rect : null,
  })) : [];
  const entryControls = dom?.interact?.controls ?? [];
  for (const control of entryControls) {
    if (!control.rect || !brokerRectVisible(control.rect, vp)) {
      control.clickable = false;
      if (control.visible) conflicts.push('entry-control-out-of-viewport');
    }
    if (qaInteractRects.length && control.text) {
      const matches = qaInteractRects.filter(item => item.rect && item.text &&
        (item.text === control.text || control.ariaLabel.includes(item.text) || item.text.includes(control.ariaLabel)));
      if (matches.length > 1) conflicts.push('entry-qa-coordinate-ambiguous');
      else if (matches.length === 1) {
        const dx = Math.abs(matches[0].rect.devCx - control.rect.devCx);
        const dy = Math.abs(matches[0].rect.devCy - control.rect.devCy);
        if (!Number.isFinite(dx) || !Number.isFinite(dy) || dx > tolerancePx || dy > tolerancePx)
          conflicts.push('entry-coordinate-mismatch');
      }
    }
  }
  return {
    ok: true, conflicts: [...new Set(conflicts)],
    dialogue, hud, entryControls, qaInteractRects,
    viewport: vp, displayMapping: mapping,
    sources: {qaUi: Boolean(qaUi?.ok), dom: Boolean(dom)},
    domInteract: dom?.interact ?? null,
  };
}

/**
 * Build one fully bound read snapshot from raw QA host/status, projected QA UI,
 * raw CDP DOM observation and display mapping. Computes the same scene token
 * formula as `device/qa-story.mjs`/`qa-motion.mjs` so UI and story snapshots
 * can be compared for same-connection/same-actor/same-scene identity. Returns
 * `{ok:false, reason}` when QA status/agent/viewport cannot be bound.
 */
export function buildBrokerReadSnapshot({
  rawHost = null, rawStatus = null, qaUi = null, rawDom = null, displayMapping = null,
  sampleSeq = null, startedAtMs = null, nowMs = null, transportUpperMs = 200, tolerancePx = 12,
} = {}) {
  if (!Number.isSafeInteger(sampleSeq) || sampleSeq < 1) return {ok: false, reason: 'oracle-invalid: broker-sample-seq-invalid'};
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(nowMs) || nowMs < startedAtMs || !Number.isFinite(transportUpperMs) || transportUpperMs < 0)
    return {ok: false, reason: 'oracle-invalid: broker-read-clock-invalid'};
  const agent = selectSceneAgent(rawHost);
  if (!agent) return {ok: false, reason: 'oracle-invalid: broker-scene-agent-unavailable'};
  if (!rawStatus || rawStatus.ok !== true) return {ok: false, reason: 'oracle-invalid: broker-status-unavailable'};
  const status = projectQaStatus(rawStatus);
  const c = status.connection ?? {}, p = status.player ?? {}, scene = status.scene ?? {};
  const ready = status.host?.kind === 'hybrid-scene' && status.host?.hybrid?.host3dWorldReady === true &&
    c.hasServer === true && c.routeReady === true && c.helloReceived === true && c.awaitingInit === false &&
    p.present === true && p.alive === true && Number.isSafeInteger(p.id) &&
    [p.x, p.y, p.z].every(Number.isFinite) && typeof scene.locId === 'string' && scene.locId.length > 0;
  if (!ready) return {ok: false, reason: 'oracle-invalid: broker-status-not-ready'};
  const sceneToken = createQaSceneToken({agentId: agent.agentId, connection: c, actor: p.id, map: scene.locId});
  if (!sceneToken) return {ok: false, reason: 'oracle-invalid: broker-scene-token-unavailable'};
  if (c.accountTag === null || c.accountTag === undefined) return {ok: false, reason: 'oracle-invalid: broker-account-unbound'};
  const viewport = status.host?.viewport ?? rawDom?.viewport ?? null;
  const normalized = normalizeBrokerUi({qaUi, rawDom, viewport, displayMapping, tolerancePx});
  if (!normalized.ok) return {ok: false, reason: `oracle-invalid: ${normalized.reason}`};
  const ageMsUpper = Math.max(0, Math.ceil(nowMs - startedAtMs)) + Math.max(0, Math.ceil(transportUpperMs));
  const connectionId = `wire:${c.wireEpoch}:init:${c.initLoadGen}`;
  return {
    ok: true,
    sampleSeq,
    sampledAtMonoMs: nowMs,
    ageMsUpper,
    sceneToken,
    panelsOpen: qaUi?.panelsOpen === true,
    topPanel: qaUi?.topPanel ?? null,
    binding: {
      sceneToken, connectionId, sceneInstance: `${scene.locId}:${connectionId}`,
      realm: c.realmId ?? null, epoch: c.realmEpoch ?? null, realmScene: c.realmScene ?? null,
      actorId: p.id, sceneLocId: scene.locId, accountTag: c.accountTag,
      wireEpoch: c.wireEpoch, initLoadGen: c.initLoadGen, locSeq: c.locSeq,
    },
    viewport: normalized.viewport, displayMapping: normalized.displayMapping,
    conflicts: normalized.conflicts,
    sources: normalized.sources,
    dialogue: normalized.dialogue, hud: normalized.hud,
    entryControls: normalized.entryControls, qaInteractRects: normalized.qaInteractRects,
  };
}

/** Create a read-only scene WebView CDP session using the broker UI expression. */
export function createBrokerUiSession(options = {}) {
  return createSceneCdpSession({...options, expression: BROKER_UI_READ_EXPRESSION});
}

/**
 * Read-only scene WebView DOM expression for the mobile black-market trade view.
 * Product oracles: `ui-components/mobile/economy/market-trade-view/index.ts:161`
 * (`data-rn-component="market-trade-view"`), `shop-offer-card/index.ts:209,218,222`
 * (`st-${state}` / `data-offer-state` / `data-offer`) and
 * `market-trade-view/detailPane.ts:68,89-108` (`data-mtv-action="primary"`).
 * Bounded semantic ids/states/geometry only; never clicks, focuses, mutates or
 * reads storage/cookies. Separate from BROKER_UI_READ_EXPRESSION so already
 * verified specs keep their exact observation contract.
 */
export const MARKET_UI_READ_EXPRESSION = `(() => {
  const MAX = 32;
  const clean = (v, lim = 120) => String(v == null ? "" : v).replace(/\\s+/g, " ").trim().slice(0, lim);
  const viewport = {
    cssW: Math.max(0, Math.round(window.innerWidth || 0)),
    cssH: Math.max(0, Math.round(window.innerHeight || 0)),
    dpr: Number(window.devicePixelRatio) > 0 ? Number(window.devicePixelRatio) : 0,
  };
  const rectOf = el => {
    try {
      const r = el.getBoundingClientRect();
      if (!r || !(r.width > 1) || !(r.height > 1)) return null;
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    } catch { return null; }
  };
  const visible = el => {
    if (!el) return false;
    try {
      const st = window.getComputedStyle(el);
      if (!st || st.display === "none" || st.visibility === "hidden" || Number(st.opacity) === 0) return false;
      const r = rectOf(el);
      return Boolean(r && r.x + r.w > 0 && r.y + r.h > 0 && r.x < window.innerWidth && r.y < window.innerHeight);
    } catch { return false; }
  };
  const market = { present: false, visible: false, shop: null, cards: [],
    primary: { present: false, visible: false, disabled: null, action: null, boxCss: null },
    panelClose: { present: false, visible: false, boxCss: null } };
  const closeEl = document.querySelector('button[data-rn-component="dismiss"], [data-rn-action="close"], [data-rn-part="close"], .rn-modal-close, .rn-sheet-close, .panel-x');
  const closeVis = visible(closeEl);
  market.panelClose = { present: Boolean(closeEl), visible: closeVis, boxCss: closeVis ? rectOf(closeEl) : null };
  const root = document.querySelector('[data-rn-component="market-trade-view"], [data-panel="shop"], [data-rn-component*="market"]');
  if (root) {
    const cardEls = [...root.querySelectorAll("[data-offer]")].slice(0, MAX);
    market.cards = cardEls.map((el, i) => {
      const r = rectOf(el);
      const vis = visible(el);
      const cls = [...el.classList].find(c => c.indexOf("st-") === 0);
      return {
        index: i,
        offer: clean(el.getAttribute("data-offer") || "", 80) || null,
        state: clean(el.getAttribute("data-offer-state") || (cls ? cls.slice(3) : ""), 40) || null,
        disabled: el.getAttribute("aria-disabled") === "true" || el.disabled === true,
        visible: vis,
        boxCss: vis ? r : null,
      };
    });
    const btn = root.querySelector('[data-mtv-action="primary"], [data-mtv-action="buy"], [data-action-id="buy"]');
    if (btn) {
      const vis = visible(btn);
      market.primary = {
        present: true, visible: vis,
        disabled: btn.disabled === true || btn.getAttribute("aria-disabled") === "true",
        action: clean(btn.getAttribute("data-mtv-action") || btn.getAttribute("data-action-id") || "primary", 40),
        boxCss: vis ? rectOf(btn) : null,
      };
    }
    market.present = true;
    market.visible = visible(root);
    market.shop = clean(root.getAttribute("data-shop") || root.getAttribute("data-panel") || "", 40) || null;
  }
  return { ok: true, origin: typeof location.origin === "string" ? location.origin : "", viewport, market };
})()`;

/** Normalize the raw market DOM observation into bounded CSS/device rectangles. Pure. */
export function projectMarketDomObservation(raw) {
  if (!raw || raw.ok !== true) return null;
  const viewport = normalizeViewport(raw.viewport);
  if (!viewport) return null;
  const toRect = box => projectBrokerRect(box, viewport.dpr);
  const m = raw.market && typeof raw.market === 'object' ? raw.market : null;
  const cards = Array.isArray(m?.cards) ? m.cards.slice(0, 32).map((card, index) => {
    const rect = toRect(card?.boxCss);
    return {
      index: Number.isInteger(card?.index) ? card.index : index,
      offer: typeof card?.offer === 'string' ? cleanText(card.offer, 80) : null,
      state: typeof card?.state === 'string' ? cleanText(card.state, 40) : null,
      disabled: card?.disabled === true,
      visible: card?.visible === true && rect !== null,
      rect,
    };
  }) : [];
  const primaryRect = toRect(m?.primary?.boxCss);
  const closeRect = toRect(m?.panelClose?.boxCss);
  return {
    viewport,
    market: {
      present: m?.present === true, visible: m?.visible === true,
      shop: typeof m?.shop === 'string' ? cleanText(m.shop, 40) : null,
      panelClose: {present: m?.panelClose?.present === true,
        visible: m?.panelClose?.visible === true && closeRect !== null, rect: closeRect},
      cards,
      primary: {
        present: m?.primary?.present === true,
        visible: m?.primary?.visible === true && primaryRect !== null,
        disabled: m?.primary?.disabled === true,
        action: typeof m?.primary?.action === 'string' ? cleanText(m.primary.action, 40) : null,
        rect: primaryRect,
      },
    },
  };
}

/** Create a read-only scene WebView CDP session using the market UI expression. */
export function createMarketUiSession(options = {}) {
  return createSceneCdpSession({...options, expression: MARKET_UI_READ_EXPRESSION});
}
