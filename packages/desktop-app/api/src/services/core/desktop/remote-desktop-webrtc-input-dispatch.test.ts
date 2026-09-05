/// <reference types="jest" />

export {};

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

jest.mock('./macos-webrtc-input-worker', () => ({
  dispatchMacWebRtcInput: jest.fn(async () => undefined),
}));

jest.mock('./windows-webrtc-input-worker', () => ({
  dispatchWinWebRtcInput: jest.fn(async () => undefined),
}));

const { container } = require('tsyringe');
const { BrowserService } = require('../browser/browser-automation-service');
const { DesktopService } = require('../desktop-automation-service');
const { dispatchMacWebRtcInput } = require('./macos-webrtc-input-worker');
const { dispatchWinWebRtcInput } = require('./windows-webrtc-input-worker');
const { resetGlobalPointerLeaseForTests } =
  require('./remote-desktop-global-pointer-arbiter') as typeof import('./remote-desktop-global-pointer-arbiter');
const {
  dispatchWebRtcInput,
  resetRemoteDesktopWebRtcInputDispatchForTests,
  tryDispatchDirectDesktopWebRtcInput,
} =
  require('./remote-desktop-webrtc-input-dispatch') as typeof import('./remote-desktop-webrtc-input-dispatch');

const originalPlatform = process.platform;
const defaultWebRtcTargetIdentity = {
  chatSessionId: 'session-1',
  streamId: 'stream-1',
  webrtcSessionId: 'webrtc-session-1',
} as const;

const setProcessPlatform = (platform: NodeJS.Platform): void => {
  Object.defineProperty(process, 'platform', {
    value: platform,
    configurable: true,
  });
};

describe('remote-desktop-webrtc-input-dispatch', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetGlobalPointerLeaseForTests();
    resetRemoteDesktopWebRtcInputDispatchForTests();
    setProcessPlatform(originalPlatform);
  });

  afterAll(() => {
    setProcessPlatform(originalPlatform);
  });

  it('ignores legacy browser focus input without resolving or activating the tab', async () => {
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
        ...defaultWebRtcTargetIdentity,
        streamType: 'browser',
        tabId: 42,
        windowId: 'window-1',
      },
    });

    expect(browserService.switchToPage).not.toHaveBeenCalled();
  });

  it('injects browser WebRTC file drops as page upload/drop events', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-webrtc-file-drop-'));
    const homedirSpy = jest.spyOn(os, 'homedir').mockReturnValue(tempRoot);
    const browserService = {
      hasSession: jest.fn(() => true),
      executeJavaScript: jest.fn(async () => ({ success: true, returnValue: { ok: true } })),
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
        type: 'fileDrop',
        target: {
          ...defaultWebRtcTargetIdentity,
          streamType: 'browser',
          tabId: 42,
          windowId: 'window-1',
        },
        name: 'resume.pdf',
        mimeType: 'application/pdf',
        size: 5,
        dataBase64: Buffer.from('hello').toString('base64'),
        x: 120,
        y: 240,
        coordinateSystem: 'viewport',
      });

      expect(browserService.executeJavaScript).toHaveBeenCalledWith(
        'window-1',
        expect.stringContaining('new File'),
        {
          tabId: 42,
          timeoutMs: 15_000,
        }
      );
      const injectedScript = (browserService.executeJavaScript as jest.Mock).mock.calls[0][1];
      expect(injectedScript).toContain('resume.pdf');
      expect(injectedScript).toContain('dragenter');
      expect(fs.existsSync(path.join(tempRoot, 'Desktop', 'Aglit-Transfers', 'resume.pdf'))).toBe(
        true
      );
    } finally {
      homedirSpy.mockRestore();
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('ignores legacy desktop app focus input without activating the window', async () => {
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
        ...defaultWebRtcTargetIdentity,
        streamType: 'app',
        appId: 'com.apple.Notes',
        windowId: '123',
      },
    });

    expect(desktopService.focusWindow).not.toHaveBeenCalled();
    expect(desktopService.getWindowById).not.toHaveBeenCalled();
  });

  it('routes macOS desktop WebRTC clicks through the direct worker during dispatch', async () => {
    setProcessPlatform('darwin');
    const browserService = {};
    const desktopService = {
      getDisplays: jest.fn(async () => [
        {
          id: '1',
          bounds: { x: 100, y: 50, width: 1440, height: 900 },
        },
      ]),
      getWindows: jest.fn(async () => []),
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
      type: 'click',
      target: {
        ...defaultWebRtcTargetIdentity,
        streamType: 'desktop',
        chatSessionId: 'session-1',
        streamId: 'display-1',
        webrtcSessionId: 'webrtc-click-1',
        displayId: 1,
      },
      x: 10,
      y: 20,
      clickType: 'left',
      coordinateSystem: 'display',
    });

    expect(dispatchMacWebRtcInput).toHaveBeenCalledWith({
      type: 'click',
      x: 110,
      y: 70,
      clickType: 'left',
      forceHid: true,
    });
  });

  it('drops stale reliable desktop input before any native side effect', async () => {
    setProcessPlatform('darwin');
    const desktopService = {
      getDisplays: jest.fn(async () => [
        { id: '1', bounds: { x: 100, y: 50, width: 1440, height: 900 } },
      ]),
      getFrontmostWindow: jest.fn(),
    };
    (container.resolve as jest.Mock).mockImplementation((token: unknown) => {
      if (token === BrowserService) return {};
      if (token === DesktopService) return desktopService;
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'click',
      target: {
        ...defaultWebRtcTargetIdentity,
        streamType: 'desktop',
        chatSessionId: 'session-1',
        streamId: 'display-1',
        webrtcSessionId: 'webrtc-stale-click',
        displayId: 1,
      },
      x: 10,
      y: 20,
      clickType: 'left',
      coordinateSystem: 'display',
      clientSentAtEpochMs: Date.now() - 75_000,
      inputDebugId: 'stale-click-proof',
    } as any);

    expect(dispatchMacWebRtcInput).not.toHaveBeenCalled();
    expect(desktopService.getDisplays).not.toHaveBeenCalled();
    expect(desktopService.getFrontmostWindow).not.toHaveBeenCalled();
  });

  it('still applies a late desktop hover move instead of dropping it as stale', async () => {
    setProcessPlatform('darwin');
    const desktopService = {
      getDisplays: jest.fn(async () => [
        { id: '1', bounds: { x: 100, y: 50, width: 1440, height: 900 } },
      ]),
    };
    (container.resolve as jest.Mock).mockImplementation((token: unknown) => {
      if (token === BrowserService) return {};
      if (token === DesktopService) return desktopService;
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'move',
      target: {
        ...defaultWebRtcTargetIdentity,
        streamType: 'desktop',
        displayId: 1,
      },
      x: 10,
      y: 20,
      coordinateSystem: 'display',
      clientSentAtEpochMs: Date.now() - 5_000,
      inputDebugId: 'late-hover-move',
    } as any);

    expect(dispatchMacWebRtcInput).toHaveBeenCalledWith(
      { type: 'move', x: 110, y: 70 },
      undefined,
      { waitForResponse: false }
    );
  });

  it('coalesces in-flight desktop pointer moves to the latest sample', async () => {
    setProcessPlatform('darwin');
    let releaseDisplays!: () => void;
    const displaysGate = new Promise<void>(resolve => {
      releaseDisplays = resolve;
    });
    const desktopService = {
      getDisplays: jest.fn(async () => {
        await displaysGate;
        return [{ id: '1', bounds: { x: 100, y: 50, width: 1440, height: 900 } }];
      }),
    };
    (container.resolve as jest.Mock).mockImplementation((token: unknown) => {
      if (token === BrowserService) return {};
      if (token === DesktopService) return desktopService;
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    const target = {
      ...defaultWebRtcTargetIdentity,
      streamType: 'desktop' as const,
      displayId: 1,
    };
    const first = dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'move',
      target,
      x: 10,
      y: 20,
      coordinateSystem: 'display',
    } as any);
    for (
      let attempt = 0;
      attempt < 20 && desktopService.getDisplays.mock.calls.length === 0;
      attempt += 1
    ) {
      await Promise.resolve();
    }
    expect(desktopService.getDisplays).toHaveBeenCalled();
    const second = dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'move',
      target,
      x: 30,
      y: 40,
      coordinateSystem: 'display',
    } as any);
    const third = dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'move',
      target,
      x: 50,
      y: 60,
      coordinateSystem: 'display',
    } as any);

    releaseDisplays();
    await Promise.all([first, second, third]);

    expect(dispatchMacWebRtcInput).toHaveBeenCalledTimes(2);
    expect(dispatchMacWebRtcInput).toHaveBeenNthCalledWith(
      1,
      { type: 'move', x: 110, y: 70 },
      undefined,
      { waitForResponse: false }
    );
    expect(dispatchMacWebRtcInput).toHaveBeenNthCalledWith(
      2,
      { type: 'move', x: 150, y: 110 },
      undefined,
      { waitForResponse: false }
    );
  });

  it('routes macOS desktop WebRTC drags through the direct worker during dispatch', async () => {
    setProcessPlatform('darwin');
    const browserService = {};
    const desktopService = {
      getDisplays: jest.fn(async () => [
        {
          id: '1',
          bounds: { x: 100, y: 50, width: 1440, height: 900 },
        },
      ]),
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
      type: 'drag',
      target: {
        ...defaultWebRtcTargetIdentity,
        streamType: 'desktop',
        chatSessionId: 'session-1',
        streamId: 'display-1',
        webrtcSessionId: 'webrtc-drag-1',
        displayId: 1,
      },
      fromX: 10,
      fromY: 20,
      toX: 40,
      toY: 60,
      coordinateSystem: 'display',
    });

    expect(dispatchMacWebRtcInput).toHaveBeenCalledWith({
      type: 'drag',
      fromX: 110,
      fromY: 70,
      toX: 140,
      toY: 110,
    });
  });

  it('routes macOS desktop WebRTC typing through the direct worker during dispatch', async () => {
    setProcessPlatform('darwin');
    const browserService = {};
    const selectedWindow = {
      id: 72,
      title: 'Routing target',
      appId: 'com.apple.TextEdit',
      ownerName: 'TextEdit',
      ownerProcessId: 4242,
      bounds: { x: 0, y: 0, width: 800, height: 600 },
      isFrontmost: true,
    };
    const desktopService = {
      getDisplays: jest.fn(async () => [
        { id: '1', bounds: { x: 0, y: 0, width: 1440, height: 900 } },
      ]),
      getWindows: jest.fn(async () => [selectedWindow]),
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

    const target = {
      streamType: 'desktop' as const,
      chatSessionId: 'session-1',
      streamId: 'display-1',
      webrtcSessionId: 'webrtc-1',
      displayId: 1,
    };
    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'click',
      target,
      x: 10,
      y: 20,
      clickType: 'left',
      coordinateSystem: 'display',
    });
    const typeMessage = {
      type: 'type',
      target,
      text: 'hello',
      seq: 42,
      inputDebugId: 'type-host-dedup-42',
    } as const;
    await Promise.all([
      dispatchWebRtcInput('agent-1', 'session-1', typeMessage),
      dispatchWebRtcInput('agent-1', 'session-1', typeMessage),
    ]);
    await dispatchWebRtcInput('agent-1', 'session-1', typeMessage);

    expect(dispatchMacWebRtcInput).toHaveBeenLastCalledWith(
      {
        type: 'type',
        text: 'hello',
        forceHid: true,
        globalSeatAuthorized: true,
      },
      undefined,
      { waitForResponse: true }
    );
    expect(dispatchMacWebRtcInput).toHaveBeenCalledTimes(2);
    expect(desktopService.getWindows).not.toHaveBeenCalled();
  });

  it('preserves type write ordering per stream while independent streams continue', async () => {
    setProcessPlatform('darwin');
    const desktopService = {
      getWindowById: jest.fn(async (windowId: number) => ({
        bounds: { x: 0, y: 0, width: 800, height: 600 },
        ownerName: windowId === 101 ? 'TextEdit' : 'Notes',
        ownerProcessId: windowId === 101 ? 5101 : 5202,
      })),
    };
    (container.resolve as jest.Mock).mockImplementation((token: unknown) => {
      if (token === BrowserService) return {};
      if (token === DesktopService) return desktopService;
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    let releaseFirst: (() => void) | undefined;
    const firstNativeDispatch = new Promise<void>(resolve => {
      releaseFirst = resolve;
    });
    (dispatchMacWebRtcInput as jest.Mock)
      .mockImplementationOnce(() => firstNativeDispatch)
      .mockResolvedValue(undefined);

    const firstTarget = {
      streamType: 'app' as const,
      chatSessionId: 'session-1',
      streamId: 'app-stream-1',
      webrtcSessionId: 'webrtc-app-1',
      appId: 'com.apple.TextEdit',
      windowId: '101',
    };
    const secondTarget = {
      ...firstTarget,
      streamId: 'app-stream-2',
      webrtcSessionId: 'webrtc-app-2',
      appId: 'com.apple.Notes',
      windowId: '202',
    };

    const first = dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'type',
      target: firstTarget,
      text: 'first-a',
    });
    const queuedBehindFirst = dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'type',
      target: firstTarget,
      text: 'first-b',
    });
    const independent = dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'type',
      target: secondTarget,
      text: 'second-a',
    });

    await independent;
    expect(dispatchMacWebRtcInput).toHaveBeenCalledTimes(2);
    expect(dispatchMacWebRtcInput).toHaveBeenNthCalledWith(
      1,
      {
        type: 'type',
        text: 'first-a',
        pid: 5101,
        windowNumber: 101,
        forceHid: true,
      },
      undefined,
      { waitForResponse: true }
    );
    expect(dispatchMacWebRtcInput).toHaveBeenNthCalledWith(
      2,
      {
        type: 'type',
        text: 'second-a',
        pid: 5202,
        windowNumber: 202,
        forceHid: true,
      },
      undefined,
      { waitForResponse: true }
    );

    releaseFirst?.();
    await Promise.all([first, queuedBehindFirst]);
    expect(dispatchMacWebRtcInput).toHaveBeenNthCalledWith(
      3,
      {
        type: 'type',
        text: 'first-b',
        pid: 5101,
        windowNumber: 101,
        forceHid: true,
      },
      undefined,
      { waitForResponse: true }
    );
  });

  it('preserves reliable input order across a viewer reconnect on the same stream', async () => {
    setProcessPlatform('darwin');
    (container.resolve as jest.Mock).mockImplementation((token: unknown) => {
      if (token === BrowserService) return {};
      if (token === DesktopService) return {};
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    let releaseFirst: (() => void) | undefined;
    let markFirstStarted: (() => void) | undefined;
    const firstStarted = new Promise<void>(resolve => {
      markFirstStarted = resolve;
    });
    const firstNativeDispatch = new Promise<void>(resolve => {
      releaseFirst = resolve;
    });
    (dispatchMacWebRtcInput as jest.Mock)
      .mockImplementationOnce(() => {
        markFirstStarted?.();
        return firstNativeDispatch;
      })
      .mockResolvedValue(undefined);

    const target = {
      streamType: 'desktop' as const,
      chatSessionId: 'session-1',
      streamId: 'display-1',
      webrtcSessionId: 'webrtc-before-reconnect',
      displayId: 1,
    };
    const first = dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'type',
      target,
      text: 'abc',
    });
    const second = dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'type',
      target: { ...target, webrtcSessionId: 'webrtc-after-reconnect' },
      text: 'def',
    });

    await firstStarted;
    expect(dispatchMacWebRtcInput).toHaveBeenCalledTimes(1);
    releaseFirst?.();
    await Promise.all([first, second]);
    expect(dispatchMacWebRtcInput).toHaveBeenNthCalledWith(
      1,
      {
        type: 'type',
        text: 'abc',
        forceHid: true,
        globalSeatAuthorized: true,
      },
      undefined,
      { waitForResponse: true }
    );
    expect(dispatchMacWebRtcInput).toHaveBeenNthCalledWith(
      2,
      {
        type: 'type',
        text: 'def',
        forceHid: true,
        globalSeatAuthorized: true,
      },
      undefined,
      { waitForResponse: true }
    );
  });

  it('keeps Windows typing behind the preceding focus-changing click on the same stream', async () => {
    setProcessPlatform('win32');
    let releaseClick: (() => void) | undefined;
    let markClickStarted: (() => void) | undefined;
    const clickStarted = new Promise<void>(resolve => {
      markClickStarted = resolve;
    });
    const clickPending = new Promise<void>(resolve => {
      releaseClick = resolve;
    });
    (dispatchWinWebRtcInput as jest.Mock).mockImplementationOnce(() => {
      markClickStarted?.();
      return clickPending;
    });
    const desktopService = {
      getAvailabilityStatus: jest.fn(async () => ({ available: true })),
      getDisplays: jest.fn(async () => [
        { id: '1', bounds: { x: 0, y: 0, width: 1440, height: 900 } },
      ]),
      click: jest.fn(async () => undefined),
      type: jest.fn(async () => undefined),
    };
    (container.resolve as jest.Mock).mockImplementation((token: unknown) => {
      if (token === BrowserService) return {};
      if (token === DesktopService) return desktopService;
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });
    const target = {
      streamType: 'desktop' as const,
      chatSessionId: 'session-1',
      streamId: 'display-1',
      webrtcSessionId: 'webrtc-1',
      displayId: 1,
    };

    const click = dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'click',
      target,
      x: 100,
      y: 120,
      coordinateSystem: 'screen',
    });
    const type = dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'type',
      target,
      text: 'after-click',
    });
    await clickStarted;
    expect(desktopService.type).not.toHaveBeenCalled();
    expect(dispatchWinWebRtcInput).toHaveBeenCalledTimes(1);
    expect(dispatchWinWebRtcInput).toHaveBeenCalledWith(
      { type: 'click', x: 100, y: 120, clickType: 'left' },
      undefined,
      { waitForResponse: true }
    );

    releaseClick?.();
    await Promise.all([click, type]);
    expect(desktopService.click).not.toHaveBeenCalled();
    expect(desktopService.type).not.toHaveBeenCalled();
    expect(dispatchWinWebRtcInput).toHaveBeenNthCalledWith(
      2,
      { type: 'type', text: 'after-click' },
      undefined,
      { waitForResponse: true }
    );
  });

  it('preserves Shift+Enter modifiers for macOS desktop WebRTC key dispatch', async () => {
    setProcessPlatform('darwin');
    const browserService = {};
    const selectedWindow = {
      id: 73,
      title: 'Routing target',
      appId: 'com.apple.TextEdit',
      ownerName: 'TextEdit',
      ownerProcessId: 4343,
      bounds: { x: 0, y: 0, width: 800, height: 600 },
      isFrontmost: true,
    };
    const desktopService = {
      getDisplays: jest.fn(async () => [
        { id: '1', bounds: { x: 0, y: 0, width: 1440, height: 900 } },
      ]),
      getWindows: jest.fn(async () => [selectedWindow]),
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

    const target = {
      streamType: 'desktop' as const,
      chatSessionId: 'session-1',
      streamId: 'display-1',
      webrtcSessionId: 'webrtc-2',
      displayId: 1,
    };
    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'click',
      target,
      x: 10,
      y: 20,
      clickType: 'left',
      coordinateSystem: 'display',
    });
    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'key',
      target,
      key: 'enter',
      modifiers: { shift: true },
    });

    expect(dispatchMacWebRtcInput).toHaveBeenLastCalledWith(
      {
        type: 'key',
        key: 'enter',
        keyEvent: 'press',
        modifiers: { shift: true },
        forceHid: true,
        globalSeatAuthorized: true,
      },
      undefined,
      { waitForResponse: true }
    );
    expect(desktopService.getWindows).not.toHaveBeenCalled();
  });

  it('dispatches repeated macOS desktop Backspace with native helper acknowledgements', async () => {
    setProcessPlatform('darwin');
    const selectedWindow = {
      id: 73,
      title: 'Routing target',
      appId: 'com.apple.TextEdit',
      ownerName: 'TextEdit',
      ownerProcessId: 4343,
      bounds: { x: 0, y: 0, width: 800, height: 600 },
      isFrontmost: true,
    };
    const desktopService = {
      getDisplays: jest.fn(async () => [
        { id: '1', bounds: { x: 0, y: 0, width: 1440, height: 900 } },
      ]),
      getWindows: jest.fn(async () => [selectedWindow]),
    };
    (container.resolve as jest.Mock).mockImplementation((token: unknown) => {
      if (token === BrowserService) return {};
      if (token === DesktopService) return desktopService;
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    const target = {
      streamType: 'desktop' as const,
      chatSessionId: 'session-1',
      streamId: 'display-1',
      webrtcSessionId: 'webrtc-backspace',
      displayId: 1,
    };
    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'click',
      target,
      x: 10,
      y: 20,
      clickType: 'left',
      coordinateSystem: 'display',
    });
    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'key',
      target,
      key: 'backspace',
      repeat: 5,
    });

    const backspaceCalls = (dispatchMacWebRtcInput as jest.Mock).mock.calls.filter(
      ([command]) => command.type === 'key' && command.key === 'backspace'
    );
    expect(backspaceCalls).toHaveLength(5);
    expect(backspaceCalls[4]).toEqual([
      {
        type: 'key',
        key: 'backspace',
        keyEvent: 'press',
        modifiers: undefined,
        forceHid: true,
        globalSeatAuthorized: true,
      },
      undefined,
      { waitForResponse: true },
    ]);
  });

  it('dispatches macOS keys with native helper acknowledgements', async () => {
    setProcessPlatform('darwin');
    const selectedWindow = {
      id: 73,
      title: 'Routing target',
      appId: 'com.apple.Terminal',
      ownerName: 'Terminal',
      ownerProcessId: 4343,
      bounds: { x: 0, y: 0, width: 800, height: 600 },
      isFrontmost: true,
    };
    const desktopService = {
      getDisplays: jest.fn(async () => [
        { id: '1', bounds: { x: 0, y: 0, width: 1440, height: 900 } },
      ]),
      getWindows: jest.fn(async () => [selectedWindow]),
    };
    (container.resolve as jest.Mock).mockImplementation((token: unknown) => {
      if (token === BrowserService) return {};
      if (token === DesktopService) return desktopService;
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    const target = {
      streamType: 'desktop' as const,
      chatSessionId: 'session-1',
      streamId: 'display-1',
      webrtcSessionId: 'webrtc-sigint',
      displayId: 1,
    };
    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'click',
      target,
      x: 10,
      y: 20,
      clickType: 'left',
      coordinateSystem: 'display',
    });
    await Promise.all(
      Array.from({ length: 4 }, () =>
        dispatchWebRtcInput('agent-1', 'session-1', {
          type: 'key',
          target,
          key: 'c',
          modifiers: { control: true },
        })
      )
    );

    const interruptCalls = (dispatchMacWebRtcInput as jest.Mock).mock.calls.filter(
      ([command]) => command.type === 'key' && command.key === 'c'
    );
    expect(interruptCalls).toHaveLength(4);
    expect(interruptCalls[3]).toEqual([
      {
        type: 'key',
        key: 'c',
        keyEvent: 'press',
        modifiers: { control: true },
        forceHid: true,
        globalSeatAuthorized: true,
      },
      undefined,
      { waitForResponse: true },
    ]);
  });

  it('spaces rapid Control+C deliveries so the second SIGINT is not coalesced', async () => {
    setProcessPlatform('darwin');
    const desktopService = {
      getDisplays: jest.fn(async () => [
        { id: '1', bounds: { x: 0, y: 0, width: 1440, height: 900 } },
      ]),
      getWindows: jest.fn(async () => [
        {
          id: 73,
          title: 'Routing target',
          appId: 'com.apple.Terminal',
          ownerName: 'Terminal',
          ownerProcessId: 4343,
          bounds: { x: 0, y: 0, width: 800, height: 600 },
          isFrontmost: true,
        },
      ]),
    };
    (container.resolve as jest.Mock).mockImplementation((token: unknown) => {
      if (token === BrowserService) return {};
      if (token === DesktopService) return desktopService;
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    const target = {
      streamType: 'desktop' as const,
      chatSessionId: 'session-1',
      streamId: 'display-1',
      webrtcSessionId: 'webrtc-sigint-pace',
      displayId: 1,
    };
    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'click',
      target,
      x: 10,
      y: 20,
      clickType: 'left',
      coordinateSystem: 'display',
    });

    const startedAt = Date.now();
    await Promise.all([
      dispatchWebRtcInput('agent-1', 'session-1', {
        type: 'key',
        target,
        key: 'c',
        modifiers: { control: true },
      }),
      dispatchWebRtcInput('agent-1', 'session-1', {
        type: 'key',
        target,
        key: 'c',
        modifiers: { control: true },
      }),
    ]);

    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(90);
    const interruptCalls = (dispatchMacWebRtcInput as jest.Mock).mock.calls.filter(
      ([command]) => command.type === 'key' && command.key === 'c'
    );
    expect(interruptCalls).toHaveLength(2);
  });

  it('routes authenticated desktop text and special keys through the global OS seat', async () => {
    setProcessPlatform('darwin');
    const selectedWindow = {
      id: 74,
      title: 'Pinned routing target',
      appId: 'com.apple.TextEdit',
      ownerName: 'TextEdit',
      ownerProcessId: 4444,
      bounds: { x: 0, y: 0, width: 800, height: 600 },
      isFrontmost: true,
    };
    const desktopService = {
      getDisplays: jest.fn(async () => [
        { id: '1', bounds: { x: 0, y: 0, width: 1440, height: 900 } },
      ]),
      getWindows: jest.fn(async () => [selectedWindow]),
    };

    (container.resolve as jest.Mock).mockImplementation((token: unknown) => {
      if (token === BrowserService) return {};
      if (token === DesktopService) return desktopService;
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    const target = {
      streamType: 'desktop' as const,
      chatSessionId: 'session-1',
      streamId: 'display-1',
      webrtcSessionId: 'webrtc-pinned-type',
      displayId: 1,
    };
    expect(desktopService.getWindows).not.toHaveBeenCalled();

    desktopService.getWindows.mockRejectedValue(new Error('typing must not enumerate windows'));
    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'type',
      target,
      text: 'fast path',
    });
    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'key',
      target,
      key: 'ArrowUp',
    });

    expect(desktopService.getWindows).not.toHaveBeenCalled();
    expect(dispatchMacWebRtcInput).toHaveBeenCalledWith(
      {
        type: 'type',
        text: 'fast path',
        forceHid: true,
        globalSeatAuthorized: true,
      },
      undefined,
      { waitForResponse: true }
    );
    expect(dispatchMacWebRtcInput).toHaveBeenCalledWith(
      {
        type: 'key',
        key: 'ArrowUp',
        keyEvent: 'press',
        modifiers: undefined,
        forceHid: true,
        globalSeatAuthorized: true,
      },
      undefined,
      { waitForResponse: true }
    );
  });

  it('rejects desktop typing from a different chat session without emitting keys', async () => {
    setProcessPlatform('darwin');
    const desktopService = { getFrontmostWindow: jest.fn() };
    (container.resolve as jest.Mock).mockImplementation((token: unknown) => {
      if (token === BrowserService) return {};
      if (token === DesktopService) return desktopService;
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    await expect(
      dispatchWebRtcInput('agent-1', 'session-1', {
        type: 'type',
        target: {
          ...defaultWebRtcTargetIdentity,
          streamType: 'desktop',
          chatSessionId: 'session-2',
          streamId: 'display-1',
          webrtcSessionId: 'webrtc-cross-session',
          displayId: 1,
        },
        text: 'must-not-reach-chat',
      })
    ).rejects.toThrow('chatSessionId does not match');
    expect(dispatchMacWebRtcInput).not.toHaveBeenCalled();
  });

  it('does not bind authenticated global keyboard input to a transport stream identity', async () => {
    setProcessPlatform('darwin');
    const desktopService = {
      getDisplays: jest.fn(async () => [
        { id: '1', bounds: { x: 0, y: 0, width: 1440, height: 900 } },
      ]),
      getWindows: jest.fn(async () => [
        {
          id: 75,
          title: 'Scoped routing target',
          appId: 'com.apple.TextEdit',
          ownerName: 'TextEdit',
          ownerProcessId: 4545,
          bounds: { x: 0, y: 0, width: 800, height: 600 },
          isFrontmost: true,
        },
      ]),
    };
    (container.resolve as jest.Mock).mockImplementation((token: unknown) => {
      if (token === BrowserService) return {};
      if (token === DesktopService) return desktopService;
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    const boundTarget = {
      streamType: 'desktop' as const,
      chatSessionId: 'session-1',
      streamId: 'display-1',
      webrtcSessionId: 'webrtc-scoped',
      displayId: 1,
    };
    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'type',
      target: { ...boundTarget, streamId: 'display-2' },
      text: 'global text',
    });
    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'key',
      target: { ...boundTarget, webrtcSessionId: 'webrtc-reconnected' },
      key: 'enter',
    });
    expect(dispatchMacWebRtcInput).toHaveBeenCalledWith(
      {
        type: 'key',
        key: 'enter',
        keyEvent: 'press',
        modifiers: undefined,
        forceHid: true,
        globalSeatAuthorized: true,
      },
      undefined,
      { waitForResponse: true }
    );
  });

  it('keeps desktop typing authorized after a WebRTC reconnect on the same stream', async () => {
    setProcessPlatform('darwin');
    const desktopService = {
      getDisplays: jest.fn(async () => [
        { id: '1', bounds: { x: 0, y: 0, width: 1440, height: 900 } },
      ]),
      getWindows: jest.fn(async () => [
        {
          id: 81,
          title: 'Reconnect target',
          appId: 'com.apple.TextEdit',
          ownerName: 'TextEdit',
          ownerProcessId: 4747,
          bounds: { x: 0, y: 0, width: 800, height: 600 },
          isFrontmost: true,
        },
      ]),
    };
    (container.resolve as jest.Mock).mockImplementation((token: unknown) => {
      if (token === BrowserService) return {};
      if (token === DesktopService) return desktopService;
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    const originalTarget = {
      streamType: 'desktop' as const,
      chatSessionId: 'session-1',
      streamId: 'display-1',
      webrtcSessionId: 'webrtc-before-disconnect',
      displayId: 1,
    };
    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'click',
      target: originalTarget,
      x: 10,
      y: 20,
      clickType: 'left',
      coordinateSystem: 'display',
    });
    (dispatchMacWebRtcInput as jest.Mock).mockClear();

    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'type',
      target: { ...originalTarget, webrtcSessionId: 'webrtc-after-reconnect' },
      text: 'still typing',
    });
    expect(dispatchMacWebRtcInput).toHaveBeenCalledWith(
      {
        type: 'type',
        text: 'still typing',
        forceHid: true,
        globalSeatAuthorized: true,
      },
      undefined,
      { waitForResponse: true }
    );
  });

  it('authorizes desktop typing from a streaming mouseDown without a later click', async () => {
    setProcessPlatform('darwin');
    const desktopService = {
      getDisplays: jest.fn(async () => [
        { id: '1', bounds: { x: 0, y: 0, width: 1440, height: 900 } },
      ]),
    };
    (container.resolve as jest.Mock).mockImplementation((token: unknown) => {
      if (token === BrowserService) return {};
      if (token === DesktopService) return desktopService;
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    const target = {
      streamType: 'desktop' as const,
      chatSessionId: 'session-1',
      streamId: 'display-1',
      webrtcSessionId: 'webrtc-hold',
      displayId: 1,
    };
    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'mouseDown',
      target,
      x: 10,
      y: 20,
      clickType: 'left',
      coordinateSystem: 'display',
    });
    (dispatchMacWebRtcInput as jest.Mock).mockClear();
    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'type',
      target,
      text: 'after hold',
    });
    expect(dispatchMacWebRtcInput).toHaveBeenCalledWith(
      {
        type: 'type',
        text: 'after hold',
        forceHid: true,
        globalSeatAuthorized: true,
      },
      undefined,
      { waitForResponse: true }
    );
  });

  it('treats a menu-bar click as global desktop input without enumerating windows', async () => {
    setProcessPlatform('darwin');
    const desktopService = {
      getDisplays: jest.fn(async () => [
        { id: '1', bounds: { x: 0, y: 0, width: 1440, height: 900 } },
      ]),
      getWindows: jest.fn(async () => {
        throw new Error('full-desktop input must not enumerate windows');
      }),
    };
    (container.resolve as jest.Mock).mockImplementation((token: unknown) => {
      if (token === BrowserService) return {};
      if (token === DesktopService) return desktopService;
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    const target = {
      streamType: 'desktop' as const,
      chatSessionId: 'session-1',
      streamId: 'display-1',
      webrtcSessionId: 'webrtc-recapture',
      displayId: 1,
    };
    const click = {
      type: 'click' as const,
      target,
      x: 12,
      y: 7,
      clickType: 'left' as const,
      coordinateSystem: 'display' as const,
    };
    await dispatchWebRtcInput('agent-1', 'session-1', click);
    expect(desktopService.getWindows).not.toHaveBeenCalled();
    (dispatchMacWebRtcInput as jest.Mock).mockClear();

    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'type',
      target,
      text: 'follows desktop focus',
    });
    expect(dispatchMacWebRtcInput).toHaveBeenCalledWith(
      {
        type: 'type',
        text: 'follows desktop focus',
        forceHid: true,
        globalSeatAuthorized: true,
      },
      undefined,
      { waitForResponse: true }
    );
    expect(desktopService.getWindows).not.toHaveBeenCalled();
  });

  it('does not special-case the Aglit window for full-desktop seat input', async () => {
    setProcessPlatform('darwin');
    const desktopService = {
      getDisplays: jest.fn(async () => [
        { id: '1', bounds: { x: 0, y: 0, width: 1440, height: 900 } },
      ]),
      getWindows: jest.fn(async () => [
        {
          id: 99,
          title: 'Root agent chat',
          appId: 'ai.aglit.desktop',
          ownerName: 'Aglit AI',
          ownerProcessId: 9999,
          bounds: { x: 0, y: 0, width: 800, height: 600 },
          isFrontmost: true,
        },
      ]),
    };
    (container.resolve as jest.Mock).mockImplementation((token: unknown) => {
      if (token === BrowserService) return {};
      if (token === DesktopService) return desktopService;
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });
    const target = {
      streamType: 'desktop' as const,
      chatSessionId: 'session-1',
      streamId: 'display-1',
      webrtcSessionId: 'webrtc-chat-surface',
      displayId: 1,
    };

    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'click',
      target,
      x: 10,
      y: 20,
      clickType: 'left',
      coordinateSystem: 'display',
    });
    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'type',
      target,
      text: 'desktop-seat-text',
    });
    expect(
      (dispatchMacWebRtcInput as jest.Mock).mock.calls.filter(
        ([command]) => command.type === 'type'
      )
    ).toEqual([
      [
        {
          type: 'type',
          text: 'desktop-seat-text',
          forceHid: true,
          globalSeatAuthorized: true,
        },
        undefined,
        { waitForResponse: true },
      ],
    ]);
    expect(desktopService.getWindows).not.toHaveBeenCalled();
  });

  it('does not direct-dispatch critical macOS input from preflight callers', async () => {
    setProcessPlatform('darwin');

    const handled = await tryDispatchDirectDesktopWebRtcInput('session-1', {
      type: 'click',
      target: {
        ...defaultWebRtcTargetIdentity,
        streamType: 'desktop',
        displayId: 1,
      },
      x: 10,
      y: 20,
      clickType: 'left',
      coordinateSystem: 'display',
    });

    expect(handled).toBe(false);
    expect(dispatchMacWebRtcInput).not.toHaveBeenCalled();
  });

  it('does not direct-dispatch critical Windows input from preflight callers', async () => {
    setProcessPlatform('win32');

    const handled = await tryDispatchDirectDesktopWebRtcInput('session-1', {
      type: 'click',
      target: {
        ...defaultWebRtcTargetIdentity,
        streamType: 'desktop',
        displayId: 1,
      },
      x: 10,
      y: 20,
      clickType: 'left',
      coordinateSystem: 'display',
    });

    expect(handled).toBe(false);
    expect(dispatchWinWebRtcInput).not.toHaveBeenCalled();
  });

  it('keeps Windows desktop WebRTC pointer moves fire-and-forget on the direct worker path', async () => {
    setProcessPlatform('win32');
    const desktopService = {
      getDisplays: jest.fn(async () => [
        {
          id: '1',
          bounds: { x: 100, y: 50, width: 1440, height: 900 },
        },
      ]),
    };

    (container.resolve as jest.Mock).mockImplementation((token: unknown) => {
      if (token === BrowserService) {
        return {};
      }
      if (token === DesktopService) {
        return desktopService;
      }
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    const handled = await tryDispatchDirectDesktopWebRtcInput('session-1', {
      type: 'move',
      target: {
        ...defaultWebRtcTargetIdentity,
        streamType: 'desktop',
        displayId: 1,
      },
      x: 10,
      y: 20,
      coordinateSystem: 'display',
    });

    expect(handled).toBe(true);
    expect(dispatchWinWebRtcInput).toHaveBeenCalledWith(
      { type: 'move', x: 110, y: 70 },
      undefined,
      { waitForResponse: false }
    );
  });

  it('routes Windows desktop WebRTC clicks through the direct worker when allowed', async () => {
    setProcessPlatform('win32');
    const desktopService = {
      getDisplays: jest.fn(async () => [
        {
          id: '1',
          bounds: { x: 100, y: 50, width: 1440, height: 900 },
        },
      ]),
    };

    (container.resolve as jest.Mock).mockImplementation((token: unknown) => {
      if (token === BrowserService) {
        return {};
      }
      if (token === DesktopService) {
        return desktopService;
      }
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    const handled = await tryDispatchDirectDesktopWebRtcInput(
      'session-1',
      {
        type: 'click',
        target: {
          ...defaultWebRtcTargetIdentity,
          streamType: 'desktop',
          displayId: 1,
        },
        x: 10,
        y: 20,
        clickType: 'left',
        coordinateSystem: 'display',
      },
      { allowCriticalInput: true }
    );

    expect(handled).toBe(true);
    expect(dispatchWinWebRtcInput).toHaveBeenCalledWith(
      { type: 'click', x: 110, y: 70, clickType: 'left' },
      undefined,
      { waitForResponse: true }
    );
  });

  it('keeps macOS desktop WebRTC pointer moves on the direct worker path', async () => {
    setProcessPlatform('darwin');
    const browserService = {};
    const desktopService = {
      getDisplays: jest.fn(async () => [
        {
          id: '1',
          bounds: { x: 100, y: 50, width: 1440, height: 900 },
        },
      ]),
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

    const handled = await tryDispatchDirectDesktopWebRtcInput('session-1', {
      type: 'move',
      target: {
        ...defaultWebRtcTargetIdentity,
        streamType: 'desktop',
        displayId: 1,
      },
      x: 10,
      y: 20,
      coordinateSystem: 'display',
    });

    expect(handled).toBe(true);
    expect(dispatchMacWebRtcInput).toHaveBeenCalledWith(
      { type: 'move', x: 110, y: 70 },
      undefined,
      { waitForResponse: false }
    );
  });

  it('keeps macOS desktop WebRTC mouse drag updates fire-and-forget on the direct worker path', async () => {
    setProcessPlatform('darwin');
    const browserService = {};
    const desktopService = {
      getDisplays: jest.fn(async () => [
        {
          id: '1',
          bounds: { x: 100, y: 50, width: 1440, height: 900 },
        },
      ]),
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

    const handled = await tryDispatchDirectDesktopWebRtcInput(
      'session-1',
      {
        type: 'mouseDrag',
        target: {
          ...defaultWebRtcTargetIdentity,
          streamType: 'desktop',
          displayId: 1,
        },
        x: 10,
        y: 20,
        clickType: 'left',
        coordinateSystem: 'display',
      },
      { allowCriticalInput: true }
    );

    expect(handled).toBe(true);
    expect(dispatchMacWebRtcInput).toHaveBeenCalledWith(
      { type: 'mouseDrag', x: 110, y: 70, clickType: 'left' },
      undefined,
      { waitForResponse: false }
    );
  });

  it('dispatches macOS mouseDown and mouseUp with native helper ACKs', async () => {
    setProcessPlatform('darwin');
    const desktopService = {
      getDisplays: jest.fn(async () => [
        {
          id: '1',
          bounds: { x: 100, y: 50, width: 1440, height: 900 },
        },
      ]),
    };

    (container.resolve as jest.Mock).mockImplementation((token: unknown) => {
      if (token === BrowserService) {
        return {};
      }
      if (token === DesktopService) {
        return desktopService;
      }
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    const target = {
      ...defaultWebRtcTargetIdentity,
      streamType: 'desktop' as const,
      displayId: 1,
    };

    await expect(
      tryDispatchDirectDesktopWebRtcInput(
        'session-1',
        {
          type: 'mouseDown',
          target,
          x: 10,
          y: 20,
          clickType: 'left',
          coordinateSystem: 'display',
        },
        { allowCriticalInput: true }
      )
    ).resolves.toBe(true);
    await expect(
      tryDispatchDirectDesktopWebRtcInput(
        'session-1',
        {
          type: 'mouseUp',
          target,
          x: 40,
          y: 50,
          clickType: 'left',
          coordinateSystem: 'display',
        },
        { allowCriticalInput: true }
      )
    ).resolves.toBe(true);

    expect(dispatchMacWebRtcInput).toHaveBeenNthCalledWith(
      1,
      { type: 'mouseDown', x: 110, y: 70, clickType: 'left' },
      undefined,
      { waitForResponse: true }
    );
    expect(dispatchMacWebRtcInput).toHaveBeenNthCalledWith(
      2,
      { type: 'mouseUp', x: 140, y: 100, clickType: 'left' },
      undefined,
      { waitForResponse: true }
    );
  });

  it('turns leftover desktop mouseDrag samples after mouseUp into plain cursor moves', async () => {
    setProcessPlatform('darwin');
    const desktopService = {
      getDisplays: jest.fn(async () => [
        {
          id: '1',
          bounds: { x: 100, y: 50, width: 1440, height: 900 },
        },
      ]),
    };

    (container.resolve as jest.Mock).mockImplementation((token: unknown) => {
      if (token === BrowserService) {
        return {};
      }
      if (token === DesktopService) {
        return desktopService;
      }
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    const target = {
      ...defaultWebRtcTargetIdentity,
      streamType: 'desktop' as const,
      displayId: 1,
    };

    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'mouseDown',
      target,
      x: 10,
      y: 20,
      clickType: 'left',
      coordinateSystem: 'display',
    });
    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'mouseDrag',
      target,
      x: 24,
      y: 28,
      clickType: 'left',
      coordinateSystem: 'display',
    });
    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'mouseUp',
      target,
      x: 40,
      y: 50,
      clickType: 'left',
      coordinateSystem: 'display',
    });
    (dispatchMacWebRtcInput as jest.Mock).mockClear();

    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'mouseDrag',
      target,
      x: 80,
      y: 90,
      clickType: 'left',
      coordinateSystem: 'display',
    });

    expect(dispatchMacWebRtcInput).toHaveBeenCalledWith(
      { type: 'move', x: 180, y: 140 },
      undefined,
      { waitForResponse: false }
    );
  });

  it('releases a latched desktop mouse button when a hover move arrives without mouseUp', async () => {
    setProcessPlatform('darwin');
    const desktopService = {
      getDisplays: jest.fn(async () => [
        {
          id: '1',
          bounds: { x: 100, y: 50, width: 1440, height: 900 },
        },
      ]),
    };

    (container.resolve as jest.Mock).mockImplementation((token: unknown) => {
      if (token === BrowserService) {
        return {};
      }
      if (token === DesktopService) {
        return desktopService;
      }
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    const target = {
      ...defaultWebRtcTargetIdentity,
      streamType: 'desktop' as const,
      displayId: 1,
    };

    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'mouseDown',
      target,
      x: 10,
      y: 20,
      clickType: 'left',
      coordinateSystem: 'display',
    });
    (dispatchMacWebRtcInput as jest.Mock).mockClear();

    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'move',
      target,
      x: 80,
      y: 90,
      coordinateSystem: 'display',
    });

    expect(dispatchMacWebRtcInput).toHaveBeenNthCalledWith(
      1,
      { type: 'mouseUp', x: 110, y: 70, clickType: 'left' },
      undefined,
      { waitForResponse: true }
    );
    expect(dispatchMacWebRtcInput).toHaveBeenNthCalledWith(
      2,
      { type: 'move', x: 180, y: 140 },
      undefined,
      { waitForResponse: false }
    );
  });

  it('finishes a latched resize at the last drag point instead of the next click', async () => {
    setProcessPlatform('darwin');
    const desktopService = {
      getDisplays: jest.fn(async () => [
        {
          id: '1',
          bounds: { x: 100, y: 50, width: 1440, height: 900 },
        },
      ]),
    };

    (container.resolve as jest.Mock).mockImplementation((token: unknown) => {
      if (token === BrowserService) {
        return {};
      }
      if (token === DesktopService) {
        return desktopService;
      }
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    const target = {
      ...defaultWebRtcTargetIdentity,
      streamType: 'desktop' as const,
      displayId: 1,
    };

    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'mouseDown',
      target,
      x: 10,
      y: 20,
      clickType: 'left',
      coordinateSystem: 'display',
    });
    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'mouseDrag',
      target,
      x: 40,
      y: 50,
      clickType: 'left',
      coordinateSystem: 'display',
    });
    (dispatchMacWebRtcInput as jest.Mock).mockClear();

    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'click',
      target,
      x: 80,
      y: 90,
      clickType: 'left',
      coordinateSystem: 'display',
    });

    expect(dispatchMacWebRtcInput.mock.calls[0]).toEqual([
      { type: 'mouseUp', x: 140, y: 100, clickType: 'left' },
      undefined,
      { waitForResponse: true },
    ]);
    expect(dispatchMacWebRtcInput).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'click',
        x: 180,
        y: 140,
        clickType: 'left',
      })
    );
  });

  it('remaps a late mouseUp to the latched drag point instead of the next click', async () => {
    setProcessPlatform('darwin');
    const desktopService = {
      getDisplays: jest.fn(async () => [
        {
          id: '1',
          bounds: { x: 100, y: 50, width: 1440, height: 900 },
        },
      ]),
    };

    (container.resolve as jest.Mock).mockImplementation((token: unknown) => {
      if (token === BrowserService) {
        return {};
      }
      if (token === DesktopService) {
        return desktopService;
      }
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    const target = {
      ...defaultWebRtcTargetIdentity,
      streamType: 'desktop' as const,
      displayId: 1,
    };

    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'mouseDown',
      target,
      x: 10,
      y: 20,
      clickType: 'left',
      coordinateSystem: 'display',
    });
    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'mouseDrag',
      target,
      x: 40,
      y: 50,
      clickType: 'left',
      coordinateSystem: 'display',
    });
    (dispatchMacWebRtcInput as jest.Mock).mockClear();

    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'mouseUp',
      target,
      x: 80,
      y: 90,
      clickType: 'left',
      coordinateSystem: 'display',
    });

    expect(dispatchMacWebRtcInput).toHaveBeenCalledWith(
      { type: 'mouseUp', x: 140, y: 100, clickType: 'left' },
      undefined,
      { waitForResponse: true }
    );
    expect(dispatchMacWebRtcInput).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'mouseUp', x: 180, y: 140 })
    );

    (dispatchMacWebRtcInput as jest.Mock).mockClear();
    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'click',
      target,
      x: 80,
      y: 90,
      clickType: 'left',
      coordinateSystem: 'display',
    });

    expect(dispatchMacWebRtcInput).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'click',
        x: 180,
        y: 140,
        clickType: 'left',
      })
    );
    expect(dispatchMacWebRtcInput).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'mouseUp' })
    );
  });

  it('resolves macOS desktop WebRTC scroll origins before direct dispatch', async () => {
    setProcessPlatform('darwin');
    const browserService = {};
    const desktopService = {
      getDisplays: jest.fn(async () => [
        {
          id: '1',
          bounds: { x: 100, y: 50, width: 1440, height: 900 },
        },
      ]),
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

    const handled = await tryDispatchDirectDesktopWebRtcInput('session-1', {
      type: 'scroll',
      target: {
        ...defaultWebRtcTargetIdentity,
        streamType: 'desktop',
        displayId: 1,
      },
      x: 10,
      y: 20,
      deltaX: 0,
      deltaY: 180,
      coordinateSystem: 'display',
    });

    expect(handled).toBe(true);
    expect(dispatchMacWebRtcInput).toHaveBeenCalledWith(
      { type: 'scroll', deltaX: 0, deltaY: 180, x: 110, y: 70 },
      undefined,
      { waitForResponse: false }
    );
  });

  it('routes macOS desktop WebRTC gestures through the direct worker', async () => {
    setProcessPlatform('darwin');
    const browserService = {};
    const desktopService = {
      getDisplays: jest.fn(async () => [
        {
          id: '1',
          bounds: { x: 100, y: 50, width: 1440, height: 900 },
        },
      ]),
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

    const handled = await tryDispatchDirectDesktopWebRtcInput(
      'session-1',
      {
        type: 'gesture',
        target: {
          ...defaultWebRtcTargetIdentity,
          streamType: 'desktop',
          displayId: 1,
        },
        gestureType: 'show_desktop',
        x: 10,
        y: 20,
        coordinateSystem: 'display',
      },
      { allowCriticalInput: true }
    );

    expect(handled).toBe(true);
    expect(dispatchMacWebRtcInput).toHaveBeenCalledWith({
      type: 'gesture',
      gestureType: 'show_desktop',
      x: 110,
      y: 70,
    });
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
      const clientSentAtEpochMs = Date.now() - 25;
      await dispatchWebRtcInput('agent-1', 'session-1', {
        type: 'click',
        target: {
          ...defaultWebRtcTargetIdentity,
          streamType: 'browser',
          tabId: 42,
          windowId: 'window-1',
        },
        x: 120,
        y: 240,
        clickType: 'left',
        clientSentAtEpochMs,
        inputDebugId: 'click-latency-proof-1',
      } as any);

      const userActionsPath = path.join(tempRoot, 'sessions', 'session-1', 'user-actions.json');
      const persistenceDeadline = Date.now() + 5_000;
      while (!fs.existsSync(userActionsPath) && Date.now() < persistenceDeadline) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      const legacyUserActionsPath = path.join(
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
        clientSentAtEpochMs,
        inputDebugId: 'click-latency-proof-1',
        target: {
          ...defaultWebRtcTargetIdentity,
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
      expect(payload.actions[0].viewerToHostDispatchMs).toBeGreaterThanOrEqual(25);
      expect(fs.existsSync(legacyUserActionsPath)).toBe(false);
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
          ...defaultWebRtcTargetIdentity,
          streamType: 'browser',
          tabId: 42,
          windowId: 'window-1',
        },
        x: 10,
        y: 20,
      });

      await jest.advanceTimersByTimeAsync(2000);

      const userActionsPath = path.join(tempRoot, 'sessions', 'session-1', 'user-actions.json');
      expect(fs.existsSync(userActionsPath)).toBe(false);
    } finally {
      process.env.AGLIT_USER_DATA_PATH = priorUserDataPath;
      jest.useRealTimers();
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('does not persist hover-adjacent drag or scroll samples to disk', async () => {
    jest.useFakeTimers();
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-webrtc-user-actions-motion-'));
    const priorUserDataPath = process.env.AGLIT_USER_DATA_PATH;
    process.env.AGLIT_USER_DATA_PATH = tempRoot;
    setProcessPlatform('darwin');

    (container.resolve as jest.Mock).mockImplementation((token: unknown) => {
      if (token === BrowserService) {
        return {};
      }
      if (token === DesktopService) {
        return {
          getDisplays: jest.fn(async () => [
            { id: '1', bounds: { x: 0, y: 0, width: 1440, height: 900 } },
          ]),
        };
      }
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    try {
      await dispatchWebRtcInput('agent-1', 'session-1', {
        type: 'mouseDrag',
        target: {
          ...defaultWebRtcTargetIdentity,
          streamType: 'desktop',
          displayId: 1,
        },
        x: 10,
        y: 20,
        coordinateSystem: 'display',
      } as any);
      await dispatchWebRtcInput('agent-1', 'session-1', {
        type: 'scroll',
        target: {
          ...defaultWebRtcTargetIdentity,
          streamType: 'desktop',
          displayId: 1,
        },
        deltaX: 0,
        deltaY: 40,
        coordinateSystem: 'display',
      } as any);

      await jest.advanceTimersByTimeAsync(2000);

      const userActionsPath = path.join(tempRoot, 'sessions', 'session-1', 'user-actions.json');
      expect(fs.existsSync(userActionsPath)).toBe(false);
    } finally {
      process.env.AGLIT_USER_DATA_PATH = priorUserDataPath;
      jest.useRealTimers();
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('caps persisted user actions so input audit IO stays bounded over time', async () => {
    jest.useRealTimers();
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-webrtc-user-actions-cap-'));
    const priorUserDataPath = process.env.AGLIT_USER_DATA_PATH;
    process.env.AGLIT_USER_DATA_PATH = tempRoot;
    const sessionPath = path.join(tempRoot, 'sessions', 'session-1');
    const userActionsPath = path.join(sessionPath, 'user-actions.json');
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      userActionsPath,
      JSON.stringify({
        sessionId: 'session-1',
        agentId: 'agent-1',
        actions: Array.from({ length: 510 }, (_, index) => ({ type: 'key', index })),
      })
    );

    (container.resolve as jest.Mock).mockImplementation((token: unknown) => {
      if (token === BrowserService) {
        return {
          hasSession: jest.fn(() => true),
          clickAtCoordinates: jest.fn(async () => undefined),
        };
      }
      if (token === DesktopService) return {};
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    try {
      await dispatchWebRtcInput('agent-1', 'session-1', {
        type: 'click',
        target: {
          ...defaultWebRtcTargetIdentity,
          streamType: 'browser',
          tabId: 42,
          windowId: 'window-1',
        },
        x: 10,
        y: 20,
      });
      await new Promise(resolve => setTimeout(resolve, 1_800));

      const payload = JSON.parse(fs.readFileSync(userActionsPath, 'utf8'));
      expect(payload.actions).toHaveLength(500);
      expect(payload.actions[0]).toMatchObject({ type: 'key', index: 11 });
      expect(payload.actions.at(-1)).toMatchObject({ type: 'click' });
    } finally {
      process.env.AGLIT_USER_DATA_PATH = priorUserDataPath;
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
