/// <reference types="jest" />

import { LinuxDesktopAutomation } from './linux/LinuxDesktopAutomation';
import { WindowsDesktopAutomation } from './windows/WindowsDesktopAutomation';

describe('desktop automation drag stepping', () => {
  it('moves Linux robot drags through intermediate positions while held', async () => {
    const automation = new LinuxDesktopAutomation();
    const robot = {
      moveMouse: jest.fn(),
      mouseToggle: jest.fn(),
    };
    jest.spyOn(automation as any, 'tryGetRobot').mockResolvedValue(robot);

    await automation.drag(10.2, 20.7, 34.8, 44.1);

    expect(robot.mouseToggle).toHaveBeenNthCalledWith(1, 'down', 'left');
    expect(robot.mouseToggle).toHaveBeenNthCalledWith(2, 'up', 'left');
    expect(robot.moveMouse).toHaveBeenCalledTimes(13);
    expect(robot.moveMouse).toHaveBeenNthCalledWith(1, 10, 21);
    expect(robot.moveMouse).toHaveBeenNthCalledWith(13, 35, 44);
  });

  it('moves Windows robot drags through intermediate positions while held', async () => {
    const automation = new WindowsDesktopAutomation();
    const robot = {
      moveMouse: jest.fn(),
      mouseToggle: jest.fn(),
    };
    jest.spyOn(automation as any, 'tryGetRobot').mockResolvedValue(robot);

    await automation.drag(10.2, 20.7, 34.8, 44.1);

    expect(robot.mouseToggle).toHaveBeenNthCalledWith(1, 'down', 'left');
    expect(robot.mouseToggle).toHaveBeenNthCalledWith(2, 'up', 'left');
    expect(robot.moveMouse).toHaveBeenCalledTimes(13);
    expect(robot.moveMouse).toHaveBeenNthCalledWith(1, 10, 21);
    expect(robot.moveMouse).toHaveBeenNthCalledWith(13, 35, 44);
  });

  it('uses stepped User32 cursor moves for Windows fallback drags', async () => {
    const automation = new WindowsDesktopAutomation();
    const scripts: string[] = [];
    jest.spyOn(automation as any, 'tryGetRobot').mockResolvedValue(null);
    jest.spyOn(automation as any, 'runPowerShellUser32Script').mockImplementation(async script => {
      scripts.push(String(script));
      return true;
    });
    jest.spyOn(automation as any, 'requirePowerShellSuccess').mockImplementation(async promise => {
      await promise;
    });

    await automation.drag(10.2, 20.7, 34.8, 44.1);

    expect(scripts).toHaveLength(1);
    expect(scripts[0]).toContain('mouse_event([uint32]0x0002');
    expect(scripts[0]).toContain('mouse_event([uint32]0x0004');
    expect(scripts[0].match(/SetCursorPos/g)).toHaveLength(13);
    expect(scripts[0]).toContain('[Int32]35, [Int32]44');
  });
});
