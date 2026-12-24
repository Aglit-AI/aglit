import {
  subscribeRemoteDesktopWebRtcRequest,
  subscribeRemoteDesktopWebRtcRequestProcessFallback,
  type RemoteDesktopWebRtcRequestPayload,
} from '../api/src/services/core/desktop/remote-desktop-webrtc-request-bus';

export const REMOTE_DESKTOP_WEBRTC_REQUEST_IPC_CHANNEL = 'remote-desktop:webrtc-request';
export const MAX_QUEUED_REMOTE_DESKTOP_WEBRTC_REQUESTS = 16;

type HostWindowLike = {
  isDestroyed?: () => boolean;
  webContents?: {
    isDestroyed?: () => boolean;
    isCrashed?: () => boolean;
    getURL?: () => string;
    send?: (channel: string, payload: unknown) => void;
  };
};

/** Reload only the original hidden host document; never replace its native window. */
export const attachRemoteDesktopHostRendererRecovery = (options: {
  window: {
    isDestroyed: () => boolean;
    loadURL: (url: string) => Promise<unknown>;
    on: (event: string, listener: () => void) => unknown;
    removeListener: (event: string, listener: () => void) => unknown;
    webContents: {
      isDestroyed: () => boolean;
      isCrashed?: () => boolean;
      getURL: () => string;
      stop: () => void;
      on: (event: string, listener: () => void) => unknown;
      removeListener: (event: string, listener: () => void) => unknown;
    };
  };
  documentUrl: string;
  isCurrent: () => boolean;
  isQuitting: () => boolean;
  onReloaded: () => void;
  onError: (error: unknown) => void;
}) => {
  const win = options.window;
  const contents = win.webContents;
  let closed = false;
  let pending: Promise<void> | null = null;
  let loading = false;
  const originalContents = (): boolean => !win.isDestroyed() && !contents.isDestroyed() &&
    win.webContents === contents;
  const originalDocument = (): boolean => {
    try {
      return originalContents() && contents.getURL() === options.documentUrl;
    } catch { return false; }
  };
  const current = (): boolean => !closed && originalDocument() && options.isCurrent();
  const onGone = (): void => {
    if (pending || !current() || options.isQuitting()) return;
    const reload = Promise.resolve().then(async () => {
      if (!current() || options.isQuitting()) return;
      loading = true;
      try { await win.loadURL(options.documentUrl); } finally { loading = false; }
      if (current() && !options.isQuitting() && !contents.isCrashed?.()) options.onReloaded();
    }).catch(error => {
      if (current() && !options.isQuitting()) options.onError(error);
    }).finally(() => { if (pending === reload) pending = null; });
    pending = reload;
  };
  const close = async (): Promise<void> => {
    const stopOriginalLoad = !closed && loading && originalContents();
    closed = true;
    contents.removeListener('render-process-gone', onGone);
    win.removeListener('closed', onClosed);
    if (stopOriginalLoad) {
      try { contents.stop(); } catch { /* The original renderer may have exited. */ }
    }
    await pending;
  };
  const onClosed = (): void => { void close(); };
  contents.on('render-process-gone', onGone);
  win.on('closed', onClosed);
  return { close };
};

export const isRemoteDesktopHostRendererUrl = (rawUrl?: string | null): boolean => {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl);
    if (
      parsed.pathname === '/remote-desktop-host' ||
      parsed.pathname.startsWith('/remote-desktop-host/') ||
      parsed.pathname === '/host-remote-desktop' ||
      parsed.pathname.startsWith('/host-remote-desktop/')
    ) {
      return true;
    }
    return parsed.searchParams.get('aglitRemoteDesktopHost') === '1';
  } catch {
    return (
      rawUrl.includes('aglitRemoteDesktopHost=1') ||
      rawUrl.includes('/remote-desktop-host') ||
      rawUrl.includes('/host-remote-desktop')
    );
  }
};

export const createRemoteDesktopWebRtcRequestForwarder = (options: {
  getHostWindows: () => HostWindowLike[];
  recoverOriginalHost?: () => Promise<void>;
  maxQueued?: number;
  onError?: (error: unknown, payload: RemoteDesktopWebRtcRequestPayload) => void;
}) => {
  const maxQueued = options.maxQueued ?? MAX_QUEUED_REMOTE_DESKTOP_WEBRTC_REQUESTS;
  const queued: RemoteDesktopWebRtcRequestPayload[] = [];
  const unsubscribers: Array<() => void> = [];
  let hostRecovery: Promise<void> | null = null;

  const liveHostWindows = (): HostWindowLike[] => {
    const seen = new Set<HostWindowLike>();
    const windows: HostWindowLike[] = [];
    for (const win of options.getHostWindows() ?? []) {
      if (!win || seen.has(win) || win.isDestroyed?.()) {
        continue;
      }
      if (win.webContents?.isDestroyed?.() || win.webContents?.isCrashed?.() ||
          typeof win.webContents?.send !== 'function') {
        continue;
      }
      seen.add(win);
      windows.push(win);
    }
    return windows;
  };

  const sendToHosts = (payload: RemoteDesktopWebRtcRequestPayload): boolean => {
    const windows = liveHostWindows();
    if (windows.length === 0) {
      return false;
    }
    let sent = false;
    for (const win of windows) {
      try {
        win.webContents!.send!(REMOTE_DESKTOP_WEBRTC_REQUEST_IPC_CHANNEL, payload);
        sent = true;
      } catch (error) {
        options.onError?.(error, payload);
      }
    }
    return sent;
  };

  const enqueue = (payload: RemoteDesktopWebRtcRequestPayload): void => {
    queued.push(payload);
    if (queued.length > maxQueued) {
      queued.splice(0, queued.length - maxQueued);
    }
  };

  const handle = (payload: RemoteDesktopWebRtcRequestPayload): void => {
    if (!sendToHosts(payload)) {
      enqueue(payload);
      // Cold renderer startup can fail before recovery listeners are installed.
      // Retry only the runtime's original host, coalescing admitted requests.
      if (!hostRecovery && options.recoverOriginalHost && unsubscribers.length > 0) {
        const recovery = Promise.resolve().then(() => options.recoverOriginalHost!())
          .then(() => { if (unsubscribers.length > 0) flush(); })
          .catch(error => options.onError?.(error, payload))
          .finally(() => { if (hostRecovery === recovery) hostRecovery = null; });
        hostRecovery = recovery;
      }
    }
  };

  const flush = (): void => {
    if (queued.length === 0) {
      return;
    }
    const pending = queued.splice(0);
    for (let index = 0; index < pending.length; index += 1) {
      const payload = pending[index];
      if (!sendToHosts(payload)) {
        queued.unshift(...pending.slice(index));
        break;
      }
    }
  };

  const start = (): void => {
    if (unsubscribers.length > 0) {
      return;
    }
    unsubscribers.push(
      subscribeRemoteDesktopWebRtcRequest(handle),
      subscribeRemoteDesktopWebRtcRequestProcessFallback(handle)
    );
  };

  const stop = (): void => {
    queued.length = 0;
    while (unsubscribers.length > 0) {
      unsubscribers.pop()?.();
    }
  };

  return {
    start,
    stop,
    flush,
    handle,
    getQueuedCount: () => queued.length,
  };
};
