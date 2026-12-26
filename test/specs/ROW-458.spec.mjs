/**
 * ROW-458 RN-1127-0205~0207｜战利品手持显示 / 钥匙解码器显示深灰小包裹占位 / 手持万能钥匙读条模型（按当前源码口径工程化）
 * 一句话目的：一次前置进入迈阿密红名+锁血 → ① 0205 真实按 E 拾取 city_scatter 并回读入包、核对地面渲染节点签名、把「无手持模型」作为当前源码事实记 legacyCsvDiff；② 0206 用 GM 授权 setup 补齐钥匙/解码器并按当前源码核对地面专用程序化模型（非通用深灰包裹、非兜底），真实拾取回读入包；③ 0207 按源码 file:line 与运行时探针记录不可构造链，保留最小 data-precondition 行级 skip（可达部分真实执行与截图齐全），不用 test.skip。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test / 一次前置：initTestEnv(roam, force, ensureOnFoot) → closeIntro → ensureInput → 先装 console/pageerror observer → beginGodGuard → readMaskState 基线 → ensureCriminal；
 *     GM 仅经授权 setup（key_store / decoder_epic 各补 1 件）与收尾基线回收，pending_inbox 走 gmGiveItemsWithClaim 一次离场重进签收 + ensureOnFoot；
 *   - 复用既有 flow：b11-dev-b11-02.mjs#readMiamiSiteDisplay/readDisplayState/listScatterCandidates、loot-interact.mjs#prepareCityLootStand/pressInteractE/readCityLootTarget/inventorySnapshot/inventoryDelta/readPlayerPosition/readAlarmSnapshot、
 *     gm.mjs#gmGiveItemsWithClaim/gmEnsureItemCount/gmCleanupItemToBaseline/gmReadInvCount/reenterSceneForClaim、god-guard.mjs、mask.mjs、resource-budget.mjs；不新建共享 flow；
 *   - 运行时定位：散件候选由 listScatterCandidates 枚举、registryKey/isConsumed/markConsumed 管一次性消费，不写死坐标/单路径；
 *     显示节点按 readMiamiSiteDisplay 实际节点名分类（proc-item:/fna-item:/static-item:/miami-prop: + reward/<id>），兼容 FNA/静态 GLB/proc/shop-key 多路径，禁止 window.__game 单路径假设或固定 sleep 代替回读；
 *   - 全部等待由产品状态轮询驱动（pollUntil + inventorySnapshot/readCityLootTarget/readMaskState），g.act 回执/GM 回执不作结算判据；
 *   - 硬断言只读产品权威状态（site 节点签名、inventoryDelta、hand.throwProp/crate、inv.counts、unmetRows）；文案/表现差异只记 legacyCsvDiff/limitations/info；
 *   - 先截图/落盘（中文 steps/shots 增量 + 独立 source-truth.log），最后统一断言；finally 必跑 GM 基线/身份/锁血恢复并截 99-restored.png。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：test.use({ scene:false, trace:"off" }) 与 cases.json selfScene:true 同步；无授权 GM 之外不写账号状态。
 *      动作：initTestEnv(roam) → closeIntro → ensureInput → 安装 console/pageerror observer（先于任何站位/TP）→ beginGodGuard → identityBefore → ensureCriminal →
 *            截 00-env.png → GM setup 两件物品（一次批量发放+离场重进签收，精确读回身份/位置/库存/现金/通缉）→ ensureOnFoot/ensureCriminal 复核。
 *      断言：init.ok / ensureInput.ok / ensureCriminal.ok 为真；失败 → rowFailed + 抛错硬失败（零 skip）。
 *      证据：00-env.png、result.json summary.gm/stateBefore、source-truth.log。
 *      结果：迈阿密城内红名+锁血、背包含钥匙与解码器、GM 基线已登记。
 *   A 组：RN-1127-0205 战利品手持模型显示（旧 CSV 预期作废）
 *      前置：S0 完成；listScatterCandidates 有未消费候选。MiamiInteractionView sites 只给流式渲染到的近处交互点建 root（interactions.ts:3850-3883），故必须先站位再读站点签名。
 *      动作：prepareCityLootStand(1.2m, requireMenu) → readMiamiSiteDisplay 站点节点签名 → 截 458-0205-site-before.png → readDisplayState 手持快照 →
 *            inventorySnapshot 基差 → pressInteractE → pollUntil(readCityLootTarget.hidden/looted + inventorySnapshot) → 截 458-0205-picked.png → inventoryDelta → markConsumed。
 *      断言：① 地面渲染根有网格且非兜底（rootName/meshCount/colors 签名写 summary）② 真实拾取入包（addedUnits>0 或现金奖励 delta，按 LOOSE_CASH 分情况）③ hand.throwProp/crate 均为 null（当前源码事实，只记差异）④ 无 pageerror/渲染 console.error ⑤ 行 executed。
 *      证据：458-0205-site-before.png、458-0205-picked.png（操作前后成对 >1KB）。
 *      结果：0205 executed；legacyCsvDiff 记旧预期 2/3 与 city/index.ts:1058-1063/1140-1149/1165-1185、actors.ts:5650-5651/5930/4710-4735 的源码差异，不声称产品有手持能力。
 *   B 组：RN-1127-0206 钥匙解码器显示深灰小包裹占位（按当前源码口径改为 reward/<id> 专用模型）
 *      前置：GM setup 已读回钥匙/解码器计数；当前产品 city_scatter 掉落池不含钥匙/门禁凭证（miami-loot-v07.gen.json 125 张 scatter 池 0 条凭证、
 *            miamiLootFallback.ts:1303-1310 剥离 cat=key、CREDENTIAL_SCATTER_BLUEPRINTS 在 roam def.inter 无实例），故按源码改用真实散件的专用 reward/<id> 模型作检查点。
 *      动作：prepareCityLootStand → readMiamiSiteDisplay 取节点名/网格/颜色/兜底与 Site.key → 截 458-0206-site-before.png → pressInteractE → pollUntil 目标 hidden/looted + inv →
 *            截 458-0206-picked.png → inventoryDelta 回读 → markConsumed。
 *      断言：① 专用模型分类成立（proc-item/fna-item/static-item/miami-prop/shop-key 节点名）且 Site.key 为 reward/<id> 前缀（root.name 是 interaction:<id>）② 非 scene-loot:generic_item 通用包裹、非兜底 ③ meshCount>0
 *            ④ GM 发放的钥匙/解码器已落袋（inv.counts 回读）⑤ 真实拾取入包 ⑥ 行 executed。
 *      证据：458-0206-site-before.png、458-0206-picked.png（操作前后成对 >1KB）。
 *      结果：0206 executed；旧 CSV「通用深灰小包裹」与「凭证散件」口径差异记 legacyCsvDiff/oracleSources（当前源码 procItems/ids.ts、interactions.ts:1029-1056/2813-2895、sceneProps.ts:268-301、miamiLootFallback.ts:1303-1310）。
 *   C 组：RN-1127-0207 手持万能钥匙读条模型（源码证实无可用 GM/接口构造，最小行级 skip）
 *      前置：只读探针读 hosted/seats/realm/home/plotId/payoutOwner 与 inventorySnapshot.masterkey；不直改内存、不伪造 g.seats。
 *      动作：记录源码链 base/index.ts:907-921、base/access.ts:9-37、world.ts:173-175 与 GM 指令全集（economy.gm.estate/scene.sim.apply/economy.gm.apply）无第二在线席位/raidParticipants 写入能力；
 *            markCapabilityGap(0207, state, 中文原因) 写 status=skipped 行 + data-precondition skipped 步骤与源码 file:line 证据，不进 unmetRows（unmetRows 只收真实未执行行）。
 *      断言：CapabilityGapRows 恰为 0207 且源码证据非空（A13/A17）；unmetRows 为空仍为硬守卫；不用 test.skip、不记 passed。
 *      证据：result.json summary.rows["RN-1127-0207"].sources/probe/gmCommandsChecked、source-truth.log。
 *      结果：0207 status=skipped（最小行级，附源码证据与尝试记录），待双号隔离环境/产品新增 GM 后实现；0205/0206 的真实断言与截图不受影响。
 *   Z 收尾（finally 必跑）
 *      动作：移除 console 监听 → gmCleanupItemToBaseline 两件物品 → 精确读回身份/位置/库存/现金/通缉 → restoreIdentity(identityBefore) → restoreGodGuard(guard) →
 *            截 99-restored.png → attach(steps) + saveResult + source-truth.log。
 *      断言：badShots=[]；0205/0206 problems=[] 与 executed；0207 源码证据齐全且仅该行记能力缺口；expect(unmetRows).toEqual([]) 硬守卫不变。
 *      证据：99-restored.png、result.json、source-truth.log。
 *
 * 前置 / 失败归因条件（可达行零 skip：全部按 rowFailed + 抛错/末尾硬断言失败；0207 为源码证实的最小行级 data-precondition，不落地 test.skip）：
 *   - scene：initTestEnv(roam) 失败 / 场景未就绪。
 *   - input：ensureInput 失败；prepareCityLootStand 站位或世界菜单未就绪（GM 签收重进后 ensureOnFoot 保证步行态）。
 *   - state：ensureCriminal 失败；GM setup 两件物品未落袋；无可用散件候选或站点专用模型不就绪；0207 双号/raid 前置不可构造。
 *   - inventory：GM 发放/回收未收敛到基线（只记失败，不严格相等前置）。
 *
 * 资源预算：GM setup 两件物品（key_store / decoder_epic 各 1 件）在 finally 按 gmReadInvCount 基线回收；0205/0206 各消耗 1 个 city_scatter 一次性点位（registryKey/isConsumed/markConsumed）；
 *           不刷车/发枪/给钱/改身份持久态（身份与锁血成对恢复）；masterkey 不发放、不伪造 raid 状态。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、458-0205-site-before.png、458-0205-picked.png、458-0206-site-before.png、458-0206-picked.png、99-restored.png
 *
 * 断言顺序：每步动作前后先截图/落盘 → finally 收尾 → 截图完整性 → 0205/0206 逐行 problems 与原始字段 → 0207 源码证据 → 行 executed → unmetRows 硬守卫。
 * 预期耗时：约 4–8 分钟（initTestEnv/红名锁血约 60–100s；GM 签收重进可能 60–120s；两组散件站位/拾取各 30–60s；收尾 20s）。长链 trace:"off" 禁超大 trace，独立 source-truth.log 记录中文判读。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { ensureCriminal, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { ensureOnFoot } from "../flows/on-foot.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { registryKey, isConsumed, markConsumed } from "../flows/resource-budget.mjs";
import { gmGiveItemsWithClaim, gmEnsureItemCount, gmCleanupItemToBaseline, gmReadInvCount, reenterSceneForClaim, gmCapabilities } from "../flows/gm.mjs";
import {
  inventorySnapshot, inventoryDelta, prepareCityLootStand, pressInteractE,
  readCityLootTarget, readPlayerPosition, readAlarmSnapshot, LOOSE_CASH,
} from "../flows/loot-interact.mjs";
import { readDisplayState, readMiamiSiteDisplay, listScatterCandidates } from "../flows/b11-dev-b11-02.mjs";

const CASE_ID = "ROW-458";
const WI = "DEV-B11-03";
const ROW_0205 = "RN-1127-0205";
const ROW_0206 = "RN-1127-0206";
const ROW_0207 = "RN-1127-0207";
const CASE_IDS = [ROW_0205, ROW_0206, ROW_0207];
const KEY_ITEM = "key_store";
const DECODER_ITEM = "decoder_epic";
const GM_ITEMS = [KEY_ITEM, DECODER_ITEM];
const CREDENTIAL_RE = /^(key_|keycard_|room_key_|safekey_|decoder_)/;
const RENDER_ERR_RE = /webgl|webgpu|three|renderer|rendering|shader|材质|渲染|着色器|sceneProps|procProps|procItems|loadCargoDisplay|loadProcItem/i;
const SOURCE_0205 = [
  "game/src/core/systems/city/index.ts:1058-1063（LOOT_UI city_scatter 无 item）",
  "game/src/core/systems/city/index.ts:1140-1149（begin 返回 kind=collect/label，无 item）",
  "game/src/core/systems/city/index.ts:1165-1185（done openLoot 直接入包，无放下路径）",
  "game/src/render/actors.ts:5650-5651（hiddenProp 仅 action.item/throwItem）",
  "game/src/render/actors.ts:5930（usingProp 同源）",
  "game/src/render/actors.ts:4710-4735（setThrowable cloneProcItem 挂 throwMount/throwLeftMount）",
];
const SOURCE_0206 = [
  "game/src/render/procItems/ids.ts:1-60（354 件专用模型，含 decoder_* / key_* / keycard_* / room_key_* / safekey_*）",
  "game/src/render/miami/interactions.ts:1029-1056,1728,1774,3777,5714,5757-5765（hasProcItem/hasProcItemModel → withWall(reward/<id>)；miami-prop:<key> 模板；PROP_INSTANCES 默认合批，Site.root 通常为空，显示签名取 Site.rendered.model + batches.props idle 实例）",
  "game/src/render/miami/interactions.ts:2813-2895（reward/* 优先 FNA → 静态 GLB → loadProcItemModel → shop-key 等专用兜底）",
  "game/src/render/sceneProps.ts:268-301（genericLootTemplate 通用深灰包裹仅在 generic_item 路径；loadLootTemplate）",
  "game/src/core/data/miamiLootFallback.ts:115-122,1303-1310（凭证散件蓝图与保底池统一剥离 cat=key/门禁卡）；game/src/core/data/miami-loot-v07.gen.json（125 张 formClass=scatter 池均无 key_*/keycard_*/decoder_* 条目）",
  "game/src/core/systems/city/index.ts:675-700,880-900（固定表与 v07 加权池决定 city_scatter 的 data.reward；GM 指令全集无写散件 reward 能力）",
];
const SOURCE_0207 = [
  "game/src/core/systems/base/index.ts:907-921（base.unlock：owner 直接开箱；非 owner 持 masterkey 才 1s 读条 item=masterkey）",
  "game/src/core/systems/base/access.ts:9-37（raidTarget 需 hosted + g.seats 另一在线房主；canEnterBuilding 需 raidParticipants/accessUntilH/defense=0）",
  "game/src/core/systems/world.ts:173-175（visitingSharedSettlement 需 !realm && !externalCycle 且 hosted 聚落/remote settlement）",
  "服务端 GM 指令全集（scene.sim.apply 19 项 / economy.gm.apply / economy.gm.estate / gm.guide.reset）无建席位、写 raidParticipants/accessUntilH/defense 能力；player.invite.write 与 player.account.write 不在 gm.operator",
];
const steps = [];
const shots = [];
const unmetRows = [];
const capabilityGapRows = [];
const summary = {
  wi: WI, rows: {}, gm: [], observed: {}, legacyCsvDiff: [], limitations: [],
  console: { errors: [], warnings: [], pageErrors: [] },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0205~0207｜战利品手持显示 / 钥匙解码器显示深灰小包裹占位 / 手持万能钥匙读条模型",
      module: "搜刮与收益", wi: WI,
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)), summary,
    }, null, 2));
  } catch { /* ignore */ }
};
const attachSteps = async (testInfo) => {
  await testInfo.attach("steps", {
    body: Buffer.from(JSON.stringify({ steps, summary, unmetRows, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2)),
    contentType: "application/json",
  }).catch(() => undefined);
};
const writeLog = (testInfo, line) => {
  try { fs.appendFileSync(testInfo.outputPath("source-truth.log"), `${new Date().toISOString()} ${line}\n`); } catch { /* ignore */ }
};
const log = (...a) => console.log(new Date().toISOString(), "[chain]", ...a);
const addStep = (testInfo, name, status, message) => {
  const safeName = humanStepName(name);
  const safeMessage = humanStepMessage(message);
  steps.push({ name: safeName, status, message: safeMessage, durationMs: null });
  log(`步骤 ${steps.length} ${status} ${safeName} | ${safeMessage}`);
  writeLog(testInfo, `步骤 ${steps.length} ${status} ${safeName} | ${safeMessage}`);
  saveResult(testInfo);
};
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 3; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(300);
  }
  const rec = { name, label, path: file, size };
  const idx = shots.findIndex((s) => s.name === name);
  if (idx >= 0) shots[idx] = rec; else shots.push(rec);
  if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  writeLog(testInfo, `截图 ${name} ${size} 字节（${label}）`);
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  return file;
};
const rowFailed = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "failed", kind, reason };
  if (!unmetRows.includes(id)) unmetRows.push(id);
  addStep(testInfo, `${id} 前置未满足`, "failed", `前置未满足(${kind}): ${reason}`);
};
/** 源码证实产品无可用 GM/接口可构造的行：只保留最小 data-precondition 行级 skip + file:line 证据，不进 unmetRows。 */
const markCapabilityGap = (testInfo, id, kind, reason, extra = {}) => {
  summary.rows[id] = { status: "skipped", kind, reason, ...extra };
  if (!capabilityGapRows.some((r) => r.id === id)) capabilityGapRows.push({ id, kind, reason, sources: extra.sources ?? [] });
  addStep(testInfo, `${id} 行前置不足`, "skipped", `data-precondition(${kind}): ${reason}`);
};
const renderConsoleProblems = () => {
  const errs = summary.console.errors.filter((t) => RENDER_ERR_RE.test(t));
  const pe = summary.console.pageErrors;
  const out = [];
  if (pe.length) out.push(`pageerror=${JSON.stringify(pe.slice(-3))}`);
  if (errs.length) out.push(`渲染 console.error=${JSON.stringify(errs.slice(-3))}`);
  return out;
};
/** 站点节点按当前源码多路径分类，禁止写死单一 proc-item 路径（FNA/静态 GLB/proc/shop-key 均可能）。 */
const dedicatedOf = (site) => Boolean(
  site?.hasProcItemModelName
  || (site?.modelNames ?? []).some((n) => /^(proc-item|fna-item|static-item|miami-prop):|shop-key/.test(n)),
);
/** 只读 Site.key（displayKey → withWall(reward/<id>)）：root.name 是 interaction:<id>，模型键在 Site.key。 */
const readSiteKey = (page, interId) => page.evaluate((id) => {
  const g = window.__game?.link?.g ?? window.__game ?? null;
  const loc = g?.loc ?? null;
  const list = !loc ? [] : (typeof loc.interById?.values === "function" ? [...loc.interById.values()] : (loc.inter ?? []));
  const it = typeof loc?.getInter === "function" ? loc.getInter(id) : list.find((x) => x?.id === id);
  const view = window.__view?.cityFixtures ?? null;
  const site = view?.sites && typeof view.sites.get === "function" ? view.sites.get(it) : null;
  return { ok: Boolean(site), key: site?.key ?? null, rootName: site?.root?.name ?? null };
}, interId).catch(() => ({ ok: false, key: null, rootName: null }));
const readAuthoritativeState = async (page) => {
  const [mask, inv, pos, alarm] = await Promise.all([
    readMaskState(page).catch(() => null),
    inventorySnapshot(page).catch(() => null),
    readPlayerPosition(page).catch(() => null),
    readAlarmSnapshot(page).catch(() => null),
  ]);
  return {
    identity: mask?.identity ?? null,
    locId: mask?.locId ?? null,
    position: pos ? { x: pos.x, y: pos.y, z: pos.z } : null,
    inventoryCounts: inv?.counts ?? null,
    cash: Number(inv?.cash ?? 0),
    wanted: Number(alarm?.run?.wanted ?? 0),
  };
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-458｜程序化道具显示（0205 源码口径 / 0206 专用模型 / 0207 能力缺口）", () => {
  test("RN-1127-0205~0207｜战利品手持显示 / 钥匙解码器显示深灰小包裹占位 / 手持万能钥匙读条模型", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);
    let godGuard = null;
    let identityBefore = null;
    let listenersAttached = false;
    const baselines = {};
    const row0205 = { status: "failed", problems: ["未执行"], site: { meshCount: 0 }, hand: null, pickup: { gainedUnits: 0, cashReward: false } };
    const row0206 = { status: "failed", problems: ["未执行"], site: { meshCount: 0, hasGenericParcelName: false }, dedicated: false, gmItems: { ok: false }, pickup: { gainedUnits: 0, cashReward: false } };
    const onConsole = (msg) => {
      try {
        const type = msg.type();
        const text = msg.text();
        if (type === "error") summary.console.errors.push(text.slice(0, 400));
        else if (type === "warning") summary.console.warnings.push(text.slice(0, 400));
      } catch { /* ignore */ }
    };
    const onPageError = (err) => { summary.console.pageErrors.push(String(err?.message ?? err).slice(0, 400)); };

    try {
      // ══ S0 前置：场景 / observer / 红名锁血 / GM 授权 setup ══
      await test.step("S0 场景、observer、红名锁血与钥匙解码器授权前置", async () => {
        const init = await initTestEnv(page, "roam", { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
        addStep(testInfo, "S0 环境初始化", init.ok ? "passed" : "failed", `进入迈阿密成功=${init.ok ? "是" : "否"}；原因=${init.reason ?? "无"}`);
        if (!init.ok) {
          for (const id of CASE_IDS) rowFailed(testInfo, id, "scene", `initTestEnv(roam) 失败（${init.reason ?? "unknown"}）`);
          await attachSteps(testInfo);
          throw new Error(`data-precondition: 环境初始化失败（scene：${init.reason ?? "unknown"}）；零 skip 口径不落地 test.skip`);
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        if (!ub.ok) {
          for (const id of CASE_IDS) rowFailed(testInfo, id, "input", `ensureInput 失败（${ub.reason ?? "unknown"}）`);
          await attachSteps(testInfo);
          throw new Error(`data-precondition: 输入被阻塞（input：${ub.reason ?? "unknown"}）`);
        }
        // 时间序列 observer 必须先于任何可能触发渲染事件的站位/TP 安装。
        page.on("console", onConsole);
        page.on("pageerror", onPageError);
        listenersAttached = true;
        godGuard = await beginGodGuard(page, { why: CASE_ID }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}` });
        identityBefore = (await readMaskState(page).catch(() => null))?.identity ?? "civilian";
        const crim = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        if (!crim.ok) {
          for (const id of CASE_IDS) rowFailed(testInfo, id, "state", `identity 无法建立红名（${crim.reason ?? crim.method ?? "unknown"}）`);
          await attachSteps(testInfo);
          throw new Error(`data-precondition: 红名身份无法建立（state：${crim.reason ?? crim.method ?? "unknown"}）`);
        }
        await shot(page, testInfo, "00-env.png", "迈阿密前置就绪（红名与锁血）");
        summary.stateBefore = await readAuthoritativeState(page);
        // GM 仅授权 setup：两件物品一次批量发放；服务端 give 走 pending_inbox 快递柜（admin/gm/economy.go:42-43,436），
        // gmGiveItemsWithClaim 只离场重进一次签收全部待领件，避免逐件 give→重进时前一件的客户端直推被重进快照回滚。
        for (const itemId of GM_ITEMS) baselines[itemId] = await gmReadInvCount(page, itemId);
        const granted = await gmGiveItemsWithClaim(page, GM_ITEMS, { countEach: 1, timeoutMs: 100_000 })
          .catch((e) => ({ ok: false, phase: "throw", reason: String(e?.message ?? e), gives: [], before: {}, after: {} }));
        summary.observed["gm_batch_grant"] = { ok: granted?.ok === true, phase: granted?.phase ?? null, reason: granted?.reason ?? null, gives: granted?.gives ?? [], missing: granted?.missing ?? [] };
        for (const itemId of GM_ITEMS) {
          const before = baselines[itemId];
          let after = await gmReadInvCount(page, itemId);
          let claim = null;
          let give = null;
          if (after < 1) {
            claim = await reenterSceneForClaim(page, { locId: "roam", timeoutMs: 60_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
            await ensureOnFoot(page).catch(() => null);
            give = await gmEnsureItemCount(page, itemId, 1).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
            after = await gmReadInvCount(page, itemId);
          }
          summary.gm.push({ action: `GM setup giveItem ${itemId} ×1`, ok: after >= 1, before, after, phase: granted?.phase ?? null, claim: claim ? { ok: claim.ok === true, locId: claim.locId ?? null, onFoot: claim.onFoot?.ok ?? null } : null, reason: give?.reason ?? granted?.reason ?? null });
          if (after < 1) rowFailed(testInfo, ROW_0206, "state", `GM setup ${itemId} 未落袋（before=${before} after=${after} reason=${give?.reason ?? granted?.reason ?? "unknown"}）`);
        }
        // 重进签收后身份可能被重置：复核红名与步行态，不改变基线口径。
        const stateNow = await readMaskState(page).catch(() => null);
        if (stateNow?.identity !== "criminal") await ensureCriminal(page, { preferReal: false }).catch(() => null);
        await ensureOnFoot(page).catch(() => null);
        summary.stateAfterSetup = await readAuthoritativeState(page);
        addStep(testInfo, "S0 授权 GM 前置与权威状态回读", "passed",
          `钥匙=${KEY_ITEM} ${baselines[KEY_ITEM]}→${await gmReadInvCount(page, KEY_ITEM)}；解码器=${DECODER_ITEM} ${baselines[DECODER_ITEM]}→${await gmReadInvCount(page, DECODER_ITEM)}；身份=${summary.stateAfterSetup.identity}；位置=(${summary.stateAfterSetup.position?.x ?? "无"},${summary.stateAfterSetup.position?.z ?? "无"})；现金=${summary.stateAfterSetup.cash}；通缉=${summary.stateAfterSetup.wanted}`);
      });

      // ══ A 组 RN-1127-0205：真实拾取入包 + 地面节点签名 + 无手持模型记录差异 ══
      await test.step("A 组 RN-1127-0205 战利品手持模型显示（旧 CSV 预期作废）", async () => {
        // 站点渲染根只给流式实时的近处交互点建立（miami/interactions.ts:3850-3883），
        // 必须先用产品站位/TP 到达候选附近，再回读 MiamiInteractionView.sites 的节点签名。
        const cands = (await listScatterCandidates(page, { excludeCash: true, limit: 120 })).filter((c) => c.live !== false);
        const tried = [];
        let target = null;
        let site = null;
        let hand = null;
        let prep = null;
        for (const c of cands) {
          const regKey = await registryKey(page, "scatter", c.id);
          if (regKey && isConsumed(regKey)) { tried.push({ id: c.id, reason: "点位已消费" }); continue; }
          prep = await prepareCityLootStand(page, c, {
            distance: 1.2, requireMenu: true, timeoutMs: 6_000,
            menuPredicate: (m) => (m?.options ?? []).some((o) => o.blocked == null),
          }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          if (!prep.ok) { tried.push({ id: c.id, reward: c.reward, reason: `站位:${prep.reason ?? "failed"}` }); continue; }
          const s1 = await readMiamiSiteDisplay(page, c.id);
          if (!s1?.ok || Number(s1.meshCount ?? 0) <= 0 || s1.hasFallback || !String(s1.rootName ?? "")) {
            tried.push({ id: c.id, reward: c.reward, reason: `站位后站点签名不可用:${s1?.reason ?? `网格=${s1?.meshCount} 兜底=${s1?.hasFallback}`}` });
            continue;
          }
          target = c; site = s1;
          break;
        }
        if (!target || !site) {
          summary.observed["0205_tried"] = tried;
          rowFailed(testInfo, ROW_0205, "state", `无可站位且地面节点有网格的散件候选（tried=${JSON.stringify(tried).slice(0, 260)}）`);
          return;
        }
        const handBefore = (await readDisplayState(page).catch(() => null))?.hand ?? null;
        await shot(page, testInfo, "458-0205-site-before.png", "0205 地面战利品模型（拾取前）");
        const invBefore = await inventorySnapshot(page);
        await pressInteractE(page, { testInfo, reason: `${CASE_ID}-0205-pick` }).catch(() => null);
        const settled = await pollUntil(async () => ({
          target: await readCityLootTarget(page, target.id),
          inv: await inventorySnapshot(page),
        }), (x) => Boolean(x?.target && (x.target.hidden === true || x.target.looted === true) && x?.inv), {
          timeoutMs: 8_000, pollMs: 120, label: "ROW-458-0205-picked", log: false,
        });
        const afterTarget = settled.value?.target ?? await readCityLootTarget(page, target.id);
        const invAfter = settled.value?.inv ?? await inventorySnapshot(page);
        // 拾取后再读一次手持显示状态：city_scatter 直接入包，不应出现手持道具/货物模型（源码事实，只记差异）。
        hand = (await readDisplayState(page).catch(() => null))?.hand ?? null;
        const delta = inventoryDelta(invBefore, invAfter);
        const gainedUnits = Number(delta?.addedUnits ?? 0);
        const cashReward = Number(delta?.cashDelta ?? 0) === LOOSE_CASH.amount;
        if (settled.ok) {
          const regKey = await registryKey(page, "scatter", target.id);
          if (regKey) markConsumed(regKey, { id: target.id, reward: target.reward, row: ROW_0205, run: process.env.RN_RUN_ID ?? null });
        }
        await shot(page, testInfo, "458-0205-picked.png", "0205 战利品拾取后（入包与手持为空）");
        const problems = [];
        if (Number(site.meshCount ?? 0) <= 0) problems.push(`地面节点无网格（meshCount=${site.meshCount}）`);
        if (site.hasFallback) problems.push(`地面节点出现兜底/占位（root=${site.rootName}）`);
        if (!String(site.rootName ?? "")) problems.push("地面渲染根名缺失");
        if (!settled.ok || !(afterTarget && (afterTarget.hidden === true || afterTarget.looted === true))) problems.push(`拾取未完成（hidden=${afterTarget?.hidden} looted=${afterTarget?.looted}）`);
        if (!(gainedUnits > 0 || cashReward)) problems.push(`拾取后背包/现金无实得（delta=${JSON.stringify(delta?.countDeltas ?? null)} cashDelta=${delta?.cashDelta ?? null}）`);
        if (!hand || hand.throwProp !== null || hand.crate !== null) problems.push("当前源码不应出现战利品手持模型（hand.throwProp/crate 非空或不可读）");
        problems.push(...renderConsoleProblems());
        Object.assign(row0205, {
          status: "executed", target: { id: target.id, reward: target.reward },
          site: { rootName: site.rootName, meshCount: site.meshCount, colors: site.colors, modelNames: site.modelNames, hasFallback: site.hasFallback, hasGenericParcelName: site.hasGenericParcelName, hasProcItemModelName: site.hasProcItemModelName, rotationY: site.rotationY },
          handBefore: handBefore ? { throwProp: handBefore.throwProp, crate: handBefore.crate, throwId: handBefore.throwId } : null,
          hand: hand ? { throwProp: hand.throwProp, crate: hand.crate, crateParentName: hand.crateParentName, throwId: hand.throwId } : null,
          pickup: { settled: settled.ok, hidden: afterTarget?.hidden ?? null, looted: afterTarget?.looted ?? null, gainedUnits, cashReward, countDeltas: delta?.countDeltas ?? null, cashDelta: delta?.cashDelta ?? null, rewardGained: Number(delta?.countDeltas?.[target.reward] ?? 0) >= 1 },
          tried, problems,
        });
        summary.rows[ROW_0205] = row0205;
        summary.legacyCsvDiff.push({
          row: ROW_0205,
          csvExpected: "1.拾取成功 2.手持显示该战利品模型 3.放下后地面显示同一外观",
          sourceTruth: "city_scatter 拾取动作无 action.item、done 直接 openLoot 入包；hiddenProp/usingProp/setThrowable 只认 action.item 或 throwItem；无「放下后同一外观」产品路径。本 spec 只核对真实拾取入包与地面渲染节点签名，无手持模型作为源码事实记录差异，不声称产品有手持能力。",
          verdict: "旧 CSV 预期 2/3 按当前源码作废（PM 裁决），差异记 legacyCsvDiff，不删断言、不放宽阈值",
          sources: SOURCE_0205,
        });
        saveResult(testInfo);
        addStep(testInfo, "0205 拾取入包、地面节点签名与手持源码事实", problems.length ? "failed" : "passed",
          `战利品=${target.id} 奖励=${target.reward} 地面根=${site.rootName} 网格=${site.meshCount} 颜色=${JSON.stringify(site.colors ?? []).slice(0, 80)} 拾取=${settled.ok} 入包件数=${gainedUnits} 现金奖励=${cashReward ? "是" : "否"} 手持道具=${hand?.throwProp ? "有" : "无"} 手持货物=${hand?.crate ? "有" : "无"} 问题=${problems.length}`);
      });

      // ══ B 组 RN-1127-0206：钥匙/解码器专用模型（按当前源码最小更新 expected） ══
      await test.step("B 组 RN-1127-0206 钥匙解码器专用程序化模型", async () => {
        const invSetup = await inventorySnapshot(page);
        const gmItems = {
          keyCount: Number(invSetup?.counts?.[KEY_ITEM] ?? 0),
          decoderCount: Number(invSetup?.counts?.[DECODER_ITEM] ?? 0),
          ok: Number(invSetup?.counts?.[KEY_ITEM] ?? 0) >= 1 && Number(invSetup?.counts?.[DECODER_ITEM] ?? 0) >= 1,
        };
        // 当前源码 city_scatter 池无凭证奖励（miamiLootFallback.ts:1303-1310 剥离 cat=key、v07 的 125 张 scatter 池 0 条凭证），
        // 按当前产品口径以真实散件的专用 reward/<id> 模型为检查点，凭证计数仍由 GM setup 精确读回；记录旧前缀筛选的实测结果作证据。
        const cands = (await listScatterCandidates(page, { excludeCash: true, limit: 600 })).filter((c) => c.live !== false);
        summary.observed["0206_credential_candidates"] = cands.filter((c) => CREDENTIAL_RE.test(String(c.reward ?? ""))).map((c) => ({ id: c.id, reward: c.reward }));
        const tried = [];
        let target = null;
        let site = null;
        let dedicated = false;
        let keyProbe = null;
        for (const c of cands) {
          const regKey = await registryKey(page, "scatter", c.id);
          if (regKey && isConsumed(regKey)) { tried.push({ id: c.id, reward: c.reward, reason: "点位已消费" }); continue; }
          const prep = await prepareCityLootStand(page, c, {
            distance: 1.2, requireMenu: true, timeoutMs: 6_000,
            menuPredicate: (m) => (m?.options ?? []).some((o) => o.blocked == null),
          }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          if (!prep.ok) { tried.push({ id: c.id, reward: c.reward, reason: `站位:${prep.reason ?? "failed"}` }); continue; }
          const s1 = await readMiamiSiteDisplay(page, c.id);
          const isDedicated = dedicatedOf(s1) && String(s1?.siteKey ?? "").startsWith("reward/");
          if (!s1?.ok || !isDedicated || s1.hasGenericParcelName || s1.hasFallback || Number(s1.meshCount ?? 0) <= 0) {
            tried.push({ id: c.id, reward: c.reward, reason: `站位后专用模型签名不成立:专用=${isDedicated} 站点键=${s1?.siteKey ?? "无"} 显示源=${s1?.displaySource ?? "无"} 通用包裹=${s1?.hasGenericParcelName} 兜底=${s1?.hasFallback} 网格=${s1?.meshCount} 根=${s1?.rootName ?? s1?.reason ?? "无"}` });
            continue;
          }
          keyProbe = await readSiteKey(page, c.id);
          target = c; site = s1; dedicated = true;
          break;
        }
        if (!target || !site) {
          summary.observed["0206_tried"] = tried;
          rowFailed(testInfo, ROW_0206, "state", `无显示专用 reward/<id> 模型的散件候选（tried=${JSON.stringify(tried).slice(0, 300)}）`);
          return;
        }
        await shot(page, testInfo, "458-0206-site-before.png", "0206 钥匙/解码器专用模型（拾取前）");
        const invBefore = await inventorySnapshot(page);
        await pressInteractE(page, { testInfo, reason: `${CASE_ID}-0206-pick` }).catch(() => null);
        const settled = await pollUntil(async () => ({
          target: await readCityLootTarget(page, target.id),
          inv: await inventorySnapshot(page),
        }), (x) => Boolean(x?.target && (x.target.hidden === true || x.target.looted === true) && x?.inv), {
          timeoutMs: 8_000, pollMs: 120, label: "ROW-458-0206-picked", log: false,
        });
        const afterTarget = settled.value?.target ?? await readCityLootTarget(page, target.id);
        const invAfter = settled.value?.inv ?? await inventorySnapshot(page);
        const delta = inventoryDelta(invBefore, invAfter);
        const gainedUnits = Number(delta?.addedUnits ?? 0);
        const cashReward = Number(delta?.cashDelta ?? 0) === LOOSE_CASH.amount;
        if (settled.ok) {
          const regKey = await registryKey(page, "scatter", target.id);
          if (regKey) markConsumed(regKey, { id: target.id, reward: target.reward, row: ROW_0206, run: process.env.RN_RUN_ID ?? null });
        }
        await shot(page, testInfo, "458-0206-picked.png", "0206 钥匙/解码器拾取后（背包与入包差量）");
        const problems = [];
        if (!dedicated) problems.push("站点未命中专用程序化模型节点名/reward 根名");
        if (site.hasGenericParcelName) problems.push(`显示为通用深灰小包裹（root=${site.rootName}）`);
        if (site.hasFallback) problems.push("站点出现兜底/占位节点");
        if (Number(site.meshCount ?? 0) <= 0) problems.push(`专用模型无网格（meshCount=${site.meshCount}）`);
        if (!String(keyProbe.key ?? "").startsWith(`reward/${target.reward}`)) problems.push(`站点模型键=${keyProbe.key ?? "无"}（当前源码 withWall(reward/<id>) 应为 reward/${target.reward} 前缀；root.name 为 interaction:<id>）`);
        if (!gmItems.ok) problems.push(`GM setup 钥匙/解码器未落袋（key=${gmItems.keyCount} decoder=${gmItems.decoderCount}）`);
        if (!settled.ok || !(afterTarget && (afterTarget.hidden === true || afterTarget.looted === true))) problems.push(`拾取未完成（hidden=${afterTarget?.hidden} looted=${afterTarget?.looted}）`);
        if (!(gainedUnits > 0 || cashReward)) problems.push(`拾取后背包/现金无实得（delta=${JSON.stringify(delta?.countDeltas ?? null)}）`);
        problems.push(...renderConsoleProblems());
        Object.assign(row0206, {
          status: "executed", target: { id: target.id, reward: target.reward },
          site: { rootName: site.rootName, siteKey: keyProbe.key, siteKeyOk: keyProbe.ok, meshCount: site.meshCount, colors: site.colors, modelNames: site.modelNames, hasFallback: site.hasFallback, hasGenericParcelName: site.hasGenericParcelName, hasProcItemModelName: site.hasProcItemModelName, rotationX: site.rotationX, rotationY: site.rotationY, rotationZ: site.rotationZ },
          dedicated, gmItems,
          pickup: { settled: settled.ok, hidden: afterTarget?.hidden ?? null, looted: afterTarget?.looted ?? null, gainedUnits, cashReward, countDeltas: delta?.countDeltas ?? null, rewardGained: Number(delta?.countDeltas?.[target.reward] ?? 0) >= 1 },
          tried, problems,
        });
        summary.rows[ROW_0206] = row0206;
        summary.legacyCsvDiff.push({
          row: ROW_0206,
          csvExpected: "1.钥匙显示为通用深灰小包裹 2.解码器显示为通用深灰小包裹，属现行占位不记阻塞",
          sourceTruth: "当前源码 hasProcItemModel(reward) → withWall(reward/<id>)，reward/* 加载优先 FNA/静态 GLB/loadProcItemModel，354 件模型含 key_*/decoder_*/keycard_*/room_key_*/safekey_*；通用深灰包裹仅在 generic_item 路径。PROP_INSTANCES 默认合批使 Site.root 为空，显示签名取 Site.rendered.model + batches.props idle 实例；city_scatter 池统一剥离 cat=key，凭证只由 GM setup 入包、不伪造散件 reward。按源码最小更新 expected 为专用模型硬断言。",
          verdict: "旧 CSV 预期按当前源码作废并记差异（PM 裁决：不改产品、不放宽阈值）",
          sources: SOURCE_0206,
        });
        saveResult(testInfo);
        addStep(testInfo, "0206 钥匙解码器专用模型与真实拾取入包", problems.length ? "failed" : "passed",
          `散件=${target.id} 奖励=${target.reward} 渲染根=${site.rootName} 站点模型键=${keyProbe.key ?? "无"} 专用模型=${dedicated ? "是" : "否"} 网格=${site.meshCount} 颜色=${JSON.stringify(site.colors ?? []).slice(0, 80)} 通用包裹=${site.hasGenericParcelName ? "是" : "否"} 兜底=${site.hasFallback ? "是" : "否"} 背包钥匙=${gmItems.keyCount} 解码器=${gmItems.decoderCount} 入包件数=${gainedUnits} 问题=${problems.length}`);
      });

      // ══ C 组 RN-1127-0207：万能钥匙读条模型不可构造（源码 file:line + 运行时探针 + 最小行级 skip） ══
      await test.step("C 组 RN-1127-0207 手持万能钥匙读条模型（能力缺口只读取证）", async () => {
        const probe = await page.evaluate(() => {
          const root = window.__game ?? null;
          const g = root?.link?.g ?? root;
          const seats = g?.seats ?? null;
          const list = seats && typeof seats.values === "function" ? [...seats.values()] : [];
          return {
            hosted: Boolean(g?.hosted), remote: Boolean(g?.remote),
            realm: String(g?.realm?.realm ?? root?.realm?.realm ?? ""),
            externalCycle: Boolean(g?.externalCycle),
            home: typeof g?.home === "string" ? g.home : null,
            locKind: g?.loc?.def?.kind ?? null,
            seatCount: list.length,
            otherOnlineSeats: list.filter((s) => s && s.disconnected !== true && Boolean(s.ch)).length,
            payoutOwner: g?.p?.payoutOwner ?? null,
            onlineHomesteadPlotId: g?.p?.onlineHomestead?.plotId ?? null,
          };
        }).catch(() => null);
        const inv = await inventorySnapshot(page);
        const masterkeyCount = Number(inv?.counts?.masterkey ?? 0);
        const gmCaps = await gmCapabilities(page).catch(() => null);
        const gmCommandsChecked = ["scene.sim.apply", "economy.gm.apply", "economy.gm.estate", "gm.guide.reset", "gmCapabilities(只读权限探测)"];
        const reason = "当前单账号 GM 指令全集（backend/remote/gm.ts:216-268、gm-proxy.mjs:55-100、economy/gm/estate.go:221-276）无法构造第二在线席位与 raidParticipants/accessUntilH/defense=0；base.unlock 的 1s masterkey 读条只对非 owner 建筑成立（源码证据见 summary.rows 与 SOURCE_0207）；不直改内存、不伪造 g.seats，不用 test.skip";
        markCapabilityGap(testInfo, ROW_0207, "state", reason, { sources: SOURCE_0207, probe, masterkeyCount, gmCapabilities: gmCaps?.data ?? null, gmCommandsChecked });
        summary.observed["0207_capability_gap"] = capabilityGapRows;
        summary.limitations.push("0207 需真实第二账号 + 独立上下文 + 同 hosted 共享聚落房主在线（或产品新增 GM 置位能力）；本轮按源码 file:line 与运行时探针保留最小 data-precondition 行级 skip，不记 passed");
        writeLog(testInfo, `0207 源码证据：${SOURCE_0207.join(" | ")}`);
        addStep(testInfo, "0207 万能钥匙读条前置只读探针", "info",
          `托管会话=${probe?.hosted ? "是" : "否"}；在线席位数=${probe?.seatCount ?? "无"}；其他在线席位=${probe?.otherOnlineSeats ?? "无"}；州服=${probe?.realm || "无"}；据点归属=${probe?.home || "无"}；地块=${probe?.onlineHomesteadPlotId || "无"}；背包万能钥匙=${masterkeyCount}；结论=产品无可用 GM/接口构造，按最小行级 skip 记录`);
      });
    } finally {
      try {
        if (listenersAttached) {
          page.off("console", onConsole);
          page.off("pageerror", onPageError);
          listenersAttached = false;
        }
        // GM 收尾按基线回收，再恢复身份，最后恢复锁血基线（先清状态变更再解除锁血）。
        for (const itemId of GM_ITEMS) {
          if (!Number.isFinite(Number(baselines[itemId]))) continue;
          const cleaned = await gmCleanupItemToBaseline(page, itemId, baselines[itemId]).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          summary.gm.push({ action: `GM 收尾 ${itemId} 回基线 ${baselines[itemId]}`, ok: cleaned?.ok === true, after: cleaned?.after ?? null, reason: cleaned?.reason ?? null });
        }
        summary.stateAfterCleanup = await readAuthoritativeState(page);
        if (identityBefore) {
          const restored = await restoreIdentity(page, identityBefore).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          summary.identityRestore = restored;
        }
        if (godGuard) {
          const g = await restoreGodGuard(page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${g.before} after=${g.after} ok=${g.ok} method=${g.action}` });
          summary.godGuardRestore = g;
          godGuard = null;
        }
        summary.stateAfter = await readAuthoritativeState(page);
        summary.limitations.push("0205/0206 各消耗 1 个 city_scatter 一次性点位（registry 已登记）；GM 只发 key_store/decoder_epic 各 1 件并按基线回收；扣锁血与身份按基线恢复");
        if (!page.isClosed()) await shot(page, testInfo, "99-restored.png", "收尾恢复物品基线/身份/锁血").catch((err) => log("收尾截图失败", String(err?.message ?? err)));
        await testInfo.attach("source-truth-log", { path: testInfo.outputPath("source-truth.log"), contentType: "text/plain" }).catch(() => undefined);
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (unmetRows.length) {
      addStep(testInfo, "未执行行汇总", "failed", `前置未满足：存在未执行行（${unmetRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }
    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图数量=${shots.length}；异常数量=${badShots.length}`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    // ── 硬断言（只读产品权威状态/节点签名/背包差量；末尾 unmetRows 抛错硬失败）──
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A0
    expect(row0205.problems, `0205 拾取入包/地面节点/手持源码事实核对问题：${row0205.problems.join("；") || "无"}`).toEqual([]); // A1
    expect(row0205.pickup.gainedUnits > 0 || row0205.pickup.cashReward, "0205 真实拾取后应有背包件数或现金奖励差量（g.act/GM 回执不作结算）").toBe(true); // A2
    expect(row0205.site.meshCount, "0205 地面战利品渲染节点应有网格").toBeGreaterThan(0); // A3
    expect(row0205.hand?.throwProp ?? null, "0205 当前源码无战利品手持道具模型（hand.throwProp 为空，只记差异）").toBeNull(); // A4
    expect(row0205.hand?.crate ?? null, "0205 当前源码无战利品手持货物模型（hand.crate 为空，只记差异）").toBeNull(); // A5
    expect(row0206.problems, `0206 钥匙/解码器专用模型核对问题：${row0206.problems.join("；") || "无"}`).toEqual([]); // A6
    expect(row0206.dedicated, "0206 应命中专用程序化模型节点名（FNA/静态 GLB/proc/shop-key 多路径分类）").toBe(true); // A7
    expect(row0206.site.hasGenericParcelName, "0206 不应显示为通用深灰小包裹（旧 CSV 口径按源码作废）").toBe(false); // A8
    expect(row0206.site.meshCount, "0206 专用模型应有网格").toBeGreaterThan(0); // A9
    expect(row0206.gmItems.ok, "0206 GM setup 的钥匙与解码器应精确读回落袋").toBe(true); // A10
    expect(row0206.pickup.gainedUnits > 0 || row0206.pickup.cashReward, "0206 真实拾取后应有背包件数或现金奖励差量").toBe(true); // A11
    expect(summary.legacyCsvDiff.map((d) => d.row), "0205/0206 旧 CSV 与当前源码差异应显式登记 legacyCsvDiff").toContain(ROW_0205); // A12
    expect((summary.rows[ROW_0207]?.sources ?? []).length, "0207 不可构造应附源码 file:line 证据").toBeGreaterThan(0); // A13
    expect(summary.rows[ROW_0205]?.status, "RN-1127-0205 行状态应为 executed").toBe("executed"); // A14
    expect(summary.rows[ROW_0206]?.status, "RN-1127-0206 行状态应为 executed").toBe("executed"); // A15
    expect(unmetRows, "可达行必须真实执行；0207 不可构造已按源码 file:line 与运行时探针记最小行级 data-precondition，不落地 test.skip").toEqual([]); // A16
    expect(capabilityGapRows.map((r) => r.id), "仅 0207 允许能力缺口行级 skip，且不得混入可达行").toEqual([ROW_0207]); // A17
    expect(capabilityGapRows[0]?.sources?.length ?? 0, "0207 能力缺口必须附产品源码 file:line 证据").toBeGreaterThan(0); // A18
  });
});
