/**
 * Shell popup guard: detects the wipe-report result page and returns it to the
 * Red Name account. Layer: reusable flow called by popup-daemon.mjs (and tests).
 * I/O: read-only locator checks plus a single actionability-checked click; identity
 * verification is delegated to the caller. `seen` is caller-owned mutable state
 * that prevents double-clicks and is reset on verify failure.
 */
import { setTimeout as delay } from 'node:timers/promises';

/**
 * Inspect one popup cycle: returns 'waiting' when absent, 'target-unavailable' for
 * ambiguous/missing buttons, 'awaiting-dismissal' after a click, or 'clicked' after
 * verifying identity and clicking. Caller-supplied `verify()` must throw to abort;
 * on throw, `seen.clicked` is reset so a later poll may retry. Never clicks an
 * arbitrary primary button.
 */
export async function guardPopup(app, verify, seen) {
  const panel = app.page.locator('[data-result-page="wipeReport"]:visible');
  const count = await panel.count();
  if (count === 0) { seen.clicked = false; return 'waiting'; }
  if (count !== 1) return 'target-unavailable';
  if (seen.clicked) return 'awaiting-dismissal';
  const action = panel.getByRole('button', {name: /^(返回红名号|Return to (the )?Red Name)$/i});
  if (await action.count() !== 1 || !await action.isVisible() || !await action.isEnabled())
    return 'target-unavailable';
  seen.clicked = true;
  // Locator click rechecks actionability at dispatch; never fall back to an arbitrary primary button.
  try { await verify(); }
  catch (error) { seen.clicked = false; throw error; }
  await action.click({timeout:2500});
  return 'clicked';
}

/**
 * Loop guardPopup until `stopped()` is true, reconnecting the shell on failure.
 * `connect()` must return a bound app with assertBound()/close(); `verify(app)` is
 * the identity gate; `report(status)` receives each cycle's status; `scanUnity()`
 * optionally supplies a Unity fallback status. Always closes the last opened app.
 */
export async function runPopupGuard({connect, verify, report, stopped, scanUnity}) {
  let app, seen = {};
  try {
    while (!stopped()) {
      try {
        app ??= await connect();
        await app.assertBound();
        report(await guardPopup(app, () => verify(app), seen));
      } catch {
        if (app) await app.close().catch(() => {});
        app = null;
        let status;
        try { status=scanUnity?.(); } catch { status='unity-scan-failed'; }
        report(status&&status!=='not-unity'?status:'shell-unavailable-or-action-interrupted');
      }
      await delay(1000);
    }
  } finally { if (app) await app.close(); }
}
