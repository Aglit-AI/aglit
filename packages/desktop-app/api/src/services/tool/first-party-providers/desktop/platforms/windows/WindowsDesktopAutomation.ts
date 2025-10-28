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
 * Windows-specific desktop automation implementation
 * Uses RobotJS for cross-platform native automation
 *
 * Note: RobotJS requires node-gyp and build tools
 * Install: npm install --save-optional @hurdlegroup/robotjs
 *
 * Alternative: Could use AutoHotkey via child_process
 */
export class WindowsDesktopAutomation implements IDesktopAutomation {
  private robot: any = null;
  private robotAvailable: boolean | null = null;

  /**
   * Lazy-load RobotJS only on Windows
   * This prevents loading native modules on other platforms
   */
  private async getRobot(): Promise<any> {
    if (this.robot !== null) {
      return this.robot;
    }

    if (this.robotAvailable === false) {
      throw new Error(
        'RobotJS is not available. Install with: npm install --save-optional @hurdlegroup/robotjs'
      );
    }

    try {
      // Dynamic import to avoid loading on other platforms
      this.robot = require('@hurdlegroup/robotjs');
      this.robotAvailable = true;
      console.log('✅ [WindowsAutomation] RobotJS loaded successfully');
      return this.robot;
    } catch (error) {
      this.robotAvailable = false;
      console.error('❌ [WindowsAutomation] Failed to load RobotJS:', error);
      throw new Error(
        'RobotJS is not installed or failed to load. ' +
          'Install with: npm install --save-optional @hurdlegroup/robotjs\n' +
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
          // Match against process name or executable path
          const ownerName = (window.ownerName || '').toLowerCase();
          const ownerPath = (window.ownerPath || '').toLowerCase();
          return (
            ownerName.includes(normalizedIdentifier) ||
            ownerPath.includes(normalizedIdentifier) ||
            normalizedIdentifier.includes(ownerName)
          );
        });
    } catch (error) {
      console.error('❌ [WindowsAutomation] Failed to list windows:', error);
      return [];
    }
  }

  async focusWindow(
    windowId: number,
    appIdentifier: string,
    processName?: string
  ): Promise<boolean> {
    // Windows doesn't have a direct way to focus by window ID via RobotJS
    // We would need Win32 API bindings for this
    // For now, return false indicating focusing is not supported
    console.warn(
      `⚠️ [WindowsAutomation] Window focusing by ID not yet implemented. ` +
        `Consider using Win32 API bindings or AutoHotkey.`
    );
    return false;
  }

  async setWindowBounds(
    windowId: number,
    bundleId: string,
    bounds: { x: number; y: number; width: number; height: number }
  ): Promise<boolean> {
    console.warn('⚠️ [WindowsAutomation] Window bounds setting not yet implemented on Windows');
    return false;
  }

  async selectMenuItem(_request: MenuSelectionRequest): Promise<boolean> {
    console.warn('⚠️ [WindowsAutomation] Menu selection not yet implemented on Windows');
    return false;
  }

  async getMenuStructure(_request: MenuStructureRequest): Promise<MenuItemNode[]> {
    console.warn('⚠️ [WindowsAutomation] Menu inspection not yet implemented on Windows');
    return [];
  }

  async getDisplays(): Promise<DisplayInfo[]> {
    try {
      const robot = await this.getRobot();
      const screenSize = robot.getScreenSize();

      // RobotJS only returns primary screen size
      // For multi-monitor support, we'd need Win32 API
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
      console.error('❌ [WindowsAutomation] Failed to get display information:', error);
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
    if (process.platform !== 'win32') {
      return false;
    }

    try {
      await this.getRobot();
      return true;
    } catch (error) {
      console.warn('⚠️ [WindowsAutomation] RobotJS not available:', (error as Error).message);
      return false;
    }
  }

  getAutomationMethod(): string {
    return this.robotAvailable ? 'robotjs' : 'unavailable';
  }

  getAppIdentifierFromWindow(window: DesktopWindow): string {
    // Windows uses process names or executable paths
    return window.ownerName || window.ownerPath || '';
  }
}
