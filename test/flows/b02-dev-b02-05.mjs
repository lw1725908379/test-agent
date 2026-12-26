/**
 * b02-dev-b02-05：B02 角色代号校验共享 flow（ROW-185/186/187/188 共用的真实交互与成绩单回读）。
 *
 * 覆盖产品链（D:/codes/redname @ e33eb722bb，只读）：
 * - 建角页代号校验纯函数：`game/src/core/data/nickname.ts:9-31`（NICKNAME_MIN=3、拉丁字母/数字/空格、
 *   不可纯数字、首尾空格、连续空格、上限 24）；错误文案 `NICKNAME_ERRORS`；
 * - 提交入口：`game/src/ui/panels/servers.ts:252-257` `checkCallsign(raw)` **先 raw.trim() 再 nicknameError(trimmed)**，
 *   不通过时 `submitCreate` 直接 return（`:604-616`，不发 onSubmit、不关面板、不进加载）；
 * - 错误提示节点：`game/src/ui-components/web/launch/profile-onboard-view/index.ts:248-249,447`
 *   （代号字段内 `.rn-pc-profile-onboard-err[role="alert"]`，`:empty` 隐藏）；
 * - 通过后：`servers.ts:617-640` → `net/realmClient.ts:1519-1573` `POST /api/realm/profile.alias`
 *   （服务端 `redname-server/services/lobby/internal/service/progress.go:34-61`，`entity.ValidAlias` 不自动 trim）
 *   → `:1976-1989,2115-2143` 进入 intro 监狱（prison kind → loading `ship.webp`）；
 * - 因此 `" RedName "`（首尾空格）在客户端被 trim 成 `RedName` 后通过并建档；`"Red  Name"`（连续空格）被客户端拦截
 *   显示「昵称不能包含两个或更多连续空格」。旧 CSV 的「代号至少 3 个字符」等旧文案只记 info，不硬判原文。
 *
 * 隔离与凭据安全：
 * - 每一行使用 `browser.newContext()` 新建的隔离 incognito context，经 `b02-dev-b02-01.mjs` 的主菜单/建角页
 *   `POST /api/realm/login` 一次性随机 dev 账号（前缀 `gap_b02_`）；凭据与 token 只在内存中流转，不打印、不落盘；
 * - 所有等待均为产品状态轮询（`pollUntil`）；真实键盘输入/鼠标点击；不调用 GM、不注入产品状态。
 */
import fs from "node:fs";
import path from "node:path";
import { pollUntil } from "./poll.mjs";
import { adminGuideReset } from "./admin-api.mjs";
import {
  gameEntryUrl, openIsolatedGame, readOnboardState, readFlowState,
  createDisposableDevAccount, injectRealmSession, readProfileViaApi,
  typeCallsign, waitOnboard, closeIsolated,
} from "./b02-dev-b02-01.mjs";
import { submitOnboardAndObserve } from "./b02-dev-b02-02.mjs";
import { submitEmptyAndObserve } from "./b02-dev-b02-04.mjs";

/** B02 建角用例共享：按槽位分配独立的已激活账号（可用 RN_B02_ONBOARD_ACCOUNTS 覆盖，逗号分隔）；槽位 8 用池中实存的 rn_qa_379，槽位 9 供 ROW-188 用 rn_qa_378，槽位 10 供 ROW-183 用 rn_qa_377。 */
const PROVISION_ACCOUNT_IDS = String(process.env.RN_B02_ONBOARD_ACCOUNTS || "rn_qa_380,rn_qa_381,rn_qa_382,rn_qa_383,rn_qa_384,rn_qa_385,rn_qa_386,rn_qa_387,rn_qa_379,rn_qa_378,rn_qa_377")
  .split(",").map((s) => s.trim()).filter(Boolean);

/** 只读载入专用账号凭据（仅内存，不打印、不落盘、不触碰 lane/其它实例账号）。 */
function provisionAccountAt(slot) {
  try {
    const file = path.resolve(import.meta.dirname, "../../.secrets/account-pool.json");
    const pool = JSON.parse(fs.readFileSync(file, "utf8"));
    const id = PROVISION_ACCOUNT_IDS[Number(slot) % PROVISION_ACCOUNT_IDS.length];
    const acc = (pool.accounts || []).find((a) => a.id === id);
    return acc && acc.password && acc.openid ? { id: acc.id, password: acc.password, openid: acc.openid } : null;
  } catch { return null; }
}

/**
 * 自主构造「已激活且未建角」账号前置：产品 Admin GM `gm.guide.reset(RESET_PRISON)` 清 alias/alias_locked
 * （admin.pb.go:5571 权限 economy.gm.apply；admin/internal/service/gm/guide.go:124-140 → lobby progress.go:283
 * → realmstore/profile_progress.go:567-577,669-686），再用该账号 /api/realm/login 换会话并校验 activated=true。
 * rn-test 开启 auth.require_activation 时新号 /api/realm/login 只能拿到 activated=false，唯一客户端激活路径
 * `account.activate {invite_code}` 需要邀请码（realmClient.ts:1749-1763、repo/account/invite.go:42-106），
 * 当前 Admin 无 player.account.write/player.invite.write；因此走产品已有的 GM 复位能力，不伪造激活、不改产品。
 * 返回 { ok, openid, token, expires, cleanup }；cleanup 把该专用账号复位回未建角基线。
 */
async function provisionActivatedOnboardAccount(page, slot) {
  const acc = provisionAccountAt(slot);
  if (!acc) return { ok: false, reason: "专用已激活账号池不可用" };
  const reset = await adminGuideReset(acc.openid, { mode: "ADMIN_GM_GUIDE_MODE_RESET_PRISON" });
  if (!reset?.ok) return { ok: false, reason: `GM RESET_PRISON 复位未建角档案失败：${reset?.error || reset?.status || "unknown"}` };
  const login = await createDisposableDevAccount(page, { account: acc });
  if (!login?.ok || login.activated !== true) return { ok: false, reason: `专用账号登录/激活态失败：${login?.reason || "activated!=true"}` };
  return {
    ...login,
    via: "api-provisioned+gm-reset",
    cleanup: () => adminGuideReset(acc.openid, { mode: "ADMIN_GM_GUIDE_MODE_RESET_PRISON" }).catch(() => null),
  };
}

/** 产品源码 nickname.ts 的规则分类（仅用于把真实提示归类到规则，容忍昵称/代号新旧文案）。 */
export const CALLSIGN_RULE_PATTERNS = Object.freeze({
  length: /至少.{0,4}3|3.{0,5}(个)?字符|长度/,
  symbols: /拉丁|字母.*数字.*空格|仅.{0,4}字母|非法字符/,
  digitsOnly: /不能只.{0,4}数字|纯数字/,
  edgeSpace: /首尾|开头.{0,4}结尾.{0,4}空格/,
  doubleSpace: /连续空格|两个或更多.{0,4}空格/,
});

/** 把建角页实际错误提示归类到 nickname.ts 规则；空文本返回 rule=null。 */
export function classifyCallsignError(text) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!s) return { rule: null, text: "", matched: [] };
  const matched = [];
  for (const [rule, re] of Object.entries(CALLSIGN_RULE_PATTERNS)) {
    if (re.test(s)) matched.push(rule);
  }
  return { rule: matched[0] ?? "unknown", text: s, matched };
}

/** 建角页提示是否命中预期规则（规则语义匹配，不硬判旧 CSV 文案原文）。 */
export function errorMatchesRule(obs, expectedRule) {
  if (!obs) return false;
  return Boolean(obs.errorShown && obs.errorRule && obs.errorRule.rule === expectedRule);
}

/** 去掉 profile.view 返回中的敏感/无关字段，只保留权威成绩单字段。 */
export function sanitizeProfile(p) {
  if (!p) return { ok: false, status: null, code: null, name: "", realm: "", epoch: 0, aliasLocked: false, prisonCleared: false, reason: "no-profile-response" };
  return {
    ok: Boolean(p.ok),
    status: p.status ?? null,
    code: p.code ?? null,
    name: String(p.name ?? ""),
    realm: String(p.realm ?? ""),
    epoch: Number(p.epoch ?? 0) || 0,
    aliasLocked: p.aliasLocked === true,
    prisonCleared: p.prisonCleared === true,
    reason: p.reason ?? p.message ?? null,
  };
}

/**
 * 打开一行专用的隔离建角前置：隔离 incognito context → 确认未建角 → 账号会话 → 建角页。
 * provisionAccount 非 null 时按槽位构造「已激活且未建角」专用账号（ROW-185/186/187），否则沿用一次性 dev 账号（需邀请码）。
 * 产品口径（D:\codes\redname @ c911bce52c）：realmMode 启动不再经主菜单（main.ts:1148-1149 直接 startChoice="run"；
 * realmClient.ts:1972-1989 needsRealmCreation → runRealmAliasCreation → panels.open("onlineOnboard",{realmIdentity:true})），
 * 因此不再等待 main-menu-view / 点击主菜单「出发」，改为注入会话后重进隔离入口直抵建角页。
 * 返回 { ok, context, page, session:{openid,token,expires}, profileBefore, onboard, reasonKind, reason }；
 * 失败时已关闭孤立 context（若已创建），reasonKind ∈ scene|state|input。
 * 注意：session 仅在内存中返回给调用方读取权威档案，禁止写入日志/result.json。
 */
export async function openIsolatedOnboard(browser, { timeoutMs = 60_000, onboardTimeoutMs = 25_000, provisionAccount = null } = {}) {
  // 桌面默认 UI 方案为 mobile（ui-shared/pcUiScheme.ts:80-93），建角页 PC DOM
  // （[data-rn-component="profile-onboard-view"] / input.rn-pc-profile-onboard-input）只在 ?pcUi=pc 下渲染；
  // 只在 ROW-185 的 provisioning 分支启用，其它复用用例入口不变。
  const entryUrl = provisionAccount == null ? gameEntryUrl() : `${gameEntryUrl()}&pcUi=pc`;
  const opened = await openIsolatedGame(browser, { url: entryUrl, timeoutMs: 45_000 });
  if (!opened.ok) return { ok: false, reasonKind: "scene", reason: `隔离页面未打开：${opened.reason || "unknown"}`, context: null, page: null };
  const { context, page } = opened;
  const fail = async (kind, reason, extra = {}) => {
    await closeIsolated(context);
    return { ok: false, reasonKind: kind, reason, context: null, page: null, ...extra };
  };

  const provision = provisionAccount == null ? null : await provisionActivatedOnboardAccount(page, provisionAccount);
  if (provision && !provision.ok) return fail("state", `专用未建角账号前置失败：${provision.reason}`);
  const acct = provision || await createDisposableDevAccount(page);
  if (!acct || !acct.ok) return fail("state", `一次性 dev 账号不可用：${acct?.reason || "unknown"}`);
  const injected = await injectRealmSession(page, acct);
  if (!injected || !injected.ok) return fail("state", `隔离页会话注入失败：${injected?.reason || "unknown"}`);

  const profileBefore = sanitizeProfile(await readProfileViaApi(page, acct.token));
  if (!profileBefore.ok) return fail("state", `建角前档案读取失败：${profileBefore.reason || profileBefore.code || profileBefore.status || "unknown"}`);
  if (profileBefore.name !== "" || profileBefore.aliasLocked === true) {
    return fail("state", `一次性账号档案不是未建角状态（角色名=${profileBefore.name ? "非空" : "空"}，已锁定=${profileBefore.aliasLocked ? "是" : "否"}）`);
  }

  let navErr = null;
  await page.goto(opened.url || page.url(), { waitUntil: "domcontentloaded", timeout: Math.max(15_000, timeoutMs) }).catch((err) => {
    navErr = String(err?.message ?? err).slice(0, 160);
  });
  if (navErr) return fail("scene", `隔离页重进入口失败：${navErr}`);
  const onboard = await waitOnboard(page, { timeoutMs: onboardTimeoutMs });
  if (!onboard.ok) {
    const flow = await readFlowState(page);
    return fail("scene", `建角页未出现：${onboard.reason || "timeout"}（可见面板=${(flow.panels || []).join("/") || "无"}）`, { flow });
  }
  return {
    ok: true,
    context,
    page,
    session: { openid: acct.openid, token: acct.token, expires: acct.expires },
    profileBefore,
    onboard: onboard.state,
    cleanup: provision?.cleanup ?? null,
  };
}

/** 真实键盘输入代号并回读输入框值（含首尾/连续空格原样保留）。 */
export async function enterCallsignAndRead(page, text, { timeoutMs = 3_000 } = {}) {
  const want = String(text ?? "");
  const typed = await typeCallsign(page, want);
  if (!typed || !typed.ok) return { ok: false, reason: typed?.reason || "type-failed", state: await readOnboardState(page) };
  const res = await pollUntil(() => readOnboardState(page), (s) => Boolean(s && s.callsignPresent && String(s.callsignValue ?? "") === want), {
    timeoutMs, pollMs: 100, label: "b02-callsign-value",
  });
  const state = res.last ?? (await readOnboardState(page));
  const value = state ? String(state.callsignValue ?? "") : null;
  return {
    ok: Boolean(res.ok && value === want),
    reason: res.ok && value === want ? null : `input-readback-mismatch(实际长度=${value == null ? "无" : [...value].length})`,
    want,
    value,
    state,
    ms: res.ms,
  };
}

/**
 * 校验应失败的代号：真实点击「出发」后观察窗口内 loading 是否出现、错误提示是否显示，
 * 并从服务端 profile.view 权威确认未建档（name 为空、alias_locked=false）。
 */
export async function submitExpectReject(page, session, { observeMs = 1_300 } = {}) {
  const obs = await submitEmptyAndObserve(page, { observeMs });
  const profileRaw = session && session.token ? await readProfileViaApi(page, session.token) : null;
  const profileAfter = sanitizeProfile(profileRaw);
  const text = String(obs?.after?.errorText || obs?.errorTextDuring || "").trim();
  const errorShown = Boolean((obs?.after?.errorVisible || obs?.errorVisibleDuring) && text.length > 0);
  return {
    ...obs,
    errorShown,
    errorText: text,
    errorRule: classifyCallsignError(text),
    profileAfter,
    stillOnboard: Boolean(obs?.after?.panelOpen && obs?.after?.viewVisible),
    locIdAfter: obs?.flowAfter?.locId ?? null,
    urlBefore: obs?.flowBefore?.urlPath ?? "",
    urlAfter: obs?.flowAfter?.urlPath ?? "",
    loadingSeen: Boolean(obs?.loadingSeen),
    loadingSamples: Array.isArray(obs?.loadingSamples) ? obs.loadingSamples : [],
  };
}

/**
 * 校验应通过的代号：真实点击「出发」→ 轮询加载页/到达 prison（ACE/限流报错退避重试 ≤4 次）；
 * 并从服务端 profile.view 权威确认生效代号（trim 后的 alias）。
 */
export async function submitExpectPass(page, session, { expectedAlias = "", timeoutMs = 120_000, onLoadingSample = null } = {}) {
  const obs = await submitOnboardAndObserve(page, {
    expectedLoc: "prison",
    timeoutMs,
    requireLoc: true,
    onLoadingSample,
    maxErrorRetries: 4,
  });
  const profileRaw = session && session.token ? await readProfileViaApi(page, session.token) : null;
  const profileAfter = sanitizeProfile(profileRaw);
  const samples = Array.isArray(obs?.loadingSamples) ? obs.loadingSamples : [];
  const loading = samples.find((s) => String(s.location || "") === "prison") ?? obs?.loadingFirst ?? samples[0] ?? null;
  const loadingMatched = Boolean(
    loading
    && String(loading.location || "") === "prison"
    && /ship[^/"')]*\.webp/.test(String(loading.backgroundImage || "")),
  );
  const retryableError = Boolean(obs?.errorText && /内容安全审核暂时不可用|稍后重试|请求超时|连接超时|超时|审核暂时不可用|请求过于频繁|timeout/i.test(String(obs.errorText)));
  return {
    ...obs,
    loadingSamples: samples,
    loading,
    loadingMatched,
    retryableError,
    profileAfter,
    effectiveName: profileAfter.name,
    serverAliasMatched: Boolean(profileAfter.ok && profileAfter.name === String(expectedAlias ?? "")),
  };
}

/** 汇总 4 条角色代号校验 WI 通用的旧 CSV 口径差异（只记 info，不参与硬断言）。 */
export function callsignLegacyDiff() {
  return {
    regionControl: "realm 建角页隐藏服务器大区（servers.ts:689,735,290-291；旧 UI 仅 non-realm 路径 :212-219）",
    defaultCallsign: "新档案默认代号为空（realmClient.ts:1516,1698-1701；旧 Drifter 仅 ui-shared/onlineSession.ts:63）",
    ruleText: "旧 CSV 文案「代号至少 3 个字符」等为旧称；当前源码 nickname.ts:12-18 为「昵称至少需要 3 个字符」等，按规则语义校验，原文只记 info",
    edgeSpace: "nickname.ts:27 首尾空格规则在建角页不可达：servers.ts:253-256 checkCallsign 先 raw.trim() 再校验，服务端 progress.go:34-40 不自动 trim 但收到的是已 trim 值",
  };
}
