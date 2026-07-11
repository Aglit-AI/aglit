import { useEffect, useRef } from 'react';

import { getCloudflareRealtimeClientBindings } from './cloudflareRealtimeProtocol';
import { createDefaultCloudflareRealtimeViewerBindings } from './cloudflareRealtimePublicApi';
import { CloudflareRealtimeViewer } from './cloudflareRealtimeViewer';
import type { UseWebRtcLiveStreamViewerOptions } from './useWebRtcLiveStreamViewerHelpers';

const resolveDeviceId = (deviceId: string | null | undefined): string | null => {
  const explicit = deviceId?.trim();
  if (explicit) {
    return explicit;
  }
  if (typeof window === 'undefined') {
    return null;
  }
  const runtimeDeviceId = (window as Window & { __REMOTE_RUNTIME__?: { deviceId?: unknown } })
    .__REMOTE_RUNTIME__?.deviceId;
  return typeof runtimeDeviceId === 'string' && runtimeDeviceId.trim()
    ? runtimeDeviceId.trim()
    : null;
};

/** Cloudflare Realtime SFU viewer shared by Electron, web, and the mobile WebView. */
export const useWebRtcLiveStreamViewer = (options: UseWebRtcLiveStreamViewerOptions): void => {
  const viewerRef = useRef<CloudflareRealtimeViewer | null>(null);

  useEffect(() => {
    const {
      agentId,
      deviceId,
      remoteRuntimeAuthReady,
      sessionId,
      setRemoteCursorOverlay,
      setWebRtcBootstrapping,
      setWebRtcConnected,
      setWebRtcRemoteStream,
      setWebRtcUnavailableMessage,
      shouldUseDedicatedWebRtc,
      streamId,
      webRtcClientActive,
      webRtcConnectedRef,
      webRtcInputReliableChannelRef,
      webRtcInputVolatileChannelRef,
      webRtcPeerRef,
      webRtcSessionIdRef,
      webRtcStartingRef,
      workspaceId,
    } = options;
    const stableDeviceId = resolveDeviceId(deviceId);
    if (
      !webRtcClientActive ||
      !shouldUseDedicatedWebRtc ||
      !remoteRuntimeAuthReady ||
      !agentId ||
      !stableDeviceId ||
      !sessionId ||
      !streamId ||
      !workspaceId
    ) {
      return;
    }

    let disposed = false;
    const scope = {
      agentId,
      deviceId: stableDeviceId,
      sessionId,
      streamId,
      workspaceId,
    };
    let bindings;
    try {
      bindings = getCloudflareRealtimeClientBindings();
    } catch {
      bindings = createDefaultCloudflareRealtimeViewerBindings(scope);
    }
    const viewer = new CloudflareRealtimeViewer({
      api: bindings.api,
      correlationId: `viewer:${stableDeviceId}:${sessionId}:${streamId}`,
      getSource: () => bindings.getViewerSource(scope),
      onCursor: cursor => {
        if (setRemoteCursorOverlay && cursor && typeof cursor === 'object') {
          setRemoteCursorOverlay(cursor as never);
        }
      },
      onSession: viewerSessionId => {
        webRtcSessionIdRef.current = viewerSessionId;
        void bindings.registerViewerSession?.(scope, viewerSessionId);
      },
      onStateChange: state => {
        if (disposed) {
          return;
        }
        const connected = state === 'connected' || state === 'reconnecting';
        webRtcConnectedRef.current = connected;
        setWebRtcConnected(connected);
        setWebRtcBootstrapping(state === 'connecting' || state === 'reconnecting');
      },
      onStream: setWebRtcRemoteStream,
    });
    viewerRef.current = viewer;
    webRtcPeerRef.current = null;
    webRtcStartingRef.current = true;
    setWebRtcBootstrapping(true);
    setWebRtcUnavailableMessage(null);

    void viewer
      .connect()
      .then(() => {
        if (disposed) {
          return;
        }
        webRtcInputReliableChannelRef.current = viewer.inputTransport as never;
        webRtcInputVolatileChannelRef.current = viewer.inputTransport as never;
      })
      .catch(error => {
        if (disposed) {
          return;
        }
        setWebRtcConnected(false);
        setWebRtcBootstrapping(false);
        setWebRtcUnavailableMessage(
          error instanceof Error
            ? error.message
            : 'Cloudflare Realtime remote desktop connection failed'
        );
      })
      .finally(() => {
        webRtcStartingRef.current = false;
      });

    return () => {
      disposed = true;
      if (viewerRef.current === viewer) {
        viewerRef.current = null;
      }
      webRtcInputReliableChannelRef.current = null;
      webRtcInputVolatileChannelRef.current = null;
      webRtcSessionIdRef.current = null;
      webRtcConnectedRef.current = false;
      void viewer.close();
    };
  }, [
    options.agentId,
    options.deviceId,
    options.remoteRuntimeAuthReady,
    options.restartNonce,
    options.sessionId,
    options.shouldUseDedicatedWebRtc,
    options.streamId,
    options.webRtcClientActive,
    options.webRtcStateKey,
    options.workspaceId,
  ]);
};
