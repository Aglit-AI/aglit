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
  return actual;
});

jest.mock('./macos-webrtc-input-worker', () => ({
  dispatchMacWebRtcInput: jest.fn(async () => undefined),
}));

const { container } = require('tsyringe');
const { dispatchMacWebRtcInput } = require('./macos-webrtc-input-worker');
const { dispatchWebRtcInput } =
  require('./remote-desktop-webrtc-input-dispatch') as typeof import('./remote-desktop-webrtc-input-dispatch');

describe('remote desktop isolated app input', () => {
  const originalPlatform = process.platform;

  beforeAll(() => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
  });

  afterAll(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
  });

  it('posts app clicks to the target pid without focusing the app', async () => {
    const desktopService = {
      getWindowById: jest.fn(async () => ({
        bounds: { x: 100, y: 200, width: 800, height: 600 },
        ownerProcessId: 4321,
      })),
      focusWindow: jest.fn(async () => undefined),
    };
    container.resolve.mockReturnValue(desktopService);

    await dispatchWebRtcInput('agent-1', 'session-1', {
      type: 'click',
      target: {
        streamType: 'app',
        chatSessionId: 'session-1',
        streamId: 'app-stream-1',
        webrtcSessionId: 'webrtc-1',
        appId: 'com.apple.TextEdit',
        windowId: '123',
      },
      x: 25,
      y: 40,
      coordinateSystem: 'window',
    });

    expect(desktopService.focusWindow).not.toHaveBeenCalled();
    expect(dispatchMacWebRtcInput).toHaveBeenCalledWith({
      type: 'click',
      x: 125,
      y: 240,
      clickType: 'left',
      pid: 4321,
    });
  });
});
