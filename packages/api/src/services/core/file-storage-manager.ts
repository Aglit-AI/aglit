import * as fs from 'fs';
import { promises as fsPromises } from 'fs';
import * as path from 'path';
import * as os from 'os';
import { injectable } from 'tsyringe';
import { StorageInterface } from '@aglit-ai/types';

export interface StoragePaths {
  userData: string;
}

@injectable()
export class FileStorageManager implements StorageInterface {
  private paths: StoragePaths;
  private isElectronContext: boolean;
  private isDevelopment: boolean;

  constructor() {
    // Detect environment
    this.isElectronContext = this.detectElectronContext();
    this.isDevelopment = process.env.NODE_ENV !== 'production';

    // Initialize storage paths
    this.paths = this.initializePaths();

    // Ensure all directories exist
    this.ensureDirectories();

    console.log('🗄️ [FileStorageManager] Initialized with paths:', {
      isElectronContext: this.isElectronContext,
      isDevelopment: this.isDevelopment,
      userData: this.paths.userData
    });
  }

  private detectElectronContext(): boolean {
    try {
      // Check if we're running in Electron by trying to access the app module
      const { app } = require('electron');
      return !!app;
    } catch (error) {
      // Not in Electron context (standalone Node.js)
      return false;
    }
  }

  private initializePaths(): StoragePaths {
    let baseUserDataPath: string;

    if (this.isElectronContext && !this.isDevelopment) {
      // Production Electron: Use proper app data directory
      try {
        const { app } = require('electron');
        baseUserDataPath = app.getPath('userData');
      } catch (error) {
        console.warn('🗄️ [StorageManager] Failed to get app userData path, falling back to manual:', error);
        baseUserDataPath = this.getFallbackUserDataPath();
      }
    } else {
      // Development or standalone: Use manual home directory
      baseUserDataPath = path.join(os.homedir(), '.aglit-ai');
    }

    const paths: StoragePaths = {
      userData: baseUserDataPath
    };

    return paths;
  }

  private getFallbackUserDataPath(): string {
    const platform = os.platform();
    const homedir = os.homedir();

    switch (platform) {
      case 'darwin':
        return path.join(homedir, 'Library', 'Application Support', 'EnterpriseDesktop');
      case 'win32':
        return path.join(process.env.APPDATA || homedir, 'EnterpriseDesktop');
      case 'linux':
        return path.join(process.env.XDG_CONFIG_HOME || path.join(homedir, '.config'), 'EnterpriseDesktop');
      default:
        return path.join(homedir, '.aglit-ai');
    }
  }

  private ensureDirectories(): void {
    try {
      if (!fs.existsSync(this.paths.userData)) {
        fs.mkdirSync(this.paths.userData, { recursive: true });
        console.log(`🗄️ [FileStorageManager] Created directory: ${this.paths.userData}`);
      }
    } catch (error) {
      console.error(`🗄️ [FileStorageManager] Failed to create directory ${this.paths.userData}:`, error);
    }
  }



  /**
   * Get the base userData directory for file operations that need direct filesystem access
   */
  get userDataPath(): string {
    return this.paths.userData;
  }

  /**
   * Get or create browser session directory path
   * @param sessionId Browser session ID
   * @param agentId Optional agent ID for session isolation
   * @returns Full path to the session directory
   */
  async getBrowserSessionPath(sessionId: string, agentId: string): Promise<string> {
    if (!agentId) {
      throw new Error('Agent ID is required for browser session path');
    }
    const baseDir = path.join(this.paths.userData, 'browser-sessions', agentId, sessionId);

    // Ensure directory exists
    await fsPromises.mkdir(baseDir, { recursive: true });

    return baseDir;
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
      const dbPath = path.join(this.paths.userData, `${database}.json`);

      // Return null if database file doesn't exist
      if (!await this.fileExists(dbPath)) {
        return null;
      }

      // Read and parse database file
      const data = await fsPromises.readFile(dbPath, 'utf8');
      const dbContent = JSON.parse(data);

      // Return value for key, or null if key doesn't exist
      return dbContent[key] || null;
    } catch (error) {
      console.error(`🗄️ [FileStorageManager] Failed to get ${database}.${key}:`, error);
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
      const dbPath = path.join(this.paths.userData, `${database}.json`);

      // Ensure parent directory exists
      await fsPromises.mkdir(path.dirname(dbPath), { recursive: true });

      // Read existing database content or create empty object
      let dbContent: Record<string, any> = {};
      if (await this.fileExists(dbPath)) {
        try {
          const data = await fsPromises.readFile(dbPath, 'utf8');
          dbContent = JSON.parse(data);
        } catch (parseError) {
          console.warn(`🗄️ [StorageManager] Failed to parse ${database}.json, creating new:`, parseError);
          dbContent = {};
        }
      }

      // Update the key
      dbContent[key] = value;

      // Write directly to target file
      await fsPromises.writeFile(dbPath, JSON.stringify(dbContent, null, 2), 'utf8');

      console.log(`🗄️ [FileStorageManager] Saved ${database}.${key}`);
    } catch (error) {
      console.error(`🗄️ [FileStorageManager] Failed to put ${database}.${key}:`, error);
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
      const dbPath = path.join(this.paths.userData, `${database}.json`);

      // Read existing database content
      if (!(await this.fileExists(dbPath))) {
        console.log(`🗄️ [FileStorageManager] Database ${database} does not exist, delete is no-op`);
        return;
      }

      let dbContent: Record<string, any> = {};
      try {
        const data = await fsPromises.readFile(dbPath, 'utf8');
        dbContent = JSON.parse(data);
      } catch (parseError) {
        console.warn(`🗄️ [FileStorageManager] Failed to parse ${database}.json for delete:`, parseError);
        return;
      }

      // Delete the key
      delete dbContent[key];

      // Write back to file
      await fsPromises.writeFile(dbPath, JSON.stringify(dbContent, null, 2), 'utf8');

      console.log(`🗄️ [FileStorageManager] Deleted ${database}.${key}`);
    } catch (error) {
      console.error(`🗄️ [FileStorageManager] Failed to delete ${database}.${key}:`, error);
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
      const dbPath = path.join(this.paths.userData, `${database}.json`);

      // Return empty array if database file doesn't exist
      if (!await this.fileExists(dbPath)) {
        return [];
      }

      // Read and parse database file
      const data = await fsPromises.readFile(dbPath, 'utf8');
      const dbContent = JSON.parse(data);

      // Get all keys
      let keys = Object.keys(dbContent);

      // Filter by prefix if provided
      if (prefix) {
        keys = keys.filter(key => key.startsWith(prefix));
      }

      return keys;
    } catch (error) {
      console.error(`🗄️ [FileStorageManager] Failed to list keys for ${database}:`, error);
      return [];
    }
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
      return this.fileExists(this.paths.userData);
    } catch (error) {
      console.error('🗄️ [FileStorageManager] Health check failed:', error);
      return false;
    }
  }
}
