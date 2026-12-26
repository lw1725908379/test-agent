/**
 * Grouped Android Playwright config: same suite as `playwright.android.config.mjs`
 * but without `globalSetup`. The batch orchestrator (`scripts/run-smoke-batch.mjs`)
 * runs the framework login precondition once; each group invocation must not
 * repeat it (one device/account, serial, single worker, no retries).
 * `RN_ANDROID_RUN_ID` selects `.reports/runs/<id>` for report.json as in the base config.
 */
import base from './playwright.android.config.mjs';

const cfg = {...base};
delete cfg.globalSetup;
export default cfg;
