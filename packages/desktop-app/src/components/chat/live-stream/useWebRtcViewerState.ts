import { useEffect, useMemo, useRef, useState } from 'react';

import type { RemoteDesktopInputTransport } from './cloudflareRealtimeProtocol';
import { WEBRTC_RETRY_EVENT, getWebRtcLiveStreamKey } from './webRtcLiveStreamState';

type UseWebRtcViewerStateOptions = {
  sessionId?: string | null;
  streamId?: string | null;
};

// A browser visibility change must not replace an established WebRTC viewer/control identity.
// Keep connected peers alive while hidden, but pause a never-connected or failed viewer so a
// background tab cannot spin in a session-creation loop. Native mobile backgrounding suspends
// only that device's viewer; it does not affect the publisher or any other viewer.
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
    if (mobileState === 'background') {
      return false;
    }
    if (typeof mobileState === 'string') {
      return true;
    }
    return document.visibilityState !== 'hidden';
  });
  const [restartNonce, setRestartNonce] = useState(0);

  const webRtcPeerRef = useRef<RTCPeerConnection | null>(null);
  const webRtcInputReliableChannelRef = useRef<RemoteDesktopInputTransport | null>(null);
  const webRtcInputVolatileChannelRef = useRef<RemoteDesktopInputTransport | null>(null);
  const webRtcPollTimerRef = useRef<number | null>(null);
  const webRtcSessionIdRef = useRef<string | null>(null);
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
    () => getWebRtcLiveStreamKey(sessionId, streamId),
    [sessionId, streamId]
  );

  useEffect(() => {
    webRtcConnectedRef.current = webRtcConnected;
    if (webRtcConnected) {
      webRtcHasConnectedRef.current = true;
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      const mobileState = (window as any).__AGLIT_MOBILE_APP_STATE__;
      setWebRtcClientActive(
        mobileState === 'background'
          ? false
          : typeof mobileState === 'string'
            ? true
            : webRtcHasConnectedRef.current
      );
    }
  }, [webRtcConnected]);

  useEffect(() => {
    webRtcHasConnectedRef.current = false;
  }, [webRtcStateKey]);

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
      if (mobileState === 'background') {
        return false;
      }
      if (typeof mobileState === 'string') {
        return true;
      }
      if (document.visibilityState === 'hidden') {
        return webRtcHasConnectedRef.current;
      }
      return true;
    };

    const updateActiveState = () => {
      setWebRtcClientActive(computeIsActive());
    };

    const handlePageHide = (event: PageTransitionEvent) => {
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
    window.addEventListener(
      'aglitMobileAppStateChange',
      updateActiveState as unknown as EventListener
    );

    return () => {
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
