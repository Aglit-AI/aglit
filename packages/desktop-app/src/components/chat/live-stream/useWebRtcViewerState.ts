import { useEffect, useMemo, useRef, useState } from 'react';

import { runtimeAPI } from '../../../api/runtime-api';
import { isRemoteUserChat } from '../../../config/api';
import {
  WEBRTC_RETRY_EVENT,
  enableWebRtcForStream,
  getWebRtcLiveStreamKey,
  isWebRtcDisabledForStream,
} from './webRtcLiveStreamState';

type UseWebRtcViewerStateOptions = {
  sessionId?: string | null;
  streamId?: string | null;
};

export const useWebRtcViewerState = ({ sessionId, streamId }: UseWebRtcViewerStateOptions) => {
  const requiresRemoteCrypto = isRemoteUserChat();
  const shouldSuspendForBackground = (() => {
    if (typeof window === 'undefined') {
      return true;
    }
    const mobileState = (window as any).__AGLIT_MOBILE_APP_STATE__;
    if (typeof mobileState === 'string') {
      return true;
    }
    return Boolean((window as { electronAPI?: unknown }).electronAPI);
  })();
  const [webRtcRemoteStream, setWebRtcRemoteStream] = useState<MediaStream | null>(null);
  const [webRtcConnected, setWebRtcConnected] = useState(false);
  const [webRtcBootstrapping, setWebRtcBootstrapping] = useState(false);
  const [webRtcUnavailableMessage, setWebRtcUnavailableMessage] = useState<string | null>(null);
  const [fallbackToFrames, setFallbackToFrames] = useState(() =>
    isWebRtcDisabledForStream(getWebRtcLiveStreamKey(sessionId, streamId))
  );
  const [webRtcClientActive, setWebRtcClientActive] = useState(() => {
    if (
      shouldSuspendForBackground &&
      typeof document !== 'undefined' &&
      document.visibilityState === 'hidden'
    ) {
      return false;
    }
    if (typeof window !== 'undefined') {
      const mobileState = (window as any).__AGLIT_MOBILE_APP_STATE__;
      if (typeof mobileState === 'string' && mobileState === 'background') {
        return false;
      }
    }
    return true;
  });
  const [webRtcRemoteCryptoReady, setWebRtcRemoteCryptoReady] = useState(
    () => !requiresRemoteCrypto
  );
  const [restartNonce, setRestartNonce] = useState(0);

  const webRtcPeerRef = useRef<RTCPeerConnection | null>(null);
  const webRtcInputReliableChannelRef = useRef<RTCDataChannel | null>(null);
  const webRtcInputVolatileChannelRef = useRef<RTCDataChannel | null>(null);
  const webRtcPollTimerRef = useRef<number | null>(null);
  const webRtcSessionIdRef = useRef<string | null>(null);
  const webRtcSinceRef = useRef(0);
  const webRtcConnectedRef = useRef(false);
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
  }, [webRtcConnected]);

  useEffect(() => {
    setFallbackToFrames(isWebRtcDisabledForStream(webRtcStateKey));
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
      enableWebRtcForStream(webRtcStateKey);
      setFallbackToFrames(false);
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
      if (typeof mobileState === 'string') {
        return mobileState !== 'background' && document.visibilityState !== 'hidden';
      }
      if (!shouldSuspendForBackground) {
        return true;
      }
      return document.visibilityState !== 'hidden';
    };

    const updateActiveState = () => {
      setWebRtcClientActive(prev => {
        const next = computeIsActive();
        return prev === next ? prev : next;
      });
    };

    const handlePageHide = () => {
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
    if (!requiresRemoteCrypto || typeof window === 'undefined') {
      setWebRtcRemoteCryptoReady(true);
      return;
    }

    let cancelled = false;

    const refreshCryptoReady = async () => {
      const nextReady = await runtimeAPI.hasSecurityEncryptionKey().catch(() => false);
      if (!cancelled) {
        setWebRtcRemoteCryptoReady(prev => (prev === nextReady ? prev : nextReady));
      }
    };

    void refreshCryptoReady();

    const handleRuntimeUpdate = () => {
      void refreshCryptoReady();
    };

    window.addEventListener(
      'aglitMobileBridgeRuntimeUpdated',
      handleRuntimeUpdate as unknown as EventListener
    );
    window.addEventListener(
      'aglitMobileAppStateChange',
      handleRuntimeUpdate as unknown as EventListener
    );
    window.addEventListener('focus', handleRuntimeUpdate);
    window.addEventListener('pageshow', handleRuntimeUpdate);

    return () => {
      cancelled = true;
      window.removeEventListener(
        'aglitMobileBridgeRuntimeUpdated',
        handleRuntimeUpdate as unknown as EventListener
      );
      window.removeEventListener(
        'aglitMobileAppStateChange',
        handleRuntimeUpdate as unknown as EventListener
      );
      window.removeEventListener('focus', handleRuntimeUpdate);
      window.removeEventListener('pageshow', handleRuntimeUpdate);
    };
  }, [requiresRemoteCrypto]);

  useEffect(() => {
    const video = webRtcVideoRef.current;
    if (!video) {
      return;
    }
    if (webRtcConnected && webRtcRemoteStream) {
      video.srcObject = webRtcRemoteStream;
      void video.play().catch(() => {
        // ignore autoplay race
      });
      return;
    }
    video.srcObject = null;
  }, [webRtcConnected, webRtcRemoteStream]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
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
      fallbackToFrames,
      webRtcConnected,
      webRtcBootstrapping,
      hasRemoteStream: Boolean(webRtcRemoteStream),
      webRtcUnavailableMessage: webRtcUnavailableMessage ?? null,
      webRtcRemoteCryptoReady,
      webRtcStateKey,
    };
    const nextDebugState = {
      ...((window as any).__aglitRemoteDesktopWebRtcDebugState ?? {}),
      viewerState: debugState,
    };
    (window as any).__aglitRemoteDesktopWebRtcDebugState = nextDebugState;
    (window as any).__AGLIT_REMOTE_DESKTOP_WEBRTC_DEBUG__ = nextDebugState;
    console.log('[WebRTCLiveStreamWindow] Viewer state', debugState);
  }, [
    fallbackToFrames,
    sessionId,
    streamId,
    webRtcBootstrapping,
    webRtcClientActive,
    webRtcConnected,
    webRtcRemoteCryptoReady,
    webRtcRemoteStream,
    webRtcStateKey,
    webRtcUnavailableMessage,
  ]);

  return {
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
  };
};
