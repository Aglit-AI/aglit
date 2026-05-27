import { useTypedTranslation } from '@/i18n';

import { memo, useCallback, useEffect, useMemo, useState } from 'react';

import { type ToolAnnotation, WELL_KNOWN_APP_IDS, deriveStreamTitle } from '@aglit-ai/types';

import { p1_browserTools, p1_desktopTools } from '../../../generated/tool-client';
import {
  AppControlPickerDialog,
  type AppControlTarget,
  DESKTOP_CONTROL_APP_ID,
} from './AppControlPickerDialog';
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
  isLowLevelInteractionAnnotation,
  isScopedRemoteChat,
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

const buildActionFrameMap = (
  visualFrames: ReturnType<typeof getVisualFrames>,
  annotations: ToolAnnotation[] | undefined
): Map<number, ToolAnnotation> => {
  const map = new Map<number, ToolAnnotation>();
  if (visualFrames.length === 0 || !annotations?.length) {
    return map;
  }

  const findClosestFrameIndex = (targetTimestamp: number): number => {
    let low = 0;
    let high = visualFrames.length - 1;

    if (targetTimestamp <= visualFrames[0].timestamp) {
      return 0;
    }
    if (targetTimestamp >= visualFrames[visualFrames.length - 1].timestamp) {
      return visualFrames.length - 1;
    }

    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      if (visualFrames[mid].timestamp === targetTimestamp) {
        return mid;
      }
      if (visualFrames[mid].timestamp < targetTimestamp) {
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }

    const lower = Math.max(0, high);
    const upper = Math.min(visualFrames.length - 1, low);
    const diffLower = Math.abs(targetTimestamp - visualFrames[lower].timestamp);
    const diffUpper = Math.abs(targetTimestamp - visualFrames[upper].timestamp);
    return diffLower <= diffUpper ? lower : upper;
  };

  annotations.forEach(annotation => {
    const actionTimestamp = annotation.timestamp;
    if (!Number.isFinite(actionTimestamp)) {
      return;
    }
    const closestFrameIndex = findClosestFrameIndex(actionTimestamp);
    const frame = visualFrames[closestFrameIndex];
    if (!frame) {
      return;
    }
    if (Math.abs(actionTimestamp - frame.timestamp) < 10_000) {
      map.set(closestFrameIndex, annotation);
    }
  });

  return map;
};

const selectActionAuditFrames = (
  visualFrames: ReturnType<typeof getVisualFrames>,
  frameToActionMap: Map<number, ToolAnnotation>
): ReturnType<typeof getVisualFrames> => {
  if (visualFrames.length === 0 || frameToActionMap.size === 0) {
    return [];
  }

  const frameIndices = new Set<number>();
  frameToActionMap.forEach((_, index) => {
    if (index > 0) {
      frameIndices.add(index - 1);
    }
    frameIndices.add(index);
    if (index < visualFrames.length - 1) {
      frameIndices.add(index + 1);
    }
  });

  return visualFrames.filter((_, index) => frameIndices.has(index));
};

export type WebRTCLiveStreamWindowProps = VisualStreamWindowProps;

export const WebRTCLiveStreamWindow = memo(function WebRTCLiveStreamWindow(
  props: WebRTCLiveStreamWindowProps
) {
  const {
    event,
    interactionBlocked = false,
    browserProfileId,
    variant = 'full',
    fitPreviewToContent = false,
    onClose,
    showControls = true,
    className,
    onChangeStartFrame,
    zIndex,
    compact,
    borderless = false,
    onBack,
    showFooter = true,
    forceWindowChrome = false,
    transparentHeader = false,
    allowFrameFallback: allowFrameFallbackOverride,
    suppressInternalLandscapeRotation = false,
    suppressStatusOverlay = false,
    onOpenStream,
    workspaceId,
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
  const [appControlPickerOpen, setAppControlPickerOpen] = useState(false);
  const sideHeight = compact ? PREVIEW_HEIGHT_SIDE_COMPACT : PREVIEW_HEIGHT_SIDE;
  const basePreviewHeight = sideHeight;
  const previewHeight = borderless ? PREVIEW_HEIGHT_BORDERLESS : basePreviewHeight;
  const containerHeight = previewHeight - 10;
  const previewBodyHeight = borderless
    ? containerHeight
    : containerHeight - PREVIEW_HEADER_HEIGHT - PREVIEW_FOOTER_HEIGHT;

  const streamType = useMemo(() => getVisualStreamType(appId), [appId]);
  const visualFrames = useMemo(() => getVisualFrames(frames), [frames]);
  const frameToActionMap = useMemo(
    () => buildActionFrameMap(visualFrames, annotations),
    [visualFrames, annotations]
  );
  const auditFrames = useMemo(
    () => selectActionAuditFrames(visualFrames, frameToActionMap),
    [visualFrames, frameToActionMap]
  );
  const currentFrame = visualFrames[visualFrames.length - 1] ?? null;
  const latestAnnotation = useMemo(() => getLatestAnnotation(annotations), [annotations]);
  const filteredLatestAnnotation = useMemo(() => {
    if (!isScopedRemoteChat() || !isLowLevelInteractionAnnotation(latestAnnotation)) {
      return latestAnnotation;
    }
    return null;
  }, [latestAnnotation]);
  const footerText = useMemo(
    () => formatFooterText(filteredLatestAnnotation),
    [filteredLatestAnnotation]
  );
  const title = useMemo(
    () =>
      transparentHeader && streamType === 'desktop'
        ? 'Desktop'
        : deriveStreamTitle(appName, windowName, tabName),
    [appName, streamType, tabName, transparentHeader, windowName]
  );
  const normalizedStreamStatus = typeof status === 'string' ? status.trim().toLowerCase() : '';
  const isDeadStreamStatus =
    normalizedStreamStatus === 'ended' ||
    normalizedStreamStatus === 'stopped' ||
    normalizedStreamStatus === 'completed' ||
    normalizedStreamStatus === 'error';
  const shouldUseDedicatedWebRtc = shouldUseDedicatedWebRtcVisualStream({
    appId,
    variant,
    status,
    sessionId,
    streamId,
    streamType,
    windowId,
    latestActivityTimestamp: currentFrame?.timestamp ?? event.updatedAt ?? event.timestamp ?? null,
  });
  const shouldReconnectScopedRemoteDesktop =
    isScopedRemoteChat() &&
    (streamType === 'desktop' || streamType === 'app' || streamType === 'browser') &&
    Boolean(sessionId) &&
    Boolean(streamId);
  const shouldAttachDedicatedWebRtc =
    shouldUseDedicatedWebRtc && (!isDeadStreamStatus || shouldReconnectScopedRemoteDesktop);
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

  const canToggleFramesVisible = !isPreview && typeof onChangeStartFrame === 'function';
  const showTimeline = canToggleFramesVisible && framesVisible;
  const allowScopedRemoteDesktopFrameFallback =
    isScopedRemoteChat() &&
    isDeadStreamStatus &&
    streamType === 'desktop' &&
    Boolean(sessionId) &&
    Boolean(streamId);
  const hasTerminalFrameFallback = visualFrames.length > 0 && isDeadStreamStatus;
  const allowFrameFallback =
    (allowFrameFallbackOverride ?? hasTerminalFrameFallback) &&
    hasTerminalFrameFallback &&
    (streamType !== 'desktop' || allowScopedRemoteDesktopFrameFallback || !isScopedRemoteChat());

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const debugState = {
      component: 'WebRTCLiveStreamWindow',
      sessionId: sessionId ?? null,
      streamId: streamId ?? null,
      appId: appId ?? null,
      streamType,
      status,
      shouldUseDedicatedWebRtc,
      shouldAttachDedicatedWebRtc,
      isDeadStreamStatus,
      shouldReconnectScopedRemoteDesktop,
      allowScopedRemoteDesktopFrameFallback,
      allowFrameFallback,
      visualFrameCount: visualFrames.length,
      auditFrameCount: auditFrames.length,
      actionAnnotationCount: frameToActionMap.size,
    };
    const nextDebugState = {
      ...((window as any).__aglitRemoteDesktopWebRtcDebugState ?? {}),
      window: debugState,
    };
    (window as any).__aglitRemoteDesktopWebRtcDebugState = nextDebugState;
    (window as any).__AGLIT_REMOTE_DESKTOP_WEBRTC_DEBUG__ = nextDebugState;
    const nodeId = 'aglit-remote-desktop-viewer-debug';
    let node = document.getElementById(nodeId) as HTMLScriptElement | null;
    if (!node) {
      node = document.createElement('script');
      node.id = nodeId;
      node.type = 'application/json';
      document.body.appendChild(node);
    }
    node.textContent = JSON.stringify(debugState);
    console.log('[WebRTCLiveStreamWindow] Frame fallback state', debugState);
  }, [
    allowFrameFallback,
    allowScopedRemoteDesktopFrameFallback,
    appId,
    isDeadStreamStatus,
    shouldReconnectScopedRemoteDesktop,
    sessionId,
    shouldAttachDedicatedWebRtc,
    shouldUseDedicatedWebRtc,
    status,
    streamId,
    streamType,
    auditFrames.length,
    frameToActionMap.size,
    visualFrames.length,
  ]);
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
  const isRtcInteractive =
    !interactionBlocked && !isPreview && hasInteractionContext && webRtcConnected;

  const {
    handleClick,
    handleContextMenu,
    handleDoubleClick,
    handleFixedKey,
    handleKeyDown,
    handleMouseDown,
    handleMouseMove,
    handleMouseUp,
    handlePointerDown,
    handlePointerEnter,
    handlePointerLeave,
    handlePointerMove,
    handlePointerUp,
    handlePlatformShortcut,
    handleReturnKeySubmit,
    handleSearchShortcut,
    handleTouchCancel,
    handleTouchEnd,
    handleTouchMove,
    handleTouchStart,
    handleTypeSubmit,
    handleVideoLoadedMetadata,
    handleWheel,
    interactiveContainerRef,
    keyPanelRows,
    localCursorOverlay,
    modifierPanelRows,
    pendingModifier,
    pointerMode,
    setPointerMode,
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
    isInteractive: isRtcInteractive,
    remotePlatform: event.desktopPlatform ?? null,
    sessionId,
    streamType,
    webRtcInputReliableChannelRef,
    webRtcInputVolatileChannelRef,
    webRtcVideoRef,
    workspaceId,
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
    shouldUseDedicatedWebRtc: shouldAttachDedicatedWebRtc,
    streamId,
    streamType,
    webRtcConnectTimeoutRef,
    webRtcClientActive,
    webRtcConnected,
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
    webRtcVideoRef,
    workspaceId,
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

  const canFocusWindow = Boolean(appId && sessionId && agentId && streamType !== 'desktop');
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

  const handleSelectAppControlTarget = useCallback(
    async (target: AppControlTarget) => {
      if (!sessionId || !agentId) {
        throw new Error('A live session is required to control an app.');
      }

      if (target.type === 'desktop') {
        const displayId = desktopDisplayId ?? 1;
        const result = await p1_desktopTools.desktop(
          {
            action: 'view',
            appId: DESKTOP_CONTROL_APP_ID,
            display: displayId,
            streamTransport: 'webrtc',
            fast: true,
            visionMode: 'skip',
          } as any,
          'UI: Control desktop from live stream app picker',
          {
            agentId,
            hiddenFromConversation: true,
            sessionId,
            source: 'user',
            userHidden: true,
            userInitiated: true,
            workspaceId: workspaceId ?? undefined,
          }
        );
        if (!result.success) {
          throw new Error(result.error || 'Failed to start desktop control.');
        }
        const data = result.data as Record<string, unknown> | undefined;
        const nextStreamId =
          typeof data?.streamId === 'string' && data.streamId.trim().length > 0
            ? data.streamId.trim()
            : typeof data?.windowId === 'string' && data.windowId.trim().length > 0
              ? data.windowId.trim()
              : `display-${displayId}`;
        onOpenStream?.(sessionId, nextStreamId, 'desktop_stream_app_control_picker');
        return;
      }

      const app = target.app;
      const windowId = target.window?.id;
      const windowTitle = target.window?.title;
      const focusArgs = {
        action: 'focus',
        appId: app.appId,
        appName: app.name,
        ...(windowId ? { windowId } : {}),
        ...(windowTitle ? { windowTitle } : {}),
      } as any;

      try {
        await p1_desktopTools.desktop(focusArgs, 'UI: Focus app from live stream app picker', {
          agentId,
          hiddenFromConversation: true,
          sessionId,
          source: 'user',
          userHidden: true,
          userInitiated: true,
          workspaceId: workspaceId ?? undefined,
        });
      } catch (error) {
        console.warn('[WebRTCLiveStreamWindow] App focus before control failed:', error);
      }

      const result = await p1_desktopTools.desktop(
        {
          action: 'view',
          appId: app.appId,
          appName: app.name,
          ...(windowId ? { windowId } : {}),
          streamTransport: 'webrtc',
        } as any,
        'UI: Start app WebRTC control from live stream app picker',
        {
          agentId,
          hiddenFromConversation: true,
          sessionId,
          source: 'user',
          userHidden: true,
          userInitiated: true,
          workspaceId: workspaceId ?? undefined,
        }
      );
      if (!result.success) {
        throw new Error(result.error || `Failed to start control for ${app.name}.`);
      }

      const data = result.data as Record<string, unknown> | undefined;
      const nextStreamId =
        typeof data?.streamId === 'string' && data.streamId.trim().length > 0
          ? data.streamId.trim()
          : typeof data?.windowId === 'string' && data.windowId.trim().length > 0
            ? data.windowId.trim()
            : windowId;
      if (nextStreamId) {
        onOpenStream?.(sessionId, nextStreamId, 'desktop_stream_app_control_picker');
      }
    },
    [agentId, desktopDisplayId, onOpenStream, sessionId, workspaceId]
  );

  const renderKeyboardActionControl = (panelPlacement: 'header' | 'dock-left') => (
    <WebRtcLiveStreamHeaderControls
      handleFixedKey={handleFixedKey}
      handlePlatformShortcut={handlePlatformShortcut}
      handleReturnKeySubmit={handleReturnKeySubmit}
      handleSearchShortcut={handleSearchShortcut}
      handleTypeSubmit={handleTypeSubmit}
      framesVisible={framesVisible}
      isInteractive={isRtcInteractive}
      isPreview={isPreview}
      modifierPanelRows={modifierPanelRows}
      onOpenAppPicker={() => setAppControlPickerOpen(true)}
      onToggleFramesVisible={
        canToggleFramesVisible ? () => setFramesVisible(value => !value) : undefined
      }
      pendingModifier={pendingModifier}
      pendingModifierLabel={pendingModifierLabel}
      panelPlacement={panelPlacement}
      pointerMode={pointerMode}
      sendPreviewLabel={sendPreviewLabel}
      setPointerMode={setPointerMode}
      setShowTypePanel={setShowTypePanel}
      setTypeInput={setTypeInput}
      showTypePanel={showTypePanel}
      typeInput={typeInput}
      typeInputRef={typeInputRef}
    />
  );

  const headerRightContent = renderKeyboardActionControl('header');
  const floatingRightContent = renderKeyboardActionControl('dock-left');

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

  if (!shouldAttachDedicatedWebRtc) {
    return <VisualLiveStreamWindow {...props} />;
  }

  return (
    <>
      <WebRTCLiveStreamPlayer
        title={title}
        browserProfileId={browserProfileId}
        variant={variant}
        status={status}
        showControls={showControls}
        onClose={onClose}
        stream={event}
        rightContent={headerRightContent}
        floatingRightContent={floatingRightContent}
        onFocus={canFocusWindow ? handleFocusWindow : undefined}
        onBack={onBack}
        hideHeaderTitle={transparentHeader && streamType === 'desktop'}
        className={className}
        borderless={borderless}
        forceWindowChrome={forceWindowChrome}
        transparentHeader={transparentHeader}
        fitPreviewToContent={fitPreviewToContent}
        zIndex={zIndex}
        containerClasses={containerClasses}
        previewHeight={previewHeight}
        previewBodyHeight={previewBodyHeight}
        isPreview={isPreview}
        isInteractive={isRtcInteractive && !appControlPickerOpen}
        interactionBlocked={interactionBlocked || appControlPickerOpen}
        streamType={streamType}
        interactiveContainerRef={interactiveContainerRef}
        localCursorOverlay={localCursorOverlay}
        onClick={isRtcInteractive && !appControlPickerOpen ? handleClick : undefined}
        onMouseDown={isRtcInteractive && !appControlPickerOpen ? handleMouseDown : undefined}
        onMouseMove={isRtcInteractive && !appControlPickerOpen ? handleMouseMove : undefined}
        onMouseUp={isRtcInteractive && !appControlPickerOpen ? handleMouseUp : undefined}
        onPointerDown={isRtcInteractive && !appControlPickerOpen ? handlePointerDown : undefined}
        onPointerEnter={isRtcInteractive && !appControlPickerOpen ? handlePointerEnter : undefined}
        onPointerLeave={isRtcInteractive && !appControlPickerOpen ? handlePointerLeave : undefined}
        onPointerMove={isRtcInteractive && !appControlPickerOpen ? handlePointerMove : undefined}
        onPointerUp={isRtcInteractive && !appControlPickerOpen ? handlePointerUp : undefined}
        onDoubleClick={isRtcInteractive && !appControlPickerOpen ? handleDoubleClick : undefined}
        onContextMenu={isRtcInteractive && !appControlPickerOpen ? handleContextMenu : undefined}
        onWheel={isRtcInteractive && !appControlPickerOpen ? handleWheel : undefined}
        onTouchStart={isRtcInteractive && !appControlPickerOpen ? handleTouchStart : undefined}
        onTouchMove={isRtcInteractive && !appControlPickerOpen ? handleTouchMove : undefined}
        onTouchEnd={isRtcInteractive && !appControlPickerOpen ? handleTouchEnd : undefined}
        onTouchCancel={isRtcInteractive && !appControlPickerOpen ? handleTouchCancel : undefined}
        onKeyDown={isRtcInteractive && !appControlPickerOpen ? handleKeyDown : undefined}
        webRtcConnected={webRtcConnected}
        webRtcRemoteStream={webRtcRemoteStream}
        webRtcBootstrapping={webRtcBootstrapping}
        webRtcUnavailableMessage={webRtcUnavailableMessage}
        webRtcVideoRef={webRtcVideoRef}
        onLoadedMetadata={handleVideoLoadedMetadata}
        zoom={zoom}
        allowFrameFallback={allowFrameFallback}
        suppressInternalLandscapeRotation={suppressInternalLandscapeRotation}
        suppressStatusOverlay={suppressStatusOverlay}
        lastVisibleFramePath={currentFrame?.path ?? null}
        latestAnnotationReason={latestAnnotation?.toolReason}
        showTimeline={showTimeline}
        visualFrames={auditFrames}
        onSelectFrame={onChangeStartFrame}
        onSelectLive={() => onChangeStartFrame?.(null)}
        formatTimestamp={formatTimestamp}
        footerText={footerText}
        showFooter={showFooter}
        framesVisible={framesVisible}
      />
      <AppControlPickerDialog
        agentId={agentId}
        isOpen={appControlPickerOpen}
        onClose={() => setAppControlPickerOpen(false)}
        onSelectTarget={handleSelectAppControlTarget}
        sessionId={sessionId}
        workspaceId={workspaceId}
      />
    </>
  );
});
