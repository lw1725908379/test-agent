/**
 * UI 仲裁（L3）：当语义契约与 class hints 都无法确定目标元素时，把**可见候选快照**交给 hy4（混元）
 * 做一次性选择，并把结果按「候选指纹」缓存 —— 成本与不确定性只付一次，产品改版后自动重新仲裁。
 *
 * 设计依据（docs/2026-12-06-视觉投票与hy大脑-思想风暴.md）：
 * - LLM/视觉只在「状态与 DOM 都看不见」或「无法消歧」时才有价值；本模块只做**选哪个元素**，
 *   不接管点击，也不参与判定（判定仍用产品权威状态 / 就绪门）。
 * - 与 test/flows/llm-nav.mjs、llm-judge.mjs 同一范式：JSON-only 输出 + 规则降级 + 超时 + 决策留痕。
 *
 * 开关与配置：
 * - `RN_UI_LLM=0` 关闭（CI 可复现）；`HY4_URL` 未配置时自动降级为不调用。
 * - 凭据只从仓库根 `.env` 读（HY4_URL / HY4_KEY / HY4_MODEL），不写入日志与缓存。
 * - 缓存默认 `recording/contracts/ui-cache.json`（`RN_UI_CACHE` 可覆盖）。
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const REPO = path.resolve(import.meta.dirname, "../..");

// 复用仓库根 .env 的 HY4_URL / HY4_KEY / HY4_MODEL（与 llm-nav.mjs / llm-judge.mjs 一致）
(function loadDotEnv() {
  try {
    const file = path.join(REPO, ".env");
    if (!fs.existsSync(file)) return;
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  } catch { /* ignore */ }
})();

const LLM_URL = process.env.HY4_URL || "";
const LLM_KEY = process.env.HY4_KEY || "";
const LLM_MODEL = process.env.HY4_MODEL || "hy4";
const CACHE_FILE = process.env.RN_UI_CACHE || path.join(REPO, "recording/contracts/ui-cache.json");

export const UI_LLM_ENABLED = process.env.RN_UI_LLM !== "0" && Boolean(LLM_URL);
export const UI_PROMPT_VERSION = "ui-pick/v1";

const SYSTEM = [
  "你是 UI 元素选择器仲裁器，只输出一行 JSON：{\"index\":整数,\"why\":\"短句\"}。",
  "不要输出推理过程，直接给结论。",
  "输入是当前页面可见的按钮候选（text/aria/title/class/disabled/rect）与目标语义。",
  "规则：只能从候选里选 index；优先「文案/aria/title 与目标一致」「class 与契约 hints 一致」「未禁用」的那个；",
  "若没有任何候选能满足目标，输出 {\"index\":-1,\"why\":\"原因\"}。不要解释，不要输出其它字段。",
].join("\n");
const SYSTEM_RETRY = "只输出 JSON，不要任何推理：{\"index\":整数,\"why\":\"短句\"}。index 必须是候选里的编号，无匹配时为 -1。";

const sig = (c) => [c.text ?? "", c.aria ?? "", c.title ?? "", c.cls ?? "", c.disabled ? 1 : 0].join("|");

export function fingerprintCandidates(contractId, goal, candidates) {
  return crypto
    .createHash("sha1")
    .update([contractId, String(goal ?? ""), ...(candidates ?? []).map(sig)].join("\n"))
    .digest("hex")
    .slice(0, 16);
}

function parseJson(text) {
  const s = String(text || "");
  // 取最后一个 JSON 对象：推理模型常把结论放在推理末尾
  const all = [...s.matchAll(/\{[\s\S]*?\}/g)];
  for (let i = all.length - 1; i >= 0; i -= 1) {
    try { return JSON.parse(all[i][0]); } catch { /* try earlier */ }
  }
  return null;
}

/** content 可能是字符串或分段数组（部分网关），统一成字符串。 */
function asText(v) {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map((p) => (typeof p === "string" ? p : (p?.text ?? ""))).join("");
  return "";
}

async function callHy4({ system, user, maxTokens, timeoutMs }) {
  const res = await fetch(LLM_URL, {
    method: "POST",
    headers: { "content-type": "application/json", ...(LLM_KEY ? { authorization: `Bearer ${LLM_KEY}` } : {}) },
    body: JSON.stringify({
      model: LLM_MODEL, stream: false, max_tokens: maxTokens, temperature: 0,
      messages: [{ role: "system", content: system }, { role: "user", content: user }],
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`http-${res.status}: ${text.slice(0, 120)}`);
  const j = JSON.parse(text);
  const choice = j?.choices?.[0] ?? {};
  const msg = choice.message ?? {};
  return {
    content: asText(msg.content),
    reasoning: asText(msg.reasoning_content),
    finish: choice.finish_reason ?? null,
    usage: j?.usage ?? null,
  };
}

function readCache() {
  try { return JSON.parse(fs.readFileSync(CACHE_FILE, "utf8")); } catch { return {}; }
}

function writeCache(obj) {
  try {
    fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
    fs.writeFileSync(CACHE_FILE, `${JSON.stringify(obj, null, 2)}\n`);
  } catch { /* 缓存写失败不影响当次执行 */ }
}

/**
 * 让 hy4 在候选里选一个。
 * @returns {{ ok: boolean, index: number, how: string|null, llm: boolean, model: string|null,
 *            promptVersion: string|null, fingerprint: string, why: string, reason: string|null }}
 */
export async function pickCandidateByLlm({ contractId, goal, candidates = [], timeoutMs = 20_000 }) {
  const fp = fingerprintCandidates(contractId, goal, candidates);
  const base = { index: -1, llm: false, model: null, promptVersion: null, fingerprint: fp, why: "", reason: null };

  if (!candidates.length) return { ...base, ok: false, how: null, reason: "no-candidates" };

  // ① 缓存命中：同指纹直接复用（并复核候选仍可用、未禁用）
  const cache = readCache();
  const hit = cache[fp];
  if (hit && Number.isInteger(hit.index) && candidates[hit.index] && !candidates[hit.index].disabled) {
    return {
      ...base, ok: true, index: hit.index, how: "cache",
      model: hit.model ?? null, promptVersion: hit.promptVersion ?? null, why: hit.why ?? "",
    };
  }

  // ② 开关/配置降级
  if (process.env.RN_UI_LLM === "0") return { ...base, ok: false, how: null, reason: "disabled-by-env(RN_UI_LLM=0)" };
  if (!LLM_URL) return { ...base, ok: false, how: null, reason: "HY4_URL-missing" };

  // ③ 调 hy4（temperature=0，只允许输出 index；推理模型需要足够 token 预算，否则 content 为空）
  const user = JSON.stringify({
    goal: String(goal ?? ""),
    contractId,
    candidates: candidates.map((c, i) => ({
      index: i, text: c.text, aria: c.aria, title: c.title, cls: c.cls, disabled: c.disabled, rect: c.rect,
    })),
  });
  try {
    let out = await callHy4({ system: SYSTEM, user, maxTokens: 2_048, timeoutMs });
    let parsed = parseJson(out.content) ?? parseJson(out.reasoning);
    // 推理把 token 用完（finish=length）导致没有结论 → 用更严格的 system 重试一次
    if (!parsed && out.finish === "length") {
      out = await callHy4({ system: SYSTEM_RETRY, user, maxTokens: 4_096, timeoutMs });
      parsed = parseJson(out.content) ?? parseJson(out.reasoning);
    }
    if (!parsed) {
      return {
        ...base, ok: false, how: null, llm: true, model: LLM_MODEL,
        reason: `no-json(finish=${out.finish}, content=${out.content.slice(0, 60)}, reasoning=${out.reasoning.slice(-80)})`,
      };
    }
    const idx = Number(parsed?.index);
    if (!Number.isInteger(idx)) {
      return { ...base, ok: false, how: null, llm: true, model: LLM_MODEL, reason: `bad-llm-output(index=${parsed?.index ?? "null"})` };
    }
    if (idx === -1) {
      // 模型明确表示「无匹配」：这是有效回答，不算故障
      return { ...base, ok: false, how: null, llm: true, model: LLM_MODEL, reason: `llm-said-none(${String(parsed?.why ?? "").slice(0, 80)})` };
    }
    if (idx < 0 || idx >= candidates.length) {
      return { ...base, ok: false, how: null, llm: true, model: LLM_MODEL, reason: `index-out-of-range(${idx}/${candidates.length})` };
    }
    if (candidates[idx].disabled) {
      return { ...base, ok: false, how: null, llm: true, model: LLM_MODEL, reason: "llm-picked-disabled" };
    }
    const why = String(parsed?.why ?? "").slice(0, 120);
    cache[fp] = {
      index: idx, why, model: LLM_MODEL, promptVersion: UI_PROMPT_VERSION,
      ts: new Date().toISOString(), chosen: candidates[idx],
    };
    writeCache(cache);
    return { ...base, ok: true, index: idx, how: "hy4", llm: true, model: LLM_MODEL, promptVersion: UI_PROMPT_VERSION, why };
  } catch (error) {
    return { ...base, ok: false, how: null, llm: true, model: LLM_MODEL, reason: String(error?.message ?? error).slice(0, 160) };
  }
}
