/**
 * b04-dev-b04-16（ROW-231）专属 flow：先开游客 M 地图 → 打 DOM 残留探针 → 真实 M/Esc 关闭 →
 * 产品 T 戴面具切换红名劫匪 → 重新打开 M 核验：地图 DOM 为重新构建的当前身份标记（无上轮残留）、
 * 当前身份（劫匪）无警务专属越权标记、记录游客/劫匪两次标记集合差异。
 *
 * 产品依据（D:/codes/redname @ e33eb722bb，只读）：
 * - ui/panels/map.ts:1940-1972 registerPanel("map", { live:1 })：每次 open 新建面板 DOM（panels.ts mountPanel h("div")），
 *   关闭时 runDisposers→view.destroy()（markers.destroy() 清节点）并移除面板；重新打开按当前 g/loc/identity 重算
 *   buildLocalMarkers→city-map-view keyedList 重建 .rn-pc-cm-marker[data-marker-id]。
 * - ui/panels/map.ts:245 localActivityPins 过滤 p.kind !== "heist" && p.kind !== "bank"（heist/bank 走建筑层徽章）；
 *   rolePins→act:<pin.id>；policeRadarContacts/policeVehicleContacts 仅 police 或持电台者可见；
 *   ui-shared/mapIdentity.ts:101-103 keyLocksVisibleForIdentity=identity!=="police"；:97-99 poiVisibleForIdentity。
 * - 身份切换：core/systems/player.ts:844-915 putOnMask（产品 T 按键，真实戴面具 → identity=criminal & masked=true，
 *   location.ts:4011 ch.masked=p.identity==="criminal"）；失败回退 GM switchIdentity（记录 method）。
 * - 探针：仅在 DOM 节点写 data-rn-stale-probe 测试属性，不改产品状态/不改产品逻辑；关闭后 DOM 销毁则重开 count=0。
 */
import { pollUntil } from "./poll.mjs";
import { readPermState } from "./b04-dev-b04-10.mjs";
import { ensureCriminal, readMaskState } from "./mask.mjs";
import {
  openMapForMarkers, markMapStaleProbe, countMapStaleProbes, closeMapByInput,
} from "./b04-dev-b04-15.mjs";

const clip = (v, n = 360) => String(v ?? "").slice(0, n);
const callHook = async (hooks, name, payload) => {
  if (!hooks || typeof hooks[name] !== "function") return;
  await hooks[name](payload).catch(() => undefined);
};

const summaryOfOpen = (open) => ({
  ok: open?.ok === true,
  via: open?.via ?? null,
  keyErr: open?.keyErr ?? null,
  identity: open?.identity ?? null,
  hasRadio: open?.hasRadio === true,
  radioInv: open?.radioInv ?? null,
  total: open?.detail?.total ?? 0,
  visibleCount: open?.detail?.visibleCount ?? 0,
  playerMarker: open?.detail?.playerMarker === true,
  staleCountOnOpen: open?.detail?.staleCount ?? null,
  panelMap: open?.detail?.panelMap === true,
  rootVis: open?.detail?.rootVis === true,
  markerIds: open?.detail?.markers?.map((m) => String(m?.id ?? "")) ?? [],
  classification: open?.classification ?? null,
});

/**
 * 全流程：游客开 M → 打 stale 探针 → 关闭 → 戴面具切劫匪 → 重开 M → 校验无残留/无越权/按当前身份刷新。
 * 返回 { ok, stage, reason, initial, civilian, criminal, identityAfter, diff, limitations }。
 */
export async function runMapRefreshAfterIdentityChange(page, {
  testInfo = null, test = null, hooks = null, reason = "b04-16-refresh",
} = {}) {
  const out = {
    ok: false, stage: "init", reason: null,
    initial: null, civilian: null, criminal: null, identityAfter: null,
    diff: null, limitations: [],
  };
  const st0 = await readPermState(page, null);
  if (!st0?.ok) return { ...out, stage: "state", reason: clip(st0?.reason ?? "state-unavailable", 160) };
  out.initial = {
    locId: st0.locId ?? null, locKind: st0.locKind ?? null,
    identity: st0.identity ?? null, masked: st0.masked === true,
    invCount: Object.values(st0.invCounts ?? {}).reduce((a, b) => a + (Number(b) || 0), 0),
  };
  if (st0.identity !== "civilian") {
    return { ...out, stage: "state", reason: `need-civilian:${st0.identity ?? "无"}` };
  }

  // ── S1 游客开 M → 记录标记 → 打残留探针 → 真实关闭 ──
  const civOpen = await openMapForMarkers(page, { testInfo, hooks, reason: `${reason}-civ-open` });
  const civSummary = summaryOfOpen(civOpen);
  out.civilian = { ...civSummary, probe: null, close: null };
  await callHook(hooks, "onCivilianOpen", { open: civOpen, summary: civSummary });
  if (!civOpen.ok) {
    return { ...out, stage: "input", reason: clip(`civilian-map-open-failed:${civOpen.reason ?? "unknown"}`, 280) };
  }
  if (civSummary.total <= 0) {
    return { ...out, stage: "state", reason: "civilian-map-empty(total=0)" };
  }
  const probe = await markMapStaleProbe(page);
  out.civilian.probe = probe;
  await callHook(hooks, "onCivilianProbed", { probe, summary: civSummary });
  if (!(probe?.ok === true && Number(probe.count) > 0)) {
    return { ...out, stage: "result", reason: clip(`stale-probe-mark-failed:${JSON.stringify(probe ?? null)}`, 240) };
  }
  const civClose = await closeMapByInput(page, { testInfo, test, reason: `${reason}-civ-close` });
  out.civilian.close = { ok: civClose.ok === true, via: civClose.via ?? null, keyErr: civClose.keyErr ?? null, closed: civClose.closed ?? null };
  await callHook(hooks, "onCivilianClosed", { close: out.civilian.close, summary: civSummary, probe });
  if (!civClose.ok) {
    return { ...out, stage: "input", reason: clip(`civilian-map-close-failed:${civClose.via ?? "unknown"}`, 240) };
  }
  const staleAfterClose = await countMapStaleProbes(page);

  // ── S2 产品 T 戴面具切红名（失败回退 GM 并记录 method）──
  const crim = await ensureCriminal(page, { timeoutMs: 12_000 }).catch((e) => ({ ok: false, reason: clip(e?.message ?? e, 140), method: null }));
  const maskWait = await pollUntil(() => readMaskState(page), (s) => Boolean(s && s.identity === "criminal" && s.masked === true), {
    timeoutMs: 10_000, pollMs: 200, label: `${reason}-mask`, log: false,
  }).catch((e) => ({ ok: false, last: null, reason: clip(e?.message ?? e, 120) }));
  out.criminal = {
    method: crim?.method ?? null, ready: Boolean(crim?.ok && maskWait.ok),
    identity: maskWait.value?.identity ?? maskWait.last?.identity ?? null,
    masked: (maskWait.value ?? maskWait.last)?.masked === true,
    staleAfterClose: staleAfterClose?.count ?? null,
    open: null, stale: null, close: null,
  };
  if (!(crim?.ok && maskWait.ok)) {
    return { ...out, stage: "state", reason: clip(`criminal-not-ready:${crim?.reason ?? maskWait.reason ?? "mask-not-up"}`, 240) };
  }
  const permCrim = await readPermState(page, null);
  out.criminal.permIdentity = permCrim?.identity ?? null;
  out.criminal.permMasked = permCrim?.masked === true;
  await callHook(hooks, "onCriminalReady", { method: out.criminal.method, identity: out.criminal.identity, masked: out.criminal.masked, perm: { identity: permCrim?.identity ?? null, masked: permCrim?.masked === true, locId: permCrim?.locId ?? null } });

  // ── S3 重开 M：无旧 DOM 残留 + 当前身份标记刷新 + 无越权 ──
  const crimOpen = await openMapForMarkers(page, { testInfo, hooks, reason: `${reason}-crim-open` });
  const crimSummary = summaryOfOpen(crimOpen);
  const stale = await countMapStaleProbes(page);
  out.criminal.open = crimSummary;
  out.criminal.stale = stale;
  await callHook(hooks, "onCriminalOpen", { open: crimOpen, summary: crimSummary, stale });
  if (!crimOpen.ok) {
    return { ...out, stage: "input", reason: clip(`criminal-map-open-failed:${crimOpen.reason ?? "unknown"}`, 280) };
  }
  const crimClose = await closeMapByInput(page, { testInfo, test, reason: `${reason}-crim-close` });
  out.criminal.close = { ok: crimClose.ok === true, via: crimClose.via ?? null, keyErr: crimClose.keyErr ?? null, closed: crimClose.closed ?? null };
  await callHook(hooks, "onCriminalClosed", { close: out.criminal.close, summary: crimSummary, stale });

  const afterPerm = await readPermState(page, null);
  out.identityAfter = { identity: afterPerm?.identity ?? null, masked: afterPerm?.masked === true, locId: afterPerm?.locId ?? null };

  const civIds = civSummary.markerIds ?? [];
  const crimIds = crimSummary.markerIds ?? [];
  const civSet = new Set(civIds);
  const crimSet = new Set(crimIds);
  const onlyCivilian = civIds.filter((id) => !crimSet.has(id));
  const onlyCriminal = crimIds.filter((id) => !civSet.has(id));
  out.diff = {
    totalCivilian: civIds.length, totalCriminal: crimIds.length,
    onlyCivilian, onlyCriminal,
    commonCount: civIds.filter((id) => crimSet.has(id)).length,
    note: "两身份共享多数公众/建筑标记；heist 走建筑层徽章（localActivityPins 过滤），exit 指引取决于携赃/通缉；差异仅记录不强制非空。",
  };

  const civStrict = civSummary.classification?.policeExclusiveStrict ?? [];
  const crimStrict = crimSummary.classification?.policeExclusiveStrict ?? [];
  const civOk = Boolean(
    civOpen.ok && civSummary.playerMarker && civSummary.total > 0 && civStrict.length === 0
    && civClose.ok && probe.ok === true && Number(probe.count) > 0
  );
  const crimOk = Boolean(
    crimOpen.ok && crimSummary.playerMarker && crimSummary.total > 0 && stale.count === 0
    && crimStrict.length === 0 && crimClose.ok
  );
  out.ok = Boolean(civOk && crimOk && out.criminal.identity === "criminal" && out.criminal.masked === true);
  out.stage = out.ok ? "done" : "result";
  out.reason = out.ok ? null : clip(
    `civOk=${civOk}(total=${civSummary.total},strict=${civStrict.length},close=${civClose.ok},probe=${probe?.count ?? "?"})`
    + `|crimOk=${crimOk}(total=${crimSummary.total},strict=${crimStrict.length},stale=${stale?.count ?? "?"},close=${crimClose.ok})`,
    420,
  );
  return out;
}

export default {
  runMapRefreshAfterIdentityChange,
};
