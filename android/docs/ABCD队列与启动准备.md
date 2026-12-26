# ABCD 队列与启动准备

公共工作区 `D:/codes/redname-agent-testing`。以[工序与角色](Android迁移ABCD流水线.md)为准。盘点时 PC 开发队列 225 项、PC 回归队列 181 项（`docs/tmp/queue/`），以及 Android 证据队列 252 项（`android/.reports/watchdog/`）；三者原样保留。看门狗 `stopped-by-request`、worker=null；旧 PID 44420 当前找不到。PC runner 8787 与本机 ADB 5037 正在监听；这不证明手机或账号空闲，不接管。Android Playwright 依赖目录存在；设备、诊断、模型及脱敏执行资格本轮未复核。

已初始化批次 `7805f32298455733`，状态目录 `android/.reports/pm/7805f32298455733/`（本地忽略），不混入 PC 队列。

| 文件或目录 | 写入责任 |
|---|---|
| source-A.json | 初始化脚本冻结 252 份当前 PC spec/合同哈希。旧 Playwright 发现 ID 和桩来源仅作线索，消费时须复核。 |
| dispatch.json | PM 写角色、槽位、工作项与交付路径。 |
| claims/、workers/ | 工作项排他认领；本机 worker 真正启动时由 PM 记录 PID、进程启动时间、实例 ID、负责人和任务，不复用旧值。聊天 agent 用实际 session/task ID，不编造 OS PID。 |
| plans/ 与 plan-B.json | A 写方案；PM 复核后把可实现计划录入 B 队列。 |
| builds/ 与 ready-C.json | B/D 写文件、版本、静态证据与运行入口回执；PM 入 C 队列。 |
| acceptance/ 与 fix-D.json、repairs/ | C 写真机验收回执，PM 派发可修失败给 D；D 修后重新入 C。权限或能力缺口单列。 |
| registry.json | PM 维护当前 agent 与独占设备租约，未启动时留空。 |

认领唯一键为批次 + 工作项 ID，实际 agent ID 用于审计；PID 仅用于定位进程，不是锁。认领以独占创建为准；重派必须先查 owner、关闭或确认释放旧任务，并留交接记录，不能只凭 PID 是否存在覆盖。队列快照由 PM 单写；每次交接需源哈希和证据。此处是初始派发与认领工具，**后续阶段仍由 PM 手动推进，没有和看门狗做自动调度联动**。

## 首批两位 agent 的精确指令

- **Slot 1 / 产品 A：AND-ROW-012-014。** 领取后只写本批次 `plans/AND-ROW-012-014.md`。核对序章组合的 PC 合同、单条 ROW 重叠点、日志和 Android 移动等价操作；输出五步轨迹、剧情与运动诊断分别依赖、跨场关联和真机停止条件。不宣称单条 ROW 已被覆盖，交 PM 对账。
- **Slot 2 / 产品 A：AND-ROW-044。** 领取后只写 `plans/AND-ROW-044.md`。核对 PC 方向断言和最新 Android 真机首帧超时，给出真实摇杆、坐标投影、净空和释放证据；区分离线 mock 与可验收结果。明确缺诊断时可执行和不可执行的步骤。

两位从仓库根目录运行 `node android/pm/claim.mjs 7805f32298455733 <slot1|slot2> <工作项ID> <你的实际session或taskID>`。重复认领失败即停。只读 PC、产品及后台；本批不写测试实现、不操作设备、不发推理请求、不触发看门狗。提交文档路径、PC 哈希、依赖、可执行下一步和证据给 PM。一个 plan 经审核后，由另一位担任 B；C 独占手机且不得验收自己写的版本，D 只在 C 出失败证据后接手，再回 C 复测。若两人角色有冲突，由 PM 排期，不能自行跨角色销项。
