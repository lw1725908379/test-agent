/**
 * 短连单个页面的 CDP WebSocket（不用 Playwright connectOverCDP）。
 * 连上会占渲染线程，所以只在点「传送 / 拉取」时打开，用完立刻 ws.close()。
 */
import fs from "node:fs";

export async function listTargets(port) {
  const r = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2500) });
  const j = await r.json();
  return Array.isArray(j) ? j : [];
}

export async function browserWsUrl(port) {
  const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2500) });
  const j = await r.json();
  return j.webSocketDebuggerUrl || null;
}

function openCdp(wsUrl, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error("cdp-open-timeout"));
    }, timeoutMs);
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      const send = (method, params = {}, ms = 20_000) => {
        const n = ++id;
        return new Promise((res, rej) => {
          const t = setTimeout(() => {
            pending.delete(n);
            rej(new Error(`cdp-timeout:${method}`));
          }, ms);
          pending.set(n, {
            resolve: (v) => { clearTimeout(t); res(v); },
            reject: (e) => { clearTimeout(t); rej(e); },
          });
          ws.send(JSON.stringify({ id: n, method, params }));
        });
      };
      resolve({
        send,
        close: () => { try { ws.close(); } catch { /* ignore */ } },
      });
    });
    ws.addEventListener("error", (e) => {
      clearTimeout(timer);
      reject(e.error || new Error("cdp-ws-error"));
    });
    ws.addEventListener("message", (ev) => {
      let msg;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      if (!msg.id || !pending.has(msg.id)) return;
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else p.resolve(msg.result);
    });
  });
}

function toExpression(fn, arg) {
  const src = fn.toString();
  if (arg === undefined) return `(${src})()`;
  return `(${src})(${JSON.stringify(arg)})`;
}

function makePage(session, tab) {
  let href = tab.url || "";
  const evaluate = async (fn, arg) => {
    const expression = toExpression(fn, arg);
    const r = await session.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    }, 25_000);
    if (r?.exceptionDetails) {
      const t = r.exceptionDetails.exception?.description || r.exceptionDetails.text;
      throw new Error(t || "evaluate-exception");
    }
    href = (await session.send("Runtime.evaluate", {
      expression: "location.href", returnByValue: true,
    }).catch(() => ({ result: { value: href } })))?.result?.value || href;
    return r?.result?.value;
  };
  return {
    url: () => href,
    evaluate,
    waitForTimeout: (ms) => new Promise((r) => setTimeout(r, ms)),
    async waitForURL(pred, { timeout = 30_000 } = {}) {
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        const now = await evaluate(() => location.href).catch(() => href);
        href = now || href;
        try {
          if (pred(new URL(href))) return;
        } catch { /* ignore */ }
        await new Promise((r) => setTimeout(r, 400));
      }
      throw new Error("waitForURL-timeout");
    },
    async screenshot({ path } = {}) {
      const shot = await session.send("Page.captureScreenshot", { format: "png" }, 10_000);
      if (path && shot?.data) fs.writeFileSync(path, Buffer.from(shot.data, "base64"));
      return shot?.data || null;
    },
    isClosed: () => false,
    async goto(url) {
      await session.send("Page.navigate", { url });
      href = url;
    },
    close: async () => {},
    cdp: session,
  };
}

export async function withGamePage(port, fn) {
  const list = await listTargets(port);
  const tab = list.find((t) => t.type === "page" && /\/game/i.test(t.url || "") && t.webSocketDebuggerUrl);
  if (!tab) throw new Error("no-game-page");
  const session = await openCdp(tab.webSocketDebuggerUrl);
  await session.send("Runtime.enable").catch(() => {});
  await session.send("Page.enable").catch(() => {});
  const page = makePage(session, tab);
  try { return await fn(page); }
  finally {
    await session.send("Runtime.disable").catch(() => {});
    await session.send("Page.disable").catch(() => {});
    session.close();
    await new Promise((r) => setTimeout(r, 250));
  }
}

export async function withBoardFetch(port, info, { timeoutMs = 300_000 } = {}) {
  const browserUrl = await browserWsUrl(port);
  if (!browserUrl) throw new Error("no-browser-ws");
  const browser = await openCdp(browserUrl);
  let targetId = null;
  try {
    const created = await browser.send("Target.createTarget", { url: info.url });
    targetId = created.targetId;
    const t0 = Date.now();
    let last = { ok: false };
    while (Date.now() - t0 < timeoutMs) {
      const list = await listTargets(port);
      const tab = list.find((t) => t.id === targetId || (t.type === "page" && String(t.url || "").startsWith(info.origin)));
      if (tab?.webSocketDebuggerUrl) {
        const pageSession = await openCdp(tab.webSocketDebuggerUrl);
        try {
          last = await pageSession.send("Runtime.evaluate", {
            expression: toExpression(async (api) => {
              try {
                const r = await fetch(api, { credentials: "same-origin", cache: "no-store" });
                const text = await r.text();
                try {
                  const j = JSON.parse(text);
                  const arr = Array.isArray(j) ? j : (j.tasks || j.data?.tasks || []);
                  return { ok: Array.isArray(arr), tasks: arr, status: r.status, href: location.href };
                } catch { return { ok: false, status: r.status, href: location.href }; }
              } catch (e) { return { ok: false, error: String(e?.message ?? e), href: location.href }; }
            }, info.api),
            awaitPromise: true,
            returnByValue: true,
          }, 20_000);
          last = last?.result?.value || last;
          if (last?.ok) return last;
        } finally {
          pageSession.close();
        }
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    return last?.ok ? last : { ok: false, reason: `board-timeout(${timeoutMs}ms)` };
  } finally {
    if (targetId) await browser.send("Target.closeTarget", { targetId }).catch(() => {});
    browser.close();
  }
}
