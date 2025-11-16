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
      ? recordingInfo.recordingPath.trim()
      : null;
  const thumbnailPath =
    typeof recordingInfo?.thumbnailPath === 'string' &&
    recordingInfo.thumbnailPath.trim().length > 0
      ? recordingInfo.thumbnailPath.trim()
      : null;

  const metadataAdditions: Record<string, unknown> = {};
  if (typeof turnIndex === 'number') {
    metadataAdditions.turnIndex = turnIndex;
    metadataAdditions.turnLabel = `Turn ${turnIndex + 1}`;
  }
  if (typeof recordingDurationMs === 'number') {
    metadataAdditions.recordingDurationMs = recordingDurationMs;
  }
  if (typeof metadataAdditions.streamLabel !== 'string') {
    metadataAdditions.streamLabel = title;
  }

  let media = normalizedExisting;

  // If existing media is visual (image/video), preserve it even without recordingPath
  const hasVisualExisting = media && (media.kind === 'image' || media.kind === 'video');

  if (!hasVisualExisting && recordingPath) {
    // Create new media from recordingPath
    if (isVideoRecordingPath(recordingPath)) {
      media = {
        kind: 'video',
        path: recordingPath,
        mimeType: inferVideoMimeTypeFromPath(recordingPath),
        label: title,
        metadata: null,
      };
    } else if (isImageRecordingPath(recordingPath)) {
      media = {
        kind: 'image',
        path: recordingPath,
        mimeType: inferImageMimeTypeFromPath(recordingPath),
        label: title,
        metadata: null,
      };
    }
  }

  // Only fall back to text if no media AND streamType is not visual
  if (!media) {
    const isVisualStreamType =
      streamType === 'browser' || streamType === 'desktop' || streamType === 'app';

    if (isVisualStreamType) {
      // For visual stream types, create empty image placeholder instead of text
      // This preserves the media type and prevents regression
      media = {
        kind: 'image',
        path: '',
        mimeType: 'image/jpeg',
        label: title,
        metadata: null,
      };
    } else {
      // For non-visual streams (terminal, file, etc.), text is appropriate
      media = {
        kind: 'text',
        text: buildFallbackText(statusMessage),
        label: title,
        format: 'plain',
        metadata: null,
      };
    }
  }

  console.log('🔍 [buildReplaySnapshot] Before merging metadata:', {
    mediaMetadata: media.metadata,
    metadataAdditions,
    hasTerminalBacklogPath: Boolean(media.metadata && (media.metadata as any).terminalBacklogPath),
  });

  const mergedMetadata = cloneMediaMetadata(media.metadata, {
    ...metadataAdditions,
    ...(recordingPath ? { recordingPath, recordingUpdatedAt: now } : {}),
    ...(thumbnailPath ? { thumbnailPath } : {}),
  });

  console.log('🔍 [buildReplaySnapshot] After merging metadata:', {
    mergedMetadata,
    hasTerminalBacklogPath: Boolean(mergedMetadata && (mergedMetadata as any).terminalBacklogPath),
  });

  const enrichedMedia: SnapshotMedia = {
    ...media,
    metadata: mergedMetadata,
  };

  const recording: SnapshotRecordingInfo | null = recordingPath
    ? {
        current: {
          src: recordingPath,
          thumbnail: thumbnailPath ?? null,
          updatedAt: now,
          durationMs: typeof recordingDurationMs === 'number' ? recordingDurationMs : undefined,
          turnIndex: typeof turnIndex === 'number' ? turnIndex : undefined,
        },
      }
    : null;

  const baseUpdate = {
    streamType,
    title,
    updatedAt: now,
    interaction: null as null,
  };

  const kind =
    enrichedMedia.kind === 'video'
      ? 'recording'
      : enrichedMedia.kind === 'image'
        ? 'image'
        : 'text';

  return {
    kind,
    update: {
      ...baseUpdate,
      status: normalizedStatus,
      media: enrichedMedia,
      recording: recording ?? undefined,
    },
  };
};
