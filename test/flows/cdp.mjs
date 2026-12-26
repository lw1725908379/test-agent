/**
 * cdp：环境脚本共用的「连常驻浏览器 + 选游戏页」入口。
 *
 * 规则（与 fixtures 保持一致）：
 *   - 只 `connectOverCDP`，**不 launch / 不 close 浏览器**（浏览器宿主是 launcher，见 tools/recorder/lumine2）；
 *   - 页面按 origin 精确匹配（`page-pick`），避免多环境并存时附着到旧环境页；
 *   - 端口优先 RN_CDP_PORT > RN_PORT > .env.local 的 RN_PORT > 9380。
 *
 * 调用方负责 `browser.close()`（只断开 CDP 连接，不关浏览器）。
 */
import { chromium } from "@playwright/test";
import { loadEnv } from "../env.mjs";
import { pickGamePage } from "./page-pick.mjs";

/** 读 CDP 目标（端口 + 期望 origin）。配置缺失不抛错，脚本自行决定是否继续。 */
export function cdpTarget() {
  let env = null;
  try { env = loadEnv(); } catch { /* .env.local 缺失/非法时退回环境变量 */ }
  const port = Number(process.env.RN_CDP_PORT || process.env.RN_PORT || env?.port || 9380);
  return { port, origin: env?.origin ?? null };
}

/**
 * 连上常驻浏览器并选出游戏页。
 * @returns {Promise<{ browser: import("@playwright/test").Browser, page: import("@playwright/test").Page|null, port: number }>}
 */
export async function connectGamePage({ port, origin } = {}) {
  const t = cdpTarget();
  const usePort = port ?? t.port;
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${usePort}`, { timeout: 10_000 });
  const ctx = browser.contexts()[0];
  const pages = (ctx?.pages() ?? []).filter((p) => !p.isClosed() && !p.url().startsWith("devtools://"));
  const page = pickGamePage(pages, origin ?? t.origin) ?? pages.at(-1) ?? null;
  return { browser, page, port: usePort };
}
