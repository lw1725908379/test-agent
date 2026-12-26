import fs from "node:fs";
import path from "node:path";
import { PANEL_STATE_KEYS } from "../flows/panel-state.mjs";
import { BAG_STATE_KEYS } from "../flows/bag-state.mjs";
import { VEHICLE_STATE_KEYS } from "../flows/vehicle-state.mjs";
import { MASK_STATE_KEYS } from "../flows/mask.mjs";
import { DOOR_STATE_KEYS } from "../flows/door.mjs";
import { LOOT_STATE_KEYS } from "../flows/loot-state.mjs";

const ALL_STATE_KEYS = new Set([
  ...PANEL_STATE_KEYS, ...BAG_STATE_KEYS, ...VEHICLE_STATE_KEYS,
  ...MASK_STATE_KEYS, ...DOOR_STATE_KEYS, ...LOOT_STATE_KEYS,
]);

const ROOT = path.resolve(import.meta.dirname, "../..");
const SPECS = path.join(import.meta.dirname, "..", "specs");
const ORACLES = new Set([
  "introOpen", "inReach", "prompt.title", "prompt.options", "opened", "quest",
  "guideFlags.kol", "guideFlags.lennyStart", "stats", "stats.prison_spit", "stats.prison_escaped",
  "locId", "guideDone", "steps", "walk.done", "walk.end", "pos", "panels", "dialog", "overlay",
  "hasLiveInter", "talk", "line", "segments", "pausePanels",
  "advances", "menu.actions", "menu.options", "llm.verdict", "body",
  "panel.ids", "panel.text", "items.count", "flags.pistol", "esc.presses",
  "inv.dp9_mk1", "inv.pistol_ammo_1", "toasts", "banners", "card.foot", "card.cls",
  "bag.window", "bag.title", "bag.items", "gear.primary", "gear.dragStack", "gear.count",
  "hud.present", "hud.mag", "hud.res", "hud.name", "hud.cls", "equip.primary", "gear.dragStack.ammo",
  "pistol.total", "inv.dp9_mk1.delta",   "gear.belt", "gear.pocket", "gear.pocket.empty", "slot.menu", "slot.menu.text", "inv.counts",
  "vehicle.count", "task.activeStep", "drive.plan", "drive.ok", "drive.crossTrack", "drive.rec", "drive.waypoints", "drive.hits", "drive.dynamic", "realm.open", "realm.pin", "realm.enter", "route.location", "loc.name", "loading", "vehicle.inCar", "vehicle.driver", "vehicle.passengers", "vehicle.seat", "vehicle.recall", "hud.inCar", "hud.drive", "hud.vname", "hud.speed", "hud.speedCap", "hud.driveHp", "hud.keys", "stats.vehicle_entered", "camera.mode", "vehicle.defId", "vehicle.owner", "vehicle.hp", "vehicle.name", "vehicle.distance",
  "garage.rental", "garage.count", "menu.options.count", "quest.subs",
  "menu.scrollHint", "menu.selected.index", "menu.hidden", "menu.effect", "containers.verified", "wheel.menus", "menu.scrollHint.text", "menu.initial.index", "menu.model.match", "menu.lootOpen",
  "chat.open", "chat.input", "chat.value", "chat.focused", "chat.delta", "chat.disabled", "chat.party", "chat.sent", "chat.escMenu",
  "focus.hasFocus", "focus.blur", "focus.movedAway", "focus.shot", "focus.recover", "focus.fireBaseline", "focus.input",
  "identity", "hud.identity", "hud.identity.tab", "weapon.active", "weapon.lastShotT",
  // 身份 / 面具（ROW-092~102）
  "masked", "action.kind", "action.dur", "action.t", "action.gone", "action.label", "hud.action", "cargo", "cargo.ground", "hp", "armor", "damage.events", "weapon.ammo",
  "menu.blocked", "menu.missingTool",
  // 门与封锁（ROW-110~120）
  "door.state", "door.method", "door.opened", "door.noise", "zone.entered", "zone.containers",
  // 容器搜刮链（ROW-121、121-134）
  "loot.key", "loot.pending", "loot.visible", "loot.empty", "loot.freeMainCells", "loot.cash", "loot.conserved", "loot.scan",
  "container.opened", "container.looted",
  // 安防警报/通缉（ROW-135；电控警报倒计时）
  "wanted", "alarm.wantedChip", "alarm.panelDisabled", "notoriety.points", "alarm.visible", "alarm.pending",
  "alarm.bypassPanel", "alarm.label", "alarm.time",
  "security.panelOptionReady", "security.eKeyPair",
  "security.observerComplete", "security.observerSamples", "security.searchResult", "security.searchInputPath",
  "security.groupPending", "security.groupRinging", "security.alarmStateReadable", "security.alarmSourceList",
  "security.alarmPhaseObserved", "security.officerArrival", "security.officerInZoneSamples", "security.officerActivity",
  "security.officerAwareness", "security.officerAwarenessObserved", "security.alarmAbsent", "security.hudAlarmAbsent",
  "security.menuVisible", "security.menuTitleMatches", "security.menuExplicitEnabled", "security.hudDisabled", "security.menuBlockedAlarmDisabled",
  "security.cameraGeometry", "security.cameraFeedback", "security.cameraSampleCount",
  "security.containerFresh", "security.panelStateReadable", "security.repairClassification",
  "security.newAlarmBaseline", "security.alarmAfterReadable", "security.baselineReadable",
  "alarm.countdownWindow", "alarm.countdownDecrease", "alarm.countdownScreenshots",
  "action.walk.dist", "action.walk.forward", "action.jump.rise", "action.jump.grounded",
  "action.comma.toastFirst", "action.comma.toastThird", "input.pointerLock", "action.look.yawDelta",
  "action.crouch.crouched", "action.crouch.camDrop", "action.stand.crouched", "action.stand.camRise",
  "npc.total", "npc.invalid", "npc.reachable", "npc.failed", "npc.charMissing",
  "npc.prompt", "npc.promptTitle", "npc.nearestId", "npc.nearestDistMargin", "npc.speak",
  "npc.oracleValid", "npc.facing", "npc.inReach", "npc.env", "npc.distRadiusMargin", "npc.distCaseMargin",
  "npc.titleMatchesTarget", "npc.promptCount", "npc.actionCount", "npc.action", "npc.nearestIsTarget",
  "npc.promptGoneBlocked", "npc.promptGoneFacingAway",
  "action.move.dist", "action.move.forwardRatio", "action.move.rightRatio", "action.move.leftRatio", "action.move.backRatio", "action.move.camStable",
  "action.sprint.walkSpeed", "action.sprint.sprinting", "action.sprint.ratio",
  "action.sprint.releasedSprinting", "action.sprint.releaseRatio",
  // 搜刮/破解/展柜/散件（ROW-160~166）
  "loot.menuReady", "loot.usbMidUnchanged", "loot.usbSettled", "loot.usbCooldown",
  "loot.firstOptionReady", "loot.repeatBlockedIsCooldown", "loot.repeatNoSideEffect",
  "loot.menuOptionReady", "loot.midNoReward", "loot.cancelNoReward", "loot.restartHack",
  "loot.scatterPreviewReady", "loot.scatterRewardGained",
  "loot.displayBreakMenuReady", "loot.displayBroken", "loot.displayBrokenGlass", "loot.displayTakeReady",
  "loot.displayStepReward", "loot.displayEmptyBlocked", "loot.displayRepeatNoSideEffect",
  "loot.scatterThreePreview", "loot.scatterThreeReward", "loot.scatterThreeFinal",
  // 合并登记（merger，2026-12-16）：G1 瞄准 / 越肩
  "intent.aimed", "view.shoulder",
  // i18n 走查（ROW-441）
  "lang.current", "i18n.switched", "i18n.coverage", "i18n.anomalies",
]);
const OPS = new Set(["eq", "gte", "gt", "match", "includes", "notIncludes", "increased", "unchanged", "near"]);
const KINDS = new Set(["hard", "soft", "info"]);

// 前置分层：资格/进度用 state，物品只允许宽松存在性，禁止严格相等
const SKIP_KINDS = new Set(["scene", "input", "state", "inventory", "oracle", "ui"]);
const SKIP_PATTERNS = {
  scene: /locId|waitSceneReady|ensureStart|startDist|scene|terminal|终端|场景|交互点|resolveStandTarget|stand/i,
  input: /ensureInput|hasInter|overlay|loading|焦点|stand|站位|findStand|menu|exit|option/i,
  state: /guideFlags\.|guideDone|stats\.|equip\.|gear|garage|clock|vehicle|menu|rent|option|车辆|召唤|租车|activeStep|enter_miami|任务|identity|criminal|civilian|masked|身份|面具|container|opened|looted|一次性|柜|容器|door|门|开锁|撬锁|lockpick|key|专用门禁|工具/i,
  inventory: /inv\.|invCounts\.|pistol\.total|items\.|freeMainCells|背包|空格|格|开锁器|lockpick|钥匙|工具/i,
  oracle: /hasLiveInter|inReach|oracle-invalid|no-live-inter|eval-error|block-err/i,
  ui: /quest|文案|prompt|toast/i,
};
const warnings = [];

// 协议层：op 与 value 类型必须匹配
const VALUE_RULES = {
  gte: (v) => typeof v === "number",
  gt: (v) => typeof v === "number",
  match: (v) => typeof v === "string",
  includes: (v) => typeof v === "string",
  notIncludes: (v) => typeof v === "string",
  near: (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v),
  unchanged: (v) => Array.isArray(v),
  increased: (v) => v === null || v === undefined,
  eq: () => true,
};

// 实现层：specLocation 处的 matcher 必须与 op 对应（info 只记录，不校验）
const MATCHER_RULES = {
  gte: [/toBeGreaterThan(OrEqual)?\(/],
  gt: [/toBeGreaterThan\(/],
  match: [/toMatch\(/, /toContain\(/, /\.test\(/, /includes\(/, /\.length\s*>/],
  includes: [/includes\(/, /toContain\(/],
  notIncludes: [/includes\(/, /toContain\(/, /toBe\(false\)/, /not\./],
  eq: [/toBe\(/, /toBeNull\(/, /toEqual\(/, /toBeTruthy\(/, /toBeFalsy\(/],
  near: [/Math\.abs\(/, /toBeCloseTo\(/],
  unchanged: [/before/i],
  increased: [/before/i],
};

// 实现层：断言读取的状态字段必须由 readPanelState 返回
const STATE_VARS = new Set([
  "before", "after", "market", "shop", "unlocked", "claimed", "restored", "state", "menu", "probe", "s",
  "bagOpen", "afterDrag", "closed", "hudState", "gearState", "afterIn", "afterOut", "rented", "menuState", "boarded", "exited",
]);
const METHOD_NAMES = new Set([
  "length", "join", "includes", "some", "every", "filter", "map", "at", "slice", "toFixed", "trim",
  "replace", "match", "test", "startsWith", "endsWith", "toLowerCase", "toUpperCase", "find", "reduce",
  "sort", "concat", "split", "padStart", "toString", "valueOf", "dataset", "classList", "style",
  "getAttribute", "querySelector", "querySelectorAll", "push", "pop", "keys", "values", "entries",
]);

const errors = [];

const specs = fs.existsSync(SPECS)
  ? fs.readdirSync(SPECS).filter((f) => /^ROW-.*\.spec\.mjs$/.test(f) && !f.includes("-tmp"))
  : [];

for (const specFile of specs) {
  const id = specFile.replace(/\.spec\.mjs$/, "");
  const contractFile = path.join(SPECS, id + ".assert.json");
  const specPath = path.join(SPECS, specFile);
  if (!fs.existsSync(contractFile)) {
    errors.push(`${id}: 缺少 ${id}.assert.json`);
    continue;
  }
  const src = fs.existsSync(specPath) ? fs.readFileSync(specPath, "utf8") : "";
  const lines = src.split(/\r?\n/);

  // 派生布尔量：const x = a >= b / a === b ...（不能作为 gte/gt 的断言对象）
  const derivedBool = new Set();
  for (const m of src.matchAll(/const\s+([A-Za-z_$][\w$]*)\s*=\s*([^;\n]*);/g)) {
    const expr = m[2].replace(/=>/g, ""); // 排除箭头函数，避免把 => 误判成比较
    if (/(>=|<=|===|!==|>|<)/.test(expr)) derivedBool.add(m[1]);
  }

  // 断言读取的状态字段必须存在于 readPanelState 契约
  if (src.includes("readPanelState") || src.includes("readBagState") || src.includes("readVehicleState")) {
    for (const m of src.matchAll(/expect(?:\.soft)?\(\s*([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)/g)) {
      const [, varName, field] = m;
      if (!STATE_VARS.has(varName)) continue;
      if (METHOD_NAMES.has(field)) continue;
      if (!ALL_STATE_KEYS.has(field)) {
        errors.push(`${id}: spec 断言读取 ${varName}.${field}，但状态契约未返回该字段`);
      }
    }
  }

  let j;
  try {
    j = JSON.parse(fs.readFileSync(contractFile, "utf8"));
  } catch (error) {
    errors.push(`${id}: JSON 解析失败 ${error.message}`);
    continue;
  }
  if (j.schemaVersion !== 1) errors.push(`${id}: schemaVersion 必须为 1`);
  if (j.caseId !== id) errors.push(`${id}: caseId=${j.caseId}`);
  if (j.spec !== specFile) errors.push(`${id}: spec 字段不匹配`);
  if (!Array.isArray(j.expected) || j.expected.length === 0) errors.push(`${id}: expected 为空`);
  if (!Array.isArray(j.assertions) || j.assertions.length === 0) errors.push(`${id}: assertions 为空`);
  if (j.caseSource && !fs.existsSync(path.join(ROOT, j.caseSource))) errors.push(`${id}: caseSource 不存在`);
  if (Array.isArray(j.stateFields)) {
    for (const f of j.stateFields) {
      if (!ALL_STATE_KEYS.has(f)) errors.push(`${id}: stateFields 含未知字段 ${f}`);
    }
  }

  const covered = new Set();
  for (const a of j.assertions || []) {
    const tag = `${id}/${a.id ?? "?"}`;
    if (!a.id) errors.push(`${id}: assertion 缺 id`);
    if (!Number.isInteger(a.expectedIndex) || a.expectedIndex < 0 || a.expectedIndex >= (j.expected || []).length) {
      errors.push(`${tag}: expectedIndex 越界`);
    } else {
      covered.add(a.expectedIndex);
    }
    if (!KINDS.has(a.kind)) errors.push(`${tag}: kind 非法（hard|soft|info）`);
    if (!ORACLES.has(a.oracle)) errors.push(`${tag}: oracle 非法 ${a.oracle}`);
    if (!OPS.has(a.op)) errors.push(`${tag}: op 非法 ${a.op}`);
    if (!a.specLocation || !String(a.specLocation).startsWith(specFile)) {
      errors.push(`${tag}: specLocation 不匹配 ${a.specLocation ?? ""}`);
    }

    // 协议层：op ↔ value 类型
    const valueRule = VALUE_RULES[a.op];
    if (valueRule && !valueRule(a.value)) {
      errors.push(`${tag}: op=${a.op} 与 value 类型不匹配（value=${JSON.stringify(a.value)}）`);
    }

    // 实现层：matcher 形态 + 派生布尔拦截（info 只记录，跳过）
    if (a.kind !== "info") {
      const loc = String(a.specLocation || "").match(/:(\d+)$/);
      if (loc) {
        const n = Number(loc[1]);
        const chunk = lines.slice(n - 1, n + 3).join("\n");
        if (chunk.includes("expect(") || chunk.includes("expect.soft(")) {
          const rules = MATCHER_RULES[a.op] || [];
          if (rules.length && !rules.some((r) => r.test(chunk))) {
            errors.push(`${tag}: spec ${a.specLocation} 未使用与 op=${a.op} 匹配的 matcher`);
          }
          const target = chunk.match(/expect(?:\.soft)?\(\s*([A-Za-z_$][\w$.]*)/)?.[1];
          if (target && derivedBool.has(target) && ["gte", "gt"].includes(a.op)) {
            errors.push(`${tag}: 断言对象 ${target} 是派生布尔量，不能用 op=${a.op}（应断言原始 oracle 数值）`);
          }
        }
      }
    }
  }
  for (let i = 0; i < (j.expected || []).length; i += 1) {
    if (!covered.has(i)) errors.push(`${id}: expected[${i}] 未被断言覆盖`);
  }
  if (!(j.assertions || []).some((a) => a.kind === "hard")) errors.push(`${id}: 至少需要一条 hard 断言`);

  if (Array.isArray(j.skip)) {
    for (const s of j.skip) {
      const tag = `${id}/skip`;
      const when = String(s.when || "");
      if (!s.kind) {
        errors.push(`${tag}: 缺少 kind（scene|input|state|inventory|oracle）`);
        continue;
      }
      if (!SKIP_KINDS.has(s.kind)) {
        errors.push(`${tag}: kind 非法 ${s.kind}`);
        continue;
      }
      const pattern = SKIP_PATTERNS[s.kind];
      if (!pattern.test(when)) {
        errors.push(`${tag}: kind=${s.kind} 与 when 不匹配（when=${when}）`);
      }
      if (s.kind === "state" && /inv\.|invCounts\.|pistol\.total/.test(when)) {
        errors.push(`${tag}: 资格/进度前置不得引用物品数量（when=${when}）`);
      }
      if (s.kind === "inventory" && /(===|!==)\s*[1-9]\d*/.test(when)) {
        errors.push(`${tag}: inventory 前置禁止严格相等（when=${when}），请用 > 0 / >= 1`);
      }
      if (s.kind === "ui") {
        warnings.push(`${tag}: kind=ui（表现层前置）已不推荐，建议移除或降级为 info（when=${when}）`);
      }
    }
  }

  if (j.debug) {
    if (j.debug.skipAlreadyComplete !== false) errors.push(`${id}: debug.skipAlreadyComplete 应为 false`);
    for (const a of j.debug.assertions || []) {
      const tag = `${id}/debug/${a.id ?? "?"}`;
      if (!a.id) errors.push(`${id}/debug: assertion 缺 id`);
      if (!KINDS.has(a.kind)) errors.push(`${tag}: kind 非法`);
      if (!ORACLES.has(a.oracle)) errors.push(`${tag}: oracle 非法 ${a.oracle}`);
    }
  }
}

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
if (warnings.length) console.warn(warnings.join("\n"));
console.log(`assertion contracts OK: ${specs.length}`);
