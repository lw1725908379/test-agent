# Android NPC 面向：PC 经验与真机方案

## 现状与证据

2026-12-18 `walk-coach-broker-probe-20261218-01` 已用真实摇杆沿 QA 路线到达烙印经纪人站位，松手后连续两条新轨迹 neutral，QA 同连接 live reach 为 reachable；未点击对话。[run 摘要](../.reports/runs/walk-coach-broker-probe-20261218-01/result-summary.json) 和 [walk 事件](../.reports/runs/walk-coach-broker-probe-20261218-01/walk-events.jsonl)。此后设备电量耗尽，本次面向调研没有触控或执行真机朝向验证。寻路过程和需要查询的信息另见[运动探针与 walk-coach 接入](Android探针与walk-coach接入.md)。

成功 run 脚本已保存在 `android/`：`flows/walk-geometry.mjs`、`flows/walk-coach.mjs`、`flows/qa-walk-run.mjs`、`device/qa-motion.mjs`、`device/qa-navigation.mjs`、`device/walk-touch.mjs` 及 `scripts/walk-npc.mjs`。最近静态哈希（SHA-256）：

| 文件 | SHA-256 |
|---|---|
| `flows/walk-coach.mjs` | `bd810d5cbc47163991f20fbae7f5eb442c26b381347be7631ef597f5b27e58f9` |
| `flows/qa-walk-run.mjs` | `80fe1bff0a57be9741313a5cfeadeb81a872329fc29412b67606e818c6a7db7d` |
| `scripts/walk-npc.mjs` | `230367c9559e0b73d89e9a9dd97d609527dddad434d4af6bed072320e942662b` |

本地执行配置使用 Android 专属账号/租约、唯一设备、QA 包和唯一 run ID；调用 `node android/scripts/walk-npc.mjs`，设置 `RN_ANDROID_WALK_ROUTE_ONLY=1` 时只走位并回读目标 live reach，不点对话。具体 ADB、账号独占声明、显示尺寸、摇杆坐标、scrcpy 3.3.4 与平面假设由本机配置提供；该入口当前有环境声明和已授权平面假设，尚不具备自动发现和跨设备校准，不能当作完全无人值守的统一 runner。

## PC 成熟做法

`test/flows/stand.mjs` 的 `faceTarget()` 根据当前角色与目标 XZ 计算 `atan2(target.x-player.x, target.z-player.z)`，等待后重新读取镜头 yaw、角色 yaw 和角误差；其 `faceWithPrompt()` 以目标专属 prompt/菜单作最终判据，先采用真实鼠标反馈闭环，无法工作时才用 PC 页面可写的 view yaw 兜底。PC `tools/recorder/lumine2/interact-walk.mjs` 使用方向键带反馈转镜，必要时补一次短前进使身体跟随；角度闭环与 prompt 是分开的证据。

这些行为中，计算、短角差、动态重读和目标专属菜单判据可移植；PC 的页面状态直写、键盘和鼠标不能直接视作 Android 真触控。本次不会改动 PC runner、PC 会话或产品源码。

## Android 能力和角度语义

- QA `/__qa/trajectory` 源码输出 `camYaw`（移动基准镜头 yaw，弧度）、`charYaw`（角色身体 yaw，弧度）、XYZ、速度、序号、设备单调时间和摇杆轴。`device/qa-motion.mjs` 先前只暴露 `cameraYaw`；现新增 `actorYaw`，单位明确为角度，缺失时为 `null`，不以镜头 yaw 填补。
- QA `/__qa/stand?id=tattooist` 返回目标坐标、nearestPoint、站位 `faceYaw`、`tpCheck.canInteract`、`inHudMenu` 和目标菜单选项。站位 `faceYaw` 是从候选站位算出，当前位置偏离站位后应重新从当前角色坐标与当前目标最近有效点计算。目标点不清楚时使用目标中心作为候选，最终以目标专属 HUD 菜单和身体朝向回读确认。
- 产品 `location.ts::faceInteractYaw()` 使用最近操作面并计算 `atan2(dx,dz)`。`interactionBlockReason()` 用距离、遮挡、楼层及操作面等判断可达；可达不代表身体或镜头朝向正确。产品 `inputMobile.ts` 将右半屏拖动转换成镜头 yaw；常规 `steerBody()` 使角色身体趋于镜头方向，但停止状态下是否立刻转身要通过当前 APK 实测。
- 产品 `qaReadonlyDiag.ts::resolveCam()` 在实际相机不可读时回退角色 yaw，现有返回不标注来源；因此第一次右半屏真实短拖和回读必须证实 `camYaw` 确实随镜头变化，不能仅凭字段名认定。若观测不到可靠相机与身体区分，返回 oracle-invalid，不写状态冒充面向。

历史到站轨迹最后位置约 `(64.169, 8.4, 18.119)`、镜头 yaw 约 1.5708rad；用当时目标中心 `(64, 8.5, 17)` 粗算方向约 -2.992rad，镜头最短差约 +1.721rad，距离约 1.13m。此值只说明该时刻需要核验朝向；最近操作面、人物 yaw 和当前实际会话尚未读取，不能作为当前设备动作参数。

## 建议闭环

1. 保持串行和现有账号绑定，核验设备前台、QA connection/agent/actor/scene 与当前 test 证据；读取新鲜同会话轨迹，确认摇杆 neutral、速度回落、NPC 存在且仍 live reachable。`canInteract=true` 不能代替面向。
2. 读取目标最近操作面/中心，计算 `desiredYaw=atan2(dx,dz)`，误差使用 `atan2(sin(desired-current),cos(desired-current))`，避免跨 ±π 走长路。`flows/face-geometry.mjs` 已实现纯计算；镜头容差默认 0.08rad、身体容差默认 0.2rad 是参考 PC 的候选值，不是已验收的 Android 产品阈值。
3. 在右半屏经确认的空白区做一次小幅水平真实拖动，抬手后重新读取同一连接的新鲜 `camYaw`；用实际 `Δyaw/Δpixel` 确认左右符号和增益。产品视角灵敏度、速度加速、视野 FOV、DPR 与玩家配置会改变增益，所以只以实测增益计算下一次有上限的拖动，不把源码常数当真机校准。每次短拖后重算目标和误差，限制步数、位移与总时间，切场或无有效反馈就停止。
4. 镜头到位后读取 `charYaw`；若身体未对齐，先等待产品状态稳定。仍不对齐时可考虑一次短前向摇杆作为方向兜底，但必须验证目标可达、位移上限、输入回显和松手；如产品并不在该状态下让身体跟随镜头，应停止并定位原因，不能无限前进或越过 NPC。
5. 结束时分别报告 camera/actor 的角差、当前位置、NPC live reach、目标 `inHudMenu`/可用选项和触控释放。面向成功至少需要当前 actor 朝向达容差；如果产品目标提示是交互验收条件，还须对应 `inter:tattooist` 的目标菜单。菜单出现不等于已打开对话，且 NPC 自身朝向缺失时不能声称双向对视。

## 本次实现与验证

新增 `flows/face-geometry.mjs`：分离镜头/身体判定、目标太近检查、±π 角差和以实测 `Δyaw/Δpixel` 推导限幅拖动。`device/qa-motion.mjs` 将同一新鲜轨迹的 `charYaw` 转为 `actorYaw` 并保留缺失态。执行 `node --test flows/face-geometry.test.mjs device/qa-motion.test.mjs device/qa-navigation.test.mjs flows/walk-geometry.test.mjs flows/qa-walk-run.test.mjs`，18 项通过；这些仅为离线测试。Android 右半屏触控坐标、方向增益、身体跟随及菜单可观察性尚待手机充电后验证。
