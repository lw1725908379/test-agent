#!/usr/bin/env node
/**
 * regression-watchdog：三队列看门狗（长期后台运行）
 *
 * 监控三类队列：
 *   1) test 队列：lane-c（role=test）单路跑测队列；持续把未通过的可见真实用例补入 runner 队列，直到全部通过且稳定。
 *   2) repair 队列：skip/fail 立即生成诊断任务，派给诊断 Agent（默认 `codex exec`，最多 2 路并发，绑定 lane-a/lane-b 修复回归 lane）。
 *   3) bug 队列：同一用例多次修复仍失败 / Agent 判定 product-bug / needs-human → 写产品 bug 卡，不再无限重试。
 *
 * 约束：
 *   - 只读产品源码（D:\codes\redname）；不改产品、不改断言洗绿、不把 skip 当 passed；
 *   - 不切走 lane-c 跑测任务；诊断 Agent 仅允许在分配的 fix lane 上做回归；
 *   - 凭据不落日志/状态（只沿用 runner/session，不打印密码/token）。
 *
 * 用法：
 *   node test/runner/watchdog.mjs                 # 常驻后台
 *   node test/runner/watchdog.mjs --once          # 只跑一轮
 *   node test/runner/watchdog.mjs --once --dry-run# 只诊断调度状态（不派 Agent / 不写队列）
 *   node test/runner/watchdog.mjs --status        # 打印当前三队列状态
 *
 * 常用环境变量：
 *   RN_WATCHDOG_INTERVAL_MS=10000
 *   RN_WATCHDOG_MAX_AGENTS=2
 *   RN_WATCHDOG_MAX_ATTEMPTS=3
 *   RN_WATCHDOG_BUG_AFTER=2           # 修复 Agent 连续失败达到该次数 → 记产品 bug
 *   RN_WATCHDOG_CONFIRM_PASSES=2      # 修复过的用例需连续通过次数
 *   RN_WATCHDOG_AGENT=codex           # 诊断 Agent 可执行文件
 *   RN_WATCHDOG_AGENT_TIMEOUT_MS=1200000
 *   RN_WATCHDOG_INCLUDE_STUBS=0       # 默认不把 132 条占位桩塞入回归修复
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEST = path.resolve(HERE, '..');
const REPO = path.resolve(TEST, '..');
const RUNNER = process.env.RN_RUNNER_URL || 'http://127.0.0.1:8787';
const WATCH_DIR = path.join(REPO, '.runs', 'watchdog');
const STATE_FILE = path.join(WATCH_DIR, 'state.json');
const LOCK_FILE = path.join(WATCH_DIR, 'watchdog.lock');
const LOG_FILE = path.join(WATCH_DIR, 'watchdog.log');
const TASKS_DIR = path.join(WATCH_DIR, 'tasks');
const BUGS_DIR = path.join(WATCH_DIR, 'bugs');
const NEEDS_HUMAN_DIR = path.join(WATCH_DIR, 'needs-human');
const DB_FILE = path.join(REPO, 'test', 'runner', 'tasks.db');
const LANES_FILE = path.join(REPO, 'test', 'runner', 'lanes.json');
const CASES_FILE = path.join(REPO, 'test', 'runner', 'cases.json');
const SELF_DIAGNOSIS_SKILL = path.join(REPO, '.agents', 'skills', 'self-diagnosis', 'SKILL.md');

const ARGV = process.argv.slice(2);
const ONCE = ARGV.includes('--once');
const DRY_RUN = ARGV.includes('--dry-run');
const STATUS_ONLY = ARGV.includes('--status');
const INTERVAL_MS = Number(process.env.RN_WATCHDOG_INTERVAL_MS || 10_000);
const MAX_AGENTS = Math.max(1, Number(process.env.RN_WATCHDOG_MAX_AGENTS || 2));
const MAX_ATTEMPTS = Math.max(1, Number(process.env.RN_WATCHDOG_MAX_ATTEMPTS || 3));
const BUG_AFTER = Math.max(1, Number(process.env.RN_WATCHDOG_BUG_AFTER || 2));
const CONFIRM_PASSES = Math.max(1, Number(process.env.RN_WATCHDOG_CONFIRM_PASSES || 2));
const AGENT_CMD = process.env.RN_WATCHDOG_AGENT || 'codex';
const AGENT_PROVIDER = process.env.RN_WATCHDOG_LLM_PROVIDER || 'forgeax';
const TOKENLINK_BASE_URL = process.env.TOKENLINK_BASE_URL || 'https://tokenlink.woa.com/openapi/v1';
function readEnvValue(file, key) {
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && m[1] === key) return m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* ignore */ }
  return '';
}
const TOKENLINK_API_KEY = process.env.RN_WATCHDOG_LLM_KEY || process.env.TOKENLINK_API_KEY || process.env.HY4_KEY || readEnvValue(path.join(REPO, '.env'), 'HY4_KEY') || '';
// TokenLink base_url 同时提供 chat/completions（.env HY4_URL）与 responses；当前 codex 只支持 wire_api="responses"。
const TOKENLINK_WIRE_API = process.env.RN_WATCHDOG_LLM_WIRE_API || 'responses';
const AGENT_MODEL = process.env.RN_WATCHDOG_AGENT_MODEL || (AGENT_PROVIDER === 'tokenlink' ? 'hy4' : 'deepseek-v4.1-flash');
const AGENT_REASONING_EFFORT = process.env.RN_WATCHDOG_AGENT_REASONING || 'low';
const AGENT_TIMEOUT_MS = Number(process.env.RN_WATCHDOG_AGENT_TIMEOUT_MS || 20 * 60 * 1000);
const INCLUDE_STUBS = process.env.RN_WATCHDOG_INCLUDE_STUBS === '1';
const PREREQ_CHAIN = process.env.RN_WATCHDOG_PREREQ_CHAIN || '019-032';
const HIDDEN = new Set(['ROW-012', 'ROW-013', 'ROW-014']);
// 开头/序章原子链已合并为 ROW-012-014、ROW-019-032，旧原子脚本不再维护，不参与回归与人工队列
const DEPRECATED_CASES = new Set(['ROW-023', 'ROW-024', 'ROW-026', 'ROW-030', 'ROW-031', 'ROW-032']);

fs.mkdirSync(TASKS_DIR, { recursive: true });
fs.mkdirSync(BUGS_DIR, { recursive: true });
fs.mkdirSync(NEEDS_HUMAN_DIR, { recursive: true });

const nowIso = () => new Date().toISOString();
const readJson = (p, fallback = null) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; } };
const writeJson = (p, v) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(v, null, 2));
  try { fs.renameSync(tmp, p); } catch { try { fs.copyFileSync(tmp, p); fs.rmSync(tmp, { force: true }); } catch { /* ignore */ } }
};
const log = (...parts) => {
  const line = `${nowIso()} [watchdog] ${parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ')}`;
  console.log(line);
  try { fs.appendFileSync(LOG_FILE, line + '\n'); } catch { /* ignore */ }
};

if (STATUS_ONLY) {
  const st = readJson(STATE_FILE, null);
  if (!st) { console.log('[watchdog] no state yet'); process.exit(0); }
  console.log(JSON.stringify({
    at: st.updatedAt, pid: st.pid, iteration: st.iteration,
    queues: {
      test: st.queues?.test,
      repair: st.queues?.repair,
      bug: st.queues?.bug,
    },
    lanes: st.lanes,
    counts: st.counts,
  }, null, 2));
  process.exit(0);
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; }
}
function acquireLock() {
  if (fs.existsSync(LOCK_FILE)) {
    const cur = readJson(LOCK_FILE, null);
    if (cur?.pid && cur.pid !== process.pid && pidAlive(cur.pid)) {
      console.error(`[watchdog] already running pid=${cur.pid}`);
      process.exit(1);
    }
    try { fs.rmSync(LOCK_FILE, { force: true }); } catch { /* ignore */ }
  }
  fs.writeFileSync(LOCK_FILE, JSON.stringify({ pid: process.pid, startedAt: nowIso() }));
  const release = () => { try { if (readJson(LOCK_FILE, null)?.pid === process.pid) fs.rmSync(LOCK_FILE, { force: true }); } catch { /* ignore */ } };
  process.on('exit', release);
  process.on('SIGINT', () => { release(); process.exit(0); });
  process.on('SIGTERM', () => { release(); process.exit(0); });
}

async function httpJson(method, p, body = null, timeoutMs = 12_000) {
  try {
    const res = await fetch(`${RUNNER}${p}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch (error) {
    return { status: 0, error: String(error?.message || error) };
  }
}

function readDb() {
  const db = new DatabaseSync(DB_FILE);
  db.exec('PRAGMA busy_timeout = 5000');
  try {
    const latest = new Map();
    const caseRows = db.prepare(`
      SELECT c.case_id, c.status, c.error, c.steps_json, c.duration_ms, r.id AS run_id, r.started_at, r.lane, r.error AS run_error
      FROM run_cases c JOIN runs r ON r.id = c.run_id
      WHERE r.status <> 'running'
      ORDER BY r.started_at ASC, r.id ASC
    `).all();
    for (const row of caseRows) {
      latest.set(String(row.case_id), {
        caseId: String(row.case_id),
        runId: row.run_id,
        status: row.status,
        error: row.error || null,
        runError: row.run_error || null,
        steps: (() => { try { return JSON.parse(row.steps_json || '[]'); } catch { return []; } })(),
        startedAt: row.started_at,
        lane: row.lane || null,
        durationMs: row.duration_ms,
      });
    }
    const queueRows = db.prepare("SELECT id, ids_json, status, run_id, error, task_name FROM run_queue WHERE status IN ('queued','running')").all();
    const queued = [];
    for (const q of queueRows) {
      let ids = [];
      try { ids = JSON.parse(q.ids_json || '[]').map(String); } catch { /* ignore */ }
      queued.push({ id: q.id, ids, status: q.status, runId: q.run_id || null, taskName: q.task_name || null });
    }
    const activeRuns = db.prepare("SELECT id, ids_json, lane FROM runs WHERE status='running'").all().map((r) => ({
      runId: r.id,
      ids: (() => { try { return JSON.parse(r.ids_json || '[]').map(String); } catch { return []; } })(),
      lane: r.lane || null,
    }));
    return { latest, queued, activeRuns };
  } finally {
    db.close();
  }
}

function classifyCatalog() {
  const overrides = (() => {
    const raw = readJson(CASES_FILE, { cases: [] });
    const arr = Array.isArray(raw) ? raw : (Array.isArray(raw?.cases) ? raw.cases : []);
    const map = new Map();
    for (const c of arr) {
      if (!c) continue;
      const caseId = String(c.caseId || `ROW-${c.id}`);
      map.set(caseId, c);
    }
    return map;
  })();
  const files = fs.existsSync(path.join(TEST, 'specs'))
    ? fs.readdirSync(path.join(TEST, 'specs')).filter((f) => /^ROW-.*\.spec\.mjs$/.test(f) && !/tmp/i.test(f))
    : [];
  const targets = [];
  for (const f of files) {
    const caseId = f.replace(/\.spec\.mjs$/, '');
    if (HIDDEN.has(caseId) || DEPRECATED_CASES.has(caseId)) continue;
    const ov = overrides.get(caseId) || overrides.get(caseId.replace(/^ROW-/, ''));
    if (ov?.hidden === true || ov?.hidden === 'true') continue;
    let src = '';
    try { src = fs.readFileSync(path.join(TEST, 'specs', f), 'utf8'); } catch { continue; }
    const stub = src.includes('stub: true') || src.includes('细动作未工程化');
    targets.push({
      caseId,
      shortId: caseId.replace(/^ROW-/, ''),
      stub,
      spec: `test/specs/${caseId}.spec.mjs`,
      assertFile: `test/specs/${caseId}.assert.json`,
      selfScene: ov?.selfScene === true || ov?.selfScene === 'true',
      scene: ov?.scene || '',
    });
  }
  return targets;
}

function readSkipReason(latest, caseId) {
  if (!latest) return '';
  if (latest.status === 'passed') return '';
  const msg = (latest.steps || []).map((s) => `${s.name}:${s.message ?? ''}`).join(' | ');
  // 优先从 lane 报告 summary 读取精确 skip reason（DB 不存 skipReason）
  try {
    const stamp = String(latest.runId || '').match(/^run-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)-/)?.[1];
    const lane = latest.lane;
    if (stamp && lane && lane !== 'multi') {
      const p = path.join(REPO, '.runs', 'lanes', lane, 'recording', 'reports', `runner-${stamp}-summary.md`);
      if (fs.existsSync(p)) {
        const md = fs.readFileSync(p, 'utf8');
        const m = md.match(new RegExp(`\\| D \\| ${caseId} \\| ([^|]+) \\|`));
        if (m) return m[1].trim().slice(0, 600);
      }
    }
  } catch { /* ignore */ }
  if (latest.status === 'skipped' || msg) return msg.slice(0, 800);
  return String(latest.error || latest.runError || '').slice(0, 400);
}

function laneOf(latest, caseId) {
  if (!latest) return null;
  return latest.lane || null;
}

function taskDirOf(caseId, attempt) {
  return path.join(TASKS_DIR, `${caseId}-attempt${attempt}`);
}

function buildPrompt(ctx) {
  const { caseId, shortId, target, latest, lane, attempt, taskDir, decisionFile, promptFile } = ctx;
  const failure = latest ? {
    runId: latest.runId,
    status: latest.status,
    lane: latest.lane,
    durationMs: latest.durationMs,
    error: latest.error || latest.runError || null,
    steps: (latest.steps || []).slice(-12),
  } : { status: 'never' };
  const skillText = (() => { try { return fs.readFileSync(SELF_DIAGNOSIS_SKILL, 'utf8').slice(0, 30000); } catch { return ''; } })();
  return `你是 RED NAME 自动化回归的**诊断修复 Agent**（case ${caseId}，第 ${attempt}/${MAX_ATTEMPTS} 次尝试）。

工作目录：${REPO}
当前时间：${nowIso()}

## 已挂载技能：self-diagnosis（强制遵循）
技能文件：${SELF_DIAGNOSIS_SKILL}
${skillText ? `以下为技能正文（与本任务更具体的约束冲突时，以本任务约束为准）：\n<self-diagnosis-skill>\n${skillText}\n</self-diagnosis-skill>` : '请先读取该技能文件并严格遵循其 P0–P7、三条铁律、失败分类、护栏与产出模板。'}

## 目标
修复用例 ${caseId}（${target.spec}）在回归中的 ${latest?.status || '未跑'} 问题，并完成定向回归验证。严格只做最小修复，不得通过跳过/放宽/删除断言把红灯洗绿。

## 口径优先级（用户 2026-12-18 确认）
1. 仅当产品当前源码/实测行为明确违背需求或造成回归时，才判 product-bug / needs-human，保留失败与证据，不改断言洗绿。
2. 非产品 bug 的旧口径冲突，以产品当前源码/实测行为为准：旧断言/旧文案/旧 UI 预期过期时，最小更新目标 spec、assert.json 与相关 flows，同步头部注释与 assert 合同，并在决策中附产品源码 file:line 证据。
3. 不得用 test.skip 或放宽阈值掩盖真实失败；修改断言必须基于产品源码/实测口径变化并说明证据。
4. **全 skip 零容忍（用户 2026-12-18）**：整条 spec 全 skip / 无校验点 / 无截图是脚本前置缺陷，不是完成；必须优先用 GM 接口（gm.giveItem/removeItem/equipWeapon/switchIdentity/gmHeal/gm.god/admin 命令等）、travel.go/enterScene、运行时站位查询+TP 构造独立可执行环境，使真实断言步骤与截图跑出并逐 case passed；不得因缺前置直接 skip 或 needs-human。只有产品源码确实无可用 GM/产品接口可构造（附 file:line 证据）才允许最小行级 state skip，并保留可达部分真实断言/截图。
5. 修复后必须重跑并核对 cases[].status 全部 passed、steps/shots 证据非空；runner 会把全 skip 标为 skipped、把缺 steps/shots 的 passed 降级 failed。

## 全量扫描与全 skip 零容忍（用户 2026-12-18）
- 全量静态扫描脚本：node test/tools/scan-script-evidence.mjs → docs/tmp/test/gap-fullscan-report.md/.json（硬断言、截图合同、最新 steps/shots、skip 路径清单）。
- 每个 case 修复必须确保目标 spec/assert/flow：至少有硬断言、截图合同、实际 steps 与 >1KB 截图；禁止 test.skip/skipRow 作为缺前置的常规出口；必须用 GM 接口/travel.go/运行时查询+TP 构造独立可执行环境，真实执行修到逐 case passed。
- 禁止“全 skip 也算完成/通过”：全 skip 的 run 顶层为 skipped，必须重做；修复后必须由测试队列确认 cases[].status=passed 且 steps/shots 非空。
- 扫描发现同类模式（多个行 skip、整段缺截图/缺断言）时，必须在 decision 中列出同类受影响项并一并整改/给出后续清单，不能只修单个 case 留下其它 skip。

## 最新失败证据
- runId: ${latest?.runId || '无'}
- lane: ${latest?.lane || '无'}
- status: ${latest?.status || 'never'}
- steps/error 摘要: ${JSON.stringify(failure).slice(0, 3500)}

## 约束（必须遵守）
1. 只读产品源码 D:\\codes\\redname；**禁止修改产品代码**。
2. 允许修改：${target.spec}、${target.assertFile}，以及确有共同根因的 test/flows/*.mjs（最小 diff）。禁止改其他无关用例。
3. 不允许把 test.skip 当作修复、不允许伪造截图/result.json；若旧断言与产品当前源码/实测冲突且非产品 bug，按“口径优先级”最小更新 spec/assert 并记录源码证据；不得放宽阈值掩盖真实失败。
4. 必须遵守 .agents/skills/rn-spec-batch-upgrade 与 rn-script-workflow 的静态门：改完执行
   - node --check <改动的 .mjs>
   - cd test && npm run assert:check
5. 验证只能经 runner 前端同一入口，使用分配给你的 fix lane **${lane}**（不要用 lane-c，不要打断测试队列）：
   curl -s -X POST ${RUNNER}/api/runs -H "Content-Type: application/json" -d '{"ids":["${shortId}"],"lane":"${lane}"}'
   然后轮询 GET ${RUNNER}/api/runs/<runId> 直到 status != running；必须检查逐 case status 为 passed（顶层 passed 但 skipped 不算通过）。
6. 若根因确属产品缺陷/账号不可用/环境阻塞，或尝试后仍失败：不要跳过；在 decision 中如实写 product-bug / needs-human 并附证据（源码位置、运行字段、runId/截图路径）。若只是旧测试口径过期，按产品源码更新测试并写 fixed，附源码证据。
7. 不 git commit / 不 git push；不打印、不写入任何密码/token/cookie。
8. 不要停止、重启或修改 RnRunner 服务、不要操作 lane-c 上的 run；只可在 ${lane} 触发本次定向回归。

## 必须产出
1. 必要时修改上述文件（最小 diff）。
2. 写决策文件（UTF-8 JSON）：${decisionFile}
   结构：{
     "caseId": "${caseId}",
     "status": "fixed" | "product-bug" | "needs-human" | "unresolved",
     "rootCause": "一句话根因",
     "summary": "做了什么/证据",
     "changedFiles": ["relative paths"],
     "verificationRunIds": ["run-..."],
     "productSourceHints": ["file:line"],
     "evidence": ["runId/截图/日志路径"],
     "attempt": ${attempt}
   }
3. 最后回复一段简洁中文结论（写入 ${path.join(taskDir, 'agent-result.md')} 更好，stdout 也会被记录到日志）。

提示文件：${promptFile}
只处理 ${caseId}，不要与其他修复 Agent 并行操作共享文件；若修改 test/flows 共享文件请只做最小必要 diff。
`;
}

function writeFailureTask(caseId, target, latest, caseState) {
  const attempt = (caseState.repairAttempts || 0) + 1;
  const taskDir = taskDirOf(caseId, attempt);
  fs.mkdirSync(taskDir, { recursive: true });
  const promptFile = path.join(taskDir, 'prompt.md');
  const decisionFile = path.join(taskDir, 'agent-decision.json');
  const context = {
    generatedAt: nowIso(),
    caseId,
    shortId: target.shortId,
    spec: target.spec,
    assertFile: target.assertFile,
    attempt,
    latestFailure: latest ? {
      runId: latest.runId, status: latest.status, lane: latest.lane,
      error: latest.error || latest.runError || null,
      steps: latest.steps || [],
    } : null,
    caseState: {
      failuresObserved: caseState.failuresObserved,
      repairAttempts: caseState.repairAttempts,
      failedRepairAttempts: caseState.failedRepairAttempts,
    },
  };
  writeJson(path.join(taskDir, 'task.json'), context);
  return { attempt, taskDir, promptFile, decisionFile, target };
}

function createBugRecord(caseId, caseState, latest, reason, details = {}) {
  if (DRY_RUN) {
    log(`[dry-run] BUG would record ${caseId} kind=${details.kind || 'product-bug-suspected'} reason=${String(reason || '').slice(0, 120)}`);
    return { id: `DRY-BUG-${caseId}`, jsonFile: null, mdFile: null };
  }
  const stamp = nowIso().replace(/[:.]/g, '-');
  const fileBase = `BUG-${caseId}-${stamp}`;
  const jsonFile = path.join(BUGS_DIR, `${fileBase}.json`);
  const mdFile = path.join(BUGS_DIR, `${fileBase}.md`);
  const record = {
    id: fileBase,
    caseId,
    kind: details.kind || 'product-bug-suspected',
    createdAt: nowIso(),
    reason: reason || '多次修复后仍失败/跳过',
    status: details.status || latest?.status || 'unknown',
    latestRunId: latest?.runId || null,
    lane: latest?.lane || null,
    failuresObserved: caseState.failuresObserved || 0,
    repairAttempts: caseState.repairAttempts || 0,
    failedRepairAttempts: caseState.failedRepairAttempts || 0,
    steps: latest?.steps || [],
    error: latest?.error || latest?.runError || null,
    agentDecisions: details.agentDecisions || [],
    changedFiles: details.changedFiles || [],
    evidence: details.evidence || [],
    productSourceHints: details.productSourceHints || [],
    note: '看门狗自动记录：疑似产品缺陷/需人工确认，未用跳过或放宽断言洗绿。',
  };
  writeJson(jsonFile, record);
  const md = [
    `# ${record.id}`,
    '',
    `- 用例：${caseId}`,
    `- 时间：${record.createdAt}`,
    `- 分类：${record.kind}`,
    `- 原因：${record.reason}`,
    `- 最新 run：${record.latestRunId || '-'}（lane=${record.lane || '-'}，status=${record.status}）`,
    `- 失败/跳过次数：${record.failuresObserved}，修复尝试：${record.repairAttempts}，修复失败轮次：${record.failedRepairAttempts}`,
    `- 错误：${record.error || '-'}`,
    '',
    '## 最近步骤证据',
    '```json',
    JSON.stringify(record.steps.slice(-8), null, 2).slice(0, 5000),
    '```',
    '',
    '## 诊断 Agent 结论',
    record.agentDecisions.length ? record.agentDecisions.map((d) => `- attempt ${d.attempt || '?'}: ${d.status || '?'}｜${d.rootCause || ''}｜${d.summary || ''}`).join('\n') : '- 暂无（多次运行失败自动记录）',
    '',
    '## 证据路径',
    ...(record.evidence.length ? record.evidence.map((e) => `- ${e}`) : ['- （无）']),
    '',
    '> 需人工确认产品缺陷或修复口径；不要直接 skip/放宽断言。',
  ].join('\n');
  try { fs.writeFileSync(mdFile, md); } catch { /* ignore */ }
  log(`BUG recorded ${fileBase} case=${caseId} reason=${reason} attempts=${caseState.repairAttempts || 0} failedRepair=${caseState.failedRepairAttempts || 0}`);
  return { id: fileBase, jsonFile, mdFile };
}


function createNeedsHumanRecord(caseId, caseState, latest, reason, details = {}) {
  if (DRY_RUN) {
    log(`[dry-run] NEEDS-HUMAN would record ${caseId} kind=${details.kind || 'needs-human'} reason=${String(reason || '').slice(0, 120)}`);
    return { id: `DRY-NEEDS-${caseId}`, jsonFile: null, mdFile: null };
  }
  const stamp = nowIso().replace(/[:.]/g, '-');
  const fileBase = `NEEDS-${caseId}-${stamp}`;
  const jsonFile = path.join(NEEDS_HUMAN_DIR, `${fileBase}.json`);
  const mdFile = path.join(NEEDS_HUMAN_DIR, `${fileBase}.md`);
  const record = {
    id: fileBase,
    caseId,
    createdAt: nowIso(),
    source: details.source || 'pre-triage',
    kind: details.kind || 'needs-human',
    reason: reason || '需要人工/账号前置处理',
    status: latest?.status || 'unknown',
    latestRunId: latest?.runId || null,
    lane: latest?.lane || null,
    failuresObserved: caseState.failuresObserved || 0,
    repairAttempts: caseState.repairAttempts || 0,
    failedRepairAttempts: caseState.failedRepairAttempts || 0,
    steps: (latest?.steps || []).slice(-8),
    error: latest?.error || latest?.runError || null,
    preTriage: details.preTriage || null,
    agentDecisions: details.agentDecisions || [],
    changedFiles: details.changedFiles || [],
    evidence: details.evidence || [],
    note: '需人工/账号前置处理；未把 skip 当 passed，未放宽断言。',
  };
  writeJson(jsonFile, record);
  const md = [
    `# ${record.id}`,
    '',
    `- 用例：${caseId}`,
    `- 时间：${record.createdAt}`,
    `- 来源：${record.source}`,
    `- 分类：${record.kind}`,
    `- 原因：${record.reason}`,
    `- 最新 run：${record.latestRunId || '-'}（lane=${record.lane || '-'}，status=${record.status}）`,
    `- 修复尝试：${record.repairAttempts}，修复失败轮次：${record.failedRepairAttempts}`,
    '',
    '## 最近步骤证据',
    '```json',
    JSON.stringify(record.steps.slice(-8), null, 2).slice(0, 5000),
    '```',
    '',
    '## 诊断 Agent 结论',
    record.agentDecisions.length ? record.agentDecisions.map((d) => `- attempt ${d.attempt || '?'}: ${d.status || '?'}｜${d.rootCause || ''}｜${d.summary || ''}`).join('\n') : '- 未派 LLM（确定性预分诊）或暂无结论',
    '',
    '> 需人工/账号前置处理；不要直接 skip/放宽断言。',
  ].join('\n');
  try { fs.writeFileSync(mdFile, md); } catch { /* ignore */ }
  log(`NEEDS-HUMAN recorded ${fileBase} case=${caseId} kind=${record.kind} source=${record.source} reason=${String(record.reason).slice(0, 160)}`);
  return { id: fileBase, jsonFile, mdFile };
}

const PRE_TRIAGE_RULES = [
  { kind: 'legacy-story-precondition', patterns: [/guideFlags\.pistol\s*=\s*0/i, /guide\.done[^\n]*unlock_pistol/i, /pistol\s*=\s*0/i, /unlock_pistol/i, /lennyStart\s*=\s*0/i, /尚未领取首枪/i, /缺少\s*ROW-023/i, /当前任务不是\s*enter_miami/i, /场景没有\s*rental\s*车/i, /缺少[^。\n]{0,40}前置/i] },
];

/** 前置剧情链核心进度判定：即便最后冲线/地图断言失败，只要核心剧情步骤已通过也视为前置已推进。 */
function prereqCoreProgress(run) {
  const steps = (run?.cases || []).flatMap((c) => c.steps || []);
  const has = (re) => steps.some((st) => st.status === 'passed' && re.test(String(st.name || '')));
  const lenny = has(/莱尼对话|对话逐段推进/);
  const gun = has(/领取免费手枪|背包枪|黑市|领枪/);
  const car = has(/召唤车辆|停车终端|租车|上车/);
  return lenny && gun && car;
}

/** 确定性预分诊：命中已知账号/剧情/环境前置问题时不派 LLM，直接落 needs-human。 */
function preTriage(caseId, latest, cs) {
  if (!latest || latest.status === 'passed') return null;
  const reason = readSkipReason(latest, caseId);
  const text = [reason, cs?.lastFailureReason || '', latest.error || '', latest.runError || '', ...(latest.steps || []).map((x) => `${x.name}:${x.message || ''}`)].join(' ');
  if (latest.status !== 'skipped') return null;
  for (const rule of PRE_TRIAGE_RULES) {
    if (rule.patterns.some((re) => re.test(text))) {
      return { route: 'needs-human', kind: rule.kind, reason: reason || String(latest.error || latest.runError || '').slice(0, 300), matchedText: text.slice(0, 500) };
    }
  }
  return null;
}

function defaultState() {
  return {
    version: 1,
    startedAt: nowIso(),
    updatedAt: nowIso(),
    pid: process.pid,
    iteration: 0,
    config: { intervalMs: INTERVAL_MS, maxAgents: MAX_AGENTS, maxAttempts: MAX_ATTEMPTS, bugAfter: BUG_AFTER, confirmPasses: CONFIRM_PASSES, includeStubs: INCLUDE_STUBS, agent: AGENT_CMD, agentProvider: AGENT_PROVIDER, agentModel: AGENT_MODEL, reasoningEffort: AGENT_REASONING_EFFORT, tokenlinkBaseUrl: TOKENLINK_BASE_URL, tokenlinkWireApi: TOKENLINK_WIRE_API, tokenlinkKeyPresent: Boolean(TOKENLINK_API_KEY) },
    lanes: [],
    queues: {
      test: { lane: 'lane-c', active: [], queued: [], totalTargets: 0, passed: 0, unpassed: [] },
      repair: { lanes: ['lane-a', 'lane-b'], waiting: [], running: [], resolved: [], bugged: [], needsHuman: [] },
      bug: [],
    },
    counts: {},
    cases: {},
    processed: {},
    prereqRuns: [],
  };
}

function loadState() {
  const old = readJson(STATE_FILE, null);
  if (!old || old.version !== 1) return defaultState();
  const c = { ...defaultState(), ...old };
  c.config = { ...defaultState().config, ...(old.config || {}), agent: AGENT_CMD, agentProvider: AGENT_PROVIDER, agentModel: AGENT_MODEL, reasoningEffort: AGENT_REASONING_EFFORT, tokenlinkBaseUrl: TOKENLINK_BASE_URL, tokenlinkWireApi: TOKENLINK_WIRE_API, tokenlinkKeyPresent: Boolean(TOKENLINK_API_KEY) };
  c.queues = { ...defaultState().queues, ...(old.queues || {}) };
  c.cases = old.cases || {};
  c.processed = old.processed || {};
  c.prereqRuns = old.prereqRuns || [];
  c.startedAt = nowIso();
  c.pid = process.pid;
  // 上次中断的 running agent 视为失败一次，重新排队
  for (const [caseId, cs] of Object.entries(c.cases)) {
    if (cs.agentState === 'running') {
      cs.agentState = 'queued';
      cs.lastAgentExit = { ...(cs.lastAgentExit || {}), interrupted: true, at: nowIso(), code: null };
    }
  }
  return c;
}

const activeAgents = new Map(); // caseId -> { child, pid, lane, taskDir, attempt, startedAt, timeout }

function agentAlive(caseId) { return activeAgents.has(caseId); }

function pickFixLane(state, runnerLanes, fixLanes) {
  const busyFromRunner = new Set((runnerLanes || []).filter((l) => l.activeRunId).map((l) => l.id));
  const busyFromAgents = new Set([...activeAgents.values()].map((a) => a.lane));
  return fixLanes.find((l) => !busyFromRunner.has(l) && !busyFromAgents.has(l)) || null;
}

function spawnDiagnosisAgent(caseId, target, latest, caseState, lane, task) {
  if (AGENT_PROVIDER === 'tokenlink' && !TOKENLINK_API_KEY) throw new Error('tokenlink-key-missing (set TOKENLINK_API_KEY / HY4_KEY in env or .env)');
  const providerArgs = AGENT_PROVIDER === 'tokenlink'
    ? [
      '--ignore-user-config',
      '-c', 'model_providers.tokenlink.name="TokenLink"',
      '-c', `model_providers.tokenlink.base_url="${TOKENLINK_BASE_URL}"`,
      '-c', `model_providers.tokenlink.wire_api="${TOKENLINK_WIRE_API}"`,
      '-c', 'model_providers.tokenlink.env_key="TOKENLINK_API_KEY"',
      '-c', 'model_providers.tokenlink.requires_openai_auth=false',
    ]
    : [];
  const args = [
    'exec',
    ...providerArgs,
    '-C', REPO,
    '--skip-git-repo-check',
    '--sandbox', process.env.RN_WATCHDOG_AGENT_SANDBOX || 'danger-full-access',
    '--color', 'never',
    '-m', AGENT_MODEL,
    '-c', `model="${AGENT_MODEL}"`,
    '-c', `model_provider="${AGENT_PROVIDER}"`,
    '-c', `model_reasoning_effort="${AGENT_REASONING_EFFORT}"`,
    '-o', path.join(task.taskDir, 'agent-last-message.txt'),
    '-',
  ];
  const prompt = buildPrompt({
    caseId, shortId: target.shortId, target, latest, lane,
    attempt: task.attempt, taskDir: task.taskDir,
    decisionFile: task.decisionFile, promptFile: task.promptFile,
  });
  try { fs.writeFileSync(task.promptFile, prompt); } catch { /* ignore */ }
  const logFile = path.join(task.taskDir, 'agent.log');
  const outFd = fs.openSync(logFile, 'a');
  let child;
  try {
    child = spawn(AGENT_CMD, args, {
      cwd: REPO,
      env: { ...process.env, ...(AGENT_PROVIDER === 'tokenlink' ? { TOKENLINK_API_KEY, HY4_KEY: TOKENLINK_API_KEY } : {}), RN_WATCHDOG_TASK: task.taskDir, RN_WATCHDOG_CASE: caseId, RN_WATCHDOG_LANE: lane },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
  } catch (error) {
    try { fs.closeSync(outFd); } catch { /* ignore */ }
    throw error;
  }
  try { child.stdin.write(prompt); child.stdin.end(); } catch { /* ignore */ }
  child.stdout.on('data', (b) => { try { fs.writeSync(outFd, b); } catch { /* ignore */ } });
  child.stderr.on('data', (b) => { try { fs.writeSync(outFd, b); } catch { /* ignore */ } });
  const entry = {
    caseId, child, pid: child.pid, lane, taskDir: task.taskDir, attempt: task.attempt,
    startedAt: nowIso(), timeout: null, decisionFile: task.decisionFile, logFile,
  };
  const timer = setTimeout(() => {
    log(`agent timeout ${caseId} pid=${child.pid} lane=${lane} -> kill`);
    try {
      if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      else child.kill('SIGTERM');
    } catch { /* ignore */ }
  }, AGENT_TIMEOUT_MS);
  entry.timeout = timer;
  activeAgents.set(caseId, entry);
  caseState.agentState = 'running';
  caseState.repairAttempts = task.attempt;
  caseState.agentLane = lane;
  caseState.agentTaskDir = task.taskDir;
  caseState.agentPid = child.pid;
  caseState.agentStartedAt = entry.startedAt;
  caseState.lastTaskDecisionFile = task.decisionFile;
  let finished = false;
  const onDone = (code, signal, error = null) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    try { fs.closeSync(outFd); } catch { /* ignore */ }
    activeAgents.delete(caseId);
    const cs = state.cases[caseId] || (state.cases[caseId] = {});
    cs.agentState = 'awaiting-eval';
    cs.lastAgentExit = { at: nowIso(), code: code ?? null, signal: signal || null, error: error ? String(error?.message || error) : null };
    try {
      const decision = readJson(task.decisionFile, null);
      if (decision) {
        cs.agentDecision = decision;
        cs.agentHistory = [...(cs.agentHistory || []), { attempt: task.attempt, at: cs.lastAgentExit.at, ...decision }].slice(-6);
      }
    } catch { /* ignore */ }
    log(`agent exit ${caseId} lane=${lane} attempt=${task.attempt} code=${code} signal=${signal || '-'}`);
    saveState();
    // 立即促发一次评估（若主循环正在 sleep，最多等 intervalMs）
    setTimeout(() => { if (!STOPPED) tick().catch((e) => log('tick after agent error', String(e?.message || e))); }, 800);
  };
  child.on('error', (error) => {
    log(`agent spawn error ${caseId}: ${String(error?.message || error).slice(0, 160)}`);
    onDone(null, null, error);
  });
  child.on('close', (code, signal) => onDone(code, signal, null));
  log(`agent start ${caseId} attempt=${task.attempt} lane=${lane} pid=${child.pid} provider=${AGENT_PROVIDER} model=${AGENT_MODEL} effort=${AGENT_REASONING_EFFORT} task=${path.relative(REPO, task.taskDir)}`);
}

function evaluateAgentOutcome(caseId, caseState, latest, target) {
  const decision = caseState.agentDecision || null;
  const latestPassed = latest?.status === 'passed';
  if (latestPassed) {
    caseState.agentState = 'queued-confirm';
    caseState.confirmedAfterRepair = caseState.confirmedAfterRepair || 0;
    caseState.agentDecision = decision;
    log(`agent outcome ${caseId}: FIXED (verified passed run=${latest.runId}) -> pending confirm`);
    return;
  }
  // 未通过：记录失败轮次，判断 needs-human 或产品 bug
  caseState.failedRepairAttempts = (caseState.failedRepairAttempts || 0) + 1;
  const history = [...(caseState.agentHistory || [])];
  const agentStatus = decision?.status || 'unresolved';
  const baseDetails = {
    status: latest?.status || agentStatus,
    agentDecisions: history,
    changedFiles: decision?.changedFiles || [],
    evidence: decision?.evidence || [],
    productSourceHints: decision?.productSourceHints || [],
  };
  if (agentStatus === 'needs-human') {
    const record = createNeedsHumanRecord(caseId, caseState, latest, decision?.rootCause || decision?.summary || `诊断 Agent 判定 needs-human（${latest?.status || '未通过'}）`, {
      ...baseDetails, source: 'diagnosis-agent', kind: decision?.rootCause ? 'agent-needs-human' : 'needs-human', preTriage: caseState.preTriage || null,
    });
    caseState.agentState = 'needs-human';
    caseState.needsHumanId = record.id;
    caseState.needsHumanAt = nowIso();
    log(`agent outcome ${caseId}: needs-human record=${record.id}`);
    return;
  }
  if (agentStatus === 'product-bug' || caseState.failedRepairAttempts >= BUG_AFTER) {
    const record = createBugRecord(caseId, caseState, latest, decision?.rootCause || `修复 Agent 尝试 ${caseState.repairAttempts} 次仍 ${latest?.status || '未通过'}（${agentStatus}）`, {
      ...baseDetails, kind: agentStatus === 'product-bug' ? 'product-bug' : 'product-bug-suspected',
    });
    caseState.agentState = 'bug-suspected';
    caseState.bugId = record.id;
    caseState.bugRecordedAt = nowIso();
    log(`agent outcome ${caseId}: bug-suspected bug=${record.id}`);
    return;
  }
  if ((caseState.repairAttempts || 0) >= MAX_ATTEMPTS) {
    const record = createNeedsHumanRecord(caseId, caseState, latest, decision?.rootCause || `修复尝试达到上限 ${MAX_ATTEMPTS} 次仍未通过`, { ...baseDetails, source: 'diagnosis-agent', kind: 'repair-attempts-exhausted' });
    caseState.agentState = 'needs-human';
    caseState.needsHumanId = record.id;
    log(`agent outcome ${caseId}: needs-human (attempts exhausted) record=${record.id}`);
    return;
  }
  caseState.agentState = 'queued';
  log(`agent outcome ${caseId}: still ${latest?.status || 'unverified'} -> requeue repair (attempt ${caseState.repairAttempts}/${MAX_ATTEMPTS}, failedRepair=${caseState.failedRepairAttempts}/${BUG_AFTER})`);
}

let state = null;
let STOPPED = false;
let lockHeld = false;

function saveState() {
  if (!state || DRY_RUN) return;
  state.updatedAt = nowIso();
  try { writeJson(STATE_FILE, state); } catch { /* ignore */ }
}

async function tick() {
  if (STOPPED) return;
  if (!state) { state = loadState(); lockHeld = acquireLock(); state.pid = process.pid; }
  state.iteration += 1;
  state.updatedAt = nowIso();
  state.pid = process.pid;

  const health = await httpJson('GET', '/api/health');
  if (health.status !== 200 || !health.body?.ok) {
    log(`runner unhealthy status=${health.status} error=${health.error || ''}`);
    state.runner = { ok: false, at: nowIso() };
    saveState();
    return;
  }
  const healthBody = health.body;
  const queueRes = await httpJson('GET', '/api/queue');
  const queueBody = queueRes.body || {};
  const runnerLanes = queueBody.lanes || healthBody.lanes || [];
  state.runner = { ok: true, at: nowIso(), activeRuns: queueBody.activeRuns || [], lanes: runnerLanes.map((l) => ({ id: l.id, role: l.role, activeRunId: l.activeRunId || null, ready: l.ready })) };
  state.lanes = state.runner.lanes;

  const dbData = readDb();
  const targets = classifyCatalog();
  const realTargets = targets.filter((t) => !t.stub);
  const stubTargets = targets.filter((t) => t.stub);
  const catalogMap = new Map(realTargets.map((t) => [t.caseId, t]));
  const queueTargets = INCLUDE_STUBS ? targets : realTargets;

  // 修复 lane 定义（来自 lanes.json）
  const lanesCfg = readJson(LANES_FILE, { lanes: [] }).lanes || [];
  const fixLanes = lanesCfg.filter((l) => l.role === 'fix').map((l) => l.id);
  if (!fixLanes.length) fixLanes.push('lane-a', 'lane-b');

  const inFlight = new Set();
  for (const q of (queueBody.queue || [])) if (q.status === 'queued' || q.status === 'running') for (const id of (q.ids || [])) inFlight.add(String(id));
  for (const a of (state.runner.activeRuns || [])) {
    const m = String(a).match(/-([^-]+)$/);
    // activeRuns 仅 id，用例集合从 DB/runs 取更准；下面 dbData.activeRuns 补
  }
  for (const r of dbData.activeRuns) for (const id of r.ids) inFlight.add(String(id));
  for (const q of dbData.queued) for (const id of q.ids) inFlight.add(String(id));
  // API queue 的 ids 是短 id（如 023）或 ROW-xxx 混合；规范成 shortId
  const normalizeShort = (s) => String(s).replace(/^ROW-/i, '').toUpperCase();
  const inFlightShort = new Set([...inFlight].map(normalizeShort));

  // 旧原子剧情脚本标记为 deprecated（不参与回归/needsHuman/bug）
  for (const depId of DEPRECATED_CASES) {
    const cur = state.cases[depId] || (state.cases[depId] = { caseId: depId, agentState: 'deprecated', repairAttempts: 0, failedRepairAttempts: 0, failuresObserved: 0, passStreak: 0, resolved: true });
    cur.deprecated = true;
    cur.stub = false;
    cur.resolved = true;
    cur.agentState = 'deprecated';
  }

  // 1) 同步数据库最新状态到 cases
  for (const t of queueTargets) {
    const caseId = t.caseId;
    const cs = state.cases[caseId] || (state.cases[caseId] = { caseId, shortId: t.shortId, stub: t.stub, agentState: 'none', repairAttempts: 0, failedRepairAttempts: 0, failuresObserved: 0, passStreak: 0, resolved: false });
    cs.spec = t.spec;
    cs.stub = t.stub;
    const latest = dbData.latest.get(caseId) || null;
    if (!latest) continue;
    if (cs.lastEvaluatedRunId !== latest.runId) {
      const prevStatus = cs.lastStatus || null;
      cs.lastEvaluatedRunId = latest.runId;
      cs.lastRunId = latest.runId;
      cs.lastStatus = latest.status;
      cs.lastLane = latest.lane;
      cs.lastError = latest.runError || null;
      cs.lastSteps = (latest.steps || []).slice(-8);
      cs.lastUpdatedAt = nowIso();
      if (latest.status === 'passed') {
        cs.passStreak = (prevStatus === 'passed' || cs.passStreak > 0) ? (cs.passStreak || 0) + 1 : 1;
        cs.lastPassRunId = latest.runId;
        cs.lastFailureReason = null;
        // 修复后的连续确认次数
        const need = (cs.repairAttempts || 0) > 0 ? CONFIRM_PASSES : 1;
        if (cs.passStreak >= need && (!cs.failedRepairAttempts || cs.passStreak >= CONFIRM_PASSES)) {
          if (cs.agentState !== 'deprecated') {
            cs.resolved = true;
            cs.agentState = 'resolved';
            cs.bugId = null;
            cs.bugRecordedAt = null;
          }
        } else if (!['bug-suspected', 'needs-human', 'running', 'awaiting-eval'].includes(cs.agentState)) {
          cs.resolved = false;
          cs.agentState = 'queued-confirm';
        }
      } else {
        cs.passStreak = 0;
        cs.lastFailureAt = nowIso();
        const key = `${latest.runId}:${caseId}`;
        if (!state.processed[key]) {
          state.processed[key] = nowIso();
          cs.failuresObserved = (cs.failuresObserved || 0) + 1;
          cs.lastFailureRunId = latest.runId;
          cs.lastFailureStatus = latest.status;
          cs.lastFailureReason = readSkipReason(latest, caseId);
        }
        if (!t.stub && !agentAlive(caseId) && !['bug-suspected', 'needs-human'].includes(cs.agentState)) {
          // 如果刚验证通过后确认失败，计一次修复失败
          if (cs.agentState === 'queued-confirm' || cs.agentState === 'resolved') {
            cs.failedRepairAttempts = (cs.failedRepairAttempts || 0) + 1;
            cs.agentState = 'queued';
            cs.resolved = false;
          } else if (cs.agentState === 'none' || !cs.agentState) {
            cs.agentState = 'queued';
          }
        }
      }
    }
  }

  // 2) Agent 结束后的结果评估
  for (const [caseId, cs] of Object.entries(state.cases)) {
    if (cs.stub || cs.deprecated) continue;
    if (cs.agentState !== 'awaiting-eval') continue;
    const latest = dbData.latest.get(caseId) || null;
    evaluateAgentOutcome(caseId, cs, latest, catalogMap.get(caseId));
  }

  // 2.5) 确定性预分诊：已知账号/剧情/环境前置问题不派 LLM；
  //     老 motel 剧情链缺失优先走“自动补跑前置剧情链”，不再直接 needs-human。
  for (const [caseId, cs] of Object.entries(state.cases)) {
    if (cs.stub || cs.deprecated) continue;
    if (['bug-suspected', 'resolved', 'running', 'awaiting-eval', 'queued-confirm'].includes(cs.agentState)) continue;
    const latest = dbData.latest.get(caseId) || null;
    if (!latest || latest.status === 'passed') continue;
    const tri = preTriage(caseId, latest, cs);
    if (!tri) continue;
    cs.preTriage = { at: nowIso(), ...tri };
    if (tri.kind === 'legacy-story-precondition' && PREREQ_CHAIN && PREREQ_CHAIN !== '0' && !cs.prereqAttempted) {
      if (!agentAlive(caseId)) cs.agentState = 'needs-prereq';
      cs.resolved = false;
      log(`pre-triage ${caseId}: ${tri.kind} -> needs-prereq (auto run ROW-${PREREQ_CHAIN})`);
      continue;
    }
    if (cs.agentState === 'needs-human') continue;
    if (!cs.needsHumanId) {
      const rec = createNeedsHumanRecord(caseId, cs, latest, tri.reason, { kind: tri.kind, source: 'pre-triage', preTriage: cs.preTriage });
      cs.needsHumanId = rec.id;
      cs.needsHumanAt = nowIso();
    }
    if (!agentAlive(caseId)) cs.agentState = 'needs-human';
    cs.resolved = false;
    log(`pre-triage ${caseId}: ${tri.kind} -> needs-human (no LLM) record=${cs.needsHumanId || '-'}`);
  }

  // 2.6) 自动前置剧情链：needs-prereq 用例在空闲 fix lane 上跑 ROW-019-032；核心步骤推进即视为可用并回填验证
  if (PREREQ_CHAIN && PREREQ_CHAIN !== '0' && !DRY_RUN) {
    const jobsRunning = (state.prereqRuns || []).filter((j) => j.status === 'running');
    for (const job of jobsRunning) {
      const rr = await httpJson('GET', `/api/runs/${encodeURIComponent(job.runId)}`);
      if (rr.status !== 200 || !rr.body?.run) continue;
      const run = rr.body.run;
      if (run.status === 'running') continue;
      const waiting = Object.values(state.cases).filter((cs) => !cs.stub && cs.agentState === 'needs-prereq');
      const fullPassed = run.status === 'passed' && (run.cases || []).every((c) => c.status === 'passed');
      const coreProgress = !fullPassed && prereqCoreProgress(run);
      const usable = fullPassed || coreProgress;
      job.status = usable ? 'passed' : 'failed';
      job.finishedAt = nowIso();
      job.runStatus = run.status;
      job.coreProgress = coreProgress;
      if (usable) {
        for (const cs of waiting) {
          cs.preTriage = { ...(cs.preTriage || {}), prereqCompletedAt: nowIso(), prereqRunId: job.runId, prereqCoreProgress: coreProgress };
          cs.prereqAttempted = true;
          cs.agentState = 'queued';
          cs.lastFailureAt = cs.lastFailureAt || nowIso();
        }
        log(`prereq chain ROW-${PREREQ_CHAIN} ${fullPassed ? 'passed' : 'core-progressed'} lane=${job.lane} run=${job.runId} -> requeue ${waiting.length} cases`);
      } else {
        for (const cs of waiting) {
          cs.prereqAttempted = true;
          cs.prereqAttempts = (cs.prereqAttempts || 0) + 1;
          cs.agentState = 'needs-human';
          if (!cs.needsHumanId) {
            const latest = dbData.latest.get(cs.caseId) || null;
            const rec = createNeedsHumanRecord(cs.caseId, cs, latest, `前置剧情链 ROW-${PREREQ_CHAIN} 未通过（${run.status} run=${job.runId}）`, { kind: 'prereq-chain-failed', source: 'prereq-chain' });
            cs.needsHumanId = rec.id;
          }
        }
        log(`prereq chain ROW-${PREREQ_CHAIN} failed lane=${job.lane} run=${job.runId} status=${run.status} -> needs-human`);
      }
    }
    const stillNeeded = Object.values(state.cases).filter((cs) => !cs.stub && cs.agentState === 'needs-prereq');
    const stillRunning = (state.prereqRuns || []).some((j) => j.status === 'running');
    if (stillNeeded.length && !stillRunning) {
      const lane = pickFixLane(state, runnerLanes, fixLanes);
      if (lane) {
        const res = await httpJson('POST', '/api/runs', { ids: [PREREQ_CHAIN], lane, taskName: `自动前置剧情链 ROW-${PREREQ_CHAIN}`, trigger: 'watchdog-prereq' });
        if ((res.status === 202 || res.body?.ok) && res.body?.run?.id) {
          state.prereqRuns = [...(state.prereqRuns || []), { chain: PREREQ_CHAIN, lane, runId: res.body.run.id, status: 'running', startedAt: nowIso() }].slice(-20);
          log(`prereq chain ROW-${PREREQ_CHAIN} started lane=${lane} run=${res.body.run.id}`);
        } else {
          log(`prereq chain start failed lane=${lane} status=${res.status} error=${res.body?.error || res.error || ''}`);
        }
      }
    }
  }

  // 3) 进度保护：多次失败且超过最大修复尝试未达到 bug 条件 → 记 bug
  for (const [caseId, cs] of Object.entries(state.cases)) {
    if (cs.stub || cs.deprecated || !cs.lastFailureRunId) continue;
    if (['bug-suspected', 'needs-human'].includes(cs.agentState)) continue;
    if ((cs.failedRepairAttempts || 0) >= BUG_AFTER && cs.lastStatus !== 'passed') {
      if (!cs.bugId) {
        const latest = { runId: cs.lastFailureRunId, status: cs.lastFailureStatus || cs.lastStatus, lane: cs.lastLane, error: cs.lastError, steps: cs.lastSteps || [], runError: null };
        const rec = createBugRecord(caseId, cs, latest, `累计 ${cs.failuresObserved} 次失败/跳过，修复尝试 ${cs.repairAttempts} 次仍未通过`, {
          kind: 'product-bug-suspected',
          status: cs.lastStatus,
          agentDecisions: cs.agentHistory || [],
        });
        cs.bugId = rec.id;
        cs.bugRecordedAt = nowIso();
        cs.agentState = 'bug-suspected';
        cs.resolved = false;
      }
    }
  }

  // 4) 派发修复 Agent（最多 2 路，占 fix lane）
  if (!DRY_RUN) {
    const waiting = Object.values(state.cases).filter((cs) =>
      !cs.stub && !cs.deprecated
      && cs.agentState === 'queued'
      && !cs.resolved
      && cs.lastStatus !== 'passed'
      && !agentAlive(cs.caseId)
      && (cs.repairAttempts || 0) < MAX_ATTEMPTS
      && !inFlightShort.has(normalizeShort(cs.shortId))
    ).sort((a, b) => {
      const na = parseInt(String(a.caseId).replace(/^ROW-/, ''), 10) || 0;
      const nb = parseInt(String(b.caseId).replace(/^ROW-/, ''), 10) || 0;
      const pa = na > 140 ? 0 : 1;
      const pb = nb > 140 ? 0 : 1;
      if (pa !== pb) return pa - pb;
      return String(a.lastFailureAt || '').localeCompare(String(b.lastFailureAt || '')) || a.caseId.localeCompare(b.caseId);
    });
    for (const cs of waiting) {
      if (activeAgents.size >= MAX_AGENTS) break;
      const target = catalogMap.get(cs.caseId);
      if (!target) continue;
      const lane = pickFixLane(state, runnerLanes, fixLanes);
      if (!lane) break;
      const latest = dbData.latest.get(cs.caseId) || null;
      const task = writeFailureTask(cs.caseId, target, latest, cs);
      try {
        spawnDiagnosisAgent(cs.caseId, target, latest, cs, lane, task);
      } catch (error) {
        cs.agentState = 'queued';
        cs.lastAgentError = String(error?.message || error).slice(0, 200);
        log(`agent spawn failed ${cs.caseId}: ${cs.lastAgentError}`);
      }
    }
  }

  // 5) 补测队列：把未通过真实用例（非修复中/非 bug/非在途）补到 lane-c test 队列；修复后 pending confirm 也入队
  const toEnqueue = [];
  for (const cs of Object.values(state.cases)) {
    if (cs.deprecated) continue;
    if (cs.stub && !INCLUDE_STUBS) continue;
    if (['bug-suspected', 'needs-human'].includes(cs.agentState)) continue;
    if (agentAlive(cs.caseId)) continue;
    if (['queued', 'running'].includes(cs.agentState)) continue; // 等待/正在修复 Agent
    if (inFlightShort.has(normalizeShort(cs.shortId))) continue;
    const latest = dbData.latest.get(cs.caseId) || null;
    if (!latest) {
      if (cs.agentState !== 'resolved') toEnqueue.push(cs.shortId);
      continue;
    }
    if (latest.status === 'passed') {
      const need = (cs.repairAttempts || 0) > 0 ? CONFIRM_PASSES : 1;
      if ((cs.passStreak || 0) < need && cs.agentState !== 'awaiting-eval') toEnqueue.push(cs.shortId);
      continue;
    }
    // 失败/跳过：只有在修复队列里等待（queued）或 bug 时不再入 lane-c；若 agent 为空/从未修过，交给修复队列
    if (cs.agentState === 'none' || cs.agentState === 'queued') {
      // 没有触发过修复的失败用例（例如历史失败但 DRY_RUN）才补测；正常已有 queued 由修复处理
      if ((cs.repairAttempts || 0) >= MAX_ATTEMPTS || cs.agentState === 'none') toEnqueue.push(cs.shortId);
    }
  }
  // 从未跑过的目标（不在 state.cases 里）也要补测
  for (const t of queueTargets) {
    if (t.stub && !INCLUDE_STUBS) continue;
    if (state.cases[t.caseId]) continue;
    if (inFlightShort.has(normalizeShort(t.shortId))) continue;
    toEnqueue.push(t.shortId);
  }
  const uniqueToEnqueue = [...new Set(toEnqueue)];
  if (!DRY_RUN) {
    for (const shortId of uniqueToEnqueue.slice(0, 30)) {
      const res = await httpJson('POST', '/api/queue', {
        ids: [shortId],
        taskName: `看门狗补队 ROW-${shortId}`,
        trigger: 'watchdog-fill',
        priority: 100,
      });
      if (res.status === 202 || res.body?.ok) log(`enqueue test ROW-${shortId} queueId=${res.body?.item?.id || '-'}`);
      else log(`enqueue test ROW-${shortId} failed status=${res.status} error=${res.body?.error || res.error || ''}`);
    }
  }

  // 6) 汇总三队列状态并落盘
  const testQueued = [];
  const testActiveIds = new Set();
  for (const r of dbData.activeRuns) for (const id of r.ids) testActiveIds.add(normalizeShort(id));
  for (const q of dbData.queued) for (const id of q.ids) testQueued.push(String(id));
  for (const q of (queueBody.queue || [])) {
    if (q.status === 'queued') for (const id of q.ids || []) if (!testQueued.includes(String(id))) testQueued.push(String(id));
  }
  const allReal = Object.values(state.cases).filter((c) => !c.stub && !c.deprecated);
  const unpassed = allReal.filter((c) => c.lastStatus !== 'passed' || !c.resolved).map((c) => c.caseId);
  const repairWaiting = Object.values(state.cases).filter((c) => !c.stub && !c.deprecated && c.agentState === 'queued').map((c) => c.caseId);
  const prereqWaiting = Object.values(state.cases).filter((c) => !c.stub && !c.deprecated && c.agentState === 'needs-prereq').map((c) => c.caseId);
  const prereqRunning = (state.prereqRuns || []).filter((j) => j.status === 'running').map((j) => ({ chain: j.chain, lane: j.lane, runId: j.runId, startedAt: j.startedAt }));
  const repairRunning = [...activeAgents.values()].map((a) => ({ caseId: a.caseId, lane: a.lane, pid: a.pid, attempt: a.attempt, startedAt: a.startedAt }));
  const resolvedList = Object.values(state.cases).filter((c) => !c.deprecated && c.agentState === 'resolved').map((c) => c.caseId);
  const buggedList = Object.values(state.cases).filter((c) => !c.deprecated && c.agentState === 'bug-suspected').map((c) => ({ caseId: c.caseId, bugId: c.bugId || null, status: c.agentState }));
  const needsHumanList = Object.values(state.cases).filter((c) => !c.deprecated && c.agentState === 'needs-human').map((c) => ({ caseId: c.caseId, recordId: c.needsHumanId || c.bugId || null, kind: c.preTriage?.kind || c.agentDecision?.status || 'needs-human', reason: String(c.preTriage?.reason || c.agentDecision?.rootCause || '').slice(0, 160) }));
  state.queues = {
    test: {
      lane: 'lane-c',
      active: [...testActiveIds],
      queued: [...new Set(testQueued)],
      totalTargets: queueTargets.length,
      passed: allReal.filter((c) => c.lastStatus === 'passed' && c.resolved).length,
      unpassed,
    },
    repair: { lanes: fixLanes, waiting: repairWaiting, running: repairRunning, prereqWaiting, prereqRunning, resolved: resolvedList, bugged: buggedList, needsHuman: needsHumanList, maxAgents: MAX_AGENTS, maxAttempts: MAX_ATTEMPTS, bugAfter: BUG_AFTER, confirmPasses: CONFIRM_PASSES },
    bug: buggedList,
    needsHuman: needsHumanList,
  };
  state.counts = {
    realTargets: realTargets.length,
    stubTargets: stubTargets.length,
    realPassedLatest: Object.values(state.cases).filter((c) => !c.stub && !c.deprecated && c.lastStatus === 'passed').length,
    realUnpassedLatest: unpassed.length,
    repairWaiting: repairWaiting.length,
    repairRunning: repairRunning.length,
    prereqWaiting: prereqWaiting.length,
    prereqRunning: prereqRunning.length,
    bugged: buggedList.length,
    needsHuman: needsHumanList.length,
    agentsActive: activeAgents.size,
  };
  state.processedCount = Object.keys(state.processed).length;
  if (Object.keys(state.processed).length > 2000) {
    const keys = Object.keys(state.processed).slice(-1500);
    const trimmed = {}; for (const k of keys) trimmed[k] = state.processed[k];
    state.processed = trimmed;
  }
  saveState();
  log(`tick#${state.iteration} runner=${healthBody.ok ? 'ok' : 'down'} testQueued=${state.queues.test.queued.length} repairWaiting=${repairWaiting.length} agents=${activeAgents.size} bugged=${buggedList.length} needsHuman=${needsHumanList.length} realUnpassed=${unpassed.length}`);
}

async function main() {
  if (!DRY_RUN) {
    // 单实例锁在首次 tick 获取（loadState 里初始化 state）
    state = loadState();
    lockHeld = acquireLock();
    state.pid = process.pid;
    saveState();
  } else {
    state = defaultState();
    state.pid = process.pid;
    log('dry-run mode: 不写队列、不派 Agent、不改文件（仅使用内存态）');
  }
  log(`watchdog start pid=${process.pid} once=${ONCE} dryRun=${DRY_RUN} interval=${INTERVAL_MS}ms maxAgents=${MAX_AGENTS} attempts=${MAX_ATTEMPTS} bugAfter=${BUG_AFTER} confirmPasses=${CONFIRM_PASSES} provider=${AGENT_PROVIDER} model=${AGENT_MODEL} effort=${AGENT_REASONING_EFFORT} auth=${AGENT_PROVIDER === 'tokenlink' ? (TOKENLINK_API_KEY ? 'tokenlink-key-set' : 'tokenlink-key-missing') : 'user-codex-config'}`);
  const stop = () => { STOPPED = true; for (const a of activeAgents.values()) { try { clearTimeout(a.timeout); } catch { /* ignore */ } } if (lockHeld) { try { if (readJson(LOCK_FILE, null)?.pid === process.pid) fs.rmSync(LOCK_FILE, { force: true }); } catch { /* ignore */ } } saveState(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  if (ONCE) {
    await tick();
    // 等本轮已派发的 Agent 不等待；--once 只做一轮调度
    saveState();
    process.exit(0);
  }
  while (!STOPPED) {
    try { await tick(); } catch (error) { log('tick error', String(error?.stack || error).slice(0, 400)); }
    await new Promise((r) => setTimeout(r, Math.max(1000, INTERVAL_MS)));
  }
}

main().catch((error) => { log('fatal', String(error?.stack || error).slice(0, 800)); process.exit(1); });
