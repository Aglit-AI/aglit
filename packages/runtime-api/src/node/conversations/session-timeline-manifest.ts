const SESSION_TIMELINE_CHUNK_PREFIX = 'chunk-';
const SESSION_TIMELINE_CHUNK_SUFFIX = '.jsonl';
export const SESSION_TIMELINE_VERSION = 1;
export const DEFAULT_CHUNK_SIZE = 64;

export type TimelineRoleCounts = {
  user: number;
  assistant: number;
  system: number;
  tool: number;
};

export type SessionTimelineChunkSummary = {
  chunkId: number;
  fileName: string;
  entryCount: number;
  counts: TimelineRoleCounts;
  firstSequence: number | null;
  lastSequence: number | null;
};

export type SessionTimelineManifest = {
  version: number;
  chunkSize: number;
  nextSequence: number;
  activeChunkId: number;
  chunks: SessionTimelineChunkSummary[];
  userTurnTimestamps?: number[];
  latestUserSequence?: number;
};

export const emptyCounts = (): TimelineRoleCounts => ({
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

export const normalizeManifest = (value: unknown): SessionTimelineManifest => {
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
  const userTurnTimestamps = Array.isArray(candidate.userTurnTimestamps)
    ? candidate.userTurnTimestamps.filter(
        (value): value is number => typeof value === 'number' && Number.isFinite(value)
      )
    : undefined;

  return {
    version: SESSION_TIMELINE_VERSION,
    chunkSize,
    nextSequence,
    activeChunkId: resolvedActiveChunkId,
    chunks,
    ...(Number.isSafeInteger(candidate.latestUserSequence) &&
    candidate.latestUserSequence! > 0 && candidate.latestUserSequence! < nextSequence
      ? { latestUserSequence: candidate.latestUserSequence }
      : {}),
    ...(userTurnTimestamps && userTurnTimestamps.length > 0 ? { userTurnTimestamps } : {}),
  };
};

export const buildChunkFileName = (chunkId: number): string =>
  `${SESSION_TIMELINE_CHUNK_PREFIX}${String(chunkId).padStart(6, '0')}${SESSION_TIMELINE_CHUNK_SUFFIX}`;
