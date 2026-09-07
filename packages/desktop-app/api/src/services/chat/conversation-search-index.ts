import type { Database as DatabaseType } from 'better-sqlite3';
import { createHash } from 'node:crypto';
import * as fs from 'fs';
import * as path from 'path';
import { resolveEnterpriseAgentDisplayName } from '../agent/enterprise-agent-display-name';
import type { FileStorageManager } from '../core/file-storage-manager';
import { stripPastedTags } from '../../utils/text-utils';
import {
  getSessionTimelineLastModified,
  hasSessionTimelineEntries,
  readRecentSessionTimelineEntries,
} from './session-timeline-log';
import { readSessionAgentIdFromPath } from './session-path-resolver';

const VERBOSE_SEARCH_LOGS = process.env.AGLIT_VERBOSE_SEARCH_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_SEARCH_LOGS
  ? (...args) => console.log(...args)
  : () => {};

const SEARCH_INDEX_SCHEMA_VERSION = 4;
const MAX_INDEXED_ENTRIES_PER_SESSION = 512;
const MAX_INDEXED_ENTRY_CHARS = 8 * 1024;
const MAX_INDEXED_SESSION_CHARS = 512 * 1024;
const BACKFILL_YIELD_EVERY = 1;
const BACKFILL_YIELD_MS = 20;

export interface SearchResult {
  sessionId: string;
  agentId: string;
  agentName?: string;
  title: string;
  snippet: string;
  lastActivity: Date;
  score: number;
}

interface IndexedSession {
  sessionId: string;
  agentId: string;
  title: string;
  lastActivity: number;
  indexedAt: number;
  fileMtime: number;
}

/**
 * Worker-owned full-text index. Synchronous SQLite and timeline I/O must stay off request threads.
 * Indexes session timeline logs and provides fast search capabilities.
 */
export class ConversationSearchIndex {
  private db: DatabaseType | null = null;
  private dbPath: string;
  private indexingInProgress = false;
  private indexingPromise: Promise<{ indexed: number; skipped: number; errors: number }> | null =
    null;
  private lastIndexTime: Date | null = null;
  private dbInitFailed: { error: unknown; loggedAt: number } | null = null;
  private backgroundBackfillStarted = false;

  constructor(
    private storageManager: Pick<FileStorageManager, 'userDataPath' | 'getFullFilePath'>,
    private openDatabase: (databasePath: string) => DatabaseType
  ) {
    this.dbPath = path.join(this.storageManager.userDataPath, 'search-index.db');
  }

  async indexSessionPaths(sessionPaths: string[]): Promise<void> {
    const db = this.ensureDatabase();
    if (!db) return;
    for (const sessionPath of sessionPaths) {
      const sessionId = path.basename(sessionPath);
      const agentId = this.resolveAgentIdFromSessionPath(sessionPath);
      if (!sessionId || !agentId) continue;
      await this.indexSession(db, agentId, sessionId, sessionPath).catch(error => {
        console.warn(
          `⚠️ [ConversationSearchService] Failed to incrementally index ${agentId}/${sessionId}:`,
          error
        );
      });
      await new Promise<void>(resolve => setImmediate(resolve));
    }
  }

  private resolveAgentIdFromSessionPath(sessionPath: string): string | null {
    const configPath = path.join(sessionPath, 'session-config.json');
    try {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { agentId?: unknown };
      if (typeof parsed.agentId === 'string' && parsed.agentId.trim()) {
        return parsed.agentId.trim();
      }
    } catch {
      // Fall through to deterministic agents/<agentId>/sessions/<sessionId> parsing.
    }
    const segments = path.resolve(sessionPath).split(path.sep);
    const sessionsIndex = segments.lastIndexOf('sessions');
    if (sessionsIndex > 1 && segments[sessionsIndex - 2] === 'agents') {
      return segments[sessionsIndex - 1] || null;
    }
    return null;
  }

  private startBackgroundBackfill(): void {
    if (this.backgroundBackfillStarted) return;
    this.backgroundBackfillStarted = true;
    const timer = setTimeout(() => {
      void this.indexAllConversations().catch(error => {
        console.warn('[ConversationSearchService] Background index backfill failed', error);
      });
    }, 0);
    timer.unref?.();
  }

  /**
   * Initialize the database and create tables if needed
   */
  private ensureDatabase(): DatabaseType | null {
    if (this.db) {
      return this.db;
    }
    if (this.dbInitFailed) {
      throw this.dbInitFailed.error;
    }

    try {
      this.db = this.openDatabase(this.dbPath);

      // Enable WAL mode for better concurrent read/write performance
      this.db.pragma('journal_mode = WAL');

      // Create metadata table for tracking indexed sessions
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS indexed_sessions (
          session_id TEXT PRIMARY KEY,
          agent_id TEXT NOT NULL,
          title TEXT,
          last_activity INTEGER NOT NULL,
          indexed_at INTEGER NOT NULL,
          file_mtime INTEGER NOT NULL,
          fts_rowid INTEGER,
          content_hash TEXT
        )
      `);

      // Create FTS5 virtual table for full-text search
      this.db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS conversations_fts USING fts5(
          session_id UNINDEXED,
          agent_id UNINDEXED,
          content,
          tokenize='porter unicode61'
        )
      `);

      const currentSchemaVersion = Number(this.db.pragma('user_version', { simple: true })) || 0;
      if (currentSchemaVersion < SEARCH_INDEX_SCHEMA_VERSION) {
        // FTS session_id is UNINDEXED. Deleting by that column scanned every conversation for
        // each message update. Version 4 stores the FTS rowid in indexed metadata for point
        // replacement/deletion. The index is derived; rebuild it atomically without walking
        // and deleting every legacy FTS document through the virtual table.
        this.db.transaction(() => {
          const columns = this.db!.pragma('table_info(indexed_sessions)') as Array<{
            name: string;
          }>;
          if (!columns.some(column => column.name === 'fts_rowid')) {
            this.db!.exec('ALTER TABLE indexed_sessions ADD COLUMN fts_rowid INTEGER');
          }
          if (!columns.some(column => column.name === 'content_hash')) {
            this.db!.exec('ALTER TABLE indexed_sessions ADD COLUMN content_hash TEXT');
          }
          this.db!.exec(`
            DROP TABLE conversations_fts;
            CREATE VIRTUAL TABLE conversations_fts USING fts5(
              session_id UNINDEXED, agent_id UNINDEXED, content, tokenize='porter unicode61'
            );
            DELETE FROM indexed_sessions;
          `);
          this.db!.pragma(`user_version = ${SEARCH_INDEX_SCHEMA_VERSION}`);
        })();
      }

      verboseLog('🔍 [ConversationSearchService] Database initialized at:', this.dbPath);
      return this.db;
    } catch (error) {
      if (!this.dbInitFailed) {
        this.dbInitFailed = { error, loggedAt: Date.now() };
        console.error(
          '❌ [ConversationSearchService] Failed to initialize database (disabling search):',
          error
        );
      }
      this.db?.close();
      this.db = null;
      throw error;
    }
  }

  /**
   * Search conversations for matching text
   */
  async search(query: string, limit = 20): Promise<SearchResult[]> {
    if (!query || query.trim().length === 0) {
      return [];
    }

    const db = this.ensureDatabase();
    if (!db) {
      return [];
    }
    // Search the durable index immediately. Older unindexed sessions are backfilled once in a
    // paced background pass; live writes arrive through the timeline change subscription above.
    this.startBackgroundBackfill();
    const searchQuery = this.sanitizeQuery(query);

    if (!searchQuery) {
      return [];
    }

    try {
      // Use FTS5 MATCH with BM25 ranking
      const stmt = db.prepare(`
        SELECT
          f.session_id,
          f.agent_id,
          s.title,
          s.last_activity,
          snippet(conversations_fts, 2, '<mark>', '</mark>', '...', 32) as snippet,
          bm25(conversations_fts) as score
        FROM conversations_fts f
        JOIN indexed_sessions s ON f.session_id = s.session_id
        WHERE conversations_fts MATCH ?
        ORDER BY score
        LIMIT ?
      `);

      const results = stmt.all(searchQuery, limit) as Array<{
        session_id: string;
        agent_id: string;
        title: string | null;
        last_activity: number;
        snippet: string;
        score: number;
      }>;

      return results
        .filter(row => !this.isSessionHidden(row.agent_id, row.session_id))
        .map(row => {
          const fallbackTitle = `Session ${row.session_id.split('-').pop()}`;
          const sanitizedTitle = this.isGenericSearchTitle(row.title)
            ? fallbackTitle
            : stripPastedTags(row.title || '').trim() || fallbackTitle;
          return {
            sessionId: row.session_id,
            agentId: row.agent_id,
            agentName: resolveEnterpriseAgentDisplayName(row.agent_id),
            title: sanitizedTitle,
            snippet: row.snippet,
            lastActivity: new Date(row.last_activity),
            score: row.score,
          };
        });
    } catch (error) {
      console.error('❌ [ConversationSearchService] Search failed:', error);
      throw error;
    }
  }

  /**
   * Sanitize and prepare query for FTS5 MATCH
   */
  private sanitizeQuery(query: string): string {
    // Remove special FTS5 characters that could cause syntax errors
    const sanitized = query
      .replace(/[":*^~]/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(term => term.length > 0)
      .map(term => `"${term}"*`) // Prefix matching for each term
      .join(' ');

    return sanitized;
  }

  /**
   * Index all conversations (runs in background)
   */
  async indexAllConversations(): Promise<{ indexed: number; skipped: number; errors: number }> {
    if (this.indexingPromise) {
      verboseLog('🔍 [ConversationSearchService] Indexing already in progress, joining');
      return await this.indexingPromise;
    }

    const indexingPromise = this.indexAllConversationsInternal();
    this.indexingPromise = indexingPromise;
    try {
      return await indexingPromise;
    } finally {
      if (this.indexingPromise === indexingPromise) {
        this.indexingPromise = null;
      }
    }
  }

  private async indexAllConversationsInternal(): Promise<{
    indexed: number;
    skipped: number;
    errors: number;
  }> {
    this.indexingInProgress = true;
    const stats = { indexed: 0, skipped: 0, errors: 0 };

    try {
      const db = this.ensureDatabase();
      if (!db) {
        return stats;
      }
      const sessionsPath = this.storageManager.getFullFilePath(['sessions']);

      if (!fs.existsSync(sessionsPath)) {
        verboseLog('🔍 [ConversationSearchService] No canonical sessions directory found');
        return stats;
      }

      const sessionDirs = (await fs.promises.readdir(sessionsPath, { withFileTypes: true }))
        .filter(entry => entry.isDirectory())
        .map(entry => entry.name);

      let visitedSessions = 0;

      for (const sessionId of sessionDirs) {
        try {
          const sessionPath = path.join(sessionsPath, sessionId);
          const agentId = readSessionAgentIdFromPath(sessionPath) || 'unknown-agent';
          const result = await this.indexSession(db, agentId, sessionId, sessionPath);
          if (result === 'indexed') {
            stats.indexed++;
          } else if (result === 'skipped') {
            stats.skipped++;
          }
          visitedSessions += 1;
          if (visitedSessions % BACKFILL_YIELD_EVERY === 0) {
            await new Promise(resolve => setTimeout(resolve, BACKFILL_YIELD_MS));
          }
        } catch (error) {
          stats.errors++;
          console.warn(
            `⚠️ [ConversationSearchService] Failed to index session ${sessionId}:`,
            error
          );
        }
      }

      this.lastIndexTime = new Date();
      verboseLog(
        `🔍 [ConversationSearchService] Indexing complete: ${stats.indexed} indexed, ${stats.skipped} skipped, ${stats.errors} errors`
      );
    } finally {
      this.indexingInProgress = false;
    }

    return stats;
  }

  /**
   * Index a single session
   */
  private async indexSession(
    db: DatabaseType,
    agentId: string,
    sessionId: string,
    explicitSessionPath?: string
  ): Promise<'indexed' | 'skipped'> {
    const sessionPath =
      explicitSessionPath ??
      this.storageManager.getFullFilePath(['agents', agentId, 'sessions', sessionId]);
    if (!hasSessionTimelineEntries(sessionPath)) {
      return 'skipped';
    }

    const fileMtime = getSessionTimelineLastModified(sessionPath);

    // Check if already indexed and up to date
    const existing = db
      .prepare(
        'SELECT file_mtime, fts_rowid, content_hash FROM indexed_sessions WHERE session_id = ?'
      )
      .get(sessionId) as
      | { file_mtime: number; fts_rowid: number; content_hash: string | null }
      | undefined;

    if (existing && existing.file_mtime >= fileMtime) {
      return 'skipped';
    }

    const content = this.extractConversationText(sessionPath);
    if (!content || content.trim().length === 0) {
      return 'skipped';
    }

    // Extract title and last activity
    const { title, lastActivity } = this.extractSessionMetadata(sessionPath, sessionId);
    const sanitizedTitle = stripPastedTags(title).trim() || title;
    const contentHash = createHash('sha256')
      .update(JSON.stringify([agentId, sanitizedTitle, content]))
      .digest('hex');
    if (existing?.content_hash === contentHash) {
      // Tool/frame updates also change the timeline. Preserve activity ordering without
      // re-tokenizing the same human conversation after every unrelated device event.
      db.prepare(
        'UPDATE indexed_sessions SET file_mtime = ?, last_activity = ?, indexed_at = ? WHERE session_id = ?'
      ).run(fileMtime, lastActivity, Date.now(), sessionId);
      return 'skipped';
    }

    // Begin transaction for atomic update
    const transaction = db.transaction(() => {
      // Remove old entries if re-indexing
      if (existing) {
        db.prepare('DELETE FROM conversations_fts WHERE rowid = ?').run(existing.fts_rowid);
        db.prepare('DELETE FROM indexed_sessions WHERE session_id = ?').run(sessionId);
      }

      // Insert into FTS table
      const inserted = db
        .prepare('INSERT INTO conversations_fts (session_id, agent_id, content) VALUES (?, ?, ?)')
        .run(sessionId, agentId, content);

      // Insert metadata
      db.prepare(
        `
        INSERT INTO indexed_sessions (session_id, agent_id, title, last_activity, indexed_at, file_mtime, fts_rowid, content_hash)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `
      ).run(
        sessionId,
        agentId,
        sanitizedTitle,
        lastActivity,
        Date.now(),
        fileMtime,
        inserted.lastInsertRowid,
        contentHash
      );
    });

    transaction();
    verboseLog(`🔍 [ConversationSearchService] Indexed session: ${agentId}/${sessionId}`);
    return 'indexed';
  }

  /**
   * Extract all text content from a session timeline.
   */
  private extractConversationText(sessionPath: string): string {
    try {
      const textParts: string[] = [];
      let indexedChars = 0;

      const appendBoundedText = (value: unknown): void => {
        if (typeof value !== 'string' || indexedChars >= MAX_INDEXED_SESSION_CHARS) {
          return;
        }
        const remaining = MAX_INDEXED_SESSION_CHARS - indexedChars;
        const bounded = stripPastedTags(value.slice(0, MAX_INDEXED_ENTRY_CHARS))
          .trim()
          .slice(0, Math.min(MAX_INDEXED_ENTRY_CHARS, remaining));
        if (!bounded) {
          return;
        }
        textParts.push(bounded);
        indexedChars += bounded.length + 1;
      };

      const entries = readRecentSessionTimelineEntries(sessionPath, {
        limit: MAX_INDEXED_ENTRIES_PER_SESSION,
        newestFirst: false,
        predicate: entry => entry.role === 'user' || entry.role === 'assistant',
      });
      for (const entry of entries) {
        try {
          const entryMetadata =
            entry.metadata && typeof entry.metadata === 'object'
              ? (entry.metadata as Record<string, unknown>)
              : {};
          const hiddenFromConversation =
            entry.hiddenFromConversation === true ||
            (entryMetadata.hiddenFromConversation as boolean | undefined) === true ||
            (entryMetadata.excludeFromLLM as boolean | undefined) === true;
          if (hiddenFromConversation) {
            continue;
          }

          // Extract content from messages (strip pasted content tags)
          if (entry.content) {
            if (typeof entry.content === 'string') {
              appendBoundedText(entry.content);
            } else if (typeof entry.content === 'object' && entry.content) {
              const contentRecord = entry.content as Record<string, unknown>;
              if (contentRecord.content !== undefined) {
                appendBoundedText(String(contentRecord.content));
              }
            }
          }

          // Tool results and arguments intentionally remain out of the conversation index. They
          // commonly contain entire terminal buffers, generated build trees, coverage files, or
          // nested task payloads and are not human chat content.
        } catch {
          // Skip malformed lines
        }
      }

      return textParts.join('\n');
    } catch (error) {
      console.warn(
        `⚠️ [ConversationSearchService] Failed to read session timeline: ${sessionPath}`,
        error
      );
      return '';
    }
  }

  private isGenericSearchTitle(title?: string | null): boolean {
    const normalized = title?.trim() ?? '';
    if (!normalized) {
      return true;
    }
    const lower = normalized.toLowerCase();
    if (
      lower === 'session' ||
      lower === 'untitled' ||
      lower === 'untitled task' ||
      lower === 'untitled chat' ||
      lower === 'chat' ||
      lower === 'new chat' ||
      lower === 'chat session task' ||
      lower === 'active session' ||
      lower.startsWith('chat with ') ||
      /^(?:continue this same|continue this exact|continue the existing|continue from where you left off\b|resume on the\b|you are continuing\b|acknowledge this continuation\b|continuation-e2e-)/i.test(
        normalized
      )
    ) {
      return true;
    }
    return (
      /^session\s+[0-9a-f]{6,}(?:-[0-9a-f]+)*$/i.test(normalized) ||
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(normalized)
    );
  }

  /**
   * Extract session metadata (title, lastActivity) from session files
   */
  private extractSessionMetadata(
    sessionPath: string,
    sessionId: string
  ): { title: string; lastActivity: number } {
    let title = `Session ${sessionId.split('-').pop()}`;
    let lastActivity = Date.now();

    const configPath = path.join(sessionPath, 'session-config.json');
    if (fs.existsSync(configPath)) {
      try {
        const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
        if (config.title && typeof config.title === 'string') {
          const sanitizedConfigTitle = stripPastedTags(config.title).trim();
          if (sanitizedConfigTitle && !this.isGenericSearchTitle(sanitizedConfigTitle)) {
            title = sanitizedConfigTitle;
          }
        }
      } catch {
        // Ignore parse errors
      }
    }

    if (hasSessionTimelineEntries(sessionPath)) {
      try {
        lastActivity = getSessionTimelineLastModified(sessionPath);
        if (this.isGenericSearchTitle(title)) {
          const entries = readRecentSessionTimelineEntries(sessionPath, {
            limit: 20,
            newestFirst: false,
            predicate: entry => entry.role === 'user',
          });

          for (const entry of entries) {
            if (entry.role !== 'user' || typeof entry.content !== 'string') {
              continue;
            }
            const preview = stripPastedTags(entry.content)
              .trim()
              .split(/\s+/)
              .slice(0, 6)
              .join(' ');
            if (!preview || this.isGenericSearchTitle(preview)) {
              continue;
            }
            title = preview.length > 50 ? `${preview.substring(0, 50)}...` : preview;
            break;
          }
        }
      } catch {
        // Ignore read errors
      }
    }

    return { title, lastActivity };
  }

  private isSessionHidden(agentId: string, sessionId: string): boolean {
    if (!agentId || !sessionId) {
      return false;
    }
    if (sessionId.toLowerCase().includes('hidden')) {
      return true;
    }
    const sessionPath = this.storageManager.getFullFilePath([
      'agents',
      agentId,
      'sessions',
      sessionId,
    ]);
    const configPath = path.join(sessionPath, 'session-config.json');
    if (!fs.existsSync(configPath)) {
      return false;
    }
    try {
      const raw = fs.readFileSync(configPath, 'utf-8');
      const parsed = JSON.parse(raw) as {
        hidden?: boolean;
        hiddenUntilUserMessage?: boolean;
      };
      return parsed.hidden === true || parsed.hiddenUntilUserMessage === true;
    } catch {
      return false;
    }
  }

  /**
   * Remove a session from the index
   */
  async removeSession(sessionId: string): Promise<void> {
    const db = this.ensureDatabase();
    if (!db) {
      return;
    }
    db.transaction(() => {
      const existing = db
        .prepare('SELECT fts_rowid FROM indexed_sessions WHERE session_id = ?')
        .get(sessionId) as { fts_rowid: number } | undefined;
      if (existing)
        db.prepare('DELETE FROM conversations_fts WHERE rowid = ?').run(existing.fts_rowid);
      db.prepare('DELETE FROM indexed_sessions WHERE session_id = ?').run(sessionId);
    })();
    verboseLog(`🔍 [ConversationSearchService] Removed session from index: ${sessionId}`);
  }

  /**
   * Clear the entire search index
   */
  async clearIndex(): Promise<void> {
    const db = this.ensureDatabase();
    if (!db) {
      return;
    }
    db.exec('DELETE FROM conversations_fts');
    db.exec('DELETE FROM indexed_sessions');
    verboseLog('🔍 [ConversationSearchService] Search index cleared');
  }

  /**
   * Get index statistics
   */
  getStats(): { totalIndexed: number; lastIndexTime: Date | null; dbPath: string } {
    const db = this.ensureDatabase();
    if (!db) {
      return {
        totalIndexed: 0,
        lastIndexTime: this.lastIndexTime,
        dbPath: this.dbPath,
      };
    }
    const count = db.prepare('SELECT COUNT(*) as count FROM indexed_sessions').get() as {
      count: number;
    };

    return {
      totalIndexed: count.count,
      lastIndexTime: this.lastIndexTime,
      dbPath: this.dbPath,
    };
  }

  /**
   * Close the database connection
   */
  close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
      verboseLog('🔍 [ConversationSearchService] Database closed');
    }
  }
}
