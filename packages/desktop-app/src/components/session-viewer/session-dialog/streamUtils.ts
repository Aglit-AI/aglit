import { resolveSessionAssetSrc } from '../../../utils/sessionAssetUtils';
import type { LiveStreamEntry } from '../../../stores/sessionStreamingStore';
import type { SessionScreenCard, SessionScreenMedia } from '../../ToolActivityPanel';
import type { StreamInteractionDefinition } from '../../../types/streamInteractionTypes';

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
    const src = media.src ? (resolveSessionAssetSrc([media.src]) ?? media.src) : (media.src ?? '');
    return {
      kind: 'image',
      src,
      mimeType: media.mimeType ?? 'image/png',
      label: media.label ?? undefined,
      metadata: media.metadata ?? null,
    };
  }

  if (media.kind === 'video') {
    const src = media.src ? (resolveSessionAssetSrc([media.src]) ?? media.src) : (media.src ?? '');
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

export const mapLiveStreamEntryToScreenCard = (
  entry: LiveStreamEntry
): SessionScreenCard | null => {
  if (!entry.streamId) {
    return null;
  }
  if (
    entry.streamId.includes(':tool:') &&
    entry.streamType !== 'terminal' &&
    entry.streamType !== 'annotation'
  ) {
    return null;
  }

  const allowedStreamTypes = new Set<LiveStreamEntry['streamType']>([
    'browser',
    'app',
    'desktop',
    'terminal',
    'annotation',
  ]);
  if (!allowedStreamTypes.has(entry.streamType)) {
    return null;
  }

  const media = mapMedia(entry.media);
  const mediaMetadata =
    entry.media && typeof entry.media === 'object' && 'metadata' in entry.media
      ? ((entry.media as { metadata?: Record<string, unknown> | null }).metadata ?? null)
      : null;
  const timestamp = new Date(entry.updatedAt ?? Date.now());
  const statusMessage =
    mediaMetadata && typeof mediaMetadata === 'object' && mediaMetadata !== null
      ? typeof (mediaMetadata as Record<string, unknown>).statusMessage === 'string'
        ? ((mediaMetadata as Record<string, unknown>).statusMessage as string)
        : null
      : null;

  // Extract thumbnail path from media metadata if available
  const thumbnailPath =
    entry.media?.kind === 'video' && entry.media?.metadata?.thumbnailPath
      ? (entry.media.metadata.thumbnailPath as string)
      : undefined;

  const defaultTitleByType: Record<LiveStreamEntry['streamType'], string> = {
    browser: 'Browser',
    app: 'App',
    desktop: 'Desktop',
    terminal: 'Terminal',
    annotation: 'Annotation',
    tool: 'Tool',
    delegate: 'Delegate',
    agent: 'Agent',
    system: 'System',
    other: 'Other',
  };

  const baseTitle = defaultTitleByType[entry.streamType] ?? 'Session';
  const rawTitle = typeof entry.title === 'string' ? entry.title.trim() : '';
  const looksLikeInternalToolName =
    rawTitle.length > 0 && /^1p_[a-z0-9_-]+$/i.test(rawTitle);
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
      : entry.streamType === 'desktop' || entry.streamType === 'app'
            ? 'desktop'
            : entry.streamType === 'annotation'
              ? 'annotation'
              : entry.streamType === 'tool'
                ? 'other'
                : 'other',
    status: statusToScreenStatus(entry.status),
    timestamp,
    ...(statusMessage && entry.status !== 'running' ? { description: statusMessage } : {}),
    media,
    isLive: entry.status === 'running',
    lastUpdatedAt: entry.updatedAt ?? undefined,
    interaction: (entry.interaction ?? null) as StreamInteractionDefinition | null,
    recordingPath: entry.recordingPath ?? undefined,
    thumbnailPath,
  };
};
