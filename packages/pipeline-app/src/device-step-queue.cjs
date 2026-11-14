'use strict';

const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

/** One queue per offering device. Callers must authenticate the worker and
 * verify its terminal execution receipt before calling settle. */
function openDeviceStepQueue(filename) {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS offers (
      id TEXT PRIMARY KEY, plan TEXT NOT NULL, state TEXT NOT NULL,
      attempt TEXT, worker TEXT
    );
    CREATE TABLE IF NOT EXISTS outcomes (
      attempt TEXT PRIMARY KEY, offer TEXT NOT NULL, worker TEXT NOT NULL,
      status TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS executions (
      owner TEXT NOT NULL, attempt TEXT NOT NULL, offer TEXT NOT NULL,
      worker TEXT NOT NULL, plan TEXT NOT NULL, status TEXT, acknowledged INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (owner, attempt)
    );
  `);
  const find = db.prepare('SELECT * FROM offers WHERE id = ?');
  const add = db.prepare("INSERT INTO offers (id, plan, state) VALUES (?, ?, 'queued')");
  const claim = db.prepare("UPDATE offers SET state = 'claimed', attempt = ?, worker = ? WHERE id = ?");
  const complete = db.prepare('UPDATE offers SET state = ?, attempt = NULL, worker = NULL WHERE id = ?');
  const outcome = db.prepare('SELECT * FROM outcomes WHERE attempt = ?');
  const record = db.prepare('INSERT INTO outcomes VALUES (?, ?, ?, ?)');
  const findExecution = db.prepare('SELECT * FROM executions WHERE owner = ? AND attempt = ?');
  const addExecution = db.prepare('INSERT INTO executions (owner, attempt, offer, worker, plan) VALUES (?, ?, ?, ?, ?)');
  const finishExecution = db.prepare('UPDATE executions SET status = ? WHERE owner = ? AND attempt = ?');
  const unacknowledged = db.prepare('SELECT owner, offer AS id, attempt, worker, status FROM executions WHERE status IS NOT NULL AND acknowledged = 0 ORDER BY rowid LIMIT 64');
  const acknowledge = db.prepare('UPDATE executions SET acknowledged = 1 WHERE owner = ? AND attempt = ? AND status IS NOT NULL');

  function verifyTerminal(status) {
    if (!['succeeded', 'failed', 'cancelled'].includes(status)) throw Error('Terminal result required');
  }

  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      db.exec('COMMIT');
      return value;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function insert(id, plan) {
    const bytes = JSON.stringify(plan);
    if (typeof id !== 'string' || !id || !bytes) throw Error('Step identity and frozen plan required');
    const existing = find.get(id);
    if (!existing) add.run(id, bytes);
    else if (existing.plan !== bytes) throw Error('Step already has a different frozen plan');
  }

  return {
    enqueue(id, plan) { transaction(() => insert(id, plan)); },
    claim(id, worker) {
      if (typeof worker !== 'string' || !worker) throw Error('Verified worker required');
      return transaction(() => {
        const row = find.get(id);
        if (row?.state === 'claimed' && row.worker === worker)
          return { id, attempt: row.attempt, plan: JSON.parse(row.plan) };
        if (row?.state !== 'queued') return null;
        const attempt = randomUUID();
        claim.run(attempt, worker, id);
        return { id, attempt, plan: JSON.parse(row.plan) };
      });
    },
    settle({ id, attempt, worker, status }) {
      verifyTerminal(status);
      return transaction(() => {
        const previous = outcome.get(attempt);
        if (previous) {
          if (previous.offer !== id || previous.worker !== worker || previous.status !== status)
            throw Error('Terminal result differs from its receipt');
          return;
        }
        const row = find.get(id);
        if (row?.state !== 'claimed' || row.attempt !== attempt || row.worker !== worker)
          throw Error('Result does not match the current claim');
        record.run(attempt, id, worker, status);
        complete.run(status === 'succeeded' ? 'complete' : 'queued', id);
      });
    },
    accept({ owner, id, attempt, worker, plan }) {
      if (![owner, id, attempt, worker].every(value => typeof value === 'string' && value))
        throw Error('Owner, offer, attempt and worker required');
      const bytes = JSON.stringify(plan);
      if (!bytes) throw Error('Frozen plan required');
      return transaction(() => {
        const existing = findExecution.get(owner, attempt);
        if (existing) {
          if (existing.offer !== id || existing.worker !== worker || existing.plan !== bytes)
            throw Error('Original execution binding changed');
          return false;
        }
        addExecution.run(owner, attempt, id, worker, bytes);
        return true;
      });
    },
    finish({ owner, attempt, status, successors = [] }) {
      verifyTerminal(status);
      if (status !== 'succeeded' && successors.length) throw Error('Only success can offer successors');
      return transaction(() => {
        const execution = findExecution.get(owner, attempt);
        if (!execution || (execution.status && execution.status !== status))
          throw Error('Original execution outcome changed');
        if (execution.status) return;
        for (const next of successors) insert(next.id, next.plan);
        finishExecution.run(status, owner, attempt);
      });
    },
    pendingResults() {
      return unacknowledged.all();
    },
    acknowledge(owner, attempt) {
      if (acknowledge.run(owner, attempt).changes !== 1) throw Error('Terminal execution required');
    },
    close() { db.close(); }
  };
}

module.exports = { openDeviceStepQueue };
