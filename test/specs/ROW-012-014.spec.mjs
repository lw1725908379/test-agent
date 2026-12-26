/**
 * ROW-012-014 红名号序章串联：重置到起点 → 交谈 → 踢翻餐盘 → 回话 → 乘艇 → 到达火烈鸟礁（motel）
 * 一句话目的：单 test 从序章起点串行推进 012→013→014 三个剧情依赖校验点，一次前置、全程走位优先 + UI 桥/TP 兜底，验证 kol / prison_spit / prison_escaped / loc= motel / guide.done（prison_talk、prison_spit、prison_escape）。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 串联原因：012→013→014 共享同一条一次性序章状态链（kol=0 → 交谈 kol=1 → 踢盘 prison_spit>0 → 回话 kol>=2 → 乘艇突围），
 *     且重置接口 gm.guide.reset 没有 kol=1 / kol>=2 档位，拆开执行必须重复 reset + 交谈 + 踢盘；
 *   - 一次前置：preparePrisonStory(require:"start") 负责全部环境准备（见 S0），不手写登录/切图/TP，不依赖 fixture 预切场景（test.use({ scene: false })）；
 *   - 走位为主、TP 仅兜底：talkOrLegacy / actOrLegacy 先走 UI 桥（interact-walk --reach-only 走到位 → readInteraction 读 loc.menuOf 选项 →
 *     actMenu(`inter:<point>`) / advanceDialogue 按答案推进，via 为 walk 或 tp），未达 isDone 再回退 interactWithFallback（interact-walk 走位，
 *     走位未达判据才 readInteractable → findStandFor 实时查点 TP → faceTarget → 二次交互；via 记 legacy:walk / legacy:tp-fallback / legacy:walk-failed / legacy:tp-failed）；
 *     intro 态（realm=""）服务端拒绝 GM 传送，walk-failed 必须留在 steps 里可见；
 *   - 全部等待由产品状态驱动：isDone 用 guideFlags.kol / stats.prison_spit；expect.poll 分别 3s/8s/6s；advanceRed(90_000,{chooseRealm:RN_REALM||"5"}) 选「从可选项中挑选」→ 选州服 → 确认突围（realm.escapeTo 真实入州并封账）并轮询 loc 到 motel 或 90s 超时；
 *     waitForLoc("motel", 60_000) 每 1.5s 读 readState().locId；无固定 sleep 当就绪判据（closeIntro 的按 E 间隔 1.2s 仅作按键防抖）；
 *   - 硬断言只读产品状态：guideFlags.kol、guideDone、stats.prison_spit、stats.prison_escaped、locId、talk1.opened；
 *     文案/提示/任务卡只记 info（quest-after-talk 通过 text-check annotation + [chain] 日志记录，不判失败；prompt 标题只进 steps/annotation）；
 *   - 先执行并逐步截图、result.json 与 steps 附件落盘，最后统一断言；DEBUG（RN_DEBUG=1）仅输出弱日志/annotation 后提前 return。
 *
 * 业务流（单 test，一次前置）：
 *
 * S0 前置（一次）
 *   前置：test.use({ scene: false })；页面可读到 openid 或可由 .session/game-session.json、RN_SESSION_TOKEN 注入；
 *         默认 RN_NO_STORY_RESET 未置位（允许 gm.guide.reset 重置）。
 *   动作：preparePrisonStory(page, { require: "start", testInfo })（flows/story.mjs）：readState 判定 require=start
 *         （kol===0 && prison_spit===0 && prison_escaped===0）；已在 prison 且满足 → enterScene("prison") 仅做就绪确认（reset=false, how=already）；
 *         不满足 → leaveScene(30s) → gmResetStory(mode=prison) → enterScene("prison", { force:true, direct:true }) 直连 intro 场景 URL → waitRequirement(start, 5s)。
 *         随后 readState(before)，hasInter("tattooist") / hasInter("prison_spit")，closeIntro()（clearOcclusion allowPromptMenu + .dialog-shell 按 E 最多 3 次）。
 *   断言：prep.ok 为真（否则整链 skip）；before.locId==="prison"；before.stats.prison_escaped===0；before.guideFlags.kol===0；before.stats.prison_spit===0；
 *         hasInter("tattooist") && hasInter("prison_spit")（否则 skip）。
 *   证据：00-scene-ready.png（场景就绪整页截图）；attach "before"（before 状态 JSON）；annotation `story: reset=… how=… in Nms`；[chain] state-prep/state-before 日志。
 *   结果：红名号起点档位（prison / kol=0 / spit=0 / escaped=0），可进入 012 交谈。
 *
 * A1 ROW-012 交谈（烙印经纪人，kol=1）
 *   前置：S0 完成，kol=0，交互点 tattooist 存在。
 *   动作：talkOrLegacy(page, "tattooist", { route: "spawn_to_tattooist", args: ["--shots=…"], isDone: readState().guideFlags.kol >= 1 })：
 *         talkUi 走位到点（interact-walk --reach-only）→ readInteraction(loc.menuOf) 取首个未 blocked 选项（prefer /speak|交谈|talk/i）→
 *         actMenu(`inter:tattooist`) → advanceDialogue 逐段推进（单次打开最多 8 段、最多重开 3 次，每次以 isDone 判定结束）；
 *         UI 未达 isDone 回退 interactWithFallback（走位 → TP 兜底 → 二次交互）；记录 via / prompt / opened / ms。
 *   断言：afterTalk.guideFlags.kol >= 1（前置硬期待，未达即 failed）；A2 soft talk1.opened === true；A1 soft after.guideDone 含 prison_talk（链尾统一断言）。
 *   证据：01-talk.png；annotation `talk: via=… kol=… quest=…`；[chain] state-talk 日志。
 *   结果：kol>=1，任务目标切到「挑衅转播镜头」（quest 文案仅 info）。
 *
 * A2 ROW-013-a 餐盘长按踢翻（prison_spit 增加）
 *   前置：上步 kol>=1；交互点 prison_spit 存在；beforeSpit = readState() 记录 prison_spit 初值。
 *   动作：actOrLegacy(page, "prison_spit", { route: "tattooist_to_tray", args: ["--hold-ms=1600", "--shots=…"], holdMs: 1600,
 *         isDone: stats.prison_spit > beforeSpit.stats.prison_spit, prefer: /spit|踢|use|使用/i })：actPointUi 走位/TP → readInteraction 选匹配选项 →
 *         readActionKey(page,"interact") 取交互键 → keyboard.down 1600ms（覆盖 0.8s 搜索/长按动作）→ keyboard.up → 轮询 isDone（12 × 250ms）；
 *         未达判据则 interactWithFallback(page, "prison_spit", { route: "tattooist_to_tray", args: ["--hold-ms=1600"], isDone: spitDone }) 重试一次。
 *   断言：A3 hard afterSpit.stats.prison_spit > beforeSpit.stats.prison_spit；A4 soft after.guideDone 含 prison_spit（链尾统一断言）。
 *   证据：02-spit.png；annotation `spit: prompt=… stat=初值->终值 inReach=…`；[chain] state-spit 日志。
 *   结果：餐盘已踢翻，prison_spit 增加。
 *
 * A3 ROW-013-b 回话（kol>=2，目标转为乘艇）
 *   前置：A2 完成；交互点 tattooist 存在。
 *   动作：talkOrLegacy(page, "tattooist", { route: "tray_to_tattooist", args: ["--shots=…"], isDone: readState().guideFlags.kol >= 2 })；
 *         随后 expect.poll(readState().guideFlags.kol, { timeout: 8_000 }) >= 2。
 *   断言：expect.poll kol>=2（8s，超时即 failed）；A9 hard afterReply.guideFlags.kol >= 2（链尾统一断言）。
 *   证据：03-reply.png；annotation `reply: kol=… quest=…`；[chain] state-reply 日志。
 *   结果：kol>=2，教程目标变为「乘偷渡艇突围」。
 *
 * A4 ROW-014 快艇码头乘艇 → 到达火烈鸟礁（motel）
 *   前置：A3 完成（kol>=2）；交互点 exit_e 存在。
 *   动作：actOrLegacy(page, "exit_e", { route: "spawn_to_boat", args: ["--shots=…"], isDone: async () => true })：到点后读菜单选项并触发 exit_e 交互
 *         （isDone 恒真，仅表示动作已发出；是否上艇/过场由后续状态等待确认）→ advanceRed(90_000)（advance-red.mjs 每 1.2s 找可见红色主按钮或
 *         「进入/出发/确认/继续/知道了/乘艇/最近的州」按钮点击、否则按 Enter，直到 loc==="motel" 或 90s，CLI 超时 120s）→
 *         waitForLoc(page, "motel", 60_000)（每 1.5s 读 readState().locId 直到 motel 或 60s）。
 *   断言：A5 hard expect.poll 6s stats.prison_escaped > 0；A6 hard arrived.locId === "motel"；A7 hard expect.poll 6s guideDone 含 prison_escape。
 *   证据：04-boat.png（码头乘艇动作后）、05-arrived.png（到达火烈鸟礁后）；[chain] state-boat/state-arrived 日志。
 *   结果：乘艇突围成功，场景为 motel，guide.done 含 prison_escape。
 *
 * Z 收尾
 *   前置：A1–A4 已执行（部分步骤失败也尽量走到收尾）。
 *   动作：写 result.json（steps 1–6：剧情前置/交谈/餐盘踢翻/回话/快艇码头乘艇/到达火烈鸟礁；shots 6 张）；attach "steps" JSON
 *         （before/afterTalk/beforeSpit/afterSpit/afterReply/after/talk1/spit/reply/boat/advanced/arrived）；annotation `result: …`、
 *         `quest-after-talk（info，不计失败）: …`、`done: … in Nms`；DEBUG（RN_DEBUG=1）记录 debug annotation 与日志后 return（弱断言，不执行下方验收断言）。
 *   断言：按 A1→A2→A3→A4→A5→A6→A7→A8(info)→A9 顺序统一断言（见「断言顺序」）。
 *   证据：result.json；06 张截图（见证据清单）；steps 附件。
 *   结果：判定 passed/failed；本用例只改序章剧情进度，无背包/身份/武器副作用需要恢复。
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：preparePrisonStory 失败（leave:… / gm.guide.reset:… / enterScene 的 scene:…（direct-url 进 prison 未就绪）/ state-not-satisfied(start)）
 *            → 整链 `data-precondition: 剧情前置无法建立（${prep.reason}）` skip；
 *   - state：默认对已交谈/已踢盘/已越狱到 motel 的账号会先 leaveScene + gm.guide.reset(prison) 重置回起点（不 skip）；
 *            仅 RN_NO_STORY_RESET=1 时不重置，require=start 不满足 → prep.ok=false（reason `not-satisfied(start) & RN_NO_STORY_RESET=1`）→ 整链 skip
 *            （对应 assert.json already-complete / state 条目）；页面无 openid → prep.reason=openid-missing → 整链 skip；
 *            前置后 locId/kol/prison_spit/prison_escaped 不满足起点是硬断言失败（不是 skip）；
 *   - input：重置后场景交互表缺 tattooist 或 prison_spit（hasInter 为 false，常见为不在 prison）→ `data-precondition: 不在红名号（loc=${before.locId}）` skip；
 *            动作内 isDone 未推进（走位/菜单/长按未命中，via=legacy:walk-failed/tp-failed）表现为步骤 failed 与后续断言失败，不静默跳过；
 *   - inventory：无。
 *
 * 资源预算：无一次性资源（不消耗 GM 物品/容器/门/存档槽；唯一副作用是序章剧情进度，由 preparePrisonStory 每次自重置保证可复现与可重复执行）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-scene-ready.png、01-talk.png、02-spit.png、03-reply.png、04-boat.png、05-arrived.png
 *
 * 断言顺序：每步动作前后截图/写 result.json + attach，最后统一断言（硬断言只读产品状态；文案只 info）：
 *   A1 soft guideDone 含 prison_talk → A2 soft talk1.opened===true → A3 hard stats.prison_spit 增加（> beforeSpit.stats.prison_spit）→
 *   A4 soft guideDone 含 prison_spit → A5 hard poll 6s stats.prison_escaped > 0 → A6 hard locId==="motel" →
 *   A7 hard poll 6s guideDone 含 prison_escape → A8 info quest-after-talk 匹配 /挑衅转播镜头/（只记 annotation/log）→ A9 hard guideFlags.kol >= 2。
 *   注意：DEBUG 模式只跑弱记录提前返回；断言前先落盘 result.json 与 steps 附件。
 *
 * 预期耗时：约 3–5 分钟（reset + direct-url 进 prison + pending 约 40–90s；交谈走位/对话 30–60s；餐盘踢翻 20–40s；回话 15–35s；
 *   码头乘艇 30–60s；advanceRed ≤90s + waitForLoc ≤60s；每次 legacy interact CLI 单次超时 240s；受全局 test timeout 300s 约束）。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { advanceRed, closeIntro, hasInter, readState, waitForLoc } from "../flows/prologue.mjs";
import { preparePrisonStory } from "../flows/story.mjs";
import { interactWithFallback } from "../flows/interact-fallback.mjs";
import { talkOrLegacy, actOrLegacy } from "../flows/interact-ui.mjs";

const DEBUG = process.env.RN_DEBUG === "1";
// 监狱船甲板 A* 会误报：TP 失败时回退录制路线（spawn → 烙印经纪人）
const NPC_ROUTE = "spawn_to_tattooist";

// 完整序章：脚本自包含，先 gm.guide.reset(prison) 回到起点，再按 012→013→014 顺序推进
test.use({ scene: false });

test.describe("ROW-012-014 红名号序章串联", () => {
  test("重置 → 交谈 → 踢翻餐盘 → 回话 → 乘艇 → 到达火烈鸟礁", async ({ game }, testInfo) => {
    const { page } = game;
    const t0 = Date.now();
    const log = (...args) => console.log(new Date().toISOString(), "[chain]", ...args);
    const logState = (tag, st, extra = {}) => log(tag, JSON.stringify({
      loc: st.locId, pos: st.pos ?? null, kol: st.guideFlags?.kol,
      spit: st.stats?.prison_spit, escaped: st.stats?.prison_escaped,
      done: (st.guideDone ?? []).filter((x) => String(x).startsWith("prison")),
      quest: (st.quest || "").slice(0, 60), ...extra,
    }));
    const logShot = (file, label) => { let size = 0; try { size = fs.statSync(file).size; } catch { size = 0; } log("shot", label, size, file); };

    // ① 剧情前置：require=start 在账号不是「kol=0/spit=0/escaped=0」时强制 gm.guide.reset(prison)。
    //    重置接口没有节点档位，到「挑衅转播镜头」只能 reset 后谈一次。
    const prep = await preparePrisonStory(page, { require: "start", testInfo });
    testInfo.annotations.push({ type: "text-check", description: `story: reset=${prep.reset} | ${prep.how} in ${prep.ms}ms` });
    if (!prep.ok) throw new Error( `data-precondition: 剧情前置无法建立（${prep.reason}）`);

    const before = await readState(page);
    logState("state-prep", before, { reset: prep.reset, how: prep.how });
    expect(before.locId, "前置后应在红名号").toBe("prison");
    expect(before.stats.prison_escaped, "前置后 escaped 应回到 0").toBe(0);
    expect(before.guideFlags.kol, "前置后应回到未交谈（kol=0）").toBe(0);
    expect(before.stats.prison_spit, "前置后餐盘应未踢").toBe(0);
    if (!(await hasInter(page, "tattooist")) || !(await hasInter(page, "prison_spit"))) {
      throw new Error( `data-precondition: 不在红名号（loc=${before.locId}）`);
    }
    await closeIntro(page);

    const sceneShot = testInfo.outputPath("00-scene-ready.png");
    await page.screenshot({ path: sceneShot }).catch(() => undefined);
    logState("state-before", before, { prep: prep.how });
    logShot(sceneShot, "00-scene-ready");
    await testInfo.attach("before", { body: JSON.stringify(before, null, 2), contentType: "application/json" });

    // ② ROW-012：走位到烙印经纪人并交谈（kol=1）。走位为主；只有走位没到位才实时查点 TP 兜底。
    const talkStart = Date.now();
    const talk1 = await talkOrLegacy(page, "tattooist", {
      route: NPC_ROUTE,
      args: [`--shots=${testInfo.outputPath("shots-talk")}`],
      isDone: async () => (await readState(page)).guideFlags.kol >= 1,
    });
    const afterTalk = await readState(page);
    expect(afterTalk.guideFlags.kol, "交谈后 kol 应 >=1").toBeGreaterThanOrEqual(1);
    const talkMs = Date.now() - talkStart;
    const talkShot = testInfo.outputPath("01-talk.png");
    await page.screenshot({ path: talkShot }).catch(() => undefined);
    logState("state-talk", afterTalk, { via: talk1.via, prompt: talk1.prompt?.title ?? null, opened: talk1.opened ?? null, ms: talkMs });
    logShot(talkShot, "01-talk");
    testInfo.annotations.push({ type: "text-check", description: `talk: via=${talk1.via} kol=${afterTalk.guideFlags.kol} quest=${(afterTalk.quest || "-").slice(0, 60)}` });

    // ③ ROW-013-a：餐盘长按踢翻（0.8s 搜索；hold 1600ms 覆盖）。走位为主，TP 兜底。
    const spitStart = Date.now();
    const beforeSpit = await readState(page);
    const spitArgs = ["--hold-ms=1600", `--shots=${testInfo.outputPath("shots-spit")}`];
    const spitDone = async () => (await readState(page)).stats.prison_spit > beforeSpit.stats.prison_spit;
    let spit = await actOrLegacy(page, "prison_spit", { route: "tattooist_to_tray", args: spitArgs, holdMs: 1600, isDone: spitDone, prefer: /spit|踢|use|使用/i });
    let afterSpit = await readState(page);
    if (!(await spitDone())) {
      spit = await interactWithFallback(page, "prison_spit", { route: "tattooist_to_tray", args: ["--hold-ms=1600"], isDone: spitDone });
      afterSpit = await readState(page);
    }
    const spitMs = Date.now() - spitStart;
    const spitShot = testInfo.outputPath("02-spit.png");
    await page.screenshot({ path: spitShot }).catch(() => undefined);
    logState("state-spit", afterSpit, { via: spit.via, prompt: spit.prompt?.title ?? null, inReach: spit.inReach ?? null, ms: spitMs });
    logShot(spitShot, "02-spit");
    testInfo.annotations.push({
      type: "text-check",
      description: `spit: prompt=${spit.prompt?.title ?? "none"} stat=${beforeSpit.stats.prison_spit}->${afterSpit.stats.prison_spit} inReach=${JSON.stringify(spit.inReach)}`,
    });

    // ④ ROW-013-b：回话（对话可能一路推进到越狱档，kol>=2 即可）。走位为主，TP 兜底。
    const replyStart = Date.now();
    const reply = await talkOrLegacy(page, "tattooist", {
      route: "tray_to_tattooist",
      args: [`--shots=${testInfo.outputPath("shots-reply")}`],
      isDone: async () => (await readState(page)).guideFlags.kol >= 2,
    });
    await expect.poll(async () => (await readState(page)).guideFlags.kol, { timeout: 8_000 }).toBeGreaterThanOrEqual(2);
    const afterReply = await readState(page);
    const replyMs = Date.now() - replyStart;
    const replyShot = testInfo.outputPath("03-reply.png");
    await page.screenshot({ path: replyShot }).catch(() => undefined);
    logState("state-reply", afterReply, { via: reply.via, opened: reply.opened ?? null, ms: replyMs });
    logShot(replyShot, "03-reply");
    testInfo.annotations.push({ type: "text-check", description: `reply: kol=${afterReply.guideFlags.kol} quest=${(afterReply.quest || "-").slice(0, 60)}` });

    // ⑤ ROW-014：走舷梯到快艇码头 → 乘艇 → 火烈鸟礁。走位为主，TP 兜底。
    const boatStart = Date.now();
    const boat = await actOrLegacy(page, "exit_e", {
      route: "spawn_to_boat",
      args: [`--shots=${testInfo.outputPath("shots-boat")}`],
      isDone: async () => true,
    });
    const boatShot = testInfo.outputPath("04-boat.png");
    await page.screenshot({ path: boatShot }).catch(() => undefined);
    logState("state-boat", afterReply, { via: boat.via, prompt: boat.prompt?.title ?? null, inReach: boat.inReach ?? null, opened: boat.opened ?? null });
    logShot(boatShot, "04-boat");
    testInfo.annotations.push({
      type: "text-check",
      description: `boat: prompt=${boat.prompt?.title ?? "none"} inReach=${JSON.stringify(boat.inReach)} opened=${boat.opened ?? "?"}`,
    });
    const advanced = await advanceRed(90_000, { chooseRealm: process.env.RN_REALM || "5" });
    const arrived = await waitForLoc(page, "motel", 60_000);
    const boatMs = Date.now() - boatStart;
    const arrivedShot = testInfo.outputPath("05-arrived.png");
    await page.screenshot({ path: arrivedShot }).catch(() => undefined);
    logShot(arrivedShot, "05-arrived");

    const after = await readState(page);
    const steps = [
      {
        index: 1,
        name: "剧情前置：重置到起点 + 进入红名号",
        status: prep.ok ? "passed" : "failed",
        durationMs: prep.ms,
        message: `reset=${prep.reset} how=${prep.scene?.how ?? prep.how} loc=${before.locId} kol=${before.guideFlags.kol} spit=${before.stats.prison_spit}`,
      },
      {
        index: 2,
        name: "交谈：走位到烙印经纪人（TP 兜底，kol=1）",
        status: afterTalk.guideFlags.kol >= 1 ? "passed" : "failed",
        durationMs: talkMs,
        message: `via=${talk1.via}${talk1.tp ? ` tp=${talk1.tp.ok ? "ok" : talk1.tp.reason}` : ""} prompt=${talk1.prompt?.title ?? "-"} kol=${afterTalk.guideFlags.kol} quest=${(afterTalk.quest || "-").slice(0, 40)}`,
      },
      {
        index: 3,
        name: "餐盘长按踢翻",
        status: (afterSpit.stats.prison_spit ?? 0) > (beforeSpit.stats.prison_spit ?? 0) ? "passed" : "failed",
        durationMs: spitMs,
        message: `via=${spit.via} stat=${beforeSpit.stats.prison_spit}->${afterSpit.stats.prison_spit} prompt=${spit.prompt?.title ?? "-"} inReach=${JSON.stringify(spit.inReach)}`,
      },
      {
        index: 4,
        name: "回话（目标转为乘艇）",
        status: afterReply.guideFlags.kol >= 2 ? "passed" : "failed",
        durationMs: replyMs,
        message: `via=${reply.via} kol=${afterReply.guideFlags.kol} opened=${reply.opened ?? "?"} quest=${(afterReply.quest || "-").slice(0, 40)}`,
      },
      {
        index: 5,
        name: "快艇码头乘艇",
        status: boat.prompt || boat.opened ? "passed" : "failed",
        durationMs: boatMs,
        message: `via=${boat.via} prompt=${boat.prompt?.title ?? "-"} inReach=${JSON.stringify(boat.inReach)} advanced=${JSON.stringify(advanced).slice(0, 80)}`,
      },
      {
        index: 6,
        name: "到达火烈鸟礁（motel）",
        status: arrived.locId === "motel" ? "passed" : "failed",
        durationMs: null,
        message: `loc=${arrived.locId} escaped=${after.stats.prison_escaped} done=${(after.guideDone || []).filter((id) => id.startsWith("prison")).join(",")}`,
      },
    ];
    logState("state-arrived", after, { advanced: advanced ?? null, arrived: arrived.locId, ms: Date.now() - t0 });
    for (const st of steps) log(`step ${st.index} ${st.status} ${st.name} | ${st.message}`);
    const resultFile = testInfo.outputPath("result.json");
    fs.writeFileSync(resultFile, JSON.stringify({
      caseId: "ROW-012-014",
      name: "红名号序章串联：交谈 → 踢翻餐盘 → 回话 → 乘艇 → 火烈鸟礁",
      module: "序章 / 红名号",
      steps,
      shots: [
        { label: "场景就绪（重置后）", path: sceneShot },
        { label: "与烙印经纪人交谈", path: talkShot },
        { label: "餐盘踢翻", path: spitShot },
        { label: "回话", path: replyShot },
        { label: "快艇码头", path: boatShot },
        { label: "到达火烈鸟礁", path: arrivedShot },
      ].filter((item) => item.path),
    }, null, 2));
    testInfo.annotations.push({ type: "text-check", description: `result: ${resultFile}` });
    await testInfo.attach("steps", {
      body: JSON.stringify({ before, afterTalk, beforeSpit, afterSpit, afterReply, after, talk1, spit, reply, boat, advanced, arrived }, null, 2),
      contentType: "application/json",
    });

    if (DEBUG) {
      testInfo.annotations.push({ type: "debug", description: "RN_DEBUG=1（弱断言，仅记录）" });
      console.log("ROW-012-014 debug", JSON.stringify({
        talk: { kol: afterTalk.guideFlags.kol, prompt: talk1.prompt?.title },
        spit: afterSpit.stats.prison_spit,
        replyKol: afterReply.guideFlags.kol,
        boat: { prompt: boat.prompt?.title, inReach: boat.inReach },
        advanced,
        arrived: arrived.locId,
      }));
      return;
    }

    // 断言与 ROW-012-014.assert.json 对齐（A1..A7）
    expect.soft(after.guideDone, "guide.done 应包含 prison_talk").toContain("prison_talk"); // A1
    expect.soft(talk1.opened, "首次交谈应打开对话").toBe(true); // A2
    expect(afterSpit.stats.prison_spit, "餐盘应被踢翻（prison_spit 增加）").toBeGreaterThan(beforeSpit.stats.prison_spit); // A3
    expect.soft(after.guideDone, "guide.done 应包含 prison_spit").toContain("prison_spit"); // A4
    await expect.poll(async () => (await readState(page)).stats.prison_escaped, { timeout: 6_000 }).toBeGreaterThan(0); // A5
    expect(arrived.locId, "应到达火烈鸟礁（motel）").toBe("motel"); // A6
    await expect.poll(async () => (await readState(page)).guideDone.includes("prison_escape"), { timeout: 6_000 }).toBe(true); // A7
    // 文案软校验（S15）：任务卡文案随账号序章进度/版本变化（新账号 rn_qa_010 交谈后是「前往快艇码头…」），只记录不判失败
    const questAfterTalk = String(afterTalk.quest ?? "").replace(/\s+/g, " ").trim();
    testInfo.annotations.push({ type: "text-check", description: `quest-after-talk（info，不计失败）: ${questAfterTalk || "无"}` });
    console.log(new Date().toISOString(), "[chain]", "quest-after-talk", questAfterTalk || "无");
    expect(afterReply.guideFlags.kol, "回话后 kol 应 >=2").toBeGreaterThanOrEqual(2);
    testInfo.annotations.push({ type: "text-check", description: `done: ${(after.guideDone || []).join(",")} in ${Date.now() - t0}ms` });
  });
});
