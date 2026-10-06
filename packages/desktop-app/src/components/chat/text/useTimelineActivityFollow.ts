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
  const pendingFrameRef = useRef<number | null>(null);
  const latestRef = useRef({ scrollToEnd, loadingHistory, historyRestoreRef, atBottomRef });
  useEffect(
    () => () => {
      if (pendingFrameRef.current !== null) {
        cancelAnimationFrame(pendingFrameRef.current);
        pendingFrameRef.current = null;
      }
    },
    []
  );
  useEffect(() => {
    latestRef.current = { scrollToEnd, loadingHistory, historyRestoreRef, atBottomRef };
    const previous = previousRef.current;
    previousRef.current = {
      sessionId,
      keys: new Set(activity.map(entry => entry.key)),
      latest: activity.reduce((value, entry) => Math.max(value, entry.timestamp), 0),
    };
    if (
      previous?.sessionId !== sessionId ||
      !atBottomRef.current ||
      loadingHistory ||
      historyRestoreRef.current?.pending
    ) {
      if (pendingFrameRef.current !== null) {
        cancelAnimationFrame(pendingFrameRef.current);
        pendingFrameRef.current = null;
      }
      return;
    }
    if (!previous.keys.size) return;
    if (
      !activity.some(entry => !previous.keys.has(entry.key) && entry.timestamp >= previous.latest)
    )
      return;
    if (pendingFrameRef.current !== null) return;
    pendingFrameRef.current = requestAnimationFrame(() => {
      pendingFrameRef.current = null;
      // Same-key tool refreshes must not cancel a queued follow. Recheck the
      // latest committed state so history loading or reader input can stop it.
      const latest = latestRef.current;
      if (
        latest.atBottomRef.current &&
        !latest.loadingHistory &&
        !latest.historyRestoreRef.current?.pending
      ) {
        latest.scrollToEnd('smooth');
      }
    });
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
