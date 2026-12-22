import { createCodexTranscriptReader } from './codex-transcript-reader';
import {
  MAX_TIMELINE_ENTRY_BYTES,
  serializeTimelineEntry,
  parseTimelineLine,
} from './session-timeline-entry-codec';
import { TimelineMessageIntegrityError } from './timeline-integrity-error';
export { TimelineUserMessageIntegrityError } from './session-timeline-entry-codec';
import {
  SESSION_TIMELINE_VERSION,
  DEFAULT_CHUNK_SIZE,
  emptyCounts,
  normalizeManifest,
  buildChunkFileName,
  type TimelineRoleCounts,
  type SessionTimelineChunkSummary,
  type SessionTimelineManifest,
} from './session-timeline-manifest';
import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import {
  invalidateSessionDirectory,
  invalidateSessionFile,
  readSessionFileText,
  readSessionFileTextAsync,
  subscribeToSessionFileChanges,
} from './session-config-cache';

import type { ConversationLogEntry } from '@aglit-ai/types';

export const SESSION_TIMELINE_DIRNAME = 'timeline';
const SESSION_TIMELINE_MANIFEST_FILE = 'manifest.json';
const MAX_CHUNK_BYTES = 1024 * 1024;
const REVERSE_READ_BLOCK_BYTES = 64 * 1024;

export type SessionTimelineLogEntry = ConversationLogEntry & {
  sequence: number;
};

type SessionTimelineWritableEntry = Record<string, unknown> & {
  role: string;
  timestamp: string;
};

type ReadTimelineOptions = {
  limit?: number;
  offset?: number;
  newestFirst?: boolean;
  /** Use manifest role counts to skip chunks that cannot contain a requested entry. */
  roles?: Array<keyof TimelineRoleCounts>;
  predicate?: (entry: SessionTimelineLogEntry) => boolean;
  /** Stop after this many chunks, so a rare match never parses a whole long session. */
  maxChunks?: number;
};

type SessionTimelineChangedListener = (sessionPath: string) => void;
const sessionTimelineChangedListeners = new Set<SessionTimelineChangedListener>();

export const subscribeToSessionTimelineChanges = (
  listener: SessionTimelineChangedListener
): (() => void) => {
  sessionTimelineChangedListeners.add(listener);
  return () => sessionTimelineChangedListeners.delete(listener);
};

const notifySessionTimelineChanged = (sessionPath: string): void => {
  for (const listener of sessionTimelineChangedListeners) {
    try {
      listener(sessionPath);
    } catch (error) {
      console.warn('[SessionTimelineLog] Timeline change listener failed', error);
    }
  }
};

export const getSessionTimelineDir = (sessionPath: string): string =>
  path.join(sessionPath, SESSION_TIMELINE_DIRNAME);

const getSessionTimelineManifestPath = (sessionPath: string): string =>
  path.join(getSessionTimelineDir(sessionPath), SESSION_TIMELINE_MANIFEST_FILE);

export function subscribeToPersistedSessionTimelineChanges(sessionPath: string, listener: () => void): () => void {
  const resolvedPath = path.resolve(sessionPath);
  const timelineDir = getSessionTimelineDir(resolvedPath);
  let notification: ReturnType<typeof setTimeout> | undefined;
  const notify = () => {
    if (notification) return;
    notification = setTimeout(() => {
      notification = undefined;
      invalidateSessionDirectory(timelineDir);
      listener();
    }, 25);
    notification.unref();
  };
  const releaseFile = subscribeToSessionFileChanges(getSessionTimelineManifestPath(resolvedPath), notify);
  const releaseLocal = subscribeToSessionTimelineChanges(changedPath => {
    if (path.resolve(changedPath) === resolvedPath) notify();
  });
  invalidateSessionDirectory(timelineDir);
  return () => {
    releaseFile();
    releaseLocal();
    if (notification) clearTimeout(notification);
  };
}

const getSessionTimelineChunkPath = (sessionPath: string, chunkId: number): string =>
  path.join(getSessionTimelineDir(sessionPath), buildChunkFileName(chunkId));

const removeLegacyConversationLog = (sessionPath: string): void => {
  const legacyPath = path.join(sessionPath, 'conversation.jsonl');
  try {
    if (fs.existsSync(legacyPath)) {
      fs.rmSync(legacyPath, { force: true });
    }
  } catch (error) {
    // Ignore cleanup failures for legacy files.
  }
};

const loadSessionTimelineManifest = (sessionPath: string): SessionTimelineManifest => {
  const manifestPath = getSessionTimelineManifestPath(sessionPath);
  try {
    // Served from the per-chat read model; writers below invalidate it.
    const raw = readSessionFileText(manifestPath);
    if (raw === null) throw new Error('missing manifest');
    return normalizeManifest(JSON.parse(raw));
  } catch (error) {
    return {
      version: SESSION_TIMELINE_VERSION,
      chunkSize: DEFAULT_CHUNK_SIZE,
      nextSequence: 1,
      activeChunkId: 0,
      chunks: [],
    };
  }
};

/** Callback-maintained input anchor; never reconstruct it by reading transcript chunks. */
export const readLatestSessionUserSequence = (sessionPath: string): number | null =>
  loadSessionTimelineManifest(sessionPath).latestUserSequence ?? null;

const writeSessionTimelineManifest = (
  sessionPath: string,
  manifest: SessionTimelineManifest
): void => {
  const timelineDir = getSessionTimelineDir(sessionPath);
  fs.mkdirSync(timelineDir, { recursive: true });
  const manifestPath = getSessionTimelineManifestPath(sessionPath);
  const temporary = `${manifestPath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(manifest, null, 2), { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, manifestPath);
  } catch (error) {
    try { fs.unlinkSync(temporary); } catch { /* no temporary manifest remains */ }
    throw error;
  } finally {
    invalidateSessionFile(manifestPath);
  }
};

const ensureActiveChunk = (
  sessionPath: string,
  manifest: SessionTimelineManifest
): {
  manifest: SessionTimelineManifest;
  chunk: SessionTimelineChunkSummary;
} => {
  const timelineDir = getSessionTimelineDir(sessionPath);
  fs.mkdirSync(timelineDir, { recursive: true });

  const activeChunk = manifest.chunks[manifest.chunks.length - 1];
  if (activeChunk && activeChunk.entryCount < manifest.chunkSize) {
    const activeChunkPath = getSessionTimelineChunkPath(sessionPath, activeChunk.chunkId);
    let activeChunkBytes = 0;
    try {
      activeChunkBytes = fs.statSync(activeChunkPath).size;
    } catch (error) {
      // A missing active chunk is recreated below and remains eligible for writes.
    }
    if (activeChunkBytes < MAX_CHUNK_BYTES) {
      return { manifest, chunk: activeChunk };
    }
  }

  const nextChunkId = activeChunk ? activeChunk.chunkId + 1 : 0;
  const chunk: SessionTimelineChunkSummary = {
    chunkId: nextChunkId,
    fileName: buildChunkFileName(nextChunkId),
    entryCount: 0,
    counts: emptyCounts(),
    firstSequence: null,
    lastSequence: null,
  };
  const nextManifest: SessionTimelineManifest = {
    ...manifest,
    activeChunkId: nextChunkId,
    chunks: [...manifest.chunks, chunk],
  };
  const chunkPath = getSessionTimelineChunkPath(sessionPath, chunk.chunkId);
  if (!fs.existsSync(chunkPath)) {
    fs.writeFileSync(chunkPath, '', 'utf-8');
    invalidateSessionFile(chunkPath);
  }
  writeSessionTimelineManifest(sessionPath, nextManifest);
  return { manifest: nextManifest, chunk };
};

const parseChunkEntries = (raw: string, chunkPath: string): SessionTimelineLogEntry[] => {
  const nativeReader = createCodexTranscriptReader(path.dirname(path.dirname(chunkPath)));
  try {
    return raw.split(/\r?\n/).filter(Boolean)
      .map(line => parseTimelineLine(line, chunkPath, nativeReader.read))
      .filter((entry): entry is SessionTimelineLogEntry => entry !== null);
  } finally { nativeReader.close(); }
};

const readRecentChunkMatches = (
  chunkPath: string,
  needed: number,
  predicate?: (entry: SessionTimelineLogEntry) => boolean
): SessionTimelineLogEntry[] => {
  if (needed <= 0) return [];
  const matches: SessionTimelineLogEntry[] = [];
  const nativeReader = createCodexTranscriptReader(path.dirname(path.dirname(chunkPath)));
  let fd: number | null = null;
  try {
    fd = fs.openSync(chunkPath, 'r');
    let position = fs.fstatSync(fd).size;
    const empty = Buffer.alloc(0);
    let carry = empty;
    let dropCurrentLine = false;

    const finishLine = () => {
      if (!dropCurrentLine && carry.length > 0) {
        const entry = parseTimelineLine(carry.toString('utf8').replace(/\r$/, ''), chunkPath, nativeReader.read);
        if (entry && (!predicate || predicate(entry))) matches.push(entry);
      }
      carry = empty;
      dropCurrentLine = false;
    };

    while (position > 0 && matches.length < needed) {
      const readBytes = Math.min(REVERSE_READ_BLOCK_BYTES, position);
      position -= readBytes;
      const block = Buffer.allocUnsafe(readBytes);
      fs.readSync(fd, block, 0, readBytes, position);
      let segmentEnd = block.length;
      while (segmentEnd > 0) {
        const index = block.lastIndexOf(0x0a, segmentEnd - 1);
        if (index < 0) break;
        const segment = block.subarray(index + 1, segmentEnd);
        if (!dropCurrentLine) {
          if (segment.length + carry.length > MAX_TIMELINE_ENTRY_BYTES) {
            carry = empty;
            dropCurrentLine = true;
          } else if (segment.length > 0) {
            carry = carry.length === 0 ? segment : Buffer.concat([segment, carry]);
          }
        }
        finishLine();
        if (matches.length >= needed) break;
        segmentEnd = index;
      }
      if (matches.length >= needed) break;
      const leadingSegment = block.subarray(0, segmentEnd);
      if (!dropCurrentLine) {
        if (leadingSegment.length + carry.length > MAX_TIMELINE_ENTRY_BYTES) {
          carry = empty;
          dropCurrentLine = true;
        } else if (leadingSegment.length > 0) {
          carry = carry.length === 0 ? leadingSegment : Buffer.concat([leadingSegment, carry]);
        }
      }
    }
    if (position === 0 && matches.length < needed) finishLine();
  } catch (error) {
    if (error instanceof TimelineMessageIntegrityError) throw error;
    return [];
  } finally {
    nativeReader.close();
    if (fd !== null) fs.closeSync(fd);
  }
  return matches;
};

export const ensureSessionTimeline = (sessionPath: string): void => {
  const manifest = loadSessionTimelineManifest(sessionPath);
  const timelineDir = getSessionTimelineDir(sessionPath);
  fs.mkdirSync(timelineDir, { recursive: true });
  removeLegacyConversationLog(sessionPath);

  if (manifest.chunks.length === 0) {
    const initialChunk: SessionTimelineChunkSummary = {
      chunkId: 0,
      fileName: buildChunkFileName(0),
      entryCount: 0,
      counts: emptyCounts(),
      firstSequence: null,
      lastSequence: null,
    };
    writeSessionTimelineManifest(sessionPath, {
      ...manifest,
      activeChunkId: 0,
      chunks: [initialChunk],
    });
    fs.writeFileSync(getSessionTimelineChunkPath(sessionPath, 0), '', 'utf-8');
    invalidateSessionFile(getSessionTimelineChunkPath(sessionPath, 0));
    return;
  }

  writeSessionTimelineManifest(sessionPath, manifest);
  const activeChunkPath = getSessionTimelineChunkPath(sessionPath, manifest.activeChunkId);
  if (!fs.existsSync(activeChunkPath)) {
    fs.writeFileSync(activeChunkPath, '', 'utf-8');
    invalidateSessionFile(activeChunkPath);
  }
};

export const appendSessionTimelineEntry = (
  sessionPath: string,
  entry: SessionTimelineWritableEntry | ConversationLogEntry
): SessionTimelineLogEntry => {
  const manifest = loadSessionTimelineManifest(sessionPath);
  const ensured = ensureActiveChunk(sessionPath, manifest);
  const sequence = ensured.manifest.nextSequence;
  const normalizedEntry = {
    ...(entry as unknown as ConversationLogEntry),
    timestamp:
      typeof entry.timestamp === 'string' && entry.timestamp.trim().length > 0
        ? entry.timestamp
        : new Date().toISOString(),
    sequence,
  } as SessionTimelineLogEntry;

  const chunkPath = getSessionTimelineChunkPath(sessionPath, ensured.chunk.chunkId);
  try {
    fs.appendFileSync(chunkPath, `${serializeTimelineEntry(normalizedEntry, chunkPath)}\n`, 'utf-8');
  } finally {
    invalidateSessionFile(chunkPath);
  }

  const nextCounts = { ...ensured.chunk.counts };
  if (normalizedEntry.role === 'user') nextCounts.user += 1;
  if (normalizedEntry.role === 'assistant') nextCounts.assistant += 1;
  if (normalizedEntry.role === 'system') nextCounts.system += 1;
  if (normalizedEntry.role === 'tool') nextCounts.tool += 1;

  const updatedChunk: SessionTimelineChunkSummary = {
    ...ensured.chunk,
    entryCount: ensured.chunk.entryCount + 1,
    counts: nextCounts,
    firstSequence: ensured.chunk.firstSequence ?? sequence,
    lastSequence: sequence,
  };

  const updatedChunks = ensured.manifest.chunks.map(chunk =>
    chunk.chunkId === updatedChunk.chunkId ? updatedChunk : chunk
  );
  const userTurnTimestamps = [...(ensured.manifest.userTurnTimestamps ?? [])];
  if (normalizedEntry.role === 'user') {
    const parsedTimestamp = Date.parse(normalizedEntry.timestamp);
    userTurnTimestamps.push(Number.isFinite(parsedTimestamp) ? parsedTimestamp : Date.now());
  }

  writeSessionTimelineManifest(sessionPath, {
    ...ensured.manifest,
    nextSequence: sequence + 1,
    activeChunkId: updatedChunk.chunkId,
    chunks: updatedChunks,
    ...(normalizedEntry.role === 'user' ? { latestUserSequence: sequence } : {}),
    ...(userTurnTimestamps.length > 0 ? { userTurnTimestamps } : {}),
  });

  notifySessionTimelineChanged(sessionPath);

  return normalizedEntry;
};

/** Read only message bodies for the worker's bounded search projection. */
export function readSessionSearchChunk(chunkPath: string): SessionTimelineLogEntry[] {
  const reader = createCodexTranscriptReader(path.dirname(path.dirname(chunkPath)));
  try {
    const entries: SessionTimelineLogEntry[] = [];
    for (const line of fs.readFileSync(chunkPath, 'utf8').split('\n')) {
      let raw;
      try { raw = JSON.parse(line); } catch { continue; }
      if (raw?.role !== 'user' && raw?.role !== 'assistant') continue;
      const entry = parseTimelineLine(line, chunkPath, reader.read);
      if (entry) entries.push(entry);
    }
    return entries;
  } finally { reader.close(); }
}

type IncrementalChunkScan<T> = { ino: bigint; size: number; head: Buffer; state: T };
type IncrementalLine = { line: string; raw: any; start: number; end: number };
const SCAN_HEAD_BYTES = 256;
// One cached state per scan kind per chunk. Chunks are at most 1 MB, so a long
// chat alone has hundreds and the chats in use at once have thousands; a
// smaller cache evicts chunks of the chat being read and reparses whole
// journals on every lookup. A state holds only IDs, offsets or selected
// entries (about 12 KB per chunk for tool IDs), not the chunk text.
const INCREMENTAL_SCAN_CACHE_LIMIT = 8192;
const incrementalScans = new Map<string, IncrementalChunkScan<unknown>>();
const incrementalScanTails = new Map<string, Promise<unknown>>();

/** Scan one append-only chunk, parsing only lines written since the last scan
 * of the same key. Chunk files are only created empty and appended, so a
 * larger file with the same inode, head bytes and line boundary extends the
 * cached state; anything else rescans the whole chunk. Scans of one key run
 * in order so concurrent readers never fold the same bytes twice. */
function scanChunkIncrementally<T>(cacheKey: string, chunkPath: string, init: () => T,
  onLine: (state: T, line: IncrementalLine) => void): Promise<T> {
  const key = `${cacheKey}\0${chunkPath}`;
  const run = (incrementalScanTails.get(key) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    const known = incrementalScans.get(key) as IncrementalChunkScan<T> | undefined;
    if (known) {
      // Same file and same length as the last scan: an append-only chunk has
      // nothing new, so skip opening it. Rotated chunks always take this path.
      const current = await fs.promises.stat(chunkPath, { bigint: true });
      if (current.ino === known.ino && Number(current.size) === known.size) {
        incrementalScans.delete(key);
        incrementalScans.set(key, known);
        return known.state;
      }
    }
    const handle = await fs.promises.open(chunkPath, 'r');
    try {
      const stat = await handle.stat({ bigint: true });
      const size = Number(stat.size);
      const head = Buffer.alloc(Math.min(size, SCAN_HEAD_BYTES));
      if (head.length) await handle.read(head, 0, head.length, 0);
      let cached = incrementalScans.get(key) as IncrementalChunkScan<T> | undefined;
      if (cached && (cached.ino !== stat.ino || size < cached.size || !head.subarray(0, cached.head.length).equals(cached.head))) cached = undefined;
      if (cached && cached.size > 0) {
        const boundary = Buffer.alloc(1);
        await handle.read(boundary, 0, 1, cached.size - 1);
        if (boundary[0] !== 0x0a) cached = undefined;
      }
      const state = cached ? cached.state : init();
      let parsed = cached ? cached.size : 0;
      if (size > parsed) {
        const added = Buffer.alloc(size - parsed);
        await handle.read(added, 0, added.length, parsed);
        const complete = added.lastIndexOf(0x0a) + 1;
        let cursor = 0;
        while (cursor < complete) {
          const newline = added.indexOf(0x0a, cursor);
          const text = added.toString('utf8', cursor, newline).replace(/\r$/, '');
          if (text) {
            let raw: any;
            try { raw = JSON.parse(text); } catch { raw = undefined; }
            if (raw && typeof raw === 'object') onLine(state, { line: text, raw, start: parsed + cursor, end: parsed + newline });
          }
          cursor = newline + 1;
        }
        parsed += complete;
      }
      incrementalScans.delete(key);
      incrementalScans.set(key, { ino: stat.ino, size: parsed, head: parsed >= head.length ? head : head.subarray(0, parsed), state });
      if (incrementalScans.size > INCREMENTAL_SCAN_CACHE_LIMIT) incrementalScans.delete(incrementalScans.keys().next().value!);
      return state;
    } catch (error) {
      // A partly folded state must never be extended again.
      incrementalScans.delete(key);
      throw error;
    } finally { await handle.close(); }
  });
  incrementalScanTails.set(key, run);
  void run.finally(() => { if (incrementalScanTails.get(key) === run) incrementalScanTails.delete(key); }).catch(() => undefined);
  return run;
}

const TOOL_COUNT_CACHE_LIMIT = 4096;
const toolExecutionCounts = new Map<string, { nextSequence: number; chunks: number; count: number }>();

/** Distinct tool executions in a session. Chat lists ask for this per row, so the
 * count is reused until the manifest records another appended entry. */
export async function countSessionTimelineToolExecutions(sessionPath: string): Promise<number> {
  const manifest = await loadSessionTimelineManifestAsync(sessionPath);
  const known = toolExecutionCounts.get(sessionPath);
  if (known && known.nextSequence === manifest.nextSequence && known.chunks === manifest.chunks.length) {
    toolExecutionCounts.delete(sessionPath);
    toolExecutionCounts.set(sessionPath, known);
    return known.count;
  }
  const ids = new Set<string>();
  await readSessionExecutionEntries(sessionPath, null, ids);
  toolExecutionCounts.delete(sessionPath);
  toolExecutionCounts.set(sessionPath, { nextSequence: manifest.nextSequence, chunks: manifest.chunks.length, count: ids.size });
  if (toolExecutionCounts.size > TOOL_COUNT_CACHE_LIMIT) toolExecutionCounts.delete(toolExecutionCounts.keys().next().value!);
  return ids.size;
}

type ToolLineIndex = Map<string, Array<[number, number]>>;

/** Exact lookup in the original session. Keep only IDs and line offsets, never
 * full tool bodies. Each chunk byte is indexed once; a hit reads only its lines. */
export async function readSessionExecutionEntries(sessionPath: string, executionId: string | null, allIds?: Set<string>) {
  const manifest = await loadSessionTimelineManifestAsync(sessionPath);
  const entries: SessionTimelineLogEntry[] = [];
  for (const chunk of manifest.chunks) {
    if (!chunk.counts.tool) continue;
    const chunkPath = getSessionTimelineChunkPath(sessionPath, chunk.chunkId);
    let index: ToolLineIndex;
    try {
      index = await scanChunkIncrementally<ToolLineIndex>('tool-ids', chunkPath, () => new Map(), (state, { line, raw, start, end }) => {
        if (raw.role !== 'tool') return;
        // Legacy large receipts can carry the camel-case ID only in the lossless body.
        let id = raw.tool_use_id ?? raw.toolUseId;
        if (id == null && raw.timelineToolEntryDigest) {
          const entry = parseTimelineLine(line, chunkPath);
          id = entry && (entry.tool_use_id ?? (entry as { toolUseId?: string }).toolUseId);
        }
        if (typeof id !== 'string') return;
        const lines = state.get(id);
        if (lines) lines.push([start, end]); else state.set(id, [[start, end]]);
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') continue;
      throw error;
    }
    if (allIds) for (const id of index.keys()) allIds.add(id);
    const hits = executionId === null ? undefined : index.get(executionId);
    if (!hits?.length) continue;
    const handle = await fs.promises.open(chunkPath, 'r');
    try {
      for (const [start, end] of hits) {
        const buffer = Buffer.alloc(end - start);
        await handle.read(buffer, 0, buffer.length, start);
        const entry = parseTimelineLine(buffer.toString('utf8').replace(/\r$/, ''), chunkPath);
        if (entry) entries.push(entry);
      }
    } finally { await handle.close(); }
  }
  return entries;
}

/** Incrementally scan user and assistant lines across a session timeline.
 * `select` sees each parsed entry once per appended byte range and its
 * results are cached per chunk, so repeated chat opens reread nothing. Callers
 * must treat returned values as read-only; they are shared with the cache. */
export async function scanSessionTimelineMessages<T>(sessionPath: string, cacheKey: string,
  select: (entry: SessionTimelineLogEntry) => T | undefined): Promise<T[]> {
  const manifest = await loadSessionTimelineManifestAsync(sessionPath);
  const results: T[] = [];
  for (const chunk of manifest.chunks) {
    if (!chunk.counts.user && !chunk.counts.assistant) continue;
    const chunkPath = getSessionTimelineChunkPath(sessionPath, chunk.chunkId);
    let reader: ReturnType<typeof createCodexTranscriptReader> | undefined;
    try {
      const selected = await scanChunkIncrementally<T[]>(`messages:${cacheKey}`, chunkPath, () => [], (state, { line, raw }) => {
        if (raw.role !== 'user' && raw.role !== 'assistant') return;
        reader ??= createCodexTranscriptReader(path.dirname(path.dirname(chunkPath)));
        const entry = parseTimelineLine(line, chunkPath, reader.read);
        const value = entry ? select(entry) : undefined;
        if (value !== undefined) state.push(value);
      });
      results.push(...selected);
    } catch (error) {
      if (error instanceof TimelineMessageIntegrityError) throw error;
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') continue;
      throw error;
    } finally { reader?.close(); }
  }
  return results;
}

export const readAllSessionTimelineEntries = (sessionPath: string): SessionTimelineLogEntry[] => {
  const manifest = loadSessionTimelineManifest(sessionPath);
  const entries: SessionTimelineLogEntry[] = [];
  for (const chunk of manifest.chunks) {
    const chunkPath = getSessionTimelineChunkPath(sessionPath, chunk.chunkId);
    if (!fs.existsSync(chunkPath)) {
      continue;
    }
    try {
      entries.push(...parseChunkEntries(fs.readFileSync(chunkPath, 'utf-8'), chunkPath));
    } catch (error) {
      if (error instanceof TimelineMessageIntegrityError) throw error;
      // Ignore chunk read failures while reconstructing history.
    }
  }
  return entries;
};

export const readFirstSessionTimelineEntries = (
  sessionPath: string,
  limit: number
): SessionTimelineLogEntry[] => {
  const target = Number.isFinite(limit) ? Math.max(0, Math.trunc(limit)) : 0;
  if (target === 0) return [];

  const manifest = loadSessionTimelineManifest(sessionPath);
  const entries: SessionTimelineLogEntry[] = [];
  for (const chunk of manifest.chunks) {
    const chunkPath = getSessionTimelineChunkPath(sessionPath, chunk.chunkId);
    try {
      const raw = readSessionFileText(chunkPath);
      if (raw === null) continue;
      const remaining = target - entries.length;
      entries.push(
        ...parseChunkEntries(raw, chunkPath).slice(0, remaining)
      );
    } catch (error) {
      if (error instanceof TimelineMessageIntegrityError) throw error;
      // Ignore malformed or unreadable chunks while scanning the bounded prefix.
    }
    if (entries.length >= target) break;
  }
  return entries;
};

export const readFirstSessionTimelineMatches = (
  sessionPath: string,
  options: ReadTimelineOptions
): SessionTimelineLogEntry[] => {
  const target =
    typeof options.limit === 'number' && Number.isFinite(options.limit)
      ? Math.max(0, Math.trunc(options.limit))
      : Number.POSITIVE_INFINITY;
  if (target === 0) {
    return [];
  }

  const manifest = loadSessionTimelineManifest(sessionPath);
  const collected: SessionTimelineLogEntry[] = [];
  const predicate = options.predicate;
  const requestedRoles = options.roles?.filter(
    (role, index, roles) => roles.indexOf(role) === index
  );

  for (const chunk of manifest.chunks) {
    if (!chunk) {
      continue;
    }
    if (requestedRoles?.length && requestedRoles.every(role => (chunk.counts[role] ?? 0) <= 0)) {
      continue;
    }
    const chunkPath = getSessionTimelineChunkPath(sessionPath, chunk.chunkId);
    let parsedEntries: SessionTimelineLogEntry[] = [];
    try {
      const raw = readSessionFileText(chunkPath);
      if (raw === null) continue;
      parsedEntries = parseChunkEntries(raw, chunkPath);
    } catch (error) {
      if (error instanceof TimelineMessageIntegrityError) throw error;
      continue;
    }
    for (const entry of parsedEntries) {
      if (!entry) {
        continue;
      }
      if (
        requestedRoles?.length &&
        !requestedRoles.includes(entry.role as keyof TimelineRoleCounts)
      ) {
        continue;
      }
      if (predicate && !predicate(entry)) {
        continue;
      }
      collected.push(entry);
      if (collected.length >= target) {
        return collected;
      }
    }
  }

  return collected;
};

export const readRecentSessionTimelineEntries = (
  sessionPath: string,
  options: ReadTimelineOptions
): SessionTimelineLogEntry[] => {
  const manifest = loadSessionTimelineManifest(sessionPath);
  const offset =
    typeof options.offset === 'number' && Number.isFinite(options.offset)
      ? Math.max(0, Math.trunc(options.offset))
      : 0;
  const target =
    typeof options.limit === 'number' && Number.isFinite(options.limit)
      ? Math.max(0, Math.trunc(options.limit))
      : Number.POSITIVE_INFINITY;
  if (target === 0) {
    return [];
  }

  const collected: SessionTimelineLogEntry[] = [];
  const requestedRoles = options.roles?.filter(
    (role, index, roles) => roles.indexOf(role) === index
  );
  // Filter entries as well as skipping role-free chunks. Apply this inside the
  // reverse reader so limit/offset count matching roles, not adjacent tool turns.
  const predicate = (entry: SessionTimelineLogEntry): boolean =>
    (!requestedRoles?.length ||
      requestedRoles.includes(entry.role as keyof TimelineRoleCounts)) &&
    (!options.predicate || options.predicate(entry));
  let skipped = 0;

  for (let chunkIndex = manifest.chunks.length - 1; chunkIndex >= 0; chunkIndex -= 1) {
    const chunk = manifest.chunks[chunkIndex];
    if (!chunk) {
      continue;
    }
    if (requestedRoles?.length && requestedRoles.every(role => (chunk.counts[role] ?? 0) <= 0)) {
      continue;
    }
    const chunkPath = getSessionTimelineChunkPath(sessionPath, chunk.chunkId);
    if (!fs.existsSync(chunkPath)) {
      continue;
    }

    const neededFromChunk = Number.isFinite(target)
      ? Math.max(0, offset - skipped) + Math.max(0, target - collected.length)
      : Number.POSITIVE_INFINITY;
    const parsedEntries = Number.isFinite(neededFromChunk)
      ? readRecentChunkMatches(chunkPath, neededFromChunk, predicate)
      : (() => {
          try {
            return parseChunkEntries(fs.readFileSync(chunkPath, 'utf-8'), chunkPath).reverse();
          } catch (error) {
            if (error instanceof TimelineMessageIntegrityError) throw error;
            return [];
          }
        })();

    for (const entry of parsedEntries) {
      if (!entry) {
        continue;
      }
      if (!Number.isFinite(neededFromChunk) && predicate && !predicate(entry)) {
        continue;
      }
      if (skipped < offset) {
        skipped += 1;
        continue;
      }
      collected.push(entry);
      if (collected.length >= target) {
        break;
      }
    }

    if (collected.length >= target) {
      break;
    }
  }

  return options.newestFirst ? collected : collected.reverse();
};

export const getSessionTimelineRoleCounts = (sessionPath: string): TimelineRoleCounts => {
  const manifest = loadSessionTimelineManifest(sessionPath);
  return manifest.chunks.reduce((total, chunk) => {
    total.user += chunk.counts.user;
    total.assistant += chunk.counts.assistant;
    total.system += chunk.counts.system;
    total.tool += chunk.counts.tool;
    return total;
  }, emptyCounts());
};

export const getSessionTimelineLastModified = (sessionPath: string): number => {
  let lastModified = 0;
  const manifestPath = getSessionTimelineManifestPath(sessionPath);
  const timelineDir = getSessionTimelineDir(sessionPath);

  try {
    if (fs.existsSync(timelineDir)) {
      lastModified = Math.max(lastModified, fs.statSync(timelineDir).mtimeMs);
    }
  } catch (error) {
    if (error instanceof TimelineMessageIntegrityError) throw error;
    // Ignore stat failures.
  }

  try {
    if (fs.existsSync(manifestPath)) {
      lastModified = Math.max(lastModified, fs.statSync(manifestPath).mtimeMs);
    }
  } catch (error) {
    if (error instanceof TimelineMessageIntegrityError) throw error;
    // Ignore stat failures.
  }

  const manifest = loadSessionTimelineManifest(sessionPath);
  const activeChunk = manifest.chunks[manifest.chunks.length - 1];
  if (!activeChunk) {
    return lastModified;
  }

  try {
    const chunkPath = getSessionTimelineChunkPath(sessionPath, activeChunk.chunkId);
    if (fs.existsSync(chunkPath)) {
      lastModified = Math.max(lastModified, fs.statSync(chunkPath).mtimeMs);
    }
  } catch (error) {
    if (error instanceof TimelineMessageIntegrityError) throw error;
    // Ignore stat failures.
  }

  return lastModified;
};

export const hasSessionTimelineEntries = (sessionPath: string): boolean => {
  const manifest = loadSessionTimelineManifest(sessionPath);
  return manifest.chunks.some(chunk => chunk.entryCount > 0);
};

export const readSessionUserTurnTimestamps = (sessionPath: string): number[] => {
  const manifest = loadSessionTimelineManifest(sessionPath);
  const expectedCount = manifest.chunks.reduce((total, chunk) => total + chunk.counts.user, 0);
  if (expectedCount <= 0) {
    return [];
  }
  if (
    Array.isArray(manifest.userTurnTimestamps) &&
    manifest.userTurnTimestamps.length === expectedCount
  ) {
    return manifest.userTurnTimestamps;
  }

  const entries = readFirstSessionTimelineMatches(sessionPath, { roles: ['user'] });
  const timestamps: number[] = [];
  let fallbackTimestamp = 0;
  let lastTimestamp = Number.NEGATIVE_INFINITY;
  for (const entry of entries) {
    let numericTimestamp = entry.timestamp ? Date.parse(entry.timestamp) : Number.NaN;
    if (!Number.isFinite(numericTimestamp)) {
      numericTimestamp = Number.isFinite(lastTimestamp) ? lastTimestamp + 1 : fallbackTimestamp++;
    }
    lastTimestamp = numericTimestamp;
    timestamps.push(numericTimestamp);
  }

  writeSessionTimelineManifest(sessionPath, {
    ...manifest,
    ...(timestamps.length > 0 ? { userTurnTimestamps: timestamps } : {}),
  });
  return timestamps;
};

export const clearSessionTimeline = (sessionPath: string): void => {
  const timelineDir = getSessionTimelineDir(sessionPath);
  if (fs.existsSync(timelineDir)) {
    fs.rmSync(timelineDir, { recursive: true, force: true });
  }
  invalidateSessionDirectory(timelineDir);
  removeLegacyConversationLog(sessionPath);
  ensureSessionTimeline(sessionPath);
};

export const getSessionTimelineManifest = (sessionPath: string): SessionTimelineManifest | null => {
  const timelineDir = getSessionTimelineDir(sessionPath);
  if (!fs.existsSync(timelineDir)) {
    return null;
  }
  return loadSessionTimelineManifest(sessionPath);
};

// Request handlers use asynchronous readers so disk waits never suspend desktop input.
// Synchronous readers above remain available for worker-owned indexing and legacy writers.
const loadSessionTimelineManifestAsync = async (
  sessionPath: string
): Promise<SessionTimelineManifest> => {
  const manifestPath = getSessionTimelineManifestPath(sessionPath);

  try {
    const raw = await readSessionFileTextAsync(manifestPath);
    if (raw === null) throw new Error('missing manifest');
    return normalizeManifest(JSON.parse(raw));
  } catch (error) {
    if (error instanceof TimelineMessageIntegrityError) throw error;
    return {
      version: SESSION_TIMELINE_VERSION,
      chunkSize: DEFAULT_CHUNK_SIZE,
      nextSequence: 1,
      activeChunkId: 0,
      chunks: [],
    };
  }
};

const readRecentChunkMatchesAsync = async (
  chunkPath: string,
  needed: number,
  predicate?: (entry: SessionTimelineLogEntry) => boolean
): Promise<SessionTimelineLogEntry[]> => {
  if (needed <= 0) return [];
  const matches: SessionTimelineLogEntry[] = [];
  const nativeReader = createCodexTranscriptReader(path.dirname(path.dirname(chunkPath)));
  let fd: import('fs/promises').FileHandle | null = null;
  try {
    fd = await fs.promises.open(chunkPath, 'r');
    let position = (await fd.stat()).size;
    const empty = Buffer.alloc(0);
    let carry = empty;
    let dropCurrentLine = false;

    const finishLine = () => {
      if (!dropCurrentLine && carry.length > 0) {
        const entry = parseTimelineLine(carry.toString('utf8').replace(/\r$/, ''), chunkPath, nativeReader.read);
        if (entry && (!predicate || predicate(entry))) matches.push(entry);
      }
      carry = empty;
      dropCurrentLine = false;
    };

    while (position > 0 && matches.length < needed) {
      const readBytes = Math.min(REVERSE_READ_BLOCK_BYTES, position);
      position -= readBytes;
      const buffer = Buffer.allocUnsafe(readBytes);
      let filled = 0;
      while (filled < readBytes) {
        const { bytesRead } = await fd.read(buffer, filled, readBytes - filled, position + filled);
        if (bytesRead === 0) break;
        filled += bytesRead;
      }
      const block = buffer.subarray(0, filled);
      let segmentEnd = block.length;
      while (segmentEnd > 0) {
        const index = block.lastIndexOf(0x0a, segmentEnd - 1);
        if (index < 0) break;
        const segment = block.subarray(index + 1, segmentEnd);
        if (!dropCurrentLine) {
          if (segment.length + carry.length > MAX_TIMELINE_ENTRY_BYTES) {
            carry = empty;
            dropCurrentLine = true;
          } else if (segment.length > 0) {
            carry = carry.length === 0 ? segment : Buffer.concat([segment, carry]);
          }
        }
        finishLine();
        if (matches.length >= needed) break;
        segmentEnd = index;
      }
      if (matches.length >= needed) break;
      const leadingSegment = block.subarray(0, segmentEnd);
      if (!dropCurrentLine) {
        if (leadingSegment.length + carry.length > MAX_TIMELINE_ENTRY_BYTES) {
          carry = empty;
          dropCurrentLine = true;
        } else if (leadingSegment.length > 0) {
          carry = carry.length === 0 ? leadingSegment : Buffer.concat([leadingSegment, carry]);
        }
      }
    }
    if (position === 0 && matches.length < needed) finishLine();
  } catch (error) {
    if (error instanceof TimelineMessageIntegrityError) throw error;
    return [];
  } finally {
    nativeReader.close();
    if (fd !== null) await fd.close();
  }
  return matches;
};

export const readAllSessionTimelineEntriesAsync = async (
  sessionPath: string
): Promise<SessionTimelineLogEntry[]> => {
  const manifest = await loadSessionTimelineManifestAsync(sessionPath);
  const entries: SessionTimelineLogEntry[] = [];
  for (const chunk of manifest.chunks) {
    const chunkPath = getSessionTimelineChunkPath(sessionPath, chunk.chunkId);
    try {
      entries.push(...parseChunkEntries(await fs.promises.readFile(chunkPath, 'utf-8'), chunkPath));
    } catch (error) {
      if (error instanceof TimelineMessageIntegrityError) throw error;
      // Ignore chunk read failures while reconstructing history.
    }
  }
  return entries;
};

export const readFirstSessionTimelineEntriesAsync = async (
  sessionPath: string,
  limit: number
): Promise<SessionTimelineLogEntry[]> => {
  const target = Number.isFinite(limit) ? Math.max(0, Math.trunc(limit)) : 0;
  if (target === 0) return [];

  const manifest = await loadSessionTimelineManifestAsync(sessionPath);
  const entries: SessionTimelineLogEntry[] = [];
  for (const chunk of manifest.chunks) {
    const chunkPath = getSessionTimelineChunkPath(sessionPath, chunk.chunkId);
    try {
      const remaining = target - entries.length;
      entries.push(
        ...parseChunkEntries(await fs.promises.readFile(chunkPath, 'utf-8'), chunkPath).slice(
          0,
          remaining
        )
      );
    } catch (error) {
      if (error instanceof TimelineMessageIntegrityError) throw error;
      // Ignore malformed or unreadable chunks while scanning the bounded prefix.
    }
    if (entries.length >= target) break;
  }
  return entries;
};

export const readFirstSessionTimelineMatchesAsync = async (
  sessionPath: string,
  options: ReadTimelineOptions
): Promise<SessionTimelineLogEntry[]> => {
  const target =
    typeof options.limit === 'number' && Number.isFinite(options.limit)
      ? Math.max(0, Math.trunc(options.limit))
      : Number.POSITIVE_INFINITY;
  if (target === 0) {
    return [];
  }

  const manifest = await loadSessionTimelineManifestAsync(sessionPath);
  const collected: SessionTimelineLogEntry[] = [];
  const predicate = options.predicate;
  const requestedRoles = options.roles?.filter(
    (role, index, roles) => roles.indexOf(role) === index
  );

  for (const chunk of manifest.chunks) {
    if (!chunk) {
      continue;
    }
    if (requestedRoles?.length && requestedRoles.every(role => (chunk.counts[role] ?? 0) <= 0)) {
      continue;
    }
    const chunkPath = getSessionTimelineChunkPath(sessionPath, chunk.chunkId);
    let parsedEntries: SessionTimelineLogEntry[] = [];
    try {
      parsedEntries = parseChunkEntries(await fs.promises.readFile(chunkPath, 'utf-8'), chunkPath);
    } catch (error) {
      if (error instanceof TimelineMessageIntegrityError) throw error;
      continue;
    }
    for (const entry of parsedEntries) {
      if (!entry) {
        continue;
      }
      if (
        requestedRoles?.length &&
        !requestedRoles.includes(entry.role as keyof TimelineRoleCounts)
      ) {
        continue;
      }
      if (predicate && !predicate(entry)) {
        continue;
      }
      collected.push(entry);
      if (collected.length >= target) {
        return collected;
      }
    }
  }

  return collected;
};

export const readRecentSessionTimelineEntriesAsync = async (
  sessionPath: string,
  options: ReadTimelineOptions
): Promise<SessionTimelineLogEntry[]> => {
  const manifest = await loadSessionTimelineManifestAsync(sessionPath);
  const offset =
    typeof options.offset === 'number' && Number.isFinite(options.offset)
      ? Math.max(0, Math.trunc(options.offset))
      : 0;
  const target =
    typeof options.limit === 'number' && Number.isFinite(options.limit)
      ? Math.max(0, Math.trunc(options.limit))
      : Number.POSITIVE_INFINITY;
  if (target === 0) {
    return [];
  }

  const collected: SessionTimelineLogEntry[] = [];
  const requestedRoles = options.roles?.filter(
    (role, index, roles) => roles.indexOf(role) === index
  );
  // Filter entries as well as skipping role-free chunks. Apply this inside the
  // reverse reader so limit/offset count matching roles, not adjacent tool turns.
  const predicate = (entry: SessionTimelineLogEntry): boolean =>
    (!requestedRoles?.length ||
      requestedRoles.includes(entry.role as keyof TimelineRoleCounts)) &&
    (!options.predicate || options.predicate(entry));
  let skipped = 0;
  let chunksRead = 0;

  for (let chunkIndex = manifest.chunks.length - 1; chunkIndex >= 0; chunkIndex -= 1) {
    const chunk = manifest.chunks[chunkIndex];
    if (!chunk) {
      continue;
    }
    if (requestedRoles?.length && requestedRoles.every(role => (chunk.counts[role] ?? 0) <= 0)) {
      continue;
    }
    if (options.maxChunks !== undefined && chunksRead >= options.maxChunks) break;
    chunksRead += 1;
    const chunkPath = getSessionTimelineChunkPath(sessionPath, chunk.chunkId);

    const neededFromChunk = Number.isFinite(target)
      ? Math.max(0, offset - skipped) + Math.max(0, target - collected.length)
      : Number.POSITIVE_INFINITY;
    const parsedEntries = Number.isFinite(neededFromChunk)
      ? await readRecentChunkMatchesAsync(chunkPath, neededFromChunk, predicate)
      : await (async () => {
          try {
            return parseChunkEntries(
              await fs.promises.readFile(chunkPath, 'utf-8'),
              chunkPath
            ).reverse();
          } catch (error) {
            if (error instanceof TimelineMessageIntegrityError) throw error;
            return [];
          }
        })();

    for (const entry of parsedEntries) {
      if (!entry) {
        continue;
      }
      if (!Number.isFinite(neededFromChunk) && predicate && !predicate(entry)) {
        continue;
      }
      if (skipped < offset) {
        skipped += 1;
        continue;
      }
      collected.push(entry);
      if (collected.length >= target) {
        break;
      }
    }

    if (collected.length >= target) {
      break;
    }
  }

  return options.newestFirst ? collected : collected.reverse();
};

/** Bytes of session history on disk, from chunk sizes only. */
export const getSessionTimelineBytesAsync = async (sessionPath: string): Promise<number> => {
  const manifest = await loadSessionTimelineManifestAsync(sessionPath);
  let bytes = 0;
  for (const chunk of manifest.chunks) {
    const stat = await fs.promises
      .stat(getSessionTimelineChunkPath(sessionPath, chunk.chunkId))
      .catch(() => null);
    bytes += stat?.size ?? 0;
  }
  return bytes;
};

export const getSessionTimelineRoleCountsAsync = async (
  sessionPath: string
): Promise<TimelineRoleCounts> => {
  const manifest = await loadSessionTimelineManifestAsync(sessionPath);
  return manifest.chunks.reduce((total, chunk) => {
    total.user += chunk.counts.user;
    total.assistant += chunk.counts.assistant;
    total.system += chunk.counts.system;
    total.tool += chunk.counts.tool;
    return total;
  }, emptyCounts());
};
