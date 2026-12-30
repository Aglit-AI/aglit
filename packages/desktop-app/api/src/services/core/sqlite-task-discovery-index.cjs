'use strict';

const { createHash } = require('node:crypto');

// Device-local facts. A completed run, a reply and a review are not task
// completions. Keep the first terminal success across reopen and redelivery.
// Older records have no trustworthy completion clock. Never infer one from
// updated_at. The coverage timestamp lets callers flag a partial window.
function installSwarm(db, valid) {
  // Both milestones use the original task ID. Repeated reviews, approval
  // loops and duplicate updates cannot inflate either series.
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_swarm_epoch_v1(id INTEGER PRIMARY KEY CHECK(id=1), started INTEGER NOT NULL);
    INSERT OR IGNORE INTO task_swarm_epoch_v1 VALUES(1, ${Date.now()});
    CREATE TABLE IF NOT EXISTS task_swarm_completed_v1(
      task_id TEXT PRIMARY KEY, employee_id TEXT NOT NULL, at_ms INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS task_swarm_clock_v1 ON task_swarm_completed_v1(employee_id,at_ms,task_id);
    CREATE TABLE IF NOT EXISTS task_swarm_reviews_v1(
      task_id TEXT PRIMARY KEY, employee_id TEXT NOT NULL, at_ms INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS task_swarm_review_clock_v1 ON task_swarm_reviews_v1(employee_id,at_ms,task_id);
  `);
  for (const [table,trigger,cleanup,status] of [
    ['task_swarm_completed_v1','task_swarm_finish_v1','task_swarm_delete_v1','completed'],
    ['task_swarm_reviews_v1','task_swarm_review_v1','task_swarm_review_delete_v1','ready_for_review'],
  ]) {
    const resolution = status==='completed'
      ? "AND COALESCE(json_extract(NEW.value,'$.resolution'),'completed')='completed'" : '';
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS ${trigger} AFTER UPDATE OF value,deleted ON storage_entries
        WHEN NEW.namespace='tasks' AND OLD.deleted=0 AND OLD.key=NEW.key
          AND json_valid(OLD.value) AND json_extract(OLD.value,'$.status') IS NOT '${status}'
          AND ${valid('NEW')} AND json_extract(NEW.value,'$.status')='${status}'
          AND COALESCE(json_extract(NEW.value,'$.kind'),'task')='task' ${resolution}
        BEGIN
          INSERT INTO ${table}(task_id,employee_id,at_ms)
          VALUES(substr(NEW.key,6),COALESCE(json_extract(NEW.value,'$.sequence.tool.config.employeeId'),''),NEW.updated_at)
          ON CONFLICT(task_id) DO NOTHING;
        END;
      CREATE TRIGGER IF NOT EXISTS ${cleanup} AFTER DELETE ON storage_entries
        WHEN OLD.namespace='tasks' AND OLD.key LIKE 'task:%'
        BEGIN DELETE FROM ${table} WHERE task_id=substr(OLD.key,6); END;
    `);
  }
}

function swarmPage(db, employeeId, q, limit, groupRows, groupValue) {
  const end = q.swarm_until, minutes = q.swarm_minutes ?? 60;
  if (!Number.isSafeInteger(end) || end < 1 || end > 8640000000000000 ||
      !Number.isInteger(minutes) || minutes < 1 || minutes > 10080 ||
      Object.keys(q).some(k => q[k] !== undefined && ![
        'limit','swarm_until','swarm_minutes','teamConcurrencyId','employeeConcurrencyId'
      ].includes(k))) throw Error('Invalid swarm window or filters');
  const windows = [...new Set([1,10,60,minutes])].sort((a,b)=>a-b);
  const start = end - 60000*Math.max(...windows);
  const scope = ['t.employee_id=?',"t.kind='task'"], params = [employeeId];
  for (const field of ['teamConcurrencyId','employeeConcurrencyId']) {
    if (!q[field]) continue;
    scope.push(`EXISTS(SELECT 1 FROM storage_entries s WHERE s.namespace='tasks' AND
      s.key='task:'||t.id AND s.deleted=0 AND json_extract(s.value,'$.${field}')=?)`);
    params.push(q[field]);
  }
  // Every leg seeks by time. Runtime events already have a unique idempotency
  // key and an index on (type,created_at,sequence). No transcripts or task
  // payloads leave SQLite. Recheck current ownership, group and visibility.
  const facts = `WITH facts AS (
    SELECT t.id,t.ticket,c.at_ms AS at_ms,0 AS seq,'completed' AS kind
    FROM task_swarm_completed_v1 c CROSS JOIN task_discovery_index_v3 t ON t.id=c.task_id
    WHERE c.employee_id=? AND c.at_ms>? AND c.at_ms<=? AND ${scope.join(' AND ')}
    UNION ALL
    SELECT t.id,t.ticket,c.at_ms,0,'submitted_for_review'
    FROM task_swarm_reviews_v1 c CROSS JOIN task_discovery_index_v3 t ON t.id=c.task_id
    WHERE c.employee_id=? AND c.at_ms>? AND c.at_ms<=? AND ${scope.join(' AND ')}
    UNION ALL
    SELECT t.id,t.ticket,e.created_at,e.sequence,
      CASE e.type
        WHEN 'run.paused_for_input' THEN CASE json_extract(e.payload,'$.terminalReason')
          WHEN 'request_clarification' THEN 'clarification_requested' ELSE 'reply_pause' END
        WHEN 'task.follow_up' THEN CASE json_extract(e.payload,'$.delivery')
          WHEN 'question_answered' THEN 'question_answered'
          WHEN 'question_released' THEN 'question_released'
          WHEN 'queued_for_capacity' THEN 'follow_up_queued' ELSE 'follow_up_sent' END
        WHEN 'run.auto_continued' THEN 'auto_continued'
        WHEN 'run.recovered' THEN 'recovered'
        WHEN 'run.failed' THEN 'failed'
        WHEN 'run.succeeded' THEN 'run_succeeded'
      END
    FROM task_runtime_events e CROSS JOIN task_runtime_runs r ON r.id=e.run_id
      CROSS JOIN task_discovery_index_v3 t ON t.id=r.task_id
    WHERE e.type IN ('run.paused_for_input','task.follow_up','run.auto_continued','run.recovered','run.failed','run.succeeded')
      AND e.created_at>? AND e.created_at<=? AND ${scope.join(' AND ')}
  )`;
  const bindings=[employeeId,start,end,...params,employeeId,start,end,...params,start,end,...params];
  const coverage = db.prepare('SELECT started FROM task_swarm_epoch_v1 WHERE id=1').get().started;
  const buckets = windows.map(m=>`SUM(at_ms > ${end-60000*m}) AS m${m}`).join(',');
  const counts=db.prepare(facts+` SELECT kind,${buckets} FROM facts GROUP BY kind`).all(...bindings);
  const interventions=db.prepare(facts+` SELECT id AS task_id,upper(ticket) AS ticket_id,at_ms,kind
    FROM facts WHERE at_ms>? AND kind IN ('clarification_requested','reply_pause','follow_up_sent',
      'follow_up_queued','question_answered','question_released')
    ORDER BY at_ms DESC, seq DESC LIMIT ?`).all(...bindings,end-minutes*60000,limit);
  const match=['employee_id=?',"kind='task'","status IN ('active','paused','ready_for_review')"];
  for(const field of ['teamConcurrencyId','employeeConcurrencyId']) if(q[field])
    match.push(`id IN (SELECT substr(key,6) FROM storage_entries WHERE ${groupRows(field)} AND ${groupValue(field)}=?)`);
  const current=db.prepare(`SELECT status,count(*) AS n FROM task_discovery_index_v3
    WHERE ${match.join(' AND ')} GROUP BY status`).all(...params);
  // Only the latest run of an active task can consume a live slot.
  // Keep expired leases and parked replies visible instead of declaring them busy.
  const activity=db.prepare(`WITH active AS (
    SELECT id FROM task_discovery_index_v3 WHERE ${match.join(' AND ')} AND status='active'
  )
  SELECT CASE WHEN r.state IN ('starting','running') AND r.owner_id IS NOT NULL
      AND r.owner_id<>'' AND r.lease_expires_at>? THEN 'live'
    WHEN r.state='waiting' THEN 'waiting'
    WHEN r.state='paused' THEN 'parked'
    ELSE 'unconfirmed' END AS bucket,count(*) AS n
  FROM active LEFT JOIN task_runtime_runs r ON r.id=(
    SELECT newest.id FROM task_runtime_runs newest WHERE newest.task_id=active.id
    ORDER BY newest.enqueued_at DESC,newest.id DESC LIMIT 1)
  GROUP BY bucket`).all(...params,Date.now());
  // A generic reply pause is not proof of an outstanding question. Require
  // a still-open request on the current turn and its exact latest run.
  const questions=db.prepare(`SELECT t.id AS task_id,upper(t.ticket) AS ticket_id,t.status,
      SUM(CASE WHEN t.status='active' THEN count(*) ELSE 0 END) OVER () AS active_count,
      SUM(CASE WHEN t.status='paused' THEN count(*) ELSE 0 END) OVER () AS paused_count,
      count(*) AS requests, l.updated_at AS observed_at
    FROM chat_session_input_waits w
    JOIN chat_session_lifecycle l USING(employee_id,session_id,turn_id)
    JOIN chat_session_usage_events u ON u.employee_id=w.employee_id AND u.session_id=w.session_id
      AND u.turn_id=w.turn_id AND u.kind='question' AND u.event_id=w.request_id
    JOIN task_runtime_runs r ON r.id=u.run_id AND r.session_id=w.session_id
    JOIN task_discovery_index_v3 t ON t.id=r.task_id
    WHERE w.employee_id=? AND l.state='awaiting_input' AND t.status IN ('active','paused')
      AND r.state IN ('starting','running','paused','waiting') AND ${scope.join(' AND ')}
      AND r.id=(SELECT newest.id FROM task_runtime_runs newest WHERE newest.task_id=t.id
        ORDER BY newest.enqueued_at DESC,newest.id DESC LIMIT 1)
    GROUP BY t.id ORDER BY t.status,l.updated_at,t.id LIMIT ?`).all(employeeId,...params,limit);
  const pending={active:questions[0]?.active_count??0,paused:questions[0]?.paused_count??0};
  return {tasks:[],has_more:false,swarm:{until:end,tracking_since:coverage,interventions,
    pending,questions:questions.map(({task_id,ticket_id,status,requests,observed_at})=>({task_id,ticket_id,status,requests,observed_at})),
    current:{...Object.fromEntries(current.map(row=>[row.status,row.n])),
      ...Object.fromEntries(activity.map(row=>[row.bucket,row.n]))},
    windows:windows.map(m=>({minutes:m,counts:Object.fromEntries(counts.map(c=>[c.kind,c['m'+m]]))}))}};
}

// A relational read projection of canonical storage_entries, not another JSON store.
// Keep this generation's projection separate so overlapping older readers retain
// their own table and triggers. Both observe the same canonical storage_entries.
module.exports = function createTaskDiscoveryIndex(database, { readOnly = false } = {}) {
  // Keep the rolling v3 read projection compatible with older writers.
  // Only grouped task rows get entries. Use the identical SQL expression
  // for lookup so SQLite can seek before applying the owner/cursor filters.
  const groupFields = ['teamConcurrencyId', 'employeeConcurrencyId'];
  const groupValue = field => `json_extract(CASE WHEN json_valid(value) THEN value END, '$.${field}')`;
  const groupRows = field => `namespace='tasks' AND deleted=0 AND key LIKE 'task:%' AND ${groupValue(field)} IS NOT NULL`;
  const columns =
    'id, employee_id, ticket, name, title, status, parent_id, kind, updated_at, chat_session_id';
  const source = ref => `
    json_extract(${ref}.value, '$.id'),
    COALESCE(json_extract(${ref}.value, '$.sequence.tool.config.employeeId'), ''),
    lower(COALESCE(json_extract(${ref}.value, '$.ticketId'), '')),
    COALESCE(json_extract(${ref}.value, '$.name'), ''),
    lower(COALESCE(json_extract(${ref}.value, '$.name'), '')),
    COALESCE(json_extract(${ref}.value, '$.status'), ''),
    COALESCE(json_extract(${ref}.value, '$.parentTaskId'), ''),
    COALESCE(json_extract(${ref}.value, '$.kind'), 'task'),
    ${ref}.updated_at,
    COALESCE(json_extract(${ref}.value, '$.chatSessionId'), '')`;
  const valid = ref => `${ref}.namespace = 'tasks' AND ${ref}.key LIKE 'task:%'
    AND ${ref}.deleted = 0 AND json_valid(${ref}.value)
    AND COALESCE(json_extract(${ref}.value, '$.delegatedExecution.role'), '') <> 'manager'
    AND json_extract(${ref}.value, '$.id') = substr(${ref}.key, 6)`;
  if (!readOnly) {
    database.exec('SAVEPOINT task_discovery_install_v3');
    try {
      database.exec(
        'CREATE TABLE IF NOT EXISTS task_discovery_schema_v3 (id INTEGER PRIMARY KEY CHECK(id = 1), version INTEGER NOT NULL)'
      );
      const installed = database
        .prepare('SELECT version FROM task_discovery_schema_v3 WHERE id = 1')
        .get();
      if (installed && ![1, 2, 3].includes(installed.version))
        throw new Error('Unsupported task discovery projection version');
      // Bump the version and migrate here when projection fields or triggers change.
      // Unversioned experimental projections are rebuilt atomically from canonical rows.
      const rebuild = !installed || installed.version < 3;
      if (rebuild)
        database.exec(`
        DROP TRIGGER IF EXISTS task_discovery_insert_v3;
        DROP TRIGGER IF EXISTS task_discovery_update_v3;
        DROP TRIGGER IF EXISTS task_discovery_delete_v3;
        DROP TABLE IF EXISTS task_discovery_index_v3;
      `);
      database.exec(`
        CREATE TABLE IF NOT EXISTS task_discovery_index_v3 (
          id TEXT PRIMARY KEY, employee_id TEXT NOT NULL,
          ticket TEXT NOT NULL, name TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL,
          parent_id TEXT NOT NULL, kind TEXT NOT NULL, updated_at INTEGER NOT NULL,
          chat_session_id TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS task_discovery_owner_cursor_v3
          ON task_discovery_index_v3(employee_id, updated_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS task_discovery_owner_status_cursor_v3
          ON task_discovery_index_v3(employee_id, status, updated_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS task_discovery_owner_ticket_v3
          ON task_discovery_index_v3(employee_id, ticket, updated_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS task_discovery_owner_title_v3
          ON task_discovery_index_v3(employee_id, title, updated_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS task_discovery_parent_v3
          ON task_discovery_index_v3(parent_id, employee_id);
        CREATE TRIGGER IF NOT EXISTS task_discovery_insert_v3 AFTER INSERT ON storage_entries
          WHEN NEW.namespace = 'tasks' AND NEW.key LIKE 'task:%'
        BEGIN
          DELETE FROM task_discovery_index_v3 WHERE id = substr(NEW.key, 6);
          INSERT INTO task_discovery_index_v3 (${columns})
            SELECT ${source('NEW')} WHERE ${valid('NEW')};
        END;
        CREATE TRIGGER IF NOT EXISTS task_discovery_update_v3 AFTER UPDATE ON storage_entries
          WHEN OLD.namespace = 'tasks' OR NEW.namespace = 'tasks'
        BEGIN
          DELETE FROM task_discovery_index_v3 WHERE id = substr(OLD.key, 6) AND OLD.key LIKE 'task:%';
          DELETE FROM task_discovery_index_v3 WHERE id = substr(NEW.key, 6) AND NEW.key LIKE 'task:%';
          INSERT INTO task_discovery_index_v3 (${columns})
            SELECT ${source('NEW')} WHERE ${valid('NEW')};
        END;
        CREATE TRIGGER IF NOT EXISTS task_discovery_delete_v3 AFTER DELETE ON storage_entries
          WHEN OLD.namespace = 'tasks' AND OLD.key LIKE 'task:%'
        BEGIN DELETE FROM task_discovery_index_v3 WHERE id = substr(OLD.key, 6); END;
      `);
      for (const field of groupFields) {
        database.exec(`CREATE INDEX IF NOT EXISTS task_group_${field}_v1
          ON storage_entries(${groupValue(field)}, substr(key,6)) WHERE ${groupRows(field)}`);
      }
      // One-time SQL backfill. Future reads and writes never rehydrate the catalogue.
      if (rebuild)
        database.exec(`
        INSERT INTO task_discovery_index_v3 (${columns})
        SELECT ${source('entry')} FROM storage_entries entry WHERE ${valid('entry')};
        INSERT INTO task_discovery_schema_v3 VALUES(1, 3)
          ON CONFLICT(id) DO UPDATE SET version=excluded.version;
      `);
      installSwarm(database, valid);
      database.exec('RELEASE task_discovery_install_v3');
    } catch (error) {
      database.exec('ROLLBACK TO task_discovery_install_v3');
      database.exec('RELEASE task_discovery_install_v3');
      throw error;
    }

  }

  const hasRuntimeRuns = Boolean(
    database
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'task_runtime_runs'")
      .get()
  );
  if (hasRuntimeRuns && !readOnly)
    database.exec(
      'CREATE INDEX IF NOT EXISTS task_runtime_discovery_latest ON task_runtime_runs(task_id, enqueued_at DESC, id DESC)'
    );
  const runColumns = hasRuntimeRuns
    ? new Set(
        database
          .prepare('PRAGMA table_info(task_runtime_runs)')
          .all()
          .map(row => row.name)
      )
    : new Set();
  const optionalRunColumns = ['owner_id', 'lease_expires_at', 'wait_reason']
    .map(name => (runColumns.has(name) ? name : `NULL AS ${name}`))
    .join(', ');
  const latestRun = hasRuntimeRuns
    ? database.prepare(
        `SELECT id, session_id, state, ${optionalRunColumns} FROM task_runtime_runs WHERE task_id = ? ORDER BY enqueued_at DESC, id DESC LIMIT 1`
      )
    : null;

  function buildQuery({
    employeeId,
    authorizedEmployeeIds = [employeeId],
    query = {},
  }) {
    if (typeof employeeId !== 'string' || !employeeId)
      throw new Error('Authenticated task owner required');
    if (
      !Array.isArray(authorizedEmployeeIds) ||
      !authorizedEmployeeIds.length ||
      authorizedEmployeeIds.length > 100 ||
      !authorizedEmployeeIds.includes(employeeId) ||
      authorizedEmployeeIds.some(id => typeof id !== 'string' || !id)
    )
      throw new Error('Authorized ancestry owners are required');
    const ancestryOwners = [...new Set(authorizedEmployeeIds)].sort();
    const allowed = new Set([
      'search',
      'status',
      'project_id',
      'limit',
      'cursor',
      'current_only',
      ...groupFields,
      'swarm_until','swarm_minutes',
      'details',
    ]);
    for (const field of ['current_only', 'details'])
      if (query[field] !== undefined && typeof query[field] !== 'boolean')
        throw new Error('Invalid task discovery view');
    if (query.details && (!query.search || query.current_only || query.cursor))
      throw new Error('Exact task details required');
    if (
      !query ||
      typeof query !== 'object' ||
      Array.isArray(query) ||
      Object.keys(query).some(key => !allowed.has(key))
    )
      throw new Error('Unknown task discovery input');
    if (
      query.status !== undefined &&
      !['draft', 'active', 'paused', 'ready_for_review', 'completed'].includes(query.status)
    )
      throw new Error('Invalid task status');
    for (const [field, max] of [
      ['search', 200],
      ['project_id', 256],
      ['teamConcurrencyId', 96], ['employeeConcurrencyId', 96],
      ['cursor', 2048],
    ]) {
      if (
        query[field] !== undefined &&
        (typeof query[field] !== 'string' || !query[field].trim() || query[field].length > max)
      )
        throw new Error('Invalid task discovery ' + field);
    }
    const requestedLimit = query.limit === undefined ? 50 : query.limit;
    if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100)
      throw new Error('Invalid task limit');
    const limit = query.details ? 1 : requestedLimit;
    const search = query.search?.trim().toLowerCase();
    const signature = createHash('sha256')
      .update(
        JSON.stringify([
          employeeId,
          ancestryOwners,
          search,
          query.status,
          query.project_id,
          query.current_only,
          query.details,
          ...groupFields.flatMap(field => query[field] ? [[field,query[field]]] : []),
        ])
      )
      .digest('hex');
    const params = [employeeId];
    const where = ['task.employee_id = ?'];
    for (const field of groupFields) {
      if (query[field] === undefined) continue;
      where.push(`task.id IN (SELECT substr(key,6) FROM storage_entries
        WHERE ${groupRows(field)} AND ${groupValue(field)} = ?)`);
      params.push(query[field]);
    }
    if (query.current_only) where.push("task.status IN ('active', 'paused')");
    if (query.status) {
      where.push('task.status = ?');
      params.push(query.status);
    }
    if (search) {
      // Ticket-shaped searches never fall through to a description/title mention.
      if (/^[a-z][a-z0-9]*-[1-9][0-9]*$/.test(search)) {
        where.push('task.ticket = ?');
        params.push(search);
      } else {
        const exact = database
          .prepare(
            `
          SELECT id FROM task_discovery_index_v3
          WHERE employee_id = ? AND id = ?`
          )
          .get(employeeId, query.search.trim());
        if (query.details && !exact)
          throw new Error('Task details require an exact ticket or canonical task ID');
        where.push(exact ? 'task.id = ?' : 'task.title = ?');
        params.push(exact ? exact.id : search);
      }
    }
    if (query.project_id) {
      // Ancestry is resolved in SQL inside the same workspace. UNION
      // terminate malformed cycles; inaccessible ancestors cannot supply a project.
      where.push(`task.id IN (
        WITH RECURSIVE descendants(id) AS (
          SELECT id FROM task_discovery_index_v3
          WHERE id = ? AND kind = 'project' AND employee_id IN (${ancestryOwners.map(() => '?').join(',')})
          UNION
          SELECT child.id FROM task_discovery_index_v3 child JOIN descendants parent ON child.parent_id = parent.id
          WHERE child.employee_id IN (${ancestryOwners.map(() => '?').join(',')})
        ) SELECT id FROM descendants
      )`);
      params.push(query.project_id, ...ancestryOwners, ...ancestryOwners);
    }
    if (query.cursor) {
      let cursor;
      try {
        cursor = JSON.parse(Buffer.from(query.cursor, 'base64url').toString());
      } catch {}
      if (
        !cursor ||
        cursor.signature !== signature ||
        !Number.isSafeInteger(cursor.updated_at) ||
        typeof cursor.id !== 'string' ||
        !cursor.id ||
        Object.keys(cursor).sort().join() !== 'id,signature,updated_at'
      )
        throw new Error('Invalid task cursor; restart with the current scope and filters');
      where.push('(task.updated_at < ? OR (task.updated_at = ? AND task.id < ?))');
      params.push(cursor.updated_at, cursor.updated_at, cursor.id);
    }
    let currentOrder = '';
    if (
      query.current_only &&
      hasRuntimeRuns &&
      runColumns.has('owner_id') &&
      runColumns.has('lease_expires_at')
    ) {
      currentOrder = `CASE WHEN EXISTS (SELECT 1 FROM task_runtime_runs live WHERE live.task_id=task.id AND live.state IN ('running','starting') AND live.owner_id IS NOT NULL AND live.owner_id<>'' AND live.lease_expires_at>? AND live.id=(SELECT newest.id FROM task_runtime_runs newest WHERE newest.task_id=task.id ORDER BY newest.enqueued_at DESC,newest.id DESC LIMIT 1)) THEN 0 ELSE 1 END, `;
      params.push(Date.now());
    }
    return {
      sql: `SELECT task.id AS task_id, upper(task.ticket) AS ticket_id, task.name, task.status,
        task.employee_id, task.parent_id, task.kind, task.updated_at, task.chat_session_id
        FROM task_discovery_index_v3 task WHERE ${where.join(' AND ')}
        ORDER BY ${currentOrder}task.updated_at DESC, task.id DESC LIMIT ?`,
      params: [...params, limit + 1],
      limit,
      signature,
    };
  }

  const query = request => {
    const built = buildQuery(request);
    if(request.query?.swarm_until !== undefined || request.query?.swarm_minutes !== undefined){
      database.exec('SAVEPOINT swarm_read');
      try {
        return swarmPage(database,request.employeeId,request.query,built.limit,groupRows,groupValue);
      } finally { database.exec('RELEASE swarm_read'); }
    }
    const rows = database.prepare(built.sql).all(...built.params);
    if (request.query?.details && rows.length > 1)
      throw new Error('Ambiguous canonical ticket; use an exact task ID');
    const page = rows.slice(0, built.limit);
    const last = page.at(-1);
    // Read both actual assignments for the authorized page, including unfiltered discovery.
    const assignments = database.prepare(`SELECT ${groupFields.map(field => groupValue(field)+' AS '+field).join(',')}
      FROM storage_entries WHERE namespace='tasks' AND key=? AND deleted=0`);
    return {
      tasks: page.map(row => {
        const run = latestRun?.get(row.task_id);
        const ids = assignments.get('task:' + row.task_id) || {};
        const liveState = run && ['running', 'starting'].includes(run.state);
        const active = Boolean(
          liveState && run.owner_id && Number(run.lease_expires_at) > Date.now()
        );
        const unavailable = !run || (liveState && !active);
        let details;
        if (request.query?.details) {
          const source = database
            .prepare(
              "SELECT value FROM storage_entries WHERE namespace='tasks' AND key=? AND deleted=0"
            )
            .get('task:' + row.task_id);
          const task = source ? JSON.parse(source.value) : null;
          if (task && task.sequence?.tool?.config?.employeeId === request.employeeId)
            details = Object.fromEntries(
              ['id', 'ticketId', 'name', 'description', 'status', 'kind', 'parentTaskId', ...groupFields]
                .filter(key => typeof task[key] === 'string')
                .map(key => [key, task[key].slice(0, 20000)])
            );
        }
        return {
          ...row,
          ...Object.fromEntries(groupFields.filter(field => typeof ids[field] === 'string').map(field => [field,ids[field]])),
          run_id: run?.id ?? null,
          run_state: unavailable ? (run ? 'unavailable' : null) : run.state,
          run_is_active: active,
          run_availability: unavailable ? 'unavailable' : 'available',
          run_reason: unavailable
            ? run
              ? 'The last active state has no current owner lease.'
              : 'No durable run is available.'
            : (run.wait_reason ?? null),
          ...(details ? { task_details: details } : {}),
          chat_session_id: run?.session_id || row.chat_session_id,
        };
      }),
      has_more: rows.length > built.limit,
      ...(rows.length > built.limit
        ? {
            next_cursor: Buffer.from(
              JSON.stringify({
                signature: built.signature,
                updated_at: last.updated_at,
                id: last.task_id,
              })
            ).toString('base64url'),
          }
        : {}),
    };
  };
  query.explain = request => {
    const built = buildQuery(request);
    return database.prepare('EXPLAIN QUERY PLAN ' + built.sql).all(...built.params);
  };
  return query;
};
