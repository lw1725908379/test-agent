# Unity 只读诊断交付契约

运动遥测已有可审阅的 [客户端补丁](../product/walk-motion-export.patch)。它覆盖当前客户端的角色、位置、速度和移动基准 yaw，附账号匹配、连接代次与单调时间。剧情字段及真机验证见 [Android 探针与 walk-coach 接入](Android探针与walk-coach接入.md)。

2026-12-17：ADB 重新确认唯一授权设备 V2408A，前台为 HybridUnityActivity。已安装包尚无已验证的 Unity 状态读取入口。本轮只查源码及前台，未触控、截图、重置或另开游戏会话。

建议交付 test 专用 Hybrid 诊断包，从当前 Unity 客户端已认证连接的同步层导出白名单快照。若提供后台接口，则在运行中的场景宿主读取同一座位的实时状态，并提供与手机当前连接对应的非凭据标记。接口只读，不开场、不占座、不刷新登录、不接受游戏命令。两种方案选其一即可。

2026-12-17 后续：测试仓库已准备 [合并诊断补丁](../product/combined-diagnostics-export.patch)，将已有 walk 和序章状态一起交付评审，避免两份补丁修改同一代码时冲突；只有序章时可看 [独立剧情补丁](../product/story-state-export.patch)。构建开关为 `VITE_RN_QA_WALK=1` 与 `VITE_RN_QA_STORY=1`，原生出口要求 debuggable 且上游为 test。补丁仅在测试仓库，尚未应用、打包或安装，Java 编译和真机语义尚未验收。使用 `node android/tools/typecheck-product-proposal.cjs D:/codes/redname combined` 可复核当前暂存文件的 TypeScript 基线；产品需自行核对提交版本、完整 Android 构建与防误开放边界。

剧情读取器还将 `tattooist`、`prison_spit`、`exit_e` 的 live 结果限制为 `reachable` / `blocked` / `missing` / `unavailable`：客户端调用 `loc.getInter` 和 `loc.inReach(loc.player, target)`，后者使用与 PC `interactionBlock(player,it,false,true)` 相同的产品判断。`missing` 和 `unavailable` 不能当可达。读取器保留发包时刻与私有 You 接收时刻，要求从读取开始后收到新心跳；私有内容只有变化时才重新接收。为 ROW-043～046，合并补丁另输出角色 yaw 和落地、蹲伏、游泳、乘车状态；它们不同于移动镜头 yaw，且还须单独提供当前场景安全净空、摇杆标定和可验证的截图脱敏。

| 字段 | 来源或要求 |
|---|---|
| 环境、账号匹配、realm/epoch、场景实例、连接代次 | 从当前连接绑定获得。校验实际环境为 test；报告仅保留匹配结果和不含账号的关联标记，严禁输出登录凭据。后台不能仅凭账号占座确定手机归属。 |
| loc | 以当前已应用的场景初始化/切换状态为准，注明切换中；区分监狱、旅馆与后端场景类别。 |
| stats | 当前连接收到的私有 You.player.stats，只导出本用例所需的 kol、prison_spit、prison_escaped；字典缺键如何解释须按协议明确，不能用缺失快照补零。 |
| guide.done | 同一 You 快照的白名单引导字段。 |
| 新鲜度 | 每次读取返回采样时刻、连接状态、场景代次、已应用的场景与 You 的序号和接收时间。断线、切换中或尚无匹配快照时返回不可判定。You 按变化推送，稳定字段无需每次读取产生新序号；动作后等待对应变化，不把读取时间当同步时间。 |
| 移动反馈 | 为复用 PC walk-coach，另提供本角色 XYZ、平面速度、镜头朝向、位置样本时间和坐标语义。先复用路径投影、Pure Pursuit、速度剖面及卡住恢复，再用实机校准摇杆和镜头；PC 键鼠与历史路线不是手机动作证据。 |

源码证据：客户端 `game/src/net/protocol.ts:513` 定义私有 You；`host.ts:3931` 按座位构建并比对变更；`client.ts:1330` 应用 player/guide，并按 ch 绑定本角色，初始加载可能先排队角色绑定。You 没有独立 loc 或通用采样序号，profileVersion 不能用作剧情刷新游标。已有 SceneTrace 不采集私有 You。后台权威仓库为 `D:/codes/redname-server`；其 `proto/redname/gamesvr/gamesvr.proto` 没有独立的本座实时只读 RPC。profile.inspect、economy 和 locate_player 均不足以满足本契约。

验收：在同一个 Unity 连接里读出已同步的起点，再用真实触控执行剧情。每步比较同一次 run、同一连接内的动作前后样本；切换到 motel 后核对新场景和同一角色。当前仍是 oracle-invalid，五步没有执行，触控送达及截图脱敏未验证。建议诊断包提供可验证的证据采集模式，避免账号水印进入任何落盘图片。
