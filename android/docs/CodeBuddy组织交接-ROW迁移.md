# CodeBuddy 新组织架构交接：AND-ROW-012-014 / AND-ROW-019-032 迁移与实机跑测

状态：**组织与门禁验证通过，交接生效；两个业务目标的迁移与实机跑测按本文件派发**。2026-12-19。用户口径优先：不使用 gpt、用 DeepSeek 与 hy；各 agent 结合 PC 探索经验、产品源码与已实机跑测证据，不重复造轮子/踩坑；真机访问无需逐次人工授权，可实时测试获取真机数据。本文不授予产品代码改动、账号凭据披露或提交/推送权限。

## 1. 组织与派发口径

沿用 `android/docs/CodeBuddy组织架构方案.md` 的**两层扁平化**组织：主线程 LD 唯一裁决（目标/范围/互斥写集/资源 lease 门禁/独立复核/最终验收），平级子 agent 执行工作包，**子 agent 不可嵌套派发**。5 个 `subagent_type` 已在当前会话实证可派发（只读 smoke 5/5，无需重开会话）。

| 角色 | 工序 | 本轮工作包 |
|---|---|---|
| `rn-android-ledger` | 台账/RAID/证据索引 | 状态登记、回执与证据索引（只登记不裁决） |
| `rn-android-mapper` | 产品 A 调研与 plan | 已交付两份 plan（见 §4） |
| `rn-android-dev` | 开发 B / 测试开发 D 离线部分 | 按已确认 plan 的最小离线交付，互斥写集 |
| `rn-android-verifier` | 静态与离线判证 | 离线门、命令/退出码/最早失败 |
| `rn-android-device-runner` | 测试 C 唯一真机验收 | 真机只读跑测、同 run 取证与判读 |

模型不绑定角色：LD 决策档 `deepseek-v4-pro-ioa`、复核档 `deepseek-v4.1-flash-ioa`、批量执行档 `hy4flash`（用户「hy 免费」口径）；参数被接受不等于底层 Provider 路由已核验。派发合同写在 `Agent` prompt 里（输入、允许路径、交付物、预算/期限、停止条件、证据等级），不实现 mailbox/ACK；`TaskCreate/TaskUpdate/TaskList` 维护状态与 RAID。

## 2. 资源与证据现状（交接基线）

- 唯一设备 `device`、USB 调试授权已恢复；前台 `com.lqoasispteltd.redname.hybrid.dev/com.forgeax.packager.chromium.HybridUnityActivity`、唯一 PID 1；`QaDiagMainProvider`/`QaDiagUnityProvider` 均存在；收尾 `adb forward --list` 活跃 0、`.secrets/android-exclusive.lease` absent。
- `intro-org-20261219-1752`：`android/scripts/intro-standalone.mjs` 得 `unity-bound-p0-pending`，登录/建角/触控/reset/GM 请求均 0，shell 与 lease 清理 passed。
- `inspect-entities-20261219-1753-org`：只读诊断 `passed / readonly-inspection-complete / cleanup passed`；前后绑定 stable（prison / wireEpoch=2 / initLoadGen=1 / locSeq=1 / generationPresent=false）；`__qa/stand?id=tattooist` stand `(64,8.4,17.95)`、navFallback、pathReachable=true、pathLength 39.75、target `(64,8.5,17)` radius 2.8；`__qa/entities` npcs=1 / containers=0 / interactables=11，tattooist 在 interactables 而非 npcs。
- 复用要点（避免重复踩坑）：Node `execFileSync(adb,['devices'])` 偶发空列表属 daemon 启动时序，先跑一次 `adb devices` 预热；`inspect-entities.mjs` 需 `RN_ANDROID_ACCOUNT_EXCLUSIVE`/`RN_ANDROID_NO_LOCAL_PC_ACCOUNT`/`RN_ANDROID_ENVIRONMENT_VERIFIED` 三个声明；`HybridUnityActivity` 未导出、不能由 `am start` 拉起，须用 intro 入口；本机 `node`/`adb` 不在 PATH，用显式路径。
- 共享资源单 lease 仍适用：设备、账号、Unity PID、QA forward、scrcpy/触控、Admin、runner、realm、证据目录、runId 唯一 owner；并发配额不代表服务端状态隔离，不接管/关闭其他 agent 进程。

## 3. 输入合同与冻结基线

| 目标 | PC 合同 | Android 现状 |
|---|---|---|
| AND-ROW-012-014 序章链 | `test/specs/ROW-012-014.spec.mjs`（327 行）、`.assert.json`（144 行） | `android/specs/ROW-012-014.spec.mjs`（331 行）为**离线编排骨架**，无 action provider；另有 `ROW-012.spec.mjs` |
| AND-ROW-019-032 火烈鸟礁主线 | `test/specs/ROW-019-032.spec.mjs`（737 行）、`.assert.json`（86 行） | `android/specs/` **无对应实现** |

PC `test/`、产品 `/d/codes/redname`、服务端只读；Android 是独立模块，不启动 PC runner。产品源码/服务端 HEAD 与部署包的对应关系仍待核对（plan B 冻结基线：产品 `0af21ba48c`、服务端 `c4dbbdd0`；plan A 记录产品 HEAD 从 `c911bce5` 漂移）。

## 4. 两份 plan 与关键结论

- `android/.reports/pm/codebuddy-org-20261219/plans/AND-ROW-012-014.md`（223 行，SHA-256 `32ef1c17…`）：从 case 源重建 S0/A1–A4/A8/Z 链与 A1–A9 判据；可复用 intro/inspect/oracle/走位/broker/编排骨架；**关键阻断 D-Oracle**——当前 APK `qaReadonlyDiag.ts:224-234,622-707` 不输出 `guide.flags.kol`、`player.stats.*`、`authoritative`，稳定 `oracle-invalid`，产品补投影前不能产出业务 passed，只能做只读视觉探索、不计销项；另有 A3 soft/hard 口径冲突、本批次无 `dispatch.json`/`source-A.json`/claim 等决策项。
- `android/.reports/pm/codebuddy-org-20261219/plans/AND-ROW-019-032.md`（366 行，SHA-256 `97d132b6…`）：逐步对照 S0–S8 与产品 `guide.ts`/`garage.ts`/`bank.ts`/`motelV2.ts`/`vehicle.ts`；A1–A15 中 A6–A15 未被 `assert.json` 登记、5 条 `specLocation` 行号早 14 行；**能力缺口 D1–D13**（无 `RESET_LENNY`/切场、无 motel 走位实测、TP 被阻断、无驾驶 A* 与摇杆闭环、无 ≤3s 冲线长按预算、无州地图读回与点击、无脱敏截图链等）；分阶段 P-0…P-8，其中 P-6 驾驶、P-7 冲线/州地图必须先补能力；附 M1–M27 来源矩阵与 `[源码]/[离线]/[实测]/[用户]` 标注。

两份 plan 均明确「未把未实现能力写成已完成」，且都要求区分源码、离线、真实实测与用户反馈。

## 5. 派发顺序与门禁（ABCD）

1. **调研/plan（已完成）**：两个互斥 plan 工作包，写集互不重叠，LD 复核哈希与结论等级。
2. **离线实现（开发 B/D）**：按 plan 的「本轮离线可交付」项做最小改动，写集由 LD 指定且互斥；不删断言、不用 skip 洗绿、不标真机通过；交付改动范围、源哈希、静态/离线校验命令与退出码、交 C 的证据要求。
3. **离线验证（verifier）**：只跑 LD 逐条列出的离线命令/测试，完整保留 passed/failed/skipped 与最早失败；不改断言/产品/业务口径；不把配置显示或 mock 当真机通过。
4. **真机跑测（测试 C）**：LD 确认独占 lease 与用户常态许可后串行；按 `android/docs/Android迁移ABCD流水线.md` 门禁核 test、App、账号、诊断新鲜度、输入与脱敏；逐点读独立判据，保留本次 run 的 `run.json`/`report.json`/`result.json`/`run.log`/`proof.json`、脱敏截图与清理结果；**只读观测不构成销项**。
5. **归因迭代**：按最早异常交回 D 最小修复 → 新 runId 复验，不沿用旧通过；产品/设备/权限/判据缺口单列阻塞交 LD，不重复空跑。

销项底线：逐 case passed、业务行无 skipped、硬断言与截图齐全、同 run 权威读回与清理核验完成；顶层 passed/exit 0、全 skip、旧证据、HTTP ACK、UI 显示均不足。全 skip 零容忍。

## 6. 已验证 / 未验证

已验证：两层组织与 5 个 `subagent_type`、双模型只读派发、互斥写集与「验不过→修复→复验」闭环、角色定义无模型绑定、真机常态访问链路（intro → Unity 前台 → QA 只读诊断）、环境层实时真机数据。

未验证：`TeamCreate`/`SendMessage` 常驻模式；模型底层 Provider 路由与免费额度；`android/pm/` 队列骨架实际写入；ABCD 真机销项五件套（`android/.reports` 下无 `proof.json`）；剧情权威字段投影、车辆/驾驶/冲线/州地图等 Android 能力；两份 plan 中标注的全部待验证项与决策项。

## 7. 证据路径索引

- 方案与执行记录：`android/docs/CodeBuddy组织架构方案.md`（§1–§11）、`.codebuddy/agents/README.md` 及 5 个 `rn-android-*.md`
- 组织落地回执：`android/.reports/pm/codebuddy-org-20261219/plans/org-queue-mapping.md`、`builds/org-role-definitions.json`
- 本轮 plan：`android/.reports/pm/codebuddy-org-20261219/plans/AND-ROW-012-014.md`、`AND-ROW-019-032.md`
- 真机 run：`android/.reports/runs/intro-org-20261219-1752/`、`inspect-entities-20261219-1753-org/`
- 经验回流：`docs/redname-workflow/经验与迭代.md` 的 2026-12-19 迁移可行性条目
- 流水线：`android/docs/Android迁移ABCD流水线.md`、`Android迁移PM调度与Agent指令.md`、`Android测试框架设计.md`、`Android真机连接整合指南.md`
