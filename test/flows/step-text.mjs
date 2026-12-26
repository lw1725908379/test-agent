/**
 * step-text：把 specs/flows 写入平台步骤列表的 name/message 统一转成「中文、面向人读」的业务描述。
 *
 * 背景（2026-12-16 用户口径）：平台「执行步骤」里绝对禁止出现仅 RN/ROW 编号或
 * `solano 星澜 S4 轿车 car_sedan`、`nameOk=true` 这类内部标识/裸变量名，完全看不懂。
 * skill S8 要求：steps.name/message 必须中文可读（布尔用「是/否」、空值用「无」），原始字段只进附件/run.log。
 *
 * 本模块是所有 addStep/addG1Step 的统一出口：
 * - stepName：RN 编号 → 原始用例中文「用例描述」（读 csv-cases 主流程冒烟 JSON）；保留业务后缀；
 * - stepMessage：`key=value` → 中文字段标签、内部车型/武器/身份标识 → 产品中文名、true/false → 是/否、
 *   `data-precondition(kind)` → 中文前置分类。
 */
import fs from "node:fs";
import path from "node:path";

const CSV_CASES = path.resolve(import.meta.dirname, "../../csv-cases/RedName_1127版本_主流程冒烟用例.json");

const CASE_TITLES = new Map();
try {
  const doc = JSON.parse(fs.readFileSync(CSV_CASES, "utf8"));
  for (const c of doc?.cases ?? []) {
    const id = String(c?.caseId ?? "").trim();
    const title = String(c?.用例描述 ?? "").trim();
    if (id && title) CASE_TITLES.set(id, title);
  }
} catch { /* CSV 缺失时回退为通用中文名 */ }

const TOKEN_LABELS = {
  // 载具/车型（内部 id → 中文展示名）
  rental: "海湾公社租用掀背车",
  solano: "星澜 S4 轿车",
  van: "铁锚 H3 厢式货车",
  blaze: "炽焰 C8 肌肉跑车",
  car_hatchback: "掀背车",
  car_sedan: "轿车",
  car_cargo_van: "厢式货车",
  car_luxury: "肌肉跑车",
  // 武器
  dp9_mk1: "USP Mk1",
  mc10_mk1: "MAC-10 Mk1",
  kl545_mk1: "AK-74 Mk1",
  harris500_mk1: "莫斯伯格 500 Mk1",
  pistol_ammo_1: "手枪弹药",
  rifle_ammo_1: "步枪弹药",
  // 道具
  minidrill: "迷你钻机",
  lockpick: "开锁器",
  medkit: "战术急救包",
  // 身份/场景
  criminal: "红名劫匪",
  civilian: "普通游客",
  police: "巡警",
  roam: "迈阿密",
  motel: "火烈鸟礁",
  // 布尔/空值
  true: "是",
  false: "否",
  null: "无",
  undefined: "无",
  unknown: "未知",
  none: "无",
  reason: "原因",
  timeout: "超时",
  error: "错误",
  active: "当前武器",
  input: "输入",
  state: "状态",
};

const KEY_LABELS = {
  // 状态/结果
  ok: "成功", reason: "原因", error: "错误", err: "错误", state: "状态", detail: "详情",
  passed: "通过", failed: "失败", skipped: "跳过",
  // 位置/场景
  locId: "场景", loc: "场景", zone: "区域", zoneAt: "所在区域", zoneType: "区域类型", zoneName: "区域名称",
  x: "横向坐标", z: "纵向坐标", y: "高度",
  // 载具
  uid: "车辆编号", vehicle: "载具", defId: "车型", def: "车型", model: "车型", name: "显示名",
  roll: "侧倾角", pitch: "俯仰角", speed: "车速", lat: "侧滑速度", yaw: "朝向", yawRate: "转向角速度",
  trunkCash: "后备箱现金", panel: "面板", shot: "枪击损伤", panelDamage: "部件损伤", shotDamage: "枪击损伤",
  nameOk: "名称一致", modelOk: "模型一致",
  exit: "下车成功", exitOk: "下车成功", reboard: "重新上车成功", reOk: "重新上车成功",
  inCar: "在车内", inVehicle: "在车内", driver: "司机", passengers: "乘客", cargo: "货物", cargoHeld: "正在搬货",
  trunk: "后备箱", tab: "页签", capacity: "容量", attempts: "尝试次数", owned: "已拥有",
  fwd: "前进位移", back: "后退位移", steered: "转向成功", speed: "车速", moved: "位移", fly: "腾空",
  inMap: "在地图内", near: "靠近边界", locked: "已上锁", owner: "车主", destroyed: "已报废",
  fwd: "前进位移", steered: "转向成功", reboard: "重新上车成功", changed: "已变化",
  radio: "电台", siren: "警笛", Q: "Q 键", N: "N 键", tab: "页签",
  stuckOpen: "卡住常开", unlocked: "已解锁", open: "已打开", opened: "已打开", lock: "门锁",
  method: "开锁方式", noiseCount: "声响次数", zoneType: "区域类型", zoneName: "区域名称",
  doorUnchanged: "车门状态未变化", noExtra: "无额外收益", driven: "已驶离", still: "仍存在",
  rearUnhurt: "车尾未受损", recall: "召回成功", collisionOff: "碰撞损坏开关关闭",
  closed: "已完成", doorUnchanged: "车门状态未变化",
  // 战斗
  hp: "生命值", hpDrop: "生命值下降", hpRise: "生命值回升", maxHp: "生命值上限", armor: "护甲",
  mag: "弹匣", reserve: "备弹", total: "合计", ammo: "弹药", shot: "已开火", reload: "换弹中",
  stillReload: "仍在换弹", aimed: "瞄准中", shoulder: "越肩方向", cam: "视角", sh: "越肩方向",
  downed: "已倒地", downLeft: "倒地剩余时间", alive: "存活", fate: "结局", died: "已死亡",
  ejected: "已弹出", frozen: "已冻结", immuneLeft: "无敌剩余时间", immuneLeftWas: "受击前无敌剩余时间",
  drop19: "第19秒掉血", drop21: "第21秒掉血", revived: "已复活", panel: "面板存在",
  clock: "倒计时", allowed: "允许操作", heal: "治疗中", shotDuring: "治疗中开火",
  emptyShot: "空仓开火推进", invented: "凭空造弹", chatShot: "聊天焦点开火", text: "输入文本",
  civShot: "游客开火", pre: "切换前", post: "切换后", crawlEnabled: "允许爬行",
  canGiveUp: "可放弃", late: "迟到", early: "提前", fireBlock: "开火阻断原因", action: "动作",
  // 道具/搜刮/门
  kind: "类型", filter: "筛选条件", doors: "候选门", zoneName: "区域名称", target: "目标",
  title: "标题", options: "选项", blocked: "被阻断原因", missingTool: "缺少工具", count: "数量",
  drilling: "钻开中", drillEnd: "钻开结束时刻", residual: "残留数量", compact: "紧凑",
  baseline: "基线", before: "处理前", after: "处理后", size: "大小", deg: "方向角",
  // 枪击/部件损坏
  SHOT_PANEL_DAMAGE: "射击部件损坏开关", COLLISION_PANEL_DAMAGE: "碰撞部件损坏开关",
  unchanged: "未变化", panelDamage: "部件损伤值", shotDamage: "枪击损伤值", parts: "部件列表",
  sparkAbsent: "无火花表现", houseBlock: "房屋阻挡", overlap: "重叠件数", weapons: "武器列表", bag: "背包",
  // 其他
  via: "方式", holdMs: "按住毫秒", downLeft: "倒地剩余秒数", arrow: "方向", source: "来源",
  status: "状态", targetId: "目标编号", id: "编号", seq: "序号", accounts: "账号", trials: "尝试次数",
  crouch: "蹲伏", reloadLoaded: "换弹已装填", lastShotT: "开火时刻", immuneUntil: "无敌截止时刻",
  swimming: "游泳中", grounded: "已落地", activeWeapon: "当前武器", weapon: "武器", ammoId: "弹药编号",
  label: "标签", value: "数值", at: "时刻", ms: "耗时毫秒", mode: "模式", input: "输入",
  crouched: "蹲伏中", sprinting: "冲刺中", sprint: "冲刺", ratio: "比值", stay: "停留",
  beforeBag: "背包基线", afterBag: "背包结果", delta: "变化量", removed: "已移除", added: "新增",
  give: "发放", consume: "消耗", med: "药品数量", medBefore: "用药前药品", medAfter: "用药后药品",
  threshold: "阈值", shotT: "开火时刻", downedScreen: "倒地面板", hurtVignette: "受击暗角",
  panelIds: "可见面板", targetHpBefore: "目标受击前生命", targetHpAfter: "目标受击后生命",
  distM: "位移米", magDelta: "弹匣变化", magBefore: "弹匣变化前", magAfter: "弹匣变化后",
  reserveBefore: "备弹变化前", reserveAfter: "备弹变化后", totalBefore: "合计变化前", totalAfter: "合计变化后",
  reloadStarted: "自动换弹已开始", secondShot: "第二枪推进开火时刻", firstShot: "第一枪成功",
  magAfterFirst: "第一枪后弹匣", magCap: "弹匣容量", reserveTarget: "目标备弹", phase: "阶段",
  granted: "已发放数量", remaining: "剩余数量", suppressed: "已压制", inReach: "已进入交互距离",
  menuOpen: "菜单已打开", prompt: "提示", optionsCount: "选项数", panelOpen: "面板已打开",
  hasLoot: "存在可搜刮物", movedCount: "移动件数", beforeCount: "操作前数量", afterCount: "操作后数量",
  control: "对照", targetCount: "目标数量", downPool: "倒地值", left: "剩余", bagCount: "背包件数",
  trunkCount: "后备箱件数", expected: "期望", actual: "实际", start: "开始", end: "结束",
};

const KIND_LABELS = { scene: "场景", state: "状态", inventory: "道具/背包", input: "输入", gm: "GM 前置", product: "产品状态", unknown: "未知" };

function replaceTokens(text) {
  let out = String(text ?? "");
  const tokens = Object.keys(TOKEN_LABELS).sort((a, b) => b.length - a.length);
  for (const token of tokens) {
    const esc = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // 仅替换独立的 id / 布尔值，避免误伤中文或普通英文单词内部
    out = out.replace(new RegExp(`(?<![A-Za-z0-9_])${esc}(?![A-Za-z0-9_])`, "g"), TOKEN_LABELS[token]);
  }
  return out;
}

function titleOf(caseCode) {
  const id = String(caseCode ?? "").trim();
  return CASE_TITLES.get(id) ?? null;
}

/** 步骤名称：RN/ROW 编号映射为业务中文描述；无中文的代号映射为通用中文步骤名。 */
export function humanStepName(name) {
  let text = String(name ?? "").trim();
  if (!text) return "业务步骤";
  const rn = /^(RN-\d{4}-\d{4})(?:[~\/,，、-]\s*(?:RN-)?\d{2,4})*\s*(.*)$/.exec(text);
  if (rn) {
    const title = titleOf(rn[1]);
    const suffix = String(rn[2] ?? "").trim().replace(/^[-—:：\s]+/, "");
    if (title) return suffix ? `${title}：${suffix}` : title;
  }
  if (/^(RN|ROW)-[\d~\/-]+$/.test(text)) {
    const ids = text.match(/RN-\d{4}-\d{4}/g) ?? [];
    const title = ids.length ? titleOf(ids[0]) : null;
    return title ?? "业务校验步骤";
  }
  if (/^S\d+$/.test(text)) return "前置准备";
  if (/^[A-Z]\d+$/.test(text)) return "业务校验步骤";
  text = replaceTokens(text);
  if (!/[\u4e00-\u9fff]/.test(text)) return "业务校验步骤";
  return text;
}

/** 步骤备注/消息：key=value 转中文标签、内部标识转中文名、布尔转是/否，保证面向人读。 */
export function humanStepMessage(message) {
  if (message === null || message === undefined) return "无";
  let text = typeof message === "string" ? message : JSON.stringify(message);
  if (!text.trim()) return "无";
  text = text.replace(/data-precondition\s*\(\s*([^)]+)\s*\)\s*[:：]?/g, (_, k) => `前置不满足（${KIND_LABELS[String(k).trim()] ?? String(k).trim()}）：`);
  text = text.replace(/\b([A-Za-z_][A-Za-z0-9_]*)=/g, (_, key) => `${KEY_LABELS[key] ?? "字段"}：`);
  text = text.replace(/\bSHOT_PANEL_DAMAGE\b/g, KEY_LABELS.SHOT_PANEL_DAMAGE);
  text = text.replace(/\bCOLLISION_PANEL_DAMAGE\b/g, KEY_LABELS.COLLISION_PANEL_DAMAGE);
  text = replaceTokens(text);
  text = text.replace(/\s+/g, " ").trim();
  if (!/[\u4e00-\u9fff]/.test(text)) text = `结果：${text}`;
  return text;
}

export function humanStep(name, message) {
  return { name: humanStepName(name), message: humanStepMessage(message) };
}
