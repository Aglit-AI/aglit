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
    const src = media.path ? (resolveSessionAssetSrc([media.path]) ?? media.path) : (media.path ?? '');
    return {
      kind: 'image',
      src,
      mimeType: media.mimeType ?? 'image/png',
      label: media.label ?? undefined,
      metadata: media.metadata ?? null,
    };
  }

  if (media.kind === 'video') {
    const src = media.path ? (resolveSessionAssetSrc([media.path]) ?? media.path) : (media.path ?? '');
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

const statusToScreenStatus = (status?: LiveStreamEntry['status']): SessionScreenCard['status'] => {
  switch (status) {
    case 'running':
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
  'asset',
  'annotation',
]);

const DEFAULT_TITLE_BY_TYPE: Record<LiveStreamEntry['streamType'], string> = {
  browser: 'Browser',
  app: 'App',
  desktop: 'Desktop',
  terminal: 'Terminal',
  annotation: 'Annotation',
  asset: 'Asset',
  tool: 'Tool',
  delegate: 'Delegate',
  agent: 'Agent',
  system: 'System',
  other: 'Other',
};

export const mapLiveStreamEntryToScreenCard = (
  entry: LiveStreamEntry
): SessionScreenCard | null => {
  if (!entry.streamId) {
    return null;
  }

  const entryWithRecording = entry as LiveStreamEntryWithRecording;
  const recordingInfo = entryWithRecording.recording ?? null;

  if (
    entry.streamId.includes(':tool:') &&
    entry.streamType !== 'terminal' &&
    entry.streamType !== 'annotation'
  ) {
    return null;
  }

  if (!ALLOWED_STREAM_TYPES.has(entry.streamType)) {
    return null;
  }

  const mediaKind =
    entry.media && typeof entry.media === 'object' && 'kind' in entry.media
      ? ((entry.media as { kind?: string }).kind ?? undefined)
      : undefined;

  const currentRecording = recordingInfo?.current ?? null;
  const recordingHistory: LiveStreamRecordingAsset[] =
    recordingInfo?.history?.filter(
      (asset): asset is LiveStreamRecordingAsset =>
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
    const hasMetadataStatusMessage =
      entry.media?.kind === 'text' &&
      typeof entry.media.metadata === 'object' &&
      entry.media.metadata !== null &&
      typeof (entry.media.metadata as Record<string, unknown>).statusMessage === 'string' &&
      ((entry.media.metadata as Record<string, unknown>).statusMessage as string).trim().length > 0;

    if (!hasNonTextMedia && !hasRecordingAsset && !hasTextContent && !hasMetadataStatusMessage) {
      return null;
    }
  }

  const media = mapMedia(entry.media);
  const mediaMetadata =
    entry.media && typeof entry.media === 'object' && 'metadata' in entry.media
      ? ((entry.media as { metadata?: Record<string, unknown> | null }).metadata ?? null)
      : null;
  const createdAt =
    typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt)
      ? entry.createdAt
      : entry.updatedAt ?? Date.now();
  const timestamp = new Date(createdAt);
  const statusMessage =
    mediaMetadata && typeof mediaMetadata === 'object' && mediaMetadata !== null
      ? typeof (mediaMetadata as Record<string, unknown>).statusMessage === 'string'
        ? ((mediaMetadata as Record<string, unknown>).statusMessage as string)
        : null
      : null;

  const fallbackThumbnailFromMedia =
    entry.media?.kind === 'video' && entry.media?.metadata?.thumbnailPath
      ? (entry.media.metadata.thumbnailPath as string)
      : undefined;

  const resolvedRecordingSrc =
    currentRecording?.src && currentRecording.src.trim().length > 0
      ? currentRecording.src
      : entry.recordingPath ?? undefined;

  const resolvedThumbnailSrc =
    currentRecording?.thumbnail && currentRecording.thumbnail.trim().length > 0
      ? currentRecording.thumbnail
      : fallbackThumbnailFromMedia ?? entry.thumbnailPath ?? undefined;

  const baseTitle = DEFAULT_TITLE_BY_TYPE[entry.streamType] ?? 'Session';
  const rawTitle = typeof entry.title === 'string' ? entry.title.trim() : '';
  const looksLikeInternalToolName = rawTitle.length > 0 && /^1p_[a-z0-9_-]+$/i.test(rawTitle);
  const effectiveTitle = looksLikeInternalToolName ? baseTitle : rawTitle || baseTitle;

  return {
    id: entry.streamId,
    streamId: entry.streamId,
    sessionId: entry.sessionId,
    title: effectiveTitle,
    kind:
      entry.streamType === 'browser'
        ? 'browser'
        : entry.streamType === 'terminal'
          ? 'terminal'
          : entry.streamType === 'desktop'
            ? 'desktop'
            : entry.streamType === 'app'
              ? 'app'
              : entry.streamType === 'annotation'
                ? 'annotation'
                : entry.streamType === 'asset'
                  ? 'asset'
                  : 'other',
    status: statusToScreenStatus(entry.status),
    timestamp,
    ...(statusMessage && entry.status !== 'running' ? { description: statusMessage } : {}),
    media,
    isLive: entry.status === 'running',
    lastUpdatedAt: entry.updatedAt ?? undefined,
    interaction: (entry.interaction ?? null) as StreamInteractionDefinition | null,
    recordingPath: resolvedRecordingSrc,
    thumbnailPath: resolvedThumbnailSrc,
    recording: entryWithRecording.recording ?? undefined,
  };
};
