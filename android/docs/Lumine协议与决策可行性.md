# Lumine2 原生协议与 Android 决策接入

`lumine2/server/docs/API.zh-CN.md` 指明：服务端单会话，接收一帧图片，输出可选 thought 和一个由鼠标总位移、滚轮、最多六段键盘动作组成的原生 action。`lumine2/client/lumine2_client/model/action_protocol.py` 将其分为六个时间片，约覆盖 200ms；这不是 JSON，也没有 Android 点击坐标。服务端系统提示变化或 `/reset` 可能重置共享上下文。当前仅曾只读确认健康，未确认服务专属归属、模型响应或延迟。

项目 PC `tools/recorder/lumine2/vision-explore.mjs` 中的 JSON 调用 hy4；它依赖 PC CDP 状态、写 yaw 和键盘输入，不能直接复用为移动端 Lumine 执行。可借鉴 `test/flows/ui-contract.mjs` 的先列候选、范围检查和无匹配停止，不能将模型回答当断言。

| 动作 | 本地适配状态 | 真机前的条件 |
|---|---|---|
| wait | 原生无鼠标且无按键可转换为 200ms wait | 仍需要新帧/会话，不代表通过 |
| stick | 单一 W/A/S/D 连续时间片可生成短摇杆建议 | 同一设备已验证真实摇杆方向、时长、净空、触控送达、释放及关联会话；当前均未完整验收 |
| look | 原生鼠标位移拒绝 | 需要产品移动镜头热区、像素到实际旋转的校准和安全上限 |
| tap / hold | 原生鼠标按钮及业务键拒绝 | 需要可访问节点或 OCR 的当前候选、目标语义与可重复真实触控；不能把 PC E 或 LMB 自动等同于手机点击 |
| stop | 不由原生协议推断业务完成 | 外层测试状态机依据独立判据停止 |

[离线适配器](../visual/lumine_action_adapter.py) 复用 Lumine 上游动作解析器，只输出经限制的 wait 或 stick **建议**，本身不调用服务或设备；拒绝鼠标位移、滚轮、除单一 WASD 外的按键、多方向和先停后动序列。每帧仅接受一次回复，检查帧/场景一致、时效、预算及环境标记。布尔上下文字段仅是调用方输入，目前没有已验证的当前设备账号、截图脱敏及摇杆校准生产者，因此不能据此执行真机动作。输出 stick 后必须由 Android 执行器负责释放，且只有验证释放后才能继续。

离线检查：

```powershell
python -m unittest discover -s android/visual -p 'lumine_action_adapter_test.py' -v
node --test --test-isolation=none android/visual/decision-gate.test.mjs
```

两组各 5 项通过，只使用模拟输入，没有请求模型、手机、截图或动作。`decision-gate.mjs` 接收独立 JSON 候选协议，与原生 action 是两个不同入口；不能将原生 action 当 JSON，也不能把两个入口的安全声明互相当成事实。

建议在专属模型服务和可验证的脱敏图片就绪后，先用合成图片测原生输出和单次延迟，再以只观察不执行的方式评估对移动画面的理解；严格记录候选拒绝和协议差异。真实 A/B 至少还需同场景/账号及可比起点、独立视觉观察、输入送达与释放验证。剧情和运动业务通过仍需对应的同会话权威状态。

现有原包只读 OCR 采样 `lumine-broker-readonly-20261217-b` 三帧平均截图约 1871ms、OCR 约 673ms，约 2.54s/帧，仅为此次设备和脚本观察值，且不是模型延迟。Lumine 官方桌面 200ms 动作时间片不能直接套用到这一采集链路；应先验证低延迟、安全截图生产者或将该链路用于离散候选定位，不能声称已实现实时控制。
