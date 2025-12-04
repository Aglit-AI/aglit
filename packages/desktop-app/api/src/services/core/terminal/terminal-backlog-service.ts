/**
 * TerminalBacklogService - Terminal output buffer management
 *
 * Handles:
 * - In-memory backlog storage per terminal
 * - Backlog persistence to disk
 * - Backlog retrieval and truncation
 * - ANSI code handling
 */

import * as fs from 'fs';
import * as path from 'path';
import { singleton } from 'tsyringe';

export interface BacklogEntry {
  content: string;
  timestamp: number;
}

export interface BacklogOptions {
  maxSize?: number; // Maximum characters to keep
  persistPath?: string; // Path to persist backlog
}

const DEFAULT_MAX_BACKLOG_SIZE = 1024 * 1024; // 1MB default

@singleton()
export class TerminalBacklogService {
  private backlogs: Map<string, string> = new Map();
  private persistPaths: Map<string, string> = new Map();
  private maxSizes: Map<string, number> = new Map();

  constructor() {
    console.log('📜 [TerminalBacklogService] Initialized');
  }

  /**
   * Initialize backlog for a terminal
   */
  initializeBacklog(terminalId: string, options?: BacklogOptions): void {
    this.backlogs.set(terminalId, '');
    if (options?.persistPath) {
      this.persistPaths.set(terminalId, options.persistPath);
    }
    this.maxSizes.set(terminalId, options?.maxSize || DEFAULT_MAX_BACKLOG_SIZE);
  }

  /**
   * Append data to a terminal's backlog
   */
  appendToBacklog(terminalId: string, data: string): void {
    const current = this.backlogs.get(terminalId) || '';
    const maxSize = this.maxSizes.get(terminalId) || DEFAULT_MAX_BACKLOG_SIZE;

    let newBacklog = current + data;

    // Truncate if exceeds max size (keep the tail)
    if (newBacklog.length > maxSize) {
      newBacklog = newBacklog.slice(-maxSize);
    }

    this.backlogs.set(terminalId, newBacklog);
  }

  /**
   * Get the current backlog for a terminal
   */
  getBacklog(terminalId: string): string {
    return this.backlogs.get(terminalId) || '';
  }

  /**
   * Get backlog with line limit (from end)
   */
  getBacklogLines(terminalId: string, maxLines: number): string {
    const backlog = this.getBacklog(terminalId);
    if (!backlog) return '';

    const lines = backlog.split('\n');
    if (lines.length <= maxLines) {
      return backlog;
    }

    return lines.slice(-maxLines).join('\n');
  }

  /**
   * Clear backlog for a terminal
   */
  clearBacklog(terminalId: string): void {
    this.backlogs.set(terminalId, '');
  }

  /**
   * Remove backlog for a terminal (on close)
   */
  removeBacklog(terminalId: string): void {
    this.backlogs.delete(terminalId);
    this.persistPaths.delete(terminalId);
    this.maxSizes.delete(terminalId);
  }

  /**
   * Persist backlog to disk
   */
  async persistBacklog(terminalId: string): Promise<void> {
    const persistPath = this.persistPaths.get(terminalId);
    if (!persistPath) return;

    const backlog = this.backlogs.get(terminalId);
    if (!backlog) return;

    try {
      const dir = path.dirname(persistPath);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(persistPath, backlog, 'utf-8');
    } catch (error) {
      console.warn(`⚠️ [TerminalBacklogService] Failed to persist backlog for ${terminalId}:`, error);
    }
  }

  /**
   * Load backlog from disk
   */
  async loadBacklog(terminalId: string, persistPath: string): Promise<string> {
    try {
      if (fs.existsSync(persistPath)) {
        const content = fs.readFileSync(persistPath, 'utf-8');
        this.backlogs.set(terminalId, content);
        this.persistPaths.set(terminalId, persistPath);
        return content;
      }
    } catch (error) {
      console.warn(`⚠️ [TerminalBacklogService] Failed to load backlog for ${terminalId}:`, error);
    }
    return '';
  }

  /**
   * Get snapshot for a terminal (optionally loading from disk if not in memory)
   */
  async getBacklogSnapshot(
    terminalId: string,
    sessionId: string,
    agentId?: string,
    basePath?: string
  ): Promise<string> {
    // Try in-memory first
    const inMemory = this.backlogs.get(terminalId);
    if (inMemory && inMemory.trim().length > 0) {
      return inMemory;
    }

    // Try to load from disk
    if (basePath && sessionId) {
      const possiblePaths = [
        path.join(basePath, 'terminals', `terminal-${terminalId}`, 'backlog.txt'),
        path.join(basePath, 'backlog.txt'),
      ];

      if (agentId) {
        possiblePaths.unshift(
          path.join(basePath, 'agents', agentId, 'sessions', sessionId, 'terminals', `terminal-${terminalId}`, 'backlog.txt')
        );
      }

      for (const persistPath of possiblePaths) {
        try {
          if (fs.existsSync(persistPath)) {
            return fs.readFileSync(persistPath, 'utf-8');
          }
        } catch {
          // Continue to next path
        }
      }
    }

    return '';
  }

  /**
   * Strip ANSI escape codes from text
   */
  stripAnsiCodes(text: string): string {
    // eslint-disable-next-line no-control-regex
    return text.replace(/\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, '');
  }

  /**
   * Get backlog with ANSI codes stripped
   */
  getCleanBacklog(terminalId: string): string {
    const backlog = this.getBacklog(terminalId);
    return this.stripAnsiCodes(backlog);
  }

  /**
   * Get statistics about a terminal's backlog
   */
  getBacklogStats(terminalId: string): {
    size: number;
    lineCount: number;
    maxSize: number;
  } {
    const backlog = this.backlogs.get(terminalId) || '';
    return {
      size: backlog.length,
      lineCount: backlog.split('\n').length,
      maxSize: this.maxSizes.get(terminalId) || DEFAULT_MAX_BACKLOG_SIZE,
    };
  }
}
