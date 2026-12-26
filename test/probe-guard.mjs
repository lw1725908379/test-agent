import { chromium } from "playwright";

const PORT = Number(process.env.RN_PORT || 9380);
const browser = await chromium.connectOverCDP("http://127.0.0.1:" + PORT, { timeout: 8000 });
const ctx = browser.contexts()[0];
const pages = ctx.pages().filter((p) => !p.isClosed() && !p.url().startsWith("devtools://"));
const page = pages.find((p) => /rn-test|zaohua\.top\/game/.test(p.url())) || pages[pages.length - 1];
if (!page) {
  console.log(JSON.stringify({ ok: false, reason: "game-page-not-found" }));
  await browser.close();
  process.exit(1);
}

const out = await page.evaluate(() => {
  const visible = (e) => e.offsetParent !== null;
  const panels = [...document.querySelectorAll(
    ".dialog-shell,.intake-file,.intake-card,.modal,[class*='modal'],[class*='popup'],[class*='confirm']"
  )]
    .filter(visible)
    .map((e) => ({ cls: String(e.className).slice(0, 80), text: (e.innerText || "").replace(/\s+/g, " ").slice(0, 100) }));
  return {
    url: location.href.slice(0, 140),
    loc: window.__game?.loc?.def?.id ?? null,
    guard: {
      version: window.__rnDismiss ?? null,
      aliveMs: Date.now() - (window.__rnDismissAlive || 0),
      paused: Number(window.__rnDismissPauseUntil || 0) > Date.now(),
    },
    dismissLog: (window.__dismissLog || []).slice(-10),
    visiblePanels: panels,
  };
});
console.log(JSON.stringify(out, null, 2));
await browser.close();
