/**
 * ROW-100 城内再按 T 不切回普通游客：环境归一 → 记录原身份 → 建立红名 → 开阔点 → 按 T（不进 maskUp，提示只 info）→ 按 X（当前=切换越肩）→ 身份始终 criminal → afterEach 还原原身份
 *
 * 设计原则（单 test / 一次前置 / 负向断言带输入活性判据 / 身份状态归一）：
 *   - selfScene：test.use({ scene: false }) + cases.json selfScene，由 initTestEnv(roam, force:true, ensureOnFoot:true) 统一归一场景，fixture 不预切；
 *   - 实时键位（2026-12-13 实读源码 + 运行时 localStorage["robrun.keymap.v1"] 改键留痕）：controls.ts:77 maskUp=KeyT；controls.ts:78 mask=""（备用键默认空，无「摘面具」键）；controls.ts:68 shoulder=「切换越肩」=KeyX；controls.ts:79 sprayWheel=""（旧「X 喷漆轮盘」默认键已改空，喷漆改走 controls.ts:83 emoteWheel=KeyG）→ 原用例「X=喷漆轮盘/城内空操作」已过时，按最新产品口径 X 只切相机越肩（input.ts:1194-1195 view.shoulder *= -1），不改 identity/action；
 *   - 产品契约：player.ts:703-717 maskBlock：criminal 再按 T 直接返回提示「已经戴着面具了」（不是「不能摘下」；城内无摘面具路径）；player.ts:719-724 putOnMask 完成时 setIdentity(criminal)；
 *   - 口径（S15）：硬判据 = 按 T 后 identity==="criminal"、action===null；按 X 后 identity==="criminal"；toast 文案（A1）与越肩翻转只做 info/annotation（措辞会变、X 用途已变）；
 *   - 负向断言活性判据（S14）：纯负向「身份不变」即使按键完全没生效也会通过 → 要求至少一个产品反应：T 提示含「面具」或 X shoulder 翻转（toastHasMask || shoulderFlipped），否则 data-precondition(input) skip 而不是空过；
 *   - 按键传 aliveProbe:false：T/X 非移动按键，act 默认 W 200ms 活性探针在刚切图/贴模时 0 位移会误 skip（ROW-100 实测）；实际活性改用上述产品反应判定；
 *   - 状态归一（S13）：必须在 ensureCriminal 之前记录执行前身份 identityBefore（否则 afterEach 会把账号留在 criminal）→ ensureCriminal（优先真实 T 路径：holdKey "t" 300ms → waitMaskUp 4s → waitActionGone 10s → identity criminal；失败兜底 GM switchIdentity，method 写 steps）→ afterEach restoreIdentity(identityBefore) + annotation；
 *   - 按键前置（S14）：prepareOpenSpot 实时找开阔点并 TP（避开交互点/世界菜单吞键）→ 清遮挡 → 输入活性 → 站姿归一；按 T 走 act() 统一门禁；按 T 后 1s 内 80ms 间隔轮询 readMaskState 到 action.kind==="maskUp"（观察窗口，不把固定 sleep 当就绪）；按 X 后固定 waitForTimeout(400) 仅用于按键后动画/防抖（≤600ms）；
 *   - 先截图/落盘（shot→saveResult 增量写 result.json），证据完整性断言在 A4 之后统一执行；改逻辑先改本注释并与 assert.json 同步。
 *
 * 业务流（单 test「红名再按 T / X：身份仍 criminal，不进入 maskUp」，一次前置）：
 *
 * S0 前置（一次）
 *   前置：fixture 已提供已登录页面；无剧情档位依赖（resetStory:false）
 *   动作：initTestEnv(page, "roam", { resetStory:false, force:true, ensureOnFoot:true, testInfo, why:"ROW-100" }) → ensureScene(locId="roam", nameIncludes="迈阿密", reason:"ROW-100") 复核 → readMaskState 先记录 identityBefore（执行前原身份）→ ensureCriminal(page)（已 criminal=already；优先真实 T 路径，失败兜底 GM switchIdentity）→ prepareOpenSpot({ test, testInfo, reason:"ROW-100" }) → readViewState(page) 读 window.__view.shoulder 与 localStorage["robrun.keymap.v1"]（shoulderKey/sprayWheelKey/overrides）→ 截 00-env.png → addStep 记录场景/身份/建立方式/原身份/X 键=切换越肩/喷漆键/开阔点
 *   断言：init.ok===true；场景 locId==="roam"（迈阿密）；ensureCriminal.ok===true（不满足按 data-precondition skip）
 *   证据：00-env.png（场景与开阔点就绪）
 *   结果：场景=roam（迈阿密）、身份=红名劫匪（criminal）、原身份已记录、开阔点已选、运行时键位已留痕
 *
 * S1 身份基线
 *   前置：S0 完成
 *   动作：readMaskState() 读取起始状态
 *   断言：identity==="criminal"（不满足 → data-precondition(state) skip）
 *   证据：无（复用 00-env.png）
 *   结果：确认按 T/X 前为红名劫匪
 *
 * S2 按 T：红名再按 T 不进入 maskUp（A1 info、A2、A3）
 *   前置：S1 通过（identity==="criminal"）
 *   动作：act(page, () => page.keyboard.press("t"), { reason:"100-press-T", aliveProbe:false })（不跑 W 移动探针）→ 读 afterT=readMaskState() → 1s 内 80ms 间隔轮询直到 action.kind==="maskUp" 或超时 → 截 100-t.png → 取 tToasts=(afterT.toasts||[]).filter(Boolean)（readMaskState 读 .hud-toasts 末尾 4 条）→ addStep 记录身份/动作/提示
 *   断言：① A1 info：tToasts 写入 text-check annotation（产品实际为「已经戴着面具了」，只记录不判失败）② A2 afterT.identity==="criminal" ③ A3 afterT.action===null（不进入 maskUp）
 *   证据：100-t.png（按 T 之后：身份仍红名、无戴面具动作）
 *   结果：按 T 被 maskBlock 拦截并给提示；afterT 为空 → data-precondition(input) skip（页面/场景重载中）
 *
 * S3 按 X：当前产品 X=切换越肩，同样不切回 civilian（A4）
 *   前置：S2 完成
 *   动作：viewPreX=readViewState() → act(page, () => page.keyboard.press("x"), { reason:"100-press-X", aliveProbe:false }) → waitForTimeout(400)（按键后动画/防抖）→ afterX=readMaskState() + viewPostX=readViewState() → 截 100-x.png → shoulderFlipped=(pre.shoulder 与 post.shoulder 均非 null 且不相等) → addStep + text-check annotation X-key（切换越肩（shoulderKey）| shoulder pre→post | overrides）→ 输入活性：toastHasMask=tToasts.some(/面具/)，inputLive=shoulderFlipped || toastHasMask
 *   断言：① A4 afterX.identity==="criminal" ② 输入活性 inputLive 必须为 true（T 提示含「面具」或 X 越肩翻转至少一项生效），否则 data-precondition(input) skip；afterX 为空 → data-precondition(input) skip
 *   证据：100-x.png（按 X 之后：身份仍红名；越肩切换现场）
 *   结果：按键已被产品消费（越肩翻转或 T 提示可见），身份未被切回 civilian
 *
 * Z 收尾（证据完整性 + 落盘 + 身份恢复）
 *   前置：无（afterEach 始终执行）
 *   动作：badShots=shots 中不存在或 size<=1000B 的项 → attach ROW-100-summary（identityBefore/start/afterT/afterX/xKey{pre,post,shoulderFlipped}/shots）→ saveResult(result.json)；afterEach：restoreIdentity(identityBefore) → readMaskState 复核 → 写 text-check annotation「state-normalize: 恢复身份 ...（ok/失败，after=...）」
 *   断言：截图完整性 badShots 为空（每张 >1KB）；身份恢复结果只留痕，不掩盖主断言
 *   证据：00-env.png、100-t.png、100-x.png + result.json（中文 steps/shots）
 *   结果：账号身份恢复为执行前 identityBefore（不能留在 criminal）；result.json 含中文 steps 与 shots
 *
 * 前置 / skip 条件（全部 data-precondition；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：initTestEnv(roam) 失败（reason 写入 skip）；ensureScene 复核当前不在 locId=roam（迈阿密）
 *   - state：ensureCriminal 失败（identity-not-criminal / 建立红名失败）；身份基线起始 identity 非 criminal
 *   - inventory：无（本用例不读写背包/容器）
 *   - input：prepareOpenSpot 失败（找不到开阔点 open-spot / 起点 TP 失败 tpToPoint / 遮挡清不掉 / 输入活性或站姿归一失败，helper 内 skip 并写原因）；按 T 后读取状态为空（页面/场景重载中）；按 X 后读取状态为空（页面/场景重载中）；输入未激活（T 提示无「面具」且 X 越肩未翻转：改键/焦点/遮挡，写入提示与 shoulder 前后值）
 *
 * 资源预算：无一次性资源（只读用例，不消耗门/容器/掉落/存档槽；GM 仅身份 setup/restore，ensureCriminal 失败时兜底 gm.switchIdentity；initTestEnv force 重建场景）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、100-t.png、100-x.png
 *
 * 断言顺序：每步动作前后先截图/落盘（saveResult 增量写 result.json），业务断言按 S2 A2→A3（A1 toast 仅 info annotation）→ S3 输入活性→A4，最后统一截图完整性与 summary attach；硬断言只读产品状态，文案/越肩只记录 info。
 * 预期耗时：约 1–2 分钟（initTestEnv force 场景归一 40–80s；ensureCriminal 真实 T 约 4–8s 或 GM 兜底 1–2s；prepareOpenSpot 10–25s；按 T 观察窗口 ≤1s + 按 X 400ms；afterEach 恢复 1–3s；test.setTimeout 上限 4 分钟）。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { act } from "../flows/guard.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { ensureScene } from "../flows/stand.mjs";
import { prepareOpenSpot } from "../flows/action-prep.mjs";
import { ensureCriminal, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";

/**
 * ROW-100 城内再按 T 不切回普通游客：环境归一 → 记录原身份 → 建红名 → 开阔点 → T（不进 maskUp，提示「已经戴着面具了」）→ X（当前=切换越肩）→ 身份始终 criminal → afterEach 还原原身份
 *
 * 业务流（单 test，一次前置）：
 *   1. 前置：initTestEnv(roam, 不重置剧情) 归一场景 → ensureScene 复核 → **先记录原身份**（在 ensureCriminal 之前）
 *      → ensureCriminal（走真实 T 路径，失败兜底 GM）→ prepareOpenSpot（远离交互点）
 *   2. 按 T：城内红名再按 T 不应进入 maskUp 动作，身份仍 criminal；提示文案只做 info 记录
 *   3. 按 X：当前产品 X=切换越肩（不碰身份/动作），验身份仍 criminal，并记录越肩角度是否翻转（证明按键确实被消费）
 *   4. 收尾：afterEach 恢复**执行前**的身份（本例结束必为 criminal，不能留在账号上）
 *
 * 实时键位（2026-12-13 实读源码 + 运行时 localStorage 查改键）：
 *   - controls.ts:77 maskUp=KeyT；controls.ts:78 mask=""（备用键默认空，无「摘面具」键）
 *   - controls.ts:68 shoulder=「切换越肩」=KeyX；controls.ts:79 sprayWheel=""（旧「X 喷漆轮盘」默认键已改空，
 *     喷漆改走 controls.ts:83 emoteWheel=KeyG 的社交轮盘）→ 原用例「X=喷漆轮盘/城内空操作」已过时
 *   - input.ts:1194-1195 X → `view.shoulder *= -1`（相机越肩），不改 identity/action
 *   - 运行时改键覆盖：`localStorage["robrun.keymap.v1"]`（JSON `{actionId: code}`，缺省=默认键），spec 读取并留痕
 *
 * 产品契约（源码实读）：
 *   - player.ts:703-717 maskBlock：criminal → 「已经戴着面具了」（不是「不能摘下」；城内无摘面具路径）
 *   - player.ts:719-724 putOnMask → 完成时 setIdentity(criminal)
 *
 * 口径：硬判据 = 身份始终 criminal、按 T 不进入 maskUp；提示文案与越肩翻转只做 info（措辞会变、X 用途已变）。
 * 前置：selfScene（test.use scene:false + cases.json）；GM 仅身份 setup/restore。
 * 证据：00-env / 100-t / 100-x + result.json（中文 steps/shots），先落盘再断言。
 */
const SCENE_ID = "roam";
const SCENE_NAME = "迈阿密";

const steps = [];
const shots = [];

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-100",
      name: "城内再按T不切回普通游客",
      module: "身份与通缉",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
    }, null, 2));
  } catch { /* ignore */ }
};

const addStep = (testInfo, name, status, message) => {
  name = humanStepName(name);
  message = humanStepMessage(message);
  steps.push({ name, status, message, durationMs: null });
  console.log(new Date().toISOString(), "[chain]", `步骤 ${steps.length} ${status} ${name} | ${message}`);
  saveResult(testInfo);
};

const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 2; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(200);
  }
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  shots.push({ name, label, path: file, size });
  await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return file;
};

// 读运行时改键覆盖与相机越肩角度：用于记录 X 的实际用途，避免沿用旧产品认知
const readViewState = (page) => page.evaluate(() => {
  let overrides = null;
  try { overrides = JSON.parse(localStorage.getItem("robrun.keymap.v1") || "null"); } catch { overrides = "parse-error"; }
  return {
    shoulder: window.__view?.shoulder ?? null,
    shoulderKey: overrides?.shoulder ?? "KeyX",
    sprayWheelKey: overrides?.sprayWheel ?? "",
    overrides,
  };
}).catch(() => ({ shoulder: null, shoulderKey: "KeyX", sprayWheelKey: "", overrides: null }));

// 状态归一：记录「执行前」身份（必须在 ensureCriminal 之前），afterEach 恢复
let identityBefore = null;
let godGuard = null;

test.describe.configure({ retries: 0 });
test.use({ scene: false }); // selfScene：由 spec 的 initTestEnv 统一初始化，fixture 不预切

test.describe("ROW-100 城内再按T不切回普通游客", () => {
  test.afterEach(async ({ game }, testInfo) => {
    if (godGuard) {
      const godRestore = await restoreGodGuard(game.page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      godGuard = null;
      testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${godRestore.before} after=${godRestore.after} ok=${godRestore.ok} method=${godRestore.action}${godRestore.reason ? ` reason=${godRestore.reason}` : ""}` });
    }
    if (!identityBefore) return;
    const restore = await restoreIdentity(game.page, identityBefore).catch((err) => ({ ok: false, error: String(err?.message ?? err) }));
    const after = await readMaskState(game.page).catch(() => null);
    console.log(new Date().toISOString(), "[chain]", "identity-restore", JSON.stringify({
      to: identityBefore, ok: restore?.ok !== false, after: after?.identity ?? null,
    }));
    testInfo.annotations.push({
      type: "text-check",
      description: `state-normalize: 恢复身份 ${identityBefore}（${after?.identity === identityBefore ? "ok" : "失败"}，after=${after?.identity ?? "unknown"}）`,
    });
  });

  test("红名再按 T / X：身份仍 criminal，不进入 maskUp", async ({ game }, testInfo) => {
    test.setTimeout(240_000);
    const { page } = game;
    saveResult(testInfo); // 早期 skip 也留 result.json

    await test.step("场景 + 身份 + 开阔点前置", async () => {
      const init = await initTestEnv(page, SCENE_ID, {
        resetStory: false, // 只读用例：不重置剧情
        force: true,
        ensureOnFoot: true,
        testInfo,
        why: "ROW-100",
      });
      if (!init.ok) {
        addStep(testInfo, "场景 + 身份 + 开阔点前置", "skipped", `initTestEnv(${SCENE_ID}) 失败：${init.reason}`);
        throw new Error( `data-precondition: 环境初始化失败（${init.reason}）`);
      }
      await ensureScene(page, { test, testInfo, locId: SCENE_ID, nameIncludes: SCENE_NAME, reason: "ROW-100" });
      godGuard = await beginGodGuard(page, { why: "ROW-100" });
      testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
      // 先记录原身份，再建红名；否则 afterEach 会把账号留在 criminal
      const before = await readMaskState(page);
      identityBefore = before?.identity ?? "civilian";
      const crim = await ensureCriminal(page);
      if (!crim.ok) {
        addStep(testInfo, "场景 + 身份 + 开阔点前置", "skipped", `identity 无法建立红名（${crim.reason ?? crim.method}）`);
        throw new Error( `data-precondition: identity 无法建立红名（${crim.reason ?? crim.method}）`);
      }
      await prepareOpenSpot(page, { test, testInfo, reason: "ROW-100" });
      const view = await readViewState(page);
      await shot(page, testInfo, "00-env.png", "场景与开阔点就绪");
      addStep(testInfo, "场景 + 身份 + 开阔点前置", "passed",
        `场景=${SCENE_ID}（${SCENE_NAME}）身份=红名劫匪 建立方式=${crim.method} 原身份=${identityBefore ?? "未知"} X键=切换越肩(${view.shoulderKey}) 喷漆键=${view.sprayWheelKey || "无"} 开阔点=已选`);
    });

    const start = await readMaskState(page);
    if (start?.identity !== "criminal") {
      addStep(testInfo, "身份基线", "skipped", `起始 identity 非 criminal（${start?.identity}）`);
      throw new Error( `data-precondition: 起始 identity 非 criminal（${start?.identity}）`);
    }

    // 按 T：红名再按 T 不应进入 maskUp（状态驱动轮询 1s，避免固定 sleep 漏掉延迟启动）
    // aliveProbe:false —— T 不依赖移动，W 探针在刚切图/贴模时会 0 位移误判（ROW-100 实测 skip）
    await act(page, async () => { await page.keyboard.press("t"); }, { reason: "100-press-T", aliveProbe: false });
    let afterT = await readMaskState(page);
    const t0 = Date.now();
    while (Date.now() - t0 < 1_000) {
      if (afterT?.action?.kind === "maskUp") break;
      await page.waitForTimeout(80);
      afterT = await readMaskState(page);
    }
    await shot(page, testInfo, "100-t.png", "按 T 之后");
    if (!afterT) {
      addStep(testInfo, "按 T", "skipped", "按 T 后读取状态为空（页面/场景重载中）");
      throw new Error( "data-precondition: 按 T 后读取状态为空（页面/场景重载中）");
    }
    const tToasts = (afterT.toasts ?? []).filter(Boolean);
    addStep(testInfo, "按 T", "passed",
      `身份=${afterT.identity} 动作=${afterT.action?.kind ?? "无"} 提示=${tToasts.join(" / ") || "无"}`);
    testInfo.annotations.push({ type: "text-check", description: `T-toasts: ${JSON.stringify(tToasts)}` }); // A1
    expect(afterT.identity, `按 T 后身份应仍为 criminal（=${afterT.identity}）`).toBe("criminal"); // A2
    expect(afterT.action, `按 T 不应进入 maskUp 动作（action=${JSON.stringify(afterT.action)}）`).toBeNull(); // A3

    // 按 X：当前产品 X=切换越肩（input.ts:1194-1195），不碰身份；记录 shoulder 是否翻转
    const viewPreX = await readViewState(page);
    await act(page, async () => { await page.keyboard.press("x"); }, { reason: "100-press-X", aliveProbe: false });
    await page.waitForTimeout(400);
    const afterX = await readMaskState(page);
    const viewPostX = await readViewState(page);
    await shot(page, testInfo, "100-x.png", "按 X 之后");
    if (!afterX) {
      addStep(testInfo, "按 X", "skipped", "按 X 后读取状态为空（页面/场景重载中）");
      throw new Error( "data-precondition: 按 X 后读取状态为空（页面/场景重载中）");
    }
    const shoulderFlipped = viewPreX.shoulder !== null && viewPostX.shoulder !== null && viewPreX.shoulder !== viewPostX.shoulder;
    addStep(testInfo, "按 X", "passed",
      `身份=${afterX.identity} 动作=${afterX.action?.kind ?? "无"} 越肩=${viewPreX.shoulder ?? "未知"}→${viewPostX.shoulder ?? "未知"}（${shoulderFlipped ? "已翻转=按键生效" : "未翻转=可能改键/遮挡，仅记录"}）`);
    testInfo.annotations.push({
      type: "text-check",
      description: `X-key: 切换越肩（${viewPreX.shoulderKey}）| shoulder ${viewPreX.shoulder ?? "?"}→${viewPostX.shoulder ?? "?"} | overrides=${JSON.stringify(viewPreX.overrides)}`,
    }); // A5

    // 输入活性：本用例是负向断言（身份不变），按键完全没生效也会「通过」，所以要有至少一个产品反应
    const toastHasMask = tToasts.some((t) => /面具/.test(t));
    const inputLive = shoulderFlipped || toastHasMask;
    if (!inputLive) {
      addStep(testInfo, "输入活性", "skipped", `T 无「面具」提示且 X 未切越肩（按键可能未生效：改键/焦点/遮挡）`);
      throw new Error( `data-precondition: 输入未激活（T 提示=${tToasts.join("/") || "无"}，X shoulder ${viewPreX.shoulder ?? "?"}→${viewPostX.shoulder ?? "?"}）`);
    }
    addStep(testInfo, "输入活性", "passed", `T 提示${toastHasMask ? "有" : "无"}；X 越肩${shoulderFlipped ? "已翻转" : "未翻转"}（至少一项生效）`);

    expect(afterX.identity, `按 X 后身份应仍为 criminal（=${afterX.identity}）`).toBe("criminal"); // A4

    // 先校验证据完整性并落盘汇总，再进业务断言：断言失败时证据也可用
    const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "证据截图", badShots.length ? "failed" : "passed", `共 ${shots.length} 张截图`);
    expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    await testInfo.attach("ROW-100-summary", {
      body: JSON.stringify({
        identityBefore, start, afterT, afterX,
        xKey: { before: viewPreX, after: viewPostX, shoulderFlipped },
        shots: shots.map((s) => ({ name: s.name, size: s.size })),
      }, null, 2),
      contentType: "application/json",
    });
    saveResult(testInfo);
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
