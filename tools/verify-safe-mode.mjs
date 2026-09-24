#!/usr/bin/env node
/**
 * Pure-logic verification for the 1.1.0 safe-mode / auto-fallback feature.
 * Runs under plain Node (no electron, no WSL, no dsh):
 *   node tools/verify-safe-mode.mjs
 * Covers:
 *   - buildDshCommand: normal vs safe mode command + env composition
 *   - retry-policy: the retry -> fallback -> stop decision table
 *   - a full failure-episode simulation (no ping-pong between modes)
 * For end-to-end shell quoting, see tools/dry-run-launch.sh.
 */
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { buildDshCommand, SAFE_PROFILE_NAME, START_IDLE_WATCHDOG_MS } = require(path.join(root, 'src/main/server.js'));
const { nextFailureAction, MAX_RETRIES } = require(path.join(root, 'src/main/retry-policy.js'));

let failed = 0;
function check(name, cond, detail) {
  if (cond) { console.log('ok   ' + name); }
  else { failed += 1; console.error('FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}

/* ---------- buildDshCommand ---------- */
const normal = buildDshCommand({
  fixedPort: 0, bindHost: '127.0.0.1', dshHome: '~/.dsh-x',
  extraArgs: "--patch '/tmp/a b.yml' --open", extraEnv: { FOO: 'bar' }
}, false);
check('normal: command shape', normal.dshCmd === "dsh web --host '127.0.0.1' --port 0 --no-open '--patch' '/tmp/a b.yml' '--open'", normal.dshCmd);
check('normal: env carries DSH_HOME + extraEnv', normal.env.DSH_HOME === '~/.dsh-x' && normal.env.FOO === 'bar', JSON.stringify(normal.env));

const plain = buildDshCommand({}, false);
check('normal: defaults', plain.dshCmd === "dsh web --host '127.0.0.1' --port 0 --no-open", plain.dshCmd);
check('normal: no DSH_HOME by default', plain.env.DSH_HOME === undefined, JSON.stringify(plain.env));

check('normal: fixed port honored', buildDshCommand({ fixedPort: 46683 }, false).dshCmd.includes('--port 46683'));

const safe = buildDshCommand({
  fixedPort: 46683, bindHost: '127.0.0.1', dshHome: '~/.dsh-x',
  extraArgs: '--patch x.yml', extraEnv: { FOO: 'bar' }
}, true);
check('safe: bash -c wrapper', safe.dshCmd.startsWith('bash -c '), safe.dshCmd);
check('safe: manifest check uses resolved DSH_HOME',
  safe.dshCmd.includes('if [ -f "${DSH_HOME:-$HOME/.dsh}/profiles/' + SAFE_PROFILE_NAME + '/package.json" ]'), safe.dshCmd);
check('safe: existing-profile boot path',
  safe.dshCmd.includes("exec dsh --profile " + SAFE_PROFILE_NAME + " web --host") &&
  safe.dshCmd.includes("--port 46683 --no-open; else exec dsh"), safe.dshCmd);
check('safe: first-use init path',
  safe.dshCmd.includes("--from-default-profile web --host") && safe.dshCmd.endsWith("--no-open; fi'"), safe.dshCmd);
check('safe: drops user extraArgs', !safe.dshCmd.includes('x.yml'), safe.dshCmd);
check('safe: env ignores DSH_HOME/extraEnv', safe.env.DSH_HOME === undefined && safe.env.FOO === undefined, JSON.stringify(safe.env));
check('watchdog: 180s constant', START_IDLE_WATCHDOG_MS === 180000);

/* ---------- retry-policy decision table ---------- */
const T = (input, expected) => {
  const got = nextFailureAction(input);
  const pass = got.action === expected.action
    && (expected.delayMs === undefined || got.delayMs === expected.delayMs)
    && (expected.attempt === undefined || got.attempt === expected.attempt)
    && (expected.safeMode === undefined || got.safeMode === expected.safeMode);
  check('policy: ' + JSON.stringify(input) + ' -> ' + expected.action, pass, JSON.stringify(got));
};
T({ autoRestart: true, attempts: 0, safeMode: false, fellBack: false }, { action: 'retry', attempt: 1, delayMs: 3000, safeMode: false });
T({ autoRestart: true, attempts: 1, safeMode: false, fellBack: false }, { action: 'retry', attempt: 2, delayMs: 6000 });
T({ autoRestart: true, attempts: 2, safeMode: false, fellBack: false }, { action: 'retry', attempt: 3, delayMs: 9000 });
T({ autoRestart: true, attempts: 3, safeMode: false, fellBack: false }, { action: 'fallback', delayMs: 3000, safeMode: true });
T({ autoRestart: true, safeFallback: undefined, attempts: 3, safeMode: false, fellBack: false }, { action: 'fallback' });
T({ autoRestart: true, safeFallback: false, attempts: 3, safeMode: false, fellBack: false }, { action: 'stop' });
T({ autoRestart: true, attempts: 3, safeMode: false, fellBack: true }, { action: 'stop' });
T({ autoRestart: true, attempts: 3, safeMode: true, fellBack: false }, { action: 'stop' });
T({ autoRestart: false, attempts: 0, safeMode: false, fellBack: false }, { action: 'stop' });
T({ autoRestart: true, attempts: 1, safeMode: true, fellBack: true }, { action: 'retry', attempt: 2, delayMs: 6000, safeMode: true });
check('policy: MAX_RETRIES is 3', MAX_RETRIES === 3);

/* ---------- episode simulation (mirrors index.js state updates) ----------
 * normal start keeps failing -> 3 retries -> one fallback -> safe start also
 * keeps failing -> 3 safe retries -> terminal stop. Never returns to normal
 * on its own and never falls back twice. */
const st = { autoRestart: true, safeFallback: true, attempts: 0, safeMode: false, fellBack: false };
const seq = [];
for (let i = 0; i < 12; i++) {
  const p = nextFailureAction(st);
  seq.push(p.action);
  if (p.action === 'retry') { st.attempts = p.attempt; st.safeMode = p.safeMode; }
  else if (p.action === 'fallback') { st.safeMode = true; st.attempts = 0; st.fellBack = true; }
  else break;
}
check('episode: retry x3 -> fallback -> safe retry x3 -> stop',
  JSON.stringify(seq) === JSON.stringify(['retry', 'retry', 'retry', 'fallback', 'retry', 'retry', 'retry', 'stop']),
  JSON.stringify(seq));

if (failed) { console.error(`\n${failed} check(s) FAILED`); process.exit(1); }
console.log('\nAll checks passed.');
