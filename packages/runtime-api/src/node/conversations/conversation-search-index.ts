import { canonicalStoredEmployeeId } from '../identity/installed-employee-identity';
import type { ConversationSearchResult } from '@aglit-ai/types';
import { isExactConversationTicketMatch, readConversationTicketId } from './conversation-search-ticket';
import type { SearchDatabase as DatabaseType } from './conversation-search-bindings';
import { createHash } from 'node:crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { HistoryStorage as FileStorageManager } from './history-runtime-bindings';
import { stripPastedTags } from './history-text-utils';
import {
  getSessionTimelineLastModified,
  hasSessionTimelineEntries,
  getSessionTimelineDir,
  getSessionTimelineManifest,
  readSessionSearchChunk,
} from './session-timeline-log';
import { buildChunkFileName } from './session-timeline-manifest';
import { readSessionEmployeeIdFromPath } from './session-path-resolver';

const VERBOSE_SEARCH_LOGS = process.env.AGLIT_VERBOSE_SEARCH_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_SEARCH_LOGS
  ? (...args) => console.log(...args)
  : () => {};

const SEARCH_INDEX_SCHEMA_VERSION = 5;
const MAX_INDEXED_ENTRIES_PER_SESSION = 512;
const MAX_INDEXED_ENTRY_CHARS = 8 * 1024;
const MAX_INDEXED_SESSION_CHARS = 512 * 1024;
const BACKFILL_YIELD_EVERY = 1;
const BACKFILL_YIELD_MS = 20;

type SearchMessage = { role: string; text: string; userTitle: string };
type SearchChunk = { version: string; rows: SearchMessage[]; cost: number };
const MAX_SEARCH_CACHE_CHARS = 4 * 1024 * 1024;

export type SearchResult = ConversationSearchResult;

type SearchIndexRow = {
  session_id: string;
  employee_id: string;
  title: string | null;
  last_activity: number;
  snippet: string;
  score: number;
};

type SessionSearchConfig = {
  title?: unknown;
  hidden?: boolean;
  hiddenUntilUserMessage?: boolean;
};

interface IndexedSession {
  sessionId: string;
  employeeId: string;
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
  private readonly searchChunks = new Map<string, SearchChunk>();
  private searchCacheChars = 0;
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
      const employeeId = this.resolveEmployeeIdFromSessionPath(sessionPath);
      if (!sessionId || !employeeId) continue;
      await this.indexSession(db, employeeId, sessionId, sessionPath).catch(error => {
        console.warn(
          `⚠️ [ConversationSearchService] Failed to incrementally index ${employeeId}/${sessionId}:`,
          error
        );
      });
      await new Promise<void>(resolve => setImmediate(resolve));
    }
  }

  private resolveEmployeeIdFromSessionPath(sessionPath: string): string | null {
    const configPath = path.join(sessionPath, 'session-config.json');
    try {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { employeeId?: unknown };
      if (typeof parsed.employeeId === 'string' && parsed.employeeId.trim()) {
        return parsed.employeeId.trim();
      }
    } catch {
      // Fall through to deterministic agents/<employeeId>/sessions/<sessionId> parsing.
    }
    const segments = path.resolve(sessionPath).split(path.sep);
    const sessionsIndex = segments.lastIndexOf('sessions');
    if (sessionsIndex > 1 && segments[sessionsIndex - 2] === 'agents') {
      const stored = segments[sessionsIndex - 1];
      return stored ? canonicalStoredEmployeeId(this.storageManager.userDataPath, stored) : null;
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
          employee_id TEXT NOT NULL,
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
          employee_id UNINDEXED,
          content,
          tokenize='porter unicode61'
        )
      `);

      const currentSchemaVersion = Number(this.db.pragma('user_version', { simple: true })) || 0;
      if (currentSchemaVersion < 4) {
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
              session_id UNINDEXED, employee_id UNINDEXED, content, tokenize='porter unicode61'
            );
            DELETE FROM indexed_sessions;
          `);
          this.db!.pragma('user_version = 4');
        })();
      }
      if (currentSchemaVersion < SEARCH_INDEX_SCHEMA_VERSION) {
        this.db.transaction(() => {
          this.db!.exec(`
            ALTER TABLE indexed_sessions ADD COLUMN ticket_id TEXT;
            CREATE INDEX IF NOT EXISTS indexed_sessions_by_ticket
              ON indexed_sessions (employee_id, ticket_id COLLATE NOCASE, last_activity DESC);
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
  async search(query: string, limit = 20, employeeId?: string): Promise<SearchResult[]> {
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
          f.employee_id,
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

      const textRows = stmt.all(searchQuery, limit) as SearchIndexRow[];
      const exactRows = employeeId ? db.prepare(`
        SELECT session_id, employee_id, title, last_activity, '' AS snippet, 0 AS score
        FROM indexed_sessions
        WHERE employee_id = ? AND ticket_id = ? COLLATE NOCASE
        ORDER BY last_activity DESC
        LIMIT ?
      `).all(employeeId, query.trim(), limit) as SearchIndexRow[] : [];
      const results = new Map([...exactRows, ...textRows].map(row => [row.session_id, row]));
      const textIds = new Set(textRows.map(row => row.session_id));

      return [...results.values()].flatMap(row => {
          const sessionPath = this.storageManager.getFullFilePath([
            'agents', row.employee_id, 'sessions', row.session_id,
          ]);
          const config = this.readSearchConfig(sessionPath);
          if (row.session_id.toLowerCase().includes('hidden') ||
            config?.hidden === true || config?.hiddenUntilUserMessage === true) return [];
          const ticketId = readConversationTicketId(config);
          if (!textIds.has(row.session_id) && !isExactConversationTicketMatch(query, ticketId)) return [];
          const fallbackTitle = `Session ${row.session_id.split('-').pop()}`;
          const sanitizedTitle = this.isGenericSearchTitle(row.title)
            ? fallbackTitle
            : stripPastedTags(row.title || '').trim() || fallbackTitle;
          return [{
            sessionId: row.session_id,
            employeeId: row.employee_id,
            ticketId,
            title: sanitizedTitle,
            snippet: row.snippet,
            lastActivity: new Date(row.last_activity),
            score: row.score,
          }];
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
          const employeeId = readSessionEmployeeIdFromPath(sessionPath) || 'unknown-agent';
          const result = await this.indexSession(db, employeeId, sessionId, sessionPath);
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
    employeeId: string,
    sessionId: string,
    explicitSessionPath?: string
  ): Promise<'indexed' | 'skipped'> {
    const sessionPath =
      explicitSessionPath ??
      this.storageManager.getFullFilePath(['agents', employeeId, 'sessions', sessionId]);
    if (!hasSessionTimelineEntries(sessionPath)) {
      return 'skipped';
    }

    const fileMtime = getSessionTimelineLastModified(sessionPath);
    const config = this.readSearchConfig(sessionPath);
    const ticketId = readConversationTicketId(config) ?? '';

    // Check if already indexed and up to date
    const existing = db
      .prepare(
        'SELECT file_mtime, fts_rowid, content_hash, ticket_id FROM indexed_sessions WHERE session_id = ?'
      )
      .get(sessionId) as
      | { file_mtime: number; fts_rowid: number; content_hash: string | null; ticket_id: string | null }
      | undefined;

    if (existing && existing.ticket_id !== ticketId) {
      db.prepare('UPDATE indexed_sessions SET ticket_id = ? WHERE session_id = ?').run(ticketId, sessionId);
    }
    if (existing && existing.file_mtime >= fileMtime) {
      return 'skipped';
    }

    const content = this.extractConversationText(sessionPath);
    if (!content || content.trim().length === 0) {
      return 'skipped';
    }

    // Extract title and last activity
    const { title, lastActivity } = this.extractSessionMetadata(sessionPath, sessionId, config);
    const sanitizedTitle = stripPastedTags(title).trim() || title;
    const contentHash = createHash('sha256')
      .update(JSON.stringify([employeeId, sanitizedTitle, content]))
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
        .prepare('INSERT INTO conversations_fts (session_id, employee_id, content) VALUES (?, ?, ?)')
        .run(sessionId, employeeId, content);

      // Insert metadata
      db.prepare(
        `
        INSERT INTO indexed_sessions (session_id, employee_id, title, last_activity, indexed_at, file_mtime, fts_rowid, content_hash, ticket_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `
      ).run(
        sessionId,
        employeeId,
        sanitizedTitle,
        lastActivity,
        Date.now(),
        fileMtime,
        inserted.lastInsertRowid,
        contentHash,
        ticketId
      );
    });

    transaction();
    verboseLog(`🔍 [ConversationSearchService] Indexed session: ${employeeId}/${sessionId}`);
    return 'indexed';
  }

  private recentSearchMessages(sessionPath: string, limit: number, usersOnly = false): SearchMessage[] {
    const chunks = getSessionTimelineManifest(sessionPath)?.chunks ?? [];
    const recent: SearchMessage[] = [];
    for (let index = chunks.length - 1; index >= 0 && recent.length < limit; index--) {
      const chunk = chunks[index]!;
      if (!chunk.counts.user && (usersOnly || !chunk.counts.assistant)) continue;
      const file = path.join(getSessionTimelineDir(sessionPath), buildChunkFileName(chunk.chunkId));
      const stat = fs.statSync(file, { bigint: true });
      const version = [stat.ino, stat.ctimeNs, stat.size, chunk.lastSequence].join('/');
      let cached = this.searchChunks.get(file);
      if (cached) {
        this.searchChunks.delete(file);
        this.searchCacheChars -= cached.cost;
      }
      if (cached?.version !== version) {
        const rows = readSessionSearchChunk(file).map(entry => {
          const content = entry.content;
          const nested = content && typeof content === 'object' ?
            (content as Record<string, unknown>).content : undefined;
          const value = typeof content === 'string' ? content : nested !== undefined ? String(nested) : '';
          const text = stripPastedTags(value.slice(0, MAX_INDEXED_ENTRY_CHARS)).trim();
          const userTitle = entry.role === 'user' && typeof content === 'string'
            ? stripPastedTags(content).trim().split(/\s+/, 6).join(' ').slice(0, 51) : '';
          return { role: entry.role, text, userTitle };
        });
        cached = { version, rows, cost: rows.reduce((n, row) => n + row.text.length + row.userTitle.length + 64, 64) };
      }
      this.searchChunks.set(file, cached);
      this.searchCacheChars += cached.cost;
      while (this.searchCacheChars > MAX_SEARCH_CACHE_CHARS || this.searchChunks.size > 1024) {
        const oldest = this.searchChunks.keys().next().value!;
        this.searchCacheChars -= this.searchChunks.get(oldest)!.cost;
        this.searchChunks.delete(oldest);
      }
      for (let row = cached.rows.length - 1; row >= 0 && recent.length < limit; row--) {
        const message = cached.rows[row]!;
        if (!usersOnly || message.role === 'user') recent.push(message);
      }
    }
    return recent.reverse();
  }

  private extractConversationText(sessionPath: string): string {
    const parts: string[] = [];
    let remaining = MAX_INDEXED_SESSION_CHARS;
    for (const message of this.recentSearchMessages(sessionPath, MAX_INDEXED_ENTRIES_PER_SESSION)) {
      if (!message.text) continue;
      const text = message.text.slice(0, remaining);
      parts.push(text);
      remaining -= text.length + 1;
      if (remaining <= 0) break;
    }
    return parts.join('\n');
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
    sessionId: string,
    config: SessionSearchConfig | undefined
  ): { title: string; lastActivity: number } {
    let title = `Session ${sessionId.split('-').pop()}`;
    let lastActivity = Date.now();

    if (typeof config?.title === 'string') {
      const sanitizedConfigTitle = stripPastedTags(config.title).trim();
      if (sanitizedConfigTitle && !this.isGenericSearchTitle(sanitizedConfigTitle)) {
        title = sanitizedConfigTitle;
      }
    }

    if (hasSessionTimelineEntries(sessionPath)) {
      try {
        lastActivity = getSessionTimelineLastModified(sessionPath);
        if (this.isGenericSearchTitle(title)) {
          for (const { userTitle: preview } of this.recentSearchMessages(sessionPath, 20, true)) {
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

  private readSearchConfig(sessionPath: string): SessionSearchConfig | undefined {
    const configPath = path.join(sessionPath, 'session-config.json');
    try {
      return JSON.parse(fs.readFileSync(configPath, 'utf-8')) as SessionSearchConfig;
    } catch {
      return undefined;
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
