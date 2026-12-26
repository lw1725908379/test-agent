# RED NAME Android 测试框架设计

状态：框架基线与实施约束（2026-12-18）。本文件区分**当前实现**与**目标合同**；接口存在、静态检查通过或 mock 通过均不代表真机业务通过。Android 是独立模块，`test/` 和 PC 配置只读；PC 用例、断言与经验仅作迁移参考，不调用或修改 PC runner/测试状态。用户明确指令优先于本文；产品客户端和后台源码只读。

## 当前架构图

```text
前端调度（TODO）
    ↓
Android 本机 runner（当前 action 仅 preflight；认证已改为只读，完整环境准备阶段拆分见专文）
    ↓
framework：run ID / 日志 / 本机租约 / COS 路径规则
    ↓
specs → flows → device
                ├─ Hybrid 壳 CDP
                ├─ Unity QA 只读诊断
                └─ Android 触控
    ↓
Android 独立报告目录 → COS Android 前缀（上传 TODO）
```

架构图表达目标分层；当前 runner 仅连接只读 preflight，尚未接入业务 spec 执行。前端调度与 COS 上传尚未实现，跨主机账号独占仍需外部协调。环境配置、设备/身份门禁与 session 准备的分层及抽取方案见[Android 环境准备与前置抽取方案](Android环境准备与前置抽取方案.md)。
## 1. 从 PC 到 Android：职责映射

| PC 熟悉的概念 | Android 对应 | 当前状态 |
|---|---|---|
| 单 worker、常驻 CDP、fixture 生命周期 | 单机单账号串行；设备/Activity/进程/账号及其租约；只释放本 run 所有资源 | Playwright 默认 1 worker、0 retry；`device/app.mjs` 管壳 CDP 与本次 forward。**尚无全入口共享租约**。 |
| `test/specs` + `.assert.json` + flows | `android/specs` + 同名合同；业务步骤在 `flows/`，设备和协议在 `device/` | 已有 7 份 spec/合同，部分明确是阻塞桩；`npm run list` 只是发现。 |
| 页面/运行态 oracle + scene readiness | 壳 `/__dev/env`、`/me` 与 Unity 同连接 QA 状态、角色、代次和新鲜度 | 壳/Unity 是不同 owner；`intro-readiness.mjs` 验证稳定窗口，剧情与正式运动 reader 未完成。 |
| 键鼠、DOM 与 guard | 原生 UI 按语义选择，Hybrid 壳 CDP，Unity 用当前校准的系统触控 + 只读诊断反馈 | ADB/壳/连续摇杆模块已存在；P1 标定、QA reader、P2 未验。 |
| runner/result、Playwright reporter 与截图 | Android 独立 run ID、脱敏阶段事件、Playwright report、结果和必要证据 | Playwright JSON 已有；intro 有 JSONL/结果；`collect-run.mjs` 只适配单条结果，**统一归档未完成**。 |
| PC `.env.local`/bundle | Android 独立本地账号基线与 session 缓存 | `account.mjs` 默认仍保留 PC 隔离门禁；显式 Android 独占模式供独立 preflight 使用。`prelude.mjs` 仍导入 PC admin，完整入口尚未解耦。 |

## 2. 业内方法及适配决策

| 依据 | 成熟做法 | 对本项目的取舍 |
|---|---|---|
| [Android ADB](https://developer.android.com/tools/adb) | USB 调试、授权设备与 host/daemon 明确绑定 | 只使用唯一已授权设备；本机唯一并不证明跨主机账号独占。仅清理本次 forward/进程，不开放未认证 ADB TCP。 |
| [Android UI Automator](https://developer.android.com/training/testing/other-components/ui-automator) | 基于可访问节点跨应用交互，使用明确条件等待及状态稳定 | 适合系统授权弹窗和可访问原生控件；Unity 画布语义不完整时不能假定它能发现游戏对象。先实机验证节点，必要时系统输入。 |
| [Android Espresso](https://developer.android.com/training/testing/espresso) | 同进程 UI 与消息队列/idling resources 同步 | 可作为有源码且可 instrumentation 的原生界面选项；不宣称自动同步 Unity 渲染、网络和 Hybrid 场景。当前未集成，不新增产品改动。 |
| [Appium](https://appium.io/docs/en/latest/intro/) / [UiAutomator2 driver](https://appium.github.io/appium-uiautomator2-driver/) | WebDriver 客户端、服务端、驱动分层；跨设备要区分设备与端口 | 将 Appium 作为需要标准 WebDriver/跨端生态时的候选；当前 Playwright 编排 + 现有设备适配可继续，是否引入需代表性真机比较，不能假设 Appium 自动解决 Unity oracle。 |
| [Playwright fixtures](https://playwright.dev/docs/test-fixtures) / [retries](https://playwright.dev/docs/test-retries) | 明确 setup/use/teardown；失败及重试有独立 worker 生命周期 | 使用 fixture 管资源；设备/账号和服务端角色必须另外独占。默认 0 retry，只有明确可恢复且幂等的环境错误才允许受控重试；失败不以 retry 洗绿。 |
| [Firebase Test Lab](https://firebase.google.com/docs/test-lab/android/get-started) | 设备型号、系统、方向、语言构成测试矩阵并分别报告 | 首先完成单真机能力和数据隔离；未来矩阵按设备/账号/环境分配且逐项验收，不默认上传私密 APK、token 或水印画面。 |
| [scrcpy 3.3.4](https://github.com/Genymobile/scrcpy/tree/v3.3.4) | 已有 Android 控制协议与设备传输实现 | 复用固定版本的单指持续触控适配；控制连接建立或消息发出不等于游戏收到动作，必须从游戏输入和位置反馈确认。 |

权威资料用于设计依据，是否适配本项目必须经过当前 APK 与真机验证；不要把通用工具介绍当作现有能力。

## 3. 模块边界与接口合同

环境准备的目标是拆分只读 `preflight` 与可能写入 session/重载壳的 `prepare-session`；当前脚本和抽取顺序见[环境准备与前置抽取方案](Android环境准备与前置抽取方案.md)。Android 入口只读取 Android 配置，不继承 PC `.env.local`、session、report、端口或账号运行状态。

- `specs/`：测试编排、`test.step`、业务断言及对应 `.assert.json`；不实现 ADB、坐标转换、登录协议或通用截图脱敏。保持 PC 来源映射和差异说明，判据以当前产品、实际要求和同次现场证据为准。
- `flows/`：按业务语义组合可复用动作与 oracle，显式声明前置、副作用、失败分类、清理；不将静态坐标、HTTP 200 或 UI 文案单独当成最终业务通过。
- `device/`：设备发现、前台 Activity/PID、壳 CDP、QA 只读桥、系统输入/屏幕几何；所有接口明确 ownership、超时、断线、代次变化和清理范围。原始串号仅进程内使用。
- `fixtures.mjs`：按需注入设备/账号/场景能力并 `finally` 收尾。当前 `readyAccount` 会调用登录与建角，绝不把它当只读；新 fixture 应把只读观察与会改变状态的准备操作分开。
- `scripts/`：可执行入口和收集工具；负责参数校验、独立 run、显式动作范围和进程退出码，不复制 flows 业务。当前 `intro-standalone.mjs` 仅覆盖已有会话/昵称，不等于完整自动前置。
- `watchdog/`：观测与已核准的有限恢复；触控必须与主流程协调、未知面板停止。不得接管其他进程或无上限重试。
- `tools/`：静态合同检查和离线分析；`checks/` 为诊断/专项，不等于业务 spec。`product/` 为待评审提案而非已交付产品。

### 最小统一运行合同（目标，尚未全面接入）

`runId` 全局唯一且目录不可覆盖；正式入口生成 `run.json`（环境/版本和能力标志）、逐步 `run.jsonl`（时间、阶段、动作、状态、脱敏原因）、`result.json`（逐 case、步骤、断言、证据、清理、最终状态）。Playwright `report.json`/附件保留自身格式；不为统一格式重写历史报告。设备、账号、服务端角色、转发、手指、守护及截图分别登记 owner；单机锁不声称跨主机锁。进程中断、异常、超时均记录最终状态；持有触控时先尽力抬手并独立观察回中，不能只以发送成功当释放。

状态区分 `passed`、`failed`、`env-block`、`data-precondition`、`oracle-invalid`、`input-invalid`、`needs-human`、`interrupted` 等；全 skip/未执行、无有效断言或缺必需证据不得记 passed。HTTP 200、离线模拟、路径规划、局部短推和历史截图不能替代本次真机完成。截图需来源于同次 run，先脱敏并验证水印不可见；未验证脱敏不得共享或上传。

### 会话与并发

身份基线、运行 session 与账号租约分离；确保 test、壳内 `/me`、Unity 同连接 identity/actor/scene/代次分别验证，失联、切场、目标改变时终止。`android-test-session.json` 与 `android-api-session.json` 当前职责不同，旧脚本直读前者 token；不能手工以旧 token 覆盖新会话。目标是单一 Android 内的会话提供者与可验证跨进程租约；本机无 PC 账号时要显式声明并核验其他操作者，不能伪造 PC 配置。现有环境变量声明与本机文件锁仅是局部门禁，**不是**跨主机保障。

## 4. 前端发起、本机执行与 COS 隔离（目标设计，尚未实现）

目标是与 PC 保持一致的使用体验：在测试前端选择 Android 用例并发起 → 平台记录任务 → 指定 personal-PC 的 Android 执行器接收任务 → 本地校验设备/账号/环境与租约 → 串行执行 → 前端查看阶段、逐项结果、日志与证据 → 结束后归档。前端和平台负责调度、索引及展示；手机连接、凭据、状态读取、触控和清理均在绑定设备的本机执行。Android 是独立模块，**不调用或修改 `test/runner` 及其运行数据**。统一前端的接入方式由平台层后续对接，本文不声称入口、服务或上传已存在。

### 调度和生命周期合同

- 任务请求显式携带 `platform=android`、用例/批次 ID、目标执行器和允许的动作范围；服务端生成批次 ID、执行器生成唯一 run ID，并拒绝重复提交或复用已有 run 目录。任务从排队、前置、运行、结束到归档有可查询状态；失败、超时、中断与 skipped 必须保留真实结果，不能展示为通过。
- 同一设备与账号只允许一个执行者；本地执行器具备进程级/设备级锁和心跳，跨主机账号隔离由共享租约服务或明确的人工调度提供。本机文件锁不证明另一工作站空闲。重启恢复必须确认旧进程和触控释放，不能盲目接管或关闭归属不明的 ADB/forward。
- 平台可通过接口查询健康、队列、任务状态和日志流，语义与 PC 对齐；具体路由、鉴权和事件格式以平台实际集成设计为准。Android 执行器维护独立队列、状态/索引数据库、端口、日志目录与进程名；共享宿主时端口冲突即阻断，不能改写或复用 PC 的 runner、数据库、配置、session、run ID 或证据目录。
- 前端、API 和日志不得携带账号、密码、token、完整 openid、设备串号或未经验证脱敏的画面。前端只传授权后的逻辑设备/账号槽位，由本机安全配置映射到真实资源；槽位不同不代表服务端角色隔离。
- 运行中按 run ID 流式输出脱敏 `run.jsonl`/日志；本地保留 `run.json`、`result.json`、Playwright report、步骤与必要证据。进程退出、上传失败、部分完成和清理不确定均可追溯；前端展示逐 case 结果和清理状态，不以顶层成功代替业务证据。

### COS 命名与归档合同

PC 现有归档以 run 前缀组织，Android 必须使用独立命名空间并以平台字段路由；建议对象键为：

```text
<approved-prefix>/android/<environment>/<executor-id>/<run-id>/run.json
<approved-prefix>/android/<environment>/<executor-id>/<run-id>/run.log
<approved-prefix>/android/<environment>/<executor-id>/<run-id>/result.json
<approved-prefix>/android/<environment>/<executor-id>/<run-id>/report.json
<approved-prefix>/android/<environment>/<executor-id>/<run-id>/evidence/<relative-path>
```

上述是**建议格式**，不是已配置的实际桶或已批准路径；`approved-prefix`、桶、region、服务账号、保留期和权限由实际部署配置确定。`environment`、`executor-id` 和 `run-id` 使用白名单且不可包含身份、设备串号或路径穿越；对象键不得进入 PC 的现有 `runs/` 命名空间。前端读取必须同时校验平台和 run 归属，避免 Android/PC 同 ID 串读；同名对象不可静默覆盖，manifest 包含相对路径、大小、校验值与脱敏状态。

上传由执行结束后的 Android 归档组件完成，不在 spec/flow 中散落 COS 调用。只上传允许的脱敏报告、日志和经验证脱敏的证据；原始截图、session、token、设备标识和私密配置不上传。COS 凭据、上传状态、重试、失败告警和本地清理与 PC 分离；上传失败不得改变测试结论，归档单独标记失败并可恢复。先验证上传完整性和读回，再按经批准的保留策略处理本地文件；不要因测试完成自动删除唯一证据。

### 与现有 PC 的关系和验收

PC 现有模式为本地 runner 接收平台任务、维护索引/日志、独立 COS 旁挂归档；Android 借鉴用户体验和数据契约，不把 PC runner 当依赖。Android 端已有本机仅回环、仅只读 preflight 的 runner 雏形；**尚无已验证的前端调度、业务用例执行服务、独立 COS 上传/回读或矩阵调度**。

验收至少覆盖：前端发起一次 Android 任务并绑定预期执行器；PC 与 Android 同时在线时进程、端口、账号、设备、队列、数据库和报告互不串扰；重复发起与设备占用被拒绝；中断后输入安全释放；成功和失败均可从前端查看实际结果；COS 对象落在 Android 前缀、哈希读回一致，PC 前缀无写入；上传失败不丢本地证据。所有场景先离线/隔离验证，再按授权做真机和 COS 端到端验证。
## 5. 从编写到验收

1. 先梳理用例动作、环境、产品权威判据、证据与副作用；查已有 Android flow/adapter，PC 源只读参考。列清哪些操作真实作用于账号。
2. 新 spec 配同名合同，断言硬/软边界、不可用时的失败分类和同次证据；把共享行为放 flow，协议放 device，禁止复制一套新 runner 绕开框架。
3. 先离线合同测试和静态检查，再 `npm run list`；真机操作前核对设备、账号、当前 owner、环境、资源归属及授权范围。不能让 mock 或 `--list` 冒充现场验收。
4. 真机先只读，再按已确认的具体操作与前置执行；每步记录输入送达、状态变化、证据和最终清理。失败立即停止并保留可归因记录；避免复用 run ID。
5. 对照同次报告、逐 case 结果和证据后归类；按本仓库约定更新适用经验。产品缺口标明缺字段/连接/样本与版本，不把本地 workaround 写成产品已交付。

## 6. 当前能力和优先级

| 优先级 | 工作 | 完成证据 |
|---|---|---|
| P0 | Android 独立配置/身份来源和单一 session 读写 | 显式独占模式与默认 PC 隔离门禁已离线验证；各旧入口和两个 token 读取路径尚未收敛，需真机会话恢复验证。 |
| P0 | 标准入口、资源 lease、run ID、分阶段事件、可验证清理 | 中断/冲突/设备切换测试 + 新 run 真机证据；跨主机独占需外部协调或共享租约。 |
| P0 | QA 只读 reader 与同文档/连接/角色/时间契约 | 官方接口/构建映射 + 断线、切场、旧帧 fail-closed 测试；6 条同会话新帧不能仅凭 HTTP 200。 |
| P1 | 原生语义、持续触控、显示几何、输入/回中 | 安全区域真实多方向校准和释放；不把 ADB 消息成功当送达。 |
| P1 | 三维路线、live reach、剧情 oracle、截图脱敏 | 同连接真实执行、状态前后及可回溯脱敏证据；缺 Y 或字段时停止。 |
| P2 | 前端调度、本机 Android runner、watchdog、独立 COS 与设备矩阵 | 先单机闭环；端到端验证前端、独立队列/进程/账号/端口和 Android COS 前缀，与 PC 并行不串扰。 |

`npm run check:framework` 只核验 Android spec/合同结构；`npm run check:movement` 和 `npm run inventory` 是**可选的 PC 只读对照工具**，不应成为独立运行前提。当前实现仍有遗留 PC 依赖，优先按上表迁移，不伪称已有完整自动化框架。


## 7. 已落地的框架基础（2026-12-18）

- `framework/lease.mjs`：本机文件排他租约，拒绝占用和归属变化，不自动回收未知锁；不能保证跨主机独占。
- `framework/run.mjs`：独立 run 目录、脱敏阶段 JSONL、原子元数据/结果；重复 run ID 拒绝，空测试/skip/失败不能归为 passed。现有业务 runner 尚未全部接入。
- `framework/artifact-key.mjs`：纯函数生成 Android 独立 COS 对象键并拒绝路径穿越；不包含上传、凭据或部署配置。
- `account.mjs` 支持显式 `android-exclusive` 身份读取，要求调用方确认账号独占；默认 `pc-isolated` 保持原有比较。当前 `preflight:readonly` 和 `intro-standalone` 使用显式模式，其他旧入口尚未迁移。
- `npm run preflight:readonly` 是只读入口，要求唯一设备、明确账号独占声明、专用账号基线、QA provider；壳前台验证 test 与 `/me`，Unity 前台验证当前连接并明确标注壳 test 环境未验证。它不执行登录、建角、触控或 P0 轨迹。运行所需环境变量为 `RN_ANDROID_ADB`、`RN_ANDROID_SERIAL`、`RN_ANDROID_PACKAGE`、`RN_ANDROID_RUN_ID`、`RN_ANDROID_ACCOUNT_EXCLUSIVE=1`；串号只保留本机，不放报告。报告位于 `.reports/runs/<runId>/`。
- QA 转发清理失败会作为错误上报，不再静默吞掉。`npm run test:framework` 验证离线框架合同；本机设备断开时 preflight 实机验收未完成。

这些基础组件尚未提供前端调度、COS 上传、跨主机租约或 QA 运动 reader；不能声称框架全部业务链已贯通。


## 8. 本机 Android runner 与预留集成（2026-12-18）

`npm run serve:local` 启动 `runner/server.mjs`，仅绑定 `127.0.0.1`，默认系统分配端口；可在本机设置 `RN_ANDROID_RUNNER_PORT`。提供 `GET /api/health`、`GET /api/queue`、`GET /api/runs`、`GET /api/runs/<runId>` 和 `POST /api/runs`。提交体目前仅支持 `{"platform":"android","action":"preflight-readonly"}`；不接受任意命令、账号、凭据或设备串号，不执行业务 spec。任务使用服务启动时本机环境配置，串行执行，并读取同次脱敏 `result.json`；缺结果即 failed，`env-block` 保持真实状态。仅本机回环、不接受浏览器 Origin，**不是认证的远程平台 API**。

服务租约位于 Android 自己的 `.reports/runner/`，拒绝同目录第二个 runner；运行前置另用设备/账号租约。异常终止留下未知锁时不自动接管，须确认旧进程和设备状态。当前状态列表为内存态，服务重启不会自动恢复历史索引；任务中断、SSE、持久队列、前端认证和业务执行器仍待实现。`integration/frontend/TODO.md` 和 `integration/cos/TODO.md` 是预留目录，未接前端、未上传 COS。

本轮本机 HTTP 冒烟：健康接口返回 Android ready，提交只读前置在未声明账号独占时返回 `env-block/account-ownership-unconfirmed`、退出码 2；无设备操作。模拟测试覆盖重复 runner、任务互斥、任意参数拒绝、缺失结果失败。真机未连接，未做真实设备预检。服务不提供远程访问，后续平台接入需单独设计认证网关与资源协调。

