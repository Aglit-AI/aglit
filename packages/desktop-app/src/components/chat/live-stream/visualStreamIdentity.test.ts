import { describe, expect, it, jest } from '@jest/globals';

import { shouldUseDedicatedWebRtcVisualStream } from './visualStreamIdentity';

describe('shouldUseDedicatedWebRtcVisualStream', () => {
  const originalPlatform = navigator.platform;
  const originalUserAgent = navigator.userAgent;
  const originalPeerConnection = (window as any).RTCPeerConnection;

  const mockNavigator = (platform: string, userAgent: string) => {
    Object.defineProperty(window.navigator, 'platform', {
      configurable: true,
      value: platform,
    });
    Object.defineProperty(window.navigator, 'userAgent', {
      configurable: true,
      value: userAgent,
    });
  };

  afterEach(() => {
    Object.defineProperty(window.navigator, 'platform', {
      configurable: true,
      value: originalPlatform,
    });
    Object.defineProperty(window.navigator, 'userAgent', {
      configurable: true,
      value: originalUserAgent,
    });
    (window as any).RTCPeerConnection = originalPeerConnection;
  });

  const mockWebRtcSupport = () => {
    (window as any).RTCPeerConnection = jest.fn();
  };

  it('disables WebRTC for browser tab streams without a native window id', () => {
    mockNavigator('MacIntel', 'Mozilla/5.0 (Macintosh; Intel Mac OS X)');
    mockWebRtcSupport();
    expect(
      shouldUseDedicatedWebRtcVisualStream({
        variant: 'full',
        status: 'running',
        sessionId: 'session-1',
        streamId: '123',
        streamType: 'browser',
        windowId: '123',
      })
    ).toBe(false);
  });

  it('allows WebRTC for browser streams that have a native desktop window id', () => {
    mockNavigator('MacIntel', 'Mozilla/5.0 (Macintosh; Intel Mac OS X)');
    mockWebRtcSupport();
    expect(
      shouldUseDedicatedWebRtcVisualStream({
        variant: 'full',
        status: 'running',
        sessionId: 'session-1',
        streamId: '123',
        streamType: 'browser',
        windowId: 'window:456',
      })
    ).toBe(true);
  });

  it('allows browser WebRTC when the stream has a known browser app id even without a native window id', () => {
    mockNavigator('Win32', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
    mockWebRtcSupport();
    expect(
      shouldUseDedicatedWebRtcVisualStream({
        variant: 'full',
        status: 'running',
        sessionId: 'session-1',
        streamId: '123',
        streamType: 'browser',
        appId: 'com.google.Chrome',
        windowId: '123',
      })
    ).toBe(true);
  });

  it('allows dedicated WebRTC in a standard browser viewer for desktop streams', () => {
    mockNavigator('MacIntel', 'Mozilla/5.0 (Macintosh; Intel Mac OS X)');
    mockWebRtcSupport();
    expect(
      shouldUseDedicatedWebRtcVisualStream({
        variant: 'full',
        status: 'running',
        sessionId: 'session-1',
        streamId: '123',
        streamType: 'desktop',
        windowId: 'display:1',
      })
    ).toBe(true);
  });

  it('allows dedicated WebRTC for scoped remote workspace desktop streams', () => {
    mockNavigator('MacIntel', 'Mozilla/5.0 (Macintosh; Intel Mac OS X)');
    mockWebRtcSupport();
    (window as any).__CHAT_MODE__ = 'public';
    expect(
      shouldUseDedicatedWebRtcVisualStream({
        variant: 'full',
        status: 'running',
        sessionId: 'session-1',
        streamId: 'display-1',
        streamType: 'desktop',
        windowId: 'display:1',
      })
    ).toBe(true);
    delete (window as any).__CHAT_MODE__;
  });
});
