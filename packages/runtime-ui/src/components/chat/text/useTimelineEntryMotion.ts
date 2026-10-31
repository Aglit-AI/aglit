import { type RefObject, useLayoutEffect, useRef } from 'react';

/** Animate only appended rows, never hydration, prepended history, or virtual remounts. */
export function useTimelineEntryMotion(
  containerRef: RefObject<HTMLDivElement | null>,
  sessionId: string,
  keys: string[]
) {
  const previousRef = useRef<{ sessionId: string; keys: string[] } | null>(null);
  const animationsRef = useRef(new Set<Animation>());
  useLayoutEffect(() => {
    const previous = previousRef.current;
    previousRef.current = { sessionId, keys };
    if (!previous || previous.sessionId !== sessionId || previous.keys.length === 0) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const previousLastIndex = keys.indexOf(previous.keys[previous.keys.length - 1]);
    if (previousLastIndex < 0) return;
    const known = new Set(previous.keys);
    const appended = new Set(keys.slice(previousLastIndex + 1).filter(key => !known.has(key)));
    if (!appended.size) return;
    containerRef.current
      ?.querySelectorAll<HTMLElement>('[data-timeline-entry-key]')
      .forEach(node => {
        if (!appended.has(node.dataset.timelineEntryKey ?? '') || !node.animate) return;
        const animation = node.animate(
          [
            { opacity: 0, transform: 'translateY(6px)' },
            { opacity: 1, transform: 'translateY(0)' },
          ],
          { duration: 180, easing: 'ease-out' }
        );
        animationsRef.current.add(animation);
        animation.finished.then(
          () => animationsRef.current.delete(animation),
          () => animationsRef.current.delete(animation)
        );
      });
  }, [containerRef, sessionId, keys]);
  useLayoutEffect(
    () => () => {
      animationsRef.current.forEach(animation => animation.cancel());
      animationsRef.current.clear();
    },
    [sessionId]
  );
}
