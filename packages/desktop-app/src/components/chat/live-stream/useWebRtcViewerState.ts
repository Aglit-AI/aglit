import { useEffect, useMemo, useRef, useState } from 'react';

import type { RemoteDesktopInputTransport } from './cloudflareRealtimeProtocol';
import { WEBRTC_RETRY_EVENT, getWebRtcLiveStreamKey } from './webRtcLiveStreamState';
import { shouldKeepWebRtcViewerActive } from './useWebRtcLiveStreamViewerHelpers';

type UseWebRtcViewerStateOptions = {
  sessionId?: string | null;
  streamId?: string | null;
};

// Background automation must be able to keep using a live desktop stream, but an abandoned
// mini-chat must not decode video indefinitely. Any real or synthetic interaction renews this
// lease; a true unload still tears the viewer down immediately.
export const WEBRTC_HIDDEN_IDLE_TIMEOUT_MS = 2 * 60_000;
export const WEBRTC_VIEWER_ACTIVITY_EVENT = 'aglitRemoteDesktopViewerActivity';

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
  const webRtcHiddenIdleTimerRef = useRef<number | null>(null);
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

    const cancelHiddenIdleTimer = () => {
      if (webRtcHiddenIdleTimerRef.current === null) {
        return;
      }
      window.clearTimeout(webRtcHiddenIdleTimerRef.current);
      webRtcHiddenIdleTimerRef.current = null;
    };

    const renewHiddenIdleLease = () => {
      cancelHiddenIdleTimer();
      if (document.visibilityState === 'visible') {
        setWebRtcClientActive(computeIsActive());
        return;
      }
      setWebRtcClientActive(true);
      webRtcHiddenIdleTimerRef.current = window.setTimeout(() => {
        webRtcHiddenIdleTimerRef.current = null;
        if (document.visibilityState !== 'visible') {
          setWebRtcClientActive(false);
        }
      }, WEBRTC_HIDDEN_IDLE_TIMEOUT_MS);
    };

    const updateActiveState = () => {
      if (computeIsActive()) {
        cancelHiddenIdleTimer();
        setWebRtcClientActive(true);
        return;
      }
      if (document.visibilityState !== 'visible') {
        renewHiddenIdleLease();
        return;
      }
      cancelHiddenIdleTimer();
      setWebRtcClientActive(false);
    };

    const handlePageHide = (event: PageTransitionEvent) => {
      if (event.persisted) {
        renewHiddenIdleLease();
        return;
      }
      cancelHiddenIdleTimer();
      setWebRtcClientActive(false);
    };

    updateActiveState();
    document.addEventListener('visibilitychange', updateActiveState);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pageshow', updateActiveState);
    window.addEventListener('focus', updateActiveState);
    window.addEventListener('pointermove', renewHiddenIdleLease, { passive: true });
    window.addEventListener('pointerdown', renewHiddenIdleLease, { passive: true });
    window.addEventListener('keydown', renewHiddenIdleLease);
    window.addEventListener('wheel', renewHiddenIdleLease, { passive: true });
    window.addEventListener('touchstart', renewHiddenIdleLease, { passive: true });
    window.addEventListener('input', renewHiddenIdleLease);
    window.addEventListener(WEBRTC_VIEWER_ACTIVITY_EVENT, renewHiddenIdleLease);
    window.addEventListener(
      'aglitMobileAppStateChange',
      updateActiveState as unknown as EventListener
    );

    return () => {
      cancelHiddenIdleTimer();
      document.removeEventListener('visibilitychange', updateActiveState);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pageshow', updateActiveState);
      window.removeEventListener('focus', updateActiveState);
      window.removeEventListener('pointermove', renewHiddenIdleLease);
      window.removeEventListener('pointerdown', renewHiddenIdleLease);
      window.removeEventListener('keydown', renewHiddenIdleLease);
      window.removeEventListener('wheel', renewHiddenIdleLease);
      window.removeEventListener('touchstart', renewHiddenIdleLease);
      window.removeEventListener('input', renewHiddenIdleLease);
      window.removeEventListener(WEBRTC_VIEWER_ACTIVITY_EVENT, renewHiddenIdleLease);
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
