import {
  type ReactNode,
  type RefCallback,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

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
import { WebRTCLiveStreamWindow } from './WebRTCLiveStreamWindow';
import { isRenderableVisualFrameSrc } from './frameSrcSelection';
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
import { readPreservedWebRtcFrame } from './webRtcPreservedFrameCache';

interface CollapsedStreamPreviewProps {
  sessionId: string;
  streamId: string;
  stream?: NonNullable<SessionStreamMap[string]> | null;
  onExpand: () => void;
  displayName?: string | null;
  emphasized?: boolean;
  selected?: boolean;
  workspaceId?: string | null;
  deviceId?: string | null;
  liveSurfaceTargetRef?: RefCallback<HTMLDivElement>;
}

const INNER_WIDTH = 260;
const INNER_HEIGHT = 150;
const DEFAULT_SCALE = 0.74;
const EMPHASIZED_SCALE = 0.92;
const COLLAPSED_PREVIEW_HEIGHT = Math.ceil(INNER_HEIGHT * DEFAULT_SCALE);
const ICON_BOX_SIZE_PX = 14;
const stableCollapsedPreviewFrames = new Map<string, { path: string; src: string | null }>();

// Inner dimensions - sized to the viewport at the given scale

export const CollapsedStreamPreview = memo(function CollapsedStreamPreview({
  sessionId,
  streamId,
  stream,
  onExpand,
  displayName,
  emphasized = false,
  selected = false,
  workspaceId,
  deviceId,
  liveSurfaceTargetRef,
}: CollapsedStreamPreviewProps) {
  const storedLiveEntry = useLiveStreamStore(
    useCallback(state => state.streams[sessionId]?.[streamId] ?? null, [sessionId, streamId])
  );
  // Remote hydration can provide a normalized backend stream before the local live-stream store
  // receives its first event. Keep store updates authoritative once present, but do not discard
  // the backend object and regress the selected card to an inert placeholder in that interval.
  const liveEntry = storedLiveEntry ?? stream ?? null;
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
  const cachedStableFrame = getCachedStablePreviewFrame(stableCacheKey);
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

  const preservedWebRtcFrame = readPreservedWebRtcFrame(stableCacheKey);
  const displayFrameSrc =
    stablePreviewFrameSrc ??
    (failedPreviewFrameSrc === previewFrameSrc ? null : previewFrameSrc) ??
    preservedWebRtcFrame?.dataUrl ??
    null;
  const displayFrameAssetId = stablePreviewFrameSrc ? stablePreviewFramePath : latestFramePath;
  const displayTerminalFramePath = terminalFrame?.path ?? stableTerminalFramePath;
  useEffect(() => {
    if (!displayTerminalFramePath) {
      setTerminalContent(null);
      return;
    }
    let cancelled = false;
    setTerminalContent(null);
    void loadTerminalContent(displayTerminalFramePath).then(content => {
      if (cancelled) {
        return;
      }
      const nextContent = capTerminalPreviewContent(content);
      if (hasVisibleTerminalText(nextContent)) {
        setTerminalContent(nextContent);
      } else {
        setTerminalContent(null);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [displayTerminalFramePath, remoteScopeAuthReady]);

  const displayEntry = liveEntry ?? previewEntry;
  const previewDisplayName =
    displayEntry && isTerminalStream(displayEntry)
      ? getCollapsedPreviewDisplayName(displayEntry)
      : ((typeof displayName === 'string' && displayName.trim().length > 0
          ? displayName.trim()
          : null) ?? getCollapsedPreviewDisplayName(displayEntry));
  if (isSessionFileActivityStreamId(streamId) && sessionFileActivityItems.length > 0) {
    const aggregateScale = emphasized ? EMPHASIZED_SCALE : DEFAULT_SCALE;
    const aggregateFrameStyle = {
      width: Math.ceil(INNER_WIDTH * aggregateScale),
      height: COLLAPSED_PREVIEW_HEIGHT,
    };
    return (
      <button
        onClick={onExpand}
        aria-pressed={selected}
        className="stream-preview-card group relative flex flex-shrink-0 items-center overflow-hidden rounded-lg transition-all duration-200 focus:outline-none"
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
          className={`stream-preview-frame pointer-events-none relative flex-shrink-0 overflow-hidden rounded-lg border ${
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
  const shouldRenderTerminalPreview = Boolean(displayTerminalEntry);
  if (!displayEntry && !displayFrameSrc && !displayTerminalFramePath) {
    if (!previewDisplayName) {
      return null;
    }
    const scale = emphasized ? EMPHASIZED_SCALE : DEFAULT_SCALE;
    const frameStyle = {
      width: Math.ceil(INNER_WIDTH * scale),
      height: COLLAPSED_PREVIEW_HEIGHT,
    };
    return (
      <button
        onClick={onExpand}
        aria-pressed={selected}
        className="stream-preview-card group relative flex flex-shrink-0 items-center overflow-hidden rounded-lg transition-all duration-200 focus:outline-none"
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
          className={`stream-preview-frame pointer-events-none relative flex flex-shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-neutral-950 text-white ${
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
  const shouldRenderLiveWebRtcPreview = displayEntry
    ? shouldUseCollapsedWebRtcPreview(displayEntry, selected)
    : false;
  const scale = emphasized ? EMPHASIZED_SCALE : DEFAULT_SCALE;
  const previewWidth = Math.ceil(INNER_WIDTH * scale);
  const frameStyle = { width: previewWidth, height: COLLAPSED_PREVIEW_HEIGHT };

  if ((shouldRenderLiveWebRtcPreview || liveSurfaceTargetRef) && displayEntry) {
    return (
      <button
        onClick={onExpand}
        aria-pressed={selected}
        className="stream-preview-card group relative flex flex-shrink-0 items-center overflow-hidden rounded-lg transition-all duration-200 focus:outline-none"
      >
        <div className="stream-preview-label pointer-events-none absolute left-1 top-1.5 z-20 flex h-6 max-w-[calc(100%-0.5rem)] items-center gap-1.5 rounded-md shadow-sm">
          {isDesktopPreviewStream ? (
            <CollapsedPreviewIconBox>
              <DevicePlatformIcon
                platform={normalizeDesktopPlatform(displayEntry.desktopPlatform)}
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
          className={`stream-preview-frame stream-preview-live-controls relative flex-shrink-0 overflow-hidden rounded-lg border ${
            selected ? 'border-sky-400/90' : 'border-slate-700/70'
          }`}
          style={frameStyle}
        >
          {liveSurfaceTargetRef ? (
            <div ref={liveSurfaceTargetRef} className="h-full w-full overflow-hidden" />
          ) : (
            <WebRTCLiveStreamWindow
              event={displayEntry}
              allowPreviewWebRtc={isDesktopPreviewStream && selected}
              attachmentSessionId={displayEntry.sessionId ?? sessionId}
              workspaceId={workspaceId}
              deviceId={deviceId}
              variant="preview"
              compact
              borderless
              showControls={false}
              showFooter={false}
              suppressInteractionBlockedNotice
              suppressStatusOverlay
              className="h-full w-full overflow-hidden border-0 bg-transparent shadow-none"
            />
          )}
        </div>
      </button>
    );
  }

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
      className="stream-preview-card group relative flex flex-shrink-0 items-center overflow-hidden rounded-lg transition-all duration-200 focus:outline-none"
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
        className={`stream-preview-frame pointer-events-none relative flex-shrink-0 overflow-hidden rounded-lg border ${
          selected ? 'border-sky-400/90' : 'border-slate-700/70'
        }`}
        style={frameStyle}
      >
        {shouldRenderTerminalPreview ? (
          <TerminalStreamView
            content={terminalContent || ''}
            className="h-full w-full"
            variant="compact"
            title={previewDisplayName ?? 'Terminal'}
            autoScroll
            disableScroll
            streamId={previewEntry?.streamId ?? streamId}
            autoFocusTerminal={false}
            hideFromAccessibility
            onExpand={onExpand}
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

function shouldUseCollapsedWebRtcPreview(
  entry: NonNullable<SessionStreamMap[string]>,
  selected: boolean
): boolean {
  const type = typeof entry.type === 'string' ? entry.type.trim().toLowerCase() : '';
  const appId = typeof entry.appId === 'string' ? entry.appId.trim().toLowerCase() : '';
  const isBrowserPreview =
    type === 'browser' ||
    appId === 'browser' ||
    /(?:chrome|safari|firefox|edge|brave|opera)/.test(appId);

  // Browser and desktop thumbnails are often present in several restored chat tabs. Only the
  // selected card should own a WebRTC peer; unselected cards retain their stable persisted frame.
  // This also prevents a disconnected thumbnail peer from replacing a usable frame with a blank
  // surface after the stream has been open for a while.
  if (entry.appId === WELL_KNOWN_APP_IDS.DESKTOP || isBrowserPreview) {
    return selected;
  }
  return false;
}

function getCachedStablePreviewFrame(
  cacheKey: string
): { path: string; src: string | null } | null {
  const cached = stableCollapsedPreviewFrames.get(cacheKey) ?? null;
  if (!cached) {
    return null;
  }
  const cachedSrc = cached.src ?? cached.path;
  if (!isRenderableVisualFrameSrc(cachedSrc)) {
    stableCollapsedPreviewFrames.delete(cacheKey);
    return null;
  }
  return cached;
}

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
    height: COLLAPSED_PREVIEW_HEIGHT,
  };
  return (
    <button
      onClick={onExpand}
      aria-pressed={selected}
      className="stream-preview-card group relative flex flex-shrink-0 items-center overflow-hidden rounded-lg transition-all duration-200 focus:outline-none"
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
        className={`stream-preview-frame pointer-events-none relative flex flex-shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-neutral-950 text-white ${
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
  if (entry.appId === WELL_KNOWN_APP_IDS.DESKTOP) {
    return 'Desktop';
  }
  if (isTerminalStream(entry)) {
    const terminalRecord = entry as NonNullable<SessionStreamMap[string]> & {
      displayName?: unknown;
      annotations?: Array<Record<string, unknown>>;
    };
    const terminalAnnotations = (
      entry as unknown as { annotations?: Array<Record<string, unknown>> }
    ).annotations;
    const openAnnotation = terminalAnnotations?.find(annotation => annotation.action === 'open');
    const terminalCandidates = [
      terminalRecord.displayName,
      openAnnotation?.toolReason,
      openAnnotation?.displayName,
      entry.windowName,
      entry.appName,
    ];
    for (const candidate of terminalCandidates) {
      const safeName = normalizeCollapsedPreviewDisplayName(candidate);
      if (safeName && !isTerminalPathLabel(safeName) && safeName.toLowerCase() !== 'terminal') {
        return safeName;
      }
    }
    return 'Terminal';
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
    const safeName = normalizeCollapsedPreviewDisplayName(candidate);
    if (safeName) {
      return safeName;
    }
  }
  return null;
}

function isTerminalPathLabel(value: string): boolean {
  return /^(?:~|\/|[a-z]:[\\/])/i.test(value) || value.includes('/Users/');
}

function normalizeCollapsedPreviewDisplayName(candidate: unknown): string | null {
  if (typeof candidate !== 'string') {
    return null;
  }
  const trimmed = candidate.replace(/\s+/g, ' ').trim();
  if (!trimmed || trimmed.length > 64) {
    return null;
  }
  if (/[`{}<>]/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function SessionFileActivityCollapsedPreview({ items }: { items: SessionFileActivityItem[] }) {
  const visibleItems = items.slice(0, 9);
  const hiddenCount = Math.max(0, items.length - visibleItems.length);
  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-slate-100 pt-3 text-slate-900">
      <div className="flex items-center gap-1 border-b border-slate-300 px-1 pb-0 text-[8px] font-semibold uppercase tracking-normal text-slate-500">
        <Files className="h-3 w-3 text-slate-500" />
        <span>
          {items.length} file{items.length === 1 ? '' : 's'}
        </span>
      </div>
      <div data-testid="session-file-activity-file-list" className="min-h-0 flex-1 overflow-hidden">
        {visibleItems.map(item => (
          <div
            key={item.stream.streamId}
            className="flex min-w-0 items-center gap-1 border-b border-slate-300 bg-white/80 px-1 py-0"
            title={item.filePath}
          >
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-sm ${getCollapsedOperationClassName(
                item.operation
              )}`}
            />
            <span className="min-w-0 flex-1 overflow-hidden whitespace-nowrap text-left font-mono text-[8px] leading-3 text-slate-700">
              {formatCollapsedFileName(item.displayPath)}
            </span>
          </div>
        ))}
        {hiddenCount > 0 ? (
          <div className="px-1 py-0 text-[8px] font-medium text-slate-500">+{hiddenCount} more</div>
        ) : null}
      </div>
    </div>
  );
}

const formatCollapsedFileName = (value: string, maxLength = 44): string => {
  const fileName = value.split(/[\\/]/).pop() || value;
  return fileName.length <= maxLength ? fileName : `${fileName.slice(0, maxLength - 1)}…`;
};

function getCollapsedOperationClassName(operation: SessionFileActivityItem['operation']): string {
  switch (operation) {
    case 'create':
    case 'insert':
    case 'append':
      return 'bg-emerald-500';
    case 'delete':
      return 'bg-rose-500';
    case 'revert':
      return 'bg-amber-500';
    case 'update':
    case 'replace':
      return 'bg-sky-500';
    case 'read':
    default:
      return 'bg-slate-400';
  }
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
    if (typeof candidate !== 'string') {
      continue;
    }
    if (isRenderableVisualFrameSrc(candidate)) {
      return candidate.trim();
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
