'use strict';

// Callback-owned state. Recovery reads one scoped row, never a chat transcript.
module.exports = function createSessionLifecycle(database, runTransaction = fn => database.transaction(fn)) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS chat_session_lifecycle (
      employee_id TEXT NOT NULL, session_id TEXT NOT NULL, turn_id TEXT NOT NULL,
      source TEXT NOT NULL, state TEXT NOT NULL,
      started_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY(employee_id, session_id)
    );
    CREATE TABLE IF NOT EXISTS chat_session_input_waits (
      employee_id TEXT NOT NULL, session_id TEXT NOT NULL, turn_id TEXT NOT NULL,
      request_id TEXT NOT NULL,
      PRIMARY KEY(employee_id, session_id, turn_id, request_id)
    );
    CREATE TABLE IF NOT EXISTS chat_session_model_usage (
      employee_id TEXT NOT NULL, session_id TEXT NOT NULL, thread_id TEXT NOT NULL,
      turn_id TEXT NOT NULL, cumulative_tokens INTEGER NOT NULL,
      run_id TEXT, model TEXT, input_tokens INTEGER NOT NULL,
      output_tokens INTEGER NOT NULL, cached_input_tokens INTEGER,
      PRIMARY KEY(employee_id, session_id, thread_id, cumulative_tokens)
    );
    CREATE INDEX IF NOT EXISTS chat_session_model_usage_run ON chat_session_model_usage(run_id);
  `);
  const get = database.prepare('SELECT * FROM chat_session_lifecycle WHERE employee_id = ? AND session_id = ?');
  const modelUsageColumns = `model, SUM(input_tokens) AS inputTokens, SUM(output_tokens) AS outputTokens,
    SUM(cached_input_tokens) AS cachedInputTokens`;
  const modelUsageBySession = database.prepare(`SELECT ${modelUsageColumns} FROM chat_session_model_usage
    WHERE employee_id = ? AND session_id = ? GROUP BY model`);
  const putModelUsageSql = `INSERT OR IGNORE INTO chat_session_model_usage
    (employee_id, session_id, thread_id, turn_id, cumulative_tokens, run_id, model,
     input_tokens, output_tokens, cached_input_tokens)
    VALUES (@employeeId, @sessionId, @threadId, @turnId, @cumulativeTokens,
      (SELECT id FROM task_runtime_runs WHERE session_id = @sessionId AND state IN ('starting', 'running')
       ORDER BY started_at DESC, id DESC LIMIT 1),
      @model, @inputTokens, @outputTokens, @cachedInputTokens)`;
  let putModelUsage;
  let modelUsageByTask;
  let modelUsageByRun;
  return function sessionLifecycle(action, input) {
    if (action === 'session.lifecycle.taskModelUsage') {
      modelUsageByTask ??= database.prepare(`SELECT ${modelUsageColumns} FROM task_runtime_runs AS runs
        JOIN chat_session_model_usage AS usage ON usage.run_id = runs.id WHERE runs.task_id = ? GROUP BY model`);
      return modelUsageByTask.all(input.taskId);
    }
    if (action === 'session.lifecycle.runModelUsage') {
      modelUsageByRun ??= database.prepare(`SELECT ${modelUsageColumns} FROM chat_session_model_usage
        WHERE run_id = ? GROUP BY model`);
      return modelUsageByRun.all(input.runId);
    }
    const { employeeId, sessionId } = input;
    if (typeof employeeId !== 'string' || !employeeId || typeof sessionId !== 'string' || !sessionId)
      throw new Error('Session lifecycle requires its original employee and chat');
    if (action === 'session.lifecycle.get') return get.get(employeeId, sessionId) ?? null;
    if (action === 'session.lifecycle.sessionModelUsage') return modelUsageBySession.all(employeeId, sessionId);
    if (action === 'session.lifecycle.modelUsage') {
      putModelUsage ??= database.prepare(putModelUsageSql);
      return putModelUsage.run(input).changes > 0;
    }
    const now = Number(input.now ?? Date.now());
    if (!Number.isSafeInteger(now) || now <= 0) throw new Error('Invalid lifecycle timestamp');
    return runTransaction(() => {
      const previous = get.get(employeeId, sessionId);
      if (action === 'session.lifecycle.begin') {
        if (typeof input.turnId !== 'string' || !input.turnId) throw new Error('Native turn identity is required');
        if (previous?.turn_id === input.turnId || previous?.updated_at > now) return false;
        database.prepare(`INSERT INTO chat_session_lifecycle VALUES (?, ?, ?, ?, 'running', ?, ?)
          ON CONFLICT(employee_id, session_id) DO UPDATE SET turn_id=excluded.turn_id,
          source=excluded.source, state='running', started_at=excluded.started_at, updated_at=excluded.updated_at`)
          .run(employeeId, sessionId, input.turnId, input.source ?? 'codex', now, now);
        database.prepare('DELETE FROM chat_session_input_waits WHERE employee_id=? AND session_id=?').run(employeeId, sessionId);
        return true;
      }
      if (!previous || previous.updated_at > now || (input.turnId && previous.turn_id !== input.turnId)) return false;
      if (action === 'session.lifecycle.input') {
        if (!input.turnId || typeof input.requestId !== 'string' || !input.requestId ||
            !['running', 'awaiting_input'].includes(previous.state)) return false;
        if (input.pending) database.prepare('INSERT OR IGNORE INTO chat_session_input_waits VALUES (?, ?, ?, ?)')
          .run(employeeId, sessionId, input.turnId, input.requestId);
        else database.prepare('DELETE FROM chat_session_input_waits WHERE employee_id=? AND session_id=? AND turn_id=? AND request_id=?')
          .run(employeeId, sessionId, input.turnId, input.requestId);
        const waiting = database.prepare('SELECT 1 FROM chat_session_input_waits WHERE employee_id=? AND session_id=? AND turn_id=? LIMIT 1')
          .get(employeeId, sessionId, input.turnId);
        database.prepare('UPDATE chat_session_lifecycle SET state=?, updated_at=? WHERE employee_id=? AND session_id=?')
          .run(waiting ? 'awaiting_input' : 'running', now, employeeId, sessionId);
        return true;
      }
      if (action !== 'session.lifecycle.set') throw new Error('Unknown session lifecycle operation');
      if (!['completed', 'failed', 'stopped', 'cancelled'].includes(input.state)) throw new Error('Invalid lifecycle state');
      if (['stopped', 'cancelled', 'failed', 'completed'].includes(previous.state) &&
          !['stopped', 'cancelled'].includes(input.state))
        return previous.state === input.state;
      // Generic terminal adapters cannot overwrite a native turn's authoritative callback.
      if (!input.turnId && previous.source === 'codex' && !['stopped', 'cancelled'].includes(input.state)) return false;
      database.prepare('UPDATE chat_session_lifecycle SET state=?, updated_at=? WHERE employee_id=? AND session_id=?')
        .run(input.state, now, employeeId, sessionId);
      database.prepare('DELETE FROM chat_session_input_waits WHERE employee_id=? AND session_id=? AND turn_id=?')
        .run(employeeId, sessionId, previous.turn_id);
      return true;
    })();
  };
};
