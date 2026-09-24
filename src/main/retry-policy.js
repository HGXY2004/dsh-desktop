'use strict';
/**
 * Pure decision table for the dsh web failure flow: bounded normal retries,
 * then (optionally) one degradation to safe mode. Electron-free so it can be
 * unit-tested under plain Node; index.js applies the decision.
 *
 * Episode semantics: attempts counts retries spent in the current mode; a
 * 'ready' state or a manual restart resets it. A fallback is consumed at most
 * once per episode (fellBack) and never for a server that itself ran in safe
 * mode, so the chain can never ping-pong:
 *   normal x3 -> safe (fresh retry budget) -> stop.
 */
const MAX_RETRIES = 3;
const RETRY_BASE_DELAY_MS = 3000;
const FALLBACK_DELAY_MS = 3000;

/**
 * @param {object} s failure context.
 * @param {boolean} [s.autoRestart]  setting: automatic retries enabled at all.
 * @param {boolean} [s.safeFallback] setting: degrade to safe mode after retries (default on).
 * @param {number}  [s.attempts]     normal retries already spent this episode.
 * @param {boolean} [s.safeMode]     the failed server itself ran in safe mode.
 * @param {boolean} [s.fellBack]     a fallback was already consumed this episode.
 * @returns {{action:'retry', delayMs:number, attempt:number, safeMode:boolean}|
 *            {action:'fallback', delayMs:number, safeMode:boolean}|
 *            {action:'stop'}} the next step index.js should schedule.
 */
function nextFailureAction(s) {
  const attempts = s.attempts || 0;
  if (s.autoRestart && attempts < MAX_RETRIES) {
    const attempt = attempts + 1;
    return { action: 'retry', delayMs: RETRY_BASE_DELAY_MS * attempt, attempt, safeMode: !!s.safeMode };
  }
  if (s.autoRestart && s.safeFallback !== false && !s.safeMode && !s.fellBack) {
    return { action: 'fallback', delayMs: FALLBACK_DELAY_MS, safeMode: true };
  }
  return { action: 'stop' };
}

module.exports = { nextFailureAction, MAX_RETRIES, RETRY_BASE_DELAY_MS, FALLBACK_DELAY_MS };
