/**
 * DEV-G1-11 / ROW-246：巡警重生 20s 免疫、配发装备隔离、19s/21s 受击。
 *
 * 产品：`respawnImmuneUntil = loc.time + POLICE_RESPAWN.immuneSec`（约 20s），主动开火解除；
 * 配发套装不进个人包。
 */
import { gmIdentity } from "./gm.mjs";
import { pollUntil } from "./poll.mjs";
import { readCombatState } from "./combat.mjs";

export async function ensurePolice(page, { timeoutMs = 12_000 } = {}) {
  const now = await page.evaluate(() => window.__game?.p?.identity ?? null).catch(() => null);
  if (now === "police") return { ok: true, method: "already" };
  const gm = await gmIdentity(page, "police");
  const wait = await pollUntil(
    () => page.evaluate(() => window.__game?.p?.identity ?? null).catch(() => null),
    (id) => id === "police",
    { label: "identity-police", timeoutMs, pollMs: 200 },
  );
  return { ok: wait.ok, method: "gm", gm, last: wait.last };
}

/** 兼容导出：readCombatState 只含绝对到期时间，剩余秒请用 readImmune() 的 left。 */
export function immuneLeft(state) {
  return state?.player?.respawnImmuneUntil ?? null;
}

export async function readImmune(page) {
  return page.evaluate(() => {
    const loc = window.__game?.loc;
    const pl = loc?.player;
    if (!pl) return { ok: false };
    const time = Number(loc.time ?? loc.authorityTime ?? 0);
    const until = Number(pl.respawnImmuneUntil ?? 0);
    return { ok: true, time, until, left: Math.max(0, until - time), identity: window.__game?.p?.identity ?? null };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 80) }));
}

export async function waitImmuneLeft(page, pred, { timeoutMs = 25_000 } = {}) {
  return pollUntil(() => readImmune(page), (s) => s?.ok && pred(s), { label: "immune-left", timeoutMs, pollMs: 200 });
}

export { readCombatState };
