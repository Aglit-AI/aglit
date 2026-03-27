import { memo, useCallback } from 'react';

import { WELL_KNOWN_APP_IDS } from '@aglit-ai/types';

import { useLiveStreamStore } from '../../../stores/liveStreamStore';
import { ToolPillIcon } from '../shared/ToolPillIcon';
import { SKETCH_APP_ID } from '../sketch/sketchConstants';
import { LiveStreamWindow } from './LiveStreamWindow';
import { PREVIEW_COMPACT_HEIGHT, PREVIEW_MAX_WIDTH_COMPACT } from './live-stream-props';

interface CollapsedStreamPreviewProps {
  sessionId: string;
  streamId: string;
  onExpand: () => void;
  emphasized?: boolean;
}

const INNER_WIDTH = PREVIEW_MAX_WIDTH_COMPACT;
const INNER_HEIGHT = PREVIEW_COMPACT_HEIGHT;
const DEFAULT_SCALE = 0.5;
const EMPHASIZED_SCALE = 0.72;
const DEFAULT_MAX_WIDTH = 240;
const EMPHASIZED_MAX_WIDTH = 320;

// Inner dimensions - sized to the viewport at the given scale

export const CollapsedStreamPreview = memo(function CollapsedStreamPreview({
  sessionId,
  streamId,
  onExpand,
  emphasized = false,
}: CollapsedStreamPreviewProps) {
  const liveEntry = useLiveStreamStore(
    useCallback(state => state.streams[sessionId]?.[streamId] ?? null, [sessionId, streamId])
  );

  if (!liveEntry) return null;

  const { appName, windowName, tabName, appIcon } = liveEntry;
  const displayAppName = appName || 'Live Stream';
  const secondaryLabel = tabName || windowName;
  const displayWindowName = secondaryLabel && secondaryLabel !== appName ? secondaryLabel : null;
  const isVisualPreviewStream =
    liveEntry.appId !== WELL_KNOWN_APP_IDS.TERMINAL &&
    liveEntry.appId !== WELL_KNOWN_APP_IDS.FILE &&
    liveEntry.appId !== WELL_KNOWN_APP_IDS.MUSIC &&
    liveEntry.appId !== SKETCH_APP_ID;
  const hasPreviewFrame = Array.isArray(liveEntry.frames)
    ? liveEntry.frames.some(
        frame =>
          frame.type === 'visual' && typeof frame.path === 'string' && frame.path.trim().length > 0
      )
    : false;
  const showPreviewFrame = !isVisualPreviewStream || hasPreviewFrame;
  const scale = emphasized ? EMPHASIZED_SCALE : DEFAULT_SCALE;
  const previewWidth = Math.ceil(INNER_WIDTH * scale);
  const previewHeight = Math.ceil(INNER_HEIGHT * scale);
  const maxWidth = emphasized ? EMPHASIZED_MAX_WIDTH : DEFAULT_MAX_WIDTH;

  return (
    <button
      onClick={onExpand}
      className={`stream-preview-card group flex items-center rounded-lg transition-all duration-200 flex-shrink-0 ${
        emphasized ? 'gap-3 p-1.5' : 'gap-2 p-1'
      }`}
      style={{ maxWidth }}
    >
      {/* Preview container - fixed size, clips the scaled content */}
      {showPreviewFrame ? (
        <div
          className="stream-preview-frame relative flex-shrink-0 overflow-hidden rounded"
          style={{ width: previewWidth, height: previewHeight }}
        >
          {/* Scaled inner container - rendered larger then scaled down */}
          <div
            className="absolute top-0 left-0 origin-top-left overflow-hidden"
            style={{
              width: INNER_WIDTH,
              height: INNER_HEIGHT,
              transform: `scale(${scale})`,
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
      ) : null}

      {/* Labels on the right */}
      <div className="flex-1 min-w-0 flex flex-col items-start">
        <div className="flex w-full min-w-0 items-center gap-1.5">
          <ToolPillIcon
            src={appIcon}
            sizeClassName={emphasized ? 'h-4 w-4' : 'h-3.5 w-3.5'}
            className="shrink-0"
          />
          <span
            className={`stream-preview-title truncate min-w-0 flex-1 text-left ${
              emphasized ? 'text-sm' : 'text-[12px]'
            }`}
          >
            {displayAppName}
          </span>
        </div>
        {displayWindowName ? (
          <span
            className={`stream-preview-subtitle truncate w-full text-left ${
              emphasized ? 'text-xs' : 'text-[11px]'
            }`}
          >
            {displayWindowName}
          </span>
        ) : null}
      </div>
    </button>
  );
});
