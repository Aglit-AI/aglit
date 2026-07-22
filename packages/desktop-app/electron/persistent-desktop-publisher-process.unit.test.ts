import {
  canReusePersistentDesktopPublisher,
  isPersistentDesktopPublisherReadyStatus,
} from './persistent-desktop-publisher-process';

describe('persistent desktop publisher process readiness', () => {
  it('does not treat an intermediate connected/ready state without a publisher session as published', () => {
    expect(isPersistentDesktopPublisherReadyStatus({ state: 'publishing' })).toBe(false);
    expect(isPersistentDesktopPublisherReadyStatus({ state: 'reconnecting' })).toBe(false);
    expect(isPersistentDesktopPublisherReadyStatus({ state: 'ready' })).toBe(false);
    expect(
      isPersistentDesktopPublisherReadyStatus({ state: 'ready', publisherSessionId: '   ' })
    ).toBe(false);
  });

  it('accepts only the final track-published status', () => {
    expect(
      isPersistentDesktopPublisherReadyStatus({
        state: 'ready',
        publisherSessionId: 'publisher-session-1',
      })
    ).toBe(true);
  });

  it('keeps readiness when only viewer orchestration scope changes', () => {
    const current = {
      agentId: 'agent-1',
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      sessionId: 'chat-1',
      streamId: 'display-1',
      streamType: 'desktop' as const,
      displayId: 1,
    };

    expect(
      canReusePersistentDesktopPublisher(current, {
        ...current,
        sessionId: 'chat-2',
        agentId: 'agent-2',
        workspaceId: 'workspace-2',
      })
    ).toBe(true);
    expect(
      canReusePersistentDesktopPublisher(current, {
        ...current,
        displayId: 2,
      })
    ).toBe(false);
  });
});
