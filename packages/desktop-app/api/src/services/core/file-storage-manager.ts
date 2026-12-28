import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import type { TaskCapacityQuery, TaskCapacityPage } from './task-discovery-query';
import type { TaskListPage, TaskListQuery } from './task-list-query';
import type { StorageInterface } from '@aglit-ai/types/storage-types';
import * as fs from 'fs';
import { promises as fsPromises } from 'fs';
import * as path from 'path';
import { singleton } from 'tsyringe';
import { PathManager } from '../../utils/path-manager';
import { SqliteStorageBackend } from './sqlite-storage-backend';
import type { RecoveryApprovalStore } from '@aglit-ai/runtime-api/node/approvals/native-mcp-recovery-gate';

const RENAME_RETRY_LIMIT = 6;
const RENAME_RETRY_DELAY_MS = 40;
const RETRYABLE_RENAME_ERRORS = new Set(['EPERM', 'EBUSY', 'EACCES', 'ENOENT']);
const RECENT_VALUE_CACHE_MAX_ENTRIES = 256;
const RECENT_VALUE_CACHE_MAX_BYTES = 8 * 1024 * 1024;
const RECENT_VALUE_CACHE_MAX_ENTRY_BYTES = 256 * 1024;
const STORAGE_DIAGNOSTIC_MIN_BYTES = 256 * 1024;
const STORAGE_DIAGNOSTIC_MAX_LOG_BYTES = 1024 * 1024;
const RECENT_DATABASE_CACHE_MAX_ENTRIES = 64;
const RECENT_DATABASE_CACHE_MAX_BYTES = 8 * 1024 * 1024;
// Keep this below typical session terminal snapshots so those large JSON files cannot evict
// tiny hot namespaces such as system-settings and oauth.
const RECENT_DATABASE_CACHE_MAX_ENTRY_BYTES = 256 * 1024;

// JSON key-value namespaces share the existing SQLite worker. Legacy `{namespace}.json` files are
// imported once, then SQLite is authoritative. Override with a comma-separated allowlist via
// AGLIT_SQLITE_STORAGE_NAMESPACES for tests or emergency rollback to JSON files.
const DEFAULT_SQLITE_STORAGE_NAMESPACES = '*';

type RecentValueEntry = { value: unknown; estimatedBytes: number };
type RecentDatabaseEntry = {
  value: Record<string, any>;
  bytes: number;
  mtimeMs: number;
  size: number;
};

const isRetryableRenameError = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const code = (error as NodeJS.ErrnoException).code;
  return typeof code === 'string' && RETRYABLE_RENAME_ERRORS.has(code);
};

const sleep = (ms: number): Promise<void> =>
  new Promise(resolve => {
    setTimeout(resolve, ms);
  });

/**
 * Rename with retry where transient lock errors can occur.
 */
async function renameWithRetry(
  src: string,
  dest: string,
  retries = RENAME_RETRY_LIMIT,
  delayMs = RENAME_RETRY_DELAY_MS
): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      await fsPromises.rename(src, dest);
      return;
    } catch (error) {
      lastError = error;
      if (attempt < retries && isRetryableRenameError(error)) {
        await sleep(delayMs * (attempt + 1));
        continue;
      }
      throw error;
    }
  }
  throw lastError ?? new Error('Failed to rename temporary file');
}

@singleton()
export class FileStorageManager implements StorageInterface {
  private static readonly sqliteBackends = new Map<string, SqliteStorageBackend>();
  private static readonly sqliteBackendOwners = new Map<string, number>();

  /** True when any shared SQLite backend in this process has stopped recovering. */
  static hasPermanentStorageFailure(): boolean {
    for (const backend of FileStorageManager.sqliteBackends.values())
      if (backend.permanentlyFailed) return true;
    return false;
  }
  private userDataRoot: string;
  private isElectronContext: boolean;
  private isDevelopment: boolean;
  private readonly suppressLogs: boolean;
  private readonly writeQueue = new Map<string, Promise<void>>();
  private readonly readQueue = new Map<string, Promise<Record<string, any> | null>>();
  private sqliteBackend: SqliteStorageBackend | null = null;
  private capacityReadView: FileStorageManager | null = null;
  private ownsSqliteBackend = false;
  private readonly sqliteNamespaces: ReadonlySet<string>;
  private readonly recentValues = new Map<string, RecentValueEntry>();
  private recentValueBytes = 0;
  private readonly recentDatabases = new Map<string, RecentDatabaseEntry>();
  private readonly databaseCacheEpoch = new Map<string, number>();
  private recentDatabaseBytes = 0;
  private storageDiagnosticWrite: Promise<void> = Promise.resolve();

  constructor() {
    // Detect environment
    this.isElectronContext = this.detectElectronContext();
    this.isDevelopment = process.env.NODE_ENV !== 'production';
    const verboseLogsEnabled = process.env.AGLIT_STORAGE_DEBUG === '1';
    const explicitSuppress =
      process.env.AGLIT_SUPPRESS_STORAGE_LOGS === '1' || process.env.AGLIT_CLI_EMBEDDED === '1';
    this.suppressLogs = !verboseLogsEnabled || explicitSuppress;

    // Initialize storage root path
    this.userDataRoot = this.initializeUserDataPath();
    this.ensureDirectory(this.userDataRoot);
    this.sqliteNamespaces = new Set(
      (process.env.AGLIT_SQLITE_STORAGE_NAMESPACES || DEFAULT_SQLITE_STORAGE_NAMESPACES)
        .split(',')
        .map(value => this.normalizeDatabaseName(value.trim()))
        .filter(Boolean)
    );

    if (!this.suppressLogs) {
      console.log('[FileStorageManager] Initialized with paths:', {
        isElectronContext: this.isElectronContext,
        isDevelopment: this.isDevelopment,
        userData: this.userDataRoot,
      });
    }
  }

  private detectElectronContext(): boolean {
    try {
      // Check if we're running in Electron by trying to access the app module
      const { app } = require('electron');
      return !!app;
    } catch {
      // Not in Electron context (standalone Node.js)
      return false;
    }
  }

  private initializeUserDataPath(): string {
    try {
      return PathManager.getUserDataPath();
    } catch (error) {
      console.warn('[StorageManager] PathManager.getUserDataPath() failed, falling back:', error);

      if (this.isElectronContext && !this.isDevelopment) {
        try {
          const { app } = require('electron');
          return app.getPath('userData');
        } catch (electronError) {
          console.warn('[StorageManager] Failed to get Electron userData path:', electronError);
        }
      }

      // Last resort fallback - should rarely be reached since PathManager handles this
      throw new Error(
        'FileStorageManager: PathManager.getUserDataPath() failed and no AGLIT_USER_DATA_PATH set'
      );
    }
  }

  // Path lookups on read paths ask for the same parents many times per request.
  // A directory confirmed within the last 2s is not re-checked.
  private readonly ensuredDirectories = new Map<string, number>();

  private ensureDirectory(targetPath: string): void {
    const now = Date.now();
    const ensuredAt = this.ensuredDirectories.get(targetPath);
    if (ensuredAt !== undefined && now - ensuredAt < 2000) return;
    try {
      if (!fs.existsSync(targetPath)) {
        fs.mkdirSync(targetPath, { recursive: true });
        if (!this.suppressLogs) {
          console.log(`[FileStorageManager] Created directory: ${targetPath}`);
        }
      }
      if (this.ensuredDirectories.size >= 4096) this.ensuredDirectories.clear();
      this.ensuredDirectories.set(targetPath, now);
    } catch (error) {
      console.error(`[FileStorageManager] Failed to create directory ${targetPath}:`, error);
    }
  }

  /**
   * Get the base userData directory for file operations that need direct filesystem access
   */
  get userDataPath(): string {
    return this.userDataRoot;
  }

  // ===============================
  // DATABASE-STYLE ASYNC STORAGE METHODS
  // ===============================

  /**
   * Get value from database by key
   * @param database Database name (becomes filename: {database}.json) - can include subdirectories
   * @param key Key within the database
   * @returns Promise resolving to value or null if not found
   */
  async get<T>(database: string, key: string): Promise<T | null> {
    try {
      const normalizedDatabase = this.normalizeDatabaseName(database);
      if (this.usesSqlite(normalizedDatabase)) {
        return await this.getSqliteBackend().get<T>(normalizedDatabase, key, normalizedDatabase === 'tasks'
          ? (value, bytes) => this.rememberValue(normalizedDatabase, key, value, bytes)
          : undefined);
      }
      const dbPath = path.join(this.userDataRoot, `${normalizedDatabase}.json`);

      const dbContent = await this.readDatabase(dbPath, database);
      if (!dbContent) return null;

      // Return value for key, or null if key doesn't exist
      return dbContent[key] || null;
    } catch (error) {
      console.error(`[FileStorageManager] Failed to get ${database}.${key}:`, error);
      if (this.usesSqlite(this.normalizeDatabaseName(database))) throw error;
      return null;
    }
  }

  /**
   * Put value into database by key
   * @param database Database name (becomes filename: {database}.json) - can include subdirectories
   * @param key Key within the database
   * @param value Value to store
   * @returns Promise resolving when complete
   */
  async put<T>(database: string, key: string, value: T): Promise<void> {
    try {
      const normalizedDatabase = this.normalizeDatabaseName(database);
      if (this.usesSqlite(normalizedDatabase)) {
        const bytes = await this.getSqliteBackend().put(normalizedDatabase, key, value);
        if (normalizedDatabase === 'tasks') this.rememberValue(normalizedDatabase, key, value, bytes);
        return;
      }
      const dbPath = path.join(this.userDataRoot, `${normalizedDatabase}.json`);
      if (!this.suppressLogs) {
        console.log(`[FileStorageManager] put() called - database: ${database}, key: ${key}`);
        console.log(`[FileStorageManager] Full path: ${dbPath}`);
      }

      await this.enqueueWrite(dbPath, async () => {
        // Ensure parent directory exists
        await fsPromises.mkdir(path.dirname(dbPath), { recursive: true });
        if (!this.suppressLogs) {
          console.log(`[FileStorageManager] Created directory: ${path.dirname(dbPath)}`);
        }

        const dbContent = (await this.readJsonObjectForWrite(dbPath, database)) ?? {};
        dbContent[key] = value;
        await this.persistJsonDatabase(dbPath, dbContent, `${database}.${key}`);
      });

      if (!this.suppressLogs) {
        console.log(`[FileStorageManager] Successfully saved ${database}.${key} to ${dbPath}`);
      }
    } catch (error) {
      console.error(`[FileStorageManager] Failed to put ${database}.${key}:`, error);
      throw error;
    }
  }

  /** Atomic legacy import: preserve existing values and deletion tombstones. */
  async putIfAbsent<T>(database: string, key: string, value: T): Promise<void> {
    const namespace = this.normalizeDatabaseName(database);
    if (!this.usesSqlite(namespace)) throw new Error('Atomic import requires SQLite storage');
    await this.getSqliteBackend().putIfAbsent(namespace, key, value);
    this.rememberValue(namespace, key, null, 0);
  }

  sqliteNamespace(database: string) {
    const namespace = this.normalizeDatabaseName(database);
    if (!this.usesSqlite(namespace)) throw new Error('Authoritative SQLite namespace unavailable');
    return {
      get: <T>(key: string) => this.get<T>(namespace, key),
      put: <T>(key: string, value: T) => this.put(namespace, key, value),
      putIfAbsent: <T>(key: string, value: T) => this.putIfAbsent(namespace, key, value),
    };
  }

  async delete(database: string, key: string): Promise<void> {
    try {
      const normalizedDatabase = this.normalizeDatabaseName(database);
      if (this.usesSqlite(normalizedDatabase)) {
        await this.getSqliteBackend().delete(normalizedDatabase, key);
        this.recentValues.delete(`${normalizedDatabase}\0${key}`);
        return;
      }
      const dbPath = path.join(this.userDataRoot, `${normalizedDatabase}.json`);

      await this.enqueueWrite(dbPath, async () => {
        const dbContent = await this.readJsonObjectForWrite(dbPath, database, {
          createIfMissing: false,
        });
        if (!dbContent) {
          if (!this.suppressLogs) {
            console.log(
              `[FileStorageManager] Database ${database} does not exist, delete is no-op`
            );
          }
          return;
        }
        delete dbContent[key];
        await this.persistJsonDatabase(dbPath, dbContent, `delete ${database}.${key}`);
      });

      if (!this.suppressLogs) {
        console.log(`[FileStorageManager] Deleted ${database}.${key}`);
      }
    } catch (error) {
      console.error(`[FileStorageManager] Failed to delete ${database}.${key}:`, error);
      throw error;
    }
  }

  /**
   * List keys with optional prefix
   * @param database Database name (becomes filename: {database}.json)
   * @param prefix Optional prefix to filter keys
   * @returns Promise resolving to array of keys
   */
  async list(database: string, prefix?: string): Promise<string[]> {
    try {
      const normalizedDatabase = this.normalizeDatabaseName(database);
      if (this.usesSqlite(normalizedDatabase)) {
        return await this.getSqliteBackend().list(normalizedDatabase, prefix);
      }
      const dbPath = path.join(this.userDataRoot, `${normalizedDatabase}.json`);

      const dbContent = await this.readDatabase(dbPath, database);
      if (!dbContent) return [];

      // Get all keys
      let keys = Object.keys(dbContent);

      // Filter by prefix if provided
      if (prefix) {
        keys = keys.filter(entryKey => entryKey.startsWith(prefix));
      }

      return keys;
    } catch (error) {
      console.error(`[FileStorageManager] Failed to list keys for ${database}:`, error);
      if (this.usesSqlite(this.normalizeDatabaseName(database))) throw error;
      return [];
    }
  }

  /**
   * Sorted keys under a prefix that share the newest key's first `groupLength`
   * characters, without reading the older history.
   */
  async listLatestGroup(database: string, prefix: string, groupLength: number): Promise<string[]> {
    const namespace = this.normalizeDatabaseName(database);
    if (this.usesSqlite(namespace))
      return this.getSqliteBackend().listLatestGroup(namespace, prefix, groupLength);
    const keys = (await this.list(database, prefix)).sort();
    const group = keys.at(-1)?.slice(0, groupLength);
    return group === undefined ? [] : keys.filter(key => key.startsWith(group));
  }

  // Index the reconciled snapshot, including code-owned tasks, without changing the
  // canonical file-compatible storage contract. SQL work stays off the API thread.
  async readTaskBoard<T>(taskIds?: string[]): Promise<T[]> {
    if (taskIds && taskIds.length > 100) throw new Error('Task board pages are limited to 100 tasks');
    if (this.usesSqlite('tasks')) return this.getSqliteBackend().readTaskBoard<T>(taskIds);
    if (taskIds) {
      const rows = await Promise.all(taskIds.map(id => this.get<T>('tasks', `task:${id}`)));
      return rows.flatMap(row => row === null ? [] : [row]) as T[];
    }
    return (await this.entries<T>('tasks', 'task:')).map(([, task]) => task);
  }

  async readPendingRequests<T>(targets: Array<{ employeeId: string; sessionId: string }>): Promise<T[]> {
    if (!this.usesSqlite('tool-approvals')) throw new Error('Pending request SQL storage unavailable');
    return this.getSqliteBackend().readPendingRequests<T>(targets);
  }

  async queryTaskList<T>(tasks: T[], query: TaskListQuery): Promise<TaskListPage<T>> {
    return this.getSqliteBackend().queryTaskList(tasks, query);
  }

  async taskQueue(payload: Record<string,unknown>) {
    return this.getSqliteBackend().taskQueue(payload);
  }

  async queryTaskDiscovery(query: import('./task-discovery-query').AuthorizedTaskDiscoveryQuery) {
    return this.getSqliteBackend().queryTaskDiscovery(query);
  }

  /** Subscribe to committed changes, including other processes sharing the WAL database.
   * This is internal invalidation only; callers must authorize every subsequent data read.
   */
  async subscribeNamespace(database: string, listener: () => void): Promise<() => void> {
    const namespace = this.normalizeDatabaseName(database);
    if (!this.usesSqlite(namespace)) throw new Error('Subscriptions require SQLite storage');
    return this.getSqliteBackend().subscribe(namespace, listener);
  }

  /** Server-derived inspection location only; never initializes or migrates a namespace. */
  getToolApprovalRecoveryStore(): RecoveryApprovalStore {
    const jsonPath = path.join(this.userDataRoot, 'tool-approvals.json');
    return {
      kind: this.usesSqlite('tool-approvals') ? 'sqlite' : 'json',
      filePath: this.usesSqlite('tool-approvals')
        ? path.join(this.userDataRoot, 'storage-v2.sqlite') : jsonPath,
      uncommitted: this.writeQueue.has(jsonPath),
    };
  }

  async entries<T>(database: string, prefix?: string): Promise<Array<[string, T]>> {
    try {
      const normalizedDatabase = this.normalizeDatabaseName(database);
      if (this.usesSqlite(normalizedDatabase)) {
        // Bulk reads are commonly used for task/session list enrichment. Caching every value here
        // retained entire historical databases (including multi-megabyte task-run snapshots).
        return this.getSqliteBackend().entries<T>(normalizedDatabase, prefix);
      }
      const dbPath = path.join(this.userDataRoot, `${normalizedDatabase}.json`);
      const content = await this.readDatabase(dbPath, database);
      if (!content) return [];
      return Object.entries(content)
        .filter(([key]) => !prefix || key.startsWith(prefix))
        .map(([key, value]) => [key, value as T]);
    } catch (error) {
      console.error(`[FileStorageManager] Failed to read entries for ${database}:`, error);
      if (this.usesSqlite(this.normalizeDatabaseName(database))) throw error;
      return [];
    }
  }

  private enqueueWrite(filePath: string, writer: () => Promise<void>): Promise<void> {
    // Bump the epoch so in-flight disk reads cannot cache a stale snapshot over a newer write.
    // Keep the current in-memory copy until persistJsonDatabase write-through replaces it; readers
    // wait on this queue and then validate mtime/size instead of blindly dropping the hot cache.
    this.databaseCacheEpoch.set(filePath, (this.databaseCacheEpoch.get(filePath) ?? 0) + 1);
    const previous = this.writeQueue.get(filePath) ?? Promise.resolve();
    const next = previous
      .catch(() => {
        // Keep queue progressing after failures.
      })
      .then(writer);

    this.writeQueue.set(filePath, next);

    return next.finally(() => {
      if (this.writeQueue.get(filePath) === next) {
        this.writeQueue.delete(filePath);
      }
    });
  }

  private async readDatabase(
    dbPath: string,
    database: string
  ): Promise<Record<string, any> | null> {
    const pending = this.readQueue.get(dbPath);
    if (pending) {
      return pending;
    }

    const activeWrite = this.writeQueue.get(dbPath);
    const readEpoch = this.databaseCacheEpoch.get(dbPath) ?? 0;
    const readPromise = (async () => {
      if (activeWrite) {
        await activeWrite.catch(() => {
          // The following read will surface the latest usable state.
        });
      }
      const cached = this.recentDatabases.get(dbPath);
      try {
        const stat = await fsPromises.stat(dbPath);
        if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
          this.touchRecentDatabase(dbPath, cached);
          return cached.value;
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        if (code === 'ENOENT') {
          if (cached) this.removeRecentDatabase(dbPath, cached);
          return null;
        }
      }
      if (cached) this.removeRecentDatabase(dbPath, cached);
      try {
        const readStartedAt = performance.now();
        const data = await fsPromises.readFile(dbPath, 'utf8');
        const readMs = performance.now() - readStartedAt;
        const parseStartedAt = performance.now();
        const parsed = JSON.parse(data) as Record<string, any>;
        const parseMs = performance.now() - parseStartedAt;
        const bytes = Buffer.byteLength(data);
        if (bytes >= 1024 * 1024 || readMs + parseMs >= 100) {
          console.warn('[FileStorageManager] Heavy JSON namespace read', {
            database,
            bytes,
            readMs: Math.round(readMs),
            parseMs: Math.round(parseMs),
          });
        }
        if (bytes >= STORAGE_DIAGNOSTIC_MIN_BYTES || readMs + parseMs >= 100) {
          this.enqueueStorageDiagnostic({
            timestamp: new Date().toISOString(),
            pid: process.pid,
            generationId: process.env.AGLIT_DEPLOY_GENERATION_ID || null,
            database: this.normalizeDatabaseName(database),
            bytes,
            readMs: Math.round(readMs),
            parseMs: Math.round(parseMs),
            heapUsedMb: Number((process.memoryUsage().heapUsed / 1024 / 1024).toFixed(1)),
          });
        }
        if ((this.databaseCacheEpoch.get(dbPath) ?? 0) === readEpoch) {
          const afterStat = await fsPromises.stat(dbPath).catch(() => null);
          this.rememberDatabase(
            dbPath,
            parsed,
            bytes,
            afterStat?.mtimeMs ?? Date.now(),
            afterStat?.size ?? bytes
          );
        }
        return parsed;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        if (code === 'ENOENT') {
          return null;
        }
        console.error(`[FileStorageManager] Failed to read ${database}.json:`, error);
        try {
          const quarantinePath = `${dbPath}.corrupt-${Date.now()}`;
          await fsPromises.rename(dbPath, quarantinePath);
          console.warn(
            `[FileStorageManager] Moved unreadable ${database}.json to ${quarantinePath}`
          );
        } catch (quarantineError) {
          console.warn(
            `[FileStorageManager] Failed to quarantine unreadable ${database}.json:`,
            quarantineError
          );
        }
        return null;
      }
    })();

    this.readQueue.set(dbPath, readPromise);
    return readPromise.finally(() => {
      if (this.readQueue.get(dbPath) === readPromise) {
        this.readQueue.delete(dbPath);
      }
    });
  }

  private removeRecentDatabase(dbPath: string, entry: RecentDatabaseEntry): void {
    if (this.recentDatabases.get(dbPath) !== entry) return;
    this.recentDatabases.delete(dbPath);
    this.recentDatabaseBytes = Math.max(0, this.recentDatabaseBytes - entry.bytes);
  }

  private touchRecentDatabase(dbPath: string, entry: RecentDatabaseEntry): void {
    if (this.recentDatabases.get(dbPath) !== entry) return;
    this.recentDatabases.delete(dbPath);
    this.recentDatabases.set(dbPath, entry);
  }

  private rememberDatabase(
    dbPath: string,
    value: Record<string, any>,
    bytes: number,
    mtimeMs: number,
    size: number
  ): void {
    if (bytes > RECENT_DATABASE_CACHE_MAX_ENTRY_BYTES) return;
    const existing = this.recentDatabases.get(dbPath);
    if (existing) this.removeRecentDatabase(dbPath, existing);
    const entry: RecentDatabaseEntry = {
      value,
      bytes,
      mtimeMs,
      size,
    };
    this.recentDatabases.set(dbPath, entry);
    this.recentDatabaseBytes += bytes;
    while (
      this.recentDatabases.size > RECENT_DATABASE_CACHE_MAX_ENTRIES ||
      this.recentDatabaseBytes > RECENT_DATABASE_CACHE_MAX_BYTES
    ) {
      const oldestPath = this.recentDatabases.keys().next().value as string | undefined;
      if (!oldestPath) break;
      const oldest = this.recentDatabases.get(oldestPath);
      if (!oldest) break;
      this.removeRecentDatabase(oldestPath, oldest);
    }
  }

  private async readJsonObjectForWrite(
    dbPath: string,
    database: string,
    options: { createIfMissing?: boolean } = {}
  ): Promise<Record<string, any> | null> {
    const cached = this.recentDatabases.get(dbPath);
    if (cached) {
      try {
        const stat = await fsPromises.stat(dbPath);
        if (cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
          return { ...cached.value };
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        if (code === 'ENOENT') {
          this.removeRecentDatabase(dbPath, cached);
          return options.createIfMissing === false ? null : {};
        }
      }
      this.removeRecentDatabase(dbPath, cached);
    }
    try {
      const data = await fsPromises.readFile(dbPath, 'utf8');
      return JSON.parse(data) as Record<string, any>;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ENOENT') {
        return options.createIfMissing === false ? null : {};
      }
      console.warn(`[StorageManager] Failed to parse ${database}.json, creating new:`, error);
      return options.createIfMissing === false ? null : {};
    }
  }

  private async persistJsonDatabase(
    dbPath: string,
    dbContent: Record<string, any>,
    logContext: string
  ): Promise<void> {
    await fsPromises.mkdir(path.dirname(dbPath), { recursive: true });
    const tempPath = `${dbPath}.${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`;
    const serialized = JSON.stringify(dbContent, null, 2);
    await fsPromises.writeFile(tempPath, serialized, 'utf8');
    try {
      await renameWithRetry(tempPath, dbPath);
    } catch (renameError) {
      await fsPromises.writeFile(dbPath, serialized, 'utf8');
      if (!this.suppressLogs) {
        console.warn(`[FileStorageManager] rename() fallback used for ${logContext}:`, renameError);
      }
    } finally {
      await fsPromises.rm(tempPath, { force: true }).catch(() => {
        // Ignore cleanup errors
      });
    }
    const bytes = Buffer.byteLength(serialized);
    try {
      const stat = await fsPromises.stat(dbPath);
      this.rememberDatabase(dbPath, dbContent, bytes, stat.mtimeMs, stat.size);
    } catch {
      this.rememberDatabase(dbPath, dbContent, bytes, Date.now(), bytes);
    }
  }

  private enqueueStorageDiagnostic(entry: Record<string, unknown>): void {
    this.storageDiagnosticWrite = this.storageDiagnosticWrite
      .catch(() => undefined)
      .then(async () => {
        const logDirectory = path.join(this.userDataRoot, 'logs');
        const logPath = path.join(logDirectory, 'storage-performance.jsonl');
        await fsPromises.mkdir(logDirectory, { recursive: true });
        const size = await fsPromises
          .stat(logPath)
          .then(stat => stat.size)
          .catch(() => 0);
        if (size >= STORAGE_DIAGNOSTIC_MAX_LOG_BYTES) {
          await fsPromises.rename(logPath, `${logPath}.1`).catch(() => undefined);
        }
        await fsPromises.appendFile(logPath, `${JSON.stringify(entry)}\n`, 'utf8');
      })
      .catch(error => {
        console.warn('[FileStorageManager] Failed to persist storage diagnostics:', error);
      });
  }

  /**
   * Check if file exists (async helper)
   */
  private async fileExists(filePath: string): Promise<boolean> {
    try {
      await fsPromises.access(filePath);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Health check for file storage
   */
  async health(): Promise<boolean> {
    try {
      return (
        (await this.fileExists(this.userDataRoot)) &&
        (!this.sqliteBackend || (await this.sqliteBackend.health()))
      );
    } catch (error) {
      console.error('[FileStorageManager] Health check failed:', error);
      return false;
    }
  }

  isCapacityReadOnly(): boolean { return false; }

  /** Stable read-only configuration reader: never imports legacy files or materializes packages. */
  getCapacityReadView(): FileStorageManager {
    if (this.capacityReadView) return this.capacityReadView;
    const requireNamespace = (database: string): string => {
      const namespace = this.normalizeDatabaseName(database);
      if (!['workspaces', 'oauth', 'employee-phone-attachments'].includes(namespace) || !this.usesSqlite(namespace))
        throw new Error('Capacity configuration requires an initialized SQLite namespace');
      return namespace;
    };
    const reader = {
      userDataPath: this.userDataPath,
      getCapacityReadView: () => this.getCapacityReadView(),
      isCapacityReadOnly: () => true,
      getFullFilePath: (segments: string[], options: { ensureDirectory?: boolean; ensureParent?: boolean } = {}) => {
        if (segments.length !== 1 || segments[0] !== 'app-rsa-key.pem' ||
            options.ensureDirectory || options.ensureParent !== false)
          throw new Error('Capacity custody reads require the existing profile identity key');
        return this.getFullFilePath(segments, { ensureParent: false });
      },
      get: <T>(database: string, key: string) =>
        this.getSqliteBackend().readOnlyGet<T>(requireNamespace(database), key),
      entries: <T>(database: string, prefix?: string) => {
        if (typeof prefix !== 'string' || !prefix)
          throw new Error('Capacity configuration requires a bounded reference prefix');
        return this.getSqliteBackend().readOnlyEntries<T>(requireNamespace(database), prefix);
      },
    };
    // Only the existing configuration reader methods are exposed; no write/import API exists.
    this.capacityReadView = reader as FileStorageManager;
    return this.capacityReadView;
  }

  async queryTaskCapacity(query: TaskCapacityQuery): Promise<TaskCapacityPage> {
    if (!this.usesSqlite('tasks') || !this.usesSqlite('managed-task-runtime'))
      throw new Error('Read-only task capacity requires SQLite task namespaces');
    return this.getSqliteBackend().queryTaskCapacity(query);
  }

  /** Indexed email/session routing, sharing the approval namespace's committed SQL records. */
  async emailRouting<T>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
    return this.getSqliteBackend().emailRouting<T>(action, payload);
  }

  /** Run an atomic durable-task transaction in the shared SQLite worker. */
  async modelConnections<T>(action: string, payload: Record<string, unknown>): Promise<T> {
    return this.getSqliteBackend().modelConnections<T>(action, payload);
  }

  async taskRuntime<T>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
    // Runtime leases and canonical records share one database and therefore one writer queue.
    // A second worker competes for the same WAL writer lock and can starve lease renewals.
    return this.getSqliteBackend().taskRuntime<T>(action, payload);
  }

  /**
   * Resolve a full path inside the user data directory and optionally ensure it exists.
   * Intended for components like Playwright that require filesystem access.
   */
  getFullFilePath(
    pathSegments: string[],
    options: { ensureDirectory?: boolean; ensureParent?: boolean } = {}
  ): string {
    const sanitizedSegments = pathSegments.filter(segment => segment && segment.trim().length > 0);
    const fullPath = sanitizedSegments[0] === 'agents' && sanitizedSegments[1]
      ? employeeStoragePath(this.userDataRoot, sanitizedSegments[1], ...sanitizedSegments.slice(2))
      : path.join(this.userDataRoot, ...sanitizedSegments);

    if (options.ensureDirectory) {
      this.ensureDirectory(fullPath);
    } else if (sanitizedSegments.length > 0 && options.ensureParent !== false) {
      this.ensureDirectory(path.dirname(fullPath));
    }

    return fullPath;
  }

  private normalizeDatabaseName(database: string): string {
    return database.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
  }

  private usesSqlite(normalizedDatabase: string): boolean {
    if (this.sqliteNamespaces.has('*') || this.sqliteNamespaces.has(normalizedDatabase))
      return true;
    for (const pattern of this.sqliteNamespaces) {
      if (pattern.endsWith('/*') && normalizedDatabase.startsWith(pattern.slice(0, -1)))
        return true;
    }
    return false;
  }

  private getSqliteBackend(): SqliteStorageBackend {
    if (this.sqliteBackend) return this.sqliteBackend;
    const existing = FileStorageManager.sqliteBackends.get(this.userDataRoot);
    if (existing) {
      this.sqliteBackend = existing;
      this.ownsSqliteBackend = true;
      FileStorageManager.sqliteBackendOwners.set(
        this.userDataRoot,
        (FileStorageManager.sqliteBackendOwners.get(this.userDataRoot) ?? 0) + 1
      );
      return existing;
    }
    const created = new SqliteStorageBackend(this.userDataRoot);
    FileStorageManager.sqliteBackends.set(this.userDataRoot, created);
    FileStorageManager.sqliteBackendOwners.set(this.userDataRoot, 1);
    this.sqliteBackend = created;
    this.ownsSqliteBackend = true;
    return created;
  }

  /** Release the shared SQLite worker owned by this manager when its final owner exits. */
  async dispose(): Promise<void> {
    const backend = this.sqliteBackend;
    if (backend && this.ownsSqliteBackend) {
      this.sqliteBackend = null;
      this.ownsSqliteBackend = false;
      const remaining = Math.max(
        0,
        (FileStorageManager.sqliteBackendOwners.get(this.userDataRoot) ?? 1) - 1
      );
      if (remaining > 0) {
        FileStorageManager.sqliteBackendOwners.set(this.userDataRoot, remaining);
      } else {
        FileStorageManager.sqliteBackendOwners.delete(this.userDataRoot);
        if (FileStorageManager.sqliteBackends.get(this.userDataRoot) === backend) {
          FileStorageManager.sqliteBackends.delete(this.userDataRoot);
        }
        await backend.close();
      }
    }
  }

  /**
   * Return a recently read/written value without I/O. This is intentionally a
   * cache-only compatibility hook for synchronous notification construction.
   */
  peek<T>(database: string, key: string): T | null {
    return (
      (this.recentValues.get(`${this.normalizeDatabaseName(database)}\0${key}`)?.value as T) ?? null
    );
  }

  private rememberValue(database: string, key: string, value: unknown, estimatedBytes: number): void {
    const cacheKey = `${database}\0${key}`;
    const existing = this.recentValues.get(cacheKey);
    if (existing) this.recentValueBytes -= existing.estimatedBytes;
    this.recentValues.delete(cacheKey);
    if (value === null || estimatedBytes > RECENT_VALUE_CACHE_MAX_ENTRY_BYTES) return;
    this.recentValues.set(cacheKey, { value, estimatedBytes });
    this.recentValueBytes += estimatedBytes;
    while (
      this.recentValues.size > RECENT_VALUE_CACHE_MAX_ENTRIES ||
      this.recentValueBytes > RECENT_VALUE_CACHE_MAX_BYTES
    ) {
      const oldest = this.recentValues.keys().next().value as string | undefined;
      if (!oldest) break;
      const removed = this.recentValues.get(oldest);
      if (removed) this.recentValueBytes -= removed.estimatedBytes;
      this.recentValues.delete(oldest);
    }
  }

}
