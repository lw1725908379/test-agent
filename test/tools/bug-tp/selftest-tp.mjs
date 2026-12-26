#!/usr/bin/env node
/**
 * 自测：系统 Chrome + 短 CDP，接口登录 → resume 进 roam → GM TP → 落点偏差。
 * 不把凭据写入仓库日志。
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import net from "node:net";
import { loginByPassword, ensureRealmForToken, gameOrigin, maskOpenid } from "./lib/login.mjs";
import { decodeSessionToken } from "./lib/session.mjs";
import { withGamePage } from "./lib/cdp-page.mjs";
import { travelGo, readTravelState } from "./lib/travel.mjs";
import { tpToPoint, waitSceneReady } from "./lib/scene.mjs";

const HERE = import.meta.dirname;
const TARGET = { x: 820.7, y: 0.35, z: 993.06, loc: "roam" };
const CHROME_EXES = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
];

const log = (m) => console.log(`${new Date().toISOString()} ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const port = s.address().port;
      s.close((e) => (e ? reject(e) : resolve(port)));
    });
    s.on("error", reject);
  });
}

async function waitDevtools(port, timeoutMs = 25_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) });
      if (r.ok) return true;
    } catch { /* retry */ }
    await sleep(250);
  }
  return false;
}

const main = async () => {
  const cfgPath = process.argv.find((a) => a.startsWith("--config="))?.slice(9)
    || path.join(process.env.TEMP || "/tmp", "bug-tp-rn021-config.json");
  if (!fs.existsSync(cfgPath)) {
    log(`[fail] 没有配置 ${cfgPath}`);
    process.exitCode = 2;
    return;
  }
  const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8").replace(/^\uFEFF/, ""));
  const exe = CHROME_EXES.find((p) => fs.existsSync(p));
  if (!exe) { log("[fail] 没有 Chrome"); process.exitCode = 4; return; }

  const login = await loginByPassword({ gameUrl: cfg.gameUrl, name: cfg.user, password: cfg.password });
  log(`[login] ${login.ok ? "OK" : "FAIL"} openid=${maskOpenid(login.openid)} reason=${login.reason ?? null}`);
  if (!login.ok) { process.exitCode = 4; return; }
  const joined = await ensureRealmForToken({
    gameUrl: cfg.gameUrl, token: login.token,
    realm: cfg.realm != null ? String(cfg.realm) : null,
    epoch: cfg.epoch != null ? Number(cfg.epoch) : null,
  });
  log(`[realm] ${JSON.stringify({ ok: joined.ok, how: joined.how, realm: joined.realm, epoch: joined.epoch, reason: joined.reason ?? null })}`);
  if (!joined.ok) { process.exitCode = 4; return; }

  const dec = decodeSessionToken(login.token);
  const expires = Number(dec?.expires) || Number(login.expires) || Math.floor(Date.now() / 1000) + 3600;
  const origin = gameOrigin(cfg.gameUrl);
  const resume = `${origin}/game/?resume=1&realm=${joined.realm}&epoch=${joined.epoch || 1}`;

  const port = await freePort();
  const profile = path.join(HERE, "profile-selftest");
  fs.mkdirSync(profile, { recursive: true });
  const child = spawn(exe, [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    "--remote-debugging-address=127.0.0.1",
    "--no-first-run", "--no-default-browser-check",
    "--start-maximized",
    `${origin}/game/`,
  ], { stdio: "ignore" });
  const stop = () => { try { child.kill(); } catch { /* ignore */ } };
  process.on("SIGINT", () => { stop(); process.exit(130); });

  if (!await waitDevtools(port)) {
    log("[fail] 调试口未就绪");
    stop();
    process.exitCode = 4;
    return;
  }
  log(`[chrome] ready :${port} → seed+resume`);

  const result = await withGamePage(port, async (page) => {
    const payload = JSON.stringify({ openid: dec.openid, token: login.token, expires: Number(expires) });
    await page.cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `try { sessionStorage.setItem("redname.realm.session", ${JSON.stringify(payload)}); } catch (e) {}`,
    });
    await page.goto(resume);
    await page.waitForTimeout(1500);
    log(`[nav] ${resume}`);
    const t0 = Date.now();
    let st = null;
    while (Date.now() - t0 < 90_000) {
      st = await readTravelState(page);
      if (st?.loc === TARGET.loc || st?.downstream) break;
      await page.waitForTimeout(1000);
    }
    log(`[wait] loc=${st?.loc ?? null} down=${st?.downstream ?? null} ms=${Date.now() - t0} url=${st?.url || page.url()}`);
    if (st?.loc && st.loc !== TARGET.loc) {
      const tr = await travelGo(page, TARGET.loc, { timeoutMs: 90_000 });
      log(`[travel] ok=${tr.ok} reason=${tr.reason ?? null}`);
      if (!tr.ok) return { ok: false, stage: "travel", travel: tr };
    }
    const ready = await waitSceneReady(page, { locId: TARGET.loc, timeoutMs: 90_000 });
    log(`[ready] ${ready.ready} reasons=${(ready.reasons || []).join(",") || "-"} ms=${ready.ms}`);
    if (!ready.ready) return { ok: false, stage: "scene", ready };
    const before = await page.evaluate(() => {
      const p = window.__game?.loc?.player;
      return p ? { x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2) } : null;
    });
    const tp = await tpToPoint(page, TARGET);
    const shot = path.join(HERE, "logs", `selftest-tp-${new Date().toISOString().replace(/[:.]/g, "-")}.png`);
    fs.mkdirSync(path.dirname(shot), { recursive: true });
    await page.screenshot({ path: shot }).catch(() => null);
    const dist = tp?.after?.pos
      ? +Math.hypot(tp.after.pos.x - TARGET.x, tp.after.pos.z - TARGET.z).toFixed(2)
      : null;
    const ok = Boolean(tp?.after?.pos) && dist != null && dist <= 2.5;
    log(`[tp] reason=${tp.reason} before=${JSON.stringify(before)} after=${JSON.stringify(tp.after?.pos)} dist=${dist}m shot=${shot}`);
    return { ok, stage: "tp", dist, before, tp, shot };
  }).catch((e) => ({ ok: false, stage: "cdp", reason: String(e?.message ?? e) }));

  stop();
  log(`[done] ${result.ok ? "PASS 落点有效" : "FAIL"} ${JSON.stringify({ stage: result.stage, dist: result.dist ?? null, reason: result.reason ?? result.tp?.reason ?? null })}`);
  process.exitCode = result.ok ? 0 : 6;
};

main().catch((e) => { console.error(e); process.exitCode = 1; });
