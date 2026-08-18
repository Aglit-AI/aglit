import 'reflect-metadata';

import { DesktopFocusWindowTool } from './focus-window';

describe('DesktopFocusWindowTool visible target confirmation', () => {
  it('accepts a same-title frontmost window when macOS reports a sibling CG id', async () => {
    const targetWindow = {
      id: 2165,
      title: 'Aglit AI (Dev) - Home',
      appId: 'ai.aglit-dev.desktop',
      ownerName: 'Aglit AI (Dev)',
      ownerProcessId: 4242,
      bounds: { x: 270, y: 44, width: 900, height: 700 },
    };
    const desktopService = {
      checkPlatformSupported: jest.fn(),
      getWindows: jest.fn().mockResolvedValue([targetWindow]),
      focusWindow: jest.fn().mockResolvedValue(true),
      getFrontmostWindow: jest.fn().mockResolvedValue({
        ...targetWindow,
        id: 2159,
      }),
    };
    const tool = new DesktopFocusWindowTool(desktopService as never);
    (tool as any).captureAppFrameAfterAction = jest.fn().mockResolvedValue(undefined);

    const result = await tool.execute({
      action: 'focus',
      appId: 'ai.aglit-dev.desktop',
      windowTitle: 'Aglit AI (Dev) - Home',
      x_aglit_ai_tool_reason: 'Focus visible dev window',
    });

    expect(result.isError).toBe(false);
    expect(desktopService.focusWindow).toHaveBeenCalledWith(
      'ai.aglit-dev.desktop',
      2165,
      'Aglit AI (Dev)',
      4242
    );
  });
});
