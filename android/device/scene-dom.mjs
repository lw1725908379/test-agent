/**
 * Read-only scene WebView DOM projection for Android UI semantics the QA HTTP
 * interface does not expose: touch-control rects/modes, mobile weapon-slot
 * lock state, action-progress classes, interact-row rects, hint-card primary
 * button and toast presence.
 *
 * Layer: device. Wraps `createSceneCdpSession` (owned forward belongs to the
 * caller); `read()` performs one read-only Runtime.evaluate and returns a
 * bounded projection; `overlayAct()` sends a whitelisted product action over
 * the exposed overlay bridge (`type='act'` -> `g.act`). No credentials, raw
 * DOM or unbounded text leave this module. Identity itself is NOT inferred
 * here: the authoritative identity oracle is QA `/__qa/status` player.identity
 * (product `location.ts syncPlayer` copies `p.identity` to `ch.faction`).
 */
import {createSceneCdpSession, SCENE_OVERLAY_ALLOWED_ACTIONS} from './scene-leave-cdp.mjs';
import {ECONOMY_ACTIONS} from '../flows/economy-actions.mjs';
import {GANG_ACTIONS} from '../flows/gang-actions.mjs';

/** Product actions this device layer may send over `__rnOverlayIngest` act. */
export const HUD_DOM_ALLOWED_ACTIONS = Object.freeze([
  ...SCENE_OVERLAY_ALLOWED_ACTIONS,
  ...ECONOMY_ACTIONS,
  // Same command as the product maskUp key handler (`ui/panels/city.ts`: g.act("player.becomeCriminal", {})).
  'player.becomeCriminal',
  // Same command as the mobile inventory drop-cash confirm
  // (`ui-mobile/panels/inventory.ts:101` -> `player.dropCash`, `player.ts:1184`).
  // Used only by the shared test-account cleanup helper to zero carried cash in
  // place (single-item `cash_1` removal is rejected server-side, `tools.ts:740`).
  'player.dropCash',
  // Drop cargo while carrying (mobile fire button drop mode -> tap('dropCargo')).
  'ctl.dropCargo',
  // Police field shout / surrender (`ui-mobile/hud.ts:2617` same command as the
  // tactical button). Specs prefer real touch on `.field-police-action-btn`;
  // this whitelist is the fail-closed fallback when the button rect is missing.
  'police.surrenderOrShout',
  // Arrested player bid (`ui-mobile/panels/police.ts:187` onSubmitBribe).
  'police.offerBribe',
  // Bribe departure confirm (`human.ts:607-613` confirmBribeExit).
  'police.confirmBribeExit',
  // Give-up while downed (`ui-mobile/hud.ts:2870` ctl.giveUp). Specs prefer
  // hold on `[data-tctl=giveUp]`; whitelist is the fallback.
  'ctl.giveUp',
  ...GANG_ACTIONS,
]);

export const HUD_DOM_READ_EXPRESSION = `(() => {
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
  const controls = [...document.querySelectorAll(".touch-layer .ctl[data-tctl]")].slice(0, 48).map(el => ({
    id: clean(el.getAttribute("data-tctl"), 40),
    mode: el.dataset && el.dataset.mode ? clean(el.dataset.mode, 24) : null,
    ariaLabel: clean(el.getAttribute("aria-label"), 80),
    pressed: el.getAttribute("aria-pressed"),
    disabled: el.disabled === true || el.getAttribute("aria-disabled") === "true" || el.classList.contains("disabled"),
    className: clean(el.className, 140),
    rect: rectOf(el),
    visible: visible(el),
  }));
  // Mobile field HUD puts the bag on TouchPad (data-tctl=bag); desktop keeps .hud .bag button.
  // Product: hud.ts:2059 mobileLayout comment; pad.ts maps bag -> inventory.
  const bagButtonEl = document.querySelector('.touch-layer .ctl[data-tctl="bag"]')
    || document.querySelector('.hud .bag button');
  const bagButton = bagButtonEl ? {
    ariaLabel: clean(bagButtonEl.getAttribute('aria-label'), 40),
    disabled: bagButtonEl.disabled === true || bagButtonEl.getAttribute('aria-disabled') === 'true'
      || bagButtonEl.classList.contains('disabled'),
    rect: rectOf(bagButtonEl), visible: visible(bagButtonEl),
  } : null;
  const weaponRoot = document.querySelector('[data-rn-component="quick-weapons"], [data-hud="weapons"]');
  const weaponSlots = weaponRoot ? [...weaponRoot.querySelectorAll(".wpn")].slice(0, 4).map(el => ({
    slot: el.getAttribute("data-slot"),
    locked: el.classList.contains("locked"),
    empty: el.classList.contains("empty"),
    selected: el.classList.contains("sel") || el.classList.contains("selected"),
    rect: rectOf(el),
    visible: visible(el),
  })) : [];
  const actionEl = document.querySelector('[data-rn-component="action-progress"], [data-hud="action"]');
  const action = actionEl ? {
    present: true,
    visible: visible(actionEl),
    on: actionEl.classList.contains("on"),
    error: actionEl.classList.contains("is-error"),
    supply: actionEl.classList.contains("using-supply"),
    label: clean(actionEl.textContent, 120),
  } : { present: false, visible: false, on: false, error: false, supply: false, label: "" };
  const buffs = [...document.querySelectorAll(".hud-buffs .buff-chip")].slice(0, 16).map(el => ({
    className: clean(el.className, 80),
    ariaLabel: clean(el.getAttribute("aria-label"), 80),
    title: clean(el.getAttribute("title"), 80),
  }));
  const fieldRoleEl = document.querySelector(".hud-field-role");
  const tacticalRoot = document.querySelector(".field-police-action");
  const tacticalBtn = tacticalRoot ? tacticalRoot.querySelector(".field-police-action-btn") : null;
  const tacticalAction = {
    present: Boolean(tacticalRoot),
    hidden: tacticalRoot ? tacticalRoot.hidden === true : null,
    role: tacticalBtn && tacticalBtn.dataset ? clean(tacticalBtn.dataset.role, 24) || null : null,
    ariaLabel: tacticalBtn ? clean(tacticalBtn.getAttribute("aria-label"), 60) : "",
    disabled: tacticalBtn ? tacticalBtn.disabled === true : null,
    // Real touch target for the product field action (police shout/siren, criminal
    // maskUp). Projected so specs never guess coordinates.
    rect: tacticalBtn ? rectOf(tacticalBtn) : null,
  };
  // Police desk business views. Selectors are the product's own semantic
  // attributes (data-rn-component / data-preset / data-confirm-action /
  // data-bribe-action), never labels or class-name styling.
  const policeEquipRoot = document.querySelector('[data-rn-component="police-equip-view"]');
  const policeEquip = policeEquipRoot && visible(policeEquipRoot) ? {
    cards: [...policeEquipRoot.querySelectorAll('[data-rn-component="loadout-card"][data-preset]')].slice(0, 8).map(card => {
      const selectBtn = card.querySelector('[data-rn-part="selection-card"]');
      return {
        preset: clean(card.getAttribute("data-preset"), 24),
        selected: card.getAttribute("data-selected") === "true" || card.classList.contains("is-selected"),
        active: card.classList.contains("is-active"),
        locked: card.classList.contains("is-locked"),
        rect: rectOf(card),
        selectRect: selectBtn ? rectOf(selectBtn) : null,
      };
    }),
    actions: [...policeEquipRoot.querySelectorAll(".rn-pev-action-slot")].slice(0, 4).map(slot => {
      const btn = slot.querySelector("button");
      return {
        kind: clean(slot.getAttribute("data-action-kind"), 16),
        disabled: btn ? (btn.disabled === true || btn.getAttribute("aria-disabled") === "true") : null,
        rect: btn ? rectOf(btn) : null,
      };
    }),
  } : null;
  const policeDutyRoot = document.querySelector('[data-rn-component="police-duty-dialog"]');
  const confirmAction = (root, action) => {
    const btn = root ? root.querySelector('[data-confirm-action="' + action + '"]') : null;
    return btn ? {
      disabled: btn.disabled === true || btn.getAttribute("aria-disabled") === "true",
      rect: rectOf(btn),
    } : null;
  };
  const policeDuty = policeDutyRoot && visible(policeDutyRoot) ? {
    confirm: confirmAction(policeDutyRoot, "ok"),
    cancel: confirmAction(policeDutyRoot, "cancel"),
    // 「本次执勤收入」是产品结束执勤确认页自带的金额读数；这是 Android 端
    // 唯一可见的 shift.earnings 表面（QA status 不投影 police 档案）。
    earningsText: clean(policeDutyRoot.querySelector(".rn-pduty-earnings")?.textContent, 40),
  } : null;
  const bribeRoot = document.querySelector('[data-rn-component="bribe-offer-list"]');
  const bribeOffers = bribeRoot && visible(bribeRoot) ? {
    offers: [...bribeRoot.querySelectorAll('[data-rn-component="bribe-offer"]')].slice(0, 6).map(card => {
      const accept = card.querySelector('[data-bribe-action="accept"]');
      const reject = card.querySelector('[data-bribe-action="reject"]');
      return {
        offerId: clean(card.getAttribute("data-offer-id"), 24),
        state: clean(card.getAttribute("data-state"), 24),
        amountText: clean(card.querySelector('.rn-bribe-amount')?.textContent, 40),
        acceptDisabled: accept ? (accept.disabled === true || accept.getAttribute("aria-disabled") === "true") : null,
        acceptRect: accept ? rectOf(accept) : null,
        rejectRect: reject ? rectOf(reject) : null,
      };
    }),
  } : null;
  // Death / bribe / arrest result overlay is a HUD component, not a #ui .panel.
  // waitPanels(['downed']) cannot see it (ui-components/mobile/hud/downed-overlay/index.ts:79).
  const downedRoot = document.querySelector('[data-rn-component="downed-overlay"]');
  const downedStage = downedRoot ? downedRoot.querySelector("[data-result]") : null;
  const downedOverlay = downedRoot && (downedRoot.classList.contains("on") || visible(downedRoot)) ? {
    present: true,
    cause: downedStage ? clean(downedStage.getAttribute("data-result"), 16) : null,
    buttons: [...downedRoot.querySelectorAll("button, [role='button']")].filter(visible).slice(0, 8).map(btn => ({
      kind: btn.classList.contains("rn-action-primary") || btn.getAttribute("data-rn-kind") === "primary" ? "primary"
        : (btn.disabled === true || btn.getAttribute("aria-disabled") === "true" ? "unavailable" : "secondary"),
      disabled: btn.disabled === true || btn.getAttribute("aria-disabled") === "true"
        || btn.classList.contains("is-unavailable"),
      rect: rectOf(btn),
    })),
  } : { present: false, cause: null, buttons: [] };
  const arrestRoot = document.querySelector('[data-rn-component="arrest-bribe-dialog"]');
  const arrestSubmit = arrestRoot ? arrestRoot.querySelector('[data-arrest-action="submit"]') : null;
  const arrestBribe = arrestRoot && visible(arrestRoot) ? {
    present: true,
    mode: clean(arrestRoot.getAttribute("data-arrest-mode"), 24) || null,
    submitDisabled: arrestSubmit
      ? (arrestSubmit.disabled === true || arrestSubmit.getAttribute("aria-disabled") === "true") : null,
    submitRect: arrestSubmit ? rectOf(arrestSubmit) : null,
  } : { present: false, mode: null, submitDisabled: null, submitRect: null };
  // Anchor-tolerant collection: PC uses the product menu model as authority,
  // so DOM rows are only an optional real-touch surface. Collect semantic
  // attribute carriers across UI revisions instead of one hard-coded class.
  const interactSelectors = [
    '.rn-si-item[data-rn-component="scene-interact"]',
    '[data-rn-component="scene-interact-row"]',
    '[data-rn-component="scene-interact-list"] button',
    '[data-rn-slot="interact"] button',
    '.rn-scene-interact-row', '.world-menu-option', '[data-option-id]'
  ];
  const rowSeen = new Set();
  const rowEls = [];
  for (const sel of interactSelectors) {
    for (const el of document.querySelectorAll(sel)) {
      if (rowSeen.has(el)) continue;
      rowSeen.add(el);
      rowEls.push(el);
    }
  }
  const interactItems = rowEls.slice(0, 24).map(el => {
    const optionId = el.getAttribute("data-option-id") || el.getAttribute("data-option") || el.getAttribute("data-id");
    return {
      optionId: optionId ? clean(optionId, 120) : null,
      component: clean(el.getAttribute("data-rn-component"), 40),
      slot: clean(el.getAttribute("data-rn-slot"), 40),
      state: el.getAttribute("data-state") ? clean(el.getAttribute("data-state"), 24) : null,
      busy: el.getAttribute("data-rn-busy") === "true" || el.getAttribute("aria-busy") === "true",
      ariaLabel: clean(el.getAttribute("aria-label"), 120),
      rect: rectOf(el),
      visible: visible(el),
    };
  });
  let hintCard = { present: false, visible: false, buttons: [] };
  const hintRoot = document.querySelector('[data-rn-component="feature-hint-card"]');
  if (hintRoot) {
    const buttons = [...hintRoot.querySelectorAll("button, [role='button']")].slice(0, 12).map(el => {
      let bg = null;
      try { bg = window.getComputedStyle(el).backgroundColor; } catch {}
      return {
        kind: el.getAttribute("data-rn-kind") || null,
        action: el.getAttribute("data-action") || null,
        className: clean(el.className, 100),
        disabled: el.disabled === true || el.getAttribute("aria-disabled") === "true",
        bgColor: bg ? clean(bg, 40) : null,
        rect: rectOf(el),
        visible: visible(el),
      };
    });
    hintCard = { present: true, visible: visible(hintRoot), buttons };
  }
  const panelIds = [...document.querySelectorAll("#ui .panel[data-panel]")]
    .filter(el => visible(el))
    .map(el => clean(el.getAttribute("data-panel"), 40))
    .filter(Boolean)
    .slice(0, 16);
  const panels = [...document.querySelectorAll("#ui .panel[data-panel]")]
    .filter(el => visible(el))
    .slice(0, 8)
    .map(el => ({
      id: clean(el.getAttribute("data-panel"), 40),
      role: el.getAttribute("role") ? clean(el.getAttribute("role"), 20) : null,
      buttons: [...el.querySelectorAll("button, [role='button']")].filter(visible).slice(0, 12).map(b => ({
        kind: b.getAttribute("data-rn-kind")
          || (b.classList.contains("rn-action-primary") ? "primary"
            : (b.classList.contains("rn-action-secondary") ? "secondary" : null)),
        className: clean(b.className, 100),
        text: clean(b.textContent, 40),
        disabled: b.disabled === true || b.getAttribute("aria-disabled") === "true",
        rect: rectOf(b),
      })),
    }))
    .filter(panel => panel.id);
  let panelCloseRect = null;
  try {
    const closeEl = document.querySelector('[data-rn-action="close"], [data-rn-part="close"], .rn-modal-close, .rn-sheet-close, .panel-x');
    panelCloseRect = closeEl && visible(closeEl) ? rectOf(closeEl) : null;
    if (!panelCloseRect) {
      const closeRe = /^(✕|×|x|esc|ESC|关闭|返回|取消)$/;
      for (const btn of document.querySelectorAll("#ui .panel[data-panel] button, #ui .panel[data-panel] [role='button']")) {
        if (!visible(btn)) continue;
        if (closeRe.test(clean(btn.textContent, 20))) { panelCloseRect = rectOf(btn); break; }
      }
    }
  } catch { panelCloseRect = null; }
  let toastNodes = [];
  try {
    toastNodes = [
      ...document.querySelectorAll(".rn-common-tips .rn-tips-body"),
      ...document.querySelectorAll(".rn-common-hint"),
      ...document.querySelectorAll(".rn-common-hint-host .rn-common-hint"),
      ...document.querySelectorAll(".field-notification:not([hidden])"),
      ...document.querySelectorAll(".field-notice-rail .rn-common-hint"),
      ...document.querySelectorAll('[data-hud="field-notices"] .rn-common-hint'),
      ...document.querySelectorAll(".hud-toasts > *"),
    ];
  } catch { toastNodes = []; }
  const toasts = toastNodes
    .filter(el => visible(el))
    .map(el => clean(el.textContent, 180))
    .filter(Boolean)
    .slice(-8);
  let currencyBalances = [];
  try { currencyBalances = [...document.querySelectorAll('[data-rn-component="currency-bar"] [data-currency-kind]')]
    .filter(visible)
    .slice(0, 12)
    .map(entry => ({
      kind: clean(entry.getAttribute("data-currency-kind"), 24),
      value: clean(entry.querySelector(".rn-currency-value")?.textContent, 48),
      ariaLabel: clean(entry.getAttribute("aria-label"), 80),
    }));
  } catch { currencyBalances = []; }
  let tradeViews = [];
  try { tradeViews = [...document.querySelectorAll('.rn-pc-fence-trade-view, .rn-pc-smuggler-trade-view, [data-rn-component="fence-trade-view"], [data-rn-component="smuggler-trade-view"]')]
    .filter(visible)
    .slice(0, 4)
    .map(view => {
      const component = view.getAttribute('data-rn-component');
      const mobileFence = component === 'fence-trade-view';
      const mobileSmuggler = component === 'smuggler-trade-view';
      const mobile = mobileFence || mobileSmuggler;
      const fence = mobileFence || view.classList.contains('rn-pc-fence-trade-view');
      const prefix = mobile ? (fence ? 'rn-ftv' : 'rn-stv') : (fence ? 'rn-pc-fence' : 'rn-pc-smuggler');
      const payout = mobile ? null : view.querySelector('.' + prefix + '-payout');
      const quotePane = mobile ? view.querySelector(fence ? '.rn-ftv-pane--quote' : '.rn-stv-pane--quote') : null;
      const primary = mobile
        ? (quotePane?.querySelector('[data-trade-action="primary"]')
          || quotePane?.querySelector('[data-base-studio-action="primary"]')
          || quotePane?.querySelector('[data-rn-kind="primary"]'))
        : view.querySelector('.' + prefix + '-primary');
      const cashZoneEl = mobile ? view.querySelector('[data-cash-zone-state]') : null;
      const cashZoneState = cashZoneEl?.getAttribute('data-cash-zone-state') ?? null;
      const cashZone = cashZoneEl ? {
        visible: visible(cashZoneEl),
        state: clean(cashZoneState, 24),
        title: clean(cashZoneEl.querySelector('.' + prefix + '-cz-title')?.textContent, 80),
        amount: clean(cashZoneEl.querySelector('.' + prefix + '-cz-amount')?.textContent, 48),
        badge: clean(cashZoneEl.querySelector('.' + prefix + '-cz-badge')?.textContent, 48),
        splitText: clean(cashZoneEl.querySelector('.' + prefix + '-cz-split')?.textContent, 64),
        detail: clean(cashZoneEl.querySelector('.' + prefix + '-cz-detail')?.textContent, 100),
      } : null;
      const summarySelector = mobile
        ? (fence ? '.rn-ftv-pane--quote .rn-ftv-kv' : '.rn-stv-pane--quote .rn-stv-kv')
        : (fence ? '.rn-pc-fence-summary-row' : '.rn-pc-smuggler-summary-row');
      const mobileSlots = mobileFence
        ? [...view.querySelectorAll('.rn-ftv-pane [data-rn-component="item-slot"]')].slice(0, 24).map((slot, idx) => {
          const side = slot.closest('.rn-ftv-pane--bag') ? 'bag' : 'pending';
          const state = ['filled', 'empty', 'locked'].find(value => slot.classList.contains(value)) ?? null;
          return {
            slot: clean(slot.getAttribute('data-slot-key') ?? slot.getAttribute('data-slot') ?? ('slot-' + idx), 80),
            side,
            state,
            label: clean(slot.getAttribute('aria-label'), 100),
            selected: slot.getAttribute('aria-pressed') === 'true' || slot.classList.contains('is-sel'),
            disabled: slot.disabled === true || slot.getAttribute('aria-disabled') === 'true' || slot.classList.contains('is-disabled'),
            unsellable: slot.getAttribute('data-unsellable') === 'true',
            inBatch: false,
            price: clean(slot.querySelector('.rn-slot-price')?.textContent, 32),
            count: clean(slot.querySelector('.rn-slot-count, [data-item-count]')?.textContent, 24),
            rect: rectOf(slot),
            visible: visible(slot),
          };
        })
        : mobileSmuggler
          ? [...view.querySelectorAll('.rn-stv-slot')].slice(0, 24).map((slot, idx) => {
            const classes = ['filled', 'drop-ready', 'empty'].filter(value => slot.classList.contains(value) || slot.classList.contains('is-' + value));
            const state = classes.includes('drop-ready') ? 'drop-ready' : (classes[0] ?? null);
            return {
              slot: clean(slot.getAttribute('data-slot-key') ?? slot.getAttribute('data-slot') ?? ('slot-' + idx), 80),
              side: 'vehicle',
              state,
              label: clean(slot.getAttribute('aria-label') || slot.querySelector('.rn-stv-slot-name')?.textContent, 100),
              selected: slot.getAttribute('aria-pressed') === 'true' || slot.classList.contains('is-selected'),
              disabled: slot.disabled === true || slot.getAttribute('aria-disabled') === 'true',
              unsellable: false,
              inBatch: slot.hasAttribute('data-in-batch'),
              price: clean(slot.querySelector('.rn-stv-slot-price')?.textContent, 32),
              count: '',
              rect: rectOf(slot),
              visible: visible(slot),
            };
          })
          : null;
      const mobileHandEl = mobileSmuggler ? view.querySelector('.rn-stv-hand') : null;
      const mobileHand = mobileHandEl ? {
        hasCargo: !mobileHandEl.classList.contains('is-empty'),
        included: mobileHandEl.hasAttribute('data-in-batch'),
        selected: mobileHandEl.getAttribute('aria-pressed') === 'true' || mobileHandEl.classList.contains('is-selected'),
        disabled: mobileHandEl.disabled === true || mobileHandEl.getAttribute('aria-disabled') === 'true',
        title: clean(mobileHandEl.querySelector('.rn-stv-hand-copy strong')?.textContent, 80),
        subtitle: clean(mobileHandEl.querySelector('.rn-stv-hand-copy span')?.textContent, 100),
        badge: clean(mobileHandEl.querySelector('.rn-stv-pill')?.textContent, 48),
        rect: rectOf(mobileHandEl),
        visible: visible(mobileHandEl),
      } : null;
      const mobileQueueEl = mobileSmuggler ? view.querySelector('.rn-stv-queue') : null;
      const mobileQueue = mobileQueueEl ? {
        visible: visible(mobileQueueEl),
        label: clean(mobileQueueEl.children[0]?.textContent, 64),
        value: clean(mobileQueueEl.querySelector('strong')?.textContent, 120),
      } : null;
      const payoutVisible = mobile
        ? Boolean(cashZone?.visible && ['is-protected', 'is-exposed'].includes(cashZone.state) && cashZone.amount)
        : visible(payout);
      return {
        kind: fence ? 'fence' : 'smuggler',
        mobile,
        panelId: view.closest('#ui .panel[data-panel]')?.getAttribute('data-panel') ?? null,
        rect: rectOf(view),
        payoutVisible,
        payoutAmount: mobile ? (payoutVisible ? cashZone.amount : '') : clean(payout?.querySelector('.' + prefix + '-payout-val')?.textContent, 48),
        summary: [...view.querySelectorAll(summarySelector)].slice(0, 8).map(row => ({
          label: mobile
            ? clean(row.querySelector('.' + prefix + '-k')?.textContent, 48)
            : clean(row.children[0]?.textContent, 48),
          value: mobile
            ? clean(row.querySelector('.' + prefix + '-v')?.textContent, 48)
            : clean(row.querySelector('.' + prefix + '-summary-val')?.textContent, 48),
          emphasis: mobile
            ? row.classList.contains('is-total') || row.getAttribute('data-emphasis') === 'true'
            : row.getAttribute('data-emphasis') === 'true',
        })),
        slots: mobile ? mobileSlots : (fence ? [...view.querySelectorAll('.rn-pc-fence-slot')].slice(0, 24).map(slot => ({
          slot: clean(slot.getAttribute('data-slot'), 24),
          label: clean(slot.getAttribute('aria-label'), 100),
          selected: slot.getAttribute('data-selected') === 'true',
          price: clean(slot.querySelector('.' + prefix + '-slot-price')?.textContent, 32),
          count: clean(slot.querySelector('.' + prefix + '-slot-count')?.textContent, 24),
          rect: rectOf(slot),
          visible: visible(slot),
        })) : []),
        ...(mobile ? {cashZone, hand: mobileHand, queue: mobileQueue} : {}),
        primaryButton: primary ? {
          disabled: primary.disabled === true || primary.getAttribute('aria-disabled') === 'true'
            || (mobile && primary.getAttribute('data-rn-gated') === 'true'),
          label: clean(primary.textContent, 64),
          rect: rectOf(primary),
        } : null,
      };
    });
  } catch { tradeViews = []; }
  // Stable mobile inventory component attributes are exposed by the product's
  // bag-inventory-view/item-grid/item-slot components. Keep this read-only and
  // bounded; labels are evidence for matching a rendered slot, never a pass
  // oracle by themselves.
  let itemGrids = [];
  try { itemGrids = [...document.querySelectorAll('[data-rn-component="item-grid"]')]
    .filter(visible)
    .slice(0, 8)
    .map(grid => ({
      kind: clean(grid.getAttribute("data-grid-kind"), 24),
      variant: clean(grid.getAttribute("data-grid-variant"), 24) || null,
      empty: grid.getAttribute("data-empty") === "true",
      rect: rectOf(grid),
      slots: [...grid.querySelectorAll('[data-rn-component="item-slot"]')].slice(0, 64).map(slot => ({
        slot: slot.getAttribute("data-slot") ? clean(slot.getAttribute("data-slot"), 24) : null,
        kind: clean(slot.getAttribute("data-slot-kind"), 24) || null,
        variant: clean(slot.getAttribute("data-slot-variant"), 24) || null,
        state: slot.classList.contains("filled") ? "filled"
          : slot.classList.contains("locked") ? "locked"
            : slot.classList.contains("empty") ? "empty" : null,
        selected: slot.classList.contains("is-sel") || slot.getAttribute("aria-pressed") === "true",
        disabled: slot.disabled === true || slot.getAttribute("aria-disabled") === "true" || slot.classList.contains("is-disabled"),
        eligible: slot.getAttribute("data-bag-eligible") === "true",
        dim: slot.getAttribute("data-bag-dim") === "true",
        reveal: slot.classList.contains("rv-open") ? "open"
          : slot.classList.contains("rv-scan") ? "scan"
            : slot.classList.contains("rv-close") ? "closed" : null,
        label: clean(slot.getAttribute("aria-label"), 100),
        count: clean(slot.querySelector(".rn-slot-count")?.textContent, 24),
        price: clean(slot.querySelector(".rn-slot-price")?.textContent, 32),
        rect: rectOf(slot),
        visible: visible(slot),
      })),
    }));
  } catch { itemGrids = []; }
  let bagViews = [];
  try { bagViews = [...document.querySelectorAll('[data-rn-component="bag-inventory-view"]')]
    .filter(visible)
    .slice(0, 6)
    .map(view => {
      const header = view.querySelector('[data-rn-component="bag-capacity-header"]');
      const ratioText = clean(header?.querySelector("strong")?.textContent, 24);
      const ratio = /^(\\d+)\\s*\\/\\s*(\\d+)$/.exec(ratioText);
      // Container column footer primary action ("全部拿走"): product class only.
      const takeAllBtn = view.querySelector('.rn-biv-takeall-slot button');
      return {
        mode: clean(view.getAttribute("data-biv-mode"), 24) || null,
        readOnly: view.getAttribute("data-biv-readonly") === "true",
        ratioText,
        used: ratio ? Number(ratio[1]) : null,
        capacity: ratio ? Number(ratio[2]) : null,
        rect: rectOf(view),
        takeAllRect: takeAllBtn ? rectOf(takeAllBtn) : null,
        takeAllDisabled: takeAllBtn
          ? (takeAllBtn.disabled === true || takeAllBtn.getAttribute("aria-disabled") === "true") : null,
      };
    });
  } catch { bagViews = []; }
  const emptyGangLand = {
    hub: { present: false, mode: null, tabs: [], stats: [], membersText: "", footer: [] },
    clanEdit: { present: false, mode: null, saveDisabled: true, saveRect: null },
    deposit: { present: false, submitDisabled: true, submitRect: null },
    pyramid: { present: false, currentTierId: null, tierIds: [], nextStepPresent: false, sites: [] },
    taxDesk: { present: false, claimRect: null, claimDisabled: true },
    chat: { present: false, activeTab: null, tabs: [], messageCount: 0 },
  };
  let gangLand = emptyGangLand;
  try {
  const gangHubEl = document.querySelector('[data-rn-component="gang-hub-view"]');
  const clanEditEl = document.querySelector('[data-rn-component="clan-edit"]');
  const depositEl = document.querySelector('[data-rn-component="gang-deposit-dialog"]');
  const pyramidEl = document.querySelector('[data-rn-component="pyramid-view"]');
  const taxDeskEl = document.querySelector('[data-rn-component="tax-desk"]');
  const chatPanelEl = document.querySelector('[data-panel="chat"], [data-rn-component="chat-panel"], .rn-chat-host');
  gangLand = {
    hub: gangHubEl && visible(gangHubEl) ? {
      present: true,
      mode: clean(gangHubEl.getAttribute("data-rn-mode"), 24) || null,
      tabs: [...gangHubEl.querySelectorAll("[data-tab]")].slice(0, 8).map(btn => ({
        id: clean(btn.getAttribute("data-tab"), 24),
        selected: btn.getAttribute("aria-selected") === "true" || btn.classList.contains("is-active") || btn.classList.contains("is-current"),
        rect: rectOf(btn),
      })),
      stats: [...gangHubEl.querySelectorAll(".rn-ghv-stat")].slice(0, 12).map(tile => ({
        id: clean(tile.getAttribute("data-stat-id"), 24) || null,
        key: clean(tile.querySelector(".rn-ghv-stat-k")?.textContent, 40),
        value: clean(tile.querySelector(".rn-ghv-stat-v")?.textContent, 48),
      })),
      membersText: clean([...gangHubEl.querySelectorAll(".rn-ghv-stat-v")].map(el => el.textContent).find(t => /\\d+\\s*\\/\\s*\\d+/.test(String(t || ""))), 24),
      footer: [...gangHubEl.querySelectorAll("footer button, .rn-ghv-bar button")].slice(0, 8).map(btn => ({
        id: clean(btn.getAttribute("data-action-id") || btn.getAttribute("data-studio-action") || btn.getAttribute("aria-label"), 40),
        disabled: btn.disabled === true || btn.getAttribute("aria-disabled") === "true",
        kind: clean(btn.getAttribute("data-rn-kind"), 24) || null,
        rect: rectOf(btn),
      })),
    } : { present: false, mode: null, tabs: [], stats: [], membersText: "", footer: [] },
    clanEdit: clanEditEl && visible(clanEditEl) ? {
      present: true,
      mode: clean(clanEditEl.getAttribute("data-clan-edit-mode"), 24) || null,
      saveDisabled: Boolean(clanEditEl.querySelector('[data-ce-action="save"]')?.disabled),
      saveRect: rectOf(clanEditEl.querySelector('[data-ce-action="save"]')),
    } : { present: false, mode: null, saveDisabled: true, saveRect: null },
    deposit: depositEl && visible(depositEl) ? {
      present: true,
      submitDisabled: Boolean(depositEl.querySelector(".rn-gdd-footer button[data-rn-kind=primary], .rn-gdd-footer button:last-of-type")?.disabled),
      submitRect: rectOf(depositEl.querySelector(".rn-gdd-footer [data-rn-kind=primary]") || depositEl.querySelector(".rn-gdd-footer button:last-of-type")),
    } : { present: false, submitDisabled: true, submitRect: null },
    pyramid: pyramidEl && visible(pyramidEl) ? {
      present: true,
      currentTierId: clean(pyramidEl.querySelector("[data-tier-id][aria-current], .is-current[data-tier-id]")?.getAttribute("data-tier-id"), 40) || null,
      tierIds: [...pyramidEl.querySelectorAll("[data-tier-id]")].slice(0, 8).map(row => clean(row.getAttribute("data-tier-id"), 40)).filter(Boolean),
      nextStepPresent: Boolean(pyramidEl.querySelector('[data-row="next"]')),
      sites: [...pyramidEl.querySelectorAll("[data-settlement-id]")].slice(0, 8).map(row => ({
        id: clean(row.getAttribute("data-settlement-id"), 40),
        taxText: clean(row.textContent, 80),
      })),
    } : { present: false, currentTierId: null, tierIds: [], nextStepPresent: false, sites: [] },
    taxDesk: taxDeskEl && visible(taxDeskEl) ? {
      present: true,
      claimRect: rectOf(taxDeskEl.querySelector('[data-tax-action="claim-due"], [data-tax-action="collect-tax"]')),
      claimDisabled: Boolean(taxDeskEl.querySelector('[data-tax-action="claim-due"], [data-tax-action="collect-tax"]')?.disabled),
    } : { present: false, claimRect: null, claimDisabled: true },
    chat: chatPanelEl && visible(chatPanelEl) ? {
      present: true,
      activeTab: clean(chatPanelEl.getAttribute("data-channel"), 24) || clean(chatPanelEl.querySelector("[data-tab][aria-selected=true], [data-tab].is-active")?.getAttribute("data-tab"), 24) || null,
      tabs: [...chatPanelEl.querySelectorAll("[data-tab]")].slice(0, 8).map(btn => ({
        id: clean(btn.getAttribute("data-tab"), 24),
        selected: btn.getAttribute("aria-selected") === "true" || btn.classList.contains("is-active"),
        rect: rectOf(btn),
      })),
      messageCount: Math.min(64, chatPanelEl.querySelectorAll("[data-rn-component=chat-message], .rn-cp-msg").length),
    } : { present: false, activeTab: null, tabs: [], messageCount: 0 },
  };
  } catch { gangLand = emptyGangLand; }
  let detentionNotice = {visible: false, phase: null, remainingText: ""};
  try {
    const detEl = document.querySelector('[data-rn-component="detention-notice"], [data-hud="detention"]');
    if (detEl && !detEl.hidden) {
      detentionNotice = {
        visible: true,
        phase: clean(detEl.getAttribute("data-phase"), 16) || null,
        remainingText: clean(detEl.querySelector(".rn-detention-time")?.textContent, 16),
      };
    }
  } catch { detentionNotice = {visible: false, phase: null, remainingText: ""}; }
  return {
    ok: true,
    url: typeof location.href === "string" ? location.href.slice(0, 512) : "",
    origin: typeof location.origin === "string" ? location.origin : "",
    title: clean(document.title, 80),
    readyState: typeof document.readyState === "string" ? document.readyState : "",
    viewport,
    controls,
    bagButton,
    weaponSlots,
    action,
    buffs,
    fieldRole: fieldRoleEl ? clean(fieldRoleEl.textContent, 60) : "",
    fieldIdentityPresent: Boolean(document.querySelector(".hud-field-identity")),
    tacticalAction,
    interactItems,
    hintCard,
    panelIds,
    panels,
    panelCloseRect,
    toasts,
    currencyBalances,
    tradeViews,
    itemGrids,
    bagViews,
    policeEquip,
    policeDuty,
    bribeOffers,
    downedOverlay,
    arrestBribe,
    gangLand,
    detentionNotice,
  };
})()`;

const cleanText = (value, limit = 120) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, limit) : '';
const finiteOrNull = value => Number.isFinite(value) ? value : null;
const projectRect = value => {
  if (!value || typeof value !== 'object') return null;
  const {x, y, w, h} = value;
  if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return null;
  return {x, y, w, h};
};

/** Project raw `__rnOverlayIngest`-visible DOM facts into a bounded snapshot. */
export function projectHudDom(raw) {
  if (!raw || typeof raw !== 'object' || raw.ok !== true) {
    return {ok: false, reason: typeof raw?.reason === 'string' ? raw.reason.slice(0, 80) : 'dom-unavailable'};
  }
  const vp = raw.viewport && typeof raw.viewport === 'object' ? raw.viewport : {};
  const viewport = {
    cssW: Number.isFinite(vp.cssW) && vp.cssW > 0 ? Math.round(vp.cssW) : 0,
    cssH: Number.isFinite(vp.cssH) && vp.cssH > 0 ? Math.round(vp.cssH) : 0,
    dpr: Number.isFinite(vp.dpr) && vp.dpr > 0 ? vp.dpr : 0,
  };
  const controls = Array.isArray(raw.controls) ? raw.controls.slice(0, 48).map(c => ({
    id: cleanText(c?.id, 40),
    mode: typeof c?.mode === 'string' && c.mode ? c.mode.slice(0, 24) : null,
    ariaLabel: cleanText(c?.ariaLabel, 80),
    pressed: typeof c?.pressed === 'string' ? c.pressed.slice(0, 12) : null,
    disabled: c?.disabled === true,
    className: cleanText(c?.className, 140),
    rect: projectRect(c?.rect),
    visible: c?.visible === true,
  })).filter(c => c.id) : [];
  const weaponSlots = Array.isArray(raw.weaponSlots) ? raw.weaponSlots.slice(0, 4).map(s => ({
    slot: typeof s?.slot === 'string' ? s.slot.slice(0, 8) : null,
    locked: s?.locked === true,
    empty: s?.empty === true,
    selected: s?.selected === true,
    rect: projectRect(s?.rect),
    visible: s?.visible === true,
  })) : [];
  const bagButton = raw.bagButton && typeof raw.bagButton === 'object' ? {
    ariaLabel: cleanText(raw.bagButton.ariaLabel, 40),
    disabled: raw.bagButton.disabled === true,
    rect: projectRect(raw.bagButton.rect),
    visible: raw.bagButton.visible === true,
  } : null;
  const a = raw.action && typeof raw.action === 'object' ? raw.action : {};
  const action = {
    present: a.present === true,
    visible: a.visible === true,
    on: a.on === true,
    error: a.error === true,
    supply: a.supply === true,
    label: cleanText(a.label, 120),
  };
  const buffs = Array.isArray(raw.buffs) ? raw.buffs.slice(0, 16).map(b => ({
    className: cleanText(b?.className, 80),
    ariaLabel: cleanText(b?.ariaLabel, 80),
    title: cleanText(b?.title, 80),
  })) : [];
  const t = raw.tacticalAction && typeof raw.tacticalAction === 'object' ? raw.tacticalAction : {};
  const tacticalAction = {
    present: t.present === true,
    hidden: typeof t.hidden === 'boolean' ? t.hidden : null,
    role: typeof t.role === 'string' && t.role ? t.role.slice(0, 24) : null,
    ariaLabel: cleanText(t.ariaLabel, 60),
    disabled: typeof t.disabled === 'boolean' ? t.disabled : null,
    rect: projectRect(t.rect),
  };
  // Police desk surfaces (equip / duty confirm / bribe offers) projected from the
  // product's semantic attributes so specs drive them by real touch only.
  const policeEquip = raw.policeEquip && typeof raw.policeEquip === 'object' ? {
    cards: Array.isArray(raw.policeEquip.cards) ? raw.policeEquip.cards.slice(0, 8).map(card => ({
      preset: cleanText(card?.preset, 24),
      selected: card?.selected === true,
      active: card?.active === true,
      locked: card?.locked === true,
      rect: projectRect(card?.rect),
      selectRect: projectRect(card?.selectRect),
    })).filter(card => card.preset) : [],
    actions: Array.isArray(raw.policeEquip.actions) ? raw.policeEquip.actions.slice(0, 4).map(action => ({
      kind: action?.kind === 'primary' || action?.kind === 'secondary' ? action.kind : null,
      disabled: typeof action?.disabled === 'boolean' ? action.disabled : null,
      rect: projectRect(action?.rect),
    })).filter(action => action.rect) : [],
  } : null;
  const policeDuty = raw.policeDuty && typeof raw.policeDuty === 'object' ? {
    confirm: raw.policeDuty.confirm ? {
      disabled: raw.policeDuty.confirm.disabled === true,
      rect: projectRect(raw.policeDuty.confirm.rect),
    } : null,
    cancel: raw.policeDuty.cancel ? {
      disabled: raw.policeDuty.cancel.disabled === true,
      rect: projectRect(raw.policeDuty.cancel.rect),
    } : null,
    earningsText: cleanText(raw.policeDuty.earningsText, 40),
  } : null;
  const bribeOffers = raw.bribeOffers && typeof raw.bribeOffers === 'object' ? {
    offers: Array.isArray(raw.bribeOffers.offers) ? raw.bribeOffers.offers.slice(0, 6).map(card => ({
      offerId: cleanText(card?.offerId, 24),
      state: cleanText(card?.state, 24),
      amountText: cleanText(card?.amountText, 40),
      acceptDisabled: typeof card?.acceptDisabled === 'boolean' ? card.acceptDisabled : null,
      acceptRect: projectRect(card?.acceptRect),
      rejectRect: projectRect(card?.rejectRect),
    })).filter(card => card.offerId || card.acceptRect) : [],
  } : null;
  const downedRaw = raw.downedOverlay && typeof raw.downedOverlay === 'object' ? raw.downedOverlay : {};
  const downedOverlay = {
    present: downedRaw.present === true,
    cause: typeof downedRaw.cause === 'string' && downedRaw.cause ? downedRaw.cause.slice(0, 16) : null,
    buttons: Array.isArray(downedRaw.buttons) ? downedRaw.buttons.slice(0, 8).map(btn => ({
      kind: btn?.kind === 'primary' || btn?.kind === 'secondary' || btn?.kind === 'unavailable' ? btn.kind : null,
      disabled: btn?.disabled === true,
      rect: projectRect(btn?.rect),
    })).filter(btn => btn.rect) : [],
  };
  const arrestRaw = raw.arrestBribe && typeof raw.arrestBribe === 'object' ? raw.arrestBribe : {};
  const arrestBribe = {
    present: arrestRaw.present === true,
    mode: typeof arrestRaw.mode === 'string' && arrestRaw.mode ? arrestRaw.mode.slice(0, 24) : null,
    submitDisabled: typeof arrestRaw.submitDisabled === 'boolean' ? arrestRaw.submitDisabled : null,
    submitRect: projectRect(arrestRaw.submitRect),
  };
  const interactItems = Array.isArray(raw.interactItems) ? raw.interactItems.slice(0, 24).map(i => {
    const rawId = typeof i?.optionId === 'string' && i.optionId ? i.optionId.slice(0, 140) : null;
    let menuId = null, option = null, targetId = null;
    if (rawId && rawId.startsWith('[')) {
      try {
        const arr = JSON.parse(rawId);
        if (Array.isArray(arr)) {
          menuId = typeof arr[0] === 'string' ? arr[0].slice(0, 90) : null;
          option = typeof arr[1] === 'string' ? arr[1].slice(0, 40) : null;
          targetId = typeof arr[2] === 'string' ? arr[2].slice(0, 80) : null;
        }
      } catch { /* keep raw id only */ }
    }
    return {
      optionId: rawId,
      menuId, option, targetId,
      state: typeof i?.state === 'string' && i.state ? i.state.slice(0, 24) : null,
      busy: i?.busy === true,
      ariaLabel: cleanText(i?.ariaLabel, 120),
      rect: projectRect(i?.rect),
      visible: i?.visible === true,
    };
  }) : [];
  const h = raw.hintCard && typeof raw.hintCard === 'object' ? raw.hintCard : {};
  const hintCard = {
    present: h.present === true,
    visible: h.visible === true,
    buttons: Array.isArray(h.buttons) ? h.buttons.slice(0, 12).map(b => ({
      kind: typeof b?.kind === 'string' && b.kind ? b.kind.slice(0, 24) : null,
      action: typeof b?.action === 'string' && b.action ? b.action.slice(0, 32) : null,
      className: cleanText(b?.className, 100),
      disabled: b?.disabled === true,
      bgColor: cleanText(b?.bgColor, 40),
      rect: projectRect(b?.rect),
      visible: b?.visible === true,
    })) : [],
  };
  const panels = Array.isArray(raw.panels) ? raw.panels.slice(0, 8).map(panel => ({
    id: cleanText(panel?.id, 40),
    role: typeof panel?.role === 'string' && panel.role ? panel.role.slice(0, 20) : null,
    buttons: Array.isArray(panel?.buttons) ? panel.buttons.slice(0, 12).map(b => ({
      kind: typeof b?.kind === 'string' && b.kind ? b.kind.slice(0, 24)
        : /(?:fence|smuggler)-primary/.test(String(b?.className ?? '')) ? 'primary' : null,
      className: cleanText(b?.className, 100),
      text: cleanText(b?.text, 40),
      disabled: b?.disabled === true,
      rect: projectRect(b?.rect),
    })).filter(b => b.rect) : [],
  })).filter(panel => panel.id) : [];
  const panelCloseRect = projectRect(raw.panelCloseRect);
  const itemGrids = Array.isArray(raw.itemGrids) ? raw.itemGrids.slice(0, 8).map(grid => ({
    kind: cleanText(grid?.kind, 24),
    variant: typeof grid?.variant === 'string' && grid.variant ? grid.variant.slice(0, 24) : null,
    empty: grid?.empty === true,
    rect: projectRect(grid?.rect),
    slots: Array.isArray(grid?.slots) ? grid.slots.slice(0, 64).map(slot => ({
      slot: typeof slot?.slot === 'string' && slot.slot ? slot.slot.slice(0, 24) : null,
      kind: typeof slot?.kind === 'string' && slot.kind ? slot.kind.slice(0, 24) : null,
      variant: typeof slot?.variant === 'string' && slot.variant ? slot.variant.slice(0, 24) : null,
      state: ['filled', 'empty', 'locked'].includes(slot?.state) ? slot.state : null,
      selected: slot?.selected === true,
      disabled: slot?.disabled === true,
      eligible: slot?.eligible === true,
      dim: slot?.dim === true,
      reveal: ['open', 'scan', 'closed'].includes(slot?.reveal) ? slot.reveal : null,
      label: cleanText(slot?.label, 100),
      count: cleanText(slot?.count, 24),
      price: cleanText(slot?.price, 32),
      rect: projectRect(slot?.rect),
      visible: slot?.visible === true,
    })) : [],
  })) : [];
  const bagViews = Array.isArray(raw.bagViews) ? raw.bagViews.slice(0, 6).map(view => ({
    mode: typeof view?.mode === 'string' && view.mode ? view.mode.slice(0, 24) : null,
    readOnly: view?.readOnly === true,
    ratioText: cleanText(view?.ratioText, 24),
    used: Number.isSafeInteger(view?.used) && view.used >= 0 ? view.used : null,
    capacity: Number.isSafeInteger(view?.capacity) && view.capacity >= 0 ? view.capacity : null,
    rect: projectRect(view?.rect),
    takeAllRect: projectRect(view?.takeAllRect),
    takeAllDisabled: typeof view?.takeAllDisabled === 'boolean' ? view.takeAllDisabled : null,
  })) : [];
  const currencyBalances = Array.isArray(raw.currencyBalances) ? raw.currencyBalances.slice(0, 12).map(balance => ({
    kind: cleanText(balance?.kind, 24), value: cleanText(balance?.value, 48),
    ariaLabel: cleanText(balance?.ariaLabel, 80),
  })) : [];
  const tradeViews = Array.isArray(raw.tradeViews) ? raw.tradeViews.slice(0, 4).map(view => {
    const mobile = view?.mobile === true;
    const normalized = {
      kind: view?.kind === 'fence' || view?.kind === 'smuggler' ? view.kind : null,
      panelId: typeof view?.panelId === 'string' && view.panelId ? view.panelId.slice(0, 40) : null,
      rect: projectRect(view?.rect),
      payoutVisible: view?.payoutVisible === true,
      payoutAmount: cleanText(view?.payoutAmount, 48),
      summary: Array.isArray(view?.summary) ? view.summary.slice(0, 8).map(row => ({
        label: cleanText(row?.label, 48), value: cleanText(row?.value, 48), emphasis: row?.emphasis === true,
      })) : [],
      slots: Array.isArray(view?.slots) ? view.slots.slice(0, 24).map(slot => ({
        slot: typeof slot?.slot === 'string' && slot.slot ? slot.slot.slice(0, mobile ? 80 : 24) : null,
        label: cleanText(slot?.label, 100), selected: slot?.selected === true,
        price: cleanText(slot?.price, 32), count: cleanText(slot?.count, 24),
        rect: projectRect(slot?.rect), visible: slot?.visible === true,
        ...(mobile ? {
          side: ['bag', 'pending', 'vehicle'].includes(slot?.side) ? slot.side : null,
          state: ['filled', 'empty', 'locked', 'drop-ready'].includes(slot?.state) ? slot.state : null,
          disabled: slot?.disabled === true,
          unsellable: slot?.unsellable === true,
          inBatch: slot?.inBatch === true,
        } : {}),
      })) : [],
      primaryButton: view?.primaryButton && typeof view.primaryButton === 'object' ? {
        disabled: view.primaryButton.disabled === true,
        label: cleanText(view.primaryButton.label, 64),
        rect: projectRect(view.primaryButton.rect),
      } : null,
    };
    if (!mobile) return normalized;
    const cash = view?.cashZone && typeof view.cashZone === 'object' ? view.cashZone : null;
    const hand = view?.hand && typeof view.hand === 'object' ? view.hand : null;
    const queue = view?.queue && typeof view.queue === 'object' ? view.queue : null;
    normalized.cashZone = cash ? {
      visible: cash.visible === true,
      state: ['idle', 'is-protected', 'is-exposed', 'is-other'].includes(cash.state) ? cash.state : null,
      title: cleanText(cash.title, 80), amount: cleanText(cash.amount, 48),
      badge: cleanText(cash.badge, 48), splitText: cleanText(cash.splitText, 64), detail: cleanText(cash.detail, 100),
    } : null;
    normalized.hand = hand ? {
      hasCargo: hand.hasCargo === true, included: hand.included === true, selected: hand.selected === true,
      disabled: hand.disabled === true, title: cleanText(hand.title, 80), subtitle: cleanText(hand.subtitle, 100),
      badge: cleanText(hand.badge, 48), rect: projectRect(hand.rect), visible: hand.visible === true,
    } : null;
    normalized.queue = queue ? {
      visible: queue.visible === true, label: cleanText(queue.label, 64), value: cleanText(queue.value, 120),
    } : null;
    return normalized;
  }) : [];
  return {
    ok: true,
    url: cleanText(raw.url, 512),
    origin: cleanText(raw.origin, 160),
    title: cleanText(raw.title, 80),
    readyState: cleanText(raw.readyState, 24),
    viewport,
    controls,
    bagButton,
    weaponSlots,
    action,
    buffs,
    fieldRole: cleanText(raw.fieldRole, 60),
    fieldIdentityPresent: raw.fieldIdentityPresent === true,
    tacticalAction,
    interactItems,
    hintCard,
    panelIds: Array.isArray(raw.panelIds) ? raw.panelIds.slice(0, 16).map(x => cleanText(x, 40)).filter(Boolean) : [],
    panels,
    panelCloseRect,
    toasts: Array.isArray(raw.toasts) ? raw.toasts.slice(-8).map(x => cleanText(x, 180)).filter(Boolean) : [],
    currencyBalances,
    tradeViews,
    itemGrids,
    bagViews,
    policeEquip,
    policeDuty,
    bribeOffers,
    downedOverlay,
    arrestBribe,
    gangLand: projectGangLand(raw.gangLand),
    detentionNotice: {
      visible: raw.detentionNotice?.visible === true,
      phase: raw.detentionNotice?.phase === 'held' || raw.detentionNotice?.phase === 'entry'
        ? raw.detentionNotice.phase : null,
      remainingText: cleanText(raw.detentionNotice?.remainingText, 16),
    },
  };
}

function projectGangLand(raw) {
  if (!raw || typeof raw !== 'object') {
    return {
      hub: {present: false, mode: null, tabs: [], stats: [], membersText: '', footer: []},
      clanEdit: {present: false, mode: null, saveDisabled: true, saveRect: null},
      deposit: {present: false, submitDisabled: true, submitRect: null},
      pyramid: {present: false, currentTierId: null, tierIds: [], nextStepPresent: false, sites: []},
      taxDesk: {present: false, claimRect: null, claimDisabled: true},
      chat: {present: false, activeTab: null, tabs: [], messageCount: 0},
    };
  }
  const hub = raw.hub && typeof raw.hub === 'object' ? raw.hub : {};
  const pyramid = raw.pyramid && typeof raw.pyramid === 'object' ? raw.pyramid : {};
  const chat = raw.chat && typeof raw.chat === 'object' ? raw.chat : {};
  const clanEdit = raw.clanEdit && typeof raw.clanEdit === 'object' ? raw.clanEdit : {};
  const deposit = raw.deposit && typeof raw.deposit === 'object' ? raw.deposit : {};
  const taxDesk = raw.taxDesk && typeof raw.taxDesk === 'object' ? raw.taxDesk : {};
  return {
    hub: {
      present: hub.present === true,
      mode: cleanText(hub.mode, 24) || null,
      tabs: Array.isArray(hub.tabs) ? hub.tabs.slice(0, 8).map(t => ({
        id: cleanText(t?.id, 24), selected: t?.selected === true, rect: projectRect(t?.rect),
      })) : [],
      stats: Array.isArray(hub.stats) ? hub.stats.slice(0, 12).map(s => ({
        id: cleanText(s?.id, 24) || null, key: cleanText(s?.key, 40), value: cleanText(s?.value, 48),
      })) : [],
      membersText: cleanText(hub.membersText, 24),
      footer: Array.isArray(hub.footer) ? hub.footer.slice(0, 8).map(b => ({
        id: cleanText(b?.id, 40), disabled: b?.disabled === true, kind: cleanText(b?.kind, 24) || null,
        rect: projectRect(b?.rect),
      })) : [],
    },
    clanEdit: {
      present: clanEdit.present === true,
      mode: cleanText(clanEdit.mode, 24) || null,
      saveDisabled: clanEdit.saveDisabled === true,
      saveRect: projectRect(clanEdit.saveRect),
    },
    deposit: {
      present: deposit.present === true,
      submitDisabled: deposit.submitDisabled === true,
      submitRect: projectRect(deposit.submitRect),
    },
    pyramid: {
      present: pyramid.present === true,
      currentTierId: cleanText(pyramid.currentTierId, 40) || null,
      tierIds: Array.isArray(pyramid.tierIds) ? pyramid.tierIds.slice(0, 8).map(id => cleanText(id, 40)).filter(Boolean) : [],
      nextStepPresent: pyramid.nextStepPresent === true,
      sites: Array.isArray(pyramid.sites) ? pyramid.sites.slice(0, 8).map(s => ({
        id: cleanText(s?.id, 40), taxText: cleanText(s?.taxText, 80),
      })) : [],
    },
    taxDesk: {
      present: taxDesk.present === true,
      claimRect: projectRect(taxDesk.claimRect),
      claimDisabled: taxDesk.claimDisabled === true,
    },
    chat: {
      present: chat.present === true,
      activeTab: cleanText(chat.activeTab, 24) || null,
      tabs: Array.isArray(chat.tabs) ? chat.tabs.slice(0, 8).map(t => ({
        id: cleanText(t?.id, 24), selected: t?.selected === true, rect: projectRect(t?.rect),
      })) : [],
      messageCount: Number.isSafeInteger(chat.messageCount) && chat.messageCount >= 0 ? Math.min(64, chat.messageCount) : 0,
    },
  };
}

/**
 * Build a bound read-only DOM/overlay session over a caller-owned forward base.
 * `read()` never writes; `overlayAct()` only accepts `HUD_DOM_ALLOWED_ACTIONS`.
 */
export function createHudDomSession({
  base, packageName, timeoutMs = 6000, signal = null,
  WebSocketImpl = globalThis.WebSocket, fetchImpl = globalThis.fetch,
  allowedOverlayActions = HUD_DOM_ALLOWED_ACTIONS,
} = {}) {
  const session = createSceneCdpSession({
    base, packageName, timeoutMs, signal, WebSocketImpl, fetchImpl,
    expression: HUD_DOM_READ_EXPRESSION, allowedOverlayActions,
  });
  return {
    async read() {
      const raw = await session.observe();
      return projectHudDom(raw);
    },
    async overlayAct(action, args = {}) {
      if (typeof action !== 'string' || !allowedOverlayActions.includes(action))
        throw new Error('env-block: overlay-action-not-allowed');
      const result = await session.overlayIngest({type: 'act', action, args});
      return {sent: result.sent === true, reason: result.reason ?? null, origin: result.origin ?? null,
        targetTag: result.targetTag ?? null};
    },
    discover: session.discover,
    evidence: session.evidence,
    session,
  };
}
