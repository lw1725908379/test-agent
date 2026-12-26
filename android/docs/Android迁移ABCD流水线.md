# Android 全量迁移：Codex Design Agent + CodeBuddy Code Agent

本文描述当前 PM 确认的单 Codex + 单 CodeBuddy 执行模型；替代下方旧版“产品 A、开发 B、测试 C、测试开发 D 由四个独立 agent 分别执行”的 agent 实例划分。A/B/C/D 仍作为工作阶段和证据责任标签，CodeBuddy 可在明确派发下承担 B/C/D；PM 保留派发、授权、独立证据复核和销项责任。

**PC 队列 A → Codex Design Agent 调研/plan → PM 核准 → CodeBuddy Code Agent 实现 B + 授权真机 C → 首次失败自修 1 → 新 run C → 再失败自修 2 → 新 run C → 仍失败时 Codex 复核/修订方案 → PM 核准后 CodeBuddy 终试 3 → PM 独立复核证据并销项或转人工。**

公共工作区：`D:/codes/redname-agent-testing`。PC `test/`、产品 `D:/codes/redname`、后台 `D:/codes/redname-server` 默认只读。CodeBuddy 仅写 PM 派发的 Android 文件及其回执。未经用户明确授权，不提交推送，不接管其他进程。所有设备操作必须串行并绑定 plan 的设备/账号/环境 lease；修复的每次真机复验生成新 runId。Lumine 负责适用的视觉定位/动作候选；Playwright Test 编排用例和独立判据，Android adapter 发送真实触控并验证释放。视觉探索、mock、PC 历史结果和 skip 不计真机通过。

独立指令：Codex 读取 [Design Agent 指令](Design-Agent-独立指令.md)；CodeBuddy 读取 [Code Agent 指令](Code-Agent-独立指令.md)。旧的 [Codex CLI 开发无人值守 Prompt](Codex-CLI开发无人值守Prompt.md) 描述的是 PM 独立执行 C、开发者不碰设备的旧角色模式；与本节冲突时以 PM 当前明确派发和上述新指令为准。旧 C-only 派发仍可用于 PM 指定其他验收执行者的批次。

## 队列与交接

| 队列/状态 | 内容和流转 |
|---|---|
| 队列 A | PC 全量业务合同入口。记录 PC 测试 ID、断言及桩源业务 ID；A 认领后登记 plan 路径。源项保留到 C 按证据销项。 |
| plan 队列 | A 产出、PM 核对后置 `ready`。仅含目标、移动操作、前置/清理、断言、证据和依赖完整的方案。不可执行项列明缺口，不交 B 猜测。 |
| 待验收 | B 或 D 交付静态验证、改动范围和哈希后入队。C 验同一版本；失败附 runId、最早失败步骤、期望/实际、环境事实及证据后交 D。 |
| 待修与阻塞 | CodeBuddy 在一个 work item 内最多两轮自修。每轮有独立 diff/hash、离线门和 C 新 run；第二轮仍失败转 Codex 架构复核。产品/环境/权限/oracle 缺口单列阻塞，不重复空跑。 |

统一回执：工作项 ID、plan/source 哈希、CodeBuddy session、轮次（initial/repair-1/repair-2/design-guided-final）、唯一 writable 清单、依赖、下个动作、证据路径。PM 维护队列和轮次，不以 PID、心跳、离线通过或文件数当业务进展。Android 看门狗不得因本分工自动启动。现有 `android/.reports/watchdog/queue.json` 是证据队列，不直接改作 plan 队列。每次 C 使用同次新 runId 的 `run.json/report.json/result.json/run.log/proof.json`、逐项权威判据、产品日志、脱敏截图与释放/清理证据；PM 复核后才销项。

### Codex + CodeBuddy 修复轮次门禁

| 轮次 | 责任 | 进入条件 | 通过/转交条件 |
|---|---|---|---|
| 初次实现与 C | CodeBuddy | PM 已核准 `ready` plan，明确授权的设备/账号/环境 owner 可用 | 通过则交 PM 复核；失败保存完整同次证据，进入 repair-1 |
| repair-1 | CodeBuddy | C 提供首次失败 run、最早不符、日志和截图 | 最小修复、离线门、新 run C；仍失败进入 repair-2 |
| repair-2 | CodeBuddy | repair-1 的 C 新 run 仍失败 | 最小修复、离线门、新 run C；仍失败冻结代码，送 Codex |
| 方案复核 | Codex Design Agent | 两轮自修及全部证据包完整 | 更新/否决方案，指出源码行、PC 先例、假设变化和验证门；PM 核准后才准终试 |
| 方案指导终试 3 | CodeBuddy | PM 核准的 plan revision | 一次新 run；通过交 PM 独立复核，否则 `needs-human/blocked` |

产品缺陷必须有可复核的 product-bug 证据卡：标题、环境/构建、最小复现步骤、期望/实际、源码 file:line、同次 runId 与服务端状态前后值、产品日志、脱敏截图/录像和各自证明范围、影响/未验证范围、提单状态。Design/Code Agent 只准备内部卡和工单草稿；正式工单仍按 `.agents/skills/rn-bug-report/SKILL.md` 由 PM/获授权角色确认、提交并读回验证。源码线索或单次 UI 现象不等于已确认产品 bug。

## 派发 Prompt

**产品 A**

从队列 A 领取 PM 指定的 PC 工作项。只读研读 PC spec/断言与日志、产品源码、已有 Android 探索及相关成熟工具做法。按业务点输出 plan：原需求及判据、移动等价操作、脚本和 Lumine 各自职责、真机前置、清理、证据、依赖与停止条件。PC 跳过桩回到原始业务来源重建要求。缺诊断或无移动等价项单列。提交给 PM 核对并入 plan 队列。你不写实现、不操作真机。

**开发 B**

只领取 plan 队列中 PM 指定的 ready 项，按计划完成 Android 脚本和适用的 Lumine 集成。Lumine 不能自行判通过；动作有白名单、时效、预算和释放守卫。保持原业务合同，缺能力回报阻塞或退 A 澄清，不能删断言、用 skip 或假截图代替通过。只改本次分配的文件；共享模块通过 PM 指派唯一责任人。交付改动、静态校验、运行入口和证据要求，交 C。你不占用真机。

**测试 C**

你是唯一真机验收角色。只领准备完成且资源归属已确认的项，先核对 test、App、账号、设备、诊断新鲜度、输入和脱敏门禁。按 plan 用真实触控验证，逐点读取独立判据并保留本轮证据。通过交 PM 审核销项；不通过交 D，附最早异常、期望/实际、runId、证据及清理结果。环境或产品能力缺失单列阻塞。你不改脚本、断言或产品，也不擅自启动看门狗、换包或重置。

**测试开发 D（由 CodeBuddy 承担的有限修复轮次）**

CodeBuddy 在 repair-1/repair-2 时按本节修复门禁执行：以同次日志、状态、输入和画面复核首个失败，结合最新源码和 PC 探索区分脚本、环境、判据、视觉候选、产品与证据问题。最小 Android 改动后跑静态门并以新 runId 复验；不自行核准或销项。第二轮后仍失败交 Codex 架构复核，方案修订须 PM 核准。修订指导后的唯一终试仍失败，保留失败并转人工。禁止改 expected、删断言、skip、伪造证据或规避被测动作。

首批先由 A 产出一条代表 plan；B 接走后，A 可并行调研下一项。C 只在有待验收项时使用手机，D 只在 C 给出失败证据后接手。角色是工序，执行实例可按资源轮转，同一工作项的实现和真机判定保持分离。
