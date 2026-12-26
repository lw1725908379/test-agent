/**
 * ROW-122-134 容器搜刮与背包链（GM 组：130→129 → GM 清包校验 → 真实组：123→126→127→133→131→134→128→125→122→124→132）
 * 一句话目的：先做 GM 校验与满包/差 1 格构造并确保 GM 物品全部 clear（回读收敛），再以空包基线用真实容器做搜刮探索，串行校验 13 个搜刮/背包校验点，全程守恒、状态持久可复现。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 两段式顺序：GM 段在前（构造 → 断言 → 清理 → 回读校验），真实搜刮段在后（干净空包基线 + 只消耗真实容器数据）；
 *   - 保证数据一致性与持久性的三条硬约束：
 *       ① GM 物品必须全部清掉并回读确认（g.p.inv 槽位全空 + bag.cash===0 + filler 逐 id 计数无残留 + 轮询服务端副本收敛）；
 *          未收敛不得进入真实搜刮段（行级 failed + 失败卡，末尾硬断言判失败）；
 *       ② 真实搜刮段以「空包」为基线，只用真实容器数据、只走产品命令（player.transfer / player.takeAll），
 *          每次取用/全部拿走都做守恒 conserved（背包 + 容器 + 现金，按 id 计数）；
 *       ③ 容器揭示/取走是持久数据（g.s.sys.city.reveals / contents）：每用一柜 markConsumed 登记跨轮预算，
 *          残余柜件数记 summary；链尾把本轮真实拿到的战利品用产品丢弃（隔离点）清回空包，使下一轮基线一致；
 *          原基线背包在 GM clearAll 时被清（不可逆）→ 先快照 baselineBefore 写 summary 供追溯。
 *   - 单 test / 一次执行：容器揭示是一次性持久资源，拆 13 个脚本会重复开柜/TP；
 *   - 每行仍有独立前置判定与独立断言块：某行前置不满足记 failed 行与原因，不中断后续行；末尾 expect(skipped).toEqual([]) 硬断言判失败，零 skip 落地；
 *   - 全部等待由产品状态驱动（mirrorBox.pending/visible、背包件数、守恒、freeMainCells），禁止固定 sleep 当就绪判据；
 *   - 硬断言只读产品权威状态（g.mirrorBox / g.p.inv / g.p.cash / 面板 data-*）；文案/提示/读条只 info；
 *   - 每行取用前 resetBagEmpty：上一行真实战利品到隔离点按产品路径丢弃（item: player.dropItem / cash: player.dropCash），
 *     残留 GM clearAll 兜底 → 保证每行「空包/容量」独立（避免多格大件占满背包导致取用被拒）；开柜随机捡到的 LOOSE_CASH 同理归零；
 *   - 取件/按钮全部拿走/长按 E 均有产品状态驱动的重试（避免重渲染/忙碌导致的偶发空点）；
 *   - 长链关闭 Playwright trace（test.use trace:"off"，避免失败时数 GB trace.zip 卡住 worker），证据走自采截图与 result.json；
 *   - 每个动作前后截图 + result.json 增量落盘，最后统一断言；
 *   - 改逻辑先改注释，注释与代码/assert.json 同步。
 *
 * 业务流（单 test，一次前置）：
 *
 * S0 前置（一次）
 *   S0.1 initTestEnv(roam, force, ensureOnFoot) → 必须 loc=roam；失败 → 前置失败抛错（整链 failed，不 skip）
 *   S0.2 身份：ensureCriminal（real-T 按 T 戴面具）；记录 identityBefore；finally restoreIdentity
 *   S0.3 installLootObserver（hook g.mirrorBox setter 采 {key,pending,visible} 样本 + scanBar 出现）；GM 段若有页面重载需重装
 *   S0.4 记录原背包/现金快照 baselineBefore（写 summary，供追溯；GM clearAll 后不可恢复）
 *   S0.5 枚举容器候选池：listContainerCandidates({kind:"city_container"}) → 过滤 enabled、非 dumpster/hide；
 *        按产品状态判活（建筑 180s 整栋重置会清空该楼所有容器 reveals/contents/cooldowns 并复位，source: buildingReset.ts resetPoint）：
 *        读客户端同步的 city.cooldowns 键集合 → 含该柜键（target ?? id）= 仍在揭示/冷却，跳过；不在表中 = 未开或已刷新，可复用；
 *        registry（resource-consumed.json）仅作台账与排序：已成功开过的柜（有 boxKey/units）排最前，其次未用过的新柜，失败探针最后；
 *        可站位（resolveStand + readInReach 必须 valid/inReach）；联机 viewer 不下发 contents/reveals，件数开柜后从 mirrorBox 读
 *        → 探测分桶 B1(N=1)/B2(N≥2)/B3(N≥3)/Bmax(件数最多)；优先挑 cash===0 的柜（避免拿现金影响尾清理）；
 *        每用一柜：markConsumed(registryKey(page,"container",id)) + markConsumed("container", boxKey)
 *   S0.6 GM 能力自检：window.__game.backend.gm.removeItem / giveItem 存在；记录 capabilities
 *   S0.7 环境稳定（GM setup）：读 p.godMode，未开启则 gmToggleGod 开无敌锁血（长链在城内多次开柜会触发店警/警察攻击，
 *        被打倒/死亡会被送回州地图）；不参与任何断言；Z1 收尾关闭还原并写 state-normalize annotation
 *
 * ══ G 组：GM 校验 + 满包/差 1 格构造（先做；GM 物品最终全部 clear）══════════════════════════════
 * G1 GM 校验（清包 / 发物 / 签收 / 回读）：
 *   - 步骤 A：gm.removeItem({clearAll:true}) → 回执 ok + 记录 removed；轮询 g.p.inv.slots 全空 && bag.cash===0（8s 超时）
 *   - 步骤 B：gm.giveItem(互异 1×1 不堆叠物品 ×(主包格数-1)；清单写 summary) → 若 readInvCounts 即时落袋 → phase=direct；
 *            否则 phase=pending_inbox → leaveToMainMenu → 回州地图 → travel.go 回 roam → 轮询全部落袋（100s）→ 重装 observer、恢复 criminal
 *   - 步骤 C：校验 (主包格数-1) 格占用、freeMainCells===1；记录 filler 清单 {id,count} 与占用槽位
 *   断言：① removeItem 回执 ok 且清空后读回为空包（emptyBag）
 *        ② 发放回执 ok 且 filler 全部落袋（按 id 计数===发放数）
 *        ③ freeMainCells===1
 *   硬失败：任一步未收敛 → 行级 failed（inventory）阻断 G2/G3，但必须执行 G4 清理与回读后再判是否进入真实段
 *   证据：gm-give-claimed.png
 *
 * G2 ROW-130 背包剩 1 格拿 2 件
 *   前置：freeMainCells===1；fresh 柜 K（units>=2 且含 1×1 格、取走后仍剩≥1 件）
 *   动作：站位 K → 按 E 开柜等揭示完成（pending===0）→ 双击 1×1 格取 1 件（成功，包满）→ 双击第 2 格再取（被拒：包满）
 *   断言：① 揭示完成（pending===0，件数>=2）
 *        ② 第 1 件进包（背包增加≥1，空位 0）
 *        ③ 第 2 件被拒：背包件数不变、容器仍剩≥1 件（「背包已满/背包放不下了」文案只 info）
 *        ④ 守恒
 *   证据：130-take1.png、130-take2-full.png
 *
 * G3 释放 1 格 + ROW-129 满包时剩余物品留在容器
 *   释放：gm.removeItem({itemId: 任一 filler, count:1}) → 轮询 freeMainCells===1（回读确认该 filler 计数 -1）
 *   前置：freeMainCells===1；fresh 柜 L（units>=3 且含 1×1 格、取走后仍剩≥2 件，且取走后仍有一个 1×1 剩余格）
 *   动作：站位 L → 按 E 开柜等揭示完成 → 双击 1×1 格拿 1 件（成功，包满）→ 尝试拿剩余（点 disabled 的「快速拿取」+ 双击剩余 1×1 格，被拒）
 *   注：产品满包从容器拿武器会「自动装备」到空武器槽（boxCommands.ts，武器占格均 ≥2 格），故满包被拒只点 1×1 剩余格，避免触发自动装备改变容器件数
 *   断言：① 揭示完成（pending===0，件数>=3）
 *        ② 背包已满（freeMainCells===0）
 *        ③ 无法继续（容器剩余件不变；提示文案 info）
 *        ④ 容器仍剩≥2 件；守恒
 *   证据：129-take1-full.png、129-remaining.png
 *
 * G4 GM 清理 + 回读校验（进入真实搜刮段前必须通过；finally 兜底再跑一次）
 *   动作：gm.removeItem({clearAll:true}) → 轮询 g.p.inv.slots 全空 && bag.cash===0（8s 超时）；核对全部 filler 无残留
 *   断言：① 回执 ok ② 读回空包（emptyBag） ③ 无任何 GM filler 残留（counts 为空）
 *        ④ 未收敛 → 阻断真实组（行级 failed + 失败卡），不得带残留进入真实段
 *   证据：gm-clear-before.png、gm-clear-after.png；summary 记 {baselineBefore, filler 清单, 回执, 回读结果, phase}
 *   结果：背包为空包 = 真实搜刮段的干净基线
 *
 * ══ A 组：搜索揭示与打断（空包基线；不取物；只消耗揭示进度）════════════════════════════════════
 * A1 ROW-123 搜索读条可见并按时完成
 *   前置：fresh 柜 A（槽数>=2，初始 pending>=2），未揭示
 *   动作：站位 A（resolveStand 1.2~1.5m 外 → readInReach.valid/inReach 必须 true → faceTarget）
 *        → act(page.keyboard.press("e"), allowPromptMenu:true, aliveProbe:false) 触发世界搜索(1.5s)
 *        → 轮询 readLootState：等 mirrorBox.key==="city:A" 且 pending>0 → 截 123-scan-bar → 轮询到 pending===0（15s）
 *   断言：① 读条/扫描出现（mirrorBox.scan 采样非空 或 ui.scanBar） ② 揭示完成（pending===0 且面板仍开）
 *        ③ 逐件揭示（visible 递增、中间态>=1、最终 visibleCount===初始槽数）
 *   证据：123-scan-bar.png、123-reveal-done.png、采样写 summary
 *   结果：A 已揭示完（保留供 B/D 组复用）
 *
 * A2 ROW-126 搜索读条中离开再回来
 *   前置：fresh 柜 B（槽数>=2，初始 pending>=2）
 *   动作：站位 B → 按 E 开柜 → 轮询 pending>0（读条中）→ 离开交互距离（GM TP 到 loc.def.spawns 里离容器 >7.5m 的出生/出入口点，
 *         setup 标注；移动段由 ROW-041-046 覆盖）→ 等面板自动关 → 返回 B 站位 → 按 E 重开 → 轮询 mirrorBox.key==="city:B"
 *   断言：① 离开前 pending>0 ② 离开后 lootOpen=false；离开期间背包/现金不变 ③ 重开同 key；items 与初始一致
 *        （无重复/无丢失）；揭示进度按产品持久化继续（不断言“重新开始”） ④ 继续揭示到 pending===0，visible===初始总槽数（初始已揭示槽+hidden/pending，boxes.ts:151-161、lootSession.ts:303-308,364-390 重开不重扫），守恒
 *   证据：126-reading.png、126-left.png、126-reopen.png
 *
 * A3 ROW-127 搜索读条中按 Esc 取消
 *   前置：fresh 柜 C（槽数>=2，初始 pending>=2）
 *   动作：站位 C → 按 E 开柜 → 轮询 pending>0 → 按 Esc → 等 lootOpen=false → 读 items/背包/现金（应未变）
 *        → 再按 E 重开 → 等 key 相同 → 揭示到 pending===0
 *   断言：① Esc 后 lootOpen=false ② 未提前发放：背包/现金不变；items 与初始一致、无重复
 *        ③ 重开同 key；无重复物品；继续揭示完成 visible===初始总槽数（初始已揭示槽+hidden/pending，同 A2 源码）；守恒
 *   证据：127-reading.png、127-esc.png、127-reopen.png；结果：C 揭示完 → 留给 B 组 133 复用
 *
 * ══ B 组：空包全拿（133）════════════════════════════════════════════════════════════════════
 * B1 ROW-133 背包为空时拿容器全部物品
 *   前置：先断言空包（G4 后未取过任何物品；emptyBag）；开柜会自动捡到 LOOSE_CASH（openLoot takeCash）或残留件 →
 *        先到隔离点按产品路径清掉（现金 player.dropCash / 物品 player.dropItem）再校验 emptyBag；仍不满足则记行级 failed（inventory）
 *   柜：复用已揭示柜 C（或 A）；记 before：N=visibleCount、items、cash、bag
 *   动作：站位 → 读 lootState → 点面板底栏「快速拿取/全部拿走」按钮 → 轮询守恒（box 0 件 0 现金 && bag +N）
 *   断言：① 揭示完整（pending===0，N≥1） ② 容器清空或面板关 ③ 背包增加===N ④ conserved ⑤ before 空包 且 after 非空
 *   证据：133-before.png、133-after.png；结果：C consumed；背包有 N 件真实战利品
 *
 * ══ C 组：单件 / 取消重开 / 已拿不再现 ══════════════════════════════════════════════════════
 * C1 ROW-131 容器仅有 1 件物品
 *   前置：fresh 柜 D（件数恰好 1）
 *   动作：站位 D → 按 E 开柜 → 等揭示完成 → 面板双击格子取 1 件（[data-rn-component="container-window-view"] .rn-pc-cw-cell[data-slot]；回传 via）
 *   断言：① 揭示≥1（visible===1） ② 背包 +1；容器 -1（空） ③ 守恒；容器空/面板关
 *   证据：131-before.png、131-after.png
 *
 * C2 ROW-134 拿取中按 Esc 取消不重复给货
 *   前置：fresh 柜 E（件数>=3）
 *   动作：站位 E → 开柜等揭示完成 → 点第 1 格取 1 件（等被服务端确认）→ 立即按 Esc → 等 lootOpen=false
 *        → 重开同柜 E → 读 box/bag
 *   断言：① Esc 后关面板 ② 重开同 key ③ 已拿 1 件不再出现（容器件数===N-取走数） ④ 无重复给货（背包总件数===before+取走数；守恒）
 *   证据：134-take1.png、134-esc.png、134-reopen.png
 *
 * C3 ROW-128 关闭重开容器已拿物不再出现
 *   前置：fresh 柜 F（槽数>=2，件数>=3）
 *   动作：站位 F → 开柜等揭示完成 → 连续取 2 件（等背包 +2 确认）→ 关闭面板 → 等 lootOpen=false → 按 E 重开同柜
 *   断言：① 关闭后 lootOpen=false ② 重开同 key ③ 容器仅剩 N-取走数件、已拿 2 件条目不再出现；无重复
 *        ④ 背包按取走数增加；守恒
 *   证据：128-take2.png、128-close.png、128-reopen.png
 *
 * ══ D 组：按键全部拿走 / 先 1 后全（以最新产品逻辑为准）══════════════════════════════════════
 * D0 口径（最新源码 a4772364d7）：面板 E 键 takeAllKeys：keydown 且 !e.repeat 且 takeAllState.enabled → 立即
 *    player.takeAll（无 0.6s 长按阈值）；holdLoot.ts 的「长按续接」只用于 yieldMode=multi_step_direct 世界点位，
 *    不作用于容器面板 → 124/125 按最新产品逻辑重写口径（旧「0.6s 阈值 / 0.5s 不触发」作废，实际文案记 info）。
 *
 * D1 ROW-125 按住 E 500ms：一次性全部拿走、长按不重复触发
 *   前置：fresh 柜 G（件数>=3）
 *   动作：站位 G → 开柜等揭示完成 → 按住 E 500ms 后松开 → 等 1s 读状态
 *   断言（新口径）：① 全部拿走进包（背包 +N、容器空/面板关、conserved） ② 长按期间重复键未二次触发（背包净增恰好 N）
 *   证据：125-hold500.png
 *
 * D2 ROW-122 先拿一件再全部拿走
 *   前置：fresh 柜 H（件数>=2）
 *   动作：站位 H → 开柜等揭示完成 → 先点 1 格取 1 件（等被确认：背包 +1、容器 -1、面板仍开）→ 触发全部拿走 → 轮询
 *   断言：① 取 1 后 lootOpen===true，背包件数或现金增加≥1 ② 全部拿走后容器空或面板关 ③ 守恒
 *   证据：122-take-one.png、122-after-all.png
 *
 * D3 ROW-124 按住 E 600ms 触发全部拿走
 *   前置：fresh 柜 I（件数>=3）
 *   动作：站位 I → 开柜等揭示完成 → 按住 E 600ms 后松开 → 等 1s 读状态
 *   断言：① 触发全部拿走（不断言“松开时才触发”） ② N 件进包、容器空、守恒 ③ 长按进度反馈只记 info
 *   证据：124-hold600.png
 *
 * ══ E 组：整柜全部物品全部拿走（ROW-132，按实际件数灵活变通）════════════════════════════════
 * E1 ROW-132 容器全部物品全部拿走（不限定 10 件，按运行时实际件数 N）
 *   前置：候选池选件数最多的 fresh 柜 J（Bmax；N≥2 即可；若有更大 N 优先，如实记录 N）
 *   动作：站位 J → 开柜等揭示完成 → 触发全部拿走 → 轮询
 *   断言：① 全部揭示（pending===0，visible===N） ② 容器空或面板关 ③ 背包按实际件数增加 N；守恒
 *   证据：132-before.png、132-after.png；summary 记 N 与候选分布（不因 N≠10 判失败）
 *
 * ══ Z 收尾：真实战利品清理 + 证据 + 断言 ══════════════════════════════════════════════════════
 * Z1 真实战利品清理（finally 必跑，失败/跳过也要跑）：
 *    - 读当前背包（应为本轮真实拿到的战利品）；moveToIsolatedSpot → discardItemByCommand 按 itemId 计数丢弃（产品丢弃，
 *      落点隔离不污染锚点）→ 轮询背包清空（emptyBag）
 *    - 若产品丢弃受限/失败：记录原因，再用 gm.removeItem({clearAll:true}) 兜底并回读（step 标 gm-fallback）
 *    - 若 S0 开了 GM 无敌锁血：gmToggleGod 关闭还原并写 state-normalize annotation
 *    - 断言最终 emptyBag；restoreIdentity(identityBefore)；关闭面板；写 state-normalize annotation
 *   证据：z-cleanup-after.png
 * Z2 截图完整性：所有 screenshots 存在且 >1KB（shot 失败即 fail）
 * Z3 result.json（中文 steps/shots 带单位）+ summary attach（逐行 {row,status,reason,container,items,counts} + 残余柜清单 + GM 清理记录）
 * Z4 硬断言：先判 expect(skipped).toEqual([])（十三行均 executed）；再对已执行行按断言清单断言；未执行行已记 failed，不允许 skip 落地
 *
 * 前置 / 硬失败条件（零 skip；GM 物品/travel.go/运行时 TP 构造优先；按 kind 分组；行级不中断链；整链前置失败直接抛错）：
 *   - scene：initTestEnv 失败 / 不在 roam
 *   - state：身份无法建立 criminal；候选池无满足件数分桶的 fresh 柜；行前置件数/揭示不满足
 *   - inventory：GM 清包/发物/签收未收敛（freeMainCells 校验失败、G4 回读不空）；空包校验失败
 *   - input：站位 resolveStand/readInReach 失败；按 E 未开柜（overlay/输入门禁）；面板未开/格点击未命中
 *
 * 资源预算：容器按「冷却表判活 + 楼栋 180s 重置刷新」循环复用（同楼 180s 内冷却中的柜跳过；已刷新柜可再次使用）；
 *          每用一柜 markConsumed(registryKey(page,"container",id)) 记台账；全部在冷却中 → 对应行 skip；
 *          summary 记录 tried（各柜 id/件数/原因）与残余柜（K/L/E/F 等剩余件数为正常持久状态）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env.png、gm-give-claimed.png、gm-clear-before.png、gm-clear-after.png、
 *   130-before.png、130-take1.png、130-take2-full.png、129-before.png、129-take1-full.png、129-remaining.png、
 *   123-scan-bar.png、123-reveal-done.png、126-reading.png、126-left.png、126-reopen.png、
 *   127-reading.png、127-esc.png、127-reopen.png、133-before.png、133-after.png、
 *   131-before.png、131-after.png、134-take1.png、134-esc.png、134-reopen.png、
 *   128-take2.png、128-close.png、128-reopen.png、125-hold500.png、122-take-one.png、122-after-all.png、
 *   124-hold600.png、132-before.png、132-after.png、z-cleanup-after.png
 *
 * 断言顺序：每步动作前后先截图/落盘，最后统一断言（硬断言只读产品状态；文案只 info）。
 * 预期耗时：7–10 分钟（GM 组含一次 pending_inbox 签收往返 80–120s；真实段约 11 柜 ×25–35s；尾清理丢弃 ~10s）。
 */
import { test, expect } from "../fixtures.mjs";
import fs from "node:fs";
import { act } from "../flows/guard.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { readInteractable, resolveStand, readInReach } from "../flows/stand.mjs"; // [零 skip] 移除 ensureScene（共享 flow 内部仍有 test.skip 落地）
import { closeLootIfOpen } from "../flows/multi-option.mjs";
import { ensureCriminal, readMaskState, restoreIdentity } from "../flows/mask.mjs";
import { gmAvailable, gmRemoveItem, gmGiveItemsWithClaim } from "../flows/gm.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import {
  readLootState, installLootObserver, readLootSamples, visibleCount, counts, countItems, emptyBag,
} from "../flows/loot-state.mjs";
import {
  listContainerCandidates, pressE, holdE, pressEsc, dblClickCell, clickTakeBtn, readTakeBtn,
  waitBoxKey, waitPendingZero, waitBoxEmptied, boxUnits, boxSlotsFilled, freeCellsOf, conserve,
  teleportAwayFrom, panelOpen, waitFor, waitLiveInter, dropCashViaProduct, readCityCooldownState, SEL,
} from "../flows/container.mjs";
import { moveToIsolatedSpot, discardItemByCommand, readInvCounts } from "../flows/temp-items.mjs";
import { listConsumed, markConsumed, registryKey } from "../flows/resource-budget.mjs";

const SCENE_ID = "roam";
const SCENE_NAME = "迈阿密";
/** GM 背包构造填充物：1×1 且 stack=1 的贵重品/材料（互异 → 每件占 1 格）；清单写 summary。 */
const FILLER_POOL = [
  "medkit", "necklace", "watch", "ring", "ruby", "perfume", "sports_card", "phone",
  "medicine", "car_parts", "bracelet", "camera", "wallet_1", "earrings_2", "lottery_ticket_1",
];
const ROW_IDS = ["130", "129", "123", "126", "127", "133", "131", "134", "128", "125", "122", "124", "132"];
const MAX_PROBES_PER_ROW = 12;

const steps = [];
const shots = [];

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: "ROW-122-134",
      name: "容器搜刮与背包链（122→…→134）",
      module: "搜刮与收益",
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

test.describe.configure({ retries: 0 });
// 长链（17+ 分钟）关闭 retain-on-failure trace：失败时 trace.zip 可达数 GB，会把 worker 卡在打包；
// 证据由 spec 自采截图（shot()）与 result.json 承担。
test.use({ scene: false, trace: "off" });

let identityBefore = null;
let godGuard = null;

test.describe("ROW-122-134 容器搜刮与背包链", () => {
  test.afterEach(async ({ game }, testInfo) => {
    await closeLootIfOpen(game.page).catch(() => undefined);
    if (godGuard) {
      const fallbackRestore = await restoreGodGuard(game.page, godGuard).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      godGuard = null;
      testInfo.annotations.push({ type: "text-check", description: `god-guard-restore(afterEach): before=${fallbackRestore.before} after=${fallbackRestore.after} ok=${fallbackRestore.ok} method=${fallbackRestore.action}` });
    }
    if (!identityBefore) return;
    const restore = await restoreIdentity(game.page, identityBefore).catch((err) => ({ ok: false, error: String(err?.message ?? err) }));
    const after = await readMaskState(game.page).catch(() => null);
    console.log(new Date().toISOString(), "[chain]", "identity-restore", JSON.stringify({ to: identityBefore, ok: restore?.ok !== false, after: after?.identity ?? null }));
    testInfo.annotations.push({ type: "text-check", description: `state-normalize: 恢复身份 ${identityBefore}（${after?.identity === identityBefore ? "ok" : "失败"}，after=${after?.identity ?? "unknown"}）` });
  });

  test("ROW-122-134 容器搜刮与背包链（GM 校验与满包构造 → 空包真实搜刮）", async ({ game }, testInfo) => {
    test.setTimeout(900_000);
    const { page } = game;
    saveResult(testInfo);
    godGuard = null;

    const rows = {};
    const execRow = (id, title, ok, data, message) => {
      rows[id] = { executed: true, status: "executed", ok: Boolean(ok), ...data };
      addStep(testInfo, `ROW-${id} ${title}`, ok ? "passed" : "failed", message);
    };
    const failRow = (id, title, message) => {
      rows[id] = { executed: false, status: "failed", reason: message };
      addStep(testInfo, `ROW-${id} ${title}`, "failed", message);
    };

    let obs = null;
    const installObs = async (tag) => {
      obs = await installLootObserver(page);
      testInfo.annotations.push({ type: "text-check", description: `loot-observer(${tag}): ${obs.installed ? "ok" : "miss"} hooked=${obs.hooked} | ${obs.reason ?? ""}` });
      return obs;
    };

    const readState = async () => readLootState(page);
    const bagUnitsOf = (s) => countItems(s?.bag?.slots ?? []);

    // ---------- 候选池 + 预算 ----------
    let baselineBefore = null;
    const freshCandidates = [];
    const consumedSkipped = [];
    let regPrefix = null;

    // ---------- 容器工具 ----------
    const standAndOpen = async (cand) => {
      const stand = await resolveStand(page, cand);
      if (!stand.ok) return { ok: false, reason: `stand:${stand.reason}` };
      const liveOk = await waitLiveInter(page, cand.id, { timeoutMs: 3_000 });
      if (!liveOk) return { ok: false, reason: "no-live-inter" };
      const live = await readInteractable(page, cand.id);
      const reach = await readInReach(page, cand.id);
      if (!reach.valid) throw new Error(`oracle-invalid: readInReach 判据失效（${reach.reason}，targetId=${cand.id}）`);
      await act(page, async () => { await pressE(page); }, { allowPromptMenu: true, aliveProbe: false, reason: `122-134-open-${cand.id}`, testInfo });
      return { ok: true, stand, reach, live };
    };
    const reopenContainer = async (cand, boxKey, { timeoutMs = 10_000 } = {}) => {
      const cur = await readState();
      if (cur?.box && cur.box.key === boxKey && cur.ui?.lootOpen) return { ok: true, state: cur, how: "already" };
      const distNow = await page.evaluate((t) => {
        const p = window.__game?.loc?.player;
        return p ? Math.hypot(p.x - t.x, p.z - t.z) : 999;
      }, { x: cand.x, z: cand.z }).catch(() => 999);
      const pressOnce = async (tag) => {
        await act(page, async () => { await pressE(page); }, { allowPromptMenu: true, aliveProbe: false, reason: `122-134-reopen${tag}-${cand.id}`, testInfo });
        return waitBoxKey(page, boxKey, { timeoutMs: 4_000, pollMs: 120 });
      };
      if (distNow <= 4.2) {
        const wk = await pressOnce("");
        if (wk.ok) return { ok: true, state: wk.state, how: "press-e" };
      }
      const stand = await resolveStand(page, cand);
      if (!stand.ok) return { ok: false, reason: `stand:${stand.reason}` };
      await waitLiveInter(page, cand.id, { timeoutMs: 3_000 });
      const wk2 = await pressOnce("2");
      if (wk2.ok) return { ok: true, state: wk2.state, how: "stand+press-e" };
      await page.waitForTimeout(400);
      const wk3 = await waitBoxKey(page, boxKey, { timeoutMs: 6_000, pollMs: 150 });
      return wk3.ok ? { ok: true, state: wk3.state, how: "stand+press-e-retry" } : { ok: false, reason: "no-box" };
    };
    const waitPanelClosed = async ({ timeoutMs = 4_000 } = {}) => {
      const t0 = Date.now();
      let st = null;
      while (Date.now() - t0 < timeoutMs) {
        st = await readState();
        const openDom = await panelOpen(page);
        if (st && !st.ui?.lootOpen && !openDom) return { ok: true, state: st, ms: Date.now() - t0 };
        await page.waitForTimeout(120);
      }
      return { ok: false, state: st, ms: Date.now() - t0 };
    };
    const cellOf = (info, slot) => (info?.cells ?? []).find((c) => c.slot === slot) ?? null;
    const is1x1 = (info, slot) => {
      const c = cellOf(info, slot);
      return Boolean(c && c.spanW === 1 && c.spanH === 1);
    };
    const pickSlot = (state, { need1x1: one = false, info = null, leaveAtLeast = 0 } = {}) => {
      const slots = state?.box?.slots ?? [];
      const total = countItems(slots);
      for (let i = 0; i < slots.length; i += 1) {
        const s = slots[i];
        if (!s) continue;
        const n = Number(s.n) || 0;
        if (total - n < leaveAtLeast) continue;
        if (one && info && !is1x1(info, i)) continue;
        return { slot: i, stack: { id: s.id, n } };
      }
      return null;
    };
    // ROW-129 容器筛选：>=3 件；取 1 个 1×1 后仍剩≥2 件且仍有一个 1×1 剩余格
    // （满包双击被拒只点 1×1 格：产品武器占格均 ≥2 格，规避「满包拿武器自动装备」改变容器件数）
    const ok129Cand = (info) => {
      if (info.units < 3) return false;
      const p = pickSlot(info.state, { need1x1: true, info, leaveAtLeast: 2 });
      if (!p) return false;
      return (info.state?.box?.slots ?? []).some((s, i) => s && i !== p.slot && is1x1(info, i));
    };

    // 单价取用重试：双击格子（产品 UI）；若一次双击未生效（重渲染/遮挡/忙碌）按产品状态重试，最多 3 次
    const takeOneSlot = async (slot, { key, tries = 3 } = {}) => {
      let lastErr = null;
      for (let i = 0; i < tries; i += 1) {
        const cur0 = await readState();
        const b0 = bagUnitsOf(cur0);
        const x0 = cur0?.box && cur0.box.key === key ? boxUnits(cur0.box) : 0;
        const click = await dblClickCell(page, slot);
        lastErr = click.ok ? null : click.error ?? "click-failed";
        await page.waitForTimeout(150);
        const w = await waitFor(page, (s) => bagUnitsOf(s) > b0 || (s?.box && s.box.key === key && boxUnits(s.box) < x0), { timeoutMs: 2_500, pollMs: 120 });
        if (w.ok) return { ok: true, state: w.state, via: "ui:dblclick", tries: i + 1 };
        await page.waitForTimeout(250);
      }
      return { ok: false, state: await readState(), via: "ui:dblclick", tries, error: lastErr ?? "no-effect" };
    };
    // 按钮「快速拿取/全部拿走」：点击后按产品状态（容器空/面板关）判定；未生效重试，最多 3 次
    const takeAllByButton = async (key, { tries = 3 } = {}) => {
      let click = { ok: false, error: "not-clicked" };
      for (let i = 0; i < tries; i += 1) {
        click = await clickTakeBtn(page);
        if (!click.ok) break;
        const em = await waitBoxEmptied(page, key, { timeoutMs: 4_000, pollMs: 120 });
        if (em.ok) return { ok: true, click, emptied: em, tries: i + 1 };
      }
      const em = await waitBoxEmptied(page, key, { timeoutMs: 4_000, pollMs: 120 });
      return { ok: em.ok, click, emptied: em, tries };
    };
    // 每行取用前背包归零：真实战利品到隔离点按产品路径丢弃（item: player.dropItem / cash: player.dropCash），残留 GM clearAll 兜底
    const resetBagEmpty = async () => {
      await closeLootIfOpen(page).catch(() => undefined);
      let st = await readState();
      if (st && emptyBag(st)) return { ok: true, already: true, dropped: 0, cashDrop: null };
      const inv = await readInvCounts(page).catch(() => ({}));
      const ids = Object.keys(inv).filter((id) => (inv[id] ?? 0) > 0);
      const cash = Number(st?.bag?.cash ?? 0);
      await moveToIsolatedSpot(page).catch(() => undefined);
      let cashDrop = null;
      if (cash > 0) cashDrop = await dropCashViaProduct(page);
      let dropped = 0;
      for (const id of ids) {
        const r = await discardItemByCommand(page, id, { count: inv[id] }).catch(() => ({ ok: false }));
        if (r?.ok !== false) dropped += 1;
      }
      st = await readState();
      let fallback = null;
      if (st && !emptyBag(st)) {
        const clr = await gmRemoveItem(page, { clearAll: true });
        await waitFor(page, (s) => emptyBag(s), { timeoutMs: 6_000, pollMs: 150 });
        st = await readState();
        if (st && !emptyBag(st) && Number(st?.bag?.cash ?? 0) > 0) cashDrop = await dropCashViaProduct(page);
        st = await readState();
        fallback = { ok: Boolean(clr?.ok), error: clr?.error ?? null };
      }
      return { ok: Boolean(emptyBag(st)), already: false, dropped, cashDrop, fallback, cashBefore: cash, ids: ids.length };
    };

    const revealedPool = [];
    const pushPool = (info) => {
      if (info && info.units >= 1 && info.state?.box) {
        revealedPool.push({
          id: info.id, key: info.key, cand: info.cand, units: info.units, slotsFilled: info.slotsFilled,
          cash: info.cash, cells: info.cells, state: info.state,
        });
      }
    };
    const acquire = async (want, { label = "", maxProbes = MAX_PROBES_PER_ROW } = {}) => {
      const tried = [];
      const pi = revealedPool.findIndex((p) => want(p));
      if (pi >= 0) {
        const [picked] = revealedPool.splice(pi, 1);
        const re = await reopenContainer(picked.cand, picked.key);
        if (re.ok) {
          const st = re.state;
          const info = {
            ok: true, id: picked.id, key: picked.key, cand: picked.cand, units: boxUnits(st.box), slotsFilled: boxSlotsFilled(st.box),
            cash: Number(st.box?.cash ?? 0), cells: st.ui?.boxCells ?? picked.cells ?? null, state: st, reused: true, tried,
          };
          if (want(info)) return info;
          tried.push({ id: picked.id, reason: "pool-not-suitable" });
        } else {
          tried.push({ id: picked.id, reason: `pool-reopen:${re.reason ?? "fail"}` });
        }
      }
      let probes = 0;
      while (probes < maxProbes && freshCandidates.length) {
        const cand = freshCandidates.shift();
        probes += 1;
        const so = await standAndOpen(cand);
        if (!so.ok) { tried.push({ id: cand.id, reason: so.reason }); continue; }
        const boxKey = `city:${cand.id}`;
        const wk = await waitBoxKey(page, boxKey, { timeoutMs: 8_000, pollMs: 100 });
        if (!wk.ok) {
          markConsumed(cand.regKey, { id: cand.id, reason: "open-failed", label, run: process.env.RN_RUN_ID ?? null });
          tried.push({ id: cand.id, reason: "no-box" });
          await closeLootIfOpen(page).catch(() => undefined);
          continue;
        }
        const wz = await waitPendingZero(page, boxKey, { timeoutMs: 15_000, pollMs: 120 });
        const st = wz.state;
        if (!wz.ok || !st?.box) {
          markConsumed(cand.regKey, { id: cand.id, reason: "reveal-timeout", label, run: process.env.RN_RUN_ID ?? null });
          tried.push({ id: cand.id, reason: "reveal-timeout" });
          await closeLootIfOpen(page).catch(() => undefined);
          continue;
        }
        const info = {
          ok: true, id: cand.id, key: boxKey, cand, units: boxUnits(st.box), slotsFilled: boxSlotsFilled(st.box),
          cash: Number(st.box?.cash ?? 0), cells: st.ui?.boxCells ?? null, state: st, reused: false,
        };
        const meta = { id: cand.id, boxKey, units: info.units, slotsFilled: info.slotsFilled, label, run: process.env.RN_RUN_ID ?? null };
        markConsumed(cand.regKey, meta);
        markConsumed(await registryKey(page, "container", boxKey), meta);
        if (want(info)) return { ...info, tried };
        tried.push({ id: cand.id, reason: `not-suitable(units=${info.units},slots=${info.slotsFilled})` });
        pushPool(info);
        await closeLootIfOpen(page).catch(() => undefined);
      }
      return { ok: false, tried, reason: "no-suitable-container" };
    };

    // ====================================================================
    // S0 前置（一次）
    // ====================================================================
    await test.step("S0 前置：场景 + 身份 + observer + 快照 + 候选池", async () => {
      const init = await initTestEnv(page, SCENE_ID, { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: "ROW-122-134" });
      if (!init.ok) {
        addStep(testInfo, "S0 前置：场景 + 身份 + observer + 快照 + 候选池", "failed", `initTestEnv(${SCENE_ID}) 失败：${init.reason}`);
        throw new Error( `前置未满足: 环境初始化失败（${init.reason}）`);
      }
      if (!(await page.evaluate((want) => { const d = window.__game?.loc?.def; return Boolean(d && (!want.id || d.id === want.id) && (!want.name || String(d.name ?? "").includes(want.name))); }, { id: SCENE_ID, name: SCENE_NAME }).catch(() => false))) throw new Error(`前置未满足: 当前不在目标场景（${SCENE_ID}/${SCENE_NAME}）；场景门禁由产品状态回读硬判，零 skip`);
      // 环境稳定（GM setup）：长链在城内多次开柜会触发店警/警察攻击，被打倒/死亡会被送回州地图。
      // 统一锁血守卫先于建红名开启，末尾/afterEach 按基线恢复（不参与任何断言）。
      godGuard = await beginGodGuard(page, { why: "ROW-122-134" });
      testInfo.annotations.push({ type: "text-check", description: `gm-setup: 锁血守卫 ${godGuard.ok ? "已开启" : `开启失败(${godGuard.reason ?? "unknown"})`} before=${godGuard.before} after=${godGuard.after} method=${godGuard.action}（仅防长链被击倒，不参与断言）` });
      identityBefore = (await readMaskState(page))?.identity ?? "civilian";
      const crim = await ensureCriminal(page);
      if (!crim.ok) {
        addStep(testInfo, "S0 前置：场景 + 身份 + observer + 快照 + 候选池", "failed", `identity 无法建立红名（${crim.reason ?? crim.method}）`);
        throw new Error( `前置未满足: identity 无法建立红名（${crim.reason ?? crim.method}）`);
      }
      const probe = await readState();
      if (!probe) {
        addStep(testInfo, "S0 前置：场景 + 身份 + observer + 快照 + 候选池", "failed", "非联机 / 联机背包副本不可用（mirrorBox）");
        throw new Error( "前置未满足: 非联机 / 联机背包副本不可用（mirrorBox）");
      }
      await installObs("s0");
      baselineBefore = { counts: counts(probe.bag.slots), cash: probe.bag.cash, slotsUsed: probe.bag.slots.filter(Boolean).length };

      const sampleReg = await registryKey(page, "container", "__scope__");
      regPrefix = sampleReg ? sampleReg.slice(0, -"__scope__".length) : null;
      const cands = await listContainerCandidates(page);
      const cdState = await readCityCooldownState(page);
      const coolingKeys = new Set(cdState?.cooldowns ?? []);
      const regByKey = new Map((regPrefix ? listConsumed(regPrefix) : []).map((e) => [e.key, e]));
      let refreshedReused = 0;
      const eligible = [];
      for (const c of cands) {
        const rk = regPrefix ? `${regPrefix}${c.id}` : await registryKey(page, "container", c.id);
        const tid = c.target ?? c.id;
        // 服务端城市冷却表含该柜键（target ?? id）= 揭示/冷却仍在 → 跳过；不在表中 = 未开或楼栋重置已刷新
        if (coolingKeys.has(tid) || coolingKeys.has(c.id)) { consumedSkipped.push(c.id); continue; }
        const rec = regByKey.get(rk) ?? null;
        if (rec) refreshedReused += 1;
        const proved = Boolean(rec && (rec.boxKey || Number(rec.units) > 0 || Number(rec.slotsFilled) > 0));
        eligible.push({ ...c, regKey: rk, __rank: proved ? 0 : rec ? 2 : 1 });
      }
      eligible.sort((a, b) => a.__rank - b.__rank);
      for (const c of eligible) {
        const { __rank, ...rest } = c;
        freshCandidates.push(rest);
      }
      if (!freshCandidates.length) {
        addStep(testInfo, "S0 前置：场景 + 身份 + observer + 快照 + 候选池", "failed", `候选容器全部在冷却中（冷却中 ${consumedSkipped.length} 个）`);
        throw new Error( `前置未满足: 候选容器全部在服务端冷却中（候选 ${cands.length}，冷却中 ${consumedSkipped.length} 个，约 180s 后楼栋重置刷新）`);
      }
      await shot(page, testInfo, "00-env.png", "场景与红名就绪");
      addStep(testInfo, "S0 前置：场景 + 身份 + observer + 快照 + 候选池", "passed",
        `场景=${SCENE_ID}（${SCENE_NAME}）身份=criminal 建立方式=${crim.method} 原身份=${identityBefore ?? "未知"} 原背包槽=${baselineBefore.slotsUsed} 现金=${baselineBefore.cash ?? "?"} 候选容器=${freshCandidates.length}（冷却中跳过 ${consumedSkipped.length}，刷新复用 ${refreshedReused}）`);
    });

    // ====================================================================
    // G 组：GM 校验 + 满包/差 1 格构造（先做；GM 物品最终全部 clear）
    // ====================================================================
    const gmCaps = await gmAvailable(page).catch(() => ({ methods: [] }));
    const hasRemoveItem = Array.isArray(gmCaps?.methods) && gmCaps.methods.includes("removeItem");
    const g1 = {
      hasRemoveItem, clearOk: false, clearError: null, emptyAfterClear: false, needFill: 0, fillerIds: [],
      giveOk: false, givePhase: null, giveReason: null, landed: 0, free: null, freeVia: null, mainCount: null,
    };

    // ---------- G1 GM 校验（清包 / 发物 / 签收 / 回读） ----------
    const clear1 = await gmRemoveItem(page, { clearAll: true });
    g1.clearOk = Boolean(clear1?.ok);
    g1.clearError = clear1?.error ?? null;
    const clear1Wait = await waitFor(page, (s) => emptyBag(s), { timeoutMs: 8_000, pollMs: 150 });
    g1.emptyAfterClear = Boolean(clear1Wait.ok);
    let stG = clear1Wait.state ?? (await readState());
    g1.mainCount = Number.isInteger(stG?.bag?.gridEnd) ? stG.bag.gridEnd : (stG?.bag?.slots?.length ?? null);
    const needFill = Number.isInteger(g1.mainCount) ? Math.max(0, g1.mainCount - 1) : 0;
    g1.needFill = needFill;
    g1.fillerIds = FILLER_POOL.slice(0, Math.max(0, Math.min(needFill, FILLER_POOL.length)));
    if (g1.emptyAfterClear && needFill > 0 && g1.fillerIds.length === needFill) {
      const give = await gmGiveItemsWithClaim(page, g1.fillerIds, { countEach: 1 });
      g1.giveOk = Boolean(give?.ok);
      g1.givePhase = give?.phase ?? null;
      g1.giveReason = give?.reason ?? null;
      if (g1.giveOk && g1.givePhase !== "direct") {
        // 签收重进会整页重载：observer hook 丢失、身份被重置回 civilian → 重装 observer + 恢复红名
        await installObs("after-claim");
        await ensureCriminal(page).catch(() => null);
      }
      const stF = g1.giveOk ? await readState() : stG;
      stG = stF ?? stG;
      if (g1.giveOk) {
        const bagCounts = counts(stF?.bag?.slots ?? []);
        g1.landed = g1.fillerIds.filter((id) => (bagCounts[id] ?? 0) >= 1).length;
        const fc = freeCellsOf(stF);
        g1.free = fc.free;
        g1.freeVia = fc.via;
      }
    }
    if (g1.giveOk) await shot(page, testInfo, "gm-give-claimed.png", "GM 填充物已签收（仅剩 1 格）");

    // ---------- G2 ROW-130 背包剩 1 格拿 2 件 ----------
    const g1Ok = hasRemoveItem && g1.clearOk && g1.emptyAfterClear && g1.giveOk && g1.landed === needFill && g1.free === 1;
    if (!g1Ok) {
      failRow("130", "背包剩 1 格拿 2 件", `前置未满足: GM 背包构造未就绪（removeItem=${hasRemoveItem ? "有" : "无"} 清包=${g1.clearOk ? "ok" : g1.clearError ?? "fail"} 空包=${g1.emptyAfterClear ? "是" : "否"} 发物=${g1.giveOk ? `${g1.landed}/${needFill}(${g1.givePhase})` : g1.giveReason ?? "fail"} 空位=${g1.free ?? "?"}）`);
      failRow("129", "满包时剩余物品留在容器", "前置未满足: GM 背包构造未就绪（见 ROW-130 前置）");
    } else {
      const acq130 = await acquire((info) => info.units >= 2 && Boolean(pickSlot(info.state, { need1x1: true, info, leaveAtLeast: 1 })), { label: "ROW-130" });
      if (!acq130.ok) {
        failRow("130", "背包剩 1 格拿 2 件", `前置未满足: 候选池无「>=2 件且含 1×1 格」的容器（tried=${JSON.stringify(acq130.tried).slice(0, 300)}）`);
        failRow("129", "满包时剩余物品留在容器", "前置未满足: 候选池无满足件数分桶的容器（见 ROW-130 前置）");
      } else {
        const before = acq130.state;
        const pick = pickSlot(before, { need1x1: true, info: acq130, leaveAtLeast: 1 });
        const bagBefore = bagUnitsOf(before);
        const boxBefore = boxUnits(before.box);
        const fcBefore = freeCellsOf(before);
        await shot(page, testInfo, "130-before.png", "ROW-130 揭示完成（仅剩 1 格）");
        const take1 = await takeOneSlot(pick.slot, { key: acq130.key });
        const st1 = take1.state ?? (await readState());
        const delta1 = bagUnitsOf(st1) - bagBefore;
        const fcAfter1 = freeCellsOf(st1);
        await shot(page, testInfo, "130-take1.png", "ROW-130 第 1 件进包（包满）");
        const other = pickSlot(st1, { info: null, leaveAtLeast: 0 });
        const bagBefore2 = bagUnitsOf(st1);
        const boxUnits1 = st1?.box ? boxUnits(st1.box) : 0;
        let attempt2 = { via: "none", ok: false, error: "no-second-slot" };
        if (other) attempt2 = await dblClickCell(page, other.slot);
        await page.waitForTimeout(900);
        const st2 = await readState();
        const bagStable = bagUnitsOf(st2) === bagBefore2;
        const boxStable = (st2?.box ? boxUnits(st2.box) : 0) === boxUnits1;
        await shot(page, testInfo, "130-take2-full.png", "ROW-130 第 2 件被拒（满包）");
        const ok130 = Number(before.box?.pending ?? -1) === 0 && boxBefore >= 2 && delta1 >= 1 && fcAfter1.free === 0
          && fcBefore.free === 1 && bagStable && boxStable && conserve(before, st2) && boxUnits1 === boxBefore - delta1;
        execRow("130", "背包剩 1 格拿 2 件", ok130, {
          id: acq130.id, key: acq130.key, units: boxBefore, takenSlot: pick.slot, delta1, freeBefore: fcBefore.free, freeAfter1: fcAfter1.free,
          bagAfter1: bagUnitsOf(st1), boxAfter1: boxUnits1, secondAttemptOk: attempt2.ok, bagStable, boxStable,
          leftUnits: boxUnits1, conserveOk: conserve(before, st2), takeBtn: st1?.ui?.takeBtn ?? null,
        }, `容器=${acq130.id} 件数=${boxBefore} 槽=${acq130.slotsFilled} 取槽=${pick.slot}（+${delta1} 件）空位 ${fcBefore.free}→${fcAfter1.free} 第2次${attempt2.ok ? "已点击被拒" : `未点击（${attempt2.error ?? attempt2.reason ?? "-"}）`} 背包不变=${bagStable ? "是" : "否"} 容器剩余=${boxUnits1} 件 守恒=${conserve(before, st2) ? "是" : "否"}`);
        await closeLootIfOpen(page).catch(() => undefined);
        await waitPanelClosed({ timeoutMs: 2_000 }).catch(() => undefined);

        // ---------- G3 释放 1 格 + ROW-129 ----------
        const curBag = counts((await readState())?.bag?.slots ?? []);
        const fillerInBag = g1.fillerIds.find((id) => (curBag[id] ?? 0) > 0) ?? null;
        let remRes = { ok: false, error: "no-filler-in-bag" };
        if (fillerInBag) {
          remRes = await gmRemoveItem(page, { itemId: fillerInBag, count: 1 });
          await waitFor(page, (s) => freeCellsOf(s).free === 1, { timeoutMs: 6_000, pollMs: 150 });
        }
        const stFreed = await readState();
        const fcFreed = freeCellsOf(stFreed);
        const acq129 = fcFreed.free === 1
          ? await acquire(ok129Cand, { label: "ROW-129" })
          : { ok: false, tried: [{ id: "-", reason: `free=${fcFreed.free}` }] };
        if (!acq129.ok) {
          failRow("129", "满包时剩余物品留在容器", `前置未满足: 释放 1 格或候选容器未就绪（释放=${remRes?.ok ? "ok" : remRes?.error ?? "fail"} 空位=${fcFreed.free ?? "?"} tried=${JSON.stringify(acq129.tried).slice(0, 240)}）`);
        } else {
          const before129 = acq129.state;
          const pick129 = pickSlot(before129, { need1x1: true, info: acq129, leaveAtLeast: 2 });
          const bagBefore129 = bagUnitsOf(before129);
          const boxBefore129 = boxUnits(before129.box);
          const fcBefore129 = freeCellsOf(before129);
          await shot(page, testInfo, "129-before.png", "ROW-129 揭示完成（仅剩 1 格）");
          const take129 = await takeOneSlot(pick129.slot, { key: acq129.key });
          const st129a = take129.state ?? (await readState());
          const delta129 = bagUnitsOf(st129a) - bagBefore129;
          const fcAfter129 = freeCellsOf(st129a);
          await shot(page, testInfo, "129-take1-full.png", "ROW-129 拿 1 件后包满");
          const btnMeta = await readTakeBtn(page);
          const nextSlot = pickSlot(st129a, { need1x1: true, info: acq129, leaveAtLeast: 0 });
          const bag129Before2 = bagUnitsOf(st129a);
          const box129Before2 = st129a?.box ? boxUnits(st129a.box) : 0;
          let attemptBtn = { ok: false, via: "ui:take-btn", disabled: true };
          let attemptCell = { ok: false, via: "ui:dblclick", error: "no-1x1-slot" };
          if (nextSlot) {
            attemptBtn = await clickTakeBtn(page);
            attemptCell = await dblClickCell(page, nextSlot.slot);
          }
          await page.waitForTimeout(900);
          const st129b = await readState();
          const bagStable129 = bagUnitsOf(st129b) === bag129Before2;
          const boxStable129 = (st129b?.box ? boxUnits(st129b.box) : 0) === box129Before2;
          await shot(page, testInfo, "129-remaining.png", "ROW-129 剩余物品留在容器");
          const ok129 = Number(before129.box?.pending ?? -1) === 0 && boxBefore129 >= 3 && delta129 >= 1
            && fcBefore129.free === 1 && fcAfter129.free === 0 && bagStable129 && boxStable129
            && box129Before2 === boxBefore129 - delta129 && box129Before2 >= 2 && conserve(before129, st129b);
          execRow("129", "满包时剩余物品留在容器", ok129, {
            id: acq129.id, key: acq129.key, units: boxBefore129, freedBy: fillerInBag, takenSlot: pick129.slot, delta1: delta129,
            freeBefore: fcBefore129.free, freeAfter1: fcAfter129.free, leftUnits: box129Before2, bagStable: bagStable129, boxStable: boxStable129,
            takeBtnDisabled: Boolean(btnMeta?.disabled), takeBtnReason: btnMeta?.reason ?? null, takeBtnClicked: attemptBtn.ok, cellAttemptOk: attemptCell.ok,
            conserveOk: conserve(before129, st129b),
          }, `容器=${acq129.id} 件数=${boxBefore129} 释放=${fillerInBag ?? "无"} 取槽=${pick129.slot}（+${delta129} 件）空位 ${fcBefore129.free}→${fcAfter129.free} 底栏按钮 disabled=${btnMeta?.disabled ? "是" : "否"} 原因=${btnMeta?.reason ?? "无"} 容器剩余=${box129Before2} 件 守恒=${conserve(before129, st129b) ? "是" : "否"}`);
          await closeLootIfOpen(page).catch(() => undefined);
          await waitPanelClosed({ timeoutMs: 2_000 }).catch(() => undefined);
        }
      }
    }

    // ---------- G4 GM 清理 + 回读校验 ----------
    await shot(page, testInfo, "gm-clear-before.png", "GM 清理前");
    const clear4 = await gmRemoveItem(page, { clearAll: true });
    const clear4Wait = await waitFor(page, (s) => emptyBag(s), { timeoutMs: 8_000, pollMs: 150 });
    const stClear4 = clear4Wait.state ?? (await readState());
    const clear4Residual = counts(stClear4?.bag?.slots ?? {});
    const clear4ResidualTotal = Object.values(clear4Residual).reduce((a, n) => a + n, 0);
    const g4 = { ok: Boolean(clear4?.ok), error: clear4?.error ?? null, empty: Boolean(clear4Wait.ok), residualTotal: clear4ResidualTotal, residual: clear4Residual };
    await shot(page, testInfo, "gm-clear-after.png", "GM 清理后（空包）");
    const realGate = g4.ok && g4.empty && clear4ResidualTotal === 0;
    addStep(testInfo, "G4 GM 清理 + 回读校验", realGate ? "passed" : "failed",
      `回执=${g4.ok ? "ok" : g4.error ?? "fail"} 空包=${g4.empty ? "是" : "否"} 残留件数=${g4.residualTotal} 读回=${JSON.stringify(clear4Residual)}`);
    if (!realGate) {
      for (const id of ROW_IDS.filter((x) => x !== "130" && x !== "129")) failRow(id, "真实搜刮组前置", `前置未满足: GM 清理未收敛（空包=${g4.empty ? "是" : "否"} 残留=${g4.residualTotal} 件），阻断真实搜刮组`);
    }

    // ====================================================================
    // A 组：搜索揭示与打断（空包基线；不取物；只消耗揭示进度）
    // ====================================================================
    let r123 = null;
    let r126 = null;
    let r127 = null;

    if (realGate) {
      // ---------- A1 ROW-123 搜索读条可见并按时完成 ----------
      {
        const tried = [];
        for (let attempt = 0; attempt < 10 && freshCandidates.length; attempt += 1) {
          const cand = freshCandidates.shift();
          const so = await standAndOpen(cand);
          if (!so.ok) { tried.push({ id: cand.id, reason: so.reason }); continue; }
          const boxKey = `city:${cand.id}`;
          const wk = await waitBoxKey(page, boxKey, { timeoutMs: 8_000, pollMs: 80 });
          if (!wk.ok) {
            markConsumed(cand.regKey, { id: cand.id, reason: "open-failed", label: "ROW-123" });
            tried.push({ id: cand.id, reason: "no-box" });
            await closeLootIfOpen(page).catch(() => undefined);
            continue;
          }
          const firstState = wk.state;
          const firstPending = Number(firstState?.box?.pending ?? 0);
          if (firstPending < 2) {
            // 槽数 <2：没有逐件中间态；等揭示完放池子给后续行用
            const wz0 = await waitPendingZero(page, boxKey, { timeoutMs: 10_000, pollMs: 100 });
            const st0 = wz0.state;
            const info0 = { id: cand.id, key: boxKey, cand, units: boxUnits(st0?.box), slotsFilled: boxSlotsFilled(st0?.box), cash: Number(st0?.box?.cash ?? 0), cells: st0?.ui?.boxCells ?? null, state: st0 };
            markConsumed(cand.regKey, { id: cand.id, boxKey, units: info0.units, slotsFilled: info0.slotsFilled, label: "ROW-123-probe", run: process.env.RN_RUN_ID ?? null });
            markConsumed(await registryKey(page, "container", boxKey), { id: cand.id, boxKey, label: "ROW-123-probe" });
            if (wz0.ok) pushPool(info0);
            tried.push({ id: cand.id, reason: `firstPending=${firstPending}` });
            await closeLootIfOpen(page).catch(() => undefined);
            continue;
          }
          let st = firstState;
          let scanShot = false;
          let sawScanState = Boolean(st?.box?.scan);
          let sawScanBarUi = Boolean(st?.ui?.scanBar);
          const t0 = Date.now();
          while (Date.now() - t0 < 15_000) {
            st = await readLootState(page, { key: boxKey });
            if (!st?.box) break;
            if (st.box.scan) sawScanState = true;
            if (st.ui?.scanBar) sawScanBarUi = true;
            if (st.box.pending > 0 && !scanShot) {
              await shot(page, testInfo, "123-scan-bar.png", "ROW-123 搜索读条/逐件揭示中");
              scanShot = true;
            }
            if (Number(st.box.pending ?? 0) === 0) break;
            await page.waitForTimeout(80);
          }
          const samples = await readLootSamples(page);
          const mine = (samples?.samples ?? []).filter((s) => s.key === boxKey);
          const first = mine[0] ?? { visible: 0, pending: firstPending };
          const initialTotal = (Number(first.visible) || 0) + (Number(first.pending) || 0);
          const maxPending = mine.reduce((m, s) => Math.max(m, Number(s.pending) || 0), 0);
          const intermediates = mine.filter((s) => Number(s.pending) > 0 && Number(s.pending) < maxPending).length;
          const finalVisible = visibleCount(st?.box);
          const scanSeen = sawScanState || sawScanBarUi || Boolean(samples?.scanBar) || mine.some((s) => Number(s.pending) > 0);
          const meta = { id: cand.id, boxKey, initialTotal, maxPending, intermediates, finalVisible, label: "ROW-123", run: process.env.RN_RUN_ID ?? null };
          markConsumed(cand.regKey, meta);
          markConsumed(await registryKey(page, "container", boxKey), meta);
          if (initialTotal >= 2 && intermediates >= 1 && finalVisible === initialTotal && Number(st?.box?.pending ?? -1) === 0) {
            await shot(page, testInfo, "123-reveal-done.png", "ROW-123 揭示完成");
            r123 = {
              id: cand.id, key: boxKey, initialTotal, finalVisible, maxPending, intermediates, scanSeen, scanBarUi: sawScanBarUi,
              pendingZero: Number(st?.box?.pending ?? -1) === 0, lootOpen: Boolean(st?.ui?.lootOpen), samples: mine.length,
            };
            const infoA = { id: cand.id, key: boxKey, cand, units: boxUnits(st.box), slotsFilled: boxSlotsFilled(st.box), cash: Number(st.box?.cash ?? 0), cells: st.ui?.boxCells ?? null, state: st };
            pushPool(infoA);
            await closeLootIfOpen(page).catch(() => undefined);
            const ok123 = r123.scanSeen && r123.intermediates >= 1 && r123.finalVisible === r123.initialTotal && r123.pendingZero;
            execRow("123", "搜索读条可见并按时完成", ok123, r123,
              `容器=${r123.id} 总槽数=${r123.initialTotal} 最大未揭示=${r123.maxPending} 中间态样本=${r123.intermediates} 最终可见=${r123.finalVisible} 读条=${r123.scanSeen ? "有" : "无"}（scan 采样=${sawScanState ? "有" : "无"}，DOM 读条=${sawScanBarUi ? "有" : "无"}）`);
            break;
          }
          tried.push({ id: cand.id, initialTotal, maxPending, intermediates, finalVisible, reason: "not-suitable" });
          if (st?.box) {
            const info0 = { id: cand.id, key: boxKey, cand, units: boxUnits(st.box), slotsFilled: finalVisible, cash: Number(st.box?.cash ?? 0), cells: st.ui?.boxCells ?? null, state: st };
            pushPool(info0);
          }
          await closeLootIfOpen(page).catch(() => undefined);
        }
        if (!r123) failRow("123", "搜索读条可见并按时完成", `前置未满足: 无「槽数>=2 且逐件揭示」的 fresh 容器（tried=${JSON.stringify(tried).slice(0, 300)}）`);
      }

      // ---------- A2 ROW-126 搜索读条中离开再回来 ----------
      {
        const tried = [];
        let bagBefore126 = null;
        for (let attempt = 0; attempt < 10 && freshCandidates.length; attempt += 1) {
          const cand = freshCandidates.shift();
          const so = await standAndOpen(cand);
          if (!so.ok) { tried.push({ id: cand.id, reason: so.reason }); continue; }
          const boxKey = `city:${cand.id}`;
          const wk = await waitBoxKey(page, boxKey, { timeoutMs: 8_000, pollMs: 70, requirePending: true });
          if (!wk.ok) {
            if (wk.state?.box?.key === boxKey) {
              // 首帧已 pending=0（揭示太快/读条窗口不足）：等揭示完放池子
              const wz0 = await waitPendingZero(page, boxKey, { timeoutMs: 8_000, pollMs: 100 });
              const st0 = wz0.state;
              markConsumed(cand.regKey, { id: cand.id, boxKey, reason: "too-fast", label: "ROW-126" });
              markConsumed(await registryKey(page, "container", boxKey), { id: cand.id, boxKey, reason: "too-fast" });
              if (wz0.ok) pushPool({ id: cand.id, key: boxKey, cand, units: boxUnits(st0?.box), slotsFilled: boxSlotsFilled(st0?.box), cash: Number(st0?.box?.cash ?? 0), cells: st0?.ui?.boxCells ?? null, state: st0 });
              tried.push({ id: cand.id, reason: "pending-zero-too-fast" });
              await closeLootIfOpen(page).catch(() => undefined);
              continue;
            }
            markConsumed(cand.regKey, { id: cand.id, reason: "open-failed", label: "ROW-126" });
            tried.push({ id: cand.id, reason: "no-box" });
            await closeLootIfOpen(page).catch(() => undefined);
            continue;
          }
          const stOpen = wk.state;
          const initialHidden = (stOpen?.box?.hidden ?? []).slice();
          const initialPending = Number(stOpen?.box?.pending ?? 0), initialVisible = visibleCount(stOpen?.box);
          const hiddenCount = initialHidden.length || initialPending, initialTotal = initialVisible + hiddenCount;
          if (hiddenCount < 2) {
            const wz0 = await waitPendingZero(page, boxKey, { timeoutMs: 8_000, pollMs: 100 });
            const st0 = wz0.state;
            markConsumed(cand.regKey, { id: cand.id, boxKey, reason: "hidden<2", label: "ROW-126" });
            markConsumed(await registryKey(page, "container", boxKey), { id: cand.id, boxKey, reason: "hidden<2" });
            if (wz0.ok) pushPool({ id: cand.id, key: boxKey, cand, units: boxUnits(st0?.box), slotsFilled: boxSlotsFilled(st0?.box), cash: Number(st0?.box?.cash ?? 0), cells: st0?.ui?.boxCells ?? null, state: st0 });
            tried.push({ id: cand.id, reason: `hidden=${hiddenCount}` });
            await closeLootIfOpen(page).catch(() => undefined);
            continue;
          }
          await shot(page, testInfo, "126-reading.png", "ROW-126 搜索读条中");
          bagBefore126 = { units: bagUnitsOf(stOpen), cash: stOpen?.bag?.cash ?? null };
          const leave = await teleportAwayFrom(page, cand, { minDist: 7.5 });
          // 等面板自动关
          let closed = false;
          let stLeft = null;
          const tl = Date.now();
          while (Date.now() - tl < 4_500) {
            stLeft = await readState();
            const openDom = await panelOpen(page);
            if (stLeft && !stLeft.ui?.lootOpen && !openDom) { closed = true; break; }
            await page.waitForTimeout(100);
          }
          await shot(page, testInfo, "126-left.png", "ROW-126 离开交互距离（面板已关）");
          const bagAfterLeave = { units: bagUnitsOf(stLeft), cash: stLeft?.bag?.cash ?? null };
          const bagUnchanged = bagAfterLeave.units === bagBefore126.units && bagAfterLeave.cash === bagBefore126.cash;
          // 返回并重开
          const re = await reopenContainer(cand, boxKey);
          let stRe = re.ok ? re.state : null;
          let finalSt = null;
          if (re.ok) {
            await shot(page, testInfo, "126-reopen.png", "ROW-126 重开同容器（继续揭示）");
            const wz = await waitPendingZero(page, boxKey, { timeoutMs: 15_000, pollMs: 120 });
            finalSt = wz.state;
          }
          const finalVisibleSlots = (finalSt?.box?.slots ?? []).map((s, i) => (s ? i : -1)).filter((i) => i >= 0);
          const expectedSlots = [...new Set([...(stOpen?.box?.slots ?? []).map((s, i) => (s ? i : -1)).filter((i) => i >= 0), ...initialHidden])];
          const slotsMatchExpected = initialHidden.length > 0
            ? finalVisibleSlots.length === expectedSlots.length && expectedSlots.every((i) => finalVisibleSlots.includes(i))
            : finalVisibleSlots.length === initialTotal;
          const finalVisible = visibleCount(finalSt?.box);
          const finalPending = Number(finalSt?.box?.pending ?? -1);
          const meta = { id: cand.id, boxKey, hiddenCount, initialTotal, finalVisible, label: "ROW-126", run: process.env.RN_RUN_ID ?? null };
          markConsumed(cand.regKey, meta);
          markConsumed(await registryKey(page, "container", boxKey), meta);
          if (leave.ok && closed && bagUnchanged && re.ok && finalSt?.box && finalPending === 0) {
            r126 = {
              id: cand.id, key: boxKey, initialPending, hiddenCount, initialVisible, initialTotal, leftDist: leave.distToTarget, movedOk: leave.ok, closedAfterLeave: closed,
              bagUnchanged, reopenKey: finalSt.box.key, reopenOk: re.ok, finalVisible, finalPending, finalPendingZero: finalPending === 0,
              slotsMatchExpected, visibleSlots: finalVisibleSlots, hidden: initialHidden, expectedSlots,
            };
            pushPool({ id: cand.id, key: boxKey, cand, units: boxUnits(finalSt.box), slotsFilled: finalVisible, cash: Number(finalSt.box?.cash ?? 0), cells: finalSt.ui?.boxCells ?? null, state: finalSt });
            await closeLootIfOpen(page).catch(() => undefined);
            const ok126 = leave.ok && closed && bagUnchanged && re.ok && finalPending === 0 && finalVisible === initialTotal && slotsMatchExpected;
            execRow("126", "搜索读条中离开再回来", ok126, r126,
              `容器=${r126.id} 初始未揭示槽=${hiddenCount} 初始已揭示槽=${initialVisible} 初始总槽=${initialTotal} 离开距离=${leave.distToTarget ?? "?"} 米 面板自动关=${closed ? "是" : "否"} 离开期间背包不变=${bagUnchanged ? "是" : "否"} 重开同 key=${r126.reopenKey === boxKey ? "是" : "否"} 最终可见=${finalVisible} 槽位一致=${slotsMatchExpected ? "是" : "否"} pending=${finalPending}`);
            break;
          }
          tried.push({ id: cand.id, reason: `leave=${leave.ok}${leave.reason ? `(${leave.reason})` : ""} dist=${leave.distToTarget === null || leave.distToTarget === undefined ? "?" : leave.distToTarget.toFixed(1)} closed=${closed} bagUnchanged=${bagUnchanged} re=${re.ok} pending=${finalPending}` });
          if (finalSt?.box) pushPool({ id: cand.id, key: boxKey, cand, units: boxUnits(finalSt.box), slotsFilled: visibleCount(finalSt.box), cash: Number(finalSt.box?.cash ?? 0), cells: finalSt.ui?.boxCells ?? null, state: finalSt });
          await closeLootIfOpen(page).catch(() => undefined);
        }
        if (!r126) failRow("126", "搜索读条中离开再回来", `前置未满足: 无满足「读条中离开」条件的 fresh 容器（tried=${JSON.stringify(tried).slice(0, 300)}）`);
      }

      // ---------- A3 ROW-127 搜索读条中按 Esc 取消 ----------
      {
        const tried = [];
        for (let attempt = 0; attempt < 10 && freshCandidates.length; attempt += 1) {
          const cand = freshCandidates.shift();
          const so = await standAndOpen(cand);
          if (!so.ok) { tried.push({ id: cand.id, reason: so.reason }); continue; }
          const boxKey = `city:${cand.id}`;
          const wk = await waitBoxKey(page, boxKey, { timeoutMs: 8_000, pollMs: 70, requirePending: true });
          if (!wk.ok) {
            if (wk.state?.box?.key === boxKey) {
              const wz0 = await waitPendingZero(page, boxKey, { timeoutMs: 8_000, pollMs: 100 });
              const st0 = wz0.state;
              markConsumed(cand.regKey, { id: cand.id, boxKey, reason: "too-fast", label: "ROW-127" });
              markConsumed(await registryKey(page, "container", boxKey), { id: cand.id, boxKey, reason: "too-fast" });
              if (wz0.ok) pushPool({ id: cand.id, key: boxKey, cand, units: boxUnits(st0?.box), slotsFilled: boxSlotsFilled(st0?.box), cash: Number(st0?.box?.cash ?? 0), cells: st0?.ui?.boxCells ?? null, state: st0 });
              tried.push({ id: cand.id, reason: "pending-zero-too-fast" });
              await closeLootIfOpen(page).catch(() => undefined);
              continue;
            }
            markConsumed(cand.regKey, { id: cand.id, reason: "open-failed", label: "ROW-127" });
            tried.push({ id: cand.id, reason: "no-box" });
            await closeLootIfOpen(page).catch(() => undefined);
            continue;
          }
          const stOpen = wk.state;
          const initialHidden = (stOpen?.box?.hidden ?? []).slice();
          const initialPending = Number(stOpen?.box?.pending ?? 0), initialVisible = visibleCount(stOpen?.box);
          const hiddenCount = initialHidden.length || initialPending, initialTotal = initialVisible + hiddenCount;
          if (hiddenCount < 2) {
            const wz0 = await waitPendingZero(page, boxKey, { timeoutMs: 8_000, pollMs: 100 });
            const st0 = wz0.state;
            markConsumed(cand.regKey, { id: cand.id, boxKey, reason: "hidden<2", label: "ROW-127" });
            markConsumed(await registryKey(page, "container", boxKey), { id: cand.id, boxKey, reason: "hidden<2" });
            if (wz0.ok) pushPool({ id: cand.id, key: boxKey, cand, units: boxUnits(st0?.box), slotsFilled: boxSlotsFilled(st0?.box), cash: Number(st0?.box?.cash ?? 0), cells: st0?.ui?.boxCells ?? null, state: st0 });
            tried.push({ id: cand.id, reason: `hidden=${hiddenCount}` });
            await closeLootIfOpen(page).catch(() => undefined);
            continue;
          }
          await shot(page, testInfo, "127-reading.png", "ROW-127 搜索读条中");
          const bagBefore = { units: bagUnitsOf(stOpen), cash: stOpen?.bag?.cash ?? null };
          await pressEsc(page);
          const closedW = await waitPanelClosed({ timeoutMs: 4_000 });
          await shot(page, testInfo, "127-esc.png", "ROW-127 按 Esc 取消（面板关闭）");
          const stEsc = closedW.state ?? (await readState());
          const bagAfterEsc = { units: bagUnitsOf(stEsc), cash: stEsc?.bag?.cash ?? null };
          const bagUnchanged = bagAfterEsc.units === bagBefore.units && bagAfterEsc.cash === bagBefore.cash;
          // 重开同柜并等揭示完成
          const re = await reopenContainer(cand, boxKey);
          let finalSt = null;
          if (re.ok) {
            await shot(page, testInfo, "127-reopen.png", "ROW-127 重开同容器（继续揭示）");
            const wz = await waitPendingZero(page, boxKey, { timeoutMs: 15_000, pollMs: 120 });
            finalSt = wz.state;
          }
          const finalVisibleSlots = (finalSt?.box?.slots ?? []).map((s, i) => (s ? i : -1)).filter((i) => i >= 0);
          const expectedSlots = [...new Set([...(stOpen?.box?.slots ?? []).map((s, i) => (s ? i : -1)).filter((i) => i >= 0), ...initialHidden])];
          const slotsMatchExpected = initialHidden.length > 0
            ? finalVisibleSlots.length === expectedSlots.length && expectedSlots.every((i) => finalVisibleSlots.includes(i))
            : finalVisibleSlots.length === initialTotal;
          const finalVisible = visibleCount(finalSt?.box);
          const finalPending = Number(finalSt?.box?.pending ?? -1);
          const meta = { id: cand.id, boxKey, hiddenCount, initialTotal, finalVisible, label: "ROW-127", run: process.env.RN_RUN_ID ?? null };
          markConsumed(cand.regKey, meta);
          markConsumed(await registryKey(page, "container", boxKey), meta);
          if (closedW.ok && bagUnchanged && re.ok && finalSt?.box && finalPending === 0) {
            r127 = {
              id: cand.id, key: boxKey, initialPending, hiddenCount, initialVisible, initialTotal, closedAfterEsc: closedW.ok, bagUnchanged,
              reopenKey: finalSt.box.key, reopenOk: re.ok, finalVisible, finalPendingZero: finalPending === 0,
              slotsMatchExpected, visibleSlots: finalVisibleSlots, hidden: initialHidden, expectedSlots,
            };
            pushPool({ id: cand.id, key: boxKey, cand, units: boxUnits(finalSt.box), slotsFilled: finalVisible, cash: Number(finalSt.box?.cash ?? 0), cells: finalSt.ui?.boxCells ?? null, state: finalSt });
            await closeLootIfOpen(page).catch(() => undefined);
            const ok127 = closedW.ok && bagUnchanged && re.ok && finalPending === 0 && finalVisible === initialTotal && slotsMatchExpected;
            execRow("127", "搜索读条中按 Esc 取消", ok127, r127,
              `容器=${r127.id} 初始未揭示槽=${hiddenCount} 初始已揭示槽=${initialVisible} 初始总槽=${initialTotal} Esc 后关面板=${closedW.ok ? "是" : "否"} 期间背包不变=${bagUnchanged ? "是" : "否"} 重开同 key=${r127.reopenKey === boxKey ? "是" : "否"} 最终可见=${finalVisible} 槽位一致=${slotsMatchExpected ? "是" : "否"}`);
            break;
          }
          tried.push({ id: cand.id, reason: `closed=${closedW.ok} bagUnchanged=${bagUnchanged} re=${re.ok} pending=${finalPending}` });
          if (finalSt?.box) pushPool({ id: cand.id, key: boxKey, cand, units: boxUnits(finalSt.box), slotsFilled: visibleCount(finalSt.box), cash: Number(finalSt.box?.cash ?? 0), cells: finalSt.ui?.boxCells ?? null, state: finalSt });
          await closeLootIfOpen(page).catch(() => undefined);
        }
        if (!r127) failRow("127", "搜索读条中按 Esc 取消", `前置未满足: 无满足「读条中按 Esc」条件的 fresh 容器（tried=${JSON.stringify(tried).slice(0, 300)}）`);
      }

      // ---------- B1 ROW-133 背包为空时拿容器全部物品 ----------
      {
        // 空包基线归一：开柜时会随机捡到 LOOSE_CASH（openLoot 自动 addCash）或残留件 → 先到隔离点按产品路径清掉（现金 player.dropCash），再校验空包
        const norm133 = await resetBagEmpty();
        const st0 = await readState();
        if (!emptyBag(st0)) {
          failRow("133", "背包为空时拿容器全部物品", `前置未满足: 背包非空且归一失败（槽占用=${st0?.bag?.slots?.filter(Boolean).length ?? "?"} 现金=${st0?.bag?.cash ?? "?"} 归一=${JSON.stringify(norm133)}），不满足空包前置`);
        } else {
          const acq133 = await acquire((info) => info.units >= 1 && info.slotsFilled >= 1, { label: "ROW-133" });
          if (!acq133.ok) {
            failRow("133", "背包为空时拿容器全部物品", `前置未满足: 无可用已揭示容器（tried=${JSON.stringify(acq133.tried).slice(0, 240)}）`);
          } else {
            const before = acq133.state;
            const boxBefore = boxUnits(before.box);
            const slotsBefore = boxSlotsFilled(before.box);
            await shot(page, testInfo, "133-before.png", "ROW-133 空包 + 已揭示容器");
            const ta133 = await takeAllByButton(acq133.key);
            const click = ta133.click;
            const emptied = ta133.emptied;
            const after = emptied.state ?? (await readState());
            const bagAfter = bagUnitsOf(after);
            const boxAfterLeft = after?.box && after.box.key === acq133.key ? boxUnits(after.box) : 0;
            const boxCashAfter = after?.box && after.box.key === acq133.key ? Number(after.box.cash ?? 0) : 0;
            const ok133 = Number(before.box?.pending ?? -1) === 0 && boxBefore >= 1 && emptyBag(before) && click.ok
              && (emptied.ok) && boxAfterLeft === 0 && boxCashAfter === 0 && bagAfter === boxBefore && !emptyBag(after) && conserve(before, after);
            await shot(page, testInfo, "133-after.png", "ROW-133 全部拿走（空包→满？容器空）");
            await closeLootIfOpen(page).catch(() => undefined);
            execRow("133", "背包为空时拿容器全部物品", ok133, {
              id: acq133.id, key: acq133.key, boxBefore, slotsBefore, clickOk: click.ok, clickDisabled: Boolean(click.disabled),
              emptied: emptied.ok, bagAfter, boxAfterLeft, boxCashAfter, beforeEmpty: emptyBag(before), afterNonEmpty: !emptyBag(after),
              conserveOk: conserve(before, after),
            }, `容器=${acq133.id} 件数=${boxBefore} 槽=${slotsBefore} 空包=${emptyBag(before) ? "是" : "否"} 按钮点击=${click.ok ? "ok" : click.disabled ? `disabled(${click.reason ?? ""})` : click.error ?? "fail"} 清空=${emptied.ok ? "是" : "否"} 背包增加=${bagAfter} 件 守恒=${conserve(before, after) ? "是" : "否"} 面板=${after?.ui?.lootOpen ? "开" : "关"}`);
          }
        }
      }

      // ---------- C1 ROW-131 容器仅有 1 件物品 ----------
      {
        await resetBagEmpty();
        const acq131 = await acquire((info) => info.units === 1 && info.slotsFilled === 1, { label: "ROW-131" });
        if (!acq131.ok) {
          failRow("131", "容器仅有 1 件物品", `前置未满足: 候选池无「恰好 1 件」的容器（tried=${JSON.stringify(acq131.tried).slice(0, 240)}）`);
        } else {
          const before = acq131.state;
          const bagBefore = bagUnitsOf(before);
          const pick = pickSlot(before, {});
          await shot(page, testInfo, "131-before.png", "ROW-131 单件容器揭示完成");
          const take = await takeOneSlot(pick.slot, { key: acq131.key });
          const after = take.state ?? (await readState());
          const boxAfter = after?.box && after.box.key === acq131.key ? boxUnits(after.box) : 0;
          await shot(page, testInfo, "131-after.png", "ROW-131 取出唯一 1 件");
          await closeLootIfOpen(page).catch(() => undefined);
          const ok131 = visibleCount(before.box) === 1 && pick && take.ok && bagUnitsOf(after) === bagBefore + 1 && boxAfter === 0 && conserve(before, after);
          execRow("131", "容器仅有 1 件物品", ok131, {
            id: acq131.id, key: acq131.key, units: 1, takenSlot: pick.slot, delta: bagUnitsOf(after) - bagBefore, boxAfter, conserveOk: conserve(before, after),
          }, `容器=${acq131.id} 揭示可见=${visibleCount(before.box)} 件 取槽=${pick.slot} 背包 +${bagUnitsOf(after) - bagBefore} 件 容器剩余=${boxAfter} 件 守恒=${conserve(before, after) ? "是" : "否"}`);
        }
      }

      // ---------- C2 ROW-134 拿取中按 Esc 取消不重复给货 ----------
      {
        await resetBagEmpty();
        const acq134 = await acquire((info) => info.units >= 3 && info.slotsFilled >= 1, { label: "ROW-134" });
        if (!acq134.ok) {
          failRow("134", "拿取中按 Esc 取消不重复给货", `前置未满足: 候选池无「>=3 件」容器（tried=${JSON.stringify(acq134.tried).slice(0, 240)}）`);
        } else {
          const before = acq134.state;
          const bagBefore = bagUnitsOf(before);
          const boxBefore = boxUnits(before.box);
          const pick = pickSlot(before, {});
          const take134 = await takeOneSlot(pick.slot, { key: acq134.key });
          const st1 = take134.state ?? (await readState());
          const delta1 = bagUnitsOf(st1) - bagBefore;
          await shot(page, testInfo, "134-take1.png", "ROW-134 取第 1 件");
          await pressEsc(page);
          const closedW = await waitPanelClosed({ timeoutMs: 4_000 });
          await shot(page, testInfo, "134-esc.png", "ROW-134 按 Esc 关闭（不重复给货）");
          const re = await reopenContainer(acq134.cand, acq134.key);
          let stRe = null;
          if (re.ok) {
            const wz = await waitPendingZero(page, acq134.key, { timeoutMs: 8_000, pollMs: 120 });
            stRe = wz.state ?? re.state;
          }
          await shot(page, testInfo, "134-reopen.png", "ROW-134 重开同容器");
          const boxAfterRe = stRe?.box ? boxUnits(stRe.box) : 0;
          const bagAfterRe = bagUnitsOf(stRe);
          const slotGone = Boolean(stRe?.box && stRe.box.slots && stRe.box.slots[pick.slot] === null);
          const ok134 = delta1 >= 1 && closedW.ok && re.ok && stRe?.box?.key === acq134.key && slotGone
            && boxAfterRe === boxBefore - delta1 && bagAfterRe === bagBefore + delta1 && conserve(before, stRe);
          await closeLootIfOpen(page).catch(() => undefined);
          if (stRe?.box) pushPool({ id: acq134.id, key: acq134.key, cand: acq134.cand, units: boxUnits(stRe.box), slotsFilled: boxSlotsFilled(stRe.box), cash: Number(stRe.box?.cash ?? 0), cells: stRe.ui?.boxCells ?? null, state: stRe });
          execRow("134", "拿取中按 Esc 取消不重复给货", ok134, {
            id: acq134.id, key: acq134.key, units: boxBefore, takenSlot: pick.slot, delta1, closedAfterEsc: closedW.ok, reopenOk: re.ok,
            reopenKey: stRe?.box?.key ?? null, slotGone, boxAfterReopen: boxAfterRe, bagDeltaAfterReopen: bagAfterRe - bagBefore, conserveOk: conserve(before, stRe),
          }, `容器=${acq134.id} 件数=${boxBefore} 取槽=${pick.slot}（+${delta1} 件）Esc 关面板=${closedW.ok ? "是" : "否"} 重开同 key=${stRe?.box?.key === acq134.key ? "是" : "否"} 已拿槽不现=${slotGone ? "是" : "否"} 容器剩=${boxAfterRe} 件 背包净增=${bagAfterRe - bagBefore} 件 守恒=${conserve(before, stRe) ? "是" : "否"}`);
        }
      }

      // ---------- C3 ROW-128 关闭重开容器已拿物不再出现 ----------
      {
        await resetBagEmpty();
        const acq128 = await acquire((info) => info.units >= 3 && info.slotsFilled >= 2, { label: "ROW-128" });
        if (!acq128.ok) {
          failRow("128", "关闭重开容器已拿物不再出现", `前置未满足: 候选池无「>=3 件且槽数>=2」容器（tried=${JSON.stringify(acq128.tried).slice(0, 240)}）`);
        } else {
          const before = acq128.state;
          const bagBefore = bagUnitsOf(before);
          const boxBefore = boxUnits(before.box);
          const pick1 = pickSlot(before, {});
          const take1 = await takeOneSlot(pick1.slot, { key: acq128.key });
          const st1 = take1.state ?? (await readState());
          const delta1 = bagUnitsOf(st1) - bagBefore;
          const pick2 = pickSlot(st1, {});
          let delta2 = 0;
          let st2 = st1;
          if (pick2) {
            const take2 = await takeOneSlot(pick2.slot, { key: acq128.key });
            st2 = take2.state ?? (await readState());
            delta2 = bagUnitsOf(st2) - (bagBefore + delta1);
          }
          await shot(page, testInfo, "128-take2.png", "ROW-128 已取 2 件");
          await pressEsc(page);
          const closedW = await waitPanelClosed({ timeoutMs: 4_000 });
          await shot(page, testInfo, "128-close.png", "ROW-128 关闭容器界面");
          const re = await reopenContainer(acq128.cand, acq128.key);
          let stRe = null;
          if (re.ok) {
            const wz = await waitPendingZero(page, acq128.key, { timeoutMs: 8_000, pollMs: 120 });
            stRe = wz.state ?? re.state;
          }
          await shot(page, testInfo, "128-reopen.png", "ROW-128 重开同容器（已拿 2 件不再出现）");
          const boxAfterRe = stRe?.box ? boxUnits(stRe.box) : 0;
          const bagAfterRe = bagUnitsOf(stRe);
          const takenGone = Boolean(stRe?.box && stRe.box.slots && stRe.box.slots[pick1.slot] === null && (!pick2 || stRe.box.slots[pick2.slot] === null));
          const delta = delta1 + delta2;
          const ok128 = delta1 >= 1 && delta2 >= 1 && closedW.ok && re.ok && stRe?.box?.key === acq128.key && takenGone
            && boxAfterRe === boxBefore - delta && bagAfterRe === bagBefore + delta && conserve(before, stRe);
          await closeLootIfOpen(page).catch(() => undefined);
          if (stRe?.box) pushPool({ id: acq128.id, key: acq128.key, cand: acq128.cand, units: boxUnits(stRe.box), slotsFilled: boxSlotsFilled(stRe.box), cash: Number(stRe.box?.cash ?? 0), cells: stRe.ui?.boxCells ?? null, state: stRe });
          execRow("128", "关闭重开容器已拿物不再出现", ok128, {
            id: acq128.id, key: acq128.key, units: boxBefore, slots1: pick1.slot, slots2: pick2?.slot ?? null, delta, closedAfterEsc: closedW.ok,
            reopenOk: re.ok, reopenKey: stRe?.box?.key ?? null, takenGone, boxAfterReopen: boxAfterRe, bagDelta: bagAfterRe - bagBefore, conserveOk: conserve(before, stRe),
          }, `容器=${acq128.id} 件数=${boxBefore} 取槽=${pick1.slot}${pick2 ? `、${pick2.slot}` : ""}（+${delta} 件）关闭=${closedW.ok ? "是" : "否"} 重开同 key=${stRe?.box?.key === acq128.key ? "是" : "否"} 已拿槽不现=${takenGone ? "是" : "否"} 容器剩=${boxAfterRe} 件 背包净增=${bagAfterRe - bagBefore} 件 守恒=${conserve(before, stRe) ? "是" : "否"}`);
        }
      }

      // ---------- D1 ROW-125 按住 E 500ms：一次性全部拿走、长按不重复触发 ----------
      {
        await resetBagEmpty();
        const acq125 = await acquire((info) => info.units >= 3, { label: "ROW-125" });
        if (!acq125.ok) {
          failRow("125", "按住 E 500ms 一次性全部拿走", `前置未满足: 候选池无「>=3 件」容器（tried=${JSON.stringify(acq125.tried).slice(0, 240)}）`);
        } else {
          const before = acq125.state;
          const bagBefore = bagUnitsOf(before);
          const boxBefore = boxUnits(before.box);
          let w = { ok: false, state: before };
          for (let attemptHold = 0; attemptHold < 2 && !w.ok; attemptHold += 1) {
            await page.bringToFront().catch(() => undefined);
            await holdE(page, 500);
            w = await waitFor(page, (s) => (!s?.box || s.box.key !== acq125.key || boxUnits(s.box) === 0) && bagUnitsOf(s) > bagBefore, { timeoutMs: 5_000, pollMs: 120 });
          }
          await page.waitForTimeout(600);
          const after = (await readState()) ?? w.state;
          const bagDelta = bagUnitsOf(after) - bagBefore;
          const boxLeft = after?.box && after.box.key === acq125.key ? boxUnits(after.box) : 0;
          await shot(page, testInfo, "125-hold500.png", "ROW-125 按住 E 500ms 后");
          await closeLootIfOpen(page).catch(() => undefined);
          const ok125 = w.ok && bagDelta === boxBefore && boxLeft === 0 && conserve(before, after);
          execRow("125", "按住 E 500ms 一次性全部拿走", ok125, {
            id: acq125.id, key: acq125.key, units: boxBefore, holdMs: 500, bagDelta, boxLeft, conserveOk: conserve(before, after),
            takeBtn: after?.ui?.takeBtn ?? null, toast: after?.ui?.toast ?? null,
          }, `容器=${acq125.id} 件数=${boxBefore} 按住 E 500ms 背包净增=${bagDelta} 件（应=${boxBefore}） 容器剩=${boxLeft} 件 长按不重复触发=${bagDelta === boxBefore ? "是" : "否"} 守恒=${conserve(before, after) ? "是" : "否"}`);
        }
      }

      // ---------- D2 ROW-122 先拿一件再全部拿走 ----------
      {
        await resetBagEmpty();
        const acq122 = await acquire((info) => info.units >= 2 && info.slotsFilled >= 1, { label: "ROW-122" });
        if (!acq122.ok) {
          failRow("122", "先拿一件再全部拿走", `前置未满足: 候选池无「>=2 件」容器（tried=${JSON.stringify(acq122.tried).slice(0, 240)}）`);
        } else {
          const before = acq122.state;
          const bagBefore = bagUnitsOf(before);
          const boxBefore = boxUnits(before.box);
          const pick = pickSlot(before, {});
          const take122 = await takeOneSlot(pick.slot, { key: acq122.key });
          const st1 = take122.state ?? (await readState());
          const delta1 = bagUnitsOf(st1) - bagBefore;
          const panelStillOpen = Boolean(st1?.ui?.lootOpen) && (await panelOpen(page));
          const boxAfter1 = st1?.box ? boxUnits(st1.box) : 0;
          await shot(page, testInfo, "122-take-one.png", "ROW-122 先拿 1 件（面板仍开）");
          const ta122 = await takeAllByButton(acq122.key);
          const click = ta122.click;
          const emptied = ta122.emptied;
          const after = emptied.state ?? (await readState());
          const boxAfterAll = after?.box && after.box.key === acq122.key ? boxUnits(after.box) : 0;
          const bagDelta = bagUnitsOf(after) - bagBefore;
          await shot(page, testInfo, "122-after-all.png", "ROW-122 全部拿走（容器空）");
          await closeLootIfOpen(page).catch(() => undefined);
          const ok122 = delta1 >= 1 && panelStillOpen && boxAfter1 === boxBefore - delta1 && (click.ok || emptied.ok)
            && boxAfterAll === 0 && bagDelta === boxBefore && conserve(before, after);
          execRow("122", "先拿一件再全部拿走", ok122, {
            id: acq122.id, key: acq122.key, units: boxBefore, takenSlot: pick.slot, delta1, panelStillOpen, clickOk: click.ok,
            emptied: emptied.ok, boxAfter1, boxAfterAll, bagDelta, conserveOk: conserve(before, after),
          }, `容器=${acq122.id} 件数=${boxBefore} 先取槽=${pick.slot}（+${delta1} 件）面板仍开=${panelStillOpen ? "是" : "否"} 容器剩=${boxAfter1} 件 全部拿走=${emptied.ok || click.ok ? "是" : "否"} 背包净增=${bagDelta} 件 守恒=${conserve(before, after) ? "是" : "否"}`);
        }
      }

      // ---------- D3 ROW-124 按住 E 600ms 触发全部拿走 ----------
      {
        await resetBagEmpty();
        const acq124 = await acquire((info) => info.units >= 3, { label: "ROW-124" });
        if (!acq124.ok) {
          failRow("124", "按住 E 600ms 触发全部拿走", `前置未满足: 候选池无「>=3 件」容器（tried=${JSON.stringify(acq124.tried).slice(0, 240)}）`);
        } else {
          const before = acq124.state;
          const bagBefore = bagUnitsOf(before);
          const boxBefore = boxUnits(before.box);
          let w = { ok: false, state: before };
          for (let attemptHold = 0; attemptHold < 2 && !w.ok; attemptHold += 1) {
            await page.bringToFront().catch(() => undefined);
            await holdE(page, 600);
            w = await waitFor(page, (s) => (!s?.box || s.box.key !== acq124.key || boxUnits(s.box) === 0) && bagUnitsOf(s) > bagBefore, { timeoutMs: 5_000, pollMs: 120 });
          }
          await page.waitForTimeout(600);
          const after = (await readState()) ?? w.state;
          const bagDelta = bagUnitsOf(after) - bagBefore;
          const boxLeft = after?.box && after.box.key === acq124.key ? boxUnits(after.box) : 0;
          await shot(page, testInfo, "124-hold600.png", "ROW-124 按住 E 600ms 后");
          await closeLootIfOpen(page).catch(() => undefined);
          const ok124 = w.ok && bagDelta === boxBefore && boxLeft === 0 && conserve(before, after);
          execRow("124", "按住 E 600ms 触发全部拿走", ok124, {
            id: acq124.id, key: acq124.key, units: boxBefore, holdMs: 600, bagDelta, boxLeft, conserveOk: conserve(before, after),
          }, `容器=${acq124.id} 件数=${boxBefore} 按住 E 600ms 触发全部拿走 背包净增=${bagDelta} 件 容器剩=${boxLeft} 件 守恒=${conserve(before, after) ? "是" : "否"}`);
        }
      }

      // ---------- E1 ROW-132 容器全部物品全部拿走（按实际件数 N） ----------
      {
        await resetBagEmpty();
        let acq132 = null;
        const poolBest = revealedPool.slice().sort((a, b) => b.units - a.units)[0] ?? null;
        if (poolBest && poolBest.units >= 2) {
          const want = (info) => info.units === poolBest.units && info.slotsFilled >= 1;
          acq132 = await acquire(want, { label: "ROW-132", maxProbes: 1 });
        }
        if (!acq132?.ok) {
          acq132 = await acquire((info) => info.units >= 2 && info.slotsFilled >= 1, { label: "ROW-132" });
        }
        if (!acq132.ok) {
          failRow("132", "容器全部物品全部拿走（实际件数 N）", `前置未满足: 候选池无「>=2 件」容器（tried=${JSON.stringify(acq132.tried).slice(0, 240)}）`);
        } else {
          const before = acq132.state;
          const bagBefore = bagUnitsOf(before);
          const boxBefore = boxUnits(before.box);
          const slotsBefore = boxSlotsFilled(before.box);
          await shot(page, testInfo, "132-before.png", "ROW-132 揭示完成（整柜待拿）");
          const ta132 = await takeAllByButton(acq132.key);
          const click = ta132.click;
          const emptied = ta132.emptied;
          const after = emptied.state ?? (await readState());
          const boxAfter = after?.box && after.box.key === acq132.key ? boxUnits(after.box) : 0;
          const bagDelta = bagUnitsOf(after) - bagBefore;
          await shot(page, testInfo, "132-after.png", "ROW-132 整柜全部拿走（容器空）");
          await closeLootIfOpen(page).catch(() => undefined);
          const ok132 = Number(before.box?.pending ?? -1) === 0 && boxBefore >= 2 && click.ok && emptied.ok
            && boxAfter === 0 && bagDelta === boxBefore && conserve(before, after);
          execRow("132", "容器全部物品全部拿走（实际件数 N）", ok132, {
            id: acq132.id, key: acq132.key, units: boxBefore, slotsBefore, clickOk: click.ok, emptied: emptied.ok, boxAfter, bagDelta,
            conserveOk: conserve(before, after),
          }, `容器=${acq132.id} 实际件数=${boxBefore} 槽=${slotsBefore} 揭示完整=${Number(before.box?.pending ?? -1) === 0 ? "是" : "否"} 全部拿走=${emptied.ok || click.ok ? "是" : "否"} 背包净增=${bagDelta} 件 容器剩=${boxAfter} 件 守恒=${conserve(before, after) ? "是" : "否"}`);
        }
      }
    }

    // ====================================================================
    // Z 收尾：真实战利品清理 + 证据 + 断言
    // ====================================================================
    await closeLootIfOpen(page).catch(() => undefined);
    const cleanup = { dropped: [], cashDrop: null, fallback: null, emptyAfterDrop: false, emptyAfter: false, remaining: null, cashLeft: null };
    try {
      const invNow = await readInvCounts(page);
      const idsNow = Object.keys(invNow).filter((id) => (invNow[id] ?? 0) > 0);
      const stPreClean = await readState();
      const cashNow = Number(stPreClean?.bag?.cash ?? 0);
      if (idsNow.length || cashNow > 0) {
        await moveToIsolatedSpot(page).catch(() => undefined);
        if (cashNow > 0) cleanup.cashDrop = await dropCashViaProduct(page);
        for (const id of idsNow) {
          const r = await discardItemByCommand(page, id, { count: invNow[id] }).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 80) }));
          cleanup.dropped.push({ id, want: invNow[id], ok: r?.ok !== false, left: r?.left ?? null });
        }
      }
      let stClean = await readState();
      if (Number(stClean?.bag?.cash ?? 0) > 0) cleanup.cashDrop = await dropCashViaProduct(page);
      stClean = await readState();
      cleanup.emptyAfterDrop = Boolean(emptyBag(stClean));
      if (!cleanup.emptyAfterDrop) {
        const clr = await gmRemoveItem(page, { clearAll: true });
        await waitFor(page, (s) => emptyBag(s), { timeoutMs: 8_000, pollMs: 150 });
        stClean = await readState();
        if (Number(stClean?.bag?.cash ?? 0) > 0) cleanup.cashDrop = await dropCashViaProduct(page);
        cleanup.fallback = { ok: Boolean(clr?.ok), error: clr?.error ?? null };
        stClean = await readState();
      }
      cleanup.emptyAfter = Boolean(emptyBag(stClean));
      cleanup.remaining = counts(stClean?.bag?.slots ?? {});
      cleanup.cashLeft = stClean?.bag?.cash ?? null;
      await shot(page, testInfo, "z-cleanup-after.png", "真实战利品清理后（空包）");
    } catch (err) {
      cleanup.error = String(err?.message ?? err).slice(0, 160);
      cleanup.emptyAfter = Boolean(emptyBag(await readState().catch(() => null)));
    }
    let godRestore = null;
    if (godGuard) {
      godRestore = await restoreGodGuard(page, godGuard);
      godGuard = null;
      testInfo.annotations.push({ type: "text-check", description: `state-normalize: 按基线恢复锁血（${godRestore.ok ? "ok" : "失败"}；before=${godRestore.before} after=${godRestore.after} method=${godRestore.action}）` });
    }
    addStep(testInfo, "Z1 真实战利品清理", cleanup.emptyAfter ? "passed" : "failed",
      `丢弃=${cleanup.dropped.length} 种（ok=${cleanup.dropped.filter((d) => d.ok).length}） 现金丢弃=${cleanup.cashDrop ? `${cleanup.cashDrop.ok ? "ok" : cleanup.cashDrop.err ?? "fail"}(${cleanup.cashDrop.dropped} 元)` : "无"} 空包=${cleanup.emptyAfterDrop ? "丢弃后即空" : cleanup.fallback ? `GM 兜底(${cleanup.fallback.ok ? "ok" : cleanup.fallback.error ?? "fail"})` : "否"} 最终空包=${cleanup.emptyAfter ? "是" : "否"} 残留=${JSON.stringify(cleanup.remaining)} 现金=${cleanup.cashLeft ?? "?"}`);

    // ---------- 证据完整性 + 汇总 ----------
    const executed = ROW_IDS.filter((id) => rows[id]?.executed);
    const skipped = ROW_IDS.filter((id) => rows[id] && !rows[id].executed);
    const badShots = shots.filter((s) => !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z2 证据截图完整性", badShots.length ? "failed" : "passed", `共 ${shots.length} 张截图；已执行行=${executed.length} 未执行行=${skipped.length}`);
    await testInfo.attach("ROW-122-134-summary", {
      body: JSON.stringify({
        baselineBefore, gm: { hasRemoveItem, g1: { ...g1, clearError: g1.clearError ?? null }, g4 },
        rows, skipped, cleanup, godRestore, residuals: revealedPool.map((p) => ({ id: p.id, units: p.units })),
        shots: shots.map((s) => ({ name: s.name, size: s.size })),
      }, null, 2),
      contentType: "application/json",
    });
    saveResult(testInfo);

    expect(badShots.map((s) => s.name), "截图缺失或过小").toEqual([]);
    // [零 skip] 十三行未全部执行时由下方硬断言判失败，行级缺口不落地为跳过用例
    expect(skipped, `十三行业务均应真实执行（零 skip 零容忍，未执行=${JSON.stringify(skipped.map((id) => ({ id, reason: rows[id]?.reason }))).slice(0, 400)}）`).toEqual([]);
    // 行级缺口已由 failRow 记 failed 步骤与 rows.status=failed，末尾硬断言判失败，不再以 skip 落地

    // ---------- 硬断言（按行分组；未执行行已记 failed，末尾守卫先判失败） ----------
    if (rows["123"]?.executed) {
      expect(rows["123"].scanSeen, `ROW-123 应观测到搜索读条/逐件揭示状态（scan 采样或 DOM 读条）`).toBe(true); // A1
      expect(rows["123"].pendingZero, `ROW-123 揭示应完成（pending=0）`).toBe(true); // A2
      expect(rows["123"].intermediates, `ROW-123 应逐件揭示（存在中间态；maxPending=${rows["123"].maxPending}）`).toBeGreaterThan(0); // A3
      expect(rows["123"].finalVisible, `ROW-123 揭示可见槽数应等于初始槽数（initialTotal=${rows["123"].initialTotal}）`).toBe(rows["123"].initialTotal); // A4
    }
    if (rows["126"]?.executed) {
      expect(rows["126"].movedOk, `ROW-126 应能离开交互距离（距离=${rows["126"].leftDist ?? "?"} 米）`).toBe(true); // A5
      expect(rows["126"].closedAfterLeave, `ROW-126 离开后容器面板应自动关闭`).toBe(true); // A6
      expect(rows["126"].bagUnchanged, `ROW-126 离开期间背包与现金应不变`).toBe(true); // A7
      expect(rows["126"].reopenKey, `ROW-126 重开应回到同一容器`).toBe(rows["126"].key); // A8
      expect(rows["126"].finalPending, `ROW-126 重开后揭示应完成（pending=0）`).toBe(0); // A9
      expect(rows["126"].finalVisible, `ROW-126 重开揭示可见槽数应等于初始总槽数（已揭示+未揭示=${rows["126"].initialTotal}）`).toBe(rows["126"].initialTotal); // A10
      expect(rows["126"].slotsMatchExpected, `ROW-126 可见槽位集合应与初始已揭示槽∪初始隐藏槽一致（无重复/无丢失）`).toBe(true); // A11
    }
    if (rows["127"]?.executed) {
      expect(rows["127"].closedAfterEsc, `ROW-127 Esc 后容器面板应关闭`).toBe(true); // A12
      expect(rows["127"].bagUnchanged, `ROW-127 Esc 期间背包与现金应不变`).toBe(true); // A13
      expect(rows["127"].reopenKey, `ROW-127 重开应回到同一容器`).toBe(rows["127"].key); // A14
      expect(rows["127"].finalPendingZero, `ROW-127 重开后揭示应完成（pending=0）`).toBe(true); // A15
      expect(rows["127"].finalVisible, `ROW-127 重开揭示可见槽数应等于初始总槽数（已揭示+未揭示=${rows["127"].initialTotal}）`).toBe(rows["127"].initialTotal); // A16
      expect(rows["127"].slotsMatchExpected, `ROW-127 可见槽位集合应与初始已揭示槽∪初始隐藏槽一致（无重复/无丢失）`).toBe(true); // A17
    }
    if (rows["133"]?.executed) {
      expect(rows["133"].beforeEmpty, `ROW-133 前置应为空包`).toBe(true); // A18
      expect(rows["133"].clickOk, `ROW-133 应能点击「全部拿走」按钮（disabled=${rows["133"].clickDisabled}）`).toBe(true); // A19
      expect(rows["133"].boxAfterLeft, `ROW-133 全部拿走后容器应为空（剩余件数=${rows["133"].boxAfterLeft}）`).toBe(0); // A20
      expect(rows["133"].bagAfter, `ROW-133 背包应按容器件数增加（盒内件数=${rows["133"].boxBefore}）`).toBe(rows["133"].boxBefore); // A21
      expect(rows["133"].conserveOk, `ROW-133 背包+容器+现金应守恒`).toBe(true); // A22
    }
    if (rows["131"]?.executed) {
      expect(rows["131"].units, `ROW-131 前置容器应为 1 件`).toBe(1); // A23
      expect(rows["131"].delta, `ROW-131 应取出 1 件进包`).toBe(1); // A24
      expect(rows["131"].boxAfter, `ROW-131 容器应清空`).toBe(0); // A25
      expect(rows["131"].conserveOk, `ROW-131 背包+容器+现金应守恒`).toBe(true); // A26
    }
    if (rows["134"]?.executed) {
      expect(rows["134"].closedAfterEsc, `ROW-134 取 1 件后按 Esc 应关闭面板`).toBe(true); // A27
      expect(rows["134"].reopenKey, `ROW-134 重开应回到同一容器`).toBe(rows["134"].key); // A28
      expect(rows["134"].slotGone, `ROW-134 已拿走的槽位不应再出现`).toBe(true); // A29
      expect(rows["134"].boxAfterReopen, `ROW-134 重开后容器剩余件数应为原数-取走数`).toBe(rows["134"].units - rows["134"].delta1); // A30
      expect(rows["134"].bagDeltaAfterReopen, `ROW-134 背包净增应等于取走数（无重复给货）`).toBe(rows["134"].delta1); // A31
      expect(rows["134"].conserveOk, `ROW-134 背包+容器+现金应守恒`).toBe(true); // A32
    }
    if (rows["128"]?.executed) {
      expect(rows["128"].closedAfterEsc, `ROW-128 关闭后容器面板应关闭`).toBe(true); // A33
      expect(rows["128"].reopenKey, `ROW-128 重开应回到同一容器`).toBe(rows["128"].key); // A34
      expect(rows["128"].takenGone, `ROW-128 已拿走的 2 件不应再出现`).toBe(true); // A35
      expect(rows["128"].boxAfterReopen, `ROW-128 重开后容器剩余件数应为原数-已拿数`).toBe(rows["128"].units - rows["128"].delta); // A36
      expect(rows["128"].bagDelta, `ROW-128 背包净增应等于已拿数`).toBe(rows["128"].delta); // A37
      expect(rows["128"].conserveOk, `ROW-128 背包+容器+现金应守恒`).toBe(true); // A38
    }
    if (rows["125"]?.executed) {
      expect(rows["125"].bagDelta, `ROW-125 按住 E 500ms 背包净增应等于容器件数（不重复发放）`).toBe(rows["125"].units); // A39
      expect(rows["125"].boxLeft, `ROW-125 全部拿走后容器应为空`).toBe(0); // A40
      expect(rows["125"].conserveOk, `ROW-125 背包+容器+现金应守恒`).toBe(true); // A41
    }
    if (rows["122"]?.executed) {
      expect(rows["122"].delta1, `ROW-122 先拿 1 件后背包应至少 +1`).toBeGreaterThan(0); // A42
      expect(rows["122"].panelStillOpen, `ROW-122 先拿 1 件后容器面板应仍打开`).toBe(true); // A43
      expect(rows["122"].boxAfter1, `ROW-122 先拿 1 件后容器应减少对应件数`).toBe(rows["122"].units - rows["122"].delta1); // A44
      expect(rows["122"].boxAfterAll, `ROW-122 全部拿走后容器应为空`).toBe(0); // A45
      expect(rows["122"].bagDelta, `ROW-122 背包净增应等于原容器件数`).toBe(rows["122"].units); // A46
      expect(rows["122"].conserveOk, `ROW-122 背包+容器+现金应守恒`).toBe(true); // A47
    }
    if (rows["124"]?.executed) {
      expect(rows["124"].bagDelta, `ROW-124 按住 E 600ms 背包净增应等于容器件数`).toBe(rows["124"].units); // A48
      expect(rows["124"].boxLeft, `ROW-124 全部拿走后容器应为空`).toBe(0); // A49
      expect(rows["124"].conserveOk, `ROW-124 背包+容器+现金应守恒`).toBe(true); // A50
    }
    if (rows["132"]?.executed) {
      expect(rows["132"].emptied || rows["132"].clickOk, `ROW-132 应触发全部拿走`).toBe(true); // A51
      expect(rows["132"].boxAfter, `ROW-132 全部拿走后容器应为空（实际件数=${rows["132"].units}）`).toBe(0); // A52
      expect(rows["132"].bagDelta, `ROW-132 背包净增应等于实际件数 N`).toBe(rows["132"].units); // A53
      expect(rows["132"].conserveOk, `ROW-132 背包+容器+现金应守恒`).toBe(true); // A54
    }
    if (rows["130"]?.executed) {
      expect(rows["130"].freeBefore, `ROW-130 采前置应只剩 1 格空位`).toBe(1); // A55
      expect(rows["130"].delta1, `ROW-130 第 1 件应进包`).toBeGreaterThan(0); // A56
      expect(rows["130"].freeAfter1, `ROW-130 第 1 件后背包应满（空位 0）`).toBe(0); // A57
      expect(rows["130"].bagStable, `ROW-130 第 2 件被拒后背包件数应不变`).toBe(true); // A58
      expect(rows["130"].boxStable, `ROW-130 第 2 件被拒后容器剩余件数应不变`).toBe(true); // A59
      expect(rows["130"].leftUnits, `ROW-130 容器应仍剩 1 件`).toBeGreaterThan(0); // A60
      expect(rows["130"].conserveOk, `ROW-130 背包+容器+现金应守恒`).toBe(true); // A61
    }
    if (rows["129"]?.executed) {
      expect(rows["129"].freeBefore, `ROW-129 采前置应只剩 1 格空位`).toBe(1); // A62
      expect(rows["129"].freeAfter1, `ROW-129 拿 1 件后背包应满（空位 0）`).toBe(0); // A63
      expect(rows["129"].bagStable, `ROW-129 后续取用被拒后背包件数应不变`).toBe(true); // A64
      expect(rows["129"].boxStable, `ROW-129 后续取用被拒后容器剩余件数应不变`).toBe(true); // A65
      expect(rows["129"].leftUnits, `ROW-129 容器应仍剩剩余物品（>=2 件）`).toBeGreaterThanOrEqual(2); // A66
      expect(rows["129"].conserveOk, `ROW-129 背包+容器+现金应守恒`).toBe(true); // A67
    }
    if (rows["130"]?.executed || rows["129"]?.executed) {
      expect(g4.ok && g4.empty && g4.residualTotal === 0, `GM 清理回读应确认空包且无残留（ok=${g4.ok} empty=${g4.empty} 残留=${g4.residualTotal}）`).toBe(true); // A68
    }
    expect(cleanup.emptyAfter, `链尾清理后背包应为空包（残留=${JSON.stringify(cleanup.remaining)}）`).toBe(true); // A69
    expect(realGate, `GM 清理闸门应通过（否则真实搜刮组不应执行/断言）`).toBe(true); // A70
  });
});
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
