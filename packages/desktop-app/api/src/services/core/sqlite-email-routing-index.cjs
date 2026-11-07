'use strict';

// Email routes are operational records. Tool-use files remain audit evidence; they are
// deliberately never opened by this index. Approval storage is shared with old generations.
module.exports = function createEmailRoutingIndex(database, startup = sql => database.exec(sql)) {
  startup(`
    CREATE TABLE IF NOT EXISTS email_relay_routes (
      session_id TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      subject TEXT NOT NULL,
      target TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS email_route_thread
      ON email_relay_routes(thread_id, updated_at DESC, session_id);
    CREATE INDEX IF NOT EXISTS email_route_subject
      ON email_relay_routes(subject, updated_at DESC, session_id);
    CREATE TABLE IF NOT EXISTS email_relay_references (
      reference TEXT NOT NULL,
      session_id TEXT NOT NULL,
      PRIMARY KEY(reference, session_id)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS email_reference_session ON email_relay_references(session_id);
    CREATE TABLE IF NOT EXISTS email_route_migrations (
      name TEXT PRIMARY KEY, cursor TEXT NOT NULL, complete INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS email_pending_session
      ON storage_entries(CAST(json_extract(value, '$.sessionId') AS TEXT), julianday(json_extract(value, '$.requestedAt')))
      WHERE namespace = 'tool-approvals' AND deleted = 0
        AND json_extract(value, '$.status') = 'pending';
    CREATE INDEX IF NOT EXISTS email_pending_manual_session
      ON storage_entries(CAST(json_extract(value, '$.sessionId') AS TEXT))
      WHERE namespace = 'tool-approvals' AND deleted = 0
        AND json_extract(value, '$.status') = 'pending'
        AND json_extract(value, '$.pausedType') = 'manual';
  `);

  // This derived index is disposable; rebuild an obsolete development schema.
  const columns = new Set(database.prepare('PRAGMA table_info(email_relay_routes)').all().map(column => column.name));
  if (!columns.has('employee_id')) {
    startup('DROP TABLE email_relay_references; DROP TABLE email_relay_routes; DROP TABLE email_route_migrations');
    return module.exports(database, startup);
  }

  const pending = `(EXISTS (
    SELECT 1 FROM storage_entries approval INDEXED BY email_pending_session
    WHERE approval.namespace = 'tool-approvals' AND approval.deleted = 0
      AND json_extract(approval.value, '$.status') = 'pending'
      AND CAST(json_extract(approval.value, '$.sessionId') AS TEXT) = route.session_id
      AND julianday(json_extract(approval.value, '$.requestedAt')) >= julianday(@since)
  ) OR EXISTS (
    SELECT 1 FROM storage_entries approval INDEXED BY email_pending_manual_session
    WHERE approval.namespace = 'tool-approvals' AND approval.deleted = 0
      AND json_extract(approval.value, '$.status') = 'pending'
      AND json_extract(approval.value, '$.pausedType') = 'manual'
      AND CAST(json_extract(approval.value, '$.sessionId') AS TEXT) = route.session_id
  ))`;
  const threadSql = `
    SELECT route.*, ${pending} AS pending FROM email_relay_routes route
    WHERE route.thread_id = @threadId
      AND (@pendingOnly = -1 OR ${pending} = @pendingOnly)
      AND (@afterUpdatedAt IS NULL OR route.updated_at < @afterUpdatedAt
        OR (route.updated_at = @afterUpdatedAt AND route.session_id > @afterSessionId))
    ORDER BY pending DESC, route.updated_at DESC, route.session_id LIMIT 32
  `;
  // UNION keeps each alternative on its own index. A reference list is bounded at the boundary.
  const replySql = `
    WITH candidates AS (
      SELECT session_id FROM email_relay_routes WHERE subject = @subject AND @subject != ''
      UNION
      SELECT ref.session_id FROM email_relay_references ref
      WHERE reference IN (SELECT value FROM json_each(@references))
    )
    SELECT route.*, 1 AS pending FROM candidates
    JOIN email_relay_routes route USING(session_id)
    WHERE ${pending}
      AND (@afterUpdatedAt IS NULL OR route.updated_at < @afterUpdatedAt
        OR (route.updated_at = @afterUpdatedAt AND route.session_id > @afterSessionId))
    ORDER BY route.updated_at DESC, route.session_id LIMIT 32
  `;
  const upsert = database.prepare(`
    INSERT INTO email_relay_routes VALUES(@sessionId, @employeeId, @threadId, @subject, @target, @updatedAt)
    ON CONFLICT(session_id) DO UPDATE SET
      employee_id=excluded.employee_id, thread_id=excluded.thread_id, subject=excluded.subject,
      target=excluded.target, updated_at=excluded.updated_at
    WHERE excluded.updated_at >= email_relay_routes.updated_at
  `);
  const clearReferences = database.prepare('DELETE FROM email_relay_references WHERE session_id = ?');
  const insertReference = database.prepare('INSERT OR IGNORE INTO email_relay_references VALUES(?, ?)');
  const rows = result => result.map(row => ({
    sessionId: row.session_id, employeeId: row.employee_id,
    target: JSON.parse(row.target), pending: Boolean(row.pending), updatedAt: row.updated_at
  }));
  return function emailRouting(action, input = {}) {
    if (action === 'cursor') {
      return database.prepare("SELECT cursor, complete FROM email_route_migrations WHERE name = 'relay-targets-v1'").get()
        || { cursor: '', complete: 0 };
    }
    if (action === 'import' || action === 'upsert') {
      const entries = action === 'import' ? input.entries : [input];
      if (!Array.isArray(entries) || entries.length > 128) throw new Error('Invalid email route batch');
      database.exec('BEGIN IMMEDIATE');
      try {
        for (const entry of entries) {
          if (!entry.sessionId || !entry.employeeId || !entry.target?.threadId || !entry.target?.toEmail)
            throw new Error('Email route requires owned session and target');
          const result = upsert.run({
            sessionId: String(entry.sessionId), employeeId: String(entry.employeeId),
            threadId: String(entry.target.threadId), subject: String(entry.subject || ''),
            target: JSON.stringify(entry.target), updatedAt: Number(entry.updatedAt)
          });
          if (Number(result.changes)) {
            clearReferences.run(entry.sessionId);
            for (const ref of [...new Set([entry.target.internetMessageId, ...(entry.target.references || [])])].slice(0, 100))
              if (typeof ref === 'string' && ref.trim()) insertReference.run(ref.trim(), entry.sessionId);
          }
        }
        if (action === 'import') database.prepare(`
          INSERT INTO email_route_migrations VALUES('relay-targets-v1', ?, ?)
          ON CONFLICT(name) DO UPDATE SET cursor=MAX(cursor, excluded.cursor),
            complete=MAX(complete, excluded.complete)
        `).run(String(input.cursor || ''), input.complete ? 1 : 0);
        database.exec('COMMIT');
        return null;
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    }
    if (action === 'delete') {
      database.exec('BEGIN IMMEDIATE');
      try {
        clearReferences.run(String(input.sessionId));
        database.prepare('DELETE FROM email_relay_routes WHERE session_id=?').run(String(input.sessionId));
        database.exec('COMMIT');
        return null;
      } catch (error) { database.exec('ROLLBACK'); throw error; }
    }
    const params = {
      threadId: String(input.threadId || ''), subject: String(input.subject || ''),
      references: JSON.stringify((input.references || []).slice(0, 100)),
      pendingOnly: typeof input.pendingOnly === 'boolean' ? Number(input.pendingOnly) : -1,
      afterUpdatedAt: typeof input.afterUpdatedAt === 'number' ? input.afterUpdatedAt : null,
      afterSessionId: String(input.afterSessionId || ''),
      since: new Date((Number(input.now) || Date.now()) - 72 * 60 * 60 * 1000).toISOString()
    };
    if (action === 'thread') return rows(database.prepare(threadSql).all({ threadId: params.threadId, since: params.since, pendingOnly: params.pendingOnly, afterUpdatedAt: params.afterUpdatedAt, afterSessionId: params.afterSessionId }));
    if (action === 'reply') return rows(database.prepare(replySql).all({ subject: params.subject, references: params.references, since: params.since, afterUpdatedAt: params.afterUpdatedAt, afterSessionId: params.afterSessionId }));
    if (action === 'plans') return {
      thread: database.prepare('EXPLAIN QUERY PLAN ' + threadSql).all({ threadId: params.threadId, since: params.since, pendingOnly: params.pendingOnly, afterUpdatedAt: params.afterUpdatedAt, afterSessionId: params.afterSessionId }),
      reply: database.prepare('EXPLAIN QUERY PLAN ' + replySql).all({ subject: params.subject, references: params.references, since: params.since, afterUpdatedAt: params.afterUpdatedAt, afterSessionId: params.afterSessionId })
    };
    throw new Error('Unsupported email routing action: ' + action);
  };
};
