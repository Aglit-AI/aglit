'use strict';

/** A cancellation record is not a task/run or a fabricated completion receipt.
 * The database trigger also fences INSERTs from older overlapping runtimes. */
function createTaskAdmissionFence(database, transaction) {
  transaction(() => database.exec(`
    CREATE TABLE IF NOT EXISTS task_runtime_admission_fences (
      run_id TEXT PRIMARY KEY,
      binding TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS task_runtime_admission_fence_insert
    BEFORE INSERT ON task_runtime_runs
    WHEN EXISTS (SELECT 1 FROM task_runtime_admission_fences WHERE run_id = NEW.id)
    BEGIN
      SELECT RAISE(ABORT, 'Task admission cancelled before enqueue');
    END;
  `))();
  const read = database.prepare(`
    SELECT run_id AS runId, binding, created_at AS createdAt FROM task_runtime_admission_fences AS fence
    WHERE run_id = ? AND NOT EXISTS (SELECT 1 FROM task_runtime_runs WHERE id = fence.run_id)
  `);
  const existingRun = database.prepare('SELECT id FROM task_runtime_runs WHERE id = ?');
  const insert = database.prepare('INSERT INTO task_runtime_admission_fences(run_id, binding, created_at) VALUES (?, ?, ?)');
  function validate(input) {
    if (!input || typeof input.runId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(input.runId) ||
        typeof input.binding !== 'string' || !input.binding || input.binding.length > 2048) {
      throw Error('Exact bounded admission fence required');
    }
  }
  const fence = transaction((input) => {
    validate(input);
    // An admitted run wins the race. Its original task/worker owns cancellation.
    if (existingRun.get(input.runId)) return null;
    const previous = read.get(input.runId);
    if (previous) {
      if (previous.binding !== input.binding) throw Error('Admission cancellation binding differs');
      return previous;
    }
    insert.run(input.runId, input.binding, Date.now());
    return read.get(input.runId);
  });
  return {
    fence,
    read(input) {
      validate(input);
      const row = read.get(input.runId);
      return row?.binding === input.binding ? row : null;
    },
  };
}
module.exports = { createTaskAdmissionFence };
