/**
 * b09-dev-b09-10：ROW-435 小队/警用/附近频道发送消息专属辅助（基于 b09-dev-b09-09 聊天核心）。
 *
 * 产品源码（D:\codes\redname @ 47d35716ec，只读）：
 *   - 在线频道：`ui/panels/socialChatData.ts:184-191 buildOnlineChatData`（global 公共 / location 当前地点 / party 小队 / police 警用 / clan 帮派 / private 私信）；
 *     `:58-67 onlineChatBlock`（police 且 identity!=="police" →「只有执勤海湾巡警可使用警用频道」；clan 无帮派 →「加入帮派后可在帮派频道发言」）；
 *     `:152-176 channelView`（block 时 inputDisabled=true、permissionNote=block）。
 *   - 警用身份：`core/systems/police/index.ts:280-292 joinPoliceBlock`（城内入职）；`core/systems/tools.ts:578-600 gmSwitchIdentity`；
 *     `flows/g1-dev-g1-11.mjs:11-22 ensurePolice`（GM `switchIdentity("police")` setup）。
 *   - 身份恢复：`flows/gm.mjs:178-180 gmIdentity`（联机走 `g.backend.gm.switchIdentity`）；
 *     `core/state.ts:91 Identity` 含 `free`（城外 desert 规则），但 `core/systems/tools.ts:466 GmIdentity` 仅支持
 *     civilian/criminal/police（`:579-600 gmSwitchIdentity`；`server/gamesvr/room.ts:6271-6278` 同校验）；
 *     故恢复目标 `free` 时按城外基础身份归一为 `civilian`（城内基线），不能把 `free` 直接传给 GM。
 */
import { pollUntil } from "./poll.mjs";
import { gmIdentity } from "./gm.mjs";
import { selectChatTab, readOnlineChat } from "./b09-dev-b09-09.mjs";

/** 读当前身份（只读，兼容 window.__game 与 link.g）。 */
export function readIdentity(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    return { identity: g?.p?.identity ?? null, clanId: g?.realm?.clan ?? null, remote: Boolean(g?.remote), locId: g?.loc?.def?.id ?? null, locKind: g?.loc?.def?.kind ?? null };
  }).catch(() => ({ identity: null, clanId: null, remote: false, locId: null, locKind: null }));
}

/** 切到指定频道 tab 并读该频道输入可用/受限状态（不改输入、不发送）。 */
export async function probeChannelTab(page, tabId, { timeoutMs = 4_000 } = {}) {
  const sel = await selectChatTab(page, tabId, { timeoutMs });
  const st = sel.state ?? await readOnlineChat(page);
  const input = st?.input ?? null;
  return {
    ok: sel.ok === true,
    tabId,
    reason: sel.reason ?? null,
    activeTab: st?.activeTab ?? null,
    tabs: (st?.tabs ?? []).map((t) => ({ id: t.id, label: t.label, selected: t.selected, disabled: t.disabled })),
    hasTab: Boolean((st?.tabs ?? []).some((t) => t.id === tabId)),
    inputPresent: Boolean(input?.present),
    inputDisabled: input?.present ? Boolean(input.disabled) : null,
    permissionNote: st?.permissionNote ?? "",
    permissionVisible: st?.permissionVisible === true,
    disabledHint: st?.disabledHint ?? "",
    disabledHintVisible: st?.disabledHintVisible === true,
    blocked: Boolean(input?.disabled) || st?.permissionVisible === true,
  };
}

/** 按记录基线恢复身份（联机走 GM backend；已是目标身份直接返回）。
 *  产品 GM 仅支持 civilian/criminal/police（tools.ts:466,579-600；room.ts:6271-6278），
 *  基线为城外 `free` 时按城内基础身份 civilian 恢复并回读。 */
export async function restoreIdentityTo(page, targetIdentity, { timeoutMs = 8_000 } = {}) {
  const requested = targetIdentity || "civilian";
  const want = requested === "free" ? "civilian" : requested;
  const cur = (await readIdentity(page)).identity;
  if (cur === want) return { ok: true, method: "already", before: cur, after: cur, requested, target: want, error: null };
  const gm = await gmIdentity(page, want).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 160) }));
  const hit = await pollUntil(
    () => page.evaluate(() => { const g = window.__game?.link?.g ?? window.__game ?? null; return g?.p?.identity ?? null; }).catch(() => null),
    (id) => id === want,
    { timeoutMs, pollMs: 200, label: `identity-${want}`, log: false },
  );
  const after = hit.value ?? hit.last ?? null;
  return { ok: Boolean(hit.ok), method: "gm-identity", before: cur, after, requested, target: want, error: hit.ok ? null : (gm?.error ?? "identity-not-confirmed") };
}
export default {
  readIdentity,
  probeChannelTab,
  restoreIdentityTo,
};
