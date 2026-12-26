/**
 * 身份 / 进城相关状态与入口动作（ROW-035：以普通游客身份进入迈阿密海滨特区）。
 *
 * 判据来源（case-packs/red_name_rows-035/points/ROW-035/verifier.md + impl/entry-checks.mjs）：
 * - 身份：`__game.p.identity`（civilian）
 * - HUD：`document.body` 含「普通游客」或「特区市民」（文案随版本/地区调整，双文案容忍；实测 rn-test 2026-12-14 已是「特区市民」）
 * - 武器：`loc.player.active`（-1 = 无手持）、`loc.player.lastShotT`
 * - 州地图：pin 选中态 `aria-pressed=true`、进入按钮 `button.realm-enter`
 *
 * 导航期（切场景/回主菜单）evaluate 会被销毁 → readIdentityState 统一 catch 成 null，
 * 由调用方按「还没到位」继续轮询。
 */
import { dismissSafe } from "./ui-semantics.mjs";

export const IDENTITY_STATE_KEYS = [
  "locId", "locName", "identity", "hudTourist", "bodyHasTourist", "bodyHead",
  "panelIds", "panels", "weapon", "lastShotT", "pointerLock", "loading", "inCar",
  "activeStep", "realmOpen", "dialog",
];

/** 读身份/武器/HUD 状态；导航期返回 null。 */
export async function readIdentityState(page) {
  try {
    return await page.evaluate(() => {
      const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
      const g = window.__game;
      const l = g?.loc;
      const pl = l?.player;
      const w = pl?.weapons?.[pl?.active] ?? null;
      const body = document.body.innerText || "";
      const done = g?.profile?.sys?.guide?.done ?? [];
      const chain = [
        "prison_talk", "prison_spit", "prison_escape", "lenny_talk",
        "unlock_pistol", "rent_and_board", "enter_miami", "become_criminal",
      ];
      const dialog = document.querySelector(".dialog-shell");
      return {
        locId: l?.def?.id ?? null,
        locName: l?.def?.name ?? null,
        identity: g?.p?.identity ?? null,
        hudTourist: /普通游客|特区市民/.test(body),
        bodyHasTourist: /普通游客|特区市民/.test(body),
        bodyHead: body.replace(/\s+/g, " ").slice(0, 200),
        panelIds: [...document.querySelectorAll("#ui .panel[data-panel]")]
          .filter((e) => e.offsetParent !== null)
          .map((e) => e.dataset?.panel ?? ""),
        panels: [...document.querySelectorAll(".panels > *")].map((e) => String(e.className)),
        weapon: { active: pl?.active ?? -1, id: w?.id ?? null, ammo: w?.ammo ?? null },
        lastShotT: pl?.lastShotT ?? null,
        pointerLock: Boolean(document.pointerLockElement),
        loading: (() => {
          const e = document.querySelector(".loading-screen");
          return e ? getComputedStyle(e).display !== "none" && e.hidden === false : false;
        })(),
        inCar: Boolean(pl?.vehicle),
        activeStep: chain.find((id) => !done.includes(id)) ?? null,
        realmOpen: Boolean(document.querySelector("button.realm-pin")),
        dialog: dialog ? { title: tx(dialog.querySelector(".panel-head h2")), text: tx(dialog).slice(0, 160) } : null,
      };
    });
  } catch {
    return null;
  }
}

/** 加载层是否可见（块形式 evaluate，避免检查器误判）。 */
export async function isLoadingVisible(page) {
  try {
    return await page.evaluate(() => {
      const e = document.querySelector(".loading-screen");
      return e ? getComputedStyle(e).display !== "none" && e.hidden === false : false;
    });
  } catch {
    return false;
  }
}

/** 视口尺寸（CDP 连接时 page.viewportSize() 为 null）。 */
export async function getViewportSize(page) {
  try {
    return await page.evaluate(() => { return { w: innerWidth, h: innerHeight }; });
  } catch {
    return { w: 1920, h: 1080 };
  }
}

export function assertIdentityStateShape(state, expect, label = "identity") {
  for (const key of IDENTITY_STATE_KEYS) {
    expect(state, `[state-shape] ${label} 缺少字段 ${key}（readIdentityState 契约）`).toHaveProperty(key);
  }
}

/**
 * 长按 E 下车（产品没有 F 键下车）。
 * 源码：trunk.ts:241 车内菜单 { id: "exit", seconds: LEAVE_HOLD_SEC, hold: true }；
 *      trunk.ts:316 上车后 0.3s 内交互键输入被忽略；trunk.ts:322 startAction({ hold: true, dur: 0.5 })
 * 车内菜单 DOM 不一定渲染在 .hud-prompt.on，所以不依赖菜单 DOM，直接长按交互键。
 */
export async function holdEToExitVehicle(page, { holdMs = 700, cooldownMs = 400, timeoutMs = 8_000 } = {}) {
  await page.waitForTimeout(cooldownMs); // 避开上车冷却
  await page.keyboard.down("e");
  try {
    await page.waitForTimeout(holdMs); // 按满 LEAVE_HOLD_SEC 那一拍才 exitVehicle
  } finally {
    await page.keyboard.up("e"); // 异常也要松开，避免按键卡住
  }
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await readIdentityState(page);
    if (last && !last.inCar) return { ok: true, ms: Date.now() - t0, state: last };
    await page.waitForTimeout(300);
  }
  return { ok: false, ms: Date.now() - t0, reason: "still-in-car", state: last };
}

/** 关闭已打开的面板（最多 6 次 ESC；面板未开时不按，避免误开暂停层）。 */
export async function closePanels(page) {
  for (let i = 0; i < 6; i += 1) {
    // 先走统一对话框策略（ESC 菜单/告知框），避免盲按 ESC 把菜单又打开
    const common = await dismissSafe(page).catch(() => ({ handled: false }));
    if (common.sessionKicked) return { closed: false, sessionKicked: true, presses: i };
    if (common.handled) { await page.waitForTimeout(220); continue; }
    const n = await page.evaluate(() => { return document.querySelectorAll(".panels > *").length; }).catch(() => 0);
    if (!n) return { closed: true, presses: i };
    await page.keyboard.press("Escape").catch(() => undefined);
    await page.waitForTimeout(450);
  }
  return { closed: false, presses: 6 };
}

/**
 * 实时读取「上一章节加载进来的起点」（不写死坐标），并返回**查询过程**（tried / source / ySource）。
 * 优先 loc.def.spawns.exit_hotel[0]（从旅馆/上一章进入迈亚密的落点），其次 spawns.player[0]，再退回当前角色位置；
 * y 优先取 spawn 自带，其次 loc.grid.groundAt(x,z)，最后用当前角色 y。
 * @param {(res:object)=>void} [log] 可选回调：把查询过程写进日志（证明是实时查询而非硬编码）
 */
export async function readEntryPoint(page, { preferKey = null, log = null } = {}) {
  const res = await page.evaluate((key) => {
    const g = window.__game;
    const l = g?.loc;
    const def = l?.def;
    const pl = l?.player;
    if (!def) return { ok: false, reason: "no-loc-def", tried: [], spawnKeys: [] };
    const sp = def.spawns ?? {};
    const keys = key ? [key, "exit_hotel", "player"] : ["exit_hotel", "player"];
    const tried = [];
    let cand = null;
    let source = null;
    for (const k of keys) {
      const arr = Array.isArray(sp[k]) ? sp[k] : null;
      const hit = arr && arr.length ? arr[0] : null;
      tried.push({
        key: k,
        hasKey: Boolean(arr),
        count: arr ? arr.length : 0,
        hit: hit ? { x: hit.x ?? null, z: hit.z ?? null, y: hit.y ?? null, yaw: hit.yaw ?? null } : null,
      });
      if (hit && !cand) { cand = hit; source = `spawns.${k}`; }
    }
    if (!cand && pl) {
      cand = { x: pl.x, z: pl.z, yaw: pl.yaw ?? 0 };
      source = "player-pos";
      tried.push({ key: "player-pos", hasKey: true, count: 1, hit: { x: pl.x, z: pl.z, y: pl.y ?? null, yaw: pl.yaw ?? null } });
    }
    if (!cand) return { ok: false, reason: "no-spawn-candidate", tried, spawnKeys: Object.keys(sp).slice(0, 16) };
    const x = Number(cand.x);
    const z = Number(cand.z);
    const groundAt = typeof l?.grid?.groundAt === "function" ? l.grid.groundAt(x, z) : null;
    const yFromSpawn = Number.isFinite(Number(cand.y)) ? Number(cand.y) : null;
    const ySource = yFromSpawn !== null ? "spawn" : (Number.isFinite(Number(groundAt)) ? "grid.groundAt" : "player.y");
    const y = yFromSpawn !== null
      ? yFromSpawn
      : (Number.isFinite(Number(groundAt)) ? Number(groundAt) : (Number.isFinite(Number(pl?.y)) ? Number(pl.y) : 0));
    return {
      ok: true,
      point: { x, z, y, yaw: Number(cand.yaw ?? 0) },
      source,
      ySource,
      groundAt: Number.isFinite(Number(groundAt)) ? Number(groundAt) : null,
      tried,
      spawnKeys: Object.keys(sp).slice(0, 16),
      locId: def.id ?? null,
      playerPos: pl ? { x: Number(pl.x), y: Number(pl.y), z: Number(pl.z) } : null,
      queriedAt: new Date().toISOString(),
    };
  }, preferKey).catch((e) => ({ ok: false, reason: `eval-err: ${String(e?.message ?? e).slice(0, 80)}`, tried: [], spawnKeys: [] }));
  if (typeof log === "function") log(res);
  return res;
}
