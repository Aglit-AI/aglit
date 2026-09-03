import {
  emitRemoteDesktopWebRtcRequest,
  REMOTE_DESKTOP_WEBRTC_REQUEST_PROCESS_EVENT,
} from '../api/src/services/core/desktop/remote-desktop-webrtc-request-bus';

import {
  MAX_QUEUED_REMOTE_DESKTOP_WEBRTC_REQUESTS,
  REMOTE_DESKTOP_WEBRTC_REQUEST_IPC_CHANNEL,
  createRemoteDesktopWebRtcRequestForwarder,
  isRemoteDesktopHostRendererUrl,
} from './remote-desktop-webrtc-request-forwarder';

const sampleRequest = {
  streamId: 'display-1',
  webrtcSessionId: 'webrtc-session-1',
  chatSessionId: 'chat-session-1',
};

describe('isRemoteDesktopHostRendererUrl', () => {
  it('matches the isolated host query and dedicated host paths', () => {
    expect(isRemoteDesktopHostRendererUrl('http://127.0.0.1:49117/?aglitRemoteDesktopHost=1')).toBe(
      true
    );
    expect(isRemoteDesktopHostRendererUrl('http://127.0.0.1:49117/remote-desktop-host')).toBe(true);
    expect(isRemoteDesktopHostRendererUrl('http://127.0.0.1:49117/host-remote-desktop')).toBe(true);
  });

  it('rejects ordinary product windows', () => {
    expect(isRemoteDesktopHostRendererUrl('http://127.0.0.1:49117/')).toBe(false);
    expect(isRemoteDesktopHostRendererUrl('http://127.0.0.1:49117/chats/abc')).toBe(false);
    expect(isRemoteDesktopHostRendererUrl('')).toBe(false);
  });
});

describe('createRemoteDesktopWebRtcRequestForwarder', () => {
  it('pushes offers to live host windows immediately', () => {
    const send = jest.fn();
    const forwarder = createRemoteDesktopWebRtcRequestForwarder({
      getHostWindows: () => [{ webContents: { send } }],
    });

    forwarder.handle(sampleRequest);

    expect(send).toHaveBeenCalledWith(REMOTE_DESKTOP_WEBRTC_REQUEST_IPC_CHANNEL, sampleRequest);
    expect(forwarder.getQueuedCount()).toBe(0);
  });

  it('queues until a host window exists, then flushes in order', () => {
    const send = jest.fn();
    let hostWindow: { webContents: { send: jest.Mock } } | null = null;
    const forwarder = createRemoteDesktopWebRtcRequestForwarder({
      getHostWindows: () => (hostWindow ? [hostWindow] : []),
    });

    forwarder.handle({ ...sampleRequest, webrtcSessionId: 'queued-1' });
    forwarder.handle({ ...sampleRequest, webrtcSessionId: 'queued-2' });
    expect(forwarder.getQueuedCount()).toBe(2);

    hostWindow = { webContents: { send } };
    forwarder.flush();

    expect(send).toHaveBeenNthCalledWith(1, REMOTE_DESKTOP_WEBRTC_REQUEST_IPC_CHANNEL, {
      ...sampleRequest,
      webrtcSessionId: 'queued-1',
    });
    expect(send).toHaveBeenNthCalledWith(2, REMOTE_DESKTOP_WEBRTC_REQUEST_IPC_CHANNEL, {
      ...sampleRequest,
      webrtcSessionId: 'queued-2',
    });
    expect(forwarder.getQueuedCount()).toBe(0);
  });

  it('drops the oldest queued request once the queue is full', () => {
    const forwarder = createRemoteDesktopWebRtcRequestForwarder({
      getHostWindows: () => [],
      maxQueued: 2,
    });

    forwarder.handle({ ...sampleRequest, webrtcSessionId: 'old' });
    forwarder.handle({ ...sampleRequest, webrtcSessionId: 'kept-1' });
    forwarder.handle({ ...sampleRequest, webrtcSessionId: 'kept-2' });

    expect(forwarder.getQueuedCount()).toBe(2);
    expect(MAX_QUEUED_REMOTE_DESKTOP_WEBRTC_REQUESTS).toBeGreaterThan(0);
  });

  it('subscribes to the in-process request bus', () => {
    const send = jest.fn();
    const forwarder = createRemoteDesktopWebRtcRequestForwarder({
      getHostWindows: () => [{ webContents: { send } }],
    });
    forwarder.start();
    try {
      emitRemoteDesktopWebRtcRequest(sampleRequest);
      expect(send).toHaveBeenCalledWith(REMOTE_DESKTOP_WEBRTC_REQUEST_IPC_CHANNEL, sampleRequest);
    } finally {
      forwarder.stop();
    }
  });

  it('still forwards when the in-process bus is empty and the process fallback fires', () => {
    const send = jest.fn();
    const forwarder = createRemoteDesktopWebRtcRequestForwarder({
      getHostWindows: () => [{ webContents: { send } }],
    });
    forwarder.start();
    try {
      process.emit(REMOTE_DESKTOP_WEBRTC_REQUEST_PROCESS_EVENT as any, sampleRequest as any);
      expect(send).toHaveBeenCalledWith(REMOTE_DESKTOP_WEBRTC_REQUEST_IPC_CHANNEL, sampleRequest);
    } finally {
      forwarder.stop();
    }
  });
});
