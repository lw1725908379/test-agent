import { PANEL_STATE_KEYS, readPanelState } from "./panel-state.mjs";

/**
 * 车辆 / 车库 / 任务子目标状态读取（在 panel-state 基础上追加）。
 * 契约：返回对象必须包含 VEHICLE_STATE_KEYS 的全部字段；spec 用 assertVehicleStateShape 做形状自检。
 */
export const VEHICLE_STATE_KEYS = [
  ...PANEL_STATE_KEYS,
  "vehicles", "garage", "vehicleUid", "inCar", "subs", "clockLeftH", "terminals",
  "stats", "camera", "hudDrive", "hudKeys", "locName", "realmOpen", "loading", "activeStep",
];

export async function readVehicleState(page, { targetId = "lenny" } = {}) {
  const base = await readPanelState(page, { targetId });
  const extra = await page.evaluate(() => {
    const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const g = window.__game;
    const l = g?.loc;
    const ch = l?.player;
    const interList = l?.interById && typeof l.interById.values === "function" ? [...l.interById.values()] : [];
    return {
      // 提车终端等交互点（运行时读取，避免硬编码坐标与地图版本不一致）
      terminals: interList
        .filter((it) => String(it.id || "").includes("parking"))
        .map((it) => ({
          id: it.id ?? null,
          label: it.label ?? null,
          x: Number.isFinite(it.x) ? +it.x.toFixed(2) : null,
          y: Number.isFinite(it.y) ? +it.y.toFixed(2) : null,
          z: Number.isFinite(it.z) ? +it.z.toFixed(2) : null,
          yOffset: it.yOffset ?? null,
          radius: it.radius ?? it.r ?? null,
        })),
      vehicles: (l?.vehicles ?? []).map((v) => ({
        id: v.id ?? null,
        name: v.def?.name ?? null,
        defId: v.def?.id ?? null,
        uid: v.uid ?? null,
        x: Number.isFinite(v.x) ? +v.x.toFixed(2) : null,
        y: Number.isFinite(v.roadY) ? +(v.roadY + (v.alt ?? 0)).toFixed(2) : null,
        z: Number.isFinite(v.z) ? +v.z.toFixed(2) : null,
        yaw: +(v.yaw ?? 0).toFixed(3),
        hp: Math.round(v.hp ?? 0),
        owner: v.owner ?? null,
        locked: v.locked ?? null,
        doors: (v.def?.seats ?? []).length,
        seats: (v.def?.seats ?? []).length,
        destroyed: !!v.destroyed,
        alt: Number.isFinite(v.alt) ? +v.alt.toFixed(2) : null,
        // 速度上限：topSpeed(v) = (phys.vmax ?? heli.vmax ?? 20) * (1 + bonus.speed * MOD_STEP)
        vmax: Number.isFinite(v.def?.phys?.vmax) ? v.def.phys.vmax
          : (Number.isFinite(v.def?.heli?.vmax) ? v.def.heli.vmax : 20),
        bonusSpeed: Number.isFinite(v.bonus?.speed) ? v.bonus.speed : 0,
        // HUD 口径：hud.ts:2374 maxKmh = max(1, round(topSpeed(v) * 3.6))；MOD_STEP = 0.01（vehicle.ts:224）
        maxKmh: (() => {
          const base = Number.isFinite(v.def?.phys?.vmax) ? v.def.phys.vmax
            : (Number.isFinite(v.def?.heli?.vmax) ? v.def.heli.vmax : 20);
          const bonus = Number.isFinite(v.bonus?.speed) ? v.bonus.speed : 0;
          return Math.max(1, Math.round(base * (1 + bonus * 0.01) * 3.6));
        })(),
        driverIsPlayer: v.driver === ch,
        seat0: (() => {
          const s = v.def?.seats?.[0];
          return s ? { x: s.x ?? null, y: s.y ?? null, z: s.z ?? null, exitX: s.exitX ?? null } : null;
        })(),
      })),
      garage: (g?.p?.vehicles ?? []).map((o) => ({
        uid: o.uid ?? null,
        def: o.def ?? null,
        rental: o.rental === true,
      })),
      vehicleUid: g?.p?.vehicleUid ?? null,
      inCar: !!ch?.vehicle,
      subs: (() => {
        const semantic = [...document.querySelectorAll('[data-rn-component="task-list"] [data-task-id^="guide_sub_"]')].filter((e) => e.getClientRects().length > 0);
        const nodes = semantic.length ? semantic : [...document.querySelectorAll(".hud-quest-row.is-guide.is-sub")];
        return nodes.map((e) => {
          const cls = String(e.className || "");
          return {
            id: e.dataset?.taskId ?? null,
            cls,
            text: tx(e),
            active: cls.includes("is-active"),
            done: cls.includes("is-done"),
          };
        });
      })(),
      clockLeftH: Number.isFinite(g?.clockH) ? +(168 - g.clockH).toFixed(2) : null,
      stats: g?.p?.stats ?? {},
      camera: {
        mode: window.__view?.footCamera?.mode ?? null,
        followVehicle: Boolean(window.__view?.followVehicle),
      },
      hudDrive: (() => {
        const root = document.querySelector(".hud-drive");
        return {
          on: Boolean(root?.classList.contains("on")),
          inCar: Boolean(document.querySelector(".in-car")),
          vname: tx(root?.querySelector(".vname")),
          speed: tx(root?.querySelector(".speed")),
          speedCap: tx(root?.querySelector(".speed-cap")),
          driveHp: tx(root?.querySelector(".drive-hp .dm-val")),
        };
      })(),
      hudKeys: [...document.querySelectorAll(".hud-drive-key")].map((k) => ({
        cap: (k.querySelector("kbd")?.innerText || "").trim(),
        label: (k.querySelector("span")?.innerText || "").trim(),
        active: k.classList.contains("is-active"),
        muted: k.classList.contains("is-muted"),
      })),
      locName: l?.def?.name ?? null,
      realmOpen: (() => {
        const root = document.querySelector('[data-rn-component="realm-map-view"]');
        if (root) return root.hidden !== true && getComputedStyle(root).display !== "none";
        return Boolean(document.querySelector("button.realm-pin"));
      })(),
      loading: (() => {
        const e = document.querySelector('[data-rn-component="loading-screen"]') ?? document.querySelector(".loading-screen");
        return e ? getComputedStyle(e).display !== "none" && e.hidden === false : false;
      })(),
      // 当前任务 step id：按 guide.ts CHAIN 顺序取第一个未完成（等价 activeTutorialStepId，guide.ts:380）
      activeStep: (() => {
        const done = g?.profile?.sys?.guide?.done ?? [];
        const chain = [
          "prison_talk", "prison_spit", "prison_escape", "lenny_talk",
          "unlock_pistol", "rent_and_board", "enter_miami", "become_criminal",
        ];
        return chain.find((id) => !done.includes(id)) ?? null;
      })(),
    };
  });
  return { ...base, ...extra };
}

/** 状态形状自检：缺字段立即失败，避免 undefined 跑到业务断言 */
export function assertVehicleStateShape(state, expect, label = "state") {
  for (const key of VEHICLE_STATE_KEYS) {
    expect(state, `[state-shape] ${label} 缺少字段 ${key}（readVehicleState 契约）`).toHaveProperty(key);
  }
}
