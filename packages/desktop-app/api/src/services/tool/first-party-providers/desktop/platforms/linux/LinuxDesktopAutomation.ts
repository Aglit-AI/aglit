import { execFile } from 'child_process';
import { promisify } from 'util';
import { IDesktopAutomation, KeyModifierState } from '../IDesktopAutomation';
import {
  DesktopWindow,
  DisplayInfo,
  ClickType,
  MenuSelectionRequest,
  MenuStructureRequest,
  MenuItemNode,
} from '../../types';
const execFileAsync = promisify(execFile);

interface LinuxWindowEntry {
  rawId: string;
  window: DesktopWindow;
}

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
    const windows = await this.enumerateLinuxWindows(appIdentifier, processName);
    if (typeof windowId === 'number') {
      const match = windows.find(
        entry => entry.window.numericId === windowId || entry.window.id === windowId
      );
      if (match) {
        return match.rawId;
      }
    }

    if (windows.length > 0 && (appIdentifier || processName)) {
      return windows[0].rawId;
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

  private async tryGetRobot(): Promise<any | null> {
    try {
      return await this.getRobot();
    } catch {
      return null;
    }
  }

  private async runXdotool(args: string[]): Promise<void> {
    if (!(await this.hasBinary('xdotool'))) {
      throw new Error('xdotool is not available on Linux');
    }
    await execFileAsync('xdotool', args, { timeout: 5000 });
  }

  private toXdotoolKey(rawKey: string): string {
    const normalized = rawKey.trim().toLowerCase();
    const aliases: Record<string, string> = {
      esc: 'Escape',
      escape: 'Escape',
      return: 'Return',
      enter: 'Return',
      tab: 'Tab',
      backspace: 'BackSpace',
      delete: 'Delete',
      home: 'Home',
      end: 'End',
      pageup: 'Page_Up',
      pagedown: 'Page_Down',
      pgup: 'Page_Up',
      pgdn: 'Page_Down',
      left: 'Left',
      leftarrow: 'Left',
      right: 'Right',
      rightarrow: 'Right',
      up: 'Up',
      uparrow: 'Up',
      down: 'Down',
      downarrow: 'Down',
      shift: 'Shift_L',
      ctrl: 'Control_L',
      control: 'Control_L',
      option: 'Alt_L',
      alt: 'Alt_L',
      command: 'Super_L',
      cmd: 'Super_L',
      meta: 'Super_L',
      space: 'space',
      spacebar: 'space',
    };

    if (aliases[normalized]) {
      return aliases[normalized];
    }
    if (/^[a-z0-9]$/.test(normalized)) {
      return normalized;
    }
    if (/^f([1-9]|1[0-2])$/.test(normalized)) {
      return normalized.toUpperCase();
    }
    throw new Error(`Unsupported key "${rawKey}" for xdotool`);
  }

  private async withXdotoolModifiers(
    modifiers: KeyModifierState | undefined,
    action: () => Promise<void>
  ): Promise<void> {
    const modifierKeys: string[] = [];
    if (modifiers?.shift) modifierKeys.push('Shift_L');
    if (modifiers?.control) modifierKeys.push('Control_L');
    if (modifiers?.option) modifierKeys.push('Alt_L');
    if (modifiers?.command) modifierKeys.push('Super_L');

    try {
      for (const key of modifierKeys) {
        await this.runXdotool(['keydown', key]);
      }
      await action();
    } finally {
      for (const key of modifierKeys.reverse()) {
        try {
          await this.runXdotool(['keyup', key]);
        } catch {
          // Best effort cleanup only.
        }
      }
    }
  }

  async click(x: number, y: number, clickType: ClickType, holdMs: number = 0): Promise<void> {
    const robot = await this.tryGetRobot();
    if (!robot) {
      await this.runXdotool(['mousemove', String(Math.round(x)), String(Math.round(y))]);
      const button = clickType === 'right' ? '3' : '1';
      if (holdMs > 0) {
        const clickCount = clickType === 'double' ? 2 : 1;
        for (let index = 0; index < clickCount; index += 1) {
          await this.runXdotool(['mousedown', button]);
          await new Promise(resolve => setTimeout(resolve, holdMs));
          await this.runXdotool(['mouseup', button]);
        }
        return;
      }
      if (clickType === 'double') {
        await this.runXdotool(['click', '--repeat', '2', '--delay', '40', button]);
        return;
      }
      await this.runXdotool(['click', button]);
      return;
    }

    // Move mouse to position first
    robot.moveMouse(x, y);

    // Small delay to ensure mouse movement completes
    await new Promise(resolve => setTimeout(resolve, 10));

    const holdDuration = Math.max(0, Math.round(holdMs));
    const clickButton = clickType === 'right' ? 'right' : 'left';

    if (holdDuration > 0) {
      const clickCount = clickType === 'double' ? 2 : 1;
      for (let index = 0; index < clickCount; index += 1) {
        robot.mouseToggle('down', clickButton);
        await new Promise(resolve => setTimeout(resolve, holdDuration));
        robot.mouseToggle('up', clickButton);
        if (index < clickCount - 1) {
          await new Promise(resolve => setTimeout(resolve, 40));
        }
      }
      return;
    }

    switch (clickType) {
      case 'right':
        robot.mouseClick('right');
        return;
      case 'double':
        robot.mouseClick('left', true); // double click
        return;
      case 'left':
      default:
        robot.mouseClick('left');
        return;
    }
  }

  async keyEvent(
    key: string,
    direction: 'down' | 'up',
    modifiers?: KeyModifierState
  ): Promise<void> {
    const robot = await this.tryGetRobot();
    if (!robot) {
      const xdotoolKey = this.toXdotoolKey(key);
      await this.withXdotoolModifiers(modifiers, async () => {
        await this.runXdotool([direction === 'down' ? 'keydown' : 'keyup', xdotoolKey]);
      });
      return;
    }
    const normalizedKey = this.normalizeRobotKey(key);
    const normalizedModifiers = this.normalizeRobotModifiers(modifiers);
    if (normalizedModifiers.length > 0) {
      robot.keyToggle(normalizedKey, direction, normalizedModifiers);
      return;
    }
    robot.keyToggle(normalizedKey, direction);
  }

  async type(text: string, delay: number = 0): Promise<void> {
    const robot = await this.tryGetRobot();
    if (!robot) {
      if (delay > 0) {
        await this.runXdotool(['type', '--delay', String(Math.max(1, Math.round(delay))), text]);
      } else {
        await this.runXdotool(['type', text]);
      }
      return;
    }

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
    const robot = await this.tryGetRobot();
    if (!robot) {
      await this.runXdotool(['mousemove', String(Math.round(x)), String(Math.round(y))]);
      return;
    }
    robot.moveMouse(x, y);
  }

  async mouseDown(x: number, y: number, clickType: ClickType = 'left'): Promise<void> {
    const robot = await this.tryGetRobot();
    const button = clickType === 'right' ? '3' : '1';
    if (!robot) {
      await this.runXdotool(['mousemove', String(Math.round(x)), String(Math.round(y))]);
      await this.runXdotool(['mousedown', button]);
      return;
    }
    robot.moveMouse(x, y);
    robot.mouseToggle('down', clickType === 'right' ? 'right' : 'left');
  }

  async mouseDrag(x: number, y: number): Promise<void> {
    await this.moveCursor(x, y);
  }

  async mouseUp(x: number, y: number, clickType: ClickType = 'left'): Promise<void> {
    const robot = await this.tryGetRobot();
    const button = clickType === 'right' ? '3' : '1';
    if (!robot) {
      await this.runXdotool(['mousemove', String(Math.round(x)), String(Math.round(y))]);
      await this.runXdotool(['mouseup', button]);
      return;
    }
    robot.moveMouse(x, y);
    robot.mouseToggle('up', clickType === 'right' ? 'right' : 'left');
  }

  async scroll(amount: number, direction: 'up' | 'down' | 'left' | 'right'): Promise<void> {
    const robot = await this.tryGetRobot();
    if (!robot) {
      const clicks = Math.max(1, Math.round(Math.abs(amount)));
      const button =
        direction === 'up' ? '4' : direction === 'down' ? '5' : direction === 'left' ? '6' : '7';
      await this.runXdotool(['click', '--repeat', String(clicks), button]);
      return;
    }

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
    const robot = await this.tryGetRobot();
    const startX = Math.round(fromX);
    const startY = Math.round(fromY);
    const endX = Math.round(toX);
    const endY = Math.round(toY);
    if (!robot) {
      await this.runXdotool(['mousemove', String(startX), String(startY)]);
      await this.runXdotool(['mousedown', '1']);
      await this.runXdotool(['mousemove', '--sync', String(endX), String(endY)]);
      await this.runXdotool(['mouseup', '1']);
      return;
    }

    robot.moveMouse(startX, startY);
    await new Promise(resolve => setTimeout(resolve, 10));

    robot.mouseToggle('down', 'left');
    await new Promise(resolve => setTimeout(resolve, 50));

    const steps = 12;
    for (let index = 1; index <= steps; index += 1) {
      const progress = index / steps;
      robot.moveMouse(
        Math.round(startX + (endX - startX) * progress),
        Math.round(startY + (endY - startY) * progress)
      );
      await new Promise(resolve => setTimeout(resolve, 16));
    }
    await new Promise(resolve => setTimeout(resolve, 50));

    robot.mouseToggle('up', 'left');
  }

  async getWindows(appIdentifier?: string): Promise<DesktopWindow[]> {
    const windows = await this.enumerateLinuxWindows(appIdentifier);
    return windows.map(entry => entry.window);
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
    appId: string,
    bounds: { x: number; y: number; width: number; height: number }
  ): Promise<boolean> {
    if (process.platform !== 'linux') {
      return false;
    }

    if (!(await this.hasBinary('wmctrl'))) {
      console.warn('⚠️ [LinuxAutomation] wmctrl not available; cannot resize/move windows.');
      return false;
    }

    const resolvedId = await this.resolveWindowId(windowId, appId);
    if (!resolvedId) {
      console.warn('⚠️ [LinuxAutomation] Unable to resolve window ID for bounds update.');
      return false;
    }

    const geometry = `0,${bounds.x},${bounds.y},${bounds.width},${bounds.height}`;
    try {
      await execFileAsync('wmctrl', ['-i', '-r', resolvedId, '-e', geometry], { timeout: 2000 });
      return true;
    } catch (error) {
      console.warn(
        '⚠️ [LinuxAutomation] wmctrl failed to set window bounds:',
        (error as Error).message
      );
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
      const robot = await this.tryGetRobot();
      if (!robot) {
        throw new Error('RobotJS unavailable');
      }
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
    const robot = await this.tryGetRobot();
    if (!robot) {
      if (!(await this.hasBinary('xdotool'))) {
        return { x: 0, y: 0 };
      }
      const { stdout } = await execFileAsync('xdotool', ['getmouselocation', '--shell'], {
        timeout: 2000,
      });
      const xMatch = stdout.match(/^X=(\d+)$/m);
      const yMatch = stdout.match(/^Y=(\d+)$/m);
      return {
        x: xMatch ? Number.parseInt(xMatch[1], 10) : 0,
        y: yMatch ? Number.parseInt(yMatch[1], 10) : 0,
      };
    }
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
        const match = line.match(/^(\S+)\s+connected\s+(primary\s+)?(\d+)x(\d+)\+(-?\d+)\+(-?\d+)/);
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

    if (await this.tryGetRobot()) {
      return true;
    }
    if (await this.hasBinary('xdotool')) {
      return true;
    }
    console.warn('⚠️ [LinuxAutomation] Neither RobotJS nor xdotool is available.');
    return false;
  }

  getAutomationMethod(): string {
    return this.robotAvailable ? 'robotjs' : 'xdotool';
  }

  getAppIdentifierFromWindow(window: DesktopWindow): string {
    // Linux uses WM_CLASS or process names
    return window.ownerName || window.ownerPath || '';
  }

  async openUrl(
    url: string,
    options?: { browserAppId?: string; background?: boolean }
  ): Promise<{ success: boolean; error?: string }> {
    try {
      const { exec } = await import('child_process');
      const { promisify } = await import('util');
      const execAsync = promisify(exec);

      if (options?.browserAppId) {
        const sanitizedBrowser = options.browserAppId.replace(/"/g, '');
        await execAsync(`"${sanitizedBrowser}" "${url}" &`, { timeout: 10000 });
      } else {
        await execAsync(`xdg-open "${url}"`, { timeout: 10000 });
      }
      return { success: true };
    } catch (error: any) {
      return { success: false, error: error.message || String(error) };
    }
  }

  private normalizeAppName(wmClass: string): string {
    if (!wmClass) {
      return 'unknown';
    }
    const parts = wmClass.split('.');
    return parts[parts.length - 1] || wmClass;
  }

  private async enumerateLinuxWindows(
    appIdentifier?: string,
    processName?: string
  ): Promise<LinuxWindowEntry[]> {
    if (!(await this.hasBinary('wmctrl'))) {
      console.warn('⚠️ [LinuxAutomation] wmctrl not available; cannot enumerate windows.');
      return [];
    }

    try {
      const { stdout } = await execFileAsync('wmctrl', ['-lpG'], { timeout: 3000 });
      const normalizedFilter = (appIdentifier || processName || '').toLowerCase().trim();
      const lines = stdout.split('\n').filter(line => line.trim().length > 0);
      const entries: LinuxWindowEntry[] = [];

      lines.forEach((line, index) => {
        const match = line.match(
          /^(\S+)\s+\S+\s+(\d+)\s+\S+\s+(-?\d+)\s+(-?\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/
        );
        if (!match) {
          return;
        }

        const [, rawId, pidStr, xStr, yStr, widthStr, heightStr, wmClass, titleRaw] = match;
        const title = titleRaw.trim();
        const appName = this.normalizeAppName(wmClass);
        const lowerTitle = title.toLowerCase();
        const lowerApp = appName.toLowerCase();
        if (
          normalizedFilter &&
          !lowerApp.includes(normalizedFilter) &&
          !lowerTitle.includes(normalizedFilter)
        ) {
          return;
        }

        const numericId = Number.parseInt(rawId, 16);
        const pid = Number(pidStr);
        const x = Number(xStr);
        const y = Number(yStr);
        const width = Number(widthStr);
        const height = Number(heightStr);

        const window: DesktopWindow = {
          id: Number.isFinite(numericId) ? numericId : index,
          numericId: Number.isFinite(numericId) ? numericId : undefined,
          title: title || appName,
          appId: wmClass,
          ownerName: appName,
          ownerPath: undefined,
          ownerProcessId: Number.isFinite(pid) ? pid : undefined,
          bounds: {
            x: Number.isFinite(x) ? x : 0,
            y: Number.isFinite(y) ? y : 0,
            width: Number.isFinite(width) ? width : 0,
            height: Number.isFinite(height) ? height : 0,
          },
          isFrontmost: index === 0,
          memoryUsage: undefined,
          platform: 'linux',
        };

        entries.push({ rawId, window });
      });

      return entries;
    } catch (error) {
      console.warn(
        '⚠️ [LinuxAutomation] Failed to enumerate Linux windows via wmctrl:',
        (error as Error).message
      );
      return [];
    }
  }

  private normalizeRobotKey(rawKey: string): string {
    const normalized = rawKey.trim().toLowerCase();
    const keyAliases: Record<string, string> = {
      esc: 'escape',
      escape: 'escape',
      return: 'enter',
      enter: 'enter',
      spacebar: 'space',
      space: 'space',
      leftarrow: 'left',
      rightarrow: 'right',
      uparrow: 'up',
      downarrow: 'down',
      pgup: 'pageup',
      pgdn: 'pagedown',
      option: 'alt',
      alt: 'alt',
      ctrl: 'control',
      control: 'control',
      cmd: 'command',
      command: 'command',
      meta: 'command',
    };

    if (keyAliases[normalized]) {
      return keyAliases[normalized];
    }
    if (/^[a-z0-9]$/.test(normalized)) {
      return normalized;
    }
    if (/^f([1-9]|1[0-2])$/.test(normalized)) {
      return normalized;
    }

    const supported = new Set([
      'tab',
      'backspace',
      'delete',
      'home',
      'end',
      'pageup',
      'pagedown',
      'up',
      'down',
      'left',
      'right',
      'shift',
      'control',
      'alt',
      'command',
    ]);
    if (supported.has(normalized)) {
      return normalized;
    }

    throw new Error(`Unsupported key "${rawKey}" for Linux desktop automation`);
  }

  private normalizeRobotModifiers(modifiers?: KeyModifierState): string[] {
    if (!modifiers) {
      return [];
    }
    const values: string[] = [];
    if (modifiers.shift) values.push('shift');
    if (modifiers.control) values.push('control');
    if (modifiers.option) values.push('alt');
    if (modifiers.command) values.push('command');
    return values;
  }
}
