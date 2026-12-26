# Android NPC 面向动作链：取消安全与统一年龄（审阅修复）

## 状态

`face-action.mjs` 保持独立、可注入；2026-12-20 已新增真实 Android adapter、共用 stage 接口与单次真机闭环入口并在当前设备/站位验证成功（见 `## 2026-12-20 真机接入与验证`），随后已接入 `ROW-012-014.spec.mjs` 的 **S2b `face-broker`**（见 `## S2b 接入 ROW-012-014.spec.mjs`）。它不操作产品状态、不改 yaw、不点击 UI。

## 文件

- `android/flows/face-action.mjs`（接受带 proof 的 `camera-observed`；保留 `face-read-stale-before-drag`）
- `android/flows/face-action.test.mjs`（离线注入测试）
- `android/flows/face-action-stage.mjs`（**通用接口**：`runFaceActionStage`、表面探针/安全区评估、默认真机预算）
- `android/flows/face-action-stage.test.mjs`（共用接口离线测试，7 项）
- `android/device/face-adapter.mjs`（同会话 QA 读样 adapter、只读 CDP 触控表面表达式、右半屏安全区选择）
- `android/device/face-adapter.test.mjs`（离线测试）
- `android/device/walk-touch.mjs`（`createDrag` 并由 `openWalkTouch` 暴露 `drag/release`）
- `android/scripts/face-verify.mjs`（单次真机闭环入口：不登录/reset/TP/走位/对话；`--help` 输出用法/环境/输出/退出码）
- `android/scripts/face-verify.test.mjs`（`--help`/非法参数离线测试）
- `android/specs/ROW-012-014.spec.mjs`（S2b 接入；S3 ROW-012 对话以 S2b 通过为前置）
- 复用不改动：`android/flows/face-geometry.mjs`

## 本轮修复

### 1. 外部取消及时传递到在途 drag，禁止新动作

`runDrag` 现在同时监听两个终止源：

- 独立 `dragTimeoutMs` 定时器；
- 调用方传入的 `signal` 的 `abort`。

`touch.drag(spec, {signal})` 收到的 `AbortController.signal` 同时由超时和外部 abort 触发。在途操作通过一个 `awaited` Promise 监听 `tracked`、定时器和外部 abort 三路，外部取消会立即 reject `input-invalid: face-aborted`，而不是等到 `dragTimeoutMs`。取消期间不会再发起新的 drag。

### 2. 读样年龄统一时钟域，拖动前保守重算并重验

`evaluateFaceRead` 仍从设备单调时间推导设备侧年龄上界：

```js
deviceAgeMsUpper = observedAtMonoMs - sampleMonoMs
```

`faceToTarget` 在每次拖动前调用 `assertFreshForDrag`，把设备侧年龄、主机侧等待时间、传输上界三者相加：

```js
ageUpperMs = deviceAge + (clock() - lastReadHostMs) + readTransportUpperMs
```

其中 `readTransportUpperMs` 是新增的默认 `200ms` 上界。`ageUpperMs > maxAgeMs` 即 `face-read-stale-before-drag`。同一 gate 还重验 session/target/reach/player/target/screen/安全区，未通过即 fail-closed，不允许继续发拖动。

### 3. cameraYawSource=camera 保持阻断，不 mock 标签

产品 `qaReadonlyDiag.ts` 的 `resolveCam` 在 `getCameraAngles()` 不可读时回退 `loc.player.yaw`，且不标记来源。因此当前**没有真实 Android adapter 能证明 camera-only 来源**。本 flow 要求 `cameraYawSource === 'camera'`，任何其他值（含 `charYaw` 回退）都 `face-camera-yaw-source-unverified`；文档明确说明这是保留阻断，不把 mock 标签当实机证据。

### 4. unsettled drag 后明确未解决，禁止再次触控或声称硬保证

`runDrag` 返回值新增 `tainted`。以下情况将 `tainted` 置真并 latch 到 `cleanup.unresolved`：

- 超时后 `dragSettleGraceMs` 内仍不 settle（`face-drag-unsettled`）；
- abort 后才迟到 settle（`face-drag-cancelled-late`）；
- 外部 abort 导致的非成功 settle。

`cleanup.unresolved=true` 时结果 `ok=false`，并明确 `reason` 为 `input-invalid: face-touch-unresolved`（若尚未有更强 reason）。release 只做安全 UP，不被描述成“能阻止迟到 DOWN/MOVE”。测试专门覆盖 signal 忽略的替身（不 settle、不 emit receipt），验证结果为 unresolved，且不声称硬保证。

### 5. 所有 policy 有界有限，read/record 失败不发拖动

新增 `validateFaceOptions`，在流程开始时校验全部 budget：

- 非负性；必须为正的 timeout/budget 不能为 0；`maxSteps` 必须是正整数；
- 任一不合法即 `env-block: face-options-invalid`。

`record` 失败现在作为主流程失败抛出（`face-record-timeout`），立即停止后续 drag，而不是只记 evidence 继续。cleanup 阶段 record 失败单独放 `cleanup.evidenceError`，不覆盖 primary。read 失败同样停止，不继续发拖动。

### 6. sample 新鲜度覆盖网络延迟

`assertFreshForDrag` 的统一年龄上界包含 `readTransportUpperMs` 与主机等待时间，因此旧样本经网络延迟、record/调度等待后，在拖动前会被重新拒绝，而不只依赖初始 read 的设备侧年龄。

## 离线测试

```text
node --test android/flows/face-action.test.mjs android/flows/face-geometry.test.mjs
29 pass / 0 fail
```

覆盖新增：

- 外部 abort 在途 drag 立即传播并禁止新动作。
- drag timeout 后 unsettled → `cleanup.unresolved=true`。
- abort 后迟到 settle → `cleanup.unresolved=true`。
- 忽略 signal 的 drag 替身 → 明确 unresolved，不声称硬保证。
- `validateFaceOptions` 拒绝非有限/零/负/非整数 budget。
- record 失败在 action 阶段停止后续 drag。
- 拖动前统一年龄（设备侧 + host 等待 + 传输上界）超限 fail-closed。
- cleanup record 失败单独放 evidenceError，不覆盖 primary。

保留并继续覆盖：角度跨 ±π、无效增益、方向反转、身份/代次变化、menu 与 reach 互不替代、读样 seq/时钟不递增、realm/epoch null/0 合法与 key 缺失/负 epoch 拒绝、事件脱敏、总像素预算 clamp、release 失败分离。

## 2026-12-20 真机接入与验证

### camera 来源证明

不修改产品，只利用产品源码分支事实：`qaReadonlyDiag.ts:282-294` 的 `resolveCam` 仅在 `getCameraAngles()` 不可读时回退 `{yaw: loc.player.yaw, pitch: 0}`，真实相机角分支输出 `view.pitch`。`device/face-adapter.mjs` 因此仅在 `camPitch` 为有限非零（`|camPitch| > 1e-4`）时输出 `cameraYawSource:'camera-observed'` 和 `cameraSourceProof:{verified:true,method:'nonzero-camera-pitch',camPitch,fallbackPitch:0}`；`face-action.mjs` 接受 `cameraYawSource==='camera'`（产品显式标记）或带该 proof 的 `camera-observed`，其他一律 `face-camera-yaw-source-unverified`。该证明依赖“回退 pitch 恒为 0”，如产品改动回退逻辑需同步复核。

### 真机实测（run `face-action-20261220-002` / `face-action-20261220-003`）

- 前置：不登录、不 reset、不 TP、不走位、不打开对话；独占 lease、QA host/status + 当前 PID `RnWebView` 日志 origin `https://rn-test.zaohua.top` + display mapping（2376×1080，dpr3，css 792×360）绑定通过；设备/站位与上一轮走位一致。
- 空白安全区：只读 CDP `elementFromPoint` 探针选中 `(1402,356,309,174)`，四探针均为 `touch-layer field-controls` 且不在按钮/场景交互/对话内。
- 实测增益与方向：初始 `camYaw=charYaw=1.5708`、`camPitch=0.2`、`reachable`、HUD `inter:tattooist/交谈`；校准拖动设备像素 `+40` → `ΔcamYaw=-0.135 rad`（`gain=-0.003375 rad/px`，向右拖减小 yaw）。随后 4 次向左拖动 `150/150/150/43` 共 `533px`。
- 终态：`camYaw=charYaw=3.2697`，`cameraError=-0.000474 rad`、`actorError=-0.000474 rad`（默认容差 0.08/0.2）→ `cameraAligned=true`、`actorAligned=true`、`facingVerified=true`；`snappyTurn` 下身体 `charYaw` 与相机同步；HUD 菜单保持 `inter:tattooist/交谈`、`panelsOpen=false`、对话未打开；触控释放 verified、forward 0→0、lease released；独立 post QA 复核 `cameraAligned/actorAligned` 仍为 true。
- run 002 的终态 `failed` 仅因产品日志门禁要求 `journal` 生命周期事件而静止场景无场景切换（`journal-missing`；origin rn-test ok、20 行、warnings/anomalies 0）。面向场景静止 run 改为 `requireOrigin+requireNoAnomalies`（场景归属由 QA host `journalPhase=scene` 证明）后，run 003 从已对齐状态 `steps=0` 通过：`status=observed`、`cleanup=passed`、`productLogsGate.ok=true`。
- 证据：`android/.reports/runs/face-action-20261220-002/`（`face-events.jsonl` 5 次拖动/校准/释放、`face-reads.jsonl`、`face-surface.json`、`result-summary.json`、`product-logs.json`）与 `...-003/`；未生成未脱敏截图。
- 关键缺陷修复：`device/walk-touch.mjs` 头部注释缺少闭合 `*/`，把 imports 吞进注释，`openWalkTouch` 调用时抛 `resolveAndroidRunPolicy is not defined`；已修复并新增 `openWalkTouch` 离线测试（第 1 次真机尝试 `face-action-20261220-001` 在触控前被拦、cleanup 完成）。

## S2b 接入 ROW-012-014.spec.mjs 与通用接口/帮助

- **共用接口** `android/flows/face-action-stage.mjs`：导出 `runFaceActionStage({readRaw, observeSurface, touch, clock, record, onRead, onState, screen, expectedOpenid, environmentVerified, signal, options})`，以及 `buildFaceSurfaceProbe`、`evaluateFaceSurface`、`FACE_STAGE_OPTIONS`、`FACE_STAGE_MAX_STEP_PX=150`、`FACE_STAGE_MAX_CANDIDATES=8`。stage 自身不持有设备/socket/forward，只做依赖注入编排：初始读取 → 右半屏 8 候选四探针 → 选出完全空白安全区 → 用 `device/face-adapter.mjs` 归一化样本 → `flows/face-action.mjs` 真实拖动闭环 → 返回 `{ok,status,reason,surface,options,flow,firstSample,reads}`。规格读样、表面观察、拖拽通道与证据记录都由调用方注入。
- **spec S2b `face-broker`**（`android/specs/ROW-012-014.spec.mjs`，介于 S2 走位与 S3 对话之间）：
  - 前置：`walkStage.ok===true`、`environment.verified===true`、`storyStart.status` 为 `verified` 或 `oracle-invalid`（当前 APK 缺剧情字段时仍执行 S2b/S3 以验证 UI 逻辑，但 oracle 不可用时对话只记 `dialogue-action-observed/oracle-invalid`，不记 passed）；否则 `result.face.status='not-run'`、`gates.face='not-run'`、S3 不执行。
  - 资源：本 run 自建 QA forward + scene CDP forward（`openFaceForward`/`cleanupFaceForwards` 记录到 `result.cleanup.forwards.face`）；scrcpy 触控通道**惰性**到首次真实 `drag` 才打开，`finally` 关闭并记录 `faceTouchOpened/Closed`；不操作未知面板/forward。
  - 读样：`createQaClient` 扩展只读 `/__qa/stand?id=tattooist`（固定 id 白名单，拒绝额外参数），`readFaceRaw` 读 raw host/status/stand 并在每次读前 `device.verify()`；stage 初始 read 检查 display mapping（`evaluateDisplayMapping`）并把 env 校准屏幕尺寸与 `result.device.physicalWidth/Height` 对齐。
  - 证据：`face-events.jsonl`、`face-reads.jsonl`、`face-surface.json` 写入 run 目录；`onState('face-verified')` 记录 `06-face-aligned` 截图元数据（无脱敏器仍 `unverified/missing`，不落原图）；结果写入 `result.face`（`status/ok/reason/surface/surfaceEvaluation/options/firstSample/flow/forwards/touchCleanup/reads/eventsCount/assertions`）、`result.faceAssertions`（`R-FACE-SOURCE`、`R-FACE-ALIGN`、`R-FACE-TOUCH`、`R-FACE-CLEANUP`）、`result.gates.face`、`step S2b`、`assertionMapping[F2]` 与 `assert.json` 的 `faceAction/faceAssertions/F2`。
  - 门禁：面向未通过时设置 `stageError`（canonical reason）且不进入 ROW-012 对话；`result.row012.prerequisites` 增加 `facePassed`；`row012` 仍可能因当前 APK 缺剧情 oracle 字段停在 `oracle-invalid`，完整 ROW-012–014 仍不记 passed。
  - 产品日志：发生场景进入/离场/reset（shell 全程、reset、leave、launch intro）时继续要求 `requireJournalScene`；复用既有 Unity 场景且本 run 无场景切换时，改要求 origin + no anomalies，并在 `productLogs.journalRequirement` 标注 `not-required-reused-unity-scene (QA host journalPhase=scene verified)`，避免静止场景误报 `journal-missing`。
- **CLI 帮助**：`node android/scripts/face-verify.mjs --help`（或 `npm run face:verify -- --help`）打印用途、边界（不登录/reset/TP/走位/对话）、环境变量名、输出文件、退出码与共用接口；未知参数退出码 2。日常推荐用封装后的 `android\scripts\rn.cmd face --confirm-drag`（读取 `.config/android.json` 持久化配置，不必每次填写环境变量）；`rn.cmd --help` 查看全部命令，详见 `Android真机连接整合指南.md`。`scripts/face-verify.mjs` 已改用 `runFaceActionStage` 与长期 QA/CDP owned forward，`device.verify`/display/environment 前置与独立 post QA 回读保持；新增 `scripts/face-verify.test.mjs` 离线测试帮助/非法参数。
- **离线/真机验证**：`flows/face-action-stage.test.mjs` 7 项、`scripts/face-verify.test.mjs` 2 项、完整 `test:framework` 271/271、`check-framework` 通过。真机 spec run `row012014-20261220-022643-3325` **S2b 通过**：表面安全区 `(1402,356,309,174)`，4 次真实拖动共 341px，gain `-0.003905 rad/px`，desiredYaw 2.5943，camera/actor 误差均 `-0.0343 rad`，`R-FACE-SOURCE/ALIGN/TOUCH/CLEANUP` 全部 passed，owned QA/CDP forward removed verified，scrcpy closed。
- 真机 spec run `row012014-20261220-022817-4143` **S3 状态机全链路执行**：`broker-reachable→entry-ready→open-requested→dialogue-open(closed-to-open, 说话人 烙印经纪人)→typing→answer-ready(精确答案 行吧……)→answer-requested→outcome-observed(对话关闭)`；两次真实 tap 均 delivered+released；story before/after 均 `usable=false` → `dialogue-action-observed / oracle-invalid: story-outcome-unverified`；`R-REACH/R-A2/R-ANSWER/R-CLEANUP passed`、`R-KOL unverified`；cleanup/productLogs verified。

## 剩余缺口（未验证项）

1. 真实场景只验证了 tattooist 站位与当前镜头俯仰（0.2）；其他场景/俯仰/菜单布局下的安全区探针与增益需重新实测；`camPitch=0` 时按设计阻断。
2. `readTransportUpperMs` 真机脚本配置为 `300ms`、`maxAgeMs=2500`；仍为保守上界，未做逐次传输测量校准。
3. `touch.drag` 对真实 `AbortSignal` 的响应只通过代码路径与离线替身验证，真机未触发中途取消/超时/UP 失败场景。
4. 面向约 1.7 rad 的转身需要 >500 设备像素；脚本/spec 共用 `FACE_STAGE_OPTIONS` 显式将 `maxTotalDragPx` 提到 `1000`、`maxSteps` 提到 `8`、`maxStepPx=150`（容差未放宽）。
5. 未验证多目标/移动目标/载具/战斗/跨场景切换下的面向行为，以及目标离开 HUD 菜单时的面向结果。
6. 接入后的 spec S2b/S3 已真机执行：S2b 全部断言 passed；S3 UI 状态机全链路到 outcome-observed（两次真实 tap、对话打开/回答/关闭、cleanup verified），但当前 APK 剧情 oracle 缺字段使 R-KOL 只能 `unverified`、整体 `oracle-invalid: story-outcome-unverified`，不得记 ROW-012 passed；ROW-013/014 仍未执行，生产 `row-012-014-action-provider.mjs` 的 `actionProvider` 仍为 `null`。
