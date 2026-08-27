import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { SqliteStorageBackend } from './sqlite-storage-backend';

describe('SqliteStorageBackend', () => {
  const backends: SqliteStorageBackend[] = [];
  const createBackend = (userData: string) => {
    const backend = new SqliteStorageBackend(userData);
    backends.push(backend);
    return backend;
  };

  afterEach(async () => {
    await Promise.all(backends.splice(0).map(backend => backend.close()));
  });

  it('lazily migrates legacy JSON and persists updates without rewriting it', async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sqlite-storage-'));
    const legacyPath = path.join(userData, 'tasks.json');
    fs.writeFileSync(
      legacyPath,
      JSON.stringify({ 'task:legacy': { id: 'legacy', status: 'running' } })
    );
    const legacyMtime = fs.statSync(legacyPath).mtimeMs;
    const backend = createBackend(userData);

    await expect(backend.get('tasks', 'task:legacy')).resolves.toEqual({
      id: 'legacy',
      status: 'running',
    });
    await backend.put('tasks', 'task:new', { id: 'new', status: 'pending' });
    await backend.delete('tasks', 'task:legacy');

    await expect(backend.list('tasks', 'task:')).resolves.toEqual(['task:new']);
    await expect(backend.entries('tasks', 'task:')).resolves.toEqual([
      ['task:new', { id: 'new', status: 'pending' }],
    ]);
    await expect(backend.get('tasks', 'task:legacy')).resolves.toBeNull();
    expect(fs.statSync(legacyPath).mtimeMs).toBe(legacyMtime);
  });

  it('discards a legacy whole-file chat cache instead of importing it', async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sqlite-chat-cache-'));
    const legacyPath = path.join(userData, 'chat-history-cache.json');
    fs.writeFileSync(
      legacyPath,
      JSON.stringify({ 'recent:v2:legacy': { response: { conversations: [{ id: 'old' }] } } })
    );
    const backend = createBackend(userData);

    await expect(backend.get('chat-history-cache', 'recent:v2:legacy')).resolves.toBeNull();
    expect(fs.existsSync(legacyPath)).toBe(false);

    await backend.put('chat-history-cache', 'recent:v2:current', { value: 'current' });
    await expect(backend.get('chat-history-cache', 'recent:v2:current')).resolves.toEqual({
      value: 'current',
    });
  });

  it('supports concurrent backend instances through WAL', async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sqlite-storage-wal-'));
    const first = createBackend(userData);
    const second = createBackend(userData);

    await Promise.all(
      Array.from({ length: 50 }, (_, index) =>
        (index % 2 === 0 ? first : second).put('tasks', `task:${index}`, { index })
      )
    );

    await expect(first.list('tasks', 'task:')).resolves.toHaveLength(50);
    await expect(second.get('tasks', 'task:49')).resolves.toEqual({ index: 49 });
  });

  it('retries a durable transaction when a draining generation outlives busy_timeout', async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sqlite-storage-busy-'));
    const databasePath = path.join(userData, 'storage-v2.sqlite');
    const backend = createBackend(userData);
    await expect(backend.health()).resolves.toBe(true);

    const drainingWriter = new DatabaseSync(databasePath);
    drainingWriter.exec('BEGIN IMMEDIATE');
    let writerReleased = false;
    const releaseWriter = setTimeout(() => {
      drainingWriter.exec('COMMIT');
      writerReleased = true;
    }, 5_200);
    try {
      await expect(
        backend.taskRuntime('run.enqueue', {
          id: 'run-after-busy-timeout',
          taskId: 'task-after-busy-timeout',
          sessionId: 'session-after-busy-timeout',
          triggerKind: 'manual',
          triggerKey: 'manual:run-after-busy-timeout',
          priority: 1,
          now: Date.now(),
        })
      ).resolves.toEqual(
        expect.objectContaining({
          id: 'run-after-busy-timeout',
          task_id: 'task-after-busy-timeout',
          state: 'waiting',
        })
      );
    } finally {
      clearTimeout(releaseWriter);
      if (!writerReleased) drainingWriter.exec('ROLLBACK');
      drainingWriter.close();
    }
  }, 15_000);

  it('migrates legacy task-run arrays into run-keyed entries', async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sqlite-task-runs-'));
    const namespace = 'task-runs/task-1';
    fs.mkdirSync(path.join(userData, 'task-runs'), { recursive: true });
    fs.writeFileSync(
      path.join(userData, 'task-runs', 'task-1.json'),
      JSON.stringify([
        { id: 'run-1', status: 'failed' },
        { id: 'run-2', status: 'succeeded' },
      ])
    );
    const backend = createBackend(userData);

    await expect(backend.entries(namespace, 'run:')).resolves.toEqual([
      ['run:run-1', { id: 'run-1', status: 'failed' }],
      ['run:run-2', { id: 'run-2', status: 'succeeded' }],
    ]);
  });
});
