import * as fs from 'fs';
import * as path from 'path';

import type { ConversationLogEntry } from '@aglit-ai/types';

export const SESSION_TIMELINE_DIRNAME = 'timeline';
const SESSION_TIMELINE_MANIFEST_FILE = 'manifest.json';
const SESSION_TIMELINE_CHUNK_PREFIX = 'chunk-';
const SESSION_TIMELINE_CHUNK_SUFFIX = '.jsonl';
const SESSION_TIMELINE_VERSION = 1;
const DEFAULT_CHUNK_SIZE = 64;

type TimelineRoleCounts = {
  user: number;
  assistant: number;
  system: number;
  tool: number;
};

type SessionTimelineChunkSummary = {
  chunkId: number;
  fileName: string;
  entryCount: number;
  counts: TimelineRoleCounts;
  firstSequence: number | null;
  lastSequence: number | null;
};

type SessionTimelineManifest = {
  version: number;
  chunkSize: number;
  nextSequence: number;
  activeChunkId: number;
  chunks: SessionTimelineChunkSummary[];
};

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
  predicate?: (entry: SessionTimelineLogEntry) => boolean;
};

const emptyCounts = (): TimelineRoleCounts => ({
  user: 0,
  assistant: 0,
  system: 0,
  tool: 0,
});

const cloneCounts = (counts?: Partial<TimelineRoleCounts> | null): TimelineRoleCounts => ({
  user: typeof counts?.user === 'number' ? counts.user : 0,
  assistant: typeof counts?.assistant === 'number' ? counts.assistant : 0,
  system: typeof counts?.system === 'number' ? counts.system : 0,
  tool: typeof counts?.tool === 'number' ? counts.tool : 0,
});

const normalizeChunkId = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Math.trunc(value);
};

const normalizeManifest = (value: unknown): SessionTimelineManifest => {
  const candidate =
    value && typeof value === 'object' ? (value as Partial<SessionTimelineManifest>) : {};
  const chunkSize =
    typeof candidate.chunkSize === 'number' &&
    Number.isFinite(candidate.chunkSize) &&
    candidate.chunkSize > 0
      ? Math.trunc(candidate.chunkSize)
      : DEFAULT_CHUNK_SIZE;
  const nextSequence =
    typeof candidate.nextSequence === 'number' &&
    Number.isFinite(candidate.nextSequence) &&
    candidate.nextSequence > 0
      ? Math.trunc(candidate.nextSequence)
      : 1;
  const activeChunkId = normalizeChunkId(candidate.activeChunkId);
  const rawChunks = Array.isArray(candidate.chunks) ? candidate.chunks : [];
  const chunks = rawChunks
    .map(raw => {
      if (!raw || typeof raw !== 'object') {
        return null;
      }
      const entry = raw as Partial<SessionTimelineChunkSummary>;
      const chunkId = normalizeChunkId(entry.chunkId);
      return {
        chunkId,
        fileName:
          typeof entry.fileName === 'string' && entry.fileName.trim().length > 0
            ? entry.fileName.trim()
            : buildChunkFileName(chunkId),
        entryCount:
          typeof entry.entryCount === 'number' && Number.isFinite(entry.entryCount)
            ? Math.max(0, Math.trunc(entry.entryCount))
            : 0,
        counts: cloneCounts(entry.counts),
        firstSequence:
          typeof entry.firstSequence === 'number' && Number.isFinite(entry.firstSequence)
            ? Math.trunc(entry.firstSequence)
            : null,
        lastSequence:
          typeof entry.lastSequence === 'number' && Number.isFinite(entry.lastSequence)
            ? Math.trunc(entry.lastSequence)
            : null,
      } satisfies SessionTimelineChunkSummary;
    })
    .filter((entry): entry is SessionTimelineChunkSummary => entry !== null)
    .sort((a, b) => a.chunkId - b.chunkId);

  const resolvedActiveChunkId =
    chunks.length > 0 ? chunks[chunks.length - 1]!.chunkId : activeChunkId;

  return {
    version: SESSION_TIMELINE_VERSION,
    chunkSize,
    nextSequence,
    activeChunkId: resolvedActiveChunkId,
    chunks,
  };
};

const buildChunkFileName = (chunkId: number): string =>
  `${SESSION_TIMELINE_CHUNK_PREFIX}${String(chunkId).padStart(6, '0')}${SESSION_TIMELINE_CHUNK_SUFFIX}`;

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
  } catch {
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
  } catch {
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
    return { manifest, chunk: activeChunk };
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

const parseChunkEntries = (raw: string): SessionTimelineLogEntry[] => {
  const lines = raw.split(/\r?\n/).filter(Boolean);
  const entries: SessionTimelineLogEntry[] = [];

  for (const line of lines) {
    try {
      const entry = JSON.parse(line) as SessionTimelineLogEntry;
      if (
        !entry ||
        typeof entry !== 'object' ||
        typeof entry.sequence !== 'number' ||
        !Number.isFinite(entry.sequence) ||
        typeof entry.role !== 'string' ||
        typeof entry.timestamp !== 'string'
      ) {
        continue;
      }
      entries.push(entry);
    } catch {
      // Ignore malformed lines in history.
    }
  }

  return entries;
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
  fs.appendFileSync(chunkPath, `${JSON.stringify(normalizedEntry)}\n`, 'utf-8');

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

  writeSessionTimelineManifest(sessionPath, {
    ...ensured.manifest,
    nextSequence: sequence + 1,
    activeChunkId: updatedChunk.chunkId,
    chunks: updatedChunks,
  });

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
      entries.push(...parseChunkEntries(fs.readFileSync(chunkPath, 'utf-8')));
    } catch {
      // Ignore chunk read failures while reconstructing history.
    }
  }
  return entries;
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
  let skipped = 0;

  for (let chunkIndex = manifest.chunks.length - 1; chunkIndex >= 0; chunkIndex -= 1) {
    const chunk = manifest.chunks[chunkIndex];
    if (!chunk) {
      continue;
    }
    const chunkPath = getSessionTimelineChunkPath(sessionPath, chunk.chunkId);
    if (!fs.existsSync(chunkPath)) {
      continue;
    }

    let parsedEntries: SessionTimelineLogEntry[] = [];
    try {
      parsedEntries = parseChunkEntries(fs.readFileSync(chunkPath, 'utf-8'));
    } catch {
      parsedEntries = [];
    }

    for (let entryIndex = parsedEntries.length - 1; entryIndex >= 0; entryIndex -= 1) {
      const entry = parsedEntries[entryIndex];
      if (!entry) {
        continue;
      }
      if (predicate && !predicate(entry)) {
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
  } catch {
    // Ignore stat failures.
  }

  try {
    if (fs.existsSync(manifestPath)) {
      lastModified = Math.max(lastModified, fs.statSync(manifestPath).mtimeMs);
    }
  } catch {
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
  } catch {
    // Ignore stat failures.
  }

  return lastModified;
};

export const hasSessionTimelineEntries = (sessionPath: string): boolean => {
  const manifest = loadSessionTimelineManifest(sessionPath);
  return manifest.chunks.some(chunk => chunk.entryCount > 0);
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
