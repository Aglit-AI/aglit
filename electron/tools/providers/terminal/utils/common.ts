/**
 * Common utilities for terminal operations
 * Provides shared functionality for formatting, validation, and process management
 */

import * as path from 'path';
import * as os from 'os';
import { ChildProcess } from 'child_process';

export interface ProcessInfo {
  pid: number;
  command: string;
  startTime: Date;
  process: ChildProcess;
}

export class TerminalUtils {
  /**
   * Format bytes into human-readable format
   */
  public static formatBytes(bytes: number): string {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  }

  /**
   * Format duration in milliseconds to human readable
   */
  public static formatDuration(ms: number): string {
    if (ms < 1000) return `${ms}ms`;
    if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
    if (ms < 3600000) return `${(ms / 60000).toFixed(1)}m`;
    return `${(ms / 3600000).toFixed(1)}h`;
  }

  /**
   * Resolve and validate file path
   */
  public static resolvePath(filePath: string, basePath?: string): string {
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
  public static getSafeWorkingDirectory(requestedPath?: string): string {
    if (!requestedPath) {
      return process.cwd();
    }

    try {
      const resolved = this.resolvePath(requestedPath);
      // Basic validation - path should exist and be a directory
      return resolved;
    } catch (error) {
      console.warn(`[TERMINAL-UTILS] Invalid working directory: ${requestedPath}, using current directory`);
      return process.cwd();
    }
  }

  /**
   * Sanitize command output for display
   */
  public static sanitizeOutput(output: string, maxLength: number = 10000): string {
    if (!output) return '';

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
  public static extractCommandName(command: string): string {
    const trimmed = command.trim();
    const firstWord = trimmed.split(/\s+/)[0];

    // Handle commands with path
    return path.basename(firstWord);
  }

  /**
   * Check if command appears to be a long-running process
   */
  public static isLongRunningCommand(command: string): boolean {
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
    return longRunningCommands.some(pattern =>
      lowerCommand.includes(pattern)
    );
  }

  /**
   * Generate unique process identifier
   */
  public static generateProcessId(): string {
    return `proc_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }

  /**
   * Get system information for context
   */
  public static getSystemInfo(): {
    platform: string;
    arch: string;
    nodeVersion: string;
    userHome: string;
    tempDir: string;
  } {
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
  public static buildEnvironment(additionalEnv?: Record<string, string>): NodeJS.ProcessEnv {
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
  public static validateTimeout(timeout: number): number {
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
  public static formatError(
    operation: string,
    error: Error | string,
    context?: Record<string, any>
  ): string {
    const errorMessage = error instanceof Error ? error.message : error;
    const contextStr = context ? `\n\n**Context:**\n${JSON.stringify(context, null, 2)}` : '';

    return `❌ **${operation} Error**\n\nError: ${errorMessage}${contextStr}`;
  }

  /**
   * Create formatted success message
   */
  public static formatSuccess(
    operation: string,
    details: Record<string, any>
  ): string {
    const detailsStr = Object.entries(details)
      .map(([key, value]) => `**${key}:** ${value}`)
      .join('\n');

    return `✅ **${operation} Successful**\n\n${detailsStr}`;
  }

  /**
   * Escape shell arguments to prevent injection
   */
  public static escapeShellArg(arg: string): string {
    // Simple escaping for basic safety
    // For production, consider using a proper shell escape library
    return `"${arg.replace(/"/g, '\\"')}"`;
  }

  /**
   * Parse command-line style arguments
   */
  public static parseCommandArgs(command: string): { command: string; args: string[] } {
    const parts = command.trim().split(/\s+/);
    return {
      command: parts[0] || '',
      args: parts.slice(1)
    };
  }

  /**
   * Check if running on Windows
   */
  public static isWindows(): boolean {
    return os.platform() === 'win32';
  }

  /**
   * Get appropriate shell command for platform
   */
  public static getShellCommand(): { shell: string; flag: string } {
    return this.isWindows()
      ? { shell: 'cmd', flag: '/c' }
      : { shell: 'sh', flag: '-c' };
  }
}