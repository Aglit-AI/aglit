import type { RemoteDesktopWebRtcIceServer } from './remote-desktop-webrtc-service';

type RemoteDesktopWebRtcRequestPayload = {
  streamId: string;
  webrtcSessionId: string;
  chatSessionId: string;
  agentId?: string;
  iceServers?: RemoteDesktopWebRtcIceServer[];
  streamType?: 'desktop' | 'app' | 'browser';
  appId?: string;
  appName?: string;
  windowId?: string;
  windowTitle?: string;
  displayId?: number | null;
};

type RemoteDesktopWebRtcRequestListener = (
  payload: RemoteDesktopWebRtcRequestPayload
) => void | Promise<void>;

const LISTENER_KEY = '__aglitRemoteDesktopWebRtcRequestListeners__';

const getListeners = (): Set<RemoteDesktopWebRtcRequestListener> => {
  const globalWithListeners = globalThis as typeof globalThis & {
    [LISTENER_KEY]?: Set<RemoteDesktopWebRtcRequestListener>;
  };
  if (!globalWithListeners[LISTENER_KEY]) {
    globalWithListeners[LISTENER_KEY] = new Set<RemoteDesktopWebRtcRequestListener>();
  }
  return globalWithListeners[LISTENER_KEY]!;
};

export const emitRemoteDesktopWebRtcRequest = (
  payload: RemoteDesktopWebRtcRequestPayload
): void => {
  const listeners = getListeners();
  console.log('[RemoteDesktopWebRtcRequestBus] emit', {
    sessionId: payload.chatSessionId,
    webrtcSessionId: payload.webrtcSessionId,
    streamId: payload.streamId,
    iceServerCount: Array.isArray(payload.iceServers) ? payload.iceServers.length : 0,
    listenerCount: listeners.size,
  });
  for (const listener of listeners) {
    try {
      void listener(payload);
    } catch (error) {
      console.warn(
        '[RemoteDesktopWebRtcRequestBus] Failed to notify WebRTC request listener:',
        error
      );
    }
  }
};

export const subscribeRemoteDesktopWebRtcRequest = (
  listener: RemoteDesktopWebRtcRequestListener
): (() => void) => {
  const listeners = getListeners();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export type { RemoteDesktopWebRtcRequestPayload };
