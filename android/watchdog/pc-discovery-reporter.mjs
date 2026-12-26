/**
 * Playwright reporter used only with `--list` to hand the watchdog a stable
 * inventory of PC test IDs. Layer: discovery adapter (read-only over the suite).
 * I/O: writes the RN_ANDROID_WATCHDOG_DISCOVERY target with
 * `{tests:[{file,id,projectId}]}`; deliberately excludes titles, console output,
 * environment, raw config and credentials, and writes nothing when the project
 * shape is unexpected or the run is not a clean pass.
 */
import {writeFileSync} from 'node:fs';
import path from 'node:path';
/** Collects one entry per discovered test, keyed by file path relative to `test/`. */
export default class DiscoveryReporter {
  /**
   * Validate that exactly one unnamed project was discovered and snapshot each
   * test's file (relative to `test/`, forward-slash), id and project id. Nothing
   * is written yet; the snapshot is consumed in onEnd.
   */
  onBegin(config,suite) {
    this.valid=config.projects.length===1 && config.projects[0].name==='';
    const base=path.resolve(process.cwd(),'test');
    this.tests=suite.allTests().map(t=>({file:path.relative(base,t.location.file).replaceAll('\\','/'),id:t.id,projectId:''}));
  }
  /**
   * Persist the collected inventory only on a clean pass with a valid shape and
   * an explicit RN_ANDROID_WATCHDOG_DISCOVERY path. Side effect: overwrites that
   * file with JSON; otherwise no write occurs.
   */
  onEnd(result) {
    const target=process.env.RN_ANDROID_WATCHDOG_DISCOVERY;
    if (this.valid && result.status==='passed' && typeof target==='string')
      writeFileSync(target,JSON.stringify({tests:this.tests}));
  }
}
