/**
 * 环境层：切到指定场景并等就绪 —— CLI 薄封装，逻辑全在 `flows/scene.mjs`。
 *
 * 链路（唯一）：`leaveScene`（scene.quit，释放 seat）→ `ensureMap`（州地图 + lobby 就绪）
 * → 产品 `travel.go` 服务端交接（`route.enter` 预留 + 整页导航）→ `waitSceneReady`。
 * 已在目标场景且有场景连接时跳过；`--force` 即使已在目标也退出重进一次。
 * 只连 CDP（9380），不 launch/close 浏览器；只做场景归一，不做被测动作。
 *
 * 用法：
 *   node scripts/enter-loc.mjs                          # 默认 roam
 *   node scripts/enter-loc.mjs motel
 *   node scripts/enter-loc.mjs roam --force             # 退出重进（服务端重新分配席位）
 *   node scripts/enter-loc.mjs prison --realm=5         # 主菜单/州服列表时选择目标州服
 *
 * 退出码：0=就绪；2=场景未就绪/切换失败；1=异常。
 */
import { connectGamePage } from "../flows/cdp.mjs";
import { enterScene } from "../flows/scene.mjs";

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const positional = args.filter((a) => !a.startsWith("--"));

const TARGET_LOC = positional[0] || "roam";
const FORCE = flags.has("--force");
const REALM = (() => {
  const hit = args.find((a) => a.startsWith("--realm="));
  return hit ? hit.slice("--realm=".length) : undefined;
})();

let browser = null;
try {
  const conn = await connectGamePage();
  browser = conn.browser;
  const page = conn.page;
  if (!page) throw new Error(`${conn.port} 上找不到游戏页`);

  const r = await enterScene(page, TARGET_LOC, { force: FORCE, realm: REALM, why: "cli" });
  const tv = r.travel;
  console.log(`[enter-loc] 起始 locId=${r.before}（downstream=${r.downstreamBefore}）→ 目标 ${TARGET_LOC}`);
  if (r.leave?.how === "quit") console.log(`[enter-loc] 已退出场景（${r.leave.ms}ms，seat 释放）`);
  if (r.map?.how && r.map.how !== "ready") console.log(`[enter-loc] 州地图就绪（${r.map.how}，${r.map.ms}ms）`);
  if (r.how === "already") console.log(`[enter-loc] 已在目标场景，跳过切换（${r.ms}ms）`);
  else if (r.how === "direct-url" && r.ok) console.log(`[enter-loc] 新手态直接场景 URL 到位（${r.ms}ms，realm=${r.realm ?? "intro"}）`);
  else if (r.how === "travel" && r.ok) console.log(`[enter-loc] travel.go 到位（${r.ms}ms，导航=${tv?.navMs ?? "?"}ms，realm-scene=${tv?.dest?.scene ?? "?"}）`);
  else if (r.how === "travel") console.log(`[enter-loc] travel.go 失败（${r.reason ?? "unknown"}；${r.ms}ms）`);
  if (r.reason === "novice-realm-empty") console.log(`[enter-loc] 账号在红名号序章（realm 空），不能 travel.go 到 ${TARGET_LOC}；先完成越狱/入州`);
  console.log(`[enter-loc] sceneReady=${r.ok} how=${r.how} locId=${TARGET_LOC} readyMs=${r.ready?.ms ?? "?"} samples=${r.ready?.samples ?? "?"} reasons=${JSON.stringify(r.ready?.reasons ?? [r.reason ?? "ok"])}`);
  if (!r.ok) process.exitCode = 2;
} catch (err) {
  console.error(`[enter-loc] ERR ${String(err?.message ?? err).slice(0, 200)}`);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
}
