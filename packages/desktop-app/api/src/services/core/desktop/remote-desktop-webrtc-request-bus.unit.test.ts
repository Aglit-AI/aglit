import {
  emitRemoteDesktopWebRtcRequest,
  getRemoteDesktopWebRtcRequestListenerCount,
  subscribeRemoteDesktopWebRtcRequest,
  subscribeRemoteDesktopWebRtcRequestProcessFallback,
} from './remote-desktop-webrtc-request-bus';

const sampleRequest = {
  streamId: 'display-1',
  webrtcSessionId: 'webrtc-session-1',
  chatSessionId: 'chat-session-1',
};

describe('remote-desktop-webrtc-request-bus', () => {
  it('notifies in-process subscribers', () => {
    const listener = jest.fn();
    const stop = subscribeRemoteDesktopWebRtcRequest(listener);
    try {
      emitRemoteDesktopWebRtcRequest(sampleRequest);
      expect(listener).toHaveBeenCalledWith(sampleRequest);
    } finally {
      stop();
    }
  });

  it('falls back to the process bus when no in-process subscribers exist', () => {
    const listener = jest.fn();
    const stop = subscribeRemoteDesktopWebRtcRequestProcessFallback(listener);
    try {
      expect(getRemoteDesktopWebRtcRequestListenerCount()).toBe(0);
      emitRemoteDesktopWebRtcRequest(sampleRequest);
      expect(listener).toHaveBeenCalledWith(sampleRequest);
    } finally {
      stop();
    }
  });
});
