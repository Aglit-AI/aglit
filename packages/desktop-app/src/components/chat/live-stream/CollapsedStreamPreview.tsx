import { memo, useCallback } from 'react';

import { useLiveStreamStore } from '../../../stores/liveStreamStore';
import { LiveStreamWindow } from './LiveStreamWindow';

interface CollapsedStreamPreviewProps {
  sessionId: string;
  streamId: string;
  onExpand: () => void;
}

// Preview dimensions - the visible container size
const PREVIEW_WIDTH = 72;
const PREVIEW_HEIGHT = 44;

// Scale for the miniature view (larger = bigger text)
const SCALE = 0.55;

// Inner dimensions - calculated to fill preview at given scale
const INNER_WIDTH = Math.ceil(PREVIEW_WIDTH / SCALE) + 20;
const INNER_HEIGHT = Math.ceil(PREVIEW_HEIGHT / SCALE) + 100; // Extra for terminal content

export const CollapsedStreamPreview = memo(function CollapsedStreamPreview({
  sessionId,
  streamId,
  onExpand,
}: CollapsedStreamPreviewProps) {
  const liveEntry = useLiveStreamStore(
    useCallback((state) => state.streams[sessionId]?.[streamId] ?? null, [sessionId, streamId])
  );

  if (!liveEntry) return null;

  const { appName, windowName } = liveEntry;
  const displayAppName = appName || 'Live Stream';
  const displayWindowName = windowName && windowName !== appName ? windowName : null;

  return (
    <button
      onClick={onExpand}
      className="group flex items-center gap-2 rounded-lg bg-slate-800/80 hover:bg-slate-700/90 border border-slate-600/50 p-1 transition-all duration-200 hover:border-slate-500/70 flex-shrink-0"
      style={{ maxWidth: 180 }}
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
          }}
        >
          <LiveStreamWindow
            event={liveEntry}
            variant="preview"
            showControls={false}
            borderless
            className="w-full h-full"
          />
        </div>
      </div>

      {/* Labels on the right */}
      <div className="flex-1 min-w-0 flex flex-col items-start">
        <span className="truncate w-full text-left text-[10px] text-slate-300 group-hover:text-white">
          {displayAppName}
        </span>
        {displayWindowName && (
          <span className="truncate w-full text-left text-[9px] text-slate-500 group-hover:text-slate-400">
            {displayWindowName}
          </span>
        )}
      </div>
    </button>
  );
});
