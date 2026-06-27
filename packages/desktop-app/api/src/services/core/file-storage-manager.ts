import { StorageInterface } from '@aglit-ai/types';
import * as fs from 'fs';
import { promises as fsPromises } from 'fs';
import * as path from 'path';
import { singleton } from 'tsyringe';
import { PathManager } from '../../utils/path-manager';

const RENAME_RETRY_LIMIT = 6;
const RENAME_RETRY_DELAY_MS = 40;
const RETRYABLE_RENAME_ERRORS = new Set(['EPERM', 'EBUSY', 'EACCES', 'ENOENT']);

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
  private userDataRoot: string;
  private isElectronContext: boolean;
  private isDevelopment: boolean;
  private readonly suppressLogs: boolean;
  private readonly writeQueue = new Map<string, Promise<void>>();
  private readonly readQueue = new Map<string, Promise<Record<string, any> | null>>();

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

  private ensureDirectory(targetPath: string): void {
    try {
      if (!fs.existsSync(targetPath)) {
        fs.mkdirSync(targetPath, { recursive: true });
        if (!this.suppressLogs) {
          console.log(`[FileStorageManager] Created directory: ${targetPath}`);
        }
      }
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
      const dbPath = path.join(this.userDataRoot, `${normalizedDatabase}.json`);

      const dbContent = await this.readDatabase(dbPath, database);
      if (!dbContent) return null;

      // Return value for key, or null if key doesn't exist
      return dbContent[key] || null;
    } catch (error) {
      console.error(`[FileStorageManager] Failed to get ${database}.${key}:`, error);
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

        // Read existing database content or create empty object
        let dbContent: Record<string, any> = {};
        if (await this.fileExists(dbPath)) {
          try {
            const data = await fsPromises.readFile(dbPath, 'utf8');
            dbContent = JSON.parse(data);
          } catch (parseError) {
            console.warn(
              `[StorageManager] Failed to parse ${database}.json, creating new:`,
              parseError
            );
            dbContent = {};
          }
        }

        // Update the key
        dbContent[key] = value;

        // Write to a temporary file first to avoid readers seeing partial content
        const tempPath = `${dbPath}.${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`;
        const serialized = JSON.stringify(dbContent, null, 2);

        await fsPromises.writeFile(tempPath, serialized, 'utf8');
        try {
          await renameWithRetry(tempPath, dbPath);
        } catch (renameError) {
          // Best-effort fallback when rename remains locked.
          await fsPromises.writeFile(dbPath, serialized, 'utf8');
          if (!this.suppressLogs) {
            console.warn(
              `[FileStorageManager] rename() fallback used for ${database}.${key}:`,
              renameError
            );
          }
        } finally {
          await fsPromises.rm(tempPath, { force: true }).catch(() => {
            // Ignore cleanup errors
          });
        }
      });

      if (!this.suppressLogs) {
        console.log(`[FileStorageManager] Successfully saved ${database}.${key} to ${dbPath}`);
      }
    } catch (error) {
      console.error(`[FileStorageManager] Failed to put ${database}.${key}:`, error);
      throw error;
    }
  }

  /**
   * Delete a key from the database
   * @param database Database name (becomes filename: {database}.json)
   * @param key Key to delete from the database
   * @returns Promise resolving when complete
   */
  async delete(database: string, key: string): Promise<void> {
    try {
      const normalizedDatabase = this.normalizeDatabaseName(database);
      const dbPath = path.join(this.userDataRoot, `${normalizedDatabase}.json`);

      await this.enqueueWrite(dbPath, async () => {
        // Read existing database content
        if (!(await this.fileExists(dbPath))) {
          if (!this.suppressLogs) {
            console.log(
              `[FileStorageManager] Database ${database} does not exist, delete is no-op`
            );
          }
          return;
        }

        let dbContent: Record<string, any> = {};
        try {
          const data = await fsPromises.readFile(dbPath, 'utf8');
          dbContent = JSON.parse(data);
        } catch (parseError) {
          console.warn(
            `[FileStorageManager] Failed to parse ${database}.json for delete:`,
            parseError
          );
          return;
        }

        // Delete the key
        delete dbContent[key];

        // Write to a temporary file first to avoid readers seeing partial content (atomic write)
        const tempPath = `${dbPath}.${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`;
        const serialized = JSON.stringify(dbContent, null, 2);

        await fsPromises.writeFile(tempPath, serialized, 'utf8');
        try {
          await renameWithRetry(tempPath, dbPath);
        } catch (renameError) {
          await fsPromises.writeFile(dbPath, serialized, 'utf8');
          if (!this.suppressLogs) {
            console.warn(
              `[FileStorageManager] rename() fallback used for delete ${database}.${key}:`,
              renameError
            );
          }
        } finally {
          await fsPromises.rm(tempPath, { force: true }).catch(() => {
            // Ignore cleanup errors
          });
        }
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
      return [];
    }
  }

  private enqueueWrite(filePath: string, writer: () => Promise<void>): Promise<void> {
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
    const readPromise = (async () => {
      if (activeWrite) {
        await activeWrite.catch(() => {
          // The following read will surface the latest usable state.
        });
      }
      try {
        const data = await fsPromises.readFile(dbPath, 'utf8');
        return JSON.parse(data) as Record<string, any>;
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
      return await this.fileExists(this.userDataRoot);
    } catch (error) {
      console.error('[FileStorageManager] Health check failed:', error);
      return false;
    }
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
    const fullPath = path.join(this.userDataRoot, ...sanitizedSegments);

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
}
