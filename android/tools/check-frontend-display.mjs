#!/usr/bin/env node
/**
 * 门禁：Android 冒烟用例前端展示（执行步骤/校验 + 关键截图/录像）业务一致性。
 * 基准：PC 冒烟做法（test/specs/ROW-012-014.spec.mjs 的 steps/shots 业务文案、
 * test/runner/server.mjs 的 copyShots/SHOT_LABELS/finalizeRunStatus、
 * test/tools/check-step-text.mjs 的步骤可读性门禁）与门户 page.mjs 渲染字段。
 * 规则文档：.codebuddy/skills/rn-android-frontend-display/SKILL.md
 * 用法：
 *   node android/tools/check-frontend-display.mjs [--static] [--json]
 *   node android/tools/check-frontend-display.mjs --run <runId> [--base http://127.0.0.1:8788] [--json]
 *   node android/tools/check-frontend-display.mjs --file <run.json|result.json> [--json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateMounts } from '../../tools/sync-android-frontend-display-mounts.mjs';
export { evaluateMounts };

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ANDROID = path.resolve(HERE, '..');
const ROOT = path.dirname(ANDROID);
const BUSINESS_STEP_STATUSES = new Set(['passed', 'failed', 'skipped', 'blocked', 'not-run']);
const CJK_RE = /[\u3400-\u9fff]/gu;
const TECH_NAME_PATTERNS = [
  [/^\s*S\d+[a-z]?\b/i, '技术阶段编号（S0/S1/S2b…）'],
  [/\b(?:environment-account|story-start-normalization|walk-start-to-broker|face-broker|row012-talk|subsequent-story|cleanup-evidence|mobile-walk-to-dock|talk-executed|oracle-invalid)\b/i, '内部阶段/状态标识'],
  [/\b[a-z0-9]+_[a-z0-9_]+\b/i, 'snake_case 内部键'],
  [/\b[a-z]+(?:[A-Z][a-z0-9]*)+\b/, 'camelCase 内部键'],
  [/\b(?:RN|ROW)-\d{3,4}(?:-\d+)?\b/i, 'RN/ROW 裸编号'],
  [/\b\w+\.(?:png|jpe?g|webp|mp4|webm|mov)\b/i, '文件名'],
];
const GENERIC_SHOT_LABELS = new Set(['截图', '关键截图', '现场截图', '过程截图', '截图1', '截图2', 'screenshot', 'shot', 'image']);

function violation(code, where, detail) { return {code, where, detail}; }
export function cjkCount(text) { return (String(text ?? '').match(CJK_RE) || []).length; }
export function hasBusinessChinese(text) { return cjkCount(text) >= 2; }
export function technicalNameReason(text) {
  const value = String(text ?? '');
  for (const [re, label] of TECH_NAME_PATTERNS) if (re.test(value)) return label;
  return null;
}
export function isVideoShot(shot) {
  return Boolean(shot) && (String(shot.kind || '').toLowerCase() === 'video'
    || /\.(?:mp4|webm|mov|m4v)$/i.test(String(shot.name || shot.file || '')));
}
function baseNoExt(name) { return String(name || '').replace(/\.(?:png|jpe?g|webp|bmp|gif)$/i, ''); }

/** 校验前端“执行步骤/校验”行：中文业务名、PC 同形业务状态、可读备注。 */
export function evaluateSteps(steps) {
  const out = [];
  if (!Array.isArray(steps) || steps.length === 0) {
    out.push(violation('steps-empty', 'steps', '执行步骤为空'));
    return out;
  }
  const seen = new Map();
  steps.forEach((step, idx) => {
    const where = `steps[${idx + 1}]`;
    if (!step || typeof step !== 'object') { out.push(violation('step-invalid', where, '步骤不是对象')); return; }
    const name = String(step.name ?? '').trim();
    if (!name) out.push(violation('step-name-not-chinese', where, '步骤名称为空'));
    else {
      if (!hasBusinessChinese(name)) out.push(violation('step-name-not-chinese', where, `步骤名不是可读中文业务描述: ${name}`));
      const tech = technicalNameReason(name);
      if (tech) out.push(violation('step-name-technical', where, `步骤名含${tech}: ${name}`));
      if (seen.has(name)) out.push(violation('step-name-duplicate', where, `步骤名重复: ${name}`));
      seen.set(name, idx);
    }
    const status = String(step.status ?? '').trim();
    if (!BUSINESS_STEP_STATUSES.has(status)) {
      out.push(violation('step-status-invalid', where, `状态应为 passed/failed/skipped/blocked/not-run，实际: ${status || '(空)'}`));
    }
    const msg = String(step.message ?? '').trim();
    if (['failed', 'blocked', 'skipped', 'not-run'].includes(status) && !msg) {
      out.push(violation('step-message-missing', where, `${status} 步骤缺少可读原因/证据摘要`));
    }
    if (msg.length > 500) out.push(violation('step-message-too-long', where, 'message 超过 500 字符'));
  });
  return out;
}

/** 校验前端“关键截图/录像”行：业务中文 label、无技术名/重复、passed 必须有截图。 */
export function evaluateShots(shots, {caseStatus = null} = {}) {
  const out = [];
  const list = Array.isArray(shots) ? shots : [];
  if (caseStatus === 'passed' && !list.some((s) => s && !isVideoShot(s))) {
    out.push(violation('shots-empty', 'shots', 'passed 用例必须有关键截图'));
  }
  if (!list.length) return out;
  const labels = new Map();
  list.forEach((shot, idx) => {
    const where = `shots[${idx + 1}]`;
    if (!shot || typeof shot !== 'object') { out.push(violation('shot-invalid', where, '截图项不是对象')); return; }
    const name = String(shot.name ?? '').trim();
    const label = String(shot.label ?? '').trim();
    if (!name) out.push(violation('shot-name-missing', where, '缺少截图文件名'));
    if (isVideoShot(shot)) {
      if (!label || !/过程录像/.test(label) || !hasBusinessChinese(label)) {
        out.push(violation('video-label-invalid', where, `录像标签应为「过程录像」业务文案，实际: ${label || '(空)'}`));
      }
      if (label && (label === name || label === baseNoExt(name))) out.push(violation('video-label-invalid', where, '录像标签不能等于文件名'));
      return;
    }
    if (!label) { out.push(violation('shot-label-not-chinese', where, `截图 ${name || '(无文件)'} 缺少业务标签`)); return; }
    if (label === name || label === baseNoExt(name)) out.push(violation('shot-label-technical', where, `截图标签不能直接使用文件名: ${label}`));
    const tech = technicalNameReason(label);
    if (tech) out.push(violation('shot-label-technical', where, `截图标签含${tech}: ${label}`));
    if (!hasBusinessChinese(label) || GENERIC_SHOT_LABELS.has(label)) {
      out.push(violation('shot-label-not-chinese', where, `截图标签必须是中文业务画面名: ${label}`));
    }
    if (labels.has(label)) out.push(violation('shot-label-duplicate', where, `截图标签重复: ${label}`));
    else labels.set(label, idx);
  });
  return out;
}

export function evaluateFrontendRows({steps, shots, caseStatus = null} = {}) {
  return [...evaluateSteps(steps), ...evaluateShots(shots, {caseStatus})];
}

/** 校验 require 门控：{gateKey: 允许值 | 允许值数组} 必须全部等于当前 result.gates 实际值。 */
export function gateRequiresSatisfied(requires, gates = {}) {
  if (!requires || typeof requires !== 'object') return {ok: true, missing: []};
  const missing = [];
  for (const [key, allowed] of Object.entries(requires)) {
    const actual = gates?.[key];
    const ok = Array.isArray(allowed) ? allowed.includes(actual) : actual === allowed;
    if (!ok) missing.push(`${key}=${actual ?? '(missing)'}(需 ${Array.isArray(allowed) ? allowed.join('/') : allowed})`);
  }
  return {ok: missing.length === 0, missing};
}

/**
 * 校验断言合同中的 frontendDisplay（PC 同形业务合同）：
 * - schemaVersion=1、中文业务 steps 非空、中文业务 label 的 shots 非空且不重复；
 * - requires 为 {gate: value|value[]}；
 * - 对应 spec 源码必须已接入 frontendDisplay。
 */
export function evaluateContract(contract, {specSource = '', where = 'contract'} = {}) {
  const out = [];
  if (!contract || typeof contract !== 'object') {
    out.push(violation('contract-missing', where, '缺少 frontendDisplay 展示合同'));
  } else {
    if (contract.schemaVersion !== 1) out.push(violation('contract-invalid', where, 'schemaVersion 必须为 1'));
    const steps = Array.isArray(contract.steps) ? contract.steps : [];
    if (!steps.length) out.push(violation('contract-step-invalid', where, '合同 steps 为空'));
    const stepNames = new Set();
    steps.forEach((s, i) => {
      const w = `${where}.steps[${i + 1}]`;
      const name = String(s?.name ?? '').trim();
      if (!name || !hasBusinessChinese(name)) out.push(violation('contract-step-invalid', w, `步骤名必须是中文业务描述: ${name || '(空)'}`));
      else {
        const tech = technicalNameReason(name);
        if (tech) out.push(violation('contract-step-invalid', w, `步骤名含${tech}: ${name}`));
        if (stepNames.has(name)) out.push(violation('contract-step-invalid', w, `步骤名重复: ${name}`));
        stepNames.add(name);
      }
    });
    const shots = Array.isArray(contract.shots) ? contract.shots : [];
    if (!shots.length) out.push(violation('contract-shot-invalid', where, '合同 shots 为空'));
    const shotNames = new Set();
    const labels = new Map();
    shots.forEach((s, i) => {
      const w = `${where}.shots[${i + 1}]`;
      const name = String(s?.name ?? '').trim();
      const label = String(s?.label ?? '').trim();
      if (!name) out.push(violation('contract-shot-invalid', w, '缺少截图文件名'));
      else if (shotNames.has(name)) out.push(violation('contract-shot-invalid', w, `截图文件重复: ${name}`));
      else shotNames.add(name);
      if (!label) out.push(violation('contract-shot-invalid', w, '缺少业务截图标签'));
      else {
        if (!hasBusinessChinese(label) || GENERIC_SHOT_LABELS.has(label)) out.push(violation('contract-shot-invalid', w, `截图标签必须是中文业务画面名: ${label}`));
        if (label === name || label === baseNoExt(name)) out.push(violation('contract-shot-invalid', w, `截图标签不能使用文件名: ${label}`));
        const tech = technicalNameReason(label);
        if (tech) out.push(violation('contract-shot-invalid', w, `截图标签含${tech}: ${label}`));
        if (labels.has(label)) out.push(violation('contract-shot-invalid', w, `截图标签重复: ${label}`));
        else labels.set(label, i);
      }
      if (s?.requires !== undefined) {
        if (!s.requires || typeof s.requires !== 'object' || Array.isArray(s.requires)) {
          out.push(violation('contract-shot-invalid', w, 'requires 必须是 {gate: value|value[]} 对象'));
        } else {
          for (const [key, val] of Object.entries(s.requires)) {
            const listOk = Array.isArray(val) && val.length > 0 && val.every((v) => typeof v === 'string');
            if (!key || !(typeof val === 'string' || listOk)) out.push(violation('contract-shot-invalid', w, `requires.${key} 值非法`));
          }
        }
      }
    });
  }
  if (typeof specSource === 'string' && specSource && !specSource.includes('frontendDisplay')) {
    out.push(violation('spec-frontend-display-unwired', where, '对应 spec 未接入 result.frontendDisplay'));
  }
  return out;
}

/**
 * 校验 result.json 的 frontendDisplay 与真实证据（screenshots.entries / gates / 合同）
 * 一致：截图必须有真实源文件，成功语义截图必须通过 requires 门控，不能把重连壳页当到达结果。
 */
export function evaluateResult(result, {contract = null} = {}) {
  const out = [];
  if (!result || typeof result !== 'object') return [violation('result-invalid', 'result', 'result 不是对象')];
  const display = result.frontendDisplay;
  if (!display || typeof display !== 'object') {
    out.push(violation('frontend-display-missing', 'result.frontendDisplay', '缺少 frontendDisplay（PC 同形业务 steps/shots）'));
    return out;
  }
  out.push(...evaluateFrontendRows({steps: display.steps, shots: display.shots, caseStatus: result.status}));
  const entries = Array.isArray(result.screenshots?.entries) ? result.screenshots.entries : [];
  const entryByName = (name) => {
    const stem = baseNoExt(name);
    return entries.find((e) => String(e?.name ?? '') === String(name) || baseNoExt(e?.name) === stem) || null;
  };
  for (const [idx, shot] of (Array.isArray(display.shots) ? display.shots : []).entries()) {
    if (!shot || typeof shot !== 'object' || isVideoShot(shot)) continue;
    const where = `result.frontendDisplay.shots[${idx + 1}]`;
    const name = String(shot.name ?? '');
    const entry = entryByName(name);
    if (!entry || !entry.file || !(Number(entry.bytes) > 0)) {
      out.push(violation('shot-source-missing', where, `截图 ${name || '(空)'} 在 result.screenshots.entries 中无真实已捕获文件`));
    }
    if (shot.requires && typeof shot.requires === 'object') {
      const req = gateRequiresSatisfied(shot.requires, result.gates || {});
      if (!req.ok) out.push(violation('shot-claim-unverified', where, `截图 ${name || ''}(${shot.label || ''}) 的业务前置未满足: ${req.missing.join('；')}`));
    }
    if (/到达\s*(?:火烈鸟礁|motel)/i.test(String(shot.label || '')) && result.gates?.motel !== 'verified') {
      out.push(violation('shot-claim-unverified', where, '未 verified 到达 motel 却展示到达火烈鸟礁语义截图'));
    }
  }
  if (contract && typeof contract === 'object') {
    const stepNames = new Set((display.steps || []).map((s) => String(s?.name ?? '').trim()));
    for (const cstep of (Array.isArray(contract.steps) ? contract.steps : [])) {
      const name = String(cstep?.name ?? '').trim();
      if (name && !stepNames.has(name)) out.push(violation('contract-step-missing', 'frontendDisplay.steps', `缺少合同业务步骤: ${name}`));
    }
    for (const cshot of (Array.isArray(contract.shots) ? contract.shots : [])) {
      const cname = String(cshot?.name ?? '').trim();
      if (!cname) continue;
      const present = (display.shots || []).find((s) => !isVideoShot(s) && baseNoExt(s?.name) === baseNoExt(cname)) || null;
      const req = gateRequiresSatisfied(cshot.requires || {}, result.gates || {});
      if (req.ok && !present) out.push(violation('contract-shot-missing', 'frontendDisplay.shots', `业务前置已满足但缺少合同截图: ${cname}（${cshot.label || ''}）`));
      if (!req.ok && present) out.push(violation('shot-claim-unverified', 'frontendDisplay.shots', `截图 ${cname}（${cshot.label || ''}）业务前置未满足却出现在前端: ${req.missing.join('；')}`));
      if (present && cshot.label && String(present.label ?? '').trim() !== String(cshot.label).trim()) {
        out.push(violation('shot-label-mismatch', 'frontendDisplay.shots', `截图 ${cname} 标签与合同不一致: 实际「${present.label}」/ 合同「${cshot.label}」`));
      }
    }
  }
  return out;
}

/** 校验前端实际收到的 run/cases 展示数据（runner API / run.json）。 */
export function evaluateRunPayload(payload) {
  const run = payload?.run ?? payload;
  if (!run || typeof run !== 'object' || !Array.isArray(run.cases)) return [violation('run-invalid', 'run', '缺少 run.cases')];
  const out = [];
  for (const c of run.cases) {
    const id = c?.id || c?.caseId || '?';
    for (const v of evaluateFrontendRows({steps: c?.steps, shots: c?.shots, caseStatus: c?.status})) {
      out.push({...v, where: `case ${id}.${v.where}`});
    }
  }
  return out;
}

/** 静态门：扫描 android/specs 的断言合同与 spec 接线，以及 runner 的 frontendDisplay 映射接线。 */
export function evaluateStatic(root = ROOT) {
  const androidDir = path.join(root, 'android');
  const specDir = path.join(androidDir, 'specs');
  const out = [...evaluateMounts(root)];
  let contracts = [];
  try { contracts = fs.readdirSync(specDir).filter((f) => /^(?:ROW|RN)-[\d-]+\.assert\.json$/.test(f)).sort(); }
  catch { out.push(violation('spec-dir-missing', 'android/specs', '找不到 android/specs')); return out; }
  if (!contracts.length) out.push(violation('spec-missing', 'android/specs', '未发现 Android 断言合同'));
  for (const file of contracts) {
    const id = file.replace(/\.assert\.json$/, '');
    let doc = null;
    try { doc = JSON.parse(fs.readFileSync(path.join(specDir, file), 'utf8').replace(/^\uFEFF/, '')); }
    catch { out.push(violation('contract-invalid', file, 'JSON 解析失败')); continue; }
    const specFile = path.join(specDir, `${id}.spec.mjs`);
    let specSource = '';
    if (fs.existsSync(specFile)) specSource = fs.readFileSync(specFile, 'utf8');
    else out.push(violation('spec-missing', file, `缺少 ${id}.spec.mjs`));
    out.push(...evaluateContract(doc?.frontendDisplay, {specSource, where: `${file}:frontendDisplay`}));
  }
  const runnerFile = path.join(androidDir, 'runner', 'platform-server.mjs');
  try {
    const src = fs.readFileSync(runnerFile, 'utf8');
    if (!src.includes('frontendDisplay.steps') || !src.includes('frontendDisplay.shots')) {
      out.push(violation('runner-frontend-display-unwired', 'android/runner/platform-server.mjs', 'runner 的 mapSteps/collectShots 未消费 result.frontendDisplay.steps/shots'));
    }
  } catch { out.push(violation('runner-missing', 'android/runner/platform-server.mjs', '找不到 runner')); }
  return out;
}

export function loadContractForCase(root, caseId) {
  if (!caseId) return null;
  try {
    const file = path.join(root, 'android', 'specs', `${caseId}.assert.json`);
    if (!fs.existsSync(file)) return null;
    const doc = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return doc?.frontendDisplay ?? null;
  } catch { return null; }
}

function parseArgs(argv) {
  const opts = {mode: 'static', base: 'http://127.0.0.1:8788', json: false};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--static') opts.mode = 'static';
    else if (a === '--json') opts.json = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--run' || a === '--file' || a === '--base') {
      const v = argv[++i];
      if (!v) throw new Error(`缺少参数 ${a}`);
      if (a === '--run') { opts.mode = 'run'; opts.runId = v; }
      else if (a === '--file') { opts.mode = 'file'; opts.file = v; }
      else opts.base = v;
    } else if (a.startsWith('--run=')) { opts.mode = 'run'; opts.runId = a.slice(6); }
    else if (a.startsWith('--file=')) { opts.mode = 'file'; opts.file = a.slice(7); }
    else if (a.startsWith('--base=')) opts.base = a.slice(7);
    else throw new Error(`未知参数: ${a}`);
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('用法: node android/tools/check-frontend-display.mjs [--static] [--json]\n'
      + '      node android/tools/check-frontend-display.mjs --run <runId> [--base http://127.0.0.1:8788] [--json]\n'
      + '      node android/tools/check-frontend-display.mjs --file <run.json|result.json> [--json]');
    return;
  }
  let violations = [];
  let target = '';
  if (opts.mode === 'static') {
    violations = evaluateStatic(ROOT);
    target = 'static(android/specs + runner)';
  } else if (opts.mode === 'file') {
    const abs = path.resolve(process.cwd(), opts.file);
    const doc = JSON.parse(fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/, ''));
    target = abs;
    if (Array.isArray(doc?.cases)) {
      violations = evaluateRunPayload(doc);
    } else if (doc && typeof doc === 'object' && (doc.frontendDisplay || doc.caseId || doc.status || doc.steps || doc.screenshots)) {
      const contract = loadContractForCase(ROOT, doc.caseId);
      if (!contract) violations.push(violation('contract-missing', `android/specs/${doc.caseId || '?'}.assert.json:frontendDisplay`, '缺少 frontendDisplay 展示合同'));
      violations.push(...evaluateResult(doc, {contract}));
    } else {
      violations = [violation('file-invalid', abs, '既不是 run.json(cases) 也不是 result.json')];
    }
  } else if (opts.mode === 'run') {
    target = `${opts.base}/api/runs/${opts.runId}`;
    const r = await fetch(`${opts.base}/api/runs/${encodeURIComponent(opts.runId)}`, {signal: AbortSignal.timeout(10000)});
    if (!r.ok) throw new Error(`runner API HTTP ${r.status}`);
    violations = evaluateRunPayload(await r.json());
  }
  if (opts.json) {
    console.log(JSON.stringify({ok: violations.length === 0, mode: opts.mode, target, count: violations.length, violations}, null, 2));
  } else if (violations.length === 0) {
    console.log(`[frontend-display] OK (${opts.mode}) ${target}`);
  } else {
    console.error(`[frontend-display] FAIL ${violations.length} violation(s) (${opts.mode}) ${target}`);
    for (const v of violations) console.error(`  - [${v.code}] ${v.where}: ${v.detail}`);
  }
  process.exitCode = violations.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`[frontend-display] ERROR: ${String(error?.message || error).slice(0, 300)}`);
    process.exitCode = 2;
  });
}
