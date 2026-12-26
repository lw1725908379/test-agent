import { test as base, chromium, expect } from "@playwright/test";
import { waitMapLoaded } from "./flows/start.mjs";
import { enterScene } from "./flows/scene.mjs";
import { initTestEnv } from "./flows/env-init.mjs";
import { sceneForSpec } from "./flows/spec-scene.mjs";
import { releaseAllKeys, resetGuardStats, getGuardStats } from "./flows/guard.mjs";
import { runCleanups } from "./flows/temp-items.mjs";
import { loadEnv as __loadEnvForOrigin } from "./env.mjs";
import { pickGamePage } from "./flows/page-pick.mjs";
import { startCast, stopCast, encodeCast, cleanupCast } from "./flows/video-cast.mjs";

const ORIGIN = (() => {
  try { return __loadEnvForOrigin().origin; } catch { return null; }
})();

/** 当前用例的过程录像状态（worker 内串行，一条用例一个）。 */
let castState = null;
// 调试期默认暂停过程录像（用户 2026-12-17：脚本未稳定前调试视频无意义，先清理/停录）；
// 正式验收需要失败录像时显式设置 RN_VIDEO=1 重新开启，不删录像/收片链路。
const VIDEO_ENABLED = String(process.env.RN_VIDEO ?? "").trim() === "1";

/**
 * 结束录像：非 passed（failed/skipped/timedOut）才编码写 `video.webm`，通过用例丢弃帧。
 * 产物落在 testInfo.outputPath('video.webm')，由 runner 的 copyShots 收进 run/shots 并同步 COS。
 */
async function finalizeCast(testInfo) {
  const st = castState;
  castState = null;
  if (!st) return;
  let info = null;
  try {
    info = await stopCast(st);
    if (!info.ok) {
      testInfo.annotations.push({ type: "text-check", description: "video: miss | no-frames" });
      return;
    }
    if (testInfo.status === "passed") {
      testInfo.annotations.push({ type: "text-check", description: `video: discard(passed) | frames=${info.count} fps=${info.fps}` });
      return;
    }
    const out = testInfo.outputPath("video.webm");
    const r = await encodeCast(info.dir, info.files, out, { fps: info.fps });
    if (r.ok) {
      await testInfo.attach("process-video", { path: out, contentType: "video/webm" }).catch(() => undefined);
      testInfo.annotations.push({ type: "text-check", description: `video: ok | ${Math.round(r.bytes / 1024)}KB frames=${info.count} fps=${info.fps} skipLoading=${info.skippedLoading} status=${testInfo.status}` });
    } else {
      testInfo.annotations.push({ type: "text-check", description: `video: miss | ${r.error}` });
    }
  } catch (e) {
    try { testInfo.annotations.push({ type: "text-check", description: `video: miss | ${String(e?.message ?? e).slice(0, 120)}` }); } catch { /* ignore */ }
  } finally {
    cleanupCast(info?.dir ?? st.dir);
  }
}

export { expect };

const PORT = Number(process.env.RN_CDP_PORT || process.env.RN_PORT || 9380);
// 显式登记已核对过业务背景的非剧情用例，避免未来新增剧情用例被按编号误重置。
const SKIP_ALL_CASES = new Set(["041", "042", "043", "044", "045", "046", "047", "048", "050", "051", "093", "094", "096", "099", "100", "110", "114", "120", "121"]);

/**
 * 单浏览器/单角色，整批复用同一个常驻页面（worker scope）。
 * 只 connectOverCDP，不 launch、不 close 浏览器；用例之间串行。
 */
export const test = base.extend({
  /**
   * 场景组件（opt-in）：`test.use({ scene: "roam" })` / `test.use({ scene: { locId: "motel" } })`。
   * beforeEach 里走 `flows/scene.enterScene`（**travel.go 服务端交接**）切图并等就绪；空值=按 spec 自动映射；
   * `scene: false` = 关闭自动场景门禁（剧情类用例自己 prepare）。
   * 切换失败视为环境错误（fail-fast），不是业务断言失败。
   */
  scene: ["", { option: true }],
  game: [
    async ({}, use) => {
      const browser = await chromium.connectOverCDP("http://127.0.0.1:" + PORT, { timeout: 10_000 });
      const ctx = browser.contexts()[0];
      const pages = ctx.pages().filter((p) => !p.isClosed() && !p.url().startsWith("devtools://"));
      const page = pickGamePage(pages, ORIGIN) || pages[pages.length - 1];
      if (!page) {
        await browser.close().catch(() => {});
        throw new Error("game page not found on 9380");
      }
      await use({ browser, page });
      await browser.close().catch(() => {}); // 只断开 CDP
    },
    { scope: "worker" },
  ],
});

/**
 * 统一前置门禁（fixture 级）：
 * 仅当页面**已在场景内**（有 loc）时校验「地图加载完成（非 pending）」；
 * 主菜单/州地图起点（loc 为空）交给用例自行判断，避免误 skip。
 * pending 超时 → skip data-precondition；等待偏长 → annotation `pending-wait`。
 */
test.beforeEach(async ({ game, scene }, testInfo) => {
  // 兜底：上一条若因 skip/异常没跑到 afterEach，进入本条前先把登记的 teardown 跑掉
  await runCleanups().catch(() => []);
  try { (await import("./flows/temp-items.mjs")).audit?.("beforeEach-enter", { title: testInfo.title.slice(0, 20) }); } catch { /* ignore */ }
  const page = game.page;
  if (page.isClosed()) return;
  // 过程录像：默认暂停（RN_VIDEO=1 才开启，CDP Page.startScreencast，见 flows/video-cast.mjs）。
  // afterEach 里按 testInfo.status 决定是否编码落盘：非 passed 才写 video.webm。
  castState = VIDEO_ENABLED ? await startCast(page).catch(() => null) : null;
  // 顶号下线阻断弹窗必须在任何 travel/交互前 fail-fast：点它=登出，不能当普通遮挡清理
  const kicked = await page.evaluate(() => {
    const e = document.querySelector('[data-rn-component="account-ban-modal"]');
    if (!e) return null;
    const r = e.getBoundingClientRect();
    if (!(r.width > 2 && r.height > 2)) return null;
    return {
      title: e.querySelector(".rn-pc-abm-title")?.textContent?.trim() ?? null,
      body: e.querySelector(".rn-pc-abm-body")?.textContent?.trim() ?? null,
    };
  }).catch(() => null);
  if (kicked) {
    test.skip(true, `data-precondition: 账号被顶下线（${kicked.title ?? "登录已失效"}：${kicked.body ?? ""}）`);
  }
  // 场景门禁：`scene: false` 显式关闭自动门禁（剧情类用例自己 prepare）；`scene` option 优先；
  // 否则按 spec 文件名（flows/spec-scene.mjs）自动解析目标场景。
  // 统一走 travel.go 服务端交接（不在正确地图就先换图），失败即环境错误，保证后续流程场景正确。
  const id = (String(testInfo.file).match(/ROW-(\d+)\.spec\.mjs$/) ?? [])[1];
  // ROW-040 与 ROW-035 自行初始化；其余非剧情用例在 fixture 统一初始化。
  const managed = SKIP_ALL_CASES.has(id);
  const specScene = sceneForSpec(testInfo.file);
  // scene:false 的 selfScene spec 由 spec 自己 initTestEnv；fixture 不得再预切/重置
  const target = scene === false
    ? null
    : (managed
      ? (id === "047" ? (process.env.RN047_LOC_ID || "motel") : (specScene || scene))
      : (scene || specScene));
  if (managed && target) {
    const r = await initTestEnv(page, target, { resetStory: true, resetStoryMode: "skipAll", force: true, ensureOnFoot: true, testInfo, why: `ROW-${id}` });
    console.log("[env-init]", JSON.stringify({ id, ok: r.ok, reset: r.reset?.mode ?? null, resetOk: r.reset?.ok ?? null, scene: r.scene?.how ?? null, target, reason: r.reason ?? null }));
    if (!r.ok) test.skip(true, `data-precondition: 环境初始化失败（ROW-${id}：${r.reason ?? "unknown"}）`);
  } else if (target) {
    const locId = typeof target === "object" ? target.locId : String(target);
    const r = await enterScene(page, target, { why: `beforeEach:${testInfo.title.slice(0, 24)}`, testInfo });
    if (!r.ok) {
      throw new Error(`[env] scene-not-ready(${locId}): ${r.reason ?? (r.ready?.reasons ?? []).join(",")}（${r.ms}ms）`);
    }
    testInfo.annotations.push({ type: "text-check", description: `scene: ${r.how} | ${locId} in ${r.ms}ms` });
  }
  resetGuardStats();
  // 自管理场景的 spec 会先 reset/重建场景；旧场景不可作为其初始化前的门禁。
  if (scene === false && !managed) return;
  const probe = await page.evaluate(() => {
    const g = window.__game;
    return { hasLoc: Boolean(g?.loc?.def?.id) };
  }).catch(() => null);
  if (!probe?.hasLoc) return; // 不在场景内：不做地图门禁
  // 以产品 route.view API 与游戏运行态判断场景就绪；有效 pending 心跳会续租 test timeout。
  const mapTrace = [];
  let mapKey = null;
  const map = await waitMapLoaded(page, {
    testInfo,
    onSample: (s) => {
      const key = `${s.reasons.join(",") || "ready"}|${s.route?.status ?? "route-unavailable"}|${s.route?.scene ?? ""}`;
      if (key !== mapKey) {
        mapKey = key;
        mapTrace.push(`${s.elapsedMs}ms ${key} pos=${JSON.stringify(s.pos ?? null)}`);
        if (mapTrace.length > 24) mapTrace.splice(1, 1);
      }
    },
    onHeartbeat: (s) => console.log("[gate] route-heartbeat", JSON.stringify({
      ms: s.elapsedMs,
      pending: s.reasons,
      route: { status: s.route?.status ?? null, scene: s.route?.scene ?? null, next: s.route?.next?.scene ?? null, reason: s.route?.reason ?? null },
      runtime: { loc: s.locId, realm: s.realm, epoch: s.epoch, server: s.hasServer, downstream: s.downstream, loading: s.clientLoading, player: s.playerReady, grid: s.gridReady, pos: s.pos },
      leaseMs: s.leaseMs, timeoutRenewed: s.leaseRenewed, testTimeoutMs: s.timeoutMs,
      progressChanged: s.progressChanged, progressStalledMs: s.progressStalledMs,
      heartbeatCount: s.heartbeats,
    })),
  });
  const mapDetail = {
    url: page.url().split(/[?#]/, 1)[0],
    ms: map.ms ?? null,
    reasons: map.reasons ?? [],
    trace: mapTrace.join(" | "),
    sample: map.sample ?? null,
    heartbeats: map.heartbeats ?? 0,
    routeCalls: map.routeCalls ?? 0,
  };
  if (!map.ready) {
    console.log("[gate] map-not-ready", JSON.stringify(mapDetail));
    const shot = testInfo.outputPath("gate-map-not-ready.png");
    const shotOk = await page.screenshot({ path: shot }).then(() => true, () => false);
    if (shotOk) await testInfo.attach("gate-map-not-ready", { path: shot, contentType: "image/png" }).catch(() => null);
    await testInfo.attach("gate-map-state", { body: JSON.stringify(mapDetail, null, 2), contentType: "application/json" }).catch(() => null);
    const s = map.sample ?? {};
    test.skip(true, `data-precondition: 产品场景状态未就绪（route=${s.route?.status ?? "无响应"}/${s.route?.scene ?? "-"} loc=${s.locId ?? "-"} server=${s.hasServer ? "ok" : "none"} downstream=${s.downstream ? "ok" : "none"} player=${s.playerReady ? "ok" : "none"} grid=${s.gridReady ? "ok" : "none"}；reasons=${(map.reasons ?? []).join(",")}；API心跳=${map.heartbeats ?? 0} routeCalls=${map.routeCalls ?? 0} ms=${map.ms}）`);
  }
  if ((map.ms ?? 0) > 5_000) {
    console.log("[gate] map-ready", JSON.stringify({ ms: map.ms, trace: mapTrace.join(" | ") }));
    testInfo.annotations.push({ type: "text-check", description: `pending-wait: miss | beforeEach ms=${map.ms} trace=${mapTrace.join(" | ")}` });
  }
});

/**
 * 用例间清理：松开残留按键（防加载期缓冲的键在下一条生效）+ 记录门禁统计 +
 * 只关确实打开的搜刮面板/阻塞 overlay（面板栈为空不按 ESC，避免打开局内菜单）。
 */
test.afterEach(async ({ game }, testInfo) => {
  try { (await import("./flows/temp-items.mjs")).audit?.("afterEach-enter", { title: testInfo.title.slice(0, 20) }); } catch { /* ignore */ }
  const page = game.page;
  if (page.isClosed()) { await finalizeCast(testInfo); return; }
  await releaseAllKeys(page).catch(() => {});
  // 用例登记的资源回收（GM/临时物品等）：在松键之后、关面板之前执行，保证「不污染下一条」
  const cleaned = await runCleanups().catch(() => []);
  if (cleaned.length) {
    const okN = cleaned.filter((c) => c?.ok !== false).length;
    testInfo.annotations.push({ type: "text-check", description: `cleanup: ${okN}/${cleaned.length} ok | ${JSON.stringify(cleaned).slice(0, 240)}` });
  }
  const gs = getGuardStats();
  if (gs.gates.length || gs.pending) {
    testInfo.annotations.push({ type: "text-check", description: `guard: ok | gates=${gs.gates.length} pending=${gs.pending} totalMs=${gs.totalMs}` });
  }
  try {
    const state = await page.evaluate(() => ({
      loot: Boolean(document.querySelector(".loot-shell")),
      overlay: [...document.querySelectorAll(".layout-overlay,.dialog-shell,[class*='modal']")]
        .some((e) => e.offsetParent !== null && !/hud/.test(String(e.className))),
    }));
    if (state.loot || state.overlay) {
      await page.keyboard.press("Escape").catch(() => {});
      await page.waitForTimeout(400);
    }
  } catch {
    /* 清理失败不改变用例结论 */
  }
  await finalizeCast(testInfo);
});
