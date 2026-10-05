import { describe, expect, it, jest } from '@jest/globals';

import {
  resolveBrowserStreamTarget,
  resolveDesktopDisplayId,
  shouldUseDedicatedWebRtcVisualStream,
} from './visualStreamIdentity';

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

  it('allows dedicated WebRTC for ended desktop streams when opened in the full viewer', () => {
    mockNavigator('MacIntel', 'Mozilla/5.0 (Macintosh; Intel Mac OS X)');
    mockWebRtcSupport();
    expect(
      shouldUseDedicatedWebRtcVisualStream({
        variant: 'full',
        status: 'ended',
        sessionId: 'session-1',
        streamId: 'display-1',
        streamType: 'desktop',
        windowId: 'display:1',
      })
    ).toBe(true);
  });

  it('keeps dedicated WebRTC disabled for local preview variants', () => {
    mockNavigator('MacIntel', 'Mozilla/5.0 (Macintosh; Intel Mac OS X)');
    mockWebRtcSupport();
    expect(
      shouldUseDedicatedWebRtcVisualStream({
        variant: 'preview',
        status: 'ended',
        sessionId: 'session-1',
        streamId: 'display-1',
        streamType: 'desktop',
        windowId: 'display:1',
      })
    ).toBe(false);
  });

  it('keeps dedicated WebRTC disabled for scoped remote preview desktop streams', () => {
    mockNavigator('MacIntel', 'Mozilla/5.0 (Macintosh; Intel Mac OS X)');
    mockWebRtcSupport();
    (window as any).__CHAT_MODE__ = 'public';
    expect(
      shouldUseDedicatedWebRtcVisualStream({
        variant: 'preview',
        status: 'running',
        sessionId: 'session-1',
        streamId: 'display-1',
        streamType: 'desktop',
        windowId: 'display:1',
      })
    ).toBe(false);
    delete (window as any).__CHAT_MODE__;
  });

  it('allows an explicitly selected preview to own the dedicated desktop viewer', () => {
    mockNavigator('MacIntel', 'Mozilla/5.0 (Macintosh; Intel Mac OS X)');
    mockWebRtcSupport();
    expect(
      shouldUseDedicatedWebRtcVisualStream({
        variant: 'preview',
        allowPreviewWebRtc: true,
        status: 'running',
        sessionId: 'session-1',
        streamId: 'display-1',
        streamType: 'desktop',
        windowId: 'display:1',
      })
    ).toBe(true);
  });
});

describe('resolveBrowserStreamTarget', () => {
  it('uses the persisted browser tab stream id when Chrome window metadata differs', () => {
    expect(
      resolveBrowserStreamTarget({
        streamType: 'browser',
        appId: 'com.google.Chrome',
        streamId: '694860197',
        windowId: '694860085',
      }).browserTabId
    ).toBe(694860197);
  });

  it('does not turn a native browser window into a tab id', () => {
    expect(
      resolveBrowserStreamTarget({
        streamType: 'browser',
        appId: 'com.google.Chrome',
        streamId: 'ext-session',
        windowId: 'window:456',
      }).browserTabId
    ).toBeNull();
  });

  it('keeps an explicit tab authoritative over the stream and window ids', () => {
    expect(
      resolveBrowserStreamTarget({
        streamType: 'browser',
        appId: 'com.google.Chrome',
        tabId: '789',
        streamId: '123',
        windowId: '456',
      }).browserTabId
    ).toBe(789);
  });

  it('does not derive a browser tab id from desktop stream ids', () => {
    expect(
      resolveBrowserStreamTarget({
        streamType: 'desktop',
        streamId: 'display-1',
        windowId: '1',
      })
    ).toEqual({
      isExtensionBrowserStream: false,
      browserTabId: null,
      browserInteractionWindowId: '1',
    });
  });

  it('extracts desktop display ids from hyphenated window ids', () => {
    expect(
      resolveBrowserStreamTarget({
        streamType: 'desktop',
        streamId: 'display-1',
        windowId: 'display-1',
      })
    ).toEqual({
      isExtensionBrowserStream: false,
      browserTabId: null,
      browserInteractionWindowId: 'display-1',
    });
  });

  it('does not derive a browser tab id from app window ids', () => {
    expect(
      resolveBrowserStreamTarget({
        streamType: 'app',
        appId: 'com.meridian.desktop',
        streamId: '2085',
        windowId: '2085',
      })
    ).toEqual({
      isExtensionBrowserStream: false,
      browserTabId: null,
      browserInteractionWindowId: '2085',
    });
  });
});

describe('resolveDesktopDisplayId', () => {
  it('uses the structured stream id when an employee stream omits window metadata', () => {
    expect(
      resolveDesktopDisplayId({
        streamType: 'desktop',
        streamId: 'display-1',
        windowId: null,
      })
    ).toBe(1);
  });

  it('prefers explicit window metadata over the stream id', () => {
    expect(
      resolveDesktopDisplayId({
        streamType: 'desktop',
        streamId: 'display-1',
        windowId: 'display:2',
      })
    ).toBe(2);
  });
});
