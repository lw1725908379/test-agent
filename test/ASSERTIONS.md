# test 断言、校验、跑测日志与证据梳理

> 适用范围：`test/` 主链路（Playwright + CDP 常驻浏览器）
> 更新：2026-12-11
> 相关：`test/DESIGN.md`、`docs/redname-workflow/经验与迭代.md`、`AGENTS.md`

---

## 1. 总览：四层

| 层 | 载体 | 作用 |
|---|---|---|
| 契约断言 | `specs/ROW-*.assert.json` | 用例期望与断言的可审阅契约，静态可校验 |
| 运行时断言 | `specs/*.spec.mjs` 里的 `expect` | 真实执行判据（状态/结构/时序） |
| 静态校验 | `npm run assert:check`（4 个 checker） | 防契约漂移、evaluate 未定义变量、坐标/站位、录制参数 |
| 运行日志/证据 | `test/.reports/`、`recording/reports/` | 结果、失败截图/trace、审计日志、可交付报告 |

---

## 2. 断言

### 2.1 契约断言（35 份）

- 规模：**35 个 `assert.json`，292 条 assertion**
  - `hard` 236 / `soft` 22 / `info` 34（`info` 只记录、不参与硬判）
- 常用 op：`eq` 163、`includes` 37、`gt` 33、`match` 19、`gte` 18、`notIncludes` 11、`unchanged` 8、`near` 2、`increased` 1
- 高频 oracle：`menu.actions` 13、`panels` 9、`panel.ids` 9、`guideDone` 8、`prompt.title` 7、`identity` 7、`quest` 6、`hasLiveInter` 6、`door.state` 6
- 必填/约束：
  - `schemaVersion=1`、`caseId`、`spec`
  - `expected[]` 非空、`assertions[]` 非空
  - `expectedIndex` 必须覆盖全部 `expected`
  - `caseSource` 存在
  - `stateFields` 必须是已知状态字段
- 断言实现要匹配 op：`gte→toBeGreaterThan(OrEqual)`、`eq→toBe/toEqual/...`、`includes→toContain/includes`、`near→Math.abs/toBeCloseTo`（`check-assertions` 静态核对）。

### 2.2 运行时断言（spec 内）

- 约 **125 处** `expect`（含 `expect.poll`、`expect.soft`、`toHaveProperty`、`toHaveLength`、`toBeGreaterThan`）。
- 常用模式：
  - 状态轮询：`await expect.poll(() => readXxx(...).field).toBe(...)`（避免固定 sleep）
  - 契约形状：`assertPanelStateShape` / `assertBagStateShape` / `assertVehicleStateShape`（缺字段立即失败）
  - 软断言：文案/提示类用 `expect.soft`，硬判据用产品权威状态
- 状态读取契约（字段数）：
  - `PANEL_STATE_KEYS=25`
  - `BAG_STATE_KEYS=33`
  - `VEHICLE_STATE_KEYS=40`
  - `MASK_STATE_KEYS=16`
  - `DOOR_STATE_KEYS=5`
  - `LOOT_STATE_KEYS=5`
  - `IDENTITY_STATE_KEYS=16`
- 注意：`check-assertions` 的 `ALL_STATE_KEYS` 目前只合并前 6 类，**IDENTITY/ACTION 未纳入**（静态盲区）。

### 2.3 skip 协议

- 允许的 `skip.kind`：`scene` / `input` / `state` / `inventory` / `oracle` / `ui`
- 运行期 skip 文案：`data-precondition: ...`、`already-complete ...`
- `ui` 已标记为“不推荐”（当前 ROW-019/020/021 有 3 条告警）
- `--strict` 会把任何 skip 判失败，用于 0 skip 验收

---

## 3. 校验（静态）

`cd test && npm run assert:check` 串行跑 4 个 checker：

| checker | 规则 |
|---|---|
| `check-assertions.mjs` | spec↔assert 成对、schema、expected 覆盖、oracle 白名单、op/value 类型、matcher 对应、状态字段存在、skip 分类模式 |
| `check-eval-vars.mjs` | `page.evaluate` 内未定义标识符、导入标识符被本地声明遮蔽、catch 参数误报 |
| `check-coord-guard.mjs` | 硬编码坐标用于 TP/站位必须有场景门禁；spec 禁止裸 `gm.teleport`/`findStand`；TP 必须配合朝向校验 |
| `check-capture-params.mjs` | 录制参数单一来源：`obs=5 / action=30 / chunk=6 / 1280×720`，sidecar/导出/编排一致 |

最近一次结果：`assertion contracts OK: 35`、`eval-vars OK: 86 evaluate blocks`、`capture-params OK`、`coord-guard OK: 72 files scanned`。

### 运行期门禁（不是静态）

- `fixtures.mjs` beforeEach：只在场景内有 loc 时做 `waitMapLoaded`；pending 超时 → `data-precondition` skip；>8s 记 `pending-wait`
- `guard.mjs`：`act()` 前强制门禁（地图/遮挡/残留按键），同一 run pending >2 次升级为 `[env]` 失败
- `ready.mjs` / `start.mjs`：`waitSceneReady` / `waitMapLoaded`（loading hidden + server + player + canvas + 稳定窗口 + loc）
- `afterEach`：松键 → 跑 cleanup 队列 → guard 统计 → 关残留面板

---

## 4. 跑测日志与报告

### 4.1 Playwright 原始产物

`test/.reports/`

| 文件 | 内容 |
|---|---|
| `report.json` / `report.xml` | 最近一次原始报告（会被覆盖，靠归档保留） |
| `env.json` | 环境来源（不含凭据） |
| `artifacts/<test-id>/` | 失败 trace、截图、`testInfo.outputPath` 附件 |

配置：`trace: retain-on-failure`、`screenshot: only-on-failure`。

### 4.2 编排归档

`recording/reports/`

| 文件 | 内容 |
|---|---|
| `<batch>-summary.md` | 人读汇总：每组计数、skip 原因表、逐条 status/耗时/error |
| `<batch>-summary.json` | 机器读：groups/rows/skips/totals |
| `<batch>-<组>.json/.xml` | 每组归档的 Playwright 报告（P/B/A/C 各一份） |
| `<batch>-<组>.log` | 该组实时输出（enter-loc、Playwright stdout、skip） |
| `<batch>-preflight.log` | 前置/close-panels |
| `index.jsonl` | 归档索引（runId/stats/files） |

### 4.3 审计/过程日志

| 文件 | 内容 |
|---|---|
| `ui-actions.jsonl` | 自动点击/视觉兜底的决策 |
| `cleanup.jsonl` | GM/临时物品回收 |
| `scene-switch.jsonl` | 每次切图（how/ms/rebuilt） |
| `session.jsonl` | openid 切号/重置/守卫拒绝 |
| `keep-chrome.log` | 浏览器宿主心跳/重启 |

### 4.4 可交付报告

```bash
cd test
node scripts/build-report.mjs --batch=<batch>
```

输出 `recording/reports/<batch>-bundle/` + `<batch>-bundle.zip`：
`report.md/html`、summary、组报告、日志、失败证据（不含 trace.zip）。

`scripts/aggregate-reports.mjs` 可跨历史报告聚合每个 ROW 的首跑/首过/最近状态/跳过原因。

---

## 5. 记录与证据

- **单条用例证据**：`testInfo.attach(...)` + `testInfo.outputPath(...)`（约 129 处）；失败时自动留截图和 trace。
- **通过用例**：默认不留截图（only-on-failure），只有 attach 的 JSON/日志。
- **录制链路**：`tools/recorder/`（录制器，不入库）→ `recording/`（本地证据，gitignore）；Lumine2 原生数据走 `session:lumine2`。
- **case-packs 链路**：`case-packs/<ID>/` 七件套（case/instruction/prompt/success/verifier/config/runbook），证据在 `case-packs/_batch/session-<runId>/` 或包内 `evidence/`。
- **不入库**：`recording/`、`test/.reports/`、`test/.env.local`、`.codebuddy/`、`docs/`。

---

## 6. 交接注意（当前实际状态）

1. `292` 条契约断言里 `info` 34 条不参与判定，别把它当硬判据。
2. `IDENTITY/ACTION` 状态字段未进 `ALL_STATE_KEYS`，相关 spec 的字段拼写错误静态查不出（已知盲区）。
3. `ui` 类 skip 已不推荐（ROW-019/020/021 有 3 条告警），新用例不要再用。
4. `--strict` 用于 0 skip 验收；当前 P 组会因 `already-complete`/档案状态失败，属预期。
5. 报告只看 `test/.reports/report.json` 会被下一次覆盖，必须看 `recording/reports/<batch>-summary.*` 或组归档。
6. 失败先看 `summary.md` 的 skip 原因/error，再看 `artifacts/<test-id>/` 的截图与 trace。
7. 录制器/证据目录不在仓库里，换机器不会自动带过去。
