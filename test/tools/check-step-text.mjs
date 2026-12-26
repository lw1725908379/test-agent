import fs from "node:fs";
import path from "node:path";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";

/**
 * 静态门禁：平台「执行步骤」可读性。
 * 规则（2026-12-16 用户口径）：绝对禁止 steps.name 只是 RN/ROW 编号、或 message 只有
 * `solano 星澜 S4 轿车 car_sedan` / `nameOk=true` / `exit=true reboard=true` 这类内部标识与裸变量名。
 * - 所有写 steps 的 spec/flow 必须通过 flows/step-text.mjs 的 humanStepName/humanStepMessage 统一转中文；
 * - 对典型非法样例做运行时自检，确保经过 formatter 后不再出现裸编号/内部车型标识/英文键值。
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const errors = [];

function walk(dir, out) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (ent.name.endsWith(".mjs")) out.push(p);
  }
}

const files = [];
walk(path.join(ROOT, "specs"), files);
walk(path.join(ROOT, "flows"), files);

// 运行时自检：截图里的非法步骤经 formatter 后必须变成中文业务描述
const BAD_SAMPLE_RE = /\b(RN-\d{4}-\d{4}|ROW-\d{3})\b|\b(solano|van|blaze|car_sedan|car_cargo_van|car_luxury|car_hatchback|nameOk|reboard|exit)\s*=/;
const samples = [
  ["RN-1127-0354", "solano 星澜 S4 轿车 car_sedan"],
  ["RN-1127-0352", "exit=true reboard=true"],
  ["RN-1127-0353", "nameOk=true"],
];
for (const [rawName, rawMsg] of samples) {
  const name = humanStepName(rawName);
  const msg = humanStepMessage(rawMsg);
  if (!/[\u4e00-\u9fff]/.test(name) || /^(RN|ROW)-/.test(name)) errors.push(`step-text self-check: stepName 未转中文（${rawName} -> ${name}）`);
  if (!/[\u4e00-\u9fff]/.test(msg) || BAD_SAMPLE_RE.test(msg)) errors.push(`step-text self-check: stepMessage 仍含不可读标识（${rawMsg} -> ${msg}）`);
}

for (const full of files) {
  const rel = path.relative(ROOT, full).replace(/\\/g, "/");
  const src = fs.readFileSync(full, "utf8");
  if (rel !== "flows/step-text.mjs" && /\bhumanStep(Name|Message)?\s*\(/.test(src)) {
    const expectedRel = rel.startsWith("specs/") ? "../flows/step-text.mjs" : "./step-text.mjs";
    const importRe = new RegExp(`import\\s*\\{[^}]*\\bhumanStepName\\b[^}]*\\bhumanStepMessage\\b[^}]*\\}\\s*from\\s*["']${expectedRel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']`);
    if (!importRe.test(src)) errors.push(`${rel}: 调用 humanStepName/humanStepMessage 但缺少对应 step-text.mjs 导入`);
  }
  const writesSteps = /addStep\s*\(|addG1Step\s*\(|steps\.push\s*\(|result\.steps\.push\s*\(/.test(src);
  if (!writesSteps) continue;
  const usesHelper = src.includes("humanStepName(") && src.includes("humanStepMessage(");
  if (usesHelper) continue;
  // 调用已包装 flow 导出的步骤 helper（如 addStep/addG1Step/addG2Step/addG1DownStep）且本地不自行写 steps：豁免
  const importsFlowStepHelper = /import[\s\S]*?from\s+["']\.\.?\/flows\/[^"']+\.mjs["']/.test(src)
    && /import\s*\{[^}]*\b(addStep|addG1Step|addG2Step|addG1DownStep)\b[\s\S]*?\}\s*from\s*["']\.\.?\/flows\//.test(src);
  const definesStepHelper = /(const|function|export function)\s+(addStep|addG1Step|addG2Step|addG1DownStep|add)\s*=/.test(src);
  if (importsFlowStepHelper && !definesStepHelper) continue;
  errors.push(`${rel}: 写 steps 但未通过 flows/step-text.mjs（humanStepName/humanStepMessage）统一转中文`);
}

if (errors.length) {
  console.error([...new Set(errors)].join("\n"));
  process.exit(1);
}
console.log(`step-text OK: ${files.length} files scanned`);
