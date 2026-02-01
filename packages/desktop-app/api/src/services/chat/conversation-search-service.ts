import Database, { Database as DatabaseType } from 'better-sqlite3';
import * as fs from 'fs';
import * as path from 'path';
import { inject, singleton } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';
import { stripPastedTags } from '../../utils/text-utils';

const VERBOSE_SEARCH_LOGS = process.env.AGLIT_VERBOSE_SEARCH_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_SEARCH_LOGS
  ? (...args) => console.log(...args)
  : () => {};

export interface SearchResult {
  sessionId: string;
  agentId: string;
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
 * Service for full-text search across conversation history using SQLite FTS5.
 * Indexes conversation.jsonl files and provides fast search capabilities.
 */
@singleton()
export class ConversationSearchService {
  private db: DatabaseType | null = null;
  private dbPath: string;
  private indexingInProgress = false;
  private lastIndexTime: Date | null = null;
  private dbInitFailed: { error: unknown; loggedAt: number } | null = null;

  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {
    this.dbPath = path.join(this.storageManager.userDataPath, 'search-index.db');
  }

  /**
   * Initialize the database and create tables if needed
   */
  private ensureDatabase(): DatabaseType | null {
    if (this.db) {
      return this.db;
    }
    if (this.dbInitFailed) {
      return null;
    }

    try {
      this.db = new Database(this.dbPath);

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
          file_mtime INTEGER NOT NULL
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

      verboseLog('🔍 [ConversationSearchService] Database initialized at:', this.dbPath);
      return this.db;
    } catch (error) {
      if (!this.dbInitFailed) {
        this.dbInitFailed = { error, loggedAt: Date.now() };
        console.error(
          '❌ [ConversationSearchService] Failed to initialize database (disabling search):',
          error
        );
        console.error(
          '⚠️ [ConversationSearchService] Run "pnpm --filter @aglit-ai/desktop-app run rebuild" to rebuild native modules.'
        );
      }
      return null;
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
          const sanitizedTitle = stripPastedTags(row.title || '').trim() || fallbackTitle;
          return {
            sessionId: row.session_id,
            agentId: row.agent_id,
            title: sanitizedTitle,
            snippet: row.snippet,
            lastActivity: new Date(row.last_activity),
            score: row.score,
          };
        });
    } catch (error) {
      console.error('❌ [ConversationSearchService] Search failed:', error);
      return [];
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
    if (this.indexingInProgress) {
      verboseLog('🔍 [ConversationSearchService] Indexing already in progress, skipping');
      return { indexed: 0, skipped: 0, errors: 0 };
    }

    this.indexingInProgress = true;
    const stats = { indexed: 0, skipped: 0, errors: 0 };

    try {
      const db = this.ensureDatabase();
      if (!db) {
        return stats;
      }
      const agentsPath = this.storageManager.getFullFilePath(['agents']);

      if (!fs.existsSync(agentsPath)) {
        verboseLog('🔍 [ConversationSearchService] No agents directory found');
        return stats;
      }

      const agents = fs.readdirSync(agentsPath).filter(name => {
        const agentPath = path.join(agentsPath, name);
        return fs.statSync(agentPath).isDirectory();
      });

      for (const agentId of agents) {
        const sessionsPath = path.join(agentsPath, agentId, 'sessions');
        if (!fs.existsSync(sessionsPath)) {
          continue;
        }

        const sessionDirs = fs.readdirSync(sessionsPath).filter(name => {
          const sessionPath = path.join(sessionsPath, name);
          return fs.statSync(sessionPath).isDirectory();
        });

        for (const sessionId of sessionDirs) {
          try {
            const result = await this.indexSession(db, agentId, sessionId);
            if (result === 'indexed') {
              stats.indexed++;
            } else if (result === 'skipped') {
              stats.skipped++;
            }
          } catch (error) {
            stats.errors++;
            console.warn(
              `⚠️ [ConversationSearchService] Failed to index session ${sessionId}:`,
              error
            );
          }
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
    sessionId: string
  ): Promise<'indexed' | 'skipped'> {
    const sessionPath = this.storageManager.getFullFilePath([
      'agents',
      agentId,
      'sessions',
      sessionId,
    ]);
    const conversationLogPath = path.join(sessionPath, 'conversation.jsonl');

    if (!fs.existsSync(conversationLogPath)) {
      return 'skipped';
    }

    const stat = fs.statSync(conversationLogPath);
    const fileMtime = stat.mtimeMs;

    // Check if already indexed and up to date
    const existing = db
      .prepare('SELECT file_mtime FROM indexed_sessions WHERE session_id = ?')
      .get(sessionId) as { file_mtime: number } | undefined;

    if (existing && existing.file_mtime >= fileMtime) {
      return 'skipped';
    }

    // Extract text content from conversation.jsonl
    const content = this.extractConversationText(conversationLogPath);
    if (!content || content.trim().length === 0) {
      return 'skipped';
    }

    // Extract title and last activity
    const { title, lastActivity } = this.extractSessionMetadata(sessionPath, sessionId);
    const sanitizedTitle = stripPastedTags(title).trim() || title;

    // Begin transaction for atomic update
    const transaction = db.transaction(() => {
      // Remove old entries if re-indexing
      if (existing) {
        db.prepare('DELETE FROM conversations_fts WHERE session_id = ?').run(sessionId);
        db.prepare('DELETE FROM indexed_sessions WHERE session_id = ?').run(sessionId);
      }

      // Insert into FTS table
      db.prepare(
        'INSERT INTO conversations_fts (session_id, agent_id, content) VALUES (?, ?, ?)'
      ).run(sessionId, agentId, content);

      // Insert metadata
      db.prepare(
        `
        INSERT INTO indexed_sessions (session_id, agent_id, title, last_activity, indexed_at, file_mtime)
        VALUES (?, ?, ?, ?, ?, ?)
      `
      ).run(sessionId, agentId, sanitizedTitle, lastActivity, Date.now(), fileMtime);
    });

    transaction();
    verboseLog(`🔍 [ConversationSearchService] Indexed session: ${agentId}/${sessionId}`);
    return 'indexed';
  }

  /**
   * Extract all text content from a conversation.jsonl file
   */
  private extractConversationText(conversationLogPath: string): string {
    try {
      const content = fs.readFileSync(conversationLogPath, 'utf-8');
      const lines = content.split('\n').filter(line => line.trim());
      const textParts: string[] = [];

      for (const line of lines) {
        try {
          const entry = JSON.parse(line);
          const entryMetadata =
            entry.metadata && typeof entry.metadata === 'object' ? entry.metadata : {};
          const hiddenFromConversation =
            entry.hiddenFromConversation === true ||
            entryMetadata.hiddenFromConversation === true ||
            entryMetadata.excludeFromLLM === true;
          if (hiddenFromConversation) {
            continue;
          }

          // Extract content from messages (strip pasted content tags)
          if (entry.content) {
            if (typeof entry.content === 'string') {
              textParts.push(stripPastedTags(entry.content));
            } else if (typeof entry.content === 'object' && entry.content.content) {
              textParts.push(stripPastedTags(String(entry.content.content)));
            }
          }

          // Extract tool names and arguments for searchability
          if (entry.tool_name) {
            textParts.push(entry.tool_name);
          }
          if (entry.arguments && typeof entry.arguments === 'object') {
            const argValues = Object.values(entry.arguments)
              .filter(v => typeof v === 'string')
              .join(' ');
            if (argValues) {
              textParts.push(argValues);
            }
          }
        } catch {
          // Skip malformed lines
        }
      }

      return textParts.join('\n');
    } catch (error) {
      console.warn(
        `⚠️ [ConversationSearchService] Failed to read conversation log: ${conversationLogPath}`,
        error
      );
      return '';
    }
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

    // Try to get title from session-config.json
    const configPath = path.join(sessionPath, 'session-config.json');
    if (fs.existsSync(configPath)) {
      try {
        const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
        if (config.title && typeof config.title === 'string') {
          const sanitizedConfigTitle = stripPastedTags(config.title).trim();
          if (sanitizedConfigTitle) {
            title = sanitizedConfigTitle;
          }
        }
      } catch {
        // Ignore parse errors
      }
    }

    // Try to get title from first user message if not in config
    const conversationLogPath = path.join(sessionPath, 'conversation.jsonl');
    if (fs.existsSync(conversationLogPath)) {
      try {
        const content = fs.readFileSync(conversationLogPath, 'utf-8');
        const lines = content.split('\n').filter(line => line.trim());
        const stat = fs.statSync(conversationLogPath);
        lastActivity = stat.mtimeMs;

        for (const line of lines) {
          try {
            const entry = JSON.parse(line);
            if (entry.role === 'user' && entry.content && typeof entry.content === 'string') {
              const preview = stripPastedTags(entry.content)
                .trim()
                .split(/\s+/)
                .slice(0, 6)
                .join(' ');
              if (preview.length > 0) {
                title = preview.length > 50 ? preview.substring(0, 50) + '...' : preview;
              }
              break;
            }
          } catch {
            // Skip malformed lines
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
    db.prepare('DELETE FROM conversations_fts WHERE session_id = ?').run(sessionId);
    db.prepare('DELETE FROM indexed_sessions WHERE session_id = ?').run(sessionId);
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
