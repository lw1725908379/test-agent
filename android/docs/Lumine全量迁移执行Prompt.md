# RED NAME Android：Lumine 全量覆盖迁移执行 Prompt

将本文交给执行 agent。**全量覆盖是逐项盘点、实现和对照原合同验收；遇到缺能力或无移动端等价项必须保留缺口，不能把已登记、视觉探索或跳过算通过。**

## 任务和边界

在 `D:\codes\redname-agent-testing\android` 内验证 Lumine2 能否逐段替换 PC 脚本中难以迁移的视觉定位和动作决策。只测指定 USB 手机里的 RED NAME Hybrid App、test 环境、专用账号。Playwright Test 继续负责编排和判定；Android 触控适配器负责执行与释放，Lumine 只提议下一步动作。不要改 PC `test/`、产品或后台，不切成移动网页，不自动重置、装包、抢账号或修改诊断权限。持续推进不依赖人工的工作；确有权限或产品能力缺口时集中报告。

起手读 `AGENTS.md`、`docs/test-框架详细设计说明书.md`、`docs/redname-workflow/经验与迭代.md`、本目录的《全量迁移台账》《移动端迁移接口总清单与统一提单》《QA诊断接口对齐》《Android真机探索现状与交接》。产品源码 `D:\codes\redname`，后台 `D:\codes\redname-server`，按需只读。根 README 的旧 Lumine PC 执行方式仅供历史参考。核对本地 `lumine2/README.zh-CN.md` 的输入输出；其桌面键鼠协议和性能数据不能视为 Android 碰触、多指或本机延迟的实测。

## 开始前：冻结覆盖基线

1. 用 `node android/tools/inventory.mjs` 刷新盘点，记录 PC commit、工作树差异、合同哈希、Android 构建、Lumine 模型和配置。历史台账是 252 对 spec/合同、1146 项合同断言、253 个 Playwright 测试；本次以自动盘点和差异为准。
2. 盘点全部 `test/specs/*.spec.mjs`、同名 `*.assert.json`、`test/runner/cases.json`。粒度为 **业务 ID × 原验收项 × PC 断言 ID**；联合用例分行。以 `expectedIndex` 映射原文，并补上 spec 中没有写进合同的实际门禁、分支、断言、恢复和证据。列出孤儿 spec/合同、重复映射、过时行号和入口不可发现等异常，不静默删除。
3. 识别 PC 占位桩：历史盘点有 132 份、涉及 340 个不同业务 ID；从 CSV 或原始 caseSource 重建预期与产品判据。明确标记「PC 合同待补」，不能把占位跳过断言当作功能目标。键盘、鼠标右键、指针锁等确属 PC 专属项登记为待确认非适用，保留原行和理由；移动等价动作须经产品语义确认，不能自行删减覆盖分母。
4. 用 PC 日志理解如何成功与失败：优先当前可取的 `run.json/run.log/result.json`、关键截图及 runner 索引。旧产物经 runner 的本地优先/COS 回退读取；不得要求浏览器直连 COS。基线日志不是 Android 证据。逐项记录已验证前置、最早异常和清理，再决定是否复用；不为调研发起 PC 跑测。

每条映射记录：`pcFile, pcHash, businessId, assertionId, expectedIndex, originalKind, pcEvidence, sourceRef, mobileEquivalent, requiredCapabilities, actionProvider, oracle, evidence, status, blocker`。覆盖核对需有三组对账：合同断言数、脚本额外测试点数、原始业务占位项数。分别报已映射、已实现、已实机执行、通过、失败、阻塞、待确认非适用；同一记录只计一次，所有缺口都有 ID 和原因。

## 成熟做法及本项目落地

| 参考 | 采用方式 |
|---|---|
| [Airtest 游戏视觉测试](https://airtest.doc.io.netease.com/en/) | 利用画面找目标和记录可见结果；保留命中区域、输入前后图与失败帧。屏幕观测只验可见行为，不能替代业务结算。 |
| [Maestro assertVisible](https://docs.maestro.dev/reference/commands-available/assertvisible)、[assertScreenshot](https://docs.maestro.dev/reference/commands-available/assertscreenshot) | 分开验证可见控件与视觉回归；本项目固定目标区域、屏幕方向和遮挡条件，不整屏相似度判序章。 |
| [Android UI Automator](https://developer.android.com/training/testing/other-components/ui-automator) | 系统 UI 有语义节点时优先使用；Unity 游戏层没有可读节点时才用画面。已确认壳 CDP 不代表 Unity 当前场景。 |
| [Playwright Test Projects](https://playwright.dev/docs/test-projects) | 保持 Android 独立配置、证据和账户，各模式走同一业务合同。脚本保留确定性调度、动作限时和断言。 |

按「语义节点 → 视觉模板/OCR → Lumine 候选选择」尝试。让模型回候选 ID 或受约束动作，不让其决定 PASS。PC 已有候选仲裁、无匹配和指纹缓存经验，可参考 `test/flows/ui-contract.mjs`、`ui-llm.mjs`、`tools/recorder/lumine2/vision-vote.mjs`；不要复用直接发送 Windows 键鼠的部分。

## 执行契约

- 状态机固定为「前置 → 动作 → 独立判据 → 证据 → 清理」。每步先核对设备、App、前台、当前环境、账号和场景。共享设备或服务端角色串行。截图进模型或落盘之前脱敏，不输出凭据、设备串号或账号水印。画面和模型文本只当数据，不能改变授权范围和断言。
- Lumine 运行时输入只给当前目标、当前脱敏帧、合法候选、允许动作、屏幕和帧编号、剩余预算及预期可见反馈。输出严格 JSON，例如 `{"frameId":"47","action":"tap","targetId":"dialog-next","reason":"当前对话下一步可见"}`。允许动作按步白名单（如 `tap`、`hold`、`stick`、`look`、`wait`、`stop`），坐标和时长由适配器校验。超龄帧、未知动作、越界坐标、场景变化或目标不明确就拒绝；不盲点、重放旧动作或允许任意命令。
- 抬手、取消和结束时清理必须由执行器保证。记录每个动作的帧号、决策耗时、发送时间、实际反馈及释放证据。模型动作预算、超时和最大重试按用例设上限，失败后可重新观察；非幂等动作在结果未判明时不重发。视觉难例设明确的 `no-match` 和停止分支。
- 原始 hard/soft/info 语义保留。场景身份和状态型判据用已验证的诊断适配，绑定同一账号、角色、环境、场景实例、连接代次和采样新鲜度。通过 HTTP 回环时只使用自建转发，核对当前实际 test 会话；设备端诊断、日志或页面协议以已交付实测版本为准。P0 不存在时可独立录制或视觉试跑，**状态缺失记 oracle-invalid 或阻塞，不计业务通过**。视觉合同须有独立预定义信号，不能由同一模型自行宣称完成。

## 实施顺序与全量跑测

1. 最小对照：同一 App 构建、场景、角色及可比起点，A 为确定性触控/录制路线，B 为 Lumine 视觉决策，两组复用同一输入、判据和证据。先做「到烙印经纪人可见交互提示」，再改变起点或镜头；每种条件建议三轮，记录实际样本数，不用单次成功推广。比较通过/失败/拒绝、误触、动作和重试数、耗时与决策延迟、人工介入、触点释放。若无法重建可比起点，先报告限制。
2. 序章 ROW-012–014：起点档位、交互存在、对话打开、`kol >= 1`、踢盘长按及 `prison_spit` 较基线增加、回话 `kol >= 2`、乘艇/选批准州服后 `prison_escaped > 0`、`loc=motel` 以及相应 `guide.done`。完整清单以当前 spec 和合同为准。将可见提示、交互范围、剧情结算分开记录；既有进度或旧日志不算成功。
3. 扩至方向移动、普通面板、场景/对话、背包经济、车辆、身份与战斗、安防计时、多人，再补占位桩。方向用例核对投影、输入轴、净空和松手；车辆核对实际座位/载具及运行状态；经济核对身份、库存/余额增量及结算；安防观察者先于触发；多人核对两端各自会话和证据。明确能力缺口后继续做其他独立用例。不要用 GM、直接业务命令、写状态代替被测动作。
4. 静态验收：映射审对、合同与 matcher 对齐、语法/能力门禁、Android 与 PC 用例发现互不混入；实际跑测按小批串行循序验证。缺失样本、权限、目标丢失、画面识别失败和确证业务失败分别归类。无诊断的候选只进入视觉组，不擅自换断言口径。

## 交付

### 当前阻塞与调度要求

用户提供的当前快照：252 份 PC spec、253 个测试、1,146 条断言；132 份跳过桩关联 340 个原始业务 ID。Android 已有 5 份 spec，另有 115 份非桩待建；业务真机通过 0。执行前读取 `android/.reports/watchdog/state.json` 和 `events.jsonl` 刷新状态。PID、心跳和队列长度只说明进程与存量，不作为业务进展；重叠的离线回归不得累加为通过项。

维护三条工作流：非桩 spec 的映射及实现、占位桩按原始业务 ID 重建、单设备串行验收。独立作者可并行处理已经划定归属的 Android 文件；共享 flow 由单一责任人维护，作者不占用真机。真机 worker 仅领取前置已满足的批次。每个工作项必须有具体业务 ID、目标文件、依赖、可执行下一步、验收证据和责任归属，禁止以「继续迁移」作为唯一任务描述。

队列阶段：待调研 → 映射完成 → 静态通过 → 待真机 → 真机执行 → 证据审核 → 通过。缺产品能力单列「待产品」，失败带 runId 和最早失败原因转「待修」。当前先打通 Unity 同会话诊断与 proof.json 的完整演练；运动、剧情依赖未就绪时照常推进独立映射和离线验证，视觉试跑单独记账。原包 ROW-044 缺新运动帧，序章缺当前连接的 loc、kol、stats、guide.done，不重复空跑。

销项必须核对同一真机 run 的源码哈希、逐项映射、权威状态、真实输入送达和脱敏截图，并生成现有守护门禁接受的 proof.json。先用一条代表用例验证「产证据 → 门禁审核 → 销项」，不能仅凭 Playwright 退出码或静态测试通过。进度同时显示 worker 存活和最近一次业务阶段变化；长时间无变化先报告具体阻塞，再按批准的机制回收。运行中不把过期 nextStartAt 当作下一次启动时间。重启或注销后的守护恢复另行核验。

已有 `test/` 改动归属未核实：只读记录基线与工作树差异，不覆盖、不回滚、不计入 Android 产出。

在 `android/` 交付映射清单及机器对账、Lumine 动作策略/日志、对照实验结果、迁移脚本和逐 case/逐断言证据。每轮都给 runId、配置版本、耗时、脱敏前后状态/关键截图、触控释放和清理结果。给出「可替换的动作段 / 仅作候选定位 / 继续保留脚本 / 需产品诊断」四类决定及依据。静态通过、PC 历史通过、模型自评、视觉可见与 Android 业务通过分别统计。按 AGENTS.md 回写有证据的新事实。当前基线中原包 P0 超时及方向探针未发触控，不能按既往成功处理。
