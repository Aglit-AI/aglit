"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.StorageManager = void 0;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const os = __importStar(require("os"));
const tsyringe_1 = require("tsyringe");
let StorageManager = class StorageManager {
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
    detectElectronContext() {
        try {
            // Check if we're running in Electron by trying to access the app module
            const { app } = require('electron');
            return !!app;
        }
        catch (error) {
            // Not in Electron context (standalone Node.js)
            return false;
        }
    }
    initializePaths() {
        let baseUserDataPath;
        if (this.isElectronContext && !this.isDevelopment) {
            // Production Electron: Use proper app data directory
            try {
                const { app } = require('electron');
                baseUserDataPath = app.getPath('userData');
            }
            catch (error) {
                console.warn('🗄️ [StorageManager] Failed to get app userData path, falling back to manual:', error);
                baseUserDataPath = this.getFallbackUserDataPath();
            }
        }
        else {
            // Development or standalone: Use manual home directory
            baseUserDataPath = path.join(os.homedir(), '.aglit-ai');
        }
        const paths = {
            userData: baseUserDataPath,
            chats: path.join(baseUserDataPath, 'chats'),
            auth: path.join(baseUserDataPath, 'auth'),
            agents: path.join(baseUserDataPath, 'agents.json'),
            agentVersions: path.join(baseUserDataPath, 'agent-versions.json'),
            customTools: path.join(baseUserDataPath, 'custom-tools.json'),
            context: path.join(baseUserDataPath, 'context'),
            vectors: path.join(baseUserDataPath, 'context', 'vectors'),
            logs: this.getLogsPath(),
            temp: this.getTempPath()
        };
        return paths;
    }
    getFallbackUserDataPath() {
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
    getLogsPath() {
        if (this.isElectronContext && !this.isDevelopment) {
            try {
                const { app } = require('electron');
                return app.getPath('logs');
            }
            catch (error) {
                // Fallback
            }
        }
        return path.join(this.paths?.userData || os.homedir(), 'logs');
    }
    getTempPath() {
        if (this.isElectronContext && !this.isDevelopment) {
            try {
                const { app } = require('electron');
                return path.join(app.getPath('temp'), 'aglit-ai');
            }
            catch (error) {
                // Fallback
            }
        }
        return path.join(os.tmpdir(), 'aglit-ai');
    }
    ensureDirectories() {
        const dirsToCreate = [
            this.paths.userData,
            this.paths.chats,
            this.paths.auth,
            this.paths.context,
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
            }
            catch (error) {
                console.error(`🗄️ [StorageManager] Failed to create directory ${dir}:`, error);
            }
        }
    }
    /**
     * Get all storage paths
     */
    getPaths() {
        return { ...this.paths };
    }
    /**
     * Get a specific storage path
     */
    getPath(key) {
        return this.paths[key];
    }
    /**
     * Get chat storage directory
     */
    getChatsPath() {
        return this.paths.chats;
    }
    /**
     * Get auth storage directory
     */
    getAuthPath() {
        return this.paths.auth;
    }
    /**
     * Get agents file path
     */
    getAgentsPath() {
        return this.paths.agents;
    }
    /**
     * Get agent versions file path
     */
    getAgentVersionsPath() {
        return this.paths.agentVersions;
    }
    /**
     * Get custom tools file path
     */
    getCustomToolsPath() {
        return this.paths.customTools;
    }
    /**
     * Get context storage directory
     */
    getContextPath() {
        return this.paths.context;
    }
    /**
     * Get vectors storage directory
     */
    getVectorsPath() {
        return this.paths.vectors;
    }
    /**
     * Get logs directory
     */
    getLogsDir() {
        return this.paths.logs;
    }
    /**
     * Get temp directory
     */
    getTempDir() {
        return this.paths.temp;
    }
    /**
     * Migrate data from old manual locations to new managed locations
     */
    async migrateFromLegacyPaths() {
        const results = [];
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
    async migratePath(name, fromPath, toPath) {
        const result = {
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
            }
            else {
                // Migrate single file
                await this.copyFile(fromPath, toPath, result);
            }
            if (result.errors.length === 0) {
                console.log(`✅ [StorageManager] Successfully migrated ${name} to ${toPath}`);
                result.success = true;
            }
        }
        catch (error) {
            const errorMsg = `Failed to migrate ${name}: ${error}`;
            console.error(`❌ [StorageManager] ${errorMsg}`);
            result.errors.push(errorMsg);
        }
        return result;
    }
    async copyDirectory(sourcePath, destPath, result) {
        // Ensure destination directory exists
        fs.mkdirSync(destPath, { recursive: true });
        const items = fs.readdirSync(sourcePath);
        for (const item of items) {
            const sourceItem = path.join(sourcePath, item);
            const destItem = path.join(destPath, item);
            const itemStats = fs.statSync(sourceItem);
            if (itemStats.isDirectory()) {
                await this.copyDirectory(sourceItem, destItem, result);
            }
            else {
                await this.copyFile(sourceItem, destItem, result);
            }
        }
    }
    async copyFile(sourcePath, destPath, result) {
        try {
            // Ensure destination directory exists
            fs.mkdirSync(path.dirname(destPath), { recursive: true });
            // Copy file
            fs.copyFileSync(sourcePath, destPath);
            result.migratedFiles.push(path.basename(sourcePath));
            console.log(`📄 [StorageManager] Copied: ${sourcePath} → ${destPath}`);
        }
        catch (error) {
            const errorMsg = `Failed to copy ${sourcePath} to ${destPath}: ${error}`;
            result.errors.push(errorMsg);
            throw error;
        }
    }
    /**
     * Validate that all required directories exist and are writable
     */
    validateStorageAccess() {
        const errors = [];
        const warnings = [];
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
            }
            catch (error) {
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
            }
            catch (error) {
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
    getStorageStats() {
        const breakdown = {};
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
    getDirectoryStats(dirPath) {
        let files = 0;
        let size = 0;
        try {
            if (!fs.existsSync(dirPath)) {
                return { files, size };
            }
            const walk = (currentPath) => {
                const items = fs.readdirSync(currentPath);
                for (const item of items) {
                    const itemPath = path.join(currentPath, item);
                    const stats = fs.statSync(itemPath);
                    if (stats.isDirectory()) {
                        walk(itemPath);
                    }
                    else {
                        files++;
                        size += stats.size;
                    }
                }
            };
            walk(dirPath);
        }
        catch (error) {
            console.warn(`🗄️ [StorageManager] Failed to get stats for ${dirPath}:`, error);
        }
        return { files, size };
    }
    /**
     * Clean up temporary files and old data
     */
    async cleanup(options = {}) {
        const result = {
            deletedFiles: 0,
            freedSpace: 0,
            errors: []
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
        }
        catch (error) {
            result.errors.push(`Cleanup failed: ${error}`);
        }
        return result;
    }
    async cleanDirectory(dirPath, cutoffTime) {
        const result = { deletedFiles: 0, freedSpace: 0, errors: [] };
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
                }
                catch (error) {
                    result.errors.push(`Failed to delete ${itemPath}: ${error}`);
                }
            }
        }
        catch (error) {
            result.errors.push(`Failed to clean directory ${dirPath}: ${error}`);
        }
        return result;
    }
};
exports.StorageManager = StorageManager;
exports.StorageManager = StorageManager = __decorate([
    (0, tsyringe_1.injectable)(),
    __metadata("design:paramtypes", [])
], StorageManager);
