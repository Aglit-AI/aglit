import { useLayoutEffect, useRef, useState } from 'react';

import type { ToolExecutionRecord } from '@aglit-ai/types';

import { FormattedToolRequestAndResponse } from '../FormattedToolRequestAndResponse';
import { TimelineToolPreviewProvider } from '../tool-previews/TimelineToolPreviewContext';
import { resolveToolExecutionKey } from '../toolIdentifiers';

const TRANSITION_MS = 320;

/** Keep the outgoing preview mounted during a short, non-interactive crossfade. */
export function TimelineToolTransition({
  execution,
  sessionId,
}: {
  execution: ToolExecutionRecord;
  sessionId: string;
}) {
  const key = `${sessionId}:${resolveToolExecutionKey(execution, 'formatted-preview')}`;
  const [frames, setFrames] = useState({
    key,
    execution,
    previous: null as null | {
      key: string;
      execution: ToolExecutionRecord;
    },
  });
  if (frames.key !== key) {
    setFrames({ key, execution, previous: { key: frames.key, execution: frames.execution } });
  } else if (frames.execution !== execution) {
    // Keep the latest result without restarting the transition for streamed updates.
    setFrames({ ...frames, execution });
  }
  const containerRef = useRef<HTMLDivElement>(null);
  const currentRef = useRef<HTMLDivElement>(null);
  const lastHeightRef = useRef<number | null>(null);
  const heightAnimationRef = useRef<Animation | null>(null);

  useLayoutEffect(() => {
    const container = containerRef.current;
    const current = currentRef.current;
    if (!container || !current) return;
    const resize = () => {
      const nextHeight = current.getBoundingClientRect().height;
      const previousHeight = lastHeightRef.current;
      if (previousHeight === nextHeight || nextHeight <= 0) return;
      const fromHeight = container.getBoundingClientRect().height;
      heightAnimationRef.current?.cancel();
      lastHeightRef.current = nextHeight;
      if (
        previousHeight === null ||
        !container.animate ||
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      )
        return;
      heightAnimationRef.current = container.animate(
        [
          { height: `${fromHeight === nextHeight ? previousHeight : fromHeight}px` },
          { height: `${nextHeight}px` },
        ],
        { duration: TRANSITION_MS, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
      );
    };
    resize();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resize);
    observer?.observe(current);
    return () => observer?.disconnect();
  }, [key]);

  useLayoutEffect(() => {
    if (!frames.previous) return;
    const timer = window.setTimeout(
      () => setFrames(value => ({ ...value, previous: null })),
      TRANSITION_MS
    );
    return () => window.clearTimeout(timer);
  }, [frames.key, frames.previous]);

  useLayoutEffect(() => () => heightAnimationRef.current?.cancel(), []);

  const visibleFrames = frames.previous
    ? [frames.previous, { key, execution }]
    : [{ key, execution }];
  return (
    <div ref={containerRef} className="timeline-tool-transition">
      {visibleFrames.map(frame => {
        const outgoing = frame.key !== key;
        return (
          <div
            key={frame.key}
            ref={outgoing ? undefined : currentRef}
            className={
              outgoing
                ? 'timeline-tool-outgoing'
                : frames.previous
                  ? 'timeline-tool-incoming'
                  : undefined
            }
            aria-hidden={outgoing || undefined}
            inert={outgoing || undefined}
            data-timeline-tool-frame={outgoing ? 'outgoing' : 'current'}
          >
            <TimelineToolPreviewProvider>
              <FormattedToolRequestAndResponse
                execution={frame.execution}
                showRequest
                showResponse
                sessionId={sessionId}
              />
            </TimelineToolPreviewProvider>
          </div>
        );
      })}
    </div>
  );
}
