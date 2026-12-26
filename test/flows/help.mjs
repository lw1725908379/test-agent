/**
 * help：flow 能力目录（self-describing catalog），供后续 batch / agent 查「已有什么可复用接口」。
 *
 * 目的（对应 rn-spec-batch-upgrade 的 S1/S3/S12/S13 与成熟做法）：
 *   - 把「状态读取 / 输入 / GM / 轮询 / 证据」收敛到 flow，spec 只消费字段，减少重复实现与维护成本；
 *   - 新 batch 先查本目录再写代码，避免复制旧 spec 里的选择器与轮询；
 *   - `verifyFlowHelp()` 可在 CI/自检时校验目录与真实导出是否漂移，防止文档过期。
 *
 * 用法（从本模块取以下导出）：
 *   - `describeFlow("readCombatState")`：查某个导出的用途/返回/注意事项；
 *   - `listFlowHelp(kind)` / `flowHelpText()`：按类型列出或导出可读文本；
 *   - `await verifyFlowHelp()`：校验目录与真实导出是否一致（返回 { ok, mismatches }）。
 */

/** @typedef {{ module: string, kind: "precondition"|"state"|"input"|"gm"|"poll"|"ui"|"evidence", summary: string, exports: string[], notes?: string }} FlowHelpEntry */

/** @type {readonly FlowHelpEntry[]} */
export const FLOW_HELP = Object.freeze([
  {
    module: "./env-init.mjs",
    kind: "precondition",
    summary: "统一前置入口：session/bundle → pre-join →（可选）gm.guide.reset → enterScene(travel.go) → onFoot。",
    exports: ["initTestEnv"],
    notes: "spec 禁止手写登录/切图/TP；失败按 data-precondition(scene) skip。",
  },
  {
    module: "./guard.mjs",
    kind: "input",
    summary: "唯一输入出口：地图门禁 + pending 清零 + 松键 + 清遮挡 + 输入活性。",
    exports: ["act", "guardPrecheck", "guardMapGate", "guardInputGate", "releaseAllKeys", "resetGuardStats", "getGuardStats"],
    notes: "非移动按键传 aliveProbe:false；加载期禁止发输入。",
  },
  {
    module: "./pending.mjs",
    kind: "precondition",
    summary: "共享 pending 心跳守护：loading-screen + downstream.loading + pendingH + 载入失败告警全清。",
    exports: ["waitPendingClear"],
    notes: "载入失败立即返回，按 data-precondition skip，不在坏页上继续。",
  },
  {
    module: "./poll.mjs",
    kind: "poll",
    summary: "统一轮询（产品状态驱动）：命中返回 ok:true，超时返回 ok:false + last 样本，不抛异常。",
    exports: ["pollUntil"],
    notes: "read() 必须只读；谓词判原始字段；禁止固定 sleep 当就绪判据。",
  },
  {
    module: "./combat.mjs",
    kind: "state",
    summary: "G1 枪械/伤害/倒地/死亡重生：状态快照、武器字典、键位解析、开火/换弹/瞄准/放弃输入、gmPlayerState。",
    exports: [
      "readCombatState", "readDownedState", "waitForCombatState", "describeCombatState",
      "resolveWeaponDef", "ammoIdOf", "G1_WEAPONS",
      "readKeymap", "resolveActionKey", "KEY_DEFAULTS",
      "ensurePointerLock", "fireOnce", "holdFire", "aim", "pressActionKey", "giveUpDowned",
      "ensureAmmoReserve", "gmPlayerState",
    ],
    notes: "输入 helper 假定已过 guard 的 act()；联机 player 为同步副本，最终判据用服务端权威回执。",
  },
  {
    module: "./gm.mjs",
    kind: "gm",
    summary: "GM setup/恢复统一入口（联机走 g.backend.gm.*）。",
    exports: [
      "gmAvailable", "gmProbe", "gmCapabilities", "gmCall",
      "gmIdentity", "gmSetWanted", "gmSelfDamage", "gmHeal",
      "gmGiveItem", "gmGiveItemWithClaim", "gmGiveItemsWithClaim", "gmRemoveItem",
      "gmReadInvCount", "gmEnsureItemCount", "gmCleanupItemToBaseline", "gmReadGodState",
      "gmEquipWeapon", "gmWeaponState", "gmEnsureWeapon", "gmRemoveWeapon",
      "gmSpawnVehicle", "gmGrantFurniture", "gmGrantSupply", "gmTeleport", "gmSetSex",
      "gmToggleGod", "gmSpawnBots", "gmClearBots", "gmSetMiamiPopulation",
      "gmSetAiStrength", "gmSetInfiniteAmmo", "gmRunCommand", "gmAdmin",
      "gmResetStory", "gmResetLocalProgress",
    ],
    notes: "GM 只做 setup/恢复；禁止 GM 发物品/钱/车（除职责或明确授权）；落点校验走 tpToPoint。gmToggleGod 是翻转语义，红名/刷敌长流程优先用 god-guard.mjs 的显式守卫并在 finally 恢复。",
  },
  {
    module: "./god-guard.mjs",
    kind: "precondition",
    summary: "红名/刷敌/特区清场非 HP 校验场景统一锁血守卫：严格读基线 → 显式 heal.god 写入（失败回退 toggleGod）→ 回读确认 → finally 按基线恢复。",
    exports: ["readGodGuardState", "setGodGuardState", "beginGodGuard", "restoreGodGuard", "withGodGuard"],
    notes: "校验玩家 HP/护甲/受击/倒地/死亡/重生的用例禁止启用；非 HP 校验的红名/刷敌/城市长流程在建立红名前 beginGodGuard，并在 finally/afterEach 调用 restoreGodGuard(page, guard)。",
  },
  {
    module: "./gm-extra.mjs",
    kind: "gm",
    summary: "GM 完整封装层：sim / economy / estate / coins / years 通用通道 + 具名封装（时钟、穿墙、AI 调参/控制、玩家调试开关、突袭、清涂鸦、角色状态）+ 只读能力矩阵与调试开关回读。",
    exports: [
      "GM_SIM_COMMANDS", "GM_ECONOMY_COMMANDS", "GM_ESTATE_ACTIONS",
      "gmSim", "gmEconomy", "gmEstate", "gmCoins", "gmYears",
      "gmPlayerState", "gmSetClock", "gmNoclip", "gmAiTune", "gmAiControl",
      "gmPlayerFlags", "gmTriggerRaid", "gmClearSpray",
      "readPlayerDebugFlags", "gmCapabilityMatrix",
    ],
    notes: "写操作 ok 只代表管理端点受理，必须回读产品状态；kit/heist/raidkit/max_gear 需展开为 items；set_clock 仅小时级；free_building/infinite_ammo/god 会污染判定，用后归一。",
  },
  {
    module: "./input.mjs",
    kind: "input",
    summary: "动作状态读取、遮挡读取/清理、指针锁、按键按住、输入活性与视角兜底。",
    exports: ["readActionState", "assertActionStateShape", "holdKey", "readOcclusion", "clearOcclusion", "acquirePointerLock", "probeInputAlive", "lookByArrowKeys", "ensureArmedByGm"],
    notes: "指针锁要求页面在前；未锁鼠首击只请求锁不开火。",
  },
  {
    module: "./container.mjs",
    kind: "state",
    summary: "城市容器候选枚举、选择器集中处、按 E 与冷却读取。",
    exports: ["SEL", "listContainerCandidates", "pressE", "readCityCooldownState", "waitFor"],
    notes: "容器揭示/取走是一次性持久资源，必须 registryKey 预算与跑前读活。",
  },
  {
    module: "./loot-state.mjs",
    kind: "state",
    summary: "容器/背包状态读取与空位、件数统计（守恒判据来源）。",
    exports: ["readLootState", "freeMainCells", "countItems"],
    notes: "件数差守恒用按 id 计数，不要用 used 槽数。",
  },
  {
    module: "./mask.mjs",
    kind: "state",
    summary: "身份/面具/读条/HP/护甲/武器状态读取与身份恢复。",
    exports: ["readMaskState", "restoreIdentity"],
    notes: "改身份必须记录 → setup → 执行 → 恢复，并留 state-normalize 记录。",
  },
  {
    module: "./multi-option.mjs",
    kind: "ui",
    summary: "世界交互菜单模型/提示读取、滚轮选中、关闭容器面板。",
    exports: ["readMenuModel", "readMenuPrompt", "readWorldMenuState", "selectWorldActionByState", "wheelToIndex", "closeLootIfOpen"],
    notes: "选项/blocked/标题优先用 loc.menuOf；世界菜单选中/可见性优先读 __loop.input 产品状态，DOM 仅作兜底。",
  },
  {
    module: "./chat.mjs",
    kind: "ui",
    summary: "聊天面板原子能力：打开/读取/输入/关闭，双端解析带 via 与候选。",
    exports: ["CHAT_PANEL_SEL", "CHAT_INPUT_SEL", "readChatState", "openChat"],
    notes: "解析顺序 [data-panel=chat] → aria-label → 双端类名 → 结构兜底。",
  },
  {
    module: "./ui-semantics.mjs",
    kind: "ui",
    summary: "按语义识别模态与按钮（primary/danger/ghost/dismiss），安全关闭与白名单推进。",
    exports: ["readTopLayer", "hasDanger", "dismissSafe", "advanceNavigation"],
    notes: "破坏性按钮永不自动点；每次自动点击写审计。",
  },
  {
    module: "./ui-contract.mjs",
    kind: "ui",
    summary: "UI 契约解析：role + accessible name 优先，class 兜底，失败给候选快照与 L3 仲裁。",
    exports: ["UI_CONTRACTS", "resolveByContract", "safeCount", "safeText", "safeAttr", "safeState", "pickBest", "listCandidates"],
    notes: "读取先 count() 再取并带短超时，避免 locator 自动等待挂死轮询。",
  },
  {
    module: "./stand.mjs",
    kind: "state",
    summary: "交互物读取、站位解析、朝向对齐、可达性校验与提示轮询。",
    exports: ["readInteractable", "resolveStand", "faceTarget", "readInReach", "pollPrompt"],
    notes: "TP 落点与交互物保持 1.5~2m，不贴模、不入水。",
  },
  {
    module: "./travel.mjs",
    kind: "precondition",
    summary: "场景进出与州地图 URL 归一（服务端交接）。",
    exports: ["travelGo", "leaveScene", "waitLobbyReady", "mapUrlOf"],
    notes: "不要用 g.go 进场；州地图 UI 是独立验收点。",
  },
  {
    module: "./queue-probe.mjs",
    kind: "state",
    summary: "排队只读探针：共享 readQueueProbe / waitQueueProbe（2026-12-16 已清理各 WI 专属再导出壳，占位桩不再依赖探针）。",
    exports: ["readQueueProbe", "waitQueueProbe"],
    notes: "共享单模块保留给后续真实流程按需复用；禁止为单个 WI 建 2 行再导出 flow，禁止在 test.skip 后留不可达探针。",
  },
  {
    module: "./g1-dev-g1-01.mjs",
    kind: "state",
    summary: "ROW-236 专属：四把重点枪 GM setup（dp9 主手 + 其余三把发袋）、产品命令 player.moveEquipment 换装备、真实按 1/2 切枪、HUD 快捷栏显示名/弹匣/备弹快照、GM 归一。",
    exports: [
      "G1_01_WEAPONS",
      "saveG1Result",
      "addG1Step",
      "shotG1Evidence",
      "initG1WeaponCase",
      "readG1WeaponView",
      "equipWeaponToSlot",
      "holsterG1Weapon",
      "switchToWeaponSlot",
      "setupG1WeaponPrecondition",
      "cleanupG1WeaponCase",
    ],
    notes: "输入全部经 guard.act（非移动键 aliveProbe:false）；等待走 waitForCombatState；GM 仅建 CSV 前提（已取得四把枪/红名），finally cleanupG1WeaponCase 归一（产品补的 1 组 pistol_ammo_1 不回收，限制已写入 cleanup.limitations）。",
  },
  {
    module: "./g1-dev-g1-02.mjs",
    kind: "state",
    summary: "ROW-237 专属：两把重点枪主/副槽 GM setup 与产品 player.moveEquipment、真实按 1/2 切枪、HUD 快捷栏显示名/弹匣、站定开火与目标命中反馈快照、GM 归一。",
    exports: [
      "G1_02_WEAPONS",
      "saveG1Result",
      "addG1Step",
      "shotG1Evidence",
      "initG1WeaponCase",
      "setupG1WeaponPrecondition",
      "holsterG1Weapon",
      "switchToWeaponSlot",
      "readG1WeaponView",
      "readG1Targets",
      "spawnG1Target",
      "fireG1StandingOnce",
      "cleanupG1WeaponCase",
    ],
    notes: "输入全部经 guard.act（非移动键 aliveProbe:false）；等待走 waitForCombatState/pollUntil；GM 仅建 CSV 前提，finally cleanupG1WeaponCase 归一（产品补的 1 组 rifle_ammo_1 不回收，限制已写入 cleanup.limitations）。",
  },
  {
    module: "./g1-dev-g1-03.mjs",
    kind: "state",
    summary: "ROW-238 专属：蹲姿/位移点/附近交战目标快照，弹匣/备弹合计，换弹与开火轮询。",
    exports: [
      "activeGun",
      "magOf",
      "reserveOf",
      "ammoTotal",
      "readG1Local",
      "waitCrouched",
      "waitMag",
      "waitShotAdvanced",
      "waitReloadSettled",
      "describeShot",
      "resolveWeaponDef",
      "ammoIdOf",
    ],
    notes: "按键仍须经 guard.act()；isGmBot 是 WeakSet，目标用 loc.chars 非玩家。",
  },
  {
    module: "./g1-dev-g1-04.mjs",
    kind: "state",
    summary: "ROW-239 专属：扣弹到目标弹匣、读无备弹 toast、复用 238 弹匣/换弹轮询。",
    exports: [
      "drainMagTo",
      "readReloadToast",
      "magOf",
      "reserveOf",
      "ammoTotal",
      "waitShotAdvanced",
      "waitReloadSettled",
      "readG1Local",
    ],
    notes: "无改弹匣 GM；空仓用真实开火构造。toast 文案只 info。",
  },
  {
    module: "./g1-dev-g1-05.mjs",
    kind: "state",
    summary: "ROW-240 专属：刷车上下车、瞄准/越肩轮询、换弹开始等待。",
    exports: [
      "boardThenExit",
      "readAimView",
      "waitAimed",
      "waitShoulderFlip",
      "waitReloadStart",
      "VEHICLE_DEF",
    ],
    notes: "下车长按 F≥0.8s；越肩 KeyX 非 CSV 的 N。",
  },
  {
    module: "./g1-dev-g1-06.mjs",
    kind: "state",
    summary: "ROW-241 专属：lastShotT 保持不变轮询、相机模式切换。",
    exports: ["waitLastShotUnchanged", "waitCamModeChange", "readCamMode"],
    notes: "聊天焦点复用 chat.mjs；越肩 KeyX。",
  },
  {
    module: "./g1-dev-g1-07.mjs",
    kind: "state",
    summary: "ROW-242 专属：HP 升降轮询、hurt vignette、药品计数。",
    exports: ["MED_ID", "countItem", "waitHpChanged", "hurtVisible"],
    notes: "自伤 GM 仅 setup；药品走口袋 Digit3–6。",
  },
  {
    module: "./g1-dev-g1-08.mjs",
    kind: "state",
    summary: "ROW-243 专属：致命伤命运分类 downed/dead/cuffed。",
    exports: ["classifyFate", "gmPlayerState"],
    notes: "CSV 不预设 HP=1 必倒地；恢复用 gmPlayerState(normal)+gmHeal。",
  },
  {
    module: "./g1-dev-g1-09.mjs",
    kind: "state",
    summary: "ROW-244 专属：倒地前置/开阔点、GM 致命伤与倒地轮询、按 W 位移测量、crawlEnabled 等待、长按 F 放弃倒地、gmPlayerState(normal)+gmHeal 归一。",
    exports: [
      "G1_09_GIVE_UP_MS",
      "saveG1DownResult",
      "addG1DownStep",
      "shotG1DownEvidence",
      "initG1DownCase",
      "triggerG1Downed",
      "pressG1W",
      "waitG1CrawlEnabled",
      "giveUpG1Downed",
      "cleanupG1DownCase",
    ],
    notes: "按 W 的 act 必须 aliveProbe:false（门禁自带 W 探针会污染倒地瞬间无位移读数）；1 秒等待走 crawlEnabled 产品状态，不用固定 sleep；救援读条需第二账号，无 GM 能力，单账号项按 data-precondition 跳过。",
  },
  {
    module: "./g1-dev-g1-10.mjs",
    kind: "state",
    summary: "倒地/放弃死亡/ctl.respawn/背包计数。",
    exports: [
      "bleedoutTimeoutMs",
      "bagCount",
      "forceDowned",
      "giveUpToDead",
      "clickRespawn",
      "waitAlive",
      "readCombatState",
    ],
  },
  {
    module: "./g1-dev-g1-11.mjs",
    kind: "state",
    summary: "GM 切巡警、读 respawnImmuneUntil。",
    exports: ["ensurePolice", "readImmune", "waitImmuneLeft", "readCombatState"],
  },
  {
    module: "./g1-dev-g1-12.mjs",
    kind: "state",
    summary: "按 groundAt=water 找水并 TP。",
    exports: ["findWaterAndTp", "readCombatState"],
  },
  {
    module: "./g2-dev-g2-01.mjs",
    kind: "state",
    summary: "租车 holdDrive / 前进点积。",
    exports: [
      "RENTAL_ID",
      "holdDrive",
      "horizDist",
      "forwardDot",
      "waitForVehicleState",
      "readVehicleCaseState",
      "holdVehicleKey",
    ],
  },
  {
    module: "./g2-dev-g2-02.mjs",
    kind: "state",
    summary: "边界夹回、车尾开后备箱、bag→trunk 转移、页签；车尾站位按产品 trunkPoint、页签读 data-tab/aria-selected 结构状态。",
    exports: [
      "RENTAL_ID",
      "boardRental",
      "boardVehicleDef",
      "approachMapBorder",
      "findTrunkStand",
      "readTrunkPanelState",
      "openTrunkPanel",
      "clickTrunkTab",
      "readBagTrunk",
      "putBagItemToTrunk",
      "readTrunkHud",
    ],
  },
  {
    module: "./g2-dev-g2-03.mjs",
    kind: "state",
    summary: "ROW-253 专属：后备箱货物页签、产品 load/trunk.unload 货物存取、逐件转存实测容量边界、带乘客上下车循环、关面板归一；复用 g2-dev-g2-02 / vehicle-case。",
    exports: [
      "G2_03_CARGO_TAB",
      "RENTAL_ID",
      "saveG2Result",
      "addG2Step",
      "shotG2Evidence",
      "initG2TrunkCase",
      "openG2CargoTab",
      "readG2CargoState",
      "loadG2Cargo",
      "unloadG2Cargo",
      "probeG2TrunkCapacity",
      "runG2PassengerCycle",
      "cleanupG2TrunkCase",
    ],
    notes: "无 GM 发货物/生成乘客/清空后备箱能力（cutting_give_cargo 不在远程 runCommand 白名单）；缺前置按 data-precondition 跳过并记首因。容量只记录 trunkSlots.length 实际值，不预设固定 N；产品命令 player.transfer/trunk.unload 作交互桥并回读状态。",
  },
  {
    module: "./g2-dev-g2-04.mjs",
    kind: "input",
    summary: "电台 BracketRight、警笛 KeyQ。",
    exports: ["cycleRadio", "tapSiren", "readVehicleCaseState", "pressVehicleKey"],
  },
  {
    module: "./g2-dev-g2-05.mjs",
    kind: "state",
    summary: "巡逻车 id=patrol；从产品状态+仪表盘结构锚点读车辆 HUD 名称。",
    exports: ["PATROL_ID", "readVehicleHud"],
  },
  {
    module: "./g2-dev-g2-06.mjs",
    kind: "state",
    summary: "部件开关、射击快照、车头站位开火。",
    exports: [
      "readPanelDamageSwitches",
      "switchesClosed",
      "snapshotParts",
      "standInFrontOfVehicle",
      "ensureRentalForShoot",
      "prepShooter",
      "fireN",
    ],
  },
  {
    module: "./g2-dev-g2-07.mjs",
    kind: "state",
    summary: "再导出 g2-06 射击快照。",
    exports: ["snapshotParts", "fireN", "standInFrontOfVehicle", "switchesClosed", "readPanelDamageSwitches"],
  },
  {
    module: "./g2-dev-g2-08.mjs",
    kind: "state",
    summary: "四轮/缺口/碰撞后再射，再导出 g2-06。",
    exports: ["snapshotParts", "fireN", "standInFrontOfVehicle", "switchesClosed", "readPanelDamageSwitches"],
  },
  {
    module: "./g2-dev-g2-09.mjs",
    kind: "state",
    summary: "车壳附近 HP、车库列表、economy.recallVehicle。",
    exports: ["snapshotParts", "fireN", "standInFrontOfVehicle", "nearbyCharHp", "readGarage", "recallByUid"],
  },
  {
    module: "./g2-dev-g2-10.mjs",
    kind: "state",
    summary: "CSV→产品车型映射与名称/模型/上下车位。",
    exports: ["CSV_VEHICLE_MAP", "inspectVehicleDef", "readBoardSides"],
  },
  {
    module: "./g2-dev-g2-11.mjs",
    kind: "state",
    summary: "solano/van/blaze 映射。",
    exports: ["CSV_VEHICLE_MAP", "inspectVehicleDef", "G2_11_IDS"],
  },
  {
    module: "./g2-dev-g2-12.mjs",
    kind: "state",
    summary: "巡逻车映射、侧倾/镜头采样。",
    exports: ["CSV_VEHICLE_MAP", "inspectVehicleDef", "readRollCam"],
  },
  {
    module: "./g2-dev-g2-13.mjs",
    kind: "state",
    summary: "高速镜头 CHASE_CAM 与侧倾记录。",
    exports: ["readRollCam", "CHASE_NOTE"],
  },
  {
    module: "./g2-dev-g2-14.mjs",
    kind: "state",
    summary: "90°/乘员/被撞回正，再导出 readRollCam。",
    exports: ["readRollCam"],
  },
  {
    module: "./g2-dev-g2-15.mjs",
    kind: "state",
    summary: "黑市载具节点 economy.research / economy.buy；节点价格/等级从产品 tree.ts 查询。",
    exports: ["L1_VEHICLE_NODE", "readVehicleTreeNode", "readTreeVehicle", "researchNode", "tryBuyVehicle"],
  },
  {
    module: "./g2-dev-g2-16.mjs",
    kind: "state",
    summary: "TREE 缺 rental；valkyra 在树。",
    exports: ["readTreeVehicle", "tryBuyVehicle", "TREE_ABSENT", "TREE_PRESENT_CSV_DENIED", "treeHas"],
  },
  {
    "module": "./b01-dev-b01-05.mjs",
    "kind": "state",
    "summary": "ROW-171 大地图只读能力：地图面板/筛选/标点/缩放状态读取、M 键开图、图例侧栏展开、按类型筛隐藏、滚轮缩放到端点、缩放滑杆设置、Esc 关图、本机看图偏好读写恢复。",
    "exports": [
      "MAP_FILTER_IDS",
      "MAP_PREFS_KEY",
      "MAP_SEL",
      "readMapState",
      "readMapPrefsRaw",
      "restoreMapPrefsRaw",
      "openMapByKey",
      "ensureMapRail",
      "setFilterHidden",
      "wheelZoomToEnd",
      "setZoomNorm",
      "closeMapByKey",
      "pickFilterSummary"
    ],
    "notes": "面板打开后的 UI 操作不走 guard.act（clearOcclusion 会关闭面板）；开图 M 键经 guard.act(aliveProbe:false, allowPromptMenu:true)；等待全部 pollUntil。"
  },
  {
    "module": "./b01-dev-b01-06.mjs",
    "kind": "state",
    "summary": "ROW-172 设置控制页键位只读能力：键位表/键帽/覆盖/loc.player.crouched/HUD 字幕读取，U 开设置并切控制页、改键捕获、撤销捕获、冲突确认重置、全部恢复默认、蹲下按键观察、关设置、按基线 UI 恢复键位。",
    "exports": [
      "KEYMAP_STORE_KEY",
      "KEYBIND_CONFIRM_SEL",
      "keyOfCode",
      "readKeymapState",
      "readInputKeys",
      "openSettingsControls",
      "startKeyCapture",
      "capturePress",
      "confirmConflictReset",
      "clickResetAllKeybinds",
      "readSubtitles",
      "waitSubtitle",
      "guardGameKey",
      "observeCrouchKey",
      "closeSettings",
      "applyKeymapBaseline"
    ],
    "notes": "面板打开后的键鼠操作不走 guard.act（clearOcclusion 会关闭设置面板）；U 开设置与回游戏后 C/V 走 guard.act/guardPrecheck(aliveProbe:false, allowPromptMenu:true)。"
  },
  {
    "module": "./b01-dev-b01-07.mjs",
    "kind": "state",
    "summary": "ROW-173 冲突键/聊天输入 E/窄屏布局只读能力：复用 06 键位 UI 原子能力；运行时列交互点并按 resolveStand 站位、读世界菜单/交互对象快照、读面板标志、按键/ Esc 开关面板、聊天打开与输入、视口缩放回读、DOM 根布局裁切度量（HUD/背包/地图/确认框/警局菜单/警局面板）。",
    "exports": [
      "KEYMAP_STORE_KEY",
      "readKeymapState",
      "openSettingsControls",
      "startKeyCapture",
      "capturePress",
      "confirmConflictReset",
      "clickResetAllKeybinds",
      "closeSettings",
      "applyKeymapBaseline",
      "keyOfCode",
      "listInteractableCandidates",
      "standAtFirstInteractable",
      "readWorldMenuLayout",
      "readInteractionSnapshot",
      "readPanelFlags",
      "openPanelByKey",
      "closePanelByEscape",
      "openChatGuarded",
      "typeChatGuarded",
      "readViewport",
      "resizeViewport",
      "measureLayout",
      "LAYOUT_SELECTORS"
    ],
    "notes": "键位读取/操作直接复用 ./b01-dev-b01-06.mjs，不重复实现；站位走 stand.mjs::resolveStand（不写死坐标）；警局面板 id 使用产品原文 policedesk。"
  },
  {
    "module": "./b01-dev-b01-01.mjs",
    "kind": "state",
    "summary": "ROW-167 加载页/音频/设置音频页只读能力：加载画面样本与红名标识读取、主菜单状态、音频运行时（菜单/场景曲目、淡入排程、AudioContext、主增益）、60ms 音频增益采样、配乐基线上下文、robrun.prefs.v1 读取、设置面板开关/页签切换/主音量滑杆按键。",
    "exports": [
      "readMenuKey",
      "readSettingsKey",
      "readLoadingScreen",
      "readMainMenu",
      "readScoreContext",
      "readAudioState",
      "startAudioSampler",
      "stopAudioSampler",
      "readAudioPrefs",
      "panelVisible",
      "closePanel",
      "openSettings",
      "selectSettingsTab",
      "readAudioSettings",
      "pressMasterSlider"
    ],
    "notes": "不提供写 API；滑杆按键经 guard.act(keepPanels:true, aliveProbe:false)；等待全部轮询产品状态；只读运行时对象 __rednameAudioBridge.inst.music / __rednameSfxNodes.preLimiter（非公开 API，源码保留字段）。"
  },
  {
    "module": "./b01-dev-b01-03.mjs",
    "kind": "ui",
    "summary": "ROW-169 设置「画面」页只读能力：画面页完整快照（tier/resCap/renderScale/shadow/grass/toggles/msaa/postToggles/resetBtn/notes/canvas）、画布绘制像素读取、分段选项点击、toggle 点击、渲染比例滑杆按键、恢复默认画质点击、设置面板打开/关闭（画面页签）。",
    "exports": [
      "PRESET_TOGGLE_KEYS",
      "POST_TOGGLE_KEYS",
      "GRAPHICS_TIER_OPTIONS",
      "MSAA_OPTIONS",
      "readCanvas",
      "readGraphicsSnapshot",
      "clickGraphicsOption",
      "clickGraphicsToggle",
      "pressGraphicsSliderKey",
      "clickGraphicsReset",
      "panelVisible",
      "readMenuKey",
      "openGraphicsSettings",
      "closeSettings"
    ],
    "notes": "分组按 option id 签名识别（不依赖中文 aria-label）；面板内控件 DOM 点击，滑杆按键经 guard.act(keepPanels:true)；只读 canvas#game.width/height。"
  },
  {
    "module": "./b01-dev-b01-04.mjs",
    "kind": "state",
    "summary": "ROW-170 局内场景图只读能力：地图面板/场景图/缩放滑杆/标点分组/玩家箭头状态读取、robrun.mapObjectives.v1 读写恢复、缩放滑杆归位、图例侧栏展开、筛选按钮点击、玩家朝向写入与箭头角度解析（rotate(-yaw rad)）、朝向读取、Esc 关图、菜单键位读取。",
    "exports": [
      "FILTER_GROUPS",
      "readMenuKey",
      "panelVisible",
      "readMapPrefs",
      "restoreMapPrefsRaw",
      "readMapState",
      "parseRotateDeg",
      "normDeg",
      "angleDiffRad",
      "setPlayerYaw",
      "readHeading",
      "setMapRailOpen",
      "clickFilterChip",
      "setMapZoomNorm",
      "closeMap"
    ],
    "notes": "面板打开后的 UI 交互直接 DOM/鼠标（不经 guard.act 以免 clearOcclusion 关面板），仅开图 M 键与关图 Esc 经 guard.act(keepPanels:true, aliveProbe:false)；滚轮缩放需页面在前台并把鼠标移到 frame 中心。"
  },
  {
    "module": "./b01-dev-b01-11.mjs",
    "kind": "state",
    "summary": "ROW-177 局部地图（city-map-view）只读助手：读面板/标记/信息卡/缩放状态；运行时 menu.map 键开图；找干净建筑标记与安全空白点；点标记/空白点；滚轮缩放 min/max；读角色快照与位移；mapPrefs 读写恢复；leaveToRealmMap/returnToRoamScene 场景↔全局地图往返。",
    "exports": [
      "readCityMapKey",
      "readCityMapState",
      "pickCleanBuildingCandidate",
      "openLocalMap",
      "closePanelSafe",
      "clickMarkerById",
      "findBlankMapPoint",
      "clickBlankMapPoint",
      "zoomLocalByWheel",
      "readPlayerSnapshot",
      "playerMoveDistance",
      "readMapPrefsRaw",
      "restoreMapPrefsRaw",
      "readWorldState",
      "leaveToRealmMap",
      "returnToRoamScene"
    ],
    "notes": "本地地图交互经 guard.act keepPanels:true/allowPromptMenu:true/aliveProbe:false；全局地图阶段仅只读校验（flows/input.mjs stateMap 会拒绝清遮挡）；选择器集中本 flow。"
  },
  {
    "module": "./b01-dev-b01-12.mjs",
    "kind": "state",
    "summary": "ROW-178 局部地图（city-map-view）只读助手：city-map-view 状态/标记/信息卡/缩放读取与点击/空白点/缩放 min-max-目标 norm；mapBuildings.ts 静态预期表 MAP_BUILDINGS_EXPECTED 与运行时 zones 匹配；信息卡资料 diff（title/size/rewards 数/trial 分离，police 身份按源码清空奖励）；重叠建筑 rect 交集与坐标点探测/点击；Esc 关信息卡。",
    "exports": [
      "readCityMapKey",
      "readCityMapState",
      "pickCleanBuildingCandidate",
      "openLocalMap",
      "closePanelSafe",
      "clickMarkerById",
      "findBlankMapPoint",
      "clickBlankMapPoint",
      "zoomLocalByWheel",
      "readPlayerSnapshot",
      "playerMoveDistance",
      "readMapPrefsRaw",
      "restoreMapPrefsRaw",
      "readWorldState",
      "leaveToRealmMap",
      "returnToRoamScene",
      "MAP_BUILDINGS_EXPECTED",
      "PREFERRED_BUILDING_ROOTS",
      "readBuildingZones",
      "pickBuildingCandidates",
      "readPlayerIdentity",
      "diffCardAgainstExpected",
      "probeMapPoint",
      "clickMapPoint",
      "closeInfoCardByEsc",
      "zoomLocalToTargetNorm",
      "findOverlapPoints",
      "closeInfoCardIfOpen"
    ],
    "notes": "局部地图交互经 guard.act keepPanels:true/allowPromptMenu:true/aliveProbe:false；全局地图阶段仅只读校验；「RedName 临时投放」trial 独立字段只记录不混入原版 rewards；Looty Bay 在线不可达只记录源码事实。"
  },
  {
    "module": "./realm-map.mjs",
    "kind": "state",
    "summary": "全局地图（realm-map-view）只读/交互共用助手：读分区/据点格/设施/快捷卡/信息卡/设施卡/缩放条 aria/悬停 svg 两 path；缩放条聚焦+Home/End/方向键+滚轮；相机 transform 稳定采样；进入全局地图（复用 leaveToRealmMap）与 travel.go 回场景；点击 marker 点/可见点候选；FACILITY_BENEFITS_SOURCE 源码收益表。",
    "exports": [
      "FACILITY_BENEFITS_SOURCE",
      "readRealmMapState",
      "readRealmHover",
      "readRealmZoom",
      "focusRealmZoomTrack",
      "pressRealmKey",
      "waitRealmZoom",
      "trackKeyZoom",
      "wheelRealmZoom",
      "readCameraSignature",
      "waitCameraStable",
      "enterRealmMap",
      "restoreRealmToScene",
      "clickRealmPoint",
      "pickCleanMarker",
      "pickLayerPoints"
    ],
    "notes": "州地图 loc=null 会被 flows/input.mjs 判 stateMap blocked，故全局地图上的点击/按键/滚轮直接发真实 page.mouse/keyboard（不走 guard.act）；进入前仍经 leaveToRealmMap 的 waitForReady(realm)+waitPendingClear+root 可见；无 GM/TP。"
  },
  {
    "module": "./b01-dev-b01-13.mjs",
    "kind": "state",
    "summary": "ROW-179 全局地图业务助手：关信息卡/设施卡（真实 Esc）、回总览（Home+镜头稳定）、逐分区找可见 topmost 无主据点格、极端缩放+快速悬停采样、快捷卡摘要与按 label 点击、点击可见设施按钮（dispatch 兜底）等设施卡。",
    "exports": [
      "dismissRealmCards",
      "gotoRealmOverview",
      "findUnownedCellBySectors",
      "sweepRealmHover",
      "summarizeShortcuts",
      "clickRealmShortcutByLabel",
      "clickCleanFacility"
    ],
    "notes": "快捷卡不可用点击只触发产品 toast（不写档）；不点击购买据点/进入；旧文案（无主据点需凭据点契前往办公室认领/前往认领）源码无 TS 渲染，按 2026-12-18 总控裁决以源码 ownerTags 无主+购买据点+快捷卡 reason 为准。"
  },
  {
    "module": "./b01-dev-b01-14.mjs",
    "kind": "state",
    "summary": "ROW-180 全局地图悬停描边助手：总览态悬停分区中心记录湾区轮廓（opacity=1 对照）；detail 下 Home/End 最大缩放（滚轮兜底）并等镜头稳定后逐 cell 悬停，等 hover svg region/cell path 与 opacity=0.55 出现；跨分区重试；移出 layer 记录轮廓清空。",
    "exports": [
      "sampleOverviewRegionHover",
      "hoverCellAtRealmMaxZoom",
      "hoverOutlineAcrossSectors",
      "sampleRealmHoverLeave"
    ],
    "notes": "按 2026-12-18 总控裁决以源码为准：RealmHover region/cell outline(4)（stroke-width=4）、命中 cell 时 region opacity=0.55；CSV 线宽 5 差异写 summary.sourceNote/assert oracleSources。依赖 ./realm-map.mjs（该共享模块 help 条目已在 DEV-B01-13 merge 请求登记）。"
  },
  {
    "module": "./b01-dev-b01-08.mjs",
    "kind": "state",
    "summary": "ROW-174 键位表与聊天焦点能力：localStorage robrun.keymap.v1 与设置页 [data-action-id] 键帽/捕获态双源快照、保留键尝试（reserved toast）、冲突确认弹窗（产品 confirm 按钮 + ESC 取消热键）、全部恢复默认、聊天焦点前后状态读取与基线恢复。",
    "exports": [
      "KEYMAP_STORE_KEY",
      "CHAT_TYPED_TEXT",
      "KEYBIND_DEFAULTS",
      "RESERVED_KEY_ATTEMPTS",
      "CONFLICT_PAIR",
      "MAPPING_ACTIONS",
      "panelVisible",
      "readToastTexts",
      "readKeybindTable",
      "openSettingsKeybind",
      "closePanelById",
      "readEscMenuOpen",
      "closeEscMenu",
      "attemptRebindKey",
      "clickConfirmDialogAction",
      "clickResetAll",
      "expectedCapOf",
      "restoreKeymapBaseline",
      "readFocusGameState"
    ],
    "notes": "产品 confirmDialog（ui-shared/controlBindings.ts editKeyBinding）只渲染 [data-role=confirm] 按钮，取消是 ESC 热键（ui/panels/confirmDialog.ts:95-99），无 [data-role=cancel]；readKeybindTable 的 hasCancel 兼容 hotkey 文本，clickConfirmDialogAction(cancel) 无按钮时按 ESC；escMenu 面板锚点为 #ui .panel[data-panel=escMenu]（.esc-menu 仅旧版兜底）。键位覆盖只做临时尝试，finally 按基线恢复。"
  },
  {
    "module": "./b01-dev-b01-09.mjs",
    "kind": "state",
    "summary": "ROW-175/176 地图建筑信息卡能力：M 打开地图（guard.act）、面板/建筑标记/缩放/停靠/信息卡单选状态读取、全屏+缩放归一、真实鼠标拖拽平移兜底、点击建筑读卡与关卡、偏好快照恢复、police→civilian GM 归一与恢复。",
    "exports": [
      "MAP_BUILDING_ORACLE",
      "REWARD_HEADER_RE",
      "readMapState",
      "readMarkerState",
      "openMapPanel",
      "captureMapPrefSnapshot",
      "ensureMapLayoutForCard",
      "ensureMarkerClickable",
      "clickBuildingMarker",
      "clearInfoCard",
      "restoreMapLayout",
      "closeMapPanel",
      "ensureCivilianForMap",
      "restoreMapIdentity"
    ],
    "notes": "DOM 锚点：按钮 .rn-pc-cm-marker[data-bldg=1][data-marker-id=zone:<id>] / is-selected，信息卡 .rn-pc-cm-info-card 的 .rn-pc-cm-info-title/.rn-pc-cm-info-size/.rn-pc-cm-info-rewards，缩放 input.rn-pc-cm-pubgm-zoom-range 与 .rn-pc-cm-pubgm-zoom-key（nth0=+放大，nth1=-缩小），停靠 .rn-pc-cm-size-toggle。零物资建筑按 mapInfoData.ts:188-195 记录 notice=无室内可搜刮物资；仅原身份 police 时 GM 切 civilian 并在 finally 恢复；地图偏好 localStorage robrun.mapObjectives.v1 收尾回写。"
  },
  {
    "module": "./b01-dev-b01-10.mjs",
    "kind": "state",
    "summary": "ROW-176 建筑分桶信息卡：中/大/建筑物三类目标（zone:miami_3 / miami_19 / miami_27）与 Oracle，逐项比对信息卡标题/规模/奖励区（含零物资分支）并按数据前置跳过。",
    "exports": [
      "SIZE_CARD_CASES",
      "oracleOfZone",
      "cardOracleMismatches",
      "openSizeBuildingCard"
    ],
    "notes": "复用 b01-dev-b01-09.mjs 地图能力；cardOracleMismatches 对 notice=无室内可搜刮物资（mapInfoData.ts:188-195）按源码归零奖励并隐藏奖励区，不把静态 MAP_BUILDINGS 奖励数当强制值；有物资时硬核对 rewardsHeader 与 rewardCount。"
  },
  {
    "module": "./b00-dev-b00-06.mjs",
    "kind": "state",
    "summary": "ROW-476 容器权限/备用面具键能力：按产品 loot-blueprints 筛 open_search 商店容器、读容器菜单 blocked/DOM disabled、读容器 box/窗口打开状态、等待容器打开、经设置键位表把备用键 mask 绑定为 X（冲突确认）并可靠恢复键位基线（含重开设置/移除空 {}）。",
    "exports": [
      "SHOP_ZONE_TYPES",
      "loadLootBlueprints",
      "listSimpleShopContainers",
      "readContainerMenuState",
      "readContainerGameState",
      "containerIsOpen",
      "waitContainerOpened",
      "closeContainerPanel",
      "readMaskKeyBindings",
      "bindBackupMaskToX",
      "restoreKeymapBaseline"
    ],
    "notes": "复用 loot-interact/readLootMenu/mask/b01-dev-b01-06 键位能力；不写死容器 id/坐标；面板打开后 UI 操作不走 guard.act。"
  },
  {
    "module": "./b00-dev-b00-07.mjs",
    "kind": "state",
    "summary": "ROW-477 maskUp 时序/中途输入/警局戴面具能力：平民持枪基线 setup/cleanup（GM equip 后切回 civilian 并恢复弹药差）、等 maskUp 剩余约0.2s 窗口、maskUp 期间点击左键尝试开火、移动/连按 T/X 采样探测、运行时定位警局 zone/policedesk 站位（resolveStand 或 zone 内网格 TP 回读）。",
    "exports": [
      "waitIdentity",
      "prepareCivilianWeaponBaseline",
      "cleanupCivilianWeaponBaseline",
      "waitMaskUpNearEnd",
      "attemptFireDuringMask",
      "probeMaskUpInputs",
      "readPoliceZone",
      "standInPoliceZone",
      "preparePoliceStationSpot"
    ],
    "notes": "调用方须在进入红名前 beginGodGuard 并在 finally 先恢复身份再 restoreGodGuard；gmEquipWeapon 对平民自动 putOnMask，本 flow 随后 GM 切回 civilian 再测 maskUp。"
  },
  {
    "module": "./b00-dev-b00-09.mjs",
    "kind": "state",
    "summary": "ROW-479 商店门三路径能力：运行时枚举商店 building 的 keyed/ordinary可破门并跳过 registry 已消费门；读门菜单/世界菜单选中态；真实滚轮选中目标 option 后按 E；观察门动作与门状态；GM 物品数量精确归一/基线回收；读城门警报预算；穿门进 zone 回读。",
    "exports": [
      "SHOP_ZONE_TYPES",
      "listShopDoorCandidates",
      "pickFreshShopDoor",
      "readDoorMenuState",
      "selectDoorOptionAndPressE",
      "observeDoorOutcome",
      "normalizeInvExact",
      "ensureInvAtLeast",
      "cleanupInvToBaseline",
      "readAlarmBudget",
      "enterAndReadZone"
    ],
    "notes": "复用 door/multi-option/mask/gm/resource-budget；ordinary 门默认首项通常是 force，lockpick 路径必须先 selectWorldActionByState 选中 lockpick 再按 E；alarm 由 doorAlarmId 解析（lockpick 无 noise 不拉警，force 可能触发警报仅记录）。"
  },
  {
    "module": "./b08-dev-b08-01.mjs",
    "kind": "state",
    "summary": "ROW-411/412/413 黑市货源树与黑市交易能力：树面板/工具栏/节点/展示舱状态读取（data-branch/data-node/is-st-*/is-dim/is-match/is-ready-pay/is-price-short/showcase CTA/禁用原因）、H 打开与关闭、分支/节点/搜索/仅看可解锁筛选、确认弹窗解锁、黑市商店打开/搜索/购买与背包/五源扣款顺序校验。",
    "exports": [
      "TREE_PANEL_SEL",
      "TREE_VIEW_SEL",
      "SHOP_PANEL_SEL",
      "TREE_BRANCHES",
      "TREE_BRANCH_IDS",
      "SUPPLY_CANDIDATES",
      "NO_CASH_NOTICE",
      "PLACE_REFUSAL_NOTICE",
      "readGameEconomy",
      "readInvCount",
      "expectedDirtyAfter",
      "dirtyDeductionMismatches",
      "shopDeductionMismatches",
      "readTreeState",
      "openTreeByKey",
      "closeTreePanel",
      "selectTreeBranch",
      "selectTreeNode",
      "setTreeSearch",
      "toggleOnlyReady",
      "readShopState",
      "closeShopPanel",
      "openShopFromOwnedCta",
      "shopFindAndSelect",
      "buyShopSelected",
      "unlockNodeViaUi",
      "pickUnlockedCandidate",
      "ensureLennyStart",
      "ensureDirtyCashAtLeast"
    ],
    "notes": "源码锚点：ui/panels/econ.ts（8 分支/状态/门槛/showcase CTA）、supply-tree-view/{graph,showcase}.ts、economy/research.ts（spendDirtyCash 顺序 cash→stash→baseCash→deskDirty→portable，deposit 不参与）、economy/shops.ts（spendShopCash 现金→寄存）、confirmDialog.ts:90-99（confirm 按钮 + ESC 取消）。解锁/购买必须轮询 g.p.tree/g.p.inv/余额，不把 g.act null 当结算；候选为 level0 无前置非武器商品（避免自动装备）。"
  },
  {
    "module": "./b08-dev-b08-02.mjs",
    "kind": "state",
    "summary": "ROW-412 黑市货源入口（ESC shipments / 莱尼菜单 tree/market / 黑市底部 tree 按钮）与五源脏钱独立环境构造（开户、自有地块 bld_trailer+bench_launder、stashCash、base.deposit/base.launder、loadLaunderer、动态选择需 portable 参与扣款的未解锁节点）。",
    "exports": [
      "actGame",
      "lennyMenuAction",
      "openTreeViaEsc",
      "readOwnBuildingTarget",
      "stashCashNearLenny",
      "loadPortableLaunderNearLenny",
      "setupBaseCashAndDesk",
      "prepareFiveDirtySources"
    ],
    "notes": "GM 仅 setup（deposit 开户+clean deposit / rent1 / admin cash 签收，记录 summary.gm），不启用 free_research；五源经产品命令/真实交互构造，不直接改内存；自有据点走 enterScene(st\\d+) + 运行时查 basefixture + prepareCityLootStand，不写死坐标；portable 剩余由联机冷轨惰性切片结算，解锁前后立即快照按 spendDirtyCash 顺序核对。"
  },
  {
    "module": "./b08-dev-b08-03.mjs",
    "kind": "state",
    "summary": "ROW-413 脏钱不足与城市地点限制校验：遍历分支查找 is-st-available.is-price-short 节点（必要时用产品 UI 解锁高费用候选作 setup 消耗脏钱）、禁用解锁 CTA 采集与 force click、economy.research 拒绝回执、roam 城市切换、五源+deposit+tree 不变比对。",
    "exports": [
      "findTreeNode",
      "clickTreeNode",
      "tryClickUnlockButton",
      "attemptResearchCommand",
      "enterCityForPlaceCheck",
      "unchangedMismatches",
      "ensureInsufficientNode",
      "readGameEconomy",
      "readTreeState"
    ],
    "notes": "地点规则按源码 researchPlaceBlock（motel 与自有 settlement 允许，城市 roam 返回「只能在海岸据点和火烈鸟礁解锁」）；0473 不添加现金/不启用 free_research，若账号脏钱过高且 setup 解锁后仍无法构造不足状态按 data-precondition(state) 记录首因。"
  },
  {
    "module": "./b00-dev-b00-01.mjs",
    "kind": "ui",
    "summary": "ROW-471 红名号序章只读能力：序章状态（kol/prison_spit/prison_escaped/prison_intake/quest/action/panels）、入场说明 intake 面板读取与真实点击关闭、交互点菜单读取、走位（interact-walk reach-only+TP 兜底）、prisonBreak 突围弹窗读取与点击「从可选项中挑选」、servers 选州面板读取与选州确认（chooseOnShip 单选+确认突围/卡片加入+confirmDialog）、loading 读取、场景切换轮询、残留面板关闭。",
    "exports": [
      "TATTOOIST_ID",
      "TRAY_ID",
      "readInteractKey",
      "readPrisonState",
      "readIntakeUi",
      "clickIntakeClose",
      "readPrisonMenu",
      "reachPoint",
      "readPrisonBreakUi",
      "clickPrisonBreakChoose",
      "readServersUi",
      "pickEscapeRealm",
      "readLoadingVisible",
      "waitForLocId",
      "closeResidualPanels"
    ],
    "notes": "只读/真实点击键鼠；不调用面板 API 伪造 entrance；未 E2E，DOM 锚点 [data-role=choose|closest|escape-confirm|join]、.rn-pc-server-card[data-realm]、input[name=escape-realm] 为源码静态核对。"
  },
  {
    "module": "./b00-dev-b00-03.mjs",
    "kind": "state",
    "summary": "ROW-473 租车上车/exit_w 出口读条只读能力：motel 出口读条与车辆/角色状态读取（action{itId,t,dur,hold}/inCar/driverIsPlayer/viewYaw/loading/panels/stats）、世界菜单 exit 选项等待与滚轮选中、读条启动轮询、按键绑定读取、exit_w 附近步行边界点位/桥头可刷车点位用产品 grid 动态扫描、Esc/残留面板读取与关闭。",
    "exports": [
      "EXIT_ID",
      "EXIT_OPTION",
      "CAST_SEC_FALLBACK",
      "RENTAL_ID",
      "readInteractKey",
      "readBoundKey",
      "readEscapeState",
      "waitCastStarted",
      "waitCastCleared",
      "waitExitMenuOption",
      "selectExitOption",
      "readLoadingVisible",
      "waitForLocId",
      "findExitStand",
      "findCarSpawnStandNearExit",
      "readEscMenuState",
      "closeResidualPanels"
    ],
    "notes": "只做读取/扫描/菜单选中/等待；真实按键 down/up 由 spec 在 guard.act 回调内成对执行（避免 act precheck 的 releaseAllKeys 中途松 E）。点位全部动态扫描不写死坐标；未 E2E。"
  },
  {
    "module": "./b00-dev-b00-04.mjs",
    "kind": "state",
    "summary": "ROW-474 步行 exit_w 出口读条/Esc 取消能力：出口读条与角色/场景状态读取（action{itId,t,dur,hold}/locId/identity/loading/panels/stats）、世界菜单 roam 选项等待与滚轮选中、读条启动轮询、exit_w 附近可站立点用产品 grid 动态扫描、Esc 系统面板读取/关闭/残留清理、loading 读取、场景切换轮询。",
    "exports": [
      "EXIT_ID",
      "EXIT_OPTION",
      "CAST_SEC_FALLBACK",
      "readInteractKey",
      "readExitState",
      "waitCastStarted",
      "readEscMenuState",
      "closeEscMenu",
      "closeResidualPanels",
      "waitExitMenuOption",
      "selectExitOption",
      "findExitStand",
      "readLoadingVisible",
      "waitForLocId"
    ],
    "notes": "只读/等待/菜单选中；真实按键（E 按住、Esc）由 spec 在 guard.act 回调内成对执行；出口站位动态扫描不写死坐标；未 E2E。"
  },
  {
    "module": "./b00-dev-b00-11.mjs",
    "kind": "state",
    "summary": "ROW-481 门锁进入业务助手：运行时按 zoneType/zoneName+lock/breakable 过滤未消费门并校验门所在 zone 有室内可交互目标；逐门 standAtDoor + readMenuModel 找可用开启项（force/silent/key/lockpick）；真实组选+E 开门（actMenu 兜底记 via）；RoomKey/VipKey 门按产品字典解析钥匙并 GM 补 1 把（pending 签收后复核红名）；enterThroughDoor+zoneAt 进入室内；prepareCityLootStand 探测室内容器/货位菜单；成功后 markConsumed 门预算。",
    "exports": [
      "readZoneTargets",
      "pickFreshDoors",
      "pickDoorWithInterior",
      "findDoorOption",
      "activateDoorOption",
      "enterDoorZone",
      "ensureDoorKey",
      "probeZoneInteractable",
      "markDoorConsumed"
    ],
    "notes": "复用 door/loot-interact/multi-option/ui-bridge/gm/resource-budget；GM 仅按基线补/还 RoomKey/VipKey 钥匙；不修改公共 flow；行级 precondition + mismatches/skippedRows 守卫。"
  },
  {
    "module": "./b00-dev-b00-12.mjs",
    "kind": "state",
    "summary": "ROW-482 minidrill 保险箱钻开助手：GM 补 minidrill=1（pending_inbox 自动签收并 ensureCriminal 复核）；安全站位 prepareCityLootStand（drill 选项 blocked/missingTool 摘要）；按 E 捕捉 drill 架设读条（kind=drill,t<dur）；等读条结束轮询 drilling+minidrill-1 与 unlocked/opened（≤95s）；钻开后读可用搜索/打开菜单。",
    "exports": [
      "ensureMinidrillSupply",
      "drillOptionOf",
      "prepareDrillSafeStand",
      "startDrillSetup",
      "finishDrillUntilOpened",
      "readSearchableSafeMenu"
    ],
    "notes": "复用 t1-safe-cargo/loot-interact/gm/mask；GM 仅 setup/按基线清理 minidrill；不实际搜刮（只读菜单）；bp_safe_minidrill durationSec=60。"
  },
  {
    "module": "./b00-dev-b00-13.mjs",
    "kind": "state",
    "summary": "ROW-483 钻开中断/货物手持/反引号放下助手：等待动态大货 live.data.cargo 并按 live+距离排序候选；prepareCityLootStand（拿走货物可用）+真实 E 拿货并等动作结束（返回 ch.cargo/货位 hidden|looted）；真实 Backquote 放下并轮询 cargo=null/action=null/地面件数；架设钻机读条中 tpAwayFromTarget 模拟中断并返回保险箱/背包差量/钻机库存；返回重钻菜单校验。",
    "exports": [
      "waitUsableCargoCandidates",
      "pickupCargoForCarry",
      "tapBackquote",
      "dropHeldCargoByBackquote",
      "interruptDrillSetup",
      "redoDrillAvailable",
      "ensureMinidrillSupply",
      "findMinidrillSafe",
      "readStudioInterState",
      "countGroundCargo",
      "readMaskState"
    ],
    "notes": "复用 t1-safe-cargo/loot-interact/gm/mask/b00-dev-b00-12；货物与地面判定走产品状态（ch.cargo/countGroundCargo/weapon.active）；不 GM 发货物/钱/车；反引号按产品默认 dropCargo=Backquote。"
  },
  {
    "module": "./b00-dev-b00-14.mjs",
    "kind": "state",
    "summary": "ROW-484 车辆货物栏与走私货车助手：运行时读空货物车辆（无则 GM spawnVehicle rental setup）；后备箱面板打开+切 cargo 页签（openTrunkPanel/clickTrunkTab）与 DOM 货物格/拿取按钮 aria-label 读取；持货车尾世界菜单 load 装车（真实 E/actMenu 兜底）与 v.cargo 校验；货物页真实点击 .rn-pc-cg-take 或 trunk.unload 命令取货；findSmuggler+prepareCityLootStand 菜单 put 交入队列并校验 readSmugglerQueue{id,owner,expectedOwner}；产品货物字典 cargoNameOf。",
    "exports": [
      "cargoNameOf",
      "readCargoVehicle",
      "ensureCargoVehicle",
      "readTrunkCargoUi",
      "ensureTrunkCargoTab",
      "loadHeldCargoIntoVehicle",
      "takeCargoFromTrunkByUi",
      "deliverCargoToSmuggler"
    ],
    "notes": "复用 g2-dev-g2-02/g2-dev-g2-03/t1-safe-cargo/loot-interact/multi-option/ui-bridge/vehicle-case；GM 仅无空车时 spawnVehicle(rental) 构造环境；走私队列/车辆残留写入 summary.limitations；不调用 city.sellCargo。"
  },
  {
    "module": "./g4-dev-g4-01.mjs",
    "kind": "ui",
    "summary": "ROW-291 据点认领与地块契租地：据点/地块/契据/ownList 状态读取（g.s.sys.world + onlineHomestead + 背包）、自有据点/空地块挑选、GM base_deeds_N 补契（含 reenter 签收，记录 summary.gm）、settlement/settlementName/rent 面板 DOM 读取与真实交互（运行时查 loc.inter settlementoffice/plotsign + prepareCityLootStand）、签契购入→命名→确认、租用 CTA/搬迁确认、关闭据点/租用/确认弹窗。",
    "exports": [
      "readEstates",
      "ownedSettlementOf",
      "emptyPlotOf",
      "ensureDeed",
      "readSettlementPanel",
      "openSettlementOffice",
      "readRentPanel",
      "openRentPanel",
      "confirmRent",
      "clickSettlementBuyCta",
      "confirmSettlementPurchase",
      "closeEstatePanels",
      "enterScene"
    ],
    "notes": "源码锚点：core/locations/settlement.ts:61-79（settlementoffice/taxvan/plotsign）、ui/panels/pyramidSettlement.ts:213-300（无主据点 mode=buy/签契购入→settlementName）、ui/panels/rentDossier.ts & rent-dossier-view（.rn-pc-rent-cta/[data-rn-component=rent-dossier-view]）、core/systems/base/sharedSettlement.ts:36-112、core/systems/pyramid.ts:58-77。GM 仅 setup 发契；认领/租地不可回滚，记录 summary.cleanup。"
  },
  {
    "module": "./g4-dev-g4-02.mjs",
    "kind": "state",
    "summary": "ROW-292 地块租用边界：复用 g4-dev-g4-01 的 estates/rent 面板读取与交互；新增缺契构造（GM removeItem 移除匹配等级地块契，记录 cleanup）、base.rent 产品命令尝试回执与状态不变核对、无主/已租/已占用地块阻挡摘要与租地前后差异检查（地块 tenant/claim、playerPlotId、1–3 级地块契、现金/存款）。",
    "exports": [
      "readEstates",
      "readRentPanel",
      "openRentPanel",
      "closeEstatePanels",
      "enterScene",
      "removePlotDeeds",
      "attemptRentCommand",
      "blockerSummary",
      "rentUnchangedMismatches"
    ],
    "notes": "源码锚点：core/systems/base/sharedSettlement.ts:36-112（sharedRentOffer 错误「据点尚无主人」「地块已有租户」「州服地块已满」；rentSharedPlot plotsign≤6m/deed 扣减）、core/systems/deeds.ts。全州地块已满不可由单账号构造，0476 按 data-precondition(state) 记录跳过。"
  },
  {
    "module": "./g4-dev-g4-03.mjs",
    "kind": "ui",
    "summary": "ROW-293/294/295 帮派面板/帮库/竞标原子能力：帮派与钱包/世界/竞标窗口状态读取（remote 投影+本地兼容）、按产品公式计算竞标窗口、ESC 帮派面板打开与页签切换/关闭、gate 建帮（clanForm 填名/标签提交）与 GM deposit 开户存款 setup、首页转入账户帮库存款（金库/银行差值）、生意控制页展开与目标行「查看」打开 districtLord/merchantBid 面板、竞标面板读取（最低出价/checks/blocked/CTA/撤回）、提交/撤回/确认弹窗真实 UI 流程、产品命令尝试竞标回执、Admin clan.battle.list 只读核对。",
    "exports": [
      "readGangState",
      "myBidsOf",
      "computeBidWindows",
      "readGangPanel",
      "readGangView",
      "openGangPanel",
      "closeGangPanels",
      "briefGang",
      "ensureBankDeposit",
      "createGangViaUi",
      "ensureGang",
      "openGangTab",
      "depositToGangViaUi",
      "readGangBusinessRows",
      "openTargetPanelViaBusinessRow",
      "readBidPanel",
      "clickBidSubmitAndConfirm",
      "clickWithdrawAndConfirm",
      "attemptBidCommand",
      "readAdminBattleList"
    ],
    "notes": "源码锚点：ui/panels/gang.ts（gang/clanDeposit）、ui/panels/clanBoard.ts:152-260（clanForm）、ui-components/web/gang-land/gang-view/*、ui/panels/districtLord.ts + ui/panels/realmContest.ts + realm-bid-card（market.bid/market.withdraw/merchantBid）、core/systems/gangs/{territory,bidding}.ts、core/realm.ts:255-275、net/realmClient.ts:1395-1476。GM 仅 deposit 开户/存款 setup（记录 summary.gm）；不硬改帮派/世界，不推进共享时钟。"
  },
  {
    "module": "./g4-dev-g4-04.mjs",
    "kind": "ui",
    "summary": "ROW-294 竞标权限/时段边界与控制税领取：按窗口选关闭目标、probeBidBoundary 尝试竞标并核对资金/冻结/出价不变；读当前场景讨债车与桌面现金堆/待领/登记聚落/account 权限（readTaxScene）、运行时查 loc.inter taxvan 站位并真实 E 交互打开据点面板（openTaxvanPanel）、读/切 settlement 控制税页签（button.rn-pc-sdv-tab[data-tab-id]）、点「桌前领取」→ confirmDialog 确认并轮询现金堆/待领结算。",
    "exports": [
      "readGangState",
      "computeBidWindows",
      "attemptBidCommand",
      "myBidsOf",
      "closeGangPanels",
      "pickClosedTarget",
      "probeBidBoundary",
      "readTaxScene",
      "openTaxvanPanel",
      "readSettlementTaxPanel",
      "selectSettlementTaxTab",
      "clickClaimTaxAndConfirm",
      "enterScene"
    ],
    "notes": "源码锚点：ui-shared/districtBid.ts（checks「须有竞标权限」）、core/systems/gangs/{bidding,territory}.ts、core/realm.ts:255-275、core/systems/gangs/treasury.ts:35-70（claimGangCash：account/税桌/登记聚落）、ui/panels/pyramidSettlement.ts:97-170（控制税页签/桌前领取 CTA）、ui-components/web/settlement/settlement-dossier-view/taxSection.ts、core/locations/{settlement,settlementDesk}.ts、core/systems/drops.ts:88-117（桌面现金堆）。禁止推进共享州服时钟；领税生成桌面现金堆不自动拾取，记录 summary.cleanup。"
  },
  {
    "module": "./g4-dev-g4-05.mjs",
    "kind": "ui",
    "summary": "ROW-295 帮战 HUD/冲突页/战场观战：读 HUD 任务行（war_entry/war_progress）、战场 HUD 文本/阶段/剩余秒/占旗进度条（.rn-pc-battle-hud/.rn-pc-bh-text/.rn-pc-bh-track）、战场 loc/warLayout/zones/玩家集结区/旗区；从产品状态与 Admin clan.battle.list 只读汇总可用帮战预约；打开帮派冲突页读场次卡片；点击进入（兼容本地 clanWarEntry 弹窗确认或联机直切场景）；等待战场加载与准备/交战/结束阶段。",
    "exports": [
      "readGangState",
      "readGangPanel",
      "openGangPanel",
      "closeGangPanels",
      "closeWarPanels",
      "readWarHud",
      "findUsableBattleOffer",
      "openGangConflicts",
      "clickConflictJoin",
      "confirmWarEntryDialog",
      "waitBattleScene",
      "waitBattlePhase"
    ],
    "notes": "源码锚点：ui/panels/gang.ts:386-410（war_entry chip label「公会战可进入」）、ui/hudRegistry.ts:112-195 + task-list（li[data-task-id]）、ui/panels/gangLive.ts:330-430（realmConflicts）、net/realmClient.ts:1171-1190（battle.enter）、core/realm.ts:246,291-296（BATTLE_ENTRY_MS=7min/realmBattleOffers）、core/locations/warMap.ts:82-96,157-200（war:* / merchantLayout / zones）、game/server/gamesvr/battle.ts:64-67,150-180（battleState）、ui/battleHud.ts + battle-hud（.rn-pc-battle-hud）、ui/panels/war.ts:242-255（war_progress）。单账号无法构造 Admin clan.battle.schedule（roster≥2 账号），无预约时两行 data-precondition(state) skip；仅 Admin clan.battle.list 只读。"
  },
  {
    "module": "./b11-dev-b11-01.mjs",
    "kind": "state",
    "summary": "ROW-456 外观定制页选项预览能力：安装只读 DOM 时序 observer 捕捉 .cz-stage-status（正在加载预览）出现/文本/消失与 .cz-backend/aria-pressed 变化；读取面板/character 视图/槽位/选项/stage 状态；经 ESC 菜单打开外观定制页（产品面板 API 兜底）并点击槽位与未选中选项，轮询加载提示与 stage 加载完成；关闭面板。",
    "exports": [
      "APPEARANCE_PANEL_SEL",
      "APPEARANCE_VIEW_SEL",
      "APPEARANCE_TIMELINE_KEY",
      "readAppearanceState",
      "installAppearanceTimeline",
      "clearAppearanceTimeline",
      "readAppearanceTimeline",
      "disposeAppearanceTimeline",
      "openSkinsPanel",
      "closeSkinsPanel",
      "selectLookOptionAndObserve"
    ],
    "notes": "复用 ui-menu/poll；面板内 UI 操作不经 guard.act；只点击选项试穿不点应用（不调用 shop.setLook）；时序 observer 必须先于槽位/选项点击安装。"
  },
  {
    "module": "./b11-dev-b11-02.mjs",
    "kind": "state",
    "summary": "ROW-457 程序化货物/战利品显示能力：读世界/地块/库存状态与 groundCargo/手持 crate 节点快照（含节点名/网格数/材质色签名/挂点/属性）；读迈阿密 MiamiInteractionView Site.root 节点信息；GM rent1 + camp1 only 给 collection_reward_cargo_10 到走私船坞并进入据点站在 salescenter 打开面板；点击 stock 瓦片与检查器搬出按钮取货；关闭面板；枚举城市散件候选。",
    "exports": [
      "COL_UNCOMMON_REWARD_CARGO",
      "COL_UNCOMMON_APPEARANCE",
      "readWorldState",
      "readDisplayState",
      "readMiamiSiteDisplay",
      "prepareSettlementCargo",
      "takeExchangeCargoViaPanel",
      "closeSalesPanel",
      "listScatterCandidates"
    ],
    "notes": "复用 mask/gm/scene/loot-interact/t1-safe-cargo/b00-dev-b00-13；GM 仅 setup（rent1、camp1:only），不发放货物/钱/车；salescenter E 失败用 __panels.open 兜底并校验真实 base-sales-view；节点签名用于手持与地面同外观硬对比；旧 CSV 钥匙/解码器通用灰包裹预期与当前源码冲突已记录。"
  },
  {
    "module": "./b11-dev-b11-04.mjs",
    "kind": "state",
    "summary": "ROW-459 程序化道具显示能力：读取 channelTools/heistTools/groundCargo 渲染视图（placed/rootOf/activeSafeDrills/covers）与玩家手持 crate/throwProp 节点快照（节点名/网格数/材质色签名/位置/旋转/挂点/CargoParent）；列出可用 idle 劫案点与工具映射；对可钻保险箱按 E 捕捉 drill 读条+HUD 进度条+迷你钻模型并中断；对劫案点架设工具捕捉 phase=attempt+heistTool 模型；读地面货物交互点。",
    "exports": [
      "HEIST_TOOL_BY_ID",
      "HEIST_PLACED_ITEMS",
      "readDisplayState",
      "readGroundCargoTargets",
      "listHeistCandidates",
      "readHeistSiteState",
      "drillSafeAndObserveChannelModel",
      "placeHeistToolAndObserveModel"
    ],
    "notes": "复用 t1-safe-cargo/b00-dev-b00-12/b00-dev-b00-13/loot-interact/mask/poll；observer（轮询快照）先于按 E；GM 仅 setup minidrill/劫案工具并按基线清理；劫案 attempt 世界阶段与地面货物留场景记 limitations；朝向/穿模以截图人读为准。"
  },
  {
    "module": "./b02-dev-b02-05.mjs",
    "kind": "state",
    "summary": "ROW-185~188 角色代号校验共享 flow：隔离 incognito 建角前置（一次性 gap_b02_ dev 账号 + profile.view 未建角确认 + 真实点击主菜单出发）、真实键入并回读代号、提交通过观察（加载页 prison→ship.webp/到达监狱/profile.view 生效代号）、提交拦截观察（1.3s 观察窗/错误节点/未建档权威确认）、nickname.ts 规则语义归类（length/symbols/digitsOnly/edgeSpace/doubleSpace）与旧 CSV 差异摘要。",
    "exports": [
      "CALLSIGN_RULE_PATTERNS",
      "classifyCallsignError",
      "errorMatchesRule",
      "sanitizeProfile",
      "openIsolatedOnboard",
      "enterCallsignAndRead",
      "submitExpectReject",
      "submitExpectPass",
      "callsignLegacyDiff"
    ],
    "notes": "复用 ./b02-dev-b02-01.mjs（隔离 context/主菜单/建角页/一次性账号/真实输入/加载采样器）、./b02-dev-b02-02.mjs#submitOnboardAndObserve 与 ./b02-dev-b02-04.mjs#submitEmptyAndObserve；token 仅内存不落盘不打印；spec 为 selfScene:false 自管隔离 context，不调用 initTestEnv/GM。"
  },
  {
    "module": "./b02-dev-b02-01.mjs",
    "kind": "ui",
    "summary": "ROW-181 隔离 incognito 主菜单/建角页验证共享能力：legacy 联机入口 /game/?online&backend=local（当前产品唯一可见主菜单的联机路径：main.ts:264,300,1148-1149 非 realmMode → waitForStartMenu；realm ?realm-online=1 直接 startRealmClient 登录框无主菜单）、realm 入口 /game/?realm-online=1（gameEntryUrl 保留）、隔离 context 打开与关闭、主菜单/流程/建角页 DOM 只读状态（main-menu-view、出发按钮、opening video、profile-onboard-view、角色名输入、性别/大区组、错误提示、loading）、产品状态轮询（主菜单/建角/视频/loc）、真实点击与键盘聚焦/清空/输入、同源 POST /api/realm/login 一次性随机 gap_b02_ dev 账号（token 仅内存注入 sessionStorage，不落盘/不打印）、profile.view 权威读取、prepareIsolatedOnboard 统一建角前置（legacy 入口 + allowLegacyNoAccount 回退：dev 账号 activation-required/不可用时走 legacy 无账号建角页并记录 accountNote，不伪造激活）、加载页页面侧 80ms 采样器、legacyCsvDiff 摘要（regionOptions:[] 无大区控件、legacy 默认 Drifter / realm 默认空）。",
    "exports": [
      "gameEntryUrl",
      "gameOrigin",
      "legacyMenuEntryUrl",
      "openIsolatedGame",
      "readMainMenuState",
      "readFlowState",
      "readOnboardState",
      "waitMainMenu",
      "waitOnboard",
      "waitLoc",
      "waitVideoPlaying",
      "clickMainMenuRun",
      "clickOnboardRun",
      "focusOnboardCallsign",
      "clearCallsign",
      "typeCallsign",
      "fillCallsignAndVerify",
      "createDisposableDevAccount",
      "injectRealmSession",
      "readProfileViaApi",
      "prepareIsolatedOnboard",
      "installLoadingSampler",
      "stopLoadingSampler",
      "closeIsolated",
      "summarizeOnboardLegacyDiff"
    ],
    "notes": "只读/真实键鼠；隔离 context 不读写 lane 页面存储；dev 凭据与 token 不打印不落盘不触碰 lane/池账号；无 GM/无 travel.go/无 TP。2026-12-18 更新：新增 legacyMenuEntryUrl；prepareIsolatedOnboard 改用 legacy 入口并支持 allowLegacyNoAccount（ROW-183/184 使用）；ROW-181/182 显式传 legacyMenuEntryUrl；源码事实 net/realmClient.ts:1697-1730、main.ts:1148-1149,1197-1230、ui/panels/servers.ts:701,745。未 E2E。"
  },
  {
    "module": "./b02-dev-b02-02.mjs",
    "kind": "ui",
    "summary": "ROW-182 主菜单刷新与建角提交共享能力：reloadAndWaitMainMenu（page.reload 等价 F5 → 主菜单恢复轮询 + 负面观察窗 + 前后状态）与 submitOnboardAndObserve（先装页面侧 80ms 加载页采样器再真实点击建角页出发，ACE/审核不可用退避重试 ≤4 次，Node 150ms 轮询首次见加载页即回调截图，轮询 locId=prison 且 loading 隐藏；返回 click/attempts/loadingFirst/samples/finalFlow/errorText 等）。",
    "exports": [
      "reloadAndWaitMainMenu",
      "submitOnboardAndObserve"
    ],
    "notes": "复用 ./b02-dev-b02-01.mjs 与 ./b01-dev-b01-01.mjs#readLoadingScreen；等待全部产品状态驱动；未 E2E。"
  },
  {
    "module": "./b02-dev-b02-03.mjs",
    "kind": "state",
    "summary": "ROW-183 服务器大区控件探测：regionControlSummary 读取 realm 建角页 [role=group][aria-label=服务器大区] 与 eu/use 选项 aria-pressed/is-selected 状态并附源码差异说明；clickRegionAndVerify 在控件存在时真实点击目标选项并轮询目标选中/另一项未选中（当前 realmIdentity=true 建角页 regionOptions=null → 控件不可见，0008/0009 state skip）。",
    "exports": [
      "regionControlSummary",
      "clickRegionAndVerify"
    ],
    "notes": "只读探测 + 真实点击；不伪造控件；复用 ./b02-dev-b02-01.mjs#readOnboardState；未 E2E。"
  },
  {
    "module": "./b02-dev-b02-04.mjs",
    "kind": "ui",
    "summary": "ROW-184 空代号点出发拦截验证：clearCallsignToEmpty（真实点击输入框 + Ctrl+A + Backspace 并轮询回读为空）与 submitEmptyAndObserve（先装页面侧 80ms 加载页采样器再真实点击建角页出发，1.2s 负面观察窗内轮询 loading 是否出现与错误提示，返回 before/after/flowBefore/flowAfter/loadingSeen/errorTextDuring）。",
    "exports": [
      "clearCallsignToEmpty",
      "submitEmptyAndObserve"
    ],
    "notes": "复用 ./b02-dev-b02-01.mjs 与 ./b01-dev-b01-01.mjs#readLoadingScreen；不硬判错误文案原文（记 summary）；未 E2E。"
  },
  {
    "module": "./b09-dev-b09-01.mjs",
    "kind": "state",
    "summary": "B09 外观面具/联机涂装共用能力（ROW-426~429）：读取外观权威状态（身份/masked/maskLook/look/weaponSkins/storageMask/storageWeaponSkins）与面板 UI 状态（skins hub tabs、角色槽位与选项、武器卡与涂装项、stage）；ESC 菜单打开外观面板（__panels.open 兜底）与切换 character/weapons tab；选 mask 槽/选项并点应用轮询落库；未拥有/禁用项点击尝试；佩戴中切换与 finally 恢复走产品命令 shop.setLook/shop.setWeaponSkin（非 GM）；按 T 戴面具（act+holdKey aliveProbe:false）；page.reload 等价刷新 + waitSceneReady/waitPendingClear 续档。",
    "exports": [
      "APPEARANCE_STORAGE_KEY",
      "DEFAULT_MASK_BY_SEX",
      "MASK_LOOK_OPTIONS",
      "readAppearanceAuthority",
      "effectiveMaskId",
      "readAppearanceUi",
      "openAppearancePanel",
      "selectSkinsTab",
      "ensureMaskSlot",
      "readMaskOptions",
      "selectMaskOption",
      "applyLookAndWait",
      "attemptOptionClick",
      "switchLookByCommand",
      "setWeaponSkinByCommand",
      "restoreMaskLookToBaseline",
      "selectWeaponFinishAndApply",
      "pressMaskKey",
      "reloadAndResumeScene",
      "closeAppearancePanel"
    ],
    "notes": "复用 ui-menu/poll/guard/input/b11-dev-b11-01#closeSkinsPanel/start#waitSceneReady/pending#waitPendingClear；面板 DOM 操作不经 guard.act；仅切换/恢复外观走产品命令 shop.setLook/shop.setWeaponSkin；GM 仅 ensureCivilian/god-guard（spec 侧）。"
  },
  {
    "module": "./b02-dev-b02-09.mjs",
    "kind": "ui",
    "summary": "ROW-189 迈阿密进城与城市抽样能力：读冷启动会话/token（不打印不落盘）、同浏览器上下文新建页签并内存注入 sessionStorage→关闭旧页→计时导航 resume URL→initTestEnv 归一进入 roam；同会话 enterScene(motel→roam) 分别计时；读 M 局部地图片区标签（8 个 .rn-pc-cm-district + data-wx/wz/屏幕矩形）与自身位置标记 player:me（is-me/data-wx,wz/style left/top% + worldToMap 投影误差 + 世界/屏幕最近片区）；读 HUD 身份角色胶囊 .rn-pc-vitals-pill-text 与 Tab inventory 面板身份；普通游客真实按 1+左键开火前后 weapon.active/lastShotT 快照。",
    "exports": [
      "EXPECTED_DISTRICTS",
      "resumeUrlOf",
      "readColdSessionInfo",
      "coldStartEnterMiami",
      "measureSameSessionReentry",
      "readCityMapDistrictSnapshot",
      "openMapForRow",
      "closeMapForRow",
      "readIdentityHudSnapshot",
      "openTabInventory",
      "closeTabInventory",
      "attemptFireAsCivilian"
    ],
    "notes": "产品锚点：ui/panels/map.ts:427-430,690-691；city-map-view/ground.ts:153,180；markers.ts:344,361-368；ui/localMap.ts:94-96 worldToMap；ui/hudStatus.ts:43-62；vitals/index.ts:132-156；core/world/combat.ts:1311-1319 fireBlock civilian。复用 env-init/scene/guard/b01-dev-b01-12(openLocalMap/closePanelSafe)/identity/mask/session。冷启动新页与旧页不并存（避免同 profile 双游戏 tab 互顶号）；token 仅内存注入不写 summary/日志。未 E2E。"
  },
  {
    "module": "./b02-dev-b02-10.mjs",
    "kind": "ui",
    "summary": "ROW-190 城内行走/门洞记录/搜刮销赃取现能力：运行时扫室内/室外/桥上/桥下四类可行走落点（groundAt+surfaceSupportAt+isOnElevatedDeck+standable/净空）；真实 W 分层行走（planMoveRunway 收紧时长，前后层/地面/zone/存活采样）；从 spawns 锚点沿街逐段真实行走采样并分类掉地/落水/实体重叠疑似穿墙/卡住；门洞真实开门+穿门尝试（readDoor/open/toggle/zone）；新鲜容器搜刮（cooldown/isConsumed/city_camera 距离排序、prepareCityLootStand+E+waitPendingZero+取 1 件可售物品+守恒+markConsumed）；销赃人面板（全选/双击背包格入待售+完成交易+轮询背包减少与现金区 data.cash 增加）；现金区长按 E 领取（collect 动作与 g.p.cash/现金区余额轮询）。",
    "exports": [
      "itemInfo",
      "isSellableItem",
      "readLayerPlayerState",
      "discoverWalkSpots",
      "walkLayerSegment",
      "readStreetSample",
      "recordStreetSegments",
      "tryDoorWalkThrough",
      "pickDoorTargets",
      "readEconomySnapshot",
      "readCashZoneState",
      "pickFenceTargets",
      "readFencePanelState",
      "openFencePanel",
      "stageFenceGoods",
      "clickFencePrimary",
      "waitFenceSettlement",
      "prepareCashMenuStand",
      "holdCashClaim",
      "lootOneSellableContainer"
    ],
    "notes": "产品锚点：core/world/location.ts:762-860,2116-2130；geom.ts:595-623；actionInterrupt.ts:105；drops.ts:637-725 door；city/index.ts:1641-1748 city_fence；cashSettlement.ts:29-55,174-180,239-338,393-418；ui/panels/fenceView.ts:163-320；fence-trade-view/index.ts:138-146,276-308,353。复用 env-init/guard/start/input/motion/door/container/loot-state/loot-interact/multi-option/mask/god-guard/resource-budget/b01-dev-b01-12/security-case。TP 仅点位构造 setup（summary.gm 记录）；一次性容器 markConsumed；红名由 spec beginGodGuard/restoreGodGuard 成对守卫。未 E2E。"
  },
  {
    "module": "./b02-dev-b02-11.mjs",
    "kind": "ui",
    "summary": "ROW-191 迈阿密警局前台拉美西斯与免费诊所源码口径能力：全量扫描 Miami inter（def.inter+live 按 id 去重）与 zones，统计 clinics/clinicByLabel/policeDesks/zonesClinic/zonesHospital/zonesPolice/mapDistricts；运行时定位 policedesk（不写死坐标）并读产品世界菜单模型（preparePoliceStationSpot 优先，失败回退 prepareCityLootStand；readLootMenu/waitLootMenu）；真实按 E 交互一次并轮询面板/toast/菜单回执；关闭警局相关面板（closePanelSafe policeEquip/policeDuty/policedesk/dialogue + closePanels）。",
    "exports": [
      "readPoliceInteractionState",
      "scanMiamiServices",
      "preparePoliceDeskMenu",
      "interactPoliceDeskOnce",
      "closePolicePanels"
    ],
    "notes": "源码冲突已按总控 2026-12-18 口径落地：miami-gameplay.gen.json 无 clinic 交互点（仅 policedesk=拉美西斯）；miamiBuildings.ts:145 医院不可进不挂诊所；mapBuildings.ts:349-353 医院暂不提供城内诊所治疗；clinic 只在 lootybay.ts:599-605（旧 city 不可达且为即时治疗无面板）与旧 motel.ts（motelV2 正式构造无 clinic）。旧 CSV「免费诊所交互打开显示可用服务」记 legacyCsvDiff/info，不伪造交互、不判产品 bug。复用 env-init/closeIntro/ensureInput/closePanels/openLocalMap/closePanelSafe/b00-dev-b00-07/preparePoliceStationSpot/loot-interact/stand/multi-option/guard。未 E2E。"
  },
  {
    "module": "./b09-dev-b09-05.mjs",
    "kind": "state",
    "summary": "ROW-430 全局州地图能力：读组队信息（realm.party.party.members 数/leader/openid）、读目的地信息卡文本与按钮、读当前地图选择态（扇区/地点/据点格/信息卡）、经 leaveToRealmMap 进入全局地图并等 realm-map-view/map/zoom 就绪、真实鼠标点击 pin 选中目的地并等信息卡、真实鼠标悬停扇区/图层候选点并轮询 .rn-pc-rm-hover-svg region 轮廓（dLen>0）、收尾 travel.go 回场景。复用 realm-map.mjs 的 readRealmMapState/readRealmHover/enterRealmMap/clickRealmPoint/pickCleanMarker/pickLayerPoints。",
    "exports": [
      "readRealmPartyInfo",
      "readRealmCardText",
      "readRealmSelection",
      "openRealmMapPage",
      "selectDestinationPin",
      "hoverRealmRegion",
      "restoreRealmMapToScene"
    ],
    "notes": "全局地图 GUI 不走 guard.act（stateMap 被 input.mjs 判 blocked），就绪后直接 page.mouse；等待均 pollUntil 产品 DOM/SVG 状态；不写死坐标。"
  },
  {
    "module": "./b09-dev-b09-06.mjs",
    "kind": "state",
    "summary": "单机/联机 ESC 菜单能力新增 waitEscInputReady：轮询产品 input.isLoadingOverlayVisible 与 loading-screen 元素直到输入门禁解除，供 openEscMenuByKey 在 loading 遮罩/切场后按真实 Esc。",
    "exports": [
      "ESC_PANEL_SEL",
      "soloGameUrl",
      "readSoloState",
      "openSoloGame",
      "soloTravelTo",
      "soloBackendGm",
      "setSoloGodState",
      "beginSoloGodGuard",
      "restoreSoloGodGuard",
      "soloPrepareCuffed",
      "readEscMenuDetailed",
      "readVisiblePanelIds",
      "waitEscInputReady",
      "openEscMenuByKey",
      "closeAllVisiblePanels",
      "clickEscMenuItem",
      "waitPanelVisible",
      "readToasts",
      "grantClipboardPermissions",
      "installClipboardProbe",
      "readClipboardProbe",
      "readClipboard",
      "clickCopyUidAndObserve",
      "shortOpenId"
    ],
    "notes": "openEscMenuByKey 先等 waitEscInputReady（input.ts:335-338,925 loading 时 onKeyDown 首行 return），再按 Esc；失败返回 inputReady/panels/reason 供诊断。"
  },
  {
    "module": "./g6-dev-g6-01.mjs",
    "kind": "ui",
    "summary": "ROW-341 火烈鸟礁 exit_w（跨海港口大桥）步行/驾车菜单能力：读角色/附近车辆/读条状态（loc.vehicles + loc.player.vehicle + exit inter）；分析世界菜单两出口项（id=use 文本打开全局地图 / id=roam 文本前往迈阿密海滨特区，非 blocked 且步行 targetId 空或驾车 targetId=exit_w）；轮询菜单出现；按 index 真实滚轮选中；步行动态站位（b00-03 findExitStand→tpToPoint→faceTarget）；驾车动态构造（findCarSpawnStandNearExit→TP→gmCall spawnVehicle(rental)→真实菜单 enter+E 上车/失败 boardVehicleByCommand 兜底→faceTarget(exit)→等驾车世界菜单）；收尾长按 E 下车+关闭面板。",
    "exports": [
      "EXIT_ID",
      "readEscapeState",
      "readRidingState",
      "analyzeExitMenu",
      "waitMotelExitMenu",
      "selectMenuOption",
      "prepareWalkAtMotelExit",
      "prepareDriveAtMotelExit",
      "exitVehicleCleanup"
    ],
    "notes": "源码锚点：motelV2.ts:139-142 exit_w 跨海港口大桥；drops.ts:852-889 motel 出口菜单两项；menu.ts:102-107 驾车世界菜单附加 exit 选项 targetId；tools.ts:386-401 gmSpawnVehicle；levelBlueprints.ts:520-521 出口半径。复用 b00-dev-b00-03（readEscapeState/findExitStand/findCarSpawnStandNearExit/readInteractKey/closeResidualPanels）、g2-dev-g2-02#boardVehicleByCommand、vehicle-case#exitVehicle、gm.mjs#gmCall、multi-option。只验证菜单不按 E 执行离开（防跨图不可逆）；GM 刷车仅 setup。未 E2E。"
  },
  {
    "module": "./g6-dev-g6-02.mjs",
    "kind": "ui",
    "summary": "ROW-342 迈阿密城市撤离节点能力（G6-03/04 复用）：运行时枚举城市 exit（exit_west/exit_east，优先 exit_west）；读城市撤离综合状态（locId/kind/player/inCar/action/loadingVisible/panels/exit 半径/距离/引导文本/guide stats）；分析/等待/选中「撤离区」菜单（步行 title 含撤离区 + id=use 文本含离开 非 blocked；驾车载具菜单附加 targetId=exitId 的同项，真实滚轮按 index 选中）；步行动态站位（findExitStand→tpToPoint→faceTarget）；驾车动态构造（findCarSpawnStandNearExit/fallback→TP→gmCall spawnVehicle(rental)→真实菜单 enter+E/ctl.vehicle 兜底→faceTarget(exit)）；按住 E 读条并观测 cast/loading/framenavigated 直到到达 motel；到达判定（locId=motel、loading 隐藏、waitPendingClear）；到达 motel 后真实多方向 W 自由移动探测；落点安全区读取；收尾长按 E 下车/关面板。",
    "exports": [
      "pickCityExit",
      "readCityExitState",
      "analyzeCityExitMenu",
      "waitCityExitMenu",
      "selectCityExitUse",
      "prepareWalkToCityExit",
      "prepareDriveToCityExit",
      "readCityNearbyCars",
      "holdCityExitAndObserve",
      "waitArriveMotel",
      "probeFreeMove",
      "readMotelLanding",
      "exitVehicleAndClose"
    ],
    "notes": "源码锚点：cityMaps.ts:58-73 MIAMI_EXITS（exit_west/exit_east）；miami-base.ts:608-622；drops.ts:852-889 撤离区菜单 title/离开/1.5s hold；menu.ts:102-107 驾车附加 exit 选项；location.ts:5206-5253 leaveExit；realmScene.ts:1295-1300 city→tavern pageHop；guide.ts:247-251 return_motel 标题（仅 info 记录）；garage.ts:1444-1520 驾车/步行离城车辆处理。跨图不可逆，失败即停；GM 刷车/TP 仅 setup；未 E2E。"
  },
  {
    "module": "./g6-dev-g6-03.mjs",
    "kind": "ui",
    "summary": "ROW-343 城市撤离资产对账能力：读玩家资产快照（cash/deposit/bag 按 id 件数/vehicles+vehicleUid/cargo+cargoTrace/stats/guideDone，只读权威字段）；diff 前后快照（cashDelta/depositDelta/bagDiff/vehiclesCountDelta/vehicleUidsEqual/cargoChanged/cashConverted）；读全部 city_cash 投影明细与合计（data.cash/owners/byOwner）；ensureAllPendingClaimed 多轮现金区领取清零；stageClaimedGoodsSetup 产品链（搜刮容器→销赃成交→现金区领取→全部归零，带阶段 hooks 供截图）；并再导出 g6-dev-g6-02 城市撤离节点与 readEconomySnapshot。",
    "exports": [
      "pickCityExit",
      "readCityExitState",
      "analyzeCityExitMenu",
      "waitCityExitMenu",
      "selectCityExitUse",
      "prepareWalkToCityExit",
      "prepareDriveToCityExit",
      "readCityNearbyCars",
      "holdCityExitAndObserve",
      "waitArriveMotel",
      "probeFreeMove",
      "readMotelLanding",
      "exitVehicleAndClose",
      "readEconomySnapshot",
      "readAssetSnapshot",
      "diffAssetSnapshots",
      "readAllCashZones",
      "ensureAllPendingClaimed",
      "stageClaimedGoodsSetup"
    ],
    "notes": "源码锚点：core/state.ts PlayerState cash/deposit/inv/vehicles/vehicleUid；city/index.ts:4369-4385 partLocation/leaveLocation（不转换 cash/deposit）；garage.ts:1444-1520 partLocation；cashSettlement.ts:174-180/206-227/239-338/393-418；GM 仅增量 cash/deposit（backend/remote/gm.ts:22-25、server/gamesvr/room.ts:6089-6147），0171 旧 800/500 记 legacyCsvDiff，按实际基线断言往返不变。跨图/领取不可逆，失败即停；未 E2E。"
  },
  {
    "module": "./g6-dev-g6-04.mjs",
    "kind": "ui",
    "summary": "ROW-344 再出发进城待领货款归零能力：stageAndClaimOneLot（复用 G6-03 stageClaimedGoodsSetup 的产品链：容器搜刮→销赃成交→现金区领取→全部现金区归零，带阶段 hooks 供截图）；readCashTotalsAfterReenter（再次进城后读取所有 city_cash data.cash 投影合计、现金、身份、场景）；并再导出 g6-dev-g6-03/02 城市撤离与现金区资产能力。",
    "exports": [
      "pickCityExit",
      "readCityExitState",
      "waitCityExitMenu",
      "selectCityExitUse",
      "prepareWalkToCityExit",
      "holdCityExitAndObserve",
      "waitArriveMotel",
      "exitVehicleAndClose",
      "readAllCashZones",
      "ensureAllPendingClaimed",
      "readAssetSnapshot",
      "diffAssetSnapshots",
      "readEconomySnapshot",
      "stageAndClaimOneLot",
      "readCashTotalsAfterReenter"
    ],
    "notes": "源码锚点：cashSettlement.ts:174-180 projectCashZoneData（data.cash=active lots remaining）、206-227 putCash、239-338 settle（addCash 只发一次）、393-418 city_cash；host.ts:4522 客户端剥离 cashSettlement；city/index.ts:4369-4385 离城清 cityRun/wanted 不改 ledger；miami.ts:24-35 再进城；realmScene.ts:1295-1300 city→tavern。一次性容器预算+不可逆领取/跨图，失败即停；GM 仅锁血/身份恢复；未 E2E。"
  },
  {
    "module": "./g3-dev-g3-01.mjs",
    "kind": "ui",
    "summary": "ROW-271~274 联机自有据点（sharedEstates）基地基础能力：读自有地块/住宅摘要（profile.sys.homes/onlineHomestead/base.plots）；ensureOwnPlotAndHome（无自有地块时 GM rent1 免地契租地 setup，失败 fallback base_prepare_rentals，reenter motel 同步 homes 与建筑投影）；enterOwnSettlement（产品 travel.go + 真实 locId=settlement:<st> 轮询，规避 travel.mjs destOf('stN') locId 不一致）；读据点运行态/建筑投影/交互点（zone/basepanel panel_<uid>/structurepart/basefixture/plotsign/solids）；站规划桌（standAtPlanningTable 拖车 canSeeTrailerPlan 北墙内侧偏移）、站地块告示牌（standAtPlotSign 读 prompt/菜单文本）、站自有建筑（prepareCityLootStand 1.3m）；读土地规划面板（plot-scheme-view 槽位/统计/inspector 动作/分段候选）与建筑面板（building-board-view 五页签 fields）；openOwnBuildingPanel（ctl.interact 菜单选页签 + 等 ledger 内容就绪）、关闭面板；真实按键 pressWorldKey（KeyB）/pressInteractKey；GM 物品/现金补足与签收（giveItemsAndClaim/ensureCashAtLeast）与背包基线清理；找非本人地块（findForeignPlot）与 TP 到地块内（tpInsidePlot）。",
    "exports": [
      "SETTLE_UI_SEL",
      "readOwnBaseState",
      "readBaseRuntime",
      "pickOwnBuilding",
      "ensureOwnPlotAndHome",
      "readInvCounts",
      "readPlayerCash",
      "giveItemsAndClaim",
      "ensureCashAtLeast",
      "readPropertyView",
      "refreshPropertyView",
      "storageOf",
      "storageUsedSlots",
      "enterOwnSettlement",
      "tpInsidePlot",
      "readPlotSchemePanel",
      "readBuildingPanel",
      "openOwnBuildingPanel",
      "closeBuildingPanel",
      "closeBuildPanel",
      "closeVisiblePanels",
      "pressWorldKey",
      "pressInteractKey",
      "readMenuState",
      "readHudPrompt",
      "readUiSnapshot",
      "cleanupItemBaseline",
      "readLoading",
      "standAtPlanningTable",
      "standAtPlotSign",
      "selectPlotTile",
      "findForeignPlot"
    ],
    "notes": "源码锚点：room.ts:6981-6992 settlement:stN；world.ts:109-131 homesView/myPlotId；structureParts.ts:32-40,63,103-108 planning 菜单/planningOnly；base/index.ts:86-92,397-421 withinPlotControls/plotsign prompt/basepanel menu；plotScheme.ts:41-43,100-185,206-258；baseBuilding.ts:400-620 sharedEstates 模型；ui 组件 station-board/station-panel-shell/building-board-view/storagePane/cashPane/cargoPane DOM；trailerPreset.ts:11-21 canSeeTrailerPlan；gm/estate_actions.go rentPlotTx。仅 GM setup/清理（rent1/现金/物品），不写死坐标。本模块供 ROW-271/272/273/274 复用；ROW-271 独占 spec 另用本模块。未平台 E2E。"
  },
  {
    "module": "./g3-dev-g3-02.mjs",
    "kind": "ui",
    "summary": "ROW-272 建筑面板五页签与储物存取辅助（基于 g3-dev-g3-01）：TAB_PAGES（use→security 安保 / modules 修改方案 / storage 储物 / cash 热钱 / cargo 货物）；tabHasContent/tabErrorSummary 页签内容与空白/报错判据；storageActionsOf/storageUiSummary 读 put:<item>/take:<item> 按钮；selectStorageUnit 选中「建筑储物」单元（sharedEstates 动作组仅在 selection.container==='storage' 时渲染）；waitPanelAction/clickPanelAction 等按钮出现并真实点击；waitStorageItemState 轮询 propertyView.estate.storage[slot].items 与 g.p.inv 计数；depositItemViaStorageTab/takeItemViaStorageTab 存入/取出 1 件并核对权威 delta；selectCashDirection/clickCashPrimaryAndObserve 热钱页方向切换点主按钮并观察建筑热钱/随身现金变化；storageCapFor（items-weapons.json storageRows×6，bld_trailer=24）。",
    "exports": [
      "STORAGE_ITEM",
      "TRAILER_STORAGE_CAP",
      "STORAGE_ROWS_BY_ITEM",
      "SLOTS_PER_ROW",
      "storageCapFor",
      "STORAGE_STACK",
      "TAB_PAGES",
      "tabHasContent",
      "tabErrorSummary",
      "storageActionsOf",
      "selectStorageUnit",
      "waitPanelAction",
      "clickPanelAction",
      "waitStorageItemState",
      "depositItemViaStorageTab",
      "takeItemViaStorageTab",
      "selectCashDirection",
      "clickCashPrimaryAndObserve",
      "storageUiSummary"
    ],
    "notes": "源码锚点：buildingPages.ts:2-16；baseBuilding.ts:400-620（put:/take: 动作组、cash deposit primary）；storagePane.ts data-unit/aria-pressed；realmInteraction.ts:118 put:/take:；workshop.go:448-478 estateTransfer 容量；items-weapons.json bld_trailer storageRows=4、watch stack=1；config.ts:12 slotsPerRow=6。依赖 ./g3-dev-g3-01.mjs（需先合并）；ROW-272/273 使用本模块。未平台 E2E。"
  },
  {
    "module": "./g3-dev-g3-03.mjs",
    "kind": "ui",
    "summary": "ROW-273 离开据点再回来核对建筑/储物/现金辅助（基于 g3-dev-g3-01/02）：captureBasePersistSnapshot 取权威快照（refreshPropertyView.estate.buildings/parents/storage[slot].items/cash/usedSlots + 背包 watch + 场景建筑挂载）；compareBaseSnapshots 对比离开前/返回后并返回差异数组（buildings/storageItems/usedSlots/storageCash/invWatch/runtimeBuilding zone/panel/solids）；leaveToMotelAndReturn 产品 travel.go 离开到 motel（确认 locId=motel，onAtMotel 回调取证）再 enterOwnSettlement 返回自有据点（真实 locId=settlement:<st>）；persistBudgetSummary 容量与前后值摘要。",
    "exports": [
      "captureBasePersistSnapshot",
      "compareBaseSnapshots",
      "leaveToMotelAndReturn",
      "persistBudgetSummary"
    ],
    "notes": "源码锚点：core/realm.ts:335-365 PropertyView/Estate；realmScene.ts:1203-1208 receivePropertyView；backend/remote/economy.ts:79-93；property.ts:38-50 propertyViewPlot 需站地块 zone 内或告示牌 6m；scene.mjs enterScene(motel)；room.ts:6981-6992 settlement:stN。依赖 ./g3-dev-g3-01.mjs 与 ./g3-dev-g3-02.mjs；ROW-273 使用。现金 seed 走 base.deposit（put_cash 本地 server HEAD 缺失风险已在 spec 保留硬失败证据，不放宽）。未平台 E2E。"
  },
  {
    "module": "./g3-dev-g3-04.mjs",
    "kind": "ui",
    "summary": "ROW-274 地块建造、预览中断与模块安装辅助（基于 g3-dev-g3-01）：CHEMLAB_ID=bld_chemlab 当前名「芯片车间」（旧化学实验室）；MODULE_ORDER 光刻机 bench_reactor_1/刻蚀机 bench_freezer_1/薄膜沉积机 bench_labtable/激光划片模组 lab_scale；readBuildLedger 读 estate.buildings/parents；freeAnnexSlots/findOwnChemlab/estateModulesOf；selectPlotSlot/choosePlotCandidate 在 build 面板选槽位与候选；openBuildPanelByB（真实 KeyB，withinPlotControls 内）；waitEstateBuilding/installBuildingViaBuildPanel 点主按钮安装并等账本槽位落库 + 背包扣件；readGhostState 读 loc.ghost；previewAndCancelPlacement 预览摆放→ghost 出现→真实 Escape 取消→ghost 消失且不扣件；installModuleViaPanel 在 building 面板 modules 页真实双击背包格（bagUse→base.install）安装模块，未命中退避后以同一产品命令 base.install 兜底并记录 via；installModuleViaCommand/readModuleInstallState/waitModuleInstalled。",
    "exports": [
      "CHEMLAB_ID",
      "CHEMLAB_NAME",
      "CHEMLAB_NAME_LEGACY",
      "MODULE_ORDER",
      "ANNEX_SLOTS",
      "readBuildLedger",
      "estateModulesOf",
      "freeAnnexSlots",
      "findOwnChemlab",
      "selectPlotSlot",
      "choosePlotCandidate",
      "openBuildPanelByB",
      "waitEstateBuilding",
      "installBuildingViaBuildPanel",
      "readGhostState",
      "previewAndCancelPlacement",
      "installModuleViaCommand",
      "readModuleInstallState",
      "waitModuleInstalled",
      "installModuleViaPanel"
    ],
    "notes": "源码锚点：basePlan.ts:4-21 槽位/ANNEXES；controls.ts:82 build=KeyB place=plot；plotScheme.ts:146-185 preview 动作、403-410 base.construct；base/index.ts:712-743；placement.ts:248-305 attachBuilding/placement.begin/key；baseBuilding.ts:436-479,846-866 shared modules 页与 installFromBag；buildingBoard.ts:305-322 chem 空槽；benchInstallation.ts:19-48 芯片设备仅 bld_chemlab/同类唯一/升级件需父台；estateCommands.ts:51-65 base.install；items-weapons.json 名称。依赖 ./g3-dev-g3-01.mjs；ROW-274 使用。GM 物品仅 setup 并清理背包增量；已建芯片车间/模块为持久资产不回滚。未平台 E2E。"
  },
  {
    "module": "./g6-dev-g6-05.mjs",
    "kind": "ui",
    "summary": "ROW-345 火烈鸟礁 exit_w 选择「前往迈阿密海滨特区」并记录落点能力：analyzeMotelRoamMenu（读取/校验 motel exit 菜单 roam 项文本与 blocked）；prepareRoamSelection（复用 G6-01 prepareWalkAtMotelExit 动态站位→faceTarget→waitMotelExitMenu→真实滚轮选中 roam）；holdRoamExitAndObserve（guard.act 按住交互键观测 action{itId=exit_w,t}/loadingVisible/framenavigated→waitForLocId(roam)+loading 隐藏+waitPendingClear）；readMiamiLanding（只读 loc/player/identity/inCar/vehicle/zone/最近 miami_enter_* 入口组与距离/MIAMI_ENTRIES 片区映射/最近 mapDistricts 锚点/stats）；exitVehicleIfAny（收尾）；并再导出 readEscapeState。",
    "exports": [
      "EXIT_ID",
      "readEscapeState",
      "MIAMI_ENTRY_LABELS",
      "analyzeMotelRoamMenu",
      "prepareRoamSelection",
      "holdRoamExitAndObserve",
      "readMiamiLanding",
      "exitVehicleIfAny"
    ],
    "notes": "源码锚点：motelV2.ts:139-142 exit_w；drops.ts:609-611,840-889 exit 菜单/读条 1.5s hold/canMove/done→travel.go roam；travel.ts:145-190；miami.ts:24-35 destination roam pick=enterCity civilian；city/index.ts:466-486 pickMiamiEntry；cityMaps.ts:10-30,74-81 16 组入口；miami-city.ts:897-906 spawns；worldOpening.ts:11-20 人行道横移；host.ts:1408-1419 handoff。跨图进迈阿密不可逆，失败即停；不预设入口组/车内落点；未 E2E。"
  },
  {
    "module": "./g6-dev-g6-06.mjs",
    "kind": "ui",
    "summary": "ROW-346 驾车切图后乘员/车辆计数观测能力：readPassengerCapability（只读判定单账号乘客构造不可行及源码原因：无第二真人玩家/GM bot 无入座接口/canShareVehicle 同队限制）；readSceneOccupantsVehicles（读 loc 车辆明细/乘员座位/玩家座位/名下 uid 车辆实体/重复 uid/vehicleUid/walkIntoMotel）；observeDriveExitHandoff（复用 G6-02：pickCityExit→prepareDriveToCityExit→waitCityExitMenu(inCar)→selectCityExitUse→holdCityExitAndObserve 真实按住 E 读条/loading/nav→到达 motel，带 hooks 截图，返回切图前后乘员车辆快照）；并再导出 G6-02 城市撤离节点能力。",
    "exports": [
      "readPassengerCapability",
      "readSceneOccupantsVehicles",
      "observeDriveExitHandoff",
      "pickCityExit",
      "prepareDriveToCityExit",
      "waitCityExitMenu",
      "selectCityExitUse",
      "holdCityExitAndObserve",
      "waitArriveMotel",
      "exitVehicleAndClose",
      "readCityExitState",
      "readCityNearbyCars"
    ],
    "notes": "源码锚点：vehicle.ts:748-790 canShareVehicle/pickSeat；boarding.ts:43-113；garage.ts:1297-1305,1318-1442,1444-1521（自有 uid 车随行/无 uid GM 车 walkIntoMotel/removeVehicle 防复制）；tools.ts:386-401,999-1073；host.ts:1408-1419,1560-1600（乘客 token 仅真实玩家）。单账号无法构造带乘客车辆，按 data-precondition(state) skip 如实上报；GM 车为运行时实体；未 E2E。"
  },
  {
    "module": "./g6-dev-g6-07.mjs",
    "kind": "ui",
    "summary": "ROW-347 银行外库/黄金库阶段能力：readVaultState（读 heist_bank/heist_gold phase/left/坐标/半径/距离/zone、bank_vault_door/gold_vault_door locked/unlocked/open/stuckOpen、玩家位置+zones、库存 drill/idcard_bank、city heists/buildings 冷却与 toast/action）；isVaultFreshIdle（fresh 判定）；readVaultMenu（readMenuModel 包装，支持 atTarget 只读菜单 oracle 验证未开外库时黄金库 blocked）；prepareBankSite（listCityLootTargets→prepareCityLootStand 动态站位+菜单轮询）；attemptBankDrill（真实按 E 架设钻机→轮询 bank phase=attempt，带 hooks）；observeLeaveAndReturn（attempt 中 tpAwayFromTarget 离开→返回站位→记录阶段/剩余/菜单与 continues/completed/reset 规则分类）；waitBankOuterOpen（轮询 bank phase=open+bank_vault_door unlocked/open，attempt 被中止回 idle 提前返回）；useGoldCard（站 heist_gold→真实按 E→轮询 gold phase=open+gold_vault_door 开，带 hooks）；analyzeVaultMenu/readMaskStateSafe。",
    "exports": [
      "ARMORY_DOOR",
      "ARMORY_SITE",
      "BANK_DOOR",
      "BANK_SITE",
      "BULETTI_SITE",
      "EGG_SITE",
      "GOLD_DOOR",
      "GOLD_SITE",
      "HEIST_SITE_KEYS",
      "HEIST_TOOLS",
      "analyzeVaultMenu",
      "attemptBankDrill",
      "attemptHeistPlace",
      "claimHeistReward",
      "default",
      "ensureItemCountExact",
      "heistSiteIdOf",
      "heistSiteKey",
      "isHeistFreshIdle",
      "isVaultFreshIdle",
      "observeLeaveAndReturn",
      "prepareBankSite",
      "readMaskStateSafe",
      "readVaultMenu",
      "readVaultState",
      "useGoldCard",
      "waitBankOuterOpen",
      "waitHeistPhase"
    ],
    "notes": "源码锚点：heists.ts:131-133,225-235,242-262,268-315,320-360,618-706,740-830；data/heists.ts:114-170；heist-event-rules.json（outer drill/cast5/attempt120；inner idcard_bank/cast3/attempt0/requiresOuterOpen/lockWithOuter；cooldown10h；bank reset 240s）；drops.ts:618,656-657（vault 门无普通菜单）；buildingReset.ts:617-665 对大劫案楼普通重置跳过 city_heist 机关（不能靠 240s 楼栋重置复位 → 初始非 fresh 直接 state skip）；grandHeist/lifecycle.ts:298、heists.ts:789-830 离城清缴；sceneSnapshot.ts:492-499,880-893 快照持久化未实测；miami-gameplay.gen.json heist 点/门坐标。GM 仅补钻机/身份卡到 1 并收尾回基线；钻机消耗/120s attempt/open/冷却不可回滚；未 E2E。"
  },
  {
    "module": "./g6-dev-g6-08.mjs",
    "kind": "ui",
    "summary": "ROW-348 黄金库身份卡/金条托盘搜刮/未开外库阻挡能力：readGoldRoomPiles（枚举 bank_gold_room 金条托盘 city_pile data.pile=bank_gold_4/blueprintId=bp_pile_bank_gold 的 left/empty/距离/玩家所在 zone）；prepareGoldPileStand（选可用托盘→prepareCityLootStand 动态站位+拿取菜单轮询）；readGoldLootSnapshot（背包 gold_bar 数量+全部金条托盘剩余合计/列表/玩家 zone）；lootGoldPileOnce（真实按 E 搜刮一步→轮询动作结束与 pile left 递减/背包 gold_bar 递增→返回 bagDelta/revealed/actionSeen/菜单）；probeGoldBeforeOuter（未开外库时只读黄金库终端 blocked 菜单 oracle+站到银行案点合法近位+朝黄金库方向真实按 W 靠近锁库门→记录 zones/dist/阶段/toasts，不 TP 穿锁门）；并再导出 G6-07 银行/黄金库能力。",
    "exports": [
      "readVaultState",
      "isVaultFreshIdle",
      "readVaultMenu",
      "prepareBankSite",
      "attemptBankDrill",
      "observeLeaveAndReturn",
      "waitBankOuterOpen",
      "useGoldCard",
      "analyzeVaultMenu",
      "BANK_SITE",
      "GOLD_SITE",
      "BANK_DOOR",
      "GOLD_DOOR",
      "readGoldRoomPiles",
      "prepareGoldPileStand",
      "readGoldLootSnapshot",
      "lootGoldPileOnce",
      "probeGoldBeforeOuter"
    ],
    "notes": "源码锚点：heists.ts:242-262,268-315,320-360,431-453,740-830,940-1045（city_pile 0.75s/拿取/每步 1 gold_bar/left 递减/empty+10h 冷却）；data/heists.ts:283-305,351（PILES.bank_gold_4 3 步×1 gold_bar）；heist-event-rules.json（inner idcard_bank/cast3/attempt0/requiresOuterOpen）；miami-gameplay.gen.json b83_bankgold_g1..g7（zone bank_gold_room left=3）；loot-blueprints.json bp_pile_bank_gold；drops.ts:618,656-657；buildingReset.ts:617-665 普通重置跳过 city_heist 机关（外库/黄金库 open 与冷却不可 GM/240s 复位）。金条托盘消耗/身份卡消耗/开库不可回滚，失败即停；GM 仅补物品到 1 并收尾回基线；未 E2E。"
  },
  {
    "module": "./b09-dev-b09-09.mjs",
    "kind": "ui",
    "summary": "ROW-434~437 联机聊天核心能力：读在线聊天面板完整状态（面板/卡片、tab 列表与选中、输入框 value/disabled/focused/maxLength、消息行 sender/text/self/system、permission/disabledHint、发送按钮、可见面板）；真实 Enter 打开/关闭面板（Escape 循环 + closeAllVisiblePanels 兜底）、点击 tab 切频道并等 aria-selected、聚焦输入框、键盘输入文本、Enter 发送并轮询记录新增且文本一致/输入清空（返回 freshMessages/matched/toasts）；世界输入守卫快照（位置/武器/弹药/lastShotT/现金/背包/面板/世界菜单/聊天开合）与差分（noMove/noFire/noTrade）；联机小队快照与产品大厅接口 realm.command party.create 建 1 人小队（回退 transport.rpc + refreshDomains）及 leaveParty 退出；唯一聊天文本与状态摘要。",
    "exports": [
      "CHAT_PANEL",
      "CHAT_TAB_SEL",
      "CHAT_INPUT_SEL",
      "EXPECTED_ONLINE_TABS",
      "readOnlineChat",
      "openChatPanel",
      "closeChatPanel",
      "selectChatTab",
      "focusChatInput",
      "typeChatDraft",
      "submitChatByEnter",
      "sendChatInTab",
      "readWorldInputSnapshot",
      "diffWorldSnapshots",
      "readPartySnapshot",
      "createSoloParty",
      "leavePartySolo",
      "uniqueChatText",
      "summarizeChatState"
    ],
    "notes": "选择器集中 flow（[data-panel=chat] → .rn-pc-sc-card → [data-rn-component=tab-bar] button.rn-pc-tab[data-tab-id] / input.rn-pc-sc-input 或 aria-label=聊天输入 / .rn-pc-sc-log-list .rn-pc-sc-line[data-self][data-system] / .rn-pc-sc-permission/.rn-pc-sc-disabled-hint）；等待全部 pollUntil 产品状态；party.create 仅作「联机档已组队 / 处于小队内」前置 setup（客户端无建队 UI，产品大厅接口），收尾 leaveParty 退出并回读；不直接改产品内部 mirror。"
  },
  {
    "module": "./b09-dev-b09-10.mjs",
    "kind": "state",
    "summary": "ROW-435 频道/身份辅助：读当前身份/帮派/场景（readIdentity，兼容 window.__game 与 link.g）；切指定聊天频道 tab 并读输入可用/受限状态（probeChannelTab：activeTab、tabs、inputDisabled、permissionNote/disabledHint 与可见性、blocked；调用 b09-dev-b09-09#selectChatTab/readOnlineChat）；按记录基线恢复身份并轮询回读（restoreIdentityTo，联机走 flows/gm.mjs#gmIdentity）。",
    "exports": [
      "readIdentity",
      "probeChannelTab",
      "restoreIdentityTo"
    ],
    "notes": "仅供 ROW-435 使用；发送统一复用 b09-dev-b09-09 的 selectChatTab/typeChatDraft/submitChatByEnter；alert 文案只记录，硬断言基于输入禁用/受限提示与消息记录。"
  },
  {
    "module": "./b09-dev-b09-11.mjs",
    "kind": "state",
    "summary": "ROW-436 文本构造与长度观测：按 Unicode 码点计数（codePointLength，与产品 limitByCodePoints/limitChatText 口径一致）；构造 >120 码点的唯一前缀长文本（buildLongChatText，默认 133 码点）；单字符待测文本 Z（buildSingleCharText）；观测输入框与原始文本（observeDraft：rawLen/inputLen/truncated/maxLengthAttr/nonEmpty/limitSource，只记录不硬判阈值）。",
    "exports": [
      "codePointLength",
      "buildLongChatText",
      "buildSingleCharText",
      "observeDraft"
    ],
    "notes": "CSV 0584/0585 明确不判定未定义长度阈值：只记录 rawLen/inputLen/sentLen 与记录内容一致性；CHAT_TEXT_LIMIT 来源仅写 limitSource/summary.limitations。ROW-437 复用本 flow 的 buildLongChatText/observeDraft。"
  },
  {
    "module": "./b09-dev-b09-12.mjs",
    "kind": "state",
    "summary": "ROW-437 聊天守卫站位与 HUD 观测：读 HUD/角色数值组合状态（readChatHudState：.rn-pc-vitals.is-hud 血量卡 track aria-valuenow/armor/pills、罗盘 visible+canvas、快捷栏槽位/空槽、小队队友卡片、体力环/体力条、原始 hp/armor/stamina）；枚举场景交互物候选并按距离排序（listInteractables，不写死坐标）；运行时站到可交互对象前（standNearInteractable：resolveStand + readInReach，最多多候选）；读体力/疾跑状态（readStaminaState）与开阔点按住 W+Shift 疾跑采样（sprintSample，finally 松键）；findOpenSpot+tpToPoint 开阔点归一（prepareRoamRunSpot）；GM selfDamage 后轮询 hp+armor 与 HUD 血量卡/护甲数值同步下降（selfDamageAndObserveHud）。",
    "exports": [
      "readChatHudState",
      "listInteractables",
      "standNearInteractable",
      "readStaminaState",
      "sprintSample",
      "prepareRoamRunSpot",
      "selfDamageAndObserveHud"
    ],
    "notes": "不写死坐标：交互物站位走 resolveStand/readInReach，开阔点走 findOpenSpot/tpToPoint；GM 仅 selfDamage 受击 setup（spec finally gmHeal）；当前源码仅游泳耗体力（movement.ts:518-544），陆上疾跑体力不变按实测写 limitation；1 人小队无队友卡片记录 limitation。"
  },
  {
    "module": "./b04-dev-b04-01.mjs",
    "kind": "ui",
    "summary": "ROW-216~219 警局（policedesk/policeEquip/policeDuty/police_refill）共享只读状态与真实交互能力：readPoliceState（identity/equip/invCounts/现金存款/警局 chest+chestBadges+salaryValue/badges/shift 含 stage+earnings+kills+ownEquip+ownInv+ownBadges/配车/live desk/panel/toasts/policeVehicles/atDesk/skipEndDuty）；readDeskMenu/actDeskOption（世界菜单 + 产品 ctl.interact）；readEquipPanel/waitEquipPanel/clickEquipColumn/rawClickEquipColumn/clickEquipConfirm/clickEquipCancelConfirm/confirmEquipChoice（五档列 state/picked/cost/reason/confirm/warn 与两步确认）；joinPoliceViaDesk/openEquipPanelViaDesk/choosePresetInPanel；readDutyDialog/clickDutyButton/openEndDutyViaDesk/waitOffDuty；readBagPanel/openBagByTab/pressTabOnDutyObserve（Tab 背包与执勤受限观察）；preparePoliceRefillSpot/triggerPoliceRefill（police_refill 站位+补充补给动作起止与备弹回读）；readSalaryBox/openSalaryBoxViaDesk/clickSalaryTakeAll/claimSalaryViaDesk/clearSalaryChestViaDesk（policeSalary 奖励箱全部拿走与权威结算）；giveGmItemsClaimed/removeItemViaGm/cleanupGmItemsToBaseline/cleanupPoliceDuty；expectedLoadout/PATROL_STAGES/PRESET_TABLE/BADGE_ITEMS/POLICE_TEXTS/badgeOwned/equipMatchesGear/kitDiff/privateBaselineOf/comparePrivateBaseline；waitNewToast/readToasts。",
    "exports": [
      "POLICE_TEXTS",
      "BADGE_ITEMS",
      "PRESET_TABLE",
      "PATROL_STAGES",
      "expectedLoadout",
      "readPoliceState",
      "badgeOwned",
      "readToasts",
      "waitNewToast",
      "waitPoliceState",
      "waitPanel",
      "readDeskMenu",
      "actDeskOption",
      "readEquipPanel",
      "waitEquipPanel",
      "clickEquipColumn",
      "rawClickEquipColumn",
      "clickEquipConfirm",
      "clickEquipCancelConfirm",
      "confirmEquipChoice",
      "joinPoliceViaDesk",
      "openEquipPanelViaDesk",
      "choosePresetInPanel",
      "readDutyDialog",
      "clickDutyButton",
      "openEndDutyViaDesk",
      "waitOffDuty",
      "readBagPanel",
      "openBagByTab",
      "pressTabOnDutyObserve",
      "preparePoliceRefillSpot",
      "triggerPoliceRefill",
      "removeItemViaGm",
      "giveGmItemsClaimed",
      "equipMatchesGear",
      "kitDiff",
      "privateBaselineOf",
      "comparePrivateBaseline",
      "readSalaryBox",
      "openSalaryBoxViaDesk",
      "clickSalaryTakeAll",
      "claimSalaryViaDesk",
      "clearSalaryChestViaDesk",
      "cleanupPoliceDuty",
      "cleanupGmItemsToBaseline",
      "closePanel"
    ],
    "notes": "ROW-216/217/218/219 共享；closePanel 从 b01-dev-b01-01 再导出供 B04 specs 使用。源码锚点：core/systems/police/index.ts（deskOptions/joinPolice/selectPreset/payBadge/endShift/restore/claimSalary/registerInteraction policedesk & police_refill）、data/police.ts（DESK_ROWS/PATROL_STAGES/PRESETS/POLICE_REFILL）、ui/panels/policeEquip.ts & policeDesk.ts、playerBagAccess.ts。GM 仅 setup/清理（giveGmItemsClaimed/removeItemViaGm/cleanupGmItemsToBaseline/cleanupPoliceDuty 产品回退）。未 E2E。"
  },
  {
    "module": "./b04-dev-b04-02.mjs",
    "kind": "ui",
    "summary": "ROW-216/217 装备面板付费档与结束执勤确认编排：columnOf/waitEquipColumn（按 preset 读列并等待状态）；selectPresetAndAwait（真实点选列+确认，支持付费切换两步警告，等权威 shift.preset 落库并回读扣徽前后）；presetTierOf（preset→警徽 tier 映射）；verifyBlockedPaidPreset（无警徽付费档：列 blocked/按钮 disabled/原因可见/费用 0/1 + 真实点击禁用列后面板与权威状态不变）；pickUnaffordablePaidPreset（动态挑当前持有 0 的付费档）；endDutyCancelThenConfirmFlow（前台结束执勤→policeDuty 确认框→真实取消→仍执勤装备未变→再次打开→确认→下班；支持 onDialog1/onAfterCancel/onDialog2/onOffDuty 回调供截图）。",
    "exports": [
      "columnOf",
      "waitEquipColumn",
      "selectPresetAndAwait",
      "presetTierOf",
      "verifyBlockedPaidPreset",
      "pickUnaffordablePaidPreset",
      "endDutyCancelThenConfirmFlow"
    ],
    "notes": "复用 b04-dev-b04-01（readPoliceState/readEquipPanel/rawClickEquipColumn/choosePresetInPanel/openEndDutyViaDesk/readDutyDialog/clickDutyButton/waitPanel/waitOffDuty/badgeOwned/BADGE_ITEMS）。源码锚点：police/index.ts:618-742（presetBlock/presetOffer/selectPreset/payBadge/presetSwitchWarning）、ui/panels/policeDesk.ts:55-125（policeDuty cancel=close / confirm=police.endShift）。未 E2E。"
  },
  {
    "module": "./b04-dev-b04-03.mjs",
    "kind": "ui",
    "summary": "ROW-218/219 合法收入与本班结算能力：prepareOpenCitySpot（guardMapGate + findOpenSpot + tpToPoint 开阔点归一，不写死坐标）；earnShiftIncomeByKill（执勤中 GM 刷 1 个 camper 敌→gmAiControl freeze→alignShotLane→切主武器→真实站定开火至击杀，轮询 shift.earnings/kills>0，内置 withGodGuard 锁血守卫与 gmClearBots 清理）；createSalaryChestWithShift（薪资箱已非空→already；否则前台入职 patrol→真实击杀得合法收入→回前台结束执勤→校验 chest/salaryValue>0，失败兜底清理）；verifyOffDutyBagRestored（下班后真实 Tab 打开背包→面板/bag-window-view 可见→与私人基线比对装备/背包/mask/配发残留）；attemptSalaryWhileOnDuty（执勤中前台领薪 blocked 校验：命令被拒/奖励箱未开/金额与薪资不变）；claimSalaryAsCivilian（普通游客领薪全链：选项可用→奖励箱 policeSalary: 打开→全部拿走→待领归零+金额增量+提示）；readMoneySnapshot。",
    "exports": [
      "prepareOpenCitySpot",
      "earnShiftIncomeByKill",
      "createSalaryChestWithShift",
      "verifyOffDutyBagRestored",
      "attemptSalaryWhileOnDuty",
      "claimSalaryAsCivilian",
      "readMoneySnapshot",
      "privateBaselineOf",
      "comparePrivateBaseline",
      "readBagPanel"
    ],
    "notes": "复用 b04-dev-b04-01（readPoliceState/readSalaryBox/claimSalaryViaDesk/joinPoliceViaDesk/openEndDutyViaDesk/waitOffDuty/openBagByTab/privateBaselineOf/comparePrivateBaseline）、gm.mjs#gmSpawnBots/gmClearBots、gm-extra.mjs#gmAiControl、god-guard.mjs#withGodGuard、g1-dev-g1-02/03、b02-dev-b02-11#preparePoliceDeskMenu、open-spot.mjs/start.mjs。真实击杀收入与 GM removeItem 缺口未 E2E（见各 WI 风险）。"
  },
  {
    "module": "./b04-dev-b04-04.mjs",
    "kind": "ui",
    "summary": "ROW-219 警局罚没箱拦截/执勤 Tab 受限/警站补给/取消→确认下班恢复编排：verifyBlockedJoinWithChest（普通游客且 salaryValue>0 时读前台 duty 选项 blocked 原文→真实选择→观察无 policeEquip/policeDuty 打开→回读身份/装备/背包/薪资不变，返回 rejected 等观测）；tabRestrictedOnDuty（执勤中真实按 Tab 采样受限 toast「个人物品取用受限」与 inventory 面板是否驻留，仍执勤校验）；refillAtStationAndReadback（可选 GM 移除 1 发 pistol_ammo_1 制造缺口→preparePoliceRefillSpot→真实 use「补充补给」→动作进入/完成→备弹回读/缺口恢复/toast，支持 onBeforeTrigger/onAfter 截图钩子）；endDutyCancelConfirmAndVerifyRestore（取消→确认下班流程 + 下班后 Tab 背包恢复/配发收回校验，支持 hooks 与 keepBagOpen）；closeRowPanels（关闭 loot/inventory/policeEquip/policeDuty/policedesk 残留面板）。",
    "exports": [
      "verifyBlockedJoinWithChest",
      "tabRestrictedOnDuty",
      "refillAtStationAndReadback",
      "endDutyCancelConfirmAndVerifyRestore",
      "closeRowPanels"
    ],
    "notes": "复用 b04-dev-b04-01（pressTabOnDutyObserve/triggerPoliceRefill/removeItemViaGm/readEquipPanel/readDutyDialog/readBagPanel/waitPoliceState）、b04-dev-b04-02#endDutyCancelThenConfirmFlow、b04-dev-b04-03#verifyOffDutyBagRestored。源码锚点：police/index.ts:248-258（roleChangeBlock→CHEST_NOT_EMPTY_TEXT）、:2585-2635（police_refill 7s 补充补给）、playerBagAccess.ts:36-56（bagRestricted）、inventory.ts:682-693（toast+close 不驻留）、location.ts:3565-3570（blocked 不执行 done）。未 E2E（补给点 live inter 与 7s 动作同步为重点待测锚点）。"
  },
  {
    "module": "./g6-dev-g6-09.mjs",
    "kind": "ui",
    "summary": "ROW-349 黄金库缺卡阻挡与军械库开权限/搜刮/搬走所得能力：probeGoldMissingCard（外库已开未持 idcard_bank 时站 heist_gold 读 place blocked/missingTool，真实按 E 记录 toasts/phase/库存/奖励）；readArmoryLoot（枚举 zone=police_armory 的 city_pile/city_cargo 明细、玩家 zones、背包汇总）；lootArmoryPileOnce（站军械库托盘真实按 E 搜刮 1 步，核对背包总件数增量=托盘 left 减量）；carryArmoryCargo（真实拿起 city_cargo cargo_equip_case→多方向按 W 移动>0.2m 仍手持→反引号放下，核对地面 1 件/手持 0/目标 looted/总数守恒）；并再导出 g6-dev-g6-07 通用劫案能力（含 ensureItemCountExact/attemptHeistPlace 等）。",
    "exports": [
      "ARMORY_DOOR",
      "ARMORY_SITE",
      "BANK_SITE",
      "BULETTI_SITE",
      "EGG_SITE",
      "GOLD_SITE",
      "analyzeVaultMenu",
      "attemptBankDrill",
      "attemptHeistPlace",
      "carryArmoryCargo",
      "ensureItemCountExact",
      "isHeistFreshIdle",
      "isVaultFreshIdle",
      "lootArmoryPileOnce",
      "prepareBankSite",
      "probeGoldMissingCard",
      "readArmoryLoot",
      "readVaultMenu",
      "readVaultState",
      "useGoldCard",
      "waitBankOuterOpen"
    ],
    "notes": "源码锚点：heists.ts:242-262（缺道具 blocked/missingTool）、268-315/320-360（armory idcard_armory cast3 attempt0→open+armory_door hold 开门+10h 冷却）、940-1045（city_pile 0.75s 每步 1 件物品/left 递减）；security-blueprints sec_vault_armory_card allowedFactions=[criminal,police]；miami-gameplay.gen.json heist_gold/heist_armory/police_armory 内 b77_armcrate_arm1/2（pile_armory_crate,left=3）与 b77_cargo_*（cargo_equip_case）；city/index.ts:1455-1535（city_cargo 拿走货物/ch.cargo/looted）；b00-dev-b00-13 pickupCargoForCarry/dropHeldCargoByBackquote。GM 仅临时调整 drill/idcard_bank/idcard_armory 并收尾回基线；不可逆（drill/idcard 消耗、外库/armory 开启与冷却、托盘/货箱消耗）；未 E2E。"
  },
  {
    "module": "./g6-dev-g6-10.mjs",
    "kind": "ui",
    "summary": "ROW-350 彩蛋/展车劫案能力：leaveHeistRegion（按 rootZoneId 从 loc.def.spawns 选区域外合法点 TP 并回读玩家 zones 确认离开大劫案区域）；observeConsoleInterruptAndReturn（attempt 中离开区域≥5s 等 grandHeist 清场清缴→轮询站点复位 idle/left=0→返回案点读菜单/奖励/规则 interrupted-reset）；probeHeistSiteMenu（案点菜单/阶段/库存只读探测）；并再导出 g6-dev-g6-07 通用能力（attemptHeistPlace/waitHeistPhase/claimHeistReward/ensureItemCountExact 等）。",
    "exports": [
      "ARMORY_SITE",
      "BANK_SITE",
      "BULETTI_SITE",
      "EGG_SITE",
      "GOLD_SITE",
      "analyzeVaultMenu",
      "attemptHeistPlace",
      "claimHeistReward",
      "ensureItemCountExact",
      "isHeistFreshIdle",
      "leaveHeistRegion",
      "observeConsoleInterruptAndReturn",
      "prepareBankSite",
      "probeHeistSiteMenu",
      "readVaultMenu",
      "readVaultState",
      "waitHeistPhase"
    ],
    "notes": "源码锚点：heists.ts:131-133/242-262/268-315/320-390（egg glasscutter cast3 attempt25 reward imperial_gold_crown；buletti jammer cast3 attempt45 reward buletti_soltempra；ready→take 2s→done）、740-770（无人值守 tick）、789-830（abortRegionHeists 清缴复位 idle/清冷却/不返还工具）；grandHeist/lifecycle.ts:21-44,298-365（leaveGraceSec=5s endWithoutClear→clearRegionDevicesAndSecurity）；grandHeist/regions.ts（gallery/grandhotel 区域边界）；loot-blueprints bp_heist_egg/bp_heist_buletti；miami-gameplay.gen.json heist_egg/heist_buletti。顺序：0423 中断清缴复位后补 jammer 跑 0422；GM 仅补 jammer=2/glasscutter=1 并收尾回基线；不可逆；未 E2E。"
  },
  {
    "module": "./g6-dev-g6-11.mjs",
    "kind": "ui",
    "summary": "ROW-351 四案缺工具阻挡与工具消耗分支能力：probeMissingToolSite（红名未持对应工具/卡时站任意 city_heist 案点读 place blocked/missingTool，并真实按 E 记录 toasts/phase/库存）；observeDrillConsumedReturn（银行真实按 E 架设钻机消耗 1→attempt→离开案点返回读阶段/菜单/placeAvailable/规则）；useSingleGlasscutterOnEgg（仅持 1 把 glasscutter 在 heist_egg 真实按 E：1→0、phase=attempt、奖励未提前入包）；并再导出 g6-dev-g6-07 通用能力。",
    "exports": [
      "ARMORY_SITE",
      "BANK_SITE",
      "BULETTI_SITE",
      "EGG_SITE",
      "GOLD_SITE",
      "analyzeVaultMenu",
      "attemptBankDrill",
      "attemptHeistPlace",
      "claimHeistReward",
      "ensureItemCountExact",
      "isHeistFreshIdle",
      "isVaultFreshIdle",
      "observeDrillConsumedReturn",
      "observeLeaveAndReturn",
      "prepareBankSite",
      "probeMissingToolSite",
      "readVaultMenu",
      "readVaultState",
      "useSingleGlasscutterOnEgg",
      "waitHeistPhase"
    ],
    "notes": "源码锚点：heists.ts:131-133,225-235,242-262（四案 requiredTool：bank drill/armory idcard_armory/egg glasscutter/buletti jammer；缺道具 blocked+missingTool）、268-315（place 消耗 1 道具）、320-360（complete）、740-770（attempt 无人值守）、789-830（abort）；HEISTS/bp_heist_egg（glasscutter/duration25/take2/imperial_gold_crown）；miami-gameplay.gen.json heist_bank/heist_armory/heist_egg/heist_buletti；ensureItemCountExact 使用 gmEnsureItemCount/gmRemoveItem（spec 记录基线并在 finally gmCleanupItemToBaseline 恢复）；不可逆（工具消耗/attempt/冷却）；未 E2E。"
  },
  {
    "module": "./g6-dev-g6-12.mjs",
    "kind": "ui",
    "summary": "ROW-352 完成作业后重返领取 / 双人竞争能力 / 巡警介入观察能力：readTwoPlayerCapability（读场景内真人玩家列表与 otherPlayers，单账号记录 constructible=false 与源码原因）；observeLeaveSiteAndReturn（phase=ready 未领取时 tpAwayFromTarget 离开交距离→返回案点读阶段/菜单 take 选项/区域 zones）；readPoliceNearSite（案点附近警察数量/最近距离/动作只读）；observePoliceIntervention（attempt 中轮询站点 phase/left/工具/附近巡警动作/toasts，输出轨迹与 rule 分类 interrupted-confiscated/completed-*/reset-*/no-phase-change）；并再导出 g6-dev-g6-07 通用能力。",
    "exports": [
      "ARMORY_SITE",
      "BANK_SITE",
      "BULETTI_SITE",
      "EGG_SITE",
      "GOLD_SITE",
      "analyzeVaultMenu",
      "attemptHeistPlace",
      "claimHeistReward",
      "ensureItemCountExact",
      "isHeistFreshIdle",
      "isVaultFreshIdle",
      "observeLeaveSiteAndReturn",
      "observePoliceIntervention",
      "prepareBankSite",
      "readPoliceNearSite",
      "readTwoPlayerCapability",
      "readVaultMenu",
      "readVaultState",
      "waitHeistPhase"
    ],
    "notes": "源码锚点：heists.ts:320-390（complete ready→claim/take 2s→done 奖励入包）、391-420（confiscate 4s→phase=idle/left0/不返还工具/不写冷却）、557-582（reset 7s→closeHeist/保留冷却）、740-770/789-830；grandHeist/lifecycle.ts:21-44,298-365（leaveGraceSec5s/清缴；区域内离开交互距离不重置）；dispatch.ts:94-130（tickHeistDispatch→dispatchRegularHeistPatrol）；roster.ts:91-114（assessHeistScene）；police/index.ts:1027-1109,1134-1157,1985-2085（quickestPatrol/dispatchRegularHeistPatrol/activeHeistJob/heistResponse/heistStep）。0428 双人前置单账号不可构造按 state skip；0429 观察自然巡警不 GM 刷警察；不可逆（glasscutter/drill 消耗、egg 领取、bank attempt/巡警/清缴/冷却）；未 E2E。"
  },
  {
    "module": "./b04-dev-b04-05.mjs",
    "kind": "ui",
    "summary": "ROW-220 迈阿密警局前台拉美西斯名称/菜单与入职编排：readPoliceDeskInfo（运行时扫描 live kind=policedesk 交互点，读 id/label/坐标/距离与场景 locId/locKind）；runDeskDutyJoin（读前台世界菜单 duty 选项（文案含「开始执勤」且未 blocked）→ 产品 actDeskOption 选择 → 等 policeEquip 面板 → 读 patrol 列 state/picked/confirm（未 picked 时真实点列并等刷新）→ 真实点击 confirm → 等 identity=police/shift.preset=patrol → 按 shift.stage 对比 expectedLoadout PATROL_STAGES 装备 5 槽/执勤背包 kit + 配车 defId=patrol/owner=police；支持 onEquipPanel 截图钩子）。",
    "exports": [
      "readPoliceDeskInfo",
      "runDeskDutyJoin"
    ],
    "notes": "复用 b04-dev-b04-01（readPoliceState/readDeskMenu/actDeskOption/readEquipPanel/waitEquipPanel/clickEquipColumn/clickEquipConfirm/waitPoliceState/expectedLoadout/equipMatchesGear/kitDiff）与 b02-dev-b02-11#preparePoliceDeskMenu。源码锚点：miami-gameplay.gen.json policedesk(label 拉美西斯)、police/index.ts:2432-2503,2525-2584,2773-2830、data/police.ts PATROL_STAGES、police-equip-view DOM。不写死坐标；GM 仅初始罚没箱产品领薪清零与收尾。未 E2E。"
  },
  {
    "module": "./b04-dev-b04-06.mjs",
    "kind": "ui",
    "summary": "ROW-221 专属（并供 ROW-222/223 复用）警民拘捕共享能力：readCustodyState（一次 evaluate 读 locId/kind/loading、identity、cash/deposit/bankOpen、invSlots/invCounts/equip、detention(points/decayIn/releaseIn/recent)、player(id/x/y/z/alive/cuffed/surrendered/faction/hp/downed/action)、police.shift(preset/stage/earnings/arrests/kills/warnings/shoutUntil)、panels、arrest 面板(title/copy/countdown/surrender/bribe/amountInput/ledgerRows/reasonTexts)、bribeOffer 面板(amount/dist/ttl/auto/accept/reject/tabs)、downed 屏(title/desc/killer/footerClock/actions[data-action-id])、policeOrder HUD(.hud-police-order/.rn-pc-police-order-hud[data-role].is-active/is-surrendered/is-guarded/is-cooling/prompt/key/cd)、shoutMarkers(mark[data-speaker] bubble/attention/visible)、chars 列表与最近警距、toasts；waitCustody 轮询；setIdentityAndWait（GM 切 civilian/criminal/police 并等落地，police 额外等 shift.preset）；spawnTrackedBots（gmSpawnBots 前后 diff 取新 bot id，按距离排序，可选 gmAiControl freeze）；pressSurrenderKey（真实按 Q，状态未变回退产品命令 police.surrenderOrShout 并记录 via）；watchCuffSequence（采样投降→AI 接近→cuff action→cuffed+arrest 面板）；standAtInter（按 kind/id 扫描 live inter + resolveStand + 等菜单模型含期望选项）；selectInterOption（actMenu→ctl.interact）；clickUi/clickDownedAction；acceptArrestByPanel（点逮捕令「投降」，自动处理 3s 缓冲重试）；waitArriveMotel（等 locId=motel/alive/非被铐/loading 隐藏，记录 loadingSeen）；waitDownedScreen；cleanupCustody（关面板/downed 按钮/gmClearBots/被铐走产品确认或恢复身份）。",
    "exports": [
      "readCustodyState",
      "waitCustody",
      "setIdentityAndWait",
      "spawnTrackedBots",
      "pressSurrenderKey",
      "watchCuffSequence",
      "standAtInter",
      "selectInterOption",
      "clickUi",
      "clickDownedAction",
      "acceptArrestByPanel",
      "waitArriveMotel",
      "waitDownedScreen",
      "cleanupCustody"
    ],
    "notes": "复用 poll.mjs、guard.mjs#act、stand.mjs#readInteractable/resolveStand、loot-interact.mjs#readLootMenu、ui-bridge.mjs#actMenu、gm.mjs#gmIdentity/gmSpawnBots/gmClearBots、gm-extra.mjs#gmAiControl、b04-dev-b04-01#closePanel。源码锚点：police/index.ts:826-895,1805-1830,2162-2200,2630-2680、police/human.ts:144-213,309-362,424-446,544-565、ui/policeOrderHud.ts、policeCustody.ts、hudDowned.ts。GM 仅 setup/清理；交互走产品 ctl.interact/真实 UI 点击/真实键盘。未 E2E。"
  },
  {
    "module": "./b04-dev-b04-07.mjs",
    "kind": "ui",
    "summary": "ROW-222 专属送监/收监结算编排：prepareSurrenderedCamper（执勤巡警刷 2 冻结警员作站立警察数 + 1 camper→真实 Q 喊话→等目标按 answerShout 投降）；cuffCamperAndRejectOffer（resolveStand 到 police_prisoner 选「逮捕」→等 2.5s 上铐读条与 cuffed→等自动弹出的 bribeOffer 面板并真实点「拒绝」关闭，保留被铐态）；sendCamperToJailAsCop（prepare→cuff+拒绝→police_cuffed 选「送监」→等 jail 动作 method=jail/label 正在收监 7s→目标从 chars 消失、arrests+1、earnings 增加；支持 onCuffed/onJailAction/onTargetGone 截图钩子）；arrestPlayerByAiAndWaitJail（红名玩家真实 Q→watchCuffSequence 上铐+arrest 面板→等 AI 巡警 AI_JAIL_DELAY 自动送监（jail 动作/或直接 downed）→等 fail 屏「被捕！」并返回前后状态/收监资产快照；支持 onCuffed/onJailAction 钩子）。",
    "exports": [
      "prepareSurrenderedCamper",
      "cuffCamperAndRejectOffer",
      "sendCamperToJailAsCop",
      "arrestPlayerByAiAndWaitJail"
    ],
    "notes": "复用 b04-dev-b04-06（readCustodyState/waitCustody/spawnTrackedBots/pressSurrenderKey/watchCuffSequence/standAtInter/selectInterOption/clickUi）。源码锚点：police/human.ts:144-213,424-446,544-565,619-642；police/index.ts:1960-1995,2630-2680；carriedItems.ts takeBackpack；hudDowned.ts 被捕屏/被捕结算回执；motelRespawn/room.ts tavernExitTarget；prisonIntake 仅 prison。GM 仅身份/刷警/冻结/清敌，不改 cuffed/赏金。未 E2E。"
  },
  {
    "module": "./b04-dev-b04-08.mjs",
    "kind": "ui",
    "summary": "ROW-223 专属编排：shootSurrenderedCamperAndReadPenalty（执勤巡警刷 2 冻结警员+1 camper→真实 Q 投降→alignShotLane 清枪线→切主武器→真实站定开火 fireG1StandingOnce 至目标死亡→轮询 warnings/kills/earnings/detention.points 与 fresh toasts，产出处罚观测（无赏金/警告+1/拘留点+16/提示文案）；onSurrendered/onPenalty 截图钩子）；takeBotBribeFromOffer（巡警上铐已投降 AI 劫匪并等 bribeOffer 面板→读 [data-stat=amount]/accept 文案金额 X→真实点 accept（收下贿赂）→校验目标消失、面板关闭、shift.earnings+X 与金额一致；onOfferOpen 钩子）；offerBribeAsRobberAndExit（红名玩家被 AI 警上铐（arrest 面板）→读 bribe 按钮显示金额 X 与存款→真实点「贿赂 $X」（被拒时按上限重试：真实输入 rn-pc-amount-input 或回退产品命令 offerBribe）→等 bribe 结算屏「巡警 X 收下了 $X 买路钱…背包物品与装备均已保留」→核对存款减少 X/现金不变/背包装备保留→真实点 bribe-exit→回旅馆 motel 并核对身份 free/装备背包保留/存款已扣；onArrestPanel/onBribeDowned/onArrived 钩子）。",
    "exports": [
      "shootSurrenderedCamperAndReadPenalty",
      "takeBotBribeFromOffer",
      "offerBribeAsRobberAndExit"
    ],
    "notes": "复用 b04-dev-b04-06（readCustodyState/waitCustody/spawnTrackedBots/pressSurrenderKey/watchCuffSequence/standAtInter/selectInterOption/clickUi/waitDownedScreen/clickDownedAction/waitArriveMotel）、b04-dev-b04-07#prepareSurrenderedCamper、g1-dev-g1-02/03（真实开火/枪线）。源码锚点：police/index.ts:776-930,2987-3031；detention.ts:152-195；custodySettlement.ts:186-210；custodyState.ts:164-207；human.ts:233-254,309-362,593-612；notices.ts:88-107；policeCustody.ts 面板；host.ts:344-350,2332-2337,2513,2290-2300。GM 不给钱/不发枪/不发道具。未 E2E。"
  },
  {
    "module": "./b09-dev-b09-13.mjs",
    "kind": "state",
    "summary": "ROW-438 键位/语音 HUD/帮派与邮件面板/表情轮盘/近战与战术标记只读能力：读运行期键位（readRuntimeKeymap：localStorage robrun.keymap.v1 覆盖 + 产品默认 melee=KeyV/emoteWheel=KeyG/menu.gang=KeyL/menu.mail=KeyO/voiceHud=F6/pingMark=MouseMiddle）；真实按 KeyboardEvent.code 或画布中心鼠标中键（pressCode）；读语音 HUD 状态（readVoiceHudState：voice-hud DOM + window.__voice.snapshot 摘要，visible=assign.enabled||voiceBanReason）；读帮派窗口（readGangPanelState：syncing/gate/main 与四页签）并真实点击页签（clickGangTab）；读邮件窗口（readMailPanelState）；读表情轮盘（readEmoteWheelState：panel emoteWheel + .rn-pc-radial-wheel 扇区/标签/数字/页签）；只读命令探针（installActProbe/readActProbe/uninstallActProbe 透传包装 g.act 记录调用并还原）；单机描拳事件探针（installPunchProbe/readPunchProbe/uninstallPunchProbe 订阅 bus punchChanged）；战术标记瞄准只读探测（probeTacticalPingAim）与视角俯仰 setup（setViewPitch）与场景名牌标签读取（readSceneLabels）。",
    "exports": [
      "KEY_DEFAULTS",
      "readRuntimeKeymap",
      "pressCode",
      "readVoiceHudState",
      "readGangPanelState",
      "clickGangTab",
      "readMailPanelState",
      "readEmoteWheelState",
      "installActProbe",
      "readActProbe",
      "uninstallActProbe",
      "installPunchProbe",
      "readPunchProbe",
      "uninstallPunchProbe",
      "probeTacticalPingAim",
      "setViewPitch",
      "readSceneLabels"
    ],
    "notes": "只读/透传探针，收尾卸载还原；按运行期键位实测不写死键位；不写死坐标；语音 HUD 依赖 GVoice 配置（未配置记 limitation 不写语音通过）；V=近战 ctl.melee、战术标记=鼠标中键 party.ping（不是 V）。"
  },
  {
    "module": "./b09-dev-b09-14.mjs",
    "kind": "state",
    "summary": "ROW-439 设置/540P 与顶栏 HUD 布局只读能力：读设置面板（readSettingsPanelState：panel settings + tab-bar + 设置行分段控件与选中态 + 分辨率上限选项）；按运行期键位（默认 KeyU）真实按键打开设置（openSettingsByKey）；真实点击设置页签（clickSettingsTab）；在分辨率上限分段控件真实点击选项并轮询 aria-pressed（selectResolutionCap）；读顶栏 .graphics-bar（readGraphicsBarState：高度/位置/--game-dock-h/#ui 起点/.build-tag 子项/画质预设与分辨率上限 select/实际分辨率/backend/版本/gm-dock）；读 HUD 顶栏与小地图/罗盘/utility 布局矩形与重叠（readHudLayoutState）；复用 b09-dev-b09-13 的 readRuntimeKeymap/pressCode/readVoiceHudState。",
    "exports": [
      "readRuntimeKeymap",
      "pressCode",
      "readVoiceHudState",
      "readSettingsPanelState",
      "openSettingsByKey",
      "clickSettingsTab",
      "selectResolutionCap",
      "readGraphicsBarState",
      "readHudLayoutState"
    ],
    "notes": "改分辨率选项需调用方记录原值并在 finally 恢复（画质仅会话内存）；布局为记录型用例不预判通过；复用 b09-dev-b09-13（其 help 见 DEV-B09-13 merge）。"
  },
  {
    "module": "./g5-dev-g5-01.mjs",
    "kind": "state",
    "summary": "ROW-311/312 联机入口能力：onlinePathUrl（/online/ 探测，rn-test 实测 404）、baseQueryOnlineUrl（/game/?online&desktop=1&pcUi=pc，关闭 online-viewport iframe 并渲染 PC DOM）、gamePathEntryUrl（/game/?desktop=1&pcUi=pc，rn-test 等价路径）、legacyOnlineEntryUrl（?online&backend=local&desktop=1&pcUi=pc 主菜单→建角页）、readEntryScreen/waitEntryScreen/probeRedirect/compareScreens/clickHomeRun。",
    "exports": [
      "onlinePathUrl",
      "baseQueryOnlineUrl",
      "gamePathEntryUrl",
      "legacyOnlineEntryUrl",
      "siteRootOnlineUrl",
      "readEntryScreen",
      "waitEntryScreen",
      "probeRedirect",
      "openOnboardWithDisposableAccount",
      "compareScreens",
      "openEntryIsolated",
      "clickHomeRun"
    ],
    "notes": "rn-test.zaohua.top 太湖网关未部署站点 /online/ 路由（HTTP 404）；发布构建默认 backend=realm，/game/?online 与 /game/ 均落 realm 登录框；legacy online 入口落主菜单→建角页并显示恢复码链接（无大区控件 servers.ts:701,745）。"
  },
  {
    "module": "./g5-dev-g5-02.mjs",
    "kind": "state",
    "summary": "ROW-312 续档首页/回上次地点/无存档建角能力：裸游戏入口（gameEntryUrlBare：/game/?realm-online=1 无 resume/realm-scene）；读续档首页状态（readResumeHomeState：readEntryScreen + 续档首页派生 main-menu-view/navItems/红名热度与玩法指南/出发/去向）；整页导航裸入口并等屏幕（gotoBareEntryAndRead，同标签页保留 sessionStorage）；读场景位置与运行态（readGameLocation：locId/locName/kind/player 坐标/loading/panels/profile 摘要）；轮询场景就绪（waitGameLocation）；二维距离（distance2d）。",
    "exports": [
      "gameEntryUrlBare",
      "readResumeHomeState",
      "readGameLocation",
      "waitGameLocation",
      "distance2d",
      "gotoBareEntryAndRead"
    ],
    "notes": "0076/0077 复用 lane 页同标签页会话整页重载（不复制 token）；0078 用隔离 context；复用 g5-dev-g5-01 的 readEntryScreen/waitEntryScreen 与 b02 的 gameEntryUrl。"
  },
  {
    "module": "./g3-dev-g3-05.mjs",
    "kind": "ui",
    "summary": "ROW-275~278 芯片车间生产链与走私船坞销售辅助（共享 flow，复用 g3-dev-g3-01/04）：BENCH（光刻机 bench_reactor_1/刻蚀机 bench_freezer_1/薄膜沉积机 bench_labtable/激光划片模组 lab_scale 含旧 CSV 名）/SETUP_ITEM_IDS/PRODUCE_CARGO/CHEMLAB_NAME/cargoPriceOf/salePriceOf（items-weapons.json 价格与 round(price*1.1) 居民售价）；readAccountAssets 读现金/身份/自有车/场景车 cargo/手持货；resolveRealmId/readRealmClock/advanceRealmClock（admin world.clock.get/advance 推进 realm 时钟偏移，仅时间 setup，记 summary.clock）；readEstateStorage/waitEstateStorage（propertyView estate.storage[slot].freight/items）；readBenchRuntime/readWorkbenchPanel/closeBenchPanel/openBenchPanel（建筑面板修改方案页 bench tile→主按钮打开→workbench-view）/selectWorkbenchTile/clickWorkbenchPrimary/produceOnBench（input:<id>→生产→等 job+车货 -1）/waitBenchJobs/collectBenchJob（job:<lane>→领取→等 job 移除+货仓增量）/clearBenchJobs（自愈：推进剩余+逐个领取）；ensureProductionSetup（无车间 B 面板安装，缺模块产品命令 base.install + 等账本/投影）；ensureOwnedVehicle（停车终端 rent/summon/selectVehicle）；ensureCriminalForCargo/restoreIdentityBaseline（配合 god-guard）；readExchangeStock/supplyCargoToExchange（GM camp1:only:<cargo> 发放到本据点走私船坞寄存架并等库存同步）；readSalesPanel/closeSalesPanel/openSalescenter/selectSalesTile/clickSalesPrimary/clickSalesInspectorAction（stock:<id> 搬出）/readConfirmDialog/confirmDialogConfirm/confirmDialogCancelEsc/保留；carryOneCargoToVehicle（寄存架搬出→车尾 load 装车）；cleanupSetupItems/closeAllG3Panels；再导出 readBaseRuntime/readPropertyView/refreshPropertyView/readInvCounts/readAssets。",
    "exports": [
      "BENCH",
      "SETUP_ITEM_IDS",
      "PRODUCE_CARGO",
      "CHEMLAB_NAME",
      "cargoPriceOf",
      "salePriceOf",
      "readAccountAssets",
      "resolveRealmId",
      "readRealmClock",
      "advanceRealmClock",
      "readEstateStorage",
      "waitEstateStorage",
      "readBenchRuntime",
      "readWorkbenchPanel",
      "closeBenchPanel",
      "openBenchPanel",
      "selectWorkbenchTile",
      "clickWorkbenchPrimary",
      "produceOnBench",
      "waitBenchJobs",
      "collectBenchJob",
      "clearBenchJobs",
      "ensureProductionSetup",
      "ensureOwnedVehicle",
      "ensureCriminalForCargo",
      "restoreIdentityBaseline",
      "readExchangeStock",
      "supplyCargoToExchange",
      "readSalesPanel",
      "closeSalesPanel",
      "openSalescenter",
      "selectSalesTile",
      "clickSalesPrimary",
      "clickSalesInspectorAction",
      "readConfirmDialog",
      "confirmDialogConfirm",
      "confirmDialogCancelEsc",
      "carryOneCargoToVehicle",
      "cleanupSetupItems",
      "closeAllG3Panels",
      "readBaseRuntime",
      "readPropertyView",
      "refreshPropertyView",
      "readInvCounts",
      "readAssets"
    ],
    "notes": "源码锚点：ui/panels/baseBench.ts:288-460 & workbench-view（input:<cargoId>/job:<lane>、生产/领取、job 领取后移除、未完成禁用）；server/gamesvr/estateCommands.ts:78-115 & room.ts:4335-4507 & custody.ts:475-516,897-921（base.produce/base.collect→work.start/work.collect）；redname-server/.../estate/workshop.go:247-446（estateStartJob/estateCollectJob、扣料顺序、done_at 判定、重复 collect 拒绝）；server/gamesvr/estates.ts:90-123,157-274（job done_at→remaining 投影）；clock/store.go:31-44 + admin-api.mjs:263-272（world.clock 偏移）；core/systems/base/cargoBenches.ts:89-115,173-214（各机台配方/输入输出/槽位）；core/systems/base/exchange.ts:120-146 & settlementMarket.ts:15-53,85-98（寄存架搬出/出售）；ui/panels/baseSales.ts:155-237（销售面板 stock tiles/主按钮/确认框）；ui/panels/confirmDialog.ts:90-99（confirm 按钮 + ESC 取消）；core/systems/garage.ts:1168-1260（租车/召唤）；core/systems/trunk.ts:207-247（车尾装载需红名）；gmSupplies.ts:95-128 + room.ts:6176-6214（GM camp1 货物入走私船坞寄存架）。依赖 ./g3-dev-g3-01.mjs（基础）与 ./g3-dev-g3-04.mjs（建造/安装），需先合并。ROW-275/276/277/278 共用本共享 flow（DEV-G3-06/07/08 未再建薄壳）；GM 仅 setup 物品/营地货物/时钟/身份/站位，收尾清理；未平台 E2E。"
  },
  {
    "module": "./g6-dev-g6-13.mjs",
    "kind": "ui",
    "summary": "ROW-353 已领奖后重返案点检查 / 迈阿密五劫案点抽测 / 棕榈湾演示事实能力：readOnlineEnvMode（在线 remote/hosted/hasServer/externalCycle/locId/backend capabilities 只读）；chooseRewardHeistSite（egg/buletti fresh idle 奖励点选择）；recheckClaimedHeistSite（领取后 tpAwayFromTarget 离开交距离→返回案点读 phase/wait blocked 已被攻破/无可用 take→真实再按 E 轮询阶段/奖励 delta/动作/toasts/menuAfter，带 onLeft/onReturned/onAfterPress hooks）；probeFiveHeistSites（五站点 state+atTarget 权威菜单+站定真实菜单；gold 外库锁闭不 TP 穿门 standSkipped=bank_vault_door_locked；记录 phase/门/冷却/place blocked/missingTool）；summarizeFiveSiteSampling；pickStageCandidate（armory/gold/egg/buletti 中选 placeReady&&idle 的可达阶段点，bank 只记录不启动）；FIVE_HEIST_SITE_ORDER/FIVE_HEIST_SITE_KEYS/FIVE_HEIST_TOOLS/REWARD_SITE_INFO/STAGE_CANDIDATE_KEYS；并再导出 g6-dev-g6-07 通用劫案能力（readVaultState/readVaultMenu/prepareBankSite/analyzeVaultMenu/attemptHeistPlace/waitHeistPhase/claimHeistReward/ensureItemCountExact/五站点与门常量/heistSiteKey/heistSiteIdOf）。",
    "exports": [
      "ARMORY_DOOR",
      "ARMORY_SITE",
      "BANK_DOOR",
      "BANK_SITE",
      "BULETTI_SITE",
      "EGG_SITE",
      "FIVE_HEIST_SITE_KEYS",
      "FIVE_HEIST_SITE_ORDER",
      "FIVE_HEIST_TOOLS",
      "GOLD_DOOR",
      "GOLD_SITE",
      "HEIST_SITE_KEYS",
      "HEIST_TOOLS",
      "REWARD_SITE_INFO",
      "STAGE_CANDIDATE_KEYS",
      "analyzeVaultMenu",
      "attemptHeistPlace",
      "chooseRewardHeistSite",
      "claimHeistReward",
      "ensureItemCountExact",
      "heistSiteIdOf",
      "heistSiteKey",
      "isHeistFreshIdle",
      "isVaultFreshIdle",
      "pickStageCandidate",
      "prepareBankSite",
      "probeFiveHeistSites",
      "readOnlineEnvMode",
      "readVaultMenu",
      "readVaultState",
      "recheckClaimedHeistSite",
      "summarizeFiveSiteSampling",
      "waitHeistPhase"
    ],
    "notes": "源码锚点：heists.ts:244-262 criminalOptions（ready→take；attempt→wait blocked 剩余 N 秒；非 idle→wait blocked alreadyBreached「已被攻破」notices.ts:70；cooldown/missingTool/needs/gate blocked）、273-315 place、321-395 complete/claim（领取 takeSec2→giveCityLootNoDrop+签收→done+10h 冷却；再按 E 不再 claim）、565-590 reset、740-770 tick、789-830 abortRegionHeists；grandHeist/lifecycle.ts:280-348 leaveGraceSec=5s 清缴与核心物已领不清缴；miami-gameplay.gen.json 五交互点；heist-event-rules.json（bank outer drill cast5 attempt120 minPlayers=6 managed gate；gold idcard_bank cast3 requiresOuterOpen；armory idcard_armory cast3；gallery_egg/hotel_buletti duration25/45）；location.ts:3380-3390 menuOf（blocked 仍返回模型）；robberyDemoRules.ts/ main.ts:299-305 / host.ts home=robbery / scenePools.ts:5（棕榈湾仅 ?robberyDemo=1 demo 房，在线主城路由 miami → 0432 固定 state skip）。0431 迈阿密五站点结果独立记录标注待验收、与卢蒂湾分开（bank 120s 警报作业只记录不启动）；GP 工具仅 setup 并在 finally 回基线，奖励物保留真实产出。不可逆（工具消耗/领取/冷却/attempt/open）；未 E2E。"
  },
  {
    "module": "./g6-dev-g6-14.mjs",
    "kind": "ui",
    "summary": "ROW-354 两城分账与棕榈湾同点竞争事实能力：buildCitySplitRecord（miami 采样独立记录+pendingAcceptance/acceptanceLabel=待验收；lootyBay 独立记录 available=false+sourceRefs；separate/notSubstituted=true）；readPalmBayDemoFacts（棕榈湾冻结演示 ?robberyDemo=1/mode=demo/home=robbery/bank-demo 房、demoRules bank cast5 attempt120 gold cast30、rearm10h、reset、及 criminalOptions/place/complete/claim 单份结算源码 refs）；LOOTY_BAY_ONLINE_FACTS（卢蒂湾 locId=city 仅离线注册/在线路由 roam 的 refs）；并再导出 g6-dev-g6-13（readOnlineEnvMode/probeFiveHeistSites/summarizeFiveSiteSampling/readVaultState/heistSiteKey/五站点常量）与 g6-dev-g6-12 readTwoPlayerCapability。",
    "exports": [
      "FIVE_HEIST_SITE_KEYS",
      "FIVE_HEIST_SITE_ORDER",
      "LOOTY_BAY_ONLINE_FACTS",
      "buildCitySplitRecord",
      "heistSiteKey",
      "probeFiveHeistSites",
      "readOnlineEnvMode",
      "readPalmBayDemoFacts",
      "readTwoPlayerCapability",
      "readVaultState",
      "summarizeFiveSiteSampling"
    ],
    "notes": "源码锚点：scenePools.ts:5（主城统一路由 miami，lootybay/palm-bay 下线/更名）、lootybay.ts:992（仅离线注册 city）、realmClient.ts:326-333（city/roam→location roam）、travel.ts:178-182（travel.go city→MIAMI_ID）；robberyDemoRules.ts:1-33、main.ts:299-305、host.ts:1399,1424,2283-2284（home=robbery）、platform/robberyDemoNavigation.ts；heists.ts:244-262,273-315,321-395（A/B 竞争：attempt→wait blocked；claim 仅 ready 一次→done+冷却）。0433 卢蒂湾在线不可达无法两地抽样→state skip（迈阿密真实采样落盘待验收）；0434 棕榈湾 demo-only 入口+单账号 otherPlayers=0→state skip（不伪造 B/不伪造单份结算）；按 2026-12-18 口径不判产品 bug；未 E2E。"
  },
  {
    "module": "./g6-dev-g6-15.mjs",
    "kind": "ui",
    "summary": "ROW-355 地盘战可构造性只读探测能力：readOnlineEnvMode（再导出）；readWarCapability（只读 locId/是否 war:* 房间/warLayout/remote/hosted/hasServer/externalCycle/realm/identity/partySize/reentry clock/g.s.sys.gangs 可读性与 gangs/wars 列表/backend capabilities）；summarizeWarConstructibility（过滤 GM_RUN_COMMANDS 帮派/地盘战命令→gmGangWarCommands、inactiveWarCount、constructible=false+reasons 记录在线托管 hosted 战局/帮派竞标/离线单机口径/无 GM 动作）；warSourceFacts（阶段 7/15/8 分钟、reentry 15s、WAR_PRIZE[0,250000,500000,900000]、resolveWar pending/owner/district 变化、warCall 胜负平大字、warResult 结算条、ctl.leaveWar 仅 prep、end 到点自动离场送回 origin 源码 refs）。",
    "exports": [
      "readOnlineEnvMode",
      "readWarCapability",
      "summarizeWarConstructibility",
      "warSourceFacts"
    ],
    "notes": "源码锚点：war.ts:26-34（ctl.leaveWar 仅 prep）、109-113（WAR_PREP_SEC/WAR_REENTRY_MS/WAR_FIGHT_SEC/WAR_END_SEC）、126（prepareHostedWar 拒绝 externalCycle/realm）、176-186（registerLocation war/battle）、202-213（finish phase=end/winnerName/onEnd）、479（leaveLocation）；wars.ts:37-59 warEntryStatus、61-119 joinWar、125+ resolveWar/WAR_PRIZE；host.ts:2647-2676 prepareGangWar、2699 travelToGangWar；cluster.ts:275-296 gangs.joinWar/admit/prepareGangWar；gangRealm.ts:536-632 admit/finish；ui/panels/war.ts:146-206；ui-shared/warResult.ts:14-72；backend/remote/index.ts:20-38 capabilities；gm.mjs GM_RUN_COMMANDS 无 gangs/war 动作。现网在线单账号无帮派竞标/两帮战局/服务端 hosted 房，旧 CSV 前置属离线单机入口→state skip；不切离线/不 GM 强构造；未 E2E。"
  },
  {
    "module": "./g6-dev-g6-16.mjs",
    "kind": "ui",
    "summary": "ROW-356 联机小队与出口菜单观测能力：readOnlineEnvMode（再导出）；readPartyCapability（只读 remote/hosted/partySize=seat.sys.party.size/realm.party.party.members 兜底、场景内玩家数/otherPlayers、大厅队籍 id/leader、backend capabilities.remoteParty、来源标注）；analyzePartyEntryMenu（读出口世界菜单 options id/text/blocked/selected；识别 use=打开全局地图、roam=前往迈阿密海滨特区 可用性；hasSoloOption/oldLabelsShown）；partyTravelSourceFacts（partyReadyMs=15000、soloBlockedText=单独进城前请先退出小队、dualEndRequiresParty、soloBlockedForParty、uiHasSoloOption=false 及 drops/party/host/party.ts/realmClient/travel 源码 refs）。",
    "exports": [
      "analyzePartyEntryMenu",
      "partyTravelSourceFacts",
      "readOnlineEnvMode",
      "readPartyCapability"
    ],
    "notes": "源码锚点：drops.ts:852-889（motel 出口 use/roam，roam→travel.go{id:\"roam\"} 不传 solo）；party.ts:31-38 PARTY_SOLO_CITY_BLOCKED/partyCityEntryBlocked、48-77 partyCityEntryPlan 标签无独自项、317-319 proposeHostTravel、425-445 partySizeOf/requiresGroupDeparture；host.ts:1409,1437-1471 interceptCityTravel（非 solo party≥2→proposeEnterCity；solo 且 party≥2→toast PARTY_SOLO_CITY_BLOCKED 拦截）；net/party.ts:30 PARTY_READY_MS=15000、749-790 proposeEnterCity readyCheck 发起 toast/另一端 enterCity 确认；realmClient.ts:1484-1490 大厅 solo 拦截；travel.ts:145-189；ui/panels/map.ts:1456-1560。0560 双端确认需两名真实玩家、0563 小队≥2 单账号不可构造且源码无独自 UI/solo 被拦截→两行 state skip + legacyCsvDiff；不伪造、未 E2E。"
  },
  {
    "module": "./g5-dev-g5-03.mjs",
    "kind": "state",
    "summary": "ROW-313 倒地/刷新状态只读观测与双号能力探测：读第二账号能力（readSecondAccountCapability：无第二真人同阵营账号/独立浏览器编排时返回不可用原因，用于 0246/0249 行级 state skip）；读倒地快照（readDownedSnapshot：locId/href/panels/identity/player 坐标 hp alive deadT downPool/action kind label dur canMove/downed/downLeftSec/stateKind/downed-screen DOM/respawnImmune/loading）；GM setup 触发倒地（triggerDownedForRefresh：waitRespawnImmuneExpired→forceDowned 非 kill 致命伤→轮询 downed，fate≠downed 返回原因）；整页刷新续档并读状态（reloadAndReadDownedState：page.reload 等价 F5→waitSceneReady(locId)→waitPendingClear→readDownedSnapshot，记录 reload 阶段/耗时）；收尾归一（recoverPlayerNormal：gmPlayerState normal+gmHeal→轮询 alive；不在场景先 initTestEnv(motel) 兜底）。",
    "exports": [
      "readSecondAccountCapability",
      "readDownedSnapshot",
      "triggerDownedForRefresh",
      "reloadAndReadDownedState",
      "recoverPlayerNormal"
    ],
    "notes": "0245 记录型不预设恢复方式；0246/0249 需第二账号行级 state skip 不伪造；GM 仅自伤 setup 与收尾 normal+heal；不建红名不锁血（HP/倒地校验类不走 god-guard）。"
  },
  {
    "module": "./g5-dev-g5-04.mjs",
    "kind": "state",
    "summary": "ROW-314 执勤巡警身份/HUD/Tab/ESC 能力：读 HUD 警用身份标识（readPoliceHudBadge：vitals 角色胶囊 text/is-police/图标 src、police-order-hud 存在/可见、权威 identity/shift）；确保进入执勤巡警（ensureOnDutyPolice：已执勤复用；civilian→preparePoliceDeskMenu+runDeskDutyJoin patrol 产品前台流程；否则返回 state/input 原因）；真实 Tab 打开背包读身份（readPoliceInventoryIdentity：inventory 面板可见/文案、identity、HUD 胶囊、onOpen 钩子截图、关闭 Tab）；真实 ESC 读菜单（readPoliceEscMenu：openEscMenuByKey+readEscMenuDetailed 条目列表）；恢复基线（restorePoliceBaseline：cleanupPoliceDuty 产品结束执勤→GM switchIdentity 兜底→回读 identity/shift）；导出联机 ESC 期望常量（POLICE_ESC_EXPECTED_IDS/DISABLED/ENABLED）。",
    "exports": [
      "POLICE_ESC_EXPECTED_IDS",
      "POLICE_ESC_EXPECTED_DISABLED",
      "POLICE_ESC_EXPECTED_ENABLED",
      "readPoliceHudBadge",
      "ensureOnDutyPolice",
      "readPoliceInventoryIdentity",
      "readPoliceEscMenu",
      "restorePoliceBaseline"
    ],
    "notes": "复用 b04-dev-b04-01/05、b02-dev-b02-11/09、b09-dev-b09-06；HUD 胶囊源码文案「警察」（旧 CSV「巡警/执勤巡警」记 limitation）；Tab 背包不渲染身份栏文案（以权威 identity+shift+HUD 胶囊记录）。"
  },
  {
    "module": "./g5-dev-g5-05.mjs",
    "kind": "state",
    "summary": "ROW-315 旧存档车辆加载四轮可见能力：读车辆记录与开关（readVehicleLegacyState：g.p.vehicles owned hp/panelDamage/shotDamage/rental + loc.vehicles live uid/defId/model/坐标/hp/panelDamage/shotDamage/destroyed + 受损车辆计数；readVehicleDamageSwitches 读 SHOT_PANEL_DAMAGE/COLLISION_PANEL_DAMAGE 源码常量）；读渲染场景图车轮（readVehicleWheelNodes：遍历 window.__view.scene 的 userData.vehModel 根，按坐标匹配最近根，读 wheel_fl/fr/rl/rr 存在/节点及祖先可见/matrixWorld 世界坐标/互异距离；waitVehicleWheelsVisible 轮询四轮可见 ≤15s）；续档刷新（reloadAndResumeRoam：page.reload→waitSceneReady(locId)→waitPendingClear→readVehicleLegacyState）；续档后确保车辆在场（ensureVehicleLiveAfterReload：已有 live 名下车辆复用，否则产品停车终端 ensureOwnedRentalLive 召回/租用，不 GM 刷车）；站到车旁（standNearVehicle：standInFrontOfVehicle 车头站位 TP+朝向）。",
    "exports": [
      "WHEEL_NODE_NAMES",
      "readVehicleLegacyState",
      "readVehicleWheelNodes",
      "waitVehicleWheelsVisible",
      "reloadAndResumeRoam",
      "ensureVehicleLiveAfterReload",
      "standNearVehicle",
      "readVehicleDamageSwitches"
    ],
    "notes": "复用 g2-dev-g2-04 ensureOwnedRentalLive、g2-dev-g2-06 standInFrontOfVehicle/readPanelDamageSwitches、start.mjs waitSceneReady、pending.mjs waitPendingClear；不写死坐标；旧存档枪损位缺失（开关 false/账号无枪损）写 limitation 不伪造；旧槽 17–20 保留位与 wheel_* 规则见 core/data/vehicleShotParts.ts:1-16。"
  },
  {
    "module": "./g5-dev-g5-06.mjs",
    "kind": "state",
    "summary": "ROW-316 单机洗钱台刷新观测能力：读洗钱台/余额快照（readLaunderState：locId/remote/hasServer、wallet cash/deposit/bcoin、bankOpen、plotId/settlementId、buildings[uid,item,cash,benches[uid,item,dirty,clean,active,cableCut,elapsed,launderTickH]]、serverId/name、soloSaveState、robrun.slot.* 键）；隔离单机页 GM runCommand 包装（soloGmRun）；自有建筑旁站位（standAtOwnBuilding：readOwnBuildingTarget + prepareCityLootStand 失败回退 resolveStand）；构造单机洗钱台可观察状态（setupSoloLaunder：GM deposit/cash/rent1 → 读建筑/bench → soloTravelTo(settlementId) → 站位 → base.deposit/base.launder/base.launderActive → GM h1 推进 → 轮询 clean>0/dirty 减少）；落盘（flushSoloSave：g.save 回读）；刷新续档回据点（reloadSoloResumeSettlement：page.reload → 等本地启动主菜单 → 真实点「出发」→ showHome → closeAll → soloTravelTo(settlementId) → readLaunderState）；前后对比（compareLaunderStates：building/bench/wallet/bankOpen 字段 diff 与 persisted 判定）。",
    "exports": [
      "readLaunderState",
      "soloGmRun",
      "standAtOwnBuilding",
      "setupSoloLaunder",
      "flushSoloSave",
      "reloadSoloResumeSettlement",
      "compareLaunderStates"
    ],
    "notes": "仅用于隔离 incognito solo slot（b09_316）；GM 仅 setup（deposit/cash/rent1/h1）；联机共享房需第二账号房主在线同据点，spec 记录待确认+limitation；不写死坐标；不触碰 lane/共享房。"
  },
  {
    "module": "./g3-dev-g3-09.mjs",
    "kind": "ui",
    "summary": "ROW-279~281 走私船坞寄存架/住宅产成品出售与权限边界辅助（基于 g3-dev-g3-05/01）：PRODUCE_RE/PRODUCE_NAME/produceSellPriceOf/moneyTextOf/saleItemAmountOf（items-weapons.json item.sell 与 round(sell×1.1×n)）；readBagStacks/findStackForGrade（背包槽位/计数/raw stack 快照）；readProduceRevision（客户端镜像 produceSaleRevision）；readExchangeState/readSaleState（寄存架 counts/list/total/revision+热钱+背包+手持货）；readProduceQuote/readShelfQuote（inv:<slot> 整叠与 stock:<id> 单件报价/检查器/主按钮/blockText/stats）；probeGameAct（产品命令探针，回执仅辅助记录）；readUiDiag；ensureBagStacks（GM 发物品+签收+pending 时 reenter 自有据点）；sellProduceStackViaUi（整叠真实 UI 出售，轮询背包- n 与热钱+amount）；sellShelfOneViaUi（寄存架真实 UI 售 1，轮询寄存架-1 与热钱+price）；carryOutShelfViaUi（inspector carry 搬出到手持）；putHeldCargoViaUi（hold tile 主按钮存入，或 expectSuccess:false 仅观察满仓禁用状态/原因）；fillExchangeToTarget（按剩余容量≤99 分块 GM camp1 填寄存架到目标总数）；splitStackViaUi（背包右键「拆分堆叠」→itemAmount 弹窗输入数量→「拆出 N 件」，UI 未命中用同源产品命令 player.splitBagStack 兜底记 via）；findForeignSettlement（非自有据点候选）。",
    "exports": [
      "PRODUCE_RE",
      "PRODUCE_NAME",
      "produceSellPriceOf",
      "moneyTextOf",
      "saleItemAmountOf",
      "readBagStacks",
      "findStackForGrade",
      "readProduceRevision",
      "readExchangeState",
      "readSaleState",
      "readProduceQuote",
      "readShelfQuote",
      "probeGameAct",
      "readUiDiag",
      "ensureBagStacks",
      "sellProduceStackViaUi",
      "sellShelfOneViaUi",
      "carryOutShelfViaUi",
      "putHeldCargoViaUi",
      "fillExchangeToTarget",
      "splitStackViaUi",
      "findForeignSettlement",
      "readInvCounts",
      "readSalesPanel",
      "closeSalesPanel",
      "openSalescenter",
      "selectSalesTile",
      "clickSalesPrimary",
      "clickSalesInspectorAction",
      "readConfirmDialog",
      "readExchangeStock",
      "supplyCargoToExchange",
      "readAccountAssets",
      "salePriceOf"
    ],
    "notes": "源码锚点：ui/panels/baseSales.ts:43,155-237,240-303,320-363（寄存架 stock:<id> 单击直售；PRODUCE=/^(weedbag|crystal|powder)_/ inv:<slot> 整叠报价/出售；full→hold reason『寄存已满』；stats cap；blockReason）；core/systems/base/settlementMarket.ts:8,15-53,76-112（EXCHANGE_CAPACITY=100；saleItemPrice/saleCargoPrice/sellBaseItem/sellCargoPrice/exchangeBlock/storeExchangeCargo/removeExchangeCargo）；core/systems/base/exchange.ts:105-146（exchangePut 货仓已满 / exchangeTake 搬出/出售/revision 校验）；ui/panels/inventory.ts:243-339 + core/systems/boxCommands.ts:239-254（右键拆分堆叠/itemAmount 弹窗/player.splitBagStack）；ui-components/web/base/{station-board,base-sales-view,station-panel-shell} 与 actions/disabled-action-field（tile/stats/empty/block/primary reason DOM）；gmSupplies.ts:95-180（camp1 货物/物品落当前据点，count 1–99，line.given 实际入账）。依赖 ./g3-dev-g3-05.mjs（已合并）与 ./g3-dev-g3-01.mjs（已合并）；ROW-279/280/281 共用本模块（DEV-G3-10/11 未再建薄壳）；g3-dev-g3-05.mjs 的 readSalesPanel 已增强返回 sections[].emptyVisible/emptyText/meta、stats[]、blockText、primary.reason（导出名不变，向后兼容）。GM 仅 setup/清理；未平台 E2E。"
  },
  {
    "module": "./b04-dev-b04-09.mjs",
    "kind": "ui",
    "summary": "ROW-224 专属编排（红名行贿边界：全部存款 all-in / 余额不足或未开户 / AI 巡警接受并放行回旅馆）：readArrestBribeView（读 arrest 面板贿赂按钮文案/金额/disabled、金额输入框、ledger、reason、bankOpen/deposit/cash）；prepareRobberBribeRound（红名 Q 投降→AI 巡警上铐→等 cuffed+arrest 面板）；setArrestAmount（真实 fill .rn-pc-amount-input+Tab 并读回按钮金额是否同步）；clickBribeButton（真实点 [data-role=bribe]）；commandOfferBribe（产品 g.act(\"police.offerBribe\",{amount},ack) 捕获同步返回/ack「资金不足」等错误串）；waitBribeOutcome（等 downed 结算屏成交 或 fresh toast 拒绝/被拒/资金不足等）；completeBribeExit（读 bribe 结算屏回执金额/巡警名→真实点 bribe-exit→waitArriveMotel 读落点/身份/存款/装备背包）；executeRobberBribe（mode=ui-default|ui-set|command|all-in；preCommand 先发超额出价观测「资金不足」；被拒按 +10000 整档等 3.4s 重试≤N；成交后对账 receiptMatches/depositDeltaMatches/cashUnchanged/receiptTextOk/arrivalOk）；reenterRoam（motel→roam 产品 travel 归一+closeIntro/ensureInput）。",
    "exports": [
      "BRIBE_FUNDS_TEXT",
      "BRIBE_MAX",
      "BRIBE_REFUSED_TEXT",
      "BRIBE_STEP",
      "clickBribeButton",
      "commandOfferBribe",
      "completeBribeExit",
      "executeRobberBribe",
      "parseMoney",
      "prepareRobberBribeRound",
      "readArrestBribeView",
      "reenterRoam",
      "setArrestAmount",
      "waitBribeOutcome"
    ],
    "notes": "复用 b04-dev-b04-06（readCustodyState/waitCustody/spawnTrackedBots/pressSurrenderKey/watchCuffSequence/clickUi/clickDownedAction/waitArriveMotel/cleanupCustody）、env-init（initTestEnv）、prologue（closeIntro）、unblock（ensureInput）。源码锚点：custodyState.ts:164-207（bribeBlock 仅 bankOpen+deposit、BRIBE.step=10000 整档或 allIn=BRIBE.remainder&&amount===deposit、资金不足、被拒加价/retrySec=3s）；police/index.ts:776-824 offerBribe（AI refuse/银行扣款）；custodySettlement.ts:186-210 bribeDemand；human.ts:365-380 refuseBribe/593-612 finishBribe/confirmBribeExit；notices.ts:44,93,103-107；policeCustody.ts:54-169,202-206（panel 禁用原因与 onBribe sync toast）；game.ts:473-483 g.act。GM 仅身份/刷警/清敌；不给钱/不发道具。未 E2E。"
  },
  {
    "module": "./b04-dev-b04-10.mjs",
    "kind": "state",
    "summary": "ROW-225~227 共享三身份对象权限 flow（只读观测 + 真实 E/面板点击 + 产品命令回执）：readPermState（一次读身份/面具/被铐/现金存款/背包计数/装备/动作/手持货物/目标 inter data（opened/looted/unlocked/alarm/cargo/drilling 等）/loc.menuOf 菜单模型/世界菜单+DOM prompt/mirrorBox.inv.slots 容器内容/container-window-view/面板/toasts/boxOpen）；listPermTargets/listPermCooldowns/findFreshShopContainers/findPreparedContainer（fresh 商店容器过滤冷却+已消耗+已打开，prepareCityLootStand 强校验站位，按 blocked 文案筛选）；preparePermStand/standAtTarget（无菜单隐藏入口时的 computeStand+tpToPoint+faceWithPrompt 兜底站位）；pressEAndObserve（真实 E 经 guard.act，轮询动作进入/容器打开/新 toast，返回前后状态）；commandInteract（产品 ctl.interact({menu:\"inter:<id>\",option}) 读同步返回/ack 错误串）；waitPermEffect/waitPermMenu/waitPermContainerOpened/closePermPanels；switchPermIdentity（GM identity + 等落地，police 等 shift）；observePoliceHiddenMenu（巡警对普通货柜：menuOf=null+无 prompt+真实 E 无动作+ctl.interact「不可用」+容器未打开）；searchAndOpenContainer（红名真实 E→动作→等容器打开→等 mirrorBox 揭示→登记消耗）；cleanupPerm（关面板/清刷敌/恢复身份基线/回读）；NOTICE 文案常量与底层再导出。",
    "exports": [
      "NOTICE",
      "cleanupPerm",
      "closePermPanels",
      "commandInteract",
      "containerIsOpen",
      "findFreshShopContainers",
      "findPreparedContainer",
      "listPermTargets",
      "listSimpleShopContainers",
      "observePoliceHiddenMenu",
      "preparePermStand",
      "pressEAndObserve",
      "readContainerGameState",
      "readContainerMenuState",
      "readLootMenu",
      "readMenuModel",
      "readMenuPrompt",
      "readPermCooldowns",
      "readPermState",
      "readWorldMenuState",
      "searchAndOpenContainer",
      "standAtTarget",
      "switchPermIdentity",
      "waitForActionEnd",
      "waitPermContainerOpened",
      "waitPermEffect",
      "waitPermMenu"
    ],
    "notes": "复用 b00-dev-b00-06（listSimpleShopContainers/readContainerMenuState/readContainerGameState/containerIsOpen/waitContainerOpened/closeContainerPanel/loadLootBlueprints/SHOP_ZONE_TYPES）、loot-interact（listCityLootTargets/prepareCityLootStand/waitForActionEnd）、multi-option（readMenuPrompt/readWorldMenuState/readMenuModel/closeLootIfOpen）、container（pressE/readCityCooldownState）、stand（faceWithPrompt/readInReach）、resource-budget（registryKey/isConsumed/markConsumed）、mask（restoreIdentity）、b04-dev-b04-06（setIdentityAndWait）。源码锚点：city/index.ts:708-732 theftBlocked/lootBlocked；studioLootRules.ts:882-891 roleBlockFor、:1736 city_container+police 入口隐藏、:1655-1760 studioStandardMenu、:1893-2070 begin、:2072-2264 done；notices.ts:8,50,52,57；location.ts:3544-3599 interact/interactAs；controls.ts:184-197 ctl.interact；game.ts:473-483 g.act；boxes.ts:120-200 boxView(mirrorBox)；city/index.ts:1026 openBox key=city:<id>。GM 仅身份/清敌；TP 仅 computeStand+tpToPoint。未 E2E。"
  },
  {
    "module": "./b04-dev-b04-11.mjs",
    "kind": "state",
    "summary": "ROW-226 专属编排（保险箱 city_safe/bp_safe_lockpick、寄存柜容器 city_container/bp_cupboard、劫案电脑 city_computer/sec_usb_terminal 三身份权限对照）：listFreshTargets/findPreparedFreshTarget（按 kind/blueprintId/排除锁闭房间与禁区/排除 city.cooldowns 与 consumed 台账/USB 个人冷却筛 fresh 候选，建筑级分区优先，prepareCityLootStand 强校验站位并按 blocked 文案筛选）；observeBlockedAttempt（读菜单 blocked/DOM 禁用→真实 E→ctl.interact(use) 回执→判 blockedOk+无动作/未打开）；waitOpenAndReveal（等容器打开+等 mirrorBox 揭示，box key city:<id>）；runSafeThreeIdentity（游客 blocked NOW→巡警 blocked notForPolice→红名菜单开锁 unblocked→真实 E→动作 kind unlock/method lockpick/label 操作中→消耗开锁器并打开保险箱揭示）；runLockerThreeIdentity（游客 blocked NOW→巡警入口隐藏 menu null+真实 E 无动作+ctl.interact「不可用」→红名搜索动作+容器打开揭示；登记消耗）；runComputerThreeIdentity（游客/巡警 blocked→红名菜单破解 unblocked/冷却中/已充满/缺 USB 分 stage→真实 E→动作 kind hack/label 充能中...→等动作结束记录 usb fill 与个人冷却副作用）；再导出 BLOCKED_*_RE/COOLDOWN_RE/ZONE_EXCLUDE 与 10 的 cleanup/re-export。",
    "exports": [
      "BLOCKED_LOCKPICK_RE",
      "BLOCKED_NOW_RE",
      "BLOCKED_POLICE_RE",
      "BLOCKED_USB_RE",
      "COOLDOWN_RE",
      "NOTICE",
      "ZONE_EXCLUDE",
      "cleanupPerm",
      "closePermPanels",
      "findPreparedContainer",
      "findPreparedFreshTarget",
      "listFreshTargets",
      "observeBlockedAttempt",
      "readContainerGameState",
      "runComputerThreeIdentity",
      "runLockerThreeIdentity",
      "runSafeThreeIdentity",
      "waitOpenAndReveal"
    ],
    "notes": "复用 b04-dev-b04-10（readPermState/listPermTargets/pressEAndObserve/commandInteract/waitPermMenu/waitPermContainerOpened/switchPermIdentity/observePoliceHiddenMenu/searchAndOpenContainer/cleanupPerm/readPermCooldowns）、loot-interact（prepareCityLootStand/readUsbState/readRunState/waitForActionEnd）、resource-budget（registryKey/isConsumed/markConsumed）、b00-dev-b00-06（readContainerGameState）。源码锚点：city/index.ts:708-732,1342-1400；studioLootRules.ts:882-891,1736,1832-1842,2021-2034,2249-2264；notices.ts:8,10,50,57,64；loot-blueprints.json（unlock_search defaults allowedFactions [\"criminal\"]/lockpick/castSec 5；bp_safe_lockpick castSec 2；bp_cupboard open_search 1.5s；bp_bank_deposit 不可达）；security-blueprints.json sec_usb_terminal allowedFactions [\"criminal\"]。GM 仅身份切换 + 工具基线补齐/回收（spec 负责）；无金钱/发枪。未 E2E。"
  },
  {
    "module": "./b04-dev-b04-12.mjs",
    "kind": "state",
    "summary": "ROW-227 专属编排（货物 city_cargo / 安防面板 city_alarm 三身份对照 + 寄存柜游客点击 + 收尾复原）：findPreparedCargo（waitUsableCargoCandidates 等动态 roll → 排除锁闭房间/禁区/冷却/已消耗 → prepareCityLootStand 强校验站位 → 读 civilian 菜单 blocked）；runCargoThreeIdentity（游客 blocked NOW 未搬起/未持货→巡警 blocked notForPolice→红名菜单「拿走货物」unblocked→真实 E→轮询动作 cargoPickup/搬起中... 与 ch.cargo 置位、货位 looted/隐藏）；dropCargoAfterRun（反引号放下手持货物并核对地面件数 groundBefore/After）；findPreparedAlarmPanel（listSecurityPanels 选 alarm=false → computeSecurityPanelStand+tpToPoint+faceWithPrompt(menu 存在) → civilian blocked NOW）；runAlarmPanelThreeIdentity（游客 blocked NOW alarm 仍 false→巡警 alarm=false 入口隐藏 menu null+真实 E 无动作+ctl.interact「不可用」→红名菜单停用 unblocked→真实 E→动作 breach/hack/破坏中... 5s→data.alarm=false→true+面板复读「警报已关闭」）；repairAlarmPanelAsCop（GM 切执勤巡警→同面板菜单「修复安保电箱」id repair→真实 E/命令回退→动作 unlock/repair 修复中... 5s→alarm=false+记录 earnings 副作用）；runLockerCivilianClick（寄存柜游客菜单 blocked NOW→真实 E 未打开/无动作/身份不变）；cleanupCargoAndPanels（遗留货物反引号放下/关面板/恢复身份基线/清刷敌）。",
    "exports": [
      "ALARM_DISABLED_RE",
      "CARGO_EXCLUDE_RE",
      "NOTICE",
      "cleanupCargoAndPanels",
      "dropCargoAfterRun",
      "findPreparedAlarmPanel",
      "findPreparedCargo",
      "markConsumed",
      "readCustodyState",
      "readPermState",
      "registryKey",
      "repairAlarmPanelAsCop",
      "runAlarmPanelThreeIdentity",
      "runCargoThreeIdentity",
      "runLockerCivilianClick",
      "switchPermIdentity"
    ],
    "notes": "复用 b04-dev-b04-10/11（readPermState/pressEAndObserve/commandInteract/waitPermMenu/switchPermIdentity/observePoliceHiddenMenu/cleanupPerm/observeBlockedAttempt/BLOCKED_*_RE/findPreparedFreshTarget）、b00-dev-b00-13（waitUsableCargoCandidates/dropHeldCargoByBackquote）、t1-safe-cargo（countGroundCargo/waitStudioActionEnd）、security-panel（listSecurityPanels/computeSecurityPanelStand）、loot-interact（prepareCityLootStand）。源码锚点：city/index.ts:1450-1535 cargoPickupBlock/grabCityCargo/city_cargo 菜单与 begin（搬起中...）；drops.ts:586-602 putDownCargo；security.ts:193-265 city_alarm menu/begin/done（police repair/notForPolice、criminal 停用/alarmDisabled/破坏中... 5s 修复中... 5s）；notices.ts:8,50,64；dynamicCargo.ts:581-646；loot-blueprints.json cargo_carry defaults allowedFactions [\"criminal\"]/carry/0.5s；security-blueprints.json sec_alarm_panel allowedFactions [\"criminal\",\"police\"]。GM 仅身份/清敌；无物品/金钱 GM；TP 仅 computeSecurityPanelStand+tpToPoint / prepareCityLootStand。未 E2E。"
  },
  {
    "module": "./g5-dev-g5-15.mjs",
    "kind": "state",
    "summary": "ROW-325 专属并供 G5-16~18 复用的联机小队探测 flow：readOnlineProbeContext（remote/hosted/场景/partySize/同场其他真人数/身份/openid/能力）；readPartyLockView（小队面板 DOM：.rn-pc-pm-lock-bar 可见 + .rn-pc-pm-lock-pill 文案/title(lockTip) + .rn-pc-pm-lock-desc + invite box input/button 禁用态/reason + emptySlots muted + footerVisible）；submitPartyInviteWithFeedback（toastsBefore → submitPartyInvite 真实输入+点击 → 客户端即时拒绝不等待，否则轮询 fresh toast 捕获服务端错误 toast → 回读 panel/state 计算 outgoing/member delta 与 partyIdChanged）；newRandomOpenId（随机 32 位小写 hex 非全零 openid 用于「格式合法但不存在」探测）；probePartyInviteInvalid（6 位数字 + 不存在 openid 两次邀请探测）；waitPartyPanelStable（等待面板/输入框/按钮稳定）；源码事实常量 partyInviteSourceFacts/partyCoopSourceFacts/partyCityLockSourceFacts/partyLeaveSourceFacts/containerBusySourceFacts（openid/validatePartyInviteInput/服务端 errors/readyCheck 15s/接受拒绝超时/城市锁编成/离开小队/容器占用与 busyBy）；并再导出 g5-dev-g5-12 的 readSecondAccountCapability/readPartyState/readPartyPanel/openPartyPanel/closePartyPanel/setPartyInput/submitPartyInvite/ensureSoloPartyState。",
    "exports": [
      "closePartyPanel",
      "containerBusySourceFacts",
      "ensureSoloPartyState",
      "newRandomOpenId",
      "openPartyPanel",
      "partyCityLockSourceFacts",
      "partyCoopSourceFacts",
      "partyInviteSourceFacts",
      "partyLeaveSourceFacts",
      "pollUntil",
      "probePartyInviteInvalid",
      "readOnlineProbeContext",
      "readPartyLockView",
      "readPartyPanel",
      "readPartyState",
      "readSecondAccountCapability",
      "setPartyInput",
      "submitPartyInvite",
      "submitPartyInviteWithFeedback",
      "waitPartyPanelStable"
    ],
    "notes": "复用 g5-dev-g5-12（readSecondAccountCapability/readPartyState/readPartyPanel/openPartyPanel/closePartyPanel/setPartyInput/submitPartyInvite/ensureSoloPartyState）、b09-dev-b09-06（readToasts）、poll.mjs。源码锚点：core/openid.ts:1-15；backend/partyHud.ts:227,257-289；ui/panels/party.ts:91-112,247-256,302,315-330；backend/remote/social.ts:191-213；realm-ui/realmParty.ts:19-41,78-91；redname-server services/lobby/internal/service/social.go:135-230,336-375 与 repo/party/memory.go:256-330；errorspb/failures_gen.go:93-103；net/party.ts:30,648-666,749-790,1088-1090,1129-1155；net/host.ts:886-912,1437-1471；core/systems/city/lootSession.ts:113-170,202；studioLootRules.ts:1739,1819；city/index.ts:722,1189,1408,1454,1603；boxes.ts:192。双号行按 readSecondAccountCapability 行级 state skip，不伪造第二端。未 E2E。"
  },
  {
    "module": "./g5-dev-g5-16.mjs",
    "kind": "state",
    "summary": "ROW-326 专属 flow：probeCityPartyLock（联机 roam 城内真实 P/API 开小队面板 → 读 readPartyPanel/readPartyLockView/readPartyState/readOnlineProbeContext → hooks.onOpen 截图后 closePartyPanel）；analyzeCityPartyLock（归一断言：panel.open、remote/locId roam、lockVisible、pill 文案含锁定、pill title(lockTip) 含主城行动/锁定/编成、desc 含返回火烈鸟礁、邀请输入/按钮任一禁用；输出 problems 与精简 lock/panel/state/ctx）；并再导出 g5-dev-g5-12 的 readPartyPanel/readPartyState/openPartyPanel/closePartyPanel、g5-dev-g5-15 的 readPartyLockView/readOnlineProbeContext/partyCityLockSourceFacts/partyCoopSourceFacts、g6-dev-g6-16 的 readPartyCapability/partyTravelSourceFacts。",
    "exports": [
      "analyzeCityPartyLock",
      "closePartyPanel",
      "default",
      "openPartyPanel",
      "partyCityLockSourceFacts",
      "partyCoopSourceFacts",
      "partyTravelSourceFacts",
      "probeCityPartyLock",
      "readOnlineProbeContext",
      "readPartyCapability",
      "readPartyLockView",
      "readPartyPanel",
      "readPartyState"
    ],
    "notes": "复用 g5-dev-g5-12、g5-dev-g5-15、g6-dev-g6-16。源码锚点：backend/partyHud.ts:48-59,227；core/data/cityMaps.ts:7；ui/panels/party.ts:302,315-318,326,329-330；ui/panels/partyData.ts:164-205；ui-components/web/social/party-modal-view/index.ts:197-200,284-286；net/party.ts:30,749-790,1088-1090,1129-1155；drops.ts:867-886；party.ts:31,35-77；host.ts:1437-1471；realmClient.ts:1484-1490。0532/0533 双号 state skip；0534 单账号执行（limitation：城内仅本人，锁定键为房间）。未 E2E。"
  },
  {
    "module": "./g5-dev-g5-17.mjs",
    "kind": "state",
    "summary": "ROW-327 专属 flow：probeSoloPartyFooter（motel 联机 ensureSoloPartyState 离残留队伍 → 真实 P/API 开小队面板 → 读 readPartyPanel/readPartyLockView/readPartyState/readOnlineProbeContext → hooks.onOpen 截图后 closePartyPanel）；analyzeSoloFooter（归一断言：panel.open、remote、partyId=null、footer=null（未组队不渲染底栏/无离开小队/解散小队/确认离开按钮）、memberSlots=1（本人）、emptySlots=2、motel 安全区 lockVisible=false；输出 problems 与精简 panel/state/ctx/selfSlot/lock）；再导出 g5-dev-g5-12 的 readPartyState/readPartyPanel/openPartyPanel/closePartyPanel/ensureSoloPartyState、g5-dev-g5-15 的 readPartyLockView/readOnlineProbeContext/partyLeaveSourceFacts。",
    "exports": [
      "analyzeSoloFooter",
      "closePartyPanel",
      "default",
      "ensureSoloPartyState",
      "openPartyPanel",
      "partyLeaveSourceFacts",
      "probeSoloPartyFooter",
      "readOnlineProbeContext",
      "readPartyLockView",
      "readPartyPanel",
      "readPartyState"
    ],
    "notes": "复用 g5-dev-g5-12、g5-dev-g5-15。源码锚点：ui/panels/partyData.ts:164-205（buildPartyFooter !partyId→null、leaveLabel/leaveDisabled/locked hint）；realm-ui/realmParty.ts:19-41（partyLeaveCopy 解散小队/已解散小队/2 人队通用文案/3 人队队长移交/你已离开小队）；ui/panels/party.ts:136-150,232-279；backend/remote/social.ts:225+；redname-server social.go:336-375 PartyLeave 与 repo/party/memory.go:256-330 leaveLocked（剩≤1 人整队解散；剩 2 人队长离队→sort.Strings 最小 openid 继任）。0536 双号 state skip + 单账号未组队面板探测。未 E2E。"
  },
  {
    "module": "./g5-dev-g5-18.mjs",
    "kind": "state",
    "summary": "ROW-328 专属 flow：readContainerBusyCapability（只读联机环境/容器能力：remote/hosted/locId/locKind/identity/playerCount/otherPlayers/city_container 总数与 fresh 数/当前 busyBy 容器数/cityRun points+wanted；不站到容器前、不按 E、不消耗容器资源）；analyzeContainerBusyEnv（校验联机上下文与容器能力可读、remote=true、locId=roam、otherPlayers 数值、readSecondAccountCapability.available=false 且 reason 含「第二」；输出 problems/singleAccount/otherPlayers/partySize/containerTotal/freshContainers/busyContainers/sample/second）；并再导出 g5-dev-g5-15 的 readOnlineProbeContext/containerBusySourceFacts/readSecondAccountCapability。",
    "exports": [
      "analyzeContainerBusyEnv",
      "containerBusySourceFacts",
      "default",
      "readContainerBusyCapability",
      "readOnlineProbeContext",
      "readSecondAccountCapability"
    ],
    "notes": "复用 g5-dev-g5-15。源码锚点：core/systems/city/lootSession.ts:113-170,202（current held/busy/claim/release/revealLoot）；studioLootRules.ts:1739,1819（grid_search option blocked=role??busy）；city/index.ts:722,1189,1408,1454,1603；boxes.ts:192；net/host.ts:886-912（公共 inter 快照 data.busyBy=ownerId 同步）。0537/0538/0539 双号（两名真人 criminal 同城同柜）state skip；单账号仅做环境/容器能力只读探测。未 E2E。"
  },
  {
    "module": "./g5-dev-g5-11.mjs",
    "kind": "state",
    "summary": "ROW-321 单机存档刷新待领货款观测能力：readSoloSaleState（隔离单机页 window.__game=Game：remote/hasServer/locId/locKind/locName/identity/masked/faction/cash/deposit/bankOpen/背包 counts+slots/player 位置/loadingVisible/panels/serverId/serverName/robrun.slot.* 键与 hasSlotSave/cashZones（仅 city_cash 投影 data.cash/owners/byOwner/protected，优先 live interById）/toasts/href）；readSoloSaveSummary（解析 robrun.slot.<slot>.robrun.save={profile,server}，sys.cashSettlement.lots 各 zoneKey count/activeCount/remainingSum/totalSum/owners/protectLeft 与 lotsRemainingSum）；flushSoloSave（调用产品 g.save() 回读结果 + 读 slot 摘要）；soloGmGiveItem（隔离单机 slot setup：backend.gm.giveItem → tools.give，轮询背包计数 +count）；enterSoloRoam（产品命令 travel.go{id:'roam'}→enterCity，轮询 locId=roam/playerReady/loading 隐藏）；ensureSoloCriminal（真实 T 优先 mask.ensureCriminal，失败 local GM switchIdentity 兜底，轮询 identity=criminal 且 masked/faction，记录 method）；readAllCashZones（全部 city_cash 投影与总额）；readCashPrompt（prepareCityLootStand 1.5m 动态站位 + requireMenu，读取 city_cash 菜单模型/DOM title/note/options/toast 原文与 loc.menuOf note，不点击/不领取）；doSoloFenceDeal（pickFenceTargets→openFencePanel 真实 E/面板→stageFenceGoods→clickFencePrimary→轮询 cashZone.data.cash 增加且背包 item 减少；UI 未命中时同源产品命令 city.fence{slots,expected} 兜底记 via；onStaged/onAfter 回调供截图）；reloadSoloResumeRoam（page.reload 等价 F5→等本地启动主菜单→onBoot 回调→真实点「出发」→showHome→closeAll→若不在 roam 则 travel.go 回 roam→readSoloSaleState；记录 boot/runClick/home/travel）；diffPending（刷新前后 zones/pending/total/preserved/preservedExact/zoneStillPresent/cashUnchanged/invUnchanged 记录型对比，preserved 只作布尔记录）。",
    "exports": [
      "readSoloSaleState",
      "readSoloSaveSummary",
      "flushSoloSave",
      "soloGmGiveItem",
      "enterSoloRoam",
      "ensureSoloCriminal",
      "readAllCashZones",
      "readCashPrompt",
      "doSoloFenceDeal",
      "reloadSoloResumeRoam",
      "diffPending"
    ],
    "notes": "仅用于隔离 incognito 单机 slot（b09_321）；GM 仅隔离单机 setup（giveItem watch 1 件；真实 T 失败时 switchIdentity）与收尾恢复；不写死坐标（fence/cashZone 运行时 pickFenceTargets + prepareCityLootStand）。源码锚点：core/systems/city/index.ts:1641-1748 completeFenceDeal；cashSettlement.ts:29-55,110-227,239-338,424-441,446+ restoreCashZones（Miami note「长按交互领取货款。」/option「领取现金」）；core/soloSave.ts:5-13,51-88；core/game.ts:500-524,562-606 save；main.ts:1054-1058 pagehide→g.save；ui/boot.ts:18-28 showHome；core/locations/miami.ts:24-28 travel.go pick=enterCity civilian→roam；core/world/location.ts:3976-4013 refreshLoadout（ch.faction/masked）。CSV 0519 明确记录实际表现不预设恢复规则 → preserved 仅布尔记录，不硬判 true。"
  },
  {
    "module": "./g5-dev-g5-12.mjs",
    "kind": "ui",
    "summary": "ROW-322/323/324 联机小队面板共享能力：readSecondAccountCapability（双号行 skip 依据：第二账号环境变量探测 available=false 与需第二真人账号+独立浏览器同联机火烈鸟礁的说明）；readPartyState（读 realm.openid/remote/locId/backend.social.party() 快照：partyId/leaderOpenId/memberIds/memberNames/memberCount/outgoingInvites/invite/identity/panels/backendPartyMode）；readPartyPanel（小队管理 DOM：.rn-pc-party-modal-view[data-rn-component=party-modal-view] open/panelVisible/viewVisible/mode(ready|offline|notice)/title/tabs[data-tab-id,label,active]/slots[data-kind=member|invite|empty + name/tags(selfTag,status)/isMe/copyIdShort/otherIdShort/otherIdFull/iconSrc/cta/hint/muted/interactive]/memberSlots/inviteSlots/emptySlots/banner(inviter/text/buttons)/inviteBox(input value/placeholder/ariaLabel/maxLength/disabled/invalid, reason, reasonVisible, button text/disabled/busy)/footer/candidates/lockVisible/bodyText）；openPartyPanel（真实 KeyP（menu.party online）→ 轮询面板，失败 window.__panels.open('party') 兜底并记 via；先关闭其它面板）；closePartyPanel（真实关闭按钮→ESC→面板 API 兜底）；setPartyInput（真实点击+fill 填充邀请输入框并回读 value）；submitPartyInvite（setPartyInput → 读基线与按钮状态 → 真实点击「邀请组队」或 Enter → 等 550ms → 读输入值保留/errorText/.rn-pc-pm-reason/aria-invalid/button/partyBefore/partyAfter/outgoingDelta/memberDelta/partyIdChanged）；ensureSoloPartyState（残留队伍时产品 backend.social.leaveParty 离队并轮询 partyId=null；残留 outgoingInvites 等 30s TTL 过期）。",
    "exports": [
      "readSecondAccountCapability",
      "readPartyState",
      "readPartyPanel",
      "openPartyPanel",
      "closePartyPanel",
      "setPartyInput",
      "submitPartyInvite",
      "ensureSoloPartyState"
    ],
    "notes": "ROW-322/323/324 共用本模块；全程真实 UI（KeyP/fill/click），不写死坐标。源码锚点：core/data/controls.ts:107 menu.party=KeyP(online)；ui/panels/party.ts:246-255,288-295,329-380（idError/validatePartyInviteInput/未组队 showInviteBox/tab 小队(n/3) 仅 partyId 存在/inviteDisabledReason）；ui-components/web/social/party-modal-view/index.ts:218-232,284-380 + slots.ts:138-250 + controls.ts:67-100,235-325（.rn-pc-pm-reason/aria-invalid/.rn-pc-pm-input/.rn-pc-pm-btn）；backend/partyHud.ts:257-289 validatePartyInviteInput（空/不完整/「玩家 ID 格式不正确」/「不能邀请自己」/已在队/「小队人数已满（上限 3 人）」/「待回应的邀请已满」）、:329-338 partyPanelStateOf/buildRealmPartyView（未组队 ids=[openid] 仅本人 1 人）；backend/remote/social.ts:123-230 party()/inviteToParty；core/openid.ts:1-15（32 位小写十六进制 openid）；services/lobby/internal/service/social.go:135-230（ErrLobbySquadSelfInvite/ErrLobbySocialTarget/ErrLobbySquadFull/仅队长）。双号行由调用方按 readSecondAccountCapability 行级 data-precondition(state) skip，不伪造 B 端。"
  },
  {
    "module": "./b04-dev-b04-13.mjs",
    "kind": "ui",
    "summary": "ROW-228 巡警普通容器入口隐藏 / 散件货物展柜被限 / 警站补弹回满：snapshotLootTarget（只读交互物快照 inv/yield/data 前后对比）；probeBlockedLootTarget（运行时枚举 fresh 候选→站位→读 blocked 菜单→快照→真实按 E+ctl.interact→回读快照对比）；runPoliceScatterCargoDisplay（依次对 city_scatter=个人物品取用受限、city_cargo/city_display=海湾巡警无法使用做被拒观测）；runPoliceContainerDenied（civilian 菜单 blocked=成为红名→GM 切 police→菜单入口隐藏 menu null→真实按 E/ctl.interact 无动作）；runPoliceRefillFull（preparePoliceRefillSpot→refillAtStationAndReadback makeGap:true 移除 1 发 pistol_ammo_1→7s 补给动作→备弹=套装配发上限+toast）。",
    "exports": [
      "default",
      "probeBlockedLootTarget",
      "runPoliceContainerDenied",
      "runPoliceRefillFull",
      "runPoliceScatterCargoDisplay",
      "snapshotLootTarget"
    ],
    "notes": "源码锚点：core/systems/city/index.ts:708-733 lootBlocked/theftBlocked、:1102/1520-1535、:1588-1650；studioLootRules.ts:882-891 roleBlockFor、:1736-1737 city_container+police→menu null；notices.ts:8,50,52,57；police/index.ts:2585-2635 police_refill；police/loadout.ts:149-166 refillAmmo；police/patrolCars.ts:14-21 refillTrunkBlock；shared/dictionaries/police-identity-rules.json refillSec=7。旧 CSV：0294 巡警提示「无法使用」按源码入口隐藏+ctl.interact「不可用」记 legacyCsvDiff；0295 散件文案为 bagRestricted「个人物品取用受限」。GM 仅身份切换/锁血/TP 站位/移除 1 发备弹制造缺口（净零）；作者静态自检未 E2E。"
  },
  {
    "module": "./b04-dev-b04-14.mjs",
    "kind": "ui",
    "summary": "ROW-229 执勤 Tab 受限+配发装备核对 / 巡警电脑与门（破门+悄悄开锁）被限 / 合法证物没收：runPoliceTabRestricted（真实 Tab→toast 个人物品取用受限+inventory 不驻留+仍执勤，equipMatchesGear 5 槽与 kitDiff 对 expectedLoadout）；runPoliceDoorDenied（运行时选 ordinary 上锁门，必要时执勤背包 GM 补 1 lockpick 用于非消耗核对，菜单 force/silent+lockpick 均 blocked=海湾巡警无法使用，按 E/ctl.interact 被拒后回读门/开锁器）；readDropSnapshot（扫描场景 criminalLoot=true 掉落包）；runPoliceEvidenceSeize（GM 刷 1 camper 并冻结→巡警产品武器真实开火击杀→等红名死亡掉落→站到 drop 读「没收」→真实按 E 进入 collect 6s→掉落移除+shift.earnings 增加）。",
    "exports": [
      "default",
      "readDropSnapshot",
      "runPoliceDoorDenied",
      "runPoliceEvidenceSeize",
      "runPoliceTabRestricted"
    ],
    "notes": "源码锚点：playerBagAccess.ts:33-56 bagOpenBlock(police)=bagRestricted；ui/panels/inventory.ts:688-693 locked→toast+close；city/index.ts:1341-1400 computerRoleBlock→notForPolice；drops.ts:390-505 drop 没收（POLICE_SEIZE_SEC=6，done→settleHeistLoot+removeInter+policeSeized→police/index.ts:3038 pay loot 入 shift.earnings）、:637-810 door ordinary force/silent+lockpick roleBlock；rules.ts:43-48 dropBotLoot（criminalLoot=faction===\"criminal\"）；ai/index.ts:245-282 spawnBotChar（camper→criminal+武器）；security-blueprints.json sec_door_ordinary_alarmed/sec_usb_terminal allowedFactions=[\"criminal\"]；custodySettlement.ts evidenceOf 仅上铐/送监审计无可见警用容器→legacyCsvDiff/limitation。GM 仅身份/锁血/移除 1 发备弹/临时 1 lockpick（回基线）/刷 1 camper 冻结（清敌），击杀为真实开火；作者静态自检未 E2E。"
  },
  {
    "module": "./b04-dev-b04-15.mjs",
    "kind": "ui",
    "summary": "ROW-230 钥匙门巡警/红名行为 + 本地地图（M）标记读取/分类/开关/残留探针：runKeyDoorPoliceVsCriminal（开始时即安装 door observer→运行时选可达 Key 门 RoomKey/VipKey→civilian 菜单 blocked=成为红名→GM 按基线补对应钥匙→GM 切 police（执勤包无 key 时 GM 补 1 把）→巡警菜单「开锁」blocked=海湾巡警无法使用、按 E/ctl.interact 被拒、门/钥匙未变→切 civilian+ensureCriminal 产品 T 戴面具→同门「开锁」可用→真实按 E 抓 kind=unlock/method=key|card→门 unlocked&open、钥匙-1、非 breach/force）；readMapMarkersDetailed（.rn-pc-cm-marker 详细 DOM+stale 探针计数）；classifyMapMarkers（纯函数：policeExclusiveStrict/policeOnlyAll/radar/policeCars/alarm/heistPolicies/keylocks/timedEvents/focus，按 hasRadio 排除雷达）；openMapForMarkers（openLocalMap 真实 menu.map 键+兜底记 via+分类）；closeMapByInput（真实 M/Esc 关闭+panel API 兜底记 via）；markMapStaleProbe/countMapStaleProbes（DOM 残留探针）。",
    "exports": [
      "classifyMapMarkers",
      "closeMapByInput",
      "countMapStaleProbes",
      "default",
      "markMapStaleProbe",
      "openMapForMarkers",
      "readMapMarkersDetailed",
      "runKeyDoorPoliceVsCriminal"
    ],
    "notes": "源码锚点：drops.ts:626-810 door.menu/begin/done（key 门 roleBlock=securityFactionBlockNotice(sec_door_room_key,police)=notForPolice；key unlock done 扣 1 把+openDoor(\"key\")，rule.noiseRadiusM=8→noise kind=\"step\" 非 \"crash\"；VipKey method=card）；security-blueprints.json sec_door_room_key allowedFactions=[\"criminal\"]；map.ts:245-300,560-800,1940-1972（localActivityPins 过滤 heist/bank；rolePins→act:<pin.id>；keylock:仅非 police），mapIdentity.ts:97-103,144-170，pins.ts:22-86,123-140,286-324（ROLE_PIN_VIEWERS、policeVehicleVisible police 见全城警车）。旧 CSV「巡警开锁可用/门界面完整展开」与源码冲突按源码记 legacyCsvDiff。作者静态自检未 E2E；门解锁为不可逆一次性世界变更；GM 钥匙仅准入并回基线。"
  },
  {
    "module": "./b04-dev-b04-16.mjs",
    "kind": "ui",
    "summary": "ROW-231 先开地图面板再换身份标记不残留：runMapRefreshAfterIdentityChange（游客 openMapForMarkers 读标记/分类→markMapStaleProbe 打 DOM 残留探针→closeMapByInput 真实 M/Esc 关闭→ensureCriminal 产品 T 戴面具切劫匪等 identity=criminal&masked=true→重开 M→countMapStaleProbes 应 0→无警务专属越权标记/总数>0→记录 onlyCivilian/onlyCriminal 差异→关闭地图）。",
    "exports": [
      "default",
      "runMapRefreshAfterIdentityChange"
    ],
    "notes": "复用 b04-dev-b04-15（openMapForMarkers/readMapMarkersDetailed/classifyMapMarkers/markMapStaleProbe/countMapStaleProbes/closeMapByInput）、b04-dev-b04-10（readPermState）、mask.mjs（ensureCriminal/readMaskState）。源码锚点：ui/panels.ts:490-590 mountPanel/close 销毁；ui/panels/map.ts:1940-1972 registerPanel map live:1；city-map-view/markers.ts keyedList；pins.ts:22-86,123-140,286-324；mapIdentity.ts:97-103,144-170；player.ts:844-915 putOnMask；location.ts:4011 ch.masked=identity===criminal。探针仅写 DOM data-rn-stale-probe 不参与产品逻辑；作者静态自检未 E2E。"
  },
  {
    "module": "./g5-dev-g5-07.mjs",
    "kind": "state",
    "summary": "ROW-317 单机帮派冲突页与战场入口能力：读单机帮派战争/入口状态（readGangWarState：g 权威 remote/hasServer/locId/loading/clockH/hourOfDay/identity/bankOpen/deposit/playerGang{id,name,tag,memberCount,bank,frozen}/wars[businessId,resolved,prepareH,slotOwner,attacker,rosterLocked,bids,involvesPlayerGang]/bidTargets/businesses + 冲突页 DOM article.rn-pc-gv-war 卡面/join 按钮/空态/claims + HUD 文本扫描「公会战可进入/地盘战可进入」与 toasts）；隔离单机页 GM runCommand 包装（soloGmRun）；单机建帮（setupSoloGang：GM deposit 开户+存款 setup → 产品命令 gangs.foundGang → 轮询 playerGang）；运行期键位打开帮派面板并真实点「冲突」页签（openGangConflictsTab：readRuntimeKeymap+pressCode(menu.gang)→readGangPanelState→clickGangTab）；无可用入口时尝试进入（attemptWarEntry：有可用 join 按钮则真实点击并读反馈；否则记录无入口 + 产品命令 gangs.joinWar 返回原文 + 阻止判定）；关面板读 HUD（closePanelsAndReadHud）。",
    "exports": [
      "readGangWarState",
      "soloGmRun",
      "setupSoloGang",
      "waitFreightIntroClear",
      "readFreightIntroProbe",
      "openGangConflictsTab",
      "attemptWarEntry",
      "closePanelsAndReadHud"
    ],
    "notes": "仅用于隔离 incognito solo slot（b09_317）；GM 仅 deposit（setup）；不写死坐标；联机托管地盘战不纳入支持性结论；HUD 源码文案「公会战可进入」与 CSV「地盘战可进入」同时扫描记录。"
  },
  {
    "module": "./g5-dev-g5-08.mjs",
    "kind": "state",
    "summary": "ROW-318 单机存档刷新/续档对账能力（本波 G5-09/G5-10 复用）：读主菜单续档首页（readMainMenuResume：mainMenu 面板/main-menu-view/出发按钮文本与可见性/目标文案/导航项 data-nav disabled+原因/续档入口扫描/存档键与 saved profile 摘要/g 权威 hasServer/where/profile）；读全量单机快照（readSoloFullSnapshot：钱包 cash/deposit/bankOpen、背包 slots 与按 id 件数、枪弹 ammo 汇总、equip、vehicles、教程 profile.sys.guide done/flags、待完成批次 lenny.launder+base benches+parkedVehicleLoot、位置/朝向 player xyz/yaw+viewYaw、server/profile、slotKeys）；读位置朝向（readPositionYaw）；整页刷新等主菜单（reloadSoloWaitMainMenu）；点主菜单「出发」续档回目标场景（clickRunResumeSolo：真实点击→落屏记录 map/场景→产品 travel.go 回场景→快照；配套 locIdMatches/travelSoloTo 兼容据点目的 id st0 与场景 locId settlement:st0）；产品命令交易（buyAmmoTransaction：economy.buy 黑市手枪弹药 price=2，失败备选 gangs.foundGang 扣存款 5500；AMMO_ITEM 常量）；前后逐项对比（diffSoloSnapshots：cash/deposit/bag/ammo/vehicles/guide/benches/lennyLaunder before/after/delta/same 与 noDoubleBookkeeping）；关面板静默（closePanelsQuiet）；隔离单机页 GM runCommand 包装（soloGmRun）。",
    "exports": [
      "AMMO_ITEM",
      "soloGmRun",
      "readMainMenuResume",
      "readSoloFullSnapshot",
      "readPositionYaw",
      "reloadSoloWaitMainMenu",
      "locIdMatches",
      "travelSoloTo",
      "clickRunResumeSolo",
      "buyAmmoTransaction",
      "diffSoloSnapshots",
      "closePanelsQuiet"
    ],
    "notes": "仅用于隔离 incognito solo slot（主档 b09_318；首次无存档 b09_318_first）；GM 仅 deposit/cash（setup）；不写死坐标；全量快照/对比供 G5-09/G5-10 复用；0510 记录型不判未确认落点规则。"
  },
  {
    "module": "./g5-dev-g5-09.mjs",
    "kind": "state",
    "summary": "ROW-319 单机禁存储/刷新对账/进行中洗钱批次能力：禁存储隔离页（openStorageBlockedGame：addInitScript 让 window.localStorage/sessionStorage getter 与 Storage 方法抛 SecurityError + pageerror/console 收集；readStorageBlockedState 采样页面/loading/主菜单/出发/fatal/toast/hasGame/storageProbe/savedKeys；observeStorageBlocked 多次采样取最丰富样本；tryBuildCharacterOnBlocked 主菜单出现时真实点出发否则记录入口未出现；attachStorageErrorCollectors）；洗钱一轮+购买前置（prepareLaunderRoundForRefresh：setupSoloLaunder→base.takeClean→base.launderActive false→buyAmmoForReconcile economy.buy 黑市手枪弹药 price=2）；对账快照（readReconcileState：全量快照+readLaunderState；diffReconcileStates：逐项 same/delta/noDoubleBookkeeping 含 bench/buildingCash）；莱尼代洗批次（readLennyBatch：p.lenny.launder 原始字段 + 字典常量推算 remainingSec/nextSliceSec/expectedCleanRemaining；loadLennyBatch：economy.loadLaunderer 30000；LENNY_SLOT 常量 cap=100000/ratePerSec=60/slice=10000/cleanRatio=0.5）；洗钱界面（readLaundererPanel 读 panel launderer 文本/数字/按钮/inputs/toasts；tryOpenLaundererPanel：产品事件 g.bus.emit('openPanel',{panel:'launderer'}) 后轮询面板可见）；透出 closeStorageContext/openIsolatedGame/flushSoloSave。",
    "exports": [
      "LENNY_SLOT",
      "attachStorageErrorCollectors",
      "openStorageBlockedGame",
      "readStorageBlockedState",
      "observeStorageBlocked",
      "tryBuildCharacterOnBlocked",
      "buyAmmoForReconcile",
      "prepareLaunderRoundForRefresh",
      "readReconcileState",
      "diffReconcileStates",
      "readLennyBatch",
      "loadLennyBatch",
      "readLaundererPanel",
      "tryOpenLaundererPanel",
      "closeStorageContext",
      "openIsolatedGame",
      "flushSoloSave"
    ],
    "notes": "仅用于隔离 context（禁存储 slot b09_319_nostorage + 单机 slot b09_319）；GM 仅隔离 slot setup（deposit/cash/rent1/h1）；0513/0515 记录型不判产品通过或失败；依赖 g5-dev-g5-06.mjs 的 setupSoloLaunder/readLaunderState/flushSoloSave（本波同时修复 g5-dev-g5-06.mjs 据点目的 id st0 与场景 locId settlement:st0 匹配，无新增导出）与 g5-dev-g5-08.mjs 的刷新/续档/快照原语。"
  },
  {
    "module": "./g5-dev-g5-10.mjs",
    "kind": "state",
    "summary": "ROW-320 单机教程/倒地/成交未取货款刷新能力：教程进度（readTutorialState：profile.sys.guide done/flags/loopVersion + HUD 任务卡文本 + 目标文本命中；normalizeTutorial 派生 CHAIN 首未完成步骤 id/标题；TUTORIAL_CHAIN 常量；completeTattooistTalk：findStandFor({id:'tattooist'}) 站位→openDialogue 交谈→点答案按钮/按 E→轮询 done 含 prison_talk 且 kol>=1）；红名身份（readSoloMaskState；soloSwitchToCriminal：真实按住 T 触发 maskUp 优先，失败回退本地 GM switchIdentity，记录 method）；成交未取货款（stageFencePendingCash：prepareCityLootStand 站位 + 产品 ctl.interact 开容器 + player.takeAll 取可售物品 + 销赃面板 DOM 暂存/成交 + waitFenceSettlement，不领取并读 city_cash 待领汇总；readPendingCashSummary：readAllCashZones + readEconomySnapshot + 可选 prepareCashMenuStand 站位读现金区菜单不领取）；倒地恢复（recoverDownedSolo：产品 ctl.respawn 轮询 alive）；单机 travel（travelAndRead）；隔离单机页 GM runCommand 包装（soloGmRun）。",
    "exports": [
      "TUTORIAL_CHAIN",
      "soloGmRun",
      "readTutorialState",
      "normalizeTutorial",
      "completeTattooistTalk",
      "readSoloMaskState",
      "soloSwitchToCriminal",
      "stageFencePendingCash",
      "readPendingCashSummary",
      "recoverDownedSolo",
      "travelAndRead"
    ],
    "notes": "仅用于隔离 incognito solo slot（b09_320）；GM 仅自伤触发倒地/红名回退/收尾恢复；不锁血（0517 校验倒地/HP 真实链路）；红名入口封装于 soloSwitchToCriminal；单机容器/销赃链自实现（不经 guard.act，避免单机 route.view 缺失导致 env pending）；0517/0518 记录型不判未确认规则通过或失败；依赖 g5-dev-g5-08.mjs 刷新/续档原语与 g5-dev-g5-03.mjs 倒地读取/触发。"
  },
  {
    "module": "./g5-dev-g5-23.mjs",
    "kind": "ui",
    "summary": "ROW-333 恢复码入口与校验观测能力：legacyRecoveryEntryUrl（baseQueryOnlineUrl + backend=local 走 legacy non-realm online 分支，暴露恢复码入口）；readOnlineTokenStorage（只记录 localStorage/sessionStorage 的 robrun.online.* 键名与 hasLocalToken/hasSessionToken/hasSessionRecover 布尔，不保存/打印凭据值）；readLegacyRecoveryState（[data-rn-component=profile-onboard-view] 内 .rn-pc-profile-onboard-link 文本/可见性、[data-section=recovery] 可见性/label/input(value/aria-label/placeholder/disabled)/.rn-pc-profile-onboard-err 错误原文/恢复按钮 恢复存档并进入/bodyText + 在线存储键）；openLegacyRecoveryEntry（入口屏幕分类→主菜单真实点「出发」（clickHomeRun，失败 data-role=run 兜底）→等 onlineOnboard→真实点击恢复码链接→轮询 recovery box 可见，记录 via/linkText/状态）；submitRecoveryCode（真实点击恢复输入框 fill 原文→点击恢复按钮→轮询错误文案出现；返回 inputValue/inputKept/errorText/errorVisible/stillOnboard/buttons/storage）；recoverySourceFacts（TOKEN_RE/文案/入口/恢复失败 toast 源码锚点）。",
    "exports": [
      "legacyRecoveryEntryUrl",
      "readOnlineTokenStorage",
      "readLegacyRecoveryState",
      "openLegacyRecoveryEntry",
      "submitRecoveryCode",
      "recoverySourceFacts",
      "closeIsolated",
      "waitEntryScreen"
    ],
    "notes": "仅隔离 incognito context 使用（复用 g5-dev-g5-01 openEntryIsolated/baseQueryOnlineUrl/readEntryScreen/clickHomeRun/closeIsolated）；不触碰 lane 会话/凭据、不打印 token。源码锚点：ui-shared/onlineSession.ts:1-30,140-147（TOKEN_RE /^rt_[0-9a-f]{16,64}$/i、文案「请输入有效的存档恢复码（以 rt_ 开头）」）；ui/panels/servers.ts:612-668,684-760（submitRecover 校验失败 setRecoveryError 并 return；legacy non-realm online 恢复码链接/recoveryVisible；realmIdentity 无恢复码入口）；profile-onboard-view/index.ts:163-195（[data-section=recovery] DOM）；main.ts:1148-1149,1206-1228,1413-1416（legacy online 分支/恢复失败 toast「恢复失败：恢复码无效或角色在线」）；factory.ts:14-23（?backend=local）。"
  },
  {
    "module": "./g5-dev-g5-24.mjs",
    "kind": "state",
    "summary": "ROW-334 迈阿密联机双端/满员环境只读观测能力：readMiamiSceneSample（window.__game：remote/hosted/hasServer/backendMode/locId/locKind/locName/sceneParam/locationParam/playerCount/otherPlayers/charsCount/vehicleCount/interDefCount/interLiveCount/zoneCount/zoneKinds/player 位置身份/alive/identity/openidPrefix/capabilities/href）；readRealmEnvSnapshot（backend.session.snapshot/realms 摘要：realmId/epoch/scene/realmsCount/realms[{id,epoch,region,capacity,online,admissionBlock}]/settlementsCount/occupancyKeys/protocol，字段缺失记 null 不抛）；waitMiamiSample（pollUntil 场景样本 locId 就绪）；miamiDualEndSourceFacts（sceneDestination roam→city/location=roam 同房间同步、Online 快照/social 镜像、车辆/开火场景同步、proposeEnterCity party≥2 readyCheck 15s 源码锚点）；roomFullSourceFacts（errors 60001 room.no_capacity/50002 world.full、roommgr location_capacity、admission world_full、protocol 不匹配、单账号无填房 GM 不可构造）。",
    "exports": [
      "readMiamiSceneSample",
      "readRealmEnvSnapshot",
      "waitMiamiSample",
      "miamiDualEndSourceFacts",
      "roomFullSourceFacts"
    ],
    "notes": "只读采样（无 GM、不写死坐标、不改状态）；双端 0561/0562 与满员 0566 由调用方按 data-precondition(state) skip 并记录 limitation。源码锚点：net/realmClient.ts:326-333；net/client.ts:4559+；net/party.ts:749-790；net/gen/errors.gen.ts:234-235；services/roommgr/internal/entity/config.go:56,99-119；room_reserve_helpers.go:217,245,301,384；services/lobby/internal/service/admission.go:81-94；net/protocol.ts:55。"
  },
  {
    "module": "./g5-dev-g5-25.mjs",
    "kind": "state",
    "summary": "ROW-335 联机共享据点进入与只读观测能力：readSharedSettlementOverview（world.settlements id/name/districtId/plotsTotal/plotsTenantCount/occupancy、realm.settlementOccupancy、自身 home.plotId/ownedSettlements、运行期选 targetId 优先自身地块所属 stN 否则首个 stN、remote/locId/openidPrefix/realm/epoch）；readSceneMapState（#ui .panel[data-panel=map] 打开、panelClass、local-map/realm、[data-rn-component=city-map-view] vs [data-rn-component=realm-map-view]、destinationCardCount、title/bodyText/gLoc）；openLocalMapAndRead（真实 KeyM 打开地图→轮询面板，失败 window.__panels.open('map') 兜底记 via）；closeMapPanel（ESC→面板 API 兜底）；readToasts（DOM toast 原文）；attemptSceneSettlementTravel（场景内产品命令 g.act('travel.go',{id}) 捕获 ret/ack 并轮询 toast 原文匹配 /请从全局地图前往据点/）；enterSettlementViaGlobalMap（leaveScene→ensureMap/readRoute map→复用 g3-dev-g3-01 enterOwnSettlement 同源 travel.go stN→等 locId settlement:st，记录 leave/map/enter）；readSettlementRoomState（locId/locKind/locName/remote/hosted/settlementId/plotsTotal/plotsTenantCount/occupancy、settlementoffice/taxvan/salescenter/plotsign 交互点数量与 interKinds、g.realm.office 摘要、ownerFromWorld/player/panels）；leaveSettlementToMotel（leaveScene→ensureMap→travelGo motel 恢复 lane 场景 best-effort）；sharedSettlementSourceFacts（travel.ts:186 拒绝文案/本地 M 地图/全局地图同源 travel.go/认领上限与 5 个上限/服务端未见显式 5 上限备注/rentSharedPlot 与 estate.build/install/work 源码锚点）。",
    "exports": [
      "readSharedSettlementOverview",
      "readSceneMapState",
      "openLocalMapAndRead",
      "closeMapPanel",
      "readToasts",
      "attemptSceneSettlementTravel",
      "enterSettlementViaGlobalMap",
      "readSettlementRoomState",
      "leaveSettlementToMotel",
      "sharedSettlementSourceFacts",
      "readOnlineProbeContext",
      "readSecondAccountCapability",
      "readRoute"
    ],
    "notes": "仅 0595 进入共享据点访客只读并恢复 motel；不写死坐标/系统据点 id（运行期从 world.settlements 选 stN）；不持久认领/租地/建造。复用 g3-dev-g3-01 enterOwnSettlement、travel.mjs leaveScene/ensureMap/readRoute/travelGo、g5-dev-g5-15 readOnlineProbeContext/readSecondAccountCapability。源码锚点：core/systems/travel.ts:180-189；ui/panels/map.ts:1876-1888,1950-1969；net/realmClient.ts:326-333,1484-1494；core/systems/world.ts:145-161；core/systems/base/sharedSettlement.ts:49-131；ui/panels/pyramidSettlement.ts:74-170,226-270,288-330,451-454；ui-shared/settlementPurchase.ts:9-16；game/server/gamesvr/desk.ts:98-103；redname-server estate/estate.go:171-200。"
  },
  {
    "module": "./g5-dev-g5-26.mjs",
    "kind": "state",
    "summary": "ROW-336 联机共享据点运营（并发租赁/土地税/管理限制）只读环境观测与源码事实：readSharedSettlementOpsState（联机上下文 readOnlineProbeContext + readSharedSettlementOverview + detail{remote/hosted/locId/locKind/office(settlement/hasOwner/ownerOpenIdPrefix/tax)/gang{hasGang,id}/realmPartyId/realmPartyMemberCount/interKinds/openidPrefix}）；sharedOpsSourceFacts（并发租赁 gateway.ts landWriter 串行 toast「地块交易处理中，请稍后重试」+ sharedRentOffer 地块已有租户/据点尚无主人/州服地块已满 + rentSharedPlot 距离/付款；土地税 pyramid.ts 税池/collectSharedTax 权限/pay 桌面现金堆/settlementClaims sharedTaxAvailable/Desk.issue/collect 条件与文案/UI「待收土地税款」「领取税款」「只有据点所有者可以领取。」；驱逐 evictBot 距离/tenant≠player/breached/eviction_right 文案；帮派办公室 registerOffice/clan.office/失败提示/UI「组织登记地点」「登记本聚落」仅帮派 account 权限；三行双号前置）；analyzeSharedOpsEnv（归一 remote/hosted/locId/partySize/otherPlayers/settlementsCount/totalOccupancy/ownPlotId/ownedSettlementCount/office/hasGang/realmPartyMemberCount/interKinds）。",
    "exports": [
      "readSharedSettlementOpsState",
      "sharedOpsSourceFacts",
      "analyzeSharedOpsEnv",
      "readOnlineProbeContext",
      "readSecondAccountCapability",
      "readSharedSettlementOverview",
      "readRoute"
    ],
    "notes": "只读观测，无 GM/无写操作（不站告示牌/不租地/不驱逐/不登记/不领税）；三行均双号/租户/帮派权限硬前置由调用方 state skip。复用 g5-dev-g5-15（readOnlineProbeContext/readSecondAccountCapability）与 g5-dev-g5-25（readSharedSettlementOverview/readRoute）。源码锚点：game/server/gateway.ts:624-634；core/systems/base/sharedSettlement.ts:49-131；core/systems/pyramid.ts:67-140,249-283；core/systems/base/settlementClaims.ts:321-327；game/server/gamesvr/desk.ts:92-96,105-235；game/server/gamesvr/room.ts:4249；redname-server services/economy/internal/service/settlement/desk.go；core/systems/base/security.ts:64-112；ui/panels/pyramidSettlement.ts:96-131,177-230。"
  },
  {
    "module": "./g5-dev-g5-27.mjs",
    "kind": "state",
    "summary": "ROW-337 联机抄家（入侵/对账/通行期修复）专属 flow：readHomeRaidState（只读联机自有据点/住宅/安防/回执/银行/解码器状态：remote/hosted/externalCycle、locId/locKind、plotId/tenant/selfTenant/plotVersion/raidLockUntilH/clockH、home{uid,item,ledgerSlot,breach,accessUntilH,accessUntilMs,repairUntilMs,breachDoorsOpen,raidParticipants,alarm/fuses,benches jobs}、decoders common/epic/legendary、cash/deposit、raidReceipts count/last、raidLogCount、player、panels）；prepareOwnHomeProbeEnv（ensureOwnPlotAndHome 必要时 GM rent1 setup→enterOwnSettlement→轮询 home 投影就绪）；probeOwnerSecurityPanel（真实站位 basepanel+ctl.interact 选「安保」→读 building 面板 pageAttr/primary/bodyText/raidLog 文本）；probeBaseDecoderRejected（自宅 g.act('base.decoder') 只读拒绝探针：捕获 ret/ack/新 toast，回读解码器/住宅/银行/回执不变，分类 legacy「需房主在本据点在线时才能攻击其建筑」/原生「请使用地块安保或工作台操作」/本地「不能攻击自己的建筑」）；readToastTexts；homeRaidSourceFacts；再导出 closeOwnerPanel/closeVisiblePanels/closeAllVisiblePanels/readOnlineProbeContext/readSecondAccountCapability。",
    "exports": [
      "closeAllVisiblePanels",
      "closeOwnerPanel",
      "closeVisiblePanels",
      "default",
      "homeRaidSourceFacts",
      "prepareOwnHomeProbeEnv",
      "probeBaseDecoderRejected",
      "probeOwnerSecurityPanel",
      "readHomeRaidState",
      "readOnlineProbeContext",
      "readSecondAccountCapability",
      "readToastTexts"
    ],
    "notes": "复用 g5-dev-g5-15（readOnlineProbeContext/readSecondAccountCapability）+ g3-dev-g3-01（ensureOwnPlotAndHome/enterOwnSettlement/openOwnBuildingPanel/closeBuildingPanel/closeVisiblePanels）+ b09-dev-b09-06（closeAllVisiblePanels）+ poll。源码锚点（只读当前工作树 c911bce52c / server ad3966a）：render/homeFuseInteraction.ts:104-210 + shared/dictionaries/home-fuse-interact-ui.json（stranger 破坏 12s auto 最高档解码器；owner 通行期修理置灰 🔒/fallback 破门通行期间无法修复；期满修理 hold 3s HOME_REPAIR_MS=3000）；realm-ui/homeRepair.ts:45-108；server/gamesvr/room.ts:3213-3252,4390-4392；homeAction.ts:46-95；estates.ts:88-146,160-270；services/economy/internal/service/estate/security.go:336-445（breach 扣1解码器/Damage/Until+480s/RaidUntil+1h；repair 清 Damage/Until；take_cash 仅扣 box.Cash 签发 PendingDelivery 不动 deposit；take_dirty 扣 Wash.Principal）；sharedRaid.ts:11-50 decodeSharedHome；raidReceipts.ts:30-43 saveRaid；baseBuilding.ts:433,607-611。0603/0604/0605 双号硬前置 → state skip（含「第二」）；单号只读探测不伪造。未 E2E。"
  },
  {
    "module": "./g5-dev-g5-28.mjs",
    "kind": "state",
    "summary": "ROW-338 联机抄家后续（期满修复/攻守回执与重复取款/目标房主不在线同据点）专属 flow：readOwnerRepairContext（由 readHomeRaidState+owner 安保面板归一修复上下文：breach/accessUntilH/accessUntilMs/repairUntilMs/breachDoorsOpen/clockH、passageActive/damagedRepairable/normal、repairBlockText=建筑防御完好|破门通行期间无法修复|null、repairHoldSec=3、面板修复/安全/突袭记录文本匹配、raidReceipts/raidLogCount）；receiptsSourceFacts（回执双端写入/展示/原生缺失/不重复取款防护/修复不清 RaidUntil/0608 文案差异源码事实）；并再导出 g5-dev-g5-27 全部只读能力（readHomeRaidState/prepareOwnHomeProbeEnv/probeOwnerSecurityPanel/probeBaseDecoderRejected/homeRaidSourceFacts/readToastTexts/closeOwnerPanel/closeVisiblePanels/closeAllVisiblePanels/readOnlineProbeContext/readSecondAccountCapability）。",
    "exports": [
      "closeAllVisiblePanels",
      "closeOwnerPanel",
      "closeVisiblePanels",
      "default",
      "homeRaidSourceFacts",
      "prepareOwnHomeProbeEnv",
      "probeBaseDecoderRejected",
      "probeOwnerSecurityPanel",
      "readHomeRaidState",
      "readOnlineProbeContext",
      "readOwnerRepairContext",
      "readSecondAccountCapability",
      "readToastTexts",
      "receiptsSourceFacts"
    ],
    "notes": "复用 g5-dev-g5-27。源码锚点：services/economy/internal/service/estate/security.go:336-379,396-445（repair 清 Damage/Until 不清 RaidUntil；take_cash/take_dirty/take_*）；server/gamesvr/homeAction.ts:46-95；room.ts:3213-3252,4390-4392；estates.ts:116-146,160-270；render/homeFuseInteraction.ts:104-210 + shared/dictionaries/home-fuse-interact-ui.json；core/systems/base/defense.ts:31-42；homeTimings.ts；wash.go:118-119,259（RaidUntil 阻断洗钱）；workshop.go:405-439；raidReceipts.ts:30-43；raid.ts:286-300；ui/panels/baseBuilding.ts:433,607-611；ui-mobile/panels/baseBuilding.ts:254-267；realm-ui/realmInteraction.ts:193-201；sharedRaid.ts:11-50/access.ts:9-25（decodeSharedHome 需房主在本据点在线时才能攻击其建筑）；redname-server services/gamesvr/client.go callLobby 未见 estate.guest 分发（双号风险）。0606/0607/0608 双号硬前置 → state skip（含「第二」）；单号只读探测不伪造。未 E2E。"
  },
  {
    "module": "./g5-dev-g5-19.mjs",
    "kind": "state",
    "summary": "ROW-329 专属 flow：containerRaceSourceFacts（三行源码事实：0540 lootSession.ts:135-162 lootBusy/claimLoot「容器正被其他人搜索」/studioLootRules.ts:1739,1819 grid_search blocked=role??busy/net/host.ts:886-912 data.busyBy 同步；0541 actionInterrupt.ts LAND_CHANNEL=LAND_STATE|INTERRUPT.Damage/breakOnInput Move + combat.ts:596 interruptAction(Damage) + lootSession.ts:255-280 interruptByHit + city/index.ts:1189 cancel:releaseLoot；0542 city/index.ts:832-838 openLoot ownsLoot + boxCommands.ts:49-145 player.transfer 原子单命令）；analyzeRaceProbe(ctx, cap, second)（联机 roam 环境/容器占用能力只读探测归一：remote=true、locId=roam、otherPlayers 数值、city_container 总数/fresh/busyBy 容器数、第二账号可用性，输出 problems/singleAccount/container 统计）；并再导出 g5-dev-g5-18 的 readContainerBusyCapability/analyzeContainerBusyEnv/containerBusySourceFacts 与 g5-dev-g5-15 的 readOnlineProbeContext/readSecondAccountCapability。",
    "exports": [
      "analyzeContainerBusyEnv",
      "analyzeRaceProbe",
      "containerBusySourceFacts",
      "containerRaceSourceFacts",
      "default",
      "readContainerBusyCapability",
      "readOnlineProbeContext",
      "readSecondAccountCapability"
    ],
    "notes": "复用 g5-dev-g5-18/g5-dev-g5-15。只读探测（不站到容器前/不按 E/不消耗容器资源）；不写死坐标、无 GM。0540/0541/0542 双号（两名真人 criminal 同联机城内同容器）state skip（含「第二」）。未 E2E。"
  },
  {
    "module": "./g5-dev-g5-20.mjs",
    "kind": "state",
    "summary": "ROW-330 专属 flow：现金区待领货款领取/满包/归属保护（0543 单账号真实执行、0544 单账号真实执行、0545 双号 state skip）。导出：readBagRaw/computeBagOccupancy/countBag（items-weapons cells+belt 复刻 inventory.ts mainSlotCount/freeMainItemCells/cashCapacity/cashRoom）；findCashTarget/findEmptyFence；lootSellableBatch（站新鲜容器真实 E 搜刮可售物品并登记 consumed，不依赖 GM 物品）；dealLootedAtEmptyFence（空现金区销赃人仅卖本次战利品不点全选→putCash 生成 lot）；standCashMenu（prepareCityLootStand requireMenu 读 blocked/options）；claimCashOnce（真实长按 E 单步领取，首次现金增加即松 E 防自动续批串步）；claimUntilZero（分步领取至现金区归零并返回逐步 delta）；fillBagWithFiller（GM watch 填满主背包，pending_inbox 自动重进）；clearFiller（按基线 gmCleanupItemToBaseline 回收）；cashSettlementSourceFacts（cashSettlement.ts CASH.step=15000/protectSec=60/block/displayBlocked「背包已满，请先腾出空格或存入载具后备箱」/protectionBlock「货款保护中（剩余 N 秒）」/inventory.ts cashRoom 源码事实）。",
    "exports": [
      "cashSettlementSourceFacts",
      "claimCashOnce",
      "claimUntilZero",
      "clearFiller",
      "computeBagOccupancy",
      "countBag",
      "dealLootedAtEmptyFence",
      "default",
      "fillBagWithFiller",
      "findCashTarget",
      "findEmptyFence",
      "lootSellableBatch",
      "readBagRaw",
      "standCashMenu"
    ],
    "notes": "复用 b02-dev-b02-10（pickFenceTargets/readCashZoneState/readEconomySnapshot/prepareCityLootStand/容器搜刮）、mask.mjs、god-guard.mjs、gm.mjs、resource-budget.mjs。源码锚点：core/systems/city/cashSettlement.ts:31-42,129-145,147-179,185-236,250-292,293-356,415-449,497-521；city/index.ts:1701-1729 completeFenceDeal；core/inventory.ts:534-662；core/data/itemCells.ts:9-20,76-100。仅单账号执行路径；GM 仅 filler watch（finally 按基线回收）+ 身份兜底；锁血 beginGodGuard/restoreGodGuard。0545 双号 state skip（含「第二」）。未 E2E。"
  },
  {
    "module": "./g5-dev-g5-21.mjs",
    "kind": "state",
    "summary": "ROW-331 专属 flow（并供 G5-22 复用）：legacyOnlineUrl（/game/?online&backend=local 走 legacy non-realm online 分支）；readRecoveryUi（读取 realm sign-in 与 legacy onboard 恢复码链接/恢复区 [data-section=recovery] 可见性/input 占位/按钮/错误文案/onboard 可见性）；readOnlineStorageSnapshot/compareStorage（只记录 localStorage/sessionStorage robrun.online.* 键存在与摘要长度，不落盘/不打印凭据原文）；openLegacyRecoveryUi（隔离 incognito context 打开 legacy 入口→主菜单真实点「出发」→轮询 onlineOnboard→真实点击恢复码链接→读恢复码 UI，失败返回 stage/reason）；recoverySourceFacts（TOKEN_RE=/^rt_[0-9a-f]{16,64}$/i、错误文案「请输入有效的存档恢复码（以 rt_ 开头）」、realm recoveryVisible=false、legacy 恢复失败 toast「恢复失败：恢复码无效或角色在线」、recordOnlineConnected 不覆盖本地 token 源码锚点）；并再导出 g5-01 onlinePathUrl/readEntryScreen/waitEntryScreen/clickHomeRun/closeIsolated。",
    "exports": [
      "clickHomeRun",
      "closeIsolated",
      "compareStorage",
      "default",
      "legacyOnlineUrl",
      "onlinePathUrl",
      "openLegacyRecoveryUi",
      "readEntryScreen",
      "readOnlineStorageSnapshot",
      "readRecoveryUi",
      "recoverySourceFacts",
      "waitEntryScreen"
    ],
    "notes": "复用 g5-dev-g5-01。隔离 context 探测不触碰 lane 页/账号，不打印 token/恢复码。源码锚点：ui-shared/onlineSession.ts:1-30,56-91,98-114,140-147,149-159；ui/panels/servers.ts:612-668,684-760；profile-onboard-view/index.ts:163-195；main.ts:300-305,1068-1082,1148-1149,1197-1230,1234-1417；net/host.ts:1863-1866,2050-2160,2075-2076；backend/factory.ts:14-23。0552/0553/0554 需真实恢复码+第二浏览器/旧窗口 → state skip（含「恢复码/身份」）。未 E2E。"
  },
  {
    "module": "./g5-dev-g5-22.mjs",
    "kind": "state",
    "summary": "ROW-332 专属 flow：恢复码格式错误/无效码/清档后旧码失效。导出：generateSyntheticInvalidToken（生成 rt_+32hex 合成无效码，仅内存不落盘）；maskToken（脱敏长度/前后缀）；readOnlineSlotStorage（读取 localStorage/sessionStorage 的 robrun.online.* 键名与摘要存在性，不落原文）；fillRecoveryInputAndSubmit（真实 fill [data-section=recovery] input→点击「恢复存档并进入」→轮询错误文案/toast/是否进入游戏/fatal，返回 errorText/inputRetained/recoveryStillVisible/storage 前后/屏幕）；classifyInvalidAttempt（分类：format-rejected / product-feedback / connection-failed / no-feedback）；recoveryInvalidSourceFacts（TOKEN_RE、submitRecover 校验失败 setRecoveryError 后 return、host recoveryRejected toast「恢复失败：恢复码无效或角色在线」、resetOnlineCharacterAndReload 仅清本地、realm 无 rt_ 入口源码锚点）；并再导出 g5-dev-g5-21 的入口 helpers（openLegacyRecoveryUi/readRecoveryUi/readOnlineStorageSnapshot/compareStorage/legacyOnlineUrl/onlinePathUrl/readEntryScreen/waitEntryScreen/closeIsolated/recoverySourceFacts）与 b09-dev-b09-06 readToasts。",
    "exports": [
      "classifyInvalidAttempt",
      "closeIsolated",
      "compareStorage",
      "default",
      "fillRecoveryInputAndSubmit",
      "generateSyntheticInvalidToken",
      "legacyOnlineUrl",
      "maskToken",
      "onlinePathUrl",
      "openLegacyRecoveryUi",
      "readEntryScreen",
      "readOnlineSlotStorage",
      "readOnlineStorageSnapshot",
      "readRecoveryUi",
      "readToasts",
      "recoveryInvalidSourceFacts",
      "recoverySourceFacts",
      "waitEntryScreen"
    ],
    "notes": "复用 g5-dev-g5-21、b09-dev-b09-06。隔离 context 执行不触碰 lane 页/账号；不落盘/不打印恢复码原文。0555 legacy 可达时真实执行格式校验硬断言；0556 记录型（连接失败/无反馈 state skip）；0557 清档不可逆 state skip（含「清档/恢复码」）。源码锚点：ui-shared/onlineSession.ts:11,42-44,98-114,140-147,149-159,170-177；ui/panels/servers.ts:663-675,689-742；profile-onboard-view/index.ts:163-195,218-225,309-319；main.ts:1197-1230,1234-1417；net/host.ts:1863-1866,2050-2160,2075-2076。未 E2E。"
  },
  {
    "module": "./b11-dev-b11-05.mjs",
    "kind": "state",
    "summary": "ROW-460（RN-1127-0218 自动采集记录型）独占只读采样：遍历 groundCargo/channelTools/heistTools/campFurniture 的 placed()/rootOf() 测试接口，输出节点名/网格数/材质色/兜底/通用包裹/专用模型标记/位置旋转；采样背包格 [data-rn-inv-cell][data-slot] 与商店 img 的 complete/naturalWidth/fallback src 及可见面板。采样前后各调一次，记录型字段进 result.json summary，不判视觉通过、不改产品状态。",
    "exports": [
      "VIEW_KEYS",
      "readDisplaySampling",
      "readIconSampling"
    ],
    "notes": "复用 b11-dev-b11-02/04 的只读视图接口与 loot-interact/mask/god-guard/env-init；observer 先于站位/TP/按键；硬断言仅无渲染异常抛错与采样项均产出记录；人工视觉验收清单、LFS 工作树事实与 runner 侧未实测限制写 summary/交付文档；GM 不发物品/钱/车/武器。"
  }
]);

/** 列出目录条目，可按 kind 过滤。 */
export function listFlowHelp(kind = null) {
  return FLOW_HELP.filter((e) => !kind || e.kind === kind);
}

/** 按导出名查条目（跨模块）；找不到返回 null。 */
export function describeFlow(name) {
  if (!name) return null;
  for (const entry of FLOW_HELP) {
    if (entry.exports.includes(name)) return { ...entry, name };
  }
  return null;
}

/** 生成可读文本（给 agent / 评审看）。 */
export function flowHelpText() {
  return FLOW_HELP.map((e) => [
    `## ${e.module}  [${e.kind}]`,
    e.summary,
    `exports: ${e.exports.join(", ")}`,
    e.notes ? `notes: ${e.notes}` : null,
  ].filter(Boolean).join("\n")).join("\n\n");
}

/**
 * 校验目录与真实导出是否一致（防止 help 过期）。
 * 返回 { ok, mismatches:[{module, missing:[], unexpected:[]}], checked }；只在需要时调用（会动态 import flow）。
 */
export async function verifyFlowHelp() {
  const mismatches = [];
  let checked = 0;
  for (const entry of FLOW_HELP) {
    let mod;
    try {
      mod = await import(new URL(entry.module, import.meta.url).href);
    } catch (err) {
      mismatches.push({ module: entry.module, error: String(err?.message ?? err).slice(0, 160), missing: entry.exports, unexpected: [] });
      continue;
    }
    checked += 1;
    const actual = new Set(Object.keys(mod));
    const missing = entry.exports.filter((n) => !actual.has(n));
    if (missing.length) mismatches.push({ module: entry.module, missing, unexpected: [] });
  }
  return { ok: mismatches.length === 0, checked, mismatches };
}

export default FLOW_HELP;
