'use strict';

// Backend-owned, point-scoped task lifecycle operation. Native tooling enters
// this store API; no ad-hoc operator SQL or general storage mutation is accepted.
const { createHash } = require('node:crypto');
const writerFence = require('./pipeline-maintenance-checkpoint-fence.cjs');
const hash = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const requireMatch = (condition, reason) => { if (!condition) throw Error(reason); };

module.exports = function createMaintenanceCheckpointStore(database, transaction) {
  const entry = database.prepare('SELECT value FROM storage_entries WHERE namespace=? AND key=? AND deleted=0');
  const read = (namespace, key) => {
    const row = entry.get(namespace, key);
    requireMatch(row && typeof row.value === 'string', 'Required persisted maintenance record unavailable');
    return { bytes: row.value, value: JSON.parse(row.value) };
  };
  const checkpointKey = input => `pipeline.maintenance.checkpoint:${input.checkpointId}`;
  const event = key => database.prepare('SELECT payload FROM task_runtime_events WHERE idempotency_key=?').get(key);
  const approvalSnapshot = input => {
    const rows = database.prepare(`SELECT key,value FROM storage_entries WHERE namespace='tool-approvals'
      AND deleted=0 AND json_extract(value,'$.sessionId')=? AND json_extract(value,'$.employeeId')='root-agent'
      AND json_extract(value,'$.status')='pending'
      ORDER BY key LIMIT 51`).all(input.sessionId);
    requireMatch(rows.length <= 50, 'Maintenance approval lookup incomplete');
    return rows.map(row => ({ id: row.key, sha256: hash(row.value), status: JSON.parse(row.value).status }));
  };
  const load = input => {
    const task = read('tasks', `task:${input.taskId}`);
    const target = task.value.chatTarget;
    const node = task.value.sequence?.tool;
    requireMatch(task.value.id === input.taskId && task.value.source === 'system' && task.value.isSystemTask === true &&
      task.value.systemTaskKey === `pipeline-device-maintenance:${input.deviceId}` &&
      // TaskService projects chatTarget at read time for legacy system tasks.
      // Its absence is not an owner: the run, private journal and canonical
      // session config must independently bind the exact original chat.
      (!target || (target.deviceId === input.deviceId && target.employeeId === 'root-agent' && target.sessionId === input.sessionId)) &&
      node?.id === 'pipeline-device-cleanup' && node.type === 'call-tool' &&
      node.config?.toolId === 'p1_chat' && node.config.employeeId === 'root-agent' &&
      Array.isArray(task.value.trigger) && task.value.trigger.length === 0,
    'Original Pipeline maintenance task binding changed');
    requireMatch(!task.value.latestRunId || task.value.latestRunId === input.runId, 'Maintenance latest run changed');
    const run = database.prepare('SELECT * FROM task_runtime_runs WHERE id=? AND task_id=? AND session_id=?')
      .get(input.runId, input.taskId, input.sessionId);
    requireMatch(run, 'Original durable maintenance run unavailable');
    const projection = read(`task-runs/${input.taskId}`, `run:${input.runId}`);
    requireMatch(projection.value.id === input.runId && projection.value.taskId === input.taskId &&
      projection.value.chatSessionId === input.sessionId, 'Maintenance run projection changed');
    const generations = read('deploy', 'runtime-generations').value;
    requireMatch(generations.activeGenerationId === input.generationId &&
      generations.generations?.[input.generationId]?.pid === input.ownerPid, 'Serving maintenance owner changed');
    requireMatch(!database.prepare(`SELECT id FROM task_runtime_runs WHERE task_id=? AND id<>?
      AND state IN ('waiting','starting','running') LIMIT 1`).get(input.taskId, input.runId), 'Another maintenance run owns work');
    return { task, run, projection, approvals: approvalSnapshot(input) };
  };
  const snapshot = (input, current, custody) => ({
    deviceId: input.deviceId, fingerprint: input.fingerprint, taskId: input.taskId, runId: input.runId, sessionId: input.sessionId,
    generationId: input.generationId, ownerPid: input.ownerPid, providerPid: input.providerPid,
    providerBirth: input.providerBirth, providerStartTime: input.providerStartTime,
    sourceRevision: input.sourceRevision, jobId: input.jobId, checkpointId: input.checkpointId,
    taskSha256: hash(current.task.bytes), projectionSha256: hash(current.projection.bytes),
    approvals: current.approvals, custody,
  });
  const assertRunning = (input, current) => {
    requireMatch(current.task.value.status === 'active' && current.projection.value.status === 'running' &&
      current.run.state === 'running' && current.run.owner_id === `${input.generationId}:${input.ownerPid}` &&
      current.run.provider_pid === input.providerPid && current.run.lease_expires_at > Date.now(),
    'Maintenance is not the expected live running owner; preserve genuine pauses');
  };
  const inspect = (input, custody) => {
    const current = load(input);
    const existing = event(checkpointKey(input));
    if (existing) return { checkpoint: JSON.parse(existing.payload), approvals: current.approvals };
    assertRunning(input, current);
    const observed = snapshot(input, current, custody);
    return { snapshotSha256: hash(observed), approvals: current.approvals, state: 'running', checkpoint: null };
  };
  const writeEvent = (input, type, key, receipt, now) => database.prepare(`INSERT INTO task_runtime_events
    (run_id,type,idempotency_key,payload,created_at) VALUES (?,?,?,?,?)`).run(input.runId, type, key, JSON.stringify(receipt), now);
  const checkpoint = transaction((input, custody) => {
    // An uncertain prior checkpoint is observed, never replayed or resumed.
    requireMatch(!event(checkpointKey(input)), 'Checkpoint already recorded; inspect before quiesce');
    const current = load(input); assertRunning(input, current);
    requireMatch(hash(snapshot(input, current, custody)) === input.expectedSnapshotSha256, 'Maintenance checkpoint compare-and-set failed');
    writerFence.install(database);
    const now = Date.now(), reason = `Pipeline maintenance checkpoint ${input.checkpointId}`;
    const task = { ...current.task.value, status: 'paused', nextRunAt: null, waitingReason: reason,
      waitingCondition: null, updatedAt: new Date(now).toISOString() };
    const projection = { ...current.projection.value, status: 'paused' };
    const taskBytes = JSON.stringify(task), projectionBytes = JSON.stringify(projection);
    const update = database.prepare(`UPDATE storage_entries SET value=?,updated_at=?
      WHERE namespace=? AND key=? AND deleted=0 AND value=?`);
    requireMatch(update.run(taskBytes, now, 'tasks', `task:${input.taskId}`, current.task.bytes).changes === 1, 'Task checkpoint changed');
    requireMatch(update.run(projectionBytes, now, `task-runs/${input.taskId}`, `run:${input.runId}`, current.projection.bytes).changes === 1, 'Run projection changed');
    requireMatch(database.prepare(`UPDATE task_runtime_runs SET state='paused',owner_id=NULL,lease_expires_at=NULL,
      provider_pid=NULL,wait_reason=?,wait_condition=NULL,updated_at=? WHERE id=? AND task_id=? AND session_id=?
      AND state='running' AND owner_id=? AND provider_pid=?`).run(reason, now, input.runId, input.taskId,
      input.sessionId, `${input.generationId}:${input.ownerPid}`, input.providerPid).changes === 1, 'Durable owner changed');
    database.prepare('DELETE FROM task_runtime_leases WHERE run_id=? AND owner_id=?')
      .run(input.runId, `${input.generationId}:${input.ownerPid}`);
    const receipt = { ...snapshot(input, current, custody), snapshotSha256: input.expectedSnapshotSha256,
      pausedTaskSha256: hash(taskBytes), pausedProjectionSha256: hash(projectionBytes), checkpointedAt: now, reason, writerFenceVersion: 1 };
    writeEvent(input, 'run.maintenance_checkpoint', checkpointKey(input), receipt, now);
    return receipt;
  });
  const verifyPaused = (input, custody) => {
    const row = event(checkpointKey(input)); requireMatch(row, 'Original checkpoint required before stopping provider');
    const receipt = JSON.parse(row.payload), current = load(input);
    requireMatch(receipt.writerFenceVersion === 1, 'Checkpoint predates the installed-writer fence; preserve it for recovery');
    writerFence.verify(database);
    const identity = ['deviceId','fingerprint','taskId','runId','sessionId','generationId','ownerPid','providerPid','providerBirth',
      'providerStartTime','sourceRevision','jobId','checkpointId'];
    requireMatch(identity.every(key => receipt[key] === input[key]) && receipt.snapshotSha256 === input.expectedSnapshotSha256,
      'Original checkpoint identity changed');
    requireMatch(hash(custody) === hash(receipt.custody) && hash(current.approvals) === hash(receipt.approvals),
      'Checkpoint custody or pending approvals changed');
    requireMatch(hash(current.task.bytes) === receipt.pausedTaskSha256 && hash(current.projection.bytes) === receipt.pausedProjectionSha256 &&
      current.run.state === 'paused' && current.run.owner_id === null && current.run.provider_pid === null &&
      current.run.lease_expires_at === null && current.run.wait_reason === receipt.reason && current.run.wait_condition === null,
    'Checkpoint task/run no longer paused; do not signal or resume');
    return receipt;
  };
  const finish = transaction((input, custody) => {
    const receipt = verifyPaused(input, custody);
    const key = `pipeline.maintenance.quiesced:${input.checkpointId}`;
    const previous = event(key);
    if (previous) return JSON.parse(previous.payload);
    const result = { ...receipt, quiescedAt: Date.now() };
    writeEvent(input, 'run.maintenance_quiesced', key, result, result.quiescedAt);
    return result;
  });
  return { inspect, checkpoint, verifyPaused, finish };
};

// Native operator uses the same backend operation without starting an app,
// scheduler, legacy importer, schema migration or general storage worker.
module.exports.openNative = function openNative(filename, readOnly) {
  const fs = require('node:fs');
  const before = fs.lstatSync(filename);
  requireMatch(before.isFile() && !before.isSymbolicLink() && before.uid === process.getuid() &&
    (before.mode & 0o022) === 0, 'Original existing task database required');
  const { DatabaseSync } = require('node:sqlite');
  const database = new DatabaseSync(filename, { readOnly });
  database.exec('PRAGMA busy_timeout=3000');
  const transaction = fn => (...args) => {
    database.exec('BEGIN IMMEDIATE');
    try { const result = fn(...args); database.exec('COMMIT'); return result; }
    catch (error) { try { database.exec('ROLLBACK'); } catch {} throw error; }
  };
  try {
    const after = fs.lstatSync(filename);
    requireMatch(after.dev === before.dev && after.ino === before.ino && !after.isSymbolicLink(), 'Task database custody changed');
    // Refuse an older schema rather than migrating it during recovery.
    for (const table of ['storage_entries','storage_revisions','task_runtime_runs','task_runtime_events','task_runtime_leases'])
      requireMatch(database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table), 'Maintenance schema adoption required');
    for (const trigger of ['storage_revision_update','task_run_revision_update'])
      requireMatch(database.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?").get(trigger), 'Storage revision adoption required');
    return { ...module.exports(database, transaction), close: () => database.close() };
  } catch (error) { database.close(); throw error; }
};
