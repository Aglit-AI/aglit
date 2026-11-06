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
  initializeBacklog(windowId: string, options?: BacklogOptions): void {
    this.backlogs.set(windowId, '');
    if (options?.persistPath) {
      this.persistPaths.set(windowId, options.persistPath);
    }
    this.maxSizes.set(windowId, options?.maxSize || DEFAULT_MAX_BACKLOG_SIZE);
  }

  /**
   * Append data to a terminal's backlog
   */
  appendToBacklog(windowId: string, data: string): void {
    const current = this.backlogs.get(windowId) || '';
    const maxSize = this.maxSizes.get(windowId) || DEFAULT_MAX_BACKLOG_SIZE;

    let newBacklog = current + data;

    // Truncate if exceeds max size (keep the tail)
    if (newBacklog.length > maxSize) {
      newBacklog = newBacklog.slice(-maxSize);
    }

    this.backlogs.set(windowId, newBacklog);
  }

  /**
   * Get the current backlog for a terminal
   */
  getBacklog(windowId: string): string {
    return this.backlogs.get(windowId) || '';
  }

  /**
   * Get backlog with line limit (from end)
   */
  getBacklogLines(windowId: string, maxLines: number): string {
    const backlog = this.getBacklog(windowId);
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
  clearBacklog(windowId: string): void {
    this.backlogs.set(windowId, '');
  }

  /**
   * Remove backlog for a terminal (on close)
   */
  removeBacklog(windowId: string): void {
    this.backlogs.delete(windowId);
    this.persistPaths.delete(windowId);
    this.maxSizes.delete(windowId);
  }

  /**
   * Persist backlog to disk
   */
  async persistBacklog(windowId: string): Promise<void> {
    const persistPath = this.persistPaths.get(windowId);
    if (!persistPath) return;

    const backlog = this.backlogs.get(windowId);
    if (!backlog) return;

    try {
      const dir = path.dirname(persistPath);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(persistPath, backlog, 'utf-8');
    } catch (error) {
      console.warn(`⚠️ [TerminalBacklogService] Failed to persist backlog for ${windowId}:`, error);
    }
  }

  /**
   * Load backlog from disk
   */
  async loadBacklog(windowId: string, persistPath: string): Promise<string> {
    try {
      if (fs.existsSync(persistPath)) {
        const content = fs.readFileSync(persistPath, 'utf-8');
        const maxSize = this.maxSizes.get(windowId) || DEFAULT_MAX_BACKLOG_SIZE;
        const boundedContent = content.slice(-maxSize);
        this.backlogs.set(windowId, boundedContent);
        this.persistPaths.set(windowId, persistPath);
        return boundedContent;
      }
    } catch (error) {
      console.warn(`⚠️ [TerminalBacklogService] Failed to load backlog for ${windowId}:`, error);
    }
    return '';
  }

  /**
   * Get snapshot for a terminal (optionally loading from disk if not in memory)
   */
  async getBacklogSnapshot(
    windowId: string,
    sessionId: string,
    employeeId?: string,
    basePath?: string
  ): Promise<string> {
    // Try in-memory first
    const inMemory = this.backlogs.get(windowId);
    if (inMemory && inMemory.trim().length > 0) {
      return inMemory;
    }

    // Try to load from disk
    if (basePath && sessionId) {
      const possiblePaths = [
        path.join(basePath, 'terminals', `terminal-${windowId}`, 'backlog.txt'),
        path.join(basePath, 'backlog.txt'),
      ];

      for (const persistPath of possiblePaths) {
        try {
          if (fs.existsSync(persistPath)) {
            return fs
              .readFileSync(persistPath, 'utf-8')
              .slice(-(this.maxSizes.get(windowId) || DEFAULT_MAX_BACKLOG_SIZE));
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
  getCleanBacklog(windowId: string): string {
    const backlog = this.getBacklog(windowId);
    return this.stripAnsiCodes(backlog);
  }

  /**
   * Get statistics about a terminal's backlog
   */
  getBacklogStats(windowId: string): {
    size: number;
    lineCount: number;
    maxSize: number;
  } {
    const backlog = this.backlogs.get(windowId) || '';
    return {
      size: backlog.length,
      lineCount: backlog.split('\n').length,
      maxSize: this.maxSizes.get(windowId) || DEFAULT_MAX_BACKLOG_SIZE,
    };
  }
}
