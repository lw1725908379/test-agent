# Android 同场景 TP 接入状态

状态：**仅有离线门禁合同，尚不可执行真机 TP**。入口为 `flows/tp-to-point.mjs`，不包含 Admin 凭据读取、实机适配器或 CLI，不能用于回归准备。

PC `test/flows/start.mjs` 的 `precheckStandPoint` 先核验当前场景支撑面、水域和胶囊碰撞；`tpToPoint` 只发送一次传送，随后回读 XYZ、落地、游泳和载具状态。PC 可从游戏对象读取当前网格；Android QA 当前的 `/__qa/path` 只返回 XZ 路径，`/__qa/stand` 接受交互目标 ID，均不能对任意起点提供等价支撑面、碰撞、水域及楼层预检。旧 run 的起点只是历史样本，不能证明本次落点仍有效。

历史 Android 探索曾通过 Admin `scene.sim.apply` 在 intro 收到一次 TP 回执，但当时没有同连接落点权威回读。游戏内 remote GM 的普通 TP 在 intro 没有正式 realm 时会拒绝；QA 接口是只读接口。产品 `/__qa/status` 源码包含 grounded/swimming/inVehicle，但 Android 现有 `projectQaStatus` 不完整投影这些字段，且需与新鲜轨迹、账号和同一 Unity 代次绑定后才能作为落点证据。

Admin 的 `GMApplySceneSimRequest` 不接受调用方预期的 scene generation：服务端会在执行时重新定位玩家席位，并使用查到的 generation 调用 GameSvr。GameSvr 有自己的代次围栏，但这不能保证此次调用使用的是调用者预先核对的场景代次。本机 Admin 操作者配置与权限也需单独确认，不得隐式读取或修改 PC 配置。

`tpToPoint` 已定义可替换的适配器边界：新鲜同账号 Unity 和服务端席位绑定 → 实时验证目标支撑、碰撞、水和楼层 → 原子校验预期服务端代次并单次发送 → 两条递增的同会话新鲜轨迹及 grounded、非游泳、车外、停稳和落点误差验证。缺任一能力会阻断发送；ACK、旧坐标和路径成功都不能代替落点证据。需要提供：

1. QA 只读任意目标点的当前支撑、碰撞、水、楼层校验，或经过场景版本绑定的等价证明。
2. 操作请求携带并由服务端原子校验预期 scene generation，或具备同等可靠的受支持接口；同时绑定当前专用账号/席位。
3. Android 独立、本机授权的 Admin 凭据及 `scene.sim.apply` 权限，以及 QA 状态和轨迹的安全适配器。
4. 离线合同与真机单次 TP 的前后证据；确认落点后才能再运行真实触控走位。TP 是准备动作，不能记为步行覆盖。

这些依赖齐全前，禁止将离线合同冒充已迁移的可用 TP，也不要靠重复 intro/reset 或直接写坐标绕过门禁。

## 2026-12-19 真机适配核对（阻断，未执行 TP）

按用户要求做真机适配核对，结论：**仍不可执行，未发送任何 TP、未创建 run**。测试仓库 HEAD `ba8aca1`；产品 `D:/codes/redname` HEAD `0af21ba48c`，服务端 `D:/codes/redname-server` HEAD `c4dbbdd0`。`node --test flows/tp-to-point.test.mjs` 4/4 通过，仅证明离线合同。

现场门禁（只读）：唯一 ADB device 状态 device；前台 `com.lqoasispteltd.redname.hybrid.dev/com.forgeax.packager.chromium.HybridUnityActivity`，可绑定唯一 Unity PID；QaDiagMainProvider 与 QaDiagUnityProvider 均在；forward 0、本机租约空。当前 Unity QA（项目投影）accountMatch=true、`scene=prison`、`wireEpoch=4/initLoadGen=3/locSeq=2`、routeReady/helloReceived true、actor=1、`grounded=true`，位置 (65.187, 8.4, 17.871)（上次走位失败停留点，非出生点）。账号/设备独占仅本机依据，无跨主机租约。

决定性缺口（源码级，非本次可绕过）：
1. **无预期代次原子护栏**：`admin.proto` 的 `GMApplySceneSimRequest` 只有 op/realm_id/target_openid/command/params，无 generation 字段（`reserved 3` 为旧 cycle_epoch）；`web/src/api/gm.ts` 的 sceneSimApply 同样不传 generation。服务端 `services/admin` 按 `roommgr.LocatePlayer` 重新定位持席 Pod，用查到的 `pod.Generation` 填 `ApplySimCommandRequest.Generation`（`gm_http_test.go` 断言期望 `gen-gm-9`）；gamesvr 内部 `SceneAdminService.checkAndBegin` 确有代次围栏，但代次由服务端选取，调用方无法把"预先核对的 generation"在执行时原子绑定。因此 `sendBound.supportsExpectedGeneration` 无法满足，合同会在 `tp-generation-guard-unavailable` 处阻断。
2. **无任意落点预检**：QA 只读端点仅 ping/status/trajectory/entities/stand/path/ui；`stand?id=` 只接受交互目标 ID，`path` 只给 XZ waypoints（Y 常为 null）。实测 `/__qa/ground`、`/__qa/support` 不可用，`/__qa/spawn`、`/__qa/start`、`/__qa/spawnPoint` 返回 `ok:false`。无法对出生点/任意点做支撑面、碰撞、水域、楼层校验，`validateLanding` 无法满足。
3. **出生点无法实时查询**：当前 QA 无 spawn/start 权威端点；旧 run 的 (25, 8.4, 23.5) 只是历史样本，不能当本次实时出生点。PC `precheckStandPoint` 依赖 `window.__game.loc.grid`，Android Unity 侧无等价可调用读数。

`tpToPoint` 合同要求 `validateLanding.ok/support/collisionFree/waterFree/floorMatched` 与 `sendBound.supportsExpectedGeneration===true`，缺任一即 fail-closed；上述缺口 1–3 同时存在，继续发送等同把 ACK 当成功、绕过门禁。按用户要求停止并报告。后续需产品/服务端提供：(a) 带调用方可验证预期 generation 的受支持 TP 请求（或等价原子护栏），(b) QA 任意点支撑/碰撞/水/楼层只读校验，(c) 当前会话出生点权威读取，(d) Android 独立 Admin 凭据与 scene.sim.apply 权限核验。本次未清理任何资源（未创建 lease/forward/进程），未执行 reset、GM 剧情、走位、转镜或 NPC 交互。

## 2026-12-19 能力补齐后接续核对（仍阻断，未执行 TP）

共享工作树已出现针对上述缺口 1–3 的未完成改动，本轮按用户要求先接续、不覆盖：

- **缺口 1（代次护栏）已补源码**：`admin.proto` 的 `GMApplySceneSimRequest` 新增 `expected_generation=7`；`services/admin/internal/service/gm/economy.go` 要求非空并与 `LocatePlayer` 返回的 `loc.Pod.Generation` 精确比较，不符写前拒绝；`gm_test.go`/`gm_http_test.go` 增加 stale/missing generation 断言；`docs/design/scene-sim-generation-fence.md` 已入索引。
- **缺口 2（落点预检）已补源码**：产品 `location.ts` 新增 `resolveDiagnosticLandingPoint`，`qaReadonlyDiag.ts` 新增 `/__qa/landing`，基于当前 `LocationSim` 校验 support/水/可行走/碰撞。
- **缺口 3（出生点读取）已补源码**：`qaReadonlyDiag.ts` 新增 `/__qa/spawn?group=intake`，从当前 `loc.def.spawns.intake` 读候选、返回 `point`/`candidateCount` 与地图 variant。`qaReadonlyDiag` 已投影 `serverGeneration`/`podId`。
- **Android 侧本轮改动**：`qa-navigation.mjs` 的 `sameConnection` 补入 `podId`/`serverGeneration` 比较（generation 切换现在触发 `connection-changed`）；`qa-diag.mjs` 的 `projectQaStatus().player` 补投影 `swimming`/`inVehicle`/`speed`(=`speed2d`)，缺失保持 null 以让 `landed()` fail-closed。离线 `tp-to-point`+`qa-navigation`+`qa-motion` 14/14、`test:framework` 30/30 通过（Node v22.17.1）。

**仍阻断、未发 TP 的决定性原因（产品/服务端仓只读或非本任务可写）**：

1. 产品 `game/src/net/client.ts` 尚未通过编译门禁：`on("hello", ...)` 回调内两次声明 `const anchor`（同一作用域），`Online` 类同时存在 `readonly connectionGeneration = () => ...` 属性与 `connectionGeneration()` 方法，`RealmLink.connectionGeneration` 仅声明未赋值。命中交接文档"重点检查"项，产品 typecheck/gate 必然失败。
2. 本机无 `make`/`go`/`bun`，服务端 `make fmt`/`make gen` 与 Admin service/ingress Go 测试、产品 gate 均无法执行；hooksPath 已设为 `.githooks`，禁止手改生成代码。
3. Android 专用 Admin 凭据/权限、跨主机独占当前确认、真机出生点/落点读取均未取得。

按用户"相关代码/测试失败即停止，不发 TP，不用 GM UI 兜底"口径停止在门禁。未创建 run/forward/lease，未清理资源，未 reset/GM UI/走位/转镜/对话。状态与证据见 `android/.reports/agent-bridge/codebuddy-status.md`。

## 2026-12-19 Android → Admin 代次传递适配器已完成（离线，仍未执行 TP）

用户澄清 `client.ts` 三处缺陷是 codex 草稿引入、非产品基线 bug，产品源码由其他 agent 重新拉取覆盖；本 agent 只读产品源码、只改测试仓。本轮在测试仓完成代次传递这一环：

- `device/admin-api.mjs`：Android 专用 Admin 客户端。只从 `RN_ANDROID_ADMIN_USER/PASSWORD/BASE` 读凭据，不 import PC `test/flows/admin-api.mjs`、不读 `.env.local`/PC session；`scene.sim.apply` 强制非空 `expected_generation` 并原样透传，补 `op_id`/`cycle_epoch`；`gm.locate_player`/`auth.me` 只读；会话仅存内存，返回全部脱敏，错误串不含凭据/openid 原文。
- `flows/tp-generation-bound.mjs`：`bindGenerationForTp` 写前精确比对 QA hello 代次与 Admin seat 代次（缺失/不一致/未入席/非 prison/无 pod/actor 非法均 fail-closed）；`createGenerationBoundSender` 产出 `supportsExpectedGeneration=true` 的 `sendBound`，每次重读 QA 与席位、拒绝 readCurrent→sendBound 代次漂移或 realm 不符、只发一次、ACK 不含 landed/arrived 声明。
- 测试：`device/admin-api.test.mjs`、`flows/tp-generation-bound.test.mjs` 已纳入 `test:framework`。`node --test flows/tp-to-point.test.mjs device/qa-navigation.test.mjs device/qa-motion.test.mjs` 14/14；`test:framework` 39/39；`check-framework.mjs` 7 specs/contracts exit 0。

代次传递契约已可用，但**仍不发真机 TP**：产品 `client.ts` 草稿缺陷待其他 agent 修复、本机无 `bun/make/go` 工具链无法跑产品 gate 与服务端 Go 测试、Android Admin 凭据/权限与跨主机独占未核验、真机 CLI 尚未把 `readQa/readCurrent/validateLanding/readSettled` 接到 QA 只读端点并接入 `tpToPoint`。下一 run 需把这些接好并过门禁后，才可按"一次 TP + 前后轨迹验证"执行。

## 2026-12-19 实机只读复核：NPC/容器坐标 + 已部署代次能力（未发 TP）

按用户要求先跑适配器回归（本机 npm 不在 PATH，用 Node v22.17.1 执行 package.json 中 `test:framework` 的逐字命令）：39/39 通过。随后真机只读探测（`scripts/inspect-entities.mjs`，run ID `inspect-entities-20261219-0331-753`，passed）：唯一 device、Unity 前台唯一 PID、QA Provider、forward 0、本机 lease、前后绑定 stable（scene=prison/actor/wireEpoch=4/initLoadGen=3/locSeq=2/agent 一致）。

- **NPC/容器坐标（实机证据）**：`/__qa/stand?id=tattooist` 可读，target `(64,8.5,17)`、stand `(64,8.4,17.95)` source=navFallback、pathReachable=true、pathLength=1.19；`/__qa/entities` 可读，interactables=11，tattooist 作为交互物 `{id:'tattooist',x:64,y:8.5,z:17,canInteractNow:true}`，与 stand 一致；`npcs=0`、`containers=0`，**当前场景未观察到容器**（不判接口失败）。详情见 `NPC实时定位与GM传送调研.md` 同日章节与该 run 证据。
- **已部署代次能力（实机 + 只读前端核验，非源码草稿）**：当前 QA status 的 connection **完全没有 serverGeneration/podId 字段**（`generation-readonly.json`）；已部署 Admin 前端 JS 中 `expected_generation` 字符串不存在，scene.sim.apply 的 TP payload 只传 `{x,y,z}`。结论：**离线 mock 通过 ≠ 已部署服务端支持**；当前真机会话拿不到 generation，Admin 也未部署代次字段，代次护栏无法绑定。
- **三层证据区分**：源码支持（产品 `qaReadonlyDiag.ts` spawn/landing、服务端 `admin.proto` expected_generation，均为未部署草稿）；离线测试（Android 适配器 39/39、mock 验证代次透传）；本次实机证据（坐标可读、容器 0、QA 无代次字段、Admin 前端无代次字段）。
- **未执行**：TP、移动、转镜、点击、登录、reset、GM UI。forward 0、lease 已释放。

**下一步 TP 仍缺**：(1) 产品 `client.ts` 草稿修复并部署，使 QA status 暴露 serverGeneration/podId；(2) 服务端 `expected_generation` 草稿部署并由已部署 Admin 前端/网关携带；(3) 具备 bun/make/go 环境跑通产品 gate 与服务端 Go 测试；(4) Android Admin 专用凭据/权限核验与跨主机独占确认；(5) 真机 CLI 把 readCurrent/validateLanding/readSettled 接 QA 只读端点并接入 tpToPoint；(6) 容器内如出现容器再补按 ID stand。以上任一未满足前不发 TP。

## 2026-12-19 起点 TP 探索：写死坐标 + 非原子代次绑定（已验证落在起点）

用户新口径：允许在产品稳定前临时写死起点坐标；明确接受"非原子代次绑定"；禁 GM UI、只发一次 TP、ACK 不算成功。脚本 `scripts/tp-to-spawn.mjs`，配置 `flows/spawn-point-config.mjs`，run ID `tp-spawn-20261219-0345-1219`（status=passed，tpRequests=1，cleanup=passed）。

**写死坐标来源与版本（源码只读核对）**：
- 产品 `D:/codes/redname/game/assets/world/prison-v2.map.json` `data.spawns.intake[0]` = `{x:25,z:23.5,y:8.4,yaw:1.571,exact:true}`；v3 对应 `{x:36,z:29.5,y:8.4}`。
- 版本判别用实时 `/__qa/stand?id=tattooist` 的 target 三维匹配：v2 锚点 `(64,8.5,17)`、v3 `(84,8.4,20.5)`，容差 0.3m；不匹配即停，不猜坐标。本次实测 target `(64,8.5,17)` → **v2**，故起点 `(25,8.4,23.5)`。
- **TODO**：产品稳定后改为查询当前会话出生点（QA 只读 `/__qa/spawn?group=intake` 或等价端点读 `loc.def.spawns.intake`），删除写死坐标。当前部署包 `/__qa/spawn`、`/__qa/landing` 均为 `unknown_qa_op`，QA status 无 serverGeneration，故本配置为临时桥接。

**门禁（实机，全部通过）**：唯一 device、Unity 前台唯一 PID、QA Provider、独占声明 + 本机 lease；Android 专用账号（`android-login.json`，不读 PC `.env.local`）Admin 登录成功且具备 `scene.sim.apply` 权限；写前 intro/1 席位 seated=true/scene=prison/ACTIVE；当前 QA 同账号 prison/actor=1/wireEpoch=4/initLoadGen=3/locSeq=2、agent 一致；角色 `(65.187,8.4,17.871)` grounded=true/swimming=false/inVehicle=false/speed=0（neutral、停稳、非乘车）。
**落点高度/碰撞/水域**：部署包无 `/__qa/landing` 端点（landingPrecheck=unavailable），无法做当前会话 LocationSim 权威预检；以产品地图 `exact:true` spawn（y=8.4）+ 该账号 intro 历史出生证据桥接，作为 limitation 明确记录，非实时验证。

**单次 TP 与结果**：`scene.sim.apply` 经 Android 专用 Admin 调用（**非原子代次绑定**：写前/写后各查一次 intro/1 席位，podId=`rn-scene-prison-0`、generation 相同、scene 相同、seated=true，记录 `nonAtomic:true`；服务端未在写入时原子校验代次）。ACK 200 不算成功。写后同连接两条递增新鲜轨迹 seq 397523→397524，均在 `(25,8.4,23.5)`、speed2d=0；QA status `(25,8.4,23.5)` grounded=true/swimming=false/inVehicle=false/speed=0。**已验证落在起点**，最终只读复核角色仍在 `(25,8.4,23.5)` 停稳。

**未执行**：走位、转镜、点击、reset、剧情 GM、二次 TP。forward 0、lease 已释放。脱敏证据 `../.reports/runs/tp-spawn-20261219-0345-1219/`（probe-result.json、probe.jsonl），无凭据/openid/串号/未脱敏截图。

**walk-npc 回归**：可以从起点开始。起点 `(25,8.4,23.5)` 与上次 walk 失败起点一致，是 tattooist 路线的已知起点；本次已验证角色在此停稳、非乘车、同会话绑定有效。注意上次 `walk-settle-timeout` 修复（`settleDeadlineMs=1800`）尚未真机回归，walk-npc 应作为下一条独立用例重跑并重新过现场门禁。
