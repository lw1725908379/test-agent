import test from "node:test";
import assert from "node:assert/strict";
import { waitSceneReady } from "./start.mjs";
import { sceneForSpec } from "./spec-scene.mjs";

test("spec 文件名映射目标场景", () => {
  assert.equal(sceneForSpec("D:\\repo\\test\\specs\\ROW-041.spec.mjs"), "roam");
  assert.equal(sceneForSpec("test/specs/ROW-048.spec.mjs"), "motel");
  assert.equal(sceneForSpec("test/specs/ROW-012-014.spec.mjs"), "prison");
});

function fakePage(route, { playerReady = true, intro = false } = {}) {
  const player = { alive: playerReady, x: 1, y: 0, z: 2 };
  const game = {
    hasServer: true,
    realm: { realm: intro ? "" : "5" },
    loc: { def: { id: intro ? "prison" : "roam" }, player, grid: { cols: 5, rows: 5 } },
    link: { downstream: { loading: false }, call: route },
  };
  return {
    game,
    async evaluate(fn) {
      const previous = globalThis.window;
      globalThis.window = { __game: game };
      try { return await fn(); } finally { globalThis.window = previous; }
    },
    waitForTimeout(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); },
  };
}

test("pending route 心跳续租，角色就绪后通过", async () => {
  let calls = 0;
  const page = fakePage(async () => {
    calls += 1;
    if (calls >= 3) page.game.loc.player.alive = true;
    return { status: calls < 3 ? "waiting" : "active", scene: "city" };
  }, { playerReady: false });
  const info = { timeout: 100, setTimeout(ms) { this.timeout = ms; } };
  const result = await waitSceneReady(page, { locId: "roam", stableMs: 0, pollMs: 2, heartbeatMs: 4, leaseMs: 25, testInfo: info });
  assert.equal(result.ready, true);
  assert.ok(result.heartbeats >= 2);
  assert.ok(info.timeout > 100);
});

test("服务端 active 但客户端仍在加载时不得提前执行", async () => {
  let calls = 0;
  const page = fakePage(async () => {
    if (++calls === 3) page.game.link.downstream.loading = false;
    return { status: "active", scene: "city" };
  });
  page.game.link.downstream.loading = true;
  const result = await waitSceneReady(page, { locId: "roam", stableMs: 0, pollMs: 2, heartbeatMs: 4, leaseMs: 25 });
  assert.equal(result.ready, true);
  assert.ok(result.heartbeats >= 2);
  assert.ok(result.reasonMs["client-loading"] > 0);
});

test("无法读取客户端加载状态时保持未就绪", async () => {
  const page = fakePage(async () => ({ status: "active" }));
  delete page.game.link.downstream.loading;
  let seen = false;
  await waitSceneReady(page, { stableMs: 0, pollMs: 2, heartbeatMs: 4, leaseMs: 25, onHeartbeat(s) {
    if (s.reasons.includes("client-loading-unknown")) { seen = true; page.game.link.downstream.loading = false; }
  } });
  assert.equal(seen, true);
});

test("无响应或未知状态不会续租，失联后返回原因", async () => {
  for (const route of [() => new Promise(() => {}), async () => ({ status: "error" })]) {
    const info = { timeout: 100, setTimeout(ms) { this.timeout = ms; } };
    const result = await waitSceneReady(fakePage(route), { pollMs: 2, heartbeatMs: 4, leaseMs: 25, testInfo: info });
    assert.equal(result.ready, false);
    assert.ok(result.reasons.includes("route-view-heartbeat-expired"));
    assert.equal(info.timeout, 100);
  }
});

test("页面阻塞时服务端 API 心跳续租，但不得提前放行", async () => {
  let runtimeCalls = 0;
  const page = fakePage(async () => ({ status: "active" }));
  const evaluate = page.evaluate;
  page.evaluate = async (fn) => {
    if (String(fn).includes("locName") && ++runtimeCalls < 2) return new Promise(() => {});
    return evaluate(fn);
  };
  const info = { timeout: 100, setTimeout(ms) { this.timeout = ms; } };
  let heartbeats = 0;
  const result = await waitSceneReady(page, { locId: "roam", stableMs: 0, pollMs: 1, heartbeatMs: 5, leaseMs: 40, testInfo: info, routeFallback: async () => ({ status: "active", scene: "city" }), onHeartbeat(s) { if (s.reasons.includes("no-sample")) heartbeats++; } });
  assert.equal(result.ready, true);
  assert.ok(heartbeats > 0);
  assert.ok(info.timeout > 100);
});

test("序章无 lobby 可按场景运行态就绪，不伪造 API 心跳", async () => {
  const page = fakePage(async () => { throw new Error("no lobby"); }, { intro: true });
  const result = await waitSceneReady(page, { locId: "prison", stableMs: 0, pollMs: 2, heartbeatMs: 4, leaseMs: 25 });
  assert.equal(result.ready, true);
  assert.equal(result.heartbeats, 0);
});
