/**
 * travel-go：**无 UI 换图** CLI（产品 `travel.go` 服务端交接），复用 `flows/scene.enterScene`。
 *
 * 链路：已在场景 → `leaveScene`（scene.quit，释放 seat）→ `ensureMap`（州地图 + lobby 就绪）
 *      → `g.act("travel.go",{id})` → 整页导航到 `realm-scene=...` → 场景连接 + `route=active`。
 *
 * 关键前置：发 `travel.go` 时 `g.loc` 必须为 null；州地图 lobby 必须就绪（`link.call` + `route=map`）。
 *
 * 用法：
 *   node scripts/travel-go.mjs motel                 # 火烈鸟礁（realm-scene=tavern）
 *   node scripts/travel-go.mjs roam                  # 迈阿密（realm-scene=city&location=roam）
 *   node scripts/travel-go.mjs prison                # 红名号
 *   node scripts/travel-go.mjs roam --force          # 已在目标也退出重进一次
 *   node scripts/travel-go.mjs motel --dry           # 只打印计划，不发请求
 *   node scripts/travel-go.mjs prison --timeout=180000
 *
 * 退出码：0=已到位且服务端 active；2=换图失败/未就绪；1=异常。
 */
import { connectGamePage } from "../flows/cdp.mjs";
import { enterScene } from "../flows/scene.mjs";
import { destOf, readTravelState } from "../flows/travel.mjs";

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const positional = args.filter((a) => !a.startsWith("--"));
const TARGET = String(positional[0] || "roam");
const FORCE = flags.has("--force");
const DRY = flags.has("--dry");
const TIMEOUT = Number((args.find((a) => a.startsWith("--timeout=")) || "").slice("--timeout=".length)) || 120_000;
const DEST = destOf(TARGET);

let browser = null;
try {
  const conn = await connectGamePage();
  browser = conn.browser;
  const page = conn.page;
  if (!page) throw new Error(`${conn.port} 上找不到游戏页`);

  if (DRY) {
    const st = await readTravelState(page);
    console.log(`[travel-go] 计划：${st?.loc ?? "map"} → ${DEST.loc}（realm-scene=${DEST.scene}${DEST.location ? `，location=${DEST.location}` : ""}）`);
    console.log(JSON.stringify({ ok: true, dry: true, target: TARGET, dest: DEST, from: st?.loc ?? null }));
    process.exit(0);
  }

  const r = await enterScene(page, TARGET, {
    force: FORCE, why: "cli-travel-go", travelTimeoutMs: TIMEOUT,
  });
  const tv = r.travel;
  if (r.how === "already") {
    console.log(`[travel-go] 已在 ${DEST.loc}（downstream=true），跳过。--force 可重建`);
    console.log(JSON.stringify({ ok: true, how: "already", target: TARGET, dest: DEST, ms: r.ms }));
    process.exit(0);
  }
  console.log(`[travel-go] ${r.before ?? "map"} → ${DEST.loc}（realm-scene=${DEST.scene}）`);
  if (r.how === "direct-url") {
    console.log(`[travel-go] 新手态直接场景 URL 到位（${r.ms}ms，realm=${r.realm ?? "intro"}）`);
  } else {
    console.log(`[travel-go] navigated=${tv?.navigated ?? false} navMs=${tv?.navMs ?? "?"} loc=${tv?.scene?.loc ?? null} downstream=${Boolean(tv?.scene?.downstream)} route=${tv?.route?.status ?? null} readyMs=${r.ready?.ms ?? "?"} samples=${r.ready?.samples ?? "?"} ${r.ms}ms`);
  }
  console.log(JSON.stringify({
    ok: r.ok, target: TARGET, dest: DEST, how: r.how, ms: r.ms,
    url: tv?.url ?? page.url(), navMs: tv?.navMs ?? null, reason: r.reason ?? tv?.reason ?? null,
  }));
  if (!r.ok) process.exitCode = 2;
} catch (err) {
  console.error(`[travel-go] ERR ${String(err?.message ?? err).slice(0, 240)}`);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
}
