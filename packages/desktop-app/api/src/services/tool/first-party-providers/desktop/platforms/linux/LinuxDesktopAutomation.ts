import { IDesktopAutomation } from '../IDesktopAutomation';
import {
  DesktopWindow,
  DisplayInfo,
  ClickType,
  MenuSelectionRequest,
  MenuStructureRequest,
  MenuItemNode,
} from '../../types';
import { getOpenWindows } from 'active-win';

/**
 * Linux-specific desktop automation implementation
 * Uses RobotJS as primary method (works on X11)
 *
 * Note: RobotJS requires node-gyp and build tools on Linux
 * Install: npm install --save-optional @hurdlegroup/robotjs
 *
 * For Wayland: RobotJS may not work, would need ydotool
 * Alternative: Could shell out to xdotool (X11) or ydotool (Wayland)
 */
export class LinuxDesktopAutomation implements IDesktopAutomation {
  private robot: any = null;
  private robotAvailable: boolean | null = null;

  /**
   * Lazy-load RobotJS only on Linux
   * This prevents loading native modules on other platforms
   */
  private async getRobot(): Promise<any> {
    if (this.robot !== null) {
      return this.robot;
    }

    if (this.robotAvailable === false) {
      throw new Error(
        'RobotJS is not available. Install with: npm install --save-optional @hurdlegroup/robotjs\n' +
          'On Linux, you may also need: sudo apt-get install libxtst-dev libpng++-dev (Ubuntu/Debian)'
      );
    }

    try {
      // Dynamic import to avoid loading on other platforms
      this.robot = require('@hurdlegroup/robotjs');
      this.robotAvailable = true;
      console.log('✅ [LinuxAutomation] RobotJS loaded successfully');
      return this.robot;
    } catch (error) {
      this.robotAvailable = false;
      console.error('❌ [LinuxAutomation] Failed to load RobotJS:', error);
      throw new Error(
        'RobotJS is not installed or failed to load. ' +
          'Install with: npm install --save-optional @hurdlegroup/robotjs\n' +
          'On Linux, install build dependencies:\n' +
          '  Ubuntu/Debian: sudo apt-get install libxtst-dev libpng++-dev\n' +
          '  Fedora: sudo dnf install libXtst-devel libpng-devel\n' +
          'See: https://github.com/hurdlegroup/robotjs#building'
      );
    }
  }

  async click(x: number, y: number, clickType: ClickType): Promise<void> {
    const robot = await this.getRobot();

    // Move mouse to position first
    robot.moveMouse(x, y);

    // Small delay to ensure mouse movement completes
    await new Promise(resolve => setTimeout(resolve, 10));

    switch (clickType) {
      case 'right':
        robot.mouseClick('right');
        break;
      case 'double':
        robot.mouseClick('left', true); // double click
        break;
      case 'left':
      default:
        robot.mouseClick('left');
        break;
    }
  }

  async type(text: string, delay: number = 0): Promise<void> {
    const robot = await this.getRobot();

    if (delay > 0) {
      // Type character by character with delay
      for (const char of text) {
        robot.typeString(char);
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    } else {
      // Type all at once
      robot.typeString(text);
    }
  }

  async moveCursor(x: number, y: number): Promise<void> {
    const robot = await this.getRobot();
    robot.moveMouse(x, y);
  }

  async scroll(amount: number, direction: 'up' | 'down' | 'left' | 'right'): Promise<void> {
    const robot = await this.getRobot();

    // RobotJS scrollMouse takes (x, y) where positive y is down
    const vertical = direction === 'up' || direction === 'down';
    const sign = direction === 'up' || direction === 'left' ? -1 : 1;
    const scrollAmount = Math.abs(amount) * sign;

    if (vertical) {
      robot.scrollMouse(0, scrollAmount);
    } else {
      robot.scrollMouse(scrollAmount, 0);
    }
  }

  async drag(fromX: number, fromY: number, toX: number, toY: number): Promise<void> {
    const robot = await this.getRobot();

    // Move to start position
    robot.moveMouse(fromX, fromY);
    await new Promise(resolve => setTimeout(resolve, 10));

    // Press mouse button
    robot.mouseToggle('down', 'left');
    await new Promise(resolve => setTimeout(resolve, 50));

    // Drag to end position
    robot.dragMouse(toX, toY);
    await new Promise(resolve => setTimeout(resolve, 50));

    // Release mouse button
    robot.mouseToggle('up', 'left');
  }

  async getWindows(appIdentifier?: string): Promise<DesktopWindow[]> {
    try {
      const windows = await getOpenWindows();
      const normalizedIdentifier = appIdentifier ? appIdentifier.toLowerCase() : null;

      return windows
        .map((win, index): DesktopWindow => {
          const ownerBundleId = (win.owner as any)?.bundleId ?? '';
          const ownerPath = (win.owner as any)?.path ?? '';
          return {
            id: win.id,
            title: win.title,
            bundleId: ownerBundleId || '',
            ownerName: win.owner.name,
            ownerPath: ownerPath,
            ownerProcessId: win.owner.processId,
            bounds: win.bounds,
            isFrontmost: index === 0,
            memoryUsage: win.memoryUsage,
            platform: (win as any)?.platform,
          };
        })
        .filter(window => {
          if (!normalizedIdentifier) {
            return true;
          }
          // Match against process name or WM_CLASS
          const ownerName = (window.ownerName || '').toLowerCase();
          const ownerPath = (window.ownerPath || '').toLowerCase();
          return (
            ownerName.includes(normalizedIdentifier) ||
            ownerPath.includes(normalizedIdentifier) ||
            normalizedIdentifier.includes(ownerName)
          );
        });
    } catch (error) {
      console.error('❌ [LinuxAutomation] Failed to list windows:', error);
      return [];
    }
  }

  async focusWindow(
    windowId: number,
    appIdentifier: string,
    processName?: string
  ): Promise<boolean> {
    // Linux window focusing would require wmctrl or xdotool
    // RobotJS doesn't provide window focusing capabilities
    console.warn(
      `⚠️ [LinuxAutomation] Window focusing by ID not yet implemented. ` +
        `Consider using wmctrl or xdotool via child_process.`
    );
    return false;
  }

  async setWindowBounds(
    windowId: number,
    bundleId: string,
    bounds: { x: number; y: number; width: number; height: number }
  ): Promise<boolean> {
    console.warn('⚠️ [LinuxAutomation] Window bounds setting not yet implemented on Linux');
    return false;
  }

  async selectMenuItem(_request: MenuSelectionRequest): Promise<boolean> {
    console.warn('⚠️ [LinuxAutomation] Menu selection not yet implemented on Linux');
    return false;
  }

  async getMenuStructure(_request: MenuStructureRequest): Promise<MenuItemNode[]> {
    console.warn('⚠️ [LinuxAutomation] Menu inspection not yet implemented on Linux');
    return [];
  }

  async getDisplays(): Promise<DisplayInfo[]> {
    try {
      const robot = await this.getRobot();
      const screenSize = robot.getScreenSize();

      // RobotJS only returns primary screen size
      // For multi-monitor support, would need to parse xrandr output
      return [
        {
          id: 1,
          resolution: `${screenSize.width}x${screenSize.height}`,
          primary: true,
          bounds: {
            x: 0,
            y: 0,
            width: screenSize.width,
            height: screenSize.height,
          },
        },
      ];
    } catch (error) {
      console.error('❌ [LinuxAutomation] Failed to get display information:', error);
      // Return default display on error
      return [
        {
          id: 1,
          resolution: '1920x1080',
          primary: true,
          bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        },
      ];
    }
  }

  async getCursorPosition(): Promise<{ x: number; y: number }> {
    const robot = await this.getRobot();
    const pos = robot.getMousePos();
    return { x: pos.x, y: pos.y };
  }

  async isAvailable(): Promise<boolean> {
    if (process.platform !== 'linux') {
      return false;
    }

    try {
      await this.getRobot();
      return true;
    } catch (error) {
      console.warn('⚠️ [LinuxAutomation] RobotJS not available:', (error as Error).message);
      return false;
    }
  }

  getAutomationMethod(): string {
    return this.robotAvailable ? 'robotjs' : 'unavailable';
  }

  getAppIdentifierFromWindow(window: DesktopWindow): string {
    // Linux uses WM_CLASS or process names
    return window.ownerName || window.ownerPath || '';
  }
}
