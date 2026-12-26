# Android walk-coach 开发 Agent 交接（只读调研与离线仿真，2026-12-19）

## 范围

本轮仅只读熟悉以下内容，未操作手机、未 TP、未 GM、未移动或删除未知资源：

- `.codex/skills/rn-android-framework/SKILL.md`
- `android/docs/walk-coach移动端调研.md`
- `android/flows/intro-entry.mjs`
- `android/flows/walk-coach.mjs`
- `android/flows/qa-walk-run.mjs`
- `android/device/qa-motion.mjs`
- `android/.reports/runs/walk-npc-seg-20261219-134734/` 脱敏证据

## 架构

- 分层：`device/` 提供只读 QA 运动读取与设备/触控能力，`flows/` 承载可复用业务闭环，`scripts/` 负责一次 run 的编排与证据汇总。PC `test/` 与产品代码仅作只读行为模式参考。
- `android/device/qa-motion.mjs` 是只读运动 reader：通过 `withQaDiag` 的短生命周期 QA forward 读取 `/__qa/host`、`/__qa/status`、`/__qa/ping`、`/__qa/trajectory`，构造场景 token，校验账号、agent 代次、连接、场景与连续 seq，再转成 walk 样本；`touchRequests` 恒为 0。
- `android/flows/qa-walk-run.mjs` 是 QA 走位入口：`openQaWalkMotion` 绑定只读 reader，`readQaNavigationPlan` 取当前 stand/path，`buildQaWalkRoute` 纯函数校验后生成 `walk-coach` 路线，`openWalkTouch` 建立触控通道，最后调 `walkToStandPoint`；重规划仅允许 `walk-stuck` / `walk-off-path`，最多 2 次，其余 fail-closed。
- `android/flows/walk-coach.mjs` 是闭环控制器：复用 `createWalkGeometry` 做 XZ 投影/前视/速度曲线，按三维 route 与分段楼层高度执行单指 DOWN/MOVE/UP；首个分段为低幅度 lead-in，要求 800ms 内同向 QA 摇杆回显；到站要求观察松手 + 两条递增 neutral 且在范围内。
- `android/flows/intro-entry.mjs` 是壳端 intro/prison 进入 flow：只负责同源 realm API 座位预约、verdict-receipt 写入与 `page.goto` 导航；不验证 Unity handoff 或场景状态，需调用方独立核验。
- 时间与取消模型：控制循环用设备单调样本时间 `s.t` 判 stuck/新鲜度；墙钟只用于日志。hold/cleanup 预算由 `runtime-policy` 与 reader 声明共同推导，含局部 deadline、父级 `AbortSignal`、`Promise.race` 仅停等待者且将 signal 传入底层取消。

## 已证实事实

### 源码/离线层

- `walk-coach.mjs` 导出 `deriveHoldBudgets`、`deriveResourceBudgets`、`walkToStandPoint`；`qa-motion.mjs` 导出 `heldReadBudget`、`createQaSceneToken`、`evaluateQaMotionWindow`、`openQaWalkMotion`、`readQaMotionWindow`。
- 到站语义是“当前 stand point”，不是 NPC 中心，也不含交互/对话授权；`inReach`、朝向、目标交互提示与对话需另行验证。
- 首个触控是 `bounded-route-lead-in`，`startupProbeMagnitude` 上限 0.6、`startupProbeDistance` 上限 1m；`stickP1Verified` 在 runner 层仍恒为 false。
- `buildQaWalkRoute` 只接受 `waypoint-height-missing` 这一个 blocker，并仅在 `assumeFlatPlane=true` 且已知端点高度一致时用平坦 Y；其余 blocker 直接失败。
- `intro-entry.mjs` 只允许 `http://127.0.0.1/index.html`，构造 route 时删除 token/password/ticket/receipt/openid/authorization 等 key；不读取设备或 Unity 状态。

### 真机 run `walk-npc-seg-20261219-134734`

- 状态 `failed`，reason `walk-npc-unavailable`，cleanup `failed`；`p0Verified=true`、`routeBound=true`、`stickP1Verified=false`，对话未尝试，storyOracle 未验证。
- P0 6 条样本通过，起点样本 `(25,8.4,23.5)`；初始路线 prison 4 个 waypoint，pathLength 39.75m，`yPolicy=operator-authorized-flat-plane`。
- 8 个分段均为 1 个 DOWN/MOVE、1 次输入回显、1 次 UP、2 条 neutral；每条命令到运动样本约 1395–1673ms，UP 到 neutral 约 1406–1584ms。
- 第 1 次 `walk-off-path` 重规划成功，第 2 次在 `route-replan-requested` 后未产出 `route-replanned` 即失败；旧入口把更细异常折叠成 `walk-npc-unavailable`。
- 跑后只读观察到 `tcp:4348 -> tcp:18790` forward，归属未证明，按策略保留未删除（`forward-status.json`）。

### 离线回放（假设，非真机验证）

- 当前 0.9m 前视在 8 段回放中横向偏离最大 1.768m、均值 0.564m，2 段超过 `startRadius=1.3m`；候选长前视/短步组合最大 0.29m、均值 0.08m。
- 该结论基于“运动方向跟随指令、忽略碰撞/转向惯性与曲率”的直线运动学近似，不能替代真机回归。
- 原“UP 后停稳位移/滑行”结论已修正：run 证据中的 `stopShift` 是“运动样本 → 首条 neutral”的位移，而运动样本采集早于 UP，不能把区间全归因于 UP 后惯性；它是采样延迟期间输入仍生效与停稳位移的混合量。

### 新增离线连续仿真 `android/tools/sim-walk.mjs`

- 逐段推进模拟位置，覆盖直线、弯道、折返、近目标，可注入 `sampleDelayMs` 与单段行程上限；每段后速度归零再取下一控制样本。
- 策略只实现 `current` 与候选 `longLookahead`；长前视不改生产控制，仅用于离线比较。
- 明确记录动力学假设：段内匀速、忽略加速/刹车/转向惯性与碰撞、瞬时对齐航向、采样延迟为“命令到下次观测”而非 UP 后惯性。
- 输出 `failures` 与 `dynamicsAssumptions`，避免把运动学近似冒充真机安全或碰撞验证。

### 离线仿真结论（运动学近似，非真机验证）

- 内置场景 `straight`、`curve`、`fold`、`nearTarget`，CLI 支持 `--scenario`、`--delays`、`--variant`、`--cap`、`--fail-closed=1`。
- `failClosed=false` 是理想化上界：允许轨迹继续越过 `overThresholdM`，输出明确标为 `idealized-upper-bound`，不能据此推真实策略。
- `failClosed=true` 只是“观测时刻停止”的理想化仿真：只在每段末端观测点判断超限，途中位置不参与停止；真实 QA reader 只能等样本回来，且不含碰撞/延迟/及时 UP 等保证，因此标记为 `observed-fail-closed-idealized`，不得叫生产口径。
- `segmentTravelCapM` 通过提前结束 `duration` 实现，隐含“控制器可在行程上限时及时可靠 UP”的能力；当前慢 reader/触控链路尚未证明可实现，因此仅作理想上界，不能直接推出可执行策略。
- 每段同时记录 `trajectoryMaxDev`/`trajectoryExceeded` 作为全知传感器式的途中真实偏离参考，与“观测时刻偏离”分开；后者才影响停止，前者仅用于诊断比较。
- 折返/弯道路径改用与生产一致的有界进度窗口（`lastS-1.5` 到 `lastS+6`，横向超过 3m 即视为离线），避免全局最近投影误判到折返支路。
- `curve` 路线（`[[0,0],[12,0],[12,8]]`，cap=4m，dt=50ms，failClosed）：
  - delay 800ms：current `stopped-off-path`，max 1.326m；longLookahead `arrived`，max 0.783m（0 段超阈）。
  - delay 1200ms：current `stopped-off-path`，max 1.680m；longLookahead `arrived`，max 0.992m（0 段超阈）。
  - delay 1600ms：current `stopped-off-path`，max 1.738m；longLookahead `arrived`，max 0.147m（0 段超阈）。
- 上述“longLookahead 可到达”仍是理想化观测停止假设下的运动学结果；它只说明在假定的控制/投影条件下前视更贴线，不等价于生产可通过，也不含碰撞/舵效/及时 UP 保证。
- 参数来源：`targetSpeed/lookahead` 复用 `android/flows/walk-geometry.mjs`；长前视公式来自现有 `replay-walk-run.mjs` 的候选 `min(4, max(L, targetSpeed×1.5))`；行程上限为仿真参数，不是 `walk-coach.mjs` 生产改动。

## 风险

- `walk-coach` 当前 0.9m 前视过短，叠加约 1.4–1.6s 采样延迟与 3–6m/s 指令，单段实际行程约 1.9–5.9m，容易累计横向偏离并触发 `walk-off-path`。
- `run-error` 的旧入口会覆盖更细的 `walk-*` 异常，诊断证据可能被降级；新增 `error-evidence`/`route-replan-failed` 尚未在本次 run 中验证到完整闭环。
- `cleanup=failed` 与残留 forward 归属未解决：既不能把触控 release 未验证等同于 forward 清理失败，也不能在无法唯一归因时删除未知 forward。
- `settleDeadlineMs=1800`、多方向 P1、真实高度/楼层证明、live reach 与对话 oracle 仍未真机验证；平坦平面假设只适用于本次授权的一条路线。

## 下一步建议

- 先离线复现 `replay-walk-run.mjs` 的候选方向，评估放长前视或限制单段速度/行程，保持 neutral、回显、绑定与路径门禁不变。
- 已新增 `sim-walk.mjs` 连续仿真与测试，可继续用不同 `sampleDelayMs`/`segmentTravelCapM` 扫参，量化“减小采样延迟”和“限制单段行程”的收益；长前视仅作候选，不改 `walk-coach.mjs`。

## qa-motion 延迟构成与低延迟最小方案（只读调研）

### 当前每次 `readUnitySample` 的串行成本

- `openQaWalkMotion` 首次用 6 样本建立绑定；后续每次读调用 `readQaMotionWindow`，每个窗口都重新进入 `withQaDiag`，经历一次临时 forward 的 baseline/create/get/remove。
- 每次 `withQaDiag` 的 async 路径包括：`qa.forward.baseline`（`forward --list`）→ `qa.forward.create`（`forward tcp:0 tcp:18790`）→ 结束时 `qa.forward.remove`。
- `readQaMotionWindow` 内在同一 forward 上依次执行：
  - `verifyUnity()` 至少一次；
  - `GET /__qa/host` + `sceneAgent`；
  - `GET /__qa/status` + `projectQaStatus`；
  - `GET /__qa/ping` 取 `latestSeq`；
  - `while` 轮询 `GET /__qa/trajectory?since=...`，期间再次 `verifyUnity()`，直到收到 2 个连续新样本或 `sampleTimeoutMs` 耗尽；
  - `GET /__qa/status` 计 `afterStatusRttMs`；
  - `GET /__qa/host` 再取 `agentAfter`；
  - 最终 `verifyUnity()`。
- `readJson` 每次都 `fetch` + 读全文 + `JSON.parse`；无 keep-alive/流式复用，且每个样本窗口都重建 TCP/HTTP 连接上下文。
- 配置上界来自 `runtime-policy`：`qa.forward.create/remove/list=2000ms`、`qa.forward.held=3000ms`、`qa.sample.held=1200ms`、`qa.sample=3000ms`、`qa.http=8000ms`。

### 同账号/进程/连接绑定下可减少延迟的候选方向

- **单 run 持有独占 forward**：一次 run 只创建一次 `tcp:0 -> tcp:18790` 并在 run 生命周期内复用，消除每次读的 baseline/create/remove 三个 ADB 子进程与 TCP 建立成本；同时降低 forward 表基线/对账竞态。
- **独立流式 trajectory reader**：把 trajectory 拉取从“每次 2 样本窗口”改为持续递增流，复用同一 HTTP 客户端与连接，按 `seq` 推进；主机端只负责绑定校验、超时/取消、缓冲窗口与丢帧检测。
- **绑定快照与轨迹流分离**：host/status 只用于低频绑定校验，trajectory 高频读取不再每个样本都重复 host/status/ping 串行请求；轨迹样本自身携带 `locSeq/locId` 仍按现有合同做绑定续检。
- **减少 verifyUnity 串行化**：`verifyUnity` 可并入一个低频快照任务，或在轨迹流内按固定间隔执行，而不是每轮 poll 都阻塞等待。
- **避免把 2 样本窗口再包在每次临时 forward 中**：若必须保持短生命周期 forward，至少把 `sampleCount` 从 2 提升到一小批（如 8–16），分摊 forward 与 host/status/ping 固定成本；但会增加单窗延迟和超时风险，需要按真实设备测得。

### 最小可验证实现方案（本轮不改生产 reader）

1. 新增 `device/qa-stream-reader.mjs`（提案层）：接收 `adb/serial/expectedOpenid/verifyUnity`，创建一次独占 forward，返回 `start/readNext/close`；每步返回脱敏样本并声明 `timings`。
2. 绑定规则：start 时读 host/status/ping 建立 `sceneToken`，之后 trajectory 每样本续查 `locSeq/locId`，host/status 重查或连接代次变化即 fail-closed。
3. 取消/资源归属：内部 `AbortController` 贯穿 fetch/ADB；`close()` 幂等移除本 run 创建的 forward；创建失败只按 forward 表 diff 记录 `unverified`，不删除未知 forward。
4. 失败/断线/取消分类：`stream-timeout`、`trajectory-gap`、`binding-changed`、`reader-closed`、`forward-cleanup-unverified`、`task-cancelled`；所有错误都不产生下一份样本。
5. 测试门禁（离线 fake clock/process）：独占 forward 生命周期、复用不重建、断线时停止、取消后不再产出样本、close 幂等、清理失败不误删、seq 缺口 fail-closed、迟到样本不可改变已关闭状态。
6. 验收不与现有 reader 混淆：单测通过 ≠ 真机延迟下降；真机需另测同连接 `timings` 分布与样本新鲜度，且需当次设备/账号/场景/连接代次授权。

### 独立低延迟 reader 实现（本轮新增，未接入生产）

- 新增 `android/device/qa-stream-reader.mjs` 与 `android/device/qa-stream-reader.test.mjs`。
- 一次 run 只创建并持有一次 `tcp:0 -> tcp:18790` forward，后台持续读取 `/__qa/trajectory`；host/status 仅低频校验绑定，不再每个样本重复串行读取。
- 绑定门禁：同 `agentId`、`wireEpoch/initLoadGen/locSeq`、`realmId/realmEpoch/realmScene`、`actor/map/accountTag`；样本要求 seq 连续、`locSeq/locId` 与绑定一致、设备单调时间递增、`ageUpperMs<=maxAgeMs`。
- 绑定 schema 真值：`projectStreamStatus` 对 `wireEpoch/initLoadGen/locSeq/actor` 只接受非负安全整数且 `locSeq/actor` 为正；`realmId` 与 `realmEpoch` 依据产品源码允许显式 `null`（intro 无州），因此只要求 key 存在且值为 `string|null`（realmId）或非负整数`|null`（realmEpoch），不虚构默认值。`host.kind` 必须为 `hybrid-scene`，`hybrid.host3dWorldReady===true`，`viewport.cssW/cssH/dpr>0`，`realmScene/scene.locId` 均为 `prison`，`openid` 派生 tag 必须匹配期望账号。其余任一缺失/非法/类型不符都返回 `ok:false`（`status-unavailable` 或 `binding-incomplete`）。`realmId`/`realmEpoch` 的 key 缺失或 `undefined` 属 schema 不可证，仍 fail-closed，不会把缺失 key 当作稳定 `null`。
- 绑定验证有效窗口：`bindingVerifiedAtMs` 在每次成功 `refreshBinding` 后记录；`next` 发样前检查 `bindingRefreshInFlight` 与 `now()-bindingVerifiedAtMs<=bindingValidityMs`。窗口过期抛 `binding-unverified`；绑定刷新进行中不交付旧缓存，等待刷新结束再复核。刷新失败在 `finally` 唤醒等待者之前先 `failTerminal(error)`，避免错误尚未落地的瞬间把旧样本发出去。
- 失败分类：`arguments-invalid`、`forward-create-indeterminate/unavailable`、`scene-agent-ambiguous`、`binding-changed/incomplete`、`trajectory-gap/unavailable`、`sample-invalid/stale/timeout`、`cancelled`、`reader-closed`、`forward-cleanup-unverified`。
- 资源归属：只移除创建时明确返回 port 的 forward；创建不确定时按 diff 记录 `unverified`，不认领或删除未知 forward；close 幂等并等待 task tracker 与清理到终态；迟到帧不改变已关闭状态。
- 初始化绑定失败时仍会 `finally` 清理本次已返回 port 的 forward；清理失败以 `AggregateError` 同时上报初始化错误与清理错误，不吞掉。
- close 的 cleanup 失败会向调用方 reject，并记录 `terminalError`，不得静默吞掉。
- 新鲜度锚：保留 `statusAnchor={monoMs,receivedAtMs,rttMs}`，样本年龄 = `statusAnchor.monoMs - sample.monoMs + rttMs + (host 收到 status 后至今的 elapsed)`；`sample.monoMs > statusAnchor.monoMs` 的未来帧不会直接用 RTT 计算年龄，而是等待后续 status 锚推进到至少该样本时间；锚未推进则 fail-closed。设备/状态 mono 与样本 mono 都要求单调递增。
- 停滞锚保护：status 的 `monoMs` 未前进时不再把 `receivedAtMs` 重置为本次收到时间，而是保留原锚的收到时刻，主机流逝时间继续累积；长期重复 status 刷新不能把旧样本重新洗成新鲜，锚停滞时旧样本最终会因 `hostElapsedSinceAnchorMs` 超限而被拒绝。
- cursor 基线：启动时用 QA ping 的 `latestSeq` 建立 cursor 基线，并同步 `lastEmittedSeq=cursor`；只接收之后连续的新帧，ring buffer 中 seq 不高于 cursor 的旧帧一律忽略。该行为有高初始 seq 和环内旧帧的端到端 mock 测试。
- 并发与有界缓冲：`next` 用 `activeNext` 拒绝并发读者（`reader-busy`）；每次取缓冲前先检查 `terminalError/closed/abort`，因此绑定变化或取消后旧缓冲不会被交付。样本缓冲上限 `bufferMax`，消费者不 drain 时 fail-closed（`buffer-overflow`），不会无限增长。
- abort/listener 清理：`next` 与后台 loop 的等待都移除对应 abort listener，避免重复唤醒或泄漏；测试显式验证外部 abort 后 pending wake 不泄漏且后续 `next` 立即以 `cancelled` 失败。
- 时钟/延迟可注入：`now`（默认 `performance.now()`）与 `sleepImpl`（默认 `setTimeout`）可注入，离线测试用可控主机时钟和受控轮询，不靠真实 sleep，也不靠抬高 status `monoMs` 让旧样本“看似新鲜”。
- 仍不接入生产：以上都是独立 adapter 的离线 mock 验证；不能据此声称真实设备延迟下降、真实 QA 调用链安全或可用于 walk。
- realm 字段现场未验证：本机 `game/src/core/backend/gmAccess.ts` 与 `readDiagnosticConnectionView` 未在工作区检索到，脱敏 Android 报告也未给出完整 raw `/__qa/status` connection 载荷；本轮仅按评审提供的产品源码说明接受显式 `null`。intro 的 `realmId`/`realmEpoch` 真实 key 存在性与 null 语义尚未由现场脱敏证据证实，接入生产 intro 前必须补一次同设备同账号的原始绑定核验，未核验前不得声称已可跑 intro。
- 身份安全：只派生并记录 `sha256` 前 12 位 tag，不返回 openid/串号/原始 QA payload。
- 该 reader 未接入 `walk-coach`，也未替换 `qa-motion`；延迟节省仅通过 mock 证明“forward 与 host/status/ping 调用数量下降”，不声称真机延迟实测。

### 低延迟 reader 测试结果

- `node --test --test-timeout=10000 android/device/qa-stream-reader.test.mjs` → 21/21 pass，0 fail/skip（离线 fake clock/受控轮询）。
- `npm run test:framework`（Android）→ 57/57 pass，0 fail/skip。
- `npm run check:framework`（Android）→ 7 specs/contracts verified（offline）。
- 所有测试均以 `finally` 或显式 close 清理 reader；单个测试有全局 `--test-timeout`，不会悬挂超过 90 秒（实际定向套件约 0.13s、framework 约 0.51s）。
- 本轮针对性测试：
  - 高初始 seq + ring 旧帧：ping `latestSeq=900000`，仅交付 900001/900002，旧帧 899998–900000 忽略。
  - status 锚停滞：状态 `monoMs` 不前进，主机流逝后老样本以 `sample-stale` 拒绝。
  - 绑定变化后旧缓存：`binding-changed` 终态下 `next` 先抛错，不交付旧缓冲。
  - buffer 上限 / 并发 next / abort listener：`buffer-overflow`、`reader-busy`、外部取消后不泄漏 pending wake。
  - 未来帧：等待后续 status 锚推进后再消费，不直接用旧锚 RTT 当新鲜度。
  - close 清理失败仍向调用者 reject，初始化绑定失败仍 `finally` 清理本次 forward。
  - 绑定 schema 真值：缺 `wireEpoch/initLoadGen/locSeq`、`locSeq=0`、`wireEpoch=null`、`dpr=0`、`host.kind` 非 `hybrid-scene` 均 fail-closed。
  - 绑定验证窗口：`bindingValidityMs` 过期后 `next` 抛 `binding-unverified`。

## 已执行命令与结果

- `node --check android/tools/sim-walk.mjs android/tools/sim-walk.test.mjs android/tools/replay-walk-run.mjs` → 通过。
- `node --test android/tools/sim-walk.test.mjs android/tools/replay-walk-run.test.mjs android/flows/walk-geometry.test.mjs` → 17/17 pass，0 fail/skip。
- `node android/tools/sim-walk.mjs --scenario=curve --delays=800,1200,1600 --variant=current --cap=4 --fail-closed=1` → current 在三个延迟均 `stopped-off-path`（观测停止口径，仍为理想化）。
- `node android/tools/sim-walk.mjs --scenario=curve --delays=800,1200,1600 --variant=longLookahead --cap=4 --fail-closed=1` → longLookahead 在三个延迟均 `arrived`（仍为理想化观测停止假设）。
- 核对旧入口的 `walk-npc-unavailable` 折叠位置，确认 `run-error` 与 `route-replan-failed` 是否能在真实失败路径保留具体 `walk-*` 原因。
- 在确认无并行占用、能唯一归因后再决定残留 forward 的清理；否则继续保留并记录未验证。
- 真机验证需重新按当次授权确认设备/账号/场景/连接代次，先做单段 lead-in 回显，再评估多方向 P1；不据此轮调研自动发起移动或 TP。

## 证据清单

- run 结果：`android/.reports/runs/walk-npc-seg-20261219-134734/result.json`
- 摘要：`android/.reports/runs/walk-npc-seg-20261219-134734/result-summary.json`
- 事件：`android/.reports/runs/walk-npc-seg-20261219-134734/walk-events.jsonl`
- 离线回放：`android/.reports/runs/walk-npc-seg-20261219-134734/replay-analysis.json`
- forward 状态：`android/.reports/runs/walk-npc-seg-20261219-134734/forward-status.json`



