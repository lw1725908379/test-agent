# AND-ROW-012-014 / AND-ROW-019-032 迁移实测结论

2026-12-19。按 CodeBuddy 两层组织无人值守执行：mapper → dev → verifier → device-runner → 归因 → D 修复 → 新 runId 复验。本文只记录**本轮新产生的事实与证据路径**；plan 已登记的产品权威投影与能力缺口不重复展开，见 `android/.reports/pm/codebuddy-org-20261219/plans/AND-ROW-012-014.md`、`AND-ROW-019-032.md`。

## 交付文件（sha256）

| 文件 | sha256 |
|---|---|
| `android/specs/ROW-012-014.spec.mjs` | `3527a7aa5352cf958eef92b73e1893ff5fedfc49f5e383152542fb6b45657aa7` |
| `android/specs/ROW-012-014.assert.json` | `c5179e17dbe56f8e30409598c0426fb53eef81f9e32d73cb519a9935176c2061` |
| `android/flows/row-012-014-action-provider.mjs` | `d37365602fe2c10b21a70199a358f973a4adca26caaccbe259370885c52806d8` |
| `android/specs/ROW-019-032.spec.mjs` | `caa0f206b1955c6c2708774221f0502ddad94cc0887089f8e3372f0e4ec7f92d` |
| `android/specs/ROW-019-032.assert.json` | `5f113de3cfa99a544e9432043fd7d8077e1a980721a5cbdb50755e8e48d67de4` |
| `android/flows/row-019-032-contract.mjs` | `dce1a236c14099a5e439b0d8b9b672a8a96718846ca4605d0d32cc08451d421c` |

## 离线门

`node --check` 4/4、`JSON.parse` 2/2、`tools/check-framework.mjs` 8 specs/contracts、单测 **61 passed / 0 failed / 0 skipped**、57/57 行号映射、无 `test.skip`/`fixme`、修复专项 8/8。回执 `android/.reports/pm/codebuddy-org-20261219/builds/{offline-gate-20261219,reverify-gate-20261219}.json`。

## 实跑

入口：`RN_ANDROID_RUN_ID=<id> <node> node_modules/@playwright/test/cli.js test --config playwright.android.config.mjs specs/ROW-012-014.spec.mjs specs/ROW-019-032.spec.mjs`（`<node>` = `C:/Program Files/Adobe/Adobe Creative Cloud Experience/libs/node.exe`；未启动 PC runner）。

| runId | 结果 |
|---|---|
| `migration-20261219-1805` | 门禁 blocked（forward 占用归属待裁决），未跑测 |
| `migration-20261219-1810` | `--list` exit 0；实跑 exit 1：2 tests 执行、**0 skipped / 0 passed / 2 failed**；暴露 ROW-012-014 原因码分类缺口 |
| `migration-reverify-20261219-1815` | `--list` exit 0；实跑 exit 1：2 tests 执行、**0 skipped / 0 passed / 2 failed**；修复生效 |

复验逐 spec 落盘结论（`result.json` 与 `report.json`、`verdict.json` 三方一致）：

- `ROW-012-014`：`env-block` / `env-block: walk-device-required`（修复前为 `failed` / `story-run-failed`），最早失败 `walk-motion.mjs:99`
- `ROW-019-032`：`env-block` / `env-block: row019032-reset-lenny-scene-unavailable`，最早失败 `spec.mjs:155`
- 两者 `touchRequests=0`、`tpRequests=0`、`businessPass=false`；**0 业务通过、不构成销项**

D 修复内容：`ROW-012-014.spec.mjs` 新增 `DEVICE_ENV_REASONS` 与 `classifyEntryError`（裸设备原因码归一为 `env-block: ...`，未知错误仍落 `failed`），9 个 `specLocation` 由 354–362 同步到 384–392；未放宽断言、未补零、未加 skip。

## 裁决与收尾

`tcp:8117->tcp:18790` 的 OwningProcess 只能定位到 `adb.exe`（PID 36784），无法定位脚本 owner；按「不删除/不复用/不接管」保留。`intro-standalone.mjs` 的 forward=0 门禁不适用于零设备动作 spec 实跑，`qa-diag.mjs:10,163,320-325` 支持与已有 forward 共存，据此解除上轮门禁。

复验收尾：创建 forward 0 / lease 0 / 进程 0 / QA GET 0 / 触控 0，既有 forward 仍为 1 且未触碰，`.secrets/android-exclusive.lease` absent，前台仍 `HybridUnityActivity`。证据 12 个文件均在 `android/.reports/runs/migration-reverify-20261219-1815/`。

## 证据索引

`android/.reports/pm/codebuddy-org-20261219/{plans,builds}/`；`android/.reports/runs/{migration-20261219-1805,migration-20261219-1810,migration-reverify-20261219-1815}/`；`docs/redname-workflow/经验与迭代.md` 2026-12-19 条目。未改产品与 PC 合同，未提交/推送。
