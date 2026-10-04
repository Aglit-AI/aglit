import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (path: string) => { exec(sql: string): void; close(): void };
};
import type { Worker } from 'node:worker_threads';

import { SqliteStorageBackend } from './sqlite-storage-backend';

describe('SqliteStorageBackend', () => {
  const backends: SqliteStorageBackend[] = [];
  const roots = new Set<string>();
  const createBackend = (userData: string) => {
    roots.add(userData);
    const backend = new SqliteStorageBackend(userData);
    backends.push(backend);
    return backend;
  };

  afterEach(async () => {
    await Promise.all(backends.splice(0).map(backend => backend.close()));
    for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
    roots.clear();
  });

  it('shares watches and delivers committed changes from a second runtime', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sqlite-watch-'));
    const reader = createBackend(root);
    const writer = createBackend(root);
    const changed = jest.fn();
    const release = await reader.subscribe('tasks', changed);
    let resolve!: () => void;
    const observed = new Promise<void>(r => {
      resolve = r;
    });
    const secondRelease = await reader.subscribe('tasks', resolve);
    await writer.put('tasks', 'task:one', { id: 'one' });
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        observed,
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error('Cross-runtime notification missing')), 4000);
        }),
      ]);
      expect(changed).toHaveBeenCalledTimes(1);
      await expect(reader.get('tasks', 'task:one')).resolves.toEqual({ id: 'one' });
    } finally {
      clearTimeout(timeout);
      release();
      secondRelease();
    }
  });

  it('coalesces concurrent reads while returning independently mutable results', async () => {
    const backend = createBackend(fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sqlite-reads-')));
    await backend.put('settings', 'value', { enabled: true });
    const worker = (backend as unknown as { worker: Worker }).worker;
    const post = jest.spyOn(worker, 'postMessage');
    const values = await Promise.all(
      Array.from({ length: 100 }, () => backend.get<{ enabled: boolean }>('settings', 'value'))
    );
    expect(post).toHaveBeenCalledTimes(1);
    values[0]!.enabled = false;
    expect(values[1]).toEqual({ enabled: true });
    post.mockClear();
    const lists = await Promise.all([backend.list('settings'), backend.list('settings')]);
    expect(post).toHaveBeenCalledTimes(1);
    lists[0].pop();
    expect(lists[1]).toEqual(['value']);
    post.mockClear();
    const entries = await Promise.all([
      backend.entries<{ enabled: boolean }>('settings'),
      backend.entries<{ enabled: boolean }>('settings'),
    ]);
    expect(post).toHaveBeenCalledTimes(1);
    entries[0][0][1].enabled = false;
    expect(entries[1][0][1]).toEqual({ enabled: true });
  });

  it('does not coalesce reads across a queued mutation or retain completed snapshots', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sqlite-order-'));
    const backend = createBackend(root);
    await backend.put('settings', 'value', 'before');
    const before = backend.get('settings', 'value');
    const write = backend.put('settings', 'value', 'after');
    const after = backend.get('settings', 'value');
    await expect(before).resolves.toBe('before');
    await write;
    await expect(after).resolves.toBe('after');
    const beforeDelete = backend.list('settings');
    const deletion = backend.delete('settings', 'value');
    const afterDelete = backend.list('settings');
    await expect(beforeDelete).resolves.toEqual(['value']);
    await deletion;
    await expect(afterDelete).resolves.toEqual([]);
    const otherRuntime = createBackend(root);
    await otherRuntime.put('settings', 'value', 'external');
    await expect(backend.get('settings', 'value')).resolves.toBe('external');
  });

  it('releases failed in-flight reads so a repaired namespace can be retried', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sqlite-read-retry-'));
    fs.writeFileSync(path.join(root, 'settings.json'), '{invalid');
    const backend = createBackend(root);
    const reads = await Promise.allSettled([
      backend.get('settings', 'value'),
      backend.get('settings', 'value'),
    ]);
    expect(reads.map(read => read.status)).toEqual(['rejected', 'rejected']);
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ value: 'repaired' }));
    await expect(backend.get('settings', 'value')).resolves.toBe('repaired');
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

  it('does not resurrect a deleted task when a legacy JSON file changes after migration', async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sqlite-deleted-task-'));
    const legacyPath = path.join(userData, 'tasks.json');
    fs.writeFileSync(legacyPath, JSON.stringify({ 'task:old': { id: 'old' } }));
    const backend = createBackend(userData);
    await expect(backend.get('tasks', 'task:old')).resolves.toEqual({ id: 'old' });
    await backend.delete('tasks', 'task:old');
    await backend.close();

    fs.writeFileSync(legacyPath, JSON.stringify({ 'task:old': { id: 'old' } }));
    const later = new Date(Date.now() + 10_000);
    fs.utimesSync(legacyPath, later, later);

    const restarted = createBackend(userData);
    await expect(restarted.get('tasks', 'task:old')).resolves.toBeNull();
    await expect(restarted.list('tasks', 'task:')).resolves.toEqual([]);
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

  it('retries a durable transaction when a writer outlives busy_timeout', async () => {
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

  it('preserves supervisor snapshots and deletions across a draining writer lock', async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sqlite-state-busy-'));
    const backend = createBackend(userData);
    await backend.put('deploy', 'runtime-generations', { revision: 1 });
    const writer = new DatabaseSync(path.join(userData, 'storage-v2.sqlite'));
    try {
      for (const operation of [
        () => backend.put('deploy', 'runtime-generations', { revision: 2 }),
        () => backend.delete('deploy', 'runtime-generations'),
      ]) {
        writer.exec('BEGIN IMMEDIATE');
        let released = false;
        const release = setTimeout(() => { writer.exec('COMMIT'); released = true; }, 5200);
        try {
          await expect(operation()).resolves.toBeUndefined();
        } finally {
          clearTimeout(release);
          if (!released) writer.exec('ROLLBACK');
        }
      }
      await expect(backend.get('deploy', 'runtime-generations')).resolves.toBeNull();
    } finally {
      writer.close();
    }
  }, 30_000);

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
