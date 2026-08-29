import { useEffect, useMemo, useRef, useState } from 'react';

import type { RemoteDesktopInputTransport } from './cloudflareRealtimeProtocol';
import { WEBRTC_RETRY_EVENT, getWebRtcLiveStreamKey } from './webRtcLiveStreamState';
import { shouldKeepWebRtcViewerActive } from './useWebRtcLiveStreamViewerHelpers';

type UseWebRtcViewerStateOptions = {
  sessionId?: string | null;
  streamId?: string | null;
};

// A decoded desktop stream is one of the most expensive things a background tab can
// retain. Keep it alive for ten minutes after a tab becomes hidden so ordinary tab
// switches do not tear down the viewer. The player captures its current frame before
// this expires, so a later return still has an immediate visual placeholder while a
// fresh viewer attaches to the warm publisher.
export const WEBRTC_HIDDEN_TAB_GRACE_MS = 10 * 60_000;

export const useWebRtcViewerState = ({ sessionId, streamId }: UseWebRtcViewerStateOptions) => {
  const [webRtcRemoteStream, setWebRtcRemoteStream] = useState<MediaStream | null>(null);
  const [webRtcConnected, setWebRtcConnected] = useState(false);
  const [webRtcBootstrapping, setWebRtcBootstrapping] = useState(false);
  const [webRtcUnavailableMessage, setWebRtcUnavailableMessage] = useState<string | null>(null);
  const [webRtcClientActive, setWebRtcClientActive] = useState(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return true;
    }
    const mobileState = (window as any).__AGLIT_MOBILE_APP_STATE__;
    return shouldKeepWebRtcViewerActive({
      mobileState: typeof mobileState === 'string' ? mobileState : undefined,
      visibilityState: document.visibilityState,
    });
  });
  const [restartNonce, setRestartNonce] = useState(0);

  const webRtcPeerRef = useRef<RTCPeerConnection | null>(null);
  const webRtcInputReliableChannelRef = useRef<RemoteDesktopInputTransport | null>(null);
  const webRtcInputVolatileChannelRef = useRef<RemoteDesktopInputTransport | null>(null);
  const webRtcPollTimerRef = useRef<number | null>(null);
  const webRtcSessionIdRef = useRef<string | null>(null);
  const webRtcSinceRef = useRef(0);
  const webRtcConnectedRef = useRef(false);
  const webRtcStartingRef = useRef(false);
  const webRtcVideoRef = useRef<HTMLVideoElement | null>(null);
  const webRtcConnectTimeoutRef = useRef<number | null>(null);
  const webRtcRestartTimerRef = useRef<number | null>(null);
  const webRtcHiddenTabTimerRef = useRef<number | null>(null);
  const webRtcInstanceTokenRef = useRef(0);
  const webRtcSoftRetryCountRef = useRef(0);
  const webRtcStateKey = useMemo(
    () => getWebRtcLiveStreamKey(sessionId, streamId),
    [sessionId, streamId]
  );

  useEffect(() => {
    webRtcConnectedRef.current = webRtcConnected;
  }, [webRtcConnected]);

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

    const computeIsActive = (): boolean => {
      const mobileState = (window as any).__AGLIT_MOBILE_APP_STATE__;
      return shouldKeepWebRtcViewerActive({
        mobileState: typeof mobileState === 'string' ? mobileState : undefined,
        visibilityState: document.visibilityState,
      });
    };

    const cancelHiddenTabTeardown = () => {
      if (webRtcHiddenTabTimerRef.current === null) {
        return;
      }
      window.clearTimeout(webRtcHiddenTabTimerRef.current);
      webRtcHiddenTabTimerRef.current = null;
    };

    const scheduleHiddenTabTeardown = () => {
      if (webRtcHiddenTabTimerRef.current !== null) {
        return;
      }
      webRtcHiddenTabTimerRef.current = window.setTimeout(() => {
        webRtcHiddenTabTimerRef.current = null;
        if (!computeIsActive()) {
          setWebRtcClientActive(false);
        }
      }, WEBRTC_HIDDEN_TAB_GRACE_MS);
    };

    const updateActiveState = () => {
      if (computeIsActive()) {
        cancelHiddenTabTeardown();
        setWebRtcClientActive(true);
        return;
      }
      scheduleHiddenTabTeardown();
    };

    const handlePageHide = (event: PageTransitionEvent) => {
      if (event.persisted) {
        scheduleHiddenTabTeardown();
        return;
      }
      cancelHiddenTabTeardown();
      setWebRtcClientActive(false);
    };

    updateActiveState();
    document.addEventListener('visibilitychange', updateActiveState);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pageshow', updateActiveState);
    window.addEventListener('focus', updateActiveState);
    window.addEventListener(
      'aglitMobileAppStateChange',
      updateActiveState as unknown as EventListener
    );

    return () => {
      cancelHiddenTabTeardown();
      document.removeEventListener('visibilitychange', updateActiveState);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pageshow', updateActiveState);
      window.removeEventListener('focus', updateActiveState);
      window.removeEventListener(
        'aglitMobileAppStateChange',
        updateActiveState as unknown as EventListener
      );
    };
  }, []);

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
    webRtcSessionIdRef,
    webRtcSinceRef,
    webRtcSoftRetryCountRef,
    webRtcStartingRef,
    webRtcStateKey,
    webRtcUnavailableMessage,
    webRtcVideoRef,
  };
};
