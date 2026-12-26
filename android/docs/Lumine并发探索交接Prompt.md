# RED NAME Android：Lumine 与脚本并发探索交接 Prompt

以下内容可直接分发给多个执行者。先读共同约束和现场事实，再只领取一个分工；不要把不同分工都当作自己的文件写入权限。需要多名作者时由总控分配具体文件和提交成果；本机真机、专用账号、模型会话与证据目录必须协调归属。

## 共同任务与验收

最终目标：把 `D:/codes/redname-agent-testing/test/specs/` 的 PC 业务合同迁移至 `android/`，在 USB 已连接的 RED NAME Hybrid App 真机上逐项执行、验证并取得同次 run 的证据，直至全部通过。先验证 Lumine2 与确定性脚本的组合是否能提高画面定位、交互和路径探索效率，再决定哪些动作段可复用。任何 skip、PC 占位桩、旧进度、mock、ACK、视觉可见或模型自评都不能算 Android 业务通过。

工作区：`D:/codes/redname-agent-testing`；客户端只读源码：`D:/codes/redname`；后台权威只读源码：`D:/codes/redname-server`。只在 `android/` 及 `docs/redname-workflow/经验与迭代.md` 的任务相关记录中写入；**不得修改 PC `test/`、产品、后台，不提交、不推送**。当前 `test/` 的工作树已有其他并行修改，记录基线但不要覆盖、回滚或归因给自己。

本次明确暂停 Android 看门狗；不得擅自启动或恢复它。先查 `android/.reports/watchdog/state.json` 和末尾 `events.jsonl`；2026-12-17 21:15 本地时间状态为 `stopped-by-request`、worker 为空。`nextStartAt` 是旧值，不能当作仍将自动启动。PC 的其他 runner、看门狗和 agent 可能存在：未经确认不要接管、关闭或修改他们的进程、账号、浏览器、端口及目录。

不自动安装/更换 APK、重置服务端剧情或角色、抢占账号、修改调试权限；不切手机浏览器或移动网页。不要将凭据、token、账号水印、设备串号、原始模型回复或未脱敏截图写入报告、日志或文档。发送图片给模型、保存截图或录屏前必须证明脱敏有效；现有脱敏尚未通过验证，不能仅靠裁剪或遮挡声明成功。正常剧情动作必须是实际被测触控；不使用 GM、TP、直接业务命令或写状态替代动作。已存在的后台 Admin TP 可作为经明确授权的前置研究，不是本次默认路径。

先读取：`AGENTS.md`、`docs/test-框架详细设计说明书.md`、`docs/redname-workflow/经验与迭代.md`、`android/docs/全量迁移台账.md`、`android/docs/移动端迁移接口总清单与统一提单.md`、`android/docs/QA诊断接口对齐.md`、`android/docs/Android真机探索现状与交接.md`、`android/docs/Lumine全量迁移执行Prompt.md`、`lumine2/README.zh-CN.md` 与 `lumine2/server/docs/API.zh-CN.md`。按任务使用适当的 `.agents/skills/` 规范。Playwright Test 只负责 Android 独立编排与判定；不得把 Android spec 纳入 PC 默认发现。

## 当前可复用事实（执行前重新核对）

- 最近盘点是 **252 份 PC spec / 252 份合同、253 个 PC 测试、1,146 条合同断言**。132 份 PC 跳过桩关联 340 个去重后的原始业务 ID；另有 115 份非桩未建立同名 Android spec。Android 已有序章串联和 ROW-043～046 共 5 份 spec，均未通过真机验收。以上数量会随 PC 并行工作变化，以当次盘点及哈希为准。
- 设备历史为 V2408A，包 `com.lqoasispteltd.redname.hybrid` 1.0.0 / versionCode 1；2026-12-17 最近只读检查为唯一授权设备且 Hybrid Unity 在前台。每次设备工作先从运行中 adb 进程取得 adb.exe 路径、检查唯一授权设备及当前前台，之后每条设备命令显式 `-s`；不得重启共享 ADB，不把串号写入产物。前台不能证明账号、环境、当前连接或场景归属。
- 序章最近的只读运行 `android/.reports/runs/rn012-014-story-freshness-20261217/result.json` 为 `oracle-invalid: story-diagnostic-not-observed`；动作步骤未运行。ROW-044 最近为 `oracle-invalid: motion-fresh-frame-timeout`，0 触控、0 TP、关键截图未保存。没有新包或新接口时不要重复空跑相同 P0。
- 本次只读视觉探针 `android/.reports/runs/lumine-broker-readonly-20261217-b/visual.json` 对同一前台采样 3 次，分辨率 2376×1080；内存 OCR 均观察到经纪人说话人标签及对话台词，没有保存截图、未触控。它只能说明当时旧对话可见，不能说明当前起点、账号、剧情结算，也不能当作本轮打开对话成功。无法恢复可比起点时，A/B 对照记阻塞，不自动重置。
- 历史 `android/.reports/runs/npc-visual-after-tp-20261217/accessible-tap.json` 有一次实际触控及前后视觉观察，结合 `android/docs/NPC实时定位与GM传送调研.md` 可复用锚点和过程；当时实际坐标、镜头与业务状态未权威回读，不能把历史 TP 回执或旧对话当新通过。最近 46 项离线方向测试通过但没有设备输入：`android/.reports/runs/direction-pre-touch-20261217-26ae3338/result.json`。
- 2026-12-17 本机对历史 `tools/recorder/lumine2/planner.mjs` 指向的 Lumine 服务执行只读 `/health`，返回 `status=ok`、`engine=sash`、`reasoning=true`、`busy=false`。这是某一时刻的健康检查，不证明该服务归本任务专用、不证明能力、性能或可接收手机图片。Lumine Server 是单会话，新的 system prompt 或 `/reset` 可能清理共享上下文；**未确认模型服务归属前不要发推理请求、不要 reset**。
- 原生 Lumine2 API 输出 `<|action_start|>dx dy wheel<|action_sep|>...<|action_end|>`，一轮最多 6 个键鼠时间片；不是 Prompt 中的 JSON，也不是 Android 坐标/手势。`tools/recorder/lumine2/vision-explore.mjs` 的 JSON 示例调用的是另一视觉模型 hy4，不能误称 Lumine 已支持 JSON。不能直接执行 PC 鼠标/键盘动作，不能将像素数据或无效协议当作动作。
- 新增 `android/visual/decision-gate.mjs`：只验证假定由受控适配器提交的 JSON 与当前帧/候选/场景、动作白名单、时效、预算及复用；它不调用模型、不读取图片、不发送触控。`android/visual/decision-gate.test.mjs` 5 项离线测试通过。坐标由候选框中心计算而非模型提供。`redactionVerified` 等输入是调用方声明，现阶段没有生产者证明它们真实有效；不能据此绕过脱敏或会话门禁。尚未实现 stick/look/multitouch。

## 并发分工（由总控明确领取与文件归属）

### A. PC 覆盖基线与对账——不操作真机

文件所有权：`android/tools/coverage*`、`android/docs/覆盖基线与对账.md`、`android/.reports/coverage/<独立runId>/`。先以 `node android/tools/inventory.mjs` 刷新清单，记录 PC commit 和工作树差异、每个 PC spec/合同哈希、Android 当前构建标识、实际 Playwright 发现结果、Lumine 模型/配置可知范围。对照 `test/runner/cases.json` 和 `caseSource`。

以 **业务 ID × 原始验收项 × PC 断言 ID** 建立机器清单；保留 `pcFile, pcHash, businessId, assertionId, expectedIndex, originalKind, pcEvidence, sourceRef, mobileEquivalent, requiredCapabilities, actionProvider, oracle, evidence, status, blocker`。列出缺失/多余 spec 或合同、无效 expectedIndex、重复/孤儿映射、过时 specLocation、未发现测试。132 份桩从 CSV 或原始 `caseSource` 分别恢复业务期望，不能把桩的 skip 断言当业务成功；用独立行追踪每个原始 ID。对于启发式发现的 spec 额外门禁、分支、恢复和证据，记录待人工审核，不能称静态搜索已完成逐项映射。分别对账合同断言、脚本额外测试点和桩源业务项。

交付可重复运行脚本、统计摘要、异常清单与若干抽样依据；逐类报告已映射、已实现、静态通过、已实机执行、通过、失败、阻塞、待确认非适用。不要为调研执行 PC 业务用例。

### B. Lumine 协议与受控决策——不占手机

文件所有权：`android/visual/lumine-*` 与 `android/docs/Lumine协议与决策可行性.md`；`decision-gate.mjs` 暂由总控维护，若需要修改先提交明确接口和失败用例。研究 `lumine2/server/docs/API.zh-CN.md`、`lumine2/client/lumine2_client/model/action_protocol.py`、服务端输出验证和 `test/flows/ui-contract.mjs`、`ui-llm.mjs` 的候选仲裁经验。要严格区分原生 Lumine action 协议和其他视觉模型的 JSON 协议。

先设计并用模拟输入验证：如何把模型提议转换成有限的 Android 候选 ID 或受限手势，拒绝任意按键、模型自选坐标、旧帧、越界、场景变化和未知动作；不得因协议解析成功就执行。对 `tap/hold/stick/look/wait/stop` 分别标记可映射、待校准或不支持。模型不能判 PASS。确认模型端只具单会话；服务归属未明确时只做 `/health`，不发模型调用、不 reset、不发送截图。拿到专用模型实例后可先用无敏感信息的合成图片测协议与耗时，并保存脱敏元数据而不记原始回复。

交付明确的可行/不可行/待验证矩阵、严格解析规则、失败处理、离线测试、请求/响应字段白名单和复现命令；不得把 hy4 或其他模型结果称为 Lumine。

### C. 画面隐私与视觉候选——默认不操作真机

文件所有权：`android/visual/privacy-*`、`android/visual/candidate-*`、`android/docs/视觉脱敏与候选证据.md`。先只读 `android/tools/visual-sidecar.mjs`、`visual-ocr.ps1`、`android/device/native-ui.mjs`、`android/flows/prison-broker.mjs`。原脚本的 OCR 在内存处理并只输出白名单标签；这不等于生成可对外发送的脱敏图片。设计适配不同分辨率、旋转、隐形水印和账号字段的可验证流程；不能只写 `redactionVerified=true`。

用合成/可公开素材测帧 ID、尺寸、候选框、重叠/多匹配拒绝、时间戳与坐标变换。确认哪些候选来自可访问节点、OCR 或模型，保留来源和置信/不确定性；遮挡、无匹配、多匹配时停止。只输出白名单结果，不保留 OCR 原文或原始画面。实际手机截图、外发模型或落盘必须经总控串行分配手机资源，且先完成脱敏验收。

### D. 独立 case 的 PC→Android 静态映射——不占手机

由总控分配具体 ROW 和独占目标文件，例如 `android/specs/ROW-<id>.spec.mjs`、`android/specs/ROW-<id>.assert.json`、`android/docs/ROW-<id>迁移调研.md`。多个作者不得同时改同一 spec/合同；共享 `android/device/`、`android/flows/`、fixture 与配置由单一责任人维护，通过接口需求向其提报。每条必须给业务 ID、原合同、源码及已有 PC 证据、移动等价动作、依赖、oracle、阻塞、独立证据计划。PC 现成流程只读借鉴，不能复制其 CDP、键鼠、TP 或写状态替代移动动作。

优先选择可在不依赖同会话私有剧情/运动数据时完成静态调研的非桩用例，保持原 hard/soft/info 语义；UI 动作和服务器结算分离。静态测试通过只能标记“待真机”，不存在诊断的判据标 `oracle-invalid` 或“待产品”。桩源任务按业务 ID 拆分，独立重建，不产生伪通过。

### E. 单设备现场与 A/B 对照——仅总控指定的唯一执行者

设备工作需先核对看门狗已停、其他 agent 与进程没有使用本机手机/账号/模型会话，以及旧触控已释放；不确定就只读观察，不抢占。每次 run 自建独立目录，仅回收自身的 adb forward、scrcpy 进程和临时文件。历史进程列表无匹配并不证明独占，需总控协调。

先做不改变剧情的前置检查：唯一 USB 授权设备、App 包/版本、当前前台、可支持的 test 环境、账号和场景绑定、屏幕旋转/尺寸、已知对话状态、截图脱敏能力；只把验证过的字段写进日志。当前 OCR 能观察到已打开的经纪人对话，不能把它作为新交互通过，也不能直接建立 A/B 可比起点。

只有可比起点、已验证脱敏、模型实例归属和输入释放校准满足后，才执行最小 A/B：A 确定性触控/录制，B Lumine 决策，目标均为“到经纪人可见交互提示”；同一设备、构建、场景、角色与可比起点，变化起点或镜头时各自记录，不足三次如实报样本数。记录可见结果、动作次数、误触/重试、时延、拒绝、人工介入、释放与清理；视觉结果单列，缺同会话状态始终为 oracle-invalid。不要自动 reset、安装、请求额外调试权限或凭旧状态构造起点。

### F. 调度与证据流水线——看门狗保持暂停

文件所有权 `android/watchdog/` 和 `android/docs/看门狗运行说明.md` 需由总控单独指派；未经分配只提建议。把任务拆为：非桩映射实现、桩源重建、单设备串行验收三条流水线。每项有业务 ID、目标文件、依赖、下一步、证据、负责人和状态；阶段为待调研→映射完成→静态通过→待真机→真机执行→证据审核→通过，缺能力另列待产品，失败携带 runId/最早失败原因。进度显示最近业务阶段变化，而非只看 PID。不得因为 worker 长时间存活就认为有进展，也不能因超时直接强杀持有触点的进程。

先选一个合适的代表用例演练同次 run 的 `run.json/report.json/result.json/run.log/proof.json` 与 `android/watchdog/core.mjs` 审核，但未取得真实设备证据时只能使用清晰标注的离线 fixture 验证门禁，不可登记真实通过。source 哈希应覆盖实际依赖，合同映射和每项证据须可审计；截图先证明脱敏。PC 当前是脏工作树，多人同时编辑时须在执行前后核对哈希。用户明确再次要求恢复前，不启动看门狗。

## 汇报格式

每个执行者在自己的结果中给出：具体业务/ROW、文件归属、来源源码/PC 脚本位置、已完成步骤、命令与 runId、实际设备/模型是否使用、输入与释放状态、通过/失败/阻塞的逐项判定、证据路径、下一可执行步骤及需要总控决定的资源冲突。区分“可替换的动作段 / 仅候选定位 / 应保留脚本 / 需产品诊断”，不要把缺测当通过。

每次真机跑测或有价值的源码核对后，由总控将经过证据核对的新事实回写 `docs/redname-workflow/经验与迭代.md`；多个作者不要同时写同一文档。不能独立解决的换包、账号、设备权限或剧情重置需求集中说明，并附已经排除的路径。
