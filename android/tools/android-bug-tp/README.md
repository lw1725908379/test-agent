# 迈阿密坐标清单（数据和界面预览）

双击 `dist/Miami-Coordinates-PREVIEW.exe`，使用电脑上已安装的 Microsoft Edge 打开独立窗口。首次启动自动展开本工具内的运行组件，无需手工安装 Node。已填写的进度存于当前 Windows 用户目录 `AppData/Local/RednameAndroidAllTpPreview`，新版保留旧版数据。为避免多个窗口同时写入记录，请使用一个版本操作。

选择迈阿密地图和分类，按 Excel 工作表搜索、分页，查看名称及对应的原表坐标。每行可在详情中修改或恢复坐标，勾选“阻塞 / 通过 / 失败”，也可导出本机检查记录。原表字段始终保留，不修改用户 Excel 或写回看板。

数据来自 69 张坐标及关联表，共 2,290 条原表记录，含对象点、参考落点、出生点和局部参考，并非 2,290 个已验证可传送落点。历史参考坐标不能代表当前 APK 的实时安全站位。

手机连接和 TP 暂为占位。本版本不会运行 ADB，不连接或操作游戏。分类和数据展示自测不代表真机传送完成。

开发测试：在仓库根目录设置 `BUG_TP_CATALOG` 为 `android/docs/data/miami-map-coordinates.json` 的绝对路径，运行 `node --test android/tools/android-bug-tp/model.test.mjs android/tools/android-bug-tp/server.test.mjs`。UI 测试需仓库 Playwright 和本机 Edge，运行 `node --test android/tools/android-bug-tp/ui.test.mjs`，`BUG_TP_BROWSER` 可指定 Edge 路径。
