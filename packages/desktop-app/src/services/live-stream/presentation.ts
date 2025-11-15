import { resolveSessionAssetSrc } from '../../utils/sessionAssetUtils';
import type { LiveStreamEntry } from '../../stores/sessionStreamingStore';
import type { SessionScreenCard, SessionScreenMedia } from '../../components/ToolActivityPanel';
import type { StreamInteractionDefinition } from '../../types/streamInteractionTypes';

type LiveStreamRecordingAsset = {
  src: string;
  thumbnail?: string | null;
  updatedAt?: number;
  durationMs?: number;
};

type LiveStreamRecordingInfo = {
  current?: LiveStreamRecordingAsset | null;
  history?: LiveStreamRecordingAsset[];
  pending?: boolean;
};

type LiveStreamEntryWithRecording = LiveStreamEntry & {
  recording?: LiveStreamRecordingInfo | null;
};

const mapMedia = (media: LiveStreamEntry['media']): SessionScreenMedia | undefined => {
  if (!media) {
    return undefined;
  }

  if (media.kind === 'text') {
    return {
      kind: 'text',
      text: media.text ?? '',
      label: media.label ?? undefined,
      format: media.format,
      metadata: media.metadata ?? null,
    };
  }

  if (media.kind === 'image') {
    const src = media.path
      ? (resolveSessionAssetSrc([media.path]) ?? media.path)
      : (media.path ?? '');
    return {
      kind: 'image',
      src,
      mimeType: media.mimeType ?? 'image/png',
      label: media.label ?? undefined,
      metadata: media.metadata ?? null,
    };
  }

  if (media.kind === 'video') {
    const src = media.path
      ? (resolveSessionAssetSrc([media.path]) ?? media.path)
      : (media.path ?? '');
    return {
      kind: 'video',
      src,
      mimeType: media.mimeType ?? 'video/mp4',
      label: media.label ?? undefined,
      metadata: media.metadata ?? null,
    };
  }

  return undefined;
};

const statusToScreenStatus = (
  status?: LiveStreamEntry['status'] | string
): SessionScreenCard['status'] => {
  const normalized = typeof status === 'string' ? status.toLowerCase() : status;
  switch (normalized) {
    case 'running':
    case 'pending':
    case 'queued':
    case 'starting':
      return 'running';
    case 'error':
      return 'error';
    default:
      return 'done';
  }
};

const ALLOWED_STREAM_TYPES = new Set<LiveStreamEntry['streamType']>([
  'browser',
  'app',
  'desktop',
  'terminal',
  'file',
  'image',
  'video',
  'image_annotation',
]);

const SCREEN_CAPTURE_ERROR_PATTERNS = [
  'screenshot capture failed',
  'screen capture failed',
  'window capture failed',
  'failed to capture window',
  'failed to capture display',
  'thumbnail is empty',
  'could not create image from window',
  'could not create image from display',
];

const isCaptureFailureMessage = (value?: string | null): boolean => {
  if (!value || typeof value !== 'string') {
    return false;
  }
  const normalized = value.toLowerCase();
  return SCREEN_CAPTURE_ERROR_PATTERNS.some(pattern => normalized.includes(pattern));
};

const DEFAULT_TITLE_BY_TYPE: Record<LiveStreamEntry['streamType'], string> = {
  browser: 'Browser',
  app: 'App',
  desktop: 'Desktop',
  terminal: 'Terminal',
  image_annotation: 'Annotation',
  file: 'File',
  image: 'Image',
  video: 'Video',
  tool: 'Tool',
  delegate: 'Delegate',
  agent: 'Agent',
  system: 'System',
  other: 'Other',
};

const FILE_TITLE_MAX_SEGMENTS = 1;

const formatStreamTitle = (
  title: string,
  streamType: LiveStreamEntry['streamType'],
  metadata: Record<string, unknown> | null
): string => {
  if (streamType !== 'file') {
    return title;
  }
  const filePath = extractFilePathFromMetadata(metadata) ?? title;
  return shortenFileDisplayPath(filePath);
};

const extractFilePathFromMetadata = (metadata: Record<string, unknown> | null): string | null => {
  if (!metadata) {
    return null;
  }
  const rawFilePath = metadata['filePath'];
  if (typeof rawFilePath === 'string' && rawFilePath.trim().length > 0) {
    return rawFilePath;
  }
  const recordingPath = metadata['recordingPath'];
  if (typeof recordingPath === 'string' && recordingPath.trim().length > 0) {
    return recordingPath;
  }
  return null;
};

const shortenFileDisplayPath = (value: string): string => {
  if (!value) {
    return 'File';
  }
  const normalized = value.replace(/\\/g, '/');
  let segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0) {
    return normalized;
  }

  const sessionsIndex = segments.findIndex(segment => segment.toLowerCase() === 'sessions');
  if (sessionsIndex !== -1 && sessionsIndex + 2 < segments.length) {
    segments = segments.slice(sessionsIndex + 2);
  }

  if (segments.length === 0) {
    return '…';
  }

  const tail = segments.slice(-FILE_TITLE_MAX_SEGMENTS);
  return tail.length === 1 ? `…/${tail[0]}` : `…/${tail.join('/')}`;
};

export const mapLiveStreamEntryToScreenCard = (
  entry: LiveStreamEntry
): SessionScreenCard | null => {
  if (!entry.streamId) {
    console.log('[LiveStreamPresentation] Skipping stream with no streamId', entry);
    return null;
  }

  const entryWithRecording = entry as LiveStreamEntryWithRecording;
  const recordingInfo = entryWithRecording.recording ?? null;

  if (
    entry.streamId.includes(':tool:') &&
    entry.streamType !== 'terminal' &&
    entry.streamType !== 'image_annotation'
  ) {
    console.log('[LiveStreamPresentation] Skipping tool stream', {
      streamId: entry.streamId,
      streamType: entry.streamType,
    });
    return null;
  }

  if (!ALLOWED_STREAM_TYPES.has(entry.streamType)) {
    console.log('[LiveStreamPresentation] Skipping disallowed stream type', {
      streamId: entry.streamId,
      streamType: entry.streamType,
    });
    return null;
  }

  const mediaKind =
    entry.media && typeof entry.media === 'object' && 'kind' in entry.media
      ? ((entry.media as { kind?: string }).kind ?? undefined)
      : undefined;

  const currentRecording = recordingInfo?.current ?? null;
  const recordingHistory: LiveStreamRecordingAsset[] =
    recordingInfo?.history?.filter((asset): asset is LiveStreamRecordingAsset =>
      Boolean(asset && typeof asset.src === 'string' && asset.src.trim().length > 0)
    ) ?? [];
  const hasRecordingAsset = Boolean(
    (currentRecording && currentRecording.src && currentRecording.src.trim().length > 0) ||
      recordingHistory.some(asset => asset.src && asset.src.trim().length > 0) ||
      (entry.recordingPath && entry.recordingPath.trim().length > 0)
  );

  const isBrowserLikeStream =
    entry.streamType === 'browser' || entry.streamType === 'desktop' || entry.streamType === 'app';

  if (isBrowserLikeStream && entry.status !== 'running') {
    const hasNonTextMedia = Boolean(entry.media && mediaKind && mediaKind !== 'text');
    const hasTextContent =
      entry.media?.kind === 'text' &&
      typeof entry.media.text === 'string' &&
      entry.media.text.trim().length > 0;
    const metadataStatusMessage =
      entry.media?.kind === 'text' &&
      typeof entry.media.metadata === 'object' &&
      entry.media.metadata !== null &&
      typeof (entry.media.metadata as Record<string, unknown>).statusMessage === 'string'
        ? ((entry.media.metadata as Record<string, unknown>).statusMessage as string)
        : null;
    const hasMetadataStatusMessage = Boolean(
      metadataStatusMessage &&
        metadataStatusMessage.trim().length > 0 &&
        !isCaptureFailureMessage(metadataStatusMessage)
    );

    // Filter out error-only streams (e.g., "Screenshot capture failed")
    const mediaText =
      entry.media?.kind === 'text' && typeof entry.media.text === 'string'
        ? entry.media.text
        : null;
    const isErrorStream = Boolean(
      (mediaText && isCaptureFailureMessage(mediaText)) ||
        (metadataStatusMessage && isCaptureFailureMessage(metadataStatusMessage))
    );

    if (!hasNonTextMedia && !hasRecordingAsset && !hasTextContent && !hasMetadataStatusMessage) {
      return null;
    }

    if (isErrorStream && !hasNonTextMedia && !hasRecordingAsset) {
      const errorText = entry.media?.kind === 'text' ? entry.media.text : '';
      console.log('[LiveStreamPresentation] Skipping error-only stream', {
        streamId: entry.streamId,
        errorText,
      });
      return null;
    }
  }

  const media = mapMedia(entry.media);
  const mediaMetadata =
    entry.media && typeof entry.media === 'object' && 'metadata' in entry.media
      ? ((entry.media as { metadata?: Record<string, unknown> | null }).metadata ?? null)
      : null;
  const mediaMetadataRecord =
    mediaMetadata && typeof mediaMetadata === 'object'
      ? (mediaMetadata as Record<string, unknown>)
      : null;
  let effectiveMedia = media;
  let effectiveMediaMetadataRecord = mediaMetadataRecord;
  const createdAt =
    typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt)
      ? entry.createdAt
      : (entry.updatedAt ?? Date.now());
  const timestamp = new Date(createdAt);
  const rawStatusMessage =
    effectiveMediaMetadataRecord && typeof effectiveMediaMetadataRecord.statusMessage === 'string'
      ? (effectiveMediaMetadataRecord.statusMessage as string)
      : null;
  const statusMessage =
    rawStatusMessage && !isCaptureFailureMessage(rawStatusMessage) ? rawStatusMessage : null;

  const fallbackThumbnailFromMedia =
    entry.media?.kind === 'video' && entry.media?.metadata?.thumbnailPath
      ? (entry.media.metadata.thumbnailPath as string)
      : undefined;

  const resolvedRecordingSrc =
    currentRecording?.src && currentRecording.src.trim().length > 0
      ? currentRecording.src
      : (entry.recordingPath ?? undefined);

  const resolvedThumbnailSrc =
    currentRecording?.thumbnail && currentRecording.thumbnail.trim().length > 0
      ? currentRecording.thumbnail
      : (fallbackThumbnailFromMedia ?? entry.thumbnailPath ?? undefined);

  const baseTitle = DEFAULT_TITLE_BY_TYPE[entry.streamType] ?? 'Session';
  const rawTitle = typeof entry.title === 'string' ? entry.title.trim() : '';
  const metadataStreamLabel =
    effectiveMediaMetadataRecord && typeof effectiveMediaMetadataRecord.streamLabel === 'string'
      ? effectiveMediaMetadataRecord.streamLabel.trim()
      : '';
  const effectiveTitle = rawTitle || metadataStreamLabel || baseTitle;
  const hasCustomTitle = Boolean(rawTitle || metadataStreamLabel);
  const formattedTitle = formatStreamTitle(
    effectiveTitle,
    entry.streamType,
    effectiveMediaMetadataRecord
  );

  const terminalTurnLabel =
    entry.streamType === 'terminal' && effectiveMediaMetadataRecord && !hasCustomTitle
      ? (() => {
          const rawTurnLabel = effectiveMediaMetadataRecord.turnLabel;
          return typeof rawTurnLabel === 'string' && rawTurnLabel.trim().length > 0
            ? rawTurnLabel.trim()
            : null;
        })()
      : null;

  const resolvedTitle = terminalTurnLabel ?? formattedTitle;

  if ((!effectiveMedia || effectiveMedia.kind === 'text') && resolvedThumbnailSrc) {
    const resolvedPreviewSrc =
      resolveSessionAssetSrc([resolvedThumbnailSrc]) ?? resolvedThumbnailSrc;
    const fallbackMetadata: Record<string, unknown> = {
      ...(effectiveMediaMetadataRecord ?? {}),
      fallbackPreview: true,
      thumbnailSource: resolvedThumbnailSrc,
    };

    effectiveMedia = {
      kind: 'image',
      src: resolvedPreviewSrc,
      mimeType: 'image/png',
      label: formattedTitle,
      metadata: fallbackMetadata,
    };

    effectiveMediaMetadataRecord = fallbackMetadata;
  }

  const screenStatus = statusToScreenStatus(entry.status);

  return {
    id: entry.streamId,
    streamId: entry.streamId,
    sessionId: entry.sessionId,
    title: resolvedTitle,
    kind:
      entry.streamType === 'browser'
        ? 'browser'
        : entry.streamType === 'terminal'
          ? 'terminal'
          : entry.streamType === 'desktop'
            ? 'desktop'
            : entry.streamType === 'app'
              ? 'app'
              : entry.streamType === 'image_annotation'
                ? 'image_annotation'
                : entry.streamType === 'file'
                  ? 'file'
                  : entry.streamType === 'image'
                    ? 'image'
                    : entry.streamType === 'video'
                      ? 'video'
                      : 'other',
    status: screenStatus,
    timestamp,
    ...(statusMessage ? { description: statusMessage } : {}),
    media: effectiveMedia,
    isLive: screenStatus === 'running',
    lastUpdatedAt: entry.updatedAt ?? undefined,
    interaction: (entry.interaction ?? null) as StreamInteractionDefinition | null,
    recordingPath: resolvedRecordingSrc,
    thumbnailPath: resolvedThumbnailSrc,
    recording: entryWithRecording.recording ?? undefined,
    fileHistory:
      Array.isArray(entry.fileHistory) && entry.fileHistory.length > 0
        ? entry.fileHistory
        : undefined,
    url: typeof entry.url === 'string' ? entry.url : undefined,
  };
};
