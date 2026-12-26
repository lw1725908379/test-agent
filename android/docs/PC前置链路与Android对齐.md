# PC 前置链路与 Android 对齐（源码核对，2026-12-18）

范围为测试工程当前工作树与移动端产品源码；本轮未启动 PC runner、浏览器或业务测试。PC 各入口的认证策略并不完全相同：必须区分一键 runner、独立取票和 legacy preflight，不能概括成“每次先自动登录”。

## 1. 一键跑测的真实顺序

1. `test/scripts/run.mjs:91` 检查 CDP，已存在则连接，不存在时可拉起 launcher；运行前先 `close-panels` 清场。
2. `test/scripts/run.mjs:113` 启动 `session-bootstrap.mjs`，优先 `RN_SESSION_TOKEN` 或实例的 session bundle，注入页面会话。**该入口是 token-only**：缺失、过期或失效直接终止；不自动用密码调用 `/login`，也不走 UI 登录（`run.mjs:20,190-218`）。已有页面/session 是否满足目标身份必须核验，不靠 cookie 存在判登录。
3. bootstrap 后再清场，运行 `global-setup` → `case-packs/red_name_rows_000/scripts/RN-ROW-000_preflight.mjs` → `tools/recorder/preflight-session.mjs`；完成后 `save-session.mjs` 更新实例 bundle，再执行 `run-all-groups`（`run.mjs:220-230`）。
4. Playwright `test/fixtures.mjs:76` 在 worker 内连接现有 CDP 页面；用例按 `scene` 配置进入场景并过地图/输入门禁，结束后松键、回收资源和清理残余面板（`:111-198,204-232`）。账号和服务端角色共享时串行；`browser.close()` 在该连接方式下是断开 Playwright 的 CDP 连接，不把它作为主动关闭用户浏览器的授权。

**入口差异**：`tools/recorder/preflight-session.mjs:49-53,147-166` 作为 legacy preflight 单独使用时支持 `RN_AUTH_MODE=user/cookie/profile`，user 模式可调用 UI 登录；但它并不改变上述 `run.mjs` 在进入 preflight 前对 token 的硬前置。`test/scripts/acquire-session.mjs` / `test/flows/session.mjs:480` 提供独立 API 取票能力，不能说 `run.mjs` 缺 token 时会自动取票。

## 2. 鉴权与会话接口

| 时机 | 动作与参数 | 成功/失败判定 |
|---|---|---|
| 独立申请 token | 游戏同源 `POST /api/realm/login`；JSON `{name,password,op_id}`；`Content-Type`、`X-Redname-Client-Version`、`X-Redname-Client-Proto=83`、平台/渠道、ACE 平台、匿名 `X-Redname-Device-Id`（`test/flows/session.mjs:468-527`） | 返回 `openid/token/expires`；保存实例 bundle；凭据与 token 不写普通日志。PC helper 返回值可能包含 token，调用方必须保证不打印。 |
| 页面会话恢复 | `seedGameSession` 检查 token 解码后的 openid/过期时间，将 `{openid,token,expires}` 写入 `sessionStorage['redname.realm.session']`，reload，最多轮询 20×1s 等页面 openid 一致（`session.mjs:195-223`）。 | 缺 token/过期/身份不一致失败；本地 bundle `RN_SESSION_BUNDLE` 应按实例隔离。 |
| 服务端身份 | `POST /api/realm/me` 验证当前有效账号；preflight 同时检查 200（`preflight-session.mjs:193-205,269-273`；具体页面登录态另检查）。 | 200 或 UI 本身不能单独证明目标角色和场景；对比目标 openid。 |
| 档案与角色 | `POST /api/realm/profile.view`，Bearer；公共 body `{realm_id:'permanent',cycle_epoch:1,op_id:UUID}`，读取 name、realm、epoch、prison_cleared 等（`session.mjs:238-270,435-453`）。若新号无名，PC 的 `ensureIntroProfileReadyViaApi` 可走 `profile.alias` 并回读（`:282-363`）。 | 查询优先；建角会写档案，不能把它当只读或忽略 Android 原生交接。 |

移动端源码 `game/src/net/realmClient.ts:1651` 和 `realmApi.ts:459` 同样使用 `/api/realm/login`，`realmSession.ts` 用 sessionStorage；Hybrid 的壳和 Unity 场景通过 `online.store/online.read` 传会话（`platform/hybrid/boot.ts:60-113`），不能把壳身份、后台 token 或页面地址单独视为当前手机 Unity 会话。Android API 登录 `android-api-login-20261218-014243360` 首轮通过、后续复用；冷启动缓存恢复仍只有离线测试。

## 3. 场景与剧情前置：调用时机

| 场景 | 顺序及接口/参数 | 停止条件 |
|---|---|---|
| 普通州服 | `profile.view` 查现有归属；无州服时 `world.list`（`permanent/1`）找到目标 epoch，再 `realm.join`（目标 `realm_id/cycle_epoch`）；已有其他州服先 `session.leaveToMainMenu()` / `scene.quit` 释放席位，再 `realm.switch`，body 原归属 + `{target,epoch,confirm:true}`（`session.mjs:372-400,435-465`）。仅在允许切州时使用写操作。 | 当前账号、目标州和 epoch 不一致或接口失败立即停；不能把 `world.list` 当已入州。 |
| 州地图到目标 | `ensureMap` 等 `route.view.status='map'`、当前 `loc=null`；调用 `g.act('travel.go',{id})`，产品内部 `route.enter` 预留→页面切换→场景连接；等待 `loc`、`downstream` 和 route 就绪（`test/flows/travel.mjs:194`）。 | 仍在旧场景、lobby 非 map、导航/route 未就绪则停。`g.go` 仅建本地模拟，不等价服务端进场。 |
| 序章红名号 | `intro` 无普通州 lobby；先确认档案准备，再构造带 `resume=1&realm-scene=prison&realm=intro&epoch=1` 的 direct URL（`test/flows/scene.mjs:282-307`、`travel.mjs:83-109`）。这是一条 **PC** 流程，Android 原生进入仍需 Hybrid 交接。 | 当前场景仍持席时先正常退出；不能将 PC URL 是否打开当 Android 的场景成功。 |
| 重置序章 | `preparePrisonStory` 只有已在 prison 且满足指定档位时复用；不满足且 `RN_NO_STORY_RESET=1` 时停止。否则先 `scene.quit`，再调用 Admin `POST /api/admin/gm.guide.reset`：`{target_openid,mode:'ADMIN_GM_GUIDE_MODE_RESET_PRISON',clear_research_tree:false,realm_id? ,op:{op_id:'gm.guide.reset:<uuid>',cycle_epoch?}}`；服务端完成后再 direct 进入 intro，并回读档位（`test/flows/story.mjs:56-108`、`gm.mjs:723-761`、`admin-api.mjs:118,196`）。 | 重置会改变服务器档案，先核对账号、环境和授权；绝不把旧 room 的保存覆盖重置结果。`RESET_LENNY`、`SKIP_ALL` 是不同模式，不能替代 `RESET_PRISON`。 |
| GM TP setup | Admin `scene.sim.apply`：`{realm_id,target_openid,command:'SIM_COMMAND_KIND_TELEPORT',params:{x,y,z},op:{op_id:'scene.sim.apply:<uuid>',cycle_epoch}}`（`admin-api.mjs:231`）。PC 优先实时目标、合法站位和落点回读；这是准备步骤。 | 旧坐标必须标来源和地图版本；GM 回执只证明命令受理。不得用 TP 替代被测走位或业务交互。 |

## 4. 守护与时序

- **弹窗守护**：preflight 给 context 注入 `GLOBAL_DISMISS`、在当前页执行一次并检查版本/心跳（`preflight-session.mjs:200-205`）。负责识别已登记的可关闭干扰；未知弹窗应记录，不把 UI 文案当业务 oracle。
- **页面看门狗**：preflight `spawn` 独立 `rn-watchdog.mjs --cdp-port=<PORT> --evidence=<EVID> --minutes=180`（`:207-210`）。这是 PC 页面观察进程，与 Android 的迁移队列/watchdog 和平台 runner 是不同进程；心跳不等于用例通过，不能未经归属确认接管其他人的守护。
- **加载与输入门**：preflight 等 loading，再按 ready/loading/text-focus/unknown-panel 状态检查输入；默认 `RN_INPUT_TIMEOUT_MS=30000`、`RN_INPUT_POLICY=skip`，`skip` 在该 preflight 是输入健康阶段对 loading 的跳过标记，不能当业务 passed（`:20-25,212-270`）。
- **地图门禁**：`waitSceneReady` 组合 `route.view`、`hasServer`、`downstream`、loading、player、按需 grid 和目标 loc；`intro/prison` 在满足 downstream 时有 route 例外（`test/flows/start.mjs:104-119`）。页内卡顿时仅以 bundle 与期望 openid、realm/epoch 匹配的 token 回退只读 `POST /api/realm/route.view`，body `{realm_id,cycle_epoch,op_id}`（`:39-55`）；不能将后台 route 当手机当前 Unity 的位置或剧情。
- **清理**：`afterEach` 松键、执行本 run 登记的 cleanup，确有残余面板才关；避免按 ESC 反而打开菜单（`test/fixtures.mjs:200-232`）。

## 5. Android 应如何对齐

1. **可复用语义**：同源 API 登录、隔离 token bundle、`/me` 身份、`profile.view`、按需 `world.list/realm.join`、读写操作号、场景就绪状态机、剧情重置门禁与清理结果；优先接口，UI 仅在业务确实需要或接口明确不支持时兜底。
2. **替换 PC 常驻浏览器**：USB 设备与当前 Activity/进程及专用账号租约；仅为本轮打开临时 ADB 转发并回收。壳在 Unity 持有场景时可能停放：壳 CDP/sessionStorage 不等于 Unity 页面或当前连接。
3. **进场待实现/验收**：基于 `game/src/platform/hybrid/boot.ts:87-142` 和 `mainMobile.ts:1697`，先核验壳会话、目标 route 和产品原生 `online.store → scene.open/accept` 交接，再独立核对 Activity、同账号场景连接和服务端席位。PC `page.goto` 的 direct URL 不是已验证的 Android 进场方法。
4. **迁移守护职责，不复制 DOM/键鼠**：前台/设备/环境、加载与可交互、弹窗、动作抬手、异常清理必须有可观测生产者；不启动 PC 的页面 watchdog 来守手机。缺 Unity 同连接 `loc/kol/stats/guide.done` 时，保留 `oracle-invalid`，Lumine 只辅助可见动作。

参考入口：[PC 设计说明书](../../docs/test-框架详细设计说明书.md) §1.3、§2.6、§5.2；[Android 鉴权与建角](鉴权与建角前置.md)；[Unity 诊断契约](Unity只读诊断交付契约.md)。

## 6. 2026-12-20 对齐落地：框架登录前置 + 无条件先 reset 再进入红名号

- 框架登录前置：新增 `framework/session-bootstrap.mjs`，注册为 `playwright.android.config.mjs` 的 `globalSetup`（每次 Playwright run 只执行一次）。逻辑与 PC token-only bootstrap + 缓存 bundle 一致：壳前台时复用已验证身份（`existing-session`）→ 恢复 `.secrets/android-api-session.json` 缓存（`restored-cache`，不调用 `/api/realm/login`）→ 仅缓存不可用时在框架内 API 登录一次（`api-login`，`loginRequests=1` 并更新缓存）；Unity 前台（壳停放）或设备/壳不可用时写 `deferred` 不阻塞；证据写入 `.reports/runs/<runId>/framework-login.json`（不含凭据/token/openid）。`flows/account.mjs ensureAuthenticatedViaApi` 返回值补充 `source` 字段；`ROW-012-014.spec.mjs` 不再调用登录接口，只调用 `ensureFrameworkShellSession` 并记录 `loginExecutedBySpec=false`、`frameworkSource`。
- 剧情前置独立可重复：新增 `flows/prison-reset.mjs`（对应 PC `preparePrisonStory` 的 reset 核心）。S1 不再按 pristine 或 `oracle-invalid` 跳过 reset：Unity 前台先走产品正常 UI 离场释放座位（旧 room save 不能覆盖 reset），随后 shell 前台无条件执行一次 Admin `gm.guide.reset(ADMIN_GM_GUIDE_MODE_RESET_PRISON)` + `profile.view`/`gm.locate_player` 回读（ACK 不等于起点已验证）+ `ensureCharacterViaApi` 建角，最后才 `launchIntroFromShell` 进入红名号 intro 并等待同账号 ready；`result.reset.sequence` 记录 `normal-ui-leave-scene|shell-foreground-no-scene → admin-gm-guide-reset-prison → readback-profile-and-seat → ensure-character → launch-intro-prison → wait-intro-ready`。
- 离线证据：`framework/session-bootstrap.test.mjs`（7 项：复用/缓存恢复/仅失效时一次登录/拒绝登录 fail-closed/Unity 或设备缺失 deferred/关闭自有壳/globalSetup 脱敏落盘）、`flows/prison-reset.test.mjs`（6 项：顺序/座位未释/ACK 缺失/回读失败/建角失败/入参校验）、`flows/account.test.mjs` source 断言；`test:framework` 301/301 通过、`check-framework` 通过。
- 真机检查（未做 reset/进场景）：设备 `V2408A` 壳主菜单前台；直接执行框架 `runFrameworkGlobalSetup` 时设备 WebView 对 `rn-test.zaohua.top` 的 fetch 12s 超时（`/__dev/env` 本机 200，adb ping 52ms，宿主机 200），导致登录步骤失败写 `deferred/shell-bootstrap-failed`；本地 `.secrets/android-api-session.json` 与身份基线 expires 均已过期。属于设备网络到测试后端的瞬时/环境问题，本轮未执行全量 spec/reset，待设备网络恢复后再真机验证登录前置与 reset→enter 顺序。
