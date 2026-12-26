/**
 * interact-ui：监狱/序章交互的 UI 桥接层。
 *
 * 走位仍复用 interact-walk 的 `--reach-only`（只到点/朝向，不按 E）；
 * 到点后所有“选项/对话”走产品数据 + 可访问性文本：
 *   - 菜单：`readInteraction`（loc.menuOf）→ `actMenu` / 长按键位提示
 *   - 对话：`actMenu(inter:<id>, speak)` → `advanceDialogue` 按答案文本点击
 * 失败时返回 ok:false，由调用方决定回退旧 interact-walk（兼容兜底）。
 */
import { interact } from "./prologue.mjs";
import { interactWithFallback } from "./interact-fallback.mjs";
import { faceTarget, readInteractable } from "./stand.mjs";
import { findStandFor } from "./tp.mjs";
import {
  actMenu,
  advanceDialogue,
  closeTopPanel,
  readActionKey,
  readDialogueUi,
  readInteraction,
} from "./ui-bridge.mjs";

async function reach(page, point, { route = "", args = [] } = {}) {
  const walkArgs = [...args, "--reach-only", ...(route ? [`--route=${route}`] : [])];
  // interact() 走 execFileSync（同步返回结果 JSON），没有 Promise，不能挂 .catch
  let walk = null;
  try {
    walk = interact(point, walkArgs);
  } catch {
    walk = { ok: false, reason: "walk-error" };
  }
  const reachable = Boolean(walk && (walk.inReach === null || walk.prompt));
  if (reachable) return { ok: true, via: "walk", reach: walk };
  const target = await readInteractable(page, point);
  if (!target) return { ok: false, via: "none", reach: walk, reason: "no-target" };
  const tp = await findStandFor(page, target, { dists: [1.2, 1.6, 2.2], requireMenu: false, settleMs: 250 });
  if (!tp.ok) return { ok: false, via: "walk-failed", reach: walk, tp, reason: tp.reason };
  await faceTarget(page, target, { tolerance: 0.08 }).catch(() => null);
  return { ok: true, via: "tp", reach: walk, tp };
}

function chooseOption(menu, prefer = null) {
  const options = (menu?.options ?? []).filter((o) => !o.blocked);
  if (prefer) {
    const hit = options.find((o) => prefer.test(`${o.id} ${o.text}`));
    if (hit) return hit;
  }
  return options[0] ?? null;
}

/**
 * 对话：到点 → 产品菜单选 speak/交谈 → 逐段按答案文本推进，直到 isDone。
 * @returns 与旧 interact 兼容的 { via, ok, opened, prompt, inReach, reason? }
 */
export async function talkUi(page, point, { route = "", args = [], isDone = async () => true, maxOpen = 3, prefer = /speak|交谈|talk/i } = {}) {
  const pos = await reach(page, point, { route, args });
  if (!pos.ok) return { via: pos.via, ok: false, opened: false, reason: pos.reason, reach: pos.reach, tp: pos.tp, prompt: pos.reach?.prompt ?? null, inReach: pos.reach?.inReach ?? null };
  let opened = false;
  let lastMenu = null;
  for (let n = 0; n < maxOpen; n += 1) {
    if (await isDone()) break;
    lastMenu = await readInteraction(page, point);
    const opt = chooseOption(lastMenu, prefer);
    if (!opt) {
      return { via: pos.via, ok: false, opened, reason: `no-option:${(lastMenu?.options ?? []).map((o) => o.id).join("|") || "no-menu"}`, prompt: pos.reach?.prompt ?? null, inReach: pos.reach?.inReach ?? null };
    }
    const act = await actMenu(page, `inter:${point}`, opt.id);
    opened = true;
    for (let i = 0; i < 8; i += 1) {
      const ui = await readDialogueUi(page);
      if (!ui.a11y.open) break;
      await advanceDialogue(page).catch(() => null);
      if (await isDone()) break;
    }
    if (await isDone()) break;
    const ui = await readDialogueUi(page);
    if (ui.a11y.open) await closeTopPanel(page).catch(() => null);
    if (!act?.ok) break;
  }
  const ok = Boolean(await isDone());
  return { via: pos.via, ok, opened, prompt: pos.reach?.prompt ?? null, inReach: pos.reach?.inReach ?? null, menu: lastMenu };
}

/**
 * 单点交互：到点 → 产品菜单选选项 → 执行（actMenu 或长按交互键）→ 等 isDone。
 */
export async function actPointUi(page, point, { route = "", args = [], holdMs = 0, isDone = async () => true, prefer = null } = {}) {
  const pos = await reach(page, point, { route, args });
  if (!pos.ok) return { via: pos.via, ok: false, opened: false, reason: pos.reason, reach: pos.reach, tp: pos.tp, prompt: pos.reach?.prompt ?? null, inReach: pos.reach?.inReach ?? null };
  const menu = await readInteraction(page, point);
  const opt = chooseOption(menu, prefer);
  if (!opt) {
    return { via: pos.via, ok: false, opened: false, reason: `no-option:${(menu?.options ?? []).map((o) => o.id).join("|") || "no-menu"}`, prompt: pos.reach?.prompt ?? null, inReach: pos.reach?.inReach ?? null };
  }
  let action = null;
  if (holdMs > 0) {
    const key = await readActionKey(page, "interact");
    if (key) {
      await page.keyboard.down(key).catch(() => null);
      await page.waitForTimeout(holdMs);
      await page.keyboard.up(key).catch(() => null);
      action = { via: "hold", key, ms: holdMs };
    }
  }
  if (!action) action = { via: "actMenu", ...(await actMenu(page, `inter:${point}`, opt.id)) };
  for (let i = 0; i < 12 && !(await isDone()); i += 1) await page.waitForTimeout(250);
  return { via: pos.via, ok: Boolean(await isDone()), opened: false, action, menu, prompt: pos.reach?.prompt ?? null, inReach: pos.reach?.inReach ?? null };
}

/** UI 优先，失败回退旧 interact-walk（兼容兜底）。 */
export async function talkOrLegacy(page, point, opts = {}) {
  const ui = await talkUi(page, point, opts);
  if (ui.ok) return ui;
  const legacy = await interactWithFallback(page, point, opts);
  return { ...legacy, via: `legacy:${legacy.via}`, ui };
}

export async function actOrLegacy(page, point, opts = {}) {
  const ui = await actPointUi(page, point, opts);
  if (ui.ok) return ui;
  const legacy = await interactWithFallback(page, point, opts);
  return { ...legacy, via: `legacy:${legacy.via}`, ui };
}
