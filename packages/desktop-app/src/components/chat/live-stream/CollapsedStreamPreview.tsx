import { memo, useCallback } from 'react';

import { WELL_KNOWN_APP_IDS } from '@aglit-ai/types';

import {
  type SessionStreamMap,
  deriveStreamTargetHints,
  findBestMatchingLiveStreamAcrossSessions,
  getVisualFrames,
  hasUniqueStreamTargetTuple,
  streamMatchesTargetTuple,
  useLiveStreamStore,
} from '../../../stores/liveStreamStore';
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
  const previewEntry = useLiveStreamStore(
    useCallback(
      state => {
        return resolveCollapsedPreviewEntry(state.streams, sessionId, liveEntry, streamId);
      },
      [liveEntry, sessionId, streamId]
    )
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
  const hasPreviewFrame =
    previewEntry != null &&
    getRenderableVisualFrames(previewEntry).some(
      frame => typeof frame.path === 'string' && frame.path.trim().length > 0
    );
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
              event={previewEntry ?? liveEntry}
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

function resolveCollapsedPreviewEntry(
  streamsBySession: Record<string, SessionStreamMap>,
  sessionId: string,
  liveEntry: SessionStreamMap[string] | null,
  streamId: string
) {
  const sessionStreams = streamsBySession[sessionId] ?? null;
  if (!sessionStreams) {
    return liveEntry;
  }

  const exactEntry = liveEntry ?? sessionStreams[streamId] ?? null;
  if (!exactEntry) {
    return null;
  }

  // Terminal/file streams render their own content. Do not substitute an unrelated
  // visual stream just to get an image preview, or the UI can show iTerm/app captures
  // instead of the actual PTY/file stream.
  if (
    exactEntry.appId === WELL_KNOWN_APP_IDS.TERMINAL ||
    exactEntry.appId === WELL_KNOWN_APP_IDS.FILE
  ) {
    return exactEntry;
  }

  if (getRenderableVisualFrames(exactEntry).length > 0) {
    return exactEntry;
  }

  const visualCandidates = Object.values(sessionStreams).filter(candidate => {
    if (!candidate || candidate.streamId === exactEntry.streamId) {
      return false;
    }
    return getRenderableVisualFrames(candidate).length > 0;
  });

  if (visualCandidates.length === 0) {
    const crossSessionMatch = resolveCrossSessionPreviewEntry(streamsBySession, exactEntry);
    return crossSessionMatch ?? exactEntry;
  }

  const hints = deriveStreamTargetHints(undefined, [
    {
      streamId: exactEntry.streamId,
      appId: exactEntry.appId,
      windowId: exactEntry.windowId,
      tabId: exactEntry.tabId,
      windowName: exactEntry.windowName,
    },
  ]);

  if (hasUniqueStreamTargetTuple(hints)) {
    const tupleMatch = visualCandidates.find(candidate =>
      streamMatchesTargetTuple(candidate, hints)
    );
    if (tupleMatch) {
      return tupleMatch;
    }
  }

  const normalizedAppId = typeof exactEntry.appId === 'string' ? exactEntry.appId.trim() : '';
  if (normalizedAppId) {
    const sameAppCandidate = visualCandidates.find(
      candidate => candidate.appId === normalizedAppId
    );
    if (sameAppCandidate) {
      return sameAppCandidate;
    }
  }

  return (
    visualCandidates[0] ??
    resolveCrossSessionPreviewEntry(streamsBySession, exactEntry) ??
    exactEntry
  );
}

function resolveCrossSessionPreviewEntry(
  streamsBySession: Record<string, SessionStreamMap>,
  exactEntry: NonNullable<SessionStreamMap[string]>
) {
  const exactStreamMatch = findBestMatchingLiveStreamAcrossSessions(streamsBySession, {
    streamId: exactEntry.streamId,
    appId: exactEntry.appId,
    windowId: exactEntry.windowId,
    tabId: exactEntry.tabId,
  });
  if (exactStreamMatch && getVisualFrames(exactStreamMatch).length > 0) {
    return exactStreamMatch;
  }

  const allVisualCandidates = Object.values(streamsBySession)
    .flatMap(sessionStreams => Object.values(sessionStreams ?? {}))
    .filter(candidate => {
      if (!candidate || candidate.streamId === exactEntry.streamId) {
        return false;
      }
      return getRenderableVisualFrames(candidate).length > 0;
    });

  const normalizedAppId = typeof exactEntry.appId === 'string' ? exactEntry.appId.trim() : '';
  const normalizedWindowId =
    typeof exactEntry.windowId === 'string' ? exactEntry.windowId.trim() : '';
  const normalizedWindowName =
    typeof exactEntry.windowName === 'string' ? exactEntry.windowName.trim().toLowerCase() : '';

  if (normalizedAppId && normalizedWindowId) {
    const sameWindowCandidate = allVisualCandidates.find(candidate => {
      return candidate.appId === normalizedAppId && candidate.windowId === normalizedWindowId;
    });
    if (sameWindowCandidate) {
      return sameWindowCandidate;
    }
  }

  if (normalizedAppId && normalizedWindowName) {
    const sameWindowNameCandidate = allVisualCandidates.find(candidate => {
      return (
        candidate.appId === normalizedAppId &&
        typeof candidate.windowName === 'string' &&
        candidate.windowName.trim().toLowerCase() === normalizedWindowName
      );
    });
    if (sameWindowNameCandidate) {
      return sameWindowNameCandidate;
    }
  }

  if (normalizedAppId) {
    const sameAppCandidate = allVisualCandidates.find(
      candidate => candidate.appId === normalizedAppId
    );
    if (sameAppCandidate) {
      return sameAppCandidate;
    }
  }

  return allVisualCandidates[0] ?? null;
}

function getRenderableVisualFrames(entry: NonNullable<SessionStreamMap[string]>) {
  return getVisualFrames(entry).filter(
    frame => typeof frame.path === 'string' && frame.path.trim().length > 0
  );
}
