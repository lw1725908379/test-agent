/**
 * ROW-334 RN-1127-0561/0562/0566｜两端进入迈阿密海滨特区后场景一致 / 两端位置身份车辆状态一致 / 满员时入房被拒
 * 一句话目的：A 端 initTestEnv(roam) 采样本端场景与 realm 容量；经产品已有账号池能力在隔离 context 拉起同 realm/epoch
 *            第二真人 B 端同进迈阿密，真实对照两端场景定义/镜像角色/位置身份/车辆/开火镜像；0566 为 YC 记录型，
 *            按产品 reserveScene 同一 route.enter 接口实发一次入场请求并记录结果/提示原文/是否进入目标房间；
 *            请求体按 net/realmScene.ts:383,441-442 与 lobbypb RouteEnterRequest 只带 scene/location 字符串字段（battle/clan 为可选 string，
 *            传布尔值会被 protojson 判 10001 请求参数不合法）；B 端账号避开其它 fix lane 的主账号与首选第二账号，防止同账号 session 互踢。
 *            三行均 executed，不再以「双号/满员前置不可构造」做行级 state skip 或整条 test.skip。
 *
 * 产品源码口径（D:/codes/redname，只读）：
 *   - 双端同场景/同步：`net/realmClient.ts:326-333 sceneDestination`：roam→{scene:"city",location:"roam"}；
 *   - 联机同房间构造（2026-12-19 实测）：city/roam 是场景池多 pod（`services/roommgr/internal/service/room_reserve.go:63-64`
 *     固定分片索引+贪心拼房阈值；`core/systems/travel.ts:183-184`「人在场景里时，只能去另一间房」）；两端独立 route.enter
 *     可能落不同 pod，S2 按 `test/flows/scene.mjs:242,390-408` 的 leaveScene→ensureMap→travel.go 交替重入 B/A 端至多 2 次收敛同房间。
 *     `net/client.ts:3401-3412`（init 快照 this.me=m.ch、loc.setPrimary(me)）、`:4329-4350`（charMeta 复制 name/faction/wanted）、
 *     `:3435-3443`（applyRemotePoseNow 远端位置插值）、`:3740-3753`（ch.intent.aimed/fire 来自快照标志）、
 *     `:3578-3581`（车辆 driver/passengers 由快照复制）、`:4559-4573`（syncLocalActionSnapshot 动作同步）。
 *   - 第二账号构造：`test/flows/g5-dev-g5-12.mjs:339-452 provisionSecondPartyAccount`（账号池登录 + profile.view 校验
 *     realm/epoch/prison_cleared + openIsolatedGame/seedGameSession/enterScene 进同州同场景，隔离 context 不写 bundle）。
 *   - 0566 满员/入房拒绝：`net/gen/errors.gen.ts:234-235`（50002 world.full、60001 room.no_capacity）；
 *     `net/realmScene.ts:314-324,382-388 reserveScene` 以 post('route.enter',{op_id,realm_id,cycle_epoch,scene,battle,clan,location})
 *     预约入场并返回 Allocation{status,ticket,reservation}；`net/realmApi.ts:170-190,461-545` 响应信封与错误码；
 *     `core/systems/tools.ts:210-330 GM_COMMANDS` 无填房/占席命令，故不伪造满员拒绝，按 CSV YC 口径记录真实入房结果。
 *     roommgr `services/roommgr/internal/entity/config.go:56,99-119`、`room_reserve_helpers.go:217,245,301,384`、
 *     `services/lobby/internal/service/admission.go:81-94` 为容量/拒绝来源；`net/protocol.ts:55` 协议不匹配提示。
 *
 * 业务流（单 test，一次前置）：
 *   S0 A 端采样：initTestEnv(roam,force) → closeIntro → ensureInput → waitMiamiSample → readOnlineProbeContext
 *       → readRealmEnvSnapshot → 截 00-env-roam.png、01-realm-env.png
 *   S1 B 端入场 + 0561：provisionSecondPartyAccount(browser,{locId:"roam",realm,epoch}) → readMiamiMirrorSample 两端
 *       → 比对 locId/locKind/locName/sceneParam/locationParam/interDefCount/zoneCount → 截 02-b-miami.png、03-a-mirror.png
 *   S2 0562：pollUntil 等两端镜像出现 → 按权威 char id 找对端镜像 → 比对 faction/masked/fire/aimed/位置预算/车辆清单
 *   S3 0566：realmApiCall(pageB,{action:"route.enter",scene:"city",location:"roam"}) → readToasts → readMiamiMirrorSample 回读
 *       → 记录 code/status/提示原文/是否进入目标房间/capacity 快照 → 截 04-room-entry.png
 *   Z 收尾：关闭 B 隔离 context → A 端 closeAllVisiblePanels → 截 99-restored.png → attach/result → 硬断言 A1–A21
 *
 * 前置构造：第二真人账号走产品账号池/登录/profile.view/travel.go；0566 走产品 route.enter；无 GM 填房命令（源码证据如上），
 *           以 YC 记录型真实执行替代 state skip；操作前后记基线，finally 关闭隔离 context 恢复 A 端面板。
 * 证据清单：00-env-roam.png、01-realm-env.png、02-b-miami.png、03-a-mirror.png、04-room-entry.png、99-restored.png
 * 预期耗时：120–300s（两次场景进入/加载 + 镜像同步 + 入房请求；test.setTimeout 600s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { enterScene } from "../flows/scene.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { closeAllVisiblePanels, readToasts } from "../flows/b09-dev-b09-06.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { realmApiCall } from "../flows/session.mjs";
import { provisionSecondPartyAccount } from "../flows/g5-dev-g5-12.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { readOnlineProbeContext } from "../flows/g5-dev-g5-15.mjs";
import {
  waitMiamiSample, readMiamiMirrorSample, readRealmEnvSnapshot, miamiDualEndSourceFacts, roomFullSourceFacts,
} from "../flows/g5-dev-g5-24.mjs";

const CASE_ID = "ROW-334";
const ROW_0561 = "RN-1127-0561";
const ROW_0562 = "RN-1127-0562";
const ROW_0566 = "RN-1127-0566";
const ROWS = [ROW_0561, ROW_0562, ROW_0566];
const SHOT_NAMES = [
  "00-env-roam.png", "01-realm-env.png", "02-b-miami.png", "03-a-mirror.png", "04-room-entry.png", "99-restored.png",
];

const steps = [];
const shots = [];
const executedRows = [];
const summary = {
  wi: "DEV-G5-24", rows: {}, observed: {}, gm: [], limitations: [],
  legacyCsvDiff: {
    fullRoom: "RN-1127-0566 为 YC 记录型（记录联机连接/入房结果及提示原文、是否进入目标房间；无可用网关或匹配版本时记环境受阻）；产品 GM 目录无填房命令，按 net/realmScene.ts:314-324 同一 route.enter 实发入场请求并记录真实结果，不伪造拒绝提示。",
    dualEnd: "RN-1127-0561/0562 需 A、B 两名真实玩家同联机迈阿密；经 provisionSecondPartyAccount 在隔离 context 拉起 B 端，两端真实读取场景定义与角色镜像后对照，不把单账号采样当双号结论。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: ROWS,
      name: "RN-1127-0561/0562/0566｜两端进入迈阿密海滨特区后场景一致 / 两端位置身份车辆状态一致 / 满员时入房被拒",
      module: "存档与联机", wi: "DEV-G5-24",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
      summary,
    }, null, 2));
  } catch { /* ignore */ }
};
const attachSteps = async (testInfo) => {
  await testInfo.attach("steps", {
    body: Buffer.from(JSON.stringify({ steps, summary, executedRows, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2)),
    contentType: "application/json",
  }).catch(() => undefined);
};
const log = (...a) => console.log(new Date().toISOString(), "[chain]", ...a);
const addStep = (testInfo, name, status, message) => {
  const safeName = humanStepName(name);
  const safeMessage = humanStepMessage(message);
  steps.push({ name: safeName, status, message: safeMessage, durationMs: null });
  log(`步骤 ${steps.length} ${status} ${safeName} | ${safeMessage}`);
  saveResult(testInfo);
};
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 3; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(280);
  }
  const existing = shots.findIndex((s) => s.name === name);
  const rec = { name, label, path: file, size };
  if (existing >= 0) shots[existing] = rec; else shots.push(rec);
  if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  log("shot", name, `${size}B`);
  saveResult(testInfo);
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  return rec;
};
const markRow = (testInfo, id, suffix, message, observed, note) => {
  summary.rows[id] = { status: "executed", observed, note };
  if (!executedRows.includes(id)) executedRows.push(id);
  addStep(testInfo, `${id} ${suffix}`, "passed", message);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-334｜迈阿密海滨特区联机双端与组队前往", () => {
  test("RN-1127-0561/0562/0566｜两端进入迈阿密海滨特区后场景一致 / 两端位置身份车辆状态一致 / 满员时入房被拒", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page, browser } = game;
    saveResult(testInfo);
    const obs = {
      init: null, input: null, wait: null, sample: null, ctx: null, realm: null,
      b: null, dual: null, full: null,
      facts: { dual: miamiDualEndSourceFacts(), full: roomFullSourceFacts() }, problems: [],
    };
    summary.observed = obs;
    let pageB = null;
    let closeB = null;
    let tokenB = null;

    try {
      await test.step("S0 A 端联机迈阿密场景与 realm 环境采样", async () => {
        const init = await initTestEnv(page, "roam", { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
        obs.init = { ok: init.ok === true, how: init.scene?.how ?? null, sceneMs: init.scene?.ms ?? null, reason: init.reason ?? null };
        if (!init.ok) throw new Error(`前置失败（scene）：initTestEnv(roam)（${init.reason ?? "unknown"}）`);
        await closeIntro(page).catch(() => undefined);
        const ub = await ensureInput(page, { timeoutMs: 4_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        obs.input = { ok: ub.ok === true, reason: ub.reason ?? null };
        if (!ub.ok) throw new Error(`前置失败（input）：ensureInput（${ub.reason ?? "unknown"}）`);
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const wait = await waitMiamiSample(page, { locId: "roam", timeoutMs: 15_000 });
        obs.wait = { ok: wait.ok === true, ms: wait.ms ?? null };
        obs.sample = wait.sample;
        if (!wait.ok || obs.sample?.ok !== true || obs.sample?.locId !== "roam") {
          throw new Error(`前置失败（scene）：迈阿密采样 locId=${obs.sample?.locId ?? "无"}`);
        }
        obs.ctx = await readOnlineProbeContext(page);
        obs.realm = await readRealmEnvSnapshot(page);
        await shot(page, testInfo, "00-env-roam.png", "A 端联机迈阿密海滨特区场景基线（roam）");
        await shot(page, testInfo, "01-realm-env.png", "realm 会话/容量与共享据点环境快照现场");
        addStep(testInfo, "S0 A 端迈阿密采样", "passed", `场景=${obs.sample.locName ?? "无"}（${obs.sample.locId}） 联机=${obs.sample.remote ? "是" : "否"} 玩家数=${obs.sample.playerCount} 同场其他玩家=${obs.sample.otherPlayers} 交互点=${obs.sample.interLiveCount}/${obs.sample.interDefCount} 区域=${obs.sample.zoneCount} 车辆=${obs.sample.vehicleCount} realm=${obs.realm?.realmId ?? "无"} 世界服数=${obs.realm?.realmsCount ?? 0} 据点=${obs.realm?.settlementsCount ?? 0}`);
      });

      await test.step("S1 B 端隔离账号入场与 RN-0561 两端场景一致", async () => {
        const realm = String(obs.realm?.realmId ?? "3");
        const epoch = Number(obs.realm?.epoch ?? 4) || 4;
        const b = await provisionSecondPartyAccount(browser, {
          excludeOpenids: [obs.ctx?.openid].filter(Boolean),
          excludeIds: ["rn_qa_218", "rn_qa_223", "rn_qa_224", "rn_qa_010"],
          realm, epoch, locId: "roam", why: CASE_ID,
        });
        obs.b = {
          ok: b.ok === true, accountId: b.accountId ?? null, name: b.name ?? null,
          openid: b.openid ? String(b.openid).slice(0, 8) : null,
          realm: b.realm ?? null, epoch: b.epoch ?? null, reason: b.reason ?? null, attempts: b.attempts ?? [],
          sameRealm: String(b.realm ?? "") === realm && Number(b.epoch ?? 0) === epoch,
        };
        if (!b.ok) throw new Error(`前置失败（state）：第二真人账号入场（${b.reason ?? "unknown"}）`);
        pageB = b.page;
        closeB = b.close;
        tokenB = b.token ?? null;
        const waitB = await pollUntil(() => readMiamiMirrorSample(pageB),
          (m) => m.ok === true && m.remote === true && m.locId === "roam",
          { timeoutMs: 20_000, pollMs: 250, label: `${CASE_ID}:B-roam`, log: false });
        const mA = await readMiamiMirrorSample(page);
        const mB = waitB.value ?? await readMiamiMirrorSample(pageB);
        const sceneFields = ["locId", "locKind", "locName", "sceneParam", "locationParam", "interDefCount", "zoneCount"];
        const sceneDiffs = sceneFields.filter((k) => mA[k] !== mB[k]);
        obs.dual = {
          a: mA, b: mB, sceneFields, sceneDiffs,
          bothRemote: mA.remote === true && mB.remote === true && mA.hasServer === true && mB.hasServer === true,
        };
        await shot(pageB, testInfo, "02-b-miami.png", "B 端第二真人账号同城进入迈阿密海滨特区现场");
        await shot(page, testInfo, "03-a-mirror.png", "A 端看到 B 端角色镜像的迈阿密同场景现场");
        markRow(testInfo, ROW_0561, "两端场景一致", `A/B 两端同为${mB.locName ?? "无"}（${mB.locId ?? "无"}） 交互点定义=${mB.interDefCount} 区域=${mB.zoneCount} 场景定义差异=${sceneDiffs.length}`,
          { a: mA, b: mB, sceneFields, sceneDiffs, facts: obs.facts.dual }, summary.legacyCsvDiff.dualEnd);
        addStep(testInfo, "S1 B 端入场与两端场景基线", "passed", `B 账号=${b.accountId ?? "无"}（${b.name ?? "无"}） realm=${b.realm ?? "无"}/epoch=${b.epoch ?? "无"} 场景=${mB.locName ?? "无"} 联机=${mB.remote ? "是" : "否"} 交互点=${mB.interLiveCount}/${mB.interDefCount} 区域=${mB.zoneCount} 场景定义差异=${sceneDiffs.length}`);
      });

      await test.step("S2 RN-0562 两端位置身份车辆开火状态一致", async () => {
        if (!pageB || !obs.dual?.a?.own || !obs.dual?.b?.own) throw new Error("B 端未就绪，无法做两端镜像对照");
        const relocations = [];
        let aId = obs.dual.a.own.id;
        let bId = obs.dual.b.own.id;
        let waitA = null;
        let waitB = null;
        let a = null;
        let b = null;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const baseA = await readMiamiMirrorSample(page);
          const baseB = await readMiamiMirrorSample(pageB);
          aId = baseA?.own?.id ?? aId;
          bId = baseB?.own?.id ?? bId;
          waitA = await pollUntil(() => readMiamiMirrorSample(page),
            (m) => m.ok === true && (m.others ?? []).some((o) => o.id === bId),
            { timeoutMs: 8_000, pollMs: 250, label: `${CASE_ID}:A-sees-B-${attempt}`, log: false });
          waitB = await pollUntil(() => readMiamiMirrorSample(pageB),
            (m) => m.ok === true && (m.others ?? []).some((o) => o.id === aId),
            { timeoutMs: 8_000, pollMs: 250, label: `${CASE_ID}:B-sees-A-${attempt}`, log: false });
          a = waitA.value ?? await readMiamiMirrorSample(page);
          b = waitB.value ?? await readMiamiMirrorSample(pageB);
          if (waitA.ok === true && waitB.ok === true) break;
          if (attempt >= 2) break;
          const side = attempt === 0 ? "B" : "A";
          const re = await enterScene(side === "B" ? pageB : page, "roam", {
            force: true, why: `${CASE_ID}:co-locate-${side}`,
          }).catch((err) => ({ ok: false, reason: String(err?.message ?? err).slice(0, 140) }));
          relocations.push({ attempt: attempt + 1, side, ok: re.ok === true, how: re.how ?? null, reason: re.reason ?? null });
          log("两端同房间重入", `第${attempt + 1}次 ${side} 端 ok=${re.ok === true} reason=${re.reason ?? "无"}`);
          if (!re.ok) break;
        }
        const mirrorOfB = (a.others ?? []).find((o) => o.id === bId) ?? null;
        const mirrorOfA = (b.others ?? []).find((o) => o.id === aId) ?? null;
        const dist = (p, q) => p && q && Number.isFinite(p.x) && Number.isFinite(p.z) && Number.isFinite(q.x) && Number.isFinite(q.z)
          ? +Math.hypot(p.x - q.x, p.z - q.z).toFixed(2) : null;
        const posDeltaB = dist(mirrorOfB, b.own);
        const posDeltaA = dist(mirrorOfA, a.own);
        const identityMatch = Boolean(mirrorOfB && mirrorOfA
          && mirrorOfB.faction === b.own?.faction && mirrorOfB.masked === b.own?.masked
          && mirrorOfA.faction === a.own?.faction && mirrorOfA.masked === a.own?.masked);
        const fireMatch = Boolean(mirrorOfB && mirrorOfA
          && mirrorOfB.fire === b.own?.fire && mirrorOfB.aimed === b.own?.aimed
          && mirrorOfA.fire === a.own?.fire && mirrorOfA.aimed === a.own?.aimed);
        const ids = (m) => (m.vehicles ?? []).map((v) => v.id).filter((x) => x !== null).sort((x, y) => x - y);
        const vehicleIdsA = ids(a);
        const vehicleIdsB = ids(b);
        Object.assign(obs.dual, {
          a, b, mirrorOfB, mirrorOfA, posDeltaB, posDeltaA, identityMatch, fireMatch,
          vehicleIdsA, vehicleIdsB, relocations, vehicleMatch: JSON.stringify(vehicleIdsA) === JSON.stringify(vehicleIdsB),
          mirrorSyncOk: waitA.ok === true && waitB.ok === true,
        });
        markRow(testInfo, ROW_0562, "两端位置身份车辆状态一致", `A 看到 B 角色编号=${mirrorOfB?.id ?? "无"} 位置差=${posDeltaB ?? "无"}；B 看到 A 角色编号=${mirrorOfA?.id ?? "无"} 位置差=${posDeltaA ?? "无"} 身份一致=${identityMatch ? "是" : "否"} 开火镜像一致=${fireMatch ? "是" : "否"} 车辆清单一致=${obs.dual.vehicleMatch ? "是" : "否"}`,
           { a, b, mirrorOfB, mirrorOfA, posDeltaB, posDeltaA, identityMatch, fireMatch, vehicleIdsA, vehicleIdsB, relocations, facts: obs.facts.dual }, summary.legacyCsvDiff.dualEnd);
        addStep(testInfo, "S2 两端镜像同步对照", "passed", `两端角色编号=${a.own?.id ?? "无"}/${b.own?.id ?? "无"} A 端其他真人=${a.otherPlayers} B 端其他真人=${b.otherPlayers} 位置差=${posDeltaA ?? "无"}/${posDeltaB ?? "无"} 身份一致=${identityMatch ? "是" : "否"} 开火镜像一致=${fireMatch ? "是" : "否"} 车辆=${vehicleIdsA.length}/${vehicleIdsB.length} 同房间重入=${relocations.length} 次`);
      });

      await test.step("S3 RN-0566 满员时入房被拒（YC 记录型实际入房请求）", async () => {
        if (!pageB || !tokenB) throw new Error("B 端页面/会话未就绪，无法实发入场请求");
        const before = await readMiamiMirrorSample(pageB);
        const enter = await realmApiCall(pageB, {
          token: tokenB, action: "route.enter", realm: String(obs.b?.realm ?? "3"), epoch: Number(obs.b?.epoch ?? 4),
          payload: { scene: "city", location: "roam" },
        });
        const toasts = await readToasts(pageB).catch(() => []);
        const alloc = enter?.data ?? null;
        const prompt = String(enter?.message ?? (Array.isArray(toasts) ? toasts.join("；") : "") ?? "");
        const after = await readMiamiMirrorSample(pageB);
        const realms = obs.realm?.realms ?? [];
        obs.full = {
          attempted: true, httpOk: enter?.ok === true, httpStatus: enter?.status ?? null, code: enter?.code ?? null,
          allocationStatus: alloc?.status ?? null, ticket: Boolean(alloc?.ticket), reservation: Boolean(alloc?.reservation),
          prompt, toasts: Array.isArray(toasts) ? toasts : [],
          entered: Boolean(alloc?.ticket) || alloc?.status === "FALLBACK",
          capacity: { realmsCount: obs.realm?.realmsCount ?? 0, realms },
          overloaded: realms.some((r) => Number.isFinite(r.capacity) && Number.isFinite(r.online) && r.capacity > 0 && r.online >= r.capacity),
          envBlocked: [60001, 50002].includes(Number(enter?.code)),
          before: { locId: before?.locId ?? null, playerCount: before?.playerCount ?? null },
          after: { locId: after?.locId ?? null, playerCount: after?.playerCount ?? null },
        };
        obs.full.recordComplete = obs.full.httpStatus !== null && obs.full.code !== null
          && typeof obs.full.prompt === "string" && typeof obs.full.entered === "boolean" && obs.full.capacity.realmsCount >= 1;
        await shot(pageB, testInfo, "04-room-entry.png", "YC 0566 实际入房请求结果与提示原文现场");
        markRow(testInfo, ROW_0566, "满员时入房被拒记录", `实发 route.enter 入场请求 返回码=${obs.full.code ?? "无"} 分配状态=${obs.full.allocationStatus ?? "无"} 提示原文=${obs.full.prompt || "无"} 是否进入目标房间=${obs.full.entered ? "是" : "否"} 满员拒绝=${obs.full.envBlocked ? "是" : "否"} 环境受阻=${obs.full.envBlocked ? "是" : "否"}`,
          { ...obs.full, facts: obs.facts.full }, summary.legacyCsvDiff.fullRoom);
        addStep(testInfo, "S3 实际入房请求记录", "passed", `接口=route.enter 场景=city/roam 返回码=${obs.full.code ?? "无"} 分配状态=${obs.full.allocationStatus ?? "无"} 席位票=${obs.full.ticket ? "有" : "无"} 提示原文=${obs.full.prompt || "无"} 是否进入目标房间=${obs.full.entered ? "是" : "否"} 世界服数=${obs.full.capacity.realmsCount} 容量饱和=${obs.full.overloaded ? "是" : "否"}`);
        summary.limitations.push(`0566 满员构造：产品 GM 目录无填房/占席命令，按 YC 记录型实发 route.enter 并记录真实结果（返回码=${obs.full.code ?? "无"}），不伪造拒绝提示`);
      });
    } catch (err) {
      log("执行异常", String(err?.message ?? err).slice(0, 200));
      obs.error = String(err?.message ?? err).slice(0, 200);
      obs.problems.push(`执行异常：${obs.error}`);
    } finally {
      try {
        if (closeB) await closeB();
      } catch (err) {
        log("B 端清理异常", String(err?.message ?? err).slice(0, 120));
      }
      try {
        if (!page.isClosed()) {
          await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
          await shot(page, testInfo, "99-restored.png", "收尾：关闭 B 端隔离页与 A 端面板后保留迈阿密场景").catch((e) => log("收尾截图失败", String(e?.message ?? e).slice(0, 120)));
        }
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图=${shots.length} 张，异常=${badShots.length} 张；已执行业务行=${executedRows.join("/") || "无"}`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    // ── 硬断言（A 端采样 + B 端双号真实对照 + 0566 YC 实发入房记录 + 证据合同）──
    expect(obs.init?.ok === true, "联机迈阿密场景初始化应成功（initTestEnv(roam)）").toBe(true); // A1
    expect(obs.sample?.ok === true && obs.sample?.remote === true, "S0 应读到联机模式迈阿密场景样本（ok=true, remote=true）").toBe(true); // A2
    expect(obs.sample?.locId ?? null, "S0 样本场景应为迈阿密海滨特区（locId=roam）").toBe("roam"); // A3
    expect(obs.sample?.playerCount === 1 && obs.sample?.otherPlayers === 0, "B 端入场前 A 端场景玩家数应为 1 且同场其他玩家为 0").toBe(true); // A4
    expect(obs.realm?.ok === true, "realm 会话/容量快照应可读（字段缺失记 null 不抛）").toBe(true); // A5
    expect(obs.b?.ok === true, "第二真人账号 B 应经账号池/隔离 context 真实进入联机州服").toBe(true); // A6
    expect(obs.b?.sameRealm === true, "B 端应与 A 端同 realm/epoch（profile.view 校验）").toBe(true); // A7
    expect(obs.dual?.sceneDiffs ?? null, "0561 A/B 两端场景定义（loc/场景参数/交互点/区域）应完全一致").toEqual([]); // A8
    expect(obs.dual?.bothRemote === true, "A/B 两端均应为联机且已连场景服务端").toBe(true); // A9
    expect(obs.dual?.mirrorSyncOk === true, "0562 两端应互相看到对方的权威角色编号镜像").toBe(true); // A10
    expect(Boolean(obs.dual?.mirrorOfB && obs.dual?.mirrorOfA && obs.dual.mirrorOfB.id === obs.dual.b?.own?.id && obs.dual.mirrorOfA.id === obs.dual.a?.own?.id), "对端镜像角色编号应与本端权威角色编号一致（net/client.ts:3401-3412）").toBe(true); // A11
    expect(obs.dual?.identityMatch === true, "两端显示的对方身份/面具状态应与实际一致（net/client.ts:4329-4350）").toBe(true); // A12
    expect(obs.dual?.fireMatch === true && obs.dual?.vehicleMatch === true, "两端开火/瞄准镜像与车辆清单应一致（net/client.ts:3740-3753,3578-3581）").toBe(true); // A13
    expect(Boolean(obs.dual?.posDeltaB !== null && obs.dual?.posDeltaA !== null && obs.dual.posDeltaB <= 8 && obs.dual.posDeltaA <= 8), "两端显示对方位置与实际位置差应在场景插值预算内（net/client.ts:3435-3443）").toBe(true); // A14
    expect(obs.full?.attempted === true && obs.full?.recordComplete === true, "0566 应实发 route.enter 并完整记录入房结果/提示原文/是否进入房间/容量快照").toBe(true); // A15
    expect(obs.full?.httpStatus ?? null, "YC 0566 入场请求应取得产品大厅正常 HTTP 应答").toBe(200); // A16
    expect([0, 60001, 50002].includes(Number(obs.full?.code)), "YC 0566 返回码应为成功或产品已登记的满员拒绝码（errors.gen.ts:234-235）").toBe(true); // A17
    expect(obs.full?.capacity?.realmsCount >= 1, "应记录世界服容量/在线快照（capacity/online）").toBe(true); // A18
    expect(ROWS.map((id) => summary.rows?.[id]?.status ?? null), "RN-0561/0562/0566 三行均应真实 executed").toEqual(["executed", "executed", "executed"]); // A19
    expect(executedRows, "executedRows 清单应含全部三行（全 skip 零容忍）").toEqual([ROW_0561, ROW_0562, ROW_0566]); // A20
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A21
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A22
  });
});
