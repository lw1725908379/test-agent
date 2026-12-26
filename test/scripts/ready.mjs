/**
 * ready：场景/HUD 加载状态查询与等待（环境层，`flows/start.mjs` 的薄 CLI）。
 *
 * 产品判据：route.view 与游戏运行态；不依赖 HUD/loading 样式。
 *
 * 用法：
 *   node scripts/ready.mjs                     # 单次查状态（就绪 exit 0，未就绪 exit 2）
 *   node scripts/ready.mjs --loc=prison        # 同时要求 locId=prison
 *   node scripts/ready.mjs --wait              # 等到就绪或 API 心跳失联
 *   node scripts/ready.mjs --wait --loc=motel --stable=1500
 *
 * 输出最后一行是 JSON（含 reasons / reasonMs / 采样），可直接被编排/脚本解析。
 */
import { connectGamePage } from "../flows/cdp.mjs";
import { readSceneLoadState, sceneReadyReasons, waitSceneReady, getFakeLoadingCount } from "../flows/start.mjs";

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const argOf = (n) => {
  const p = `--${n}=`;
  const hit = args.find((a) => a.startsWith(p));
  return hit ? hit.slice(p.length) : null;
};
const WAIT = flags.has("--wait");
const LOC = argOf("loc") || null;
const STABLE = Number(argOf("stable")) || 1_200;

let browser = null;
try {
  const conn = await connectGamePage();
  browser = conn.browser;
  const page = conn.page;
  if (!page) throw new Error(`${conn.port} 上找不到游戏页`);

  if (!WAIT) {
    const s = await readSceneLoadState(page);
    const reasons = sceneReadyReasons(s, LOC);
    console.log(`[ready] loc=${s?.locId ?? null} ready=${!reasons.length} reasons=${JSON.stringify(reasons)} route=${s?.route?.status ?? "-"} player=${s?.playerReady ?? "-"} grid=${s?.gridReady ?? "-"}`);
    console.log(JSON.stringify({ ok: !reasons.length, reasons, state: s }));
    if (reasons.length) process.exitCode = 2;
  } else {
    const started = Date.now();
    let lastKey = "";
    let lastLog = 0;
    const r = await waitSceneReady(page, {
      locId: LOC,
      stableMs: STABLE,
      onSample: (s) => {
        const key = (s.reasons ?? []).join(",");
        const now = Date.now();
        if (key !== lastKey || now - lastLog >= 5_000) {
          lastKey = key;
          lastLog = now;
          console.log(`[ready] ${now - started}ms waiting reasons=${JSON.stringify(s.reasons)} route=${s.route?.status ?? "-"} loc=${s.locId ?? null}`);
        }
      },
    });
    console.log(`[ready] ready=${r.ready} ms=${r.ms} samples=${r.samples} reasons=${JSON.stringify(r.reasons)} reasonMs=${JSON.stringify(r.reasonMs)} fakeLoadingHidden=${getFakeLoadingCount()}`);
    console.log(JSON.stringify({ ok: r.ready, ms: r.ms, samples: r.samples, reasons: r.reasons, reasonMs: r.reasonMs, last: r.sample }));
    if (!r.ready) process.exitCode = 2;
  }
} catch (err) {
  console.error(`[ready] ERR ${String(err?.message ?? err).slice(0, 200)}`);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
}
