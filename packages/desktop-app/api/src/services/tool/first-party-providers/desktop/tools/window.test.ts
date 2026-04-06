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

const { DesktopWindowTool } = require('./window');

const makeWindow = (overrides: Record<string, unknown>) => ({
  id: 1,
  title: 'Untitled',
  appId: 'example.exe',
  ownerName: 'Example',
  bounds: { x: 0, y: 0, width: 1000, height: 700 },
  isFrontmost: false,
  ...overrides,
});

describe('DesktopWindowTool app selection', () => {
  it('prefers appName match over frontmost fallback for view', async () => {
    const desktopService = {
      getWindows: jest.fn().mockResolvedValue([
        makeWindow({
          id: 10,
          appId: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          ownerName: 'Google Chrome',
          isFrontmost: true,
          zOrderIndex: 0,
        }),
        makeWindow({
          id: 77,
          appId: 'C:\\Windows\\System32\\notepad.exe',
          ownerName: 'Notepad',
          isFrontmost: false,
          zOrderIndex: 4,
        }),
      ]),
      listRunningApplications: jest.fn().mockResolvedValue([]),
    } as any;

    const tool = new DesktopWindowTool(desktopService);
    const viewExecute = jest.fn().mockResolvedValue({
      content: [{ type: 'text', text: 'ok' }],
      isError: false,
      _meta: {},
    });
    (tool as any).viewTool = { execute: viewExecute };

    await tool.execute({ action: 'view', appName: 'notepad' });

    const [forwardedArgs] = viewExecute.mock.calls[0];
    expect(forwardedArgs.appId).toContain('notepad');
    expect(forwardedArgs.windowId).toBe('77');
  });

  it('fails explicitly when appName does not match any application', async () => {
    const desktopService = {
      getWindows: jest.fn().mockResolvedValue([
        makeWindow({
          id: 20,
          appId: 'chrome.exe',
          ownerName: 'Google Chrome',
          isFrontmost: true,
          zOrderIndex: 0,
        }),
      ]),
      listRunningApplications: jest.fn().mockResolvedValue([]),
    } as any;

    const tool = new DesktopWindowTool(desktopService);
    const result = await tool.execute({ action: 'view', appName: 'notepad' });

    expect(result.isError).toBe(true);
    const text = Array.isArray(result.content) ? String(result.content[0]?.text || '') : '';
    expect(text).toContain('No application matched appName');
  });

  it('matches Windows app selectors like Google Chrome to chrome.exe', async () => {
    const desktopService = {
      getWindows: jest.fn().mockResolvedValue([
        makeWindow({
          id: 20,
          appId: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          ownerName: 'chrome',
          isFrontmost: true,
          zOrderIndex: 0,
        }),
      ]),
      listRunningApplications: jest.fn().mockResolvedValue([
        {
          name: 'chrome',
          appId: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          frontmost: true,
          hidden: false,
        },
      ]),
    } as any;

    const tool = new DesktopWindowTool(desktopService);
    const viewExecute = jest.fn().mockResolvedValue({
      content: [{ type: 'text', text: 'ok' }],
      isError: false,
      _meta: {},
    });
    (tool as any).viewTool = { execute: viewExecute };

    await tool.execute({ action: 'view', appName: 'Google Chrome' });

    const [forwardedArgs] = viewExecute.mock.calls[0];
    expect(forwardedArgs.appId).toContain('chrome.exe');
    expect(forwardedArgs.windowId).toBe('20');
  });

  it('matches generic product names to versioned app names like TurboTax 2025', async () => {
    const desktopService = {
      getWindows: jest.fn().mockResolvedValue([
        makeWindow({
          id: 11187,
          appId: 'com.intuit.turbotax.2025',
          ownerName: 'TurboTax 2025',
          title: 'Allen Wang 25',
          isFrontmost: false,
          zOrderIndex: 2,
        }),
      ]),
      listRunningApplications: jest.fn().mockResolvedValue([
        {
          name: 'TurboTax 2025',
          appId: 'com.intuit.turbotax.2025',
          frontmost: false,
          hidden: false,
        },
      ]),
    } as any;

    const tool = new DesktopWindowTool(desktopService);
    const result = await tool.execute({ action: 'resolve_app', appName: 'TurboTax' });

    expect(result.isError).toBe(false);
    expect(result._meta?.appId).toBe('com.intuit.turbotax.2025');
    expect(result._meta?.appName).toBe('TurboTax 2025');
    expect(result._meta?.windows).toEqual([
      expect.objectContaining({
        windowId: '11187',
        title: 'Allen Wang 25',
      }),
    ]);
  });

  it('uses frontmost fallback only when no app selector is provided', async () => {
    const desktopService = {
      getWindows: jest.fn().mockResolvedValue([
        makeWindow({
          id: 5,
          appId: 'chrome.exe',
          ownerName: 'Google Chrome',
          isFrontmost: true,
          zOrderIndex: 0,
        }),
        makeWindow({
          id: 8,
          appId: 'notepad.exe',
          ownerName: 'Notepad',
          isFrontmost: false,
          zOrderIndex: 1,
        }),
      ]),
      listRunningApplications: jest.fn().mockResolvedValue([]),
    } as any;

    const tool = new DesktopWindowTool(desktopService);
    const viewExecute = jest.fn().mockResolvedValue({
      content: [{ type: 'text', text: 'ok' }],
      isError: false,
      _meta: {},
    });
    (tool as any).viewTool = { execute: viewExecute };

    await tool.execute({ action: 'view' });

    const [forwardedArgs] = viewExecute.mock.calls[0];
    expect(forwardedArgs.appId).toBe('chrome.exe');
    expect(forwardedArgs.windowId).toBe('5');
  });

  it('skips Aglit window during frontmost fallback on Windows-style appId paths', async () => {
    const desktopService = {
      getWindows: jest.fn().mockResolvedValue([
        makeWindow({
          id: 3,
          appId: 'C:\\Users\\Allen\\AppData\\Local\\Programs\\Aglit AI\\Aglit AI.exe',
          ownerName: 'Aglit AI',
          title: 'Aglit AI',
          isFrontmost: true,
          zOrderIndex: 0,
        }),
        makeWindow({
          id: 9,
          appId: 'C:\\Windows\\System32\\notepad.exe',
          ownerName: 'Notepad',
          title: 'deploy-log.txt - Notepad',
          isFrontmost: false,
          zOrderIndex: 1,
        }),
      ]),
      listRunningApplications: jest.fn().mockResolvedValue([]),
    } as any;

    const tool = new DesktopWindowTool(desktopService);
    const viewExecute = jest.fn().mockResolvedValue({
      content: [{ type: 'text', text: 'ok' }],
      isError: false,
      _meta: {},
    });
    (tool as any).viewTool = { execute: viewExecute };

    await tool.execute({ action: 'view' });

    const [forwardedArgs] = viewExecute.mock.calls[0];
    expect(forwardedArgs.appId).toContain('notepad.exe');
    expect(forwardedArgs.windowId).toBe('9');
  });
});
