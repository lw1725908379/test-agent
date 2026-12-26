# 剧情 oracle 适配合同（QA 只读，ROW-012–014）

> 本文是 Android 测试仓的只读适配合同。产品 `D:/codes/redname`、server、PC `test/` 只读参考，均不改动。实现文件 `device/qa-story.mjs`，离线测试 `device/qa-story.test.mjs`。

## 目标

为 ROW-012–014 的剧情断言提供一个「可用/不可用」的只读剧情快照，同账号、同 QA agent、同连接、同场景、同角色且新鲜度可验证时才返回可用。旧 logcat reader `device/story-diagnostics.mjs`（`RnQaStoryV1`）与本次新 QA 通道完全分开，不共享状态、不互相兜底。

## 权威来源（只认可以下字段）

| 需求字段 | 权威来源 | 判定 |
|---|---|---|
| `kol` | QA status `guide.flags.kol` | 必须存在且为非负整数 |
| `guide.done` | QA status `guide.done`，且 `guide.authoritative === true` | 必须权威；`false`/缺失/非字符串数组为 `oracle-invalid` |
| `prison_spit` | QA status `player.stats.prison_spit` | 必须存在且为非负整数 |
| `prison_escaped` | QA status `player.stats.prison_escaped` | 必须存在且为非负整数 |
| `reach.<target>` | 逐目标 `queryStand`（`/__qa/stand?id=<target>`） | 由 `tpCheck.canInteract` 转换，不走 status |

禁止把缺失字段默认为 0 或空数组；禁止用 `guide.done` 的 `profile`/`seat` 错位来源当作权威。若产品 status 的 `guide.done` 未携带 `authoritative` 标记或明确来源，测试侧必须 `oracle-invalid`，不得猜测。

## 权威读取通道（关键）

`projectQaStatus` 会把缺失的 `locSeq` 折叠为 0、丢弃 `guide.authoritative` 与 `guide.flags`、并把缺失的剧情字段判为 null，因此**剧情字段与 realm 字段的存在性必须从 raw status 读取**（`extractQaStorySnapshot` / `extractQaRealmBinding`），不能只靠投影结果。这样「缺失」不会被投影成一个合法的 0 或 null 而误判可用。

## 可用性门禁（全部满足才 `usable=true`）

- **代次字段有效性**：before/after 的 `connection.wireEpoch`、`initLoadGen` 必须为非负整数，`locSeq` 必须为正整数。缺失、`undefined` 或非法值直接 `oracle-invalid:generation-fields-invalid`，绝不因 `undefined===undefined` 或 `0===0` 通过。
- **status 就绪**：两个读数均 `ok=true`、`host.kind==='hybrid-scene'`、`host3dWorldReady===true`、`hasServer/routeReady/helloReceived===true`、`awaitingInit===false`。
- **账号绑定**：before/after 的 `connection.accountTag` 均等于 `sha256(openid).slice(0,12)`。
- **QA agent 代次**：before/after 的 `hybrid-scene` agentId 相同且唯一（ageMs<25s）。
- **连接绑定**：`wireEpoch`、`initLoadGen`、`locSeq`、`podId`、`serverGeneration` 前后一致。
- **realm 绑定**：raw status 的 `connection.realmScene`、`realmId`、`realmEpoch` 三个 key 必须存在（`realm-binding-missing` 阻断）。`realmScene` 必须为非空字符串且前后一致（`realm-scene-missing`/`connection-changed`）；`realmId`/`realmEpoch` 在 intro 可为 `null`（未分配州服），但非 null 时必须是合法字符串/有限数且前后一致（`realm-binding-invalid`/`connection-changed`）。
- **场景绑定**：`scene.locId` 前后一致且非空，且与 `connection.realmScene` 一致（`scene-realm-mismatch` 阻断）。
- **角色绑定**：before/after 的 `player.present===true`、`player.alive===true`、`player.id` 为正整数且前后一致（`actor-invalid`/`actor-changed` 阻断）。
- **时钟**：`monoMs` 前后均可读且 `after > before`（单调前进）；停滞为 `clock-stale`，缺失为 `clock-unverified`。
- **读样窗口门禁**：`readWindowMs = monoAfter - monoBefore <= maxWindowMs`（默认 5000ms），超限为 `read-window-stale`，用于检查设备侧 stand 查询窗口是否过期。
- **after-status 往返年龄门禁**：`afterStatusRttMs <= maxAgeMs`（默认 1250ms），超限为 `after-status-rtt-too-high`。
- **after-status 完整年龄门禁**：`afterStatusAgeUpperMs = afterStatusRttMs + readTailMs + cleanupMs <= maxAgeMs`（默认 1250ms），超限为 `oracle-invalid:after-status-age-too-high`。`readTailMs` 是 after-status 返回后到 core 读样结束（hostAfter + 最终 verifyUnity）的耗时，`cleanupMs` 是外层返回前的 forward cleanup 耗时。
- **stand 读样窗口门禁**：`standAgeUpperMs = 最早 stand 读取时刻 → core 读样结束 <= maxWindowMs`（默认 5000ms），超限为 `stand-window-stale`；它是独立预算，不与 `maxAgeMs` 混用。
- **stand 完整输出年龄门禁**：外层返回前重算 `outputAgeUpperMs = standAgeUpperMs + cleanupMs <= maxWindowMs`，超限为 `oracle-invalid:output-age-too-high`。
- **剧情字段完整**：`kol`、`prison_spit`、`prison_escaped` 必须是**非负整数**（不是仅 `!== null`；`undefined`/`NaN`/负值/小数/字符串都拒绝）；`guide.done` 权威且为字符串数组（`guide-done-invalid`/`guide-done-not-authoritative` 阻断）。
- **剧情稳定**：before/after 的 `kol/spit/escaped/guide.done` 完全一致（读取窗口内未变化）。

任一不满足 → `usable=false`，`reason` 为 `oracle-invalid:<首个 blocker>`，`state=null`。`state` 只有在 `usable=true` 时才构造为 `{locId, downstream:true, kol, spit, escaped, guideDone}`，可直接喂给 `flows/story-state.mjs` 的 `validateStoryState`。`usable` 的最终判定同时要求 `storyFieldsPresent`，因此 `guide.done` 或计数器为 `undefined`/缺失时绝不会执行展开。

## 样本年龄上界（精确语义）

- `afterStatusRttMs` 只覆盖 after-status 的 HTTP 往返，不含后续 host 读取、`verifyUnity` 与 forward cleanup。
- `afterStatusAgeUpperMs = afterStatusRttMs + readTailMs`（core 级），外层再叠加 `cleanupMs`，最终 `afterStatusRttMs + readTailMs + cleanupMs`；它单独用 `maxAgeMs`（默认 1250ms）校验，超限报 `after-status-age-too-high`。
- `standAgeUpperMs` 是「最早 stand 读取时刻 → core 读样结束」的 host 单调上界，由 `readQaStoryOracleCore` 用注入的 `now()` 计算；它把 stand 结果的最早读取时刻纳入时间上限，并用独立 `maxWindowMs` 校验（`stand-window-stale`）。
- `readQaStoryOracleCore` 返回的 `clock.outputAgeUpperMs` 是 core 级上界（等于 `standAgeUpperMs`，不含 forward cleanup）。
- 外层 `readQaStoryOracle` 在 `withQaDiag`（含 forward cleanup）返回后再用同一 `now()` 计算 `cleanupMs`，并把 `clock.afterStatusAgeUpperMs` 提升为 `afterStatusRttMs + readTailMs + cleanupMs`、`clock.outputAgeUpperMs` 提升为 `standAgeUpperMs + cleanupMs`；这两个完整年龄分别重过 `after-status-age-too-high`（`maxAgeMs`）与 `output-age-too-high`（`maxWindowMs`）后才允许返回 `usable=true`。
- forward cleanup 的慢/失败由注入桥测试覆盖：cleanup 失败必须向外抛出（`env-block: qa diagnostic cleanup unverified`），不得转换为可用的快照；cleanup 慢到把 after-status 或 stand 完整年龄推到超限时分别返回 `oracle-invalid:after-status-age-too-high` / `oracle-invalid:output-age-too-high`。

## reach 转换（逐目标）

`queryStand` 是 reach 的唯一权威：

- `ok!==true` → `unavailable`
- `found!==true` → `missing`
- `tpCheck.canInteract===true` → `reachable`
- `tpCheck.canInteract===false` → `blocked`
- `tpCheck.canInteract` 缺失/非布尔 → `unavailable`

目标集合固定为 `['tattooist','prison_spit','exit_e']`。required 与 optional 分开：

- `requiredTargets` 内目标为 `unavailable` → 该目标不可用，直接 `oracle-invalid`，整体 `usable=false`。
- `optional` 目标（不在 required）为 `unavailable` → 仅记录，不阻断整体可用。
- **required ⊆ targets**：`requiredTargets` 必须是本次请求 `targets` 的子集，否则 `required-target-not-requested:<id>` 阻断。
- `missing`/`blocked` 不阻断可用性，由上层 ROW 断言决定是 `data-precondition` 还是业务失败，本适配器不越权判定剧情通过。

## 导出接口

`device/qa-story.mjs`

- `extractQaStorySnapshot(raw)`：从原始 status 提取权威剧情字段，含 `guideAuthoritative`/`guideSource` 与各字段 presence。
- `extractQaRealmBinding(raw)`：从原始 status 提取 realm 三键存在性。
- `convertStandReach(stand)`：单目标 stand → reach 状态。
- `evaluateQaStoryOracle({...})`：纯函数，before/after status + snap + agentId + standByTarget + requiredTargets + targets + beforeRealm/afterRealm + afterStatusRttMs + readTailMs + standAgeUpperMs + maxAgeMs/maxWindowMs → 结果；内部同时校验 `after-status-age-too-high`（core 级）与 `stand-window-stale`。
- `applyOutputAgeGate(result, {cleanupMs, maxAgeMs, maxWindowMs})`：把 core 结果提升为完整 after-status 与 stand 输出年龄，并分别重过 `after-status-age-too-high` 与 `output-age-too-high` 门禁。
- `readQaStoryOracleCore({get, expectedOpenid, verifyUnity, ...})`：注入 `get` 桥的真实读路径（可离线测时序/缺字段/断线）。
- `readQaStoryOracle({adb, serial, expectedOpenid, verifyUnity, now, runDiag, ...})`：走 `withQaDiag` 的实机只读入口，`touchRequests:0`；注入 `now`/`runDiag` 供离线测试 forward cleanup 的慢/失败时序。
- `REACH_TARGETS`、`REACH_STATES`、`DEFAULT_MAX_AGE_MS`、`DEFAULT_MAX_WINDOW_MS`：冻结常量（默认 1250ms / 5000ms）。

## 与 ROW 断言的关系（不弱化）

本适配器只负责「快照可用性」，不产生业务结论。业务通过仍由 `flows/story-state.mjs` 的 `isPrisonStart` / `checkPrisonTransition` / `checkPrisonGuide` 判定：

- 起点：`usable && isPrisonStart(state)`。
- `talk`：`checkPrisonTransition('talk', before, after).satisfied`。
- `tray-hold`/`reply`/`boat-and-motel`：对应 step 的 `satisfied`。

当快照不可用（`oracle-invalid`）时，spec 必须收口为 `oracle-invalid`/`env-block`，不得改写为 passed，也不得降级为 0/空继续跑。

## 未验证项

- **2026-12-19 同 APK 真机实测（run `row012014-prelude-walk-20261219-2330`）**：当前 `.hybrid.dev` 1.0.0/1000000 在 Unity 前台 `prison` 就绪后，`readQaStoryOracle` 返回 `usable=false`、`reason=oracle-invalid:guide-done-not-authoritative`、`blockers=[guide-done-not-authoritative,kol-missing,prison-spit-missing,prison-escaped-missing]`、`fieldExposure` 四项全 false；同次 `binding` 的账号/连接/场景/角色/时钟均 true。即当前 APK 的 QA 只读投影确实未输出 `guide.flags.kol` / `player.stats.prison_spit` / `player.stats.prison_escaped` / `guide.authoritative`。未补零、未用 UI 文案代替。
- 产品 `readGuideSnapshot` 读 `profile.sys.guide`，与联机权威 `seat.sys.guide` 存在错位风险（源码核对）；当前 APK 实测只证明投影缺字段，未验证扩投影后的来源 witness 是否满足可替代 `authoritative` 的等价证明。
- reach 与剧情字段分属 `queryStand` 与 `status` 两个接口，需在同一 `withQaDiag` 生命周期内采集；当前实现已用 before/after status + 唯一 scene agent 绑定，但“剧情字段可用”的真实样本尚未验证（当前 APK 均缺字段）。
- `afterStatusAgeUpperMs`（`afterStatusRttMs + readTailMs + cleanupMs`，对 `maxAgeMs`）与 `outputAgeUpperMs`（`standAgeUpperMs + cleanupMs`，对 `maxWindowMs`）都是外层返回时的合同上界，不是无条件墙钟保证，实际值依赖产品 status 输出与 ADB/HTTP/forward 往返。
- 只读入口已真机验证返回 `oracle-invalid`（缺字段/时序门禁），但“可用且通过起点/后续状态比较”的路径尚无真实可用样本；场景 WebView 同会话等价读取仍未找到受支持来源。
