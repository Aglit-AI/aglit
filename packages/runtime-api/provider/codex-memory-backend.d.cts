export interface CodexMemoryPeer {
  deviceId: string;
  identityFingerprint: string;
}
export interface CodexMemoryOwnerSnapshot {
  ownerId: string;
  sessionId: string | null;
  peers: readonly CodexMemoryPeer[];
  unavailablePeers?: number;
}
export interface CodexMemorySearchMatch {
  path: string;
  match_line_number: number;
  content_start_line_number: number;
  content: string;
  matched_queries: string[];
}
export interface CodexMemorySearchQuery {
  queries: string[];
  match_mode?: { type: 'any' | 'all_on_same_line' } | { type: 'all_within_lines'; line_count: number };
  path?: string | null;
  context_lines?: number;
  case_sensitive?: boolean;
  normalized?: boolean;
  max_results?: number;
}
export interface CodexMemoryReadQuery {
  path: string;
  line_offset?: number;
  max_lines?: number | null;
  max_tokens?: number;
}
export interface CodexMemoryBackendAuthority {
  snapshot(signal: AbortSignal): Promise<CodexMemoryOwnerSnapshot>;
  assertCurrent(snapshot: CodexMemoryOwnerSnapshot, signal: AbortSignal): Promise<void>;
  search(peer: CodexMemoryPeer, query: CodexMemorySearchQuery, signal: AbortSignal):
    Promise<{ matches: CodexMemorySearchMatch[]; truncated: boolean }>;
  read(peer: CodexMemoryPeer, query: CodexMemoryReadQuery, signal: AbortSignal):
    Promise<{ path: string; start_line_number: number; content: string; truncated: boolean }>;
}

export declare function validateCodexMemorySearchQuery(value: unknown): CodexMemorySearchQuery;
export declare function validateCodexMemoryReadQuery(value: unknown, requireDevicePrefix?: boolean): CodexMemoryReadQuery;
export declare function createCodexNativeMemoryBackend(authority: CodexMemoryBackendAuthority, options?: { snapshotTimeoutMs: 10000 }):
  (tool: string, body: unknown, parentSignal: AbortSignal) => Promise<Record<string, unknown>>;
