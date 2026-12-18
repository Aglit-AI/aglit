import { ChatSurfaceVisibleContext } from './VmDisplayVisibilityContext';
import { AssignedDeviceIcon } from './CurrentDevicePill';
import { deviceDesktopPreviewSource } from './deviceDesktopPreview';
import {
  type ComponentType,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type Ref,
  type RefCallback,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { type TerminalFrame, type VisualFrame, WELL_KNOWN_APP_IDS } from '@aglit-ai/types';
import { Files, Globe2, MonitorSmartphone, Search } from 'lucide-react';

import {
  type SessionStreamMap,
  deriveStreamTargetHints,
  getVisualFrames,
  hasUniqueStreamTargetTuple,
  isTerminalStream,
  streamMatchesTargetTuple,
  useLiveStreamStore,
} from '../../../stores/liveStreamStore';
import { useDocumentVisibility } from '../../../hooks/useDocumentVisibility';
import { useRemoteScopeStore } from '../../../stores/remoteScopeStore';
import { useRemoteBootstrapStore } from '../../../stores/remoteBootstrapStore';
import { selectScopedConversation, useSessionConversationStore } from '../../../stores/sessionConversationStore';
import { isMobileNativeRuntimeView } from '../../../api/private-native-runtime';
import { getVisualFrameAssetPath } from '../../../utils/visualFrameAsset';
import { isAnySessionAssetUri, SecureImage, resolveSessionAssetSrc } from '../../shared/SecureMedia';
import { StreamAuditDialog } from '../dialog/StreamAuditDialog';
import { DesktopPlatformIcon, normalizeDesktopPlatform } from '../shared/DesktopPlatformIcon';
import { ToolIcon } from '../shared/ToolIcon';
import { resolveStreamTerminalCommand, resolveStreamToolPresentation } from '../shared/streamToolPresentation';
import { StreamPreviewThumbnailFrame } from './StreamPreviewThumbnailFrame';
import { TerminalStreamView } from './LazyTerminalStreamView';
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
import { useNativeDesktopPreviewFrame } from './nativeDesktopPreviewFrame';

interface CollapsedStreamPreviewProps {
  sessionId: string;
  streamId: string;
  stream?: NonNullable<SessionStreamMap[string]> | null;
  onExpand: () => void;
  onOpenAudit?: () => void;
  displayName?: string | null;
  emphasized?: boolean;
  selected?: boolean;
  deviceId?: string | null;
  liveSurfaceTargetRef?: RefCallback<HTMLDivElement>;
  allowLiveWebRtcPreview?: boolean;
  /** Backend-provided cached image for a target without a live stream event yet. */
  previewImageSrc?: string | null;
  /** OS for desktop thumbnails; same Apple/Windows mark as the employee dropdown. */
  platform?: string | null;
}

function StreamPreviewInteractiveCard({
  cardRef,
  children,
  accessibleName,
  onExpand,
  onOpenAudit,
  closed,
  showAuditAction = true,
  selected,
  hidden = false,
}: {
  cardRef?: Ref<HTMLDivElement>;
  children: ReactNode;
  accessibleName?: string;
  onExpand: () => void;
  onOpenAudit?: () => void;
  closed?: boolean;
  showAuditAction?: boolean;
  selected: boolean;
  hidden?: boolean;
}) {
  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target;
    if (target instanceof Element) {
      const control = target.closest('button, a, input, select, textarea, [role="button"]');
      // The card itself is a button. Image and label taps belong to it; only
      // a distinct nested control (such as the audit action) owns its own click.
      if (control && control !== event.currentTarget) {
        return;
      }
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
      ref={cardRef}
      role="button"
      aria-label={accessibleName}
      aria-hidden={hidden || undefined}
      style={hidden ? { position: 'absolute', visibility: 'hidden', pointerEvents: 'none' } : undefined}
      tabIndex={hidden ? -1 : 0}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      aria-pressed={selected}
      className="stream-preview-card group relative flex flex-shrink-0 items-center overflow-hidden rounded-lg transition-all duration-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600"
    >
      {children}
      {closed && showAuditAction ? (
        <button
          type="button"
          data-testid="open-stream-audit"
          className="pointer-events-none absolute left-1 top-1.5 z-20 inline-flex h-6 w-6 items-center justify-center rounded-md bg-slate-950/70 text-slate-100/80 opacity-0 transition-opacity hover:bg-slate-900/85 hover:text-slate-100 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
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

/**
 * Thumbnail for a page stream (Tasks, Projects). The live page draws itself over `frameRef`
 * as a scaled preview; the icon shows until it does.
 */
export function PagePreviewCard({
  label,
  icon: Icon,
  selected,
  onSelect,
  frameRef,
}: {
  label: string;
  icon: ComponentType<{ className?: string }>;
  selected: boolean;
  onSelect: () => void;
  frameRef?: Ref<HTMLDivElement>;
}) {
  return (
    <StreamPreviewInteractiveCard accessibleName={label || 'Open preview'} onExpand={onSelect} selected={selected}>
      <StreamPreviewThumbnailFrame
        label={label}
        icon={<CollapsedPreviewIconBox><Icon className="h-full w-full shrink-0 text-slate-100" /></CollapsedPreviewIconBox>}
        selected={selected}
        style={{ width: Math.ceil(INNER_WIDTH * EMPHASIZED_SCALE), height: COLLAPSED_PREVIEW_HEIGHT }}
        frameRef={frameRef}
      >
        <div className="flex h-full w-full items-center justify-center bg-white">
          <Icon className="h-8 w-8 text-slate-500" />
        </div>
      </StreamPreviewThumbnailFrame>
    </StreamPreviewInteractiveCard>
  );
}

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

// The tray can contain many previews. Share one observer that also respects its scroll clipping.
const deferredStreamFrameCallbacks = new WeakMap<Element, (visible: boolean) => void>();
let deferredStreamFrameObserver: IntersectionObserver | undefined;

// Observe the card, not just its image. A clipped card must release its
// terminal, live surface and frame loaders while retaining its scroll slot.
function usePreviewVisibility() {
  const documentVisible = useDocumentVisibility();
  const surfaceVisible = useContext(ChatSurfaceVisibleContext);
  const [inView, setInView] = useState(() => typeof IntersectionObserver === 'undefined');
  const cardRef = useCallback((card: HTMLDivElement | null) => {
    if (!card || typeof IntersectionObserver === 'undefined') return;
    const observer = deferredStreamFrameObserver ??= new IntersectionObserver(entries => {
      for (const entry of entries) {
        deferredStreamFrameCallbacks.get(entry.target)?.(
          entry.isIntersecting && entry.intersectionRect.width > 0 && entry.intersectionRect.height > 0
        );
      }
    }, { threshold: [0, 0.0001] });
    deferredStreamFrameCallbacks.set(card, setInView);
    observer.observe(card);
    return () => {
      observer.unobserve(card);
      deferredStreamFrameCallbacks.delete(card);
    };
  }, []);
  return { cardRef, visible: surfaceVisible && documentVisible && inView };
}

export const CollapsedStreamPreview = memo(function CollapsedStreamPreview({
  sessionId,
  streamId,
  stream,
  onExpand,
  onOpenAudit,
  displayName,
  emphasized = false,
  selected = false,
  deviceId,
  liveSurfaceTargetRef,
  allowLiveWebRtcPreview = true,
  previewImageSrc,
  platform,
}: CollapsedStreamPreviewProps) {
  const { cardRef, visible } = usePreviewVisibility();
  const [localAuditOpen, setLocalAuditOpen] = useState(false);
  const active = visible || localAuditOpen;
  const storedLiveEntry = useLiveStreamStore(
    useCallback(state => active ? state.streams[sessionId]?.[streamId] ?? null : null, [active, sessionId, streamId])
  );
  // Remote hydration can provide a normalized backend stream before the local live-stream store
  // receives its first event. Keep store updates authoritative once present, but do not discard
  // the backend object and regress the selected card to an inert placeholder in that interval.
  const liveEntry = active ? storedLiveEntry ?? stream ?? null : null;
  const previewEntry = useLiveStreamStore(
    useCallback(
      state => {
        if (!active) return null;
        return resolveCollapsedPreviewEntry(state.streams, sessionId, liveEntry, streamId);
      },
      [active, liveEntry, sessionId, streamId]
    )
  );
  const sessionFileActivityStreams = useLiveStreamStore(
    useCallback(
      state =>
        active && isSessionFileActivityStreamId(streamId) ? (state.streams[sessionId] ?? null) : null,
      [active, sessionId, streamId]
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

  const stableCacheKey = JSON.stringify([deviceId ?? null, sessionId, streamId]);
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
  const remoteDeviceId = useRemoteScopeStore(state => state.deviceId);
  const liveVideoScope = JSON.stringify([sessionId, streamId, deviceId, liveEntry?.employeeId]);
  const [readyLiveVideoScope, setReadyLiveVideoScope] = useState<string | null>(null);
  const onPreviewFrameReady = useCallback(() => setReadyLiveVideoScope(liveVideoScope), [liveVideoScope]);
  const liveSurfaceNodeRef = useRef<HTMLDivElement | null>(null);
  const [liveSurfaceNode, setLiveSurfaceNode] = useState<HTMLDivElement | null>(null);
  const bindLiveSurfaceTarget = useCallback((node: HTMLDivElement | null) => {
    liveSurfaceNodeRef.current = node;
    setLiveSurfaceNode(node);
    setReadyLiveVideoScope(null);
    liveSurfaceTargetRef?.(node);
  }, [liveSurfaceTargetRef, liveVideoScope]);
  useEffect(() => {
    if (!liveSurfaceNode) return;
    const checkVideo = (video: EventTarget | null) => {
      if (liveSurfaceNodeRef.current !== liveSurfaceNode ||
          !(video instanceof HTMLVideoElement) || !liveSurfaceNode.contains(video) ||
          video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
          video.videoWidth <= 0 || video.videoHeight <= 0) return;
      onPreviewFrameReady();
    };
    const onVideoFrame = (event: Event) => checkVideo(event.target);
    const checkAttachedVideo = () => liveSurfaceNode.querySelectorAll('video').forEach(checkVideo);
    // The persistent live pane can portal an already-decoded video into this
    // exact target. Listen on its native DOM ownership, not a shared image cache.
    checkAttachedVideo();
    const observer = new MutationObserver(checkAttachedVideo);
    observer.observe(liveSurfaceNode, { childList: true, subtree: true });
    for (const event of ['loadeddata', 'playing', 'resize']) liveSurfaceNode.addEventListener(event, onVideoFrame, true);
    return () => {
      observer.disconnect();
      for (const event of ['loadeddata', 'playing', 'resize']) liveSurfaceNode.removeEventListener(event, onVideoFrame, true);
    };
  }, [liveSurfaceNode, onPreviewFrameReady]);

  useEffect(() => {
    stablePreviewFrameSrcRef.current = stablePreviewFrameSrc;
  }, [stablePreviewFrameSrc]);

  const latestFramePath = previewFrame ? getRenderableVisualFrameAssetPath(previewFrame) : null;
  useEffect(() => {
    if (terminalFrame?.path) {
      setStableTerminalFramePath(terminalFrame.path);
    }
  }, [terminalFrame?.path]);

  const previewFrameSrc = latestFramePath
    ? (resolveSessionAssetSrc([latestFramePath], {
        hostFileContext: {
          employeeId: previewEntry?.employeeId,
          sessionId: previewEntry?.sessionId,
        },
      }) ?? latestFramePath)
    : undefined;
  useEffect(() => {
    if (!visible || !previewFrameSrc) {
      return;
    }
    let cancelled = false;
    const commitLoadedFrame = () => {
      if (cancelled) {
        return;
      }
      stablePreviewFrameSrcRef.current = previewFrameSrc;
      setStablePreviewFramePath(latestFramePath ?? previewFrameSrc);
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
      image.onload = image.onerror = null;
      image.removeAttribute('src');
    };
  }, [visible, latestFramePath, previewFrameSrc, stableCacheKey]);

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

  const devicePreviewEntry = liveEntry ?? previewEntry;
  const streamDeviceId = devicePreviewEntry?.registeredDeviceId ?? deviceId;
  const nativeDesktopPreviewSrc = useNativeDesktopPreviewFrame(streamDeviceId,
    visible && (streamId.startsWith('participant-desktop:') ||
      (isDesktopLiveStream(liveEntry) && liveEntry.status === 'running')));
  const devicePreviewId = streamDeviceId ?? useRemoteScopeStore.getState().deviceId;
  const deviceDesktopPreviewSrc = deviceDesktopPreviewSource(devicePreviewId,
    devicePreviewEntry?.sessionId ?? sessionId, isDesktopLiveStream(devicePreviewEntry),
    [previewImageSrc, stablePreviewFrameSrc, previewFrameSrc]);
  const deviceOnlyDesktop = Boolean(deviceDesktopPreviewSrc);
  // Device snapshots use device admission; synthetic stream IDs are not chat assets.
  const displayFrameSrc = (deviceOnlyDesktop
    ? [nativeDesktopPreviewSrc, deviceDesktopPreviewSrc, previewImageSrc?.includes('/stream-only-') ? null : previewImageSrc]
    : [nativeDesktopPreviewSrc, previewImageSrc, stablePreviewFrameSrc, previewFrameSrc]
  ).find(src => src && src !== failedPreviewFrameSrc) ?? null;
  // Backend thumbnail versions must not reuse an unrelated stream-frame cache entry.
  const displayFrameAssetId = displayFrameSrc === nativeDesktopPreviewSrc || displayFrameSrc === previewImageSrc
    ? displayFrameSrc
    : displayFrameSrc === stablePreviewFrameSrc
      ? stablePreviewFramePath
      : displayFrameSrc === previewFrameSrc ? latestFramePath : displayFrameSrc;
  const displayTerminalFramePath = terminalFrame?.path ?? stableTerminalFramePath;
  useEffect(() => {
    if (!visible || !displayTerminalFramePath) {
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
  }, [visible, displayTerminalFramePath, remoteScopeAuthReady]);

  const displayEntry = liveEntry ?? previewEntry;
  const desktopDeviceId = displayEntry?.registeredDeviceId ?? deviceId;
  const desktopComputer = useRemoteBootstrapStore(state =>
    state.remoteHeaderDevices.find(device => device.deviceId === desktopDeviceId)
  );
  const devicePlatform = desktopComputer?.platform;
  const toolExecutions = useSessionConversationStore(
    useCallback(state => active ? selectScopedConversation(state.conversations, sessionId, {
      deviceId: desktopDeviceId ?? remoteDeviceId,
      employeeId: displayEntry?.employeeId,
    })?.toolExecutions : undefined, [active, sessionId, desktopDeviceId, remoteDeviceId, displayEntry?.employeeId])
  );
  const previewPresentation = useMemo(
    () => resolveStreamToolPresentation(displayEntry?.streamId ?? streamId, toolExecutions ?? []),
    [displayEntry?.streamId, streamId, toolExecutions]
  );
  const targetAvailability = displayEntry?.targetAvailability;
  const rawClosedPreview = targetAvailability === 'unavailable' ||
    (targetAvailability === undefined && (displayEntry?.status === 'ended' || displayEntry?.status === 'error'));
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
  const scale = emphasized ? EMPHASIZED_SCALE : DEFAULT_SCALE;
  const previewWidth = Math.ceil(INNER_WIDTH * scale);
  if (!active) {
    return (
      <StreamPreviewInteractiveCard
        cardRef={cardRef}
        accessibleName={displayName || 'Open preview'}
        onExpand={onExpand}
        selected={selected}
      >
        <StreamPreviewThumbnailFrame style={{ width: previewWidth, height: COLLAPSED_PREVIEW_HEIGHT }}>
          {null}
        </StreamPreviewThumbnailFrame>
      </StreamPreviewInteractiveCard>
    );
  }
  const showAuditAction = Boolean(displayEntry && !isTerminalStream(displayEntry));
  const desktopDeviceName = isDesktopLiveStream(displayEntry) || streamId.startsWith('participant-desktop:')
    ? desktopComputer?.deviceName?.trim() : null;
  const nativeBrowserDevice = displayEntry?.appId === 'app.aglit.mobile-browser' && displayEntry.captureTransport === 'native-screenshot-frames'
    ? displayEntry : null;
  const resolvedPreviewDisplayName = desktopDeviceName || normalizeCollapsedPreviewDisplayName(nativeBrowserDevice?.displayName) || (previewImageSrc
    ? normalizeCollapsedPreviewDisplayName(displayName)
    : getCollapsedPreviewDisplayName(displayEntry, displayName));
  const previewDisplayName = resolvedPreviewDisplayName;
  if (isSessionFileActivityStreamId(streamId) && sessionFileActivityItems.length > 0) {
    const aggregateScale = emphasized ? EMPHASIZED_SCALE : DEFAULT_SCALE;
    const aggregateFrameStyle = {
      width: Math.ceil(INNER_WIDTH * aggregateScale),
      height: COLLAPSED_PREVIEW_HEIGHT,
    };
    return (
      <StreamPreviewInteractiveCard cardRef={cardRef} onExpand={onExpand} selected={selected}>
        <StreamPreviewThumbnailFrame
          label={previewDisplayName}
          availability={targetAvailability}
          icon={
            <CollapsedPreviewIconBox>
              <Files className="h-full w-full shrink-0 text-slate-100" />
            </CollapsedPreviewIconBox>
          }
          selected={selected}
          style={aggregateFrameStyle}
        >
          <SessionFileActivityCollapsedPreview
            items={sessionFileActivityItems}
            onSelectFile={onExpand}
          />
        </StreamPreviewThumbnailFrame>
      </StreamPreviewInteractiveCard>
    );
  }
  const displayTerminalEntry = displayEntry && isTerminalStream(displayEntry) ? displayEntry : null;
  const shouldRenderTerminalPreview = Boolean(displayTerminalEntry);
  const terminalCommand = resolveStreamTerminalCommand(
    displayEntry?.streamId ?? streamId, toolExecutions ?? []
  );
  const displayTerminalContent = terminalCommand ?? terminalContent ?? '';
  const streamEnded = displayEntry?.status === 'ended';
  const terminalPreviewPlaceholder = (
    <CollapsedFramePlaceholder
      loading={!isClosedPreview} ended={streamEnded}
    />
  );
  const hideEmptyPreview = !shouldRenderTerminalPreview
    && !displayFrameSrc && readyLiveVideoScope !== liveVideoScope;
  if (!displayEntry && !displayFrameSrc && !displayTerminalFramePath) {
    return null;
  }

  const { appIcon } = displayEntry ?? {};
  const resolvedToolId = resolveCollapsedPreviewToolId(displayEntry);
  const isDesktopPreviewStream =
    displayEntry
      ? isDesktopLiveStream(displayEntry)
      : streamId.startsWith('participant-desktop:') || Boolean(platform);
  const isNativeDesktopPreview = isMobileNativeRuntimeView() && isDesktopPreviewStream;
  const desktopOsIcon = (
    <CollapsedDesktopOsIcon
      platform={displayEntry?.desktopPlatform ?? platform ?? devicePlatform}
      className="h-full w-full shrink-0 text-slate-100"
    />
  );
  const previewIcon = (
    <CollapsedPreviewIconBox>
      {isDesktopPreviewStream ? (
        desktopOsIcon
      ) : nativeBrowserDevice?.appIcon ? (
        <AssignedDeviceIcon src={nativeBrowserDevice.appIcon} className="h-full w-full" />
      ) : previewPresentation ? (
        <ToolIcon
          presentation={previewPresentation}
          src={appIcon}
          iconClassName="h-full w-full rounded-sm"
          glyphClassName="h-full w-full shrink-0 text-slate-100"
        />
      ) : (
        <ToolIcon
          src={appIcon}
          toolPresentation={resolvedToolId ? { resolvedToolId, appIcon: null } : null}
          iconClassName="h-full w-full rounded-sm"
          glyphClassName="h-full w-full shrink-0 text-slate-100"
          fallback={displayEntry?.type === 'browser' ? (
            <Globe2 className="h-full w-full shrink-0 text-slate-100" aria-hidden="true" />
          ) : (
            <MonitorSmartphone className="h-full w-full shrink-0 text-slate-100" />
          )}
        />
      )}
    </CollapsedPreviewIconBox>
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
    displayEntry && !isBrowserPreviewStream(displayEntry) && !isNativeDesktopPreview
      ? shouldRenderLiveWebRtcPreview || Boolean(liveSurfaceTargetRef)
      : false;
  const frameStyle = { width: previewWidth, height: COLLAPSED_PREVIEW_HEIGHT,
    ...(isNativeDesktopPreview ? { backgroundColor: '#0a0a0a' } : {}) };
  const openAudit = onOpenAudit ?? (() => setLocalAuditOpen(true));
  const localAuditDialog =
    localAuditOpen && displayEntry ? (
      <StreamAuditDialog
        isOpen
        stream={displayEntry}
        sessionId={displayEntry.sessionId ?? sessionId}
        employeeId={displayEntry.employeeId}
        deviceId={deviceId}
        onClose={() => setLocalAuditOpen(false)}
      />
    ) : null;

  const previewAction = isClosedPreview ? 'Stream ended' : isDesktopPreviewStream ? 'Open desktop' :
    displayTerminalEntry ? 'Open terminal' : displayEntry && isBrowserPreviewStream(displayEntry)
      ? 'Open browser preview' : 'Open stream preview';
  const previewName = previewDisplayName ? `${previewAction}, ${previewDisplayName}` : previewAction;
  if (visible && useLivePreviewSurface && displayEntry) {
    return (
      <>
        <StreamPreviewInteractiveCard cardRef={cardRef}
          accessibleName={previewName}
          onExpand={onExpand}
          onOpenAudit={openAudit}
          closed={isClosedPreview}
          showAuditAction={showAuditAction}
          selected={selected}
          hidden={hideEmptyPreview}
        >
          <StreamPreviewThumbnailFrame
            label={previewDisplayName}
            availability={targetAvailability}
            icon={previewIcon}
            selected={selected}
            style={frameStyle}
            liveControls
          >
            {liveSurfaceTargetRef ? (
              <div ref={bindLiveSurfaceTarget} className="h-full w-full overflow-hidden" />
            ) : (
              <WebRTCLiveStreamWindow
                event={displayEntry}
                allowPreviewWebRtc={selected}
                attachmentSessionId={displayEntry.sessionId ?? sessionId}
                deviceId={deviceId}
                variant="preview"
                compact
                borderless
                showControls={false}
                showFooter={false}
                suppressInteractionBlockedNotice
                suppressStatusOverlay
                onPreviewFrameReady={onPreviewFrameReady}
                className="h-full w-full overflow-hidden border-0 bg-transparent shadow-none"
              />
            )}
          </StreamPreviewThumbnailFrame>
        </StreamPreviewInteractiveCard>
        {localAuditDialog}
      </>
    );
  }

  return (
    <>
      <StreamPreviewInteractiveCard cardRef={cardRef}
        accessibleName={previewName}
        onExpand={onExpand}
        onOpenAudit={openAudit}
        closed={isClosedPreview}
        showAuditAction={showAuditAction}
        selected={selected}
        hidden={hideEmptyPreview}
      >
        <StreamPreviewThumbnailFrame
          label={previewDisplayName}
          availability={targetAvailability}
          icon={previewIcon}
          selected={selected}
          style={frameStyle}
        >
          {!visible ? null : shouldRenderTerminalPreview ? (
            <TerminalStreamView
              loadingFallback={terminalPreviewPlaceholder}
              compactEmptyFallback={terminalPreviewPlaceholder}
              content={displayTerminalContent}
              className="h-full w-full [&_pre]:text-[8px] [&_pre]:leading-[10px]"
              variant="compact"
              thumbnailCommand={terminalCommand}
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
              key={stableCacheKey}
              src={displayFrameSrc}
              retainPreviousImageFor={stableCacheKey}
              loading="eager"
              assetId={displayFrameAssetId ?? undefined}
              alt=""
              onError={() => setFailedPreviewFrameSrc(displayFrameSrc)}
              draggable={false}
              className="h-full w-full object-contain"
              fallback={<CollapsedFramePlaceholder desktop={isDesktopPreviewStream && !isClosedPreview} />}
            />
          ) : (
            <CollapsedFramePlaceholder
              desktop={isDesktopPreviewStream && !isClosedPreview}
              ended={streamEnded}
            />
          )}
        </StreamPreviewThumbnailFrame>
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
    return selected && !getLatestRenderableVisualFrame(entry);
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

function CollapsedFramePlaceholder({ desktop = false, loading = false, ended = false }: {
  desktop?: boolean;
  loading?: boolean;
  ended?: boolean;
}) {
  return (
    <div
      data-testid="collapsed-preview-loading"
      className="flex h-full w-full items-center justify-center bg-neutral-950 text-white"
    >
      <div className="flex flex-col items-center gap-2 text-[10px] font-semibold uppercase tracking-normal text-white/70">
        <MonitorSmartphone className="h-4 w-4" aria-hidden="true" />
        <span>{ended ? 'Stream ended' : loading ? 'Loading preview' : desktop ? 'Open desktop' : 'Preview unavailable'}</span>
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
      openAnnotation?.displayName,
      entry.windowName,
      openAnnotation?.toolReason,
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
  if (!trimmed) {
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
    <div className="flex h-full w-full flex-col overflow-hidden tool-preview-raised tool-preview-text">
      <div className="flex items-center gap-1 border-b tool-preview-border px-1.5 py-1 text-[9px] font-medium leading-4 tool-preview-secondary">
        <Files className="h-3 w-3 tool-preview-secondary" />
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
            className="flex w-full min-w-0 items-center gap-1 border-b tool-preview-border tool-preview-surface px-1 py-0.5 text-left tool-preview-hover-raised"
            title={item.filePath}
          >
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-sm ${getCollapsedOperationClassName(
                item.operation
              )}`}
            />
            <span className="min-w-0 flex-1 overflow-hidden whitespace-nowrap text-left font-mono text-[8px] leading-3 tool-preview-text">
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
    isAnySessionAssetUri(src)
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

  if (getLatestRenderableVisualFrame(exactEntry)) {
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
      return getLatestRenderableVisualFrame(candidate) !== null;
    });
    const tupleMatch = visualCandidates.find(candidate =>
      streamMatchesTargetTuple(candidate, hints)
    );
    if (tupleMatch) {
      return tupleMatch;
    }
  }

  return exactEntry;
}

function getRenderableVisualFrameAssetPath(frame: VisualFrame): string | null {
  const candidate = getVisualFrameAssetPath(frame);
  return candidate && isRenderableVisualFrameSrc(candidate) ? candidate.trim() : null;
}

// The stream store replaces the frame array when its history changes.
const latestVisualFrameByHistory = new WeakMap<
  NonNullable<SessionStreamMap[string]['frames']>,
  VisualFrame | null
>();

function getLatestRenderableVisualFrame(entry: SessionStreamMap[string]): VisualFrame | null {
  const { frames } = entry;
  if (!frames?.length) return null;
  const cached = latestVisualFrameByHistory.get(frames);
  if (cached !== undefined) return cached;

  let latest: VisualFrame | null = null;
  for (const frame of getVisualFrames(entry)) {
    if ((!latest || frame.timestamp > latest.timestamp) && getRenderableVisualFrameAssetPath(frame)) {
      latest = frame;
    }
  }
  latestVisualFrameByHistory.set(frames, latest);
  return latest;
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
