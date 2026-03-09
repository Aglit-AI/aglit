/// <reference types="jest" />

import { RemoteDesktopWebRtcService } from './remote-desktop-webrtc-service';

describe('RemoteDesktopWebRtcService', () => {
  let service: RemoteDesktopWebRtcService;

  beforeEach(() => {
    service = new RemoteDesktopWebRtcService();
    const sessions = (service as any).sessions as Map<string, unknown>;
    sessions.clear();
  });

  it('deletes an existing session and stops returning it', () => {
    const created = service.createSession('chat-1', 'stream-1', {
      streamType: 'desktop',
      displayId: 1,
    });

    expect(service.getSession(created.sessionId)?.streamId).toBe('stream-1');

    const deleted = service.deleteSession(created.sessionId);

    expect(deleted?.sessionId).toBe(created.sessionId);
    expect(service.getSession(created.sessionId)).toBeNull();
    expect(service.getEventsSince(created.sessionId, 0, 'viewer')).toBeNull();
  });
});
