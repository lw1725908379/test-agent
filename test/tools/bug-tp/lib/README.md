# lib

从平台 `test/flows` 抽来的最小集，本工具只依赖这些文件 + Node `fetch`。

| 文件 | 对应成熟实现 | 职责 |
|---|---|---|
| `login.mjs` | `session.mjs` `realmApiCall` / `acquireSessionToken` | `POST /api/realm/login` 与 `profile.view` `world.list` `realm.join` `realm.switch` |
| `session.mjs` | `test/flows/session.mjs` | JWT 解码、sessionStorage 注入、`?resume=1` |
| `travel.mjs` | `test/flows/travel.mjs` + `scene.ensureMap` | `destOf`、`leaveScene`、`travel.go`（跨图 TP 默认不用） |
| `scene.mjs` | `test/flows/start.mjs` | pending 门禁、`gm.teleport(x,z,y)` |
| `cdp-page.mjs` | 本工具自研 | 短连游戏页 CDP，用完即关 |

接口字段见 `../docs/APIS.md`。
