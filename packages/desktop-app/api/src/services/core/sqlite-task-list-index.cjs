// Derived read index of authorized, reconciled task snapshots. Canonical task JSON and
// bundled definitions remain owned by FileStorageManager and TaskService respectively.
const { createHash } = require('node:crypto');

module.exports = function createTaskListIndex(database) {
  database.exec(`
    CREATE TEMP TABLE task_list_index (
      snapshot TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL,
      created REAL NOT NULL, updated REAL NOT NULL, activity REAL NOT NULL,
      priority INTEGER NOT NULL, status TEXT NOT NULL, search TEXT NOT NULL,
      PRIMARY KEY (snapshot, id)
    );
    CREATE INDEX task_list_created ON task_list_index(snapshot, created DESC, id DESC);
    CREATE INDEX task_list_updated ON task_list_index(snapshot, updated DESC, id DESC);
    CREATE INDEX task_list_activity ON task_list_index(snapshot, activity DESC, id DESC);
    CREATE INDEX task_list_actionable ON task_list_index(snapshot, priority, activity DESC, id DESC);
    CREATE INDEX task_list_actionable_created ON task_list_index(snapshot, priority, created DESC, id DESC);
    CREATE INDEX task_list_actionable_updated ON task_list_index(snapshot, priority, updated DESC, id DESC);
  `);
  const snapshots = new Map();
  const insert = database.prepare('INSERT INTO task_list_index VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const remove = database.prepare('DELETE FROM task_list_index WHERE snapshot = ?');
  const timestamp = value => {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  const replace = (snapshot, tasks) => {
    database.exec('SAVEPOINT task_list_snapshot');
    try {
      remove.run(snapshot);
      for (const task of tasks) {
        const created = timestamp(task.createdAt);
        insert.run(
          snapshot,
          task.id,
          JSON.stringify(task),
          created,
          timestamp(task.updatedAt) || created,
          timestamp(task.lastRunAt) || created,
          task.status === 'active'
            ? 0
            : task.status === 'paused'
              ? 1
              : task.status === 'draft'
                ? 2
                : 3,
          task.status || '',
          `${task.id}\n${task.ticketId || ''}\n${task.name || ''}\n${task.description || ''}`.toLowerCase()
        );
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
    for (const [name, operator] of [
      ['rangeStart', '>='],
      ['rangeEnd', '<'],
    ]) {
      if (query[name] !== undefined) {
        const parsed = Date.parse(query[name]);
        if (!Number.isFinite(parsed)) throw new Error('Invalid task date range');
        where.push(`${field} ${operator} ?`);
        params.push(parsed);
      }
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
      const exact = database
        .prepare(
          `SELECT id FROM task_list_index WHERE snapshot = ?
           AND (lower(id) = ? OR lower(json_extract(value, '$.ticketId')) = ?) LIMIT 1`
        )
        .get(snapshot, search, search);
      where.push(exact ? 'id = ?' : 'instr(search, ?) > 0');
      params.push(exact ? exact.id : search);
    }
    const priority = query.prioritizeActionable ? 'priority' : '0';
    const signature = createHash('sha256')
      .update(
        JSON.stringify([
          query.scope,
          field,
          query.rangeStart,
          query.rangeEnd,
          query.status,
          query.search,
          Boolean(query.prioritizeActionable),
        ])
      )
      .digest('hex')
      .slice(0, 24);
    const total = database
      .prepare(`SELECT COUNT(*) AS count FROM task_list_index WHERE ${where.join(' AND ')}`)
      .get(...params).count;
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
        typeof cursor.id !== 'string'
      ) {
        throw new Error('Invalid task cursor. Restart the list with the current filters.');
      }
      where.push(
        `(${priority} > ? OR (${priority} = ? AND (${field} < ? OR (${field} = ? AND id < ?))))`
      );
      params.push(cursor.priority, cursor.priority, cursor.time, cursor.time, cursor.id);
    }
    const limit = Math.max(1, Math.min(100, Math.floor(query.limit || 50)));
    const rows = database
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
              })
            ).toString('base64url'),
          }
        : {}),
    };
  };
};
