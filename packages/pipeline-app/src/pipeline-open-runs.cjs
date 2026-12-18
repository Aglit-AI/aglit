'use strict';
// A pipeline keeps open runs (newest first), but only one of them works at a
// time: admission waits while any open run is not parked, and then starts only
// the newest pending commit. A run waiting only at a gate is parked, holds no
// source lane and never blocks newer commits from running earlier steps, or the
// same step, and becoming new candidates. `activeRunId` stays as a
// compatibility alias for the newest open run.
const CANDIDATES_PER_STAGE = 20, DEPLOYMENTS_PER_CANDIDATE = 10, CANDIDATE_AUDIT_LIMIT = 200;
// Read-only. A catalog written before openRunIds existed reads its activeRunId
// alias without being rewritten here: owner snapshots and controller handoff
// receipts hash the catalog, so a read that migrated the record would change
// that digest mid-handoff and strand the successor worker. Writers (openRun,
// closeRun) assign the field explicitly.
function openRunIds(value) {
  return Array.isArray(value.openRunIds) ? value.openRunIds : value.activeRunId ? [value.activeRunId] : [];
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
// A `build:production` step whose only consumers are closed, unapproved manual
// gates: Desktop's production build, which exists for the Production approval
// behind it. Nothing else matches (other pipelines' production builds feed a
// step that runs without approval). Limited to packages/desktop-app, the scope
// of deployCandidate's "prerequisites in the same run" guard: that guard is
// what keeps a closed run's unbuilt candidate from being deployed without
// --rebuild, and another package would not have it.
function isPreGateBuild(value, run, node, isRunPromoted) {
  if (node?.command !== 'build:production' || (node.packageSource ?? run.packagePath) !== 'packages/desktop-app') return false;
  const after = run.nodes.filter(item => item.needs.includes(node.key));
  return after.length > 0 && after.every(item => item.manualApproval === true &&
    (value.gates?.[item.key] ?? item.enabledByDefault) === false && !isRunPromoted(run, item.key));
}
// The scheduler set it aside because a newer commit was waiting for its lane
// (device-pipeline-service.cjs). It builds when the gate behind it is approved,
// or when no newer commit waits any more.
function isDeferredPreGateBuild(value, run, node, command, isRunPromoted) {
  return Boolean(command?.deferredForNewerAt) && command.status === 'pending' && !command.attempts.length &&
    isPreGateBuild(value, run, node, isRunPromoted);
}
// Pending steps that wait only behind a closed gate (manual approval or paused),
// directly or through such a step. A deferred pre-gate build waits for the same
// approval, so it is held like the gate.
function gatedSteps(value, run, isRunPromoted) {
  const commands = new Map(run.commands.map(command => [command.id, command])), held = new Set();
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of run.nodes) {
      const command = commands.get(node.key);
      if (command?.status !== 'pending' || held.has(node.key)) continue;
      const gated = (value.gates?.[node.key] ?? node.enabledByDefault) === false && !isRunPromoted(run, node.key) && !command.attempts.length;
      const behind = node.needs.some(key => held.has(key)) && node.needs.every(key => held.has(key) || commands.get(key)?.status === 'succeeded');
      if (gated || behind || isDeferredPreGateBuild(value, run, node, command, isRunPromoted)) { held.add(node.key); changed = true; }
    }
  }
  return held;
}
// A released interrupted attempt (closure unconfirmed, nothing running) no
// longer holds its lane, cancelled or not.
const releasedInterrupt = attempt => attempt.status === 'interrupted' && Boolean(attempt.closureReleased);
const activeStep = (command, isRepairActive) => command.status === 'running' || command.retryAt ||
  command.attempts.some(attempt => attempt.closureConfirmed !== true && !releasedInterrupt(attempt)) ||
  isRepairActive(command.repair);
/** True when every pending step waits behind a closed gate (manual approval or
 * paused) and nothing is running, retrying or unclosed. Such a run holds no lane. */
function isParkedRun(value, run, {isRunPromoted, isRepairActive}) {
  if (run.cancelRequestedAt || run.imported || run.historicalOnly) return false;
  if (run.commands.some(command => activeStep(command, isRepairActive))) return false;
  const held = gatedSteps(value, run, isRunPromoted);
  const pending = run.commands.filter(command => command.status === 'pending');
  return pending.length > 0 && pending.every(command => held.has(command.id));
}
function busySteps(value, run, {isRunPromoted, isRepairActive}) {
  const held = gatedSteps(value, run, isRunPromoted);
  // A cancelled run starts nothing new. An interrupted attempt the controller
  // already released (closure unconfirmed, nothing running locally) must not
  // hold its lane forever when the runner can never confirm it, or the
  // platform lane wedges for every newer commit.
  const unclosed = attempt => attempt.closureConfirmed !== true &&
    !(attempt.status === 'interrupted' && attempt.closureReleased);
  return run.commands.filter(command => run.cancelRequestedAt
    ? command.status === 'running' || command.attempts.some(unclosed) || isRepairActive(command.repair)
    : activeStep(command, isRepairActive) || command.status === 'pending' && !held.has(command.id));
}

function isRehearsalBranch(run, branch) {
  return run.isolatedReleaseRehearsal === true && run.packagePath === '.' && branch === 'mac' &&
    !run.imported && !run.historicalOnly && !run.deployment;
}

function laneBlocksStep(value, older, newer, node, policies) {
  const branches = busyBranches(value, older, policies);
  if (!branches || !node.branch) return true;
  if (!branches.has(node.branch)) return false;
  if (!isRehearsalBranch(older, node.branch) || !isRehearsalBranch(newer, node.branch) || older.repositoryId !== newer.repositoryId ||
      node.command !== 'build' || node.needs.length || node.manualApproval || node.workflow) return true;
  const oldBuild = older.nodes.find(item => item.key === node.key && item.branch === node.branch &&
    item.command === 'build' && !item.needs.length && !item.workflow && !item.manualApproval);
  return !oldBuild || busySteps(value, older, policies).some(command => command.id === oldBuild.key);
}

// A candidate can contain only one platform from its frozen definition, and a
// bypass or hotfix that deploys one platform's stage carries only that platform's steps.
// Either holds just its platform, so a multi-hour Windows deployment no longer
// stops Mac builds of newer commits (2026-12-13: Mac waited 11 hours behind
// one). The run may have been admitted under an older definition: lanes are
// named by platform, so it still holds only that platform as long as every one
// of its steps sits there and is still a step of that platform today.
function deploymentBranch(value, run) {
  if (!['candidate', 'bypass', 'hotfix'].includes(run.deployment?.origin) || run.imported || run.historicalOnly ||
      run.pipelineId !== value.id || run.repositoryId !== value.repositoryId ||
      run.packagePath !== value.packagePath || !run.configRevision) return null;
  const branch = run.nodes.find(node => node.key === run.deployment.stage)?.branch;
  if (!branch) return null;
  const current = new Set(value.nodes.filter(node => node.branch === branch).map(node => node.key));
  return run.nodes.every(node => node.branch === branch && current.has(node.key)) ? branch : null;
}

/** Platform branches (root parallel lanes) a run still works in: a step that is
 * running, retrying, unclosed or under repair, or pending outside a closed gate.
 * A lane whose steps are all finished or parked at a gate is closed. A
 * cancelling run starts nothing new, so it holds only the lanes where admitted
 * work is still running, unclosed or under repair; a newer commit can start its
 * other lanes while that work closes. Returns null when the run holds as a
 * whole: a common (branchless) step is active, or the run is imported,
 * historical or a deployment without a verified single platform. */
function busyBranches(value, run, {isRunPromoted, isRepairActive}) {
  if (run.imported || run.historicalOnly || (run.deployment && !deploymentBranch(value, run))) return null;
  const nodes = new Map(run.nodes.map(node => [node.key, node])), busy = new Set();
  for (const command of busySteps(value, run, {isRunPromoted, isRepairActive})) {
    const branch = nodes.get(command.id)?.branch;
    if (!branch) return null;
    busy.add(branch);
  }
  return busy;
}
module.exports = {CANDIDATES_PER_STAGE, DEPLOYMENTS_PER_CANDIDATE, CANDIDATE_AUDIT_LIMIT,
  openRunIds, syncActiveRun, isOpenRun, openRun, closeRun, isParkedRun, busyBranches, laneBlocksStep, isRehearsalBranch,
  isPreGateBuild, isDeferredPreGateBuild};
