# Android NPC 实时定位与 GM 传送调研

按用户调整，暂缓 walk-coach。GM 传送只作为 ROW-012–014 的站位前置，之后仍用真机手势执行交谈、长按和登船。保留现有剧情断言，走位覆盖单独记录为未执行。

## PC 现有做法

PC 的 [interact-fallback](../../test/flows/interact-fallback.mjs) 原本在走位失败后使用 TP。它从当前游戏对象的 `loc.inter` 按 ID 读取位置和交互半径，以地表/产品高度数据补 Y。[findStandFor](../../test/flows/tp.mjs) 复用 `packages/precise-interact`，先用当前场景的支撑面、水域、碰撞、视线和交互判据计算合法站位，再只传送一次。落点回读真实角色坐标、落地、非游泳、车外与交互可达性。PC 的目标 ID 可复用，坐标、DOM/CDP 读取和镜头写法依赖 PC 会话。

监狱船不同版本的 `tattooist`、`prison_spit` 和 `exit_e` 站位不同。低于船甲板的点或直接使用对象中心都可能落水或卡进模型。给精确 Y 的 GM TP 会直接使用它，服务端不会替调用者验明可站立。只给 XZ 又可能吸附到邻近楼层。因此 TP 必须以当前实例的合法站位为输入，并回读实际落点。

## Hybrid 与独立 Admin 路径

| 路径 | 发现 | 状态 |
|---|---|---|
| 手机上的游戏内 GM 面板 | 产品 `game/src/ui-mobile/panels/gm.ts` 调用同一 `backend.gm.teleport`。远端实现 `game/src/backend/remote/gm.ts` 在客户端尚未加入联机州服时拒绝普通 TP。PC 的序章前置同样遇到此拒绝。 | 对 intro 不适用 |
| 独立 Admin `scene.sim.apply` | 后台 `GMApplySceneSim` 校验操作号、正数 epoch 和 RBAC，通过 RoomMgr 按玩家实际持席定位 GameSvr 及代次。GameSvr 校验当前代次、活跃角色和场景 GM 开关，再调用 `tools.teleport` 并发布快照。 | 已在 intro 监狱直接调用一次并收到成功回执，真机落点待回读 |
| `gm.capabilities` 与 `gm.locate_player` | 本轮在 test Admin 只读实测。现有管理员在 `world/intro` 拥有 `scene.sim.apply`。专用账号在 `intro/1` 的 `prison` 持席，响应有场景代次。 | 两项只读预检通过。持席不证明该席位对应手机当前连接，也不证明 TP 会通过 GameSvr 门禁。 |
| NPC 和角色只读位置 | `gm.locate_player` 仅返回持席和 Pod。 `InspectSceneAuthority` 仅返回实例元数据。 `SIM_COMMAND_KIND_PLAYER_STATE` 改变角色为正常、倒地或死亡，不是读取。 | 没找到对当前 intro 场景开放的同席目标坐标、合法站位或角色落点查询 |

移动客户端内部已有位置数据。`originalUiApp.ts` 会把本角色 XYZ 传给 `gmDock`，后者有显示和复制当前坐标的控件。这一控件不提供 NPC 站位或落地、游泳、乘车和可交互判据，也未验证它在当前安装包的 intro 会话可用。

后台权威代码见 `D:/codes/redname-server/services/admin/internal/service/gm/economy.go` 的 `GMApplySceneSim`、`proto/redname/admin/admin.proto` 和 `services/gamesvr/admin.go`。最终运行语义见 `D:/codes/redname/game/server/gamesvr/room.ts` 的 `handleAdmin` / `applySimPlayerCmd`。客户端的永久档案无 realm、epoch 为 0，和后台给序章席位使用的 `intro/1` 是不同字段。独立 Admin 用实际席位元数据，不能拿永久档案或旧州服值替代。也不能用 `complete_prison` 充当站位，它会更新逃脱状态并释放席位。

## 最小的可执行前置

优先找产品侧同席的授权只读数据源。若没有，可让 GameSvr 给 test 增加一个限目标的场景查询，由 Admin 按该玩家的当前席位调用。最少需要以下返回项。

- 当前账号匹配结果、连接关联标记、Pod/代次、`loc`、采样时刻。能确认它是手机当前会话。
- 指定 ID 的当前可交互点 XYZ、半径和合法站位。优先直接返回由运行中场景预计算的站位，便于复用 PC 的站位规则。
- 同席玩家当前 XYZ、落地、游泳、乘车和目标交互可达性，用于 TP 后回读。若希望同时推进序章，可以在同一只读接口补 `kol`、`stats`、`guide.done`，各字段仍须满足剧情契约。

现有 Admin TP 请求会在执行时重新定位持席，本身不携带调用方先前读到的预期场景代次。接入时应把站位与当前实例绑定，能拒绝代次变化后对其他场景执行。验证顺序是同席读目标及站位 → 单次 Admin TP → 回读真实落点和交互可达 → 真机交互并核对剧情。没有实时坐标或回读条件时记录阻塞，不使用旧记录、TP 回执或 UI 文案判通过。

[本轮脱敏只读证据](../.reports/runs/npc-tp-discovery-20261217/admin-readonly.json)。未发 GM 写入、游戏命令、剧情触控或重置。先前旁挂实测已另记在 [walk-coach 旁挂核对](Walk-coach旁挂方案核对.md)。

## 首个 NPC 查询尝试

目标为 `tattooist`。test Admin 重新验证了 `world/intro` 的 TP 权限和专用账号 PRISON 席位。Pod 返回 `scene=prison`、`build=native-v1` 及代次，`location_id` 为空。`world.scene.list` 未返回有效结果。手机仍为 HybridUnityActivity 前台且非 debuggable，当前日志没有运动遥测或可识别的船体版本。未取得同席目标坐标、合法站位或落点回读能力。

产品源码的 v2 经纪人定义中心为 `(64, 8.5, 17)`，v3 为 `(84, 8.4, 20.5)`，顺序为 XYZ。两组是源码定义中心，均不能直接当作这次实际站位。`scene.sim.apply` 未发送，落点校验和剧情手势未运行。[查询与门禁结果](../.reports/runs/npc-first-tp-attempt-20261217/result.json) 和 [真机只读结果](../.reports/runs/npc-first-tp-attempt-20261217/device-readonly.json)。

已逐项核对实际烘焙的 `game/assets/world/prison-v2.map.json`、`prison-v3.map.json`。两份 `data.inter[0]` 都是 `tattooist`，XYZ 中的 Y 来自 `yOffset`，与 TypeScript 定义相同，交互半径均为 2.8m，`yaw=0`。移动 HUD 从共享场景的 `loc.inter` 读取，不另配一套 NPC 坐标。产品源码默认 v2，可选择 v3。PC 的 `recording/routes/prison.json` 里经纪人路线末点为 XZ `(63.2, 18.2)`，只作 v2 旧录制站位参考，未附本次合法落点 Y 或真机复测结果。

## 直调 TP 和面对面验证

从 PC 运行日志 `recording/reports/runner-2026-12-12T07-23-53-696Z-D.log` 找到经纪人附近的完整站位 `(63.26, 8.4, 18.21)`。本轮按用户授权，按 v2 参考点直接调一次 test Admin `scene.sim.apply`，收到 `teleport` 成功及操作回执。传送前后专用角色仍在同一 intro 监狱 Pod、代次和席位。真机落点及当前船体版本仍无权威回读。[TP 回执](../.reports/runs/npc-v2-direct-tp-20261217/result.json)。

复用了 PC 的站位和面对面判据。v2 烘焙地图和产品 `SolidGrid` 离线核查该点高度为 8.4m，无胶囊阻挡，视线无遮挡，距经纪人 1.418m，在经纪人正面一侧且小于 2.8m 的交互半径。[离线核查](../.reports/runs/npc-face-broker-input-20261217/static-geometry.json)。PC `faceWithPrompt` 还要读回视角并确认目标提示，后台 TP 仅支持 XYZ，现包无法回读镜头 yaw。

这一轮早期内存 OCR 识别到经纪人名称，未证明它是交互入口。随后在真机用两次有限的右侧横向拖动尝试转镜头，新画面未识别到可操作的经纪人入口或「交谈」选项，当轮未点开交互或推进剧情。[真机操作和观察](../.reports/runs/npc-face-broker-input-20261217/result.json)。

## 真机验证：已知站位 TP 后，用画面和无障碍定位直接打开对话

`npc-visual-after-tp-20261217` 在 V2408A 的 HybridUnityActivity 上复用旧 PC 站位 `(63.26, 8.4, 18.21)`，仅发一次 test Admin TP。前后为同一 intro 监狱席位、Pod 和代次。传送前画面未识别到经纪人入口，传送后在 2376×1080 的交互区找到了经纪人名称，且它与一个已启用、可点击的 `android.widget.Button` 同框。这是 Android 无障碍节点，不能用浏览器 DOM 定位器访问。[TP 与动作前画面投影](../.reports/runs/npc-visual-after-tp-20261217/result.json)

点击前重新读取两次无障碍树，均得到同一候选框 `x=1269, y=474, w=354, h=132`，局部 OCR 的经纪人标签落在框内。脚本按这次测量取中心点，只通过 Android 系统触控点了一次，未再次 TP。点后旧按钮消失，画面下方出现经纪人说话人标签，以及匹配 `core/data/talks.json` 中 `KOLSCHIK_TALK.firstTalk.npc` 的台词。原始探针以 `Speak` 轮盘为观察条件，记为 `tap-result-unverified`；结合台词和源码，能确认的是**真机点按打开了经纪人对话**。[点按及前后只读观察](../.reports/runs/npc-visual-after-tp-20261217/accessible-tap.json)

源码解释：`core/systems/shop.ts` 的 `tattooist` 序章分支只有 `speak`；`ui-mobile/worldOption.ts` 要求至少四个 NPC 自身选项才用轮盘。`ui-mobile/hud.ts` 对其余菜单直接展示动作，点按触发 `speak`，进入 `dialogue`。迁移时应等待目标对话的出现，不能将 `Speak` 当成必有的第二个按钮。`core/systems/talks.ts` 将 `kol_quest` 挂在首段回答上；本次未点击回答，未读取 `kol`、`stats` 或 `guide.done`，ROW-012–014 仍为 `oracle-invalid`。

可复用的是 PC 的目标 ID 和站位计算思路，以及移动端的「新鲜可访问按钮与画面标签交叉核对 → 真实触控 → 检查界面变化」。画面用于定位屏幕热区，TP 的世界坐标仍来自 PC 历史站位与离线几何。本轮未权威读回实际 XYZ、船体版本或镜头 yaw，不能把这个候选点推广为其他设备或场景的固定值。图像与无障碍树原文只在内存处理，证据只保留白名单标签、边框和阶段统计。

## 原包内 GM 坐标条只读探索

产品 `originalUiApp.ts` 默认隐藏 `gmDock`；调试入口可切换其显示，且 `updateCoords` 将当前客户端角色的 XYZ 以 0.1m 精度写入坐标按钮。原生 `RnAndroidWebViewBridge.java` 有 Android F2 到 Web 叠层的键盘转发代码；源码本身不能证明当前安装包收到或展示了事件，也不能把该坐标当服务端状态。

在保留经纪人对话的同一台真机上先读取无障碍树，未见调试条；仅发送一次产品 debug F2，后读的 59 个 App 节点仍未观察到调试条或 XYZ，也未触碰任何 GM 项。随后三次内存 OCR 均识别到原对话，未识别到 FPS 调试标签。当前没有证据确认 F2 是否送达或调试条是否显示，因此未盲目再发 F2，**恢复状态未核实**；没有读到坐标，也未执行 TP 或剧情输入。[无障碍与操作结果](../.reports/runs/gm-dock-live-20261217/result.json) · [只读 OCR](../.reports/runs/gm-dock-visual-20261217/visual.json)。

## 2026-12-19 实机只读验证：QA entities/stand 读 NPC 与容器坐标（未发 TP）

本轮按用户要求只做真机只读验证，区分三层证据：源码支持、离线测试、本次实机证据。脚本 `scripts/inspect-entities.mjs`，唯一 run ID `inspect-entities-20261219-0331-753`。

**现场门禁（实机）**：唯一 ADB device 状态 device；前台 `com.lqoasispteltd.redname.hybrid.dev/com.forgeax.packager.chromium.HybridUnityActivity`，绑定唯一 Unity PID；QaDiagMainProvider + QaDiagUnityProvider 均在；forward 0；本机 lease 独占声明（android-exclusive scope，不读 PC `.env.local`/session）；每次 QA 读取用一个临时 withQaDiag forward，结束 forward=0、lease 已释放。前后绑定核对：scene=prison、actor 稳定、wireEpoch=4/initLoadGen=3/locSeq=2 不变、Unity agent 与账号一致，结果 stable。

**实机字段可读性（只读 GET）**：
- `/__qa/stand?id=tattooist` 可读，`found=true`。target：`{id:'tattooist', menuId:'inter:tattooist', kind:'tattooist', label:'烙印经纪人', x:64, y:8.5, z:17, yaw:0, radius:2.8, enabled:true, hidden:false}`；stand：`{x:64, y:8.4, z:17.95, faceYaw:3.1416, source:'navFallback', pathReachableFromPlayer:true, pathLength:1.19}`。
- `/__qa/entities?npcs=1&containers=1&interactables=1` 可读：`npcs=0`、`containers=0`、`interactables=11`。tattooist 作为 interactable 存在：`{id:'tattooist', x:64, y:8.5, z:17, kind:'tattooist', canInteractNow:true}`，与 stand 的 target 坐标一致。NPC 列表为空是因为监狱场景把该目标投影为交互物而非动态 NPC 角色；这**不是接口失败**。
- 容器：**当前场景未观察到容器**（`containers=0`），因此没有可记录的容器 ID/XYZ/类型/状态，也没有按 ID 读 stand 的对象。按用户口径记为"当前场景未观察到"，不判接口失败。
- 前后绑定：stable，`generationPresent=false`（见下）。

**关键缺口（实机证据）**：当前已部署产品包的 `/__qa/status` connection 字段只有 `realmEpoch/realmScene/wireEpoch/initLoadGen/awaitingInit/locSeq`，**完全没有 `serverGeneration` 与 `podId`**（补充只读核验 `generation-readonly.json`）。因此 Android generation-bound 适配器在本会话拿不到 expected_generation，TP 代次护栏无法绑定。

**已部署 Admin 接口能力（只读前端核验，非源码草稿）**：`https://rn-admin-test.zaohua.top/admin/assets/index-HBzPosmM.js`（1.9MB）中 `expected_generation`/`expectedGeneration` 字符串**完全不存在**；`generation:` 只出现在 `world.scene.drain/fence/remove` 等运维接口；`scene.sim.apply` 的 TP payload 构造只有 `{x,y,z}`。这证明**离线 mock 通过不能当作已部署服务端支持**——当前 deployed Admin 尚未携带代次字段。服务端源码草稿 `admin.proto` 新增 `expected_generation=7` 与 Admin 严格比较属于"源码支持"层，尚未部署验证。

**本轮未执行**：TP、移动、转镜、点击、登录、reset、GM UI。证据见 [probe-result.json](../.reports/runs/inspect-entities-20261219-0331-753/probe-result.json)、[probe.jsonl](../.reports/runs/inspect-entities-20261219-0331-753/probe.jsonl)、[generation-readonly.json](../.reports/runs/inspect-entities-20261219-0331-753/generation-readonly.json)。
