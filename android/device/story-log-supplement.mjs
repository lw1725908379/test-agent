/**
 * Supplementary product runtime-log probe for missing QA story-oracle fields.
 *
 * Reads bounded, sanitized summaries of the device-local product logs
 * (`rn_boot.log` tail and tag-filtered logcat) looking for story markers such
 * as `prison_talk`, `prison_escaped`, `kol` or `talk.outcome`. Client runtime
 * logs are NOT authoritative: this probe never fabricates or upgrades the
 * story oracle and returns only counts/matched marker names, never raw log
 * lines, credentials or identifiers. Layer: device (read-only, no writes).
 */
import {execFile} from 'node:child_process';

/** Story/progress markers searched in bounded runtime-log summaries. */
export const STORY_LOG_MARKERS = Object.freeze([
  ['prison_talk', /prison_talk/],
  ['prison_spit', /prison_spit/],
  ['prison_escape', /prison_escape/],
  ['prison_escaped', /prison_escaped/],
  ['kol', /"kol"|flags\.kol|\bkol\s*[=:]/],
  ['guide', /guide\.(?:done|flags|step)|guideDone/],
  ['talk_outcome', /talk\.outcome|kol_quest|kol_spit/],
]);

/**
 * Count marker occurrences without retaining surrounding log content.
 * @param {string} text bounded log text
 * @returns {{lines:number,bytes:number,matches:number,counts:Object,matchedMarkers:string[]}}
 */
export function summarizeStoryLogText(text) {
  const value = typeof text === 'string' ? text : '';
  const lines = value ? value.split(/\r?\n/).filter(Boolean) : [];
  const counts = {};
  const matchedMarkers = [];
  let matches = 0;
  for (const [name, pattern] of STORY_LOG_MARKERS) {
    const count = lines.reduce((total, line) => total + (pattern.test(line) ? 1 : 0), 0);
    if (count > 0) { counts[name] = count; matches += count; if (!matchedMarkers.includes(name)) matchedMarkers.push(name); }
  }
  return {lines: lines.length, bytes: Buffer.byteLength(value, 'utf8'), matches, counts, matchedMarkers};
}

/**
 * Run one bounded read-only product-log probe. `runCommand(args,timeoutMs)`
 * is injected by the caller (for example the bound walk device's `run`);
 * without it the default ADB runner requires `adb` and `serial`. Returns a
 * sanitized summary only; logs remain non-authoritative (`satisfiesOracle:false`).
 * @returns {Promise<Object>} `{status, sources, matchedMarkers, authority, satisfiesOracle, note}`
 */
export async function collectStoryLogSupplement({
  adb = null, serial = null, packageName = 'com.lqoasispteltd.redname.hybrid.dev',
  runCommand = null, timeoutMs = 5000,
} = {}) {
  const runner = typeof runCommand === 'function'
    ? runCommand
    : (args, timeout) => new Promise((resolve, reject) => {
      if (!adb || !serial) { reject(new Error('log-runner-unavailable')); return; }
      execFile(adb, ['-s', serial, ...args], {encoding: 'utf8', timeout, maxBuffer: 2 ** 20, windowsHide: true},
        (error, stdout) => error ? reject(error) : resolve(String(stdout ?? '')));
    });
  const collect = async (name, args) => {
    try {
      const text = await runner(args, timeoutMs);
      return {name, ok: true, ...summarizeStoryLogText(text)};
    } catch (error) {
      return {name, ok: false, error: String(error?.code ?? error?.message ?? 'unavailable').slice(0, 80),
        lines: 0, bytes: 0, matches: 0, counts: {}, matchedMarkers: []};
    }
  };
  const safePackage = typeof packageName === 'string' && /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$/.test(packageName)
    ? packageName : null;
  const sources = [];
  sources.push(await collect('rn_boot.log', safePackage
    ? ['shell', 'tail', '-c', '131072', `/sdcard/Android/data/${safePackage}/files/rn_boot.log`]
    : ['shell', 'true']));
  sources.push(await collect('logcat', ['logcat', '-d', '-v', 'threadtime', '-t', '300',
    'RedNameHybrid:I', 'ForgeaxNative:I', 'ForgeaxChromium:I', 'ForgeaxChromiumSrv:I', 'RnWebView:I']));
  const matchedMarkers = [...new Set(sources.flatMap(source => source.matchedMarkers ?? []))];
  const available = sources.some(source => source.ok === true);
  const status = !available ? 'unavailable' : (matchedMarkers.length > 0 ? 'found' : 'not-found');
  return {
    status,
    sources: sources.map(({name, ok, error, lines, bytes, matches, counts, matchedMarkers: markers}) => ({
      name, ok, ...(error ? {error} : {}), lines, bytes, matches, counts, matchedMarkers: markers,
    })),
    matchedMarkers,
    authority: 'non-authoritative-runtime-log',
    satisfiesOracle: false,
    note: 'Client runtime logs do not carry an authoritative guide.flags.kol / player.stats / guide.done oracle; matches are supplementary only and never satisfy or upgrade the story gate.',
  };
}
