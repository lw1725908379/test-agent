/**
 * ui-menu：新版 ESC 菜单 / 离开游戏确认框 的读写适配（2026-12 界面改版）。
 *
 * 新结构（实测 rn-test / rn-dev-test 同一套）：
 *   - 根容器：`.rn-pc-esc-menu-view`，外层是 `.panel.tone-system.layout-overlay`
 *   - 菜单项：`button.rn-pc-em-item`（红名热度 / 外观定制 / 黑市货源 / 土地所有权 / 队伍 / 帮派 /
 *     邮件 / 玩法指南 / **返回州地图** / 设置 / **退出**）
 *   - 关闭：`button.rn-pc-close-button`（另有 `button.rn-pc-key-hint` 提示 ESC）
 *   - 离开确认：**第二个** `.panel.tone-system.layout-overlay`，按钮 `退出到主菜单` / `ESC 取消`
 *     （不再是旧版 `.dialog-shell`）
 *
 * 旧流程（identity.exitToTitle / menu-checks.openPause）依赖 `.esc-menu`、`.dialog-shell`，
 * 改版后点不到「退出到主菜单」→ 退出到标题超时。本文件提供统一入口，避免各处再写选择器。
 */

const MENU = ".rn-pc-esc-menu-view";
const CLOSE_BTN = ".rn-pc-close-button";
const ITEM = "button.rn-pc-em-item";

export async function readMenuUi(page) {
  return page.evaluate(({ MENU, ITEM, CLOSE_BTN }) => {
    const vis = (e) => {
      if (!e) return false;
      const r = e.getBoundingClientRect();
      const s = getComputedStyle(e);
      return r.width > 2 && r.height > 2 && s.display !== "none" && s.visibility !== "hidden";
    };
    const menu = [...document.querySelectorAll(MENU)].find(vis) ?? null;
    const items = menu ? [...menu.querySelectorAll(ITEM)].map((b) => (b.innerText || "").replace(/\s+/g, " ").trim()).filter(Boolean) : [];
    const leaveBtn = [...document.querySelectorAll("button")].find((b) => vis(b) && /退出到主菜单/.test(b.innerText || "")) ?? null;
    const overlays = [...document.querySelectorAll(".panel.tone-system.layout-overlay")].filter(vis).length;
    return {
      menuOpen: Boolean(menu),
      items,
      closeBtn: Boolean(menu && menu.querySelector(CLOSE_BTN)),
      leaveConfirm: Boolean(leaveBtn),
      overlays,
    };
  }, { MENU, ITEM, CLOSE_BTN }).catch(() => ({ menuOpen: false, items: [], closeBtn: false, leaveConfirm: false, overlays: 0 }));
}

/** 关掉 ESC 菜单（优先点关闭按钮，退化为 ESC）。 */
export async function closeEscMenu(page) {
  const close = page.locator(CLOSE_BTN).first();
  if (await close.count().catch(() => 0)) {
    await close.click({ force: true, timeout: 3_000 }).catch(() => undefined);
  } else {
    await page.keyboard.press("Escape").catch(() => undefined);
  }
  await page.waitForTimeout(320);
  return readMenuUi(page);
}

/** 取消「离开游戏？」确认（ESC 取消；不点「退出到主菜单」）。 */
export async function cancelLeaveConfirm(page) {
  await page.keyboard.press("Escape").catch(() => undefined);
  await page.waitForTimeout(320);
  return readMenuUi(page);
}

/** 打开 ESC 菜单（已开则不按 ESC，避免触发离开确认）。 */
export async function openEscMenu(page) {
  const ui = await readMenuUi(page);
  if (ui.menuOpen) return ui;
  await page.keyboard.press("Escape").catch(() => undefined);
  await page.waitForTimeout(420);
  return readMenuUi(page);
}

/** 点菜单项（按文案，如「返回州地图」「退出」「设置」）。 */
export async function clickEscItem(page, label) {
  await openEscMenu(page);
  const item = page.locator(ITEM, { hasText: label }).first();
  if (!(await item.count().catch(() => 0))) return { ok: false, reason: `item-not-found:${label}` };
  await item.click({ force: true, timeout: 5_000 }).catch(() => undefined);
  await page.waitForTimeout(420);
  return { ok: true, ui: await readMenuUi(page) };
}

/** 确认「退出到主菜单」。 */
export async function confirmLeaveToTitle(page, { timeoutMs = 8_000 } = {}) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const btn = page.locator("button", { hasText: "退出到主菜单" }).first();
    if (await btn.count().catch(() => 0)) {
      await btn.click({ force: true, timeout: 5_000 }).catch(() => undefined);
      return { ok: true, ms: Date.now() - t0 };
    }
    await page.waitForTimeout(300);
  }
  return { ok: false, reason: "leave-confirm-not-found", ms: Date.now() - t0 };
}

/** 把 UI 恢复到「无菜单/无确认框」（探针/用例开始前用）。 */
export async function ensureCleanUi(page) {
  let ui = await readMenuUi(page);
  if (ui.leaveConfirm) ui = await cancelLeaveConfirm(page);
  if (ui.menuOpen) ui = await closeEscMenu(page);
  return ui;
}

/**
 * 统一「常见对话框」处置（**只认产品自有标识，不认文案猜测**）。
 *
 * 顺序即安全等级：
 *   1) 破坏性确认（退出到主菜单 / 放弃 / 删除 / 丢弃）→ **只按 ESC 取消**，绝不确认；
 *   2) ESC 菜单（`.rn-pc-esc-menu-view`）→ 点产品关闭按钮 `.rn-pc-close-button`，没有才 ESC；
 *   3) 普通告知框（知道了 / 不再显示 / 确定 / 关闭）→ 点该按钮关闭；
 *   4) 其它 → 不处理（交给 needs-human）。
 *
 * 返回 { handled, action, ui }；供 clearOcclusion / closePanels / watchdog 共用同一套规则。
 */
export async function dismissCommonDialog(page) {
  const before = await readMenuUi(page);
  if (before.leaveConfirm) {
    await page.keyboard.press("Escape").catch(() => undefined);
    await page.waitForTimeout(320);
    return { handled: true, action: "cancel-destructive-confirm", ui: await readMenuUi(page) };
  }
  if (before.menuOpen) {
    await closeEscMenu(page);
    return { handled: true, action: "close-esc-menu", ui: await readMenuUi(page) };
  }
  // 普通告知框：只在「有 dialog/overlay 且有明确关闭文案」时点，且排除破坏性文案
  const clicked = await page.evaluate(() => {
    const vis = (e) => {
      if (!e) return false;
      const r = e.getBoundingClientRect();
      const s = getComputedStyle(e);
      return r.width > 2 && r.height > 2 && s.display !== "none" && s.visibility !== "hidden";
    };
    const scopes = [...document.querySelectorAll(".dialog-shell, [role=dialog], .panel.tone-system.layout-overlay, #ui .modal")].filter(vis);
    const OK = /^(知道了|知道了！|不再显示|确定|确认|关闭|好的)$/;
    const BAD = /退出|放弃|删除|丢弃|购买|支付|出售/;
    for (const scope of scopes) {
      for (const b of [...scope.querySelectorAll("button")].filter(vis)) {
        const t = (b.innerText || "").replace(/\s+/g, "").trim();
        if (OK.test(t) && !BAD.test(t) && !b.disabled) { b.click(); return t; }
      }
    }
    return null;
  }).catch(() => null);
  if (clicked) {
    await page.waitForTimeout(320);
    return { handled: true, action: `ack:${clicked}`, ui: await readMenuUi(page) };
  }
  return { handled: false, action: "none", ui: before };
}
