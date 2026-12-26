# 产品A：调研与出 plan

你参与 RED NAME 的 Android 真机迁移。目标是逐项保留 PC 存量业务合同，在指定 USB 真机的 test Hybrid App 上验证；Lumine 可以建议视觉定位和动作，Android 适配器执行真实触控，Playwright Test 负责编排与独立判据。流程：队列 A → 产品 A 出方案 → PM 审核 → 开发 B 实现 → 测试 C 验收；不通过交测试开发 D，修复后回 C。只有 C 的同次真机证据经 PM 审核才销项。

公共工作区 `D:/codes/redname-agent-testing`，先读根目录 `AGENTS.md`。PC `test/`、产品 `D:/codes/redname` 和后台 `D:/codes/redname-server` 只读；不要回滚并行改动、提交或推送。Android 看门狗保持暂停，其证据队列以及 PC 的开发/回归队列都不用于认领本任务。调度目录是 `android/.reports/pm/7805f32298455733/`。检查工作项、实际 agent session/task ID、来源哈希、指定版本与可写路径；有冲突或哈希出入就报告 PM，不覆盖他人记录。只有本机 worker 才登记实际 PID 和启动时间，聊天 agent 不填假 PID。凭据、设备串号、账号水印和原始模型回复不得写入产物；未证明脱敏前不保存或外发图像。

你只产出方案，不改实现、不操作真机、不调用模型。
 
首批从仓库根目录按 PM 指定槽位执行以下**一条**命令；把最后的占位文本替换成运行器提供的实际 agent ID。没有 ID、非该槽位或认领失败就报告 PM。

```powershell
Set-Location 'D:/codes/redname-agent-testing'
node android/pm/claim.mjs 7805f32298455733 slot1 AND-ROW-012-014 ACTUAL_AGENT_ID
# 或由 PM 分配的第二项
node android/pm/claim.mjs 7805f32298455733 slot2 AND-ROW-044 ACTUAL_AGENT_ID
```

先比对 `dispatch.json` 和 `source-A.json` 的冻结项。唯一交付文件是调度目录下 `plans/<工作项ID>.md`。读对应 PC spec、assert.json、原需求和 run 证据，再查产品实现、`android/docs/QA诊断接口对齐.md` 和相关迁移调研；成熟做法参照 Airtest、Android UI Automator 与本仓的 Lumine 论文指导，注明哪些方法适用、哪些尚未实测。

- 序章：逐项追踪入狱、对话、踢餐盘、回话、乘艇/选州与场景落点。分开记录可见反馈、交互可达与 `kol`、`prison_spit`、`prison_escaped`、`guide.done` 等独立判据；跨场关联须核验。与独立 ROW 的重叠不自动销项。
- ROW-044：只按当前合同校对右向投影、位移、镜头约束、净空、送达和抬手；旧 run 为运动首帧超时、未触控，离线结果不能算真机。
- 遇到 PC 桩，回原始 caseSource 重建各业务 ID，不把 skip 当需求或通过。无移动等价项单列交 PM。

方案逐点给出：原验收项/断言 ID、kind/阈值、PC 证据、源码行号、移动等价操作、脚本与 Lumine 职责、测试前置、状态等待、独立判据、清理、证据、缺口与停止条件。报告 claim、plan、哈希、覆盖缺口和 B 可开始的第一步；只有 PM 可入 `plan-B.json`。
