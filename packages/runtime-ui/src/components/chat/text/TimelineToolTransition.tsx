import { memo, useLayoutEffect, useRef, useState } from 'react';

import type { ToolExecutionRecord } from '@aglit-ai/types';

import { FormattedToolRequestAndResponse } from '../FormattedToolRequestAndResponse';
import { TimelineToolPreviewProvider } from '../tool-previews/TimelineToolPreviewContext';
import { resolveToolExecutionKey } from '../toolIdentifiers';

/** Keep the outgoing preview mounted during a short, non-interactive crossfade. */
export const TimelineToolTransition = memo(function TimelineToolTransition({
  execution,
  sessionId,
}: {
  execution: ToolExecutionRecord;
  sessionId: string;
}) {
  const key = `${sessionId}:${resolveToolExecutionKey(execution, 'formatted-preview')}`;
  const incomingRef = useRef<HTMLDivElement>(null);
  const [readyKey, setReadyKey] = useState(key);
  const [frames, setFrames] = useState({
    key,
    execution,
    previous: null as null | {
      key: string;
      execution: ToolExecutionRecord;
    },
  });
  if (frames.key !== key) {
    setFrames({ key, execution, previous: frames.key.startsWith(`${sessionId}:`)
      ? frames.previous ?? { key: frames.key, execution: frames.execution }
      : null });
  } else if (frames.execution !== execution) {
    // Keep the latest result without restarting the transition for streamed updates.
    setFrames({ ...frames, execution });
  }
  useLayoutEffect(() => {
    if (!frames.previous) return;
    const incoming = incomingRef.current;
    if (!incoming) return;
    const checkReady = () => {
      if (incoming.querySelector('[data-secure-image-loading], [data-tool-preview-loading="true"]')) return;
      if ([...incoming.querySelectorAll('img')].some(image => !image.complete || !image.naturalWidth)) return;
      setReadyKey(key);
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        setFrames(value => ({ ...value, previous: null }));
      }
    };
    const observer = new MutationObserver(checkReady);
    observer.observe(incoming, { subtree: true, childList: true, attributes: true,
      attributeFilter: ['src', 'data-secure-image-loading', 'data-tool-preview-loading'] });
    incoming.addEventListener('load', checkReady, true);
    incoming.addEventListener('error', checkReady, true);
    checkReady();
    return () => {
      observer.disconnect();
      incoming.removeEventListener('load', checkReady, true);
      incoming.removeEventListener('error', checkReady, true);
    };
  }, [frames.key, frames.previous]);

  const visibleFrames = frames.previous
    ? [frames.previous, { key, execution }]
    : [{ key, execution }];
  return (
    <div className="timeline-tool-transition h-full">
      {visibleFrames.map(frame => {
        const outgoing = frame.key !== key;
        return (
          <div
            key={frame.key}
            ref={outgoing ? undefined : incomingRef}
            className={
              outgoing
                ? readyKey === key ? 'timeline-tool-outgoing h-full' : 'h-full'
                : frames.previous
                  ? readyKey === key ? 'timeline-tool-incoming h-full' : 'opacity-0 h-full'
                  : 'h-full'
            }
            onAnimationEnd={event => {
              if (!outgoing && event.target === event.currentTarget) {
                setFrames(value => ({ ...value, previous: null }));
              }
            }}
            aria-hidden={outgoing || undefined}
            inert={outgoing || undefined}
            data-timeline-tool-frame={outgoing ? 'outgoing' : 'current'}
          >
            <TimelineToolPreviewProvider>
              <FormattedToolRequestAndResponse
                execution={frame.execution}
                showRequest
                showResponse
                showHeader={false}
                sessionId={sessionId}
              />
            </TimelineToolPreviewProvider>
          </div>
        );
      })}
    </div>
  );
});
