'use strict';
// A pipeline keeps several open runs (newest first). A run waiting only at a
// gate holds no source lane and never blocks newer commits from running earlier
// stages, or the same stage, and becoming new candidates. `activeRunId` stays
// as a compatibility alias for the newest open run.
const OPEN_RUN_LIMIT = 4, CANDIDATES_PER_STAGE = 20, DEPLOYMENTS_PER_CANDIDATE = 10, CANDIDATE_AUDIT_LIMIT = 200;
function openRunIds(value) {
  if (!Array.isArray(value.openRunIds)) value.openRunIds = value.activeRunId ? [value.activeRunId] : [];
  return value.openRunIds;
}
// The alias prefers the newest ordinary run: a small deploy run of one stage
// must not replace the pipeline's current view of its full workflow.
function syncActiveRun(value) {
  const ids = openRunIds(value), deployments = new Set(value.deploymentRunIds || []);
  if (Array.isArray(value.deploymentRunIds)) {
    value.deploymentRunIds = value.deploymentRunIds.filter(id => ids.includes(id));
    if (!value.deploymentRunIds.length) delete value.deploymentRunIds;
  }
  const active = ids.find(id => !deployments.has(id)) || ids[0];
  if (active) value.activeRunId = active; else delete value.activeRunId;
}
const isOpenRun = (value, runId) => openRunIds(value).includes(runId);
// Keep admission order (value.runIds is newest first) when a run is reopened.
function openRun(value, runId, {deployment = false} = {}) {
  if (deployment) value.deploymentRunIds = [...new Set([...(value.deploymentRunIds || []), runId])];
  const ids = new Set([...openRunIds(value), runId]);
  const ordered = (value.runIds || []).filter(id => ids.has(id));
  value.openRunIds = [...ordered, ...[...ids].filter(id => !ordered.includes(id))];
  syncActiveRun(value);
}
function closeRun(value, run) {
  value.openRunIds = openRunIds(value).filter(id => id !== run.id);
  // lastRunId stays the newest closed run, even when an older open run closes later.
  const order = value.runIds || [], previous = value.lastRunId ? order.indexOf(value.lastRunId) : -1, current = order.indexOf(run.id);
  if (previous < 0 || current < 0 || current < previous) value.lastRunId = run.id;
  syncActiveRun(value);
}
/** True when every pending step waits behind a closed gate (manual approval or
 * paused) and nothing is running, retrying or unclosed. Such a run holds no lane
 * and does not count toward the open-run limit. */
function isParkedRun(value, run, {isRunPromoted, isRepairActive}) {
  if (run.cancelRequestedAt || run.imported || run.historicalOnly) return false;
  if (run.commands.some(command => command.status === 'running' || command.retryAt ||
    command.attempts.some(attempt => attempt.closureConfirmed !== true) || isRepairActive(command.repair))) return false;
  const commands = new Map(run.commands.map(command => [command.id, command])), held = new Set();
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of run.nodes) {
      const command = commands.get(node.key);
      if (command?.status !== 'pending' || held.has(node.key)) continue;
      const gated = (value.gates?.[node.key] ?? node.enabledByDefault) === false && !isRunPromoted(run, node.key) && !command.attempts.length;
      const behind = node.needs.some(key => held.has(key)) && node.needs.every(key => held.has(key) || commands.get(key)?.status === 'succeeded');
      if (gated || behind) { held.add(node.key); changed = true; }
    }
  }
  const pending = run.commands.filter(command => command.status === 'pending');
  return pending.length > 0 && pending.every(command => held.has(command.id));
}
module.exports = {OPEN_RUN_LIMIT, CANDIDATES_PER_STAGE, DEPLOYMENTS_PER_CANDIDATE, CANDIDATE_AUDIT_LIMIT,
  openRunIds, syncActiveRun, isOpenRun, openRun, closeRun, isParkedRun};
