import path from 'path';

type StreamStatus = 'running' | 'ended' | 'completed' | 'error';

type SnapshotMedia =
  | {
      kind: 'video' | 'image';
      path: string;
      mimeType?: string;
      label?: string | null;
      metadata?: Record<string, unknown> | null;
    }
  | {
      kind: 'text';
      text: string;
      label?: string | null;
      format?: string;
      metadata?: Record<string, unknown> | null;
    };

export interface BuildReplaySnapshotArgs {
  streamType: 'browser' | 'app' | 'desktop' | 'terminal' | 'annotation' | 'other';
  title: string;
  toolName?: string | null;
  /**
   * Status to use when we do not have a recording available.
   * Defaults to `ended`.
   */
  statusWithoutRecording?: StreamStatus;
  statusMessage?: string | null;
  reason?: string | null;
  recordingInfo?: { recordingPath?: string; thumbnailPath?: string } | null;
  existingMedia?: Record<string, unknown> | null;
  extraMetadata?: Record<string, unknown> | null;
  /**
   * Override timestamp for deterministic tests.
   */
  timestampMs?: number;
}

export interface BuildReplaySnapshotResult {
  kind: 'recording' | 'image' | 'text';
  update: {
    streamType: BuildReplaySnapshotArgs['streamType'];
    title: string;
    toolName?: string | null;
    status: StreamStatus;
    updatedAt: number;
    media: SnapshotMedia;
    interaction: null;
  };
}

const NORMALIZED_STATUS: StreamStatus[] = ['running', 'ended', 'completed', 'error'];

const normalizeStatus = (value: string | undefined): StreamStatus => {
  if (!value) {
    return 'ended';
  }
  const lowered = value.toLowerCase();
  if (NORMALIZED_STATUS.includes(lowered as StreamStatus)) {
    return lowered as StreamStatus;
  }
  return 'ended';
};

const cloneMediaMetadata = (
  existing?: Record<string, unknown> | null,
  additions?: Record<string, unknown> | null
): Record<string, unknown> | null => {
  const merged: Record<string, unknown> = {};

  const apply = (source?: Record<string, unknown> | null) => {
    if (!source) {
      return;
    }
    for (const [key, value] of Object.entries(source)) {
      if (value !== undefined) {
        merged[key] = value;
      }
    }
  };

  apply(existing);
  apply(additions);

  return Object.keys(merged).length > 0 ? merged : null;
};

const normalizeExistingMedia = (
  media: Record<string, unknown> | null | undefined
): SnapshotMedia | null => {
  if (!media || typeof media !== 'object') {
    return null;
  }

  const kind = media.kind;

  if ((kind === 'video' || kind === 'image') && typeof media.path === 'string') {
    return {
      kind,
      path: media.path,
      mimeType: typeof media.mimeType === 'string' ? media.mimeType : undefined,
      label:
        typeof media.label === 'string'
          ? media.label
          : typeof media.toolName === 'string'
            ? media.toolName
            : null,
      metadata:
        media.metadata && typeof media.metadata === 'object'
          ? (media.metadata as Record<string, unknown>)
          : null,
    };
  }

  if (kind === 'text' && typeof media.text === 'string') {
    return {
      kind: 'text',
      text: media.text,
      label:
        typeof media.label === 'string'
          ? media.label
          : typeof media.toolName === 'string'
            ? media.toolName
            : null,
      format: typeof media.format === 'string' ? media.format : undefined,
      metadata:
        media.metadata && typeof media.metadata === 'object'
          ? (media.metadata as Record<string, unknown>)
          : null,
    };
  }

  return null;
};

const buildFallbackText = (message?: string | null, reason?: string | null): string => {
  const parts = [];
  if (message) {
    parts.push(message);
  }
  if (reason && reason !== message) {
    parts.push(`Reason: ${reason}`);
  }
  if (parts.length === 0) {
    parts.push('Stream ended.');
  }
  return parts.join('\n');
};

export const inferVideoMimeTypeFromPath = (filePath?: string | null): string => {
  if (!filePath) {
    return 'video/mp4';
  }

  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.mp4':
      return 'video/mp4';
    case '.mov':
      return 'video/quicktime';
    case '.m4v':
      return 'video/x-m4v';
    case '.webm':
      return 'video/webm';
    case '.mkv':
      return 'video/x-matroska';
    default:
      return 'video/mp4';
  }
};

export const buildReplaySnapshot = (args: BuildReplaySnapshotArgs): BuildReplaySnapshotResult => {
  const {
    streamType,
    title,
    toolName,
    statusWithoutRecording,
    statusMessage,
    reason,
    recordingInfo,
    existingMedia,
    extraMetadata,
    timestampMs,
  } = args;

  const now = typeof timestampMs === 'number' ? timestampMs : Date.now();
  const normalizedStatus = normalizeStatus(statusWithoutRecording);
  const normalizedExisting = normalizeExistingMedia(existingMedia);
  const recordingPath =
    typeof recordingInfo?.recordingPath === 'string' &&
    recordingInfo.recordingPath.trim().length > 0
      ? recordingInfo.recordingPath
      : null;
  const thumbnailPath =
    typeof recordingInfo?.thumbnailPath === 'string' &&
    recordingInfo.thumbnailPath.trim().length > 0
      ? recordingInfo.thumbnailPath
      : null;

  const metadata =
    cloneMediaMetadata(normalizedExisting?.metadata ?? null, extraMetadata ?? null) ?? {};

  if (statusMessage) {
    metadata.statusMessage = statusMessage;
  }
  if (reason) {
    metadata.reason = reason;
  }
  if (recordingPath) {
    metadata.recordingPath = recordingPath;
  }
  if (thumbnailPath) {
    metadata.thumbnailPath = thumbnailPath;
  }

  const previousRecordingPath =
    normalizedExisting &&
    normalizedExisting.metadata &&
    typeof normalizedExisting.metadata.recordingPath === 'string'
      ? (normalizedExisting.metadata.recordingPath as string)
      : null;
  const previousThumbnailPath =
    normalizedExisting &&
    normalizedExisting.metadata &&
    typeof normalizedExisting.metadata.thumbnailPath === 'string'
      ? (normalizedExisting.metadata.thumbnailPath as string)
      : null;
  const previousUpdatedAt =
    normalizedExisting &&
    normalizedExisting.metadata &&
    typeof normalizedExisting.metadata.recordingUpdatedAt === 'number'
      ? (normalizedExisting.metadata.recordingUpdatedAt as number)
      : undefined;

  const existingHistory =
    normalizedExisting &&
    normalizedExisting.metadata &&
    Array.isArray(normalizedExisting.metadata.recordingHistory)
      ? (normalizedExisting.metadata.recordingHistory as Array<Record<string, unknown>>)
      : [];

  const history = [...existingHistory];

  if (previousRecordingPath && (!recordingPath || previousRecordingPath !== recordingPath)) {
    const alreadyCaptured = history.some(
      entry =>
        entry &&
        typeof entry === 'object' &&
        typeof (entry as Record<string, unknown>).recordingPath === 'string' &&
        (entry as Record<string, unknown>).recordingPath === previousRecordingPath
    );
    if (!alreadyCaptured) {
      history.unshift({
        recordingPath: previousRecordingPath,
        thumbnailPath: previousThumbnailPath ?? null,
        updatedAt: previousUpdatedAt ?? now,
      });
    }
  }

  const filteredHistory = history.filter(
    entry =>
      entry &&
      typeof entry === 'object' &&
      typeof (entry as Record<string, unknown>).recordingPath === 'string' &&
      ((entry as Record<string, unknown>).recordingPath as string).trim().length > 0
  );

  if (filteredHistory.length > 0) {
    metadata.recordingHistory = filteredHistory;
  } else if (metadata.recordingHistory) {
    delete metadata.recordingHistory;
  }

  metadata.recordingUpdatedAt = now;

  const baseUpdate = {
    streamType,
    title,
    toolName: toolName ?? title,
    updatedAt: now,
    interaction: null as null,
  };

  if (recordingPath) {
    const media: SnapshotMedia = {
      kind: 'video',
      path: recordingPath,
      mimeType: inferVideoMimeTypeFromPath(recordingPath),
      label: title,
      metadata: Object.keys(metadata).length > 0 ? metadata : null,
    };

    return {
      kind: 'recording',
      update: {
        ...baseUpdate,
        status: 'completed',
        media,
      },
    };
  }

  if (normalizedExisting && normalizedExisting.kind !== 'text') {
    const mergedMetadata = cloneMediaMetadata(normalizedExisting.metadata, metadata);
    const media: SnapshotMedia = {
      kind: normalizedExisting.kind,
      path: normalizedExisting.path,
      mimeType: normalizedExisting.mimeType,
      label: normalizedExisting.label ?? title,
      metadata: mergedMetadata,
    };

    return {
      kind: normalizedExisting.kind === 'video' ? 'recording' : 'image',
      update: {
        ...baseUpdate,
        status: normalizedStatus,
        media,
      },
    };
  }

  if (normalizedExisting && normalizedExisting.kind === 'text') {
    const mergedMetadata = cloneMediaMetadata(normalizedExisting.metadata, metadata);
    const media: SnapshotMedia = {
      kind: 'text',
      text: normalizedExisting.text,
      label: normalizedExisting.label ?? title,
      format: normalizedExisting.format,
      metadata: mergedMetadata,
    };

    return {
      kind: 'text',
      update: {
        ...baseUpdate,
        status: normalizedStatus,
        media,
      },
    };
  }

  const fallbackMetadata = Object.keys(metadata).length > 0 ? metadata : null;
  const media: SnapshotMedia = {
    kind: 'text',
    text: buildFallbackText(statusMessage, reason),
    label: title,
    format: 'plain',
    metadata: fallbackMetadata,
  };

  return {
    kind: 'text',
    update: {
      ...baseUpdate,
      status: normalizedStatus,
      media,
    },
  };
};
