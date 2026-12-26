# Android 序章前置与验证边界

PC 源码入口：test/flows/story.mjs、session.mjs、scene.mjs；产品最新客户端参考 b8e633d110。设备、账号、守护互斥后串行执行：

1. 唯一设备、前台 Activity；正常离场并确认 intro 席位释放。
2. 使用 android/flows/account.mjs 在手机壳的 test 同源登录、/me 验证；电脑独立登录不构成实机登录。
3. 确认目标账号，按授权执行一次 admin gm.guide.reset(mode=prison)，记录 ACK 和旧席位。
4. 手机壳 profile.view 回读未入州、未越狱；按需 profile.alias 并回读。alias 不等于完整原生创角。
5. 若有 sentence，准备当前档案对应的本地收网回执（flows/verdict-receipt.mjs），再通过产品序章路由启动。该 flow 是对真机成功步骤的提取，尚未独立真机回归。
6. 采集 prison.enter HTTP 与业务状态、Hybrid journal、Activity 和 intro 席位；各自独立判定，journal ready 不等于网络连接已同步。
7. 本次 Unity 连接必须验证账号、intro/prison、同步、kol=0、prison_spit=0、prison_escaped=0 与交互点；缺 oracle 为 oracle-invalid，不继续业务动作。

本轮手机壳登录、GM ACK、档案回读、补名、写回执后捕获 prison.enter 响应及 Unity 交接，响应状态未采集；未收到 RnQaStoryV1，因此起点未验证。旧缓存恢复曾失败，原因待查。守护运行不代表点击正例通过；注意 guard 与业务输入互斥。travel.go 用于已入州的州地图切场，并非此序章入口。

## 2026-12-18：建角后序章启动封装

本轮接口补名后，服务端 `profile.view` 名称已更新，但产品建角页仍在等待本地提交回调。对已鉴权手机壳重新走产品启动入口，不能把补名回执当作场景已进入。

- **本地接口**：`android/flows/intro-entry.mjs` 的 `launchIntroFromShell({app, account, timeoutMs})`。`app` 须为 `connectShell` 绑定的当前前台 Hybrid 壳，`account` 来自 `readAccountConfig()`；调用者负责唯一设备/账号互斥、旧场景和席位检查，并在 `finally` 调用 `app.close()`。函数自身核验 test、壳内 `/me`、`profile.view`（有昵称、无州、未越狱），按 sentence 准备本地收网回执，再导航产品入口；不重新登录、不重置、不点击、不调用 `profile.alias`。返回 `{route, receipt, documentLoaded, profile}`，不得当作 Unity 场景通过。
- **产品启动地址**：手机当前壳的 `http://127.0.0.1:<设备壳端口>/index.html?resume=1&realm-scene=prison&realm=intro&epoch=1`。端口使用当前页面自身地址，不是 ADB 转发端口；目标函数保留非敏感已有参数，移除旧场景参数、凭据类参数和 fragment。不要将 token 或回执写入 URL。
- **产品下游接口**：产品启动过程发起同源 `POST /api/realm/prison.enter`，源码 `game/src/net/realmScene.ts:322,438-453` 的 body 为 `{op_id, realm_id:'intro', cycle_epoch:1}`，具体由产品创建 op_id 和处理重试。该接口是场景预留的一环，HTTP 响应或后台占座不等于手机 Unity 已连上。
- **既有脚本入口**：`android/scripts/prelude.mjs` 的 `RN_ANDROID_PRELUDE_ACTION=launch` 已调用该封装，并由脚本采集后续响应、Activity、席位和 QA 诊断；`launch` 不执行 reset 或补名。运行前需在 Hybrid 壳且完成本节前置，不要在 Unity 持有当前场景时重复启动。`enter/prepare` 仍可能调用旧 `ensureCharacter` 的 UI 逻辑，禁止 UI 的任务应避免这两个阶段，直到迁移完成。

调用示例（不含设备选择、权限和清理代码）：

```js
import { launchIntroFromShell } from './android/flows/intro-entry.mjs';
const launch = await launchIntroFromShell({ app, account });
// launch.documentLoaded 只说明壳文档加载；必须另验 Unity 及同会话状态。
```

**实机证据**：本轮用等价独立执行代码完成启动，`prison.enter` HTTP 200（响应 code 未捕获），前台切换 `HybridUnityActivity`；QA 只读诊断显示同账号、`hasServer=true`、`realmScene=prison`、`loc=prison`、角色存在，`realmId` 为 null。`kol`、`prison_spit`、`prison_escaped` 和交互点尚未验证，不能记为 ROW-012–014 起点通过。证据 `android/.reports/alias-followup-launch-20261218/result.json`。本节正式封装已通过离线测试，尚未在新一次独立真机 run 中验证；为避免打断当前场景，没有重复进场。

### 2026-12-19：入口预算、单调时钟与取消边界（离线）

- **参数**：`ensureIntroSeatViaApi` 的 `timeoutMs`（默认 60000ms）限定 `prison.enter` 重试循环，`retryDelayMs`（默认 350ms）为重试间隔，`requestTimeoutMs`（默认 15000ms）为单次请求上限；`launchIntroFromShell` 的 `timeoutMs`（默认 30000ms）仅限定 `page.goto`，新增 `seatTimeoutMs`（默认 60000ms）显式传给预约流程，并透传 `retryDelayMs`/`requestTimeoutMs`。`now`/`sleepImpl` 仅用于离线注入。
- **时钟与取消**：`prison.enter` 重试 deadline 使用 `performance.now()` 单调时钟，墙钟调整不会延长或缩短预算；可选 `signal` 在每个 awaited 阶段前后及重试等待期间检查，已取消时抛出 `AbortError`，并在 `launch` 中阻止后续回执准备、`assertBound` 和导航。重试等待的 timer 与 abort listener 在 settle 时清理。
- **能力边界**：单次壳内 `page.evaluate`/fetch 仍由各自的 `AbortSignal.timeout` 限制；取消不会中断已经发出的浏览器请求，只会在其返回后阻止后续写入或导航（迟到成功也不会返回成功）。此限制需在真机取消联调时复核。
- **离线验证**：`node --test --test-timeout=30000 android/flows/intro-entry.test.mjs` → 16/16 pass；序章相关定向套件（intro-entry/intro-readiness/prelude-oracle/story-state/qa-story）→ 55/55 pass；`npm run test:framework` → 57/57 pass；`npm run check:framework` → 7 specs/contracts verified。以上均为离线 mock/受控时钟，不代表真机通过。

诊断读取按 `tcp:0` 建立并删除自己创建的 ADB 转发，可与其他已有转发共存；不复用或删除他人转发。转发互不覆盖不等于设备或账号已获得独占权。
