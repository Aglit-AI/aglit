module.exports = function createChatStars(database, runTransaction) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS chat_star_preferences (
      viewer_email TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      starred INTEGER NOT NULL CHECK (starred IN (0, 1)),
      changed_at INTEGER NOT NULL,
      PRIMARY KEY (viewer_email, employee_id, session_id)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS chat_star_preferences_order
      ON chat_star_preferences (viewer_email, starred DESC, changed_at DESC, employee_id DESC, session_id DESC);
  `);
  const projection = `employee_id AS employeeId, session_id AS sessionId,
    starred, changed_at AS changedAt`;
  const get = database.prepare(`SELECT ${projection} FROM chat_star_preferences
    WHERE viewer_email = ? AND employee_id = ? AND session_id = ?`);
  const list = database.prepare(`SELECT ${projection} FROM chat_star_preferences
    WHERE viewer_email = ?
    ORDER BY starred DESC, changed_at DESC, employee_id DESC, session_id DESC LIMIT ?`);
  const next = database.prepare(`SELECT ${projection} FROM chat_star_preferences
    WHERE viewer_email = ? AND (starred, changed_at, employee_id, session_id) < (?, ?, ?, ?)
    ORDER BY starred DESC, changed_at DESC, employee_id DESC, session_id DESC LIMIT ?`);
  const set = database.prepare(`INSERT INTO chat_star_preferences
    (viewer_email, employee_id, session_id, starred, changed_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(viewer_email, employee_id, session_id) DO UPDATE SET
      starred = excluded.starred, changed_at = excluded.changed_at
    WHERE chat_star_preferences.starred <> excluded.starred`);

  return function executeChatStars(action, payload) {
    const { viewerEmail, employeeId, sessionId } = payload;
    if (action === 'chat.stars.get') return get.get(viewerEmail, employeeId, sessionId) ?? null;
    if (action === 'chat.stars.list') {
      const { cursor, limit } = payload;
      return cursor
        ? next.all(viewerEmail, cursor.starred, cursor.changedAt, cursor.employeeId, cursor.sessionId, limit)
        : list.all(viewerEmail, limit);
    }
    if (action === 'chat.stars.set') {
      return runTransaction(() => {
        set.run(viewerEmail, employeeId, sessionId, Number(payload.starred), Date.now());
        return get.get(viewerEmail, employeeId, sessionId);
      });
    }
    throw new Error('Unknown chat stars storage action');
  };
};
