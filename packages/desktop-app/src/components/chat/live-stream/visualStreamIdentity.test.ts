import { describe, expect, it } from '@jest/globals';

import { shouldUseDedicatedWebRtcVisualStream } from './visualStreamIdentity';

describe('shouldUseDedicatedWebRtcVisualStream', () => {
  const originalPlatform = navigator.platform;
  const originalUserAgent = navigator.userAgent;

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
  });

  it('disables WebRTC for browser tab streams without a native window id', () => {
    mockNavigator('MacIntel', 'Mozilla/5.0 (Macintosh; Intel Mac OS X)');
    expect(
      shouldUseDedicatedWebRtcVisualStream({
        variant: 'full',
        status: 'running',
        sessionId: 'session-1',
        streamId: 'browser-tab:123',
        streamType: 'browser',
        windowId: 'browser-tab:123',
      })
    ).toBe(false);
  });

  it('allows WebRTC for browser streams that have a native desktop window id', () => {
    mockNavigator('MacIntel', 'Mozilla/5.0 (Macintosh; Intel Mac OS X)');
    expect(
      shouldUseDedicatedWebRtcVisualStream({
        variant: 'full',
        status: 'running',
        sessionId: 'session-1',
        streamId: 'browser-tab:123',
        streamType: 'browser',
        windowId: 'window:456',
      })
    ).toBe(true);
  });

  it('allows browser WebRTC when the stream has a known browser app id even without a native window id', () => {
    mockNavigator('Win32', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
    expect(
      shouldUseDedicatedWebRtcVisualStream({
        variant: 'full',
        status: 'running',
        sessionId: 'session-1',
        streamId: 'browser-tab:123',
        streamType: 'browser',
        appId: 'com.google.Chrome',
        windowId: 'browser-tab:123',
      })
    ).toBe(true);
  });
});
