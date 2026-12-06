import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from 'react';

import {
  BROWSER_AUTOMATION_ACTIVITY_EVENT,
  readDocumentVisibility,
  subscribeToDocumentVisibility,
} from '../../../hooks/useDocumentVisibility';
import { isRemoteBrowserContext } from '../../../config/app-execution-context';
import { isMobileAppBackgrounded } from '../../../utils/mobileAppLifecycle';

import { LiveStreamSurfaceActivity } from './liveStreamSurfaceActivity';

import type { RemoteDesktopInputTransport } from './cloudflareRealtimeProtocol';
import { WEBRTC_RETRY_EVENT, getWebRtcLiveStreamKey } from './webRtcLiveStreamState';

type UseWebRtcViewerStateOptions = {
  sessionId?: string | null;
  streamId?: string | null;
  registeredDeviceId?: string | null;
};

// A hidden browser tab (another tab, a minimized window, or a window macOS reports
// as fully covered) keeps its stream for 30 minutes, so glancing at other work
// never drops the desktop. A 30 s grace turned every such glance into a teardown
// and reconnect. Surfaces concealed by the layout release sooner. The shared
// visibility helper honors browser automation and native lifecycle.
const HIDDEN_VIEWER_GRACE_MS = 30 * 60 * 1_000;
const HIDDEN_CONSOLE_VIEWER_GRACE_MS = 10_000;
const CONCEALED_SURFACE_GRACE_MS = 30_000;
const BROWSER_AUTOMATION_CAPTURE_EVENT = 'aglitBrowserAutomationCapture';
const isNativeMobileViewer = (): boolean =>
  typeof window !== 'undefined' && (window as any).__AGLIT_MOBILE_CLIENT__ === true;

export const useWebRtcViewerState = ({
  sessionId,
  streamId,
  registeredDeviceId,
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
  // Set when another viewer pressed Take control and the host booted this one. The viewer
  // stays disconnected until the user reconnects, which takes control back.
  const [desktopControlTakenOver, setDesktopControlTakenOver] = useState<{
    takenByEmail: string | null;
  } | null>(null);
  const takeDesktopControlOnConnectRef = useRef(false);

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
    setDesktopControlTakenOver(null);
    takeDesktopControlOnConnectRef.current = false;
  }, [webRtcStateKey]);

  const markDesktopControlTakenOver = useCallback((takenByEmail: string | null) => {
    takeDesktopControlOnConnectRef.current = false;
    setDesktopControlTakenOver({ takenByEmail });
  }, []);

  const reconnectAfterDesktopControlTakeover = useCallback(() => {
    takeDesktopControlOnConnectRef.current = true;
    webRtcSoftRetryCountRef.current = 0;
    setWebRtcUnavailableMessage(null);
    setDesktopControlTakenOver(null);
    // Start a fresh session now and show Connecting, instead of waiting on the retry backoff.
    setWebRtcBootstrapping(true);
    setRestartNonce(version => version + 1);
  }, []);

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

    const isConsole = !isNativeMobileViewer() && isRemoteBrowserContext();
    const hiddenGrace = isConsole ? HIDDEN_CONSOLE_VIEWER_GRACE_MS : HIDDEN_VIEWER_GRACE_MS;
    let hiddenTimer: ReturnType<typeof setTimeout> | undefined;
    // In the native app only `background` releases the stream. iOS reports `inactive` for
    // Face ID and passkey sheets, Control Center and the app switcher while the stream is
    // still on screen; treating that as hidden dropped and restarted the phone's stream.
    const readViewerVisibility = () =>
      typeof (window as any).__AGLIT_MOBILE_APP_STATE__ === 'string'
        ? !isMobileAppBackgrounded()
        : readDocumentVisibility();
    const updateActiveState = () => {
      const mobileState = (window as any).__AGLIT_MOBILE_APP_STATE__;
      const visible = readViewerVisibility();
      if (
        surfaceVisible && (typeof mobileState === 'string' || visible)
      ) {
        clearTimeout(hiddenTimer);
        hiddenTimer = undefined;
        setWebRtcClientActive(visible);
      } else if (hiddenTimer === undefined) {
        hiddenTimer = setTimeout(() => {
          hiddenTimer = undefined;
          if (!surfaceVisible || !readViewerVisibility()) setWebRtcClientActive(false);
        }, surfaceVisible ? hiddenGrace : CONCEALED_SURFACE_GRACE_MS);
      }
    };
    const unsubscribeVisibility = subscribeToDocumentVisibility(updateActiveState);

    const handleBrowserCapture = (event: Event) => {
      if (!isConsole || !surfaceVisible || !streamId || document.visibilityState !== 'hidden') return;
      const waitUntil = (event as CustomEvent<{ waitUntil?: (promise: Promise<void>) => void }>).detail?.waitUntil;
      if (typeof waitUntil !== 'function') return;
      const originalVideo = webRtcVideoRef.current;
      const originalStream = originalVideo?.srcObject;
      const originalFrames = originalVideo?.getVideoPlaybackQuality().totalVideoFrames ?? 0;
      const deadline = performance.now() + 2_000;
      window.dispatchEvent(new Event(BROWSER_AUTOMATION_ACTIVITY_EVENT));
      waitUntil(new Promise<void>(resolve => {
        const check = () => {
          const video = webRtcVideoRef.current;
          const frames = video?.getVideoPlaybackQuality().totalVideoFrames ?? 0;
          const previousFrames = video === originalVideo && video?.srcObject === originalStream ? originalFrames : 0;
          if ((video?.srcObject && frames > previousFrames) || performance.now() >= deadline) resolve();
          else window.setTimeout(check, 50);
        };
        check();
      }));
    };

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
    window.addEventListener(BROWSER_AUTOMATION_CAPTURE_EVENT, handleBrowserCapture);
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
      window.removeEventListener(BROWSER_AUTOMATION_CAPTURE_EVENT, handleBrowserCapture);
      window.removeEventListener(
        'aglitMobileAppStateChange',
        updateActiveState as unknown as EventListener
      );
    };
  }, [streamId, surfaceVisible]);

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
    desktopControlTakenOver,
    markDesktopControlTakenOver,
    reconnectAfterDesktopControlTakeover,
    takeDesktopControlOnConnectRef,
    restartNonce,
    setRestartNonce,
    setWebRtcBootstrapping,
    setWebRtcConnected,
    setWebRtcRemoteStream,
    setWebRtcUnavailableMessage,
    webRtcBootstrapping,
    // A booted viewer is inactive: every reconnect path is gated on this flag.
    webRtcClientActive: webRtcClientActive && !desktopControlTakenOver,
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
