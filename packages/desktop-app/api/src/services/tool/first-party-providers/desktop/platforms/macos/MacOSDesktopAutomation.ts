import { exec } from 'child_process';
import { promisify } from 'util';
import * as os from 'os';
import * as fs from 'fs';
import * as path from 'path';
import { getOpenWindows } from 'active-win';
import { IDesktopAutomation, AutomationMethod } from '../IDesktopAutomation';
import {
  DesktopWindow,
  DisplayInfo,
  ClickType,
  MenuSelectionRequest,
  MenuStructureRequest,
  MenuItemNode,
  MenuBarTarget,
} from '../../types';
import { ERROR_MESSAGES } from '../../constants';

const execAsync = promisify(exec);

/**
 * macOS-specific desktop automation implementation
 * Uses Hammerspoon (preferred), cliclick (fallback), or AppleScript (last resort)
 */
export class MacOSDesktopAutomation implements IDesktopAutomation {
  private cliclickAvailable: boolean | null = null;
  private hammerspoonAvailable: boolean | null = null;
  private hammerspoonCliPath: string | null = null;

  /**
   * Check if cliclick is installed and available
   */
  private async hasCliclick(): Promise<boolean> {
    if (this.cliclickAvailable !== null) {
      return this.cliclickAvailable;
    }

    try {
      await execAsync('which cliclick');
      this.cliclickAvailable = true;
      console.log('✅ [MacOSAutomation] cliclick is available');
      return true;
    } catch (error) {
      this.cliclickAvailable = false;
      console.log('ℹ️  [MacOSAutomation] cliclick not found - will use AppleScript fallback');
      return false;
    }
  }

  /**
   * Check if Hammerspoon's CLI is installed and available
   */
  private async hasHammerspoon(): Promise<boolean> {
    if (this.hammerspoonAvailable !== null) {
      return this.hammerspoonAvailable;
    }

    // Try default command first
    if (await this.tryHammerspoonCommand('hs')) {
      this.hammerspoonCliPath = 'hs';
      this.hammerspoonAvailable = true;
      console.log('✅ [MacOSAutomation] Hammerspoon CLI is available via PATH');
      return true;
    }

    // Check for common install locations
    const cliPath = this.resolveHammerspoonCliPath();
    if (cliPath && (await this.tryHammerspoonCommand(cliPath))) {
      this.hammerspoonCliPath = cliPath;
      this.hammerspoonAvailable = true;
      console.log(`✅ [MacOSAutomation] Hammerspoon CLI detected at ${cliPath}`);
      return true;
    }

    this.hammerspoonAvailable = false;
    this.hammerspoonCliPath = null;
    console.log(
      'ℹ️  [MacOSAutomation] Hammerspoon CLI not found - falling back to other automation methods'
    );
    return false;
  }

  private resolveHammerspoonCliPath(): string | null {
    const home = os.homedir();
    const candidates = [
      path.join(home, '.local', 'bin', 'hs'),
      path.join(home, '.aglit-ai', 'bin', 'hs'),
      '/usr/local/bin/hs',
      '/opt/homebrew/bin/hs',
      '/Applications/Hammerspoon.app/Contents/Resources/extensions/hs/cli/hs',
      path.join(home, 'Applications', 'Hammerspoon.app', 'Contents/Resources/extensions/hs/cli/hs'),
    ];

    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      } catch (error) {
        // ignore access errors and continue
      }
    }

    return null;
  }

  private async tryHammerspoonCommand(commandPath: string): Promise<boolean> {
    const quotedPath = this.quoteForShell(commandPath);

    try {
      await execAsync(`${quotedPath} -c "return \\"ok\\""`, { timeout: 10000 });
      return true;
    } catch (error) {
      return false;
    }
  }

  private quoteForShell(value: string): string {
    if (!value || /^[0-9A-Za-z_./-]+$/.test(value)) {
      return value || '';
    }

    return `'${value.replace(/'/g, "'\"'\"'")}'`;
  }

  private escapeForShell(script: string): string {
    return `'${script.replace(/'/g, "'\"'\"'")}'`;
  }

  private escapeAppleScriptString(value: string): string {
    return value
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r')
      .replace(/\t/g, '\\t');
  }

  private escapeLuaString(value: string): string {
    return value
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r')
      .replace(/\t/g, '\\t');
  }

  // IDesktopAutomation interface implementation

  async click(x: number, y: number, clickType: ClickType): Promise<void> {
    // Prefer Hammerspoon for non-invasive pointer control
    const hasHammerspoon = await this.hasHammerspoon();
    if (hasHammerspoon) {
      await this.performHammerspoonClick(x, y, clickType);
      return;
    }

    // Try cliclick next for robust multi-monitor support
    const hasCliclick = await this.hasCliclick();
    if (hasCliclick) {
      await this.performCliclickClick(x, y, clickType);
      return;
    }

    // Fallback to AppleScript
    await this.performAppleScriptClick(x, y, clickType);
  }

  async type(text: string, delay: number = 0): Promise<void> {
    // Prefer Hammerspoon for low-latency background typing
    const hasHammerspoon = await this.hasHammerspoon();
    if (hasHammerspoon) {
      await this.performHammerspoonType(text, delay);
      return;
    }

    // Try cliclick next for better reliability than AppleScript
    const hasCliclick = await this.hasCliclick();
    if (hasCliclick) {
      await this.performCliclickType(text, delay);
      return;
    }

    // Fallback to AppleScript
    await this.performAppleScriptType(text);
  }

  async moveCursor(x: number, y: number): Promise<void> {
    const hasHammerspoon = await this.hasHammerspoon();
    if (hasHammerspoon) {
      const lua = `
        local point = { x = ${x}, y = ${y} }
        hs.mouse.absolutePosition(point)
        return "ok"
      `;
      await this.executeHammerspoon(lua);
      return;
    }

    const hasCliclick = await this.hasCliclick();
    if (hasCliclick) {
      await this.executeCliclick(`m:${x},${y}`);
      return;
    }

    // AppleScript fallback
    const script = `
      tell application "System Events"
        set the position of the mouse to {${x}, ${y}}
      end tell
    `;
    await this.executeAppleScript(script);
  }

  async scroll(amount: number, direction: 'up' | 'down' | 'left' | 'right'): Promise<void> {
    const hasHammerspoon = await this.hasHammerspoon();
    if (hasHammerspoon) {
      const dirMap = { up: '0', down: '1', left: '2', right: '3' };
      const lua = `
        hs.eventtap.event.newScrollEvent({0, ${amount}}, {}, '${dirMap[direction]}'):post()
        return "ok"
      `;
      await this.executeHammerspoon(lua);
      return;
    }

    // Fallback to AppleScript
    const vertical = direction === 'up' || direction === 'down';
    const sign = direction === 'up' || direction === 'left' ? '-' : '';
    const script = `
      tell application "System Events"
        repeat ${Math.abs(amount)} times
          key code ${vertical ? '125' : '124'} -- ${direction} arrow
          delay 0.01
        end repeat
      end tell
    `;
    await this.executeAppleScript(script);
  }

  async drag(fromX: number, fromY: number, toX: number, toY: number): Promise<void> {
    const hasHammerspoon = await this.hasHammerspoon();
    if (hasHammerspoon) {
      const lua = `
        local from = { x = ${fromX}, y = ${fromY} }
        local to = { x = ${toX}, y = ${toY} }
        hs.eventtap.event.newMouseEvent(hs.eventtap.event.types.leftMouseDown, from):post()
        hs.timer.usleep(50000)
        hs.mouse.absolutePosition(to)
        hs.timer.usleep(50000)
        hs.eventtap.event.newMouseEvent(hs.eventtap.event.types.leftMouseUp, to):post()
        return "ok"
      `;
      await this.executeHammerspoon(lua);
      return;
    }

    const hasCliclick = await this.hasCliclick();
    if (hasCliclick) {
      await this.executeCliclick(`dd:${fromX},${fromY}`);
      await this.executeCliclick(`du:${toX},${toY}`);
      return;
    }

    // AppleScript fallback
    const script = `
      tell application "System Events"
        set startPos to {${fromX}, ${fromY}}
        set endPos to {${toX}, ${toY}}

        -- Move to start position
        set the position of the mouse to startPos
        delay 0.1

        -- Mouse down
        key down control
        key down command
        key code 0 -- A key, triggers mouse down in some contexts
        key up command
        key up control

        delay 0.1

        -- Move to end position
        set the position of the mouse to endPos
        delay 0.1

        -- Mouse up
        keystroke space
      end tell
    `;
    await this.executeAppleScript(script);
  }

  async getWindows(bundleId?: string): Promise<DesktopWindow[]> {
    try {
      const windows = await getOpenWindows();
      const normalizedBundle = bundleId ? bundleId.toLowerCase() : null;

      return windows
        .map((win, index): DesktopWindow => {
          const ownerBundleId = (win.owner as any)?.bundleId ?? '';
          return {
            id: win.id,
            title: win.title,
            bundleId: ownerBundleId || bundleId || '',
            ownerName: win.owner.name,
            ownerPath: (win.owner as any)?.path,
            ownerProcessId: win.owner.processId,
            bounds: win.bounds,
            isFrontmost: index === 0,
            memoryUsage: win.memoryUsage,
            platform: (win as any)?.platform,
          };
        })
        .filter(window => {
          if (!normalizedBundle) {
            return true;
          }
          const windowBundle = (window.bundleId || '').toLowerCase();
          return (
            windowBundle === normalizedBundle ||
            windowBundle.includes(normalizedBundle) ||
            normalizedBundle.includes(windowBundle)
          );
        });
    } catch (error) {
      console.error('❌ [MacOSAutomation] Failed to list windows:', error);
      return [];
    }
  }

  async focusWindow(windowId: number, bundleId: string, processName?: string): Promise<boolean> {
    if (!processName) {
      console.warn(
        `⚠️ [MacOSAutomation] Cannot focus window ${windowId} for ${bundleId} - missing process name`
      );
      return false;
    }

    const safeProcessName = this.escapeAppleScriptString(processName || '');

    const script = `
      set targetWindowId to ${windowId}
      tell application id "${bundleId}" to activate
      delay 0.15
      tell application "System Events"
        if not (exists application process "${safeProcessName}") then
          return false
        end if
        tell application process "${safeProcessName}"
          repeat with w in windows
            try
              if id of w is targetWindowId then
                perform action "AXRaise" of w
                set frontmost to true
                return true
              end if
            end try
          end repeat
        end tell
      end tell
      return false
    `.trim();

    try {
      const escapedScript = script.replace(/'/g, `'\\''`);
      const { stdout } = await execAsync(`osascript -e '${escapedScript}'`, { timeout: 7000 });
      const result = stdout.trim().toLowerCase();
      const focused = result === 'true';
      if (focused) {
        console.log(
          `✅ [MacOSAutomation] Focused window ${windowId} for ${processName || bundleId}`
        );
      } else {
        console.warn(
          `⚠️ [MacOSAutomation] Could not focus window ${windowId} for ${processName || bundleId}`
        );
      }
      return focused;
    } catch (error) {
      console.warn(
        `⚠️ [MacOSAutomation] Failed to focus window ${windowId} for ${processName || bundleId}:`,
        (error as Error)?.message || error
      );
      return false;
    }
  }

  async getDisplays(): Promise<DisplayInfo[]> {
    try {
      const { stdout } = await execAsync('system_profiler SPDisplaysDataType -json');
      const data = JSON.parse(stdout);

      const displays: DisplayInfo[] = [];
      let displayId = 1;
      let offsetX = 0;

      // Parse display information from system profiler
      const displaysData = data.SPDisplaysDataType?.[0]?.spdisplays_ndrvs || [];

      for (const display of displaysData) {
        const resolution = display._spdisplays_resolution || 'Unknown';
        const [widthStr, heightStr] = resolution.split(' x ').map((s: string) => s.trim());
        const width = parseInt(widthStr) || 1920;
        const height = parseInt(heightStr) || 1080;

        displays.push({
          id: displayId,
          resolution,
          primary: displayId === 1,
          bounds: {
            x: offsetX,
            y: 0,
            width,
            height,
          },
        });

        offsetX += width;
        displayId++;
      }

      // If no displays found, return a default primary display
      if (displays.length === 0) {
        displays.push({
          id: 1,
          resolution: '1920x1080',
          primary: true,
          bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        });
      }

      return displays;
    } catch (error) {
      console.error('❌ [MacOSAutomation] Failed to get display information:', error);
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
    const hasHammerspoon = await this.hasHammerspoon();
    if (hasHammerspoon) {
      const lua = `
        local pos = hs.mouse.absolutePosition()
        return string.format("%d,%d", pos.x, pos.y)
      `;
      const result = await this.executeHammerspoon(lua);
      const [x, y] = result.split(',').map(Number);
      return { x, y };
    }

    // Fallback to AppleScript
    const script = `
      tell application "System Events"
        set mousePos to (do shell script "echo $(osascript -e 'tell application \\"System Events\\" to return {item 1 of (get position of mouse), item 2 of (get position of mouse)}')")
        return mousePos
      end tell
    `;
    const result = await this.executeAppleScript(script);
    const [x, y] = result.split(',').map(s => parseInt(s.trim()));
    return { x, y };
  }

  async isAvailable(): Promise<boolean> {
    return process.platform === 'darwin';
  }

  getAutomationMethod(): string {
    if (this.hammerspoonAvailable) return 'hammerspoon';
    if (this.cliclickAvailable) return 'cliclick';
    return 'applescript';
  }

  getAppIdentifierFromWindow(window: DesktopWindow): string {
    return window.bundleId || window.ownerName || '';
  }

  // Private implementation methods

  private async performHammerspoonClick(x: number, y: number, clickType: ClickType): Promise<void> {
    const point = `{ x = ${x}, y = ${y} }`;

    let clickCommand: string;
    switch (clickType) {
      case 'right':
        clickCommand = `hs.eventtap.rightClick(point)`;
        break;
      case 'double':
        clickCommand = `hs.eventtap.leftClick(point, 2)`;
        break;
      case 'left':
      default:
        clickCommand = `hs.eventtap.leftClick(point)`;
        break;
    }

    const lua = `
      local point = ${point}
      local originalPosition = hs.mouse.absolutePosition()
      hs.mouse.absolutePosition(point)
      ${clickCommand}
      hs.timer.usleep(50000)
      if originalPosition then hs.mouse.absolutePosition(originalPosition) end
      return "ok"
    `;

    await this.executeHammerspoon(lua, 15000);
  }

  private async performCliclickClick(x: number, y: number, clickType: ClickType): Promise<void> {
    let command: string;

    switch (clickType) {
      case 'right':
        command = `rc:${x},${y}`;
        break;
      case 'double':
        command = `dc:${x},${y}`;
        break;
      case 'left':
      default:
        command = `c:${x},${y}`;
        break;
    }

    await this.executeCliclick(command);
  }

  private async performAppleScriptClick(x: number, y: number, clickType: ClickType): Promise<void> {
    let script: string;

    switch (clickType) {
      case 'right':
        script = `
          tell application "System Events"
            click at {${x}, ${y}} holding {control down}
          end tell
        `.trim();
        break;
      case 'double':
        script = `
          tell application "System Events"
            click at {${x}, ${y}}
            delay 0.1
            click at {${x}, ${y}}
          end tell
        `.trim();
        break;
      case 'left':
      default:
        script = `
          tell application "System Events"
            click at {${x}, ${y}}
          end tell
        `.trim();
        break;
    }

    await this.executeAppleScript(script);
  }

  private async performHammerspoonType(text: string, delay: number): Promise<void> {
    const escapedText = this.escapeLuaString(text);
    const microDelay = delay > 0 ? Math.max(0, Math.floor(delay * 1000)) : 0;

    let lua = `hs.eventtap.keyStrokes("${escapedText}")\nreturn "ok"`;

    if (microDelay > 0) {
      // Type character by character with delay
      lua = `
        local text = "${escapedText}"
        for i = 1, #text do
          local char = text:sub(i, i)
          hs.eventtap.keyStrokes(char)
          hs.timer.usleep(${microDelay})
        end
        return "ok"
      `;
    }

    await this.executeHammerspoon(lua, 15000);
  }

  private async performCliclickType(text: string, delay: number): Promise<void> {
    if (delay > 0) {
      // Type character by character with delay
      for (const char of text) {
        const escaped = this.escapeForCliclick(char);
        await this.executeCliclick(`t:${escaped}`);
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    } else {
      // Type all at once
      const escaped = this.escapeForCliclick(text);
      await this.executeCliclick(`t:${escaped}`);
    }
  }

  private escapeForCliclick(text: string): string {
    // cliclick requires quotes to be escaped
    return text.replace(/"/g, '\\"');
  }

  private async performAppleScriptType(text: string): Promise<void> {
    const escaped = this.escapeAppleScriptString(text);
    const script = `
      tell application "System Events"
        keystroke "${escaped}"
      end tell
    `.trim();
    await this.executeAppleScript(script);
  }

  private async executeAppleScript(script: string, timeoutMs: number = 5000): Promise<string> {
    const escapedScript = this.escapeForShell(script);
    const command = `osascript -e ${escapedScript}`;

    try {
      const { stdout } = await execAsync(command, { timeout: timeoutMs });
      return stdout.trim();
    } catch (error: any) {
      if (error?.timedOut || error?.signal === 'SIGTERM' || error?.killed) {
        throw new Error(
          `AppleScript execution timed out after ${timeoutMs}ms. The target app may be unresponsive.`
        );
      }

      const message = typeof error?.message === 'string' ? error.message : String(error);
      throw new Error(`AppleScript error: ${message}`);
    }
  }

  private async executeHammerspoon(lua: string, timeoutMs: number = 5000): Promise<string> {
    const hasHammerspoon = await this.hasHammerspoon();
    if (!hasHammerspoon) {
      throw new Error(ERROR_MESSAGES.HAMMERSPOON_NOT_FOUND);
    }

    const escapedLua = this.escapeForShell(lua);
    const cliPath = this.hammerspoonCliPath || 'hs';
    const quotedCli = this.escapeForShell(cliPath);
    const command = `${quotedCli} -c ${escapedLua}`;

    try {
      const { stdout } = await execAsync(command, { timeout: timeoutMs });
      return stdout.trim();
    } catch (error: any) {
      if (error?.timedOut || error?.signal === 'SIGTERM' || error?.killed) {
        throw new Error(
          `Hammerspoon command timed out after ${timeoutMs}ms. The target app may be unresponsive.`
        );
      }

      if (error?.code === 'ENOENT') {
        throw new Error(ERROR_MESSAGES.HAMMERSPOON_NOT_FOUND);
      }

      const message = typeof error?.message === 'string' ? error.message : String(error);
      throw new Error(`Hammerspoon error: ${message}`);
    }
  }

  private async executeCliclick(args: string): Promise<string> {
    try {
      const { stdout } = await execAsync(`cliclick ${args}`);
      return stdout.trim();
    } catch (error: any) {
      throw new Error(`cliclick error: ${error.message || error}`);
    }
  }
}
