#!/usr/bin/env node
/**
 * check-coord-guard：站位/坐标健壮性静态检查（纳入 npm run assert:check）。
 *
 * 固化规则（源自实测事故：ROW-047 写死 motel 站位，场景切到 prison 后该坐标是海面 → TP 落水）：
 * 1. 硬编码坐标常量（x/z 为数字）**被用于 TP/站位**（tpToPoint / ensureStart / resolveStand / teleport）时，
 *    同文件必须存在场景门禁（`ensureScene(` 或 `ensureStart(...locId` 或 `waitSceneReady(...locId`），
 *    否则报错；确实需要时用 `// coord-guard: allow <原因>` 显式豁免。
 * 2. `test/specs/**` 与非白名单 flow 中禁止裸 `gm.teleport(`（必须走 tpToPoint / resolveStand 以获得
 *    车外/落地/非水域校验）。白名单：test/flows/{start,tp,vehicle-stand,stand}.mjs。
 * 3. `test/specs/**` 中禁止直接调用 `findStand(`（它不校验水域/落地），必须用 `resolveStand(`。
 * 4. `test/specs/**` 使用 `tpToPoint(` 时必须同时有朝向校验（`faceTarget(` / `resolveStand(`）—— TP 不改朝向，
 *    而 prompt 识别只看 `view.yaw`（实测：只写 `player.yaw` 不出 prompt）。起点归一（`ensureStart`/`readEntryPoint`/`prepareOpenSpot`）不涉及交互朝向，视为豁免。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");
const DIRS = ["test/specs", "test/flows"];
const TELEPORT_WHITELIST = new Set([
  "test/flows/start.mjs",
  "test/flows/tp.mjs",
  "test/flows/vehicle-stand.mjs",
  "test/flows/stand.mjs",
]);
const errors = [];
const warnings = [];

const files = [];
for (const dir of DIRS) {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) continue;
  for (const f of fs.readdirSync(abs)) if (/\.mjs$/.test(f)) files.push(path.join(dir, f));
}

for (const rel of files) {
  const norm = rel.replace(/\\/g, "/");
  const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
  const lines = src.split(/\r?\n/);
  const isSpec = norm.startsWith("test/specs");
  const hasSceneGate = /ensureScene\(|ensureStart\([^)]*locId|waitSceneReady\([^)]*locId/.test(src);
  const hasAllow = /\/\/\s*coord-guard:\s*allow/.test(src);

  // 规则 1：坐标常量 + 是否被用于 TP
  const coordConsts = new Map();
  lines.forEach((l, i) => {
    const m = l.match(/(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*\{([^}]*)\}/);
    if (!m) return;
    const body = m[2];
    if (/\bx\s*:\s*-?\d/.test(body) && /\bz\s*:\s*-?\d/.test(body)) coordConsts.set(m[1], i + 1);
  });
  for (const [name, line] of coordConsts) {
    const used = new RegExp(`(tpToPoint|ensureStart|resolveStand|teleport)\\(\\s*(page\\s*,\\s*)?${name}\\b`).test(src);
    if (!used) continue;
    if (hasSceneGate || hasAllow) {
      warnings.push(`${rel}:${line} 坐标常量 ${name} 用于 TP，但已有场景门禁/豁免（OK）`);
    } else {
      errors.push(`${rel}:${line} 坐标常量 ${name} 用于 TP/站位，但缺少场景门禁（ensureScene / ensureStart+locId / waitSceneReady+locId）；确需写死时加 \`// coord-guard: allow <原因>\``);
    }
  }

  // 规则 2：裸 gm.teleport
  lines.forEach((l, i) => {
    if (!/gm\.teleport\(/.test(l)) return;
    if (TELEPORT_WHITELIST.has(norm)) return;
    errors.push(`${rel}:${i + 1} 裸 gm.teleport（缺少车外/落地/非水域校验）→ 用 tpToPoint / resolveStand`);
  });

  // 规则 3：spec 用 tpToPoint 时必须配朝向校验（TP 不改朝向；prompt 识别只看 view.yaw）
  if (isSpec && /\btpToPoint\(/.test(src) && !/faceTarget\(|faceWithPrompt\(|faceTo\(|qualify\(|resolveStand\(|ensureStart\(|readEntryPoint\(|prepareOpenSpot\(/.test(src) && !hasAllow) {
    errors.push(`${rel} 使用 tpToPoint 但没有朝向校验（faceTarget/resolveStand）；起点归一（ensureStart/readEntryPoint/prepareOpenSpot）视为豁免`);
  }

  // 规则 4：spec 直接用 findStand
  if (isSpec) {
    lines.forEach((l, i) => {
      if (/\bfindStand\(/.test(l) && !/resolveStand|precise-interact/.test(l)) {
        errors.push(`${rel}:${i + 1} 直接调用 findStand（不校验水域/落地）→ 改用 resolveStand`);
      }
    });
  }
}

if (warnings.length) for (const w of warnings) console.log(`[coord-guard] ${w}`);
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log(`coord-guard OK: ${files.length} files scanned`);
