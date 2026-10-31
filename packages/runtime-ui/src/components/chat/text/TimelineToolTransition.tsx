import { memo, useLayoutEffect, useState } from 'react';

import type { ToolExecutionRecord } from '@aglit-ai/types';

import { FormattedToolRequestAndResponse } from '../FormattedToolRequestAndResponse';
import { TimelineToolPreviewProvider } from '../tool-previews/TimelineToolPreviewContext';
import { resolveToolExecutionKey } from '../toolIdentifiers';

const TRANSITION_MS = 180;

/** Keep the outgoing preview mounted during a short, non-interactive crossfade. */
export const TimelineToolTransition = memo(function TimelineToolTransition({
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
  useLayoutEffect(() => {
    if (!frames.previous) return;
    const timer = window.setTimeout(
      () => setFrames(value => ({ ...value, previous: null })),
      TRANSITION_MS
    );
    return () => window.clearTimeout(timer);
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
            className={
              outgoing
                ? 'timeline-tool-outgoing h-full'
                : frames.previous
                  ? 'timeline-tool-incoming h-full'
                  : 'h-full'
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
