'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Revisions are committed in the same transaction as their records. Watching them is
// a point read, not a catalogue scan, and sees writes from other runtime generations.
module.exports = function createStorageRevisions(
  database,
  notify,
  execSchema = sql => database.exec(sql),
  databasePath = null
) {
  execSchema(`
    CREATE TABLE IF NOT EXISTS storage_revisions (
      namespace TEXT PRIMARY KEY, revision INTEGER NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS storage_revision_insert AFTER INSERT ON storage_entries
    BEGIN
      INSERT INTO storage_revisions VALUES (NEW.namespace, 1)
      ON CONFLICT(namespace) DO UPDATE SET revision = revision + 1;
    END;
    CREATE TRIGGER IF NOT EXISTS storage_revision_update AFTER UPDATE ON storage_entries
    WHEN OLD.value IS NOT NEW.value OR OLD.deleted IS NOT NEW.deleted
    BEGIN
      INSERT INTO storage_revisions VALUES (NEW.namespace, 1)
      ON CONFLICT(namespace) DO UPDATE SET revision = revision + 1;
    END;
    CREATE TRIGGER IF NOT EXISTS storage_revision_delete AFTER DELETE ON storage_entries
    BEGIN
      INSERT INTO storage_revisions VALUES (OLD.namespace, 1)
      ON CONFLICT(namespace) DO UPDATE SET revision = revision + 1;
    END;
  `);
  if (
    database
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='task_runtime_runs'")
      .get()
  ) {
    execSchema(`
      CREATE TRIGGER IF NOT EXISTS task_run_revision_insert AFTER INSERT ON task_runtime_runs
      BEGIN
        INSERT INTO storage_revisions VALUES ('managed-task-runtime', 1)
        ON CONFLICT(namespace) DO UPDATE SET revision = revision + 1;
      END;
      CREATE TRIGGER IF NOT EXISTS task_run_revision_update AFTER UPDATE ON task_runtime_runs
      WHEN OLD.state IS NOT NEW.state OR OLD.session_id IS NOT NEW.session_id
        OR OLD.finished_at IS NOT NEW.finished_at
      BEGIN
        INSERT INTO storage_revisions VALUES ('managed-task-runtime', 1)
        ON CONFLICT(namespace) DO UPDATE SET revision = revision + 1;
      END;
      CREATE TRIGGER IF NOT EXISTS task_run_revision_delete AFTER DELETE ON task_runtime_runs
      BEGIN
        INSERT INTO storage_revisions VALUES ('managed-task-runtime', 1)
        ON CONFLICT(namespace) DO UPDATE SET revision = revision + 1;
      END;
    `);
  }
  const read = database.prepare('SELECT revision FROM storage_revisions WHERE namespace = ?');
  const watched = new Map();
  let timer = null;
  const revision = namespace => Number(read.get(namespace)?.revision || 0);
  let failed = false;
  const check = () => {
    try {
      for (const [namespace, previous] of watched) {
        const next = revision(namespace);
        if (next === previous) continue;
        watched.set(namespace, next);
        notify({ namespace, revision: next });
      }
      failed = false;
    } catch (error) {
      if (!failed) console.error('[StorageRevisions] Revision read failed; retrying:', error);
      failed = true;
    }
  };
  // Same-worker writes are checked after every request (see the worker loop). Commits by
  // other runtime generations sharing this WAL database append to its -wal file, so a
  // file watch (kqueue/inotify) replaces the old once-a-second revision poll. Directory
  // watches are not enough: macOS FSEvents does not report in-place page writes.
  const startCommitWatch = () => {
    let pending = null;
    let closed = false;
    let fileWatch = null;
    let dirWatch = null;
    let fallback = null;
    const schedule = () => {
      if (pending || closed) return;
      pending = setTimeout(() => {
        pending = null;
        check();
      }, 25);
      pending.unref?.();
    };
    const useFallback = error => {
      if (fallback || closed) return;
      console.warn('[StorageRevisions] Commit watch unavailable; using slow fallback:', error);
      fallback = setInterval(check, 5000);
      fallback.unref?.();
    };
    const wal = databasePath ? databasePath + "-wal" : null;
    const arm = () => {
      if (closed || !wal) return;
      fileWatch?.close();
      fileWatch = null;
      try {
        fileWatch = fs.watch(wal, { persistent: false }, event => {
          schedule();
          // Checkpoint truncation keeps the inode; a replaced file needs a new watch.
          if (event === 'rename') setImmediate(arm);
        });
        fileWatch.on('error', () => setImmediate(arm));
        dirWatch?.close();
        dirWatch = null;
      } catch (error) {
        if (error?.code !== 'ENOENT') return useFallback(error);
        // No -wal yet: wait for the first writer to create it.
        if (!dirWatch) {
          try {
            const base = path.basename(wal);
            dirWatch = fs.watch(path.dirname(wal), { persistent: false }, (_event, file) => {
              if (String(file || '') === base) {
                schedule();
                setImmediate(arm);
              }
            });
          } catch (dirError) {
            useFallback(dirError);
          }
        }
      }
    };
    if (wal) arm();
    else useFallback(new Error('no database file'));
    return {
      close() {
        closed = true;
        clearTimeout(pending);
        fileWatch?.close();
        dirWatch?.close();
        if (fallback) clearInterval(fallback);
      },
    };
  };
  return {
    watch(namespace, enabled) {
      if (typeof namespace !== 'string' || !namespace || namespace.length > 256)
        throw new Error('Invalid storage subscription namespace');
      if (enabled) {
        if (!watched.has(namespace) && watched.size >= 64)
          throw new Error('Storage subscription limit reached');
        if (!watched.has(namespace)) watched.set(namespace, revision(namespace));
        if (!timer) timer = startCommitWatch();
      } else {
        watched.delete(namespace);
        if (!watched.size && timer) {
          timer.close();
          timer = null;
        }
      }
      return revision(namespace);
    },
    check,
  };
};
