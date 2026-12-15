import type { RemoteDesktopWebRtcIceServer } from './remote-desktop-webrtc-service';

type RemoteDesktopWebRtcRequestPayload = {
  hostAttemptId?: string;
  viewerEmail?: string;
  registeredDeviceId?: string;
  attachmentOwnerKey?: string;
  primaryLaptopDeviceId?: string;
  streamId: string;
  webrtcSessionId: string;
  chatSessionId: string;
  employeeId?: string;
  iceServers?: RemoteDesktopWebRtcIceServer[];
  tailnetOnly?: true;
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

type ProcessEventEmitterLike = {
  emit?: (event: string, payload: RemoteDesktopWebRtcRequestPayload) => boolean;
  on?: (event: string, listener: RemoteDesktopWebRtcRequestListener) => void;
  off?: (event: string, listener: RemoteDesktopWebRtcRequestListener) => void;
};

export const REMOTE_DESKTOP_WEBRTC_REQUEST_PROCESS_EVENT = 'aglit:remote-desktop-webrtc-request';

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

const getProcessEmitter = (): ProcessEventEmitterLike | null => {
  if (typeof process === 'undefined') {
    return null;
  }
  return process as ProcessEventEmitterLike;
};

const emitOnProcess = (payload: RemoteDesktopWebRtcRequestPayload): boolean => {
  const processEmitter = getProcessEmitter();
  if (typeof processEmitter?.emit !== 'function') {
    return false;
  }
  return Boolean(processEmitter.emit(REMOTE_DESKTOP_WEBRTC_REQUEST_PROCESS_EVENT, payload));
};

export const getRemoteDesktopWebRtcRequestListenerCount = (): number => getListeners().size;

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
  if (listeners.size === 0) {
    const forwarded = emitOnProcess(payload);
    if (!forwarded) {
      console.warn('[RemoteDesktopWebRtcRequestBus] No subscribers for WebRTC request push', {
        sessionId: payload.chatSessionId,
        webrtcSessionId: payload.webrtcSessionId,
        streamId: payload.streamId,
      });
    }
    return;
  }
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

export const subscribeRemoteDesktopWebRtcRequestProcessFallback = (
  listener: RemoteDesktopWebRtcRequestListener
): (() => void) => {
  const processEmitter = getProcessEmitter();
  if (typeof processEmitter?.on !== 'function') {
    return () => undefined;
  }
  processEmitter.on(REMOTE_DESKTOP_WEBRTC_REQUEST_PROCESS_EVENT, listener);
  return () => {
    processEmitter.off?.(REMOTE_DESKTOP_WEBRTC_REQUEST_PROCESS_EVENT, listener);
  };
};

export type { RemoteDesktopWebRtcRequestPayload };
