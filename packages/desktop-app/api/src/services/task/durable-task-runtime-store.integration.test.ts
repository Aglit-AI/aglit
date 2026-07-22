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
      provider_pid: 42_424,
    });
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
  });
});
