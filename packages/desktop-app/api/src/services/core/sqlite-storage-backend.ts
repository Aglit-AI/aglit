import type { TaskListPage, TaskListQuery } from './task-list-query';
import type { TaskCapacityQuery, TaskCapacityPage, AuthorizedTaskDiscoveryQuery, TaskDiscoveryPage } from './task-discovery-query';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Worker } from 'node:worker_threads';
import { PathManager } from '../../utils/path-manager';

type StorageOperation =
  | 'get'
  | 'put'
  | 'delete'
  | 'list'
  | 'entries'
  | 'health'
  | 'watch'
  | 'task-runtime'
  | 'task-list'
  | 'email-routing'
  | 'task-discovery'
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

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  operation: StorageOperation;
  namespace: string;
  startedAt: number;
  flight: StorageFlight | null;
};

type WorkerResponse = {
  change?: { namespace: string; revision: number };
  id?: number;
  ready?: boolean;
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

export class SqliteStorageBackend {
  private readonly worker: Worker;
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
  private readonly ready: Promise<void>;
  private failure: Error | null = null;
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
    databasePath = path.join(userDataRoot, 'storage-v2.sqlite')
  ) {
    this.ready = new Promise<void>((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    // A native-module load failure can happen before the first request is made.
    // Keep it observable to callers without creating a process-level unhandled rejection.
    void this.ready.catch(() => undefined);
    const betterSqlitePath = resolveBetterSqlitePath();
    this.worker = new Worker(resolveStorageWorkerPath(), {
      workerData: {
        databasePath,
        // Electron's main process adds packaged module lookup paths that plain
        // worker_threads do not inherit. Resolve the native entry point here.
        betterSqlitePath,
        betterSqliteNativePath: resolveBetterSqliteNativePath(betterSqlitePath),
      },
    });
    this.worker.unref();
    this.worker.on('message', (response: WorkerResponse) => this.handleResponse(response));
    this.worker.on('error', error => this.fail(error));
    this.worker.on('exit', code => {
      if (code !== 0) this.fail(new Error(`SQLite storage worker exited with code ${code}`));
    });
  }

  async get<T>(namespace: string, key: string): Promise<T | null> {
    const serialized = await this.request('get', namespace, { key });
    return typeof serialized === 'string' ? (JSON.parse(serialized) as T) : null;
  }

  async put<T>(namespace: string, key: string, value: T): Promise<void> {
    await this.request('put', namespace, {
      key,
      value: JSON.stringify(value) ?? 'null',
      updatedAt: Date.now(),
    });
  }

  async delete(namespace: string, key: string): Promise<void> {
    await this.request('delete', namespace, { key, updatedAt: Date.now() });
  }

  async list(namespace: string, prefix?: string): Promise<string[]> {
    return [...((await this.request('list', namespace, { prefix })) as string[])];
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

  async health(): Promise<boolean> {
    return (await this.request('health', '', {})) === true;
  }

  async queryTaskDiscovery(query: AuthorizedTaskDiscoveryQuery): Promise<TaskDiscoveryPage> {
    return (await this.request('task-discovery', 'tasks', query)) as TaskDiscoveryPage;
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
    this.readyReject(error);
    for (const request of this.pending.values()) request.reject(error);
    this.pending.clear();
    this.reads.clear();
    this.changeListeners.clear();
    this.changeWatches.clear();
    this.worker.removeAllListeners();
    await this.worker.terminate();
  }

  private request(
    operation: StorageOperation,
    namespace: string,
    payload: Record<string, unknown>
  ): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(new Error('SQLite storage backend is closed'));
    }
    const isRead = operation === 'get' || operation === 'list' || operation === 'entries';
    const readKey = JSON.stringify([operation, payload.key, payload.prefix]);
    let namespaceReads = this.reads.get(namespace);
    if (isRead) {
      const existing = namespaceReads?.get(readKey);
      if (existing) return existing;
      if (!namespaceReads) {
        namespaceReads = new Map();
        this.reads.set(namespace, namespaceReads);
      }
    } else if (operation === 'put' || operation === 'delete') {
      // A read after a queued write must not join a read from before that write. The worker's
      // FIFO preserves ordering; detached readers still receive their original snapshot.
      this.reads.delete(namespace);
    }
    const result = this.ready.then(
      () =>
        new Promise((resolve, reject) => {
          if (this.failure) {
            reject(this.failure);
            return;
          }
          const id = this.nextRequestId++;
          const flight = this.diagnostics.begin(operation, namespace, this.pending.size + 1, payload);
          this.pending.set(id, {
            resolve,
            reject,
            operation,
            namespace,
            startedAt: performance.now(),
            flight,
          });
          if (this.pending.size === 256) {
            console.warn('[SqliteStorageBackend] Worker backlog reached 256 requests');
          }
          try {
            this.worker.postMessage({
              id,
              operation,
              namespace,
              legacyPath: path.join(this.userDataRoot, `${namespace}.json`),
              ...payload,
            });
            flight?.dispatched();
          } catch (error) {
            this.pending.delete(id);
            flight?.finish('error', undefined, this.pending.size);
            reject(error);
          }
        })
    );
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
    this.pending.delete(response.id);
    const durationMs = performance.now() - request.startedAt;
    if (durationMs >= 100) {
      console.warn(
        `[SqliteStorageBackend] Slow ${request.operation} for ${request.namespace || 'health'}: ${durationMs.toFixed(1)}ms (pending=${this.pending.size})`
      );
    }
    request.flight?.finish(response.error ? 'error' : 'ok', response.result, this.pending.size);
    if (response.error) request.reject(new Error(response.error));
    else request.resolve(response.result);
  }

  private fail(error: Error): void {
    if (this.failure) return;
    this.failure = error;
    this.readyReject(error);
    for (const request of this.pending.values()) request.reject(error);
    this.pending.clear();
    this.reads.clear();
  }
}
