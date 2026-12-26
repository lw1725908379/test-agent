# Unity 寻路迁移：接口与分阶段验收

目标：复用 PC walk-coach 的路径几何和速度曲线，在 Android Hybrid 内的当前 Unity 会话中，以系统连续触控驱动角色，到达同会话经纪人的可交互站位。每关独立记录 run ID、输入、状态、退出原因与本次资源清理；不得将历史 smoke 或离线结果写成真机通过。

## 接口分层

| 接口 | 现有实现 | 合同和缺口 |
|---|---|---|
| 设备与会话 | `bindWalkDevice`、`qa-diag.mjs` | 唯一授权设备、Unity 前台和 PID；test、专用账号、PC 身份隔离及连接代次必须实际核验。仅清理本次 forward。 |
| QA 轨迹 reader | 旧 `walk-motion.mjs` 读 `RnQaWalkV1`；新 QA 提供 status/trajectory | 尚未接入。需要 status 与轨迹同文档、同连接、同 actor 与时间源绑定，字段缺失失败关闭。`qa-walk-contract.mjs` 是离线候选合同，尚不是 reader。 |
| 路径与目标 | QA stand/path；PC 录制路线 | 消费当前 scene 的三维安全路径、起点、净空、楼层和 live reach；历史候选 path 的 Y 为 null，不可直接当安全路线。 |
| 几何控制器 | `walk-geometry.mjs` | 复用 XZ 投影、前视和速度曲线；弧度转角度和世界/摇杆方向需明确且实机校准。 |
| 连续触控 | `walk-touch.mjs` | scrcpy 单指 DOWN/MOVE/UP；校验屏幕几何、热区、指令实际送达，异常立即抬手并核对回中。 |
| 结果和剧情 oracle | `walk-coach.mjs`、story diagnostics | 同次 run 验证进展、位置、释放、停稳和 live reach；剧情字段由当前 Unity 连接读取，单独判定。 |

## 关卡

1. **G0 设备与身份**：唯一设备、Unity Activity/PID、QA provider、test、专用账号与 PC 隔离、无并发操作者；缺项即停。2026-12-18 复核确认设备、providers、Unity PID 和 Android 身份匹配；短暂恢复壳后当前 test 与 `/me` 核验通过，session 为 `reused`。本机没有并行 PC 账号；无其他操作者来自操作者声明，本机 lease 不提供跨主机证明。
2. **G1 只读 reader 离线合同**：固定接口验证字段、代次、actor、账号、显示尺寸、严格递增、缺帧、失联和新鲜度，弧度转角度。新增 `device/qa-walk-contract.mjs` 为纯校验候选，六项离线测试通过；不接触设备、不声明 P0。候选要求的 documentGeneration 尚未由现有接口证明，不得伪造或用 host 生成的随机标识冒充。
3. **G2 真机 P0**：实现并接入 QA reader；状态前后夹取与 trajectory 需证明同一文档与连接。2026-12-18 只读实测读取 512 条字段完整、递增、无丢帧且与当前场景/`locSeq` 一致的样本；账号、角色和连接代次稳定。但 status 缺有明确语义的 `documentGeneration`，年龄上界估算 244ms、超过 240ms 门槛，故 P0 阻断。`sessionId` 前后一致尚不能代替文档代次证明。新 `monoMs` 是 WebView `performance.now`，不是 `/proc/uptime`；需确认共同时间基准、延时上界及页面重建检测。证据见 [walk 条件确认记录](Android探针与walk-coach接入.md#2026-12-18-真机-walk-条件确认实验)。
4. **G3 真机 P1**：安全净空、同一会话和显示几何下先短推前，再侧推，分别核对实际游戏输入、两非共线世界位移、方向/速度以及抬手回中停稳。每步异常即时释放，不盲重试；历史 300ms 单方向 smoke 不算通过。
5. **G4 路线与目标**：确认当前剧情起点、当前 live 目标与交互范围，准备当前场景的逐点 XYZ 路线，核实楼层和净空。不得把 Y 缺失的 path 补成猜测高度，也不把 PC 旧路线视为真机证据。
6. **G5 真机 P2**：从不可交互起点持续走到站位，记录每段轨迹、输入、进度与异常；松手后连续新样本证明回中和停稳，并独立读取同连接 live reach。触控失败、断线、卡住或未验证释放均失败，不自动恢复、GM 或 TP。
7. **G6 序章业务**：在走位通过后独立执行交互，前后核对当前连接的 loc、kol、stats 和 guide.done，单独验证对话与业务结果。

## 验证与当前边界

运行 `node --test android/device/qa-walk-contract.test.mjs android/device/qa-diag.test.mjs android/flows/walk-geometry.test.mjs android/flows/walk-coach.test.mjs`。离线测试不证明诊断源可信，也不证明实机路径安全。真实运行只允许在 G0 及相关关卡通过后升级动作范围。

## 2026-12-18 intro 稳定性复核

对照 PC `test/flows/start.mjs` 的运行态与稳定窗口：单次 `route.view`、Activity 或 HTTP 200 不代表场景已就绪；PC 历史上曾出现服务端 active 但客户端 loading 持续数十秒。Android `scripts/intro-standalone.mjs` 现在支持 Unity 前台复用，调用 `flows/intro-readiness.mjs`，要求同账号、场景、连接与角色代次保持一致、状态时间递增并连续稳定至少 1.2 秒；保留 120 秒上限、只读轮询和逐步 `run.jsonl`/`result.json`，不自动 reset、GM、重登或触控。`intro-ready-20261218-02` 在既有 Unity 会话只读验证通过（3 次采样、约 2.4 秒稳定），见 `android/.reports/intro-ready-20261218-02/`；这不是从壳完整重新入场或新账号建角的真机验证，也不证明剧情 oracle、轨迹 P0 或寻路。

PC 的卡加载重连、离场与自动恢复会改变场景或会话，不直接用于当前 Android intro；加载超时只记录原因并停止。当前入口仅支持已有有效会话及已有昵称，不提供全新账号建角，也不提供 token 过期后的自动恢复；跨机器占用仍依赖操作者声明，本机 lease 不能作为分布式锁。Unity 侧缺 test origin 的同连接直接证明，本次读取此前壳验证的身份基线并核对 Unity 账号与连接，但不能把本次独立 Unity 检查提升为完整环境证明。

## 2026-12-18 烙印经纪人实时路径试验

新增 `device/qa-navigation.mjs`，只读读取同一 Unity 会话的 status、`stand(tattooist)`、`path(stand XYZ)`、status；当前实机验证账号、prison 场景、角色与 wire/init/location 代次前后一致。QA 返回目标坐标、站位 `(64, 8.4, 17.95)` 和约 39.75m 的可达候选路径，但两个实际 route waypoint 的 Y 都为空。适配器据此阻止 route 使用，不把 NPC 中心、目标坐标或旧路线补成猜测高度。

该结果证明当前 QA 数据可以动态解析 NPC 和计算候选 path；不证明路线三维安全，也不允许走位。P0 尚缺可核验的 document generation，年龄上界估算超过 240ms；P1 多方向摇杆校准未做。没有发送摇杆。证据：[NPC route plan](../.reports/runs/npc-path-adapter-20261218-02/npc-plan.json)。离线 walk adapter/几何/控制回归 32 项通过。
