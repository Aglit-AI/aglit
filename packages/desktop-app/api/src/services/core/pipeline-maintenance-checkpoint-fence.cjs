'use strict';

// Persisted guards cover installed writers too: an old TaskService put/finish
// cannot race past an application-level pause check after awaiting other work.
// No trigger permits resume. Releasing a checkpoint requires a separately
// reviewed explicit lifecycle operation; deleting its audit is not an API.
const scopes = {
  storage_entries: alias => `EXISTS (SELECT 1 FROM task_runtime_events AS checkpoint
    WHERE checkpoint.type='run.maintenance_checkpoint' AND (
      (${alias}.namespace='tasks' AND ${alias}.key='task:'||json_extract(checkpoint.payload,'$.taskId')) OR
      (${alias}.namespace='task-runs/'||json_extract(checkpoint.payload,'$.taskId') AND
       ${alias}.key='run:'||checkpoint.run_id)))`,
  task_runtime_runs: alias => `EXISTS (SELECT 1 FROM task_runtime_events AS checkpoint
    WHERE checkpoint.type='run.maintenance_checkpoint' AND checkpoint.run_id=${alias}.id)`,
  task_runtime_leases: alias => `EXISTS (SELECT 1 FROM task_runtime_events AS checkpoint
    WHERE checkpoint.type='run.maintenance_checkpoint' AND checkpoint.run_id=${alias}.run_id)`,
};
const definitions = Object.entries(scopes).flatMap(([table, scope]) =>
  ['INSERT','UPDATE','DELETE'].map(operation => {
    const name = `pipeline_maintenance_fence_v1_${table}_${operation.toLowerCase()}`;
    const aliases = operation === 'INSERT' ? ['NEW'] : operation === 'DELETE' ? ['OLD'] : ['OLD','NEW'];
    const sql = `CREATE TRIGGER IF NOT EXISTS ${name} BEFORE ${operation} ON ${table}
      WHEN ${aliases.map(scope).join(' OR ')} BEGIN
        SELECT RAISE(ABORT,'pipeline_maintenance_checkpoint_fenced');
      END`;
    return { name, sql };
  })
);
const normalize = sql => sql.replace(/\bIF NOT EXISTS\b/g, '').replace(/\s+/g, ' ').trim();

function verify(database) {
  for (const { name, sql } of definitions) {
    const existing = database.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?").get(name);
    if (!existing || normalize(existing.sql) !== normalize(sql)) throw Error('Canonical maintenance writer fence unavailable');
  }
}
function install(database) {
  // Called only inside the checkpoint's BEGIN IMMEDIATE transaction, after its
  // identity/CAS checks. Trigger installation, pause and audit commit together.
  for (const { name, sql } of definitions) {
    const existing = database.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?").get(name);
    if (existing && normalize(existing.sql) !== normalize(sql)) throw Error('Unknown maintenance writer fence');
    database.exec(sql);
  }
  verify(database);
}
module.exports = { install, verify, definitions };
