const { ReadableStream } = require('node:stream/web');
const { MessageChannel, MessagePort } = require('node:worker_threads');
if (!(global as any).ReadableStream) global.ReadableStream = ReadableStream;
if (!(global as any).MessagePort) global.MessagePort = MessagePort;
if (!(global as any).MessageChannel) global.MessageChannel = MessageChannel;
require('reflect-metadata');

const { DesktopTypeTool } = require('./type');

describe('DesktopTypeTool background targeting', () => {
  it('uses process/window-scoped delivery even when the target is frontmost', async () => {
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
      type: jest.fn(),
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
    expect(desktopService.type).not.toHaveBeenCalled();
    expect(desktopService.typeToProcess).toHaveBeenCalledWith(4242, 'background-owned', {
      charDelayMs: 0,
      windowNumber: 77,
    });
    expect(result._meta).toMatchObject({
      appId: 'com.google.Chrome',
      windowId: 77,
      inputMode: 'background',
    });
  });
});
