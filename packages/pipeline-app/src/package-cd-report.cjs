'use strict';
// Shared closed public shape. Never admit runner paths, logs, signatures or errors.
const phases = ['not-run', 'idle', 'building', 'ready', 'deploying', 'build-failed', 'attention'];
const name = /^[a-z0-9][a-z0-9-]{0,63}$/;
const commit = /^[a-f0-9]{40}$/;
const times = ['startedAt', 'completedAt', 'failedAt', 'checkedAt'];
const fields = ['id', 'packageName', 'phase', 'completedStages', 'sourceCommit', 'deployedCommit', 'observedCommit', 'stage', ...times];
const closed = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => keys.includes(key));
const timestamp = value => typeof value === 'string' && value.length <= 32 && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value) && Number.isFinite(Date.parse(value));
function parsePackageCdReport(text) {
  if (typeof text !== 'string' || text.length > 65536) throw Error('Invalid package CD report');
  const report = JSON.parse(text);
  if (!closed(report, ['reportedAt', 'intervalSeconds', 'targets']) || !timestamp(report.reportedAt) || !Number.isInteger(report.intervalSeconds) || report.intervalSeconds < 15 || report.intervalSeconds > 3600 || !Array.isArray(report.targets) || report.targets.length > 32) throw Error('Invalid package CD report');
  const ids = new Set();
  for (const target of report.targets) {
    if (!closed(target, fields) || typeof target.id !== 'string' || !name.test(target.id) || ids.has(target.id) || typeof target.packageName !== 'string' || target.packageName.length > 128 || !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(target.packageName) || !phases.includes(target.phase) || !Array.isArray(target.completedStages) || target.completedStages.length > 16 || new Set(target.completedStages).size !== target.completedStages.length || target.completedStages.some(stage => typeof stage !== 'string' || !name.test(stage))) throw Error('Invalid package CD target');
    for (const key of ['sourceCommit', 'deployedCommit', 'observedCommit']) if (target[key] !== undefined && (typeof target[key] !== 'string' || !commit.test(target[key]))) throw Error('Invalid package CD commit');
    if (target.stage !== undefined && (typeof target.stage !== 'string' || !name.test(target.stage))) throw Error('Invalid package CD stage');
    for (const key of times) if (target[key] !== undefined && !timestamp(target[key])) throw Error('Invalid package CD timestamp');
    ids.add(target.id);
  }
  return report;
}
module.exports = { parsePackageCdReport };
