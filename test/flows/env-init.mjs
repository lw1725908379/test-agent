/**
 * env-init：**测试环境初始化单一入口**（可选重置剧情 → 直达目标场景）。
 *
 * 用法（用例/脚本）：
 *   const { initTestEnv } = await import("../flows/env-init.mjs");
 *   await initTestEnv(page, "roam", { resetStory: true });           // 重置剧情 + 直达 roam
 *   await initTestEnv(page, "motel", { force: true });               // 只归一场景（清运行时残留）
 *
 * 重置剧情走服务端 Admin 动作 `gm.guide.reset`（管理后台，账号与客户端一致）；
 * 需要显式 `resetStory: true` 才执行，不会默认清进度。
 *
 * 启动健壮性（2026-12-12）：
 *   - 页面无身份（浏览器重启/主菜单）：用 `test/.session/game-session.json` 或 RN_SESSION_TOKEN 注入 session 并重载；
 *   - 重置前若没有已加入州服的 realm/epoch：先 pre-join 一次（enterScene force=false），拿到会话后再重置；
 *   - 成功后把 {openid, token, expires, realm, epoch} 持久化回 bundle，下次重启直接恢复。
 */
import { enterScene } from "./scene.mjs";
import { gmResetStory } from "./gm.mjs";
import {
  readGameSession,
  readSessionBundle,
  readSessionToken,
  saveSessionBundle,
  seedGameSession,
  ensureRealmJoined,
} from "./session.mjs";
import { ensureOnFoot as ensureOnFootNow } from "./on-foot.mjs";
import { waitPendingClear } from "./pending.mjs";
import { loadEnv } from "../env.mjs";

/**
 * @param {import("@playwright/test").Page} page
 * @param {string|{locId:string, pin?:string}} target 目标场景
 * @param {object} [opts]
 * @param {boolean} [opts.resetStory]        是否先重置剧情（默认 false，显式开启）
 * @param {"lenny"|"prison"|"skipAll"|"none"} [opts.resetStoryMode] 重置模式（默认 lenny）
 * @param {boolean} [opts.clearResearchTree] 同时清黑市/研究解锁
 * @param {string}  [opts.resetStoryAction]  覆盖服务端 action 名（默认 gm.guide.reset）
 * @param {object}  [opts.resetStoryParams]  其余重置参数
 * @param {string}  [opts.expectOpenid]      期望账号（默认取 RN_OPENID；不一致直接拒绝初始化）
 * @param {boolean} [opts.force]             已在目标场景也重建（默认 true，清运行时残留）
 * @param {boolean} [opts.ensureOnFoot]      场景就绪后若在载具上，实时查出生点 TP 下车（默认 false）
 * @param {string}  [opts.why]               审计标记
 * @param {object}  [opts.testInfo]          Playwright testInfo；场景 pending 时续租用例 timeout
 * @returns {Promise<{ok:boolean, session?:object|null, reset:object|null, scene:object,
 *   prejoin?:object|null, seeded?:object|null, sessionSource?:string|null, bundleSaved?:boolean, onFoot?:object, reason?:string}>}
 */
export async function initTestEnv(page, target, {
  resetStory = false,
  resetStoryMode = "lenny",
  clearResearchTree = false,
  resetStoryAction = null,
  resetStoryParams = {},
  expectOpenid = null,
  force = true,
  ensureOnFoot = false,
  testInfo = null,
  why = "env-init",
} = {}) {
  const out = {
    ok: false, session: null, reset: null, scene: null, prejoin: null,
    seeded: null, sessionSource: null, bundleSaved: false, reason: null,
  };
  const want = expectOpenid || process.env.RN_OPENID?.trim() || loadEnv().RN_OPENID?.trim() || null;

  // 1) 页面当前会话（在场景里时 realm/epoch/openid 都有）
  let session = await readGameSession(page).catch(() => null);
  let source = session?.openid ? "page" : null;

  // 2) 页面没有身份（重启/主菜单）：用 session bundle / RN_SESSION_TOKEN 注入并重载
  if (!session?.openid) {
    const bundle = readSessionBundle();
    const token = process.env.RN_SESSION_TOKEN?.trim() || bundle?.token || null;
    if (token) {
      out.seeded = await seedGameSession(page, { token });
      if (out.seeded.ok) {
        session = await readGameSession(page).catch(() => null);
        source = process.env.RN_SESSION_TOKEN?.trim() ? "env-token" : "bundle";
      }
    }
  }
  out.session = session;

  // 3) 账号守卫：页面已有账号且与期望不一致，拒绝继续
  if (want && session?.openid && session.openid !== want) {
    out.reason = "openid-mismatch：当前会话与配置的账号不一致";
    return out;
  }
  if (resetStory && !session?.openid) {
    out.reason = "openid-missing：无法核对当前页面账号，拒绝重置剧情";
    return out;
  }

  // 4) 重置前确保已加入州服：优先产品 API joinFirst（不走 UI），失败再退回 enterScene
  const prejoin = async (tag) => {
    const wantRealm = process.env.RN_REALM || loadEnv().RN_REALM || session?.realm || null;
    const wantEpoch = Number(process.env.RN_EPOCH) > 0
      ? Number(process.env.RN_EPOCH)
      : (session?.epoch || null);
    const lobby = wantRealm
      ? await ensureRealmJoined(page, { realm: wantRealm, epoch: wantEpoch }).catch((err) => ({ ok: false, reason: String(err?.message ?? err) }))
      : { ok: false, reason: "realm-missing" };
    if (lobby.ok) {
      session = await readGameSession(page).catch(() => session);
      out.session = session;
      out.prejoin = { ...lobby, via: "lobby" };
      source = source || "lobby-join";
      return;
    }
    const enter = await enterScene(page, target, { force: false, why: `${why}:${tag}`, testInfo, expectOpenid: session?.openid })
      .catch((err) => ({ ok: false, reason: String(err?.message ?? err) }));
    session = await readGameSession(page).catch(() => session);
    out.session = session;
    out.prejoin = { ...enter, via: "enterScene", lobby };
    if (session?.openid) source = source || "pre-join";
  };
  const resetOnce = () => gmResetStory(page, {
    action: resetStoryAction,
    mode: resetStoryMode,
    clearResearchTree,
    openid: want || session?.openid || undefined,
    realmId: session?.realm || process.env.RN_REALM || undefined,
    cycleEpoch: session?.epoch || (Number(process.env.RN_EPOCH) > 0 ? Number(process.env.RN_EPOCH) : undefined),
    expectOpenid: want,
    params: resetStoryParams,
  });

  if (resetStory) {
    if (!session?.realm || !session?.epoch) await prejoin("pre-join");
    out.reset = await resetOnce();
    // 页面/会话是旧副本（有 realm/epoch 但未真正 join）：先 pre-join 再重试一次
    if (!out.reset.ok && !out.prejoin && /请求参数不合法|openid-missing/.test(String(out.reset.error))) {
      await prejoin("pre-join-retry");
      out.reset = await resetOnce();
    }
    if (!out.reset.ok) {
      const pj = out.prejoin;
      out.reason = `${out.reset.error}（source=${source ?? "-"}, prejoin=${pj?.ok ?? "-"}${pj?.reason ? `:${pj.reason}` : ""}, realm=${session?.realm ?? "-"}, epoch=${session?.epoch ?? "-"}）`;
      return out;
    }
  }

  // 6) 进目标场景（重置会释放场景，这里统一重建）
  // prison reset 后 realm 可能被清/客户端仍是旧值，强制 direct-url，避免 travel.go 卡在 resume/收网通告
  const targetLoc = target && typeof target === "object" ? target.locId : String(target);
  const directPrison = targetLoc === "prison"
    && (resetStoryMode === "prison" || String(resetStoryMode).endsWith("RESET_PRISON"));
  out.scene = await enterScene(page, target, { force, why, direct: directPrison, testInfo, expectOpenid: session?.openid });
  out.ok = out.scene.ok;
  if (!out.ok) out.reason = out.scene.reason ?? (out.scene.ready?.reasons ?? []).join(",");
  // 共享 pending 守护：场景就绪后仍可能有 downstream.loading / pendingH / 载入失败告警，
  // 必须在 spec 执行任何动作前清干净，否则 Enter/交互会在加载过程中被吞掉。
  if (out.ok) {
    const pend = await waitPendingClear(page, { testInfo, reason: why });
    out.pending = { ok: pend.ok, ms: pend.ms ?? null, reasons: pend.last?.reasons ?? [], samples: pend.samples ?? null, failureText: pend.failureText ?? null };
    if (!pend.ok) {
      out.ok = false;
      out.reason = pend.failureText
        ? `载入失败：${pend.failureText}`
        : `pending:${(pend.last?.reasons ?? []).join(",") || "timeout"}`;
    }
  }
  if (out.ok && ensureOnFoot) {
    out.onFoot = await ensureOnFootNow(page);
    if (!out.onFoot.ok) {
      out.ok = false;
      out.reason = `on-foot:${out.onFoot.reason}`;
    }
  }

  // 7) 持久化 session bundle（openid + token + realm/epoch），浏览器重启后可恢复
  if (out.ok) {
    const token = await readSessionToken(page);
    const after = await readGameSession(page).catch(() => session);
    if (after?.openid) session = after;
    if (token && session?.openid && session?.realm && session?.epoch) {
      out.bundleSaved = saveSessionBundle({
        openid: session.openid,
        token,
        expires: session.expiresAt,
        realm: session.realm,
        epoch: session.epoch,
        scene: session.scene,
      });
    }
  }
  out.sessionSource = source;
  return out;
}
