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
import { createHash, randomUUID } from 'crypto';
import * as path from 'path';

import type { ConversationLogEntry } from '@aglit-ai/types';

export const SESSION_TIMELINE_DIRNAME = 'timeline';
const SESSION_TIMELINE_MANIFEST_FILE = 'manifest.json';
const MAX_CHUNK_BYTES = 1024 * 1024;
const MAX_TIMELINE_ENTRY_BYTES = 512 * 1024;
const MAX_TIMELINE_STRING_LENGTH = 64 * 1024;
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

const getSessionTimelineChunkPath = (sessionPath: string, chunkId: number): string =>
  path.join(getSessionTimelineDir(sessionPath), buildChunkFileName(chunkId));

const removeLegacyConversationLog = (sessionPath: string): void => {
  const legacyPath = path.join(sessionPath, 'conversation.jsonl');
  try {
    if (fs.existsSync(legacyPath)) {
      fs.rmSync(legacyPath, { force: true });
    }
  } catch (error) {
    if (error instanceof TimelineUserMessageIntegrityError) throw error;
    // Ignore cleanup failures for legacy files.
  }
};

const loadSessionTimelineManifest = (sessionPath: string): SessionTimelineManifest => {
  const manifestPath = getSessionTimelineManifestPath(sessionPath);
  if (!fs.existsSync(manifestPath)) {
    return {
      version: SESSION_TIMELINE_VERSION,
      chunkSize: DEFAULT_CHUNK_SIZE,
      nextSequence: 1,
      activeChunkId: 0,
      chunks: [],
    };
  }

  try {
    const raw = fs.readFileSync(manifestPath, 'utf-8');
    return normalizeManifest(JSON.parse(raw));
  } catch (error) {
    if (error instanceof TimelineUserMessageIntegrityError) throw error;
    return {
      version: SESSION_TIMELINE_VERSION,
      chunkSize: DEFAULT_CHUNK_SIZE,
      nextSequence: 1,
      activeChunkId: 0,
      chunks: [],
    };
  }
};

const writeSessionTimelineManifest = (
  sessionPath: string,
  manifest: SessionTimelineManifest
): void => {
  const timelineDir = getSessionTimelineDir(sessionPath);
  fs.mkdirSync(timelineDir, { recursive: true });
  fs.writeFileSync(
    getSessionTimelineManifestPath(sessionPath),
    JSON.stringify(manifest, null, 2),
    'utf-8'
  );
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
      if (error instanceof TimelineUserMessageIntegrityError) throw error;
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
  }
  writeSessionTimelineManifest(sessionPath, nextManifest);
  return { manifest: nextManifest, chunk };
};

const compactTimelineValue = (value: unknown, depth = 0): unknown => {
  if (typeof value === 'string') {
    return value.length <= MAX_TIMELINE_STRING_LENGTH
      ? value
      : `${value.slice(0, MAX_TIMELINE_STRING_LENGTH)}\n[Timeline value truncated; full tool data remains in the session artifact.]`;
  }
  if (value === null || typeof value !== 'object') return value;
  if (depth >= 12) return '[Timeline value omitted at maximum depth]';
  if (Array.isArray(value)) {
    return value.slice(0, 100).map(item => compactTimelineValue(item, depth + 1));
  }
  const compacted: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>).slice(0, 100)) {
    compacted[key] = compactTimelineValue(child, depth + 1);
  }
  return compacted;
};

class TimelineUserMessageIntegrityError extends Error {}

const userEntryPath = (chunkPath: string, digest: string): string =>
  path.join(path.dirname(chunkPath), 'user-entries', digest + '.json');

const serializeTimelineEntry = (entry: SessionTimelineLogEntry, chunkPath: string): string => {
  const original = JSON.stringify(entry);
  const originalBytes = Buffer.byteLength(original);
  if (originalBytes <= MAX_TIMELINE_ENTRY_BYTES) return original;
  if (entry.role === 'user') {
    // Bound the timeline index, not the user's text. The complete entry is durable
    // before its index is appended and every timeline reader hydrates it losslessly.
    const digest = createHash('sha256').update(original).digest('hex');
    const fullPath = userEntryPath(chunkPath, digest);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    const temporary = fullPath + '.tmp-' + randomUUID();
    fs.writeFileSync(temporary, original, 'utf8');
    fs.renameSync(temporary, fullPath);
    return JSON.stringify({
      role: entry.role,
      timestamp: entry.timestamp,
      sequence: entry.sequence,
      timelineUserEntryDigest: digest,
    });
  }

  const compacted = compactTimelineValue(entry) as SessionTimelineLogEntry;
  const metadata =
    compacted.metadata && typeof compacted.metadata === 'object'
      ? (compacted.metadata as Record<string, unknown>)
      : {};
  compacted.metadata = {
    ...metadata,
    timelineCompacted: true,
    originalTimelineBytes: originalBytes,
  } as SessionTimelineLogEntry['metadata'];
  const compactedJson = JSON.stringify(compacted);
  if (Buffer.byteLength(compactedJson) <= MAX_TIMELINE_ENTRY_BYTES) return compactedJson;

  return JSON.stringify({
    role: compacted.role,
    timestamp: compacted.timestamp,
    sequence: compacted.sequence,
    ...(typeof compacted.tool_name === 'string' ? { tool_name: compacted.tool_name } : {}),
    ...(typeof compacted.toolName === 'string' ? { toolName: compacted.toolName } : {}),
    ...(typeof compacted.tool_use_id === 'string' ? { tool_use_id: compacted.tool_use_id } : {}),
    ...(typeof compacted.is_error === 'boolean' ? { is_error: compacted.is_error } : {}),
    content:
      typeof compacted.content === 'string'
        ? compacted.content.slice(0, MAX_TIMELINE_STRING_LENGTH)
        : '[Oversized timeline entry compacted; full tool data remains in the session artifact.]',
    metadata: {
      timelineCompacted: true,
      originalTimelineBytes: originalBytes,
      ...(typeof metadata.toolUseFileName === 'string'
        ? { toolUseFileName: metadata.toolUseFileName }
        : {}),
      ...(typeof metadata.toolUseFilePath === 'string'
        ? { toolUseFilePath: metadata.toolUseFilePath }
        : {}),
    },
  });
};

const parseTimelineLine = (line: string, chunkPath: string): SessionTimelineLogEntry | null => {
  let entry: SessionTimelineLogEntry & { timelineUserEntryDigest?: string };
  try {
    entry = JSON.parse(line);
  } catch (error) {
    if (error instanceof TimelineUserMessageIntegrityError) throw error;
    return null;
  }
  if (
    !entry ||
    typeof entry !== 'object' ||
    typeof entry.sequence !== 'number' ||
    !Number.isFinite(entry.sequence) ||
    typeof entry.role !== 'string' ||
    typeof entry.timestamp !== 'string'
  )
    return null;
  if (entry.timelineUserEntryDigest !== undefined) {
    const digest = entry.timelineUserEntryDigest;
    if (entry.role !== 'user' || !/^[a-f0-9]{64}$/.test(digest)) {
      throw new TimelineUserMessageIntegrityError('Invalid lossless user timeline reference');
    }
    try {
      const original = fs.readFileSync(userEntryPath(chunkPath, digest), 'utf8');
      if (createHash('sha256').update(original).digest('hex') !== digest) {
        throw new Error('User message digest mismatch');
      }
      const full = JSON.parse(original) as SessionTimelineLogEntry;
      if (
        full.role !== 'user' ||
        full.sequence !== entry.sequence ||
        full.timestamp !== entry.timestamp
      )
        throw new Error('User message identity mismatch');
      return full;
    } catch (error) {
      throw new TimelineUserMessageIntegrityError(
        'Cannot load the complete user message: ' +
          (error instanceof Error ? error.message : String(error))
      );
    }
  }
  return entry;
};

const parseChunkEntries = (raw: string, chunkPath: string): SessionTimelineLogEntry[] =>
  raw
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => parseTimelineLine(line, chunkPath))
    .filter((entry): entry is SessionTimelineLogEntry => entry !== null);

const readRecentChunkMatches = (
  chunkPath: string,
  needed: number,
  predicate?: (entry: SessionTimelineLogEntry) => boolean
): SessionTimelineLogEntry[] => {
  if (needed <= 0) return [];
  const matches: SessionTimelineLogEntry[] = [];
  let fd: number | null = null;
  try {
    fd = fs.openSync(chunkPath, 'r');
    let position = fs.fstatSync(fd).size;
    let carry = Buffer.alloc(0);
    let dropCurrentLine = false;

    const finishLine = () => {
      if (!dropCurrentLine && carry.length > 0) {
        const entry = parseTimelineLine(carry.toString('utf8').replace(/\r$/, ''), chunkPath);
        if (entry && (!predicate || predicate(entry))) matches.push(entry);
      }
      carry = Buffer.alloc(0);
      dropCurrentLine = false;
    };

    while (position > 0 && matches.length < needed) {
      const readBytes = Math.min(REVERSE_READ_BLOCK_BYTES, position);
      position -= readBytes;
      const block = Buffer.allocUnsafe(readBytes);
      fs.readSync(fd, block, 0, readBytes, position);
      let segmentEnd = block.length;
      for (let index = block.length - 1; index >= 0; index -= 1) {
        if (block[index] !== 0x0a) continue;
        const segment = block.subarray(index + 1, segmentEnd);
        if (!dropCurrentLine) {
          if (segment.length + carry.length > MAX_TIMELINE_ENTRY_BYTES) {
            carry = Buffer.alloc(0);
            dropCurrentLine = true;
          } else if (segment.length > 0) {
            carry = Buffer.concat([segment, carry]);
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
          carry = Buffer.alloc(0);
          dropCurrentLine = true;
        } else if (leadingSegment.length > 0) {
          carry = Buffer.concat([leadingSegment, carry]);
        }
      }
    }
    if (position === 0 && matches.length < needed) finishLine();
  } catch (error) {
    if (error instanceof TimelineUserMessageIntegrityError) throw error;
    return [];
  } finally {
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
    return;
  }

  writeSessionTimelineManifest(sessionPath, manifest);
  const activeChunkPath = getSessionTimelineChunkPath(sessionPath, manifest.activeChunkId);
  if (!fs.existsSync(activeChunkPath)) {
    fs.writeFileSync(activeChunkPath, '', 'utf-8');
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
  fs.appendFileSync(chunkPath, `${serializeTimelineEntry(normalizedEntry, chunkPath)}\n`, 'utf-8');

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
    ...(userTurnTimestamps.length > 0 ? { userTurnTimestamps } : {}),
  });

  notifySessionTimelineChanged(sessionPath);

  return normalizedEntry;
};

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
      if (error instanceof TimelineUserMessageIntegrityError) throw error;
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
    if (!fs.existsSync(chunkPath)) continue;
    try {
      const remaining = target - entries.length;
      entries.push(
        ...parseChunkEntries(fs.readFileSync(chunkPath, 'utf-8'), chunkPath).slice(0, remaining)
      );
    } catch (error) {
      if (error instanceof TimelineUserMessageIntegrityError) throw error;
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
    if (!fs.existsSync(chunkPath)) {
      continue;
    }
    let parsedEntries: SessionTimelineLogEntry[] = [];
    try {
      parsedEntries = parseChunkEntries(fs.readFileSync(chunkPath, 'utf-8'), chunkPath);
    } catch (error) {
      if (error instanceof TimelineUserMessageIntegrityError) throw error;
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
  const predicate = options.predicate;
  const requestedRoles = options.roles?.filter(
    (role, index, roles) => roles.indexOf(role) === index
  );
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
            if (error instanceof TimelineUserMessageIntegrityError) throw error;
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
    if (error instanceof TimelineUserMessageIntegrityError) throw error;
    // Ignore stat failures.
  }

  try {
    if (fs.existsSync(manifestPath)) {
      lastModified = Math.max(lastModified, fs.statSync(manifestPath).mtimeMs);
    }
  } catch (error) {
    if (error instanceof TimelineUserMessageIntegrityError) throw error;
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
    if (error instanceof TimelineUserMessageIntegrityError) throw error;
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
    const raw = await fs.promises.readFile(manifestPath, 'utf-8');
    return normalizeManifest(JSON.parse(raw));
  } catch (error) {
    if (error instanceof TimelineUserMessageIntegrityError) throw error;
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
  let fd: import('fs/promises').FileHandle | null = null;
  try {
    fd = await fs.promises.open(chunkPath, 'r');
    let position = (await fd.stat()).size;
    let carry = Buffer.alloc(0);
    let dropCurrentLine = false;

    const finishLine = () => {
      if (!dropCurrentLine && carry.length > 0) {
        const entry = parseTimelineLine(carry.toString('utf8').replace(/\r$/, ''), chunkPath);
        if (entry && (!predicate || predicate(entry))) matches.push(entry);
      }
      carry = Buffer.alloc(0);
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
      for (let index = block.length - 1; index >= 0; index -= 1) {
        if (block[index] !== 0x0a) continue;
        const segment = block.subarray(index + 1, segmentEnd);
        if (!dropCurrentLine) {
          if (segment.length + carry.length > MAX_TIMELINE_ENTRY_BYTES) {
            carry = Buffer.alloc(0);
            dropCurrentLine = true;
          } else if (segment.length > 0) {
            carry = Buffer.concat([segment, carry]);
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
          carry = Buffer.alloc(0);
          dropCurrentLine = true;
        } else if (leadingSegment.length > 0) {
          carry = Buffer.concat([leadingSegment, carry]);
        }
      }
    }
    if (position === 0 && matches.length < needed) finishLine();
  } catch (error) {
    if (error instanceof TimelineUserMessageIntegrityError) throw error;
    return [];
  } finally {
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
      if (error instanceof TimelineUserMessageIntegrityError) throw error;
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
      if (error instanceof TimelineUserMessageIntegrityError) throw error;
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
      if (error instanceof TimelineUserMessageIntegrityError) throw error;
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
  const predicate = options.predicate;
  const requestedRoles = options.roles?.filter(
    (role, index, roles) => roles.indexOf(role) === index
  );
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
            if (error instanceof TimelineUserMessageIntegrityError) throw error;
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
