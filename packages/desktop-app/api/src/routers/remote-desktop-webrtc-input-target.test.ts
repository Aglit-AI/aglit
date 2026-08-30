import { isAuthorizedRemoteDesktopInputTarget } from './remote-desktop-webrtc-input-target';

const target = {
  chatSessionId: 'chat-1',
  streamId: 'display-1',
  streamType: 'desktop' as const,
};

describe('remote desktop WebRTC input target authorization', () => {
  it('accepts an exact direct WebRTC session binding', () => {
    expect(
      isAuthorizedRemoteDesktopInputTarget({
        activeStream: null,
        chatSessionId: 'chat-1',
        directSession: {
          chatSessionId: 'chat-1',
          streamId: 'display-1',
          target: { streamType: 'desktop' },
        },
        requestAgentId: 'agent-1',
        target,
      })
    ).toBe(true);
  });

  it('accepts an exact running stream when Cloudflare has no direct session record', () => {
    expect(
      isAuthorizedRemoteDesktopInputTarget({
        activeStream: {
          agentId: 'agent-1',
          appId: 'desktop',
          sessionId: 'chat-1',
          status: 'running',
          streamId: 'display-1',
        },
        chatSessionId: 'chat-1',
        directSession: null,
        requestAgentId: 'agent-1',
        target,
      })
    ).toBe(true);
  });

  it.each([
    { label: 'stopped stream', activeStream: { ...target, agentId: 'agent-1', status: 'stopped' } },
    {
      label: 'different agent',
      activeStream: { ...target, agentId: 'agent-2', status: 'running' },
    },
    {
      label: 'different chat',
      activeStream: { ...target, sessionId: 'chat-2', agentId: 'agent-1', status: 'running' },
    },
    {
      label: 'different stream',
      activeStream: {
        ...target,
        streamId: 'display-2',
        agentId: 'agent-1',
        status: 'running',
      },
    },
  ])('rejects a $label fallback binding', ({ activeStream }) => {
    expect(
      isAuthorizedRemoteDesktopInputTarget({
        activeStream,
        chatSessionId: 'chat-1',
        directSession: null,
        requestAgentId: 'agent-1',
        target,
      })
    ).toBe(false);
  });

  it('does not bypass a mismatched direct session with stream state', () => {
    expect(
      isAuthorizedRemoteDesktopInputTarget({
        activeStream: { ...target, agentId: 'agent-1', status: 'running' },
        chatSessionId: 'chat-1',
        directSession: {
          chatSessionId: 'chat-2',
          streamId: 'display-1',
          target: { streamType: 'desktop' },
        },
        requestAgentId: 'agent-1',
        target,
      })
    ).toBe(false);
  });

  it('rejects app-isolated input against a desktop WebRTC session', () => {
    expect(
      isAuthorizedRemoteDesktopInputTarget({
        activeStream: null,
        chatSessionId: 'chat-1',
        directSession: {
          chatSessionId: 'chat-1',
          streamId: 'display-1',
          target: { streamType: 'desktop' },
        },
        requestAgentId: 'agent-1',
        target: { ...target, streamType: 'app' },
      })
    ).toBe(false);
  });
});
