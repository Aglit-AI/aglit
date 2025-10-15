import { useCallback, useMemo } from 'react';

import type { SessionScreenCard, SessionScreenMedia } from '../../ToolActivityPanel';
import type { LiveStreamEntry } from '../../../stores/sessionStreamingStore';
import { SessionLiveStreamPreview } from '../live-stream/SessionLiveStreamPreview';

type SessionDialogLiveStreamsPanelProps = {
  liveStreams: LiveStreamEntry[];
  variant?: 'sidebar' | 'inline' | 'overlay';
  onOpenStream?: (card: SessionScreenCard) => void;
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
    };
  }

  if (media.kind === 'image') {
    return {
      kind: 'image',
      src: media.src ?? undefined,
      mimeType: media.mimeType ?? 'image/png',
      label: media.label ?? undefined,
    };
  }

  if (media.kind === 'video') {
    return {
      kind: 'video',
      src: media.src ?? undefined,
      mimeType: media.mimeType ?? 'video/mp4',
      label: media.label ?? undefined,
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
): SessionScreenCard => {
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
          : 'other',
    status: statusToScreenStatus(entry.status),
    timestamp,
    description: entry.toolName ?? undefined,
    media,
    isLive: entry.status === 'running',
    lastUpdatedAt: entry.updatedAt ?? undefined,
  };
};

export function SessionDialogLiveStreamsPanel({
  liveStreams,
  variant = 'sidebar',
  onOpenStream,
}: SessionDialogLiveStreamsPanelProps) {
  const cards = useMemo(() => liveStreams.map(mapLiveStreamEntryToScreenCard), [liveStreams]);

  const handleOpen = useCallback(
    (card: SessionScreenCard) => {
      onOpenStream?.(card);
    },
    [onOpenStream]
  );

  if (cards.length === 0) {
    return null;
  }

  if (variant === 'sidebar') {
    return (
      <aside className="flex w-full flex-col gap-3">
        {cards.map(card => (
          <div key={card.id} className="w-full">
            <SessionLiveStreamPreview
              stream={card}
              onOpen={onOpenStream ? () => handleOpen(card) : undefined}
            />
          </div>
        ))}
      </aside>
    );
  }

  if (variant === 'overlay') {
    return (
      <div className="pointer-events-none flex w-[232px] flex-col gap-3">
        {cards.map(card => (
          <div key={card.id} className="pointer-events-auto">
            <SessionLiveStreamPreview
              stream={card}
              onOpen={onOpenStream ? () => handleOpen(card) : undefined}
            />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="flex gap-3 overflow-x-auto pb-2 pr-2 [-webkit-overflow-scrolling:touch] transition-all duration-300 ease-out">
      {cards.map(card => (
        <div key={card.id} className="relative min-w-[220px] sm:min-w-[260px]">
          <SessionLiveStreamPreview
            stream={card}
            onOpen={onOpenStream ? () => handleOpen(card) : undefined}
          />
        </div>
      ))}
    </div>
  );
}
