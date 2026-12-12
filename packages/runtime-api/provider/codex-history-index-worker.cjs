'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { normalizeNativeRolloutPath, ownsRollout } = require('./codex-scoped-history.cjs');
const { parentPort } = require('node:worker_threads');

// Read the original native index, never a copied catalogue. Ownership is admitted
// by the host before and after every request. SQLite stays off the request thread.
function originalIndex(home) {
  if (!path.isAbsolute(home) || fs.realpathSync(home) !== home || !fs.lstatSync(home).isDirectory())
    throw Error('Original native history home required');
  const file = path.join(home, 'state_5.sqlite');
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || fs.realpathSync(file) !== file ||
      process.getuid && stat.uid !== process.getuid()) throw Error('Original native index owner required');
  return file;
}

// indexHome is the SQLite home when it differs from the rollout home: live Aglit
// chats write their rows to the OS user's shared Codex index.
function readIndex(home, method, input, rolloutRoots = [], indexHome = home) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(originalIndex(indexHome || home), { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=100');
    const columns = new Set(db.prepare('PRAGMA table_info(threads)').all().map(row => row.name));
    for (const name of ['id', 'rollout_path', 'created_at', 'updated_at', 'source', 'title', 'archived'])
      if (!columns.has(name)) throw Error('Unsupported native history index schema');
    const projection = `id, rollout_path, created_at, updated_at,
      ${columns.has('name') ? 'name' : 'NULL AS name'},
      ${columns.has('preview') ? 'preview' : columns.has('first_user_message') ? 'first_user_message AS preview' : 'title AS preview'}`;
    const thread = row => ({ id: row.id, path: normalizeNativeRolloutPath(row.rollout_path), createdAt: row.created_at,
      updatedAt: row.updated_at, name: row.name, preview: row.preview });
    // The OS user's index can also contain rollouts owned by other Aglit profiles.
    // Scope both selectors before returning rows or counting them against a page.
    if (!Array.isArray(rolloutRoots) || rolloutRoots.length > 2) throw Error('Bounded admitted native profiles required');
    const roots = [home, ...rolloutRoots];
    for (const root of roots) {
      if (typeof root !== 'string' || !path.isAbsolute(root) || fs.realpathSync(root) !== root ||
          !fs.lstatSync(root).isDirectory() || process.getuid && fs.lstatSync(root).uid !== process.getuid())
        throw Error('Original native profile owner required');
    }
    // Windows may vary the prefix and directory name casing in the original
    // index. Verify every candidate's physical location before returning it.
    const prefixes = process.platform === 'win32'
      ? roots.flatMap(root => /^[a-z]:\\/i.test(root) ? [root, path.toNamespacedPath(root)] : [root])
      : roots;
    if (process.platform === 'win32') db.function('aglit_owns_rollout', file => Number(roots.some(root => ownsRollout(root, file))));
    const compare = process.platform === 'win32' ? ' = ? COLLATE NOCASE' : ' = ?';
    const pathCondition = '(' + prefixes.map(() =>
      '(substr(rollout_path, 1, length(?))' + compare + ' AND instr(rollout_path, ?) = 0)').join(' OR ') + ')';
    const inHome = process.platform === 'win32' ? pathCondition + ' AND aglit_owns_rollout(rollout_path)' : pathCondition;
    const homeValues = prefixes.flatMap(root => [root + path.sep, root + path.sep, path.sep + '..' + path.sep]);
    if (method === 'thread/read') {
      const row = db.prepare(`SELECT ${projection} FROM threads WHERE id = ? AND ${inHome}`).get(input.threadId, ...homeValues);
      if (!row) throw Error('Original native thread unavailable');
      return { thread: thread(row) };
    }
    if (method !== 'thread/list' || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > 50 ||
        input.sortKey !== 'updated_at' || input.sortDirection !== 'desc' || typeof input.archived !== 'boolean')
      throw Error('Invalid native index page');
    const predicates = [inHome, 'archived = ?', `(source IN ('cli', 'vscode', 'exec', 'appServer', 'unknown') OR
      CASE WHEN json_valid(source) THEN json_type(source, '$.subagent') IS NOT NULL
        AND json_extract(source, '$.subagent.other') IS NOT 'guardian' ELSE 0 END)`];
    const values = [...homeValues, Number(input.archived)];
    if (input.searchTerm !== undefined) {
      if (typeof input.searchTerm !== 'string' || !input.searchTerm.trim() || input.searchTerm.length > 1024)
        throw Error('Invalid native history search');
      predicates.push(`instr(lower(title), lower(?)) > 0`); values.push(input.searchTerm.trim());
    }
    if (input.cursor) {
      let cursor;
      try { cursor = JSON.parse(Buffer.from(input.cursor, 'base64url').toString('utf8')); } catch { throw Error('Invalid native index cursor'); }
      if (!Array.isArray(cursor) || cursor.length !== 2 || !Number.isSafeInteger(cursor[0]) || typeof cursor[1] !== 'string')
        throw Error('Invalid native index cursor');
      predicates.push('(updated_at, id) < (?, ?)');
      values.push(cursor[0], cursor[1]);
    }
    const rows = db.prepare(`SELECT ${projection} FROM threads INDEXED BY idx_threads_updated_at WHERE ${predicates.join(' AND ')}
      ORDER BY updated_at DESC, id DESC LIMIT ?`).all(...values, input.limit + 1);
    const data = rows.slice(0, input.limit);
    const last = data.at(-1);
    return { data: data.map(thread), nextCursor: rows.length > input.limit
      ? Buffer.from(JSON.stringify([last.updated_at, last.id])).toString('base64url') : null };
  } finally { db.close(); }
}

{
  parentPort.on('message', ({ id, home, method, input, rolloutRoots, indexHome }) => {
    try { parentPort.postMessage({ id, result: readIndex(home, method, input, rolloutRoots, indexHome) }); }
    catch (error) { parentPort.postMessage({ id, error: error.message }); }
  });
}

