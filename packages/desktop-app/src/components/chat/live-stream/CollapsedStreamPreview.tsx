import { memo, useCallback } from 'react';

import type { VisualFrame } from '@aglit-ai/types';
import { deriveStreamTitle } from '@aglit-ai/types';
import { Maximize2 } from 'lucide-react';

import { useLiveStreamStore } from '../../../stores/liveStreamStore';
import { resolveSessionAssetSrc } from '../../../utils/sessionAssetUtils';
import { SecureImage } from '../../shared/SecureMedia';

interface CollapsedStreamPreviewProps {
  sessionId: string;
  streamId: string;
  onExpand: () => void;
}

/**
 * A minimized thumbnail preview for collapsed live stream dock.
 * Shows just a small thumbnail with title and expand button.
 */
export const CollapsedStreamPreview = memo(function CollapsedStreamPreview({
  sessionId,
  streamId,
  onExpand,
}: CollapsedStreamPreviewProps) {
  const liveEntry = useLiveStreamStore(
    useCallback((state) => state.streams[sessionId]?.[streamId] ?? null, [sessionId, streamId])
  );

  if (!liveEntry) {
    return null;
  }

  const { appName, windowName, frames } = liveEntry;
  const title = deriveStreamTitle(appName, windowName);

  // Get the latest visual frame for thumbnail
  const visualFrames = (frames ?? []).filter(
    (f): f is VisualFrame => f.type === 'visual'
  );
  const latestFrame = visualFrames[visualFrames.length - 1];
  const thumbnailSrc = latestFrame?.path
    ? resolveSessionAssetSrc([latestFrame.path])
    : null;

  return (
    <button
      onClick={onExpand}
      className="group flex items-center gap-2 rounded-lg bg-slate-800/80 hover:bg-slate-700/90 border border-slate-600/50 p-1.5 transition-all duration-200 hover:border-slate-500/70 w-full"
    >
      {/* Thumbnail */}
      <div className="relative h-12 w-16 flex-shrink-0 overflow-hidden rounded bg-slate-900/50">
        {thumbnailSrc ? (
          <SecureImage
            src={thumbnailSrc}
            alt={title}
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-slate-500">
            <span className="text-xs">No preview</span>
          </div>
        )}
      </div>

      {/* Title */}
      <span className="flex-1 truncate text-left text-xs text-slate-300 group-hover:text-white">
        {title || 'Live Stream'}
      </span>

      {/* Expand icon */}
      <Maximize2 className="h-3.5 w-3.5 flex-shrink-0 text-slate-400 group-hover:text-white" />
    </button>
  );
});
