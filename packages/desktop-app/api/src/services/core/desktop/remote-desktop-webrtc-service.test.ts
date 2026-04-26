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
    const first = service.createSession(null, 'chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 1,
    });
    const second = service.createSession(null, 'chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 1,
    });

    expect(second.sessionId).toBe(first.sessionId);
  });

  it('creates a distinct session when the target changes', () => {
    const first = service.createSession(null, 'chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 1,
    });
    const second = service.createSession(null, 'chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 2,
    });

    expect(second.sessionId).not.toBe(first.sessionId);
  });

  it('re-emits reused sessions from listSessionsSince using updatedAt', () => {
    jest.useFakeTimers();
    const now = new Date('2026-04-24T12:00:00.000Z');
    jest.setSystemTime(now);

    const first = service.createSession(null, 'chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 1,
    });
    const initialDiscoverySince = first.createdAt;

    jest.advanceTimersByTime(1_000);

    const reused = service.createSession(null, 'chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 1,
    });

    expect(reused.sessionId).toBe(first.sessionId);
    expect(reused.updatedAt).toBeGreaterThan(initialDiscoverySince);

    const sessions = service.listSessionsSince(initialDiscoverySince);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.sessionId).toBe(first.sessionId);
    expect(sessions[0]?.updatedAt).toBe(reused.updatedAt);
  });

  it('keeps sessions alive across short startup or polling gaps', () => {
    jest.useFakeTimers();
    const now = new Date('2026-04-24T12:00:00.000Z');
    jest.setSystemTime(now);

    const first = service.createSession(null, 'chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 1,
    });

    jest.advanceTimersByTime(2 * 60 * 1000);

    const stillPresent = service.getSession(first.sessionId);
    expect(stillPresent?.sessionId).toBe(first.sessionId);
  });

  it('expires abandoned sessions after the extended ttl', () => {
    jest.useFakeTimers();
    const now = new Date('2026-04-24T12:00:00.000Z');
    jest.setSystemTime(now);

    const first = service.createSession(null, 'chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 1,
    });

    jest.advanceTimersByTime(10 * 60 * 1000 + 1);

    const expired = service.getSession(first.sessionId);
    expect(expired).toBeNull();
  });
});
