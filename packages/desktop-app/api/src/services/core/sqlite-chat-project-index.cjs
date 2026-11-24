'use strict';

// Which project each chat works in, so a coordinator can find a project's
// active chats with one indexed query instead of scanning every transcript.
// Bindings are filled lazily from session-config.json and refreshed whenever
// a chat starts a newer turn than its binding (project_id '' = no project).
const PROJECT_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const STATES = ['running', 'awaiting_input', 'completed', 'failed', 'stopped', 'cancelled'];

module.exports = function createChatProjectIndex(database, runTransaction) {
  database.exec(`CREATE TABLE IF NOT EXISTS chat_project_sessions (
    employee_id TEXT NOT NULL, session_id TEXT NOT NULL, project_id TEXT NOT NULL,
    session_path TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL,
    PRIMARY KEY (employee_id, session_id));
  CREATE INDEX IF NOT EXISTS chat_project_sessions_project ON chat_project_sessions(project_id, employee_id, session_id);
  CREATE INDEX IF NOT EXISTS chat_session_lifecycle_updated ON chat_session_lifecycle(updated_at)`);

  const text = (value, name) => {
    if (typeof value !== 'string' || !value || value.length > 512) throw new Error(`${name} is required`);
    return value;
  };
  const since = value => {
    const number = Number(value ?? 0);
    if (!Number.isSafeInteger(number) || number < 0) throw new Error('Invalid since timestamp');
    return number;
  };
  const limit = value => Math.min(Math.max(Math.trunc(Number(value ?? 200)) || 200, 1), 1000);

  const unbound = database.prepare(`SELECT l.employee_id AS employeeId, l.session_id AS sessionId
    FROM chat_session_lifecycle l LEFT JOIN chat_project_sessions p
      ON p.employee_id = l.employee_id AND p.session_id = l.session_id
    WHERE l.updated_at >= ? AND (p.session_id IS NULL OR p.updated_at < l.started_at)
    ORDER BY l.updated_at DESC LIMIT ?`);
  const bind = database.prepare(`INSERT INTO chat_project_sessions VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(employee_id, session_id) DO UPDATE SET project_id = excluded.project_id,
      session_path = excluded.session_path, updated_at = excluded.updated_at`);
  const active = database.prepare(`SELECT p.employee_id AS employeeId, p.session_id AS sessionId,
      p.session_path AS sessionPath, l.state, l.source, l.started_at AS startedAt, l.updated_at AS updatedAt
    FROM chat_project_sessions p JOIN chat_session_lifecycle l
      ON l.employee_id = p.employee_id AND l.session_id = p.session_id
    WHERE p.project_id = ? AND l.updated_at >= ?
    ORDER BY CASE l.state WHEN 'awaiting_input' THEN 0 WHEN 'running' THEN 1 ELSE 2 END, l.updated_at DESC
    LIMIT ?`);

  return function chatProjectIndex(action, input = {}) {
    if (action === 'chat.project.unbound') return unbound.all(since(input.since), limit(input.limit));
    if (action === 'chat.project.bind') {
      const rows = Array.isArray(input.bindings) ? input.bindings : [input];
      if (rows.length > 1000) throw new Error('Too many chat project bindings');
      const now = Date.now();
      return runTransaction(() => {
        for (const row of rows) {
          const projectId = row.projectId ?? '';
          if (projectId !== '' && (typeof projectId !== 'string' || !PROJECT_ID.test(projectId)))
            throw new Error('Invalid project id');
          const sessionPath = typeof row.sessionPath === 'string' ? row.sessionPath.slice(0, 4096) : '';
          bind.run(text(row.employeeId, 'employeeId'), text(row.sessionId, 'sessionId'), projectId.toLowerCase(), sessionPath, now);
        }
        return rows.length;
      })();
    }
    if (action === 'chat.project.active') {
      const projectId = text(input.projectId, 'projectId').toLowerCase();
      if (!PROJECT_ID.test(projectId)) throw new Error('Invalid project id');
      const states = input.states === undefined ? null : input.states;
      if (states !== null && (!Array.isArray(states) || !states.every(state => STATES.includes(state))))
        throw new Error('Invalid lifecycle state filter');
      const rows = active.all(projectId, since(input.since), limit(input.limit));
      return states ? rows.filter(row => states.includes(row.state)) : rows;
    }
    throw new Error('Unknown chat project index operation');
  };
};
