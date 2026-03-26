import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { RemoteDesktopWebRtcService } from './remote-desktop-webrtc-service.js';

describe('RemoteDesktopWebRtcService.createSession', () => {
  let service: RemoteDesktopWebRtcService;

  beforeEach(() => {
    jest.useRealTimers();
    service = new RemoteDesktopWebRtcService();
    for (const session of service.listSessionsSince(0)) {
      service.deleteSession(session.sessionId);
    }
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('reuses a just-created session for the same chat stream target', () => {
    const first = service.createSession('chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 1,
    });
    const second = service.createSession('chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 1,
    });

    expect(second.sessionId).toBe(first.sessionId);
  });

  it('creates a distinct session when the target changes', () => {
    const first = service.createSession('chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 1,
    });
    const second = service.createSession('chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 2,
    });

    expect(second.sessionId).not.toBe(first.sessionId);
  });
});
