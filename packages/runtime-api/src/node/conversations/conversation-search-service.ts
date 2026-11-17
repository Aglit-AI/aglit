import type { ConversationSearchBindings } from './conversation-search-bindings';
import { Worker } from 'node:worker_threads';
import { subscribeToSessionTimelineChanges } from './session-timeline-log';
import type { SearchResult } from './conversation-search-index';

export type { SearchResult } from './conversation-search-index';
type IndexStats = { indexed: number; skipped: number; errors: number };
type SearchStats = { totalIndexed: number; lastIndexTime: Date | null; dbPath: string };
type SearchMethod =
  | 'search'
  | 'indexAllConversations'
  | 'indexSessionPaths'
  | 'removeSession'
  | 'clearIndex'
  | 'getStats';

/** File-backed conversation search; all indexing, native SQL and timeline reads run in one worker. */
export class ConversationSearchService {
  private worker: Worker | null = null;
  private closed = false;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    {
      resolve: (value: any) => void;
      reject: (error: Error) => void;
    }
  >();
  private readonly searches = new Map<string, Promise<SearchResult[]>>();
  private readonly pendingPaths = new Set<string>();
  private indexTimer: NodeJS.Timeout | null = null;
  private indexFlush: Promise<void> | null = null;
  private backfill: Promise<IndexStats> | null = null;
  private readonly unsubscribe: () => void;

  constructor(private userDataPath: string, private bindings: ConversationSearchBindings) {
    this.unsubscribe = subscribeToSessionTimelineChanges(sessionPath => {
      if (this.closed) return;
      this.pendingPaths.add(sessionPath);
      this.scheduleIndexFlush();
    });
  }

  private ensureWorker(): Worker {
    if (this.closed) throw new Error('Conversation search is closed');
    if (this.worker) return this.worker;
    const sqlite = this.bindings.resolveSqlite();
    const worker = new Worker(this.bindings.resolveWorkerPath(), {
      workerData: {
        userDataPath: this.userDataPath,
        betterSqlitePath: sqlite.modulePath,
        betterSqliteNativePath: sqlite.nativePath,
      },
    });
    worker.unref();
    worker.on('message', ({ id, result, error }) => {
      const pending = this.pending.get(id);
      if (!pending) return;
      this.pending.delete(id);
      if (error) pending.reject(new Error(error));
      else pending.resolve(result);
    });
    worker.on('error', error => this.failWorker(worker, error));
    worker.on('exit', code => {
      this.failWorker(worker, new Error(`Conversation search worker exited (${code})`));
    });
    this.worker = worker;
    return worker;
  }

  private failWorker(worker: Worker, error: Error): void {
    if (this.worker !== worker) return;
    this.worker = null;
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
    // A later request may restart the derived index. Never open SQLite on the request thread.
  }

  private request<T>(method: SearchMethod, args: unknown[] = []): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const worker = this.ensureWorker();
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      try {
        worker.postMessage({ id, method, args });
      } catch (error) {
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  private scheduleIndexFlush(): void {
    if (this.closed || this.indexTimer || this.indexFlush || this.pendingPaths.size === 0) return;
    this.indexTimer = setTimeout(() => {
      this.indexTimer = null;
      const paths = [...this.pendingPaths].slice(0, 32);
      for (const sessionPath of paths) this.pendingPaths.delete(sessionPath);
      this.indexFlush = this.request<void>('indexSessionPaths', [paths])
        .catch(error =>
          console.warn('[ConversationSearchService] Incremental indexing failed:', error)
        )
        .finally(() => {
          this.indexFlush = null;
          this.scheduleIndexFlush();
        });
    }, 250);
    this.indexTimer.unref();
  }

  async search(query: string, limit = 20): Promise<SearchResult[]> {
    if (!query.trim()) return [];
    const key = JSON.stringify([query, limit]);
    let request = this.searches.get(key);
    if (!request) {
      const pending = this.request<SearchResult[]>('search', [query, limit]).finally(() => {
        if (this.searches.get(key) === pending) this.searches.delete(key);
      });
      this.searches.set(key, pending);
      request = pending;
    }
    const results = structuredClone(await request);
    const names = new Map<string, string>();
    for (const employeeId of new Set(results.map(result => result.employeeId))) {
      const profile = await this.bindings.getAgent(employeeId);
      if (!profile?.name?.trim()) throw new Error('Employee profile name unavailable');
      names.set(employeeId, profile.name.trim());
    }
    return results.map(result => ({ ...result, agentName: names.get(result.employeeId)! }));
  }

  async indexAllConversations(): Promise<IndexStats> {
    if (!this.backfill) {
      this.backfill = this.request<IndexStats>('indexAllConversations').finally(() => {
        this.backfill = null;
      });
    }
    return this.backfill;
  }

  /** Native title search runs before pagination and needs no copied transcript. */
  async searchForAgent(query: string, limit: number, employeeId: string): Promise<SearchResult[]> {
    const native = await this.bindings.nativeSearch(employeeId, query, limit);
    const profile = await this.bindings.getAgent(employeeId);
    if (!profile?.name?.trim()) throw new Error('Employee profile name unavailable');
    const nativeResults: SearchResult[] = native.map(conversation => ({
      sessionId: conversation.id, employeeId, agentName: profile.name.trim(),
      title: conversation.title, snippet: conversation.preview,
      lastActivity: new Date(conversation.lastActivity), score: 0,
    }));
    const indexed = (await this.search(query, limit)).filter(result => result.employeeId === employeeId &&
      (this.bindings.isChatDiscoverable?.(result.sessionId, employeeId) ?? true));
    return [...new Map([...indexed, ...nativeResults].map(result => [result.sessionId, result])).values()]
      .sort((a, b) => b.lastActivity.getTime() - a.lastActivity.getTime()).slice(0, limit);
  }

  async removeSession(sessionId: string): Promise<void> {
    this.searches.clear();
    await this.request('removeSession', [sessionId]);
  }

  async clearIndex(): Promise<void> {
    this.searches.clear();
    await this.request('clearIndex');
  }

  async getStats(): Promise<SearchStats> {
    return this.request<SearchStats>('getStats');
  }

  async close(): Promise<void> {
    this.closed = true;
    this.unsubscribe();
    if (this.indexTimer) clearTimeout(this.indexTimer);
    this.indexTimer = null;
    this.pendingPaths.clear();
    this.searches.clear();
    const worker = this.worker;
    if (worker) {
      this.failWorker(worker, new Error('Conversation search is closed'));
      await worker.terminate();
    }
  }
}
