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
    const src = media.src ? resolveSessionAssetSrc([media.src]) ?? media.src : media.src ?? '';
    return {
      kind: 'image',
      src,
      mimeType: media.mimeType ?? 'image/png',
      label: media.label ?? undefined,
      metadata: media.metadata ?? null,
    };
  }

  if (media.kind === 'video') {
    const src = media.src ? resolveSessionAssetSrc([media.src]) ?? media.src : media.src ?? '';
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
  status?: LiveStreamEntry['status']
): SessionScreenCard['status'] => {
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
  if (entry.streamId.includes(':tool:') && entry.streamType !== 'terminal') {
    return null;
  }

  const allowedStreamTypes = new Set<LiveStreamEntry['streamType']>([
    'browser',
    'desktop',
    'terminal',
    'annotation',
  ]);
  if (!allowedStreamTypes.has(entry.streamType)) {
    return null;
  }

  if (entry.streamType === 'browser') {
    const metadata =
      entry.media && typeof entry.media === 'object' && 'metadata' in entry.media
        ? ((entry.media as { metadata?: Record<string, unknown> | null }).metadata ?? null)
        : null;
    if (
      entry.streamId.includes(':browser_console') ||
      (metadata &&
        typeof metadata === 'object' &&
        (metadata as Record<string, unknown>).streamSubtype === 'browser_console')
    ) {
      return null;
    }
  }

  const media = mapMedia(entry.media);
  const timestamp = new Date(entry.updatedAt ?? Date.now());

  return {
    id: entry.streamId,
    streamId: entry.streamId,
    title: entry.title || entry.toolName || 'Live Stream',
    kind:
      entry.streamType === 'browser'
        ? 'browser'
        : entry.streamType === 'terminal'
          ? 'terminal'
          : entry.streamType === 'desktop'
            ? 'desktop'
            : entry.streamType === 'annotation'
              ? 'annotation'
              : 'other',
    status: statusToScreenStatus(entry.status),
    timestamp,
    description: entry.toolName ?? undefined,
    media,
    isLive: entry.status === 'running',
    lastUpdatedAt: entry.updatedAt ?? undefined,
    interaction: (entry.interaction ?? null) as StreamInteractionDefinition | null,
  };
};
