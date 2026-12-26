import fs from "node:fs";
import path from "node:path";

const REPO = path.resolve(import.meta.dirname, "../..");

// 复用仓库根 .env 的 HY4_URL / HY4_KEY / HY4_MODEL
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

export const PROMPT_VERSION = "dialogue-judge/v1";

const SYSTEM = [
  "你是 RED NAME 对话流程的语义评审器，只输出一行 JSON：{\"pass\":true|false,\"reason\":\"短句\"}。",
  "rubric：",
  "1) segments 是否为同一 NPC（莱尼）的连续对白；",
  "2) 是否逐段推进（至少 3 段有台词内容）；",
  "3) 是否体现首次任务交接（玩家与莱尼完成开场对话）。",
  "不评价文风，不要求逐字匹配；文本可能本地化或改版。",
].join("\n");

function parseJson(text) {
  const m = String(text || "").match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

/** 规则降级：LLM 不可用/非法输出时使用，不依赖文本逐字匹配 */
export function ruleVerdict({ segments = [] } = {}) {
  const withLine = segments.filter((s) => (s.line || "").length > 0).length;
  const withNpc = segments.filter((s) => (s.talk || "").length > 0).length;
  const pass = withLine >= 3 && withNpc >= 3;
  return {
    pass,
    reason: pass
      ? `rule: 至少 3 段有台词且同一 NPC（line=${withLine}, npc=${withNpc}）`
      : `rule: 段数不足（line=${withLine}, npc=${withNpc}）`,
    llm: false,
  };
}

/**
 * 语义软断言：LLM 只评语义维度（是否同一 NPC、是否逐段推进、是否任务交接），
 * 事实类（flag/guide.done/结构）由 spec 硬断言，不交给 LLM。
 */
export async function judgeDialogue(input = {}) {
  const fallback = ruleVerdict(input);
  if (!LLM_URL) {
    return { ...fallback, error: "HY4_URL 未配置", judgeModel: null, promptVersion: PROMPT_VERSION };
  }
  const user = JSON.stringify({
    segments: (input.segments || []).map((s) => ({ talk: s.talk, line: s.line, answers: s.answers })),
    flags: input.flags ?? {},
    quest: input.quest ?? "",
    menuActions: input.menuActions ?? [],
  });
  try {
    const res = await fetch(LLM_URL, {
      method: "POST",
      headers: { "content-type": "application/json", ...(LLM_KEY ? { authorization: "Bearer " + LLM_KEY } : {}) },
      body: JSON.stringify({
        model: LLM_MODEL,
        stream: false,
        max_tokens: 2048,
        temperature: 0,
        messages: [{ role: "system", content: SYSTEM }, { role: "user", content: user }],
      }),
      signal: AbortSignal.timeout(25_000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error("http-" + res.status + ": " + text.slice(0, 120));
    const j = JSON.parse(text);
    const msg = j?.choices?.[0]?.message ?? {};
    const parsed = parseJson(msg.content) ?? parseJson(msg.reasoning_content) ?? (typeof j?.pass === "boolean" ? j : null);
    if (!parsed || typeof parsed.pass !== "boolean") {
      throw new Error("bad-judge-json: " + String(msg.content || msg.reasoning_content || "").slice(0, 120));
    }
    return {
      pass: parsed.pass,
      reason: String(parsed.reason || "").slice(0, 200),
      llm: true,
      judgeModel: LLM_MODEL,
      promptVersion: PROMPT_VERSION,
      fallback,
    };
  } catch (error) {
    return {
      ...fallback,
      llm: false,
      error: String((error && error.message) || error).slice(0, 160),
      judgeModel: LLM_MODEL,
      promptVersion: PROMPT_VERSION,
    };
  }
}
