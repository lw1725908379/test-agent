/**
 * session-bootstrap：preflight 前的页面恢复/免登录注入。
 *
 * 解决：
 *  - 游戏停在「界面方案/画质」调试栏或加载重试页，preflight 判 page-not-ready；
 *  - 有 session bundle / RN_SESSION_TOKEN 时，直接注入 sessionStorage 并重载，减少登录依赖。
 *
 * 不做：不替代 preflight 的输入/账号门禁；不关闭浏览器；失败只输出原因，交给 preflight 决定。
 */
import fs from "node:fs";
import path from "node:path";
import { connectGamePage } from "../flows/cdp.mjs";
import { loadEnv } from "../env.mjs";
import { readSessionBundleState, readGameSession, readSessionToken, saveSessionBundle, seedGameSession, acquireSessionToken, ensureRealmViaApi, gotoRealmResume, profileViewViaApi } from "../flows/session.mjs";
import { PATHS } from "../instance-paths.mjs";

const env = loadEnv();
const out = { at: new Date().toISOString(), ok: false, steps: [], reason: null };
const TEST_ROOT = path.resolve(import.meta.dirname, "..");
const RUNS_ROOT = PATHS.runs;
const observedPages = new WeakSet();
const browserDiagnostics = {
  consoleErrors: [], pageErrors: [], failedRequests: [], httpErrors: [],
  websocketOpened: [], websocketErrors: [], websocketClosed: [], dropped: {},
};
const MAX_EVENTS = 25;
let conn = null;

const redact = (value, maxLength = 500) => String(value ?? "")
  .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [redacted]")
  .replace(/\b(token|authorization|cookie|password|openid)\b(\s*[:=]\s*)["']?[^"'\s,;}&]+/gi, "$1$2[redacted]")
  .replace(/eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9._-]{20,}/g, "[redacted-token]")
  .slice(0, maxLength);

const safeUrl = (raw) => {
  try {
    const u = new URL(String(raw));
    const params = new URLSearchParams();
    for (const key of ["resume", "realm", "epoch", "realm-scene", "location"]) {
      const value = u.searchParams.get(key);
      if (value !== null) params.set(key, value.slice(0, 80));
    }
    const query = params.toString();
    return `${u.origin}${u.pathname}${query ? `?${query}` : ""}`.slice(0, 320);
  } catch {
    return redact(String(raw).split(/[?#]/, 1)[0], 240);
  }
};

const isGameUrl = (raw) => {
  try {
    const host = new URL(String(raw)).hostname;
    return host === "zaohua.top" || host.endsWith(".zaohua.top");
  } catch { return false; }
};

const pushDiagnostic = (key, item) => {
  const list = browserDiagnostics[key];
  if (!Array.isArray(list)) return;
  if (list.length < MAX_EVENTS) list.push(item);
  else browserDiagnostics.dropped[key] = (browserDiagnostics.dropped[key] || 0) + 1;
};

const observePage = (page, label) => {
  if (!page || observedPages.has(page)) return;
  observedPages.add(page);
  const ctx = { page: label, at: () => new Date().toISOString() };
  page.on("console", (message) => {
    if (message.type() === "error") pushDiagnostic("consoleErrors", { ...ctx, at: ctx.at(), text: redact(message.text()) });
  });
  page.on("pageerror", (error) => pushDiagnostic("pageErrors", { ...ctx, at: ctx.at(), text: redact(error?.stack || error?.message || error) }));
  page.on("requestfailed", (request) => {
    if (!isGameUrl(request.url())) return;
    pushDiagnostic("failedRequests", {
      ...ctx, at: ctx.at(), method: request.method(), url: safeUrl(request.url()),
      failure: redact(request.failure()?.errorText || "unknown"),
    });
  });
  page.on("response", (response) => {
    if (response.status() < 400 || !isGameUrl(response.url())) return;
    pushDiagnostic("httpErrors", {
      ...ctx, at: ctx.at(), status: response.status(), statusText: redact(response.statusText(), 120),
      method: response.request().method(), url: safeUrl(response.url()),
    });
  });
  page.on("websocket", (socket) => {
    const url = safeUrl(socket.url());
    pushDiagnostic("websocketOpened", { ...ctx, at: ctx.at(), url });
    socket.on("socketerror", (error) => pushDiagnostic("websocketErrors", { ...ctx, at: ctx.at(), url, error: redact(error) }));
    socket.on("close", () => pushDiagnostic("websocketClosed", { ...ctx, at: ctx.at(), url }));
  });
};

const readFailurePage = async (page) => page.evaluate(() => {
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 2 && r.height > 2 && s.display !== "none" && s.visibility !== "hidden";
  };
  const safe = (fn) => { try { return fn() ?? null; } catch { return null; } };
  const g = window.__game;
  const fatal = document.querySelector(".fatal");
  const headings = [...document.querySelectorAll("h1,h2,[role='alert']")]
    .filter(visible).slice(0, 8).map((el) => (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 180));
  const view = g?.link?.view;
  return {
    title: document.title || null,
    signals: headings,
    fatal: { present: Boolean(fatal), visible: visible(fatal), text: visible(fatal) ? (fatal.innerText || fatal.textContent || "").replace(/\s+/g, " ").trim().slice(0, 500) : null },
    loadingVisible: visible(document.querySelector(".loading-screen, .rn-pc-loading")),
    game: {
      hasGame: Boolean(g), hasView: Boolean(window.__view), hasViewOpenid: Boolean(view?.openid),
      loc: safe(() => g?.loc?.def?.id), realm: safe(() => g?.realm?.realm), epoch: safe(() => g?.realm?.epoch),
      scene: safe(() => g?.realm?.scene ?? view?.scene),
      hasServer: safe(() => Boolean(g?.hasServer ?? g?.link?.g?.hasServer)),
      downstream: safe(() => Boolean(g?.link?.downstream)),
      route: {
        status: safe(() => view?.status), scene: safe(() => view?.scene), pod: safe(() => view?.pod),
      },
    },
  };
}).catch((error) => ({ readError: redact(error?.message ?? error, 240) }));

const captureBootstrapFailure = async (page, reason) => {
  const at = new Date().toISOString();
  const rawRunId = String(process.env.RN_RUNNER_ID || "").trim();
  const runId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(rawRunId) ? rawRunId : null;
  const fallbackId = `manual-${at.replace(/[:.]/g, "-")}`;
  const runDir = runId
    ? path.join(RUNS_ROOT, runId)
    : path.join(PATHS.reports, "bootstrap-failures", fallbackId);
  const shotsDir = path.join(runDir, "shots");
  const screenshotName = "bootstrap-page-not-ready.png";
  const screenshotPath = path.join(shotsDir, screenshotName);
  const diagnosticsPath = path.join(runDir, "bootstrap-diagnostics.json");
  let pageState = {};
  let screenshotError = null;
  try { pageState = await readFailurePage(page); } catch (error) { pageState = { readError: redact(error?.message ?? error, 240) }; }
  try {
    fs.mkdirSync(shotsDir, { recursive: true });
    if (!page.isClosed()) await page.screenshot({ path: screenshotPath, fullPage: false });
    else screenshotError = "page-closed";
  } catch (error) { screenshotError = redact(error?.message ?? error, 240); }
  const diagnostics = {
    schemaVersion: 1, at, runId, phase: "session-bootstrap", reason, steps: [...out.steps],
    page: { url: safeUrl(page.url()), ...pageState },
    browser: browserDiagnostics,
    evidence: { screenshotName: screenshotError ? null : screenshotName, screenshotError },
  };
  let writeError = null;
  try { fs.writeFileSync(diagnosticsPath, JSON.stringify(diagnostics, null, 2), "utf8"); }
  catch (error) { writeError = redact(error?.message ?? error, 240); }
  const counts = Object.fromEntries(Object.entries(browserDiagnostics).filter(([, value]) => Array.isArray(value)).map(([key, value]) => [key, value.length]));
  return {
    file: writeError ? null : diagnosticsPath,
    screenshot: screenshotError ? null : screenshotPath,
    fatal: pageState?.fatal?.text ?? null,
    game: pageState?.game ?? null,
    events: counts,
    writeError,
  };
};

const clickIf = async (page, locator, label) => {
  try {
    if ((await locator.count()) > 0 && (await locator.isVisible())) {
      await locator.click({ timeout: 3000 });
      out.steps.push(label);
      await page.waitForTimeout(800);
      return true;
    }
  } catch { /* ignore */ }
  return false;
};

try {
  // token-only 前置：没有 token 直接报错，不打开页面、不触发任何登录
  const bundleState = readSessionBundleState();
  const envToken = (process.env.RN_SESSION_TOKEN ?? env.RN_SESSION_TOKEN ?? "").trim();
  let token = envToken || (bundleState.state === "ok" ? bundleState.bundle.token : "");
  out.tokenSource = envToken ? "env" : (bundleState.state === "ok" ? "bundle" : null);
  if (!token) {
    out.steps.push(bundleState.state === "expired" ? "seed:token-expired" : "seed:no-token");
    out.reason = bundleState.state === "expired" ? "token-expired" : "token-missing";
    console.log(JSON.stringify(out));
    process.exit(0);
  }

  conn = await connectGamePage();
  out.port = conn.port;
  let page = conn.page;
  if (!page) {
    // 启动器刚起来时 CDP 已就绪但页面还没建好：等 10s，仍没有就自己开一页
    const ctx = conn.browser.contexts()[0];
    for (let i = 0; i < 20 && !page; i += 1) {
      await new Promise((r) => setTimeout(r, 500));
      page = ctx.pages().find((p) => !p.isClosed()) || null;
    }
    if (!page) {
      for (let i = 0; i < 3 && !page; i += 1) {
        page = await ctx.newPage().catch(() => null);
        if (!page) await new Promise((r) => setTimeout(r, 500));
      }
    }
    if (page && !/zaohua\.top\/game/.test(page.url())) {
      await page.goto(env.RN_BASE_URL, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => null);
      out.steps.push("page-created");
    }
    if (!page) {
      out.reason = "no-page";
      console.log(JSON.stringify(out));
      process.exit(0);
    }
  }

  // 同一 profile 的多个游戏 tab 会互相顶号（“通知连接已在其他位置建立”）：
  // 只保留状态最完整的一页（场景 > 州地图 > 主菜单 > 其他），其余关掉。
  {
    const all = conn.browser.contexts()[0].pages()
      .filter((p) => !p.isClosed() && /zaohua\.top\/game/.test(p.url()));
    if (all.length > 1) {
      const score = (p) => p.evaluate(() => {
        const g = window.__game;
        if (g?.loc?.def?.id) return 3;
        const txt = (document.body.innerText || "").replace(/\s+/g, " ");
        const rmEl = document.querySelector('[data-rn-component="realm-map-view"]');
        const rmVis = Boolean(rmEl && rmEl.getBoundingClientRect().width > 2 && rmEl.getBoundingClientRect().height > 2);
        if (!window.__view && (rmVis || /碧浪角/.test(txt)) && /迈阿密海滨特区/.test(txt)) return 2;
        const vis = (e) => {
          if (!e) return false;
          const r = e.getBoundingClientRect();
          const s = getComputedStyle(e);
          return r.width > 2 && r.height > 2 && s.display !== "none" && s.visibility !== "hidden";
        };
        if (vis(document.querySelector("button.rn-pc-main-menu-run-btn, button.rn-start-button, .panel.layout-main"))) return 1;
        return 0;
      }).catch(() => 0);
      let keep = all[0];
      let best = -1;
      for (const p of all) {
        const s = await score(p);
        if (s >= best) { best = s; keep = p; }
      }
      for (const p of all) if (p !== keep) await p.close().catch(() => null);
      page = keep;
      out.steps.push(`close-extra-tabs:${all.length - 1}`);
    }
  }

  const pageReady = async (p) => {
    if (!p) return false;
    try {
      return await p.evaluate(() => {
        const g = window.__game;
        if (g?.loc?.def?.id) return true; // 在场景内
        const vis = (e) => {
          if (!e) return false;
          const r = e.getBoundingClientRect();
          const s = getComputedStyle(e);
          return r.width > 2 && r.height > 2 && s.display !== "none" && s.visibility !== "hidden";
        };
        // 主菜单可用（出发/开始游戏/大厅面板）才算 ready
        if (vis(document.querySelector("button.rn-pc-main-menu-run-btn, button.rn-start-button, .mm-run-big, .mm-run-txt, .panel.layout-main"))) return true;
        // 州地图是合法登录态（loc=null、__view=false）：不能当坏页新开 tab，否则两个 tab 互踢
        const txt = (document.body.innerText || "").replace(/\s+/g, " ");
        const rmEl = document.querySelector('[data-rn-component="realm-map-view"]');
        const rmVis = Boolean(rmEl && rmEl.getBoundingClientRect().width > 2 && rmEl.getBoundingClientRect().height > 2);
        if (!window.__view && (rmVis || /碧浪角/.test(txt)) && /迈阿密海滨特区/.test(txt)) return true;
        // 只有 openid 但 __view=false、无菜单 = 白屏/大厅空壳（坏页），必须 fresh page
        return Boolean(window.__view && g?.link?.view?.openid);
      });
    } catch { return false; }
  };

  // 顶号/封禁阻断：只有「登出回主菜单」一个动作；返回 title/body 便于报告
  const accountBan = (p) => p.evaluate(() => {
    const e = document.querySelector('[data-rn-component="account-ban-modal"]');
    if (!e) return null;
    const r = e.getBoundingClientRect();
    if (!(r.width > 2 && r.height > 2)) return null;
    return {
      title: e.querySelector(".rn-pc-abm-title")?.textContent?.trim() ?? null,
      body: e.querySelector(".rn-pc-abm-body")?.textContent?.trim() ?? null,
    };
  }).catch(() => null);

  // 七日戒严收网通告（强制主按钮）会挡住大厅/场景：可能在 seed 前、也可能在等待 ready 期间才出现，
  // 所以要反复检查，不能只点一次。按钮是 .rn-pc-wipe-report-dialog .rn-pc-action，不一定有 button role。
  const WIPE_SELECTOR = '.rn-pc-wipe-report-dialog .rn-pc-action, [data-rn-component="wipe-report"] .rn-pc-action, button:has-text("返回红名号"), button:has-text("选择新州服")';
  const dismissWipe = async (p) => {
    const list = p.locator(WIPE_SELECTOR);
    const count = Math.min(await list.count().catch(() => 0), 3);
    for (let i = 0; i < count; i += 1) {
      const btn = list.nth(i);
      if (!(await btn.isVisible().catch(() => false))) continue;
      await btn.click({ timeout: 3_000 }).catch(() => null);
      out.steps.push("dismiss-wipe");
      await p.waitForTimeout(1_000);
      return true;
    }
    return false;
  };

  // 旧标签页黑屏/无 openid 时，reload 无效：新开一页到 /game 并点「出发」。
  // 关键顺序：**先确认新页创建成功，再关旧页**。直接关掉最后一个 tab 会把 Chrome 窗口关掉，
  // 紧接着 ctx.newPage() 会失败，脚本只剩 no-page（实测 10:12:36 场次，步骤为空、<1s）。
  if (!(await pageReady(page))) {
    const ctx = conn.browser.contexts()[0];
    let fresh = null;
    for (let i = 0; i < 3 && !fresh; i += 1) {
      fresh = await ctx.newPage().catch(() => null);
      if (!fresh) await new Promise((r) => setTimeout(r, 500));
    }
    const target = fresh || page;
    for (const p of ctx.pages()) {
      if (!p.isClosed() && p !== target && !p.url().startsWith("devtools://")) await p.close().catch(() => null);
    }
    out.steps.push(fresh ? "fresh-page" : "reuse-page");
    await target.goto(env.RN_BASE_URL, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => null);
    await target.waitForTimeout(2_000);
    const go = target.getByRole("button", { name: "出发" }).first();
    if ((await go.count().catch(() => 0)) > 0) {
      await go.click().catch(() => null);
      out.steps.push("click-go");
    }
    await target.waitForTimeout(1_500);
    // 七日戒严收网通告（强制主按钮）会挡住大厅/场景：先点掉再等 ready
    await dismissWipe(target);
    // 冷启动可能 >8s（realm 加载/通告），最多等 20s 再判定；期间通告可能再次出现
    for (let i = 0; i < 20 && !(await pageReady(target)); i += 1) {
      await dismissWipe(target);
      await target.waitForTimeout(1_000);
    }
    page = target;
    if (!(await pageReady(target))) {
      out.reason = "page-not-ready";
      // 保留这个页面（不 close），preflight/下一次仍可用
      console.log(JSON.stringify(out));
      process.exit(0);
    }
  }

  // 已就绪页面也可能停在收网通告（openid 在、但没有 startBtn/主菜单）——主动点掉，
  // 否则 preflight 会判 page-not-ready（实测批量 run 结束后页面停在 resume+通告，只有「返回红名号」）。
  await dismissWipe(page);

  // 顶号弹窗 = token 被服务端失效（不是浏览器关闭）；绝不点「我知道了」（那是登出）。
  // 先记录；seed 后用 /api/realm/me 校验，失效直接提示换 token。
  const preKicked = await accountBan(page);
  if (preKicked) {
    out.accountBan = preKicked;
    out.steps.push("account-ban-present");
  }

  // seed + /me 复核；失败时自动走接口登录（/api/realm/login，与 UI 登录同一接口），UI 仅兜底
  const seedAndCheck = async (tok) => {
    const seeded = await seedGameSession(page, { token: tok }).catch((err) => ({ ok: false, reason: String(err?.message ?? err) }));
    out.steps.push(`seed:${seeded.ok ? "ok" : seeded.reason}`);
    if (!seeded.ok) return { ok: false, seeded, check: null };
    const check = await page.evaluate(async (t) => {
      const res = await fetch("/api/realm/me", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + t },
        body: "{}",
      });
      const j = await res.json().catch(() => null);
      const d = j?.data ?? j;
      return { ok: res.ok && Boolean(d?.openid), status: res.status, error: j?.message ?? j?.reason ?? null, realm: d?.realm ?? null, epoch: d?.epoch ?? null };
    }, tok).catch((err) => ({ ok: false, status: 0, error: String(err?.message ?? err) }));
    return { ok: check.ok, seeded, check };
  };

  let attempt = await seedAndCheck(token);
  if (!attempt.ok) {
    // 源码：UI 表单最终也是 post("login", {name,password,op_id})（realmClient.ts:1595），
    // 接口登录与 UI 完全等价，且不受公告/二次确认/选择器变化影响。
    const acq = await acquireSessionToken(page, { user: env.RN_USER, password: env.RN_PASSWORD })
      .catch((err) => ({ ok: false, error: String(err?.message ?? err) }));
    out.steps.push(`acquire:${acq.ok ? "ok" : (acq.error || acq.reason || "fail")}`);
    if (acq.ok) {
      token = acq.token;
      out.tokenSource = "api-login";
      if (acq.openid) out.openid = acq.openid;
      attempt = await seedAndCheck(token);
    }
  }
  if (!attempt.seeded?.ok) {
    out.reason = attempt.seeded?.reason || "token-invalid";
    console.log(JSON.stringify(out));
    process.exit(0);
  }
  if (!attempt.check?.ok) {
    out.steps.push("token-rejected");
    out.reason = "token-invalid";
    out.detail = attempt.check?.error ?? null;
    console.log(JSON.stringify(out));
    process.exit(0);
  }

  // 州服归属统一走接口（真源 profile.view.realm/epoch；/me 不返回这两个字段）：
  //   already → resume URL 进州服；joined/switched → 同上；novice/intro → intro prison URL。
  // 注意：顶号弹窗的「我知道了」是登出，会作废刚换到的 token，不能点。
  {
    const wantRealm = env.RN_REALM || readSessionBundleState()?.bundle?.realm || null;
    const r = await ensureRealmViaApi(page, { token, realm: wantRealm }).catch((err) => ({ ok: false, reason: String(err?.message ?? err) }));
    if (r.ok) {
      out.steps.push(`realm:${r.how || "ok"}`);
      out.realm = { realm: r.realm, epoch: r.epoch };
      const sess = await readGameSession(page).catch(() => null);
      const inScene = await page.evaluate(() => Boolean(window.__game?.loc?.def?.id)).catch(() => false);
      // 顶号弹窗是旧会话遗留层：即使当前 DOM 还在旧场景，只要 /me 已用新 token 校验通过，也强制整页 reload 清掉顶号层
      if (preKicked || !inScene || String(sess?.realm ?? "") !== String(r.realm)) {
        await gotoRealmResume(page, { realm: r.realm, epoch: r.epoch || 1 });
        await page.waitForTimeout(3000);
      }
    } else if (r.intro || r.code === 32003) {
      out.steps.push("realm:intro");
      // 2026-12-19 自主前置构造：产品 game/src/net/realmArrival.ts:13-23#saveArrival 与
      // game/src/net/realmClient.ts:1986-2002 要求 localStorage `redname.arrival.<openid>={name,state:"done"}`
      // 作为创角到达意图；缺失时产品走 runRealmAliasCreation 停在建角页（loc=null → direct-url-timeout）。
      // 只写产品约定的客户端 receipt，不改账号权威状态、不需 GM 权限。
      const pv = await profileViewViaApi(page, { token }).catch(() => null);
      if (pv?.ok && pv.profile?.openid && pv.profile?.name) {
        const arrival = await page.evaluate(({ openid, name }) => {
          try { localStorage.setItem("redname.arrival." + openid, JSON.stringify({ name, state: "done" })); return true; }
          catch { return false; }
        }, { openid: pv.profile.openid, name: pv.profile.name }).catch(() => false);
        out.steps.push(arrival ? "intro-arrival:ok" : "intro-arrival:failed");
      } else out.steps.push("intro-arrival:profile-missing");
      const u = new URL(page.url());
      await page.goto(`${u.origin}/game/?resume=1&realm-scene=prison&realm=intro&epoch=1`, { waitUntil: "domcontentloaded" }).catch(() => undefined);
      await page.waitForTimeout(2500);
    } else {
      out.steps.push(`realm:${r.reason || "fail"}`);
      out.reason = r.reason === "realm-not-found" ? "realm-not-found" : "realm-missing";
      out.detail = r.message ?? r.reason ?? null;
      console.log(JSON.stringify(out));
      process.exit(0);
    }
  }

  // 画质/调试栏会遮住主菜单；先收起
  await clickIf(page, page.locator(".dt-hide").first(), "close-gfx");
  // 载入失败时的「重新载入」
  await clickIf(page, page.getByRole("button", { name: "重新载入" }).first(), "reload");

  let handshakeRecovered = false;
  for (let i = 0; i < 30; i += 1) {
    await page.waitForTimeout(1000);
    // 通告可能延迟出现（seed 后 30s 内）：每轮先点掉再判 ready
    if (await dismissWipe(page)) continue;
    // 场景握手超时/连接失败：产品错误页只有「返回主菜单」；直接回 /game/ 主菜单（纯 URL）
    const handshakeErr = await page.evaluate(() => {
      const txt = (document.body.innerText || "").replace(/\s+/g, " ");
      return /连接失败|场景握手超时|场景连接失败/.test(txt) && !window.__game?.loc?.def?.id;
    }).catch(() => false);
    if (handshakeErr) {
      if (!handshakeRecovered) {
        handshakeRecovered = true;
        out.steps.push("handshake-retry");
        const u = new URL(page.url());
        await page.goto(`${u.origin}/game/`, { waitUntil: "domcontentloaded" }).catch(() => undefined);
        await page.waitForTimeout(2500);
      }
      continue;
    }
    const kicked = await accountBan(page);
    if (kicked) {
      out.accountBan = kicked;
      out.steps.push("account-ban-again");
      out.reason = "session-kicked";
      break;
    }
    // 顶号弹窗点掉后会登出到登录页：这不是 ready，交给 run.mjs 自动登录
    const loginForm = await page.evaluate(() => {
      const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2; };
      if ([...document.querySelectorAll('input[type="password"]')].some(vis)) return true;
      return [...document.querySelectorAll("button")].some((b) => vis(b) && /^登录$/.test((b.textContent || "").trim()));
    }).catch(() => false);
    if (loginForm) {
      out.steps.push("login-required");
      out.reason = "login-required";
      break;
    }
    const loc = await page.evaluate(() => window.__game?.loc?.def?.id ?? null).catch(() => null);
    const sess = await readGameSession(page).catch(() => null);
    // 只认「在场景」或「主菜单可用」；只有 openid 的空壳页（__view=false/无菜单）不算 ready
    const menu = await page.evaluate(() => {
      const vis = (e) => {
        if (!e) return false;
        const r = e.getBoundingClientRect();
        const s = getComputedStyle(e);
        return r.width > 2 && r.height > 2 && s.display !== "none" && s.visibility !== "hidden";
      };
      return vis(document.querySelector("button.rn-pc-main-menu-run-btn, button.rn-start-button, .mm-run-big, .mm-run-txt, .panel.layout-main"));
    }).catch(() => false);
    // 州地图也是合法登录态（loc=null、__view=false、标题「碧浪角」），必须算 ready，
    // 否则会新开 tab 造成双会话互踢
    const map = await page.evaluate(() => {
      if (window.__view) return false;
      const txt = (document.body.innerText || "").replace(/\s+/g, " ");
      const rmEl = document.querySelector('[data-rn-component="realm-map-view"]');
      const rmVis = Boolean(rmEl && rmEl.getBoundingClientRect().width > 2 && rmEl.getBoundingClientRect().height > 2);
      return (rmVis || /碧浪角/.test(txt)) && /迈阿密海滨特区/.test(txt);
    }).catch(() => false);
    if (loc || menu || (map && sess?.openid)) {
      out.ok = true;
      out.loc = loc;
      out.hasOpenid = Boolean(sess?.openid);
      out.hasMenu = menu;
      out.hasMap = map;
      break;
    }
  }
  out.text = await page.evaluate(() => (document.body?.innerText || "").replace(/\s+/g, " ").slice(0, 160)).catch(() => null);
  // 页面已有 token（手动登录/seed 后）就顺手刷新 bundle，后续浏览器重启可免登录
  const live = await readGameSession(page).catch(() => null);
  const liveToken = await readSessionToken(page).catch(() => null);
  if (liveToken && live?.openid) {
    out.bundleSaved = saveSessionBundle({
      openid: live.openid,
      token: liveToken,
      expires: live.expiresAt,
      realm: live.realm,
      epoch: live.epoch,
      scene: live.scene,
    });
    out.steps.push(`save:${out.bundleSaved ? "ok" : "fail"}`);
  }
  if (!out.ok && !out.reason) out.reason = out.accountBan ? "session-conflict" : "page-not-ready";
} catch (err) {
  out.reason = String(err?.message ?? err).slice(0, 160);
} finally {
  try { await conn?.browser?.close(); } catch { /* 只断开 CDP，不杀 Chrome */ }
  console.log(JSON.stringify(out));
  process.exit(0);
}
