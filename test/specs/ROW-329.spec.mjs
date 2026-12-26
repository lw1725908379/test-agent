/**
 * ROW-329 RN-1127-0540~0542｜同时点击同一容器 / 距离改变后占用释放 / 同一已揭示物品只有一份入库
 *
 * 一句话目的：用产品已有能力在**同联机城市分片**拉起第二真人账号 B（隔离浏览器 context），与 A 站到同一容器前，
 * 用真实 E 输入与产品命令复现三行业务，逐行硬断言产品权威态：
 *   ① 0540 同时按 E：两端并发 claimLoot → 公共 inter 快照 data.busyBy 只出现一个 ownerId，另一端菜单 blocked=
 *      「容器正被其他人搜索」（`core/systems/city/lootSession.ts:135-162`、`studioLootRules.ts:1739,1819`、
 *      `net/host.ts:886-912`）；
 *   ② 0541 距离改变后占用释放：持有者用产品合法落点 TP 离开 keep/交互半径 → `lootSession.ts:112-127 current()`
 *      清 owner（`core/world/actionInterrupt.ts` search 打断位、`city/index.ts:1189 cancel:releaseLoot`）→ busyBy 归零 →
 *      另一端按 E 可 claimLoot 并逐件揭示（`studioLootRules.ts:2062-2068`、`city/index.ts:819-1029`）；
 *   ③ 0542 同一已揭示物品只有一份入库：两端并发发 `player.transfer`（UI 双击格子的同一产品命令），
 *      `core/systems/boxes.ts:76-98 reachBox` 要求 ch.box===city:<id>，`core/systems/boxCommands.ts:61-144`
 *      权威单命令校验 expected→addToBag→removeStackAmount 原子移出 → 只有一端背包增加、无复制。
 *
 * 全 skip 零容忍：不再用「单账号无法覆盖双端」占位 skip。前置自主构造：
 *   - `provisionSecondPartyAccount`（`flows/g5-dev-g5-12.mjs:339-452`：账号池换 token → 隔离 context 注 session →
 *     `enterScene` 产品 travel.go）；产品 `party.invite` 在主城被 `LOBBY_SQUAD_LOCKED`(40101) 拒绝
 *     （`net/party.ts:194-198,579-583`、`net/gen/errors.gen.ts:213`），故 A 先回火烈鸟礁、B 在安全地点组队，
 *     B 用 `party.auto{key:enterCity,value:true}` 自动随队（`net/party.ts:536-537,741-745`、UI `settingsView.ts:162-170`），
 *     两端按产品 `scene.quit`→州地图→`travel.go{id:roam}`（`realmClient.ts:1484-1495` → `route.enter`；
 *     `:2143-2151 waitForGroupSeat`）进同一分片（`server/gateway.ts:285-309 pickCityZone` 队友亲和、
 *     `:117-131 onExecuteEnterCity` forceTravel；`net/party.ts:749-787 proposeEnterCity` 为城内整队分支）；
 *   - GM `switchIdentity(criminal)`（`backend/remote/gm.ts:303`）+ `prepareCityLootStand`/`tpToPoint`（`start.mjs:388-426`）
 *     构造身份与站位，`tpAwayFromTarget` 构造距离改变；操作前后记基线，finally 恢复身份/锁血/小队并关闭 B context。
 *
 * 业务流：S0 联机 roam → S1 第二账号与同城分片 → S2 双端同容器站位 → S3 0540 竞争占用 →
 *   S4 0541 离距释放并重新搜刮 → S5 0542 并发取同一件 → Z 恢复 → 硬断言/证据完整性。
 * 证据清单（assert.json evidence.screenshots）：00-env-roam.png、01-b-roam.png、02-a-race.png、03-b-busy.png、
 *   04-b-reclaim.png、05-unique-item.png、99-restored.png（全部 >1KB，由 shot() 回读字节校验）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { closeAllVisiblePanels, readSoloState } from "../flows/b09-dev-b09-06.mjs";
import { readOnlineProbeContext } from "../flows/g5-dev-g5-15.mjs";
import { provisionSecondPartyAccount, readPartyState, leavePartyViaApi } from "../flows/g5-dev-g5-12.mjs";
import { readSessionToken, readGameSession, realmApiCall } from "../flows/session.mjs";
import { enterScene, ensureMap } from "../flows/scene.mjs";
import { leaveScene, travelGo } from "../flows/travel.mjs";
import { pollUntil } from "../flows/poll.mjs";
import {
  listCityLootTargets, prepareCityLootStand, pressInteractE, readLootMenu, menuUnavailable, tpAwayFromTarget,
} from "../flows/loot-interact.mjs";
import { readLootState, dispatch } from "../flows/loot-state.mjs";
import { gmIdentity } from "../flows/gm.mjs";
import { restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";

const CASE_ID = "ROW-329";
const ROWS = ["RN-1127-0540", "RN-1127-0541", "RN-1127-0542"];
const SCENE_ID = "roam";
const SHOT_NAMES = [
  "00-env-roam.png", "01-b-roam.png", "02-a-race.png", "03-b-busy.png",
  "04-b-reclaim.png", "05-unique-item.png", "99-restored.png",
];

const steps = [];
const shots = [];
const summary = {
  wi: "DEV-G5-19", caseId: CASE_ID, scene: SCENE_ID, rows: {}, setup: {}, observed: {}, cleanup: null,
  gm: [], limitations: [], legacyCsvDiff: [
    "RN-1127-0541 旧 CSV 标题「距离改变后占用释放」而步骤写「A 在搜索中收到 B 的伤害」：当前源码 search 动作基础打断位含 INTERRUPT.Damage（actionInterrupt.ts LAND_CHANNEL=LAND_STATE|INTERRUPT.Damage；combat.ts:596；lootSession.ts:255-280 interruptByHit），且 usable() 要求 inLootSessionReach+keep 半径（lootSession.ts:102-108、studioLootKeepCheck）→ 受击/离距两条路径都释放占用；本次按标题用产品合法落点 TP 构造离距，保留源码证据。",
  ],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: ROWS,
      name: "RN-1127-0540~0542｜同时点击同一容器 / 距离改变后占用释放 / 同一已揭示物品只有一份入库",
      module: "存档与联机", wi: "DEV-G5-19",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
      summary,
    }, null, 2));
  } catch { /* ignore */ }
};
const attachSteps = async (testInfo) => {
  await testInfo.attach("steps", {
    body: Buffer.from(JSON.stringify({ steps, summary, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2)),
    contentType: "application/json",
  }).catch(() => undefined);
};
const log = (...a) => console.log(new Date().toISOString(), "[chain]", ...a);
const addStep = (testInfo, name, status, message) => {
  name = humanStepName(name);
  message = humanStepMessage(message);
  steps.push({ name, status, message, durationMs: null });
  log(`步骤 ${steps.length} ${status} ${name} | ${message}`);
  saveResult(testInfo);
};
const markExecuted = (testInfo, id, observed) => {
  summary.rows[id] = { status: "executed", observed };
  addStep(testInfo, `${id} 行业务执行`, "passed", `双端实测：${JSON.stringify(observed).slice(0, 420)}`);
};
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 2; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(220);
  }
  const rec = { name, label, path: file, size };
  const idx = shots.findIndex((s) => s.name === name);
  if (idx >= 0) shots[idx] = rec; else shots.push(rec);
  if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return rec;
};
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const countOf = (state, itemId) => (state?.bag?.slots ?? []).reduce((n, s) => n + (s && s.id === itemId ? Number(s.n) || 0 : 0), 0);

/** 读联机权威态：角色 id/身份、同场真人、容器 busyBy、动作、mirrorBox 与背包。 */
const readRaceState = (page, containerId = null) => page.evaluate((id) => {
  const root = window.__game ?? null;
  const g = root?.link?.g ?? root;
  const loc = g?.loc ?? root?.loc ?? null;
  const ch = loc?.player ?? null;
  if (!g || !loc || !ch) return { ok: false, reason: "no-scene" };
  const players = (Array.isArray(loc.chars) ? loc.chars : []).filter((c) => c && c.kind === "player");
  const it = id && typeof loc.getInter === "function" ? loc.getInter(id) : null;
  const data = it?.data ?? {};
  const box = root?.mirrorBox ?? g?.mirrorBox ?? null;
  const p = g?.p ?? root?.p ?? null;
  return {
    ok: true,
    remote: Boolean(g.remote), hosted: Boolean(g.hosted), locId: loc.def?.id ?? null,
    openid: String(g.realm?.openid ?? root?.openid ?? ""),
    identity: p?.identity ?? null,
    charId: Number(ch.id),
    playerIds: players.map((c) => Number(c.id)).sort((a, b) => a - b),
    otherPlayers: players.filter((c) => c !== ch).length,
    action: ch.action ? { kind: ch.action.kind ?? null, itId: ch.action.it?.id ?? null } : null,
    box: ch.box ?? null,
    inter: it ? {
      id: String(it.id), kind: String(it.kind ?? ""),
      busyBy: typeof data.busyBy === "number" && Number.isFinite(data.busyBy) ? data.busyBy : null,
      opened: data.opened === true, looted: data.looted === true,
      hidden: it.hidden === true, enabled: it.enabled !== false,
    } : null,
    mirror: box ? {
      key: box.key ?? null, pending: Number(box.pending ?? 0),
      slots: (box.inv?.slots ?? []).map((s) => (s ? { id: s.id, n: Number(s.n) || 0 } : null)),
    } : null,
    bag: { slots: (p?.inv?.slots ?? []).map((s) => (s ? { id: s.id, n: Number(s.n) || 0 } : null)) },
  };
}, containerId).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));

/** 取容器内某格完整 stack（作为 player.transfer 的 expected，与 UI 双击同一命令参数）。 */
const readBoxStack = (page, slot) => page.evaluate((index) => {
  const box = window.__game?.mirrorBox ?? window.__game?.link?.g?.mirrorBox ?? null;
  return box?.inv?.slots?.[index] ? { ...box.inv.slots[index] } : null;
}, slot).catch(() => null);

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-329｜多人争抢容器与物品归属", () => {
  test("RN-1127-0540~0542｜同时点击同一容器 / 距离改变后占用释放 / 同一已揭示物品只有一份入库", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page, browser } = game;
    saveResult(testInfo);
    const obs = { env: null, b: null, setup: null, candidate: null, race: null, release: null, reclaim: null, unique: null, cleanup: null, error: null };
    summary.observed = obs;
    let pageB = null;
    let closeB = null;
    let tokenA = null;
    let tokenB = null;
    let realmA = "3";
    let epochA = 4;
    let guardA = null;
    let guardB = null;
    let identityA = null;
    let identityB = null;
    let partyId = null;

    try {
      await test.step("S0 联机迈阿密前置", async () => {
        const init = await initTestEnv(page, SCENE_ID, { force: false, ensureOnFoot: true, testInfo, why: CASE_ID });
        if (!init.ok) throw new Error(`前置失败（scene）：initTestEnv(${SCENE_ID}) 未就绪（${init.reason ?? "unknown"}）`);
        await closeIntro(page).catch(() => undefined);
        const ub = await ensureInput(page, { timeoutMs: 5_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        if (!ub.ok) throw new Error(`前置失败（input）：ensureInput ${ub.reason ?? "unknown"}`);
        const ctx = await readOnlineProbeContext(page);
        if (!ctx.ok || ctx.remote !== true || ctx.locId !== SCENE_ID) {
          throw new Error(`前置失败（scene）：非联机 ${SCENE_ID}（locId=${ctx.locId ?? "无"} remote=${ctx.remote ?? "无"}）`);
        }
        tokenA = await readSessionToken(page).catch(() => null);
        const sessA = await readGameSession(page).catch(() => null);
        realmA = String(sessA?.realm ?? realmA);
        epochA = Number(sessA?.epoch ?? epochA) || epochA;
        obs.env = { ready: true, remote: ctx.remote === true, locId: ctx.locId, openid: ctx.openid ?? null, realm: realmA, epoch: epochA };
        await shot(page, testInfo, "00-env-roam.png", "联机迈阿密城内现场（A 端，双号容器争抢前置）");
        addStep(testInfo, "S0 联机迈阿密前置", "passed", `场景=${ctx.locId}(${ctx.locName ?? ""}) 联机=${ctx.remote} 身份=${ctx.identity ?? "无"} 同场其他玩家=${ctx.otherPlayers ?? "?"} 州服=${realmA}/${epochA}`);
      });

      await test.step("S1 第二真人账号与同城分片构造", async () => {
        const safeA = await enterScene(page, "motel", { force: true, realm: realmA, epoch: epochA, why: `${CASE_ID}:A-safe` });
        if (!safeA.ok) throw new Error(`前置失败（scene）：A 端回火烈鸟礁组队失败（${safeA.reason ?? "unknown"}）`);
        const b = await provisionSecondPartyAccount(browser, {
          excludeOpenids: [obs.env?.openid].filter(Boolean), realm: realmA, epoch: epochA, locId: "motel", why: CASE_ID,
        });
        if (!b.ok) throw new Error(`前置失败（state）：第二真人账号拉起失败（${b.reason ?? "unknown"}；attempts=${JSON.stringify(b.attempts ?? [])}）`);
        pageB = b.page;
        tokenB = b.token ?? null;
        closeB = b.close;
        const inv = await realmApiCall(page, { token: tokenA, action: "party.invite", realm: realmA, epoch: epochA, payload: { target_openid: b.openid } });
        if (!(inv?.ok === true && (inv.code === 0 || inv.code === null))) {
          throw new Error(`前置失败（state）：A 端 party.invite 未成功（code=${inv?.code ?? "无"} message=${inv?.message ?? "无"}）`);
        }
        const waitInv = await pollUntil(() => readPartyState(pageB),
          (s) => s.ok === true && Boolean(s.invite?.partyId) && s.invite?.fromOpenId === obs.env?.openid,
          { timeoutMs: 15_000, pollMs: 250, label: `${CASE_ID}:B-invite`, log: false });
        partyId = waitInv.value?.invite?.partyId ?? (await readPartyState(pageB)).invite?.partyId ?? null;
        if (!partyId) throw new Error(`前置失败（state）：B 端未收到 A 的小队邀请（invite=${JSON.stringify(waitInv.last?.invite ?? null)}）`);
        const accepted = await pageB.evaluate(async (id) => {
          const g = window.__game?.link?.g ?? window.__game ?? null;
          const social = g?.backend?.social ?? null;
          if (typeof social?.acceptPartyInvite !== "function") return { ok: false, reason: "no-accept-party-invite" };
          try {
            const res = await social.acceptPartyInvite(id);
            return { ok: res?.ok === true, reason: res?.ok === true ? null : String(res?.error ?? "accept-failed") };
          } catch (e) { return { ok: false, reason: String(e?.message ?? e).slice(0, 140) }; }
        }, partyId).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        if (!accepted.ok) throw new Error(`前置失败（state）：B 端产品 acceptPartyInvite 未成功（${accepted.reason ?? "unknown"}）`);
        const predJoined = (s) => s.ok === true && Boolean(s.partyId) && s.memberCount === 2;
        const [joinedA, joinedB] = await Promise.all([
          pollUntil(() => readPartyState(page), predJoined, { timeoutMs: 15_000, pollMs: 250, label: `${CASE_ID}:A-joined`, log: false }),
          pollUntil(() => readPartyState(pageB), (s) => predJoined(s) && !s.invite, { timeoutMs: 15_000, pollMs: 250, label: `${CASE_ID}:B-joined`, log: false }),
        ]);
        if (!joinedA.ok || !joinedB.ok) throw new Error(`前置失败（state）：两端 2 人队未同步（A=${joinedA.last?.partyId ?? "无"} B=${joinedB.last?.partyId ?? "无"}）`);
        const autoB = await dispatch(pageB, "party.auto", { key: "enterCity", value: true });
        const quitA = await leaveScene(page, { timeoutMs: 30_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 100) }));
        const quitB = await leaveScene(pageB, { timeoutMs: 30_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 100) }));
        const [mapA, mapB] = await Promise.all([
          ensureMap(page, { realm: realmA, epoch: epochA }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 100) })),
          ensureMap(pageB, { realm: realmA, epoch: epochA }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 100) })),
        ]);
        const goA = await travelGo(page, SCENE_ID, { timeoutMs: 90_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 100) }));
        const goB = await travelGo(pageB, SCENE_ID, { timeoutMs: 90_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 100) }));
        log("组队进城", JSON.stringify({ autoB: autoB?.sent === true, quitA: quitA.ok, quitB: quitB.ok, mapA: mapA.ok, mapB: mapB.ok, goA: goA.ok, goB: goB.ok }));
        const converged = await pollUntil(async () => ({ a: await readRaceState(page, null), b: await readRaceState(pageB, null) }),
          (s) => s.a.ok && s.a.locId === SCENE_ID && s.b.ok && s.b.locId === SCENE_ID
            && JSON.stringify(s.a.playerIds) === JSON.stringify(s.b.playerIds) && s.a.playerIds.length >= 2,
          { timeoutMs: 120_000, pollMs: 500, label: `${CASE_ID}:group-city`, log: false });
        const stA = await readRaceState(page, null);
        const stB = await readRaceState(pageB, null);
        obs.b = {
          ok: true, accountId: b.accountId ?? null, name: b.name ?? null, openid: b.openid ?? null,
          realm: b.realm ?? realmA, epoch: b.epoch ?? epochA, charId: stB.charId,
          playerIdsA: stA.playerIds, playerIdsB: stB.playerIds,
          sameRoom: JSON.stringify(stA.playerIds) === JSON.stringify(stB.playerIds) && stA.playerIds.length >= 2,
          converge: {
            inviteCode: inv?.code ?? null, partyId, accept: accepted.ok, autoEnterCity: autoB?.sent === true,
            quitA: quitA.ok, quitB: quitB.ok, mapA: mapA.ok, mapB: mapB.ok,
            goA: goA.ok, goB: goB.ok, groupConverged: converged.ok,
            lastA: converged.last?.a?.locId ?? null, lastB: converged.last?.b?.locId ?? null,
            reason: converged.reason ?? goB.reason ?? goA.reason ?? null,
          },
        };
        log("同城分片结果", JSON.stringify({ sameRoom: obs.b.sameRoom, converge: obs.b.converge }));
        if (!stB.ok || stB.remote !== true || stB.locId !== SCENE_ID) throw new Error(`B 端未就绪（${JSON.stringify(stB).slice(0, 220)}）`);
        if (!obs.b.sameRoom) throw new Error(`A/B 未汇聚同一城市分片（A=${JSON.stringify(stA.playerIds)} B=${JSON.stringify(stB.playerIds)}）`);
        await shot(pageB, testInfo, "01-b-roam.png", "第二真人账号 B：同一联机迈阿密分片现场");
        addStep(testInfo, "S1 第二真人账号与同城分片", "passed", `B账号=${b.accountId}（${b.name ?? ""}） 联机=${stB.remote} 场景=${stB.locId} A角色=${stA.charId} B角色=${stB.charId} 同分片=${obs.b.sameRoom} 真人角色=${JSON.stringify(obs.b.playerIdsA)}`);

        identityA = stA.identity ?? null;
        identityB = stB.identity ?? null;
        guardA = await beginGodGuard(page, { why: CASE_ID }).catch(() => null);
        guardB = await beginGodGuard(pageB, { why: `${CASE_ID}:B` }).catch(() => null);
        const idA = await gmIdentity(page, "criminal").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        const idB = await gmIdentity(pageB, "criminal").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        const criminalA = await pollUntil(() => readRaceState(page), (s) => s.identity === "criminal", { timeoutMs: 8_000, pollMs: 200, label: `${CASE_ID}:A-criminal`, log: false });
        const criminalB = await pollUntil(() => readRaceState(pageB), (s) => s.identity === "criminal", { timeoutMs: 8_000, pollMs: 200, label: `${CASE_ID}:B-criminal`, log: false });
        summary.gm.push({ action: "GM switchIdentity(criminal) 双端 + beginGodGuard（setup）", ok: criminalA.ok && criminalB.ok, before: [identityA, identityB], guards: [guardA?.ok ?? null, guardB?.ok ?? null] });
        obs.setup = { identityA: criminalA.value?.identity ?? null, identityB: criminalB.value?.identity ?? null, idA: idA?.ok ?? null, idB: idB?.ok ?? null };
        if (!criminalA.ok || !criminalB.ok) throw new Error(`双端红名身份构造失败（A=${criminalA.value?.identity} B=${criminalB.value?.identity}）`);
      });

      let chosen = null;
      let key = null;
      await test.step("S2 双端同一容器站位", async () => {
        const targets = await listCityLootTargets(page, ["city_container"]);
        const candidates = (Array.isArray(targets) ? targets : []).filter((t) => t.enabled && !t.hidden && !t.looted && !t.opened && !t.broken).slice(0, 8);
        let standA = null;
        let standB = null;
        for (const t of candidates) {
          standA = await prepareCityLootStand(page, t, { distance: 1.2, requireMenu: true, timeoutMs: 6_000 });
          if (!standA.ok) continue;
          standB = await prepareCityLootStand(pageB, t, { distance: 1.6, requireMenu: true, timeoutMs: 6_000 });
          if (!standB.ok) continue;
          const menuA = await readLootMenu(page, t.id);
          const menuB = await readLootMenu(pageB, t.id);
          if (menuUnavailable(menuA) || menuUnavailable(menuB)) continue;
          chosen = t;
          obs.candidate = {
            id: String(t.id), blueprintId: t.blueprintId ?? null, x: t.x, z: t.z,
            standA: { ok: standA.ok, reason: standA.reason ?? null, reach: standA.reach?.inReach ?? null },
            standB: { ok: standB.ok, reason: standB.reason ?? null, reach: standB.reach?.inReach ?? null },
            menuA: (menuA.options ?? []).map((o) => ({ id: o.id, text: o.text, blocked: o.blocked ?? null })),
            menuB: (menuB.options ?? []).map((o) => ({ id: o.id, text: o.text, blocked: o.blocked ?? null })),
          };
          break;
        }
        if (!chosen) throw new Error(`前置失败（state）：无双端均可交互的未开容器（候选=${candidates.length}）`);
        key = `city:${chosen.id}`;
        addStep(testInfo, "S2 双端同一容器站位", "passed", `容器=${chosen.id} 蓝图=${chosen.blueprintId ?? "无"} A站位=${standA?.stand?.x ?? "?"},${standA?.stand?.z ?? "?"} B站位=${standB?.stand?.x ?? "?"},${standB?.stand?.z ?? "?"} A菜单=${JSON.stringify(obs.candidate.menuA)} B菜单=${JSON.stringify(obs.candidate.menuB)}`);
      });

      await test.step("S3 0540 双端同时按 E 争抢占用", async () => {
        const beforeA = await readRaceState(page, chosen.id);
        const beforeB = await readRaceState(pageB, chosen.id);
        obs.race = { key, aId: beforeA.charId, bId: beforeB.charId, busyBy: null, ownerId: null, singleWinner: false, busyText: null, samples: [] };
        const capture = (s) => {
          if (!s) return;
          const busyBy = isNum(s.a.inter?.busyBy) ? s.a.inter.busyBy : (isNum(s.b.inter?.busyBy) ? s.b.inter.busyBy : null);
          const ownedA = Boolean((s.a.action && s.a.action.itId === chosen.id) || s.a.mirror?.key === key);
          const ownedB = Boolean((s.b.action && s.b.action.itId === chosen.id) || s.b.mirror?.key === key);
          obs.race.samples.push({ busyBy, busyA: s.a.inter?.busyBy ?? null, busyB: s.b.inter?.busyBy ?? null, ownedA, ownedB, actionA: s.a.action?.kind ?? null, actionB: s.b.action?.kind ?? null });
        };
        await Promise.all([
          pressInteractE(page, { reason: `${CASE_ID}:A` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) })),
          pressInteractE(pageB, { reason: `${CASE_ID}:B` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) })),
        ]);
        const hit = await pollUntil(async () => ({ a: await readRaceState(page, chosen.id), b: await readRaceState(pageB, chosen.id) }),
          (s) => isNum(s.a.inter?.busyBy) || isNum(s.b.inter?.busyBy) || s.a.mirror?.key === key || s.b.mirror?.key === key,
          { timeoutMs: 10_000, pollMs: 80, label: `${CASE_ID}:race-hit`, log: false, onSample: (s) => { if (obs.race.samples.length < 8) capture(s); } });
        capture(hit.value ?? hit.last);
        const sample = [...obs.race.samples].reverse().find((s) => isNum(s.busyBy) || s.ownedA !== s.ownedB) ?? obs.race.samples.at(-1) ?? {};
        obs.race.busyBy = isNum(sample.busyBy) ? sample.busyBy : null;
        obs.race.ownerId = sample.ownedA ? obs.race.aId : (sample.ownedB ? obs.race.bId : obs.race.busyBy);
        obs.race.singleWinner = Boolean(isNum(obs.race.busyBy) && [obs.race.aId, obs.race.bId].includes(obs.race.busyBy)
          && sample.ownedA !== sample.ownedB && obs.race.busyBy === obs.race.ownerId);
        const loserPage = obs.race.ownerId === obs.race.aId ? pageB : page;
        const loserMenu = await readLootMenu(loserPage, chosen.id);
        obs.race.busyText = (loserMenu.options ?? []).map((o) => String(o.blocked ?? "")).find((t) => t.includes("容器正被其他人搜索")) ?? null;
        await shot(page, testInfo, "02-a-race.png", "A 端：双端同时按 E 争抢同一容器后的现场");
        await shot(pageB, testInfo, "03-b-busy.png", "B 端：同一容器占用/被拦截现场");
        markExecuted(testInfo, ROWS[0], obs.race);
      });

      await test.step("S4 0541 距离改变后占用释放并重新搜刮", async () => {
        const holderPage = obs.race.ownerId === obs.race.aId ? page : pageB;
        const otherPage = obs.race.ownerId === obs.race.aId ? pageB : page;
        const otherId = obs.race.ownerId === obs.race.aId ? obs.race.bId : obs.race.aId;
        const away = await tpAwayFromTarget(holderPage, chosen, { minDist: 8 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        if (!away.ok) await holderPage.keyboard.press("Escape").catch(() => undefined);
        const released = await pollUntil(async () => ({ a: await readRaceState(page, chosen.id), b: await readRaceState(pageB, chosen.id) }),
          (s) => !isNum(s.a.inter?.busyBy) && !isNum(s.b.inter?.busyBy),
          { timeoutMs: 12_000, pollMs: 120, label: `${CASE_ID}:release`, log: false });
        const end = released.value ?? released.last ?? {};
        obs.release = {
          holderId: obs.race.ownerId, via: away.ok ? "tpAwayFromTarget" : "Escape-cancel",
          ok: away.ok === true, dist: away.distToTarget ?? null, reason: away.reason ?? null,
          busyByAfter: isNum(end.a?.inter?.busyBy) ? end.a.inter.busyBy : (isNum(end.b?.inter?.busyBy) ? end.b.inter.busyBy : null),
          released: released.ok,
        };
        await pressInteractE(otherPage, { reason: `${CASE_ID}:reclaim` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        const claimed = await pollUntil(() => readRaceState(otherPage, chosen.id),
          (s) => s.mirror?.key === key || isNum(s.inter?.busyBy),
          { timeoutMs: 12_000, pollMs: 120, label: `${CASE_ID}:reclaim`, log: false });
        const revealed = await pollUntil(() => readLootState(otherPage, { key }),
          (s) => Boolean(s?.box && Number(s.box.pending ?? 0) === 0),
          { timeoutMs: 15_000, pollMs: 150, label: `${CASE_ID}:reveal`, log: false });
        const box = revealed.value?.box ?? null;
        obs.reclaim = {
          ok: Boolean(box), claimerId: otherId, claimed: claimed.ok, mirrorKey: box?.key ?? claimed.value?.mirror?.key ?? null,
          pending: box?.pending ?? null, items: (box?.slots ?? []).filter(Boolean).length,
          hidden: box?.hidden ?? [], slots: box?.slots ?? [],
        };
        await shot(otherPage, testInfo, "04-b-reclaim.png", "占用释放后另一端重新按 E 搜索并逐件揭示物品");
        markExecuted(testInfo, ROWS[1], { ...obs.release, ...obs.reclaim });
      });

      await test.step("S5 0542 双端并发取同一已揭示物品", async () => {
        const otherPage = obs.reclaim.claimerId === obs.race.aId ? page : pageB;
        const holder = await readLootState(otherPage, { key });
        const hidden = new Set(holder?.box?.hidden ?? []);
        const slot = (holder?.box?.slots ?? []).findIndex((s, i) => Boolean(s) && !hidden.has(i));
        if (slot < 0 || !holder?.box?.slots?.[slot]) throw new Error(`已揭示容器无可用物品格（box=${JSON.stringify(holder?.box ?? null).slice(0, 260)}）`);
        const stack = await readBoxStack(otherPage, slot);
        if (!stack?.id) throw new Error(`容器格 stack 不可读（slot=${slot}）`);
        const itemId = String(stack.id);
        const amount = Number(stack.n) || 1;
        const stA0 = await readRaceState(page, chosen.id);
        const stB0 = await readRaceState(pageB, chosen.id);
        const beforeA = countOf(stA0, itemId);
        const beforeB = countOf(stB0, itemId);
        const args = { from: key, to: "bag", slot, expected: stack };
        const [cmdA, cmdB] = await Promise.all([
          dispatch(page, "player.transfer", args).catch(() => ({ sent: false, result: "eval-err" })),
          dispatch(pageB, "player.transfer", args).catch(() => ({ sent: false, result: "eval-err" })),
        ]);
        const settled = await pollUntil(async () => ({ a: await readRaceState(page, chosen.id), b: await readRaceState(pageB, chosen.id) }),
          (s) => countOf(s.a, itemId) + countOf(s.b, itemId) >= beforeA + beforeB + amount,
          { timeoutMs: 12_000, pollMs: 150, label: `${CASE_ID}:transfer`, log: false });
        const after = settled.value ?? settled.last ?? { a: stA0, b: stB0 };
        const afterA = countOf(after.a, itemId);
        const afterB = countOf(after.b, itemId);
        const boxAfter = await readLootState(otherPage, { key });
        obs.unique = {
          itemId, amount, slot, key,
          cmdA: { sent: cmdA?.sent === true, result: cmdA?.result ?? null },
          cmdB: { sent: cmdB?.sent === true, result: cmdB?.result ?? null },
          before: [beforeA, beforeB], after: [afterA, afterB],
          delta: [afterA - beforeA, afterB - beforeB],
          winners: [afterA > beforeA, afterB > beforeB].filter(Boolean).length,
          duplicated: afterA + afterB - (beforeA + beforeB) > amount,
          boxSlotAfter: boxAfter?.box?.slots?.[slot] ?? null,
        };
        await shot(otherPage, testInfo, "05-unique-item.png", "同一件已揭示物品并发取用后：仅一端入库、容器格已移出");
        markExecuted(testInfo, ROWS[2], obs.unique);
      });
    } catch (err) {
      log("执行异常", String(err?.message ?? err).slice(0, 300));
      obs.error = String(err?.message ?? err).slice(0, 300);
      addStep(testInfo, "异常中止", "failed", obs.error);
    } finally {
      try {
        const clean = { aLeave: null, bLeave: null, safeA: null, safeB: null, identityA: null, identityB: null, godA: null, godB: null, panels: null, after: null, bClosed: false };
        if (pageB && !pageB.isClosed()) {
          clean.godB = await restoreGodGuard(pageB, guardB).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 100) }));
          clean.identityB = await restoreIdentity(pageB, identityB ?? "civilian").catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 100) }));
        }
        if (!page.isClosed()) {
          clean.godA = await restoreGodGuard(page, guardA).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 100) }));
          clean.identityA = await restoreIdentity(page, identityA ?? "civilian").catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 100) }));
        }
        if (partyId) {
          clean.safeA = await leaveScene(page, { timeoutMs: 30_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 100) }));
          if (pageB && !pageB.isClosed()) clean.safeB = await leaveScene(pageB, { timeoutMs: 30_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 100) }));
          if (tokenA) clean.aLeave = await leavePartyViaApi(page, { token: tokenA, realm: realmA, epoch: epochA }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 100) }));
          if (pageB && !pageB.isClosed() && tokenB) clean.bLeave = await leavePartyViaApi(pageB, { token: tokenB, realm: realmA, epoch: epochA }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 100) }));
        }
        if (!page.isClosed()) {
          await closeAllVisiblePanels(page).catch(() => undefined);
          clean.after = await readSoloState(page).catch(() => null);
          clean.panels = clean.after?.panels ?? null;
          await shot(page, testInfo, "99-restored.png", "收尾：双端身份/锁血/小队按基线恢复并关闭面板").catch((e) => log("收尾截图失败", String(e?.message ?? e).slice(0, 120)));
        }
        if (closeB) { await closeB(); clean.bClosed = true; }
        obs.cleanup = clean;
        summary.cleanup = clean;
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    const skippedRows = ROWS.filter((id) => summary.rows[id]?.status !== "executed");
    addStep(testInfo, "Z 证据截图完整性", badShots.length || skippedRows.length ? "failed" : "passed", `截图=${shots.length} 张，异常=${badShots.length} 张；跳过行=${skippedRows.join("/") || "无"}`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    // ── 硬断言：前置/双号分片/竞争占用/离距释放/重新搜刮/唯一入库/三行执行/证据完整性 ──
    expect(obs.env?.ready, "联机迈阿密城内前置应成功（initTestEnv(roam)）").toBe(true); // A1
    expect(Boolean(obs.env?.remote && obs.env?.locId === SCENE_ID), "S0 应处于联机迈阿密城内（remote=true,locId=roam）").toBe(true); // A2
    expect(obs.b?.ok, "第二真人账号 B 应在隔离 context 内真实就绪").toBe(true); // A3
    expect(obs.b?.sameRoom, "A/B 两端应汇聚同一联机城市分片（真人角色集合一致且包含两端）").toBe(true); // A4
    expect([obs.setup?.identityA, obs.setup?.identityB], "双端应构造为红名身份（lootBlocked 非 criminal 直接拒绝）").toEqual(["criminal", "criminal"]); // A5
    expect(obs.race?.singleWinner, "0540 同时按 E：公共 inter.busyBy 应恰有一个 ownerId 且仅一方持有").toBe(true); // A6
    expect([obs.race?.aId, obs.race?.bId].includes(obs.race?.busyBy), "0540 busyBy 应为 A/B 两个真人角色之一").toBe(true); // A7
    expect(obs.race?.busyText ?? null, "0540 落败端菜单应被「容器正被其他人搜索」拦截").toBe("容器正被其他人搜索"); // A8
    expect(Boolean(obs.release?.ok && obs.release?.released && (obs.release?.dist ?? 0) > 3.2), "0541 持有者产品合法落点 TP 离开交互半径后 busyBy 应清空").toBe(true); // A9
    expect(Boolean(obs.reclaim?.ok && obs.reclaim?.pending === 0 && obs.reclaim?.mirrorKey === obs.race?.key), "0541 另一端应成功 claimLoot 并逐件揭示（pending=0）").toBe(true); // A10
    expect(obs.unique?.winners, "0542 并发 player.transfer 应只有一端背包增加").toBe(1); // A11
    expect(obs.unique?.duplicated, "0542 同一已揭示物品不得复制入库").toBe(false); // A12
    expect(Boolean(obs.unique?.delta && obs.unique.delta.reduce((n, d) => n + (Number(d) || 0), 0) === obs.unique?.amount), "0542 双端背包总增量应精确等于取走物品数量").toBe(true); // A13
    expect(ROWS.map((id) => summary.rows[id]?.status ?? null), "0540/0541/0542 三行均应真实执行（executed，非 skipped）").toEqual(["executed", "executed", "executed"]); // A14
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A15
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A16
    expect(skippedRows, "具备双号环境真实执行后不应再有跳过行（全 skip 零容忍守卫）").toEqual([]); // A17
    expect(obs.cleanup?.bClosed, "收尾应关闭 B 隔离 context 并恢复双端基线").toBe(true); // A18
  });
});
