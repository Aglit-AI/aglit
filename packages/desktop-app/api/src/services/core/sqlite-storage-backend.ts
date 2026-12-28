import type { TaskListPage, TaskListQuery } from './task-list-query';
import type { TaskCapacityQuery, TaskCapacityPage, AuthorizedTaskDiscoveryQuery, TaskDiscoveryPage } from './task-discovery-query';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Worker } from 'node:worker_threads';
import { PathManager } from '../../utils/path-manager';

type StorageOperation =
  | 'get'
  | 'put'
  | 'put-if-absent'
  | 'delete'
  | 'list'
  | 'list-latest-group'
  | 'entries'
  | 'health'
  | 'watch'
  | 'model-connections'
  | 'task-queue'
  | 'task-runtime'
  | 'task-list'
  | 'task-board'
  | 'email-routing'
  | 'task-discovery'
  | 'pending-requests'
  | 'task-capacity'
  | 'get-readonly'
  | 'entries-readonly';

type StorageFlight = {
  dispatched: () => void;
  finish: (status: 'ok' | 'error', result: unknown, pending: number) => void;
};
type BackendDiagnostics = {
  begin: (operation: string, namespace: string, pending: number, payload: Record<string, unknown>) => StorageFlight | null;
  projectEntries: <T>(namespace: string, rows: Array<[string, string]>, execute: () => T) => T;
};

// Same physical CJS module already packaged beside the storage worker.
const createBackendDiagnostics = require('./sqlite-storage-diagnostics.cjs')
  .createBackendDiagnostics as (options: { logDirectory: () => string }) => BackendDiagnostics;

const classifyStorageRequest = require('./sqlite-storage-request-scope.cjs') as (message: {
  operation: StorageOperation; namespace: string; action?: unknown; payload?: unknown;
}) => { read: boolean; scope: string; additionalScopes?: string[] };

// Hot, rarely-written namespaces whose point reads are served from a short in-process cache.
// Every local write and every worker change notification invalidates the cache immediately.
const BULK_SNAPSHOT_NAMESPACES = new Set(['security/remote-access']);
const BULK_SNAPSHOT_CACHE_MS = 5000;

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  operation: StorageOperation;
  namespace: string;
  startedAt: number;
  flight: StorageFlight | null;
  message: Record<string, unknown>;
};

type WorkerResponse = {
  change?: { namespace: string; revision: number };
  id?: number;
  ready?: boolean;
  needsLegacyImport?: boolean;
  workerReceivedAt?: number;
  workerSentAt?: number;
  result?: unknown;
  error?: string;
};

const isPackedAsarPath = (candidate: string): boolean =>
  candidate.includes(`${path.sep}app.asar${path.sep}`) &&
  !candidate.includes(`${path.sep}app.asar.unpacked${path.sep}`);

export const collectBetterSqlite3ModuleCandidates = (options?: {
  resolvedModulePath?: string | null;
  resourcesPath?: string | null;
  runtimeRoot?: string | null;
}): string[] => {
  const candidates: string[] = [];
  const addCandidate = (candidate: string | null | undefined): void => {
    if (!candidate || isPackedAsarPath(candidate) || candidates.includes(candidate)) {
      return;
    }
    candidates.push(candidate);
  };

  addCandidate(options?.resolvedModulePath ?? null);
  const resourcesPath = options?.resourcesPath?.trim();
  if (resourcesPath) {
    for (const appRoot of ['app.asar.unpacked', 'app']) {
      addCandidate(
        path.join(resourcesPath, appRoot, 'node_modules', 'better-sqlite3', 'lib', 'index.js')
      );
    }
  }
  const runtimeRoot = options?.runtimeRoot?.trim();
  if (runtimeRoot) {
    addCandidate(path.join(runtimeRoot, 'node_modules', 'better-sqlite3', 'lib', 'index.js'));
    addCandidate(
      path.join(
        runtimeRoot,
        'dist-electron',
        'runtime',
        'node_modules',
        'better-sqlite3',
        'lib',
        'index.js'
      )
    );
  }
  return candidates;
};

export const collectBetterSqlite3NativeCandidates = (moduleJsPath: string): string[] => {
  const sqliteRoot = path.resolve(path.dirname(moduleJsPath), '..');
  return [
    path.join(sqliteRoot, 'build', 'Release', 'better_sqlite3.node'),
    path.join(sqliteRoot, 'prebuilds', `${process.platform}-${process.arch}.node`),
    path.join(sqliteRoot, 'build', 'Debug', 'better_sqlite3.node'),
  ];
};

export const resolveBetterSqliteNativePath = (moduleJsPath: string): string | null =>
  collectBetterSqlite3NativeCandidates(moduleJsPath).find(candidate => fs.existsSync(candidate)) ??
  null;

export const resolveBetterSqlitePath = (): string => {
  let resolvedModulePath: string | null = null;
  let resolveError: unknown = null;
  try {
    resolvedModulePath = require.resolve('better-sqlite3');
  } catch (error) {
    resolveError = error;
  }

  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates = collectBetterSqlite3ModuleCandidates({
    resolvedModulePath,
    resourcesPath: resourcesPath ?? null,
    runtimeRoot: PathManager.getCanonicalRuntimeRoot() ?? null,
  });
  const resolved = candidates.find(candidate => fs.existsSync(candidate));
  if (resolved) {
    return resolved;
  }
  if (resolveError instanceof Error) {
    throw resolveError;
  }
  throw new Error(`better-sqlite3 module is missing from ${candidates.length} packaged locations`);
};

const resolveStorageWorkerPath = (): string => {
  const workerName = 'sqlite-storage-worker.cjs';
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates = [
    path.join(__dirname, workerName),
    // The Electron build bundles this backend into the electron directory,
    // while --copy-files keeps the worker beside the transpiled API sources.
    path.resolve(__dirname, '..', 'api', 'src', 'services', 'core', workerName),
    ...(resourcesPath
      ? ['app.asar.unpacked', 'app'].map(appRoot =>
          path.join(
            resourcesPath,
            appRoot,
            'dist-electron',
            'desktop-app',
            'api',
            'src',
            'services',
            'core',
            workerName
          )
        )
      : []),
  ];
  const resolved = candidates.find(candidate => fs.existsSync(candidate));
  if (resolved) return resolved;
  throw new Error(`SQLite storage worker is missing from ${candidates.length} packaged locations`);
};

// A crashed worker is replaced instead of failing the backend forever. In-flight
// requests still fail, and a worker that keeps crashing stays failed.
const WORKER_RESTART_WINDOW_MS = 10 * 60_000;
const WORKER_RESTART_LIMIT = 5;

export class SqliteStorageBackend {
  static openCommittedReader(userDataRoot: string): Pick<SqliteStorageBackend, 'get' | 'close'> {
    const backend = new SqliteStorageBackend(userDataRoot, undefined, true);
    return { get: backend.get.bind(backend), close: backend.close.bind(backend) };
  }

  private worker?: Worker;
  private readonly workerRestarts: number[] = [];
  // Keep tiny indexed lookups available while the bulk reader hydrates catalogues.
  // Both lanes are read-only; all durable mutations still use the single writer.
  private readonly readers = new Map<'point' | 'bulk', {
    worker: Worker;
    ready: Promise<void>;
    reject: (error: Error) => void;
  }>();
  private readonly scopeRequests = new Map<string, Promise<void>>();
  private mutations: Promise<void> = Promise.resolve();
  private readonly diagnostics = createBackendDiagnostics({
    logDirectory: () => PathManager.getHelperLogDirectory(),
  });
  private readonly pending = new Map<number, PendingRequest>();
  // Share only unfinished reads, never completed values. Other runtimes can write the same WAL
  // database, so a time-based cache here would hide their updates (including access revocation).
  private readonly reads = new Map<string, Map<string, Promise<unknown>>>();
  private nextRequestId = 1;
  private readyResolve!: () => void;
  private readyReject!: (error: Error) => void;
  private ready!: Promise<void>;
  private failure: Error | null = null;
  // Set once the backend stops replacing crashed workers. Health reports it so
  // the Dev watcher (or an agent) can restart the app instead of waiting on it.
  private gaveUp = false;

  /** True when storage failed and will not recover without restarting the app. */
  get permanentlyFailed(): boolean {
    return this.gaveUp && !this.closed;
  }
  private closed = false;
  private readonly changeListeners = new Map<string, Set<() => void>>();
  private readonly changeWatches = new Map<string, Promise<unknown>>();

  async subscribe(namespace: string, listener: () => void): Promise<() => void> {
    const callback = () => listener();
    let listeners = this.changeListeners.get(namespace);
    if (!listeners) {
      listeners = new Set();
      this.changeListeners.set(namespace, listeners);
    }
    listeners.add(callback);
    let watch = this.changeWatches.get(namespace);
    if (!watch) {
      watch = this.request('watch', namespace, { enabled: true });
      this.changeWatches.set(namespace, watch);
    }
    try {
      await watch;
    } catch (error) {
      listeners.delete(callback);
      if (!listeners.size && this.changeListeners.get(namespace) === listeners) {
        this.changeListeners.delete(namespace);
        this.changeWatches.delete(namespace);
      }
      throw error;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      listeners!.delete(callback);
      if (listeners!.size || this.changeListeners.get(namespace) !== listeners) return;
      this.changeListeners.delete(namespace);
      this.changeWatches.delete(namespace);
      void this.request('watch', namespace, { enabled: false }).catch(() => undefined);
    };
  }

  constructor(
    private readonly userDataRoot: string,
    private readonly databasePath = path.join(userDataRoot, 'storage-v2.sqlite'),
    private readonly readerOnly = false,
  ) {
    if (readerOnly) this.ready = Promise.resolve();
    else this.startWriter();
  }

  private startWriter(): void {
    this.ready = new Promise<void>((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    // A native-module load failure can happen before the first request is made.
    // Keep it observable to callers without creating a process-level unhandled rejection.
    void this.ready.catch(() => undefined);
    const betterSqlitePath = resolveBetterSqlitePath();
    const worker = new Worker(resolveStorageWorkerPath(), {
      workerData: {
        databasePath: this.databasePath,
        // Electron's main process adds packaged module lookup paths that plain
        // worker_threads do not inherit. Resolve the native entry point here.
        betterSqlitePath,
        betterSqliteNativePath: resolveBetterSqliteNativePath(betterSqlitePath),
      },
    });
    this.worker = worker;
    worker.unref();
    worker.on('message', (response: WorkerResponse) => {
      if (this.worker === worker) this.handleResponse(response);
    });
    worker.on('error', error => {
      if (this.worker === worker) this.fail(error);
    });
    worker.on('exit', code => {
      if (code !== 0 && this.worker === worker) this.fail(new Error(`SQLite storage worker exited with code ${code}`));
    });
  }

  private async getReadWorker(lane: 'point' | 'bulk'): Promise<Worker> {
    if (this.closed || this.failure) throw this.failure ?? new Error('SQLite storage backend is closed');
    let state = this.readers.get(lane);
    if (!state) {
      const betterSqlitePath = resolveBetterSqlitePath();
      const reader = new Worker(resolveStorageWorkerPath(), {
        workerData: {
          databasePath: this.databasePath,
          betterSqlitePath,
          betterSqliteNativePath: resolveBetterSqliteNativePath(betterSqlitePath),
          readOnly: true,
        },
      });
      let rejectReady!: (error: Error) => void;
      const ready = new Promise<void>((resolve, reject) => {
        rejectReady = reject;
        reader.on('message', (response: WorkerResponse) => {
          if (response.ready) resolve();
          else this.handleResponse(response);
        });
      });
      // Worker failure may precede the caller awaiting startup.
      void ready.catch(() => undefined);
      state = { worker: reader, ready, reject: rejectReady };
      this.readers.set(lane, state);
      reader.unref();
      reader.on('error', error => {
        if (this.readers.get(lane)?.worker === reader) this.fail(error);
      });
      reader.on('exit', code => {
        if (!this.closed && this.readers.get(lane)?.worker === reader)
          this.fail(new Error(`SQLite ${lane} read worker exited with code ${code}`));
      });
    }
    await state.ready;
    if (this.closed || this.failure) throw this.failure ?? new Error('SQLite storage backend is closed');
    return state.worker;
  }

  async get<T>(namespace: string, key: string, observe?: (value: T | null, bytes: number) => void): Promise<T | null> {
    const serialized = await this.getSerialized(namespace, key);
    const value = typeof serialized === 'string' ? JSON.parse(serialized) as T : null;
    if (observe) observe(value, typeof serialized === 'string' ? serialized.length * 2 : 0);
    return value;
  }

  private readonly snapshotCache = new Map<string, { serialized: unknown; expiresAt: number }>();
  private snapshotGeneration = 0;

  private async getSerialized(namespace: string, key: string): Promise<unknown> {
    if (this.readerOnly || !BULK_SNAPSHOT_NAMESPACES.has(namespace)) return this.request('get', namespace, { key });
    const cacheKey = `${namespace}\u0000${key}`;
    const cached = this.snapshotCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.serialized;
    const generation = this.snapshotGeneration;
    const serialized = await this.request('get', namespace, { key });
    if (generation === this.snapshotGeneration) {
      this.snapshotCache.set(cacheKey, { serialized, expiresAt: Date.now() + BULK_SNAPSHOT_CACHE_MS });
    }
    return serialized;
  }

  private invalidateSnapshot(namespace: string): void {
    if (!BULK_SNAPSHOT_NAMESPACES.has(namespace)) return;
    this.snapshotGeneration++;
    for (const cacheKey of this.snapshotCache.keys()) {
      if (cacheKey.startsWith(`${namespace}\u0000`)) this.snapshotCache.delete(cacheKey);
    }
  }

  async put<T>(namespace: string, key: string, value: T): Promise<number> {
    const serialized = JSON.stringify(value) ?? 'null';
    this.invalidateSnapshot(namespace);
    try {
      await this.request('put', namespace, {
        key,
        value: serialized,
        updatedAt: Date.now(),
      });
    } finally {
      this.invalidateSnapshot(namespace);
    }
    return serialized.length * 2;
  }

  async putIfAbsent<T>(namespace: string, key: string, value: T): Promise<void> {
    this.invalidateSnapshot(namespace);
    try {
      await this.request('put-if-absent', namespace, {
        key, value: JSON.stringify(value) ?? 'null', updatedAt: Date.now(),
      });
    } finally {
      this.invalidateSnapshot(namespace);
    }
  }

  async delete(namespace: string, key: string): Promise<void> {
    this.invalidateSnapshot(namespace);
    try {
      await this.request('delete', namespace, { key, updatedAt: Date.now() });
    } finally {
      this.invalidateSnapshot(namespace);
    }
  }

  async list(namespace: string, prefix?: string): Promise<string[]> {
    return [...((await this.request('list', namespace, { prefix })) as string[])];
  }

  /** Sorted keys under a prefix that share the newest key's first `groupLength` characters. */
  async listLatestGroup(namespace: string, prefix: string, groupLength: number): Promise<string[]> {
    return [...((await this.request('list-latest-group', namespace, { prefix, groupLength })) as string[])];
  }

  async entries<T>(namespace: string, prefix?: string): Promise<Array<[string, T]>> {
    const rows = (await this.request('entries', namespace, { prefix })) as Array<[string, string]>;
    return this.diagnostics.projectEntries(namespace, rows, () =>
      rows.map(([key, value]) => [key, JSON.parse(value) as T] as [string, T])
    );
  }

  private readonly taskSnapshots = new WeakMap<object, string>();
  private nextTaskSnapshot = 0;

  async queryTaskList<T>(tasks: T[], query: TaskListQuery): Promise<TaskListPage<T>> {
    let snapshot = this.taskSnapshots.get(tasks);
    if (!snapshot) {
      snapshot = String(++this.nextTaskSnapshot);
      this.taskSnapshots.set(tasks, snapshot);
    }
    const result = (await this.request('task-list', '', { snapshot, query })) as TaskListPage<T> & {
      missingSnapshot?: boolean;
    };
    if (!result.missingSnapshot) return result;
    return (await this.request('task-list', '', { snapshot, tasks, query })) as TaskListPage<T>;
  }

  async readPendingRequests<T>(targets: Array<{ employeeId: string; sessionId: string }>): Promise<T[]> {
    const rows = await this.request('pending-requests', 'tool-approvals', { targets }) as string[];
    return rows.map(row => JSON.parse(row) as T);
  }

  async health(): Promise<boolean> {
    return (await this.request('health', '', {})) === true;
  }

  async taskQueue(payload: Record<string,unknown>) {
    return this.request('task-queue', '', {payload});
  }

  async queryTaskDiscovery(query: AuthorizedTaskDiscoveryQuery): Promise<TaskDiscoveryPage> {
    return (await this.request('task-discovery', 'tasks', query)) as TaskDiscoveryPage;
  }

  async readTaskBoard<T>(taskIds?: string[]): Promise<T[]> {
    const rows = await this.request('task-board', 'tasks', {
      action: taskIds ? 'hydrate' : 'catalogue', ...(taskIds ? { taskIds } : {}),
    }) as string[];
    return rows.map(row => JSON.parse(row) as T);
  }

  async queryTaskCapacity(query: TaskCapacityQuery): Promise<TaskCapacityPage> {
    return (await this.request('task-capacity', 'tasks', query)) as TaskCapacityPage;
  }

  async readOnlyGet<T>(namespace: string, key: string): Promise<T | null> {
    const value = await this.request('get-readonly', namespace, { key });
    return value === null ? null : JSON.parse(value as string) as T;
  }

  async readOnlyEntries<T>(namespace: string, prefix: string): Promise<Array<[string, T]>> {
    const rows = await this.request('entries-readonly', namespace, { prefix }) as Array<[string, string]>;
    return rows.map(([key, value]) => [key, JSON.parse(value) as T]);
  }

  /** Execute a purpose-built durable task-runtime transaction in the shared WAL worker. */
  async modelConnections<T>(action: string, payload: Record<string, unknown>): Promise<T> {
    return await this.request('model-connections', '', { action, payload }) as T;
  }

  async taskRuntime<T>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
    return (await this.request('task-runtime', '', { action, payload })) as T;
  }

  async emailRouting<T>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
    return (await this.request('email-routing', 'tool-approvals', { action, payload })) as T;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const error = new Error('SQLite storage backend is closed');
    this.failure = error;
    this.readyReject?.(error);
    for (const reader of this.readers.values()) reader.reject(error);
    for (const request of this.pending.values()) request.reject(error);
    this.pending.clear();
    this.reads.clear();
    this.changeListeners.clear();
    this.changeWatches.clear();
    this.scopeRequests.clear();
    this.worker?.removeAllListeners();
    const readers = [...this.readers.values()];
    this.readers.clear();
    for (const reader of readers) reader.worker.removeAllListeners();
    await Promise.all([this.worker?.terminate(), ...readers.map(reader => reader.worker.terminate())]);
  }

  private request(
    operation: StorageOperation,
    namespace: string,
    payload: Record<string, unknown>
  ): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(new Error('SQLite storage backend is closed'));
    }
    if (this.readerOnly && operation !== 'get') {
      return Promise.reject(new Error('Standby storage only supports committed point reads'));
    }
    const isRead = operation === 'get' || operation === 'list' || operation === 'list-latest-group' ||
      operation === 'entries';
    const useReader = ['get', 'list', 'list-latest-group', 'entries', 'health', 'task-list', 'task-discovery', 'pending-requests',
      'task-capacity', 'task-board', 'get-readonly', 'entries-readonly'].includes(operation);
    const storageWrite = operation === 'put' || operation === 'put-if-absent' || operation === 'delete' ||
      (operation === 'task-runtime' && payload.action === 'task.advance-next-run');
    const writeNamespace = operation === 'task-runtime' && storageWrite
      ? String((payload.payload as Record<string, unknown> | undefined)?.namespace || '')
      : namespace;
    const readKey = isRead ? JSON.stringify([operation, payload.key, payload.prefix, payload.groupLength]) : '';
    let namespaceReads = isRead ? this.reads.get(namespace) : undefined;
    if (isRead) {
      const existing = namespaceReads?.get(readKey);
      if (existing) return existing;
      if (!namespaceReads) {
        namespaceReads = new Map();
        this.reads.set(namespace, namespaceReads);
      }
    } else if (storageWrite) {
      // Reads after a queued write must not join earlier reads. The namespace
      // barrier also keeps a later write behind an earlier reader's WAL snapshot.
      this.reads.delete(writeNamespace);
    }
    const { read, scope, additionalScopes = [] } = classifyStorageRequest({ operation, namespace, ...payload });
    const requestScopes: string[] = [scope, ...additionalScopes];
    const precedingRequest = Promise.all(requestScopes.map(key => this.scopeRequests.get(key)));
    const result = Promise.all([
      this.ready,
      precedingRequest,
      read ? undefined : this.mutations,
    ]).then(async () => {
      // The remote-auth row is a bulk snapshot (tens of MB on managed devices),
      // despite using get. It must not block tiny admission/settings lookups.
      const bulkSnapshot = namespace === 'security/remote-access';
      const pointRead = !bulkSnapshot &&
        (operation === 'get' || operation === 'list-latest-group' || operation === 'get-readonly' ||
          operation === 'health');
      const target = useReader ? await this.getReadWorker(this.readerOnly || pointRead ? 'point' : 'bulk') : this.worker;
      if (!target) throw new Error('SQLite writer is unavailable');
      if (this.closed || this.failure) throw this.failure ?? new Error('SQLite storage backend is closed');
      return new Promise((resolve, reject) => {
          if (this.failure) {
            reject(this.failure);
            return;
          }
          const id = this.nextRequestId++;
          const flight = this.readerOnly ? null : this.diagnostics.begin(operation, namespace, this.pending.size + 1, payload);
          const message = {
            id, operation, namespace,
            legacyPath: path.join(this.userDataRoot, `${namespace}.json`),
            ...payload,
          };
          this.pending.set(id, {
            resolve,
            reject,
            operation,
            namespace,
            startedAt: performance.now(),
            flight,
            message,
          });
          if (this.pending.size === 256) {
            console.warn('[SqliteStorageBackend] Worker backlog reached 256 requests');
          }
          try {
            const transferStartedAt = performance.now();
            target.postMessage(message);
            flight?.dispatched();
            const transferDurationMs = performance.now() - transferStartedAt;
            if (operation === 'task-list' && Array.isArray(payload.tasks) && transferDurationMs >= 50)
              console.warn(`[SqliteStorageBackend] Slow task-list transfer: ${transferDurationMs.toFixed(1)}ms (tasks=${payload.tasks.length})`);
          } catch (error) {
            this.pending.delete(id);
            flight?.finish('error', undefined, this.pending.size);
            reject(error);
          }
        });
    });
    const tail = result.then(() => undefined, () => undefined);
    if (!read) this.mutations = tail;
    for (const key of requestScopes) this.scopeRequests.set(key, tail);
    void tail.then(() => {
      for (const key of requestScopes) if (this.scopeRequests.get(key) === tail) this.scopeRequests.delete(key);
    });
    if (!isRead) return result;
    const group = namespaceReads!;
    const shared = result.finally(() => {
      if (group.get(readKey) === shared) group.delete(readKey);
      if (group.size === 0 && this.reads.get(namespace) === group) this.reads.delete(namespace);
    });
    group.set(readKey, shared);
    return shared;
  }

  private handleResponse(response: WorkerResponse): void {
    if (response.change) {
      this.invalidateSnapshot(response.change.namespace);
      for (const listener of this.changeListeners.get(response.change.namespace) ?? []) {
        try {
          listener();
        } catch (error) {
          console.warn('[SqliteStorageBackend] Change subscriber failed:', error);
        }
      }
      return;
    }
    if (response.ready) {
      this.readyResolve();
      return;
    }
    if (typeof response.id !== 'number') return;
    const request = this.pending.get(response.id);
    if (!request) return;
    if (response.needsLegacyImport) {
      if (!this.worker) {
        this.pending.delete(response.id);
        request.reject(new Error('Standby cannot import an uninitialized storage namespace'));
        return;
      }
      try { this.worker.postMessage(request.message); }
      catch (error) {
        this.pending.delete(response.id);
        request.reject(error instanceof Error ? error : new Error('SQLite worker request could not be posted'));
      }
      return;
    }
    this.pending.delete(response.id);
    const durationMs = performance.now() - request.startedAt;
    if (durationMs >= 100) {
      // Worker time includes its internal queue. Delivery includes main-thread stalls.
      const { workerReceivedAt, workerSentAt } = response;
      const timing = workerReceivedAt !== undefined && workerSentAt !== undefined
        ? ', beforeWorkerMs=' + (workerReceivedAt - request.startedAt).toFixed(1) +
          ', workerMs=' + (workerSentAt - workerReceivedAt).toFixed(1) +
          ', deliveryMs=' + (request.startedAt + durationMs - workerSentAt).toFixed(1)
        : '';
      // Namespace-less operations (task-runtime, model-connections) name their action;
      // labelling them all "health" hid which query was slow.
      const action = typeof request.message.action === 'string' ? request.message.action : '';
      console.warn(
        `[SqliteStorageBackend] Slow ${request.operation} for ${request.namespace || action || 'health'}: ${durationMs.toFixed(1)}ms (pending=${this.pending.size}${timing})`
      );
    }
    request.flight?.finish(response.error ? 'error' : 'ok', response.result, this.pending.size);
    if (response.error) request.reject(new Error(response.error));
    else request.resolve(response.result);
  }

  private fail(error: Error): void {
    if (this.failure || this.closed) return;
    this.failure = error;
    this.readyReject?.(error);
    for (const reader of this.readers.values()) reader.reject(error);
    for (const request of this.pending.values()) request.reject(error);
    this.pending.clear();
    this.reads.clear();
    if (!this.readerOnly) this.restartAfterFailure(error);
  }

  // Durable state lives in SQLite, so a fresh writer and fresh readers resume
  // from the database. Only the requests that were in flight are lost.
  private restartAfterFailure(error: Error): void {
    const now = Date.now();
    while (this.workerRestarts.length && now - this.workerRestarts[0] > WORKER_RESTART_WINDOW_MS) {
      this.workerRestarts.shift();
    }
    if (this.workerRestarts.length >= WORKER_RESTART_LIMIT) {
      console.error(
        `[SqliteStorageBackend] Storage worker failed ${WORKER_RESTART_LIMIT} times in ` +
          `${WORKER_RESTART_WINDOW_MS / 60_000} minutes; staying failed until restart:`,
        error.message
      );
      this.gaveUp = true;
      return;
    }
    this.workerRestarts.push(now);
    console.error('[SqliteStorageBackend] Storage worker failed; starting a replacement:', error.message);
    const stale = [this.worker, ...[...this.readers.values()].map(reader => reader.worker)];
    this.readers.clear();
    for (const worker of stale) {
      if (!worker) continue;
      worker.removeAllListeners();
      void worker.terminate().catch(() => undefined);
    }
    try {
      this.startWriter();
    } catch (startError) {
      console.error('[SqliteStorageBackend] Replacement storage worker could not start:', startError);
      this.gaveUp = true;
      return;
    }
    this.failure = null;
    // Restore the watch before reconciling writes that landed during the outage.
    this.changeWatches.clear();
    for (const [namespace, listeners] of this.changeListeners) {
      const watch = this.request('watch', namespace, { enabled: true });
      this.changeWatches.set(namespace, watch);
      void watch.then(
        () => {
          if (this.closed || this.changeWatches.get(namespace) !== watch) return;
          for (const listener of listeners) {
            try {
              listener();
            } catch (listenerError) {
              console.warn('[SqliteStorageBackend] Change subscriber failed:', listenerError);
            }
          }
        },
        watchError => {
          if (this.closed || this.changeWatches.get(namespace) !== watch) return;
          console.warn('[SqliteStorageBackend] Could not restore change watch:', watchError);
        }
      );
    }
  }
}
