import * as fs from 'fs';
import { promises as fsPromises } from 'fs';
import * as path from 'path';
import * as os from 'os';
import { injectable } from 'tsyringe';

export interface StoragePaths {
  userData: string;
  chats: string;
  auth: string;
  agents: string;
  agentVersions: string;
  customTools: string;
  customToolsDir: string;
  context: string;
  vectors: string;
  logs: string;
  temp: string;
  remoteAccess: string;
}

export interface MigrationResult {
  success: boolean;
  migratedFiles: string[];
  errors: string[];
  fromPath: string;
  toPath: string;
}

@injectable()
export class StorageManager {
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

    console.log('🗄️ [StorageManager] Initialized with paths:', {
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
      userData: baseUserDataPath,
      chats: path.join(baseUserDataPath, 'chats'),
      auth: path.join(baseUserDataPath, 'auth'),
      agents: path.join(baseUserDataPath, 'agents.json'),
      agentVersions: path.join(baseUserDataPath, 'agent-versions.json'),
      customTools: path.join(baseUserDataPath, 'custom-tools.json'),
      customToolsDir: path.join(baseUserDataPath, 'custom-tools'),
      context: path.join(baseUserDataPath, 'context'),
      vectors: path.join(baseUserDataPath, 'context', 'vectors'),
      logs: this.getLogsPath(),
      temp: this.getTempPath(),
      remoteAccess: path.join(baseUserDataPath, 'remote-access-configs.json')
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

  private getLogsPath(): string {
    if (this.isElectronContext && !this.isDevelopment) {
      try {
        const { app } = require('electron');
        return app.getPath('logs');
      } catch (error) {
        // Fallback
      }
    }
    return path.join(this.paths?.userData || os.homedir(), 'logs');
  }

  private getTempPath(): string {
    if (this.isElectronContext && !this.isDevelopment) {
      try {
        const { app } = require('electron');
        return path.join(app.getPath('temp'), 'aglit-ai');
      } catch (error) {
        // Fallback
      }
    }
    return path.join(os.tmpdir(), 'aglit-ai');
  }

  private ensureDirectories(): void {
    const dirsToCreate = [
      this.paths.userData,
      this.paths.chats,
      this.paths.auth,
      this.paths.context,
      this.paths.customToolsDir,
      this.paths.vectors,
      this.paths.logs,
      this.paths.temp
    ];

    for (const dir of dirsToCreate) {
      try {
        if (!fs.existsSync(dir)) {
          fs.mkdirSync(dir, { recursive: true });
          console.log(`🗄️ [StorageManager] Created directory: ${dir}`);
        }
      } catch (error) {
        console.error(`🗄️ [StorageManager] Failed to create directory ${dir}:`, error);
      }
    }
  }

  /**
   * Get all storage paths
   */
  getPaths(): StoragePaths {
    return { ...this.paths };
  }

  /**
   * Get a specific storage path
   */
  getPath(key: keyof StoragePaths): string {
    return this.paths[key];
  }

  /**
   * Get chat storage directory
   */
  getChatsPath(): string {
    return this.paths.chats;
  }

  /**
   * Get auth storage directory
   */
  getAuthPath(): string {
    return this.paths.auth;
  }

  /**
   * Get agents file path
   */
  getAgentsPath(): string {
    return this.paths.agents;
  }

  /**
   * Get agent versions file path
   */
  getAgentVersionsPath(): string {
    return this.paths.agentVersions;
  }

  /**
   * Get custom tools file path
   */
  getCustomToolsPath(): string {
    return this.paths.customTools;
  }

  getCustomToolsDirectory(): string {
    return this.paths.customToolsDir;
  }

  /**
   * Get context storage directory
   */
  getContextPath(): string {
    return this.paths.context;
  }

  /**
   * Get vectors storage directory
   */
  getVectorsPath(): string {
    return this.paths.vectors;
  }

  /**
   * Get logs directory
   */
  getLogsDir(): string {
    return this.paths.logs;
  }

  /**
   * Get temp directory
   */
  getTempDir(): string {
    return this.paths.temp;
  }

  /**
   * Get remote access configurations file path
   */
  getRemoteAccessPath(): string {
    return this.paths.remoteAccess;
  }

  /**
   * Migrate data from old manual locations to new managed locations
   */
  async migrateFromLegacyPaths(): Promise<{
    totalMigrations: number;
    successfulMigrations: number;
    results: MigrationResult[];
  }> {
    const results: MigrationResult[] = [];
    const legacyBasePath = path.join(os.homedir(), '.aglit-ai');

    // Skip migration if we're already using the legacy path or in development
    if (this.paths.userData === legacyBasePath || this.isDevelopment) {
      console.log('🗄️ [StorageManager] Skipping migration - already using target path or in development');
      return { totalMigrations: 0, successfulMigrations: 0, results: [] };
    }

    console.log('🔄 [StorageManager] Starting migration from legacy paths...');

    // Define migration mappings
    const migrations = [
      {
        name: 'chats',
        from: path.join(legacyBasePath, 'chats'),
        to: this.paths.chats
      },
      {
        name: 'auth',
        from: path.join(legacyBasePath, 'auth'),
        to: this.paths.auth
      },
      {
        name: 'agents',
        from: path.join(legacyBasePath, 'agents.json'),
        to: this.paths.agents
      },
      {
        name: 'agent-versions',
        from: path.join(legacyBasePath, 'agent-versions.json'),
        to: this.paths.agentVersions
      },
      {
        name: 'custom-tools',
        from: path.join(legacyBasePath, 'custom-tools.json'),
        to: this.paths.customTools
      },
      {
        name: 'context-vectors',
        from: path.join(process.cwd(), 'data', 'context'),
        to: this.paths.context
      }
    ];

    for (const migration of migrations) {
      const result = await this.migratePath(migration.name, migration.from, migration.to);
      results.push(result);
    }

    const successfulMigrations = results.filter(r => r.success).length;

    console.log('🔄 [StorageManager] Migration completed:', {
      total: results.length,
      successful: successfulMigrations,
      failed: results.length - successfulMigrations
    });

    return {
      totalMigrations: results.length,
      successfulMigrations,
      results
    };
  }

  private async migratePath(name: string, fromPath: string, toPath: string): Promise<MigrationResult> {
    const result: MigrationResult = {
      success: false,
      migratedFiles: [],
      errors: [],
      fromPath,
      toPath
    };

    try {
      // Check if source exists
      if (!fs.existsSync(fromPath)) {
        console.log(`🗄️ [StorageManager] No ${name} data to migrate from ${fromPath}`);
        result.success = true; // Not an error if source doesn't exist
        return result;
      }

      // Check if destination already exists
      if (fs.existsSync(toPath)) {
        console.log(`🗄️ [StorageManager] ${name} already exists at ${toPath}, skipping migration`);
        result.success = true;
        return result;
      }

      const sourceStats = fs.statSync(fromPath);

      if (sourceStats.isDirectory()) {
        // Migrate directory recursively
        await this.copyDirectory(fromPath, toPath, result);
      } else {
        // Migrate single file
        await this.copyFile(fromPath, toPath, result);
      }

      if (result.errors.length === 0) {
        console.log(`✅ [StorageManager] Successfully migrated ${name} to ${toPath}`);
        result.success = true;
      }

    } catch (error) {
      const errorMsg = `Failed to migrate ${name}: ${error}`;
      console.error(`❌ [StorageManager] ${errorMsg}`);
      result.errors.push(errorMsg);
    }

    return result;
  }

  private async copyDirectory(sourcePath: string, destPath: string, result: MigrationResult): Promise<void> {
    // Ensure destination directory exists
    fs.mkdirSync(destPath, { recursive: true });

    const items = fs.readdirSync(sourcePath);

    for (const item of items) {
      const sourceItem = path.join(sourcePath, item);
      const destItem = path.join(destPath, item);
      const itemStats = fs.statSync(sourceItem);

      if (itemStats.isDirectory()) {
        await this.copyDirectory(sourceItem, destItem, result);
      } else {
        await this.copyFile(sourceItem, destItem, result);
      }
    }
  }

  private async copyFile(sourcePath: string, destPath: string, result: MigrationResult): Promise<void> {
    try {
      // Ensure destination directory exists
      fs.mkdirSync(path.dirname(destPath), { recursive: true });

      // Copy file
      fs.copyFileSync(sourcePath, destPath);
      result.migratedFiles.push(path.basename(sourcePath));

      console.log(`📄 [StorageManager] Copied: ${sourcePath} → ${destPath}`);
    } catch (error) {
      const errorMsg = `Failed to copy ${sourcePath} to ${destPath}: ${error}`;
      result.errors.push(errorMsg);
      throw error;
    }
  }

  /**
   * Validate that all required directories exist and are writable
   */
  validateStorageAccess(): {
    isValid: boolean;
    errors: string[];
    warnings: string[];
  } {
    const errors: string[] = [];
    const warnings: string[] = [];

    const pathsToCheck = [
      { path: this.paths.userData, name: 'userData' },
      { path: this.paths.chats, name: 'chats' },
      { path: this.paths.auth, name: 'auth' },
      { path: this.paths.context, name: 'context' },
      { path: this.paths.vectors, name: 'vectors' }
    ];

    for (const { path: dirPath, name } of pathsToCheck) {
      try {
        // Check if directory exists
        if (!fs.existsSync(dirPath)) {
          errors.push(`${name} directory does not exist: ${dirPath}`);
          continue;
        }

        // Check if directory is writable
        fs.accessSync(dirPath, fs.constants.W_OK);
      } catch (error) {
        errors.push(`${name} directory is not writable: ${dirPath}`);
      }
    }

    // Check file paths
    const filesToCheck = [
      { path: this.paths.agents, name: 'agents.json' },
      { path: this.paths.agentVersions, name: 'agent-versions.json' },
      { path: this.paths.customTools, name: 'custom-tools.json' }
    ];

    for (const { path: filePath, name } of filesToCheck) {
      try {
        // Check if parent directory is writable
        const parentDir = path.dirname(filePath);
        fs.accessSync(parentDir, fs.constants.W_OK);

        // If file exists, check if it's writable
        if (fs.existsSync(filePath)) {
          fs.accessSync(filePath, fs.constants.W_OK);
        }
      } catch (error) {
        warnings.push(`${name} may not be writable: ${filePath}`);
      }
    }

    return {
      isValid: errors.length === 0,
      errors,
      warnings
    };
  }

  /**
   * Get storage statistics
   */
  getStorageStats(): {
    totalFiles: number;
    totalSize: number;
    breakdown: { [key: string]: { files: number; size: number } };
  } {
    const breakdown: { [key: string]: { files: number; size: number } } = {};
    let totalFiles = 0;
    let totalSize = 0;

    const dirsToCheck = [
      { path: this.paths.chats, name: 'chats' },
      { path: this.paths.auth, name: 'auth' },
      { path: this.paths.context, name: 'context' }
    ];

    for (const { path: dirPath, name } of dirsToCheck) {
      const stats = this.getDirectoryStats(dirPath);
      breakdown[name] = stats;
      totalFiles += stats.files;
      totalSize += stats.size;
    }

    return {
      totalFiles,
      totalSize,
      breakdown
    };
  }

  private getDirectoryStats(dirPath: string): { files: number; size: number } {
    let files = 0;
    let size = 0;

    try {
      if (!fs.existsSync(dirPath)) {
        return { files, size };
      }

      const walk = (currentPath: string) => {
        const items = fs.readdirSync(currentPath);

        for (const item of items) {
          const itemPath = path.join(currentPath, item);
          const stats = fs.statSync(itemPath);

          if (stats.isDirectory()) {
            walk(itemPath);
          } else {
            files++;
            size += stats.size;
          }
        }
      };

      walk(dirPath);
    } catch (error) {
      console.warn(`🗄️ [StorageManager] Failed to get stats for ${dirPath}:`, error);
    }

    return { files, size };
  }

  /**
   * Clean up temporary files and old data
   */
  async cleanup(options: {
    cleanTemp?: boolean;
    cleanOldLogs?: boolean;
    maxAge?: number; // days
  } = {}): Promise<{
    deletedFiles: number;
    freedSpace: number;
    errors: string[];
  }> {
    const result = {
      deletedFiles: 0,
      freedSpace: 0,
      errors: [] as string[]
    };

    const maxAge = options.maxAge || 30; // 30 days default
    const cutoffTime = Date.now() - (maxAge * 24 * 60 * 60 * 1000);

    try {
      if (options.cleanTemp) {
        const tempStats = await this.cleanDirectory(this.paths.temp, cutoffTime);
        result.deletedFiles += tempStats.deletedFiles;
        result.freedSpace += tempStats.freedSpace;
        result.errors.push(...tempStats.errors);
      }

      if (options.cleanOldLogs) {
        const logStats = await this.cleanDirectory(this.paths.logs, cutoffTime);
        result.deletedFiles += logStats.deletedFiles;
        result.freedSpace += logStats.freedSpace;
        result.errors.push(...logStats.errors);
      }
    } catch (error) {
      result.errors.push(`Cleanup failed: ${error}`);
    }

    return result;
  }

  private async cleanDirectory(dirPath: string, cutoffTime: number): Promise<{
    deletedFiles: number;
    freedSpace: number;
    errors: string[];
  }> {
    const result = { deletedFiles: 0, freedSpace: 0, errors: [] as string[] };

    try {
      if (!fs.existsSync(dirPath)) {
        return result;
      }

      const items = fs.readdirSync(dirPath);

      for (const item of items) {
        const itemPath = path.join(dirPath, item);

        try {
          const stats = fs.statSync(itemPath);

          if (stats.mtime.getTime() < cutoffTime) {
            result.freedSpace += stats.size;
            fs.unlinkSync(itemPath);
            result.deletedFiles++;
          }
        } catch (error) {
          result.errors.push(`Failed to delete ${itemPath}: ${error}`);
        }
      }
    } catch (error) {
      result.errors.push(`Failed to clean directory ${dirPath}: ${error}`);
    }

    return result;
  }

  // ===============================
  // DATABASE-STYLE ASYNC STORAGE METHODS
  // ===============================

  /**
   * Get value from database by key
   * @param database Database name (becomes filename: {database}.json)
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
      console.error(`🗄️ [StorageManager] Failed to get ${database}.${key}:`, error);
      return null;
    }
  }

  /**
   * Put value into database by key
   * @param database Database name (becomes filename: {database}.json)
   * @param key Key within the database
   * @param value Value to store
   * @returns Promise resolving when complete
   */
  async put<T>(database: string, key: string, value: T): Promise<void> {
    try {
      const dbPath = path.join(this.paths.userData, `${database}.json`);
      const tempPath = `${dbPath}.tmp`;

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

      // Atomic write: write to temp file, then rename
      await fsPromises.writeFile(tempPath, JSON.stringify(dbContent, null, 2), 'utf8');
      await fsPromises.rename(tempPath, dbPath);

      console.log(`🗄️ [StorageManager] Saved ${database}.${key}`);
    } catch (error) {
      console.error(`🗄️ [StorageManager] Failed to put ${database}.${key}:`, error);
      throw error;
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
}
