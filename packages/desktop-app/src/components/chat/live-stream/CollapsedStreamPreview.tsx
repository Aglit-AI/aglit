import { memo, useCallback } from 'react';

import { useLiveStreamStore } from '../../../stores/liveStreamStore';
import { PREVIEW_COMPACT_HEIGHT, PREVIEW_MAX_WIDTH_COMPACT } from './live-stream-props';
import { LiveStreamWindow } from './LiveStreamWindow';

interface CollapsedStreamPreviewProps {
  sessionId: string;
  streamId: string;
  onExpand: () => void;
}

// Preview dimensions - derived from inner size + scale
const SCALE = 0.5;
const INNER_WIDTH = PREVIEW_MAX_WIDTH_COMPACT;
const INNER_HEIGHT = PREVIEW_COMPACT_HEIGHT;
const PREVIEW_WIDTH = Math.ceil(INNER_WIDTH * SCALE);
const PREVIEW_HEIGHT = Math.ceil(INNER_HEIGHT * SCALE);

// Inner dimensions - sized to the viewport at the given scale

export const CollapsedStreamPreview = memo(function CollapsedStreamPreview({
  sessionId,
  streamId,
  onExpand,
}: CollapsedStreamPreviewProps) {
  const liveEntry = useLiveStreamStore(
    useCallback((state) => state.streams[sessionId]?.[streamId] ?? null, [sessionId, streamId])
  );

  // Debug: Log when liveEntry updates
  const visualFrameCount = liveEntry?.frames?.filter(f => f.type === 'visual')?.length ?? 0;
  console.log('[CollapsedStreamPreview] render:', {
    sessionId,
    streamId,
    hasEntry: !!liveEntry,
    visualFrameCount,
    lastFrameTimestamp: liveEntry?.frames?.[liveEntry.frames.length - 1]?.timestamp,
  });

  if (!liveEntry) return null;

  const { appName, windowName } = liveEntry;
  const displayAppName = appName || 'Live Stream';
  const displayWindowName = windowName && windowName !== appName ? windowName : null;

  return (
    <button
      onClick={onExpand}
      className="group flex items-center gap-2 rounded-lg bg-slate-800/80 hover:bg-slate-700/90 border border-slate-600/50 p-1 transition-all duration-200 hover:border-slate-500/70 flex-shrink-0"
      style={{ maxWidth: 240 }}
    >
      {/* Preview container - fixed size, clips the scaled content */}
      <div
        className="relative flex-shrink-0 overflow-hidden rounded bg-slate-900"
        style={{ width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT }}
      >
        {/* Scaled inner container - rendered larger then scaled down */}
        <div
          className="absolute top-0 left-0 origin-top-left overflow-hidden"
          style={{
            width: INNER_WIDTH,
            height: INNER_HEIGHT,
            transform: `scale(${SCALE})`,
            transformOrigin: 'top left',
          }}
        >
          <LiveStreamWindow
            event={liveEntry}
            variant="preview"
            fitPreviewToContent
            showControls={false}
            borderless
            className="w-full h-full"
          />
        </div>
      </div>

      {/* Labels on the right */}
      <div className="flex-1 min-w-0 flex flex-col items-start">
        <span className="truncate w-full text-left text-[12px] text-slate-300 group-hover:text-white">
          {displayAppName}
        </span>
        {displayWindowName ? (
          <span className="truncate w-full text-left text-[11px] text-slate-500 group-hover:text-slate-400">
            {displayWindowName}
          </span>
        ) : null}
      </div>
    </button>
  );
});
