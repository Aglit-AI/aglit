import { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';

import { OrientationLockModule } from '../../config/mobileAppConstants';
import { parseMobileRemoteSurfaceNavigationTarget } from '../../lib/mobileRemoteRoutes';
import { useAnywhereAccessStore } from '../../stores/anywhere-access-store';
import { useChatLandingPickerStateStore } from '../../stores/chat-landing-picker-state-store';
import { useRemoteDevicePickerStateStore } from '../../stores/remote-device-picker-state-store';
import type { ActiveRemoteSurfaceTarget } from '../../types/mobileApp';
import { injectSafeMobileJavaScript } from '../../utils/mobileInjectedJavaScript';

type CachedRemoteSurfaceEntry = {
  key: string;
  target: ActiveRemoteSurfaceTarget;
  source: { uri: string; headers?: Record<string, string> };
  sourceFingerprint: string;
  bridgeScript: string;
};

type MobileRemoteSurfaceOverlayProps = {
  activeRemoteSurface: ActiveRemoteSurfaceTarget | null;
  remoteSurfaceSource: { uri: string; headers?: Record<string, string> } | null;
  remoteSurfaceReady: boolean;
  appLifecycleState: string;
  styles: any;
  chatViewportWidth: number;
  windowHeight: number;
  chatViewportHeight: number;
  webViewReloadKey: number;
  remoteSurfaceWebViewRef: any;
  remoteSurfaceBridgeScript: string;
  remoteSurfaceTargetKey: string | null;
  shouldInterceptWebBackNavigation: (url: string) => boolean;
  onHandleWebViewMessage: any;
  onHandleTransientWebViewError: (statusCode?: number) => void;
  onSetRemoteSurfaceReady: (ready: boolean) => void;
  onCloseRemoteSurface: () => void;
  webViewRetryTimeoutRef: any;
};

export function MobileRemoteSurfaceOverlay(props: MobileRemoteSurfaceOverlayProps) {
  const {
    activeRemoteSurface,
    remoteSurfaceSource,
    remoteSurfaceReady,
    appLifecycleState,
    styles,
    chatViewportWidth,
    windowHeight,
    chatViewportHeight,
    webViewReloadKey,
    remoteSurfaceWebViewRef,
    remoteSurfaceBridgeScript,
    remoteSurfaceTargetKey,
    shouldInterceptWebBackNavigation,
    onHandleWebViewMessage,
    onHandleTransientWebViewError,
    onSetRemoteSurfaceReady,
    onCloseRemoteSurface,
    webViewRetryTimeoutRef,
  } = props;

  const surfaceWebViewStyle = {
    flex: 1,
    width: '100%' as const,
    height: '100%' as const,
    backgroundColor: '#020617',
  };
  const chatLandingPickerVisible = useChatLandingPickerStateStore(
    state => state.showChatLandingAglitPicker
  );
  const remoteDevicePickerVisible = useRemoteDevicePickerStateStore(state => state.showDevicePicker);
  const unavailableDeviceDialogVisible = useRemoteDevicePickerStateStore(
    state => state.unavailableDeviceDialog.visible
  );
  const anywhereAccessDialogVisible = useAnywhereAccessStore(
    state => state.showAnywhereAccessDialog
  );
  const modalIsCoveringComputerSurface =
    chatLandingPickerVisible ||
    remoteDevicePickerVisible ||
    unavailableDeviceDialogVisible ||
    anywhereAccessDialogVisible;

  useEffect(() => {
    const orientationLockModule = OrientationLockModule;
    if (!orientationLockModule) {
      return;
    }
    if (
      activeRemoteSurface?.surface === 'computer' &&
      !modalIsCoveringComputerSurface &&
      typeof orientationLockModule.lockLandscape === 'function'
    ) {
      void orientationLockModule.lockLandscape().catch(() => {});
      return;
    }
    if (typeof orientationLockModule.lockPortrait === 'function') {
      void orientationLockModule.lockPortrait().catch(() => {});
      return;
    }
    if (typeof orientationLockModule.unlockAll === 'function') {
      void orientationLockModule.unlockAll().catch(() => {});
    }
  }, [activeRemoteSurface?.surface, modalIsCoveringComputerSurface]);

  const [cachedEntries, setCachedEntries] = useState<CachedRemoteSurfaceEntry[]>([]);
  const [readyByTargetKey, setReadyByTargetKey] = useState<Record<string, boolean>>({});
  const [failedByTargetKey, setFailedByTargetKey] = useState<Record<string, boolean>>({});
  const [showLifecycleReconnectOverlay, setShowLifecycleReconnectOverlay] = useState(false);
  const previousAppLifecycleStateRef = useRef(appLifecycleState);
  const reconnectOverlayTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const remoteSurfaceOpenTimingRef = useRef<
    Record<string, { startedAt: number; surface: ActiveRemoteSurfaceTarget['surface'] }>
  >({});
  const loggedReadyTargetKeysRef = useRef<Record<string, boolean>>({});
  const lastComputerTimingLogRef = useRef<string | null>(null);

  const getSourceFingerprint = (source: { uri: string; headers?: Record<string, string> }) => {
    const rawFingerprint = JSON.stringify({
      uri: source.uri,
      headers: Object.fromEntries(Object.entries(source.headers ?? {}).sort()),
    });
    let hash = 5381;
    for (let index = 0; index < rawFingerprint.length; index += 1) {
      hash = (hash * 33) ^ rawFingerprint.charCodeAt(index);
    }
    return `${source.uri}:${(hash >>> 0).toString(36)}`;
  };

  useEffect(() => {
    if (!activeRemoteSurface || !remoteSurfaceSource || !remoteSurfaceTargetKey) {
      setCachedEntries([]);
      setReadyByTargetKey({});
      setFailedByTargetKey({});
      return;
    }
    const sourceFingerprint = getSourceFingerprint(remoteSurfaceSource);
    remoteSurfaceOpenTimingRef.current[remoteSurfaceTargetKey] = {
      startedAt: Date.now(),
      surface: activeRemoteSurface.surface,
    };
    loggedReadyTargetKeysRef.current[remoteSurfaceTargetKey] = false;
    lastComputerTimingLogRef.current = null;
    setFailedByTargetKey(current => ({ ...current, [remoteSurfaceTargetKey]: false }));
    console.log('[remote-surface] open:start', {
      surface: activeRemoteSurface.surface,
      targetKey: remoteSurfaceTargetKey,
      deviceId: activeRemoteSurface.deviceId ?? null,
      workspaceId: activeRemoteSurface.workspaceId ?? null,
      sessionId: activeRemoteSurface.sessionId ?? null,
      url: remoteSurfaceSource.uri,
    });
    const nextEntry: CachedRemoteSurfaceEntry = {
      key: remoteSurfaceTargetKey,
      target: activeRemoteSurface,
      source: remoteSurfaceSource,
      sourceFingerprint,
      bridgeScript: remoteSurfaceBridgeScript,
    };
    setCachedEntries([nextEntry]);
    setReadyByTargetKey(current => {
      const isCurrentTargetReady = Boolean(current[remoteSurfaceTargetKey]);
      return isCurrentTargetReady ? { [remoteSurfaceTargetKey]: true } : {};
    });
  }, [activeRemoteSurface, remoteSurfaceBridgeScript, remoteSurfaceSource, remoteSurfaceTargetKey]);

  const entriesToRender =
    remoteSurfaceTargetKey && !cachedEntries.some(entry => entry.key === remoteSurfaceTargetKey)
      ? [
          ...(activeRemoteSurface && remoteSurfaceSource
            ? [
                {
                  key: remoteSurfaceTargetKey,
                  target: activeRemoteSurface,
                  source: remoteSurfaceSource,
                  sourceFingerprint: getSourceFingerprint(remoteSurfaceSource),
                  bridgeScript: remoteSurfaceBridgeScript,
                },
              ]
            : []),
        ]
      : cachedEntries;

  useEffect(() => {
    if (!remoteSurfaceTargetKey) {
      return;
    }
    setCachedEntries(current =>
      current.length === 1 && current[0]?.key === remoteSurfaceTargetKey
        ? current
        : current.filter(entry => entry.key === remoteSurfaceTargetKey)
    );
  }, [remoteSurfaceTargetKey]);

  useEffect(() => {
    if (remoteSurfaceTargetKey && readyByTargetKey[remoteSurfaceTargetKey]) {
      onSetRemoteSurfaceReady(true);
    }
  }, [onSetRemoteSurfaceReady, readyByTargetKey, remoteSurfaceTargetKey]);

  useEffect(() => {
    if (!activeRemoteSurface || !remoteSurfaceWebViewRef.current?.injectJavaScript) {
      return;
    }
    injectSafeMobileJavaScript(
      remoteSurfaceWebViewRef.current,
      'remote-surface-bridge-refresh',
      remoteSurfaceBridgeScript
    );
  }, [activeRemoteSurface, remoteSurfaceBridgeScript, remoteSurfaceWebViewRef]);

  useEffect(() => {
    const previousState = previousAppLifecycleStateRef.current;
    previousAppLifecycleStateRef.current = appLifecycleState;

    const returnedToActive =
      appLifecycleState === 'active' && previousState && previousState !== 'active';
    if (!activeRemoteSurface || !returnedToActive) {
      return;
    }

    setShowLifecycleReconnectOverlay(true);
    if (reconnectOverlayTimeoutRef.current) {
      clearTimeout(reconnectOverlayTimeoutRef.current);
    }
    reconnectOverlayTimeoutRef.current = setTimeout(() => {
      reconnectOverlayTimeoutRef.current = null;
      setShowLifecycleReconnectOverlay(false);
    }, 6000);
  }, [activeRemoteSurface, appLifecycleState]);

  useEffect(() => {
    if (!activeRemoteSurface || !remoteSurfaceWebViewRef.current?.injectJavaScript) {
      return;
    }
    const runtimeUpdateScript = `
(function () {
  try {
    var mobileAppState = ${JSON.stringify(appLifecycleState)};
    window.__AGLIT_MOBILE_APP_STATE__ = mobileAppState;
    if (typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(
        new CustomEvent('aglitMobileAppStateChange', {
          detail: {
            state: mobileAppState,
            reason: 'remote-surface-app-state-change'
          },
        })
      );
    }
  } catch (error) {
    console.warn('aglit-mobile-remote-surface-app-state-sync-error', error);
  }
})();
true;
    `;
    injectSafeMobileJavaScript(
      remoteSurfaceWebViewRef.current,
      'remote-surface-app-state-change',
      runtimeUpdateScript
    );
  }, [activeRemoteSurface, appLifecycleState, remoteSurfaceWebViewRef]);

  useEffect(() => {
    if (
      activeRemoteSurface?.surface !== 'computer' ||
      !remoteSurfaceWebViewRef.current?.injectJavaScript
    ) {
      return;
    }
    const reflowScript = `
(function () {
  try {
    var width = ${JSON.stringify(chatViewportWidth)};
    var height = ${JSON.stringify(chatViewportHeight)};
    window.__AGLIT_MOBILE_SURFACE_VIEWPORT__ = { width: width, height: height };
    var root = document.documentElement;
    if (root && root.style) {
      root.style.setProperty('--aglit-native-surface-width', width + 'px');
      root.style.setProperty('--aglit-native-surface-height', height + 'px');
    }
    if (typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new Event('resize'));
      window.dispatchEvent(new Event('orientationchange'));
    }
  } catch (error) {
    console.warn('aglit-mobile-remote-surface-reflow-error', error);
  }
})();
true;
    `;
    injectSafeMobileJavaScript(
      remoteSurfaceWebViewRef.current,
      'remote-surface-viewport-reflow',
      reflowScript
    );
  }, [
    activeRemoteSurface?.surface,
    chatViewportHeight,
    chatViewportWidth,
    remoteSurfaceWebViewRef,
  ]);

  useEffect(() => {
    return () => {
      if (reconnectOverlayTimeoutRef.current) {
        clearTimeout(reconnectOverlayTimeoutRef.current);
        reconnectOverlayTimeoutRef.current = null;
      }
    };
  }, []);

  if (!activeRemoteSurface && cachedEntries.length === 0) {
    return null;
  }

  const clearLifecycleReconnectOverlay = () => {
    if (reconnectOverlayTimeoutRef.current) {
      clearTimeout(reconnectOverlayTimeoutRef.current);
      reconnectOverlayTimeoutRef.current = null;
    }
    setShowLifecycleReconnectOverlay(false);
  };

  const markEntryReady = (targetKey: string | null) => {
    if (!targetKey) {
      return;
    }
    const timing = remoteSurfaceOpenTimingRef.current[targetKey];
    if (timing && !loggedReadyTargetKeysRef.current[targetKey]) {
      loggedReadyTargetKeysRef.current[targetKey] = true;
      console.log('[remote-surface] ready', {
        surface: timing.surface,
        targetKey,
        elapsedMs: Date.now() - timing.startedAt,
      });
    }
    setReadyByTargetKey(current =>
      current[targetKey] ? current : { ...current, [targetKey]: true }
    );
    setFailedByTargetKey(current => (current[targetKey] ? { ...current, [targetKey]: false } : current));
    if (targetKey === remoteSurfaceTargetKey) {
      onSetRemoteSurfaceReady(true);
    }
  };
  const handleRemoteSurfaceMessage = (
    event: any,
    entry: CachedRemoteSurfaceEntry,
    isActiveEntry: boolean
  ) => {
    try {
      const rawData = event?.nativeEvent?.data;
      const parsed = typeof rawData === 'string' ? JSON.parse(rawData) : null;
      if (parsed?.type === 'remoteTerminalDebug') {
        console.log('[remoteSurfaceTerminalDebug]', parsed.remoteTerminalDebug);
        return;
      }
      if (parsed?.type === 'webViewDocumentState') {
        const text = typeof parsed.text === 'string' ? parsed.text : '';
        if (isActiveEntry) {
          clearLifecycleReconnectOverlay();
        }
        if (
          isActiveEntry &&
          (parsed.remoteDesktopWebRtcDebug ||
            parsed.remoteComputerDebug ||
            parsed.remoteTerminalDebug)
        ) {
          setFailedByTargetKey(current =>
            current[entry.key] ? { ...current, [entry.key]: false } : current
          );
        }
        if (entry.target.surface === 'terminal' && parsed.remoteTerminalDebug) {
          console.log('[remoteSurfaceTerminalDebug]', parsed.remoteTerminalDebug);
        }
        if (entry.target.surface === 'terminal') {
          const hasTerminalUi = text.trim().length > 0 && !/Launching terminal/i.test(text);
          if (hasTerminalUi) {
            markEntryReady(entry.key);
          }
        } else if (entry.target.surface === 'computer') {
          const remoteComputerDebug =
            parsed.remoteComputerDebug && typeof parsed.remoteComputerDebug === 'object'
              ? parsed.remoteComputerDebug
              : null;
          if (parsed.remoteDesktopWebRtcDebug || parsed.videoState) {
            const timing = remoteSurfaceOpenTimingRef.current[entry.key];
            const playerDebug =
              parsed.remoteDesktopWebRtcDebug &&
              typeof parsed.remoteDesktopWebRtcDebug === 'object' &&
              parsed.remoteDesktopWebRtcDebug.player &&
              typeof parsed.remoteDesktopWebRtcDebug.player === 'object'
                ? parsed.remoteDesktopWebRtcDebug.player
                : null;
            const viewerSteps =
              parsed.remoteDesktopWebRtcDebug &&
              typeof parsed.remoteDesktopWebRtcDebug === 'object' &&
              Array.isArray(parsed.remoteDesktopWebRtcDebug.viewerSteps)
                ? parsed.remoteDesktopWebRtcDebug.viewerSteps
                : [];
            const lastViewerStep =
              viewerSteps.length > 0 ? viewerSteps[viewerSteps.length - 1] : null;
            const timingLog = {
              elapsedMs: timing ? Date.now() - timing.startedAt : null,
              targetKey: entry.key,
              sessionId: playerDebug?.sessionId ?? entry.target.sessionId ?? null,
              streamId: playerDebug?.streamId ?? null,
              webRtcBootstrapping: playerDebug?.webRtcBootstrapping ?? null,
              webRtcConnected: playerDebug?.webRtcConnected ?? null,
              hasRenderableVideo: playerDebug?.hasRenderableVideo ?? null,
              hasRemoteStream: playerDebug?.hasRemoteStream ?? null,
              showStatusOverlay: playerDebug?.showStatusOverlay ?? null,
              showControls: playerDebug?.showControls ?? null,
              hideWindowChrome: playerDebug?.hideWindowChrome ?? null,
              controlsRendered: playerDebug?.floatingDesktopControlsRendered ?? null,
              lastViewerStep:
                lastViewerStep && typeof lastViewerStep === 'object'
                  ? {
                      step: lastViewerStep.step ?? null,
                      ts: lastViewerStep.ts ?? null,
                      peerConnectionState: lastViewerStep.peerConnectionState ?? null,
                      peerIceConnectionState: lastViewerStep.peerIceConnectionState ?? null,
                      peerIceGatheringState: lastViewerStep.peerIceGatheringState ?? null,
                      peerSignalingState: lastViewerStep.peerSignalingState ?? null,
                    }
                  : null,
              videoState: parsed.videoState ?? [],
            };
            const timingLogKey = JSON.stringify({
              sessionId: timingLog.sessionId,
              streamId: timingLog.streamId,
              webRtcBootstrapping: timingLog.webRtcBootstrapping,
              webRtcConnected: timingLog.webRtcConnected,
              hasRenderableVideo: timingLog.hasRenderableVideo,
              hasRemoteStream: timingLog.hasRemoteStream,
              showStatusOverlay: timingLog.showStatusOverlay,
              controlsRendered: timingLog.controlsRendered,
              lastViewerStep: timingLog.lastViewerStep,
              videoState: timingLog.videoState,
            });
            if (lastComputerTimingLogRef.current !== timingLogKey) {
              lastComputerTimingLogRef.current = timingLogKey;
              console.log('[remote-surface] computer:stream-timing', timingLog);
            }
            const debugPayload = {
              remoteComputerDebug,
              remoteDesktopWebRtcDebug: parsed.remoteDesktopWebRtcDebug ?? null,
              videoState: parsed.videoState ?? [],
              visibilityState: parsed.visibilityState ?? null,
              isSecureContext: parsed.isSecureContext ?? null,
            };
            try {
              console.log('[remoteSurfaceComputerDebug]', JSON.stringify(debugPayload));
            } catch {
              console.log('[remoteSurfaceComputerDebug]', debugPayload);
            }
          }
          const hydratedFrameCount =
            remoteComputerDebug && typeof remoteComputerDebug.hydratedFrameCount === 'number'
              ? remoteComputerDebug.hydratedFrameCount
              : 0;
          const hasDesktopControls = /TOUCH|SEARCH|PASSWORD|KEYBOARD|Live stream unavailable/i.test(
            text
          );
          const hasDesktopStatus =
            /desktop page is ready|connecting desktop stream|waiting for desktop frames|starting desktop stream|verifying secure remote session|remote access unavailable/i.test(
              text
            );
          if (hydratedFrameCount > 0 || hasDesktopControls || hasDesktopStatus) {
            markEntryReady(entry.key);
          }
        }
      }
    } catch {
      // Non-JSON bridge messages are still handled by the shared WebView bridge.
    }
    if (isActiveEntry) {
      onHandleWebViewMessage(event);
    }
  };
  const isActiveTargetReady =
    Boolean(remoteSurfaceTargetKey && readyByTargetKey[remoteSurfaceTargetKey]) ||
    remoteSurfaceReady;
  const shouldShowVisibleOverlay = Boolean(activeRemoteSurface);
  const shouldShowNativeTerminalHeader = false;
  const terminalHeaderTopInset =
    shouldShowNativeTerminalHeader && Platform.OS === 'ios' ? 50 : 0;
  const terminalHeaderHeight = shouldShowNativeTerminalHeader
    ? terminalHeaderTopInset + 46
    : 0;
  const remoteSurfaceContentStyle = {
    width: chatViewportWidth,
    height: chatViewportHeight,
  };
  const shouldShowReconnectOverlay =
    shouldShowVisibleOverlay &&
    showLifecycleReconnectOverlay &&
    (activeRemoteSurface?.surface === 'computer' || activeRemoteSurface?.surface === 'terminal');
  const activeTargetFailed = Boolean(
    remoteSurfaceTargetKey && failedByTargetKey[remoteSurfaceTargetKey]
  );
  const shouldShowDeviceUnreachableOverlay =
    shouldShowVisibleOverlay &&
    activeTargetFailed &&
    (activeRemoteSurface?.surface === 'computer' || activeRemoteSurface?.surface === 'terminal');
  const shouldShowNativeSurfaceBack =
    shouldShowVisibleOverlay &&
    (activeRemoteSurface?.surface === 'computer' || activeRemoteSurface?.surface === 'terminal');
  const overlayContainerStyle = shouldShowVisibleOverlay
    ? [
        styles.chatOverlay,
        {
          width: chatViewportWidth,
          height: windowHeight,
        },
      ]
    : [
        {
          position: 'absolute' as const,
          left: -9999,
          top: -9999,
          width: 1,
          height: 1,
          opacity: 0,
        },
      ];

  const overlay = (
    <View style={overlayContainerStyle} pointerEvents={shouldShowVisibleOverlay ? 'auto' : 'none'}>
      <View style={[styles.chatContent, remoteSurfaceContentStyle]}>
        {entriesToRender.map(entry => {
          const isActiveEntry = entry.key === remoteSurfaceTargetKey;
          const usesEmbeddedBackChrome = entry.target.surface === 'computer';
          const isEntryReady =
            Boolean(readyByTargetKey[entry.key]) || (isActiveEntry && remoteSurfaceReady);
          const isEntryFailed = Boolean(failedByTargetKey[entry.key]);
          return (
            <WebView
              key={`remote-surface-webview-${webViewReloadKey}-${entry.key}-${entry.sourceFingerprint}`}
              ref={isActiveEntry ? remoteSurfaceWebViewRef : undefined}
              source={entry.source}
              startInLoadingState={false}
              containerStyle={{ backgroundColor: '#020617' }}
              style={[
                styles.chatWebView,
                surfaceWebViewStyle,
                {
                  position: 'absolute',
                  top: 0,
                  right: 0,
                  bottom: 0,
                  left: 0,
                  ...(entry.target.surface === 'terminal'
                    ? {
                        top: terminalHeaderHeight,
                      }
                    : null),
                  opacity:
                    isActiveEntry && !isEntryFailed && (isEntryReady || usesEmbeddedBackChrome)
                      ? 1
                      : 0,
                  zIndex: isActiveEntry ? 2 : 1,
                },
              ]}
              opaque={false}
              injectedJavaScriptBeforeContentLoaded={entry.bridgeScript}
              injectedJavaScript="true;"
              javaScriptEnabled
              domStorageEnabled
              allowsInlineMediaPlayback
              mediaPlaybackRequiresUserAction={false}
              mediaCapturePermissionGrantType="grant"
              sharedCookiesEnabled
              cacheEnabled
              scrollEnabled={entry.target.surface !== 'computer'}
              bounces={false}
              originWhitelist={['https://*', 'http://*', 'blob:*', 'about:blank']}
              allowUniversalAccessFromFileURLs
              allowFileAccess
              allowFileAccessFromFileURLs
              mixedContentMode="always"
              setSupportMultipleWindows={false}
              overScrollMode="never"
              contentInsetAdjustmentBehavior="never"
              automaticallyAdjustContentInsets={false}
              showsHorizontalScrollIndicator={false}
              showsVerticalScrollIndicator={false}
              scalesPageToFit={entry.target.surface !== 'computer'}
              textZoom={100}
              setBuiltInZoomControls={entry.target.surface !== 'computer'}
              setDisplayZoomControls={false}
              pullToRefreshEnabled={false}
              allowsBackForwardNavigationGestures={false}
              onShouldStartLoadWithRequest={request => {
                const url = request?.url ?? '';
                if (!url) {
                  return true;
                }
                const isTopFrame = request?.isTopFrame !== false;
                if (shouldInterceptWebBackNavigation(url)) {
                  onCloseRemoteSurface();
                  return false;
                }
                if (isTopFrame && /^https?:/i.test(url)) {
                  const nextTarget = parseMobileRemoteSurfaceNavigationTarget(url);
                  if (
                    !nextTarget ||
                    nextTarget.surface !== entry.target.surface ||
                    nextTarget.deviceId !== entry.target.deviceId
                  ) {
                    console.warn(
                      '[remote-surface] blocked top-frame navigation away from cached surface',
                      {
                        surface: entry.target.surface,
                        deviceId: entry.target.deviceId,
                        url,
                      }
                    );
                    return false;
                  }
                }
                if (url.startsWith('devtools://') || url.startsWith('chrome://')) {
                  return false;
                }
                if (Platform.OS === 'android' && url.startsWith('intent://')) {
                  return false;
                }
                return true;
              }}
              onMessage={event => handleRemoteSurfaceMessage(event, entry, isActiveEntry)}
              onError={syntheticEvent => {
                if (!isActiveEntry) {
                  return;
                }
                const { nativeEvent } = syntheticEvent;
                console.error('Remote surface WebView error:', nativeEvent);
                onHandleTransientWebViewError(
                  nativeEvent?.code ? Number(nativeEvent.code) : undefined
                );
              }}
              onHttpError={syntheticEvent => {
                if (!isActiveEntry) {
                  return;
                }
                const { nativeEvent } = syntheticEvent;
                console.error(
                  'Remote surface WebView HTTP error:',
                  nativeEvent.statusCode,
                  nativeEvent.url
                );
                if (nativeEvent.statusCode >= 500) {
                  setFailedByTargetKey(current => ({ ...current, [entry.key]: true }));
                  setReadyByTargetKey(current =>
                    current[entry.key] ? { ...current, [entry.key]: false } : current
                  );
                  onSetRemoteSurfaceReady(false);
                  setShowLifecycleReconnectOverlay(true);
                }
                onHandleTransientWebViewError(nativeEvent.statusCode);
              }}
              onLoadProgress={syntheticEvent => {
                const { nativeEvent } = syntheticEvent;
                if (
                  entry.target.surface !== 'computer' &&
                  entry.target.surface !== 'terminal' &&
                  nativeEvent.progress >= 0.85 &&
                  nativeEvent.url &&
                  !nativeEvent.url.startsWith('about:blank')
                ) {
                  markEntryReady(entry.key);
                }
              }}
              onLoadEnd={syntheticEvent => {
                const { nativeEvent } = syntheticEvent;
                if (isActiveEntry && !failedByTargetKey[entry.key] && webViewRetryTimeoutRef.current) {
                  clearTimeout(webViewRetryTimeoutRef.current);
                  webViewRetryTimeoutRef.current = null;
                }
                if (
                  entry.target.surface !== 'computer' &&
                  entry.target.surface !== 'terminal' &&
                  nativeEvent.loading === false &&
                  typeof nativeEvent.url === 'string' &&
                  nativeEvent.url.length > 0
                ) {
                  markEntryReady(entry.key);
                }
              }}
            />
          );
        })}
        {shouldShowVisibleOverlay &&
        (!isActiveTargetReady || (remoteSurfaceTargetKey && failedByTargetKey[remoteSurfaceTargetKey])) &&
        activeRemoteSurface?.surface !== 'computer' ? (
          <View
            pointerEvents="none"
            style={{
              position: 'absolute',
              top:
                activeRemoteSurface?.surface === 'terminal'
                  ? terminalHeaderHeight
                  : 0,
              right: 0,
              bottom: 0,
              left: 0,
              zIndex: 20,
              backgroundColor: '#020617',
            }}
          />
        ) : null}
        {shouldShowDeviceUnreachableOverlay ? (
          <View
            pointerEvents="none"
            style={{
              position: 'absolute',
              top: activeRemoteSurface?.surface === 'terminal' ? terminalHeaderHeight : 0,
              right: 0,
              bottom: 0,
              left: 0,
              zIndex: 40,
              alignItems: 'center',
              justifyContent: 'center',
              paddingHorizontal: 28,
              backgroundColor: '#020617',
            }}
          >
            <View
              style={{
                maxWidth: 330,
                borderRadius: 18,
                paddingHorizontal: 18,
                paddingVertical: 16,
                backgroundColor: 'rgba(15, 23, 42, 0.96)',
                borderWidth: 1,
                borderColor: 'rgba(148, 163, 184, 0.34)',
              }}
            >
              <Text
                style={{
                  color: '#f8fafc',
                  fontSize: 16,
                  fontWeight: '800',
                  textAlign: 'center',
                }}
              >
                Device unreachable
              </Text>
              <Text
                style={{
                  marginTop: 8,
                  color: '#cbd5e1',
                  fontSize: 13,
                  fontWeight: '600',
                  lineHeight: 18,
                  textAlign: 'center',
                }}
              >
                Reconnecting to the live stream...
              </Text>
            </View>
          </View>
        ) : shouldShowReconnectOverlay ? (
          <View
            pointerEvents="none"
            style={{
              position: 'absolute',
              top:
                activeRemoteSurface?.surface === 'terminal'
                  ? terminalHeaderHeight + 10
                  : Platform.OS === 'ios'
                    ? 18
                    : 14,
              alignSelf: 'center',
              zIndex: 45,
              paddingHorizontal: 14,
              paddingVertical: 8,
              borderRadius: 999,
              backgroundColor: 'rgba(15, 23, 42, 0.82)',
              borderWidth: 1,
              borderColor: 'rgba(148, 163, 184, 0.28)',
            }}
          >
            <Text style={{ color: '#f8fafc', fontSize: 13, fontWeight: '700' }}>
              Reconnecting
            </Text>
          </View>
        ) : null}
        {shouldShowNativeSurfaceBack ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Back from ${activeRemoteSurface?.surface === 'terminal' ? 'terminal' : 'desktop'}`}
            hitSlop={14}
            onPress={onCloseRemoteSurface}
            style={{
              position: 'absolute',
              left: 12,
              top:
                activeRemoteSurface?.surface === 'computer'
                  ? Platform.OS === 'ios'
                    ? 12
                    : 10
                  : Platform.OS === 'ios'
                    ? 48
                    : 14,
              zIndex: 80,
              width: 44,
              height: 44,
              borderRadius: 22,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: 'rgba(15, 23, 42, 0.88)',
              borderWidth: 1,
              borderColor: 'rgba(148, 163, 184, 0.45)',
            }}
          >
            <Text style={{ color: '#f8fafc', fontSize: 28, fontWeight: '700', lineHeight: 32 }}>
              ‹
            </Text>
          </Pressable>
        ) : null}
        {shouldShowNativeTerminalHeader ? (
          <View
            style={[
              styles.remoteOverlayHeader,
              {
                position: 'absolute',
                top: 0,
                right: 0,
                left: 0,
                height: terminalHeaderHeight,
                paddingTop: terminalHeaderTopInset,
                zIndex: 55,
              },
            ]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Back from terminal"
              hitSlop={12}
              onPress={onCloseRemoteSurface}
              style={styles.remoteOverlayBackButton}
            >
              <Text style={{ color: '#f8fafc', fontSize: 28, fontWeight: '700' }}>‹</Text>
            </Pressable>
            <Text numberOfLines={1} style={styles.remoteOverlayTitle}>
              Terminal
            </Text>
            <View style={styles.remoteOverlayHeaderSpacer} />
          </View>
        ) : null}
      </View>
    </View>
  );

  return overlay;
}
