# Android 运动探针与 walk-coach

本文记录当前 Android Unity QA 轨迹、NPC 路线跟随链路、实机入口和验收边界。PC `test/` 与产品仓库均只读；Android 测试以 `android/` 的实现和同次真机 run 为准。

## 运行时链路

```text
ADB 唯一设备、Unity Activity 与 QA provider
            ↓
只读 QA P0：账号/连接/agent/角色绑定 + 6 条新鲜轨迹
            ↓
实时 NPC stand/path + 前后连接绑定
            ↓
路线投影 / look-ahead / 速度控制
            ↓
scrcpy 3.3.4 单指 DOWN/MOVE/UP（摇杆）
            ↓
QA 读回方向轴、位置、速度与设备单调时间
            ↓
站位范围 + 松手 neutral 稳定样本 + 同连接 NPC live reach
```

脚本模拟的是 Android 屏幕触控手柄：scrcpy 协议将单指送到游戏摇杆热区，人物仍按产品正常移动逻辑响应。脚本不会用 API 改人物坐标、调用 GM 或传送。ADB socket 写成功只证明触控消息发出；是否真正移动由游戏 QA 输入轴和位置轨迹确认。

### 快速理解：像人在看导航开摇杆

整个循环类似“导航给路线，人看当前位置，手推摇杆，系统确认人物确实走了”：

1. 先确认读到的是哪台手机、哪个 Unity 场景、哪个账号和角色，再拿一小段新轨迹作当前位置基线。
2. 直接问当前游戏：“经纪人现在在哪、建议站哪里、从人物当前位置到站位有哪些 waypoint？”因此目标坐标不是旧文档里的固定值。
3. 观察人物落在折线路径的哪里，瞄准前方一点而不是一口气冲向终点；离终点越近就逐渐减速。
4. 把期望的世界方向按当前移动镜头朝向转换成摇杆“左/右、前/后”。Android 触点移动的是摇杆，不是直接移动人物坐标。
5. 发触控后马上回读游戏 QA：摇杆轴有没有出现、轴方向是否符合命令、人物坐标是否前进。没有同方向反馈就松手退出。
6. 到站后抬手，再用新样本确认摇杆已回中、人物速度下降、位置仍在站位范围。
7. 最后再次询问当前连接的 NPC 是否真的可交互。显示路线或曾经发出触控都不能替代这一读回。

其中，“遥感”指远程读状态与控制触摸输入；Unity QA reader 提供传感信息，scrcpy 触控层提供控制输入，walk-coach 负责闭环计算与停止条件。

## 每阶段读取的信息

| 阶段 | 查询的信息 | 用途与阻断条件 |
|---|---|---|
| 设备与会话 | `adb devices`、前台 `HybridUnityActivity`、QA providers、账号匹配结果、QA agent、`wireEpoch/initLoadGen/locSeq`、scene、actor | 确保只控制本机唯一设备及当前 Unity 会话。设备失联、账号/场景/actor/连接代次变化立即停止。test 环境须由本机同次 handoff 验证，不能由包名推断。 |
| P0 轨迹 | `GET /__qa/host`、`status`、`ping`、`trajectory`；`seq/monoMs/locSeq/locId`、XYZ、`vx/vz/speed2d`、`camYaw`、`charYaw`、`stickX/stickY` | 要求连续 6 条当前 actor 的新样本，字段有效、序号和设备单调时间前进、样本年龄上界不超过 240ms、轨迹绑定当前 scene 和连接。当前实现把弧度 `camYaw` 转成 walk geometry 使用的角度；另将轨迹 `charYaw` 转为 `actorYaw` 度，缺字段时保留为 null，不以镜头 yaw 伪造身体朝向。 |
| NPC route | `GET /__qa/stand?id=tattooist`、`GET /__qa/path?x=…&y=…&z=…`；NPC/目标坐标、操作半径、最近操作点、候选 stand、`faceYaw`、路径起终点/waypoints/pathLength、`tpCheck.canInteract` | stand/path 前后再次核对 status 与 agent；路线只能绑定本次 player 起点、scene、actor 和连接。当前 `/__qa/path` waypoints 为 XZ，Y 返回 null 时必须显式报告高度假设；它不是三维净空证明。 |
| 每次控制循环 | 新鲜 player XYZ/yaw/速度、摇杆已回显轴、当前 route progress/remaining/off-path 距离 | 把人物投影到相应路线段，结合前视点、look-ahead 和限速计算下一次摇杆向量；记录指令与下一条观测样本。800ms 设备单调时间内没有同向输入回显时立刻松手并失败。卡住计时用设备轨迹的 `monoMs`，不以 adb 往返等待时间误判。 |
| 到站与释放 | stand 的到达半径及楼层容差、UP 后递增的 seq/time、neutral 摇杆轴、低速、位置是否仍在范围 | 需要至少两条全新样本确认轴归中、速度低于 0.22m/s 且仍在站位内。随后重新读取同连接目标的 `canInteractNow`。站位、live reach、对话是不同结果；route-only 不点对话。 |

`device/qa-motion.mjs` 负责 QA 轨迹与 walk sample adapter；`device/qa-navigation.mjs` 负责同连接 stand/path 读取和绑定；`flows/walk-geometry.mjs` 负责 route projection/look-ahead/speed profile；`flows/walk-coach.mjs` 负责闭环与 fail-safe release；`device/walk-touch.mjs` 负责 scrcpy 触控资源及 UP；`scripts/walk-npc.mjs` 负责 run、lease、阶段摘要和可选 route-only 范围。

## 当前真机入口与参数

运行脚本为 `node android/scripts/walk-npc.mjs`。必须提供唯一授权设备、Android 专属账号/独占声明、test handoff 验证声明、本地 scrcpy 3.3.4 server、目标 QA 包、唯一 `RN_ANDROID_RUN_ID`、真实设备物理显示尺寸，以及本机校准的摇杆坐标/半径。

只走到经纪人并读回 live reach 时设置 `RN_ANDROID_WALK_ROUTE_ONLY=1`。这不打开对话。路径 waypoint 缺高度的当前场景，只有显式获准后才能给这一次路线提供平面高度假设；不能把假设写成产品路径含高度，也不能推广到其他路线或场景。

本机执行目录是 Android 模块 `.reports/runs/<runId>/`，最近成功 run 为 `walk-coach-broker-probe-20261218-01`。有用证据：

- [结构化结果](../.reports/runs/walk-coach-broker-probe-20261218-01/result.json)
- [业务摘要](../.reports/runs/walk-coach-broker-probe-20261218-01/result-summary.json)
- [逐次触控与轨迹读回](../.reports/runs/walk-coach-broker-probe-20261218-01/walk-events.jsonl)
- [独立只读 P0](../.reports/runs/walk-p0-after-reauth-20261218-01/result.json)
- [当前 live NPC 路线候选](../.reports/runs/walk-route-current-20261218-01/route.json)

成功 run 的关键实测数据：P0 为 6 条新鲜样本、年龄上界 22ms；第一次低幅度 route lead-in 在 732ms 得到同方向 QA 输入，期间人物位移 0.864m；随后记录 14 组输入后运动样本；到站后 2 条新样本确认摇杆 neutral 和速度回落；同连接 target `canInteractNow=reachable`；forward/lease 清理通过。该 run 的 `stickP1Verified=false`：它只验证了寻路过程中所需方向的输入闭环，不是独立的前、侧两个方向完整校准。

## 真实移动与风险边界

本次路线长约 39.75m，`__qa/path` 的两个中间 waypoints 没有 Y。路径适配器通过检查后，仅在用户授权平面假设、已知起终点高度相近时生成 route points。NPC 最近操作点与实体碰撞网格由当前 QA 接口提供，但 Y 缺失意味着沿途楼层/台阶仍未经完整核实。

第一次 lead-in 最大摇杆幅度 0.35，成功观察到输入后才按 PC 几何算法继续。`fullStickMps=4.25` 仍是当前 route controller 参数，完整、多方向速度映射标定没有完成；此次到站仅证明这条当前路线在本机这次连接上完成。不能将其推广为其他手机、分辨率、摇杆布局或场景的安全证明。

`/__qa/trajectory` 的 `camYaw` 是摇杆移动方向使用的镜头 yaw（弧度）；输入控制反变换和 walk geometry 分别明确处理单位与坐标约定。产品 `qaReadonlyDiag.ts` 缺少明确相机角时会回退角色 yaw，不能只凭字段名证明镜头来源，真机校准要看触控前后的实际字段响应。`charYaw` 单独表示身体朝向，角色跟着镜头转向须另验。

## NPC 面向与交互

到站以后单独计算目标相对方位并核对 camera yaw、actor yaw；必要时用手机右半屏的已校准真实短拖转镜，若角色身体仍未跟上才评估短方向输入兜底。结束时要重新读 NPC/交互目标、同连接 live reach、目标归属的 HUD interaction menu 与释放证据。`canInteractNow=true` 本身不等同面向、目标提示出现、对话打开或剧情状态推进。

PC `faceTarget` 会直接写 `view.yaw/player.yaw`，这是 PC 页面能力，不适用于 Android 只读 QA 桥。移动端实施、角度计算公式和触控校准步骤见 [Android NPC 面向方案](Android%20NPC面对面方案.md)。本次寻路没有点击经纪人，也没有验证剧情 oracle。

## 历史记录说明

- `walk-real-device-20261217-check` 与 `walk-p0-unitypid-20261217` 使用旧 `RnQaWalkV1` logcat reader；它们的 `motion-fresh-frame-timeout` 是旧采集链超时，不代表现在的 `__qa/trajectory` 无法读取。
- `walk-coach-npc-20261218-01` 是首个连续走位失败 run。旧记录没写全触控后运动样本，且卡住计时使用 host clock；现代码已增加每次输入后的 QA 读回、低幅首段输入门禁、设备单调时钟 stuck 判定和更准确的失败清理摘要。
- PC 与 Android 离线测试只验证各自代码合同，不替代这次成功 run 的实时设备证据。成功 run 的完整记录为本节链接的 `walk-coach-broker-probe-20261218-01`。
