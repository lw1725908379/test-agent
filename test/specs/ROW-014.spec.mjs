/**
 * ROW-014 乘偷渡艇突围：重置到起点 → 补齐突围节点（交谈 kol=1 → 踢盘 prison_spit>0 → 回话 kol>=2）→ 快艇码头乘艇 → 到达火烈鸟礁（motel）
 * 一句话目的：验证序章 014 验收点：快艇码头交互提示（文案 soft）、乘艇突围成功（prison_escaped>0）、到达火烈鸟礁 loc=motel、guide.done 包含 prison_escape；节点补齐代价由本 test 内前置构造完成。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 串联原因：重置接口 gm.guide.reset 没有「乘偷渡艇突围」档位（只有 prison/lenny/skipAll），必须从起点在同一 test 内补齐 交谈→踢盘→回话 三个节点后才能乘艇，
 *     拆开无法独立执行；不依赖上一条用例或 fixture 预切场景（test.use({ scene: false })）；
 *   - 一次前置：preparePrisonStory(require:"start") 负责重置与进入红名号（见 S0），不手写登录/切图/TP；
 *   - 节点构造只增不删：交谈（kol<1）/ 踢盘（prison_spit===0）/ 回话（kol<2）不满足时 via 记 already 跳过该动作，正常起点下三步均执行；
 *   - 走位优先、TP 兜底：四步交互均走 interactWithFallback（interact-walk 带录制 route + isDone 判定；走位未达才 readInteractable →
 *     findStandFor(dists 1.2/1.6/2.2, requireMenu:false, settleMs 250) → faceTarget(tolerance 0.08) → 二次 interact；via 记 walk / tp-fallback / walk-failed / tp-failed）；
 *     exit_e 的 isDone 为 Boolean(result.prompt || result.opened)（码头交互提示/菜单出现即到位），真正上艇与过场由 advanceRed + waitForLoc 等产品状态确认；
 *   - 全部等待由产品状态驱动：isDone 用 guideFlags.kol / stats.prison_spit；expect.poll kol>=2 8s；advanceRed(90_000) 每 1.2s 点红色主按钮/文案按钮或 Enter 直到 loc==="motel"；
 *     waitForLoc("motel", 60_000) 每 1.5s 读 readState().locId；prison_escaped>0 与 guideDone 含 prison_escape 各 poll 6s；
 *   - 硬断言只读产品状态：stats.prison_spit、guideFlags.kol、stats.prison_escaped、locId、guideDone；码头提示文案 /快艇码头|乘艇选服/ 为 soft（A1）；
 *   - 先执行并逐步截图、result.json 与 steps 附件落盘，最后统一断言；DEBUG（RN_DEBUG=1）只输出弱日志/annotation 后提前 return。
 *
 * 业务流（单 test，一次前置）：
 *
 * S0 前置（一次）
 *   前置：test.use({ scene: false })；页面有 openid 或可由 .session/game-session.json、RN_SESSION_TOKEN 注入；默认允许重置（RN_NO_STORY_RESET 未置位）。
 *   动作：preparePrisonStory(page, { require: "start", testInfo })（require=start：kol===0 && prison_spit===0 && prison_escaped===0）：
 *         已在 prison 且满足 → enterScene("prison") 就绪确认（reset=false, how=already）；否则 leaveScene(30s) → gmResetStory(mode=prison) →
 *         enterScene("prison", { force:true, direct:true }) → waitRequirement(start, 5s)。
 *         随后 readState(before) → hasInter("tattooist") / hasInter("prison_spit") / hasInter("exit_e") 守卫 → closeIntro()（clearOcclusion allowPromptMenu + .dialog-shell 按 E）→
 *         截图 00-scene-ready.png → attach "before"。
 *   断言：prep.ok 为真（否则整链 skip）；before.locId==="prison"；before.guideFlags.kol===0；before.stats.prison_spit===0；
 *         hasInter("tattooist") && hasInter("prison_spit") && hasInter("exit_e")（否则 skip）。
 *   证据：00-scene-ready.png（初始化后场景）；attach "before"；annotation `story: reset=… | … in Nms`。
 *   结果：红名号起点档位（kol=0、prison_spit=0、escaped=0）。
 *
 * A1 构造突围节点：交谈（kol=1）
 *   前置：S0 完成；仅当 before.guideFlags.kol < 1 时执行，否则跳过动作并记 via="already"。
 *   动作：interactWithFallback(page, "tattooist", { route: "spawn_to_tattooist", args: ["--shots=…"], isDone: readState().guideFlags.kol >= 1 })；
 *         stTalk = readState()；截图 01-talk.png。
 *   断言：expect(stTalk.guideFlags.kol) >= 1（硬期待，未达即 failed）。
 *   证据：01-talk.png；interact-walk shots-talk 目录截图（随 steps 附件记录）。
 *   结果：kol>=1。
 *
 * A2 构造突围节点：踢翻餐盘（prison_spit>0）
 *   前置：A1 完成；仅当 stTalk.stats.prison_spit === 0 时执行，否则跳过动作并记 via="already"。
 *   动作：interactWithFallback(page, "prison_spit", { route: "tattooist_to_tray", args: ["--hold-ms=1600", "--shots=…"],
 *         isDone: readState().stats.prison_spit > 0 })；stSpit = readState()；截图 02-spit.png。
 *   断言：expect(stSpit.stats.prison_spit) > 0（硬期待）。
 *   证据：02-spit.png；interact-walk shots-spit 目录截图。
 *   结果：prison_spit>0。
 *
 * A3 构造突围节点：回话（kol>=2）
 *   前置：A2 完成；仅当 stSpit.guideFlags.kol < 2 时执行，否则跳过动作并记 via="already"。
 *   动作：interactWithFallback(page, "tattooist", { route: "tray_to_tattooist", args: ["--shots=…"], isDone: readState().guideFlags.kol >= 2 })；
 *         expect.poll(readState().guideFlags.kol, { timeout: 8_000 }) >= 2；atNode = readState()；截图 03-reply.png；
 *         annotation `node: talk=… spit=… reply=… kol=… quest=…`。
 *   断言：expect.poll kol>=2（8s，超时即 failed）。
 *   证据：03-reply.png；interact-walk shots-reply 目录截图；annotation `node: …`。
 *   结果：kol>=2，抵达「乘偷渡艇突围」档位。
 *
 * A4 快艇码头乘艇 → 到达火烈鸟礁（ROW-014 验收核心）
 *   前置：A3 完成（atNode.guideFlags.kol>=2）；交互点 exit_e 存在。
 *   动作：exit = interactWithFallback(page, "exit_e", { route: "spawn_to_boat", args: ["--shots=…"],
 *         isDone: async (result) => Boolean(result?.prompt || result?.opened) })（走位到码头 → 交互提示/菜单出现即返回；via 记 walk/tp-fallback/…）→
 *         截图 boat.png → annotation `boat: via=… prompt=… inReach=… opened=…` →
 *         advanceRed(90_000)（advance-red.mjs 每 1.2s 找可见红色主按钮或「进入/出发/确认/继续/知道了/乘艇/最近的州」按钮点击、否则按 Enter，
 *         直到 window.__game.loc.def.id==="motel" 或 90s，CLI 超时 120s）→ waitForLoc(page, "motel", 60_000)（每 1.5s 读 readState().locId 直到 motel 或 60s）→
 *         截图 04-arrived.png → after = readState()。
 *   断言：A1 soft exit.prompt?.title ?? "" 匹配 /快艇码头|乘艇选服/；A2 hard expect.poll 6s readState().stats.prison_escaped > 0；
 *         A3 hard arrived.locId === "motel"；A4 hard expect.poll 6s readState().guideDone 包含 "prison_escape"。
 *   证据：boat.png（码头乘艇动作后）、04-arrived.png（到达火烈鸟礁后）；120s/60s 等待结果记入 steps 与 [chain] 日志。
 *   结果：乘艇突围成功，loc=motel，guide.done 含 prison_escape。
 *
 * Z 收尾
 *   前置：A1–A4 已执行。
 *   动作：写 result.json（steps 1–6：环境初始化 / 交谈 / 踢盘 / 回话 / 快艇码头乘艇 / 到达火烈鸟礁；shots 6 张过滤有效 path）；
 *         attach "steps" JSON（before/talk/spit/reply/atNode/exit/advanced/arrived/after）；annotation `result: …`、`done: … in Nms`；
 *         DEBUG（RN_DEBUG=1）记录 debug annotation 与日志后 return（不执行下方验收断言）。
 *   断言：按 A1→A2→A3→A4 统一断言（见「断言顺序」）。
 *   证据：result.json；6 张截图（见证据清单）；steps 附件。
 *   结果：判定 passed/failed；本用例只推进序章进度，无物品/身份副作用需要恢复。
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：preparePrisonStory 失败（leave:… / gm.guide.reset:… / enterScene 的 scene:… / state-not-satisfied(start)）→
 *            整链 `data-precondition: 剧情前置无法建立（${prep.reason}）` skip；
 *   - state：默认对已交谈/已踢盘/已越狱到 motel 的账号会先 leaveScene + gm.guide.reset(prison) 重置回起点（不 skip）；仅 RN_NO_STORY_RESET=1 时不重置，
 *            require=start 不满足 → prep.ok=false（reason `not-satisfied(start) & RN_NO_STORY_RESET=1`）→ 整链 skip
 *            （对应 assert.json already-complete / state 条目）；无 openid → prep.reason=openid-missing → 整链 skip；
 *            重置后 before 的 locId/kol/prison_spit、构造节点后 kol>=1 / prison_spit>0 / kol>=2 是硬断言失败（不是 skip）；
 *   - input：hasInter("tattooist") / hasInter("prison_spit") / hasInter("exit_e") 任一为 false → `data-precondition: 不在红名号（loc=${before.locId}）` skip；
 *            走位/交互/乘艇未生效（via=tp-failed/walk-failed、exit_e 无 prompt、advanceRed/waitForLoc 超时未到 motel）表现为 failed，不静默跳过；
 *   - inventory：无。
 *
 * 资源预算：无一次性资源（不消耗 GM 物品/容器/门/存档槽；唯一副作用是序章剧情进度，由 preparePrisonStory 每次自重置保证可复现）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   当前 assert.json 未声明 evidence.screenshots（仅有遗留单数字段 evidence.screenshot:"boat.png"，A1 evidence 为 "screenshot:boat.png"）；
 *   spec 实际截图：00-scene-ready.png、01-talk.png、02-spit.png、03-reply.png、boat.png、04-arrived.png（result.json shots）。
 *
 * 断言顺序：每步动作前后截图/写 result.json + attach，最后统一断言（硬断言只读产品状态；文案只 soft/info）：
 *   执行期：A1 后硬 expect kol>=1；A2 后硬 expect prison_spit>0；A3 后 poll kol>=2（8s）；
 *   收尾（DEBUG 早退之后）：A1 soft exit.prompt.title 匹配 /快艇码头|乘艇选服/ → A2 hard poll 6s stats.prison_escaped > 0 →
 *   A3 hard arrived.locId === "motel" → A4 hard poll 6s guideDone 含 "prison_escape"。
 *
 * 预期耗时：约 3–5 分钟（reset + direct-url 进 prison + pending 约 40–90s；交谈/踢盘/回话三段走位交互各约 20–60s；码头乘艇约 30–60s；
 *   advanceRed ≤90s + waitForLoc ≤60s；截图/result.json/断言 <10s；受全局 test timeout 300s 约束）。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { advanceRed, closeIntro, hasInter, readState, waitForLoc } from "../flows/prologue.mjs";
import { preparePrisonStory } from "../flows/story.mjs";
import { interactWithFallback } from "../flows/interact-fallback.mjs";

const DEBUG = process.env.RN_DEBUG === "1";
// 监狱船甲板 A* 会误报：走位优先，走位失败才实时查点 TP 兜底
const NPC_ROUTE = "spawn_to_tattooist";

// 脚本自包含：gm.guide.reset(prison) → 进入红名号 → 补齐到突围节点 → 乘艇
test.use({ scene: false });

test.describe("ROW-014 乘偷渡艇突围", () => {
  test("初始化到突围节点 → 快艇码头 → 乘艇 → 到达火烈鸟礁", async ({ game }, testInfo) => {
    const { page } = game;
    const t0 = Date.now();

    // ① 环境初始化：重置到起点 + 进入红名号（intro 态直接场景 URL；州服态走 travel）
    const prep = await preparePrisonStory(page, { require: "start", testInfo });
    testInfo.annotations.push({ type: "text-check", description: `story: reset=${prep.reset} | ${prep.how} in ${prep.ms}ms` });
    if (!prep.ok) test.skip(true, `data-precondition: 剧情前置无法建立（${prep.reason}）`);

    const before = await readState(page);
    expect(before.locId, "前置后应在红名号").toBe("prison");
    expect(before.guideFlags.kol, "前置后应回到未交谈（kol=0）").toBe(0);
    expect(before.stats.prison_spit, "前置后餐盘应未踢").toBe(0);
    if (!(await hasInter(page, "tattooist")) || !(await hasInter(page, "prison_spit")) || !(await hasInter(page, "exit_e"))) {
      test.skip(true, `data-precondition: 不在红名号（loc=${before.locId}）`);
    }
    await closeIntro(page);

    const sceneShot = testInfo.outputPath("00-scene-ready.png");
    await page.screenshot({ path: sceneShot }).catch(() => undefined);
    await testInfo.attach("before", { body: JSON.stringify(before, null, 2), contentType: "application/json" });

    // ② 构造「乘偷渡艇突围」剧情节点：交谈 → 踢翻餐盘 → 回话。
    //    重置接口没有该档位，只能从起点补齐；每个检查点走位优先，走位失败才 TP 兜底。
    let st = before;
    const talk = st.guideFlags.kol < 1
      ? await interactWithFallback(page, "tattooist", {
          route: NPC_ROUTE,
          args: [`--shots=${testInfo.outputPath("shots-talk")}`],
          isDone: async () => (await readState(page)).guideFlags.kol >= 1,
        })
      : { via: "already" };
    const stTalk = await readState(page);
    expect(stTalk.guideFlags.kol, "交谈后 kol 应 >=1").toBeGreaterThanOrEqual(1);
    const talkShot = testInfo.outputPath("01-talk.png");
    await page.screenshot({ path: talkShot }).catch(() => undefined);

    const spit = stTalk.stats.prison_spit === 0
      ? await interactWithFallback(page, "prison_spit", {
          route: "tattooist_to_tray",
          args: ["--hold-ms=1600", `--shots=${testInfo.outputPath("shots-spit")}`],
          isDone: async () => (await readState(page)).stats.prison_spit > 0,
        })
      : { via: "already" };
    const stSpit = await readState(page);
    expect(stSpit.stats.prison_spit, "餐盘应被踢翻").toBeGreaterThan(0);
    const spitShot = testInfo.outputPath("02-spit.png");
    await page.screenshot({ path: spitShot }).catch(() => undefined);

    const reply = stSpit.guideFlags.kol < 2
      ? await interactWithFallback(page, "tattooist", {
          route: "tray_to_tattooist",
          args: [`--shots=${testInfo.outputPath("shots-reply")}`],
          isDone: async () => (await readState(page)).guideFlags.kol >= 2,
        })
      : { via: "already" };
    await expect.poll(async () => (await readState(page)).guideFlags.kol, { timeout: 8_000 }).toBeGreaterThanOrEqual(2);
    const atNode = await readState(page);
    const replyShot = testInfo.outputPath("03-reply.png");
    await page.screenshot({ path: replyShot }).catch(() => undefined);
    testInfo.annotations.push({
      type: "text-check",
      description: `node: talk=${talk.via} spit=${spit.via} reply=${reply.via} kol=${atNode.guideFlags.kol} quest=${(atNode.quest || "-").slice(0, 60)}`,
    });

    // ③ 走路到快艇码头 → 乘艇（走位优先，TP 兜底）
    const exit = await interactWithFallback(page, "exit_e", {
      route: "spawn_to_boat",
      args: [`--shots=${testInfo.outputPath("shots-boat")}`],
      isDone: async (result) => Boolean(result?.prompt || result?.opened),
    });
    const boatShot = testInfo.outputPath("boat.png");
    await page.screenshot({ path: boatShot }).catch(() => undefined);
    testInfo.annotations.push({
      type: "text-check",
      description: `boat: via=${exit.via} prompt=${exit.prompt?.title ?? "none"} inReach=${JSON.stringify(exit.inReach)} opened=${exit.opened ?? "?"}`,
    });

    const advanced = await advanceRed(90_000);
    const arrived = await waitForLoc(page, "motel", 60_000);
    const arrivedShot = testInfo.outputPath("04-arrived.png");
    await page.screenshot({ path: arrivedShot }).catch(() => undefined);
    const after = await readState(page);

    const steps = [
      {
        index: 1,
        name: "环境初始化：重置到起点 + 进入红名号",
        status: prep.ok ? "passed" : "failed",
        durationMs: prep.ms,
        message: `reset=${prep.reset} how=${prep.scene?.how ?? prep.how} loc=${before.locId} kol=${before.guideFlags.kol} spit=${before.stats.prison_spit}`,
      },
      {
        index: 2,
        name: "构造突围节点：交谈（kol=1）",
        status: atNode.guideFlags.kol >= 1 ? "passed" : "failed",
        durationMs: null,
        message: `via=${talk.via} prompt=${talk.prompt?.title ?? "-"} kol=${stTalk.guideFlags.kol}`,
      },
      {
        index: 3,
        name: "构造突围节点：踢翻餐盘",
        status: atNode.stats.prison_spit > 0 ? "passed" : "failed",
        durationMs: null,
        message: `via=${spit.via} spit=${stSpit.stats.prison_spit} prompt=${spit.prompt?.title ?? "-"}`,
      },
      {
        index: 4,
        name: "构造突围节点：回话（kol>=2）",
        status: atNode.guideFlags.kol >= 2 ? "passed" : "failed",
        durationMs: null,
        message: `via=${reply.via} kol=${atNode.guideFlags.kol} opened=${reply.opened ?? "?"} quest=${(atNode.quest || "-").slice(0, 40)}`,
      },
      {
        index: 5,
        name: "快艇码头乘艇",
        status: exit.prompt || exit.opened ? "passed" : "failed",
        durationMs: null,
        message: `via=${exit.via} prompt=${exit.prompt?.title ?? "-"} inReach=${JSON.stringify(exit.inReach)} advanced=${JSON.stringify(advanced).slice(0, 60)}`,
      },
      {
        index: 6,
        name: "到达火烈鸟礁（motel）",
        status: arrived.locId === "motel" ? "passed" : "failed",
        durationMs: null,
        message: `loc=${arrived.locId} escaped=${after.stats.prison_escaped} done=${(after.guideDone || []).filter((id) => id.startsWith("prison")).join(",")}`,
      },
    ];
    const resultFile = testInfo.outputPath("result.json");
    fs.writeFileSync(resultFile, JSON.stringify({
      caseId: "ROW-014",
      name: "乘偷渡艇突围：快艇码头 → 乘艇 → 火烈鸟礁",
      module: "序章 / 红名号",
      steps,
      shots: [
        { label: "场景就绪（初始化后）", path: sceneShot },
        { label: "交谈（构造节点）", path: talkShot },
        { label: "餐盘踢翻（构造节点）", path: spitShot },
        { label: "回话（构造节点）", path: replyShot },
        { label: "快艇码头", path: boatShot },
        { label: "到达火烈鸟礁", path: arrivedShot },
      ].filter((item) => item.path),
    }, null, 2));
    testInfo.annotations.push({ type: "text-check", description: `result: ${resultFile}` });
    await testInfo.attach("steps", {
      body: JSON.stringify({ before, talk, spit, reply, atNode, exit, advanced, arrived, after }, null, 2),
      contentType: "application/json",
    });

    if (DEBUG) {
      testInfo.annotations.push({ type: "debug", description: "RN_DEBUG=1（弱断言，仅记录）" });
      console.log("ROW-014 debug", JSON.stringify({
        node: { kol: atNode.guideFlags.kol, spit: atNode.stats.prison_spit },
        boat: { via: exit.via, prompt: exit.prompt?.title, inReach: exit.inReach },
        advanced,
        arrived: arrived.locId,
      }));
      return;
    }

    // 断言与 ROW-014.assert.json 对齐（A1..A4）
    expect.soft(exit.prompt?.title ?? "", "应出现快艇码头提示").toMatch(/快艇码头|乘艇选服/); // A1
    await expect.poll(async () => (await readState(page)).stats.prison_escaped, { timeout: 6_000 }).toBeGreaterThan(0); // A2
    expect(arrived.locId, "应到达火烈鸟礁（motel）").toBe("motel"); // A3
    await expect.poll(async () => (await readState(page)).guideDone.includes("prison_escape"), { timeout: 6_000 }).toBe(true); // A4
    testInfo.annotations.push({ type: "text-check", description: `done: ${(after.guideDone || []).join(",")} in ${Date.now() - t0}ms` });
  });
});
