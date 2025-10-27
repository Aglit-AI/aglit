import {
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';

import type { SessionScreenCard } from '../../ToolActivityPanel';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import { mapLiveStreamEntryToScreenCard } from '../session-dialog/streamUtils';
import {
  LiveStreamDock,
  type LiveStreamDockPlacement,
} from './LiveStreamDock';
import { SessionViewerLiveStreamWindow } from './SessionViewerLiveStreamWindow';

type CompactVariant = 'regular' | 'short';

interface GlobalLiveStreamDockProps {
  placement?: LiveStreamDockPlacement;
  className?: string;
  stickyClassName?: string;
  compactVariant?: CompactVariant;
  maxStreams?: number;
}

const DEFAULT_MAX_STREAMS = 4;

export function GlobalLiveStreamDock({
  placement = 'top',
  className,
  stickyClassName,
  compactVariant = 'short',
  maxStreams = DEFAULT_MAX_STREAMS,
}: GlobalLiveStreamDockProps) {
  const liveStreamsBySession = useSessionStreamingStore(state => state.liveStreams);
  const [activeStreamCard, setActiveStreamCard] = useState<SessionScreenCard | null>(null);
  const [isCompactViewport, setIsCompactViewport] = useState(() => {
    if (typeof window === 'undefined') {
      return false;
    }
    return window.innerWidth <= 1024;
  });

  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }

    const handleResize = () => {
      setIsCompactViewport(window.innerWidth <= 1024);
    };

    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const allLiveEntries = useMemo(() => {
    const entries = Object.values(liveStreamsBySession).flatMap(sessionMap =>
      Object.values(sessionMap || {})
    );
    return entries.sort((a, b) => {
      const aTime = typeof a.updatedAt === 'number' ? a.updatedAt : 0;
      const bTime = typeof b.updatedAt === 'number' ? b.updatedAt : 0;
      return bTime - aTime;
    });
  }, [liveStreamsBySession]);

  const streamCards = useMemo(() => {
    const seen = new Set<string>();
    const cards: SessionScreenCard[] = [];

    for (const entry of allLiveEntries) {
      const card = mapLiveStreamEntryToScreenCard(entry);
      if (!card) {
        continue;
      }
      const streamKey = card.streamId ?? card.id;
      if (!streamKey || seen.has(streamKey)) {
        continue;
      }
      seen.add(streamKey);
      cards.push(card);
      if (cards.length >= maxStreams) {
        break;
      }
    }

    return cards;
  }, [allLiveEntries, maxStreams]);

  const activeStreamId = useMemo(() => {
    if (!activeStreamCard) {
      return null;
    }
    return activeStreamCard.streamId ?? activeStreamCard.id ?? null;
  }, [activeStreamCard]);

  const visibleStreamCards = useMemo(() => {
    if (!activeStreamId) {
      return streamCards;
    }
    return streamCards.filter(card => {
      const candidateId = card.streamId ?? card.id;
      return !candidateId || candidateId !== activeStreamId;
    });
  }, [activeStreamId, streamCards]);

  useEffect(() => {
    if (!activeStreamCard) {
      return;
    }
    const nextCard = streamCards.find(card => {
      const candidateId = card.streamId ?? card.id;
      const currentId = activeStreamCard.streamId ?? activeStreamCard.id;
      return candidateId && currentId && candidateId === currentId;
    });
    if (!nextCard) {
      setActiveStreamCard(null);
      return;
    }
    if (nextCard !== activeStreamCard) {
      setActiveStreamCard(nextCard);
    }
  }, [activeStreamCard, streamCards]);

  const handleOpenStream = useCallback((card: SessionScreenCard) => {
    setActiveStreamCard(card);
  }, []);

  const handleCloseStream = useCallback(() => {
    setActiveStreamCard(null);
  }, []);

  const handleReturnToMiniStream = useCallback((streamId: string) => {
    setActiveStreamCard(prev => {
      if (!prev) {
        return prev;
      }
      const prevId = prev.streamId ?? prev.id;
      return prevId && prevId === streamId ? null : prev;
    });
  }, []);

  const formatRelativeStreamTime = useCallback((value: number | Date) => {
    const date = typeof value === 'number' ? new Date(value) : value;
    if (Number.isNaN(date.getTime())) {
      return '';
    }
    const diffMs = Date.now() - date.getTime();
    if (diffMs < 45_000) {
      return 'just now';
    }
    if (diffMs < 3_600_000) {
      const minutes = Math.round(diffMs / 60_000);
      return `${minutes}m ago`;
    }
    if (diffMs < 86_400_000) {
      const hours = Math.round(diffMs / 3_600_000);
      return `${hours}h ago`;
    }
    const days = Math.round(diffMs / 86_400_000);
    return `${days}d ago`;
  }, []);

  if (streamCards.length === 0) {
    return null;
  }

  return (
    <>
      <LiveStreamDock
        streams={visibleStreamCards}
        placement={placement}
        compactVariant={compactVariant}
        onOpenStream={handleOpenStream}
        onMinimizeStream={handleReturnToMiniStream}
        onCloseStream={handleReturnToMiniStream}
        className={className}
        stickyClassName={stickyClassName}
      />
      {activeStreamCard ? (
        <SessionViewerLiveStreamWindow
          stream={activeStreamCard}
          onDismiss={handleCloseStream}
          onMinimize={handleReturnToMiniStream}
          onClose={handleCloseStream}
          formatRelativeTime={formatRelativeStreamTime}
          mode={isCompactViewport ? 'modal' : 'floating'}
        />
      ) : null}
    </>
  );
}
