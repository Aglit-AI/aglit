/** Minimal native SQLite capability; the platform supplies its admitted addon/binding. */
export interface SearchDatabase {
  pragma(source: string, options?: { simple?: boolean }): unknown;
  exec(source: string): unknown;
  prepare(source: string): {
    run(...parameters: unknown[]): { lastInsertRowid: number | bigint; changes: number };
    get(...parameters: unknown[]): unknown;
    all(...parameters: unknown[]): unknown[];
  };
  transaction<T>(operation: () => T): () => T;
  close(): unknown;
}
export interface ConversationSearchBindings {
  resolveWorkerPath(): string;
  resolveSqlite(): { modulePath: string; nativePath?: string | null };
  getAgent(employeeId: string): Promise<{ name: string } | null>;
  isChatDiscoverable?(sessionId: string, employeeId: string): boolean;
  nativeSearch(employeeId: string, query: string, limit: number): Promise<Array<{
    id: string; title: string; preview: string; lastActivity: string | Date;
    sessionContext?: unknown;
  }>>;
}
