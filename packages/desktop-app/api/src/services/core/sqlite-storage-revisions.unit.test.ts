import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
const { DatabaseSync } = require('node:sqlite');
const createRevisions = require('./sqlite-storage-revisions.cjs');

describe('committed storage revisions', () => {
  it('observes other connections, ignores no-op writes and rollback, and releases watches', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-revisions-'));
    const file = path.join(root, 'test.sqlite');
    const db = new DatabaseSync(file);
    const other = new DatabaseSync(file);
    const changed = jest.fn();
    jest.useFakeTimers();
    try {
      db.exec(
        'CREATE TABLE storage_entries(namespace TEXT, key TEXT, value TEXT, deleted INTEGER, PRIMARY KEY(namespace,key))'
      );
      const revisions = createRevisions(db, changed);
      revisions.watch('tasks', true);
      other.exec("INSERT INTO storage_entries VALUES('tasks','one','a',0)");
      jest.advanceTimersByTime(1000);
      expect(changed).toHaveBeenLastCalledWith({ namespace: 'tasks', revision: 1 });
      changed.mockClear();
      other.exec("UPDATE storage_entries SET value='a' WHERE key='one'");
      other.exec("BEGIN; UPDATE storage_entries SET value='b' WHERE key='one'; ROLLBACK");
      revisions.check();
      expect(changed).not.toHaveBeenCalled();
      other.exec("UPDATE storage_entries SET deleted=1 WHERE key='one'");
      revisions.check();
      expect(changed).toHaveBeenLastCalledWith({ namespace: 'tasks', revision: 2 });
      changed.mockClear();
      revisions.watch('tasks', false);
      other.exec("DELETE FROM storage_entries WHERE key='one'");
      jest.advanceTimersByTime(2000);
      expect(changed).not.toHaveBeenCalled();
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
      other.close();
      db.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
