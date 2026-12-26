# bug-tp 文档索引

本目录随工具一起带走，不依赖仓库其它路径。

| 文件 | 内容 |
|---|---|
| [USAGE.md](./USAGE.md) | 操作步骤、指令、限制、排障 |
| [APIS.md](./APIS.md) | 本工具实际调用的 HTTP / 页面接口 + 常用大厅/GM 接口 |
| [lobby-admin-contract.md](./lobby-admin-contract.md) | 仓库成熟契约副本（`docs/tmp/deploy/LOCAL-SHIM-CONTRACT.md`，脚本反推的 Lobby/Admin） |

代码入口：`../README.md`。实现：`../lib/login.mjs`（大厅 HTTP）、`../lib/session.mjs`（会话）、`../lib/travel.mjs`（换图封装，跨图 TP 默认不用）、`../lib/scene.mjs`（就绪 + GM TP）。
