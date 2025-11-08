import path from 'path';

type StreamStatus = 'running' | 'ended' | 'error';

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
  streamType: 'browser' | 'app' | 'desktop' | 'terminal' | 'image_annotation' | 'other';
  title: string;
  /**
   * Status to use when we do not have a recording available.
   * Defaults to `ended`.
   */
  statusWithoutRecording?: StreamStatus;
  statusMessage?: string | null;
  recordingInfo?: { recordingPath?: string; thumbnailPath?: string } | null;
  existingMedia?: Record<string, unknown> | null;
  /**
   * Override timestamp for deterministic tests.
   */
  timestampMs?: number;
  recordingDurationMs?: number;
  turnIndex?: number;
}

export interface BuildReplaySnapshotResult {
  kind: 'recording' | 'image' | 'text';
  update: {
    streamType: BuildReplaySnapshotArgs['streamType'];
    title: string;
    status: StreamStatus;
    updatedAt: number;
    media: SnapshotMedia;
    interaction: null;
    recording?: SnapshotRecordingInfo | null;
  };
}

interface SnapshotRecordingAsset {
  src: string;
  thumbnail?: string | null;
  updatedAt?: number;
  durationMs?: number;
  turnIndex?: number;
}

interface SnapshotRecordingInfo {
  current?: SnapshotRecordingAsset | null;
  history?: SnapshotRecordingAsset[];
  pending?: boolean;
}

const NORMALIZED_STATUS: StreamStatus[] = ['running', 'ended', 'error'];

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
      label: typeof media.label === 'string' ? media.label : null,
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
      label: typeof media.label === 'string' ? media.label : null,
      format: typeof media.format === 'string' ? media.format : undefined,
      metadata:
        media.metadata && typeof media.metadata === 'object'
          ? (media.metadata as Record<string, unknown>)
          : null,
    };
  }

  return null;
};

const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv']);
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp']);

const normalizeRecordingAsset = (
  asset?: SnapshotRecordingAsset | null
): SnapshotRecordingAsset | null => {
  if (!asset || typeof asset.src !== 'string' || asset.src.trim().length === 0) {
    return null;
  }
  return {
    src: asset.src.trim(),
    thumbnail: asset.thumbnail ?? null,
    updatedAt: asset.updatedAt,
    durationMs: asset.durationMs,
    turnIndex: typeof asset.turnIndex === 'number' ? asset.turnIndex : undefined,
  };
};

const dedupeRecordingAssets = (
  assets: Array<SnapshotRecordingAsset | null | undefined>
): SnapshotRecordingAsset[] => {
  const seen = new Set<string>();
  const results: SnapshotRecordingAsset[] = [];
  for (const asset of assets) {
    const normalized = normalizeRecordingAsset(asset ?? null);
    if (!normalized) {
      continue;
    }
    if (seen.has(normalized.src)) {
      continue;
    }
    seen.add(normalized.src);
    results.push(normalized);
  }
  return results;
};

const buildFallbackText = (message?: string | null): string => {
  const parts = [];
  if (message) {
    parts.push(message);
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

const inferImageMimeTypeFromPath = (filePath?: string | null): string => {
  if (!filePath) {
    return 'image/png';
  }

  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    default:
      return 'image/png';
  }
};

const isVideoRecordingPath = (filePath?: string | null): boolean => {
  if (!filePath) {
    return false;
  }
  const ext = path.extname(filePath).toLowerCase();
  return VIDEO_EXTENSIONS.has(ext);
};

const isImageRecordingPath = (filePath?: string | null): boolean => {
  if (!filePath) {
    return false;
  }
  const ext = path.extname(filePath).toLowerCase();
  return IMAGE_EXTENSIONS.has(ext);
};

export const buildReplaySnapshot = (args: BuildReplaySnapshotArgs): BuildReplaySnapshotResult => {
  const {
    streamType,
    title,
    statusWithoutRecording,
    statusMessage,
    recordingInfo,
    existingMedia,
    timestampMs,
    recordingDurationMs,
    turnIndex,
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
  const recordingLooksVideo = isVideoRecordingPath(recordingPath);
  const recordingLooksImage = isImageRecordingPath(recordingPath);

  const metadata = cloneMediaMetadata(normalizedExisting?.metadata ?? null, null) ?? {};

  if (typeof recordingDurationMs === 'number') {
    metadata.recordingDurationMs = recordingDurationMs;
  }
  if (typeof turnIndex === 'number') {
    metadata.turnIndex = turnIndex;
    metadata.turnLabel = `Turn ${turnIndex + 1}`;
  }

  if (typeof metadata.streamLabel !== 'string' || metadata.streamLabel.trim().length === 0) {
    metadata.streamLabel = title;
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
  const previousTurnIndex =
    normalizedExisting &&
    normalizedExisting.metadata &&
    typeof normalizedExisting.metadata.turnIndex === 'number'
      ? (normalizedExisting.metadata.turnIndex as number)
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
        turnIndex: previousTurnIndex,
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

  const computedRecordingInfo = buildRecordingInfoFromMetadata(metadata, recordingPath, thumbnailPath, now);
  if (!computedRecordingInfo?.pending && 'recordingPending' in metadata) {
    delete metadata.recordingPending;
  }
  const normalizedRecordingInfo = normalizeRecordingInfoForPersist(computedRecordingInfo);

  const baseUpdate = {
    streamType,
    title,
    updatedAt: now,
    interaction: null as null,
  };

  if (recordingPath && recordingLooksVideo) {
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
        status: 'ended',
        media,
        recording: normalizedRecordingInfo ?? undefined,
      },
    };
  }

  if (recordingPath && recordingLooksImage) {
    const media: SnapshotMedia = {
      kind: 'image',
      path: recordingPath,
      mimeType: inferImageMimeTypeFromPath(recordingPath),
      label: title,
      metadata: Object.keys(metadata).length > 0 ? metadata : null,
    };

    return {
      kind: 'image',
      update: {
        ...baseUpdate,
        status: normalizedStatus,
        media,
        recording: normalizedRecordingInfo ?? undefined,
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
        recording: normalizedRecordingInfo ?? undefined,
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
        recording: normalizedRecordingInfo ?? undefined,
      },
    };
  }

  const fallbackMetadata = Object.keys(metadata).length > 0 ? metadata : null;
  const media: SnapshotMedia = {
    kind: 'text',
    text: buildFallbackText(statusMessage),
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
      recording: normalizedRecordingInfo ?? undefined,
    },
  };
};

const convertMetadataHistoryToAssets = (
  value: unknown,
  fallbackUpdatedAt: number
): SnapshotRecordingAsset[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const assets: SnapshotRecordingAsset[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const record = item as Record<string, unknown>;
    const pathValue =
      typeof record.recordingPath === 'string'
        ? (record.recordingPath as string)
        : typeof record.src === 'string'
          ? (record.src as string)
          : null;
    if (!pathValue || seen.has(pathValue)) {
      continue;
    }
    seen.add(pathValue);
    const asset: SnapshotRecordingAsset = {
      src: pathValue,
      thumbnail:
        typeof record.thumbnailPath === 'string'
          ? (record.thumbnailPath as string)
          : typeof record.thumbnail === 'string'
            ? (record.thumbnail as string)
            : null,
      updatedAt:
        typeof record.updatedAt === 'number' ? (record.updatedAt as number) : fallbackUpdatedAt,
    };
    if (typeof record.durationMs === 'number') {
      asset.durationMs = record.durationMs as number;
    } else if (typeof record.durationSeconds === 'number') {
      asset.durationMs = (record.durationSeconds as number) * 1000;
    }
    if (typeof record.turnIndex === 'number') {
      asset.turnIndex = record.turnIndex as number;
    }
    assets.push(asset);
  }
  return assets;
};

const buildRecordingInfoFromMetadata = (
  metadata: Record<string, unknown>,
  recordingPath: string | null,
  thumbnailPath: string | null,
  updatedAt: number
): SnapshotRecordingInfo | null => {
  const resolvedPath =
    typeof metadata.recordingPath === 'string'
      ? (metadata.recordingPath as string)
      : recordingPath;
  const resolvedThumbnail =
    typeof metadata.thumbnailPath === 'string'
      ? (metadata.thumbnailPath as string)
      : thumbnailPath ?? null;
  const resolvedUpdatedAt =
    typeof metadata.recordingUpdatedAt === 'number'
      ? (metadata.recordingUpdatedAt as number)
      : updatedAt;
  const resolvedDuration =
    typeof metadata.recordingDurationMs === 'number'
      ? (metadata.recordingDurationMs as number)
      : undefined;
  const resolvedTurnIndex =
    typeof metadata.turnIndex === 'number' ? (metadata.turnIndex as number) : undefined;

  const current =
    resolvedPath && resolvedPath.trim().length > 0
      ? {
          src: resolvedPath,
          thumbnail: resolvedThumbnail ?? null,
          updatedAt: resolvedUpdatedAt,
          durationMs: resolvedDuration,
          turnIndex: resolvedTurnIndex,
        }
      : null;

  const historyAssets = convertMetadataHistoryToAssets(metadata.recordingHistory, updatedAt).filter(
    asset => !current || asset.src !== current.src
  );

  const rawPending =
    metadata.recordingPending === true || metadata.recordingPending === 'true' ? true : undefined;
  const pending = rawPending && !current ? true : undefined;

  if (!current && historyAssets.length === 0 && pending === undefined) {
    return null;
  }

  return {
    current,
    history: historyAssets.length > 0 ? historyAssets : undefined,
    pending,
  };
};

const normalizeRecordingInfoForPersist = (
  info: SnapshotRecordingInfo | null | undefined
): SnapshotRecordingInfo | null => {
  if (!info) {
    return null;
  }
  const current = normalizeRecordingAsset(info.current ?? null);
  const history = dedupeRecordingAssets(info.history ?? []).filter(
    asset => !current || asset.src !== current.src
  );
  const pending = info.pending ? true : undefined;
  if (!current && history.length === 0 && pending === undefined) {
    return null;
  }
  return {
    current,
    history: history.length > 0 ? history : undefined,
    pending,
  };
};
