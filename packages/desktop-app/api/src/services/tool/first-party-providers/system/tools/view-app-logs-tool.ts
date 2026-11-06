import type { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { matchesLogContext, parseLogContext } from '../../../../../utils/log-entry-context';
import type { LoggingContext } from '../../../../../utils/logging-context';

const DEFAULT_LINES = 100;
const MAX_LINES = 1000;

type LogSource =
  | 'main'
  | 'desktop'
  | 'public-api'
  | 'web'
  | 'mobile'
  | 'voice'
  | 'mcp-stdio'
  | 'all';
type LogLevel = 'all' | 'error' | 'warn' | 'info' | 'debug';

interface LogEntry extends LoggingContext {
  timestamp?: string;
  level?: string;
  message: string;
  source?: string;
}

/**
 * Determine if we're running in development mode
 */
function isDevMode(): boolean {
  if (process.env.NODE_ENV === 'production') return false;
  if (process.env.NODE_ENV === 'development') return true;
  // Default to checking for dev indicators
  return process.execPath?.includes('node_modules') || process.execPath?.includes('dist-electron');
}

/**
 * Get the log directory based on environment
 */
function getLogDirectory(): string {
  // Use platform-standard paths (matches Electron's app.getPath('userData'))
  const appName = isDevMode() ? 'Aglit AI (Dev)' : 'Aglit AI';
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', appName, 'logs');
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, appName, 'logs');
  }
  return path.join(os.homedir(), '.config', appName, 'logs');
}

/**
 * Map log source to filename
 */
function getLogFilename(source: LogSource): string | string[] {
  const mapping: Record<LogSource, string | string[]> = {
    main: 'main.log',
    desktop: 'dev-desktop.log',
    'public-api': 'dev-public-api.log',
    web: 'dev-web.log',
    mobile: 'dev-mobile.log',
    voice: 'voice-ws.log',
    'mcp-stdio': 'mcp-stdio.log',
    all: [
      'main.log',
      'dev-desktop.log',
      'dev-public-api.log',
      'dev-web.log',
      'dev-mobile.log',
      'voice-ws.log',
    ],
  };
  return mapping[source] || 'main.log';
}

/**
 * Parse relative time strings like "5m", "1h", "30s" to milliseconds ago
 */
function parseRelativeTime(timeStr: string): Date | null {
  const match = timeStr.match(/^(\d+)(s|m|h|d)$/);
  if (!match) {
    // Try parsing as ISO date
    const date = new Date(timeStr);
    return isNaN(date.getTime()) ? null : date;
  }

  const value = parseInt(match[1], 10);
  const unit = match[2];
  const now = Date.now();

  const multipliers: Record<string, number> = {
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
  };

  return new Date(now - value * multipliers[unit]);
}

/**
 * Try to parse a log line into structured format
 * Handles common formats like:
 * - [2024-01-15 10:30:00] [INFO] message
 * - 2024-01-15T10:30:00.000Z info: message
 * - [timestamp] [level] [source] message
 */
function parseLogLine(line: string): LogEntry {
  // Try ISO timestamp format: 2024-01-15T10:30:00.000Z
  const isoMatch = line.match(
    /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z?)\s*(info|warn|error|debug)?:?\s*(.*)$/i
  );
  if (isoMatch) {
    return {
      timestamp: isoMatch[1],
      level: isoMatch[2]?.toLowerCase(),
      message: isoMatch[3],
    };
  }

  // Try bracket format: [2024-01-15 10:30:00] [INFO] message
  const bracketMatch = line.match(
    /^\[(\d{4}-\d{2}-\d{2}[^\]]*)\]\s*\[(info|warn|error|debug)\]\s*(.*)$/i
  );
  if (bracketMatch) {
    return {
      timestamp: bracketMatch[1],
      level: bracketMatch[2].toLowerCase(),
      message: bracketMatch[3],
    };
  }

  // MCP stdio places emoji/source text after its bracketed ISO timestamp.
  // Preserve that timestamp so incident-window queries cannot include newer lines.
  const mcpTimestamp = line.match(/^\[(\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2}))\]\s*(.*)$/);
  if (mcpTimestamp) {
    return { timestamp: mcpTimestamp[1], message: mcpTimestamp[2] };
  }

  // Try electron-log format: [date] [level] message
  const electronLogMatch = line.match(
    /^\[(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\.\d{3})\]\s*\[(\w+)\]\s*(.*)$/
  );
  if (electronLogMatch) {
    return {
      timestamp: electronLogMatch[1],
      level: electronLogMatch[2].toLowerCase(),
      message: electronLogMatch[3],
    };
  }

  // Fallback: return as plain message
  return { message: line };
}

/**
 * Check if a log entry matches the level filter
 */
function matchesLevel(entry: LogEntry, level: LogLevel): boolean {
  if (level === 'all') return true;

  const levelPriority: Record<string, number> = {
    debug: 0,
    info: 1,
    warn: 2,
    error: 3,
  };

  const entryLevel = entry.level || 'info';
  const minPriority = levelPriority[level] ?? 0;
  const entryPriority = levelPriority[entryLevel] ?? 1;

  return entryPriority >= minPriority;
}

/**
 * View application logs for debugging the Aglit AI desktop app.
 */
export class ViewAppLogsTool extends BaseTool {
  get id(): string {
    return 'p1_system_view_app_logs';
  }

  get description(): string {
    return `Read application logs from the Aglit AI desktop app for debugging.
Supports filtering by source, level, time range, search patterns, and exact task, agent, user, or session IDs.`;
  }

  get shortDescription(): string {
    return 'View app logs for debugging';
  }

  get categories(): string[] {
    return ['System', 'Debug'];
  }

  async execute(
    args: Record<string, unknown>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const source = (args.source as LogSource) || 'main';
    const lines = Math.min(Math.max(Number(args.lines) || DEFAULT_LINES, 1), MAX_LINES);
    const level = (args.level as LogLevel) || 'all';
    const search = typeof args.search === 'string' ? args.search : undefined;
    const since = typeof args.since === 'string' ? parseRelativeTime(args.since) : undefined;
    const until = typeof args.until === 'string' ? parseRelativeTime(args.until) : undefined;
    const errorsOnly = args.errorsOnly === true;
    const contextFilters = {
      taskId: args.task_id as string | undefined,
      employeeId: args.employee_id as string | undefined,
      userId: args.user_id as string | undefined,
      sessionId: args.session_id as string | undefined,
    };

    const effectiveLevel = errorsOnly ? 'error' : level;
    const logDir = getLogDirectory();

    try {
      const filenames = getLogFilename(source);
      const fileList = Array.isArray(filenames) ? filenames : [filenames];

      const allEntries: Array<LogEntry & { sourceFile?: string }> = [];
      const processedPaths: string[] = [];

      for (const filename of fileList) {
        const logPath = path.join(logDir, filename);
        processedPaths.push(logPath);

        if (!fs.existsSync(logPath)) {
          continue;
        }

        try {
          const content = fs.readFileSync(logPath, 'utf-8');
          const logLines = content.split('\n').filter(line => line.trim());

          for (const line of logLines) {
            const entry = parseLogLine(line);
            const logContext = parseLogContext(entry.message);
            if (!matchesLogContext(logContext, contextFilters)) continue;
            entry.source = entry.source || filename;

            // Apply filters
            if (!matchesLevel(entry, effectiveLevel)) continue;

            if (search) {
              const searchLower = search.toLowerCase();
              if (!entry.message.toLowerCase().includes(searchLower)) continue;
            }

            if (since && entry.timestamp) {
              const entryDate = new Date(entry.timestamp);
              if (!isNaN(entryDate.getTime()) && entryDate < since) continue;
            }

            if (until && entry.timestamp) {
              const entryDate = new Date(entry.timestamp);
              if (!isNaN(entryDate.getTime()) && entryDate > until) continue;
            }

            allEntries.push({ ...entry, ...logContext, sourceFile: filename });
          }
        } catch (readError) {
          // Skip files that can't be read
          console.warn(`Failed to read log file ${logPath}:`, readError);
        }
      }

      // Sort by timestamp if available, then take last N lines
      allEntries.sort((a, b) => {
        if (!a.timestamp || !b.timestamp) return 0;
        return new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime();
      });

      const recentEntries = allEntries.slice(-lines);

      // Format output
      const formattedLogs = recentEntries.map(entry => ({
        timestamp: entry.timestamp,
        level: entry.level,
        message: entry.message,
        source: entry.sourceFile,
        sessionId: entry.sessionId,
        taskId: entry.taskId,
        employeeId: entry.employeeId,
        userId: entry.userId,
      }));

      const rawText = recentEntries
        .map(entry => {
          const parts = [];
          if (entry.timestamp) parts.push(`[${entry.timestamp}]`);
          if (entry.level) parts.push(`[${entry.level.toUpperCase()}]`);
          if (entry.sourceFile && source === 'all') parts.push(`[${entry.sourceFile}]`);
          parts.push(entry.message);
          return parts.join(' ');
        })
        .join('\n');

      return this.createSuccessResult(
        {
          source,
          logPath: processedPaths.join(', '),
          totalLines: allEntries.length,
          returnedLines: recentEntries.length,
          logs: formattedLogs,
          rawText,
        },
        'system',
        `Retrieved ${recentEntries.length} log entries from ${source}.\n\n${rawText.slice(-2000)}${rawText.length > 2000 ? '\n...(truncated)' : ''}`
      );
    } catch (error) {
      return this.createErrorResult(
        `Failed to read logs: ${error instanceof Error ? error.message : String(error)}`,
        { windowId: 'system' }
      );
    }
  }
}
