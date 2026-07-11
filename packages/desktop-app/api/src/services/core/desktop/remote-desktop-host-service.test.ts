import { afterEach, describe, expect, it } from '@jest/globals';

import {
  REMOTE_DESKTOP_HOST_DEFAULT_AGENT_ID,
  REMOTE_DESKTOP_HOST_DEFAULT_SESSION_ID,
  RemoteDesktopHostService,
} from './remote-desktop-host-service';

describe('RemoteDesktopHostService.resolveConnectContext', () => {
  afterEach(() => {
    delete process.env.AGLIT_REMOTE_DESKTOP_HOST_AGENT_ID;
    delete process.env.AGLIT_REMOTE_DESKTOP_HOST_SESSION_ID;
  });

  it('resolves a ready desktop host context without requiring an agent id', () => {
    const service = new RemoteDesktopHostService();

    const context = service.resolveConnectContext({
      target: { streamType: 'desktop', displayId: 2 },
    });

    expect(context.agentId).toBe(REMOTE_DESKTOP_HOST_DEFAULT_AGENT_ID);
    expect(context.chatSessionId).toBe(REMOTE_DESKTOP_HOST_DEFAULT_SESSION_ID);
    expect(context.streamId).toBe('display-2');
    expect(context.hostReady).toBe(true);
  });

  it('uses explicit session and agent context when provided', () => {
    const service = new RemoteDesktopHostService();

    const context = service.resolveConnectContext({
      agentId: ' agent-1 ',
      sessionId: ' chat-1 ',
      streamId: ' stream-1 ',
      target: { streamType: 'browser', windowId: 'window-1' },
    });

    expect(context.agentId).toBe('agent-1');
    expect(context.chatSessionId).toBe('chat-1');
    expect(context.streamId).toBe('stream-1');
  });
});
