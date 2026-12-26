import fs from "node:fs";
import path from "node:path";
import { teleport } from "../../tools/recorder/lumine2/gm-tp.mjs";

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
const ACTIONS = new Set(["retry", "replan", "backtrack", "wait", "interact", "ask_human"]);

/** 读取导航决策所需的权威状态（只读） */
export async function readNavState(page) {
  return page.evaluate(() => {
    const g = window.__game;
    const l = g?.loc;
    const p = l?.player;
    const prompt = document.querySelector(".hud-prompt.on");
    const it = (l?.def?.inter || []).find((x) => x.id === "tattooist");
    let inReach = null;
    try { inReach = l?.interactionBlock ? (l.interactionBlock(p, it, false, true) ?? null) : null; } catch { inReach = "eval-error"; }
    const clearance = {};
    if (l?.grid?.circleBlocked && p) {
      for (const d of [0, 45, 90, 135, 180, -45, -90, -135]) {
        const r = (d * Math.PI) / 180;
        let clear = 3;
        for (let t = 0.5; t <= 3; t += 0.5) {
          if (l.grid.circleBlocked(p.x + Math.sin(r) * t, p.z + Math.cos(r) * t, 0.35)) { clear = t - 0.5; break; }
        }
        clearance[d] = clear;
      }
    }
    return {
      loc: l?.def?.id ?? null,
      pos: p ? { x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2) } : null,
      yaw: Number.isFinite(window.__view?.yaw) ? +window.__view.yaw.toFixed(3) : null,
      prompt: prompt ? (prompt.innerText || "").replace(/\s+/g, " ").slice(0, 80) : null,
      promptOpts: prompt ? [...prompt.querySelectorAll(".world-menu-option")].map((o) => o.dataset.action) : [],
      inReach,
      clearance,
    };
  });
}

/** 规则兜底：LLM 不可用/输出非法时仍能决策 */
export function heuristic(state, history = []) {
  if (state.inReach === null) return { action: "interact", why: "interactionBlock null" };
  if (state.pos && Math.abs(state.pos.y - 8.4) > 0.8) return { action: "backtrack", why: "Y 离开甲板层" };
  if (history.some((h) => h.result?.reason === "y-retreat-failed")) return { action: "ask_human", why: "Y 回退失败" };
  if (history.some((h) => h.result?.reason === "y-retreated")) return { action: "replan", why: "该路线上楼，已回退，换路" };
  if (history.filter((h) => h.result?.reason === "no-path").length >= 2) return { action: "ask_human", why: "连续 no-path" };
  return { action: "replan", why: "默认重规划" };
}

function parseJson(text) {
  const m = String(text || "").match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

/**
 * 成熟方案融合：
 * - SayCan：LLM 只选动作，规则 affordance 过滤；
 * - LM-Nav：waypoints 作为候选路标；
 * - NavGPT：带最近历史做重规划。
 */
export async function decide({ state, history = [], waypoints = [] }) {
  const fallback = heuristic(state, history);
  if (!LLM_URL) return { ...fallback, llm: false, error: "HY4_URL 未配置" };
  const system = "你是 RED NAME 序章导航策略器。只输出一行 JSON，不要解释：{\"action\":\"retry|replan|backtrack|wait|interact|ask_human\",\"waypoint\":[x,z]|null,\"why\":\"短句\"}。目标层 y=8.4；Y 偏差>0.8 选 backtrack；已可交互选 interact。";
  const user = JSON.stringify({
    pos: state.pos,
    yaw: state.yaw,
    inReach: state.inReach,
    prompt: state.prompt,
    clearance: state.clearance,
    target: waypoints.at(-1) ?? null,
    history: history.slice(-2).map((h) => ({ target: h.target, ok: h.result?.ok, reason: h.result?.reason })),
  });
  try {
    const res = await fetch(LLM_URL, {
      method: "POST",
      headers: { "content-type": "application/json", ...(LLM_KEY ? { authorization: "Bearer " + LLM_KEY } : {}) },
      body: JSON.stringify({
        model: LLM_MODEL, stream: false, max_tokens: 2048, temperature: 0,
        messages: [{ role: "system", content: system }, { role: "user", content: user }],
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error("http-" + res.status + ": " + text.slice(0, 120));
    const j = JSON.parse(text);
    const message = j?.choices?.[0]?.message ?? {};
    const content = message.content ?? "";
    const reasoning = message.reasoning_content ?? "";
    const finish = j?.choices?.[0]?.finish_reason ?? null;
    const parsed = parseJson(content) ?? parseJson(reasoning) ?? (ACTIONS.has(j?.action) ? j : null);
    if (!parsed || !ACTIONS.has(parsed.action)) {
      throw new Error("bad-llm-json: finish=" + finish + " content=" + String(content).slice(0, 80) + " reasoning=" + String(reasoning).slice(0, 80));
    }
    // SayCan affordance：LLM 想 interact，但当前不可交互 → 降级 replan
    if (parsed.action === "interact" && state.inReach !== null) {
      return { ...fallback, llm: true, rejected: parsed, error: "interact-affordance-false" };
    }
    return { ...parsed, llm: true, fallback };
  } catch (error) {
    return { ...fallback, llm: false, error: String((error && error.message) || error).slice(0, 180) };
  }
}

export function appendDecision(file, entry) {
  try { fs.appendFileSync(file, JSON.stringify(entry) + "\n"); } catch { /* ignore */ }
}

/** 异常位置（楼顶/墙面/障碍）恢复：GM TP 回甲板起点，继续验证算法，不作为能力证据 */
export async function recoverToStart(page, start = { x: 61.3, y: 8.4, z: 20.8 }) {
  await page.keyboard.press("Escape").catch(() => {});
  await page.waitForTimeout(300);
  const stood = await teleport(page, start);
  await page.waitForTimeout(800);
  return {
    start,
    stood: stood?.xyz ?? null,
    state: await readNavState(page),
  };
}
