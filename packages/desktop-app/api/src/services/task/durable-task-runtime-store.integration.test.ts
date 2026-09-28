/// <reference types="jest" />
/** @jest-environment node */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fork, type ChildProcess } from 'node:child_process';
import { SqliteStorageBackend } from '../core/sqlite-storage-backend';

type RunRow = {
  id: string;
  task_id: string;
  session_id: string | null;
  state: string;
  owner_id: string | null;
  provider_pid: number | null;
  resource_key: string | null;
  wait_reason: string | null;
  wait_condition: string | null;
};

const backends: SqliteStorageBackend[] = [];
const roots: string[] = [];
const processes: ProcessHarness[] = [];

class ProcessHarness {
  private readonly child: ChildProcess;
  private readonly pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  private nextRequestId = 1;
  readonly ready: Promise<void>;

  constructor(databasePath: string) {
    this.child = fork(
      path.join(__dirname, 'durable-task-runtime-store.process-harness.cjs'),
      [databasePath],
      { execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] }
    );
    this.ready = new Promise((resolve, reject) => {
      this.child.on('message', message => {
        const response = message as {
          ready?: boolean;
          fatal?: string;
          requestId?: number;
          result?: unknown;
          error?: string;
        };
        if (response.ready) {
          resolve();
          return;
        }
        if (response.fatal) {
          reject(new Error(response.fatal));
          return;
        }
        if (typeof response.requestId !== 'number') return;
        const request = this.pending.get(response.requestId);
        if (!request) return;
        this.pending.delete(response.requestId);
        if (response.error) request.reject(new Error(response.error));
        else request.resolve(response.result);
      });
      this.child.once('exit', code => {
        if (code && code !== 0) reject(new Error(`runtime harness exited with code ${code}`));
      });
    });
  }

  async request<T>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
    await this.ready;
    const requestId = this.nextRequestId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(requestId, {
        resolve: value => resolve(value as T),
        reject,
      });
      this.child.send({ requestId, action, payload });
    });
  }

  async close(): Promise<void> {
    if (!this.child.connected) return;
    await new Promise<void>(resolve => {
      this.child.once('exit', () => resolve());
      this.child.send({ close: true });
    });
  }
}

async function createBackend(databasePath?: string): Promise<SqliteStorageBackend> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-durable-task-'));
  roots.push(root);
  const backend = new SqliteStorageBackend(root, databasePath ?? path.join(root, 'runtime.sqlite'));
  backends.push(backend);
  expect(await backend.health()).toBe(true);
  return backend;
}

async function enqueue(
  backend: SqliteStorageBackend,
  id: string,
  priority: 0 | 1 | 2,
  triggerKey = `trigger:${id}`
): Promise<RunRow> {
  return backend.taskRuntime<RunRow>('run.enqueue', {
    id,
    taskId: `task:${id}`,
    sessionId: `session:${id}`,
    triggerKind: 'scenario',
    triggerKey,
    priority,
    now: 1_000,
    availableAt: 1_000,
  });
}

afterEach(async () => {
  await Promise.all(processes.splice(0).map(process => process.close()));
  await Promise.all(backends.splice(0).map(backend => backend.close()));
  await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true })));
});

describe('durable task runtime SQLite worker integration', () => {
  it('finds an older waiting run by session even when a bounded run list omits it', async () => {
    const backend = await createBackend();
    await backend.taskRuntime('run.enqueue', {
      id: 'older-run',
      taskId: 'older-task',
      sessionId: 'older-session',
      triggerKind: 'scenario',
      triggerKey: 'older-trigger',
      priority: 1,
      now: 1_000,
      availableAt: 1_000,
    });
    await backend.taskRuntime('run.enqueue', {
      id: 'newer-run',
      taskId: 'newer-task',
      sessionId: 'newer-session',
      triggerKind: 'scenario',
      triggerKey: 'newer-trigger',
      priority: 1,
      now: 2_000,
      availableAt: 2_000,
    });

    expect(await backend.taskRuntime<RunRow[]>('run.list', { limit: 1 })).toEqual([
      expect.objectContaining({ id: 'newer-run' }),
    ]);
    expect(
      await backend.taskRuntime<RunRow | null>('run.get-resumable-session', {
        sessionId: 'older-session',
      })
    ).toMatchObject({ id: 'older-run', state: 'waiting' });
  });

  it('pauses only the requested task across queued and owned runs without rewriting completed history', async () => {
    const backend = await createBackend();
    for (const id of ['queued', 'owned', 'finished', 'unrelated']) {
      await backend.taskRuntime('run.enqueue', {
        id,
        taskId: `task:${id}`,
        sessionId: `session:${id}`,
        triggerKind: 'scenario',
        triggerKey: id,
        priority: 1,
        now: 1000,
        availableAt: 1000,
      });
    }
    for (const id of ['owned', 'finished'])
      await backend.taskRuntime('run.claim-id', {
        runId: id,
        ownerId: 'older-runtime',
        now: 2000,
        expiresAt: 5000,
      });
    await backend.taskRuntime('run.finish', {
      runId: 'finished',
      ownerId: 'older-runtime',
      state: 'succeeded',
      now: 2100,
    });
    for (const id of ['queued', 'owned']) {
      expect(await backend.taskRuntime('run.pause-task', { taskId: `task:${id}`, now: 2200 })).toBe(
        1
      );
      expect(await backend.taskRuntime('run.pause-task', { taskId: `task:${id}`, now: 2300 })).toBe(
        0
      );
    }
    expect(
      await backend.taskRuntime('run.pause-task', { taskId: 'task:finished', now: 2300 })
    ).toBe(0);
    const rows = await backend.taskRuntime<RunRow[]>('run.list', { limit: 20 });
    const byId = Object.fromEntries(rows.map(row => [row.id, row]));
    for (const id of ['queued', 'owned']) {
      expect(byId[id]).toMatchObject({ state: 'paused', owner_id: null, wait_condition: null });
    }
    expect(byId.finished.state).toBe('succeeded');
    expect(byId.unrelated.state).toBe('waiting');
  });

  it('reads live employee capacity including queued and paused work without completed runs', async () => {
    const backend = await createBackend();
    for (const id of ['queued', 'starting', 'paused', 'finished']) await enqueue(backend, id, 1);
    for (const id of ['starting', 'paused', 'finished'])
      await backend.taskRuntime('run.claim-id', {
        runId: id,
        ownerId: 'capacity-owner',
        now: 2000,
        expiresAt: 5000,
      });
    await backend.taskRuntime('run.pause', {
      runId: 'paused',
      ownerId: 'capacity-owner',
      now: 2100,
    });
    await backend.taskRuntime('run.finish', {
      runId: 'finished',
      ownerId: 'capacity-owner',
      state: 'succeeded',
      eventKey: 'finished:succeeded',
      now: 2100,
    });
    const rows = await backend.taskRuntime<RunRow[]>('run.list-capacity', { limit: 500 });
    expect(rows.map(row => [row.id, row.state])).toEqual([
      ['paused', 'paused'],
      ['queued', 'waiting'],
      ['starting', 'starting'],
    ]);
    expect(await backend.taskRuntime<RunRow[]>('run.list-capacity', { limit: 1 })).toHaveLength(1);
  });

  it('migrates the pre-starting schema without losing queued runs', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-durable-legacy-'));
    roots.push(root);
    const databasePath = path.join(root, 'runtime.sqlite');
    const { DatabaseSync } = require('node:sqlite') as {
      DatabaseSync: new (filename: string) => {
        exec(sql: string): void;
        close(): void;
      };
    };
    const legacy = new DatabaseSync(databasePath);
    legacy.exec(`
      CREATE TABLE task_runtime_runs (
        id TEXT PRIMARY KEY, task_id TEXT NOT NULL, session_id TEXT,
        trigger_kind TEXT NOT NULL, trigger_key TEXT NOT NULL UNIQUE,
        priority INTEGER NOT NULL CHECK(priority IN (0, 1, 2)),
        state TEXT NOT NULL CHECK(state IN ('waiting', 'running', 'paused', 'succeeded', 'failed', 'cancelled')),
        payload TEXT, owner_id TEXT, lease_expires_at INTEGER, provider_pid INTEGER,
        available_at INTEGER NOT NULL, enqueued_at INTEGER NOT NULL, started_at INTEGER,
        finished_at INTEGER, attempt INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL
      );
      INSERT INTO task_runtime_runs(
        id, task_id, session_id, trigger_kind, trigger_key, priority, state,
        available_at, enqueued_at, updated_at
      ) VALUES ('legacy-waiting', 'task:legacy', 'session:legacy', 'scenario',
        'trigger:legacy', 0, 'waiting', 1000, 1000, 1000);
    `);
    legacy.close();

    const backend = await createBackend(databasePath);
    const claimed = await backend.taskRuntime<RunRow>('run.claim', {
      ownerId: 'new-generation',
      now: 2_000,
      expiresAt: 20_000,
    });
    expect(claimed).toMatchObject({
      id: 'legacy-waiting',
      state: 'starting',
      owner_id: 'new-generation',
      session_id: 'session:legacy',
    });
  });

  it('claims P0/P1/P2 in priority order and FIFO within a priority', async () => {
    const backend = await createBackend();
    await enqueue(backend, 'p2-first', 2);
    await enqueue(backend, 'p1-first', 1);
    await enqueue(backend, 'p0-first', 0);
    await enqueue(backend, 'p0-second', 0);

    const claimed: string[] = [];
    for (let index = 0; index < 4; index += 1) {
      const row = await backend.taskRuntime<RunRow>('run.claim', {
        ownerId: 'worker-a',
        now: 2_000,
        expiresAt: 20_000,
      });
      claimed.push(row.id);
    }
    expect(claimed).toEqual(['p0-first', 'p0-second', 'p1-first', 'p2-first']);
  });

  it('deduplicates trigger enqueue and completion notifications', async () => {
    const backend = await createBackend();
    const first = await enqueue(backend, 'original', 1, 'email:message-1');
    const duplicate = await enqueue(backend, 'duplicate', 0, 'email:message-1');
    expect(duplicate.id).toBe(first.id);

    const claims = await Promise.all([
      backend.taskRuntime<boolean>('notification.claim', { eventKey: 'run:completed' }),
      backend.taskRuntime<boolean>('notification.claim', { eventKey: 'run:completed' }),
    ]);
    expect(claims.filter(Boolean)).toHaveLength(1);
  });

  it('deduplicates active runs by task and session across distinct trigger keys', async () => {
    const backend = await createBackend();
    const first = await backend.taskRuntime<RunRow>('run.enqueue', {
      id: 'same-session-first',
      taskId: 'task:same-session',
      sessionId: 'session:same-session',
      triggerKind: 'manual',
      triggerKey: 'manual:first',
      priority: 0,
      now: 1_000,
    });
    const duplicate = await backend.taskRuntime<RunRow>('run.enqueue', {
      id: 'same-session-second',
      taskId: 'task:same-session',
      sessionId: 'session:same-session',
      triggerKind: 'manual',
      triggerKey: 'manual:second',
      priority: 0,
      now: 2_000,
    });

    expect(duplicate.id).toBe(first.id);
    const runs = await backend.taskRuntime<RunRow[]>('run.list', { limit: 10 });
    expect(runs.filter(run => run.task_id === 'task:same-session')).toHaveLength(1);
  });

  it('atomically rebinds a providerless wrapper run to its delegated chat session', async () => {
    const backend = await createBackend();
    await backend.taskRuntime<RunRow>('run.enqueue', {
      id: 'delegated-rebind',
      taskId: 'task:delegated-rebind',
      sessionId: 'task-task:delegated-rebind-delegated-rebind',
      triggerKind: 'manual',
      triggerKey: 'manual:delegated-rebind',
      priority: 0,
      now: 1_000,
    });

    expect(
      await backend.taskRuntime<boolean>('run.rebind-providerless-session', {
        runId: 'delegated-rebind',
        taskId: 'task:delegated-rebind',
        priorSessionId: 'task-task:delegated-rebind-delegated-rebind',
        sessionId: 'real-delegated-session',
        now: 2_000,
      })
    ).toBe(true);
    expect(
      await backend.taskRuntime<RunRow>('run.get', { runId: 'delegated-rebind' })
    ).toMatchObject({ session_id: 'real-delegated-session' });
  });

  it('requeues a dead provider even after its scheduler owner projection changed', async () => {
    const backend = await createBackend();
    await backend.taskRuntime<RunRow>('run.enqueue', {
      id: 'dead-provider-requeue',
      taskId: 'task:dead-provider-requeue',
      sessionId: 'session:dead-provider-requeue',
      triggerKind: 'manual',
      triggerKey: 'manual:dead-provider-requeue',
      priority: 0,
      now: 1_000,
    });
    await backend.taskRuntime<RunRow>('run.claim-id', {
      runId: 'dead-provider-requeue',
      ownerId: 'prior-owner',
      now: 1_100,
      expiresAt: 10_000,
    });
    await backend.taskRuntime<boolean>('run.attach-provider', {
      runId: 'dead-provider-requeue',
      ownerId: 'prior-owner',
      providerPid: 424242,
      sessionId: 'session:dead-provider-requeue',
      now: 1_200,
    });

    expect(
      await backend.taskRuntime<boolean>('run.requeue-dead-provider', {
        runId: 'dead-provider-requeue',
        taskId: 'task:dead-provider-requeue',
        sessionId: 'session:dead-provider-requeue',
        providerPid: 424242,
        now: 2_000,
      })
    ).toBe(true);
    expect(
      await backend.taskRuntime<RunRow>('run.get', { runId: 'dead-provider-requeue' })
    ).toMatchObject({ state: 'waiting', owner_id: null, provider_pid: null });
  });

  it('lets a replacement generation claim the existing waiting run returned by trigger dedupe', async () => {
    const backend = await createBackend();
    const original = await enqueue(backend, 'generation-a', 0, 'time:scheduled-once');
    const recovered = await enqueue(backend, 'generation-b', 0, 'time:scheduled-once');
    expect(recovered).toMatchObject({
      id: original.id,
      session_id: original.session_id,
      state: 'waiting',
    });

    const claimed = await backend.taskRuntime<RunRow>('run.claim-id', {
      runId: recovered.id,
      ownerId: 'generation-b',
      now: 2_000,
      expiresAt: 20_000,
    });
    expect(claimed).toMatchObject({
      id: original.id,
      session_id: original.session_id,
      state: 'starting',
      owner_id: 'generation-b',
    });
  });

  it('keeps a claimed run alive before provider PID assignment', async () => {
    const backend = await createBackend();
    await enqueue(backend, 'pre-pid', 0);
    const claimed = await backend.taskRuntime<RunRow>('run.claim-id', {
      runId: 'pre-pid',
      ownerId: 'generation-a',
      now: 5_000,
      expiresAt: 10_000,
    });
    expect(claimed.state).toBe('starting');
    expect(claimed.provider_pid).toBeNull();

    expect(await backend.taskRuntime<number>('run.recover-expired', { now: 9_999 })).toBe(0);
    const beforeExpiry = (await backend.taskRuntime<RunRow[]>('run.list', { limit: 10 }))[0];
    expect(beforeExpiry).toMatchObject({
      id: 'pre-pid',
      state: 'starting',
      owner_id: 'generation-a',
      session_id: 'session:pre-pid',
    });

    expect(await backend.taskRuntime<number>('run.recover-expired', { now: 10_001 })).toBe(1);
    const recovered = (await backend.taskRuntime<RunRow[]>('run.list', { limit: 10 }))[0];
    expect(recovered).toMatchObject({
      id: 'pre-pid',
      state: 'waiting',
      owner_id: null,
      session_id: 'session:pre-pid',
    });

    await backend.taskRuntime('run.claim-id', {
      runId: 'pre-pid',
      ownerId: 'generation-b',
      now: 11_000,
      expiresAt: 12_000,
    });
    expect(
      await backend.taskRuntime<boolean>('run.attach-provider', {
        runId: 'pre-pid',
        ownerId: 'generation-b',
        providerPid: 42_424,
        now: 11_100,
      })
    ).toBe(true);
    expect(await backend.taskRuntime<number>('run.recover-expired', { now: 12_001 })).toBe(1);
    const providerRecovery = (await backend.taskRuntime<RunRow[]>('run.list', { limit: 10 }))[0];
    expect(providerRecovery).toMatchObject({
      id: 'pre-pid',
      state: 'waiting',
      owner_id: null,
      provider_pid: null,
    });
  });

  it('idempotently accepts a provider PID attached concurrently by recovery', async () => {
    const backend = await createBackend();
    await enqueue(backend, 'concurrent-provider-attach', 0);
    await backend.taskRuntime('run.claim-id', {
      runId: 'concurrent-provider-attach',
      ownerId: 'generation-a',
      now: 2_000,
      expiresAt: 10_000,
    });

    expect(
      await backend.taskRuntime<boolean>('run.attach-provider-for-run', {
        runId: 'concurrent-provider-attach',
        taskId: 'task:concurrent-provider-attach',
        sessionId: 'session:concurrent-provider-attach',
        ownerId: 'generation-a',
        providerPid: 42_425,
        expectedProviderPid: null,
        now: 2_100,
      })
    ).toBe(true);

    // The scheduler and provider startup race on this write. A provider must be able to
    // idempotently confirm its own PID even when its pre-read still observed a null slot.
    expect(
      await backend.taskRuntime<boolean>('run.attach-provider-for-run', {
        runId: 'concurrent-provider-attach',
        taskId: 'task:concurrent-provider-attach',
        sessionId: 'session:concurrent-provider-attach',
        ownerId: 'generation-a',
        providerPid: 42_425,
        expectedProviderPid: null,
        now: 2_101,
      })
    ).toBe(true);

    expect(
      await backend.taskRuntime<boolean>('run.attach-provider-for-run', {
        runId: 'concurrent-provider-attach',
        taskId: 'task:concurrent-provider-attach',
        sessionId: 'session:concurrent-provider-attach',
        ownerId: 'generation-a',
        providerPid: 42_426,
        expectedProviderPid: null,
        now: 2_102,
      })
    ).toBe(false);
  });

  it('persists pause and resumes through the FIFO queue without losing session identity', async () => {
    const backend = await createBackend();
    await enqueue(backend, 'paused-run', 1);
    await backend.taskRuntime('run.claim-id', {
      runId: 'paused-run',
      ownerId: 'worker-a',
      now: 2_000,
      expiresAt: 5_000,
    });
    expect(
      await backend.taskRuntime<boolean>('run.pause', {
        runId: 'paused-run',
        ownerId: 'worker-a',
        now: 2_100,
      })
    ).toBe(true);
    expect(
      await backend.taskRuntime<RunRow | null>('run.claim', {
        ownerId: 'worker-b',
        now: 2_200,
        expiresAt: 5_000,
      })
    ).toBeNull();
    expect(
      await backend.taskRuntime<boolean>('run.resume', {
        runId: 'paused-run',
        now: 2_300,
        availableAt: 2_300,
      })
    ).toBe(true);
    const resumed = await backend.taskRuntime<RunRow>('run.claim', {
      ownerId: 'worker-b',
      now: 2_301,
      expiresAt: 6_000,
    });
    expect(resumed).toMatchObject({
      id: 'paused-run',
      state: 'starting',
      owner_id: 'worker-b',
      session_id: 'session:paused-run',
    });
  });

  it('explicitly resumes a cancelled provider run without replacing its run or session', async () => {
    const backend = await createBackend();
    await enqueue(backend, 'cancelled-provider-run', 1);
    await backend.taskRuntime('run.claim-id', {
      runId: 'cancelled-provider-run',
      ownerId: 'retired-generation',
      now: 2_000,
      expiresAt: 5_000,
    });
    expect(
      await backend.taskRuntime<{ changed: boolean }>('run.finish', {
        runId: 'cancelled-provider-run',
        ownerId: 'retired-generation',
        state: 'cancelled',
        eventKey: 'cancelled-provider-run:cancelled',
        now: 2_100,
      })
    ).toMatchObject({ changed: true });

    expect(
      await backend.taskRuntime<boolean>('run.resume', {
        runId: 'cancelled-provider-run',
        now: 2_200,
        availableAt: 2_200,
      })
    ).toBe(true);
    const resumed = await backend.taskRuntime<RunRow>('run.claim-id', {
      runId: 'cancelled-provider-run',
      ownerId: 'active-generation',
      now: 2_201,
      expiresAt: 6_000,
    });
    expect(resumed).toMatchObject({
      id: 'cancelled-provider-run',
      state: 'starting',
      owner_id: 'active-generation',
      session_id: 'session:cancelled-provider-run',
    });
  });

  it('converges only terminal failure states to successful persisted run truth', async () => {
    const backend = await createBackend();
    await enqueue(backend, 'terminal-success-convergence', 1);
    await backend.taskRuntime('run.set-state', {
      runId: 'terminal-success-convergence',
      state: 'cancelled',
    });

    await expect(
      backend.taskRuntime<boolean>('run.converge-success', {
        runId: 'terminal-success-convergence',
      })
    ).resolves.toBe(true);
    await expect(
      backend.taskRuntime<RunRow>('run.get', { runId: 'terminal-success-convergence' })
    ).resolves.toMatchObject({ state: 'succeeded' });

    await enqueue(backend, 'paused-success-convergence', 1);
    await backend.taskRuntime('run.set-state', {
      runId: 'paused-success-convergence',
      state: 'paused',
    });
    await expect(
      backend.taskRuntime<boolean>('run.converge-success', {
        runId: 'paused-success-convergence',
      })
    ).resolves.toBe(false);
    await expect(
      backend.taskRuntime<RunRow>('run.get', { runId: 'paused-success-convergence' })
    ).resolves.toMatchObject({ state: 'paused' });
  });

  it('serializes claims and notification idempotency across real child processes', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-durable-shared-'));
    roots.push(root);
    const databasePath = path.join(root, 'runtime.sqlite');
    const first = new ProcessHarness(databasePath);
    const second = new ProcessHarness(databasePath);
    processes.push(first, second);
    await Promise.all([first.ready, second.ready]);

    expect(
      await first.request('lease.acquire', {
        resourceKey: 'device:iphone',
        ownerId: 'worker-a',
        runId: 'run-a',
        now: 1_000,
        expiresAt: 5_000,
      })
    ).not.toBeNull();
    expect(
      await second.request('lease.acquire', {
        resourceKey: 'device:iphone',
        ownerId: 'worker-b',
        runId: 'run-b',
        now: 2_000,
        expiresAt: 6_000,
      })
    ).toBeNull();
    expect(
      await second.request('lease.acquire', {
        resourceKey: 'device:iphone',
        ownerId: 'worker-b',
        runId: 'run-b',
        now: 5_001,
        expiresAt: 9_000,
      })
    ).not.toBeNull();

    await first.request('run.enqueue', {
      id: 'process-run',
      taskId: 'process-task',
      sessionId: 'process-session',
      triggerKind: 'scenario',
      triggerKey: 'process-trigger',
      priority: 0,
      now: 10_000,
      availableAt: 10_000,
    });
    const runClaims = await Promise.all([
      first.request<RunRow | null>('run.claim-id', {
        runId: 'process-run',
        ownerId: 'worker-a',
        now: 11_000,
        expiresAt: 20_000,
      }),
      second.request<RunRow | null>('run.claim-id', {
        runId: 'process-run',
        ownerId: 'worker-b',
        now: 11_000,
        expiresAt: 20_000,
      }),
    ]);
    expect(runClaims.filter(Boolean)).toHaveLength(1);
    expect(runClaims.find(Boolean)?.state).toBe('starting');

    const notificationClaims = await Promise.all([
      first.request<boolean>('notification.claim', { eventKey: 'process-run:completed' }),
      second.request<boolean>('notification.claim', { eventKey: 'process-run:completed' }),
    ]);
    expect(notificationClaims.filter(Boolean)).toHaveLength(1);

    const finishResults = await Promise.all([
      first.request<{ changed: boolean }>('run.finish', {
        runId: 'process-run',
        ownerId: runClaims.find(Boolean)?.owner_id,
        state: 'succeeded',
        eventKey: 'process-run:succeeded',
        notificationKey: 'process-run:completion-notification',
        now: 12_000,
      }),
      second.request<{ changed: boolean }>('run.finish', {
        runId: 'process-run',
        ownerId: runClaims.find(Boolean)?.owner_id,
        state: 'succeeded',
        eventKey: 'process-run:succeeded',
        notificationKey: 'process-run:completion-notification',
        now: 12_000,
      }),
    ]);
    expect(finishResults.filter(result => result.changed)).toHaveLength(1);
    const finishedRuns = await first.request<RunRow[]>('run.list', { limit: 10 });
    expect(finishedRuns[0]).toMatchObject({
      id: 'process-run',
      state: 'succeeded',
      owner_id: null,
    });
  });

  it('serializes physical iPhone providers and resumes the original durable run', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-iphone-lease-'));
    roots.push(root);
    const databasePath = path.join(root, 'runtime.sqlite');
    const first = new ProcessHarness(databasePath);
    const second = new ProcessHarness(databasePath);
    processes.push(first, second);
    await Promise.all([first.ready, second.ready]);

    const resourceKey = 'physical_iphone:00000000-0000000000000000';
    for (const [id, taskId, sessionId, triggerKey] of [
      ['iphone-run-a', 'iphone-task-a', 'iphone-session-a', 'iphone-trigger-a'],
      ['iphone-run-b', 'iphone-task-b', 'iphone-session-b', 'iphone-trigger-b'],
    ]) {
      await first.request('run.enqueue', {
        id,
        taskId,
        sessionId,
        triggerKind: 'scenario',
        triggerKey,
        priority: 0,
        resourceKey,
        now: 1_000,
        availableAt: 1_000,
      });
    }

    const ownerA = 'generation-a';
    // Both providers are launched by the same scheduler generation in production. The
    // resource lease must therefore be exclusive by durable run, not merely by owner id.
    const ownerB = ownerA;
    expect(
      await first.request<RunRow>('run.claim-id', {
        runId: 'iphone-run-a',
        ownerId: ownerA,
        now: 2_000,
        expiresAt: 20_000,
      })
    ).toMatchObject({
      id: 'iphone-run-a',
      session_id: 'iphone-session-a',
      state: 'starting',
      owner_id: ownerA,
      resource_key: resourceKey,
    });
    expect(
      await first.request<boolean>('run.attach-provider', {
        runId: 'iphone-run-a',
        ownerId: ownerA,
        providerPid: 41_001,
        sessionId: 'iphone-session-a',
        now: 2_100,
      })
    ).toBe(true);
    expect(
      await second.request<RunRow | null>('run.claim-id', {
        runId: 'iphone-run-b',
        ownerId: ownerB,
        now: 2_200,
        expiresAt: 20_000,
      })
    ).toBeNull();
    expect(
      await second.request<boolean>('run.wait-for-resource', {
        runId: 'iphone-run-b',
        reason: 'Waiting for the physical iPhone',
        now: 2_300,
      })
    ).toBe(true);

    expect(
      await first.request<boolean>('run.pause-until', {
        runId: 'iphone-run-a',
        ownerId: ownerA,
        reason: 'Waiting for prerequisite task',
        condition: { type: 'task_completed', task_id: 'prerequisite-task' },
        resourceKey,
        now: 2_400,
      })
    ).toBe(true);
    const paused = (await first.request<RunRow[]>('run.list', { limit: 10 })).find(
      run => run.id === 'iphone-run-a'
    );
    expect(paused).toMatchObject({
      state: 'paused',
      owner_id: null,
      provider_pid: null,
      resource_key: resourceKey,
      wait_reason: 'Waiting for prerequisite task',
    });

    expect(
      await second.request<boolean>('run.resume', {
        runId: 'iphone-run-b',
        now: 2_500,
        availableAt: 2_500,
      })
    ).toBe(true);
    const claimedB = await second.request<RunRow>('run.claim-id', {
      runId: 'iphone-run-b',
      ownerId: ownerB,
      now: 2_501,
      expiresAt: 20_000,
    });
    expect(claimedB).toMatchObject({
      id: 'iphone-run-b',
      session_id: 'iphone-session-b',
      state: 'starting',
      owner_id: ownerB,
      resource_key: resourceKey,
    });
    expect(
      await second.request<boolean>('run.attach-provider', {
        runId: 'iphone-run-b',
        ownerId: ownerB,
        providerPid: 41_002,
        sessionId: 'iphone-session-b',
        now: 2_600,
      })
    ).toBe(true);
    expect(
      await second.request<{ changed: boolean }>('run.finish', {
        runId: 'iphone-run-b',
        ownerId: ownerB,
        state: 'succeeded',
        eventKey: 'iphone-run-b:succeeded',
        now: 2_700,
      })
    ).toMatchObject({ changed: true });

    expect(
      await first.request<boolean>('run.resume', {
        runId: 'iphone-run-a',
        now: 2_800,
        availableAt: 2_800,
      })
    ).toBe(true);
    const resumedA = await first.request<RunRow>('run.claim-id', {
      runId: 'iphone-run-a',
      ownerId: 'generation-c',
      now: 2_801,
      expiresAt: 20_000,
    });
    expect(resumedA).toMatchObject({
      id: 'iphone-run-a',
      task_id: 'iphone-task-a',
      session_id: 'iphone-session-a',
      state: 'starting',
      owner_id: 'generation-c',
      resource_key: resourceKey,
    });
    const runs = await first.request<RunRow[]>('run.list', { limit: 10 });
    expect(runs.filter(run => run.task_id.startsWith('iphone-task-'))).toHaveLength(2);
  });
});
