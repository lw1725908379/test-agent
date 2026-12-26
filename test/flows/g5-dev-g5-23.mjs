/**
 * g5-dev-g5-23：ROW-333（错误恢复码提示文案 / 同角色另一窗口在线的冲突）专属能力 flow（DEV-G5-23 独占）。
 *
 * 产品源码（D:/codes/redname @ e33eb722bb，只读）：
 *   - 恢复码校验：`ui-shared/onlineSession.ts:1-30,140-147`（TOKEN_RE=/^rt_[0-9a-f]{16,64}$/i；isValidRecoveryToken；
 *     switchOnlineTokenAndReload 失败返回「请输入有效的存档恢复码（以 rt_ 开头）」）；`ui/panels/servers.ts:664-668`
 *     createOnlineOnboardActions.submitRecover：!isValidRecoveryToken(raw) → getHandle()?.setRecoveryError(tr("请输入有效的存档恢复码（以 rt_ 开头）"))，
 *     直接 return（不 onSubmit/不连接/不写入在线会话；rt_000000 仅 6 位 hex 必被拒）。
 *   - 恢复码入口（桌面 web）：`ui/panels/servers.ts:684-760 mountOnlineOnboard`（legacy non-realm online，`!args.realmIdentity`）：
 *     recovery 链接 `.rn-pc-profile-onboard-link`（文本「已有联机角色？使用存档恢复码登录 ›」）点击切换 showOnlineRecover →
 *     `recoveryVisible:!args.realmIdentity && showOnlineRecover`；输入区 `[data-section="recovery"]`（label「存档恢复码（跨浏览器 / 换设备续档）」、
 *     input aria-label「存档恢复码」placeholder「粘贴 rt_ 开头的存档恢复码」、错误 `.rn-pc-profile-onboard-err[role=alert]`、按钮「恢复存档并进入」）
 *     由 `ui-components/web/launch/profile-onboard-view/index.ts:163-195` 渲染；realmIdentity 建角页不显示恢复码入口（recoveryLinkText null）。
 *   - 入口可达性：正式 realm 入口走 realmClient 登录/建角（桌面 realm-sign-in-form 无 rt_ 恢复码）；legacy non-realm online 分支
 *     `main.ts:1148-1149,1206-1228,1240+`（isOnlineEntry && !realmMode；factory.ts:14-23 显式 `?backend=local` 可进入）：
 *     空 online 存储且未 autoConnect → waitForStartMenu（main-menu-view）→ 真实点「出发」→ panels.open("onlineOnboard",{defaultName,onSubmit,onRecover})。
 *   - 同角色冲突：`main.ts:1200-1240,1413-1416`：recovering=true 带恢复码连接，服务端 `inst.resumed=false`（恢复码无效或角色在线）→
 *     toast「恢复失败：恢复码无效或角色在线」且 `recordOnlineConnected(..., persistLocal=false)` 不覆盖本地主凭证；实际冲突处理规则未在 CSV 预设。
 *
 * 约束：仅在隔离 incognito context 操作（openEntryIsolated，不触碰 lane 会话/凭据）；真实点击/输入；不读取/打印真实 token 值；
 *       双窗口/第二账号同角色在线冲突由调用方行级 state skip，不伪造冲突结果。
 */
import { pollUntil } from "./poll.mjs";
import {
  baseQueryOnlineUrl, openEntryIsolated, waitEntryScreen, readEntryScreen, clickHomeRun, closeIsolated,
} from "./g5-dev-g5-01.mjs";

/** legacy non-realm online 入口 URL（显式 backend=local 走 main.ts isOnlineEntry&&!realmMode 分支，暴露恢复码入口）。 */
export function legacyRecoveryEntryUrl() {
  const u = new URL(baseQueryOnlineUrl());
  u.searchParams.set("backend", "local");
  return u.href;
}

/** 读在线会话存储键（只记录键名/布尔，不保存/打印凭据值）。 */
export function readOnlineTokenStorage(page) {
  return page.evaluate(() => {
    const keysOf = (store) => {
      const keys = [];
      try {
        for (let i = 0; i < store.length; i += 1) {
          const k = store.key(i);
          if (k && k.startsWith("robrun.online.")) keys.push(k);
        }
      } catch { /* ignore */ }
      return keys.sort();
    };
    const localKeys = keysOf(window.localStorage);
    const sessionKeys = keysOf(window.sessionStorage);
    const has = (store, k) => { try { return Boolean(store.getItem(k)); } catch { return false; } };
    return {
      localKeys,
      sessionKeys,
      hasLocalToken: has(window.localStorage, "robrun.online.token"),
      hasSessionToken: has(window.sessionStorage, "robrun.online.session"),
      hasSessionRecover: has(window.sessionStorage, "robrun.online.recover"),
    };
  }).catch(() => ({ localKeys: [], sessionKeys: [], hasLocalToken: false, hasSessionToken: false, hasSessionRecover: false }));
}

/** 读 legacy onlineOnboard 恢复码入口状态（DOM：链接/恢复区/输入框/错误文案/按钮/在线存储键）。 */
export async function readLegacyRecoveryState(page) {
  const dom = await page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      if (el.hidden === true) return false;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return false;
      const r = el.getBoundingClientRect();
      return r.width > 2 && r.height > 2;
    };
    const tx = (el) => String(el?.innerText || el?.textContent || "").replace(/\s+/g, " ").trim();
    const panel = [...document.querySelectorAll('#ui .panel[data-panel="onlineOnboard"]')].find(vis) ?? null;
    const view = [...document.querySelectorAll('[data-rn-component="profile-onboard-view"]')].find(vis) ?? null;
    const scope = view ?? panel ?? null;
    const linkEl = scope ? scope.querySelector(".rn-pc-profile-onboard-link") : null;
    const boxEl = scope ? scope.querySelector('[data-section="recovery"]') : null;
    const inputEl = boxEl ? boxEl.querySelector("input") : null;
    const errEl = boxEl ? boxEl.querySelector(".rn-pc-profile-onboard-err") : null;
    const btnEls = boxEl ? [...boxEl.querySelectorAll(".rn-pc-profile-onboard-recovery-actions button")] : [];
    const allErrEls = scope ? [...scope.querySelectorAll(".rn-pc-profile-onboard-err")].map((e) => tx(e)).filter(Boolean) : [];
    const labelEl = boxEl ? boxEl.querySelector(".rn-pc-profile-onboard-field-label") : null;
    const deepLink = scope ? scope.querySelector('[data-role="secondary-link"]') : null;
    const link = linkEl || deepLink;
    return {
      hasPanel: Boolean(panel),
      hasView: Boolean(view),
      panelVisible: Boolean(panel && vis(panel)),
      viewVisible: Boolean(view && vis(view)),
      link: link ? { present: true, visible: vis(link), hidden: link.hidden === true, disabled: link.disabled === true, text: tx(link) } : { present: false, visible: false, hidden: null, disabled: null, text: "" },
      recoveryBox: boxEl ? { present: true, visible: vis(boxEl), hidden: boxEl.hidden === true } : { present: false, visible: false, hidden: null },
      recoveryLabel: tx(labelEl),
      input: inputEl ? {
        present: true, visible: vis(inputEl), value: String(inputEl.value ?? ""),
        ariaLabel: inputEl.getAttribute("aria-label") ?? "", placeholder: inputEl.placeholder ?? "",
        disabled: inputEl.disabled === true,
      } : null,
      errorText: errEl ? tx(errEl) : "",
      allErrors: allErrEls,
      buttons: btnEls.map((b) => ({ text: tx(b), disabled: b.disabled === true, visible: vis(b), busy: b.getAttribute("aria-busy") === "true" || b.classList.contains("is-busy") })),
      bodyText: tx(scope).slice(0, 500),
    };
  }).catch(() => ({
    hasPanel: false, hasView: false, panelVisible: false, viewVisible: false,
    link: { present: false, visible: false, hidden: null, disabled: null, text: "" },
    recoveryBox: { present: false, visible: false, hidden: null },
    recoveryLabel: "", input: null, errorText: "", allErrors: [], buttons: [], bodyText: "",
  }));
  const stor = await readOnlineTokenStorage(page);
  return { ...dom, onboardVisible: dom.panelVisible || dom.viewVisible, storage: stor };
}

/**
 * 打开主菜单→真实点「出发」→等 onlineOnboard（profile-onboard-view）→真实点击恢复码链接→等恢复区可见。
 * 返回 { ok, stage, reason, entry, afterRun, linkText, state }。
 */
export async function openLegacyRecoveryEntry(page, { timeoutMs = 20_000 } = {}) {
  const out = { ok: false, stage: "entry", reason: null, entry: null, clickRun: null, linkText: "", state: null };
  const entry = await readEntryScreen(page).catch(() => null);
  out.entry = entry ? { screenKind: entry.screenKind, href: entry.href ?? "", errorText: entry.fatalText ?? "" } : null;
  if (!entry || ["portal", "fatal", "error"].includes(entry.screenKind)) {
    out.reason = `entry-screen-${entry?.screenKind ?? "unknown"}${entry?.fatalText ? `:${entry.fatalText}` : ""}`;
    return out;
  }
  if (entry.screenKind === "main-menu") {
    const click = await clickHomeRun(page, { timeoutMs: 5_000 });
    out.clickRun = { ok: click.ok === true, via: click.via ?? null, reason: click.reason ?? null };
    if (!click.ok) {
      // 兼容 mainMenu 面板内 data-role=run 按钮
      let err = null;
      try { await page.locator('#ui .panel[data-panel="mainMenu"] [data-role="run"]').first().click({ timeout: 4_000 }); } catch (e) { err = String(e?.message ?? e).slice(0, 120); }
      out.clickRun.fallback = { ok: !err, reason: err };
      if (err) { out.stage = "click"; out.reason = `run-click-failed:${click.reason ?? err}`; return out; }
    }
    const waitOnboard = await pollUntil(() => readLegacyRecoveryState(page), (s) => s.onboardVisible === true, { timeoutMs, pollMs: 200, label: "g5-23-legacy-onboard", log: false });
    out.afterRun = { ok: waitOnboard.ok === true, ms: waitOnboard.ms ?? null };
    if (!waitOnboard.ok) {
      const s = waitOnboard.value ?? (await readLegacyRecoveryState(page));
      out.state = s;
      const e2 = await readEntryScreen(page).catch(() => null);
      out.stage = e2?.screenKind === "sign-in" ? "realm-sign-in" : "onboard";
      out.reason = `after-run-screen=${e2?.screenKind ?? "unknown"}(onboardVisible=${s.onboardVisible})`;
      return out;
    }
  }
  let st = await readLegacyRecoveryState(page);
  if (!st.onboardVisible) {
    out.state = st;
    out.stage = "onboard";
    out.reason = "profile-onboard-view-not-visible";
    return out;
  }
  out.linkText = st.link.text;
  if (!st.link.visible) {
    out.state = st;
    out.stage = "link";
    out.reason = `recovery-link-not-visible(text=${st.link.text || "无"} present=${st.link.present})`;
    return out;
  }
  let clickErr = null;
  try {
    await page.locator('[data-rn-component="profile-onboard-view"] .rn-pc-profile-onboard-link, [data-rn-component="profile-onboard-view"] [data-role="secondary-link"]').first().click({ timeout: 3_000 });
  } catch (e) { clickErr = String(e?.message ?? e).slice(0, 140); }
  if (clickErr) {
    out.state = st;
    out.stage = "link-click";
    out.reason = `recovery-link-click-failed:${clickErr}`;
    return out;
  }
  const waitBox = await pollUntil(() => readLegacyRecoveryState(page), (s) => s.recoveryBox.visible === true && Boolean(s.input && s.input.visible), { timeoutMs: 5_000, pollMs: 150, label: "g5-23-recovery-box", log: false });
  st = waitBox.value ?? (await readLegacyRecoveryState(page));
  out.state = st;
  out.linkTextAfter = st.link.text;
  if (!waitBox.ok) {
    out.stage = "recovery-box";
    out.reason = `recovery-box-not-visible(hidden=${st.recoveryBox.hidden} text=${st.recoveryLabel || "无"})`;
    return out;
  }
  out.ok = true;
  out.stage = "done";
  return out;
}

/**
 * 在恢复码输入框真实输入 code 并点击「恢复存档并进入」→ 轮询错误文案出现（或超时）。
 * 返回 { ok, filled, clicked, inputKept, errorText, errorVisible, state, storage, reason }。
 */
export async function submitRecoveryCode(page, code, { timeoutMs = 4_000 } = {}) {
  const target = String(code ?? "");
  const before = await readLegacyRecoveryState(page);
  if (!before.recoveryBox.visible || !before.input?.visible) {
    return { ok: false, stage: "precondition", reason: "recovery-box-or-input-not-visible", state: before, inputKept: false, errorText: "", errorVisible: false };
  }
  let fillErr = null;
  try {
    const inputLoc = page.locator('[data-rn-component="profile-onboard-view"] [data-section="recovery"] input').first();
    await inputLoc.click({ timeout: 2_500 });
    await inputLoc.fill(target);
  } catch (e) { fillErr = String(e?.message ?? e).slice(0, 140); }
  await page.waitForTimeout(150).catch(() => undefined);
  const afterFill = await readLegacyRecoveryState(page);
  if (fillErr || afterFill.input?.value !== target) {
    return { ok: false, stage: "input", reason: fillErr ? `fill-failed:${fillErr}` : `input-value-mismatch(value=${afterFill.input?.value ?? "无"})`, state: afterFill, inputKept: false, errorText: "", errorVisible: false };
  }
  let clickErr = null;
  try {
    const btn = page.locator('[data-rn-component="profile-onboard-view"] [data-section="recovery"] .rn-pc-profile-onboard-recovery-actions button').first();
    if (await btn.isDisabled().catch(() => true)) clickErr = "button-disabled";
    else await btn.click({ timeout: 3_000 });
  } catch (e) { clickErr = String(e?.message ?? e).slice(0, 140); }
  if (clickErr) {
    return { ok: false, stage: "submit", reason: `submit-click-failed:${clickErr}`, state: afterFill, inputKept: afterFill.input?.value === target, errorText: afterFill.errorText, errorVisible: Boolean(afterFill.errorText) };
  }
  const waitErr = await pollUntil(() => readLegacyRecoveryState(page), (s) => Boolean(s.errorText) || (s.allErrors ?? []).some((t) => /有效的存档恢复码|恢复码/.test(t)), { timeoutMs, pollMs: 150, label: "g5-23-recovery-error", log: false });
  const st = waitErr.value ?? (await readLegacyRecoveryState(page));
  const errorText = st.errorText || (st.allErrors ?? []).find((t) => /有效的存档恢复码|恢复码/.test(t)) || "";
  return {
    ok: true, stage: "submitted", filled: true, clicked: true,
    inputKept: st.input?.value === target,
    inputValue: st.input?.value ?? null,
    errorText, errorVisible: Boolean(errorText),
    stillOnboard: st.onboardVisible === true,
    recoveryBoxVisible: st.recoveryBox.visible === true,
    buttons: st.buttons ?? [], linkTextAfter: st.link.text,
    state: st, storage: st.storage, ms: waitErr.ms ?? null,
  };
}

/** 源码事实常量（供 spec/result 记录）。 */
export function recoverySourceFacts() {
  return Object.freeze({
    tokenRegex: "/^rt_[0-9a-f]{16,64}$/i（ui-shared/onlineSession.ts:22,29）",
    invalidText: "请输入有效的存档恢复码（以 rt_ 开头）（servers.ts:667 / onlineSession.ts:142 / ui-mobile/panels/servers.ts:372）",
    submitRecover: "ui/panels/servers.ts:664-668：!isValidRecoveryToken(raw) → setRecoveryError 并 return（不 onSubmit/不连接/不覆盖会话）；rt_000000 长度 6<16 必被拒",
    entryUi: "ui/panels/servers.ts:684-760 + profile-onboard-view/index.ts:163-195：legacy non-realm onlineOnboard 的「已有联机角色？使用存档恢复码登录 ›」链接 → [data-section=recovery]（input aria-label=存档恢复码、错误 .rn-pc-profile-onboard-err、按钮 恢复存档并进入）；realmIdentity 建角页无恢复码入口（recoveryLinkText null）",
    entryReachability: "main.ts:1148-1149,1206-1228（isOnlineEntry && !realmMode）；?online&backend=local（factory.ts:14-23 显式 backend）且空 online 存储 → 启动主菜单出发 → onlineOnboard（legacy）",
    sameRoleConflict: "main.ts:1200-1240,1413-1416：recovering=true 连接后 inst.resumed=false（恢复码无效或角色在线）→ toast「恢复失败：恢复码无效或角色在线」；persistLocal=false 不覆盖本地主凭证；CSV 不预设冲突处理规则",
  });
}

export { closeIsolated, waitEntryScreen };

export default {
  legacyRecoveryEntryUrl, readOnlineTokenStorage, readLegacyRecoveryState,
  openLegacyRecoveryEntry, submitRecoveryCode, recoverySourceFacts, closeIsolated,
};
