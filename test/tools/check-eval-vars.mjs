import fs from "node:fs";
import path from "node:path";

/**
 * 静态走查：page.evaluate 回调内的「未定义标识符」引用（ReferenceError 只能在运行时暴露，
 * node --check 只查语法，查不出）。例如 vehicle-state.mjs 曾用 `v.driver === p`（应为 ch）。
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const DIRS = ["flows", "specs"];
// 额外扫描路径（相对当前工作目录或绝对路径），用于把 tools/ 下的 evaluate 块也纳入静态走查：
//   node tools/check-eval-vars.mjs ../tools/recorder/lumine2
const EXTRA = process.argv.slice(2).map((p) => path.resolve(process.cwd(), p));

const GLOBALS = new Set([
  "window", "document", "console", "globalThis", "performance", "navigator", "location",
  "localStorage", "sessionStorage", "fetch", "URL", "URLSearchParams", "structuredClone",
  "Math", "Number", "String", "Boolean", "Array", "Object", "JSON", "Promise", "Date", "RegExp",
  "Set", "Map", "WeakMap", "WeakSet", "Symbol", "Error", "TypeError", "RangeError",
  "parseInt", "parseFloat", "isFinite", "isNaN", "NaN", "Infinity", "undefined", "null", "true", "false",
  "setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "queueMicrotask",
  "getComputedStyle", "requestIdleCallback", "cancelAnimationFrame", "Intl", "Reflect", "Proxy", "BigInt",
  "TextDecoder", "TextEncoder", "Blob", "File", "FormData", "Headers", "Request", "Response",
  "AbortController", "WebSocket", "Worker", "IntersectionObserver", "MutationObserver", "ResizeObserver",
  "customElements", "history", "screen", "crypto", "alert", "confirm", "prompt",
  "this", "arguments", "await", "async", "function", "return", "if", "else", "for", "while", "do",
  "switch", "case", "break", "continue", "try", "catch", "finally", "throw", "const", "let", "var",
  "class", "extends", "static", "get", "set", "yield", "import", "export", "default", "from", "as",
  "new", "typeof", "instanceof", "void", "delete", "in", "of",
]);

const errors = [];
let scanned = 0;

function collectDeclared(body, params) {
  const declared = new Set(params);
  for (const m of body.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g)) declared.add(m[1]);
  for (const m of body.matchAll(/\b(?:const|let|var)\s*\{([^}]*)\}/g)) {
    for (const part of m[1].split(",")) {
      const name = part.split(":").pop().trim().split("=")[0].trim();
      if (/^[A-Za-z_$][\w$]*$/.test(name)) declared.add(name);
    }
  }
  for (const m of body.matchAll(/\b(?:const|let|var)\s*\[([^\]]*)\]/g)) {
    for (const part of m[1].split(",")) {
      const name = part.split("=")[0].trim();
      if (/^[A-Za-z_$][\w$]*$/.test(name)) declared.add(name);
    }
  }
  for (const m of body.matchAll(/function\s+([A-Za-z_$][\w$]*)/g)) declared.add(m[1]);
  // catch 参数也是块内声明（`catch (e) { ... }`），否则误报未定义标识符
  for (const m of body.matchAll(/\bcatch\s*\(\s*([A-Za-z_$][\w$]*)/g)) declared.add(m[1]);
  for (const m of body.matchAll(/\(([^)]*)\)\s*=>/g)) {
    for (const part of m[1].split(",")) {
      const name = part.split("=")[0].trim().replace(/^\.\.\./, "").replace(/^[()\s]+/, "").replace(/[()\s]+$/, "");
      if (/^[A-Za-z_$][\w$]*$/.test(name)) declared.add(name);
    }
  }
  for (const m of body.matchAll(/([A-Za-z_$][\w$]*)\s*=>/g)) declared.add(m[1]);
  return declared;
}

const targets = [
  ...DIRS.map((d) => path.join(ROOT, d)),
  ...EXTRA,
];
for (const abs of targets) {
  if (!fs.existsSync(abs)) continue;
  const stat = fs.statSync(abs);
  const names = stat.isDirectory()
    ? fs.readdirSync(abs).filter((f) => f.endsWith(".mjs"))
    : [path.basename(abs)];
  for (const name of names) {
    const full = stat.isDirectory() ? path.join(abs, name) : abs;
    const src = fs.readFileSync(full, "utf8");

    // 守卫：导入标识符被本地声明遮蔽（ROW-032 实机事故：spec 内 `const safeState` 遮蔽了
    // ui-contract 的 `safeState(loc, method)`，导致 isEnabled 轮询实际调用了 readVehicleState）
    const imported = new Set();
    for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from/g)) {
      for (const part of m[1].split(",")) {
        const nm = part.trim().split(/\s+as\s+/).pop().trim();
        if (/^[A-Za-z_$][\w$]*$/.test(nm)) imported.add(nm);
      }
    }
    for (const m of src.matchAll(/import\s+([A-Za-z_$][\w$]*)\s+from/g)) imported.add(m[1]);
    if (imported.size) {
      const rel = path.relative(ROOT, full);
      const shadowed = new Set();
      for (const m of src.matchAll(/\b(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g)) {
        if (imported.has(m[1])) shadowed.add(m[1]);
      }
      for (const m of src.matchAll(/\b(?:const|let|var)\s*\{([^}]*)\}/g)) {
        for (const part of m[1].split(",")) {
          const nm = part.split(":").pop().split("=")[0].trim();
          if (imported.has(nm)) shadowed.add(nm);
        }
      }
      for (const nm of shadowed) {
        errors.push(`${rel}: 导入标识符 \`${nm}\` 被本地声明遮蔽（会调用到错误实现）`);
      }
    }

    const re = /page\.evaluate\(\s*(async\s*)?\(([\s\S]*?)\)\s*=>\s*\{/g;
    let m;
    while ((m = re.exec(src))) {
      const start = m.index + m[0].length;
      let depth = 1;
      let i = start;
      while (i < src.length && depth > 0) {
        const c = src[i];
        if (c === "{") depth += 1;
        else if (c === "}") depth -= 1;
        i += 1;
      }
      const body = src.slice(start, i - 1);
      // 参数可能是解构（({ a, b }) / ([a, b])）或带默认值（(a = 1)），都要还原成标识符集合；
      // 必须先按括号层级切分，否则外层 split(",") 会把解构内部切碎导致漏报/误报
      const paramText = m[2] || "";
      const topParts = [];
      let depthP = 0;
      let cur = "";
      for (const ch of paramText) {
        if (ch === "{" || ch === "[") depthP += 1;
        if (ch === "}" || ch === "]") depthP -= 1;
        if (ch === "," && depthP === 0) { topParts.push(cur); cur = ""; continue; }
        cur += ch;
      }
      if (cur.trim()) topParts.push(cur);
      const params = [];
      for (const part of topParts) {
        const t = part.trim();
        if (!t) continue;
        const br = t.match(/\{([^}]*)\}|\[([^\]]*)\]/);
        if (br) {
          for (const p of (br[1] ?? br[2] ?? "").split(",")) {
            const nm = p.split(":").pop().split("=")[0].trim().replace(/^\.\.\./, "");
            if (/^[A-Za-z_$][\w$]*$/.test(nm)) params.push(nm);
          }
          continue;
        }
        const nm = t.split("=")[0].trim().replace(/^\.\.\./, "");
        if (/^[A-Za-z_$][\w$]*$/.test(nm)) params.push(nm);
      }
      const declared = collectDeclared(body, params);
      const stripped = body
        .replace(/'(?:[^'\\]|\\.)*'/g, "''")
        .replace(/"(?:[^"\\]|\\.)*"/g, '""')
        .replace(/`(?:[^`\\]|\\.)*`/g, "``")
        .replace(/\/\/[^\n]*/g, "")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[=(,:[?!\s])\/(?:[^/\\\n]|\\.)+\/[gimsuy]*/g, "$1 ")
        .replace(/\b([A-Za-z_$][\w$]*)\s*:/g, " ")
        .replace(/\.\s*([A-Za-z_$][\w$]*)/g, " ");
      const seen = new Set();
      for (const id of stripped.matchAll(/\b([A-Za-z_$][\w$]*)\b/g)) {
        const name2 = id[1];
        if (GLOBALS.has(name2) || declared.has(name2) || seen.has(name2)) continue;
        // 只报「比较 / 逻辑 / 取反 / 三元」位置的裸标识符，降低误报
        const risky = new RegExp(
          `(?:===|!==|==|!=|<=|>=|\\?\\?|\\|\\||&&|!)\\s*${name2}\\b|\\b${name2}\\s*(?:===|!==|==|!=|<=|>=|\\?\\?|\\|\\||&&|\\?|\\))`,
        ).test(stripped);
        if (!risky) continue;
        seen.add(name2);
        errors.push(`${path.relative(ROOT, full)}: evaluate 内引用未定义标识符 \`${name2}\``);
      }
      scanned += 1;
    }
  }
}

if (errors.length) {
  console.error([...new Set(errors)].join("\n"));
  process.exit(1);
}
console.log(`eval-vars OK: ${scanned} evaluate blocks`);
