/// <reference types="jest" />

const { ReadableStream } = require('node:stream/web');
const { MessageChannel, MessagePort } = require('node:worker_threads');

if (!(global as any).ReadableStream) {
  (global as any).ReadableStream = ReadableStream;
}
if (!(global as any).MessagePort) {
  (global as any).MessagePort = MessagePort;
}
if (!(global as any).MessageChannel) {
  (global as any).MessageChannel = MessageChannel;
}

jest.mock('tsyringe', () => {
  const actual = jest.requireActual('tsyringe');
  actual.container.resolve = jest.fn();
  return {
    ...actual,
    container: actual.container,
  };
});

const { container } = require('tsyringe');
const { BrowserService } = require('../browser/browser-automation-service');
const { DesktopService } = require('../desktop-automation-service');
const { dispatchWebRtcInput } =
  require('./remote-desktop-webrtc-input-dispatch') as typeof import('./remote-desktop-webrtc-input-dispatch');

describe('remote-desktop-webrtc-input-dispatch', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('focuses the requested browser tab for WebRTC focus input', async () => {
    const browserService = {
      hasSession: jest.fn(() => true),
      switchToPage: jest.fn(async () => ({
        success: true,
        url: 'https://example.com',
        title: 'Example',
        tabId: 42,
      })),
    };
    const desktopService = {};

    (container.resolve as jest.Mock).mockImplementation((token: unknown) => {
      if (token === BrowserService) {
        return browserService;
      }
      if (token === DesktopService) {
        return desktopService;
      }
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'focus',
      target: {
        streamType: 'browser',
        tabId: 42,
        windowId: 'window-1',
      },
    });

    expect(browserService.switchToPage).toHaveBeenCalledWith('session-1', 0, {
      tabId: 42,
    });
  });

  it('focuses the requested desktop app window for WebRTC focus input', async () => {
    const browserService = {};
    const desktopService = {
      getAvailabilityStatus: jest.fn(async () => ({ available: true })),
      getWindowById: jest.fn(async () => ({
        bounds: { x: 100, y: 200, width: 800, height: 600 },
        ownerName: 'Notes',
      })),
      focusWindow: jest.fn(async () => undefined),
    };

    (container.resolve as jest.Mock).mockImplementation((token: unknown) => {
      if (token === BrowserService) {
        return browserService;
      }
      if (token === DesktopService) {
        return desktopService;
      }
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'focus',
      target: {
        streamType: 'app',
        appId: 'com.apple.Notes',
        windowId: '123',
      },
    });

    expect(desktopService.focusWindow).toHaveBeenCalledWith('com.apple.Notes', 123, 'Notes');
  });
});
