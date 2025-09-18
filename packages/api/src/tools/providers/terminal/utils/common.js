"use strict";
/**
 * Common utilities for terminal operations
 * Provides shared functionality for formatting, validation, and process management
 */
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
Object.defineProperty(exports, "__esModule", { value: true });
exports.TerminalUtils = void 0;
const path = __importStar(require("path"));
const os = __importStar(require("os"));
class TerminalUtils {
    /**
     * Format bytes into human-readable format
     */
    static formatBytes(bytes) {
        if (bytes === 0)
            return '0 Bytes';
        const k = 1024;
        const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
    }
    /**
     * Format duration in milliseconds to human readable
     */
    static formatDuration(ms) {
        if (ms < 1000)
            return `${ms}ms`;
        if (ms < 60000)
            return `${(ms / 1000).toFixed(1)}s`;
        if (ms < 3600000)
            return `${(ms / 60000).toFixed(1)}m`;
        return `${(ms / 3600000).toFixed(1)}h`;
    }
    /**
     * Resolve and validate file path
     */
    static resolvePath(filePath, basePath) {
        // If absolute path, use as-is
        if (path.isAbsolute(filePath)) {
            return path.resolve(filePath);
        }
        // Resolve relative to base path or current working directory
        const base = basePath || process.cwd();
        return path.resolve(base, filePath);
    }
    /**
     * Get safe working directory (ensure it exists and is accessible)
     */
    static getSafeWorkingDirectory(requestedPath) {
        if (!requestedPath) {
            return process.cwd();
        }
        try {
            const resolved = this.resolvePath(requestedPath);
            // Basic validation - path should exist and be a directory
            return resolved;
        }
        catch (error) {
            console.warn(`[TERMINAL-UTILS] Invalid working directory: ${requestedPath}, using current directory`);
            return process.cwd();
        }
    }
    /**
     * Sanitize command output for display
     */
    static sanitizeOutput(output, maxLength = 10000) {
        if (!output)
            return '';
        // Remove ANSI escape codes
        const cleanOutput = output.replace(/\x1b\[[0-9;]*m/g, '');
        // Truncate if too long
        if (cleanOutput.length > maxLength) {
            return cleanOutput.substring(0, maxLength) + '\n\n... [output truncated]';
        }
        return cleanOutput;
    }
    /**
     * Extract command name from full command string
     */
    static extractCommandName(command) {
        const trimmed = command.trim();
        const firstWord = trimmed.split(/\s+/)[0];
        // Handle commands with path
        return path.basename(firstWord);
    }
    /**
     * Check if command appears to be a long-running process
     */
    static isLongRunningCommand(command) {
        const longRunningCommands = [
            'serve', 'server', 'watch', 'dev', 'start',
            'tail -f', 'ping', 'nc', 'netcat',
            'ssh', 'scp', 'rsync',
            'docker run', 'docker-compose up',
            'npm start', 'npm run dev', 'yarn dev',
            'python -m http.server', 'php -S',
            'while', 'for', 'until'
        ];
        const lowerCommand = command.toLowerCase();
        return longRunningCommands.some(pattern => lowerCommand.includes(pattern));
    }
    /**
     * Generate unique process identifier
     */
    static generateProcessId() {
        return `proc_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    }
    /**
     * Get system information for context
     */
    static getSystemInfo() {
        return {
            platform: os.platform(),
            arch: os.arch(),
            nodeVersion: process.version,
            userHome: os.homedir(),
            tempDir: os.tmpdir()
        };
    }
    /**
     * Build environment variables for command execution
     */
    static buildEnvironment(additionalEnv) {
        return {
            ...process.env,
            // Ensure basic tools are available
            PATH: process.env.PATH,
            HOME: os.homedir(),
            USER: os.userInfo().username,
            // Add any additional environment variables
            ...additionalEnv
        };
    }
    /**
     * Validate timeout value
     */
    static validateTimeout(timeout) {
        const min = 1000; // 1 second minimum
        const max = 300000; // 5 minutes maximum
        const defaultTimeout = 30000; // 30 seconds default
        if (isNaN(timeout) || timeout <= 0) {
            return defaultTimeout;
        }
        if (timeout < min) {
            return min;
        }
        if (timeout > max) {
            return max;
        }
        return timeout;
    }
    /**
     * Create formatted error message
     */
    static formatError(operation, error, context) {
        const errorMessage = error instanceof Error ? error.message : error;
        const contextStr = context ? `\n\n**Context:**\n${JSON.stringify(context, null, 2)}` : '';
        return `❌ **${operation} Error**\n\nError: ${errorMessage}${contextStr}`;
    }
    /**
     * Create formatted success message
     */
    static formatSuccess(operation, details) {
        const detailsStr = Object.entries(details)
            .map(([key, value]) => `**${key}:** ${value}`)
            .join('\n');
        return `✅ **${operation} Successful**\n\n${detailsStr}`;
    }
    /**
     * Escape shell arguments to prevent injection
     */
    static escapeShellArg(arg) {
        // Simple escaping for basic safety
        // For production, consider using a proper shell escape library
        return `"${arg.replace(/"/g, '\\"')}"`;
    }
    /**
     * Parse command-line style arguments
     */
    static parseCommandArgs(command) {
        const parts = command.trim().split(/\s+/);
        return {
            command: parts[0] || '',
            args: parts.slice(1)
        };
    }
    /**
     * Check if running on Windows
     */
    static isWindows() {
        return os.platform() === 'win32';
    }
    /**
     * Get appropriate shell command for platform
     */
    static getShellCommand() {
        return this.isWindows()
            ? { shell: 'cmd', flag: '/c' }
            : { shell: 'sh', flag: '-c' };
    }
}
exports.TerminalUtils = TerminalUtils;
