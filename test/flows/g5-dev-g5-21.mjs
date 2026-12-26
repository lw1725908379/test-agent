/**
 * g5-dev-g5-21：ROW-331（恢复码新浏览器恢复 / 恢复后进度核对 / 关旧窗口后恢复）专属并供 G5-22 复用的恢复码入口 flow。
 *
 * 复用 g5-dev-g5-01（readEntryScreen/waitEntryScreen/clickHomeRun/onlinePathUrl/closeIsolated）、b02-dev-b02-01
 * （openIsolatedGame/gameOrigin）、poll.mjs。
 *
 * 产品源码（D:/codes/redname @ e33eb722bb，只读）：
 * - 恢复码格式/存储：`net/host.ts:1863-1866 mintToken`（rt_+16 随机字节 hex）；`ui-shared/onlineSession.ts:11,42-44`
 *   （TOKEN_RE=/^rt_[0-9a-f]{16,64}$/i、isValidRecoveryToken）；`:140-147 switchOnlineTokenAndReload`（格式不符返回
 *   「请输入有效的存档恢复码（以 rt_ 开头）」；合法写 sessionStorage `robrun.online.recover` 后 reload）；`:56-91
 *   readInitialOnlineAuth`（pending recover 合法→autoConnect/recovering）；`:98-114 recordOnlineConnected`（recovering&&!resumed
 *   不写 localStorage）；`:149-159 resetOnlineCharacterAndReload`（仅清本地 robrun.online.*）。
 * - 恢复码输入 UI 仅 legacy non-realm online：`main.ts:300-305,1068-1082,1148-1149,1197-1230`（`?online` 且后端非 remote
 *   （如 `?online&backend=local`）→ initOnlineSession → waitForStartMenu 主菜单 → 点出发 → !autoConnect →
 *   panels.open("onlineOnboard",{onSubmit,onRecover})）；`ui/panels/servers.ts:663-675 submitRecover`（格式不符
 *   setRecoveryError；合法 close+{mode:"recover"}）、`:689-742 mountOnlineOnboard`（recoveryLinkText「已有联机角色？使用存档
 *   恢复码登录 ›」/「收起存档恢复码 ›」；label「存档恢复码（跨浏览器 / 换设备续档）」；placeholder「粘贴 rt_ 开头的存档恢复码」；
 *   submit「恢复存档并进入」）；`ui-components/web/launch/profile-onboard-view/index.ts:163-195,218-225,309-319`
 *   （`.rn-pc-profile-onboard-field[data-section="recovery"]`、input、`.rn-pc-profile-onboard-err[role=alert]`、
 *   `.rn-pc-profile-onboard-link`）。
 * - 恢复执行/失败：`main.ts:1234-1417`（legacy room `new Client(origin/game-ws)`；`room.send("ready",{token})`；
 *   `host.ts:2050-2160` acct.token===reqToken→resumed=true，否则新建；`host.ts:2075-2076 recoverOnly/holds→recoveryRejected`；
 *   `main.ts:1413-1416` recovering&&!resumed → toast「恢复失败：恢复码无效或角色在线」+ localStorage 不覆盖）。
 * - 云 realm 构建（G5-01 实测+源码）：`/online/` → `/game/` → startRealmClient；未登录显示 realm-sign-in-form（账号/密码/凭据），
 *   realmIdentity 建角页 `recoveryVisible:!realmIdentity&&…`=false、recoveryLinkText=null → realm 路径无 rt_ 恢复码入口；
 *   身份由账密会话（redname.realm.session）自动续档。
 *
 * 约束：全部隔离 incognito context，不触碰 lane 页/账号/不打印 token；双浏览器/真实恢复码缺失时行级 state skip，不伪造恢复码。
 */
import { pollUntil } from "./poll.mjs";
import { openIsolatedGame, gameOrigin } from "./b02-dev-b02-01.mjs";
import { readEntryScreen, waitEntryScreen, clickHomeRun, onlinePathUrl, closeIsolated } from "./g5-dev-g5-01.mjs";

export { readEntryScreen, waitEntryScreen, clickHomeRun, onlinePathUrl, closeIsolated };

/** legacy 非 realm online 入口（显式 backend=local + online query → isOnlineEntry&&!realmMode → rt_ 恢复码 onboard）。
 * 必须带 desktop=1&pcUi=pc：player.ts:13,19-21 非 solo online 无 desktop 时把游戏包进 iframe（顶层读不到 #ui/__game），
 * pcUiScheme.ts:6,81-83 桌面默认 mobile 方案，只有 pcUi=pc 才渲染 PC 主菜单/建角 DOM（b02-dev-b02-01.mjs:45-53 已核实）。 */
export function legacyOnlineUrl() {
  return `${gameOrigin()}/game/?online&backend=local&desktop=1&pcUi=pc`;
}

/** 读 recovery 区域 DOM：面板/视图/link/恢复区/输入/按钮/错误 + signIn 存在性。 */
export async function readRecoveryUi(page) {
  return page.evaluate(() => {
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
    const link = scope ? scope.querySelector(".rn-pc-profile-onboard-link") : null;
    const sec = scope ? scope.querySelector('[data-section="recovery"]') : null;
    const input = sec ? sec.querySelector("input") : null;
    const btn = sec ? sec.querySelector(".rn-pc-profile-onboard-recovery-actions button") : null;
    const err = sec ? [...sec.querySelectorAll(".rn-pc-profile-onboard-err")].find(vis) ?? null : null;
    const signIn = [...document.querySelectorAll('[data-rn-component="realm-sign-in-form"]')].find(vis) ?? null;
    const callsign = scope ? [...scope.querySelectorAll("input.rn-pc-profile-onboard-input")].find((el) => /角色/.test(String(el.getAttribute("aria-label") || ""))) ?? null : null;
    const fatalEl = [...document.querySelectorAll(".fatal, .rn-pc-fatal, .rn-pc-loading-status[role=alert]")].find(vis) ?? null;
    const panelIds = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset?.panel ?? "");
    return {
      panelOpen: Boolean(panel), panelIds,
      onboard: { viewVisible: Boolean(view), callsignVisible: Boolean(callsign) },
      link: link ? { present: true, visible: vis(link), text: tx(link), hidden: link.hidden === true } : { present: false, visible: false, text: "", hidden: null },
      recovery: sec
        ? { present: true, visible: vis(sec), hidden: sec.hidden === true }
        : { present: false, visible: false, hidden: null },
      input: input
        ? { present: true, visible: vis(input), value: String(input.value ?? ""), placeholder: input.placeholder ?? "", ariaLabel: input.getAttribute("aria-label") ?? "", disabled: input.disabled === true, invalid: input.getAttribute("aria-invalid") === "true" }
        : { present: false, visible: false, value: "", placeholder: "", ariaLabel: "", disabled: null, invalid: false },
      button: btn ? { present: true, visible: vis(btn), text: tx(btn), disabled: btn.disabled === true } : { present: false, visible: false, text: "", disabled: null },
      errorText: err ? tx(err) : "",
      signInVisible: Boolean(signIn),
      fatalVisible: Boolean(fatalEl),
      fatalText: fatalEl ? tx(fatalEl).slice(0, 160) : "",
    };
  }).catch(() => ({ panelOpen: false, panelIds: [], onboard: { viewVisible: false, callsignVisible: false }, link: { present: false, visible: false, text: "", hidden: null }, recovery: { present: false, visible: false, hidden: null }, input: { present: false, visible: false, value: "", placeholder: "", ariaLabel: "", disabled: null, invalid: false }, button: { present: false, visible: false, text: "", disabled: null }, errorText: "", signInVisible: false, fatalVisible: false, fatalText: "" }));
}

/** 读 localStorage/sessionStorage 中 `robrun.online.*` 键摘要（不落原文：key + djb2 哈希 + 长度）。 */
export async function readOnlineStorageSnapshot(page) {
  return page.evaluate(() => {
    const hash = (s) => {
      let h = 5381;
      const str = String(s ?? "");
      for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
      return `h${h.toString(16)}`;
    };
    const readStore = (store) => {
      const out = {};
      try {
        for (let i = 0; i < store.length; i++) {
          const k = store.key(i);
          if (!k || !k.startsWith("robrun.online.")) continue;
          const v = store.getItem(k) ?? "";
          out[k] = { len: v.length, hash: hash(v) };
        }
      } catch { /* ignore */ }
      return out;
    };
    return { local: readStore(window.localStorage), session: readStore(window.sessionStorage) };
  }).catch(() => ({ local: {}, session: {} }));
}

/** 比较两份存储快照：keys 集合与每键 {len,hash} 是否一致。 */
export function compareStorage(a, b) {
  const flat = (s) => ({ ...(s?.local ?? {}), ...Object.fromEntries(Object.entries(s?.session ?? {}).map(([k, v]) => [`s:${k}`, v])) });
  const fa = flat(a), fb = flat(b);
  const keys = [...new Set([...Object.keys(fa), ...Object.keys(fb)])].sort();
  const diffs = keys.filter((k) => JSON.stringify(fa[k] ?? null) !== JSON.stringify(fb[k] ?? null));
  const localKeys = (s) => Object.keys(s?.local ?? {}).sort();
  const sessionKeys = (s) => Object.keys(s?.session ?? {}).sort();
  return {
    same: diffs.length === 0, diffs, keys,
    localSame: JSON.stringify(localKeys(a)) === JSON.stringify(localKeys(b)) && localKeys(a).every((k) => JSON.stringify(a.local[k]) === JSON.stringify(b.local[k])),
    sessionSame: JSON.stringify(sessionKeys(a)) === JSON.stringify(sessionKeys(b)) && sessionKeys(a).every((k) => JSON.stringify(a.session[k]) === JSON.stringify(b.session[k])),
    localKeysBefore: localKeys(a), localKeysAfter: localKeys(b),
    sessionKeysBefore: sessionKeys(a), sessionKeysAfter: sessionKeys(b),
  };
}

/**
 * 隔离 context 打开 legacy 恢复码入口：open → (主菜单则真实点「出发」) → onboard → 点击恢复码链接展开 recovery 区。
 * 返回 { ok, stage, reason, url, context, page, state, ui, steps: phases, storage }（失败保留 context/page 供截图与清理）。
 */
export async function openLegacyRecoveryUi(browser, { timeoutMs = 45_000, hooks = {} } = {}) {
  const url = legacyOnlineUrl();
  const iso = await openIsolatedGame(browser, { url, timeoutMs });
  if (!iso.ok || !iso.page) return { ok: false, stage: "open", reason: iso.reason ?? "open-failed", url, context: iso.context ?? null, page: iso.page ?? null, steps: [] };
  const page = iso.page;
  const phases = [];
  const wait1 = await waitEntryScreen(page, { timeoutMs: 60_000, accept: (s) => Boolean(s && !["loading", "unknown", "error"].includes(s.screenKind)), label: "g5-21-legacy-entry" });
  let state = wait1.state;
  phases.push({ step: "entry", screenKind: state?.screenKind ?? "unknown", fatalText: state?.fatalText ?? "" });
  if (state?.screenKind === "main-menu") {
    const click = await clickHomeRun(page, { timeoutMs: 6_000 });
    phases.push({ step: "click-run", ok: click.ok === true, via: click.via ?? null, reason: click.reason ?? null });
    if (!click.ok) {
      return { ok: false, stage: "click-run", reason: click.reason ?? "click-failed", url, context: iso.context, page, state, steps: phases, ui: await readRecoveryUi(page) };
    }
    const wait2 = await waitEntryScreen(page, { timeoutMs: 25_000, accept: (s) => Boolean(s && ["onboard", "main-menu", "fatal", "sign-in", "in-game"].includes(s.screenKind)), label: "g5-21-legacy-after-run" });
    state = wait2.state;
    phases.push({ step: "after-run", screenKind: state?.screenKind ?? "unknown", fatalText: state?.fatalText ?? "" });
  }
  if (state?.screenKind !== "onboard") {
    return { ok: false, stage: "onboard", reason: `screen=${state?.screenKind ?? "unknown"}${state?.fatalText ? `:${state.fatalText}` : ""}`, url, context: iso.context, page, state, steps: phases, ui: await readRecoveryUi(page) };
  }
  let ui = await readRecoveryUi(page);
  if (typeof hooks.onOnboard === "function") await hooks.onOnboard({ page, ui, state }).catch(() => undefined);
  if (ui.recovery?.visible !== true) {
    let clickErr = null;
    try {
      await page.locator('#ui .panel[data-panel="onlineOnboard"] .rn-pc-profile-onboard-link').first().click({ timeout: 3_000 });
    } catch (e) { clickErr = String(e?.message ?? e).slice(0, 140); }
    const opened = await pollUntil(() => readRecoveryUi(page), (u) => u?.recovery?.visible === true, { timeoutMs: 4_000, pollMs: 150, label: "g5-21-recovery-open", log: false });
    ui = opened.value ?? (await readRecoveryUi(page));
    phases.push({ step: "open-recovery", ok: opened.ok === true, error: clickErr });
  }
  const ok = Boolean(ui.recovery?.visible === true && ui.input?.present === true && ui.button?.present === true);
  return {
    ok, stage: ok ? "done" : "recovery-ui",
    reason: ok ? null : `recovery-ui-incomplete(visible=${ui.recovery?.visible} input=${ui.input?.present} button=${ui.button?.present})`,
    url, context: iso.context, page, state, ui, steps: phases,
    storage: await readOnlineStorageSnapshot(page),
  };
}

/** 恢复码流程源码事实（供 limitations/legacyCsvDiff/assert oracleSources）。 */
export function recoverySourceFacts() {
  return {
    token: "net/host.ts:1863-1866 mintToken（rt_+16 随机字节 hex）；ui-shared/onlineSession.ts:11,42-44（TOKEN_RE=/^rt_[0-9a-f]{16,64}$/i、isValidRecoveryToken）",
    storage: "ui-shared/onlineSession.ts:56-91 readInitialOnlineAuth（pending recover 合法→autoConnect/recovering）；:98-114 recordOnlineConnected（recovering&&!resumed 不覆写 localStorage token/name）；:140-147 switchOnlineTokenAndReload（格式不符→请输入有效的存档恢复码（以 rt_ 开头）；合法→sessionStorage robrun.online.recover+reload）；:149-159 resetOnlineCharacterAndReload（仅清本地 robrun.online.*）",
    legacyUi: "main.ts:300-305,1068-1082,1148-1149,1197-1230（?online 且后端非 remote 即 ?online&backend=local → isOnlineEntry&&!realmMode → initOnlineSession → waitForStartMenu 主菜单 → 点出发 → 无凭证时 onlineOnboard{onSubmit,onRecover}）；ui/panels/servers.ts:663-675,689-742（recoveryLinkText「已有联机角色？使用存档恢复码登录 ›」/「收起存档恢复码 ›」；recoveryVisible；label 存档恢复码（跨浏览器 / 换设备续档）；placeholder 粘贴 rt_ 开头的存档恢复码；submit 恢复存档并进入；格式不符 setRecoveryError）；ui-components/web/launch/profile-onboard-view/index.ts:163-195,218-225,309-319（[data-section=recovery] input/.rn-pc-profile-onboard-err[role=alert]）",
    restore: "main.ts:1234-1417（legacy room new Client(origin/game-ws).joinOrCreate(ROOM)；room.send(\"ready\",{token})；host.ts:2050-2160 acct.token===reqToken→resumed=true 否则新建角色；host.ts:2075-2076 recoverOnly/holds→recoveryRejected；main.ts:1413-1416 recovering&&!inst.resumed → toast「恢复失败：恢复码无效或角色在线」且 allowOverwriteLocal=false）",
    realmNoRecovery: "云 realm 构建：/online/ → /game/ → startRealmClient；未登录显示 realm-sign-in-form（账号/密码/凭据）；realmIdentity 建角页 recoveryVisible:!realmIdentity&&…=false、recoveryLinkText=null（servers.ts:689-703）；realm 身份由账密会话 redname.realm.session 自动续档，无 rt_ 恢复码复制/粘贴入口（i18n「换设备请按 P 在「小队管理」复制或粘贴存档恢复码」在源码无引用）",
    dualBrowser: "0552/0553/0554 需真实有效 rt_ 恢复码 + 新浏览器上下文（同账号角色恢复成功/角色 ID+背包+现金+教程进度对照/关闭旧窗口后恢复）；realm 云入口无恢复码来源，legacy 无复制 UI 且依赖 legacy /game-ws 房间服务 → 单账号不可构造，不伪造恢复码/不重建角色",
  };
}

export default { legacyOnlineUrl, readRecoveryUi, readOnlineStorageSnapshot, compareStorage, openLegacyRecoveryUi, recoverySourceFacts };
