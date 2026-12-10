// Derived read index of authorized, reconciled task snapshots. Canonical task JSON and
// bundled definitions remain owned by FileStorageManager and TaskService respectively.
const { createHash } = require('node:crypto');

const nonEmptyString = value => typeof value === 'string' ? value.trim() || null : null;
const taskAssignee = task => nonEmptyString(task.employeeId) ??
  (Array.isArray(task.sequence?.nodes)
    ? task.sequence.nodes.map(node => nonEmptyString(node?.config?.employeeId)).find(Boolean)
    : null) ?? null;

const metricSort = (expression, join = '') => `COALESCE((SELECT ${expression}
  FROM task_runtime_runs AS runs ${join} WHERE runs.task_id = task_list_index.id), -1)`;
const usageJoin = 'JOIN chat_session_model_usage AS usage ON usage.run_id = runs.id';
const sortExpressions = new Map([
  ['updated-desc', 'updated'],
  ['updated-asc', '-updated'],
  ['title-asc', "lower(COALESCE(NULLIF(json_extract(value, '$.name'), ''), id))"],
  ['duration-desc', `COALESCE((SELECT SUM(runs.finished_at - runs.started_at) FROM task_runtime_runs AS runs
    WHERE runs.task_id = task_list_index.id AND runs.finished_at >= runs.started_at), -1)`],
  ['input-desc', metricSort('SUM(usage.input_tokens)', usageJoin)],
  ['output-desc', metricSort('SUM(usage.output_tokens)', usageJoin)],
  ['cost-desc', `COALESCE((SELECT CASE WHEN COUNT(*) = COUNT(rates.key) THEN
      SUM((model_input - MIN(model_input, model_cached)) * json_extract(rates.value, '$[0]')
        + MIN(model_input, model_cached) * json_extract(rates.value, '$[1]')
        + model_output * json_extract(rates.value, '$[2]')) / 1000000.0 END
    FROM (SELECT usage.model AS model, SUM(usage.input_tokens) AS model_input,
      SUM(usage.output_tokens) AS model_output, COALESCE(SUM(usage.cached_input_tokens), 0) AS model_cached
      FROM task_runtime_runs AS runs ${usageJoin}
      WHERE runs.task_id = task_list_index.id GROUP BY usage.model) AS totals
    LEFT JOIN json_each(?) AS rates ON rates.key = totals.model), -1)`],
]);

module.exports = function createTaskListIndex(database) {
  database.exec(`
    CREATE TEMP TABLE task_list_index (
      snapshot TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL,
      created REAL NOT NULL, updated REAL NOT NULL, activity REAL NOT NULL,
      priority INTEGER NOT NULL, status TEXT NOT NULL, search TEXT NOT NULL, assignee TEXT,
      PRIMARY KEY (snapshot, id)
    );
    CREATE INDEX task_list_created ON task_list_index(snapshot, created DESC, id DESC);
    CREATE INDEX task_list_updated ON task_list_index(snapshot, updated DESC, id DESC);
    CREATE INDEX task_list_activity ON task_list_index(snapshot, activity DESC, id DESC);
    CREATE INDEX task_list_assignee ON task_list_index(snapshot, assignee);
    CREATE INDEX task_list_actionable ON task_list_index(snapshot, priority, activity DESC, id DESC);
    CREATE INDEX task_list_actionable_created ON task_list_index(snapshot, priority, created DESC, id DESC);
    CREATE INDEX task_list_actionable_updated ON task_list_index(snapshot, priority, updated DESC, id DESC);
    CREATE TEMP TABLE task_list_tags (
      snapshot TEXT NOT NULL, tag TEXT NOT NULL, task_id TEXT NOT NULL,
      PRIMARY KEY (snapshot, tag, task_id)
    ) WITHOUT ROWID;
  `);
  const snapshots = new Map();
  const catalogueDescription = database.prepare('SELECT description FROM task_board_catalogue_v2 WHERE key = ?');
  const insert = database.prepare('INSERT INTO task_list_index VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const remove = database.prepare('DELETE FROM task_list_index WHERE snapshot = ?');
  const removeTags = database.prepare('DELETE FROM task_list_tags WHERE snapshot = ?');
  const insertTag = database.prepare('INSERT OR IGNORE INTO task_list_tags VALUES (?, ?, ?)');
  const timestamp = value => {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  const replace = (snapshot, tasks) => {
    database.exec('SAVEPOINT task_list_snapshot');
    try {
      remove.run(snapshot);
      removeTags.run(snapshot);
      for (const task of tasks) {
        const created = timestamp(task.createdAt);
        const updated = timestamp(task.updatedAt) || created;
        // Closing a task is activity, so closed work lands in the range it was closed in.
        const closed = task.status === 'completed' || task.status === 'cancelled';
        const lastRun = timestamp(task.lastRunAt) || created;
        insert.run(
          snapshot,
          task.id,
          JSON.stringify(task),
          created,
          updated,
          closed ? Math.max(lastRun, updated) : lastRun,
          task.status === 'active'
            ? 0
            : task.status === 'paused'
              ? 1
              : task.status === 'draft'
                ? 2
                : 3,
          task.status || '',
          `${task.id}\n${task.ticketId || ''}\n${task.name || ''}\n${task.description ?? catalogueDescription.get('task:' + task.id)?.description ?? ''}`.toLowerCase(),
          taskAssignee(task)
        );
        for (const tag of Array.isArray(task.categories) ? task.categories : []) {
          if (typeof tag === 'string' && tag.trim()) insertTag.run(snapshot, tag.trim(), task.id);
        }
      }
      database.exec('RELEASE task_list_snapshot');
    } catch (error) {
      database.exec('ROLLBACK TO task_list_snapshot');
      database.exec('RELEASE task_list_snapshot');
      throw error;
    }
  };
  return ({ snapshot, tasks, query = {} }) => {
    if (tasks) {
      replace(snapshot, tasks);
      snapshots.set(snapshot, true);
      while (snapshots.size > 32) {
        const oldest = snapshots.keys().next().value;
        remove.run(oldest);
        removeTags.run(oldest);
        snapshots.delete(oldest);
      }
    }
    if (!snapshots.has(snapshot)) return { missingSnapshot: true };
    snapshots.delete(snapshot);
    snapshots.set(snapshot, true);
    const field = query.dateField || 'activity';
    if (!['activity', 'created', 'updated'].includes(field))
      throw new Error('Invalid task date field');
    const where = ['snapshot = ?'];
    const params = [snapshot];
    const range = [];
    for (const [name, operator] of [
      ['rangeStart', '>='],
      ['rangeEnd', '<'],
    ]) {
      if (query[name] !== undefined) {
        const parsed = Date.parse(query[name]);
        if (!Number.isFinite(parsed)) throw new Error('Invalid task date range');
        range.push(`${field} ${operator} ?`);
        params.push(parsed);
      }
    }
    // A draft has no run activity, so an activity range would date it by creation and empty
    // the Backlog. Created and updated ranges still apply to drafts.
    if (range.length) {
      where.push(field === 'activity'
        ? `(status = 'draft' OR (${range.join(' AND ')}))`
        : range.join(' AND '));
    }
    if (
      query.rangeStart &&
      query.rangeEnd &&
      Date.parse(query.rangeStart) >= Date.parse(query.rangeEnd)
    ) {
      throw new Error('Task range end must be after range start');
    }
    if (query.status) {
      where.push('status = ?');
      params.push(query.status);
    }
    if (query.search) {
      const search = query.search.toLowerCase().trim();
      // A ticket lookup must resolve its task, not a newer task whose description
      // mentions that ticket. Keep resolution inside the authorized snapshot.
      const current = database
        .prepare(
          `SELECT id FROM task_list_index WHERE snapshot = ?
           AND (lower(id) = ? OR lower(trim(json_extract(value, '$.ticketId'))) = ?)
           ORDER BY CASE WHEN lower(id) = ? THEN 0 ELSE 1 END, id LIMIT 1`
        )
        .get(snapshot, search, search, search);
      const exact = current ?? (/^[a-z0-9]+-\d+$/.test(search)
        ? database.prepare(
            `SELECT task.id FROM task_list_index AS task WHERE task.snapshot = ?
             AND json_type(task.value, '$.previousTicketIds') = 'array'
             AND EXISTS (
               SELECT 1 FROM json_each(task.value, '$.previousTicketIds') AS alias
               WHERE alias.type = 'text' AND lower(trim(alias.value)) = ?
             ) ORDER BY task.id LIMIT 1`
          ).get(snapshot, search)
        : undefined);
      where.push(exact ? 'id = ?' : 'instr(search, ?) > 0');
      params.push(exact ? exact.id : search);
    }
    if (query.category) {
      where.push('id IN (SELECT task_id FROM task_list_tags WHERE snapshot = ? AND tag = ?)');
      params.push(snapshot, query.category);
    }
    if (query.assignee) {
      where.push(!query.defaultAssignee || query.assignee === query.defaultAssignee
        ? '(assignee = ? OR assignee IS NULL)' : 'assignee = ?');
      params.push(query.assignee);
    }
    if (query.model) {
      where.push(`EXISTS (SELECT 1 FROM task_runtime_runs AS runs
        JOIN chat_session_model_usage AS usage ON usage.run_id = runs.id
        WHERE runs.task_id = task_list_index.id AND usage.model = ? COLLATE NOCASE)`);
      params.push(query.model);
    }
    const hasUsageMetrics = query.usageMetrics !== undefined;
    const sortExpression = hasUsageMetrics ? 'COALESCE(usage_metrics.metric, -1)' : sortExpressions.get(query.sort);
    if (query.sort !== undefined && !sortExpression) throw new Error('Invalid task sort');
    const titleSort = query.sort === 'title-asc';
    const priority = query.prioritizeActionable && !sortExpression ? 'priority' : '0';
    const signature = createHash('sha256')
      .update(
        JSON.stringify([
          query.scope,
          field,
          query.rangeStart,
          query.rangeEnd,
          query.status,
          query.search,
          query.category,
          query.model,
          query.assignee,
          query.defaultAssignee,
          Boolean(query.prioritizeActionable),
          ...(sortExpression ? [query.sort, query.modelRates, hasUsageMetrics] : []),
        ])
      )
      .digest('hex')
      .slice(0, 24);
    const total = database
      .prepare(`SELECT COUNT(*) AS count FROM task_list_index WHERE ${where.join(' AND ')}`)
      .get(...params).count;
    let cursorFilter = '';
    const cursorParams = [];
    if (query.cursor) {
      let cursor;
      try {
        cursor = JSON.parse(Buffer.from(query.cursor, 'base64url').toString());
      } catch {}
      if (
        !cursor ||
        cursor.signature !== signature ||
        !Number.isFinite(cursor.time) ||
        !Number.isInteger(cursor.priority) ||
        typeof cursor.id !== 'string' ||
        (sortExpression && (titleSort ? typeof cursor.sortValue !== 'string' : !Number.isFinite(cursor.sortValue)))
      ) {
        throw new Error('Invalid task cursor. Restart the list with the current filters.');
      }
      if (sortExpression) {
        cursorFilter = `WHERE (sort_value ${titleSort ? '>' : '<'} ? OR
          (sort_value = ? AND (time < ? OR (time = ? AND id < ?))))`;
        cursorParams.push(cursor.sortValue, cursor.sortValue, cursor.time, cursor.time, cursor.id);
      } else {
        where.push(
          `(${priority} > ? OR (${priority} = ? AND (${field} < ? OR (${field} = ? AND id < ?))))`
        );
        params.push(cursor.priority, cursor.priority, cursor.time, cursor.time, cursor.id);
      }
    }
    const limit = Math.max(1, Math.min(100, Math.floor(query.limit || 50)));
    const metricsCte = hasUsageMetrics
      ? 'usage_metrics AS MATERIALIZED (SELECT key AS task_id, value AS metric FROM json_each(?)), '
      : '';
    const metricsJoin = hasUsageMetrics ? 'LEFT JOIN usage_metrics ON usage_metrics.task_id = task_list_index.id' : '';
    const rows = sortExpression ? database.prepare(`WITH ${metricsCte}candidates AS MATERIALIZED (
        SELECT value, id, updated AS time, 0 AS rank, ${sortExpression} AS sort_value
        FROM task_list_index ${metricsJoin} WHERE ${where.join(' AND ')}
      ) SELECT * FROM candidates ${cursorFilter}
      ORDER BY sort_value ${titleSort ? 'ASC' : 'DESC'}, time DESC, id DESC LIMIT ?`)
      .all(...(hasUsageMetrics ? [JSON.stringify(query.usageMetrics)]
        : query.sort === 'cost-desc' ? [JSON.stringify(query.modelRates ?? {})] : []), ...params, ...cursorParams, limit + 1)
      : database
      .prepare(
        `SELECT value, id, ${field} AS time, ${priority} AS rank
      FROM task_list_index WHERE ${where.join(' AND ')}
      ORDER BY ${query.prioritizeActionable ? 'priority ASC,' : ''} ${field} DESC, id DESC LIMIT ?`
      )
      .all(...params, limit + 1);
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      page: page.map(row => JSON.parse(row.value)),
      total,
      hasMore,
      ...(hasMore && last
        ? {
            nextCursor: Buffer.from(
              JSON.stringify({
                signature,
                time: last.time,
                priority: last.rank,
                id: last.id,
                ...(sortExpression ? { sortValue: last.sort_value } : {}),
              })
            ).toString('base64url'),
          }
        : {}),
    };
  };
};


// Durable, small catalogue for authorization, ancestry and duplicate resolution. Full workflow
// definitions stay in storage_entries and are read only for the selected output page.
module.exports.installCatalogue = function installCatalogue(database) {
  const fields = ['id', 'name', 'ticketId', 'previousTicketIds', 'status', 'kind',
    'parentTaskId', 'createdAt', 'updatedAt', 'lastRunAt', 'workDays',
    'attentionReason', 'managedSource', 'importSource', 'isSystemTask', 'systemTaskKey',
    'chatSessionId', 'chatTarget', 'icon', 'projectColor', 'categories', 'source', 'creationOrigin'];
  const projection = ref => `json_patch('{}', json_object(${fields.map(field =>
    field === 'isSystemTask'
      ? `'${field}', json(CASE json_type(${ref}.value, '$.${field}') WHEN 'true' THEN 'true' WHEN 'false' THEN 'false' ELSE 'null' END)`
      : `'${field}', json_extract(${ref}.value, '$.${field}')`).join(',')},
    'delegatedExecution', CASE WHEN json_extract(${ref}.value, '$.delegatedExecution.role') = 'manager'
      THEN json_object('role', 'manager',
        'managerDeviceId', json_extract(${ref}.value, '$.delegatedExecution.managerDeviceId'),
        'managerEmployeeId', json_extract(${ref}.value, '$.delegatedExecution.managerEmployeeId'),
        'originSessionId', json_extract(${ref}.value, '$.delegatedExecution.originSessionId')) END,
    'sequence', json_object('tool', json_object('config', json_object(
      'employeeId', json_extract(${ref}.value, '$.sequence.tool.config.employeeId'),
      'metadata', json_object(
        'taskLifecycle', json_extract(${ref}.value, '$.sequence.tool.config.metadata.taskLifecycle')))))))`;
  const valid = ref => `${ref}.namespace='tasks' AND ${ref}.key LIKE 'task:%'
    AND ${ref}.deleted=0 AND json_valid(${ref}.value)
    AND json_extract(${ref}.value, '$.id')=substr(${ref}.key,6)`;
  database.exec('SAVEPOINT task_board_catalogue_install_v3');
  try {
    const installed = database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_board_catalogue_v2'").get();
    const hasProvenance = database.prepare(`SELECT COUNT(*) AS count FROM sqlite_master
      WHERE type='trigger' AND name IN ('task_board_catalogue_insert_v2', 'task_board_catalogue_update_v2')
        AND instr(sql, '$.creationOrigin') > 0`).get().count === 2;
    if (!hasProvenance) {
      database.exec(`DROP TRIGGER IF EXISTS task_board_catalogue_insert_v2;
        DROP TRIGGER IF EXISTS task_board_catalogue_update_v2;`);
    }
    database.exec(`CREATE TABLE IF NOT EXISTS task_board_catalogue_v2 (
      key TEXT PRIMARY KEY, value TEXT NOT NULL, description TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS task_board_catalogue_insert_v2 AFTER INSERT ON storage_entries
      WHEN NEW.namespace='tasks' AND NEW.key LIKE 'task:%'
    BEGIN
      DELETE FROM task_board_catalogue_v2 WHERE key=NEW.key;
      INSERT INTO task_board_catalogue_v2 SELECT NEW.key, ${projection('NEW')}, COALESCE(json_extract(NEW.value, '$.description'), '') WHERE ${valid('NEW')};
    END;
    CREATE TRIGGER IF NOT EXISTS task_board_catalogue_update_v2 AFTER UPDATE ON storage_entries
      WHEN (OLD.namespace='tasks' OR NEW.namespace='tasks')
        AND (OLD.value IS NOT NEW.value OR OLD.deleted IS NOT NEW.deleted
          OR OLD.key IS NOT NEW.key OR OLD.namespace IS NOT NEW.namespace)
    BEGIN
      DELETE FROM task_board_catalogue_v2 WHERE key=OLD.key AND OLD.namespace='tasks';
      INSERT OR REPLACE INTO task_board_catalogue_v2 SELECT NEW.key, ${projection('NEW')}, COALESCE(json_extract(NEW.value, '$.description'), '') WHERE ${valid('NEW')};
    END;
    CREATE TRIGGER IF NOT EXISTS task_board_catalogue_delete_v2 AFTER DELETE ON storage_entries
      WHEN OLD.namespace='tasks'
    BEGIN DELETE FROM task_board_catalogue_v2 WHERE key=OLD.key; END;`);
    if (!installed) {
      // Rebuild the derived catalogue from persisted definitions to recover owner IDs.
      database.exec(`INSERT INTO task_board_catalogue_v2
        SELECT entry.key, ${projection('entry')}, COALESCE(json_extract(entry.value, '$.description'), '') FROM storage_entries entry WHERE ${valid('entry')};
        DROP TRIGGER IF EXISTS task_board_catalogue_insert_v1;
        DROP TRIGGER IF EXISTS task_board_catalogue_update_v1;
        DROP TRIGGER IF EXISTS task_board_catalogue_delete_v1;
        DROP TABLE IF EXISTS task_board_catalogue_v1;`);
    } else if (!hasProvenance) {
      database.exec(`INSERT OR REPLACE INTO task_board_catalogue_v2
        SELECT entry.key, ${projection('entry')}, COALESCE(json_extract(entry.value, '$.description'), '')
        FROM storage_entries entry WHERE ${valid('entry')}
          AND (json_type(entry.value, '$.creationOrigin') = 'object'
            OR json_extract(entry.value, '$.delegatedExecution.role') = 'manager');`);
    }
    database.exec('RELEASE task_board_catalogue_install_v3');
  } catch (error) {
    database.exec('ROLLBACK TO task_board_catalogue_install_v3');
    database.exec('RELEASE task_board_catalogue_install_v3');
    throw error;
  }
};

module.exports.queryCatalogue = function queryCatalogue(database, message) {
  if (message.namespace !== 'tasks') throw new Error('Invalid task board namespace');
  if (message.action === 'catalogue') {
    if (Object.keys(message).some(key => !['id','operation','namespace','legacyPath','action'].includes(key)))
      throw new Error('Invalid task catalogue inputs');
    return database.prepare('SELECT value FROM task_board_catalogue_v2 ORDER BY key').all().map(row => row.value);
  }
  if (message.action !== 'hydrate' || !Array.isArray(message.taskIds) || message.taskIds.length > 100 ||
      message.taskIds.some(id => typeof id !== 'string' || !id || id.length > 1024) ||
      Object.keys(message).some(key => !['id','operation','namespace','legacyPath','action','taskIds'].includes(key)))
    throw new Error('Invalid task board page inputs');
  return database.prepare(`SELECT entry.value FROM json_each(?) wanted JOIN storage_entries entry
    ON entry.namespace='tasks' AND entry.key='task:'||wanted.value AND entry.deleted=0`)
    .all(JSON.stringify(message.taskIds)).map(row => row.value);
};
