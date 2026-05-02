/// <reference types="jest" />

const { ReadableStream } = require('node:stream/web');
const { MessageChannel, MessagePort } = require('node:worker_threads');
const fs = require('fs');
const os = require('os');
const path = require('path');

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

  it('buffers and flushes persisted user actions to the session user-actions file', async () => {
    jest.useRealTimers();
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-webrtc-user-actions-'));
    const priorUserDataPath = process.env.AGLIT_USER_DATA_PATH;
    process.env.AGLIT_USER_DATA_PATH = tempRoot;

    const browserService = {
      hasSession: jest.fn(() => true),
      clickAtCoordinates: jest.fn(async () => undefined),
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

    try {
      await dispatchWebRtcInput('agent-1', 'session-1', {
        type: 'click',
        target: {
          streamType: 'browser',
          tabId: 42,
          windowId: 'window-1',
        },
        x: 120,
        y: 240,
        clickType: 'left',
      });

      await new Promise(resolve => setTimeout(resolve, 1800));

      const userActionsPath = path.join(
        tempRoot,
        'agents',
        'agent-1',
        'sessions',
        'session-1',
        'user-actions.json'
      );
      const payload = JSON.parse(fs.readFileSync(userActionsPath, 'utf8'));
      expect(Array.isArray(payload.actions)).toBe(true);
      expect(payload.actions).toHaveLength(1);
      expect(payload.actions[0]).toMatchObject({
        source: 'webrtc',
        type: 'click',
        transport: 'standard',
        target: {
          streamType: 'browser',
          tabId: 42,
          windowId: 'window-1',
        },
        details: {
          x: 120,
          y: 240,
          clickType: 'left',
        },
      });
    } finally {
      process.env.AGLIT_USER_DATA_PATH = priorUserDataPath;
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('does not persist noisy move events to disk', async () => {
    jest.useFakeTimers();
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-webrtc-user-actions-'));
    const priorUserDataPath = process.env.AGLIT_USER_DATA_PATH;
    process.env.AGLIT_USER_DATA_PATH = tempRoot;

    const browserService = {
      hasSession: jest.fn(() => true),
      mouseMove: jest.fn(async () => undefined),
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

    try {
      await dispatchWebRtcInput('agent-1', 'session-1', {
        type: 'move',
        target: {
          streamType: 'browser',
          tabId: 42,
          windowId: 'window-1',
        },
        x: 10,
        y: 20,
      });

      await jest.advanceTimersByTimeAsync(2000);

      const userActionsPath = path.join(
        tempRoot,
        'agents',
        'agent-1',
        'sessions',
        'session-1',
        'user-actions.json'
      );
      expect(fs.existsSync(userActionsPath)).toBe(false);
    } finally {
      process.env.AGLIT_USER_DATA_PATH = priorUserDataPath;
      jest.useRealTimers();
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
