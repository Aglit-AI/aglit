import {
  type KeyboardEvent,
  type MouseEvent,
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
import { Files, Loader2, MonitorSmartphone, Pause, Search } from 'lucide-react';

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
import { getVisualFrameAssetPath } from '../../../utils/visualFrameAsset';
import { SecureImage, resolveSessionAssetSrc } from '../../shared/SecureMedia';
import { ActivityStreamDialog } from '../dialog/ActivityStreamDialog';
import { DesktopPlatformIcon, normalizeDesktopPlatform } from '../shared/DesktopPlatformIcon';
import { ToolIcon } from '../shared/ToolIcon';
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
  onOpenAudit?: () => void;
  displayName?: string | null;
  emphasized?: boolean;
  selected?: boolean;
  workspaceId?: string | null;
  deviceId?: string | null;
  liveSurfaceTargetRef?: RefCallback<HTMLDivElement>;
  allowLiveWebRtcPreview?: boolean;
  /** Backend-provided cached image for a target without a live stream event yet. */
  previewImageSrc?: string | null;
  /** OS for desktop thumbnails; same Apple/Windows mark as the employee dropdown. */
  platform?: string | null;
}

function StreamPreviewInteractiveCard({
  children,
  onExpand,
  onOpenAudit,
  closed,
  showAuditAction = true,
  selected,
}: {
  children: ReactNode;
  onExpand: () => void;
  onOpenAudit?: () => void;
  closed?: boolean;
  showAuditAction?: boolean;
  selected: boolean;
}) {
  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target;
    if (
      target instanceof Element &&
      target !== event.currentTarget &&
      target.closest('button, a, input, select, textarea, [role="button"]')
    ) {
      return;
    }
    onExpand();
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) {
      return;
    }
    event.preventDefault();
    onExpand();
  };

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      aria-pressed={selected}
      className="stream-preview-card group relative flex flex-shrink-0 items-center overflow-hidden rounded-lg transition-all duration-200 focus:outline-none"
    >
      {children}
      {closed ? (
        <div className="absolute left-1 top-1.5 z-20 flex items-center gap-1">
          {showAuditAction ? (
            <button
              type="button"
              data-testid="open-stream-audit"
              className="pointer-events-auto inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-200/45 transition-colors hover:bg-slate-950/70 hover:text-slate-100 focus-visible:bg-slate-950/70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
              title="Open stream audit"
              aria-label="Open stream audit"
              onClick={event => {
                event.stopPropagation();
                (onOpenAudit ?? onExpand)();
              }}
            >
              <Search className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : null}
          <span
            data-testid="terminated-stream-icon"
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-200/40 transition-colors hover:bg-slate-950/70 hover:text-slate-100"
            title="Live stream has been terminated"
            aria-label="Live stream has been terminated"
          >
            <Pause className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
        </div>
      ) : null}
    </div>
  );
}

const INNER_WIDTH = 260;
const INNER_HEIGHT = 150;
const DEFAULT_SCALE = 0.74;
const EMPHASIZED_SCALE = 0.92;
const COLLAPSED_PREVIEW_HEIGHT = Math.ceil(INNER_HEIGHT * DEFAULT_SCALE);
const ICON_BOX_SIZE_PX = 14;
const stableCollapsedPreviewFrames = new Map<string, { path: string; src: string | null }>();

const resolveCollapsedPreviewToolId = (
  entry: NonNullable<SessionStreamMap[string]> | null
): string | null => {
  if (!entry) {
    return null;
  }
  const latestToolId = [...(entry.annotations ?? [])]
    .reverse()
    .find(annotation => typeof annotation.toolId === 'string' && annotation.toolId.trim())?.toolId;
  if (latestToolId) {
    return latestToolId;
  }
  return isTerminalStream(entry) ? 'p1_terminal' : null;
};

// Inner dimensions - sized to the viewport at the given scale

export const CollapsedStreamPreview = memo(function CollapsedStreamPreview({
  sessionId,
  streamId,
  stream,
  onExpand,
  onOpenAudit,
  displayName,
  emphasized = false,
  selected = false,
  workspaceId,
  deviceId,
  liveSurfaceTargetRef,
  allowLiveWebRtcPreview = true,
  previewImageSrc,
  platform,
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
  const [localAuditOpen, setLocalAuditOpen] = useState(false);
  const stablePreviewFrameSrcRef = useRef<string | null>(null);
  const remoteScopeAuthReady = useRemoteScopeStore(state => state.authReady);

  useEffect(() => {
    stablePreviewFrameSrcRef.current = stablePreviewFrameSrc;
  }, [stablePreviewFrameSrc]);

  const latestFramePath = previewFrame ? getRenderableVisualFrameAssetPath(previewFrame) : null;
  useEffect(() => {
    if (latestFramePath) {
      setStablePreviewFramePath(latestFramePath);
    }
  }, [latestFramePath]);

  useEffect(() => {
    if (terminalFrame?.path) {
      setStableTerminalFramePath(terminalFrame.path);
    }
  }, [terminalFrame?.path]);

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
    previewImageSrc ??
    stablePreviewFrameSrc ??
    (failedPreviewFrameSrc === previewFrameSrc ? null : previewFrameSrc) ??
    preservedWebRtcFrame?.dataUrl ??
    null;
  // Backend thumbnail versions must not reuse an unrelated stream-frame cache entry.
  const displayFrameAssetId =
    previewImageSrc ?? (stablePreviewFrameSrc ? stablePreviewFramePath : latestFramePath);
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
  const rawClosedPreview = displayEntry?.status === 'ended' || displayEntry?.status === 'error';
  // Brief status reversals during hydration should not flash the controls on and off.
  const [closedPreviewKey, setClosedPreviewKey] = useState<string | null>(
    rawClosedPreview ? stableCacheKey : null
  );
  useEffect(() => {
    if (rawClosedPreview) {
      setClosedPreviewKey(stableCacheKey);
      return;
    }
    if (closedPreviewKey !== stableCacheKey) {
      return;
    }
    const timeout = window.setTimeout(() => {
      setClosedPreviewKey(current => (current === stableCacheKey ? null : current));
    }, 3000);
    return () => window.clearTimeout(timeout);
  }, [closedPreviewKey, rawClosedPreview, stableCacheKey]);
  const isClosedPreview = rawClosedPreview || closedPreviewKey === stableCacheKey;
  const showAuditAction = Boolean(displayEntry && !isTerminalStream(displayEntry));
  const previewDisplayName = previewImageSrc
    ? normalizeCollapsedPreviewDisplayName(displayName)
    : getCollapsedPreviewDisplayName(displayEntry, displayName);
  if (isSessionFileActivityStreamId(streamId) && sessionFileActivityItems.length > 0) {
    const aggregateScale = emphasized ? EMPHASIZED_SCALE : DEFAULT_SCALE;
    const aggregateFrameStyle = {
      width: Math.ceil(INNER_WIDTH * aggregateScale),
      height: COLLAPSED_PREVIEW_HEIGHT,
    };
    return (
      <StreamPreviewInteractiveCard onExpand={onExpand} selected={selected}>
        <div className="stream-preview-label pointer-events-none absolute bottom-1.5 right-1 z-20 flex h-6 max-w-[calc(100%-0.5rem)] items-center gap-1.5 rounded-md shadow-sm">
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
          <SessionFileActivityCollapsedPreview
            items={sessionFileActivityItems}
            onSelectFile={onExpand}
          />
        </div>
      </StreamPreviewInteractiveCard>
    );
  }
  const displayTerminalEntry = displayEntry && isTerminalStream(displayEntry) ? displayEntry : null;
  const shouldRenderTerminalPreview = Boolean(displayTerminalEntry);
  if (!displayEntry && !displayFrameSrc && !displayTerminalFramePath) {
    return null;
  }

  const { appIcon } = displayEntry ?? {};
  const resolvedToolId = resolveCollapsedPreviewToolId(displayEntry);
  const isDesktopPreviewStream =
    Boolean(platform) || (displayEntry ? isDesktopLiveStream(displayEntry) : false);
  const desktopOsIcon = (
    <CollapsedDesktopOsIcon
      platform={platform ?? displayEntry?.desktopPlatform}
      className="h-full w-full shrink-0 text-slate-100"
    />
  );
  const shouldRenderLiveWebRtcPreview =
    allowLiveWebRtcPreview && displayEntry
      ? shouldUseCollapsedWebRtcPreview(displayEntry, selected)
      : false;
  // Browser cards are navigation thumbnails. The persistent viewer can be connected without
  // having decoded a video frame, and its black surface otherwise covers a valid audit image.
  // Keep the browser viewer mounted for the expanded pane, but paint its collapsed card from
  // the saved frame (or the explicit loading state until one arrives).
  const useLivePreviewSurface =
    displayEntry && !isBrowserPreviewStream(displayEntry)
      ? shouldRenderLiveWebRtcPreview || Boolean(liveSurfaceTargetRef)
      : false;
  const scale = emphasized ? EMPHASIZED_SCALE : DEFAULT_SCALE;
  const previewWidth = Math.ceil(INNER_WIDTH * scale);
  const frameStyle = { width: previewWidth, height: COLLAPSED_PREVIEW_HEIGHT };
  const openAudit = onOpenAudit ?? (() => setLocalAuditOpen(true));
  const localAuditDialog =
    localAuditOpen && displayEntry ? (
      <ActivityStreamDialog
        isOpen
        stream={displayEntry}
        sessionId={displayEntry.sessionId ?? sessionId}
        agentId={displayEntry.agentId}
        workspaceId={workspaceId}
        deviceId={deviceId}
        onClose={() => setLocalAuditOpen(false)}
      />
    ) : null;

  if (useLivePreviewSurface && displayEntry) {
    return (
      <>
        <StreamPreviewInteractiveCard
          onExpand={onExpand}
          onOpenAudit={openAudit}
          closed={isClosedPreview}
          showAuditAction={showAuditAction}
          selected={selected}
        >
          <div className="stream-preview-label pointer-events-none absolute bottom-1.5 right-1 z-20 flex h-6 max-w-[calc(100%-0.5rem)] items-center gap-1.5 rounded-md shadow-sm">
            {isDesktopPreviewStream ? (
              <CollapsedPreviewIconBox>{desktopOsIcon}</CollapsedPreviewIconBox>
            ) : (
              <CollapsedPreviewIconBox>
                <ToolIcon
                  src={appIcon}
                  toolPresentation={resolvedToolId ? { resolvedToolId, appIcon: null } : null}
                  iconClassName="h-full w-full rounded-sm"
                  glyphClassName="h-full w-full shrink-0 text-slate-100"
                  fallback={<MonitorSmartphone className="h-full w-full shrink-0 text-slate-100" />}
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
                allowPreviewWebRtc={selected}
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
        </StreamPreviewInteractiveCard>
        {localAuditDialog}
      </>
    );
  }

  return (
    <>
      <StreamPreviewInteractiveCard
        onExpand={onExpand}
        onOpenAudit={openAudit}
        closed={isClosedPreview}
        showAuditAction={showAuditAction}
        selected={selected}
      >
        <div className="stream-preview-label pointer-events-none absolute bottom-1.5 right-1 z-20 flex h-6 max-w-[calc(100%-0.5rem)] items-center gap-1.5 rounded-md shadow-sm">
          {isDesktopPreviewStream ? (
            <CollapsedPreviewIconBox>{desktopOsIcon}</CollapsedPreviewIconBox>
          ) : (
            <CollapsedPreviewIconBox>
              <ToolIcon
                src={appIcon}
                toolPresentation={resolvedToolId ? { resolvedToolId, appIcon: null } : null}
                iconClassName="h-full w-full rounded-sm"
                glyphClassName="h-full w-full shrink-0 text-slate-100"
                fallback={<MonitorSmartphone className="h-full w-full shrink-0 text-slate-100" />}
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
              showHeader={false}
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
              className={`h-full w-full ${previewImageSrc || isDesktopPreviewStream ? 'object-cover' : 'object-contain'}`}
              fallback={<CollapsedFrameLoadingState />}
            />
          ) : (
            <CollapsedFrameLoadingState />
          )}
        </div>
      </StreamPreviewInteractiveCard>
      {localAuditDialog}
    </>
  );
});

function shouldUseCollapsedWebRtcPreview(
  entry: NonNullable<SessionStreamMap[string]>,
  selected: boolean
): boolean {
  if (entry.status !== 'running') {
    return false;
  }
  // Only the selected desktop card should own a preview peer, and only before an audit frame
  // arrives. Browser cards always use the saved frame or a loading state.
  if (entry.appId === WELL_KNOWN_APP_IDS.DESKTOP) {
    return selected && getRenderableVisualFrames(entry).length === 0;
  }
  return false;
}

function isBrowserPreviewStream(entry: NonNullable<SessionStreamMap[string]>): boolean {
  const type = typeof entry.type === 'string' ? entry.type.trim().toLowerCase() : '';
  const appId = typeof entry.appId === 'string' ? entry.appId.trim().toLowerCase() : '';
  return (
    type === 'browser' ||
    appId === 'browser' ||
    /(?:chrome|safari|firefox|edge|brave|opera)/.test(appId)
  );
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
    <div
      data-testid="collapsed-preview-loading"
      className="flex h-full w-full items-center justify-center bg-neutral-950 text-white"
    >
      <div className="flex flex-col items-center gap-2 text-[10px] font-semibold uppercase tracking-normal text-white/70">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        <span>Connecting</span>
      </div>
    </div>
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
  entry: NonNullable<SessionStreamMap[string]> | null | undefined,
  preferredDisplayName?: string | null
): string | null {
  if (!entry) {
    return null;
  }
  if (entry.appId === WELL_KNOWN_APP_IDS.DESKTOP) {
    return normalizeCollapsedPreviewDisplayName(preferredDisplayName) ?? 'Desktop';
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
    type?: unknown;
  };
  const isBrowserPreview =
    String(record.type ?? '')
      .trim()
      .toLowerCase() === 'browser' ||
    String(entry.appId ?? '')
      .trim()
      .toLowerCase() === 'browser' ||
    /(?:chrome|safari|firefox|edge|brave|opera)/i.test(String(entry.appId ?? ''));
  const candidates = [
    preferredDisplayName,
    record.displayName,
    record.tabName,
    entry.windowName,
    entry.appName,
    entry.streamId,
  ];
  for (const candidate of candidates) {
    const safeName = normalizeCollapsedPreviewDisplayName(candidate);
    if (!safeName) {
      continue;
    }
    if (isBrowserPreview && isInvalidBrowserPreviewTitle(safeName, entry)) {
      continue;
    }
    return safeName;
  }
  return isBrowserPreview ? 'Browser' : null;
}

function isInvalidBrowserPreviewTitle(
  value: string,
  entry: NonNullable<SessionStreamMap[string]>
): boolean {
  if (
    /^(?:🖱️\s*)?clicked(?:\s+selector\b|\s+at\b|\s+\d+(?:\s+\d+)*\b|\s*\()/i.test(value) ||
    /^(?:debug|debugger)\s*:/i.test(value)
  ) {
    return true;
  }

  const normalizedValue = value.toLowerCase();
  return [entry.streamId, entry.windowId, entry.tabId, entry.appId].some(candidate => {
    if (typeof candidate !== 'string' && typeof candidate !== 'number') {
      return false;
    }
    return String(candidate).trim().toLowerCase() === normalizedValue;
  });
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

function SessionFileActivityCollapsedPreview({
  items,
  onSelectFile,
}: {
  items: SessionFileActivityItem[];
  onSelectFile: () => void;
}) {
  const fileListRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const list = fileListRef.current;
    if (!list) {
      return;
    }
    const onWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaX) < Math.abs(event.deltaY)) {
        return;
      }
      let node: HTMLElement | null = list.parentElement;
      while (node) {
        const overflowX = window.getComputedStyle(node).overflowX;
        if (
          (overflowX === 'auto' || overflowX === 'scroll') &&
          node.scrollWidth > node.clientWidth + 1
        ) {
          node.scrollLeft += event.deltaX;
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        node = node.parentElement;
      }
    };
    list.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      list.removeEventListener('wheel', onWheel);
    };
  }, []);
  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-slate-100 text-slate-900">
      <div className="flex items-center gap-1 border-b border-slate-300 px-1.5 py-1 text-[9px] font-medium leading-4 text-slate-500">
        <Files className="h-3 w-3 text-slate-500" />
        <span>
          {items.length} file{items.length === 1 ? '' : 's'} modified
        </span>
      </div>
      <div
        ref={fileListRef}
        data-testid="session-file-activity-file-list"
        className="pointer-events-auto min-h-0 flex-1 overflow-y-auto overscroll-y-contain"
      >
        {items.map(item => (
          <button
            key={item.stream.streamId}
            type="button"
            onClick={onSelectFile}
            className="flex w-full min-w-0 items-center gap-1 border-b border-slate-300 bg-white/80 px-1 py-0.5 text-left hover:bg-white"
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
          </button>
        ))}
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
  return getVisualFrames(entry).filter(frame => getRenderableVisualFrameAssetPath(frame) !== null);
}

function getRenderableVisualFrameAssetPath(frame: VisualFrame): string | null {
  const candidate = getVisualFrameAssetPath(frame);
  return candidate && isRenderableVisualFrameSrc(candidate) ? candidate.trim() : null;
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

function CollapsedDesktopOsIcon({
  platform,
  className,
}: {
  platform?: string | null;
  className?: string;
}) {
  const resolved = normalizeDesktopPlatform(platform);
  if (resolved === 'other') {
    return <MonitorSmartphone className={className} aria-hidden="true" />;
  }
  return <DesktopPlatformIcon platform={resolved} className={className} />;
}
