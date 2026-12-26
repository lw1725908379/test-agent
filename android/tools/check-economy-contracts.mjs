/**
 * Offline static gate for the RN-051..RN-058 economy cases.
 *
 * Cross-checks the deliverables against:
 *  - past experience (`docs/redname-workflow/经验与迭代.md`): oracle-first
 *    verdicts, no fixed text assertions, GM setup-only, zero-skip + evidence,
 *    Chinese frontend display contract;
 *  - current product source / dictionaries (`../../redname`): economy command
 *    table, GM command mapping, QA projection limits and dictionary values;
 *  - the local registry/driver contract: gates, assertions, shots, steps.
 *
 * Read-only: no device, no network, no credentials, no writes outside stdout.
 * Exit code 1 on violations; warnings describe evidence gaps that still need a
 * real-device probe (never reported as passed).
 */
import {readFileSync, existsSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {ECONOMY_CASE_REGISTRY, ECONOMY_SHOTS} from '../flows/economy-cases.mjs';
import {ECONOMY_RULES} from '../flows/economy-rules.mjs';
import {ECONOMY_ACTIONS} from '../flows/economy-actions.mjs';
import {PRODUCT_STATE_FIELDS} from '../device/product-state.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(androidRoot, '..');
const gameRoot = path.resolve(repoRoot, '../redname/game');
const dictRoot = path.resolve(repoRoot, '../redname/shared/dictionaries');
const read = file => readFileSync(file, 'utf8');
const source = rel => {
  const file = path.join(gameRoot, rel);
  return existsSync(file) ? read(file) : '';
};
const dictionary = name => {
  const file = path.join(dictRoot, name);
  return existsSync(file) ? JSON.parse(read(file)) : null;
};

const violations = [];
const warnings = [];
const facts = [];
const fail = (code, detail) => violations.push({code, detail});
const fact = (name, value) => facts.push({name, value});

/** 1. Contract / driver structural parity (experience: zero-skip + evidence gate). */
for (const [caseId, cfg] of Object.entries(ECONOMY_CASE_REGISTRY)) {
  const contractFile = path.join(androidRoot, 'specs', `${caseId}.assert.json`);
  const specFile = path.join(androidRoot, 'specs', `${caseId}.spec.mjs`);
  if (!existsSync(contractFile) || !existsSync(specFile)) { fail('contract-pair-missing', caseId); continue; }
  const doc = JSON.parse(read(contractFile));
  const spec = read(specFile);
  if (doc.caseId !== caseId || doc.spec !== `${caseId}.spec.mjs`) fail('contract-identity', caseId);
  if (!existsSync(path.join(repoRoot, doc.sourceSpec))) fail('source-spec-missing', `${caseId}:${doc.sourceSpec}`);
  if (doc.assertions.length !== cfg.assertionGates.length) fail('assertion-gate-count', caseId);
  for (const [aid, gate] of cfg.assertionGates) {
    if (!doc.assertions.some(a => a.id === aid)) fail('assertion-id-missing', `${caseId}:${aid}`);
    if (cfg.gateExpectations[gate] !== 'verified') fail('assertion-gate-unverified', `${caseId}:${gate}`);
  }
  if (doc.assertions.some(a => a.op === 'blocked-by-oracle' || a.kind !== 'hard'))
    fail('assertion-not-hard', caseId);
  const display = doc.frontendDisplay;
  if (display.steps.length !== cfg.displaySteps.length) fail('display-step-count', caseId);
  const shotNames = display.shots.map(s => s.name);
  if (JSON.stringify(shotNames) !== JSON.stringify([...ECONOMY_SHOTS])) fail('display-shots-mismatch', caseId);
  for (const shot of display.shots) for (const key of Object.keys(shot.requires ?? {}))
    if (cfg.gateExpectations[key] !== 'verified') fail('display-requires-unknown-gate', `${caseId}:${key}`);
  if (!spec.includes('frontendDisplay')) fail('spec-frontend-display-unwired', caseId);
  if (/data-rn-|querySelector|className|textContent/.test(spec)) fail('spec-dom-coupled', caseId);
  if (!/GM|setup/.test(display.basis) && !/PC|移动端/.test(display.basis)) fail('basis-missing', caseId);
}

/** 2. Product command whitelist vs economy command table (source of truth). */
const economyIndex = source('src/core/systems/economy/index.ts');
for (const action of ECONOMY_ACTIONS) {
  const command = action.replace(/^economy\./, '');
  if (!economyIndex.includes(`"economy.${command}"`)) fail('product-command-missing', action);
}
const room = source('server/gamesvr/room.ts');
const remoteGm = source('src/backend/remote/gm.ts');
for (const cfg of Object.values(ECONOMY_CASE_REGISTRY)) for (const command of cfg.commands) {
  if (!room.includes(command)) fail('gm-command-not-mapped-in-room', command);
}

/** 3. Rule constants vs product dictionaries (hot-read values are the truth). */
const economyRules = dictionary('realm-economy-rules.json');
const service = dictionary('service-blueprints.json');
const tree = dictionary('tech-tree.json');
const barter = dictionary('barter-rules.json');
const wash = economyRules?.laundering?.lennySlot ?? null;
if (wash) {
  if (Number(wash.slice) !== ECONOMY_RULES.washSliceDirty) fail('rule-slice-drift', `${wash.slice}`);
  if (Number(wash.cleanRatio) !== ECONOMY_RULES.washCleanRatio) fail('rule-clean-ratio-drift', `${wash.cleanRatio}`);
  if (Number(wash.cap) !== ECONOMY_RULES.washBatchCap) fail('rule-batch-cap-drift', `${wash.cap}`);
  fact('lennySlot', wash);
}
const fee = service?.services?.svc_bank_teller?.overrides?.service?.bankOpenFee
  ?? service?.svc_bank_teller?.overrides?.service?.bankOpenFee ?? null;
if (fee !== null && Number(fee) !== ECONOMY_RULES.bankOpenFee) fail('bank-open-fee-drift', String(fee));
if (tree && Array.isArray(tree.nodes)) fact('techTreeNodes', tree.nodes.length);
if (barter && Array.isArray(barter.recipes)) {
  if (barter.recipes.length !== ECONOMY_RULES.barterRecipeCount) fail('barter-recipe-count-drift', String(barter.recipes.length));
  fact('barterRecipes', barter.recipes.length);
  const hasIds = barter.recipes.every(r => (r.ingredients ?? []).every(ing => Array.isArray(ing.ids) || typeof ing.id === 'string'));
  if (!hasIds) fail('barter-ingredient-shape-drift', 'ids/id');
}

/** 4. Oracle capability check against the CDP target page source. */
const overlay = source('src/ui-overlay/originalUiApp.ts');
const qaDiag = source('src/platform/qaReadonlyDiag.ts');
const mainMobile = source('src/mainMobile.ts');
fact('productStateFields', PRODUCT_STATE_FIELDS.length);
if (mainMobile.includes('window.__game = g')) fact('mainMobileGameGlobal', true);
if (overlay.includes('installQaReadonlyDiag')) fact('overlayQaDiag', true);
if (!/win\.__game\s*=/.test(overlay)) {
  warnings.push({code: 'qa-wallet-projection-pending',
    detail: 'Cursor/PC alignment: the QA host owns the game object (qaReadonlyDiag.ts:598-599 getStatus -> source.getGame()), '
      + 'but getStatus().player has no wallet snapshot yet; the overlay page never assigns window.__game and the public QA api has no getGame. '
      + 'device/product-state.mjs#projectQaWallet now consumes /__qa/status.player.wallet (projected by device/qa-diag.mjs) and fails closed with '
      + 'wallet-projection-unavailable until the product patch merges. Keep oracle-invalid + early stop; never use HUD text, HTTP 200 or overlay __game '
      + 'as an amount verdict, and do not relax A2.'});
}
if (qaDiag.includes('getStatus') && !qaDiag.includes('cash:') && !qaDiag.includes('deposit:'))
  fact('qaWalletProjection', 'absent');

const report = {ok: violations.length === 0, cases: Object.keys(ECONOMY_CASE_REGISTRY).length,
  violations, warnings, facts, evidence: {
    experience: 'docs/redname-workflow/经验与迭代.md:1941,1957,1959,1968,1972,1973,1984-1988',
    product: 'game/src/core/systems/economy/index.ts, game/src/platform/qaReadonlyDiag.ts, '
      + 'game/src/ui-overlay/originalUiApp.ts, game/server/gamesvr/room.ts',
    dictionaries: 'redname/shared/dictionaries/{realm-economy-rules,service-blueprints,tech-tree,barter-rules}.json',
  }};
console.log(JSON.stringify(report, null, 2));
if (violations.length) process.exitCode = 1;
