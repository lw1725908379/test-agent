/**
 * 环境层：清理上一条用例遗留的面板/遮罩（跑前由编排器调用，best-effort）。
 *
 * 只按 ESC 当确有面板/遮罩（避免「无面板按 ESC → 打开系统面板」的语义坑）；
 * 清不掉就返回 exit=2，由编排器决定是否继续（preflight 会再判一次）。
 */
import { chromium } from "@playwright/test";
import { readOcclusion, clearOcclusion } from "../flows/input.mjs";
import { loadEnv as __loadEnvForOrigin } from "../env.mjs";
import { pickGamePage } from "../flows/page-pick.mjs";

const ORIGIN = (() => {
  try { return __loadEnvForOrigin().origin; } catch { return null; }
})();

const PORT = Number(process.env.RN_CDP_PORT || process.env.RN_PORT || 9380);
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`, { timeout: 8000 });
try {
  const ctx = browser.contexts()[0];
  const page = pickGamePage(ctx.pages(), ORIGIN) || ctx.pages().filter((p) => !p.isClosed()).at(-1);
  if (!page) { console.log("[close-panels] no page"); process.exitCode = 2; }
  else {
    for (const k of ["w", "a", "s", "d", "Shift", "e", "c", "Space", "Tab"]) await page.keyboard.up(k).catch(() => undefined);
    // 假 loading 兜底：rn-test 缺 bundles/bundle-manifest.json → 遮罩卡 loading，会吞掉 ESC/按键。
    // 只在场景确实加载完（`#ui.scene-hud-pending` 已移除）时隐藏；只切 hidden，不写内联 display。
    const fake = await page.evaluate(() => {
      const e = document.querySelector('.loading-screen, .rn-pc-loading-screen, [data-rn-component="loading-screen"]');
      if (!e) return null;
      // 修复旧版内联 display:none（产品 showLoading 只切 hidden，内联样式会让后续切图看不到遮罩）
      if (e.hidden !== true && e.style?.display === "none") e.style.removeProperty("display");
      const st = getComputedStyle(e);
      const hudPending = Boolean(document.querySelector("#ui.scene-hud-pending"));
      const stuck = e.hidden !== true && st.display !== "none" && e.dataset?.state === "loading"
        && Number(window.__game?.pendingH ?? 0) === 0 && !hudPending;
      if (!stuck) return { stuck: false };
      e.dataset.state = "done";
      e.hidden = true;
      e.style?.removeProperty("display");
      return { stuck: true, hidden: true };
    }).catch(() => null);
    if (fake?.stuck) console.log("[close-panels] fake-loading hidden");
    // 州地图是正常 UI，不是残留遮挡：ESC/关闭会反复开关地图（实测每个脚本启动都中招）
    const stateMap = await page.evaluate(() => {
      const g = window.__game;
      if (g?.loc?.def?.id) return false;
      const txt = (document.body?.innerText || "").replace(/\s+/g, " ");
      const rmEl = document.querySelector('[data-rn-component="realm-map-view"]');
      const rmVis = Boolean(rmEl && rmEl.getBoundingClientRect().width > 2 && rmEl.getBoundingClientRect().height > 2);
      return g?.link?.view?.scene === "map" || rmVis
        || (/碧浪角/.test(txt) && /迈阿密海滨特区/.test(txt) && !document.querySelector("button.rn-pc-main-menu-run-btn"));
    }).catch(() => false);
    if (stateMap) {
      console.log("[close-panels] 州地图态，跳过清理（ESC 会反复开关地图）");
    } else {
      // 主菜单/大厅是正常 UI：`.panels > *` 会把它当成“残留面板”，ESC 又关不掉 → 直接跳过，
      // 避免每次跑测都误报「清理失败」并空按 6 次 ESC（实测大厅态 panels 1→1）。
      const menuOnly = await page.evaluate(() => {
        const vis = (e) => {
          if (!e) return false;
          const r = e.getBoundingClientRect();
          const s = getComputedStyle(e);
          return r.width > 2 && r.height > 2 && s.display !== "none" && s.visibility !== "hidden";
        };
        const panels = [...document.querySelectorAll(".panels > *")].filter(vis);
        const main = document.querySelector(".panel.layout-main");
        return {
          count: panels.length,
          onlyMainMenu: panels.length > 0 && Boolean(main) && vis(main) && panels.every((e) => e === main || e.contains(main)),
        };
      }).catch(() => null);
      if (menuOnly?.onlyMainMenu) {
        console.log(`[close-panels] 主菜单面板（panels=${menuOnly.count}），跳过清理`);
      } else {
        const before = await readOcclusion(page);
        if (before.sessionModal) {
          console.log(`[close-panels] 登录已失效（${before.sessionTitle ?? "account-ban"}：${before.sessionBody ?? ""}），跳过清理（需重新登录）`);
        } else if (!before.blocked) {
          console.log(`[close-panels] 无需清理（panels=${before.panels} promptMenu=${before.promptMenu}）`);
        } else {
          const r = await clearOcclusion(page, { maxRounds: 6 });
          const after = await readOcclusion(page);
          console.log(`[close-panels] 清理 ${r.ok ? "OK" : "失败"} rounds=${r.rounds} panels ${before.panels}→${after.panels} promptMenu ${before.promptMenu}→${after.promptMenu}`);
          // 只剩世界菜单（站在交互物旁）不算残留面板：不阻塞 preflight 的 unblock 判定
          const onlyPromptMenu = after.panels === 0 && after.uiPanels === 0 && after.overlays.length === 0;
          if (!r.ok && !onlyPromptMenu) process.exitCode = 2;
        }
      }
    }
  }
} finally {
  await browser.close().catch(() => {});
}
