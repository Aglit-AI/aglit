/**
 * console-log-filter.ts
 *
 * Import this file at the top of entry points to filter console output.
 * Set AGLIT_LOG_LEVEL=error to suppress all logs except errors.
 *
 * Log levels (from least to most verbose):
 *   - error: Only console.error
 *   - warn: console.error + console.warn
 *   - info: All except console.debug (default)
 *   - debug: All logs
 */

import './windows-hide-child-process';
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
  return 'info';
}

const currentLevel = getLogLevel();

// Store original methods
const originalLog = console.log;
const originalInfo = console.info;
const originalWarn = console.warn;
const originalDebug = console.debug;
const originalError = console.error;

// Add request context to direct console calls as well as the shared loggers.
console.log = (...args) => originalLog(...formatLoggingArgs(args));
console.info = (...args) => originalInfo(...formatLoggingArgs(args));
console.warn = (...args) => originalWarn(...formatLoggingArgs(args));
console.debug = (...args) => originalDebug(...formatLoggingArgs(args));
console.error = (...args) => originalError(...formatLoggingArgs(args));

// Override console methods based on log level
if (LOG_LEVEL_PRIORITY['info'] > LOG_LEVEL_PRIORITY[currentLevel]) {
  console.log = () => {};
  console.info = () => {};
}

if (LOG_LEVEL_PRIORITY['warn'] > LOG_LEVEL_PRIORITY[currentLevel]) {
  console.warn = () => {};
}

if (LOG_LEVEL_PRIORITY['debug'] > LOG_LEVEL_PRIORITY[currentLevel]) {
  console.debug = () => {};
}

// Export originals in case you need to bypass filtering
export const rawConsole = {
  log: originalLog,
  info: originalInfo,
  warn: originalWarn,
  debug: originalDebug,
  error: originalError, // Never filtered
};

// Log the current level once (using error so it always shows)
if (currentLevel === 'error') {
  console.error('[Logger] Log level set to error - info/warn/debug logs suppressed');
}
