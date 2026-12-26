/**
 * save-session：登录后一键把当前游戏会话落成 bundle，供后续「免登录」启动。
 *
 * 用法（游戏页已登录/已进过主菜单后）：
 *   cd test
 *   node scripts/save-session.mjs
 *   # 或显式指定 token（优先级低于页面 sessionStorage）：
 *   RN_SESSION_TOKEN=... node scripts/save-session.mjs
 *
 * 产物：test/.session/game-session.json
 *   { openid, token, expires, realm, epoch, scene, savedAt }
 * 安全：不打印 token；文件在 .session/ 已 gitignore。
 */
import { connectGamePage } from "../flows/cdp.mjs";
import { decodeSessionToken, readGameSession, readSessionToken, saveSessionBundle } from "../flows/session.mjs";

let conn = null;
try {
  conn = await connectGamePage();
  const page = conn.page;
  if (!page) {
    console.log(JSON.stringify({ ok: false, reason: "no-page" }));
    process.exit(0);
  }

  const session = await readGameSession(page).catch(() => null);
  let token = await readSessionToken(page).catch(() => null);
  let source = token ? "page" : null;
  if (!token && process.env.RN_SESSION_TOKEN?.trim()) {
    token = process.env.RN_SESSION_TOKEN.trim();
    source = "env";
  }

  if (!session?.openid && !token) {
    console.log(JSON.stringify({ ok: false, reason: "no-session（先登录，或设置 RN_SESSION_TOKEN）", url: page.url() }));
    process.exit(0);
  }
  if (!token) {
    console.log(JSON.stringify({ ok: false, reason: "no-token（页面没有 redname.realm.session token）", openid: Boolean(session?.openid) }));
    process.exit(0);
  }

  const decoded = decodeSessionToken(token);
  const openid = session?.openid || decoded?.openid || null;
  const expires = decoded?.expires ?? (Number(session?.expiresAt) > 0 ? Number(session.expiresAt) : null);
  if (!openid) {
    console.log(JSON.stringify({ ok: false, reason: "openid-missing（token 无法解析 sub）", source }));
    process.exit(0);
  }
  if (Number(expires) > 0 && Number(expires) * 1000 <= Date.now()) {
    console.log(JSON.stringify({ ok: false, reason: "token-expired（请重新登录）", openid: "set", expiresInSec: Math.round(Number(expires) - Date.now() / 1000) }));
    process.exit(0);
  }

  const saved = saveSessionBundle({
    openid,
    token,
    expires,
    realm: session?.realm ?? null,
    epoch: session?.epoch ?? null,
    scene: session?.scene ?? null,
  });
  console.log(JSON.stringify({
    ok: saved,
    source,
    openid: "set",
    realm: session?.realm ?? null,
    epoch: session?.epoch ?? null,
    scene: session?.scene ?? null,
    expiresInSec: Number(expires) > 0 ? Math.round(Number(expires) - Date.now() / 1000) : null,
    bundle: "test/.session/game-session.json",
  }));
} catch (err) {
  const msg = String(err?.message ?? err);
  console.log(JSON.stringify({
    ok: false,
    reason: /ECONNREFUSED|connectOverCDP/i.test(msg) ? "cdp-offline（先启动浏览器/游戏页）" : msg.slice(0, 160),
  }));
} finally {
  try { await conn?.browser?.close(); } catch { /* 只断开 CDP，不杀 Chrome */ }
  process.exit(0);
}
