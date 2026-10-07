/// <reference types="jest" />

const { DesktopKeyTool } = require('./key');

describe('DesktopKeyTool background chords', () => {
  it('delivers an explicit desktop Escape to OS focus without resolving an app or process', async () => {
    const service = {
      sendKeyAction: jest.fn().mockResolvedValue(undefined),
      getAutomationMethod: jest.fn().mockReturnValue('macos_input_helper'),
      getWindowById: jest.fn(), getWindows: jest.fn(), getFrontmostWindow: jest.fn(),
      sendKeyToProcess: jest.fn(),
    };
    const tool = new DesktopKeyTool(service);
    const result = await tool.execute({ appId: 'desktop', key: 'ESC' }, { agentId: 'agent', sessionId: 'session' });
    expect(result.isError).toBe(false);
    expect(service.sendKeyAction).toHaveBeenCalledWith(expect.objectContaining({ keys: ['esc'], action: 'press' }));
    expect(service.getWindows).not.toHaveBeenCalled();
    expect(service.getWindowById).not.toHaveBeenCalled();
    expect(service.getFrontmostWindow).not.toHaveBeenCalled();
    expect(service.sendKeyToProcess).not.toHaveBeenCalled();
  });

  it('allows explicit desktop keys in the public schema while rejecting untargeted app keys and unknown inputs', () => {
    const fs = require('fs');
    const path = require('path');
    const yaml = require('yaml');
    const Ajv = require('ajv');
    const schema = yaml.parse(fs.readFileSync(path.join(__dirname, '../../../../../../../../types/schema/tool-schemas/desktop/key.yaml'), 'utf8')).$defs.P1DesktopKeyInput;
    const validate = new Ajv({ strict: false }).compile(schema);
    expect(validate({ action: 'key', appId: 'desktop', key: 'ESC' })).toBe(true);
    expect(validate({ action: 'key', windowId: 132, key: 'ESC' })).toBe(true);
    expect(validate({ action: 'key', appId: 'com.google.Chrome', key: 'ESC' })).toBe(false);
    expect(validate({ action: 'key', key: 'ESC' })).toBe(false);
    expect(validate({ action: 'key', appId: 'desktop', key: 'ESC', unknown: true })).toBe(false);
  });

  it('separates modifier keys from the process-scoped key press', async () => {
    const desktopService = {
      getWindowById: jest.fn().mockResolvedValue({
        id: 1305,
        title: 'Untitled 2',
        appId: 'com.apple.TextEdit',
        ownerName: 'TextEdit',
        ownerProcessId: 4804,
        bounds: { x: 120, y: 120, width: 600, height: 400 },
      }),
      sendKeyToProcess: jest.fn().mockResolvedValue({ success: true }),
      sendKeyAction: jest.fn().mockResolvedValue(undefined),
      getFrontmostWindow: jest.fn().mockResolvedValue({
        id: 2000,
        appId: 'com.apple.Terminal',
        ownerName: 'Terminal',
        ownerProcessId: 5000,
      }),
      getAutomationMethod: jest.fn().mockReturnValue('macos_input_helper'),
    };
    const tool = new DesktopKeyTool(desktopService);
    tool.getAppNameFromBundleId = jest.fn().mockResolvedValue('TextEdit');
    tool.captureAppFrameAfterAction = jest.fn().mockResolvedValue(undefined);

    const result = await tool.execute(
      {
        action: 'key',
        appId: 'com.apple.TextEdit',
        windowId: '1305',
        keys: ['CMD', 'Z'],
        __userInitiated: true,
      },
      { agentId: 'agent', sessionId: 'session' }
    );

    expect(result.isError).toBe(false);
    expect(desktopService.sendKeyToProcess).toHaveBeenCalledWith(4804, 6, {
      command: true,
      windowNumber: 1305,
    });
    expect(desktopService.sendKeyAction).not.toHaveBeenCalled();
  });

  it('uses current OS keyboard focus when the target window is already frontmost', async () => {
    const desktopService = {
      getWindowById: jest.fn().mockResolvedValue({
        id: 1010,
        title: 'Aglit Workspace',
        appId: 'com.google.Chrome',
        ownerName: 'Google Chrome',
        ownerProcessId: 4804,
        isFrontmost: true,
        bounds: { x: 100, y: 100, width: 900, height: 700 },
      }),
      sendKeyToProcess: jest.fn().mockResolvedValue({ success: true }),
      sendKeyAction: jest.fn().mockResolvedValue(undefined),
      getFrontmostWindow: jest.fn().mockResolvedValue({
        id: 1010,
        appId: 'com.google.Chrome',
        ownerName: 'Google Chrome',
        ownerProcessId: 4804,
      }),
      getAutomationMethod: jest.fn().mockReturnValue('macos_input_helper'),
    };
    const tool = new DesktopKeyTool(desktopService);
    tool.getAppNameFromBundleId = jest.fn().mockResolvedValue('Google Chrome');
    tool.captureAppFrameAfterAction = jest.fn().mockResolvedValue(undefined);

    const result = await tool.execute(
      {
        action: 'key',
        appId: 'com.google.Chrome',
        windowId: '1010',
        keys: ['COMMAND', 'V'],
        __userInitiated: true,
      },
      { agentId: 'agent', sessionId: 'session' }
    );

    expect(result.isError).toBe(false);
    expect(desktopService.sendKeyAction).toHaveBeenCalledWith({
      keys: ['v'],
      action: 'press',
      holdMs: undefined,
      modifiers: { command: true },
    });
    expect(desktopService.sendKeyToProcess).not.toHaveBeenCalled();
  });

  it('selects the visible app window when windowId is omitted', async () => {
    const visibleWindow = {
      id: 2078,
      title: 'Aglit AI (Dev) - Home',
      appId: 'ai.aglit-dev.desktop',
      ownerName: 'Aglit AI (Dev)',
      ownerProcessId: 4804,
      isFrontmost: true,
      bounds: { x: 100, y: 100, width: 900, height: 700 },
    };
    const desktopService = {
      getWindows: jest.fn().mockResolvedValue([visibleWindow]),
      getWindowById: jest.fn().mockResolvedValue(visibleWindow),
      sendKeyToProcess: jest.fn().mockResolvedValue({ success: true }),
      sendKeyAction: jest.fn().mockResolvedValue(undefined),
      getFrontmostWindow: jest.fn().mockResolvedValue(visibleWindow),
      getAutomationMethod: jest.fn().mockReturnValue('macos_input_helper'),
    };
    const tool = new DesktopKeyTool(desktopService);
    tool.getAppNameFromBundleId = jest.fn().mockResolvedValue('Aglit AI (Dev)');
    tool.captureAppFrameAfterAction = jest.fn().mockResolvedValue(undefined);

    const result = await tool.execute(
      {
        action: 'key',
        appId: 'ai.aglit-dev.desktop',
        key: 'escape',
      },
      { agentId: 'agent', sessionId: 'session' }
    );

    expect(result.isError).toBe(false);
    expect(desktopService.getWindowById).toHaveBeenCalledWith(2078, 'ai.aglit-dev.desktop');
    expect(desktopService.sendKeyAction).toHaveBeenCalled();
  });
});
