/// <reference types="jest" />

import 'reflect-metadata';

jest.mock('../../../../../core/desktop/macos-webrtc-input-worker', () => ({
  dispatchMacWebRtcInput: jest.fn(async () => undefined),
  getMacWebRtcCursorSnapshot: jest.fn(async () => ({
    x: 123,
    y: 456,
    cursorShape: 'text',
  })),
}));

import {
  dispatchMacWebRtcInput,
  getMacWebRtcCursorSnapshot,
} from '../../../../../core/desktop/macos-webrtc-input-worker';
import { MacOSDesktopAutomation, terminateSwiftProcessGroup } from './MacOSDesktopAutomation';

const originalPlatform = process.platform;

const setProcessPlatform = (platform: NodeJS.Platform): void => {
  Object.defineProperty(process, 'platform', {
    value: platform,
    configurable: true,
  });
};

describe('MacOSDesktopAutomation native input helper routing', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setProcessPlatform('darwin');
  });

  afterAll(() => {
    setProcessPlatform(originalPlatform);
  });

  it('routes clicks through the native input helper', async () => {
    const automation = new MacOSDesktopAutomation();

    await automation.click(12.4, 33.6, 'left');

    expect(dispatchMacWebRtcInput).toHaveBeenCalledWith(
      { type: 'click', x: 12, y: 34, clickType: 'left', forceHid: true },
      undefined,
      undefined
    );
    expect(automation.getAutomationMethod()).toBe('macos_input_helper');
  });

  it('surfaces native typing failures instead of reporting false success', async () => {
    jest.mocked(dispatchMacWebRtcInput).mockRejectedValueOnce(new Error('input unavailable'));
    const automation = new MacOSDesktopAutomation();

    await expect(automation.type('hello')).rejects.toThrow('input unavailable');
  });

  it('routes process-scoped clicks through the native helper without global fallback', async () => {
    const automation = new MacOSDesktopAutomation();

    await expect(automation.clickInProcess(4242, 12.4, 33.6, 'double')).resolves.toEqual({
      success: true,
    });

    expect(dispatchMacWebRtcInput).toHaveBeenCalledWith(
      { type: 'click', pid: 4242, x: 12, y: 34, clickType: 'double' },
      undefined,
      undefined
    );
  });

  it('routes process-scoped typing, scrolling, and keys through the native helper', async () => {
    const automation = new MacOSDesktopAutomation();

    await expect(automation.typeToProcess(4242, 'hello')).resolves.toEqual({ success: true });
    await expect(automation.scrollInProcess(4242, 80, 'down')).resolves.toEqual({
      success: true,
    });
    await expect(automation.sendKeyToProcess(4242, 36, { command: true })).resolves.toEqual({
      success: true,
    });

    expect(dispatchMacWebRtcInput).toHaveBeenNthCalledWith(
      1,
      { type: 'type', pid: 4242, text: 'hello' },
      undefined,
      undefined
    );
    expect(dispatchMacWebRtcInput).toHaveBeenNthCalledWith(
      2,
      { type: 'scroll', pid: 4242, deltaX: 0, deltaY: -80 },
      undefined,
      undefined
    );
    expect(dispatchMacWebRtcInput).toHaveBeenNthCalledWith(
      3,
      { type: 'key', pid: 4242, keyCode: 36, modifiers: { command: true } },
      undefined,
      undefined
    );
  });

  it('falls back to the accessibility-backed click when HID injection is rejected', async () => {
    const mockedDispatch = jest.mocked(dispatchMacWebRtcInput);
    mockedDispatch.mockRejectedValueOnce(new Error('HID unavailable')).mockResolvedValue(undefined);
    const automation = new MacOSDesktopAutomation();

    await automation.click(12.4, 33.6, 'left');

    expect(mockedDispatch).toHaveBeenNthCalledWith(
      1,
      { type: 'click', x: 12, y: 34, clickType: 'left', forceHid: true },
      undefined,
      undefined
    );
    expect(mockedDispatch).toHaveBeenNthCalledWith(
      2,
      { type: 'click', x: 12, y: 34, clickType: 'left' },
      undefined,
      undefined
    );
  });

  it('routes live mouse drag updates fire-and-forget through the native input helper', async () => {
    const automation = new MacOSDesktopAutomation();

    await automation.mouseDrag(40.2, 55.7, 'left');

    expect(dispatchMacWebRtcInput).toHaveBeenCalledWith(
      { type: 'mouseDrag', x: 40, y: 56, clickType: 'left' },
      undefined,
      { waitForResponse: false }
    );
  });

  it('routes full drag actions through the native input helper', async () => {
    const automation = new MacOSDesktopAutomation();

    await automation.drag(10.1, 20.2, 80.8, 120.9);

    expect(dispatchMacWebRtcInput).toHaveBeenCalledWith(
      { type: 'drag', fromX: 10, fromY: 20, toX: 81, toY: 121 },
      undefined,
      undefined
    );
  });

  it('falls back to the existing Swift drag path if the native input helper fails', async () => {
    (dispatchMacWebRtcInput as jest.Mock).mockRejectedValueOnce(new Error('helper unavailable'));
    const automation = new MacOSDesktopAutomation();
    const runSwift = jest.spyOn(automation as any, 'runSwift').mockResolvedValue('OK');

    await automation.drag(10, 20, 80, 120);

    expect(runSwift).toHaveBeenCalled();
    expect(automation.getAutomationMethod()).toBe('applescript');
  });

  it('reads cursor metadata from the persistent helper without compiling Swift', async () => {
    const automation = new MacOSDesktopAutomation();
    const runSwift = jest.spyOn(automation as any, 'runSwift');

    await expect(automation.getCursorPosition()).resolves.toEqual({ x: 123, y: 456 });
    await expect(automation.getCursorShape()).resolves.toBe('text');

    expect(getMacWebRtcCursorSnapshot).toHaveBeenCalledTimes(2);
    expect(runSwift).not.toHaveBeenCalled();
  });

  it('resolves CoreGraphics windows by existing bounds without activating the app', async () => {
    const automation = new MacOSDesktopAutomation();
    jest.spyOn(automation, 'prewarm').mockResolvedValue(undefined);
    jest.spyOn(automation as any, 'resolveProcessName').mockResolvedValue('Google Chrome');
    const executeAppleScript = jest
      .spyOn(automation as any, 'executeAppleScript')
      .mockResolvedValue('true');

    await expect(
      automation.setWindowBounds(
        1565,
        'com.google.Chrome',
        { x: 112, y: 30, width: 430, height: 800 },
        {
          id: 1565,
          title: 'Aglit Workspace',
          appId: 'com.google.Chrome',
          ownerName: 'Google Chrome',
          bounds: { x: 112, y: 30, width: 1222, height: 813 },
          isFrontmost: false,
        }
      )
    ).resolves.toBe(true);

    const script = executeAppleScript.mock.calls[0]?.[0] as string;
    expect(script).toContain('set currentPosition to {112, 30}');
    expect(script).toContain('set currentSize to {1222, 813}');
    expect(script).toContain('if position of w is currentPosition and size of w is currentSize');
    expect(script).toContain(
      'set size of targetWindow to {item 3 of newBounds, item 4 of newBounds}'
    );
    expect(script).not.toContain('activate');
    expect(script).not.toContain('frontmost');
  });

  it('kills the full Swift compiler process group during fallback cleanup', () => {
    const kill = jest.spyOn(process, 'kill').mockImplementation(() => true);
    try {
      terminateSwiftProcessGroup(4242);
      expect(kill).toHaveBeenCalledWith(-4242, 'SIGKILL');
    } finally {
      kill.mockRestore();
    }
  });
});
import 'reflect-metadata';
