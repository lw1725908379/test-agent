# Android 框架实施进度（2026-12-18）

框架设计见 [Android测试框架设计](Android测试框架设计.md)。本次完成基础组件，不代表全部框架或业务链已验收。

## 已实现

- `framework/lease.mjs`：本机排他租约，不抢占未知锁；非跨主机租约。
- `framework/run.mjs`：唯一 run 目录、阶段 JSONL、原子元数据与结果；零测试、skip 和失败不计 passed。
- `framework/artifact-key.mjs`：独立 Android COS 键构造与路径校验，不执行上传。
- `flows/account.mjs`：保留默认 PC 隔离检查，新增显式 Android 独占声明模式；`scripts/preflight.mjs` 与 `intro-standalone.mjs` 使用独立模式。旧 fixture、walk 和 prelude 仍需迁移。
- `scripts/preflight.mjs`：严格只读的设备、provider 和当前壳/Unity 绑定核验；壳前台只核验现有 session 的 `/me`，不恢复、不登录、不重载；Unity 前台时 test origin 独立标为未验证。QA forward 清理失败上报。session 恢复/登录仍由 intro 流程处理，独立 `prepare-session` 尚未实现。
- `npm run check:framework`、`npm run test:framework`；Node >=22。报告存 `.reports/runs/<runId>/`，不会覆盖同名 run。`runner/server.mjs` 提供仅回环、仅只读 preflight 的本机 API 雏形；前端与 COS 目录只含 TODO。

## 验证

框架静态检查通过；框架测试 9 项、账号/intro/QA 回归 30 项通过；本机 HTTP 冒烟正确返回 `env-block`。未声明账号独占时 preflight 生成 `env-block`、退出码 2，证据 `.reports/runs/framework-blocked-20261218-03/`。迁移后的 intro 已完成实机复核，细节见下节。严格只读 preflight 的这次改动经代码检查与离线回归，没有在该实机 run 里执行。

## 未完成

旧入口对 PC 配置和 admin 的依赖、Android 两条 session/token 读取路径、全入口统一租约/报告、QA 轨迹 reader、前端调度、业务执行服务、持久队列、COS 上传与读回、跨主机租约和真机全链路均未完成。部分现有 spec 仍为阻塞桩；`--list` 和离线通过不代表业务通过。

## 本次源码 SHA-256

| 文件 | SHA-256 |
|---|---|
| `framework/lease.mjs` | `71464e6feb0c44b3e414af9de9589b1e00831a9e528eea07131767c5201fbf6d` |
| `framework/run.mjs` | `94caf95adb04a45ee9e1590db0c23ea058e7ba9b757107c21301912eadd4b0fb` |
| `framework/artifact-key.mjs` | `513f9bae9ed43805635e3afe5acf93fda3dd38f6f9f2c817678feabc449ddf1d` |
| `scripts/preflight.mjs` | `8038a72db5a34400015cd50620ad7b10c0036237e6c94ed8b3dcfc6a4990070c` |
| `flows/account.mjs` | `12be914a69154bf242d582fa7cd2d3f8179c10d87184c8139f8dcbee9cb8f01e` |
| `device/qa-diag.mjs` | `630ea7057c66213a36c73c5616ed36733b3d48d06c125358a7041d7a88e75727` |
| `scripts/intro-standalone.mjs` | `e0346638de7814b54e5c1c4700add7bef2464338726a43a61418f901693df184` |


## 迁移后 intro 实机复核（2026-12-18）

ADB 恢复后一台授权设备、壳前台、QA provider 齐全。执行 `intro-migration-verify-20261218-02`：Android 独立身份模式核验会话并复用已有角色（`aliasAttempts=0`，未重置）；调用现有 intro 流程，`prison.enter` 返回 HTTP 200、业务 code 0、座位 `ACTIVE`，随后 Unity Activity 和 QA `hybrid-scene` 同账号连接在稳定窗口就绪。readiness 前 9 次等待初始化，第 10 次开始通过并连续 3 个样本稳定。最终 run `observed`、清理 passed；未触控/GM/reset。该链路保留既有角色复用、intro 回执/座位和 Unity readiness。脚本在实机 run 后移除了重复的登录请求计数赋值；此无行为变化的清理后，`node --check` 和账号/intro/QA/readiness 30 项回归通过。证据 `.reports/runs/intro-migration-verify-20261218-02/{run.json,run.jsonl,result.json}`。

run 事件未单独记录认证状态，故 `run.jsonl` 可直接证明角色复用及 `aliasAttempts=0`，但不能还原 session 是复用、恢复还是登录；需按[环境准备与前置抽取方案](Android环境准备与前置抽取方案.md)补充脱敏认证阶段事件。剧情业务字段没有作为本次断言，故不是故事用例 passed，也不是 P0 轨迹样本或 P2 寻路通过。
