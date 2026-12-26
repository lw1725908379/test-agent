# CodeBuddy 组织架构方案（不用 GPT，DeepSeek + 免费 hy）

状态：**方案，待确认后实施**。2026-12-19 本轮只做只读核对与工具链验证，未启动业务工作包、未操作真机、未提交。用户口径优先：不使用 gpt；组织角色用 DeepSeek 与 hy（免费）两族模型，由子 agent 承担执行工作。公共工作区 `D:\codes\redname-agent-testing-20261218\redname-agent-testing`；PC `test/`、产品 `D:/codes/redname`、后台只读；Android 是独立模块。本文不授予真机操作、凭据使用或提交授权。

## 1. 目标与设计口径

1. **不引入 GPT**：LD、复核、执行、台账各档一律用 DeepSeek 或 hy；现有 `.codex/agents/manager-agent-gpt.toml` 的 `gpt` 只是角色名，不迁入本方案。「hy 免费」为用户口径，计费属性本轮未核验，见 §4。
2. **角色不绑定模型**（沿用 `.codex/org/README.md:22`）：`.codebuddy/agents/*.md` 只写职责与边界；模型由会话选择或 `Agent` 的 `model` 参数在派发时指定，实际 Provider/模型必须看本次 IDE 请求与完成事件，不能凭配置显示、UI 选项或 thread 参数宣称路由成功。
3. **完全由子 agent 进行**：主线程只保留 LD 职责（目标、范围、优先级、互斥写集划分、资源门禁、独立复核、最终验收与冲突裁决）；所有调研、离线实现、离线验证、台账、证据索引、真机验收工作包由平级子 agent 执行。
4. **两层结构**：CodeBuddy 只有「主线程 → 子 agent」一层委派可用，子 agent 不能再派子 agent。故 Codex 的「LD → 领域主 agent → hy 执行者」三层必须扁平化；领域主 agent 的**派发与整合职责上移到 LD**，子 agent 一律是带明确工作包的执行者。
5. **角色是工序，不是常驻进程**（沿用 `Android迁移ABCD流水线.md`）：执行实例按资源轮转，同一工作项的实现与真机判定保持分离。
6. **结合 PC 探索经验，不重复造轮子/踩坑**（用户 2026-12-19 补充口径，尤其适用于离线开发）：各角色开工前按目标主题检索 `docs/redname-workflow/经验与迭代.md` 原条目与 `android/docs/` 交接，复用 PC `test/flows`、`test/specs`、`case-packs/`、已有录制与工具（`tools/recorder`、`android/scripts`、`android/flows`、`android/device`），按 `rn-script-workflow` 的录制→产品源码映射→实现→两轮静态自检→静态复核→实机取证推进；已记录共性坑先复核当前源码/部署/版本再套用，旧结论只作线索，区分源码、mock、真实实测与用户反馈；有证据的新事实回写经验文档原条目。已写入 5 个角色定义与 `.codebuddy/agents/README.md`。
7. **真机常态访问**（用户 2026-12-19 补充口径）：真机访问**不需要逐次人工授权**，可实时进行测试获取真机数据；这不解除资源归属确认——独占 lease、ABCD 门禁、脱敏、单线程串行与「不接管/关闭其他 agent 进程」仍适用（AGENTS.md 与 §6）。

## 2. 依据与现状

| 事实 | 等级 | 证据 |
|---|---|---|
| Codex 组织为三层 8 角色 LD 制，共享真机/账号/runner/证据目录单 lease | 文档 | `.codex/org/README.md:11-20,26-31,39` |
| hy4/TokenLink 复杂父子代码修改被 Responses 回放 `input[].type` 拒绝；仅 1/2 个只读子任务成功；并发配额 1；`multi_agent_v2` 默认关闭；无持久 mailbox/ACK | 文档 | `.codex/org/README.md:43-49`、`.codex/config.toml:3` |
| CodeBuddy 已有 5 个 Playwright 专职 `.md`，索引 `manual/enabled:false` 不可调用；README 提示改角色需重开会话生效（保守说明，已被 §11 补充实证推翻） | 配置核对 | `.codebuddy/agents/README.md:12-18,30-32` |
| 主线程同批并行 fan-out 3 个（含 1 个项目级角色）3/3 返回；受限写集 Write→读回→删除零残留 | 工具链实测 | `docs/redname-workflow/经验与迭代.md`「2026-12-19 Codex 组织架构 → CodeBuddy 子 agent 迁移可行性」 |
| 嵌套委派失败：子 agent 内 `DeferExecuteTool(Agent)` 返回 `Tool 'Agent' is not an available deferred tool in this run`，拟派 2 个子任务 0/2 返回 | 工具链实测 | 同上 |
| `ListModels` 返回 37 个启用的 Agent 模型 ID，含 hy/DeepSeek 两族共 4 个候选，无任何模型需走 GPT | 本轮实测 | 本会话 `ListModels` 结果，见 §4 |
| Android 侧已有 A→B→C→D→C 队列、统一回执、销项门禁与真机唯一执行者 | 文档 | `Android迁移ABCD流水线.md`、`Android迁移PM调度与Agent指令.md` |

## 3. 组织图与职责

```text
主线程 LD（DeepSeek 决策档；唯一最终裁决者、派发者、复核者）
│  职责：目标/范围/优先级、互斥写集、资源 lease 门禁、逐项独立 review、销项裁决
│  禁止：把裁决权下放、并行占用共享资源、把 skip/HTTP ACK/UI 显示当通过
│
├── 台账/RAID/证据索引（hy 免费档）        只读登记 + 指定台账文件独占写
├── 调研与 plan（hy 免费档 或 DeepSeek 快档） 只读核对源码/需求/录制，产 plan
├── 离线开发 A（hy 免费档）                互斥写集 A，交回执与静态检查
├── 离线开发 B（hy 免费档）                互斥写集 B，与 A 不重叠
├── 离线验证 A（hy 免费档）                指定离线测试/只读分析，保留原始结果
├── 离线验证 B（hy 免费档）                与 A 输出目录不冲突
└── 唯一真机验收执行者（经授权、单 lease、串行）
```

- 与 ABCD 流水线对齐：`调研与 plan` = 产品 A，`离线开发 A/B` = 开发 B / 测试开发 D 的离线部分，`离线验证 A/B` = 静态与离线判证，`唯一真机验收执行者` = 测试 C。LD 兼任 PM 的派发、状态表与证据审核，不另设常驻 PM 进程。
- 领域「开发主/测试主」不再作为子 agent 层：其方案拆分、验收矩阵定义与产物复核由 LD 用决策档完成；若某阶段需要独立方案产出，以**只读工作包**派给 DeepSeek 子 agent，整合与裁决仍在 LD。
- 每个领域最多 2 个活跃工作包（沿用 `.codex/org/README.md:37`），每项限时，完成后 LD 独立 review 差异并整合；同一文件不得有两个写者，重叠先串行或拆开。
- 台账角色不得改变优先级、范围或通过口径；只有确认终态与证据才标完成/取消。

## 4. 模型分配（不使用 GPT）

本轮 `ListModels` 实测可用的精确 ID（`Agent` 的 `model` 参数使用，不得传显示名或猜测 ID）：

| 档位 | 精确 ID | 分配 | 说明 |
|---|---|---|---|
| hy 免费执行档 | `hy4flash`（Hy4 flash） | 台账、调研、离线开发 A/B、离线验证 A/B | 批量短工作包优先档；同族另有 `hy4std`（Hy4）供复杂只读任务 |
| DeepSeek 快档 | `deepseek-v4.1-flash-ioa`（Deepseek-V4.1-Flash） | 调研/plan、静态复核、失败首因归类 | 看门狗修复链现有实现也用 `forgeax/deepseek-v4.1-flash`（`.codebuddy/skills/self-diagnosis/SKILL.md:244`） |
| DeepSeek 决策档 | `deepseek-v4-pro-ioa`（Deepseek-V4-Pro） | 主线程 LD：范围裁决、方案整合、最终验收 | 与 Codex 侧 `deepseek-v4-pro` + fast 档口径一致 |
| hy 决策备选 | `hy4std` | LD 备选、复杂归因 | 由用户选定，不在角色文件写死 |

使用规则：

- **同族多候选需先定口径**：用户说「hy」「DeepSeek」时各有 2 个 ID 可用；本方案默认 `hy4flash` 作免费执行档、`deepseek-v4-pro-ioa` 作 LD 决策档、`deepseek-v4.1-flash-ioa` 作复核档。若用户指定别的组合，以用户口径为准，不得静默替换模型。
- **DeepSeek 与 hy 是两条通道**（`docs/redname-workflow/经验与迭代.md` 2026-12-18/19 模型条目）：外部 CLI/看门狗若延用，hy 免费通道为 TokenLink `https://tokenlink.woa.com/openapi/v1`，当前 key 只列 `hy4`、`hy3` 返回 403 `model_not_allowed`；DeepSeek 走 forgeax `https://llm-proxy.forgeax.com/v1`，实测可用 `deepseek-v4-pro`/`deepseek-v4.1-flash`/`deepseek-flash`，`deepseek-v4-flash` 系 400 不可用，且 forgeax 无 hy 系列。CodeBuddy 会话内派发直接用上表 ID，不需要这两套自定义 provider 配置。
- **免费口径**：按用户口径，hy 承担免费/低成本的批量执行；CodeBuddy 内置 `hy4flash`/`hy4std` 的计费属性本轮未核验，DeepSeek 侧也未证明免费。若「免费」是对全部调用的硬约束，须先由用户确认通道与额度，再定派发表，不得据模型名推断免费。
- **凭据**：key 只从进程环境变量读取（`TOKENLINK_API_KEY`/`HY4_KEY` 等），不写入角色文件、提示词、源码、日志、状态、证据或本文；不输出凭据值。
- **路由核验**：`Agent(model=...)` 参数被接受不等于底层模型已切换；需以 IDE 请求/完成事件或等价日志确认，并按 `.codex/org/README.md:22` 报告 `Model metadata ... not found` 一类告警，不得写成"路由成功"。

## 5. 派发与协作（替代 mailbox）

不实现持久 mailbox、自动互通或 ACK 服务；`.codex/org/message.schema.json` 与 `validate-message.mjs` 只保留为离线 schema/校验参考（凭据过滤、幂等、单一 owner 仍可复用）。

- **工作包合同**写在 `Agent` 的 prompt 里：输入资料、允许路径（互斥写集）、交付物、验收项、预算/期限、停止条件、证据等级、禁止项（设备/账号/GM/TP/runner/提交按授权范围）。对应原 `COMMAND/ASSIGN/RESULT/REVIEW` 的语义，但由一次调用与一次结果回传完成，不需要 `ACK` 中间态。
- **状态与 RAID**：`TaskCreate`/`TaskUpdate`/`TaskList` 维护台账，状态区分 `queued / accepted / running / blocked / completed / cancel-requested / cancelled`；只有观察到终态与证据才标完成或取消。消息已排队不等于已接收/执行/完成。
- **常驻协作**：`TeamCreate`/`SendMessage` 工具存在，但按工具指引仅适合 3 条以上、跨小时的并行工作流；本仓的短工作包用 `Agent` 按需派发即可，不建常驻团队。若确需常驻平级 teammate，先做一次只读双模型 smoke 并核对消息送达与终态，再启用。
- **阶段门**：沿用 ABCD 的「队列 A → plan 队列 → 待验收 → 待修与阻塞」，统一回执含工作项 ID、来源哈希、plan 路径及版本、角色与独占文件、状态、依赖、下个动作、证据路径。LD 维护派发与状态，不以 PID、心跳、离线通过或文件数当业务进展。

## 6. 资源租约与隔离

- Android 真机、测试账号、Unity PID、QA forward、scrcpy/触控、Admin 操作、runner、realm、证据目录、runId 均为**全局单线程资源**，须有唯一 owner、获取时间、释放/核验结果；租约未知或跨主机占用不清时停止，不抢占、不按差集认领 forward。
- 主线程 fan-out 不受 `.codex/config.toml` 的 `max_concurrent_threads_per_session=1` 约束（已实测），但**并发配额不等于服务端状态隔离**（`.codex/org/README.md:39,47`）：不同 slot/profile/浏览器不隔离联机账号、角色、一次性容器/门、通缉与剧情档。
- A/B/D 默认离线；只有「唯一真机验收执行者」在 LD 确认独占 lease 后串行使用设备（用户已授予常态真机访问，不再逐次请求人工授权），可实时做只读诊断获取真机数据；只读观测不构成销项，证据按独立 runId 落盘。不接管或关闭其他 agent 的进程。

## 7. 证据与完成口径

证据由弱到强：配置/UI 显示 → 目录可见 → HTTP smoke → 子 agent 实际请求与完成 → 离线/mock 测试 → 当前 APK/会话只读观测 → 单次授权真机动作加同连接权威读回。每次报告标注来源、时间、模型/Provider、runId、命令退出码与证据路径，账号/凭据/openid/设备串号/截图脱敏。

真机脚本通过须同 run 内完成前置、动作、业务状态权威读回与资源清理核验；沿用 `Android迁移ABCD流水线.md` 的销项门禁（同次 `run.json`/`report.json`/`result.json`/`run.log`/`proof.json`、源哈希、逐项映射、test 同会话、状态新鲜度、输入送达、脱敏截图及清理）。历史记录、mock、skip、HTTP ACK、状态截图、顶层 passed 均不能替代本次业务通过；全 skip 零容忍。

## 8. 落地步骤

| 阶段 | 动作 | 验收 |
|---|---|---|
| P0 定口径 | 用户确认模型组合（默认 `hy4flash` 执行 + `deepseek-v4-pro-ioa` 裁决 + `deepseek-v4.1-flash-ioa` 复核）与免费通道约束 | 有明确口径记录，不含凭据 |
| P1 双模型 smoke | 用两个精确 ID 各派一个只读工作包，核对结果回传与 IDE 请求/完成事件中的实际模型 | 2/2 返回，路由有证据；失败则停在 P1 |
| P2 补角色定义 | 在 `.codebuddy/agents/` 增补扁平化后的 Android 角色 `.md`（职责/边界/允许路径/证据要求），同步 `README.md` 索引；不删除 `.codebuddy` 数据 | 5 个 `subagent_type` 可被 `Agent` 实际派发且只读 smoke 5/5 返回；已在当前会话达成，无需重开（§11 补充实证） |
| P3 短工作包 | 按 ABCD 派两个互斥写集工作包，LD 独立 review 差异、跑静态/离线检查、报告哈希与限制 | 每工作包有唯一 owner、路径、命令退出码、证据等级 |
| P4 接入流水线 | 队列/回执接 `Android迁移ABCD流水线.md`；真机仍由唯一执行者单 lease；有证据的新事实回写 `docs/redname-workflow/经验与迭代.md` 原条目 | 销项满足 §7 门禁；不自动 commit/push |

## 9. 已知限制与未验证

- **嵌套委派不可用**：子 agent 内无 `Agent` 工具，三层组织必须扁平化；`.codex/agents/rn-case-pipeline.toml:45` 已有同类"不再嵌套"约束。`.codebuddy/agents/rn-case-pipeline.md:4` 的 `tools` 声明含 `Agent`，在子线程内不等于可用。
- `TeamCreate`/`SendMessage`/`TaskList` 常驻模式本轮**未端到端实测**；仅核对过工具 schema。
- 两个精确模型 ID 已在 P1/P2/P3 及注册 smoke 中多次完成只读工作包委派并全部返回结果，但**底层 Provider 路由与免费额度仍未实测**：`ListAgentTaskTerminals` 返回 `AGENT_TASK_TERMINAL_AGENTS_REQUEST_REQUIRED`，取不到 IDE 请求/完成事件；`Model metadata ... not found` 与网关 item 顺序告警在 Codex hy4 上出现过，本方案不假定 CodeBuddy 侧无同类告警。
- 本轮未访问账号、设备、runner/API、GM/CDP、产品仓，未跑测、未提交；方案不证明 Android 组织可原样承接业务工作，也不替代既有 ABCD 流水线与 PM 调度文档。

## 10. 相关文档

- `.codex/org/README.md`、`message.schema.json` / `validate-message.mjs`：Codex 组织治理与消息契约（仅参考，不 migrate 实现）。
- `Android迁移ABCD流水线.md`、`Android迁移PM调度与Agent指令.md`：队列、角色工序、派发 prompt 与销项门禁。
- `Android测试框架设计.md`：Android 模块边界与当前实现/目标合同区分。
- `docs/redname-workflow/经验与迭代.md`：2026-12-19 迁移可行性条目、2026-12-18/19 模型与免费通道实测。

## 11. P0–P4 执行记录（2026-12-19）

用户以「按照方案进行」采纳 §4 默认三档，本轮完成 P0–P4 的**离线部分**。全程未访问账号、设备、runner/API、GM/CDP、产品与服务端仓及凭据，未跑真机、未提交/推送；`android/` 下其他 agent 的 walk-coach / face-action 等未提交改动未被触碰。

| 阶段 | 实际结果 | 证据/限制 |
|---|---|---|
| P0 定口径 | 默认组合：`hy4flash` 执行档、`deepseek-v4.1-flash-ioa` 复核档、`deepseek-v4-pro-ioa` LD 裁决档；不使用 gpt | 「免费」计费属性与额度未核验，仍未作为已验证结论 |
| P1 双模型 smoke | 两个精确 ID 各派一个只读工作包，2/2 返回；分别给出角色定义建议与 ABCD 回执字段 | `ListAgentTaskTerminals` 返回 `AGENT_TASK_TERMINAL_AGENTS_REQUEST_REQUIRED`，本会话取不到 IDE 请求/完成事件；**参数被接受 + 结果回传不等于底层 Provider 路由已核验**，按 §4 不宣称路由成功 |
| P2 角色定义 | 新增 5 个工序角色 `.md`（ledger / mapper / dev / verifier / device-runner），`.codebuddy/agents/README.md` 追加「Android 组织」章节（32→47 行，原 Playwright 五角色表格保留） | frontmatter 一致、`agentMode: agentic`、`enabled: true`；模型绑定检查 0 命中；当时按 `README.md:32` 保守假设需重开会话才可见，故本阶段工作包仍用 `general-purpose` 承载，**该假设已被后续实证推翻**（见本节末补充） |
| P3 两个互斥写集 | 工作包 C（调研与 plan）与 D（离线验证）写集互斥，各写独立回执；D 报 C3 失败后按 ABCD 交 E 最小修复、F 复验 | 见下方闭环 |
| P4 对接与回流 | 回执落在 `android/.reports/pm/codebuddy-org-20261219/{plans,builds}/`，字段映射与状态机口径写入 plan 回执；真机门禁全部未执行、单 lease 保持 | 经验文档同一迁移可行性条目追加本次事实 |

**P3 验不过→修复→复验闭环**：D 的 5 项静态核验为 4 passed / 1 failed（C3：`rn-android-verifier.md` 缺显式单 lease 边界）；E 在 `rn-android-verifier.md:28` 净增 1 行补齐「全局单线程资源唯一 owner / 单 lease、本角色不持有 lease、归属不明升级 LD、并发配额不等于服务端状态隔离」，其余内容与 frontmatter 未改；F 复验 5 passed / 0 failed / 0 skipped，并重算全部哈希。LD 复核：`ConvertFrom-Json` 解析成功、`reverification` 含 `codebuddy-org-20261219-reverify-01` 与旧/新 verifier 哈希（旧 `6ba473f3…` → 新 `ae4cbc95…`），`sha256sum` 与回执记载一致；本机 `node` 不在 PATH，静态校验用 `sha256sum` + PowerShell 只读解析。

关键哈希（LD 实算）：`rn-android-dev.md` `969f38db…`、`rn-android-device-runner.md` `5fc2c709…`、`rn-android-ledger.md` `1a4c3b01…`、`rn-android-mapper.md` `dbfcb7e7…`、`rn-android-verifier.md` `ae4cbc95…`、`.codebuddy/agents/README.md` `1ebde2c8…`；回执 `plans/org-queue-mapping.md` `ef78832a…`（20741 字节）、`builds/org-role-definitions.json` `2991646e…`（16816 字节）。

**补充实证（同日，注册可见性）**：5 个新 `subagent_type` 在**当前会话**由 `Agent` 直接派发只读 smoke，5/5 返回结果，各只用 Read、未触碰设备/账号/runner；`rn-android-device-runner` 在未获 lease/授权下只做只读自述并明确回答未操作设备。故 `README.md:32` 的「需重开会话/工作区」是保守提示而非本次实测结论，已同步修正 `.codebuddy/agents/README.md` 追加章节与 §9。派发模型用 `hy4flash`（4 个）与 `deepseek-v4.1-flash-ioa`（verifier），仍只证明参数被接受与结果回传。

**用户口径补充（同日）**：① 各 agent 尤其开发 agent 须结合 PC 探索经验，复用已有录制/脚本/工具与经验文档原条目，不重复造轮子、不重复踩坑（已写入 5 个角色定义与 `.codebuddy/agents/README.md`，见 §1 第 6 条）；② 真机访问不需要人授权，可实时测试获取真机数据，但独占 lease、ABCD 门禁与不抢占他人进程仍适用（见 §1 第 7 条、§6）。

**真机只读检查（同日）**：初检 `adb devices` 为唯一设备但 `unauthorized`，按指南停止；用户恢复 USB 调试授权后复核为唯一 `device`、`adb forward --list` 活跃 0、`.secrets/` 无 `android-exclusive.lease`、目标包 PID 1、QA provider `QaDiagMainProvider`/`QaDiagUnityProvider` 均存在。复用 `android/scripts/inspect-entities.mjs` 跑只读诊断，三个独立 runId 依次停在门禁：`exclusive-test-environment-not-declared`（缺显式声明）→ `adb-serial-required`（当次 serial 未取到）→ `unity-not-foreground`；补齐声明后稳定失败在前台门禁：当前 `topResumedActivity` 是 `com.lqoasispteltd.redname.hybrid.dev/com.forgeax.packager.chromium.MainActivity`（壳页），而脚本要求 `.../HybridUnityActivity`。`am start -n <pkg>/.../HybridUnityActivity` 被 `java.lang.SecurityException: Permission Denial: ... not exported` 拒绝（exit 255），无法从 shell 拉起，前台未变。按「不绕过门禁」停止：未创建 forward/lease、未读 QA 端点、未发 TP/触控/GM/重置、未输出串号；三个 run 回执均 `env-block`/`cleanup=not-required`，收尾复核 lease absent、forward 0。**已取得的实时真机数据**为设备状态、前台组件、唯一 PID、QA provider、forward 与 lease 占用等环境层数据；QA 业务状态（`/__qa/status`、`/__qa/stand`、`/__qa/entities`）本轮未取到。下一步需 App 自身从壳页进入 Unity 前台（用户在手机上启动游戏，或另行授权 UI 点击/登录流程），随后立即重跑同一只读诊断，无需再次请示。

**补充：intro 入口打通后的实时 QA 数据（同日）**：用户指出应复用 intro 脚本而非手动在手机上启动游戏。`android/scripts/intro-standalone.mjs`（显式账号独占声明 + 唯一设备/forward 0 门禁）在壳前台时复用已有账号与昵称、准备判决回执、走产品 intro 路由并等待 Unity 前台；`intro-org-20261219-1752` 得 `unity-bound-p0-pending`，登录/建角/触控/reset/GM 请求均 0，shell 与 lease 清理 passed。首次 `-1750` 的 `device-ownership` 与前述 `adb-serial-required` 同因：Node `execFileSync(adb,['devices'])` 偶发空列表（daemon 启动时序），预热一次 `adb devices` 即可。随后 `inspect-entities-20261219-1753-org` 只读诊断 **passed / readonly-inspection-complete / cleanup passed**：前后绑定 stable（prison / wireEpoch=2 / initLoadGen=1 / locSeq=1 / generationPresent=false），`__qa/stand?id=tattooist` stand `(64,8.4,17.95)`、`navFallback`、pathReachable=true、pathLength 39.75、target `(64,8.5,17)` radius 2.8；`__qa/entities` npcs=1 / containers=0 / interactables=11，tattooist 不在 npcs（在 interactables，与既有经验一致），containers none-in-scene。收尾 forward 0、lease absent、前台仍 `HybridUnityActivity`。**限制**：只读诊断不构成 ABCD 销项，未发 TP/触控/GM/重置/登录/建角，无 `proof.json`；`unity-bound-p0-pending` 不等于剧情起点或 P0 运动通过。

**仍未执行/未验证**：`TeamCreate`/`SendMessage` 常驻模式（只加载过 schema，未调用）；模型底层 Provider 路由与免费额度（无 IDE 请求/完成事件入口）；PM 队列骨架 `android/pm/` 的实际写入（3 个 `.mjs` 存在，`.reports/pm/` 只有本批次两个回执、无骨架生成的队列/回执结构）；ABCD 真机唯一执行者门禁（同 run 五件套、同会话新鲜度、输入送达、脱敏截图、清理与销项，`android/.reports` 下无 `proof.json`）。真机访问已获常态许可、设备 `device` 且 Unity 已在前台；业务验收仍需 LD 确认独占 lease 与同 run 证据链（五件套）后方可执行。
