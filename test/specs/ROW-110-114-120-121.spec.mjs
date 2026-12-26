/**
 * ROW-110-114-120-121 门与容器链：单 test 串行校验 — ROW-110 无工具普通门菜单(force 可用 + lockpick 缺工具置灰，只观察不按 E) → ROW-120 RoomKey 专用门 + 普通开锁器(无 lockpick 项、key 需专用钥匙、按 E 被拒、开锁器不减) → ROW-114 对应钥匙开锁(门 unlocked/open、钥匙消耗、开锁器不变、进屋、再次靠近无需 key) → ROW-121 容器逐件揭示(读条出现、存在 0<pending<max 中间态、可见条目=容器实际数)
 * 步骤链：initTestEnv(roam, force, ensureOnFoot) → ensureScene + 记录原身份 + ensureCriminal → 00-env.png → 110 只读菜单 → 120 GM 发开锁器 + RoomKey 门 → 114 GM 发钥匙 + 开锁进屋 + 再次靠近 → 121 容器逐件揭示 → 证据完整性/汇总 → A24–A26 → afterEach closeLootIfOpen + 恢复身份 + 显式 runCleanups
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 顺序由资源/状态依赖决定，不能换（当前无缺少资源的 GM 复位能力）：
 *       ① ROW-110 必须背包无开锁器（inv.lockpick>0 时 lockpick 不会置灰）；② ROW-120 先 GM 发 1 个开锁器，验证专用门不提供 lockpick、key 被拒、开锁器不减；③ ROW-114 再 GM 发对应钥匙解锁一扇 RoomKey 门并进屋（消耗一扇门、消耗一把钥匙）；④ ROW-121 最后打开一个未揭示容器逐件揭示（打开即消耗容器揭示进度）；
 *   - selfScene：test.use({ scene: false })，由本 spec 的 initTestEnv 统一初始化一次（resetStory:false、force:true、ensureOnFoot:true、why="ROW-110-114-120-121"）；
 *   - 一次性资源预算：门/容器按 registryKey(page,"door"|"container",id)（realm:epoch:loc）登记，已消费跳过；耗尽即 data-precondition skip；summary/annotation 记 tried 与预算；
 *   - GM 仅做 setup：发开锁器/发钥匙/身份；所有 GM 增量物品由 registerInventorySnapshotCleanup 记录基线（readInvCounts 联机优先 g.p.inv），afterEach 显式 runCleanups() 按增量回收（moveToIsolatedSpot → player.dropItem 丢弃 → verifyDropIsolation）；
 *   - 代码现状说明：每段保留独立 data-precondition 文案与 tried/预算统计，但任一段前置不满足调用 throw Error 会终止当前 test（整链结束，不是 continue 后续段）；summary/result.json 已由 addStep/saveResult 增量落盘；
 *   - 等待由产品状态驱动：GM 落袋 waitInvCount 8s（失败补发再等 8s）；菜单 key 项 8s 轮询（150ms 间隔）；开门 readDoor unlocked&&open 10s 轮询（200ms）；容器 readLootState pending 15s 轮询（150ms，4s 无 box 换候选）；唯一 waitForTimeout(600) 是 120 按 E 后结算防抖，非就绪判据；
 *   - 硬断言只读产品状态：menu.options id/blocked/missingTool、DOM disabled、doorOpened 事件计数、door.unlocked/open/stuckOpen、inv counts（readInvCount 读 g.p.inv）、zoneAt、mirrorBox/samples/visibleCount、loot scanBar；按 E 前均经 act(..., { allowPromptMenu:true, aliveProbe:false })；
 *   - 先截图 + 落盘 summary/result.json，最后统一业务断言（ROW-110/120/114 断言在各自段落动作后，ROW-121 断言在汇总后）；afterEach 恢复原身份并写 state-normalize annotation；
 *   - 改逻辑先改注释，注释与代码/ROW-110-114-120-121.assert.json 同步。
 *
 * 业务流（单 test，一次前置，按资源/状态依赖排序）：
 *   S0 前置（一次）：
 *       前置：页面可初始化；runId/环境可用
 *       动作：initTestEnv(page, "roam", { resetStory:false, force:true, ensureOnFoot:true, testInfo, why:"ROW-110-114-120-121" }) → ensureScene(locId="roam", nameIncludes="迈阿密") 校验场景 → identityBefore=readMaskState().identity → ensureCriminal（优先真实按 T：holdKey t 300ms → waitMaskUp 4s → waitActionGone 10s 且 identity==="criminal"；失败兜底 GM switchIdentity + waitIdentity 12s）→ installDoorObserver（订阅 bus doorOpened + patch loc.noise；写 annotation installed/noisePatched）
 *       断言：init.ok 否则 data-precondition(scene) skip（文案带 init.reason）；ensureScene 不匹配 → data-precondition(scene) skip；crim.ok 否则 data-precondition(state) skip
 *       证据：00-env.png（场景与红名就绪）
 *       结果：loc=roam/criminal；identityBefore 供 afterEach 恢复；后续各段共享同一场景/身份
 *
 *   ── 1) ROW-110 无工具普通门菜单（只读观察，不按 E，为后续段保留干净背包）──
 *   前置：场景/身份就绪；readInvCount("lockpick") 必须为 0（>0 → addStep skipped + data-precondition skip，文案带 inv.lockpick）；pickDoor({ mustLocked:true, breakable:true, lock:"ordinary", limit:6 }) 有候选门，否则 data-precondition(state) skip
 *   动作：逐候选门 standAtDoor(d.interId)（失败 tried110 记 reason 换下一扇）→ readMenuModel(d.interId)（null 记 menu-null）→ 找 options 的 force 与 lockpick 项（缺任一写 tried110 换下一扇）→ lp.blocked==null → addStep skipped + data-precondition skip（携带了开锁器，不满足「无工具」）→ 命中后 readMenuPrompt(page) 取 DOM，readDoorEvents() 取事件基线，截 110-menu.png
 *   断言：① A1 actions110.length > 0（门菜单出现） ② A2 hit110.dom.open === true（DOM 菜单打开） ③ A3 actions110 含 "force" ④ A4 actions110 含 "lockpick" ⑤ A5 hit110.force.blocked ?? null === null（破门可用） ⑥ A6 String(lockpick.blocked ?? "") 含 "开锁器" ⑦ A7 lockpick.missingTool === true ⑧ A8 domLockpick110?.disabled === true ⑨ A9 ev110.openedCount ?? 0 === 0（只观察不按 E，无 doorOpened） ⑩ A10 hit110.door.unlocked === false（门仍未解锁，无副作用）
 *   证据：110-menu.png（普通门菜单：破门可用 + 开锁缺工具）
 *   结果：addStep 记录门/选项/force.blocked/lockpick.blocked；普通门保持未解锁、背包未变
 *
 *   ── 2) ROW-120 RoomKey 专用门 + 普通开锁器（GM 发 1 个开锁器；仅观察 + 按 E 被拒）──
 *   前置：test.step("ROW-120 专用门拒绝开锁器") 内；registerInventorySnapshotCleanup(page) 记录快照并取 lockBase=snap.lockpick??0；gmGiveItemWithClaim(page, "lockpick", 1) 成功（失败 → addStep skipped + data-precondition skip，文案带 reason/give.error）
 *   动作：若 give.phase 且 phase!=="direct"（pending_inbox 走「离开场景→回州地图→travel.go 回 roam 自动签收」，最多 100s）→ 重新 ensureCriminal（重进场景会把身份重置为 civilian；幂等）→ 若 give.phase 且 phase!=="direct" 同样重新 ensureCriminal → pickDoor({ lockPrefix:"RoomKey", mustLocked:true, limit:30 })（失败 → skip state）→ readResourceBudget 写 annotation resource-budget(120) → 逐门：registryKey(page,"door",doorId) 已消费记 tried120(consumed-before) 跳过 → standAtDoor（失败 tried120）→ readMenuModel（null 记 menu-null）→ 找 key 项（无记 tried120）→ keyOpt.blocked==null 记「玩家已持有该门钥匙」换下一扇 → 命中后 readMenuPrompt；无命中 → skip state（tried120）
 *       落袋：waitInvCount(page, "lockpick", ">=", lockBase+1, 8_000)；未 ok → gmGiveItem("lockpick", 1) 补发一次再等 8s；lockBefore120=landed.count；未落袋 → addStep skipped + data-precondition skip（inv.lockpick 与期望写文案）
 *       观察：截 120-menu.png → act(page, press("e"), { allowPromptMenu:true, aliveProbe:false, reason:"120-press-E" }) → waitForTimeout(600)（按键后结算防抖）→ ev120=readDoorEvents() → lockAfter120=readInvCount("lockpick")
 *   断言：⑪ A11 actions120.length > 0（菜单打开） ⑫ A12 actions120 不含 "lockpick"（专用门不提供普通开锁器项） ⑬ A13 String(hit120.keyOpt.blocked ?? "") 含 "需要"（缺专用钥匙） ⑭ A14 ev120.openedCount ?? 0 === 0（按 E 后未开门） ⑮ A15 hit120.door.unlocked === false（门仍未解锁） ⑯ A16 lockAfter120 === lockBefore120（开锁器数量守恒）
 *   证据：120-menu.png（RoomKey 门：key 需专用钥匙、无 lockpick）
 *   结果：addStep 记录门/选项/key.blocked/开锁器前后数；门保持锁定、未 markConsumed；GM 开锁器进入 teardown 快照回收队列
 *
 *   ── 3) ROW-114 钥匙开锁进屋（GM 发对应钥匙，解锁并消耗一扇 RoomKey 门；进入室内 + 再次靠近验证）──
 *   前置：test.step("ROW-114 钥匙开锁进屋") 内；pickDoor({ lockPrefix:"RoomKey", mustLocked:true, limit:30 }) 有候选门（否则 skip state）；registerInventorySnapshotCleanup(page) 再次登记基线；readResourceBudget(page)；按 registryKey(page,"door",doorId) 过滤掉 isConsumed 门得 fresh（空 → addStep skipped + skip state，文案带预算 JSON）
 *   动作：逐 fresh 门：resolveKeyIdForLock(d.lock) 无 keyId 记 tried114(no-key-id) 换下一扇 → gmGiveItemWithClaim(page, keyId, 1)（最多 100s 含 pending_inbox 往返；失败记 give-fail 换下一扇）→ 无论 give 成败，读门前检查 readMaskState().identity，非 criminal 则幂等 ensureCriminal（重进场景签收会把身份重置为 civilian；不补则后续门 key 项全被阵营门禁 blocked）→ standAtDoor(d.interId)（失败记 tried114）→ 8s 内每 150ms 读 readMenuModel(d.interId) 找 key 项直到 blocked==null；仍 blocked/无 key 项记 tried114 换下一扇 → 命中 hit114={door, keyId}；无命中 → addStep skipped + skip state（tried114）
 *       基线：keyBefore=readInvCount(hit114.keyId)??0；lockBefore114=readInvCount("lockpick")??0；keyBefore<1 → addStep skipped + data-precondition skip（inv.<keyId>）
 *       开锁：截 114-menu.png → act(page, press("e"), { allowPromptMenu:true, aliveProbe:false, reason:"114-unlock" }) → 10s 内每 200ms 读 readDoor(hit114.door.doorId) 直到 unlocked&&open → keyAfter=readInvCount(hit114.keyId)??0；lockAfter114=readInvCount("lockpick")??0 → 若 unlocked&&open 则 markConsumed(hit114.door.regKey, {doorId, lock, keyId, run}) → 截 114-open.png → addStep（ROW-114 开锁）
 *   断言（开锁后）：⑰ A17 doorAfter114.unlocked ?? false === true ⑱ A18 doorAfter114.open ?? false === true ⑲ A19 keyAfter === keyBefore - 1（钥匙一次性消耗；守恒口径：钥匙 -1） ⑳ A20 lockAfter114 === lockBefore114（key 路径不消耗开锁器）
 *       进屋：enterThroughDoor(page, hit114.door)（失败 → addStep skipped「ROW-114 进入室内」+ skip state，文案带 reason）→ zone114=readZoneAt(page, enter.zoneKind) → 截 114-inside.png → addStep（ROW-114 进入室内）→ ㉑ A21 zone114.zoneId ?? null === hit114.door.zone（进入室内用 zoneAt，loc.def.id 恒 roam）
 *       再次靠近：standAtDoor(hit114.door.interId)（失败 → addStep skipped「ROW-114 再次靠近」+ skip input）→ reModel=readMenuModel(hit114.door.interId) → reActions114=options id 列表；doorRe114=readDoor(doorId) → addStep（ROW-114 再次靠近）→ ㉒ A22 reActions114 不含 "key"（已解锁门菜单为 open/close） ㉓ A23 doorRe114.open ?? false === true（门保持开启）
 *   证据：114-menu.png（RoomKey 门：key 项可用）、114-open.png（门已解锁并打开）、114-inside.png（进入门内区域）
 *   结果：该 RoomKey 门已解锁并 markConsumed（后续跑测跳过）；钥匙/开锁器数量前后值写入 steps 与汇总；GM 增量物品进入 teardown 回收队列
 *
 *   ── 4) ROW-121 容器逐件揭示（打开即消耗 1 个未揭示容器；只观察不拿取）──
 *   前置：installLootObserver（hook g.mirrorBox setter + 50ms 轮询；记录 scanBar selector list .loot-shell .bm-scan-bar, .rn-pc-cw-scan-bar:not([hidden])；写 annotation）；readLootState(page) 探针非 null（否则 addStep skipped + data-precondition skip「非联机 / 联机背包副本不可用（mirrorBox）」）；listInteractables({kind:"city_container"}) 过滤 enabled && !hidden；readResourceBudget(page)；按 registryKey(page,"container",c.id) 过滤 isConsumed 得 freshContainers（空 → addStep skipped + skip state，文案带预算 JSON）
 *   动作：对 freshContainers.slice(0, MAX_CONTAINERS=16) 逐容器：readInteractable(c.id) → resolveStand(live ?? c)（失败 tried121 记 stand:reason 换下一个）→ readInReach(c.id)（valid=false 抛 Error oracle-invalid fail-fast）→ act(page, press("e"), { allowPromptMenu:true, aliveProbe:false, reason:"121-open-<id>" }) → 15s 内每 150ms 读 readLootState：box.pending>0 且未截过 → 截 121-scan.png；pending===0 → break；无 box 且 >4s → break 换下一个
 *       分支：无 box → tried121 记 no-box + closeLootIfOpen 换下一个；首次拿到 box 且 pending===0 → 截 121-open.png
 *       采样：readLootSamples() → 过滤 key===loot.box.key → first=mine[0]（无则用当前 box visible/pending）→ initialTotal=first.visible+first.pending；maxPending=max(pending)；intermediates=样本中 0<pending<maxPending 个数；finalVisible=visibleCount(loot.box)
 *       资源登记：打开即 markConsumed(c.regKey) + markConsumed(registryKey(page,"container",loot.box.key))，meta 含 {id, boxKey, initialTotal, maxPending, intermediates, finalVisible, run}
 *       命中：initialTotal>=2 && intermediates>=1 → picked121={...} break；否则 closeLootIfOpen 继续；全部失败 → addStep skipped + data-precondition skip（tried121）
 *   断言：命中后 closeLootIfOpen → addStep（ROW-121 容器逐件揭示）→（汇总后）㉔ A24 picked121.scanBar === true（出现搜索读条） ㉕ A25 picked121.intermediates > 0（存在逐件揭示中间态） ㉖ A26 picked121.finalVisible === picked121.initialTotal（揭示条目等于容器实际数量）
 *   证据：121-scan.png（逐件揭示中，首次 pending>0 截取）、121-open.png（容器完全揭示，首次 pending===0 截取）
 *   结果：picked121 快照写 steps/summary；已打开容器登记消费
 *
 *   ── Z 收尾：证据完整性 + 汇总 + 最终断言 + afterEach 清理 ──
 *   Z1 证据完整性：badShots=shots 中不存在或 size<=1000 → expect(badShots.map(name)).toEqual([])；addStep 记录截图数量
 *   Z2 汇总落盘：attach ROW-110-114-120-121-summary（row110/row120/row114/row121 各自 door/key/actions/events/tried/budget 与 shots 列表）+ saveResult(result.json)
 *   Z3 硬断言：A24–A26（ROW-121，在汇总之后统一断言；ROW-110/120/114 已在各自段落断言）
 *   Z4 afterEach（失败/跳过也执行）：closeLootIfOpen(page) → restoreIdentity(identityBefore) 并写 state-normalize text-check annotation（恢复失败只留痕不掩盖主断言）→ 显式 runCleanups()（按快照增量丢弃 GM 发的开锁器/钥匙，丢弃前 moveToIsolatedSpot，返回结果写 cleanup(explicit) annotation）
 *
 * 前置 / skip 条件（全部 data-precondition；按 kind 分组；代码现状为任一 skip 终止当前 test，保留各段独立文案与 tried 统计）：
 *   - scene：initTestEnv("roam") 失败（init.reason）；ensureScene 不在 roam（迈阿密）或页面不在场景（locId=null）；非联机 / mirrorBox 不可用（readLootState 返回 null，代码 skip 为 data-precondition，assert.json 未单列该条）
 *   - state：ensureCriminal 失败（identity 无法建立红名）；ROW-110 背包已有开锁器（inv.lockpick>0，assert.json 归 state）；无「上锁 + ordinary + 可破坏」门；无「可站位且菜单含 force+lockpick」的 ordinary 门；无上锁 RoomKey 门；ROW-120 无「可站位且菜单含 key 项且 key 被 blocked」的 RoomKey 门（tried120）；ROW-114 RoomKey 门已消费且无 fresh（registry；预算）；无「可站位 + 钥匙生效」的 RoomKey 门（tried114）；无法穿过 door 进入室内（enterThroughDoor 失败）；无 enabled 且非 hidden 的 city_container；未揭示容器已消费且无 fresh（registry；预算）；无「件数≥2 且逐件揭示」的未开容器（tried121）
 *   - inventory：ROW-110 携带开锁器（lockpick.blocked==null）；ROW-120 GM 发开锁器失败或两次 8s 轮询后未落袋（inv.lockpick < lockBase+1）；ROW-114 GM 发钥匙失败或背包无对应钥匙（keyBefore<1）
 *   - input：standAtDoor 均失败（resolveStand/tp/朝向 未命中，tried 记 reason）；ROW-114 再次靠近 standAtDoor 失败；ROW-121 resolveStand 失败（tried 记 stand:reason）；按 E 后 4s 无 box（tried 记 no-box 换下一个）；readInReach.valid=false 时抛 oracle-invalid（fail-fast，非 skip）
 *
 * 资源预算：一次性资源按 realm:epoch:locId 生成 registryKey 登记（recording/reports/resource-consumed.json）：
 *   - 门：ROW-114 仅 unlocked&&open 后 markConsumed(registryKey(page,"door",doorId))，ROW-114/ROW-120 候选门均先过滤 isConsumed；ROW-120 被拒不消费；
 *   - 容器：ROW-121 每次打开容器立即 markConsumed(inter regKey) + markConsumed(container boxKey)；已消费跳过；
 *   - 耗尽：对应段无 fresh 候选 → data-precondition(state) skip（文案带预算 JSON）；
 *   - GM 物品：ROW-120 开锁器 / ROW-114 钥匙经 registerInventorySnapshotCleanup 基线 + afterEach 显式 runCleanups 按增量回收（readInvCounts 联机优先 g.p.inv；丢弃前隔离落点）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、110-menu.png、120-menu.png、114-menu.png、114-open.png、114-inside.png、121-scan.png、121-open.png
 *
 * 断言顺序：S0 初始化/身份 → 110 选门/菜单 → 110-menu.png → A1–A10 → 120 发开锁器/选门/落袋 → 120-menu.png → 按 E → A11–A16 → 114 发钥匙/选门/轮询 → 114-menu.png → 按 E 开锁 → 114-open.png → A17–A20 → 进屋 → 114-inside.png → A21 → 再次靠近 → A22–A23 → 121 观察器/枚举/逐容器轮询 → 121-scan.png/121-open.png → markConsumed → 证据完整性/落盘 summary → A24–A26。
 * 预期耗时：约 4–8 分钟（test.setTimeout 600s 上限；S0 初始化/红名约 30–60s，110 约 15–40s，120 含 GM 发放落袋与可能的 pending_inbox 往返约 30–120s，114 含 GM 发钥匙/开锁/进屋约 30–120s，121 最多 16 个容器候选×（站位+按 E+最多 15s 轮询）约 30–120s，收尾清理/截图约 10s）。
 */

import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { act } from "../flows/guard.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { ensureScene, readInteractable, resolveStand, readInReach } from "../flows/stand.mjs";
import {
  pickDoor, readDoor, installDoorObserver, readDoorEvents, readZoneAt,
  enterThroughDoor, resolveKeyIdForLock, standAtDoor,
} from "../flows/door.mjs";
import { readMenuPrompt, readMenuModel, closeLootIfOpen } from "../flows/multi-option.mjs";
import { ensureCriminal, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { gmGiveItem, gmGiveItemWithClaim } from "../flows/gm.mjs";
import { readInvCount, readLootState, installLootObserver, readLootSamples, visibleCount } from "../flows/loot-state.mjs";
import { registerInventorySnapshotCleanup, runCleanups, waitInvCount } from "../flows/temp-items.mjs";
import { isConsumed, markConsumed, registryKey, readResourceBudget } from "../flows/resource-budget.mjs";
import { listInteractables } from "../../packages/precise-interact/index.mjs";

/**
 * ROW-110-114-120-121 门与容器链：无工具门菜单 → RoomKey 拒绝开锁器 → 钥匙开锁进屋 → 容器逐件揭示
 *
 * 顺序（资源依赖，不能换，在开发没有提供缺少的资源相关GM之前）：
 *   1. ROW-110 只读：必须背包无开锁器，否则 lockpick 不会置灰
 *   2. ROW-120：GM 发 1 个开锁器，验证 RoomKey 门不提供 lockpick、key 被拒、开锁器不减
 *   3. ROW-114：GM 发对应钥匙，钥匙开锁 → 进屋 → 再次靠近无需开锁（消耗一扇 RoomKey 门）
 *   4. ROW-121：打开一个未揭示容器，逐件揭示（消耗一个容器）
 *
 * 资源预算（无 GM 复位时）：门解锁在房间存活期不可逆、容器 reveals 打开即消耗，
 * 因此按 realm:epoch:loc 登记（resource-budget.mjs），优先用没消耗过的；耗尽即 data-precondition skip。
 *
 * 状态归一：执行前记录身份，结束后恢复；GM 发的物品走快照回收（联机背包读 g.p.inv），显式排空清理队列。
 * 前置：selfScene（test.use scene:false + cases.json）；GM 仅发钥匙/开锁器/身份 setup。
 * 证据：00-env / 110-menu / 120-menu / 114-menu / 114-open / 114-inside / 121-scan / 121-open + result.json。
 */
const SCENE_ID = "roam";
const SCENE_NAME = "迈阿密";
const LOCKPICK_ID = "lockpick";
const CONTAINER_KIND = "city_container";
const MAX_CANDIDATES = 6;
const MAX_CONTAINERS = 16;

const steps = [];
const shots = [];

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-110-114-120-121",
      name: "门与容器链（110→120→114→121）",
      module: "身份与通缉 / 搜刮与收益",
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

let identityBefore = null;
let godGuard = null;

test.describe.configure({ retries: 0 });
test.use({ scene: false }); // selfScene：由 spec 的 initTestEnv 统一初始化

test.describe("ROW-110-114-120-121 门与容器链", () => {
  test.afterEach(async ({ game }, testInfo) => {
    if (godGuard) {
      const godRestore = await restoreGodGuard(game.page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      godGuard = null;
      testInfo.annotations.push({ type: "text-check", description: `god-guard-restore: before=${godRestore.before} after=${godRestore.after} ok=${godRestore.ok} method=${godRestore.action}${godRestore.reason ? ` reason=${godRestore.reason}` : ""}` });
    }
    await closeLootIfOpen(game.page).catch(() => undefined);
    if (identityBefore) {
      const restore = await restoreIdentity(game.page, identityBefore).catch((err) => ({ ok: false, error: String(err?.message ?? err) }));
      const after = await readMaskState(game.page).catch(() => null);
      console.log(new Date().toISOString(), "[chain]", "identity-restore", JSON.stringify({ to: identityBefore, ok: restore?.ok !== false, after: after?.identity ?? null }));
      testInfo.annotations.push({ type: "text-check", description: `state-normalize: 恢复身份 ${identityBefore}（${after?.identity === identityBefore ? "ok" : "失败"}，after=${after?.identity ?? "unknown"}）` });
    }
    // fixture 的 afterEach 在批次末偶发不执行（实测 cleanup 丢失）→ 本用例显式排空队列
    const cleaned = await runCleanups().catch(() => []);
    if (cleaned.length) testInfo.annotations.push({ type: "text-check", description: `cleanup(explicit): ${JSON.stringify(cleaned).slice(0, 240)}` });
  });

  test("无工具门菜单 → 专用门拒绝开锁器 → 钥匙开锁进屋 → 容器逐件揭示", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo); // 早期 skip 也留 result.json

    // ---------- 前置：场景 + 原身份 + 红名 ----------
    await test.step("场景 + 身份前置", async () => {
      const init = await initTestEnv(page, SCENE_ID, {
        resetStory: false,
        force: true,
        ensureOnFoot: true,
        testInfo,
        why: "ROW-110-114-120-121",
      });
      if (!init.ok) {
        addStep(testInfo, "场景 + 身份前置", "skipped", `initTestEnv(${SCENE_ID}) 失败：${init.reason}`);
        throw new Error( `data-precondition: 环境初始化失败（${init.reason}）`);
      }
      await ensureScene(page, { test, testInfo, locId: SCENE_ID, nameIncludes: SCENE_NAME, reason: "ROW-110-114-120-121" });
      godGuard = await beginGodGuard(page, { why: "ROW-110-114-120-121" });
      testInfo.annotations.push({ type: "text-check", description: `god-guard: before=${godGuard.before} after=${godGuard.after} ok=${godGuard.ok} method=${godGuard.action}${godGuard.reason ? ` reason=${godGuard.reason}` : ""}` });
      identityBefore = (await readMaskState(page))?.identity ?? "civilian";
      const crim = await ensureCriminal(page);
      if (!crim.ok) {
        addStep(testInfo, "场景 + 身份前置", "skipped", `identity 无法建立红名（${crim.reason ?? crim.method}）`);
        throw new Error( `data-precondition: identity 无法建立红名（${crim.reason ?? crim.method}）`);
      }
      await shot(page, testInfo, "00-env.png", "场景与红名就绪");
      addStep(testInfo, "场景 + 身份前置", "passed",
        `场景=${SCENE_ID}（${SCENE_NAME}）身份=criminal 建立方式=${crim.method} 原身份=${identityBefore ?? "未知"}`);
    });

    const obs = await installDoorObserver(page);
    testInfo.annotations.push({ type: "text-check", description: `door-observer: ${obs.installed ? "ok" : "miss"} noisePatched=${obs.noisePatched} | ${obs.reason ?? ""}` });

    // ---------- 1) ROW-110：无工具时普通门菜单 ----------
    const lockpickAtStart = await readInvCount(page, LOCKPICK_ID);
    if ((lockpickAtStart ?? 0) > 0) {
      addStep(testInfo, "ROW-110 无工具门菜单", "skipped", `背包已有开锁器（inv.lockpick=${lockpickAtStart}）`);
      throw new Error( `data-precondition: 背包已有开锁器（inv.lockpick=${lockpickAtStart}），不满足「无工具」前置`);
    }
    const ordinary = await pickDoor(page, { mustLocked: true, breakable: true, lock: "ordinary", limit: MAX_CANDIDATES });
    if (!ordinary.ok) {
      addStep(testInfo, "ROW-110 无工具门菜单", "skipped", `无「上锁 + ordinary + 可破坏」的门（${ordinary.reason}）`);
      throw new Error( `data-precondition: 无「上锁 + ordinary + 可破坏」的门（${ordinary.reason}）`);
    }
    let hit110 = null;
    const tried110 = [];
    for (const d of ordinary.doors) {
      const stand = await standAtDoor(page, d.interId);
      if (!stand.ok) { tried110.push({ id: d.doorId, reason: stand.reason }); continue; }
      const model = await readMenuModel(page, d.interId);
      if (!model) { tried110.push({ id: d.doorId, reason: "menu-null" }); continue; }
      const force = (model.options ?? []).find((o) => o.id === "force") ?? null;
      const lp = (model.options ?? []).find((o) => o.id === "lockpick") ?? null;
      if (!force || !lp) { tried110.push({ id: d.doorId, reason: `无 force/lockpick（options=${JSON.stringify((model.options ?? []).map((o) => o.id))}）` }); continue; }
      if (lp.blocked == null) {
        addStep(testInfo, "ROW-110 无工具门菜单", "skipped", `lockpick 未 blocked，不满足「无工具」（door=${d.doorId}）`);
        throw new Error( `data-precondition: 携带了开锁器，不满足「无工具」前置（door=${d.doorId}）`);
      }
      hit110 = { door: d, model, force, lockpick: lp, dom: await readMenuPrompt(page) };
      break;
    }
    if (!hit110) {
      addStep(testInfo, "ROW-110 无工具门菜单", "skipped", `无「可站位且菜单含 force+lockpick」的门（tried=${JSON.stringify(tried110)}）`);
      throw new Error( `data-precondition: 无「可站位且菜单含 force+lockpick」的门（tried=${JSON.stringify(tried110)}）`);
    }
    const actions110 = (hit110.model.options ?? []).map((o) => o.id);
    const domLockpick110 = (hit110.dom.options ?? []).find((o) => o.action === "lockpick") ?? null;
    const ev110 = await readDoorEvents(page);
    await shot(page, testInfo, "110-menu.png", "普通门菜单：破门可用 + 开锁缺工具");
    addStep(testInfo, "ROW-110 无工具门菜单", "passed",
      `门=${hit110.door.doorId} 选项=${JSON.stringify(actions110)} force.blocked=${hit110.force.blocked ?? "无"} lockpick.blocked=${hit110.lockpick.blocked ?? "无"}`);

    expect(actions110.length, `ROW-110 应出现门菜单（actions=${JSON.stringify(actions110)}）`).toBeGreaterThan(0); // A1
    expect(hit110.dom.open, "ROW-110 菜单应打开").toBe(true); // A2
    expect(actions110, `ROW-110 应含 force 破门选项（actions=${JSON.stringify(actions110)}）`).toContain("force"); // A3
    expect(actions110, `ROW-110 应含 lockpick 开锁选项（actions=${JSON.stringify(actions110)}）`).toContain("lockpick"); // A4
    expect(hit110.force.blocked ?? null, `ROW-110 force 应可用（blocked=${hit110.force.blocked}）`).toBeNull(); // A5
    expect(String(hit110.lockpick.blocked ?? ""), `ROW-110 lockpick 应提示缺工具（blocked=${hit110.lockpick.blocked}）`).toContain("开锁器"); // A6
    expect(hit110.lockpick.missingTool, "ROW-110 lockpick 应标记 missingTool").toBe(true); // A7
    expect(domLockpick110?.disabled, `ROW-110 DOM lockpick 应 disabled（dom=${JSON.stringify(hit110.dom.options)}）`).toBe(true); // A8
    expect(ev110?.openedCount ?? 0, "ROW-110 只观察不应开门").toBe(0); // A9
    expect(hit110.door.unlocked, "ROW-110 门应仍未解锁").toBe(false); // A10

    // ---------- 2) ROW-120：RoomKey 专用门 + 普通开锁器 ----------
    let lockBefore120 = 0;
    let lockAfter120 = 0;
    const tried120 = [];
    await test.step("ROW-120 专用门拒绝开锁器", async () => {
      const snap = await registerInventorySnapshotCleanup(page);
      const lockBase = Number(snap?.[LOCKPICK_ID] ?? 0);
      const give = await gmGiveItemWithClaim(page, LOCKPICK_ID, 1);
      if (!give.ok) {
        addStep(testInfo, "ROW-120 专用门拒绝开锁器", "skipped", `GM 发开锁器失败（${give.reason ?? give.give?.error ?? "unknown"}）`);
        throw new Error( `data-precondition: GM 发开锁器失败（${give.reason ?? give.give?.error ?? "unknown"}）`);
      }
      // gmGiveItemWithClaim 若走「快递柜→重进场景签收」会把身份重置为 civilian；重进后重新戴面具回 criminal（幂等）
      if (give.phase && give.phase !== "direct") await ensureCriminal(page).catch(() => null);
      const rk = await pickDoor(page, { lockPrefix: "RoomKey", mustLocked: true, limit: 30 });
      if (!rk.ok) {
        addStep(testInfo, "ROW-120 专用门拒绝开锁器", "skipped", `无上锁的 RoomKey 门（${rk.reason}）`);
        throw new Error( `data-precondition: 无上锁的 RoomKey 专用门（${rk.reason}）`);
      }
      const budget = await readResourceBudget(page);
      testInfo.annotations.push({ type: "text-check", description: `resource-budget(120): ${JSON.stringify(budget)}` });

      let hit120 = null;
      for (const d of rk.doors) {
        const regKey = await registryKey(page, "door", d.doorId);
        if (isConsumed(regKey)) { tried120.push({ id: d.doorId, reason: "consumed-before" }); continue; }
        const stand = await standAtDoor(page, d.interId);
        if (!stand.ok) { tried120.push({ id: d.doorId, reason: stand.reason }); continue; }
        const model = await readMenuModel(page, d.interId);
        if (!model) { tried120.push({ id: d.doorId, reason: "menu-null" }); continue; }
        const keyOpt = (model.options ?? []).find((o) => o.id === "key") ?? null;
        if (!keyOpt) { tried120.push({ id: d.doorId, reason: `无 key 项（options=${JSON.stringify((model.options ?? []).map((o) => o.id))}）` }); continue; }
        if (keyOpt.blocked == null) { tried120.push({ id: d.doorId, reason: "玩家已持有该门钥匙" }); continue; }
        hit120 = { door: d, model, keyOpt, dom: await readMenuPrompt(page) };
        break;
      }
      if (!hit120) {
        addStep(testInfo, "ROW-120 专用门拒绝开锁器", "skipped", `无「可站位且菜单含 key 项」的 RoomKey 门（tried=${JSON.stringify(tried120)}）`);
        throw new Error( `data-precondition: 无「可站位且菜单含 key 项」的 RoomKey 门（tried=${JSON.stringify(tried120)}）`);
      }

      const want = lockBase + 1;
      let landed = await waitInvCount(page, LOCKPICK_ID, ">=", want, { timeoutMs: 8_000 });
      if (!landed.ok) {
        await gmGiveItem(page, LOCKPICK_ID, 1).catch(() => undefined);
        landed = await waitInvCount(page, LOCKPICK_ID, ">=", want, { timeoutMs: 8_000 });
      }
      if (!landed.ok) {
        addStep(testInfo, "ROW-120 专用门拒绝开锁器", "skipped", `GM 发开锁器未落袋（inv=${landed.count}，期望 ≥${want}）`);
        throw new Error( `data-precondition: 背包无开锁器（inv.${LOCKPICK_ID}=${landed.count}，期望 ≥${want}）`);
      }
      lockBefore120 = landed.count;
      const actions120 = (hit120.model.options ?? []).map((o) => o.id);
      await shot(page, testInfo, "120-menu.png", "RoomKey 门：key 需专用钥匙、无 lockpick");

      await act(page, async () => { await page.keyboard.press("e"); }, { allowPromptMenu: true, aliveProbe: false, reason: "120-press-E" });
      await page.waitForTimeout(600);
      const ev120 = await readDoorEvents(page);
      lockAfter120 = await readInvCount(page, LOCKPICK_ID) ?? 0;
      addStep(testInfo, "ROW-120 专用门拒绝开锁器", "passed",
        `门=${hit120.door.doorId} 选项=${JSON.stringify(actions120)} key.blocked=${hit120.keyOpt.blocked ?? "无"} 开锁器 ${lockBefore120}→${lockAfter120}`);

      expect(actions120.length, `ROW-120 菜单应打开（actions=${JSON.stringify(actions120)}）`).toBeGreaterThan(0); // A11
      expect(actions120, `ROW-120 专用门不应提供 lockpick 项（actions=${JSON.stringify(actions120)}）`).not.toContain("lockpick"); // A12
      expect(String(hit120.keyOpt.blocked ?? ""), `ROW-120 key 项应被 blocked（blocked=${hit120.keyOpt.blocked}）`).toContain("需要"); // A13
      expect(ev120?.openedCount ?? 0, `ROW-120 门不应被打开（opened=${ev120?.openedCount}）`).toBe(0); // A14
      expect(hit120.door.unlocked, "ROW-120 门应仍未解锁").toBe(false); // A15
      expect(lockAfter120, `ROW-120 开锁器不应减少（before=${lockBefore120}，after=${lockAfter120}）`).toBe(lockBefore120); // A16
    });

    // ---------- 3) ROW-114：钥匙开锁进屋 ----------
    let hit114 = null;
    let keyBefore = 0;
    let keyAfter = 0;
    let lockBefore114 = 0;
    let lockAfter114 = 0;
    let doorAfter114 = null;
    let zone114 = null;
    let reActions114 = [];
    let doorRe114 = null;
    const tried114 = [];
    await test.step("ROW-114 钥匙开锁进屋", async () => {
      const rk = await pickDoor(page, { lockPrefix: "RoomKey", mustLocked: true, limit: 30 });
      if (!rk.ok) {
        addStep(testInfo, "ROW-114 钥匙开锁进屋", "skipped", `无上锁的 RoomKey 门（${rk.reason}）`);
        throw new Error( `data-precondition: 无上锁的 RoomKey 门（${rk.reason}）`);
      }
      await registerInventorySnapshotCleanup(page);
      const budget = await readResourceBudget(page);
      const fresh = [];
      const skipped = [];
      for (const d of rk.doors) {
        const regKey = await registryKey(page, "door", d.doorId);
        if (isConsumed(regKey)) { skipped.push(d.doorId); continue; }
        fresh.push({ ...d, regKey });
      }
      if (!fresh.length) {
        addStep(testInfo, "ROW-114 钥匙开锁进屋", "skipped", `RoomKey 门已被前次跑测解锁且无 GM 复位（预算=${JSON.stringify(budget)}）`);
        throw new Error( `data-precondition: RoomKey 门已被前次跑测解锁且无 GM 复位（registry；预算=${JSON.stringify(budget)}）`);
      }
      for (const d of fresh) {
        const keyId = resolveKeyIdForLock(d.lock);
        if (!keyId) { tried114.push({ id: d.doorId, lock: d.lock, reason: "no-key-id" }); continue; }
        const give = await gmGiveItemWithClaim(page, keyId, 1);
        // gmGiveItemWithClaim 若走「快递柜→重进场景签收」会把身份重置为 civilian；即使 give 失败或直落，
        // 也要先按实际身份幂等补回 criminal，否则后续门 key 项全被阵营门禁 blocked（「你必须先戴面具成为红名劫匪」）。
        if ((await readMaskState(page))?.identity !== "criminal") await ensureCriminal(page).catch(() => null);
        if (!give.ok) { tried114.push({ id: d.doorId, reason: `give-fail:${give.reason ?? give.give?.error}` }); continue; }
        const stand = await standAtDoor(page, d.interId);
        if (!stand.ok) { tried114.push({ id: d.doorId, reason: stand.reason }); continue; }
        let keyOpt = null;
        const t0 = Date.now();
        while (Date.now() - t0 < 8_000) {
          const model = await readMenuModel(page, d.interId);
          keyOpt = (model?.options ?? []).find((o) => o.id === "key") ?? null;
          if (keyOpt && keyOpt.blocked == null) break;
          await page.waitForTimeout(150);
        }
        if (!keyOpt || keyOpt.blocked != null) { tried114.push({ id: d.doorId, reason: `key 仍 blocked（${keyOpt?.blocked ?? "no-key-opt"}）` }); continue; }
        hit114 = { door: d, keyId };
        break;
      }
      if (!hit114) {
        addStep(testInfo, "ROW-114 钥匙开锁进屋", "skipped", `无「可站位 + 钥匙生效」的 RoomKey 门（tried=${JSON.stringify(tried114)}）`);
        throw new Error( `data-precondition: 无「可站位 + 钥匙生效」的 RoomKey 门（tried=${JSON.stringify(tried114)}）`);
      }
      keyBefore = (await readInvCount(page, hit114.keyId)) ?? 0;
      lockBefore114 = (await readInvCount(page, LOCKPICK_ID)) ?? 0;
      if (keyBefore < 1) {
        addStep(testInfo, "ROW-114 钥匙开锁进屋", "skipped", `背包无对应钥匙（inv.${hit114.keyId}=${keyBefore}）`);
        throw new Error( `data-precondition: 背包无对应钥匙（inv.${hit114.keyId}=${keyBefore}）`);
      }
      await shot(page, testInfo, "114-menu.png", "RoomKey 门：key 项可用");

      await act(page, async () => { await page.keyboard.press("e"); }, { allowPromptMenu: true, aliveProbe: false, reason: "114-unlock" });
      const t1 = Date.now();
      while (Date.now() - t1 < 10_000) {
        doorAfter114 = await readDoor(page, hit114.door.doorId);
        if (doorAfter114?.unlocked && doorAfter114?.open) break;
        await page.waitForTimeout(200);
      }
      keyAfter = (await readInvCount(page, hit114.keyId)) ?? 0;
      lockAfter114 = (await readInvCount(page, LOCKPICK_ID)) ?? 0;
      if (doorAfter114?.unlocked && doorAfter114?.open) {
        markConsumed(hit114.door.regKey, { doorId: hit114.door.doorId, lock: hit114.door.lock, keyId: hit114.keyId, run: process.env.RN_RUN_ID ?? null });
      }
      await shot(page, testInfo, "114-open.png", "门已解锁并打开");
      addStep(testInfo, "ROW-114 开锁", "passed",
        `门=${hit114.door.doorId} lock=${hit114.door.lock} 钥匙 ${hit114.keyId} ${keyBefore}→${keyAfter} 开锁器 ${lockBefore114}→${lockAfter114} unlocked=${doorAfter114?.unlocked} open=${doorAfter114?.open}`);

      expect(doorAfter114?.unlocked ?? false, "ROW-114 门应已解锁").toBe(true); // A17
      expect(doorAfter114?.open ?? false, "ROW-114 门应已打开").toBe(true); // A18
      expect(keyAfter, `ROW-114 钥匙应被消耗（before=${keyBefore}，after=${keyAfter}）`).toBe(keyBefore - 1); // A19
      expect(lockAfter114, `ROW-114 开锁器不应被消耗（before=${lockBefore114}，after=${lockAfter114}）`).toBe(lockBefore114); // A20

      const enter = await enterThroughDoor(page, hit114.door);
      if (!enter.ok) {
        addStep(testInfo, "ROW-114 进入室内", "skipped", `无法穿过 door 进入室内（${enter.reason}）`);
        throw new Error( `data-precondition: 无法穿过 door 进入室内（${enter.reason}）`);
      }
      zone114 = await readZoneAt(page, enter.zoneKind);
      await shot(page, testInfo, "114-inside.png", "进入门内区域");
      addStep(testInfo, "ROW-114 进入室内", "passed", `zone=${zone114?.zoneId ?? "无"}（期望 ${hit114.door.zone}）`);
      expect(zone114?.zoneId ?? null, `ROW-114 应进入门所在 zone（期望 ${hit114.door.zone}，实际 ${zone114?.zoneId}）`).toBe(hit114.door.zone); // A21

      const stand2 = await standAtDoor(page, hit114.door.interId);
      if (!stand2.ok) {
        addStep(testInfo, "ROW-114 再次靠近", "skipped", `再次靠近 door 失败（${stand2.reason}）`);
        throw new Error( `data-precondition: 再次靠近 door 失败（${stand2.reason}）`);
      }
      const reModel = await readMenuModel(page, hit114.door.interId);
      reActions114 = (reModel?.options ?? []).map((o) => o.id);
      doorRe114 = await readDoor(page, hit114.door.doorId);
      addStep(testInfo, "ROW-114 再次靠近", "passed", `选项=${JSON.stringify(reActions114)} 门 open=${doorRe114?.open}`);
      expect(reActions114, `ROW-114 再次进入不应再需要开锁（actions=${JSON.stringify(reActions114)}）`).not.toContain("key"); // A22
      expect(doorRe114?.open ?? false, "ROW-114 门应保持开启").toBe(true); // A23
    });

    // ---------- 4) ROW-121：容器逐件揭示 ----------
    const obsLoot = await installLootObserver(page);
    testInfo.annotations.push({ type: "text-check", description: `loot-observer: ${obsLoot.installed ? "ok" : "miss"} hooked=${obsLoot.hooked} | ${obsLoot.reason ?? ""}` });
    const probeLoot = await readLootState(page);
    if (!probeLoot) {
      addStep(testInfo, "ROW-121 容器逐件揭示", "skipped", "非联机 / mirrorBox 不可用");
      throw new Error( "data-precondition: 非联机 / 联机背包副本不可用（mirrorBox）");
    }
    const containers = (await listInteractables(page, { kind: CONTAINER_KIND })).filter((c) => c.enabled && !c.hidden);
    const budgetLoot = await readResourceBudget(page);
    const freshContainers = [];
    for (const c of containers) {
      const regKey = await registryKey(page, "container", c.id);
      if (isConsumed(regKey)) continue;
      freshContainers.push({ ...c, regKey });
    }
    if (!freshContainers.length) {
      addStep(testInfo, "ROW-121 容器逐件揭示", "skipped", `未揭示容器已被前次跑测消耗且无 GM 复位（预算=${JSON.stringify(budgetLoot)}）`);
      throw new Error( `data-precondition: 未揭示容器已被前次跑测消耗且无 GM 复位（registry；预算=${JSON.stringify(budgetLoot)}）`);
    }
    let picked121 = null;
    const tried121 = [];
    let scanShot = false;
    let openShot = false;
    for (const c of freshContainers.slice(0, MAX_CONTAINERS)) {
      const live = await readInteractable(page, c.id);
      const stand = await resolveStand(page, live ?? c);
      if (!stand.ok) { tried121.push({ id: c.id, reason: `stand:${stand.reason}` }); continue; }
      const reach = await readInReach(page, c.id);
      if (!reach.valid) throw new Error(`oracle-invalid: readInReach 判据失效（${reach.reason}，targetId=${c.id}）`);
      await act(page, async () => { await page.keyboard.press("e"); }, { allowPromptMenu: true, aliveProbe: false, reason: `121-open-${c.id}` });
      let loot = null;
      const t0 = Date.now();
      while (Date.now() - t0 < 15_000) {
        loot = await readLootState(page);
        if (loot?.box && loot.box.pending > 0 && !scanShot) {
          await shot(page, testInfo, "121-scan.png", "逐件揭示中（读条/未揭示）");
          scanShot = true;
        }
        if (loot?.box && loot.box.pending === 0) break;
        if (!loot?.box && Date.now() - t0 > 4_000) break; // 4s 无 box：打不开/被锁，换下一个
        await page.waitForTimeout(150);
      }
      if (!loot?.box) { tried121.push({ id: c.id, reason: "no-box" }); await closeLootIfOpen(page); continue; }
      if (!openShot) {
        await shot(page, testInfo, "121-open.png", "容器完全揭示");
        openShot = true;
      }
      const samples = await readLootSamples(page);
      const mine = (samples?.samples ?? []).filter((s) => s.key === loot.box.key);
      const first = mine[0] ?? { visible: visibleCount(loot.box), pending: loot.box.pending };
      const initialTotal = (first.visible ?? 0) + (first.pending ?? 0);
      const maxPending = mine.reduce((m, s) => Math.max(m, s.pending), 0);
      const intermediates = mine.filter((s) => s.pending > 0 && s.pending < maxPending).length;
      const finalVisible = visibleCount(loot.box);
      const meta = { id: c.id, boxKey: loot.box.key, initialTotal, maxPending, intermediates, finalVisible, run: process.env.RN_RUN_ID ?? null };
      markConsumed(c.regKey, meta);
      markConsumed(await registryKey(page, "container", loot.box.key), meta);
      tried121.push({ id: c.id, key: loot.box.key, initialTotal, maxPending, intermediates, finalVisible });
      if (initialTotal >= 2 && intermediates >= 1) {
        picked121 = { id: c.id, key: loot.box.key, initialTotal, maxPending, intermediates, finalVisible, scanBar: Boolean(samples?.scanBar), ui: loot.ui };
        break;
      }
      await closeLootIfOpen(page);
    }
    if (!picked121) {
      addStep(testInfo, "ROW-121 容器逐件揭示", "skipped", `无「件数≥2 且逐件揭示」的未开容器（tried=${JSON.stringify(tried121)}）`);
      throw new Error( `data-precondition: 无「件数≥2 且逐件揭示」的未开容器（tried=${JSON.stringify(tried121)}）`);
    }
    await closeLootIfOpen(page);
    addStep(testInfo, "ROW-121 容器逐件揭示", "passed",
      `容器=${picked121.id} 总件数=${picked121.initialTotal} 最大未揭示=${picked121.maxPending} 中间态=${picked121.intermediates} 最终可见=${picked121.finalVisible} 读条=${picked121.scanBar ? "有" : "无"}`);

    // ---------- 证据 + 汇总 ----------
    const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "证据截图", badShots.length ? "failed" : "passed", `共 ${shots.length} 张截图`);
    expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    await testInfo.attach("ROW-110-114-120-121-summary", {
      body: JSON.stringify({
        row110: { door: hit110.door, actions: actions110, dom: hit110.dom, events: ev110, tried: tried110 },
        row120: { lockBefore: lockBefore120, lockAfter: lockAfter120, tried: tried120 },
        row114: { door: hit114?.door, keyId: hit114?.keyId, keyBefore, keyAfter, lockBefore: lockBefore114, lockAfter: lockAfter114, doorAfter: doorAfter114, zone: zone114, reActions: reActions114, doorRe: doorRe114, tried: tried114 },
        row121: { picked: picked121, tried: tried121 },
        shots: shots.map((s) => ({ name: s.name, size: s.size })),
      }, null, 2),
      contentType: "application/json",
    });
    saveResult(testInfo);

    expect(picked121.scanBar, `ROW-121 应出现搜索读条（ui=${JSON.stringify(picked121.ui)}）`).toBe(true); // A24
    expect(picked121.intermediates, `ROW-121 应逐件揭示（maxPending=${picked121.maxPending}）`).toBeGreaterThan(0); // A25
    expect(picked121.finalVisible, `ROW-121 揭示条目应等于容器实际数量（initialTotal=${picked121.initialTotal}）`).toBe(picked121.initialTotal); // A26
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
