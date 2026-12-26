/**
 * Native UIAutomator projection layer (read-only).
 *
 * Turns a raw `uiautomator dump` XML string into a flat, indexed list of the
 * app's visible nodes and offers geometry helpers for matching a tappable
 * label. All coordinates are physical screen pixels; raw XML and node text
 * stay in memory and are never written to evidence. This module performs no
 * device I/O of its own beyond the single dump in `readNativeHierarchy`, and
 * emits no touch input - selecting a box is the caller's decision.
 */
// UIAutomator uses physical screen pixels. Keep raw XML and node text in memory.
export const DEFAULT_NATIVE_PACKAGE = 'com.lqoasispteltd.redname.hybrid';
/** Extract XML tag attributes into a key/value object from the dump text. */
const attrs = tag => Object.fromEntries([...tag.matchAll(/\s([\w:-]+)="([^"]*)"/g)].map(m => [m[1], m[2]]));

/**
 * Parse a `[left,top][right,bottom]` bounds string into a positive-size box.
 * Returns null for malformed or degenerate values; callers treat null as
 * "no usable box" and drop the node from matching.
 * @returns {{x:number,y:number,w:number,h:number}|null} physical pixels
 */
function bounds(value) {
  const match = /^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/.exec(value ?? '');
  if (!match) return null;
  const [x, y, right, bottom] = match.slice(1).map(Number);
  return [x,y,right,bottom].every(Number.isSafeInteger) && right > x && bottom > y
    ? {x, y, w:right-x, h:bottom-y} : null;
}

/**
 * Project a raw uiautomator XML dump into indexed visible app nodes.
 * Keeps only nodes of the target package that are visible to the user, with
 * parent links, physical-pixel boxes, trimmed text/content-desc, and enabled/
 * clickable flags. Returns null for a malformed or unbalanced tree or an
 * unsupported rotation so callers fail closed instead of matching a partial
 * hierarchy. Pure parse: no device access, no mutation of the input string.
 * @param {string} raw
 * @param {{packageName?:string}} [opts] target package; defaults to the production package
 * @returns {{rotation:number, nodes:Array}|null}
 */
export function projectHierarchy(raw, {packageName = DEFAULT_NATIVE_PACKAGE} = {}) {
  const root = /<hierarchy\b([^>]*)>([\s\S]*?)<\/hierarchy>/.exec(raw);
  const rotation = root && attrs(root[1]).rotation;
  if (!root || !/^[0-3]$/.test(rotation ?? '')) return null;
  const nodes = [], stack = [];
  let id = 0;
  for (const [tag] of root[2].matchAll(/<\/?node\b(?:[^>"']|"[^"]*"|'[^']*')*>/g)) {
    if (tag.startsWith('</')) { if (!stack.length) return null; stack.pop(); continue; }
    const n = attrs(tag);
    const index = id++;
    if (n.package === packageName && n['visible-to-user'] !== 'false') nodes.push({
      index, parent:stack.at(-1), box:bounds(n.bounds), kind:n.class,
      values:[n.text ?? '', n['content-desc'] ?? ''].map(s => s.trim()),
      enabled:n.enabled === 'true', clickable:n.clickable === 'true',
    });
    if (!tag.endsWith('/>')) stack.push(index);
  }
  return stack.length ? null : {rotation:Number(rotation), nodes};
}

/**
 * Verify the bound device and take one UIAutomator dump, then project it.
 * The 10s timeout bounds the dump; this call owns no forward/process and
 * returns null when projection fails.
 * @param {{verify:Function, run:Function}} device
 */
export async function readNativeHierarchy(device, {packageName = device?.packageName ?? DEFAULT_NATIVE_PACKAGE} = {}) {
  await device.verify();
  return projectHierarchy(await device.run(['exec-out','uiautomator','dump','/dev/tty'], 10_000), {packageName});
}

/**
 * True only when both boxes exist and all four edges agree within tolerance
 * (physical pixels). Used to pair a label with a nearby button without exact
 * coordinate equality.
 */
export function boxesClose(a, b, tolerance) {
  return Boolean(a && b) && ['x','y','w','h'].every(k => Math.abs(a[k]-b[k]) <= tolerance);
}

/**
 * True when b lies entirely inside a; false if either box is missing. Used to
 * reject a child label that is merely overlapping, not contained by, a hit box.
 */
export function containsBox(a, b) {
  return Boolean(a && b) && b.x >= a.x && b.y >= a.y &&
    b.x+b.w <= a.x+a.w && b.y+b.h <= a.y+a.h;
}

// Require an actionable label or a matching button/label pair. A text-only
// node, an unrelated button, or two matching buttons must never select a tap.
/**
 * Resolve at most one tappable box for an action label.
 * @param {{nodes:Array}} tree projected hierarchy
 * @param {{exact:RegExp, reference:RegExp}} patterns `exact` names the action,
 *   `reference` matches a button tied to a label via parent/nearby geometry.
 * @returns {{appNodes:number,nameLabels:number,choices:number,box:Object|null}}
 *   `box` is populated only when exactly one candidate qualifies; zero or
 *   multiple choices yield null so the caller never taps ambiguously.
 */
export function matchAction(tree, {exact, reference}) {
  const nodes = tree?.nodes ?? [];
  const labels = nodes.filter(n => n.box && n.values.some(v => exact.test(v)));
  const candidates = nodes.filter(n => n.box && n.kind === 'android.widget.Button' && n.enabled && n.clickable &&
    (n.values.some(v => exact.test(v)) || n.values.some(v => reference.test(v)) &&
     labels.some(t => t.parent === n.index || boxesClose(t.box,n.box,3))));
  return {appNodes:nodes.length, nameLabels:labels.length, choices:candidates.length,
    box:candidates.length === 1 ? candidates[0].box : null};
}
