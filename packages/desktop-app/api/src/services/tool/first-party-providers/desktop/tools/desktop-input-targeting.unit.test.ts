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
require('reflect-metadata');

const { DesktopClickTool } = require('./click');
const { DesktopInputTool } = require('./input');
const { DesktopKeyTool } = require('./key');
const { DesktopTypeTool } = require('./type');

describe('desktop input target ownership', () => {
  const desktopService = {} as any;

  it('rejects app clicks without an explicit window', () => {
    const tool = new DesktopClickTool(desktopService);
    expect(() =>
      tool.validateArgs({ appId: 'com.example.first', x: 10, y: 20 })
    ).toThrow('windowId is required for targeted app clicks');
  });

  it('rejects app typing without an explicit window', () => {
    const tool = new DesktopTypeTool(desktopService);
    expect(() => tool.validateArgs({ appId: 'com.example.second', text: 'owned' })).toThrow(
      'windowId is required for targeted app typing'
    );
  });

  it('rejects app key input without an explicit window', () => {
    const tool = new DesktopKeyTool(desktopService);
    expect(() => tool.validateArgs({ appId: 'com.example.second', key: 'enter' })).toThrow(
      'windowId is required for targeted app key input'
    );
  });

  it('rejects ambiguous consolidated input before delegation', () => {
    const tool = new DesktopInputTool(desktopService);
    expect(() =>
      tool.validateArgs({ action: 'click', appId: 'com.example.first', x: 10, y: 20 })
    ).toThrow('windowId is required for targeted app input');
  });

  it('retains explicit raw-desktop input and read-only cursor lookup', () => {
    const tool = new DesktopInputTool(desktopService);
    expect(() => tool.validateArgs({ action: 'click', appId: 'desktop', x: 10, y: 20 })).not.toThrow();
    expect(() => tool.validateArgs({ action: 'get_cursor_position' })).not.toThrow();
  });
});
