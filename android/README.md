# Android Hybrid 测试

整体迁移依赖和统一产品需求见 [移动端迁移接口总清单与统一提单](docs/移动端迁移接口总清单与统一提单.md)。

当前完成度、PC 占位桩与分批依赖见 [全量迁移台账](docs/全量迁移台账.md)。

框架职责、行业实践取舍及当前缺口见 [Android 测试框架设计](docs/Android测试框架设计.md)，本次落地与验证见 [框架实施进度](docs/Android框架实施进度.md)；后续脚本遵循本目录 `AGENTS.md` 与 `../.codex/skills/rn-android-framework/SKILL.md`。

补充资料：[连接整合](docs/Android真机连接整合指南.md)、[G0 现场记录](docs/G0真机前置记录.md)、[walk-coach 调研](docs/walk-coach移动端调研.md)、[intro 运行结论](docs/本次intro运行结论.md)。上述现场结果按各文档时间和限制解读。

本目录独立于 PC 的 `test/`。执行目标是已安装 Hybrid App，设备、账号和证据必须隔离；PC 代码及断言作为只读来源，不能把复制、跳过或缺少权威状态当作通过。

`npm run check:framework` 离线检查 Android spec 与合同结构，`npm run test:framework` 测试框架基础，`npm run preflight:readonly` 执行只读设备前置（配置见框架设计）；`npm run inventory` 可选地只读当前 PC spec 和对应断言，生成包含来源哈希、flow 依赖和 Android 静态迁移状态的本地清单。设备结论只看对应 run，清单不代表用例通过。`npm run list` 只发现 `android/specs/`。单设备、单账号串行，不使用 PC runner。

[序章迁移记录](docs/ROW-012-014迁移调研.md)记录共用断言和设备适配。登录/会话由 Playwright `globalSetup`（`framework/session-bootstrap.mjs`）每次运行做一次框架前置并写入 `framework-login.json`：优先复用已有/缓存会话，仅缓存失效时由框架 API 登录一次，后续脚本与 run 复用登录状态；spec 不再实现登录。S1 起点归一化不再按 pristine 或 oracle 结果跳过 reset：若 Unity 前台先走产品正常 UI 离场，再由 `flows/prison-reset.mjs` 执行一次 Admin `gm.guide.reset(ADMIN_GM_GUIDE_MODE_RESET_PRISON)` + profile/seat 回读 + API 建角，最后才进入红名号 intro（与 PC `preparePrisonStory` 一致）。当前序章 spec 执行链为 S0 环境/账号 → S1 起点归一化 → S2 真实触控走位+live reach → **S2b 面向动作**（`flows/face-action-stage.mjs` 共用接口 + `device/face-adapter.mjs` + scrcpy 真实拖动，需相机 `camPitch≠0` proof、右半屏空白安全区和相机/身体容差回读）→ S3 ROW-012 首次对话（以 S2b 通过为前置）→ **S3b 移动端后续**（`runQaWalkToTarget` 带 `orient` 在手指抬起间隙用同一面向算法朝路线 lookahead 校准相机/人物 → 到 `exit_e` 后再用 `runFaceActionStage({targetId:'exit_e'})` 面向 → QA `ctl.interact` + 真实 tap `乘艇离开` → 等 motel）→ S4 收尾；当前 APK 缺剧情 oracle 字段时对话阶段仍以 `oracle-invalid` 停止。

面向动作的通用接口、CLI 帮助与真机/离线证据见 [Android NPC 面向动作链](Android-NPC-面向动作链-face-action.md)。独立真机入口 `node android/scripts/face-verify.mjs --help` 或 `npm run face:verify -- --help` 会打印用途、边界（不登录/reset/TP/走位/对话）、环境变量名、输出文件与退出码；`--help` 不要求 runId 也不操作设备。

步行途中朝向与到站面向：`flows/face-walk-orient.mjs` 复用 `runFaceActionStage` 对 `flows/walk-geometry.mjs` 返回的 `aim` 世界点做相机/人物对齐（仅 `walk-coach` 在 `!hold` 手指抬起时按 `headingErrorRad > 0.35` 触发，失败 fail-closed），`device/face-adapter.mjs`/`flows/face-action-stage.mjs` 的 `targetId` 已通用化（默认 `tattooist`，支持 `exit_e` 与 `route-lookahead`）。基于设备当前状态、不退出不 reset 的续跑入口：`node android/scripts/mobile-dock-continue.mjs --confirm`（真实走位/面向/交互/乘艇，并在壳恢复时记录只读 URL/journal 诊断；结果写入 `.reports/runs/<runId>/`）。注意：设备若安装的是 2026-12-18 13:50 之前的旧包（早于源码 commit `3c654e7f04` 壳重建恢复 `resume=1` 修复），乘艇后会在 lobby 停止而不能到达 motel。

对话状态推进 debug 入口：`node android/scripts/dialogue-debug-verify.mjs --confirm`。不登录/reset/TP/走位、不直接调用 `talk.outcome`，会用真实 UI 推进当前 live 对话（可能改变 `guide.done` 到下一任务状态）：`flows/prison-broker.mjs` 的 `stateOnly` 模式不做任何文本校验，按 QA 状态策略（`inter:tattooist/speak`、首个可见且未禁用/未锁定答案、index 顺序）用 QA rect 真实 ADB tap，逐步核验状态（对话开/关、答案结构、`guide.done` 增量）直到任务状态推进或对话关闭；说话人/台词/选项/按钮文本只作为 `textInfo` 记录。interface 模式 QA-only `readUi`（无 DOM）、overlay `ctl.interact` 打开、`cleanup` 用 overlay `close_panel` 关闭；证据与本地原始截图在 `.reports/runs/<runId>/`。

### 一键连接与持久化配置（`rn.cmd`）

首次连接/换设备后执行一次 `connect`，设置保存到本机 `.config/android.json`（已 gitignore，只存路径/串号/包名/显示与摇杆校准，不存账号/密码/token/openid；串号不回显）；之后不再需要手写 `RN_ANDROID_*` 环境变量：

```powershell
.\android\scripts\rn.cmd connect --adb '<adb.exe>' --scrcpy '<scrcpy-server.jar>' --display 2376x1080 --stick-x 327 --stick-y 797 --stick-radius 96 --flat-y 8.4
.\android\scripts\rn.cmd doctor              # 只读检查配置/ADB/设备/包/QA provider/前台/工具
.\android\scripts\rn.cmd preflight           # 只读前置（RedName 需在前台）
.\android\scripts\rn.cmd face --confirm-drag # 真实拖动面向验证（必须显式确认）
.\android\scripts\rn.cmd spec --confirm-run  # ROW-012-014 全流程（必须显式确认）
.\android\scripts\rn.cmd --help              # 命令、选项、配置优先级与示例
```

实现与离线测试：`framework/device-config.mjs`、`scripts/rn.mjs`、`scripts/rn.cmd` 及对应测试；详细说明见 [Android 真机连接整合指南](docs/Android真机连接整合指南.md)。

Android 账号配置、token 缓存维护、PC 身份隔离及公共 fixture 用法见 [鉴权与建角前置](docs/鉴权与建角前置.md)。

独立的 `npm run walk:probe` 默认为只读遥测探针。评审见 [Android walk-coach 方案与评审清单](<docs/Android walk-coach 方案与评审清单.md>)，运行方法见 [Android 探针与 walk-coach 接入](docs/Android探针与walk-coach接入.md)。

序章前置按 [Android 前置复测记录](docs/Android序章前置与验证边界.md) 执行。壳内 `flows/account.mjs` 的 API 登录已在真机验证，独立 Node 登录不能代替手机登录；`flows/verdict-receipt.mjs` 是本地收网回执的可复用组件，单独实机调用仍待验证。GM 重置会清空序章进度和州服归属，仅在授权范围内执行。凭据不写入证据。







本机只读 runner 雏形可用 `npm run serve:local` 启动；默认只绑定回环并自动选端口，当前仅支持只读 preflight。前端和 COS 接入分别见 `integration/frontend/TODO.md` 与 `integration/cos/TODO.md`。

