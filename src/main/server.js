'use strict';
/**
 * DshServer: lifecycle manager for `dsh web` running inside WSL2.
 * Launches via the shipped launch.sh, captures the OS-picked port from the
 * `dsh web: http://127.0.0.1:<port>` readiness line, probes the URL from the
 * Windows side (WSL2 localhost forwarding), and supports clean shutdown by
 * signaling the recorded Linux PID.
 *
 * Safe mode boots a dedicated pristine profile instead of the user's web
 * profile: no user plugins, no extra args/env, no DSH_HOME override - the
 * default ~/.dsh stays in place so sessions and credentials remain visible.
 * A startup watchdog treats a long silent dsh (no output, no URL) as hung so
 * the retry/fallback flow can recover it.
 */
const http = require('node:http');
const { EventEmitter } = require('node:events');
const { wslExec, wslStream } = require('./wsl');
const { sq, shlex, envPrefix, winToWslPath } = require('./util');
const { launchScriptWslPath } = require('./bootstrap');

/*
 * dsh >= 0.1.5 prints `dsh web: http://127.0.0.1:<port>/?token=<launch-token>`
 * (optionally followed by " (LAN: ...)"); older builds print the bare URL.
 * Capture the WHOLE URL: the token query is the only authentication input for
 * the first load, and a token-less request now receives a hard 401.
 */
const URL_RE = /dsh web: (http:\/\/[^\s]+)/;
const PID_RE = /DSHDESKTOP_PID=(\d+)/;

/*
 * Safe mode boots the pristine profile SAFE_PROFILE_NAME. dsh's
 * --from-default-profile web only initializes a MISSING profile (it errors
 * when one already exists), so the launcher decides with a manifest check and
 * then boots the profile plainly - first use creates it from the shipped web
 * template, later runs reuse it (idempotent, node_modules survive).
 */
const SAFE_PROFILE_NAME = 'desktop-safe';
/* dsh resolves the profile dir under $DSH_HOME (default ~/.dsh); safe mode
 * never overrides DSH_HOME, but the manifest check must match whatever dsh
 * itself would resolve, so honor a pre-existing DSH_HOME env too. */
const SAFE_MANIFEST = '"${DSH_HOME:-$HOME/.dsh}/profiles/' + SAFE_PROFILE_NAME + '/package.json"';
/* A dsh that prints NOTHING for this long while starting (and has not yet
 * produced its ready URL) is treated as hung and killed, feeding the normal
 * retry -> safe-fallback flow. pnpm installs keep printing, so they reset it. */
const START_IDLE_WATCHDOG_MS = 180 * 1000;

function probe(url, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(true);
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}

async function waitReachable(url, totalMs, onTick) {
  const start = Date.now();
  while (Date.now() - start < totalMs) {
    /* eslint-disable no-await-in-loop */
    if (await probe(url)) return true;
    if (onTick) onTick(Math.round((Date.now() - start) / 1000));
    await new Promise((r) => setTimeout(r, 700));
  }
  return false;
}

/**
 * Compose the dsh launch command (and its env) for one start attempt.
 * Pure function: no electron, no WSL calls - unit-testable under plain Node.
 *
 * Normal mode: `dsh web --host H --port P --no-open <extraArgs>` with the
 * user's DSH_HOME / extraEnv injected. --no-open sits before extraArgs so
 * `"extraArgs": "--open"` can override it (the desktop window is the primary
 * surface; dsh >= 0.1.5 would otherwise hand the authenticated URL to the
 * OS default browser).
 *
 * Safe mode: boots the pristine SAFE_PROFILE_NAME profile and deliberately
 * drops extraArgs / extraEnv / the DSH_HOME override. --from-default-profile
 * only initializes a MISSING profile, so the command is a bash conditional:
 * boot the profile when its manifest exists, create-then-boot otherwise.
 */
function buildDshCommand(settings, safeMode) {
  const port = Number(settings.fixedPort) > 0 ? Number(settings.fixedPort) : 0;
  const netArgs = ['--host', sq(settings.bindHost || '127.0.0.1'), '--port', String(port), '--no-open'];
  const env = { DSH_DESKTOP_HOME: '' };
  if (!safeMode) {
    if (settings.dshHome) env.DSH_HOME = settings.dshHome;
    Object.assign(env, settings.extraEnv || {});
    const extraArgs = shlex(settings.extraArgs || '');
    const dshCmd = ['dsh', 'web', ...netArgs, ...extraArgs.map(sq)].join(' ');
    return { env, dshCmd };
  }
  const boot = 'dsh --profile ' + SAFE_PROFILE_NAME + ' web ' + netArgs.join(' ');
  const init = 'dsh --profile ' + SAFE_PROFILE_NAME + ' --from-default-profile web ' + netArgs.join(' ');
  const inner = 'if [ -f ' + SAFE_MANIFEST + ' ]; then exec ' + boot + '; else exec ' + init + '; fi';
  return { env, dshCmd: 'bash -c ' + sq(inner) };
}

class DshServer extends EventEmitter {
  constructor() {
    super();
    this.state = 'stopped'; // stopped|starting|ready|stopping|failed
    this.url = null;
    this.port = null;
    this.child = null;
    this.pid = null;
    this.exitReason = null;
    this.safeMode = false;
    this._stopping = false;
    this._hung = false;
    this._idleTimer = null;
  }

  setState(state, extra = {}) {
    this.state = state;
    this.emit('state', { state, url: this.url, port: this.port, safeMode: !!this.safeMode, ...extra });
  }

  /** Kill a stale server left over from a previous app run. */
  async killStale() {
    const r = await wslExec(this.distro || '', 'cat ~/.dsh-desktop/state/server.pid 2>/dev/null || true');
    const pid = (r.stdout || '').trim();
    if (!/^\d+$/.test(pid)) return;
    await wslExec(this.distro || '', 'kill ' + sq(pid) + ' 2>/dev/null || true', { timeoutMs: 15000 });
  }

  async start(settings, opts = {}) {
    if (this.child) { await this.stop(); }
    this._stopping = false;
    this._hung = false;
    this.exitReason = null;
    this.safeMode = !!(opts && opts.safeMode);
    this.setState('starting');
    this.distro = settings.distro || '';
    await this.killStale();

    const { env, dshCmd } = buildDshCommand(settings, this.safeMode);
    if (this.safeMode) {
      this.emit('log', '[dsh-desktop] safe mode: booting pure dsh profile ' + SAFE_PROFILE_NAME +
        ' (user plugins, extraArgs, extraEnv and the DSH_HOME override are ignored this run)');
    }
    const envStr = envPrefix(env);
    const command = 'echo "DSHDESKTOP_PID=$$" && ' + envStr +
      'exec bash ' + sq(launchScriptWslPath()) + ' --exec ' + dshCmd;

    const self = this;
    let urlFound = null;
    this.child = wslStream(this.distro, command, {
      cwdWsl: winToWslPath(settings.workspaceWinPath),
      onLine(line) {
        self.emit('log', line);
        if (!urlFound && !self._hung) self._touchIdleWatchdog();
        const pidM = PID_RE.exec(line);
        if (pidM) {
          self.pid = pidM[1];
          wslExec(self.distro || '', 'mkdir -p ~/.dsh-desktop/state && echo ' + sq(self.pid) + ' > ~/.dsh-desktop/state/server.pid');
        }
        const urlM = URL_RE.exec(line);
        if (urlM && !urlFound && !self._hung) {
          urlFound = urlM[1];
          self._clearIdleWatchdog();
          try { self.port = parseInt(new URL(urlFound).port, 10) || null; } catch { self.port = null; }
          self._awaitReachable(urlFound);
        }
      },
      onExit(code) {
        self.child = null;
        self._clearIdleWatchdog();
        if (self._stopping) { self.setState('stopped'); return; }
        if (!self._hung) self.exitReason = 'process exited with code ' + code;
        self._hung = false;
        self.setState('failed', { reason: self.exitReason });
        self.emit('log', '[dsh-desktop] ' + self.exitReason);
      }
    });
    this._touchIdleWatchdog();
  }

  async _awaitReachable(url) {
    this.emit('log', '[dsh-desktop] server reported ' + url + ', probing from Windows ...');
    const ok = await waitReachable(url, 90000, (s) => {
      this.emit('log', '[dsh-desktop] waiting for WSL localhost forwarding ... ' + s + 's');
    });
    if (this._stopping || !this.child) return;
    if (!ok) {
      this.exitReason = 'WSL2 localhost forwarding did not reach ' + url;
      this.emit('log', '[dsh-desktop] error: ' + this.exitReason);
      this.setState('failed', { reason: this.exitReason });
      return;
    }
    this.url = url;
    this.setState('ready', { url });
  }

  /* ---------- startup watchdog ----------
   * Armed from spawn until the ready URL appears; every output line resets
   * it. A totally silent dsh (no install progress, no ready line) trips it,
   * gets killed, and flows into the ordinary failed -> retry/fallback chain. */
  _touchIdleWatchdog() {
    if (this._idleTimer) { clearTimeout(this._idleTimer); this._idleTimer = null; }
    if (this.state !== 'starting' || this.url || this._stopping || this._hung) return;
    this._idleTimer = setTimeout(() => { this._idleTimer = null; this._onIdleWatchdog(); }, START_IDLE_WATCHDOG_MS);
  }

  _clearIdleWatchdog() {
    if (this._idleTimer) { clearTimeout(this._idleTimer); this._idleTimer = null; }
  }

  _onIdleWatchdog() {
    if (this.state !== 'starting' || this.url || this._stopping || this._hung || !this.child) return;
    this._hung = true;
    this.exitReason = 'no dsh output for ' + Math.round(START_IDLE_WATCHDOG_MS / 1000) +
      's while starting (startup watchdog)';
    this.emit('log', '[dsh-desktop] watchdog: ' + this.exitReason + ' - killing the process');
    try { this.child.kill(); } catch { /* already gone */ }
    if (this.pid) {
      wslExec(this.distro || '', 'kill ' + sq(this.pid) + ' 2>/dev/null || true', { timeoutMs: 15000 });
    }
  }

  async stop() {
    this._stopping = true;
    this._hung = false;
    this._clearIdleWatchdog();
    this.setState('stopping');
    if (this.child) { try { this.child.kill(); } catch { /* already gone */ } }
    if (this.pid) {
      await wslExec(this.distro || '', 'kill ' + sq(this.pid) + ' 2>/dev/null || true', { timeoutMs: 15000 });
      this.pid = null;
    }
    this.child = null;
    this.url = null;
    this.setState('stopped');
  }
}

module.exports = { DshServer, probe, waitReachable, buildDshCommand, SAFE_PROFILE_NAME, START_IDLE_WATCHDOG_MS };
