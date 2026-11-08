/**
 * Private retrieval backend for the patched native Codex memories tools.
 * Discovery, account identity, enrollment and transport remain host authority;
 * model arguments never select an origin, fingerprint, account or credential.
 */
export interface CodexMemoryPeer {
  deviceId: string;
  identityFingerprint: string;
}
export interface CodexMemoryOwnerSnapshot {
  ownerId: string;
  sessionId: string | null;
  peers: readonly CodexMemoryPeer[];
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

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const integer = (v: unknown, low: number, high: number) =>
  Number.isSafeInteger(v) && (v as number) >= low && (v as number) <= high;
const deviceId = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(v) && v !== '.' && v !== '..';
const memoryPath = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= 4096 &&
  !v.includes(String.fromCharCode(92)) && !Array.from(v).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) &&
  v.split('/').every(part => !!part && part !== '.' && part !== '..');
function closed(value: Record<string, unknown>, keys: string[]) {
  if (Object.keys(value).some(key => !keys.includes(key))) throw Error('Unsupported native memory argument');
}
export function validateCodexMemorySearchQuery(value: unknown): CodexMemorySearchQuery {
  if (!isRecord(value)) throw Error('Invalid native memory query');
  closed(value, ['queries', 'match_mode', 'path', 'cursor', 'context_lines', 'case_sensitive', 'normalized', 'max_results']);
  if (!Array.isArray(value.queries) || !value.queries.length || value.queries.length > 32 ||
      value.queries.some(q => typeof q !== 'string' || !q.trim() || q.length > 4096) ||
      value.cursor != null || value.path != null && !memoryPath(value.path) ||
      value.context_lines != null && !integer(value.context_lines, 0, 100) ||
      value.max_results != null && !integer(value.max_results, 1, 200) ||
      value.case_sensitive != null && typeof value.case_sensitive !== 'boolean' ||
      value.normalized != null && typeof value.normalized !== 'boolean') throw Error('Invalid native memory search');
  if (value.match_mode != null) {
    if (!isRecord(value.match_mode)) throw Error('Invalid native memory match mode');
    const mode = value.match_mode;
    closed(mode, mode.type === 'all_within_lines' ? ['type', 'line_count'] : ['type']);
    if (!['any', 'all_on_same_line', 'all_within_lines'].includes(String(mode.type)) ||
        mode.type === 'all_within_lines' && !integer(mode.line_count, 1, 1000)) throw Error('Invalid native memory match mode');
  }
  // Copy data across the authority boundary; never retain mutable model objects.
  const result = JSON.parse(JSON.stringify(value)) as CodexMemorySearchQuery & { cursor?: unknown };
  delete result.cursor;
  return result;
}
export function validateCodexMemoryReadQuery(value: unknown, requireDevicePrefix = true): CodexMemoryReadQuery {
  if (!isRecord(value)) throw Error('Invalid native memory read');
  closed(value, ['path', 'line_offset', 'max_lines', 'max_tokens']);
  if (!memoryPath(value.path) || requireDevicePrefix && !value.path.startsWith('devices/') ||
      value.line_offset != null && !integer(value.line_offset, 1, Number.MAX_SAFE_INTEGER) ||
      value.max_lines != null && !integer(value.max_lines, 1, 10000) ||
      value.max_tokens != null && !integer(value.max_tokens, 1, 20000)) throw Error('Invalid native memory read');
  return JSON.parse(JSON.stringify(value)) as CodexMemoryReadQuery;
}
function validateSnapshot(snapshot: CodexMemoryOwnerSnapshot) {
  if (!snapshot.ownerId || !Array.isArray(snapshot.peers)) throw Error('Native memory account unavailable');
  const seen = new Set<string>();
  return snapshot.peers.filter(peer => {
    if (!deviceId(peer.deviceId) || !/^[a-f0-9]{64}$/.test(peer.identityFingerprint) ||
        seen.has(peer.deviceId)) return false;
    seen.add(peer.deviceId);
    return true;
  }).sort((a, b) => a.deviceId.localeCompare(b.deviceId));
}

/** No listener, process environment changes, or model-facing tool registration. */
export function createCodexNativeMemoryBackend(authority: CodexMemoryBackendAuthority) {
  return async (tool: string, body: unknown, parentSignal: AbortSignal): Promise<Record<string, unknown>> => {
    if (!isRecord(body) || body.version !== 1) throw Error('Unsupported native memory backend version');
    closed(body, ['version', 'query']);
    const query = tool === 'search' ? validateCodexMemorySearchQuery(body.query) : tool === 'read' ? validateCodexMemoryReadQuery(body.query) : null;
    if (!query) throw Error('Unsupported native memory backend operation');
    const abort = new AbortController();
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const cancel = () => abort.abort();
    parentSignal.addEventListener('abort', cancel, { once: true });
    if (parentSignal.aborted) abort.abort();
    const expired = new Promise<never>((_, reject) => {
      const stop = () => reject(Error('Native memory retrieval unavailable'));
      abort.signal.addEventListener('abort', stop, { once: true });
      if (abort.signal.aborted) stop();
      deadline = setTimeout(() => abort.abort(), 3000);
    });
    const bounded = <T>(pending: Promise<T>) => Promise.race([pending, expired]);
    try {
      const snapshot = await bounded(authority.snapshot(abort.signal));
      const peers = validateSnapshot(snapshot);
      await bounded(authority.assertCurrent(snapshot, abort.signal));
      if (tool === 'read') {
        const input = query as CodexMemoryReadQuery;
        const [, origin, ...parts] = input.path.split('/');
        const peer = peers.find(peer => peer.deviceId === origin);
        if (!peer || !parts.length) throw Error('Originating memory device unavailable');
        const path = parts.join('/');
        await bounded(authority.assertCurrent(snapshot, abort.signal));
        const response = await bounded(authority.read(peer, { ...input, path }, abort.signal));
        await bounded(authority.assertCurrent(snapshot, abort.signal));
        if (response.path !== path || !integer(response.start_line_number, 1, Number.MAX_SAFE_INTEGER) ||
            typeof response.content !== 'string' || response.content.length > 128 * 1024 ||
            typeof response.truncated !== 'boolean') throw Error('Invalid originating memory response');
        return { version: 1, ...response, path: input.path };
      }
      const input = query as CodexMemorySearchQuery;
      const scoped = input.path?.startsWith('devices/') === true;
      let searchInput = input;
      let selected = peers.slice(0, 32);
      if (scoped) {
        const [, origin, ...parts] = input.path!.split('/');
        const peer = peers.find(peer => peer.deviceId === origin);
        if (!peer) throw Error('Originating memory device unavailable');
        selected = [peer];
        searchInput = { ...input, path: parts.length ? parts.join('/') : null };
      }
      const results: Array<{ matches: CodexMemorySearchMatch[]; truncated: boolean } | undefined> = [];
      let cursor = 0;
      let partial = !scoped && peers.length > selected.length;
      // Four workers share one deadline. A hung device cannot stall other peers
      // or multiply the deadline by the number of devices.
      await Promise.all(Array.from({ length: Math.min(4, selected.length) }, async () => {
        while (cursor < selected.length && !abort.signal.aborted) {
          const index = cursor++;
          const peer = selected[index];
          try {
            await bounded(authority.assertCurrent(snapshot, abort.signal));
            const response = await bounded(authority.search(peer, searchInput, abort.signal));
            await bounded(authority.assertCurrent(snapshot, abort.signal));
            results[index] = response;
          } catch { partial = true; }
        }
      }));
      // Revocation discards every result, including successes from earlier peers.
      let revocationDeadline: ReturnType<typeof setTimeout> | undefined;
      const revocationAbort = new AbortController();
      const revoke = () => revocationAbort.abort();
      parentSignal.addEventListener('abort', revoke, { once: true });
      if (parentSignal.aborted) revoke();
      try {
        await Promise.race([authority.assertCurrent(snapshot, revocationAbort.signal), new Promise<never>((_, reject) => {
          revocationDeadline = setTimeout(() => { revoke(); reject(Error('Native memory authority unavailable')); }, 500);
        })]);
      } finally {
        if (revocationDeadline) clearTimeout(revocationDeadline);
        parentSignal.removeEventListener('abort', revoke);
        revoke();
      }
      if (parentSignal.aborted) throw Error('Native memory retrieval cancelled');
      const matches: CodexMemorySearchMatch[] = [];
      const seen = new Set<string>();
      let bytes = 0;
      let truncated = false;
      for (let index = 0; index < selected.length; index++) {
        const response = results[index];
        if (!response) { partial = true; continue; }
        if (!Array.isArray(response.matches)) { partial = true; continue; }
        truncated ||= response.truncated === true || response.matches.length > 200;
        for (const match of response.matches.slice(0, 200)) {
          if (!match || !memoryPath(match.path) || match.path.startsWith('devices/') ||
              !integer(match.match_line_number, 1, Number.MAX_SAFE_INTEGER) ||
              !integer(match.content_start_line_number, 1, Number.MAX_SAFE_INTEGER) ||
              typeof match.content !== 'string' || match.content.length > 32768 ||
              !Array.isArray(match.matched_queries) || !match.matched_queries.length ||
              match.matched_queries.some(q => typeof q !== 'string' || !input.queries.includes(q))) {
            partial = true; continue;
          }
          const key = JSON.stringify([match.content, match.matched_queries]);
          if (seen.has(key)) continue;
          const candidate = { path: `devices/${selected[index].deviceId}/${match.path}`,
            match_line_number: match.match_line_number, content_start_line_number: match.content_start_line_number,
            content: match.content, matched_queries: [...match.matched_queries] };
          const encodedBytes = Buffer.byteLength(JSON.stringify(candidate), 'utf8');
          if (bytes + encodedBytes > 256 * 1024) { truncated = true; continue; }
          seen.add(key);
          bytes += encodedBytes;
          matches.push(candidate);
        }
      }
      matches.sort((a, b) => b.matched_queries.length - a.matched_queries.length || a.path.localeCompare(b.path) ||
        a.match_line_number - b.match_line_number);
      const limit = input.max_results ?? 200;
      truncated ||= matches.length > limit;
      return { version: 1, matches: matches.slice(0, limit), truncated, partial };
    } finally {
      if (deadline) clearTimeout(deadline);
      parentSignal.removeEventListener('abort', cancel);
      abort.abort();
    }
  };
}
