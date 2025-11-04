/**
 * MCP-Safe Logger
 *
 * When running as an MCP server, stdout MUST contain only JSON-RPC messages.
 * All debug/log output should go to stderr to avoid breaking MCP communication.
 *
 * This logger writes all output to stderr, making it safe for MCP servers.
 */

const ENABLE_VERBOSE_LOGS = process.env.AGLIT_VERBOSE_MCP_LOGS === '1';

/**
 * Log to stderr (safe for MCP servers)
 */
export function log(...args: any[]): void {
  if (ENABLE_VERBOSE_LOGS) {
    console.error(...args);
  }
}

/**
 * Log info message to stderr
 */
export function info(...args: any[]): void {
  if (ENABLE_VERBOSE_LOGS) {
    console.error(...args);
  }
}

/**
 * Log warning message to stderr
 */
export function warn(...args: any[]): void {
  console.error(...args);
}

/**
 * Log error message to stderr
 */
export function error(...args: any[]): void {
  console.error(...args);
}

/**
 * Log debug message to stderr
 */
export function debug(...args: any[]): void {
  if (ENABLE_VERBOSE_LOGS) {
    console.error(...args);
  }
}

/**
 * Default export with all logging methods
 */
export default {
  log,
  info,
  warn,
  error,
  debug
};
