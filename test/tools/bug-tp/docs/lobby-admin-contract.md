# 本地 Lobby / Admin 最小垫片契约（从我们脚本反推）

> 副本：仓库 `docs/tmp/deploy/LOCAL-SHIM-CONTRACT.md`。bug-tp 打包带走，避免依赖主仓路径。
> 目的：让 `test/` 现有脚本（preflight → session-bootstrap → initTestEnv → enterScene/waitMapLoaded → GM → spec）在本地也能跑通。
> 依据：仅来自本仓库脚本与产品客户端调用点，不臆造线上未验证语义。
> 约束：垫片是**测试侧基础设施**，不改产品代码；本地结果仍不等于平台 E2E 通过。

## 0. 通用约定

- 业务响应包：`{ "code": 0, "message": null, "data": { ... } }`；失败用**非 0 code**（HTTP 仍可 200，脚本读 `j.code`）。
- 鉴权请求头（`flows/session.mjs#realmApiCall`）：
  `Authorization: Bearer <token>`、`Content-Type: application/json`、
  `X-Redname-Client-Version`、`X-Redname-Client-Proto: 83`、`X-Redname-Client-Platform: web`、`X-Redname-Client-Channel: web`；
  登录额外带 `X-Redname-Ace-Platform: 2`、`X-Redname-Device-Id`。
- 请求体必含：`realm_id`、`cycle_epoch`、`op_id`（UUID），其余为各 action 的 payload。
- 会话注入：页面 `sessionStorage["redname.realm.session"] = { openid, token, expires }`（`seedGameSession`）。
- **token 必须是 JWT**：`decodeSessionToken` 只解析 base64url payload，要求 `sub`=openid、`exp`=过期秒；否则 `seed:token-invalid`。

## 1. Lobby（`/api/realm/*`）——脚本实际依赖的 action

| Action | 方法/鉴权 | 脚本期望 | 语义 |
|---|---|---|---|
| `login` | POST，公开 | `data: { openid, expires, token, activated, require_activation, cdn_sign }`（`acquireSessionToken`） | 账号密码换 token；token 为 JWT |
| `me` | POST，Bearer，body `{}` | `res.ok && data.openid`（`session-bootstrap` 只校验 openid，可带 `realm/epoch`） | token 有效性复核 |
| `profile.view` | POST，Bearer，`realm_id:"permanent", cycle_epoch:1` | `code:0`，`data.realm`（string）、`data.epoch`（number）（`profileRealmViaApi`） | 账号当前州服归属真源 |
| `world.list` | POST，Bearer | `code:0`，`data.realms["<realmId>"] = { epoch, ... }`（`joinRealmViaApi` / `ensureRealmViaApi`） | 可选州服与当前 epoch |
| `realm.join` | POST，Bearer，`realm_id=<目标>`、`cycle_epoch=<epoch>` | `code:0` 成功；**`code:32003` = 序章 intro（novice-realm-empty）** | 加入州服 |
| `realm.switch` | POST，Bearer，payload `{ target, epoch, confirm:true }` | `code:0` | 切换州服 |
| `route.view` | POST，Bearer（`start.mjs` 只读回退也直接 fetch） | `code:0`，`data: { status, scene, next:{scene,location}|null, reason }`（`publicRoute`） | 场景路由状态；就绪门要求 `status==="active"` |
| `route.enter` | POST，Bearer（客户端 `travel.go` 触发） | 返回场景端点并驱动整页导航到 `?realm-scene=...` | 预留席位 + 进图 |
| `scene.quit` | POST，Bearer（`leaveScene`） | `code:0` | 释放席位（否则会被 followSeat 拉回） |

> 客户端还会调用 `tlog.report`、`assets.view`、`chat.*`、`mail.*`、`inbox.since`、`friend.*`、`clan.*`、`estate.*`、`battle.*`、`feedback.*`、`account.*` 等。垫片可返回 `code:0, data:{}`，**但必须秒回、不阻塞**，否则客户端会卡在加载/大厅。

## 2. 就绪门必须满足（`flows/start.mjs#waitMapLoaded`）

`reasons` 为空才算 ready，因此本地必须同时满足：

- `hasGame`（`window.__game` 存在）、`hasServer`（`g.hasServer`）
- `route.status === "active"`（`route.view`），且 `link.downstream` 为真
- `link.downstream.loading === false`（`clientLoading` 必须严格 `false`，`null` 也会算未就绪）
- `playerReady`、`gridReady`（需要 grid 的用例）、`locId` 与目标一致
- 例外：`locId==="prison"` 且 `downstream` 且 realm 为空/intro 时跳过 route 判定

> 结论：垫片的 `route.enter` 必须**真的**建立 `link.downstream` 并让 `route.view` 返回 `active`，否则会出现「假就绪」或永久 not-ready。

## 3. Admin（`/api/admin/*`）

### 3.1 测试脚本直连（`flows/admin-api.mjs`）
- Base：`RN_ADMIN_BASE`，默认 `https://rn-admin-test.zaohua.top`（本地改指垫片）。
- `POST /api/admin/auth.login`，body `{ username, password }`（取 `RN_USER`/`RN_PASSWORD`，可用 `RN_ADMIN_USER`/`RN_ADMIN_PASSWORD` 覆盖）→ 通过 `Set-Cookie`（HttpOnly）建会话，脚本兼容 cookie / bearer。
- `POST /api/admin/gm.guide.reset`，body `{ target_openid, clear_research_tree, mode?, realm_id? }`（`adminGuideReset`）；
  `mode` 取值：`ADMIN_GM_GUIDE_MODE_RESET_LENNY | RESET_PRISON | SKIP_ALL | UNSPECIFIED`。
- 响应兼容 `{code:0,data}` 与直接对象（`adminCall`）。

### 3.2 游戏页内 GM 通道（`flows/gm.mjs` → `g.backend.gm.*`）
- 客户端走 `game/src/net/realmAdminApi.ts`：`fetch("/api/admin/" + endpoint)`（**游戏 origin**）。
- 端点：`scene.sim.apply`、`economy.gm.apply`、`economy.gm.estate`、`economy.gm.coins`、`player.gm.years`。
- body 由 `RemoteGmBackend.adminCall` 补 `target_openid`；`gmAdmin` 走 `gm.adminCall(action, body, opId)`，失败回退 `transport.adminRpc(action, body, {realmId, epoch, opId, write})`。
- 垫片需支持的 sim 命令（`gm-extra.mjs` 已封装）：`teleport / heal / spawn_enemy / set_clock / self_damage / player_state / identity / set_sex / noclip / miami_population / ai_strength / ai_tune / ai_control / player_flags / trigger_raid / clear_spray / set_wanted / remove_item`。
- 返回需满足客户端 `adminCall` 解析：`{ ok, data: { message?, summary?, delivered?, delivery_id?, bank_delta?, supply_receipt? } }`。

## 4. 本地 profile（与线上彻底隔离）

```
RN_BASE_URL=http://127.0.0.1:16002/game      # 静态宿主（生产构建产物）
RN_ADMIN_BASE=http://127.0.0.1:<shimPort>     # Admin 垫片
RN_PORT=<独立 CDP 端口>                       # 绝不复用 9380
RN_PROFILE=.chrome-profiles/RN-LOCAL          # 独立 profile
RN_OPENID / RN_REALM / RN_EPOCH               # 本地账号与州服
RN_EVIDENCE=<独立证据目录>
```
`run.mjs` 会按 `--profile/--cdp-port/--url/--enter` 拉浏览器；`fixtures.mjs` 用 `pickGamePage(pages, ORIGIN)` 选页，因此本地必须有一张本地 URL 的页面。

## 5. 验收顺序（逐级验证，失败即停）

1. `node test/scripts/run.mjs --preflight-only` → 出现 `[run] 前置 OK`；
2. `session-bootstrap` steps 依次为 `seed:ok` → `/me` ok → `realm:already|joined|switched` → `save:ok`；
3. `initTestEnv(page,"roam")` 返回 `ok:true`（含 `reset` 与 `scene`）；
4. `enterScene` + `waitMapLoaded` 的 `reasons` 为空；
5. GM 冒烟：`gmIdentity` / `gmSelfDamage` / `gmPlayerState` / `gmSetInfiniteAmmo` 返回 `ok:true` 且回读生效；
6. 跑一条只读短 spec（如 ROW-035/ROW-050 类）确认 `result.json` 与截图落盘。

## 6. 风险与口径

- 垫片只实现脚本链路，**不实现真实经济/社交/GM 审计语义**；任何依赖这些语义的断言在本地不可信。
- 本地账号/世界状态与线上（realm 5 / epoch 4）不同，一次性资源与剧情档不可比。
- 平台 E2E 通过口径仍只认线上 `https://rn-test.zaohua.top/game`；本地结果只作开发自测与回归前置筛选。
