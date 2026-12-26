# PC walk-coach 与 Android 真机接入调研

## 结论

PC 成熟闭环可以复用路径投影、前视跟踪和速度曲线。Android 已有这些几何逻辑、单指连续摇杆和失联抬手机制，但正式运动 reader 仍读旧 logcat；新版 QA 轨迹尚未接到控制器。本次为代码与文档调研，未对手机发起移动或诊断请求。

## PC 已有做法

`test/flows/prologue.mjs` 调用 `tools/recorder/lumine2/walk-coach.mjs`；ROW-012 则以 `interact-walk.mjs` 组合走位、交互与对话。PC coach 通过 CDP 读取当前角色 XYZ、速度、朝向和 UI，按路线投影和动态前视点给 W、方向键及 Shift；起步、转弯及终点减速，检测障碍、楼层和进度，卡住后可以后退、侧移或重规划。输出路径进度、朝向误差、速度与恢复记录。

当前代码的前视距离为 `clamp(0.9 + 0.2 × speed, 0.9, 1.8)` 米，转向误差大于 20° 时收短；起步限速 2.4 m/s，转向限速 3 m/s，终点附近限速 0.8 m/s。PC 的 DOM、键盘、自动脱困和历史录制路线均不能直接当成 Android 结果。PC 船体多层导航存在误报，历史录制航点需要核对当前场景、楼层和净空。

## Android 已有能力与问题

- `android/flows/walk-geometry.mjs` 已复用 PC 的 XZ 投影、前视和速度曲线；`walk-coach.mjs` 额外要求三维路线、场景、楼层、起点和显示几何匹配，异常时抬手并停止，不自动脱困。
- `android/device/walk-touch.mjs` 使用 scrcpy 3.3.4 的单指 DOWN/MOVE/UP，持续输入；只回收本次分配的 forward 和进程。控制器要求实际观察到输入方向与位置进展，终点 UP 后再读两条连续新样本确认回中和停稳。当前没有逐条输入回执，站位本身也不等于 live 交互可达。
- `android/device/walk-motion.mjs` 仍消费 `RnQaWalkV1` logcat；`walk-run.mjs` 依此读六帧并绑定账号，不能直接消费新版 `/__qa/trajectory`。因此历史 P0 的 `motion-fresh-frame-timeout` 是旧接口与包不匹配，不能解释为 Unity 没有位置数据。
- `android/device/qa-diag.mjs` 已提供只读 QA host/status/ping 和随机 ADB forward 生命周期，但尚非运动 reader，也不应把 HTTP 200 视为绑定通过。
- `android/device/qa-navigation.mjs` 已新增 Android 只读目标/站位/路径适配：读取当前 status、QA `stand` 与 `path`，再次读取 status 并核对账号、场景、actor 和连接代次。实机命中 tattooist，返回约 39.75m 路径；两个 waypoint 的 Y 都缺失，适配器正确将 route 判阻断。它只解决动态 NPC 路由数据，**不替代** motion P0 reader，也不调用触控。
- 本机 `android/node_modules` 和专用 Android/PC 身份隔离配置缺失；历史 `.reports` 在当前检出也不存在。以下历史观察来自文档与经验记录，原始证据本机无法独立复核。

## 更新诊断壳后的历史真机观察

交接记录称 V2408A、QA `.hybrid.dev` 在 prison 同连接读取到六条递增轨迹，包含位置、速度、镜头 yaw 和摇杆输入；tattooist 站位查询与约 39.75 m 路径候选返回，但路径点 Y 为 null。一次约 300 ms 系统摇杆短推观察到 X 从 25 增至 25.485，松手后摇杆归中、速度归零。这证明一次短推输入和反馈曾被观察，不证明多方向标定、连续路线、live reach 或剧情起点通过。

历史旧 QA 包出现 Broken pipe 崩溃；后续 shell-only 断连 smoke 有限通过，无法证明 Unity 路由与长期稳定。当前产品 checkout `0af21ba48c` 的 `qa-diag.mjs:315` 已对响应写入使用 `catch (Throwable)`；是否对应当前手机 APK 仍需构建标识或实机核对，不能据源码断言已覆盖旧包风险。

## 新 reader 的关键契约

1. 先只读绑定唯一设备、前台 Unity、test Realm、专用账号、连接代次和 actor，确认无并行触控。`intro-entry.mjs` 的壳端进入及用户确认抵达起点是当前上下文；同连接剧情状态和账号隔离仍需证据。
2. 新 `trajectory` 样本包含 seq、locSeq、XYZ、速度、camYaw、stickX/Y 和实际意图；账号、actor、wireEpoch/initLoadGen 等在 status 中。轨迹本身不含 actor 或完整连接绑定，reader 必须核验 status 与样本关联，并在场景、进程、连接或角色变化时拒绝；分次查询有竞态，不能只在开始时核验一次。ring buffer 的 `droppedBeforeSeq` 也必须处理。
3. 旧接口时间 `t` 是设备开机单调时间，而当前客户端源码 `qaReadonlyDiag.ts:303` 的 `monoMs` 使用 WebView `performance.now()`（无 performance 时回退 Date.now）。不能直接拿它与 `/proc/uptime` 相减。需要验证同一 WebView 时间基准与生命周期，并设计有界往返的年龄估计或补充明确时钟契约；仅 seq 递增不足以证明样本足够新。
4. QA `camYaw` 是弧度且产品声明为移动基准；转换角度后仍须验证镜头读取回退、左右符号及 stickX/Y 到 controller right/forward 的映射。`qaReadonlyDiag.ts:282-293` 缺镜头时会回退角色朝向，不能盲目宣称移动基准可靠。
5. 先离线合同测试切场、重连、actor/账号变化、过期、重复/缺帧、时钟与单位，再只读 P0；P1 在安全净空前推和侧推并确认释放；P2 仅在带高度、楼层、净空和当前目标 live reach 可核验后执行。缺字段时停止，不用 GM/TP 或静态 NPC 坐标替代。

## 本次验证

Node v22 不支持文档中的 `--test-isolation=none`；现以 `npm run test:framework` 覆盖 route adapter 的绑定、高度和阻断合同，并执行 `node --test device/qa-navigation.test.mjs device/qa-diag.test.mjs flows/walk-geometry.test.mjs flows/walk-coach.test.mjs`。本次 32 项通过、framework 13 项通过。真机 route query 见 [NPC route plan](../.reports/runs/npc-path-adapter-20261218-02/npc-plan.json)；离线通过不证明 P0/P1/P2 通过。P0 本次仍因缺 document generation 且年龄上界略超限而阻断。

## 2026-12-18 真机走位失败复盘与下一步门禁

### 本次证据

`walk-coach-npc-20261218-01` 将 QA 返回的约 39.75m NPC 路径按用户授权补成同一平面，并对设备发送过一组连续摇杆 DOWN/MOVE。事件记录的向量约为 `right=-0.072`、`forward=0.560`；起点镜头 yaw 约 90°，按产品 `inputMobile.ts` 的移动公式，这个方向与路线首段的 +X/−Z 方向相符。脚本随后以 `walk-stuck` 结束，没有到站、live reach 或对话证据。

这次 run 不能证明“触控未送达”或“角色没有位移”：旧 `walk-coach.mjs` 没有在触控后把读回样本、摇杆轴和实际位移写入事件日志，只有下一轮控制才可能间接使用样本。失败事件记有 `neutralSampleObserved=false`，而旧 `result.json` 却把 `cleanup` 写成 `passed`。`walk-npc.mjs` 还用 `event.stage` 统计触控次数，但实际触控记录使用 `event.event`；失败分支没有生成结构化 `result-summary.json`，并把已经发送触控的 `walk-stuck` 归为 `env-block`。

旧入口将 `allowUncalibratedStick=true` 传入控制 flow，把“允许尝试”误当作“摇杆 P1 校准已通过”；路线默认 `fullStickMps=4.25`，报告也没有保存本次校准坐标。现有 run 因此缺少可复核的坐标来源、游戏输入回显和速度标定，不能再用它调路径速度、偏航或卡住阈值。

### 源码核对

- 产品 `game/src/render/touch/pad.ts` 在 `onDown()` 优先命中 `[data-tctl]` 控件；普通步行时，左半屏空白触点也会启动摇杆。`startStick()` 以触点作为当前原点，`onMove()` 用触点相对原点的位移生成摇杆轴。摇杆首页位置和行程由当前 HUD 布局计算，受视口、像素比例和触控设置影响。仅设置 ADB 物理像素 `x/y/radius` 不能证明触点落在正确的游戏区域或本次虚拟摇杆有效行程上。
- 产品 `game/src/render/inputMobile.ts` 将移动输入轴限制到 `[-1,1]`，再按逻辑镜头 `movementYaw` 变换为世界 X/Z；本次命令的符号与记录的路线方向一致。这只能排除明显的符号反向，不能证明触控事件已进入游戏。
- 产品 `game/src/core/world/location.ts` 的 `findDiagnosticWalkPath()` 使用当前 walkMesh/NavGrid；远程客户端未分配整图网格时，会围绕起终点局部栅格化并用障碍查询建 NavGrid，再返回 `Vec2[]`。QA `__qa/path` 因而能提供当前路线的 XZ 导航候选，但其 waypoint 类型不含高度；接口返回 `y:null` 是二维路径数据的边界，不是高度已验证。它也不代表 Android 控制器已跟随、路上动态状态不变或当前目标已可交互。
- [Android 真机只读 preflight](../.reports/runs/walk-research-preflight-20261218-01/result.json) 在 15:18 UTC 确认当前 QA 包、Unity Activity、账号绑定和本次资源清理；壳前台缺席使 test origin 记为 `unverified`。之后只读 ADB 查询返回设备 `unauthorized`，于是没有继续采样或触控。该 preflight 不包含 P0 新鲜轨迹或移动验证。

### 移动端成熟做法及采用方式

- Android [UI Automator](https://developer.android.com/training/testing/other-components/ui-automator) 提供有条件的元素等待和 `waitForStable()`；官方说明后者观察 accessibility tree 一段时间无变化，但不保证后台任务全部空闲。Unity 游戏画布不能依赖 accessibility tree 的稳定来判断角色运动，应以同连接 QA 轨迹为准。
- Android [Espresso](https://developer.android.com/training/testing/espresso) 将主线程消息队列、执行中的 `AsyncTask` 和注册的 idling resources 纳入同步。当前 Unity APK 没有 Espresso instrumentation；采用其“显式可观测的空闲/完成条件”原则，用样本序号、设备单调时间、摇杆轴、位置和松手后的稳定样本判断，不用固定 sleep 或 ADB 成功回调充当游戏确认。
- [scrcpy 3.3.4 控制协议](https://github.com/Genymobile/scrcpy/blob/v3.3.4/doc/develop.md) 可注入 Android 单指 DOWN/MOVE/UP。主机 socket 写入完成只说明数据写入本地传输，不是 RED NAME 已接收摇杆输入的应用层回执。必须观察 QA `stickX/stickY` 与位置变化；松手还要观察新鲜 neutral 样本。
- 对本项目，可靠顺序是：只读绑定与 P0 → 在确认无障碍/无交互风险的净空区域做独立 P1 → 同时校准触点到产品视口、输入方向和速度映射 → 松手回中验证 → 重新查询绑定当前会话的 NPC 路线 → P2 跟随并检查 live reach → 单独验证对话。每个触控后都记录输入请求、下一个新样本的延迟、遥测输入轴、世界位移及释放证据；故障区分为触控未回显、方向不匹配、已输入但无位移、位移离线/换层和读回超时，不自动重试。

### Android 侧收敛

`flows/qa-walk-run.mjs` 不再使用“授权布尔”冒充完整 P1；运行时把第一段限制为低幅度 lead-in，并要求 800ms 设备单调时间内看到同向 QA 摇杆回显，否则抬手停止。它仍将完整多方向 `stickP1Verified` 记为 false。`flows/walk-coach.mjs` 在每次 DOWN/MOVE 后记录新样本、间隔、实际平面位移、输入方向匹配和轴幅度；卡住时间按设备单调时间计算。`scripts/walk-npc.mjs` 记录触控 session 与 MOVE 更新数，开始触控后的失败记为 `failed`，并保留到站后的 live reach 与对话阶段。

离线核验：`node --test flows/walk-coach.test.mjs flows/walk-geometry.test.mjs flows/qa-walk-run.test.mjs device/qa-navigation.test.mjs device/qa-motion.test.mjs`，34 项通过；三个修改的入口通过 `node --check`。这些检查不表示当前设备完成 P1 或到达 NPC。

最新 `walk-coach-broker-probe-20261218-01` 已在 test handoff 绑定的 Unity 会话中到达烙印经纪人站位，QA 随后确认 `canInteractNow=reachable`；本次没有点击对话。P0 通过（6 条样本，年龄上界 22ms），首段输入在 732ms 内回显并对齐，位移 0.864m；全程记录 14 个输入后样本，松手后两条新样本确认 neutral 和速度回落，清理通过。完整多方向 P1、真实高度/楼层证明及剧情 oracle 仍未完成。结果：[run result](../.reports/runs/walk-coach-broker-probe-20261218-01/result.json)、[run summary](../.reports/runs/walk-coach-broker-probe-20261218-01/result-summary.json)、[walk events](../.reports/runs/walk-coach-broker-probe-20261218-01/walk-events.jsonl)。

## 2026-12-19 路线刷新与静态地图边界

Android 仍以当前 Unity QA 的 `/__qa/stand`、`/__qa/path` 作为权威目标站位和全局路线。产品的 `findDiagnosticWalkPath()` 会使用当前 walkMesh/NavGrid；在线客户端未分配整图网格时，会按路线区域临时栅格化，并结合当下地面、水域、碰撞实体和门状态计算 XZ 路线。Android 侧继续负责绑定账号/连接代次/场景/actor、检查路径起终点、控制输入并验证新鲜轨迹；当前不另加载离线静态地图。

新增路线恢复只针对明确的 `walk-stuck` 与 `walk-off-path`：walk-coach 先执行单次 UP 并结束本轮跟随；runner 随后必须读到同场景、同地图、同 actor 的两条递增新鲜 neutral 样本（摇杆回中且速度低于停稳阈值），才重新读取 QA status/stand/path。刷新必须仍绑定同一 Unity scene token，目标 stand 与初始值距离不超过 0.12m，且新路线起点在当前样本的 `startRadius` 内。全程最多重取两次路线；连接/账号/目标/路线验证失败、松手无法确认或重试耗尽均停止并保留失败证据，不执行盲目绕行。

离线地图暂不进入控制环。若后续真机证据显示 QA 返回路径穿越静态障碍，再先把已版本化地图作为路线扫掠审计/拒绝冲突路线的第二道检查，核对场景、楼层、坐标系、地图版本和角色半径；对移动障碍则通过当前 QA 数据重新取路或停止处理。PC `--map`/VFH 是可选的静态几何能力，地图与动态状态不匹配时不能作为 Android 安全保证。

`walk-tattooist-20261219-101013-30251` 的轨迹显示路线输入持续得到回显，角色从起点前进约 40m 并进入 stand 邻域；UP 已发出，但第一次 post-UP motion 读取未在旧 750ms settle 截止内完成，最终报 `walk-settle-timeout`，因此这次不计为到站通过。失败清理采样里的 `neutralSampleObserved=false` 表示该短窗口没有拿到可用样本，不等于已观测到非 neutral；运行后的只读复核确认触控归零、速度归零且位置稳定，但不替代当次要求的两条连续新鲜 neutral 样本。QA motion reader 单次两样本窗口预算最高 1200ms，故 settle deadline 已提高到 1800ms（增加传输余量），仍要求两条同 actor、递增、neutral 且处于目标范围的新鲜样本；超出新截止仍失败关闭。本次未执行路线重试、NPC reach、转镜或对话。

本次实现验证：`node --test flows/qa-walk-run.test.mjs flows/walk-coach.test.mjs flows/walk-geometry.test.mjs device/qa-navigation.test.mjs` 覆盖 neutral 双样本、同 stand/session 刷新、偏航/停滞恢复和有限重试；测试通过只证明离线逻辑，不代表本机 Unity 或真机路线已复测。

## 2026-12-19 起点回归：settle 修复未验证，暴露 hold 看门狗失败

- 现场门禁：只读 preflight `pf-walk-regression-20261219-114745-31426` 为 `observed`；起点门禁 `start-gate-20261219-114839-12690` 全部检查通过（唯一 device、Unity 前台、同账号/连接/agent/actor 绑定、prison、tattooist target `(64,8.5,17)` 匹配 v2、角色 `(25,8.4,23.5)`、`grounded=true`、speed/stick 均为 0、generation 字段 `unavailable`）。此时角色仍在 prison-v2 起点，未重 TP/reset。
- 脚本与离线：HEAD `ba8aca1`；修复前 `walk-coach.mjs` sha256 前缀 `0ae19bf8d37be23c`，`qa-navigation.mjs` `fead777b62ad78a9`。`settleDeadlineMs=1800` 已核对；`walk-coach.test.mjs` 22/22、`test:framework` 47/47。旧 APK 缺 `podId/serverGeneration` 时走会话绑定，`generationBinding='unavailable'`，不伪造字段。
- 正式回归 run `walk-npc-regression-20261219-114852-29181` 只运行一次，结果 `failed / walk-hold-timeout / cleanup=failed`。P0 通过（6 样本，年龄上界 94ms），route-bound 通过，平面高度取 8.4；首段 lead-in 输入对齐并位移 1.769m，第二次 `stick` 后 `whileHeld` 的 1200ms host watchdog 触发共享 UP，随后记录 `release-unverified-on-failure(neutralSampleObserved=false)`。
- 本次没有 `walk-settle-timeout`，也没有 `route-replan-requested`/`route-replanned` 事件；`routeReplans` 在失败路径的 `result-summary.json` 未写出，事件层观察为 0，`targetReach=null`，未打开对话。
- `cleanup=failed` 来自 `release-unverified-on-failure` 事件标记，不是后续资源泄漏：事后只读 run `post-failure-check-20261219-114928-28466` 确认前台仍 Unity、QA ready、输入 `(0,0)`、speed=0、位置稳定在 `(33.81,8.4,22.339)`，forward=0、lease=absent。该事后归零不补记本次到站。
- 结论：`settleDeadlineMs=1800` 的真实修复效果仍未获验证；当前新增阻点是 `walk-hold-timeout`。不要手动接管摇杆或盲目重试。下一步需在用户授权后补充 host 侧耗时证据或调整 `holdDeadlineMs`，并重跑门禁与 route-only；成功标准仍是当次 run 两条递增、neutral、停稳且在站位范围的样本后回读 `targetReach`。

## 2026-12-19 hold watchdog 与同步阻塞边界（仅离线，未真机复测）

### 真机失败的时间证据

来自 `walk-npc-regression-20261219-114852-29181/walk-events.jsonl` 的墙钟时间：

| 区间 | 墙钟耗时 | 说明 |
|---|---:|---|
| `stick-requested` → `stick`（首段） | 约 3ms | `touch.setStick` + 日志写入均未耗时 |
| `stick` → `motion-observed`（首段） | 约 1409ms | 主要是 QA 读样；事件里的 `sampleDeltaMs=1387` 是设备单调时钟时间，量级一致 |
| `motion-observed` → `stick`（第二段命令） | 约 2ms | 日志写入 + 第二次 `touch.setStick` 未耗时 |
| 第二段 `stick` → `release-unverified-on-failure` | 约 2223ms | 约 1200ms watchdog + 最多 750ms 可选失败样本 + 失败日志 |

耗时集中在 QA 读样，不是触屏写入或事件记录。旧代码把 `read()` 作为实参先执行、再 `Promise.race` 启动定时器，使同步 ADB forward 准备不在 watchdog 预算内；1200ms 也与 reader 单次两样本上限相同，没有传输/日志余量。

### 独立 UP/证据结果与跨预算样本保留（仅离线，未真机复测）

本轮继续按 Android 框架 skill 修复：

1. **releaseOnce 不再抛出结果**：始终返回 `{up, evidence}` 独立结果；UP 写入失败或 `hold-closed` 证据拒绝/挂起都只更新结果对象，不阻止 catch 进入有界资源清理。最终 `AggregateError` 保留原始错误、release/evidence 错误和 `results.up/evidence/cleanup`。
2. **回显样本先保存再分段**：读到有效输入回显后先更新 `s`、`confirmed`、`commandAligned`、`segmentEchoVerified`，再写 `motion-observed` 证据并记录 `results.sampleEvidence`，最后才判断是否切段。跨日志预算的样本不会被丢弃。
3. **分段与操作预算**：touch/journal/read 前按段剩余时间预判；不足先安全 UP，回显确认后读两条递增 neutral 样本再继续；回显未确认则 `walk-segment-echo-unverified`。正式 route 无关闭分段开关，测试通过注入 `policy` 与 `now` 单调时钟实现。
4. **保留门禁**：neutral 双样本、输入回显、角色/连接绑定、迟到不 MOVE、单次 UP、到站范围/楼层门禁不变。本地 UP 写入仍不等于游戏已松手。

**预算与策略**

- 单段安全 deadline `holdDeadlineMs=1800`；默认段预算 `1700`、最多 10 步；操作预算 `touch=100`、`journal=100`、`read=1200` ms；短 watchdog 按有效 deadline 缩放。
- 持杆上界 `1800+250+750=2800`，余量 200，硬上限 3000；资源清理正常 `4500`、不确定 `6500`，余量 1500，硬上限 8000。
- 段间 neutral 等待不计入 stuck；段末以 neutral 样本设备时间重置 stuck 基准。

**保留限制**

`settleDeadlineMs=1800` 真机效果仍未验证；`walk-npc-regression-20261219-114852-29181` 仍不是到站通过。未操作手机、未 TP、未 walk、不安排真机回归。

### 修改文件与哈希

- `android/framework/runtime-policy.mjs` `101bc243f78d84ec`；测试 `b1c5c6f2e3d7e024`。
- `android/device/qa-diag.mjs` `26bfbab772f5bfb8`；测试 `9b73a3b583442f62`。
- `android/device/qa-motion.mjs` `02bda946a922ed83`；测试 `230af153d36d0267`。
- `android/flows/walk-coach.mjs` `9545a5e940ef9e1d`；测试 `d9db0f0d955ed81b`。

### 离线验证

- `node --check`（8 个修改 JS 文件）→ 通过。
- 定向：`node --test android/framework/runtime-policy.test.mjs android/device/qa-diag.test.mjs android/device/qa-motion.test.mjs android/flows/walk-coach.test.mjs` → 66/66。
- `node android/tools/check-framework.mjs` → 7 specs/contracts verified。
- framework 等价：11 个测试文件 → 52/52。
- `node android/node_modules/@playwright/test/cli.js test --config android/playwright.android.config.mjs --list` → 7 tests in 7 files。


## 2026-12-19 真机回归失败分析与离线回放（仅离线分析）

### 本次 run 事实

- run：`walk-npc-seg-20261219-134734`（route-only，failed / walk-npc-unavailable / cleanup=failed）。
- 起点 TP `tp-spawn-20261219-134720` 已落在 `(25,8.4,23.5)`，TP 第 1 次 `tp-spawn-20261219-134659` 在 Admin 登录阶段 `tpRequests=0`；只读登录诊断随后返回 200。
- 共 8 个分段，每段 1 个 DOWN/MOVE 指令、1 次输入回显、1 次 UP、2 条 neutral 样本。
- 每段命令到运动样本墙钟约 1395–1673ms（设备 `sampleDeltaMs` 1376–1625ms）；运动样本到 UP 1–2ms；UP 到首条 neutral 约 1406–1584ms；两条 neutral 间隔 1395–1642ms；两条 neutral 间位移均为 0。
- 从“运动样本 → 首条 neutral”观测到的位移依次为 0.654、1.928、2.074、1.529、0.808、2.023、2.160、1.474m，合计约 12.65m。运动样本采集早于 UP，因此不能把这段区间全归因为 UP 后滑行/惯性；它混入采样延迟下输入仍在生效的位移，只能表述为“观测样本滞后于控制输入期间记录的位移”。
- 路线投影横向偏离：route1 段 1–4 从 0.017 增至 1.519m（超过 startRadius 1.3m，触发 `walk-off-path` 并成功重规划，pathLength 22.54）；route2 段 5–8 从 0.017 增至 1.743m，再次触发 `walk-off-path`。第 2 次重规划已发 `route-replan-requested`，未发 `route-replanned` 即失败；旧入口把具体异常归为 `walk-npc-unavailable`，未保存更细异常消息。
- 最后确认运动样本 `(58.325,8.4,19.889)` seq 96245；最后 neutral `(59.612,8.4,20.607)` seq 96424，speed=0；再到重规划请求时 neutral seq 96683、speed=0。
- 当前会话 preflight 为 observed，但 Unity 前台时 environment 记为 `unverified: shell-not-foreground`；`.secrets/android-test-session.json` 的 origin 是 test 配置来源，不是当前现场证据。

### 离线回放事实与假设

`android/tools/replay-walk-run.mjs --run=android/.reports/runs/walk-npc-seg-20261219-134734` 输出 `replay-analysis.json`。当前前视（`lookahead=0.9–1.8m`，段起点 speed=0 时取 0.9m）在 8 段上的横向偏离回放最大 1.768m、均值 0.564m，2 段超过 1.3m，和实际 neutral 偏离趋势一致。候选离线回放：长前视 `L=min(4, max(L, targetSpeed×1.5))` 最大 0.051m、均值 0.022m；短步限制总行程 2m 最大 0.501m、均值 0.154m；两者组合最大 0.29m、均值 0.08m。

这是基于本次实际每段起点、实际总行程沿候选方向做直线运动的运动学近似；假设运动方向跟随指令、忽略碰撞/转向惯性和路径曲率，不能替代真机验证。结论只是候选方向：1.4–1.6s 采样延迟叠加 3–6m/s 指令使每段实际行程约 1.9–5.9m，而 0.9m 前视太短。回放是近似模拟，不能直接当作真机结论。

### 本次代码修复（仅 Android 测试仓）

- 新增 `framework/error-evidence.mjs`：脱敏保留异常 name/code/message、cause 链、AggregateError 子项、replanStage/replanAttempt 与 results 摘要。
- `flows/qa-walk-run.mjs`：重规划各阶段（neutral-recovery/request/read-plan/generation-check/stand-check/build-route/start-check/record-replanned/limit-check）失败时写 `route-replan-failed`，并把 stage 附加到原始异常。
- `scripts/walk-npc.mjs`：catch 写 `run-error` 脱敏异常证据；summary 分离 `businessStatus`、`touchRelease`、`forwardCleanup`，不再把触控 release 未验证直接等同于 forward 清理失败；只读统计残留 forward，不删除未知 forward。
- 新增 `tools/replay-walk-run.mjs` 与测试；定向测试新增错误证据、重规划失败阶段、回放测试。

### 未验证 forward 状态

- 跑后只读 `forward --list` 观察到 `tcp:4348 -> tcp:18790`；归属无法证明，未删除，记录见 `android/.reports/runs/walk-npc-seg-20261219-134734/forward-status.json`。
- 后续人工核验条件：确认无其他工作站/agent 使用同一设备与 QA endpoint；核对创建时间、本机进程与本次 run 资源事件，能唯一归因后才可按精确端口清理；否则继续保留并标记未验证。


## 2026-12-19 最小前视修复（离线，待单次真机验证）

- 现象复核：0.654–2.160m 是“最后运动样本 → 首条 neutral”的观测位移，期间包含样本滞后、UP 执行窗口与可能的惯性，不能全部归因于 UP 后惯性；当前文档和回放字段已用 `sampleToNeutralM` 表述。
- 代码路径：`walk-coach.mjs` 在每段起点 speed=0，`walk-geometry.mjs` 默认前视取 0.9m；采样约 1.4–1.6s、目标速度 2.4–6m/s，每段实际行程 1.9–5.9m，跨路径修正不足，横向偏离累积触发 `walk-off-path`。第 2 次重规划失败在 read-plan 阶段的可能性只能由后续带阶段异常证据确认，旧 run 未保存原始异常。
- 最小修复：`walk-geometry.mjs` 支持可选 `lookaheadM`（0.9–6m 限制）；`walk-coach.mjs` 用 `min(maxLookaheadM, max(L, targetSpeed×followHorizonMs/1000))` 计算延迟感知前视，默认 `followHorizonMs=1500`、`maxLookaheadM=4`，由 `runtime-policy.mjs` 的 `RN_ANDROID_WALK_FOLLOW_HORIZON_MS`（0–3000）与 `RN_ANDROID_WALK_FOLLOW_MAX_LOOKAHEAD_M`（1–6）校验；越界仍 fail-closed。身份、连接、样本新鲜度、输入回显、路径偏离、neutral、停杆与清理门禁均未放宽。
- 离线验证见本次命令输出；真机仍需重新过门禁后仅跑一次 route-only，不能用回放结果替代真机结论。

### 2026-12-19 本轮最小修复后真机门禁复核（未运行 walk）

- 定向离线测试 82/82、framework 等价 57/57、`check:framework` 8 specs/contracts 通过。
- 只读真机门禁：唯一 device、QA Provider 在、lease=absent；但观察到的 forward 为 `tcp:8117 -> tcp:18790`（此前记录为 `tcp:4348 -> tcp:18790`），归属仍无法证明，未删除；Unity 前台核验未匹配 `HybridUnityActivity`（`unity_foreground=no`，PID 数 1）。
- 按门禁停止，未运行 `walk-npc.mjs`，未 TP、未触控、未清理未知 forward。复核记录见 `android/.reports/runs/walk-npc-seg-20261219-134734/gate-recheck.json`。


### 2026-12-19 单次 retry 实测与触控注入修复尝试（离线）

- 新 run `walk-npc-seg-retry-20261219-185904`：route-only，failed / `walk-segment-echo-unverified`；前 2 段正常回显、UP、两条 neutral 并继续；第 3 段指令 `(-0.121, 0.993)` 与第 2 段几乎相同，但 1419ms 后新样本 seq 203965 的 `(x,z)`、speed=0、input=(0,0) 与起点样本完全一致，displacement=0，判定同段输入回显未确认并按门禁停止。事后只读确认角色 `(32.712,8.4,22.473)`、grounded、非游泳/非乘车、speed=0、两帧 stick=0；forward=0、lease absent、run cleanup=passed、forwardCleanup=verified、touchRelease=unverified。
- 归因假设：第 2/3 段点坐标几乎相同，第 3 段没有写入错误但游戏侧未见输入，可能是新 DOWN 后的首个 MOVE 在触控注入中对端未在同一帧消费，不能断言是路径或回显门禁问题。
- 最小尝试修复：`device/walk-touch.mjs` 的 `createStick` 支持 `downSettleMs` 与 `moveRepeatDelayMs`；`openWalkTouch` 从框架策略读取默认 30ms/30ms，在每次新 DOWN 后等待稳定窗口，并在首个 MOVE 同点重复一次；所有额外写入前检查 generation，安全 UP 后仍不会发送迟到 MOVE。新增策略 `RN_ANDROID_WALK_TOUCH_DOWN_SETTLE_MS`（0–100）与 `RN_ANDROID_WALK_TOUCH_MOVE_REPEAT_MS`（0–100）。输入回显、neutral、路径偏离、绑定与清理门禁未放宽。
- 离线：定向 83/83、framework 等价 57/57、`check:framework` 8 specs/contracts 通过。该修复尚未真机验证，不能宣称已通过。


## 2026-12-19 最终真机回归通过（TP 回起点 + 单次 route-only）

- TP：`tp-spawn-20261219-190315` passed，tpRequests=1、cleanup=passed；落点 `(25,8.4,23.5)` prison-v2，grounded、非游泳/非乘车、speed=0；递增样本 seq 217860→217861；seat 对比 stable（nonAtomic）。
- walk：`walk-npc-seg-tp-20261219-190324` observed / broker-reached，约 46 秒；8 段、8 次 DOWN/回显/UP，0 重规划；到站 `arrived-at-stand-point`，同连接 `targetReach=reachable`。
- 终态：16 条 neutral（14 条 segment-neutral + 2 条 settling），最后两条 seq 220703→220790 位于 `(64.495,8.4,17.561)`，speed=0、input=(0,0)；cleanup=passed，forwardCleanup=verified（remainingForwards=0），lease=absent，终态只读 `forward_count=0`。
- 本次成功同时包含两项离线修复：延迟感知前视（`followHorizonMs=1500`、`maxLookaheadM=4`）与触控注入稳定（每次新 DOWN 后 30ms 稳定窗口、首个 MOVE 同点重复一次 30ms）。无法单独归因哪一项贡献更大，二者均保留在最终代码中。
- 前一次 `walk-npc-seg-retry-20261219-185904` 在第 3 段因新样本位置/速度/输入未变化触发 `walk-segment-echo-unverified`；该失败促成触控注入稳定尝试，未放宽回显门禁。
- 最终离线：定向 83/83、framework 等价 57/57、`check:framework` 8 specs/contracts 通过。代码哈希：`walk-touch.mjs` `9916b2a671992373`、`runtime-policy.mjs` `bec7b680c313b874`、`walk-geometry.mjs` `ceb2f375a0dc690e`、`walk-coach.mjs` `c6b1d2a7796ac993`、`qa-walk-run.mjs` `fd839772f672e86c`、`walk-npc.mjs` `a410d05caf7482c0`。
- 人工复核注意：本次 test 环境依据执行前人工确认；preflight 在 Unity 前台仍会记录 environment=unverified(shell-not-foreground)。未知 forward 未删除；本轮终态 forward=0 为现场状态，不追溯认定旧 forward owner。面向/对话/story oracle、完整多方向 P1 未验证。
