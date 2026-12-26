#!/usr/bin/env node
/**
 * check-capture-params：录制参数一致性静态检查（纳入 npm run assert:check）。
 *
 * 检查项：
 * 1. `tools/recorder/lumine2-capture-params.mjs` 的 obsFps/actionFps/numChunk 与 Lumine 源码
 *    `lumine2/client/lumine2_client/model/action_protocol.py` 完全一致；
 * 2. numChunk === actionFps / obsFps；
 * 3. frameWidth/frameHeight 与 Lumine `inference.py` 的 resize 目标一致（1280×720）；
 * 4. sidecar / 导出 / 编排脚本都引用同一参数源（禁止各自硬编码默认值）；
 * 5. 编排器包含「录制前校验」步骤，sidecar 含门禁逻辑；
 * 6. package.json：`assert:check` 含本检查、`frames:sidecar` 带 `--clip=canvas`、`collect:lumine2` 指向原生导出。
 */
import fs from "node:fs";
import path from "node:path";
import { CAPTURE_PARAMS, readLumineProtocol } from "../../tools/recorder/lumine2-capture-params.mjs";

const ROOT = path.resolve(import.meta.dirname, "../..");
const errors = [];
const ok = (cond, msg) => { if (!cond) errors.push(msg); };

// ① 协议常量
const proto = readLumineProtocol(ROOT);
ok(proto.obsFps === CAPTURE_PARAMS.obsFps, `obsFps 不一致：params=${CAPTURE_PARAMS.obsFps} 源码=${proto.obsFps}`);
ok(proto.actionFps === CAPTURE_PARAMS.actionFps, `actionFps 不一致：params=${CAPTURE_PARAMS.actionFps} 源码=${proto.actionFps}`);
ok(proto.numChunk === CAPTURE_PARAMS.numChunk, `numChunk 不一致：params=${CAPTURE_PARAMS.numChunk} 源码=${proto.numChunk}`);
ok(CAPTURE_PARAMS.numChunk === CAPTURE_PARAMS.actionFps / CAPTURE_PARAMS.obsFps, "numChunk ≠ actionFps/obsFps");

// ② 帧尺寸与 inference.py 对齐
const inference = path.join(ROOT, "lumine2/client/lumine2_client/model/inference.py");
if (fs.existsSync(inference)) {
  const src = fs.readFileSync(inference, "utf8");
  const m = src.match(/resize\(\s*frame\s*,\s*\(\s*(\d+)\s*,\s*(\d+)\s*\)/);
  if (!m) errors.push("inference.py 未找到 resize(frame, (w, h))，无法核对帧尺寸");
  else {
    ok(Number(m[1]) === CAPTURE_PARAMS.frameWidth, `frameWidth 不一致：params=${CAPTURE_PARAMS.frameWidth} 源码=${m[1]}`);
    ok(Number(m[2]) === CAPTURE_PARAMS.frameHeight, `frameHeight 不一致：params=${CAPTURE_PARAMS.frameHeight} 源码=${m[2]}`);
  }
} else {
  errors.push("找不到 lumine2/client/lumine2_client/model/inference.py");
}

// ③ 脚本必须引用同一参数源
const mustImport = [
  "tools/recorder/frame-sidecar.mjs",
  "tools/recorder/export-lumine2-native.mjs",
  "tools/recorder/validate-capture.mjs",
  "tools/recorder/run-lumine2-session.mjs",
];
for (const rel of mustImport) {
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) { errors.push(`缺少脚本 ${rel}`); continue; }
  const src = fs.readFileSync(full, "utf8");
  ok(/lumine2-capture-params/.test(src), `${rel} 未引用 lumine2-capture-params.mjs（参数可能漂移）`);
}

// ④ 门禁接线
const sidecar = fs.readFileSync(path.join(ROOT, "tools/recorder/frame-sidecar.mjs"), "utf8");
ok(/validateCapture/.test(sidecar), "frame-sidecar 未调用 validateCapture（录制前门禁）");
const session = fs.readFileSync(path.join(ROOT, "tools/recorder/run-lumine2-session.mjs"), "utf8");
ok(/validate-capture/.test(session), "run-lumine2-session 未包含 validate-capture 步骤");

// ⑤ package.json 接线
const pkgPath = path.join(ROOT, "test/package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
const sc = pkg.scripts ?? {};
ok(/check-capture-params/.test(sc["assert:check"] ?? ""), "assert:check 未包含 check-capture-params");
ok(/--clip=canvas/.test(sc["frames:sidecar"] ?? ""), "frames:sidecar 未带 --clip=canvas");
ok(/export-lumine2-native/.test(sc["collect:lumine2"] ?? ""), "collect:lumine2 未指向原生 Lumine 导出");
ok(/run-lumine2-session/.test(sc["session:lumine2"] ?? ""), "session:lumine2 未指向编排器");

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log(`capture-params OK: obs=${CAPTURE_PARAMS.obsFps} action=${CAPTURE_PARAMS.actionFps} chunk=${CAPTURE_PARAMS.numChunk} frame=${CAPTURE_PARAMS.frameWidth}x${CAPTURE_PARAMS.frameHeight}`);
