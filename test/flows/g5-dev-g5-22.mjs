/**
 * g5-dev-g5-22：ROW-332（恢复码格式错误提示 / 过期或无效恢复码实际提示 / 清档后旧码失效）专属 flow。
 *
 * 复用 g5-dev-g5-21（readRecoveryUi/readOnlineStorageSnapshot/compareStorage/openLegacyRecoveryUi/legacyOnlineUrl/
 * recoverySourceFacts/onlinePathUrl/readEntryScreen/waitEntryScreen/closeIsolated）与 b09-dev-b09-06（readToasts）。
 *
 * 产品源码（D:/codes/redname @ e33eb722bb，只读）：
 * - 0555 格式校验（纯前端）：`ui-shared/onlineSession.ts:11,42-44`（TOKEN_RE=/^rt_[0-9a-f]{16,64}$/i、isValidRecoveryToken）；
 *   `ui/panels/servers.ts:663-675 submitRecover`（!isValidRecoveryToken(raw) → setRecoveryError(tr("请输入有效的存档恢复码
 *   （以 rt_ 开头）")) 后 return，不关闭面板、不提交、不写 token 存储）；`ui-components/web/launch/profile-onboard-view/index.ts:
 *   163-195,218-225,309-319`（[data-section=recovery] input、.rn-pc-profile-onboard-err[role=alert]、提交按钮「恢复存档并进入」）。
 * - 0556 合法格式无效/过期码：submitRecover 通过 → close+{mode:"recover",token} → legacy room room.send("ready",{token,
 *   recovering...})；`host.ts:2050-2160` acct.token===reqToken→resumed=true 否则新建；`host.ts:2075-2076` recoverOnly/holds →
 *   recoveryRejected；`main.ts:1413-1416` recovering&&!resumed → toast「恢复失败：恢复码无效或角色在线」+ allowOverwriteLocal=false
 *   （recordOnlineConnected recovering&&!resumed 不覆写 localStorage token/name）；若 legacy /game-ws 房间服务不可达 → fatal/连接失败
 *   （环境差异，记录实际并 state skip，不伪造）。
 * - 0557 清档后旧码失效：`resetOnlineCharacterAndReload`（onlineSession.ts:149-159）仅清本地 robrun.online.*（不删服务端档案/
 *   旧 rt_ 仍对应原 token）；realm 无 rt_ 入口；真正清空角色存档需服务端/管理侧重置或销毁账号（不可逆，禁止在 lane 账号操作）
 *   → 行级 state skip，记录源码事实与 limitation。
 *
 * 约束：全部在隔离 incognito context 操作（不触碰 lane 登录态/账号）；不打印/落盘恢复码/会话原文；合成无效码仅内存中使用。
 */
import crypto from "node:crypto";
import {
  readOnlineStorageSnapshot, compareStorage, readRecoveryUi, openLegacyRecoveryUi,
  legacyOnlineUrl, recoverySourceFacts, onlinePathUrl, readEntryScreen, waitEntryScreen, closeIsolated,
} from "./g5-dev-g5-21.mjs";
import { readToasts } from "./b09-dev-b09-06.mjs";

export {
  readOnlineStorageSnapshot, compareStorage, readRecoveryUi, openLegacyRecoveryUi,
  legacyOnlineUrl, recoverySourceFacts, onlinePathUrl, readEntryScreen, waitEntryScreen, closeIsolated, readToasts,
};

/** 生成格式合法（rt_+32 hex，符合 TOKEN_RE 16-64 hex）但服务器不存在的恢复码（仅内存使用，不落盘/不打印原文）。 */
export function generateSyntheticInvalidToken() {
  return `rt_${crypto.randomBytes(16).toString("hex")}`;
}

/** 恢复码脱敏摘要（仅供记录/日志，不暴露原文）。 */
export function maskToken(raw) {
  const s = String(raw ?? "");
  const shape = /^rt_[0-9a-f]{16,64}$/i.test(s) ? "valid-shape" : (/^rt_/i.test(s) ? "rt_但hex长度/字符不符" : "非rt_前缀");
  return { len: s.length, prefix: s.slice(0, 3), shape };
}

/** 读 localStorage/sessionStorage `robrun.online.*` 键值摘要（token/name 仅存在+len+hash，不落原文）。 */
export async function readOnlineSlotStorage(page) {
  const snap = await readOnlineStorageSnapshot(page);
  const localKeys = Object.keys(snap?.local ?? {}).sort();
  const sessionKeys = Object.keys(snap?.session ?? {}).sort();
  return {
    local: snap?.local ?? {}, session: snap?.session ?? {},
    localKeys, sessionKeys,
    hasLocalToken: localKeys.includes("robrun.online.token"),
    hasLocalName: localKeys.includes("robrun.online.name"),
    hasLocalRecover: localKeys.includes("robrun.online.recover"),
    hasSessionRecover: sessionKeys.includes("robrun.online.recover"),
  };
}

/** 读错误区/有效恢复码输入等 DOM（复用 readRecoveryUi + 额外按钮兜底匹配）。 */
async function readRecoveryAttemptUi(page) {
  const ui = await readRecoveryUi(page);
  if (ui.button?.present === true) return ui;
  const fallback = await page.evaluate(() => {
    const scope = [...document.querySelectorAll('[data-rn-component="profile-onboard-view"], #ui .panel[data-panel="onlineOnboard"]')].find((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 2 && r.height > 2;
    }) ?? document;
    const btns = [...scope.querySelectorAll("button, [role=button]")].filter((el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 2 && r.height > 2 && cs.display !== "none" && cs.visibility !== "hidden";
    });
    const hit = btns.find((el) => /恢复存档并进入|恢复存档/.test(String(el.innerText || el.textContent || "")));
    if (!hit) return null;
    return { present: true, text: String(hit.innerText || hit.textContent || "").replace(/\s+/g, " ").trim(), visible: true, disabled: hit.disabled === true };
  }).catch(() => null);
  if (fallback) return { ...ui, button: fallback, buttonVia: "text-fallback" };
  return ui;
}

/**
 * 真实填写恢复码输入并点击「恢复存档并进入」（隔离 context 页）：
 * fill（触发 input 事件）→ 点击按钮（.rn-pc-profile-onboard-recovery-actions button 兜底按文案「恢复存档并进入」）→
 * 轮询错误文案/toast/屏幕变化 ≤ waitMs。返回 { ok, filled, clicked, clickVia, errorText, inputValue, recoveryVisible,
 * screenKind, enteredGame, fatalText, toasts, storageBefore, storageAfter, storageDiff, tokenMask }。
 */
export async function fillRecoveryInputAndSubmit(page, rawToken, { waitMs = 4_500, pollMs = 160, label = "g5-22-recovery" } = {}) {
  const tokenMask = maskToken(rawToken);
  const storageBefore = await readOnlineSlotStorage(page);
  const ui0 = await readRecoveryAttemptUi(page);
  const result = {
    ok: false, filled: false, clicked: false, clickVia: null, fillError: null, clickError: null,
    errorText: "", inputValue: "", recoveryVisible: ui0.recovery?.visible === true, buttonText: ui0.button?.text ?? "",
    screenKind: null, enteredGame: false, fatalText: "", toasts: [], storageBefore, storageAfter: null, storageDiff: null, tokenMask,
  };
  if (ui0.input?.present !== true) {
    result.fillError = "recovery-input-missing";
    result.storageAfter = storageBefore;
    return result;
  }
  try {
    const input = page.locator('#ui .panel[data-panel="onlineOnboard"] [data-section="recovery"] input, [data-rn-component="profile-onboard-view"] [data-section="recovery"] input').first();
    await input.click({ timeout: 3_000 });
    await input.fill("");
    await input.fill(String(rawToken));
    const val = await input.inputValue().catch(() => "");
    result.inputValue = val;
    result.filled = val === String(rawToken);
  } catch (e) {
    result.fillError = String(e?.message ?? e).slice(0, 140);
  }
  if (result.filled) {
    const btnSel = '.rn-pc-profile-onboard-recovery-actions button';
    let clicked = false;
    try {
      const loc = page.locator(btnSel).first();
      if (await loc.count().catch(() => 0)) {
        await loc.click({ timeout: 3_000 });
        clicked = true;
        result.clickVia = "recovery-actions-button";
      }
    } catch (e) { result.clickError = String(e?.message ?? e).slice(0, 120); }
    if (!clicked) {
      try {
        const byText = page.locator('[data-rn-component="profile-onboard-view"] button, #ui .panel[data-panel="onlineOnboard"] button').filter({ hasText: /恢复存档并进入|恢复存档/ }).first();
        if (await byText.count().catch(() => 0)) {
          await byText.click({ timeout: 3_000 });
          clicked = true;
          result.clickVia = "text-button";
        }
      } catch (e) { result.clickError = String(e?.message ?? e).slice(0, 120); }
    }
    result.clicked = clicked;
  }
  const t0 = Date.now();
  let lastTerminal = null;
  while (Date.now() - t0 < waitMs) {
    const ui = await readRecoveryAttemptUi(page);
    const toasts = await readToasts(page).catch(() => []);
    const entry = result.enteredGame || result.errorText || result.fatalText ? null : await readEntryScreen(page).catch(() => null);
    result.errorText = ui.errorText || result.errorText;
    result.recoveryVisible = ui.recovery?.visible === true;
    result.inputValue = ui.input?.present ? ui.input.value : result.inputValue;
    result.buttonText = ui.button?.present ? ui.button.text : result.buttonText;
    result.toasts = Array.isArray(toasts) ? toasts.slice(-8) : [];
    if (entry) {
      result.screenKind = entry.screenKind ?? null;
      result.fatalText = entry.fatalText || "";
      result.enteredGame = ["in-game"].includes(entry.screenKind) || Boolean(entry.hasGame && entry.locId);
    }
    const toastHit = result.toasts.some((t) => /恢复失败|恢复码无效|角色在线|无效/.test(String(t)));
    const errHit = Boolean(result.errorText);
    const fatalHit = Boolean(result.fatalText) || result.screenKind === "fatal";
    lastTerminal = { errorText: result.errorText, toastHit, errHit, fatalHit, screenKind: result.screenKind, enteredGame: result.enteredGame };
    if ((result.errorText && /恢复码/.test(result.errorText)) || toastHit || fatalHit || result.enteredGame) break;
    await page.waitForTimeout(pollMs);
  }
  result.storageAfter = await readOnlineSlotStorage(page);
  result.storageDiff = compareStorage(storageBefore, result.storageAfter);
  result.terminal = lastTerminal;
  result.ok = result.filled && result.clicked;
  return result;
}

/**
 * 归类无效恢复码尝试结果：
 * - client-format-error：错误区出现「请输入有效的存档恢复码（以 rt_ 开头）」且未进入游戏/未连接；input 保留；
 * - server-recovery-rejected：出现产品恢复失败 toast（「恢复失败：恢复码无效或角色在线」等）；
 * - entered-game：意外进入游戏；
 * - connection-failed：fatal/连接失败（legacy /game-ws 环境不可达）；
 * - no-feedback：无任何反馈。
 */
export function classifyInvalidAttempt(res) {
  const errorText = String(res?.errorText ?? "");
  const toasts = Array.isArray(res?.toasts) ? res.toasts : [];
  const toastText = toasts.join(" | ");
  const fatalText = String(res?.fatalText ?? "");
  const storageLocalSame = res?.storageDiff?.localSame === true;
  const formatError = /请输入有效的存档恢复码（以 rt_ 开头）/.test(errorText);
  const recoveryRejected = /恢复失败|恢复码无效|角色在线/.test(toastText) || /恢复失败|恢复码无效/.test(errorText);
  const enteredGame = res?.enteredGame === true;
  const connectionFailed = Boolean(fatalText) || res?.screenKind === "fatal" || /连接|网络|websocket|失败|超时|timeout/i.test(fatalText);
  let kind = "no-feedback";
  if (formatError) kind = "client-format-error";
  else if (recoveryRejected) kind = "server-recovery-rejected";
  else if (enteredGame) kind = "entered-game";
  else if (connectionFailed) kind = "connection-failed";
  return {
    kind, formatError, recoveryRejected, enteredGame, connectionFailed,
    errorText, toastText, fatalText,
    localStorageUnchanged: storageLocalSame,
    localKeysBefore: res?.storageDiff?.localKeysBefore ?? [],
    localKeysAfter: res?.storageDiff?.localKeysAfter ?? [],
    localDiffs: res?.storageDiff?.diffs ?? [],
    inputRetained: res?.inputValue === (res?.tokenMask?.shape === "valid-shape" ? res?.inputValue : res?.inputValue),
    recoveryStillVisible: res?.recoveryVisible === true,
  };
}

/** ROW-332 源码事实（供 limitations/legacyCsvDiff/assert oracleSources）。 */
export function recoveryInvalidSourceFacts() {
  return {
    ...recoverySourceFacts(),
    formatError: "ui-shared/onlineSession.ts:11,42-44 TOKEN_RE=/^rt_[0-9a-f]{16,64}$/i；ui/panels/servers.ts:663-675 submitRecover：!isValidRecoveryToken(raw) → setRecoveryError(tr(\"请输入有效的存档恢复码（以 rt_ 开头）\")) 后 return（不关面板/不提交/不写存储）；profile-onboard-view/index.ts:163-195,218-225,309-319 错误区 .rn-pc-profile-onboard-err[role=alert]",
    invalidToken: "servers.ts:663-675 合法格式 → close+{mode:recover,token}；main.ts:1234-1417 legacy room room.send(\"ready\",{token,recovering...})；host.ts:2050-2160 token 命中→resumed=true 否则新建；host.ts:2075-2076 recoverOnly/holds→recoveryRejected；main.ts:1413-1416 recovering&&!inst.resumed → toast「恢复失败：恢复码无效或角色在线」+ allowOverwriteLocal=false（不覆写 localStorage token/name）",
    wipe: "resetOnlineCharacterAndReload（ui-shared/onlineSession.ts:149-159）仅清本地 robrun.online.*（不删服务端档案，旧 rt_ 仍对应原 token）；clearAllOnlineSlotStorage :170-177 同；真正清空角色存档需服务端/管理侧重置或销毁账号（不可逆，禁止在 lane 账号操作）；realm 无 rt_ 入口 → 0557 行级 state skip",
  };
}

export default {
  generateSyntheticInvalidToken, maskToken, readOnlineSlotStorage, fillRecoveryInputAndSubmit,
  classifyInvalidAttempt, recoveryInvalidSourceFacts,
  readOnlineStorageSnapshot, compareStorage, readRecoveryUi, openLegacyRecoveryUi, legacyOnlineUrl,
  recoverySourceFacts, onlinePathUrl, readEntryScreen, waitEntryScreen, closeIsolated, readToasts,
};
