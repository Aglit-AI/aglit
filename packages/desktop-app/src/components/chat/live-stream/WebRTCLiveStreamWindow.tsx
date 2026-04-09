import { useTypedTranslation } from '@/i18n';

import { memo, useCallback, useMemo, useState } from 'react';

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
  formatFooterText,
  getLatestAnnotation,
  getVisualFrames,
  isChromeAppId,
} from './webRtcLiveStreamShared';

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
  } = props;
  const {
    streamId,
    sessionId,
    agentId,
    appId,
    appName,
    windowId,
    tabId,
    tabName,
    windowName,
    frames,
    annotations,
    status,
  } = event;
  const { t } = useTypedTranslation();

  const isPreview = variant === 'preview';
  const [framesVisible, setFramesVisible] = useState(false);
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
  const title = useMemo(
    () => deriveStreamTitle(appName, windowName, tabName),
    [appName, windowName, tabName]
  );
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
        tabId,
        streamType,
      }),
    [appId, streamId, streamType, windowId, tabId]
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

  const canToggleFramesVisible =
    !isPreview &&
    typeof onChangeStartFrame === 'function' &&
    (visualFrames.length > 0 || !framesVisible);
  const showTimeline = canToggleFramesVisible && framesVisible;
  const allowFrameFallback = status !== 'ended';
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
    webRtcInputReliableChannelRef,
    webRtcInputVolatileChannelRef,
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
    handlePointerDown,
    handlePointerEnter,
    handlePointerLeave,
    handlePointerMove,
    handlePointerUp,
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
    webRtcConnectedRef,
    webRtcInputReliableChannelRef,
    webRtcInputVolatileChannelRef,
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

  useWebRtcLiveStreamViewer({
    agentId,
    allowFrameFallback,
    appId,
    appName,
    browserInteractionWindowId,
    browserTabId,
    desktopDisplayId,
    fallbackToFrames,
    hasVisualFrames: visualFrames.length > 0,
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
    webRtcInputReliableChannelRef,
    webRtcInputVolatileChannelRef,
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
    webRtcUnavailableMessage,
    windowId,
    windowName,
  });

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

  const keyboardActionControl = (
    <WebRtcLiveStreamHeaderControls
      handleFixedKey={handleFixedKey}
      handleReturnKeySubmit={handleReturnKeySubmit}
      handleTypeSubmit={handleTypeSubmit}
      isInteractive={isInteractive}
      isPreview={isPreview}
      modifierPanelRows={modifierPanelRows}
      pendingModifier={pendingModifier}
      pendingModifierLabel={pendingModifierLabel}
      sendPreviewLabel={sendPreviewLabel}
      setShowTypePanel={setShowTypePanel}
      setTypeInput={setTypeInput}
      showTypePanel={showTypePanel}
      typeInput={typeInput}
      typeInputRef={typeInputRef}
    />
  );

  const headerRightContent = keyboardActionControl;

  const containerClasses = isPreview
    ? `stream-window-shell ${
        borderless
          ? 'stream-window-shell-borderless h-full rounded-none border-0 bg-transparent shadow-none'
          : 'stream-window-shell-preview rounded-xl'
      } relative overflow-hidden flex flex-col`
    : `stream-window-shell ${
        borderless
          ? 'stream-window-shell-borderless rounded-none border-0 bg-transparent shadow-none'
          : 'rounded-xl'
      } flex h-full min-h-0 flex-col ${borderless ? 'overflow-hidden' : 'overflow-visible'}`;

  if (
    !shouldUseDedicatedWebRtc ||
    (allowFrameFallback &&
      (fallbackToFrames || (Boolean(webRtcUnavailableMessage) && visualFrames.length > 0)))
  ) {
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
      onPointerDown={isInteractive ? handlePointerDown : undefined}
      onPointerEnter={isInteractive ? handlePointerEnter : undefined}
      onPointerLeave={isInteractive ? handlePointerLeave : undefined}
      onPointerMove={isInteractive ? handlePointerMove : undefined}
      onPointerUp={isInteractive ? handlePointerUp : undefined}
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
      lastVisibleFramePath={currentFrame?.path ?? null}
      latestAnnotationReason={latestAnnotation?.toolReason}
      showTimeline={showTimeline}
      visualFrames={visualFrames}
      onSelectFrame={onChangeStartFrame}
      onSelectLive={() => onChangeStartFrame?.(null)}
      formatTimestamp={formatTimestamp}
      footerText={footerText}
      framesVisible={framesVisible}
      onToggleFramesVisible={
        canToggleFramesVisible ? () => setFramesVisible(value => !value) : undefined
      }
    />
  );
});
