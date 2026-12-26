/**
 * story：剧情类用例的前置重置（当前覆盖红名号序章 012-014）。
 *
 * 业务事实（2026-12-11 实机核对）：
 *   - `gm.guide.reset` 的 `mode=prison`（ADMIN_GM_GUIDE_MODE_RESET_PRISON）会把账号档案重置回新手监狱：
 *     `guide.done=[]`、`kol=0`、`prison_spit=0`、`prison_escaped=0`，并**清除州服归属**（`realm=""`，intro 态）。
 *   - 重置必须在**退出场景后**做（旧 room save 会覆盖档案）；intro 态没有州服 lobby，`travel.go` 不可用，
 *     需直接打开 `?realm-scene=prison&realm=<RN_REALM>` 进场景。
 *   - 重置后 `route.view` 无权限是预期（`realm=""`），不要用 `travel.go` 判失败；以 `downstream` + `loc` 为准。
 *
 * 用法（在 spec 开头、读取 before 状态之前）：
 *   const prep = await preparePrisonStory(page, { require: "talk" });
 *   if (!prep.ok) test.skip(true, `data-precondition: 剧情前置无法建立（${prep.reason}）`);
 *
 * require：
 *   start = kol/spit/escaped 全 0（完整序章起点）
 *   talk  = kol < 1（还没和烙印经纪人谈）
 *   spit  = prison_spit == 0（还没踢餐盘）
 *   escape= prison_escaped == 0（还没乘艇离开）
 *
 * `RN_NO_STORY_RESET=1` 时只做场景保证、不重置（保留旧的手动前置/跳过行为）。
 */
import { readState } from "./prologue.mjs";
import { readGameSession, readSessionBundle, seedGameSession } from "./session.mjs";
import { leaveScene } from "./travel.mjs";
import { gmResetStory } from "./gm.mjs";
import { enterScene, readDownstream } from "./scene.mjs";

const REQUIRE = {
  start: (s) => (s.guideFlags?.kol ?? 0) === 0 && (s.stats?.prison_spit ?? 0) === 0 && (s.stats?.prison_escaped ?? 0) === 0,
  talk: (s) => (s.guideFlags?.kol ?? 0) < 1,
  spit: (s) => (s.stats?.prison_spit ?? 0) === 0,
  escape: (s) => (s.stats?.prison_escaped ?? 0) === 0,
};

async function waitRequirement(page, req, timeoutMs = 5_000) {
  const t0 = Date.now();
  let st = await readState(page);
  while (!req(st) && Date.now() - t0 < timeoutMs) {
    await page.waitForTimeout(300);
    st = await readState(page);
  }
  return st;
}

/**
 * 保证红名号序章前置；不满足时用 gm.guide.reset 重置并进入 intro prison。
 * @param {import("@playwright/test").Page} page
 * @param {object} [opts]
 * @param {"start"|"talk"|"spit"|"escape"} [opts.require] 需要的前置档位
 * @param {"prison"|"lenny"|"skipAll"} [opts.mode]       重置模式（默认 prison）
 * @param {number} [opts.timeoutMs]                       单步超时（默认 180s）
 * @returns {Promise<{ok:boolean, reset:boolean, how:string, before:object, after:object|null,
 *   reason:string|null, ms:number, resetResult?:object|null, scene?:object|null}>}
 */
export async function preparePrisonStory(page, { require = "start", mode = "prison", timeoutMs = 180_000, testInfo = null } = {}) {
  const t0 = Date.now();
  const req = REQUIRE[require] ?? REQUIRE.start;
  const before = await readState(page);
  let sess = await readGameSession(page);
  if (!sess?.openid) {
    const bundle = readSessionBundle();
    const token = process.env.RN_SESSION_TOKEN?.trim() || bundle?.token;
    if (token) {
      await seedGameSession(page, { token }).catch(() => null);
      sess = await readGameSession(page).catch(() => sess);
    }
  }
  const noReset = process.env.RN_NO_STORY_RESET === "1";
  const inPrison = before.locId === "prison" && (await readDownstream(page));
  // 只有「已在 prison 且读到满足要求的状态」才复用；地图/主菜单的空状态不可信，必须 reset
  const satisfied = inPrison && req(before);

  // 已满足且已在 prison：只做就绪确认，不动账号
  if (satisfied) {
    const scene = await enterScene(page, "prison", { why: `story:${require}`, testInfo });
    return {
      ok: scene.ok, reset: false, how: "already", before, after: scene.ok ? await readState(page) : null,
      reason: scene.ok ? null : `scene:${scene.reason ?? "not-ready"}`, ms: Date.now() - t0, scene,
    };
  }

  if (noReset) {
    return { ok: false, reset: false, how: "skip", before, after: null, reason: `not-satisfied(${require}) & RN_NO_STORY_RESET=1`, ms: Date.now() - t0 };
  }
  const openid = sess?.openid ?? process.env.RN_OPENID?.trim() ?? null;
  if (!openid) {
    return { ok: false, reset: false, how: "reset", before, after: null, reason: "openid-missing（页面无 __game.realm.openid）", ms: Date.now() - t0 };
  }

  // 1) 退出场景（旧 room save 落盘），2) 重置档案，3) 直接进 intro prison
  const leave = await leaveScene(page, { timeoutMs: 30_000 });
  if (!leave.ok) {
    return { ok: false, reset: false, how: "leave", before, after: null, reason: `leave:${leave.reason}`, ms: Date.now() - t0, scene: leave };
  }
  const resetResult = await gmResetStory(page, {
    mode,
    openid,
    realmId: sess?.realm || process.env.RN_REALM || undefined,
    cycleEpoch: Number(sess?.epoch) > 0 ? Number(sess.epoch) : undefined,
  });
  if (!resetResult.ok) {
    return { ok: false, reset: true, how: "reset", before, after: null, reason: `gm.guide.reset:${resetResult.error ?? "failed"}`, ms: Date.now() - t0, resetResult };
  }
  // prison reset 后客户端 realm 可能仍是旧值（实测 5），必须强制 direct-url，避免走 travel.go 卡在 resume/收网通告
  const scene = await enterScene(page, "prison", { why: `story:${require}`, force: true, direct: true, testInfo });
  const after = scene.ok ? await waitRequirement(page, req) : null;
  const ok = Boolean(scene.ok && after && req(after));
  return {
    ok, reset: true, how: "reset+boot", before, after, resetResult, scene,
    reason: ok ? null : (scene.ok ? `state-not-satisfied(${require})` : `scene:${scene.reason ?? "not-ready"}`),
    ms: Date.now() - t0,
  };
}
