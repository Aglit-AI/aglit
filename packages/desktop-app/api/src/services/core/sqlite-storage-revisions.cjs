'use strict';

// Revisions are committed in the same transaction as their records. Watching them is
// a point read, not a catalogue scan, and sees writes from other runtime generations.
module.exports = function createStorageRevisions(
  database,
  notify,
  execSchema = sql => database.exec(sql)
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
  return {
    watch(namespace, enabled) {
      if (typeof namespace !== 'string' || !namespace || namespace.length > 256)
        throw new Error('Invalid storage subscription namespace');
      if (enabled) {
        if (!watched.has(namespace) && watched.size >= 64)
          throw new Error('Storage subscription limit reached');
        if (!watched.has(namespace)) watched.set(namespace, revision(namespace));
        if (!timer) {
          timer = setInterval(check, 1000);
          timer.unref?.();
        }
      } else {
        watched.delete(namespace);
        if (!watched.size && timer) {
          clearInterval(timer);
          timer = null;
        }
      }
      return revision(namespace);
    },
    check,
  };
};
