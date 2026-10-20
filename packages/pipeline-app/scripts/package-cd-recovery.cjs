'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { parsePackageCdRecoveryRequest, parsePackageCdRecoveryStatus } = require('../src/package-cd-report.cjs');

const failureKey = request => createHash('sha256').update(JSON.stringify([
  request.targetId, request.sourceCommit, request.stage, request.failedAt,
])).digest('hex');
const requestBytes = request => JSON.stringify([
  request.requestId, request.action, request.targetId, request.sourceCommit,
  request.stage, request.failedAt, request.requestedAt,
]);

/** Called only by the existing native runner while it holds its queue lock.
 * This separate database commits before release admission: the runner's lock
 * database intentionally keeps an uncommitted exclusive transaction open. */
function createRecoveryJournal(stateDirectory) {
  const canonical = value => process.platform === 'win32' ? value.toLowerCase() : value;
  const directory = fs.lstatSync(stateDirectory);
  if (!directory.isDirectory() || directory.isSymbolicLink() || canonical(fs.realpathSync(stateDirectory)) !== canonical(path.resolve(stateDirectory)) ||
      process.platform !== 'win32' && (directory.uid !== process.getuid() || (directory.mode & 0o077))) throw Error('Private recovery state required');
  const file = path.join(stateDirectory, 'recovery.sqlite');
  try { fs.closeSync(fs.openSync(file, 'wx', 0o600)); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || canonical(fs.realpathSync(file)) !== canonical(file) ||
      process.platform !== 'win32' && (info.uid !== process.getuid() || (info.mode & 0o077))) throw Error('Private recovery journal required');
  const database = new DatabaseSync(file);
  database.exec(`PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS requests (
      request_id TEXT PRIMARY KEY, request_bytes TEXT NOT NULL,
      status TEXT NOT NULL, reason TEXT, completed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS claims (
      failure_key TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE
    );`);
  const get = database.prepare('SELECT * FROM requests WHERE request_id = ?');
  const claimed = database.prepare('SELECT r.* FROM claims c JOIN requests r ON r.request_id = c.request_id WHERE c.failure_key = ?');
  const insert = database.prepare('INSERT INTO requests (request_id, request_bytes, status, reason, completed_at) VALUES (?, ?, ?, ?, ?)');
  const finish = database.prepare('UPDATE requests SET status = ?, reason = ?, completed_at = ? WHERE request_id = ?');
  return {
    get: id => get.get(id),
    claimed: request => claimed.get(failureKey(request)),
    block(request, reason, completedAt) { insert.run(request.requestId, requestBytes(request), 'blocked', reason, completedAt); },
    start(request) {
      database.exec('BEGIN IMMEDIATE');
      try {
        insert.run(request.requestId, requestBytes(request), 'running', null, null);
        database.prepare('INSERT INTO claims (failure_key, request_id) VALUES (?, ?)').run(failureKey(request), request.requestId);
        database.exec('COMMIT');
      } catch (error) { database.exec('ROLLBACK'); throw error; }
    },
    finish(id, status, reason, completedAt) { finish.run(status, reason ?? null, completedAt, id); },
    close() { database.close(); },
  };
}

/** A remote request supplies only a selector for one already-failed native
 * occurrence. It never supplies a path, command, source override or new target.
 * Retained running claims are uncertain outcomes, never permission to replay. */
async function consumeRecovery({ request, target, state, signature, sourceCommit, journal, execute, report, now = () => new Date().toISOString() }) {
  request = parsePackageCdRecoveryRequest(JSON.stringify(request));
  if (!request) return { retried: false, hold: false };
  const status = (phase, reason, completedAt) => parsePackageCdRecoveryStatus({
    requestId: request.requestId, status: phase, requestedAt: request.requestedAt,
    ...(reason ? { reason } : {}), ...(completedAt ? { completedAt } : {}),
  });
  const existing = journal.get(request.requestId);
  if (existing) {
    if (existing.request_bytes !== requestBytes(request)) {
      await report(status('blocked', 'stale-state', now()));
      return { retried: false, hold: true };
    }
    if (existing.status === 'running') {
      journal.finish(request.requestId, 'blocked', 'interrupted', now());
      await report(status('blocked', 'interrupted', journal.get(request.requestId).completed_at));
      return { retried: false, hold: true };
    }
    await report(status(existing.status, existing.reason, existing.completed_at));
    return { retried: false, hold: existing.reason === 'interrupted' };
  }
  let reason;
  if (request.targetId !== target.id || state.phase !== 'attention' || state.sha !== request.sourceCommit ||
      state.stage !== request.stage || state.failedAt !== request.failedAt ||
      !['build', ...target.stages].includes(request.stage)) reason = 'stale-state';
  else if (state.signature !== signature) reason = 'configuration-changed';
  else if (sourceCommit !== request.sourceCommit) reason = 'source-changed';
  const previous = journal.claimed(request);
  if (previous) {
    reason = previous.status === 'running' || previous.reason === 'interrupted' ? 'interrupted' : 'stale-state';
    if (previous.status === 'running') journal.finish(previous.request_id, 'blocked', 'interrupted', now());
  }
  if (reason) {
    const completedAt = now();
    journal.block(request, reason, completedAt);
    await report(status('blocked', reason, completedAt));
    return { retried: false, hold: reason === 'interrupted' };
  }
  // Commit this failure's one-use claim before entering the unchanged --retry
  // path. A crash before/during/after the command leaves this claim unresolved.
  journal.start(request);
  await report(status('running'));
  let outcome = 'completed', failure;
  try { await execute(); }
  catch { outcome = 'blocked'; failure = 'retry-failed'; }
  const completedAt = now();
  journal.finish(request.requestId, outcome, failure, completedAt);
  await report(status(outcome, failure, completedAt));
  return { retried: true, hold: false, failed: outcome === 'blocked' };
}

module.exports = { createRecoveryJournal, consumeRecovery };
