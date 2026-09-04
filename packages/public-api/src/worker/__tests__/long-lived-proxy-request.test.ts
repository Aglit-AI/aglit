import { isLongLivedRemoteChatProxyRequest } from '../remote-access/long-lived-proxy-request';

describe('isLongLivedRemoteChatProxyRequest', () => {
  it('treats WebRTC signaling long-polls and chat event streams as long-lived', () => {
    expect(
      isLongLivedRemoteChatProxyRequest(
        '/remote-access/api/chats/session-1/remote-desktop/webrtc/sessions/webrtc-1/events?waitMs=25000'
      )
    ).toBe(true);
    expect(
      isLongLivedRemoteChatProxyRequest(
        '/remote-access/api/devices/device-1/workspaces/workspace-1/chats/session-1/remote-desktop/webrtc/sessions/webrtc-1/events'
      )
    ).toBe(true);
    expect(
      isLongLivedRemoteChatProxyRequest('/remote-access/api/chats/session-1/events/stream')
    ).toBe(true);
    expect(isLongLivedRemoteChatProxyRequest('/remote-access/api/chats/active')).toBe(true);
    expect(isLongLivedRemoteChatProxyRequest('/remote-access/api/other', 'text/event-stream')).toBe(
      true
    );
  });

  it('keeps ordinary remote API calls on the bounded proxy timeout path', () => {
    expect(
      isLongLivedRemoteChatProxyRequest(
        '/remote-access/api/chats/session-1/live-streams/desktop/start'
      )
    ).toBe(false);
    expect(isLongLivedRemoteChatProxyRequest('/remote-access/api/health')).toBe(false);
    expect(
      isLongLivedRemoteChatProxyRequest(
        '/remote-access/api/chats/session-1/remote-desktop/webrtc/sessions'
      )
    ).toBe(false);
  });
});
