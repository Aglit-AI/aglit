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
    CREATE TABLE IF NOT EXISTS chat_session_usage_events (
      employee_id TEXT NOT NULL, session_id TEXT NOT NULL, turn_id TEXT NOT NULL,
      kind TEXT NOT NULL, event_id TEXT NOT NULL, run_id TEXT,
      PRIMARY KEY(employee_id, session_id, turn_id, kind, event_id)
    );
    CREATE INDEX IF NOT EXISTS chat_session_usage_events_run ON chat_session_usage_events(run_id);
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
  let modelUsageByTasks;
  let modelUsageByRun;
  let insertUsageEvent;
  const usageEventQueries = new Map();
  const stuckUsageQueries = new Map();
  const stuckRunScopes = new Map([
    ['session.lifecycle.sessionEventUsage', 'runs.session_id = @sessionId'],
    ['session.lifecycle.runEventUsage', 'runs.id = @runId'],
    ['session.lifecycle.taskEventUsage', 'runs.task_id = @taskId'],
  ]);
  const usageEventScopes = new Map([
    ['session.lifecycle.sessionEventUsage', 'WHERE events.employee_id = @employeeId AND events.session_id = @sessionId'],
    ['session.lifecycle.runEventUsage', 'WHERE events.run_id = @runId'],
    ['session.lifecycle.taskEventUsage', 'JOIN task_runtime_runs AS runs ON runs.id = events.run_id WHERE runs.task_id = @taskId'],
  ]);
  const recordUsageEvent = (employeeId, sessionId, turnId, kind, eventId) => {
    insertUsageEvent ??= database.prepare(`INSERT OR IGNORE INTO chat_session_usage_events
      (employee_id, session_id, turn_id, kind, event_id, run_id)
      VALUES (@employeeId, @sessionId, @turnId, @kind, @eventId,
        CASE WHEN @kind = 'turn' THEN
          (SELECT id FROM task_runtime_runs WHERE session_id = @sessionId AND state IN ('starting', 'running')
           ORDER BY started_at DESC, id DESC LIMIT 1)
        ELSE
          (SELECT run_id FROM chat_session_usage_events WHERE employee_id = @employeeId AND session_id = @sessionId
           AND turn_id = @turnId AND kind = 'turn' AND event_id = '')
        END)`);
    insertUsageEvent.run({ employeeId, sessionId, turnId, kind, eventId });
  };
  let insertToolUsageEvent;
  const toolUsageKinds = new Set(['toolCall', 'toolFailure', 'approvalRequested', 'approvalApproved', 'approvalRejected']);
  const recordToolUsage = runTransaction(({ employeeId, sessionId, executionId, kind }) => {
    insertToolUsageEvent ??= database.prepare(`INSERT OR IGNORE INTO chat_session_usage_events
      (employee_id, session_id, turn_id, kind, event_id, run_id)
      SELECT @employeeId, @sessionId, '', @kind, @executionId,
        CASE WHEN @kind = 'toolCall' THEN
          (SELECT id FROM task_runtime_runs WHERE session_id = @sessionId AND state IN ('starting', 'running')
           ORDER BY started_at DESC, id DESC LIMIT 1)
        ELSE
          (SELECT run_id FROM chat_session_usage_events WHERE employee_id = @employeeId AND session_id = @sessionId
           AND turn_id = '' AND kind = 'toolCall' AND event_id = @executionId)
        END
      WHERE @kind NOT IN ('approvalApproved', 'approvalRejected') OR EXISTS (
        SELECT 1 FROM chat_session_usage_events WHERE employee_id = @employeeId AND session_id = @sessionId
        AND turn_id = '' AND kind = 'approvalRequested' AND event_id = @executionId)`);
    const identity = { employeeId, sessionId, executionId };
    insertToolUsageEvent.run({ ...identity, kind: 'toolCall' });
    if (kind !== 'toolCall') insertToolUsageEvent.run({ ...identity, kind });
  });
  return function sessionLifecycle(action, input) {
    const eventScope = usageEventScopes.get(action);
    if (eventScope) {
      let statement = usageEventQueries.get(action);
      if (!statement) {
        statement = database.prepare(`SELECT kind, COUNT(*) AS count FROM chat_session_usage_events AS events
          ${eventScope} GROUP BY kind`);
        usageEventQueries.set(action, statement);
      }
      let stuckStatement = stuckUsageQueries.get(action);
      if (!stuckStatement) {
        const standaloneFailures = action === 'session.lifecycle.sessionEventUsage' ? ` + (
          SELECT COUNT(*) FROM chat_session_usage_events WHERE employee_id = @employeeId
          AND session_id = @sessionId AND run_id IS NULL AND kind = 'failedTurn')` : '';
        stuckStatement = database.prepare(`SELECT 'stuckIncidents' AS kind, COUNT(*)${standaloneFailures} AS count
          FROM task_runtime_runs AS runs WHERE ${stuckRunScopes.get(action)} AND (
            runs.state = 'failed' OR EXISTS (SELECT 1 FROM task_runtime_events AS events
              WHERE events.run_id = runs.id AND events.type IN
                ('run.failed', 'run.initial_persistence_failed', 'run.recovered', 'run.provider_restart_requested'))
            OR EXISTS (SELECT 1 FROM chat_session_usage_events AS events
              WHERE events.run_id = runs.id AND events.kind = 'failedTurn'))`);
        stuckUsageQueries.set(action, stuckStatement);
      }
      const events = statement.all(input);
      const stuck = stuckStatement.get(input);
      if (stuck.count > 0) events.push(stuck);
      return events;
    }
    if (action === 'session.lifecycle.taskModelUsage') {
      modelUsageByTask ??= database.prepare(`SELECT ${modelUsageColumns} FROM task_runtime_runs AS runs
        JOIN chat_session_model_usage AS usage ON usage.run_id = runs.id WHERE runs.task_id = ? GROUP BY model`);
      return modelUsageByTask.all(input.taskId);
    }
    if (action === 'session.lifecycle.taskListModelUsage') {
      modelUsageByTasks ??= database.prepare(`SELECT runs.task_id AS taskId, ${modelUsageColumns}
        FROM json_each(?) AS selected JOIN task_runtime_runs AS runs ON runs.task_id = selected.value
        JOIN chat_session_model_usage AS usage ON usage.run_id = runs.id GROUP BY runs.task_id, model`);
      return modelUsageByTasks.all(JSON.stringify(input.taskIds));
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
    if (action === 'session.lifecycle.toolUsage') {
      if (typeof input.executionId !== 'string' || !input.executionId || !toolUsageKinds.has(input.kind))
        throw new Error('Tool usage requires a stable execution ID and kind');
      return recordToolUsage(input);
    }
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
        recordUsageEvent(employeeId, sessionId, input.turnId, 'turn', '');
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
        if (input.pending) recordUsageEvent(employeeId, sessionId, input.turnId, 'question', input.requestId);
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
      if (input.state === 'failed') recordUsageEvent(employeeId, sessionId, previous.turn_id, 'failedTurn', '');
      database.prepare('DELETE FROM chat_session_input_waits WHERE employee_id=? AND session_id=? AND turn_id=?')
        .run(employeeId, sessionId, previous.turn_id);
      return true;
    })();
  };
};
