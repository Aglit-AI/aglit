import { useTypedTranslation } from '@/i18n';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { LiveStream } from '@aglit-ai/types';
import { WELL_KNOWN_APP_IDS, deriveStreamTitle } from '@aglit-ai/types';

import { p1_browserTools, p1_desktopTools } from '../../../generated/tool-client';
import { PREVIEW_FOOTER_HEIGHT } from './LiveStreamWindowFooter';
import { VisualLiveStreamWindow } from './VisualLiveStreamWindow';
import { WebRTCLiveStreamPlayer } from './WebRTCLiveStreamPlayer';
import { WebRtcLiveStreamHeaderControls } from './WebRtcLiveStreamHeaderControls';
import {
  PREVIEW_HEADER_HEIGHT,
  PREVIEW_HEIGHT_BORDERLESS,
  PREVIEW_HEIGHT_SIDE,
  PREVIEW_HEIGHT_SIDE_COMPACT,
  type VisualStreamWindowProps,
} from './live-stream-props';
import { getVisualStreamType } from './useVisualStreamInteraction';
import { useWebRtcLiveStreamInteractions } from './useWebRtcLiveStreamInteractions';
import { useWebRtcLiveStreamViewer } from './useWebRtcLiveStreamViewer';
import { useWebRtcViewerState } from './useWebRtcViewerState';
import { buildDesktopFocusSelectors } from './visualStreamFocus';
import {
  extractNumericId,
  hasVisualStreamInteractionContext,
  resolveBrowserStreamTarget,
  resolveDesktopDisplayId,
  shouldUseDedicatedWebRtcVisualStream,
} from './visualStreamIdentity';
import {
  type RemoteAppWindowTarget,
  type RemoteApplicationInfo,
  formatFooterText,
  getLatestAnnotation,
  getVisualFrames,
  isChromeAppId,
} from './webRtcLiveStreamShared';
import { getWebRtcLiveStreamKey, requestWebRtcRetryForStream } from './webRtcLiveStreamState';

const isMacPlatform = (): boolean => {
  if (typeof navigator === 'undefined') {
    return false;
  }
  return /Mac|iPhone|iPad|iPod/.test(navigator.platform ?? '');
};

const buildBrowserAppFocusSelector = ({
  appId,
  appName,
}: {
  appId?: string | null;
  appName?: string | null;
}): { appId?: string; appName?: string } => {
  const normalizedAppId = typeof appId === 'string' ? appId.trim() : '';
  const normalizedAppName = typeof appName === 'string' ? appName.trim() : '';
  if (!isMacPlatform()) {
    return normalizedAppName ? { appName: normalizedAppName } : { appId: normalizedAppId };
  }
  return normalizedAppId ? { appId: normalizedAppId } : { appName: normalizedAppName };
};

export type WebRTCLiveStreamWindowProps = VisualStreamWindowProps;

export const WebRTCLiveStreamWindow = memo(function WebRTCLiveStreamWindow(
  props: WebRTCLiveStreamWindowProps
) {
  const {
    event,
    browserProfileId,
    variant = 'full',
    fitPreviewToContent = false,
    onClose,
    showControls = true,
    onMouseEvent,
    onScrollEvent,
    onKeyEvent,
    className,
    onChangeStartFrame,
    zIndex,
    compact,
    borderless = false,
    onOpenStream,
    availableVisualStreams,
  } = props;
  const {
    streamId,
    sessionId,
    agentId,
    appId,
    appName,
    windowId,
    windowName,
    frames,
    annotations,
    status,
  } = event;
  const { t } = useTypedTranslation();

  const isPreview = variant === 'preview';
  const sideHeight = compact ? PREVIEW_HEIGHT_SIDE_COMPACT : PREVIEW_HEIGHT_SIDE;
  const basePreviewHeight = sideHeight;
  const previewHeight = borderless ? PREVIEW_HEIGHT_BORDERLESS : basePreviewHeight;
  const containerHeight = previewHeight - 10;
  const previewBodyHeight = borderless
    ? containerHeight
    : containerHeight - PREVIEW_HEADER_HEIGHT - PREVIEW_FOOTER_HEIGHT;

  const streamType = useMemo(() => getVisualStreamType(appId), [appId]);
  const visualFrames = useMemo(() => getVisualFrames(frames), [frames]);
  const currentFrame = visualFrames[visualFrames.length - 1] ?? null;
  const latestAnnotation = useMemo(() => getLatestAnnotation(annotations), [annotations]);
  const footerText = useMemo(() => formatFooterText(latestAnnotation), [latestAnnotation]);
  const title = useMemo(() => deriveStreamTitle(appName, windowName), [appName, windowName]);
  const shouldUseDedicatedWebRtc = shouldUseDedicatedWebRtcVisualStream({
    appId,
    variant,
    status,
    sessionId,
    streamId,
    streamType,
    windowId,
  });
  const { isExtensionBrowserStream, browserTabId, browserInteractionWindowId } = useMemo(
    () =>
      resolveBrowserStreamTarget({
        appId,
        streamId,
        windowId,
        streamType,
      }),
    [appId, streamId, streamType, windowId]
  );
  const desktopDisplayId = useMemo(
    () =>
      resolveDesktopDisplayId({
        streamType,
        windowId,
      }),
    [streamType, windowId]
  );
  const hasInteractionContext = useMemo(
    () =>
      hasVisualStreamInteractionContext({
        sessionId,
        agentId,
        streamType,
        appId,
        browserInteractionWindowId,
        browserTabId,
      }),
    [agentId, appId, browserInteractionWindowId, browserTabId, sessionId, streamType]
  );

  const [showAppsPanel, setShowAppsPanel] = useState(false);
  const [appsLoading, setAppsLoading] = useState(false);
  const [appsError, setAppsError] = useState<string | null>(null);
  const [remoteApps, setRemoteApps] = useState<RemoteApplicationInfo[]>([]);
  const [switchingStream, setSwitchingStream] = useState(false);
  const availableStreamsRef = useRef<LiveStream[]>(availableVisualStreams ?? []);
  const showTimeline =
    !isPreview && visualFrames.length > 0 && typeof onChangeStartFrame === 'function';
  const allowFrameFallback = status === 'running';
  const {
    fallbackToFrames,
    restartNonce,
    setFallbackToFrames,
    setRestartNonce,
    setWebRtcBootstrapping,
    setWebRtcConnected,
    setWebRtcRemoteStream,
    setWebRtcUnavailableMessage,
    webRtcBootstrapping,
    webRtcClientActive,
    webRtcConnectTimeoutRef,
    webRtcConnected,
    webRtcConnectedRef,
    webRtcInstanceTokenRef,
    webRtcPeerRef,
    webRtcPollTimerRef,
    webRtcRemoteCryptoReady,
    webRtcRemoteStream,
    webRtcRestartTimerRef,
    webRtcSessionIdRef,
    webRtcSinceRef,
    webRtcSoftRetryCountRef,
    webRtcStartingRef,
    webRtcStateKey,
    webRtcUnavailableMessage,
    webRtcVideoRef,
  } = useWebRtcViewerState({
    sessionId,
    streamId,
  });
  const {
    handleClick,
    handleContextMenu,
    handleDoubleClick,
    handleFixedKey,
    handleKeyDown,
    handleReturnKeySubmit,
    handleTouchCancel,
    handleTouchEnd,
    handleTouchMove,
    handleTouchStart,
    handleTypeSubmit,
    handleVideoLoadedMetadata,
    handleWheel,
    interactiveContainerRef,
    isInteractive,
    keyPanelRows,
    modifierPanelRows,
    pendingModifier,
    setShowTypePanel,
    setTypeInput,
    showTypePanel,
    typeInput,
    typeInputRef,
    zoom,
  } = useWebRtcLiveStreamInteractions({
    agentId,
    appId,
    browserInteractionWindowId,
    browserTabId,
    currentFrame,
    desktopDisplayId,
    hasInteractionContext,
    isPreview,
    isInteractive: !isPreview && hasInteractionContext,
    onKeyEvent,
    onMouseEvent,
    onScrollEvent,
    sessionId,
    streamType,
    webRtcVideoRef,
  });

  const formatTimestamp = useCallback((ts: number) => {
    const date = new Date(ts);
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    const seconds = String(date.getSeconds()).padStart(2, '0');
    const ms = String(date.getMilliseconds()).padStart(3, '0')[0];
    return `${hours}:${minutes}:${seconds}.${ms}`;
  }, []);

  useEffect(() => {
    availableStreamsRef.current = availableVisualStreams ?? [];
  }, [availableVisualStreams]);
  useWebRtcLiveStreamViewer({
    agentId,
    allowFrameFallback,
    appId,
    appName,
    browserInteractionWindowId,
    browserTabId,
    desktopDisplayId,
    fallbackToFrames,
    restartNonce,
    sessionId,
    setFallbackToFrames,
    setRestartNonce,
    setWebRtcBootstrapping,
    setWebRtcConnected,
    setWebRtcRemoteStream,
    setWebRtcUnavailableMessage,
    shouldUseDedicatedWebRtc,
    streamId,
    streamType,
    webRtcClientActive,
    webRtcConnectTimeoutRef,
    webRtcConnectedRef,
    webRtcInstanceTokenRef,
    webRtcPeerRef,
    webRtcPollTimerRef,
    webRtcRemoteCryptoReady,
    webRtcRestartTimerRef,
    webRtcSessionIdRef,
    webRtcSinceRef,
    webRtcSoftRetryCountRef,
    webRtcStartingRef,
    webRtcStateKey,
    windowId,
    windowName,
  });

  const windowIdsMatch = useCallback(
    (left: string | null | undefined, right: string | null | undefined) => {
      if (!left || !right) {
        return false;
      }
      if (left === right) {
        return true;
      }
      const leftNumeric = extractNumericId(left, { prefix: 'window' }) ?? extractNumericId(left);
      const rightNumeric = extractNumericId(right, { prefix: 'window' }) ?? extractNumericId(right);
      return leftNumeric != null && rightNumeric != null && leftNumeric === rightNumeric;
    },
    []
  );

  const findMatchingStream = useCallback(
    (nextAppId: string, nextWindowId?: string) => {
      const normalizedAppId = nextAppId.trim().toLowerCase();
      const candidates = availableStreamsRef.current;
      const byWindow = nextWindowId
        ? candidates.find(
            stream =>
              stream.appId?.toLowerCase() === normalizedAppId &&
              windowIdsMatch(String(stream.windowId ?? ''), nextWindowId)
          )
        : null;
      if (byWindow) return byWindow;
      return candidates.find(stream => stream.appId?.toLowerCase() === normalizedAppId) ?? null;
    },
    [windowIdsMatch]
  );

  const waitForStreamAndOpen = useCallback(
    async (nextAppId: string, nextWindowId?: string) => {
      if (!onOpenStream) {
        return;
      }
      const maxAttempts = 12;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const match = findMatchingStream(nextAppId, nextWindowId);
        if (match?.streamId && match?.sessionId) {
          onOpenStream(match.sessionId, match.streamId, 'header_apps');
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 300));
      }
    },
    [findMatchingStream, onOpenStream]
  );

  const fetchRemoteApps = useCallback(async () => {
    if (!sessionId || !agentId) return;
    setAppsLoading(true);
    setAppsError(null);
    try {
      const result = await p1_desktopTools.desktop(
        { action: 'list' } as any,
        'UI: List running desktop apps for stream switcher',
        {
          agentId,
          sessionId,
          source: 'user',
          userInitiated: true,
        }
      );
      if ((result as any)?.isError || (result as any)?.success === false) {
        throw new Error((result as any)?.error || 'Failed to list applications');
      }
      const apps = ((result as any)?.data?.apps ?? (result as any)?.apps ?? []) as Array<{
        appId?: string;
        appName?: string;
        name?: string;
        frontmost?: boolean;
        icon?: string | null;
        windows?: Array<{
          windowId?: string | number;
          id?: string | number;
          title?: string;
          isFrontmost?: boolean;
        }>;
      }>;
      const normalized = apps
        .filter(app => app?.appId || app?.appName || app?.name)
        .map(app => ({
          name: app.appName || app.name || app.appId || 'Unknown App',
          appId: app.appId || app.appName || app.name || 'unknown',
          frontmost: Boolean(app.frontmost),
          windows: (app.windows || [])
            .map(window => ({
              id: String(window.windowId ?? window.id ?? ''),
              title: window.title || '',
              isFrontmost: Boolean(window.isFrontmost),
            }))
            .filter(window => window.id.length > 0),
          icon: app.icon ?? null,
        }))
        .filter(app => app.windows.length > 0);
      setRemoteApps(normalized);
    } catch (error) {
      console.warn('[WebRTCLiveStreamWindow] Failed to fetch app list:', error);
      setAppsError('Unable to load applications.');
    } finally {
      setAppsLoading(false);
    }
  }, [agentId, sessionId]);

  const handleSwitchDesktop = useCallback(async () => {
    if (!sessionId || !agentId) return;
    setSwitchingStream(true);
    try {
      requestWebRtcRetryForStream(
        getWebRtcLiveStreamKey(
          sessionId,
          desktopDisplayId != null ? `display-${desktopDisplayId}` : 'display-1'
        )
      );
      setFallbackToFrames(false);
      await p1_desktopTools.desktop(
        {
          action: 'view',
          appId: 'desktop',
          ...(desktopDisplayId != null ? { display: desktopDisplayId } : { display: 1 }),
          visionMode: 'skip',
          fast: true,
          streamTransport: 'webrtc',
        } as any,
        'UI: Switch to desktop stream from stream header',
        {
          agentId,
          sessionId,
          source: 'user',
          userInitiated: true,
        }
      );
      await waitForStreamAndOpen(
        'desktop',
        desktopDisplayId != null ? `display-${desktopDisplayId}` : undefined
      );
      setShowAppsPanel(false);
    } catch (error) {
      console.warn('[WebRTCLiveStreamWindow] Failed to switch to desktop stream:', error);
    } finally {
      setSwitchingStream(false);
    }
  }, [agentId, desktopDisplayId, sessionId, waitForStreamAndOpen]);

  const handleSwitchAppWindow = useCallback(
    async (target: RemoteAppWindowTarget) => {
      if (!sessionId || !agentId) return;
      setSwitchingStream(true);
      try {
        requestWebRtcRetryForStream(getWebRtcLiveStreamKey(sessionId, target.windowId || null));
        setFallbackToFrames(false);
        const numericWindowId = extractNumericId(target.windowId, { prefix: 'window' });
        await p1_desktopTools.desktop(
          {
            action: 'view',
            appId: target.appId,
            ...(numericWindowId != null ? { windowId: numericWindowId } : {}),
            windowTitle: target.windowTitle || undefined,
            visionMode: 'skip',
            fast: true,
            streamTransport: 'webrtc',
          } as any,
          'UI: Switch app stream from stream header',
          {
            agentId,
            sessionId,
            source: 'user',
            userInitiated: true,
          }
        );
        await waitForStreamAndOpen(target.appId, target.windowId || undefined);
        setShowAppsPanel(false);
      } catch (error) {
        console.warn('[WebRTCLiveStreamWindow] Failed to switch app stream:', error);
      } finally {
        setSwitchingStream(false);
      }
    },
    [agentId, sessionId, waitForStreamAndOpen]
  );

  const handleFocusWindow = useCallback(async () => {
    if (!appId) {
      return;
    }

    if (appId === WELL_KNOWN_APP_IDS.DESKTOP) {
      try {
        await p1_desktopTools.desktop(
          {
            action: 'view',
            appId: 'desktop',
            ...(desktopDisplayId != null ? { display: desktopDisplayId } : {}),
            fast: true,
            visionMode: 'skip',
          },
          'UI: Focus desktop stream from live stream',
          {
            agentId,
            sessionId,
            source: 'user',
            userInitiated: true,
          }
        );
      } catch (error) {
        console.error('[WebRTCLiveStreamWindow] Failed to refocus desktop stream:', error);
      }
      return;
    }

    const focusDesktopChromeWindow = async () => {
      if (!isChromeAppId(appId)) {
        return;
      }

      const baseFocusArgs = buildBrowserAppFocusSelector({ appId, appName });
      const titleFocusArgs =
        typeof windowName === 'string' && windowName.trim().length > 0
          ? { windowTitle: windowName.trim() }
          : undefined;

      const focusResult = await p1_desktopTools.desktop(
        {
          action: 'focus',
          ...baseFocusArgs,
          ...(titleFocusArgs ?? {}),
        } as const,
        'UI: Focus Chrome window from live stream',
        {
          agentId,
          sessionId,
          source: 'user',
          userInitiated: true,
        }
      );

      if (titleFocusArgs && focusResult.success === false) {
        await p1_desktopTools.desktop(
          {
            action: 'focus',
            ...baseFocusArgs,
          } as const,
          'UI: Focus Chrome window from live stream (fallback)',
          {
            agentId,
            sessionId,
            source: 'user',
            userInitiated: true,
          }
        );
      }
    };

    try {
      if (isExtensionBrowserStream) {
        if (browserTabId == null) {
          return;
        }
        await focusDesktopChromeWindow();
        await new Promise(resolve => setTimeout(resolve, 150));
        const switchResult = await p1_browserTools.browser(
          {
            action: 'switch_tab',
            tabId: browserTabId,
            ...(browserInteractionWindowId ? { windowId: browserInteractionWindowId } : {}),
          },
          'UI: Focus browser tab from live stream',
          {
            agentId,
            sessionId,
            source: 'user',
            userInitiated: true,
          }
        );
        if (switchResult.isError || switchResult.success === false) {
          await p1_desktopTools.desktop(
            {
              action: 'focus',
              ...buildBrowserAppFocusSelector({ appId, appName }),
            },
            'UI: Fallback Chrome focus after tab switch failure',
            {
              agentId,
              sessionId,
              source: 'user',
              userInitiated: true,
            }
          );
        }
        return;
      }
      const numericWindowId = extractNumericId(windowId, { prefix: 'window' });
      const focusSelectors = buildDesktopFocusSelectors({
        appId,
        appName,
        windowTitle: windowName,
        windowId: numericWindowId,
      });

      for (const selector of focusSelectors) {
        const result = await p1_desktopTools.desktop(
          {
            action: 'focus',
            ...selector,
          },
          'UI: Focus window from live stream',
          {
            agentId,
            sessionId,
            source: 'user',
            userInitiated: true,
          }
        );
        if (!result?.isError && result?.success !== false) {
          return;
        }
      }
    } catch (error) {
      console.error('[WebRTCLiveStreamWindow] Failed to focus window:', error);
    }
  }, [
    agentId,
    appId,
    browserInteractionWindowId,
    browserTabId,
    desktopDisplayId,
    isExtensionBrowserStream,
    sessionId,
    appName,
    windowId,
    windowName,
  ]);

  const canFocusWindow = Boolean(appId && sessionId && agentId);
  const pendingModifierLabel = useMemo(() => {
    if (!pendingModifier) return null;
    return keyPanelRows.find(item => item.key === pendingModifier)?.label ?? pendingModifier;
  }, [keyPanelRows, pendingModifier]);
  const sendPreviewLabel = useMemo(() => {
    if (!pendingModifierLabel) return t('common.action.send');
    return t('liveStream.visualWindow.sendWithModifier', {
      modifier: pendingModifierLabel,
      text: typeInput || '...',
    });
  }, [pendingModifierLabel, t, typeInput]);
  const appWindowTargets = useMemo<RemoteAppWindowTarget[]>(() => {
    return remoteApps.flatMap(app =>
      app.windows.map(window => ({
        appId: app.appId,
        appName: app.name,
        windowId: window.id,
        windowTitle: window.title || app.name,
        isFrontmost: window.isFrontmost || app.frontmost,
      }))
    );
  }, [remoteApps]);

  const headerRightContent = (
    <WebRtcLiveStreamHeaderControls
      appWindowTargets={appWindowTargets}
      appsError={appsError}
      appsLoading={appsLoading}
      fetchRemoteApps={fetchRemoteApps}
      handleFixedKey={handleFixedKey}
      handleReturnKeySubmit={handleReturnKeySubmit}
      handleSwitchAppWindow={handleSwitchAppWindow}
      handleSwitchDesktop={handleSwitchDesktop}
      handleTypeSubmit={handleTypeSubmit}
      isInteractive={isInteractive}
      isPreview={isPreview}
      modifierPanelRows={modifierPanelRows}
      pendingModifier={pendingModifier}
      pendingModifierLabel={pendingModifierLabel}
      remoteAppsCount={remoteApps.length}
      sendPreviewLabel={sendPreviewLabel}
      setShowAppsPanel={setShowAppsPanel}
      setShowTypePanel={setShowTypePanel}
      setTypeInput={setTypeInput}
      showAppsPanel={showAppsPanel}
      showTypePanel={showTypePanel}
      switchingStream={switchingStream}
      typeInput={typeInput}
      typeInputRef={typeInputRef}
    />
  );

  const containerClasses = isPreview
    ? `relative rounded-xl border border-slate-800/70 shadow-[0_20px_40px_rgba(8,15,28,0.5)] backdrop-blur-2xl overflow-hidden flex flex-col${borderless ? ' h-full' : ''}`
    : 'flex flex-col overflow-visible rounded-xl border border-slate-800/70 max-h-[85vh]';

  if (!shouldUseDedicatedWebRtc || (fallbackToFrames && allowFrameFallback)) {
    return <VisualLiveStreamWindow {...props} />;
  }

  return (
    <WebRTCLiveStreamPlayer
      title={title}
      browserProfileId={browserProfileId}
      variant={variant}
      status={status}
      showControls={showControls}
      onClose={onClose}
      stream={event}
      rightContent={headerRightContent}
      onFocus={canFocusWindow ? handleFocusWindow : undefined}
      className={className}
      borderless={borderless}
      fitPreviewToContent={fitPreviewToContent}
      zIndex={zIndex}
      containerClasses={containerClasses}
      previewHeight={previewHeight}
      previewBodyHeight={previewBodyHeight}
      isPreview={isPreview}
      isInteractive={isInteractive}
      streamType={streamType}
      interactiveContainerRef={interactiveContainerRef}
      onClick={isInteractive ? handleClick : undefined}
      onPointerDown={isInteractive ? () => interactiveContainerRef.current?.focus() : undefined}
      onDoubleClick={isInteractive ? handleDoubleClick : undefined}
      onContextMenu={isInteractive ? handleContextMenu : undefined}
      onWheel={isInteractive ? handleWheel : undefined}
      onTouchStart={isInteractive ? handleTouchStart : undefined}
      onTouchMove={isInteractive ? handleTouchMove : undefined}
      onTouchEnd={isInteractive ? handleTouchEnd : undefined}
      onTouchCancel={isInteractive ? handleTouchCancel : undefined}
      onKeyDown={isInteractive ? handleKeyDown : undefined}
      webRtcConnected={webRtcConnected}
      webRtcRemoteStream={webRtcRemoteStream}
      webRtcBootstrapping={webRtcBootstrapping}
      webRtcUnavailableMessage={webRtcUnavailableMessage}
      webRtcVideoRef={webRtcVideoRef}
      onLoadedMetadata={handleVideoLoadedMetadata}
      zoom={zoom}
      latestAnnotationReason={latestAnnotation?.toolReason}
      showTimeline={showTimeline}
      visualFrames={visualFrames}
      onSelectFrame={onChangeStartFrame}
      onSelectLive={() => onChangeStartFrame?.(null)}
      formatTimestamp={formatTimestamp}
      footerText={footerText}
    />
  );
});
