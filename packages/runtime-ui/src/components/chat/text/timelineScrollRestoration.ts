import { isTimelineNearBottom } from './timelineScrollPosition';

type TimelineScrollSnapshot = { scrollTop: number; followEnd: boolean };

// Only viewport coordinates are retained, never conversation content. Bound the
// cache so closing many chats cannot grow renderer memory indefinitely.
export const createTimelineScrollRestoration = (limit = 128) => {
  const snapshots = new Map<string, TimelineScrollSnapshot>();
  return {
    followsEnd(sessionId: string): boolean {
      return snapshots.get(sessionId)?.followEnd ?? true;
    },
    save(
      sessionId: string,
      scrollTop: number,
      scrollHeight: number,
      clientHeight: number,
      followEnd = isTimelineNearBottom(scrollHeight, scrollTop, clientHeight)
    ) {
      if (
        !sessionId ||
        clientHeight <= 0 ||
        ![scrollTop, scrollHeight, clientHeight].every(Number.isFinite)
      )
        return;
      snapshots.delete(sessionId);
      snapshots.set(sessionId, {
        scrollTop: Math.max(0, scrollTop),
        // Delayed task cards can move the scroll limit before the follow frame.
        // Retain reader intent instead of saving that temporary pixel gap.
        followEnd,
      });
      while (snapshots.size > Math.max(1, limit)) {
        const oldest = snapshots.keys().next().value;
        if (oldest !== undefined) snapshots.delete(oldest);
      }
    },
    read(sessionId: string, scrollHeight: number, clientHeight: number): number | null {
      const snapshot = snapshots.get(sessionId);
      if (!snapshot) return null;
      const end = Math.max(0, scrollHeight - clientHeight);
      return snapshot.followEnd ? end : Math.min(snapshot.scrollTop, end);
    },
  };
};

export const timelineScrollRestoration = createTimelineScrollRestoration();
