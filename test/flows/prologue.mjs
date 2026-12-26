import { execFileSync } from "node:child_process";
import path from "node:path";
import { clearOcclusion } from "./input.mjs";

const ROOT = path.resolve(import.meta.dirname, "../..");
const CDP = Number(process.env.RN_CDP_PORT || process.env.RN_PORT || 9380);
const SLOT = process.env.RN_CASE_GUARD_SLOT || "";

function runCli(script, args = [], timeout = 240_000) {
  const full = [
    path.join(ROOT, "tools/recorder/lumine2", script),
    "--cdp-port=" + CDP,
    ...(SLOT ? ["--slot=" + SLOT] : []),
    ...args,
  ];
  const parse = (text) => {
    const line = String(text || "").trim().split(/\r?\n/).filter(Boolean).pop() || "{}";
    try {
      return JSON.parse(line);
    } catch {
      return { raw: line };
    }
  };
  try {
    return parse(execFileSync(process.execPath, full, { cwd: ROOT, encoding: "utf8", timeout }));
  } catch (error) {
    // reach-only 等模式会用非零退出码表达“不可交互”，stdout 仍是结果 JSON
    const out = String(error.stdout || "");
    if (out.trim()) return parse(out);
    throw error;
  }
}

/** 走位 + 交互 + 对话；返回 interact-walk 的最后一帧 */
export const interact = (point, extra = []) => runCli("interact-walk.mjs", ["--point=" + point, ...extra]);

/** 红名号选择面板推进（乘艇/选州等） */
export const advanceRed = (ms = 60_000, opts = {}) => runCli(
  "advance-red.mjs",
  ["--ms=" + ms, ...(opts.chooseRealm ? ["--choose-realm=" + opts.chooseRealm] : [])],
  ms + 30_000,
);

/** 轨迹走位（真实输入），返回 walk-coach 的最后一帧 */
export const walk = (waypoints, opts = {}) =>
  runCli(
    "walk-coach.mjs",
    [
      "--waypoints=" + waypoints,
      "--stop-radius=" + (opts.stopRadius ?? 1.5),
      "--max-ms=" + (opts.maxMs ?? 150_000),
      ...(opts.map ? ["--map=" + opts.map] : []),
      ...(opts.log ? ["--log=" + opts.log] : []),
      ...(opts.expectY !== undefined ? ["--expect-y=" + opts.expectY] : []),
      ...(opts.yTol !== undefined ? ["--y-tol=" + opts.yTol] : []),
    ],
    (opts.maxMs ?? 150_000) + 30_000
  );

export async function readState(page) {
  return page.evaluate(() => {
    const empty = {
      locId: null, guideDone: [], guideFlags: { kol: 0 },
      stats: { prison_spit: 0, prison_escaped: 0, visit_motel: 0 },
      quest: "", dialog: false, prompt: "",
    };
    try {
      const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
      const g = window.__game?.link?.g ?? window.__game;
      // 统计以服务端玩家快照 g.p.stats 为准；intro 态 g.profile.stats 可能不存在
      const stats = g?.p?.stats ?? g?.profile?.stats ?? {};
      const ch = g?.loc?.player;
      const taskRows = [...document.querySelectorAll('[data-rn-component="task-list"] [data-task-id]')];
      const primaryTask = taskRows.find((e) => e.dataset.taskId === "guide_next")
        ?? taskRows.find((e) => String(e.dataset.taskId || "").startsWith("guide_"))
        ?? taskRows[0]
        ?? null;
      return {
        locId: g?.loc?.def?.id ?? null,
        guideDone: g?.profile?.sys?.guide?.done ?? [],
        guideFlags: { kol: g?.profile?.sys?.guide?.flags?.kol ?? 0 },
        stats: {
          prison_spit: stats.prison_spit ?? 0,
          prison_escaped: stats.prison_escaped ?? 0,
          visit_motel: stats.visit_motel ?? 0,
        },
        pos: ch ? { x: +ch.x.toFixed(2), y: +ch.y.toFixed(2), z: +ch.z.toFixed(2) } : null,
        quest: tx(primaryTask?.querySelector("strong"))
          || (primaryTask?.innerText || "").trim()
          || tx(document.querySelector(".rn-pc-task-row.is-primary, .hud-quest-row.is-primary")),
        dialog: Boolean(document.querySelector('#ui .panel[data-panel="dialogue"], [role="dialog"][aria-label="dialogue"], .talk-answer, .dialog-shell')),
        prompt: tx(document.querySelector('[data-rn-component="interaction-menu"], .rn-pc-interaction-group, .hud-prompt.on')),
      };
    } catch {
      // 主菜单/无 active server 时 g.p 会抛错：返回空状态，由 prepare/场景门禁继续处理
      return empty;
    }
  }).catch(() => ({
    locId: null, guideDone: [], guideFlags: { kol: 0 },
    stats: { prison_spit: 0, prison_escaped: 0, visit_motel: 0 },
    quest: "", dialog: false, prompt: "",
  }));
}

export const hasInter = (page, id) =>
  page.evaluate((pid) => (window.__game?.loc?.def?.inter || []).some((i) => i.id === pid), id);

export const guideComplete = (state) =>
  ["prison_talk", "prison_spit", "prison_escape"].every((id) => (state.guideDone || []).includes(id));

/** 跳过首次入狱的 intake 过场（ prisons-intake-view：跳过/继续） */
async function dismissPrisonIntake(page) {
  for (let i = 0; i < 4; i += 1) {
    const clicked = await page.evaluate(() => {
      const visible = (e) => Boolean(e && e.getClientRects().length && e.offsetParent !== null);
      const root = [...document.querySelectorAll('#ui .panel[data-panel="intake"], [data-rn-component="prison-intake-view"]')]
        .find(visible) ?? null;
      if (!root) return null;
      const btn = [...root.querySelectorAll('button')]
        .filter(visible)
        .find((b) => /跳过/.test((b.innerText || b.textContent || '').trim()))
        ?? [...root.querySelectorAll('button')].filter(visible).at(-1);
      if (!btn) return null;
      const label = (btn.innerText || btn.textContent || '').trim();
      btn.click();
      return label;
    }).catch(() => null);
    if (!clicked) return i;
    await page.waitForTimeout(500);
  }
  return -1;
}

/** 关闭开场 PERSONAL FILE / 入场说明（按 E 最多 3 次） */
export async function closeIntro(page) {
  // 新手首次进入红名号会弹入狱登记过场（intake 面板，不是 .dialog-shell）
  await dismissPrisonIntake(page);
  // 开局/切图后可能有 hintCard（引导提示卡）等 UI 面板：会吞输入（pointer lock 丢失、WASD 不进游戏）。
  // 先用产品面板 API 关掉（allowPromptMenu：站在交互物旁的世界菜单不算遮挡），再处理 .dialog-shell。
  await clearOcclusion(page, { allowPromptMenu: true, maxRounds: 4 }).catch(() => null);
  await dismissPrisonIntake(page);
  for (let i = 0; i < 3; i += 1) {
    const open = await page.evaluate(() => Boolean([...document.querySelectorAll(".dialog-shell")].find((e) => e.offsetParent)));
    if (!open) return;
    await page.keyboard.press("e").catch(() => {});
    await page.waitForTimeout(1_200);
  }
}

export async function readDialog(page) {
  return page.evaluate(() => {
    const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const shell = document.querySelector(".dialog-shell");
    const visible = Boolean(shell) && getComputedStyle(shell).display !== "none";
    return {
      visible,
      text: tx(shell).slice(0, 160),
      buttons: [...document.querySelectorAll(".dialog-shell button")].map(tx).slice(0, 8),
    };
  });
}

/** 点对话框主按钮：btn-primary → 红色按钮 → 最后一个 */
export async function clickPrimary(page) {
  return page.evaluate(() => {
    const shell = document.querySelector(".dialog-shell");
    if (!shell) return null;
    const btns = [...shell.querySelectorAll("button")];
    const isRed = (b) => {
      const m = getComputedStyle(b).backgroundColor.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
      return Boolean(m) && Number(m[1]) > 170 && Number(m[2]) < 90 && Number(m[3]) < 110;
    };
    const btn = shell.querySelector("button.btn-primary") || btns.find(isRed) || btns[btns.length - 1];
    if (!btn) return null;
    const label = (btn.innerText || btn.textContent || "").trim();
    btn.click();
    return label;
  });
}

/** 反复按 E / 点主按钮，推进快艇、码头、选州、突围确认 */
export async function advanceDialogs(page, rounds = 4) {
  const clicked = [];
  for (let i = 0; i < rounds; i += 1) {
    let dialog = await readDialog(page);
    if (!dialog.visible) {
      await page.keyboard.press("e").catch(() => {});
      await page.waitForTimeout(700);
      dialog = await readDialog(page);
    }
    if (!dialog.visible) break;
    const label = await clickPrimary(page);
    if (!label) break;
    clicked.push(label);
    await page.waitForTimeout(1_200);
  }
  return clicked;
}

export async function waitForLoc(page, locId, timeoutMs = 60_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    await page.waitForTimeout(1_500);
    const state = await readState(page);
    if (state.locId === locId) return state;
  }
  return readState(page);
}
