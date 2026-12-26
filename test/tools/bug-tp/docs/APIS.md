# bug-tp 接口说明

来源：产品大厅 `POST /api/realm/<action>`、看板 `GET /api/level-board/tasks`、页内 `__game`、本工具本地 HTTP。实现见 `lib/login.mjs`、`lib/session.mjs`、`lib/scene.mjs`、`run.mjs`。成熟 Lobby/Admin 全表见 [lobby-admin-contract.md](./lobby-admin-contract.md)。

通用业务包：`{ "code": 0, "message": null, "data": { ... } }`。HTTP 200 仍可能 `code !== 0`。

大厅公共头：`Content-Type: application/json`，`X-Redname-Client-Version: 0.1.0`，`X-Redname-Client-Proto: 83`，`X-Redname-Client-Platform: web`，`X-Redname-Client-Channel: web`。登录再加 `X-Redname-Ace-Platform: 2`、`X-Redname-Device-Id`。鉴权：`Authorization: Bearer <token>`。Body 常带 `realm_id`、`cycle_epoch`、`op_id`。

会话：`sessionStorage["redname.realm.session"] = { openid, token, expires }`（`expires` 必须是 number）。JWT `sub`=openid，`exp` 约 12 小时。

---

## 1. 本工具会调用的大厅接口

| 接口 | 何时 | 期望 |
|---|---|---|
| `POST /api/realm/login` | `enter` / `--login-only` | `data.openid` `data.token` `data.expires`；未激活 `activated:false` / `require_activation` |
| `POST /api/realm/profile.view` | 归州 | `realm_id:"permanent", cycle_epoch:1` → `data.realm` `data.epoch` |
| `POST /api/realm/world.list` | 未在目标州 | `data.realms["5"].epoch` |
| `POST /api/realm/realm.join` | 无归属 | `realm_id`+`cycle_epoch`；**32003**=序章，进不了州 |
| `POST /api/realm/realm.switch` | 已有归属要换服 | payload `{ target, epoch, confirm:true }` |

代码：`loginByPassword`、`ensureRealmForToken`、`realmLobbyCall`（`lib/login.mjs`）。

进场景 URL（不点出发）：

`GET {origin}/game/?resume=1&realm=<id>&epoch=<n>`

---

## 2. 看板

`GET {看板 origin}{前缀}/api/level-board/tasks`  
全量列表，筛选在客户端（与 `site/level-board/board.js` 同口径）：`stage`→`status`，`verifier`→`verifier||createdBy`。坐标优先 `task.scene` 的 `loc/px/py/pz`，否则 `position` 文本。

---

## 3. 页内（`window.__game`）

| 用途 | 调用 | 说明 |
|---|---|---|
| 路由 | `link.call("route.view")` | 州地图 `status==="map"` 才能 `travel.go`；场景内要 `active` |
| 换图 | `g.act("travel.go", { id })` | 须 `g.loc==null`；motel→`tavern`，roam→`city&location=roam` |
| 离场 | `g.backend.session.leaveToMainMenu()` | `scene.quit`，会到 `?main-menu=1` |
| 传送 | `g.backend.gm.teleport(x, z, y)` | 参数顺序 **x, z, y**；remote=`scene.sim.apply` TELEPORT |
| 就绪 | `loc.def.id`、`pendingH===0`、加载层 hidden、`downstream.loading===false`、玩家坐标有效 | `lib/scene.mjs` |

本工具 **传送只在同地图**。跨图不自动 leave / travel.go。

落点：`hypot(px-x, pz-z) ≤ 2.5`。

---

## 4. 常用但不被本工具默认调用（平台脚本成熟接口）

| 接口 / 调用 | 用途 |
|---|---|
| `POST /api/realm/me` | token 是否有效（preflight） |
| `POST /api/realm/route.view` | 页外读路由（主线程卡死时） |
| `POST /api/admin/auth.login` | 管理台登录（Admin 主机，不是游戏 origin） |
| `POST /api/admin/gm.guide.reset` | 剧情重置；mode：`RESET_LENNY` / `RESET_PRISON` / `SKIP_ALL` / `UNSPECIFIED` |
| `POST /api/admin/scene.sim.apply` | 游戏 origin 上的 GM sim（传送/伤/身份等） |
| `POST /api/admin/economy.gm.apply` | 发物品等经济 GM |
| `g.backend.gm.switchIdentity("civilian"\|"criminal")` | 身份 |
| `g.backend.gm.giveItem` / `selfDamage` / `heal` | 发道具、伤、治疗（setup） |

完整表见 lobby-admin-contract.md。本地垫片上部分 GM 会 501，不能当线上成功。

---

## 5. 本工具本地 HTTP（侧边窗）

基址启动日志里的 `http://127.0.0.1:<port>/`。

| 路径 | 方法 | 作用 |
|---|---|---|
| `/` `panel.html` `panel.js` | GET | 工具窗 |
| `/api/state` | GET | 当前列表、卡片文案 |
| `/api/cmd` | POST `{line}` | `pull` / `enter` / `tp` / `next` / `prev` / `help` / `quit` |
| `/api/pull` | POST `{link}` | 拉看板 |
| `/api/go` | POST | 传送当前行 |
| `/api/pending-go` `/api/go-result` | GET/POST | 页内 poller 回传（备用） |

---

## 6. 错误码（常见）

| 现象 | 含义 |
|---|---|
| `40014` | 账号未激活 |
| `40015` | 邀请码无效 |
| `32003` | 序章，不能 join 州服 |
| `need-scene` | 人与缺陷不在同一张图，请先在游戏里进对应地图 |
| `eval-timeout` / `map-not-ready` | 出发页/主线程占死，等不到 `route=map` |
