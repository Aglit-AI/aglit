import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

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
