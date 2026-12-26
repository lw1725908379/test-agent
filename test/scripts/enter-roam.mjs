/**
 * 进 roam（迈阿密海滨特区）——`enter-loc` 的固定场景别名，供手动/旧脚本调用。
 *
 * 只走产品 `travel.go` 服务端交接（复用 `flows/scene.enterScene`）；不做 UI 兜底。
 * 等价于：node scripts/enter-loc.mjs roam
 *
 * 用法：node scripts/enter-roam.mjs [--force]
 */
import { connectGamePage } from "../flows/cdp.mjs";
import { enterScene } from "../flows/scene.mjs";

const FORCE = new Set(process.argv.slice(2).filter((a) => a.startsWith("--"))).has("--force");

let browser = null;
try {
  const conn = await connectGamePage();
  browser = conn.browser;
  const page = conn.page;
  if (!page) throw new Error(`${conn.port} 上找不到游戏页`);

  const r = await enterScene(page, "roam", { force: FORCE, why: "cli-enter-roam" });
  console.log(`[enter-roam] 起始 locId=${r.before} → roam（how=${r.how}，${r.ms}ms）`);
  console.log(`[enter-roam] sceneReady=${r.ok} locId=roam reasons=${JSON.stringify(r.ready?.reasons ?? [r.reason ?? "ok"])}`);
  if (!r.ok) process.exitCode = 2;
} catch (err) {
  console.error(`[enter-roam] ERR ${String(err?.message ?? err).slice(0, 200)}`);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
}
