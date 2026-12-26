/**
 * UI 契约解析：优先「语义契约」（role + accessible name），class 只作兜底，
 * 失败时给出候选快照 —— 不在代码里穷举 DOM/选择器。
 *
 * 成熟做法（对齐 Playwright 官方建议与业界实践）：
 * 1. 契约优先：role / accessible name / data-testid 是产品与测试之间的稳定契约，DOM 结构不是；
 * 2. 语义解析 + 候选打分：契约未命中时，采集可见候选并按语义打分，给出 Top-N 供归因/自愈，
 *    而不是预先枚举一堆 CSS；
 * 3. 页面对象集中管理：契约集中在本文件（UI_CONTRACTS），产品改 DOM 只改一处；
 * 4. 权威状态为最终判据：UI 只用于「触发」，结果用产品状态判定（locId / URL / 就绪门），
 *    UI 变了也不会误判通过；
 * 5. 读取不挂死：所有可能不存在的元素读取都先 count() 再取，并带短超时（否则 locator 会自动等待，
 *    把轮询整体挂死 —— ROW-032 本次实机失败就是这个原因）；
 * 6. L3 仲裁：契约/hints/打分都定不下来时，把可见候选交给 hy4 只选 index（带候选指纹缓存），
 *    LLM 不接管点击与判定。
 */
import { pickCandidateByLlm } from "./ui-llm.mjs";

export const UI_CONTRACTS = {
  realmPin: {
    id: "realmPin",
    role: "button",
    // name 由调用方给（城市名）；产品对出发地会加「 · 当前出发地」后缀，所以用「包含」语义
    cssFallback: ["button.realm-pin", "button.rn-rmv-pin", "button.rn-pc-rm-pin"],
    note: "州地图 pin：role=button + accessible name（title/aria-label）",
  },
  realmEnter: {
    id: "realmEnter",
    role: "button",
    name: /进入/,
    cssFallback: ["button.realm-enter:not(.alt)", "button.realm-enter", "button.rn-pc-rm-enter"],
    note: "进入入口：role=button + 文案「进入」；class realm-enter 仅兜底（label 是动态 enterLabel）",
  },
};

export async function safeCount(loc) {
  try { return await loc.count(); } catch { return 0; }
}

export async function safeText(loc, timeoutMs = 1_500) {
  try {
    if (!(await loc.count())) return "";
    return (await loc.innerText({ timeout: timeoutMs })).replace(/\s+/g, " ").trim();
  } catch { return ""; }
}

export async function safeAttr(loc, name, timeoutMs = 1_500) {
  try {
    if (!(await loc.count())) return null;
    return await loc.getAttribute(name, { timeout: timeoutMs });
  } catch { return null; }
}

/** isVisible / isEnabled / isDisabled：元素不存在时返回 null（不等待、不抛）。 */
export async function safeState(loc, method) {
  try {
    if (!(await loc.count())) return null;
    return await loc[method]();
  } catch { return null; }
}

/**
 * 从（可能多匹配、可能含隐藏副本）的 locator 里挑出**可见**候选，优先可用者。
 * 逐个 nth() 检查，避免：① `.first()` 落到隐藏副本；② 对多匹配 locator 调 isVisible() 触发 strict 违规。
 */
export async function pickBest(loc, { preferEnabled = true, limit = 8 } = {}) {
  const n = await safeCount(loc);
  if (!n) return { loc: null, n: 0, visible: false, enabled: null };
  let best = null;
  for (let i = 0; i < Math.min(n, limit); i += 1) {
    const c = loc.nth(i);
    const vis = await safeState(c, "isVisible");
    if (vis !== true) continue;
    const en = await safeState(c, "isEnabled");
    const cand = { loc: c, n, visible: true, enabled: en === true };
    if (!best) best = cand;
    else if (preferEnabled && !best.enabled && cand.enabled) best = cand;
    if (best.enabled) break;
  }
  return best ?? { loc: null, n, visible: false, enabled: null };
}

/** 采集可见候选（用于失败归因 / 语义打分），不预设任何选择器。 */
export async function listCandidates(page, { role = "button", limit = 40 } = {}) {
  try {
    return await page.evaluate(({ role, limit }) => {
      const sel = role === "button" ? "button, [role=button]" : `[role=${role}]`;
      const out = [];
      for (const e of document.querySelectorAll(sel)) {
        const r = e.getBoundingClientRect();
        const cs = getComputedStyle(e);
        const visible = r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none";
        if (!visible) continue;
        out.push({
          text: (e.innerText || e.textContent || "").replace(/\s+/g, " ").trim().slice(0, 40),
          aria: e.getAttribute("aria-label"),
          title: e.getAttribute("title"),
          cls: String(e.className || "").slice(0, 80),
          disabled: e.disabled === true || e.getAttribute("aria-disabled") === "true",
          rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
        });
        if (out.length >= limit) break;
      }
      return out;
    }, { role, limit });
  } catch {
    return [];
  }
}

function scoreCandidate(c, nameRe) {
  if (!nameRe) return 1;
  const hay = [c.text, c.aria, c.title].filter(Boolean).join(" ");
  const re = nameRe instanceof RegExp ? nameRe : new RegExp(String(nameRe).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!re.test(hay)) return 0;
  let score = 2;
  if (c.text && re.test(c.text)) score += 2;
  if (c.aria && re.test(c.aria)) score += 1;
  if (c.disabled) score -= 1;
  return score;
}

/**
 * 按契约解析目标元素。
 * @returns {{ ok: boolean, loc: import("@playwright/test").Locator|null, how: string|null, attempts: string[], candidates: object[] }}
 */
export async function resolveByContract(page, contract, { name = null } = {}) {
  const attempts = [];
  const nameRe = name ?? contract.name ?? null;
  const nameStr = nameRe instanceof RegExp ? nameRe.source : String(nameRe ?? "");
  // 自检开关：RN_UI_LLM_FORCE=1 时跳过 L1/L2，强制走 L3（验证 hy4 仲裁链路是否可用）
  const forceLlm = process.env.RN_UI_LLM_FORCE === "1";
  if (forceLlm) attempts.push("force:RN_UI_LLM_FORCE=1（跳过 L1/L2）");

  // ① 语义契约：role + accessible name（name 默认子串匹配，可覆盖「名称 · 当前出发地」后缀）
  if (contract.role && nameRe && !forceLlm) {
    const byRole = page.getByRole(contract.role, { name: nameRe });
    const n = await safeCount(byRole);
    if (n === 0) {
      attempts.push(`role:${contract.role}+name:${nameStr} → 0`);
    } else {
      // 可能多匹配且含隐藏副本（如「进入」与隐藏的「进入预约帮战」）→ 逐个挑可见、优先可用
      const picked = await pickBest(byRole);
      if (picked.loc) {
        return {
          ok: true, loc: picked.loc, how: `role:${contract.role}+name:${nameStr}${n > 1 ? `(picked ${n}→visible)` : ""}`,
          attempts, candidates: [], matched: n, enabled: picked.enabled,
        };
      }
      attempts.push(`role:${contract.role}+name:${nameStr} → ${n} 个匹配，但都不可见`);
    }
  }

  // ② class 兜底（只作 hints，不做结构假设）
  for (const sel of forceLlm ? [] : (contract.cssFallback ?? [])) {
    const base = page.locator(sel);
    const n = await safeCount(base);
    if (n === 0) { attempts.push(`css:${sel} → 0`); continue; }
    const target = nameRe ? base.filter({ hasText: nameRe }) : base;
    const picked = await pickBest(target);
    if (picked.loc) {
      return { ok: true, loc: picked.loc, how: `css:${sel}${nameRe ? "+hasText" : ""}`, attempts, candidates: [], matched: n, enabled: picked.enabled };
    }
    attempts.push(`css:${sel} → ${n} 个，但无可用可见候选`);
  }

  // ③ 语义打分兜底：只在可见候选里按 name 打分（强制自检时跳过，直接进 L3）
  const candidates = await listCandidates(page, { role: contract.role ?? "button" });
  const scored = forceLlm ? [] : candidates
    .map((c) => ({ ...c, score: scoreCandidate(c, nameRe) }))
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score);
  if (scored.length) {
    const best = scored[0];
    const target = best.text || best.aria || best.title;
    const byName = page.getByRole(contract.role ?? "button", { name: target, exact: true });
    const picked = await pickBest(byName);
    if (picked.loc) {
      return { ok: true, loc: picked.loc, how: `scored:${best.score}`, attempts, candidates: scored.slice(0, 5), matched: await safeCount(byName), enabled: picked.enabled };
    }
    attempts.push(`scored 命中「${target}」但重新定位后不可见`);
  }

  // ④ L3 仲裁：契约/hints/打分都定不下来 → 交给 hy4 只选 index（带候选指纹缓存），不接管点击与判定
  const pick = await pickCandidateByLlm({
    contractId: contract.id,
    goal: nameStr || contract.id,
    candidates,
  });
  attempts.push(`llm:${pick.how ?? "n/a"} → ${pick.ok ? `index=${pick.index}` : pick.reason}`);
  if (pick.ok) {
    const c = candidates[pick.index];
    const target = c.text || c.aria || c.title;
    const byName = page.getByRole(contract.role ?? "button", { name: target, exact: true });
    const picked = await pickBest(byName);
    if (picked.loc) {
      return {
        ok: true, loc: picked.loc, how: `llm:${pick.how}`, attempts,
        candidates: candidates.slice(0, 8), matched: await safeCount(byName), enabled: picked.enabled,
        llm: { how: pick.how, model: pick.model, promptVersion: pick.promptVersion, fingerprint: pick.fingerprint, why: pick.why, index: pick.index },
      };
    }
    attempts.push(`llm 选中 index=${pick.index} 但重新定位后不可见（target=${target}）`);
  }

  return { ok: false, loc: null, how: null, attempts, candidates: candidates.slice(0, 8), llm: pick };
}
