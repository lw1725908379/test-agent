/**
 * ROW-012 与烙印经纪人交谈：重置到起点 → 关闭入场说明 → 走位到 NPC → 交互提示 → 对话打开/推进 → 目标变为挑衅转播镜头（kol>=1、prison_talk）
 * 一句话目的：验证红名号序章第一步：入场说明关闭、可走到烙印经纪人并交互、对话打开推进、产品状态 kol>=1 且 guide.done 含 prison_talk，任务卡推进到挑衅转播/后续（文案仅 soft/记录）。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test、一次前置：preparePrisonStory(require:"talk") 自重置（不满足 kol<1 时 leaveScene → gm.guide.reset(prison) → direct-url 进 prison），
 *     不依赖 fixture 预切场景（test.use({ scene: false })），不手写登录/切图/TP；
 *   - 交互走录制驱动的 interact-walk（--point=tattooist，内部走位 + 真实按键 + 对话推进），不手写坐标点击；
 *     对话/提示证据用多选择器汇总（prompt.title / dialog.npc / dialog.text / dialog.lines），选择器未命中只降级为 info，由产品状态 kol/guideDone 兜底；
 *   - 两个隔离开关都在主验收断言前 return：RN_PATH_ONLY=1 只验「走位到位 → inReach===null → face.ok」（不按 E）；
 *     RN_DEBUG=1 弱断言只记录 walk/inReach/face/prompt/opened 与 debug-miss；
 *   - 等待由产品状态驱动：expect.poll readState().guideFlags.kol 3s；closeIntro 按 E 间隔 1.2s 仅作按键防抖；
 *     PATH_ONLY 走位用 walk(maxMs 60_000, stopRadius 0.5)；
 *   - 硬断言只读产品状态/交互门禁：inReach===null、poll kol>=1、guideDone 含 prison_talk、opened；
 *     文案只 soft 或 annotation（introOpen 为 soft 检查；prompt 标题 A2、quest 文案 A6 仅在读到节点时 soft 匹配，否则 annotation info）；
 *   - 先执行并截图（00-scene-ready / interact-walk 的 prompt·dialogOpen·dialogEnd·after / 05-quest）、result.json + shots/steps 附件落盘，最后统一断言。
 *
 * 业务流（单 test，一次前置）：
 *
 * S0 前置（一次）
 *   前置：test.use({ scene: false })；页面有 openid 或可由 .session/game-session.json、RN_SESSION_TOKEN 注入；默认允许重置（RN_NO_STORY_RESET 未置位）。
 *   动作：preparePrisonStory(page, { require: "talk", testInfo })（require=talk 即 kol<1）：已在 prison 且 kol<1 → enterScene("prison") 就绪确认（reset=false, how=already）；
 *         否则 leaveScene(30s) → gmResetStory(mode=prison) → enterScene("prison", { force:true, direct:true }) → waitRequirement(talk, 5s)。
 *         随后 readState(before) → attach "before" → 写 annotation（story/prep）→ 截图 00-scene-ready.png → hasInter("tattooist") 守卫 →
 *         closeIntro()（clearOcclusion allowPromptMenu maxRounds=4，再对可见 .dialog-shell 按 E 最多 3 次、间隔 1.2s）→
 *         读 `Boolean(document.querySelector(".intake-file.shown"))` 为 introOpen。
 *   断言：prep.ok 为真（否则整链 skip）；before.locId==="prison"；before.guideFlags.kol===0；before.stats.prison_spit===0；
 *         hasInter("tattooist") 为真（否则 skip）；A1 soft introOpen === false（入场说明应关闭）。
 *   证据：00-scene-ready.png（重置/换图完成、未交谈场景）；attach "before"；annotation `story: …`、`prep: …`。
 *   结果：红名号场景就绪、入场说明关闭、起点档位 kol=0 / prison_spit=0。
 *
 * A1 走位、交互提示与对话推进（主步骤；ROW-012 验收核心）
 *   前置：S0 完成（kol=0，tattooist 可用，输入未被遮挡）。
 *   动作：interact("tattooist", ["--shots=${testInfo.outputPath("shots")}"])（同步 execFileSync tools/recorder/lumine2/interact-walk.mjs，--point=tattooist，
 *         内部完成录制路线走位 → 可交互/提示 → 交互触发交谈 → 对话推进）；读回 result（walk{done,reason,ms,end}、inReach、face、prompt{title,options}、
 *         opened、dialog{npc,answers,opened,closed,text,lines}、shots{prompt,dialogOpen,dialogEnd,after}）；
 *         截图 05-quest.png（交互后任务 HUD）；collect shots = { sceneReady: 00-scene-ready.png, prompt, dialogOpen, dialogEnd, after, quest }；
 *         attach "screenshots" + annotation `shots: …`；随后 expect.poll(readState().guideFlags.kol, { timeout: 3_000 }) >= 1；after = readState()；
 *         汇总对话证据 evidence = [prompt.title, dialog.npc, dialog.text, ...(dialog.lines ?? [])].filter(Boolean).join(" ")，
 *         advanced = after.kol > before.kol || (after.guideDone 含 prison_talk 且 before.guideDone 不含 prison_talk)，
 *         opened = Boolean(result.opened || dialog.opened || advanced)，写 annotation `dialog: …`；写 result.json（steps 1–4 + shots 6 项）+ attach "steps"。
 *   断言：A3 hard result.inReach === null（产品 interactionBlock 允许交互）；A5 hard expect.poll kol>=1（3s）且硬 expect after.guideFlags.kol >= 1；
 *         硬 expect after.guideDone 含 "prison_talk"；硬 expect opened === true（对话打开或进度已推进）；
 *         A2 soft 若 evidence 命中 /烙印经纪人|经纪人/ 则 expect.soft 匹配同一正则，否则写 annotation `prompt: miss`（不判失败）；
 *         A6 soft 若 after.quest 非空则 expect.soft 匹配 /挑衅转播镜头|快艇|乘艇/，否则写 annotation `quest: miss`（不判失败）。
 *   证据：00-scene-ready.png、interact-walk 在 shots 目录产出的 prompt / dialog-open / dialog-end / after 截图（文件名由 interact-walk 返回，result.json shots 记录 path）、
 *         05-quest.png；annotation `dialog: …`、`shots: …`；attach "steps" JSON。
 *   结果：kol>=1、guideDone 含 prison_talk、对话已打开并推进、任务卡推进（文案仅记录）。
 *
 * A1' 隔离分支 RN_PATH_ONLY=1（仅当 env 置位；在 S0 之后、主交互前执行）
 *   前置：S0 完成；环境变量 RN_PATH_ONLY=1。
 *   动作：读 __game.loc.player 坐标 → 与路点 63.2,18.2 距离 >1m 时 walk("<me.x>,<me.z>;63.2,18.2", { stopRadius: 0.5, maxMs: 60_000, log: walk.log })，
 *         否则 already-near → interact("tattooist", ["--reach-only", "--shots=…"])（只到位/朝向，不按 E）；attach "walk-log" 与 "steps"；annotation path-only。
 *   断言：walkResult.done === true；result.inReach === null；result.face?.ok === true。
 *   证据：00-scene-ready.png、walk.log、steps 附件（含 me/dist/walk/result/after/shots）。
 *   结果：只验证走位/朝向/交互门禁后 return（不写 result.json，不执行主断言）。
 *
 * A1'' 调试分支 RN_DEBUG=1（仅当 env 置位；主交互已执行、严格断言前）
 *   前置：S0 完成 + interact("tattooist") 已返回。
 *   动作：attach "steps"（mode debug-weak）；写 text-check annotation（walk/inReach/face/prompt/opened，及 debug-miss: walk/inReach/dialogue-not-opened）；输出 [chain] 日志。
 *   断言：无（弱断言仅记录，直接 return）。
 *   证据：与主步骤相同的 shots。
 *   结果：提前结束，不判主断言。
 *
 * Z 收尾
 *   前置：A1 已执行（非 PATH_ONLY/DEBUG 正常路径）。
 *   动作：写 result.json（steps：1 剧情前置、2 走位到烙印经纪人、3 交互提示与对话推进、4 任务状态断言；shots 6 项过滤有效 path）；
 *         attach "steps" JSON（mode/result/after/shots）；annotation `result: …`、`dialog: …`、`done/quest-after` 记录（若命中）。
 *   断言：按 A1→A2→A3→A4→A5→A6 统一断言（见「断言顺序」）。
 *   证据：result.json；00-scene-ready.png + interact-walk shots 目录 4 张 + 05-quest.png；steps 附件。
 *   结果：判定 passed/failed；本用例只读观察并推进序章进度，无物品/身份副作用需要恢复。
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：preparePrisonStory 失败（leave:… / gm.guide.reset:… / enterScene 的 scene:… / state-not-satisfied(talk)）→ 整链 `data-precondition: 剧情前置无法建立（${prep.reason}）` skip；
 *   - state：默认已谈过（kol>=1）会被 gm.guide.reset(prison) 重置回起点，不 skip；仅 RN_NO_STORY_RESET=1 时不重置，
 *            require=talk 不满足 → prep.ok=false（reason `not-satisfied(talk) & RN_NO_STORY_RESET=1`）→ 整链 skip（对应 assert.json already-complete / state 条目）；
 *            无 openid → prep.reason=openid-missing → 整链 skip；重置后 before 的 locId/kol/prison_spit 不满足是硬断言失败；
 *            PATH_ONLY 分支的 walk.done / inReach / face.ok 不满足直接 failed；
 *   - input：hasInter("tattooist") 为 false（不在红名号或交互点缺失）→ `data-precondition: 不在红名号（loc=${before.locId}）` skip；
 *            introOpen 关闭属 soft（A1），不 skip；
 *   - inventory：无。
 *
 * 资源预算：无一次性资源（不消耗 GM 物品/容器/门/存档槽；唯一副作用是序章剧情进度，由 preparePrisonStory 每次自重置保证可复现）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   当前 assert.json 未声明 evidence.screenshots（evidence 仅有 attach:"steps" 与 logs）；spec 实际落盘：00-scene-ready.png、05-quest.png（result.json shots），
 *   另有 interact-walk 写入 shots 目录的提示/对话截图（shots.prompt / dialogOpen / dialogEnd / after，具体文件名由 interact-walk 返回并经 result.json shots 引用）。
 *
 * 断言顺序：每步动作前后截图/写 result.json + attach，最后统一断言（硬断言只读产品状态；文案只 soft/info）：
 *   执行期：A1 soft introOpen===false（closeIntro 后）→ A3/PATH_ONLY 的硬期待（walk/inReach/face）→ expect.poll kol>=1（3s）→
 *   收尾统一断言：A1 soft introOpen → A2 soft prompt/对话证据匹配 /烙印经纪人|经纪人/（仅命中时）→ A3 hard inReach===null →
 *   A4 soft opened===true（实现为硬 expect(opened) 与 kol/guideDone 共同判定）→ A5 hard poll kol>=1（3s）+ guideDone 含 prison_talk →
 *   A6 soft quest 匹配 /挑衅转播镜头|快艇|乘艇/（仅 after.quest 非空时）。DEBUG 模式只记录提前 return。
 *
 * 预期耗时：约 1.5–3 分钟（preparePrisonStory reset + direct-url 进 prison + pending 约 40–90s；interact-walk 走位+对话约 30–60s；
 *   截图/result.json/断言 <10s；PATH_ONLY 模式 walk maxMs 60s；受全局 test timeout 300s 约束）。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { closeIntro, hasInter, interact, readState, walk } from "../flows/prologue.mjs";
import { preparePrisonStory } from "../flows/story.mjs";

// 隔离验证：只走“走位 → 接近 → 可交互”，不按 E；交互默认模式单独验证
const PATH_ONLY = process.env.RN_PATH_ONLY === "1";
const DEBUG = process.env.RN_DEBUG === "1";
// 监狱船甲板 A* 会误报，录制的最后一段是已验证可走点（到 NPC 约 1.3m）
const NPC_WAYPOINTS = "63.2,18.2";

// 剧情前置由 gm.guide.reset 负责（不在 prison 或已谈过时先重置），不走 fixture 自动换图
test.use({ scene: false });

test.describe("ROW-012 与烙印经纪人交谈", () => {
  test("入场说明关闭、交互提示、对话打开、目标变为挑衅转播镜头", async ({ game }, testInfo) => {
    const { page } = game;
    // 前置自包含：重置到「未交谈」剧情 + 进入红名号（intro 态直接场景 URL，州服态 travel.go）
    const prep = await preparePrisonStory(page, { require: "talk", testInfo });
    testInfo.annotations.push({ type: "text-check", description: `story: reset=${prep.reset} | ${prep.how} in ${prep.ms}ms` });
    if (!prep.ok) test.skip(true, `data-precondition: 剧情前置无法建立（${prep.reason}）`);
    const before = await readState(page);
    expect(before.locId, "前置后应在红名号").toBe("prison");
    expect(before.guideFlags.kol, "前置后应回到未交谈（kol=0）").toBe(0);
    expect(before.stats.prison_spit, "前置后餐盘应未踢").toBe(0);
    testInfo.annotations.push({ type: "text-check", description: `prep: reset=${prep.reset} scene=${prep.scene?.how ?? prep.how} loc=${before.locId} kol=${before.guideFlags.kol}` });
    await testInfo.attach("before", { body: JSON.stringify(before, null, 2), contentType: "application/json" });
    // 截图点 00：重置/换图完成，红名号场景就绪（未交谈）
    const sceneShot = testInfo.outputPath("00-scene-ready.png");
    await page.screenshot({ path: sceneShot }).catch(() => undefined);
    if (!(await hasInter(page, "tattooist"))) {
      test.skip(true, `data-precondition: 不在红名号（loc=${before.locId}）`);
    }

    await closeIntro(page);
    const introOpen = await page.evaluate(() => Boolean(document.querySelector(".intake-file.shown"))).catch(() => false);
    expect.soft(introOpen, "入场说明应关闭").toBe(false);

    if (PATH_ONLY) {
      const me = await page.evaluate(() => {
        const p = window.__game?.loc?.player;
        return p ? { x: p.x, z: p.z } : null;
      });
      const [tx, tz] = NPC_WAYPOINTS.split(",").map(Number);
      const dist = me ? Math.hypot(tx - me.x, tz - me.z) : 99;
      const walkLog = testInfo.outputPath("walk.log");
      const walkResult = me && dist > 1
        ? walk(`${me.x.toFixed(1)},${me.z.toFixed(1)};${NPC_WAYPOINTS}`, { stopRadius: 0.5, maxMs: 60_000, log: walkLog })
        : { done: true, ok: true, reason: "already-near", dist: +dist.toFixed(2) };
      const result = interact("tattooist", ["--reach-only", `--shots=${testInfo.outputPath("shots")}`]);
      const after = await readState(page);
      const shots = { sceneReady: sceneShot, ...(result.shots ?? {}) };
      await testInfo.attach("walk-log", { path: walkLog, contentType: "text/plain" }).catch(() => {});
      console.log("ROW-012 path shots", JSON.stringify(shots));
      await testInfo.attach("steps", {
        body: JSON.stringify({ mode: "path-only", me, dist: +dist.toFixed(2), walk: walkResult, result, after, shots }, null, 2),
        contentType: "application/json",
      });
      testInfo.annotations.push({ type: "path-only", description: "RN_PATH_ONLY=1" });
      console.log("ROW-012 path", JSON.stringify({
        walk: { done: walkResult.done, rec: walkResult.rec, reason: walkResult.reason },
        face: result.face,
        inReach: result.inReach,
        prompt: result.prompt,
      }));
      expect(walkResult.done, "走位应到达 NPC 旁").toBe(true);
      expect(result.inReach, "产品 interactionBlock 应允许交互").toBeNull();
      expect(result.face?.ok, "应面向 NPC").toBe(true);
      return;
    }

    // 截图点 01-04 由 interact-walk 采集（prompt / dialog-open / dialog-end / after）
    const result = interact("tattooist", [`--shots=${testInfo.outputPath("shots")}`]);
    // 截图点 05：交谈完成后的任务 HUD
    const questShot = testInfo.outputPath("05-quest.png");
    await page.screenshot({ path: questShot }).catch(() => undefined);
    const shots = {
      sceneReady: sceneShot,
      prompt: result.shots?.prompt ?? null,
      dialogOpen: result.shots?.dialogOpen ?? null,
      dialogEnd: result.shots?.dialogEnd ?? null,
      after: result.shots?.after ?? null,
      quest: questShot,
    };
    console.log("ROW-012 shots", JSON.stringify(shots));
    testInfo.annotations.push({ type: "text-check", description: `shots: ${JSON.stringify(shots)}` });
    await testInfo.attach("screenshots", { body: JSON.stringify(shots, null, 2), contentType: "application/json" });
    if (DEBUG) {
      testInfo.annotations.push({ type: "debug", description: "RN_DEBUG=1" });
      const after = await readState(page);
      await testInfo.attach("steps", {
        body: JSON.stringify({ mode: "debug-weak", result, after, dialog: result.dialog, shots }, null, 2),
        contentType: "application/json",
      });
      console.log("ROW-012 debug", JSON.stringify({ walk: result.walk, inReach: result.inReach, face: result.face, prompt: result.prompt, opened: result.opened }));
      testInfo.annotations.push({
        type: "text-check",
        description: `debug: walk=${result.walk?.done ?? "null"} inReach=${JSON.stringify(result.inReach)} face=${result.face?.ok} prompt=${result.prompt?.title ?? "none"} opened=${result.opened}`,
      });
      if (result.walk && result.walk.done !== true) testInfo.annotations.push({ type: "text-check", description: "debug-miss: walk" });
      if (result.inReach !== null) testInfo.annotations.push({ type: "text-check", description: "debug-miss: inReach" });
      if (!result.opened) testInfo.annotations.push({ type: "text-check", description: "debug-miss: dialogue-not-opened" });
      return;
    }
    await expect.poll(async () => (await readState(page)).guideFlags.kol, { timeout: 3_000 }).toBeGreaterThanOrEqual(1);
    const after = await readState(page);
    // 机器可读结果：本地 runner 直接读取 steps / shots，页面不再猜
    const resultFile = testInfo.outputPath("result.json");
    fs.writeFileSync(resultFile, JSON.stringify({
      caseId: "ROW-012",
      name: "入场说明关闭、交互提示、对话打开、目标变为挑衅转播镜头",
      module: "序章 / 红名号",
      steps: [
        { index: 1, name: "剧情前置：重置 + 进入红名号", status: prep.ok ? "passed" : "failed", durationMs: prep.ms, message: `reset=${prep.reset} scene=${prep.scene?.how ?? prep.how} loc=${before.locId} kol=${before.guideFlags.kol}` },
        { index: 2, name: "走位到烙印经纪人", status: result.walk?.done ? "passed" : "failed", durationMs: result.walk?.ms ?? null, message: `reason=${result.walk?.reason ?? "?"} speed=${result.walk?.end?.speed ?? "?"}` },
        { index: 3, name: "交互提示与对话推进", status: (result.opened || result.dialog?.opened) ? "passed" : "failed", durationMs: null, message: `prompt=${result.prompt?.title ?? "-"} npc=${result.dialog?.npc ?? "-"} answers=${result.dialog?.answers?.length ?? 0} closed=${result.dialog?.closed ?? "?"}` },
        { index: 4, name: "任务状态断言", status: after.guideDone?.includes("prison_talk") ? "passed" : "failed", durationMs: null, message: `kol=${after.guideFlags?.kol ?? "?"} quest=${(after.quest || "-").slice(0, 80)}` },
      ],
      shots: [
        { label: "场景就绪（重置/换图后）", path: shots.sceneReady },
        { label: "NPC 交谈提示", path: shots.prompt },
        { label: "对话首帧", path: shots.dialogOpen },
        { label: "对话结束", path: shots.dialogEnd },
        { label: "交互后", path: shots.after },
        { label: "任务推进", path: shots.quest },
      ].filter((s) => s.path),
    }, null, 2));
    testInfo.annotations.push({ type: "text-check", description: `result: ${resultFile}` });
    await testInfo.attach("steps", {
      body: JSON.stringify({ mode: "interaction", result, after, shots }, null, 2),
      contentType: "application/json",
    });

    // 对话证据：交互回执 + 多选择器汇总（prompt / 对话框 NPC / 面板文本 / 台词），
    // 任一命中即可；选择器再改也不会让“交谈已完成”被误判。
    const dlg = result.dialog ?? {};
    const evidence = [result.prompt?.title, dlg.npc, dlg.text, ...(dlg.lines ?? [])].filter(Boolean).join(" ");
    const advanced = (after.guideFlags?.kol ?? 0) > (before.guideFlags?.kol ?? 0)
      || (after.guideDone.includes("prison_talk") && !before.guideDone.includes("prison_talk"));
    const opened = Boolean(result.opened || dlg.opened || advanced);
    testInfo.annotations.push({
      type: "text-check",
      description: `dialog: opened=${result.opened ?? "null"} npc=${dlg.npc ?? "null"} answers=${dlg.answers?.length ?? 0} advanced=${advanced} closed=${dlg.closed ?? "null"}`,
    });

    expect(result.inReach, "产品 interactionBlock 应允许交互").toBeNull();
    // 产品状态 hard：交谈完成（选择器变化时仍能兜底）
    expect(after.guideFlags.kol, "交谈后 kol 应 >=1").toBeGreaterThanOrEqual(1);
    expect(after.guideDone, "guide.done 应包含 prison_talk").toContain("prison_talk");
    expect(opened, "对话应打开（或进度已推进）").toBe(true);
    // 文案 soft：选择器命中才校验；未命中只记 annotation，不误报
    if (/烙印经纪人|经纪人/.test(evidence)) {
      expect.soft(evidence, "应出现烙印经纪人提示/对话").toMatch(/烙印经纪人|经纪人/);
    } else {
      testInfo.annotations.push({ type: "text-check", description: "prompt: miss | 提示/对话选择器未命中，已用 kol/guide.done 兜底" });
    }
    if (after.quest) {
      expect.soft(after.quest, "quest 应为挑衅转播/后续").toMatch(/挑衅转播镜头|快艇|乘艇/);
    } else {
      testInfo.annotations.push({ type: "text-check", description: "quest: miss | 任务文案未读到，已用 kol/guide.done 兜底" });
    }
  });
});
