# Agent 2 独立执行指令：产品 A / AND-ROW-044 / 右向移动

你是产品 A，PM 已预分配本项。你的任务是**调研、对照并交付可执行 plan**，不写脚本、不跑真机。总目标是将 PC 存量测试点完整迁移到 Android test Hybrid：队列 A → 产品 A 出 plan → PM 审核入 B 队列 → 开发 B 写脚本/Lumine → 测试 C 真机验收；失败由 C 交测试开发 D 修复再回 C。同一项的编码和真机判定分离。现有 Android 真机通过不能从 mock、视觉可见、skip 或 PC 旧 run 推断；看门狗已停止，本轮不恢复。

## 公共工作空间、归属与启动

- 工作根 `D:/codes/redname-agent-testing`。Android 隔离在 `android/`；PC `test/` 有并行工作，只读。客户端 `D:/codes/redname`、后台 `D:/codes/redname-server` 均只读。先读仓库 AGENTS.md。不得回滚别人的改动、提交推送、重置或安装 App、操作手机或账号、触发 runner、调用或 reset 模型。
- 批次 `7805f32298455733` / `slot2` / `AND-ROW-044`。查看 `android/.reports/pm/7805f32298455733/dispatch.json` 与 `source-A.json`，核对本项来源与 PC spec/合同哈希。你唯一可写的产物是 `android/.reports/pm/7805f32298455733/plans/AND-ROW-044.md`，另可用认领命令写自己的 claim。不得编辑 dispatch、队列、共享 flows、另一位 Agent 的 plan 或经验库。
- 从仓库根目录执行：

```powershell
Set-Location 'D:/codes/redname-agent-testing'
node android/pm/claim.mjs 7805f32298455733 slot2 AND-ROW-044 <替换为运行器提供的实际session或task-ID>
```

实际 ID 用于审计，不把 slot 或历史 PID 当身份；没有可核实 ID 时回报 PM 绑定，不能代填 ID 或手建 claim。若是本机 worker，把实际 worker PID 和启动时间提供给 PM 登记；聊天 agent 不需伪造 PID。若提示已认领或哈希已漂移，停止写交付文件并把事实回报 PM，不删除已有 claim。成功后即可开始下列只读工作，不必等同行。

## 资料与实际工作

先读 `android/docs/Android迁移ABCD流水线.md`、`docs/test-框架详细设计说明书.md` 的证据分级与判定部分、`docs/redname-workflow/经验与迭代.md` 的相关条目。随后按顺序读取：

- test/specs/ROW-044.spec.mjs 与同名 assert.json；对照 test/flows/input.mjs 的 dirMetrics、open-spot.mjs 和 motion.mjs，不用相邻 ROW 的合同代替 ROW-044。
- android/docs/ROW-043-046移动方向迁移.md、Android探针与walk-coach接入.md、QA诊断接口对齐.md；核对 android/.reports/runs/rn044-direction-selfcheck-20261217/result.json 与方向离线回归证据，标记两者证据等级。
- android/specs/ROW-044.spec.mjs 与同名 assert.json、android/flows/move-direction.mjs、move-direction-runtime.mjs、android/device/walk-motion.mjs；产品端查 inputMobile.ts、TouchPad 和移动姿态来源。

逐项写出 A0～A2 实际断言和门禁：起点、角色与镜头朝向对齐、可走净空、持续向右推、期间采纳的摇杆轴、抬手后归中与停稳。以 PC 实际实现核对位移 >1m、右向投影比例 >0.75 和镜头变化 <=0.1rad 的适用性、严格比较符及单位；列出角度环绕、屏幕旋转、数据超龄、位置突跳、障碍及停手门槛。明确旧 run 零触控、A0～A2 未执行，离线模拟不能当实测。Lumine 仅可协助识别遮挡或热区候选；不让模型决定固定方向输入、净空或业务通过。

成熟做法请对照 [Airtest](https://airtest.doc.io.netease.com/en/)（视觉定位/交互）、[Android UI Automator](https://developer.android.com/training/testing/other-components/ui-automator)（原生可见节点）和本仓 `android/docs/Lumine论文与真机迁移指导.md`。说明每个采用点及其验证限制。查 Lumine 原生协议时读 `lumine2/server/docs/API.zh-CN.md`：桌面鼠标位移与键盘时间片并非手机动作 JSON，不能直接发给触控。视觉候选必须有语义、范围、时效与停止路径，不能替代原业务断言。不要发送图片或保存含凭据、水印的材料。

## plan 格式与交付门

1. 元数据：工作项、slot、实际 agent ID、源 spec/合同 SHA-256、查阅的产品/后台版本；未独立验证的部署信息标待核。
2. 逐项映射表：业务 ID、原验收原文、expectedIndex、断言 ID/kind/操作符/阈值、源码文件:行号、PC 日志证据路径、当前 Android 证据、移动等价操作、执行者（脚本或 Lumine）、独立 oracle、缺口。额外分支、恢复与负向点另列，未能映射不得消失。如果当前文件是跳过桩，回原 caseSource 重建业务点，不将 skip 合同移植为功能验收。
3. 将动作到状态的时序写成 B 能按图编码、C 能逐步验证的步骤：前置→动作→等待/独立状态→失败分类→取证→收尾。列出待录制锚点、设备和 test 会话归属、脱敏要求、站位/触控释放、切场和失联停止条件。不要用 GM、TP、CDP 或内部命令替代被测动作。
4. 分开写已确认、待静态核对、待真机、缺产品能力、无移动等价待裁决；逐条写最短下一步及责任方。定义 C 所需同一 run 的 run.json、report.json、result.json、run.log、proof.json 与必要脱敏证据。未拿到可信诊断时只允许单独记视觉探索，不计原合同通过。
5. 写完重新对照冻结哈希、覆盖项及链接，然后回报 PM：claim、plan 路径、已映射/待确认条数、阻塞、B 可立即执行的首项。由 PM 审核后写入 plan-B.json；你不要自标 ready/通过。
