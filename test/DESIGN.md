# RED NAME Playwright 测试框架设计文档（test/）

> 目的：供同事校验**断言协议**与**用例实现规范**。本文只描述 `test/` 下已落地的实现与规则，所有规则均可用 `npm run assert:check` 与实机跑测验证。

---

## 1. 定位与范围

| 目录 | 角色 |
|---|---|
| `case-packs/<pack>/` | 业务参考（case.json / instruction / verifier / impl / evidence），不再是长期运行入口 |
| `test/` | **唯一标准化运行工程**：fixtures、flows、specs、断言协议、报告 |

约束（游戏特化，必须保留）：

- 只有一个常驻浏览器（默认 9380），用例只 `connectOverCDP`，不 launch、不 close；
- 服务端角色/容器/任务状态不隔离，必须串行（`fullyParallel: false`、`workers: 1`）；
- 交互是坐标/按键/引擎打点，判据优先用**产品权威状态**，UI 文案只作记录；
- 前置含登录、cookie、弹窗守护、watchdog、输入健康（`global-setup.mjs`）。

---

## 2. 目录与职责

```text
test/
├─ playwright.config.mjs     框架行为（workers/retries/reporter/globalSetup/outputDir）
├─ global-setup.mjs         一次性环境准备（常驻浏览器、登录、guard、watchdog、输入健康）
├─ fixtures.mjs             worker 级 game fixture：connectOverCDP + afterEach 清理
├─ env.mjs / .env.local     唯一文件源（端口/URL/profile/账号），不入库
├─ flows/
│  ├─ prologue.mjs          通用交互（closeIntro / hasInter / walk）
│  ├─ start.mjs             场景就绪门 + 同场景 GM TP + 起点归一
│  ├─ panel-state.mjs       面板/菜单/背包/任务状态读取（单一来源）
│  ├─ bag-state.mjs         背包/装备槽/HUD/装备状态（在 panel-state 上追加）
│  ├─ llm-judge.mjs         LLM 语义评审（软断言，规则降级）
│  └─ llm-nav.mjs           LLM 导航（历史用例使用）
├─ specs/
│  ├─ ROW-xxx.spec.mjs      一个 row 一个 spec
│  └─ ROW-xxx.assert.json   断言契约（case expected ↔ spec 断言）
└─ tools/
   └─ check-assertions.mjs  协议与实现一致性校验（npm run assert:check）
```

---

## 3. 状态读取契约（关键：禁止各 spec 手写）

### 3.1 `flows/panel-state.mjs`

- `readPanelState(page, { targetId = "lenny" })`：返回**固定字段集**；
- `PANEL_STATE_KEYS`（字段契约，25 项）：

```text
locId, pos, hasLiveInter, inReach,
promptTitle, promptOptions, menuActions,
panels, panelIds, pausePanels, shopOpen,
banners, cards, toasts, panelText, body,
itemRows, invSource, inv, invCounts, uiCells,
quest, lennyStart, pistol, guideDone
```

- `assertPanelStateShape(state, expect, label)`：逐字段 `toHaveProperty`，缺字段立即失败（防止 `undefined` 进入业务断言）。

### 3.2 `flows/bag-state.mjs`

- `readBagState(page, { targetId })` = `readPanelState` + 追加字段；
- `BAG_STATE_KEYS` = `PANEL_STATE_KEYS` + `bagWindow, bagTitle, bagCells, gear, hud, equipPrimary, equipBelt, invSlots`；
- `assertBagStateShape(state, expect, label)`。

### 3.3 关键字段语义（易错点）

| 字段 | 含义 | 注意 |
|---|---|---|
| `hasLiveInter` | live 交互实例是否存在 | `interactionBlock` 必须传 live 实例（`l.getInter(id)` / `l.interById.get(id)`），传 `def.inter` 会恒返回「不可用」 |
| `inReach` | `interactionBlock` 返回值 | `null`=可交互；`no-live-inter` / `eval-error` / `block-err` / `eval-err` 属**判据失效**，需 fail-fast |
| `panelIds` | `#ui .panel[data-panel]` 可见面板 id | 面板存在性用稳定 id（`ui/panels.ts:232`），不要用 CSS class（如 `tone-money`） |
| `pausePanels` | `.esc-menu` 可见数 + `panels` 中含 `tone-system` 数 | **不含**业务面板（`#ui .panel[data-panel]` 是通用面板，不等于暂停层） |
| `menuActions` | `.world-menu-option[data-action]` | 稳定 id（如 `market`），文案 `promptOptions` 仅记录 |
| `inv` / `invCounts` / `invSlots` | 产品 `p.inv.slots` | `inv`=固定两物品计数；`invCounts`=全量 id→数量（口袋与背包共用同一份 inv，可做守恒）；`invSlots`=索引+id+数量（与 UI `.bm-cell[data-slot]` 对应） |
| `gear[].dragStack` | JSON 字符串 | 解析后 `id` / `n` / `ammo` 是稳定判据 |
| `equipPrimary` / `equipBelt` | `g.p.equip.primary` / `.belt` | 状态机判据（ItemStack） |

---

## 4. 起点归一（`flows/start.mjs`）

| API | 作用 |
|---|---|
| `waitSceneReady(page, { locId, stableMs, testInfo })` | 场景就绪门：route.view + 服务端连接 + 角色运行态 + 稳定窗口 + `loc.def.id` 匹配；有效心跳可续租测试时限 |
| `tpToPoint(page, target, { tolX, tolZ, tolY })` | 同场景 GM TP，直调 `g.backend.gm.teleport(x, z, y)`（与 `packages/precise-interact` 的 `findStand` 同一入口，不走 GM 面板）；校验偏差 / `grounded` / `swimming` / `vehicle` |
| `ensureStart(page, start, { locId, mode })` | 就绪 + 已在起点（≤0.5m）则不动，否则 TP；失败返回 `reason`（`scene-not-ready` / `no-scene` / `teleport-fail` / `tp-rejected`） |

规则：TP 只作 setup，不作为导航能力证据；导航段仍需真实走位。

---

## 4.1 场景切换（环境层，`flows/scene.mjs` + `flows/travel.mjs`）

**换图统一走产品 `travel.go` 服务端交接**（2026-12-11 实机校验通过）：

`leaveScene`（`scene.quit`，释放 seat）→ `ensureMap`（州地图 + lobby 就绪：`link.call` 可用且 `route.view.status="map"`）
→ `travelGo`（`g.act("travel.go",{id})` → Lobby `route.enter` 预留席位 → 整页导航到 `?realm-scene=...`）
→ `waitSceneReady`。

不使用 `g.go`：它只建本地 `LocationSim`，不建场景连接；remote 下 `link.downstream=null` 时
`ctl.*` 会被 Lobby 拒绝（toast「当前操作需要进入场景」），角色无法移动。
`session.returnToWorldMap()`（`scene.return`）不释放 seat，必须用 `leaveToMainMenu()`（`scene.quit`）。

| API | 作用 |
|---|---|
| `SCENES` | 场景登记：`roam`=迈阿密海滨特区 / `motel`=火烈鸟礁 / `prison`=红名号（`pin` 仅展示名） |
| `readScene` / `readLocId` / `readDownstream` | 只读状态（`downstream` 判断是否真在联机场景内） |
| `leaveScene(page)` | 退出场景（`scene.quit`）并等 `loc=null`、`downstream=false` |
| `ensureMap(page, { realm, epoch })` | 回州地图并等 lobby 就绪（`bootstrapGame` → 州地图 URL 兜底） |
| `travelGo(page, id, { timeoutMs })` | `travel.go` → 等导航 / `realm-scene` / `downstream` / `route=active`；返回 `{ ok, dest, navMs, scene, route }` |
| `enterScene(page, target, { force, travelTimeoutMs, testInfo, why })` | 场景唯一入口；`force` 即使已在目标也退出重进；返回 `{ ok, how, ms, reason, leave, map, travel, ready }` |
| `enterSceneOrSkip(page, target, { test, testInfo, reason })` | 用例封装：已在目标且 `downstream` 就只做确认；失败 `data-precondition` skip |

已知边界（实测）：`travel.go` 只在 `g.loc=null` 时走预留分支，`ensureMap` 负责把页面带回州地图并等 lobby 就绪；
导航后 `route.view.status` 必须为 `active`，`downstream` 必须存在，否则输入不可用。
换图是整页导航，客户端状态重建；`player.vehicle` 残留清理保留为兜底。
假 loading 兜底只能切 `hidden`，不要写内联 `display:none`（`scene.mjs`/`close-panels.mjs` 会顺手修复旧残留）。
CLI：`node scripts/travel-go.mjs <id> [--force] [--dry]`；`scripts/enter-loc.mjs` 同义。

**用例场景门禁**：`flows/spec-scene.mjs` 维护 spec → 场景映射（P=prison / B=motel / C,A=roam）。
`fixtures.mjs` 的 beforeEach 会按 spec 文件名自动调用 `enterScene`（不在目标地图先 travel-go，
已在本场景只做就绪确认）；`run-all-groups --ids` 未给 `--scene` 时按 id 推断分组场景，
跨场景 ids 直接报错要求显式 `--scene`。

### 4.1.1 加载 / HUD 就绪状态（`flows/start.mjs`）

产品没有 `__game.hud.ready` 之类的布尔量，DOM 门是权威信号：`#ui.scene-hud-pending` 在
`locEnter`/`locLeave` 时加上，`loadReveal.step()` 结束且 `loadingScreen.hidden=true` 后才移除
（`main.ts:818/866/1638-1644`）。`g.pendingH` 是**模拟时间追赶**（`core/game.ts:233/397`），与 HUD 无关。

| API | 作用 |
|---|---|
| `readSceneLoadState(page)` | 单次采样：`locId/hasServer/loading{Pending,Hidden,State,Location}/sceneHudPending/viewReady/playerReady/canvasReady/pos/...`；导航期返回 `null` |
| `sceneReadyReasons(sample, locId)` | 由采样推导阻塞原因：`loading-visible` / `hud-pending` / `no-server` / `player-not-ready` / `canvas-not-ready` / `loc-mismatch` |
| `waitSceneReady(page, { locId, stableMs, testInfo, onSample, onHeartbeat })` | 等到无阻塞原因并稳定，或 API 心跳租约失效；返回 `{ ready, sample, reasons, ms, samples, reasonMs, last }` |
| CLI `scripts/ready.mjs [--loc=] [--wait] [--timeout=] [--stable=]` | 单次查状态 / 等待；未就绪 exit 2，最后一行 JSON |

用法：脚本在依赖 HUD 的动作前可先 `readSceneLoadState` 判断；换图脚本由 `enterScene` 统一等
`scene-hud-pending` 消失。2026-12-11 实测换图后 `hud-pending` 累计 52s（真实资源加载），
不是判据错误；`loadingState` 在遮罩隐藏后可能仍残留 `"loading"`，以 `loadingHidden/loadingPresent` 为准。

---

## 4.2 GM 接口（`flows/gm.mjs` + `flows/env-init.mjs`）

**通道**：联机一律走 `g.backend.gm.*`（Admin 控制面，`backend/remote/gm.ts`），不要用客户端
`g.act("tools.*")`——服务端白名单不放行，返回 `null` 只代表「已发送」。返回统一
`{ ok, data, error }`（产品 `BackendResult`）。

**权限探测（rn-test 实测）**：`enabled=true`，`scope=world/5`，permissions 含
`scene.sim.apply` / `economy.gm.apply` / `world.clock.read|write` / `clan.*` / `client.issue.report`，
`allowGameSlotWrites=true`、`globalEconomy=true`。写操作前先 `gmProbe(page)`。

| 封装 | 产品端点 / 命令 | 用途 |
|---|---|---|
| `gmProbe(page)` / `gmCapabilities(page)` | `gm.capabilities`（只读） | 方法、权限、作用域 |
| `gmCall(page, method, args)` | 任意 `g.backend.gm.<method>` | 兜底/新方法 |
| `gmIdentity(page, "criminal")` | `SIM_COMMAND_KIND_IDENTITY` | 红名/平民 setup |
| `gmSelfDamage(page, {amount,kill})` | `SIM_COMMAND_KIND_SELF_DAMAGE` | 受击/击杀 |
| `gmTeleport(page, x, z, y?)` | `SIM_COMMAND_KIND_TELEPORT` | 仅 setup；落点用 `tpToPoint` 校验 |
| `gmGiveItem/equipWeapon/spawnVehicle/grantFurniture/grantSupply` | `economy.gm.apply` 各命令 | 物品与载具（默认禁止，除用例职责/授权） |
| `gmRunCommand(page, id)` | 面板命令目录 `GM_RUN_COMMANDS` | 钱/时钟/据点/进度等 |
| `gmSetSex/toggleGod/spawnBots/clearBots/setMiamiPopulation/setAiStrength/setInfiniteAmmo` | `scene.sim.apply` 各命令 | 世界与角色开关 |
| `gmAdmin(page, action, payload, {write})` | 任意 Admin action（游戏 origin） | 客户端未封装的服务端新接口 |
| `adminCall(action, body)`（`flows/admin-api.mjs`） | 任意 Admin 主机动作（rn-admin-test） | 只在管理后台暴露的动作 |
| `gmResetStory(page, {mode, clearResearchTree})` | Admin `gm.guide.reset` | **重置剧情**（初始化环境） |
| `gmResetLocalProgress(page)` | GM 面板「重置进度」等价 | 仅清 `robrun.online.*` + 刷新，不动服务端存档（破坏性） |

**重置剧情**：服务端 Admin 动作 `gm.guide.reset`（管理后台
`rn-admin-test.zaohua.top/api/admin/gm.guide.reset`；**游戏 origin 无此路由**，所以走
`flows/admin-api.mjs` 的 Node 客户端，账号与客户端一致，凭据取 `.env.local`）。
参数：`target_openid`（自动取 `__game.realm.openid`）、`mode`、`clear_research_tree`、可选 `realm_id`；
`mode` 枚举见 `GUIDE_RESET_MODES`：`lenny`（推荐，重置到「和莱尼谈谈」，保留越狱状态/州归属）、
`prison`（彻底回新手监狱）、`skipAll`（跳过全部引导）、`none`（不改主线目标）。写请求必须带
`op.op_id`，`admin-api` 自动补；未登录会按 `.env.local` 自动登录并重试一次。

环境初始化（单一入口，组合重置剧情 + 直达切图）：

```js
import { initTestEnv } from "../flows/env-init.mjs";

await initTestEnv(page, "roam", { resetStory: true });                    // 默认重置到「和莱尼谈谈」
await initTestEnv(page, "roam", { resetStory: true, resetStoryMode: "prison" }); // 彻底回新手监狱
await initTestEnv(page, "motel", { force: true });                        // 只归一场景（清运行时残留）
```

`admin-api.mjs` 的封装（Node 侧，Admin 主机；账号同客户端，取 `.env.local`，写动作自动补 `op.op_id`）：

| 封装 | 动作 | 说明 |
|---|---|---|
| `adminLogin` / `adminMe` / `adminCall` | `auth.login` / `auth.me` / 任意 | 登录、权限、通用直通 |
| `adminGuideReset(openid, {mode, clearResearchTree})` | `gm.guide.reset` | 重置剧情（lenny/prison/skipAll） |
| `adminCommercialReset(openid, {...})` | `gm.commercial.reset` | 清购买/外观/季票/R-Coin |
| `adminSceneSim(openid, command, params, {realmId})` | `scene.sim.apply` | 与游戏内同一套 SIM 命令 |
| `adminEconomyGm(openid, command, {targetId, count, realmId})` | `economy.gm.apply` | 发物品/武器/载具 |
| `adminYears` / `adminCoins` | `player.gm.years` / `economy.gm.coins` | 热度 / R-Coin |
| `adminClockGet` / `adminClockAdvance` | `world.clock.get|advance` | 服务器时钟 |
| `adminLocatePlayer` / `adminPlayerProfile` / `adminAccountList` / `adminAuditLog` / `adminRbac*` | 对应只读动作 | 查询；无 RBAC 时返回「没有这个操作的权限」 |

实测（2026-12-11）：`adminMe`、`world.clock.get`、`gm.locate_player` 可用；`player.profile.inspect`
对当前账号返回无权限（RBAC 限制，不是封装问题）；`gm.guide.reset` 用非法 mode / 缺 `op` 均被服务端拒绝且无副作用。

GM 边界：只做 setup，不做被测动作；传送/发物品/刷车等是否允许由用例职责或用户授权决定。

用例侧组件（`fixtures.mjs` 的 opt-in option）：

```js
test.use({ scene: "roam" }); // beforeEach 直达切图并等就绪；失败=环境错误（不 skip）
```

CLI（编排/手工）：

```
node scripts\enter-loc.mjs prison        # 直达红名号
node scripts\enter-loc.mjs motel --force # 重建火烈鸟礁（清残留）
node scripts\enter-loc.mjs roam --realm=5 # 主菜单时选目标州服后直达
```

实测（rn-test，2026-12-11）：`roam→motel` 2.6s、`roam→prison` 2.1s、`prison→roam` 2.5s，到达后 `grounded=true`、`pendingH=0`；
红名号 locName=`红名号`。已知：直达后渲染层第一帧可能先画水面/灰底再出场景（加载画面），就绪判据只看产品状态，不等像素。

---

## 4.3 会话与 OpenID 生命周期（`flows/session.mjs`）

**产品事实**：会话 `{openid, token, expires}` 存 `sessionStorage["redname.realm.session"]`（关页失效），
读取时过期即清；登录后 `/me` 返回 openid，产品强校验与本地会话一致；`__game.realm.openid` 与
`__game.openid` 是**账号身份**，`charId` 才是角色；服务端按 `seat.openid` 与
`openid + realm + epoch` 定位档案。

| API | 作用 |
|---|---|
| `readGameSession(page)` | 读 `{openid, realm, epoch, scene, expiresAt, expiresInSec, hasToken, accountMatches, expired}`；不读 token |
| `normalizeSession(raw)` | 纯归一（离线可测） |
| `requireOpenid(page, {expect, allowExpired})` | 取 openid；缺失/过期/与期望不符 → 抛 `[env]` 错误 |
| `assertOpenid(page, expect)` | 同上的语义别名 |
| `expectedOpenid()` | `RN_OPENID`（只作期望值，不作为数据源） |
| `invalidateSession()` | 清进程内缓存（换号/重登/排障） |
| `sessionAudit(ev, extra)` | 写 `recording/reports/session.jsonl`（切号/拒绝/重置审计） |

生命周期规则：

1. openid 只从运行时读，不写死；`RN_OPENID` 仅用于断言，防止跑错号做重置。
2. 每次读取检测切号（openid 变化）→ 清缓存并写 `switch` 审计。
3. 破坏性操作前必须过账号守卫：`gmResetStory` 校验「参数 openid = 页面 openid = 期望 openid」，
   不一致直接拒绝、不发请求；`initTestEnv({ expectOpenid })` 在初始化前同样校验。
4. Admin 会话有 TTL：登录响应 `expires_at_ms` 入缓存，到期前 60s 自动重登；并发登录单飞；
   `adminSession()` 只读返回剩余时间（不暴露 token）。
5. 会话过期/不一致属于**环境前置**问题（`[env]`），不是业务断言失败。

账号与档案范围：openid 确定人；`realm` + `epoch` 确定档案。`gmResetStory` 默认用页面会话的
`realm/epoch`，显式传参优先；`RESET_PRISON` 会同时复位 Lobby 永久档案（未越狱/未入州）。

---

## 5. LLM 语义评审（`flows/llm-judge.mjs`）

- `judgeDialogue({ segments, flags, quest, menuActions })` → `{ pass, reason, llm, judgeModel, promptVersion, fallback }`；
- HY4（`.env` 的 `HY4_URL/KEY/MODEL`）、`temperature: 0`、严格 JSON、prompt 版本 `dialogue-judge/v1`；
- **只评语义维度**，事实类（flag / guide.done / 结构 / 数量）由硬断言负责；
- LLM 不可用或非法输出 → 规则降级（`ruleVerdict`），不因此失败。

---

## 6. 断言协议（`<spec>.assert.json`）规范

### 6.1 顶层字段

| 字段 | 必填 | 说明 |
|---|---|---|
| `schemaVersion` | ✅ | 固定 `1` |
| `caseId` | ✅ | 必须等于 spec 文件名去掉 `.spec.mjs` |
| `spec` | ✅ | 必须等于 spec 文件名 |
| `caseSource` | ✅ | `case-packs/.../case.json`（需存在） |
| `expectedSource` | ✅ | `expected+successCriteria` / `desc` |
| `expected[]` | ✅ | 来自 case.json 的 expected + successCriteria 合并 |
| `assertions[]` | ✅ | 见 6.2 |
| `skip[]` | 建议 | 数据前置判定（`when` + `reason`） |
| `debug` | 可选 | `skipAlreadyComplete: false` + `assertions[]`（只校验 id/kind/oracle） |
| `stateFields[]` | 可选 | 本用例用到的状态字段，必须 ⊆ `PANEL_STATE_KEYS ∪ BAG_STATE_KEYS` |
| `evidence` | 建议 | `attach` / `screenshots` / `logs` |
| `oracleSources[]` | 建议 | 产品源码行号或参考文件 |

### 6.2 `assertions[]` 字段

| 字段 | 说明 |
|---|---|
| `id` | 唯一（`A0`/`A1`/…） |
| `expectedIndex` | 映射到 `expected[]`，每个 expected 至少一条断言 |
| `kind` | `hard`（决定 pass/fail）/ `soft`（失败仍判 failed）/ `info`（只记录，不影响结果） |
| `oracle` | 必须在 `check-assertions` 白名单内（见 6.4） |
| `op` | `eq` / `gte` / `gt` / `match` / `includes` / `notIncludes` / `increased` / `unchanged` / `near` |
| `value` | 类型必须与 `op` 匹配（见 6.5） |
| `timeoutMs` | 可选（poll 类） |
| `specLocation` | `ROW-xxx.spec.mjs:<行号>`，必须指向**真正的断言行** |
| `evidence` | `steps` / `screenshot:xxx.png` / 附件名 |

### 6.3 `kind` 语义（重要）

| kind | 用途 | 是否影响结果 |
|---|---|---|
| `hard` | 状态机 / 稳定 id / 结构 / 数值 | ✅ 失败即 failed |
| `soft` | 仍需校验但允许后续继续（如坐标容差） | ✅ 失败仍判 failed |
| `info` | 文案、UI 计数、语义评审等**易变**内容 | ❌ 只写 `text-check` annotation |

> 约定：**文案类一律 `info`**（toast / 标题 / 菜单文本 / 商品名 / UI 计数），避免改版导致用例红。

### 6.4 `oracle` 白名单（当前）

```text
introOpen, inReach, prompt.title, prompt.options, opened, quest,
guideFlags.kol, guideFlags.lennyStart, stats, stats.prison_spit, stats.prison_escaped,
locId, guideDone, steps, walk.done, walk.end, pos, panels, dialog, overlay,
hasLiveInter, talk, line, segments, pausePanels,
advances, menu.actions, menu.options, llm.verdict, body,
panel.ids, panel.text, items.count, flags.pistol, esc.presses,
inv.dp9_mk1, inv.pistol_ammo_1, toasts, banners, card.foot, card.cls,
bag.window, bag.title, bag.items, gear.primary, gear.dragStack, gear.count,
hud.mag, hud.res, hud.name, hud.cls, equip.primary, gear.dragStack.ammo,
gear.belt, gear.pocket, gear.pocket.empty, slot.menu, slot.menu.text, inv.counts
```

新增 oracle 必须同步 `test/tools/check-assertions.mjs` 的 `ORACLES`。

### 6.5 `op ↔ value` 类型规则

| op | value 类型 |
|---|---|
| `gte` / `gt` | number |
| `match` | string（通常 `"/regex/"`） |
| `includes` / `notIncludes` | string |
| `near` | object（含 `x`/`z`/`tolX`/`tolZ`） |
| `unchanged` | array（字段名列表） |
| `increased` | null |
| `eq` | 任意（与 oracle 语义一致） |

### 6.6 `specLocation` 与 matcher 形态规则

- 必须指向真实断言行；spec 改动后行号会漂移，**必须重跑 `npm run assert:check`**；
- matcher 必须与 op 对应：

| op | 期望 matcher |
|---|---|
| `gte` | `toBeGreaterThanOrEqual(` 或 `toBeGreaterThan(` |
| `gt` | `toBeGreaterThan(` |
| `match` | `toMatch(` / `toContain(` / `.test(` / `includes(` / `.length >` |
| `includes` | `includes(` / `toContain(` |
| `notIncludes` | `includes(` / `toContain(` / `toBe(false)` / `not.` |
| `eq` | `toBe(` / `toBeNull(` / `toEqual(` / `toBeTruthy(` / `toBeFalsy(` |
| `near` | `Math.abs(` / `toBeCloseTo(` |
| `unchanged` / `increased` | 与 `before` 比较（大小写不敏感） |

- `kind: "info"` **跳过** matcher 与派生布尔校验。

---

## 7. `check-assertions` 校验规则（`npm run assert:check`）

对 `test/specs/ROW-*.spec.mjs` + 同名 `.assert.json` 逐条执行：

1. **协议结构**：`schemaVersion===1`、`caseId`/`spec` 匹配、`expected`/`assertions` 非空、`caseSource` 文件存在；
2. **断言字段**：`id` 存在且唯一、`expectedIndex` 越界检查、`kind ∈ {hard, soft, info}`、`oracle`/`op` 在白名单、`specLocation` 前缀匹配 spec 文件名；
3. **op ↔ value 类型**（6.5）；
4. **matcher 形态**（6.6，`info` 跳过）；
5. **派生布尔拦截**：`const x = a >= b` 这类派生量禁止作为 `gte`/`gt` 的断言对象（箭头函数 `=>` 已排除误判）；
6. **字段存在性**：若 spec 使用 `readPanelState` / `readBagState`，则 `expect(<stateVar>.<field>` 中的 `field` 必须在 `PANEL_STATE_KEYS ∪ BAG_STATE_KEYS` 内（状态变量名白名单：`before/after/market/shop/unlocked/claimed/restored/state/menu/probe/s/bagOpen/afterDrag/closed/hudState/gearState/afterIn/afterOut`）；
7. **stateFields**：协议声明的字段必须 ⊆ 状态契约；
8. **覆盖**：`expected[]` 每一项至少一条断言；至少一条 `hard`；
9. **debug**：`skipAlreadyComplete === false`，`debug.assertions[]` 校验 id/kind/oracle（不要求覆盖 expected）。

失败时输出 `<caseId>/<assertionId>: <原因>` 并 `exit 1`。

---

## 8. spec 实现规范

1. **step 化**：`test.step("…")` 拆分：前置校验 / 环境预检与起点归一 / 判据前置 / 交互 / 校验 / UI 回退；
2. **数据前置用 `test.skip(true, "data-precondition: …")`**，不硬跑；业务失败用 `expect`；
3. **判据前置 + fail-fast**：
   ```js
   await expect.poll(async () => (await readXxxState(page)).hasLiveInter, { timeout: 5_000 }).toBe(true);
   const probe = await readXxxState(page);
   if (ORACLE_ERRORS.has(probe.inReach)) throw new Error(`oracle-invalid: inReach=${probe.inReach}（判据失效，非业务失败）`);
   ```
4. **多条件一起成立用 `toPass()`**，不拼字符串比较；
5. **条件点击 + 显式超时**：元素可能不存在时先 `count()/isVisible()`，点击加 `{ timeout: 5_000 }`；状态驱动用 `expect.poll` 替代固定等待；
6. **状态机/结构/稳定 id 为硬断言**；文案/UI 计数/语义评审为 `info`（`noteText` 写 `text-check` annotation）；
7. **UI 回退**：用例结束必须让面板栈为空（`panelIds=[]`、`pausePanels=0`、无 `tone-system`），避免污染后续脚本；
8. **debug（`RN_DEBUG=1`）**：不因 already-complete skip；只卡交互可达 + 幂等（数量/flag 不变、不可再领），状态变化只记录；
9. **状态读取只用 flow**（`readPanelState` / `readBagState` + `assert*Shape`），禁止 spec 内手写 evaluate 返回对象。

---

## 8.1 前置校验分层（禁止用物品数量严格相等做前置）

前置必须用**权威状态**；物品数量是**结果态**（装备 / 购买 / 消耗 / 丢弃都会变）：

| 行为 | 对数量的影响 | 实机证据 |
|---|---|---|
| 装备 | `inv.slots` 移除 → `equip.primary` | ROW-024：`inv.dp9_mk1` 1→0，`equipPrimary.id=dp9_mk1` |
| 购买 | 数量增加 | ROW-026 约束：不点 `$280` 卡片，否则变 2 把 |
| 消耗 / 丢弃 / 转移 | 数量减少 | 药品 / 弹药 / 容器 |

| 层 | 用什么 | 例子 | 失败处理 |
|---|---|---|---|
| `scene` | `locId` / `waitSceneReady` / `ensureStart` | motel、场景就绪 | `skip data-precondition` |
| `input` | `ensureInput` / `hasInter` | 输入未被阻塞、交互点存在 | `skip data-precondition` |
| `state`（权威） | `guideFlags.*` / `guideDone` / `stats.*` / `equip.*` | `pistol===1`、`lennyStart===1`、`done` 含 `lenny_talk` | `skip data-precondition` |
| `inventory`（宽松） | 仅 `>= min` / `> 0`，**禁止严格相等** | `inv.dp9_mk1 < 1` | `skip data-precondition` |
| `oracle` | `hasLiveInter` / `inReach` 判据有效性 | `no-live-inter` / `eval-error` | `throw oracle-invalid` |
| `ui`（不推荐） | 文案类（quest / prompt / toast） | — | 存量兼容，`assert:check` 告警 |

统一 flow：`test/flows/preconditions.mjs`

```js
const pre = checkPreconditions(state, {
  locId: "motel",
  flags: { pistol: 1 },          // 权威资格（严格相等）
  done: ["lenny_talk"],          // 进度
  minCounts: { "inv.dp9_mk1": 1 }, // 物品仅宽松存在性
});
if (!pre.ok) test.skip(true, `data-precondition: ${pre.failures.join("; ")}`);
```

协议：`skip[].kind` 必填（`scene|input|state|inventory|oracle|ui`），`check-assertions` 校验：

- `kind` 与 `when` 匹配；
- `state` 不得引用物品数量（`inv.*` / `invCounts.*` / `pistol.total`）；
- `inventory` 禁止严格相等（`=== N` / `!== N`，`N ≠ 0`）；
- `ui` 仅告警（建议移除或降级为 info）。

结果断言可用**守恒**（`after === before`）或用例定义的绝对值；前置只用权威状态 + 宽松存在性。

## 9. 已迁移用例与协议要点

| 用例 | expected | assertions | kinds | stateFields | debug | 要点 |
|---|---|---|---|---|---|---|
| ROW-012 | 4 | 6 | hard/soft | — | 4 | 监狱交谈，`interact` + poll `guideFlags.kol` |
| ROW-013 | 4 | 5 | hard/soft | — | 4 | 踢盘回话，`stats.prison_spit increased` |
| ROW-014 | 4 | 4 | hard/soft | — | 3 | 乘艇到 motel，`locId` / `guideDone` |
| ROW-012-014 | 5 | 7 | hard/soft | — | — | 串联回归 |
| ROW-019 | 5 | 11 | hard/soft | — | 4 | 走到莱尼 + 可交互 + 零副作用；`hasLiveInter` + `oracle-invalid` |
| ROW-020 | 6 | 13 | hard/soft | — | 3 | 对话逐段；`advances` / `dialog` / `llm.verdict` |
| ROW-021 | 6 | 13 | hard/info/soft | 19 | 3 | 黑市 + ESC 回退；固化 `market` / `shop` |
| ROW-023 | 8 | 16 | hard/info | 23 | 5 | 免费手枪领取；`inv.*` / `flags.pistol` / 回退校验 |
| ROW-024 | 6 | 15 | hard/info | 17 | 2 | Tab 拖枪到主武器槽；`gear.*` / `hud.*` / `equip.primary` |
| ROW-025 | 6 | 14 | hard/info | 21 | 2 | 口袋往返；扫描全部口袋、`inv.counts` 守恒 |

---

## 10. 跑测与产物

```cmd
cd /d D:\codes\redname-agent-testing\test

npm run assert:check        # 协议与实现一致性校验
npm run test:019            # 单条
npm run test:debug:019      # 弱校验（RN_DEBUG=1）
npm run login               # 需要换账号/会话失效时（会清 cookie 重登）
```

产物：

```text
test/.reports/report.json / junit.xml / html/index.html / env.json
test/.reports/artifacts/specs-ROW-xxx-.../
├─ *.png                    步骤截图
├─ attachments/steps        结构化状态快照（before/after/中间态）
└─ attachments/restore      UI 回退结果（panelIds/panels/pausePanels）
case-packs/_batch/session-<runId>/preflight.jsonl / watchdog.jsonl
```

判读优先级：业务 `steps` 附件 > `restore` > 截图 > 框架报告。

---

## 11. 同事校验清单

- [ ] `npm run assert:check` 通过（输出 `assertion contracts OK: N`）；
- [ ] 每个 `expected[]` 至少一条断言，且至少一条 `hard`；
- [ ] 硬断言只依赖：状态机 flag / 稳定 id（`data-panel`/`data-action`/`data-slot`/`dragStack.id`/`inv` id）/ 结构 / 数值；
- [ ] 文案、UI 计数、语义评审全部为 `info`（`noteText`），不参与 pass/fail；
- [ ] `specLocation` 指向真实断言行（改 spec 后已重跑 `assert:check`）；
- [ ] `stateFields` ⊆ 状态契约；spec 未手写 evaluate 状态对象；
- [ ] 起点归一走 `ensureStart` / `waitSceneReady`；TP 只作 setup；
- [ ] 判据前置（`hasLiveInter`）+ `oracle-invalid` fail-fast 存在；
- [ ] 元素可能不存在时用条件点击 + 显式 timeout；异步状态用 `expect.poll` / `toPass`；
- [ ] 用例结束有 UI 回退校验（`panelIds=[]`、`pausePanels=0`、无 `tone-system`）；
- [ ] `oracleSources` 指向产品源码或参考实现，可复核。

---

## 12. 常见坑（已实测）

| 坑 | 说明 |
|---|---|
| `interactionBlock` 传定义对象 | 必须 live 实例（`getInter`/`interById`），否则恒「不可用」 |
| 读不存在的状态字段 | 统一走 `readPanelState`/`readBagState` + `assert*Shape`；`check-assertions` 会拦字段不存在 |
| 派生布尔 + 数值 matcher | 断言原始 oracle 数值（如 `shop.itemRows`），不要 `expect(itemsVisible).toBeGreaterThanOrEqual(1)` |
| 无条件点击可能不存在的元素 | 条件点击 + `{ timeout }`，否则 auto-wait 30s 表现为“卡住” |
| 面板判据用 CSS class | 用 `#ui .panel[data-panel]` id；`tone-money`/`tone-system` 来源不明 |
| 暂停层口径 | `.esc-menu` + `tone-system`；业务面板不算暂停层 |
| 文案硬断言 | 一律降 `info`，否则改版即红 |
| 固定等待 | 用 `expect.poll` / web-first 断言 |
| 位置/槽位假设 | 断言扫描全部口袋/槽位；拖拽源用 `invSlots` 定位，label 仅兜底 |
| 报告被覆盖 | 每次跑测覆盖 `.reports`；需要留档时先备份或看 `case-packs/_batch/session-*` |
