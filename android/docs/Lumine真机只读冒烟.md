# Lumine + Playwright 真机只读冒烟

用于验证 USB 真机画面、本地 OCR、Lumine 原生动作协议与 Playwright 判定是否通畅。默认 Android 业务配置不会发现这项检查；通过只计 `shadow-passed`，不计 PC 业务迁移通过。

先确认指定的唯一授权设备、HybridUnityActivity 在前台、Lumine 实例归本轮独占。用已有 `RN_ANDROID_ADB`、`RN_ANDROID_SERIAL`，以及已批准实例的 `RN_LUMINE_SMOKE_ENDPOINT`；确认独占后设置 `RN_LUMINE_SMOKE_EXCLUSIVE=confirmed`。每次使用唯一 `RN_ANDROID_RUN_ID`。只发送由白名单 OCR 框重绘的示意图，零触控；脚本从不调用 `/reset`，HTTP 409 直接报告。

```powershell
node android/node_modules/@playwright/test/cli.js test --config android/playwright.lumine-smoke.config.mjs
```

实测 `lumine-shadow-pw-20261217-145941668`：1 passed / 0 skipped；采集 1883ms，OCR 621ms，模型 282ms。`report.json`、白名单 `visual.json`、`model.json` 与 `result.json` 位于本次 run 目录。观测到的是已存在的对话；不会从中推断本轮打开对话，更不会推断剧情推进。

业务目标仍为单条序章 `ROW-012-014`。原包只发现主壳 DevTools socket，临时转发确认包归属匹配但页面目标数为零；转发已回收。Unity QA 诊断回环在前一轮未连通，本地源码目录及下载目录未找到 QA APK。收到新构建或支持的诊断入口后再核对账号、场景、连接与新鲜状态，随后只执行一条业务链；保持其他迁移暂停。
