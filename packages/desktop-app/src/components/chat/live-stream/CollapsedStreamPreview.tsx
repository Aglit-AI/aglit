import { type ReactNode, memo, useCallback, useEffect, useRef, useState } from 'react';

import { type TerminalFrame, type VisualFrame, WELL_KNOWN_APP_IDS } from '@aglit-ai/types';
import { Apple, MonitorSmartphone, PanelsTopLeft } from 'lucide-react';

import {
  type SessionStreamMap,
  deriveStreamTargetHints,
  findBestMatchingLiveStreamAcrossSessions,
  getVisualFrames,
  hasUniqueStreamTargetTuple,
  isTerminalStream,
  streamMatchesTargetTuple,
  useLiveStreamStore,
} from '../../../stores/liveStreamStore';
import { SecureImage, resolveSessionAssetSrc } from '../../shared/SecureMedia';
import { ToolPillIcon } from '../shared/ToolPillIcon';
import { TerminalStreamView } from './TerminalStreamView';
import { isDesktopLiveStream } from './liveStreamSurfaceEligibility';
import {
  getTerminalFrames,
  hasVisibleTerminalText,
  loadTerminalContent,
} from './terminalLiveStreamUtils';

interface CollapsedStreamPreviewProps {
  sessionId: string;
  streamId: string;
  onExpand: () => void;
  emphasized?: boolean;
  selected?: boolean;
  workspaceId?: string | null;
}

const INNER_WIDTH = 260;
const INNER_HEIGHT = 150;
const DEFAULT_SCALE = 0.74;
const EMPHASIZED_SCALE = 0.92;
const ICON_BOX_SIZE_PX = 14;
const stableCollapsedPreviewFrames = new Map<string, { path: string; src: string | null }>();

// Inner dimensions - sized to the viewport at the given scale

export const CollapsedStreamPreview = memo(function CollapsedStreamPreview({
  sessionId,
  streamId,
  onExpand,
  emphasized = false,
  selected = false,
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
  const terminalFrame = previewEntry ? getLatestRenderableTerminalFrame(previewEntry) : null;
  const [stablePreviewFramePath, setStablePreviewFramePath] = useState<string | null>(null);
  const [stablePreviewFrameSrc, setStablePreviewFrameSrc] = useState<string | null>(null);
  const [failedPreviewFrameSrc, setFailedPreviewFrameSrc] = useState<string | null>(null);
  const [stableTerminalFramePath, setStableTerminalFramePath] = useState<string | null>(null);
  const [terminalContent, setTerminalContent] = useState<string | null>(null);
  const stableCacheKeyRef = useRef(`${sessionId}:${streamId}`);
  const stablePreviewFrameSrcRef = useRef<string | null>(null);

  useEffect(() => {
    if (previewFrame?.path) {
      setStablePreviewFramePath(previewFrame.path);
    }
  }, [previewFrame?.path]);

  useEffect(() => {
    if (terminalFrame?.path) {
      setStableTerminalFramePath(terminalFrame.path);
    }
  }, [terminalFrame?.path]);

  const latestFramePath = previewFrame?.path ?? null;
  const previewFrameSrc = latestFramePath
    ? (resolveSessionAssetSrc([latestFramePath], {
        hostFileContext: {
          agentId: previewEntry?.agentId,
          sessionId: previewEntry?.sessionId,
        },
      }) ?? latestFramePath)
    : undefined;
  useEffect(() => {
    if (!previewFrameSrc) {
      return;
    }
    let cancelled = false;
    const commitLoadedFrame = () => {
      if (cancelled) {
        return;
      }
      stablePreviewFrameSrcRef.current = previewFrameSrc;
      setStablePreviewFrameSrc(previewFrameSrc);
      setFailedPreviewFrameSrc(null);
      stableCollapsedPreviewFrames.set(stableCacheKeyRef.current, {
        path: latestFramePath ?? previewFrameSrc,
        src: previewFrameSrc,
      });
    };
    if (typeof Image === 'undefined') {
      commitLoadedFrame();
      return;
    }
    const image = new Image();
    image.onload = commitLoadedFrame;
    image.onerror = () => {
      if (!stablePreviewFrameSrcRef.current) {
        setFailedPreviewFrameSrc(previewFrameSrc);
      }
    };
    image.src = previewFrameSrc;
    return () => {
      cancelled = true;
    };
  }, [latestFramePath, previewFrameSrc]);

  useEffect(() => {
    const cached = stableCollapsedPreviewFrames.get(stableCacheKeyRef.current);
    if (!cached) {
      return;
    }
    setStablePreviewFramePath(previous => previous ?? cached.path);
    setStablePreviewFrameSrc(previous => {
      const next = previous ?? cached.src ?? cached.path;
      stablePreviewFrameSrcRef.current = next;
      return next;
    });
  }, []);

  const displayFrameSrc =
    stablePreviewFrameSrc ?? (failedPreviewFrameSrc === previewFrameSrc ? null : previewFrameSrc);
  const displayFrameAssetId = stablePreviewFrameSrc ? stablePreviewFramePath : latestFramePath;
  const displayTerminalFramePath = terminalFrame?.path ?? stableTerminalFramePath;

  useEffect(() => {
    if (!displayTerminalFramePath) {
      return;
    }
    let cancelled = false;
    void loadTerminalContent(displayTerminalFramePath).then(content => {
      if (cancelled) {
        return;
      }
      const nextContent = capTerminalPreviewContent(content);
      if (hasVisibleTerminalText(nextContent)) {
        setTerminalContent(nextContent);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [displayTerminalFramePath]);

  const displayEntry = liveEntry ?? previewEntry;
  const displayTerminalEntry = displayEntry && isTerminalStream(displayEntry) ? displayEntry : null;
  const shouldRenderTerminalPreview = Boolean(
    displayTerminalEntry ||
    (displayEntry?.appId !== WELL_KNOWN_APP_IDS.FILE &&
      !displayFrameSrc &&
      displayTerminalFramePath)
  );
  if (!displayEntry && !displayFrameSrc && !displayTerminalFramePath) return null;

  const { appIcon } = displayEntry ?? {};
  const isDesktopPreviewStream = displayEntry ? isDesktopLiveStream(displayEntry) : false;
  const scale = emphasized ? EMPHASIZED_SCALE : DEFAULT_SCALE;
  const previewWidth = Math.ceil(INNER_WIDTH * scale);
  const previewHeight = Math.ceil(INNER_HEIGHT * scale);
  const frameStyle = { width: previewWidth, height: previewHeight };

  const shouldRenderFallbackPreview = Boolean(
    displayEntry && !displayFrameSrc && !shouldRenderTerminalPreview
  );
  if (!displayFrameSrc && !shouldRenderTerminalPreview && !shouldRenderFallbackPreview) {
    return null;
  }

  return (
    <button
      onClick={onExpand}
      aria-pressed={selected}
      className="stream-preview-card group relative flex flex-shrink-0 items-center overflow-visible rounded-lg transition-all duration-200 focus:outline-none"
    >
      <div className="pointer-events-none absolute left-1 top-1.5 z-20 flex h-6 w-6 items-center justify-center rounded-md bg-slate-950/80 text-slate-100 shadow-sm">
        {isDesktopPreviewStream ? (
          <CollapsedPreviewIconBox>
            <DevicePlatformIcon
              platform={normalizeDesktopPlatform(displayEntry?.desktopPlatform)}
              className="h-full w-full shrink-0 text-slate-100"
            />
          </CollapsedPreviewIconBox>
        ) : (
          <CollapsedPreviewIconBox>
            <ToolPillIcon
              src={appIcon}
              sizeClassName="h-full w-full"
              fallback={<MonitorSmartphone className="h-full w-full shrink-0 text-slate-100" />}
              className="rounded-sm"
            />
          </CollapsedPreviewIconBox>
        )}
      </div>
      <div
        className={`stream-preview-frame relative flex-shrink-0 overflow-hidden rounded-lg border ${
          selected ? 'border-sky-400/90' : 'border-slate-700/70'
        } bg-slate-950`}
        style={frameStyle}
      >
        {shouldRenderTerminalPreview ? (
          <TerminalStreamView
            content={terminalContent || ''}
            className="h-full w-full"
            variant="compact"
            showHeader={false}
            autoScroll
            disableScroll
            streamId={previewEntry?.streamId ?? streamId}
            autoFocusTerminal={false}
            hideFromAccessibility
          />
        ) : displayFrameSrc ? (
          <SecureImage
            src={displayFrameSrc}
            assetId={displayFrameAssetId ?? undefined}
            alt=""
            draggable={false}
            className="h-full w-full object-contain"
          />
        ) : shouldRenderFallbackPreview ? (
          <div
            className="flex h-full w-full items-center justify-center bg-slate-900 text-slate-300"
            data-testid="collapsed-preview-fallback"
          >
            <div className="flex flex-col items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-md bg-slate-800 text-slate-200 shadow-inner">
                {isDesktopPreviewStream ? (
                  <DevicePlatformIcon
                    platform={normalizeDesktopPlatform(displayEntry?.desktopPlatform)}
                    className="h-5 w-5 shrink-0 text-slate-200"
                  />
                ) : (
                  <ToolPillIcon
                    src={appIcon}
                    sizeClassName="h-5 w-5"
                    fallback={<MonitorSmartphone className="h-5 w-5 shrink-0 text-slate-200" />}
                    className="rounded-sm"
                  />
                )}
              </div>
              <span className="max-w-[150px] truncate text-[10px] font-medium leading-none text-slate-300">
                {displayEntry.appName || displayEntry.windowName || 'Live stream'}
              </span>
            </div>
          </div>
        ) : null}
      </div>
    </button>
  );
});

function CollapsedPreviewIconBox({ children }: { children: ReactNode }) {
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center"
      style={{
        width: ICON_BOX_SIZE_PX,
        height: ICON_BOX_SIZE_PX,
        minWidth: ICON_BOX_SIZE_PX,
        minHeight: ICON_BOX_SIZE_PX,
        maxWidth: ICON_BOX_SIZE_PX,
        maxHeight: ICON_BOX_SIZE_PX,
      }}
    >
      {children}
    </span>
  );
}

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

function getLatestRenderableTerminalFrame(
  entry: NonNullable<SessionStreamMap[string]>
): TerminalFrame | null {
  return getTerminalFrames(entry.frames).reduce<TerminalFrame | null>((latest, frame) => {
    if (typeof frame.path !== 'string' || frame.path.trim().length === 0) {
      return latest;
    }
    if (!latest || frame.timestamp > latest.timestamp) {
      return frame;
    }
    return latest;
  }, null);
}

function capTerminalPreviewContent(content: string): string {
  const normalized = typeof content === 'string' ? content.replace(/\r/g, '') : '';
  if (normalized.length <= 1400) {
    return normalized;
  }
  return normalized.slice(-1400);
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
