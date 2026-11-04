import type { FileFrame, LiveStream } from '@aglit-ai/types';
import { WELL_KNOWN_APP_IDS } from '@aglit-ai/types';
import { getFileFrames, getVisualFrames, isFileStream } from '../../../stores/liveStreamStore';

export const SESSION_FILE_ACTIVITY_STREAM_ID_PREFIX = 'session-file-activity:';

export interface SessionFileActivityItem {
  stream: LiveStream;
  filePath: string;
  fileName: string;
  displayPath: string;
  frames: FileFrame[];
  latestFrame: FileFrame | null;
  latestTimestamp: number;
  operation: FileFrame['operation'] | 'read';
  summary: string;
  diff: string | null;
  mimeType: string | null;
  preferredPath: string | null;
}

const normalizeNonEmptyString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const getStreamSessionId = (stream: LiveStream, fallbackSessionId?: string | null): string =>
  normalizeNonEmptyString(stream.sessionId) ??
  normalizeNonEmptyString(fallbackSessionId) ??
  'unknown';

export const createSessionFileActivityStreamId = (sessionId: string): string =>
  `${SESSION_FILE_ACTIVITY_STREAM_ID_PREFIX}${sessionId}`;

export const isSessionFileActivityStreamId = (streamId: unknown): streamId is string =>
  typeof streamId === 'string' && streamId.startsWith(SESSION_FILE_ACTIVITY_STREAM_ID_PREFIX);

export const isSessionFileActivityStream = (stream: LiveStream | null | undefined): boolean =>
  Boolean(stream && isSessionFileActivityStreamId(stream.streamId));

const getPathFileName = (filePath: string): string => {
  const normalized = filePath.replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  return segments[segments.length - 1] ?? filePath;
};

const getPathDisplayName = (filePath: string): string => {
  const normalized = filePath.replace(/\\/g, '/');
  const repoMarker = '/Projects/aglit-ai/';
  const repoMarkerIndex = normalized.indexOf(repoMarker);
  if (repoMarkerIndex >= 0) {
    return normalized.slice(repoMarkerIndex + repoMarker.length);
  }
  if (/^(?:packages|apps|scripts|skills|docs|config|src)\//.test(normalized)) {
    return normalized;
  }
  return getPathFileName(filePath);
};

const looksLikeOpaquePath = (value: string | null | undefined): boolean => {
  if (!value) {
    return true;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return true;
  }
  const basename = getPathFileName(trimmed).replace(/\.[a-z0-9]+$/i, '');
  return (
    /^[0-9a-f]{16,}$/i.test(basename) ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(basename)
  );
};

const getMetadataString = (frame: FileFrame | null, keys: string[]): string | null => {
  const metadata = frame?.metadata;
  if (!metadata || typeof metadata !== 'object') {
    return null;
  }
  const record = metadata as Record<string, unknown>;
  for (const key of keys) {
    const value = normalizeNonEmptyString(record[key]);
    if (value) {
      return value;
    }
  }
  return null;
};

const getLatestFileFrame = (frames: FileFrame[]): FileFrame | null =>
  frames.reduce<FileFrame | null>((latest, frame) => {
    if (!latest || frame.timestamp > latest.timestamp) {
      return frame;
    }
    return latest;
  }, null);

const getLatestVisualFrame = (stream: LiveStream) =>
  getVisualFrames(stream).reduce<ReturnType<typeof getVisualFrames>[number] | null>(
    (latest, frame) => {
      if (!latest || frame.timestamp > latest.timestamp) {
        return frame;
      }
      return latest;
    },
    null
  );

const resolveFramePath = (frame: FileFrame | null): string | null =>
  getMetadataString(frame, [
    'filePath',
    'path',
    'sourcePath',
    'originalPath',
    'previewPath',
    'assetPath',
    'relativePath',
    'name',
  ]);

const getStreamMetadataString = (stream: LiveStream, keys: string[]): string | null => {
  const metadata = (stream as LiveStream & { metadata?: unknown }).metadata;
  if (!metadata || typeof metadata !== 'object') {
    return null;
  }
  const record = metadata as Record<string, unknown>;
  for (const key of keys) {
    const value = normalizeNonEmptyString(record[key]);
    if (value) {
      return value;
    }
  }
  return null;
};

export const isTerminalFileActivityStream = (stream: LiveStream): boolean => {
  if (!isFileStream(stream)) {
    return false;
  }
  const frames = getFileFrames(stream);
  const latestFrame = getLatestFileFrame(frames);
  const candidates = [
    resolveFramePath(latestFrame),
    getStreamMetadataString(stream, [
      'filePath',
      'path',
      'sourcePath',
      'originalPath',
      'previewPath',
      'assetPath',
      'relativePath',
      'name',
    ]),
    normalizeNonEmptyString(stream.windowName),
    normalizeNonEmptyString(stream.windowId),
    normalizeNonEmptyString(latestFrame?.summary),
  ].filter((value): value is string => Boolean(value));
  return candidates.some(candidate => {
    const normalized = candidate.replace(/\\/g, '/').toLowerCase();
    return (
      normalized.endsWith('.ansi') ||
      normalized.includes('/terminal-assets/') ||
      normalized.includes('/terminals/')
    );
  });
};
const isFileActivityStreamSource = (stream: LiveStream): boolean =>
  isFileStream(stream) &&
  !isSessionFileActivityStream(stream) &&
  !isTerminalFileActivityStream(stream);

export const getSessionFileActivityItems = (
  streams: LiveStream[],
  sessionId?: string | null
): SessionFileActivityItem[] => {
  const normalizedSessionId = normalizeNonEmptyString(sessionId);
  return streams
    .filter(stream => {
      if (!isFileActivityStreamSource(stream)) {
        return false;
      }
      // Native file streams exist while an action is merely requested. Only
      // successful mutation receipts produce update/delete frames; a denied
      // approval or file read must not claim that a file was modified.
      if (stream.streamId.startsWith('mini-files:') &&
          !getFileFrames(stream).some(frame => frame.operation === 'update' || frame.operation === 'delete' || frame.operation === 'create')) {
        return false;
      }
      if (!normalizedSessionId) {
        return true;
      }
      const streamSessionId = normalizeNonEmptyString(stream.sessionId);
      return !streamSessionId || streamSessionId === normalizedSessionId;
    })
    .map(stream => {
      const frames = getFileFrames(stream);
      const latestFrame = getLatestFileFrame(frames);
      const latestVisualFrame = getLatestVisualFrame(stream);
      const pathCandidates = [
        resolveFramePath(latestFrame),
        getStreamMetadataString(stream, [
          'filePath',
          'path',
          'sourcePath',
          'originalPath',
          'previewPath',
          'assetPath',
          'relativePath',
          'name',
        ]),
        normalizeNonEmptyString(stream.windowName),
        normalizeNonEmptyString(stream.windowId),
        normalizeNonEmptyString(latestFrame?.summary),
      ];
      const filePath =
        pathCandidates.find(candidate => candidate && !looksLikeOpaquePath(candidate)) ??
        pathCandidates.find(candidate => candidate) ??
        'Untitled file';
      const latestTimestamp = Math.max(
        latestFrame?.timestamp ?? 0,
        latestVisualFrame?.timestamp ?? 0,
        stream.updatedAt ?? 0,
        stream.timestamp ?? 0,
        stream.createdAt ?? 0
      );
      return {
        stream,
        filePath,
        fileName: getPathFileName(filePath),
        displayPath: getPathDisplayName(filePath),
        frames,
        latestFrame,
        latestTimestamp,
        operation: latestFrame?.operation ?? 'read',
        summary: latestFrame?.summary ?? stream.windowName ?? filePath,
        diff: latestFrame?.diff ?? null,
        mimeType:
          getMetadataString(latestFrame, ['mimeType', 'mime_type', 'contentType']) ??
          getStreamMetadataString(stream, ['mimeType', 'mime_type', 'contentType']) ??
          null,
        preferredPath:
          getMetadataString(latestFrame, [
            'previewUrl',
            'previewPath',
            'sourceUrl',
            'assetPath',
            'path',
          ]) ??
          normalizeNonEmptyString(latestVisualFrame?.path) ??
          getStreamMetadataString(stream, [
            'previewUrl',
            'previewPath',
            'sourceUrl',
            'assetPath',
            'path',
          ]) ??
          getMetadataString(latestFrame, ['filePath']) ??
          getStreamMetadataString(stream, ['filePath']) ??
          null,
      };
    })
    .sort((a, b) => b.latestTimestamp - a.latestTimestamp);
};

export const buildSessionFileActivityStream = (
  sessionId: string,
  fileStreams: LiveStream[]
): LiveStream | null => {
  const items = getSessionFileActivityItems(fileStreams, sessionId);
  if (items.length === 0) {
    return null;
  }
  const latestItem = items[0];
  const anyRunning = items.some(item => item.stream.status === 'running');
  const createdAt = Math.min(
    ...items.map(item => {
      const streamCreatedAt = item.stream.createdAt;
      if (typeof streamCreatedAt === 'number' && Number.isFinite(streamCreatedAt)) {
        return streamCreatedAt;
      }
      return item.stream.timestamp;
    })
  );
  return {
    ...latestItem.stream,
    streamId: createSessionFileActivityStreamId(sessionId),
    appId: WELL_KNOWN_APP_IDS.FILE,
    appName: 'Files',
    displayName: 'Files',
    appIcon: latestItem.stream.appIcon ?? null,
    windowId: createSessionFileActivityStreamId(sessionId),
    windowName: `${items.length} file${items.length === 1 ? '' : 's'} in this session`,
    sessionId,
    status: anyRunning ? 'running' : (latestItem.stream.status ?? 'ended'),
    createdAt,
    timestamp: latestItem.latestTimestamp,
    updatedAt: latestItem.latestTimestamp,
    frames: [],
    annotations: [],
    metadata: {
      sessionFileActivity: true,
      fileCount: items.length,
      fileStreamIds: items.map(item => item.stream.streamId),
    },
  } as LiveStream;
};

export const collapseSessionFileActivityStreams = (streams: LiveStream[]): LiveStream[] => {
  const fileStreamsBySession = new Map<string, LiveStream[]>();
  streams.forEach(stream => {
    if (!isFileActivityStreamSource(stream)) {
      return;
    }
    const sessionId = getStreamSessionId(stream);
    const existing = fileStreamsBySession.get(sessionId) ?? [];
    existing.push(stream);
    fileStreamsBySession.set(sessionId, existing);
  });
  if (fileStreamsBySession.size === 0) {
    return streams;
  }
  const insertedSessionIds = new Set<string>();
  const collapsedStreams: LiveStream[] = [];
  streams.forEach(stream => {
    if (isTerminalFileActivityStream(stream)) {
      return;
    }
    if (!isFileActivityStreamSource(stream)) {
      collapsedStreams.push(stream);
      return;
    }
    const sessionId = getStreamSessionId(stream);
    if (insertedSessionIds.has(sessionId)) {
      return;
    }
    insertedSessionIds.add(sessionId);
    const aggregateStream = buildSessionFileActivityStream(
      sessionId,
      fileStreamsBySession.get(sessionId) ?? []
    );
    if (aggregateStream) {
      collapsedStreams.push(aggregateStream);
    }
  });
  return collapsedStreams;
};
