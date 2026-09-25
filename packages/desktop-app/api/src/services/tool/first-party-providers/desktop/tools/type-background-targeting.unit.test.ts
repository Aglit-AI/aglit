export {};

const { ReadableStream } = require('node:stream/web');
const { MessageChannel, MessagePort } = require('node:worker_threads');
if (!(global as any).ReadableStream) global.ReadableStream = ReadableStream;
if (!(global as any).MessagePort) global.MessagePort = MessagePort;
if (!(global as any).MessageChannel) global.MessageChannel = MessageChannel;
require('reflect-metadata');

const { DesktopTypeTool } = require('./type');

describe('DesktopTypeTool background targeting', () => {
  it('uses foreground events when the exact target is frontmost', async () => {
    const targetWindow = {
      id: 77,
      appId: 'com.google.Chrome',
      ownerName: 'Google Chrome',
      ownerProcessId: 4242,
      title: 'Example Domain',
      bounds: { x: 0, y: 0, width: 800, height: 600 },
      isFrontmost: true,
    };
    const desktopService = {
      getWindows: jest.fn().mockResolvedValue([targetWindow]),
      getWindowById: jest.fn().mockResolvedValue(targetWindow),
      getFrontmostWindow: jest.fn().mockResolvedValue(targetWindow),
      getPidByBundleId: jest.fn().mockResolvedValue(4242),
      getAutomationMethod: jest.fn().mockReturnValue('test'),
      typeToProcess: jest.fn().mockResolvedValue({ success: true }),
      type: jest.fn().mockResolvedValue(undefined),
      sendKeyAction: jest.fn().mockResolvedValue(undefined),
    };

    const result = await new DesktopTypeTool(desktopService).execute({
      appId: 'com.google.Chrome',
      windowId: '77',
      text: 'background-owned',
    });

    if (result.isError) {
      throw new Error(JSON.stringify(result, null, 2));
    }
    expect(result.isError).not.toBe(true);
    expect(desktopService.type).toHaveBeenCalledWith('background-owned', 0);
    expect(desktopService.typeToProcess).not.toHaveBeenCalled();
    expect(result._meta).toMatchObject({
      appId: 'com.google.Chrome',
      windowId: 77,
      inputMode: 'global_event',
    });
  });

  it('dispatches desktop return escapes as a real key after typing', async () => {
    const desktopService = {
      getCursorPosition: jest.fn().mockResolvedValue({ x: 10, y: 20 }),
      getDisplays: jest
        .fn()
        .mockResolvedValue([
          { id: '1', primary: true, bounds: { x: 0, y: 0, width: 800, height: 600 } },
        ]),
      getAutomationMethod: jest.fn().mockReturnValue('test'),
      type: jest.fn().mockResolvedValue(undefined),
      sendKeyAction: jest.fn().mockResolvedValue(undefined),
    };

    const result = await new DesktopTypeTool(desktopService).execute({
      appId: 'desktop',
      windowId: 1,
      text: 'hello\\r',
    });

    expect(result.isError).not.toBe(true);
    expect(desktopService.type).toHaveBeenCalledWith('hello', 0);
    expect(desktopService.sendKeyAction).toHaveBeenCalledWith({
      keys: ['Enter'],
      modifiers: { shift: false, control: false, option: false, command: false },
    });
  });

  it('dispatches return after verified browser address replacement', async () => {
    const targetWindow = {
      id: 77,
      appId: 'com.google.Chrome',
      ownerName: 'Google Chrome',
      ownerProcessId: 4242,
      title: 'New Tab',
      bounds: { x: 0, y: 0, width: 800, height: 600 },
      isFrontmost: true,
    };
    const desktopService = {
      getWindows: jest.fn().mockResolvedValue([targetWindow]),
      getWindowById: jest.fn().mockResolvedValue(targetWindow),
      getFrontmostWindow: jest.fn().mockResolvedValue(targetWindow),
      getPidByBundleId: jest.fn().mockResolvedValue(4242),
      getAutomationMethod: jest.fn().mockReturnValue('test'),
      replaceBrowserAddressInProcess: jest.fn().mockResolvedValue({ success: true }),
      sendKeyToProcess: jest.fn().mockResolvedValue({ success: true }),
      sendKeyAction: jest.fn().mockResolvedValue(undefined),
    };

    const result = await new DesktopTypeTool(desktopService).execute({
      appId: 'com.google.Chrome',
      windowId: '77',
      text: 'https://console.aglit.app/\r',
      replace_existing: true,
      focus_address_bar: true,
    });

    expect(result.isError).not.toBe(true);
    expect(desktopService.replaceBrowserAddressInProcess).toHaveBeenCalledWith(
      4242,
      'https://console.aglit.app/',
      { windowNumber: 77, pressEnter: false }
    );
    expect(desktopService.sendKeyToProcess).not.toHaveBeenCalled();
    expect(desktopService.sendKeyAction).toHaveBeenCalledWith({
      keys: ['Enter'],
      modifiers: { shift: false, control: false, option: false, command: false },
    });
  });
});
