# Android 环境准备与前置抽取方案

状态：设计与现状复核，尚未代表代码已实现。PC `test/` 仅作只读参考；以下提炼不调用、不修改 PC runner。

## 目标

把“配置正确、设备归属明确、应用/环境可核验、会话与角色前置成立、业务动作获准”拆成可单独运行、可审计的阶段。一个稳定命令可以编排这些阶段，但不能把有副作用的准备伪装成只读 preflight，也不能在失败时自动 reset、建角、切场或触控。

当前 Android 模块已有独立配置基线、API session cache、本机 run/lease、只读设备探测雏形和 intro 独立入口。intro 真机 run `intro-migration-verify-20261218-02` 已走通既有角色复用、判决回执/座位、Unity handoff 与 QA readiness。当前仍需统一前置接口和审计事件；前端及 COS 仍是 TODO。

## PC 只读参考与迁移边界

PC `test/scripts/run.mjs` 的入口先准备 CDP/browser，再恢复 session 并通过 `/me` 核验身份/realm，然后调用 `run-global-setup.mjs` 前置，完成后保存 session 并进入用例。PC `test/env.mjs` 集中处理进程环境、`.env.local` 和默认值的优先级，并将有效配置来源写进脱敏 `env.json`。`test/instance-runner.mjs` 用独立实例目录、CDP/runner 端口、session 目录和账号 lease 隔离并行实例。该顺序、单一入口、来源可见、阶段日志及隔离目录值得沿用。

PC 与 Android 的环境所有者不同：PC 的浏览器/CDP 页面不能替代 USB 设备、Hybrid 壳 CDP、Unity QA connection；PC 的 token bundle 也不能覆盖 Android session。Android 入口不得从 `test/.env.local` 静默继承身份或复用 PC report/session/cache/port/COS namespace。只有显式 Android 配置和本机设备上下文可以决定 Android 目标。

一个重要的代码语义问题：当前 `scripts/preflight.mjs` 标注为只读，但壳前台分支会调用 `ensureAuthenticatedViaApi()`；该函数在当前页面身份缺失时可能恢复本地 API session（写入 sessionStorage，必要时重载壳），或走 `loginViaApi()` 登录并持久化 session。应把“只读 preflight”与“恢复/登录 session”分开；之前获准自动登录和壳重载，可由单独命名的准备阶段编排，不应隐藏在只读命令中。

## 行业做法及 Android 适配

| 来源 | 已核对的做法 | 对本模块的取舍 |
|---|---|---|
| [Android testing fundamentals](https://developer.android.com/training/testing/fundamentals) | 按单元、组件、端到端等范围分层；大范围测试更慢，状态覆盖成本更高 | 静态配置/解析、session 协议、业务 flow 与真机链分层验证；离线通过不能代替实机结论。 |
| [Android Test Orchestrator](https://developer.android.com/training/testing/instrumented-tests/androidx-test-libraries/runner) | 单测试 instrumentation 隔离崩溃和共享状态；`clearPackageData` 可清 app data，但重启 app 会增加耗时 | 借鉴独立 run 和失败隔离。不要默认清包数据或每项用例重启 app；RED NAME 的登录态、角色和序章状态是被测前置，清数据会破坏现场。 |
| [Gradle Managed Devices](https://developer.android.com/studio/test/managed-devices) | 由构建系统创建/管理 Android 测试设备，可用设备组和分片扩展自动化 | 将来可用于通用 Android 合同/兼容矩阵；不能代替当前 Unity QA 包的 USB 真机、厂商权限与输入验证。当前不引入 Gradle runner。 |
| [UI Automator](https://developer.android.com/training/testing/other-components/ui-automator) | 新接口提供条件等待、`waitForStable`、应用可见性等跨 app 状态管理 | 系统授权弹窗和真正暴露 accessibility node 的原生控件可考虑使用；Unity 游戏对象不能因此假定可访问。保留 CDP/QA 作为本项目主观察面。 |
| [Espresso Idling Resources](https://developer.android.com/training/testing/espresso/idling-resource) | 将异步任务空闲状态显式纳入 UI 同步 | 若未来拥有产品 instrumentation 接入，可评估；当前以 QA readiness 条件轮询和稳定窗口代替固定长 sleep。 |
| [Playwright fixtures](https://playwright.dev/docs/test-fixtures) | fixture 管理 setup/use/teardown 生命周期 | Android flow 应声明资源 owner、获取/释放和失败清理；设备、账号、跨主机操作者仍需独立租约。 |

## 目标分层

```text
npm run android -- preflight
  ├─ doctor/config：Node、ADB、必需文件、配置来源、目标环境和包名
  ├─ ownership：唯一授权设备、本机设备锁、账号声明/跨主机租约、已有 forward
  ├─ app-state：已安装构建、QA providers、前台 Activity/PID；禁止为了探测而重启/切场
  ├─ identity/environment：壳前台时核验 origin 与 /me；Unity 前台时核验同连接 QA 身份，并将壳环境标为 unverified
  └─ readiness：输出可执行/阻塞及脱敏原因；不登录、不建角、不导航、不触控

npm run android -- prepare-session   # 单独、可审计的恢复或登录阶段
npm run android -- intro             # 组合获准的前置和 intro；逐阶段记录真实副作用
```

上面的 CLI 是目标接口，不代表当前已经存在。第一版环境检测应先拆纯验证与副作用操作，再让稳定入口编排它们；所有阶段失败即停止后续依赖阶段。

## 前置阶段合同

| 阶段 | 输入和检查 | 可记录的结果 | 失败/副作用边界 |
|---|---|---|---|
| `doctor` | Node 主版本、ADB 可执行文件及版本、Android 目标配置 schema、secret 路径/权限、run ID/CWD、变量来源与 allowlist | `config=valid/missing/invalid`、来源类别、包/环境逻辑名 | 不读出或记录密码/token/openid/设备串号；禁止默认读取 PC `.env.local`。 |
| `ownership` | 一台且仅一台 `device` 状态设备；本机设备 lease；账号/设备跨主机独占来源；预存 ADB forwards 的 owner | 设备数量、状态、lease 结果；只写 `owned/declared/unknown` | 串号只在进程内用于 ADB 命令。未知 forward/lock 不得清理或抢占；跨主机独占只有共享 lease 或当次人工确认才能成立。 |
| `app-state` | package 安装与构建标识、QA Main/Unity provider、当前 Activity/PID、壳 CDP endpoint | `installed/providers/foreground=verified|missing|unknown` | 不因检查而启动 Activity、重启 app、安装/卸载、清数据或切场。provider 不在目标构建时立即阻断。 |
| `identity` | 壳 `/__dev/env` 当前值、壳 `/me` 账号核验；若 Unity 前台则校验 QA 当前连接、账号绑定、角色/场景/代次 | 身份仅写 `match/mismatch/unverified`；产品环境仅写 `test/other/unverified` | Unity 前台不能从旧日志或 PC 环境推断 test origin。会话缺失时只读 preflight 阻断，不能偷跑 API 登录。 |
| `session-prepare` | 独立 Android 凭据及 session cache、目标 Android account baseline；按获准策略恢复缓存或 API 登录，再回读 `/me` | `session=reused/restored/api-login/blocked`，认证与身份核验状态 | 是有副作用阶段，显式记录 login/restore、持久化和壳重载；token 仅存本机受限文件，不进 run。身份不符时不尝试另一账号或继续业务。 |
| `business-prepare` | 读取 profile、昵称/realm/epoch/prison 状态、intro 是否已有 seat/receipt | 每项仅写状态及脱敏业务必要字段 | 既有昵称直接复用。只有确实为空且本次授权含建角时才可写 alias；`prison.enter` 是座位预占副作用，不能把 intro 说成纯导航。禁止自动 reset/GM。 |
| `finalize` | 步骤、断言、终态、lease 与临时 forward 清理 | Android 独立 `run.json`/`run.jsonl`/`result.json` | 只释放本 run 建立且归属可证的资源。清理失败使 run 不可 passed。归档只走 Android COS 前缀。 |

## 建议抽取的代码边界

先建稳定上下文合同，不新增第二套 runner：

- `framework/android-config.mjs`：只解析 Android allowlist 环境变量与 Android 配置文件；返回 schema 校验结果和脱敏来源，不把 secret 对象传到 logger。
- `framework/device-preflight.mjs`：统一 ADB inventory、唯一设备校验、package/provider、前台 Activity/PID 与 forward 归属解析；以纯解析函数为主，ADB 调用由 device adapter 注入，便于 mock。
- `framework/identity-preflight.mjs`：拆 `verifyAndroidSession`（只读 `/me`）、`restoreAndroidSession`（写 session/reload）、`loginAndroidSession`（账密/API/持久化）三个明确接口；前两类职责不能混入同一 `preflight` 命令。
- `framework/environment-plan.mjs`：按依赖图运行 stages，产生稳定 reason code 和事件；不持有原始 token/password，不自动重试非幂等动作。
- `scripts/android.mjs`：解析 `doctor|preflight|prepare-session|intro`，创建独立 run 和 lease，按命令授权范围调度上述模块；每个副作用先写 `about-to-*`，完成后写 `*-verified`。
- `flows/intro-entry.mjs` 继续拥有 intro 业务；只依赖环境合同，避免复制 ADB、secret 读取和 auth bootstrap。QA readiness 维持自己的 Unity 连接绑定与稳定窗口。

建议事件 schema：`{at,stage,name,status,reasonCode,source,sideEffect,verified}`；配置和身份只允许来源类别、`match/mismatch/unverified` 等枚举。`status=observed` 表示脚本运行结束，不等于测试业务 `passed`。

## 分阶段落地与验收

1. 只读盘点并增加纯函数：Android env schema/来源、ADB inventory 与前台输出解析、provider 检查合同。测试缺配置、变量污染、重复/unauthorized device、错包、缺 provider、Unity 前台、未知 forward。
2. 将 `preflight` 收敛为严格只读。对现存 session 只校验；缺失或过期返回 `session-missing/expired`。新建独立 `prepare-session`，沿用既有 API 登录与独立 session cache，保存脱敏阶段事件并回读 `/me`；不修改身份基线。
3. 抽取公共 gates，逐步让 `intro-standalone` 调用同一 ADB/ownership/identity contracts，保留已有角色复用、seat/receipt、Unity readiness 行为。执行单元回归，再用同次实机 run 做等价复核。
4. 建 `npm run android:doctor`、`android:preflight`、`android:prepare-session`、`android:intro` 的稳定命令与唯一日志目录。默认不接受 `--skip-preflight`；若提供维护模式也要在 run 里写明跳过项和风险。
5. 再接前端派发、跨主机租约和 COS Android 前缀；分别验证设备/账号并发被拒、runner 与 PC 实例不串扰、Android 对象可读回且无 PC namespace 写入。

验收条件：`preflight` 无任何登录、session 写入、reload、导航或状态变更；`prepare-session` 的副作用逐项显式且有 `/me` 同账号验证；同一个账号状态和设备活动跨阶段不漂移；run 事件足以还原 session 是复用、恢复还是登录；任何配置身份不符、Unity/壳归属未知、设备并发或清理不明均 fail closed。
