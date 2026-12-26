/**
 * dialogue：对话的**产品数据优先读取层**（DOM 仅兜底）。
 *
 * 产品事实（2026-12-11 实机核对）：
 *   - 打开对话：`loc.interact(player, inter, "speak")` → `g.bus.emit("openPanel", {panel:"dialogue", args})`；
 *   - `args` 即 `TalkData`：`{ name, script?: TalkNode, shop?, panel? }`，
 *     `TalkNode = { npc, answers:[{ text, next? }] }`，整棵对话树都在里面；
 *   - 面板渲染在 `#ui .panel[data-panel="dialogue"]`，当前显示到哪一句只能从 DOM 读
 *     （`.rn-pc-dlg-name` / `.rn-pc-dlg-phrase` / `button.rn-pc-dlg-answer`）。
 *
 * 因此：说话人、对话树、菜单选项用产品数据；只有“当前行/当前选项选中态”读 DOM，
 * 且读到的行会跟产品树里的 npc 文案交叉校验，UI 改版时能快速定位是“没读到”而不是静默通过。
 */

/** 安装 openPanel 监听（幂等）；返回是否可用。 */
export async function installDialogueHook(page) {
  return page.evaluate(() => {
    window.__rnDialogueEvents ??= [];
    const bus = window.__game?.bus;
    if (!bus?.on) return false;
    if (window.__rnDialogueHooked) return true;
    window.__rnDialogueHooked = true;
    bus.on("openPanel", (event) => {
      if (event?.panel === "dialogue") window.__rnDialogueEvents.push({ at: Date.now(), args: event.args ?? null });
    });
    return true;
  }).catch(() => false);
}

/** 用产品权威入口打开对话（不是点 DOM 按钮）：`ctl.interact` → 服务端生成剧本并登记 conversation。
 *  联机下不要用 `loc.interact`：它只本地开面板，`talk.outcome` 会被转发到服务端但没有会话，结局不生效。
 */
export async function openDialogue(page, targetId = "lenny", option = "speak") {
  return page.evaluate(({ id, opt }) => {
    const g = window.__game;
    const l = g?.loc;
    const p = l?.player;
    const it = l?.getInter?.(id) ?? null;
    if (!l || !p || !it) return { ok: false, reason: "no-scene-or-inter" };
    const menu = l.menuOf?.(p, it) ?? null;
    const options = (menu?.options ?? []).map((o) => String(o.id ?? ""));
    if (!options.includes(opt)) return { ok: false, reason: `option-missing:${options.join(",")}` };
    const ret = g.act("ctl.interact", { menu: `inter:${id}`, option: opt });
    return { ok: true, ret, options, via: "ctl.interact" };
  }, { id: targetId, opt: option }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
}

/** 读对话：产品 args（说话人/整棵对话树）+ DOM 当前行与选项。 */
export async function readDialogue(page) {
  const dom = await page.evaluate(() => {
    const panel = document.querySelector('#ui .panel[data-panel="dialogue"]');
    const visible = (e) => Boolean(e && e.offsetParent !== null);
    const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const answers = [...document.querySelectorAll('#ui .panel[data-panel="dialogue"] button.rn-pc-dlg-answer')];
    return {
      open: Boolean(panel && visible(panel)),
      speaker: tx(panel?.querySelector(".rn-pc-dlg-name")).replace(/[：:]\s*$/, ""),
      line: tx(panel?.querySelector(".rn-pc-dlg-phrase")) || tx(panel?.querySelector(".rn-pc-dlg-line")),
      title: tx(panel?.querySelector(".rn-pc-dlg-answer-title-text")),
      answers: answers.map((b) => ({
        text: tx(b.querySelector(".rn-pc-dlg-answer-text")) || tx(b),
        selected: b.dataset?.selected === "true" || b.getAttribute("aria-selected") === "true",
      })),
    };
  }).catch(() => null);

  const product = await page.evaluate(() => {
    const args = (window.__rnDialogueEvents || []).at(-1)?.args ?? null;
    const nodes = [];
    const walk = (node) => {
      if (!node) return;
      if (node.npc) {
        nodes.push({
          npc: String(node.npc),
          answers: (node.answers || []).map((a) => String(a.text ?? "")),
        });
      }
      for (const a of node.answers || []) if (a.next) walk(a.next);
    };
    walk(args?.script);
    return {
      name: args?.name ?? null,
      shop: args?.shop ?? null,
      hasPanel: Boolean(args?.panel),
      nodes,
      npcs: nodes.map((n) => n.npc),
    };
  }).catch(() => null);

  const line = dom?.line || "";
  const lineInTree = Boolean(line) && Boolean(product?.npcs?.some((npc) => npc === line || line.includes(npc) || npc.includes(line)));
  return { dom, product, lineInTree };
}

/** 逐段推进：每按一次 E 读一次；返回段落数组。 */
export async function advanceDialogue(page, { rounds = 5, waitMs = 1_100 } = {}) {
  const segments = [];
  for (let i = 1; i <= rounds; i += 1) {
    await page.keyboard.press("e");
    await page.waitForTimeout(waitMs);
    const state = await readDialogue(page);
    segments.push({ i, ...state });
    if (!state.dom?.open && !state.dom?.answers?.length) break;
  }
  return segments;
}
