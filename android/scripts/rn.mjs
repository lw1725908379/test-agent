/**
 * Purpose: simple one-stop Android device CLI for repeated local runs. Wraps
 * ADB USB discovery, persisted `.config/android.json` settings and guarded
 * child scripts so users can run `rn.cmd connect`, `rn.cmd doctor`,
 * `rn.cmd preflight`, `rn.cmd face --confirm-drag` or `rn.cmd spec --confirm-run`
 * instead of retyping environment variables. Layer: standalone CLI over
 * framework/device-config.mjs; it never reads credentials, never echoes the
 * device serial, never starts/resets/teleports game state on its own, and only
 * runs the explicitly named child script with merged environment values.
 */
import {execFileSync, spawnSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  DEFAULT_CONFIG_PATH, WORKSPACE_ROOT, adbPathCandidates, configToEnv, emptyConfig,
  loadConfigFile, loadEffectiveConfig, mergeConfig, redactedConfig, resolveConfigPath,
  writeConfigFile,
} from '../framework/device-config.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runIdPattern = /^[a-z0-9][a-z0-9-]{0,79}$/;

/** CLI help text with command summary, examples, config precedence and safety notes. */
export const RN_USAGE = `RED NAME Android 设备快捷命令（rn）

用法:
  android\\scripts\\rn.cmd <命令> [选项]        (Node: node android/scripts/rn.mjs <命令> [选项])

命令:
  connect   连接/选择唯一已授权 USB 设备并保存本机配置到 .config/android.json
              --adb <path> --serial <id> --package <pkg> --scrcpy <jar>
              --display <WxH> --stick-x <px> --stick-y <px> --stick-radius <px> --flat-y <m>
  config    查看或更新持久化配置（不要求设备在线）
              --show | 可选同上；如 --scrcpy <jar> --display 2376x1080 --stick-x 327 --stick-y 797 --stick-radius 96
  doctor    只读检查配置、ADB、设备状态、包/QA provider、前台与触控依赖
  preflight 运行只读 preflight.mjs（需 RedName 在前台；默认生成 runId）
              --run-id <id>
  face      运行面向动作真机脚本（不登录/reset/TP/走位/对话；真实拖动必须显式确认）
              --confirm-drag [--run-id <id>]
  spec      运行 ROW-012-014 Playwright spec（框架前置登录复用+先 reset 再进红名号+走位/面向/对话，需显式确认）
              --confirm-run [--run-id <id>]
  smoke     无人值守全量冒烟编排（一次前置 + P/B/C/A 分组串行 + 报告汇总，可重复执行）
              --confirm-run [--batch <id>] [--only=P,B] [--skip-preflight] [--strict]
              --plan | --verify 为离线自检（不操作设备）

常用示例:
  android\scripts\rn.cmd connect --adb <adb.exe> --scrcpy <server.jar> --display 2376x1080 --stick-x 327 --stick-y 797 --stick-radius 96 --flat-y 8.4
  android\scripts\rn.cmd doctor
  android\scripts\rn.cmd preflight
  android\scripts\rn.cmd face --confirm-drag
  android\scripts\rn.cmd spec --confirm-run
  android\scripts\rn.cmd smoke --confirm-run

配置与安全:
  - 默认配置文件: .config/android.json（已 gitignore；只存路径/串号/包名/显示与摇杆校准，不存账号/密码/token/openid）。
  - 优先级: 环境变量 RN_ANDROID_* > .config/android.json；命令选项仅在 connect/config 时写入配置。
  - 串号不会在终端或证据中回显；需要脚本时优先用本命令而不是手写环境变量。
  - RN_ANDROID_CONFIG 可覆写配置文件路径。Node 不在 PATH 时可设 RN_ANDROID_NODE 或使用 rn.cmd。
`;

/** Print usage and exit with the given code. */
function printUsage(stream = process.stdout) { stream.write(RN_USAGE); }

/** Throw a CLI-visible error without echoing device identifiers. */
const fail = message => { throw new Error(message); };

/** Parse simple `--flag value` / boolean flags against an allow-list. */
function parseFlags(tokens, {values = [], booleans = []} = {}) {
  const out = {};
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token.startsWith('--')) fail(`未知参数: ${token}`);
    const name = token.slice(2);
    if (booleans.includes(name)) { out[name] = true; continue; }
    if (!values.includes(name)) fail(`未知选项: --${name}`);
    const value = tokens[index + 1];
    if (value === undefined || value.startsWith('--')) fail(`选项缺少值: --${name}`);
    out[name] = value;
    index += 1;
  }
  return out;
}

/** Default run id prefix plus a sortable local timestamp. */
function defaultRunId(prefix) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  return `${prefix}-${stamp}-${randomBytes(2).toString('hex')}`;
}

/** Validate a run id and return it. */
function resolveRunId(explicit, env, prefix) {
  const value = explicit ?? env.RN_ANDROID_RUN_ID ?? defaultRunId(prefix);
  if (!runIdPattern.test(value)) fail('run-id 必须匹配 ^[a-z0-9][a-z0-9-]{0,79}$');
  return value;
}

/** Resolve an existing file path (relative to cwd) or throw a clear error. */
function requireFile(value, label) {
  const resolved = path.resolve(String(value));
  try { if (!fs.statSync(resolved).isFile()) fail(`${label} 不是文件: ${resolved}`); }
  catch (error) { if (error?.message?.startsWith(label)) throw error; fail(`${label} 不存在: ${resolved}`); }
  return resolved;
}

/** Run one adb command and return trimmed stdout; failures are mapped, never dumped raw. */
function runAdb(adbPath, args, {timeout = 8000} = {}) {
  try {
    return execFileSync(adbPath, args, {encoding: 'utf8', timeout, windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']}).trim();
  } catch { fail('ADB 命令执行失败（请确认 adb 可执行且设备已授权）'); }
}

/** Parse `adb devices` output into rows; identifiers stay in memory only. */
function listDevices(adbPath) {
  const text = runAdb(adbPath, ['devices']);
  return text.split(/\r?\n/).filter(line => /^\S+\s+\S+/.test(line) && !line.startsWith('List of devices'))
    .map(line => {
      const parts = line.trim().split(/\s+/);
      const model = /\bmodel:(\S+)/.exec(line)?.[1] ?? null;
      return {serial: parts[0], state: parts[1] ?? 'unknown', model};
    });
}

/** Select the single target or a named device, failing with explicit state hints. */
function selectDevice(devices, wantedSerial = null) {
  if (wantedSerial) {
    const found = devices.find(device => device.serial === wantedSerial);
    if (!found) fail('指定串号不在当前 ADB 设备列表中；请确认 USB 与授权后重试 connect');
    if (found.state !== 'device') fail(`目标设备状态为 ${found.state}，请在手机上确认 USB 调试授权`);
    return found;
  }
  const authorized = devices.filter(device => device.state === 'device');
  if (authorized.length === 1) return authorized[0];
  if (authorized.length > 1) fail('发现多台已授权设备；请用 connect --serial <串号> 明确选择（串号不会回显）');
  const unauthorized = devices.filter(device => device.state === 'unauthorized');
  if (unauthorized.length > 0) fail('设备未授权：请解锁手机并允许 USB 调试弹窗后重试');
  const offline = devices.filter(device => device.state === 'offline');
  if (offline.length > 0) fail('设备 offline：请重新插拔 USB 或重启 ADB 后重试');
  fail('未发现已连接设备：请检查数据线/USB 调试/授权弹窗后重试');
}

/** Resolve adb binary from explicit flag, env/config candidates, SDK vars or PATH. */
function resolveAdbPath({explicit = null, env = process.env, config = null} = {}) {
  if (explicit) return requireFile(explicit, 'adb');
  const candidates = adbPathCandidates({env, config});
  for (const candidate of candidates) {
    if (candidate.source === 'path') {
      const command = process.platform === 'win32' ? 'where' : 'which';
      try {
        const output = execFileSync(command, [path.basename(candidate.path)],
          {encoding: 'utf8', timeout: 4000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore']});
        const first = output.split(/\r?\n/).map(line => line.trim()).find(Boolean);
        if (first && fs.existsSync(first)) return first;
      } catch { /* not on PATH */ }
    } else if (fs.existsSync(candidate.path)) return candidate.path;
  }
  fail('未找到 adb：请先执行一次 connect --adb <adb.exe 路径>（之后会保存到 .config/android.json）');
}

/** Read ro.product.model from the chosen device for display only. */
function readModel(adbPath, serial) {
  try {
    const model = runAdb(adbPath, ['-s', serial, 'shell', 'getprop', 'ro.product.model'], {timeout: 4000});
    return /^[\w .-]{1,40}$/.test(model) ? model : 'unknown';
  } catch { return 'unknown'; }
}

/** Parse `wm size` physical resolution; returns null when unavailable. */
function detectDisplay(adbPath, serial) {
  try {
    const text = runAdb(adbPath, ['-s', serial, 'shell', 'wm', 'size'], {timeout: 4000});
    const match = /Physical size:\s*(\d+)x(\d+)/.exec(text) ?? /Override size:\s*(\d+)x(\d+)/.exec(text);
    if (!match) return null;
    const rawW = Number(match[1]), rawH = Number(match[2]);
    if (![rawW, rawH].every(value => Number.isSafeInteger(value) && value > 0)) return null;
    // The mobile build runs landscape; `wm size` reports the physical portrait
    // order on some devices, so normalize to the landscape game orientation.
    return {widthPx: Math.max(rawW, rawH), heightPx: Math.min(rawW, rawH)};
  } catch { return null; }
}

/** Parse `--display WxH` into validated dimensions. */
function parseDisplayOption(value) {
  const match = /^(\d{1,5})x(\d{1,5})$/.exec(String(value));
  if (!match) fail('--display 格式应为 宽x高（如 2376x1080）');
  const widthPx = Number(match[1]), heightPx = Number(match[2]);
  if (!(widthPx > 0 && heightPx > 0 && widthPx <= 65535 && heightPx <= 65535))
    fail('--display 超出合法范围');
  return {widthPx, heightPx};
}

/** Parse optional stick/display numeric CLI options into a partial display patch. */
function displayPatchFromOptions(options, baseDisplay) {
  const patch = {};
  if (options.display !== undefined) Object.assign(patch, parseDisplayOption(options.display));
  if (options['flat-y'] !== undefined) {
    const flatY = Number(options['flat-y']);
    if (!Number.isFinite(flatY)) fail('--flat-y 必须是有限数字');
    patch.flatY = flatY;
  }
  const stickKeys = ['stick-x', 'stick-y', 'stick-radius'];
  const provided = stickKeys.filter(key => options[key] !== undefined);
  if (provided.length > 0 && provided.length < stickKeys.length)
    fail('摇杆校准需同时提供 --stick-x --stick-y --stick-radius');
  if (provided.length === stickKeys.length) {
    const stick = {
      x: Number(options['stick-x']), y: Number(options['stick-y']), radius: Number(options['stick-radius']),
    };
    if (![stick.x, stick.y, stick.radius].every(Number.isSafeInteger))
      fail('摇杆校准必须是正整数');
    patch.stick = stick;
  }
  return {patch, baseDisplay};
}

/** Print a short human summary of config and its source path. */
function printConfigSummary(effective) {
  const redacted = redactedConfig(effective.config);
  console.log(`配置文件: ${effective.path}${effective.exists ? '' : '（尚未创建）'}`);
  console.log(`  adb: ${redacted.adbPath ?? '未配置'}（来源 ${effective.sources.adbPath}）`);
  console.log(`  设备串号: ${redacted.serial ?? '未配置'}（来源 ${effective.sources.serial}，不回显）`);
  console.log(`  包名: ${redacted.packageName}（来源 ${effective.sources.packageName}）`);
  console.log(`  scrcpy: ${redacted.scrcpyServer ?? '未配置'}（来源 ${effective.sources.scrcpyServer}）`);
  console.log(`  显示: ${redacted.display.widthPx ?? '?'}x${redacted.display.heightPx ?? '?'}（来源 ${effective.sources.widthPx}/${effective.sources.heightPx}）`);
  console.log(`  摇杆: ${redacted.display.stick.x ?? '?'},${redacted.display.stick.y ?? '?'} r=${redacted.display.stick.radius ?? '?'}（来源 ${effective.sources.stick}）  flatY=${redacted.display.flatY ?? '未配置'}`);
}

/** Build a validated config patch from CLI options (paths/packages/display/stick). */
function buildPatch(options, {existing, env}) {
  const patch = {};
  if (options.adb !== undefined) patch.adbPath = requireFile(options.adb, 'adb');
  if (options.serial !== undefined) patch.serial = options.serial;
  if (options.package !== undefined) patch.packageName = options.package;
  if (options.scrcpy !== undefined) patch.scrcpyServer = requireFile(options.scrcpy, 'scrcpy');
  if (options['flat-y'] !== undefined || options.display !== undefined ||
      ['stick-x', 'stick-y', 'stick-radius'].some(key => options[key] !== undefined)) {
    patch.display = displayPatchFromOptions(options, existing.display).patch;
  }
  void env;
  return patch;
}

/** Persist the config after merging options and report sanitized state. */
function saveConfig(configPath, existingFileConfig, patch) {
  const next = mergeConfig(existingFileConfig, patch);
  writeConfigFile(next, configPath);
  return next;
}

/** `connect`: discover/validate one USB device, auto-detect display, persist config. */
function cmdConnect(tokens, env) {
  const options = parseFlags(tokens, {
    values: ['adb', 'serial', 'package', 'scrcpy', 'display', 'stick-x', 'stick-y', 'stick-radius', 'flat-y'],
    booleans: [],
  });
  const configPath = resolveConfigPath({env});
  const file = loadConfigFile(configPath);
  const adbPath = resolveAdbPath({
    explicit: options.adb ?? null, env, config: file.config,
  });
  const devices = listDevices(adbPath);
  const explicitSerial = options.serial ?? (env.RN_ANDROID_SERIAL || null);
  let device;
  if (explicitSerial) device = selectDevice(devices, explicitSerial);
  else {
    const saved = file.config.serial ? devices.find(item => item.serial === file.config.serial) : null;
    device = saved?.state === 'device' ? saved : selectDevice(devices, null);
  }
  const model = readModel(adbPath, device.serial);
  const detected = detectDisplay(adbPath, device.serial);
  const patch = buildPatch(options, {existing: file.config, env});
  patch.adbPath = adbPath;
  patch.serial = device.serial;
  if (options.package === undefined && env.RN_ANDROID_PACKAGE) patch.packageName = env.RN_ANDROID_PACKAGE;
  if (options.scrcpy === undefined && env.RN_ANDROID_SCRCPY_SERVER)
    patch.scrcpyServer = requireFile(env.RN_ANDROID_SCRCPY_SERVER, 'scrcpy');
  if (!patch.display && detected) patch.display = detected;
  else if (patch.display && detected && options.display === undefined) patch.display = {...patch.display, ...detected};
  const next = saveConfig(configPath, file.config, patch);
  console.log(`已连接并保存配置: ${configPath}`);
  console.log(`  adb: ${next.adbPath}`);
  console.log(`  设备: ${model}（已授权 device；串号已保存，不回显）`);
  console.log(`  显示: ${next.display.widthPx ?? '?'}x${next.display.heightPx ?? '?'}`);
  console.log(`  包名: ${next.packageName}`);
  if (!next.scrcpyServer) console.log('  提示: 尚未配置 scrcpy，可执行 connect --scrcpy <server.jar> 或 config --scrcpy <server.jar>');
  if (next.display.stick.x === null) console.log('  提示: 尚未配置摇杆校准，face/spec 前需 config --stick-x <x> --stick-y <y> --stick-radius <r>');
  console.log('下一步: rn.cmd doctor ; rn.cmd preflight ; rn.cmd face --confirm-drag');
}

/** `config`: show or update persisted non-secret settings without requiring a device. */
function cmdConfig(tokens, env) {
  const options = parseFlags(tokens, {
    values: ['adb', 'serial', 'package', 'scrcpy', 'display', 'stick-x', 'stick-y', 'stick-radius', 'flat-y'],
    booleans: ['show'],
  });
  const configPath = resolveConfigPath({env});
  const file = loadConfigFile(configPath);
  const patch = buildPatch(options, {existing: file.config, env});
  if (Object.keys(patch).length > 0) {
    saveConfig(configPath, file.config, patch);
    console.log(`配置已更新: ${configPath}`);
  }
  printConfigSummary(loadEffectiveConfig({configPath, env}));
}

/** `doctor`: read-only check of config, adb, device, package/providers/foreground/tools. */
function cmdDoctor(tokens, env) {
  parseFlags(tokens, {});
  const effective = loadEffectiveConfig({env});
  const lines = [];
  let failed = false;
  const mark = (ok, text) => { lines.push(`${ok ? '[ok]' : '[!]'} ${text}`); };
  printConfigSummary(effective);
  const config = effective.config;
  let adbPath = null;
  try { adbPath = resolveAdbPath({config, env}); mark(true, `adb 可用: ${adbPath}`); }
  catch (error) { mark(false, error.message); failed = true; }
  let device = null;
  if (adbPath) {
    try {
      const devices = listDevices(adbPath);
      if (config.serial) {
        const found = devices.find(item => item.serial === config.serial);
        if (!found) { mark(false, `配置的设备不在线（共发现 ${devices.length} 台）`); failed = true; }
        else if (found.state !== 'device') { mark(false, `配置的设备状态为 ${found.state}，请检查 USB 调试授权`); failed = true; }
        else {
          device = found;
          const model = found.model ?? readModel(adbPath, found.serial);
          mark(true, `设备在线: ${model}（状态 device，串号不回显）`);
        }
      } else {
        const authorized = devices.filter(item => item.state === 'device');
        if (authorized.length === 1) { device = authorized[0]; mark(true, '发现唯一已授权设备（尚未保存串号，可运行 connect）'); }
        else { mark(false, '未配置串号且无法唯一确定设备，请先运行 connect'); failed = true; }
      }
    } catch (error) { mark(false, error.message); failed = true; }
  }
  if (adbPath && device) {
    try {
      const dump = runAdb(adbPath, ['-s', device.serial, 'shell', 'dumpsys', 'package', config.packageName], {timeout: 8000});
      const installed = dump.includes('versionName=');
      const versionName = /versionName=([^\s]+)/.exec(dump)?.[1] ?? null;
      const qaProviders = dump.includes('QaDiagMainProvider') && dump.includes('QaDiagUnityProvider');
      mark(installed && qaProviders, `包 ${config.packageName}: ${installed ? '已安装' : '未安装'} version=${versionName ?? '?'} qaProviders=${qaProviders}`);
      if (!installed || !qaProviders) failed = true;
    } catch (error) { mark(false, error.message); failed = true; }
    try {
      const activity = runAdb(adbPath, ['-s', device.serial, 'shell', 'dumpsys', 'activity', 'activities'], {timeout: 8000})
        .split(/\r?\n/).find(line => line.includes('topResumedActivity')) ?? '';
      const match = /topResumedActivity=ActivityRecord\{[^}]*\s+([\w.]+\/[\w.$]+)/.exec(activity);
      const foreground = match?.[1] ?? 'unknown';
      const expected = [config.packageName + '/com.forgeax.packager.chromium.HybridUnityActivity',
        config.packageName + '/com.forgeax.packager.chromium.MainActivity'];
      mark(expected.includes(foreground), `前台 Activity: ${foreground}${expected.includes(foreground) ? '' : '（请打开 RedName 后再 preflight）'}`);
    } catch { mark(false, '无法读取前台 Activity'); }
    try {
      const forwardList = runAdb(adbPath, ['forward', '--list']);
      const count = forwardList.split(/\r?\n/).filter(line => line.trim()).length;
      mark(count === 0, `ADB forward 数量: ${count}${count === 0 ? '' : '（可能被其他操作占用）'}`);
    } catch { mark(false, '无法读取 forward 列表'); }
  }
  if (config.scrcpyServer && fs.existsSync(config.scrcpyServer)) mark(true, 'scrcpy server jar 存在');
  else mark(false, 'scrcpy server jar 未配置或不存在（face 需要：config --scrcpy <jar>）');
  if (config.display.widthPx && config.display.heightPx && config.display.stick.x !== null) mark(true, '显示/摇杆校准完整');
  else mark(false, '显示或摇杆校准不完整（face 需要：config --display / --stick-x/y/radius）');
  for (const line of lines) console.log(line);
  if (failed) process.exitCode = 2;
}

/** Run a child script with merged RN_ANDROID_* env and inherit stdio/exit code. */
function spawnChild(scriptPath, args, childEnv, {cwd = WORKSPACE_ROOT} = {}) {
  const result = spawnSync(process.execPath, [scriptPath, ...args], {
    env: childEnv, stdio: 'inherit', cwd, windowsHide: true,
  });
  if (result.error) fail(`无法启动子脚本: ${result.error.code ?? 'spawn-failed'}`);
  if (typeof result.status === 'number') process.exitCode = result.status;
  else process.exitCode = 2;
}

/** Build child env from config plus explicit account/confirm flags. */
function childEnv(effective, extra) {
  return {...process.env, ...configToEnv(effective.config), ...extra};
}

/** `preflight`: run read-only preflight.mjs using persisted config. */
function cmdPreflight(tokens, env) {
  const options = parseFlags(tokens, {values: ['run-id'], booleans: []});
  const effective = loadEffectiveConfig({env});
  if (!effective.config.adbPath) fail('尚未配置 adb，请先运行 connect');
  requireFile(effective.config.adbPath, 'adb');
  if (!effective.config.serial) fail('尚未配置设备串号，请先运行 connect');
  const runId = resolveRunId(options['run-id'], env, 'preflight');
  spawnChild(path.join(androidRoot, 'scripts', 'preflight.mjs'), [], childEnv(effective, {
    RN_ANDROID_RUN_ID: runId,
    RN_ANDROID_ACCOUNT_EXCLUSIVE: '1',
    RN_ANDROID_NO_LOCAL_PC_ACCOUNT: '1',
  }));
}

/** `face`: run face-verify.mjs with explicit drag confirmation and persisted calibration. */
function cmdFace(tokens, env) {
  const options = parseFlags(tokens, {values: ['run-id'], booleans: ['confirm-drag']});
  const confirmed = options['confirm-drag'] === true || env.RN_ANDROID_FACE_DRAG_CONFIRM === '1';
  if (!confirmed) fail('face 会发送真实拖动触控：请显式加 --confirm-drag（或设置 RN_ANDROID_FACE_DRAG_CONFIRM=1）');
  const effective = loadEffectiveConfig({env});
  const config = effective.config;
  if (!config.adbPath) fail('尚未配置 adb，请先运行 connect');
  requireFile(config.adbPath, 'adb');
  if (!config.serial) fail('尚未配置设备串号，请先运行 connect');
  if (!config.scrcpyServer) fail('尚未配置 scrcpy server jar，请运行 config --scrcpy <jar>');
  requireFile(config.scrcpyServer, 'scrcpy');
  if (config.display.widthPx === null || config.display.heightPx === null)
    fail('尚未配置显示尺寸，请运行 config --display 2376x1080');
  if (config.display.stick.x === null)
    fail('尚未配置摇杆校准，请运行 config --stick-x <x> --stick-y <y> --stick-radius <r>');
  const runId = resolveRunId(options['run-id'], env, 'face-action');
  spawnChild(path.join(androidRoot, 'scripts', 'face-verify.mjs'), [], childEnv(effective, {
    RN_ANDROID_RUN_ID: runId,
    RN_ANDROID_ACCOUNT_EXCLUSIVE: '1',
    RN_ANDROID_NO_LOCAL_PC_ACCOUNT: '1',
    RN_ANDROID_ENVIRONMENT_VERIFIED: '1',
    RN_ANDROID_FACE_DRAG_CONFIRM: '1',
  }));
}

/** `spec`: run ROW-012-014 Playwright spec with explicit confirmation. */
function cmdSpec(tokens, env) {
  const options = parseFlags(tokens, {values: ['run-id'], booleans: ['confirm-run']});
  const confirmed = options['confirm-run'] === true || env.RN_ANDROID_SPEC_CONFIRM === '1';
  if (!confirmed) fail('spec 会执行登录/reset/走位/面向/对话等真实流程：请显式加 --confirm-run（或设置 RN_ANDROID_SPEC_CONFIRM=1）');
  const effective = loadEffectiveConfig({env});
  const config = effective.config;
  if (!config.adbPath) fail('尚未配置 adb，请先运行 connect');
  requireFile(config.adbPath, 'adb');
  if (!config.serial) fail('尚未配置设备串号，请先运行 connect');
  if (!config.scrcpyServer) fail('尚未配置 scrcpy server jar，请运行 config --scrcpy <jar>');
  requireFile(config.scrcpyServer, 'scrcpy');
  if (config.display.widthPx === null || config.display.heightPx === null || config.display.stick.x === null)
    fail('显示或摇杆校准不完整，请先运行 config --display/--stick-x/--stick-y/--stick-radius');
  if (config.display.flatY === null) fail('尚未配置 flatY，请运行 config --flat-y 8.4');
  const playwrightCli = path.join(androidRoot, 'node_modules', '@playwright', 'test', 'cli.js');
  if (!fs.existsSync(playwrightCli)) fail('未找到 android/node_modules/@playwright/test，请先在 android 目录安装依赖');
  const runId = resolveRunId(options['run-id'], env, 'row012014');
  spawnChild(playwrightCli, ['test', '--config', 'playwright.android.config.mjs'], childEnv(effective, {
    RN_ANDROID_RUN_ID: runId,
    RN_ANDROID_ACCOUNT_EXCLUSIVE: '1',
    RN_ANDROID_NO_LOCAL_PC_ACCOUNT: '1',
    RN_ANDROID_ENVIRONMENT_VERIFIED: '1',
    RN_ANDROID_ASSUME_FLAT_PLANE: '1',
  }), {cwd: androidRoot});
}

/** `smoke`: hand the repeatable unattended batch orchestrator the same config-derived env; its own CLI owns confirm/plan/verify. */
function cmdSmoke(tokens, env) {
  const effective = loadEffectiveConfig({env});
  const script = path.join(androidRoot, 'scripts', 'run-smoke-batch.mjs');
  if (!fs.existsSync(script)) fail('未找到 scripts/run-smoke-batch.mjs');
  spawnChild(script, tokens, childEnv(effective, {}));
}

const command = process.argv[2];
const rest = process.argv.slice(3);
try {
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    printUsage();
    if (!command) process.exitCode = 0;
  } else if (command === 'connect') cmdConnect(rest, process.env);
  else if (command === 'config') cmdConfig(rest, process.env);
  else if (command === 'doctor') cmdDoctor(rest, process.env);
  else if (command === 'preflight') cmdPreflight(rest, process.env);
  else if (command === 'face') cmdFace(rest, process.env);
  else if (command === 'spec') cmdSpec(rest, process.env);
  else if (command === 'smoke') cmdSmoke(rest, process.env);
  else fail(`未知命令: ${command}\n使用 --help 查看可用命令`);
} catch (error) {
  const message = String(error?.message ?? 'rn-error');
  console.error(`错误: ${message}`);
  process.exitCode = 2;
}
