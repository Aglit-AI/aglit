import { useContext, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';

import {
  readDocumentVisibility,
  subscribeToDocumentVisibility,
} from '../../../hooks/useDocumentVisibility';

import { LiveStreamSurfaceActivity } from './liveStreamSurfaceActivity';

import type { RemoteDesktopInputTransport } from './cloudflareRealtimeProtocol';
import { WEBRTC_RETRY_EVENT, getWebRtcLiveStreamKey } from './webRtcLiveStreamState';

type UseWebRtcViewerStateOptions = {
  sessionId?: string | null;
  streamId?: string | null;
  registeredDeviceId?: string | null;
  releaseWhenHidden?: boolean;
};

// A hidden browser tab (another tab, a minimized window, or a window macOS reports
// as fully covered) keeps its stream for 30 minutes, so glancing at other work
// never drops the desktop. A 30 s grace turned every such glance into a teardown
// and reconnect. Surfaces concealed by the layout release sooner. The shared
// visibility helper honors browser automation and native lifecycle.
const HIDDEN_VIEWER_GRACE_MS = 30 * 60 * 1_000;
const CONCEALED_SURFACE_GRACE_MS = 30_000;
const isNativeMobileViewer = (): boolean =>
  typeof window !== 'undefined' && (window as any).__AGLIT_MOBILE_CLIENT__ === true;

export const useWebRtcViewerState = ({
  sessionId,
  streamId,
  registeredDeviceId,
  releaseWhenHidden = false,
}: UseWebRtcViewerStateOptions) => {
  const surfaceVisible = useContext(LiveStreamSurfaceActivity);
  const [webRtcRemoteStream, setWebRtcRemoteStream] = useState<MediaStream | null>(null);
  const [webRtcConnected, setWebRtcConnected] = useState(false);
  const [webRtcBootstrapping, setWebRtcBootstrapping] = useState(false);
  const [webRtcUnavailableMessage, setWebRtcUnavailableMessage] = useState<string | null>(null);
  const [webRtcClientActive, setWebRtcClientActive] = useState(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return true;
    }
    // A viewer first mounted in a background tab or concealed layout slot has
    // no established peer to keep warm. Avoid creating one just to tear it
    // down after the hidden-viewer grace period.
    return surfaceVisible && readDocumentVisibility();
  });
  const [restartNonce, setRestartNonce] = useState(0);

  const webRtcPeerRef = useRef<RTCPeerConnection | null>(null);
  const webRtcInputReliableChannelRef = useRef<RemoteDesktopInputTransport | null>(null);
  const webRtcInputVolatileChannelRef = useRef<RemoteDesktopInputTransport | null>(null);
  const webRtcPollTimerRef = useRef<number | null>(null);
  const [webRtcSessionId, setWebRtcSessionId] = useState<string | null>(null);
  const webRtcSessionIdValueRef = useRef<string | null>(null);
  // Phone taps/type need the WebRTC session id in React state. Writing only a
  // ref left interaction.isReady false after the host finished connecting.
  const webRtcSessionIdRef = useMemo<MutableRefObject<string | null>>(
    () => ({
      get current() {
        return webRtcSessionIdValueRef.current;
      },
      set current(next) {
        webRtcSessionIdValueRef.current = next;
        setWebRtcSessionId(previous => (previous === next ? previous : next));
      },
    }),
    []
  );
  const webRtcSinceRef = useRef(0);
  const webRtcConnectedRef = useRef(false);
  const webRtcHasConnectedRef = useRef(false);
  const webRtcStartingRef = useRef(false);
  const webRtcVideoRef = useRef<HTMLVideoElement | null>(null);
  const webRtcConnectTimeoutRef = useRef<number | null>(null);
  const webRtcRestartTimerRef = useRef<number | null>(null);
  const webRtcInstanceTokenRef = useRef(0);
  const webRtcSoftRetryCountRef = useRef(0);
  const webRtcStateKey = useMemo(
    () =>
      getWebRtcLiveStreamKey(
        sessionId,
        registeredDeviceId ? `${streamId}:${registeredDeviceId}` : streamId
      ),
    [sessionId, streamId, registeredDeviceId]
  );

  useEffect(() => {
    webRtcConnectedRef.current = webRtcConnected;
    if (webRtcConnected) {
      webRtcHasConnectedRef.current = true;
    }
  }, [webRtcConnected]);

  useEffect(() => {
    webRtcHasConnectedRef.current = false;
    webRtcSessionIdRef.current = null;
  }, [webRtcSessionIdRef, webRtcStateKey]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const handleRetry = (event: Event) => {
      const nextStreamId = (event as CustomEvent<{ streamId?: string }>).detail?.streamId;
      if (!nextStreamId || nextStreamId !== webRtcStateKey) {
        return;
      }
      setWebRtcUnavailableMessage(null);
      webRtcSoftRetryCountRef.current = 0;
      setRestartNonce(version => version + 1);
    };
    window.addEventListener(WEBRTC_RETRY_EVENT, handleRetry as EventListener);
    return () => {
      window.removeEventListener(WEBRTC_RETRY_EVENT, handleRetry as EventListener);
    };
  }, [webRtcStateKey]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }

    let hiddenTimer: ReturnType<typeof setTimeout> | undefined;
    const updateActiveState = () => {
      const mobileState = (window as any).__AGLIT_MOBILE_APP_STATE__;
      const visible = readDocumentVisibility();
      if (releaseWhenHidden) {
        // A visible desktop stays live while the address bar, DevTools, or another
        // application has keyboard focus. Explicit automation visibility also
        // keeps a background verification surface active without stealing focus.
        const foreground = surfaceVisible && visible;
        if (foreground) {
          clearTimeout(hiddenTimer);
          hiddenTimer = undefined;
          setWebRtcClientActive(true);
        } else if (hiddenTimer === undefined) {
          hiddenTimer = setTimeout(() => setWebRtcClientActive(false), CONCEALED_SURFACE_GRACE_MS);
        }
        return;
      }
      if (
        surfaceVisible && (typeof mobileState === 'string' || visible)
      ) {
        clearTimeout(hiddenTimer);
        hiddenTimer = undefined;
        setWebRtcClientActive(visible);
      } else if (hiddenTimer === undefined) {
        hiddenTimer = setTimeout(() => {
          setWebRtcClientActive(false);
        }, surfaceVisible ? HIDDEN_VIEWER_GRACE_MS : CONCEALED_SURFACE_GRACE_MS);
      }
    };
    const unsubscribeVisibility = subscribeToDocumentVisibility(updateActiveState);

    const handlePageHide = (event: PageTransitionEvent) => {
      if (isNativeMobileViewer()) {
        updateActiveState();
        return;
      }
      if (event.persisted) {
        updateActiveState();
        return;
      }
      setWebRtcClientActive(false);
    };

    updateActiveState();
    document.addEventListener('visibilitychange', updateActiveState);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pageshow', updateActiveState);
    window.addEventListener('focus', updateActiveState);
    window.addEventListener('blur', updateActiveState);
    window.addEventListener(
      'aglitMobileAppStateChange',
      updateActiveState as unknown as EventListener
    );

    return () => {
      clearTimeout(hiddenTimer);
      unsubscribeVisibility();
      document.removeEventListener('visibilitychange', updateActiveState);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pageshow', updateActiveState);
      window.removeEventListener('focus', updateActiveState);
      window.removeEventListener('blur', updateActiveState);
      window.removeEventListener(
        'aglitMobileAppStateChange',
        updateActiveState as unknown as EventListener
      );
    };
  }, [releaseWhenHidden, surfaceVisible]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const shouldLogViewerState =
      (window as any).__AGLIT_DEBUG_WEBRTC__ === true ||
      window.location.search.includes('debugWebRtc=1') ||
      window.localStorage.getItem('aglit.debugWebRtc') === '1';
    const debugState = {
      component: 'useWebRtcViewerState',
      sessionId: sessionId ?? null,
      streamId: streamId ?? null,
      mobileAppState:
        typeof (window as any).__AGLIT_MOBILE_APP_STATE__ === 'string'
          ? (window as any).__AGLIT_MOBILE_APP_STATE__
          : null,
      documentVisibility: typeof document !== 'undefined' ? document.visibilityState : null,
      webRtcClientActive,
      webRtcConnected,
      webRtcBootstrapping,
      hasRemoteStream: Boolean(webRtcRemoteStream),
      webRtcUnavailableMessage: webRtcUnavailableMessage ?? null,
      webRtcStateKey,
    };
    const nextDebugState = {
      ...((window as any).__aglitRemoteDesktopWebRtcDebugState ?? {}),
      viewerState: debugState,
    };
    (window as any).__aglitRemoteDesktopWebRtcDebugState = nextDebugState;
    (window as any).__AGLIT_REMOTE_DESKTOP_WEBRTC_DEBUG__ = nextDebugState;
    if (shouldLogViewerState) {
      console.log('[WebRTCLiveStreamWindow] Viewer state', debugState);
    }
  }, [
    sessionId,
    streamId,
    webRtcBootstrapping,
    webRtcClientActive,
    webRtcConnected,
    webRtcRemoteStream,
    webRtcStateKey,
    webRtcUnavailableMessage,
  ]);

  return {
    restartNonce,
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
    webRtcRemoteStream,
    webRtcRestartTimerRef,
    webRtcSessionId,
    webRtcSessionIdRef,
    webRtcSinceRef,
    webRtcSoftRetryCountRef,
    webRtcStartingRef,
    webRtcStateKey,
    webRtcUnavailableMessage,
    webRtcVideoRef,
  };
};
