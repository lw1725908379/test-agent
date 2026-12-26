/**
 * ui-semantics：按**产品语义锚点**识别弹窗与按钮，替代文案/颜色硬编码。
 *
 * 依据（新仓库实扫）：
 *   - 组件属性：`data-rn-component`（start-button / confirm-dialog / dismiss / scene-interact /
 *     common-tips / account-ban-modal / service-notice-modal / loading-screen / touch-control …）
 *   - 按钮语义：`.rn-action-btn` + `.rn-action-primary` / `.rn-action-danger` / `.rn-action-ghost`
 *   - 注册表：`ui-components/mobile/registry/primitives.ts`（roots / attrs / liveSlot.selector）
 *
 * 决策原则（成熟做法）：
 *   1. **语义优先**：primary=推进，danger=破坏，ghost/dismiss=关闭；
 *   2. **颜色只做兜底**：primary 与 danger 都是红系（--rn-action-fill / --rn-danger），单看颜色会误点"退出"；
 *   3. **破坏性永不自动点**：命中 danger 或风险文案 → 只 ESC 取消 / needs-human；
 *   4. 每次自动点击写审计 `recording/reports/ui-actions.jsonl`。
 */
import fs from "node:fs";
import path from "node:path";
import { auditFile } from "../instance-paths.mjs";

const AUDIT = auditFile("ui-actions.jsonl");
export function uiAudit(ev, extra = {}) {
  try {
    fs.mkdirSync(path.dirname(AUDIT), { recursive: true });
    fs.appendFileSync(AUDIT, JSON.stringify({ at: new Date().toISOString(), ev, ...extra }) + "\n");
  } catch { /* 审计失败不影响跑测 */ }
}

/** 会挡住输入的模态根（顺序=从最具体到最泛）。 */
const MODAL_ROOTS = [
  '[data-rn-component="confirm-dialog"]',
  '.rn-confirm-dialog',
  '[data-rn-component="account-ban-modal"]',
  '[data-rn-component="service-notice-modal"]',
  '[data-rn-component="common-hint"]',
  "dialog.issue-overlay",
  ".issue-overlay",
  ".rn-pc-esc-menu-view",
  ".panel.tone-system.layout-overlay",
];

const DANGER_TEXT = /退出|离开|删除|丢弃|购买|支付|出售|放弃|解散|踢出/;

/** 读最上层模态 + 其中按钮的语义（不做任何点击）。 */
export async function readTopLayer(page) {
  return page.evaluate((env) => {
    const vis = (e) => {
      if (!e || !e.isConnected) return false;
      const r = e.getBoundingClientRect();
      const s = getComputedStyle(e);
      return r.width > 2 && r.height > 2 && s.display !== "none" && s.visibility !== "hidden" && Number(s.opacity) !== 0;
    };
    const roots = [];
    for (const sel of env.ROOTS) for (const e of document.querySelectorAll(sel)) if (vis(e)) roots.push(e);
    const root = roots.at(-1) ?? null;
    const buttons = [];
    if (root) {
      for (const b of root.querySelectorAll("button")) {
        if (!vis(b)) continue;
        const cls = String(b.className || "");
        const kind = /rn-action-danger|btn-danger/.test(cls) ? "danger"
          : /rn-action-primary|btn-primary/.test(cls) ? "primary"
            : /rn-action-ghost|btn-ghost/.test(cls) ? "ghost"
              : "secondary";
        buttons.push({
          kind,
          dismiss: b.dataset?.rnComponent === "dismiss" || /rn-close|panel-x/.test(cls),
          disabled: b.disabled === true || b.getAttribute("aria-disabled") === "true",
          text: (b.innerText || "").replace(/\s+/g, " ").trim().slice(0, 20),
          cls: cls.slice(0, 60),
        });
      }
    }
    return {
      hasModal: Boolean(root),
      component: root?.dataset?.rnComponent ?? null,
      cls: root ? String(root.className).slice(0, 80) : null,
      buttons,
      blocked: Boolean(root),
    };
  }, { ROOTS: MODAL_ROOTS }).catch(() => ({ hasModal: false, component: null, cls: null, buttons: [], blocked: false }));
}

/** 是否存在 danger 语义/风险文案按钮（决定"绝不自动点"）。 */
export function hasDanger(layer) {
  return (layer?.buttons ?? []).some((b) => b.kind === "danger" || DANGER_TEXT.test(b.text || ""));
}

/**
 * 安全关闭当前模态：优先点产品关闭按钮（`data-rn-component="dismiss"` / `.rn-pc-close-button`），
 * 没有就 ESC 取消。**绝不点 primary/danger**。返回 { handled, action }。
 */
export async function dismissSafe(page) {
  const layer = await readTopLayer(page);
  if (!layer.hasModal) return { handled: false, action: "no-modal", layer };
  // 顶号/封禁阻断：唯一动作是登出回主菜单；ESC 会被强制弹窗忽略，不能算 handled
  if (layer.component === "account-ban-modal") {
    uiAudit("dismiss", { component: layer.component, cls: layer.cls, how: "session-kicked" });
    return { handled: false, action: "session-kicked", needsHuman: true, sessionKicked: true, layer };
  }
  const close = page.locator('[data-rn-component="dismiss"], .rn-pc-close-button, .rn-close-btn').first();
  if (await close.count().catch(() => 0)) {
    await close.click({ force: true, timeout: 3_000 }).catch(() => undefined);
    uiAudit("dismiss", { component: layer.component, cls: layer.cls, how: "dismiss-button" });
    await page.waitForTimeout(300);
    return { handled: true, action: "dismiss-button", layer };
  }
  await page.keyboard.press("Escape").catch(() => undefined);
  uiAudit("dismiss", { component: layer.component, cls: layer.cls, how: "escape", danger: hasDanger(layer) });
  await page.waitForTimeout(320);
  return { handled: true, action: "escape", layer };
}

/**
 * 推进导航（**白名单**）：只在调用方显式声明允许时才点主按钮。
 * allow 取值：`start-button`（标题「开始游戏」）、`realm-enter`（州地图「进入」）。
 * 命中 danger 一律拒绝。
 */
export async function advanceNavigation(page, { allow = [] } = {}) {
  if (allow.includes("start-button")) {
    const start = page.locator('[data-rn-component="start-button"], button.rn-start-button').first();
    if (await start.count().catch(() => 0)) {
      await start.click({ force: true, timeout: 6_000 }).catch(() => undefined);
      uiAudit("advance", { target: "start-button" });
      await page.waitForTimeout(600);
      return { ok: true, target: "start-button" };
    }
  }
  if (allow.includes("realm-enter")) {
    const layer = await readTopLayer(page);
    if (layer.hasModal && !hasDanger(layer) && layer.buttons.some((b) => b.kind === "primary")) {
      const enter = page.locator('[data-rn-component="confirm-dialog"] .rn-action-primary, .rn-confirm-dialog .rn-action-primary, .rn-action-primary').first();
      if (await enter.count().catch(() => 0)) {
        await enter.click({ force: true, timeout: 6_000 }).catch(() => undefined);
        uiAudit("advance", { target: "realm-enter", component: layer.component });
        await page.waitForTimeout(800);
        return { ok: true, target: "realm-enter" };
      }
    }
  }
  return { ok: false, reason: "no-allowed-primary" };
}

/**
 * 主 CTA 点击（**语义优先，红色视觉兜底**）。
 *
 * 为什么需要视觉兜底：`--rn-signal` 与 `--rn-danger` 同为 `#cf0032`，颜色无法区分主按钮与危险按钮，
 * 所以颜色只用来**找候选**，最终仍要过：① 不在 ESC 菜单里；② 文案不含风险词；③ 尺寸像 CTA。
 *
 * allow：
 *   - "realm-enter" 州地图「进入」
 *   - "start"       标题「开始游戏」
 *   - "confirm"     通用确认框主按钮
 */
const CTA_RISK = /退出|离开|删除|丢弃|购买|支付|出售|放弃|解散|踢出/;

export async function clickPrimaryCta(page, { allow = [], red = "#cf0032" } = {}) {
  const semantic = [];
  if (allow.includes('start')) semantic.push('[data-rn-component="start-button"]', 'button.rn-start-button', 'button.rn-pc-main-menu-run-btn');
  if (allow.includes("realm-enter")) semantic.push("button.rn-pc-rm-enter", "button.realm-enter");
  if (allow.includes("confirm")) semantic.push('[data-rn-component="confirm-dialog"] .rn-action-primary', ".rn-confirm-dialog .rn-action-primary");
  semantic.push(".rn-action-primary");

  for (const sel of semantic) {
    const loc = page.locator(sel).first();
    if (!(await loc.count().catch(() => 0))) continue;
    const box = await loc.boundingBox().catch(() => null);
    if (!box || box.width < 40) continue;
    const text = await loc.innerText().catch(() => "");
    if (CTA_RISK.test(text)) continue;
    await loc.click({ force: true, timeout: 5_000 }).catch(() => undefined);
    uiAudit("cta", { how: `semantic:${sel}`, text: text.slice(0, 12) });
    await page.waitForTimeout(700);
    return { ok: true, how: `semantic:${sel}` };
  }

  // 视觉兜底：红色大按钮（排除 ESC 菜单 / 风险文案）
  const pick = await page.evaluate((cfg) => {
    const vis = (e) => {
      if (!e) return false;
      const r = e.getBoundingClientRect();
      const s = getComputedStyle(e);
      return r.width > 2 && r.height > 2 && s.display !== "none" && s.visibility !== "hidden";
    };
    const hex = (v) => {
      const m = String(v).match(/\d+/g);
      if (!m) return null;
      return "#" + m.slice(0, 3).map((n) => Number(n).toString(16).padStart(2, "0")).join("");
    };
    const near = (a, b) => {
      if (!a || !b) return false;
      const pa = a.match(/[0-9a-f]{2}/gi);
      const pb = b.match(/[0-9a-f]{2}/gi);
      if (!pa || !pb) return false;
      return pa.every((x, i) => Math.abs(parseInt(x, 16) - parseInt(pb[i], 16)) <= 26);
    };
    const risk = /退出|离开|删除|丢弃|购买|支付|出售|放弃|解散|踢出/;
    const menuRoots = [...document.querySelectorAll('.rn-pc-esc-menu-view, [data-rn-component="confirm-dialog"] .rn-esc-menu')];
    const inMenu = (el) => menuRoots.some((m) => m.contains(el));
    const cands = [];
    for (const b of document.querySelectorAll("button")) {
      if (!vis(b) || b.disabled) continue;
      if (inMenu(b)) continue;
      if (risk.test(b.innerText || "")) continue;
      const cs = getComputedStyle(b);
      const bg = hex(cs.backgroundColor);
      if (!near(bg, cfg.red)) continue;
      const r = b.getBoundingClientRect();
      if (r.width < 120 || r.height < 26) continue;
      cands.push({ el: b, area: r.width * r.height, x: r.left, y: r.top, w: Math.round(r.width), text: (b.innerText || "").trim().slice(0, 12) });
    }
    cands.sort((a, b) => b.area - a.area);
    const top = cands[0];
    if (!top) return null;
    top.el.click();
    return { text: top.text, w: top.w, x: Math.round(top.x), y: Math.round(top.y) };
  }, { red }).catch(() => null);

  if (pick) {
    uiAudit("cta", { how: "visual-red", ...pick });
    await page.waitForTimeout(800);
    return { ok: true, how: "visual-red", ...pick };
  }
  // ③ 视觉兜底：截图 → hy4 → 归一化坐标 → 点击（只在①②都失败时）
  const vision = await askVisionForCta(page, { goal: "找到并点击进入游戏的主按钮" }).catch(() => ({ ok: false }));
  if (vision.ok) {
    await page.mouse.click(vision.x, vision.y).catch(() => undefined);
    uiAudit("cta", { how: "vision", x: vision.x, y: vision.y, label: vision.label, ms: vision.ms });
    await page.waitForTimeout(800);
    return { ok: true, how: "vision", x: vision.x, y: vision.y, label: vision.label };
  }
  return { ok: false, reason: "no-cta", vision: { reason: vision.reason ?? null } };
}

/** 读 hy4 配置（仓库根 .env；已有进程环境变量优先）。 */
function hy4Config() {
  const out = { url: process.env.HY4_URL || "", key: process.env.HY4_KEY || "", model: process.env.HY4_MODEL || "hy4" };
  if (out.url && out.key) return out;
  try {
    const envPath = path.resolve(import.meta.dirname, "../../.env");
    for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (!m) continue;
      const v = m[2].replace(/^["']|["']$/g, "");
      if (m[1] === "HY4_URL" && !out.url) out.url = v;
      if (m[1] === "HY4_KEY" && !out.key) out.key = v;
      if (m[1] === "HY4_MODEL" && !process.env.HY4_MODEL) out.model = v;
    }
  } catch { /* ignore */ }
  return out;
}

const VISION_SYSTEM = [
  "你是游戏 UI 测试助手的视觉定位器。只根据截图判断，不要猜测游戏机制。",
  "任务：找出「能让流程继续进入游戏」的主按钮（例如 开始游戏 / 进入 / 确定 / 继续 / 确认）。",
  "排除：退出、离开、删除、丢弃、购买、支付、取消、放弃、关闭。",
  "只输出一行 JSON，不要任何多余文字：",
  '{"found":true,"x":0.5,"y":0.8,"label":"进入","reason":"短句"}',
  "x/y 是目标按钮**中心**在截图中的归一化坐标（左上 0,0；右下 1,1）。找不到就 {\"found\":false,\"reason\":\"短句\"}。",
].join("\n");

/**
 * 三级兜底的第三级：**截图 → 视觉模型 → 归一化坐标 → 点击**。
 * 只在语义锚点与红色几何都失败时使用；返回 { ok, x, y, label, ms, how:"vision" }。
 */
export async function askVisionForCta(page, { goal = "进入游戏场景", timeoutMs = 45_000 } = {}) {
  const cfg = hy4Config();
  if (!cfg.url || !cfg.key) return { ok: false, reason: "no-hy4-config" };
  const started = Date.now();
  const vp = await page.evaluate(() => { return { w: innerWidth, h: innerHeight }; });
  const buf = await page.screenshot({ type: "jpeg", quality: 70 });
  const b64 = buf.toString("base64");
  const res = await fetch(cfg.url, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${cfg.key}` },
    body: JSON.stringify({
      model: cfg.model, stream: false, max_tokens: 2048, temperature: 0,
      messages: [
        { role: "system", content: VISION_SYSTEM },
        { role: "user", content: [
          { type: "text", text: `目标：${goal}。请给出该主按钮中心点的归一化坐标。` },
          { type: "image_url", image_url: { url: `data:image/jpeg;base64,${b64}` } },
        ] },
      ],
      signal: AbortSignal.timeout(timeoutMs),
    }),
  }).catch((e) => ({ ok: false, err: String(e?.message ?? e).slice(0, 80) }));
  if (!res || res.ok === false) return { ok: false, reason: "request-failed", err: res?.err ?? null, ms: Date.now() - started };
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* ignore */ }
  const content = String(json?.choices?.[0]?.message?.content ?? "");
  const m = content.match(/\{[\s\S]*\}/);
  let plan = null;
  try { plan = m ? JSON.parse(m[0]) : null; } catch { plan = null; }
  const ms = Date.now() - started;
  if (!plan?.found || !Number.isFinite(Number(plan.x)) || !Number.isFinite(Number(plan.y))) {
    uiAudit("vision", { goal, found: false, reason: plan?.reason ?? content.slice(0, 80), ms });
    return { ok: false, reason: "not-found", plan, ms, content: content.slice(0, 120) };
  }
  const x = Math.max(1, Math.min(vp.w - 1, Number(plan.x) * vp.w));
  const y = Math.max(1, Math.min(vp.h - 1, Number(plan.y) * vp.h));
  uiAudit("vision", { goal, found: true, x: Math.round(x), y: Math.round(y), label: plan.label ?? null, ms });
  return { ok: true, x: Math.round(x), y: Math.round(y), label: plan.label ?? null, plan, ms, vp, how: "vision" };
}
