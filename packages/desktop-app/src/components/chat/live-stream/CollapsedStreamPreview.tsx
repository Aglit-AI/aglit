import { type ReactNode, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { type TerminalFrame, type VisualFrame, WELL_KNOWN_APP_IDS } from '@aglit-ai/types';
import { Apple, Files, Loader2, MonitorSmartphone, PanelsTopLeft } from 'lucide-react';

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
import { useRemoteScopeStore } from '../../../stores/remoteScopeStore';
import { SecureImage, resolveSessionAssetSrc } from '../../shared/SecureMedia';
import { ToolPillIcon } from '../shared/ToolPillIcon';
import { TerminalStreamView } from './TerminalStreamView';
import { isDesktopLiveStream } from './liveStreamSurfaceEligibility';
import {
  type SessionFileActivityItem,
  getSessionFileActivityItems,
  isSessionFileActivityStreamId,
} from './sessionFileActivityStream';
import {
  getTerminalFrames,
  hasVisibleTerminalText,
  loadTerminalContent,
} from './terminalLiveStreamUtils';

interface CollapsedStreamPreviewProps {
  sessionId: string;
  streamId: string;
  onExpand: () => void;
  displayName?: string | null;
  emphasized?: boolean;
  selected?: boolean;
  workspaceId?: string | null;
  deviceId?: string | null;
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
  displayName,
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
  const sessionFileActivityStreams = useLiveStreamStore(
    useCallback(
      state =>
        isSessionFileActivityStreamId(streamId) ? (state.streams[sessionId] ?? null) : null,
      [sessionId, streamId]
    )
  );
  const sessionFileActivityItems = useMemo(
    () =>
      getSessionFileActivityItems(
        sessionFileActivityStreams ? Object.values(sessionFileActivityStreams) : [],
        sessionId
      ),
    [sessionFileActivityStreams, sessionId]
  );

  const stableCacheKey = `${sessionId}:${streamId}`;
  const cachedStableFrame = stableCollapsedPreviewFrames.get(stableCacheKey) ?? null;
  const previewFrame = previewEntry ? getLatestRenderableVisualFrame(previewEntry) : null;
  const terminalFrame = previewEntry ? getLatestRenderableTerminalFrame(previewEntry) : null;
  const [stablePreviewFramePath, setStablePreviewFramePath] = useState<string | null>(
    cachedStableFrame?.path ?? null
  );
  const [stablePreviewFrameSrc, setStablePreviewFrameSrc] = useState<string | null>(
    cachedStableFrame?.src ?? cachedStableFrame?.path ?? null
  );
  const [failedPreviewFrameSrc, setFailedPreviewFrameSrc] = useState<string | null>(null);
  const [stableTerminalFramePath, setStableTerminalFramePath] = useState<string | null>(null);
  const [terminalContent, setTerminalContent] = useState<string | null>(null);
  const stablePreviewFrameSrcRef = useRef<string | null>(null);
  const remoteScopeAuthReady = useRemoteScopeStore(state => state.authReady);

  useEffect(() => {
    stablePreviewFrameSrcRef.current = stablePreviewFrameSrc;
  }, [stablePreviewFrameSrc]);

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

  const latestFramePath = previewFrame ? getVisualFrameAssetCandidate(previewFrame) : null;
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
      stableCollapsedPreviewFrames.set(stableCacheKey, {
        path: latestFramePath ?? previewFrameSrc,
        src: previewFrameSrc,
      });
    };
    if (typeof Image === 'undefined') {
      commitLoadedFrame();
      return;
    }
    if (shouldTrustSecureImageLoader(previewFrameSrc)) {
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
  }, [latestFramePath, previewFrameSrc, stableCacheKey]);

  useEffect(() => {
    const cached = stableCollapsedPreviewFrames.get(stableCacheKey);
    if (!cached) {
      return;
    }
    setStablePreviewFramePath(previous => previous ?? cached.path);
    setStablePreviewFrameSrc(previous => {
      const next = previous ?? cached.src ?? cached.path;
      stablePreviewFrameSrcRef.current = next;
      return next;
    });
  }, [stableCacheKey]);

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
  }, [displayTerminalFramePath, remoteScopeAuthReady]);

  const displayEntry = liveEntry ?? previewEntry;
  const previewDisplayName =
    (typeof displayName === 'string' && displayName.trim().length > 0
      ? displayName.trim()
      : null) ?? getCollapsedPreviewDisplayName(displayEntry);
  if (isSessionFileActivityStreamId(streamId) && sessionFileActivityItems.length > 0) {
    const aggregateScale = emphasized ? EMPHASIZED_SCALE : DEFAULT_SCALE;
    const aggregateFrameStyle = {
      width: Math.ceil(INNER_WIDTH * aggregateScale),
      height: Math.ceil(INNER_HEIGHT * aggregateScale),
    };
    return (
      <button
        onClick={onExpand}
        aria-pressed={selected}
        className="stream-preview-card group relative flex flex-shrink-0 items-center overflow-visible rounded-lg transition-all duration-200 focus:outline-none"
      >
        <div className="stream-preview-label pointer-events-none absolute left-1 top-1.5 z-20 flex h-6 max-w-[calc(100%-0.5rem)] items-center gap-1.5 rounded-md shadow-sm">
          <CollapsedPreviewIconBox>
            <Files className="h-full w-full shrink-0 text-slate-100" />
          </CollapsedPreviewIconBox>
          {previewDisplayName ? (
            <span className="stream-preview-label-text min-w-0 truncate text-[10px] font-semibold leading-none">
              {previewDisplayName}
            </span>
          ) : null}
        </div>
        <div
          className={`stream-preview-frame relative flex-shrink-0 overflow-hidden rounded-lg border ${
            selected ? 'border-sky-400/90' : 'border-slate-700/70'
          }`}
          style={aggregateFrameStyle}
        >
          <SessionFileActivityCollapsedPreview items={sessionFileActivityItems} />
        </div>
      </button>
    );
  }
  const displayTerminalEntry = displayEntry && isTerminalStream(displayEntry) ? displayEntry : null;
  const shouldRenderTerminalPreview = Boolean(
    displayTerminalEntry ||
    (displayEntry?.appId !== WELL_KNOWN_APP_IDS.FILE &&
      !displayFrameSrc &&
      displayTerminalFramePath)
  );
  if (!displayEntry && !displayFrameSrc && !displayTerminalFramePath) {
    if (!previewDisplayName) {
      return null;
    }
    const scale = emphasized ? EMPHASIZED_SCALE : DEFAULT_SCALE;
    const frameStyle = {
      width: Math.ceil(INNER_WIDTH * scale),
      height: Math.ceil(INNER_HEIGHT * scale),
    };
    return (
      <button
        onClick={onExpand}
        aria-pressed={selected}
        className="stream-preview-card group relative flex flex-shrink-0 items-center overflow-visible rounded-lg transition-all duration-200 focus:outline-none"
      >
        <div className="stream-preview-label pointer-events-none absolute left-1 top-1.5 z-20 flex h-6 max-w-[calc(100%-0.5rem)] items-center gap-1.5 rounded-md shadow-sm">
          <CollapsedPreviewIconBox>
            <MonitorSmartphone className="h-full w-full shrink-0 text-slate-100" />
          </CollapsedPreviewIconBox>
          <span className="stream-preview-label-text min-w-0 truncate text-[10px] font-semibold leading-none">
            {previewDisplayName}
          </span>
        </div>
        <div
          className={`stream-preview-frame relative flex flex-shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-neutral-950 text-white ${
            selected ? 'border-sky-400/90' : 'border-slate-700/70'
          }`}
          style={frameStyle}
        >
          <div className="flex flex-col items-center gap-2 text-[10px] font-semibold uppercase tracking-normal text-white/70">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span>Connecting</span>
          </div>
        </div>
      </button>
    );
  }

  const { appIcon } = displayEntry ?? {};
  const isDesktopPreviewStream = displayEntry ? isDesktopLiveStream(displayEntry) : false;
  const scale = emphasized ? EMPHASIZED_SCALE : DEFAULT_SCALE;
  const previewWidth = Math.ceil(INNER_WIDTH * scale);
  const previewHeight = Math.ceil(INNER_HEIGHT * scale);
  const frameStyle = { width: previewWidth, height: previewHeight };

  if (!displayFrameSrc && !shouldRenderTerminalPreview) {
    if (!previewDisplayName) {
      return null;
    }
    return (
      <CollapsedStreamLoadingPreview
        displayName={previewDisplayName}
        emphasized={emphasized}
        selected={selected}
        onExpand={onExpand}
        appIcon={appIcon}
      />
    );
  }

  return (
    <button
      onClick={onExpand}
      aria-pressed={selected}
      className="stream-preview-card group relative flex flex-shrink-0 items-center overflow-visible rounded-lg transition-all duration-200 focus:outline-none"
    >
      <div className="stream-preview-label pointer-events-none absolute left-1 top-1.5 z-20 flex h-6 max-w-[calc(100%-0.5rem)] items-center gap-1.5 rounded-md shadow-sm">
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
        {previewDisplayName ? (
          <span className="stream-preview-label-text min-w-0 truncate text-[10px] font-semibold leading-none">
            {previewDisplayName}
          </span>
        ) : null}
      </div>
      <div
        className={`stream-preview-frame relative flex-shrink-0 overflow-hidden rounded-lg border ${
          selected ? 'border-sky-400/90' : 'border-slate-700/70'
        }`}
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
            fallback={<CollapsedFrameLoadingState />}
          />
        ) : null}
      </div>
    </button>
  );
});

function CollapsedFrameLoadingState() {
  return (
    <div className="flex h-full w-full items-center justify-center bg-neutral-950 text-white">
      <div className="flex flex-col items-center gap-2 text-[10px] font-semibold uppercase tracking-normal text-white/70">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        <span>Connecting</span>
      </div>
    </div>
  );
}

function CollapsedStreamLoadingPreview({
  displayName,
  emphasized,
  selected,
  onExpand,
  appIcon,
}: {
  displayName: string;
  emphasized: boolean;
  selected: boolean;
  onExpand: () => void;
  appIcon?: string | null;
}) {
  const scale = emphasized ? EMPHASIZED_SCALE : DEFAULT_SCALE;
  const frameStyle = {
    width: Math.ceil(INNER_WIDTH * scale),
    height: Math.ceil(INNER_HEIGHT * scale),
  };
  return (
    <button
      onClick={onExpand}
      aria-pressed={selected}
      className="stream-preview-card group relative flex flex-shrink-0 items-center overflow-visible rounded-lg transition-all duration-200 focus:outline-none"
    >
      <div className="stream-preview-label pointer-events-none absolute left-1 top-1.5 z-20 flex h-6 max-w-[calc(100%-0.5rem)] items-center gap-1.5 rounded-md shadow-sm">
        <CollapsedPreviewIconBox>
          <ToolPillIcon
            src={appIcon}
            sizeClassName="h-full w-full"
            fallback={<MonitorSmartphone className="h-full w-full shrink-0 text-slate-100" />}
            className="rounded-sm"
          />
        </CollapsedPreviewIconBox>
        <span className="stream-preview-label-text min-w-0 truncate text-[10px] font-semibold leading-none">
          {displayName}
        </span>
      </div>
      <div
        className={`stream-preview-frame relative flex flex-shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-neutral-950 text-white ${
          selected ? 'border-sky-400/90' : 'border-slate-700/70'
        }`}
        style={frameStyle}
      >
        <div className="flex flex-col items-center gap-2 text-[10px] font-semibold uppercase tracking-normal text-white/70">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          <span>Connecting</span>
        </div>
      </div>
    </button>
  );
}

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

function getCollapsedPreviewDisplayName(
  entry: NonNullable<SessionStreamMap[string]> | null | undefined
): string | null {
  if (!entry) {
    return null;
  }
  const record = entry as NonNullable<SessionStreamMap[string]> & {
    displayName?: unknown;
    tabName?: unknown;
  };
  const candidates = [
    record.displayName,
    entry.windowName,
    record.tabName,
    entry.appName,
    entry.streamId,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return null;
}

function SessionFileActivityCollapsedPreview({ items }: { items: SessionFileActivityItem[] }) {
  const visibleItems = items.slice(0, 4);
  const latestItem = items[0];
  return (
    <div className="relative h-full w-full overflow-hidden bg-slate-950 p-3 text-slate-100">
      <div className="absolute inset-x-5 top-4 h-20">
        {visibleItems.map((item, index) => (
          <div
            key={item.stream.streamId}
            className="absolute h-16 w-[78%] rounded-md border border-slate-700/80 bg-slate-900 shadow-lg"
            style={{
              left: `${index * 12}px`,
              top: `${index * 7}px`,
              transform: `rotate(${(index - 1) * 2}deg)`,
              zIndex: visibleItems.length - index,
            }}
          >
            <div className="flex items-center gap-1.5 border-b border-slate-800 px-2 py-1">
              <span className="h-2 w-2 rounded-full bg-sky-400" />
              <span className="truncate text-[10px] font-semibold text-slate-200">
                {item.fileName}
              </span>
            </div>
            <div className="space-y-1 px-2 py-1.5">
              <div className="h-1 w-full rounded bg-slate-700" />
              <div className="h-1 w-4/5 rounded bg-slate-800" />
              <div className="h-1 w-2/3 rounded bg-slate-800" />
            </div>
          </div>
        ))}
      </div>
      <div className="absolute inset-x-3 bottom-3 rounded-md border border-slate-800/90 bg-slate-950/90 p-2 backdrop-blur-sm">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-[11px] font-semibold text-slate-100">
            {items.length} session file{items.length === 1 ? '' : 's'}
          </span>
          <span className="rounded-full bg-slate-800 px-1.5 py-0.5 text-[9px] uppercase tracking-normal text-slate-300">
            {latestItem?.operation ?? 'read'}
          </span>
        </div>
        <div className="mt-1 truncate font-mono text-[10px] text-slate-400">
          {latestItem?.displayPath ?? 'File activity'}
        </div>
      </div>
    </div>
  );
}

function shouldTrustSecureImageLoader(src: string): boolean {
  if (typeof src !== 'string' || src.trim().length === 0) {
    return false;
  }
  return (
    /\/(?:remote-access\/(?:public|workspaces?|user)?(?:\/api)?\/)?session-assets\//i.test(src) ||
    src.startsWith('aglit-ai://session/') ||
    src.startsWith('aglit-ai-dev://session/')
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
  return getVisualFrames(entry).filter(frame => getVisualFrameAssetCandidate(frame) !== null);
}

function getVisualFrameAssetCandidate(frame: VisualFrame): string | null {
  const record = frame as VisualFrame & {
    sessionAssetUri?: unknown;
    url?: unknown;
    localUri?: unknown;
    path?: unknown;
  };
  const candidates = [record.sessionAssetUri, record.path, record.url, record.localUri];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate;
    }
  }
  return null;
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
