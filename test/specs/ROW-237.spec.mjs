/**
 * ROW-237 RN-1127-0223~0225｜AK-74 Mk1显示名与弹药正确 / 莫斯伯格500 Mk1显示名与弹药正确 / 站立开火命中并扣弹
 * 一句话目的：一次前置内把两把重点枪装进主/副武器槽并真实按 1 / 2 切换，核对产品权威武器状态与 HUD 快捷栏，
 *             再站定开火 1 次核对扣弹与开火时刻；步骤链 S0 → A1(0223) → A2(0224) → A3(0225) → Z 收尾。
 *
 * 设计原则（rn-spec-batch-upgrade §5.1 / G1-plan §8）：
 *   - 单 test / 一次前置：两把枪属同一装备槽资源，切枪顺序敏感（先收枪再按 1，再按 2），拆开会重复 GM 发枪；
 *     每行仍保留独立 前置未满足 与独立断言块：某行前置不满足只记该行 skipped 与首因，不中断后续行；
 *   - 全部等待产品状态驱动（readCombatState / waitForCombatState / pollUntil，超时 6–12 秒），固定 sleep 只作按键防抖；
 *   - 硬断言只读产品权威状态（active / weapons[active].ammo / lastShotT / 指针锁 / 目标命中反馈）与 HUD 数值可见性；
 *     显示名文案、枪口闪光/枪声只记 info 与 steps；目标命中反馈按 CSV 预期为硬判据（hit.damaged），不改 CSV 预期；
 *   - 输入全部经 guard.act（非移动键 aliveProbe:false），切枪走运行时 keymap 的 weapon1/weapon2/toggleWeapon；
 *   - 先截图/落盘（result.json 增量），最后统一断言；finally 必跑 GM 归一与身份恢复。
 *
 * 业务流（单 test，一次前置）：
 * S0 前置（一次）：
 *   initTestEnv(roam, force, ensureOnFoot) → ensureScene(roam) → 记录 identityBefore / 战斗状态 / registryKey 预算读活；
 *   GM setup（授权理由：0223/0224 前提「已取得 kl545_mk1 / harris500_mk1」，0225 前提「红名劫匪持枪且有允许交战目标」；
 *   仅建立前置，不制造断言值）：gm.equipWeapon(kl545_mk1) 写主手并走产品 putOnMask 建红名 →
 *   gm.giveItemWithClaim(harris500_mk1,1) → 产品命令 player.moveEquipment(slot:"secondary") 写副手 →
 *   轮询 weapons[0]/weapons[1] 收敛 → 记录产品字典 def（名称/弹匣容量）与 HUD 基线；
 *   toggleWeapon 收枪（active=-1），使后续按 1 / 按 2 是真实掏枪而非再次收枪（controls.ts:301-325）。
 *   证据：ROW-237-00-env.png；结果：两把枪就位、红名持枪、账号状态变化已记录待 Z 归一。
 *
 * A1 RN-1127-0223「AK-74 Mk1 显示名与弹药正确」
 *   前置：S0 收敛、active=-1、weapon1 键可解析；不满足 → 前置未满足(input/state) 跳过该行并记首因。
 *   动作：act(pressActionKey(weapon1), aliveProbe:false) → waitForCombatState 等 active===0（8 秒）；
 *         读 readG1WeaponView（activeWeapon / weapons[active].ammo / quickbar selectedName、selectedMag）。
 *   断言：① 主手 = kl545_mk1（weapon.active）② 弹匣 = 产品字典 mag（weapon.ammo）③ HUD 快捷栏弹匣文本 = 产品字典 mag 字符串（hud.mag，可见性硬判据）；
 *         HUD 名称文案「AK-74 Mk1」只作 info（容忍空白/表现层变更）。
 *   证据：ROW-237-223-ak-before.png、ROW-237-223-ak-after.png。
 *   结果：主手切到 AK-74 Mk1；弹匣满（产品字典 mag），A3 开火以此枪为基线。
 *
 * A2 RN-1127-0224「莫斯伯格 500 Mk1 显示名与弹药正确」
 *   前置：A1 后主手在槽 0、weapons[1] 仍为 harris500_mk1；不满足 → 前置未满足(state/input) 跳过该行。
 *   动作：act(pressActionKey(weapon2), aliveProbe:false) → waitForCombatState 等 active===1（8 秒）→ readG1WeaponView。
 *   断言：① 主手 = harris500_mk1 ② 弹匣 = 产品字典 mag ③ HUD 弹匣文本 = 产品字典 mag 字符串；名称文案「莫斯伯格 500 Mk1」只作 info。
 *   证据：ROW-237-224-moss-before.png、ROW-237-224-moss-after.png。
 *   结果：副手枪就位并主控；A3 前重新按 1 切回 rifle（避免霰弹枪射速/逐发逻辑影响单发扣弹判据）。
 *
 * A3 RN-1127-0225「站立开火命中并扣弹」
 *   前置：红名（identity=criminal、masked）、已持枪、active===0、指针锁可得、面前有 hostile 目标；
 *         不满足 → 前置未满足(state/input) 跳过该行并记首因。
 *   动作：gm.spawnBots(hostile,1)（setup，tools.ts:986-990 刷在面前约 18 米）→ 读目标基线（hp/lastHitT/hitFx.at）→
 *         faceTarget 对齐 → act(ensurePointerLock + fireOnce(holdMs=30), aliveProbe:false) →
 *         waitForCombatState 等 lastShotT 推进（8 秒）→ 前后读弹匣与目标命中字段。
 *   断言：① 弹匣减少 1 发（weapon.ammo 件数差）② lastShotT 推进（weapon.lastShotT）
 *         ③ 指针锁与左键输入已执行（input.pointerLock）④ 目标出现命中反馈（hit.damaged：hp/护甲下降或 lastHitT/hitFx.at 推进，实机 100→88）；
 *         枪口闪光/枪声仅记 info/steps/annotation，不改 CSV 预期。
 *   证据：ROW-237-225-fire-before.png、ROW-237-225-fire-after.png。
 *   结果：消耗 1 发 rifle_ammo；刷敌与 GM 武器在 Z 段清理。
 *
 * Z 收尾：finally 必跑 cleanupG1WeaponCase（gm.clearBots → gm.removeItem 回收两把武器含装备栏 → restoreIdentity → 关面板 → 回读），
 *        截图 ROW-237-cleanup.png → 截图完整性（每张 >1KB 且与 assert 清单一致）→ result.json 中文 steps/shots/summary → 统一硬断言；
 *        三行全部 skipped 才整链 test.skip（skipped 不算 passed）。
 *
 * 前置 / skip 条件（全部 前置未满足；按 kind 分组；行级不中断链；整链 skip 仅限整链前置失败）：
 *   - scene：initTestEnv / ensureScene(roam) 失败、页面坏页或 loading 未清（guardMapGate 已接 waitPendingClear）。
 *   - state：武器槽未收敛、identity 不是 criminal、active 未落到目标槽、目标 bot 未刷出。
 *   - inventory：GM 发枪未落袋（pending_inbox 未签收）、player.moveEquipment 找不到背包格。
 *   - input：运行时 keymap 无 weapon1/weapon2、遮挡/焦点/站位、指针锁未取得、act 门禁失败。
 *
 * 资源预算：registryKey(realm:epoch:locId:g1-weapon-setup:ROW-237) 跑前读活（isConsumed），本轮不登记消耗——
 *          GM 武器/刷敌/身份均为 setup 且 Z 段归一；归一限制（产品补的 1 组 rifle_ammo_1 不回收）写入 cleanup.limitations。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   ROW-237-00-env.png、ROW-237-223-ak-before.png、ROW-237-223-ak-after.png、
 *   ROW-237-224-moss-before.png、ROW-237-224-moss-after.png、
 *   ROW-237-225-fire-before.png、ROW-237-225-fire-after.png、ROW-237-cleanup.png。
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：3–6 分钟（S0 含 pending_inbox 签收往返最长 100 秒；3 行各 20–40 秒；Z 归一 20–30 秒）。
 */
import { test, expect } from "../fixtures.mjs";
import { resolveWeaponDef } from "../flows/combat.mjs";
import {
  G1_02_WEAPONS, addG1Step, saveG1Result, shotG1Evidence,
  initG1WeaponCase as initG1WeaponCaseRaw, setupG1WeaponPrecondition, holsterG1Weapon, switchToWeaponSlot,
  readG1WeaponView, spawnG1Target, fireG1StandingOnce, cleanupG1WeaponCase,
} from "../flows/g1-dev-g1-02.mjs";

// [全 skip 零容忍] 环境初始化失败时重试一次（隔离 context/产品入口重建），仍失败由调用点按硬失败抛出。
const retryOnceSetup = async (fn, label) => {
  let r = await fn().catch((e) => ({ ok: false, reason: `${label}: ${String(e?.message ?? e)}` }));
  if (!r?.ok) {
    if (r?.context && typeof r.context.close === "function") await r.context.close().catch(() => undefined);
    r = await fn().catch((e) => ({ ok: false, reason: `${label}-retry: ${String(e?.message ?? e)}` }));
  }
  return r;
};
const initG1WeaponCase = (page, opts = {}) => retryOnceSetup(() => initG1WeaponCaseRaw(page, opts), "initG1WeaponCase");

const ROW_ID = "ROW-237";
const SHOTS = [
  "ROW-237-00-env.png",
  "ROW-237-223-ak-before.png", "ROW-237-223-ak-after.png",
  "ROW-237-224-moss-before.png", "ROW-237-224-moss-after.png",
  "ROW-237-225-fire-before.png", "ROW-237-225-fire-after.png",
  "ROW-237-cleanup.png",
];

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-237｜四把重点枪与射击操作", () => {
  test("RN-1127-0223~0225｜AK-74 Mk1显示名与弹药正确 / 莫斯伯格500 Mk1显示名与弹药正确 / 站立开火命中并扣弹", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    const result = {
      caseId: ROW_ID,
      name: "RN-1127-0223~0225｜AK-74 Mk1显示名与弹药正确 / 莫斯伯格500 Mk1显示名与弹药正确 / 站立开火命中并扣弹",
      module: "战斗与警务",
      caseIds: ["RN-1127-0223", "RN-1127-0224", "RN-1127-0225"],
      steps: [], shots: [], rows: {}, setup: null, budget: null, cleanup: null, notes: [],
    };
    saveG1Result(testInfo, result);
    let identityBefore = null;
    let spawned = false;
    const rowFailed = (row, reason) => {
      result.rows[row] = { status: "failed", reason };
      addG1Step(testInfo, result, `${row} 未执行`, "failed(前置未满足)", { reason });
    };
    const failNow = async (reason) => {
      await shotG1Evidence(page, testInfo, result, SHOTS[0], { label: "跳过前现场", required: false });
      addG1Step(testInfo, result, "整链跳过", "failed", reason);
      { const failMsg = reason; addG1Step(testInfo, result, "前置构造失败（零 skip）", "failed", { reason: failMsg }); throw new Error(failMsg); }
    };
    try {
      const init = await initG1WeaponCase(page, { test, testInfo });
      result.budget = init.budget ?? null;
      await shotG1Evidence(page, testInfo, result, SHOTS[0], { label: "进场现场", required: false });
      if (!init.ok) await failNow(`前置未满足： 整链前置失败（${init.reason}）`);
      identityBefore = init.identityBefore;
      result.baseline = { identityBefore, maskedBefore: init.maskedBefore, state: init.state };

      const setup = await setupG1WeaponPrecondition(page, { identityBefore });
      result.setup = {
        ok: setup.ok, reason: setup.reason ?? null, gmSetup: setup.gmSetup ?? [],
        givePhase: setup.give?.phase ?? null, defs: setup.defs ?? null,
      };
      if (!setup.ok) await failNow(`前置未满足： 武器/身份前置未收敛（${setup.reason ?? "unknown"}；GM 记录=${JSON.stringify(setup.gmSetup ?? [])}）`);
      await shotG1Evidence(page, testInfo, result, SHOTS[0], { label: "前置与两把重点枪" });
      addG1Step(testInfo, result, "S0 前置与两把重点枪装备", "ready", {
        红名身份: setup.state.player.identity, 主手: setup.state.weapons[0]?.id ?? null,
        副手: setup.state.weapons[1]?.id ?? null, 主键弹匣: setup.state.weapons[0]?.ammo ?? null,
        副键弹匣: setup.state.weapons[1]?.ammo ?? null, 资源预算: init.budget,
      });

      const holstered = await holsterG1Weapon(page, { testInfo });
      addG1Step(testInfo, result, "S0 收枪以便真实按 1 / 按 2", holstered.ok ? "holstered" : "holster-failed", {
        收枪结果: holstered.ok, 返回键: holstered.key?.key ?? null, 原因: holstered.reason,
      });
      if (!holstered.ok) await failNow("前置未满足： 输入门禁无法收枪（keymap/overlay/焦点），按 1 会变成再次收枪");

      // A1 RN-1127-0223：按 1 切到 AK-74 Mk1。
      await shotG1Evidence(page, testInfo, result, SHOTS[1]);
      const sw0 = await switchToWeaponSlot(page, 0, { testInfo });
      const ak = await readG1WeaponView(page);
      await shotG1Evidence(page, testInfo, result, SHOTS[2]);
      addG1Step(testInfo, result, "A1 按 1 切换 AK-74 Mk1 并核对显示名与弹匣", sw0.ok && ak.ok ? "observed" : "input-gate", {
        目标槽: 0, 按键: sw0.key?.key ?? null, 主手: ak.id ?? null,
        产品字典名: ak.def?.name ?? null, 弹匣发数: ak.weapon?.ammo ?? null,
        快捷栏可见: ak.hud?.present ?? false, 快捷栏名称: ak.hud?.selectedName ?? null,
        快捷栏弹匣: ak.hud?.selectedMag ?? null, 状态摘要: ak.summary ?? null,
      });
      if (sw0.ok && ak.ok) {
        result.rows["RN-1127-0223"] = {
          status: "executed", activeWeapon: ak.id, ammo: ak.weapon?.ammo ?? null,
          dictName: ak.def?.name ?? null, hudPresent: ak.hud?.present === true,
          hudName: ak.hud?.selectedName ?? null, hudMag: ak.hud?.selectedMag ?? null,
        };
      } else rowFailed("RN-1127-0223", `input/state 切枪或状态读取未就绪（via=${sw0.key?.key ?? "unknown"} reason=${sw0.reason ?? ak.reason ?? "unknown"}）`);
      testInfo.annotations.push({ type: "text-check", description: `A1 HUD 名称（info）: 字典=${ak.def?.name ?? "无"} 实际=${ak.hud?.selectedName ?? "无"}` }); // A4

      // A2 RN-1127-0224：按 2 切到莫斯伯格 500 Mk1。
      const slotReady = ak.ok && ak.id === G1_02_WEAPONS.primary && ak.state.weapons[1]?.id === G1_02_WEAPONS.secondary;
      await shotG1Evidence(page, testInfo, result, SHOTS[3]);
      const sw1 = slotReady ? await switchToWeaponSlot(page, 1, { testInfo }) : { ok: false, reason: "slot-precondition-not-met", key: null };
      const moss = await readG1WeaponView(page);
      await shotG1Evidence(page, testInfo, result, SHOTS[4]);
      addG1Step(testInfo, result, "A2 按 2 切换莫斯伯格 500 Mk1 并核对显示名与弹匣", sw1.ok && moss.ok ? "observed" : "input-gate", {
        目标槽: 1, 按键: sw1.key?.key ?? null, 主手: moss.id ?? null,
        产品字典名: moss.def?.name ?? null, 弹匣发数: moss.weapon?.ammo ?? null,
        快捷栏可见: moss.hud?.present ?? false, 快捷栏名称: moss.hud?.selectedName ?? null,
        快捷栏弹匣: moss.hud?.selectedMag ?? null, 原因: sw1.reason ?? null,
      });
      if (sw1.ok && moss.ok) {
        result.rows["RN-1127-0224"] = {
          status: "executed", activeWeapon: moss.id, ammo: moss.weapon?.ammo ?? null,
          dictName: moss.def?.name ?? null, hudPresent: moss.hud?.present === true,
          hudName: moss.hud?.selectedName ?? null, hudMag: moss.hud?.selectedMag ?? null,
        };
      } else rowFailed("RN-1127-0224", `state/input 副手槽或按 2 未就绪（reason=${sw1.reason ?? moss.reason ?? "unknown"}）`);
      testInfo.annotations.push({ type: "text-check", description: `A2 HUD 名称（info）: 字典=${moss.def?.name ?? "无"} 实际=${moss.hud?.selectedName ?? "无"}` }); // A8

      // A3 RN-1127-0225：切回 rifle 后站定开火 1 次。
      const back = await switchToWeaponSlot(page, 0, { testInfo });
      const combatReady = back.ok && back.after?.ok && back.after.activeWeapon === G1_02_WEAPONS.primary
        && back.after.player.identity === "criminal" && !back.after.player.inVehicle;
      if (combatReady) {
        const target = await spawnG1Target(page);
        spawned = Boolean(target.ok || target.target);
        result.target = { ok: target.ok, reason: target.reason ?? null, count: target.targets?.targets?.length ?? 0, lane: target.lane ?? null };
        await shotG1Evidence(page, testInfo, result, SHOTS[5]);
        const fire = target.ok ? await fireG1StandingOnce(page, { testInfo, target: target.targets?.targets?.[0] ?? null }) : null;
        await shotG1Evidence(page, testInfo, result, SHOTS[6]);
        addG1Step(testInfo, result, "A3 站定开火 1 次并核对扣弹与命中反馈", fire?.ok ? "observed" : "input-gate", {
          开火前弹匣: fire?.ammoBefore ?? null, 开火后弹匣: fire?.ammoAfter ?? null,
          开火时刻前: fire?.shotTBefore ?? null, 开火时刻后: fire?.shotTAfter ?? null,
          指针锁: fire?.input?.out?.lock?.ok ?? null, 朝向误差: fire?.facing?.error ?? null,
          扣扳机准星: fire?.input?.out?.aimAtFire ?? null, 准星跟踪: fire?.input?.out?.trackStop ?? null,
          命中诊断: fire?.hit?.diagnosis ?? null,
          目标基线: fire?.hit?.targetBefore ?? null, 目标结果: fire?.hit?.targetAfter ?? null,
          命中反馈: fire?.hit?.damaged ?? null, 轮询: fire?.poll ?? null, 原因: fire?.input?.out?.reason ?? target.reason ?? null,
        });
        if (fire?.ok) {
          result.rows["RN-1127-0225"] = {
            status: "executed", ammoBefore: fire.ammoBefore, ammoAfter: fire.ammoAfter,
            shotTBefore: fire.shotTBefore, shotTAfter: fire.shotTAfter,
            pointerLock: fire.input?.out?.lock?.ok === true, hit: fire.hit,
          };
        } else rowFailed("RN-1127-0225", `state/input 目标或开火输入未就绪（reason=${fire?.input?.out?.reason ?? fire?.poll?.reason ?? target.reason ?? "unknown"}）`);
        testInfo.annotations.push({ type: "text-check", description: `A3 命中反馈（info）: 命中=${fire?.hit?.damaged ?? "无"} 目标基线=${JSON.stringify(fire?.hit?.targetBefore ?? null)} 目标结果=${JSON.stringify(fire?.hit?.targetAfter ?? null)}` }); // A12
      } else {
        addG1Step(testInfo, result, "A3 前置检查", "state-gate", { 切回主手: back.ok, 身份: back.after?.player?.identity ?? null, 载具中: back.after?.player?.inVehicle ?? null });
        rowFailed("RN-1127-0225", `state/input 红名持枪前置未满足（切回主手=${back.ok} reason=${back.reason ?? "unknown"}）`);
      }
    } finally {
      result.cleanup = await cleanupG1WeaponCase(page, { identityBefore, spawned });
      addG1Step(testInfo, result, "Z 清理 GM 武器/刷敌并恢复身份", result.cleanup?.state?.ok ? "normalized" : "cleanup-observed", result.cleanup);
      await shotG1Evidence(page, testInfo, result, SHOTS[7]).catch((e) => { result.cleanupShotError = String(e?.message ?? e); });
      result.finishedAt = new Date().toISOString();
      saveG1Result(testInfo, result);
      try { await testInfo.attach(`${ROW_ID}-summary`, { body: JSON.stringify(result, null, 2), contentType: "application/json" }); } catch { /* ignore */ }
    }

    const executedAny = Object.values(result.rows).some((r) => r.status === "executed");
    const needShots = executedAny ? SHOTS : [SHOTS[0]];
    const bad = needShots.filter((name) => !result.shots.some((s) => s.name === name && (s.bytes ?? s.size) > 1_000));
    expect(bad, `证据截图完整性（缺失或小于 1KB：${bad.join("、") || "无"}）`).toEqual([]);

    const akRow = result.rows["RN-1127-0223"];
    const mossRow = result.rows["RN-1127-0224"];
    const fireRow = result.rows["RN-1127-0225"];
    if (akRow?.status === "executed") {
      expect(akRow.activeWeapon, "按 1 后主手应为 AK-74 Mk1（kl545_mk1）").toBe("kl545_mk1"); // A1
      expect(akRow.ammo, "AK-74 Mk1 弹匣应为产品字典 mag").toBe(resolveWeaponDef("kl545_mk1")?.mag); // A2
      expect(akRow.hudPresent, "切到 AK-74 Mk1 后快捷栏应可见").toBe(true);
      expect(akRow.hudMag, "HUD 快捷栏应显示 AK-74 Mk1 的产品字典弹匣数").toBe(String(resolveWeaponDef("kl545_mk1")?.mag)); // A3
    }
    if (mossRow?.status === "executed") {
      expect(mossRow.activeWeapon, "按 2 后主手应为 莫斯伯格 500 Mk1（harris500_mk1）").toBe("harris500_mk1"); // A5
      expect(mossRow.ammo, "莫斯伯格 500 Mk1 弹匣应为产品字典 mag").toBe(resolveWeaponDef("harris500_mk1")?.mag); // A6
      expect(mossRow.hudPresent, "切到莫斯伯格后快捷栏应可见").toBe(true);
      expect(mossRow.hudMag, "HUD 快捷栏应显示 莫斯伯格 500 Mk1 的产品字典弹匣数").toBe(String(resolveWeaponDef("harris500_mk1")?.mag)); // A7
    }
    if (fireRow?.status === "executed") {
      expect(fireRow.pointerLock, "站定开火前必须取得指针锁并发出左键输入").toBe(true); // A11
      expect(fireRow.ammoBefore - fireRow.ammoAfter, "站立开火 1 次弹匣应恰好减少 1 发").toBe(1); // A9
      expect(fireRow.shotTAfter, "开火后 lastShotT 应推进（大于开火前）").toBeGreaterThan(fireRow.shotTBefore); // A10
      expect(fireRow.hit?.damaged, "站定开火命中后目标应出现命中反馈（hp/护甲下降或 lastHitT/hitFx.at 推进）").toBe(true); // A13
    }
    if (Object.values(result.rows).length === 3 && Object.values(result.rows).every((r) => r.status === "failed")) {
      { const failMsg = "前置未满足： 三行前置全部不满足，整链未执行（skipped 不算 passed）"; addG1Step(testInfo, result, "前置构造失败（零 skip）", "failed", { reason: failMsg }); }
    }
    const unmetRows = Object.values(result.rows).filter((r) => r.status !== "executed").map((r) => r.reason);
    expect(unmetRows, "全部子用例行均应执行（不允许行跳过冒充通过）").toEqual([]);
    addG1Step(testInfo, result, "Z 统一断言完成", "asserted", {
      已执行行: Object.entries(result.rows).filter(([, r]) => r.status === "executed").map(([k]) => k),
      跳过行: Object.entries(result.rows).filter(([, r]) => r.status === "failed").map(([k, r]) => `${k}:${r.reason}`),
    });
  });
});
