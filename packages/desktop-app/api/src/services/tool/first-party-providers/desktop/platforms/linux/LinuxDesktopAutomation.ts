import { execFile } from 'child_process';
import { promisify } from 'util';
import { IDesktopAutomation } from '../IDesktopAutomation';
import {
  DesktopWindow,
  DisplayInfo,
  ClickType,
  MenuSelectionRequest,
  MenuStructureRequest,
  MenuItemNode,
} from '../../types';
import { enumerateWindows } from '../../../../../core/window';

const execFileAsync = promisify(execFile);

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

  private async hasBinary(command: string): Promise<boolean> {
    try {
      await execFileAsync('which', [command], { timeout: 1500 });
      return true;
    } catch {
      return false;
    }
  }

  private normalizeWindowId(rawId: string | number): string | null {
    if (rawId === undefined || rawId === null) {
      return null;
    }
    const numeric = Number(rawId);
    if (!Number.isNaN(numeric)) {
      return `0x${numeric.toString(16)}`;
    }
    const str = String(rawId).trim();
    if (!str) return null;
    if (str.startsWith('0x')) {
      return str;
    }
    const fallbackNumeric = Number(str);
    if (!Number.isNaN(fallbackNumeric)) {
      return `0x${fallbackNumeric.toString(16)}`;
    }
    return null;
  }

  private async resolveWindowId(
    windowId?: number,
    appIdentifier?: string,
    processName?: string
  ): Promise<string | null> {
    const filterValue = appIdentifier || processName || '';
    const normalizedFilter = filterValue.toLowerCase().trim();
    const windows = await enumerateWindows({
      bundleId: filterValue || undefined,
      appName: filterValue || undefined,
    });

    if (typeof windowId === 'number') {
      for (const window of windows) {
        const numeric = Number(window.id);
        if (!Number.isNaN(numeric) && numeric === windowId) {
          return this.normalizeWindowId(window.id);
        }
      }
    }

    if (normalizedFilter) {
      const match = windows.find(win => (win.bundleId || '').toLowerCase().includes(normalizedFilter));
      if (match) {
        return this.normalizeWindowId(match.id);
      }
    }

    return null;
  }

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

  async touchpadExpand(): Promise<void> {
    throw new Error('Touchpad expand gesture is only available on macOS.');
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
      const enumerated = await enumerateWindows({
        bundleId: appIdentifier,
        appName: appIdentifier,
      });
      return enumerated.map((window, index) => {
        const numericIdMatch = window.id.match(/window:(\d+):/);
        const numericId = numericIdMatch ? Number(numericIdMatch[1]) : Number(window.id);
        const resolvedId = Number.isNaN(numericId) ? index : numericId;
        return {
          id: resolvedId,
          numericId: Number.isNaN(numericId) ? undefined : numericId,
          title: window.title || window.appName || window.ownerName || window.bundleId,
          bundleId: window.bundleId,
          ownerName: window.ownerName || window.appName,
          ownerPath: undefined,
          ownerProcessId: window.pid,
          bounds: window.bounds ?? { x: 0, y: 0, width: 0, height: 0 },
          isFrontmost: window.isFrontmost ?? index === 0,
          memoryUsage: undefined,
          platform: 'linux',
        };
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
    if (process.platform !== 'linux') {
      return false;
    }

    if (!(await this.hasBinary('wmctrl'))) {
      console.warn('⚠️ [LinuxAutomation] wmctrl not available; cannot focus windows on Linux.');
      return false;
    }

    const resolvedId = await this.resolveWindowId(windowId, appIdentifier, processName);
    if (!resolvedId) {
      console.warn('⚠️ [LinuxAutomation] Unable to resolve window ID for focus request.');
      return false;
    }

    try {
      await execFileAsync('wmctrl', ['-i', '-R', resolvedId], { timeout: 2000 });
      return true;
    } catch (error) {
      console.warn('⚠️ [LinuxAutomation] wmctrl failed to focus window:', (error as Error).message);
      return false;
    }
  }

  async setWindowBounds(
    windowId: number,
    bundleId: string,
    bounds: { x: number; y: number; width: number; height: number }
  ): Promise<boolean> {
    if (process.platform !== 'linux') {
      return false;
    }

    if (!(await this.hasBinary('wmctrl'))) {
      console.warn('⚠️ [LinuxAutomation] wmctrl not available; cannot resize/move windows.');
      return false;
    }

    const resolvedId = await this.resolveWindowId(windowId, bundleId);
    if (!resolvedId) {
      console.warn('⚠️ [LinuxAutomation] Unable to resolve window ID for bounds update.');
      return false;
    }

    const geometry = `0,${bounds.x},${bounds.y},${bounds.width},${bounds.height}`;
    try {
      await execFileAsync('wmctrl', ['-i', '-r', resolvedId, '-e', geometry], { timeout: 2000 });
      return true;
    } catch (error) {
      console.warn('⚠️ [LinuxAutomation] wmctrl failed to set window bounds:', (error as Error).message);
      return false;
    }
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
    const xrandrDisplays = await this.getXrandrDisplays();
    if (xrandrDisplays && xrandrDisplays.length > 0) {
      return xrandrDisplays;
    }

    try {
      const robot = await this.getRobot();
      const screenSize = robot.getScreenSize();
      return [
        {
          id: 'primary',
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
      return [
        {
          id: 'fallback',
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

  private async getXrandrDisplays(): Promise<DisplayInfo[] | null> {
    if (!(await this.hasBinary('xrandr'))) {
      return null;
    }

    try {
      const { stdout } = await execFileAsync('xrandr', ['--current'], { timeout: 2000 });
      const displays: DisplayInfo[] = [];
      const lines = stdout.split('\n');
      for (const line of lines) {
        if (!line.includes(' connected')) continue;
        const match = line.match(
          /^(\S+)\s+connected\s+(primary\s+)?(\d+)x(\d+)\+(-?\d+)\+(-?\d+)/
        );
        if (!match) continue;
        const [, name, primaryFlag, widthStr, heightStr, xStr, yStr] = match;
        const width = Number(widthStr);
        const height = Number(heightStr);
        const x = Number(xStr);
        const y = Number(yStr);
        if ([width, height, x, y].some(val => Number.isNaN(val))) {
          continue;
        }

        displays.push({
          id: name,
          resolution: `${width}x${height}`,
          primary: Boolean(primaryFlag),
          bounds: { x, y, width, height },
        });
      }

      if (displays.length > 0) {
        // Ensure exactly one display marked primary
        if (!displays.some(display => display.primary)) {
          displays[0].primary = true;
        }
        return displays;
      }
      return null;
    } catch (error) {
      console.warn('⚠️ [LinuxAutomation] Failed to parse xrandr output:', (error as Error).message);
      return null;
    }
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
