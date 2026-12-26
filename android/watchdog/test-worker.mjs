/**
 * Offline fixture worker spawned by the supervisor restart test (watchdog.test.mjs).
 * Layer: test fixture only — no device, no model, no network, no real worker prompt.
 * I/O: appends a marker line to `<state-dir>/fixture-starts.txt`; the supervisor
 * counts these lines to confirm the worker was restarted. Always exits with code 1
 * so the supervisor exercises its backoff/restart path instead of declaring success.
 */
import {appendFileSync} from 'node:fs';
import path from 'node:path';
appendFileSync(path.join(process.argv[2],'fixture-starts.txt'),'started\n');
process.exitCode=1;
