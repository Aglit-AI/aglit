/**
 * logger.ts
 *
 * Centralized logging utility with log level support.
 * Set AGLIT_LOG_LEVEL=error to suppress all logs except errors.
 *
 * Log levels (from least to most verbose):
 *   - error: Only errors
 *   - warn: Errors and warnings
 *   - info: Errors, warnings, and info (default)
 *   - debug: All logs including debug
 */

import { formatLoggingArgs } from './logging-context';

type LogLevel = 'error' | 'warn' | 'info' | 'debug';

const LOG_LEVEL_PRIORITY: Record<LogLevel, number> = {
  error: 0,
  warn: 1,
  info: 2,
  debug: 3,
};

function getLogLevel(): LogLevel {
  const level = process.env.AGLIT_LOG_LEVEL?.toLowerCase();
  if (level && level in LOG_LEVEL_PRIORITY) {
    return level as LogLevel;
  }
  return 'info'; // Default log level
}

function shouldLog(level: LogLevel): boolean {
  const currentLevel = getLogLevel();
  return LOG_LEVEL_PRIORITY[level] <= LOG_LEVEL_PRIORITY[currentLevel];
}

/**
 * Log an error message (always shown)
 */
export function error(...args: any[]): void {
  console.error(...formatLoggingArgs(args));
}

/**
 * Log a warning message (shown at warn level and above)
 */
export function warn(...args: any[]): void {
  if (shouldLog('warn')) {
    console.warn(...formatLoggingArgs(args));
  }
}

/**
 * Log an info message (shown at info level and above)
 */
export function info(...args: any[]): void {
  if (shouldLog('info')) {
    console.log(...formatLoggingArgs(args));
  }
}

/**
 * Log a debug message (shown at debug level only)
 */
export function debug(...args: any[]): void {
  if (shouldLog('debug')) {
    console.log(...formatLoggingArgs(args));
  }
}

/**
 * Alias for info() - for compatibility
 */
export function log(...args: any[]): void {
  info(...args);
}

export default {
  error,
  warn,
  info,
  debug,
  log,
};
