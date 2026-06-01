import { memo, useCallback, useEffect, useRef, useState } from 'react';

import { type VisualFrame, WELL_KNOWN_APP_IDS } from '@aglit-ai/types';
import { Apple, MonitorSmartphone, PanelsTopLeft } from 'lucide-react';

import {
  type SessionStreamMap,
  deriveStreamTargetHints,
  findBestMatchingLiveStreamAcrossSessions,
  getVisualFrames,
  hasUniqueStreamTargetTuple,
  streamMatchesTargetTuple,
  useLiveStreamStore,
} from '../../../stores/liveStreamStore';
import { SecureImage, resolveSessionAssetSrc } from '../../shared/SecureMedia';
import { ToolPillIcon } from '../shared/ToolPillIcon';
import { isDesktopLiveStream } from './liveStreamSurfaceEligibility';

interface CollapsedStreamPreviewProps {
  sessionId: string;
  streamId: string;
  onExpand: () => void;
  emphasized?: boolean;
  workspaceId?: string | null;
}

const INNER_WIDTH = 260;
const INNER_HEIGHT = 150;
const DEFAULT_SCALE = 0.74;
const EMPHASIZED_SCALE = 0.92;
const stableCollapsedPreviewFrames = new Map<string, { path: string; src: string | null }>();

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

  const previewFrame = previewEntry ? getLatestRenderableVisualFrame(previewEntry) : null;
  const [stablePreviewFramePath, setStablePreviewFramePath] = useState<string | null>(null);
  const [stablePreviewFrameSrc, setStablePreviewFrameSrc] = useState<string | null>(null);
  const stableCacheKeyRef = useRef(`${sessionId}:${streamId}`);

  useEffect(() => {
    if (previewFrame?.path) {
      setStablePreviewFramePath(previewFrame.path);
    }
  }, [previewFrame?.path]);

  const displayFramePath = previewFrame?.path ?? stablePreviewFramePath;
  const previewFrameSrc = displayFramePath
    ? (resolveSessionAssetSrc([displayFramePath], {
        hostFileContext: {
          agentId: previewEntry?.agentId,
          sessionId: previewEntry?.sessionId,
        },
      }) ?? displayFramePath)
    : undefined;
  useEffect(() => {
    if (previewFrameSrc) {
      setStablePreviewFrameSrc(previewFrameSrc);
      stableCollapsedPreviewFrames.set(stableCacheKeyRef.current, {
        path: displayFramePath ?? previewFrameSrc,
        src: previewFrameSrc,
      });
    }
  }, [displayFramePath, previewFrameSrc]);

  useEffect(() => {
    const cached = stableCollapsedPreviewFrames.get(stableCacheKeyRef.current);
    if (!cached) {
      return;
    }
    setStablePreviewFramePath(previous => previous ?? cached.path);
    setStablePreviewFrameSrc(previous => previous ?? cached.src ?? cached.path);
  }, []);

  const displayFrameSrc = previewFrameSrc ?? stablePreviewFrameSrc;

  const displayEntry = liveEntry ?? previewEntry;
  if (!displayEntry && !displayFrameSrc) return null;

  const { appIcon } = displayEntry ?? {};
  const isDesktopPreviewStream = displayEntry ? isDesktopLiveStream(displayEntry) : false;
  const scale = emphasized ? EMPHASIZED_SCALE : DEFAULT_SCALE;
  const previewWidth = Math.ceil(INNER_WIDTH * scale);
  const previewHeight = Math.ceil(INNER_HEIGHT * scale);
  const iconSizeClass = emphasized ? 'h-4 w-4' : 'h-3.5 w-3.5';

  if (!displayFrameSrc) {
    return null;
  }

  return (
    <button
      onClick={onExpand}
      className="stream-preview-card group relative flex flex-shrink-0 items-center overflow-visible rounded-lg transition-all duration-200"
    >
      <div className="pointer-events-none absolute left-1 top-1.5 z-20 flex h-6 w-6 items-center justify-center rounded-md bg-slate-950/80 text-slate-100 shadow-sm">
        {isDesktopPreviewStream ? (
          <DevicePlatformIcon
            platform={normalizeDesktopPlatform(displayEntry?.desktopPlatform)}
            className={`${iconSizeClass} text-slate-100`}
          />
        ) : (
          <ToolPillIcon
            src={appIcon}
            sizeClassName={iconSizeClass}
            fallback={<MonitorSmartphone className={`${iconSizeClass} text-slate-100`} />}
            className="rounded-sm"
          />
        )}
      </div>
      <div
        className="stream-preview-frame relative flex-shrink-0 overflow-hidden rounded-lg"
        style={{ width: previewWidth, height: previewHeight }}
      >
        <SecureImage
          src={displayFrameSrc}
          assetId={displayFramePath ?? undefined}
          alt=""
          draggable={false}
          className="h-full w-full object-contain"
        />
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
    const visualCandidates = Object.values(sessionStreams).filter(candidate => {
      if (!candidate || candidate.streamId === exactEntry.streamId) {
        return false;
      }
      return getRenderableVisualFrames(candidate).length > 0;
    });
    const tupleMatch = visualCandidates.find(candidate =>
      streamMatchesTargetTuple(candidate, hints)
    );
    if (tupleMatch) {
      return tupleMatch;
    }
    const crossSessionMatch = resolveCrossSessionPreviewEntry(streamsBySession, exactEntry);
    if (crossSessionMatch) {
      return crossSessionMatch;
    }
  }

  return exactEntry;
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

  return null;
}

function getRenderableVisualFrames(entry: NonNullable<SessionStreamMap[string]>) {
  return getVisualFrames(entry).filter(
    frame => typeof frame.path === 'string' && frame.path.trim().length > 0
  );
}

function getLatestRenderableVisualFrame(
  entry: NonNullable<SessionStreamMap[string]>
): VisualFrame | null {
  return getRenderableVisualFrames(entry).reduce<VisualFrame | null>((latest, frame) => {
    if (!latest || frame.timestamp > latest.timestamp) {
      return frame;
    }
    return latest;
  }, null);
}

type DevicePlatform = 'mac' | 'win' | 'linux';

function normalizeDesktopPlatform(platform?: string | null): DevicePlatform | undefined {
  const normalized = platform?.trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }
  if (normalized === 'darwin' || normalized === 'mac' || normalized === 'macos') {
    return 'mac';
  }
  if (normalized === 'win32' || normalized === 'windows' || normalized === 'win') {
    return 'win';
  }
  if (normalized === 'linux') {
    return 'linux';
  }
  return undefined;
}

const DevicePlatformIcon = ({
  platform,
  className,
}: {
  platform?: DevicePlatform;
  className?: string;
}) => {
  if (platform === 'mac') {
    return <Apple className={className} aria-hidden="true" />;
  }
  if (platform === 'win') {
    return <PanelsTopLeft className={className} aria-hidden="true" />;
  }
  return <MonitorSmartphone className={className} aria-hidden="true" />;
};
