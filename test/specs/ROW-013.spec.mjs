/**
 * ROW-013 甲板餐盘踢翻后回话：重置到起点 → 交谈一次（kol=1）→ 餐盘长按踢翻（prison_spit 增加）→ 回话（kol>=2）→ 目标变为乘偷渡艇突围
 * 一句话目的：验证序章 013 链路：餐区长按踢翻餐盘生效（prison_spit 增加）、再次对话打开、kol>=2 且任务卡变为乘艇/快艇（文案仅 soft）。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 串联原因：重置接口 gm.guide.reset 只有 prison/lenny/skipAll 档位、没有 kol=1 档位，要到「餐盘可踢」必须先 reset 后交谈一次；
 *     故同一个 test 内按 交谈(kol=1) → 踢盘(spit 增加) → 回话(kol>=2) 顺序执行，不依赖上一条用例或 fixture 预切场景（test.use({ scene: false })）；
 *   - 一次前置：preparePrisonStory(require:"start") 负责重置与进入红名号（见 S0），不手写登录/切图/TP；
 *   - 走位优先、TP 兜底：三步均走 interactWithFallback（interact-walk 带录制 route + isDone 判定；走位未达判据才 readInteractable →
 *     findStandFor(dists 1.2/1.6/2.2, requireMenu:false, settleMs 250) → faceTarget(tolerance 0.08) → 二次 interact；via 记 walk / tp-fallback / walk-failed / tp-failed）；
 *     intro 态（realm=""）服务端拒绝 GM 传送，walk-failed 必须留在 steps 里可归因；
 *   - 全部等待由产品状态驱动：isDone 用 guideFlags.kol / stats.prison_spit；expect.poll kol>=2 6s；餐盘长按 1600ms 覆盖 0.8s 搜索动作，
 *     未达 spitDone 再以同样 --hold-ms=1600 重试一次（容忍偶发未触发）；
 *   - 硬断言只读产品状态：stats.prison_spit 增加、guideFlags.kol>=2；提示标题（A1）、opened（A3）、quest 文案（A5）均为 soft 或 annotation；
 *   - 先执行并逐步截图、result.json 与 steps 附件落盘，最后统一断言；DEBUG（RN_DEBUG=1）只输出弱日志/annotation 后提前 return。
 *
 * 业务流（单 test，一次前置）：
 *
 * S0 前置（一次）
 *   前置：test.use({ scene: false })；页面有 openid 或可由 .session/game-session.json、RN_SESSION_TOKEN 注入；默认允许重置（RN_NO_STORY_RESET 未置位）。
 *   动作：preparePrisonStory(page, { require: "start", testInfo })（require=start：kol===0 && prison_spit===0 && prison_escaped===0）：
 *         已在 prison 且满足 → enterScene("prison") 就绪确认（reset=false, how=already）；否则 leaveScene(30s) → gmResetStory(mode=prison) →
 *         enterScene("prison", { force:true, direct:true }) → waitRequirement(start, 5s)。
 *         随后 readState(before) → hasInter("tattooist") / hasInter("prison_spit") 守卫 → closeIntro()（clearOcclusion allowPromptMenu + .dialog-shell 按 E）→
 *         截图 00-scene-ready.png → attach "before"。
 *   断言：prep.ok 为真（否则整链 skip）；before.locId==="prison"；before.guideFlags.kol===0；before.stats.prison_spit===0；
 *         hasInter("tattooist") && hasInter("prison_spit")（否则 skip）。
 *   证据：00-scene-ready.png；attach "before"；annotation `story: reset=… | … in Nms`。
 *   结果：红名号起点档位（kol=0、prison_spit=0）。
 *
 * A1 交谈一次（把剧情推到 kol=1）
 *   前置：S0 完成；交互点 tattooist 存在。
 *   动作：interactWithFallback(page, "tattooist", { route: "spawn_to_tattooist", args: ["--shots=…"], isDone: readState().guideFlags.kol >= 1 })；
 *         读回 afterTalk = readState()；截图 01-talk.png；annotation `talk: via=… kol=… quest=…`。
 *   断言：expect(afterTalk.guideFlags.kol) >= 1（硬期待，未达即 failed）。
 *   证据：01-talk.png；interact-walk 在 shots-talk 目录的截图（随 steps 附件记录）。
 *   结果：kol=1，进入「挑衅转播镜头」阶段（任务文案仅 info）。
 *
 * A2 餐盘长按踢翻（ROW-013 验收核心）
 *   前置：A1 完成（kol>=1）；交互点 prison_spit 存在；beforeSpit = readState() 记录初始 prison_spit。
 *   动作：spit = interactWithFallback(page, "prison_spit", { route: "tattooist_to_tray", args: ["--hold-ms=1600", "--shots=…"],
 *         isDone: stats.prison_spit > beforeSpit.stats.prison_spit })；读回 afterSpit；若 !(await spitDone()) 再调用
 *         interactWithFallback(page, "prison_spit", { route: "tattooist_to_tray", args: ["--hold-ms=1600"], isDone: spitDone }) 重试一次并重读 afterSpit；
 *         截图 02-spit.png；annotation `spit: prompt=… stat=初值->终值 inReach=…`。
 *   断言：A2 hard afterSpit.stats.prison_spit > beforeSpit.stats.prison_spit；A1 soft spit.prompt?.title ?? "" 匹配 /甲板餐区|挑衅转播镜头/。
 *   证据：02-spit.png；interact-walk 在 shots-spit 目录的截图；annotation `spit: …`。
 *   结果：餐盘被踢翻，prison_spit 增加。
 *
 * A3 回话（目标变为乘偷渡艇突围）
 *   前置：A2 完成；交互点 tattooist 存在。
 *   动作：reply = interactWithFallback(page, "tattooist", { route: "tray_to_tattooist", args: ["--shots=…"], isDone: readState().guideFlags.kol >= 2 })；
 *         expect.poll(readState().guideFlags.kol, { timeout: 6_000 }) >= 2；after = readState()；截图 03-reply.png、04-quest.png。
 *   断言：A4 hard expect.poll kol>=2（6s）且末尾 expect(after.guideFlags.kol) >= 2；A3 soft reply.opened === true；
 *         A5 soft after.quest 匹配 /乘艇|快艇/。
 *   证据：03-reply.png（回话后）、04-quest.png（任务目标）；interact-walk shots-reply 目录截图。
 *   结果：kol>=2，教程目标变为乘偷渡艇突围。
 *
 * Z 收尾
 *   前置：A1–A3 已执行。
 *   动作：写 result.json（steps 1–4：剧情前置/交谈/餐盘踢翻/回话；shots 5 张过滤有效 path）；attach "steps" JSON
 *         （before/afterTalk/beforeSpit/afterSpit/after/talk1/spit/reply）；annotation `result: …`；
 *         DEBUG（RN_DEBUG=1）记录 debug annotation 与 [chain] 弱日志后 return（不执行验收断言）。
 *   断言：按 A1→A2→A3→A4→A5 统一断言（执行顺序见「断言顺序」）。
 *   证据：result.json；5 张截图（见证据清单）；steps 附件。
 *   结果：判定 passed/failed；本用例只推进序章进度，无物品/身份副作用需要恢复。
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：preparePrisonStory 失败（leave:… / gm.guide.reset:… / enterScene 的 scene:… / state-not-satisfied(start)）→
 *            整链 `data-precondition: 剧情前置无法建立（${prep.reason}）` skip；
 *   - state：默认对已交谈/已踢盘账号会先 leaveScene + gm.guide.reset(prison) 重置回起点（不 skip）；仅 RN_NO_STORY_RESET=1 时不重置，
 *            require=start 不满足 → prep.ok=false（reason `not-satisfied(start) & RN_NO_STORY_RESET=1`）→ 整链 skip
 *            （对应 assert.json already-complete / state 条目）；无 openid → prep.reason=openid-missing → 整链 skip；
 *            重置后 before 的 locId/kol/prison_spit 与 A1 后 kol>=1 是硬断言失败（不是 skip）；
 *   - input：hasInter("tattooist") 或 hasInter("prison_spit") 为 false → `data-precondition: 不在红名号（loc=${before.locId}）` skip；
 *            动作内走位/交互/长按未生效（via=tp-failed/walk-failed 或 prison_spit 未增加）表现为 failed，不静默跳过；
 *   - inventory：无。
 *
 * 资源预算：无一次性资源（不消耗 GM 物品/容器/门/存档槽；唯一副作用是序章剧情进度，由 preparePrisonStory 每次自重置保证可复现）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   当前 assert.json 未声明 evidence.screenshots（仅有遗留单数字段 evidence.screenshot:"spit.png"，与 A2 的 evidence "screenshot:spit.png"）；
 *   spec 实际截图：00-scene-ready.png、01-talk.png、02-spit.png、03-reply.png、04-quest.png（result.json shots）。
 *
 * 断言顺序：每步动作前后截图/写 result.json + attach，最后统一断言（硬断言只读产品状态；文案只 soft/info）：
 *   执行期：A1 后硬 expect kol>=1；A2 后硬 expect prison_spit 增加；A4 poll kol>=2（6s）；
 *   收尾（DEBUG 早退之后）按代码顺序：A2 hard stats.prison_spit 增加 → A3 soft reply.opened===true →
 *   A1 soft spit.prompt.title 匹配 /甲板餐区|挑衅转播镜头/ → A5 soft after.quest 匹配 /乘艇|快艇/ → 末尾硬断言 after.guideFlags.kol >= 2（A4 语义）。
 *
 * 预期耗时：约 2–4 分钟（reset + direct-url 进 prison + pending 约 40–90s；三段走位/交互各约 20–60s；长按 1.6s×1–2 次；
 *   截图/result.json/断言 <10s；每次 interact CLI 单次超时 240s；受全局 test timeout 300s 约束）。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { closeIntro, hasInter, readState } from "../flows/prologue.mjs";
import { preparePrisonStory } from "../flows/story.mjs";
import { interactWithFallback } from "../flows/interact-fallback.mjs";

const DEBUG = process.env.RN_DEBUG === "1";
// 监狱船甲板 A* 会误报：TP 失败时回退录制路线（spawn → 烙印经纪人）
const NPC_ROUTE = "spawn_to_tattooist";

// 剧情前置由 gm.guide.reset 负责（每次重置到起点），不走 fixture 自动换图
test.use({ scene: false });

test.describe("ROW-013 甲板餐盘踢翻后回话", () => {
  test("餐盘长按踢翻 → 回话 → 目标变为乘偷渡艇突围", async ({ game }, testInfo) => {
    const { page } = game;

    // 脚本必须独立：require=start 在账号不是「kol=0/spit=0/escaped=0」时强制 gm.guide.reset(prison)。
    // 重置接口没有 kol=1 档位（mode 只有 PRISON/LENNY/SKIP_ALL），所以到「挑衅转播镜头」只能 reset 后谈一次。
    const prep = await preparePrisonStory(page, { require: "start", testInfo });
    testInfo.annotations.push({ type: "text-check", description: `story: reset=${prep.reset} | ${prep.how} in ${prep.ms}ms` });
    if (!prep.ok) test.skip(true, `data-precondition: 剧情前置无法建立（${prep.reason}）`);

    const before = await readState(page);
    expect(before.locId, "前置后应在红名号").toBe("prison");
    expect(before.guideFlags.kol, "前置后应回到未交谈（kol=0）").toBe(0);
    expect(before.stats.prison_spit, "前置后餐盘应未踢").toBe(0);
    if (!(await hasInter(page, "tattooist")) || !(await hasInter(page, "prison_spit"))) {
      test.skip(true, `data-precondition: 不在红名号（loc=${before.locId}）`);
    }
    await closeIntro(page);

    const sceneShot = testInfo.outputPath("00-scene-ready.png");
    await page.screenshot({ path: sceneShot }).catch(() => undefined);
    await testInfo.attach("before", { body: JSON.stringify(before, null, 2), contentType: "application/json" });

    // ① 走位到烙印经纪人并交谈一次，把剧情推到 kol=1（「挑衅转播镜头」）。
    //    走位为主；只有走位没到位才实时查点 TP 兜底（intro 态 TP 会被服务端拒绝）。
    const talk1 = await interactWithFallback(page, "tattooist", {
      route: NPC_ROUTE,
      args: [`--shots=${testInfo.outputPath("shots-talk")}`],
      isDone: async () => (await readState(page)).guideFlags.kol >= 1,
    });
    const afterTalk = await readState(page);
    expect(afterTalk.guideFlags.kol, "交谈后 kol 应 >=1").toBeGreaterThanOrEqual(1);
    testInfo.annotations.push({ type: "text-check", description: `talk: via=${talk1.via} kol=${afterTalk.guideFlags.kol} quest=${(afterTalk.quest || "-").slice(0, 60)}` });
    const talkShot = testInfo.outputPath("01-talk.png");
    await page.screenshot({ path: talkShot }).catch(() => undefined);

    // ③ 餐盘长按踢翻（0.8s 搜索动作；走录制折线，hold 1600ms 覆盖搜索时长）。走位为主，TP 兜底。
    const beforeSpit = await readState(page);
    const spitArgs = ["--hold-ms=1600", `--shots=${testInfo.outputPath("shots-spit")}`];
    const spitDone = async () => (await readState(page)).stats.prison_spit > beforeSpit.stats.prison_spit;
    let spit = await interactWithFallback(page, "prison_spit", { route: "tattooist_to_tray", args: spitArgs, isDone: spitDone });
    let afterSpit = await readState(page);
    if (!(await spitDone())) {
      spit = await interactWithFallback(page, "prison_spit", { route: "tattooist_to_tray", args: ["--hold-ms=1600"], isDone: spitDone });
      afterSpit = await readState(page);
    }
    const spitShot = testInfo.outputPath("02-spit.png");
    await page.screenshot({ path: spitShot }).catch(() => undefined);
    testInfo.annotations.push({
      type: "text-check",
      description: `spit: prompt=${spit.prompt?.title ?? "none"} stat=${beforeSpit.stats.prison_spit}->${afterSpit.stats.prison_spit} inReach=${JSON.stringify(spit.inReach)}`,
    });

    // ④ 回话：目标应变为「乘偷渡艇突围」
    const reply = await interactWithFallback(page, "tattooist", { route: "tray_to_tattooist", args: [`--shots=${testInfo.outputPath("shots-reply")}`], isDone: async () => (await readState(page)).guideFlags.kol >= 2 });
    await expect.poll(async () => (await readState(page)).guideFlags.kol, { timeout: 6_000 }).toBeGreaterThanOrEqual(2);
    const after = await readState(page);
    const replyShot = testInfo.outputPath("03-reply.png");
    const questShot = testInfo.outputPath("04-quest.png");
    await page.screenshot({ path: replyShot }).catch(() => undefined);
    await page.screenshot({ path: questShot }).catch(() => undefined);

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
        name: "走位到烙印经纪人并交谈（TP 兜底，kol=1）",
        status: afterTalk.guideFlags.kol >= 1 ? "passed" : "failed",
        durationMs: null,
        message: `via=${talk1.via}${talk1.tp ? ` tp=${talk1.tp.ok ? "ok" : talk1.tp.reason}` : ""} prompt=${talk1.prompt?.title ?? "-"} kol=${afterTalk.guideFlags.kol} quest=${(afterTalk.quest || "-").slice(0, 40)}`,
      },
      {
        index: 3,
        name: "餐盘长按踢翻",
        status: (afterSpit.stats.prison_spit ?? 0) > (beforeSpit.stats.prison_spit ?? 0) ? "passed" : "failed",
        durationMs: spit.walk?.ms ?? null,
        message: `via=${spit.via} stat=${beforeSpit.stats.prison_spit}->${afterSpit.stats.prison_spit} prompt=${spit.prompt?.title ?? "-"} inReach=${JSON.stringify(spit.inReach)}`,
      },
      {
        index: 4,
        name: "回话 → 目标变为乘偷渡艇突围",
        status: after.guideFlags.kol >= 2 ? "passed" : "failed",
        durationMs: null,
        message: `via=${reply.via} kol=${after.guideFlags.kol} opened=${reply.opened ?? "?"} quest=${(after.quest || "-").slice(0, 60)}`,
      },
    ];
    const resultFile = testInfo.outputPath("result.json");
    fs.writeFileSync(resultFile, JSON.stringify({
      caseId: "ROW-013",
      name: "餐盘长按踢翻 → 回话 → 目标变为乘偷渡艇突围",
      module: "序章 / 红名号",
      steps,
      shots: [
        { label: "场景就绪（前置后）", path: sceneShot },
        { label: "与烙印经纪人交谈", path: talkShot },
        { label: "餐盘踢翻", path: spitShot },
        { label: "回话", path: replyShot },
        { label: "任务目标推进", path: questShot },
      ].filter((item) => item.path),
    }, null, 2));
    testInfo.annotations.push({ type: "text-check", description: `result: ${resultFile}` });
    await testInfo.attach("steps", {
      body: JSON.stringify({ before, afterTalk, beforeSpit, afterSpit, after, talk1, spit, reply }, null, 2),
      contentType: "application/json",
    });

    if (DEBUG) {
      testInfo.annotations.push({ type: "debug", description: "RN_DEBUG=1（弱断言，仅记录）" });
      console.log("ROW-013 debug", JSON.stringify({
        talk: { via: talk1.via, kol: afterTalk.guideFlags.kol },
        talk: { opened: talk1.opened, prompt: talk1.prompt?.title },
        spit: { stat: afterSpit.stats.prison_spit, walk: spit.walk?.reason },
        reply: { opened: reply.opened },
        kol: after.guideFlags.kol,
        quest: after.quest,
      }));
      return;
    }

    expect(afterSpit.stats.prison_spit, "餐盘应被踢翻（prison_spit 增加）").toBeGreaterThan(beforeSpit.stats.prison_spit);
    expect.soft(reply.opened, "回话对话应打开").toBe(true);
    expect.soft(spit.prompt?.title ?? "", "应出现餐区长按提示").toMatch(/甲板餐区|挑衅转播镜头/);
    expect.soft(after.quest, "目标应变为乘艇/快艇").toMatch(/乘艇|快艇/);
    expect(after.guideFlags.kol, "回话后 kol 应 >=2").toBeGreaterThanOrEqual(2);
  });
});
