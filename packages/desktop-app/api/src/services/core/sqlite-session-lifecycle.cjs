'use strict';

// Run inside a single transaction. Recheck ownership and live usage after reading the log.
function insertRecoveredUsage(database, { taskId, employeeId, sessionId, rows }) {
  if (!Array.isArray(rows) || !rows.length) return 0;
  // A stale provider callback can postdate a completed task. Only allow its
  // earlier, archived requests, never the current turn or another active run.
  const lastSample = rows.reduce((latest, row) => Math.max(latest, row.recordedAt), 0);
  const eligible = database.prepare(`SELECT 1 FROM task_discovery_index_v3 AS task
    WHERE task.id = ? AND task.employee_id = ? AND task.chat_session_id = ?
      AND task.status IN ('completed', 'cancelled', 'paused', 'ready_for_review')
      AND NOT EXISTS (SELECT 1 FROM chat_session_lifecycle
        WHERE employee_id = task.employee_id AND session_id = task.chat_session_id
          AND state IN ('running','awaiting_input')
          AND NOT (task.status = 'completed' AND state = 'running' AND source = 'provider'
            AND updated_at < ? AND updated_at > task.updated_at AND task.updated_at >= ?))
      AND NOT EXISTS (SELECT 1 FROM task_runtime_runs
        WHERE task_id = task.id AND state IN ('starting','running'))
      AND NOT EXISTS (SELECT 1 FROM chat_session_model_usage
        WHERE employee_id = task.employee_id AND session_id = task.chat_session_id)
      AND NOT EXISTS (SELECT 1 FROM task_runtime_runs r JOIN chat_session_model_usage u
        ON u.run_id = r.id WHERE r.task_id = task.id)`).get(
      taskId, employeeId, sessionId, Date.now() - 72 * 60 * 60 * 1000, lastSample
    );
  if (!eligible) return 0;
  const insert = database.prepare(`INSERT INTO chat_session_model_usage
    (employee_id,session_id,thread_id,turn_id,cumulative_tokens,model,input_tokens,
     output_tokens,cached_input_tokens) VALUES (?,?,?,?,?,?,?,?,?)`);
  for (const row of rows) {
    insert.run(employeeId, sessionId, row.threadId, row.turnId, row.cumulativeTokens,
      row.model, row.inputTokens, row.outputTokens, row.cachedInputTokens);
  }
  return rows.length;
}
module.exports = function createSessionLifecycle(database, runTransaction = fn => database.transaction(fn)) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS chat_session_lifecycle (
      employee_id TEXT NOT NULL, session_id TEXT NOT NULL, turn_id TEXT NOT NULL,
      source TEXT NOT NULL, state TEXT NOT NULL,
      started_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY(employee_id, session_id)
    );
    CREATE TABLE IF NOT EXISTS chat_work_state (
      employee_id TEXT NOT NULL, session_id TEXT NOT NULL,
      work_state TEXT CHECK(work_state IN ('unfinished', 'user_paused', 'cancelled', 'completed', 'waiting', 'review')),
      open_todo_count INTEGER CHECK(open_todo_count >= 0),
      activity_at INTEGER NOT NULL,
      PRIMARY KEY(employee_id, session_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS chat_work_stopped_cursor
      ON chat_work_state(employee_id, activity_at DESC, session_id DESC)
      WHERE work_state = 'unfinished' AND open_todo_count > 0;
    CREATE TABLE IF NOT EXISTS chat_work_todo_writes (
      employee_id TEXT NOT NULL, session_id TEXT NOT NULL,
      write_id TEXT NOT NULL,
      PRIMARY KEY(employee_id, session_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS chat_incidents (
      id TEXT NOT NULL, owner_id TEXT NOT NULL, project_id TEXT NOT NULL CHECK(length(project_id) > 0),
      employee_id TEXT NOT NULL, session_id TEXT NOT NULL, task_id TEXT,
      model TEXT NOT NULL, effort TEXT NOT NULL,
      severity TEXT NOT NULL CHECK(severity IN ('high', 'low')),
      summary TEXT NOT NULL, recorded_at INTEGER NOT NULL,
      PRIMARY KEY(owner_id, employee_id, session_id, id)
    );
    CREATE TRIGGER IF NOT EXISTS chat_incidents_require_project
      BEFORE INSERT ON chat_incidents WHEN NEW.project_id IS NULL OR length(NEW.project_id) = 0
      BEGIN SELECT RAISE(ABORT, 'An incident requires a registered project'); END;
    CREATE INDEX IF NOT EXISTS chat_incidents_project ON chat_incidents(owner_id, project_id, recorded_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS chat_incidents_evaluation ON chat_incidents(owner_id, recorded_at);
    CREATE INDEX IF NOT EXISTS chat_incidents_task_severity ON chat_incidents(task_id, severity) WHERE task_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS team_incidents (
      team_id TEXT NOT NULL CHECK(length(team_id) > 0),
      project_id TEXT NOT NULL CHECK(length(project_id) > 0),
      id TEXT NOT NULL,
      source TEXT NOT NULL CHECK(source IN ('chat', 'pipeline', 'custom')),
      source_key TEXT NOT NULL CHECK(length(source_key) > 0),
      severity TEXT NOT NULL CHECK(severity IN ('high', 'low')),
      status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued', 'in_review', 'pending_verification', 'resolved')),
      summary TEXT NOT NULL CHECK(length(summary) BETWEEN 1 AND 1000),
      reporter_owner_id TEXT,
      reporter_device_id TEXT,
      reporter_employee_id TEXT,
      reporter_session_id TEXT,
      reporter_task_id TEXT,
      model TEXT,
      effort TEXT,
      cause_task_id TEXT,
      pipeline_run_id TEXT,
      recorded_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY(team_id, project_id, id),
      UNIQUE(team_id, project_id, source, source_key),
      CHECK(source <> 'chat' OR (reporter_owner_id IS NOT NULL AND reporter_device_id IS NOT NULL
        AND reporter_employee_id IS NOT NULL AND reporter_session_id IS NOT NULL AND model IS NOT NULL AND effort IS NOT NULL)),
      CHECK(source <> 'pipeline' OR pipeline_run_id IS NOT NULL)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS team_incidents_project ON team_incidents(team_id, project_id, recorded_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS team_incidents_benchmark ON team_incidents(reporter_owner_id, recorded_at) WHERE source = 'chat';
    CREATE INDEX IF NOT EXISTS team_incidents_reporter_task_severity ON team_incidents(reporter_task_id, severity) WHERE reporter_task_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS team_incidents_cause_task_severity ON team_incidents(cause_task_id, severity) WHERE cause_task_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS chat_session_input_waits (
      employee_id TEXT NOT NULL, session_id TEXT NOT NULL, turn_id TEXT NOT NULL,
      request_id TEXT NOT NULL,
      PRIMARY KEY(employee_id, session_id, turn_id, request_id)
    );
    CREATE TABLE IF NOT EXISTS chat_session_model_usage (
      employee_id TEXT NOT NULL, session_id TEXT NOT NULL, thread_id TEXT NOT NULL,
      turn_id TEXT NOT NULL, cumulative_tokens INTEGER NOT NULL,
      run_id TEXT, model TEXT, input_tokens INTEGER NOT NULL,
      output_tokens INTEGER NOT NULL, cached_input_tokens INTEGER, provider_cost_usd REAL,
      PRIMARY KEY(employee_id, session_id, thread_id, cumulative_tokens)
    );
    CREATE INDEX IF NOT EXISTS chat_session_model_usage_run ON chat_session_model_usage(run_id);
    CREATE TABLE IF NOT EXISTS chat_session_usage_events (
      employee_id TEXT NOT NULL, session_id TEXT NOT NULL, turn_id TEXT NOT NULL,
      kind TEXT NOT NULL, event_id TEXT NOT NULL, run_id TEXT,
      PRIMARY KEY(employee_id, session_id, turn_id, kind, event_id)
    );
    CREATE INDEX IF NOT EXISTS chat_session_usage_events_run ON chat_session_usage_events(run_id);
    CREATE TABLE IF NOT EXISTS chat_session_turn_time (
      employee_id TEXT NOT NULL, session_id TEXT NOT NULL, turn_id TEXT NOT NULL,
      started_at INTEGER NOT NULL, ended_at INTEGER, state TEXT NOT NULL DEFAULT 'running',
      waiting_ms INTEGER NOT NULL DEFAULT 0, waiting_since INTEGER,
      PRIMARY KEY(employee_id, session_id, turn_id)
    );
    CREATE INDEX IF NOT EXISTS chat_session_turn_time_started ON chat_session_turn_time(started_at);
    CREATE TABLE IF NOT EXISTS chat_session_benchmark_backfill (version INTEGER PRIMARY KEY, completed_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS chat_session_evaluation_projection (
      employee_id TEXT NOT NULL, session_id TEXT NOT NULL,
      version INTEGER NOT NULL, updated_at INTEGER NOT NULL, chunks TEXT NOT NULL,
      PRIMARY KEY(employee_id, session_id)
    );
    CREATE INDEX IF NOT EXISTS chat_session_evaluation_projection_age
      ON chat_session_evaluation_projection(updated_at);
    CREATE TABLE IF NOT EXISTS chat_session_tool_usage (
      employee_id TEXT NOT NULL, session_id TEXT NOT NULL, execution_id TEXT NOT NULL,
      tool TEXT NOT NULL, action TEXT, failed INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(employee_id, session_id, execution_id)
    );
  `);
  if (!database.prepare('PRAGMA table_info(chat_session_model_usage)').all().some(column => column.name === 'provider_cost_usd')) {
    database.exec('ALTER TABLE chat_session_model_usage ADD COLUMN provider_cost_usd REAL');
  }
  const insertIncident = database.prepare(`INSERT INTO chat_incidents
    (id, owner_id, project_id, employee_id, session_id, task_id, model, effort, severity, summary, recorded_at)
    VALUES (@id, @ownerId, @projectId, @employeeId, @sessionId, @taskId, @model, @effort, @severity, @summary, @recordedAt)
    ON CONFLICT(owner_id, employee_id, session_id, id) DO NOTHING`);
  const incidentList = database.prepare(`SELECT id, employee_id AS employeeId, session_id AS sessionId,
    task_id AS taskId, model, severity, summary, recorded_at AS recordedAt FROM chat_incidents
    WHERE owner_id = @ownerId AND project_id = @projectId ORDER BY recorded_at DESC, id DESC LIMIT 200`);
  const insertTeamIncident = database.prepare(`INSERT INTO team_incidents
    (team_id, project_id, id, source, source_key, severity, summary, reporter_owner_id, reporter_device_id,
      reporter_employee_id, reporter_session_id, reporter_task_id, model, effort, cause_task_id, pipeline_run_id,
      recorded_at, updated_at)
    VALUES (@teamId, @projectId, @id, @source, @sourceKey, @severity, @summary, @ownerId, @deviceId,
      @employeeId, @sessionId, @taskId, @model, @effort, @causeTaskId, @pipelineRunId, @recordedAt, @recordedAt)
    ON CONFLICT(team_id, project_id, source, source_key) DO NOTHING`);
  const teamIncidentBySource = database.prepare(`SELECT id FROM team_incidents
    WHERE team_id = @teamId AND project_id = @projectId AND source = @source AND source_key = @sourceKey`);
  const recordTeamIncident = runTransaction(input => {
    const { teamId, projectId, source, sourceKey } = input;
    insertTeamIncident.run(input);
    return teamIncidentBySource.get({ teamId, projectId, source, sourceKey }).id;
  });
  const teamIncidentList = database.prepare(`SELECT id, reporter_device_id AS deviceId, reporter_employee_id AS employeeId,
    reporter_session_id AS sessionId, reporter_task_id AS taskId, model, severity, summary, status, source,
    cause_task_id AS causeTaskId, pipeline_run_id AS pipelineRunId, recorded_at AS recordedAt, updated_at AS updatedAt
    FROM team_incidents WHERE team_id = @teamId AND project_id = @projectId ORDER BY recorded_at DESC, id DESC LIMIT 200`);
  const incidentCounts = database.prepare(`SELECT employeeId, model, effort, severity, COUNT(*) AS count FROM (
    SELECT employee_id AS employeeId, model, effort, severity
    FROM chat_incidents WHERE owner_id = @ownerId AND length(project_id) > 0 AND recorded_at >= @since
    UNION ALL
    SELECT reporter_employee_id AS employeeId, model, effort, severity
    FROM team_incidents WHERE source = 'chat' AND reporter_owner_id = @ownerId AND recorded_at >= @since
  ) GROUP BY employeeId, model, effort, severity`);
  const failedTurnScopes = database.prepare(`SELECT state.employee_id AS employeeId, state.session_id AS sessionId
    FROM json_each(?) AS scope JOIN chat_session_lifecycle AS state
      ON state.employee_id = json_extract(scope.value, '$.employeeId')
      AND state.session_id = json_extract(scope.value, '$.sessionId')
    WHERE state.state = 'failed'`);
  const get = database.prepare('SELECT * FROM chat_session_lifecycle WHERE employee_id = ? AND session_id = ?');
  const workStates = new Set(['unfinished', 'user_paused', 'cancelled', 'completed', 'waiting', 'review']);
  const upsertWork = database.prepare(`INSERT INTO chat_work_state VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(employee_id, session_id) DO UPDATE SET
      work_state = CASE WHEN ? THEN COALESCE(chat_work_state.work_state, excluded.work_state)
        ELSE COALESCE(excluded.work_state, chat_work_state.work_state) END,
      open_todo_count = CASE WHEN ? THEN COALESCE(chat_work_state.open_todo_count, excluded.open_todo_count)
        ELSE COALESCE(excluded.open_todo_count, chat_work_state.open_todo_count) END,
      activity_at = MAX(chat_work_state.activity_at, excluded.activity_at)
    WHERE NOT ? OR (chat_work_state.work_state IS NULL AND excluded.work_state IS NOT NULL)
      OR (chat_work_state.open_todo_count IS NULL AND excluded.open_todo_count IS NOT NULL)`);
  const beginWorkTodoWrite = database.prepare(`INSERT INTO chat_work_todo_writes VALUES (?, ?, ?)
    ON CONFLICT(employee_id, session_id) DO UPDATE SET write_id = excluded.write_id`);
  const finishWorkTodoWrite = database.prepare(`DELETE FROM chat_work_todo_writes
    WHERE employee_id = ? AND session_id = ? AND write_id = ?`);
  const pendingWorkTodoWrites = database.prepare(`SELECT employee_id AS employeeId, session_id AS sessionId, write_id AS writeId
    FROM chat_work_todo_writes WHERE employee_id = ? AND session_id > ? ORDER BY session_id LIMIT ?`);
  const commitWorkTodoWrite = runTransaction((employeeId, sessionId, writeId, count, activityAt) => {
    if (!finishWorkTodoWrite.run(employeeId, sessionId, writeId).changes) return false;
    upsertWork.run(employeeId, sessionId, null, count, activityAt, 0, 0, 0);
    return true;
  });
  const listStoppedWork = database.prepare(`SELECT work.session_id AS sessionId,
      work.open_todo_count AS openTodoCount, work.activity_at AS activityAt
    FROM chat_work_state AS work
    WHERE work.employee_id = ? AND (work.activity_at, work.session_id) < (?, ?)
      AND work.work_state = 'unfinished' AND work.open_todo_count > 0
      AND NOT EXISTS (SELECT 1 FROM chat_work_todo_writes AS pending
        WHERE pending.employee_id = work.employee_id AND pending.session_id = work.session_id)
      AND NOT EXISTS (SELECT 1 FROM chat_session_lifecycle AS turn
        WHERE turn.employee_id = work.employee_id AND turn.session_id = work.session_id
          AND turn.state IN ('running', 'awaiting_input'))
    ORDER BY work.activity_at DESC, work.session_id DESC LIMIT ?`);
  // Tier is determined per request, before adding tokens across a session.
  // Keep actual charges separate from requests needing a rate estimate.
  const usageGroups = 'model, longContext, (provider_cost_usd IS NULL)';
  const modelUsageColumns = `model,
    CASE WHEN model IN ('grok-4.5','grok-4.6','grok-4.7') AND input_tokens > 200000
      THEN 1 ELSE 0 END AS longContext, SUM(input_tokens) AS inputTokens, SUM(output_tokens) AS outputTokens,
    SUM(cached_input_tokens) AS cachedInputTokens,
    CASE WHEN COUNT(provider_cost_usd) = COUNT(*) THEN SUM(provider_cost_usd) END AS providerCostUsd`;
  const modelUsageBySession = database.prepare(`SELECT ${modelUsageColumns} FROM chat_session_model_usage
    WHERE employee_id = ? AND session_id = ? GROUP BY ${usageGroups}`);
  const putModelUsageSql = `INSERT OR IGNORE INTO chat_session_model_usage
    (employee_id, session_id, thread_id, turn_id, cumulative_tokens, run_id, model,
     input_tokens, output_tokens, cached_input_tokens, provider_cost_usd)
    VALUES (@employeeId, @sessionId, @threadId, @turnId, @cumulativeTokens,
      (SELECT id FROM task_runtime_runs WHERE session_id = @sessionId AND state IN ('starting', 'running')
       ORDER BY started_at DESC, id DESC LIMIT 1),
      @model, @inputTokens, @outputTokens, @cachedInputTokens, @providerCostUsd)`;
  let putModelUsage;
  let modelUsageByTasks;
  let cardFactsByTasks;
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
  // Which tool and action each execution was; names only, never arguments.
  const toolName = value => typeof value === 'string' && /^[\w.:-]{1,80}$/.test(value) ? value : null;
  let putToolUsage;
  const recordToolName = (employeeId, sessionId, executionId, tool, action, failed) => {
    putToolUsage ??= database.prepare(`INSERT INTO chat_session_tool_usage
      (employee_id, session_id, execution_id, tool, action, failed) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(employee_id, session_id, execution_id) DO UPDATE SET
        action = COALESCE(excluded.action, chat_session_tool_usage.action),
        failed = MAX(chat_session_tool_usage.failed, excluded.failed)`);
    putToolUsage.run(employeeId, sessionId, executionId, tool, action, failed ? 1 : 0);
  };
  const recordToolUsage = runTransaction(({ employeeId, sessionId, executionId, kind, tool, action }) => {
    if (toolName(tool) && (kind === 'toolCall' || kind === 'toolFailure'))
      recordToolName(employeeId, sessionId, executionId, toolName(tool), toolName(action), kind === 'toolFailure');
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
  const benchmarkEventKinds = new Set(['stoppedOpenTodos']);
  // Sessions active since @since, with every counter they recorded. Events carry no time,
  // so a session's whole recorded history counts once it is active in the window.
  const benchmarkSessions = `SELECT employee_id, session_id FROM chat_session_lifecycle WHERE updated_at >= @since`;
  let benchmarkQueries;
  let benchmarkTaskFacts;
  const evaluationProjection = database.prepare(`SELECT chunks FROM chat_session_evaluation_projection
    WHERE employee_id = @employeeId AND session_id = @sessionId AND version = @version`);
  const putEvaluationProjection = database.prepare(`INSERT INTO chat_session_evaluation_projection
    (employee_id, session_id, version, updated_at, chunks)
    VALUES (@employeeId, @sessionId, @version, @updatedAt, @chunks)
    ON CONFLICT(employee_id, session_id) DO UPDATE SET
      version = excluded.version, updated_at = excluded.updated_at, chunks = excluded.chunks
    WHERE excluded.version >= version AND excluded.updated_at >= updated_at`);
  const pruneEvaluationProjections = database.prepare(`DELETE FROM chat_session_evaluation_projection
    WHERE updated_at < ?`);
  let nextProjectionPrune = 0;
  const readBenchmarkRows = input => {
    const since = Number(input?.since);
    if (!Number.isSafeInteger(since) || since < 0) throw new Error('Benchmark rows require a since timestamp');
    // Drive every join from the few active chats through each counter's primary key
    // (CROSS JOIN keeps that order). Left to the planner, each query walked its whole
    // counter table (1.5 million turn rows on Mike) inside one storage call: 9-34 s
    // every refresh, during which chat list and task board reads waited behind it.
    benchmarkQueries ??= {
      events: database.prepare(`SELECT events.employee_id AS employeeId, events.session_id AS sessionId,
        events.kind AS kind, COUNT(*) AS count FROM (${benchmarkSessions}) AS active
        CROSS JOIN chat_session_usage_events AS events USING (employee_id, session_id)
        GROUP BY events.employee_id, events.session_id, events.kind`),
      usage: database.prepare(`SELECT usage.employee_id AS employeeId, usage.session_id AS sessionId, ${modelUsageColumns}
        FROM (${benchmarkSessions}) AS active CROSS JOIN chat_session_model_usage AS usage USING (employee_id, session_id)
        GROUP BY usage.employee_id, usage.session_id, ${usageGroups}`),
      time: database.prepare(`SELECT turns.employee_id AS employeeId, turns.session_id AS sessionId,
        COUNT(*) AS timedTurns, SUM(MAX(0, turns.ended_at - turns.started_at - turns.waiting_ms)) AS workingMs,
        -- A reply that takes longer than an hour means nobody was there; count at most an hour of waiting per turn.
        SUM(MIN(turns.waiting_ms, 3600000)) AS waitingMs FROM (${benchmarkSessions}) AS active
        CROSS JOIN chat_session_turn_time AS turns USING (employee_id, session_id)
        WHERE turns.ended_at IS NOT NULL GROUP BY turns.employee_id, turns.session_id`),
      turnWindows: database.prepare(`SELECT turns.employee_id AS employeeId, turns.session_id AS sessionId,
        turns.turn_id AS turnId, turns.started_at AS startedAt, turns.ended_at AS endedAt, turns.state
        FROM (${benchmarkSessions}) AS active CROSS JOIN chat_session_turn_time AS turns USING (employee_id, session_id)
        WHERE turns.ended_at >= @since AND turns.turn_id NOT LIKE 'backfill:%'
        ORDER BY turns.started_at`),
      questionEvents: database.prepare(`SELECT events.employee_id AS employeeId, events.session_id AS sessionId,
        events.turn_id AS turnId, events.event_id AS itemId
        FROM (${benchmarkSessions}) AS active CROSS JOIN chat_session_usage_events AS events USING (employee_id, session_id)
        WHERE events.kind = 'question'`),
      stuck: database.prepare(`SELECT runs.session_id AS sessionId, COUNT(*) AS count FROM task_runtime_runs AS runs
        WHERE runs.session_id IN (SELECT session_id FROM (${benchmarkSessions})) AND (runs.state = 'failed' OR EXISTS (
          SELECT 1 FROM task_runtime_events AS events WHERE events.run_id = runs.id AND events.type IN
            ('run.failed', 'run.initial_persistence_failed', 'run.recovered', 'run.provider_restart_requested')))
        GROUP BY runs.session_id`),
      tools: database.prepare(`SELECT tools.employee_id AS employeeId, tools.session_id AS sessionId, tools.tool AS tool,
        tools.action AS action, COUNT(*) AS calls, SUM(tools.failed) AS failures FROM (${benchmarkSessions}) AS active
        CROSS JOIN chat_session_tool_usage AS tools USING (employee_id, session_id)
        GROUP BY tools.employee_id, tools.session_id, tools.tool, tools.action`),
      // Same chats as the joins above, named the way the reader expects (employeeId, sessionId).
      sessions: database.prepare(`SELECT employee_id AS employeeId, session_id AS sessionId, updated_at AS updatedAt
        FROM chat_session_lifecycle WHERE updated_at >= @since`),
    };
    const scope = { since };
    return {
      sessions: benchmarkQueries.sessions.all(scope),
      events: benchmarkQueries.events.all(scope),
      usage: benchmarkQueries.usage.all(scope),
      time: benchmarkQueries.time.all(scope),
      turnWindows: benchmarkQueries.turnWindows.all(scope),
      questionEvents: benchmarkQueries.questionEvents.all(scope),
      stuck: benchmarkQueries.stuck.all(scope),
      tools: benchmarkQueries.tools.all(scope),
    };
  };
  // History rebuilt from timelines for counters that predate the live ones. Rows that end at or
  // after this computer's first live turn are dropped so nothing is counted twice.
  const benchmarkBackfill = input => {
    const version = Number(input?.version);
    if (!Number.isSafeInteger(version) || version < 1) throw new Error('Benchmark backfill requires a version');
    const done = () => Boolean(database.prepare('SELECT 1 FROM chat_session_benchmark_backfill WHERE version = ?').get(version));
    if (done() || (!input.turns && !input.quits && !input.tools && !input.final)) return { done: done() };
    const cutoff = database.prepare(`SELECT MIN(started_at) AS at FROM chat_session_turn_time WHERE turn_id NOT LIKE 'backfill:%'`).get()?.at
      ?? Number.MAX_SAFE_INTEGER;
    const valid = value => typeof value === 'string' && value.length > 0 && value.length < 300;
    const number = value => Number.isSafeInteger(value) && value >= 0;
    const putTurn = database.prepare(`INSERT OR IGNORE INTO chat_session_turn_time
      (employee_id, session_id, turn_id, started_at, ended_at, state, waiting_ms) VALUES (?, ?, ?, ?, ?, 'completed', ?)`);
    const putQuit = database.prepare(`INSERT OR IGNORE INTO chat_session_usage_events
      (employee_id, session_id, turn_id, kind, event_id) VALUES (?, ?, 'backfill', 'stoppedOpenTodos', ?)`);
    runTransaction(() => {
      for (const turn of Array.isArray(input.turns) ? input.turns.slice(0, 20000) : []) {
        if (!valid(turn?.employeeId) || !valid(turn.sessionId) || !number(turn.startedAt) || !number(turn.endedAt) ||
            !number(turn.waitingMs) || turn.endedAt < turn.startedAt || turn.endedAt >= cutoff) continue;
        putTurn.run(turn.employeeId, turn.sessionId, `backfill:${turn.startedAt}`, turn.startedAt, turn.endedAt,
          Math.min(turn.waitingMs, turn.endedAt - turn.startedAt));
      }
      for (const quit of Array.isArray(input.quits) ? input.quits.slice(0, 20000) : []) {
        if (!valid(quit?.employeeId) || !valid(quit.sessionId) || !valid(quit.eventId) || !number(quit.at) || quit.at >= cutoff) continue;
        putQuit.run(quit.employeeId, quit.sessionId, quit.eventId);
      }
      for (const call of Array.isArray(input.tools) ? input.tools.slice(0, 50000) : []) {
        if (!valid(call?.employeeId) || !valid(call.sessionId) || !valid(call.executionId) || !toolName(call.tool)) continue;
        recordToolName(call.employeeId, call.sessionId, call.executionId, toolName(call.tool), toolName(call.action), call.failed === true);
      }
      if (input.final === true) database.prepare('INSERT OR IGNORE INTO chat_session_benchmark_backfill (version, completed_at) VALUES (?, ?)')
        .run(version, Date.now());
    })();
    return { done: done() };
  };
  return function sessionLifecycle(action, input) {
    if (action === 'session.lifecycle.failedTurnScopes') {
      if (!Array.isArray(input.scopes)) throw Error('Chat scopes are required');
      return failedTurnScopes.all(JSON.stringify(input.scopes));
    }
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
    if (action === 'session.lifecycle.taskListModelUsage' || action === 'session.lifecycle.taskModelUsage') {
      // Drive the chat branch from the selected tasks through the usage primary key.
      // Left to the planner, it walked every run-less usage row via the run_id index
      // and rescanned the JSON selection for each: 26.7 s for 1,065 tasks on Agle.
      modelUsageByTasks ??= database.prepare(`WITH selected AS MATERIALIZED (
        SELECT json_extract(value, '$.taskId') AS task_id,
          json_extract(value, '$.employeeId') AS employee_id,
          json_extract(value, '$.sessionId') AS session_id FROM json_each(?)
      ), task_usage AS (
        SELECT selected.task_id, usage.* FROM selected
          JOIN task_runtime_runs AS runs ON runs.task_id = selected.task_id
          JOIN chat_session_model_usage AS usage ON usage.run_id = runs.id
        UNION ALL
        SELECT selected.task_id, usage.* FROM selected
          CROSS JOIN chat_session_model_usage AS usage
            ON usage.employee_id = selected.employee_id AND usage.session_id = selected.session_id
          WHERE +usage.run_id IS NULL
      ) SELECT task_id AS taskId, ${modelUsageColumns} FROM task_usage GROUP BY task_id, ${usageGroups}`);
      return modelUsageByTasks.all(JSON.stringify(action === 'session.lifecycle.taskModelUsage'
        ? [{ taskId: input.taskId, ...input.chat }] : input.tasks));
    }
    if (action === 'session.lifecycle.taskListCardFacts') {
      const hasIncident = severity => `(
        EXISTS(SELECT 1 FROM chat_incidents WHERE task_id = selected.task_id AND severity = '${severity}' AND owner_id = @ownerId) OR
        EXISTS(SELECT 1 FROM team_incidents WHERE reporter_task_id = selected.task_id AND severity = '${severity}'
          AND (team_id, project_id) IN (SELECT team_id, project_id FROM visible_projects)) OR
        EXISTS(SELECT 1 FROM team_incidents WHERE cause_task_id = selected.task_id AND severity = '${severity}'
          AND (team_id, project_id) IN (SELECT team_id, project_id FROM visible_projects))
      )`;
      cardFactsByTasks ??= database.prepare(`WITH visible_projects AS (
          SELECT json_extract(value, '$.teamId') AS team_id, json_extract(value, '$.projectId') AS project_id
          FROM json_each(@projects)
        ), selected AS (
          SELECT json_extract(value, '$.taskId') AS task_id,
            json_extract(value, '$.employeeId') AS employee_id,
            json_extract(value, '$.sessionId') AS session_id FROM json_each(@tasks)
        ) SELECT selected.task_id AS taskId,
        (SELECT SUM(duration) FROM (
          SELECT runs.finished_at - runs.started_at AS duration FROM task_runtime_runs AS runs
          WHERE runs.task_id = selected.task_id AND runs.finished_at >= runs.started_at
          UNION ALL
          SELECT MAX(0, turns.ended_at - turns.started_at - turns.waiting_ms) AS duration
          FROM chat_session_turn_time AS turns
          WHERE turns.employee_id = selected.employee_id AND turns.session_id = selected.session_id
            AND turns.ended_at >= turns.started_at
            AND NOT EXISTS (SELECT 1 FROM task_runtime_runs AS runs
              WHERE runs.session_id = turns.session_id AND runs.started_at < turns.ended_at
                AND (runs.finished_at > turns.started_at OR
                  (runs.finished_at IS NULL AND runs.state IN ('starting', 'running'))))
        )) AS runDurationMs,
        ${hasIncident('high')} AS highSeverity, ${hasIncident('low')} AS lowSeverity,
        CASE WHEN json_extract(task.value, '$.status') = 'completed' AND json_extract(task.value, '$.resolution') = 'completed' THEN
          CASE json_extract(task.value, '$.resolutionNote')
            WHEN 'Accepted after human review. Rating: good job.' THEN 'good'
            WHEN 'Accepted after human review. Rating: could be better.' THEN 'poor' END
        END AS reviewRating
        FROM selected LEFT JOIN storage_entries AS task
          ON task.namespace = 'tasks' AND task.key = 'task:' || selected.task_id AND task.deleted = 0`);
      return cardFactsByTasks.all({ tasks: JSON.stringify(input.tasks), ownerId: input.scope?.ownerId ?? null,
        projects: JSON.stringify(input.scope?.projects ?? []) });
    }
    if (action === 'session.lifecycle.runModelUsage') {
      modelUsageByRun ??= database.prepare(`SELECT ${modelUsageColumns} FROM chat_session_model_usage
        WHERE run_id = ? GROUP BY ${usageGroups}`);
      return modelUsageByRun.all(input.runId);
    }
    if (action === 'session.lifecycle.benchmarkRows') return readBenchmarkRows(input);
    if (action === 'session.lifecycle.evaluationProjection') {
      return evaluationProjection.get(input)?.chunks ?? null;
    }
    if (action === 'session.lifecycle.putEvaluationProjection') {
      const now = Date.now();
      if (now >= nextProjectionPrune) {
        pruneEvaluationProjections.run(now - 14 * 86_400_000);
        nextProjectionPrune = now + 86_400_000;
      }
      putEvaluationProjection.run(input);
      return null;
    }
    if (action === 'session.lifecycle.recordIncident') { insertIncident.run(input); return input.id; }
    if (action === 'session.lifecycle.recordTeamIncident') return recordTeamIncident(input);
    if (action === 'session.lifecycle.listTeamIncidents') return teamIncidentList.all(input);
    if (action === 'session.lifecycle.listIncidents') return incidentList.all(input);
    if (action === 'session.lifecycle.incidentCounts') return incidentCounts.all(input);
    if (action === 'session.lifecycle.benchmarkBackfill') return benchmarkBackfill(input);
    if (action === 'session.lifecycle.benchmarkTasks') {
      // Status and review rating of the tasks benchmark chats link to; never other task text.
      const taskIds = Array.isArray(input?.taskIds) ? input.taskIds.filter(id => typeof id === 'string' && id && id.length < 200).slice(0, 20000) : [];
      if (!taskIds.length) return [];
      benchmarkTaskFacts ??= database.prepare(`SELECT substr(key, 6) AS id, json_extract(value, '$.status') AS status,
        json_extract(value, '$.resolution') AS resolution, COALESCE(json_extract(value, '$.isSystemTask'), 0) AS system,
        instr(COALESCE(json_extract(value, '$.resolutionNote'), ''), 'Rating: good job.') > 0 AS good,
        instr(COALESCE(json_extract(value, '$.resolutionNote'), ''), 'Rating: could be better.') > 0 AS bad
        FROM storage_entries WHERE namespace = 'tasks' AND deleted = 0
          AND key IN (SELECT 'task:' || value FROM json_each(?))`);
      return benchmarkTaskFacts.all(JSON.stringify(taskIds));
    }
    const { employeeId, sessionId } = input;
    if (action === 'session.lifecycle.pendingWorkTodoWrites') {
      const { afterSessionId = '', limit = 100 } = input;
      if (typeof employeeId !== 'string' || !employeeId || typeof afterSessionId !== 'string' ||
          !Number.isSafeInteger(limit) || limit < 1 || limit > 250)
        throw new Error('Invalid todo write recovery scope or cursor');
      return pendingWorkTodoWrites.all(employeeId, afterSessionId, limit);
    }
    if (action === 'session.lifecycle.beginWorkTodoWrite' || action === 'session.lifecycle.commitWorkTodoWrite') {
      const { writeId, openTodoCount, activityAt } = input;
      if (typeof employeeId !== 'string' || !employeeId || typeof sessionId !== 'string' || !sessionId ||
          typeof writeId !== 'string' || !writeId)
        throw new Error('Todo write requires an employee, chat, and write identity');
      if (action === 'session.lifecycle.beginWorkTodoWrite') {
        beginWorkTodoWrite.run(employeeId, sessionId, writeId);
        return true;
      }
      if (!Number.isSafeInteger(openTodoCount) || openTodoCount < 0 ||
          !Number.isSafeInteger(activityAt) || activityAt < 0 || activityAt >= Number.MAX_SAFE_INTEGER)
        throw new Error('Invalid todo write count or activity');
      return commitWorkTodoWrite(employeeId, sessionId, writeId, openTodoCount, activityAt);
    }
    if (action === 'session.lifecycle.listStoppedWork') {
      const { beforeActivityAt = Number.MAX_SAFE_INTEGER, beforeSessionId = '', limit = 100 } = input;
      if (typeof employeeId !== 'string' || !employeeId || !Number.isSafeInteger(beforeActivityAt) ||
          typeof beforeSessionId !== 'string' || !Number.isSafeInteger(limit) || limit < 1 || limit > 250)
        throw new Error('Invalid stopped work scope or cursor');
      return listStoppedWork.all(employeeId, beforeActivityAt, beforeSessionId, limit);
    }
    if (action === 'session.lifecycle.putWorkState') {
      const { workState = null, openTodoCount = null, activityAt, backfill = false } = input;
      if (typeof employeeId !== 'string' || !employeeId || typeof sessionId !== 'string' || !sessionId ||
          !Number.isSafeInteger(activityAt) || activityAt < 0 || activityAt >= Number.MAX_SAFE_INTEGER ||
          typeof backfill !== 'boolean' || (workState === null && openTodoCount === null) ||
          (workState !== null && !workStates.has(workState)) ||
          (openTodoCount !== null && (!Number.isSafeInteger(openTodoCount) || openTodoCount < 0)))
        throw new Error('Invalid chat work state');
      const seed = Number(backfill);
      return upsertWork.run(employeeId, sessionId, workState, openTodoCount, activityAt, seed, seed, seed).changes > 0;
    }
    if (typeof employeeId !== 'string' || !employeeId || typeof sessionId !== 'string' || !sessionId)
      throw new Error('Session lifecycle requires its original employee and chat');
    if (action === 'session.lifecycle.usageEvent') {
      // Durable counters raised outside the turn callbacks, such as the model ending an
      // ordinary turn while its todos are still open.
      if (!benchmarkEventKinds.has(input.kind) || typeof input.eventId !== 'string' || !input.eventId)
        throw new Error('Usage event requires a known kind and a stable event ID');
      const current = get.get(employeeId, sessionId);
      recordUsageEvent(employeeId, sessionId, current?.turn_id ?? '', input.kind, input.eventId);
      return true;
    }
    if (action === 'session.lifecycle.get') return get.get(employeeId, sessionId) ?? null;
    if (action === 'session.lifecycle.toolUsage') {
      if (typeof input.executionId !== 'string' || !input.executionId || !toolUsageKinds.has(input.kind))
        throw new Error('Tool usage requires a stable execution ID and kind');
      return recordToolUsage(input);
    }
    if (action === 'session.lifecycle.sessionModelUsage') return modelUsageBySession.all(employeeId, sessionId);
    if (action === 'session.lifecycle.recoverModelUsage') {
      return runTransaction(() => insertRecoveredUsage(database, input))();
    }
    if (action === 'session.lifecycle.modelUsage') {
      putModelUsage ??= database.prepare(putModelUsageSql);
      return putModelUsage.run({ ...input, providerCostUsd: input.providerCostUsd ?? null }).changes > 0;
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
        database.prepare(`INSERT OR IGNORE INTO chat_session_turn_time (employee_id, session_id, turn_id, started_at)
          VALUES (?, ?, ?, ?)`).run(employeeId, sessionId, input.turnId, now);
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
        if (waiting) database.prepare(`UPDATE chat_session_turn_time SET waiting_since = COALESCE(waiting_since, ?)
          WHERE employee_id=? AND session_id=? AND turn_id=? AND ended_at IS NULL`).run(now, employeeId, sessionId, input.turnId);
        else database.prepare(`UPDATE chat_session_turn_time SET waiting_ms = waiting_ms + MAX(0, ? - waiting_since),
          waiting_since = NULL WHERE employee_id=? AND session_id=? AND turn_id=? AND waiting_since IS NOT NULL`)
          .run(now, employeeId, sessionId, input.turnId);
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
      upsertWork.run(employeeId, sessionId, null, null, now, 0, 0, 0);
      if (input.state === 'failed') recordUsageEvent(employeeId, sessionId, previous.turn_id, 'failedTurn', '');
      if (input.state === 'stopped' && ['running', 'awaiting_input'].includes(previous.state))
        recordUsageEvent(employeeId, sessionId, previous.turn_id, 'stoppedTurn', '');
      database.prepare(`UPDATE chat_session_turn_time SET ended_at = ?, state = ?,
        waiting_ms = waiting_ms + CASE WHEN waiting_since IS NULL THEN 0 ELSE MAX(0, ? - waiting_since) END,
        waiting_since = NULL WHERE employee_id=? AND session_id=? AND turn_id=? AND ended_at IS NULL`)
        .run(now, input.state, now, employeeId, sessionId, previous.turn_id);
      database.prepare('DELETE FROM chat_session_input_waits WHERE employee_id=? AND session_id=? AND turn_id=?')
        .run(employeeId, sessionId, previous.turn_id);
      return true;
    })();
  };
};

module.exports.insertRecoveredUsage = insertRecoveredUsage;
