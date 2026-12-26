# bug-tp 操作说明

GM 只做传送（setup），不改产品、不伪造验收。同一账号不要和平台跑测并行。

## 启动

```powershell
node test/tools/bug-tp/run.mjs --config="$env:TEMP\bug-tp-rn021-config.json" --profile="D:\codes\redname-agent-testing\test\tools\bug-tp\profile-click"
```

打包目录：`runtime\node.exe app\run.mjs`（或 `bug-tp.exe`）。会开游戏 Chrome 和侧边工具窗。

**不要点游戏「出发」。** 步骤：拉看板 → 进游戏 → 等加载完 → 传送。

## 指令

| 按钮 / 终端 | 作用 |
|---|---|
| 拉看板 `pull` | `GET …/api/level-board/tasks`，按链接筛选 |
| 进游戏 `enter` | 接口登录 + `realm.join` + `?resume=1` 进场景，等 pending 清 |
| 传送 `tp` | 仅当当前场景 = 这条缺陷地图时 `gm.teleport`；水平偏差 ≤2.5m |
| 下一条 / 上一条 | 只换列表，不切游戏地图 |
| 说明 `help` | 打印步骤 |

跨图不会自动 `leave` / `travel.go`（会落到出发页，CDP 下进不了州地图）。人先在游戏州地图进入对应地点，再点传送。

## 配置

见根目录 `config.example.json`。常用：`boardUrl`、`gameUrl`、`user`/`password`、`realm`、`epoch`。不要把密码提交进仓库。

## 日志

`logs/bug-tp-<时间>.log`。进游戏约 1–2 分钟属正常加载。
