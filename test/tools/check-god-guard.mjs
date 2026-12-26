#!/usr/bin/env node
/**
 * check-god-guard：红名 / 刷敌 / 长流程非 HP 校验用例的「锁血前置 + 恢复」静态门禁（纳入 npm run assert:check）。
 *
 * 背景（2026-12-17 实测）：特区内红名会被清场事件/店警/刷出的敌人提前打倒，导致 ROW-237 等非 HP 用例
 * 在切枪/瞄准阶段被动跳过或假失败。规则：只要不是校验玩家 HP/护甲/受击/倒地/死亡/重生，红名/装备/刷敌
 * 流程统一在建立红名前 beginGodGuard，并在 finally/afterEach 用 restoreGodGuard 按基线恢复。
 *
 * 检查规则：
 * 1. 扫描 test/specs/*.spec.mjs；命中红名/刷敌入口（ensureCriminal / gmIdentity(criminal) / gmEquipWeapon /
 *    gmEnsureWeapon / setupG1WeaponPrecondition / gmSpawnBots）的用例，必须满足其一：
 *    - 文件自身含 beginGodGuard/withGodGuard 与 restoreGodGuard（直接守卫）；
 *    - 通过已接入守卫的共享 flow（security-case / g1-dev-g1-01 / g1-dev-g1-02）执行（共享守卫）；
 *    - 在 HP_EXEMPT 中显式登记（校验玩家血量/护甲/受击/倒地/死亡/重生，保留真实伤害链路）。
 * 2. 带 beginGodGuard/withGodGuard 的 spec 必须同时有恢复（restoreGodGuard 或 withGodGuard 自动 finally）。
 * 3. spec 内禁止裸调 gmToggleGod( / gmReadGodState(（翻转语义且把未就绪误当 false），统一走 flows/god-guard.mjs。
 * 4. 共享 flow 必须保留 beginGodGuard/restoreGodGuard 成对守卫，防止后续重构删掉恢复。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");
const SPEC_DIR = path.join(ROOT, "test/specs");
const FLOW_DIR = path.join(ROOT, "test/flows");

/** 明确豁免的 HP/伤害/倒地/死亡用例（必须保留真实伤害链路，禁止锁血）。 */
const HP_EXEMPT = new Map([
  ["ROW-099", "校验 maskUp 中途受击 HP/护甲下降与动作打断"],
  ["ROW-240", "校验换弹中受击 HP 下降"],
  ["ROW-242", "校验非致命伤害 HP 下降、受击反馈与用药回升"],
  ["ROW-243", "校验致命伤倒地/死亡路径与倒地面板"],
  ["ROW-244", "校验倒地、爬行、放弃与 AI 救援"],
  ["ROW-245", "校验死亡、死亡背包与车内致命伤"],
  ["ROW-246", "校验巡警重生免疫与受击伤害"],
  ["ROW-247", "校验溺水掉血、倒地、死亡重生与 AI 救援"],
  ["ROW-320", "0517 校验倒地/HP 刷新后实际表现，保留真实伤害链路（0518 红名入口在 flow helper 内）"],
]);

/** 已内置统一守卫的共享 flow（spec 通过其前置/清理间接获得守卫）。 */
const GUARDED_FLOWS = new Map([
  ["security-case.mjs", ["test/flows/security-case.mjs"]],
  ["g1-dev-g1-01.mjs", ["test/flows/g1-dev-g1-01.mjs"]],
  ["g1-dev-g1-02.mjs", ["test/flows/g1-dev-g1-02.mjs"]],
]);

const RED_NAME_TRIGGER = /ensureCriminal\s*\(|gmIdentity\s*\(\s*(?:[^,\n]+,\s*)?["']criminal["']|gmEquipWeapon\s*\(|gmEnsureWeapon\s*\(|setupG1WeaponPrecondition\s*\(|gmSpawnBots\s*\(/;
const GUARD_BEGIN = /beginGodGuard\s*\(|withGodGuard\s*\(/;
const GUARD_RESTORE = /restoreGodGuard\s*\(/;
const RAW_GOD_CALL = /\b(?:gmToggleGod|gmReadGodState)\s*\(/;

const errors = [];
let scanned = 0;
let direct = 0;
let shared = 0;
let exempt = 0;

// 先核验共享 flow 自身守卫成对存在
for (const [name, files] of GUARDED_FLOWS) {
  for (const rel of files) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    if (!GUARD_BEGIN.test(src) || !GUARD_RESTORE.test(src)) {
      errors.push(`${rel}: 共享守卫 flow ${name} 缺少 beginGodGuard/restoreGodGuard 成对实现`);
    }
  }
}

for (const file of fs.readdirSync(SPEC_DIR).filter((f) => f.endsWith(".spec.mjs")).sort()) {
  const src = fs.readFileSync(path.join(SPEC_DIR, file), "utf8");
  const row = (file.match(/ROW-[\d-]+/) || [file])[0];
  const trigger = RED_NAME_TRIGGER.test(src);
  const imports = [...src.matchAll(/from\s+["']\.\.\/flows\/([^"']+)["']/g)].map((m) => m[1]);
  const sharedFlow = [...GUARDED_FLOWS.keys()].find((n) => imports.includes(n) || src.includes(`flows/${n}`));
  const hasBegin = GUARD_BEGIN.test(src);
  const hasRestore = GUARD_RESTORE.test(src);
  const rawGod = RAW_GOD_CALL.test(src);

  // 扫描全部 spec 的裸 god 调用
  if (rawGod) errors.push(`${file}: 禁止裸调 gmToggleGod/gmReadGodState，统一改用 flows/god-guard.mjs（beginGodGuard/restoreGodGuard）`);

  // 有 guard 的 spec 必须成对恢复（withGodGuard 自带 finally）
  if (hasBegin && !hasRestore && !/withGodGuard\s*\(/.test(src)) {
    errors.push(`${file}: 使用了 beginGodGuard 但缺少 restoreGodGuard 恢复（需在 finally/afterEach 解除）`);
  }

  scanned += 1;
  if (!trigger) continue;
  if (HP_EXEMPT.has(row)) { exempt += 1; continue; }
  if (sharedFlow) { shared += 1; continue; }
  if (hasBegin && hasRestore) { direct += 1; continue; }
  errors.push(`${file}: 命中红名/装备/刷敌入口但缺少统一锁血守卫；非 HP 校验请用 beginGodGuard + finally/afterEach restoreGodGuard（HP/倒地类请登记 HP_EXEMPT）`);
}

if (errors.length) {
  console.error([...new Set(errors)].join("\n"));
  process.exit(1);
}
console.log(`god-guard OK: ${scanned} specs scanned (direct=${direct}, shared=${shared}, hpExempt=${exempt})`);
