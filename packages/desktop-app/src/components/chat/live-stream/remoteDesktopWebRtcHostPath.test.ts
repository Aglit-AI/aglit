import { buildLoopbackHostWebRtcPath } from './remoteDesktopWebRtcHostPath';

describe('buildLoopbackHostWebRtcPath', () => {
  it('merges page context into the loopback host path', () => {
    expect(
      buildLoopbackHostWebRtcPath({
        path: '/chats/session_123/remote-desktop/webrtc/sessions/abc/events?role=host&since=42',
        pageSearch: '?workspaceId=ws_123&deviceId=device_abc&apiKey=sk_test_123',
        workspaceId: 'ws_123',
        deviceId: 'device_abc',
        apiKey: 'sk_test_123',
      })
    ).toBe(
      '/remote-desktop-host/chats/session_123/remote-desktop/webrtc/sessions/abc/events?role=host&since=42&workspaceId=ws_123&deviceId=device_abc&apiKey=sk_test_123'
    );
  });

  it('preserves explicit query params already present on the request path', () => {
    expect(
      buildLoopbackHostWebRtcPath({
        path: '/chats/session_123/remote-desktop/webrtc/sessions/abc/events?role=host&workspaceId=override',
        pageSearch: '?workspaceId=ws_123&deviceId=device_abc&apiKey=sk_test_123',
        workspaceId: 'ws_123',
        deviceId: 'device_abc',
        apiKey: 'sk_test_123',
      })
    ).toBe(
      '/remote-desktop-host/chats/session_123/remote-desktop/webrtc/sessions/abc/events?role=host&workspaceId=override&deviceId=device_abc&apiKey=sk_test_123'
    );
  });
});
