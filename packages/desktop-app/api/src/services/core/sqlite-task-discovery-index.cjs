'use strict';

const { createHash } = require('node:crypto');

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
