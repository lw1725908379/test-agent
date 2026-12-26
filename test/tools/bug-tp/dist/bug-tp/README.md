# bug-tp

把 Level Board 缺陷坐标用 GM 传到现场。不改产品。隔离目录：只依赖 Node + 同目录 `lib/`（打包时另带 playwright / 便携 Node）。

**文档（接口与契约已复制在本目录）：** [docs/INDEX.md](docs/INDEX.md)

## 目录

```
run.mjs / panel.html / panel.js / board.mjs
lib/          大厅登录、会话、换图封装、GM TP、短 CDP
docs/         操作说明、接口表、Lobby/Admin 契约副本
config.example.json
pack.mjs      → dist/bug-tp/
```

## 操作

不要点游戏「出发」。拉看板 → 进游戏 → 等加载完 → 传送。

传送只在人与缺陷同一张图时执行。换图请在游戏州地图进入该地点后再传。上一条/下一条只换列表。

```powershell
node test/tools/bug-tp/run.mjs --config=<config.json> --profile=<独立profile>
```

打包：`node test/tools/bug-tp/pack.mjs` → `dist/bug-tp/`（`bug-tp.exe` 或 `runtime\node.exe app\run.mjs`）。

配置项见 `config.example.json`。账号密码不要写入仓库。同一账号不要和平台 9380 跑测并行。

## 接口（摘要）

完整表：[docs/APIS.md](docs/APIS.md)

- 大厅：`POST /api/realm/{login,profile.view,world.list,realm.join,realm.switch}`
- 进场景：`/game/?resume=1&realm=&epoch=`
- 看板：`GET …/api/level-board/tasks`
- 传送：`g.backend.gm.teleport(x, z, y)`，水平 ≤2.5m
- 工具窗：`POST /api/cmd` `{line:"pull|enter|tp|next"}`

成熟 Lobby/Admin 全量（含 `me`、`route.view`、`gm.guide.reset`、`scene.sim.apply`）：[docs/lobby-admin-contract.md](docs/lobby-admin-contract.md)
