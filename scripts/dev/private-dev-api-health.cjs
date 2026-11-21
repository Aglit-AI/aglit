'use strict';
const {performance} = require('node:perf_hooks');

// Cold or busy workerd has returned healthy after the old five-second budget.
const PRIVATE_DEV_API_HEALTH_TIMEOUT_MS = 30_000;

// Readiness is not liveness during a cold compile or an HMR replacement.
// Keep the original watcher while it can recover; bound genuinely stuck startup.
function createPrivateDevApiHealthPolicy({
  now = () => performance.now(),
  startupGraceMs = 10 * 60_000,
  // HMR replaces the same full Worker graph as startup. A shorter grace period
  // can repeatedly kill its compiler before the replacement becomes ready.
  recoveryGraceMs = startupGraceMs,
  failureThreshold = 3,
} = {}) {
  const startedAt = now();
  let ready = false, failures = 0, failedAt, stopped = false;
  return {
    observe(healthy) {
      const time = now();
      if (stopped) return {state: 'stopped', restart: false};
      if (healthy) {
        const recovered = failures > 0;
        const failedProbeCount = failures;
        const failureWindowMs = failedAt === undefined ? 0 : Math.round(time - failedAt);
        ready = true; failures = 0; failedAt = undefined;
        return {state: 'ready', recovered, failedProbeCount, failureWindowMs, restart: false};
      }
      failures++;
      failedAt ??= time;
      const elapsedMs = ready ? time - failedAt : time - startedAt;
      const graceMs = ready ? recoveryGraceMs : startupGraceMs;
      const restart = failures >= failureThreshold && elapsedMs >= graceMs;
      if (restart) stopped = true;
      return {state: ready ? 'recovering' : 'starting', failures, elapsedMs, graceMs, restart};
    },
  };
}
module.exports = {createPrivateDevApiHealthPolicy, PRIVATE_DEV_API_HEALTH_TIMEOUT_MS};
