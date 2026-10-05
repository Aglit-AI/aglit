import { type MutableRefObject, useEffect, useRef } from 'react';

export function useTimelineActivityFollow({
  sessionId,
  activity,
  loadingHistory,
  historyRestoreRef,
  atBottomRef,
  scrollFrameRef,
  scrollToEnd,
}: {
  sessionId: string;
  activity: Array<{ key: string; timestamp: number }>;
  loadingHistory: boolean;
  historyRestoreRef: MutableRefObject<{ pending: boolean } | null>;
  atBottomRef: MutableRefObject<boolean>;
  scrollFrameRef: MutableRefObject<number | null>;
  scrollToEnd: (behavior: 'smooth') => void;
}) {
  const previousRef = useRef<{ sessionId: string; keys: Set<string>; latest: number } | null>(null);
  useEffect(() => {
    const previous = previousRef.current;
    previousRef.current = {
      sessionId,
      keys: new Set(activity.map(entry => entry.key)),
      latest: activity.reduce((value, entry) => Math.max(value, entry.timestamp), 0),
    };
    const followsEnd = () => atBottomRef.current || scrollFrameRef.current !== null;
    if (
      !previous ||
      previous.sessionId !== sessionId ||
      !previous.keys.size ||
      !followsEnd() ||
      loadingHistory ||
      historyRestoreRef.current?.pending
    )
      return;
    if (
      !activity.some(entry => !previous.keys.has(entry.key) && entry.timestamp >= previous.latest)
    )
      return;
    const frame = requestAnimationFrame(() => {
      // The user may scroll away between the update and this animation frame.
      if (followsEnd()) scrollToEnd('smooth');
    });
    return () => cancelAnimationFrame(frame);
  }, [
    activity,
    sessionId,
    loadingHistory,
    historyRestoreRef,
    atBottomRef,
    scrollFrameRef,
    scrollToEnd,
  ]);
}
