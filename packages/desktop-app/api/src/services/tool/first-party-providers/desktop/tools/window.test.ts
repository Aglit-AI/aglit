const { ReadableStream: NodeReadableStream } = require('node:stream/web');
const {
  MessageChannel: NodeMessageChannel,
  MessagePort: NodeMessagePort,
} = require('node:worker_threads');

if (!(global as any).ReadableStream) {
  (global as any).ReadableStream = NodeReadableStream;
}
if (!(global as any).MessagePort) {
  (global as any).MessagePort = NodeMessagePort;
}
if (!(global as any).MessageChannel) {
  (global as any).MessageChannel = NodeMessageChannel;
}

jest.mock('./stop-recording', () => ({
  StopRecordingTool: class {
    execute = jest.fn();
  },
}));
jest.mock('./start-recording', () => ({
  StartRecordingTool: class {
    execute = jest.fn();
  },
}));
jest.mock('./view-application', () => ({
  DesktopViewTool: class {
    execute = jest.fn();
  },
}));
jest.mock('./set-window-bounds', () => ({
  DesktopSetBoundsTool: class {
    execute = jest.fn();
  },
}));
jest.mock('./close', () => ({
  DesktopCloseTool: class {
    execute = jest.fn();
  },
}));
jest.mock('./get-menu-structure', () => ({
  DesktopMenuStructureTool: class {
    execute = jest.fn();
  },
}));
jest.mock('./select-menu-item', () => ({
  DesktopSelectMenuItemTool: class {
    execute = jest.fn();
  },
}));
jest.mock('./get-displays', () => ({
  GetDisplaysTool: class {
    execute = jest.fn();
  },
}));
jest.mock('./get-accessibility-tree', () => ({
  DesktopAccessibilityTreeTool: class {
    execute = jest.fn();
  },
}));
jest.mock('./click', () => ({
  DesktopClickTool: class {
    execute = jest.fn();
  },
}));
jest.mock('./key', () => ({
  DesktopKeyTool: class {
    execute = jest.fn();
  },
}));
jest.mock('./type', () => ({
  DesktopTypeTool: class {
    execute = jest.fn();
  },
}));
jest.mock('./scroll', () => ({
  DesktopScrollTool: class {
    execute = jest.fn();
  },
}));
jest.mock('./drag', () => ({
  DragTool: class {
    execute = jest.fn();
  },
}));
jest.mock('./move-cursor', () => ({
  MoveCursorTool: class {
    execute = jest.fn();
  },
}));
jest.mock('./get-cursor-position', () => ({
  GetCursorPositionTool: class {
    execute = jest.fn();
  },
}));
jest.mock('./open-application', () => ({
  DesktopOpenApplicationTool: class {
    execute = jest.fn();
  },
}));
jest.mock('./focus-window', () => ({
  DesktopFocusWindowTool: class {
    execute = jest.fn();
  },
}));
jest.mock('./list-open-applications', () => ({
  ListOpenApplicationsTool: class {
    execute = jest.fn();
  },
}));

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

  it('does not match Windows executables by the generic exe extension token', async () => {
    const desktopService = {
      getWindows: jest.fn().mockResolvedValue([
        makeWindow({
          id: 5,
          appId: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          ownerName: 'Google Chrome',
          title: 'Google - Google Chrome',
          isFrontmost: true,
        }),
      ]),
      listRunningApplications: jest.fn().mockResolvedValue([
        {
          name: 'chrome',
          appId: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          frontmost: true,
          hidden: false,
        },
        {
          name: 'cmd',
          appId: 'C:\\Windows\\System32\\cmd.exe',
          frontmost: false,
          hidden: false,
        },
      ]),
    } as any;

    const tool = new DesktopWindowTool(desktopService);
    const result = await tool.execute({ action: 'resolve_app', appName: 'cmd.exe' });

    expect(result.isError).toBe(false);
    expect(result._meta?.appId).toBe('C:\\Windows\\System32\\cmd.exe');
    expect(result._meta?.appName).toBe('cmd');
    expect(result._meta?.windows).toEqual([]);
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

  it('allows click to target a windowId without an explicit appId', async () => {
    const desktopService = {
      getWindowById: jest.fn().mockResolvedValue(
        makeWindow({
          id: 15,
          appId: 'com.meridian.desktop',
          ownerName: 'Meridian',
          title: 'Meridian Workbook',
        })
      ),
      getWindows: jest.fn().mockResolvedValue([]),
      listRunningApplications: jest.fn().mockResolvedValue([]),
    } as any;

    const tool = new DesktopWindowTool(desktopService);
    const clickExecute = jest.fn().mockResolvedValue({
      content: [{ type: 'text', text: 'clicked' }],
      isError: false,
      _meta: {},
    });
    (tool as any).clickTool = { execute: clickExecute };

    expect(() =>
      tool.validateArgs({ action: 'click', windowId: '15', x: 100, y: 200 })
    ).not.toThrow();

    await tool.execute({ action: 'click', windowId: '15', x: 100, y: 200 });

    expect(desktopService.getWindowById).toHaveBeenCalledWith(15);
    const [forwardedArgs] = clickExecute.mock.calls[0];
    expect(forwardedArgs.appId).toBe('com.meridian.desktop');
    expect(forwardedArgs.windowId).toBe('15');
    expect(forwardedArgs.x).toBe(100);
    expect(forwardedArgs.y).toBe(200);
  });

  it('routes explicit global clicks without resolving a system dialog window', async () => {
    const service = { getWindowById: jest.fn(), getWindows: jest.fn() } as any;
    const tool = new DesktopWindowTool(service);
    const execute = jest.fn().mockResolvedValue({ content: [], isError: false });
    (tool as any).clickTool = { execute };
    const args = { action: 'click', appId: 'desktop', coordinateSystem: 'screen', x: 20, y: 30 };
    expect(() => tool.validateArgs(args)).not.toThrow();
    await tool.execute(args);
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ appId: 'desktop', x: 20, y: 30 }), undefined);
    expect(service.getWindowById).not.toHaveBeenCalled();
    expect(service.getWindows).not.toHaveBeenCalled();
    expect(() => tool.validateArgs({ ...args, coordinateSystem: 'window' })).toThrow();
  });

  it('routes explicit desktop Escape without resolving an app window', async () => {
    const service = { getWindowById: jest.fn(), getWindows: jest.fn() } as any;
    const tool = new DesktopWindowTool(service);
    const execute = jest.fn().mockResolvedValue({ content: [], isError: false });
    (tool as any).keyTool = { execute };
    const args = { action: 'key', appId: 'desktop', key: 'ESC' };
    expect(() => tool.validateArgs(args)).not.toThrow();
    await tool.execute(args);
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ appId: 'desktop', key: 'ESC' }), undefined);
    expect(service.getWindowById).not.toHaveBeenCalled();
    expect(service.getWindows).not.toHaveBeenCalled();
    expect(() => tool.validateArgs({ ...args, appId: 'com.google.Chrome' })).toThrow('windowId is required');
  });

  it('keeps rejecting input actions without appId or windowId', () => {
    const tool = new DesktopWindowTool({} as any);

    expect(() => tool.validateArgs({ action: 'click', x: 100, y: 200 })).toThrow(
      'appId is required unless windowId identifies the target window'
    );
  });

  it('allows move_cursor to default to the desktop when no app target is provided', () => {
    const tool = new DesktopWindowTool({} as any);

    expect(() => tool.validateArgs({ action: 'move_cursor', x: 100, y: 200 })).not.toThrow();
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
